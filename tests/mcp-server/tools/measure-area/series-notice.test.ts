/**
 * @fileoverview Tests of the notice of `imagery_measure_area`: every part of it, brought about by a call, and the advice in it followed by a second one.
 * @module tests/mcp-server/tools/measure-area/series-notice.test
 */

import { describe, expect, it } from 'vitest';
import { HOT, type Item, PLANETARY } from '../../../helpers/catalog.js';
import {
  EARTH_SEARCH,
  earthItem,
  earthSearchOf,
  FIRST_FILES,
} from '../../../helpers/earth-search.js';
import { status } from '../../../helpers/fake-network.js';
import { GEOCODER, recordedPlace } from '../../../helpers/geocoder.js';
import {
  greenStrips,
  landsat,
  type Measured,
  measure,
  network,
  sentinel2,
  serve,
  strips,
  useMeasuring,
} from '../../../helpers/measuring.js';
import { openTiles } from '../../../helpers/open-tiles.js';
import { type PaintedFacts, SQUARE } from '../../../helpers/painted-scenes.js';
import type { AskedCrop } from '../../../helpers/renderer.js';
import { notInText } from '../../../helpers/shown-in-text.js';

useMeasuring();

const S2 = { source: 'sentinel-2' };
const YEARLY = { every: 'year', season: '7-8' };
const daysOf = ({ rows }: Measured) => rows.map(({ date }) => date);

/** Ends the part about the next call, when this one has a change from its first row to its last. */
const WHOLE_SERIES =
  'first_to_last covers this call alone. For the change over the whole series, pass its first and last scene_id to imagery_compare_dates as before and after, with change vegetation.';

describe('the rows of a season', () => {
  const winters = { ...S2, every: 'year', start: '2023', end: '2024', season: '12-2' };

  it('that lie weeks apart within it are named, across New Year too', async () => {
    serve([sentinel2('2022-12-10'), sentinel2('2024-02-20')]);
    const { result, text } = await measure(winters);
    expect(daysOf(result)).toEqual(['2022-12-10', '2024-02-20']);
    expect(result.notice).toBe(
      'Within the season the passes lie up to 72 days apart, from 2022-12-10 to 2024-02-20. Greenness changes in that time, so narrow season to compare like with like.',
    );
    expect(notInText({ result, text })).toEqual([]);
    expect((await measure({ ...winters, measure: 'snow' })).result.notice).toContain(
      'Snow cover changes in that time',
    );
  });

  it('that are at most 30 days apart within it get no such line', async () => {
    serve([sentinel2('2022-12-31'), sentinel2('2024-01-30')]);
    const { result } = await measure(winters);
    expect(daysOf(result)).toEqual(['2022-12-31', '2024-01-30']);
    expect(result).not.toHaveProperty('notice');
  });
});

describe('a series longer than one call', () => {
  it('says what this call covered and where the next one starts', async () => {
    serve(['2024-01-10', '2024-02-10', '2024-03-10'].map((day) => landsat(8, day)));
    const args = { start: '2024', end: '2024-03', max_points: 2 };
    const { result, text } = await measure(args);
    expect(result).toMatchObject({
      next_start: '2024-03',
      complete: true,
      notice: `This call covered 2024-01 to 2024-02. Call again with start 2024-03 for the rest. ${WHOLE_SERIES}`,
    });
    expect(notInText({ result, text })).toEqual([]);
    const single = await measure({ ...args, max_points: 1 });
    expect(single.result.notice).toBe(
      'This call covered 2024-01. Call again with start 2024-02 for the rest.',
    );
  });

  it('names the source when auto would choose the other one for the rest', async () => {
    serve([2014, 2015, 2016, 2017].map((year) => landsat(8, `${year}-07-10`)));
    const args = { ...YEARLY, source: 'auto', start: '2014', end: '2017', max_points: 2 };
    const { result } = await measure(args);
    expect(result.source).toBe('landsat');
    expect(result.notice).toBe(
      `This call covered 2014 to 2015. Call again with start 2016 and source landsat for the rest. ${WHOLE_SERIES}`,
    );
    const next = await measure({ ...args, start: '2016', source: 'landsat' });
    expect(daysOf(next.result)).toEqual(['2016-07-10', '2017-07-10']);
    // The caller who named it keeps it anyway.
    expect((await measure({ ...args, source: 'landsat' })).result.notice).toBe(
      `This call covered 2014 to 2015. Call again with start 2016 for the rest. ${WHOLE_SERIES}`,
    );
  });

  it('is as long as the cap, when more was asked for', async () => {
    serve([]);
    const { result } = await measure({ start: '2024', end: '2025-02', max_points: 40 });
    expect(result.gaps).toHaveLength(12);
    expect(result.next_start).toBe('2025-01');
    expect(result.notice).toContain(
      'max_points was lowered from 40 to 12, the largest value accepted. This call covered 2024-01 to 2024-12.',
    );
  });
});

describe('a series without a row', () => {
  const cloudy = (day: string, cloud = 30) => landsat(8, day, { cloud });

  it('under cloud names the limit to lower, and a longer period to choose from', async () => {
    serve([cloudy('2024-02-10'), landsat(8, '2024-06-10')]);
    const args = { start: '2024-02', end: '2024-02' };
    const { result, text } = await measure(args);
    expect(result).toMatchObject({
      status: 'no_usable_dates',
      complete: true,
      notice:
        'No period had a pass at least 80% clear. Lower min_clear_percent, set every to year, or use a smaller area.',
    });
    expect(notInText({ result, text })).toEqual([]);
    expect(text).toContain('### Rows\n- none');
    expect((await measure({ ...args, min_clear_percent: 60 })).result.status).toBe('ok');
    expect(daysOf((await measure({ ...args, every: 'year' })).result)).toEqual(['2024-06-10']);
  });

  it('in the season of a year says to widen it', async () => {
    serve([cloudy('2024-07-10'), landsat(8, '2024-06-10')]);
    const args = { ...YEARLY, start: '2024', end: '2024' };
    const { result } = await measure(args);
    expect(result.notice).toBe(
      'No period had a pass at least 80% clear. Lower min_clear_percent, widen season, or use a smaller area.',
    );
    expect(daysOf((await measure({ ...args, season: '6-8' })).result)).toEqual(['2024-06-10']);
  });

  it('in a whole year has no longer period to offer', async () => {
    serve([cloudy('2024-07-10')]);
    const args = { every: 'year', start: '2024', end: '2024', min_clear_percent: 90 };
    expect((await measure(args)).result.notice).toBe(
      'No period had a pass at least 90% clear. Lower min_clear_percent, or use a smaller area.',
    );
  });

  it('because every pass covers too little asks for a smaller area', async () => {
    serve([landsat(8, '2024-02-10', { covers: 50 })]);
    const { result, text } = await measure({ start: '2024-01', end: '2024-02' });
    const [, part = ''] = /pass bbox as \[(.+)\], the part/.exec(result.notice ?? '') ?? [];
    expect(result.notice).toBe(
      `No pass read covers 90% of the area. Use a smaller area: pass bbox as [${part}], the part that the pass of 2024-02 covers.`,
    );
    expect(notInText({ result, text })).toEqual([]);
    const smaller = await measure({
      bbox: part.split(', ').map(Number),
      start: '2024-01',
      end: '2024-02',
    });
    expect(smaller.result.status).toBe('ok');
  });

  it('because every pass has gaps all over the area does not ask for a smaller one', async () => {
    // Stripes without data, a tenth of the area apart.
    const striped = (east: number) => (east % 10 < 5 ? 21_824 : undefined);
    serve([landsat(8, '2024-02-10', { paint: { qa_pixel: striped } })]);
    const { result } = await measure({ start: '2024-02', end: '2024-02' });
    expect(result.gaps).toMatchObject([{ reason: 'partial_cover' }]);
    expect(result.notice).toBe(
      'No pass read covers 90% of the area. The gaps lie all over the area, so a smaller box does not avoid them. Choose other periods.',
    );
  });

  it('says when the source has no image here at any date, and which one has', async () => {
    serve([landsat(8, '2024-02-10')]);
    const { result, text } = await measure({ ...S2, start: '2024-02', end: '2024-02' });
    expect(result.notice).toBe(
      'sentinel-2 has no image of this area at any date. Its coverage: land and coast, not the poles. Set source to landsat, which has images here.',
    );
    expect(notInText({ result, text })).toEqual([]);
  });

  it('says when no satellite has an image here, as at the pole', async () => {
    serve([]);
    expect((await measure({ start: '2024-03', end: '2024-03' })).result.notice).toBe(
      'landsat has no image of this area at any date. Its coverage: land and coast, not the poles.',
    );
  });

  it('makes no claim about other dates when they could not be looked up', async () => {
    serve([]);
    network.on(HOT, status(503));
    expect((await measure({ start: '2024-03', end: '2024-03' })).result.notice).toBe(
      'No landsat pass covers this area in the periods searched. Call imagery_find_scenes with a wider start and end to see which passes exist.',
    );
  });

  it('for want of any pass names the tool that lists them, and the other satellite', async () => {
    serve([landsat(8, '2024-02-10'), sentinel2('2024-06-10')]);
    const args = { start: '2024-02', end: '2024-02' };
    const { result } = await measure({ ...args, ...S2 });
    expect(result.gaps).toEqual([{ period: '2024-02', reason: 'no_pass' }]);
    expect(result.notice).toBe(
      'No sentinel-2 pass covers this area in the periods searched. Call imagery_find_scenes with a wider start and end to see which passes exist, or set source to landsat.',
    );
    expect((await measure({ ...args, source: 'landsat' })).result.status).toBe('ok');
    const { result: ofLandsat } = await measure({ start: '2024-03', end: '2024-03' });
    expect(ofLandsat.notice).toBe(
      'No landsat pass covers this area in the periods searched. Call imagery_find_scenes with a wider start and end to see which passes exist.',
    );
  });

  it('because the only passes are damaged does not blame cloud', async () => {
    serve([sentinel2('2024-07-03', { paint: { B04: 1000 } })]);
    const { result } = await measure({ ...S2, start: '2024-07', end: '2024-07' });
    expect(result.gaps).toEqual([
      { period: '2024-07', reason: 'damaged', best_clear_percent: 100 },
    ]);
    expect(result.notice).not.toContain('No period had a pass at least 80% clear');
    expect(result.notice).not.toContain('Lower min_clear_percent');
  });

  it('and without a period, as single passes have it, says the same', async () => {
    serve([]);
    const { result, text } = await measure({ start: '2024-02', end: '2025-01', every: 'pass' });
    expect(result).toMatchObject({
      status: 'no_usable_dates',
      rows: [],
      gaps: [],
      method: { credits: [] },
    });
    expect(result).not.toHaveProperty('credit');
    expect(result).not.toHaveProperty('license');
    expect(text).toContain('- license: not available; credit: not available');
    expect(result.notice).toContain('landsat has no image of this area at any date');
    expect(notInText({ result, text })).toEqual([]);
  });
});

describe('periods that are left out', () => {
  it('before the source began are named with its first month', async () => {
    serve([sentinel2('2015-07-14')]);
    const { result } = await measure({ ...S2, start: '2015-05', end: '2015-07' });
    expect(daysOf(result)).toEqual(['2015-07-14']);
    expect(result.gaps).toEqual([{ period: '2015-06', reason: 'no_pass' }]);
    expect(result.notice).toBe(
      'sentinel-2 has no images before 2015-06, so the series starts there. Set source to landsat for earlier dates.',
    );
  });

  it('are the whole series when it ends before the source began', async () => {
    serve([]);
    const args = { ...S2, start: '2010', end: '2013', every: 'year' };
    const { result, text } = await measure(args);
    expect(result).toMatchObject({
      status: 'no_usable_dates',
      rows: [],
      gaps: [],
      notice: 'sentinel-2 has no images before 2015-06. Set source to landsat for earlier dates.',
      method: { credits: [] },
    });
    // Sentinel-2 took no image in these years, so there is nothing to credit.
    expect(result).not.toHaveProperty('credit');
    expect(text).not.toContain('Contains modified Copernicus Sentinel data');
    expect(notInText({ result, text })).toEqual([]);
  });

  it('leave nothing to compare, and the notice gives no advice on comparing', async () => {
    serve([]);
    const args = { ...S2, start: '2010', end: '2013', every: 'pass' };
    const { result } = await measure(args);
    expect(result.rows).toEqual([]);
    expect(result.notice).toBe(
      'sentinel-2 has no images before 2015-06. Set source to landsat for earlier dates.',
    );
  });

  it('start with the first Landsat month, which has no source before it', async () => {
    serve([landsat(4, '1982-12-14')]);
    const { result } = await measure({ start: '1982', end: '1982', max_points: 12 });
    expect(result.gaps.map(({ period }) => period)).toEqual([
      '1982-08',
      '1982-09',
      '1982-10',
      '1982-11',
    ]);
    expect(result.notice).toBe('landsat has no images before 1982-08, so the series starts there.');
    const passes = await measure({ start: '1982', end: '1982', every: 'pass' });
    expect(daysOf(passes.result)).toEqual(['1982-12-14']);
    expect(passes.result.notice).toBe(result.notice);
  });
});

describe('a period that still runs', () => {
  it('is named, with a row or without one', async () => {
    serve([landsat(8, '2026-12-05')]);
    const running = (period: string) =>
      `${period} is not over, so a later pass can still change its row or fill its gap.`;
    expect((await measure({ start: '2026-11' })).result.notice).toBe(running('2026-12'));
    serve([landsat(8, '2026-10-10')]);
    const { result } = await measure({ start: '2026-10', end: '2026' });
    expect(result.gaps.map(({ period }) => period)).toEqual(['2026-11', '2026-12']);
    expect(result.notice).toBe(running('2026-12'));
  });

  it('is a season of the current year, but not one that is over', async () => {
    serve([landsat(8, '2026-02-10'), landsat(8, '2026-12-05')]);
    const args = { every: 'year', start: '2026', end: '2026' };
    const { result } = await measure({ ...args, season: '12' });
    expect(daysOf(result)).toEqual(['2026-12-05']);
    expect(result.notice).toBe(
      '2026 is not over, so a later pass can still change its row or fill its gap.',
    );
    // From December 2025 to February 2026.
    const winter = await measure({ ...args, season: '12-2' });
    expect(daysOf(winter.result)).toEqual(['2026-02-10']);
    expect(winter.result).not.toHaveProperty('notice');
  });

  it('is no matter for single passes', async () => {
    serve([landsat(8, '2026-12-05')]);
    const { result } = await measure({ start: '2026-12', every: 'pass' });
    expect(result).not.toHaveProperty('notice');
  });
});

describe('rows that are hard to compare', () => {
  it('without ground clear in both the first and the last have no change', async () => {
    // Cloud over the east from 40% on, and then over the west up to 60%.
    serve([
      landsat(8, '2024-01-10', { paint: { qa_pixel: strips([40, 21_824], [100, 22_280]) } }),
      landsat(9, '2024-02-10', { paint: { qa_pixel: strips([60, 22_280], [100, 21_824]) } }),
    ]);
    const { result, text } = await measure({
      bbox: SQUARE,
      start: '2024-01',
      end: '2024-02',
      min_clear_percent: 30,
    });
    expect(result.rows).toHaveLength(2);
    expect(result).not.toHaveProperty('first_to_last');
    expect(result).toMatchObject({
      complete: true,
      notice:
        'No ground was clear in both the first and the last row, so first_to_last is left out.',
    });
    expect(notInText({ result, text })).toEqual([]);
  });

  it('from different months of their years are named, until a season is set', async () => {
    serve([landsat(8, '2023-03-10'), landsat(8, '2024-08-10')]);
    const args = { start: '2023', end: '2024', every: 'year' };
    expect((await measure(args)).result.notice).toBe(
      'Each row is the clearest pass of its year, so rows come from different months. Set season, such as 7-8, to compare like with like.',
    );
    expect((await measure({ ...args, season: '7-8' })).result).not.toHaveProperty('notice');
  });

  it('are greenness over more than a year of months', async () => {
    serve([landsat(8, '2023-03-10'), landsat(8, '2024-03-10')]);
    const args = { start: '2023-03-01', max_points: 1 };
    const FOLLOWS =
      'Greenness follows the seasons; compare the same months, or set every to year with a season.';
    // 366 days from the first to the last, and then 367.
    const within = { ...args, end: '2024-03-01' };
    expect((await measure(within)).result.notice).not.toContain('Greenness');
    const beyond = { ...args, end: '2024-03-02' };
    expect((await measure(beyond)).result.notice).toContain(FOLLOWS);
    expect((await measure({ ...beyond, every: 'pass' })).result.notice).toContain(FOLLOWS);
    expect((await measure({ ...beyond, measure: 'snow' })).result.notice).not.toContain(
      'Greenness',
    );
  });

  it('come from both generations of Landsat sensors', async () => {
    serve([
      landsat(5, '2011-07-10'),
      landsat(7, '2012-07-10'),
      landsat(8, '2013-07-10'),
      landsat(9, '2022-07-10'),
    ]);
    const args = { ...YEARLY, start: '2011', end: '2013' };
    const { result } = await measure(args);
    expect(result.notice).toBe(
      'Rows mix Landsat 5, 7 and Landsat 8 sensors, whose bands differ slightly.',
    );
    expect(result.credit).toBe(
      'Landsat 5, 7, 8 image courtesy of the U.S. Geological Survey, 2011-2013',
    );
    expect((await measure({ ...args, end: '2012' })).result).not.toHaveProperty('notice');
    const newer = await measure({ ...args, start: '2022', end: '2022' });
    expect(newer.result).not.toHaveProperty('notice');
  });

  it('are open water after the end of the surface water record', async () => {
    serve([landsat(8, '2020-12-10'), landsat(8, '2021-01-11')]);
    const args = { measure: 'open_water', start: '2020-12', end: '2020-12' };
    expect((await measure(args)).result).not.toHaveProperty('notice');
    expect((await measure({ ...args, end: '2021-01' })).result.notice).toBe(
      'The surface water record ends in December 2020, so water_record does not cover later rows.',
    );
  });
});

describe('an area that differs from the one described', () => {
  it('is the center of a large place', async () => {
    serve([]);
    network.on(GEOCODER, recordedPlace('jamaica'));
    const { result, text } = await measure({
      bbox: undefined,
      place: 'Jamaica',
      start: '2024-02',
      end: '2024-02',
    });
    expect(result.area).toMatchObject({ adjusted: 'cut_to_center', resolved_from: 'place' });
    expect(result.notice).toMatch(
      /^The place is over 110 km on a side, so the result covers a 40 km square around its center alone\. Name a town in it or pass a bbox for another part\. landsat has no image/,
    );
    expect(notInText({ result, text })).toEqual([]);
  });

  it('is the box around a geometry narrower than a pixel', async () => {
    serve([sentinel2('2024-02-10')]);
    // A ditch of 4 m by 1.5 km. Its box is padded to 100 m, where the columns of 10 m meet in its middle.
    const [west, east] = [-0.41502, -0.414974];
    const ring = [
      [west, 39.412],
      [east, 39.412],
      [east, 39.4255],
      [west, 39.4255],
      [west, 39.412],
    ];
    const { result } = await measure({
      ...S2,
      bbox: undefined,
      geometry: { type: 'Polygon', coordinates: [ring] },
      start: '2024-02',
      end: '2024-02',
    });
    expect(result.rows).toMatchObject([{ clear_percent: 100 }]);
    expect(result.notice).toBe(
      'The geometry is narrower than one measured pixel, so the figures cover the box around it.',
    );
  });
});

describe('Sentinel-2 while Planetary Computer does not answer', () => {
  const DAYS = ['2024-10-26', '2024-11-10'];
  /** The pass of 2024-10-26 as Earth Search lists it, moved to another day. */
  const copyOn = (day: string): Item =>
    JSON.parse(
      JSON.stringify(earthItem('firstCollection'))
        .replaceAll('20241026', day.replaceAll('-', ''))
        .replaceAll('2024-10-26', day),
    ) as Item;
  const originalOn = (day: string, crops?: PaintedFacts['crops']) => {
    const date = day.replaceAll('-', '');
    return sentinel2(day, {
      id: `S2A_MSIL2A_${date}T105131_R051_T30SYJ_${date}T150453`,
      paint: greenStrips([100, 0.6]),
      crops,
    });
  };
  const IDS = DAYS.map((day) => `sentinel-2/S2A_${day.replaceAll('-', '')}T105131_R051`);
  const ARGS = { ...S2, bbox: SQUARE, start: '2024-10', end: '2024-11' };

  it('has no notice as long as it answers', async () => {
    serve(DAYS.map((day) => originalOn(day)));
    const { result } = await measure(ARGS);
    expect(result.rows.map(({ scene_id }) => scene_id)).toEqual(IDS);
    expect(result.rows).toMatchObject([{ median: 0.6 }, { median: 0.6 }]);
    expect(result).not.toHaveProperty('notice');
  });

  it.each<[work: string, fail: () => void]>([
    ['a search', () => network.on(PLANETARY, status(503))],
    ['a check', () => serve(DAYS.map((day) => originalOn(day, () => status(503))))],
    [
      'a read of bands',
      () => {
        const isRead = ({ assets }: AskedCrop) => assets.includes('B08');
        serve(DAYS.map((day) => originalOn(day, (crop) => isRead(crop) && status(503))));
      },
    ],
  ])('to %s is measured from the open files of the same passes, and says so', async (_, fail) => {
    fail();
    network.on(EARTH_SEARCH, earthSearchOf(...DAYS.map(copyOn)));
    const tile = {
      epsg: 32_630,
      origin: [718_000, 4_372_000],
      pixelM: 40,
      sizePx: 256,
      files: { SCL: 4, B04: 2000, B08: 5000 },
    } as const;
    network.on(
      FIRST_FILES,
      openTiles({ S2A_T30SYJ_20241026T105409_L2A: tile, S2A_T30SYJ_20241110T105409_L2A: tile }),
    );
    const { result, text } = await measure(ARGS);
    expect(result.rows.map(({ scene_id }) => scene_id)).toEqual(IDS);
    expect(result.rows).toMatchObject([{ median: 0.6 }, { median: 0.6 }]);
    expect(result).toMatchObject({
      complete: true,
      notice:
        'Planetary Computer did not answer, so the passes of 2024-10-26, 2024-11-10 were read from the Earth Search copy.',
    });
    expect(notInText({ result, text })).toEqual([]);
  });
});

it('several parts stand in one notice, with what to do next first', async () => {
  serve([landsat(5, '2011-07-10'), landsat(8, '2013-07-10'), landsat(8, '2021-07-10')], {
    tiles: [],
  });
  const { result, text } = await measure({
    every: 'year',
    measure: 'open_water',
    source: 'auto',
    start: '2011',
    end: '2021',
    max_points: 3,
  });
  expect(result.rows.map(({ period }) => period)).toEqual(['2011', '2013']);
  expect(result.notice).toBe(
    'This call covered 2011 to 2013. Call again with start 2014 for the rest. first_to_last covers this call alone. For the change over the whole series, pass its first and last scene_id to imagery_compare_dates as before and after, with change open_water. The surface water record holds nothing for this area, so water_record is left out. Each row is the clearest pass of its year, so rows come from different months. Set season, such as 7-8, to compare like with like. Rows mix Landsat 5 and Landsat 8 sensors, whose bands differ slightly.',
  );
  expect(notInText({ result, text })).toEqual([]);
});
