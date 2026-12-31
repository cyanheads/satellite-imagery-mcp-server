/**
 * @fileoverview Tests of `imagery_get_image` as a client calls it. The catalogs, the crop services, the geocoder, and the open files are fakes of `fetch`; everything between is the server's own code.
 * @module tests/mcp-server/tools/definitions/get-image.tool.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getImageTool } from '@/mcp-server/tools/definitions/get-image.tool.js';
import { disposeServices, initServices } from '@/services/init-services.js';
import { catalogOf, HOT, type Item, PLANETARY, searchIn } from '../../../helpers/catalog.js';
import { runToEnd } from '../../../helpers/clock.js';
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
import { body, delayed, FakeNetwork, json, silent, status } from '../../../helpers/fake-network.js';
import { useFreshClock } from '../../../helpers/fresh-clock.js';
import { GEOCODER, match, recordedPlace } from '../../../helpers/geocoder.js';
import { decodeJpeg, pixelAt } from '../../../helpers/jpeg.js';
import { npyFile } from '../../../helpers/npy.js';
import { openTiles } from '../../../helpers/open-tiles.js';
import {
  type PaintedFacts,
  type PaintedScene,
  painted,
  pictureOf,
  STRIP,
  servePainted,
} from '../../../helpers/painted-scenes.js';
import { cropIn, HOT_CROPS, PLANETARY_CROPS } from '../../../helpers/renderer.js';
import { cropsOf, PAIPORTA } from '../../../helpers/scenes.js';
import {
  fillRasterSlots,
  SHARED_REASONS,
  withStrictLimits,
  workingArgs,
} from '../../../helpers/shared-reasons.js';
import { notInText } from '../../../helpers/shown-in-text.js';
import { callTool, failingCall } from '../../../helpers/tool-call.js';

type Shown = z.infer<typeof getImageTool.output> & { complete: boolean; notice?: string };

const network = new FakeNetwork();

beforeEach(() => {
  useFreshClock('2026-12-23T12:00:00Z');
  network.install();
  initServices();
});

afterEach(() => {
  disposeServices();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  network.restore();
});

const get = (args: Record<string, unknown> = {}) =>
  callTool<Shown>(getImageTool, { bbox: [...STRIP], size_px: 100, ...args });
const failing = (args: Record<string, unknown> = {}) =>
  failingCall(getImageTool, { bbox: [...STRIP], size_px: 100, ...args }, undefined, runToEnd);
const serve = (...scenes: PaintedScene[]) => servePainted(network, scenes);

const sentinel2 = (day: string, facts?: PaintedFacts) => painted('sentinel2Tile30', day, facts);
const landsat = (day: string, facts?: PaintedFacts) => painted('landsat', day, facts);
/** ID of a pass of `sentinel2`. */
const s2Id = (day: string) => `sentinel-2/S2B_${day.replaceAll('-', '')}T105109_R051`;
/** The day a number of days before 2026-12-23. */
const daysAgo = (days: number) =>
  new Date(Date.UTC(2026, 11, 23 - days)).toISOString().slice(0, 10);

describe('the latest picture', () => {
  it('is the newest usable pass, with the same facts in both surfaces', async () => {
    const clear = sentinel2('2026-12-18', { sceneCloud: 12.34 });
    serve(sentinel2('2026-12-21', { cloud: 100 }), clear, sentinel2('2026-12-16'));
    const { pictures, result, text } = await get({ bbox: PAIPORTA });
    expect(result).toMatchObject({
      status: 'usable',
      area: { resolved_from: 'bbox', bbox: PAIPORTA, width_km: 2.6, height_km: 2.6, area_km2: 6.6 },
      scene: {
        scene_id: s2Id('2026-12-18'),
        source: 'sentinel-2',
        satellite: 'Sentinel-2B',
        taken_at: '2026-12-18T10:51:09Z',
        m_per_px_native: 10,
        covers_area_percent: 100,
        area_cloud_percent: 0,
        area_clear_percent: 100,
        scene_cloud_percent: 12.3,
        cloud_basis: 'measured',
        non_commercial: false,
        credit: 'Contains modified Copernicus Sentinel data 2026',
        served_by: 'planetary_computer',
      },
      // 2,583 m over 100 columns, and 2,554 m of height at that size.
      image: {
        block: 1,
        role: 'scene',
        view: 'natural',
        width_px: 100,
        height_px: 98,
        m_per_px: 25.8,
        enlarged: false,
        legend: [],
      },
      not_checked: 0,
      sharper: [],
      complete: true,
    });
    expect(result.scene).not.toHaveProperty('days_from_request');
    expect(result.skipped).toEqual([
      {
        scene_id: s2Id('2026-12-21'),
        date: '2026-12-21',
        reason: 'area_cloud',
        area_cloud_percent: 100,
        covers_area_percent: 100,
      },
    ]);
    expect(result.image?.source_urls).toHaveLength(1);
    expect(result.image?.source_urls[0]).toContain(clear.item.id);
    expect(result).not.toHaveProperty('notice');
    expect(pictures).toEqual([pictureOf(clear)]);
    expect(notInText({ result, text })).toEqual([]);
    expect(text).toContain('### Image block 1: scene');
  });

  it('goes past a pass that is damaged, one without pixels, and one whose picture is gone', async () => {
    serve(
      sentinel2('2026-12-22', { paint: { B04: 1000 } }),
      sentinel2('2026-12-20', { covers: 0 }),
      sentinel2('2026-12-18', { crops: ({ format }) => format === 'jpg' && status(404) }),
      sentinel2('2026-12-16'),
    );
    const { pictures, result, text } = await get();
    expect(result.scene?.scene_id).toBe(s2Id('2026-12-16'));
    expect(result.skipped.map(({ date, reason }) => [date, reason])).toEqual([
      ['2026-12-22', 'damaged'],
      ['2026-12-20', 'no_data'],
      ['2026-12-18', 'read_failed'],
    ]);
    expect(pictures).toHaveLength(1);
    expect(notInText({ result, text })).toEqual([]);
  });

  it('leaves older passes unread, and is complete', async () => {
    serve(...[1, 3, 5, 7, 9, 11].map((days) => sentinel2(daysAgo(days))));
    const { result } = await get();
    // Four are read side by side.
    expect(result).toMatchObject({ status: 'usable', not_checked: 2, complete: true });
    expect(result).not.toHaveProperty('notice');
  });

  it('shows a damaged pass that was named', async () => {
    serve(sentinel2('2026-12-22', { paint: { B04: 1000 } }));
    expect((await get({ scene_id: s2Id('2026-12-22') })).result.status).toBe('usable');
    expect((await get()).result).toMatchObject({
      status: 'none',
      skipped: [{ reason: 'damaged' }],
    });
  });

  it('merges a pass of two tiles into one picture and names both files', async () => {
    const isWest = (east: number) => east < 50;
    const west = sentinel2('2026-12-20', {
      paint: {
        SCL: (east) => (isWest(east) ? 4 : undefined),
        visual: (east) => (isWest(east) ? [200, 40, 40] : undefined),
      },
    });
    const east = painted('sentinel2Tile31', '2026-12-20', {
      paint: {
        SCL: (east) => (isWest(east) ? undefined : 4),
        visual: (east) => (isWest(east) ? undefined : [40, 40, 200]),
      },
    });
    serve(west, east);
    const { pictures, result } = await get();
    expect(result).toMatchObject({ status: 'usable', scene: { covers_area_percent: 100 } });
    expect(result.image?.source_urls).toHaveLength(2);
    const picture = decodeJpeg(pictures[0] ?? new Uint8Array());
    const [red = 0, , blue = 0] = pixelAt(picture, 10, 2);
    expect(red).toBeGreaterThan(blue + 100);
    const [redEast = 0, , blueEast = 0] = pixelAt(picture, 90, 2);
    expect(blueEast).toBeGreaterThan(redEast + 100);
  });

  it('of an occasional source is found however old it is', async () => {
    serve(painted('naipWest', '2013-07-01', { properties: { 'naip:year': 2013 } }));
    const { result } = await get({ source: 'naip' });
    expect(result).toMatchObject({ status: 'usable', scene: { scene_id: 'naip/2013' } });
  });
});

describe('a date', () => {
  it('that is a day takes the nearest usable pass, earlier or later', async () => {
    serve(sentinel2('2024-10-26'), sentinel2('2024-10-31'), sentinel2('2024-11-10'));
    expect((await get({ date: '2024-10-27' })).result.scene).toMatchObject({
      scene_id: s2Id('2024-10-26'),
      days_from_request: -1,
    });
    expect(
      (await get({ date: '30 days', scene_id: s2Id('2024-10-31') })).result.scene,
    ).toMatchObject({ scene_id: s2Id('2024-10-31') });
    expect((await get({ date: '2024/10/30' })).result.scene).toMatchObject({
      scene_id: s2Id('2024-10-31'),
      days_from_request: 1,
    });
  });

  it('that is a month or a year takes the clearest scene inside it before any outside', async () => {
    serve(
      sentinel2('2024-09-29', { sceneCloud: 0 }),
      sentinel2('2024-10-06', { sceneCloud: 60 }),
      sentinel2('2024-10-21', { sceneCloud: 10 }),
      sentinel2('2024-02-10', { sceneCloud: 5 }),
    );
    expect((await get({ date: '2024-10' })).result.scene).toMatchObject({
      scene_id: s2Id('2024-10-21'),
      days_from_request: 0,
    });
    expect((await get({ date: '2024' })).result.scene?.scene_id).toBe(s2Id('2024-09-29'));
  });

  it('is read as people paste it', async () => {
    serve(sentinel2('2024-10-26'));
    for (const date of ['2024–10–26', ' 2024-10-26T09:00:00Z ', '2024‑10']) {
      expect((await get({ date })).result.scene?.scene_id).toBe(s2Id('2024-10-26'));
    }
  });

  it('that cannot be read is refused with its name', async () => {
    const { data, message, text } = await failing({ date: 'last Tuesday' });
    expect(data).toMatchObject({ reason: 'invalid_date' });
    expect(message).toContain('date is "last Tuesday"');
    expect(text).toContain('YYYY-MM-DD');
  });
});

describe('a scene ID', () => {
  const PASSES: [PaintedScene, sceneId: string, status: string, picture?: string][] = [
    [sentinel2('2024-10-26'), 'sentinel-2/S2B_20241026T105109_R051', 'usable'],
    [landsat('2024-10-30'), 'landsat/LC08_198_20241030', 'usable'],
    [painted('sentinel1', '2024-11-01'), 'sentinel-1/S1A_20241101_R110', 'usable'],
    [painted('naipWest', '2023-10-07'), 'naip/2023', 'usable'],
    [painted('vantor', '2026-11-05'), 'vantor/B110001101732410', 'cloud_unknown'],
    [painted('maxar', '2024-10-31'), 'maxar/10300101074E6F00', 'cloud_unknown'],
    [painted('planetSouth', '2026-12-18'), 'planet/9171091', 'usable'],
    [painted('drone', '2024-10-01'), 'openaerialmap/67556e969da8040001df9950', 'cloud_unknown'],
  ];

  it.each(PASSES)('of every source brings its pass: %#', async (scene, sceneId, expected) => {
    serve(scene);
    const { pictures, result, text } = await get({ scene_id: sceneId });
    expect(result).toMatchObject({
      status: expected,
      scene: { scene_id: sceneId, source: sceneId.split('/')[0] },
      image: { block: 1, view: sceneId.startsWith('sentinel-1/') ? 'radar' : 'natural' },
      skipped: [],
      not_checked: 0,
    });
    expect(pictures).toHaveLength(1);
    expect(notInText({ result, text })).toEqual([]);
  });

  it('names the same pass with typographic dashes, without its source, or as a product name', async () => {
    serve(sentinel2('2024-10-26'), landsat('2024-10-30'));
    const written = [
      ['sentinel–2/S2B_20241026T105109_R051', s2Id('2024-10-26')],
      ['S2B_20241026T105109_R051', s2Id('2024-10-26')],
      ['S2B_MSIL2A_20241026T105109_N0511_R051_T30SYJ_20241026T133016.SAFE', s2Id('2024-10-26')],
      [' Landsat/lc08_198_20241030 ', 'landsat/LC08_198_20241030'],
      ['LC08_198_20241030', 'landsat/LC08_198_20241030'],
      ['LC08_L2SP_198033_20241030_20241105_02_T1', 'landsat/LC08_198_20241030'],
    ];
    for (const [scene_id, expected] of written) {
      expect((await get({ scene_id })).result.scene?.scene_id).toBe(expected);
    }
  });

  it('is shown whatever its cloud, and leaving it out gives a clearer pass', async () => {
    serve(sentinel2('2026-12-20', { cloud: 75 }), sentinel2('2026-12-15'));
    const { result, text } = await get({ scene_id: s2Id('2026-12-20') });
    expect(result).toMatchObject({
      status: 'best_available',
      complete: true,
      scene: { area_cloud_percent: 75 },
      notice: 'This pass has 75% cloud over the area. Leave scene_id out to get a clearer one.',
    });
    expect(text).toContain(result.notice);
    expect((await get()).result.status).toBe('usable');
  });

  it('that is malformed, unknown, or without pixels here is unknown_scene', async () => {
    serve(sentinel2('2024-10-26', { covers: 0 }));
    const ids = ['sentinel-2/latest', s2Id('2024-10-21'), s2Id('2024-10-26'), 'S1A_20241101'];
    for (const scene_id of ids) {
      const { code, data, message, text } = await failing({ scene_id });
      expect(code).toBe(JsonRpcErrorCode.NotFound);
      expect(data).toMatchObject({ reason: 'unknown_scene' });
      expect(message).toContain(scene_id);
      expect(text).toContain('imagery_find_scenes');
    }
  });

  it.each<[string, NonNullable<PaintedFacts['crops']>]>([
    // Five bands and the mask, in 16 bits: what a multispectral camera stores.
    [
      'holds measured values',
      ({ height, width }) =>
        body(npyFile(new Uint16Array(6 * height * width).fill(900), [6, height, width])),
    ],
    ['is gone', () => status(404)],
  ])('of a listed scene whose file %s asks for another scene', async (_, crops) => {
    serve(painted('drone', '2024-10-01', { crops }));
    const scene_id = 'openaerialmap/67556e969da8040001df9950';
    const { code, data, message, text } = await failing({ scene_id });
    expect(code).toBe(JsonRpcErrorCode.NotFound);
    expect(data).toMatchObject({
      reason: 'unknown_scene',
      recovery: {
        hint: 'Use another scene: pass a different scene_id from imagery_find_scenes, or leave scene_id out for the best pass there is.',
      },
    });
    expect(message).toBe(
      `${scene_id} is listed for this area, but the image service has no picture of it here.`,
    );
    expect(text).toContain('Use another scene');
    expect(text).not.toContain('to get valid scene_id values');
  });
});

describe('without a usable pass', () => {
  it.each([
    [{ covers: 0 }, 'none'],
    [{ covers: 40 }, 'best_available'],
    [{ cloud: 80 }, 'best_available'],
  ] as const)('qualifies mixed reads beside %o', async (facts, statusExpected) => {
    serve(
      landsat('2026-12-19', facts),
      landsat('2026-12-17', { crops: () => status(403) }),
      landsat('2026-12-16', { crops: () => status(404) }),
    );
    const { result, text, pictures } = await get({ source: 'landsat' });
    expect(result).toMatchObject({
      status: statusExpected,
      complete: false,
      not_checked: 0,
      sharper: [],
    });
    expect(result.skipped.filter(({ reason }) => reason === 'read_failed')).toHaveLength(2);
    expect(result.notice).toContain('1 pass could not be checked');
    expect(result.notice).not.toMatch(/No pass|no image/i);
    expect(pictures).toHaveLength(statusExpected === 'none' ? 0 : 1);
    expect(text).toContain(result.notice);
  });

  it('counts all failed damage tests and does not suggest an empty archive', async () => {
    serve(
      ...[17, 19].map((day) =>
        sentinel2(`2026-12-${day}`, {
          crops: ({ assets }) => assets.includes('B04') && status(400),
        }),
      ),
    );
    const { result, text } = await get();
    expect(result).toMatchObject({ status: 'none', complete: false });
    expect(result.notice).toContain('2 passes could not be checked');
    expect(text).toContain(result.notice);
  });

  it('keeps a confirmed miss conclusive alongside checked empty ground', async () => {
    serve(
      landsat('2026-12-19', { covers: 0 }),
      landsat('2026-12-17', { crops: () => status(404) }),
    );
    expect((await get({ source: 'landsat' })).result).toMatchObject({
      status: 'none',
      complete: true,
    });
  });

  it('the clearest of cloudy ones is shown, and both ways named get further', async () => {
    serve(
      sentinel2('2026-12-21', { cloud: 100 }),
      sentinel2('2026-12-16', { cloud: 50 }),
      sentinel2('2026-11-10'),
      painted('sentinel1', '2026-12-19'),
    );
    const { result, text } = await get();
    expect(result).toMatchObject({
      status: 'best_available',
      complete: true,
      scene: { scene_id: s2Id('2026-12-16') },
      notice:
        'Every pass checked had more than 20% cloud over the area; this is the clearest. Raise search_days or set view to radar to see through cloud.',
    });
    expect(text).toContain(result.notice);
    expect((await get({ search_days: 60 })).result).toMatchObject({
      status: 'usable',
      scene: { scene_id: s2Id('2026-11-10') },
    });
    expect((await get({ view: 'radar' })).result).toMatchObject({
      status: 'usable',
      scene: { source: 'sentinel-1' },
    });
  });

  it('names radar with its source when a source was set, and no wider search at the cap', async () => {
    serve(sentinel2('2026-12-16', { cloud: 50 }));
    const { result } = await get({ source: 'sentinel-2', search_days: 400 });
    expect(result.notice).toBe(
      'Every pass checked had more than 20% cloud over the area; this is the clearest. Set source to sentinel-1 and view to radar to see through cloud.',
    );
  });

  it('leaves radar out before its first pass', async () => {
    serve(landsat('1990-06-10', { cloud: 50 }));
    const { result } = await get({ date: '1990-06-12' });
    expect(result.notice).toBe(
      'Every pass checked had more than 20% cloud over the area; this is the clearest. Raise search_days.',
    );
  });

  it('a part that is clear goes before a whole that is not', async () => {
    serve(sentinel2('2026-12-21', { cloud: 75 }), sentinel2('2026-12-16', { covers: 50 }));
    const { result } = await get();
    expect(result.scene?.scene_id).toBe(s2Id('2026-12-16'));
    expect(result.notice).toBe(
      'This pass covers 50% of the area. Pass its covers_bbox as bbox to see that part alone.',
    );
  });

  it('says so when passes were rejected for cloud and for cover', async () => {
    serve(sentinel2('2026-12-21', { cloud: 50 }), sentinel2('2026-12-16', { covers: 25 }));
    const { result } = await get();
    expect(result.scene?.scene_id).toBe(s2Id('2026-12-21'));
    expect(result.notice).toContain(
      'No pass that covers the area had 20% cloud or less. This one has the most clear ground, with 50% cloud over the area.',
    );
    expect(result.skipped).toMatchObject([{ reason: 'partial_cover', covers_area_percent: 25 }]);
  });

  it('the covered part can be asked for by the box it names', async () => {
    serve(sentinel2('2026-12-21', { covers: 50 }));
    const { result, text } = await get();
    expect(result).toMatchObject({
      status: 'best_available',
      scene: { covers_area_percent: 50, covers_bbox: [-0.43, 39.41, -0.415, 39.411] },
      notice:
        'No pass covers 90% of the area; this one covers 50%. Pass its covers_bbox as bbox to see that part alone.',
    });
    expect(notInText({ result, text })).toEqual([]);
    const part = await get({ bbox: result.scene?.covers_bbox });
    expect(part.result).toMatchObject({ status: 'usable', scene: { covers_area_percent: 100 } });
  });

  it('counts the passes past the fortieth, and another date reaches them', async () => {
    const cloudy = Array.from({ length: 45 }, (_, index) =>
      sentinel2(daysAgo(index + 1), { cloud: 100 }),
    );
    serve(...cloudy, sentinel2(daysAgo(46)));
    const { result } = await get({ bbox: STRIP, search_days: 50 });
    expect(result).toMatchObject({ status: 'best_available', not_checked: 6, complete: false });
    expect(result.skipped).toHaveLength(39);
    expect(result.notice).toContain(
      '6 more passes in the window were not read. Set date to another day to reach them, or call imagery_find_scenes with max_area_cloud to list the clear ones.',
    );
    const other = await get({ bbox: STRIP, search_days: 50, date: daysAgo(47) });
    expect(other.result.scene?.scene_id).toBe(s2Id(daysAgo(46)));
  });
});

describe('without any pass', () => {
  it('names the days searched, and a wider search finds one', async () => {
    serve(sentinel2('2024-08-20'));
    const { pictures, result, text } = await get({ date: '2024-10-01', source: 'sentinel-2' });
    expect(result).toMatchObject({
      status: 'none',
      complete: true,
      skipped: [],
      not_checked: 0,
      sharper: [],
      notice:
        'No sentinel-2 pass covers this area within 30 days of 2024-10-01. Raise search_days, or call imagery_find_scenes with a wider start and end.',
    });
    expect(result).not.toHaveProperty('scene');
    expect(result).not.toHaveProperty('image');
    expect(pictures).toEqual([]);
    expect(notInText({ result, text })).toEqual([]);
    expect(
      (await get({ date: '2024-10-01', source: 'sentinel-2', search_days: 60 })).result.status,
    ).toBe('usable');
  });

  it('names both regular sources, and today for the latest', async () => {
    serve(landsat('2024-10-30'));
    expect((await get()).result.notice).toBe(
      'No sentinel-2 or landsat pass covers this area within 30 days of today. The newest is from 2024-10-30; pass that day as date to see it.',
    );
    expect((await get({ search_days: 900 })).result.notice).toMatch(
      /search_days.*900.*400.* No sentinel-2 or landsat pass .* 400 days of today\. The newest/,
    );
    expect((await get({ date: '2024-10-30' })).result.status).toBe('usable');
  });

  it('gives no other date where no source has one, as at the pole', async () => {
    serve();
    const { result, text } = await get({ bbox: undefined, latitude: 90, longitude: 0 });
    expect(result.notice).toBe(
      'sentinel-2 and landsat have no image of this area at any date. Their coverage: land and coast, not the poles.',
    );
    expect(text).toContain(result.notice);
    expect((await get({ source: 'naip', date: '2023' })).result.notice).toBe(
      'naip has no image of this area at any date. Its coverage: United States, every 2 to 3 years.',
    );
  });

  it('names the sources that do have images, and one of them has', async () => {
    serve(landsat('2023-06-10'));
    expect((await get({ source: 'naip', date: '2023-06' })).result.notice).toBe(
      'naip has no image of this area at any date. Its coverage: United States, every 2 to 3 years. Set source to landsat, which has images here.',
    );
    expect((await get({ source: 'landsat', date: '2023-06' })).result.status).toBe('usable');
  });

  it('claims nothing about other dates when they could not be looked up', async () => {
    serve();
    network.on(HOT, status(503));
    expect((await get()).result.notice).toMatch(
      /^No sentinel-2 or landsat pass covers this area within 30 days of today\. Raise search_days/,
    );
  });

  it('says when the days lie outside the archive', async () => {
    serve(sentinel2('2026-12-18'));
    const { result } = await get({ date: '2010-05-01', source: 'sentinel-2' });
    expect(result.notice).toBe(
      'No sentinel-2 pass covers this area within 30 days of 2010-05-01. The days searched lie outside the archive: sentinel-2 images run from 2015-06 on. Call imagery_find_scenes with a wider start and end.',
    );
  });

  it('sends the reader of an occasional source to its other dates', async () => {
    serve(painted('naipWest', '2025-10-07'));
    expect((await get({ source: 'naip', date: '2018-06' })).result.notice).toBe(
      'naip has no image of this area near 2018-06-01 to 2018-06-30. Call imagery_find_scenes with sources set to naip for every date it has, or set source to auto.',
    );
    expect((await get({ source: 'disaster_release' })).result.notice).toBe(
      'The searched OpenAerialMap catalog holds no vantor, maxar, or planet image of this area. The NOAA flight index lists no image of this area. Their coverage: Places hit by disasters the publisher chose (vantor, maxar, planet); Areas photographed after selected storms, floods and fires, including outside the United States (noaa). Set source to naip, which has images here.',
    );
  });

  it('names a verified missing disaster event and never says "at all" or "for every date it has" for publishers', async () => {
    const catalogs = recordedCatalogs();
    serve(painted('naipWest', '2025-10-07'));
    network.on(MAXAR_FILES, documentsOf(catalogs));

    // disaster_release over STRIP (inside Floods-Spain-Oct24) with no HOT Maxar scenes.
    const missing = await get({ source: 'disaster_release' });
    expect(missing.result.notice).not.toMatch(/at any date|at all|for every date/);
    expect(missing.result.notice).toContain(
      'The searched OpenAerialMap catalog holds no vantor, maxar, or planet image of this area.',
    );
    expect(missing.result.notice).toContain(
      `Listed event missing from the searched copy here: maxar/Floods-Spain-Oct24 (${MAXAR_URL}/Floods-Spain-Oct24/collection.json).`,
    );
  });

  it('uses searched-copy wording and out-of-range copy note on a date-scoped publisher miss', async () => {
    // Date-scoped maxar call when a later maxar scene exists (>1100 days away) and the searched window lies before 2010-06.
    serve(painted('maxar', '2024-10-31'));
    const dated = await get({ source: 'maxar', date: '2005-01' });
    expect(dated.result.notice).not.toMatch(/at any date|at all|for every date/);
    expect(dated.result.notice).toContain(
      'The searched OpenAerialMap catalog holds no maxar image of this area near 2005-01-01 to 2005-01-31.',
    );
    expect(dated.result.notice).toContain(
      'maxar images in the searched OpenAerialMap copy run from 2010-06 to 2025-11',
    );
    expect(dated.result.notice).toContain(
      'Call imagery_find_scenes with sources set to maxar for the dates in the searched copy, or set source to auto.',
    );
  });

  it('counts the uploads that repeat a publisher, whose original is there', async () => {
    serve(painted('maxarCopy', '2024-10-31'), painted('maxar', '2024-10-31'));
    const { result } = await get({ source: 'oam' });
    expect(result.status).toBe('none');
    expect(result.notice).toContain(
      'Uploads left out because they repeat a maxar image: 1. Set source to maxar to see the originals.',
    );
    expect((await get({ source: 'maxar' })).result.scene?.source).toBe('maxar');
  });
});

describe('the source', () => {
  it('auto is Landsat when Sentinel-2 has no pass, and says so', async () => {
    serve(landsat('2026-12-20'));
    const { result } = await get();
    expect(result).toMatchObject({
      status: 'usable',
      complete: true,
      scene: { scene_id: 'landsat/LC08_198_20261220', m_per_px_native: 30 },
    });
    expect(result.notice).toBe(
      'Sentinel-2 has no pass here in this window, so Landsat at 30 m was used.',
    );
  });

  it('auto stays with cloudy Sentinel-2 passes', async () => {
    serve(landsat('2026-12-20'), sentinel2('2026-12-19', { cloud: 100 }));
    expect((await get()).result.scene?.source).toBe('sentinel-2');
  });

  it('auto is Landsat alone before July 2015', async () => {
    serve(landsat('2015-06-28'), sentinel2('2015-06-29'));
    const { result } = await get({ date: '2015-06-30' });
    expect(result.scene?.source).toBe('landsat');
    expect(result).not.toHaveProperty('notice');
    expect((await get({ date: '2015-07-01' })).result.scene?.source).toBe('sentinel-2');
  });

  it('without a cloud layer has an unknown cloud', async () => {
    serve(painted('maxar', '2024-10-31', { properties: { 'tile:clouds_percent': 7 } }));
    const { result } = await get({ source: 'maxar', size_px: 2048 });
    expect(result).toMatchObject({
      status: 'cloud_unknown',
      complete: true,
      scene: { scene_cloud_percent: 7, cloud_basis: 'provider_only' },
      notice: 'maxar publishes no cloud layer, so cloud over the area was not measured.',
    });
    expect(result.scene).not.toHaveProperty('area_cloud_percent');
  });
});

describe('the size of the picture', () => {
  it('coarser than four sensor pixels says which area shows full detail', async () => {
    serve(painted('maxar', '2024-10-31'));
    const { result } = await get({ source: 'maxar' });
    // 2048 pixels of 0.8 m are 1.64 km.
    expect(result.notice).toContain(
      'The source has 0.8 m pixels and this picture 25.8 m. For full detail, pass an area of 1.6 km or less with size_px 2048.',
    );
    const near = await get({
      source: 'maxar',
      bbox: undefined,
      latitude: 39.42,
      longitude: -0.415,
      size_km: 1.6,
      size_px: 2048,
    });
    expect(near.result.image?.m_per_px).toBeLessThanOrEqual(0.8);
    expect(near.result.notice).not.toContain('full detail');
  });

  it('coarser than four sensor pixels over a small area asks for more pixels alone', async () => {
    serve(sentinel2('2026-12-18'));
    // 2.58 km are 258 pixels of 10 m.
    const { result, text } = await get({ size_px: 64 });
    expect(result.notice).toBe(
      'The source has 10 m pixels and this picture 40.4 m. For full detail, raise size_px to 258.',
    );
    expect(text).toContain(result.notice);
    expect((await get({ size_px: 258 })).result).not.toHaveProperty('notice');
  });

  it('of a place too large for it is that of its center, and the notice says so', async () => {
    serve();
    network.on(GEOCODER, recordedPlace('jamaica'));
    const { result, text } = await get({ bbox: undefined, place: 'Jamaica' });
    expect(result.area.adjusted).toBe('cut_to_center');
    expect(result.notice).toMatch(
      /^The place is over 110 km on a side, so the result covers a 40 km square around its center alone\. Name a town in it or pass a bbox for another part\./,
    );
    expect(text).toContain(result.notice);
    const sized = await get({ bbox: undefined, place: 'Jamaica', size_km: 110 });
    expect(sized.result.notice).not.toContain('The place is over');
  });

  it('of a few sensor pixels says how few, unless it was asked for so small', async () => {
    serve(landsat('2026-12-20'));
    const small = {
      bbox: undefined,
      latitude: 39.42,
      longitude: -0.415,
      size_km: 0.9,
      source: 'landsat',
    };
    // 900 m are 60 pixels of 15 m, the finest a picture gets from 30 m.
    expect((await get({ ...small, size_px: 128 })).result).toMatchObject({
      image: { width_px: 60, m_per_px: 15, enlarged: true },
      notice:
        'The area is only 30 landsat pixels across. Pass a larger area, or use a sharper source.',
    });
    expect((await get({ ...small, size_km: 2, size_px: 64 })).result).not.toHaveProperty('notice');
  });

  it('above the cap is lowered and says so', async () => {
    serve(landsat('2026-12-20'));
    const { result } = await get({ source: 'landsat', size_px: 5000 });
    expect(result.notice).toMatch(/size_px.*5000.*2048/);
    expect(result.image?.width_px).toBe(172);
  });
});

describe('sharper images', () => {
  it('qualifies NOAA tile coverage without fetching any sharper pixels', async () => {
    const bbox = [-85.28, 29.79, -85.27, 29.8] as const;
    serve(painted('landsat', '2026-10-12', { outline: bbox }));
    network.on('noaa-eri-pds.s3.amazonaws.com/', status(403));
    const { result, text } = await get({ bbox, source: 'landsat', date: '2026-10-12' });
    expect(result.sharper?.some((entry) => entry.scene_id.startsWith('noaa/'))).toBe(true);
    expect(result.complete).toBe(false);
    expect(result.notice).toContain('transparent');
    expect(text).toContain(result.notice);
  });

  it.each([
    [0.0001, 0.0001, undefined, undefined],
    [0.0001, 0.015, '2024-10-01', 50],
    [0.015, 0.015, '2024-10-20', 50],
    [0.028, 0.03, '2024-10-20', 93.8],
    [0.015, 0.03, '2024-10-01', 100],
  ] as const)(
    'uses the nearest wide outline, else the widest positive one (%s, %s)',
    async (near, far, day, cover) => {
      const upload = (date: string, width: number, id: string) =>
        painted('drone', date, { id, outline: [-0.43, 39.41, -0.43 + width, 39.411] });
      serve(
        sentinel2('2024-10-26'),
        upload('2024-10-20', near, '67556e969da8040001df9950'),
        upload('2024-10-01', far, '67556e969da8040001df9951'),
      );
      const { result, text } = await get({ date: '2024-10-27' });
      expect(result.sharper).toMatchObject(
        day ? [{ date: day, covers_area_percent: cover, license: 'CC-BY-4.0' }] : [],
      );
      expect(notInText({ result, text })).toEqual([]);
      expect(network.sentTo(HOT_CROPS)).toEqual([]);
    },
  );

  const sharp = [
    painted('maxar', '2024-10-31'),
    painted('planetSouth', '2024-11-02'),
    painted('naipWest', '2023-10-07'),
    painted('drone', '2024-10-01', { id: '67556e969da8040001df9950' }),
  ];

  it('lists the nearest of each source with finer pixels than the picture shown', async () => {
    serve(
      sentinel2('2024-10-26'),
      ...sharp,
      painted('maxar', '2022-10-31', {
        id: '30-120020121320-105001003E84F500',
        properties: { catalog_id: '105001003E84F500' },
      }),
    );
    const { result, text } = await get({ date: '2024-10-27' });
    expect(result.complete).toBe(true);
    expect(result.sharper).toMatchObject([
      { scene_id: 'naip/2023', date: '2023-10-07', m_per_px: 0.6, non_commercial: false },
      {
        scene_id: 'maxar/10300101074E6F00',
        date: '2024-10-31',
        m_per_px: 0.8,
        license: 'CC-BY-NC-4.0',
        non_commercial: true,
      },
      { scene_id: 'planet/9171091', m_per_px: 4.1 },
      { scene_id: 'openaerialmap/67556e969da8040001df9950', license: 'CC-BY-4.0' },
    ]);
    expect(notInText({ result, text })).toEqual([]);
    const [first] = result.sharper ?? [];
    expect((await get({ scene_id: first?.scene_id })).result.scene?.source).toBe('naip');
  });

  it('never hold the picture back', async () => {
    serve(sentinel2('2026-12-18'));
    network.on(HOT, silent());
    const { elapsedMs, result, text } = await get();
    expect(elapsedMs).toBeLessThan(5000);
    expect(result).toMatchObject({ status: 'usable', complete: false });
    expect(result).not.toHaveProperty('sharper');
    expect(result.notice).toBe(
      'Sharper images from naip, vantor, maxar, planet, noaa, and openaerialmap are not listed, because the lookup did not finish. Call imagery_find_scenes with sources set to naip, vantor, maxar, planet, noaa, and openaerialmap for them.',
    );
    expect(text).toContain('sharper: not available');
  });

  it('of the sources that answered are listed beside the names of the others', async () => {
    serve(painted('naipWest', '2025-10-07'));
    network.on(HOT, status(503));
    // Without a picture the lookup is waited for.
    const { result } = await get({ source: 'landsat' });
    expect(result).toMatchObject({
      status: 'none',
      complete: false,
      sharper: [{ scene_id: 'naip/2023' }],
    });
    expect(result.notice).toContain(
      'Sharper images from vantor, maxar, planet, and openaerialmap are not listed',
    );
  });

  it('beside no picture are finer than the coarsest pixels of the sources searched', async () => {
    serve(
      painted('naipWest', '2023-10-07'),
      painted('drone', '2024-10-01', { properties: { gsd: 2 } }),
    );
    const sharperBeside = async (source: string) => {
      const { result } = await get({ source, date: '2024-10-27' });
      expect(result.status).toBe('none');
      return result.sharper?.map(({ m_per_px }) => m_per_px);
    };
    // Vantor has pixels of up to 0.8 m. Of the three publishers, Planet has the coarsest, of up to 4 m.
    expect(await sharperBeside('vantor')).toEqual([0.6]);
    expect(await sharperBeside('disaster_release')).toEqual([0.6, 2]);
  });

  it('are waited for when there is no picture', async () => {
    serve(...sharp);
    network.on(HOT, delayed(6000, catalogOf(sharp.map(({ item }) => item))));
    const { result } = await get({ date: '2024-10-27' });
    expect(result).toMatchObject({ status: 'none', complete: true });
    expect(result.sharper).toHaveLength(4);
  });

  it('waits briefly for sharper images that finish within one second, and keeps them on a repeated call', async () => {
    serve(sentinel2('2024-10-26'), ...sharp);
    network.on(HOT, delayed(400, catalogOf(sharp.map(({ item }) => item))));
    const first = await get({ scene_id: s2Id('2024-10-26') });
    expect(first.result.complete).toBe(true);
    expect(first.result.sharper).toHaveLength(4);
    expect(first.elapsedMs).toBeLessThanOrEqual(1000);

    const sentBeforeRepeat =
      network.sentTo(PLANETARY).length +
      network.sentTo(HOT).length +
      network.sentTo(PLANETARY_CROPS).length +
      network.sentTo(HOT_CROPS).length;
    const second = await get({ scene_id: s2Id('2024-10-26') });
    const sentAfterRepeat =
      network.sentTo(PLANETARY).length +
      network.sentTo(HOT).length +
      network.sentTo(PLANETARY_CROPS).length +
      network.sentTo(HOT_CROPS).length;
    expect(second.result.complete).toBe(true);
    expect(second.result.sharper).toEqual(first.result.sharper);
    expect(sentAfterRepeat - sentBeforeRepeat).toBe(0);
  });

  it('bounds the wait for a slow sharper lookup to one second', async () => {
    serve(sentinel2('2026-12-18'));
    network.on(HOT, silent());
    const { elapsedMs, result } = await get({ scene_id: s2Id('2026-12-18') });
    expect(elapsedMs).toBeLessThanOrEqual(1000);
    expect(result).toMatchObject({ status: 'usable', complete: false });
    expect(result).not.toHaveProperty('sharper');
    expect(result.notice).toContain('Sharper images from');
  });

  it('returns the finished picture when the call deadline runs out during the sharper wait', async () => {
    const clear = sentinel2(daysAgo(5), { cloud: 0 });
    const timed = [
      ...Array.from({ length: 4 }, (_, index) => sentinel2(daysAgo(index + 1), { cloud: 100 })),
      clear,
    ];
    serve(...timed);
    network.on(GEOCODER, delayed(7000, json([match('Paiporta, Valencia, Spain', PAIPORTA)])));
    network.on(PLANETARY, delayed(7000, catalogOf(timed.map(({ item }) => item))));
    const checkCrops = delayed(7000, cropsOf(timed));
    const renderCrop = delayed(19_500, body(pictureOf(clear)));
    network.on(PLANETARY_CROPS, (request) =>
      (cropIn(request).format === 'jpg' ? renderCrop : checkCrops)(request),
    );
    // Paginate HOT at 7 s/page with a non-empty feature so sharperLookup stays in-flight past 49.5 s.
    const filler = painted('maxar', '2024-10-31').item;
    let page = 0;
    network.on(
      HOT,
      delayed(7000, (request) =>
        json({
          features: [{ ...filler, id: `${filler.id}-${++page}` }],
          links: [{ rel: 'next', method: 'GET', href: `https://${HOT}?token=p${page}` }],
        })(request),
      ),
    );
    // 7 s geocode + 7 s search + 7 s round-1 checks + 7 s clear SCL + 7 s damage check + 14.5 s jpg = 49.5 s, leaving 500 ms before the 50 s deadline.
    const { elapsedMs, result } = await callTool<Shown>(
      getImageTool,
      { place: 'Paiporta', source: 'sentinel-2', size_px: 100 },
      undefined,
      runToEnd,
    );
    expect(elapsedMs).toBe(50_000);
    expect(result.status).toBe('usable');
    expect(result.complete).toBe(false);
    expect(result).not.toHaveProperty('sharper');
    expect(result.notice).toContain('Sharper images from');
  });

  it('cancels the sharper wait immediately when the caller leaves', async () => {
    serve(sentinel2('2026-12-18'));
    network.on(HOT, silent());
    const client = new AbortController();
    setTimeout(() => client.abort(), 200);
    const { code, elapsedMs } = await failingCall(
      getImageTool,
      { bbox: [...STRIP], size_px: 100, scene_id: s2Id('2026-12-18') },
      client.signal,
    );
    expect(code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(elapsedMs).toBeLessThan(500);
  });
});

describe('a search cut at 10,000 records', () => {
  it('says from which day on it is whole, and an earlier date reaches the days before', async () => {
    // Forty records a day from 2026-12-22 back, all of one pass. The 10,000th is the last of the 250th day, 2026-04-17, so the 249 days from 2026-04-18 on are whole.
    const template = landsat('2026-12-20').item;
    const items = Array.from({ length: 10_040 }, (_, index): Item => {
      const day = daysAgo(Math.floor(index / 40) + 1);
      return {
        ...template,
        id: `LC08_L2SP_198033_${day.replaceAll('-', '')}_02_T1`,
        properties: { ...template.properties, datetime: `${day}T10:37:22Z` },
      };
    });
    serve();
    network.on(PLANETARY, (request) => {
      const { datetime, limit, token } = searchIn(request);
      const [, until = ''] = datetime.split('/');
      const found = items.filter(({ properties }) => String(properties.datetime) <= until);
      const start = Number(token ?? 0);
      const next = { rel: 'next', method: 'POST', body: { token: String(start + limit) } };
      return json({ features: found.slice(start, start + limit), links: [next] })(request);
    });
    network.on(PLANETARY_CROPS, status(404));
    const { result } = await get({ bbox: STRIP, source: 'landsat', search_days: 400 });
    expect(result).toMatchObject({ status: 'none', complete: false, not_checked: 209 });
    expect(result.notice).toContain(
      'The search stopped at 10000 records, so passes before 2026-04-18 are missing. Pass a smaller area or an earlier date to reach them.',
    );
    const earlier = await get({ bbox: STRIP, source: 'landsat', date: '2026-04-17' });
    expect(earlier.result.skipped.map(({ date }) => date)).toContain('2026-04-17');
  });
});

describe('a Planetary Computer that is down', () => {
  const open = () => {
    serve();
    network.on(EARTH_SEARCH, earthSearchOf(earthItem('firstCollection')));
    network.on(
      FIRST_FILES,
      openTiles({
        S2A_T30SYJ_20241026T105409_L2A: {
          epsg: 32_630,
          origin: [718_000, 4_372_000],
          pixelM: 40,
          sizePx: 256,
          files: { SCL: 4, B04: 2000, TCI: [200, 40, 40] },
        },
      }),
    );
  };

  it.each([
    ['answers 503', status(503)],
    ['never answers', silent()],
  ])('and %s leaves the same pass, read from the open files', async (_, reply) => {
    open();
    network.on(PLANETARY, reply);
    const { pictures, result, text } = await get({ date: '2024-10-27', source: 'sentinel-2' });
    expect(result).toMatchObject({
      status: 'usable',
      scene: { scene_id: 'sentinel-2/S2A_20241026T105131_R051', served_by: 'earth_search' },
      image: {
        source_urls: [
          'https://e84-earth-search-sentinel-data.s3.us-west-2.amazonaws.com/sentinel-2-c1-l2a/30/S/YJ/2024/10/S2A_T30SYJ_20241026T105409_L2A/TCI.tif',
        ],
      },
    });
    expect(result.notice).toContain(
      'Planetary Computer did not answer, so the same pass was read from the Earth Search copy.',
    );
    expect(notInText({ result, text })).toEqual([]);
    const [red = 0, green = 0] = pixelAt(decodeJpeg(pictures[0] ?? new Uint8Array()), 50, 2);
    expect(red).toBeGreaterThan(green + 100);
  });

  it('for crops alone keeps the pass it had found', async () => {
    open();
    const id = 'S2A_MSIL2A_20241026T105131_R051_T30SYJ_20241026T150453';
    network.on(PLANETARY, catalogOf([sentinel2('2024-10-26', { id }).item]));
    network.on(PLANETARY_CROPS, status(503));
    const { result } = await get({ date: '2024-10-27', source: 'sentinel-2' });
    expect(result.scene).toMatchObject({
      scene_id: 'sentinel-2/S2A_20241026T105131_R051',
      served_by: 'earth_search',
    });
  });
});

describe('a failure', () => {
  it.each(SHARED_REASONS)('of the kind $reason says what to do next', async (kind) => {
    kind.arrange?.(network);
    const { code, data, message, text } = await failingCall(getImageTool, {
      ...workingArgs({ date: '2024-10-29' }),
      ...kind.args,
    });
    expect(data.reason).toBe(kind.reason);
    expect(code).toBe(kind.code);
    expect(message).toMatch(kind.message);
    expect((data.recovery as { hint: string }).hint).toMatch(kind.recovery);
    expect(text).toMatch(kind.recovery);
  });

  it('of a size above the cap comes where the server refuses such sizes', async () => {
    const strict = await withStrictLimits(
      async () => (await import('@/mcp-server/tools/definitions/get-image.tool.js')).getImageTool,
    );
    const { data, message, text } = await failingCall(strict, workingArgs({ size_px: 4096 }));
    expect(data.reason).toBe('over_limit');
    expect(message).toMatch(/size_px.*2048/);
    expect(text).toContain('Lower the field named in this message to its cap');
  });

  it('of a server at work says how long to wait', async () => {
    serve(landsat('2026-12-20'));
    const free = fillRasterSlots();
    const { code, data, text } = await failing({ source: 'landsat' });
    free();
    expect(code).toBe(JsonRpcErrorCode.RateLimited);
    expect(data).toMatchObject({ reason: 'server_busy', retryAfter: expect.any(Number) });
    expect(text).toContain('Wait the number of seconds in retryAfter');
  });

  it('of the clock during the picture is deadline_exceeded', async () => {
    // Search 7 s, two batches of checks 8.5 s and more, and then a picture that never comes: 25 s of tries end after 50 s.
    const slow = (day: string, cloud: number) => {
      let asked = 0;
      return landsat(day, {
        cloud,
        crops: ({ format }) => (format === 'jpg' || asked++ === 0) && silent(),
      });
    };
    const scenes = [
      ...Array.from({ length: 8 }, (_, index) => slow(daysAgo(index + 1), 100)),
      slow(daysAgo(9), 0),
    ];
    serve(...scenes);
    network.on(PLANETARY, delayed(7000, catalogOf(scenes.map(({ item }) => item))));
    const { data, elapsedMs, message } = await failing({ bbox: STRIP, source: 'landsat' });
    expect(data.reason).toBe('deadline_exceeded');
    expect(message).toBe('The time for one call ran out before the picture was made.');
    expect(elapsedMs).toBeLessThanOrEqual(50_100);
  });

  it('of the caller, who leaves, ends the call', async () => {
    serve(landsat('2026-12-20', { crops: () => silent() }));
    const leaving = AbortSignal.abort(new DOMException('The caller left.', 'AbortError'));
    await expect(callTool(getImageTool, { bbox: [...PAIPORTA] }, leaving)).rejects.toThrow();
    expect(network.sentTo(PLANETARY_CROPS)).toEqual([]);
  });
});

it('a box is read from text and from four named edges', async () => {
  serve(sentinel2('2026-12-18'));
  const [west, south, east, north] = PAIPORTA;
  for (const bbox of [
    '-0.43, 39.41, -0.4, 39.433',
    '[-0.43; 39.41; -0.4; 39.433]',
    '−0.43 39.41 −0.4 39.433',
    { west, south, east, north },
  ]) {
    expect((await get({ bbox })).result.area.bbox).toEqual(PAIPORTA);
  }
  expect(network.sentTo(HOT_CROPS)).toEqual([]);
  expect(cropIn(network.sentTo(PLANETARY_CROPS)[0] as never).bbox).toEqual(PAIPORTA);
  network.on(HOT, json({ features: [] }));
});
