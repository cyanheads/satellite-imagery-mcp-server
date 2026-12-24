/**
 * @fileoverview Tests of searching the Earth Search catalog: what is asked for, how pages follow each other, and which items are left out.
 * @module tests/services/earth-search/earth-search-items.test
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { searchItems } from '@/services/earth-search/earth-search-items.js';
import { startCallBudget } from '@/services/shared/call-budget.js';
import { disposeUpstreams } from '@/services/shared/http.js';
import type { Bbox, DateWindow } from '@/services/types.js';
import { areaOf } from '../../helpers/areas.js';
import type { Item } from '../../helpers/catalog.js';
import { runToEnd } from '../../helpers/clock.js';
import { EARTH_SEARCH, earthItem } from '../../helpers/earth-search.js';
import { FakeNetwork, json, type Reply, status } from '../../helpers/fake-network.js';

const network = new FakeNetwork();
const PAIPORTA: Bbox = [-0.4259, 39.4128, -0.4017, 39.4367];
const WINDOW: DateWindow = { from: '2024-10-26', to: '2024-10-27' };

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
  network.install();
});

afterEach(() => {
  disposeUpstreams();
  vi.useRealTimers();
  network.restore();
});

const search = async (...args: Parameters<typeof answerTo>) => (await answerTo(...args)).items;

async function answerTo(bbox = PAIPORTA, window = WINDOW, ctx = createMockContext()) {
  const area = areaOf(bbox, { widthKm: 2.1, heightKm: 2.7 });
  const { error, value } = await runToEnd(async () => {
    using budget = startCallBudget(new AbortController().signal);
    return await searchItems('sentinel-2-c1-l2a', area, window, budget, ctx);
  });
  if (!value) throw error;
  return value;
}

interface SentSearch {
  collections: string[];
  datetime: string;
  intersects: { coordinates: number[][][][]; type: string };
  limit: number;
  next?: string;
  sortby: unknown;
}
const searchesSent = () => network.sentTo(EARTH_SEARCH).map(({ json: sent }) => sent as SentSearch);

/** A page of numbered items, and a link to the next page. */
const pageOf = (count: number, first: number, next?: string): Reply =>
  json({
    features: Array.from({ length: count }, (_, index) =>
      earthItem('firstCollection', { id: `item-${first + index}` }),
    ),
    links: [{ rel: 'self' }, { rel: 'next', body: { next } }],
  });

describe('a search', () => {
  it('asks for one collection over the area, whole days, and the newest first', async () => {
    network.on(EARTH_SEARCH, pageOf(1, 0));
    expect((await search()).map(({ id }) => id)).toEqual(['item-0']);
    expect(searchesSent()).toMatchObject([
      {
        collections: ['sentinel-2-c1-l2a'],
        datetime: '2024-10-26T00:00:00Z/2024-10-27T23:59:59Z',
        intersects: {
          type: 'MultiPolygon',
          coordinates: [
            [
              [
                [-0.4259, 39.4128],
                [-0.4017, 39.4128],
                [-0.4017, 39.4367],
                [-0.4259, 39.4367],
                [-0.4259, 39.4128],
              ],
            ],
          ],
        },
        limit: 1000,
        sortby: [{ field: 'properties.datetime', direction: 'desc' }],
      },
    ]);
  });

  it('without a first day has no lower limit', async () => {
    network.on(EARTH_SEARCH, pageOf(0, 0));
    await search(PAIPORTA, { to: '2024-10-27' });
    expect(searchesSent()[0]?.datetime).toBe('../2024-10-27T23:59:59Z');
  });

  it('over the 180° meridian asks for the part on either side of it', async () => {
    network.on(EARTH_SEARCH, pageOf(0, 0));
    await search([179.8, -17, -179.9, -16.7]);
    const { coordinates } = searchesSent()[0]!.intersects;
    expect(coordinates.map(([ring]) => [ring?.[0], ring?.[2]])).toEqual([
      [
        [179.8, -17],
        [180, -16.7],
      ],
      [
        [-180, -17],
        [-179.9, -16.7],
      ],
    ]);
  });

  it('the catalog does not answer is a failed source', async () => {
    network.on(EARTH_SEARCH, status(502));
    await expect(search()).rejects.toMatchObject({
      data: { reason: 'source_unavailable', host: 'earth-search.aws.element84.com' },
    });
  });
});

describe('pages', () => {
  it('follow each other past 1,000 items, by the token of the last one', async () => {
    network.on(
      EARTH_SEARCH,
      pageOf(1000, 0, 'after-999'),
      pageOf(1000, 1000, 'after-1999'),
      pageOf(3, 2000, 'after-2002'),
    );
    const items = await search();
    expect(items).toHaveLength(2003);
    expect([items[0]?.id, items[1000]?.id, items[2002]?.id]).toEqual([
      'item-0',
      'item-1000',
      'item-2002',
    ]);
    const sent = searchesSent();
    expect(sent.map(({ next }) => next)).toEqual([undefined, 'after-999', 'after-1999']);
    // Every page asks for the same thing.
    const [first, ...others] = sent.map(({ next: _, ...rest }) => rest);
    expect(others).toEqual([first, first]);
  });

  it('end with a page that is not full, although the catalog links to a next one', async () => {
    network.on(EARTH_SEARCH, pageOf(999, 0, 'after-998'));
    expect(await search()).toHaveLength(999);
    expect(searchesSent()).toHaveLength(1);
  });

  it('end with a full page that names no next one', async () => {
    network.on(EARTH_SEARCH, pageOf(1000, 0));
    expect(await search()).toHaveLength(1000);
    expect(searchesSent()).toHaveLength(1);
  });

  describe('of 10,000 items', () => {
    /** Ten full pages, one item an hour back from 2026-12-23. The last page can be changed. */
    const serveTenPages = (next?: string, change: (items: Item[]) => void = () => undefined) => {
      const template = earthItem('firstCollection');
      const pages = Array.from({ length: 10 }, (_, page): Reply => {
        const features = Array.from({ length: 1000 }, (_, index): Item => {
          const hours = page * 1000 + index;
          const time = Date.parse('2026-12-23T00:00:00Z') - hours * 3_600_000;
          const datetime = new Date(time).toISOString();
          return { ...template, properties: { ...template.properties, datetime } };
        });
        if (page === 9) change(features);
        const link = { rel: 'next', body: { next: page < 9 ? `after-${page}` : next } };
        return json({ features, links: [link] });
      });
      network.on(EARTH_SEARCH, ...(pages as [Reply, ...Reply[]]));
    };

    it('are the most read, and the answer says where it stopped', async () => {
      serveTenPages('after-9');
      const { items, stoppedAt } = await answerTo();
      expect(searchesSent()).toHaveLength(10);
      expect(items).toHaveLength(10_000);
      // 9,999 hours are 416 days and 15 hours.
      expect(stoppedAt).toBe('2025-11-01T09:00:00.000Z');
    });

    it('stop at the oldest one that has a time', async () => {
      const change = (items: Item[]) => {
        items[999]!.properties.datetime = null;
        items[998]!.properties.datetime = 'autumn';
      };
      serveTenPages('after-9', change);
      expect((await answerTo()).stoppedAt).toBe('2025-11-01T11:00:00.000Z');
    });

    it('are all there is when no more follow', async () => {
      serveTenPages();
      const answer = await answerTo();
      expect(answer.items).toHaveLength(10_000);
      expect(answer).not.toHaveProperty('stoppedAt');
    });
  });

  it('fail as a whole when a later one fails, because the rest would pass for all there is', async () => {
    network.on(EARTH_SEARCH, pageOf(1000, 0, 'after-999'), status(503));
    await expect(search()).rejects.toMatchObject({ data: { reason: 'source_unavailable' } });
  });
});

describe('items', () => {
  /** Changes an item in a way the types don't allow. */
  const changed = (change: (item: Item) => void): Item => {
    const item = earthItem('firstCollection', { id: 'changed' });
    change(item);
    return item;
  };

  it.each([
    ['the product name', (item: Item) => delete item.properties['s2:product_uri']],
    ['the red band', (item: Item) => delete item.assets?.red],
    ['the color image', (item: Item) => delete item.assets?.visual],
    [
      'the offset of its values',
      (item: Item) => Object.assign(item.assets!.red!, { 'raster:bands': [{ scale: 0.0001 }] }),
    ],
  ])('without %s are left out, and the rest stays', async (_, change) => {
    const ctx = createMockContext();
    const debug = vi.spyOn(ctx.log, 'debug');
    network.on(
      EARTH_SEARCH,
      json({ features: [changed(change), earthItem('firstCollection')], links: [] }),
    );
    expect((await search(PAIPORTA, WINDOW, ctx)).map(({ id }) => id)).toEqual([
      'S2A_T30SYJ_20241026T105409_L2A',
    ]);
    expect(debug).toHaveBeenCalledWith(expect.any(String), {
      collection: 'sentinel-2-c1-l2a',
      unreadable: 1,
    });
  });

  it('that lack only what is not needed stay, without those fields', async () => {
    const sparse = changed((item) => {
      delete item.bbox;
      item.properties['eo:cloud_cover'] = null;
      delete item.properties['s2:datastrip_id'];
      item.properties['earthsearch:boa_offset_applied'] = 'yes';
    });
    network.on(EARTH_SEARCH, json({ features: [sparse], links: [] }));
    const [item] = await search();
    expect(item?.id).toBe('changed');
    expect(item?.bbox).toBeUndefined();
    expect(item?.properties['eo:cloud_cover']).toBeUndefined();
    expect(item?.properties['earthsearch:boa_offset_applied']).toBeUndefined();
  });
});
