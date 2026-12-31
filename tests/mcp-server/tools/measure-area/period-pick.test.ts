/**
 * @fileoverview Tests of the pass that stands for a period: which passes are looked at, in what order and how many, which of them is taken, and why a period stays without one. Every test calls `imagery_measure_area` over a strip of 2.6 km.
 * @module tests/mcp-server/tools/measure-area/period-pick.test
 */

import { describe, expect, it } from 'vitest';
import { status } from '../../../helpers/fake-network.js';
import {
  checkedDays,
  landsat,
  landsatId,
  type Measured,
  measure,
  refused,
  s2Id,
  sentinel2,
  serve,
  useMeasuring,
} from '../../../helpers/measuring.js';
import type { PaintedFacts } from '../../../helpers/painted-scenes.js';

useMeasuring();

const JULY = { start: '2024-07', end: '2024-07' };
/** Passes of July 2024, by their day. */
const july = (day: number, facts?: PaintedFacts) =>
  landsat(day % 2 ? 9 : 8, `2024-07-${String(day).padStart(2, '0')}`, facts);
const daysOf = ({ rows }: Measured) => rows.map(({ date }) => date);

describe('the passes looked at', () => {
  it('are three at a time, least cloudy by the provider first, until one is 95% clear', async () => {
    serve([
      july(1, { sceneCloud: 60 }),
      july(2, { sceneCloud: 5, cloud: 30 }),
      july(9, { sceneCloud: 1, cloud: 12 }),
      july(10, { sceneCloud: 20, cloud: 4 }),
      july(17, { sceneCloud: 40 }),
    ]);
    const { result } = await measure(JULY);
    expect(checkedDays()).toEqual(['2024-07-09', '2024-07-02', '2024-07-10']);
    expect(daysOf(result)).toEqual(['2024-07-10']);
    // Of the 86 columns of 30 m, 3 lie under cloud.
    expect(result.rows[0]?.clear_percent).toBe(96.5);
  });

  it('are six at most, and the clearest of them is taken', async () => {
    const cloud = [18, 15, 12, 16, 10, 19, 0];
    serve(cloud.map((percent, index) => july(index + 1, { cloud: percent, sceneCloud: index })));
    const { result } = await measure(JULY);
    // The seventh, which is clear, is the cloudiest by the provider's figure.
    expect(checkedDays()).toHaveLength(6);
    expect(checkedDays()).not.toContain('2024-07-07');
    expect(daysOf(result)).toEqual(['2024-07-05']);
  });

  it('go on past 95% when the caller wants more', async () => {
    const passes = [
      july(1, { sceneCloud: 0, cloud: 4 }),
      july(2, { sceneCloud: 1, cloud: 4 }),
      july(3, { sceneCloud: 2, cloud: 4 }),
      july(4, { sceneCloud: 3, cloud: 1 }),
    ];
    serve(passes);
    const { result } = await measure({ ...JULY, min_clear_percent: 98 });
    expect(daysOf(result)).toEqual(['2024-07-04']);
    // The same passes with a lower limit end with the first three.
    expect(daysOf((await measure(JULY)).result)).toEqual(['2024-07-01']);
  });

  it('come last without a figure of the provider', async () => {
    serve([
      july(1, { properties: { 'eo:cloud_cover': undefined } }),
      july(2, { sceneCloud: 90 }),
      july(3, { sceneCloud: 80 }),
      july(4, { sceneCloud: 70 }),
    ]);
    await measure(JULY);
    expect(checkedDays()).toEqual(['2024-07-04', '2024-07-03', '2024-07-02']);
  });

  it('are each their own period with every set to pass', async () => {
    serve([july(1, { cloud: 50 }), july(2), july(3, { cloud: 10 })]);
    const { result } = await measure({ ...JULY, every: 'pass' });
    expect(result.rows).toMatchObject([
      { period: '2024-07-02', scene_id: landsatId(8, '2024-07-02') },
      { period: '2024-07-03', scene_id: landsatId(9, '2024-07-03') },
    ]);
    expect(result.gaps).toEqual([
      { period: '2024-07-01', reason: 'too_cloudy', best_clear_percent: 50 },
    ]);
  });
});

describe('the pass taken', () => {
  it('is the earlier one of two that are equally clear', async () => {
    serve([july(9, { sceneCloud: 1 }), july(2, { sceneCloud: 2 })]);
    expect(daysOf((await measure(JULY)).result)).toEqual(['2024-07-02']);
  });

  it('covers 90% of the area, even when one that covers less shows more of it', async () => {
    serve([july(1, { covers: 88 }), july(2, { cloud: 15 })]);
    const { result } = await measure(JULY);
    expect(result.rows).toMatchObject([{ date: '2024-07-02' }]);
    expect(result.rows[0]?.clear_percent).toBeCloseTo(85, 0);
  });

  it('counts ground it does not cover as not clear', async () => {
    // 94% of the area is covered, and a tenth of that is under cloud.
    serve([july(1, { covers: 94, cloud: 10 })]);
    const { result } = await measure(JULY);
    expect(result.rows[0]?.clear_percent).toBeCloseTo(84.6, 0);
    const stricter = await measure({ ...JULY, min_clear_percent: 88 });
    expect(stricter.result.gaps).toMatchObject([{ reason: 'too_cloudy' }]);
    expect(stricter.result.gaps[0]?.best_clear_percent).toBeCloseTo(84.6, 0);
  });

  it('is clear enough on the pixels that are measured, not on those of the check alone', async () => {
    // The check reads 256 columns, of which 52 lie under cloud: 79.7% are clear. Of the 86 columns of 30 m it is 18, and 79.1%.
    serve([july(1, { cloud: 20.35 })]);
    const { result } = await measure({ ...JULY, min_clear_percent: 79.5 });
    expect(result.gaps).toEqual([
      { period: '2024-07', reason: 'too_cloudy', best_clear_percent: 79.1 },
    ]);
    expect((await measure({ ...JULY, min_clear_percent: 79 })).result.rows).toMatchObject([
      { clear_percent: 79.1 },
    ]);
  });
});

describe('Landsat 7', () => {
  it('has striped gaps after May 2003, and stands back for any other usable pass', async () => {
    serve([
      landsat(7, '2024-07-01', { sceneCloud: 0 }),
      landsat(8, '2024-07-02', { sceneCloud: 50, cloud: 18 }),
    ]);
    const { result } = await measure(JULY);
    expect(result.rows).toMatchObject([{ scene_id: landsatId(8, '2024-07-02') }]);
    expect(checkedDays()).toEqual(['2024-07-02']);
  });

  it('is taken with its gaps when no other pass is usable', async () => {
    serve([
      landsat(7, '2024-07-01'),
      landsat(8, '2024-07-02', { cloud: 60 }),
      landsat(9, '2024-07-10', { covers: 40 }),
    ]);
    const { result } = await measure(JULY);
    expect(result.rows).toMatchObject([{ scene_id: landsatId(7, '2024-07-01') }]);
  });

  it('is a pass like the others up to the last day without gaps', async () => {
    const args = { start: '2003-05', end: '2003-06', every: 'month' };
    serve([
      landsat(7, '2003-05-31'),
      landsat(5, '2003-05-08', { cloud: 10 }),
      landsat(7, '2003-06-01'),
      landsat(5, '2003-06-09', { cloud: 10 }),
    ]);
    const { result } = await measure(args);
    expect(result.rows.map(({ scene_id }) => scene_id)).toEqual([
      landsatId(7, '2003-05-31'),
      landsatId(5, '2003-06-09'),
    ]);
  });
});

describe('a period without a row', () => {
  it('names its reason and the clearest pass, beside the periods that have one', async () => {
    serve([
      landsat(8, '2024-03-04', { cloud: 55 }),
      landsat(9, '2024-03-12', { cloud: 40 }),
      landsat(8, '2024-04-05', { covers: 70 }),
      landsat(8, '2024-05-07'),
      landsat(8, '2024-06-08', { crops: () => status(404) }),
    ]);
    const { result } = await measure({ start: '2024-02', end: '2024-06' });
    expect(result.status).toBe('ok');
    expect(daysOf(result)).toEqual(['2024-05-07']);
    // Of the 256 columns of a check, 154 are clear in March and 179 in April.
    expect(result.gaps).toEqual([
      { period: '2024-02', reason: 'no_pass' },
      { period: '2024-03', reason: 'too_cloudy', best_clear_percent: 60.2 },
      { period: '2024-04', reason: 'partial_cover', best_clear_percent: 69.9 },
      { period: '2024-06', reason: 'read_failed' },
    ]);
  });

  it('is judged by its clearest pass when several were looked at', async () => {
    serve([july(1, { covers: 60 }), july(2, { cloud: 70 })]);
    expect((await measure(JULY)).result.gaps).toMatchObject([{ reason: 'partial_cover' }]);
    serve([july(4, { covers: 30 }), july(5, { cloud: 50 })]);
    // A clear pass over 30% of the area shows less than one half under cloud.
    expect((await measure({ ...JULY, end: '2024-07-30' })).result.gaps).toMatchObject([
      { reason: 'too_cloudy', best_clear_percent: 50 },
    ]);
  });
});

describe('a damaged Sentinel-2 pass', () => {
  const S2 = { ...JULY, source: 'sentinel-2' };
  /** A red band that holds the offset and nothing else. */
  const damaged = { paint: { B04: 1000 } };

  it('gives way to the next clearest one', async () => {
    serve([sentinel2('2024-07-03', damaged), sentinel2('2024-07-13', { cloud: 10 })]);
    const { result } = await measure(S2);
    expect(result.rows).toMatchObject([{ scene_id: s2Id('2024-07-13') }]);
  });

  it('leaves a period that has no other as damaged', async () => {
    serve([sentinel2('2024-07-03', damaged)]);
    const { result } = await measure(S2);
    expect(result).toMatchObject({
      status: 'no_usable_dates',
      gaps: [{ period: '2024-07', reason: 'damaged', best_clear_percent: 100 }],
      complete: true,
    });
  });

  it('is a failed read when the test for damage has no answer', async () => {
    const untested = sentinel2('2024-07-03', {
      crops: ({ assets }) => assets.join() === 'SCL,B04' && status(404),
    });
    serve([untested, sentinel2('2024-08-02')]);
    const { result } = await measure({ ...S2, end: '2024-08' });
    expect(daysOf(result)).toEqual(['2024-08-02']);
    expect(result.gaps).toEqual([
      { period: '2024-07', reason: 'read_failed', best_clear_percent: 100 },
    ]);
    expect(result.complete).toBe(false);
  });
});

describe('a pass that cannot be read', () => {
  const failing = (code: number): PaintedFacts => ({ crops: () => status(code) });

  it.each([
    [{ covers: 0 }, 'read_failed'],
    [{ covers: 40 }, 'partial_cover'],
    [{ cloud: 80 }, 'too_cloudy'],
  ] as const)('reports an incomplete period with mixed reads beside %o', async (facts, reason) => {
    serve([july(1, facts), july(2, failing(403))]);
    const { result, text } = await measure(JULY);
    expect(result).toMatchObject({ complete: false, gaps: [{ period: '2024-07', reason }] });
    expect(result.notice).toContain('2024-07');
    expect(result.notice).not.toContain('No period had');
    expect(text).toContain(result.notice);
  });

  it('keeps a failed damage check beside empty ground as an incomplete gap', async () => {
    serve([
      sentinel2('2024-07-03', { crops: ({ assets }) => assets.includes('B04') && status(400) }),
      sentinel2('2024-07-13', { covers: 0 }),
    ]);
    const { result, text } = await measure({ ...JULY, source: 'sentinel-2' });
    expect(result).toMatchObject({
      complete: false,
      gaps: [{ period: '2024-07', reason: 'read_failed' }],
    });
    expect(text).toContain(result.notice);
  });

  it('does not let a missing file hide a later outage when no check succeeds', async () => {
    serve([
      july(1, { ...failing(404), sceneCloud: 0 }),
      july(2, { ...failing(503), sceneCloud: 5 }),
    ]);
    const { data, text } = await refused(JULY);
    expect(data.reason).toBe('source_unavailable');
    expect(text).toContain('source_unavailable');
  });

  it('leaves the choice among the others', async () => {
    serve([july(1, { sceneCloud: 0, ...failing(503) }), july(2, { sceneCloud: 1 })]);
    const { result } = await measure(JULY);
    expect(daysOf(result)).toEqual(['2024-07-02']);
    expect(result).toMatchObject({ gaps: [], complete: true });
  });

  it('because the service lacks it makes room for the next three', async () => {
    serve([1, 2, 3, 4].map((day) => july(day, { sceneCloud: day, ...(day < 4 && failing(404)) })));
    const { result } = await measure(JULY);
    expect(daysOf(result)).toEqual(['2024-07-04']);
    expect(result.complete).toBe(true);
  });

  it('because the service is down ends the search in its period after three', async () => {
    serve([
      ...[1, 2, 3, 4].map((day) => july(day, { sceneCloud: day, ...(day < 4 && failing(503)) })),
      landsat(8, '2024-08-03'),
    ]);
    const { result } = await measure({ ...JULY, end: '2024-08' });
    expect(daysOf(result)).toEqual(['2024-08-03']);
    expect(result.gaps).toEqual([{ period: '2024-07', reason: 'read_failed' }]);
    expect(checkedDays()).not.toContain('2024-07-04');
  });
});
