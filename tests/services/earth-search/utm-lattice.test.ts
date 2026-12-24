/**
 * @fileoverview Tests of placing the cells of a grid on a UTM tile by a lattice of every 16th cell.
 * @module tests/services/earth-search/utm-lattice.test
 */

import { describe, expect, it } from 'vitest';
import { type UtmZone, utmForward } from '@/services/earth-search/utm.js';
import {
  BLOCK_CELLS,
  blockExtent,
  blocksOver,
  type Lattice,
  latticeOn,
  type TileGround,
} from '@/services/earth-search/utm-lattice.js';
import { boxSidesKm, checkGrid, type Grid, measureGrid } from '@/services/geo/grid.js';
import type { Bbox } from '@/services/types.js';
import { areaOf } from '../../helpers/areas.js';

const areaIn = (bbox: Bbox) => areaOf(bbox, boxSidesKm(bbox));

/** A tile with its upper left corner at a place in meters. */
const tileAt = (eastM: number, northM: number, zone: UtmZone): TileGround => ({
  eastM,
  northM,
  zone,
  widthM: 109_800,
  heightM: 109_800,
});

/** Tile 30SYJ on the coast of Valencia, as its files state it. */
const VALENCIA = tileAt(699_960, 4_400_040, { number: 30, south: false });

/** Meters of a cell from the corner of the tile, worked out between the four points around it. */
function placeOf({ across, eastM, southM }: Lattice, column: number, row: number) {
  const x = Math.floor(column / BLOCK_CELLS);
  const y = Math.floor(row / BLOCK_CELLS);
  const right = (column % BLOCK_CELLS) / BLOCK_CELLS;
  const down = (row % BLOCK_CELLS) / BLOCK_CELLS;
  const upper = y * (across + 1) + x;
  const lower = upper + across + 1;
  const between = (meters: Float64Array) => {
    const at = (point: number) => meters[point] ?? Number.NaN;
    const above = at(upper) + right * (at(upper + 1) - at(upper));
    const below = at(lower) + right * (at(lower + 1) - at(lower));
    return above + down * (below - above);
  };
  return [between(eastM), between(southM)] as const;
}

/** Largest distance of a cell from its true place, as a share of a cell. */
function worstShare(grid: Grid, ground: TileGround): number {
  let worstM = 0;
  for (const part of grid.parts) {
    const lattice = latticeOn(ground, grid, part);
    const [west, south, east, north] = part.bbox;
    for (let row = 0; row < grid.height; row++) {
      const latitude = north - ((row + 0.5) * (north - south)) / grid.height;
      for (let column = 0; column < part.width; column++) {
        const longitude = west + ((column + 0.5) * (east - west)) / part.width;
        const [eastM, northM] = utmForward(longitude, latitude, ground.zone);
        const [x, y] = placeOf(lattice, column, row);
        worstM = Math.max(worstM, Math.hypot(x + ground.eastM - eastM, ground.northM - y - northM));
      }
    }
  }
  return worstM / grid.pixelM;
}

describe('the place of a cell', () => {
  /** Boxes of about 110 km, the largest a call takes. */
  it.each<[string, Bbox, UtmZone]>([
    ['at a middle latitude', [-0.63, 39, 0.63, 39.98], { number: 30, south: false }],
    [
      'past the edge of the zone of its tile',
      [-0.63, 59, 1.2, 59.98],
      { number: 30, south: false },
    ],
    ['near 80° north', [15, 79.2, 20.5, 80.17], { number: 33, south: false }],
    ['on both sides of the 180° meridian', [179.5, -17, -179.5, -16.1], { number: 1, south: true }],
  ])('%s is within 2%% of a cell on the grid of a check', (_, bbox, zone) => {
    const [eastM, northM] = utmForward(bbox[0], bbox[3], zone);
    const grid = checkGrid(areaIn(bbox));
    expect(Math.max(grid.width, grid.height)).toBe(256);
    expect(worstShare(grid, tileAt(eastM, northM, zone))).toBeLessThan(0.02);
  });

  it('is within 2% of a cell on a small grid that ends inside a block', () => {
    const grid = measureGrid(areaIn([-0.4259, 39.4128, -0.4017, 39.4367]), 100);
    expect([grid.width, grid.height]).toEqual([20, 26]);
    expect(worstShare(grid, VALENCIA)).toBeLessThan(0.02);
  });
});

/** Cells of about 1 km: 48 columns and 32 rows, which are 3 by 2 blocks. */
const gridFrom = (west: number, north: number): Grid => {
  const bbox: Bbox = [west, north - 0.288, west + 0.557, north];
  return { bbox, width: 48, height: 32, pixelM: 1000, parts: [{ bbox, column: 0, width: 48 }] };
};
const latticeOver = (grid: Grid) => latticeOn(VALENCIA, grid, grid.parts[0]!);

describe('the blocks of a grid', () => {
  it('span 16 cells to each side, with the rest in the last one', () => {
    const grid = gridFrom(-0.5, 39.5);
    expect(latticeOver(grid)).toMatchObject({ across: 3, down: 2 });
    const cut: Grid = { ...grid, width: 33, height: 17, parts: [{ ...grid.parts[0]!, width: 33 }] };
    expect(latticeOver(cut)).toMatchObject({ across: 3, down: 2 });
  });

  it('are boxed from their corners on the tile, whichever way the grid leans', () => {
    const { bottomM, leftM, rightM, topM } = blockExtent(latticeOver(gridFrom(-0.5, 39.5)), 1, 0);
    // One block to the east of the west edge, 16 cells of 1 km wide and high. So far east of its central meridian the zone leans by 1.8 degrees, which adds 490 m.
    expect(rightM - leftM).toBeCloseTo(16_490, -2);
    expect(bottomM - topM).toBeCloseTo(16_490, -2);
    expect(leftM).toBeLessThan(rightM);
    expect(topM).toBeLessThan(bottomM);
  });
});

describe('the blocks over a tile', () => {
  const over = (west: number, north: number) =>
    blocksOver(latticeOver(gridFrom(west, north)), VALENCIA);

  it('are all of them for a grid inside it', () => {
    expect(over(-0.4, 39.4)).toEqual({ left: 0, top: 0, right: 2, bottom: 1 });
  });

  it('leave out columns past its edges', () => {
    // The tile runs from 0.68° west to 0.60° east at this latitude. A block is 0.186° wide.
    expect(over(0.35, 39.4)).toEqual({ left: 0, top: 0, right: 1, bottom: 1 });
    expect(over(-0.9, 39.4)).toEqual({ left: 1, top: 0, right: 2, bottom: 1 });
  });

  it('leave out rows past its edges', () => {
    // The tile runs from 38.73° to 39.72° north at this longitude. A block is 0.144° high.
    expect(over(-0.4, 39.9)).toEqual({ left: 0, top: 1, right: 2, bottom: 1 });
    expect(over(-0.4, 38.82)).toEqual({ left: 0, top: 0, right: 2, bottom: 0 });
  });

  it.each([
    ['east', 0.7, 39.4],
    ['west', -1.3, 39.4],
    ['north', -0.4, 40.1],
    ['south', -0.4, 38.7],
  ])('are none for a grid to the %s of it', (_, west, north) => {
    expect(over(west, north)).toBeUndefined();
  });
});
