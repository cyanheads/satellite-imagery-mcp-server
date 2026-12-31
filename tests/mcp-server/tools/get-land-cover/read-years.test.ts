/**
 * @fileoverview Tests of reading the maps of several years, from the search to the codes of every cell. Only `fetch` is faked.
 * @module tests/mcp-server/tools/get-land-cover/read-years.test
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readYears } from '@/mcp-server/tools/get-land-cover/read-years.js';
import { disposeServices, initServices } from '@/services/init-services.js';
import { startCallBudget } from '@/services/shared/call-budget.js';
import { areaOf } from '../../../helpers/areas.js';
import { runToEnd } from '../../../helpers/clock.js';
import { delayed, FakeNetwork, type Reply, silent, status } from '../../../helpers/fake-network.js';
import { useFreshClock } from '../../../helpers/fresh-clock.js';
import { CODE, MAP_FILES, mapFile, SHORE, serveMaps } from '../../../helpers/land-cover-maps.js';

const ctx = createMockContext();
const network = new FakeNetwork();
const AREA = areaOf(SHORE, { widthKm: 4, heightKm: 0.25 });
/** Cells of the area. */
const CELLS = 400 * 25;

beforeEach(() => {
  useFreshClock('2026-12-23T12:00:00Z');
  network.install();
  initServices();
});

afterEach(() => {
  disposeServices();
  vi.useRealTimers();
  network.restore();
});

/** A map that holds one code everywhere, after some milliseconds. */
function plain(code: number, afterMs = 0): Reply {
  const file = mapFile(SHORE, 30, () => code);
  return (request) =>
    request.headers.get('Range')?.startsWith('bytes=0-')
      ? delayed(afterMs, file)(request)
      : file(request);
}

function read(years: readonly number[], totalMs?: number, signal = new AbortController().signal) {
  return runToEnd(async () => {
    using budget = startCallBudget(signal, totalMs);
    return await readYears(years, AREA, budget, ctx);
  });
}

describe('readYears', () => {
  it('gives the maps in the order asked for, whichever arrives first', async () => {
    serveMaps(network, {
      2017: plain(CODE.water, 900),
      2020: plain(CODE.trees, 100),
      2023: plain(CODE.crops, 500),
    });
    const { value } = await read([2017, 2020, 2023]);
    expect(value?.failures).toEqual([]);
    expect(value?.maps.map(({ codes, year }) => [year, codes.length, codes[0]])).toEqual([
      [2017, CELLS, 1],
      [2020, CELLS, 2],
      [2023, CELLS, 5],
    ]);
    expect(value?.maps[0]?.grid).toMatchObject({ width: 400, height: 25, pixelM: 10 });
    expect(value?.maps[1]?.grid).toEqual(value?.maps[0]?.grid);
  });

  it('reads four years side by side, and the next one when one is done', async () => {
    const years = [2017, 2018, 2019, 2020, 2021, 2022, 2023];
    serveMaps(
      network,
      Object.fromEntries(
        years.map((year) => [year, plain(CODE.water, year === 2018 ? 400 : 1000)]),
      ),
    );
    const startedAt = Date.now();
    const { elapsedMs, value } = await read(years);
    expect(
      network
        .sentTo(MAP_FILES)
        .filter(({ headers }) => headers.get('Range')?.startsWith('bytes=0-'))
        .map(({ atMs }) => atMs - startedAt),
    ).toEqual([0, 0, 0, 0, 400, 1000, 1000]);
    expect(elapsedMs).toBe(2000);
    expect(value?.maps).toHaveLength(7);
  });

  it('waits for one of the three raster slots, and gives it back', async () => {
    serveMaps(network, { 2020: plain(CODE.water, 1000) });
    // Three calls read side by side, and the fourth begins when the first of them ends. The four
    // requests alone could all run at once.
    const calls = await runToEnd(() =>
      Promise.all(
        Array.from({ length: 4 }, async () => {
          const startedAt = Date.now();
          using budget = startCallBudget(new AbortController().signal);
          await readYears([2020], AREA, budget, ctx);
          return Date.now() - startedAt;
        }),
      ),
    );
    expect(calls.value).toEqual([1000, 1000, 1000, 2000]);
  });

  it('leaves out a year that fails, and keeps why', async () => {
    serveMaps(network, { 2017: status(503), 2020: plain(CODE.water), 2023: status(404) });
    const { value } = await read([2017, 2020, 2023]);
    expect(value?.maps.map(({ year }) => year)).toEqual([2020]);
    expect(value?.failures.map(({ data }) => data?.reason).sort()).toEqual([
      'image_not_found',
      'source_unavailable',
    ]);
  });

  it('keeps what was read when the time is up, and counts the rest as no failure', async () => {
    serveMaps(network, { 2017: plain(CODE.water, 1000), 2020: silent(), 2023: silent() });
    const { elapsedMs, value } = await read([2017, 2020, 2023], 5000);
    expect(value?.maps.map(({ year }) => year)).toEqual([2017]);
    expect(value?.failures).toEqual([]);
    expect(elapsedMs).toBe(5000);
  });

  it('ends with the reason of a caller who leaves, whatever was read', async () => {
    serveMaps(network, { 2017: plain(CODE.water), 2023: silent() });
    const caller = new AbortController();
    const reason = new Error('The client closed the call.');
    setTimeout(() => caller.abort(reason), 700);
    const { elapsedMs, error } = await read([2017, 2023], undefined, caller.signal);
    expect(error).toBe(reason);
    expect(elapsedMs).toBe(700);
  });
});
