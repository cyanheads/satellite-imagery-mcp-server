/**
 * @fileoverview Tests of the switch to Earth Search. The first service is a real request over a fake `fetch`, so every failure is one the HTTP code makes.
 * @module tests/services/shared/earth-search-switch.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startCallBudget } from '@/services/shared/call-budget.js';
import { withEarthSearchFallback } from '@/services/shared/earth-search-switch.js';
import { disposeUpstreams, getBytes, getJson, upstreamFor } from '@/services/shared/http.js';
import { runToEnd } from '../../helpers/clock.js';
import { body, broken, FakeNetwork, json, silent, status } from '../../helpers/fake-network.js';
import { useFreshClock } from '../../helpers/fresh-clock.js';

const SEARCH = 'planetarycomputer.microsoft.com/api/stac/v1/search';
const CROP = 'planetarycomputer.microsoft.com/api/data/v1/item/crop';

const ctx = createMockContext();
const network = new FakeNetwork();

beforeEach(() => {
  useFreshClock('2026-12-23T12:00:00Z');
  network.install();
});

afterEach(() => {
  disposeUpstreams();
  vi.useRealTimers();
  network.restore();
});

interface Call {
  signal?: AbortSignal;
  totalMs?: number;
}

/** Searches Planetary Computer, or answers `earth_search` in its place. */
const search = ({ signal = new AbortController().signal, totalMs = 50_000 }: Call = {}) =>
  runToEnd(async () => {
    using budget = startCallBudget(signal, totalMs);
    const url = `https://${SEARCH}`;
    return await withEarthSearchFallback(
      () => getJson(upstreamFor(url), { kind: 'search', url }, z.string(), budget, ctx),
      async () => 'earth_search',
    );
  });

/** The same for a crop. */
const crop = () =>
  runToEnd(async () => {
    using budget = startCallBudget(new AbortController().signal);
    const url = `https://${CROP}`;
    return await withEarthSearchFallback(
      async () => {
        await getBytes(upstreamFor(url), { kind: 'read', url }, budget, ctx);
        return 'planetary_computer';
      },
      async () => 'earth_search',
    );
  });

const planetary = json('planetary_computer');

it('Planetary Computer is asked while it answers', async () => {
  network.on(SEARCH, planetary);
  expect((await search()).value).toBe('planetary_computer');
});

describe('switches', () => {
  it.each([
    ['a server error', status(500)],
    ['an overload', status(503)],
    ['a gateway without an answer', status(504)],
    ['a rate limit', status(429)],
    ['a broken connection', broken()],
    ['silence', silent()],
    ['a web page in place of JSON', body('<!doctype html><title>Maintenance</title>')],
  ])('on %s', async (_, reply) => {
    network.on(SEARCH, reply);
    expect((await search()).value).toBe('earth_search');
  });
});

describe('does not switch', () => {
  it('on an image that is missing', async () => {
    network.on(CROP, status(404));
    expect((await crop()).error).toMatchObject({ data: { reason: 'image_not_found' } });
    network.on(CROP, body('x'));
    expect((await crop()).value).toBe('planetary_computer');
  });

  it('on a request that was refused', async () => {
    network.on(SEARCH, status(400), planetary);
    expect((await search()).error).toMatchObject({ data: { status: 400 } });
    expect((await search()).value).toBe('planetary_computer');
  });

  it('when the caller leaves', async () => {
    network.on(SEARCH, silent());
    const caller = new AbortController();
    const reason = new Error('The client left.');
    setTimeout(() => caller.abort(reason), 1000);
    expect((await search({ signal: caller.signal })).error).toBe(reason);
    network.on(SEARCH, planetary);
    expect((await search()).value).toBe('planetary_computer');
  });

  it('when the time of the call is up', async () => {
    network.on(SEARCH, silent());
    expect((await search({ totalMs: 3000 })).error).toMatchObject({ name: 'TimeoutError' });
    network.on(SEARCH, planetary);
    expect((await search()).value).toBe('planetary_computer');
  });
});

describe('after a failure', () => {
  it('leaves Planetary Computer alone for 60 seconds, and then asks it again', async () => {
    network.on(SEARCH, status(503));
    await search();
    const failed = network.sent.length;
    network.on(SEARCH, planetary);

    await vi.advanceTimersByTimeAsync(59_999);
    expect((await search()).value).toBe('earth_search');
    expect(network.sent).toHaveLength(failed);

    await vi.advanceTimersByTimeAsync(1);
    expect((await search()).value).toBe('planetary_computer');
  });

  it('sends crops to Earth Search too, because both share the switch', async () => {
    network.on(SEARCH, status(503));
    await search();
    expect((await crop()).value).toBe('earth_search');
    expect(network.sentTo(CROP)).toEqual([]);
  });

  it('pauses anew when it fails again', async () => {
    network.on(SEARCH, status(503));
    await search();
    await vi.advanceTimersByTimeAsync(60_000);
    await search();
    const failed = network.sent.length;
    await vi.advanceTimersByTimeAsync(59_999);
    await search();
    expect(network.sent).toHaveLength(failed);
  });
});

it('a failure of Earth Search reaches the caller', async () => {
  network.on(SEARCH, status(503));
  const failure = new Error('Both are down.');
  const { error } = await runToEnd(async () => {
    using budget = startCallBudget(new AbortController().signal);
    const url = `https://${SEARCH}`;
    return await withEarthSearchFallback(
      () => getJson(upstreamFor(url), { kind: 'search', url }, z.string(), budget, ctx),
      () => Promise.reject(failure),
    );
  });
  expect(error).toBe(failure);
});
