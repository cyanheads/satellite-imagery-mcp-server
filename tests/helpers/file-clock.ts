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

/** Time the clock passes over in one go. */
export interface Skip {
  /** True from the moment on when the call does little but wait. */
  isDue: () => boolean;
  /** Short enough to leave time for a file that is still being unpacked. */
  ms: number;
}

/**
 * Starts a call and runs the clock until it ends, as `runToEnd` does.
 * Unpacking a tile takes real time, which fake timers do not wait for. Here the clock follows real time, only faster, so the call's own time is not used up before its files are read.
 * @param skip For a call that also waits long for an answer that never comes.
 */
export async function runWithFiles<T>(run: () => Promise<T>, skip?: Skip): Promise<Ending<T>> {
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
  let ahead = skip;
  while (!ending) {
    await turn();
    if (ahead?.isDue()) {
      await vi.advanceTimersByTimeAsync(ahead.ms);
      ahead = undefined;
    }
    const now = realNow();
    await vi.advanceTimersByTimeAsync(Math.min(MAX_STEP_MS, Math.ceil((now - last) * SPEED)));
    last = now;
  }
  return ending;
}
