/**
 * @fileoverview Where the sun stood at a moment, and which ground of a grid it reached.
 * @module services/raster/sunlight
 */

import { cellSpacing, type Grid, RADIANS } from '@/services/geo/grid.js';
import { ELEVATION_PIXEL_M, gradients, type Heights } from '@/services/raster/slope.js';
import { THRESHOLDS } from '@/services/reference/reference-tables.js';
import { DAY_MS } from '@/services/shared/time.js';

/** Direction to the sun. */
export interface SunPosition {
  /** Clockwise from north. */
  azimuthRad: number;
  /** Above the horizon. */
  elevationRad: number;
}

/** Noon on 2000-01-01 in UTC, which the formulas count days from. */
const EPOCH_MS = Date.UTC(2000, 0, 1, 12);

/** Ground that rises less than this above the line to the sun casts no shadow, in meters. The elevation data is no more exact. */
const SHADOW_SLACK_M = 5;

/**
 * Position of the sun by the low-precision formulas of the Astronomical Almanac, which hold to about 0.01 degrees between 1950 and 2050.
 * @param at ISO 8601 with its offset from UTC.
 * @param longitude In degrees.
 * @param latitude In degrees.
 */
export function sunPosition(at: string, longitude: number, latitude: number): SunPosition {
  const days = (Date.parse(at) - EPOCH_MS) / DAY_MS;
  const meanLongitude = 280.46 + 0.985_647_4 * days;
  const anomaly = (357.528 + 0.985_600_3 * days) * RADIANS;
  const ecliptic =
    (meanLongitude + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly)) * RADIANS;
  const obliquity = (23.439 - 4e-7 * days) * RADIANS;
  const declination = Math.asin(Math.sin(obliquity) * Math.sin(ecliptic));
  const rightAscension = Math.atan2(Math.cos(obliquity) * Math.sin(ecliptic), Math.cos(ecliptic));
  const greenwichHours = 18.697_374_558 + 24.065_709_824_419_08 * days;
  const hourAngle = (15 * greenwichHours + longitude) * RADIANS - rightAscension;

  const north = latitude * RADIANS;
  const towardPole = Math.sin(declination);
  const towardNoon = Math.cos(declination) * Math.cos(hourAngle);
  return {
    azimuthRad: Math.atan2(
      -Math.cos(declination) * Math.sin(hourAngle),
      Math.cos(north) * towardPole - Math.sin(north) * towardNoon,
    ),
    elevationRad: Math.asin(Math.sin(north) * towardPole + Math.cos(north) * towardNoon),
  };
}

/**
 * Tells of one cell at a time whether the sun reached it: the ground did not face away from it, and no other ground of the grid stood in between. What stands outside the grid is not known, and casts no shadow.
 *
 * The way to the sun is followed for every cell asked about, so ask about few.
 * @param at ISO 8601 with its offset from UTC. The sun of the grid's center stands for all of it.
 * @returns a test that takes cells with elevation
 */
export function sunlight(heights: Heights, at: string): (cell: number) => boolean {
  const { elevation, elevationValid, grid } = heights;
  const { height, width } = grid;
  const { azimuthRad, elevationRad } = sunPosition(at, ...centerOf(grid));
  const up = Math.sin(elevationRad);
  const east = Math.cos(elevationRad) * Math.sin(azimuthRad);
  const north = Math.cos(elevationRad) * Math.cos(azimuthRad);

  const gradientAt = gradients(heights, ELEVATION_PIXEL_M);
  const { southM, widthM } = cellSpacing(grid);
  const rowM = ((southM.at(-1) ?? 0) - (southM[0] ?? 0)) / Math.max(1, height - 1);
  const highestM = elevation.reduce(
    (highest, meters, cell) => (elevationValid[cell] === 1 ? Math.max(highest, meters) : highest),
    Number.NEGATIVE_INFINITY,
  );
  const stepM = Math.max(ELEVATION_PIXEL_M, grid.pixelM);
  const stepRows = (-stepM * Math.cos(azimuthRad)) / rowM;
  const stepUpM = stepM * Math.tan(elevationRad);

  const facesSun = (row: number, column: number): boolean => {
    const rise = gradientAt(row, column);
    const cosine =
      (up - rise.east * east - rise.north * north) /
      Math.sqrt(1 + rise.east * rise.east + rise.north * rise.north);
    return cosine > THRESHOLDS.litCosine;
  };
  const isInShadow = (row: number, column: number): boolean => {
    const stepColumns = (stepM * Math.sin(azimuthRad)) / (widthM[row] ?? 0);
    let lineM = (elevation[row * width + column] ?? 0) + SHADOW_SLACK_M;
    for (let step = 1; ; step++) {
      lineM += stepUpM;
      const atRow = Math.round(row + step * stepRows);
      const atColumn = Math.round(column + step * stepColumns);
      const isOnGrid = atRow >= 0 && atRow < height && atColumn >= 0 && atColumn < width;
      if (!isOnGrid || lineM >= highestM) return false;
      const other = atRow * width + atColumn;
      if (elevationValid[other] === 1 && (elevation[other] ?? 0) > lineM) return true;
    }
  };
  return (cell) => {
    const row = Math.floor(cell / width);
    const column = cell % width;
    return facesSun(row, column) && !isInShadow(row, column);
  };
}

/** The middle of a grid, on either side of the 180° meridian. */
function centerOf({ bbox: [west, south, east, north] }: Grid): [number, number] {
  return [(west + (east < west ? east + 360 : east)) / 2, (south + north) / 2];
}
