/**
 * @fileoverview Listed disaster releases missing from the searched copy over an area, for the notice of an image tool that found none.
 * @module mcp-server/tools/shared/missing-disasters
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { getServices } from '@/services/registry.js';
import { settledLookup, startBeside } from '@/services/selection/beside.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import type { MissingRelease, Publisher, ResolvedArea } from '@/services/types.js';

/** Looks up listed events of `publishers` covering `area` that are verified missing from the searched copy. Returns empty when none apply or the lookup fails operationally. */
export async function missingDisasters(
  area: Pick<ResolvedArea, 'bbox' | 'geometry'>,
  publishers: readonly Publisher[],
  budget: CallBudget,
  ctx: Context,
): Promise<readonly MissingRelease[]> {
  if (publishers.length === 0) return [];
  using lookup = startBeside(budget, (own) =>
    getServices().disasters.missingAt(area, publishers, own, ctx),
  );
  return (
    settledLookup(await lookup.end(), ctx, 'The lookup of missing disaster events failed.') ?? []
  );
}
