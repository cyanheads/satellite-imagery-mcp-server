/**
 * @fileoverview Tests of the JPEG encoder: what `jpeg-js`, which shares no code with it, reads back, and the tables of the file against the ones `jpeg-js` writes.
 * @module tests/services/raster/jpeg-encoder.test
 */

import { encode } from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import { encodeJpeg } from '@/services/raster/jpeg-encoder.js';
import { decodeJpeg, type Picture, pixelAt } from '../../helpers/jpeg.js';
import { seededRandom } from '../../helpers/random.js';

type Paint = (x: number, y: number) => readonly number[];

/** A picture painted pixel by pixel. */
function painted(width: number, height: number, paint: Paint): Picture {
  const rgb = new Uint8Array(3 * width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rgb.set(paint(x, y), 3 * (y * width + x));
  }
  return { rgb, width, height };
}

const throughJpeg = ({ height, rgb, width }: Picture, quality?: number) =>
  decodeJpeg(encodeJpeg(rgb, width, height, quality));

const brightness = ([red = 0, green = 0, blue = 0]: ArrayLike<number> & Iterable<number>) =>
  0.299 * red + 0.587 * green + 0.114 * blue;

/** Root of the mean squared difference in brightness. */
function brightnessError(before: Picture, after: Picture): number {
  let sum = 0;
  for (let start = 0; start < before.rgb.length; start += 3) {
    const difference =
      brightness(before.rgb.subarray(start, start + 3)) -
      brightness(after.rgb.subarray(start, start + 3));
    sum += difference ** 2;
  }
  return Math.sqrt(sum / (before.width * before.height));
}

/** Largest difference in any channel. */
const largestError = (before: Picture, after: Picture) =>
  before.rgb.reduce(
    (largest, value, index) => Math.max(largest, Math.abs(value - (after.rgb[index] ?? 0))),
    0,
  );

/** Body of the first segment with a marker. */
function segment(file: Uint8Array, marker: number): number[] {
  let start = 2;
  while (file[start + 1] !== marker) {
    start += 2 + (file[start + 2] ?? 0) * 256 + (file[start + 3] ?? 0);
  }
  const length = (file[start + 2] ?? 0) * 256 + (file[start + 3] ?? 0);
  return Array.from(file.subarray(start + 4, start + 2 + length));
}

describe('encodeJpeg', () => {
  it('keeps the size and a flat color of a picture of any size', () => {
    // Up to two units of 16 pixels and one more, so that a unit is cut at every place, on either side.
    for (let side = 1; side <= 33; side++) {
      for (const [width, height] of [
        [side, 34 - side],
        [side, 1],
        [1, side],
      ] as const) {
        const picture = painted(width, height, () => [90, 140, 30]);
        const read = throughJpeg(picture);
        expect([read.width, read.height]).toEqual([width, height]);
        expect(largestError(picture, read)).toBeLessThanOrEqual(3);
      }
    }
  });

  it.each([
    [1, 2048],
    [2048, 1],
    [415, 530],
    [2048, 128],
  ])('takes a picture of %d x %d', (width, height) => {
    // Steps of 32 pixels in each direction, 4 levels a step at most, so no unit holds an edge that is not its own.
    const picture = painted(width, height, (x, y) => [
      (x >> 5) * 3,
      (y >> 5) * 3,
      ((x >> 5) + (y >> 5)) * 2,
    ]);
    const read = throughJpeg(picture);
    expect([read.width, read.height]).toEqual([width, height]);
    expect(brightnessError(picture, read)).toBeLessThan(1);
  });

  it.each([
    ['white', [255, 255, 255]],
    ['black', [0, 0, 0]],
    ['red', [255, 0, 0]],
    ['green', [0, 255, 0]],
    ['blue', [0, 0, 255]],
  ])('keeps pure %s', (_, color) => {
    const picture = painted(24, 24, () => color);
    expect(largestError(picture, throughJpeg(picture))).toBeLessThanOrEqual(3);
  });

  it('keeps the brightness of pure noise at quality 100', () => {
    const random = seededRandom(5);
    // At a byte or more for each pixel, the file is far larger than that of a photograph.
    const picture = painted(131, 127, () => Array(3).fill(Math.floor(256 * random())));
    // Every step of the quantizer is 1 there, so no coefficient is off by more than a half and neither is the mean error. Rounding the three channels adds up to another half.
    expect(brightnessError(picture, throughJpeg(picture, 100))).toBeLessThan(1);
  });

  it('keeps colors that run smoothly across the picture', () => {
    const picture = painted(100, 90, (x, y) => [2 * x, 2 * y, 255 - x - y]);
    // Color is the mean of 2 × 2 pixels, half a step of 2 away from each. Rounding adds up to 3.
    expect(largestError(picture, throughJpeg(picture, 100))).toBeLessThanOrEqual(4);
  });

  it('takes the largest steps there are, from black to white in blocks of 8 pixels', () => {
    const picture = painted(64, 64, (x, y) => Array(3).fill(((x >> 3) + (y >> 3)) % 2 ? 255 : 0));
    expect(largestError(picture, throughJpeg(picture, 100))).toBeLessThanOrEqual(1);
    expect(largestError(picture, throughJpeg(picture, 1))).toBeLessThanOrEqual(8);
  });

  it('puts every color at its place', () => {
    const corners = painted(32, 32, (x, y) => [x < 16 ? 0 : 200, y < 16 ? 0 : 200, 100]);
    const read = throughJpeg(corners);
    for (const [column, row] of [
      [4, 4],
      [28, 4],
      [4, 28],
      [28, 28],
    ] as const) {
      const wanted = pixelAt(corners, column, row);
      const found = pixelAt(read, column, row);
      for (const [channel, value] of wanted.entries()) {
        expect(Math.abs(value - (found[channel] ?? -99))).toBeLessThanOrEqual(3);
      }
    }
  });

  it('repeats the last column and row past the edge, so a single one keeps its color', () => {
    // Column 16 and row 16 stand alone in units of 16 pixels. Repeated, they fill them with one color.
    const picture = painted(17, 17, (x, y) => (x === 16 || y === 16 ? [255, 0, 0] : [0, 0, 255]));
    expect(largestError(picture, throughJpeg(picture))).toBeLessThanOrEqual(3);
  });

  it('halves the detail of color and not that of brightness', () => {
    // Two colors of the same brightness, column by column, become their mean. Black and white stay apart.
    const colors = painted(16, 16, (x) => (x % 2 ? [200, 60, 100] : [0, 162, 100]));
    const [red = 0, green = 0] = pixelAt(throughJpeg(colors, 100), 8, 8);
    expect(Math.abs(red - 100)).toBeLessThanOrEqual(3);
    expect(Math.abs(green - 111)).toBeLessThanOrEqual(3);
    const stripes = painted(16, 16, (x) => Array(3).fill(x % 2 ? 255 : 0));
    expect(largestError(stripes, throughJpeg(stripes, 100))).toBeLessThanOrEqual(2);
  });

  it.each([1, 30, 50, 82, 90, 100])('writes the standard tables for quality %d', (quality) => {
    const file = encodeJpeg(new Uint8Array(3), 1, 1, quality);
    const theirs = encode({ width: 1, height: 1, data: Buffer.alloc(4) }, quality).data;
    const QUANTIZERS = 0xdb;
    const HUFFMAN = 0xc4;
    expect(segment(file, QUANTIZERS)).toEqual(segment(theirs, QUANTIZERS));
    expect(segment(file, HUFFMAN)).toEqual(segment(theirs, HUFFMAN));
  });

  it('uses quality 82 unless told otherwise', () => {
    const random = seededRandom(9);
    const { rgb } = painted(32, 32, () => [256 * random(), 256 * random(), 256 * random()]);
    expect(encodeJpeg(rgb, 32, 32)).toEqual(encodeJpeg(rgb, 32, 32, 82));
    expect(encodeJpeg(rgb, 32, 32).length).toBeLessThan(encodeJpeg(rgb, 32, 32, 90).length);
  });

  it('leaves the picture it was given as it is', () => {
    const { rgb } = painted(9, 9, (x, y) => [25 * x, 25 * y, 0]);
    const copy = rgb.slice();
    encodeJpeg(rgb, 9, 9);
    expect(rgb).toEqual(copy);
  });
});
