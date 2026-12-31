/**
 * @fileoverview Disaster releases from the publishers' catalogs and the NOAA flight index.
 * @module services/disasters/disaster-index
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { runDetached } from '@cyanheads/mcp-ts-core/utils';
import { eventSpan } from '@/services/disasters/event-dates.js';
import { eventName } from '@/services/disasters/event-text.js';
import { photographedAreas } from '@/services/disasters/photographed-areas.js';
import { roundBox } from '@/services/geo/box.js';
import { boxPolygon, ringOfBox, touchesArea } from '@/services/geo/footprint.js';
import { noaaEvents } from '@/services/noaa/flight-catalog.js';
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
import {
  type CallBudget,
  startCallBudget,
  throwIfCancelled,
} from '@/services/shared/call-budget.js';
import { failureReason, getJson, upstreamFor } from '@/services/shared/http.js';
import { nextToken } from '@/services/shared/stac-client.js';
import { cleanLine, cleanText, compareText } from '@/services/shared/text.js';
import { DAY_MS, isDay, MINUTE_MS } from '@/services/shared/time.js';
import type {
  Bbox,
  DisasterEvent,
  DisasterIndex,
  ImagesSearchable,
  MissingRelease,
  Publisher,
  ResolvedArea,
} from '@/services/types.js';

const KEPT_MS = DAY_MS;
/** Time from a failed refresh, or from the start of one, to the next. */
const RETRY_MS = 10 * MINUTE_MS;
/** Time to read all documents of one publisher. It leaves a call half of its own time when a publisher is slow. */
const PUBLISHER_MS = 25_000;
/** Scenes that one search of the HOT catalog returns. */
const SCENES_PER_PAGE = 1000;
/** Max concurrent Maxar availability probes against HOT, leaving slots on HOT's 6-slot pacer for live image searches. */
const MAXAR_CHECKS_AT_ONCE = 3;
/** Cached Maxar event-level availability entries. */
const MAX_MAXAR_EVENT_CACHE = 500;
/** Cached Maxar area-level availability entries. */
const MAX_MAXAR_AREA_CACHE = 1000;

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
  imagesSearchable?: ImagesSearchable | undefined;
  publisher: Publisher;
  url: string;
}

// Any field can be missing or of another type in some document. Such a field counts as not given.
const text = z.string().optional().catch(undefined);
const box = z.tuple([z.number(), z.number(), z.number(), z.number()]).optional().catch(undefined);

/** A catalog, or the document of one event. */
const DocumentSchema = z.object({
  id: z.string().transform(cleanLine).pipe(z.string()),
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

type HotScene = z.infer<typeof SceneSchema>;

const ScenePageSchema = z.object({
  /** A scene without an ID or a file belongs to no event, and does not fail the others. */
  features: z.array(SceneSchema.optional().catch(undefined)),
  links: z
    .array(z.object({ rel: text, href: text }))
    .optional()
    .catch(undefined),
});

/** Fields of `SceneSchema` for Vantor availability reads. A minus sign leaves out what comes unasked. */
const VANTOR_SCENE_FIELDS = [
  'id',
  'bbox',
  '-geometry',
  '-links',
  'assets.visual.href',
  'properties.datetime',
  'properties.start_datetime',
  'properties.end_datetime',
];

/** Fields of `SceneSchema` for Planet. */
const PLANET_SCENE_FIELDS = [...VANTOR_SCENE_FIELDS, 'properties.pl:strip_id'];

/** Fields of `SceneSchema` for Maxar lazy CQL2 probes. */
const MAXAR_PROBE_FIELDS = [
  'id',
  'bbox',
  'assets.visual.href',
  'properties.datetime',
  'properties.end_datetime',
];

const READERS: Readonly<
  Record<Exclude<Publisher, 'noaa'>, (budget: CallBudget, ctx: Context) => Promise<DisasterEvent[]>>
> = {
  vantor: (budget, ctx) => readCollections('vantor', API_URLS.vantorEvents, 'item', budget, ctx),
  maxar: (budget, ctx) => readCollections('maxar', API_URLS.maxarEvents, 'child', budget, ctx),
  planet: readPlanet,
};

/** Keeps copies of publisher catalogs for 24 hours. NOAA shares the same index with scene searches. */
export class PublisherDisasterIndex implements DisasterIndex {
  readonly #copies = new Map<Publisher, { dueAt: number; events: Events }>();
  /** Joins calls that wait for the same first copy. It holds nothing itself, because a copy outlives its due time. */
  readonly #firstReads = new SharedCache<Events>({ maxAgeMs: 0, maxEntries: PUBLISHERS.length });
  /** Vantor scenes in HOT, kept for 24 hours with background refresh; failures are never cached. */
  #vantorHotCopy: { dueAt: number; scenes: readonly HotScene[] } | undefined;
  /** Joins concurrent first reads of Vantor's HOT scenes; holds nothing after settling so failures are never cached. */
  readonly #vantorFirstRead = new SharedCache<readonly HotScene[]>({ maxAgeMs: 0, maxEntries: 1 });
  /** Verified Maxar event-level availability in HOT, cached for 24 hours; failures are never cached. */
  readonly #maxarEventStatus = new SharedCache<'all' | 'some' | 'none'>({
    maxAgeMs: KEPT_MS,
    maxEntries: MAX_MAXAR_EVENT_CACHE,
  });
  /** Verified presence of a Maxar event over one listed area box in HOT, cached for 24 hours; failures are never cached. */
  readonly #maxarAreaPresent = new SharedCache<boolean>({
    maxAgeMs: KEPT_MS,
    maxEntries: MAX_MAXAR_AREA_CACHE,
  });

  /**
   * Every event known, latest image first. Reads Vantor's 1-page HOT collection in parallel with the publisher catalogs.
   * @throws `source_unavailable` when every publisher is missing
   */
  async events(
    budget: CallBudget,
    ctx: Context,
  ): Promise<{ events: Events; missing: readonly Publisher[] }> {
    const [result, vantorHot] = await Promise.all([
      this.#readPublishers(PUBLISHERS, budget, ctx),
      this.#tryVantorHot(budget, ctx),
    ]);
    const events = result.events.map(
      (event): DisasterEvent =>
        event.publisher === 'vantor'
          ? { ...event, imagesSearchable: vantorHot ? vantorStatus(event, vantorHot) : 'unknown' }
          : event,
    );
    return { events, missing: result.missing };
  }

  /**
   * Events of the named publishers alone, without reading catalogs of publishers not asked for or probing HOT.
   * @throws `source_unavailable` when every asked publisher is missing
   */
  async eventsFor(
    publishers: readonly Publisher[],
    budget: CallBudget,
    ctx: Context,
  ): Promise<{ events: Events; missing: readonly Publisher[] }> {
    const unique = [...new Set(publishers)];
    if (unique.length === 0) return { events: [], missing: [] };
    return await this.#readPublishers(unique, budget, ctx);
  }

  /**
   * Resolves `imagesSearchable` for only the events given.
   * Planet reuses its already-read HOT scenes (0 extra requests), Vantor reuses its cached 1-page HOT read (or retries if it had failed), and Maxar probes lazily at concurrency ≤ 3.
   */
  async availabilityOf(
    events: readonly DisasterEvent[],
    budget: CallBudget,
    ctx: Context,
  ): Promise<ReadonlyMap<string, ImagesSearchable>> {
    const result = new Map<string, ImagesSearchable>();
    const vantorEvents = events.filter(({ publisher }) => publisher === 'vantor');
    const maxarEvents = events.filter(({ publisher }) => publisher === 'maxar');
    for (const event of events) {
      if (event.publisher === 'planet' || event.publisher === 'noaa') {
        result.set(event.eventId, event.imagesSearchable ?? 'unknown');
      }
    }
    const [vantorHot, maxarStatuses] = await Promise.all([
      vantorEvents.length > 0 ? this.#tryVantorHot(budget, ctx) : undefined,
      maxarEvents.length > 0
        ? mapSideBySide(
            maxarEvents,
            (event) => this.#maxarAvailability(event, budget, ctx),
            MAXAR_CHECKS_AT_ONCE,
          )
        : [],
    ]);
    for (const event of vantorEvents) {
      result.set(event.eventId, vantorHot ? vantorStatus(event, vantorHot) : 'unknown');
    }
    for (const [index, event] of maxarEvents.entries()) {
      result.set(event.eventId, maxarStatuses[index] ?? 'unknown');
    }
    return result;
  }

  /**
   * Listed events of `publishers` that cover `area` and are verified missing from HOT over a touching listed area.
   * Skips Planet (whose listed areas are derived from HOT), reads only the asked publishers' catalogs, and makes zero HOT availability requests when no listed event covers `area`.
   */
  async missingAt(
    area: Pick<ResolvedArea, 'bbox' | 'geometry'>,
    publishers: readonly Publisher[],
    budget: CallBudget,
    ctx: Context,
  ): Promise<readonly MissingRelease[]> {
    const checkable = [...new Set(publishers)].filter(
      (publisher) => publisher === 'maxar' || publisher === 'vantor',
    );
    if (checkable.length === 0) return [];
    let listedEvents: Events;
    try {
      ({ events: listedEvents } = await this.eventsFor(checkable, budget, ctx));
    } catch (error) {
      budget.signal.throwIfAborted();
      if (failureReason(error) !== 'source_unavailable') throw error;
      return [];
    }
    const touching = eventsTouching(area, listedEvents);
    if (touching.length === 0) return [];

    const touches = touchesArea(area);
    const hasVantor = touching.some(({ publisher }) => publisher === 'vantor');
    const vantorHot = hasVantor ? await this.#tryVantorHot(budget, ctx) : undefined;
    const missing: MissingRelease[] = [];

    for (const event of touching) {
      const touchingBoxes = event.areas.filter((areaBox) => touches([ringOfBox(areaBox)]));
      if (touchingBoxes.length === 0) continue;
      const isMissing =
        event.publisher === 'vantor'
          ? vantorHot !== undefined && isVantorMissingOnAreas(event, vantorHot, touchingBoxes)
          : event.publisher === 'maxar' &&
            (await this.#isMaxarMissingOnAreas(event, touchingBoxes, budget, ctx));
      if (isMissing) {
        missing.push({
          eventId: event.eventId,
          catalogUrl: event.catalogUrl,
          publisher: event.publisher,
        });
      }
    }
    return missing;
  }

  async #readPublishers(
    publishers: readonly Publisher[],
    budget: CallBudget,
    ctx: Context,
  ): Promise<{ events: Events; missing: readonly Publisher[] }> {
    const failures = new Map<Publisher, unknown>();
    const lists = await Promise.all(
      publishers.map(async (publisher) => {
        try {
          if (publisher === 'noaa') {
            const { events, incomplete } = await noaaEvents(budget, ctx);
            if (incomplete) failures.set(publisher, undefined);
            return events;
          }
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
    if (failures.size && lists.every((list) => !list.length)) {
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
      missing: publishers.filter((publisher) => failures.has(publisher)),
    };
  }

  async #tryVantorHot(budget: CallBudget, ctx: Context): Promise<readonly HotScene[] | undefined> {
    const copy = this.#vantorHotCopy;
    if (copy) {
      if (copy.dueAt <= Date.now()) {
        copy.dueAt = Date.now() + RETRY_MS;
        this.#refreshVantorHot(ctx);
      }
      return copy.scenes;
    }
    try {
      return await this.#vantorFirstRead.getOrLoad('vantor', budget, async (shared) => {
        const scenes = await readHotCollection(
          SOURCES.vantor.collection,
          VANTOR_SCENE_FIELDS,
          shared,
          ctx,
        );
        this.#vantorHotCopy = { scenes, dueAt: Date.now() + KEPT_MS };
        return scenes;
      });
    } catch (error) {
      throwIfCancelled(budget);
      if (!budget.expired && !(error instanceof McpError)) throw error;
      ctx.log.warning('Could not read Vantor availability from OpenAerialMap', { error });
      return;
    }
  }

  #refreshVantorHot(ctx: Context): void {
    const { signal } = new AbortController();
    runDetached(async () => {
      using budget = startCallBudget(signal, PUBLISHER_MS);
      return await readHotCollection(SOURCES.vantor.collection, VANTOR_SCENE_FIELDS, budget, ctx);
    }).then(
      (scenes) => {
        this.#vantorHotCopy = { scenes, dueAt: Date.now() + KEPT_MS };
      },
      (error: unknown) =>
        ctx.log.warning('Refreshing Vantor OpenAerialMap availability failed, keeping last copy', {
          error,
        }),
    );
  }

  async #maxarAvailability(
    event: DisasterEvent,
    budget: CallBudget,
    ctx: Context,
  ): Promise<ImagesSearchable> {
    const key = maxarEventKey(event);
    try {
      return await this.#maxarEventStatus.getOrLoad(key, budget, async (shared) => {
        const latest = await probeMaxarHot(event.catalogUrl, undefined, shared, ctx);
        if (!latest) return 'none';
        const hotLast = leadingDay(latest.properties.end_datetime ?? latest.properties.datetime);
        if (event.lastImageDate && hotLast && hotLast < event.lastImageDate) return 'some';
        return 'all';
      });
    } catch (error) {
      throwIfCancelled(budget);
      if (!budget.expired && !(error instanceof McpError)) throw error;
      ctx.log.warning('Could not verify Maxar availability in OpenAerialMap', {
        eventId: event.eventId,
        error,
      });
      return 'unknown';
    }
  }

  async #isMaxarMissingOnAreas(
    event: DisasterEvent,
    touchingBoxes: readonly Bbox[],
    budget: CallBudget,
    ctx: Context,
  ): Promise<boolean> {
    if (this.#maxarEventStatus.get(maxarEventKey(event)) === 'none') return true;
    const results = await mapSideBySide(
      touchingBoxes,
      (areaBox) => this.#isMaxarAreaPresent(event, areaBox, budget, ctx),
      MAXAR_CHECKS_AT_ONCE,
    );
    // Only a verified `false` marks the event missing; `undefined` (HOT failure) never claims missing.
    return results.some((present) => present === false);
  }

  async #isMaxarAreaPresent(
    event: DisasterEvent,
    areaBox: Bbox,
    budget: CallBudget,
    ctx: Context,
  ): Promise<boolean | undefined> {
    const key = `${event.eventId}\0${areaBox.join(',')}`;
    try {
      return await this.#maxarAreaPresent.getOrLoad(
        key,
        budget,
        async (shared) =>
          (await probeMaxarHot(event.catalogUrl, areaBox, shared, ctx)) !== undefined,
      );
    } catch (error) {
      throwIfCancelled(budget);
      if (!budget.expired && !(error instanceof McpError)) throw error;
      ctx.log.warning('Could not verify Maxar area availability in OpenAerialMap', {
        eventId: event.eventId,
        error,
      });
      return;
    }
  }

  async #eventsOf(
    publisher: Exclude<Publisher, 'noaa'>,
    budget: CallBudget,
    ctx: Context,
  ): Promise<Events> {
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
  #refresh(publisher: Exclude<Publisher, 'noaa'>, ctx: Context): void {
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
  publisher: Exclude<Publisher, 'noaa'>,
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
    const facts: EventFacts = {
      publisher,
      url,
      document,
      boxes: (single.length > 0 ? single : [whole]).filter((one) => one !== undefined),
      days: extent?.temporal?.interval[0]?.map(leadingDay) ?? [],
      eventDate: leadingDay(document['odp:event_date']),
      imageCount: countImageLinks(links, imageLink, url),
    };
    return toEvent(facts, ctx);
  });
}

/** Events of Planet: the text from its own catalog, and boxes, dates, and counts from the scenes HOT lists. */
async function readPlanet(budget: CallBudget, ctx: Context): Promise<DisasterEvent[]> {
  const [documents, scenes] = await Promise.all([
    readDocuments(API_URLS.planetEvents, budget, ctx),
    readHotCollection(SOURCES.planet.collection, PLANET_SCENE_FIELDS, budget, ctx),
  ]);
  return documents.map(({ document, url }) => {
    // Titles differ between the two catalogs at times. The folder of the files does not.
    const own = scenesInFolder(url, scenes) ?? [];
    const facts: EventFacts = {
      publisher: 'planet',
      url,
      document,
      boxes: own.flatMap(({ bbox }) => (bbox ? [bbox] : [])),
      days: own.flatMap(({ properties: { datetime, end_datetime, start_datetime } }) => [
        leadingDay(start_datetime ?? datetime),
        leadingDay(end_datetime ?? datetime),
      ]),
      imageCount: new Set(own.map(({ id, properties }) => properties['pl:strip_id'] ?? id)).size,
      imagesSearchable: own.length > 0 ? 'all' : 'none',
    };
    return toEvent(facts, ctx);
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

/** Every scene of a compact HOT collection (Planet or Vantor). An empty answer fails: HOT gives one for a collection it does not know. */
async function readHotCollection(
  collection: string,
  fields: readonly string[],
  budget: CallBudget,
  ctx: Context,
): Promise<HotScene[]> {
  const scenes: HotScene[] = [];
  let read = 0;
  let token: string | undefined;
  do {
    const query = new URLSearchParams({
      collections: collection,
      sortby: '-datetime',
      fields: fields.join(','),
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
    token = nextToken(page);
  } while (token && read < LIMITS.searchRecords);
  if (scenes.length === 0) throw serviceUnavailable(`HOT lists no scene of ${collection}.`);
  return scenes;
}

/**
 * Probes HOT for the newest Maxar scene in one event's folder (and optionally touching one listed area box) via CQL2 `like` + `limit: 1`.
 * Never full-scans `maxar-opendata`. Escapes `\`, `%`, `_` for SQL `LIKE` and verifies `assets.visual.href.startsWith(folder)` in JS.
 */
async function probeMaxarHot(
  catalogUrl: string,
  areaBox: Bbox | undefined,
  budget: CallBudget,
  ctx: Context,
): Promise<HotScene | undefined> {
  const folderUrl = URL.parse('.', catalogUrl);
  if (!folderUrl) return;
  const folder = folderUrl.href;
  const pattern = `%${escapeLike(folderUrl.pathname)}%`;
  const page = await getJson(
    upstreamFor(API_URLS.hotSearch),
    {
      url: API_URLS.hotSearch,
      kind: 'search',
      body: {
        collections: [SOURCES.maxar.collection],
        ...(areaBox && { intersects: areaGeometry(areaBox) }),
        'filter-lang': 'cql2-json',
        filter: {
          op: 'like',
          args: [{ property: 'assets.visual.href' }, pattern],
        },
        sortby: [{ field: 'datetime', direction: 'desc' }],
        fields: {
          include: MAXAR_PROBE_FIELDS,
          exclude: ['geometry', 'links'],
        },
        limit: 1,
      },
    },
    ScenePageSchema,
    budget,
    ctx,
  );
  return page.features.find(
    (scene): scene is HotScene => scene?.assets.visual.href.startsWith(folder) === true,
  );
}

/** Counts unique `item` or `child` links by normalized href so duplicate links in a catalog document are counted once. */
function countImageLinks(
  links: readonly { href?: string | undefined; rel?: string | undefined }[],
  imageLink: 'item' | 'child',
  baseUrl: string,
): number {
  const seen = new Set<string>();
  let withoutHref = 0;
  for (const { href, rel } of links) {
    if (rel !== imageLink) continue;
    if (!href) withoutHref++;
    else seen.add(URL.parse(href, baseUrl)?.href ?? href);
  }
  return seen.size + withoutHref;
}

/** Evaluates a Vantor event's availability against HOT's `vantor-opendata` items. */
function vantorStatus(
  event: DisasterEvent,
  hotScenes: readonly HotScene[],
): 'all' | 'some' | 'none' {
  const own = scenesInFolder(event.catalogUrl, hotScenes);
  if (!own || own.length === 0) return 'none';
  if (event.areas.some((areaBox) => !vantorAreaHasScene(own, areaBox))) return 'some';
  const hotLast = own
    .map(({ properties: { datetime, end_datetime } }) => leadingDay(end_datetime ?? datetime))
    .filter((day) => day !== undefined)
    .sort()
    .at(-1);
  const dateShort =
    event.lastImageDate !== undefined && hotLast !== undefined && hotLast < event.lastImageDate;
  return dateShort ? 'some' : 'all';
}

function isVantorMissingOnAreas(
  event: DisasterEvent,
  hotScenes: readonly HotScene[],
  touchingBoxes: readonly Bbox[],
): boolean {
  const own = scenesInFolder(event.catalogUrl, hotScenes);
  if (!own) return false;
  if (own.length === 0) return true;
  return touchingBoxes.some((areaBox) => !vantorAreaHasScene(own, areaBox));
}

function scenesInFolder(
  catalogUrl: string,
  hotScenes: readonly HotScene[],
): HotScene[] | undefined {
  const folder = URL.parse('.', catalogUrl)?.href;
  return folder
    ? hotScenes.filter(({ assets }) => assets.visual.href.startsWith(folder))
    : undefined;
}

function vantorAreaHasScene(own: readonly HotScene[], areaBox: Bbox): boolean {
  const touches = touchesArea({ bbox: areaBox });
  return own.some(({ bbox }) => bbox !== undefined && touches([ringOfBox(bbox)]));
}

function maxarEventKey({
  eventId,
  lastImageDate,
}: Pick<DisasterEvent, 'eventId' | 'lastImageDate'>): string {
  return `${eventId}\0${lastImageDate ?? ''}`;
}

/** Escapes SQL/CQL2 `LIKE` wildcards (`\`, `%`, `_`) so event IDs like `Iceland-Volcano_Eruption-Dec-2023` match literally. */
function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** Antimeridian-safe GeoJSON geometry for one listed area box. Splits boxes crossing 180° into a MultiPolygon at ±180°. */
function areaGeometry(box: Bbox) {
  const [west, south, east, north] = roundBox(box);
  if (west <= east) return { type: 'Polygon' as const, coordinates: boxPolygon(box) };
  return {
    type: 'MultiPolygon' as const,
    coordinates: [boxPolygon([west, south, 180, north]), boxPolygon([-180, south, east, north])],
  };
}

/** Runs `work` for every entry, at most `atOnce` concurrently. Waiting here instead of in the queue of the host keeps the time limit of a request for the request itself. */
async function mapSideBySide<T, R>(
  entries: readonly T[],
  work: (entry: T) => Promise<R>,
  atOnce: number = LIMITS.requestsPerHost,
): Promise<R[]> {
  const results: R[] = [];
  const queue = entries.entries();
  const worker = async () => {
    for (const [index, entry] of queue) results[index] = await work(entry);
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, entries.length) }, worker));
  return results;
}

// --- Events ---

function toEvent(facts: EventFacts, ctx: Context): DisasterEvent {
  const { boxes, document, eventDate, imageCount, imagesSearchable, publisher, url } = facts;
  const { id } = document;
  const eventId = `${publisher}/${id}`;
  const { areas, leftOut } = photographedAreas(boxes);
  if (leftOut > 0) {
    ctx.log.warning(
      'Boxes of a disaster event were left out: they are too long for an image, or too many',
      { eventId, leftOut },
    );
  }
  const days = facts.days.filter((day) => day !== undefined).sort();
  const [first] = days;
  const last = days.at(-1);
  const years = new Set([first, last].map((day) => day?.slice(0, 4)));
  const description = cleanText(document.description);
  const declared = document.license ?? document.links?.find(({ rel }) => rel === 'license')?.title;
  const license = cleanLine(declared) ?? SOURCE_LICENSES[publisher];
  return {
    eventId,
    name: eventName(document.title, id),
    publisher,
    areas,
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
    ...(imagesSearchable !== undefined && { imagesSearchable }),
  };
}

/** Latest image first. Events without a date come last, and those of one day in order of their ID. */
function latestFirst(a: DisasterEvent, b: DisasterEvent): number {
  const [dayA = '', dayB = ''] = [a.lastImageDate, b.lastImageDate];
  if (dayA !== dayB) return dayA < dayB ? 1 : -1;
  return compareText(a.eventId, b.eventId);
}

/** The first ten characters when they are a day. Some publishers write a time after it that no parser reads, such as `2026-04-24:T00.00.00Z`. */
function leadingDay(time: string | undefined): string | undefined {
  const day = time?.slice(0, 10) ?? '';
  return isDay(day) ? day : undefined;
}

function retryAfterOf(error: unknown): number | undefined {
  const seconds = error instanceof McpError ? error.data?.retryAfter : undefined;
  return typeof seconds === 'number' ? seconds : undefined;
}
