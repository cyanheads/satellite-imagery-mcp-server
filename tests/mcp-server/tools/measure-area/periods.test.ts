/**
 * @fileoverview Tests of the periods of a series: how a season is read, which days a month, a year, or a season holds, and where one call ends and the next begins.
 * @module tests/mcp-server/tools/measure-area/periods.test
 */

import { describe, expect, it } from 'vitest';
import {
  monthPeriods,
  pageOf,
  parseSeason,
  yearPeriods,
} from '@/mcp-server/tools/measure-area/periods.js';
import { earlierOf } from '@/mcp-server/tools/shared/dates.js';

describe('parseSeason', () => {
  it.each([
    ['7', 7, 7],
    ['07', 7, 7],
    ['7-8', 7, 8],
    ['07-08', 7, 8],
    ['12-2', 12, 2],
    ['1-12', 1, 12],
    ['7 - 8', 7, 8],
    ['7/8', 7, 8],
    ['7..8', 7, 8],
    ['7 to 8', 7, 8],
    ['jul', 7, 7],
    ['May', 5, 5],
    ['jul-aug', 7, 8],
    ['JUL-AUG', 7, 8],
    ['July - August', 7, 8],
    ['Sept. - Oct.', 9, 10],
    ['Dec to Feb', 12, 2],
    ['June through August', 6, 8],
    ['november-3', 11, 3],
    ['July thru August', 7, 8],
    ['Nov until Feb', 11, 2],
    ['May till June', 5, 6],
    ['from July to August', 7, 8],
    ['July and August', 7, 8],
    ['July, August', 7, 8],
    ['December & January', 12, 1],
    ['7,8', 7, 8],
    ['June, July and August', 6, 8],
    ['Dec, Jan, and Feb', 12, 2],
  ])('reads %s', (text, first, last) => {
    expect(parseSeason(text)).toEqual({ first, last });
  });

  it.each([
    ['an en dash', '7–8'],
    ['an em dash between names', 'July—August'],
    ['a minus sign', '7−8'],
    ['a hyphen that keeps a line together', 'jul‑aug'],
    ['spaces that keep a line together', '7\u00a0–\u00a08'],
    ['a mark without width', '7\u200b-8'],
    ['spaces around it', '  7-8\n'],
  ])('reads a range pasted with %s', (_, text) => {
    expect(parseSeason(text)).toEqual({ first: 7, last: 8 });
  });

  it.each([
    'summer',
    '0',
    '13',
    '0-3',
    '7-13',
    '7-8-9',
    '7-',
    '-8',
    '-',
    '',
    'ju',
    'julio',
    'july 2024',
    '2024-07',
    '7.5',
    '007',
    'to',
    // The months between are neither named nor left out.
    'June and August',
    '6,8',
    '7-8, 9',
    'July, June',
    'June, July and September',
  ])('reads nothing from "%s"', (text) => {
    expect(parseSeason(text)).toBeUndefined();
  });

  it('reads the full name of every month and its first three letters', () => {
    const names =
      'January February March April May June July August September October November December';
    names.split(' ').forEach((name, index) => {
      const month = { first: index + 1, last: index + 1 };
      expect(parseSeason(name)).toEqual(month);
      expect(parseSeason(name.slice(0, 3))).toEqual(month);
    });
  });
});

describe('monthPeriods', () => {
  it('cuts the first and the last month to the window, and marks the one that still runs', () => {
    expect(monthPeriods({ from: '2025-11-15', to: '2026-02-10' }, '2026-02-10')).toEqual([
      { label: '2025-11', from: '2025-11-15', to: '2025-11-30', isRunning: false },
      { label: '2025-12', from: '2025-12-01', to: '2025-12-31', isRunning: false },
      { label: '2026-01', from: '2026-01-01', to: '2026-01-31', isRunning: false },
      { label: '2026-02', from: '2026-02-01', to: '2026-02-10', isRunning: true },
    ]);
  });

  it('takes a month that ends today, or that the caller ended early, for a finished one', () => {
    const [ended] = monthPeriods({ from: '2026-01-01', to: '2026-01-31' }, '2026-01-31');
    expect(ended).toMatchObject({ to: '2026-01-31', isRunning: false });
    const [cut] = monthPeriods({ from: '2026-02-01', to: '2026-02-09' }, '2026-02-10');
    expect(cut).toMatchObject({ to: '2026-02-09', isRunning: false });
  });

  it('knows a leap year', () => {
    const lastDays = (year: number) =>
      monthPeriods({ from: `${year}-02-01`, to: `${year}-03-31` }, '2026-12-23').map(
        ({ to }) => to,
      );
    expect(lastDays(2024)).toEqual(['2024-02-29', '2024-03-31']);
    expect(lastDays(2025)).toEqual(['2025-02-28', '2025-03-31']);
  });
});

describe('yearPeriods', () => {
  const summer = { first: 7, last: 8 };
  const winter = { first: 12, last: 2 };

  it('cuts every year to its season', () => {
    expect(yearPeriods(2024, 2025, summer, '2026-12-23')).toEqual([
      { label: '2024', from: '2024-07-01', to: '2024-08-31', isRunning: false },
      { label: '2025', from: '2025-07-01', to: '2025-08-31', isRunning: false },
    ]);
  });

  it('gives a season over New Year to the year it ends in', () => {
    expect(yearPeriods(2024, 2025, winter, '2026-12-23')).toEqual([
      { label: '2024', from: '2023-12-01', to: '2024-02-29', isRunning: false },
      { label: '2025', from: '2024-12-01', to: '2025-02-28', isRunning: false },
    ]);
  });

  it('ends a season that still runs today, and leaves out one that has not begun', () => {
    expect(yearPeriods(2026, 2027, winter, '2026-12-23')).toEqual([
      { label: '2026', from: '2025-12-01', to: '2026-02-28', isRunning: false },
      { label: '2027', from: '2026-12-01', to: '2026-12-23', isRunning: true },
    ]);
    const labels = (today: string) =>
      yearPeriods(2025, 2026, summer, today).map(({ label }) => label);
    expect(labels('2026-06-30')).toEqual(['2025']);
    // The first day of the season counts.
    expect(labels('2026-07-01')).toEqual(['2025', '2026']);
  });

  it('takes a season of one month as that month', () => {
    expect(yearPeriods(2025, 2025, { first: 12, last: 12 }, '2026-12-23')).toEqual([
      { label: '2025', from: '2025-12-01', to: '2025-12-31', isRunning: false },
    ]);
  });
});

describe('pageOf', () => {
  /** One entry for each letter. */
  const page = (labels: string, most: number) => {
    const { next, page: kept } = pageOf(
      Array.from(labels, (label) => ({ label })),
      most,
    );
    return [kept.map(({ label }) => label).join(''), next];
  };

  it('ends after the number asked for and names the entry that follows', () => {
    expect(page('abcd', 3)).toEqual(['abc', 'd']);
    expect(page('abcd', 1)).toEqual(['a', 'b']);
  });

  it('has nothing to name at the end of the list', () => {
    expect(page('abc', 3)).toEqual(['abc', undefined]);
    expect(page('abc', 9)).toEqual(['abc', undefined]);
    expect(page('', 2)).toEqual(['', undefined]);
  });

  it('keeps entries of one label together, and leaves them for the next call', () => {
    expect(page('abbc', 2)).toEqual(['a', 'b']);
    expect(page('abbbb', 3)).toEqual(['a', 'b']);
  });

  it('takes the first label whole even when it holds more than asked for', () => {
    expect(page('aab', 1)).toEqual(['aa', 'b']);
    expect(page('aaaabc', 2)).toEqual(['aaaa', 'b']);
    expect(page('aaa', 1)).toEqual(['aaa', undefined]);
  });
});

it('earlierOf compares days as text', () => {
  expect(earlierOf('2025-12-31', '2026-01-01')).toBe('2025-12-31');
  expect(earlierOf('2026-01-01', '2025-12-31')).toBe('2025-12-31');
});
