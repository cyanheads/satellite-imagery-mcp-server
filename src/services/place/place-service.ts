/**
 * @fileoverview Looks places up by name in a Nominatim-compatible geocoder.
 * @module services/place/place-service
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { getServerConfig } from '@/config/server-config.js';
import { weightOf } from '@/services/catalog/record-weight.js';
import { footprintOf } from '@/services/geo/footprint.js';
import { boxSidesKm } from '@/services/geo/grid.js';
import { holdsName } from '@/services/place/place-choice.js';
import { LIMITS } from '@/services/reference/reference-tables.js';
import { SharedCache } from '@/services/shared/cache.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import { geocoderUpstream, getJson } from '@/services/shared/http.js';
import { cleanLine, normalizeText } from '@/services/shared/text.js';
import type { Bbox, PlaceMatch, PlaceService } from '@/services/types.js';

const MATCHES_ASKED = 5;
/** Largest distance in degrees between an outline and its simplified form. */
const OUTLINE_TOLERANCE = 0.05;
const NAMES_KEPT = 1000;
const HOUR_MS = 3_600_000;
const FOUND_MS = 30 * 24 * HOUR_MS;
const NOT_FOUND_MS = HOUR_MS;

/** Coordinates arrive as strings. An empty one would otherwise read as 0. */
const DegreesSchema = z.union([z.string().min(1), z.number()]).pipe(z.coerce.number());

const AnswerSchema = z.array(
  z.object({
    display_name: z.string(),
    importance: z.number(),
    /** Kind of place, such as city. Older servers leave it out. */
    addresstype: z.string().optional(),
    /** Value of the map tag, such as administrative. */
    type: z.string(),
    lat: DegreesSchema,
    lon: DegreesSchema,
    /** South, north, west, east. */
    boundingbox: z.tuple([DegreesSchema, DegreesSchema, DegreesSchema, DegreesSchema]),
    /** A point or a line for places without an outline, which counts as none. */
    geojson: z
      .object({ type: z.enum(['Polygon', 'MultiPolygon']), coordinates: z.array(z.unknown()) })
      .optional()
      .catch(undefined),
  }),
);

/** The geocoder of `IMAGERY_GEOCODER_URL`. A name is asked for once in 30 days, however it is typed, and one without a match once an hour. */
export class NominatimPlaceService implements PlaceService {
  readonly #names = new SharedCache<PlaceMatch[]>({
    maxEntries: NAMES_KEPT,
    maxAgeMs: (matches) => (matches.length > 0 ? FOUND_MS : NOT_FOUND_MS),
    weight: { of: weightOfMatches, total: 20_000 },
  });

  /**
   * Distinct matches, most important first. Empty when the geocoder has none.
   * @throws `geocoder_unavailable`
   */
  search(place: string, budget: CallBudget, ctx: Context): Promise<PlaceMatch[]> {
    const name = normalizeText(place);
    return this.#names.getOrLoad(name.toLowerCase(), budget, async (shared) => {
      const query = new URLSearchParams({
        q: name,
        format: 'jsonv2',
        limit: String(MATCHES_ASKED),
        polygon_geojson: '1',
        polygon_threshold: String(OUTLINE_TOLERANCE),
      });
      const answer = await getJson(
        geocoderUpstream(),
        {
          kind: 'geocode',
          url: `${getServerConfig().geocoderUrl}/search?${query}`,
          headers: { 'Accept-Language': 'en' },
        },
        AnswerSchema,
        shared,
        ctx,
      );
      return distinct(namedAlike(answer.flatMap(toPlace), name));
    });
  }
}

/** Matches count like catalog records, because the outline of a country can have thousands of positions. */
function weightOfMatches(matches: readonly PlaceMatch[]): number {
  return weightOf(
    matches.map(({ outline }) => ({ footprint: footprintOf(outline?.coordinates ?? []) ?? [] })),
  );
}

/** Without the matches of another name. The geocoder ends its answer for Bali with Paris, which is more important. When its first match has another name too, the place has several, as Munich and München, and all stay. */
function namedAlike(places: PlaceMatch[], name: string): PlaceMatch[] {
  const [first] = places;
  return first && holdsName(first.label, name)
    ? places.filter(({ label }) => holdsName(label, name))
    : places;
}

/** The match as this server uses it. None for a name that can't be shown. */
function toPlace(match: z.infer<typeof AnswerSchema>[number]): PlaceMatch | [] {
  const label = cleanLine(match.display_name);
  if (!label) return [];
  const [south, north, west, east] = match.boundingbox;
  const bbox: Bbox = [west, south, east, north];
  const { heightKm, widthKm } = boxSidesKm(bbox);
  const isLarge = Math.max(heightKm, widthKm) > LIMITS.maxSideKm;
  return {
    label,
    type: cleanLine(match.addresstype ?? match.type) ?? '',
    importance: match.importance,
    bbox,
    center: [match.lon, match.lat],
    ...(isLarge && match.geojson && { outline: match.geojson }),
  };
}

/** One entry per box: a city and the district of the same outline are one place. The most important one stands for them. */
function distinct(places: PlaceMatch[]): PlaceMatch[] {
  const byBox = new Map<string, PlaceMatch>();
  for (const place of places.toSorted((a, b) => b.importance - a.importance)) {
    const box = place.bbox.join();
    if (!byBox.has(box)) byBox.set(box, place);
  }
  return [...byBox.values()];
}
