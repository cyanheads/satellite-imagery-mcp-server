/**
 * @fileoverview Tests of the image blocks of a response: their number, their order, and their bytes.
 * @module tests/mcp-server/tools/shared/picture.test
 */

import { describe, expect, it } from 'vitest';
import { pictureBlocks } from '@/mcp-server/tools/shared/picture.js';
import { gridAt } from '../../../helpers/grids.js';

const GRID = gridAt([-0.43, 39.41], [64, 48], { eastM: 5, southM: 5 });
const CREDIT = { license: 'CC-BY-4.0', credits: ['Test image'] };

/** Keeps the image blocks a tool adds. */
function response() {
  const blocks: { data: string; mimeType: string }[] = [];
  const add = pictureBlocks({
    content: { image: (data: string, mimeType: string) => blocks.push({ data, mimeType }) },
  } as unknown as Parameters<typeof pictureBlocks>[0]);
  return { add, blocks };
}

describe('the pictures of a response', () => {
  it('are numbered from 1 in the order they are added', () => {
    const { add, blocks } = response();
    const facts = { grid: GRID, nativeM: 10, sourceUrls: ['https://example.org/a.tif'] };
    const first = add(
      { jpeg: Uint8Array.of(1) },
      { ...facts, role: 'before', view: 'natural' },
      CREDIT,
    );
    const legend = [{ color: '#D55E00', label: 'less green cover' }];
    const second = add(
      { png: Uint8Array.of(2) },
      { ...facts, legend, role: 'change_map', sourceUrls: [] },
      CREDIT,
    );
    expect(first).toEqual({
      block: 1,
      role: 'before',
      view: 'natural',
      width_px: 64,
      height_px: 48,
      m_per_px: 5,
      enlarged: true,
      legend: [],
      source_urls: ['https://example.org/a.tif'],
    });
    expect(second).toMatchObject({ block: 2, role: 'change_map', legend });
    expect(second).not.toHaveProperty('view');
    // One byte each: 1 and 2 in base 64.
    expect(blocks).toEqual([
      { data: 'AQ==', mimeType: 'image/jpeg' },
      { data: 'Ag==', mimeType: 'image/png' },
    ]);
  });

  it('of another response start at 1 again', () => {
    const facts = { grid: GRID, nativeM: 5, role: 'scene', sourceUrls: [] } as const;
    response().add({ jpeg: Uint8Array.of(1) }, facts, CREDIT);
    expect(response().add({ jpeg: Uint8Array.of(1) }, facts, CREDIT)).toMatchObject({
      block: 1,
      enlarged: false,
    });
  });

  it('hold the bytes of the picture alone, not the rest of the memory it lies in', () => {
    const { add, blocks } = response();
    const memory = Uint8Array.of(9, 9, 1, 2, 3, 9);
    add(
      { jpeg: memory.subarray(2, 5) },
      { grid: GRID, nativeM: 10, role: 'scene', sourceUrls: [] },
      CREDIT,
    );
    // 1, 2, 3 in base 64.
    expect(blocks[0]?.data).toBe('AQID');
  });
});
