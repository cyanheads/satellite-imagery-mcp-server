/**
 * @fileoverview Runs calls that unpack files while fake timers are on.
 * @module tests/helpers/file-clock
 */

import { setImmediate as turn } from 'node:timers/promises';
import { vi } from 'vitest';
import type { Ending } from './clock.js';

/** Fake milliseconds for each real one. The 50 seconds of a call leave 2.5 real ones to unpack its files, also on a busy machine. */
const SPEED = 20;

/** Most fake time that passes at once, so that work without a pause, such as encoding a picture, takes next to none. */
const MAX_STEP_MS = 20;

/** Real time, taken before a test puts a fake clock in its place. */
const realNow = performance.now.bind(performance);

/**
 * Starts a call and runs the clock until it ends, as `runToEnd` does.
 * Unpacking a tile takes real time, which fake timers do not wait for. Here the clock follows real time, only faster, so the call's own time is not used up before its files are read.
 */
export async function runWithFiles<T>(run: () => Promise<T>): Promise<Ending<T>> {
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
  let last = realNow();
  while (!ending) {
    await turn();
    const now = realNow();
    await vi.advanceTimersByTimeAsync(Math.min(MAX_STEP_MS, Math.ceil((now - last) * SPEED)));
    last = now;
  }
  return ending;
}
