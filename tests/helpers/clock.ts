/**
 * @fileoverview Runs asynchronous calls on fake timers and tells when they ended. Call `vi.useFakeTimers()` first.
 * @module tests/helpers/clock
 */

import { vi } from 'vitest';

/** How a call ended, and how many milliseconds of fake time it took. */
export type Ending<T> =
  | { elapsedMs: number; error?: undefined; value: T }
  | { elapsedMs: number; error: unknown; value?: undefined };

/** Starts a call and runs the clock until no timer is left. */
export async function runToEnd<T>(run: () => Promise<T>): Promise<Ending<T>> {
  const startedAt = Date.now();
  let ending: Ending<T> | undefined;
  run().then(
    (value) => {
      ending = { value, elapsedMs: Date.now() - startedAt };
    },
    (error: unknown) => {
      ending = { error, elapsedMs: Date.now() - startedAt };
    },
  );
  await vi.runAllTimersAsync();
  if (!ending) throw new Error('The call never ended.');
  return ending;
}

/** Lets everything that is due now finish, without moving the clock. */
export async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}
