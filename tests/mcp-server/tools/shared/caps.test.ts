/**
 * @fileoverview Tests of what happens to a count above its cap, by the setting `IMAGERY_CLAMP_LIMITS`, as a client sees it.
 * @module tests/mcp-server/tools/shared/caps.test
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderNotice } from '@/mcp-server/tools/shared/format.js';
import { resultEnrichment, SHARED_ERRORS } from '@/mcp-server/tools/shared/outputs.js';

beforeEach(() => {
  // The settings are parsed once, so every test loads them anew.
  vi.resetModules();
  vi.stubEnv('IMAGERY_CLAMP_LIMITS', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** Calls a tool whose `limit` is capped at 50. */
async function callWith(limit: number, setting?: string) {
  if (setting !== undefined) vi.stubEnv('IMAGERY_CLAMP_LIMITS', setting);
  const { applyCap } = await import('@/mcp-server/tools/shared/caps.js');
  const capped = tool('imagery_capped', {
    description: 'Lists rows.',
    input: z.object({ limit: z.number().int().min(1).default(10).describe('Rows.') }),
    output: z.object({ rows: z.number().describe('Rows listed.') }),
    enrichment: resultEnrichment,
    enrichmentTrailer: { notice: { render: renderNotice } },
    errors: [SHARED_ERRORS.over_limit],
    handler(input, ctx) {
      ctx.enrich({ complete: true });
      const { notice, value } = applyCap('limit', input.limit, 50);
      if (notice) ctx.enrich.notice(notice);
      return { rows: value };
    },
    format: ({ rows }) => [{ type: 'text', text: `rows: ${rows}` }],
  });
  const { content, isError, structuredContent } = await runToolContract(capped, { limit });
  const text = content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
  return { isError, structuredContent, text };
}

describe('applyCap', () => {
  it.each([undefined, 'true', 'false'])(
    'leaves a count at its cap alone, with the setting %s',
    async (setting) => {
      const { structuredContent } = await callWith(50, setting);
      expect(structuredContent).toEqual({ rows: 50, complete: true });
    },
  );

  it.each([undefined, 'true'])(
    'lowers a larger count and says so, with the setting %s',
    async (setting) => {
      const { isError, structuredContent, text } = await callWith(51, setting);
      const notice = 'limit was lowered from 51 to 50, the largest value accepted.';
      expect(isError).toBeFalsy();
      expect(structuredContent).toEqual({ rows: 50, complete: true, notice });
      expect(text).toContain(`> ${notice}`);
    },
  );

  it('refuses a larger count when the setting is false, with the field, the cap, and the way out', async () => {
    const { isError, structuredContent, text } = await callWith(51, 'false');
    const message = 'limit is 51, and the largest value accepted is 50.';
    const recovery = 'Lower the field named in this message to its cap and call again.';
    expect(isError).toBe(true);
    expect(structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.ValidationError,
        message,
        data: { reason: 'over_limit', field: 'limit', cap: 50, recovery: { hint: recovery } },
      },
    });
    expect(text).toContain(message);
    expect(text).toContain(recovery);
  });
});
