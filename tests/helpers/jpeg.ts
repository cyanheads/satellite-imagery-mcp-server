/**
 * @fileoverview Reads JPEG files with `jpeg-js`, a decoder that shares no code with the server's encoder.
 * @module tests/helpers/jpeg
 */

import { decode } from 'jpeg-js';

/** A decoded picture: interleaved red, green, blue, rows from north to south. */
export interface Picture {
  height: number;
  rgb: Uint8Array;
  width: number;
}

/** Decodes a JPEG file. Throws when it is not one. */
export function decodeJpeg(file: Uint8Array): Picture {
  const { data, height, width } = decode(file, { useTArray: true, formatAsRGBA: false });
  return { width, height, rgb: data };
}

/** Red, green, and blue of one pixel. */
export function pixelAt({ rgb, width }: Picture, column: number, row: number): number[] {
  const start = 3 * (row * width + column);
  return [...rgb.subarray(start, start + 3)];
}
