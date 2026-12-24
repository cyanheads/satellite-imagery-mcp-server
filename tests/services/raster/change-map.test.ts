/**
 * @fileoverview Tests of the painted maps: the color of every class, and that a reader can still tell the colors apart in the JPEG file.
 * @module tests/services/raster/change-map.test
 */

import { describe, expect, it } from 'vitest';
import { grayBackdrop, paintChangeMap, paintLandCoverMap } from '@/services/raster/change-map.js';
import { encodeJpeg } from '@/services/raster/jpeg-encoder.js';
import {
  BACKDROP_STRETCH,
  CHANGE_CLASSES,
  CHANGE_EXCLUSIONS,
  CHANGE_KINDS,
  EXCLUSION_REASONS,
  EXCLUSIONS,
  LAND_COVER,
  LIMITS,
} from '@/services/reference/reference-tables.js';
import { decodeJpeg, pixelAt } from '../../helpers/jpeg.js';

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

describe('a map as a JPEG file', () => {
  const SIDE = 9;

  /** Colors around the middle of a square patch, one pixel away from its edge, after a map of patches was encoded and decoded. */
  function patchesAfterJpeg(rgb: Uint8Array, patches: number): number[][][] {
    const picture = decodeJpeg(encodeJpeg(rgb, patches * SIDE, SIDE, LIMITS.mapQuality));
    return Array.from({ length: patches }, (_, patch) =>
      Array.from({ length: (SIDE - 2) ** 2 }, (_, pixel) =>
        pixelAt(
          picture,
          patch * SIDE + 1 + (pixel % (SIDE - 2)),
          1 + Math.floor(pixel / (SIDE - 2)),
        ),
      ),
    );
  }

  /** The legend color closest to a color. */
  function nearest(color: readonly number[], legend: readonly string[]): string | undefined {
    const distance = (entry: string) =>
      rgbOf(entry).reduce((sum, value, channel) => sum + (value - (color[channel] ?? 0)) ** 2, 0);
    return legend.toSorted((a, b) => distance(a) - distance(b))[0];
  }

  /** Repeats one cell per patch over the pixels of the patches. */
  const spread = (cells: readonly number[]) =>
    Uint8Array.from(
      { length: cells.length * SIDE * SIDE },
      (_, pixel) => cells[Math.floor(pixel / SIDE) % cells.length] ?? 0,
    );

  it.each(CHANGE_KINDS.flatMap((kind) => [60, 130, 200].map((gray) => [kind, gray] as const)))(
    'keeps every color of %s nearest to its own legend entry, on gray %d',
    (kind, gray) => {
      const classes = CHANGE_CLASSES[kind].map(({ color }, index) => ({
        color,
        codes: [index + 1, 0],
      }));
      const left = CHANGE_EXCLUSIONS[kind].map((reason) => ({
        color: EXCLUSIONS[reason].color,
        codes: [0, EXCLUSION_REASONS.indexOf(reason) + 1],
      }));
      // Backdrop on both sides of every color, and the colors next to each other after that.
      const backdrop = { color: undefined, codes: [0, 0] };
      const colored = [...classes, ...left];
      const cells = [...colored.flatMap((cell) => [backdrop, cell]), backdrop, ...colored];
      const map = paintChangeMap(
        {
          kind,
          classes: spread(cells.map(({ codes }) => codes[0] ?? 0)),
          excluded: spread(cells.map(({ codes }) => codes[1] ?? 0)),
        },
        new Uint8Array(cells.length * SIDE * SIDE).fill(gray),
      );
      const legend = [...new Set(colored.map(({ color }) => color))];
      for (const [index, pixels] of patchesAfterJpeg(map, cells.length).entries()) {
        const own = cells[index]?.color;
        if (!own) continue;
        expect(new Set(pixels.map((color) => nearest(color, legend)))).toEqual(new Set([own]));
      }
    },
  );

  it('keeps every land cover color nearest to its own legend entry', () => {
    const covers = Object.values(LAND_COVER);
    const legend = covers.map(({ color }) => color);
    const map = paintLandCoverMap(spread(covers.map(({ code }) => code)));
    const seen = patchesAfterJpeg(map, covers.length).map((pixels) => [
      ...new Set(pixels.map((color) => nearest(color, legend))),
    ]);
    expect(seen).toEqual(legend.map((color) => [color]));
  });
});
