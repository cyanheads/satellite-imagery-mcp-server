/**
 * @fileoverview The process-wide limit on calls that hold raster arrays at the same time.
 * @module services/shared/raster-gate
 */

import { McpError, rateLimited } from '@cyanheads/mcp-ts-core/errors';
import { createPacer, type Pacer } from '@cyanheads/mcp-ts-core/utils';
import { LIMITS } from '@/services/reference/reference-tables.js';
import type { CallBudget } from '@/services/shared/call-budget.js';

let gate: Pacer | undefined;

/**
 * Runs `work` in one of the raster slots. A call enters once, before its first picture or band read, and leaves after its last. Searches and checks stay outside, and `work` never enters again: a nested entry would wait for its own slot.
 * @throws `server_busy` with `retryAfter` in seconds, when the queue is full or no slot opened in time
 */
export async function withRasterSlot<T>(budget: CallBudget, work: () => Promise<T>): Promise<T> {
  gate ??= createPacer({
    name: 'raster',
    maxConcurrent: LIMITS.rasterCalls,
    maxQueueDepth: LIMITS.rasterQueue,
  });
  try {
    return await gate.run(work, { signal: budget.signal, maxWaitMs: LIMITS.rasterWaitMs });
  } catch (error) {
    if (!(error instanceof McpError) || error.data?.reason !== 'pacer_shed') throw error;
    const { retryAfter } = error.data;
    throw rateLimited(
      `The server is working on as many pictures and measurements as it can. Try again in ${retryAfter} s.`,
      { reason: 'server_busy', retryAfter },
      { cause: error },
    );
  }
}

/** Turns away every waiting call and closes the gate. A later call opens a new one. */
export function disposeRasterGate(): void {
  gate?.dispose();
  gate = undefined;
}
