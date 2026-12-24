/**
 * @fileoverview The newest pass of every source over an area, for the notice of a call that found none.
 * @module mcp-server/tools/shared/newest-passes
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { getServices } from '@/services/registry.js';
import { settledLookup, startBeside } from '@/services/selection/beside.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import type { Pass, ResolvedArea, SceneSource } from '@/services/types.js';

/** Looks the newest passes up, whatever their date. `undefined` when the lookup fails operationally or the time is up: the call goes on without them. */
export async function newestPasses(
  area: ResolvedArea,
  budget: CallBudget,
  ctx: Context,
): Promise<ReadonlyMap<SceneSource, Pass> | undefined> {
  using lookup = startBeside(budget, (own) => getServices().catalog.latestBySource(area, own, ctx));
  return settledLookup(await lookup.end(), ctx, 'The lookup of newest passes failed.');
}
