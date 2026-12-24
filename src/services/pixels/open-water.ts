/**
 * @fileoverview Which ground is open water in an optical image, from two bands and the class layer.
 * @module services/pixels/open-water
 */

import { isClear, PIXEL_STATES } from '@/services/pixels/class-layers.js';
import { indexAt } from '@/services/raster/indices.js';
import { THRESHOLDS } from '@/services/reference/reference-tables.js';
import type { Reflectance } from '@/services/types.js';

/**
 * 1 for every pixel of clear open water, else 0.
 *
 * Snow and salt crust are bright in green and dark in shortwave infrared, as water is, so the index alone counts them. Ground classed as snow is left out, and bright ground counts only when the source's own class layer calls it water. That keeps shallow water over white sand, which is as bright as salt.
 * @param green Reflectance in green.
 * @param shortwave Reflectance in shortwave infrared 1.
 * @param states Values of `PIXEL_STATES`.
 */
export function openWater(
  green: Reflectance,
  shortwave: Reflectance,
  states: Uint8Array,
): Uint8Array {
  const bands = { a: green, b: shortwave };
  return states.map((state, pixel) => {
    const isBright = (green[pixel] ?? 0) >= THRESHOLDS.waterMaxGreen;
    const isGround = isClear(state) && state !== PIXEL_STATES.snow;
    const canBeWater = state === PIXEL_STATES.water || (isGround && !isBright);
    // No slack here: two equal bands give an index of exactly 0.
    return canBeWater && indexAt(bands, pixel) > THRESHOLDS.waterIndex ? 1 : 0;
  });
}
