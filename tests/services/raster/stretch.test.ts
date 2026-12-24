/**
 * @fileoverview Tests of the stretch from band values to picture brightness.
 * @module tests/services/raster/stretch.test
 */

import { describe, expect, it } from 'vitest';
import { stretchBand } from '@/services/raster/stretch.js';

/** One channel of an interleaved picture. */
const channelOf = (rgb: Uint8Array, channel: number) =>
  Array.from(rgb.filter((_, index) => index % 3 === channel));

describe('stretchBand', () => {
  it('maps the limits to 0 and 255 and cuts off the fraction between them', () => {
    const rgb = new Uint8Array(12);
    // 0.5 × 255 = 127.5 and 0.999 × 255 = 254.7.
    stretchBand(Float32Array.of(0, 0.5, 0.999, 1), 0, 1, rgb, 0);
    expect(channelOf(rgb, 0)).toEqual([0, 127, 254, 255]);
  });

  it('holds values outside the limits at black and white, and shows a missing number as black', () => {
    const rgb = new Uint8Array(15).fill(7);
    const values = Float32Array.of(-5, 9, Number.NaN, Infinity, -Infinity);
    stretchBand(values, 0, 1, rgb, 1);
    expect(channelOf(rgb, 1)).toEqual([0, 255, 0, 255, 0]);
  });

  it('writes one channel and leaves the other two as they are', () => {
    const rgb = Uint8Array.of(1, 2, 3, 4, 5, 6);
    stretchBand(Float32Array.of(1, 1), 0, 1, rgb, 2);
    expect(Array.from(rgb)).toEqual([1, 2, 255, 4, 5, 255]);
  });

  it('takes stored integers with an offset in the limits', () => {
    const rgb = new Uint8Array(12);
    // Reflectance 0 to 0.3558 with an offset of 1000 is 1000 to 4558. 2779 lies halfway: 127.5.
    stretchBand(Uint16Array.of(0, 1000, 2779, 4558), 1000, 4558, rgb, 0);
    expect(channelOf(rgb, 0)).toEqual([0, 0, 127, 255]);
  });

  it('takes decibels, where both limits lie at or below 0', () => {
    const rgb = new Uint8Array(12);
    // No signal at all is minus infinity in decibels.
    stretchBand(Float32Array.of(-22, -11, 0, -Infinity), -22, 0, rgb, 0);
    expect(channelOf(rgb, 0)).toEqual([0, 127, 255, 0]);
  });
});
