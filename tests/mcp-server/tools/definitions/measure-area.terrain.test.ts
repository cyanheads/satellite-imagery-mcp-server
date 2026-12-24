/**
 * @fileoverview Tests of what the surface water record and the elevation do to the open water of `imagery_measure_area`, from the files of all layers to both surfaces of the answer. The ground in question fills the east half of a square of 2.00 km: 2 square kilometers, or half of the clear ground.
 * @module tests/mcp-server/tools/definitions/measure-area.terrain.test
 */

import { describe, expect, it, vi } from 'vitest';
import { measureAreaTool } from '@/mcp-server/tools/definitions/measure-area.tool.js';
import { catalogOf, PLANETARY } from '../../../helpers/catalog.js';
import {
  EARTH_SEARCH,
  earthItem,
  earthSearchOf,
  FIRST_FILES,
} from '../../../helpers/earth-search.js';
import { delayed, silent, status } from '../../../helpers/fake-network.js';
import { runWithFiles } from '../../../helpers/file-clock.js';
import {
  landsat,
  type Measured,
  measure,
  measureSlowly,
  network,
  sentinel2,
  serve,
  strips,
  useMeasuring,
} from '../../../helpers/measuring.js';
import { openTiles } from '../../../helpers/open-tiles.js';
import { isElevation, isRecord, SQUARE, UNDATED_TILES } from '../../../helpers/painted-scenes.js';
import { type AskedCrop, cropIn, PLANETARY_CROPS } from '../../../helpers/renderer.js';
import { fillRasterSlots } from '../../../helpers/shared-reasons.js';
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

useMeasuring();

const SOURCES = ['sentinel-2', 'landsat'] as const;
const DAY = '2020-07-16';
const JULY = { measure: 'open_water', start: '2020-07', end: '2020-07' };

const RECORD_CREDIT = 'Source: EC JRC/Google. Pekel et al., Nature 540, 418-422 (2016)';
const SLOPE_CREDIT =
  'Produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved';
const NO_RECORD =
  'The surface water record could not be read, so water_record is left out and the rows can miss water under sun glint or on shaded slopes. Send the same call again to read it.';
const NO_ELEVATION =
  'The elevation data could not be read, so the rows can count shaded slopes as water. Send the same call again to read it.';

const passOf = (source: WaterSource, ground: WaterGround, day = DAY) => {
  const paint = eastHalf(source, ground);
  return source === 'landsat' ? landsat(8, day, { paint }) : sentinel2(day, { paint });
};
const measureIn = (source: WaterSource) => measure({ ...JULY, bbox: SQUARE, source });
/** Crops of the undated layers a test asked for. */
const undatedCrops = () => {
  const crops = network.sentTo(PLANETARY_CROPS).map(cropIn);
  return { record: crops.filter(isRecord), elevation: crops.filter(isElevation) };
};
/** The record is read twice for Sentinel-2: on the 100 columns of the rows, and on 66 of 30 m for `water_record`. */
const isForRows = (crop: AskedCrop) => isRecord(crop) && crop.width === 100;
const isForWaterRecord = (crop: AskedCrop) => isRecord(crop) && crop.width === 66;

describe.each(SOURCES)('open water from %s', (source) => {
  it.each([
    ['is a lake under sun glint', GLINTING_LAKE, 2],
    ['is the open sea under sun glint, which has no figure in the record', GLINTING_SEA, 2],
    ['is no slope in shade', SHADED_SLOPE, 0],
    ['is a flood on flat ground that seldom held water', FLOOD, 2],
    ['is a river between steep banks that is usually water', GORGE_RIVER, 2],
    ['is the upper shore of a full reservoir, which seldom held water', FULL_RESERVOIR, 2],
    ['is a new reservoir on hills that the sun reaches', NEW_RESERVOIR, 2],
  ])('%s', async (_, ground, km2) => {
    serve([passOf(source, ground)], below(ground));
    const { result, text } = await measureIn(source);
    expect(result.rows).toMatchObject([{ clear_percent: 100, km2, percent_of_clear: 25 * km2 }]);
    expect(result).toMatchObject({ complete: true });
    expect(result).not.toHaveProperty('notice');
    expect(result.method.credits).toEqual([result.credit, RECORD_CREDIT, SLOPE_CREDIT]);
    expect(notInText({ result, text })).toEqual([]);
  });
});

describe('a slope that the source calls water and that never was', () => {
  // At the time of the passes the sun stands 25 degrees high in December, and 64 degrees in July.
  const FACING_SOUTH = { ...SHADE_CLASSED_AS_WATER, slopePercent: 52 };

  it.each([
    ['is shade where it faces away from the winter sun', '2020-12-16', SHADE_CLASSED_AS_WATER, 0],
    ['is water where it faces the winter sun', '2020-12-16', FACING_SOUTH, 2],
    ['is water where the summer sun reaches it', '2020-07-16', SHADE_CLASSED_AS_WATER, 2],
  ])('%s', async (_, day, ground, km2) => {
    serve([passOf('landsat', ground, day)], below(ground));
    const span = { start: day, end: day };
    const { result } = await measure({ ...JULY, ...span, bbox: SQUARE, source: 'landsat' });
    expect(result).toMatchObject({ rows: [{ date: day, km2 }], complete: true });
  });

  it('is judged by the sun of each pass', async () => {
    const days = ['2020-07-16', '2020-12-16'];
    serve(
      days.map((day) => passOf('landsat', SHADE_CLASSED_AS_WATER, day)),
      below(SHADE_CLASSED_AS_WATER),
    );
    const span = { start: '2020-07', end: '2020-12' };
    const { result } = await measure({ ...JULY, ...span, bbox: SQUARE, source: 'landsat' });
    expect(result.rows).toMatchObject([{ km2: 2 }, { km2: 0 }]);
  });
});

describe('usual water under cloud', () => {
  const CLOUD = 22_280;
  /** The lake fills the east half. Cloud lies over a strip that starts in the given percent of the way to the east. */
  const lakeWithCloudFrom = (from: number, day = DAY) => {
    const { qa_pixel: classes, ...bands } = eastHalf('landsat', GLINTING_LAKE);
    if (typeof classes !== 'function') throw new Error('The class layer is painted by place.');
    const qa_pixel = (east: number, south: number) =>
      east >= from && east < from + 20 ? CLOUD : classes(east, south);
    return landsat(8, day, { paint: { ...bands, qa_pixel } });
  };
  const args = { ...JULY, bbox: SQUARE, source: 'landsat', min_clear_percent: 50 };

  it('is named for the rows that miss it, with the way to other passes', async () => {
    serve(
      [
        lakeWithCloudFrom(80),
        landsat(8, '2020-08-17', { paint: eastHalf('landsat', GLINTING_LAKE) }),
      ],
      below(GLINTING_LAKE),
    );
    const { result, text } = await measure({ ...args, end: '2020-08' });
    // Of the 33 columns of the lake the cloud hides 13.
    expect(result.rows).toMatchObject([
      { date: DAY, km2: 1.21, usual_water_clear_percent: 60.6 },
      { date: '2020-08-17', km2: 2, usual_water_clear_percent: 100 },
    ]);
    expect(result).toMatchObject({
      complete: true,
      notice: `Cloud, or sun glint that the source takes for cloud, hid over 10% of the usual water on ${DAY}, so km2 misses part of it there. Set every to pass over the same months to see their other passes.`,
    });
    expect(notInText({ result, text })).toEqual([]);
  });

  it('is named without that advice when the rows are the passes already', async () => {
    serve([lakeWithCloudFrom(80)], below(GLINTING_LAKE));
    const { result } = await measure({ ...args, every: 'pass' });
    expect(result.notice).toBe(
      `Cloud, or sun glint that the source takes for cloud, hid over 10% of the usual water on ${DAY}, so km2 misses part of it there.`,
    );
  });

  it('is not named for cloud over dry ground', async () => {
    serve([lakeWithCloudFrom(10)], below(GLINTING_LAKE));
    const { result } = await measure(args);
    expect(result.rows).toMatchObject([{ km2: 2, usual_water_clear_percent: 100 }]);
    expect(result).not.toHaveProperty('notice');
  });
});

describe('ground that a layer holds nothing for', () => {
  it('counts as flat without elevation, which gets no credit then', async () => {
    serve([passOf('landsat', SHADED_SLOPE)], { ...below(SHADED_SLOPE), tiles: ['record'] });
    const { result } = await measureIn('landsat');
    expect(result).toMatchObject({ rows: [{ km2: 2 }], complete: true });
    expect(result).not.toHaveProperty('notice');
    expect(result.method.credits).toEqual([result.credit, RECORD_CREDIT]);
  });

  it('is not usually water where the record has no figure, which gets no credit then', async () => {
    serve([passOf('landsat', GLINTING_LAKE)], { occurrence: 255 });
    const { result } = await measureIn('landsat');
    expect(result).toMatchObject({
      rows: [{ km2: 0 }],
      complete: true,
      notice: 'The surface water record holds nothing for this area, so water_record is left out.',
    });
    expect(result.method.credits).toEqual([result.credit, SLOPE_CREDIT]);
  });
});

describe('the record that cannot be read', () => {
  it('for the rows alone leaves water_record, and the same call reads it later', async () => {
    serve([passOf('sentinel-2', GLINTING_LAKE)], {
      ...below(GLINTING_LAKE),
      crops: (crop) => isForRows(crop) && status(503),
    });
    const { result, text } = await measureIn('sentinel-2');
    expect(result).toMatchObject({
      rows: [{ km2: 0 }],
      water_record: { usual_water_km2: 2 },
      complete: false,
      notice:
        'The surface water record could not be read, so the rows can miss water under sun glint or on shaded slopes. Send the same call again to read it.',
    });
    expect(result.method.credits).toEqual([result.credit, RECORD_CREDIT, SLOPE_CREDIT]);
    expect(notInText({ result, text })).toEqual([]);

    serve([passOf('sentinel-2', GLINTING_LAKE)], below(GLINTING_LAKE));
    const { result: again } = await measureIn('sentinel-2');
    expect(again).toMatchObject({ rows: [{ km2: 2 }], complete: true });
    expect(again).not.toHaveProperty('notice');
  });

  it('for water_record alone leaves the rows whole, with the credit of the record', async () => {
    serve([passOf('sentinel-2', GLINTING_LAKE)], {
      ...below(GLINTING_LAKE),
      crops: (crop) => isForWaterRecord(crop) && status(503),
    });
    const { result, text } = await measureIn('sentinel-2');
    expect(result).toMatchObject({
      rows: [{ km2: 2 }],
      complete: false,
      notice:
        'The surface water record could not be read, so water_record is left out. Send the same call again to read it.',
    });
    expect(result).not.toHaveProperty('water_record');
    expect(result.method.credits).toEqual([result.credit, RECORD_CREDIT, SLOPE_CREDIT]);
    expect(notInText({ result, text })).toEqual([]);
  });

  it('leaves a new reservoir on hills that the sun reaches', async () => {
    serve([passOf('landsat', NEW_RESERVOIR)], {
      ...below(NEW_RESERVOIR),
      crops: (crop) => isRecord(crop) && status(503),
    });
    const { result } = await measureIn('landsat');
    expect(result).toMatchObject({ rows: [{ km2: 2 }], complete: false, notice: NO_RECORD });
  });

  it.each([503, 404])('because of HTTP %d misses a river between steep banks', async (code) => {
    serve([passOf('landsat', GORGE_RIVER)], {
      ...below(GORGE_RIVER),
      crops: (crop) => isRecord(crop) && status(code),
    });
    const { result, text } = await measureIn('landsat');
    expect(result).toMatchObject({ rows: [{ km2: 0 }], complete: false, notice: NO_RECORD });
    expect(result.method.credits).toEqual([result.credit, SLOPE_CREDIT]);
    expect(notInText({ result, text })).toEqual([]);
  });
});

it('the elevation that cannot be read counts shaded slopes as water, and says so', async () => {
  serve([passOf('landsat', SHADED_SLOPE)], {
    ...below(SHADED_SLOPE),
    crops: (crop) => isElevation(crop) && status(503),
  });
  const { result, text } = await measureIn('landsat');
  expect(result).toMatchObject({ rows: [{ km2: 2 }], complete: false, notice: NO_ELEVATION });
  expect(result.method.credits).toEqual([result.credit, RECORD_CREDIT]);
  expect(notInText({ result, text })).toEqual([]);

  serve([passOf('landsat', SHADED_SLOPE)], below(SHADED_SLOPE));
  const { result: again } = await measureIn('landsat');
  expect(again).toMatchObject({ rows: [{ km2: 0 }], complete: true });

  // The record still tells a lake.
  serve([passOf('landsat', GLINTING_LAKE)], {
    ...below(GLINTING_LAKE),
    crops: (crop) => isElevation(crop) && status(503),
  });
  const { result: ofLake } = await measureIn('landsat');
  expect(ofLake).toMatchObject({ rows: [{ km2: 2 }], notice: NO_ELEVATION });
});

describe('both layers', () => {
  it('that fail leave the rule of the index, and a notice for each', async () => {
    serve([passOf('landsat', FLOOD)], { ...below(FLOOD), crops: () => status(503) });
    const { result, text } = await measureIn('landsat');
    expect(result).toMatchObject({
      rows: [{ km2: 2 }],
      complete: false,
      notice: `${NO_RECORD} ${NO_ELEVATION}`,
    });
    expect(result.method.credits).toEqual([result.credit]);
    expect(notInText({ result, text })).toEqual([]);
  });

  it('that never answer leave time for the rows', async () => {
    // A search takes 7.5 s, the check over 8 s, and a slot is free after 25.8 s. The tries of one read take 25 s, and the call ends after 50 s.
    let checks = 0;
    const scene = landsat(8, DAY, {
      paint: eastHalf('landsat', FLOOD),
      crops: ({ assets }) => assets.length === 1 && checks++ === 0 && silent(),
    });
    serve([scene], { crops: silent });
    network.on(PLANETARY, delayed(7500, catalogOf([scene.item, ...Object.values(UNDATED_TILES)])));
    setTimeout(fillRasterSlots(), 25_800);
    const { elapsedMs, result, text } = await measureSlowly({ ...JULY, bbox: SQUARE });
    expect(elapsedMs).toBeLessThanOrEqual(50_000);
    expect(undatedCrops().elevation).toHaveLength(1);
    expect(result).toMatchObject({
      rows: [{ km2: 2 }],
      complete: false,
      notice: `${NO_RECORD} ${NO_ELEVATION}`,
    });
    expect(notInText({ result, text })).toEqual([]);
  });

  it('that never answer leave rows from the Earth Search copy of Sentinel-2 standing', async () => {
    const day = '2024-10-26';
    const scene = sentinel2(day, {
      id: 'S2A_MSIL2A_20241026T105131_R051_T30SYJ_20241026T150453',
      crops: () => status(503),
    });
    serve([scene], { crops: silent });
    network.on(EARTH_SEARCH, earthSearchOf(earthItem('firstCollection')));
    network.on(
      FIRST_FILES,
      openTiles({
        S2A_T30SYJ_20241026T105409_L2A: {
          epsg: 32_630,
          origin: [718_000, 4_372_000],
          pixelM: 40,
          sizePx: 256,
          // The red band tells a damaged pass.
          files: { ...filesOf('sentinel-2', FLOOD), B04: 2000 },
        },
      }),
    );
    // Half of the call is waited for the layers. The clock skips it once the last band is asked for.
    const isDue = () =>
      network.sentTo(FIRST_FILES).some(({ url }) => url.pathname.endsWith('B11.tif'));
    const args = { ...JULY, bbox: SQUARE, source: 'sentinel-2', start: day, end: day };
    const { result, text } = await callTool<Measured>(measureAreaTool, args, undefined, (run) =>
      runWithFiles(run, { isDue, ms: 25_000 }),
    );
    expect(result).toMatchObject({
      rows: [{ date: day, km2: 4 }],
      complete: false,
      notice: `Planetary Computer did not answer, so the passes of ${day} were read from the Earth Search copy. ${NO_RECORD} ${NO_ELEVATION}`,
    });
    expect(notInText({ result, text })).toEqual([]);
  });

  it('are read once, and Landsat rows share the crop of the record with water_record', async () => {
    const days = ['2020-07-16', '2020-08-17'];
    for (const [source, widths] of [
      ['landsat', [66]],
      ['sentinel-2', [66, 100]],
    ] as const) {
      const earlier = undatedCrops();
      serve(
        days.map((day) => passOf(source, GLINTING_LAKE, day)),
        below(GLINTING_LAKE),
      );
      const { result } = await measure({ ...JULY, bbox: SQUARE, source, end: '2020-08' });
      expect(result.rows).toMatchObject([{ km2: 2 }, { km2: 2 }]);
      const { elevation, record } = undatedCrops();
      const added = record.slice(earlier.record.length).map(({ width }) => width);
      expect(added.sort((a, b) => a - b)).toEqual(widths);
      expect(elevation).toHaveLength(earlier.elevation.length + 1);
    }
  });

  it('are not read for the rows when no pass was chosen', async () => {
    serve([landsat(8, DAY, { cloud: 100 })], below(GLINTING_LAKE));
    const { result } = await measureIn('landsat');
    expect(result).toMatchObject({ rows: [], water_record: { usual_water_km2: 2 } });
    expect(result.method.credits).toEqual([RECORD_CREDIT]);
    expect(undatedCrops().elevation).toEqual([]);
    expect(undatedCrops().record).toHaveLength(1);
  });

  it('are no matter to a call whose reads gave no row', async () => {
    // Clear are 204 of the 256 columns of the check, 79.7%, and 52 of the 66 that are measured, 78.8%.
    const qa_pixel = strips([79.5, 21_824], [100, 22_280]);
    serve([landsat(8, DAY, { paint: { ...eastHalf('landsat', LAND), qa_pixel } })], {
      crops: (crop) => isElevation(crop) && status(503),
    });
    const { result } = await measure({ ...JULY, bbox: SQUARE, min_clear_percent: 79.6 });
    expect(undatedCrops().elevation).not.toEqual([]);
    expect(result).toMatchObject({
      rows: [],
      gaps: [{ reason: 'too_cloudy', best_clear_percent: 78.8 }],
      complete: true,
    });
    expect(result.notice).not.toContain('elevation');
    expect(result.method.credits).toEqual([RECORD_CREDIT]);
  });
});

it('an area across the 180° meridian goes by the layers of both sides', async () => {
  serveStrait(network, DAY);
  const { result, text } = await measure({ ...JULY, bbox: STRAIT });
  // The lake fills 71 of 106 columns, and the slope beside it the others.
  expect(result.rows).toMatchObject([{ clear_percent: 100, percent_of_clear: 67 }]);
  expect(result).toMatchObject({ complete: true });
  expect(notInText({ result, text })).toEqual([]);
});

it('a caller who leaves while the layers are read ends the call, and nothing more is asked for', async () => {
  serve([passOf('landsat', FLOOD)], { crops: (crop) => isElevation(crop) && silent() });
  const leaving = new AbortController();
  setTimeout(() => leaving.abort(new DOMException('The caller left.', 'AbortError')), 3000);
  const args = { ...JULY, bbox: SQUARE, source: 'landsat' };
  await expect(callTool(measureAreaTool, args, leaving.signal)).rejects.toThrow('The caller left.');
  const asked = network.sent.length;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(network.sent).toHaveLength(asked);
});
