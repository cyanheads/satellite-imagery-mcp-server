/**
 * @fileoverview The one way to an upstream service: pacing per host, retries inside a time limit, checks of the body, and one set of failures for callers to branch on.
 * @module services/shared/http
 */

import type { Context, z } from '@cyanheads/mcp-ts-core';
import { config } from '@cyanheads/mcp-ts-core/config';
import {
  internalError,
  JsonRpcErrorCode,
  McpError,
  notFound,
  serviceUnavailable,
} from '@cyanheads/mcp-ts-core/errors';
import {
  createPacer,
  defaultIsTransient,
  fetchWithTimeout,
  type Pacer,
  withRetry,
} from '@cyanheads/mcp-ts-core/utils';
import {
  API_URLS,
  EARTH_SEARCH_FILE_HOSTS,
  LIMITS,
  READ_TIMEOUTS,
} from '@/services/reference/reference-tables.js';
import type { CallBudget } from '@/services/shared/call-budget.js';

/** What a request is for. It picks the timeouts, and what a 404 or a failure means. */
export type ReadKind = keyof typeof READ_TIMEOUTS;

/** One service and the queue in front of it. Get one from `upstreamFor` or `geocoderUpstream`. */
export interface Upstream {
  /** Longest wait in the queue. Without it a request waits as long as its time limit allows. */
  maxWaitMs?: number;
  /** Host name, or `nominatim` for the geocoder. Appears in error messages. */
  name: string;
  pacer: Pacer;
}

/** Form a body must have. Any other body is a failed attempt and is asked for again. */
export type ExpectedBody =
  | { format: 'jpeg' }
  /** `layers` counts the mask layer that both renderers append. Without it an array of any number of layers passes. */
  | { format: 'npy'; height: number; layers?: number; width: number };

/** One request. */
export interface UpstreamRequest {
  /** Sent as JSON in a POST. Without it the request is a GET. */
  body?: unknown;
  /** Checked by `getBytes`. */
  expect?: ExpectedBody;
  /** Extra headers. With `Range`, any answer but 206 is a failed attempt. */
  headers?: Readonly<Record<string, string>>;
  kind: ReadKind;
  url: string;
}

/** Shape and type of a NumPy array in version 1.0 of its file format. */
export interface NumpyHeader {
  /** Bytes before the values. Always a multiple of 64, so a typed array can view the values in place. */
  dataOffset: number;
  height: number;
  layers: number;
  type: '|u1' | '<u2' | '<f4';
  width: number;
}

const HOSTS: ReadonlySet<string> = new Set([
  ...Object.values(API_URLS).map((url) => new URL(url).host),
  ...EARTH_SEARCH_FILE_HOSTS,
]);

const GEOCODER = 'nominatim';

const upstreams = new Map<string, Upstream>();

/** Runs over the call's remaining time by this much, so the call's own clock always fires first and a call that ran out of time never looks like a failed source. */
const CLOCK_MARGIN_MS = 250;

const BYTES_PER_VALUE = { '|u1': 1, '<u2': 2, '<f4': 4 } as const;

/** The upstream that serves a URL, with one queue per host for the whole process. Refuses a host this server does not use, because some URLs come from catalog answers. */
export function upstreamFor(url: string): Upstream {
  const target = URL.parse(url);
  if (target?.protocol !== 'https:' || !HOSTS.has(target.host)) {
    throw internalError('A catalog pointed to a host this server does not read from.', {
      host: target?.host,
    });
  }
  const { host } = target;
  const known = upstreams.get(host);
  if (known) return known;
  const upstream: Upstream = {
    name: host,
    pacer: createPacer({
      name: host,
      maxConcurrent: LIMITS.requestsPerHost,
      cooldown: { baseMs: 1000, maxMs: 10_000 },
    }),
  };
  upstreams.set(host, upstream);
  return upstream;
}

/** The geocoder, whatever its address: one lookup at a time and at most one a second for the whole process, as the public service requires. */
export function geocoderUpstream(): Upstream {
  const known = upstreams.get(GEOCODER);
  if (known) return known;
  const upstream: Upstream = {
    name: GEOCODER,
    maxWaitMs: LIMITS.geocoderWaitMs,
    pacer: createPacer({
      name: GEOCODER,
      limits: [{ requests: 1, perMs: LIMITS.geocoderGapMs }],
      minStartGapMs: LIMITS.geocoderGapMs,
      maxConcurrent: 1,
      maxQueueDepth: LIMITS.geocoderQueue,
      cooldown: { baseMs: 5000, maxMs: 60_000 },
    }),
  };
  upstreams.set(GEOCODER, upstream);
  return upstream;
}

/** Rejects every queued request and forgets the queues. A later request starts new ones. */
export function disposeUpstreams(): void {
  for (const { pacer } of upstreams.values()) pacer.dispose();
  upstreams.clear();
}

/**
 * Reads JSON and parses it with a schema that keeps the fields used.
 * @throws the budget's own abort reason when the call was cancelled or ran out of time
 * @throws `source_unavailable`, or `geocoder_unavailable` for a `geocode` read, with `retryAfter` in seconds when the upstream named it
 * @throws `InternalError` without a reason when the upstream refused the request or the JSON has another shape. A `geocode` read reports these as `geocoder_unavailable` too
 */
export function getJson<T>(
  upstream: Upstream,
  request: UpstreamRequest,
  schema: z.ZodType<T>,
  budget: CallBudget,
  ctx: Context,
): Promise<T> {
  return exchange(upstream, request, budget, ctx, async (response) => {
    const parsed = schema.safeParse(parseJson(await response.text(), upstream.name));
    if (parsed.success) return parsed.data;
    throw internalError(
      `${upstream.name} answered with JSON of an unexpected shape.`,
      {
        host: upstream.name,
        status: response.status,
        fields: parsed.error.issues.map(({ path }) => path.join('.')),
      },
      { cause: parsed.error },
    );
  });
}

/**
 * Reads a body as bytes. `undefined` stands for 204, which a renderer answers when no image touches the box.
 * @throws what `getJson` throws, and `image_not_found` when a `check` or `read` answers 404
 */
export function getBytes(
  upstream: Upstream,
  request: UpstreamRequest,
  budget: CallBudget,
  ctx: Context,
): Promise<Uint8Array | undefined> {
  const asksForRange = Object.keys(request.headers ?? {}).some(
    (name) => name.toLowerCase() === 'range',
  );
  return exchange(upstream, request, budget, ctx, async (response) => {
    if (asksForRange && response.status !== 206) {
      await response.body?.cancel();
      throw serviceUnavailable(`${upstream.name} ignored the requested byte range.`);
    }
    if (response.status === 204) return;
    const body = new Uint8Array(await response.arrayBuffer());
    if (!hasForm(body, request.expect)) {
      throw serviceUnavailable(`${upstream.name} answered with a body that is not what was asked.`);
    }
    return body;
  });
}

/** The `data.reason` a failure carries, for callers that switch to another source or reject one pass. `undefined` for any other error. */
export function failureReason(error: unknown): string | undefined {
  const reason = error instanceof McpError ? error.data?.reason : undefined;
  return typeof reason === 'string' ? reason : undefined;
}

/** Reads the header of a NumPy file. `undefined` when it is not a whole three-dimensional array, in C order, of a type the renderers use. */
export function readNumpyHeader(body: Uint8Array): NumpyHeader | undefined {
  const magic = [0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0];
  if (magic.some((byte, index) => body[index] !== byte)) return;
  const dataOffset = 10 + (body[8] ?? 0) + (body[9] ?? 0) * 256;
  const text = new TextDecoder('latin1').decode(body.subarray(10, dataOffset));
  const found =
    /^\{'descr': '(\|u1|<u2|<f4)', 'fortran_order': False, 'shape': \((\d+), (\d+), (\d+)\), \}\s*$/.exec(
      text,
    );
  if (!found) return;
  const type = found[1] as NumpyHeader['type'];
  const [layers, height, width] = found.slice(2).map(Number) as [number, number, number];
  const valueBytes = layers * height * width * BYTES_PER_VALUE[type];
  return body.length === dataOffset + valueBytes
    ? { type, layers, height, width, dataOffset }
    : undefined;
}

/** Sends a request through the host's queue until one attempt, from the fetch to the end of `read`, succeeds or the time is used up. */
async function exchange<T>(
  upstream: Upstream,
  request: UpstreamRequest,
  budget: CallBudget,
  ctx: Context,
  read: (response: Response) => Promise<T>,
): Promise<T> {
  const { body, headers, kind, url } = request;
  const { attemptMs, ladderMs } = READ_TIMEOUTS[kind];
  const { maxWaitMs, pacer } = upstream;
  const sendsJson = body !== undefined;
  const init = {
    method: sendsJson ? 'POST' : 'GET',
    headers: {
      'User-Agent': `satellite-imagery-mcp-server/${config.mcpServerVersion} (+https://github.com/cyanheads/satellite-imagery-mcp-server)`,
      ...(sendsJson && { 'Content-Type': 'application/json' }),
      ...headers,
    },
    ...(sendsJson && { body: JSON.stringify(body) }),
    expectedStatuses: [404],
  };

  stopWhenOver(budget);
  try {
    return await withRetry(
      ({ signal }) =>
        pacer.run(
          async () => read(await fetchWithTimeout(url, attemptMs, ctx, { ...init, signal })),
          { signal, ...(maxWaitMs !== undefined && { maxWaitMs }) },
        ),
      {
        operation: `${kind} at ${upstream.name}`,
        context: ctx,
        maxRetries: 2,
        baseDelayMs: 500,
        deadlineMs: Math.min(ladderMs, budget.remainingMs() + CLOCK_MARGIN_MS),
        signal: budget.signal,
        // The default predicate also retries errors that are not an McpError. Here those are mistakes in this code.
        isTransient: (error) => error instanceof McpError && defaultIsTransient(error),
      },
    );
  } catch (error) {
    stopWhenOver(budget);
    throw toFailure(error, upstream, kind);
  }
}

/** Throws the budget's abort reason when the caller cancelled or the time is up. Reading the time left fires a clock that is due. */
function stopWhenOver(budget: CallBudget): void {
  budget.remainingMs();
  budget.signal.throwIfAborted();
}

/** Turns the last error of a request into what callers branch on. Errors that did not come from the upstream pass unchanged. */
function toFailure(error: unknown, upstream: Upstream, kind: ReadKind): unknown {
  if (!(error instanceof McpError) || error.code === JsonRpcErrorCode.RequestCancelled) {
    return error;
  }
  const { name: host } = upstream;
  // When the time limit ended the retries, the last answer of the upstream is the cause.
  const last = error.cause instanceof McpError && isOutOfTime(error) ? error.cause : error;
  const status = typeof last.data?.status === 'number' ? last.data.status : undefined;
  const retryAfter = retryAfterSeconds(last.data?.retryAfter);
  const facts = {
    host,
    ...(status !== undefined && { status }),
    ...(retryAfter !== undefined && { retryAfter }),
  };
  const options = { cause: error };

  if (kind === 'geocode') {
    return serviceUnavailable(
      `The place lookup failed: ${describe(last, host, status)}.`,
      { reason: 'geocoder_unavailable', ...facts },
      options,
    );
  }
  if (isSourceDown(error)) {
    return serviceUnavailable(
      `The image source failed: ${describe(last, host, status)}.`,
      { reason: 'source_unavailable', ...facts },
      options,
    );
  }
  if (status === 404 && (kind === 'check' || kind === 'read')) {
    return notFound(
      `${host} does not have the image asked for.`,
      { reason: 'image_not_found', ...facts },
      options,
    );
  }
  if (error.code === JsonRpcErrorCode.InternalError) return error;
  return internalError(
    `${host} refused a request built by this server${status === undefined ? '' : ` (HTTP ${status})`}.`,
    facts,
    options,
  );
}

/** True for a server error, a rate limit, a timeout, a network failure, or a body in the wrong form. */
function isSourceDown({ code }: McpError): boolean {
  return (
    code === JsonRpcErrorCode.ServiceUnavailable ||
    code === JsonRpcErrorCode.Timeout ||
    code === JsonRpcErrorCode.RateLimited
  );
}

function isOutOfTime(error: McpError): boolean {
  return failureReason(error) === 'retry_deadline_exceeded';
}

function describe(error: McpError, host: string, status: number | undefined): string {
  if (failureReason(error) === 'pacer_shed') return 'too many lookups are waiting';
  if (status !== undefined && status >= 400) return `${host} answered HTTP ${status}`;
  if (error.code === JsonRpcErrorCode.Timeout) return `${host} did not answer in time`;
  return `${host} gave no usable answer`;
}

/** Seconds to wait, from either form of a `Retry-After` header or from a queue's own figure. */
function retryAfterSeconds(value: unknown): number | undefined {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string') return;
  if (/^\s*\d+\s*$/.test(value)) return Number(value);
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

/** A web page or a cut-off body in place of JSON is a failed attempt: the same request can succeed the next time. */
function parseJson(text: string, host: string): unknown {
  if (/^\s*<(?:!doctype|html)/i.test(text)) {
    throw serviceUnavailable(`${host} answered with a web page instead of JSON.`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw serviceUnavailable(`${host} answered with broken JSON.`, {}, { cause: error });
  }
}

function hasForm(body: Uint8Array, expect: ExpectedBody | undefined): boolean {
  switch (expect?.format) {
    case undefined:
      return true;
    case 'jpeg':
      return body[0] === 0xff && body[1] === 0xd8 && body.at(-2) === 0xff && body.at(-1) === 0xd9;
    case 'npy': {
      const header = readNumpyHeader(body);
      return (
        header !== undefined &&
        (expect.layers === undefined || header.layers === expect.layers) &&
        header.height === expect.height &&
        header.width === expect.width
      );
    }
  }
}
