/**
 * @fileoverview Tests of the position of the sun, against what the USGS states for Landsat scenes, and of the ground it reaches, on slopes and behind walls worked out by hand.
 * @module tests/services/raster/sunlight.test
 */

import { describe, expect, it } from 'vitest';
import type { Grid } from '@/services/geo/grid.js';
import { sunlight, sunPosition } from '@/services/raster/sunlight.js';
import { gridAt } from '../../helpers/grids.js';

const DEGREES = 180 / Math.PI;

describe('sunPosition', () => {
  // `view:sun_elevation` and `view:sun_azimuth` of the scenes, at their `proj:centroid` or the middle of their boxes.
  it.each([
    [
      'LC08_L2SP_199018_20250210_02_T1',
      '2025-02-10T10:37:40.431784Z',
      8.063,
      60.071,
      14.594,
      163.937,
    ],
    [
      'LC08_L2SP_233073_20241104_02_T1',
      '2024-11-04T14:29:40.351018Z',
      -67.111,
      -18.789,
      65.374,
      86.629,
    ],
    [
      'LC08_L2SP_171052_20250121_02_T1',
      '2025-01-21T07:58:09.711706Z',
      35.238,
      11.562,
      48.193,
      138.423,
    ],
    [
      'LC08_L2SP_171034_20220622_02_T1',
      '2022-06-22T07:51:11.419587Z',
      41.665,
      37.463,
      67.148,
      121.921,
    ],
    [
      'LT05_L2SP_037034_19990628_02_T1',
      '1999-06-28T17:40:37.262063Z',
      -111.305,
      37.483,
      62.895,
      113.907,
    ],
  ])('of %s', (_, at, longitude, latitude, elevation, azimuth) => {
    const { azimuthRad, elevationRad } = sunPosition(at, longitude, latitude);
    expect(Math.abs(elevationRad * DEGREES - elevation)).toBeLessThan(0.05);
    expect(Math.abs(azimuthRad * DEGREES - azimuth)).toBeLessThan(0.05);
  });

  it('is in the west in the afternoon', () => {
    const { azimuthRad, elevationRad } = sunPosition('2024-12-13T14:00:00Z', 11.9, 46.5);
    expect(azimuthRad).toBeLessThan(-0.5);
    expect(elevationRad).toBeGreaterThan(0);
  });
});

/** Ground of 30 m cells, with elevation wherever the function gives one. */
function groundOf(grid: Grid, elevationOf: (column: number, row: number) => number | undefined) {
  const cells = Array.from({ length: grid.width * grid.height }, (_, cell) =>
    elevationOf(cell % grid.width, Math.floor(cell / grid.width)),
  );
  return {
    grid,
    elevation: Float32Array.from(cells, (meters) => meters ?? 0),
    elevationValid: Uint8Array.from(cells, (meters) => (meters === undefined ? 0 : 1)),
  };
}
const CELL = { eastM: 30, southM: 30 };

describe('sunlight in the Dolomites in December, with the sun 20.3 degrees high in the south', () => {
  const NOON = '2024-12-13T11:06:00Z';
  const corner = [11.9, 46.5] as const;

  it.each([
    ['flat ground', 0, 0, true],
    ['a slope of 50% that faces south', 0, -50, true],
    ['a slope of 50% that faces north', 0, 50, false],
    ['a slope of 50% that faces east', 50, 0, true],
    // The sun stands 18.0 and 16.9 degrees above slopes of 2.3 and 3.4 degrees, and the limit is at 17.5 degrees.
    ['a slope of 4% that faces north', 0, 4, true],
    ['a slope of 6% that faces north', 0, 6, false],
  ])('of %s', (_, fallEast, fallNorth, expected) => {
    const ground = groundOf(
      gridAt(corner, [9, 9], CELL),
      (column, row) => 1500 - (fallEast * column * 30) / 100 + (fallNorth * row * 30) / 100,
    );
    expect(sunlight(ground, NOON)(4 * 9 + 4)).toBe(expected);
  });

  // A wall of 200 m in row 40 casts a shadow over 526 m to the north: 195 m, for the slack of 5 m, over the tangent of 20.3 degrees.
  const wall = (_: number, row: number) => (row === 40 ? 1700 : 1500);

  it.each([
    [17, false],
    [18, true],
    [-5, true],
  ])('reaches flat ground %d cells north of a wall: %s', (cellsNorth, expected) => {
    const isSunlit = sunlight(groundOf(gridAt(corner, [3, 60], CELL), wall), NOON);
    expect(isSunlit((40 - cellsNorth) * 3 + 1)).toBe(expected);
  });

  it('reaches ground behind a rise that the elevation cannot tell from none', () => {
    const ground = groundOf(gridAt(corner, [3, 60], CELL), (_, row) => (row > 30 ? 1504 : 1500));
    expect(sunlight(ground, NOON)(25 * 3 + 1)).toBe(true);
  });
});

it('sunlight in the morning comes from the east, on either side of the 180° meridian', () => {
  // The sun stands 17.8 degrees high over Taveuni, and the wall of 200 m stands in the middle of a row of 41 cells.
  const { bbox, ...rest } = gridAt([179.995, -16.9], [41, 3], CELL);
  const grid: Grid = { ...rest, bbox: [bbox[0], bbox[1], bbox[2] - 360, bbox[3]] };
  const isSunlit = sunlight(
    groundOf(grid, (column) => (column === 20 ? 200 : 0)),
    '2025-03-20T19:22:00Z',
  );
  expect([10, 30].map((column) => isSunlit(41 + column))).toEqual([false, true]);
});

it('sunlight passes over ground without elevation', () => {
  // The Dead Sea lies 430 m below the sea, and a gap in the data is stored as 0.
  const ground = groundOf(gridAt([35.5, 31.5], [3, 40], CELL), (_, row) =>
    row === 25 ? undefined : -430,
  );
  expect(sunlight(ground, '2024-12-13T08:20:00Z')(15 * 3 + 1)).toBe(true);
});
