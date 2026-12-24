/**
 * @fileoverview Tests of the picture of a land cover map, read back with a decoder of its own.
 * @module tests/mcp-server/tools/get-land-cover/cover-map.test
 */

import { describe, expect, it } from 'vitest';
import { drawCoverMap } from '@/mcp-server/tools/get-land-cover/cover-map.js';
import type { MeasuredArea } from '@/mcp-server/tools/shared/measured-area.js';
import { gridAt } from '../../../helpers/grids.js';
import { decodeJpeg, pixelAt } from '../../../helpers/jpeg.js';
import { CODE } from '../../../helpers/land-cover-maps.js';

const { cloud, crops, noData, trees, water } = CODE;

/** 128 by 4 cells of 10 m. A cell becomes 8 by 8 picture pixels. */
const COLUMNS = 128;
const ROWS = 4;
const grid = gridAt([-0.36, 39.34], [COLUMNS, ROWS], { eastM: 10, southM: 10 });
/** The picture does not depend on the sizes of the cells. */
const measured = (inside?: Uint8Array): MeasuredArea => ({
  areaKm2: 0,
  cellAreasM2: new Float64Array(ROWS),
  grid,
  ...(inside && { inside }),
});
const cells = (toValue: (column: number, row: number) => number) =>
  Uint8Array.from({ length: COLUMNS * ROWS }, (_, cell) =>
    toValue(cell % COLUMNS, Math.floor(cell / COLUMNS)),
  );

const COLORS = new Map<number, number[]>([
  [water, [0x41, 0x9b, 0xdf]],
  [trees, [0x39, 0x7d, 0x49]],
  [crops, [0xe4, 0x96, 0x35]],
]);
const DARK = [0x28, 0x28, 0x28];
/** The file keeps color at half the resolution. Any two of the colors above lie 85 or more apart in one channel. */
const CLOSE = 20;

/** Furthest that any channel in the middle of a cell lies from the color its code should have. */
function furthest(jpeg: Uint8Array, codeAt: (column: number, row: number) => number): number {
  const picture = decodeJpeg(jpeg);
  const distances = Array.from(cells(codeAt), (code, cell) => {
    const [column, row] = [cell % COLUMNS, Math.floor(cell / COLUMNS)];
    const shown = pixelAt(picture, column * 8 + 4, row * 8 + 4);
    const wanted = COLORS.get(code) ?? DARK;
    return Math.max(...wanted.map((value, channel) => Math.abs(value - (shown[channel] ?? 0))));
  });
  return Math.max(...distances);
}

describe('drawCoverMap', () => {
  it('repeats every cell in both directions, in its place', () => {
    const codeAt = (column: number, row: number) => [water, trees, crops][(column + row) % 3] ?? 0;
    const { grid: picture, jpeg } = drawCoverMap(cells(codeAt), measured());
    // 1024 pixels over 128 cells.
    expect(picture).toEqual({
      bbox: grid.bbox,
      width: 1024,
      height: 32,
      pixelM: 1.25,
      parts: [{ bbox: grid.bbox, column: 0, width: 1024 }],
    });
    expect(decodeJpeg(jpeg)).toMatchObject({ width: 1024, height: 32 });
    expect(furthest(jpeg, codeAt)).toBeLessThan(CLOSE);
  });

  it('keeps the parts of a grid across the 180° meridian side by side', () => {
    const [, south, , north] = grid.bbox;
    const parts = [
      { bbox: [179.999, south, 180, north] as const, column: 0, width: 48 },
      { bbox: [-180, south, -179.998, north] as const, column: 48, width: 80 },
    ];
    const { grid: picture } = drawCoverMap(
      cells(() => water),
      { ...measured(), grid: { ...grid, parts } },
    );
    expect(picture.parts).toEqual([
      { ...parts[0], width: 384 },
      { ...parts[1], column: 384, width: 640 },
    ]);
  });

  it('leaves the cells outside a geometry dark, and their classes out of the legend', () => {
    const inside = cells((column) => (column < 64 ? 1 : 0));
    const { jpeg, legend } = drawCoverMap(
      cells((column) => (column < 64 ? water : crops)),
      measured(inside),
    );
    expect(furthest(jpeg, (column) => (column < 64 ? water : noData))).toBeLessThan(CLOSE);
    expect(legend).toEqual([
      { color: '#419BDF', label: 'water' },
      { color: '#282828', label: 'outside the geometry' },
    ]);
  });
});

describe('the dark color in the legend', () => {
  const halves = (west: number, east: number) => cells((column) => (column < 64 ? west : east));
  const last = (codes: Uint8Array, inside?: Uint8Array) =>
    drawCoverMap(codes, measured(inside)).legend.at(-1);

  it.each([
    ['cloud', cloud],
    ['no data', noData],
    ['a code without a class', 3],
  ])('is named for %s', (_, code) => {
    expect(last(halves(water, code))).toEqual({ color: '#282828', label: 'no data or cloud' });
  });

  it('is named for both when a geometry has ground without a class', () => {
    expect(last(halves(cloud, water), halves(1, 0))?.label).toBe(
      'outside the geometry, or no data or cloud',
    );
  });

  it('is absent when every cell shows a class, in a geometry that fills its box too', () => {
    expect(last(halves(water, trees))?.label).toBe('trees');
    expect(
      last(
        halves(water, trees),
        cells(() => 1),
      )?.label,
    ).toBe('trees');
  });

  it('says nothing of cloud that lies outside the geometry', () => {
    expect(last(halves(water, cloud), halves(1, 0))?.label).toBe('outside the geometry');
  });
});

describe('sizePx on drawCoverMap', () => {
  it('leaves maps unchanged for sizePx >= 1024 and caps small-map enlargement below 1024', () => {
    const sample = cells((column) => (column < 64 ? water : trees));
    const atDefault = drawCoverMap(sample, measured());
    const at2048 = drawCoverMap(sample, measured(), 2048);
    expect(at2048.grid).toEqual(atDefault.grid);
    expect(at2048.jpeg).toEqual(atDefault.jpeg);

    // 128 cells -> floor(300 / 128) = 2 -> 256x8.
    const at300 = drawCoverMap(sample, measured(), 300);
    expect(at300.grid).toMatchObject({ width: 256, height: 8, pixelM: 5 });
    expect(decodeJpeg(at300.jpeg)).toMatchObject({ width: 256, height: 8 });

    // 128 cells with sizePx 128 -> 1x (no enlargement, no downsampling).
    const at128 = drawCoverMap(sample, measured(), 128);
    expect(at128.grid).toMatchObject({ width: 128, height: 4, pixelM: 10 });
  });

  it('downsamples when larger than sizePx, updating split parts and rebuilding the legend', () => {
    const [, south, , north] = grid.bbox;
    const parts = [
      { bbox: [179.999, south, 180, north] as const, column: 0, width: 48 },
      { bbox: [-180, south, -179.998, north] as const, column: 48, width: 80 },
    ];
    // 128x4 -> 64x2 (2x2 source pixels per output pixel).
    // Put a single crops pixel in a water cell (vanishes!) and a single cloud pixel in a trees cell (vanishes!),
    // while the east quarter is outside the geometry (wins #282828).
    const codes = cells((column, row) => {
      if (column === 0 && row === 0) return crops;
      if (column === 64 && row === 0) return cloud;
      return column < 64 ? water : trees;
    });
    const inside = cells((column) => (column < 96 ? 1 : 0));
    const reduced = drawCoverMap(codes, { ...measured(inside), grid: { ...grid, parts } }, 64);

    expect(reduced.grid).toEqual({
      bbox: grid.bbox,
      width: 64,
      height: 2,
      pixelM: 20,
      parts: [
        { bbox: parts[0]?.bbox, column: 0, width: 24 },
        { bbox: parts[1]?.bbox, column: 24, width: 40 },
      ],
    });
    expect(decodeJpeg(reduced.jpeg)).toMatchObject({ width: 64, height: 2 });
    // crops and cloud vanished; outside the geometry won dark pixels.
    expect(reduced.legend).toEqual([
      { color: '#419BDF', label: 'water' },
      { color: '#397D49', label: 'trees' },
      { color: '#282828', label: 'outside the geometry' },
    ]);

    // When a cell of cloud survives beside outside, the combined label appears.
    const withCloudBlock = cells((column) => {
      if (column < 64) return water;
      if (column < 66) return cloud;
      return trees;
    });
    expect(drawCoverMap(withCloudBlock, measured(inside), 64).legend.at(-1)).toEqual({
      color: '#282828',
      label: 'outside the geometry, or no data or cloud',
    });

    // When every output pixel wins a class despite a single outside pixel, #282828 is omitted.
    const oneOutside = cells((column, row) => (column === 0 && row === 0 ? 0 : 1));
    expect(
      drawCoverMap(
        cells(() => water),
        measured(oneOutside),
        64,
      ).legend,
    ).toEqual([{ color: '#419BDF', label: 'water' }]);
  });
});
