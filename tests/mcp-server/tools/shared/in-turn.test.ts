/**
 * @fileoverview Tests of working through a list a few items at a time, and of what is kept when the time is up.
 * @module tests/mcp-server/tools/shared/in-turn.test
 */

import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ifReadable,
  readFailure,
  unlessTimeIsUp,
  workInTurn,
} from '@/mcp-server/tools/shared/in-turn.js';
import { type CallBudget, startCallBudget } from '@/services/shared/call-budget.js';
import { runToEnd } from '../../../helpers/clock.js';
import { thrownBy } from '../../../helpers/failure.js';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const never = new AbortController().signal;

/** Waits as a request does: the end of the budget breaks it off with the budget's reason. */
function wait(ms: number, { signal }: CallBudget): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason);
    });
  });
}

/** Works through items that take the milliseconds they name, and notes when each one starts. */
async function workOn(
  items: readonly number[],
  { atOnce = 2, signal = never, totalMs = 60_000 } = {},
) {
  const starts: [item: number, atMs: number][] = [];
  const startedAt = Date.now();
  const ending = await runToEnd(async () => {
    using budget = startCallBudget(signal, totalMs);
    return await workInTurn(items, atOnce, budget, async (item, shared) => {
      starts.push([item, Date.now() - startedAt]);
      await wait(item, shared);
      return `${item} ms`;
    });
  });
  return { ...ending, starts };
}

describe('workInTurn', () => {
  it('gives the results in the order of the items, whichever ends first', async () => {
    const { value } = await workOn([300, 100, 200], { atOnce: 3 });
    expect(value).toEqual(['300 ms', '100 ms', '200 ms']);
  });

  it('starts the next item when one ends, and never works on more than told', async () => {
    const { elapsedMs, starts } = await workOn([300, 100, 150, 100]);
    expect(starts).toEqual([
      [300, 0],
      [100, 0],
      [150, 100],
      [100, 250],
    ]);
    expect(elapsedMs).toBe(350);
  });

  it('tells the work the place of its item', async () => {
    using budget = startCallBudget(never);
    const places = await workInTurn(['a', 'b', 'c'], 2, budget, async (item, _, index) => [
      item,
      index,
    ]);
    expect(places).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 2],
    ]);
  });

  it('has nothing to do for an empty list', async () => {
    expect((await workOn([])).value).toEqual([]);
  });

  it('keeps an item without a result apart from the others', async () => {
    using budget = startCallBudget(never);
    const results = await workInTurn([1, 2, 3], 1, budget, async (item) =>
      item === 2 ? undefined : item,
    );
    expect(results).toEqual([1, undefined, 3]);
  });

  it('keeps what is finished when the time is up, and starts nothing more', async () => {
    const { elapsedMs, starts, value } = await workOn([100, 5000, 200, 5000, 300], {
      totalMs: 1000,
    });
    expect(value).toEqual(['100 ms', undefined, '200 ms', undefined, undefined]);
    expect(starts.map(([item]) => item)).toEqual([100, 5000, 200, 5000]);
    expect(elapsedMs).toBe(1000);
  });

  it('ends with the reason of a caller who leaves', async () => {
    const caller = new AbortController();
    const reason = new Error('The client closed the call.');
    setTimeout(() => caller.abort(reason), 150);
    const { elapsedMs, error, starts } = await workOn([100, 5000, 5000, 100], {
      signal: caller.signal,
    });
    expect(error).toBe(reason);
    expect(starts).toHaveLength(3);
    expect(elapsedMs).toBe(150);
  });

  it('throws the first failure, breaks the other items off with it, and starts no further one', async () => {
    const failure = new Error('The second item failed.');
    const started: string[] = [];
    const brokenOff: unknown[] = [];
    const { elapsedMs, error } = await runToEnd(async () => {
      using budget = startCallBudget(never);
      return await workInTurn(['slow', 'failing', 'later'], 2, budget, async (item, shared) => {
        started.push(item);
        if (item === 'failing') {
          await wait(100, shared);
          throw failure;
        }
        await wait(5000, shared).catch((cause: unknown) => {
          brokenOff.push(cause);
          throw cause;
        });
        return item;
      });
    });
    expect(error).toBe(failure);
    expect(brokenOff).toEqual([failure]);
    expect(started).toEqual(['slow', 'failing']);
    expect(elapsedMs).toBe(100);
  });

  it('hands on the time that is left', async () => {
    const seen = await runToEnd(async () => {
      using budget = startCallBudget(never, 1000);
      return await workInTurn([1, 2], 1, budget, async (_, shared) => {
        const left = shared.remainingMs();
        await wait(400, shared);
        return [left, shared.expired];
      });
    });
    expect(seen.value).toEqual([
      [1000, false],
      [600, false],
    ]);
  });
});

describe('unlessTimeIsUp', () => {
  it('gives the result of the work', async () => {
    using budget = startCallBudget(never);
    await expect(unlessTimeIsUp(budget, async () => 7)).resolves.toBe(7);
  });

  it('throws what the work throws while there is time', async () => {
    using budget = startCallBudget(never);
    const failure = new Error('No such place.');
    expect(await thrownBy(() => unlessTimeIsUp(budget, () => Promise.reject(failure)))).toBe(
      failure,
    );
  });

  it('gives nothing when the time ended the work, whatever that threw', async () => {
    const { error, value } = await runToEnd(async () => {
      using budget = startCallBudget(never, 500);
      const byTheClock = await unlessTimeIsUp(budget, () => wait(1000, budget));
      const byAnError = await unlessTimeIsUp(budget, () => Promise.reject(new Error('Too late.')));
      return [byTheClock, byAnError];
    });
    expect(error).toBeUndefined();
    expect(value).toEqual([undefined, undefined]);
  });

  it('throws the reason of a caller who left', async () => {
    const caller = new AbortController();
    const reason = new Error('The client closed the call.');
    setTimeout(() => caller.abort(reason), 100);
    const { error } = await runToEnd(async () => {
      using budget = startCallBudget(caller.signal, 500);
      return await unlessTimeIsUp(budget, () => wait(1000, budget));
    });
    expect(error).toBe(reason);
  });
});

const failure = serviceUnavailable('The map service answered HTTP 503.', {
  reason: 'source_unavailable',
});

describe('ifReadable', () => {
  const rejecting = (error: unknown) => () => Promise.reject(error);

  it('gives what was read, and nothing when the source failed', async () => {
    using budget = startCallBudget(never);
    expect(await ifReadable(budget, async () => 'read')).toBe('read');
    expect(await ifReadable(budget, rejecting(failure))).toBeUndefined();
  });

  it('gives nothing when its time was up', async () => {
    const { elapsedMs, value } = await runToEnd(async () => {
      using budget = startCallBudget(never, 500);
      return [await ifReadable(budget, () => wait(1000, budget))];
    });
    expect(value).toEqual([undefined]);
    expect(elapsedMs).toBe(500);
  });

  it('throws the reason of a caller who left, and a mistake in the code', async () => {
    const caller = new AbortController();
    using budget = startCallBudget(caller.signal);
    const mistake = new TypeError('codes is undefined');
    expect(await thrownBy(() => ifReadable(budget, rejecting(mistake)))).toBe(mistake);
    const reason = new Error('The client closed the call.');
    caller.abort(reason);
    expect(await thrownBy(() => ifReadable(budget, () => wait(1000, budget)))).toBe(reason);
  });
});

describe('readFailure', () => {
  it('gives back the failure of one source while the call goes on', () => {
    using budget = startCallBudget(never);
    expect(readFailure(failure, budget)).toBe(failure);
  });

  it('throws a mistake in the code', async () => {
    using budget = startCallBudget(never);
    const mistake = new TypeError('codes is undefined');
    expect(await thrownBy(() => readFailure(mistake, budget))).toBe(mistake);
  });

  it('throws the end of the time in place of the failure, also when no timer has run yet', async () => {
    using budget = startCallBudget(never, 500);
    // A long loop holds the timers back while the clock runs on.
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 600);
    const thrown = await thrownBy(() => readFailure(failure, budget));
    vi.mocked(performance.now).mockRestore();
    expect(thrown).toBe(budget.signal.reason);
    expect(thrown).toMatchObject({ name: 'TimeoutError' });
  });

  it('throws the reason of a caller who left in place of the failure', async () => {
    const caller = new AbortController();
    using budget = startCallBudget(caller.signal);
    const reason = new Error('The client closed the call.');
    caller.abort(reason);
    expect(await thrownBy(() => readFailure(failure, budget))).toBe(reason);
  });
});
