/**
 * @fileoverview Tests of `imagery_measure_area` as a client calls it: its inputs in the forms people write them, series that take several calls, and every refusal. The figures have a file of their own.
 * @module tests/mcp-server/tools/definitions/measure-area.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { measureAreaTool } from '@/mcp-server/tools/definitions/measure-area.tool.js';
import { catalogOf, type Item, PLANETARY, searchIn } from '../../../helpers/catalog.js';
import {
  landsat,
  landsatId,
  type Measured,
  measure,
  network,
  refused,
  sentinel2,
  serve,
  useMeasuring,
} from '../../../helpers/measuring.js';
import { SQUARE, STRIP } from '../../../helpers/painted-scenes.js';
import {
  fillRasterSlots,
  SHARED_REASONS,
  withStrictLimits,
} from '../../../helpers/shared-reasons.js';
import { notInText } from '../../../helpers/shown-in-text.js';
import { failingCall } from '../../../helpers/tool-call.js';
import { listedSchema } from '../../../helpers/tool-input.js';

useMeasuring();

const periodsOf = (items: readonly { period: string }[]) => items.map(({ period }) => period);
/** Every period of an answer, with a row or without. */
const allPeriods = ({ gaps, rows }: Measured) => periodsOf([...rows, ...gaps]).sort();
/** First and last day of every search for the passes of the periods, in the order of their first day. A search reaches 5 minutes past both, for passes that run over midnight. The lookup of the newest pass has no first day. */
const searchedDays = () =>
  network
    .sentTo(PLANETARY)
    .map((request) => searchIn(request).datetime.split('/'))
    .filter(([from]) => from !== '..')
    .map(([from = '', to = '']) => {
      const dayAt = (time: string, minutes: number) =>
        new Date(Date.parse(time) + minutes * 60_000).toISOString().slice(0, 10);
      return [dayAt(from, 5), dayAt(to, -6)];
    })
    .sort();

describe('a plain call', () => {
  it('takes one row a month up to today, from Sentinel-2, six months at most', async () => {
    serve([
      sentinel2('2026-06-20'),
      sentinel2('2026-07-05'),
      sentinel2('2026-08-10', { cloud: 100 }),
      sentinel2('2026-11-30'),
    ]);
    const { result, text } = await measure({ source: undefined, start: '2026-06' });
    expect(result).toMatchObject({
      status: 'ok',
      measure: 'vegetation',
      source: 'sentinel-2',
      next_start: '2026-12',
      complete: true,
    });
    expect(periodsOf(result.rows)).toEqual(['2026-06', '2026-07', '2026-11']);
    expect(result.gaps).toEqual([
      { period: '2026-08', reason: 'too_cloudy', best_clear_percent: 0 },
      { period: '2026-09', reason: 'no_pass' },
      { period: '2026-10', reason: 'no_pass' },
    ]);
    expect(result.first_to_last).toMatchObject({ from: '2026-06-20', to: '2026-11-30' });
    expect(result.area).toMatchObject({ resolved_from: 'bbox', bbox: [...STRIP] });
    expect(notInText({ result, text })).toEqual([]);
    expect(text).toContain('- period: 2026-09; reason: no_pass; best_clear_percent: not available');
  });
});

describe('the inputs', () => {
  it('that a form leaves blank are left out', async () => {
    serve([landsat(8, '2026-12-05')]);
    const blanks = { end: '', every: ' ', season: '', source: '', place: '' };
    const { result } = await measure({ ...blanks, start: '2026-12' });
    expect(result).toMatchObject({ source: 'sentinel-2', gaps: [{ period: '2026-12' }] });
  });

  it.each([
    ['a slash', '2024/02', '2024/03'],
    ['an en dash', '2024–02', '2024–03'],
    ['spaces around', ' 2024-02 ', '2024-03\n'],
    ['days', '2024-02-01', '2024-03-31'],
    ['a time of day', '2024-02-01T00:00:00Z', '2024-03-31T23:59:59+00:00'],
  ])('start and end are read with %s', async (_, start, end) => {
    serve([landsat(8, '2024-02-01'), landsat(9, '2024-03-31')]);
    const { result } = await measure({ start, end });
    expect(result.rows.map(({ date }) => date)).toEqual(['2024-02-01', '2024-03-31']);
  });

  it.each([
    ['7-8', '2024-07-01', '2024-08-31'],
    ['July–August', '2024-07-01', '2024-08-31'],
    ['Jul to Aug', '2024-07-01', '2024-08-31'],
    ['12-2', '2023-12-01', '2024-02-29'],
    ['Sept.', '2024-09-01', '2024-09-30'],
  ])('season "%s" searches from %s to %s', async (season, from, to) => {
    serve([]);
    await measure({ every: 'year', season, start: '2024', end: '2024' });
    expect(searchedDays()).toEqual([[from, to]]);
  });

  it('start and end count by their year alone in a series of years', async () => {
    serve([landsat(8, '2023-07-10'), landsat(8, '2024-07-10')]);
    const args = { every: 'year', season: '7', start: '2023-11-20', end: '2024-03' };
    const { result } = await measure(args);
    expect(result.rows.map(({ date }) => date)).toEqual(['2023-07-10', '2024-07-10']);
  });

  it.each([
    ['auto', '2015-12', 'landsat'],
    ['auto', '2016', 'sentinel-2'],
    ['S2', '2015-12', 'sentinel-2'],
    [' Landsat ', '2024', 'landsat'],
  ])('source %s for a series from %s is %s', async (source, start, chosen) => {
    serve([]);
    const { result } = await measure({ source, start, end: '2024', max_points: 1 });
    expect(result.source).toBe(chosen);
  });

  it('min_clear_percent decides what a row needs, itself included', async () => {
    // On 256 columns of a check, and on 86 of the measurement, exactly a half is clear.
    serve([landsat(8, '2024-02-10', { cloud: 50 })]);
    const args = { start: '2024-02', end: '2024-02' };
    expect((await measure({ ...args, min_clear_percent: 50 })).result.rows).toMatchObject([
      { clear_percent: 50 },
    ]);
    expect((await measure({ ...args, min_clear_percent: 50.1 })).result.gaps).toMatchObject([
      { reason: 'too_cloudy', best_clear_percent: 50 },
    ]);
  });
});

describe('a series over several calls', () => {
  /** Follows `next_start`, as its description says, and gives every answer. */
  async function walk(args: Record<string, unknown>): Promise<Measured[]> {
    const answers: Measured[] = [];
    let call: Record<string, unknown> | undefined = args;
    while (call && answers.length < 20) {
      const { result }: { result: Measured } = await measure(call);
      answers.push(result);
      const { next_start: start, source } = result;
      call = start === undefined ? undefined : { ...args, start, source };
    }
    return answers;
  }
  const datesOf = (answers: readonly Measured[]) =>
    answers.flatMap(({ rows }) => rows.map(({ date }) => date));

  it('returns every month once, from one satellite', async () => {
    const days = ['2015-10-05', '2015-12-08', '2016-01-09', '2016-03-13', '2016-04-14'];
    serve(days.map((day) => landsat(8, day)));
    const answers = await walk({
      source: 'auto',
      start: '2015-10-03',
      end: '2016-04-20',
      max_points: 2,
    });
    expect(answers.map(allPeriods)).toEqual([
      ['2015-10', '2015-11'],
      ['2015-12', '2016-01'],
      ['2016-02', '2016-03'],
      ['2016-04'],
    ]);
    expect(datesOf(answers)).toEqual(days);
    expect(new Set(answers.map(({ source }) => source))).toEqual(new Set(['landsat']));
    // One search for the months of a call, cut to the days asked for.
    expect(searchedDays()).toEqual([
      ['2015-10-03', '2015-11-30'],
      ['2015-12-01', '2016-01-31'],
      ['2016-02-01', '2016-03-31'],
      ['2016-04-01', '2016-04-20'],
    ]);
  });

  it('returns every winter once, each with the year it ends in', async () => {
    const days = ['2020-12-20', '2022-01-12', '2022-12-15', '2024-02-29'];
    serve([...days, '2021-06-10', '2024-03-01'].map((day) => landsat(8, day)));
    const answers = await walk({
      every: 'year',
      season: '12-2',
      start: '2021',
      end: '2024',
      max_points: 3,
    });
    expect(answers.map(allPeriods)).toEqual([['2021', '2022', '2023'], ['2024']]);
    expect(datesOf(answers)).toEqual(days);
    expect(searchedDays()).toEqual([
      ['2020-12-01', '2021-02-28'],
      ['2021-12-01', '2022-02-28'],
      ['2022-12-01', '2023-02-28'],
      ['2023-12-01', '2024-02-29'],
    ]);
  });

  it('returns every pass once, two of one day together', async () => {
    const noon = { properties: { datetime: '2024-01-25T12:20:00Z' } };
    serve([
      landsat(8, '2024-01-17'),
      landsat(8, '2024-01-25'),
      landsat(9, '2024-01-25', noon),
      landsat(8, '2024-02-02', { cloud: 90 }),
      // Months without a pass, and one in the last days.
      landsat(9, '2024-11-30'),
    ]);
    const answers = await walk({ every: 'pass', start: '2024', end: '2024-11', max_points: 2 });
    expect(answers.map(allPeriods)).toEqual([
      ['2024-01-17'],
      ['2024-01-25', '2024-01-25'],
      ['2024-02-02', '2024-11-30'],
    ]);
    expect(answers[1]?.rows.map(({ scene_id }) => scene_id)).toEqual([
      landsatId(8, '2024-01-25'),
      landsatId(9, '2024-01-25'),
    ]);
    expect(answers.at(-1)).not.toHaveProperty('next_start');
    // The day with two passes comes whole even when one was asked for.
    const { result } = await measure({ every: 'pass', start: '2024-01-25', max_points: 1 });
    expect(allPeriods(result)).toEqual(['2024-01-25', '2024-01-25']);
    expect(result.next_start).toBe('2024-02-02');
  });

  it('of single passes searches no further than the passes it needs', async () => {
    serve(['2024-01-17', '2024-02-02', '2024-02-18', '2024-07-10'].map((day) => landsat(8, day)));
    const args = { every: 'pass', start: '2024', end: '2024' };
    await measure({ ...args, max_points: 2 });
    // 120 days, and twice as many for each further search.
    const first = ['2024-01-01', '2024-04-29'];
    expect(searchedDays()).toEqual([first]);
    network.sent.length = 0;
    const { result } = await measure({ ...args, start: '2024-01-02' });
    expect(result.rows).toHaveLength(4);
    expect(searchedDays()).toEqual([
      ['2024-01-02', '2024-04-30'],
      ['2024-05-01', '2024-12-26'],
      ['2024-12-27', '2024-12-31'],
    ]);
  });

  it('asks again for the days a full list of the catalog left out', async () => {
    const january = landsat(8, '2024-01-10');
    serve([january]);
    // The catalog hands out 10,000 records, newest first. These run back to 1 February in steps of 4 minutes.
    const { assets: _, ...template } = january.item;
    const february = Array.from({ length: 10_050 }, (_, index): Item => {
      const datetime = new Date(Date.parse('2024-02-28T23:00:00Z') - index * 240_000).toISOString();
      return {
        ...template,
        id: `LC09_L2SP_198033_20240228_02_T1_${index}`,
        properties: { datetime },
      };
    });
    network.on(PLANETARY, catalogOf([...february, january.item]));
    const { result } = await measure({ start: '2024-01', end: '2024-02' });
    expect(result.rows[0]).toMatchObject({ period: '2024-01', date: '2024-01-10' });
    const ends = new Set(searchedDays().map(([, to]) => to));
    expect(ends.size).toBe(2);
  });
});

describe('a refusal', () => {
  it.each([
    [
      'summer',
      'year',
      'season is "summer", which is not a month or a range from one month to another.',
    ],
    ['7-8-9', 'year', 'season is "7-8-9"'],
    ['13', 'year', 'season is "13"'],
    ['7-8', 'month', 'season is "7-8", and every is month.'],
    ['7-8', undefined, 'every is month'],
    ['7-8', 'pass', 'every is pass'],
  ])('of season "%s" with every %s says how to write it', async (season, every, words) => {
    const { code, data, message, text } = await refused({ season, every, start: '2024' });
    expect(code).toBe(JsonRpcErrorCode.ValidationError);
    expect(data.reason).toBe('invalid_season');
    expect(message).toContain(words);
    const next = 'Pass season as a month or range such as 7-8 together with every set to year.';
    expect(data.recovery).toEqual({ hint: next });
    expect(text).toContain(message);
    expect(text).toContain(next);
    expect(network.sent).toEqual([]);
  });

  it.each([
    [{ start: 'latest' }, 'start is "latest". A series starts on a day, in a month, or in a year.'],
    [{ start: 'today' }, 'start is "today"'],
    [{ start: 'summer 2024' }, 'start is "summer 2024", which is not a day (YYYY-MM-DD)'],
    [
      { start: '2024-07/2024-08' },
      'start is "2024-07/2024-08", a range. Put its first part in start and its last part in end.',
    ],
    [{ start: '2024-08', end: '2024-07' }, 'start is 2024-08-01, which is after end, 2024-07-31.'],
    [{ start: '2024', end: '2024-02-30' }, 'end is "2024-02-30", which is not on the calendar'],
    [{ start: '2027' }, 'start is 2027, which is after today, 2026-12-23 (UTC).'],
    [{ start: '2024', end: '2027-01' }, 'end is 2027-01, which is after today'],
    [{ start: '1981' }, 'start is 1981, which is before the oldest image, 1982-08-01.'],
  ])('of the dates %o names the field and the forms it takes', async (dates, words) => {
    const { code, data, message, text } = await refused(dates);
    expect(code).toBe(JsonRpcErrorCode.ValidationError);
    expect(data.reason).toBe('invalid_date');
    expect(message).toContain(words);
    expect(text).toContain('Pass dates as YYYY-MM-DD, YYYY-MM, or YYYY between 1982-08 and today');
    expect(network.sent).toEqual([]);
  });

  it('takes latest as an end, which is today', async () => {
    serve([landsat(8, '2026-12-05')]);
    const { result } = await measure({ start: '2026-12', end: 'latest' });
    expect(result.rows).toMatchObject([{ date: '2026-12-05' }]);
  });

  // The end of the time is tested with the series, and the tool has no views.
  const ELSEWHERE = new Set(['deadline_exceeded', 'view_not_available']);
  it.each(SHARED_REASONS.filter(({ reason }) => !ELSEWHERE.has(reason)))(
    'of the shared kind $reason says what to do next',
    async (kind) => {
      kind.arrange?.(network);
      const { code, data, message, text } = await refused({
        bbox: SQUARE,
        start: '2024-10',
        end: '2024-11',
        ...kind.args,
      });
      expect(data.reason).toBe(kind.reason);
      expect(code).toBe(kind.code);
      expect(message).toMatch(kind.message);
      expect((data.recovery as { hint: string }).hint).toMatch(kind.recovery);
      expect(text).toMatch(kind.recovery);
    },
  );

  it('comes for more periods than the cap where the server refuses such counts', async () => {
    const strict = await withStrictLimits(
      async () =>
        (await import('@/mcp-server/tools/definitions/measure-area.tool.js')).measureAreaTool,
    );
    const args = { bbox: SQUARE, measure: 'snow', start: '2024', max_points: 13 };
    const { data, message, text } = await failingCall(strict, args);
    expect(data).toMatchObject({ reason: 'over_limit', field: 'max_points', cap: 12 });
    expect(message).toBe('max_points is 13, and the largest value accepted is 12.');
    expect(text).toContain('Lower the field named in this message to its cap');
  });

  it('of a server at work says how long to wait', async () => {
    serve([landsat(8, '2024-02-10')]);
    const free = fillRasterSlots();
    const { code, data, text } = await refused({ start: '2024-02', end: '2024-02' });
    free();
    expect(code).toBe(JsonRpcErrorCode.RateLimited);
    expect(data).toMatchObject({
      reason: 'server_busy',
      retryAfter: expect.any(Number),
      retryable: true,
    });
    expect(text).toContain('Wait the number of seconds in retryAfter');
  });

  it.each([
    [{ start: undefined }, 'start'],
    [{ measure: 'ndvi' }, 'measure'],
    [{ every: 'week' }, 'every'],
    [{ source: 'naip' }, 'source'],
    [{ min_clear_percent: 0 }, 'min_clear_percent'],
    [{ min_clear_percent: 101 }, 'min_clear_percent'],
    [{ max_points: 0 }, 'max_points'],
    [{ max_points: 2.5 }, 'max_points'],
  ])('of %o comes before anything is asked for', async (args, field) => {
    const { code, message } = await refused({ start: '2024', ...args });
    expect(code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(message).toContain(field);
    expect(network.sent).toEqual([]);
  });
});

it('a client is shown the defaults, and which fields the tool needs', async () => {
  const { properties, required } = await listedSchema(measureAreaTool);
  expect(required?.toSorted()).toEqual(['measure', 'start']);
  const defaults = Object.entries(properties).flatMap(([name, { default: value }]) =>
    value === undefined ? [] : [[name, value]],
  );
  expect(Object.fromEntries(defaults)).toEqual({
    every: 'month',
    min_clear_percent: 80,
    source: 'auto',
    max_points: 6,
  });
});
