/**
 * @fileoverview Chooses the pass to show or measure: the first usable one in a given order, else the one with the most clear ground.
 * @module services/selection/scene-picker
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { passAsRead } from '@/services/pixels/earth-search-copy.js';
import { THRESHOLDS } from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import { hasStripedGaps } from '@/services/selection/pass-order.js';
import {
  type CallBudget,
  isOver,
  startCallBudget,
  throwIfCancelled,
} from '@/services/shared/call-budget.js';
import { failureReason } from '@/services/shared/http.js';
import type {
  AreaCheck,
  Pass,
  PickResult,
  PickRule,
  PickStatus,
  ResolvedArea,
  ScenePicker,
  SeenPass,
  SkipReason,
} from '@/services/types.js';

/** One pass on its way through a pick. */
interface Candidate {
  readonly check?: AreaCheck;
  /** What the failed read threw. */
  failure?: McpError;
  /** Place in the order the caller gave. */
  readonly index: number;
  readonly pass: Pass;
  rejected?: SkipReason | undefined;
}

/** A candidate whose area was read. */
type Checked = Candidate & { readonly check: AreaCheck };

/** What every step of one pick works with. */
interface Pick {
  readonly area: ResolvedArea;
  /** Time of the whole call. It tells a cancelled call from one whose time is up. */
  readonly budget: CallBudget;
  /** Time of this pick, which ends no later than the call's. */
  readonly clock: CallBudget;
  readonly ctx: Context;
  readonly rule: PickRule;
}

/** Picks passes by reading them, a few side by side. */
export class AreaScenePicker implements ScenePicker {
  /**
   * Checks passes `rule.atOnce` at a time until one is usable. A pass whose read fails is set aside, and Landsat 7 passes with striped gaps are read after all others.
   *
   * The clock never makes it throw: when the time to pick, or the call's own, runs out, the answer is the best pass read so far. A pass read beside the chosen one but after it in the order is in `seen` without a judgment.
   * @throws the caller's abort reason when the caller cancelled
   * @throws `source_unavailable` when no pass could be read because the source is down
   */
  async pick(
    ordered: readonly Pass[],
    area: ResolvedArea,
    rule: PickRule,
    budget: CallBudget,
    ctx: Context,
  ): Promise<PickResult> {
    const totalMs = Math.min(rule.stopAfterMs, budget.remainingMs());
    using clock = startCallBudget(budget.signal, totalMs);
    const pick: Pick = { area, budget, clock, ctx, rule };
    const waiting = inReadingOrder(ordered).slice(0, rule.maxChecks);
    const read: Candidate[] = [];
    let isDown = false;
    while (waiting.length > 0 && !isDown && !isOver(clock)) {
      const batch = waiting
        .splice(0, rule.atOnce)
        .map((candidate) => readCandidate(candidate, pick));
      const answered = (await Promise.all(batch)).filter((candidate) => candidate !== undefined);
      const chosen = await firstUsable(answered, pick);
      // A failed read after the chosen pass says nothing about the choice, and counts as not read.
      const place = chosen ? answered.indexOf(chosen) : answered.length;
      read.push(...answered.filter(({ failure }, index) => index < place || !failure));
      throwIfCancelled(budget);
      if (chosen) return resultOf(usableStatus(chosen), chosen, read, ordered);
      isDown = answered.length > 0 && answered.every(({ failure }) => isSourceDown(failure));
    }
    throwIfCancelled(budget);

    const clearest = await mostClearGround(read, pick);
    if (clearest) return resultOf('best_available', clearest, read, ordered);
    if (ordered.length > 0 && !read.some(isChecked)) {
      if (!isDown && isOver(clock)) return resultOf('not_finished', undefined, read, ordered);
      // A pass the service does not have is no reason to fail. Any other failure would pass for an empty archive.
      const failed = read.find(
        ({ failure }) =>
          failureReason(failure) !== 'image_not_found' &&
          failureReason(failure) !== 'noaa_tile_limit',
      );
      if (failed) throw failed.failure;
    }
    return resultOf('none', undefined, read, ordered);
  }
}

/** Reads the area of a candidate. `undefined` when the time ran out first. */
async function readCandidate(
  candidate: Candidate,
  { area, budget, clock, ctx, rule }: Pick,
): Promise<Candidate | undefined> {
  const refusal = rule.refusals?.get(candidate.pass);
  if (refusal) return { ...candidate, failure: refusal, rejected: 'read_failed' };
  try {
    const check = await getServices().pixels.check(candidate.pass, area, clock, ctx);
    return { ...candidate, check, pass: passAsRead(candidate.pass, check) };
  } catch (failure) {
    throwIfCancelled(budget);
    if (isOver(clock)) return;
    if (!(failure instanceof McpError)) throw failure;
    if (failure.data?.status === 401 || failure.data?.status === 403)
      rule.refusals?.set(candidate.pass, failure);
    return { ...candidate, failure, rejected: 'read_failed' };
  }
}

/** The first candidate that meets the rule and holds values. The ones before it are marked with the reason they do not. */
async function firstUsable(
  candidates: readonly Candidate[],
  pick: Pick,
): Promise<Checked | undefined> {
  for (const candidate of candidates.filter(isChecked)) {
    candidate.rejected = objectionTo(candidate, pick.rule);
    if (!candidate.rejected && (await isSound(candidate, pick))) return candidate;
  }
  return;
}

/** Of the passes that hold pixels, the one with the most clear ground. The one earlier in the order wins a tie. */
async function mostClearGround(
  candidates: readonly Candidate[],
  pick: Pick,
): Promise<Checked | undefined> {
  const holding = candidates
    .filter(isChecked)
    .filter(({ rejected }) => rejected === 'area_cloud' || rejected === 'partial_cover')
    .sort((a, b) => clearGround(b) - clearGround(a) || a.index - b.index);
  for (const candidate of holding) {
    if (!(await isSound(candidate, pick))) continue;
    candidate.rejected = undefined;
    return candidate;
  }
  return;
}

/** Tests a candidate for damage and marks it when it fails. Without time for the test it counts as sound, because it is the best pass known. */
async function isSound(
  candidate: Checked,
  { area, budget, clock, ctx, rule }: Pick,
): Promise<boolean> {
  if (!rule.testDamage || isOver(clock)) return true;
  const { check, pass } = candidate;
  try {
    if (!(await getServices().pixels.isDamaged(pass, check, area, clock, ctx))) return true;
    candidate.rejected = 'damaged';
  } catch (failure) {
    throwIfCancelled(budget);
    if (isOver(clock)) return true;
    if (!(failure instanceof McpError)) throw failure;
    candidate.failure = failure;
    candidate.rejected = 'read_failed';
  }
  return false;
}

/** Why a checked pass is not usable, or `undefined` when it is. */
function objectionTo(
  { check, pass }: Checked,
  { judgesHaze, maxAreaCloud }: PickRule,
): SkipReason | undefined {
  if (check.covers === 0) return 'no_data';
  if (check.covers < THRESHOLDS.usableCoverPercent) return 'partial_cover';
  const hidden = judgesHaze && check.clear !== undefined ? 100 - check.clear : cloudOf(check, pass);
  return hidden > maxAreaCloud ? 'area_cloud' : undefined;
}

/** Cloud a pass is judged by, in percent: measured over the area, else the provider's figure, else none. Radar and NAIP need the cover only. */
function cloudOf({ cloud }: AreaCheck, pass: Pass): number {
  return needsCoverOnly(pass) ? 0 : (cloud ?? pass.sceneCloudPercent ?? 0);
}

/** Share of the area that is covered and clear, times 100. Where no class layer tells haze and shadow, all that is not cloud counts as clear. */
function clearGround({ check, pass }: Checked): number {
  return check.covers * (check.clear ?? 100 - cloudOf(check, pass));
}

function usableStatus({ check, pass }: Checked): PickStatus {
  return check.cloud !== undefined || needsCoverOnly(pass) ? 'usable' : 'cloud_unknown';
}

function needsCoverOnly({ source }: Pass): boolean {
  return source === 'sentinel-1' || source === 'naip';
}

function resultOf(
  status: PickStatus,
  chosen: Checked | undefined,
  read: readonly Candidate[],
  ordered: readonly Pass[],
): PickResult {
  const seen = read
    .toSorted((a, b) => a.index - b.index)
    .map(
      ({ check, pass, rejected, failure }): SeenPass => ({
        pass,
        ...(check && { check }),
        ...(rejected && { rejected }),
        ...(failure &&
          failureReason(failure) !== 'image_not_found' && {
            uncertain: failureReason(failure) === 'noaa_tile_limit' ? 'noaa_tile_limit' : true,
          }),
      }),
    );
  return {
    status,
    seen,
    notChecked: ordered.length - seen.length,
    ...(chosen && { check: chosen.check, pass: chosen.pass }),
  };
}

/** The order to read in. Landsat 7 passes with striped gaps come last, so one of them is used only when no other pass is usable. */
function inReadingOrder(ordered: readonly Pass[]): Candidate[] {
  const candidates = ordered.map((pass, index): Candidate => ({ index, pass }));
  return [
    ...candidates.filter(({ pass }) => !hasStripedGaps(pass)),
    ...candidates.filter(({ pass }) => hasStripedGaps(pass)),
  ];
}

function isChecked(candidate: Candidate): candidate is Checked {
  return candidate.check !== undefined;
}

function isSourceDown(failure: McpError | undefined): boolean {
  return failureReason(failure) === 'source_unavailable';
}
