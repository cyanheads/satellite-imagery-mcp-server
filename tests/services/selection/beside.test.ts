/**
 * @fileoverview Tests of work that runs beside the rest of a call: when it is stopped, and what becomes of its failure.
 * @module tests/services/selection/beside.test
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type BesideWork, startBeside } from '@/services/selection/beside.js';
import { type CallBudget, startCallBudget } from '@/services/shared/call-budget.js';
import { settle } from '../../helpers/clock.js';

const unhandled = vi.fn();

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
  process.on('unhandledRejection', unhandled);
});

afterEach(() => {
  process.off('unhandledRejection', unhandled);
  unhandled.mockReset();
  vi.useRealTimers();
});

/** Work that ends when the test says so, and the budget it was handed. */
function openWork() {
  const { promise, reject, resolve } = Promise.withResolvers<string>();
  let own: CallBudget | undefined;
  return {
    reject,
    resolve,
    own: () => own!,
    work: (budget: CallBudget) => {
      own = budget;
      return promise;
    },
  };
}

const callBudget = (signal = new AbortController().signal) => startCallBudget(signal);

/** Lets the process report a rejection nobody handled. That takes a turn of the real event loop. */
async function turnOfTheLoop(): Promise<void> {
  vi.useRealTimers();
  await new Promise((resolve) => setImmediate(resolve));
}

describe('how the work ended', () => {
  it('is unknown while it runs, and then its value', async () => {
    using budget = callBudget();
    const { resolve, work } = openWork();
    using beside = startBeside(budget, work);
    await settle();
    expect(beside.ended).toBeUndefined();
    resolve('found');
    expect(await beside.end()).toEqual({ value: 'found' });
    expect(beside.ended).toEqual({ value: 'found' });
  });

  it('is a failure that waits to be read, and never an unhandled rejection', async () => {
    using budget = callBudget();
    const failure = new Error('The catalog is down.');
    using beside = startBeside(budget, () => Promise.reject(failure));
    await turnOfTheLoop();
    expect(beside.ended).toEqual({ failure });
    expect(await beside.end()).toEqual({ failure });
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('is a failure too when the work throws before it waits for anything', async () => {
    using budget = callBudget();
    const failure = new Error('No such layer.');
    using beside = startBeside(budget, () => {
      throw failure;
    });
    expect(await beside.end()).toEqual({ failure });
  });
});

describe('leaving the scope', () => {
  it('stops the work', async () => {
    using budget = callBudget();
    const { own, work } = openWork();
    {
      using _beside = startBeside(budget, work);
      expect(own().signal.aborted).toBe(false);
    }
    expect(own().signal.aborted).toBe(true);
    expect(own().signal.reason).toMatchObject({ name: 'AbortError', message: 'No longer needed.' });
    expect(budget.signal.aborted).toBe(false);
  });

  it('stops it when the scope ends with an error', () => {
    using budget = callBudget();
    const { own, work } = openWork();
    expect(() => {
      using _beside = startBeside(budget, work);
      throw new Error('The main work failed.');
    }).toThrow('The main work failed.');
    expect(own().signal.aborted).toBe(true);
  });

  it('keeps what stopped work throws, and reports it to nobody', async () => {
    using budget = callBudget();
    let left: BesideWork<never> | undefined;
    {
      using beside = startBeside(
        budget,
        ({ signal }) =>
          new Promise<never>((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          }),
      );
      left = beside;
    }
    await turnOfTheLoop();
    expect(left.ended).toMatchObject({ failure: { name: 'AbortError' } });
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('changes nothing about work that ended before', async () => {
    using budget = callBudget();
    let left: BesideWork<string> | undefined;
    {
      using beside = startBeside(budget, async () => 'found');
      await beside.end();
      left = beside;
    }
    expect(await left.end()).toEqual({ value: 'found' });
  });
});

describe('the budget of the work', () => {
  it('ends with the time of the call', async () => {
    using budget = callBudget();
    const { own, work } = openWork();
    using _beside = startBeside(budget, work);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(own().remainingMs()).toBe(30_000);
    expect(own().expired).toBe(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(own().remainingMs()).toBe(0);
    expect(own().expired).toBe(true);
    expect(own().signal.reason).toMatchObject({ name: 'TimeoutError' });
  });

  it('ends when the caller leaves, with the reason the caller gave', () => {
    const caller = new AbortController();
    using budget = callBudget(caller.signal);
    const { own, work } = openWork();
    using _beside = startBeside(budget, work);
    const reason = new Error('The client closed the call.');
    caller.abort(reason);
    expect(own().signal.reason).toBe(reason);
    expect(own().expired).toBe(false);
  });
});
