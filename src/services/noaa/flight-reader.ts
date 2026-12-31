/**
 * @fileoverview Samples NOAA's WGS84 photographs onto a common grid, skipping transparent pixels.
 * @module services/noaa/flight-reader
 */
import type { Context } from '@cyanheads/mcp-ts-core';
import { validationError } from '@cyanheads/mcp-ts-core/errors';
import {
  openGeographicCog,
  type ReadScope,
  readTiles,
} from '@/services/earth-search/cog-reader.js';
import type { Grid } from '@/services/geo/grid.js';
import { forEachAtOnce } from '@/services/pixels/crop-reader.js';
import { encodeJpeg } from '@/services/raster/jpeg-encoder.js';
import { LIMITS } from '@/services/reference/reference-tables.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import type { CatalogRecord, RenderedImage } from '@/services/types.js';

/** The catalog enumerates just the files meeting this area. Apply the limit before opening any of them. */
export async function readFlight(records: readonly CatalogRecord[], grid: Grid, scope: ReadScope) {
  if (records.length > LIMITS.noaaTiles)
    throw validationError(
      `This NOAA flight needs ${records.length} tiles here, over the limit of ${LIMITS.noaaTiles}. Use a smaller bbox.`,
      { reason: 'noaa_tile_limit' },
    );
  const valid = new Uint8Array(grid.width * grid.height);
  const rgb = new Uint8Array(3 * valid.length);
  const owners = new Uint8Array(valid.length);
  await forEachAtOnce(records, scope.budget, async (record, budget, index) => {
    const url = fileUrl(record);
    const shared = { ...scope, budget };
    const file = await openGeographicCog(url, shared);
    const [w, s, e, n] = file.bbox;
    const [, bottom, , top] = grid.bbox;
    const dy = (top - bottom) / grid.height;
    const level =
      file.levels.findLast(({ heightPx }) => (n - s) / heightPx <= dy) ?? file.levels[0];
    if (!level) throw new Error('A NOAA file needs at least one image.');
    const { widthPx, heightPx, image } = level;
    const tileWidth = image.getTileWidth(),
      tileHeight = image.getTileHeight();
    const across = Math.ceil(widthPx / tileWidth);
    // Preproject each axis once, grouping screen coordinates by the file blocks they need.
    const rows = axis(top, -dy, grid.height, n, (s - n) / heightPx, heightPx, tileHeight);
    for (const part of grid.parts) {
      const [west, , east] = part.bbox;
      const cols = axis(
        west,
        (east - west) / part.width,
        part.width,
        w,
        (e - w) / widthPx,
        widthPx,
        tileWidth,
      );
      const indices = [...rows.keys()].flatMap((y) => [...cols.keys()].map((x) => y * across + x));
      if (!indices.length) continue;
      await readTiles(file, level, indices, shared, ({ values, x, y }) => {
        const rowPixels = rows.get(y / tileHeight);
        const colPixels = cols.get(x / tileWidth);
        if (!rowPixels || !colPixels) throw new Error('Unexpected NOAA image block.');
        for (const [row, v] of rowPixels) {
          const start = row * grid.width + part.column;
          for (const [col, u] of colPixels) {
            const pixel = start + col;
            const owner = owners[pixel];
            if (valid[pixel] && owner !== undefined && owner < index) continue;
            const from = (v * tileWidth + u) * 4;
            if (!values[from + 3]) continue;
            valid[pixel] = 1;
            owners[pixel] = index;
            rgb.set(values.subarray(from, from + 3), pixel * 3);
          }
        }
      });
    }
  });
  return { grid, valid, rgb };
}

/** Returns the derived photograph with the contributing file URLs. */
export async function renderFlight(
  records: readonly CatalogRecord[],
  grid: Grid,
  budget: CallBudget,
  ctx: Context,
): Promise<RenderedImage> {
  const { rgb } = await readFlight(records, grid, { budget, ctx, kind: 'read' });
  return {
    jpeg: encodeJpeg(rgb, grid.width, grid.height),
    sourceUrls: records.map(fileUrl),
  };
}

function fileUrl(record: CatalogRecord) {
  const file = record.assets.get('visual');
  if (!file) throw new Error('A NOAA tile needs a visual asset.');
  return file.url;
}

function axis(
  start: number,
  step: number,
  count: number,
  origin: number,
  scale: number,
  pixels: number,
  stride: number,
) {
  const blocks = new Map<number, [number, number][]>();
  for (let i = 0; i < count; i++) {
    const px = Math.floor((start + (i + 0.5) * step - origin) / scale);
    if (px < 0 || px >= pixels) continue;
    const block = Math.floor(px / stride);
    const entries = blocks.get(block) ?? [];
    entries.push([i, px % stride]);
    blocks.set(block, entries);
  }
  return blocks;
}
