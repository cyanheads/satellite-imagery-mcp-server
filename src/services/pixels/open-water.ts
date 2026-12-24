/**
 * @fileoverview Which ground is open water in an optical image, from two bands, the class layer, and what the undated layers say about the ground.
 * @module services/pixels/open-water
 */

import { isClear, PIXEL_STATES } from '@/services/pixels/class-layers.js';
import { indexAt } from '@/services/raster/indices.js';
import { bytesFrom } from '@/services/raster/pixel-values.js';
import { THRESHOLDS } from '@/services/reference/reference-tables.js';
import type { Reflectance, Terrain } from '@/services/types.js';

/**
 * 1 for every pixel of clear open water, else 0. Snow is never water. Two kinds of ground count:
 *
 * - **By the index:** green above shortwave infrared. Salt crust passes too, so bright ground counts only when the source's own class layer calls it water, which keeps shallow water over white sand. A shaded slope passes as well, and the elevation below a reservoir is that of its bed or its shore. So steep ground counts only where the record ever saw water, or where the source calls it water and the sun reached it, because some sources call shade water.
 * - **By the class:** what the source calls water, where it is usually water and dark in shortwave infrared. Deep clear water is so dark in green that a little sun glint turns its index around. The class alone would count lava.
 *
 * Without the record nothing counts by the class. Without the elevation no ground is steep.
 * @param green Reflectance in green.
 * @param shortwave Reflectance in shortwave infrared 1.
 * @param states Values of `PIXEL_STATES`.
 */
export function openWater(
  green: Reflectance,
  shortwave: Reflectance,
  states: Uint8Array,
  { occurrence, slopes }: Terrain,
): Uint8Array {
  const bands = { a: green, b: shortwave };
  return bytesFrom(states, (state, pixel) => {
    if (!isClear(state) || state === PIXEL_STATES.snow) return 0;
    const isClassed = state === PIXEL_STATES.water;
    const percent = occurrence?.[pixel] ?? 0;
    const isDark = (shortwave[pixel] ?? 0) < THRESHOLDS.waterClassMaxShortwave;
    if (isClassed && isDark && percent >= THRESHOLDS.usualWaterPercent) return 1;
    if (!isClassed && (green[pixel] ?? 0) >= THRESHOLDS.waterMaxGreen) return 0;
    // No slack here: two equal bands give an index of exactly 0.
    if (indexAt(bands, pixel) <= THRESHOLDS.waterIndex) return 0;
    if (slopes?.steep[pixel] !== 1 || percent >= THRESHOLDS.everWaterPercent) return 1;
    return isClassed && slopes.isSunlit(pixel) ? 1 : 0;
  });
}
