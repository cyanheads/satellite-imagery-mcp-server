/**
 * @fileoverview Tests of the step from stored integers to surface reflectance.
 * @module tests/services/raster/reflectance.test
 */

import { describe, expect, it } from 'vitest';
import { toReflectance } from '@/services/raster/reflectance.js';

describe('toReflectance', () => {
  it('divides Sentinel-2 values by 10,000', () => {
    const reflectance = toReflectance(Uint16Array.of(2, 2500, 10_000), 'sentinel-2');
    expect(reflectance).toBeInstanceOf(Float32Array);
    expect(reflectance[0]).toBeCloseTo(0.0002, 8);
    expect(reflectance[1]).toBeCloseTo(0.25, 7);
    expect(reflectance[2]).toBeCloseTo(1, 7);
  });

  it('scales Landsat values by 0.0000275 and takes 0.2 off', () => {
    // 20,000 × 0.0000275 - 0.2 = 0.35, and 7,273 is the first value above zero reflectance: 0.0000075.
    const reflectance = toReflectance(Uint16Array.of(20_000, 43_636), 'landsat');
    expect(reflectance[0]).toBeCloseTo(0.35, 7);
    expect(reflectance[1]).toBeCloseTo(0.99999, 7);
  });

  it('never goes under 0.0001, so an index of two dark bands has a value', () => {
    expect(Array.from(toReflectance(Uint16Array.of(0, 1), 'sentinel-2'))).toEqual([
      Math.fround(0.0001),
      Math.fround(0.0001),
    ]);
    expect(Array.from(toReflectance(Uint16Array.of(0, 7272, 7273), 'landsat'))).toEqual([
      Math.fround(0.0001),
      Math.fround(0.0001),
      Math.fround(0.0001),
    ]);
  });

  it('leaves the stored values as they are', () => {
    const stored = Uint16Array.of(0, 2500);
    toReflectance(stored, 'sentinel-2');
    expect(Array.from(stored)).toEqual([0, 2500]);
  });
});
