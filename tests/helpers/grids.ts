/**
 * @fileoverview Grids whose cells have a given size on the ground.
 * @module tests/helpers/grids
 */

import type { Grid } from '@/services/geo/grid.js';

const EQUATOR_RADIUS_M = 6_378_137;
/** First eccentricity of WGS84, squared. */
const E2 = 0.006_694_379_990_14;
const RADIANS = Math.PI / 180;

/** Size of the cells of a grid in meters. */
export interface CellSize {
  eastM: number;
  southM: number;
}

/** A grid with its south west corner at a point. The cells have the given size at that corner. */
export function gridAt(
  [west, south]: readonly [longitude: number, latitude: number],
  [width, height]: readonly [columns: number, rows: number],
  { eastM, southM }: CellSize,
): Grid {
  const sine = Math.sin(south * RADIANS);
  const primeVerticalM = EQUATOR_RADIUS_M / Math.sqrt(1 - E2 * sine * sine);
  const meridianM = (EQUATOR_RADIUS_M * (1 - E2)) / (1 - E2 * sine * sine) ** 1.5;
  const bbox = [
    west,
    south,
    west + (width * eastM) / (primeVerticalM * Math.cos(south * RADIANS) * RADIANS),
    south + (height * southM) / (meridianM * RADIANS),
  ] as const;
  return {
    bbox,
    height,
    parts: [{ bbox, column: 0, width }],
    pixelM: Math.max(eastM, southM),
    width,
  };
}
