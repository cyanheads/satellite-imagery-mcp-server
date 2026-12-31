/**
 * @fileoverview Lists images of the area that are sharper than the one shown. The lookup runs beside the rest of the call and never fails it.
 * @module mcp-server/tools/get-image/sharper
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { windowAround } from '@/mcp-server/tools/get-image/find-picture.js';
import { type DateSpan, utcDay } from '@/mcp-server/tools/shared/dates.js';
import { roundPercent, roundPixelM } from '@/mcp-server/tools/shared/outputs.js';
import { listed } from '@/mcp-server/tools/shared/picture-notices.js';
import {
  isNonCommercial,
  LIMITS,
  SCENE_SOURCES,
  SOURCES,
  THRESHOLDS,
} from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import { coverByOutline, nearestFirst, partReached } from '@/services/selection/pass-order.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import type { Pass, PassSearch, ResolvedArea, SceneSource, SeenPass } from '@/services/types.js';

/** What the lookup found: passes nearest the date first, and the sources that did not answer. */
export type SharperLookup = Pick<PassSearch, 'failed' | 'passes'>;

/** Sources that hold a few sharp images of some places. */
const SHARP_SOURCES: readonly SceneSource[] = SCENE_SOURCES.filter(
  (source) => SOURCES[source].kind === 'occasional',
);

/**
 * Searches every sharp source around a date.
 * @throws `source_unavailable` when none answered
 */
export async function searchSharper(
  requested: DateSpan,
  area: ResolvedArea,
  budget: CallBudget,
  ctx: Context,
): Promise<SharperLookup> {
  // The number of days counts for regular sources alone.
  const windows = new Map(
    SHARP_SOURCES.map((source) => [source, windowAround(source, requested, 0)] as const),
  );
  const { failed, passes } = await getServices().catalog.search(area, windows, budget, ctx);
  return { failed, passes: nearestFirst(passes, requested) };
}

/** Says which sources the list of sharper images lacks. */
export function missingSharperNotice(lookup: SharperLookup | undefined): string | undefined {
  const missing = lookup?.failed ?? SHARP_SOURCES;
  if (missing.length === 0) return;
  const names = listed(missing, 'conjunction');
  if (lookup && missing.includes('noaa'))
    return `The sharper image search of ${names} was incomplete. Call imagery_find_scenes with sources set to ${names} to retry.`;
  return `Sharper images from ${names} are not listed, because the lookup did not finish. Call imagery_find_scenes with sources set to ${names} for them.`;
}

/** Passes are nearest first. Stop weighing a source once a finer pass covers enough. */
export function sharperThan(
  pixelM: number,
  { passes }: SharperLookup,
  area: ResolvedArea,
  rejected: readonly SeenPass[] = [],
) {
  const emptyFlights = new Set(
    rejected
      .filter(({ pass, check }) => pass.source === 'noaa' && check?.covers === 0)
      .map(({ pass }) => pass.sceneId),
  );
  const best = new Map<SceneSource, { pass: Pass; cover: number }>();
  for (const pass of passes) {
    if (pass.nativeM >= pixelM || emptyFlights.has(pass.sceneId)) continue;
    const previous = best.get(pass.source);
    if (previous && previous.cover >= THRESHOLDS.usableCoverPercent) continue;
    const cover = coverByOutline(pass, area);
    if (roundPercent(cover) > 0 && (!previous || cover > previous.cover))
      best.set(pass.source, { pass, cover });
  }
  return SHARP_SOURCES.flatMap((source) => best.get(source) ?? [])
    .slice(0, LIMITS.maxSharper)
    .map(({ pass, cover }) => {
      const { license, nativeM, sceneId, takenAt } = pass;
      const part = pass.source !== 'noaa' && partReached(pass, area);
      return {
        scene_id: sceneId,
        date: utcDay(takenAt),
        m_per_px: roundPixelM(nativeM),
        covers_area_percent: roundPercent(cover),
        ...(part && { covers_bbox: [...part] }),
        license,
        non_commercial: isNonCommercial(license),
      };
    });
}
