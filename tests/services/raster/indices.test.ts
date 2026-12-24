/**
 * @fileoverview Tests of index values, their spread, and the ground area of classes.
 * @module tests/services/raster/indices.test
 */

import { describe, expect, it } from 'vitest';
import { classAreasKm2, normalizedDifference, summarizeIndex } from '@/services/raster/indices.js';
import { seededRandom } from '../../helpers/random.js';

describe('normalizedDifference', () => {
  it('divides the difference of two bands by their sum, on clear pixels alone', () => {
    const values = normalizedDifference(
      Float32Array.of(0.75, 0.25, 0.5, 0.5),
      Float32Array.of(0.25, 0.75, 0.5, 0.25),
      Uint8Array.of(1, 1, 1, 0),
    );
    expect(Array.from(values)).toEqual([0.5, -0.5, 0, Number.NaN]);
  });
});

describe('summarizeIndex', () => {
  it('gives the mean, the median, and the 10th and 90th percentile', () => {
    // Eleven values from 0 to 1 in steps of 0.1: the second is the 10th percentile and the tenth the 90th.
    const summary = summarizeIndex(Float32Array.from({ length: 11 }, (_, index) => index / 10));
    expect(summary?.mean).toBeCloseTo(0.5, 6);
    expect(summary?.median).toBeCloseTo(0.5, 6);
    expect(summary?.p10).toBeCloseTo(0.1, 6);
    expect(summary?.p90).toBeCloseTo(0.9, 6);
  });

  it('takes a percentile between two pixels in proportion', () => {
    // A tenth of the way from -1 to 1 is -0.8.
    const summary = summarizeIndex(Float32Array.of(1, -1));
    expect(summary?.mean).toBe(0);
    expect(summary?.median).toBeCloseTo(0, 9);
    expect(summary?.p10).toBeCloseTo(-0.8, 9);
    expect(summary?.p90).toBeCloseTo(0.8, 9);
  });

  it('never gives a value outside the ones it was given', () => {
    const same = { mean: 0.5, median: 0.5, p10: 0.5, p90: 0.5 };
    expect(summarizeIndex(Float32Array.of(0.5, 0.5, 0.5))).toEqual(same);
    const top = { mean: 1, median: 1, p10: 1, p90: 1 };
    expect(summarizeIndex(Float32Array.of(1, 1))).toEqual(top);
  });

  it('skips pixels without a value and pixels outside the geometry', () => {
    const values = Float32Array.of(0.1, 0.9, Number.NaN, 0.3, 0.7);
    const summary = summarizeIndex(values, Uint8Array.of(1, 1, 1, 1, 0));
    // 0.1, 0.3, and 0.9 are left.
    expect(summary?.mean).toBeCloseTo(1.3 / 3, 6);
    expect(summary?.median).toBeCloseTo(0.3, 6);
  });

  it.each([
    ['no pixel is clear', Float32Array.of(Number.NaN, Number.NaN), undefined],
    ['no pixel is inside', Float32Array.of(0.5), Uint8Array.of(0)],
    ['there is no pixel', new Float32Array(), undefined],
  ])('gives nothing when %s', (_, values, inside) => {
    expect(summarizeIndex(values, inside)).toBeUndefined();
  });

  it('stays within a bin, 0.001, of the percentiles of the sorted values', () => {
    const random = seededRandom(3);
    // 10,001 pixels, so the percentiles are the values at places 1,000, 5,000, and 9,000.
    const values = Float32Array.from({ length: 10_001 }, () => Math.tanh(3 * (random() - 0.4)));
    const sorted = values.toSorted();
    const summary = summarizeIndex(values);
    expect(Math.abs((summary?.p10 ?? 9) - (sorted[1000] ?? 0))).toBeLessThan(0.001);
    expect(Math.abs((summary?.median ?? 9) - (sorted[5000] ?? 0))).toBeLessThan(0.001);
    expect(Math.abs((summary?.p90 ?? 9) - (sorted[9000] ?? 0))).toBeLessThan(0.001);
  });
});

describe('classAreasKm2', () => {
  // Three rows whose cells cover 1, 2, and 3 square kilometers.
  const classes = Uint8Array.of(0, 1, 1, 5, 5, 5, 255, 0, 0);
  const cellAreasM2 = Float64Array.of(1e6, 2e6, 3e6);

  it('adds up the cells of each class by the size of their row', () => {
    expect([...classAreasKm2(classes, cellAreasM2)]).toEqual([
      [0, 7],
      [1, 2],
      [5, 6],
      [255, 3],
    ]);
  });

  it('counts the cells inside the geometry alone, and names no class that has none there', () => {
    const inside = Uint8Array.of(1, 0, 0, 1, 1, 0, 1, 1, 0);
    expect([...classAreasKm2(classes, cellAreasM2, inside)]).toEqual([
      [0, 4],
      [5, 4],
      [255, 3],
    ]);
  });
});
