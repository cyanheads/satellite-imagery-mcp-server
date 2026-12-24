/**
 * @fileoverview Tests of how crops of several records are laid onto one grid.
 * @module tests/services/pixels/merge.test
 */

import { describe, expect, it } from 'vitest';
import type { Grid } from '@/services/geo/grid.js';
import { Mosaic, type Piece } from '@/services/pixels/merge.js';

const GRID: Grid = {
  bbox: [0, 0, 4, 2],
  width: 4,
  height: 2,
  parts: [{ bbox: [0, 0, 4, 2], column: 0, width: 4 }],
  pixelM: 10,
};

/** A block whose every cell holds the rank plus 1, times 10. `x` marks cells without data. */
function piece(rank: number, column: number, row: number, ...rows: string[]): Piece {
  const cells = rows.join('');
  return {
    rank,
    window: { column, row, width: rows[0]?.length ?? 0, height: rows.length },
    bands: [Uint8Array.from(cells, (cell) => (cell === 'x' ? 99 : 10 * (rank + 1)))],
    valid: Uint8Array.from(cells, (cell) => (cell === 'x' ? 0 : 1)),
  };
}

function merged(...pieces: Piece[]) {
  const mosaic = new Mosaic(GRID, [new Uint8Array(8)]);
  for (const one of pieces) mosaic.add(one);
  const { bands, valid } = mosaic.stack();
  return { cells: [...(bands[0] ?? [])], valid: [...valid], suppliers: mosaic.suppliers() };
}

const first = piece(0, 0, 0, '..x', '...');
const second = piece(1, 1, 0, '...');
const third = piece(2, 2, 0, '..', 'xx');

describe('Mosaic', () => {
  it.each([
    [[first, second, third]],
    [[first, third, second]],
    [[second, first, third]],
    [[second, third, first]],
    [[third, first, second]],
    [[third, second, first]],
  ])(
    'gives each pixel to the lowest rank with a value there, in any order of arrival (%#)',
    (pieces) => {
      expect(merged(...pieces)).toEqual({
        cells: [10, 10, 20, 20, 10, 10, 10, 0],
        valid: [1, 1, 1, 1, 1, 1, 1, 0],
        suppliers: [0, 1],
      });
    },
  );

  it('fills every band', () => {
    const mosaic = new Mosaic(GRID, [new Uint8Array(8), new Uint16Array(8)]);
    const values = piece(0, 3, 1, '.');
    mosaic.add({ ...values, bands: [Uint8Array.of(7), Uint16Array.of(3000)] });
    const { bands, grid } = mosaic.stack();
    expect(bands.map((band) => band[7])).toEqual([7, 3000]);
    expect(grid).toBe(GRID);
  });

  it('without pieces has no data', () => {
    expect(merged()).toEqual({ cells: Array(8).fill(0), valid: Array(8).fill(0), suppliers: [] });
  });
});
