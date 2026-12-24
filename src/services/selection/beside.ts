/**
 * @fileoverview Work that runs beside the rest of a call and is stopped when the call no longer needs it.
 * @module services/selection/beside
 */

import type { CallBudget } from '@/services/shared/call-budget.js';

/** How a piece of work ended. */
export type Outcome<T> = { readonly value: T } | { readonly failure: unknown };

/** Work that is under way. Bind it with `using`: leaving the scope stops it. */
export interface BesideWork<T> extends Disposable {
  /** Waits for the end. Never rejects. */
  end(): Promise<Outcome<T>>;
  /** How it ended, once it has. Reading it never waits. */
  readonly ended: Outcome<T> | undefined;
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
  const own: CallBudget = {
    signal: AbortSignal.any([budget.signal, stop.signal]),
    remainingMs: () => budget.remainingMs(),
    get expired() {
      return budget.expired;
    },
  };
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
  return {
    get ended() {
      return ended;
    },
    end: () => ending,
    [Symbol.dispose]: () => stop.abort(new DOMException('No longer needed.', 'AbortError')),
  };
}
