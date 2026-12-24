/**
 * @fileoverview Tests of the change between two optical images: which class a pixel gets on and beside every limit.
 * @module tests/services/raster/change-detection.test
 */

import { describe, expect, it } from 'vitest';
import { burnedArea, vegetationChange, waterChange } from '@/services/raster/change-detection.js';
import type { BandPair } from '@/services/types.js';

/** Two bands with the given index values, as Sentinel-2 stores them: whole ten-thousandths that add up to 1. */
function bandsWith(indexes: readonly number[]): BandPair {
  return {
    a: Float32Array.from(indexes, (index) => Math.round(5000 * (1 + index)) * 0.0001),
    b: Float32Array.from(indexes, (index) => Math.round(5000 * (1 - index)) * 0.0001),
  };
}

const measured = (pixels: number) => new Uint8Array(pixels);

describe('burnedArea', () => {
  const LOW = 1;
  const MODERATE_LOW = 2;
  const MODERATE_HIGH = 3;
  const HIGH = 4;

  it.each([
    [-0.3, 0],
    [0, 0],
    [0.0996, 0],
    [0.1, LOW],
    [0.2696, LOW],
    [0.27, LOW],
    [0.2704, MODERATE_LOW],
    [0.44, MODERATE_LOW],
    [0.4404, MODERATE_HIGH],
    [0.66, MODERATE_HIGH],
    [0.6604, HIGH],
    [1.2, HIGH],
  ])('gives a drop of %d in burn ratio class %d', (drop, code) => {
    const { classes, kind } = burnedArea(bandsWith([0.8]), bandsWith([0.8 - drop]), measured(1));
    expect(kind).toBe('burned_area');
    expect(Array.from(classes)).toEqual([code]);
  });

  it.each([
    [0.1, LOW],
    [0.27, LOW],
    [0.44, MODERATE_LOW],
    [0.66, MODERATE_HIGH],
  ])('puts a drop of exactly %d in class %d however bright the ground is', (drop, code) => {
    // Bands of 150 (1 ± index) and more, in steps that keep the stored values whole, on ground of another brightness before.
    const sums = Array.from({ length: 100 }, (_, step) => 200 * (step + 1));
    const bandsOf = (index: number, brightness: readonly number[]): BandPair => ({
      a: Float32Array.from(brightness, (sum) => Math.round((sum * (1 + index)) / 2) * 0.0001),
      b: Float32Array.from(brightness, (sum) => Math.round((sum * (1 - index)) / 2) * 0.0001),
    });
    const before = bandsOf(0.7, sums);
    const after = bandsOf(0.7 - drop, sums.toReversed());
    const { classes } = burnedArea(before, after, measured(100));
    expect(new Set(classes)).toEqual(new Set([code]));
  });
});

describe('vegetationChange', () => {
  it.each([
    [-0.5, 1],
    [-0.2, 1],
    [-0.1996, 0],
    [0, 0],
    [0.1996, 0],
    [0.2, 2],
    [0.5, 2],
  ])('gives a change of %d in greenness class %d: 1 is loss and 2 is gain', (rise, code) => {
    const { classes, kind } = vegetationChange(
      bandsWith([0.4]),
      bandsWith([0.4 + rise]),
      measured(1),
    );
    expect(kind).toBe('vegetation');
    expect(Array.from(classes)).toEqual([code]);
  });
});

describe('waterChange', () => {
  it.each([
    ['gained', 0, 1, 1],
    ['lost', 1, 0, 2],
    ['on both dates', 1, 1, 3],
    ['on neither date', 0, 0, 0],
  ])('finds water %s', (_, before, after, code) => {
    const { classes, kind } = waterChange(Uint8Array.of(before), Uint8Array.of(after), measured(1));
    expect(kind).toBe('open_water');
    expect(Array.from(classes)).toEqual([code]);
  });
});

describe('ground left out', () => {
  // Every pixel changes by the most there is, and only the first was measured on both dates.
  const excluded = Uint8Array.of(0, 1, 2, 3, 4, 5, 6);
  const high = bandsWith(Array(7).fill(0.9));
  const low = bandsWith(Array(7).fill(-0.9));
  const [dry, wet] = [new Uint8Array(7), new Uint8Array(7).fill(1)];

  it.each([
    ['burnedArea', burnedArea(high, low, excluded), 4],
    ['vegetationChange', vegetationChange(high, low, excluded), 1],
    ['waterChange', waterChange(dry, wet, excluded), 1],
  ])('gets no class from %s, whatever the reason, and keeps its reason', (_, result, code) => {
    expect(Array.from(result.classes)).toEqual([code, 0, 0, 0, 0, 0, 0]);
    expect(Array.from(result.excluded)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
});
