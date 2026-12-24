/**
 * @fileoverview Tests of the limit on calls that work on rasters at once.
 * @module tests/services/shared/raster-gate.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startCallBudget } from '@/services/shared/call-budget.js';
import { disposeRasterGate, withRasterSlot } from '@/services/shared/raster-gate.js';
import { settle } from '../../helpers/clock.js';

const never = new AbortController().signal;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  disposeRasterGate();
  vi.useRealTimers();
});

/** Calls that hold their slot until the test ends them, and the names of those that started. */
function newCalls() {
  const started: string[] = [];
  const ends = new Map<string, (error?: Error) => void>();
  const start = (name: string, signal = never) =>
    withRasterSlot(startCallBudget(signal), () => {
      started.push(name);
      return new Promise<string>((resolve, reject) => {
        ends.set(name, (error) => (error ? reject(error) : resolve(name)));
      });
    }).catch((error: unknown) => error);
  return { started, start, end: (name: string, error?: Error) => ends.get(name)?.(error) };
}

describe('withRasterSlot', () => {
  it('returns what the work returns', async () => {
    using budget = startCallBudget(never);
    await expect(withRasterSlot(budget, async () => 42)).resolves.toBe(42);
  });

  it('works on three calls at once and lets the others in by their turn', async () => {
    const { end, start, started } = newCalls();
    const calls = ['a', 'b', 'c', 'd', 'e'].map((name) => start(name));
    await settle();
    expect(started).toEqual(['a', 'b', 'c']);
    end('b');
    await settle();
    expect(started).toEqual(['a', 'b', 'c', 'd']);
    // A call that fails gives its slot back too, and its error comes out unchanged.
    const failure = new Error('a broken picture');
    end('a', failure);
    await settle();
    expect(started).toEqual(['a', 'b', 'c', 'd', 'e']);
    for (const name of ['c', 'd', 'e']) end(name);
    await expect(Promise.all(calls)).resolves.toEqual([failure, 'b', 'c', 'd', 'e']);
  });

  it('turns a call away after 10 s in the queue, with the seconds to wait', async () => {
    const { start, started } = newCalls();
    for (const name of ['a', 'b', 'c']) void start(name);
    const waiting = start('d');
    let isOver = false;
    void waiting.then(() => {
      isOver = true;
    });
    await vi.advanceTimersByTimeAsync(9999);
    expect(isOver).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(waiting).resolves.toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      message:
        'The server is working on as many pictures and measurements as it can. Try again in 10 s.',
      data: { reason: 'server_busy', retryAfter: 10 },
    });
    expect(started).toEqual(['a', 'b', 'c']);
  });

  it('turns a call away at once when twenty already wait', async () => {
    const { start, started } = newCalls();
    for (let index = 0; index < 23; index++) void start(`call ${index}`);
    await settle();
    await expect(start('one too many')).resolves.toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'server_busy', retryAfter: expect.any(Number) },
    });
    expect(started).toHaveLength(3);
  });

  it('lets a waiting call leave with its own reason, and its place goes to the next', async () => {
    const { end, start, started } = newCalls();
    for (const name of ['a', 'b', 'c']) void start(name);
    const caller = new AbortController();
    const left = new Error('the caller left');
    const leaving = start('d', caller.signal);
    void start('e');
    await settle();
    caller.abort(left);
    await expect(leaving).resolves.toBe(left);
    end('a');
    await settle();
    expect(started).toEqual(['a', 'b', 'c', 'e']);
  });
});

describe('disposeRasterGate', () => {
  it('turns away the calls that wait and opens a new gate for later ones', async () => {
    const { start } = newCalls();
    for (const name of ['a', 'b', 'c']) void start(name);
    const waiting = start('d');
    await settle();
    disposeRasterGate();
    await expect(waiting).resolves.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    using budget = startCallBudget(never);
    await expect(withRasterSlot(budget, async () => 'new')).resolves.toBe('new');
  });
});
