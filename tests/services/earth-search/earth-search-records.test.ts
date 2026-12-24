/**
 * @fileoverview Tests of turning Earth Search items into records: the offset of their values, the files, and which of several items of one tile stays.
 * @module tests/services/earth-search/earth-search-records.test
 */

import { describe, expect, it } from 'vitest';
import { groupPasses } from '@/services/catalog/pass-grouping.js';
import type { EarthSearchItem } from '@/services/earth-search/earth-search-items.js';
import { recordsFrom } from '@/services/earth-search/earth-search-records.js';
import type { Bbox, CatalogRecord } from '@/services/types.js';
import { areaOf } from '../../helpers/areas.js';
import { type Item, recordsFrom as mainRecordsFrom, recordedItem } from '../../helpers/catalog.js';
import { type EarthItem, earthItem } from '../../helpers/earth-search.js';
import { collectGarbage } from '../../helpers/garbage.js';

/** Records of the items of the first and the second collection. */
const records = (first: Item[], second: Item[] = []): CatalogRecord[] =>
  recordsFrom([first, second] as unknown as EarthSearchItem[][]);

/** The records of one recorded item, in the collection it comes from. */
const recordsOfItem = (name: EarthItem, changes: Partial<Item> = {}): CatalogRecord[] => {
  const item = earthItem(name, changes);
  return item.collection === 'sentinel-2-c1-l2a' ? records([item]) : records([], [item]);
};

/** Changes the product name of an item, which holds satellite, run, tile, and processing time. */
const renamed = (name: EarthItem, product: string, changes: Partial<Item> = {}): Item =>
  earthItem(name, { ...changes, properties: { 's2:product_uri': product } });

/** Sets where the files of an item lie. */
const filed = (name: EarthItem, href: string, changes: Partial<Item> = {}): Item => {
  const item = earthItem(name, changes);
  return { ...item, assets: { ...item.assets, visual: { href } } };
};

const FIRST = 'https://e84-earth-search-sentinel-data.s3.us-west-2.amazonaws.com/sentinel-2-c1-l2a';
const SECOND = 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs';

describe('the offset of the stored values', () => {
  it.each<[string, EarthItem, number]>([
    ['1000 in the first collection, as the item states it', 'firstCollection', 1000],
    ['0 in the second collection where the item says it was applied', 'secondCollection', 0],
    ['1000 there for a product processed before the correction began', 'beforeCorrection', 1000],
    ['0 there for a product processed later, although the item denies it', 'afterCorrection', 0],
    ['0 for a product that never had one', 'withoutOffset', 0],
    ['1000 for the first half of a tile', 'halfOne', 1000],
    ['1000 for the second half of a tile', 'halfTwo', 1000],
    ['1000 for an old image that was processed again', 'across180', 1000],
  ])('is %s', (_, name, expected) => {
    expect(recordsOfItem(name).map(({ offset }) => offset)).toEqual([expected]);
  });

  it.each([
    ['20220227T185959', 1000],
    ['20220227T190000', 0],
  ])('of the second collection for a product processed at %s is %i', (processed, expected) => {
    const product = `S2B_MSIL2A_20220224T142729_N0400_R053_T20MRB_${processed}.SAFE`;
    const [record] = records([], [renamed('beforeCorrection', product)]);
    expect(record?.offset).toBe(expected);
  });

  it('is 0 for an item that says it was applied, whenever the product was processed', () => {
    const { properties } = earthItem('beforeCorrection');
    const applied = { ...properties, 'earthsearch:boa_offset_applied': true };
    const [record] = recordsOfItem('beforeCorrection', { properties: applied });
    expect(record?.offset).toBe(0);
  });

  it('follows the scale of the values', () => {
    const item = earthItem('firstCollection');
    item.assets!.red = { 'raster:bands': [{ scale: 0.0002, offset: -0.1 }] };
    expect(records([item])[0]?.offset).toBe(500);
  });
});

describe('a record', () => {
  it('has the facts of the product, with the ID and collection of Earth Search', () => {
    expect(recordsOfItem('firstCollection')).toMatchObject([
      {
        id: 'S2A_T30SYJ_20241026T105409_L2A',
        collection: 'sentinel-2-c1-l2a',
        satellite: 'Sentinel-2A',
        sensingStart: '20241026T105131',
        // The start of the run, as the main catalog has it. The item states the time of the tile, 11:00:15.
        takenAt: '2024-10-26T10:51:31Z',
        processedAt: '2024-10-26T15:04:53Z',
        relativeOrbit: 51,
        tile: '30SYJ',
        cloudPercent: 20.928942,
        nativeM: 10,
        bbox: [-0.699351, 38.706573, 0.612348, 39.726806],
      },
    ]);
  });

  it('groups into a pass with the scene ID of the main catalog', () => {
    const area = areaOf([-0.4259, 39.4128, -0.4017, 39.4367], { widthKm: 2.1, heightKm: 2.7 });
    const listed = mainRecordsFrom([
      recordedItem('sentinel2Tile30', {
        id: 'S2A_MSIL2A_20241026T105131_R051_T30SYJ_20241026T150453',
      }),
    ]);
    const [main] = groupPasses(listed, 'sentinel-2', 'planetary_computer', area);
    for (const name of ['firstCollection', 'secondCollection'] as const) {
      const [pass] = groupPasses(recordsOfItem(name), 'sentinel-2', 'earth_search', area);
      expect(pass?.sceneId).toBe('sentinel-2/S2A_20241026T105131_R051');
      expect(pass?.sceneId).toBe(main?.sceneId);
      expect(pass?.takenAt).toBe('2024-10-26T10:51:31Z');
    }
  });

  it.each<[EarthItem, string]>([
    ['firstCollection', `${FIRST}/30/S/YJ/2024/10/S2A_T30SYJ_20241026T105409_L2A`],
    ['secondCollection', `${SECOND}/30/S/YJ/2024/10/S2A_30SYJ_20241026_0_L2A`],
  ])('of %s lists every file in the folder of its tile', (name, folder) => {
    const [record] = recordsOfItem(name);
    expect(record?.assets.size).toBe(14);
    expect(record?.assets.get('visual')).toMatchObject({
      url: `${folder}/TCI.tif`,
      mPerPx: 10,
      widthPx: 10_980,
      heightPx: 10_980,
    });
    expect(record?.assets.get('B8A')).toMatchObject({
      url: `${folder}/B8A.tif`,
      mPerPx: 20,
      widthPx: 5490,
    });
    expect(record?.assets.get('SCL')?.url).toBe(`${folder}/SCL.tif`);
    expect(record?.assets.get('B01')).toMatchObject({ mPerPx: 60, widthPx: 1830 });
  });

  it('without a cloud figure or a box of its own has none, and the outline gives the box', () => {
    const [west, south, east, north] = [-0.6, 39, 0.4, 39.5];
    const [record] = recordsOfItem('firstCollection', {
      bbox: undefined,
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [west, south],
            [east, south],
            [east, north],
            [west, north],
            [west, south],
          ],
        ],
      },
      properties: { 'eo:cloud_cover': undefined },
    });
    expect(record?.bbox).toEqual([west, south, east, north]);
    expect(record).not.toHaveProperty('cloudPercent');
  });
});

it('a record that is kept holds on to its own item alone', async () => {
  const items = Array.from({ length: 200 }, (_, index) => {
    const product = `S2A_MSIL2A_20241026T105131_N0511_R051_T30SYJ_20241026T15${String(index).padStart(4, '0')}.SAFE`;
    return renamed('firstCollection', product, { id: `item ${index}` });
  });
  const others = items.slice(1).map((item) => new WeakRef(item));
  const [kept] = records(items.splice(0));
  await collectGarbage();
  expect(kept?.id).toBe('item 0');
  // A collector may overlook some of what nobody holds.
  expect(others.filter((other) => other.deref()).length).toBeLessThan(20);
  expect(kept?.assets.size).toBe(14);
});

describe('an item is left out', () => {
  it('when its files lie in a bucket that takes an account', () => {
    expect(recordsOfItem('closedFiles')).toEqual([]);
  });

  it.each([
    [
      'a host that starts like an open one',
      `${SECOND.replace('.com', '.com.example.org')}/x/TCI.tif`,
    ],
    ['a file with another name', `${SECOND}/x/preview.tif`],
    ['no address', ''],
  ])('when its color image has %s', (_, href) => {
    expect(records([], [filed('secondCollection', href)])).toEqual([]);
  });

  it.each([
    'S2A_MSIL1C_20241026T105131_N0511_R051_T30SYJ_20241026T150453.SAFE',
    'S2A_USER_PRD_MSIL2A_PDMC_20160322T183902_R051.SAFE',
    '',
  ])('when its product name is "%s"', (product) => {
    expect(records([renamed('firstCollection', product)])).toEqual([]);
  });

  it('and an open copy of the same tile is used in its place, wherever it stands in the list', () => {
    const product = 'S2A_MSIL2A_20201027T105141_N0214_R051_T30SYJ_20201027T134252.SAFE';
    const copy = { ...renamed('withoutOffset', product), id: 'S2A_30SYJ_20201027_1_L2A' };
    const closed = earthItem('closedFiles');
    for (const answer of [
      [closed, copy],
      [copy, closed],
    ]) {
      expect(records([], answer).map(({ id }) => id)).toEqual(['S2A_30SYJ_20201027_1_L2A']);
    }
    // A closed item of the first collection does not hide the second collection either.
    expect(records([closed], [copy])).toHaveLength(1);
  });
});

describe('a tile that both collections hold', () => {
  const idsOf = (found: CatalogRecord[]) => found.map(({ id }) => id);

  it('comes from the first, which keeps the values as published', () => {
    const found = records([earthItem('firstCollection')], [earthItem('secondCollection')]);
    expect(idsOf(found)).toEqual(['S2A_T30SYJ_20241026T105409_L2A']);
  });

  it('comes from the first also when the second holds another processing of it', () => {
    const product = 'S2A_MSIL2A_20241026T105131_N0512_R051_T30SYJ_20250301T010203.SAFE';
    const found = records([earthItem('firstCollection')], [renamed('secondCollection', product)]);
    expect(idsOf(found)).toEqual(['S2A_T30SYJ_20241026T105409_L2A']);
  });

  it('is joined by tiles that only the second holds', () => {
    const product = 'S2A_MSIL2A_20241026T105131_N0511_R051_T31SBD_20241026T150453.SAFE';
    const other = { ...renamed('secondCollection', product), id: 'S2A_31SBD_20241026_0_L2A' };
    const found = records([earthItem('firstCollection')], [earthItem('secondCollection'), other]);
    expect(idsOf(found)).toEqual(['S2A_T30SYJ_20241026T105409_L2A', 'S2A_31SBD_20241026_0_L2A']);
  });

  it('is listed once when one collection lists the same product twice', () => {
    const twice = [earthItem('secondCollection'), earthItem('secondCollection', { id: 'again' })];
    expect(idsOf(records([], twice))).toEqual(['S2A_30SYJ_20241026_0_L2A']);
  });

  it('keeps every processing that its own collection lists, and the pass takes the latest', () => {
    const later = renamed(
      'firstCollection',
      'S2A_MSIL2A_20241026T105131_N0512_R051_T30SYJ_20250301T010203.SAFE',
      { id: 'processed again' },
    );
    const found = records([earthItem('firstCollection'), later]);
    expect(found).toHaveLength(2);
    const area = areaOf([-0.4259, 39.4128, -0.4017, 39.4367], { widthKm: 2.1, heightKm: 2.7 });
    const passes = groupPasses(found, 'sentinel-2', 'earth_search', area);
    expect(passes.map((pass) => idsOf([...pass.records]))).toEqual([['processed again']]);
  });
});

describe('a tile cut in two by a change of ground station', () => {
  it('gives two records, of which the later half has a name of its own', () => {
    const found = records([earthItem('halfTwo'), earthItem('halfOne')]);
    const tiles = new Map(found.map(({ id, tile }) => [id, tile]));
    expect(tiles).toEqual(
      new Map([
        ['S2C_T56HLH_20260428T000604_L2A', '56HLH_20260428T000604'],
        ['S2C_T56HLH_20260428T000253_L2A', '56HLH'],
      ]),
    );
    const sydney: Bbox = [151, -34, 151.3, -33.8];
    const area = areaOf(sydney, { widthKm: 27.7, heightKm: 22.2 });
    const passes = groupPasses(found, 'sentinel-2', 'earth_search', area);
    expect(passes.map((pass) => pass.records.length)).toEqual([2]);
  });

  it('is whole when each collection holds one of the halves', () => {
    const later = filed('halfTwo', `${SECOND}/56/H/LH/2026/4/S2C_56HLH_20260428_1_L2A/TCI.tif`, {
      id: 'S2C_56HLH_20260428_1_L2A',
      collection: 'sentinel-2-l2a',
    });
    const found = records([earthItem('halfOne')], [later]);
    expect(found.map(({ id }) => id)).toEqual([
      'S2C_T56HLH_20260428T000253_L2A',
      'S2C_56HLH_20260428_1_L2A',
    ]);
  });
});

it('a tile over the 180° meridian keeps its box with west above east', () => {
  const [record] = recordsOfItem('across180');
  expect(record?.bbox).toEqual([179.239219, -17.254841, -179.715471, -16.247772]);
  expect(record?.tile).toBe('01KAB');
});
