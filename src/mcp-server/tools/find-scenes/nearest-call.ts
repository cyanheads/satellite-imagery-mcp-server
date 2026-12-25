/**
 * @fileoverview Finds the day to pass as `near_date` after a list that found nothing. The day is one whose search does list passes.
 * @module mcp-server/tools/find-scenes/nearest-call
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { readListRequest } from '@/mcp-server/tools/find-scenes/list-request.js';
import { daysBetween, utcDay } from '@/mcp-server/tools/shared/dates.js';
import { LIMITS, SOURCES } from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import { settledLookup, startBeside } from '@/services/selection/beside.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import type { ResolvedArea, SceneSource } from '@/services/types.js';

/** A day that lists passes when it is given as `near_date` alone. */
export interface NearestCall {
  readonly day: string;
  /** Source whose first pass after the period is from that day. Absent when the day is the end of the period itself. */
  readonly firstOf?: SceneSource;
}

const isRegular = (source: SceneSource) => SOURCES[source].kind === 'regular';

/**
 * Finds the day to go on with: the end of the period when passes lie near it, and else the day of the first pass after it.
 *
 * A search around a day has no limit in the sources that hold few images, so the end of the period also stands when one of their images is nearer to it than that first pass.
 * `undefined` when the lookup failed or ran out of time.
 * @param sources Sources listed that have an image of the area, all of them after the period.
 * @param to Last day of the period.
 */
export async function nearestCall(
  sources: readonly SceneSource[],
  to: string,
  area: ResolvedArea,
  budget: CallBudget,
  ctx: Context,
): Promise<NearestCall | undefined> {
  if (sources.some(isRegular)) {
    using lookup = startBeside(budget, (own) => searchedCall(sources, to, area, own, ctx));
    const outcome = await lookup.endWithin(LIMITS.nearestCallWaitMs);
    const found = settledLookup(outcome, ctx, 'The search for the next passes failed.');
    if (found) return found;
  }
  // The other sources are searched without a limit around a day, so any day lists them.
  return sources.every(isRegular) ? undefined : { day: to };
}

/** Runs the search that the end of the period would make as `near_date`, and looks for the first pass after it when that finds none of a regular source. */
async function searchedCall(
  sources: readonly SceneSource[],
  to: string,
  area: ResolvedArea,
  budget: CallBudget,
  ctx: Context,
): Promise<NearestCall | undefined> {
  const { catalog } = getServices();
  const { bySource } = readListRequest({ near_date: to, sort: 'newest', sources }).windowsUntil(
    undefined,
  );
  const { passes } = await catalog.search(area, bySource, budget, ctx);
  if (passes.some(({ source }) => isRegular(source))) return { day: to };
  const firsts = await Promise.all(
    sources.filter(isRegular).map(async (source): Promise<NearestCall[]> => {
      const pass = await catalog.firstAfter(source, to, area, budget, ctx);
      return pass ? [{ day: utcDay(pass.takenAt), firstOf: source }] : [];
    }),
  );
  const [first] = firsts.flat().sort((a, b) => (a.day < b.day ? -1 : 1));
  const daysToFirst = first ? daysBetween(to, first.day) : Number.POSITIVE_INFINITY;
  const isOtherNearer = passes.some(
    ({ takenAt }) => Math.abs(daysBetween(to, utcDay(takenAt))) <= daysToFirst,
  );
  return isOtherNearer ? { day: to } : first;
}
