/**
 * @fileoverview Where the cells of a grid lie on a UTM tile: computed on a lattice of every 16th cell and interpolated between.
 * @module services/earth-search/utm-lattice
 */

import { type UtmZone, utmForward } from '@/services/earth-search/utm.js';
import type { Grid, GridPart } from '@/services/geo/grid.js';

/** Cells from one point of the lattice to the next. The bend left out between two points is under 2% of a cell on a grid of 256 cells over the largest area a call takes, and under 8% on one of 64. */
export const BLOCK_CELLS = 16;

/** Ground a tile covers in its UTM zone, in meters. */
export interface TileGround {
  readonly eastM: number;
  readonly heightM: number;
  /** Northing of the upper edge. */
  readonly northM: number;
  /** Easting of the left edge. */
  readonly widthM: number;
  readonly zone: UtmZone;
}

/** Points of the lattice around the blocks of one part of a grid. A block is 16 × 16 cells, or what is left of them at the right and lower edge. */
export interface Lattice {
  /** Blocks from west to east. */
  readonly across: number;
  /** Blocks from north to south. */
  readonly down: number;
  /** Meters from the left edge of the tile to the center of the cell at each point, in rows of `across + 1` points. */
  readonly eastM: Float64Array;
  readonly part: GridPart;
  /** Meters from the upper edge of the tile down to the center of the cell at each point. */
  readonly southM: Float64Array;
}

/** Blocks that touch a tile, both ends included. */
export interface BlockRange {
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
}

/** Projects the lattice of one part of a grid onto a tile. The part can lie outside the 6 degrees of the tile's zone, and on the other side of the 180° meridian. */
export function latticeOn(
  { eastM, northM, zone }: TileGround,
  grid: Grid,
  part: GridPart,
): Lattice {
  const [west, south, east, north] = part.bbox;
  const across = Math.ceil(part.width / BLOCK_CELLS);
  const down = Math.ceil(grid.height / BLOCK_CELLS);
  const lattice = {
    part,
    across,
    down,
    eastM: new Float64Array((across + 1) * (down + 1)),
    southM: new Float64Array((across + 1) * (down + 1)),
  };
  let point = 0;
  for (let y = 0; y <= down; y++) {
    const latitude = north - ((y * BLOCK_CELLS + 0.5) / grid.height) * (north - south);
    for (let x = 0; x <= across; x++) {
      const longitude = west + ((x * BLOCK_CELLS + 0.5) / part.width) * (east - west);
      const [easting, northing] = utmForward(longitude, latitude, zone);
      lattice.eastM[point] = easting - eastM;
      lattice.southM[point] = northM - northing;
      point++;
    }
  }
  return lattice;
}

/** Box around a block in meters from the upper left corner of the tile. */
export function blockExtent(
  { across, eastM, southM }: Lattice,
  x: number,
  y: number,
): { bottomM: number; leftM: number; rightM: number; topM: number } {
  const upper = y * (across + 1) + x;
  const lower = upper + across + 1;
  const points = [upper, upper + 1, lower, lower + 1];
  const easts = points.map((point) => eastM[point] ?? Number.NaN);
  const souths = points.map((point) => southM[point] ?? Number.NaN);
  return {
    leftM: Math.min(...easts),
    rightM: Math.max(...easts),
    topM: Math.min(...souths),
    bottomM: Math.max(...souths),
  };
}

/** The blocks that touch the tile, or `undefined` when none does. */
export function blocksOver(
  lattice: Lattice,
  { heightM, widthM }: TileGround,
): BlockRange | undefined {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let y = 0; y < lattice.down; y++) {
    for (let x = 0; x < lattice.across; x++) {
      const { bottomM, leftM, rightM, topM } = blockExtent(lattice, x, y);
      if (rightM < 0 || leftM >= widthM || bottomM < 0 || topM >= heightM) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  return left > right ? undefined : { left, top, right, bottom };
}
