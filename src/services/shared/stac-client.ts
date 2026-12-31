/**
 * @fileoverview Searches of the two image catalogs: the request each understands, paging up to a record cap, and answers parsed item by item, so that one odd item never fails a search.
 * @module services/shared/stac-client
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { boxPolygon } from '@/services/geo/footprint.js';
import { API_URLS, type SourceFacts } from '@/services/reference/reference-tables.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import { getJson, upstreamFor } from '@/services/shared/http.js';
import type { Bbox } from '@/services/types.js';

/** One search. Every name sent is fixed here, because both catalogs answer a misspelled one as if it were not there. */
export interface StacSearch {
  /** Box to search, west below east. It may run past 180 or -180. */
  readonly box: Bbox;
  readonly catalog: Exclude<SourceFacts['catalog'], 'noaa'>;
  readonly collections: readonly string[];
  /** Properties and assets to return, as paths such as `properties.gsd`. ID, collection, box, and geometry always come. */
  readonly fields: readonly string[];
  /** Item IDs to keep. HOT alone. */
  readonly ids?: readonly string[];
  /** Times to search, as `start/end` in ISO 8601, with `..` for an open start. */
  readonly interval?: string;
  readonly maxItems: number;
  /** Puts the oldest item first. Planetary Computer alone. */
  readonly oldestFirst?: boolean;
}

/** Answer to one search, newest item first unless the search asked for the oldest. */
export interface StacAnswer {
  readonly items: readonly StacItem[];
  /** Time of the oldest item read, when more items follow it. Absent from a search with the oldest first. */
  readonly stoppedAt?: string;
}

/** Items that one request returns. */
const PAGE_SIZE = { planetary_computer: 2000, hot_openaerialmap: 1000 } as const;

const ALWAYS_RETURNED = ['id', 'collection', 'bbox', 'geometry'];

// Any field can be missing, null, or of another type on some item. Such a field counts as not given.
const text = z.string().optional().catch(undefined);
const number = z.number().optional().catch(undefined);

const AssetSchema = z.object({
  href: text,
  title: text,
  type: text,
  'file:size': number,
  'proj:code': text,
  'proj:shape': z.tuple([z.number(), z.number()]).optional().catch(undefined),
  'proj:transform': z.array(z.number()).optional().catch(undefined),
});

const ItemSchema = z.object({
  id: z.string(),
  collection: z.string(),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional().catch(undefined),
  geometry: z
    .object({ coordinates: z.array(z.unknown()) })
    .optional()
    .catch(undefined),
  assets: z.record(z.string(), AssetSchema.optional().catch(undefined)).optional().catch(undefined),
  properties: z.object({
    datetime: text,
    start_datetime: text,
    end_datetime: text,
    created: text,
    title: text,
    license: text,
    platform: text,
    constellation: text,
    gsd: number,
    catalog_id: text,
    'eo:cloud_cover': number,
    'grid:code': text,
    'landsat:wrs_path': text,
    'landsat:wrs_row': text,
    // A number on older items and text on newer ones. A search for one form misses the other.
    'naip:year': z.union([z.number(), z.string()]).optional().catch(undefined),
    'oam:external_id': text,
    'oam:producer_name': text,
    'pl:strip_id': text,
    'proj:code': text,
    'proj:shape': z.tuple([z.number(), z.number()]).optional().catch(undefined),
    's1:processing_datetime': text,
    's2:datastrip_id': text,
    's2:processing_baseline': text,
    'sat:orbit_state': text,
    'sat:relative_orbit': number,
    'tile:clouds_percent': number,
  }),
});

/** One catalog item, with the fields this server reads. A field the item lacks is `undefined`. */
export type StacItem = z.infer<typeof ItemSchema>;

/** One file of an item. */
export type StacAsset = z.infer<typeof AssetSchema>;

const PageSchema = z.object({
  features: z.array(z.unknown()),
  links: z
    .array(
      z.object({
        rel: text,
        href: text,
        body: z.object({ token: text }).optional().catch(undefined),
      }),
    )
    .optional()
    .catch(undefined),
});

const CollectionSchema = z.object({ license: text });

/**
 * Items of a search, read page by page until the last one or `maxItems`.
 * @throws what `getJson` throws
 */
export async function searchStac(
  search: StacSearch,
  budget: CallBudget,
  ctx: Context,
): Promise<StacAnswer> {
  const { catalog, maxItems, oldestFirst } = search;
  const url = SEARCH_URLS[catalog];
  const items: StacItem[] = [];
  let read = 0;
  let unreadable = 0;
  let token: string | undefined;
  do {
    const limit = Math.min(PAGE_SIZE[catalog], maxItems - read);
    const page = await getJson(
      upstreamFor(url),
      { kind: 'search', ...REQUESTS[catalog](search, limit, token) },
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
    token = page.features.length > 0 ? nextToken(page) : undefined;
  } while (token && read < maxItems);

  if (unreadable > 0) ctx.log.debug('Catalog items without an ID were left out', { unreadable });
  const oldest = items.at(-1)?.properties;
  const stoppedAt = token && !oldestFirst && (oldest?.datetime ?? oldest?.start_datetime);
  return { items, ...(stoppedAt && { stoppedAt }) };
}

/**
 * License a HOT collection declares for items that name none. `undefined` when it declares none either.
 * @throws what `getJson` throws
 */
export async function collectionLicense(
  collection: string,
  budget: CallBudget,
  ctx: Context,
): Promise<string | undefined> {
  const url = new URL(`collections/${encodeURIComponent(collection)}`, API_URLS.hotSearch).href;
  const found = await getJson(
    upstreamFor(url),
    { url, kind: 'search' },
    CollectionSchema,
    budget,
    ctx,
  );
  return found.license;
}

const SEARCH_URLS = {
  planetary_computer: API_URLS.planetaryComputerSearch,
  hot_openaerialmap: API_URLS.hotSearch,
} as const;

type BuildRequest = (
  search: StacSearch,
  limit: number,
  token: string | undefined,
) => { body?: unknown; url: string };

const REQUESTS: Readonly<Record<StacSearch['catalog'], BuildRequest>> = {
  planetary_computer: ({ box, collections, fields, interval, oldestFirst }, limit, token) => ({
    url: API_URLS.planetaryComputerSearch,
    body: {
      collections,
      intersects: geometryOf(box),
      ...(interval && { datetime: interval }),
      sortby: [{ field: 'datetime', direction: oldestFirst ? 'asc' : 'desc' }],
      fields: { include: [...ALWAYS_RETURNED, ...fields], exclude: ['links'] },
      limit,
      ...(token && { token }),
    },
  }),
  hot_openaerialmap: ({ box, collections, fields, ids, interval }, limit, token) => {
    const url = new URL(API_URLS.hotSearch);
    url.search = new URLSearchParams({
      collections: collections.join(','),
      intersects: JSON.stringify(geometryOf(box)),
      ...(interval && { datetime: interval }),
      ...(ids && { ids: ids.join(',') }),
      sortby: '-datetime',
      fields: [...ALWAYS_RETURNED, ...fields, '-links'].join(','),
      limit: String(limit),
      ...(token && { token }),
    }).toString();
    return { url: url.href };
  },
};

/** The box as GeoJSON. A `bbox` parameter is refused past 180 degrees, and a geometry is not. */
function geometryOf(box: Bbox) {
  return { type: 'Polygon', coordinates: boxPolygon(box) };
}

/** Token of the next page: in the body of the link on Planetary Computer, in its address on HOT. The link itself is never followed. */
export function nextToken({
  links,
}: Pick<z.infer<typeof PageSchema>, 'links'>): string | undefined {
  const next = links?.find(({ rel }) => rel === 'next');
  const inAddress = next?.href && URL.parse(next.href)?.searchParams.get('token');
  return next?.body?.token ?? (inAddress || undefined);
}
