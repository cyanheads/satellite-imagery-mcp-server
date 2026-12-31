/**
 * @fileoverview Measures the entries of a series: chooses a pass for each, then reads and counts the chosen ones, oldest first, and keeps what is finished when the time is up.
 * @module mcp-server/tools/measure-area/measure-series
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import {
  changeBetween,
  figuresOf,
  type Ground,
  type GroundChange,
  type GroundFigures,
  groundOf,
  layersOf,
} from '@/mcp-server/tools/measure-area/ground.js';
import {
  type ChosenPass,
  type Gap,
  type PeriodRule,
  pickForPeriod,
} from '@/mcp-server/tools/measure-area/period-pick.js';
import type { Entry, SeriesSource } from '@/mcp-server/tools/measure-area/series.js';
import {
  ifReadable,
  readFailure,
  unlessTimeIsUp,
  workInTurn,
} from '@/mcp-server/tools/shared/in-turn.js';
import type { MeasuredArea } from '@/mcp-server/tools/shared/measured-area.js';
import {
  readTerrain,
  type TerrainReading,
  type TerrainSources,
} from '@/mcp-server/tools/shared/terrain.js';
import { passDay } from '@/services/catalog/pass-grouping.js';
import { passAsRead } from '@/services/pixels/earth-search-copy.js';
import { temperatureLayers } from '@/services/raster/temperature.js';
import { LIMITS } from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import { type CallBudget, startCallBudget } from '@/services/shared/call-budget.js';
import { failureReason } from '@/services/shared/http.js';
import { withRasterSlot } from '@/services/shared/raster-gate.js';
import type { Measure, Pass, WaterRecord } from '@/services/types.js';

/** What to measure, on which ground, and by which rule a pass is chosen. */
export interface MeasureRequest extends PeriodRule {
  measure: Measure;
  measured: MeasuredArea;
  source: SeriesSource;
}

/** An entry with a measured pass. */
export interface Row {
  /** Day of the pass in UTC, as its ID gives it. */
  date: string;
  figures: GroundFigures;
  kind: 'row';
  pass: Pass;
}

/** An entry the call finished. */
export interface FinishedEntry {
  entry: Entry;
  outcome: Gap | Row;
}

/** The rows of a series, oldest first. */
export function rowsOf(finished: readonly FinishedEntry[]): Row[] {
  return finished.flatMap(({ outcome }) => (outcome.kind === 'row' ? [outcome] : []));
}

/** What one call found out about a series. */
export interface MeasuredSeries {
  /** From the first row to the last. Absent with fewer than two rows, or when no ground was clear in both. */
  change?: GroundChange & { from: string; to: string };
  /** Oldest first, without a break. */
  finished: readonly FinishedEntry[];
  /** The undated layers the rows of `open_water` go by. Absent without a row. */
  terrain?: TerrainSources;
  /** Label of the first entry the time did not reach. */
  unfinished?: string;
  /** Read for `open_water`. Absent when it could not be. */
  waterRecord?: WaterRecord;
}

/** Time the search for passes leaves for the reads: a first part, one more for every pass chosen, and never more than half of the call. */
const READS_MS = { first: 10_000, perPass: 5000, most: LIMITS.callMs / 2 } as const;

/** Time kept back at the end for the change between the first and the last row, and the answer. */
const CLOSING_MS = 1000;

/** Requests that keep the queue of a host busy: those it runs at once, and as many waiting. */
const REQUESTS_AHEAD = 2 * LIMITS.requestsPerHost;

/**
 * Works through the entries of a series. A raster slot is held for the reads alone, never for the choices.
 *
 * All passes are chosen before the first is read, which takes one slot for all reads. Passes that take many requests are read as soon as they are chosen, because the choices for later entries could use up the time for the first row.
 * @throws `source_unavailable` when the source answered for no entry, and `server_busy` when no slot was free for the first reads
 */
export async function measureSeries(
  entries: readonly Entry[],
  request: MeasureRequest,
  budget: CallBudget,
  ctx: Context,
): Promise<MeasuredSeries> {
  using clock = startCallBudget(budget.signal, Math.max(0, budget.remainingMs() - CLOSING_MS));
  const isSinglePass = entries.every(({ passes }) => passes.length <= 1);
  const choicesAtOnce = periodsAtOnce(entries, isSinglePass ? 1 : LIMITS.periodChecksAtOnce);
  const readsAtOnce = periodsAtOnce(entries, LIMITS.periodChecksAtOnce);
  const grounds: (Ground | undefined)[] = [];
  const outcomes: (Gap | Row | undefined)[] = [];
  const isOpenWater = request.measure === 'open_water';
  let waterRecord: WaterRecord | undefined;
  /** Read once, beside the first passes, for every row of the call. */
  let terrain: Promise<TerrainReading> | undefined;
  let sources: TerrainSources | undefined;

  const turnSize = readsAtOnce === 1 ? choicesAtOnce : entries.length;
  for (let start = 0; start < entries.length; start += turnSize) {
    const turn = entries.slice(start, start + turnSize);
    const hasAnswered = outcomes.some((outcome) => outcome && isAnswer(outcome));
    const picks = await choosePasses(
      turn,
      request,
      { atOnce: choicesAtOnce, hasAnswered },
      budget,
      ctx,
    );
    picks.forEach((pick, index) => {
      if (pick?.kind === 'gap') outcomes[start + index] = pick;
    });
    const chosen = picks
      .slice(0, finishedCount(turn, picks))
      .flatMap((pick, index) => (pick?.kind === 'pass' ? [{ index: start + index, pick }] : []));
    const readRows = () =>
      workInTurn(chosen, readsAtOnce, clock, async ({ index, pick }, shared) => {
        const { ground, outcome } = await readRow(pick, terrain, request, shared, ctx);
        grounds[index] = ground;
        outcomes[index] = outcome;
        dropMiddle(grounds, finishedCount(entries, outcomes));
        return true;
      });
    const readsRecord = start === 0 && isOpenWater;
    if ((chosen.length > 0 || readsRecord) && !budget.expired) {
      const readAll = () => {
        if (isOpenWater && chosen.length > 0) {
          // The rows wait for it, so half of the time stays theirs.
          terrain ??= readTerrain(request.measured.grid, clock.remainingMs() / 2, clock, ctx);
        }
        return Promise.all([
          readsRecord
            ? ifReadable(clock, () => getServices().water.read(request.area, clock, ctx))
            : undefined,
          terrain,
          readRows(),
        ]);
      };
      try {
        const read = await unlessTimeIsUp(clock, () => withRasterSlot(clock, readAll));
        waterRecord ??= read?.[0];
        sources ??= read?.[1];
      } catch (error) {
        // The rows of earlier turns stand, and the next call goes on from there.
        if (start === 0 || failureReason(error) !== 'server_busy') throw error;
      }
    }
    if (turn.some((_, index) => !outcomes[start + index])) break;
  }

  const count = finishedCount(entries, outcomes);
  const finished = entries.slice(0, count).flatMap((entry, index): FinishedEntry[] => {
    const outcome = outcomes[index];
    return outcome ? [{ entry, outcome }] : [];
  });
  throwIfSourceIsDown(finished);
  const change = changeOver(finished, grounds, request.measured);
  const unfinished = entries[count]?.label;
  return {
    finished,
    ...(change && { change }),
    ...(sources && rowsOf(finished).length > 0 && { terrain: sources }),
    ...(unfinished && { unfinished }),
    ...(waterRecord && { waterRecord }),
  };
}

/**
 * The pass of every entry, or why it has none. `undefined` from the entry on whose search would run into the time for the reads.
 * @param hasAnswered True when the source answered for an entry of an earlier turn.
 */
async function choosePasses(
  entries: readonly Entry[],
  rule: PeriodRule,
  { atOnce, hasAnswered }: { atOnce: number; hasAnswered: boolean },
  budget: CallBudget,
  ctx: Context,
): Promise<(ChosenPass | Gap | undefined)[]> {
  let answered = hasAnswered;
  let chosen = 0;
  let failed = 0;
  return await workInTurn(entries, atOnce, budget, async ({ passes }, shared) => {
    const forReadsMs = Math.min(READS_MS.most, READS_MS.first + chosen * READS_MS.perPass);
    const leftMs = shared.remainingMs() - forReadsMs;
    if (leftMs <= 0) return;
    using clock = startCallBudget(shared.signal, leftMs);
    const pick = await unlessTimeIsUp(clock, () => pickForPeriod(passes, rule, clock, ctx));
    if (!pick) return;
    if (pick.kind === 'pass') chosen++;
    answered ||= isAnswer(pick);
    if (pick.kind === 'gap' && failureReason(pick.failure) === 'source_unavailable') {
      failed++;
      // As many failures as periods side by side, and not one answer: the source is down, and the rest would only wait for it.
      if (!answered && failed >= atOnce) throw pick.failure;
    }
    return pick;
  });
}

/**
 * Reads one chosen pass and counts it. The ground comes along for the change between two rows.
 * @param terrain Under way for `open_water` alone.
 */
async function readRow(
  { check, pass }: ChosenPass,
  terrain: Promise<TerrainReading> | undefined,
  { measure, measured, minClear, source }: MeasureRequest,
  budget: CallBudget,
  ctx: Context,
): Promise<{ ground?: Ground; outcome: Gap | Row }> {
  let ground: Ground;
  let measuredPass: Pass;
  try {
    const layers =
      measure === 'surface_temperature'
        ? temperatureLayers(pass.records)
        : layersOf(measure, source);
    const [stack, undated] = await Promise.all([
      getServices().pixels.readLayers(pass, check, measured.grid, layers, budget, ctx),
      terrain,
    ]);
    ground = groundOf(measure, source, stack, measured, undated?.at(pass.takenAt));
    measuredPass = passAsRead(pass, check, stack);
  } catch (error) {
    const failure = readFailure(error, budget);
    return { outcome: { kind: 'gap', reason: 'read_failed', failure } };
  }
  const figures = figuresOf(ground, measured);
  // The check counts on a coarser grid, and a pass just above the limit there can lie under it here.
  if (!figures || figures.clear_percent < minClear) {
    const bestClear = figures?.clear_percent ?? 0;
    return { outcome: { kind: 'gap', reason: 'too_cloudy', bestClear } };
  }
  return { ground, outcome: { kind: 'row', date: passDay(pass), figures, pass: measuredPass } };
}

/** Entries from the first one on that all have a result. Entries that share a label count together, because the next call starts at a label. */
function finishedCount(entries: readonly Entry[], results: readonly unknown[]): number {
  const open = entries.find((_, index) => results[index] === undefined);
  return open ? entries.findIndex(({ label }) => label === open.label) : entries.length;
}

/** Lets go of the grounds that can be neither the first nor the last row of the call. Those past the finished ones are kept, because any of them can still become the last. */
function dropMiddle(grounds: (Ground | undefined)[], count: number): void {
  const held = [...grounds.keys()].filter((index) => index < count && grounds[index]);
  for (const index of held.slice(1, -1)) grounds[index] = undefined;
}

function changeOver(
  finished: readonly FinishedEntry[],
  grounds: readonly (Ground | undefined)[],
  measured: MeasuredArea,
): MeasuredSeries['change'] {
  const rows = finished.flatMap(({ outcome }, index) =>
    outcome.kind === 'row' ? [{ date: outcome.date, ground: grounds[index] }] : [],
  );
  const [first] = rows;
  const last = rows.at(-1);
  if (!first?.ground || !last?.ground || first === last) return;
  const change = changeBetween(first.ground, last.ground, measured);
  return change && { from: first.date, to: last.date, ...change };
}

/** Periods to work on side by side. One pass over a large area takes many requests, so few periods fill the queue, and more would all end late instead of the oldest ending first. */
function periodsAtOnce(entries: readonly Entry[], passesAtOnce: number): number {
  const passes = entries.flatMap((entry) => entry.passes);
  const records = passes.reduce((sum, pass) => sum + pass.records.length, 0);
  const perPass = Math.min(LIMITS.readsAtOnce, Math.max(1, records / Math.max(1, passes.length)));
  const periods = Math.ceil(REQUESTS_AHEAD / (passesAtOnce * perPass));
  return Math.min(LIMITS.periodsAtOnce, Math.max(1, periods));
}

/** True for an outcome that says something about a pass. */
function isAnswer(outcome: ChosenPass | Gap | Row): boolean {
  return outcome.kind !== 'gap' || !(outcome.reason === 'no_pass' || outcome.failure);
}

/** A series of failed reads would pass for one without a usable pass. A pass the service does not have is no sign of a source that is down. */
function throwIfSourceIsDown(finished: readonly FinishedEntry[]): void {
  const outcomes = finished.map(({ outcome }) => outcome);
  if (outcomes.some(isAnswer)) return;
  for (const outcome of outcomes) {
    if (outcome.kind !== 'gap' || !outcome.failure) continue;
    if (failureReason(outcome.failure) !== 'image_not_found') throw outcome.failure;
  }
}
