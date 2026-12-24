/**
 * @fileoverview Tests of the figures of `imagery_measure_area`, from the files of a pass to both surfaces of the answer. The ground is painted in strips of a square of 2.00 km, so 1% of the area is 0.04 square kilometers and every figure is worked out by hand.
 * @module tests/mcp-server/tools/definitions/measure-area.figures.test
 */

import { describe, expect, it } from 'vitest';
import { status } from '../../../helpers/fake-network.js';
import {
  GREENNESS,
  greenStrips,
  landsat,
  landsatId,
  measure,
  network,
  s2Id,
  sentinel2,
  serve,
  stored,
  storedByLandsat,
  strips,
  useMeasuring,
} from '../../../helpers/measuring.js';
import { isRecord, type Paint, SQUARE } from '../../../helpers/painted-scenes.js';
import { cropIn, PLANETARY_CROPS } from '../../../helpers/renderer.js';
import { notInText } from '../../../helpers/shown-in-text.js';

useMeasuring();

const S2 = { bbox: SQUARE, source: 'sentinel-2' };
const L8 = { bbox: SQUARE, source: 'landsat' };
const FIRST = '2024-07-03';
const LAST = '2024-08-22';
const SUMMER = { start: '2024-07', end: '2024-08' };

/** Green and shortwave infrared of dark water, of land, and of ground as bright as salt crust. */
const WATER = [0.1, 0.02] as const;
const LAND = [0.08, 0.2] as const;
const BRIGHT = [0.3, 0.1] as const;

type Step = readonly [until: number, bands: readonly [green: number, shortwave: number]];
const waterBands = (store: (reflectance: number) => number, ...steps: readonly Step[]) =>
  [0, 1].map((band) =>
    strips(...steps.map(([until, bands]) => [until, store(bands[band] ?? 0)] as const)),
  ) as [Paint, Paint];
/** Strips of ground from west to east in the bands of Sentinel-2. */
const s2Water = (...steps: readonly Step[]) => {
  const [B03, B11] = waterBands(stored, ...steps);
  return { B03, B11 };
};
const landsatWater = (...steps: readonly Step[]) => {
  const [green, swir16] = waterBands(storedByLandsat, ...steps);
  return { green, swir16 };
};

/** The square without its north east quarter, in place of its box. */
const THREE_QUARTERS = () => {
  const [west, south, east, north] = SQUARE;
  const [middle, half] = [(west + east) / 2, (south + north) / 2];
  const ring = [
    [west, south],
    [east, south],
    [east, half],
    [middle, half],
    [middle, north],
    [west, north],
    [west, south],
  ];
  return { bbox: undefined, geometry: { type: 'Polygon', coordinates: [ring] } };
};

/** Bands a call read for its figures. */
const bandsRead = () => {
  const crops = network.sentTo(PLANETARY_CROPS).map((request) => cropIn(request).assets.join());
  return [...new Set(crops)];
};

describe('vegetation', () => {
  it('has the mean, the median, and the percentiles of every clear pixel', async () => {
    serve([
      sentinel2(FIRST, {
        paint: {
          ...greenStrips([15, 0.1], [70, 0.4], [100, 0.8]),
          // Cloud over the north tenth, and over the next one snow, which counts as ground.
          SCL: (_, south) => {
            if (south < 10) return 9;
            return south < 20 ? 11 : 4;
          },
        },
      }),
    ]);
    const { result, text } = await measure({ ...S2, start: '2024-07', end: '2024-07' });
    // 0.15 * 0.1 + 0.55 * 0.4 + 0.3 * 0.8 is 0.475.
    expect(result.rows).toEqual([
      {
        period: '2024-07',
        date: FIRST,
        scene_id: s2Id(FIRST),
        clear_percent: 90,
        mean: 0.475,
        median: 0.4,
        p10: 0.1,
        p90: 0.8,
      },
    ]);
    expect(result).toMatchObject({
      status: 'ok',
      measure: 'vegetation',
      source: 'sentinel-2',
      gaps: [],
      method: {
        formula: 'NDVI = (NIR - red) / (NIR + red); sentinel-2: NIR B08, red B04',
        pixel_m: 10,
        scene_ids: [s2Id(FIRST)],
        credits: ['Contains modified Copernicus Sentinel data 2024'],
      },
      license: 'Copernicus Sentinel data terms',
      credit: 'Contains modified Copernicus Sentinel data 2024',
      complete: true,
    });
    expect(result.method).not.toHaveProperty('threshold');
    for (const absent of ['first_to_last', 'water_record', 'next_start', 'notice']) {
      expect(result).not.toHaveProperty(absent);
    }
    expect(notInText({ result, text })).toEqual([]);
    expect(text).toContain('### First to last\n- not available');
  });

  it('is the same from files of both processing baselines, whose offsets differ', async () => {
    // Up to baseline 03.01 the files hold the reflectance without the offset of 1000.
    const { nir, red } = GREENNESS[0.6];
    serve([
      sentinel2('2021-07-10', {
        paint: { B08: nir * 10_000, B04: red * 10_000 },
        properties: { 's2:processing_baseline': '03.01' },
      }),
      sentinel2('2022-07-10', { paint: { B08: stored(nir), B04: stored(red) } }),
    ]);
    const args = { ...S2, start: '2021', end: '2022', every: 'year', season: '7' };
    const { result } = await measure(args);
    expect(result.rows.map(({ median }) => median)).toEqual([0.6, 0.6]);
    expect(result.first_to_last).toMatchObject({ median_change: 0 });
  });

  it('of Landsat is read with its own scale, on pixels of 30 m', async () => {
    const { nir, red } = GREENNESS[0.8];
    serve([
      landsat(8, FIRST, { paint: { nir08: storedByLandsat(nir), red: storedByLandsat(red) } }),
    ]);
    const { result } = await measure({ ...L8, ...SUMMER });
    expect(result.rows).toEqual([
      {
        period: '2024-07',
        date: FIRST,
        scene_id: landsatId(8, FIRST),
        clear_percent: 100,
        mean: 0.8,
        median: 0.8,
        p10: 0.8,
        p90: 0.8,
      },
    ]);
    expect(result.method).toMatchObject({
      formula: 'NDVI = (NIR - red) / (NIR + red); landsat: nir08 and red',
      // 66 columns of at least 30 m fit into 2.00 km.
      pixel_m: 30.3,
    });
    expect(result).toMatchObject({
      license: 'Public domain (USGS)',
      credit: 'Landsat 8 image courtesy of the U.S. Geological Survey, 2024',
    });
  });

  it('of a geometry leaves out what lies around it', async () => {
    serve([sentinel2(FIRST, { paint: greenStrips([50, 0.1], [100, 0.8]) })]);
    const { result } = await measure({ ...S2, ...SUMMER, ...THREE_QUARTERS() });
    // Two of its three quarters hold 0.1, and one holds 0.8: 1 divided by 3. Of the whole square the mean is 0.45.
    expect(result.rows).toMatchObject([{ clear_percent: 100, mean: 0.333, median: 0.1 }]);
  });

  it('changes by the medians of the ground clear on both dates, not by those of the rows', async () => {
    serve([
      sentinel2(FIRST, {
        paint: { ...greenStrips([45, 0.1], [100, 0.8]), SCL: strips([80, 4], [100, 9]) },
      }),
      sentinel2(LAST, {
        paint: { ...greenStrips([65, 0.4], [100, 0.8]), SCL: strips([20, 9], [100, 4]) },
      }),
    ]);
    const { result, text } = await measure({ ...S2, ...SUMMER });
    // Each row alone: 45 of the 80 clear percent hold 0.1, and 45 of the other 80 hold 0.4.
    expect(result.rows.map(({ median }) => median)).toEqual([0.1, 0.4]);
    // On the 60 percent both show, 25 hold 0.1 and 35 hold 0.8 before, and 45 hold 0.4 after.
    expect(result.first_to_last).toEqual({
      from: FIRST,
      to: LAST,
      common_clear_percent: 60,
      median_change: -0.4,
    });
    expect(notInText({ result, text })).toEqual([]);
  });
});

describe('open_water', () => {
  const OPEN_WATER = { measure: 'open_water' };

  it('is dark ground and ground the class layer calls water, but no bright land and no snow', async () => {
    serve([
      sentinel2(FIRST, {
        paint: {
          ...s2Water([10, WATER], [40, BRIGHT], [50, WATER], [100, LAND]),
          // To 20% land, to 30% bare ground, to 40% water, and then snow.
          SCL: strips([20, 4], [30, 5], [40, 6], [50, 11], [90, 4], [100, 9]),
        },
      }),
    ]);
    const { result, text } = await measure({ ...S2, ...OPEN_WATER, ...SUMMER });
    // Dark water to 10%, and the bright ground that is water by its class from 30% to 40%.
    expect(result.rows).toEqual([
      {
        period: '2024-07',
        date: FIRST,
        scene_id: s2Id(FIRST),
        clear_percent: 90,
        km2: 0.8,
        percent_of_clear: 22.2,
      },
    ]);
    expect(result.method).toMatchObject({
      formula: 'MNDWI = (green - SWIR 1) / (green + SWIR 1); sentinel-2: green B03, SWIR 1 B11',
      threshold:
        "MNDWI above 0, on ground with green reflectance under 0.2 or classed as water by the source. Slopes over 5% count only where the JRC surface water record ever saw water, or where the source classes them as water and the sun reaches them. Also ground classed as water with SWIR 1 reflectance under 0.1 that is water in 50% or more of the record's observations, or open sea. Snow and ice never count.",
      pixel_m: 20,
      caveat:
        'Misses muddy or shallow water, water under trees, and new water on shaded slopes. Dark lava and deep shadow on flat ground, as between tall buildings, can count as water. In a salt lake it can miss bright shallow water and count wet salt crust, and landsat can class a bright shore as cloud, shadow, or snow, which leaves it out. Look at a picture of the same pass there.',
    });
    expect(notInText({ result, text })).toEqual([]);
  });

  it('of Landsat follows the same rule', async () => {
    serve([
      landsat(9, FIRST, {
        paint: {
          ...landsatWater([50, BRIGHT], [100, WATER]),
          // Land in the north, water in the middle, and snow in the south, a third each.
          qa_pixel: (_, south) => {
            if (south < 100 / 3) return 21_824;
            return south < 200 / 3 ? 21_952 : 30_048;
          },
        },
      }),
    ]);
    const { result } = await measure({ ...L8, ...OPEN_WATER, ...SUMMER });
    // The dark half of the north, and all of the middle: a sixth and a third of 4 square kilometers.
    expect(result.rows[0]).toMatchObject({ clear_percent: 100, km2: 2, percent_of_clear: 50 });
  });

  it('changes on the ground clear on both dates alone', async () => {
    serve([
      sentinel2(FIRST, {
        paint: { ...s2Water([30, WATER], [100, LAND]), SCL: strips([80, 4], [100, 9]) },
      }),
      sentinel2(LAST, {
        paint: { ...s2Water([50, WATER], [100, LAND]), SCL: strips([20, 9], [100, 4]) },
      }),
    ]);
    const { result, text } = await measure({ ...S2, ...OPEN_WATER, ...SUMMER });
    expect(result.rows).toMatchObject([
      { clear_percent: 80, km2: 1.2, percent_of_clear: 37.5 },
      { clear_percent: 80, km2: 1.2, percent_of_clear: 37.5 },
    ]);
    // Between 20% and 80%: water to 30% before, and to 50% after.
    expect(result.first_to_last).toEqual({
      from: FIRST,
      to: LAST,
      common_clear_percent: 60,
      from_km2: 0.4,
      to_km2: 1.2,
      change_km2: 0.8,
    });
    expect(notInText({ result, text })).toEqual([]);
  });

  it('counts a geometry alone', async () => {
    serve([sentinel2(FIRST, { paint: s2Water([50, WATER], [100, LAND]) })]);
    const { result } = await measure({ ...S2, ...OPEN_WATER, ...SUMMER, ...THREE_QUARTERS() });
    expect(result.area).toMatchObject({ resolved_from: 'geometry', area_km2: 3 });
    expect(result.rows[0]).toMatchObject({ clear_percent: 100, km2: 2, percent_of_clear: 66.7 });
  });
});

describe('snow', () => {
  it('is the snow class of each source, and nothing but the class layer is read', async () => {
    serve([
      sentinel2(FIRST, { paint: { SCL: strips([35, 11], [90, 4], [100, 8]) } }),
      landsat(8, FIRST, { paint: { qa_pixel: strips([50, 30_048], [100, 21_824]) } }),
    ]);
    const args = { measure: 'snow', ...SUMMER };
    const s2 = await measure({ ...S2, ...args });
    expect(s2.result.rows).toEqual([
      {
        period: '2024-07',
        date: FIRST,
        scene_id: s2Id(FIRST),
        clear_percent: 90,
        km2: 1.4,
        percent_of_clear: 38.9,
      },
    ]);
    expect(s2.result.method).toMatchObject({
      formula: "The snow class of the source's own class layer; sentinel-2: SCL class 11",
      threshold: 'Pixel classed as snow or ice',
      pixel_m: 20,
    });
    expect(notInText(s2)).toEqual([]);
    // The red band tells a damaged pass.
    expect(bandsRead()).toEqual(['SCL', 'SCL,B04']);

    const ofLandsat = await measure({ ...L8, ...args });
    expect(ofLandsat.result.rows[0]).toMatchObject({ km2: 2, percent_of_clear: 50 });
    expect(bandsRead()).toContain('qa_pixel');
    expect(ofLandsat.result.method.formula).toContain('landsat: qa_pixel bit 5');
  });
});

describe('the surface water record', () => {
  const ARGS = { ...L8, measure: 'open_water', start: '2020-07', end: '2020-08' };
  const scene = landsat(8, '2020-07-16', { paint: landsatWater([50, WATER], [100, LAND]) });
  /** Permanent water in the west half, and seasonal water on the next sixth: 33 and 11 of 66 columns. */
  const transitions = strips([50, 1], [66.6, 4], [100, 0]);
  const occurrence = strips([50, 90], [66.6, 30], [100, 0]);

  it('stands beside the rows, with every class and its own credit', async () => {
    serve([scene], { transitions, occurrence });
    const { result, text } = await measure(ARGS);
    const CREDIT = 'Source: EC JRC/Google. Pekel et al., Nature 540, 418-422 (2016)';
    expect(result.rows[0]).toMatchObject({ km2: 2 });
    expect(result.water_record).toEqual({
      from: '1984-03',
      to: '2020-12',
      covers_percent: 100,
      ever_water_km2: 2.67,
      usual_water_km2: 2,
      classes: [
        { class: 'permanent', km2: 2 },
        { class: 'new_permanent', km2: 0 },
        { class: 'lost_permanent', km2: 0 },
        { class: 'seasonal', km2: 0.67 },
        { class: 'new_seasonal', km2: 0 },
        { class: 'lost_seasonal', km2: 0 },
        { class: 'seasonal_to_permanent', km2: 0 },
        { class: 'permanent_to_seasonal', km2: 0 },
        { class: 'ephemeral_permanent', km2: 0 },
        { class: 'ephemeral_seasonal', km2: 0 },
      ],
      credit: CREDIT,
    });
    expect(result.method.credits).toEqual([
      'Landsat 8 image courtesy of the U.S. Geological Survey, 2020',
      CREDIT,
      'Produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved',
    ]);
    expect(result).toMatchObject({ complete: true });
    expect(result).not.toHaveProperty('notice');
    expect(notInText({ result, text })).toEqual([]);
    expect(text).toContain('- class: seasonal; km2: 0.67');
  });

  it('counts the part of the area it covers, and gives its share', async () => {
    // 255 without permanent water is ground outside the record.
    serve([scene], {
      transitions: strips([50, 1], [100, 0]),
      occurrence: strips([50, 90], [100, 255]),
    });
    const { result } = await measure(ARGS);
    expect(result.water_record).toMatchObject({ covers_percent: 50, ever_water_km2: 2 });
    expect(result.complete).toBe(true);
  });

  it('is left out of an answer about ground it holds nothing for', async () => {
    serve([scene], { tiles: [] });
    const { result, text } = await measure(ARGS);
    expect(result).not.toHaveProperty('water_record');
    expect(result).toMatchObject({
      complete: true,
      notice: 'The surface water record holds nothing for this area, so water_record is left out.',
    });
    expect(result.method.credits).toEqual([result.credit]);
    expect(text).not.toContain('### Surface water record');
  });

  it('leaves the rows standing when it cannot be read, and the same call gets it later', async () => {
    serve([scene], { crops: (crop) => isRecord(crop) && status(503) });
    const { result, text } = await measure(ARGS);
    expect(result.rows[0]).toMatchObject({ km2: 2 });
    expect(result).not.toHaveProperty('water_record');
    expect(result).toMatchObject({
      complete: false,
      notice:
        'The surface water record could not be read, so water_record is left out and the rows can miss water under sun glint or on shaded slopes. Send the same call again to read it.',
    });
    expect(notInText({ result, text })).toEqual([]);
    serve([scene], { transitions, occurrence });
    expect((await measure(ARGS)).result).toMatchObject({
      complete: true,
      water_record: { usual_water_km2: 2 },
    });
  });

  it('comes without any row too', async () => {
    serve([], { transitions, occurrence });
    const { result, text } = await measure(ARGS);
    expect(result).toMatchObject({
      status: 'no_usable_dates',
      rows: [],
      water_record: { usual_water_km2: 2 },
      complete: true,
    });
    expect(notInText({ result, text })).toEqual([]);
  });

  it('is read for open water alone, as the elevation is', async () => {
    serve([landsat(8, FIRST)], { crops: () => status(503) });
    for (const measured of ['vegetation', 'snow']) {
      const { result } = await measure({ ...L8, measure: measured, ...SUMMER });
      expect(result).toMatchObject({ complete: true });
      expect(result).not.toHaveProperty('water_record');
    }
    expect(bandsRead()).toEqual(['qa_pixel', 'nir08,red,qa_pixel']);
  });
});
