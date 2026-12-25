/**
 * @fileoverview Tests of the painted maps: the color of every class, the shades of the backdrop, and the vote that reduces a map.
 * @module tests/services/raster/change-map.test
 */

import { describe, expect, it } from 'vitest';
import {
  grayBackdrop,
  paintChangeMap,
  paintLandCoverMap,
  paintReducedChangeMap,
  reduceGrid,
  reduceLandCover,
} from '@/services/raster/change-map.js';
import { BACKDROP_STRETCH, CHANGE_KINDS } from '@/services/reference/reference-tables.js';
import { gridAt } from '../../helpers/grids.js';

/** Red, green, and blue of #RRGGBB. */
const rgbOf = (color: string) =>
  [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16));

describe('grayBackdrop', () => {
  it('draws near infrared from 0 to 0.5 in grays from 60 to 200', () => {
    const band = Float32Array.of(-1, 0, 0.25, 0.5, 0.9, Number.NaN);
    expect(Array.from(grayBackdrop(band, BACKDROP_STRETCH.nir))).toEqual([
      60, 60, 130, 200, 200, 60,
    ]);
  });

  it('draws radar from -28 to -8 dB in the same grays', () => {
    const band = Float32Array.of(-Infinity, -28, -18, -8, 0);
    expect(Array.from(grayBackdrop(band, BACKDROP_STRETCH.vh))).toEqual([60, 60, 130, 200, 200]);
  });
});

describe('paintChangeMap', () => {
  it('paints the classes over the backdrop, and the ground left out over both', () => {
    const map = paintChangeMap(
      {
        kind: 'burned_area',
        classes: Uint8Array.of(0, 1, 2, 3, 4, 0, 4, 0, 0, 0),
        excluded: Uint8Array.of(0, 0, 0, 0, 0, 1, 2, 3, 4, 5),
      },
      Uint8Array.of(60, 61, 62, 63, 64, 65, 66, 67, 68, 69),
    );
    expect(Array.from({ length: 10 }, (_, pixel) => [...map.subarray(3 * pixel, 3 * pixel + 3)]))
      // Backdrop, the four burn classes, cloud, no data, permanent water, steep terrain, water.
      .toEqual([
        [60, 60, 60],
        [0xfe, 0xe0, 0x8b],
        [0xfd, 0xae, 0x61],
        [0xf4, 0x6d, 0x43],
        [0xa5, 0x00, 0x26],
        [0x28, 0x28, 0x28],
        [0x28, 0x28, 0x28],
        [0x56, 0xb4, 0xe9],
        [0x7f, 0x55, 0x39],
        [0x56, 0xb4, 0xe9],
      ]);
  });

  it.each([
    ['vegetation', ['#D55E00', '#009E73']],
    ['open_water', ['#0072B2', '#D55E00', '#56B4E9']],
    ['new_water_radar', ['#0072B2']],
  ] as const)('takes the colors of %s from its own classes', (kind, colors) => {
    const classes = Uint8Array.from(colors, (_, index) => index + 1);
    const nothing = new Uint8Array(colors.length);
    const map = paintChangeMap({ kind, classes, excluded: nothing }, nothing);
    expect(Array.from(map)).toEqual(colors.flatMap(rgbOf));
  });
});

describe('paintLandCoverMap', () => {
  it('paints every code of the map files, and codes without a class as no data', () => {
    const map = paintLandCoverMap(Uint8Array.of(0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 255));
    expect(Array.from(map)).toEqual(
      [
        '#282828',
        '#419BDF',
        '#397D49',
        '#282828',
        '#7A87C6',
        '#E49635',
        '#C4281B',
        '#A59B8F',
        '#A8EBFF',
        '#282828',
        '#E3E2C3',
        '#282828',
      ].flatMap(rgbOf),
    );
  });
});

describe('the backdrop', () => {
  it('is drawn in 29 shades with both ends exact, none more than 2 from its gray', () => {
    const grays = Uint8Array.from({ length: 141 }, (_, index) => 60 + index);
    const nothing = new Uint8Array(grays.length);
    const map = paintChangeMap({ kind: 'vegetation', classes: nothing, excluded: nothing }, grays);
    const shades = Array.from(grays, (_, pixel) => [...map.subarray(3 * pixel, 3 * pixel + 3)]);
    expect(shades.every(([red, green, blue]) => red === green && green === blue)).toBe(true);
    expect(shades[0]).toEqual([60, 60, 60]);
    expect(shades.at(-1)).toEqual([200, 200, 200]);
    expect(new Set(shades.map(([red]) => red)).size).toBe(29);
    const moved = shades.map(([red = 0], index) => Math.abs(red - (60 + index)));
    expect(Math.max(...moved)).toBe(2);
  });
});

describe('reduceGrid', () => {
  it('returns the same grid when its longest side already fits sizePx', () => {
    const grid = gridAt([0, 0], [128, 64], { eastM: 10, southM: 10 });
    expect(reduceGrid(grid, 128)).toBe(grid);
    expect(reduceGrid(grid, 1024)).toBe(grid);
  });

  it('scales landscape and portrait grids proportionally and updates pixelM', () => {
    const landscape = gridAt([0, 0], [1024, 588], { eastM: 20, southM: 20 });
    expect(reduceGrid(landscape, 128)).toMatchObject({
      width: 128,
      height: 74,
      pixelM: 160,
      parts: [{ bbox: landscape.bbox, column: 0, width: 128 }],
    });

    const portrait = gridAt([0, 0], [588, 1024], { eastM: 20, southM: 20 });
    expect(reduceGrid(portrait, 128)).toMatchObject({
      width: 74,
      height: 128,
      pixelM: 160,
      parts: [{ bbox: portrait.bbox, column: 0, width: 74 }],
    });

    const thin = gridAt([0, 0], [1000, 2], { eastM: 10, southM: 10 });
    expect(reduceGrid(thin, 64)).toMatchObject({ width: 64, height: 1 });
  });

  it('scales 180°-meridian split parts proportionally and keeps at least one column per part', () => {
    const base = gridAt([0, 0], [128, 4], { eastM: 10, southM: 10 });
    const [, south, , north] = base.bbox;
    const split = {
      ...base,
      parts: [
        { bbox: [179.999, south, 180, north] as const, column: 0, width: 48 },
        { bbox: [-180, south, -179.998, north] as const, column: 48, width: 80 },
      ],
    };
    expect(reduceGrid(split, 64).parts).toEqual([
      { bbox: split.parts[0]?.bbox, column: 0, width: 24 },
      { bbox: split.parts[1]?.bbox, column: 24, width: 40 },
    ]);

    const tallSplit = {
      ...gridAt([0, 0], [4, 1000], { eastM: 10, southM: 10 }),
      parts: [
        { bbox: [179.999, south, 180, north] as const, column: 0, width: 2 },
        { bbox: [-180, south, -179.998, north] as const, column: 2, width: 2 },
      ],
    };
    expect(reduceGrid(tallSplit, 64)).toMatchObject({
      width: 2,
      height: 64,
      parts: [
        { column: 0, width: 1 },
        { column: 1, width: 1 },
      ],
    });
  });
});

describe('paintReducedChangeMap', () => {
  const pixelsOf = (rgb: Uint8Array) =>
    Array.from({ length: rgb.length / 3 }, (_, i) => [...rgb.subarray(3 * i, 3 * i + 3)]);

  it('votes by majority over mapped pixel centers, breaking ties in legend order with unchanged last', () => {
    // 4x1 -> 2x1: bin 0 = {0, 1}, bin 1 = {2, 3}.
    const src = gridAt([0, 0], [4, 1], { eastM: 10, southM: 10 });
    const out = gridAt([0, 0], [2, 1], { eastM: 20, southM: 20 });

    // Bin 0 ties class 1 (#FEE08B) and class 4 (#A50026) -> class 1 wins.
    // Bin 1 ties class 4 (#A50026) and exclusion cloud (#282828) -> class 4 wins (classes precede exclusions).
    const tiedClasses = paintReducedChangeMap(
      {
        kind: 'burned_area',
        classes: Uint8Array.of(4, 1, 4, 0),
        excluded: Uint8Array.of(0, 0, 0, 1),
      },
      Uint8Array.of(100, 100, 100, 100),
      src,
      out,
    );
    expect(pixelsOf(tiedClasses)).toEqual([rgbOf('#FEE08B'), rgbOf('#A50026')]);

    // Bin 0 ties snow (#A8EBFF) and water (#56B4E9) -> water wins (earlier in table).
    // Bin 1 ties snow (#A8EBFF) and unchanged -> snow wins (unchanged last).
    const tiedExclusions = paintReducedChangeMap(
      {
        kind: 'burned_area',
        classes: Uint8Array.of(0, 0, 0, 0),
        excluded: Uint8Array.of(6, 5, 6, 0),
      },
      Uint8Array.of(100, 100, 100, 180),
      src,
      out,
    );
    expect(pixelsOf(tiedExclusions)).toEqual([rgbOf('#56B4E9'), rgbOf('#A8EBFF')]);
  });

  it('combines cloud and no_data into one #282828 vote and averages only unchanged gray pixels', () => {
    // 5x1 -> 2x1: bin 0 = {0, 1} (centers 0.5, 1.5 -> floor(0.2)=0, floor(0.6)=0);
    // bin 1 = {2, 3, 4} (centers 2.5, 3.5, 4.5 -> floor(1.0)=1, floor(1.4)=1, floor(1.8)=1).
    const src = gridAt([0, 0], [5, 1], { eastM: 10, southM: 10 });
    const out = gridAt([0, 0], [2, 1], { eastM: 25, southM: 25 });

    // Bin 0: 1 cloud + 1 no_data -> 2 votes for #282828.
    // Bin 1: 1 high burn (gray 200 ignored) + 2 unchanged (grays 80 and 121 -> mean 100.5 -> the shade 100).
    const rgb = paintReducedChangeMap(
      {
        kind: 'burned_area',
        classes: Uint8Array.of(0, 0, 4, 0, 0),
        excluded: Uint8Array.of(1, 2, 0, 0, 0),
      },
      Uint8Array.of(70, 70, 200, 80, 121),
      src,
      out,
    );
    expect(pixelsOf(rgb)).toEqual([rgbOf('#282828'), [100, 100, 100]]);

    // Verify 1 cloud + 1 no_data beats 1 class in a 3-pixel bin.
    const cloudPlusNoData = paintReducedChangeMap(
      {
        kind: 'open_water',
        classes: Uint8Array.of(0, 0, 1, 0, 0),
        excluded: Uint8Array.of(0, 0, 0, 1, 2),
      },
      Uint8Array.of(90, 90, 90, 90, 90),
      src,
      out,
    );
    expect(pixelsOf(cloudPlusNoData)[1]).toEqual(rgbOf('#282828'));
  });

  it.each(CHANGE_KINDS)('reduces %s identically when outGrid matches grid', (kind) => {
    const grid = gridAt([0, 0], [3, 1], { eastM: 10, southM: 10 });
    const result = {
      kind,
      classes: Uint8Array.of(1, 0, 0),
      excluded: Uint8Array.of(0, 2, 0),
    };
    const backdrop = Uint8Array.of(60, 120, 180);
    expect(paintReducedChangeMap(result, backdrop, grid, grid)).toEqual(
      paintChangeMap(result, backdrop),
    );
  });
});

describe('reduceLandCover', () => {
  const src = gridAt([0, 0], [4, 1], { eastM: 10, southM: 10 });
  const out = gridAt([0, 0], [2, 1], { eastM: 20, southM: 20 });

  it('breaks ties in LAND_COVER order with dark last, and pools outside + unmapped inside as dark', () => {
    // Bin 0: trees (2) vs water (1) -> water wins (earlier in LAND_COVER).
    // Bin 1: 1 outside + 1 cloud (10) -> dark wins (2 votes) with BOTH flags set.
    const reduced = reduceLandCover(
      Uint8Array.of(2, 1, 5, 10),
      Uint8Array.of(1, 1, 0, 1),
      src,
      out,
    );
    expect(Array.from(reduced.codes)).toEqual([1, 0]);
    expect(reduced.hasOutside).toBe(true);
    expect(reduced.hasNoDataOrCloud).toBe(true);
  });

  it('tracks outside and no-data/cloud flags from winning dark pixels alone', () => {
    // Bin 0: 1 water + 1 cloud -> water wins tie (cloud vanishes!).
    // Bin 1: 2 outside (with crops underneath) -> dark wins from outside alone.
    const outsideOnly = reduceLandCover(
      Uint8Array.of(1, 10, 5, 5),
      Uint8Array.of(1, 1, 0, 0),
      src,
      out,
    );
    expect(Array.from(outsideOnly.codes)).toEqual([1, 0]);
    expect(outsideOnly.hasOutside).toBe(true);
    expect(outsideOnly.hasNoDataOrCloud).toBe(false);

    // Every bin won by a class -> both dark flags false despite dark source pixels.
    const noDarkWinner = reduceLandCover(
      Uint8Array.of(1, 10, 2, 5),
      Uint8Array.of(1, 1, 1, 0),
      src,
      out,
    );
    expect(Array.from(noDarkWinner.codes)).toEqual([1, 2]);
    expect(noDarkWinner.hasOutside).toBe(false);
    expect(noDarkWinner.hasNoDataOrCloud).toBe(false);
  });
});
