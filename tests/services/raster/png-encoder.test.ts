/**
 * @fileoverview Tests of the PNG encoder, read back by a decoder that shares no code with it.
 * @module tests/services/raster/png-encoder.test
 */

import { describe, expect, it } from 'vitest';
import { encodePng } from '@/services/raster/png-encoder.js';
import { decodePng } from '../../helpers/png.js';
import { seededRandom } from '../../helpers/random.js';

/** A picture of as many colors as asked for, every one of them used, in no order. */
function speckled(width: number, height: number, colors: number): Uint8Array {
  const random = seededRandom(width + colors);
  const rgb = new Uint8Array(3 * width * height);
  for (let pixel = 0; pixel < width * height; pixel++) {
    const color = pixel < colors ? pixel : Math.floor(colors * random());
    rgb.set([color, 255 - color, (7 * color) % 256], 3 * pixel);
  }
  return rgb;
}

describe('encodePng', () => {
  it.each([
    [1, 1],
    [2, 1],
    [3, 2],
    [4, 2],
    [5, 4],
    [16, 4],
    [17, 8],
    [256, 8],
  ])('stores %d colors in %d bits a pixel, every one exact', (colors, bitDepth) => {
    const rgb = speckled(23, 19, colors);
    const read = decodePng(encodePng(rgb, 23, 19));
    expect(read).toMatchObject({ width: 23, height: 19, bitDepth, colors });
    expect(read.rgb).toEqual(rgb);
  });

  it('keeps every pixel at any width, also where a row ends within a byte', () => {
    for (const colors of [2, 4, 16, 17]) {
      for (let width = 1; width <= 17; width++) {
        const height = Math.ceil(colors / width) + 2;
        const rgb = speckled(width, height, colors);
        const read = decodePng(encodePng(rgb, width, height));
        expect([read.width, read.height]).toEqual([width, height]);
        expect(read.rgb).toEqual(rgb);
      }
    }
  });

  it('keeps lines of one pixel apart from the ground beside them', () => {
    // What a JPEG file blends: water one pixel wide between crops.
    const water = [0x41, 0x9b, 0xdf];
    const crops = [0xe4, 0x96, 0x35];
    const rgb = new Uint8Array(3 * 64 * 64);
    for (let pixel = 0; pixel < 64 * 64; pixel++) {
      rgb.set((pixel % 64) % 3 === 0 ? water : crops, 3 * pixel);
    }
    expect(decodePng(encodePng(rgb, 64, 64)).rgb).toEqual(rgb);
  });

  it('refuses a picture of more colors than a palette holds', () => {
    const rgb = Uint8Array.from({ length: 3 * 257 }, (_, at) =>
      at % 3 === 0 ? Math.floor(at / 3) % 256 : at === 3 * 256 + 1 ? 1 : 0,
    );
    expect(() => encodePng(rgb, 257, 1)).toThrow('256 colors');
  });
});
