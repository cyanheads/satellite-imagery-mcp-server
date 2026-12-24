/**
 * @fileoverview Tests of which ground counts as open water: by the index, by brightness, and by what the source's class layer says.
 * @module tests/services/pixels/open-water.test
 */

import { describe, expect, it } from 'vitest';
import { PIXEL_STATES } from '@/services/pixels/class-layers.js';
import { openWater } from '@/services/pixels/open-water.js';

const { clear, cloud, haze, leftOut, shadow, snow, unclassified, water } = PIXEL_STATES;

/** Whether one pixel counts, from its reflectance in green and shortwave infrared and its state. */
function counts(green: number, shortwave: number, state: number): boolean {
  const mask = openWater(Float32Array.of(green), Float32Array.of(shortwave), Uint8Array.of(state));
  return mask[0] === 1;
}

describe('openWater', () => {
  // Reflectances of real passes: green at the 50th percentile of the water, or of the bright ground.
  it.each([
    ['a clear lake the source calls water', 0.06, 0.01, water, true],
    ['a muddy river the source calls dry ground', 0.16, 0.05, clear, true],
    ['shallow water over white sand that the source calls water', 0.28, 0.01, water, true],
    ['a dry salt crust', 0.39, 0.11, clear, false],
    ['a snowfield', 0.8, 0.1, snow, false],
    ['a dark field', 0.08, 0.25, clear, false],
    ['a muddy estuary the source could not classify', 0.16, 0.05, unclassified, true],
    ['bright ground the source could not classify', 0.39, 0.11, unclassified, false],
    ['a wet field the source calls water', 0.08, 0.25, water, false],
  ])('reads %s', (_, green, shortwave, state, expected) => {
    expect(counts(green, shortwave, state)).toBe(expected);
  });

  it.each([
    [0.1999, true],
    [0.2, false],
  ])(
    'counts ground not classed as water up to a green reflectance of 0.2: %d',
    (green, expected) => {
      expect(counts(green, 0.05, clear)).toBe(expected);
    },
  );

  it('does not count an index of exactly 0', () => {
    expect(counts(0.1, 0.1, water)).toBe(false);
    expect(counts(0.1002, 0.1, water)).toBe(true);
  });

  it.each([
    ['cloud', cloud],
    ['haze', haze],
    ['shadow', shadow],
    ['ground without data', leftOut],
  ])('does not count %s', (_, state) => {
    expect(counts(0.06, 0.01, state)).toBe(false);
  });

  it('judges every pixel by its own bands and state', () => {
    const mask = openWater(
      Float32Array.of(0.06, 0.39, 0.39, 0.06),
      Float32Array.of(0.01, 0.11, 0.11, 0.2),
      Uint8Array.of(clear, clear, water, water),
    );
    expect(Array.from(mask)).toEqual([1, 0, 1, 0]);
  });
});
