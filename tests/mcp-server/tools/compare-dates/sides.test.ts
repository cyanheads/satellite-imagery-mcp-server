/**
 * @fileoverview Tests of the sides of a comparison: how each is read, whether two are in order, and that their search windows never meet.
 * @module tests/mcp-server/tools/compare-dates/sides.test
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type BothSides,
  countedFrom,
  eventText,
  namedDays,
  orderProblem,
  readEvent,
  readSide,
  type Side,
  type SideName,
  sideWindow,
} from '@/mcp-server/tools/compare-dates/sides.js';
import type { Pass } from '@/services/types.js';
import { failureOf } from '../../../helpers/failure.js';

const TODAY = '2026-12-23';

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(`${TODAY}T12:00:00Z`) });
});

afterEach(() => {
  vi.useRealTimers();
});

const passAt = (takenAt: string, facts: Partial<Pass> = {}): Side => ({
  by: 'scene',
  pass: { sceneId: `sentinel-2/${takenAt}`, source: 'sentinel-2', takenAt, ...facts } as Pass,
});

/** A side as written, where `@` stands for a pass of that day. */
function sideOf(name: SideName, text: string | undefined): Side {
  if (text?.startsWith('@')) return passAt(`${text.slice(1)}T10:51:09Z`);
  const side = readSide(name, text);
  if (side.by === 'scene') throw new Error('Write the day of a pass behind @.');
  return side;
}
const sidesOf = (before?: string, after?: string): BothSides<Side> => ({
  before: sideOf('before', before),
  after: sideOf('after', after),
});
/** Both windows for a reach of 45 days. */
const windows = (sides: BothSides<Side>, event?: string, reach = 45) => {
  const read = readEvent(event);
  return {
    before: sideWindow('before', sides, read, reach),
    after: sideWindow('after', sides, read, reach),
  };
};

describe('a side', () => {
  it('left out stands for the event', () => {
    expect(readSide('before', undefined)).toEqual({ by: 'event' });
  });

  it.each([
    'sentinel-2/S2B_20241031T105109_R051',
    'S2B_20241031T105109_R051',
    'sentinel–2/S2B_20241031T105109_R051',
    'S2A_MSIL2A_20241026T105131_N0511_R051_T30SYJ_20241026T150453.SAFE',
    'LC08_L2SP_198033_20241030_20241105_02_T1',
    'oam/67556e969da8040001df9950',
    'S1/S1A_20241101_R110',
    'maxar/not an id',
  ])('is a scene ID when it is %s', (text) => {
    expect(readSide('after', text)).toEqual({ by: 'scene', sceneId: text });
  });

  it.each([
    ['2024-10-20', 'day', '2024-10-20', '2024-10-20'],
    ['2024/10/20', 'day', '2024-10-20', '2024-10-20'],
    ['2024-10', 'month', '2024-10-01', '2024-10-31'],
    ['2024', 'year', '2024-01-01', '2024-12-31'],
    ['2024-10-01/2024-10-20', 'range', '2024-10-01', '2024-10-20'],
    ['2024-10-01 to 2024-10-20', 'range', '2024-10-01', '2024-10-20'],
    ['2024-11..2024-12', 'range', '2024-11-01', '2024-12-31'],
    ['latest', 'latest', TODAY, TODAY],
    ['2026-12', 'month', '2026-12-01', TODAY],
  ])('written as %s is a %s', (text, kind, from, to) => {
    expect(readSide('after', text)).toEqual({ by: 'date', span: { kind, from, to } });
  });

  it('that is no scene ID and too long for a date is refused without being repeated', async () => {
    const failure = await failureOf(() => readSide('before', '2024-10/'.repeat(25)));
    expect(failure.message).toBe('before has 200 characters, and a date has 100 at most.');
    expect(failure.data).toEqual({ reason: 'invalid_date', field: 'before' });
  });

  it('of another form is refused by name', async () => {
    const failure = await failureOf(() => readSide('before', 'last spring'));
    expect(failure.data).toMatchObject({ reason: 'invalid_date', field: 'before' });
  });
});

describe('the event', () => {
  it('is a day or a month', () => {
    expect(readEvent('2024-10-29')).toMatchObject({ kind: 'day', from: '2024-10-29' });
    expect(readEvent('2024-10')).toMatchObject({ kind: 'month', to: '2024-10-31' });
    expect(readEvent(undefined)).toBeUndefined();
  });

  it.each(['2024', 'latest', '2024-10-01/2024-10-20'])('is never %s', async (text) => {
    const failure = await failureOf(() => readEvent(text));
    expect(failure.data).toMatchObject({ reason: 'invalid_date', field: 'event_date' });
    expect(failure.message).toContain(text);
  });

  it.each(['late October 2024', '29/10/2024', '2024-10-29/2024-10-30'])(
    'written as %s is refused without a form it does not take',
    async (text) => {
      const { message } = await failureOf(() => readEvent(text));
      expect(message).toContain(text);
      expect(message).not.toMatch(/year|YYYY\)/);
    },
  );

  it('comes back as it was given', () => {
    const [day, month] = [readEvent('2024-10-29'), readEvent('2024/10')];
    if (!day || !month) throw new Error('Both are events.');
    expect([eventText(day), eventText(month)]).toEqual(['2024-10-29', '2024-10']);
  });
});

describe('the windows', () => {
  it('reach away from an event day, without the day itself', () => {
    expect(windows(sidesOf(), '2024-10-29')).toEqual({
      before: { from: '2024-09-14', to: '2024-10-28' },
      after: { from: '2024-10-30', to: '2024-12-13' },
    });
  });

  it('leave out every day of an event month', () => {
    expect(windows(sidesOf(), '2024-10')).toEqual({
      before: { from: '2024-08-17', to: '2024-09-30' },
      after: { from: '2024-11-01', to: '2024-12-15' },
    });
  });

  it('of two days meet halfway', () => {
    expect(windows(sidesOf('2024-10-20', '2024-11-01'))).toEqual({
      before: { from: '2024-09-05', to: '2024-10-26' },
      after: { from: '2024-10-27', to: '2024-12-16' },
    });
    // The odd day goes to neither side twice.
    expect(windows(sidesOf('2024-10-20', '2024-10-21'))).toMatchObject({
      before: { to: '2024-10-20' },
      after: { from: '2024-10-21' },
    });
  });

  it('of periods are the periods, cut at the event', () => {
    expect(windows(sidesOf('2024-10', '2024-10'), '2024-10-29')).toEqual({
      before: { from: '2024-10-01', to: '2024-10-28' },
      after: { from: '2024-10-30', to: '2024-10-31' },
    });
  });

  it('of a side beside a pass stop at that pass', () => {
    expect(windows(sidesOf('@2024-10-21', '2024-10-23')).after).toEqual({
      from: '2024-10-22',
      to: '2024-12-07',
    });
    expect(windows(sidesOf('2024-10-30', '@2024-10-31')).before).toEqual({
      from: '2024-09-15',
      to: '2024-10-30',
    });
  });

  it('of a side that names the event day start beside it', () => {
    expect(windows(sidesOf(undefined, '2024-10-29'), '2024-10-29').after).toEqual({
      from: '2024-10-30',
      to: '2024-12-13',
    });
  });

  it('of a day inside an event month start beside that month, however short the reach', () => {
    expect(windows(sidesOf('2024-10-15'), '2024-10', 10).before?.to).toBe('2024-09-30');
    expect(windows(sidesOf(undefined, '2024-10-15'), '2024-10', 10).after?.from).toBe('2024-11-01');
  });

  it('are absent when no day has passed yet', () => {
    expect(windows(sidesOf(), TODAY).after).toBeUndefined();
    expect(windows(sidesOf(), '2026-12').after).toBeUndefined();
  });

  it('never meet, hold no day of the event, and end today, for every pair of forms', () => {
    const forms = [
      undefined,
      '2024-09-20',
      '2024-10-28',
      '2024-10-29',
      '2024-10-30',
      '2024-11-10',
      '2024-10',
      '2024-11',
      '2024',
      '2025',
      '2024-09-01/2024-10-29',
      '2024-10-29/2024-11-20',
      '@2024-10-26',
      '@2024-10-29',
      '@2024-11-05',
      'latest',
    ];
    let compared = 0;
    for (const eventDate of [undefined, '2024-10-29', '2024-10', '2026-12-22']) {
      for (const first of forms) {
        for (const second of forms) {
          if (!eventDate && (!first || !second)) continue;
          const sides = sidesOf(first, second);
          const event = readEvent(eventDate);
          if (orderProblem(sides, event)) continue;
          for (const reach of [1, 45, 400, 1100]) {
            compared++;
            const found = {
              before: first?.startsWith('@')
                ? namedDays('before', sides.before, event)
                : sideWindow('before', sides, event, reach),
              after: second?.startsWith('@')
                ? namedDays('after', sides.after, event)
                : sideWindow('after', sides, event, reach),
            };
            const label = `${first} | ${second} | ${eventDate} | ${reach}`;
            const { after, before } = found;
            if (before && after) expect(before.to < after.from, label).toBe(true);
            for (const days of [before, after]) {
              if (days) expect(days.from <= days.to && days.to <= TODAY, label).toBe(true);
            }
            if (event && before && !first?.startsWith('@')) {
              expect(before.to < event.from, label).toBe(true);
            }
            if (event && after && !second?.startsWith('@')) {
              expect(after.from > event.to, label).toBe(true);
            }
          }
        }
      }
    }
    expect(compared).toBeGreaterThan(500);
  });
});

describe('the order', () => {
  it.each([
    ['2024-10-20', '2024-11-01', undefined],
    ['2024-10', '2024-10', '2024-10-29'],
    ['2024-10-28', '2024-10-29', '2024-10-29'],
    ['2024-10-29', undefined, '2024-10-29'],
    ['@2024-10-29', '@2024-10-31', '2024-10-29'],
    ['2024-10-20', 'latest', undefined],
  ])('of %s and %s with event %s is right', (before, after, event) => {
    expect(orderProblem(sidesOf(before, after), readEvent(event))).toBeUndefined();
  });

  it.each([
    ['2024-11-01', '2024-10-01', undefined, 'before ends on 2024-11-01'],
    ['2024-11-01', '2024-11-01', undefined, 'which is not earlier than 2024-11-01'],
    ['2024-10', '2024-10-20', undefined, 'before ends on 2024-10-31'],
    ['latest', '2024-10-20', undefined, `before ends on ${TODAY}`],
    ['@2024-10-21', '2024-10', undefined, 'before ends on 2024-10-21'],
    [undefined, '2024-10-20', '2024-10-29', 'after does not lie after event_date'],
    ['2024-11', undefined, '2024-10-29', 'before does not lie before event_date'],
    ['2024-10', undefined, '2024-10', 'which is 2024-10.'],
    ['@2024-10-31', undefined, '2024-10-29', 'before does not lie before event_date'],
  ])('of %s and %s with event %s is refused', (before, after, event, words) => {
    expect(orderProblem(sidesOf(before, after), readEvent(event))).toContain(words);
  });

  it('of two passes goes by the hour, and by the end of a pass of several days', () => {
    const early = passAt('2024-10-31T09:22:00Z');
    const late = passAt('2024-10-31T10:51:09Z');
    expect(orderProblem({ before: early, after: late }, undefined)).toBeUndefined();
    expect(orderProblem({ before: late, after: late }, undefined)).toContain('not earlier');
    expect(orderProblem({ before: late, after: early }, undefined)).toContain(
      'taken at 2024-10-31T10:51:09Z, which is not earlier than after, sentinel-2/2024-10-31T09:22:00Z',
    );
    const mosaic = passAt('2024-10-30T08:00:00Z', { takenUntil: '2024-11-02T08:00:00Z' });
    expect(orderProblem({ before: mosaic, after: late }, undefined)).toContain(
      'taken at 2024-11-02T08:00:00Z',
    );
  });
});

it('the distance of a pass counts from the event, or from the date of its side', () => {
  const event = readEvent('2024-10-29');
  const side = sideOf('before', '2024-10-20');
  expect(countedFrom(side, event)).toBe(event);
  expect(countedFrom(side, undefined)).toMatchObject({ from: '2024-10-20', to: '2024-10-20' });
  expect(countedFrom(sideOf('after', 'latest'), undefined)).toBeUndefined();
  expect(countedFrom(sideOf('after', '@2024-10-31'), undefined)).toBeUndefined();
});
