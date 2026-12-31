/**
 * @fileoverview Lists the passes that exist: searches both catalogs, groups their records into passes, rebuilds a pass from its ID, and lists its files.
 * @module services/catalog/catalog-service
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { recordsOf, SOURCE_FIELDS } from '@/services/catalog/catalog-records.js';
import {
  namedOriginals,
  type Original,
  originalOf,
  publishersOfCopies,
} from '@/services/catalog/oam-copies.js';
import { PASS_GAP_MS, passDay, passesFrom } from '@/services/catalog/pass-grouping.js';
import { positionsIn, weightOf } from '@/services/catalog/record-weight.js';
import { parseSceneId, type SceneReference } from '@/services/catalog/scene-id.js';
import { searchBoxes, touchesArea } from '@/services/geo/footprint.js';
import { listFlights } from '@/services/noaa/flight-catalog.js';
import {
  API_URLS,
  LIMITS,
  PUBLISHERS,
  SCENE_SOURCES,
  SOURCES,
} from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import { SharedCache } from '@/services/shared/cache.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import { withEarthSearchFallback } from '@/services/shared/earth-search-switch.js';
import { failureReason } from '@/services/shared/http.js';
import { collectionLicense, type StacItem, searchStac } from '@/services/shared/stac-client.js';
import { addDays, DAY_MS, dayOf, MINUTE_MS, today, wholeSeconds } from '@/services/shared/time.js';
import type {
  CatalogRecord,
  CatalogService,
  DateWindow,
  Pass,
  PassSearch,
  ResolvedArea,
  SceneFile,
  SceneSource,
  ServedBy,
} from '@/services/types.js';

/** Records read to find the newest or the first pass of a source that passes every few days. No pass over the largest area holds as many. */
const ONE_PASS_RECORDS = 100;

const HOT_PUBLISHERS = PUBLISHERS.filter(
  (source) => SOURCES[source].catalog === 'hot_openaerialmap',
);

/** Positions of outlines worked on before other work gets a turn. */
const POSITIONS_AT_A_TIME = 2000;

/** Records of one search. */
interface Found {
  /** First UTC day the records are complete from, when the search stopped at the cap. */
  readonly completeBackTo?: string;
  /** Text that seems to name an original, by record ID. Filled for OpenAerialMap. */
  readonly named: ReadonlyMap<string, string>;
  readonly records: readonly CatalogRecord[];
}

/** What to ask one catalog for. */
interface Request {
  readonly itemId?: string;
  readonly maxItems?: number;
  /** Reads the oldest records first. */
  readonly oldestFirst?: boolean;
  /** Sources of one catalog that one request lists together. */
  readonly sources: readonly SceneSource[];
  readonly window?: DateWindow;
}

/** Passes of one request. */
interface Listing {
  readonly completeBackTo?: string;
  readonly copies?: ReadonlyMap<SceneSource, number>;
  /** A cached flight index is available, but its refresh failed. */
  readonly incomplete?: boolean;
  readonly passes: readonly Pass[];
}

/** Lists passes from Planetary Computer and HOT, and Sentinel-2 from Earth Search while Planetary Computer does not answer. */
export class StacCatalogService implements CatalogService {
  readonly #searches = new SharedCache<Found>({
    maxAgeMs: 10 * MINUTE_MS,
    maxEntries: 200,
    weight: { of: ({ records }) => weightOf(records), total: 50_000 },
  });
  /** License of the OpenAerialMap collection. Empty text stands for none declared. */
  readonly #license = new SharedCache<string>({ maxAgeMs: DAY_MS, maxEntries: 1 });

  /**
   * Passes over the area, each whole: a pass found here equals the one `byId` rebuilds.
   *
   * A pass belongs to a window when it was taken inside it from its first day to its last. An image put together from days before and after a window's edge is in neither side, so it never stands for the ground on one side of an event. A window with `partly` takes it.
   */
  async search(
    area: ResolvedArea,
    windows: ReadonlyMap<SceneSource, DateWindow>,
    budget: CallBudget,
    ctx: Context,
  ): Promise<PassSearch> {
    const requests = requestsFor(windows);
    const outcomes = await Promise.allSettled(
      requests.map((request) => this.#list(request, area, budget, ctx)),
    );
    const failed: SceneSource[] = [];
    const passes: Pass[] = [];
    const copies = new Map<SceneSource, number>();
    let completeBackTo: string | undefined;
    let failure: unknown;
    for (const [index, outcome] of outcomes.entries()) {
      if (outcome.status === 'rejected') {
        // Anything but a source that is down, such as the end of the call, concerns the whole search.
        if (failureReason(outcome.reason) !== 'source_unavailable') throw outcome.reason;
        failure ??= outcome.reason;
        failed.push(...(requests[index]?.sources ?? []));
        continue;
      }
      const { value } = outcome;
      if (value.incomplete) failed.push(...(requests[index]?.sources ?? []));
      passes.push(...value.passes);
      for (const [publisher, count] of value.copies ?? []) copies.set(publisher, count);
      if (value.completeBackTo && value.completeBackTo > (completeBackTo ?? '')) {
        completeBackTo = value.completeBackTo;
      }
    }
    if (failure && outcomes.every((outcome) => outcome.status === 'rejected')) throw failure;
    return {
      passes: passes.sort(newestFirst),
      failed,
      copies,
      ...(completeBackTo && { completeBackTo }),
    };
  }

  async byId(
    sceneId: string,
    area: ResolvedArea,
    budget: CallBudget,
    ctx: Context,
  ): Promise<Pass | undefined> {
    const reference = parseSceneId(sceneId);
    if (!reference) return;
    const { passes, incomplete } = await this.#list(requestById(reference), area, budget, ctx);
    const pass = passes.find((pass) => pass.sceneId === reference.sceneId);
    if (!pass && incomplete) throw unavailableFlights();
    return pass;
  }

  /**
   * Newest pass of every source that has one over the area, up to today.
   * @throws `source_unavailable` when any source failed, because the answer would then pass for complete
   */
  async latestBySource(
    area: ResolvedArea,
    budget: CallBudget,
    ctx: Context,
  ): Promise<Map<SceneSource, Pass>> {
    const window = { to: today() };
    const requests = requestsFor(new Map(SCENE_SOURCES.map((source) => [source, window])));
    const listings = await Promise.all(
      requests.map((request) => {
        const isRegular = request.sources.every((source) => SOURCES[source].kind === 'regular');
        const newest = isRegular ? { ...request, maxItems: ONE_PASS_RECORDS } : request;
        return this.#list(newest, area, budget, ctx);
      }),
    );
    if (listings.some((listing) => listing.incomplete)) throw unavailableFlights();
    const passes = listings.flatMap((listing) => listing.passes).sort(newestFirst);
    return new Map(
      SCENE_SOURCES.flatMap((source): [SceneSource, Pass][] => {
        const newest = passes.find((pass) => pass.source === source);
        return newest ? [[source, newest]] : [];
      }),
    );
  }

  async firstAfter(
    source: SceneSource,
    day: string,
    area: ResolvedArea,
    budget: CallBudget,
    ctx: Context,
  ): Promise<Pass | undefined> {
    const request: Request = {
      sources: [source],
      window: { from: addDays(day, 1), to: today() },
      maxItems: ONE_PASS_RECORDS,
      oldestFirst: true,
    };
    if (source === 'noaa')
      return (await this.#list(request, area, budget, ctx)).passes.toSorted(newestFirst).at(-1);
    const search = () => this.#find(request, area, budget, ctx);
    const found = await (source === 'sentinel-2'
      ? withEarthSearchFallback(search, noOldestFirst)
      : search());
    const { passes } = await listingOf(found, request, area, budget);
    return passes.toSorted(newestFirst).at(-1);
  }

  async lastBefore(
    source: SceneSource,
    day: string,
    area: ResolvedArea,
    budget: CallBudget,
    ctx: Context,
  ): Promise<Pass | undefined> {
    const request = {
      sources: [source],
      window: { to: addDays(day, -1) },
      maxItems: ONE_PASS_RECORDS,
    };
    const { passes } = await this.#list(request, area, budget, ctx);
    return passes.toSorted(newestFirst)[0];
  }

  files({ records, servedBy }: Pass): SceneFile[] {
    return records.flatMap(({ assets, id, takenAt }) =>
      Array.from(assets, ([asset, file]) => ({
        asset,
        ...file,
        tile: id,
        takenAt: servedBy === 'noaa' ? dayOf(takenAt) : wholeSeconds(takenAt),
        ...(servedBy === 'planetary_computer' && {
          openWith: `${API_URLS.planetaryComputerSign}?href=${encodeURIComponent(file.url)}`,
        }),
      })),
    );
  }

  /** The passes one request finds. */
  #list(request: Request, area: ResolvedArea, budget: CallBudget, ctx: Context): Promise<Listing> {
    const [source] = request.sources;
    if (source === 'noaa') return listFlights(area, request, budget, ctx);
    const onItsCatalog = async () => {
      const found = await this.#find(request, area, budget, ctx);
      const listing = await listingOf(found, request, area, budget);
      return source === 'openaerialmap' && !request.itemId
        ? await this.#withoutCopies(listing, found, area, budget, ctx)
        : listing;
    };
    if (source !== 'sentinel-2') return onItsCatalog();
    return withEarthSearchFallback(onItsCatalog, async () => {
      const found = await this.#findOnEarthSearch(request, area, budget, ctx);
      return await listingOf(found, request, area, budget, 'earth_search');
    });
  }

  /** Records of a request, from every box it takes to search the area. */
  #find(request: Request, area: ResolvedArea, budget: CallBudget, ctx: Context): Promise<Found> {
    const { itemId, oldestFirst, sources } = request;
    // Photographs of one flight year can be months apart, so NAIP is always read over all its years.
    const window = sources.includes('naip') ? { to: today() } : request.window;
    const boxes = searchBoxes(area);
    const [facts] = sources.map((source) => SOURCES[source]);
    if (!facts || facts.catalog === 'noaa') throw new Error('A STAC request needs a STAC source.');
    // Each box has the whole cap: an outline lies in one of the two, however the catalog writes its longitudes.
    const maxItems = request.maxItems ?? LIMITS.searchRecords;
    const search = {
      catalog: facts.catalog,
      collections: sources.map((source) => SOURCES[source].collection),
      fields: [...new Set(sources.flatMap((source) => SOURCE_FIELDS[source]))],
      maxItems,
      ...(window && { interval: intervalOf(window) }),
      ...(itemId && { ids: [itemId] }),
      ...(oldestFirst && { oldestFirst }),
    };
    return this.#searches.getOrLoad(
      JSON.stringify([search.collections, search.interval, itemId, maxItems, oldestFirst, boxes]),
      budget,
      async (shared) => {
        const readsLicense = sources.includes('openaerialmap');
        const [license, ...answers] = await Promise.all([
          readsLicense ? this.#openAerialMapLicense(shared, ctx) : undefined,
          ...boxes.map((box) => searchStac({ ...search, box }, shared, ctx)),
        ]);
        const items = distinctItems(answers.flatMap((answer) => answer.items));
        const stoppedAt = answers
          .flatMap((answer) => answer.stoppedAt ?? [])
          .sort()
          .at(-1);
        return {
          records: recordsOf(items, license || undefined),
          named: readsLicense ? namedOriginals(items) : new Map(),
          // The day the search stopped in may lack records, so the answer is whole from the next one.
          ...(stoppedAt && { completeBackTo: addDays(dayOf(stoppedAt), 1) }),
        };
      },
    );
  }

  /** Sentinel-2 records of a request from the second service. Its times are those of the tiles, which can fall on the day after the sensing run began. */
  #findOnEarthSearch(
    { maxItems, window = { to: today() } }: Request,
    area: ResolvedArea,
    budget: CallBudget,
    ctx: Context,
  ): Promise<Found> {
    const from = maxItems ? addDays(window.to, -LIMITS.defaultListDays) : window.from;
    const wider = { to: addDays(window.to, 1), ...(from && { from }) };
    return this.#searches.getOrLoad(
      JSON.stringify(['earth_search', wider, area.parts]),
      budget,
      async (shared) => ({
        ...(await getServices().fallback.search(area, wider, shared, ctx)),
        named: new Map(),
      }),
    );
  }

  /** Takes out the uploads whose original the publishers' own collections hold over this area, whatever its date. */
  async #withoutCopies(
    listing: Listing,
    { named }: Found,
    area: ResolvedArea,
    budget: CallBudget,
    ctx: Context,
  ): Promise<Listing> {
    if (!listing.passes.some(({ records }) => records.some(({ id }) => named.has(id)))) {
      return listing;
    }
    const releases = { sources: HOT_PUBLISHERS, window: { to: today() } };
    const { records } = await this.#find(releases, area, budget, ctx);
    const originals = HOT_PUBLISHERS.flatMap((publisher): Original[] =>
      records
        .filter(({ collection }) => collection === SOURCES[publisher].collection)
        .map((record) => originalOf(publisher, record)),
    );
    const publishers = publishersOfCopies(named, originals);
    const publisherOf = ({ records: [upload] }: Pass) => publishers.get(upload?.id ?? '');
    const copies = new Map<SceneSource, number>();
    for (const pass of listing.passes) {
      const publisher = publisherOf(pass);
      if (publisher) copies.set(publisher, (copies.get(publisher) ?? 0) + 1);
    }
    return { ...listing, copies, passes: listing.passes.filter((pass) => !publisherOf(pass)) };
  }

  #openAerialMapLicense(budget: CallBudget, ctx: Context): Promise<string> {
    const { collection } = SOURCES.openaerialmap;
    return this.#license.getOrLoad(
      collection,
      budget,
      async (shared) => (await collectionLicense(collection, shared, ctx)) ?? '',
    );
  }
}

/**
 * One request per source, with the publishers of disaster releases together when they share a window. OpenAerialMap is asked for alone: telling its copies takes the publishers' list on its own.
 */
function requestsFor(windows: ReadonlyMap<SceneSource, DateWindow>): Request[] {
  const requests = new Map<string, { sources: SceneSource[]; window: DateWindow }>();
  for (const [source, window] of windows) {
    const group = HOT_PUBLISHERS.some((publisher) => publisher === source) ? 'releases' : source;
    const key = `${group} ${window.from} ${window.to} ${window.partly}`;
    const request = requests.get(key);
    if (request) request.sources.push(source);
    else requests.set(key, { sources: [source], window });
  }
  return [...requests.values()].map(({ sources, window }) => ({
    sources: SCENE_SOURCES.filter((source) => sources.includes(source)),
    window,
  }));
}

/** The request that finds one pass whole. Sources that hold few images of a place are searched over all their dates. */
function requestById({ day, itemId, source }: SceneReference): Request {
  if (itemId) return { sources: [source], itemId };
  return { sources: [source], window: day ? { from: day, to: day } : { to: today() } };
}

/**
 * The passes of a request among the records found. A long list gives way to other work, also when its records came from the cache.
 * @throws the budget's abort reason when the call ends meanwhile
 */
async function listingOf(
  { completeBackTo, records }: Found,
  { itemId, sources, window }: Request,
  area: ResolvedArea,
  budget: CallBudget,
  servedBy?: ServedBy,
): Promise<Listing> {
  const touches = touchesArea(area);
  const touching: CatalogRecord[] = [];
  for await (const record of inTurns(records, positionsIn, budget)) {
    if (touches(record.footprint)) touching.push(record);
  }
  const passes: Pass[] = [];
  for (const source of sources) {
    const { catalog, collection } = SOURCES[source];
    const own = touching.filter(
      (record) => servedBy === 'earth_search' || record.collection === collection,
    );
    const grouped = passesFrom(own, source, servedBy ?? catalog, area);
    const sizeOf = (pass: Pass) => pass.records.reduce((sum, one) => sum + positionsIn(one), 0);
    for await (const pass of inTurns(grouped, sizeOf, budget)) {
      const isAsked = itemId || !window || isWithin(pass, window);
      if (isAsked && (!completeBackTo || passDay(pass) >= completeBackTo)) passes.push(pass);
    }
  }
  return { passes, ...(completeBackTo && { completeBackTo }) };
}

/** The entries one by one. Other work gets a turn each time `POSITIONS_AT_A_TIME` positions were passed. */
async function* inTurns<T>(
  entries: Iterable<T>,
  sizeOf: (entry: T) => number,
  budget: CallBudget,
): AsyncGenerator<T, void> {
  let positions = 0;
  for (const entry of entries) {
    yield entry;
    positions += sizeOf(entry);
    if (positions < POSITIONS_AT_A_TIME) continue;
    positions = 0;
    await new Promise((resolve) => setImmediate(resolve));
    // Reading the time left fires a clock that is due.
    budget.remainingMs();
    budget.signal.throwIfAborted();
  }
}

/** Passes of a regular source last seconds and go by the day in their ID. The others can span days, all of which must lie in the window unless it takes them `partly`. */
function isWithin(pass: Pass, { from, partly, to }: DateWindow): boolean {
  const first = passDay(pass);
  const spans = SOURCES[pass.source].kind === 'occasional' && pass.takenUntil;
  // An end after today is a slip of the uploader, and the image exists.
  const last = (spans && [dayOf(spans), today()].sort()[0]) || first;
  const [mustFollowStart, mustPrecedeEnd] = partly ? [last, first] : [first, last];
  return (!from || mustFollowStart >= from) && mustPrecedeEnd <= to;
}

/** In place of a search on Earth Search, which lists the newest records first. The first pass stays unknown while Planetary Computer is not asked for Sentinel-2. */
function noOldestFirst(): never {
  throw serviceUnavailable(
    'Planetary Computer did not answer, and Earth Search cannot search from the oldest record on.',
    { reason: 'source_unavailable' },
  );
}

/** The window as the catalogs take it, wider by the length of a pass, so that one over midnight at its edge is found whole. */
function intervalOf({ from, to }: DateWindow): string {
  const start = from ? timeOf(Date.parse(from) - PASS_GAP_MS) : '..';
  return `${start}/${timeOf(Date.parse(to) + DAY_MS + PASS_GAP_MS)}`;
}

/** Two boxes can list one item twice. */
function distinctItems(items: readonly StacItem[]): StacItem[] {
  return [...new Map(items.map((item) => [`${item.collection}/${item.id}`, item])).values()];
}

function unavailableFlights() {
  return serviceUnavailable('The NOAA flight index could not be refreshed. Try again later.', {
    reason: 'source_unavailable',
  });
}

function newestFirst(a: Pass, b: Pass): number {
  if (a.takenAt !== b.takenAt) return a.takenAt < b.takenAt ? 1 : -1;
  return a.sceneId < b.sceneId ? -1 : 1;
}

function timeOf(timeMs: number): string {
  return new Date(timeMs).toISOString();
}
