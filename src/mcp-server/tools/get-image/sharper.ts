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
} from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import { coverByOutline, nearestFirst, partReached } from '@/services/selection/pass-order.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import type { PassSearch, ResolvedArea, SceneSource } from '@/services/types.js';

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
  return `Sharper images from ${names} are not listed, because the lookup did not finish. Call imagery_find_scenes with sources set to ${names} for them.`;
}

/** The nearest image of each source whose pixels are finer than the size given in meters, with the part of the area its outline reaches. */
export function sharperThan(pixelM: number, { passes }: SharperLookup, area: ResolvedArea) {
  const finer = passes.filter(({ nativeM }) => nativeM < pixelM);
  return SHARP_SOURCES.flatMap((source) => finer.find((pass) => pass.source === source) ?? [])
    .slice(0, LIMITS.maxSharper)
    .map((pass) => {
      const { license, nativeM, sceneId, takenAt } = pass;
      const part = partReached(pass, area);
      return {
        scene_id: sceneId,
        date: utcDay(takenAt),
        m_per_px: roundPixelM(nativeM),
        covers_area_percent: roundPercent(coverByOutline(pass, area)),
        ...(part && { covers_bbox: [...part] }),
        license,
        non_commercial: isNonCommercial(license),
      };
    });
}
