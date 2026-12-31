/**
 * @fileoverview Tests of what a call of `imagery_find_scenes` asks to list: sources, days, and order.
 * @module tests/mcp-server/tools/find-scenes/list-request.test
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ListInputs, readListRequest } from '@/mcp-server/tools/find-scenes/list-request.js';
import { inOrder } from '@/mcp-server/tools/shared/paging.js';
import type { Pass } from '@/services/types.js';
import { failureOf } from '../../../helpers/failure.js';

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
});

afterEach(() => {
  vi.useRealTimers();
});

const request = (inputs: Partial<ListInputs> = {}) =>
  readListRequest({ sort: 'newest', ...inputs });
/** Days searched, by source and for the whole answer. */
const windows = (inputs: Partial<ListInputs>, lastDay?: string) => {
  const { bySource, period } = request(inputs).windowsUntil(lastDay);
  return { ...Object.fromEntries(bySource), period };
};

describe('the sources', () => {
  it('are all but Sentinel-1 when none is named', () => {
    expect(request().sources).toEqual([
      'sentinel-2',
      'landsat',
      'naip',
      'vantor',
      'maxar',
      'planet',
      'noaa',
      'openaerialmap',
    ]);
  });

  it('come once each and in one order, so that a cursor holds for another order of the same', () => {
    const one = request({ sources: ['planet', 'sentinel-1', 'planet'] });
    expect(one.sources).toEqual(['sentinel-1', 'planet']);
    expect(request({ sources: ['sentinel-1', 'planet'] }).identity).toEqual(one.identity);
  });
});

describe('the days', () => {
  it('are the last 60 for sources that pass every few days, and all for the others', () => {
    // 60 days before 23 December: 23 of December, 30 of November, and 7 of October.
    expect(windows({ sources: ['landsat', 'maxar'] })).toEqual({
      landsat: { from: '2026-10-24', to: '2026-12-23', partly: true },
      maxar: { to: '2026-12-23', partly: true },
      period: { from: '2026-10-24', to: '2026-12-23' },
    });
  });

  it('are the 60 before end', () => {
    expect(windows({ sources: ['landsat', 'maxar'], end: '2024-10' })).toEqual({
      landsat: { from: '2024-09-01', to: '2024-10-31', partly: true },
      maxar: { to: '2024-10-31', partly: true },
      period: { from: '2024-09-01', to: '2024-10-31' },
    });
  });

  it('are the same for every source from start on', () => {
    const all = { from: '2024-01-01', to: '2024-12-31' };
    expect(windows({ sources: ['landsat', 'maxar'], start: '2024', end: '2024' })).toEqual({
      landsat: { ...all, partly: true },
      maxar: { ...all, partly: true },
      period: all,
    });
  });

  it('have no first one when only sources with few images are listed', () => {
    expect(windows({ sources: ['naip'] }).period).toEqual({ to: '2026-12-23' });
  });

  it('are the 60 on either side of a day given alone, up to today', () => {
    expect(windows({ sources: ['landsat', 'maxar'], near_date: '2024-10-29' })).toEqual({
      landsat: { from: '2024-08-30', to: '2024-12-28', partly: true },
      maxar: { to: '2026-12-23', partly: true },
      period: { from: '2024-08-30', to: '2024-12-28' },
    });
    expect(windows({ sources: ['landsat'], near_date: '2026-12-20' }).period).toEqual({
      from: '2026-10-21',
      to: '2026-12-23',
    });
  });

  it('go by start and end when these stand beside a day', () => {
    expect(
      windows({ sources: ['landsat'], near_date: '2024-10-29', start: '2024-10-01' }).period,
    ).toEqual({ from: '2024-10-01', to: '2026-12-23' });
  });

  it('stay those of the first page on the pages after midnight', () => {
    vi.setSystemTime(new Date('2026-12-24T00:10:00Z'));
    expect(windows({ sources: ['landsat', 'maxar'] }, '2026-12-23')).toEqual({
      landsat: { from: '2026-10-24', to: '2026-12-23', partly: true },
      maxar: { to: '2026-12-23', partly: true },
      period: { from: '2026-10-24', to: '2026-12-23' },
    });
  });
});

describe('near_date', () => {
  it('takes a day and today', () => {
    expect(request({ near_date: '2024/10/29' }).nearest).toMatchObject({ from: '2024-10-29' });
    expect(request({ near_date: 'today' }).nearest).toMatchObject({ from: '2026-12-23' });
  });

  it.each([
    ['2024-10', 'month'],
    ['2024', 'year'],
  ])('refuses %s, because it is a %s', async (text, kind) => {
    const failure = await failureOf(() => request({ near_date: text }));
    expect(failure.message).toContain(`near_date is "${text}", a ${kind}.`);
    expect(failure.message).toContain('pass start and end');
    expect(failure.data).toEqual({ reason: 'invalid_date', field: 'near_date' });
  });
});

describe('what tells one list from another', () => {
  const identityOf = (inputs: Partial<ListInputs>) => JSON.stringify(request(inputs).identity);

  it('is every input that decides what is listed, and in which order', () => {
    const lists = [
      {},
      { sources: ['landsat'] },
      { start: '2024' },
      { end: '2024' },
      { near_date: '2024-10-29' },
      { near_date: '2024-10-30' },
      { sort: 'clearest' },
    ] as const;
    expect(new Set(lists.map((inputs) => identityOf(inputs as Partial<ListInputs>))).size).toBe(7);
  });

  it('is not the day of the call', () => {
    const today = identityOf({ sources: ['landsat'] });
    vi.setSystemTime(new Date('2026-12-24T00:10:00Z'));
    expect(identityOf({ sources: ['landsat'] })).toBe(today);
  });

  it('is not sort when near_date stands in its place', () => {
    expect(identityOf({ near_date: '2024-10-29', sort: 'clearest' })).toBe(
      identityOf({ near_date: '2024-10-29' }),
    );
  });
});

describe('the order', () => {
  const pass = (day: string, cloud?: number): Pass =>
    ({
      sceneId: `landsat/LC08_198_${day.replaceAll('-', '')}`,
      takenAt: `${day}T10:37:22.759964Z`,
      ...(cloud !== undefined && { sceneCloudPercent: cloud }),
    }) as Pass;
  const days = (inputs: Partial<ListInputs>, passes: Pass[]) =>
    inOrder(passes, request(inputs).keyOf).map(({ takenAt }) => takenAt.slice(0, 10));
  const PASSES = [
    pass('2024-10-14', 40),
    pass('2024-11-07'),
    pass('2024-10-30', 2),
    pass('2024-10-22', 40),
    pass('2024-11-15', 100),
  ];

  it('is the newest first', () => {
    expect(days({}, PASSES)).toEqual([
      '2024-11-15',
      '2024-11-07',
      '2024-10-30',
      '2024-10-22',
      '2024-10-14',
    ]);
  });

  it('is the least cloudy first, then the newest, and those without a figure last', () => {
    expect(days({ sort: 'clearest' }, PASSES)).toEqual([
      '2024-10-30',
      '2024-10-22',
      '2024-10-14',
      '2024-11-15',
      '2024-11-07',
    ]);
  });

  it('is the nearest to a day first on either side, and the later of two as near', () => {
    // 8 days to 30 and 14 October, 0 to the 22nd, 16 and 24 to the others.
    expect(days({ near_date: '2024-10-22', sort: 'clearest' }, PASSES)).toEqual([
      '2024-10-22',
      '2024-10-30',
      '2024-10-14',
      '2024-11-07',
      '2024-11-15',
    ]);
  });

  it('is the newest first for a day given as latest, today, or now, whatever sort says', () => {
    const newest = days({}, PASSES);
    for (const near_date of ['latest', 'today', 'now']) {
      expect(days({ near_date, sort: 'clearest' }, PASSES), near_date).toEqual(newest);
    }
  });

  it('is by ID for passes of one moment', () => {
    const twin = { ...pass('2024-10-30'), sceneId: 'landsat/LC08_197_20241030' };
    const ids = inOrder([pass('2024-10-30'), twin], request().keyOf).map(({ sceneId }) => sceneId);
    expect(ids).toEqual(['landsat/LC08_197_20241030', 'landsat/LC08_198_20241030']);
  });

  it.each([
    { near_date: '2026-06-24' },
    { sort: 'newest' as const },
    { sort: 'clearest' as const },
  ])('gives a pass one place, whichever catalog dates it, with %j', (inputs) => {
    // The same pass in Planetary Computer and in Earth Search.
    const at = (takenAt: string): Pass => ({ ...pass('2026-06-24', 5), takenAt });
    const { keyOf } = request(inputs);
    const last = at('2026-06-24T10:30:41.025Z');
    const again = at('2026-06-24T10:30:41.000Z');
    expect(keyOf(again)).toEqual(keyOf(last));
    // A page that starts after it does not list it again.
    expect(inOrder([again], keyOf, keyOf(last))).toEqual([]);
  });
});
