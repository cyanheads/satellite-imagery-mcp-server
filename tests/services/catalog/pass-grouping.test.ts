/**
 * @fileoverview Tests of how records become passes. Records are read from recorded items by the server's own code.
 * @module tests/services/catalog/pass-grouping.test
 */

import { describe, expect, it } from 'vitest';
import { groupPasses, passDay } from '@/services/catalog/pass-grouping.js';
import { SOURCES } from '@/services/reference/reference-tables.js';
import type { CatalogRecord, Pass, SceneSource } from '@/services/types.js';
import { areaOf } from '../../helpers/areas.js';
import { type Item, recordedItem, recordsFrom } from '../../helpers/catalog.js';

/** Paiporta, Spain. */
const PAIPORTA = areaOf([-0.4259, 39.4128, -0.4017, 39.4367], { widthKm: 2.1, heightKm: 2.7 });

const group = (source: SceneSource, records: readonly CatalogRecord[], area = PAIPORTA): Pass[] =>
  groupPasses(records, source, SOURCES[source].catalog, area);

const passesOf = (source: SceneSource, ...items: Item[]): Pass[] =>
  group(source, recordsFrom(items, 'CC-BY-4.0'));

const tilesOf = (pass: Pass | undefined) => pass?.records.map(({ tile }) => tile);

/** The recorded radar scene, cut from the same track at another time. */
function radarAt(start: string, properties: Record<string, unknown> = {}): Item {
  const stamp = start.replace(/[-:]/g, '').slice(0, 15);
  return recordedItem('sentinel1', {
    id: `S1A_IW_GRDH_1SDV_${stamp}_${stamp}_056357_06E766_rtc`,
    properties: { datetime: start, ...properties },
  });
}

/** The recorded drone image with other times. */
const drone = (properties: Record<string, unknown>) => recordedItem('drone', { properties });

describe('one pass', () => {
  it('holds the Sentinel-2 tiles of one sensing run, sorted by tile name', () => {
    const passes = passesOf(
      'sentinel-2',
      recordedItem('sentinel2Tile31'),
      recordedItem('sentinel2Tile30'),
    );
    expect(passes).toHaveLength(1);
    expect(tilesOf(passes[0])).toEqual(['30SYJ', '31SBD']);
    expect(passes[0]).toMatchObject({
      sceneId: 'sentinel-2/S2B_20241031T105109_R051',
      source: 'sentinel-2',
      servedBy: 'planetary_computer',
      satellite: 'Sentinel-2B',
      relativeOrbit: 51,
      takenAt: '2024-10-31T10:51:09Z',
      nativeM: 10,
      license: 'Copernicus Sentinel data terms',
      credit: 'Contains modified Copernicus Sentinel data 2024',
    });
    expect(passes[0]).not.toHaveProperty('takenUntil');
  });

  it('never mixes satellites, orbits, or sensing runs', () => {
    const [, , , orbit, tile, processed] = recordedItem('sentinel2Tile30').id.split('_');
    const named = (satellite: string, start: string, run = orbit) =>
      recordedItem('sentinel2Tile30', {
        id: `${satellite}_MSIL2A_${start}_${run}_${tile}_${processed}`,
      });
    const passes = passesOf(
      'sentinel-2',
      recordedItem('sentinel2Tile30'),
      named('S2A', '20241031T105109'),
      named('S2B', '20241031T105110'),
      named('S2B', '20241031T105109', 'R094'),
    );
    expect(passes.map(({ sceneId }) => sceneId).sort()).toEqual([
      'sentinel-2/S2A_20241031T105109_R051',
      'sentinel-2/S2B_20241031T105109_R051',
      'sentinel-2/S2B_20241031T105109_R094',
      'sentinel-2/S2B_20241031T105110_R051',
    ]);
  });

  it('holds both halves of a tile that two ground stations received', () => {
    const [pass, ...others] = passesOf(
      'sentinel-2',
      recordedItem('fijiSouth'),
      recordedItem('fijiNorth'),
    );
    expect(others).toEqual([]);
    expect(pass?.records.map(({ id }) => id)).toEqual([
      'S2B_MSIL2A_20261009T221939_R029_T60KYG_20261009T235634',
      'S2B_MSIL2A_20261009T221939_R029_T60KYG_20261010T012908',
    ]);
  });

  it('holds Landsat scenes of neighboring rows, and leaves the next visit apart', () => {
    const row32 = recordedItem('landsat', {
      id: 'LC08_L2SP_198032_20241030_02_T1',
      properties: { datetime: '2024-10-30T10:36:58.876000Z' },
    });
    const nextVisit = recordedItem('landsat', {
      id: 'LC08_L2SP_198033_20241115_02_T1',
      properties: { datetime: '2024-11-15T10:37:25.000000Z' },
    });
    const passes = passesOf('landsat', nextVisit, recordedItem('landsat'), row32);
    expect(passes.map((pass) => [pass.sceneId, tilesOf(pass)])).toEqual([
      ['landsat/LC08_198_20241030', ['198032', '198033']],
      ['landsat/LC08_198_20241115', ['198033']],
    ]);
    expect(passes[0]?.credit).toBe('Landsat 8 image courtesy of the U.S. Geological Survey, 2024');
  });

  it('holds the NAIP photographs of one flight year, whether the year is a number or text', () => {
    const [pass, ...others] = passesOf(
      'naip',
      recordedItem('naipWest'),
      recordedItem('naipEast', { properties: { 'naip:year': '2023' } }),
      recordedItem('naipEast', {
        id: 'wa_m_4712230_ne_10_060_20191011_20191218',
        properties: { 'naip:year': 2019, datetime: '2019-10-11T16:00:00Z' },
      }),
    );
    expect(pass?.sceneId).toBe('naip/2023');
    expect(tilesOf(pass)).toEqual(['4712230_ne', '4712230_nw']);
    expect(pass?.credit).toBe('U. S. Department of Agriculture, Farm Service Agency, NAIP 2023');
    expect(others.map(({ sceneId }) => sceneId)).toEqual(['naip/2019']);
  });

  it('holds the scenes of one Planet strip, titled by what their titles share', () => {
    const [pass, ...others] = passesOf(
      'planet',
      recordedItem('planetSouth'),
      recordedItem('planetNorth'),
    );
    expect(others).toEqual([]);
    expect(pass).toMatchObject({
      sceneId: 'planet/9171091',
      takenAt: '2026-12-18T07:31:21Z',
      title: 'Floods, Dar es Salaam, Tanzania (December 2026)',
      satellite: 'planetscope 25a8',
      servedBy: 'hot_openaerialmap',
      credit: '© 2026 Planet Labs PBC, CC BY-NC 4.0',
    });
  });

  it('of one scene keeps the whole title', () => {
    const [pass] = passesOf('planet', recordedItem('planetSouth'));
    expect(pass?.title).toBe(
      'Floods, Dar es Salaam, Tanzania (December 2026) - 20261218_073124_18_25a8',
    );
  });
});

describe('a pass over midnight', () => {
  const passes = passesOf(
    'sentinel-1',
    radarAt('2024-11-02T00:00:12.500000Z'),
    radarAt('2024-11-01T23:59:47.500000Z'),
  );

  it('stays whole and goes by its first day', () => {
    expect(passes).toHaveLength(1);
    expect(passes[0]).toMatchObject({
      sceneId: 'sentinel-1/S1A_20241101_R110',
      takenAt: '2024-11-01T23:59:47Z',
      takenUntil: '2024-11-02T00:00:12Z',
    });
  });

  it('ends where five minutes pass without a record', () => {
    const near = radarAt('2024-11-01T06:07:19.000000Z');
    const far = radarAt('2024-11-01T06:07:20.000000Z');
    const first = radarAt('2024-11-01T06:02:19.000000Z');
    expect(passesOf('sentinel-1', first, near)).toHaveLength(1);
    expect(passesOf('sentinel-1', first, far)).toHaveLength(2);
  });

  it('of Sentinel-2 has the day its sensing run began', () => {
    const [pass] = passesOf(
      'sentinel-2',
      recordedItem('fijiSouth', {
        id: 'S2B_MSIL2A_20261009T235939_R029_T60KYG_20261010T012908',
        properties: { datetime: '2026-10-10T00:02:11.024000Z' },
      }),
    );
    expect(pass?.sceneId).toBe('sentinel-2/S2B_20261009T235939_R029');
    expect(pass && passDay(pass)).toBe('2026-10-09');
  });
});

describe('copies of one tile', () => {
  const first = recordedItem('sentinel2Tile30', {
    id: 'S2A_MSIL2A_20231211T105431_R051_T30SYJ_20231211T161417',
  });
  const reprocessed = recordedItem('sentinel2Tile30', {
    id: 'S2A_MSIL2A_20231211T105431_R051_T30SYJ_20241103T225141',
  });

  it.each([
    ['first', [first, reprocessed]],
    ['last', [reprocessed, first]],
  ])('the one processed last stays when it is listed %s', (_, items) => {
    const [pass] = passesOf('sentinel-2', ...items);
    expect(pass?.records.map(({ id }) => id)).toEqual([reprocessed.id]);
  });

  it('a copy with a processing time wins over one without', () => {
    const undated = recordedItem('landsat', { properties: { created: undefined } });
    const dated = recordedItem('landsat', { id: 'LC08_L2SP_198033_20241030_02_T2' });
    const [pass] = passesOf('landsat', undated, dated);
    expect(pass?.records.map(({ id }) => id)).toEqual([dated.id]);
  });
});

describe('images of several days', () => {
  it('a drone mosaic has its first and last day', () => {
    const [pass] = passesOf('openaerialmap', recordedItem('drone'));
    expect(pass).toMatchObject({
      takenAt: '2024-10-01T13:00:00Z',
      takenUntil: '2024-10-03T15:00:00Z',
      license: 'CC-BY-4.0',
      credit: 'OMDTZ, via OpenAerialMap, CC-BY-4.0',
    });
  });

  it('a mosaic that ends on the day it began has one time', () => {
    const [pass] = passesOf('openaerialmap', drone({ end_datetime: '2024-10-01T15:00:00Z' }));
    expect(pass).not.toHaveProperty('takenUntil');
  });

  it('uploads are never joined, whatever they share', () => {
    const other = recordedItem('drone', { id: '59e62b953d6412ef7220a336' });
    expect(passesOf('openaerialmap', recordedItem('drone'), other)).toHaveLength(2);
  });

  it('an upload without any license says so', () => {
    const [record] = recordsFrom([drone({ license: undefined })]);
    expect(group('openaerialmap', record ? [record] : [])[0]).toMatchObject({
      license: 'not stated',
      credit: 'OMDTZ, via OpenAerialMap, not stated',
    });
  });
});

describe('the cloud figure of a pass', () => {
  it('of one record is its own', () => {
    expect(passesOf('landsat', recordedItem('landsat'))[0]?.sceneCloudPercent).toBe(1.69);
  });

  it('is missing when no record has one', () => {
    expect(passesOf('openaerialmap', recordedItem('drone'))[0]).not.toHaveProperty(
      'sceneCloudPercent',
    );
  });

  /** The recorded tile over a box. The first name in order supplies the ground that both hold. */
  const tile = (name: string, cloud: number | undefined, bbox: number[]) =>
    recordedItem('sentinel2Tile30', {
      id: `S2B_MSIL2A_20241031T105109_R051_T${name}_20241031T133016`,
      bbox,
      geometry: undefined,
      properties: { 'eo:cloud_cover': cloud },
    });
  const [west, south, east, north] = PAIPORTA.bbox;
  const middle = (west + east) / 2;

  it('counts a tile by the share of the area it supplies, so ground held twice counts once', () => {
    // The first tile supplies everything, the second nothing.
    const [pass] = passesOf(
      'sentinel-2',
      tile('30SYJ', 10, [west, south, east, north]),
      tile('31SBD', 90, [west, south, east, north]),
    );
    expect(pass?.sceneCloudPercent).toBe(10);
  });

  it('is the mean of two halves', () => {
    const [pass] = passesOf(
      'sentinel-2',
      tile('30SYJ', 10, [west - 1, south, middle, north]),
      tile('31SBD', 90, [middle, south, east + 1, north]),
    );
    expect(pass?.sceneCloudPercent).toBeCloseTo(50, 9);
  });

  it('leaves out records without a figure', () => {
    const [pass] = passesOf(
      'sentinel-2',
      tile('30SYJ', undefined, [west - 1, south, middle, north]),
      tile('31SBD', 90, [middle, south, east + 1, north]),
    );
    expect(pass?.sceneCloudPercent).toBe(90);
  });

  it('of Maxar weighs every tile by the ground it holds', () => {
    const strip = (quadkey: string, cloud: number, bbox: number[]) =>
      recordedItem('maxar', {
        id: `30-${quadkey}-10300101074E6F00`,
        bbox,
        geometry: undefined,
        properties: { 'grid:code': `MXRA-Z30-${quadkey}`, 'tile:clouds_percent': cloud },
      });
    // Equal heights and widths of 3 to 1, so (3 × 20 + 1 × 60) / 4.
    const [pass] = passesOf(
      'maxar',
      strip('120020121320', 20, [-0.45, 39.4, -0.42, 39.45]),
      strip('120020121321', 60, [-0.42, 39.4, -0.41, 39.45]),
    );
    expect(pass?.sceneCloudPercent).toBeCloseTo(30, 9);
  });
});

it('the pixel size of a pass is the finest among its records', () => {
  const [pass] = passesOf(
    'maxar',
    recordedItem('maxar'),
    recordedItem('maxar', { id: 'other', properties: { 'grid:code': 'MXRA-Z30-1', gsd: 0.47 } }),
  );
  expect(pass?.nativeM).toBe(0.47);
});
