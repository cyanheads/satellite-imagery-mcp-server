/**
 * @fileoverview Tests of the second source of Sentinel-2, from the searches and byte ranges it sends to the records and values it gives.
 * @module tests/services/earth-search/earth-search-provider.test
 */

import { readFileSync } from 'node:fs';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupPasses } from '@/services/catalog/pass-grouping.js';
import type { EarthSearchItem } from '@/services/earth-search/earth-search-items.js';
import { EarthSearchProvider } from '@/services/earth-search/earth-search-provider.js';
import { recordsFrom } from '@/services/earth-search/earth-search-records.js';
import { utmForward } from '@/services/earth-search/utm.js';
import { boxSidesKm, checkGrid, type Grid, measureGrid, pictureGrid } from '@/services/geo/grid.js';
import { type CallBudget, startCallBudget } from '@/services/shared/call-budget.js';
import { disposeUpstreams } from '@/services/shared/http.js';
import type { Bbox, CatalogRecord, LayerName, LayerStack, Pass } from '@/services/types.js';
import { areaOf } from '../../helpers/areas.js';
import { type Item, recordsFrom as mainRecordsFrom, recordedItem } from '../../helpers/catalog.js';
import { type Ending, runToEnd } from '../../helpers/clock.js';
import { openFile } from '../../helpers/cog.js';
import {
  EARTH_SEARCH,
  earthItem,
  earthSearchOf,
  FIRST_FILES,
  SECOND_FILES,
} from '../../helpers/earth-search.js';
import { FakeNetwork, json, type Reply, silent, status } from '../../helpers/fake-network.js';
import { type OpenTile, openTiles } from '../../helpers/open-tiles.js';

const ctx = createMockContext();
const network = new FakeNetwork();
let provider: EarthSearchProvider;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
  network.install();
  provider = new EarthSearchProvider();
});

afterEach(() => {
  disposeUpstreams();
  vi.useRealTimers();
  network.restore();
});

type Clock = <T>(run: () => Promise<T>) => Promise<Ending<T>>;

/** A clock that stands still, for reads of files: unpacking a tile takes real time. */
const still: Clock = async (run) => ({ value: await run(), elapsedMs: 0 });

async function finish<T>(
  work: (budget: CallBudget) => Promise<T>,
  { clock = still, signal = new AbortController().signal } = {},
): Promise<T> {
  const { error, value } = await clock(async () => {
    using budget = startCallBudget(signal);
    return await work(budget);
  });
  if (error !== undefined) throw error;
  return value as T;
}

const areaIn = (bbox: Bbox) => areaOf(bbox, boxSidesKm(bbox));

/** Around Paiporta, Spain, 2.1 by 2.7 km. */
const AREA = areaIn([-0.4259, 39.4128, -0.4017, 39.4367]);
const CENTER = [-0.4138, 39.4248] as const;

const idsOf = (records: readonly CatalogRecord[]) => records.map(({ id }) => id);

/** Answers each collection in its own way. */
const byCollection =
  (first: Reply, second: Reply): Reply =>
  (request) => {
    const { collections } = request.json as { collections: string[] };
    return (collections.includes('sentinel-2-c1-l2a') ? first : second)(request);
  };

describe('a search', () => {
  const search = (window = { from: '2024-10-26', to: '2024-10-26' }) =>
    finish((budget) => provider.search(AREA, window, budget, ctx), { clock: runToEnd });

  it('asks both collections, and fills in the tiles the first one lacks', async () => {
    const product = 'S2A_MSIL2A_20241026T105131_N0511_R051_T31SBD_20241026T150453.SAFE';
    const other = earthItem('secondCollection', {
      id: 'S2A_31SBD_20241026_0_L2A',
      properties: { 's2:product_uri': product },
    });
    network.on(
      EARTH_SEARCH,
      earthSearchOf(earthItem('firstCollection'), earthItem('secondCollection'), other),
    );
    const answer = await search();
    expect(idsOf(answer.records)).toEqual([
      'S2A_T30SYJ_20241026T105409_L2A',
      'S2A_31SBD_20241026_0_L2A',
    ]);
    expect(answer).not.toHaveProperty('completeBackTo');
    const asked = network.sent.map(({ json }) => (json as { collections: string[] }).collections);
    expect(asked).toEqual([['sentinel-2-c1-l2a'], ['sentinel-2-l2a']]);
  });

  it('that stops in both collections is complete from the day after the later stop', async () => {
    /** Full pages of items of one time, without an end. */
    const endless = (datetime: string): Reply =>
      json({
        features: Array.from({ length: 1000 }, () =>
          earthItem('firstCollection', { properties: { datetime } }),
        ),
        links: [{ rel: 'next', body: { next: 'more' } }],
      });
    network.on(
      EARTH_SEARCH,
      byCollection(endless('2020-02-29T11:00:15.452000Z'), endless('2019-07-01T11:00:15Z')),
    );
    expect((await search()).completeBackTo).toBe('2020-03-01');
  });

  it.each([
    ['first', status(503), earthSearchOf(earthItem('secondCollection'))],
    ['second', earthSearchOf(earthItem('firstCollection')), status(503)],
  ])(
    'fails when the %s collection alone fails, because the rest would pass for all there is',
    async (_, first, second) => {
      network.on(EARTH_SEARCH, byCollection(first, second));
      await expect(search()).rejects.toMatchObject({ data: { reason: 'source_unavailable' } });
    },
  );

  it('stops the search of one collection when the other failed', async () => {
    network.on(EARTH_SEARCH, byCollection(status(400), silent()));
    await expect(search()).rejects.toThrow('HTTP 400');
    expect(network.sent.map(({ signal }) => signal?.aborted)).toContain(true);
    expect(network.sent).toHaveLength(2);
  });
});

/** A pass as Planetary Computer lists it. */
function mainPass(area = AREA, ...ids: string[]): Pass {
  const items = ids.map((id) =>
    recordedItem('sentinel2Tile30', { id, bbox: [...area.bbox], geometry: undefined }),
  );
  const [pass] = groupPasses(mainRecordsFrom(items), 'sentinel-2', 'planetary_computer', area);
  if (!pass) throw new Error('The items give no pass.');
  return pass;
}

describe('the records of a pass', () => {
  const recordsOf = (pass: Pass, area = AREA) =>
    finish((budget) => provider.recordsOf(pass, area, budget, ctx), { clock: runToEnd });
  const PASS = 'S2A_MSIL2A_20241026T105131_R051_T30SYJ_20241026T150453';
  /** The same item under another product name and ID. */
  const item = (id: string, product: string, changes: Item['properties'] = {}): Item =>
    earthItem('firstCollection', { id, properties: { ...changes, 's2:product_uri': product } });

  it('are its own tiles, and neither other tiles of the pass nor other passes of the day', async () => {
    network.on(
      EARTH_SEARCH,
      earthSearchOf(
        earthItem('firstCollection'),
        item('other tile', 'S2A_MSIL2A_20241026T105131_N0511_R051_T31SBD_20241026T150453.SAFE'),
        item('other run', 'S2A_MSIL2A_20241026T091131_N0511_R050_T30SYJ_20241026T130453.SAFE'),
        item(
          'other satellite',
          'S2B_MSIL2A_20241026T105131_N0511_R051_T30SYJ_20241026T150453.SAFE',
        ),
      ),
    );
    expect(idsOf(await recordsOf(mainPass(AREA, PASS)))).toEqual([
      'S2A_T30SYJ_20241026T105409_L2A',
    ]);
  });

  it('are none when Earth Search does not list the pass', async () => {
    network.on(EARTH_SEARCH, earthSearchOf());
    expect(await recordsOf(mainPass(AREA, PASS))).toEqual([]);
  });

  it('are both halves of a tile cut in two, also when the pass names one of them', async () => {
    const sydney = areaIn([151, -34, 151.05, -33.96]);
    network.on(EARTH_SEARCH, earthSearchOf(earthItem('halfOne'), earthItem('halfTwo')));
    const halves = [
      'S2C_MSIL2A_20260428T000241_R030_T56HLH_20260428T024215',
      'S2C_MSIL2A_20260428T000241_R030_T56HLH_20260428T033413',
    ];
    for (const id of halves) {
      const found = await recordsOf(mainPass(sydney, id), sydney);
      expect(idsOf(found)).toEqual([
        'S2C_T56HLH_20260428T000253_L2A',
        'S2C_T56HLH_20260428T000604_L2A',
      ]);
    }
  });

  it('are found when the run began before midnight and the tile was taken after it', async () => {
    const late = 'S2A_MSIL2A_20241026T235131_N0511_R051_T30SYJ_20241027T040453.SAFE';
    network.on(
      EARTH_SEARCH,
      earthSearchOf(item('after midnight', late, { datetime: '2024-10-27T00:02:15.452000Z' })),
    );
    const pass = mainPass(AREA, 'S2A_MSIL2A_20241026T235131_R051_T30SYJ_20241027T040453');
    expect(idsOf(await recordsOf(pass))).toEqual(['after midnight']);
  });

  it('take one search for a day and an area, kept for 10 minutes', async () => {
    network.on(EARTH_SEARCH, earthSearchOf(earthItem('firstCollection')));
    const pass = mainPass(AREA, PASS);
    await recordsOf(pass);
    await recordsOf(mainPass(AREA, 'S2A_MSIL2A_20241026T091131_R050_T30SYJ_20241026T130453'));
    // One request for each collection.
    expect(network.sent).toHaveLength(2);
    await recordsOf(pass, areaIn([-0.43, 39.41, -0.4, 39.44]));
    expect(network.sent).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    await recordsOf(pass);
    expect(network.sent).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await recordsOf(pass);
    expect(network.sent).toHaveLength(6);
  });

  it('are searched for again when the day has more than the cache holds', async () => {
    const { bbox } = earthItem('firstCollection');
    // With each 30 positions counted as a record, one more than the 10,000 kept.
    const ring = Array.from({ length: 300_000 }, () => bbox?.slice(0, 2));
    const geometry = { type: 'Polygon', coordinates: [ring] };
    network.on(EARTH_SEARCH, earthSearchOf(earthItem('firstCollection', { geometry })));
    const pass = mainPass(AREA, PASS);
    await recordsOf(pass);
    await recordsOf(pass);
    expect(network.sent).toHaveLength(4);
  });
});

/** A record whose files lie in a folder of its own. */
function recordOf(tile: string, offset = 0): CatalogRecord {
  const [record] = mainRecordsFrom([recordedItem('sentinel2Tile30')]);
  const names = { B04: 'B04', B08: 'B08', SCL: 'SCL', visual: 'TCI' };
  const assets = new Map(
    Object.entries(names).map(([asset, name]) => [
      asset,
      { url: `https://sentinel-cogs.s3.us-west-2.amazonaws.com/x/${tile}/${name}.tif` },
    ]),
  );
  return { ...record!, id: tile, tile, offset, assets };
}

/** 4 km around the center of the area, in 200 columns of 20 m, in a zone of choice. */
function tileIn(zone: number, files: OpenTile['files']): OpenTile {
  const [eastM, northM] = utmForward(...CENTER, { number: zone, south: false });
  return {
    epsg: 32_600 + zone,
    origin: [Math.round(eastM) - 2000, Math.round(northM) + 2000],
    pixelM: 20,
    sizePx: 200,
    files,
  };
}

/** 21 by 26 cells of 100 m. */
const GRID = measureGrid(AREA, 100);
/** Cells in the west and the east of the middle row. */
const [WEST, EAST] = [13 * GRID.width + 1, 13 * GRID.width + GRID.width - 2];

/** A value on the west half of a tile, and no data on the rest. */
const west = (value: number) => (column: number) => (column < 100 ? value : 0);

const readLayers = (
  records: CatalogRecord[],
  layers: LayerName[],
  grid: Grid = GRID,
  signal?: AbortSignal,
): Promise<LayerStack> =>
  finish(
    (budget) => provider.readLayers(records, grid, layers, budget, ctx),
    signal ? { clock: runToEnd, signal } : {},
  );

describe('the values of records', () => {
  it('come without the offset of their own record, held at 0', async () => {
    network.on(
      SECOND_FILES,
      openTiles({
        '30SYJ': tileIn(30, { B04: west(1500) }),
        '31SBD': tileIn(31, { B04: 700 }),
      }),
    );
    const { bands, valid } = await readLayers(
      [recordOf('30SYJ', 1000), recordOf('31SBD')],
      ['red'],
    );
    expect([bands[0]?.[WEST], bands[0]?.[EAST]]).toEqual([500, 700]);
    expect(valid.every((value) => value === 1)).toBe(true);

    const dark = await readLayers([recordOf('31SBD', 1000)], ['red']);
    expect([dark.bands[0]?.[WEST], dark.valid[WEST]]).toEqual([0, 1]);
  });

  it('of classes and color images stay as they are', async () => {
    network.on(
      SECOND_FILES,
      openTiles({ '30SYJ': tileIn(30, { SCL: 4, TCI: [200, 40, 30], B08: 3000 }) }),
    );
    const { bands } = await readLayers([recordOf('30SYJ', 1000)], ['class', 'visual', 'nir']);
    expect(bands.map((band) => band[WEST])).toEqual([4, 200, 40, 30, 2000]);
  });

  it('are none where no record has data', async () => {
    network.on(SECOND_FILES, openTiles({ '30SYJ': tileIn(30, { B04: west(1500) }) }));
    const { bands, valid } = await readLayers([recordOf('30SYJ')], ['red']);
    expect([valid[WEST], valid[EAST]]).toEqual([1, 0]);
    expect(bands[0]?.[EAST]).toBe(0);
  });

  it('come from the first tile by name where two overlap, in whatever order they are given', async () => {
    network.on(
      SECOND_FILES,
      openTiles({ '30SYJ': tileIn(30, { B04: 300 }), '31SBD': tileIn(31, { B04: 700 }) }),
    );
    for (const names of [
      ['30SYJ', '31SBD'],
      ['31SBD', '30SYJ'],
    ]) {
      const { bands } = await readLayers(
        names.map((name) => recordOf(name)),
        ['red'],
      );
      expect(new Set(bands[0])).toEqual(new Set([300]));
    }
  });

  it('come from one record for all layers of a cell, also where one of its bands holds 0', async () => {
    network.on(
      SECOND_FILES,
      openTiles({
        '30SYJ': tileIn(30, { B04: 0, B08: west(3000) }),
        '31SBD': tileIn(31, { B04: 700, B08: 800 }),
      }),
    );
    const { bands } = await readLayers([recordOf('30SYJ'), recordOf('31SBD')], ['red', 'nir']);
    expect(bands.map((band) => [band[WEST], band[EAST]])).toEqual([
      [0, 700],
      [3000, 800],
    ]);
  });

  it('of a tile that begins inside the grid land in its own cells', async () => {
    const tile = tileIn(30, { B04: 300 });
    const [eastM, northM] = utmForward(AREA.bbox[0], AREA.bbox[3], { number: 30, south: false });
    // Its corner lies 1.9 km east and 1.95 km south of the corner of the grid, which has cells of 100 m.
    const origin = [Math.round(eastM) + 1900, Math.round(northM) - 1950] as const;
    network.on(SECOND_FILES, openTiles({ '30SYJ': { ...tile, origin } }));
    const { bands, valid } = await readLayers([recordOf('30SYJ')], ['red']);
    const at = (column: number, row: number) => row * GRID.width + column;
    expect([at(18, 22), at(19, 25)].map((cell) => bands[0]?.[cell])).toEqual([300, 300]);
    expect([at(16, 22), at(19, 18), at(19, 6), at(3, 22)].map((cell) => valid[cell])).toEqual([
      0, 0, 0, 0,
    ]);
  });

  it('on both sides of the 180° meridian come from the tiles of either zone', async () => {
    const taveuni = areaIn([179.98, -16.83, -179.98, -16.8]);
    const around = (zone: number, longitude: number, value: number): OpenTile => {
      const [eastM, northM] = utmForward(longitude, -16.815, { number: zone, south: true });
      return {
        epsg: 32_700 + zone,
        origin: [Math.round(eastM) - 1500, Math.round(northM) + 3000],
        pixelM: 20,
        sizePx: 300,
        files: { SCL: (column) => (column < 150 ? value : 0) },
      };
    };
    network.on(
      SECOND_FILES,
      openTiles({ '01KAB': around(1, -179.99, 4), '60KYG': around(60, 179.985, 6) }),
    );
    const grid = measureGrid(taveuni, 100);
    const { bands } = await readLayers([recordOf('60KYG'), recordOf('01KAB')], ['class'], grid);
    const row = 15 * grid.width;
    expect([bands[0]?.[row + 2], bands[0]?.[row + grid.width - 3]]).toEqual([6, 4]);
  });

  it('of a recorded file show the coast of Valencia', async () => {
    // Directories of the class layer of 2024-10-26 and the northern part of its coarsest overview.
    const head = readFileSync(new URL('../../fixtures/earth-search/scl-head.bin', import.meta.url));
    network.on(FIRST_FILES, openFile(new Uint8Array(head)));
    const coast = areaIn([-0.6, 39.1, 0.3, 39.6]);
    const grid = pictureGrid(coast, 128, 10);
    const records = recordsFrom([
      [earthItem('firstCollection')],
      [],
    ] as unknown as EarthSearchItem[][]);
    const { bands, valid } = await readLayers(records, ['class'], grid);
    expect(valid.every((value) => value === 1)).toBe(true);
    const classAt = (longitude: number, latitude: number) => {
      const column = Math.floor(((longitude + 0.6) / 0.9) * grid.width);
      const row = Math.floor(((39.6 - latitude) / 0.5) * grid.height);
      return bands[0]?.[row * grid.width + column];
    };
    // Water is class 6, vegetation 4, and bare ground 5.
    expect(classAt(-0.08, 39.36)).toBe(6); // open sea
    expect(classAt(-0.35, 39.33)).toBe(6); // the lagoon of the Albufera
    expect([4, 5]).toContain(classAt(-0.55, 39.4));
    expect([4, 5]).toContain(classAt(-0.42, 39.2));
  });
});

/** Names of the tiles whose files were asked for, in order. */
const tilesAsked = () => [
  ...new Set(network.sent.map(({ url }) => url.pathname.split('/').at(-2))),
];

describe('the records read', () => {
  const NAMES = ['30SYH', '30SYJ', '30SYK', '31SBC', '31SBD'];
  const whole = Object.fromEntries(NAMES.map((name) => [name, tileIn(30, { B04: 300 })]));

  it('are four side by side, and no more once the grid is full', async () => {
    network.on(SECOND_FILES, openTiles(whole));
    await readLayers(
      NAMES.map((name) => recordOf(name)),
      ['red'],
    );
    expect(tilesAsked()).toEqual(NAMES.slice(0, 4));
  });

  it('go on while cells are empty', async () => {
    const empty = Object.fromEntries(NAMES.map((name) => [name, tileIn(30, { B04: west(300) })]));
    network.on(SECOND_FILES, openTiles(empty));
    await readLayers(
      NAMES.map((name) => recordOf(name)),
      ['red'],
    );
    expect(tilesAsked()).toEqual(NAMES);
  });

  it('are one at a time on a grid larger than that of a measurement', async () => {
    // One tile of the file holds the whole grid.
    const wide = { ...tileIn(30, { B04: 300 }), sizePx: 400 };
    network.on(SECOND_FILES, openTiles({ '30SYJ': wide, '31SBD': wide }));
    const { bbox } = AREA;
    const grid: Grid = {
      bbox,
      width: 1025,
      height: 1024,
      pixelM: 2.6,
      parts: [{ bbox, column: 0, width: 1025 }],
    };
    const { bands } = await readLayers([recordOf('30SYJ'), recordOf('31SBD')], ['red'], grid);
    expect(tilesAsked()).toEqual(['30SYJ']);
    expect(bands[0]?.every((value) => value === 300)).toBe(true);
  });
});

describe('a file that does not answer', () => {
  const [small, large] = [checkGrid(AREA), pictureGrid(AREA, 300, 10)];

  it.each([
    ['12 s on a grid of a check', small, 12_000],
    ['25 s on a larger one', large, 25_000],
  ])('with its tiles is given up after %s', async (_, grid, expected) => {
    const file = openTiles({ '30SYJ': tileIn(30, { B04: 300 }) });
    const headOnly: Reply = (request) =>
      (request.headers.get('Range') === 'bytes=0-16383' ? file : silent())(request);
    network.on(SECOND_FILES, headOnly);
    const { elapsedMs, error } = await runToEnd(async () => {
      using budget = startCallBudget(new AbortController().signal);
      return await provider.readLayers([recordOf('30SYJ')], grid, ['red'], budget, ctx);
    });
    expect(error).toMatchObject({ data: { reason: 'source_unavailable' } });
    expect(elapsedMs).toBe(expected);
  });

  it('when it is opened is given up after 12 s on any grid', async () => {
    network.on(SECOND_FILES, silent());
    const { elapsedMs, error } = await runToEnd(async () => {
      using budget = startCallBudget(new AbortController().signal);
      return await provider.readLayers([recordOf('30SYJ')], large, ['red'], budget, ctx);
    });
    expect(error).toMatchObject({ data: { reason: 'source_unavailable' } });
    expect(elapsedMs).toBe(12_000);
  });

  it('is not waited for when another one failed', async () => {
    const reply: Reply = (request) =>
      (request.url.pathname.includes('30SYJ') ? status(404) : silent())(request);
    network.on(SECOND_FILES, reply);
    const read = readLayers([recordOf('30SYJ'), recordOf('31SBD')], ['red']);
    await expect(read).rejects.toMatchObject({ data: { reason: 'image_not_found' } });
    const [other] = network.sent.filter(({ url }) => url.pathname.includes('31SBD'));
    expect(other?.signal?.aborted).toBe(true);
  });

  it('ends with the reason of a caller who cancelled', async () => {
    network.on(SECOND_FILES, silent());
    const caller = new AbortController();
    const reason = new Error('The client closed the call.');
    setTimeout(() => caller.abort(reason), 500);
    await expect(readLayers([recordOf('30SYJ')], ['red'], GRID, caller.signal)).rejects.toBe(
      reason,
    );
  });
});
