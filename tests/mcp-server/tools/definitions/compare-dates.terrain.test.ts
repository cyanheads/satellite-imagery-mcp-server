/**
 * @fileoverview Tests of what the surface water record and the elevation do to the open water that `imagery_compare_dates` measures, from the files of all layers to both surfaces of the answer. The earlier pass shows dry fields. The ground in question fills the east half of the later one: 2 square kilometers.
 * @module tests/mcp-server/tools/definitions/compare-dates.terrain.test
 */

import { describe, expect, it, vi } from 'vitest';
import { compareDatesTool } from '@/mcp-server/tools/definitions/compare-dates.tool.js';
import { catalogOf, PLANETARY } from '../../../helpers/catalog.js';
import {
  type Compared,
  compare,
  compareDays,
  compareSlowly,
  landsat,
  network,
  radar,
  sentinel2,
  serve,
  useComparison,
} from '../../../helpers/comparison.js';
import {
  EARTH_SEARCH,
  earthItem,
  earthSearchOf,
  FIRST_FILES,
} from '../../../helpers/earth-search.js';
import { body, delayed, silent, status } from '../../../helpers/fake-network.js';
import { runWithFiles } from '../../../helpers/file-clock.js';
import { openTiles } from '../../../helpers/open-tiles.js';
import {
  isElevation,
  isRecord,
  type Paint,
  SQUARE,
  UNDATED_TILES,
} from '../../../helpers/painted-scenes.js';
import { cropIn, PICTURE, PLANETARY_CROPS } from '../../../helpers/renderer.js';
import { notInText } from '../../../helpers/shown-in-text.js';
import { callTool } from '../../../helpers/tool-call.js';
import {
  below,
  eastHalf,
  FLOOD,
  FULL_RESERVOIR,
  filesOf,
  GLINTING_LAKE,
  GLINTING_SEA,
  GORGE_RIVER,
  LAND,
  NEW_RESERVOIR,
  SHADE_CLASSED_AS_WATER,
  SHADED_SLOPE,
  STRAIT,
  serveStrait,
  type WaterGround,
  type WaterSource,
} from '../../../helpers/water-ground.js';

useComparison();

const SOURCES = ['sentinel-2', 'landsat'] as const;
const BEFORE = '2024-10-26';
const AFTER = '2024-11-10';
const WATER = { bbox: SQUARE, change: 'open_water' };

const RECORD_CREDIT = 'Source: EC JRC/Google. Pekel et al., Nature 540, 418-422 (2016)';
const SLOPE_CREDIT =
  'Produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved';
const NO_RECORD =
  'The surface water record could not be read, so the change can miss water under sun glint or on shaded slopes. Send the same call again to read it.';
const NO_ELEVATION =
  'The elevation data could not be read, so the change can count shaded slopes as water. Send the same call again to read it.';

const passOf = (source: WaterSource, day: string, paint: Record<string, Paint>) =>
  source === 'landsat' ? landsat(day, { paint }) : sentinel2(day, { paint });
/** Dry fields before, and the ground after. */
const passesOf = (source: WaterSource, ground: WaterGround) => [
  passOf(source, BEFORE, filesOf(source, LAND)),
  passOf(source, AFTER, eastHalf(source, ground)),
];
const cropsRead = () => network.sentTo(PLANETARY_CROPS).map(cropIn);

describe.each(SOURCES)('open water gained from %s', (source) => {
  it.each([
    ['is a lake under sun glint', GLINTING_LAKE, 2],
    ['is the open sea under sun glint, which has no figure in the record', GLINTING_SEA, 2],
    ['is no slope in shade', SHADED_SLOPE, 0],
    ['is a flood on flat ground that seldom held water', FLOOD, 2],
    ['is a river between steep banks that is usually water', GORGE_RIVER, 2],
    ['is the upper shore of a full reservoir, which seldom held water', FULL_RESERVOIR, 2],
    ['is a new reservoir on hills that the sun reaches', NEW_RESERVOIR, 2],
  ])('%s', async (_, ground, km2) => {
    serve(passesOf(source, ground), below(ground));
    const { result, text } = await compare({ ...WATER, source });
    expect(result.change).toMatchObject({
      status: 'measured',
      changed_km2: km2,
      compared_percent: 100,
      before_km2: 0,
      after_km2: km2,
      classes: [{ key: 'gained', km2 }, { km2: 0 }, { km2: 0 }],
    });
    expect(result).toMatchObject({ complete: true });
    expect(result).not.toHaveProperty('notice');
    expect(notInText({ result, text })).toEqual([]);
  });
});

it.each([
  ['a lake under sun glint', GLINTING_LAKE, 2],
  ['a slope in shade', SHADED_SLOPE, 0],
])('open water lost goes by the same layers: %s', async (_, ground, km2) => {
  serve(
    [
      passOf('landsat', BEFORE, eastHalf('landsat', ground)),
      passOf('landsat', AFTER, filesOf('landsat', LAND)),
    ],
    below(ground),
  );
  const { result } = await compare({ ...WATER, source: 'landsat' });
  expect(result.change).toMatchObject({ changed_km2: km2, before_km2: km2, after_km2: 0 });
});

it('open water goes by the sun of each date', async () => {
  // The source calls the slope water on both dates. It faces north: the sun reaches it in July, and not in December.
  const [summer, winter] = ['2024-07-16', '2024-12-16'];
  serve(
    [summer, winter].map((day) =>
      passOf('landsat', day, eastHalf('landsat', SHADE_CLASSED_AS_WATER)),
    ),
    below(SHADE_CLASSED_AS_WATER),
  );
  const { result } = await compareDays(summer, winter, { ...WATER, source: 'landsat' });
  expect(result.change).toMatchObject({ before_km2: 2, after_km2: 0 });
});

it('open water names its rule, and credits both layers it goes by', async () => {
  serve(passesOf('sentinel-2', FLOOD), below(FLOOD));
  const { result, text } = await compare({ ...WATER, source: 'sentinel-2' });
  expect(result.change?.method).toMatchObject({
    threshold:
      "MNDWI above 0, on ground with green reflectance under 0.2 or classed as water by the source. Slopes over 5% count only where the JRC surface water record ever saw water, or where the source classes them as water and the sun reaches them. Also ground classed as water with SWIR 1 reflectance under 0.1 that is water in 50% or more of the record's observations, or open sea. Snow and ice never count.",
    caveat:
      'Misses muddy or shallow water, water under trees, and new water on shaded slopes. Dark lava and deep shadow on flat ground, as between tall buildings, can count as water. In a salt lake it can miss bright shallow water and count wet salt crust, and landsat can class a bright shore as cloud, shadow, or snow, which leaves it out. Look at a picture of the same pass there.',
    credits: ['Contains modified Copernicus Sentinel data 2024', RECORD_CREDIT, SLOPE_CREDIT],
  });
  expect(notInText({ result, text })).toEqual([]);
});

it('ground without elevation counts as flat, and a layer that holds nothing gets no credit', async () => {
  serve(passesOf('sentinel-2', SHADED_SLOPE), { tiles: [] });
  const { result } = await compare({ ...WATER, source: 'sentinel-2' });
  expect(result.change).toMatchObject({
    changed_km2: 2,
    method: { credits: ['Contains modified Copernicus Sentinel data 2024'] },
  });
  expect(result).toMatchObject({ complete: true });
  expect(result).not.toHaveProperty('notice');
});

describe('a layer that cannot be read', () => {
  it.each([
    ['the record misses glinting water', isRecord, GLINTING_LAKE, 0, NO_RECORD, [SLOPE_CREDIT]],
    ['the elevation counts shade', isElevation, SHADED_SLOPE, 2, NO_ELEVATION, [RECORD_CREDIT]],
  ])(
    'such as %s, says so, and the same call reads it later',
    async (_, isMissing, ground, km2, notice, credits) => {
      const passes = passesOf('landsat', ground);
      serve(passes, { ...below(ground), crops: (crop) => isMissing(crop) && status(503) });
      const args = { ...WATER, source: 'landsat' };
      const { result, text } = await compare(args);
      expect(result).toMatchObject({
        change: { status: 'measured', changed_km2: km2 },
        complete: false,
        notice,
      });
      expect(result.change?.method.credits.slice(1)).toEqual(credits);
      expect(notInText({ result, text })).toEqual([]);

      serve(passes, below(ground));
      const { result: again } = await compare(args);
      expect(again.change?.changed_km2).toBe(2 - km2);
      expect(again).toMatchObject({ complete: true });
      expect(again).not.toHaveProperty('notice');
    },
  );

  it('is named beside the other one, and flat ground is measured without both', async () => {
    serve(passesOf('landsat', FLOOD), { crops: () => status(404) });
    const { result, text } = await compare({ ...WATER, source: 'landsat' });
    expect(result).toMatchObject({
      change: { status: 'measured', changed_km2: 2 },
      complete: false,
      notice: `${NO_RECORD} ${NO_ELEVATION}`,
    });
    expect(result.change?.method.credits).toHaveLength(1);
    expect(notInText({ result, text })).toEqual([]);
  });

  it('is no matter to a change that cannot be measured', async () => {
    serve([landsat(BEFORE, { cloud: 100 }), landsat(AFTER)], {
      crops: (crop) => isElevation(crop) && status(503),
    });
    const { result } = await compare({ ...WATER, source: 'landsat' });
    expect(cropsRead().filter(isElevation)).not.toEqual([]);
    expect(result.change).toMatchObject({
      status: 'not_measured',
      reason: 'no_common_clear_ground',
    });
    expect(result.complete).toBe(true);
    expect(result.notice).not.toContain('could not be read');
    expect(result.change?.method.credits).toHaveLength(1);
  });
});

describe('layers that never answer', () => {
  it('leave time for the change', async () => {
    // A search of 7 s, a check of 8.5 s and more, and pictures of 19 s: 15 s are left, and the tries of one read take 25 s.
    const slow = passesOf('landsat', FLOOD).map((scene) => {
      let checks = 0;
      return {
        ...scene,
        crops: ({ assets, format }: ReturnType<typeof cropIn>) => {
          if (format === 'jpg') return delayed(19_000, body(PICTURE));
          return assets.length === 1 && checks++ === 0 && silent();
        },
      };
    });
    serve(slow, { crops: silent });
    const items = [...slow.map(({ item }) => item), ...Object.values(UNDATED_TILES)];
    network.on(PLANETARY, delayed(7000, catalogOf(items)));
    const { elapsedMs, pictures, result, text } = await compareSlowly({
      ...WATER,
      source: 'landsat',
    });
    expect(elapsedMs).toBeLessThanOrEqual(50_000);
    expect(cropsRead().filter(isElevation)).toHaveLength(1);
    expect(pictures).toHaveLength(3);
    expect(result).toMatchObject({
      change: { status: 'measured', changed_km2: 2 },
      complete: false,
      notice: `${NO_RECORD} ${NO_ELEVATION}`,
    });
    expect(notInText({ result, text })).toEqual([]);
  });

  it('leave the change between the Earth Search copies of Sentinel-2 standing', async () => {
    const copyOn = (day: string) => {
      const text = JSON.stringify(earthItem('firstCollection'))
        .replaceAll('20241026', day.replaceAll('-', ''))
        .replaceAll('2024-10-26', day);
      return JSON.parse(text) as ReturnType<typeof earthItem>;
    };
    const originalOn = (day: string) => {
      const date = day.replaceAll('-', '');
      return sentinel2(day, {
        id: `S2A_MSIL2A_${date}T105131_R051_T30SYJ_${date}T150453`,
        crops: () => status(503),
      });
    };
    const tileOf = (ground: WaterGround) => ({
      epsg: 32_630,
      origin: [718_000, 4_372_000] as const,
      pixelM: 40,
      sizePx: 256,
      // The picture, the backdrop of the map, and the band that tells a damaged pass.
      files: { ...filesOf('sentinel-2', ground), TCI: [90, 90, 90], B8A: 4000, B04: 2000 },
    });
    serve([originalOn(BEFORE), originalOn(AFTER)], { crops: silent });
    network.on(EARTH_SEARCH, earthSearchOf(copyOn(BEFORE), copyOn(AFTER)));
    network.on(
      FIRST_FILES,
      openTiles({
        S2A_T30SYJ_20241026T105409_L2A: tileOf(LAND),
        S2A_T30SYJ_20241110T105409_L2A: tileOf(FLOOD),
      }),
    );
    // The tries of one read take 25 s. The clock skips them once the last band is asked for.
    const isDue = () =>
      network.sentTo(FIRST_FILES).some(({ url }) => url.pathname.endsWith('B8A.tif'));
    const args = { ...WATER, source: 'sentinel-2', event_date: '2024-10-29', size_px: 100 };
    const { result, text } = await callTool<Compared>(compareDatesTool, args, undefined, (run) =>
      runWithFiles(run, { isDue, ms: 25_000 }),
    );
    expect(result).toMatchObject({
      change: { status: 'measured', changed_km2: 4 },
      complete: false,
    });
    expect(result.notice).toContain(`${NO_RECORD} ${NO_ELEVATION}`);
    expect(notInText({ result, text })).toEqual([]);
  });

  it('are given up when a pass cannot be read, and are not asked again', async () => {
    const [before, after] = passesOf('landsat', FLOOD);
    if (!before || !after) throw new Error('Two passes are needed.');
    const isBand = ({ assets }: ReturnType<typeof cropIn>) => assets.includes('swir16');
    const failing = {
      ...after,
      crops: (crop: ReturnType<typeof cropIn>) => isBand(crop) && status(503),
    };
    serve([before, failing], { crops: silent });
    const { result } = await compareSlowly({ ...WATER, source: 'landsat' });
    expect(result.change).toMatchObject({ status: 'not_measured', reason: 'not_finished' });
    // A read that goes on is tried again after 20 s.
    expect(cropsRead().filter(isRecord)).toHaveLength(1);
    expect(cropsRead().filter(isElevation)).toHaveLength(1);
  });
});

it.each([
  ['burned_area', []],
  ['vegetation', []],
  ['new_water_radar', ['data', 'seasonality']],
])('%s reads no layer of the open water rule', async (change, undated) => {
  serve([sentinel2(BEFORE), sentinel2(AFTER), radar('2024-10-20'), radar('2024-11-01')]);
  const { result } = await compare({ bbox: SQUARE, change });
  expect(result.change?.status).toBe('measured');
  const isUndated = (asset: string) => /^(?:data|seasonality|transitions|occurrence)$/.test(asset);
  expect(
    cropsRead()
      .flatMap(({ assets }) => assets.filter(isUndated))
      .sort(),
  ).toEqual(undated);
});

it('open water across the 180° meridian goes by the layers of both sides', async () => {
  serveStrait(network, AFTER, BEFORE);
  const { result, text } = await compareDays(BEFORE, AFTER, {
    bbox: STRAIT,
    change: 'open_water',
    source: 'landsat',
  });
  // The lake fills 71 of 106 columns, and the slope beside it the others.
  expect(result.change?.classes[0]).toMatchObject({ key: 'gained', percent_of_compared: 67 });
  expect(result).toMatchObject({ complete: true });
  expect(notInText({ result, text })).toEqual([]);
});

it('a caller who leaves while the layers are read ends the call, and nothing more is asked for', async () => {
  serve(passesOf('landsat', FLOOD), { crops: silent });
  const leaving = new AbortController();
  setTimeout(() => leaving.abort(new DOMException('The caller left.', 'AbortError')), 3000);
  const args = { ...WATER, size_px: 100, source: 'landsat', before: BEFORE, after: AFTER };
  await expect(callTool(compareDatesTool, args, leaving.signal)).rejects.toThrow(
    'The caller left.',
  );
  const asked = network.sent.length;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(network.sent).toHaveLength(asked);
});
