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
import { HOT } from './catalog.js';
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
  /** Newest first. */
  scenes: PlanetScene[];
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

/** Answers a listing of Planet's scenes, in pages when `pageSize` is given. */
export function scenesOf({ scenes }: Catalogs, pageSize = Number.POSITIVE_INFINITY): Reply {
  return (request) => {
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
