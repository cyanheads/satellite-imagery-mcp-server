/**
 * @fileoverview Sends Sentinel-2 reads to the service that can answer them: crops from Planetary Computer, or the open files of Earth Search.
 * @module services/pixels/either-service
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import type { Grid } from '@/services/geo/grid.js';
import { PIXEL_STATES, pixelStates } from '@/services/pixels/class-layers.js';
import { forEachAtOnce, inTileOrder, type MergedCrops } from '@/services/pixels/crop-reader.js';
import { areaOfGrid } from '@/services/pixels/crop-requests.js';
import { isEarthSearchCopy } from '@/services/pixels/earth-search-copy.js';
import { emptyBands } from '@/services/pixels/layer-values.js';
import { Mosaic } from '@/services/pixels/merge.js';
import { getServices } from '@/services/registry.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import { withEarthSearchFallback } from '@/services/shared/earth-search-switch.js';
import type { CatalogRecord, Pass } from '@/services/types.js';

/** What a read is about. */
export interface ReadSubject {
  readonly grid: Grid;
  readonly pass: Pass;
  /** The records to read, which can be fewer than the pass has. */
  readonly records: readonly CatalogRecord[];
}

/** One piece of work, done in either of two ways. */
export interface EitherWay<T> {
  /** Works from the open files. Gets the records as Earth Search lists them, in tile order. */
  copies(copies: readonly CatalogRecord[]): Promise<T>;
  /** Works from the crops of the service that lists the pass. */
  crops(): Promise<T>;
}

/**
 * Works from crops. Sentinel-2 moves to Earth Search when Planetary Computer fails, and stays there when the records already come from it.
 * @throws what the work throws
 * @throws `source_unavailable` when Earth Search lacks one of the records
 */
export async function onEitherService<T>(
  { grid, pass, records }: ReadSubject,
  { copies, crops }: EitherWay<T>,
  budget: CallBudget,
  ctx: Context,
): Promise<T> {
  if (pass.source !== 'sentinel-2' || records.length === 0) return await crops();
  if (records.some(isEarthSearchCopy)) return await copies(inTileOrder(records));
  return await withEarthSearchFallback(crops, async () =>
    copies(await copiesOf({ grid, pass, records }, budget, ctx)),
  );
}

/** The class layer from Earth Search. Records are read one by one, because a merged answer does not tell which of them supplied a pixel. */
export async function readClassCopies(
  copies: readonly CatalogRecord[],
  grid: Grid,
  budget: CallBudget,
  ctx: Context,
): Promise<MergedCrops> {
  const { height, width } = grid;
  const bands = emptyBands({ layers: ['class'], source: 'sentinel-2' }, width * height);
  const mosaic = new Mosaic(grid, bands);
  await forEachAtOnce(copies, budget, async (record, shared, rank) => {
    const { fallback } = getServices();
    const stack = await fallback.readLayers([record], grid, ['class'], shared, ctx);
    const states = pixelStates('sentinel-2', stack.bands[0] ?? new Uint8Array(), stack.valid);
    mosaic.add({
      bands: stack.bands,
      rank,
      valid: states.map((state) => (state === PIXEL_STATES.leftOut ? 0 : 1)),
      window: { column: 0, row: 0, width, height },
    });
  });
  const ranks = new Set(mosaic.suppliers());
  return { stack: mosaic.stack(), suppliers: copies.filter((_, rank) => ranks.has(rank)) };
}

/** The records as Earth Search lists them. It must hold every one: the ground of a missing tile would turn black in a picture whose check says it is covered. */
async function copiesOf(
  { grid, pass, records }: ReadSubject,
  budget: CallBudget,
  ctx: Context,
): Promise<CatalogRecord[]> {
  const wanted = { ...pass, records };
  const copies = await getServices().fallback.recordsOf(wanted, areaOfGrid(grid), budget, ctx);
  const tiles = new Set(copies.map(({ tile }) => tile));
  if (!records.every(({ tile }) => tiles.has(tile))) {
    throw serviceUnavailable(
      `Planetary Computer did not answer, and Earth Search does not hold all of ${pass.sceneId}.`,
      { reason: 'source_unavailable' },
    );
  }
  return inTileOrder(copies);
}
