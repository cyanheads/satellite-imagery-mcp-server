/**
 * @fileoverview Tests of searches of the two image catalogs: the requests, the pages, and items with odd fields.
 * @module tests/services/shared/stac-client.test
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startCallBudget } from '@/services/shared/call-budget.js';
import { disposeUpstreams } from '@/services/shared/http.js';
import { collectionLicense, type StacSearch, searchStac } from '@/services/shared/stac-client.js';
import { catalogOf, HOT, HOT_LICENSE, PLANETARY, recordedItem } from '../../helpers/catalog.js';
import { runToEnd } from '../../helpers/clock.js';
import { FakeNetwork, json, status } from '../../helpers/fake-network.js';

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

async function search(changes: Partial<StacSearch> = {}) {
  const { error, value } = await runToEnd(async () => {
    using budget = startCallBudget(new AbortController().signal);
    return await searchStac(
      {
        catalog: 'planetary_computer',
        collections: ['landsat-c2-l2'],
        box: [-0.4259, 39.4128, -0.4017, 39.4367],
        fields: ['properties.datetime'],
        maxItems: 10_000,
        ...changes,
      },
      budget,
      ctx,
    );
  });
  if (error !== undefined) throw error;
  return value as Awaited<ReturnType<typeof searchStac>>;
}

/** The recorded Landsat scene, once for each of the last days. */
const scenes = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    recordedItem('landsat', {
      id: `scene-${index}`,
      properties: { datetime: new Date(Date.UTC(2026, 11, 20 - index)).toISOString() },
    }),
  );

/** The recorded Landsat scene alone in an answer, with changes. */
const answerWith = (...features: unknown[]) => network.on(PLANETARY, json({ features }));

describe('a request to HOT', () => {
  const hot = {
    catalog: 'hot_openaerialmap',
    collections: ['maxar-opendata', 'vantor-opendata'],
  } as const;

  it('carries everything in its address', async () => {
    network.on(HOT, json({ features: [] }));
    await search({
      ...hot,
      ids: ['a', 'b'],
      interval: '../2026-12-24T00:05:00.000Z',
      maxItems: 100,
    });
    const [request] = network.sent;
    expect(request?.method).toBe('GET');
    expect(Object.fromEntries(request?.url.searchParams ?? [])).toEqual({
      collections: 'maxar-opendata,vantor-opendata',
      intersects:
        '{"type":"Polygon","coordinates":[[[-0.4259,39.4128],[-0.4017,39.4128],[-0.4017,39.4367],[-0.4259,39.4367],[-0.4259,39.4128]]]}',
      datetime: '../2026-12-24T00:05:00.000Z',
      ids: 'a,b',
      sortby: '-datetime',
      fields: 'id,collection,bbox,geometry,properties.datetime,-links',
      limit: '100',
    });
  });

  it('asks for at most 1,000 items at once', async () => {
    network.on(HOT, json({ features: [] }));
    await search(hot);
    expect(network.sent[0]?.url.searchParams.get('limit')).toBe('1000');
  });

  it('takes the token of the next page from the address of the link, and never follows it', async () => {
    const items = scenes(3).map((item) => ({ ...item, collection: 'maxar-opendata' }));
    network.on(HOT, catalogOf(items, 2));
    expect((await search(hot)).items.map(({ id }) => id)).toEqual([
      'scene-0',
      'scene-1',
      'scene-2',
    ]);
    expect(network.sent.map(({ url }) => url.searchParams.get('token'))).toEqual([null, '2']);
  });
});

it('a box past 180° is sent as it is, with six decimals', async () => {
  answerWith();
  await search({ box: [179.12345678, -17, 180.5, -16] });
  expect(network.sent[0]?.json).toMatchObject({
    intersects: {
      coordinates: [
        [
          [179.123457, -17],
          [180.5, -17],
          [180.5, -16],
          [179.123457, -16],
          [179.123457, -17],
        ],
      ],
    },
  });
});

it('a search without times sends none, because a catalog could take an empty one for a filter', async () => {
  answerWith();
  await search();
  expect(network.sent[0]?.json).not.toHaveProperty('datetime');
  expect(network.sent[0]?.json).not.toHaveProperty('token');
});

describe('pages', () => {
  it('are read to the last one', async () => {
    network.on(PLANETARY, catalogOf(scenes(5), 2));
    const answer = await search();
    expect(answer.items).toHaveLength(5);
    expect(answer).not.toHaveProperty('stoppedAt');
    expect(network.sent).toHaveLength(3);
  });

  it('stop at the most items asked for, and tell the time of the oldest one read', async () => {
    network.on(PLANETARY, catalogOf(scenes(5), 2));
    const answer = await search({ maxItems: 3 });
    expect(answer.items.map(({ id }) => id)).toEqual(['scene-0', 'scene-1', 'scene-2']);
    expect(answer.stoppedAt).toBe('2026-12-18T00:00:00.000Z');
    expect(network.sent.map((request) => (request.json as { limit: number }).limit)).toEqual([
      3, 1,
    ]);
  });

  it('run from the oldest item on when asked to, and then name no time they stopped at', async () => {
    network.on(PLANETARY, catalogOf(scenes(5), 2));
    const answer = await search({ maxItems: 3, oldestFirst: true });
    expect(answer.items.map(({ id }) => id)).toEqual(['scene-4', 'scene-3', 'scene-2']);
    // The time would be that of the newest item read, and says nothing about the ones before it.
    expect(answer).not.toHaveProperty('stoppedAt');
    expect(network.sent[0]?.json).toMatchObject({
      sortby: [{ field: 'datetime', direction: 'asc' }],
    });
  });

  it('that end with the most items asked for are complete', async () => {
    network.on(PLANETARY, catalogOf(scenes(3)));
    expect(await search({ maxItems: 3 })).not.toHaveProperty('stoppedAt');
  });

  it('end at an empty one, whatever link it carries', async () => {
    const links = [{ rel: 'next', body: { token: 'more' } }];
    network.on(PLANETARY, json({ features: [], links }));
    expect(await search()).toEqual({ items: [] });
    expect(network.sent).toHaveLength(1);
  });

  it('name the start of an item that has no single time', async () => {
    const mosaic = recordedItem('drone', { collection: 'landsat-c2-l2' });
    network.on(
      PLANETARY,
      json({ features: [mosaic], links: [{ rel: 'next', body: { token: 'x' } }] }),
    );
    expect((await search({ maxItems: 1 })).stoppedAt).toBe('2024-10-01T13:00:00Z');
  });

  it('fail together when one of them fails', async () => {
    network.on(PLANETARY, catalogOf(scenes(5), 2), status(503));
    await expect(search()).rejects.toMatchObject({ data: { reason: 'source_unavailable' } });
  });
});

describe('an odd item', () => {
  it('without an ID or a collection is left out, and the others stay', async () => {
    const whole = recordedItem('landsat');
    answerWith({ ...whole, id: undefined }, { ...whole, collection: 7 }, 'text', null, whole);
    expect((await search()).items.map(({ id }) => id)).toEqual([whole.id]);
  });

  it('keeps its good fields when others have another type', async () => {
    const item = recordedItem('landsat', {
      bbox: [1, 2, 3],
      geometry: null,
      properties: { 'eo:cloud_cover': 'n/a', gsd: null, 'proj:shape': [1] },
      assets: {
        qa_pixel: { href: 'https://example.org/a.TIF', 'file:size': 'big' },
        red: 'gone' as never,
      },
    });
    answerWith(item);
    const [read] = (await search()).items;
    expect(read).toMatchObject({
      bbox: undefined,
      geometry: undefined,
      assets: { qa_pixel: { href: 'https://example.org/a.TIF', 'file:size': undefined } },
      properties: {
        created: '2024-11-19T09:38:21.124277Z',
        'eo:cloud_cover': undefined,
        gsd: undefined,
        'proj:shape': undefined,
      },
    });
    expect(read?.assets?.red).toBeUndefined();
  });
});

it('an answer without a list of items is no answer', async () => {
  network.on(PLANETARY, json({ message: 'ok' }));
  await expect(search()).rejects.toMatchObject({ data: { fields: ['features'] } });
});

describe('the license of a collection', () => {
  const license = async () => {
    const { error, value } = await runToEnd(async () => {
      using budget = startCallBudget(new AbortController().signal);
      return await collectionLicense('openaerialmap', budget, ctx);
    });
    if (error !== undefined) throw error;
    return value;
  };

  it('is the one it declares, and undefined when it declares none', async () => {
    network.on(HOT_LICENSE, json({ license: 'CC-BY-4.0' }), json({ id: 'openaerialmap' }));
    expect(await license()).toBe('CC-BY-4.0');
    expect(await license()).toBeUndefined();
  });
});
