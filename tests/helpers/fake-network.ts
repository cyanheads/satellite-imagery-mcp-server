/**
 * @fileoverview A stand-in for `fetch`, the one boundary these tests fake. It answers by host and path, records what was sent, and can fail in the ways an upstream does.
 *
 * ```ts
 * const network = new FakeNetwork();
 * beforeEach(() => network.install());
 * afterEach(() => network.restore());
 *
 * network.on('nominatim.openstreetmap.org/search', status(503), json([]));
 * ```
 *
 * The first request to that address gets the 503, and every later one the empty list. An abort of the request's signal rejects the fetch, or breaks its body, with the signal's reason, as a real one does. Delays run on `setTimeout`, so fake timers drive them.
 * @module tests/helpers/fake-network
 */

/** A request as the code under test sent it. */
export interface SentRequest {
  /** `Date.now()` when the request started. */
  atMs: number;
  headers: Headers;
  /** The body parsed as JSON. `undefined` without a body. */
  json: unknown;
  method: string;
  signal: AbortSignal | undefined;
  url: URL;
}

/** Answers one request. A rejection stands for a connection that failed. */
export type Reply = (request: SentRequest) => Response | Promise<Response>;

/** Replaces `globalThis.fetch` between `install` and `restore`. */
export class FakeNetwork {
  /** Every request in the order it was sent, answered or not. */
  readonly sent: SentRequest[] = [];
  readonly #replies = new Map<string, { replies: readonly Reply[]; used: number }>();
  readonly #unexpected: string[] = [];
  #realFetch: typeof fetch | undefined;

  /**
   * Sets the replies of an address, in order; the last one stays. Setting an address again starts over with the new replies.
   * @param address Host and path, such as `api.example.org/search`. A path that ends in `*` stands for every path that starts like it.
   */
  on(address: string, first: Reply, ...later: Reply[]): this {
    this.#replies.set(address, { replies: [first, ...later], used: 0 });
    return this;
  }

  /** The requests an address got, by the rules of `on`. */
  sentTo(address: string): SentRequest[] {
    return this.sent.filter(({ url }) => matches(address, url));
  }

  install(): void {
    this.#realFetch ??= globalThis.fetch;
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) =>
      this.#fetch(input, init)) as typeof fetch;
  }

  /** Puts the real `fetch` back and forgets replies and requests. Throws when a request had no reply set, because the code under test may have taken that for a broken connection. */
  restore(): void {
    if (this.#realFetch) globalThis.fetch = this.#realFetch;
    this.#realFetch = undefined;
    this.#replies.clear();
    this.sent.length = 0;
    const unexpected = this.#unexpected.splice(0);
    if (unexpected.length > 0) throw new Error(`No reply was set for:\n${unexpected.join('\n')}`);
  }

  async #fetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
    const request: SentRequest = {
      atMs: Date.now(),
      headers: new Headers(init.headers),
      json: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      method: init.method ?? 'GET',
      signal: init.signal ?? undefined,
      url: new URL(input instanceof Request ? input.url : input),
    };
    const { signal } = request;
    signal?.throwIfAborted();
    this.sent.push(request);
    const reply = this.#nextReply(request.url);
    if (!reply) {
      this.#unexpected.push(`${request.method} ${request.url}`);
      throw new TypeError('fetch failed');
    }
    return await new Promise<Response>((resolve, reject) => {
      const abort = () => reject(signal?.reason);
      signal?.addEventListener('abort', abort, { once: true });
      Promise.try(reply, request)
        .finally(() => signal?.removeEventListener('abort', abort))
        .then(resolve, reject);
    });
  }

  #nextReply(url: URL): Reply | undefined {
    for (const [address, entry] of this.#replies) {
      if (!matches(address, url)) continue;
      const reply = entry.replies[Math.min(entry.used, entry.replies.length - 1)];
      entry.used++;
      return reply;
    }
    return;
  }
}

/** Compares the host as a whole, so a look-alike host never matches. */
function matches(address: string, { host, pathname }: URL): boolean {
  const slash = address.indexOf('/');
  const path = address.slice(slash);
  if (address.slice(0, slash) !== host) return false;
  return path.endsWith('*') ? pathname.startsWith(path.slice(0, -1)) : pathname === path;
}

// --- Replies ---

/** 200 with a JSON body. */
export function json(value: unknown): Reply {
  return () => Response.json(value);
}

/** 200, or the status given, with a body of text or bytes. */
export function body(content: string | Uint8Array, code = 200): Reply {
  return () => new Response(content, { status: code });
}

/** A status without a body, such as 204, 404, 503, or 429 with `{ 'Retry-After': '5' }`. */
export function status(code: number, headers: Record<string, string> = {}): Reply {
  return () => new Response(null, { status: code, headers });
}

/** A connection that fails before any answer. */
export function broken(): Reply {
  return () => {
    throw new TypeError('fetch failed', {
      cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
    });
  };
}

/** No answer at all, until the request is aborted. */
export function silent(): Reply {
  return () => new Promise<Response>(() => {});
}

/** 200 and the first bytes of a body, and then the connection breaks. */
export function cutAfter(bytes: number, content: string | Uint8Array): Reply {
  return () =>
    partOf(content, bytes, (stream) =>
      stream.error(new TypeError('terminated: other side closed')),
    );
}

/** 200 and the first bytes of a body, and then nothing more, until the request is aborted. */
export function stallAfter(bytes: number, content: string | Uint8Array): Reply {
  return ({ signal }) =>
    partOf(content, bytes, (stream) =>
      signal?.addEventListener('abort', () => stream.error(signal.reason), { once: true }),
    );
}

/** 200, or the status given, with a body of `bytes` bytes that starts with `start` and goes on with spaces, in pieces of 64 KB. `taken` tells how many bytes were read of it. */
export function longBody(
  bytes: number,
  {
    code = 200,
    headers = {},
    start = new Uint8Array(),
  }: { code?: number; headers?: Record<string, string>; start?: Uint8Array } = {},
): { reply: Reply; taken: () => number } {
  const spaces = new Uint8Array(65_536).fill(0x20);
  let taken = 0;
  const reply = () => {
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          const piece = sent < start.length ? start : spaces.subarray(0, bytes - sent);
          controller.enqueue(piece.slice());
          sent += piece.length;
          taken += piece.length;
          if (sent >= bytes) controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    return new Response(stream, { status: code, headers });
  };
  return { reply, taken: () => taken };
}

/** Another reply, some time later. */
export function delayed(ms: number, reply: Reply): Reply {
  return async (request) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    return reply(request);
  };
}

/** A reply the test decides later: it calls `answer` when the request may go on. */
export function held(reply: Reply): { answer: () => void; reply: Reply } {
  const { promise, resolve } = Promise.withResolvers<void>();
  return {
    answer: () => resolve(),
    reply: async (request) => {
      await promise;
      return reply(request);
    },
  };
}

function partOf(
  content: string | Uint8Array,
  bytes: number,
  then: (stream: ReadableStreamDefaultController<Uint8Array>) => void,
): Response {
  const whole = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  let isSent = false;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(stream) {
        if (isSent) return then(stream);
        isSent = true;
        stream.enqueue(whole.slice(0, bytes));
      },
    }),
  );
}
