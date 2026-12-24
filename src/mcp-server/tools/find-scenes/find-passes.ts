/**
 * @fileoverview Finds the passes that a call of `imagery_find_scenes` lists: those of a period, from the place where the page starts, or those named by ID.
 * @module mcp-server/tools/find-scenes/find-passes
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { ListRequest } from '@/mcp-server/tools/find-scenes/list-request.js';
import { eachSideBySide } from '@/mcp-server/tools/find-scenes/side-by-side.js';
import { inOrder, listName, readCursor, writeCursor } from '@/mcp-server/tools/shared/paging.js';
import { getServices } from '@/services/registry.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import { failureReason } from '@/services/shared/http.js';
import type { DateWindow, Pass, PassSearch, ResolvedArea } from '@/services/types.js';

/** Which page of a list to find. */
export interface PageInputs {
  readonly cursor?: string | undefined;
  /** Passes on a page. */
  readonly limit: number;
  /** Decides which passes the pages show, so a cursor holds for one value alone. */
  readonly maxAreaCloud?: number | undefined;
}

/** Passes to list, and what kept others out. */
export interface FoundPasses extends Pick<PassSearch, 'completeBackTo' | 'copies' | 'failed'> {
  /** Cursor of the next page, once that many of `passes` were passed. `undefined` when none remain. */
  readonly cursorAfter: (passed: number) => string | undefined;
  /** From the first pass of the page on, in the order of the list. */
  readonly passes: readonly Pass[];
  /** Days searched. Absent when the passes were named. */
  readonly period?: DateWindow;
  /** Passes on all pages, before the cloud limit. */
  readonly total: number;
  /** IDs whose source did not answer. */
  readonly unanswered: readonly string[];
  /** IDs that are malformed or name no pass over the area. */
  readonly unknown: readonly string[];
}

/**
 * Searches a period and goes to the place where the page starts.
 * @throws `cursor_mismatch`, `source_unavailable`
 */
export async function findInPeriod(
  request: ListRequest,
  { cursor, limit, maxAreaCloud }: PageInputs,
  area: ResolvedArea,
  budget: CallBudget,
  ctx: Context,
): Promise<FoundPasses> {
  // The box and not the name of a place, so that a caller can go on with the box the first page returned.
  const { bbox, geometry } = area;
  const list = listName(['imagery_find_scenes', bbox, geometry, request.identity, maxAreaCloud]);
  const place = readCursor(cursor, list, ctx, request.keyNumbers);
  const { bySource, period } = request.windowsUntil(place?.lastDay);
  const search = await getServices().catalog.search(area, bySource, budget, ctx);
  const passes = inOrder(search.passes, request.keyOf, place?.after);
  return {
    ...search,
    period,
    passes,
    total: search.passes.length,
    unanswered: [],
    unknown: [],
    cursorAfter: (passed) => {
      const last = passes[passed - 1];
      if (!last || passed >= passes.length) return;
      const offset = (place?.offset ?? 0) + passed;
      return writeCursor(list, { after: request.keyOf(last), lastDay: period.to, offset }, limit);
    },
  };
}

/**
 * Looks passes up by ID. They come in the order of the IDs, each once.
 * @throws `source_unavailable` when no pass was found and a source did not answer
 */
export async function findByName(
  sceneIds: readonly string[],
  area: ResolvedArea,
  budget: CallBudget,
  ctx: Context,
): Promise<FoundPasses> {
  const { catalog } = getServices();
  const found: (Pass | undefined)[] = [];
  const failures = new Map<string, unknown>();
  await eachSideBySide(sceneIds, async (sceneId, index) => {
    try {
      found[index] = await catalog.byId(sceneId, area, budget, ctx);
    } catch (error) {
      if (failureReason(error) !== 'source_unavailable') throw error;
      failures.set(sceneId, error);
    }
    return true;
  });
  // One pass has several IDs: its own, and the names of the products in it.
  const passes = new Map(found.flatMap((pass) => (pass ? [[pass.sceneId, pass] as const] : [])));
  if (passes.size === 0 && failures.size > 0) throw failures.values().next().value;
  return {
    passes: [...passes.values()],
    total: passes.size,
    copies: new Map(),
    failed: [],
    unanswered: [...failures.keys()],
    unknown: sceneIds.filter((sceneId, index) => !found[index] && !failures.has(sceneId)),
    cursorAfter: () => undefined,
  };
}
