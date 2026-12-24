/**
 * @fileoverview Second source of Sentinel-2: finds passes in the Earth Search catalog and reads their pixels from its open files.
 * @module services/earth-search/earth-search-provider
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { groupPasses, passDay } from '@/services/catalog/pass-grouping.js';
import { weightOf } from '@/services/catalog/record-weight.js';
import { searchItems } from '@/services/earth-search/earth-search-items.js';
import { recordsFrom } from '@/services/earth-search/earth-search-records.js';
import {
  CELLS_AT_A_TIME,
  giveWay,
  type Piece,
  readRecord,
} from '@/services/earth-search/record-reader.js';
import type { Grid } from '@/services/geo/grid.js';
import { emptyBands } from '@/services/pixels/layer-values.js';
import { EARTH_SEARCH_COLLECTIONS, LIMITS } from '@/services/reference/reference-tables.js';
import { SharedCache } from '@/services/shared/cache.js';
import { type CallBudget, untilOneFails } from '@/services/shared/call-budget.js';
import { addDays, dayOf, MINUTE_MS } from '@/services/shared/time.js';
import type {
  CatalogRecord,
  DateWindow,
  LayerName,
  LayerStack,
  Pass,
  ResolvedArea,
  SentinelFallback,
} from '@/services/types.js';

/** Largest grid of which several records are read side by side. Each of them holds arrays of its own until it is merged. */
const SHARED_GRID_CELLS = LIMITS.measureGridPx ** 2;

/** Reads Sentinel-2 passes from Earth Search. */
export class EarthSearchProvider implements SentinelFallback {
  /** Records of one day over one area. Checking and reading a pass asks for them several times. */
  readonly #days = new SharedCache<CatalogRecord[]>({
    maxAgeMs: 10 * MINUTE_MS,
    maxEntries: 200,
    weight: { of: weightOf, total: 10_000 },
  });

  /** @throws `source_unavailable`, also when one of the two collections alone fails, because the answer would then pass for complete */
  async search(
    area: ResolvedArea,
    window: DateWindow,
    budget: CallBudget,
    ctx: Context,
  ): ReturnType<SentinelFallback['search']> {
    const answers = await untilOneFails(budget, (shared) =>
      Promise.all(
        EARTH_SEARCH_COLLECTIONS.map((collection) =>
          searchItems(collection, area, window, shared, ctx),
        ),
      ),
    );
    const stoppedAt = answers
      .flatMap((answer) => answer.stoppedAt ?? [])
      .sort()
      .at(-1);
    return {
      records: recordsFrom(answers.map(({ items }) => items)),
      // The day a search stopped in may lack tiles, so the answer is whole from the next one.
      ...(stoppedAt && { completeBackTo: addDays(dayOf(stoppedAt), 1) }),
    };
  }

  /**
   * Records of the pass over the area for the tiles it names, both halves of a tile cut in two included. Empty when Earth Search does not list the pass.
   * @throws what `search` throws
   */
  async recordsOf(
    pass: Pass,
    area: ResolvedArea,
    budget: CallBudget,
    ctx: Context,
  ): Promise<CatalogRecord[]> {
    const day = passDay(pass);
    // Tiles are dated by their own time, which can be half an hour after the start of the run that names the pass, and so on the next day.
    const window = { from: day, to: addDays(day, 1) };
    const listed = await this.#days.getOrLoad(
      JSON.stringify([day, area.parts]),
      budget,
      async (shared) => (await this.search(area, window, shared, ctx)).records,
    );
    const same = groupPasses(listed, 'sentinel-2', 'earth_search', area).find(
      ({ sceneId }) => sceneId === pass.sceneId,
    );
    const tiles = new Set(pass.records.map(wholeTile));
    return same?.records.filter((record) => tiles.has(wholeTile(record))) ?? [];
  }

  /**
   * Values of the records merged in the order of their tile names: the first record with data at a cell supplies all of its layers.
   * @param records Records of this service, as `search` and `recordsOf` return them.
   * @throws `source_unavailable`, or `image_not_found` when a file does not exist
   */
  readLayers(
    records: readonly CatalogRecord[],
    grid: Grid,
    layers: readonly LayerName[],
    budget: CallBudget,
    ctx: Context,
  ): Promise<LayerStack> {
    const cells = grid.width * grid.height;
    const atOnce = cells > SHARED_GRID_CELLS ? 1 : LIMITS.readsAtOnce;
    const isSmall = Math.max(grid.width, grid.height) <= LIMITS.checkGridPx;
    const ordered = records.toSorted((a, b) => (a.tile < b.tile ? -1 : 1));
    return untilOneFails(budget, async (shared) => {
      const scope = { budget: shared, ctx, kind: isSmall ? 'check' : 'read' } as const;
      const stack: LayerStack = {
        grid,
        bands: emptyBands({ layers, source: 'sentinel-2' }, cells),
        valid: new Uint8Array(cells),
      };
      for (let from = 0; from < ordered.length && stack.valid.includes(0); from += atOnce) {
        const batch = ordered.slice(from, from + atOnce);
        const read = await Promise.all(
          batch.map((record) => readRecord(record, grid, layers, scope)),
        );
        for (const [index, pieces] of read.entries()) {
          const offsets = layers.flatMap((layer) => offsetsOf(layer, batch[index]?.offset ?? 0));
          for (const piece of pieces) await merge(stack, piece, offsets, shared);
        }
      }
      return stack;
    });
  }
}

/** Name of the tile without the mark of its later half. */
function wholeTile({ tile }: CatalogRecord): string {
  return tile.slice(0, 5);
}

/** What to subtract from each band of a layer. Pictures and classes carry no offset. */
function offsetsOf(layer: LayerName, offset: number): number[] {
  if (layer === 'visual') return [0, 0, 0];
  return [layer === 'class' ? 0 : offset];
}

/** Adds a piece to the cells no earlier record supplied. The files hold 0 where there is no data, so a cell has data when any of its bands holds another value. */
async function merge(
  { bands, grid, valid }: LayerStack,
  piece: Piece,
  offsets: readonly number[],
  budget: CallBudget,
): Promise<void> {
  const rowsAtATime = Math.max(1, Math.floor(CELLS_AT_A_TIME / piece.width));
  for (let row = 0; row < piece.height; row++) {
    if (row > 0 && row % rowsAtATime === 0) await giveWay(budget);
    let cell = (piece.row + row) * grid.width + piece.column;
    for (let from = row * piece.width; from < (row + 1) * piece.width; from++, cell++) {
      if (valid[cell] !== 0 || !piece.bands.some((band) => band[from] !== 0)) continue;
      valid[cell] = 1;
      for (let index = 0; index < bands.length; index++) {
        const band = bands[index];
        if (band)
          band[cell] = Math.max(0, (piece.bands[index]?.[from] ?? 0) - (offsets[index] ?? 0));
      }
    }
  }
}
