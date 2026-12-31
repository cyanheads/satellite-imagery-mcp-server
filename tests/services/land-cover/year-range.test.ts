/**
 * @fileoverview Calendar bounds exposed by the land cover tool.
 * @module tests/services/land-cover/year-range.test
 */
import { expect, it } from 'vitest';
import { getLandCoverTool } from '@/mcp-server/tools/definitions/get-land-cover.tool.js';

it('accepts the earliest and latest maps of the original archive', () => {
  expect(getLandCoverTool.input.parse({ years: '2017, 2023' }).years).toEqual([2017, 2023]);
});

it('accepts recent map ranges and defaults to both ends of the archive', () => {
  expect(getLandCoverTool.input.parse({ years: '2024-2025' }).years).toEqual([2024, 2025]);
  expect(getLandCoverTool.input.parse({}).years).toEqual([2017, 2025]);
});
