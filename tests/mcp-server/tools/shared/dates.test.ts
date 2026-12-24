/**
 * @fileoverview Tests of the dates a caller can write, on an evening of 2026-12-23 (UTC).
 * @module tests/mcp-server/tools/shared/dates.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  daysBetween,
  daysFrom,
  parseDate,
  parseDateOrRange,
  parseWindow,
  utcDay,
} from '@/mcp-server/tools/shared/dates.js';
import { addDays, today as todayUtc } from '@/services/shared/time.js';
import { failureOf } from '../../../helpers/failure.js';

const TODAY = '2026-12-23';

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T18:00:00Z') });
});

afterEach(() => {
  vi.useRealTimers();
});

const day = (text: string) => ({ kind: 'day', from: text, to: text });

describe('parseDate', () => {
  it.each([
    ['2024-10-29', '2024-10-29'],
    ['2024/10/29', '2024-10-29'],
    ['2024-02-29', '2024-02-29'],
    ['1982-08-01', '1982-08-01'],
    [TODAY, TODAY],
    // Dashes as a word processor or a web page writes them.
    ['2024\u201310\u201329', '2024-10-29'],
    ['2024\u201110\u201129', '2024-10-29'],
    ['2024\u221210\u221229', '2024-10-29'],
    ['\u00a02024-10-29\n', '2024-10-29'],
  ])('reads %j as the day %s', (text, expected) => {
    expect(parseDate('date', text)).toEqual(day(expected));
  });

  it.each([
    ['2024-10-29T10:51:31.024Z', '2024-10-29'],
    ['2024-10-29T10:51:31,024Z', '2024-10-29'],
    ['2024-10-29t10:51z', '2024-10-29'],
    ['2024-10-29 23:59:59', '2024-10-29'],
    // Half past eleven at night in Chicago, and one in the morning in Delhi.
    ['2024-10-29T23:30:00-05:00', '2024-10-30'],
    ['2024-10-29T01:00+0530', '2024-10-28'],
    ['2024-10-29T01:00+05', '2024-10-28'],
    ['2024-10-29T01:00\u221205:00', '2024-10-29'],
    // The farthest offsets there are.
    ['2024-10-29T13:59:59+14:00', '2024-10-28'],
    ['2024-10-29T14:00:00+14:00', '2024-10-29'],
    ['2024-10-29T12:00:00-12:00', '2024-10-30'],
  ])('reads the time %j as the UTC day %s', (text, expected) => {
    expect(parseDate('date', text)).toEqual(day(expected));
  });

  it.each([
    ['3 July 2024', '2024-07-03'],
    ['3rd July 2024', '2024-07-03'],
    ['03 Jul 2024', '2024-07-03'],
    ['July 3, 2024', '2024-07-03'],
    ['jul 3 2024', '2024-07-03'],
    ['Sept. 21st, 2024', '2024-09-21'],
    ['3\u00a0July\u00a02024', '2024-07-03'],
    ['2024-7-3', '2024-07-03'],
    ['2024/7/3', '2024-07-03'],
    ['2024\u20137\u20133', '2024-07-03'],
    ['20240703', '2024-07-03'],
  ])('reads %j, which has one meaning, as the day %s', (text, expected) => {
    expect(parseDate('date', text)).toEqual(day(expected));
  });

  it('says when a date written out is not on the calendar', async () => {
    for (const text of ['31 June 2024', 'February 30, 2024', '20241301', '2024-13']) {
      const { message } = await failureOf(() => parseDate('date', text));
      expect(message).toBe(`date is "${text}", which is not on the calendar or the clock.`);
    }
  });

  it.each([
    ['July 2024', 'month', '2024-07-01', '2024-07-31'],
    ['Feb 2024', 'month', '2024-02-01', '2024-02-29'],
    ['sept. 2024', 'month', '2024-09-01', '2024-09-30'],
    ['2024-7', 'month', '2024-07-01', '2024-07-31'],
    ['2024-10', 'month', '2024-10-01', '2024-10-31'],
    ['2024/02', 'month', '2024-02-01', '2024-02-29'],
    ['2023-02', 'month', '2023-02-01', '2023-02-28'],
    ['2024-12', 'month', '2024-12-01', '2024-12-31'],
    ['2024', 'year', '2024-01-01', '2024-12-31'],
    // A period that still runs ends today, and one that began before the first image is whole.
    ['2026-12', 'month', '2026-12-01', TODAY],
    ['2026', 'year', '2026-01-01', TODAY],
    ['1982', 'year', '1982-01-01', '1982-12-31'],
    ['1982-08', 'month', '1982-08-01', '1982-08-31'],
  ])('reads %s as the whole %s', (text, kind, from, to) => {
    expect(parseDate('date', text)).toEqual({ kind, from, to });
  });

  it.each(['latest', 'NOW', ' Today '])('reads %j as today', (text) => {
    expect(parseDate('date', text)).toEqual({ kind: 'latest', from: TODAY, to: TODAY });
  });

  it.each([
    '2024-02-30',
    '2023-02-29',
    '2024-13',
    '2024-00-10',
    '2024-10-00',
    '2024-10-29T24:00',
    '2024-10-29T10:60Z',
    '2024-10-29T10:51:60Z',
    '2024-10-29T10:51:99Z',
    '2024-10-29T10:51+14:01',
    '2024-10-29T10:51-14:01',
    '2024-10-29T10:51+23:00',
    '2024-10-29T10:51+99:99',
  ])('refuses %s, which is not on the calendar or the clock', async (text) => {
    const error = await failureOf(() => parseDate('date', text));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message: `date is "${text}", which is not on the calendar or the clock.`,
      data: { reason: 'invalid_date', field: 'date' },
    });
  });

  it.each([
    'last week',
    '10/29/2024',
    '29.10.2024',
    '2024-1-5-6',
    '202410',
    '2024 Oct',
    '2024-10/01',
    'Smarch 2024',
    'Oc 2024',
    '',
  ])('refuses %j, and names the forms it takes', async (text) => {
    const error = await failureOf(() => parseDate('event_date', text));
    expect(error).toMatchObject({
      message: `event_date is "${text}", which is not a day (YYYY-MM-DD), a month (YYYY-MM), or a year (YYYY).`,
      data: { reason: 'invalid_date', field: 'event_date' },
    });
  });

  it('says that a range is one too many where one date is asked for', async () => {
    const error = await failureOf(() => parseDate('date', '2024-10-01/2024-10-20'));
    expect(error.message).toBe(
      'date is "2024-10-01/2024-10-20", a range. It takes a day (YYYY-MM-DD), a month (YYYY-MM), or a year (YYYY).',
    );
  });

  it.each([
    ['2026-12-24', 'date is 2026-12-24, which is after today, 2026-12-23 (UTC).'],
    ['2027-01', 'date is 2027-01, which is after today, 2026-12-23 (UTC).'],
    ['2027', 'date is 2027, which is after today, 2026-12-23 (UTC).'],
    ['1982-07-31', 'date is 1982-07-31, which is before the oldest image, 1982-08-01.'],
    ['1982-07', 'date is 1982-07, which is before the oldest image, 1982-08-01.'],
    ['1981', 'date is 1981, which is before the oldest image, 1982-08-01.'],
  ])('refuses %s, outside the days with images', async (text, message) => {
    await expect(failureOf(() => parseDate('date', text))).resolves.toMatchObject({
      message,
      data: { reason: 'invalid_date' },
    });
  });
});

describe('parseDateOrRange', () => {
  it.each([
    ['2024-10-01/2024-10-20', '2024-10-01', '2024-10-20'],
    ['2024-10-01..2024-10-20', '2024-10-01', '2024-10-20'],
    ['2024-10-01 to 2024-10-20', '2024-10-01', '2024-10-20'],
    ['2024-10-01 TO 2024-10-20', '2024-10-01', '2024-10-20'],
    ['2024-10-01 / 2024-10-20', '2024-10-01', '2024-10-20'],
    ['2024-10-01/2024-10-01', '2024-10-01', '2024-10-01'],
    ['2024-10-01 – 2024-10-20', '2024-10-01', '2024-10-20'],
    ['2024-10-01 - 2024-10-20', '2024-10-01', '2024-10-20'],
    ['2024-10–2024-11', '2024-10-01', '2024-11-30'],
    ['2023-2024', '2023-01-01', '2024-12-31'],
    ['3 July 2024 to 5 July 2024', '2024-07-03', '2024-07-05'],
    ['July 2024 \u2013 August 2024', '2024-07-01', '2024-08-31'],
    // The first day of the first and the last day of the second.
    ['2023/2024', '2023-01-01', '2024-12-31'],
    ['2023-11 to 2024-02', '2023-11-01', '2024-02-29'],
    ['2024-10-20/2024-10', '2024-10-20', '2024-10-31'],
    ['2025..2026', '2025-01-01', TODAY],
    // A slash between the parts of a date and between two dates.
    ['2024/10/01/2024/10/20', '2024-10-01', '2024-10-20'],
    ['2024/10/2024/11', '2024-10-01', '2024-11-30'],
    ['2024-10-01T00:00:00Z/2024-10-20T23:59:59Z', '2024-10-01', '2024-10-20'],
  ])('reads %j as a range', (text, from, to) => {
    expect(parseDateOrRange('before', text)).toEqual({ kind: 'range', from, to });
  });

  it('reads a single date like parseDate', () => {
    expect(parseDateOrRange('before', '2024/10/29')).toEqual(day('2024-10-29'));
    expect(parseDateOrRange('before', '2024-10').kind).toBe('month');
    expect(parseDateOrRange('before', 'latest').kind).toBe('latest');
  });

  it.each([
    ['2024-11/2024-10', 'before is "2024-11/2024-10", a range that starts after its end.'],
    ['2024-10-01/2027', 'before is 2027, which is after today, 2026-12-23 (UTC).'],
    ['2024-02-30/2024-03-01', 'before is "2024-02-30", which is not on the calendar or the clock.'],
    [
      '2024-10-01/..',
      'before is "2024-10-01/..", which is not a day (YYYY-MM-DD), a month (YYYY-MM), a year (YYYY), two of them joined by a slash, or latest.',
    ],
    [
      '2024-10-01/latest',
      'before is "2024-10-01/latest", which is not a day (YYYY-MM-DD), a month (YYYY-MM), a year (YYYY), two of them joined by a slash, or latest.',
    ],
  ])('refuses %s', async (text, message) => {
    await expect(failureOf(() => parseDateOrRange('before', text))).resolves.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message,
      data: { reason: 'invalid_date', field: 'before' },
    });
  });
});

describe('a text longer than a date', () => {
  const RANGE = '2024-10-01 to 2024-10-20';
  const long = RANGE.padStart(101);

  it('may hold 100 characters', () => {
    expect(parseDateOrRange('before', RANGE.padStart(100))).toEqual({
      kind: 'range',
      from: '2024-10-01',
      to: '2024-10-20',
    });
  });

  it.each([
    ['parseDate', () => parseDate('field', long)],
    ['parseDateOrRange', () => parseDateOrRange('field', long)],
    ['the start of parseWindow', () => parseWindow(['field', long], ['end', undefined])],
    ['the end of parseWindow', () => parseWindow(['start', undefined], ['field', long])],
  ])('is refused by %s without being repeated', async (_, read) => {
    await expect(failureOf(read)).resolves.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message: 'field has 101 characters, and a date has 100 at most.',
      data: { reason: 'invalid_date', field: 'field' },
    });
  });
});

describe('parseWindow', () => {
  const windowOf = (start?: string, end?: string) => parseWindow(['start', start], ['end', end]);

  it('runs from the first day of one to the last day of the other', () => {
    expect(windowOf('2024', '2024-10')).toEqual({ from: '2024-01-01', to: '2024-10-31' });
    expect(windowOf('2024-10', '2024-10')).toEqual({ from: '2024-10-01', to: '2024-10-31' });
  });

  it('ends today without a last day, and has no start without a first', () => {
    expect(windowOf('2024-10-05')).toEqual({ from: '2024-10-05', to: TODAY });
    expect(windowOf(undefined, '2024')).toEqual({ to: '2024-12-31' });
    expect(windowOf()).toEqual({ to: TODAY });
  });

  it('names the field at fault', async () => {
    await expect(failureOf(() => windowOf('2025', '2024'))).resolves.toMatchObject({
      message: 'start is 2025-01-01, which is after end, 2024-12-31.',
      data: { reason: 'invalid_date', field: 'start' },
    });
    await expect(failureOf(() => windowOf('2025', 'soon'))).resolves.toMatchObject({
      data: { reason: 'invalid_date', field: 'end' },
    });
  });
});

describe('days', () => {
  it('counts them across months, leap days, and years', () => {
    expect(addDays('2024-02-28', 2)).toBe('2024-03-01');
    expect(addDays('2024-01-01', -1)).toBe('2023-12-31');
    expect(daysBetween('2024-02-28', '2024-03-01')).toBe(2);
    expect(daysBetween('2024-03-01', '2024-02-28')).toBe(-2);
  });

  it('counts from the nearest day of a span', () => {
    const october = { from: '2024-10-01', to: '2024-10-31' };
    expect(daysFrom(october, '2024-09-28')).toBe(-3);
    expect(daysFrom(october, '2024-10-10')).toBe(0);
    expect(daysFrom(october, '2024-11-03')).toBe(3);
  });

  it('takes the day in UTC', () => {
    expect(todayUtc()).toBe(TODAY);
    expect(utcDay('2024-10-29T23:30:00-05:00')).toBe('2024-10-30');
    expect(utcDay('2024-10-26T10:51:31.024000Z')).toBe('2024-10-26');
  });
});
