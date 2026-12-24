/**
 * @fileoverview Marks the cells of a grid that lie inside a set of rings.
 * @module services/geo/polygon-mask
 */

import type { Grid } from '@/services/geo/grid.js';
import type { MultiPolygonRings } from '@/services/types.js';

/**
 * 1 for every cell whose center lies inside the rings by the even-odd rule over all of them, else 0.
 * Longitudes are compared around the globe, so an unwrapped ring marks both parts of a grid across the 180° meridian.
 */
export function maskOfRings(grid: Grid, rings: MultiPolygonRings): Uint8Array {
  const { height, width } = grid;
  const [, south, , north] = grid.bbox;
  const step = (north - south) / height;
  const mask = new Uint8Array(width * height);
  for (let row = 0; row < height; row++) {
    const crossings = crossingsAt(rings, north - (row + 0.5) * step);
    if (crossings.length === 0) continue;
    for (const part of grid.parts) {
      const cells = mask.subarray(
        row * width + part.column,
        row * width + part.column + part.width,
      );
      fillRow(cells, crossings, part.bbox[0], (part.bbox[2] - part.bbox[0]) / part.width);
    }
  }
  return mask;
}

/** Longitudes where the rings cross a parallel. A vertex on the parallel belongs to the edge south of it, so it counts once. */
function crossingsAt(rings: MultiPolygonRings, latitude: number): number[] {
  const crossings: number[] = [];
  for (const ring of rings) {
    let from = ring.at(-1);
    for (const to of ring) {
      if (from && from[1] > latitude !== to[1] > latitude) {
        const share = (latitude - from[1]) / (to[1] - from[1]);
        crossings.push(from[0] + share * (to[0] - from[0]));
      }
      from = to;
    }
  }
  return crossings;
}

/** Every crossing flips all cells east of it, so a cell ends as 1 when an odd number lies to its west. */
function fillRow(cells: Uint8Array, crossings: readonly number[], west: number, step: number) {
  for (const crossing of crossings) {
    for (const turn of [-360, 0, 360]) {
      const first = Math.floor((crossing + turn - west) / step - 0.5) + 1;
      if (first >= cells.length) continue;
      const cell = Math.max(0, first);
      cells[cell] = (cells[cell] ?? 0) ^ 1;
    }
  }
  let inside = 0;
  for (let index = 0; index < cells.length; index++) {
    inside ^= cells[index] ?? 0;
    cells[index] = inside;
  }
}
