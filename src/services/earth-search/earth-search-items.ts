/**
 * @fileoverview Searches of the Earth Search catalog: the request, the paging, and the fields read from its items.
 * @module services/earth-search/earth-search-items
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { boxPolygon } from '@/services/geo/footprint.js';
import {
  API_URLS,
  type EARTH_SEARCH_COLLECTIONS,
  LIMITS,
} from '@/services/reference/reference-tables.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import { getJson, upstreamFor } from '@/services/shared/http.js';
import type { DateWindow, ResolvedArea } from '@/services/types.js';

/** Items that one request returns. With the fields below, that many take about 1.3 MB. */
const PAGE_SIZE = 1000;

/** The catalog leaves out what it is told to, but always sends every asset it is not told to leave out. */
const FIELDS = {
  include: [
    'id',
    'collection',
    'bbox',
    'geometry',
    ...[
      'datetime',
      'earthsearch:boa_offset_applied',
      'eo:cloud_cover',
      's2:datastrip_id',
      's2:processing_baseline',
      's2:product_uri',
    ].map((name) => `properties.${name}`),
  ],
  exclude: [
    'links',
    ...[
      '*-jp2',
      '*_metadata',
      'aot',
      'blue',
      'cloud',
      'coastal',
      'green',
      'nir*',
      'preview',
      'rededge*',
      'scl',
      'snow',
      'swir*',
      'thumbnail',
      'wvp',
      '*.eo:bands',
      '*.file:*',
      '*.proj:*',
      '*.roles',
      '*.title',
      '*.type',
    ].map((name) => `assets.${name}`),
  ],
};

const text = z.string().optional().catch(undefined);

const ItemSchema = z.object({
  id: z.string(),
  collection: z.string(),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional().catch(undefined),
  geometry: z
    .object({ coordinates: z.array(z.unknown()) })
    .optional()
    .catch(undefined),
  assets: z.object({
    // Every band of an item states the same scale and offset.
    red: z.object({
      'raster:bands': z.tuple([z.object({ scale: z.number(), offset: z.number() })]),
    }),
    visual: z.object({ href: z.string() }),
  }),
  properties: z.object({
    datetime: z.iso.datetime().optional().catch(undefined),
    'earthsearch:boa_offset_applied': z.boolean().optional().catch(undefined),
    'eo:cloud_cover': z.number().optional().catch(undefined),
    's2:datastrip_id': text,
    's2:processing_baseline': text,
    's2:product_uri': z.string(),
  }),
});

/** One tile as Earth Search lists it. */
export type EarthSearchItem = z.infer<typeof ItemSchema>;

const PageSchema = z.object({
  features: z.array(z.unknown()),
  links: z.array(
    z.object({ rel: text, body: z.object({ next: text }).optional().catch(undefined) }),
  ),
});

/** Answer to one search, newest item first. */
export interface EarthSearchAnswer {
  readonly items: readonly EarthSearchItem[];
  /** Time of the oldest item that has one, when more items follow. */
  readonly stoppedAt?: string;
}

/**
 * Items of a collection over the area in the window, read page by page until the last one or `LIMITS.searchRecords`.
 * @throws what `getJson` throws
 */
export async function searchItems(
  collection: (typeof EARTH_SEARCH_COLLECTIONS)[number],
  area: ResolvedArea,
  window: DateWindow,
  budget: CallBudget,
  ctx: Context,
): Promise<EarthSearchAnswer> {
  const url = API_URLS.earthSearch;
  const items: EarthSearchItem[] = [];
  let read = 0;
  let unreadable = 0;
  let next: string | undefined;
  do {
    const body = {
      collections: [collection],
      intersects: { type: 'MultiPolygon', coordinates: area.parts.map(boxPolygon) },
      datetime: `${window.from ? `${window.from}T00:00:00Z` : '..'}/${window.to}T23:59:59Z`,
      sortby: [{ field: 'properties.datetime', direction: 'desc' }],
      fields: FIELDS,
      limit: PAGE_SIZE,
      ...(next && { next }),
    };
    const page = await getJson(
      upstreamFor(url),
      { url, kind: 'search', body },
      PageSchema,
      budget,
      ctx,
    );
    for (const feature of page.features) {
      const item = ItemSchema.safeParse(feature);
      if (item.success) items.push(item.data);
      else unreadable++;
    }
    read += page.features.length;
    // The last page also carries a link to a next one.
    next =
      page.features.length === PAGE_SIZE
        ? page.links.find(({ rel }) => rel === 'next')?.body?.next
        : undefined;
  } while (next && read < LIMITS.searchRecords);

  if (unreadable > 0) {
    ctx.log.debug('Earth Search items without the fields read were left out', {
      collection,
      unreadable,
    });
  }
  const oldest = items.findLast(({ properties }) => properties.datetime)?.properties.datetime;
  return { items, ...(next && oldest && { stoppedAt: oldest }) };
}
