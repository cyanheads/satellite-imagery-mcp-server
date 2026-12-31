/**
 * @fileoverview Chooses the pass that stands for a period, or says why none does.
 * @module mcp-server/tools/measure-area/period-pick
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { McpError } from '@cyanheads/mcp-ts-core/errors';
import { readFailure } from '@/mcp-server/tools/shared/in-turn.js';
import { roundPercent } from '@/mcp-server/tools/shared/outputs.js';
import { passAsRead } from '@/services/pixels/earth-search-copy.js';
import { LIMITS, THRESHOLDS } from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import { hasStripedGaps } from '@/services/selection/pass-order.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import { failureReason } from '@/services/shared/http.js';
import type { AreaCheck, Bbox, Pass, ResolvedArea } from '@/services/types.js';

/** Why a period has no row. */
export const GAP_REASONS = [
  'no_pass',
  'too_cloudy',
  'partial_cover',
  'damaged',
  'read_failed',
] as const;

/** The pass to measure for a period. */
export interface ChosenPass {
  check: AreaCheck;
  kind: 'pass';
  /** With the service its pixels came from. */
  pass: Pass;
}

/** A period without a usable pass. */
export interface Gap {
  /** Clear share of the area in the best pass read, in percent. */
  bestClear?: number;
  /** Box around the part that pass covers, with `partial_cover`. Absent when its gaps lie all over the area. */
  coversBbox?: Bbox;
  /** What the source threw, with `read_failed`. */
  failure?: McpError;
  /** A period with some evidence but an inconclusive search. */
  incomplete?: true;
  kind: 'gap';
  reason: (typeof GAP_REASONS)[number];
}

/** What a pass has to meet. */
export interface PeriodRule {
  area: ResolvedArea;
  /** Least clear share of the area in percent. */
  minClear: number;
}

/** A pass whose area was read. */
interface Candidate {
  readonly check: AreaCheck;
  /** Clear share of the whole area in percent. Ground the pass does not cover is not clear. */
  readonly clear: number;
  /** What the test for damage threw. */
  failure?: McpError;
  readonly pass: Pass;
  /** Set when the pass holds no values, or could not be tested for it. */
  rejected?: 'damaged' | 'read_failed';
}

/** What reading a few passes gave. */
interface Batch {
  readonly candidates: Candidate[];
  readonly failures: McpError[];
}

/**
 * The clearest pass of a period that covers enough of the area and meets the rule.
 *
 * Passes are read a few at a time, those with the least cloud by the provider's figure first, until one is clear enough or the limit of reads is reached. Landsat 7 passes with striped gaps are looked at only when no other pass is usable.
 * @throws the budget's abort reason, when the time is up or the caller left
 */
export async function pickForPeriod(
  passes: readonly Pass[],
  { area, minClear }: PeriodRule,
  budget: CallBudget,
  ctx: Context,
): Promise<ChosenPass | Gap> {
  if (passes.length === 0) return { kind: 'gap', reason: 'no_pass' };
  const clearEnough = Math.max(THRESHOLDS.clearEnoughPercent, minClear);
  const read: Candidate[] = [];
  const failures: McpError[] = [];
  let left: number = LIMITS.periodChecks;
  for (const group of readingGroups(passes)) {
    for (let next = 0; next < group.length && left > 0; next += LIMITS.periodChecksAtOnce) {
      const atOnce = Math.min(left, LIMITS.periodChecksAtOnce);
      const batch = await readPasses(group.slice(next, next + atOnce), area, budget, ctx);
      read.push(...batch.candidates);
      failures.push(...batch.failures);
      const isSourceDown =
        batch.candidates.length === 0 &&
        batch.failures.every((failure) => failureReason(failure) === 'source_unavailable');
      left = isSourceDown ? 0 : left - atOnce;
      const settled = await clearestSound(read, clearEnough, area, budget, ctx);
      if (settled) return settled;
    }
    const chosen = await clearestSound(read, minClear, area, budget, ctx);
    if (chosen) return chosen;
  }
  return gapAfter(read, failures);
}

async function readPasses(
  passes: readonly Pass[],
  area: ResolvedArea,
  budget: CallBudget,
  ctx: Context,
): Promise<Batch> {
  const batch: Batch = { candidates: [], failures: [] };
  await Promise.all(
    passes.map(async (pass) => {
      try {
        const check = await getServices().pixels.check(pass, area, budget, ctx);
        const clear = (check.covers * (check.clear ?? 0)) / 100;
        batch.candidates.push({ check, clear, pass: passAsRead(pass, check) });
      } catch (error) {
        batch.failures.push(readFailure(error, budget));
      }
    }),
  );
  return batch;
}

/** The clearest candidate that covers enough of the area, is clear enough, and holds values. The earlier pass wins a tie. */
async function clearestSound(
  candidates: readonly Candidate[],
  leastClear: number,
  area: ResolvedArea,
  budget: CallBudget,
  ctx: Context,
): Promise<ChosenPass | undefined> {
  const usable = candidates
    .filter(({ check }) => check.covers >= THRESHOLDS.usableCoverPercent)
    .filter(({ clear, rejected }) => !rejected && roundPercent(clear) >= leastClear)
    .sort(clearestFirst);
  for (const candidate of usable) {
    const { check, pass } = candidate;
    try {
      if (!(await getServices().pixels.isDamaged(pass, check, area, budget, ctx))) {
        return { kind: 'pass', check, pass };
      }
      candidate.rejected = 'damaged';
    } catch (error) {
      candidate.failure = readFailure(error, budget);
      candidate.rejected = 'read_failed';
    }
  }
  return;
}

/** Why no pass was usable, judged by the clearest one. */
function gapAfter(read: readonly Candidate[], failures: readonly McpError[]): Gap {
  const ordered = read.toSorted(clearestFirst);
  const best = ordered.find((candidate) => !candidate.failure);
  const failed = [...failures, ...ordered.flatMap(({ failure }) => failure ?? [])];
  if (!best) {
    const failure = failed.find((error) => failureReason(error) !== 'image_not_found') ?? failed[0];
    return {
      kind: 'gap',
      reason: 'read_failed',
      ...(failure && { failure }),
      ...(ordered[0] && { bestClear: ordered[0].clear }),
    };
  }
  if (failed.length > 0 && best.check.covers === 0) {
    return { kind: 'gap', reason: 'read_failed', incomplete: true, bestClear: best.clear };
  }
  const isPartial = best.check.covers < THRESHOLDS.usableCoverPercent;
  const reason = best.rejected ?? (isPartial ? 'partial_cover' : 'too_cloudy');
  const { coversBbox } = best.check;
  return {
    kind: 'gap',
    reason,
    bestClear: best.clear,
    ...(reason === 'partial_cover' && coversBbox && { coversBbox }),
    ...(failed.length > 0 && { incomplete: true }),
  };
}

function clearestFirst(a: Candidate, b: Candidate): number {
  return b.clear - a.clear || (a.pass.takenAt < b.pass.takenAt ? -1 : 1);
}

/** The passes in the order to read them: by the provider's cloud figure, with the Landsat 7 passes that have striped gaps in a second group. */
function readingGroups(passes: readonly Pass[]): Pass[][] {
  const byCloud = passes.toSorted(
    (a, b) => (a.sceneCloudPercent ?? 100) - (b.sceneCloudPercent ?? 100),
  );
  return [
    byCloud.filter((pass) => !hasStripedGaps(pass)),
    byCloud.filter((pass) => hasStripedGaps(pass)),
  ];
}
