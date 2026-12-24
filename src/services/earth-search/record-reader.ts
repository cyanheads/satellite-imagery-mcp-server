/**
 * @fileoverview Reads the bands of one record onto a grid: picks the resolution, finds the tiles of the file the grid needs, and gives every cell the pixel its center falls in.
 * @module services/earth-search/record-reader
 */

import { setImmediate } from 'node:timers/promises';
import {
  type Cog,
  type CogLevel,
  type CogTile,
  openCog,
  type ReadScope,
  readTiles,
} from '@/services/earth-search/cog-reader.js';
import {
  BLOCK_CELLS,
  blockExtent,
  blocksOver,
  type Lattice,
  latticeOn,
} from '@/services/earth-search/utm-lattice.js';
import type { Grid } from '@/services/geo/grid.js';
import { LAYER_ASSETS } from '@/services/reference/reference-tables.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import type { CatalogRecord, LayerName } from '@/services/types.js';

/** Cells worked on before other work gets a turn: 256 rows of the widest grid. */
export const CELLS_AT_A_TIME = 524_288;

/** An overview counts as fine enough when its pixel is no larger than the grid's by this factor. Overviews of an odd number of pixels are not exact halves. */
const PIXEL_TOLERANCE = 1.01;

/** What one record holds on one part of a grid, over the smallest box of whole blocks around it. */
export interface Piece {
  /** Stored values in the order of the layers asked for, 0 where the record has none. */
  readonly bands: (Uint8Array | Uint16Array)[];
  /** First column of the grid. */
  readonly column: number;
  readonly height: number;
  /** First row of the grid. */
  readonly row: number;
  readonly width: number;
}

/** A piece with the lattice its cells are placed by. */
interface Placement {
  readonly lattice: Lattice;
  readonly piece: Piece;
}

/**
 * Stored values of a record on every part of a grid it touches.
 * @throws what `getBytes` throws, and `source_unavailable` when a file can't be read
 */
export async function readRecord(
  record: CatalogRecord,
  grid: Grid,
  layers: readonly LayerName[],
  scope: ReadScope,
): Promise<Piece[]> {
  const files = await Promise.all(layers.map((layer) => openCog(fileOf(record, layer), scope)));
  // Every file of a tile covers the same ground.
  const ground = files[0]?.ground;
  if (!ground) return [];
  const placements = grid.parts.flatMap((part): Placement[] => {
    const lattice = latticeOn(ground, grid, part);
    const blocks = blocksOver(lattice, ground);
    if (!blocks) return [];
    const left = blocks.left * BLOCK_CELLS;
    const row = blocks.top * BLOCK_CELLS;
    const piece: Piece = {
      bands: [],
      column: part.column + left,
      row,
      width: Math.min((blocks.right + 1) * BLOCK_CELLS, part.width) - left,
      height: Math.min((blocks.bottom + 1) * BLOCK_CELLS, grid.height) - row,
    };
    return [{ lattice, piece }];
  });
  for (const file of files) {
    for (const placement of placements) {
      placement.piece.bands.push(...(await readBand(file, placement, grid.pixelM, scope)));
    }
  }
  return placements.map(({ piece }) => piece);
}

/** Lets other work run, then stops when the call was cancelled or ran out of time. */
export async function giveWay(budget: CallBudget): Promise<void> {
  await setImmediate();
  // Reading the time left fires a clock that is due.
  budget.remainingMs();
  budget.signal.throwIfAborted();
}

function fileOf({ assets, id }: CatalogRecord, layer: LayerName): string {
  const asset = LAYER_ASSETS['sentinel-2'][layer];
  const url = asset && assets.get(asset)?.url;
  if (!url) throw new Error(`The record ${id} has no layer ${layer}.`);
  return url;
}

/** Values of one file, one array per sample. */
async function readBand(
  file: Cog,
  { lattice, piece }: Placement,
  cellM: number,
  scope: ReadScope,
): Promise<Piece['bands']> {
  const level = levelFor(file, cellM);
  if (!level) return [];
  const cells = piece.width * piece.height;
  const bands = Array.from({ length: file.samples }, () =>
    file.bitsPerSample === 8 ? new Uint8Array(cells) : new Uint16Array(cells),
  );
  const blocksByTile = tilesUnder(level, lattice, piece);
  const blocksAtATime = CELLS_AT_A_TIME / BLOCK_CELLS ** 2;
  await readTiles(file, level, [...blocksByTile.keys()], scope, async (tile) => {
    const blocks = blocksByTile.get(tileIndex(level, tile.x, tile.y)) ?? [];
    for (let from = 0; from < blocks.length; from += blocksAtATime) {
      for (const block of blocks.slice(from, from + blocksAtATime)) {
        paintBlock(block, tile, level, lattice, piece, bands);
      }
      await giveWay(scope.budget);
    }
  });
  return bands;
}

/** The coarsest level whose pixels are no larger than a cell, or the full image when the cells are finer than that. The class layer's reduced copies hold true codes here, unlike Planetary Computer's. */
function levelFor({ levels }: Cog, cellM: number): CogLevel | undefined {
  return levels.findLast(({ pixelM }) => pixelM <= cellM * PIXEL_TOLERANCE) ?? levels[0];
}

/** The blocks of a piece that each tile of a level reaches. A block is known by its place in the lattice's rows. */
function tilesUnder(level: CogLevel, lattice: Lattice, piece: Piece): Map<number, number[]> {
  const tileWidthPx = level.image.getTileWidth();
  const tileHeightPx = level.image.getTileHeight();
  const lastX = Math.ceil(level.widthPx / tileWidthPx) - 1;
  const lastY = Math.ceil(level.heightPx / tileHeightPx) - 1;
  const tileOf = (meters: number, sidePx: number, last: number) =>
    Math.min(last, Math.max(0, Math.floor(meters / level.pixelM / sidePx)));
  const left = (piece.column - lattice.part.column) / BLOCK_CELLS;
  const top = piece.row / BLOCK_CELLS;
  const blocks = new Map<number, number[]>();
  for (let y = top; y < top + Math.ceil(piece.height / BLOCK_CELLS); y++) {
    for (let x = left; x < left + Math.ceil(piece.width / BLOCK_CELLS); x++) {
      const { bottomM, leftM, rightM, topM } = blockExtent(lattice, x, y);
      const beyondX = rightM < 0 || leftM >= level.widthPx * level.pixelM;
      if (beyondX || bottomM < 0 || topM >= level.heightPx * level.pixelM) continue;
      const endX = tileOf(rightM, tileWidthPx, lastX);
      const endY = tileOf(bottomM, tileHeightPx, lastY);
      for (let tileY = tileOf(topM, tileHeightPx, lastY); tileY <= endY; tileY++) {
        for (let tileX = tileOf(leftM, tileWidthPx, lastX); tileX <= endX; tileX++) {
          const index = tileY * (lastX + 1) + tileX;
          const own = blocks.get(index);
          const block = y * lattice.across + x;
          if (own) own.push(block);
          else blocks.set(index, [block]);
        }
      }
    }
  }
  return blocks;
}

function tileIndex({ image, widthPx }: CogLevel, x: number, y: number): number {
  const perRow = Math.ceil(widthPx / image.getTileWidth());
  return (y / image.getTileHeight()) * perRow + x / image.getTileWidth();
}

/** Fills the cells of one block whose centers fall in a tile. */
function paintBlock(
  block: number,
  { endX, endY, stridePx, values, x: tileX, y: tileY }: CogTile,
  { pixelM }: CogLevel,
  { across, eastM, part, southM }: Lattice,
  { column, height, row, width }: Piece,
  bands: Piece['bands'],
): void {
  const blockX = block % across;
  const blockY = Math.floor(block / across);
  const point = blockY * (across + 1) + blockX;
  const below = point + across + 1;
  const at = (meters: Float64Array, index: number) => (meters[index] ?? Number.NaN) / pixelM;
  const firstColumn = part.column + blockX * BLOCK_CELLS - column;
  const firstRow = blockY * BLOCK_CELLS - row;
  const columns = Math.min(BLOCK_CELLS, width - firstColumn);
  const rows = Math.min(BLOCK_CELLS, height - firstRow);
  for (let r = 0; r < rows; r++) {
    const share = r / BLOCK_CELLS;
    const between = (meters: Float64Array, upper: number, lower: number) =>
      at(meters, upper) + (at(meters, lower) - at(meters, upper)) * share;
    let x = between(eastM, point, below);
    let y = between(southM, point, below);
    const stepX = (between(eastM, point + 1, below + 1) - x) / BLOCK_CELLS;
    const stepY = (between(southM, point + 1, below + 1) - y) / BLOCK_CELLS;
    let cell = (firstRow + r) * width + firstColumn;
    for (let c = 0; c < columns; c++) {
      const pixelX = Math.floor(x);
      const pixelY = Math.floor(y);
      if (pixelX >= tileX && pixelX < endX && pixelY >= tileY && pixelY < endY) {
        const from = ((pixelY - tileY) * stridePx + pixelX - tileX) * bands.length;
        for (let sample = 0; sample < bands.length; sample++) {
          const band = bands[sample];
          if (band) band[cell] = values[from + sample] ?? 0;
        }
      }
      x += stepX;
      y += stepY;
      cell++;
    }
  }
}
