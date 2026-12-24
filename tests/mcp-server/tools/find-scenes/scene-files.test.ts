/**
 * @fileoverview Unit tests for `assets` normalization, file filtering, and file formatting in `imagery_find_scenes`.
 * @module tests/mcp-server/tools/find-scenes/scene-files.test
 */

import { describe, expect, it } from 'vitest';
import {
  assetFilterOf,
  formatFiles,
  shapeFiles,
} from '@/mcp-server/tools/find-scenes/scene-files.js';
import type { SceneFile } from '@/services/types.js';

const FILE_A: SceneFile = {
  asset: 'B04',
  title: 'Band 4 (red)',
  url: 'https://example.com/t1/B04.tif',
  mPerPx: 10,
  widthPx: 10_980,
  heightPx: 10_980,
  sizeBytes: 120_000_000,
  tile: 'T30SYJ',
  takenAt: '2024-10-31T10:51:09Z',
  openWith: 'https://planetarycomputer.microsoft.com/api/sas/v1/sign?href=x',
};

const FILE_B: SceneFile = {
  asset: 'SCL',
  url: 'https://example.com/t1/SCL.tif',
  tile: 'T30SYJ',
  takenAt: '2024-10-31T10:51:09Z',
};

const FILE_C: SceneFile = {
  asset: 'B04',
  url: 'https://example.com/t2/B04.tif',
  tile: 'T31SBD',
  takenAt: '2024-10-31T10:51:12Z',
};

describe('assetFilterOf', () => {
  it('returns undefined for absent, empty, whitespace-only, or invisible-only lists', () => {
    expect(assetFilterOf(undefined)).toBeUndefined();
    expect(assetFilterOf([])).toBeUndefined();
    expect(assetFilterOf(['', '  ', '\t\n'])).toBeUndefined();
    expect(assetFilterOf(['\u200B', '\x00\uFEFF'])).toBeUndefined();
  });

  it('cleans entries and deduplicates case-insensitively while keeping the first spelling', () => {
    const filter = assetFilterOf([' B04 ', 'b04', 'SCL\r\n', 'scl', '\u200B', 'ms_analytic']);
    expect(filter?.names).toEqual(['B04', 'SCL', 'ms_analytic']);
    expect([...(filter?.keys ?? [])]).toEqual(['b04', 'scl', 'ms_analytic']);
  });

  it('handles prototype-named keys safely', () => {
    const filter = assetFilterOf(['__proto__', 'constructor', 'toString', 'TOSTRING']);
    expect(filter?.names).toEqual(['__proto__', 'constructor', 'toString']);
    expect(filter?.keys.has('__proto__')).toBe(true);
    expect(filter?.keys.has('tostring')).toBe(true);
  });
});

describe('shapeFiles', () => {
  it('returns every file when filter is absent, and matches case-insensitively across tiles when present', () => {
    const all = shapeFiles([FILE_A, FILE_B, FILE_C]);
    expect(all.map(({ asset, tile }) => [tile, asset])).toEqual([
      ['T30SYJ', 'B04'],
      ['T30SYJ', 'SCL'],
      ['T31SBD', 'B04'],
    ]);

    const onlyRed = shapeFiles([FILE_A, FILE_B, FILE_C], assetFilterOf(['b04']));
    expect(onlyRed.map(({ asset, tile }) => [tile, asset])).toEqual([
      ['T30SYJ', 'B04'],
      ['T31SBD', 'B04'],
    ]);

    expect(shapeFiles([FILE_A, FILE_B], assetFilterOf(['B99']))).toEqual([]);
  });
});

describe('formatFiles', () => {
  it('groups files by tile and returns empty array for empty input', () => {
    expect(formatFiles([])).toEqual([]);
    const lines = formatFiles(shapeFiles([FILE_A, FILE_B, FILE_C], assetFilterOf(['B04'])));
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain('tile: T30SYJ');
    expect(lines[1]).toContain('asset: B04');
    expect(lines[2]).toContain('tile: T31SBD');
    expect(lines[3]).toContain('asset: B04');
  });
});
