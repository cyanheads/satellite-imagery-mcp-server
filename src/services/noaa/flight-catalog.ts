/**
 * @fileoverview NOAA event and flight searches share one index of dated, tiled aerial photographs.
 * @module services/noaa/flight-catalog
 */
import type { Context } from '@cyanheads/mcp-ts-core';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { groupPasses } from '@/services/catalog/pass-grouping.js';
import { photographedAreas } from '@/services/disasters/photographed-areas.js';
import { boxesMeet } from '@/services/geo/box.js';
import { ringOfBox, touchesArea } from '@/services/geo/footprint.js';
import {
  discoverFlights,
  FIRST_YEAR,
  type Release,
  TILE_DEGREES,
  tilesOf,
} from '@/services/noaa/flight-index.js';
import snapshot from '@/services/noaa/flights.json' with { type: 'json' };
import {
  API_URLS,
  SOURCE_LICENSES,
  SOURCES,
  sceneCredit,
} from '@/services/reference/reference-tables.js';
import { SharedCache } from '@/services/shared/cache.js';
import { type CallBudget, startCallBudget } from '@/services/shared/call-budget.js';
import { type Upstream, upstreamFor } from '@/services/shared/http.js';
import { DAY_MS, dayFromStamp, MINUTE_MS } from '@/services/shared/time.js';
import type {
  Bbox,
  CatalogRecord,
  DateWindow,
  DisasterEvent,
  ResolvedArea,
} from '@/services/types.js';

interface Index {
  events: DisasterEvent[];
  incomplete: boolean;
  releases: readonly Release[];
}

/** Share refreshes between event and scene searches for the lifetime of the upstream connection pool. */
const indexes = new WeakMap<Upstream, FlightCache>();

function indexOf(budget: CallBudget, ctx: Context): Promise<Index> {
  const upstream = upstreamFor(API_URLS.noaaFiles);
  let cache = indexes.get(upstream);
  if (!cache) {
    cache = new FlightCache();
    indexes.set(upstream, cache);
  }
  return cache.read(budget, ctx);
}

/** Refresh once a day, or ten minutes after a failure, under one deadline shared by all waiting callers. */
class FlightCache {
  readonly #cache = new SharedCache<Index>({
    maxAgeMs: (index) => (index.incomplete ? 10 * MINUTE_MS : DAY_MS),
    maxEntries: 1,
  });
  #known: readonly Release[] = snapshot;

  read(budget: CallBudget, ctx: Context): Promise<Index> {
    budget.signal.throwIfAborted();
    return this.#cache.getOrLoad('flights', budget, (shared) => this.#refresh(shared.signal, ctx));
  }

  async #refresh(signal: AbortSignal, ctx: Context) {
    using refresh = startCallBudget(signal, 8_000);
    let incomplete: boolean;
    try {
      const result = await discoverFlights(this.#known, refresh, ctx);
      signal.throwIfAborted();
      this.#known = result.releases;
      incomplete = result.incomplete;
    } catch (error) {
      signal.throwIfAborted();
      if (!refresh.expired && !(error instanceof McpError)) throw error;
      incomplete = true;
    }
    return { releases: this.#known, incomplete, events: eventsOf(this.#known, incomplete) };
  }
}

/** Events and areas known from the catalog. A flight footprint can include transparent ground. */
export async function noaaEvents(
  budget: CallBudget,
  ctx: Context,
): Promise<{ events: DisasterEvent[]; incomplete: boolean }> {
  const { events, incomplete } = await indexOf(budget, ctx);
  return { events, incomplete };
}

function eventsOf(releases: readonly Release[], incomplete: boolean) {
  return releases.map(({ folder, days, flights }): DisasterEvent => {
    const year = Number(folder.slice(0, 4));
    const first = days[0],
      last = days.at(-1);
    // Bin actual tiles before joining. A flight can contain thousands, sometimes separated by hundreds of kilometres.
    const boxes = new Map<string, Bbox>();
    for (const flight of flights)
      for (const {
        bbox: [w, s, e, n],
      } of tilesOf(flight)) {
        const key = `${Math.floor(w * 2)} ${Math.floor(n * 2)}`;
        const [west, south, east, north] = boxes.get(key) ?? [w, s, e, n];
        boxes.set(key, [
          Math.min(w, west),
          Math.min(s, south),
          Math.max(e, east),
          Math.max(n, north),
        ]);
      }
    const { areas } = photographedAreas([...boxes.values()]);
    return {
      name: folder.slice(0, -1).replaceAll('_', ' '),
      eventId: `noaa/${folder.slice(0, -1)}`,
      releaseYear: year,
      publisher: 'noaa',
      catalogUrl: `${API_URLS.noaaFiles}/index.html#${folder}`,
      credit: sceneCredit('noaa', { year }),
      license: SOURCE_LICENSES.noaa,
      nonCommercial: false,
      areas,
      ...(first && { firstImageDate: first }),
      ...(last && { lastImageDate: last }),
      ...(flights.length && { imageCount: flights.length }),
      imagesSearchable:
        year < FIRST_YEAR ? 'none' : incomplete || !flights.length ? 'unknown' : 'all',
    };
  });
}

/** All named tiles meeting the area, grouped by the publisher's day and flight suffix. */
export async function listFlights(
  area: ResolvedArea,
  request: { itemId?: string; window?: DateWindow },
  budget: CallBudget,
  ctx: Context,
) {
  const { releases, incomplete } = await indexOf(budget, ctx);
  const records: CatalogRecord[] = [];
  const touches = touchesArea(area);
  for (const release of releases)
    for (const flight of release.flights) {
      const passId = flight.folder.slice(0, 9);
      if (request.itemId && request.itemId !== passId) continue;
      const takenAt = dayFromStamp(passId);
      if (request.window && (takenAt < (request.window.from ?? '') || takenAt > request.window.to))
        continue;
      const nativeM = Number(((TILE_DEGREES * 111_200) / flight.width).toPrecision(2));
      for (const { bbox, filename } of tilesOf(flight, area.bbox)) {
        if (!boxesMeet(area.bbox, bbox)) continue;
        const footprint = [ringOfBox(bbox)];
        if (!touches(footprint)) continue;
        const id = filename();
        const url = `${API_URLS.noaaFiles}/${release.folder}${flight.folder}${id}`;
        records.push({
          id,
          tile: id,
          bbox,
          footprint,
          passId,
          takenAt,
          nativeM,
          collection: SOURCES.noaa.collection,
          assets: new Map([
            ['visual', { url, mPerPx: nativeM, widthPx: flight.width, heightPx: flight.width }],
          ]),
        });
      }
    }
  return { passes: groupPasses(records, 'noaa', 'noaa', area), incomplete };
}
