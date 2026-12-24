/**
 * @fileoverview A cache for upstream answers, bounded by entries, age, and weight, in which equal lookups in flight share one request.
 * @module services/shared/cache
 */

import type { CallBudget } from '@/services/shared/call-budget.js';

/** Bounds of a cache. */
export interface SharedCacheOptions<V> {
  /** How long a value is kept, or a function that decides per value, such as a shorter time for an empty answer. */
  maxAgeMs: number | ((value: V) => number);
  /** Values kept. The least recently used one makes room. */
  maxEntries: number;
  /** What a value weighs, and what all values kept weigh together at most. A value above that total is handed out and not kept. For values of very different sizes. */
  weight?: { readonly of: (value: V) => number; readonly total: number };
}

/** One value held. */
interface Entry<V> {
  readonly expiresAt: number;
  readonly value: V;
  readonly weight: number;
}

/** One lookup in flight and the calls that wait for it. */
interface Flight<V> {
  readonly controller: AbortController;
  /** Budget of the last call to leave, once nobody waits any more. */
  endedBy?: CallBudget;
  readonly outcome: PromiseWithResolvers<V>;
  /** Wrapped budgets, because one call can wait twice with the same budget. */
  readonly waiters: Set<{ readonly budget: CallBudget }>;
}

/** Keeps answers by key and joins equal lookups that run at the same time. Only answers are kept: a failed or abandoned lookup leaves nothing behind. */
export class SharedCache<V extends NonNullable<unknown>> {
  readonly #entries = new Map<string, Entry<V>>();
  readonly #flights = new Map<string, Flight<V>>();
  readonly #options: SharedCacheOptions<V>;
  /** Weight of all entries. */
  #weight = 0;

  constructor(options: SharedCacheOptions<V>) {
    this.#options = options;
  }

  /** The value held for a key, or `undefined` when there is none or it is too old. */
  get(key: string): V | undefined {
    const entry = this.#entries.get(key);
    if (!entry) return;
    this.#drop(key);
    if (entry.expiresAt <= Date.now()) return;
    // Added again, so the map's order is the order of last use.
    this.#add(key, entry);
    return entry.value;
  }

  /**
   * The value held for a key, else the result of `load`, shared by every call that asks for the key meanwhile.
   *
   * A call whose own budget ends stops waiting and rejects with its signal's reason; the lookup goes on for the others and is aborted when the last one leaves. A failure of `load` reaches every call that waits.
   * @param load Must work with the budget it is handed, not with the caller's: the shared one lasts as long as the longest of the waiting calls.
   */
  async getOrLoad(
    key: string,
    budget: CallBudget,
    load: (shared: CallBudget) => Promise<V>,
  ): Promise<V> {
    const held = this.get(key);
    if (held !== undefined) return held;
    budget.signal.throwIfAborted();

    const running = this.#flights.get(key);
    const flight: Flight<V> = running ?? {
      controller: new AbortController(),
      outcome: Promise.withResolvers<V>(),
      waiters: new Set(),
    };
    // Joined before the lookup starts: its first read of the shared budget must already see this call.
    const answer = this.#join(key, flight, budget);
    if (!running) this.#start(key, flight, load);
    return await answer;
  }

  /** Drops every value held. Lookups in flight go on. */
  clear(): void {
    this.#entries.clear();
    this.#weight = 0;
  }

  /** Waits for a flight until it settles or the call's own budget ends. */
  #join(key: string, flight: Flight<V>, budget: CallBudget): Promise<V> {
    const { signal } = budget;
    const waiter = { budget };
    flight.waiters.add(waiter);
    return new Promise<V>((resolve, reject) => {
      const leave = () => {
        flight.waiters.delete(waiter);
        if (flight.waiters.size === 0) {
          flight.endedBy = budget;
          this.#close(key, flight);
          flight.controller.abort(signal.reason);
        }
        reject(signal.reason);
      };
      signal.addEventListener('abort', leave, { once: true });
      flight.outcome.promise
        .finally(() => signal.removeEventListener('abort', leave))
        .then(resolve, reject);
    });
  }

  #start(key: string, flight: Flight<V>, load: (shared: CallBudget) => Promise<V>): void {
    const remainingMs = () =>
      Math.max(0, ...Array.from(flight.waiters, ({ budget }) => budget.remainingMs()));
    const shared: CallBudget = {
      signal: flight.controller.signal,
      remainingMs,
      get expired() {
        remainingMs();
        return flight.endedBy?.expired ?? false;
      },
    };
    this.#flights.set(key, flight);
    Promise.try(load, shared).then(
      (value) => {
        if (!flight.endedBy) this.#store(key, value);
        this.#close(key, flight);
        flight.outcome.resolve(value);
      },
      (error: unknown) => {
        this.#close(key, flight);
        flight.outcome.reject(error);
      },
    );
  }

  /** Lets the next lookup of the key start afresh, unless one already has. */
  #close(key: string, flight: Flight<V>): void {
    if (this.#flights.get(key) === flight) this.#flights.delete(key);
  }

  #store(key: string, value: V): void {
    const { maxAgeMs, maxEntries, weight = { of: () => 0, total: 0 } } = this.#options;
    const now = Date.now();
    this.#drop(key);
    for (const [other, { expiresAt }] of this.#entries) {
      if (expiresAt <= now) this.#drop(other);
    }
    const added = weight.of(value);
    if (added > weight.total) return;
    const ageMs = typeof maxAgeMs === 'function' ? maxAgeMs(value) : maxAgeMs;
    this.#add(key, { value, weight: added, expiresAt: now + ageMs });
    for (const leastRecent of this.#entries.keys()) {
      if (this.#entries.size <= maxEntries && this.#weight <= weight.total) break;
      this.#drop(leastRecent);
    }
  }

  #add(key: string, entry: Entry<V>): void {
    this.#entries.set(key, entry);
    this.#weight += entry.weight;
  }

  #drop(key: string): void {
    this.#weight -= this.#entries.get(key)?.weight ?? 0;
    this.#entries.delete(key);
  }
}
