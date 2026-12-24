/**
 * @fileoverview Tests of the place lookup: what is asked of the geocoder, how its answers are read, and how long they are kept.
 * @module tests/services/place/place-service.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NominatimPlaceService } from '@/services/place/place-service.js';
import { startCallBudget } from '@/services/shared/call-budget.js';
import { disposeUpstreams, failureReason } from '@/services/shared/http.js';
import { runToEnd } from '../../helpers/clock.js';
import { broken, FakeNetwork, json, status } from '../../helpers/fake-network.js';
import { GEOCODER, match, recordedPlace } from '../../helpers/geocoder.js';

const DAY_MS = 24 * 3600 * 1000;
const never = new AbortController().signal;
const ctx = createMockContext();
const network = new FakeNetwork();
let places: NominatimPlaceService;

beforeEach(() => {
  vi.useFakeTimers();
  network.install();
  places = new NominatimPlaceService();
});

afterEach(() => {
  disposeUpstreams();
  vi.useRealTimers();
  network.restore();
});

async function search(place: string, service = places) {
  using budget = startCallBudget(never);
  return await service.search(place, budget, ctx);
}

describe('the request', () => {
  it('asks for five matches in English, with outlines simplified to 0.05 degrees', async () => {
    network.on(GEOCODER, json([]));
    await search('Paiporta, Spain');
    const [request] = network.sent;
    expect(Object.fromEntries(request?.url.searchParams ?? [])).toEqual({
      q: 'Paiporta, Spain',
      format: 'jsonv2',
      limit: '5',
      polygon_geojson: '1',
      polygon_threshold: '0.05',
    });
    expect(request?.headers.get('accept-language')).toBe('en');
    expect(request?.headers.get('user-agent')).toMatch(/^satellite-imagery-mcp-server\/\d/);
  });

  it('keeps a name with reserved characters whole', async () => {
    network.on(GEOCODER, json([]));
    await search('Trinidad & Tobago? #1 = 50%');
    expect(network.sent[0]?.url.searchParams.get('q')).toBe('Trinidad & Tobago? #1 = 50%');
    expect(network.sent[0]?.url.searchParams.get('format')).toBe('jsonv2');
  });

  it('goes to the geocoder that is configured', async () => {
    vi.resetModules();
    vi.stubEnv('IMAGERY_GEOCODER_URL', 'https://geo.example.org/nominatim/');
    try {
      const fresh = await import('@/services/place/place-service.js');
      network.on('geo.example.org/nominatim/search', json([match('Here', [1, 1, 2, 2])]));
      await expect(search('here', new fresh.NominatimPlaceService())).resolves.toHaveLength(1);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});

describe('the answer', () => {
  it('reads label, kind, box, and point, and joins matches of one box', async () => {
    network.on(GEOCODER, recordedPlace('paris'));
    // Three of the four matches are the city, its suburb, and its district, with one box.
    await expect(search('Paris')).resolves.toEqual([
      {
        label: 'Paris, Ile-de-France, Metropolitan France, France',
        type: 'city',
        importance: 0.897098092136026,
        bbox: [2.224122, 48.8155755, 2.4697602, 48.902156],
        center: [2.3483915, 48.8534951],
      },
      {
        label: 'Paris, Lamar County, Texas, United States',
        type: 'town',
        importance: 0.5298648354283636,
        bbox: [-95.6279045, 33.6206314, -95.4354005, 33.7383126],
        center: [-95.555513, 33.6617962],
      },
    ]);
  });

  it.each([
    ['\u200fירושלים\u200e, \u{e0041}Israel\n', 'town\u202e', 'ירושלים, Israel', 'town'],
    ['می\u200cخوش', 'village', 'می\u200cخوش', 'village'],
  ])(
    'gives name and kind on one line, without what cannot be seen: %j',
    async (display_name, addresstype, label, type) => {
      network.on(GEOCODER, json([match(display_name, [35, 31, 35.2, 31.2], { addresstype })]));
      await expect(search(label)).resolves.toMatchObject([{ label, type }]);
    },
  );

  it('leaves out a match whose name cannot be seen', async () => {
    network.on(
      GEOCODER,
      json([match('\u200b', [1, 1, 2, 2]), match('Delta', [3, 3, 4, 4], { importance: 0.4 })]),
    );
    const found = await search('x');
    expect(found.map(({ label }) => label)).toEqual(['Delta']);
  });

  it('puts the most important match first and lets it stand for its box', async () => {
    const box = [10, 50, 10.2, 50.2] as const;
    network.on(
      GEOCODER,
      json([
        match('district', box, { importance: 0.2 }),
        match('elsewhere', [20, 40, 20.2, 40.2], { importance: 0.3 }),
        match('city', box, { importance: 0.4 }),
      ]),
    );
    const found = await search('x');
    expect(found.map(({ label }) => label)).toEqual(['city', 'elsewhere']);
  });

  it('keeps the outline of a place over 110 km on a side', async () => {
    network.on(GEOCODER, recordedPlace('jamaica'));
    const [jamaica] = await search('Jamaica');
    expect(jamaica?.outline).toMatchObject({ type: 'Polygon' });
    expect(jamaica?.outline?.coordinates).toHaveLength(1);
  });

  it('keeps no outline of a place that fits into one picture', async () => {
    const square = { type: 'Polygon', coordinates: [[]] };
    // 1.0 and 0.98 degrees of latitude at 45 degrees are 111.1 km and 108.9 km.
    network.on(
      GEOCODER,
      json([
        match('large', [10, 44, 10.1, 45], { geojson: square }),
        match('small', [20, 44, 20.1, 44.98], { geojson: square }),
      ]),
    );
    const found = await search('x');
    expect(found.map((place) => 'outline' in place)).toEqual([true, false]);
  });

  it.each([
    ['a point', { type: 'Point', coordinates: [12, 45] }],
    ['a line', { type: 'LineString', coordinates: [[12, 45]] }],
    ['null', null],
    ['nothing', undefined],
  ])('counts %s in place of an outline as none', async (_, geojson) => {
    network.on(GEOCODER, json([match('large', [10, 44, 14, 46], { geojson })]));
    const [place] = await search('x');
    expect(place).toMatchObject({ label: 'large', bbox: [10, 44, 14, 46] });
    expect(place).not.toHaveProperty('outline');
  });

  it('falls back to the map tag when the geocoder names no kind of place', async () => {
    const { addresstype: _, ...older } = match('old server', [1, 1, 2, 2], { type: 'village' });
    network.on(GEOCODER, json([older]));
    await expect(search('x')).resolves.toMatchObject([{ type: 'village' }]);
  });

  it('reads coordinates that come as numbers', async () => {
    const numbers = { lat: 1.5, lon: -2.5, boundingbox: [1, 2, -3, -2] };
    network.on(GEOCODER, json([{ ...match('x', [0, 0, 1, 1]), ...numbers }]));
    await expect(search('x')).resolves.toMatchObject([
      { center: [-2.5, 1.5], bbox: [-3, 1, -2, 2] },
    ]);
  });

  it('takes an empty coordinate as a broken answer, never as 0', async () => {
    network.on(GEOCODER, json([match('x', [0, 0, 1, 1], { lat: '' })]));
    const { error } = await runToEnd(() => search('x'));
    expect(failureReason(error)).toBe('geocoder_unavailable');
    expect(network.sent).toHaveLength(1);
  });
});

describe('what is kept', () => {
  it('asks once for a name, however it is typed', async () => {
    network.on(GEOCODER, recordedPlace('zurich'));
    const plain = await search('Z\u00fcrich');
    for (const typed of ['Zu\u0308rich', 'Z\u00dcRICH', '  z\u00fcrich ', '\u00a0Z\u00fcrich']) {
      expect(await search(typed)).toEqual(plain);
    }
    expect(network.sent).toHaveLength(1);
  });

  it('shares one request between lookups of one name at the same time', async () => {
    network.on(GEOCODER, json([match("Coeur d'Alene", [1, 1, 2, 2])]));
    const typed = ["Coeur d'Alene", 'Coeur d\u2019Alene', 'coeur  d\u2018alene'];
    const found = await Promise.all(typed.map((name) => search(name)));
    expect(new Set(found.map((places) => places[0]?.label))).toEqual(new Set(["Coeur d'Alene"]));
    expect(network.sent).toHaveLength(1);
    expect(network.sent[0]?.url.searchParams.get('q')).toBe("Coeur d'Alene");
  });

  it('keeps matches for 30 days', async () => {
    network.on(GEOCODER, json([match('x', [1, 1, 2, 2])]));
    await search('x');
    vi.setSystemTime(Date.now() + 30 * DAY_MS - 1);
    await search('x');
    expect(network.sent).toHaveLength(1);
    vi.setSystemTime(Date.now() + 1);
    await search('x');
    expect(network.sent).toHaveLength(2);
  });

  it('keeps the answer that there is no such place for an hour', async () => {
    network.on(GEOCODER, json([]), json([match('newly mapped', [1, 1, 2, 2])]));
    await expect(search('x')).resolves.toEqual([]);
    vi.setSystemTime(Date.now() + 3_600_000 - 1);
    await expect(search('x')).resolves.toEqual([]);
    expect(network.sent).toHaveLength(1);
    vi.setSystemTime(Date.now() + 1);
    await expect(search('x')).resolves.toHaveLength(1);
  });

  it('asks again for a name whose outlines are more than the cache holds', async () => {
    // With each 30 positions counted as a match, one more than the 20,000 kept.
    const ring = Array.from({ length: 600_000 }, () => [10, 44]);
    const geojson = { type: 'Polygon', coordinates: [ring] };
    network.on(GEOCODER, json([match('large', [10, 44, 14, 46], { geojson })]));
    for (const _ of [1, 2]) {
      expect((await runToEnd(() => search('x'))).value).toHaveLength(1);
    }
    expect(network.sent).toHaveLength(2);
  });

  it('keeps no failure', async () => {
    network.on(GEOCODER, status(403), json([match('x', [1, 1, 2, 2])]));
    const first = await runToEnd(() => search('x'));
    expect(failureReason(first.error)).toBe('geocoder_unavailable');
    const second = await runToEnd(() => search('x'));
    expect(second.value).toHaveLength(1);
  });
});

describe('failures', () => {
  it('says that the geocoder is down after three attempts', async () => {
    network.on(GEOCODER, broken());
    const { error } = await runToEnd(() => search('x'));
    expect(network.sent).toHaveLength(3);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'geocoder_unavailable' },
    });
  });
});
