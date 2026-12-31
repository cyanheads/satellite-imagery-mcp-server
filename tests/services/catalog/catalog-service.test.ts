/**
 * @fileoverview Tests of the catalog service. Both catalogs are searches over recorded items behind a fake `fetch`.
 * @module tests/services/catalog/catalog-service.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StacCatalogService } from '@/services/catalog/catalog-service.js';
import { type Services, setServices } from '@/services/registry.js';
import { startCallBudget } from '@/services/shared/call-budget.js';
import { disposeUpstreams } from '@/services/shared/http.js';
import type {
  CatalogRecord,
  DateWindow,
  Pass,
  Position,
  ResolvedArea,
  SceneSource,
  SentinelFallback,
} from '@/services/types.js';
import { areaOf } from '../../helpers/areas.js';
import {
  catalogOf,
  HOT,
  HOT_LICENSE,
  type Item,
  PLANETARY,
  recordedItem,
  recordsFrom,
  searchIn,
} from '../../helpers/catalog.js';
import { runToEnd } from '../../helpers/clock.js';
import { failureOf, thrownBy } from '../../helpers/failure.js';
import { FakeNetwork, json, status } from '../../helpers/fake-network.js';
import { useFreshClock } from '../../helpers/fresh-clock.js';
import { wavyRing } from '../../helpers/outlines.js';
import { seededRandom } from '../../helpers/random.js';

const PAIPORTA = areaOf([-0.4259, 39.4128, -0.4017, 39.4367], { widthKm: 2.1, heightKm: 2.7 });
const SEATTLE = areaOf([-122.35, 47.6, -122.3, 47.62], { widthKm: 3.8, heightKm: 2.2 });
const DAR_ES_SALAAM = areaOf([39.2, -6.86, 39.32, -6.76], { widthKm: 13.3, heightKm: 11.1 });

const ctx = createMockContext();
const network = new FakeNetwork();
let catalog: StacCatalogService;

beforeEach(() => {
  useFreshClock('2026-12-23T12:00:00Z');
  network.install();
  network.on(
    'noaa-eri-pds.s3.amazonaws.com/',
    () => new Response('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>'),
  );
  network.on(HOT_LICENSE, json({ id: 'openaerialmap', license: 'CC-BY-4.0' }));
  catalog = new StacCatalogService();
});

afterEach(() => {
  disposeUpstreams();
  vi.useRealTimers();
  network.restore();
});

/** Serves items from the catalog that holds their collection. */
function serve(...items: Item[]): void {
  network.on(PLANETARY, catalogOf(items));
  network.on(HOT, catalogOf(items));
}

/** Runs a call to its end on fake timers, and throws what it throws. */
async function finish<T>(call: () => Promise<T>): Promise<T> {
  const { error, value } = await runToEnd(call);
  if (error !== undefined) throw error;
  return value as T;
}

const search = (
  area: ResolvedArea,
  windows: Partial<Record<SceneSource, DateWindow>>,
  signal = new AbortController().signal,
) =>
  finish(async () => {
    using budget = startCallBudget(signal);
    const given = new Map(Object.entries(windows) as [SceneSource, DateWindow][]);
    return await catalog.search(area, given, budget, ctx);
  });

const byId = (sceneId: string, area = PAIPORTA) =>
  finish(async () => {
    using budget = startCallBudget(new AbortController().signal);
    return await catalog.byId(sceneId, area, budget, ctx);
  });

const latest = (area: ResolvedArea) =>
  finish(async () => {
    using budget = startCallBudget(new AbortController().signal);
    return await catalog.latestBySource(area, budget, ctx);
  });

const firstAfter = (source: SceneSource, day: string, area = PAIPORTA) =>
  finish(async () => {
    using budget = startCallBudget(new AbortController().signal);
    return await catalog.firstAfter(source, day, area, budget, ctx);
  });

const idsOf = (passes: readonly Pass[]) => passes.map(({ sceneId }) => sceneId);

/** Everything recorded near Paiporta. */
const valencia = () => [
  recordedItem('sentinel2Tile31'),
  recordedItem('sentinel2Tile30'),
  recordedItem('landsat'),
  recordedItem('sentinel1'),
  recordedItem('maxar'),
];
const AUTUMN = { from: '2024-10-01', to: '2024-11-30' };

describe('a search', () => {
  it('keeps known NOAA flights on a failed refresh and treats absence as unknown', async () => {
    serve();
    network.on('noaa-eri-pds.s3.amazonaws.com/', status(403));
    const area = areaOf([-85.28, 29.79, -85.27, 29.8], { widthKm: 1, heightKm: 1 });
    const found = await search(area, {
      noaa: { from: '2026-10-10', to: '2026-10-10' },
      maxar: { to: '2026-10-10' },
    });
    expect(found.failed).toEqual(['noaa']);
    expect(idsOf(found.passes)).toContain('noaa/20261010a');
    const flight = await byId('noaa/20261010a', area);
    expect(flight?.sceneId).toBe('noaa/20261010a');
    expect(flight && catalog.files(flight)[0]?.takenAt).toBe('2026-10-10');
    expect((await failureOf(() => byId('noaa/20261010z', area))).data?.reason).toBe(
      'source_unavailable',
    );
    expect((await failureOf(() => latest(area))).data?.reason).toBe('source_unavailable');
    expect(network.sentTo(HOT).map((request) => searchIn(request).collections)).not.toContainEqual(
      expect.arrayContaining(['noaa-eri-pds']),
    );
  });

  it('lists the passes of every source, newest first', async () => {
    serve(...valencia());
    const found = await search(PAIPORTA, {
      'sentinel-2': AUTUMN,
      landsat: AUTUMN,
      'sentinel-1': AUTUMN,
      maxar: AUTUMN,
    });
    expect(idsOf(found.passes)).toEqual([
      'sentinel-1/S1A_20241101_R110',
      'sentinel-2/S2B_20241031T105109_R051',
      'maxar/10300101074E6F00',
      'landsat/LC08_198_20241030',
    ]);
    expect(found.failed).toEqual([]);
    expect(found.copies.size).toBe(0);
    expect(found).not.toHaveProperty('completeBackTo');
  });

  it('asks for whole days, five minutes wider at each end, and only for the fields it uses', async () => {
    serve();
    await search(PAIPORTA, { landsat: { from: '2024-10-30', to: '2024-10-31' } });
    const [request] = network.sentTo(PLANETARY);
    expect(request?.json).toEqual({
      collections: ['landsat-c2-l2'],
      intersects: {
        type: 'Polygon',
        coordinates: [
          [
            [-0.4259, 39.4128],
            [-0.4017, 39.4128],
            [-0.4017, 39.4367],
            [-0.4259, 39.4367],
            [-0.4259, 39.4128],
          ],
        ],
      },
      datetime: '2024-10-29T23:55:00.000Z/2024-11-01T00:05:00.000Z',
      sortby: [{ field: 'datetime', direction: 'desc' }],
      fields: {
        include: [
          'id',
          'collection',
          'bbox',
          'geometry',
          'properties.created',
          'properties.datetime',
          'properties.eo:cloud_cover',
          'properties.proj:shape',
          'assets.qa_pixel.href',
          'assets.lwir11.href',
          'assets.lwir.href',
          'assets.qa.href',
        ],
        exclude: ['links'],
      },
      limit: 2000,
    });
  });

  it('asks for the publishers of releases together when they share a window, and apart otherwise', async () => {
    serve(recordedItem('maxar'));
    const together = { vantor: AUTUMN, maxar: AUTUMN, planet: AUTUMN };
    await search(PAIPORTA, together);
    const collections = () => network.sentTo(HOT).map((request) => searchIn(request).collections);
    expect(collections()).toEqual([['vantor-opendata', 'maxar-opendata', 'planet-opendata']]);

    await search(PAIPORTA, { ...together, planet: { to: '2024-11-30' } });
    expect(collections().slice(1)).toEqual([
      ['vantor-opendata', 'maxar-opendata'],
      ['planet-opendata'],
    ]);
  });

  it('answers the same search twice from one request, for ten minutes', async () => {
    serve(recordedItem('landsat'));
    await search(PAIPORTA, { landsat: AUTUMN });
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    await search(PAIPORTA, { landsat: AUTUMN });
    expect(network.sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await search(PAIPORTA, { landsat: AUTUMN });
    expect(network.sent).toHaveLength(2);
  });

  it('is asked for again when its records are more than the cache holds', async () => {
    // With each 30 positions counted as a record, one more than the 50,000 kept.
    const ring = Array.from({ length: 1_500_000 }, () => [0, 0]);
    const heavy = recordedItem('landsat', { geometry: { type: 'Polygon', coordinates: [ring] } });
    network.on(PLANETARY, json({ features: [heavy], links: [] }), catalogOf(valencia()));
    expect((await search(PAIPORTA, { landsat: AUTUMN })).passes).toEqual([]);
    expect((await search(PAIPORTA, { landsat: AUTUMN })).passes).toHaveLength(1);
  });

  it('leaves out a scene whose box holds the area and whose outline does not', async () => {
    serve(recordedItem('landsat'));
    // The southwest corner of the scene's box, which the tilted scene leaves empty.
    const corner = areaOf([-1.01, 37.8, -0.99, 37.82], { widthKm: 1.8, heightKm: 2.2 });
    expect((await search(corner, { landsat: AUTUMN })).passes).toEqual([]);
  });

  it('leaves out items without a time and keeps the rest', async () => {
    const undated = recordedItem('landsat', {
      id: 'LC08_L2SP_198032_20241030_02_T1',
      properties: { datetime: null },
    });
    network.on(PLANETARY, json({ features: [undated, recordedItem('landsat')], links: [] }));
    const { passes } = await search(PAIPORTA, { landsat: AUTUMN });
    expect(passes.map(({ records }) => records.length)).toEqual([1]);
  });

  it('finds scenes stored past 180° and past -180° for an area at the meridian', async () => {
    const past = recordedItem('sentinel1', {
      bbox: [179.5, -17.3, 181.5, -16.2],
      geometry: undefined,
    });
    const before = recordedItem('sentinel1', {
      id: 'S1A_IW_GRDH_1SDV_20241113T060207_20241113T060232_056532_06EE66_rtc',
      bbox: [-180.5, -17.3, -178.5, -16.2],
      geometry: undefined,
      properties: { datetime: '2024-11-13T06:02:19Z' },
    });
    serve(past, before);
    const taveuni = areaOf([179.9, -17, -179.8, -16.7], { widthKm: 32, heightKm: 33 });
    const { passes } = await search(taveuni, { 'sentinel-1': AUTUMN });
    expect(idsOf(passes)).toEqual(['sentinel-1/S1A_20241113_R110', 'sentinel-1/S1A_20241101_R110']);
  });
});

describe('the window of a search', () => {
  /** The recorded radar scene at another time. */
  const radarAt = (stamp: string, datetime: string) =>
    recordedItem('sentinel1', {
      id: `S1A_IW_GRDH_1SDV_${stamp}_${stamp}_056357_06E766_rtc`,
      properties: { datetime },
    });

  it('holds a pass over midnight on its first day, whole, and not on the second', async () => {
    serve(
      radarAt('20241101T235947', '2024-11-01T23:59:47Z'),
      radarAt('20241102T000012', '2024-11-02T00:00:12Z'),
    );
    const on = async (day: string) =>
      (await search(PAIPORTA, { 'sentinel-1': { from: day, to: day } })).passes;
    expect((await on('2024-11-01')).map(({ records }) => records.length)).toEqual([2]);
    expect(await on('2024-11-02')).toEqual([]);
  });

  it.each([
    ['ends inside it', { from: '2024-10-02', to: '2024-10-31' }],
    ['begins inside it', { from: '2024-09-01', to: '2024-10-02' }],
  ])('holds an image of several days that %s only when it takes parts', async (_, window) => {
    serve(recordedItem('drone'));
    const find = (openaerialmap: DateWindow) => search(DAR_ES_SALAAM, { openaerialmap });
    expect((await find(window)).passes).toEqual([]);
    expect(idsOf((await find({ ...window, partly: true })).passes)).toEqual([
      'openaerialmap/67556e969da8040001df9950',
    ]);
  });

  it('holds an image of several days that lie in it, both ends included', async () => {
    serve(recordedItem('drone'));
    const window = { from: '2024-10-01', to: '2024-10-03' };
    expect((await search(DAR_ES_SALAAM, { openaerialmap: window })).passes).toHaveLength(1);
  });

  it('takes an end after today for today', async () => {
    serve(
      recordedItem('drone', {
        properties: {
          start_datetime: '2026-12-01T00:00:00Z',
          end_datetime: '2027-12-01T00:00:00Z',
        },
      }),
    );
    const window = { from: '2026-11-01', to: '2026-12-23' };
    expect((await search(DAR_ES_SALAAM, { openaerialmap: window })).passes).toHaveLength(1);
  });

  it('of NAIP is applied to whole flight years, read over all dates', async () => {
    // One flight year with photographs of July and September, as Washington had in 2013.
    const west = recordedItem('naipWest', {
      id: 'wa_m_4712230_nw_10_1_20130715_20131022',
      properties: { 'naip:year': 2013, datetime: '2013-07-15T16:00:00Z' },
    });
    const east = recordedItem('naipEast', {
      id: 'wa_m_4712230_ne_10_1_20130910_20131022',
      properties: { 'naip:year': 2013, datetime: '2013-09-10T16:00:00Z' },
    });
    serve(west, east);
    const find = async (naip: DateWindow) => (await search(SEATTLE, { naip })).passes;
    expect(await find({ from: '2013-07-01', to: '2013-07-31' })).toEqual([]);
    const [pass] = await find({ from: '2013-07-01', to: '2013-09-30' });
    expect(pass).toMatchObject({
      sceneId: 'naip/2013',
      takenAt: '2013-07-15T16:00:00Z',
      takenUntil: '2013-09-10T16:00:00Z',
    });
    expect(network.sentTo(PLANETARY).map((request) => searchIn(request).datetime)).toEqual([
      '../2026-12-24T00:05:00.000Z',
    ]);
  });
});

describe('the cap on records', () => {
  /** Four records a day from 2026-12-22T18:00Z back. The 10,000th lies 2,499 days and 18 hours earlier, at 2020-02-18T00:00Z. */
  const longHistory = (template: Item): Item[] =>
    Array.from({ length: 10_050 }, (_, index) => {
      const newestMs = Date.parse('2026-12-22T18:00:00Z');
      const datetime = new Date(newestMs - index * 6 * 3_600_000).toISOString();
      const stamp = datetime.replace(/[-:]/g, '').slice(0, 15);
      return {
        ...template,
        id: `S1A_IW_GRDH_1SDV_${stamp}_${stamp}_056357_06E766_rtc`,
        properties: { ...template.properties, datetime },
      };
    });

  it('reads as many records beside the 180° meridian, where one of its two boxes holds them all', async () => {
    const template = recordedItem('sentinel1', {
      bbox: [179.5, -17.3, 181.5, -16.2],
      geometry: undefined,
    });
    serve(...longHistory(template));
    const vanuaLevu = areaOf([179.8, -16.9, -179.9, -16.6], { widthKm: 32, heightKm: 33 });
    const { completeBackTo } = await search(vanuaLevu, { 'sentinel-1': { to: '2026-12-23' } });
    expect(completeBackTo).toBe('2020-02-19');
  });

  it('drops passes from before the last day read whole, and names that day', async () => {
    serve(...longHistory(recordedItem('sentinel1')));
    const { completeBackTo, passes } = await search(PAIPORTA, {
      'sentinel-1': { to: '2026-12-23' },
    });
    expect(completeBackTo).toBe('2020-02-19');
    expect(passes.at(-1)?.takenAt).toBe('2020-02-19T00:00:00Z');
    // 2,498 days of four passes, from 2020-02-19 to 2026-12-22.
    expect(passes).toHaveLength(9_996);
    expect(network.sentTo(PLANETARY).map((request) => searchIn(request).token)).toEqual([
      undefined,
      '2000',
      '4000',
      '6000',
      '8000',
    ]);
  });
});

describe('a long list', () => {
  /** 3,000 radar passes an hour apart, on ten orbits in turn. */
  const manyPasses = (): Item[] =>
    Array.from({ length: 3000 }, (_, index) => {
      const datetime = new Date(Date.parse('2026-12-22T18:00:00Z') - index * 3_600_000);
      const stamp = datetime.toISOString().replace(/[-:]/g, '').slice(0, 15);
      return recordedItem('sentinel1', {
        id: `S1A_IW_GRDH_1SDV_${stamp}_${stamp}_056357_06E766_rtc`,
        properties: { datetime: datetime.toISOString(), 'sat:relative_orbit': (index % 10) + 1 },
      });
    });
  const window = new Map<SceneSource, DateWindow>([['sentinel-1', { to: '2026-12-23' }]]);

  /** Real timers, and the search held in the cache, so that nothing but the list takes time. */
  beforeEach(async () => {
    vi.useRealTimers();
    serve(...manyPasses());
    using budget = startCallBudget(new AbortController().signal);
    await catalog.search(PAIPORTA, window, budget, ctx);
    network.sent.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lets other work run while it is put together', async () => {
    using budget = startCallBudget(new AbortController().signal);
    const order: string[] = [];
    setImmediate(() => order.push('other work'));
    const { passes } = await catalog.search(PAIPORTA, window, budget, ctx);
    order.push('the list');
    expect(passes).toHaveLength(3000);
    expect(order).toEqual(['other work', 'the list']);
    expect(network.sent).toEqual([]);
  });

  it('counts as long when it holds few scenes with outlines of many corners', async () => {
    const outline = wavyRing(seededRandom(3), [-0.41, 39.42], 0.5, 500);
    const drones = Array.from({ length: 40 }, (_, index) =>
      recordedItem('drone', {
        id: index.toString(16).padStart(24, '0'),
        bbox: [-0.91, 38.92, 0.09, 39.92],
        geometry: { type: 'Polygon', coordinates: [outline] },
      }),
    );
    serve(...drones);
    const ever = new Map<SceneSource, DateWindow>([['openaerialmap', { to: '2026-12-23' }]]);
    using budget = startCallBudget(new AbortController().signal);
    await catalog.search(PAIPORTA, ever, budget, ctx);
    const order: string[] = [];
    setImmediate(() => order.push('other work'));
    const { passes } = await catalog.search(PAIPORTA, ever, budget, ctx);
    order.push('the list');
    expect(passes).toHaveLength(40);
    expect(order).toEqual(['other work', 'the list']);
  });

  it('ends with the call, for the reason the call ended', async () => {
    const caller = new AbortController();
    using cancelled = startCallBudget(caller.signal);
    const left = new Error('The client left.');
    setImmediate(() => caller.abort(left));
    expect(await thrownBy(() => catalog.search(PAIPORTA, window, cancelled, ctx))).toBe(left);

    using late = startCallBudget(new AbortController().signal);
    const now = performance.now();
    // The clock passes the limit of the call before its timer fires.
    setImmediate(() => vi.spyOn(performance, 'now').mockReturnValue(now + 60_000));
    const error = await thrownBy(() => catalog.search(PAIPORTA, window, late, ctx));
    expect(error).toBe(late.signal.reason);
    expect(error).toMatchObject({ name: 'TimeoutError' });
  });
});

describe('sources that do not answer', () => {
  it('are named, and the others are listed', async () => {
    serve(...valencia());
    network.on(HOT, status(503));
    const found = await search(PAIPORTA, {
      landsat: AUTUMN,
      vantor: AUTUMN,
      maxar: AUTUMN,
      planet: AUTUMN,
      openaerialmap: AUTUMN,
    });
    expect(found.failed.toSorted()).toEqual(['maxar', 'openaerialmap', 'planet', 'vantor']);
    expect(idsOf(found.passes)).toEqual(['landsat/LC08_198_20241030']);
  });

  it('fail the search when they are all of them', async () => {
    network.on(PLANETARY, status(503));
    network.on(HOT, status(503));
    const error = await failureOf(() => search(PAIPORTA, { landsat: AUTUMN, maxar: AUTUMN }));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).toMatchObject({ reason: 'source_unavailable', status: 503 });
  });

  it('never stand for a request that a catalog refused', async () => {
    serve(...valencia());
    network.on(HOT, status(400));
    const error = await failureOf(() => search(PAIPORTA, { landsat: AUTUMN, maxar: AUTUMN }));
    expect(error.code).toBe(JsonRpcErrorCode.InternalError);
  });

  it('never stand for a call that was cancelled', async () => {
    serve(...valencia());
    const caller = new AbortController();
    caller.abort(new Error('The client left.'));
    const error = await thrownBy(() => search(PAIPORTA, { landsat: AUTUMN }, caller.signal));
    expect(error).toBe(caller.signal.reason);
  });

  it('leave nothing in the cache, so the next search asks again', async () => {
    network.on(PLANETARY, status(503), status(503), status(503), catalogOf(valencia()));
    await failureOf(() => search(PAIPORTA, { landsat: AUTUMN }));
    expect((await search(PAIPORTA, { landsat: AUTUMN })).passes).toHaveLength(1);
  });
});

describe('Sentinel-2 without Planetary Computer', () => {
  const asked: DateWindow[] = [];
  const answer = (records: readonly CatalogRecord[], completeBackTo?: string) => {
    asked.length = 0;
    const fallback: Pick<SentinelFallback, 'search'> = {
      search: async (_area, window) => {
        asked.push(window);
        return { records: [...records], ...(completeBackTo && { completeBackTo }) };
      },
    };
    setServices({ fallback } as unknown as Services);
  };

  beforeEach(() => {
    network.on(PLANETARY, status(503));
    answer(recordsFrom([recordedItem('sentinel2Tile31'), recordedItem('sentinel2Tile30')]));
  });

  it('is listed by Earth Search, asked for one day more', async () => {
    const window = { from: '2024-10-31', to: '2024-10-31' };
    const { failed, passes } = await search(PAIPORTA, { 'sentinel-2': window });
    expect(failed).toEqual([]);
    expect(passes).toMatchObject([
      { sceneId: 'sentinel-2/S2B_20241031T105109_R051', servedBy: 'earth_search' },
    ]);
    expect(asked).toEqual([{ from: '2024-10-31', to: '2024-11-01' }]);
  });

  it('is listed from the day on that Earth Search read whole, and names that day', async () => {
    const tile = (day: string) => {
      const stamp = day.replaceAll('-', '');
      return recordedItem('sentinel2Tile30', {
        id: `S2B_MSIL2A_${stamp}T105109_R051_T30SYJ_${stamp}T133016`,
        properties: { datetime: `${day}T10:51:09Z` },
      });
    };
    answer(recordsFrom(['2024-10-31', '2024-10-21', '2024-10-11'].map(tile)), '2024-10-21');
    const found = await search(PAIPORTA, { 'sentinel-2': AUTUMN });
    expect(idsOf(found.passes)).toEqual([
      'sentinel-2/S2B_20241031T105109_R051',
      'sentinel-2/S2B_20241021T105109_R051',
    ]);
    expect(found.completeBackTo).toBe('2024-10-21');
  });

  it('is asked for once for two shapes in one box, because the search takes the box', async () => {
    const window = { from: '2024-10-31', to: '2024-10-31' };
    const [west, south, east, north] = PAIPORTA.bbox;
    const halves = [
      [west, south],
      [east, north],
    ].map(([longitude = 0, latitude = 0]): ResolvedArea => {
      const triangle: Position[] = [
        [west, north],
        [longitude, latitude],
        [east, south],
        [west, north],
      ];
      return { ...PAIPORTA, geometry: [triangle] };
    });
    for (const half of halves) {
      expect((await search(half, { 'sentinel-2': window })).passes).toHaveLength(1);
    }
    expect(asked).toHaveLength(1);
  });

  it('resolves a scene ID there too', async () => {
    const pass = await byId('sentinel-2/S2B_20241031T105109_R051');
    expect(pass?.servedBy).toBe('earth_search');
    expect(pass?.records).toHaveLength(2);
  });

  it('is listed without signed addresses, because its files are open', async () => {
    const pass = await byId('sentinel-2/S2B_20241031T105109_R051');
    expect(pass && catalog.files(pass)[0]).not.toHaveProperty('openWith');
  });
});

describe('a pass by its ID', () => {
  it.each([
    ['sentinel-2/S2B_20241031T105109_R051', 'sentinel-2'],
    ['landsat/LC08_198_20241030', 'landsat'],
    ['sentinel-1/S1A_20241101_R110', 'sentinel-1'],
    ['maxar/10300101074E6F00', 'maxar'],
  ] as const)('%s equals the one a search finds', async (sceneId, source) => {
    serve(...valencia());
    const found = await search(PAIPORTA, { [source]: AUTUMN });
    expect(await byId(sceneId)).toEqual(found.passes[0]);
  });

  it('is found from the name of any of its tiles', async () => {
    serve(...valencia());
    const pass = await byId('S2B_MSIL2A_20241031T105109_N0511_R051_T31SBD_20241031T133016.SAFE');
    expect(pass?.records.map(({ tile }) => tile)).toEqual(['30SYJ', '31SBD']);
  });

  it('is found for NAIP, and for an upload by its item ID', async () => {
    serve(recordedItem('naipWest'), recordedItem('naipEast'), recordedItem('drone'));
    expect((await byId('naip/2023', SEATTLE))?.records).toHaveLength(2);
    const drone = await byId('oam/67556E969DA8040001DF9950', DAR_ES_SALAAM);
    expect(drone?.title).toBe('Mabibo Mburahati 2024');
    const [request] = network.sentTo(HOT);
    expect(request && searchIn(request).ids).toEqual(['67556e969da8040001df9950']);
  });

  it('of a copy still resolves', async () => {
    serve(recordedItem('maxarCopy'), recordedItem('maxar'));
    const pass = await byId('openaerialmap/6726241a5e025700012e1b92');
    expect(pass?.title).toBe('Maxar 10300101074E6F00 Valencia');
  });

  it('is undefined for another orbit, and for ground the pass misses', async () => {
    serve(...valencia());
    expect(await byId('sentinel-2/S2B_20241031T105109_R094')).toBeUndefined();
    expect(await byId('landsat/LC08_198_20241030', SEATTLE)).toBeUndefined();
  });

  it('is undefined for text that is no ID, without a request', async () => {
    expect(await byId('landsat/2024')).toBeUndefined();
    expect(network.sent).toEqual([]);
  });

  it('fails when the source does not answer', async () => {
    network.on(PLANETARY, status(503));
    const error = await failureOf(() => byId('landsat/LC08_198_20241030'));
    expect(error.data?.reason).toBe('source_unavailable');
  });
});

describe('copies among uploads', () => {
  const EVER = { openaerialmap: { to: '2026-12-23' } };

  it('are left out and counted by the publisher of the original, whatever its date', async () => {
    // The release came long after the window of the upload.
    const original = recordedItem('maxar', { properties: { datetime: '2025-05-05T10:22:24Z' } });
    serve(recordedItem('maxarCopy'), original);
    const window = { from: '2024-10-01', to: '2024-11-30' };
    const found = await search(PAIPORTA, { openaerialmap: window });
    expect(found.passes).toEqual([]);
    expect([...found.copies]).toEqual([['maxar', 1]]);
  });

  it('are listed when no collection holds the original over the area', async () => {
    serve(recordedItem('drone'), recordedItem('planetCopy'), recordedItem('planetSouth'));
    const found = await search(DAR_ES_SALAAM, EVER);
    expect(idsOf(found.passes)).toEqual([
      'openaerialmap/30360d39-850c-46df-8ef0-fe3fcf47ccca',
      'openaerialmap/67556e969da8040001df9950',
    ]);
    expect(found.copies.size).toBe(0);
  });

  it('are not looked for when no upload names an original', async () => {
    serve(recordedItem('drone'), recordedItem('planetSouth'));
    await search(DAR_ES_SALAAM, EVER);
    expect(network.sentTo(HOT).map((request) => searchIn(request).collections)).toEqual([
      ['openaerialmap'],
    ]);
  });
});

it('an upload without a license takes the one of its collection, asked for once a day', async () => {
  serve(recordedItem('drone', { properties: { license: undefined } }));
  const find = async (to: string) =>
    (await search(DAR_ES_SALAAM, { openaerialmap: { to } })).passes[0]?.license;
  expect(await find('2026-12-23')).toBe('CC-BY-4.0');
  expect(await find('2026-12-22')).toBe('CC-BY-4.0');
  expect(network.sentTo(HOT_LICENSE)).toHaveLength(1);
});

describe('the newest pass of every source', () => {
  it('is listed in the order of the sources', async () => {
    const older = recordedItem('landsat', {
      id: 'LC08_L2SP_198033_20241014_02_T1',
      properties: { datetime: '2024-10-14T10:37:20Z' },
    });
    serve(older, ...valencia(), recordedItem('maxarCopy'));
    const found = await latest(PAIPORTA);
    expect([...found].map(([source, { sceneId }]) => [source, sceneId])).toEqual([
      ['sentinel-2', 'sentinel-2/S2B_20241031T105109_R051'],
      ['landsat', 'landsat/LC08_198_20241030'],
      ['sentinel-1', 'sentinel-1/S1A_20241101_R110'],
      ['maxar', 'maxar/10300101074E6F00'],
    ]);
  });

  it('reads 100 records of a source that passes every few days', async () => {
    serve(...valencia());
    await latest(PAIPORTA);
    const limits = network.sentTo(PLANETARY).map((request) => {
      const { collections, limit } = searchIn(request);
      return [collections[0], limit];
    });
    expect(Object.fromEntries(limits)).toEqual({
      'sentinel-2-l2a': 100,
      'landsat-c2-l2': 100,
      'sentinel-1-rtc': 100,
      naip: 2000,
    });
  });

  it('fails when one source does not answer, because the list would pass for complete', async () => {
    serve(...valencia());
    network.on(HOT, status(503));
    const error = await failureOf(() => latest(PAIPORTA));
    expect(error.data?.reason).toBe('source_unavailable');
  });
});

describe('the first pass after a day', () => {
  const landsatOn = (day: string, changes: Partial<Item> = {}) =>
    recordedItem('landsat', {
      id: `LC08_L2SP_198033_${day.replaceAll('-', '')}_02_T1`,
      ...changes,
      properties: { datetime: `${day}T10:37:20Z` },
    });

  it('searches backwards for the last earlier pass that actually touches the area', async () => {
    serve(
      landsatOn('2024-09-12'),
      landsatOn('2024-09-28', {
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [-1, 39],
              [-0.9, 39],
              [-0.9, 39.1],
              [-1, 39],
            ],
          ],
        },
      }),
      landsatOn('2024-10-14'),
    );
    const lastBefore = (day: string) =>
      finish(async () => {
        using budget = startCallBudget(ctx.signal);
        return await catalog.lastBefore('landsat', day, PAIPORTA, budget, ctx);
      });
    const earlier = await lastBefore('2024-10-14');
    expect(earlier?.sceneId).toBe('landsat/LC08_198_20240912');
    expect(await lastBefore('2024-09-12')).toBeUndefined();
  });

  it('is the oldest one, found with one search of 100 records from the oldest on', async () => {
    serve(...['2024-10-30', '2024-10-14', '2024-09-28', '2024-09-12'].map((day) => landsatOn(day)));
    const pass = await firstAfter('landsat', '2024-09-20');
    expect(pass?.sceneId).toBe('landsat/LC08_198_20240928');
    const [request, ...more] = network.sentTo(PLANETARY);
    expect(more).toEqual([]);
    expect(request?.json).toMatchObject({
      collections: ['landsat-c2-l2'],
      limit: 100,
      sortby: [{ field: 'datetime', direction: 'asc' }],
    });
  });

  it('is found among more records than one search reads', async () => {
    const days = Array.from({ length: 150 }, (_, index) =>
      new Date(Date.UTC(2020, 0, 1 + 8 * index)).toISOString().slice(0, 10),
    );
    serve(...days.map((day) => landsatOn(day)));
    expect((await firstAfter('landsat', '2019-01-01'))?.sceneId).toBe('landsat/LC08_198_20200101');
  });

  it('is not one of the day itself, nor one whose outline misses the area', async () => {
    const elsewhere = [
      [
        [-1, 39],
        [-0.9, 39],
        [-0.9, 39.1],
        [-1, 39],
      ],
    ];
    serve(
      landsatOn('2024-09-12'),
      landsatOn('2024-09-28', { geometry: { type: 'Polygon', coordinates: elsewhere } }),
      landsatOn('2024-10-14'),
    );
    expect((await firstAfter('landsat', '2024-09-12'))?.sceneId).toBe('landsat/LC08_198_20241014');
  });

  it('is undefined when none follows', async () => {
    serve(landsatOn('2024-09-12'));
    expect(await firstAfter('landsat', '2024-09-12')).toBeUndefined();
  });

  it('fails when Planetary Computer does not answer, for Sentinel-2 too', async () => {
    // Earth Search lists the newest scenes first, so it cannot name the first one.
    network.on(PLANETARY, status(503));
    const error = await failureOf(() => firstAfter('sentinel-2', '2014-01-01'));
    expect(error.data?.reason).toBe('source_unavailable');
  });

  it('is not asked of Planetary Computer for Sentinel-2 within a minute after it failed there', async () => {
    network.on(PLANETARY, status(503));
    await failureOf(() => firstAfter('sentinel-2', '2014-01-01'));
    const asked = network.sentTo(PLANETARY).length;
    const error = await failureOf(() => firstAfter('sentinel-2', '2014-02-01'));
    expect(error.data?.reason).toBe('source_unavailable');
    expect(network.sentTo(PLANETARY)).toHaveLength(asked);
    // Landsat has no other service, so it is asked for.
    await failureOf(() => firstAfter('landsat', '2014-02-01'));
    expect(network.sentTo(PLANETARY).length).toBeGreaterThan(asked);
  });
});

describe('the files of a pass', () => {
  it('are those of every tile, with the address that signs them', async () => {
    serve(...valencia());
    const pass = await byId('sentinel-2/S2B_20241031T105109_R051');
    const files = pass ? catalog.files(pass) : [];
    expect(files).toHaveLength(2 * 14);
    const url =
      'https://sentinel2l2a01.blob.core.windows.net/sentinel2-l2/31/S/BD/2024/10/31/S2B_MSIL2A_20241031T105109_N0511_R051_T31SBD_20241031T133016.SAFE/GRANULE/L2A_T31SBD_A039974_20241031T105832/IMG_DATA/R10m/T31SBD_20241031T105109_B04_10m.tif';
    expect(files.filter(({ asset }) => asset === 'B04').at(-1)).toEqual({
      asset: 'B04',
      title: 'Band 4 - Red',
      tile: 'S2B_MSIL2A_20241031T105109_R051_T31SBD_20241031T133016',
      takenAt: '2024-10-31T10:51:09Z',
      url,
      openWith: `https://planetarycomputer.microsoft.com/api/sas/v1/sign?href=${encodeURIComponent(url)}`,
      mPerPx: 10,
      widthPx: 10_980,
      heightPx: 10_980,
    });
  });

  it('of a disaster release open directly', async () => {
    serve(...valencia());
    const pass = await byId('maxar/10300101074E6F00');
    const [file] = pass ? catalog.files(pass) : [];
    expect(file).toMatchObject({ asset: 'visual', takenAt: '2024-10-31T10:22:24Z' });
    expect(file).not.toHaveProperty('openWith');
  });
});
