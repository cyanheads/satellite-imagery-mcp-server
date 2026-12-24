/**
 * @fileoverview Surface reflectance from the values the optical sources store.
 * @module services/raster/reflectance
 */

import { floatsFrom } from '@/services/raster/pixel-values.js';
import { REFLECTANCE_ENCODING, THRESHOLDS } from '@/services/reference/reference-tables.js';
import type { BandValues, Reflectance } from '@/services/types.js';

/**
 * Reflectance of one optical band, held at `THRESHOLDS.minReflectance` so that an index never divides by 0.
 * @param values A band as `PixelService.readLayers` returns it: Sentinel-2 without its offset, Landsat as stored. Pixels without data come out at the lower limit, so mask them by `LayerStack.valid`.
 */
export function toReflectance(
  values: BandValues,
  source: keyof typeof REFLECTANCE_ENCODING,
): Reflectance {
  const { add, scale } = REFLECTANCE_ENCODING[source];
  return floatsFrom(values, (value) => Math.max(THRESHOLDS.minReflectance, value * scale - add));
}
