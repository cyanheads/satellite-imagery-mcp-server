/**
 * @fileoverview Chooses the two passes of a comparison: from one source for both sides, from one radar orbit, or from disaster releases when they show the area on both sides.
 * @module mcp-server/tools/compare-dates/pick-pair
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import {
  type Lists,
  type SideSearch,
  searchSides,
  sidesFilled,
} from '@/mcp-server/tools/compare-dates/search-sides.js';
import type { BothSides, SideName } from '@/mcp-server/tools/compare-dates/sides.js';
import { timeToPick } from '@/mcp-server/tools/get-image/find-picture.js';
import { LIMITS, PUBLISHERS, THRESHOLDS } from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import { startBeside } from '@/services/selection/beside.js';
import { isLikelyToCover } from '@/services/selection/pass-order.js';
import { reachDays, type SourceGroup } from '@/services/selection/search-scope.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import { failureReason } from '@/services/shared/http.js';
import type { Pass, PickResult, SceneSource, SeenPass } from '@/services/types.js';

/** What to choose a pair for. */
export interface PairRequest extends SideSearch {
  /** Sources to search, the next group only when the one before lacks passes on a side. */
  readonly groups: readonly SourceGroup[];
  readonly maxAreaCloud: number;
  /** True when disaster releases go before the sources of `groups`. */
  readonly prefersReleases: boolean;
  readonly searchDays: number;
}

/** The pass of one side, and the others that could take its place. */
export interface PickedSide extends Pick<PickResult, 'check' | 'notChecked' | 'pass' | 'status'> {
  /** Nearest first. Passes of other radar orbits come without a check, because they were not read. */
  readonly runnersUp: readonly SeenPass[];
}

/** Why disaster releases that exist on both sides were not used. `no_answer`: it is unknown whether there are any. */
export type ReleasesPassedOver = 'cover' | 'cloud' | 'time' | 'no_answer';

/** Both sides, and what the notice says about how they were found. */
export interface PickedPair extends BothSides<PickedSide> {
  readonly completeBackTo?: Lists['completeBackTo'];
  /** True when radar passes exist on both sides and none share an orbit. */
  readonly lacksSharedOrbit?: boolean;
  readonly releasesPassedOver?: ReleasesPassedOver | undefined;
  /** Sources searched, in the order they were tried. */
  readonly searched: readonly SceneSource[];
}

/**
 * Chooses both passes. Disaster releases are looked for beside the other sources, so that looking for them takes no time from those.
 * @throws `source_unavailable`
 */
export async function pickPair(
  request: PairRequest,
  budget: CallBudget,
  ctx: Context,
): Promise<PickedPair> {
  if (!request.prefersReleases) return await pickFromGroups(request, budget, ctx);
  using regular = startBeside(budget, (own) => pickFromGroups(request, own, ctx));
  const releases = await lookForReleases(request, budget, ctx);
  if (typeof releases === 'object') return releases;
  const outcome = await regular.end();
  if ('failure' in outcome) throw outcome.failure;
  return { ...outcome.value, releasesPassedOver: releases };
}

/** True for a side whose pass met the limits, as far as its source lets them be tested. */
export function isAccepted({ status }: Pick<PickedSide, 'status'>): boolean {
  return status === 'usable' || status === 'cloud_unknown';
}

/** Tries the groups of sources until one has passes on both sides, and else takes the first with passes on the most sides. */
async function pickFromGroups(
  request: PairRequest,
  budget: CallBudget,
  ctx: Context,
): Promise<PickedPair> {
  const reachOf = (source: SceneSource) => reachDays(source, request.searchDays);
  const searched: SceneSource[] = [];
  let best: { group: SourceGroup; lists: Lists } | undefined;
  for (const group of request.groups) {
    const lists = await searchSides(group, request, reachOf, budget, ctx);
    searched.push(...group);
    if (!best || sidesFilled(lists) > sidesFilled(best.lists)) best = { group, lists };
    if (sidesFilled(lists) === 2) break;
  }
  if (!best) throw new Error('A comparison needs a source to search.');
  const { group, lists } = best;
  const found = { completeBackTo: lists.completeBackTo, searched };
  if (group.includes('sentinel-1')) {
    return { ...found, ...(await pickOnOrbit(lists, request, budget, ctx)) };
  }
  const pick = group.length > 1 ? pickReleases : pickEach;
  return { ...found, ...(await pick(lists, request, budget, ctx)) };
}

/**
 * Looks for disaster releases that show the area on both sides and meet the cloud limit. Else says why the ones that touch the area on both sides were passed over, and nothing when there are none.
 */
async function lookForReleases(
  request: PairRequest,
  budget: CallBudget,
  ctx: Context,
): Promise<PickedPair | ReleasesPassedOver | undefined> {
  // The image before can be years old. The one after has to be as near as one of another source.
  const reachOf = (source: SceneSource, name: SideName) =>
    name === 'before' ? reachDays(source, request.searchDays) : request.searchDays;
  try {
    const lists = await searchSides(PUBLISHERS, request, reachOf, budget, ctx);
    if (sidesFilled(lists) < 2) return;
    const likely = onBoth((name) =>
      lists[name].filter((pass) => isLikelyToCover(pass, request.area)),
    );
    if (sidesFilled(likely) < 2) return 'cover';
    const pair = await pickReleases(likely, request, budget, ctx);
    const poor = [pair.before, pair.after].filter((side) => !isAccepted(side));
    if (poor.length === 0) return { ...pair, searched: PUBLISHERS };
    if (poor.some(({ status }) => status === 'not_finished')) return 'time';
    return poor.every(({ check }) => check && check.covers >= THRESHOLDS.usableCoverPercent)
      ? 'cloud'
      : 'cover';
  } catch (failure) {
    if (failureReason(failure) !== 'source_unavailable') throw failure;
    return 'no_answer';
  }
}

/** Two passes of one publisher when both meet the limits, the publisher with the nearest pass after first. Else the best of all publishers for each side. */
async function pickReleases(
  lists: Lists,
  request: PairRequest,
  budget: CallBudget,
  ctx: Context,
): Promise<BothSides<PickedSide>> {
  const publishers = new Set(lists.after.map(({ source }) => source));
  for (const publisher of publishers) {
    const own = onBoth((name) => lists[name].filter(({ source }) => source === publisher));
    if (sidesFilled(own) < 2) continue;
    const pair = await pickEach(own, request, budget, ctx);
    if (isAccepted(pair.before) && isAccepted(pair.after)) return pair;
  }
  // Checks are kept, so passes read above are not read again.
  return await pickEach(lists, request, budget, ctx);
}

/** The best pass of each side, whatever the other side has. */
async function pickEach(
  lists: BothSides<readonly Pass[]>,
  { area, maxAreaCloud, sides }: PairRequest,
  budget: CallBudget,
  ctx: Context,
  atOnce: number = LIMITS.checksAtOnce,
): Promise<BothSides<PickedSide>> {
  const pickSide = async (name: SideName): Promise<PickedSide> => {
    const rule = {
      atOnce,
      maxAreaCloud,
      maxChecks: LIMITS.compareChecksPerSide,
      stopAfterMs: timeToPick(budget, LIMITS.comparePickMs),
      // A pass the caller named is shown as it is.
      testDamage: sides[name].by !== 'scene',
    };
    const { seen, ...picked } = await getServices().picker.pick(
      lists[name],
      area,
      rule,
      budget,
      ctx,
    );
    const runnersUp = seen
      .filter(({ check, pass, rejected }) => {
        const holdsPixels = check !== undefined && check.covers > 0 && rejected !== 'damaged';
        return holdsPixels && pass.sceneId !== picked.pass?.sceneId;
      })
      .slice(0, LIMITS.maxRunnersUp);
    return { ...picked, runnersUp };
  };
  const [before, after] = await Promise.all([pickSide('before'), pickSide('after')]);
  return { before, after };
}

/**
 * Two radar passes of one orbit, because each orbit sees the ground from its own side. The orbits are tried in the order of `pairRadar` until both passes cover the area. Without a shared orbit one side stays empty.
 */
async function pickOnOrbit(
  lists: Lists,
  request: PairRequest,
  budget: CallBudget,
  ctx: Context,
): Promise<BothSides<PickedSide> & Pick<PickedPair, 'lacksSharedOrbit'>> {
  // Nearly every pass covers the area, so one is read at a time.
  const pickNearest = (from: BothSides<readonly Pass[]>) => pickEach(from, request, budget, ctx, 1);
  const withOthers = (pair: BothSides<PickedSide>) =>
    onBoth((name): PickedSide => ({ ...pair[name], runnersUp: otherOrbits(name, pair[name]) }));
  const otherOrbits = (name: SideName, { pass }: PickedSide): SeenPass[] =>
    lists[name]
      .filter(({ relativeOrbit }) => relativeOrbit !== pass?.relativeOrbit)
      .slice(0, LIMITS.maxRunnersUp)
      .map((other) => ({ pass: other }));

  const { picker } = getServices();
  let left: BothSides<readonly Pass[]> = lists;
  let best: BothSides<PickedSide> | undefined;
  for (;;) {
    const orbit = picker.pairRadar(left.before, left.after)?.after.relativeOrbit;
    if (orbit === undefined) break;
    const isOnOrbit = ({ relativeOrbit }: Pass) => relativeOrbit === orbit;
    const from = left;
    const pair = await pickNearest(onBoth((name) => from[name].filter(isOnOrbit)));
    if (isAccepted(pair.before) && isAccepted(pair.after)) return withOthers(pair);
    if (!best || leastCover(pair) > leastCover(best)) best = pair;
    left = onBoth((name) => from[name].filter((pass) => !isOnOrbit(pass)));
  }
  if (best) return withOthers(best);

  // The pass the caller named stays. Else the ground after says more than the ground before.
  const kept = request.sides.before.by === 'scene' || lists.after.length === 0 ? 'before' : 'after';
  const alone = onBoth((name) => (name === kept ? lists[name] : []));
  return { ...withOthers(await pickNearest(alone)), lacksSharedOrbit: sidesFilled(lists) === 2 };
}

/** Smaller of the shares the two passes cover. A side without a pass covers nothing. */
function leastCover({ after, before }: BothSides<PickedSide>): number {
  return Math.min(before.check?.covers ?? -1, after.check?.covers ?? -1);
}

function onBoth<T>(of: (name: SideName) => T): BothSides<T> {
  return { before: of('before'), after: of('after') };
}
