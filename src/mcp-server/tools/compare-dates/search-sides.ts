/**
 * @fileoverview Lists the passes that can fill each side of a comparison, in the order to read them.
 * @module mcp-server/tools/compare-dates/search-sides
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { validationError } from '@cyanheads/mcp-ts-core/errors';
import {
  type BothSides,
  isDay,
  type Side,
  type SideName,
  sideWindow,
} from '@/mcp-server/tools/compare-dates/sides.js';
import type { DateSpan } from '@/mcp-server/tools/shared/dates.js';
import { thermalPasses } from '@/services/catalog/pass-grouping.js';
import { getServices } from '@/services/registry.js';
import { coveringFirst, nearestFirst } from '@/services/selection/pass-order.js';
import type { SourceGroup } from '@/services/selection/search-scope.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import type {
  DateWindow,
  Pass,
  PassSearch,
  ResolvedArea,
  SceneSource,
  View,
} from '@/services/types.js';

/** What the search of both sides needs to know. */
export interface SideSearch {
  readonly area: ResolvedArea;
  readonly event: DateSpan | undefined;
  readonly sides: BothSides<Side>;
  readonly view?: View;
}

/** Passes of each side, in the order to read them. */
export interface Lists extends BothSides<readonly Pass[]> {
  /** First day the search holds every pass from, when it stopped at the most records one search returns. */
  readonly completeBackTo?: string | undefined;
  readonly failed?: readonly SceneSource[];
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
  const listOf = async (
    name: SideName,
  ): Promise<Pick<PassSearch, 'completeBackTo' | 'passes' | 'failed'>> => {
    const side = sides[name];
    const eligible = (passes: Pass[]) =>
      search.view === 'temperature' ? thermalPasses(passes, area) : passes;
    if (side.by === 'scene') {
      const passes = eligible([side.pass]);
      if (!passes.length)
        throw validationError(
          `${name} is ${side.pass.sceneId}, which has no L2SP surface temperature band with pixel QA here.`,
          {
            reason: 'view_not_available',
            recovery: {
              hint: 'Choose another Landsat pass with lwir11 or lwir in imagery_find_scenes, or leave view out.',
            },
          },
        );
      return { passes, failed: [] };
    }
    const windows = new Map<SceneSource, DateWindow>();
    for (const source of sources) {
      const window = sideWindow(name, sides, event, reachOf(source, name));
      if (window) windows.set(source, window);
    }
    if (windows.size === 0) return { passes: [], failed: [] };
    const found = await getServices().catalog.search(area, windows, budget, ctx);
    return { ...found, passes: coveringFirst(inOrder(eligible(found.passes), name, side), area) };
  };
  const [before, after] = await Promise.all([listOf('before'), listOf('after')]);
  const cuts = [before, after].flatMap(({ completeBackTo }) => completeBackTo ?? []);
  return {
    before: before.passes,
    after: after.passes,
    completeBackTo: cuts.sort().at(-1),
    failed: [...new Set([...before.failed, ...after.failed])],
  };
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
