/**
 * @fileoverview The catalogs of the three disaster publishers, recorded and cut down to a few events, boxes, and image links each.
 *
 * ```ts
 * const catalogs = recordedCatalogs();
 * catalogs.documents[`${MAXAR_URL}/tonga-volcano21/collection.json`] = undefined; // now a 404
 * servePublishers(network, catalogs);
 * ```
 * @module tests/helpers/disasters
 */

import type { DisasterEvent, Publisher } from '@/services/types.js';
import recorded from '../fixtures/disasters/catalogs.json' with { type: 'json' };
import { catalogOf, HOT, type Item } from './catalog.js';
import { type FakeNetwork, json, type Reply, status } from './fake-network.js';

/** Addresses of the publishers' own files, for `FakeNetwork.on`. The scenes of Planet come from `HOT`. */
export const VANTOR_FILES = 'vantor-opendata.s3.amazonaws.com/events/*';
export const MAXAR_FILES = 'maxar-opendata.s3.amazonaws.com/events/*';
export const PLANET_FILES = 'data.source.coop/planet/disasterdata/*';

/** Where the documents of an event lie. */
export const VANTOR_URL = 'https://vantor-opendata.s3.amazonaws.com/events';
export const MAXAR_URL = 'https://maxar-opendata.s3.amazonaws.com/events';
export const PLANET_URL = 'https://data.source.coop/planet/disasterdata';

/** A catalog, or the document of one event, as far as the server reads it. */
export interface CatalogDocument {
  description?: string;
  extent?: { spatial?: { bbox: number[][] }; temporal?: { interval: string[][] } };
  id: string;
  license?: string;
  links?: { href: string; rel: string; title?: string }[];
  'odp:event_date'?: string;
  title?: string;
}

/** A scene of Planet as HOT lists it. */
export interface PlanetScene {
  assets: { visual: { href: string } };
  bbox: number[];
  id: string;
  properties: Record<string, string>;
}

/** What the publishers serve. */
export interface Catalogs {
  /** By address. One that is not there answers 404. */
  documents: Record<string, CatalogDocument | undefined>;
  /** Optional explicit HOT items for `maxar-opendata`; synthesized from `documents` when omitted. */
  maxarScenes?: Item[];
  /** Newest first, for `planet-opendata`. */
  scenes: PlanetScene[];
  /** Optional explicit HOT items for `vantor-opendata`; synthesized from `documents` when omitted. */
  vantorScenes?: Item[];
}

/** A copy of the recorded catalogs for a test to change. */
export function recordedCatalogs(): Catalogs {
  return structuredClone(recorded) as unknown as Catalogs;
}

/** Answers with the document at the address asked for. */
export function documentsOf({ documents }: Catalogs): Reply {
  return (request) => {
    const document = documents[request.url.href];
    return (document ? json(document) : status(404))(request);
  };
}

/** Synthesizes HOT items matching every listed box and latest date of a publisher's documents in `catalogs`. */
export function synthesizedHotItems(
  documents: Catalogs['documents'],
  prefix: string,
  collection: string,
): Item[] {
  const items: Item[] = [];
  for (const [url, document] of Object.entries(documents)) {
    if (!document || !url.startsWith(`${prefix}/`) || url.endsWith('/catalog.json')) continue;
    const folder = new URL('.', url).href;
    const [whole, ...single] = document.extent?.spatial?.bbox ?? [];
    const boxes = (single.length > 0 ? single : whole ? [whole] : []).filter(
      (one) => Array.isArray(one) && one.length === 4,
    );
    const interval = document.extent?.temporal?.interval?.[0] ?? [];
    const lastDay = (interval.at(-1) ?? interval[0] ?? '2025-01-01').slice(0, 10);
    const datetime = /^\d{4}-\d{2}-\d{2}$/.test(lastDay)
      ? `${lastDay}T12:00:00Z`
      : '2025-01-01T12:00:00Z';
    if (boxes.length === 0) continue;
    for (const [index, box] of boxes.entries()) {
      items.push({
        id: `${document.id}-item-${index}`,
        collection,
        bbox: [...box],
        assets: { visual: { href: `${folder}visual-${index}.tif` } },
        properties: { datetime },
      });
    }
  }
  return items;
}

/** Answers HOT searches for Planet, Vantor, and Maxar availability probes, in pages when `pageSize` is given. */
export function scenesOf(catalogs: Catalogs, pageSize = Number.POSITIVE_INFINITY): Reply {
  const vantor =
    catalogs.vantorScenes ?? synthesizedHotItems(catalogs.documents, VANTOR_URL, 'vantor-opendata');
  const maxar =
    catalogs.maxarScenes ?? synthesizedHotItems(catalogs.documents, MAXAR_URL, 'maxar-opendata');
  const hotCatalog = catalogOf([...vantor, ...maxar], pageSize);
  return (request) => {
    const collections =
      request.method === 'POST'
        ? ((request.json as { collections?: string[] } | undefined)?.collections ?? [])
        : (request.url.searchParams.get('collections')?.split(',') ?? []);
    if (!collections.includes('planet-opendata')) {
      return hotCatalog(request);
    }
    const { scenes } = catalogs;
    const start = Number(request.url.searchParams.get('token') ?? 0);
    const end = start + Math.min(Number(request.url.searchParams.get('limit')), pageSize);
    const next = { rel: 'next', href: `https://example.org/?token=${end}` };
    return json({
      features: scenes.slice(start, end),
      links: end < scenes.length ? [next] : [],
    })(request);
  };
}

/** Serves the catalogs of all three publishers. */
export function servePublishers(network: FakeNetwork, catalogs = recordedCatalogs()): void {
  for (const files of [VANTOR_FILES, MAXAR_FILES, PLANET_FILES]) {
    network.on(files, documentsOf(catalogs));
  }
  network.on(HOT, scenesOf(catalogs));
}

/** An event by its ID, for code that takes one after the catalogs were read. */
export function eventOf(eventId: string, facts: Partial<DisasterEvent> = {}): DisasterEvent {
  const [publisher, id = ''] = eventId.split('/');
  return {
    eventId,
    publisher: publisher as Publisher,
    name: id.replaceAll('-', ' '),
    areas: [],
    license: 'CC-BY-NC-4.0',
    nonCommercial: true,
    credit: '',
    catalogUrl: '',
    ...facts,
  };
}
