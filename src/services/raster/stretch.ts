/**
 * @fileoverview The fixed linear stretch from band values to picture brightness.
 * @module services/raster/stretch
 */

import type { BandValues } from '@/services/types.js';

/**
 * Writes one band into one channel of an interleaved RGB picture as `trunc(clamp((value - lo) / (hi - lo), 0, 1) × 255)`, the rule of the upstream renderers.
 * A value that is not a number becomes 0.
 * @param lo Value shown as 0, in the units of `values`: stored integers for optical bands, decibels for radar.
 * @param hi Value shown as 255, in the same units.
 * @param out 3 bytes for each value. The other two channels are left as they are.
 * @param channel 0 red, 1 green, 2 blue.
 */
export function stretchBand(
  values: BandValues,
  lo: number,
  hi: number,
  out: Uint8Array,
  channel: 0 | 1 | 2,
): void {
  for (let index = 0; index < values.length; index++) {
    const share = ((values[index] ?? 0) - lo) / (hi - lo);
    // Storing in a byte array cuts the fraction off. A share that is not a number fails the first test.
    out[3 * index + channel] = share > 0 ? Math.min(share, 1) * 255 : 0;
  }
}
