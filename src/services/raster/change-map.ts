/**
 * @fileoverview Maps painted from class arrays, as interleaved RGB for the JPEG encoder.
 * @module services/raster/change-map
 */

import { bytesFrom } from '@/services/raster/pixel-values.js';
import {
  BACKDROP_GRAY,
  CHANGE_CLASSES,
  EXCLUSION_REASONS,
  EXCLUSIONS,
  LAND_COVER,
  MAP_NO_DATA_COLOR,
} from '@/services/reference/reference-tables.js';
import type { ChangeResult } from '@/services/types.js';

/** Turns a gray value into a color packed as 0xRRGGBB. */
const GRAY = 0x010101;

/**
 * Gray backdrop of a change map from one band, inside `BACKDROP_GRAY`. A value that is not a number gets the darkest gray.
 * @param values Reflectance, or decibels for radar.
 * @param stretch The entry of `BACKDROP_STRETCH` for the band.
 */
export function grayBackdrop(
  values: Float32Array,
  { hi, lo }: { readonly hi: number; readonly lo: number },
): Uint8Array {
  const { darkest, lightest } = BACKDROP_GRAY;
  return bytesFrom(values, (value) => {
    const share = (value - lo) / (hi - lo);
    // A share that is not a number fails the test.
    return share > 0 ? darkest + Math.min(share, 1) * (lightest - darkest) : darkest;
  });
}

/**
 * Paints a change map: class colors of `CHANGE_CLASSES[result.kind]` over a gray backdrop, and the colors of `EXCLUSIONS` where ground was left out.
 * @param backdrop One gray value per pixel, as `grayBackdrop` returns them.
 */
export function paintChangeMap(
  { classes, excluded, kind }: ChangeResult,
  backdrop: Uint8Array,
): Uint8Array {
  // Code 0 of both arrays has no color of its own.
  const classColors = [undefined, ...CHANGE_CLASSES[kind].map(({ color }) => packedColor(color))];
  const exclusionColors = [
    undefined,
    ...EXCLUSION_REASONS.map((reason) => packedColor(EXCLUSIONS[reason].color)),
  ];
  return paint(
    classes.length,
    (pixel) =>
      exclusionColors[excluded[pixel] ?? 0] ??
      classColors[classes[pixel] ?? 0] ??
      (backdrop[pixel] ?? 0) * GRAY,
  );
}

/**
 * Paints a land cover map in the colors of `LAND_COVER`. Codes without a class get `MAP_NO_DATA_COLOR`.
 * @param classes Codes as the maps store them.
 */
export function paintLandCoverMap(classes: Uint8Array): Uint8Array {
  const noData = packedColor(MAP_NO_DATA_COLOR);
  const colors = new Uint32Array(256).fill(noData);
  for (const { code, color } of Object.values(LAND_COVER)) colors[code] = packedColor(color);
  return paint(classes.length, (pixel) => colors[classes[pixel] ?? 0] ?? noData);
}

/** Interleaved RGB from the packed color of every pixel. */
function paint(pixels: number, colorOf: (pixel: number) => number): Uint8Array {
  const rgb = new Uint8Array(3 * pixels);
  for (let pixel = 0; pixel < pixels; pixel++) {
    const color = colorOf(pixel);
    // A byte array keeps the low 8 bits of what it is given.
    rgb[3 * pixel] = color >> 16;
    rgb[3 * pixel + 1] = color >> 8;
    rgb[3 * pixel + 2] = color;
  }
  return rgb;
}

/** 0xRRGGBB from #RRGGBB. */
function packedColor(color: string): number {
  return Number.parseInt(color.slice(1), 16);
}
