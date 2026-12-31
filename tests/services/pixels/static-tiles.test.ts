/**
 * @fileoverview Tests of the undated layers: which tiles are read, what counts as data, and how several layers come together.
 * @module tests/services/pixels/static-tiles.test
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Grid } from '@/services/geo/grid.js';
import { StaticTiles } from '@/services/pixels/static-tiles.js';
import { startCallBudget } from '@/services/shared/call-budget.js';
import { disposeUpstreams } from '@/services/shared/http.js';
import type { Bbox, StaticLayer } from '@/services/types.js';
import { catalogOf, type Item, PLANETARY, searchIn } from '../../helpers/catalog.js';
import { runToEnd } from '../../helpers/clock.js';
import { delayed, FakeNetwork, json } from '../../helpers/fake-network.js';
import { IMPACT, mapFile, mapsAsked, mapTile } from '../../helpers/land-cover-maps.js';
import { cropIn, PLANETARY_CROPS, renderer } from '../../helpers/renderer.js';

const ctx = createMockContext();
const network = new FakeNetwork();
let tiles: StaticTiles;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
  network.install();
  tiles = new StaticTiles();
});

afterEach(() => {
  disposeUpstreams();
  vi.useRealTimers();
  network.restore();
});

/** Four by one cells of half a degree, across the edge between two tiles of the water record at 0°. */
const GRID: Grid = {
  bbox: [-1, 39, 1, 39.5],
  width: 4,
  height: 1,
  parts: [{ bbox: [-1, 39, 1, 39.5], column: 0, width: 4 }],
  pixelM: 10,
};

const tile = (
  collection: string,
  id: string,
  bbox: Bbox,
  start = '1984-03-01T00:00:00Z',
): Item => ({
  id,
  collection,
  bbox: [...bbox],
  properties: { start_datetime: start, end_datetime: '2020-12-31T11:59:59Z' },
});
const WATER_WEST = tile('jrc-gsw', '10W_40Nv1_3_2020', [-10, 30, 0, 40]);
const WATER_EAST = tile('jrc-gsw', '0E_40Nv1_3_2020', [0, 30, 10, 40]);
const DEM_WEST = tile(
  'cop-dem-glo-30',
  'Copernicus_DSM_COG_10_N39_00_W001_00_DEM',
  [-1, 39, 0, 40],
);
const DEM_EAST = tile('cop-dem-glo-30', 'Copernicus_DSM_COG_10_N39_00_E000_00_DEM', [0, 39, 1, 40]);
/** One map per zone and year. A map covers a year up to the first moment of the next. */
const coverOf = (year: number): Item => mapTile('30S', year);
function serveYears(...years: number[]) {
  network.on(IMPACT, catalogOf(years.map(coverOf), 1));
  for (const year of years)
    network.on(
      `io-10m-annual-lulc.s3.us-west-2.amazonaws.com/30S_${year}.tif`,
      mapFile(GRID.bbox, 30, (x) => (x < 0.75 ? year - 2000 : 0)),
    );
}

async function read(...layers: StaticLayer[]) {
  const { error, value } = await runToEnd(async () => {
    using budget = startCallBudget(new AbortController().signal);
    return await tiles.read(layers, GRID, budget, ctx);
  });
  if (error !== undefined) throw error;
  const { bands, valid } = value as Awaited<ReturnType<StaticTiles['read']>>;
  return { bands: bands.map((band) => [...band]), valid: [...valid] };
}

const cropsSent = () => network.sentTo(PLANETARY_CROPS).map(cropIn);

it('requests the properties object on both water and elevation catalog items', async () => {
  network.on(PLANETARY, (request) => {
    const water = searchIn(request).collections.includes('jrc-gsw');
    const { id, collection, bbox } = water ? WATER_WEST : DEM_WEST;
    const properties = water ? { start_datetime: '1984-03-01T00:00:00Z' } : {};
    // Planetary Computer omits the object entirely unless a property is requested.
    const projected = JSON.stringify(request.json).includes('"properties.start_datetime"');
    const item = { id, collection, bbox, ...(projected && { properties }) };
    return json({ features: [item] })(request);
  });
  network.on(
    PLANETARY_CROPS,
    renderer(({ asset }) => (asset === 'data' ? 125 : 52)),
  );
  expect(await read('water_occurrence', 'elevation')).toEqual({
    bands: [
      [52, 52, 0, 0],
      [125, 125, 0, 0],
    ],
    valid: [1, 1, 0, 0],
  });
  expect(cropsSent()).toHaveLength(2);
});

describe('the surface water record', () => {
  it('counts 0 as a finding inside its tiles, although the service masks it', async () => {
    network.on(PLANETARY, catalogOf([WATER_WEST]));
    network.on(
      PLANETARY_CROPS,
      renderer((_, longitude) => (longitude < -0.5 ? 12 : undefined)),
    );
    expect(await read('water_seasonality')).toEqual({
      bands: [[12, 0, 0, 0]],
      valid: [1, 1, 0, 0],
    });
  });

  it('is merged over the edge between two tiles', async () => {
    network.on(PLANETARY, catalogOf([WATER_WEST, WATER_EAST]));
    network.on(
      PLANETARY_CROPS,
      renderer(({ item }) => (item.startsWith('10W') ? 7 : 9)),
    );
    expect(await read('water_occurrence')).toEqual({ bands: [[7, 7, 9, 9]], valid: [1, 1, 1, 1] });
  });

  it('gives several of its layers from one crop, in the order asked for', async () => {
    network.on(PLANETARY, catalogOf([WATER_WEST]));
    const values = new Map([
      ['transitions', 3],
      ['occurrence', 80],
    ]);
    network.on(
      PLANETARY_CROPS,
      renderer(({ asset }) => values.get(asset)),
    );
    const { bands } = await read('water_occurrence', 'water_transitions');
    expect(bands.map(([first]) => first)).toEqual([80, 3]);
    expect(cropsSent().map(({ assets }) => assets)).toEqual([['occurrence', 'transitions']]);
    expect(cropsSent()[0]?.parameters.has('nodata')).toBe(false);
  });
});

describe('elevation', () => {
  it('goes by the mask, and 0 m is a height', async () => {
    network.on(PLANETARY, catalogOf([DEM_WEST, DEM_EAST]));
    network.on(
      PLANETARY_CROPS,
      renderer((_, longitude) => (longitude < -0.5 ? undefined : longitude < 0 ? 0 : 12.5)),
    );
    expect(await read('elevation')).toEqual({ bands: [[0, 0, 12.5, 12.5]], valid: [0, 1, 1, 1] });
    expect(cropsSent()[0]?.parameters.get('reproject')).toBe('bilinear');
    expect(cropsSent()[0]?.parameters.has('nodata')).toBe(false);
  });
});

describe('land cover', () => {
  it('reads the map that starts in the year, not the one that ends in it', async () => {
    serveYears(2019, 2020, 2021);
    expect((await read({ landCoverYear: 2020 })).bands).toEqual([[20, 20, 20, 0]]);
    expect(mapsAsked(network)).toEqual(['30S-2020']);
    expect(network.sentTo(IMPACT).map((r) => r.url.searchParams.get('token'))).toEqual([
      null,
      '1',
      '2',
    ]);
  });

  it('of a year without a map has no data, and asks for no crop', async () => {
    network.on(IMPACT, catalogOf([coverOf(2019)]));
    expect(await read({ landCoverYear: 2020 })).toEqual({
      bands: [[0, 0, 0, 0]],
      valid: [0, 0, 0, 0],
    });
    expect(cropsSent()).toEqual([]);
  });

  it('of two years takes one search', async () => {
    serveYears(2019, 2020);
    network.on(IMPACT, catalogOf([coverOf(2019), coverOf(2020)]));
    const { bands } = await read({ landCoverYear: 2020 }, { landCoverYear: 2019 });
    expect(bands.map(([first]) => first)).toEqual([20, 19]);
    expect(network.sentTo(IMPACT)).toHaveLength(1);
  });
});

it('layers of several collections are valid where all of them have a value', async () => {
  network.on(PLANETARY, catalogOf([WATER_WEST, WATER_EAST, DEM_WEST]));
  network.on(
    PLANETARY_CROPS,
    renderer(({ asset }) => (asset === 'data' ? 120 : 5)),
  );
  expect(await read('elevation', 'water_seasonality')).toEqual({
    bands: [
      [120, 120, 0, 0],
      [5, 5, 5, 5],
    ],
    valid: [1, 1, 0, 0],
  });
});

it('the list of tiles is kept for a day', async () => {
  network.on(PLANETARY, catalogOf([WATER_WEST]));
  network.on(
    PLANETARY_CROPS,
    renderer(() => 1),
  );
  await read('water_seasonality');
  await vi.advanceTimersByTimeAsync(23 * 3_600_000);
  await read('water_seasonality');
  expect(network.sentTo(PLANETARY)).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(2 * 3_600_000);
  await read('water_seasonality');
  expect(network.sentTo(PLANETARY)).toHaveLength(2);
});

describe('equal reads at the same time', () => {
  /** Starts reads of the record together, each with a budget of its own, in milliseconds. */
  const readTogether = (...waits: number[]) =>
    runToEnd(async () => {
      const reads = waits.map(async (waitMs) => {
        using budget = startCallBudget(new AbortController().signal, waitMs);
        const { bands } = await tiles.read(['water_occurrence'], GRID, budget, ctx);
        return bands.map((band) => [...band]);
      });
      return (await Promise.allSettled(reads)).map((read) =>
        read.status === 'fulfilled' ? read.value : 'gave up',
      );
    });

  it('share one crop, and a later read asks again', async () => {
    network.on(PLANETARY, catalogOf([WATER_WEST, WATER_EAST]));
    network.on(
      PLANETARY_CROPS,
      renderer(() => 80),
    );
    const all = [[80, 80, 80, 80]];
    expect(await readTogether(30_000, 30_000)).toMatchObject({ value: [all, all] });
    expect(cropsSent()).toHaveLength(2);
    expect((await read('water_occurrence')).bands).toEqual(all);
    expect(cropsSent()).toHaveLength(4);
  });

  it('wait each for its own time', async () => {
    network.on(PLANETARY, catalogOf([WATER_WEST, WATER_EAST]));
    network.on(
      PLANETARY_CROPS,
      delayed(
        5000,
        renderer(() => 80),
      ),
    );
    expect(await readTogether(2000, 30_000)).toMatchObject({
      value: ['gave up', [[80, 80, 80, 80]]],
    });
    expect(cropsSent()).toHaveLength(2);
  });
});
