/**
 * @fileoverview Tests of reading crops as values and merging them. The crop service is a fake `fetch` that cuts ground described in the test.
 * @module tests/services/pixels/crop-reader.test
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Grid } from '@/services/geo/grid.js';
import {
  type CropReading,
  forEachAtOnce,
  inTileOrder,
  readCrops,
} from '@/services/pixels/crop-reader.js';
import { startCallBudget } from '@/services/shared/call-budget.js';
import { disposeUpstreams } from '@/services/shared/http.js';
import type { CatalogRecord } from '@/services/types.js';
import { recordedItem, recordFrom } from '../../helpers/catalog.js';
import { runToEnd, settle } from '../../helpers/clock.js';
import { delayed, FakeNetwork, silent, status } from '../../helpers/fake-network.js';
import { cropIn, HOT_CROPS, PLANETARY_CROPS, renderer } from '../../helpers/renderer.js';

/** Four by two cells. */
const GRID: Grid = {
  bbox: [0, 0, 4, 2],
  width: 4,
  height: 2,
  parts: [{ bbox: [0, 0, 4, 2], column: 0, width: 4 }],
  pixelM: 10,
};
const RED = { kind: 'read', layers: ['red'], source: 'sentinel-2' } as const;

const ctx = createMockContext();
const network = new FakeNetwork();

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
  network.install();
});

afterEach(() => {
  disposeUpstreams();
  vi.useRealTimers();
  network.restore();
});

/** A Sentinel-2 record under another tile name, over the whole grid unless told otherwise. */
const tile = (name: string, changes: Partial<CatalogRecord> = {}): CatalogRecord => ({
  ...recordFrom(recordedItem('sentinel2Tile30')),
  id: name,
  tile: name,
  offset: 0,
  bbox: GRID.bbox,
  ...changes,
});

async function read(records: CatalogRecord[], reading: CropReading = RED, grid = GRID) {
  const { error, value } = await runToEnd(async () => {
    using budget = startCallBudget(new AbortController().signal);
    return await readCrops(reading, records, grid, budget, ctx);
  });
  if (error !== undefined) throw error;
  const { stack, suppliers } = value as Awaited<ReturnType<typeof readCrops>>;
  return {
    bands: stack.bands.map((band) => [...band]),
    suppliers: suppliers.map(({ id }) => id),
    valid: [...stack.valid],
  };
}

describe('records that overlap', () => {
  it('reads inverted catalog boxes over the whole outline, including the wider edges', async () => {
    network.on(
      HOT_CROPS,
      renderer(() => [31, 32, 33]),
    );
    const record = recordFrom(
      recordedItem('drone', {
        bbox: [1, 2, 3, 0],
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [0, 0],
              [4, 0],
              [4, 2],
              [0, 2],
              [0, 0],
            ],
          ],
        },
      }),
    );
    const result = await read([record], {
      kind: 'check',
      source: 'openaerialmap',
      layers: ['visual'],
    });
    expect(result.valid).toEqual(Array(8).fill(1));
    expect(cropIn(network.sent[0]!).bbox).toEqual([0, 0, 4, 2]);
  });

  it('reads HOT windows per item, keeping masks and tile order even when the first reply is last', async () => {
    const reply = renderer(({ item }, longitude) => {
      if (item === 'A') return longitude < 2 ? [10, 20, 30] : undefined;
      return item === 'B' ? [101, 102, 103] : [201, 202, 203];
    });
    network.on(HOT_CROPS, (request) =>
      cropIn(request).items[0] === 'A' ? delayed(100, reply)(request) : reply(request),
    );
    const result = await read([tile('C'), tile('B'), tile('A')], {
      kind: 'check',
      source: 'maxar',
      layers: ['visual'],
    });
    expect(result.bands[0]).toEqual([10, 10, 101, 101, 10, 10, 101, 101]);
    expect(result.suppliers).toEqual(['A', 'B']);
    expect(network.sent.map(({ url }) => url.pathname)).toEqual(
      ['A', 'B', 'C'].map(
        (id) => `/raster/collections/maxar-opendata/items/${id}/bbox/0,0,4,2/4x2.npy`,
      ),
    );
  });

  /** A holds the west half, and B everything. */
  const ground = renderer(({ item }, longitude) => {
    if (item === 'A') return longitude < 2 ? 100 : undefined;
    return 200;
  });

  it.each([
    ['A', 'B'],
    ['B', 'A'],
  ])('are merged in the order of their tiles, given as %s and %s', async (...names) => {
    network.on(PLANETARY_CROPS, ground);
    expect(await read(names.map((name) => tile(name)))).toEqual({
      bands: [[100, 100, 200, 200, 100, 100, 200, 200]],
      suppliers: ['A', 'B'],
      valid: [1, 1, 1, 1, 1, 1, 1, 1],
    });
  });

  it('are merged alike when the first tile answers last', async () => {
    network.on(PLANETARY_CROPS, (request) =>
      cropIn(request).items[0] === 'A' ? delayed(3000, ground)(request) : ground(request),
    );
    const { bands } = await read([tile('A'), tile('B')]);
    expect(bands[0]?.slice(0, 4)).toEqual([100, 100, 200, 200]);
  });

  it('name only those that supply a pixel', async () => {
    network.on(PLANETARY_CROPS, ground);
    expect((await read([tile('B'), tile('C')])).suppliers).toEqual(['B']);
  });
});

describe('the offset of a record', () => {
  const ground = renderer(({ item }) => (item === 'A' ? 1500 : 900));
  const records = [
    tile('A', { offset: 1000, bbox: [0, 0, 2, 2] }),
    tile('B', { offset: 1000, bbox: [2, 0, 3, 2] }),
    tile('C', { offset: 0, bbox: [3, 0, 4, 2] }),
  ];

  it('is subtracted for each record alone, and a result under 0 is held at 0', async () => {
    network.on(PLANETARY_CROPS, ground);
    const { bands, valid } = await read(records);
    expect(bands[0]?.slice(0, 4)).toEqual([500, 500, 0, 900]);
    expect(valid).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
  });

  it('stays in when values are asked for as stored', async () => {
    network.on(PLANETARY_CROPS, ground);
    const { bands } = await read(records, { ...RED, asStored: true });
    expect(bands[0]?.slice(0, 4)).toEqual([1500, 1500, 900, 900]);
  });
});

it('ground the class layer leaves out is no data, so the next record supplies it', async () => {
  // A has no class for the west half. Its red band has values there.
  network.on(
    PLANETARY_CROPS,
    renderer(({ asset, item }, longitude) => {
      if (asset === 'SCL') return item === 'A' && longitude < 2 ? 1 : 4;
      return item === 'A' ? 100 : 200;
    }),
  );
  const { bands, suppliers } = await read([tile('A'), tile('B')], {
    ...RED,
    layers: ['red', 'class'],
  });
  expect(bands[0]?.slice(0, 4)).toEqual([200, 200, 100, 100]);
  expect(suppliers).toEqual(['A', 'B']);
});

it('a service that finds no image over the ground leaves it without data', async () => {
  network.on(HOT_CROPS, status(204));
  const record = { ...recordFrom(recordedItem('maxar')), bbox: GRID.bbox };
  const reading = { kind: 'read', layers: ['visual'], source: 'maxar' } as const;
  expect(await read([record], reading)).toEqual({
    bands: [Array(8).fill(0), Array(8).fill(0), Array(8).fill(0)],
    suppliers: [],
    valid: Array(8).fill(0),
  });
});

it('a crop has at most 2,048 pixels on a side', async () => {
  const wide: Grid = {
    ...GRID,
    width: 3000,
    height: 2,
    parts: [{ ...GRID.parts[0]!, width: 3000 }],
  };
  // Every pixel holds the thousandth of a degree it starts at, so a block out of place would show.
  network.on(
    PLANETARY_CROPS,
    renderer((_, longitude) => Math.floor(longitude * 1000)),
  );
  const { bands } = await read([tile('A')], RED, wide);
  expect(network.sent.map((request) => cropIn(request).width)).toEqual([1500, 1500]);
  // Column c is centered at (c + 0.5) × 4 / 3000 degrees: 0.6667, 1999.3 and 3999.3 thousandths.
  expect([bands[0]?.[0], bands[0]?.[1499], bands[0]?.[2999]]).toEqual([0, 1999, 3999]);
});

describe('a read of many crops', () => {
  const tiles = () => ['A', 'B', 'C', 'D', 'E', 'F'].map((name) => tile(name));

  it('sends four requests at once', async () => {
    network.on(PLANETARY_CROPS, silent());
    const caller = new AbortController();
    using budget = startCallBudget(caller.signal);
    const reading = readCrops(RED, tiles(), GRID, budget, ctx);
    reading.catch(() => {});
    await settle();
    expect(network.sent).toHaveLength(4);
    caller.abort(new Error('The client left.'));
    await expect(reading).rejects.toBe(caller.signal.reason);
  });

  it('stops the others when one fails', async () => {
    network.on(PLANETARY_CROPS, (request) =>
      cropIn(request).items[0] === 'B' ? status(404)(request) : silent()(request),
    );
    await expect(read(tiles())).rejects.toMatchObject({ data: { reason: 'image_not_found' } });
    expect(network.sent.map(({ signal }) => signal?.aborted)).toEqual([true, true, true, true]);
  });

  it('hands each item out once, with its place', async () => {
    const seen: [string, number][] = [];
    using budget = startCallBudget(new AbortController().signal);
    await forEachAtOnce(['a', 'b', 'c', 'd', 'e', 'f'], budget, async (item, _, index) => {
      seen.push([item, index]);
    });
    expect(seen).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 2],
      ['d', 3],
      ['e', 4],
      ['f', 5],
    ]);
  });
});

it('records of one tile are ordered by their ID', () => {
  const [late, early, other] = [
    tile('30SYJ', { id: 'b' }),
    tile('30SYJ', { id: 'a' }),
    tile('29TNF'),
  ];
  expect(inTileOrder([late, early, other]).map(({ id }) => id)).toEqual(['29TNF', 'a', 'b']);
});
