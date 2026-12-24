/**
 * @fileoverview Work that runs beside the rest of a call and is stopped when the call no longer needs it.
 * @module services/selection/beside
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { type CallBudget, childBudget } from '@/services/shared/call-budget.js';

/** How a piece of work ended. */
export type Outcome<T> = { readonly value: T } | { readonly failure: unknown };

/** Work that is under way. Bind it with `using`: leaving the scope stops it. */
export interface BesideWork<T> extends Disposable {
  /** Waits for the end. Never rejects. */
  end(): Promise<Outcome<T>>;
  /** How it ended, once it has. Reading it never waits. */
  readonly ended: Outcome<T> | undefined;
  /** Waits at most `ms` milliseconds (bounded by the call's remaining budget) for the end. Returns `undefined` if still running when the wait or budget ends, or if the caller cancelled. Never rejects. */
  endWithin(ms: number): Promise<Outcome<T> | undefined>;
}

/**
 * Reads the result of a settled side lookup, or `undefined` when it did not finish or failed operationally.
 * Rethrows caller cancellation and programmer errors; logs operational failures (`McpError` or `DOMException`).
 */
export function settledLookup<T>(
  outcome: Outcome<T> | undefined,
  { log, signal }: Pick<Context, 'log' | 'signal'>,
  message: string,
): T | undefined {
  signal.throwIfAborted();
  if (!outcome) return;
  if ('value' in outcome) return outcome.value;
  const { failure } = outcome;
  // The end of the call's time arrives as an abort reason, which is a DOMException.
  if (!(failure instanceof McpError || failure instanceof DOMException)) throw failure;
  log.warning(message, { reason: failure.message });
  return;
}

/**
 * Starts work beside the rest of the call. Its failure is kept until somebody reads it.
 * @param work Must use the budget it is handed: that one ends with the call's, and when the work is no longer needed.
 */
export function startBeside<T>(
  budget: CallBudget,
  work: (own: CallBudget) => Promise<T>,
): BesideWork<T> {
  const stop = new AbortController();
  const own = childBudget(budget, stop.signal);
  let ended: Outcome<T> | undefined;
  const ending = Promise.try(work, own).then(
    (value): Outcome<T> => {
      ended = { value };
      return ended;
    },
    (failure: unknown): Outcome<T> => {
      ended = { failure };
      return ended;
    },
  );
  async function endWithin(ms: number): Promise<Outcome<T> | undefined> {
    if (ended !== undefined || budget.signal.aborted) return ended;
    const waitMs = Math.min(ms, budget.remainingMs());
    if (waitMs <= 0) return ended;
    const { promise: wait, resolve } = Promise.withResolvers<undefined>();
    const stopWait = () => resolve(undefined);
    const timer = setTimeout(stopWait, waitMs);
    budget.signal.addEventListener('abort', stopWait, { once: true });
    try {
      return await Promise.race([ending, wait]);
    } finally {
      clearTimeout(timer);
      budget.signal.removeEventListener('abort', stopWait);
    }
  }
  return {
    get ended() {
      return ended;
    },
    end: () => ending,
    endWithin,
    [Symbol.dispose]: () => stop.abort(new DOMException('No longer needed.', 'AbortError')),
  };
}
