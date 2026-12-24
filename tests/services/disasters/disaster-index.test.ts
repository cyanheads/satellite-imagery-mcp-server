/**
 * @fileoverview Tests of the index of disaster releases. The publishers' catalogs are recorded documents behind a fake `fetch`.
 * @module tests/services/disasters/disaster-index.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, type MockContextLogger } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  eventsTouching,
  otherReleases,
  PublisherDisasterIndex,
} from '@/services/disasters/disaster-index.js';
import { startCallBudget } from '@/services/shared/call-budget.js';
import { disposeUpstreams } from '@/services/shared/http.js';
import type { Bbox, DisasterEvent, MultiPolygonRings } from '@/services/types.js';
import { HOT } from '../../helpers/catalog.js';
import { runToEnd, settle } from '../../helpers/clock.js';
import {
  type CatalogDocument,
  type Catalogs,
  documentsOf,
  eventOf,
  MAXAR_FILES,
  MAXAR_URL,
  PLANET_FILES,
  PLANET_URL,
  recordedCatalogs,
  scenesOf,
  servePublishers,
  VANTOR_FILES,
  VANTOR_URL,
} from '../../helpers/disasters.js';
import { failureOf, thrownBy } from '../../helpers/failure.js';
import { body, delayed, FakeNetwork, json, silent, status } from '../../helpers/fake-network.js';
import { useFreshClock } from '../../helpers/fresh-clock.js';

const HOUR_MS = 3_600_000;
const MELISSA = `${MAXAR_URL}/Hurricane-Melissa-Oct-2025/collection.json`;

const network = new FakeNetwork();
let index: PublisherDisasterIndex;

beforeEach(() => {
  useFreshClock('2026-12-23T12:00:00Z');
  network.install();
  index = new PublisherDisasterIndex();
});

afterEach(() => {
  disposeUpstreams();
  vi.useRealTimers();
  network.restore();
});

/** Reads the events to the end on fake timers, and throws what the index throws. */
async function read(signal = new AbortController().signal, ctx = createMockContext()) {
  const { elapsedMs, error, value } = await runToEnd(async () => {
    using budget = startCallBudget(signal);
    return await index.events(budget, ctx);
  });
  if (error !== undefined) throw error;
  if (!value) throw new Error('The index gave nothing.');
  return { ...value, elapsedMs };
}

const idsOf = (events: readonly DisasterEvent[]) => events.map(({ eventId }) => eventId);

/** The recorded catalogs with one document changed. */
function withDocument(url: string, change: (document: CatalogDocument) => void): Catalogs {
  const catalogs = recordedCatalogs();
  const document = catalogs.documents[url];
  if (!document) throw new Error(`No document is recorded for ${url}.`);
  change(document);
  return catalogs;
}

/** Areas the index makes of the boxes of one event. */
async function areasOf(...boxes: Bbox[]): Promise<Bbox[] | undefined> {
  const [first = [0, 0, 0, 0]] = boxes;
  servePublishers(
    network,
    withDocument(MELISSA, (document) => {
      document.extent = { spatial: { bbox: [first, ...boxes].map((box) => [...box]) } };
    }),
  );
  const { events } = await read();
  return events.find(({ eventId }) => eventId.startsWith('maxar/Hurricane-Melissa'))?.areas;
}

describe('the events', () => {
  it('of all publishers come as one list, latest image first', async () => {
    servePublishers(network);
    const { events, missing } = await read();
    expect(idsOf(events)).toEqual([
      'planet/nepal-flash-flood-2026-08-26',
      'vantor/Nepal-Flooding-Aug-2026',
      'vantor/Bordeaux-France-Wildfire-July-2026',
      'planet/gironde-wildfire-2026',
      'vantor/Marianas-Typhoon-Bavi-Jul-2026',
      'vantor/Spain-Portugal-Flooding-Feb-2026',
      'maxar/Hurricane-Melissa-Oct-2025',
      'planet/hurricane-melissa-2025',
      'maxar/Vanuatu-Earthquake-Dec17',
      'maxar/Floods-Spain-Oct24',
      'maxar/HurricaneHelene-Oct24',
      'maxar/Hurricane-Ian-9-26-2022',
      'maxar/tonga-volcano21',
    ]);
    expect(missing).toEqual([]);
  });

  it('of Vantor carry what their document says', async () => {
    servePublishers(network);
    const { events } = await read();
    expect(events.find(({ eventId }) => eventId.startsWith('vantor/Spain'))).toEqual({
      eventId: 'vantor/Spain-Portugal-Flooding-Feb-2026',
      name: 'Spain Portugal Flooding Feb 2026',
      publisher: 'vantor',
      description: 'Heavy rains in early 2026 caused severe flooding across Spain and Portugal.',
      areas: [[-5.356694, 36.649438, -4.957436, 36.855029]],
      firstImageDate: '2026-02-15',
      lastImageDate: '2026-02-15',
      imageCount: 1,
      license: 'CC-BY-NC-4.0',
      nonCommercial: true,
      credit: '© 2026 Vantor, Vantor Open Data Program, CC BY-NC 4.0',
      catalogUrl: `${VANTOR_URL}/Spain-Portugal-Flooding-Feb-2026/collection.json`,
    });
  });

  it('of Maxar name both years of their images in the credit', async () => {
    servePublishers(network);
    const { events } = await read();
    expect(events.find(({ eventId }) => eventId.startsWith('maxar/Hurricane-Mel'))).toMatchObject({
      name: 'Hurricane Melissa October 2025',
      firstImageDate: '2022-10-13',
      lastImageDate: '2025-11-09',
      imageCount: 2,
      credit: '© 2022-2025 Maxar, Maxar Open Data Program, CC BY-NC 4.0',
      catalogUrl: MELISSA,
    });
  });

  it('of Planet take their boxes, dates, and count from the scenes, and one strip counts once', async () => {
    servePublishers(network);
    const { events } = await read();
    const gironde = events.find(({ eventId }) => eventId === 'planet/gironde-wildfire-2026');
    expect(gironde).toMatchObject({
      name: 'Gironde/Landes Wildfire, France (2026)',
      // The three boxes overlap, so the box around all of them stands for them.
      areas: [[-1.213055, 44.514613, -0.626906, 44.811667]],
      firstImageDate: '2026-07-08',
      lastImageDate: '2026-07-29',
      imageCount: 2,
      license: 'CC-BY-NC-4.0',
      credit: '© 2026 Planet Labs PBC, CC BY-NC 4.0',
      catalogUrl: `${PLANET_URL}/gironde-wildfire-2026/catalog.json`,
    });
    expect(gironde).not.toHaveProperty('eventDate');
  });

  it('of Planet date a mosaic by its first and last day', async () => {
    const catalogs = recordedCatalogs();
    const [scene] = catalogs.scenes.splice(0);
    if (!scene) throw new Error('Scenes are recorded.');
    catalogs.scenes = [
      {
        ...scene,
        properties: {
          start_datetime: '2026-01-01T00:00:00Z',
          end_datetime: '2026-03-31T23:59:59Z',
        },
      },
    ];
    servePublishers(network, catalogs);
    const { events } = await read();
    expect(events.find(({ eventId }) => eventId.startsWith('planet/nepal'))).toMatchObject({
      firstImageDate: '2026-01-01',
      lastImageDate: '2026-03-31',
      imageCount: 1,
    });
  });

  it('without images have no box, no image dates, and no count, and come last', async () => {
    const catalogs = recordedCatalogs();
    catalogs.scenes = catalogs.scenes.filter(({ assets }) =>
      assets.visual.href.includes('/gironde-wildfire-2026/'),
    );
    servePublishers(network, catalogs);
    const { events } = await read();
    expect(idsOf(events).slice(-2)).toEqual([
      'planet/hurricane-melissa-2025',
      'planet/nepal-flash-flood-2026-08-26',
    ]);
    const last = events.at(-1);
    expect(last).toMatchObject({ areas: [], credit: '© Planet Labs PBC, CC BY-NC 4.0' });
    expect(last).not.toHaveProperty('imageCount');
    expect(last).not.toHaveProperty('firstImageDate');
    expect(last).not.toHaveProperty('lastImageDate');
  });

  it.each([
    ['2026-07-06:00:00:00Z', '2026-07-06'],
    ['2026-04-24:T00.00.00Z', '2026-04-24'],
    ['2026-02-31T00:00:00Z', undefined],
    ['July 6, 2026', undefined],
    ['', undefined],
  ])('keep the day of a published date and nothing that is no day: %s', async (written, day) => {
    servePublishers(
      network,
      withDocument(`${VANTOR_URL}/Marianas-Typhoon-Bavi-Jul-2026/collection.json`, (document) => {
        document['odp:event_date'] = written;
      }),
    );
    const { events } = await read();
    expect(events.find(({ eventId }) => eventId.startsWith('vantor/Marianas'))?.eventDate).toBe(
      day,
    );
  });

  it('take the license of their publisher when they name none', async () => {
    servePublishers(
      network,
      withDocument(MELISSA, (document) => {
        delete document.license;
      }),
    );
    const { events } = await read();
    expect(events.find(({ eventId }) => eventId.startsWith('maxar/Hurricane-Mel'))).toMatchObject({
      license: 'CC-BY-NC-4.0',
      nonCommercial: true,
    });
  });

  it('keep the license they name', async () => {
    servePublishers(
      network,
      withDocument(MELISSA, (document) => {
        document.license = 'CC-BY-4.0';
      }),
    );
    const { events } = await read();
    expect(events.find(({ eventId }) => eventId.startsWith('maxar/Hurricane-Mel'))).toMatchObject({
      license: 'CC-BY-4.0',
      nonCommercial: false,
    });
  });

  it('come with ID, name, and license on one line, without what cannot be seen', async () => {
    servePublishers(
      network,
      withDocument(MELISSA, (document) => {
        document.id = 'Hurricane-Mel\u202eissa\u{e0041}';
        document.title = 'Hurricane\nMelissa\u2066';
        document.license = 'CC-BY\u200b-NC-4.0\nas\u001b stated';
      }),
    );
    const { events } = await read();
    expect(events.find(({ eventId }) => eventId.startsWith('maxar/Hurricane-Mel'))).toMatchObject({
      eventId: 'maxar/Hurricane-Melissa',
      name: 'Hurricane Melissa',
      license: 'CC-BY-NC-4.0 as stated',
      nonCommercial: true,
    });
  });

  it('without an ID that can be seen are left out', async () => {
    servePublishers(
      network,
      withDocument(MELISSA, (document) => {
        document.id = '\u200b';
      }),
    );
    const { events, missing } = await read();
    expect(missing).toEqual([]);
    expect(idsOf(events).filter((id) => id.startsWith('maxar/'))).toHaveLength(5);
  });

  it('survive fields of another type', async () => {
    servePublishers(
      network,
      withDocument(MELISSA, (document) => {
        Object.assign(document, { title: null, description: 7, extent: 'Jamaica', links: {} });
      }),
    );
    const { events, missing } = await read();
    expect(missing).toEqual([]);
    expect(events.find(({ eventId }) => eventId.startsWith('maxar/Hurricane-Mel'))).toEqual({
      eventId: 'maxar/Hurricane-Melissa-Oct-2025',
      name: 'Hurricane Melissa Oct 2025',
      publisher: 'maxar',
      areas: [],
      license: 'CC-BY-NC-4.0',
      nonCommercial: true,
      credit: '© Maxar, Maxar Open Data Program, CC BY-NC 4.0',
      catalogUrl: MELISSA,
    });
  });
});

describe('the areas of an event', () => {
  it('leave out the first box, which holds all the others', async () => {
    servePublishers(network);
    const { events } = await read();
    const helene = events.find(({ eventId }) => eventId === 'maxar/HurricaneHelene-Oct24');
    // Two strips over Asheville that overlap. The first box spans 1,000 km from Florida to Kentucky.
    expect(helene?.areas).toEqual([[-82.642849, 35.522627, -82.477151, 35.657373]]);
  });

  it('are cut into equal parts where a box is longer than 110 km, and joined where the parts still fit', async () => {
    servePublishers(network);
    const { events } = await read();
    // One strip is 123 km from south to north and the other 144 km from west to east, so each is
    // halved. The strips cross in the south, where the two halves that meet fit one box.
    expect(events.find(({ eventId }) => eventId.startsWith('vantor/Nepal'))?.areas).toEqual([
      [85.087823, 27.930998, 85.820234, 28.483491],
      [85.131759, 28.483491, 85.388958, 29.035984],
      [84.355412, 28.108356, 85.087823, 28.260532],
    ]);
  });

  it('stay apart when nothing overlaps, largest first', async () => {
    const small: Bbox = [-77.9, 18, -77.8, 18.1];
    const large: Bbox = [-76.9, 17.9, -76.6, 18.1];
    expect(await areasOf(small, large)).toEqual([large, small]);
  });

  it('are joined where they only touch', async () => {
    expect(await areasOf([-77.9, 18, -77.8, 18.1], [-77.8, 18, -77.7, 18.1])).toEqual([
      [-77.9, 18, -77.7, 18.1],
    ]);
  });

  it('join one more box that only the joined one reaches', async () => {
    // Largest first, the second stays alone until the third joins the first and reaches around it.
    expect(
      await areasOf(
        [-77.9, 18, -77.6, 18.1],
        [-77.9, 18.25, -77.7, 18.35],
        [-77.65, 18.05, -77.6, 18.35],
      ),
    ).toEqual([[-77.9, 18, -77.6, 18.35]]);
  });

  it('join boxes on the two sides of the 180° meridian', async () => {
    expect(await areasOf([179.9, -17, -179.95, -16.7], [-179.97, -16.9, -179.8, -16.6])).toEqual([
      [179.9, -17, -179.8, -16.6],
    ]);
  });

  it.each([
    ['west', false],
    ['east', true],
  ])(
    'keep the sign of an edge on the 180° meridian, with the first box %s of it',
    async (_, isSwapped) => {
      const boxes: Bbox[] = [
        [179.5, -17, 180, -16.5],
        [-180, -20, -179.8, -19.8],
      ];
      expect(await areasOf(...(isSwapped ? boxes.toReversed() : boxes))).toEqual(boxes);
    },
  );

  describe('with a box over 1,000 km on a side, which is no image', () => {
    const image: Bbox = [-77.9, 18, -77.8, 18.1];

    // One degree of latitude is 110.6 km here, and one of longitude 106 km at 18 degrees north.
    it.each<[string, Bbox]>([
      ['the globe', [-180, -90, 180, 90]],
      ['half of it', [-90, -45, 90, 45]],
      ['a strip 1,010 km long', [-77, 10, -76.9, 19.13]],
      ['a strip 1,010 km wide', [-77, 18, -67.46, 18.1]],
      ['a box across the 180° meridian', [170, -20, -170, -10]],
    ])('keep the others: %s', async (_, box) => {
      expect(await areasOf(box, image)).toEqual([image]);
      network.sent.length = 0;
      index = new PublisherDisasterIndex();
      expect(await areasOf(image, box)).toEqual([image]);
    });

    it('are none when there is no other box, and the event stays', async () => {
      expect(await areasOf([-180, -90, 180, 90], [-90, -45, 90, 45])).toEqual([]);
      const { events } = await read();
      expect(events.find(({ eventId }) => eventId.startsWith('maxar/Hurricane-Mel'))).toMatchObject(
        { name: 'Hurricane Melissa October 2025', imageCount: 2 },
      );
    });

    it('are none when the box around all images is the only one', async () => {
      servePublishers(
        network,
        withDocument(MELISSA, (document) => {
          document.extent = { spatial: { bbox: [[-85, 10, -60, 30]] } };
        }),
      );
      const { events } = await read();
      expect(
        events.find(({ eventId }) => eventId.startsWith('maxar/Hurricane-Mel'))?.areas,
      ).toEqual([]);
    });
  });

  it('come from a strip just under 1,000 km too, cut into parts', async () => {
    // 9 degrees of latitude are 995.6 km, which ten parts of 99.6 km fill.
    const areas = await areasOf([-77, 10, -76.9, 19]);
    expect(areas).toHaveLength(10);
    expect(areas?.map(([, south]) => south).sort((a, b) => a - b)).toEqual([
      10, 10.9, 11.8, 12.7, 13.6, 14.5, 15.4, 16.3, 17.2, 18.1,
    ]);
  });

  it('are at most 2,000, from the first boxes the publisher lists', async () => {
    // Boxes of about 5 km that don't meet, in rows of 100.
    const boxes = Array.from({ length: 2005 }, (_, at): Bbox => {
      const [west, south] = [-80 + (at % 100) / 10, 10 + Math.floor(at / 100) / 10];
      return [west, south, west + 0.05, south + 0.05];
    });
    const areas = await areasOf(...boxes);
    expect(areas).toHaveLength(2000);
    // Box 2,001 would start the row at 12 degrees north.
    expect(Math.max(...(areas ?? []).map(([, south]) => south))).toBe(11.9);
  });

  it('that lack boxes are noted in the log, with their number', async () => {
    const ctx = createMockContext();
    servePublishers(
      network,
      withDocument(MELISSA, (document) => {
        document.extent = {
          spatial: {
            bbox: [
              [-180, -90, 180, 90],
              [-180, -90, 180, 90],
              [-77.9, 18, -77.8, 18.1],
            ],
          },
        };
      }),
    );
    await read(undefined, ctx);
    expect((ctx.log as MockContextLogger).calls).toContainEqual(
      expect.objectContaining({
        level: 'warning',
        data: expect.objectContaining({
          eventId: 'maxar/Hurricane-Melissa-Oct-2025',
          leftOut: 1,
        }),
      }),
    );
  });

  it('skip a box that is no box', async () => {
    servePublishers(
      network,
      withDocument(MELISSA, (document) => {
        document.extent = {
          spatial: { bbox: [[-78, 18, -77, 19], [], [-77.9, 18, -77.8, 18.1]] },
        };
      }),
    );
    const { events } = await read();
    expect(events.find(({ eventId }) => eventId.startsWith('maxar/Hurricane-Mel'))?.areas).toEqual([
      [-77.9, 18, -77.8, 18.1],
    ]);
  });
});

describe('a publisher', () => {
  it('that fails without an older copy is named, and the others are listed', async () => {
    servePublishers(network);
    network.on(MAXAR_FILES, status(503));
    const ctx = createMockContext();
    const { events, missing } = await read(undefined, ctx);
    expect(missing).toEqual(['maxar']);
    expect(new Set(events.map(({ publisher }) => publisher))).toEqual(
      new Set(['vantor', 'planet']),
    );
    expect((ctx.log as MockContextLogger).calls).toMatchObject([
      { level: 'warning', msg: 'A disaster catalog could not be read' },
    ]);
  });

  it('is asked again by the next call after a failure', async () => {
    servePublishers(network);
    network.on(MAXAR_FILES, status(503), status(503), status(503), documentsOf(recordedCatalogs()));
    expect((await read()).missing).toEqual(['maxar']);
    expect((await read()).missing).toEqual([]);
  });

  it('is missing as a whole when one of its events fails, so that none goes missing unseen', async () => {
    const catalogs = recordedCatalogs();
    servePublishers(network, catalogs);
    const documents = documentsOf(catalogs);
    network.on(MAXAR_FILES, (request) =>
      (request.url.href === MELISSA ? status(503) : documents)(request),
    );
    expect((await read()).missing).toEqual(['maxar']);
  });

  it('that lists no event is missing, because an empty list replaces nothing', async () => {
    servePublishers(
      network,
      withDocument(`${VANTOR_URL}/catalog.json`, (catalog) => {
        catalog.links = [];
      }),
    );
    expect((await read()).missing).toEqual(['vantor']);
  });

  it.each([
    ['no scene', json({ features: [] })],
    ['an error', status(500)],
  ])('Planet is missing when HOT answers with %s', async (_, reply) => {
    servePublishers(network);
    network.on(HOT, reply);
    const { events, missing } = await read();
    expect(missing).toEqual(['planet']);
    expect(events).toHaveLength(10);
  });

  it.each([
    ['is gone', status(404)],
    ['is of another shape', json({ title: 'Hurricane Melissa' })],
  ])('keeps its other events when the document of one %s', async (_, reply) => {
    const catalogs = recordedCatalogs();
    servePublishers(network, catalogs);
    const documents = documentsOf(catalogs);
    network.on(MAXAR_FILES, (request) =>
      (request.url.href === MELISSA ? reply : documents)(request),
    );
    const ctx = createMockContext();
    const { events, missing } = await read(undefined, ctx);
    expect(missing).toEqual([]);
    expect(events).toHaveLength(12);
    expect(idsOf(events)).not.toContain('maxar/Hurricane-Melissa-Oct-2025');
    expect((ctx.log as MockContextLogger).calls).toMatchObject([
      { level: 'warning', data: { url: MELISSA } },
    ]);
  });

  it('that takes longer than 25 seconds is missing, and leaves the call half of its time', async () => {
    // Six documents are read at once, so 24 of them take four rounds of 7 seconds after the catalog.
    const catalogs = withDocument(`${MAXAR_URL}/catalog.json`, (catalog) => {
      catalog.links = Array.from({ length: 24 }, () => ({ rel: 'child', href: MELISSA }));
    });
    servePublishers(network, catalogs);
    network.on(MAXAR_FILES, delayed(7000, documentsOf(catalogs)));
    expect(await read()).toMatchObject({ missing: ['maxar'], elapsedMs: 25_000 });
  });

  it('that does not answer at all is missing', async () => {
    servePublishers(network);
    network.on(VANTOR_FILES, silent());
    expect((await read()).missing).toEqual(['vantor']);
  });

  it('is asked for no more than its documents and the fields of its scenes that are used', async () => {
    servePublishers(network);
    await read();
    // One catalog and its events: 1 + 4, 1 + 6, and 1 + 3.
    expect(network.sentTo(VANTOR_FILES)).toHaveLength(5);
    expect(network.sentTo(MAXAR_FILES)).toHaveLength(7);
    expect(network.sentTo(PLANET_FILES)).toHaveLength(4);
    const [search] = network.sentTo(HOT);
    expect(Object.fromEntries(search?.url.searchParams ?? [])).toEqual({
      collections: 'planet-opendata',
      sortby: '-datetime',
      limit: '1000',
      fields:
        'id,bbox,-geometry,-links,assets.visual.href,properties.datetime,properties.start_datetime,properties.end_datetime,properties.pl:strip_id',
    });
  });
});

describe('the scenes of Planet', () => {
  it('are read page by page, by the token of the next one', async () => {
    const catalogs = recordedCatalogs();
    servePublishers(network, catalogs);
    network.on(HOT, scenesOf(catalogs, 3));
    const { events } = await read();
    expect(network.sentTo(HOT).map(({ url }) => url.searchParams.get('token'))).toEqual([
      null,
      '3',
      '6',
    ]);
    // The last scene of all is one of the two of Melissa.
    expect(events.find(({ eventId }) => eventId.startsWith('planet/hurr'))?.imageCount).toBe(2);
  });

  it('leave out one without an ID or a file', async () => {
    const catalogs = recordedCatalogs();
    servePublishers(network, catalogs);
    const [first, ...others] = catalogs.scenes;
    network.on(HOT, json({ features: [{ ...first, assets: {} }, null, ...others] }));
    const { events, missing } = await read();
    expect(missing).toEqual([]);
    expect(events.find(({ eventId }) => eventId.startsWith('planet/nepal'))?.imageCount).toBe(1);
  });

  it('count one by one without a strip', async () => {
    const catalogs = recordedCatalogs();
    for (const { properties } of catalogs.scenes) delete properties['pl:strip_id'];
    servePublishers(network, catalogs);
    const { events } = await read();
    expect(events.find(({ eventId }) => eventId.startsWith('planet/gir'))?.imageCount).toBe(3);
  });
});

describe('when no publisher answers', () => {
  it('the call fails and passes on the shortest wait named', async () => {
    network.on(VANTOR_FILES, status(429, { 'Retry-After': '90' }));
    network.on(MAXAR_FILES, status(503, { 'Retry-After': '40' }));
    network.on(PLANET_FILES, status(503));
    network.on(HOT, status(503));
    const failure = await failureOf(() => read());
    expect(failure.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(failure.message).toBe('None of the disaster catalogs could be read.');
    expect(failure.data).toEqual({ reason: 'source_unavailable', retryAfter: 40 });
  });

  it('the call names no wait when there is none', async () => {
    for (const files of [VANTOR_FILES, MAXAR_FILES, PLANET_FILES, HOT]) {
      network.on(files, body('<!doctype html><title>Down for maintenance</title>'));
    }
    expect((await failureOf(() => read())).data).toEqual({ reason: 'source_unavailable' });
  });
});

describe('a call that ends early', () => {
  it('gets the reason of its caller back when it was cancelled', async () => {
    for (const files of [VANTOR_FILES, MAXAR_FILES, PLANET_FILES, HOT]) {
      network.on(files, silent());
    }
    const caller = new AbortController();
    const reason = new DOMException('The user went away.', 'AbortError');
    setTimeout(() => caller.abort(reason), 1000);
    expect(await thrownBy(() => read(caller.signal))).toBe(reason);
  });

  it('is not told that a source failed when its own time was up', async () => {
    for (const files of [VANTOR_FILES, MAXAR_FILES, PLANET_FILES, HOT]) {
      network.on(files, silent());
    }
    const { error } = await runToEnd(async () => {
      using budget = startCallBudget(new AbortController().signal, 5000);
      return await index.events(budget, createMockContext());
    });
    expect(error).toMatchObject({ name: 'TimeoutError' });
  });
});

describe('the copy', () => {
  /** Serves catalogs from which Maxar took all events but Melissa. */
  const serveOnlyMelissa = () =>
    servePublishers(
      network,
      withDocument(`${MAXAR_URL}/catalog.json`, (catalog) => {
        catalog.links = [{ rel: 'child', href: MELISSA }];
      }),
    );
  const countOf = ({ events }: { events: readonly DisasterEvent[] }) =>
    events.filter(({ publisher }) => publisher === 'maxar').length;

  it('answers for 24 hours without a request', async () => {
    servePublishers(network);
    await read();
    network.sent.length = 0;
    vi.advanceTimersByTime(24 * HOUR_MS - 60_000);
    expect(countOf(await read())).toBe(6);
    expect(network.sent).toHaveLength(0);
  });

  it('answers once more after that, while a new one is read behind the call', async () => {
    servePublishers(network);
    await read();
    serveOnlyMelissa();
    vi.advanceTimersByTime(24 * HOUR_MS);
    const old = await read();
    expect(countOf(old)).toBe(6);
    expect(old.elapsedMs).toBe(0);
    await settle();
    network.sent.length = 0;
    expect(countOf(await read())).toBe(1);
    expect(network.sent).toHaveLength(0);
  });

  it('stays in use when a refresh fails, and is refreshed again after ten minutes', async () => {
    servePublishers(network);
    await read();
    network.on(MAXAR_FILES, status(503));
    vi.advanceTimersByTime(24 * HOUR_MS);
    const ctx = createMockContext();
    const { events, missing } = await read(undefined, ctx);
    expect(countOf({ events })).toBe(6);
    expect(missing).toEqual([]);
    expect((ctx.log as MockContextLogger).calls).toMatchObject([
      { level: 'warning', data: { publisher: 'maxar' } },
    ]);

    const asked = network.sentTo(MAXAR_FILES).length;
    serveOnlyMelissa();
    vi.advanceTimersByTime(9 * 60_000);
    await read();
    expect(network.sentTo(MAXAR_FILES)).toHaveLength(asked);
    vi.advanceTimersByTime(60_000);
    await read();
    expect(countOf(await read())).toBe(1);
  });

  it('is refreshed even when the call that started it was cancelled at once', async () => {
    servePublishers(network);
    await read();
    serveOnlyMelissa();
    vi.advanceTimersByTime(24 * HOUR_MS);
    const caller = new AbortController();
    using budget = startCallBudget(caller.signal);
    const answer = index.events(budget, createMockContext());
    caller.abort();
    await answer;
    await settle();
    expect(countOf(await read())).toBe(1);
  });

  it('is read once for two calls that come together', async () => {
    servePublishers(network);
    const [one, two] = await Promise.all([read(), read()]);
    expect(one.events).toHaveLength(13);
    expect(two.events).toEqual(one.events);
    expect(network.sentTo(VANTOR_FILES)).toHaveLength(5);
  });
});

describe('the events that touch an area', () => {
  const VALENCIA = eventOf('maxar/Floods-Spain-Oct24', {
    areas: [[-0.477263, 39.392627, -0.302737, 39.527373]],
  });
  const VANUATU = eventOf('maxar/Vanuatu-Earthquake-Dec17', {
    areas: [[168.272842, -17.784916, 168.367158, -17.695084]],
  });
  const TONGA = eventOf('maxar/tonga-volcano21', {
    areas: [
      [-174.897533, -21.811907, -174.721636, -21.077692],
      [-175.496494, -20.632285, -175.315048, -20.455179],
    ],
  });
  const ALL = [VALENCIA, VANUATU, TONGA];
  const near = (bbox: Bbox, geometry?: MultiPolygonRings) =>
    idsOf(eventsTouching({ bbox, ...(geometry && { geometry }) }, ALL));

  it('are those with any box on its ground', () => {
    expect(near([-1, 39, 0, 40])).toEqual([VALENCIA.eventId]);
    expect(near([-1, 39, -0.4, 39.4])).toEqual([VALENCIA.eventId]);
    expect(near([-1, 39, -0.5, 40])).toEqual([]);
    // Only the second box of Tonga lies here.
    expect(near([-176, -20.7, -175.3, -20.4])).toEqual([TONGA.eventId]);
  });

  it('are found on both sides of the 180° meridian', () => {
    expect(near([160, -25, -170, -10])).toEqual([VANUATU.eventId, TONGA.eventId]);
    expect(near([170, -25, -176, -10])).toEqual([]);
    expect(near([170, -25, -175.4, -10])).toEqual([TONGA.eventId]);
  });

  it('are found by the outline when there is one, and not by the box around it', () => {
    // The two halves of a box over Spain. The line between them passes 270 km north of Valencia.
    const bbox: Bbox = [-10, 36, 3, 44];
    const half = (longitude: number, latitude: number): MultiPolygonRings => [
      [
        [-10, 36],
        [3, 44],
        [longitude, latitude],
        [-10, 36],
      ],
    ];
    expect(near(bbox)).toEqual([VALENCIA.eventId]);
    expect(near(bbox, half(-10, 44))).toEqual([]);
    expect(near(bbox, half(3, 36))).toEqual([VALENCIA.eventId]);
  });

  it('never include one without a box', () => {
    expect(eventsTouching({ bbox: [-180, -90, 180, 90] }, [eventOf('planet/x-2026')])).toEqual([]);
  });
});

describe('other releases of an event', () => {
  /** IDs of the other releases of a recorded event. */
  const othersOf = async (id: string) => {
    servePublishers(network);
    const { events } = await read();
    const event = events.find(({ eventId }) => eventId === id);
    if (!event) throw new Error(`${id} is not recorded.`);
    return idsOf(otherReleases(event, events));
  };

  it.each([
    ['vantor/Bordeaux-France-Wildfire-July-2026', 'planet/gironde-wildfire-2026'],
    ['vantor/Nepal-Flooding-Aug-2026', 'planet/nepal-flash-flood-2026-08-26'],
    ['maxar/Hurricane-Melissa-Oct-2025', 'planet/hurricane-melissa-2025'],
  ])('name each other, whatever they are called: %s', async (one, other) => {
    expect(await othersOf(one)).toEqual([other]);
    expect(await othersOf(other)).toEqual([one]);
  });

  it('are none for a disaster of one publisher', async () => {
    expect(await othersOf('maxar/tonga-volcano21')).toEqual([]);
  });

  const GROUND: Pick<DisasterEvent, 'areas'> = { areas: [[85, 28, 85.5, 28.5]] };
  const flood = eventOf('vantor/Nepal-Flooding-Aug-2026', {
    ...GROUND,
    eventDate: '2026-08-26',
    lastImageDate: '2026-09-18',
  });

  it('are none of the same publisher, of another time, or of other ground', () => {
    const others = [
      eventOf('vantor/Tibet-Earthquake-Oct-2026', { ...GROUND, eventDate: '2026-09-01' }),
      eventOf('maxar/Nepal-Earthquake-Nov-2023', { ...GROUND, lastImageDate: '2023-11-09' }),
      eventOf('planet/nepal-flash-flood-2026-08-26', { areas: [[86, 28, 86.5, 28.5]] }),
    ];
    expect(otherReleases(flood, others)).toEqual([]);
  });

  it('share a time when one ends on the day the other begins', () => {
    const until = (lastImageDate: string) =>
      eventOf('planet/nepal-monsoon', { ...GROUND, firstImageDate: '2026-08-01', lastImageDate });
    expect(otherReleases(flood, [until('2026-08-26')])).toHaveLength(1);
    expect(otherReleases(flood, [until('2026-08-25')])).toHaveLength(0);
  });
});
