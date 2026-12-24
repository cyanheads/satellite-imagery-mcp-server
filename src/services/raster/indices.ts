/**
 * @fileoverview Index values, their spread, and the ground area of classes.
 * @module services/raster/indices
 */

import { THRESHOLDS } from '@/services/reference/reference-tables.js';
import type { BandPair, IndexSummary, Reflectance } from '@/services/types.js';

/**
 * How close a computed value may come to a limit and still count as equal to it.
 * Band values are 32-bit floats, so a value that belongs exactly on a limit lands beside it by about a tenth of this.
 */
export const LIMIT_SLACK = 1e-6;

/** (a - b) / (a + b) of one pixel. Reflectance is above 0, so the sum is too. */
export function indexAt({ a, b }: BandPair, pixel: number): number {
  const first = a[pixel] ?? 0;
  const second = b[pixel] ?? 0;
  return (first - second) / (first + second);
}

/**
 * (a - b) / (a + b) for every clear pixel, and NaN elsewhere.
 * @param clear 1 where the pixel is measured, else 0.
 */
export function normalizedDifference(
  a: Reflectance,
  b: Reflectance,
  clear: Uint8Array,
): Float32Array {
  const bands: BandPair = { a, b };
  const values = new Float32Array(a.length);
  for (let pixel = 0; pixel < values.length; pixel++) {
    values[pixel] = clear[pixel] === 1 ? indexAt(bands, pixel) : Number.NaN;
  }
  return values;
}

/**
 * Mean, median, and 10th and 90th percentile of an index over its clear pixels, every pixel counting the same. Percentiles come from a histogram of `THRESHOLDS.histogramBins` bins from -1 to 1. `undefined` without a clear pixel.
 *
 * A percentile is read as the mean of the values in its bin, so it is off by less than a bin's width and never lies outside the values. One that falls between two pixels is taken between their values in proportion.
 * @param values As `normalizedDifference` returns them. Values that are not a number are skipped.
 * @param inside 1 for the pixels to use, else 0. Default all.
 */
export function summarizeIndex(
  values: Float32Array,
  inside?: Uint8Array,
): IndexSummary | undefined {
  const bins = THRESHOLDS.histogramBins;
  const counts = new Uint32Array(bins);
  const sums = new Float64Array(bins);
  let count = 0;
  let sum = 0;
  for (let pixel = 0; pixel < values.length; pixel++) {
    const value = values[pixel] ?? Number.NaN;
    if (Number.isNaN(value) || inside?.[pixel] === 0) continue;
    // The last bin also takes 1 itself.
    const bin = Math.min(bins - 1, Math.floor(((value + 1) / 2) * bins));
    counts[bin] = (counts[bin] ?? 0) + 1;
    sums[bin] = (sums[bin] ?? 0) + value;
    count++;
    sum += value;
  }
  if (count === 0) return;

  /** Value of the pixel at a place in ascending order, counted from 0. */
  const valueAt = (place: number): number => {
    let passed = 0;
    const bin = counts.findIndex((inBin) => {
      passed += inBin;
      return passed > place;
    });
    return (sums[bin] ?? 0) / (counts[bin] ?? 1);
  };
  const percentile = (percent: number): number => {
    const place = ((count - 1) * percent) / 100;
    const below = valueAt(Math.floor(place));
    return below + (valueAt(Math.ceil(place)) - below) * (place % 1);
  };
  return { mean: sum / count, median: percentile(50), p10: percentile(10), p90: percentile(90) };
}

/**
 * Square kilometers by class code, for every code that occurs, 0 included.
 * @param classes Class codes, rows from north to south.
 * @param cellAreasM2 Area of one cell of each row, from `rowCellAreasM2`. Its length is the number of rows.
 * @param inside 1 for the pixels to count, else 0. Default all.
 */
export function classAreasKm2(
  classes: Uint8Array,
  cellAreasM2: Float64Array,
  inside?: Uint8Array,
): Map<number, number> {
  const width = classes.length / cellAreasM2.length;
  const areasM2 = new Float64Array(256);
  const cells = new Uint32Array(256);
  for (const [row, cellAreaM2] of cellAreasM2.entries()) {
    cells.fill(0);
    for (let pixel = row * width; pixel < (row + 1) * width; pixel++) {
      if (inside?.[pixel] === 0) continue;
      const code = classes[pixel] ?? 0;
      cells[code] = (cells[code] ?? 0) + 1;
    }
    for (const [code, count] of cells.entries()) {
      areasM2[code] = (areasM2[code] ?? 0) + count * cellAreaM2;
    }
  }
  const areasKm2 = new Map<number, number>();
  for (const [code, areaM2] of areasM2.entries()) {
    if (areaM2 > 0) areasKm2.set(code, areaM2 / 1e6);
  }
  return areasKm2;
}
