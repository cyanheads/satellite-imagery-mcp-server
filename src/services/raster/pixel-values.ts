/**
 * @fileoverview New pixel arrays worked out from other ones. `Uint8Array.from(values, convert)` gives the same result through an iterator, which on Node blocks the server for a tenth of a second on every array of a million pixels.
 * @module services/raster/pixel-values
 */

import type { BandValues } from '@/services/types.js';

/** Result for one pixel from its value and its place. */
type Convert = (value: number, pixel: number) => number;

/** Bytes, one for each value. */
export function bytesFrom(values: BandValues, convert: Convert): Uint8Array {
  return fill(new Uint8Array(values.length), values, convert);
}

/** 32-bit floats, one for each value. */
export function floatsFrom(values: BandValues, convert: Convert): Float32Array {
  return fill(new Float32Array(values.length), values, convert);
}

function fill<T extends Float32Array | Uint8Array>(
  results: T,
  values: BandValues,
  convert: Convert,
): T {
  for (let pixel = 0; pixel < results.length; pixel++) {
    results[pixel] = convert(values[pixel] ?? 0, pixel);
  }
  return results;
}
