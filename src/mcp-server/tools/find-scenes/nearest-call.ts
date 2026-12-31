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
import type { DateWindow, ResolvedArea, SceneSource } from '@/services/types.js';

/** A day that lists passes when it is given as `near_date` alone. */
export type NearestCall = { readonly day: string } & (
  | { readonly side?: never }
  | { readonly side: 'before' | 'after'; readonly source: SceneSource }
);

const isRegular = (source: SceneSource) => SOURCES[source].kind === 'regular';

/**
 * Keeps the end of the period when passes lie near it. Otherwise compare the closest pass on each side with that edge of the period.
 *
 * A search around a day has no limit in the sources that hold few images, so the end of the period also stands when one of their images is nearer to it than that first pass.
 * `undefined` when the lookup failed or ran out of time.
 * @param sources Sources listed whose newest image here is after the period.
 */
export async function nearestCall(
  sources: readonly SceneSource[],
  period: DateWindow,
  area: ResolvedArea,
  budget: CallBudget,
  ctx: Context,
): Promise<NearestCall | undefined> {
  if (sources.some(isRegular)) {
    using lookup = startBeside(budget, (own) => searchedCall(sources, period, area, own, ctx));
    const outcome = await lookup.endWithin(LIMITS.nearestCallWaitMs);
    const found = settledLookup(outcome, ctx, 'The search for the next passes failed.');
    if (found) return found;
  }
  // The other sources are searched without a limit around a day, so any day lists them.
  return sources.every(isRegular) ? undefined : { day: period.to };
}

/** Runs the search that the end of the period would make as `near_date`, and looks for the first pass after it when that finds none of a regular source. */
async function searchedCall(
  sources: readonly SceneSource[],
  { from, to }: DateWindow,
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
  const regular = sources.filter(isRegular);
  const firsts = await Promise.all(
    regular.map((source) => catalog.firstAfter(source, to, area, budget, ctx)),
  );
  const [first] = firsts
    .flatMap((pass) =>
      pass ? [{ day: utcDay(pass.takenAt), source: pass.source, side: 'after' as const }] : [],
    )
    .sort((a, b) => a.day.localeCompare(b.day));
  const daysToFirst = first ? daysBetween(to, first.day) : Number.POSITIVE_INFINITY;
  const isOtherNearer = passes.some(
    ({ takenAt }) => Math.abs(daysBetween(to, utcDay(takenAt))) <= daysToFirst,
  );
  if (isOtherNearer) return { day: to };
  if (!first || !from) return first;
  const earlier = regular.filter((source) => `${SOURCES[source].from}-01` < from);
  const lasts = await Promise.all(
    earlier.map((source) => catalog.lastBefore(source, from, area, budget, ctx)),
  );
  const [last] = lasts
    .flatMap((pass) =>
      pass ? [{ day: utcDay(pass.takenAt), source: pass.source, side: 'before' as const }] : [],
    )
    .sort((a, b) => b.day.localeCompare(a.day));
  return last && daysBetween(last.day, from) < daysToFirst ? last : first;
}
