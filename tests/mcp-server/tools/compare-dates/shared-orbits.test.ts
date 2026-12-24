/**
 * @fileoverview Tests of the radar orbits both sides of a comparison share, and of the order to try them in.
 * @module tests/mcp-server/tools/compare-dates/shared-orbits.test
 */

import { describe, expect, it } from 'vitest';
import { type RadarSide, sharedOrbits } from '@/mcp-server/tools/compare-dates/shared-orbits.js';
import type { Pass } from '@/services/types.js';

/** A side from its days and its passes, each an orbit and a time. */
function side(
  days: string | [from: string, to: string],
  ...passes: readonly (readonly [orbit: number | undefined, takenAt: string])[]
): RadarSide {
  const [from, to] = typeof days === 'string' ? [days, days] : days;
  return {
    days: { from, to },
    passes: passes.map(
      ([relativeOrbit, takenAt]) =>
        ({ takenAt, ...(relativeOrbit !== undefined && { relativeOrbit }) }) as Pass,
    ),
  };
}

describe('the orbits both sides share', () => {
  it('start with the one that flew over on the days named', () => {
    // Three orbits over a gorge in Nepal, each back after 12 days.
    const before = (day: string) =>
      side(
        day,
        [85, '2026-08-16T12:20:12Z'],
        [19, '2026-08-12T00:13:40Z'],
        [121, '2026-08-19T00:05:31Z'],
      );
    const after = (day: string) =>
      side(
        day,
        [85, '2026-08-28T12:20:13Z'],
        [19, '2026-08-24T00:13:41Z'],
        [121, '2026-08-31T00:05:31Z'],
      );
    const order = (first: string, second: string) =>
      sharedOrbits({ before: before(first), after: after(second) });
    expect(order('2026-08-16', '2026-08-28')).toEqual([85, 121, 19]);
    expect(order('2026-08-19', '2026-08-31')).toEqual([121, 85, 19]);
    expect(order('2026-08-12', '2026-08-24')).toEqual([19, 85, 121]);
  });

  it('start with the fewest days between the passes beside an event', () => {
    const before = side(
      '2024-10-28',
      [8, '2024-10-28T18:02:09Z'],
      [110, '2024-10-20T06:02:19Z'],
      [8, '2024-10-16T18:02:09Z'],
    );
    const after = side(
      '2024-10-30',
      [110, '2024-11-01T06:02:19Z'], // 12 days
      [8, '2024-11-03T18:02:09Z'], // 6 days
      [8, '2024-11-09T18:02:09Z'],
    );
    expect(sharedOrbits({ before, after })).toEqual([8, 110]);
  });

  it('start with the fewest days between the passes when each month holds both', () => {
    const before = side(
      ['2024-09-01', '2024-09-30'],
      [8, '2024-09-28T18:02:09Z'],
      [110, '2024-09-22T06:02:19Z'],
    );
    const after = side(
      ['2024-11-01', '2024-11-30'],
      [110, '2024-11-01T06:02:19Z'],
      [8, '2024-11-03T18:02:09Z'],
    );
    expect(sharedOrbits({ before, after })).toEqual([8, 110]);
  });

  it('start with the earlier pass after the event when two are as many days apart', () => {
    // Twelve days and one second against twelve days less a second.
    const before = side('2024-10-28', [8, '2024-10-22T18:02:09Z'], [110, '2024-10-20T06:02:18Z']);
    const after = side('2024-10-30', [8, '2024-11-03T18:02:08Z'], [110, '2024-11-01T06:02:19Z']);
    expect(sharedOrbits({ before, after })).toEqual([110, 8]);
  });

  it('are none when no orbit has a pass on both sides', () => {
    const before = side('2024-10-28', [8, '2024-10-22T18:02:09Z']);
    const after = side('2024-10-30', [110, '2024-11-01T06:02:19Z']);
    const none = side('2024-10-30');
    expect(sharedOrbits({ before, after })).toEqual([]);
    expect(sharedOrbits({ before, after: none })).toEqual([]);
    expect(sharedOrbits({ before: none, after })).toEqual([]);
  });

  it('leave out passes whose orbit is not known', () => {
    const before = side('2024-10-28', [undefined, '2024-10-22T18:02:09Z']);
    const after = side('2024-10-30', [undefined, '2024-11-01T06:02:19Z']);
    expect(sharedOrbits({ before, after })).toEqual([]);
  });
});
