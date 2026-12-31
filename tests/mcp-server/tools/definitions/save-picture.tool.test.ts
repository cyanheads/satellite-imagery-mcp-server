/**
 * @fileoverview Registration, retention and exclusive file creation for imagery_save_picture.
 * @module tests/mcp-server/tools/definitions/save-picture.tool.test
 */
import { ok } from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetConfig } from '@cyanheads/mcp-ts-core/config';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gridAt } from '../../../helpers/grids.js';
import { listedTools } from '../../../helpers/listed-tools.js';
import { plainText } from '../../../helpers/markdown.js';

const facts = {
  grid: gridAt([1, 2], [64, 48], { eastM: 5, southM: 5 }),
  nativeM: 5,
  sourceUrls: [],
};
const credit = { license: 'CC-BY-NC-4.0', credits: ['Producer [A]', 'Layer B'] };
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'imagery pictures-'));
  vi.resetModules();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  resetConfig();
  await rm(dir, { recursive: true });
});

async function deployment(transport: 'http' | 'stdio', folder?: string) {
  vi.stubEnv('MCP_TRANSPORT_TYPE', transport);
  vi.stubEnv('IMAGERY_SAVE_DIR', folder);
  resetConfig({ MCP_TRANSPORT_TYPE: transport });
  const { allToolDefinitions } = await import('@/mcp-server/tools/definitions/index.js');
  const { savePictureTool } = await import('@/mcp-server/tools/definitions/save-picture.tool.js');
  const { pictureBlocks } = await import('@/mcp-server/tools/shared/picture.js');
  const { formatPicture } = await import('@/mcp-server/tools/shared/format.js');
  const tools = await listedTools(allToolDefinitions);
  return {
    listed: tools.find((t) => t.name === 'imagery_save_picture'),
    add: pictureBlocks(createMockContext()),
    formatPicture,
    save: (picture_id: string | undefined) => {
      ok(picture_id !== undefined);
      return runToolContract(savePictureTool, { picture_id });
    },
  };
}

describe('imagery_save_picture', () => {
  it.each(['http', 'stdio'] as const)(
    'exposes neither a write nor an ID on unconfigured %s',
    async (transport) => {
      const { listed, add } = await deployment(transport, transport === 'http' ? dir : undefined);
      expect(listed).toBeUndefined();
      expect(
        add({ jpeg: Uint8Array.of(5) }, { ...facts, role: 'scene' }, credit),
      ).not.toHaveProperty('picture_id');
      expect(await readdir(dir)).toEqual([]);
    },
  );

  it('saves the exact block, legend and attribution, even after the renderer reuses the input', async () => {
    const { listed, add, save, formatPicture } = await deployment('stdio', dir);
    expect(listed?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
    });
    const bytes = Uint8Array.of(99, 1, 2, 3, 99);
    const legend = [{ color: '#123456', label: 'water' }];
    const image = add(
      { png: bytes.subarray(1, 4) },
      { ...facts, role: 'change_map', legend },
      credit,
    );
    expect(image.picture_id).toBeTypeOf('string');
    expect(plainText(formatPicture(image))).toContain(`picture_id: ${image.picture_id}`);
    bytes.fill(0);
    legend.splice(0);
    expect(await readdir(dir)).toEqual([]);
    const reply = await save(image.picture_id);
    const names = await readdir(dir);
    expect(names).toHaveLength(1);
    const name = names[0];
    ok(name);
    expect(name).toMatch(/\.png$/);
    expect(await readFile(join(dir, name))).toEqual(Buffer.from([1, 2, 3]));
    expect(reply.structuredContent).toEqual({
      ...credit,
      path: join(dir, name),
      file_name: name,
      size_bytes: 3,
      mime_type: 'image/png',
      legend: [{ color: '#123456', label: 'water' }],
      non_commercial: true,
    });
    const text = plainText(reply.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n'));
    for (const value of [
      name,
      join(dir, name),
      'image/png',
      'size_bytes: 3',
      'water',
      '#123456',
      ...credit.credits,
      credit.license,
      'non_commercial: true',
    ])
      expect(text).toContain(value);
  });

  it('creates a new file on each concurrent save and never overwrites a taken name', async () => {
    const { add, save } = await deployment('stdio', dir);
    const { picture_id } = add(
      { jpeg: Uint8Array.of(255, 216, 255, 217) },
      { ...facts, role: 'before' },
      credit,
    );
    const first = await save(picture_id);
    expect(first.structuredContent).toMatchObject({
      mime_type: 'image/jpeg',
      legend: [],
      size_bytes: 4,
    });
    const [existing] = await readdir(dir);
    ok(existing);
    await writeFile(join(dir, existing), 'mine');
    const copies = await Promise.all([save(picture_id), save(picture_id)]);
    for (const copy of copies) expect(copy.isError).not.toBe(true);
    expect(await readFile(join(dir, existing), 'utf8')).toBe('mine');
    const names = await readdir(dir);
    expect(names).toHaveLength(3);
    for (const name of names.filter((n) => n !== existing))
      expect(await readFile(join(dir, name))).toEqual(Buffer.from([255, 216, 255, 217]));
  });

  it('evicts only the oldest of 17 blocks and never interprets a caller string as a path', async () => {
    const { add, save } = await deployment('stdio', dir);
    const ids = Array.from(
      { length: 17 },
      (_, i) => add({ png: Uint8Array.of(i) }, { ...facts, role: 'land_cover' }, credit).picture_id,
    );
    for (const id of [ids[0], '../outside', 'constructor']) {
      const reply = await save(id);
      expect(reply.structuredContent).toMatchObject({
        error: {
          data: {
            reason: 'unknown_picture',
            recovery: { hint: expect.stringContaining('picture_id') },
          },
        },
      });
    }
    expect((await save('')).isError).toBe(true);
    expect(await readdir(dir)).toEqual([]);
    expect((await save(ids[1])).structuredContent).toMatchObject({ size_bytes: 1 });
    expect((await save(ids[16])).structuredContent).toMatchObject({ size_bytes: 1 });
  });

  it('reports a missing destination without creating it or disclosing its path', async () => {
    const { add, save } = await deployment('stdio', join(dir, 'missing'));
    const { picture_id } = add({ jpeg: Uint8Array.of(7) }, { ...facts, role: 'after' }, credit);
    const reply = await save(picture_id);
    expect(reply.structuredContent).toMatchObject({
      error: {
        data: {
          reason: 'save_failed',
          recovery: { hint: expect.stringContaining('IMAGERY_SAVE_DIR') },
        },
      },
    });
    expect(JSON.stringify(reply)).not.toContain(dir);
    expect(await readdir(dir)).toEqual([]);
  });
});
