/**
 * @fileoverview The switch that sends Sentinel-2 work to Earth Search while Planetary Computer does not answer. Searches and pixel reads share it, so one failure moves both.
 * @module services/shared/earth-search-switch
 */

import { failureReason } from '@/services/shared/http.js';

/** Time after a failure in which Planetary Computer is not asked for Sentinel-2. */
const PAUSE_MS = 60_000;

let pausedUntil = 0;

/**
 * Runs Sentinel-2 work on Planetary Computer, or on Earth Search when Planetary Computer fails or failed within the last 60 s.
 * Only `source_unavailable` switches. A missing image, a refused request, a cancelled call, and a call out of time are thrown as they are.
 * @throws what `onEarthSearch` throws, once it ran
 */
export async function withEarthSearchFallback<T>(
  onPlanetaryComputer: () => Promise<T>,
  onEarthSearch: () => Promise<T>,
): Promise<T> {
  if (performance.now() >= pausedUntil) {
    try {
      return await onPlanetaryComputer();
    } catch (error) {
      if (failureReason(error) !== 'source_unavailable') throw error;
      pausedUntil = performance.now() + PAUSE_MS;
    }
  }
  return await onEarthSearch();
}
