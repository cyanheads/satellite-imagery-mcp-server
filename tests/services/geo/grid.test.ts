/**
 * @fileoverview Tests of lengths and areas against published figures for the WGS84 ellipsoid, and of the grids that pictures, measurements, and checks use.
 * @module tests/services/geo/grid.test
 */

import { describe, expect, it } from 'vitest';
import {
  boxAreaKm2,
  boxSidesKm,
  checkGrid,
  insideMask,
  measureGrid,
  pictureGrid,
  ringAreaKm2,
  rowCellAreasM2,
} from '@/services/geo/grid.js';
import type { Position } from '@/services/types.js';
import { areaOf } from '../../helpers/areas.js';

/** Surface of the ellipsoid in square kilometers. */
const EARTH_KM2 = 510_065_621.724;

describe('boxSidesKm', () => {
  // Length of one degree, as tables of the WGS84 ellipsoid print it.
  it.each([
    [0, 110.574, 111.32],
    [15, 110.649, 107.55],
    [30, 110.852, 96.486],
    [45, 111.132, 78.847],
    [60, 111.412, 55.8],
    [75, 111.618, 28.902],
    [-45, 111.132, 78.847],
  ])('gives the length of a degree at latitude %i', (latitude, north, east) => {
    const { heightKm, widthKm } = boxSidesKm([10, latitude - 0.5, 11, latitude + 0.5]);
    expect(Math.abs(heightKm - north)).toBeLessThan(0.001);
    expect(Math.abs(widthKm - east)).toBeLessThan(0.001);
  });

  it('adds up to the published distance from the equator to a pole', () => {
    let sumKm = 0;
    for (let latitude = 0; latitude < 90; latitude++) {
      sumKm += boxSidesKm([0, latitude, 1, latitude + 1]).heightKm;
    }
    expect(sumKm).toBeCloseTo(10_001.965729, 5);
  });

  it('measures a box across the 180 degree meridian like any other', () => {
    const across = boxSidesKm([179.75, -17, -179.5, -16.5]);
    const beside = boxSidesKm([10, -17, 10.75, -16.5]);
    expect(across.widthKm).toBeCloseTo(beside.widthKm, 9);
    expect(across.heightKm).toBe(beside.heightKm);
  });
});

describe('boxAreaKm2', () => {
  it('gives the published surface of the ellipsoid, and half of it for a hemisphere', () => {
    expect(boxAreaKm2([-180, -90, 180, 90])).toBeCloseTo(EARTH_KM2, 1);
    expect(boxAreaKm2([-180, 0, 180, 90])).toBeCloseTo(EARTH_KM2 / 2, 1);
  });

  it('gives the size of Wyoming, whose borders are two parallels and two meridians', () => {
    // 253,335 square kilometers by the state's own figure. The surveyed borders stray a little from the lines.
    const areaKm2 = boxAreaKm2([-111.05, 41, -104.05, 45]);
    expect(Math.abs(areaKm2 / 253_335 - 1)).toBeLessThan(0.002);
  });

  it('measures a box across the 180 degree meridian like any other', () => {
    expect(boxAreaKm2([179.75, -17, -179.5, -16.5])).toBeCloseTo(
      boxAreaKm2([10, -17, 10.75, -16.5]),
      9,
    );
  });
});

describe('ringAreaKm2', () => {
  const box: Position[] = [
    [10, 50],
    [10.5, 50],
    [10.5, 50.4],
    [10, 50.4],
    [10, 50],
  ];

  it('gives a rectangular ring the area of its box, whichever way it runs', () => {
    const areaKm2 = boxAreaKm2([10, 50, 10.5, 50.4]);
    expect(ringAreaKm2(box)).toBeCloseTo(areaKm2, 6);
    expect(ringAreaKm2(box.toReversed())).toBeCloseTo(areaKm2, 6);
  });

  it('measures slanted edges', () => {
    // At the equator 0.01 degrees are 1.10574 km north and 1.1132 km east.
    const triangle: Position[] = [
      [0, 0],
      [0.01, 0],
      [0, 0.01],
      [0, 0],
    ];
    expect(ringAreaKm2(triangle)).toBeCloseTo((1.10574 * 1.1132) / 2, 5);
  });

  it('measures an unwrapped ring across the 180 degree meridian', () => {
    const moved = box.map(([longitude, latitude]): Position => [longitude + 169.7, latitude]);
    expect(ringAreaKm2(moved)).toBeCloseTo(ringAreaKm2(box), 6);
  });

  it('is 0 for a line and for nothing', () => {
    expect(
      ringAreaKm2([
        [0, 0],
        [1, 0],
        [0, 0],
      ]),
    ).toBe(0);
    expect(ringAreaKm2([])).toBe(0);
  });
});

describe('grids', () => {
  const wide = areaOf([0, 0, 1, 0.5], { widthKm: 10, heightKm: 5 });
  const tall = areaOf([0, 0, 0.5, 1], { widthKm: 5, heightKm: 10 });
  const small = areaOf([0, 0, 1, 0.5], { widthKm: 2, heightKm: 1 });

  it('puts the picture size on the longest side', () => {
    expect(pictureGrid(wide, 1000, 10)).toMatchObject({ width: 1000, height: 500, pixelM: 10 });
    expect(pictureGrid(tall, 1000, 10)).toMatchObject({ width: 500, height: 1000, pixelM: 10 });
  });

  it('never makes picture pixels finer than half the pixel of the sensor', () => {
    // 2,000 m at 5 m.
    expect(pictureGrid(small, 1024, 10)).toMatchObject({ width: 400, height: 200, pixelM: 5 });
    // At 0.3 m the size asked for is the limit.
    expect(pictureGrid(small, 1024, 0.3)).toMatchObject({ width: 1024, height: 512 });
  });

  it('measures at the pixel of the sensor, or coarser when 1,024 pixels do not reach', () => {
    expect(measureGrid(small, 20)).toMatchObject({ width: 100, height: 50, pixelM: 20 });
    const large = areaOf([0, 0, 1, 1], { widthKm: 102.4, heightKm: 51.25 });
    // 100 m pixels: 512.5 rows would fit, and half a row is left out.
    expect(measureGrid(large, 10)).toMatchObject({ width: 1024, height: 512, pixelM: 100 });
  });

  it('checks on at most 256 pixels, whatever the sensor', () => {
    expect(checkGrid(wide)).toMatchObject({ width: 256, height: 128, pixelM: 39.0625 });
    expect(checkGrid(tall)).toMatchObject({ width: 128, height: 256, pixelM: 39.0625 });
  });

  it('keeps at least one row and one column of a thin area', () => {
    const strip = areaOf([0, 0, 1, 0.001], { widthKm: 100, heightKm: 0.1 });
    expect(checkGrid(strip)).toMatchObject({ width: 256, height: 1 });
    const column = areaOf([0, 0, 0.001, 1], { widthKm: 0.1, heightKm: 100 });
    expect(checkGrid(column)).toMatchObject({ width: 1, height: 256 });
  });

  it('has one part that is the whole box', () => {
    expect(checkGrid(wide).parts).toEqual([{ bbox: [0, 0, 1, 0.5], column: 0, width: 256 }]);
  });

  it('shares the columns of a box across the 180 degree meridian by width, west first', () => {
    const across = areaOf([179.75, -1, -179.25, 0], { widthKm: 25.6, heightKm: 25.6 });
    expect(checkGrid(across)).toMatchObject({
      width: 256,
      bbox: [179.75, -1, -179.25, 0],
      parts: [
        { bbox: [179.75, -1, 180, 0], column: 0, width: 64 },
        { bbox: [-180, -1, -179.25, 0], column: 64, width: 192 },
      ],
    });
  });

  it.each([
    ['west', [179.9999, -1, -179, 0], [1, 255]],
    ['east', [179, -1, -179.9999, 0], [255, 1]],
  ] as const)('keeps a column for a sliver %s of the meridian', (_, bbox, widths) => {
    const { parts } = checkGrid(areaOf(bbox, { widthKm: 111, heightKm: 111 }));
    expect(parts.map(({ width }) => width)).toEqual(widths);
  });

  it('keeps a column for both parts of an area that is one pixel wide', () => {
    const narrow = areaOf([179.9995, -1, -179.9995, 0], { widthKm: 0.1, heightKm: 100 });
    const { parts, width } = checkGrid(narrow);
    expect(width).toBe(2);
    expect(parts.map((part) => [part.column, part.width])).toEqual([
      [0, 1],
      [1, 1],
    ]);
  });
});

describe('rowCellAreasM2', () => {
  it('adds up to the surface of the ellipsoid over a grid of the globe', () => {
    const globe = checkGrid(areaOf([-180, -90, 180, 90], { widthKm: 40_000, heightKm: 20_000 }));
    const areas = rowCellAreasM2(globe);
    expect(areas).toHaveLength(128);
    const sumM2 = areas.reduce((sum, cell) => sum + cell * globe.width, 0);
    expect(sumM2 / 1e6).toBeCloseTo(EARTH_KM2, 1);
  });

  it('starts in the north, where cells are smaller on the northern half of the globe', () => {
    const grid = checkGrid(areaOf([10, 60, 11, 61], { widthKm: 55, heightKm: 111 }));
    const areas = rowCellAreasM2(grid);
    expect(areas[0]).toBeLessThan(areas.at(-1) ?? 0);
  });

  it('counts the width of a box across the 180 degree meridian', () => {
    const sizes = { widthKm: 80, heightKm: 55 };
    const across = rowCellAreasM2(checkGrid(areaOf([179.75, -17, -179.5, -16.5], sizes)));
    const beside = rowCellAreasM2(checkGrid(areaOf([10, -17, 10.75, -16.5], sizes)));
    expect(across[0]).toBeCloseTo(beside[0] ?? 0, 6);
  });
});

describe('insideMask', () => {
  const sizes = { widthKm: 2.56, heightKm: 2.56 };

  it('is left out for an area that is its box', () => {
    const area = areaOf([0, 0, 1, 1], sizes);
    expect(insideMask(checkGrid(area), area)).toBeUndefined();
  });

  it('marks the half of the cells that a triangle holds', () => {
    const geometry: Position[][] = [
      [
        [0, 0],
        [1, 0],
        [0, 1],
        [0, 0],
      ],
    ];
    const area = areaOf([0, 0, 1, 1], sizes, { geometry });
    const mask = insideMask(checkGrid(area), area);
    // Below the diagonal of 256 by 256 cells. The centers on the diagonal are not strictly inside it.
    expect(mask).toHaveLength(256 * 256);
    const inside = mask?.reduce((sum, cell) => sum + cell, 0) ?? 0;
    expect(Math.abs(inside - (256 * 256) / 2)).toBeLessThanOrEqual(128);
  });
});
