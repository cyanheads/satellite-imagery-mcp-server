/**
 * @fileoverview Reads the class layer of Sentinel-2 finer than the grid it goes onto. The reduced copies inside its files hold averages of codes, and an average of two codes is a third that means something else.
 * @module services/pixels/class-detail
 */

import type { Grid } from '@/services/geo/grid.js';
import type { Crop } from '@/services/pixels/npy.js';
import { bytesFrom } from '@/services/raster/pixel-values.js';
import { SENTINEL_2_CLASS_FULL_M } from '@/services/reference/reference-tables.js';
import type { BandValues, LayerName, SceneSource } from '@/services/types.js';

/** Reads for every cell of a grid, along each side, that keep the class layer on the full image. 1 for a source whose reduced copies hold true codes. */
export function classDetail(
  { layers, source }: { readonly layers: readonly LayerName[]; readonly source: SceneSource },
  { pixelM }: Pick<Grid, 'pixelM'>,
  most: number,
): number {
  if (source !== 'sentinel-2' || !layers.includes('class')) return 1;
  return Math.min(most, Math.ceil(pixelM / SENTINEL_2_CLASS_FULL_M));
}

/**
 * The value in the middle of every cell.
 * @param crop A crop with `detail` times the columns and rows of the window.
 */
export function middleOfCells(
  { bands, mask }: Crop,
  { height, width }: { readonly height: number; readonly width: number },
  detail: number,
): Crop {
  const middle = detail >> 1;
  const pick = (values: BandValues): BandValues => {
    const picked = values.slice(0, width * height);
    for (let row = 0; row < height; row++) {
      const from = (row * detail + middle) * width * detail + middle;
      for (let column = 0; column < width; column++) {
        picked[row * width + column] = values[from + column * detail] ?? 0;
      }
    }
    return picked;
  };
  return { bands: bands.map(pick), mask: pick(mask) };
}

/** One crop out of two of the same window: the bands with the class layer put in as band `place`, and data where both have it. */
export function withClasses(bands: Crop, classes: Crop, place: number): Crop {
  return {
    bands: bands.bands.toSpliced(place, 0, ...classes.bands),
    mask: bytesFrom(bands.mask, (value, pixel) => (value && classes.mask[pixel] ? 1 : 0)),
  };
}
