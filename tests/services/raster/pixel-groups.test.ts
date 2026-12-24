/**
 * @fileoverview Tests of the groups of touching pixels and of their size limit.
 * @module tests/services/raster/pixel-groups.test
 */

import { describe, expect, it } from 'vitest';
import { dropSmallGroups } from '@/services/raster/pixel-groups.js';
import { cellsOf, drawn } from '../../helpers/cells.js';

/** A scene without its groups of up to `maxPixels` pixels. */
function kept(rows: readonly string[], maxPixels: number): string[] {
  const width = rows[0]?.length ?? 0;
  const mask = Uint8Array.from(cellsOf(rows, (symbol) => (symbol === '#' ? 1 : 0)));
  return drawn(dropSmallGroups(mask, width, maxPixels), width);
}

describe('dropSmallGroups', () => {
  // A diagonal of three, a single at the end of the first row, a block of four, and a single below.
  const scene = ['#....#', '.#....', '#...##', '....##', '#.....'];

  it('drops the groups up to the limit and keeps the larger ones whole', () => {
    expect(kept(scene, 1)).toEqual(['#.....', '.#....', '#...##', '....##', '......']);
    expect(kept(scene, 3)).toEqual(['......', '......', '....##', '....##', '......']);
    expect(kept(scene, 4)).toEqual(['......', '......', '......', '......', '......']);
    expect(kept(scene, 0)).toEqual(scene);
  });

  it('does not join the end of a row with the start of the next', () => {
    expect(kept(['...##', '##...'], 2)).toEqual(['.....', '.....']);
    expect(kept(['...##', '..#..'], 2)).toEqual(['...##', '..#..']);
  });

  it('follows a group that winds back on itself', () => {
    // 17 pixels in one spiral.
    const spiral = ['#####', '....#', '###.#', '#...#', '#####'];
    expect(kept(spiral, 16)).toEqual(spiral);
    expect(kept(spiral, 17)).toEqual(['.....', '.....', '.....', '.....', '.....']);
  });

  it('works on a single row and on a single column', () => {
    expect(kept(['##.#'], 1)).toEqual(['##..']);
    expect(kept(['#', '#', '.', '#'], 1)).toEqual(['#', '#', '.', '.']);
  });

  it('leaves the mask it was given as it is', () => {
    const mask = Uint8Array.of(1, 0, 1, 1);
    dropSmallGroups(mask, 4, 1);
    expect(Array.from(mask)).toEqual([1, 0, 1, 1]);
  });
});
