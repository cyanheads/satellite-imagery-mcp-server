/**
 * @fileoverview Tests of `imagery_compare_dates` with Sentinel-1: the orbit both sides share, and ground newly dark to radar.
 * @module tests/mcp-server/tools/definitions/compare-dates.radar.test
 */

import { describe, expect, it } from 'vitest';
import {
  compare,
  compareDays,
  network,
  radar,
  radarId,
  refused,
  serve,
  useComparison,
} from '../../../helpers/comparison.js';
import { status } from '../../../helpers/fake-network.js';
import { pixelAt } from '../../../helpers/jpeg.js';
import { SQUARE, STRIP } from '../../../helpers/painted-scenes.js';
import { decodePng } from '../../../helpers/png.js';
import { cropIn, PLANETARY_CROPS } from '../../../helpers/renderer.js';
import { notInText } from '../../../helpers/shown-in-text.js';

useComparison();

const RADAR = { view: 'radar' };
const [WEST, SOUTH, EAST, NORTH] = STRIP;

describe('two radar pictures', () => {
  it('come from the orbit with the fewest days between its passes', async () => {
    serve([
      radar('2024-10-28', 8),
      radar('2024-11-09', 8),
      radar('2024-10-26', 110),
      radar('2024-11-01', 110),
      radar('2024-10-27', 37, { outline: [WEST, SOUTH, WEST + (EAST - WEST) / 4, NORTH] }),
      // Touches the area with a sliver, which is no use to anyone.
      radar('2024-10-25', 103, { outline: [WEST, SOUTH, WEST + (EAST - WEST) / 400, NORTH] }),
    ]);
    const { pictures, result, text } = await compare(RADAR);
    expect(result).toMatchObject({
      before: {
        status: 'usable',
        scene: {
          scene_id: radarId('2024-10-26'),
          orbit_direction: 'descending',
          cloud_basis: 'not_affected',
        },
        image: { block: 1, view: 'radar' },
      },
      after: { status: 'usable', scene: { scene_id: radarId('2024-11-01') } },
      complete: true,
    });
    // The passes of other orbits come unread, and their outlines tell how much they cover.
    expect(result.before.runners_up).toEqual([
      {
        scene_id: radarId('2024-10-28', 8),
        date: '2024-10-28',
        covers_area_percent: 100,
        orbit_direction: 'descending',
      },
      {
        scene_id: radarId('2024-10-27', 37),
        date: '2024-10-27',
        covers_area_percent: 25,
        orbit_direction: 'descending',
      },
    ]);
    expect(result).not.toHaveProperty('notice');
    expect(pictures).toHaveLength(2);
    expect(notInText({ result, text })).toEqual([]);
  });

  it('come from the orbit nearest the days that were named', async () => {
    // Both orbits come back after 12 days, and the first one flies over before the days named.
    serve([
      radar('2024-10-16', 8),
      radar('2024-10-20', 110),
      radar('2024-10-28', 8),
      radar('2024-11-01', 110),
    ]);
    const { result, text } = await compareDays('2024-10-20', '2024-11-01', RADAR);
    expect(result.before.scene).toMatchObject({
      scene_id: radarId('2024-10-20'),
      days_from_request: 0,
    });
    expect(result.after.scene).toMatchObject({
      scene_id: radarId('2024-11-01'),
      days_from_request: 0,
    });
    expect(notInText({ result, text })).toEqual([]);
  });

  it('go to the next orbit when a pass of the first covers too little', async () => {
    serve([
      radar('2024-10-28', 8, { covers: 30 }),
      radar('2024-10-30', 8),
      radar('2024-10-20', 110),
      radar('2024-11-05', 110),
    ]);
    const { result } = await compare({ source: 's1' });
    expect(result.before.scene?.scene_id).toBe(radarId('2024-10-20'));
    expect(result.after.scene?.scene_id).toBe(radarId('2024-11-05'));
  });

  it('keeps failed checks from discarded orbits out of runners_up and discloses them beside a partial picture', async () => {
    serve([
      radar('2024-10-28', 8, { crops: () => status(400) }),
      radar('2024-10-25', 8, { covers: 25 }),
      radar('2024-10-30', 8),
      radar('2024-10-20', 110, { covers: 75 }),
      radar('2024-11-05', 110),
    ]);
    const { result, text } = await compare(RADAR);
    expect(result.before.scene?.scene_id).toBe(radarId('2024-10-20'));
    expect(result.before.runners_up.map((row) => row.scene_id)).toEqual([radarId('2024-10-25', 8)]);
    expect(result.complete).toBe(false);
    expect(result.notice).toContain('1 pass for before could not be checked');
    expect(text).toContain(result.notice);
  });

  it('come from the orbit that covers most when none covers the area', async () => {
    serve([
      radar('2024-10-28', 8, { covers: 25 }),
      radar('2024-10-30', 8),
      radar('2024-10-20', 110, { covers: 75 }),
      radar('2024-11-05', 110),
    ]);
    const { result } = await compare(RADAR);
    expect(result.before).toMatchObject({
      status: 'best_available',
      scene: { scene_id: radarId('2024-10-20'), covers_area_percent: 75 },
    });
    expect(result.notice).toBe(
      'The before picture covers 75% of the area. Pass its covers_bbox as bbox to compare that part alone.',
    );
  });

  it('keep the orbit of a pass that was named', async () => {
    serve([radar('2024-10-20', 110), radar('2024-10-30', 8), radar('2024-11-01', 110)]);
    const { result } = await compare({ before: 'sentinel‑1/s1a_20241020_r110' });
    expect(result.after.scene?.scene_id).toBe(radarId('2024-11-01'));
  });

  it('without a shared orbit are one, and the other side lists its passes', async () => {
    serve([radar('2024-10-20', 8), radar('2024-11-01', 110), radar('2024-12-20', 8)]);
    const { pictures, result, text } = await compare(RADAR);
    expect(result).toMatchObject({
      before: { status: 'none', runners_up: [{ scene_id: radarId('2024-10-20', 8) }] },
      after: { status: 'usable', image: { block: 1, role: 'after' } },
      complete: true,
      notice:
        'The sentinel-1 passes before and after are from different orbits, which see the ground from different sides, so none is shown for before. Raise search_days to reach an orbit that both sides share, or call imagery_get_image with a scene_id from runners_up.',
    });
    expect(pictures).toHaveLength(1);
    expect(notInText({ result, text })).toEqual([]);
    const wider = await compare({ ...RADAR, search_days: 60 });
    expect(wider.result.before.scene?.scene_id).toBe(radarId('2024-10-20', 8));
    expect(wider.result.after.scene?.scene_id).toBe(radarId('2024-12-20', 8));
  });

  it('without a shared orbit keep the pass that was named', async () => {
    serve([radar('2024-10-20', 8), radar('2024-11-01', 110)]);
    const { result } = await compare({ before: radarId('2024-10-20', 8) });
    expect(result.before.status).toBe('usable');
    expect(result.after).toMatchObject({
      status: 'none',
      runners_up: [{ scene_id: radarId('2024-11-01') }],
    });
    expect(result.notice).toContain('so none is shown for after.');
  });

  it('of two named orbits are refused', async () => {
    serve([radar('2024-10-20', 110), radar('2024-11-01', 8)]);
    const { data, message, text } = await refused({
      before: radarId('2024-10-20'),
      after: radarId('2024-11-01', 8),
    });
    expect(data.reason).toBe('sides_do_not_match');
    expect(message).toContain(radarId('2024-10-20'));
    expect(message).toContain(radarId('2024-11-01', 8));
    expect(text).toContain('take two IDs that end in the same R number');
  });

  it('of which one is gone from the service ask for another day, not for another orbit', async () => {
    serve([
      radar('2024-10-20', 110),
      radar('2024-11-01', 110, { crops: ({ format }) => format === 'jpg' && status(404) }),
      radar('2024-11-02', 8),
      radar('2024-11-13', 110),
    ]);
    const { result } = await compare(RADAR);
    expect(result.after).toMatchObject({
      status: 'not_finished',
      runners_up: [{ scene_id: radarId('2024-11-02', 8) }],
    });
    expect(result.complete).toBe(false);
    expect(result.notice).toBe(
      'The after picture was not made because the image service does not have it. Call again with before set to sentinel-1/S1A_20241020_R110 and after set to another day to go on from there.',
    );
    const next = await compareDays(radarId('2024-10-20'), '2024-11-13');
    expect(next.result.after.scene?.scene_id).toBe(radarId('2024-11-13'));
  });
});

describe('ground newly dark to radar', () => {
  const CHANGE = { bbox: SQUARE, change: 'new_water_radar' };
  /**
   * Power of -10 dB, and -19 dB where the ground went dark. The ratio of 1.25 lies at -12.5 dB, a power of 0.056, which is the mean of the two: an average over 50 m passes it where more than half of its circle is dark, and so at the edge of the strip itself.
   */
  const [BRIGHT, DARK] = [0.1, 0.0125];

  it('is counted outside permanent water, slopes, and ground without data', async () => {
    const has = (east: number) => east >= 10;
    serve(
      [
        radar('2024-10-20', 110, { paint: { vh: (east) => (has(east) ? BRIGHT : undefined) } }),
        radar('2024-11-01', 110, { paint: { vh: (east) => (east < 60 ? DARK : BRIGHT) } }),
      ],
      {
        waterMonths: (east) => (east < 90 ? 9 : 10),
        // Level ground, and a slope of 17.5% over the south fifth: 3.5 m up on every 20 m. Over 180 m that passes 8.7% from the foot of the slope on.
        elevation: (_, south) => Math.max(0, 3.5 * (south - 80)),
      },
    );
    const { pictures, result, text } = await compare({ ...CHANGE, size_px: 1024 });
    // No data on the west tenth and water on the east one. The slope is a fifth of the 80% between them.
    expect(result.change?.excluded).toEqual([
      { reason: 'no_data', percent: 10 },
      { reason: 'permanent_water', percent: 10 },
      { reason: 'steep_terrain', percent: 16 },
    ]);
    // Dark from 10% to 60% on the north four fifths: 40% of 4 square kilometers.
    expect(result.change).toMatchObject({
      status: 'measured',
      compared_percent: 64,
      changed_km2: 1.6,
      classes: [{ key: 'newly_dark', km2: 1.6, percent_of_compared: 62.5, counted: true }],
      image: { block: 3, width_px: 200, height_px: 200, m_per_px: 10, enlarged: false },
      method: {
        pixel_m: 10,
        scene_ids: [radarId('2024-10-20'), radarId('2024-11-01')],
        credits: [
          expect.stringContaining('Copernicus Sentinel data 2024'),
          expect.stringContaining('EC JRC/Google'),
          expect.stringContaining('Copernicus WorldDEM-30'),
        ],
      },
    });
    expect(result.notice).toBe(
      'The method could judge 64% of the area; changed_km2 covers that part alone. Left out: steep terrain 16%, no data 10%, permanent water 10%.',
    );
    expect(result.change?.method.caveat).not.toContain('elevation data');
    const map = decodePng(pictures[2] ?? new Uint8Array());
    const colors: [column: number, row: number, color: number[]][] = [
      [70, 80, [0x00, 0x72, 0xb2]],
      [190, 80, [0x56, 0xb4, 0xe9]],
      [100, 190, [0x7f, 0x55, 0x39]],
      [8, 80, [0x28, 0x28, 0x28]],
      // -10 dB of a stretch from -28 to -8 lies at 60 + 0.9 * 140 = 186, drawn in the shade 185.
      [150, 80, [185, 185, 185]],
    ];
    for (const [column, row, color] of colors) {
      expect(pixelAt(map, column, row), `${column}, ${row}`).toEqual(color);
    }
    expect(notInText({ result, text })).toEqual([]);

    // With size_px 100, the 200x200 radar change map reduces to 100x100 at 20 m/px while method.pixel_m and km² stay unchanged.
    const small = await compare({ ...CHANGE, size_px: 100 });
    expect(small.result.change).toMatchObject({
      changed_km2: 1.6,
      compared_percent: 64,
      method: { pixel_m: 10 },
      image: { block: 3, width_px: 100, height_px: 100, m_per_px: 20, enlarged: false },
    });
    expect(decodePng(small.pictures[2] ?? new Uint8Array())).toMatchObject({
      width: 100,
      height: 100,
    });
  });

  it('is judged without a slope test where the elevation is unknown, and says so', async () => {
    serve([radar('2024-10-20'), radar('2024-11-01')], {
      elevation: (east) => (east < 25 ? undefined : 100),
    });
    const { result } = await compare(CHANGE);
    expect(result.change).toMatchObject({ compared_percent: 100, changed_km2: 0 });
    expect(result.change?.method.caveat).toContain(
      '25% of the area has no elevation data and was judged without a slope test.',
    );
  });

  it('cannot be told on steep ground, and names the way to look', async () => {
    serve([radar('2024-10-20'), radar('2024-11-01')], { elevation: (east) => 4 * east });
    const { pictures, result, text } = await compare(CHANGE);
    expect(result.change).toMatchObject({ status: 'not_measured', reason: 'steep_terrain' });
    expect(result.notice).toBe(
      'Slopes over 5 degrees fill 100% of the area, and there radar cannot tell new water from terrain. Compare the two radar pictures, and call again with source sentinel-2, change none, and view left out for the first clear pass after the event.',
    );
    expect(pictures).toHaveLength(2);
    expect(notInText({ result, text })).toEqual([]);
  });

  it('cannot be told over permanent water', async () => {
    serve([radar('2024-10-20'), radar('2024-11-01')], { waterMonths: 12 });
    const { result } = await compare(CHANGE);
    expect(result.change?.reason).toBe('no_common_clear_ground');
    expect(result.notice).toBe(
      'Only 0% of the area could be judged on both dates, so no change was measured. Left out: permanent water 100%.',
    );
  });

  it('shows radar whatever the view, and reads VH on both dates', async () => {
    serve([radar('2024-10-20'), radar('2024-11-01')]);
    const { result } = await compare({ ...CHANGE, view: 'natural' });
    expect(result.before.image?.view).toBe('radar');
    const bands = network
      .sentTo(PLANETARY_CROPS)
      .map(cropIn)
      .filter(({ assets, format }) => format !== 'jpg' && assets.join() === 'vh');
    expect(new Set(bands.flatMap(({ items }) => items)).size).toBe(2);
  });
});
