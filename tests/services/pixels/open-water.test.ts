/**
 * @fileoverview Tests of which ground counts as open water: by the index, by brightness, by what the source's class layer says, and by the slope of the ground, the sun on it, and its long record.
 * @module tests/services/pixels/open-water.test
 */

import { describe, expect, it } from 'vitest';
import { PIXEL_STATES } from '@/services/pixels/class-layers.js';
import { openWater } from '@/services/pixels/open-water.js';
import type { Terrain } from '@/services/types.js';

const { clear, cloud, haze, leftOut, shadow, snow, unclassified, water } = PIXEL_STATES;

type Slope = 'flat' | 'shaded' | 'sunlit';

const slopes = (slope: Slope): Required<Terrain>['slopes'] => ({
  isSunlit: () => slope === 'sunlit',
  steep: Uint8Array.of(slope === 'flat' ? 0 : 1),
});
/** What the undated layers say about one pixel. */
const ground = (slope: Slope, occurrence: number): Terrain => ({
  occurrence: Uint8Array.of(occurrence),
  slopes: slopes(slope),
});
const FLAT = ground('flat', 0);
const FLAT_LAKE = ground('flat', 95);
const STEEP_RIVER = ground('shaded', 95);

/** Whether one pixel counts, from its reflectance in green and shortwave infrared, its state, and its ground. */
function counts(green: number, shortwave: number, state: number, terrain: Terrain = FLAT): boolean {
  const mask = openWater(
    Float32Array.of(green),
    Float32Array.of(shortwave),
    Uint8Array.of(state),
    terrain,
  );
  return mask[0] === 1;
}

describe('openWater, by the index', () => {
  // Reflectances of real passes: green at the 50th percentile of the water, or of the bright ground.
  it.each([
    ['a clear lake the source calls water', 0.06, 0.01, water, true],
    ['a muddy river the source calls dry ground', 0.16, 0.05, clear, true],
    ['a flooded field of Valencia that the record seldom saw wet', 0.1565, 0.0794, clear, true],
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

  // Medians of real passes: the Dolomites in December, the Jinsha gorge in January, and the hills around a reservoir of Ethiopia filled since 2020.
  it.each([
    ['a mountainside in shade', 0.0819, 0.0122, clear, 'shaded', false],
    [
      'a mountainside in the sun that the source calls dry ground',
      0.0819,
      0.0122,
      clear,
      'sunlit',
      false,
    ],
    ['shade that the source calls water', 0.0171, 0.0116, water, 'shaded', false],
    ['a new reservoir', 0.0196, 0.0079, water, 'sunlit', true],
    ['dry ground that the source calls water', 0.08, 0.25, water, 'sunlit', false],
  ] as const)(
    'reads steep ground that never was water: %s',
    (_, green, shortwave, state, slope, expected) => {
      expect(counts(green, shortwave, state, ground(slope, 0))).toBe(expected);
      expect(counts(green, shortwave, state, FLAT)).toBe(shortwave < green);
    },
  );

  it.each([
    [0, false],
    [1, true],
    [49, true],
    [100, true],
  ])('counts steep ground that held water in %d%% of the observations: %s', (percent, expected) => {
    // The upper shore of a full Lake Powell.
    expect(counts(0.0348, 0.014, clear, ground('shaded', percent))).toBe(expected);
  });

  it('asks for the sun on steep ground alone, and only where the answer decides', () => {
    const asked: number[] = [];
    const isSunlit = (cell: number) => {
      asked.push(cell);
      return true;
    };
    const mask = openWater(
      Float32Array.of(0.02, 0.02, 0.02, 0.02, 0.008),
      Float32Array.of(0.008, 0.008, 0.008, 0.008, 0.02),
      Uint8Array.of(water, water, clear, water, water),
      {
        occurrence: Uint8Array.of(0, 1, 0, 0, 0),
        slopes: { isSunlit, steep: Uint8Array.of(1, 1, 1, 0, 1) },
      },
    );
    expect(Array.from(mask)).toEqual([1, 1, 0, 1, 0]);
    expect(asked).toEqual([0]);
  });
});

describe('openWater, by the class and the record', () => {
  // Medians of real passes in which sun glint puts the index at 0 or below.
  it.each([
    ['Lake Tahoe with Sentinel-2', -0.0076, -0.0024],
    ['Lake Tahoe with Landsat', 0.0073, 0.009],
    ['a shallow sea of the Bahamas with Landsat', 0.0053, 0.0069],
  ])('counts glinting water: %s', (_, green, shortwave) => {
    expect(counts(green, shortwave, water, FLAT_LAKE)).toBe(true);
    expect(counts(green, shortwave, water, STEEP_RIVER)).toBe(true);
  });

  it.each([
    ['lava that never was water', 0.0463, 0.0551, water, FLAT],
    ['a dry lake bed that the source calls dry ground', 0.0463, 0.0551, clear, FLAT_LAKE],
    ['a lake bed the source could not classify', 0.0463, 0.0551, unclassified, FLAT_LAKE],
    ['the salt crust of Lake Poopó that the source calls water', 0.3933, 0.5058, water, FLAT_LAKE],
  ])('leaves out %s', (_, green, shortwave, state, terrain) => {
    expect(counts(green, shortwave, state, terrain)).toBe(false);
  });

  it.each([
    [49, false],
    [50, true],
  ])('needs water in half of the observations: %d%%', (percent, expected) => {
    expect(counts(0.0073, 0.009, water, ground('flat', percent))).toBe(expected);
    expect(counts(0.0073, 0.009, water, ground('sunlit', percent))).toBe(expected);
  });

  it.each([
    [0.0999, true],
    [0.1, false],
  ])('reaches up to a shortwave reflectance of 0.1: %d', (shortwave, expected) => {
    expect(counts(0.05, shortwave, water, FLAT_LAKE)).toBe(expected);
  });
});

describe('openWater, without a layer', () => {
  it('goes by the index, the slope, and the sun when the record is missing', () => {
    const slopeOnly = (slope: Slope): Terrain => ({ slopes: slopes(slope) });
    expect(counts(0.06, 0.01, water, slopeOnly('flat'))).toBe(true);
    expect(counts(0.06, 0.01, water, slopeOnly('sunlit'))).toBe(true);
    expect(counts(0.06, 0.01, water, slopeOnly('shaded'))).toBe(false);
    expect(counts(0.06, 0.01, clear, slopeOnly('sunlit'))).toBe(false);
    expect(counts(0.0073, 0.009, water, slopeOnly('flat'))).toBe(false);
  });

  it('counts slopes like flat ground when the elevation is missing', () => {
    const recordOnly = (percent: number): Terrain => ({ occurrence: Uint8Array.of(percent) });
    expect(counts(0.0819, 0.0122, clear, recordOnly(0))).toBe(true);
    expect(counts(0.0073, 0.009, water, recordOnly(95))).toBe(true);
    expect(counts(0.0463, 0.0551, water, recordOnly(0))).toBe(false);
  });

  it('goes by the index alone when both are missing', () => {
    expect(counts(0.06, 0.01, water, {})).toBe(true);
    expect(counts(0.0073, 0.009, water, {})).toBe(false);
  });
});

it.each([
  ['cloud', cloud],
  ['haze', haze],
  ['shadow', shadow],
  ['snow', snow],
  ['ground without data', leftOut],
])('openWater does not count %s, even over a lake', (_, state) => {
  expect(counts(0.06, 0.01, state, FLAT_LAKE)).toBe(false);
});

it('openWater judges every pixel by its own bands, state, and ground', () => {
  const mask = openWater(
    Float32Array.of(0.06, 0.39, 0.39, 0.06, 0.0073, 0.0073, 0.08, 0.08),
    Float32Array.of(0.01, 0.11, 0.11, 0.2, 0.009, 0.009, 0.01, 0.01),
    Uint8Array.of(clear, clear, water, water, water, water, clear, clear),
    {
      occurrence: Uint8Array.of(0, 0, 0, 0, 95, 0, 0, 0),
      slopes: { isSunlit: () => false, steep: Uint8Array.of(0, 0, 0, 0, 0, 0, 1, 0) },
    },
  );
  expect(Array.from(mask)).toEqual([1, 0, 1, 0, 1, 0, 0, 1]);
});
