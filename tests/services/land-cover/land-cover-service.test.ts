/**
 * @fileoverview Tests of reading the annual land cover maps over an area, from the catalog search and the crops to the class of every cell. Only `fetch` is faked.
 * @module tests/services/land-cover/land-cover-service.test
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnnualLandCoverService } from '@/services/land-cover/land-cover-service.js';
import { CropPixelService } from '@/services/pixels/pixel-service.js';
import { type Services, setServices } from '@/services/registry.js';
import { startCallBudget } from '@/services/shared/call-budget.js';
import { disposeUpstreams } from '@/services/shared/http.js';
import type { Bbox, ResolvedArea } from '@/services/types.js';
import { areaOf } from '../../helpers/areas.js';
import { catalogOf, type Item } from '../../helpers/catalog.js';
import { drawn } from '../../helpers/cells.js';
import { runToEnd } from '../../helpers/clock.js';
import { FakeNetwork, json, silent, status } from '../../helpers/fake-network.js';
import { IMPACT, MAP_FILES, mapFile, mapsAsked, mapTile } from '../../helpers/land-cover-maps.js';

const ctx = createMockContext();
const network = new FakeNetwork();
const service = new AnnualLandCoverService();

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
  network.install();
  setServices({ pixels: new CropPixelService() } as unknown as Services);
});

afterEach(() => {
  disposeUpstreams();
  vi.useRealTimers();
  network.restore();
});

/** A map of one zone and year. It runs up to the first moment of the next year. */
const mapOf = (zone: string, bbox: Bbox, year = 2020): Item => mapTile(zone, year, bbox);
const SPAIN = mapOf('30S', [-6.0, 31.9, 0.1, 40.1]);

/** The mouth of the Albufera, Spain, in 6 by 4 cells of 10 m. */
const BOX: Bbox = [-0.3006, 39.3496, -0.3, 39.35];
const AREA = areaOf(BOX, { widthKm: 0.06, heightKm: 0.04 });
const maps = (...items: Item[]) => network.on(IMPACT, catalogOf(items));
const ground = (paint: (along: number, down: number) => number) =>
  network.on(MAP_FILES, mapFile(BOX, 30, paint));
const cropsSent = () => mapsAsked(network);

function tryYear(area: ResolvedArea, year: number, signal = new AbortController().signal) {
  return runToEnd(async () => {
    using budget = startCallBudget(signal);
    return await service.year(area, year, budget, ctx);
  });
}

/** The map as rows of text: the last digit of each code, `.` for no data. */
async function mapped(area: ResolvedArea, year = 2020): Promise<string[]> {
  const { error, value } = await tryYear(area, year);
  if (!value) throw error;
  return drawn(value.classes, value.grid.width, '.123456789c+');
}

describe('a map year', () => {
  it('gives the class of every cell in rows from the north, with cloud (10) and ground without data (0) among them', async () => {
    maps(SPAIN);
    const rows = ['112277', '112257', '1155c7', '..5588'];
    const codes = new Map([...'.123456789c'].map((symbol, code) => [symbol, code]));
    ground((x, y) => codes.get(rows[Math.floor(4 * y)]?.[Math.floor(6 * x)] ?? '.') ?? 0);
    expect(await mapped(AREA)).toEqual(rows);
    expect(cropsSent()).toEqual(['30S-2020']);
    expect(network.sentTo(MAP_FILES).every((r) => r.headers.has('Range'))).toBe(true);
  });

  it('is read on cells of 10 m, the size of its own pixels', async () => {
    maps(SPAIN);
    ground(() => 2);
    const { value } = await tryYear(AREA, 2020);
    expect(value?.grid).toMatchObject({ width: 6, height: 4, bbox: BOX });
    expect(value?.grid.pixelM).toBeCloseTo(10, 6);
  });

  it('is read coarser over a large area, on 1024 cells along its longest side', async () => {
    maps(SPAIN);
    // 51.2 km from north to south are 50 m a cell.
    const large = areaOf([-0.31, 39.0, -0.3, 39.46], { widthKm: 0.9, heightKm: 51.2 });
    network.on(
      MAP_FILES,
      mapFile(large.bbox, 30, () => 5),
    );
    const { value } = await tryYear(large, 2020);
    expect(value?.grid).toMatchObject({ width: 18, height: 1024 });
    expect(value?.classes.every((code) => code === 5)).toBe(true);
  });

  it('covers the whole box of an area with a geometry, which its reader cuts out', async () => {
    maps(SPAIN);
    ground(() => 2);
    const [west, south, , north] = BOX;
    const strip: ResolvedArea = {
      ...AREA,
      geometry: [
        [
          [west, south],
          [west + 0.0001, south],
          [west + 0.0001, north],
          [west, north],
          [west, south],
        ],
      ],
    };
    expect(await mapped(strip)).toEqual(['222222', '222222', '222222', '222222']);
  });
});

describe('ground without a map', () => {
  const EMPTY = ['......', '......', '......', '......'];

  it('of the year has no class anywhere, and no crop is asked for', async () => {
    maps(mapOf('30S', [-6, 31.9, 0.1, 40.1], 2019), mapOf('30S', [-6, 31.9, 0.1, 40.1], 2021));
    expect(await mapped(AREA, 2020)).toEqual(EMPTY);
    expect(cropsSent()).toEqual([]);
  });

  it('of any year, far out at sea, has no class anywhere', async () => {
    maps();
    const atlantic = areaOf([-35.0006, 30, -35, 30.0004], { widthKm: 0.06, heightKm: 0.04 });
    expect(await mapped(atlantic)).toEqual(EMPTY);
    expect(cropsSent()).toEqual([]);
  });

  it('is left at 0 beside ground with one, where a map ends in the area', async () => {
    maps(mapOf('30S', [-6, 31.9, -0.3003, 40.1]));
    ground((x) => (x < 0.5 ? 7 : 0));
    expect(await mapped(AREA)).toEqual(['777...', '777...', '777...', '777...']);
  });

  it('is 0 where the file masks a cell', async () => {
    maps(SPAIN);
    ground((x) => (x < 4 / 6 ? 2 : 0));
    expect(await mapped(AREA)).toEqual(['2222..', '2222..', '2222..', '2222..']);
  });
});

it('an area over the edge between two maps is read from both', async () => {
  maps(mapOf('30S', [-6, 31.9, -0.3003, 40.1]), mapOf('31S', [-0.3003, 31.9, 6, 40.1]));
  network.on(
    `${MAP_FILES.slice(0, -1)}30S*`,
    mapFile(BOX, 30, (x) => (x < 0.5 ? 2 : 0)),
  );
  network.on(
    `${MAP_FILES.slice(0, -1)}31S*`,
    mapFile(BOX, 31, () => 5),
  );
  expect(await mapped(AREA)).toEqual(['222555', '222555', '222555', '222555']);
});

it('keeps mapped pixels ahead of cloud and cloud ahead of empty cells across pages', async () => {
  const east = mapOf('31S', BOX);
  network.on(
    IMPACT,
    json({
      features: [east],
      links: [
        { rel: 'next', href: 'https://api.impactobservatory.com/stac-aws/search?token=next%3A31S' },
      ],
    }),
    json({ features: [SPAIN], links: [] }),
  );
  network.on(
    `${MAP_FILES.slice(0, -1)}30S*`,
    mapFile(BOX, 30, (x) => (x < 1 / 3 ? 2 : 10)),
  );
  network.on(
    `${MAP_FILES.slice(0, -1)}31S*`,
    mapFile(BOX, 31, (x) => (x < 2 / 3 ? 5 : 0)),
  );
  expect(await mapped(AREA)).toEqual(['2255cc', '2255cc', '2255cc', '2255cc']);
  expect(network.sentTo(IMPACT).map((r) => r.url.searchParams.get('token'))).toEqual([
    null,
    'next:31S',
  ]);
});

it.each(['', '2020 nonsense', '2020-02-30T00:00:00Z'])(
  'does not turn a malformed catalog date %j into mapped or empty ground',
  async (start_datetime) => {
    network.on(
      IMPACT,
      json({ features: [{ ...SPAIN, properties: { start_datetime } }], links: [] }),
    );
    ground(() => 5);
    const { error } = await tryYear(AREA, 2020);
    expect(error).toMatchObject({ data: { reason: 'source_unavailable' } });
    expect(cropsSent()).toEqual([]);
  },
);

it('accepts a single acquisition time when the catalog gives no interval', async () => {
  network.on(
    IMPACT,
    json({ features: [{ ...SPAIN, properties: { datetime: '2020-01-01T00:00:00Z' } }], links: [] }),
  );
  ground(() => 2);
  expect(await mapped(AREA)).toEqual(['222222', '222222', '222222', '222222']);
});

it.each([
  'https://s3.us-west-2.amazonaws.com/other/30S_2020.tif',
  'https://example.org/30S_2020.tif',
  'http://io-10m-annual-lulc.s3.us-west-2.amazonaws.com/30S_2020.tif',
])('refuses a catalog asset outside the publisher bucket (%s)', async (href) => {
  network.on(
    IMPACT,
    json({ features: [{ ...SPAIN, assets: { supercell: { href } } }], links: [] }),
  );
  const { error } = await tryYear(AREA, 2020);
  expect(error).toMatchObject({ data: { reason: 'source_unavailable' } });
  expect(network.sent).toHaveLength(1);
});

it('an area over the 180° meridian is read from the maps on both sides', async () => {
  const taveuni: Bbox = [179.9997, -16.8004, -179.9997, -16.8];
  const area = areaOf(taveuni, { widthKm: 0.06, heightKm: 0.04 });
  maps(mapOf('60K', [173.9, -24.1, 180, -15.9]), mapOf('01K', [-180, -24.1, -173.9, -15.9]));
  network.on(
    `${MAP_FILES.slice(0, -1)}60K*`,
    mapFile([179.9997, -16.8004, 180, -16.8], 60, (x) => (x < 1 ? 2 : 0)),
  );
  network.on(
    `${MAP_FILES.slice(0, -1)}01K*`,
    mapFile([-180, -16.8004, -179.9997, -16.8], 1, (x) => (x >= 0 ? 11 : 0)),
  );
  expect(await mapped(area)).toEqual(['222+++', '222+++', '222+++', '222+++']);
  expect(cropsSent().sort()).toEqual(['01K-2020', '60K-2020']);
  expect(
    network
      .sentTo(IMPACT)
      .map((r) => r.url.searchParams.get('bbox'))
      .sort(),
  ).toEqual(['-180,-16.8004,-179.9997,-16.8', '179.9997,-16.8004,180,-16.8']);
});

describe('a map that can not be read', () => {
  it('is a source that failed, never ground without data', async () => {
    maps(SPAIN);
    network.on(MAP_FILES, status(503));
    const { error } = await tryYear(AREA, 2020);
    expect(error).toMatchObject({ data: { reason: 'source_unavailable' } });
  });

  it('because the search failed is a source that failed too', async () => {
    network.on(IMPACT, status(503));
    const { error } = await tryYear(AREA, 2020);
    expect(error).toMatchObject({ data: { reason: 'source_unavailable' } });
  });

  it('because the caller cancelled ends with the reason of the caller', async () => {
    maps(SPAIN);
    network.on(MAP_FILES, silent());
    const caller = new AbortController();
    const reason = new Error('The client closed the call.');
    setTimeout(() => caller.abort(reason), 500);
    const { error } = await tryYear(AREA, 2020, caller.signal);
    expect(error).toBe(reason);
  });
});
