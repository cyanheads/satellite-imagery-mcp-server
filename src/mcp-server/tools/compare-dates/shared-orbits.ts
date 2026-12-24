/**
 * @fileoverview The radar orbits that have a pass on both sides of a comparison, in the order to try them.
 * @module mcp-server/tools/compare-dates/shared-orbits
 */

import type { BothSides } from '@/mcp-server/tools/compare-dates/sides.js';
import { daysFrom, utcDay } from '@/mcp-server/tools/shared/dates.js';
import type { Days } from '@/services/selection/pass-order.js';
import type { Pass } from '@/services/types.js';

const DAY_MS = 86_400_000;

/** Radar passes of one side. */
export interface RadarSide {
  /** Days the side stands for. */
  readonly days: Days;
  /** In the order to read them, the one wanted most first. */
  readonly passes: readonly Pass[];
}

/**
 * Orbits with a pass on both sides, each judged by its first pass there. The one whose two passes lie the fewest days from the days wanted comes first, then the one with the fewest days between them, then the one with the earlier pass after.
 */
export function sharedOrbits({ after, before }: BothSides<RadarSide>): number[] {
  const orbits = new Set(after.passes.flatMap(({ relativeOrbit }) => relativeOrbit ?? []));
  const pairs = [...orbits].flatMap((orbit) => {
    const isOnOrbit = ({ relativeOrbit }: Pass) => relativeOrbit === orbit;
    const first = before.passes.find(isOnOrbit);
    const second = after.passes.find(isOnOrbit);
    if (!first || !second) return [];
    const astray = daysAstray(first, before.days) + daysAstray(second, after.days);
    return [{ apart: daysApart(first, second), astray, orbit, secondMs: timeOf(second) }];
  });
  return pairs
    .sort((a, b) => a.astray - b.astray || a.apart - b.apart || a.secondMs - b.secondMs)
    .map(({ orbit }) => orbit);
}

/** Days between a pass and the days wanted, whichever comes first. */
function daysAstray({ takenAt }: Pass, days: Days): number {
  return Math.abs(daysFrom(days, utcDay(takenAt)));
}

/** Whole days between two passes. Passes of one orbit come back within seconds of the same time of day. */
function daysApart(first: Pass, second: Pass): number {
  return Math.round((timeOf(second) - timeOf(first)) / DAY_MS);
}

function timeOf({ takenAt }: Pass): number {
  return Date.parse(takenAt);
}
