/**
 * @fileoverview Impact Observatory annual maps, sampled from the publisher's full-resolution UTM rasters.
 * @module services/land-cover/supercells
 */
import { type Context, z } from '@cyanheads/mcp-ts-core';
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { openCog, readTiles } from '@/services/earth-search/cog-reader.js';
import { utmForward } from '@/services/earth-search/utm.js';
import type { Grid } from '@/services/geo/grid.js';
import { API_URLS, STATIC_COLLECTIONS } from '@/services/reference/reference-tables.js';
import { SharedCache } from '@/services/shared/cache.js';
import { type CallBudget, untilOneFails } from '@/services/shared/call-budget.js';
import { getJson, upstreamFor } from '@/services/shared/http.js';
import { nextToken } from '@/services/shared/stac-client.js';
import { compareText } from '@/services/shared/text.js';
import { DAY_MS } from '@/services/shared/time.js';
import type { Bbox, LayerStack } from '@/services/types.js';

const bucket = new URL(API_URLS.impactFiles);
const pathPrefix = `/${STATIC_COLLECTIONS.landCover}/`;
const timestamp = z.iso.datetime({ offset: true });
const CLOUD = 10;

const pageSchema = z.object({
  features: z.array(
    z.object({
      id: z.string(),
      properties: z.object({
        start_datetime: z.string().nullish(),
        datetime: z.string().nullish(),
      }),
      assets: z.object({ supercell: z.object({ href: z.url() }) }),
    }),
  ),
  links: z.array(z.object({ rel: z.string(), href: z.string() })),
});

interface Supercell {
  id: string;
  url: string;
  year: number;
}

/** Searches once for all years. The first mapped class in tile-ID order wins overlaps. */
export class Supercells {
  readonly #searches = new SharedCache<readonly Supercell[]>({ maxAgeMs: DAY_MS, maxEntries: 200 });
  async read(year: number, grid: Grid, budget: CallBudget, ctx: Context): Promise<LayerStack> {
    const boxes = grid.parts.map(({ bbox }) => bbox);
    const tiles = await this.#searches.getOrLoad(JSON.stringify(boxes), budget, (shared) =>
      search(boxes, shared, ctx),
    );
    const classes = new Uint8Array(grid.width * grid.height);
    for (const tile of tiles) {
      if (tile.year === year) await sample(tile.url, grid, classes, budget, ctx);
    }
    return { grid, bands: [classes], valid: classes.map((code) => (code === 0 ? 0 : 1)) };
  }
}

async function search(boxes: readonly Bbox[], budget: CallBudget, ctx: Context) {
  const tiles = new Map<string, Supercell>();
  await untilOneFails(budget, (shared) =>
    Promise.all(
      boxes.map(async (box) => {
        const url = new URL(API_URLS.impactSearch);
        url.search = new URLSearchParams({
          collections: STATIC_COLLECTIONS.landCover,
          bbox: box.join(','),
          limit: '100',
        }).toString();
        const seen = new Set<string>();
        while (true) {
          const page = await getJson(
            upstreamFor(url.href),
            { url: url.href, kind: 'search' },
            pageSchema,
            shared,
            ctx,
          );
          for (const { id, properties, assets } of page.features) {
            const date = timestamp.safeParse(properties.start_datetime ?? properties.datetime);
            if (!date.success) throw unreadable();
            tiles.set(id, {
              id,
              year: Number(date.data.slice(0, 4)),
              url: mapUrl(assets.supercell.href),
            });
          }
          if (!page.links.some((link) => link.rel === 'next')) break;
          const token = nextToken(page);
          if (!token || seen.has(token)) throw unreadable();
          seen.add(token);
          url.searchParams.set('token', token);
        }
      }),
    ),
  );
  return [...tiles.values()].sort((a, b) => compareText(a.id, b.id));
}

/** Earlier STAC records address the same bucket by path. Only this bucket serves maps. */
function mapUrl(href: string): string {
  const url = new URL(href);
  if (url.username || url.password || url.search || url.hash) throw unreadable();
  if (url.origin === 'https://s3.us-west-2.amazonaws.com' && url.pathname.startsWith(pathPrefix)) {
    url.host = bucket.host;
    url.pathname = url.pathname.slice(pathPrefix.length);
  }
  if (url.origin !== bucket.origin) throw unreadable();
  return url.href;
}

function unreadable() {
  return serviceUnavailable(
    'Impact Observatory returned an unreadable land cover map or catalog page.',
    { reason: 'source_unavailable' },
  );
}

/** Group cell centers by file block so each block can be discarded as soon as it arrives. */
async function sample(
  url: string,
  grid: Grid,
  classes: Uint8Array,
  budget: CallBudget,
  ctx: Context,
) {
  const scope = { budget, ctx, kind: 'read' } as const;
  const file = await openCog(url, scope);
  const level = file.levels[0];
  if (!level || file.samples !== 1 || file.bitsPerSample !== 8) throw unreadable();
  const { image, pixelM, widthPx, heightPx } = level;
  const { eastM, northM, zone } = file.ground;
  const tileWidth = image.getTileWidth();
  const tileHeight = image.getTileHeight();
  const across = Math.ceil(widthPx / tileWidth);
  const heads = new Map<number, number>();
  const next = new Int32Array(classes.length);
  const offsets = new Uint32Array(classes.length);
  for (const {
    bbox: [west, south, east, north],
    column,
    width,
  } of grid.parts) {
    for (let row = 0; row < grid.height; row++) {
      if (row % 32 === 0) budget.signal.throwIfAborted();
      const latitude = north - ((row + 0.5) * (north - south)) / grid.height;
      for (let col = 0; col < width; col++) {
        const cell = row * grid.width + column + col;
        if (classes[cell] !== 0 && classes[cell] !== CLOUD) continue;
        const longitude = west + ((col + 0.5) * (east - west)) / width;
        const [e, n] = utmForward(longitude, latitude, zone);
        const x = Math.floor((e - eastM) / pixelM);
        const y = Math.floor((northM - n) / pixelM);
        if (x < 0 || x >= widthPx || y < 0 || y >= heightPx) continue;
        const tile = Math.floor(y / tileHeight) * across + Math.floor(x / tileWidth);
        next[cell] = heads.get(tile) ?? -1;
        heads.set(tile, cell);
        offsets[cell] = (y % tileHeight) * tileWidth + (x % tileWidth);
      }
    }
  }
  if (heads.size === 0) return;
  await readTiles(file, level, [...heads.keys()], scope, ({ x, y, values }) => {
    const tile = (y / tileHeight) * across + x / tileWidth;
    for (let cell = heads.get(tile); cell !== undefined && cell >= 0; cell = next[cell]) {
      const offset = offsets[cell];
      const code = offset === undefined ? undefined : values[offset];
      if (code === undefined) throw unreadable();
      if (code !== 0) classes[cell] = code;
    }
  });
}
