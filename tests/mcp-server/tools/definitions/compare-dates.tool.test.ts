/**
 * @fileoverview Tests of `imagery_compare_dates` as a client calls it: which two passes it shows, what it says about them, and how it refuses. Radar, changes, and unfinished work have files of their own.
 * @module tests/mcp-server/tools/definitions/compare-dates.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it, vi } from 'vitest';
import { compareDatesTool } from '@/mcp-server/tools/definitions/compare-dates.tool.js';
import { disposeServices, initServices } from '@/services/init-services.js';
import { catalogOf, HOT, type Item, PLANETARY } from '../../../helpers/catalog.js';
import {
  compare,
  compareDays,
  compareSlowly,
  landsat,
  landsatId,
  maxar,
  network,
  planet,
  refused,
  s2Id,
  sentinel2,
  serve,
  useComparison,
  vantor,
} from '../../../helpers/comparison.js';
import {
  documentsOf,
  MAXAR_FILES,
  MAXAR_URL,
  recordedCatalogs,
} from '../../../helpers/disasters.js';
import {
  EARTH_SEARCH,
  earthItem,
  earthSearchOf,
  FIRST_FILES,
} from '../../../helpers/earth-search.js';
import { silent, status } from '../../../helpers/fake-network.js';
import { GEOCODER, recordedPlace } from '../../../helpers/geocoder.js';
import { openTiles } from '../../../helpers/open-tiles.js';
import { painted, pictureOf, SQUARE, STRIP } from '../../../helpers/painted-scenes.js';
import { type AskedCrop, HOT_CROPS } from '../../../helpers/renderer.js';
import {
  fillRasterSlots,
  SHARED_REASONS,
  withStrictLimits,
  workingArgs,
} from '../../../helpers/shared-reasons.js';
import { notInText } from '../../../helpers/shown-in-text.js';
import { failingCall } from '../../../helpers/tool-call.js';

useComparison();

const S2 = { source: 'sentinel-2' };
/** Passes around the event of 2024-10-29: clear, cloudy, the event, cloudy, clear. */
const AROUND = [
  sentinel2('2024-10-21', { cloud: 100 }),
  sentinel2('2024-10-26', { sceneCloud: 20.9 }),
  sentinel2('2024-10-31', { cloud: 100 }),
  sentinel2('2024-11-10'),
];
const [, clearBefore = AROUND[0], , clearAfter = AROUND[0]] = AROUND;

describe('two pictures around an event', () => {
  it.each([0, 40])(
    'keeps the other side and excludes failed damage checks from runners-up beside %i%% cover',
    async (covers) => {
      serve([
        sentinel2('2024-10-21', { covers }),
        sentinel2('2024-10-26', { crops: ({ assets }) => assets.includes('B04') && status(400) }),
        sentinel2('2024-11-10'),
      ]);
      const { result, text } = await compare(S2);
      expect(result).toMatchObject({
        complete: false,
        before: { status: covers === 0 ? 'none' : 'best_available', runners_up: [] },
        after: { status: 'usable', image: { role: 'after' } },
      });
      expect(result.notice).toContain('1 pass for before could not be checked');
      expect(result.notice).not.toContain('No sentinel-2 pass');
      expect(text).toContain(result.notice);
    },
  );

  it('are the last usable pass before it and the first after it, on one grid', async () => {
    serve(AROUND);
    const { pictures, result, text } = await compare(S2);
    expect(result).toMatchObject({
      area: { resolved_from: 'bbox', width_km: 2.6, height_km: 0.11, area_km2: 0.29 },
      event_date: '2024-10-29',
      before: {
        status: 'usable',
        scene: {
          scene_id: s2Id('2024-10-26'),
          taken_at: '2024-10-26T10:51:09Z',
          days_from_request: -3,
          area_cloud_percent: 0,
          scene_cloud_percent: 20.9,
        },
        image: { block: 1, role: 'before', view: 'natural', width_px: 100, height_px: 4 },
        runners_up: [
          {
            scene_id: s2Id('2024-10-21'),
            date: '2024-10-21',
            area_cloud_percent: 100,
            covers_area_percent: 100,
          },
        ],
      },
      after: {
        status: 'usable',
        scene: { scene_id: s2Id('2024-11-10'), days_from_request: 12 },
        image: { block: 2, role: 'after', m_per_px: 25.8 },
        runners_up: [{ scene_id: s2Id('2024-10-31') }],
      },
      complete: true,
    });
    expect(result).not.toHaveProperty('change');
    expect(result).not.toHaveProperty('notice');
    expect(pictures).toEqual([clearBefore, clearAfter].map((scene) => scene && pictureOf(scene)));
    expect(notInText({ result, text })).toEqual([]);
  });

  it('lie outside the whole month when the event is a month', async () => {
    serve([...AROUND, sentinel2('2024-09-20')]);
    const { result } = await compare({ ...S2, event_date: '2024/10' });
    expect(result).toMatchObject({
      event_date: '2024-10',
      before: { scene: { scene_id: s2Id('2024-09-20'), days_from_request: -11 } },
      after: { scene: { scene_id: s2Id('2024-11-10'), days_from_request: 10 } },
    });
  });

  it('leave the event day out, also for a side that names it', async () => {
    serve([...AROUND, sentinel2('2024-10-29')]);
    const { result } = await compare({ ...S2, after: '2024-10-29' });
    expect(result.after.scene?.scene_id).toBe(s2Id('2024-11-10'));
    expect((await compare({ after: s2Id('2024-10-29') })).result.after.scene?.scene_id).toBe(
      s2Id('2024-10-29'),
    );
  });

  it('of a month are searched for a side that names a day inside it', async () => {
    serve([sentinel2('2024-09-28'), sentinel2('2024-11-10')]);
    const { result } = await compare({
      ...S2,
      event_date: '2024-10',
      before: '2024-10-15',
      search_days: 10,
    });
    expect(result.before.scene?.scene_id).toBe(s2Id('2024-09-28'));
  });
});

describe('a place too large for one picture', () => {
  it('is said to be cut to its center, once', async () => {
    serve([]);
    network.on(GEOCODER, recordedPlace('jamaica'));
    const island = { bbox: undefined, place: 'Jamaica', source: 'landsat' };
    for (const change of ['none', 'vegetation']) {
      const { result, text } = await compare({ ...island, change });
      expect(result.area.adjusted).toBe('cut_to_center');
      expect(result.notice?.split('40 km square around its center')).toHaveLength(2);
      expect(result.notice).toMatch(/^The place is over 110 km on a side/);
      expect(notInText({ result, text })).toEqual([]);
    }
  });
});

describe('sides given by dates', () => {
  it('take the nearest pass of a day, earlier or later', async () => {
    serve(AROUND);
    const { result } = await compareDays('2024-10-24', '2024-11-08', S2);
    expect(result.before.scene).toMatchObject({
      scene_id: s2Id('2024-10-26'),
      days_from_request: 2,
    });
    expect(result.after.scene).toMatchObject({
      scene_id: s2Id('2024-11-10'),
      days_from_request: 2,
    });
    expect(result).not.toHaveProperty('event_date');
  });

  it('take the pass of a period that is nearest the other side', async () => {
    serve([
      sentinel2('2024-09-06'),
      sentinel2('2024-09-21'),
      sentinel2('2024-11-10'),
      sentinel2('2024-11-25'),
    ]);
    const { result } = await compareDays('2024–09', '2024-11 to 2024-12', S2);
    expect(result.before.scene?.scene_id).toBe(s2Id('2024-09-21'));
    expect(result.after.scene?.scene_id).toBe(s2Id('2024-11-10'));
  });

  it('take the newest usable pass for latest', async () => {
    serve([...AROUND, sentinel2('2026-12-20'), sentinel2('2026-12-22', { cloud: 100 })]);
    const { result } = await compareDays('2024-10-26', 'latest', S2);
    expect(result.after.scene?.scene_id).toBe(s2Id('2026-12-20'));
    expect(result.after.scene).not.toHaveProperty('days_from_request');
  });
});

describe('sides given by scene IDs', () => {
  it('are those passes, whatever their cloud', async () => {
    serve(AROUND);
    const { result } = await compareDays(s2Id('2024-10-21'), s2Id('2024-11-10'));
    expect(result.before).toMatchObject({
      status: 'best_available',
      scene: { scene_id: s2Id('2024-10-21') },
      runners_up: [],
    });
    expect(result.notice).toBe(
      'The before picture has 100% cloud over the area. Call imagery_find_scenes for a clearer pass.',
    );
    expect(result.complete).toBe(true);
  });

  it('name the same passes with typographic dashes, without their source, or as product names', async () => {
    serve([...AROUND, landsat('2024-10-30')]);
    const pairs = [
      ['sentinel–2/S2B_20241026T105109_R051', 'S2B_20241110T105109_R051'],
      [
        'S2B_MSIL2A_20241026T105109_N0511_R051_T30SYJ_20241026T150453.SAFE',
        'S2/s2b_20241110t105109_r051',
      ],
    ] as const;
    for (const [before, after] of pairs) {
      const { result } = await compareDays(before, after);
      expect(result.before.scene?.scene_id).toBe(s2Id('2024-10-26'));
      expect(result.after.scene?.scene_id).toBe(s2Id('2024-11-10'));
    }
    const { result } = await compare({ after: 'LC08_L2SP_198033_20241030_20241105_02_T1' });
    expect(result.after.scene?.scene_id).toBe(landsatId('2024-10-30'));
  });

  it('set the source of the other side, and end its window', async () => {
    serve([
      ...AROUND,
      landsat('2024-10-20'),
      landsat('2024-10-28'),
      maxar('2024-10-19', 'A'.repeat(16)),
    ]);
    const { result } = await compareDays(landsatId('2024-10-20'), '2024-10-21');
    expect(result.after.scene?.scene_id).toBe(landsatId('2024-10-28'));
  });

  it('can name two sources, whose sharper one sets the grid', async () => {
    serve([...AROUND, maxar('2024-10-20', '105001003E84F500')]);
    const { result, text } = await compareDays('maxar/105001003E84F500', s2Id('2024-11-10'));
    expect(result.before).toMatchObject({ status: 'cloud_unknown', image: { block: 1 } });
    expect(result.notice).toBe(
      'Before is from maxar and after from sentinel-2; their cameras differ in color and sharpness. maxar publishes no cloud layer, so cloud over the area was not measured. The source has 0.8 m pixels and this picture 25.8 m. For full detail, pass an area of 1.6 km or less with size_px 2048.',
    );
    expect(notInText({ result, text })).toEqual([]);
    // From 10 m pixels alone a picture of this area ends at 516 pixels of 5 m.
    const large = await compareDays('maxar/105001003E84F500', s2Id('2024-11-10'), {
      size_px: 1000,
    });
    expect(large.result.before.image).toMatchObject({ width_px: 1000, enlarged: false });
    expect(large.result.after.image).toMatchObject({ width_px: 1000, enlarged: true });
  });

  it('of Planet say that the scene has no cloud layer', async () => {
    serve([painted('planetNorth', '2024-10-20'), sentinel2('2024-11-10')]);
    const { result } = await compareDays('planet/9171091', s2Id('2024-11-10'));
    expect(result.notice).toContain(
      'This planet image has no cloud layer for this area, so cloud over the area was not measured.',
    );
  });
});

describe('a side without a pass', () => {
  it('is named with the days searched, and more days find one', async () => {
    serve([sentinel2('2024-11-10'), sentinel2('2024-08-20')]);
    const { pictures, result, text } = await compare(S2);
    expect(result.before).toEqual({ status: 'none', runners_up: [] });
    // The numbers of the pictures close up.
    expect(result.after.image).toMatchObject({ block: 1, role: 'after' });
    expect(pictures).toHaveLength(1);
    expect(result).toMatchObject({
      complete: true,
      notice:
        'No sentinel-2 pass was found before the event within 45 days. Raise search_days, or call imagery_find_scenes to see which passes exist.',
    });
    expect(notInText({ result, text })).toEqual([]);
    expect((await compare({ ...S2, search_days: 90 })).result.before.status).toBe('usable');
  });

  it('given by a period asks for a longer one', async () => {
    serve(AROUND);
    const { result } = await compareDays('2024-09', '2024-11', S2);
    expect(result.notice).toBe(
      'No sentinel-2 pass was found for before from 2024-09-01 to 2024-09-30. Give a longer period as before, or call imagery_find_scenes to see which passes exist.',
    );
    const longer = await compareDays('2024-09/2024-10', '2024-11', S2);
    expect(longer.result.before.status).toBe('usable');
  });

  it('after a recent event is still to come', async () => {
    serve([sentinel2('2026-12-10')]);
    expect((await compare({ ...S2, event_date: '2026-12-20' })).result.notice).toBe(
      'No sentinel-2 pass was found after the event up to today, 2026-12-23. New passes come every few days, so call again later, or call imagery_find_scenes to see which passes of other sources exist.',
    );
    expect((await compare({ ...S2, event_date: '2026-12-23' })).result.notice).toBe(
      'No day after the event has passed yet, so no pass exists. Call again in a few days.',
    );
  });

  it('asks for the event day when event_date is the running UTC month past day 1', async () => {
    serve([sentinel2('2026-11-20')]);
    const midMonth = await compare({ ...S2, event_date: '2026-12' });
    expect(midMonth.result.after.status).toBe('none');
    expect(midMonth.result.notice).toMatch(/2026-12.*not ended.*YYYY-MM-DD/i);
    expect(midMonth.result.notice).not.toContain('Call again in a few days.');
    expect(notInText({ result: midMonth.result, text: midMonth.text })).toEqual([]);

    const withAfterInMonth = await compare({ ...S2, event_date: '2026-12', after: '2026-12-15' });
    expect(withAfterInMonth.result.notice).toMatch(/2026-12.*not ended.*YYYY-MM-DD/i);

    vi.setSystemTime(new Date('2026-12-31T12:00:00Z'));
    const lastDay = await compare({ ...S2, event_date: '2026-12' });
    expect(lastDay.result.notice).toMatch(/2026-12.*not ended.*YYYY-MM-DD/i);
    expect(lastDay.result.notice).not.toContain('Call again in a few days.');

    vi.setSystemTime(new Date('2026-12-01T12:00:00Z'));
    const dayOne = await compare({ ...S2, event_date: '2026-12' });
    expect(dayOne.result.notice).toBe(
      'No day after the event has passed yet, so no pass exists. Call again in a few days.',
    );
  });

  it('of an occasional source sends the reader to its other dates', async () => {
    serve([]);
    const { pictures, result } = await compare({ source: 'naip' });
    expect(pictures).toEqual([]);
    expect(result).toMatchObject({ before: { status: 'none' }, after: { status: 'none' } });
    expect(result.notice).toContain(
      'naip has no image before the event here. Set source to auto, or call imagery_find_scenes with sources set to naip for every date it has.',
    );
    expect(result.notice).toContain('naip has no image after the event here.');
  });

  it('uses searched-catalog wording for disaster publishers and names a verified missing event once', async () => {
    const catalogs = recordedCatalogs();
    serve([]);
    network.on(MAXAR_FILES, documentsOf(catalogs));

    const { result } = await compare({ source: 'maxar' });
    expect(result).toMatchObject({ before: { status: 'none' }, after: { status: 'none' } });
    expect(result.notice).not.toMatch(/at any date|at all|for every date/);
    expect(result.notice).toContain(
      'The searched OpenAerialMap catalog holds no maxar image before the event here. Set source to auto, or call imagery_find_scenes with sources set to maxar for the dates in the searched copy.',
    );
    expect(result.notice).toContain(
      'The searched OpenAerialMap catalog holds no maxar image after the event here.',
    );
    const matches =
      result.notice?.match(/Listed event missing from the searched copy here:/g) ?? [];
    expect(matches).toHaveLength(1);
    expect(result.notice).toContain(
      `maxar/Floods-Spain-Oct24 (${MAXAR_URL}/Floods-Spain-Oct24/collection.json)`,
    );

    // Running-month notice from #6 still applies when source is a publisher.
    const runningMonth = await compare({ source: 'maxar', event_date: '2026-12' });
    expect(runningMonth.result.notice).toMatch(/2026-12.*not ended.*YYYY-MM-DD/i);
  });

  it('outside the archive says when the archive begins', async () => {
    serve([]);
    const { result } = await compare({ ...S2, event_date: '2012-06-10' });
    expect(result.notice).toContain(
      'No sentinel-2 pass was found before the event within 45 days. The days searched lie outside the archive: sentinel-2 images run from 2015-06 on. Call imagery_find_scenes to see which passes exist.',
    );
  });
});

describe('a side without a good pass', () => {
  it('names the ways to a clearer one, and they work', async () => {
    serve([
      sentinel2('2024-10-26', { cloud: 100 }),
      sentinel2('2024-10-21', { cloud: 60 }),
      ...AROUND.slice(2),
    ]);
    const { result } = await compare(S2);
    expect(result.before).toMatchObject({
      status: 'best_available',
      scene: { scene_id: s2Id('2024-10-21') },
      runners_up: [{ scene_id: s2Id('2024-10-26') }],
    });
    expect(result.notice).toMatch(
      /^The before picture has \d+(\.\d)?% cloud over the area\. Pick another from runners_up, raise search_days, or set source to sentinel-1 and view to radar to see through cloud\.$/,
    );
    const [other] = result.before.runners_up;
    const next = await compare({ ...S2, before: other?.scene_id });
    expect(next.result.before.scene?.scene_id).toBe(s2Id('2024-10-26'));
  });

  it('covers a part that can be compared alone', async () => {
    serve([sentinel2('2024-10-26'), sentinel2('2024-11-10', { covers: 60 })]);
    const { result } = await compare(S2);
    expect(result.after).toMatchObject({ status: 'best_available' });
    expect(result.notice).toMatch(
      /^The after picture covers \d+(\.\d)?% of the area\. Pass its covers_bbox as bbox to compare that part alone\.$/,
    );
    const part = await compare({ ...S2, bbox: result.after.scene?.covers_bbox });
    expect(part.result.after.status).toBe('usable');
  });

  it('has gaps that no smaller box avoids, and gets no box', async () => {
    const isGap = (east: number) => Math.floor(east / 10) % 2 === 1;
    const paint = { SCL: (east: number) => (isGap(east) ? 0 : 4) };
    serve([sentinel2('2024-10-26'), sentinel2('2024-11-10', { paint })]);
    const { result } = await compare(S2);
    const covers = result.after.scene?.covers_area_percent;
    expect(covers).toBeLessThan(90);
    expect(result.after.scene).not.toHaveProperty('covers_bbox');
    expect(result.notice).toBe(
      `The after picture covers ${covers}% of the area. The gaps lie all over the area, so a smaller box does not avoid them.`,
    );
  });

  it('counts the passes past the twenty-fourth, which a named day reaches', async () => {
    const day = (before: number) =>
      new Date(Date.UTC(2024, 9, 29 - before)).toISOString().slice(0, 10);
    const cloudy = Array.from({ length: 30 }, (_, index) =>
      sentinel2(day(index + 1), { cloud: 100 }),
    );
    serve([...cloudy, sentinel2(day(31)), sentinel2('2024-11-10')]);
    const { result } = await compare({ ...S2, bbox: STRIP });
    expect(result.complete).toBe(false);
    expect(result.before.runners_up).toHaveLength(5);
    expect(result.notice).toContain(
      '7 more passes for before were not read. Name another day as before to reach them, or call imagery_find_scenes with max_area_cloud to list the clear ones.',
    );
    const named = await compare({ ...S2, bbox: STRIP, before: day(31) });
    expect(named.result.before.scene?.scene_id).toBe(s2Id(day(31)));
  });
});

describe('auto', () => {
  const M1 = '105001003E84F500';
  const M2 = '10300101074E6F00';
  const V1 = 'B110001101732410';
  const V2 = '10400100A1B2C300';

  it('takes Landsat for both sides when Sentinel-2 lacks one', async () => {
    serve([sentinel2('2024-10-26'), landsat('2024-10-20'), landsat('2024-11-05')]);
    const { result } = await compare();
    expect(result.before.scene?.scene_id).toBe(landsatId('2024-10-20'));
    expect(result.after.scene?.scene_id).toBe(landsatId('2024-11-05'));
    expect(result.notice).toBe(
      'Sentinel-2 does not have a pass on both sides here, so Landsat at 30 m was used.',
    );
  });

  it('takes Landsat alone for an event before July 2015', async () => {
    serve([landsat('1990-06-01'), landsat('1990-06-17', { cloud: 100 })]);
    const { result } = await compare({ event_date: '1990-06-10' });
    expect(result.before.scene?.source).toBe('landsat');
    // No radar flew then, so radar is not among the ways.
    expect(result.notice).toBe(
      'The after picture has 100% cloud over the area. Raise search_days.',
    );
  });

  it('prefers disaster releases of one publisher over a nearer mix of two', async () => {
    serve([
      ...AROUND,
      maxar('2024-10-25', M1),
      vantor('2024-10-20', V1),
      maxar('2024-10-30', M2, { properties: { 'tile:clouds_percent': 80 } }),
      vantor('2024-11-03', V2),
    ]);
    const { result } = await compare();
    expect(result.before.scene?.scene_id).toBe(`vantor/${V1}`);
    expect(result.after.scene?.scene_id).toBe(`vantor/${V2}`);
    expect(result.before.status).toBe('cloud_unknown');
    expect(result.complete).toBe(true);
  });

  it('prefers releases that show single houses over nearer ones that do not', async () => {
    const coarse = [planet('2024-10-27', '8893236', 3.9), planet('2024-10-30', '8931587', 3.9)];
    serve([...AROUND, ...coarse, vantor('2024-10-20', V1), vantor('2024-11-03', V2)]);
    const oneSource = (await compare()).result;
    expect(oneSource.before.scene?.scene_id).toBe(`vantor/${V1}`);
    expect(oneSource.after.scene?.scene_id).toBe(`vantor/${V2}`);

    disposeServices();
    initServices();
    serve([...AROUND, ...coarse, maxar('2024-10-20', M1), vantor('2024-11-03', V2)]);
    const twoSources = (await compare()).result;
    expect(twoSources.before.scene?.source).toBe('maxar');
    expect(twoSources.after.scene?.source).toBe('vantor');

    disposeServices();
    initServices();
    serve([...AROUND, ...coarse, vantor('2024-10-20', V1)]);
    expect((await compare()).result.after.scene?.scene_id).toBe('planet/8931587');
  });

  it('pairs two publishers when none has both sides', async () => {
    serve([...AROUND, maxar('2024-10-20', M1), vantor('2024-11-03', V2)]);
    const { result } = await compare();
    expect(result.before.scene?.source).toBe('maxar');
    expect(result.after.scene?.source).toBe('vantor');
    expect(result.notice).toContain('Before is from maxar and after from vantor;');
  });

  it('passes over releases without a word when the one after is too late', async () => {
    serve([...AROUND, maxar('2024-10-20', M1), maxar('2025-03-03', M2)]);
    const { result } = await compare();
    expect(result.before.scene?.source).toBe('sentinel-2');
    expect(result).not.toHaveProperty('notice');
  });

  it('passes over releases that cover too little, by their outline or by their pixels', async () => {
    const half = [-0.43, 39.41, -0.413, 39.433] as const;
    const words =
      'Sharper disaster images exist here but do not cover 90% of the area on both sides. Pass a smaller bbox, or set source to disaster_release.';
    serve([...AROUND, maxar('2024-10-20', M1, { outline: half }), maxar('2024-10-30', M2)]);
    const byOutline = (await compare()).result;
    expect(byOutline).toMatchObject({ before: { scene: { source: 'sentinel-2' } }, notice: words });
    expect(byOutline.complete).toBe(true);
    expect((await compare({ source: 'disaster_release' })).result.before.scene?.source).toBe(
      'maxar',
    );

    disposeServices();
    initServices();
    serve([...AROUND, maxar('2024-10-20', M1, { covers: 40 }), maxar('2024-10-30', M2)]);
    expect((await compare()).result.notice).toBe(words);
  });

  it('uses regular passes after a refused disaster crop and honors a named source', async () => {
    serve([
      ...AROUND,
      maxar('2024-10-20', M1, { crops: () => status(403) }),
      maxar('2024-10-30', M2),
    ]);
    const { result, text } = await compare();
    expect(result).toMatchObject({ complete: false, before: { scene: { source: 'sentinel-2' } } });
    expect(result.notice).toContain('disaster');
    expect(result.notice).not.toContain('catalog');
    expect(text).toContain(result.notice);
    expect((await refused({ source: 'maxar', event_date: '2024-10-29' })).data.reason).toBe(
      'source_unavailable',
    );
  });

  it.each([false, true])(
    'keeps mixed disaster reads visible on automatic fallback, counting each pass once (several publishers: %s)',
    async (several) => {
      serve([
        ...AROUND,
        maxar('2024-10-20', M1, { crops: () => status(403) }),
        maxar('2024-10-18', '105001003E84F509', { covers: 40 }),
        maxar('2024-10-30', M2),
        ...(several ? [planet('2024-10-12', '9152563', 4, { covers: 30 })] : []),
      ]);
      const { result, text } = await compare();
      expect(result).toMatchObject({
        complete: false,
        before: { scene: { source: 'sentinel-2' } },
      });
      expect(result.notice).toContain('1 disaster pass for before could not be checked');
      expect(text).toContain(result.notice);
      expect(network.sentTo(HOT_CROPS).filter(({ url }) => url.pathname.includes(M1))).toHaveLength(
        1,
      );
    },
  );

  it('passes over cloudy releases', async () => {
    const cloudy = maxar('2024-10-30', M2, { properties: { 'tile:clouds_percent': 80 } });
    serve([...AROUND, maxar('2024-10-20', M1), cloudy]);
    const { result } = await compare();
    expect(result.after.scene?.source).toBe('sentinel-2');
    expect(result).toMatchObject({
      complete: true,
      notice:
        'Sharper disaster images exist here but have more than 20% cloud on a side. Set source to disaster_release to see them.',
    });
    const named = await compare({ source: 'disaster_release' });
    expect(named.result.after.scene?.scene_id).toBe(`maxar/${M2}`);
    expect(named.result.notice).toContain(
      "The after picture has 80% cloud by the provider's figure for the whole scene.",
    );
  });

  it('passes over releases that cannot be read in time', async () => {
    // Twelve on each side. Half answer 404 and half never, so that no batch is a source that is down.
    const releases = Array.from({ length: 12 }, (_, index) => {
      const crops = () => (index % 2 === 0 ? silent() : status(404));
      return [
        maxar(`2024-10-${10 + index}`, `105001003E84F5${10 + index}`, { crops }),
        maxar(`2024-11-${10 + index}`, `10300101070000${10 + index}`, { crops }),
      ];
    });
    serve([...AROUND, ...releases.flat()]);
    const { result } = await compareSlowly();
    expect(result.before.scene?.source).toBe('sentinel-2');
    expect(result).toMatchObject({
      complete: false,
      notice:
        'Sharper disaster images exist here but could not be read in time. Set source to disaster_release to see them.',
    });
  });

  it('says when it is unknown whether releases exist', async () => {
    serve(AROUND);
    network.on(HOT, status(503));
    const { result } = await compare();
    expect(result.before.status).toBe('usable');
    expect(result).toMatchObject({
      complete: false,
      notice:
        'The catalog of disaster images did not answer, so sharper images may exist. Set source to disaster_release to look for them.',
    });
  });

  it('looks for no release when a change is asked for or another view', async () => {
    serve([...AROUND, maxar('2024-10-20', M1), maxar('2024-10-30', M2)]);
    expect((await compare({ view: 'infrared' })).result.before.scene?.source).toBe('sentinel-2');
    expect((await compare({ change: 'vegetation' })).result.before.scene?.source).toBe(
      'sentinel-2',
    );
    expect(network.sentTo(HOT)).toEqual([]);
    expect((await compare()).result.before.scene?.source).toBe('maxar');
  });
});

describe('a Planetary Computer that is down', () => {
  /** The pass of 2024-10-26 on both services, moved to another day. */
  const onEarthSearch = (day: string): Item =>
    JSON.parse(
      JSON.stringify(earthItem('firstCollection'))
        .replaceAll('20241026', day.replaceAll('-', ''))
        .replaceAll('2024-10-26', day),
    ) as Item;
  const onPlanetary = (day: string) => {
    const date = day.replaceAll('-', '');
    return sentinel2(day, {
      id: `S2A_MSIL2A_${date}T105131_R051_T30SYJ_${date}T150453`,
    });
  };
  const DAYS = ['2024-10-26', '2024-11-10'];
  const EXPECTED = DAYS.map((day) => `sentinel-2/S2A_${day.replaceAll('-', '')}T105131_R051`);
  const TILE = {
    epsg: 32_630,
    origin: [718_000, 4_372_000],
    pixelM: 40,
    sizePx: 256,
    files: { SCL: 4, B04: 2000, B08: 5000, B8A: 5000, TCI: [200, 40, 40] },
  } as const;
  const OPEN_FILES = openTiles({
    S2A_T30SYJ_20241026T105409_L2A: TILE,
    S2A_T30SYJ_20241110T105409_L2A: TILE,
  });

  it.each([
    ['answers 503', status(503)],
    ['never answers', silent()],
  ])('and %s leaves the same two passes, read from the open files', async (_, reply) => {
    const scenes = DAYS.map(onPlanetary);
    serve(scenes);
    network.on(PLANETARY, catalogOf(scenes.map(({ item }) => item)));
    const up = (await compare(S2)).result;
    expect([up.before.scene?.scene_id, up.after.scene?.scene_id]).toEqual(EXPECTED);
    expect(up.before.scene?.served_by).toBe('planetary_computer');

    disposeServices();
    initServices();
    network.on(PLANETARY, reply);
    network.on(EARTH_SEARCH, earthSearchOf(...DAYS.map(onEarthSearch)));
    network.on(FIRST_FILES, OPEN_FILES);
    const { result, text } = await compare({ ...S2, change: 'vegetation' });
    expect([result.before.scene?.scene_id, result.after.scene?.scene_id]).toEqual(EXPECTED);
    for (const { image, scene } of [result.before, result.after]) {
      expect(scene?.served_by).toBe('earth_search');
      expect(image?.source_urls).toEqual([expect.stringMatching(/amazonaws\.com\/.+\/TCI\.tif$/)]);
    }
    expect(result.change).toMatchObject({ status: 'measured', changed_km2: 0 });
    expect(result.notice).toContain(
      'Planetary Computer did not answer, so the same pass was read from the Earth Search copy.',
    );
    expect(notInText({ result, text })).toEqual([]);
  });

  it('between the check and the bands leaves out what the check says about the other copy', async () => {
    // Planetary Computer keeps an older version of the class layer, which leaves far more unclassified.
    const isCheck = ({ assets }: AskedCrop) => assets.join() === 'SCL';
    const scenes = DAYS.map(onPlanetary).map((scene) => ({
      ...scene,
      crops: (crop: AskedCrop) => !isCheck(crop) && crop.format === 'npy' && status(503),
      paint: { SCL: 7 },
    }));
    serve(scenes);
    network.on(PLANETARY, catalogOf(scenes.map(({ item }) => item)));
    network.on(EARTH_SEARCH, earthSearchOf(...DAYS.map(onEarthSearch)));
    network.on(FIRST_FILES, OPEN_FILES);
    const { result } = await compare({ ...S2, change: 'vegetation' });
    expect(result.after.scene).toMatchObject({
      area_unclassified_percent: 100,
      served_by: 'earth_search',
    });
    expect(result.change).toMatchObject({ status: 'measured', compared_percent: 100 });
    expect(result.notice).toContain('read from the Earth Search copy');
    expect(result.notice).not.toContain('could not classify');
  });
});

describe('a refusal', () => {
  const S2_BEFORE = s2Id('2024-10-26');
  const EVENT = { event_date: '2024-10-29' };

  it.each<[reason: string, args: Record<string, unknown>, message: string, recovery: string]>([
    ['dates_required', {}, 'no event_date to fill before and after', 'Pass event_date, or both'],
    ['dates_required', { before: '2024-10' }, 'to fill after', 'Pass event_date, or both'],
    ['invalid_date', { event_date: '2024' }, 'event_date is "2024"', 'YYYY-MM-DD or YYYY-MM'],
    ['invalid_date', { ...EVENT, after: 'soon' }, 'after is "soon"', 'two dates joined by a slash'],
    [
      'sides_out_of_order',
      { before: '2024-11-01', after: '2024-10-01' },
      'before ends on 2024-11-01',
      'Put the earlier date in before',
    ],
    [
      'sides_out_of_order',
      { ...EVENT, before: '2024-11' },
      'before does not lie before event_date, which is 2024-10-29',
      'leave event_date out',
    ],
    [
      'sides_do_not_match',
      { ...EVENT, before: S2_BEFORE, source: 'landsat', change: 'vegetation' },
      'vegetation needs one source on both sides',
      'imagery_find_scenes',
    ],
    [
      'change_not_available',
      { ...EVENT, source: 'naip', change: 'burned_area' },
      'burned_area cannot be measured from naip. It needs sentinel-2 or landsat.',
      'change_methods',
    ],
    [
      'change_not_available',
      { ...EVENT, view: 'radar', change: 'burned_area' },
      'It needs sentinel-2 or landsat. Leave view out.',
      'Leave source and view out',
    ],
    [
      'change_not_available',
      { ...EVENT, source: 's2', change: 'new_water_radar' },
      'It needs sentinel-1.',
      'Leave source and view out',
    ],
    [
      'unknown_scene',
      { ...EVENT, before: 'sentinel-2/x' },
      'before is sentinel-2/x',
      'valid scene_id',
    ],
    [
      'unknown_scene',
      { ...EVENT, after: s2Id('2024-11-11') },
      `after is ${s2Id('2024-11-11')}`,
      'imagery_find_scenes',
    ],
  ])('for %s names the input and the next step: %o', async (reason, args, message, recovery) => {
    serve(AROUND);
    const failure = await refused(args);
    expect(failure.data.reason).toBe(reason);
    expect(failure.code).toBe(
      reason === 'unknown_scene' ? JsonRpcErrorCode.NotFound : JsonRpcErrorCode.ValidationError,
    );
    expect(failure.message).toContain(message);
    expect((failure.data.recovery as { hint: string }).hint).toContain(recovery);
    expect(failure.text).toContain(recovery);
  });

  it('comes for a named pass without pixels here', async () => {
    serve([sentinel2('2024-10-26', { covers: 0 }), sentinel2('2024-11-10')]);
    const { data, message } = await refused({ ...EVENT, before: S2_BEFORE });
    expect(data.reason).toBe('unknown_scene');
    expect(message).toContain('holds no image of this area');
  });

  it.each(SHARED_REASONS)('of the shared kind $reason says what to do next', async (kind) => {
    kind.arrange?.(network);
    const { code, data, message, text } = await failingCall(compareDatesTool, {
      ...workingArgs(EVENT),
      ...kind.args,
    });
    expect(data.reason).toBe(kind.reason);
    expect(code).toBe(kind.code);
    expect(message).toMatch(kind.message);
    expect(text).toMatch(kind.recovery);
  });

  it('comes for a size above the cap where the server refuses such sizes', async () => {
    const strict = await withStrictLimits(
      async () =>
        (await import('@/mcp-server/tools/definitions/compare-dates.tool.js')).compareDatesTool,
    );
    const { data, message } = await failingCall(strict, {
      ...workingArgs(EVENT),
      search_days: 900,
    });
    expect(data.reason).toBe('over_limit');
    expect(message).toMatch(/search_days.*400/);
  });

  it('of a server at work says how long to wait', async () => {
    serve(AROUND);
    const free = fillRasterSlots();
    const { data, text } = await refused({ ...EVENT, ...S2 });
    free();
    expect(data).toMatchObject({ reason: 'server_busy', retryAfter: expect.any(Number) });
    expect(text).toContain('Wait the number of seconds in retryAfter');
  });
});

it('counts above their caps are lowered and named, and a box is read from text and edges', async () => {
  serve(AROUND);
  const [west, south, east, north] = SQUARE;
  const { result } = await compare({
    ...S2,
    bbox: `${west}; ${south}; ${east}; ${north}`,
    search_days: 900,
    size_px: 9000,
  });
  expect(result.notice).toMatch(/size_px.*9000.*2048.*search_days.*900.*400/);
  expect(result.area.bbox).toEqual(SQUARE);
  const edges = await compare({ ...S2, bbox: { west, south, east, north } });
  expect(edges.result.area.bbox).toEqual(SQUARE);
});
