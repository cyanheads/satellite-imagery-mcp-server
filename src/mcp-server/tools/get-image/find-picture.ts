/**
 * @fileoverview Finds the pass to show and makes its picture: searches the sources of a request, orders their passes, picks one, and renders it.
 * @module mcp-server/tools/get-image/find-picture
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { type DateSpan, utcDay } from '@/mcp-server/tools/shared/dates.js';
import { thermalPasses } from '@/services/catalog/pass-grouping.js';
import { type Grid, pictureGrid } from '@/services/geo/grid.js';
import { LIMITS, SOURCES } from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import {
  clearestWithinFirst,
  coveringFirst,
  nearestFirst,
} from '@/services/selection/pass-order.js';
import { reachDays, type SourceGroup } from '@/services/selection/search-scope.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import { failureReason } from '@/services/shared/http.js';
import { withRasterSlot } from '@/services/shared/raster-gate.js';
import { addDays, today as todayUtc } from '@/services/shared/time.js';
import type {
  AreaCheck,
  DateWindow,
  Pass,
  PassSearch,
  PickResult,
  RenderedImage,
  ResolvedArea,
  SceneSource,
  SeenPass,
  View,
} from '@/services/types.js';

/** What to search. */
export interface ImageSearch {
  readonly groups: readonly SourceGroup[];
  readonly requested: DateSpan;
  readonly searchDays: number;
  readonly view?: View;
}

/** Passes to choose from. */
export interface Candidates extends Pick<PassSearch, 'completeBackTo' | 'copies'> {
  readonly failed?: readonly SceneSource[];
  /** In the order to read them. */
  readonly passes: readonly Pass[];
  /** Every source searched, in the order they were tried. */
  readonly searched: readonly SceneSource[];
  /** Widest window among the sources searched. */
  readonly window: DateWindow;
}

/** How to pick and draw. */
export interface ImageRule {
  readonly maxAreaCloud: number;
  readonly sizePx: number;
  /** Off for a pass the caller named, which is shown as it is. */
  readonly testDamage: boolean;
  readonly view: View;
}

/** A pass and its picture. */
export interface Shown {
  readonly check: AreaCheck;
  readonly grid: Grid;
  readonly pass: Pass;
  readonly rendered: RenderedImage;
}

/** Outcome of a pick, with the picture when a pass was found. */
export interface Found {
  readonly picked: PickResult;
  /** Every pass that was read and rejected, in the order they were tried. */
  readonly rejected: readonly SeenPass[];
  readonly shown?: Shown;
}

/**
 * Passes over the area around the date asked for. The next group of sources is searched only when the one before has none.
 * @throws `source_unavailable`
 */
export async function findCandidates(
  { groups, requested, searchDays, view }: ImageSearch,
  area: ResolvedArea,
  budget: CallBudget,
  ctx: Context,
): Promise<Candidates> {
  const searched: SceneSource[] = [];
  let found: PassSearch = { copies: new Map(), failed: [], passes: [] };
  let window: DateWindow = { to: requested.to };
  for (const sources of groups) {
    const windows = new Map(
      sources.map((source) => [source, windowAround(source, requested, searchDays)] as const),
    );
    found = await getServices().catalog.search(area, windows, budget, ctx);
    searched.push(...sources);
    // The sources of a group are of one kind, so their windows are equal.
    window = windows.values().next().value ?? window;
    if (found.passes.length > 0) break;
  }
  const { completeBackTo, copies, passes } = found;
  return {
    copies,
    failed: found.failed,
    searched,
    window,
    passes: coveringFirst(
      inOrder(view === 'temperature' ? thermalPasses(passes, area) : passes, requested),
      area,
    ),
    ...(completeBackTo && { completeBackTo }),
  };
}

/** A pass the caller named, as the one candidate. */
export function onlyCandidate(pass: Pass): Candidates {
  const window = { to: utcDay(pass.takenAt) };
  return { copies: new Map(), passes: [pass], searched: [pass.source], window };
}

/** Days a source is searched for a date: `searchDays` either side for a regular one. Nothing is newer than today, so `latest` looks back alone, and an occasional source is then searched over all its dates. */
export function windowAround(
  source: SceneSource,
  { from, kind, to }: DateSpan,
  searchDays: number,
): DateWindow {
  const today = todayUtc();
  if (kind === 'latest' && SOURCES[source].kind === 'occasional') return { to: today };
  const reach = reachDays(source, searchDays);
  const window = { from: addDays(from, -reach), to: addDays(to, reach) };
  return window.to > today ? { ...window, to: today } : window;
}

/**
 * Picks a pass and makes its picture. A pass whose picture the image service turns out not to have is set aside, and picking goes on without it.
 * @throws `source_unavailable`, `server_busy`
 */
export async function findPicture(
  { passes }: Pick<Candidates, 'passes'>,
  { maxAreaCloud, sizePx, testDamage, view }: ImageRule,
  area: ResolvedArea,
  budget: CallBudget,
  ctx: Context,
): Promise<Found> {
  const { picker, pixels } = getServices();
  const missing: SeenPass[] = [];
  for (;;) {
    const without = new Set(missing.map(({ pass }) => pass.sceneId));
    const picked = await picker.pick(
      passes.filter(({ sceneId }) => !without.has(sceneId)),
      area,
      {
        atOnce: LIMITS.checksAtOnce,
        judgesHaze: view === 'temperature',
        maxAreaCloud,
        maxChecks: LIMITS.imageChecks,
        stopAfterMs: timeToPick(budget, LIMITS.imagePickMs),
        testDamage,
      },
      budget,
      ctx,
    );
    const { check, pass, seen } = picked;
    const place = (sceneId: string) => passes.findIndex((other) => other.sceneId === sceneId);
    const found = {
      picked,
      rejected: [...missing, ...seen.filter(({ rejected }) => rejected)].sort(
        (a, b) => place(a.pass.sceneId) - place(b.pass.sceneId),
      ),
    };
    if (!pass || !check) return found;
    const grid = pictureGrid(area, sizePx, pass.nativeM);
    try {
      const rendered = await withRasterSlot(budget, () =>
        pixels.render(pass, check, grid, view, budget, ctx),
      );
      return { ...found, shown: { check, grid, pass, rendered } };
    } catch (failure) {
      if (failureReason(failure) !== 'image_not_found') throw failure;
      missing.push({ check, pass, rejected: 'read_failed' });
    }
  }
}

/**
 * Milliseconds left to pick passes.
 * @param pickMs Time from the start of the call at which picking stops, so that the pictures still get made.
 */
export function timeToPick(budget: CallBudget, pickMs: number): number {
  return Math.max(0, pickMs - (LIMITS.callMs - budget.remainingMs()));
}

/** The order the date asks for: nearest first, and within a month or a year the clearest first. */
function inOrder(passes: readonly Pass[], requested: DateSpan): Pass[] {
  return requested.kind === 'month' || requested.kind === 'year'
    ? clearestWithinFirst(passes, requested)
    : nearestFirst(passes, requested);
}
