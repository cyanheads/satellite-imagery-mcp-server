/**
 * @fileoverview Runs one step for many entries, a few at a time.
 * @module mcp-server/tools/find-scenes/side-by-side
 */

import { LIMITS } from '@/services/reference/reference-tables.js';

/**
 * Runs `work` for the entries in their order, `LIMITS.checksAtOnce` at once. Waiting here instead of in the queue of a host leaves the time limit of a request to the request itself.
 *
 * Once an answer is `false`, no lane that sees `false` takes another entry. Work that already runs is waited for.
 */
export async function eachSideBySide<T>(
  entries: readonly T[],
  work: (entry: T, index: number) => Promise<boolean>,
): Promise<void> {
  const queue = entries.entries();
  const lane = async () => {
    for (const [index, entry] of queue) {
      if (!(await work(entry, index))) return;
    }
  };
  await Promise.all(Array.from({ length: LIMITS.checksAtOnce }, lane));
}
