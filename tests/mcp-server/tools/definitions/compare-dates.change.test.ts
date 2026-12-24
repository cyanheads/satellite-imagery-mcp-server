/**
 * @fileoverview Tests of the change that `imagery_compare_dates` measures from Sentinel-2 and Landsat. The ground is painted in strips of a square of 2.00 km, so 1% of the area is 0.04 square kilometers and every figure is worked out by hand.
 * @module tests/mcp-server/tools/definitions/compare-dates.change.test
 */

import { describe, expect, it } from 'vitest';
import {
  type Compared,
  compare,
  compareDays,
  landsat,
  s2Id,
  sentinel2,
  serve,
  useComparison,
} from '../../../helpers/comparison.js';
import { decodeJpeg, pixelAt } from '../../../helpers/jpeg.js';
import { type Paint, SQUARE } from '../../../helpers/painted-scenes.js';
import { notInText } from '../../../helpers/shown-in-text.js';

useComparison();

const ON_SQUARE = { bbox: SQUARE, source: 'sentinel-2' };
const BEFORE = '2024-10-26';
const AFTER = '2024-11-10';

/** Reflectance as Sentinel-2 files store it since processing baseline 04.00, and as Landsat files do. */
const stored = (reflectance: number) => Math.round(reflectance * 10_000 + 1000);
const storedByLandsat = (reflectance: number) => Math.round((reflectance + 0.2) / 0.000_027_5);

/** Values from west to east: each holds up to the percent in front of it. */
const strips =
  (...steps: readonly (readonly [until: number, value: number])[]): Paint =>
  (east) =>
    steps.find(([until]) => east < until)?.[1];

const classesOf = ({ change }: Compared) =>
  Object.fromEntries(change?.classes.map(({ key, km2 }) => [key, km2]) ?? []);
const leftOutOf = ({ change }: Compared) =>
  Object.fromEntries(change?.excluded.map(({ percent, reason }) => [reason, percent]) ?? []);
const totalPercent = ({ change }: Compared) =>
  (change?.excluded ?? []).reduce(
    (sum, { percent }) => sum + percent,
    change?.compared_percent ?? 0,
  );

/** The color of the map at a place of the square, in percent from the west and north edges. */
function colorAt(map: Uint8Array | undefined, east: number, south: number): string {
  const picture = decodeJpeg(map ?? new Uint8Array());
  const at = (percent: number, size: number) => Math.floor((percent * size) / 100);
  return `#${pixelAt(picture, at(east, picture.width), at(south, picture.height))
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`;
}
/** Colors a JPEG file holds within a few steps of the ones painted. */
function expectColor(found: string, painted: string): void {
  const partsOf = (color: string) =>
    [1, 3, 5].map((start) => Number.parseInt(color.slice(start, start + 2), 16));
  const [first, second] = [partsOf(found), partsOf(painted)];
  const farthest = Math.max(...first.map((value, index) => Math.abs(value - (second[index] ?? 0))));
  expect(farthest, `${found} is painted ${painted}`).toBeLessThanOrEqual(12);
}

/** Stands first in the notice of a burned area whose pass after was picked from the event of 2024-10-29. */
const MAY_BURN_ON =
  'The pass after is from 2024-11-10, 12 days after event_date, and ground that burned later is not in changed_km2. If the fire went on, call again with after set to a day once it was out.';

describe('burned_area', () => {
  // Burn ratio before: 0.6. Its drop from west to east: none to 20%, 0.2 to 30%, 0.4 to 50%, 0.6 to 60%, 0.8 from there on.
  const before = sentinel2(BEFORE, {
    paint: {
      B8A: stored(0.4),
      B12: stored(0.1),
      SCL: (east) => (east < 90 ? 4 : 6),
    },
  });
  const after = sentinel2(AFTER, {
    paint: {
      B8A: strips(
        [20, stored(0.4)],
        [30, stored(0.35)],
        [50, stored(0.3)],
        [60, stored(0.25)],
        [100, stored(0.2)],
      ),
      B12: strips(
        [20, stored(0.1)],
        [30, stored(0.15)],
        [50, stored(0.2)],
        [60, stored(0.25)],
        [100, stored(0.3)],
      ),
      // Cloud over the north tenth and snow over the south one.
      SCL: (_, south) => {
        if (south < 10) return 9;
        return south < 90 ? 4 : 11;
      },
    },
  });

  it('is counted by severity over ground clear on both dates, beside what is left out', async () => {
    serve([before, after]);
    const { pictures, result, text } = await compare({ ...ON_SQUARE, change: 'burned_area' });
    // Left out: the cloud, 10%. Of the other 90%, a tenth was water before: 9%. Snow is the south tenth of the ground west of it: 9%.
    expect(leftOutOf(result)).toEqual({ cloud: 10, no_data: 0, water: 9, snow: 9 });
    expect(result.change?.compared_percent).toBe(72);
    // A strip of 10% holds 8% of the area outside cloud and snow: 0.32 square kilometers.
    expect(classesOf(result)).toEqual({
      low: 0.32,
      moderate_low: 0.64,
      moderate_high: 0.32,
      high: 0.96,
    });
    expect(result.change).toMatchObject({
      kind: 'burned_area',
      status: 'measured',
      changed_km2: 1.92,
      classes: [
        { key: 'low', counted: false, percent_of_compared: 11.1 },
        { counted: true, percent_of_compared: 22.2 },
        { counted: true, percent_of_compared: 11.1 },
        { key: 'high', counted: true, percent_of_compared: 33.3, color: '#A50026' },
      ],
      image: { block: 3, role: 'change_map', width_px: 100, height_px: 100, m_per_px: 20 },
      method: { pixel_m: 20, scene_ids: [s2Id(BEFORE), s2Id(AFTER)] },
    });
    expect(result.change?.method.formula).toContain('dNBR = NBR before - NBR after');
    expect(result.change?.method.formula).toContain('B8A');
    expect(result.change?.method.threshold).toContain('0.27');
    expect(result.change?.method.credits).toEqual([
      'Contains modified Copernicus Sentinel data 2024',
    ]);
    expect(result).toMatchObject({ complete: true, notice: MAY_BURN_ON });
    expect(pictures).toHaveLength(3);
    expect(notInText({ result, text })).toEqual([]);
  });

  it('says that a fire can have burned on, also months later, unless the caller chose the pass after', async () => {
    serve([before, after]);
    const named = await compare({ ...ON_SQUARE, after: AFTER, change: 'burned_area' });
    expect(named.result.after.scene?.scene_id).toBe(s2Id(AFTER));
    expect(named.result).not.toHaveProperty('notice');
    serve([before, sentinel2('2025-01-10')]);
    const late = await compare({ ...ON_SQUARE, change: 'burned_area', search_days: 100 });
    expect(late.result.notice).toBe(
      'The pass after is from 2025-01-10, 73 days after event_date, and ground that burned later is not in changed_km2. If the fire went on, call again with after set to a day once it was out. The passes are 76 days apart in the calendar year, so seasonal change is part of the result.',
    );
  });

  it('is drawn in the colors of its legend', async () => {
    serve([before, after]);
    const { pictures, result } = await compare({ ...ON_SQUARE, change: 'burned_area' });
    const legend = Object.fromEntries(
      result.change?.image?.legend.map(({ color, label }) => [label, color]) ?? [],
    );
    expect(legend).toEqual({
      'low burn severity': '#FEE08B',
      'moderate to low burn severity': '#FDAE61',
      'moderate to high burn severity': '#F46D43',
      'high burn severity': '#A50026',
      'cloud, haze, or shadow': '#282828',
      'water, not judged': '#56B4E9',
      'snow or ice, not judged': '#A8EBFF',
    });
    const map = pictures[2];
    const places = [
      [25, 50, 'low burn severity'],
      [40, 50, 'moderate to low burn severity'],
      [55, 50, 'moderate to high burn severity'],
      [75, 50, 'high burn severity'],
      [50, 5, 'cloud, haze, or shadow'],
      [95, 50, 'water, not judged'],
      [50, 95, 'snow or ice, not judged'],
    ] as const;
    for (const [east, south, label] of places) {
      expectColor(colorAt(map, east, south), legend[label] ?? '');
    }
    // Unburned ground is near infrared in gray: 0.4 of a stretch to 0.5 lies at 60 + 0.8 * 140 = 172.
    expectColor(colorAt(map, 10, 50), '#ACACAC');
  });

  it('is measured from Landsat with its own bands and scale', async () => {
    const scene = (day: string, east: Paint) =>
      landsat(day, { paint: { nir08: storedByLandsat(0.4), swir22: east } });
    serve([
      scene('2024-10-20', storedByLandsat(0.1)),
      // The east half drops from 0.6 to 0: 66 columns of 30 m hold it whole.
      scene('2024-11-05', strips([50, storedByLandsat(0.1)], [100, storedByLandsat(0.4)])),
    ]);
    const { result } = await compare({
      bbox: SQUARE,
      source: 'landsat',
      change: 'burned_area',
    });
    expect(result.change).toMatchObject({
      changed_km2: 2,
      compared_percent: 100,
      method: { pixel_m: 30.3 },
    });
    expect(classesOf(result)).toMatchObject({ moderate_high: 2, high: 0 });
    expect(result.change?.method.formula).toContain('nir08');
  });

  it('keeps measurements and 1024+ change maps identical for default, blank, 2048, and clamped size_px', async () => {
    serve([before, after]);
    const base = await compare({ ...ON_SQUARE, change: 'burned_area', size_px: 1024 });
    const blank = await compare({ ...ON_SQUARE, change: 'burned_area', size_px: '' });
    const omitted = await compare({ ...ON_SQUARE, change: 'burned_area', size_px: undefined });
    const large = await compare({ ...ON_SQUARE, change: 'burned_area', size_px: 2048 });
    const clamped = await compare({ ...ON_SQUARE, change: 'burned_area', size_px: 3000 });
    for (const run of [base, blank, omitted, large, clamped]) {
      expect(run.result.change).toMatchObject({
        changed_km2: 1.92,
        compared_percent: 72,
        method: { pixel_m: 20 },
        image: { width_px: 100, height_px: 100, m_per_px: 20, enlarged: false },
      });
    }
    expect(blank.result).toEqual(base.result);
    expect(omitted.result).toEqual(base.result);
    expect(clamped.result.notice).toContain(
      'size_px was lowered from 3000 to 2048, the largest value accepted.',
    );
  });

  it('downsamples the change map when size_px is smaller than the measurement grid, without changing the figures', async () => {
    serve([before, after]);
    const full = await compare({ ...ON_SQUARE, change: 'burned_area', size_px: 1024 });
    const small = await compare({ ...ON_SQUARE, change: 'burned_area', size_px: 64 });
    expect(small.result.change).toMatchObject({
      changed_km2: full.result.change?.changed_km2,
      compared_percent: full.result.change?.compared_percent,
      classes: full.result.change?.classes,
      excluded: full.result.change?.excluded,
      method: { pixel_m: 20 },
      image: {
        block: 3,
        role: 'change_map',
        width_px: 64,
        height_px: 64,
        m_per_px: 31.3,
        enlarged: false,
      },
    });
    const decoded = decodeJpeg(small.pictures[2] ?? new Uint8Array());
    expect({ width: decoded.width, height: decoded.height }).toEqual({ width: 64, height: 64 });
    expectColor(colorAt(small.pictures[2], 75, 50), '#A50026');
    expectColor(colorAt(small.pictures[2], 10, 50), '#ACACAC');
    expect(notInText({ result: small.result, text: small.text })).toEqual([]);
  });
});

describe('vegetation', () => {
  // The index before is 0.6. After it is 0.4 up to 60%, 0.8 up to 80%, and 0.6 from there on.
  const red = strips([60, stored(0.15)], [80, stored(0.05)], [100, stored(0.1)]);
  const nir = strips([60, stored(0.35)], [80, stored(0.45)], [100, stored(0.4)]);
  const green = (day: string, classes?: Paint) =>
    sentinel2(day, {
      paint: { B08: stored(0.4), B04: stored(0.1), ...(classes && { SCL: classes }) },
    });

  it('is lost and gained from a step of 0.2 on, with the median of both dates', async () => {
    serve([
      // The south quarter is water on both dates, and the north quarter was water before alone.
      green('2024-08-20', (_, south) => (south < 25 || south >= 75 ? 6 : 4)),
      sentinel2(AFTER, { paint: { B08: nir, B04: red, SCL: (_, south) => (south < 75 ? 4 : 6) } }),
    ]);
    const { result, text } = await compareDays('2024-08', '2024-11', {
      ...ON_SQUARE,
      change: 'vegetation',
    });
    expect(leftOutOf(result)).toEqual({ cloud: 0, no_data: 0, water: 25, snow: 0 });
    // 60% and 20% of the three quarters that are left.
    expect(classesOf(result)).toEqual({ loss: 1.8, gain: 0.6 });
    expect(result.change).toMatchObject({ changed_km2: 2.4, compared_percent: 75 });
    expect(result.change?.before_median).toBeCloseTo(0.6, 2);
    expect(result.change?.after_median).toBeCloseTo(0.4, 2);
    // From 20 August to 10 November.
    expect(result.notice).toBe(
      'The passes are 82 days apart in the calendar year, so seasonal change is part of the result.',
    );
    expect(notInText({ result, text })).toEqual([]);
  });

  it.each([
    ['like-season across years', '2025-07-02', '2026-07-07', undefined],
    ['wraparound across New Year', '2024-12-28', '2025-01-02', undefined],
    ['wraparound across multiple years', '2022-12-28', '2026-01-02', undefined],
    ['60 days in a non-leap year', '2025-02-28', '2025-04-29', undefined],
    ['61 days in a non-leap year', '2025-02-28', '2025-04-30', 61],
    ['60 days in a leap year', '2024-02-28', '2024-04-28', undefined],
    ['61 days in a leap year', '2024-02-28', '2024-04-29', 61],
    ['leap day to Feb 28 next year', '2024-02-29', '2025-02-28', undefined],
    ['leap day to Mar 1 two years later', '2024-02-29', '2026-03-01', undefined],
    ['two leap days four years apart', '2020-02-29', '2024-02-29', undefined],
    ['opposite seasons across years', '2024-07-01', '2026-01-01', 181],
  ])(
    'measures seasonal distance in the calendar year: %s',
    async (_, first, second, expectedDays) => {
      serve([green(first), green(second)]);
      const { result, text } = await compareDays(s2Id(first), s2Id(second), {
        ...ON_SQUARE,
        change: 'vegetation',
      });
      if (expectedDays === undefined) {
        expect(result).not.toHaveProperty('notice');
      } else {
        expect(result.notice).toBe(
          `The passes are ${expectedDays} days apart in the calendar year, so seasonal change is part of the result.`,
        );
      }
      expect(notInText({ result, text })).toEqual([]);
    },
  );

  it('counts and colors a geometry alone', async () => {
    const lost = sentinel2(AFTER, { paint: { B08: stored(0.2), B04: stored(0.2) } });
    serve([green(BEFORE), lost]);
    const [west, south, east, north] = SQUARE;
    const [middle, half] = [(west + east) / 2, (south + north) / 2];
    // The square without its north east quarter.
    const ring = [
      [west, south],
      [east, south],
      [east, half],
      [middle, half],
      [middle, north],
      [west, north],
      [west, south],
    ];
    const { pictures, result, text } = await compare({
      ...ON_SQUARE,
      bbox: undefined,
      geometry: { type: 'Polygon', coordinates: [ring] },
      change: 'vegetation',
    });
    expect(result.area).toMatchObject({ resolved_from: 'geometry', area_km2: 3 });
    expect(result.change).toMatchObject({ changed_km2: 3, compared_percent: 100 });
    const map = pictures[2];
    expectColor(colorAt(map, 25, 25), '#D55E00');
    expectColor(colorAt(map, 75, 75), '#D55E00');
    // 0.2 of a stretch to 0.5 lies at 60 + 0.4 * 140 = 116.
    expectColor(colorAt(map, 75, 25), '#747474');
    expect(notInText({ result, text })).toEqual([]);

    // Reduced map with geometry keeps figures and method.pixel_m on the 200x200 measurement grid.
    const small = await compare({
      ...ON_SQUARE,
      bbox: undefined,
      geometry: { type: 'Polygon', coordinates: [ring] },
      change: 'vegetation',
      size_px: 64,
    });
    expect(small.result.change).toMatchObject({
      changed_km2: 3,
      compared_percent: 100,
      method: { pixel_m: 10 },
      image: { width_px: 64, height_px: 64, m_per_px: 31.3, enlarged: false },
    });
    expectColor(colorAt(small.pictures[2], 25, 25), '#D55E00');
    expectColor(colorAt(small.pictures[2], 75, 25), '#747474');
  });

  it('of a geometry thinner than a pixel is counted over the box around it, and says so', async () => {
    const lost = sentinel2(AFTER, { paint: { B08: stored(0.2), B04: stored(0.2) } });
    serve([green(BEFORE), lost]);
    // 4 m wide and 1.5 km long. Its box is padded to 100 m, where the columns of 10 m meet in its middle.
    const [west, east] = [-0.41502, -0.414974];
    const ring = [
      [west, 39.412],
      [east, 39.412],
      [east, 39.4255],
      [west, 39.4255],
      [west, 39.412],
    ];
    const { result } = await compare({
      ...ON_SQUARE,
      bbox: undefined,
      geometry: { type: 'Polygon', coordinates: [ring] },
      change: 'vegetation',
    });
    expect(result.change).toMatchObject({ status: 'measured', changed_km2: 0.15 });
    expect(result.notice).toContain(
      'The geometry is narrower than one measured pixel, so the figures cover the box around it.',
    );
  });
});

describe('open_water', () => {
  const WATER = [stored(0.1), stored(0.02)] as const;
  const LAND = [stored(0.08), stored(0.2)] as const;
  /** Bright in green and dark in shortwave infrared, as salt crust and shallow sand are. */
  const BRIGHT = [stored(0.3), stored(0.1)] as const;
  const bands = (...steps: readonly (readonly [number, readonly [number, number]])[]) => ({
    B03: strips(...steps.map(([until, [green]]) => [until, green] as const)),
    B11: strips(...steps.map(([until, [, shortwave]]) => [until, shortwave] as const)),
    B8A: stored(0.3),
  });

  it('is gained, lost, and kept, where bright ground is water only if its class says so', async () => {
    serve([
      sentinel2(BEFORE, {
        paint: { ...bands([20, WATER], [100, LAND]), SCL: strips([90, 4], [100, 10]) },
      }),
      sentinel2(AFTER, {
        paint: {
          ...bands([10, LAND], [50, WATER], [60, LAND], [80, BRIGHT], [100, LAND]),
          // From 60% to 70% the class is bare ground, from 70% to 80% water, and then snow.
          SCL: strips([60, 4], [70, 5], [80, 6], [90, 11], [100, 4]),
        },
      }),
    ]);
    const { pictures, result, text } = await compare({ ...ON_SQUARE, change: 'open_water' });
    expect(leftOutOf(result)).toEqual({ cloud: 10, no_data: 0, snow: 10 });
    // Gained: 20% to 50%, and the bright ground its class calls water. Each strip of 10% is 0.4 square kilometers.
    expect(classesOf(result)).toEqual({ gained: 1.6, lost: 0.4, both: 0.4 });
    expect(result.change).toMatchObject({
      changed_km2: 2,
      compared_percent: 80,
      before_km2: 0.8,
      after_km2: 2,
    });
    expect(result.change).not.toHaveProperty('before_median');
    expect(result).not.toHaveProperty('notice');
    const map = pictures[2];
    expectColor(colorAt(map, 5, 50), '#D55E00');
    expectColor(colorAt(map, 15, 50), '#56B4E9');
    expectColor(colorAt(map, 35, 50), '#0072B2');
    expectColor(colorAt(map, 75, 50), '#0072B2');
    expectColor(colorAt(map, 85, 50), '#A8EBFF');
    // Bright ground without water shows the backdrop: 60 + 0.6 * 140 = 144.
    expectColor(colorAt(map, 65, 50), '#909090');
    expect(notInText({ result, text })).toEqual([]);
  });

  it('covers the ground both passes show, and says how much was left out', async () => {
    serve([
      sentinel2(BEFORE, {
        paint: {
          ...bands([100, LAND]),
          SCL: (_, south) => {
            if (south < 15) return 3;
            return south < 95 ? 4 : 11;
          },
        },
      }),
      sentinel2(AFTER, {
        paint: { ...bands([100, WATER]), SCL: strips([80, 4], [98, 9]) },
      }),
    ]);
    const { result } = await compare({ ...ON_SQUARE, change: 'open_water' });
    // Shadow over 15% before and cloud over 18% of the rest after: 15 + 0.85 * 18. No data on 2%: 0.85 * 2. Snow before on 5% of the 80% left.
    expect(leftOutOf(result)).toEqual({ cloud: 30.3, no_data: 1.7, snow: 4 });
    expect(result.change).toMatchObject({ compared_percent: 64, changed_km2: 2.56 });
    expect(result.notice).toBe(
      'The method could judge 64% of the area; changed_km2 covers that part alone. Left out: cloud 30.3%, snow 4%, no data 1.7%.',
    );
    expect(totalPercent(result)).toBeCloseTo(100, 6);
  });

  it('gives no seasonal notice even when passes are over 60 calendar days apart', async () => {
    serve([
      sentinel2('2024-03-01', { paint: bands([100, LAND]) }),
      sentinel2('2024-07-01', { paint: bands([100, WATER]) }),
    ]);
    const { result } = await compareDays(s2Id('2024-03-01'), s2Id('2024-07-01'), {
      ...ON_SQUARE,
      change: 'open_water',
    });
    expect(result.change?.status).toBe('measured');
    expect(result).not.toHaveProperty('notice');
  });
});

describe('the passes a change is measured from', () => {
  /** Haze up to a percent of the area, from the west. */
  const hazy = (until: number) => ({ paint: { SCL: strips([until, 10], [100, 4]) } });

  it('are judged by all the ground they hide, and pictures by cloud alone', async () => {
    serve([sentinel2(BEFORE, hazy(80)), sentinel2('2024-10-21'), sentinel2(AFTER)]);
    const { result, text } = await compare({ ...ON_SQUARE, change: 'vegetation' });
    expect(result.before).toMatchObject({
      status: 'usable',
      scene: { scene_id: s2Id('2024-10-21') },
      runners_up: [{ scene_id: s2Id(BEFORE), area_cloud_percent: 0, area_clear_percent: 20 }],
    });
    expect(result.change?.compared_percent).toBe(100);
    expect(notInText({ result, text })).toEqual([]);
    expect((await compare(ON_SQUARE)).result.before.scene?.scene_id).toBe(s2Id(BEFORE));
  });

  it('are named with what hides the ground when none is clear enough', async () => {
    serve([sentinel2(BEFORE, hazy(80)), sentinel2(AFTER)]);
    const { result } = await compare({ ...ON_SQUARE, change: 'vegetation' });
    expect(result.before.status).toBe('best_available');
    expect(result.notice).toContain(
      'The before picture has 80% cloud, haze, or shadow over the area. Raise search_days.',
    );
  });

  it('come with the name of a clearer one that would show more ground', async () => {
    serve([sentinel2(BEFORE), sentinel2(AFTER, hazy(15)), sentinel2('2024-11-15')]);
    const { result } = await compare({ ...ON_SQUARE, change: 'burned_area' });
    expect(result.after).toMatchObject({ status: 'usable', scene: { scene_id: s2Id(AFTER) } });
    expect(result.after.scene?.area_clear_percent).toBeCloseTo(85, 0);
    expect(result.notice).toBe(
      `${MAY_BURN_ON} The after pass is clear over ${result.after.scene?.area_clear_percent}% of the area, and ${s2Id('2024-11-15')} of 2024-11-15 over 100%. Pass that as after to judge more of the ground.`,
    );
    const next = await compare({
      ...ON_SQUARE,
      after: s2Id('2024-11-15'),
      change: 'burned_area',
    });
    expect(next.result.change?.compared_percent).toBe(100);
    expect(next.result).not.toHaveProperty('notice');
  });
});

describe('ground the source could not classify', () => {
  /** Class 7 up to a percent of the area, from the west. */
  const unclassified = (until: number) => ({ paint: { SCL: strips([until, 7], [100, 4]) } });

  it('counts as clear, and is named when it fills a tenth of a side', async () => {
    serve([sentinel2(BEFORE), sentinel2(AFTER, unclassified(20))]);
    const { result, text } = await compare({ ...ON_SQUARE, change: 'burned_area' });
    const { area_clear_percent, area_unclassified_percent } = result.after.scene ?? {};
    expect(area_clear_percent).toBe(100);
    expect(area_unclassified_percent).toBeCloseTo(20, 0);
    expect(result.before.scene).not.toHaveProperty('area_unclassified_percent');
    expect(result.change?.compared_percent).toBe(100);
    expect(result.notice).toBe(
      `${MAY_BURN_ON} sentinel-2 could not classify ${area_unclassified_percent}% of the after pass, and that ground was measured as clear. It is often the edge of cloud, burned ground, or coastal water; the after picture shows which.`,
    );
    expect(notInText({ result, text })).toEqual([]);
  });

  it('gets no notice below that, nor without a change', async () => {
    serve([sentinel2(BEFORE), sentinel2(AFTER, unclassified(5))]);
    const { result } = await compare({ ...ON_SQUARE, change: 'burned_area' });
    expect(result.after.scene?.area_unclassified_percent).toBeCloseTo(5, 0);
    expect(result.notice).toBe(MAY_BURN_ON);
    serve([sentinel2(BEFORE), sentinel2(AFTER, unclassified(60))]);
    expect((await compare(ON_SQUARE)).result).not.toHaveProperty('notice');
  });
});

describe('a change without figures', () => {
  it('says what hid the ground, and which passes to try', async () => {
    serve([sentinel2(BEFORE, { cloud: 100 }), sentinel2('2024-10-21'), sentinel2(AFTER)]);
    const { pictures, result, text } = await compare({
      ...ON_SQUARE,
      before: s2Id(BEFORE),
      change: 'vegetation',
    });
    expect(result.change).toMatchObject({
      status: 'not_measured',
      reason: 'no_common_clear_ground',
      compared_percent: 0,
      classes: [],
    });
    expect(leftOutOf(result)).toMatchObject({ cloud: 100 });
    expect(result.change).not.toHaveProperty('changed_km2');
    expect(result.change).not.toHaveProperty('image');
    expect(pictures).toHaveLength(2);
    expect(result.complete).toBe(true);
    expect(result.notice).toContain(
      'Only 0% of the area could be judged on both dates, so no change was measured. Left out: cloud 100%. Pass clearer passes from runners_up as before or after, or raise search_days.',
    );
    expect(notInText({ result, text })).toEqual([]);
  });

  it('for want of a side keeps the picture of the other', async () => {
    serve([sentinel2(BEFORE)]);
    const { pictures, result, text } = await compare({ ...ON_SQUARE, change: 'open_water' });
    expect(result.change).toMatchObject({
      status: 'not_measured',
      reason: 'side_missing',
      excluded: [],
      classes: [],
      method: { pixel_m: 20, scene_ids: [s2Id(BEFORE)] },
    });
    expect(result.before.image?.block).toBe(1);
    expect(pictures).toHaveLength(1);
    expect(result.complete).toBe(true);
    expect(notInText({ result, text })).toEqual([]);
  });

  it('names radar as the way through cloud for open water alone', async () => {
    serve([sentinel2(BEFORE, { cloud: 60 }), sentinel2(AFTER)]);
    const args = { bbox: SQUARE, before: s2Id(BEFORE), after: s2Id(AFTER) };
    expect((await compare({ ...args, change: 'open_water' })).result.notice).toContain(
      'or set change to new_water_radar, which works through cloud.',
    );
    expect((await compare({ ...args, change: 'vegetation' })).result.notice).not.toContain('radar');
  });
});
