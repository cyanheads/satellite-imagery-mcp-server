/**
 * @fileoverview Asks the runtime to free what nobody holds any more, under Node and Bun.
 * @module tests/helpers/garbage
 */

import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

/** Frees unreachable objects. Weak references made before the call can be empty after it. */
export async function collectGarbage(): Promise<void> {
  // A weak reference holds its target until the task that made or read it is over.
  await new Promise((resolve) => setImmediate(resolve));
  const { Bun: bun } = globalThis as { Bun?: { gc: (isSynchronous: boolean) => void } };
  if (bun) {
    bun.gc(true);
    return;
  }
  setFlagsFromString('--expose-gc');
  runInNewContext('gc')();
}
