/**
 * @fileoverview Tests of the shared cache: age, size, and lookups that several calls wait for.
 * @module tests/services/shared/cache.test
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SharedCache } from '@/services/shared/cache.js';
import { type CallBudget, startCallBudget } from '@/services/shared/call-budget.js';

const never = new AbortController().signal;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

/** A loader the test finishes by hand. */
function openLoad<V>() {
  const { promise, reject, resolve } = Promise.withResolvers<V>();
  const load = vi.fn((_shared: CallBudget) => promise);
  return { load, reject, resolve, budget: () => load.mock.calls[0]?.[0] };
}

/** The value or the reason of a call, so that neither has to be awaited at once. */
function outcomeOf<V>(call: Promise<V>): Promise<unknown> {
  return call.catch((error: unknown) => error);
}

describe('SharedCache age and size', () => {
  it('keeps a value for its age and loads it again after that', async () => {
    const cache = new SharedCache<string>({ maxAgeMs: 1000, maxEntries: 5 });
    const load = vi.fn(async () => `load ${load.mock.calls.length}`);
    using budget = startCallBudget(never);
    await expect(cache.getOrLoad('a', budget, load)).resolves.toBe('load 1');
    vi.advanceTimersByTime(999);
    // Reading a value does not make it younger.
    await expect(cache.getOrLoad('a', budget, load)).resolves.toBe('load 1');
    vi.advanceTimersByTime(1);
    expect(cache.get('a')).toBeUndefined();
    await expect(cache.getOrLoad('a', budget, load)).resolves.toBe('load 2');
  });

  it('decides the age by the value', async () => {
    const maxAgeMs = (found: string[]) => (found.length > 0 ? 1000 : 10);
    const cache = new SharedCache<string[]>({ maxAgeMs, maxEntries: 5 });
    using budget = startCallBudget(never);
    await cache.getOrLoad('some', budget, async () => ['x']);
    await cache.getOrLoad('none', budget, async () => []);
    vi.advanceTimersByTime(10);
    expect(cache.get('some')).toEqual(['x']);
    expect(cache.get('none')).toBeUndefined();
  });

  it('drops the value that was not used for longest', async () => {
    const cache = new SharedCache<string>({ maxAgeMs: 1000, maxEntries: 2 });
    using budget = startCallBudget(never);
    for (const key of ['a', 'b']) await cache.getOrLoad(key, budget, async () => key);
    cache.get('a');
    await cache.getOrLoad('c', budget, async () => 'c');
    expect([cache.get('a'), cache.get('b'), cache.get('c')]).toEqual(['a', undefined, 'c']);
  });

  it('drops values past their age before one that is still good', async () => {
    const maxAgeMs = (value: string) => (value === 'short' ? 10 : 1000);
    const cache = new SharedCache<string>({ maxAgeMs, maxEntries: 2 });
    using budget = startCallBudget(never);
    await cache.getOrLoad('a', budget, async () => 'long');
    await cache.getOrLoad('b', budget, async () => 'short');
    vi.advanceTimersByTime(10);
    await cache.getOrLoad('c', budget, async () => 'long');
    // The one of `b` was used later than the one of `a`, and is over.
    expect([cache.get('a'), cache.get('b'), cache.get('c')]).toEqual(['long', undefined, 'long']);
  });

  it('forgets every value on clear', async () => {
    const cache = new SharedCache<string>({ maxAgeMs: 1000, maxEntries: 2 });
    using budget = startCallBudget(never);
    await cache.getOrLoad('a', budget, async () => 'a');
    cache.clear();
    expect(cache.get('a')).toBeUndefined();
  });
});

describe('SharedCache weight', () => {
  /** Values that weigh their length, 10 together at most. */
  function weighed() {
    const weight = { of: (text: string) => text.length, total: 10 };
    const cache = new SharedCache<string>({ maxAgeMs: 1000, maxEntries: 20, weight });
    return {
      cache,
      held: (...keys: string[]) => keys.filter((key) => cache.get(key) !== undefined),
      keep: async (key: string, length: number) => {
        using budget = startCallBudget(never);
        return await cache.getOrLoad(key, budget, async () => 'x'.repeat(length));
      },
    };
  }

  it('is held up to the total, and the value not used for longest makes room', async () => {
    const { held, keep } = weighed();
    for (const key of ['a', 'b']) await keep(key, 5);
    expect(held('b', 'a')).toEqual(['b', 'a']);
    await keep('c', 1);
    expect(held('a', 'b', 'c')).toEqual(['a', 'c']);
  });

  it('makes room for one heavy value with as many light ones as it takes', async () => {
    const { held, keep } = weighed();
    for (const key of ['a', 'b', 'c', 'd']) await keep(key, 2);
    await keep('e', 7);
    expect(held('a', 'b', 'c', 'd', 'e')).toEqual(['d', 'e']);
  });

  it('above the total hands the value out without keeping it, and leaves the others', async () => {
    const { held, keep } = weighed();
    await keep('a', 5);
    await expect(keep('b', 11)).resolves.toBe('xxxxxxxxxxx');
    expect(held('a', 'b')).toEqual(['a']);
    await keep('c', 10);
    expect(held('a', 'c')).toEqual(['c']);
  });

  it('of a value that is gone counts no more', async () => {
    const { cache, held, keep } = weighed();
    // Gone by a read after its time, by a write after its time, and by `clear`.
    for (const end of [() => cache.get('a'), () => undefined, () => cache.clear()]) {
      await keep('a', 6);
      vi.advanceTimersByTime(1000);
      end();
      await keep('b', 5);
      await keep('c', 5);
      expect(held('a', 'b', 'c')).toEqual(['b', 'c']);
      cache.clear();
    }
  });

  it('of a value that replaces another counts once', async () => {
    const { held, keep } = weighed();
    await keep('a', 5);
    vi.advanceTimersByTime(500);
    await keep('b', 4);
    vi.advanceTimersByTime(500);
    // `a` is over and is loaded again.
    await keep('a', 6);
    expect(held('a', 'b')).toEqual(['a', 'b']);
  });
});

describe('SharedCache lookups in flight', () => {
  const newCache = () => new SharedCache<string>({ maxAgeMs: 1000, maxEntries: 5 });

  it('asks once for calls with the same key, and once more for another key', async () => {
    const cache = newCache();
    const open = openLoad<string>();
    const other = vi.fn(async () => 'other');
    using budget = startCallBudget(never);
    const calls = [1, 2, 3].map(() => cache.getOrLoad('a', budget, open.load));
    await expect(cache.getOrLoad('b', budget, other)).resolves.toBe('other');
    open.resolve('value');
    await expect(Promise.all(calls)).resolves.toEqual(['value', 'value', 'value']);
    expect(open.load).toHaveBeenCalledTimes(1);
    expect(cache.get('a')).toBe('value');
  });

  it('hands a failure to every call that waits, and keeps nothing', async () => {
    const cache = newCache();
    const open = openLoad<string>();
    const failure = new Error('no answer');
    using budget = startCallBudget(never);
    const calls = [1, 2].map(() => outcomeOf(cache.getOrLoad('a', budget, open.load)));
    open.reject(failure);
    await expect(Promise.all(calls)).resolves.toEqual([failure, failure]);
    await expect(cache.getOrLoad('a', budget, async () => 'second try')).resolves.toBe(
      'second try',
    );
  });

  it('treats a loader that throws before it returns a promise the same way', async () => {
    const cache = newCache();
    const failure = new Error('bad request');
    using budget = startCallBudget(never);
    const load = () => {
      throw failure;
    };
    await expect(cache.getOrLoad('a', budget, load)).rejects.toBe(failure);
    await expect(cache.getOrLoad('a', budget, async () => 'later')).resolves.toBe('later');
  });

  it('lets one call leave with its own reason while the lookup goes on for the others', async () => {
    const cache = newCache();
    const open = openLoad<string>();
    const caller = new AbortController();
    const left = new Error('the caller left');
    using leaving = startCallBudget(caller.signal);
    using staying = startCallBudget(never);
    const first = outcomeOf(cache.getOrLoad('a', leaving, open.load));
    const second = cache.getOrLoad('a', staying, open.load);
    caller.abort(left);
    await expect(first).resolves.toBe(left);
    expect(open.budget()?.signal.aborted).toBe(false);
    open.resolve('value');
    await expect(second).resolves.toBe('value');
    expect(cache.get('a')).toBe('value');
  });

  it('aborts the lookup when the last call leaves, and keeps no late answer', async () => {
    const cache = newCache();
    const open = openLoad<string>();
    const callers = [new AbortController(), new AbortController()];
    using first = startCallBudget(callers[0]!.signal);
    using second = startCallBudget(callers[1]!.signal);
    const calls = [first, second].map((budget) =>
      outcomeOf(cache.getOrLoad('a', budget, open.load)),
    );
    callers[0]!.abort(new Error('one'));
    expect(open.budget()?.signal.aborted).toBe(false);
    callers[1]!.abort(new Error('two'));
    expect(open.budget()?.signal.reason).toEqual(new Error('two'));
    await expect(Promise.all(calls)).resolves.toEqual([new Error('one'), new Error('two')]);

    open.resolve('too late');
    await vi.advanceTimersByTimeAsync(0);
    expect(cache.get('a')).toBeUndefined();
  });

  it('starts afresh for a call that comes after an abandoned lookup', async () => {
    const cache = newCache();
    const abandoned = openLoad<string>();
    const fresh = openLoad<string>();
    const caller = new AbortController();
    using leaving = startCallBudget(caller.signal);
    using staying = startCallBudget(never);
    const gone = outcomeOf(cache.getOrLoad('a', leaving, abandoned.load));
    caller.abort(new Error('the caller left'));
    await gone;

    const call = cache.getOrLoad('a', staying, fresh.load);
    // The end of the old lookup must not end the wait for the new one.
    abandoned.reject(new Error('aborted'));
    await vi.advanceTimersByTimeAsync(0);
    const joined = cache.getOrLoad('a', staying, fresh.load);
    fresh.resolve('new');
    await expect(Promise.all([call, joined])).resolves.toEqual(['new', 'new']);
    expect(fresh.load).toHaveBeenCalledTimes(1);
  });

  it('gives the lookup as much time as the longest of the calls that wait', async () => {
    const cache = newCache();
    const open = openLoad<string>();
    using short = startCallBudget(never, 1000);
    const first = outcomeOf(cache.getOrLoad('a', short, open.load));
    const shared = open.budget();
    expect(shared?.remainingMs()).toBe(1000);

    using long = startCallBudget(never, 5000);
    const second = cache.getOrLoad('a', long, open.load);
    expect(shared?.remainingMs()).toBe(5000);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(first).resolves.toMatchObject({ name: 'TimeoutError' });
    expect(shared?.remainingMs()).toBe(4000);
    expect(shared?.signal.aborted).toBe(false);
    expect(shared?.expired).toBe(false);
    open.resolve('value');
    await expect(second).resolves.toBe('value');
  });

  it('tells the lookup whether the clock or the caller ended it', async () => {
    const cache = newCache();
    const timedOut = openLoad<string>();
    using short = startCallBudget(never, 1000);
    const first = outcomeOf(cache.getOrLoad('a', short, timedOut.load));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await first).toBe(short.signal.reason);
    expect(timedOut.budget()?.expired).toBe(true);
    expect(timedOut.budget()?.remainingMs()).toBe(0);

    const cancelled = openLoad<string>();
    const caller = new AbortController();
    using long = startCallBudget(caller.signal, 1000);
    const second = outcomeOf(cache.getOrLoad('b', long, cancelled.load));
    caller.abort(new Error('the caller left'));
    await second;
    expect(cancelled.budget()?.expired).toBe(false);
  });

  it('does not start a lookup for a call that is already over', async () => {
    const cache = newCache();
    const load = vi.fn(async () => 'value');
    const left = new Error('the caller left');
    using budget = startCallBudget(AbortSignal.abort(left));
    await expect(cache.getOrLoad('a', budget, load)).rejects.toBe(left);
    expect(load).not.toHaveBeenCalled();
  });
});
