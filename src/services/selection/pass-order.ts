/**
 * @fileoverview The orders in which passes are read until one is usable. Every function returns a new list and keeps the order it was given among equals.
 * @module services/selection/pass-order
 */

import { suppliedShares } from '@/services/geo/footprint.js';
import { SOURCES, THRESHOLDS } from '@/services/reference/reference-tables.js';
import { DAY_MS } from '@/services/shared/time.js';
import type { DateWindow, Pass, ResolvedArea } from '@/services/types.js';

/** A first and a last UTC day as YYYY-MM-DD, both included. */
export type Days = Required<Pick<DateWindow, 'from' | 'to'>>;

/** Smallest time distance from the days first. A pass within them has distance 0. */
export function nearestFirst(passes: readonly Pass[], days: Days): Pass[] {
  return passes.toSorted((a, b) => distanceMs(a, days) - distanceMs(b, days));
}

/** Passes within the days first, by the provider's cloud figure with the lowest first, where one without a figure counts as fully cloudy. Then the others, nearest first. */
export function clearestWithinFirst(passes: readonly Pass[], days: Days): Pass[] {
  const cloudOf = ({ sceneCloudPercent = 100 }: Pass) => sceneCloudPercent;
  return passes.toSorted((a, b) => {
    const distance = distanceMs(a, days) - distanceMs(b, days);
    return distance === 0 && distanceMs(a, days) === 0 ? cloudOf(a) - cloudOf(b) : distance;
  });
}

/** Passes of regular sources as they are, and of occasional ones those first whose footprints hold enough of the area to be usable. */
export function coveringFirst(passes: readonly Pass[], area: ResolvedArea): Pass[] {
  const isLikely = (pass: Pass) =>
    SOURCES[pass.source].kind === 'regular' || isLikelyToCover(pass, area);
  const likely = new Set(passes.filter(isLikely));
  return [...likely, ...passes.filter((pass) => !likely.has(pass))];
}

/** Whether the outlines of a pass hold as much of the area as a usable pass covers. The pixels decide in the end: an outline can run around ground the image leaves empty. */
export function isLikelyToCover(pass: Pass, area: ResolvedArea): boolean {
  return coverByOutline(pass, area) >= THRESHOLDS.usableCoverPercent;
}

/** Percent of an area that lies inside the outlines of a pass. */
export function coverByOutline({ records }: Pass, area: ResolvedArea): number {
  const outlines = records.map(({ footprint }) => footprint);
  return 100 * suppliedShares(outlines, area).reduce((sum, share) => sum + share, 0);
}

function distanceMs({ takenAt }: Pass, { from, to }: Days): number {
  const takenMs = Date.parse(takenAt);
  return Math.max(0, Date.parse(from) - takenMs, takenMs - (Date.parse(to) + DAY_MS));
}
