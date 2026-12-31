/**
 * @fileoverview Tests of the one way to an upstream service. Only `fetch` is faked; the queue, the retries, and the clock are the real ones on fake timers.
 * @module tests/services/shared/http.test
 */

import { gzipSync } from 'node:zlib';
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startCallBudget } from '@/services/shared/call-budget.js';
import {
  disposeUpstreams,
  failureReason,
  geocoderUpstream,
  getBytes,
  getJson,
  readNumpyHeader,
  type UpstreamRequest,
  upstreamFor,
} from '@/services/shared/http.js';
import packageJson from '../../../package.json' with { type: 'json' };
import { runToEnd, settle } from '../../helpers/clock.js';
import { failureOf } from '../../helpers/failure.js';
import {
  body,
  broken,
  cutAfter,
  delayed,
  FakeNetwork,
  held,
  json,
  longBody,
  silent,
  stallAfter,
  status,
} from '../../helpers/fake-network.js';
import { runWithFiles } from '../../helpers/file-clock.js';
import { npyFile, npyWithHeader } from '../../helpers/npy.js';

const SEARCH = 'planetarycomputer.microsoft.com/api/stac/v1/search';
const CROP = 'planetarycomputer.microsoft.com/api/data/v1/item/crop';
const GEOCODER = 'nominatim.openstreetmap.org/search';

const Answer = z.object({ count: z.number() });
const network = new FakeNetwork();
const ctx = createMockContext();
const never = new AbortController().signal;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
  // The middle of the spread that the waits between attempts have: 500 ms, then 1,000 ms.
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  network.install();
});

afterEach(() => {
  disposeUpstreams();
  vi.useRealTimers();
  vi.restoreAllMocks();
  network.restore();
});

/** Reads JSON the way a catalog search does. */
async function search(
  request: Partial<UpstreamRequest> = {},
  { signal = never, totalMs = 50_000 }: { signal?: AbortSignal; totalMs?: number } = {},
) {
  const url = `https://${SEARCH}`;
  using budget = startCallBudget(signal, totalMs);
  return await getJson(upstreamFor(url), { kind: 'search', url, ...request }, Answer, budget, ctx);
}

/** Reads bytes the way a band read does. */
async function read(request: Partial<UpstreamRequest> = {}) {
  const url = `https://${CROP}`;
  using budget = startCallBudget(never);
  return await getBytes(upstreamFor(url), { kind: 'read', url, ...request }, budget, ctx);
}

/** Looks a place up in the geocoder's queue. */
async function lookUp(name = 'Paris') {
  using budget = startCallBudget(never);
  const url = `https://${GEOCODER}?q=${name}`;
  return await getJson(geocoderUpstream(), { kind: 'geocode', url }, Answer, budget, ctx);
}

/** Milliseconds from the first request of an address to each of them. */
function startsOf(address: string): number[] {
  const sent = network.sentTo(address);
  return sent.map(({ atMs }) => atMs - (sent[0]?.atMs ?? 0));
}

describe('upstreamFor', () => {
  it('gives one queue to a host, whatever the path', () => {
    const catalog = upstreamFor('https://planetarycomputer.microsoft.com/api/stac/v1/search');
    expect(upstreamFor('https://planetarycomputer.microsoft.com/api/data/v1/item')).toBe(catalog);
    expect(catalog.name).toBe('planetarycomputer.microsoft.com');
    expect(upstreamFor('https://api.imagery.hotosm.org/stac/search')).not.toBe(catalog);
  });

  it.each([
    'https://earth-search.aws.element84.com/v1/search',
    'https://vantor-opendata.s3.amazonaws.com/events/catalog.json',
    'https://maxar-opendata.s3.amazonaws.com/events/x/collection.json',
    'https://data.source.coop/planet/disasterdata/catalog.json',
    'https://e84-earth-search-sentinel-data.s3.us-west-2.amazonaws.com/a/B04.tif',
    'https://sentinel-cogs.s3.us-west-2.amazonaws.com/a/B04.tif',
  ])('knows %s', (url) => {
    expect(upstreamFor(url).name).toBe(new URL(url).host);
  });

  it.each([
    ['another host', 'https://example.org/search'],
    ['a host that only starts like a known one', 'https://data.source.coop.example.org/x.json'],
    ['a known host as the user name', 'https://data.source.coop@example.org/x.json'],
    ['a known host on another port', 'https://data.source.coop:8443/x.json'],
    ['plain http', 'http://data.source.coop/x.json'],
    ['a file path', 'file:///etc/hosts'],
    ['no URL at all', 'catalog.json'],
  ])('refuses %s', async (_, url) => {
    const error = await failureOf(() => upstreamFor(url));
    expect(error.code).toBe(JsonRpcErrorCode.InternalError);
    expect(failureReason(error)).toBeUndefined();
  });

  it('sends at most six requests at once to one host and lets other hosts through', async () => {
    const first = held(json({ count: 1 }));
    const other = 'api.imagery.hotosm.org/stac/search';
    network.on(SEARCH, first.reply, silent()).on(other, json({ count: 2 }));
    const calls = Array.from({ length: 8 }, () => search().catch(() => undefined));
    await settle();
    expect(network.sentTo(SEARCH)).toHaveLength(6);

    await expect(
      getJson(
        upstreamFor(`https://${other}`),
        { kind: 'search', url: `https://${other}` },
        Answer,
        startCallBudget(never),
        ctx,
      ),
    ).resolves.toEqual({ count: 2 });

    first.answer();
    await settle();
    expect(network.sentTo(SEARCH)).toHaveLength(7);
    await vi.runAllTimersAsync();
    await Promise.all(calls);
  });
});

describe('getJson', () => {
  it('sends a GET that names the server and keeps only the fields of the schema', async () => {
    network.on(SEARCH, json({ count: 3, unknown: 'x' }));
    await expect(search({ headers: { 'Accept-Language': 'en' } })).resolves.toEqual({ count: 3 });
    const [request] = network.sent;
    expect(request?.method).toBe('GET');
    expect(request?.headers.get('user-agent')).toBe(
      `satellite-imagery-mcp-server/${packageJson.version} (+https://github.com/cyanheads/satellite-imagery-mcp-server)`,
    );
    expect(request?.headers.get('accept-language')).toBe('en');
    expect(request?.headers.has('content-type')).toBe(false);
    expect(request?.json).toBeUndefined();
  });

  it('sends a body as JSON in a POST', async () => {
    network.on(SEARCH, json({ count: 0 }));
    await search({ body: { collections: ['naip'], limit: 5 } });
    const [request] = network.sent;
    expect(request?.method).toBe('POST');
    expect(request?.headers.get('content-type')).toBe('application/json');
    expect(request?.json).toEqual({ collections: ['naip'], limit: 5 });
  });

  it.each([
    ['a server error', status(503)],
    ['a gateway timeout', status(504)],
    ['a request timeout', status(408)],
    ['a rate limit', status(429)],
    ['a refused connection', broken()],
    ['a web page', body('<!DOCTYPE html><title>Maintenance</title>')],
    ['a web page without a doctype', body('  <html><body>x</body></html>')],
    ['half of the JSON', body('{"count": ')],
    ['a body that breaks off', cutAfter(5, '{"count": 1}')],
  ])('asks again after %s', async (_, failing) => {
    network.on(SEARCH, failing, failing, json({ count: 1 }));
    const { value } = await runToEnd(() => search());
    expect(value).toEqual({ count: 1 });
    expect(network.sent).toHaveLength(3);
  });

  it('waits half a second, then a second, and gives up after three attempts', async () => {
    network.on(SEARCH, status(503));
    const { elapsedMs, error } = await runToEnd(() => search());
    expect(startsOf(SEARCH)).toEqual([0, 500, 1500]);
    expect(elapsedMs).toBe(1500);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: `The image source failed: planetarycomputer.microsoft.com answered HTTP 503.`,
      data: {
        reason: 'source_unavailable',
        host: 'planetarycomputer.microsoft.com',
        status: 503,
      },
    });
  });

  it('waits as long as the upstream asks before the next attempt', async () => {
    network.on(SEARCH, status(429, { 'Retry-After': '4' }), json({ count: 1 }));
    const { value } = await runToEnd(() => search());
    expect(value).toEqual({ count: 1 });
    expect(startsOf(SEARCH)).toEqual([0, 4000]);
  });

  it('preserves an explicit zero wait after the final failed attempt', async () => {
    network.on(SEARCH, status(429, { 'Retry-After': '0' }));
    const { error } = await runToEnd(() => search());
    expect(network.sent).toHaveLength(3);
    expect(error).toMatchObject({
      data: { reason: 'source_unavailable', status: 429, retryAfter: 0 },
    });
  });

  it.each([
    ['seconds', '40'],
    ['a date', 'Wed, 23 Dec 2026 12:00:40 GMT'],
  ])(
    'gives up at once when the wait asked for, in %s, is longer than the time left',
    async (_, wait) => {
      network.on(SEARCH, status(429, { 'Retry-After': wait }));
      const { elapsedMs, error } = await runToEnd(() => search());
      expect(elapsedMs).toBe(0);
      expect(network.sent).toHaveLength(1);
      expect(error).toMatchObject({
        data: { reason: 'source_unavailable', status: 429, retryAfter: 40 },
      });
    },
  );

  it('holds back the other requests to a host that asked for a pause', async () => {
    network.on(SEARCH, status(429, { 'Retry-After': '4' }), json({ count: 1 }));
    const slowed = search();
    await settle();
    const second = search();
    await vi.advanceTimersByTimeAsync(3999);
    expect(network.sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(Promise.all([slowed, second])).resolves.toEqual([{ count: 1 }, { count: 1 }]);
    expect(startsOf(SEARCH)).toEqual([0, 4000, 4000]);
  });

  it.each([401, 403])('reports HTTP %i from imagery as unavailable without retry', async (code) => {
    network.on(SEARCH, status(code));
    network.on(CROP, status(code));
    for (const work of [() => search(), () => read({ kind: 'check' }), () => read()]) {
      const { error } = await runToEnd(async () => await work());
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        data: {
          host: 'planetarycomputer.microsoft.com',
          status: code,
          reason: 'source_unavailable',
        },
      });
    }
    expect(network.sent).toHaveLength(3);
  });

  it.each([400, 404, 422])(
    'reports HTTP %i as a fault of this server and does not ask again',
    async (code) => {
      network.on(SEARCH, status(code));
      const { error } = await runToEnd(() => search());
      expect(network.sent).toHaveLength(1);
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.InternalError,
        data: { host: 'planetarycomputer.microsoft.com', status: code },
      });
      expect(failureReason(error)).toBeUndefined();
    },
  );

  it('reports JSON of another shape as a fault of this server, with the fields', async () => {
    network.on(SEARCH, json({ count: 'three' }));
    const { error } = await runToEnd(() => search());
    expect(network.sent).toHaveLength(1);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.InternalError,
      data: { host: 'planetarycomputer.microsoft.com', fields: ['count'] },
    });
    expect(failureReason(error)).toBeUndefined();
  });

  it.each([
    ['never answers', silent()],
    ['stops in the middle of the body', stallAfter(5, '{"count": 1}')],
  ])('ends an attempt after 8 s and the request after 12 s when the host %s', async (_, reply) => {
    network.on(SEARCH, reply);
    const { elapsedMs, error } = await runToEnd(() => search());
    expect(startsOf(SEARCH)).toEqual([0, 8500]);
    expect(elapsedMs).toBe(12_000);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: `The image source failed: planetarycomputer.microsoft.com did not answer in time.`,
      data: { reason: 'source_unavailable' },
    });
  });

  it('gives a slow band read 20 s an attempt and 25 s in all', async () => {
    network.on(CROP, silent());
    const { elapsedMs, error } = await runToEnd(() => read());
    expect(startsOf(CROP)).toEqual([0, 20_500]);
    expect(elapsedMs).toBe(25_000);
    expect(failureReason(error)).toBe('source_unavailable');
  });

  it('names the last answer when no time is left for another attempt', async () => {
    // Fails at 5.4 s, asks again at 5.9 s, and fails at 11.3 s. The next wait would end after 12 s.
    network.on(SEARCH, delayed(5400, status(502)));
    const { elapsedMs, error } = await runToEnd(() => search());
    expect(network.sent).toHaveLength(2);
    expect(elapsedMs).toBe(11_300);
    expect(error).toMatchObject({
      message: `The image source failed: planetarycomputer.microsoft.com answered HTTP 502.`,
      data: { reason: 'source_unavailable', status: 502 },
    });
  });

  it('ends with the reason of the call when the time of the call runs out', async () => {
    network.on(SEARCH, silent());
    using budget = startCallBudget(never, 3000);
    const url = `https://${SEARCH}`;
    const { elapsedMs, error } = await runToEnd(() =>
      getJson(upstreamFor(url), { kind: 'search', url }, Answer, budget, ctx),
    );
    expect(elapsedMs).toBe(3000);
    expect(error).toBe(budget.signal.reason);
    expect(error).toMatchObject({ name: 'TimeoutError' });
    expect(failureReason(error)).toBeUndefined();
    expect(budget.expired).toBe(true);
  });

  it('reports the source when it failed and the call has too little time left to ask again', async () => {
    network.on(SEARCH, status(503));
    const { elapsedMs, error } = await runToEnd(() => search({}, { totalMs: 700 }));
    // The next wait would end at 1.5 s. The call still has 200 ms, for another source.
    expect(network.sent).toHaveLength(2);
    expect(elapsedMs).toBe(500);
    expect(failureReason(error)).toBe('source_unavailable');
  });

  it('sends nothing when the time of the call is already over', async () => {
    network.on(SEARCH, json({ count: 1 }));
    using budget = startCallBudget(never, 1000);
    // The timer has not run yet, as after a long loop over pixels.
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 5000);
    const url = `https://${SEARCH}`;
    await expect(
      getJson(upstreamFor(url), { kind: 'search', url }, Answer, budget, ctx),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(network.sent).toHaveLength(0);
  });

  it('stops at once when the caller leaves, and hands back the reason untouched', async () => {
    network.on(SEARCH, silent());
    const caller = new AbortController();
    const left = new Error('the caller left');
    const outcome = search({}, { signal: caller.signal }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(100);
    caller.abort(left);
    await expect(outcome).resolves.toBe(left);
    await vi.runAllTimersAsync();
    expect(network.sent).toHaveLength(1);
  });

  it('does not ask again when the caller leaves while it waits for the next attempt', async () => {
    network.on(SEARCH, status(503));
    const caller = new AbortController();
    const left = new Error('the caller left');
    const outcome = search({}, { signal: caller.signal }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(200);
    caller.abort(left);
    await expect(outcome).resolves.toBe(left);
    await vi.runAllTimersAsync();
    expect(network.sent).toHaveLength(1);
  });
});

describe('getBytes', () => {
  const jpeg = Uint8Array.of(0xff, 0xd8, 1, 2, 3, 0xff, 0xd9);

  it('returns the bytes', async () => {
    network.on(CROP, body(jpeg));
    await expect(read()).resolves.toEqual(jpeg);
  });

  it('returns undefined for 204, which means that no image touches the box', async () => {
    network.on(CROP, status(204));
    await expect(read({ expect: { format: 'jpeg' } })).resolves.toBeUndefined();
  });

  it.each(['check', 'read'] as const)('reports a 404 on a %s as image_not_found', async (kind) => {
    network.on(CROP, status(404));
    const { error } = await runToEnd(() => read({ kind }));
    expect(network.sent).toHaveLength(1);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      data: { reason: 'image_not_found', status: 404 },
    });
  });

  it('reports a 404 on a search as a fault of this server', async () => {
    network.on(CROP, status(404));
    const { error } = await runToEnd(() => read({ kind: 'search' }));
    expect(error).toMatchObject({ code: JsonRpcErrorCode.InternalError });
    expect(failureReason(error)).toBeUndefined();
  });

  it.each([
    ['does not start like a JPEG', Uint8Array.of(0x89, 0x50, 1, 0xff, 0xd9)],
    ['does not end like a JPEG', jpeg.slice(0, -1)],
    ['is empty', new Uint8Array()],
  ])('asks again for a picture that %s', async (_, bytes) => {
    network.on(CROP, body(bytes), body(jpeg));
    const { value } = await runToEnd(() => read({ expect: { format: 'jpeg' } }));
    expect(value).toEqual(jpeg);
    expect(network.sent).toHaveLength(2);
  });

  it('takes an array of the shape asked for', async () => {
    const file = npyFile(new Uint16Array(24), [2, 3, 4]);
    network.on(CROP, body(file));
    const expected = { format: 'npy', layers: 2, height: 3, width: 4 } as const;
    await expect(read({ expect: expected })).resolves.toEqual(file);
  });

  it.each([
    ['has its sides swapped', npyFile(new Uint16Array(24), [2, 4, 3])],
    ['lacks the mask layer', npyFile(new Uint16Array(12), [1, 3, 4])],
    ['is cut off', npyFile(new Uint16Array(24), [2, 3, 4]).slice(0, -1)],
    ['is a picture', jpeg],
  ])('gives up on an array that %s, after asking three times', async (_, bytes) => {
    network.on(CROP, body(bytes));
    const expected = { format: 'npy', layers: 2, height: 3, width: 4 } as const;
    const { error } = await runToEnd(() => read({ expect: expected }));
    expect(network.sent).toHaveLength(3);
    expect(error).toMatchObject({
      message: `The image source failed: planetarycomputer.microsoft.com gave no usable answer.`,
      data: { reason: 'source_unavailable' },
    });
  });

  it.each(['Range', 'range'])('takes only a 206 for a request with a %s header', async (name) => {
    const headers = { [name]: 'bytes=0-6' };
    network.on(CROP, body(new Uint8Array(100)), body(jpeg, 206));
    const { value } = await runToEnd(() => read({ headers }));
    expect(value).toEqual(jpeg);
    expect(network.sent.map((request) => request.headers.get('range'))).toEqual([
      'bytes=0-6',
      'bytes=0-6',
    ]);
  });

  it('takes a 204 for a byte range as a failed attempt, not as ground without an image', async () => {
    const headers = { Range: 'bytes=0-6' };
    network.on(CROP, status(204), body(jpeg, 206));
    const { value } = await runToEnd(() => read({ headers }));
    expect(value).toEqual(jpeg);
    expect(network.sent).toHaveLength(2);

    network.on(CROP, status(204));
    const { error } = await runToEnd(() => read({ headers }));
    expect(error).toMatchObject({ data: { reason: 'source_unavailable' } });
    expect(network.sent).toHaveLength(5);
  });
});

describe('a redirect', () => {
  const ELSEWHERE = 'example.org/moved';
  const to = (code: number) => status(code, { Location: `https://${ELSEWHERE}` });
  const moved = (code: number) => ({
    code: JsonRpcErrorCode.ServiceUnavailable,
    message: `The image source failed: planetarycomputer.microsoft.com answered HTTP ${code}.`,
    data: { reason: 'source_unavailable', host: 'planetarycomputer.microsoft.com', status: code },
  });

  beforeEach(() => {
    network.on(ELSEWHERE, json({ count: 9 }));
  });

  it.each([301, 302, 303, 307, 308])(
    'with HTTP %i is not followed, and is a source that failed',
    async (code) => {
      network.on(SEARCH, to(code));
      const { error } = await runToEnd(() => search());
      expect(error).toMatchObject(moved(code));
      expect(network.sentTo(ELSEWHERE)).toEqual([]);
      expect(network.sentTo(SEARCH)).toHaveLength(3);
    },
  );

  it('is not followed when it answers a later attempt', async () => {
    network.on(SEARCH, status(503), to(302));
    const { error } = await runToEnd(() => search({ body: { limit: 5 } }));
    expect(error).toMatchObject(moved(302));
    expect(network.sentTo(ELSEWHERE)).toEqual([]);
  });

  it('is asked for again like any answer that is not usable', async () => {
    network.on(SEARCH, to(302), json({ count: 1 }));
    const { value } = await runToEnd(() => search());
    expect(value).toEqual({ count: 1 });
    expect(network.sentTo(ELSEWHERE)).toEqual([]);
  });

  it('in place of a crop is a source that failed, not an image that is missing', async () => {
    network.on(CROP, to(307));
    const { error } = await runToEnd(() => read());
    expect(error).toMatchObject(moved(307));
    expect(network.sentTo(ELSEWHERE)).toEqual([]);
  });

  it('without an address is a source that failed too', async () => {
    network.on(SEARCH, status(300));
    const { error } = await runToEnd(() => search());
    expect(error).toMatchObject(moved(300));
  });

  it('of the geocoder has the reason of a lookup', async () => {
    network.on(GEOCODER, to(301));
    const { error } = await runToEnd(() => lookUp());
    expect(error).toMatchObject({
      message: 'The place lookup failed: nominatim answered HTTP 301.',
      data: { reason: 'geocoder_unavailable', status: 301 },
    });
    expect(network.sentTo(ELSEWHERE)).toEqual([]);
  });
});

describe('the length of a body', () => {
  const PIECE = 65_536;
  /** One piece is on its way while another is looked at. */
  const AHEAD = 2 * PIECE;
  /** 2 layers of 3 rows and 4 columns, the last of them the mask. */
  const small = { format: 'npy', layers: 2, height: 3, width: 4 } as const;
  /** The same ground as a picture, whose number of layers is not known before. */
  const picture = { format: 'npy', height: 3, width: 4 } as const;
  const failed = {
    code: JsonRpcErrorCode.ServiceUnavailable,
    message: `The image source failed: planetarycomputer.microsoft.com gave no usable answer.`,
    data: { reason: 'source_unavailable' },
  };

  it('of JSON is at most 50 MB, and a longer one is not asked for again', async () => {
    const { reply, taken } = longBody(60_000_000);
    network.on(SEARCH, reply);
    const { error } = await runToEnd(() => search());
    expect(error).toMatchObject(failed);
    expect(network.sent).toHaveLength(1);
    expect(taken()).toBeGreaterThan(50_000_000);
    expect(taken()).toBeLessThanOrEqual(50_000_000 + AHEAD);
  });

  it('of JSON may be that of the largest pages of the catalogs, 10 MB', async () => {
    const start = new TextEncoder().encode('{"count": 4}');
    network.on(SEARCH, longBody(10_000_000, { start }).reply);
    await expect(search()).resolves.toEqual({ count: 4 });
  });

  it('is refused by the length stated, before more than the first piece is read', async () => {
    const { reply, taken } = longBody(60_000_000, { headers: { 'Content-Length': '60000000' } });
    network.on(SEARCH, reply);
    const { error } = await runToEnd(() => search());
    expect(error).toMatchObject(failed);
    expect(network.sent).toHaveLength(1);
    expect(taken()).toBeLessThanOrEqual(PIECE);
  });

  it('is counted unpacked: the length stated for a packed body is another one', async () => {
    const headers = { 'Content-Encoding': 'gzip', 'Content-Length': '60000000' };
    const answer = '{"count": 4}';
    // Node's fetch returns decoded bytes. On Bun the framework asks for the wire bytes.
    network.on(
      SEARCH,
      ({ headers: sent }) =>
        new Response(sent.has('accept-encoding') ? gzipSync(answer) : answer, { headers }),
    );
    await expect(search()).resolves.toEqual({ count: 4 });

    // Count bytes pulled at the decoded boundary. A compressor can read ahead by megabytes.
    const long = longBody(60_000_000, {
      headers: { 'Content-Encoding': 'identity', 'Content-Length': '9000' },
    });
    network.on(SEARCH, long.reply);
    const { error } = await runToEnd(() => search());
    expect(error).toMatchObject(failed);
    expect(long.taken()).toBeLessThanOrEqual(50_000_000 + AHEAD);
  });

  it('refuses a compressed range that expands past the requested bytes', async () => {
    const expanded = new Uint8Array(101);
    const packed = gzipSync(expanded);
    network.on(
      CROP,
      ({ headers }) =>
        new Response(headers.has('accept-encoding') ? packed : expanded, {
          status: 206,
          headers: { 'Content-Encoding': 'gzip', 'Content-Length': String(packed.length) },
        }),
    );
    const { error } = await runWithFiles(() => read({ headers: { Range: 'bytes=50-149' } }));
    expect(error).toMatchObject(failed);
    expect(network.sent).toHaveLength(1);
  });

  it('of the geocoder has the same bound and the reason of a lookup', async () => {
    const { reply } = longBody(60_000_000);
    network.on(GEOCODER, reply);
    const { error } = await runToEnd(() => lookUp());
    expect(error).toMatchObject({ data: { reason: 'geocoder_unavailable' } });
    expect(network.sent).toHaveLength(1);
  });

  it('of a picture is at most 16 MB', async () => {
    const { reply, taken } = longBody(20_000_000, { start: Uint8Array.of(0xff, 0xd8) });
    network.on(CROP, reply);
    const { error } = await runToEnd(() => read({ expect: { format: 'jpeg' } }));
    expect(error).toMatchObject(failed);
    expect(network.sent).toHaveLength(1);
    expect(taken()).toBeLessThanOrEqual(16_000_000 + AHEAD);
  });

  it.each([
    ['one byte more', 1],
    ['many bytes more', 1_000_000],
  ])('of a byte range is the one asked for, not %s', async (_, more) => {
    const { reply, taken } = longBody(100 + more, { code: 206 });
    network.on(CROP, reply);
    const { error } = await runToEnd(() => read({ headers: { Range: 'bytes=50-149' } }));
    expect(error).toMatchObject(failed);
    expect(network.sent).toHaveLength(1);
    expect(taken()).toBeLessThanOrEqual(AHEAD);
  });

  it('of a byte range is shorter where the file ends', async () => {
    network.on(CROP, body(new Uint8Array(30), 206));
    const headers = { Range: 'bytes=50-149' };
    await expect(read({ headers })).resolves.toHaveLength(30);
  });

  it.each([
    ['one byte', new Uint8Array(24), 25],
    ['two bytes', new Uint16Array(24), 49],
    ['four bytes', new Float32Array(24), 97],
  ])(
    'of an array of values of %s is the one its shape gives, not a byte more',
    async (_, values, valueBytes) => {
      const start = npyFile(values, [2, 3, 4]);
      network.on(CROP, longBody(128 + valueBytes, { start }).reply);
      const { error } = await runToEnd(() => read({ expect: small }));
      expect(error).toMatchObject(failed);
      expect(network.sent).toHaveLength(1);
    },
  );

  it('of an array is read no further than its shape gives', async () => {
    const start = npyFile(new Uint16Array(24), [2, 3, 4]);
    const { reply, taken } = longBody(5_000_000, { start });
    network.on(CROP, reply);
    await runToEnd(() => read({ expect: small }));
    expect(taken()).toBeLessThanOrEqual(start.length + AHEAD);
  });

  it.each([
    ['has another shape', npyFile(new Uint16Array(24), [2, 4, 3])],
    ['is no array', new TextEncoder().encode('<html>'.padEnd(200))],
  ])('does not matter for a body that %s: its start tells, each time', async (_, start) => {
    const { reply, taken } = longBody(5_000_000, { start });
    network.on(CROP, reply);
    const { error } = await runToEnd(() => read({ expect: small }));
    expect(error).toMatchObject(failed);
    expect(network.sent).toHaveLength(3);
    expect(taken()).toBeLessThanOrEqual(3 * (start.length + AHEAD));
  });

  it('of an array does not depend on the pieces it arrives in', async () => {
    const file = npyFile(
      Uint16Array.from({ length: 24 }, (_, at) => 1000 * at),
      [2, 3, 4],
    );
    const inPieces = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(stream) {
            for (let at = 0; at < file.length; at += 7) stream.enqueue(file.slice(at, at + 7));
            stream.close();
          },
        }),
      );
    network.on(CROP, inPieces);
    await expect(read({ expect: small })).resolves.toEqual(file);
  });

  it('leaves the values where a typed array can view them, whatever buffer they arrive in', async () => {
    const file = npyFile(
      Uint16Array.from({ length: 24 }, (_, at) => 1000 * at),
      [2, 3, 4],
    );
    // The body starts at byte 3 of a buffer that holds more than the body.
    const shared = new Uint8Array(file.length + 10);
    shared.set(file, 3);
    const piece = shared.subarray(3, 3 + file.length);
    const reply = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(stream) {
            stream.enqueue(piece);
            stream.close();
          },
        }),
      );
    network.on(CROP, reply);
    const found = await read({ expect: small });
    if (!found) throw new Error('The crop has a body.');
    const values = new Uint16Array(found.buffer, found.byteOffset + 128, 24);
    expect([values[0], values[1], values[23]]).toEqual([0, 1000, 23_000]);
  });

  it.each([1, 3])('of a picture as an array has room for %i bands and the mask', async (bands) => {
    const file = npyFile(new Uint8Array((bands + 1) * 12), [bands + 1, 3, 4]);
    network.on(CROP, body(file));
    await expect(read({ expect: picture })).resolves.toEqual(file);
  });

  it.each([
    ['four bands', new Uint8Array(60), 5],
    ['values of two bytes', new Uint16Array(48), 4],
    ['values of four bytes', new Float32Array(24), 2],
  ])(
    'of a picture with %s is longer than a picture has, so the image is not found',
    async (_, values, layers) => {
      const start = npyFile(values, [layers, 3, 4]);
      const headers = { 'Content-Length': String(start.length) };
      const { reply, taken } = longBody(5_000_000, { headers, start: start.slice(0, 128) });
      network.on(CROP, reply);
      const { error } = await runToEnd(() => read({ expect: picture }));
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        message: 'The file of this image holds measured values, not a picture.',
        data: { reason: 'image_not_found' },
      });
      expect(network.sent).toHaveLength(1);
      expect(taken()).toBeLessThanOrEqual(128 + PIECE);
    },
  );
});

describe('geocoderUpstream', () => {
  it('starts one lookup a second and never two at once', async () => {
    network.on(
      GEOCODER,
      json({ count: 1 }),
      delayed(1700, json({ count: 2 })),
      json({ count: 3 }),
      json({ count: 4 }),
    );
    const lookups = Promise.all([lookUp('a'), lookUp('b'), lookUp('c'), lookUp('d')]);
    await vi.runAllTimersAsync();
    expect(await lookups).toEqual([{ count: 1 }, { count: 2 }, { count: 3 }, { count: 4 }]);
    // The second takes 1.7 s, so the third starts when it ends.
    expect(startsOf(GEOCODER)).toEqual([0, 1000, 2700, 3700]);
  });

  it('turns lookups away when they would wait longer than 10 s', async () => {
    network.on(GEOCODER, json({ count: 1 }));
    const lookups = Array.from({ length: 13 }, (_, index) =>
      lookUp(String(index)).then(
        () => 'found',
        (error: unknown) => error,
      ),
    );
    await settle();
    // One is answered, ten wait up to 10 s, and the other two leave at once.
    const refused = await Promise.all(lookups.slice(11));
    for (const error of refused) {
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        message: 'The place lookup failed: too many lookups are waiting.',
        data: { reason: 'geocoder_unavailable', host: 'nominatim', retryAfter: expect.any(Number) },
      });
    }
    await vi.runAllTimersAsync();
    expect(await Promise.all(lookups.slice(0, 11))).toEqual(Array(11).fill('found'));
    expect(network.sent).toHaveLength(11);
  });

  it('reports a geocoder that is down under its own reason', async () => {
    network.on(GEOCODER, status(503));
    const { error } = await runToEnd(() => lookUp());
    expect(network.sent).toHaveLength(3);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: 'The place lookup failed: nominatim answered HTTP 503.',
      data: { reason: 'geocoder_unavailable', status: 503 },
    });
  });

  it('reports a refusal by the geocoder under the same reason, with the wait it asks for', async () => {
    network.on(GEOCODER, status(403, { 'Retry-After': '600' }));
    const { error } = await runToEnd(() => lookUp());
    expect(network.sent).toHaveLength(1);
    expect(error).toMatchObject({
      data: { reason: 'geocoder_unavailable', status: 403, retryAfter: 600 },
    });
  });
});

describe('disposeUpstreams', () => {
  it('turns away the requests that wait and lets later ones start new queues', async () => {
    network.on(GEOCODER, json({ count: 1 }));
    await lookUp('first');
    const waiting = lookUp('second').catch((error: unknown) => error);
    await settle();
    disposeUpstreams();
    await expect(waiting).resolves.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(network.sent).toHaveLength(1);
    await expect(lookUp('third')).resolves.toEqual({ count: 1 });
  });
});

describe('failureReason', () => {
  it('reads the reason of an McpError and of nothing else', () => {
    const { InternalError } = JsonRpcErrorCode;
    expect(failureReason(new McpError(InternalError, 'x', { reason: 'some_reason' }))).toBe(
      'some_reason',
    );
    expect(failureReason(new McpError(InternalError, 'x', { reason: 5 }))).toBeUndefined();
    expect(failureReason(new McpError(InternalError, 'x'))).toBeUndefined();
    expect(failureReason(Object.assign(new Error('x'), { data: { reason: 'y' } }))).toBeUndefined();
    expect(failureReason(undefined)).toBeUndefined();
  });
});

describe('readNumpyHeader', () => {
  it.each([
    ['|u1', new Uint8Array(6), 1],
    ['<u2', new Uint16Array(6), 2],
    ['<f4', new Float32Array(6), 4],
  ] as const)('reads type %s and shape', (type, values, valueBytes) => {
    const file = npyFile(values, [1, 2, 3]);
    const header = readNumpyHeader(file);
    expect(header).toEqual({
      type,
      layers: 1,
      height: 2,
      width: 3,
      dataOffset: file.length - 6 * valueBytes,
    });
    expect((header?.dataOffset ?? 1) % 64).toBe(0);
  });

  const good = "{'descr': '<u2', 'fortran_order': False, 'shape': (1, 2, 3), }";
  it.each([
    ['no bytes', new Uint8Array()],
    ['the start of a file', npyWithHeader(good, new Uint16Array(6)).slice(0, 40)],
    ['a value too few', npyWithHeader(good, new Uint16Array(5))],
    ['a value too many', npyWithHeader(good, new Uint16Array(7))],
    ['file version 2', npyWithHeader(good, new Uint16Array(6), [2, 0])],
    ['column order', npyWithHeader(good.replace('False', 'True'), new Uint16Array(6))],
    ['two dimensions', npyWithHeader(good.replace('(1, 2, 3)', '(2, 3)'), new Uint16Array(6))],
    ['another type', npyWithHeader(good.replace('<u2', '>u2'), new Uint16Array(6))],
  ])('refuses %s', (_, file) => {
    expect(readNumpyHeader(file)).toBeUndefined();
  });
});
