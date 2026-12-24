/**
 * @fileoverview The disaster releases of Vantor, Maxar, and Planet as one list of events, read from the publishers' catalogs and kept for a day.
 * @module services/disasters/disaster-index
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { runDetached } from '@cyanheads/mcp-ts-core/utils';
import { eventSpan } from '@/services/disasters/event-dates.js';
import { cleanText, eventName } from '@/services/disasters/event-text.js';
import { ringOfBox, touchesArea } from '@/services/geo/footprint.js';
import { boxAreaKm2, boxSidesKm } from '@/services/geo/grid.js';
import {
  API_URLS,
  isNonCommercial,
  LIMITS,
  PUBLISHERS,
  SOURCE_LICENSES,
  SOURCES,
  sceneCredit,
} from '@/services/reference/reference-tables.js';
import { SharedCache } from '@/services/shared/cache.js';
import { type CallBudget, startCallBudget } from '@/services/shared/call-budget.js';
import { failureReason, getJson, upstreamFor } from '@/services/shared/http.js';
import type {
  Bbox,
  DisasterEvent,
  DisasterIndex,
  Publisher,
  ResolvedArea,
} from '@/services/types.js';

const MINUTE_MS = 60_000;
const KEPT_MS = 24 * 60 * MINUTE_MS;
/** Time from a failed refresh, or from the start of one, to the next. */
const RETRY_MS = 10 * MINUTE_MS;
/** Time to read all documents of one publisher. It leaves a call half of its own time when a publisher is slow. */
const PUBLISHER_MS = 25_000;
/** Scenes that one search of the HOT catalog returns. */
const SCENES_PER_PAGE = 1000;

/** Events of one publisher. */
type Events = readonly DisasterEvent[];

/** Facts of an event as its catalog gives them. */
interface EventFacts {
  boxes: readonly Bbox[];
  /** Days with images, in any order. */
  days: readonly (string | undefined)[];
  document: EventDocument;
  eventDate?: string | undefined;
  imageCount: number;
  publisher: Publisher;
  url: string;
}

// Any field can be missing or of another type in some document. Such a field counts as not given.
const text = z.string().optional().catch(undefined);
const box = z.tuple([z.number(), z.number(), z.number(), z.number()]).optional().catch(undefined);

/** A catalog, or the document of one event. */
const DocumentSchema = z.object({
  id: z.string(),
  title: text,
  description: text,
  license: text,
  'odp:event_date': text,
  links: z
    .array(z.object({ rel: text, href: text, title: text }))
    .optional()
    .catch(undefined),
  extent: z
    .object({
      spatial: z
        .object({ bbox: z.array(box) })
        .optional()
        .catch(undefined),
      temporal: z
        .object({ interval: z.array(z.array(text)) })
        .optional()
        .catch(undefined),
    })
    .optional()
    .catch(undefined),
});

type EventDocument = z.infer<typeof DocumentSchema>;

const SceneSchema = z.object({
  id: z.string(),
  bbox: box,
  assets: z.object({ visual: z.object({ href: z.string() }) }),
  properties: z.object({
    datetime: text,
    start_datetime: text,
    end_datetime: text,
    'pl:strip_id': text,
  }),
});

type PlanetScene = z.infer<typeof SceneSchema>;

const ScenePageSchema = z.object({
  /** A scene without an ID or a file belongs to no event, and does not fail the others. */
  features: z.array(SceneSchema.optional().catch(undefined)),
  links: z
    .array(z.object({ rel: text, href: text }))
    .optional()
    .catch(undefined),
});

/** Fields of `SceneSchema`. A minus sign leaves out what comes unasked. */
const SCENE_FIELDS = [
  'id',
  'bbox',
  '-geometry',
  '-links',
  'assets.visual.href',
  'properties.datetime',
  'properties.start_datetime',
  'properties.end_datetime',
  'properties.pl:strip_id',
];

const READERS: Readonly<
  Record<Publisher, (budget: CallBudget, ctx: Context) => Promise<DisasterEvent[]>>
> = {
  vantor: (budget, ctx) => readCollections('vantor', API_URLS.vantorEvents, 'item', budget, ctx),
  maxar: (budget, ctx) => readCollections('maxar', API_URLS.maxarEvents, 'child', budget, ctx),
  planet: readPlanet,
};

/** Reads the three catalogs on first use and keeps them for 24 hours. After that the next call gets the old copy and starts a refresh. */
export class PublisherDisasterIndex implements DisasterIndex {
  readonly #copies = new Map<Publisher, { dueAt: number; events: Events }>();
  /** Joins calls that wait for the same first copy. It holds nothing itself, because a copy outlives its due time. */
  readonly #firstReads = new SharedCache<Events>({ maxAgeMs: 0, maxEntries: PUBLISHERS.length });

  /**
   * Every event known, latest image first.
   * @throws `source_unavailable` when every publisher is missing
   */
  async events(
    budget: CallBudget,
    ctx: Context,
  ): Promise<{ events: Events; missing: readonly Publisher[] }> {
    const failures = new Map<Publisher, unknown>();
    const lists = await Promise.all(
      PUBLISHERS.map(async (publisher) => {
        try {
          return await this.#eventsOf(publisher, budget, ctx);
        } catch (error) {
          budget.signal.throwIfAborted();
          if (failureReason(error) !== 'source_unavailable') throw error;
          failures.set(publisher, error);
          ctx.log.warning('A disaster catalog could not be read', { publisher, error });
          return [];
        }
      }),
    );
    if (failures.size === PUBLISHERS.length) {
      const waits = [...failures.values()].flatMap((error) => retryAfterOf(error) ?? []);
      throw serviceUnavailable(
        'None of the disaster catalogs could be read.',
        {
          reason: 'source_unavailable',
          ...(waits.length > 0 && { retryAfter: Math.min(...waits) }),
        },
        { cause: failures.values().next().value },
      );
    }
    return {
      events: lists.flat().sort(latestFirst),
      missing: PUBLISHERS.filter((publisher) => failures.has(publisher)),
    };
  }

  async #eventsOf(publisher: Publisher, budget: CallBudget, ctx: Context): Promise<Events> {
    const copy = this.#copies.get(publisher);
    if (!copy) {
      return await this.#firstReads.getOrLoad(publisher, budget, async ({ signal }) =>
        this.#keep(publisher, await readPublisher(publisher, signal, ctx)),
      );
    }
    if (copy.dueAt <= Date.now()) {
      // Set before the refresh starts, so that no other call starts one meanwhile.
      copy.dueAt = Date.now() + RETRY_MS;
      this.#refresh(publisher, ctx);
    }
    return copy.events;
  }

  /** Runs on after the call that started it, for `PUBLISHER_MS` at most. A failure leaves the old copy in place. */
  #refresh(publisher: Publisher, ctx: Context): void {
    const { signal } = new AbortController();
    runDetached(() => readPublisher(publisher, signal, ctx)).then(
      (events) => this.#keep(publisher, events),
      (error: unknown) =>
        ctx.log.warning('Refreshing a disaster catalog failed, so its last copy stays in use', {
          publisher,
          error,
        }),
    );
  }

  #keep(publisher: Publisher, events: Events): Events {
    this.#copies.set(publisher, { events, dueAt: Date.now() + KEPT_MS });
    return events;
  }
}

/** The events with a box that shares ground with the area, or with its outline when it has one, in the order given. A box of an event can hold ground between its images. */
export function eventsTouching(
  area: Pick<ResolvedArea, 'bbox' | 'geometry'>,
  events: Events,
): DisasterEvent[] {
  const touches = touchesArea(area);
  return events.filter(({ areas }) => areas.some((box) => touches([ringOfBox(box)])));
}

/** What other publishers released for the disaster of an event: events that share ground with it and whose time overlaps. Publishers name one disaster differently, so words alone can miss these. */
export function otherReleases(event: DisasterEvent, events: Events): DisasterEvent[] {
  const { from: begins = '', to: ends = '' } = eventSpan(event);
  const others = events.filter((other) => {
    const { from = '', to = '' } = eventSpan(other);
    return other.publisher !== event.publisher && from <= ends && begins <= to;
  });
  const touching = event.areas.map((bbox) => new Set(eventsTouching({ bbox }, others)));
  return others.filter((other) => touching.some((found) => found.has(other)));
}

// --- Reading the catalogs ---

/** All events of a publisher. One that lists none counts as unreadable, so that an empty answer never replaces a good copy. */
async function readPublisher(
  publisher: Publisher,
  signal: AbortSignal,
  ctx: Context,
): Promise<DisasterEvent[]> {
  const stop = new AbortController();
  using budget = startCallBudget(AbortSignal.any([signal, stop.signal]), PUBLISHER_MS);
  try {
    const events = await READERS[publisher](budget, ctx);
    if (events.length > 0) return events;
    throw serviceUnavailable(`The catalog of ${publisher} lists no events.`);
  } catch (error) {
    signal.throwIfAborted();
    if (!budget.expired && !(error instanceof McpError)) throw error;
    const retryAfter = retryAfterOf(error);
    throw serviceUnavailable(
      `The disaster catalog of ${publisher} could not be read.`,
      { reason: 'source_unavailable', ...(retryAfter !== undefined && { retryAfter }) },
      { cause: error },
    );
  } finally {
    // One failed document ends the reading of the others.
    stop.abort();
  }
}

/** Events of a catalog whose documents carry the boxes and dates of their images. The links of one kind count the images. */
async function readCollections(
  publisher: Publisher,
  catalogUrl: string,
  imageLink: 'item' | 'child',
  budget: CallBudget,
  ctx: Context,
): Promise<DisasterEvent[]> {
  const documents = await readDocuments(catalogUrl, budget, ctx);
  return documents.map(({ document, url }) => {
    const { extent, links = [] } = document;
    // The first box holds all the others.
    const [whole, ...single] = extent?.spatial?.bbox ?? [];
    return toEvent({
      publisher,
      url,
      document,
      boxes: (single.length > 0 ? single : [whole]).filter((one) => one !== undefined),
      days: extent?.temporal?.interval[0]?.map(dayOf) ?? [],
      eventDate: dayOf(document['odp:event_date']),
      imageCount: links.filter(({ rel }) => rel === imageLink).length,
    });
  });
}

/** Events of Planet: the text from its own catalog, and boxes, dates, and counts from the scenes HOT lists. */
async function readPlanet(budget: CallBudget, ctx: Context): Promise<DisasterEvent[]> {
  const [documents, scenes] = await Promise.all([
    readDocuments(API_URLS.planetEvents, budget, ctx),
    readPlanetScenes(budget, ctx),
  ]);
  return documents.map(({ document, url }) => {
    // Titles differ between the two catalogs at times. The folder of the files does not.
    const folder = new URL('.', url).href;
    const own = scenes.filter(({ assets }) => assets.visual.href.startsWith(folder));
    return toEvent({
      publisher: 'planet',
      url,
      document,
      boxes: own.flatMap(({ bbox }) => (bbox ? [bbox] : [])),
      days: own.flatMap(({ properties: { datetime, end_datetime, start_datetime } }) => [
        dayOf(start_datetime ?? datetime),
        dayOf(end_datetime ?? datetime),
      ]),
      imageCount: new Set(own.map(({ id, properties }) => properties['pl:strip_id'] ?? id)).size,
    });
  });
}

/** Every document a catalog lists as its child. One that is gone or is no catalog document is left out, and a failure of the service fails the whole list, so that no event goes missing unseen. */
async function readDocuments(
  catalogUrl: string,
  budget: CallBudget,
  ctx: Context,
): Promise<{ document: EventDocument; url: string }[]> {
  const read = (url: string) =>
    getJson(upstreamFor(url), { url, kind: 'search' }, DocumentSchema, budget, ctx);

  const { links = [] } = await read(catalogUrl);
  const urls = links.flatMap(({ href, rel }) =>
    rel === 'child' && href ? (URL.parse(href, catalogUrl)?.href ?? []) : [],
  );
  const documents = await mapSideBySide(urls, async (url) => {
    try {
      return { url, document: await read(url) };
    } catch (error) {
      if (!(error instanceof McpError) || error.code !== JsonRpcErrorCode.InternalError) {
        throw error;
      }
      ctx.log.warning('A disaster event was left out, because its document cannot be read', {
        url,
        error,
      });
      return;
    }
  });
  return documents.filter((one) => one !== undefined);
}

/** Every scene of Planet's releases that HOT lists. An empty answer fails: HOT gives one for a collection it does not know. */
async function readPlanetScenes(budget: CallBudget, ctx: Context): Promise<PlanetScene[]> {
  const scenes: PlanetScene[] = [];
  let read = 0;
  let token: string | undefined;
  do {
    const query = new URLSearchParams({
      collections: SOURCES.planet.collection,
      sortby: '-datetime',
      fields: SCENE_FIELDS.join(','),
      limit: String(SCENES_PER_PAGE),
      ...(token && { token }),
    });
    const page = await getJson(
      upstreamFor(API_URLS.hotSearch),
      { url: `${API_URLS.hotSearch}?${query}`, kind: 'search' },
      ScenePageSchema,
      budget,
      ctx,
    );
    scenes.push(...page.features.filter((scene) => scene !== undefined));
    read += page.features.length;
    const next = page.links?.find(({ rel }) => rel === 'next')?.href;
    token = (next && URL.parse(next)?.searchParams.get('token')) || undefined;
  } while (token && read < LIMITS.searchRecords);
  if (scenes.length === 0) throw serviceUnavailable('HOT lists no scene of Planet.');
  return scenes;
}

/** Runs `work` for every entry, as many at once as a host accepts. Waiting here instead of in the queue of the host keeps the time limit of a request for the request itself. */
async function mapSideBySide<T, R>(
  entries: readonly T[],
  work: (entry: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  const queue = entries.entries();
  const worker = async () => {
    for (const [index, entry] of queue) results[index] = await work(entry);
  };
  await Promise.all(Array.from({ length: LIMITS.requestsPerHost }, worker));
  return results;
}

// --- Events ---

function toEvent(facts: EventFacts): DisasterEvent {
  const { boxes, document, eventDate, imageCount, publisher, url } = facts;
  const { id } = document;
  const days = facts.days.filter((day) => day !== undefined).sort();
  const [first] = days;
  const last = days.at(-1);
  const years = new Set([first, last].map((day) => day?.slice(0, 4)));
  const description = cleanText(document.description);
  const declared = document.license ?? document.links?.find(({ rel }) => rel === 'license')?.title;
  const license = cleanText(declared) ?? SOURCE_LICENSES[publisher];
  return {
    eventId: `${publisher}/${id}`,
    name: eventName(document.title, id),
    publisher,
    areas: photographedAreas(boxes),
    license,
    nonCommercial: isNonCommercial(license),
    // Without a year the line reads "©  Planet Labs PBC", with two spaces.
    credit: sceneCredit(publisher, { year: [...years].join('-') }).replace(/ {2,}/g, ' '),
    catalogUrl: url,
    ...(description && { description }),
    ...(eventDate && { eventDate }),
    ...(first && { firstImageDate: first }),
    ...(last && { lastImageDate: last }),
    ...(imageCount > 0 && { imageCount }),
  };
}

/** Latest image first. Events without a date come last, and those of one day in order of their ID. */
function latestFirst(a: DisasterEvent, b: DisasterEvent): number {
  const [dayA = '', dayB = ''] = [a.lastImageDate, b.lastImageDate];
  if (dayA !== dayB) return dayA < dayB ? 1 : -1;
  return a.eventId < b.eventId ? -1 : 1;
}

/** The first ten characters when they are a day. Some publishers write a time after it that no parser reads, such as `2026-04-24:T00.00.00Z`. */
function dayOf(time: string | undefined): string | undefined {
  const day = time?.slice(0, 10) ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
  const parsed = new Date(`${day}T00:00:00Z`);
  // Some engines turn February 31 into March 3.
  const isReal = !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(day);
  return isReal ? day : undefined;
}

function retryAfterOf(error: unknown): number | undefined {
  const seconds = error instanceof McpError ? error.data?.retryAfter : undefined;
  return typeof seconds === 'number' ? seconds : undefined;
}

// --- Boxes ---

/** The boxes with overlapping ones joined, largest first. Every side fits the largest area a tool accepts: a longer box is cut, and two are joined only when the box around both still fits. */
function photographedAreas(boxes: readonly Bbox[]): Bbox[] {
  const [reference] = boxes;
  if (!reference) return [];
  // Next to the 180° meridian all longitudes run on from the first box, so that boxes on its two sides can be joined.
  const pieces = boxes.map((box) => unwrapped(box, reference[0])).flatMap(cutToFit);

  const waiting = pieces.sort(largestFirst);
  const joined: Bbox[] = [];
  for (let next = waiting.shift(); next; next = waiting.shift()) {
    const box = next;
    const at = joined.findIndex((other) => overlap(other, box) && fits(around(other, box)));
    const [partner] = at < 0 ? [] : joined.splice(at, 1);
    // The joined box can overlap one that was too far from both.
    if (partner) waiting.unshift(around(partner, box));
    else joined.push(box);
  }
  return joined.sort(largestFirst).map(([west, south, east, north]) => {
    const [from, to] = [turned(west), turned(east)];
    // An edge on the meridian itself takes the sign of the side the box lies on.
    return [from === 180 ? -180 : from, south, to === -180 ? 180 : to, north];
  });
}

/** The box in equal parts, along each side that is too long. */
function cutToFit(box: Bbox): Bbox[] {
  if (fits(box)) return [box];
  const [west, south, east, north] = box;
  const { heightKm, widthKm } = boxSidesKm(box);
  const parts = Math.ceil(Math.max(heightKm, widthKm) / LIMITS.maxSideKm);
  return Array.from({ length: parts }, (_, index): Bbox => {
    const [from, to] = [index / parts, (index + 1) / parts];
    return widthKm > heightKm
      ? rounded([west + from * (east - west), south, west + to * (east - west), north])
      : rounded([west, south + from * (north - south), east, south + to * (north - south)]);
    // A part nearer to the equator is wider than the whole was at its middle.
  }).flatMap(cutToFit);
}

function fits(box: Bbox): boolean {
  const { heightKm, widthKm } = boxSidesKm(box);
  return Math.max(heightKm, widthKm) <= LIMITS.maxSideKm;
}

/** Touching edges count. */
function overlap(a: Bbox, b: Bbox): boolean {
  return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
}

function around(a: Bbox, b: Bbox): Bbox {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

function largestFirst(a: Bbox, b: Bbox): number {
  return boxAreaKm2(b) - boxAreaKm2(a);
}

/** The box with east above west, in the turn of the globe where its west edge is nearest to a longitude. */
function unwrapped([west, south, east, north]: Bbox, longitude: number): Bbox {
  const turn = 360 * Math.round((longitude - west) / 360);
  return rounded([west + turn, south, (east < west ? east + 360 : east) + turn, north]);
}

/** The same longitude from -180 to 180. */
function turned(longitude: number): number {
  return Math.abs(longitude) > 180
    ? sixDecimals(longitude - 360 * Math.sign(longitude))
    : longitude;
}

function rounded([west, south, east, north]: Bbox): Bbox {
  return [sixDecimals(west), sixDecimals(south), sixDecimals(east), sixDecimals(north)];
}

function sixDecimals(degrees: number): number {
  return Number(degrees.toFixed(6));
}
