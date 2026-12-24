/**
 * @fileoverview Tests of the clock of one call.
 * @module tests/services/shared/call-budget.test
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type CallBudget, startCallBudget, untilOneFails } from '@/services/shared/call-budget.js';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('startCallBudget', () => {
  it('counts down from 50 s unless told otherwise', () => {
    using budget = startCallBudget(new AbortController().signal);
    expect(budget.remainingMs()).toBe(50_000);
    vi.advanceTimersByTime(12_000);
    expect(budget.remainingMs()).toBe(38_000);
    expect(budget.expired).toBe(false);
    expect(budget.signal.aborted).toBe(false);
  });

  it('aborts when the time is up, with a timeout as the reason', () => {
    using budget = startCallBudget(new AbortController().signal, 1000);
    vi.advanceTimersByTime(999);
    expect(budget.signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(budget.signal.aborted).toBe(true);
    expect(budget.signal.reason).toMatchObject({
      name: 'TimeoutError',
      message: 'The call reached its limit of 1000 ms.',
    });
    expect(budget.expired).toBe(true);
    vi.advanceTimersByTime(5000);
    expect(budget.remainingMs()).toBe(0);
  });

  it('takes over the reason of a caller who leaves, and does not call that running out of time', () => {
    const caller = new AbortController();
    using budget = startCallBudget(caller.signal, 1000);
    const left = new Error('the caller left');
    caller.abort(left);
    expect(budget.signal.reason).toBe(left);
    expect(budget.expired).toBe(false);

    vi.advanceTimersByTime(2000);
    expect(budget.signal.reason).toBe(left);
    expect(budget.expired).toBe(false);
  });

  it('keeps the timeout as the reason when the caller leaves afterwards', () => {
    const caller = new AbortController();
    using budget = startCallBudget(caller.signal, 1000);
    vi.advanceTimersByTime(1000);
    caller.abort(new Error('the caller left'));
    expect(budget.signal.reason).toMatchObject({ name: 'TimeoutError' });
    expect(budget.expired).toBe(true);
  });

  it('starts aborted for a caller who is already gone', () => {
    const left = new Error('the caller left');
    using budget = startCallBudget(AbortSignal.abort(left), 1000);
    expect(budget.signal.reason).toBe(left);
    expect(budget.expired).toBe(false);
  });

  it.each([
    ['remainingMs()', (budget: { remainingMs(): number }) => budget.remainingMs() === 0],
    ['expired', (budget: { expired: boolean }) => budget.expired],
  ])('sees the end on a read of %s, before the timer has had its turn', (_, isOver) => {
    using budget = startCallBudget(new AbortController().signal, 1000);
    // The time a loop over pixels takes: the clock moves on and no timer runs.
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 1000);
    expect(budget.signal.aborted).toBe(false);
    expect(isOver(budget)).toBe(true);
    expect(budget.signal.reason).toMatchObject({ name: 'TimeoutError' });
  });

  it('stops its timer when the handler ends', () => {
    {
      using budget = startCallBudget(new AbortController().signal, 1000);
      expect(budget.remainingMs()).toBe(1000);
      expect(vi.getTimerCount()).toBe(1);
    }
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('untilOneFails', () => {
  /** A part of the work that only the end of its budget can end. It fails with the reason of that end. */
  const untilAborted = ({ signal }: CallBudget) =>
    new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });

  it('returns what the work returns, and leaves the budget running', async () => {
    using budget = startCallBudget(new AbortController().signal);
    let handed: CallBudget | undefined;
    const result = await untilOneFails(budget, async (shared) => {
      handed = shared;
      return 42;
    });
    expect(result).toBe(42);
    expect(handed?.signal.aborted).toBe(false);
  });

  it('stops the other parts at the first failure, and throws that one', async () => {
    using budget = startCallBudget(new AbortController().signal);
    const first = new Error('the second tile is missing');
    const ends: unknown[] = [];
    const work = untilOneFails(budget, (shared) => {
      const waiting = [untilAborted(shared), untilAborted(shared)].map((part) =>
        part.catch((error: unknown) => {
          ends.push(error);
          throw new Error('a later failure');
        }),
      );
      return Promise.all([...waiting, Promise.reject(first)]);
    });
    await expect(work).rejects.toBe(first);
    await vi.advanceTimersByTimeAsync(0);
    expect(ends).toEqual([first, first]);
    // The call goes on: only this piece of work is over.
    expect(budget.signal.aborted).toBe(false);
    expect(budget.expired).toBe(false);
  });

  it('ends the work when the caller leaves or the time is up, with that reason', async () => {
    const caller = new AbortController();
    const left = new Error('the caller left');
    using cancelled = startCallBudget(caller.signal);
    const leaving = untilOneFails(cancelled, untilAborted);
    caller.abort(left);
    await expect(leaving).rejects.toBe(left);

    using budget = startCallBudget(new AbortController().signal, 1000);
    const late = untilOneFails(budget, untilAborted).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(late).resolves.toBe(budget.signal.reason);
    expect(budget.expired).toBe(true);
  });

  it('hands the clock of the call on', async () => {
    using budget = startCallBudget(new AbortController().signal, 1000);
    await untilOneFails(budget, async (shared) => {
      vi.advanceTimersByTime(400);
      expect(shared.remainingMs()).toBe(600);
      expect(shared.expired).toBe(false);
      vi.advanceTimersByTime(600);
      expect(shared.remainingMs()).toBe(0);
      expect(shared.expired).toBe(true);
    });
  });
});
