/**
 * @fileoverview Fake timers for code that keeps a pause for the whole process, such as the switch to Earth Search.
 * @module tests/helpers/fresh-clock
 */

import { vi } from 'vitest';

const HOUR_MS = 3_600_000;
let testsStarted = 0;

/** Starts fake timers at a set date, with the process clock an hour further than at the start of the last test, so that every pause it left is over. */
export function useFreshClock(now: string): void {
  vi.useFakeTimers({ now: new Date(now) });
  testsStarted++;
  vi.advanceTimersByTime(testsStarted * HOUR_MS);
  vi.setSystemTime(new Date(now));
}
