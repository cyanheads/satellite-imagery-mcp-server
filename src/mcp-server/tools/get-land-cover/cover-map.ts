/**
 * @fileoverview The color-coded picture of one land cover map.
 * @module mcp-server/tools/get-land-cover/cover-map
 */

import { isClassCode } from '@/mcp-server/tools/get-land-cover/cover-figures.js';
import { clippedTo, type MeasuredArea } from '@/mcp-server/tools/shared/measured-area.js';
import type { ImageOutput } from '@/mcp-server/tools/shared/outputs.js';
import type { Grid } from '@/services/geo/grid.js';
import { paintLandCoverMap, reduceGrid, reduceLandCover } from '@/services/raster/change-map.js';
import { encodeJpeg } from '@/services/raster/jpeg-encoder.js';
import { LAND_COVER, LIMITS, MAP_NO_DATA_COLOR } from '@/services/reference/reference-tables.js';

/** A finished map. */
export interface CoverMap {
  /** Grid of the picture, finer than the one measured on when its pixels are repeated, or coarser when reduced. */
  grid: Grid;
  jpeg: Uint8Array;
  /** The colors that occur in the picture, and no others. */
  legend: ImageOutput['legend'];
}

/** Paints a map, enlarged up to `min(sizePx, 1024)` for small areas or reduced to `sizePx` for larger ones. Ground outside a geometry gets no class color. */
export function drawCoverMap(
  codes: Uint8Array,
  { grid, inside }: MeasuredArea,
  sizePx: number = LIMITS.defaultPicturePx,
): CoverMap {
  if (Math.max(grid.width, grid.height) > sizePx) {
    const picture = reduceGrid(grid, sizePx);
    const reduced = reduceLandCover(codes, inside, grid, picture);
    const rgb = paintLandCoverMap(reduced.codes);
    return {
      grid: picture,
      jpeg: encodeJpeg(rgb, picture.width, picture.height, LIMITS.mapQuality),
      legend: legendOf(new Set(reduced.codes), reduced),
    };
  }
  const times = timesRepeated(grid, sizePx);
  const picture = enlargedGrid(grid, times);
  const rgb = paintLandCoverMap(repeatPixels(clippedTo(codes, inside), grid.width, times));
  const mapped = new Set(codes.filter((_, cell) => inside?.[cell] !== 0));
  return {
    grid: picture,
    jpeg: encodeJpeg(rgb, picture.width, picture.height, LIMITS.mapQuality),
    legend: legendOf(mapped, {
      hasOutside: inside?.includes(0) ?? false,
      hasNoDataOrCloud: ![...mapped].every(isClassCode),
    }),
  };
}

/** How often to repeat each pixel along both sides. A map of a few kilometers is too small to read at one picture pixel per map pixel. */
function timesRepeated({ height, width }: Grid, sizePx: number): number {
  const cap = Math.min(sizePx, LIMITS.defaultPicturePx);
  return Math.max(1, Math.floor(cap / Math.max(width, height)));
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

function legendOf(
  mapped: ReadonlySet<number>,
  {
    hasNoDataOrCloud,
    hasOutside,
  }: { readonly hasNoDataOrCloud: boolean; readonly hasOutside: boolean },
): CoverMap['legend'] {
  const unmapped = [
    ...(hasOutside ? ['outside the geometry'] : []),
    ...(hasNoDataOrCloud ? ['no data or cloud'] : []),
  ];
  return [
    ...Object.values(LAND_COVER)
      .filter(({ code }) => mapped.has(code))
      .map(({ color, label }) => ({ color, label })),
    ...(unmapped.length > 0 ? [{ color: MAP_NO_DATA_COLOR, label: unmapped.join(', or ') }] : []),
  ];
}
