/**
 * @fileoverview Reads crops as values and merges them onto a grid, a few at a time, and stops the rest when one fails.
 * @module services/pixels/crop-reader
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { Grid } from '@/services/geo/grid.js';
import { classDetail, middleOfCells, withClasses } from '@/services/pixels/class-detail.js';
import {
  blocksWithin,
  type CropContent,
  cropUrl,
  type PlannedCrop,
  planCrops,
} from '@/services/pixels/crop-requests.js';
import {
  asPhotograph,
  bandsInCrop,
  emptyBands,
  unpackCrop,
} from '@/services/pixels/layer-values.js';
import { Mosaic } from '@/services/pixels/merge.js';
import { type Crop, readCrop } from '@/services/pixels/npy.js';
import { LIMITS, SOURCES } from '@/services/reference/reference-tables.js';
import { type CallBudget, untilOneFails } from '@/services/shared/call-budget.js';
import { getBytes, type ReadKind, upstreamFor } from '@/services/shared/http.js';
import type { CatalogRecord, LayerName, LayerStack } from '@/services/types.js';

/** What to read of the records of one pass. */
export interface CropReading extends Omit<CropContent, 'format'> {
  /** Keeps Sentinel-2 values as the file stores them, offset included. */
  readonly asStored?: boolean;
  /** Most reads of the class layer for every cell, along each side. 1 when left out. */
  readonly classReads?: number;
  readonly kind: Extract<ReadKind, 'check' | 'read'>;
}

/** Merged layers and the records they came from. */
export interface MergedCrops {
  readonly stack: LayerStack;
  /** Records that supply at least one pixel, in tile order. Where the service merged them itself, all that touch the grid. */
  readonly suppliers: readonly CatalogRecord[];
}

/**
 * Reads layers of records onto a grid. The first record in tile order wins where several hold a pixel, whatever order they are given in.
 * @throws what `getBytes` throws, when any crop fails
 */
export async function readCrops(
  reading: CropReading,
  records: readonly CatalogRecord[],
  grid: Grid,
  budget: CallBudget,
  ctx: Context,
): Promise<MergedCrops> {
  const detail = classDetail(reading, grid, reading.classReads ?? 1);
  const crops = planCrops(inTileOrder(records), grid, reading).flatMap((planned) =>
    blocksWithin(planned.window, Math.floor(LIMITS.maxPicturePx / detail)).map(
      (window): PlannedCrop => ({ ...planned, window }),
    ),
  );
  const mosaic = new Mosaic(grid, emptyBands(reading, grid.width * grid.height));
  await forEachAtOnce(crops, budget, async (planned, shared) => {
    const { rank, window } = planned;
    const crop = await fetchPlanned(planned, grid, reading, detail, shared, ctx);
    if (!crop) return;
    const offset = reading.asStored ? 0 : (planned.records[0]?.offset ?? 0);
    mosaic.add({ ...unpackCrop(reading, crop, offset), rank, window });
  });
  const ranks = new Set(mosaic.suppliers());
  const used = crops.filter(({ rank }) => ranks.has(rank)).flatMap((planned) => planned.records);
  return { stack: mosaic.stack(), suppliers: [...new Set(used)] };
}

/** The layers of one planned crop, with the class layer read `detail` times as fine and brought back to the window. */
async function fetchPlanned(
  { records, window }: PlannedCrop,
  grid: Grid,
  reading: CropReading,
  detail: number,
  budget: CallBudget,
  ctx: Context,
): Promise<Crop | undefined> {
  const { kind, layers, source } = reading;
  const fetchLayers = async (part: readonly LayerName[], times: number) => {
    const size = { ...window, height: window.height * times, width: window.width * times };
    const content = { ...reading, format: 'npy', layers: part } as const;
    const url = cropUrl({ records, window: size }, grid, content);
    // The files of releases and uploads differ in their bands, and the catalog does not say how.
    const isPhotograph =
      SOURCES[source].catalog === 'hot_openaerialmap' && part.every((layer) => layer === 'visual');
    const bands = isPhotograph ? undefined : bandsInCrop({ layers: part, source });
    const crop = await fetchCrop(url, size, bands, kind, budget, ctx);
    return crop && isPhotograph ? asPhotograph(crop) : crop;
  };
  if (detail === 1) return await fetchLayers(layers, 1);

  const others = layers.filter((layer) => layer !== 'class');
  const [fine, bands] = await Promise.all([
    fetchLayers(['class'], detail),
    others.length > 0 ? fetchLayers(others, 1) : undefined,
  ]);
  const classes = fine && middleOfCells(fine, window, detail);
  if (others.length === 0) return classes;
  const before = layers.slice(0, layers.indexOf('class'));
  return classes && bands && withClasses(bands, classes, bandsInCrop({ layers: before, source }));
}

/**
 * One crop as values. `undefined` when no image touches it.
 * @param bands Bands expected, without the mask. `undefined` takes a file of any number.
 * @throws what `getBytes` throws
 */
export async function fetchCrop(
  url: string,
  { height, width }: { readonly height: number; readonly width: number },
  bands: number | undefined,
  kind: CropReading['kind'],
  budget: CallBudget,
  ctx: Context,
): Promise<Crop | undefined> {
  const layers = bands === undefined ? {} : { layers: bands + 1 };
  const expect = { format: 'npy', height, width, ...layers } as const;
  const body = await getBytes(upstreamFor(url), { expect, kind, url }, budget, ctx);
  return body && readCrop(body);
}

/** Records sorted by tile name, so that one tile feeds the same ground on every date. */
export function inTileOrder(records: readonly CatalogRecord[]): CatalogRecord[] {
  const nameOf = ({ id, tile }: CatalogRecord) => `${tile} ${id}`;
  return records.toSorted((a, b) => {
    if (nameOf(a) === nameOf(b)) return 0;
    return nameOf(a) < nameOf(b) ? -1 : 1;
  });
}

/**
 * Runs work on every item, `LIMITS.readsAtOnce` at a time.
 * @param work Must use the budget it is handed: it ends when the call's own does, and when another item failed.
 * @throws the first failure
 */
export async function forEachAtOnce<T>(
  items: readonly T[],
  budget: CallBudget,
  work: (item: T, shared: CallBudget, index: number) => Promise<void>,
): Promise<void> {
  const waiting = items.entries();
  const runs = Math.min(LIMITS.readsAtOnce, items.length);
  await untilOneFails(budget, (shared) =>
    Promise.all(
      Array.from({ length: runs }, async () => {
        for (const [index, item] of waiting) await work(item, shared, index);
      }),
    ),
  );
}
