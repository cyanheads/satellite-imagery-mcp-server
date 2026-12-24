/**
 * @fileoverview Reads the passes of one page over the area: how much each covers, how cloudy it is there, and which ones a cloud limit leaves out.
 * @module mcp-server/tools/find-scenes/read-page
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { eachSideBySide } from '@/mcp-server/tools/find-scenes/side-by-side.js';
import { passAsRead } from '@/services/pixels/earth-search-copy.js';
import { LIMITS } from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import { type CallBudget, startCallBudget } from '@/services/shared/call-budget.js';
import { failureReason } from '@/services/shared/http.js';
import type { AreaCheck, Pass, ResolvedArea, SceneSource } from '@/services/types.js';

/** Time kept back from reading, to put the answer together and send it. */
const ANSWER_MS = 2000;

/** One pass of a page. */
export interface PageRow {
  /** Absent when the pass was not read. */
  readonly check?: AreaCheck;
  readonly pass: Pass;
  /** Why the pass was not read: the call ran out of time, the image service failed, or it holds no image of the pass. */
  readonly unread?: 'late' | 'failed' | 'missing';
}

/** One page. */
export interface ScenePage {
  /** Passes left out by the cloud limit. */
  readonly filteredOut: number;
  /** Passes taken from the list, kept or left out. The next page starts after them. */
  readonly passed: number;
  readonly rows: readonly PageRow[];
}

/** What a page may hold. */
export interface PageRule {
  /** Rows that fill the page. */
  readonly limit: number;
  /** Most cloud over the area, in percent. A pass whose cloud was not measured is kept. */
  readonly maxAreaCloud?: number | undefined;
}

/** What every read of one page works with. */
interface Reading {
  readonly area: ResolvedArea;
  /** Time of the whole call. It tells a cancelled call from one whose time is up. */
  readonly budget: CallBudget;
  /** Time for reading. */
  readonly clock: CallBudget;
  readonly ctx: Context;
  /** Reads of each source that failed one after the other. */
  readonly failuresInARow: Map<SceneSource, number>;
}

/**
 * Takes passes in the order given until the page is full. With a cloud limit, it stops after `LIMITS.listChecksPerRow` passes for every row asked for.
 *
 * It never fails for time: the passes that are left when the time for reading ends come back unread.
 * @throws the caller's abort reason when the caller cancelled
 */
export async function readPage(
  passes: readonly Pass[],
  { limit, maxAreaCloud }: PageRule,
  area: ResolvedArea,
  budget: CallBudget,
  ctx: Context,
): Promise<ScenePage> {
  using clock = startCallBudget(budget.signal, Math.max(0, budget.remainingMs() - ANSWER_MS));
  const reading: Reading = { area, budget, clock, ctx, failuresInARow: new Map() };
  const most = maxAreaCloud === undefined ? limit : limit * LIMITS.listChecksPerRow;
  const read: PageRow[] = [];
  const rows: PageRow[] = [];
  let filteredOut = 0;
  let passed = 0;
  await eachSideBySide(passes.slice(0, most), async (pass, index) => {
    read[index] = await readRow(pass, reading);
    // Reads end in any order. A pass is taken only once all before it are, so the next page starts where this one stops.
    for (let row = read[passed]; row && rows.length < limit; row = read[passed]) {
      passed++;
      if ((row.check?.cloud ?? 0) > (maxAreaCloud ?? 100)) filteredOut++;
      else rows.push(row);
    }
    return rows.length < limit;
  });
  return { filteredOut, passed, rows };
}

/** The rows with the most clear ground in the area first, and those of which that is unknown last. Equal rows keep their order. */
export function clearestFirst(rows: readonly PageRow[]): PageRow[] {
  return rows.toSorted((a, b) => clearShare(b) - clearShare(a));
}

/** Percent of the area that is covered and clear, or -1 when unknown. Where no class layer tells haze and shadow, all that the provider does not call cloud counts as clear. */
function clearShare({ check, pass: { sceneCloudPercent } }: PageRow): number {
  const clear =
    check?.clear ?? (sceneCloudPercent === undefined ? undefined : 100 - sceneCloudPercent);
  return check && clear !== undefined ? (check.covers * clear) / 100 : -1;
}

async function readRow(pass: Pass, reading: Reading): Promise<PageRow> {
  const { area, budget, clock, ctx, failuresInARow } = reading;
  const { sceneId, source } = pass;
  if (isOver(clock)) {
    throwIfCancelled(budget);
    return { pass, unread: 'late' };
  }
  const failures = () => failuresInARow.get(source) ?? 0;
  // As many as run at once: the source is down, and asking on would only use up the time.
  if (failures() >= LIMITS.checksAtOnce) return { pass, unread: 'failed' };
  try {
    const check = await getServices().pixels.check(pass, area, clock, ctx);
    failuresInARow.set(source, 0);
    return { check, pass: passAsRead(pass, check) };
  } catch (error) {
    throwIfCancelled(budget);
    if (isOver(clock)) return { pass, unread: 'late' };
    if (!(error instanceof McpError)) throw error;
    const reason = failureReason(error);
    if (reason === 'source_unavailable') failuresInARow.set(source, failures() + 1);
    ctx.log.warning('A pass was not read over the area', { sceneId, error });
    return { pass, unread: reason === 'image_not_found' ? 'missing' : 'failed' };
  }
}

/** True once the time is up or the caller left. */
function isOver({ remainingMs, signal }: CallBudget): boolean {
  return remainingMs() === 0 || signal.aborted;
}

/** Throws when the caller left. The end of the call's time is no reason to throw. */
function throwIfCancelled({ expired, signal }: CallBudget): void {
  if (!expired) signal.throwIfAborted();
}
