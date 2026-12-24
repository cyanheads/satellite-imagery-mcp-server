/**
 * @fileoverview The color-coded picture of one land cover map.
 * @module mcp-server/tools/get-land-cover/cover-map
 */

import { isClassCode } from '@/mcp-server/tools/get-land-cover/cover-figures.js';
import type { MeasuredArea } from '@/mcp-server/tools/shared/measured-area.js';
import type { ImageOutput } from '@/mcp-server/tools/shared/outputs.js';
import type { Grid } from '@/services/geo/grid.js';
import { paintLandCoverMap } from '@/services/raster/change-map.js';
import { encodeJpeg } from '@/services/raster/jpeg-encoder.js';
import { LAND_COVER, LIMITS, MAP_NO_DATA_COLOR } from '@/services/reference/reference-tables.js';

/** A finished map. */
export interface CoverMap {
  /** Grid of the picture, finer than the one measured on when its pixels are repeated. */
  grid: Grid;
  jpeg: Uint8Array;
  /** The colors that occur in the picture, and no others. */
  legend: ImageOutput['legend'];
}

/** Paints a map. Ground outside a geometry gets no class color, so that the colors match the figures. */
export function drawCoverMap(codes: Uint8Array, { grid, inside }: MeasuredArea): CoverMap {
  const shown = inside ? codes.map((code, cell) => (inside[cell] === 0 ? 0 : code)) : codes;
  const times = timesRepeated(grid);
  const picture = enlargedGrid(grid, times);
  const rgb = paintLandCoverMap(repeatPixels(shown, grid.width, times));
  return {
    grid: picture,
    jpeg: encodeJpeg(rgb, picture.width, picture.height, LIMITS.mapQuality),
    legend: legendOf(codes, inside),
  };
}

/** How often to repeat each pixel along both sides. A map of a few kilometers is too small to read at one picture pixel per map pixel. */
function timesRepeated({ height, width }: Grid): number {
  return Math.max(1, Math.floor(LIMITS.defaultPicturePx / Math.max(width, height)));
}

function enlargedGrid(grid: Grid, times: number): Grid {
  return {
    bbox: grid.bbox,
    width: grid.width * times,
    height: grid.height * times,
    pixelM: grid.pixelM / times,
    parts: grid.parts.map(({ bbox, column, width }) => ({
      bbox,
      column: column * times,
      width: width * times,
    })),
  };
}

function repeatPixels(codes: Uint8Array, width: number, times: number): Uint8Array {
  if (times === 1) return codes;
  const wide = width * times;
  const enlarged = new Uint8Array(codes.length * times * times);
  for (let from = 0, to = 0; from < codes.length; from += width, to += wide * times) {
    const row = enlarged.subarray(to, to + wide);
    for (let column = 0; column < width; column++) {
      row.fill(codes[from + column] ?? 0, column * times, (column + 1) * times);
    }
    for (let copy = 1; copy < times; copy++) enlarged.set(row, to + copy * wide);
  }
  return enlarged;
}

function legendOf(codes: Uint8Array, inside: Uint8Array | undefined): CoverMap['legend'] {
  const mapped = new Set(codes.filter((_, cell) => inside?.[cell] !== 0));
  const unmapped = [
    ...(inside?.includes(0) ? ['outside the geometry'] : []),
    ...([...mapped].every(isClassCode) ? [] : ['no data or cloud']),
  ];
  return [
    ...Object.values(LAND_COVER)
      .filter(({ code }) => mapped.has(code))
      .map(({ color, label }) => ({ color, label })),
    ...(unmapped.length > 0 ? [{ color: MAP_NO_DATA_COLOR, label: unmapped.join(', or ') }] : []),
  ];
}
