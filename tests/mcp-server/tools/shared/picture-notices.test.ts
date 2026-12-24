/**
 * @fileoverview Tests of the notice parts that one picture and a pair share, at the edges of their conditions. The calls that produce them are in the tests of the tools.
 * @module tests/mcp-server/tools/shared/picture-notices.test
 */

import { describe, expect, it } from 'vitest';
import {
  adviceOf,
  cloudInWords,
  copyNotice,
  cutPlaceNotice,
  cutSearchNotice,
  detailNotice,
  listed,
  neverHereNotice,
  outOfRangeNotice,
  radarAdvice,
  smallNotice,
  unknownCloudNotice,
} from '@/mcp-server/tools/shared/picture-notices.js';
import type { Grid } from '@/services/geo/grid.js';
import type { AreaCheck, Pass, SceneSource } from '@/services/types.js';

const grid = (width: number, height: number, pixelM: number) => ({ width, height, pixelM }) as Grid;
const check = (facts: Partial<AreaCheck> = {}): AreaCheck => ({
  covers: 100,
  suppliers: [],
  ...facts,
});
const pass = (source: SceneSource, facts: Partial<Pass> = {}) => ({ source, ...facts }) as Pass;

describe('the way to full detail', () => {
  it('is named from more than four sensor pixels on', () => {
    expect(detailNotice(grid(64, 64, 40), 10)).toBeUndefined();
    expect(detailNotice(grid(64, 64, 40.1), 10)).toBeDefined();
  });

  it.each([
    // 2048 pixels are 20.48, 61.44, 1.6384, and 0.6144 km; the size named is never over them.
    [10, 625, '10 m pixels and this picture 625 m', '20 km'],
    [30, 625, '30 m pixels and this picture 625 m', '61 km'],
    [0.8, 31.25, '0.8 m pixels and this picture 31.3 m', '1.6 km'],
    [0.3, 5, '0.3 m pixels and this picture 5 m', '0.61 km'],
    // No area is under 0.1 km.
    [0.0213, 1.5625, '0.0213 m pixels and this picture 1.56 m', '0.1 km'],
  ])('from pixels of %s m names an area that reaches them', (nativeM, pixelM, sizes, area) => {
    expect(detailNotice(grid(1024, 1024, pixelM), nativeM)).toBe(
      `The source has ${sizes}. For full detail, pass an area of ${area} or less with size_px 2048.`,
    );
  });
});

describe('an area small enough for full detail', () => {
  it.each([
    // 64 pixels of 312.5 m are 20 km, which 2000 pixels of 10 m fill.
    [
      64,
      312.5,
      10,
      'The source has 10 m pixels and this picture 313 m. For full detail, raise size_px to 2000.',
    ],
    // 20.48 km is the most that 2048 pixels of 10 m fill.
    [
      64,
      320,
      10,
      'The source has 10 m pixels and this picture 320 m. For full detail, raise size_px to 2048.',
    ],
    // 100 m, the smallest area: 2048 pixels of 4.9 cm are the finest there is.
    [
      1024,
      0.0976,
      0.0213,
      'The source has 0.0213 m pixels and this picture 0.0976 m. For full detail, raise size_px to 2048.',
    ],
  ])('at %s pixels of %s m from %s m asks for more pixels alone', (px, pixelM, nativeM, notice) => {
    expect(detailNotice(grid(px, px, pixelM), nativeM)).toBe(notice);
  });

  it('gets the advice of a smaller area from a little over that size on', () => {
    expect(detailNotice(grid(64, 64, 320.2), 10)).toContain('pass an area of 20 km or less');
  });

  it('gets none when neither the picture nor the area can change', () => {
    expect(detailNotice(grid(2048, 2048, 0.0488), 0.01)).toBeUndefined();
  });
});

describe('a place too large for one picture', () => {
  it('is named as cut, with the way to another part', () => {
    expect(cutPlaceNotice({ adjusted: 'cut_to_center' })).toBe(
      'The place is over 110 km on a side, so the result covers a 40 km square around its center alone. Name a town in it or pass a bbox for another part.',
    );
    expect(cutPlaceNotice({ adjusted: 'padded_to_minimum' })).toBeUndefined();
    expect(cutPlaceNotice({})).toBeUndefined();
  });
});

describe('a small picture', () => {
  const landsat = pass('landsat', { nativeM: 30 });

  it('is one under 100 pixels that was asked for larger', () => {
    expect(smallNotice(grid(100, 40, 15), landsat, 1024)).toBeUndefined();
    expect(smallNotice(grid(99, 40, 15), landsat, 99)).toBeUndefined();
    expect(smallNotice(grid(40, 99, 15), landsat, 1024)).toBe(
      'The area is only 50 landsat pixels across. Pass a larger area, or use a sharper source.',
    );
  });
});

describe('cloud', () => {
  it.each([
    ['maxar', 'maxar publishes no cloud layer'],
    ['openaerialmap', 'openaerialmap publishes no cloud layer'],
    ['planet', 'This planet image has no cloud layer for this area'],
  ] as const)('that %s does not state is unknown', (source, words) => {
    expect(unknownCloudNotice(pass(source), check())).toBe(
      `${words}, so cloud over the area was not measured.`,
    );
  });

  it('is no matter for radar and NAIP, or once it was measured', () => {
    expect(unknownCloudNotice(pass('sentinel-1'), check())).toBeUndefined();
    expect(unknownCloudNotice(pass('naip'), check())).toBeUndefined();
    expect(unknownCloudNotice(pass('planet'), check({ cloud: 0 }))).toBeUndefined();
  });

  it('is told from the area, or else from the provider', () => {
    expect(cloudInWords(check({ cloud: 33.33 }), pass('landsat', { sceneCloudPercent: 5 }))).toBe(
      '33.3% cloud over the area',
    );
    expect(cloudInWords(check(), pass('maxar', { sceneCloudPercent: 80 }))).toBe(
      "80% cloud by the provider's figure for the whole scene",
    );
  });
});

describe('advice', () => {
  it('for radar names what goes with the source given, from its first month on', () => {
    expect(radarAdvice('auto', '2014-10-01')).toBe('set view to radar to see through cloud');
    expect(radarAdvice('landsat', '2024-10-29')).toBe(
      'set source to sentinel-1 and view to radar to see through cloud',
    );
    expect(radarAdvice('auto', '2014-09-30')).toBeUndefined();
  });

  it('is one sentence of the ways that apply', () => {
    expect(adviceOf([false, 'raise search_days', undefined])).toBe('Raise search_days.');
    expect(adviceOf(['try a', 'try b', 'try c'])).toBe('Try a, try b, or try c.');
    expect(adviceOf([false, undefined])).toBeUndefined();
  });
});

describe('neverHereNotice', () => {
  it('keeps "at any date" verbatim for non-publisher sources', () => {
    expect(neverHereNotice(['sentinel-2', 'landsat'])).toBe(
      'sentinel-2 and landsat have no image of this area at any date. Their coverage: land and coast, not the poles.',
    );
    expect(neverHereNotice(['naip'])).toBe(
      'naip has no image of this area at any date. Its coverage: United States, every 2 to 3 years.',
    );
    expect(neverHereNotice(['openaerialmap'])).toBe(
      'openaerialmap has no image of this area at any date. Its coverage: Places where someone uploaded an image.',
    );
  });

  it('uses searched-catalog wording without "at any date" for disaster publishers', () => {
    const maxar = neverHereNotice(['maxar']);
    expect(maxar).not.toContain('at any date');
    expect(maxar).toContain('searched OpenAerialMap catalog');
    expect(maxar).toContain('maxar');

    const allPublishers = neverHereNotice(['vantor', 'maxar', 'planet']);
    expect(allPublishers).not.toContain('at any date');
    expect(allPublishers).toContain('vantor, maxar, or planet');
  });

  it('partitions mixed sources so non-publishers keep "at any date" and publishers do not', () => {
    const mixed = neverHereNotice(['naip', 'maxar']);
    expect(mixed).toContain(
      'naip has no image of this area at any date. Its coverage: United States, every 2 to 3 years.',
    );
    expect(mixed).toContain('searched OpenAerialMap catalog holds no maxar image');
    expect(mixed).not.toMatch(/maxar.*at any date/);
  });
});

describe('the days searched', () => {
  it('lie outside the archive when no source has images of them', () => {
    expect(outOfRangeNotice(['sentinel-2'], '2015-05-01', '2015-05-31')).toBe(
      'The days searched lie outside the archive: sentinel-2 images run from 2015-06 on.',
    );
    expect(outOfRangeNotice(['sentinel-2'], '2015-05-01', '2015-06-01')).toBeUndefined();
    expect(outOfRangeNotice(['maxar'], '2025-12-01', '2026-01-31')).toBe(
      'The days searched lie outside the archive: maxar images in the searched OpenAerialMap copy run from 2010-06 to 2025-11.',
    );
    expect(outOfRangeNotice(['maxar', 'vantor'], '2026-01-01', '2026-01-31')).toBeUndefined();
    expect(outOfRangeNotice(['openaerialmap'], undefined, '1990-01-01')).toBeUndefined();
    expect(outOfRangeNotice(['maxar'], undefined, '2026-12-23')).toBeUndefined();
  });

  it('are whole from the day a cut search names', () => {
    expect(cutSearchNotice(undefined)).toBeUndefined();
    expect(cutSearchNotice('2020-02-19')).toContain(
      'stopped at 10000 records, so passes before 2020-02-19 are missing',
    );
  });
});

it('the copy is named when either picture came from it', () => {
  expect(copyNotice(['planetary_computer', undefined])).toBeUndefined();
  expect(copyNotice([undefined, 'earth_search'])).toContain('the Earth Search copy');
});

it('names stand in a sentence', () => {
  expect(listed(['vantor'], 'conjunction')).toBe('vantor');
  expect(listed(['sentinel-2', 'landsat'], 'disjunction')).toBe('sentinel-2 or landsat');
  expect(listed(['vantor', 'maxar', 'planet'], 'conjunction')).toBe('vantor, maxar, and planet');
});
