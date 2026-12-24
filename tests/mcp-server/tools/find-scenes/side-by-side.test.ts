/**
 * @fileoverview Tests of the runner that works through entries four at a time.
 * @module tests/mcp-server/tools/find-scenes/side-by-side.test
 */

import { describe, expect, it } from 'vitest';
import { eachSideBySide } from '@/mcp-server/tools/find-scenes/side-by-side.js';

const TEN = Array.from({ length: 10 }, (_, index) => `entry ${index}`);

/** Lets every step that is ready run. */
const turn = () => new Promise((resolve) => setImmediate(resolve));

/** Starts the runner over ten entries whose work ends when the test says so. */
function start() {
  const gates = TEN.map(() => Promise.withResolvers<boolean>());
  const started: number[] = [];
  const run = eachSideBySide(TEN, (entry, index) => {
    expect(entry).toBe(TEN[index]);
    started.push(index);
    return gates[index]?.promise ?? Promise.resolve(false);
  });
  const end = async (index: number, goesOn = true) => {
    gates[index]?.resolve(goesOn);
    await turn();
  };
  return { end, gates, run, started };
}

describe('a run over many entries', () => {
  it('works on four at once, in their order', async () => {
    const { end, gates, run, started } = start();
    expect(started).toEqual([0, 1, 2, 3]);
    await end(2);
    expect(started).toEqual([0, 1, 2, 3, 4]);
    for (const { resolve } of gates) resolve(true);
    await run;
    expect(started).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('takes no more entries in a lane whose work said to stop, and waits for what runs', async () => {
    const { end, run, started } = start();
    let isOver = false;
    const over = run.then(() => {
      isOver = true;
    });
    for (const index of [0, 1, 2]) await end(index, false);
    expect(started).toHaveLength(4);
    expect(isOver).toBe(false);
    await end(3, false);
    await over;
    expect(started).toHaveLength(4);
  });

  it('ends at once without entries, and fails with its work', async () => {
    await eachSideBySide([], () => Promise.reject(new Error('Nothing to work on.')));
    const failure = new Error('The work failed.');
    await expect(eachSideBySide(TEN, () => Promise.reject(failure))).rejects.toBe(failure);
  });
});
