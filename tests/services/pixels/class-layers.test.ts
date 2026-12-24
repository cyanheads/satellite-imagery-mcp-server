/**
 * @fileoverview Tests of the state each source's class layer gives a pixel. The Landsat values are the ones the USGS lists for its pixel quality band.
 * @module tests/services/pixels/class-layers.test
 */

import { describe, expect, it } from 'vitest';
import {
  type ClassSource,
  classSourceOf,
  isClear,
  PIXEL_STATES,
  packPlanetMask,
  pixelStates,
} from '@/services/pixels/class-layers.js';
import type { BandValues, CatalogRecord, SceneSource } from '@/services/types.js';

type StateName = keyof typeof PIXEL_STATES;

const NAMES = new Map(Object.entries(PIXEL_STATES).map(([name, state]) => [state as number, name]));

/** State names of codes that all have data. */
const statesOf = (source: ClassSource, codes: BandValues) =>
  Array.from(pixelStates(source, codes, new Uint8Array(codes.length).fill(1)), (state) =>
    NAMES.get(state),
  );

describe('pixelStates', () => {
  it('reads the twelve scene classes of Sentinel-2', () => {
    const codes = Uint8Array.from({ length: 12 }, (_, code) => code);
    expect(statesOf('sentinel-2', codes)).toEqual([
      'leftOut', // no data
      'leftOut', // defective
      'clear', // dark ground
      'shadow',
      'clear', // vegetation
      'clear', // bare ground
      'water',
      'unclassified',
      'cloud', // medium probability
      'cloud', // high probability
      'haze', // thin cirrus
      'snow',
    ]);
    expect(statesOf('sentinel-2', Uint8Array.of(12, 255))).toEqual(['leftOut', 'leftOut']);
  });

  it.each<[string, number, StateName]>([
    ['fill', 1, 'leftOut'],
    ['clear land', 21_824, 'clear'],
    ['dilated cloud', 21_826, 'cloud'],
    ['clear water', 21_952, 'water'],
    ['cloud of medium confidence, not flagged as cloud', 22_080, 'clear'],
    ['cloud', 22_280, 'cloud'],
    ['cloud shadow', 23_888, 'shadow'],
    ['cloud shadow over water', 23_952, 'shadow'],
    ['cloud and cloud shadow', 24_344, 'cloud'],
    ['snow', 30_048, 'snow'],
    ['cirrus', 54_596, 'haze'],
    ['cirrus and cloud', 55_052, 'cloud'],
  ])('reads %s of Landsat, value %d, as %s', (_, value, state) => {
    expect(statesOf('landsat', Uint16Array.of(value))).toEqual([state]);
  });

  it('reads the mask of Planet, where one pixel can carry several flags', () => {
    const flags = [
      // Bands: clear, snow, shadow, light haze, heavy haze, cloud, confidence, defects.
      [[1, 0, 0, 0, 0, 0, 90, 0], 'clear'],
      [[0, 1, 0, 0, 0, 0, 90, 0], 'clear'],
      [[0, 0, 1, 0, 0, 0, 90, 0], 'shadow'],
      [[0, 0, 0, 1, 0, 0, 90, 0], 'haze'],
      [[0, 0, 0, 0, 1, 0, 90, 0], 'haze'],
      [[0, 0, 0, 0, 0, 1, 90, 0], 'cloud'],
      [[0, 0, 1, 1, 0, 1, 90, 0], 'cloud'],
      [[1, 0, 0, 0, 0, 0, 90, 1], 'leftOut'], // outside the scene
      [[1, 0, 0, 0, 0, 0, 90, 2], 'clear'], // a defect of one band
      [[1, 0, 0, 0, 0, 0, 90, 3], 'leftOut'],
      [[0, 0, 0, 0, 0, 0, 0, 0], 'leftOut'],
    ] as const;
    const bands = Array.from({ length: 8 }, (_, band) =>
      Uint8Array.from(flags, ([values]) => values[band] ?? 0),
    );
    expect(statesOf('planet', packPlanetMask(bands))).toEqual(flags.map(([, state]) => state));
  });

  it('leaves out every pixel without data, whatever its code says', () => {
    const states = pixelStates('sentinel-2', Uint8Array.of(4, 4, 6), Uint8Array.of(1, 0, 0));
    expect(Array.from(states, (state) => NAMES.get(state))).toEqual([
      'clear',
      'leftOut',
      'leftOut',
    ]);
  });
});

describe('isClear', () => {
  it('counts water, snow, and what the source could not classify as clear ground', () => {
    const clear = Object.entries(PIXEL_STATES).filter(([, state]) => isClear(state));
    expect(clear.map(([name]) => name).sort()).toEqual(['clear', 'snow', 'unclassified', 'water']);
    expect(isClear(undefined)).toBe(false);
  });
});

describe('classSourceOf', () => {
  const recordWith = (...assets: string[]): CatalogRecord => ({
    id: '20261218_075217_89_300b',
    collection: 'planet-opendata',
    assets: new Map(assets.map((asset) => [asset, { url: `https://example.org/${asset}.tif` }])),
    bbox: [80, 6, 81, 7],
    footprint: [],
    nativeM: 3,
    takenAt: '2026-12-18T07:52:17Z',
    tile: '20261218_075217_89_300b',
  });

  it('takes Planet as a source with classes when every scene of the strip has the mask', () => {
    const whole = [recordWith('visual', 'udm2'), recordWith('visual', 'udm2')];
    expect(classSourceOf({ source: 'planet', records: whole })).toBe('planet');
    const partial = [recordWith('visual', 'udm2'), recordWith('visual')];
    expect(classSourceOf({ source: 'planet', records: partial })).toBeUndefined();
  });

  it.each<[SceneSource, ClassSource | undefined]>([
    ['sentinel-2', 'sentinel-2'],
    ['landsat', 'landsat'],
    ['sentinel-1', undefined],
    ['naip', undefined],
    ['vantor', undefined],
    ['maxar', undefined],
    ['openaerialmap', undefined],
  ])('takes %s as %s', (source, expected) => {
    expect(classSourceOf({ source, records: [recordWith('visual')] })).toBe(expected);
  });
});
