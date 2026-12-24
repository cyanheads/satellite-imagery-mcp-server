/**
 * @fileoverview Tests of the work on a series as a whole: the time the search for passes leaves for the reads, what stays when the time is up or a read fails, and the change from the first row to the last. Every test calls `imagery_measure_area` over a strip of 2.6 km.
 * @module tests/mcp-server/tools/measure-area/measure-series.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it, vi } from 'vitest';
import { measureAreaTool } from '@/mcp-server/tools/definitions/measure-area.tool.js';
import { catalogOf, PLANETARY } from '../../../helpers/catalog.js';
import { delayed, silent, status } from '../../../helpers/fake-network.js';
import {
  checkedDays,
  GREENNESS,
  landsat,
  measure,
  measureSlowly,
  network,
  refused,
  sentinel2,
  serve,
  storedByLandsat,
  useMeasuring,
} from '../../../helpers/measuring.js';
import type { PaintedFacts, PaintedScene } from '../../../helpers/painted-scenes.js';
import { isElevation, isRecord, paintedCrops, STRIP } from '../../../helpers/painted-scenes.js';
import { type AskedCrop, cropIn, PLANETARY_CROPS, renderer } from '../../../helpers/renderer.js';
import { fillRasterSlots } from '../../../helpers/shared-reasons.js';
import { notInText } from '../../../helpers/shown-in-text.js';
import { callTool } from '../../../helpers/tool-call.js';
import { filesOf, GLINTING_LAKE } from '../../../helpers/water-ground.js';

useMeasuring();

const month = (number: number) => `2024-${String(number).padStart(2, '0')}`;
/** One pass in each month asked for. */
const monthly = (
  numbers: readonly number[],
  factsOf: (number: number) => PaintedFacts = () => ({}),
) => numbers.map((number) => landsat(8, `${month(number)}-10`, factsOf(number)));

const isRead = ({ assets }: AskedCrop) => assets.includes('nir08') || assets.includes('B08');
/** Milliseconds from the start of the test's clock to the first read of bands. */
const firstReadAfter = (startMs: number) => {
  const [first] = network.sentTo(PLANETARY_CROPS).filter((request) => isRead(cropIn(request)));
  return first && first.atMs - startMs;
};
/** A Landsat pass over a wide area, as the frames it is cut into from west to east. Each is a file of its own. */
const inFrames = (pass: PaintedScene, count: number): PaintedScene[] =>
  Array.from({ length: count }, (_, index) => {
    const [west, south, east, north] = STRIP;
    const edge = (number: number) => west + ((east - west) * number) / count;
    const id = pass.item.id.replace('033', String(33 + index).padStart(3, '0'));
    return {
      ...pass,
      item: { ...pass.item, id, bbox: [edge(index), south, edge(index + 1), north] },
    };
  });
const periodsOf = (items: readonly { period: string }[]) => items.map(({ period }) => period);

/**
 * Serves passes so slowly that a read which never answers outlasts the call: the search takes 7.5 s, every check 8 s and more, and a raster slot is free after 25.8 s. The tries of one read end after 25 s.
 * @param neverReads The scenes whose bands never come.
 */
function serveSlowly(scenes: readonly PaintedScene[], neverReads: ReadonlySet<PaintedScene>): void {
  const slow = scenes.map((scene): PaintedScene => {
    let checks = 0;
    return {
      ...scene,
      crops: (crop) => (isRead(crop) ? neverReads.has(scene) : checks++ === 0) && silent(),
    };
  });
  serve(slow);
  network.on(PLANETARY, delayed(7500, catalogOf(scenes.map(({ item }) => item))));
  setTimeout(fillRasterSlots(), 25_800);
}

describe('the end of the time', () => {
  it('leaves the rows before it, and the next call goes on with the first period missed', async () => {
    const scenes = monthly([1, 2, 3, 4], (number) => ({
      paint: { nir08: storedByLandsat(0.1 * number), red: storedByLandsat(0.1) },
    }));
    serveSlowly(scenes, new Set(scenes.slice(2, 3)));
    const args = { start: '2024-01', end: '2024-04' };
    const { elapsedMs, result, text } = await measureSlowly(args);
    expect(elapsedMs).toBeLessThanOrEqual(50_000);
    // April was read, and is left for the next call, so that no period comes twice.
    expect(periodsOf(result.rows)).toEqual(['2024-01', '2024-02']);
    expect(result).toMatchObject({
      status: 'ok',
      gaps: [],
      first_to_last: { from: '2024-01-10', to: '2024-02-10' },
      next_start: '2024-03',
      complete: false,
      notice:
        'The time for one call ran out before the series ended. This call covered 2024-01 to 2024-02. Call again with start 2024-03 for the rest. first_to_last covers this call alone. For the change over the whole series, pass its first and last scene_id to imagery_compare_dates as before and after, with change vegetation.',
    });
    expect(notInText({ result, text })).toEqual([]);

    serve(scenes);
    const next = await measure({ ...args, start: result.next_start });
    expect(periodsOf(next.result.rows)).toEqual(['2024-03', '2024-04']);
    expect(next.result).toMatchObject({ complete: true });
    expect(next.result).not.toHaveProperty('next_start');
  });

  it('leaves a day with two passes whole for the next call', async () => {
    const [first, second, third] = [
      landsat(8, '2024-07-01'),
      landsat(8, '2024-07-09'),
      landsat(7, '2024-07-09', { properties: { datetime: '2024-07-09T12:20:00Z' } }),
    ];
    serveSlowly([first, second, third], new Set([third]));
    const args = { start: '2024-07', end: '2024-07', every: 'pass' };
    const { result } = await measureSlowly(args);
    expect(periodsOf(result.rows)).toEqual(['2024-07-01']);
    expect(result.next_start).toBe('2024-07-09');
    serve([first, second, third]);
    const next = await measure({ ...args, start: result.next_start });
    expect(periodsOf(next.result.rows)).toEqual(['2024-07-09', '2024-07-09']);
  });

  it('before the first period ends the call', async () => {
    const scenes = monthly([1, 2]);
    serveSlowly(scenes, new Set(scenes));
    const { code, data, elapsedMs, message, text } = await refused({
      start: '2024-01',
      end: '2024-02',
    });
    expect(elapsedMs).toBeLessThanOrEqual(50_000);
    expect(code).toBe(JsonRpcErrorCode.Timeout);
    expect(data).toMatchObject({ reason: 'deadline_exceeded', retryable: true });
    expect(message).toContain('to measure the first period');
    expect(text).toContain('smaller area or a shorter date range');
  });
});

describe('the search for passes', () => {
  /** Red without a value, sent after 7 s. Six such passes take 42 s, because they are tested one after the other. */
  const slowlyDamaged: PaintedFacts = {
    crops: ({ assets }) =>
      assets.join() === 'SCL,B04' &&
      delayed(
        7000,
        renderer(({ asset }) => (asset === 'SCL' ? 4 : 1000)),
      ),
  };

  it.each([
    // 10 s for the reads.
    ['nothing', 0, 40_000],
    // 5 s more for a pass.
    ['one pass', 1, 35_000],
    // Never more than half of the call.
    ['eight passes', 8, 25_000],
  ])('that chose %s ends in time for the reads', async (_, usable, endsMs) => {
    const quick = Array.from({ length: 8 }, (_, index) =>
      sentinel2(`${month(index + 1)}-10`, index < usable ? {} : { cloud: 100 }),
    );
    const slow = [2, 5, 7, 12, 15, 17].map((day) =>
      sentinel2(`2024-09-${String(day).padStart(2, '0')}`, slowlyDamaged),
    );
    serve([...quick, ...slow]);
    const startMs = Date.now();
    const { elapsedMs, result } = await measureSlowly({
      source: 'sentinel-2',
      start: '2024-01',
      end: '2024-09',
      max_points: 9,
    });
    // The first eight months take a moment, and September is given up when the time for the search is over.
    const endedMs = firstReadAfter(startMs) ?? elapsedMs;
    expect(endedMs).toBeGreaterThan(endsMs - 200);
    expect(endedMs).toBeLessThanOrEqual(endsMs + 10);
    expect(result.rows).toHaveLength(usable);
    expect(result.gaps).toHaveLength(8 - usable);
    expect(result).toMatchObject({ next_start: '2024-09', complete: false });
  });

  it('works on the oldest periods first when a pass takes many requests', async () => {
    // Six cloudy passes a month, of two scenes each.
    const scenes = [1, 2, 3].flatMap((number) =>
      [2, 6, 10, 14, 18, 22].flatMap((day) => {
        const date = `${month(number)}-${String(day).padStart(2, '0')}`;
        const north = landsat(8, date, { cloud: 60 });
        return [
          north,
          { ...north, item: { ...north.item, id: north.item.id.replace('033', '034') } },
        ];
      }),
    );
    serve(scenes);
    await measure({ start: '2024-01', end: '2024-03' });
    const months = checkedDays().map((day) => day.slice(0, 7));
    expect(new Set(months).size).toBe(3);
    expect(months.indexOf('2024-03')).toBeGreaterThan(months.lastIndexOf('2024-01'));
  });
});

describe('passes so large that few fit into one call', () => {
  /** Two passes a month of sixteen files each, of which four are read at once. */
  const large = (
    numbers: readonly number[],
    { bandsMs = 0, checkMs = 0, onCheck = () => {} },
  ): PaintedScene[] =>
    numbers.flatMap((number) =>
      ['10', '20'].flatMap((day) => {
        const cloud = day === '10' ? 0 : 100;
        const pass = landsat(8, `${month(number)}-${day}`, { cloud });
        return inFrames(pass, 16).map((frame): PaintedScene => {
          const [bands, check] = [bandsMs, checkMs].map((delayMs) =>
            delayed(delayMs, paintedCrops([frame])),
          );
          const crops = (crop: AskedCrop) => {
            if (isRead(crop)) return bands;
            onCheck();
            return check;
          };
          return { ...frame, crops };
        });
      }),
    );

  it('are each read before the next is chosen, so the first period is always measured', async () => {
    // The bands of the first pass take 28 s, and every later choice 16 s.
    serve([
      ...large([1], { bandsMs: 7000 }),
      ...large([2, 3, 4], { bandsMs: 7000, checkMs: 2000 }),
    ]);
    const { elapsedMs, result, text } = await measureSlowly({ start: '2024-01', end: '2024-04' });
    expect(elapsedMs).toBeLessThanOrEqual(50_000);
    expect(periodsOf(result.rows)).toEqual(['2024-01']);
    expect(result).toMatchObject({ next_start: '2024-02', complete: false });
    expect(notInText({ result, text })).toEqual([]);
  });

  it.each([
    ['are measured by one read of the undated layers', 0, ['01', '02', '03', '04'], 1],
    // The first three months are chosen in one turn, and `water_record` is read with them. The slopes and the record for the rows come with the fourth.
    ['have the undated layers read once the first of them is chosen', 3, ['04'], 2],
  ])('%s', async (_, cloudyMonths, measured, recordReads) => {
    const lake = filesOf('landsat', GLINTING_LAKE);
    const scenes = monthly([1, 2, 3, 4], (number) =>
      number <= cloudyMonths ? { cloud: 100 } : { paint: lake },
    );
    serve(
      scenes.flatMap((pass) => inFrames(pass, 4)),
      { occurrence: 90, transitions: 1 },
    );
    const args = { measure: 'open_water', start: '2024-01', end: '2024-04' };
    const { result } = await measure(args);
    expect(periodsOf(result.rows)).toEqual(measured.map((number) => `2024-${number}`));
    // The glint counts by the record alone.
    for (const row of result.rows) expect(row).toMatchObject({ percent_of_clear: 100 });
    expect(result).toMatchObject({ complete: true });
    const crops = network.sentTo(PLANETARY_CROPS).map(cropIn);
    expect(crops.filter(isElevation)).toHaveLength(1);
    expect(crops.filter(isRecord)).toHaveLength(recordReads);
  });

  it('keep the rows made before the server got busy', async () => {
    let isBusy = false;
    const onCheck = () => {
      if (!isBusy) fillRasterSlots();
      isBusy = true;
    };
    serve([...large([1], {}), ...large([2], { onCheck }), ...large([3], {})]);
    const { result } = await measureSlowly({ start: '2024-01', end: '2024-03' });
    expect(periodsOf(result.rows)).toEqual(['2024-01']);
    expect(result).toMatchObject({ next_start: '2024-02', complete: false });
  });

  it('keep the rows made before the source went down', async () => {
    const scenes = large([1, 2, 3], {}).map((scene): PaintedScene => {
      const isLater = !scene.item.id.includes('_202401');
      return isLater ? { ...scene, crops: () => status(503) } : scene;
    });
    serve(scenes);
    const { result } = await measureSlowly({ start: '2024-01', end: '2024-03' });
    expect(periodsOf(result.rows)).toEqual(['2024-01']);
    expect(result.gaps).toMatchObject([
      { period: '2024-02', reason: 'read_failed' },
      { period: '2024-03', reason: 'read_failed' },
    ]);
  });
});

describe('the change from first to last', () => {
  /** Clear ground of one greenness, whose bands come some time later. */
  const greenAfter = (delayMs: number, index: keyof typeof GREENNESS): PaintedFacts => {
    const { nir, red } = GREENNESS[index];
    const values = new Map([
      ['nir08', storedByLandsat(nir)],
      ['red', storedByLandsat(red)],
      ['qa_pixel', 21_824],
    ]);
    const bands = delayed(
      delayMs,
      renderer(({ asset }) => values.get(asset)),
    );
    return { crops: (crop) => isRead(crop) && bands };
  };

  it('goes from the first row to the last, over gaps at both ends, when later passes answer first', async () => {
    const cloudy = { cloud: 100 };
    const facts = [
      cloudy,
      greenAfter(5000, 0.1),
      greenAfter(4000, 0.4),
      greenAfter(3000, 0.8),
      greenAfter(2000, 0.4),
      greenAfter(1000, 0.6),
      cloudy,
    ];
    serve(monthly([1, 2, 3, 4, 5, 6, 7], (number) => facts[number - 1] ?? {}));
    const { result } = await measure({ start: '2024-01', end: '2024-07', max_points: 7 });
    expect(result.rows.map(({ median }) => median)).toEqual([0.1, 0.4, 0.8, 0.4, 0.6]);
    expect(periodsOf(result.gaps)).toEqual(['2024-01', '2024-07']);
    expect(result.first_to_last).toEqual({
      from: '2024-02-10',
      to: '2024-06-10',
      common_clear_percent: 100,
      median_change: 0.5,
    });
  });

  it('is left out with a single row', async () => {
    serve(monthly([1]));
    const { result } = await measure({ start: '2024-01', end: '2024-02' });
    expect(result.rows).toHaveLength(1);
    expect(result).not.toHaveProperty('first_to_last');
    expect(result).not.toHaveProperty('notice');
  });
});

describe('a source that fails', () => {
  const failingReads = (code: number): PaintedFacts => ({
    crops: (crop) => isRead(crop) && status(code),
  });

  it('for one period leaves the others, and the call named in the notice reads it', async () => {
    serve(monthly([1, 2, 3], (number) => (number === 2 ? failingReads(503) : {})));
    const { result, text } = await measure({ start: '2024-01', end: '2024-03' });
    expect(periodsOf(result.rows)).toEqual(['2024-01', '2024-03']);
    expect(result).toMatchObject({
      status: 'ok',
      gaps: [{ period: '2024-02', reason: 'read_failed' }],
      complete: false,
      notice:
        'The images of 2024-02 could not be read. Call again with source landsat and start and end set to 2024-02 to try once more.',
    });
    expect(notInText({ result, text })).toEqual([]);
    serve(monthly([1, 2, 3]));
    const again = await measure({ start: '2024-02', end: '2024-02' });
    expect(again.result).toMatchObject({ rows: [{ period: '2024-02' }], complete: true });
  });

  it('for both passes of one day names that day once, as the one to ask for again', async () => {
    const noon = { properties: { datetime: '2024-07-09T12:20:00Z' } };
    serve([
      landsat(8, '2024-07-01'),
      landsat(8, '2024-07-09', failingReads(503)),
      landsat(7, '2024-07-09', { ...noon, ...failingReads(503) }),
    ]);
    const { result } = await measure({ start: '2024-07', end: '2024-07', every: 'pass' });
    expect(periodsOf(result.gaps)).toEqual(['2024-07-09', '2024-07-09']);
    expect(result.notice).toBe(
      'The images of 2024-07-09 could not be read. Call again with source landsat and start and end set to 2024-07-09 to try once more.',
    );
  });

  it('for every read ends the call', async () => {
    serve(monthly([1, 2, 3], () => failingReads(503)));
    const { code, data, message, text } = await refused({ start: '2024-01', end: '2024-03' });
    expect(code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(data).toMatchObject({ reason: 'source_unavailable', retryable: true });
    expect(message).toContain('answered HTTP 503');
    expect(text).toContain('set source to landsat or sentinel-2, whichever was not used');
  });

  it('for the first periods, before any answer, is not asked for the rest', async () => {
    serve(monthly([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], () => ({ crops: () => status(503) })));
    const args = { start: '2024-01', end: '2024-10', max_points: 10 };
    expect((await refused(args)).data.reason).toBe('source_unavailable');
    expect(new Set(checkedDays()).size).toBeLessThanOrEqual(8);
    expect(checkedDays()).not.toContain('2024-10-10');
  });

  it('after an answer is asked for every period', async () => {
    serve(
      monthly([1, 2, 3, 4, 5, 6, 7], (number) =>
        number === 1 || number === 7 ? {} : { crops: () => status(503) },
      ),
    );
    const { result } = await measure({ start: '2024-01', end: '2024-07', max_points: 7 });
    expect(periodsOf(result.rows)).toEqual(['2024-01', '2024-07']);
    expect(result.gaps).toHaveLength(5);
    expect(result.notice).toContain(
      'The images of 2024-02, 2024-03, 2024-04, 2024-05, 2024-06 could not be read. Call again with source landsat and start and end set to one of them to try once more.',
    );
  });

  it('because it lacks the images is not taken for one that is down', async () => {
    serve(monthly([1, 2], () => ({ crops: () => status(404) })));
    const { result } = await measure({ start: '2024-01', end: '2024-02' });
    expect(result).toMatchObject({
      status: 'no_usable_dates',
      gaps: [
        { period: '2024-01', reason: 'read_failed' },
        { period: '2024-02', reason: 'read_failed' },
      ],
      complete: false,
    });
    expect(result.notice).not.toContain('Lower min_clear_percent');
  });
});

it('a caller who leaves ends the call, and nothing more is asked for', async () => {
  serve(monthly([1, 2, 3], () => ({ crops: (crop) => isRead(crop) && silent() })));
  const leaving = new AbortController();
  setTimeout(() => leaving.abort(new DOMException('The caller left.', 'AbortError')), 3000);
  const args = { bbox: STRIP, measure: 'vegetation', source: 'landsat', start: '2024-01' };
  await expect(
    callTool(measureAreaTool, { ...args, end: '2024-03' }, leaving.signal),
  ).rejects.toThrow('The caller left.');
  const asked = network.sent.length;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(network.sent).toHaveLength(asked);
});
