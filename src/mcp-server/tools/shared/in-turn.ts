/**
 * @fileoverview Works through a list in order, a few items side by side, and keeps what is finished when the time is up.
 * @module mcp-server/tools/shared/in-turn
 */

import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { type CallBudget, childBudget } from '@/services/shared/call-budget.js';

/**
 * Results in the order of the items, with `undefined` for every item the time did not reach.
 * @param work Must use the budget it is handed: it ends when the call's own does, and when another item failed.
 * @throws the first failure, unless the time was up
 */
export async function workInTurn<T, R extends NonNullable<unknown>>(
  items: readonly T[],
  atOnce: number,
  budget: CallBudget,
  work: (item: T, shared: CallBudget, index: number) => Promise<R | undefined>,
): Promise<(R | undefined)[]> {
  const results = items.map((): R | undefined => undefined);
  const stop = new AbortController();
  const shared = childBudget(budget, stop.signal);
  const waiting = items.entries();
  const run = async () => {
    for (const [index, item] of waiting) results[index] = await work(item, shared, index);
  };
  await unlessTimeIsUp(budget, async () => {
    try {
      await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, run));
    } catch (error) {
      stop.abort(error);
      throw error;
    }
  });
  return results;
}

/**
 * The result of some work, or `undefined` when the time was up first.
 * @throws what the work throws before that, the reason of a caller who left among it
 */
export async function unlessTimeIsUp<T>(
  budget: CallBudget,
  work: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await work();
  } catch (error) {
    if (!budget.expired) throw error;
    return;
  }
}

/**
 * What a read gives that the answer can stand without, or `undefined` when it failed or its time was up.
 * @throws the reason of a caller who left, and any error that is a mistake in this code
 */
export async function ifReadable<T>(
  budget: CallBudget,
  read: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    if (!budget.expired) readFailure(error, budget);
    return;
  }
}

/**
 * The failure of one image or one source, which leaves the rest of the list alone.
 * @throws the budget's abort reason when the time is up or the caller left, and any error that is a mistake in this code
 */
export function readFailure(error: unknown, budget: CallBudget): McpError {
  budget.remainingMs();
  budget.signal.throwIfAborted();
  if (!(error instanceof McpError)) throw error;
  return error;
}
