/**
 * @fileoverview The collections that carry no pass: where each layer lives, which tiles touch a grid, and their values merged onto it.
 * @module services/pixels/static-tiles
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { boxOf, outlineOf, searchBoxes } from '@/services/geo/footprint.js';
import type { Grid } from '@/services/geo/grid.js';
import { fetchCrop, forEachAtOnce } from '@/services/pixels/crop-reader.js';
import {
  areaOfGrid,
  type GridWindow,
  staticCropUrl,
  windowsOver,
} from '@/services/pixels/crop-requests.js';
import { Mosaic } from '@/services/pixels/merge.js';
import { bytesFrom } from '@/services/raster/pixel-values.js';
import { LIMITS, STATIC_COLLECTIONS } from '@/services/reference/reference-tables.js';
import { SharedCache } from '@/services/shared/cache.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import { searchStac } from '@/services/shared/stac-client.js';
import { compareText } from '@/services/shared/text.js';
import { DAY_MS } from '@/services/shared/time.js';
import type { Bbox, LayerStack, StaticLayer } from '@/services/types.js';

/** Where a layer is stored and how it is read. */
interface StaticFile {
  readonly asset: string;
  readonly collection: string;
  /** Set when the file has a value on all of its tile's box. The upstream mask is not used then: it can be 0 where the value is 0, which here is a finding. */
  readonly fillsBox?: true;
  /** Value that means no data and that the file does not declare. */
  readonly nodata?: number;
  readonly reproject?: 'bilinear';
  readonly type: 'byte' | 'float';
  /** Map year, for a collection with one tile per place and year. */
  readonly year?: number;
}

/** One tile of an undated collection. */
interface StaticTile {
  readonly bbox: Bbox;
  readonly collection: string;
  readonly id: string;
  /** Year the tile starts in. */
  readonly year?: number;
}

/** What the layers of the surface water record share. They store 0 for ground that never held water. */
const WATER_FILE = {
  collection: STATIC_COLLECTIONS.waterRecord,
  fillsBox: true,
  type: 'byte',
} as const;

/** For elevation 0 is sea level, so no layer here declares it as no data. */
const FILES: Readonly<Record<Exclude<StaticLayer, object>, StaticFile>> = {
  water_seasonality: { ...WATER_FILE, asset: 'seasonality' },
  water_transitions: { ...WATER_FILE, asset: 'transitions' },
  water_occurrence: { ...WATER_FILE, asset: 'occurrence' },
  elevation: {
    collection: STATIC_COLLECTIONS.elevation,
    asset: 'data',
    reproject: 'bilinear',
    type: 'float',
  },
};

/** Reads undated layers. The list of tiles is kept for a day. Equal reads at the same time share their crops, and no crop is kept. */
export class StaticTiles {
  readonly #reads = new SharedCache<LayerStack>({ maxAgeMs: 0, maxEntries: 0 });
  readonly #searches = new SharedCache<readonly StaticTile[]>({
    maxAgeMs: DAY_MS,
    maxEntries: 200,
  });

  /**
   * Values of the layers on a grid, one array per layer in the order asked for. `valid` is 1 where every layer has a value.
   * The stack can go to several callers, so none of them writes to it.
   * @throws `source_unavailable`, `image_not_found`
   */
  async read(
    layers: readonly StaticLayer[],
    grid: Grid,
    budget: CallBudget,
    ctx: Context,
  ): Promise<LayerStack> {
    const { bbox, height, width } = grid;
    return await this.#reads.getOrLoad(
      JSON.stringify([layers, bbox, width, height]),
      budget,
      (shared) => this.#readLayers(layers, grid, shared, ctx),
    );
  }

  async #readLayers(
    layers: readonly StaticLayer[],
    grid: Grid,
    budget: CallBudget,
    ctx: Context,
  ): Promise<LayerStack> {
    const files = layers.map(fileOf);
    // Files of one tile come in one crop.
    const groups = Map.groupBy(files, ({ collection, year }) => `${collection} ${year}`);
    const read = await Promise.all(
      [...groups.values()].map(async (group) => ({
        group,
        stack: await this.#readFiles(group, grid, budget, ctx),
      })),
    );
    return {
      grid,
      bands: files.flatMap((file) =>
        read.flatMap(({ group, stack }) => stack.bands[group.indexOf(file)] ?? []),
      ),
      valid: new Uint8Array(grid.width * grid.height).map((_, pixel) =>
        read.every(({ stack }) => stack.valid[pixel] === 1) ? 1 : 0,
      ),
    };
  }

  /** Files of one collection, and of one year where it has several, merged over its tiles. */
  async #readFiles(
    files: readonly StaticFile[],
    grid: Grid,
    budget: CallBudget,
    ctx: Context,
  ): Promise<LayerStack> {
    const [file] = files;
    if (!file) throw new Error('A static read needs a layer.');
    const tiles = await this.#tilesOf(file, grid, budget, ctx);
    const crops = tiles.flatMap((tile, rank) =>
      windowsOver(grid, tile.bbox).map((window) => ({ rank, tile, window })),
    );
    const pixels = grid.width * grid.height;
    const mosaic = new Mosaic(
      grid,
      files.map(({ type }) =>
        type === 'float' ? new Float32Array(pixels) : new Uint8Array(pixels),
      ),
    );
    const assets = files.map(({ asset }) => asset);
    await forEachAtOnce(crops, budget, async ({ rank, tile, window }, shared) => {
      const url = staticCropUrl(tile, window, assets, file);
      const crop = await fetchCrop(url, window, assets.length, 'read', shared, ctx);
      if (!crop) return;
      const valid = file.fillsBox
        ? cellsInside(window, tile.bbox)
        : bytesFrom(crop.mask, (value) => (value === 0 ? 0 : 1));
      mosaic.add({ bands: crop.bands, rank, valid, window });
    });
    return mosaic.stack();
  }

  /** Tiles that touch the grid, sorted by ID. One search finds those of every year. */
  async #tilesOf(
    { collection, year }: StaticFile,
    grid: Grid,
    budget: CallBudget,
    ctx: Context,
  ): Promise<StaticTile[]> {
    const boxes = searchBoxes(areaOfGrid(grid));
    const tiles = await this.#searches.getOrLoad(
      JSON.stringify([collection, boxes]),
      budget,
      (shared) => findTiles(collection, boxes, shared, ctx),
    );
    return tiles.filter((tile) => year === undefined || tile.year === year);
  }
}

/** 1 for every cell of a block whose center lies in a box, else 0. No tile of an undated collection crosses the 180° meridian. */
function cellsInside({ bbox, height, width }: GridWindow, box: Bbox): Uint8Array {
  const [west, south, east, north] = bbox;
  const inside = new Uint8Array(width * height);
  for (let row = 0; row < height; row++) {
    const latitude = north - ((row + 0.5) * (north - south)) / height;
    if (latitude < box[1] || latitude > box[3]) continue;
    for (let column = 0; column < width; column++) {
      const longitude = west + ((column + 0.5) * (east - west)) / width;
      if (longitude >= box[0] && longitude <= box[2]) inside[row * width + column] = 1;
    }
  }
  return inside;
}

async function findTiles(
  collection: string,
  boxes: readonly Bbox[],
  budget: CallBudget,
  ctx: Context,
): Promise<StaticTile[]> {
  const search = {
    catalog: 'planetary_computer',
    collections: [collection],
    fields: ['properties.start_datetime'],
    maxItems: LIMITS.searchRecords,
  } as const;
  const answers = await Promise.all(
    boxes.map((box) => searchStac({ ...search, box }, budget, ctx)),
  );
  const tiles = new Map<string, StaticTile>();
  for (const { bbox, geometry, id, properties } of answers.flatMap(({ items }) => items)) {
    const outline = outlineOf({ bbox, geometry });
    if (!outline) continue;
    const year = Number(properties.start_datetime?.slice(0, 4));
    tiles.set(id, { id, collection, bbox: boxOf(outline, bbox), ...(year && { year }) });
  }
  return [...tiles.values()].sort((a, b) => compareText(a.id, b.id));
}

function fileOf(layer: StaticLayer): StaticFile {
  if (typeof layer === 'string') return FILES[layer];
  return {
    collection: STATIC_COLLECTIONS.landCover,
    asset: 'data',
    nodata: 0,
    type: 'byte',
    year: layer.landCoverYear,
  };
}
