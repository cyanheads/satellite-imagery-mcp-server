/**
 * @fileoverview Lists the passes that can fill each side of a comparison, in the order to read them.
 * @module mcp-server/tools/compare-dates/search-sides
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import {
  type BothSides,
  isDay,
  type Side,
  type SideName,
  sideWindow,
} from '@/mcp-server/tools/compare-dates/sides.js';
import type { DateSpan } from '@/mcp-server/tools/shared/dates.js';
import { getServices } from '@/services/registry.js';
import { coveringFirst, nearestFirst } from '@/services/selection/pass-order.js';
import type { SourceGroup } from '@/services/selection/search-scope.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import type { DateWindow, Pass, PassSearch, ResolvedArea, SceneSource } from '@/services/types.js';

/** What the search of both sides needs to know. */
export interface SideSearch {
  readonly area: ResolvedArea;
  readonly event: DateSpan | undefined;
  readonly sides: BothSides<Side>;
}

/** Passes of each side, in the order to read them. */
export interface Lists extends BothSides<readonly Pass[]> {
  /** First day the search holds every pass from, when it stopped at the most records one search returns. */
  readonly completeBackTo?: string | undefined;
}

/**
 * Searches the sources for every side that is not a pass already.
 * @param reachOf Days to look around a date in a source.
 * @throws `source_unavailable`
 */
export async function searchSides(
  sources: SourceGroup,
  search: SideSearch,
  reachOf: (source: SceneSource, name: SideName) => number,
  budget: CallBudget,
  ctx: Context,
): Promise<Lists> {
  const { area, event, sides } = search;
  const listOf = async (name: SideName): Promise<Pick<PassSearch, 'completeBackTo' | 'passes'>> => {
    const side = sides[name];
    if (side.by === 'scene') return { passes: [side.pass] };
    const windows = new Map<SceneSource, DateWindow>();
    for (const source of sources) {
      const window = sideWindow(name, sides, event, reachOf(source, name));
      if (window) windows.set(source, window);
    }
    if (windows.size === 0) return { passes: [] };
    const found = await getServices().catalog.search(area, windows, budget, ctx);
    return { ...found, passes: coveringFirst(inOrder(found.passes, name, side), area) };
  };
  const [before, after] = await Promise.all([listOf('before'), listOf('after')]);
  const cuts = [before, after].flatMap(({ completeBackTo }) => completeBackTo ?? []);
  return { before: before.passes, after: after.passes, completeBackTo: cuts.sort().at(-1) };
}

/** Number of sides with a pass to read. */
export function sidesFilled({ after, before }: BothSides<readonly Pass[]>): number {
  return Number(before.length > 0) + Number(after.length > 0);
}

/**
 * The order a side asks for: nearest first for a day. Away from an event, and within a month, a year, or a range, the passes nearest the other side come first.
 * @param passes Newest first.
 */
function inOrder(passes: readonly Pass[], name: SideName, side: Side): readonly Pass[] {
  if (side.by === 'date' && isDay(side)) return nearestFirst(passes, side.span);
  return name === 'before' ? passes : passes.toReversed();
}
