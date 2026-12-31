/**
 * @fileoverview Tests of `imagery_find_disasters` as a client calls it. The publishers' catalogs and the geocoder are recorded answers behind a fake `fetch`; everything between is the server's own code.
 * @module tests/mcp-server/tools/definitions/find-disasters.tool.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findDisastersTool } from '@/mcp-server/tools/definitions/find-disasters.tool.js';
import { disposeServices, initServices } from '@/services/init-services.js';
import { HOT } from '../../../helpers/catalog.js';
import { settle } from '../../../helpers/clock.js';
import {
  documentsOf,
  MAXAR_FILES,
  MAXAR_URL,
  PLANET_FILES,
  recordedCatalogs,
  servePublishers,
  VANTOR_FILES,
  VANTOR_URL,
} from '../../../helpers/disasters.js';
import { FakeNetwork, json, silent, status } from '../../../helpers/fake-network.js';
import { useFreshClock } from '../../../helpers/fresh-clock.js';
import { GEOCODER, match, recordedPlace } from '../../../helpers/geocoder.js';
import { callTool, failingCall, missingFromText } from '../../../helpers/tool-call.js';

type Listed = z.infer<typeof findDisastersTool.output> & { complete: boolean; notice?: string };

const PLANET_NEPAL = 'planet/nepal-flash-flood-2026-08-26';
const VANTOR_NEPAL = 'vantor/Nepal-Flooding-Aug-2026';
const BORDEAUX = 'vantor/Bordeaux-France-Wildfire-July-2026';
const GIRONDE = 'planet/gironde-wildfire-2026';
const MARIANAS = 'vantor/Marianas-Typhoon-Bavi-Jul-2026';
const IBERIA = 'vantor/Spain-Portugal-Flooding-Feb-2026';
const MAXAR_MELISSA = 'maxar/Hurricane-Melissa-Oct-2025';
const PLANET_MELISSA = 'planet/hurricane-melissa-2025';
const VANUATU = 'maxar/Vanuatu-Earthquake-Dec17';
const SPAIN = 'maxar/Floods-Spain-Oct24';
const HELENE = 'maxar/HurricaneHelene-Oct24';
const IAN = 'maxar/Hurricane-Ian-9-26-2022';
const TONGA = 'maxar/tonga-volcano21';
/** All recorded events in the order of a list: the latest image first. */
const EVERY = [
  PLANET_NEPAL,
  VANTOR_NEPAL,
  BORDEAUX,
  GIRONDE,
  MARIANAS,
  IBERIA,
  MAXAR_MELISSA,
  PLANET_MELISSA,
  VANUATU,
  SPAIN,
  HELENE,
  IAN,
  TONGA,
];

const network = new FakeNetwork();

beforeEach(() => {
  useFreshClock('2026-12-23T12:00:00Z');
  network.install();
  network.on(
    'noaa-eri-pds.s3.amazonaws.com/',
    () => new Response('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>'),
  );
  servePublishers(network);
  initServices();
});

afterEach(() => {
  disposeServices();
  vi.useRealTimers();
  network.restore();
});

const find = (args: Record<string, unknown> = {}) => callTool<Listed>(findDisastersTool, args);
const fails = (args: Record<string, unknown>) => failingCall(findDisastersTool, args);

/** IDs of the events a call lists. */
async function idsFor(args: Record<string, unknown>): Promise<string[]> {
  const { result } = await find({ limit: 100, ...args });
  expect(result.total_events).toBe(result.events.length);
  return result.events.map(({ event_id }) => event_id);
}

describe('a call without any filter', () => {
  it('lists the first ten events, latest image first, and says that more follow', async () => {
    const { result, text } = await find();
    expect(result.events.map(({ event_id }) => event_id)).toEqual(EVERY.slice(0, 10));
    expect(result).toMatchObject({ total_events: 13, publishers_missing: [], complete: true });
    expect(result.next_cursor).toBeTypeOf('string');
    expect(result).not.toHaveProperty('area');
    expect(result).not.toHaveProperty('notice');
    expect(text).toContain('Events on this page: 10');
    expect(text).toContain('total_events: 13');
    expect(text).toContain(`next_cursor: ${result.next_cursor}`);
  });

  it('is what blank fields of a form make', async () => {
    const blanks = { query: ' ', place: '', since: '', until: '', publisher: '', cursor: '' };
    expect(await idsFor(blanks)).toEqual(EVERY);
  });
});

describe('an event', () => {
  it('has every published fact in the structured result', async () => {
    const { result } = await find({ query: 'Bordeaux', publisher: 'vantor' });
    expect(result.events).toEqual([
      {
        event_id: BORDEAUX,
        name: 'Bordeaux France Wildfire July 2026',
        publisher: 'vantor',
        event_date: '2026-07-23',
        first_image_date: '2025-06-28',
        last_image_date: '2026-08-02',
        areas: expect.any(Array),
        image_count: 2,
        images_searchable: 'all',
        description:
          "Around July 23rd,a wildfire started outside of Bordeaux, France. The fire spread to become the largest wildfire to date in the country's history. Approximately 250,000 people were evacuated.",
        license: 'CC-BY-NC-4.0',
        non_commercial: true,
        credit: '© 2025-2026 Vantor, Vantor Open Data Program, CC BY-NC 4.0',
        other_releases: [GIRONDE],
        catalog_url: `${VANTOR_URL}/Bordeaux-France-Wildfire-July-2026/collection.json`,
      },
    ]);
  });

  it('has the same facts in the text, for every event of a list', async () => {
    const { result, text } = await find({ limit: 100 });
    expect(result.events).toHaveLength(13);
    expect(missingFromText(result.events, text)).toEqual([]);
  });

  it('without images, date, or description says so in the text', async () => {
    const catalogs = recordedCatalogs();
    const url = `${MAXAR_URL}/tonga-volcano21/collection.json`;
    catalogs.documents[url] = { id: 'tonga-volcano21' };
    servePublishers(network, catalogs);
    const { result, text } = await find({ query: 'tonga' });
    const [tonga] = result.events;
    expect(Object.keys(tonga ?? {}).sort()).toEqual([
      'areas',
      'catalog_url',
      'credit',
      'event_id',
      'images_searchable',
      'license',
      'name',
      'non_commercial',
      'other_releases',
      'publisher',
    ]);
    expect(text).toContain('event_date: not available');
    expect(text).toContain('image_count: not available');
    expect(text).toContain('description: not available');
    expect(text).toContain('areas: none');
    expect(text).toContain('other_releases: none');
  });

  it('keeps Markdown of its publisher as written, and shows it as plain text', async () => {
    const catalogs = recordedCatalogs();
    const tonga = catalogs.documents[`${MAXAR_URL}/tonga-volcano21/collection.json`];
    if (!tonga) throw new Error('Tonga is recorded.');
    tonga.title = 'Tonga [Volcano](https://example.org/)';
    tonga.description = 'First line.\n\n# Heading\n![picture](https://example.org/p.png)';
    servePublishers(network, catalogs);
    const { result, textSent } = await find({ query: 'tonga' });
    expect(result.events[0]).toMatchObject({ name: tonga.title, description: tonga.description });
    // A bracket opens or closes a link only without a backslash in front of it.
    expect(textSent).not.toMatch(/[^\\]\]\(https:\/\/example/);
    expect(textSent).toContain('### Tonga \\[Volcano\\]');
    // Every line of the description stands in the quote.
    expect(textSent).toMatch(/^> First line\./m);
    expect(textSent).toMatch(/^> \\# Heading/m);
    expect(textSent).toMatch(/^> !\\\[picture\\\]/m);
  });

  it('is found by the ID another one names in other_releases', async () => {
    const { result } = await find({ query: 'Melissa', publisher: 'maxar' });
    const [other = ''] = result.events[0]?.other_releases ?? [];
    expect(other).toBe(PLANET_MELISSA);
    expect(await idsFor({ query: other })).toEqual([PLANET_MELISSA]);
  });
});

describe('query', () => {
  it.each([
    ['Spain flood', [IBERIA, SPAIN]],
    ['hurricane', [MAXAR_MELISSA, PLANET_MELISSA, HELENE, IAN]],
    ['wildfire France 2026', [BORDEAUX, GIRONDE]],
    ['October 2024', [SPAIN, HELENE]],
    [VANTOR_NEPAL, [VANTOR_NEPAL]],
  ])('finds the events that hold every word: %s', async (query, ids) => {
    expect(await idsFor({ query })).toEqual(ids);
  });

  it.each(['“Spain” flood', 'Spain’s floods', 'SPAIN – flood', ' spain\u00a0flood '])(
    'finds the same however it is typed or pasted: %s',
    async (query) => {
      expect(await idsFor({ query })).toEqual([IBERIA, SPAIN]);
    },
  );

  it('finds an accent in either form, and without it', async () => {
    for (const query of ['Ar\u00e8s fire', 'Are\u0300s fire', 'Ares fire']) {
      expect(await idsFor({ query }), query).toEqual([GIRONDE]);
    }
  });

  it('of more than 200 characters is refused with the name of the field', async () => {
    const { code, text } = await fails({ query: 'flood '.repeat(40) });
    expect(code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(text).toContain('query');
  });
});

describe('an area', () => {
  it('given as a place finds the events on its ground, and is described in the answer', async () => {
    network.on(GEOCODER, recordedPlace('jamaica'));
    const { result, text } = await find({ place: 'Jamaica' });
    expect(result.events.map(({ event_id }) => event_id)).toEqual([MAXAR_MELISSA, PLANET_MELISSA]);
    expect(result.area).toMatchObject({
      label: 'Jamaica',
      resolved_from: 'place',
      // The outermost positions of the recorded outline.
      bbox: [-78.578237, 16.602857, -75.769628, 18.715702],
      attribution: expect.stringContaining('OpenStreetMap'),
    });
    // 2.8086 degrees of longitude at 17.66° north, 106.1 km each. No cut to 110 km.
    expect(result.area?.width_km).toBeCloseTo(298, 0);
    expect(result.area).not.toHaveProperty('adjusted');
    expect(missingFromText(result.area, text)).toEqual([]);
  });

  it('given as a large place is searched by its outline, not by the box around it', async () => {
    network.on(GEOCODER, recordedPlace('jamaica'));
    // North east of the island and inside its box, but outside the outline of its waters.
    const corner = [-76.05, 18.6, -75.95, 18.7];
    const catalogs = recordedCatalogs();
    const helene = catalogs.documents[`${MAXAR_URL}/HurricaneHelene-Oct24/collection.json`];
    if (!helene) throw new Error('Helene is recorded.');
    helene.extent = { spatial: { bbox: [corner] } };
    servePublishers(network, catalogs);
    expect(await idsFor({ place: 'Jamaica' })).toEqual([MAXAR_MELISSA, PLANET_MELISSA]);
    expect(await idsFor({ bbox: [-78.5782366, 16.5899443, -75.7541143, 18.7256394] })).toEqual([
      MAXAR_MELISSA,
      PLANET_MELISSA,
      HELENE,
    ]);
  });

  it('given as a box can span a continent', async () => {
    expect(await idsFor({ bbox: [-10, 35, 30, 60] })).toEqual([BORDEAUX, GIRONDE, IBERIA, SPAIN]);
  });

  it('given as a box can cross the 180° meridian', async () => {
    expect(await idsFor({ bbox: [160, -25, -170, -10] })).toEqual([VANUATU, TONGA]);
    expect(await idsFor({ bbox: [-170, -25, 160, -10] })).toEqual([]);
  });

  it('given as a point finds the events around it', async () => {
    // Port Vila, and Suva 1,000 km east of it.
    expect(await idsFor({ latitude: -17.74, longitude: 168.31 })).toEqual([VANUATU]);
    expect(await idsFor({ latitude: -18.14, longitude: 178.44 })).toEqual([]);
  });

  it('given as a geometry finds the events inside it', async () => {
    const ring = [
      [-10, 36],
      [3, 44],
      [-10, 44],
      [-10, 36],
    ];
    // North west of a line from Cadiz to Albi, where the southernmost image of Bordeaux reaches in.
    expect(await idsFor({ geometry: { type: 'Polygon', coordinates: [ring] } })).toEqual([
      BORDEAUX,
    ]);
    const south = [ring[0], [3, 36], ring[1], ring[0]];
    expect(await idsFor({ geometry: { type: 'Polygon', coordinates: [south] } })).toEqual([
      IBERIA,
      SPAIN,
    ]);
  });
});

describe('a period', () => {
  it('leaves out events that were over before it', async () => {
    // The images of Gironde end on 29 July, and those of Bordeaux on 2 August.
    expect(await idsFor({ since: '2026-08' })).toEqual([PLANET_NEPAL, VANTOR_NEPAL, BORDEAUX]);
  });

  it('leaves out events that began after it, whatever older images they hold', async () => {
    // Nepal, Melissa, and Helene hold images from 2019 to 2022.
    expect(await idsFor({ until: '2022' })).toEqual([IAN, TONGA]);
  });

  it('holds an event from the month before the one its publisher names', async () => {
    expect(await idsFor({ since: '2024-09-15', until: '2024-09-15' })).toEqual([SPAIN, HELENE]);
    expect(await idsFor({ since: '2024-08-15', until: '2024-08-31' })).toEqual([]);
  });

  it('holds an event on the day of its published date', async () => {
    const on = (day: string) => idsFor({ since: day, until: day, publisher: 'vantor' });
    expect(await on('2026-07-06')).toEqual([MARIANAS]);
    expect(await on('2026-07-05')).toEqual([]);
    expect(await on('2026-07-07')).toEqual([]);
  });

  it('never leaves out an event without any date', async () => {
    const catalogs = recordedCatalogs();
    catalogs.documents[`${MAXAR_URL}/tonga-volcano21/collection.json`] = { id: 'tonga-volcano' };
    servePublishers(network, catalogs);
    expect(await idsFor({ since: '2026-12' })).toEqual(['maxar/tonga-volcano']);
    expect(await idsFor({ until: '1990' })).toEqual(['maxar/tonga-volcano']);
  });
});

describe('a publisher', () => {
  it('lists its events alone, in any case', async () => {
    const planets = [PLANET_NEPAL, GIRONDE, PLANET_MELISSA];
    expect(await idsFor({ publisher: 'planet' })).toEqual(planets);
    expect(await idsFor({ publisher: ' Planet ' })).toEqual(planets);
  });

  it('still learns of the releases of the others', async () => {
    const { result } = await find({ publisher: 'planet' });
    expect(result.events.map(({ other_releases }) => other_releases)).toEqual([
      [VANTOR_NEPAL],
      [BORDEAUX],
      [MAXAR_MELISSA],
    ]);
  });
});

describe('several filters', () => {
  it('all have to hold', async () => {
    network.on(GEOCODER, recordedPlace('jamaica'));
    expect(await idsFor({ place: 'Jamaica', publisher: 'planet' })).toEqual([PLANET_MELISSA]);
    expect(await idsFor({ bbox: [-10, 35, 30, 60], query: 'flood' })).toEqual([IBERIA, SPAIN]);
    expect(
      await idsFor({ bbox: [-10, 35, 30, 60], query: 'flood', since: '2025', publisher: 'vantor' }),
    ).toEqual([IBERIA]);
  });
});

describe('a walk through the pages', () => {
  /** Follows the cursors to the last page, and gives the IDs of every page. */
  async function walk(args: Record<string, unknown>, limits: readonly number[] = []) {
    const pages: string[][] = [];
    let cursor: string | undefined;
    do {
      const limit = limits[pages.length] ?? args.limit;
      const { result } = await find({ ...args, limit, ...(cursor && { cursor }) });
      expect(result.complete).toBe(true);
      pages.push(result.events.map(({ event_id }) => event_id));
      cursor = result.next_cursor;
    } while (cursor && pages.length < 20);
    return pages;
  }

  it('gives every event once and ends without a cursor', async () => {
    const pages = await walk({ limit: 4 });
    expect(pages.map(({ length }) => length)).toEqual([4, 4, 4, 1]);
    expect(pages.flat()).toEqual(EVERY);
  });

  it('gives no cursor when the last page is full', async () => {
    const pages = await walk({ query: 'Spain flood', limit: 1 });
    expect(pages).toEqual([[IBERIA], [SPAIN]]);
  });

  it('goes on when limit changes', async () => {
    const pages = await walk({ limit: 3 }, [3, 5, 1, 100]);
    expect(pages.map(({ length }) => length)).toEqual([3, 5, 1, 4]);
    expect(pages.flat()).toEqual(EVERY);
  });

  it('counts all matches on every page', async () => {
    const first = await find({ limit: 10 });
    const second = await find({ limit: 10, cursor: first.result.next_cursor });
    expect(second.result).toMatchObject({ total_events: 13 });
    expect(second.result).not.toHaveProperty('next_cursor');
  });

  it('gives each event once when a newer one is released between two pages', async () => {
    const all = recordedCatalogs();
    const before = structuredClone(all);
    const catalog = before.documents[`${VANTOR_URL}/catalog.json`];
    if (!catalog?.links) throw new Error('The catalog of Vantor is recorded.');
    catalog.links = catalog.links.filter(({ href }) => !href.includes('Nepal'));
    servePublishers(network, before);
    const first = await find({ limit: 3 });
    expect(first.result.events.map(({ event_id }) => event_id)).toEqual([
      PLANET_NEPAL,
      BORDEAUX,
      GIRONDE,
    ]);

    servePublishers(network, all);
    vi.advanceTimersByTime(24 * 3_600_000);
    // The first call of the next day still reads the old copy and starts the refresh.
    await find({ limit: 1 });
    await settle();
    const second = await find({ limit: 3, cursor: first.result.next_cursor });
    expect(second.result.total_events).toBe(13);
    expect(second.result.events.map(({ event_id }) => event_id)).toEqual([
      MARIANAS,
      IBERIA,
      MAXAR_MELISSA,
    ]);
  });

  it('takes the cursor with the same words in another typing', async () => {
    const { result } = await find({ query: "Spain's flood", limit: 1 });
    const next = await find({ query: ' Spain’s flood', limit: 1, cursor: result.next_cursor });
    expect(next.result.events[0]?.event_id).toBe(SPAIN);
  });

  it.each([
    ['other words', { query: 'hurricane' }],
    ['another period', { since: '2020' }],
    ['the same date as another bound', { query: 'flood', until: '2026' }],
    ['another publisher', { query: 'flood', publisher: 'maxar' }],
    ['an area', { query: 'flood', bbox: [-10, 35, 30, 60] }],
  ])('refuses the cursor with %s', async (_, args) => {
    const { result } = await find({ query: 'flood', since: '2024', limit: 1 });
    const failure = await fails({ ...args, limit: 1, cursor: result.next_cursor });
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'cursor_mismatch' },
    });
    expect(failure.data.recovery).toMatchObject({ hint: expect.stringContaining('leave cursor') });
    expect(failure.text).toContain('leave cursor out to start again');
    expect(failure.text).toContain('cursor_mismatch');
  });

  it('refuses a cursor that cannot be read', async () => {
    const failure = await fails({ cursor: 'page-2' });
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.InvalidParams,
      data: { reason: 'invalid_cursor' },
    });
    expect(failure.text).toContain('invalid_cursor');
  });
});

describe('limit', () => {
  it('above 100 is lowered, and the notice names both values', async () => {
    const { result, text } = await find({ limit: 500 });
    expect(result.events).toHaveLength(13);
    expect(result.complete).toBe(true);
    expect(result.notice).toBe('limit was lowered from 500 to 100, the largest value accepted.');
    expect(text).toContain('> limit was lowered from 500 to 100');
  });

  it('of 100 is taken without a word', async () => {
    expect((await find({ limit: 100 })).result).not.toHaveProperty('notice');
  });

  it.each([0, -1, 2.5])('of %s is refused', async (limit) => {
    expect((await fails({ limit })).code).toBe(JsonRpcErrorCode.InvalidParams);
  });
});

describe('the notice of an empty list', () => {
  it('names the word in the way and the events without it, and a call without the word finds them', async () => {
    const { result, text } = await find({ query: 'Valencia Spain flood' });
    expect(result).toMatchObject({ total_events: 0, events: [], complete: true });
    expect(result.notice).toBe(
      `No released event matches every word. Without "valencia", 2 events match: ${IBERIA}, ${SPAIN}. Use fewer words, or give place or bbox instead of query.`,
    );
    expect(text).toContain(`Without "valencia", 2 events match: ${IBERIA}, ${SPAIN}.`);
    expect(await idsFor({ query: 'Spain flood' })).toEqual([IBERIA, SPAIN]);
  });

  it('names the events when they are three', async () => {
    const { result } = await find({ query: 'Paiporta 2024' });
    expect(result.notice).toContain(
      `Without "paiporta", 3 events match: ${VANUATU}, ${SPAIN}, ${HELENE}. `,
    );
  });

  it('counts the events when they are more than three', async () => {
    const { result } = await find({ query: 'hurricane Tampa' });
    expect(result.notice).toContain('Without "tampa", 4 events match. ');
  });

  it('names several words, and the ways to go on by the fewest words first', async () => {
    const { result } = await find({ query: 'Paiporta Chiva Tonga earthquake' });
    // Only Vanuatu is an earthquake, and only Tonga is Tonga. Equal ways go by the latest image.
    expect(result.notice).toContain(
      `Without "paiporta", "chiva", and "tonga", 1 event matches: ${VANUATU}. Without "paiporta", "chiva", and "earthquake", 1 event matches: ${TONGA}. `,
    );
  });

  it('offers three ways at most', async () => {
    const { result } = await find({ query: 'Tonga Nepal Helene Vanuatu Bavi' });
    expect(result.notice?.match(/Without /g)).toHaveLength(3);
  });

  it('looks for ways among the events that fit the other filters', async () => {
    const { result } = await find({ query: 'Valencia Spain flood', publisher: 'maxar' });
    expect(result.notice).toContain(`Without "valencia", 1 event matches: ${SPAIN}. `);
    expect(result.notice).not.toContain(IBERIA);
  });

  it('only advises fewer words when none of them is known', async () => {
    const { result } = await find({ query: 'Paiporta' });
    expect(result.notice).toBe(
      'No released event matches every word. Use fewer words, or give place or bbox instead of query.',
    );
  });

  it('names the filter that keeps the words out, and a call without it finds them', async () => {
    const { result } = await find({ query: 'Vanuatu', publisher: 'planet' });
    expect(result.notice).toBe(
      '1 event matches the words of query, but it does not fit the publisher given. Leave that out to see it.',
    );
    expect(await idsFor({ query: 'Vanuatu' })).toEqual([VANUATU]);
  });

  it('names every filter given', async () => {
    const { result } = await find({
      query: 'hurricane',
      bbox: [160, -25, -170, -10],
      since: '2015',
      until: '2016',
      publisher: 'maxar',
    });
    expect(result.notice).toBe(
      '4 events match the words of query, but they do not fit the area, since, until, or publisher given. Leave that out to see them.',
    );
  });

  it('without words says what was searched and where to go on', async () => {
    const area = await find({ bbox: [2, 48, 3, 49] });
    expect(area.result.notice).toBe(
      'No event was released for this area and period. imagery_compare_dates covers any land at 10 m.',
    );
    expect(area.text).toContain('imagery_compare_dates covers any land');
    const period = await find({ until: '1999' });
    expect(period.result.notice).toBe(
      'No event was released for this period. imagery_compare_dates covers any land at 10 m.',
    );
  });

  it('for one publisher says so, and a call without it finds the events of the others', async () => {
    const spain = { bbox: [-0.6, 39.2, -0.2, 39.6], until: '2024' };
    const { result } = await find({ ...spain, publisher: 'planet' });
    expect(result.notice).toBe(
      'No event of this publisher was released for this area and period. Leave publisher out to search the others. imagery_compare_dates covers any land at 10 m.',
    );
    expect(await idsFor(spain)).toEqual([SPAIN]);
  });
});

describe('a catalog that cannot be read', () => {
  it('is named, and the events of the others are listed', async () => {
    network.on(MAXAR_FILES, status(503));
    const { result, text } = await find();
    expect(result).toMatchObject({
      complete: false,
      publishers_missing: ['maxar'],
      total_events: 7,
      notice:
        'The maxar catalog could not be read, so its events are not listed; call again in a few minutes.',
    });
    expect(text).toContain('publishers_missing: maxar');
    expect(text).toContain('The maxar catalog could not be read');
    network.on(MAXAR_FILES, documentsOf(recordedCatalogs()));
    expect((await find()).result).toMatchObject({ complete: true, total_events: 13 });
  });

  it('is named together with a second one', async () => {
    network.on(MAXAR_FILES, status(503));
    network.on(HOT, status(503));
    const { result } = await find();
    expect(result.publishers_missing).toEqual(['maxar', 'planet']);
    expect(result.notice).toBe(
      'The maxar and planet catalogs could not be read, so their events are not listed; call again in a few minutes.',
    );
  });

  it('is no matter when another publisher was asked for', async () => {
    network.on(MAXAR_FILES, status(503));
    const { result } = await find({ publisher: 'vantor' });
    expect(result).toMatchObject({ complete: true, publishers_missing: [], total_events: 4 });
    expect(result).not.toHaveProperty('notice');
  });

  it('is the whole answer when only its publisher was asked for', async () => {
    network.on(MAXAR_FILES, status(503));
    const { result } = await find({ query: 'Vanuatu', publisher: 'maxar' });
    expect(result).toMatchObject({ complete: false, publishers_missing: ['maxar'], events: [] });
    expect(result.notice).toBe(
      'The maxar catalog could not be read, so its events are not listed; call again in a few minutes.',
    );
  });

  it('limits a miss to the available records when the missing catalog holds the answer', async () => {
    network.on(MAXAR_FILES, status(503));
    const { result, text } = await find({ query: 'Vanuatu' });
    expect(result).toMatchObject({ complete: false, publishers_missing: ['maxar'], events: [] });
    expect(result.notice).toBe(
      'No event in the available records matches every word. Use fewer words, or give place or bbox instead of query. The maxar catalog could not be read, so its events are not listed; call again in a few minutes.',
    );
    expect(text).toContain(result.notice);
    network.on(MAXAR_FILES, documentsOf(recordedCatalogs()));
    expect(await idsFor({ query: 'Vanuatu' })).toEqual([VANUATU]);
  });

  it('does not rule out a release by date when the NOAA refresh fails', async () => {
    network.on('noaa-eri-pds.s3.amazonaws.com/', status(403));
    const { result, text } = await find({ until: '1999' });
    expect(result).toMatchObject({ complete: false, publishers_missing: ['noaa'], events: [] });
    expect(result.notice).toContain('No matching event in the available records.');
    expect(text).toContain('The NOAA catalog could not be fully refreshed.');
    expect(text).not.toContain('No event was released');
  });
});

describe('a call that fails', () => {
  /** Checks the reason, the code, and the advice on both surfaces. */
  const expectFailure = async (
    args: Record<string, unknown>,
    reason: string,
    code: JsonRpcErrorCode,
    advice: string,
  ) => {
    const failure = await fails(args);
    expect(failure).toMatchObject({ code, data: { reason } });
    expect(failure.data.recovery).toMatchObject({ hint: expect.stringContaining(advice) });
    expect(failure.text).toContain(advice);
    expect(failure.text).toContain(reason);
    return failure;
  };
  const { NotFound, ServiceUnavailable, ValidationError } = JsonRpcErrorCode;

  it.each([
    ['two forms of an area', { place: 'Jamaica', bbox: [-78, 17, -76, 19] }],
    ['half a point', { latitude: 18.1 }],
    ['a size alone', { size_km: 5 }],
    ['a box upside down', { bbox: [-78, 19, -76, 17] }],
  ])('names %s', async (_, args) => {
    await expectFailure(args, 'invalid_area', ValidationError, 'Pass at most one of place');
  });

  it('lists the places a name can mean', async () => {
    network.on(GEOCODER, recordedPlace('springfield'));
    const failure = await expectFailure(
      { place: 'Springfield' },
      'ambiguous_place',
      ValidationError,
      'bbox of the intended candidate',
    );
    expect(failure.text).toContain('Missouri');
    expect(failure.data.candidates).toBeInstanceOf(Array);
  });

  it('says that a place is unknown', async () => {
    network.on(GEOCODER, json([]));
    await expectFailure({ place: 'Atlantis' }, 'place_not_found', NotFound, 'Check the spelling');
  });

  it('says that no place can be looked up', async () => {
    network.on(GEOCODER, status(503));
    const failure = await expectFailure(
      { place: 'Jamaica' },
      'geocoder_unavailable',
      ServiceUnavailable,
      'pass latitude and longitude or a bbox',
    );
    expect(failure.data.retryable).toBe(true);
  });

  it.each([
    ['a word', { since: 'last spring' }, 'since is "last spring"'],
    ['a day after today', { until: '2026-12-24' }, 'until is 2026-12-24, which is after today'],
    ['a range', { since: '2024-10-01/2024-11-01' }, 'a range'],
    ['a period upside down', { since: '2025', until: '2024' }, 'since is 2025-01-01'],
  ])('names the date input with %s', async (_, args, message) => {
    const failure = await expectFailure(
      args,
      'invalid_date',
      ValidationError,
      'Pass dates as YYYY-MM-DD',
    );
    expect(failure.message).toContain(message);
  });

  it('says that no catalog answers, with the wait the publishers ask for', async () => {
    network.on(VANTOR_FILES, status(503));
    network.on(MAXAR_FILES, status(503, { 'Retry-After': '30' }));
    network.on(PLANET_FILES, status(503));
    network.on(HOT, status(503));
    const failure = await expectFailure(
      {},
      'source_unavailable',
      ServiceUnavailable,
      'call imagery_find_scenes with an area and sources set to vantor, maxar, planet, and noaa',
    );
    expect(failure.data).toMatchObject({ retryable: true, retryAfter: 30 });
  });

  it('is over within the time of a call when nothing answers', async () => {
    for (const files of [VANTOR_FILES, MAXAR_FILES, PLANET_FILES, HOT, GEOCODER]) {
      network.on(files, silent());
    }
    const { data, elapsedMs } = await fails({ place: 'Jamaica' });
    expect(['geocoder_unavailable', 'source_unavailable']).toContain(data.reason);
    expect(elapsedMs).toBeLessThan(50_000);
  });

  it('is a cancelled one when the client left', async () => {
    for (const files of [VANTOR_FILES, MAXAR_FILES, PLANET_FILES, HOT]) {
      network.on(files, silent());
    }
    const client = new AbortController();
    setTimeout(() => client.abort(), 1000);
    const { code } = await failingCall(findDisastersTool, {}, client.signal);
    expect(code).toBe(JsonRpcErrorCode.RequestCancelled);
  });
});

describe('limit on a server that rejects values above a cap', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('fails and names the cap', async () => {
    // The settings are parsed once, so the tool is loaded anew with its services.
    vi.stubEnv('IMAGERY_CLAMP_LIMITS', 'false');
    vi.resetModules();
    const { findDisastersTool: strict } = await import(
      '@/mcp-server/tools/definitions/find-disasters.tool.js'
    );
    const services = await import('@/services/init-services.js');
    services.initServices();
    const failure = await failingCall(strict, { limit: 101 });
    services.disposeServices();
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'over_limit', field: 'limit', cap: 100 },
    });
    expect(failure.text).toContain('limit is 101, and the largest value accepted is 100');
    expect(failure.text).toContain('Lower the field named');
  });
});

describe('a small place', () => {
  it('is searched as the box around it, and holds the events of its town', async () => {
    network.on(GEOCODER, json([match('Paiporta, Valencia, Spain', [-0.43, 39.41, -0.4, 39.44])]));
    const { result } = await find({ place: 'Paiporta' });
    expect(result.events.map(({ event_id }) => event_id)).toEqual([SPAIN]);
  });
});

describe('images_searchable', () => {
  it('reports all, some, none, and unknown in both structuredContent and format() and probes only events on the page', async () => {
    const catalogs = recordedCatalogs();
    // Melissa ends 2025-11-04 in HOT (catalog ends 2025-11-09 -> 'some'); Vanuatu has 0 items -> 'none'; Spain matches -> 'all'.
    catalogs.maxarScenes = [
      {
        id: 'melissa-hot',
        collection: 'maxar-opendata',
        bbox: [-77.637434, 17.76726, -77.410872, 17.96887],
        assets: {
          visual: {
            href: `${MAXAR_URL}/Hurricane-Melissa-Oct-2025/ard/19/visual.tif`,
          },
        },
        properties: { datetime: '2025-11-04T15:05:52Z' },
      },
      {
        id: 'spain-hot',
        collection: 'maxar-opendata',
        bbox: [-0.477263, 39.392627, -0.302737, 39.527373],
        assets: {
          visual: {
            href: `${MAXAR_URL}/Floods-Spain-Oct24/ard/30/visual.tif`,
          },
        },
        properties: { datetime: '2024-11-10T11:01:43Z' },
      },
    ];
    servePublishers(network, catalogs);

    // Page of 2 Maxar events -> probes ONLY those 2 Maxar events, not all 6.
    const page1 = await find({ publisher: 'maxar', limit: 2 });
    const postsAfterPage1 = network.sentTo(HOT).filter(({ method }) => method === 'POST');
    expect(postsAfterPage1).toHaveLength(2);
    expect(
      page1.result.events.map(({ event_id, images_searchable }) => [event_id, images_searchable]),
    ).toEqual([
      [MAXAR_MELISSA, 'some'],
      [VANUATU, 'none'],
    ]);
    expect(page1.text).toContain('images_searchable: some');
    expect(page1.text).toContain('images_searchable: none');
    expect(missingFromText(page1.result.events, page1.text)).toEqual([]);

    // Next page probes Spain -> 'all'.
    const page2 = await find({ publisher: 'maxar', limit: 1, cursor: page1.result.next_cursor });
    expect(page2.result.events[0]?.images_searchable).toBe('all');
    expect(page2.text).toContain('images_searchable: all');

    // HOT outage -> Maxar event stays listed with images_searchable: 'unknown'.
    network.on(HOT, status(503));
    const failed = await find({ query: 'Helene', publisher: 'maxar' });
    expect(failed.result.events).toHaveLength(1);
    expect(failed.result.events[0]?.images_searchable).toBe('unknown');
    expect(failed.text).toContain('images_searchable: unknown');
  });
});
