/**
 * @fileoverview Tests of scene IDs: every form a caller can give, and the ID a pass gets.
 * @module tests/services/catalog/scene-id.test
 */

import { describe, expect, it } from 'vitest';
import { groupPasses } from '@/services/catalog/pass-grouping.js';
import { parseSceneId } from '@/services/catalog/scene-id.js';
import { SOURCES } from '@/services/reference/reference-tables.js';
import type { SceneSource } from '@/services/types.js';
import { areaOf } from '../../helpers/areas.js';
import { type RecordedItem, recordedItem, recordsFrom } from '../../helpers/catalog.js';

const AREA = areaOf([-0.4259, 39.4128, -0.4017, 39.4367], { widthKm: 2.1, heightKm: 2.7 });

describe('IDs of passes', () => {
  it.each<[id: string, facts: object]>([
    ['sentinel-2/S2B_20241031T105109_R051', { source: 'sentinel-2', day: '2024-10-31' }],
    ['landsat/LC08_198_20241030', { source: 'landsat', day: '2024-10-30' }],
    ['sentinel-1/S1A_20241101_R110', { source: 'sentinel-1', day: '2024-11-01' }],
    ['naip/2023', { source: 'naip' }],
    ['vantor/B110001101732410', { source: 'vantor' }],
    ['maxar/105001003E84F500', { source: 'maxar' }],
    ['planet/20261218_075217_89_300b_strip', { source: 'planet' }],
    ['planet/9171091', { source: 'planet' }],
    [
      'openaerialmap/67556e969da8040001df9950',
      { source: 'openaerialmap', itemId: '67556e969da8040001df9950' },
    ],
    [
      'openaerialmap/30360d39-850c-46df-8ef0-fe3fcf47ccca',
      { source: 'openaerialmap', itemId: '30360d39-850c-46df-8ef0-fe3fcf47ccca' },
    ],
  ])('%s is read as it is written', (sceneId, facts) => {
    expect(parseSceneId(sceneId)).toEqual({ sceneId, ...facts });
  });

  it.each<[source: SceneSource, item: RecordedItem, sceneId: string]>([
    ['sentinel-2', 'sentinel2Tile30', 'sentinel-2/S2B_20241031T105109_R051'],
    ['landsat', 'landsat', 'landsat/LC08_198_20241030'],
    ['sentinel-1', 'sentinel1', 'sentinel-1/S1A_20241101_R110'],
    ['naip', 'naipWest', 'naip/2023'],
    ['vantor', 'vantor', 'vantor/B110001101732410'],
    ['maxar', 'maxar', 'maxar/10300101074E6F00'],
    ['planet', 'planetSouth', 'planet/9171091'],
    ['openaerialmap', 'drone', 'openaerialmap/67556e969da8040001df9950'],
  ])('a pass of %s gets an ID that is read back unchanged', (source, item, sceneId) => {
    const records = recordsFrom([recordedItem(item)]);
    const [pass] = groupPasses(records, source, SOURCES[source].catalog, AREA);
    expect(pass?.sceneId).toBe(sceneId);
    expect(parseSceneId(sceneId)).toMatchObject({ source, sceneId });
  });

  it('a Planet scene without a strip goes by the ID of its item', () => {
    const item = recordedItem('planetSouth', { properties: { 'pl:strip_id': undefined } });
    const [pass] = groupPasses(recordsFrom([item]), 'planet', 'hot_openaerialmap', AREA);
    expect(pass?.sceneId).toBe('planet/20261218_073124_18_25a8');
  });

  it('an orbit below 100 is written with three digits', () => {
    const item = recordedItem('sentinel1', { properties: { 'sat:relative_orbit': 8 } });
    const [pass] = groupPasses(recordsFrom([item]), 'sentinel-1', 'planetary_computer', AREA);
    expect(pass?.sceneId).toBe('sentinel-1/S1A_20241101_R008');
  });
});

describe('other spellings', () => {
  it.each([
    ['S2/s2b_20241031t105109_r051', 'sentinel-2/S2B_20241031T105109_R051'],
    ['Sentinel2/S2B_20241031T105109_R051', 'sentinel-2/S2B_20241031T105109_R051'],
    ['LANDSAT/lc08_198_20241030', 'landsat/LC08_198_20241030'],
    ['s1/S1A_20241101_R110', 'sentinel-1/S1A_20241101_R110'],
    ['Maxar/105001003e84f500', 'maxar/105001003E84F500'],
    ['oam/67556E969DA8040001DF9950', 'openaerialmap/67556e969da8040001df9950'],
    ['  naip/2023\n', 'naip/2023'],
    ['sentinel\u20132/S2B_20241031T105109_R051', 'sentinel-2/S2B_20241031T105109_R051'],
    ['S2B_20241031T105109_R051', 'sentinel-2/S2B_20241031T105109_R051'],
    ['LC08_198_20241030', 'landsat/LC08_198_20241030'],
  ])('%j means %s', (given, sceneId) => {
    expect(parseSceneId(given)?.sceneId).toBe(sceneId);
  });

  it('a Planet strip keeps its case, because the catalog tells cases apart', () => {
    expect(parseSceneId('planet/20261218_075217_89_300b_strip')?.sceneId).toBe(
      'planet/20261218_075217_89_300b_strip',
    );
  });

  it.each([
    'S2A_MSIL2A_20241026T105131_N0511_R051_T30SYJ_20241026T150453',
    'S2A_MSIL2A_20241026T105131_N0511_R051_T30SYJ_20241026T150453.SAFE',
    'S2A_MSIL1C_20241026T105131_N0511_R051_T30SYJ_20241026T130342',
    'S2A_MSIL2A_20241026T105131_R051_T30SYJ_20241026T150453',
    'sentinel-2/S2A_MSIL2A_20241026T105131_R051_T31SBD_20241026T150453',
  ])('the product or item name %s names its pass', (name) => {
    expect(parseSceneId(name)).toEqual({
      source: 'sentinel-2',
      sceneId: 'sentinel-2/S2A_20241026T105131_R051',
      day: '2024-10-26',
    });
  });

  it.each([
    'LC08_L2SP_198033_20241030_20241105_02_T1',
    'LC08_L2SP_198033_20241030_02_T1',
    'LC08_L1TP_198033_20241030_20241105_02_T1',
    'landsat/LC08_L2SP_198032_20241030_02_T1',
  ])('the product or item name %s names its pass', (name) => {
    expect(parseSceneId(name)).toEqual({
      source: 'landsat',
      sceneId: 'landsat/LC08_198_20241030',
      day: '2024-10-30',
    });
  });
});

describe('text that is no scene ID', () => {
  it.each([
    '',
    '/',
    '2024-10-31',
    '2024/10/31',
    'sentinel-2',
    'sentinel-2/',
    'sentinel-2/2024-10-31',
    'sentinel-2/S2B_20241031T105109',
    'sentinel-2/S2B_20241031T105109_R51',
    'sentinel-2/S2B_20241031T105109_R051_T30SYJ',
    'landsat/LC08_198033_20241030',
    'landsat/S2B_20241031T105109_R051',
    'sentinel-1/S1A_20241101T060207_R110',
    'S1A_IW_GRDH_1SDV_20241101T060207_20241101T060232_056357_06E766_rtc',
    'naip/23',
    'naip/2023/x',
    'vantor/B11000110173241',
    'maxar/105001003E84F50G',
    'planet/',
    'planet/9171091/9171092',
    'planet/9171091,9171092',
    'openaerialmap/67556e969da8040001df995',
    'openaerialmap/67556e969da8040001df9950,59e62b953d6412ef7220a336',
    'auto/2023',
    'disaster_release/105001003E84F500',
    'constructor/2023',
    '__proto__/2023',
  ])('%j', (value) => {
    expect(parseSceneId(value)).toBeUndefined();
  });

  it.each([
    'sentinel-2/S2B_20240230T105109_R051',
    'landsat/LC08_198_20241301',
    'sentinel-1/S1A_20230229_R110',
    'S2A_MSIL2A_20241000T105131_R051_T30SYJ_20241026T150453',
    'LC08_L2SP_198033_20240631_02_T1',
  ])('%s, whose day is not in the calendar', (value) => {
    expect(parseSceneId(value)).toBeUndefined();
  });

  it('takes the 29th of February of a leap year', () => {
    expect(parseSceneId('landsat/LC08_198_20240229')?.day).toBe('2024-02-29');
  });
});
