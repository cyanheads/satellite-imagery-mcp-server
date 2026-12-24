/**
 * @fileoverview The time one tool call may take, joined with the caller's own cancellation.
 * @module services/shared/call-budget
 */

import { LIMITS } from '@/services/reference/reference-tables.js';

/** Time left for one call, handed to every service it uses. */
export interface CallBudget {
  /** True when the clock ended the call. Stays false when the caller cancelled first. */
  readonly expired: boolean;
  /** Milliseconds left, never negative. */
  remainingMs(): number;
  /** Aborts when the caller cancels or the time is up, whichever comes first. Its `reason` tells which. */
  readonly signal: AbortSignal;
}

/** True once the time is up or the caller left. */
export function isOver(budget: CallBudget): boolean {
  return budget.remainingMs() === 0 || budget.signal.aborted;
}

/** Throws when the caller left. The end of the time is no reason to throw. */
export function throwIfCancelled({ expired, signal }: CallBudget): void {
  if (!expired) signal.throwIfAborted();
}

/** The budget of a part of a call's work: the call's own time, and a signal that `stop` aborts too. */
export function childBudget(budget: CallBudget, stop: AbortSignal): CallBudget {
  return {
    signal: AbortSignal.any([budget.signal, stop]),
    remainingMs: () => budget.remainingMs(),
    get expired() {
      return budget.expired;
    },
  };
}

/**
 * Runs work that does several things at once, and cancels the others when one of them fails.
 * @param work Must use the budget it is handed: it ends when the call's own does, and when any part of the work failed.
 * @throws the first failure
 */
export async function untilOneFails<T>(
  budget: CallBudget,
  work: (shared: CallBudget) => Promise<T>,
): Promise<T> {
  const failure = new AbortController();
  try {
    return await work(childBudget(budget, failure.signal));
  } catch (error) {
    failure.abort(error);
    throw error;
  }
}

/**
 * Starts the clock of one call. Bind it with `using`, so the timer stops when the handler ends.
 *
 * Reading `remainingMs()` or `expired` after the time is up aborts `signal` on the spot: a long loop over pixels holds the timer back, and the next read must still see the end.
 * @param signal The caller's own signal, `ctx.signal` in a handler.
 */
export function startCallBudget(
  signal: AbortSignal,
  totalMs: number = LIMITS.callMs,
): CallBudget & Disposable {
  const endsAt = performance.now() + totalMs;
  const clock = new AbortController();
  // The name marks a deadline: the HTTP helper reports it as a timeout, not as a cancelled request.
  const timeUp = new DOMException(`The call reached its limit of ${totalMs} ms.`, 'TimeoutError');
  const joined = AbortSignal.any([signal, clock.signal]);
  const timer = setTimeout(() => clock.abort(timeUp), totalMs);

  const remainingMs = (): number => {
    const left = endsAt - performance.now();
    if (left > 0) return left;
    clock.abort(timeUp);
    return 0;
  };

  return {
    signal: joined,
    remainingMs,
    get expired() {
      remainingMs();
      return joined.reason === timeUp;
    },
    [Symbol.dispose]: () => clearTimeout(timer),
  };
}
