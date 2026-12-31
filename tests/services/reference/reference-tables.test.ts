/**
 * @fileoverview Tests of the fixed facts against the tables of the design: codes, limits, colors, caps, and credit lines, written out here a second time.
 * @module tests/services/reference/reference-tables.test
 */

import { describe, expect, it } from 'vitest';
import {
  API_URLS,
  BACKDROP_GRAY,
  BACKDROP_STRETCH,
  CHANGE_CLASSES,
  CHANGE_EXCLUSIONS,
  CHANGE_METHODS,
  DATES,
  EXCLUSION_REASONS,
  EXCLUSIONS,
  isNonCommercial,
  LAND_COVER,
  LAND_COVER_LICENSE,
  LANDSAT_QA_BITS,
  LAYER_ASSETS,
  LIMITS,
  landCoverCredit,
  MAP_NO_DATA_COLOR,
  MEASURE_METHODS,
  NAIP_VIEW_BANDS,
  PLACE_CREDIT,
  PLANET_MASK_BANDS,
  PUBLISHERS,
  READ_TIMEOUTS,
  REFLECTANCE_ENCODING,
  SENTINEL_2_CLASS_FULL_M,
  SENTINEL_2_CLASSES,
  SENTINEL_2_OFFSET,
  SLOPE_CREDIT,
  SOURCE_ALIASES,
  SOURCE_LICENSES,
  SOURCES,
  STATIC_COLLECTIONS,
  sceneCredit,
  THRESHOLDS,
  VIEW_ALIASES,
  VIEW_CHANNELS,
  WATER_RECORD_CREDIT,
  WATER_TRANSITION_CODES,
} from '@/services/reference/reference-tables.js';

describe('sources and views', () => {
  it('has the kind, the pixel size, the views, and the range of every source', () => {
    const optical = ['natural', 'infrared', 'shortwave'];
    const facts = Object.entries(SOURCES).map(([id, { from, kind, pixelM, until, views }]) => [
      id,
      kind,
      ...pixelM,
      views,
      from,
      until,
    ]);
    expect(facts).toEqual([
      ['sentinel-2', 'regular', 10, 10, optical, '2015-06', undefined],
      ['landsat', 'regular', 30, 30, [...optical, 'temperature'], '1982-08', undefined],
      ['sentinel-1', 'regular', 10, 10, ['radar'], '2014-10', undefined],
      ['naip', 'occasional', 0.3, 1, ['natural', 'infrared'], '2010-01', undefined],
      ['vantor', 'occasional', 0.3, 0.8, ['natural'], '2021-10', undefined],
      ['maxar', 'occasional', 0.3, 0.8, ['natural'], '2010-06', '2025-11'],
      ['planet', 'occasional', 0.5, 4, ['natural'], '2023-10', undefined],
      ['noaa', 'occasional', 0.075, 0.3, ['natural'], '2021-08', undefined],
      ['openaerialmap', 'occasional', 0.01, 4, ['natural'], undefined, undefined],
    ]);
  });

  it('takes the spellings of the design in lowercase, and not false_color, which names two views', () => {
    const others = (aliases: ReadonlyMap<string, string>) =>
      Object.fromEntries([...aliases].filter(([spelling, value]) => spelling !== value));
    expect(others(SOURCE_ALIASES)).toEqual({
      sentinel2: 'sentinel-2',
      s2: 'sentinel-2',
      sentinel1: 'sentinel-1',
      s1: 'sentinel-1',
      oam: 'openaerialmap',
    });
    expect(others(VIEW_ALIASES)).toEqual({
      true_color: 'natural',
      rgb: 'natural',
      nir: 'infrared',
      swir: 'shortwave',
      sar: 'radar',
    });
    expect(VIEW_ALIASES.has('false_color')).toBe(false);
    expect(PUBLISHERS).toEqual(['vantor', 'maxar', 'planet', 'noaa']);
  });

  it('switches from Landsat to Sentinel-2 on 2015-07-01', () => {
    expect(DATES).toMatchObject({
      autoSentinel2From: '2015-07-01',
      earliestDay: '1982-08-01',
      landsat7StripesAfter: '2003-05-31',
      waterRecordFrom: '1984-03',
      waterRecordTo: '2020-12',
    });
  });

  it('shows every band between the limits of the design', () => {
    const channelsOf = (view: keyof typeof VIEW_CHANNELS) =>
      VIEW_CHANNELS[view].map(({ hi, layer, lo }) => [layer, lo, hi]);
    expect(channelsOf('natural')).toEqual([
      ['red', 0, 0.3558],
      ['green', 0, 0.3558],
      ['blue', 0, 0.3558],
    ]);
    expect(channelsOf('infrared')).toEqual([
      ['nir', 0, 0.5],
      ['red', 0, 0.3],
      ['green', 0, 0.3],
    ]);
    expect(channelsOf('shortwave')).toEqual([
      ['swir22', 0, 0.4],
      ['nir_narrow', 0, 0.5],
      ['red', 0, 0.3],
    ]);
    expect(channelsOf('radar')).toEqual([['vv', -22, 0]]);
    expect(NAIP_VIEW_BANDS).toEqual({ natural: [1, 2, 3], infrared: [4, 1, 2] });
  });

  it('names the band files of both optical satellites', () => {
    expect(LAYER_ASSETS['sentinel-2']).toEqual({
      visual: 'visual',
      red: 'B04',
      green: 'B03',
      blue: 'B02',
      nir: 'B08',
      nir_narrow: 'B8A',
      swir16: 'B11',
      swir22: 'B12',
      class: 'SCL',
    });
    expect(LAYER_ASSETS.landsat).toEqual({
      red: 'red',
      green: 'green',
      blue: 'blue',
      nir: 'nir08',
      nir_narrow: 'nir08',
      swir16: 'swir16',
      swir22: 'swir22',
      class: 'qa_pixel',
      lwir: 'lwir',
      lwir11: 'lwir11',
    });
  });
});

describe('pixel rules', () => {
  it('knows how reflectance is stored', () => {
    expect(REFLECTANCE_ENCODING).toEqual({
      'sentinel-2': { add: 0, scale: 0.0001 },
      landsat: { add: 0.2, scale: 0.0000275 },
    });
    expect(SENTINEL_2_OFFSET).toEqual({ fromBaseline: '04.00', value: 1000 });
  });

  it('sorts the class codes as the design does', () => {
    expect(SENTINEL_2_CLASSES).toEqual({
      leftOut: [0, 1],
      shadow: [3],
      cloud: [8, 9],
      haze: [10],
      clear: [2, 4, 5, 6, 7, 11],
      snow: 11,
      unclassified: 7,
      water: 6,
    });
    expect(LANDSAT_QA_BITS).toEqual({
      leftOut: [0],
      cloud: [1, 3],
      haze: [2],
      shadow: [4],
      snow: 5,
      water: 7,
    });
    expect(PLANET_MASK_BANDS).toEqual({
      clear: [1, 2],
      shadow: [3],
      haze: [4, 5],
      cloud: [6],
      outside: 8,
    });
  });

  it('reads the Sentinel-2 class layer at 30 m or finer, 3 times as fine in a check and 4 times in a measurement', () => {
    expect(SENTINEL_2_CLASS_FULL_M).toBe(30);
    expect(LIMITS.classReads).toEqual({ check: 3, measure: 4 });
  });
});

describe('measurement methods', () => {
  it('has the limits of the design', () => {
    expect(THRESHOLDS).toMatchObject({
      usableCoverPercent: 90,
      placeImportanceLead: 0.1,
      minReflectance: 0.0001,
      waterIndex: 0,
      burnBreaks: [0.1, 0.27, 0.44, 0.66],
      vegetationChange: 0.2,
      radarRatio: 1.25,
      radarSmoothingM: 50,
      radarGroupPixels: 8,
      radarMaxSlopeDegrees: 5,
      radarSlopeReachM: 90,
      waterMaxSlopePercent: 5,
      permanentWaterMonths: 10,
      waterMonthsMax: 12,
      usualWaterPercent: 50,
      waterOccurrenceMax: 100,
      histogramBins: 2000,
    });
  });

  it('reads the bands of each formula, at the pixel size of the coarsest', () => {
    const inputsOf = (methods: typeof MEASURE_METHODS | typeof CHANGE_METHODS) =>
      Object.entries(methods).flatMap(([key, { inputs }]) =>
        Object.entries(inputs).map(([source, { layers, pixelM }]) => [
          key,
          source,
          layers.join(' '),
          pixelM,
        ]),
      );
    expect(inputsOf(MEASURE_METHODS)).toEqual([
      ['surface_temperature', 'landsat', 'lwir11 class', 30],
      ['vegetation', 'sentinel-2', 'nir red', 10],
      ['vegetation', 'landsat', 'nir red', 30],
      ['open_water', 'sentinel-2', 'green swir16', 20],
      ['open_water', 'landsat', 'green swir16', 30],
      ['snow', 'sentinel-2', 'class', 20],
      ['snow', 'landsat', 'class', 30],
    ]);
    expect(inputsOf(CHANGE_METHODS)).toEqual([
      ['burned_area', 'sentinel-2', 'nir_narrow swir22', 20],
      ['burned_area', 'landsat', 'nir_narrow swir22', 30],
      ['vegetation', 'sentinel-2', 'nir red', 10],
      ['vegetation', 'landsat', 'nir red', 30],
      ['open_water', 'sentinel-2', 'green swir16', 20],
      ['open_water', 'landsat', 'green swir16', 30],
      ['new_water_radar', 'sentinel-1', 'vh', 10],
    ]);
  });

  it('has the classes, the colors, and what counts as changed', () => {
    const rows = Object.entries(CHANGE_CLASSES).flatMap(([kind, classes]) =>
      classes.map(({ color, counted, key, rule }) => [kind, key, color, counted, rule]),
    );
    expect(rows).toEqual([
      ['burned_area', 'low', '#FEE08B', false, 'dNBR 0.1 to 0.27'],
      ['burned_area', 'moderate_low', '#FDAE61', true, 'dNBR above 0.27 to 0.44'],
      ['burned_area', 'moderate_high', '#F46D43', true, 'dNBR above 0.44 to 0.66'],
      ['burned_area', 'high', '#A50026', true, 'dNBR above 0.66'],
      ['vegetation', 'loss', '#D55E00', true, 'NDVI down 0.2 or more'],
      ['vegetation', 'gain', '#009E73', true, 'NDVI up 0.2 or more'],
      ['open_water', 'gained', '#0072B2', true, 'water after, not before'],
      ['open_water', 'lost', '#D55E00', true, 'water before, not after'],
      ['open_water', 'both', '#56B4E9', false, 'water on both dates'],
      [
        'new_water_radar',
        'newly_dark',
        '#0072B2',
        true,
        'ratio above 1.25 on ground the method can judge',
      ],
    ]);
  });

  it('never calls ground newly dark to radar a flood', () => {
    const { new_water_radar: method } = CHANGE_METHODS;
    expect(CHANGE_CLASSES.new_water_radar[0]?.label).toBe('newly dark to radar');
    expect(`${method.description} ${method.counted}`).not.toMatch(/flood/i);
  });

  it('names and colors the ground left out', () => {
    expect(EXCLUSION_REASONS).toEqual([
      'cloud',
      'no_data',
      'permanent_water',
      'steep_terrain',
      'water',
      'snow',
    ]);
    expect(EXCLUSION_REASONS.map((reason) => EXCLUSIONS[reason].color)).toEqual([
      '#282828',
      '#282828',
      '#56B4E9',
      '#7F5539',
      '#56B4E9',
      '#A8EBFF',
    ]);
    expect(CHANGE_EXCLUSIONS).toEqual({
      burned_area: ['cloud', 'no_data', 'water', 'snow'],
      vegetation: ['cloud', 'no_data', 'water', 'snow'],
      open_water: ['cloud', 'no_data', 'snow'],
      new_water_radar: ['no_data', 'permanent_water', 'steep_terrain'],
    });
    expect(MAP_NO_DATA_COLOR).toBe('#282828');
  });

  it('draws the backdrop in grays from 60 to 200', () => {
    expect(BACKDROP_GRAY).toEqual({ darkest: 60, lightest: 200, step: 5 });
    expect(BACKDROP_STRETCH).toEqual({ nir: { lo: 0, hi: 0.5 }, vh: { lo: -28, hi: -8 } });
  });

  it('has the codes of the surface water record and of the land cover maps', () => {
    expect(Object.fromEntries(WATER_TRANSITION_CODES)).toEqual({
      1: 'permanent',
      2: 'new_permanent',
      3: 'lost_permanent',
      4: 'seasonal',
      5: 'new_seasonal',
      6: 'lost_seasonal',
      7: 'seasonal_to_permanent',
      8: 'permanent_to_seasonal',
      9: 'ephemeral_permanent',
      10: 'ephemeral_seasonal',
    });
    expect(Object.entries(LAND_COVER).map(([id, { code, color }]) => [id, code, color])).toEqual([
      ['water', 1, '#419BDF'],
      ['trees', 2, '#397D49'],
      ['flooded_vegetation', 4, '#7A87C6'],
      ['crops', 5, '#E49635'],
      ['built_area', 7, '#C4281B'],
      ['bare_ground', 8, '#A59B8F'],
      ['snow_ice', 9, '#A8EBFF'],
      ['rangeland', 11, '#E3E2C3'],
    ]);
    expect(STATIC_COLLECTIONS).toEqual({
      landCover: 'io-10m-annual-lulc',
      waterRecord: 'jrc-gsw',
      elevation: 'cop-dem-glo-30',
    });
  });
});

describe('credit lines and licenses', () => {
  it.each([
    [
      'sentinel-2',
      'Copernicus Sentinel data terms',
      'Contains modified Copernicus Sentinel data 2024',
    ],
    [
      'sentinel-1',
      'CC-BY-4.0',
      'Contains modified Copernicus Sentinel data 2024; terrain correction by Catalyst, licensed by Microsoft under CC BY 4.0',
    ],
    [
      'landsat',
      'Public domain (USGS)',
      'Landsat 8 image courtesy of the U.S. Geological Survey, 2024',
    ],
    [
      'naip',
      'Public domain (USDA)',
      'U. S. Department of Agriculture, Farm Service Agency, NAIP 2024',
    ],
    ['vantor', 'CC-BY-NC-4.0', '© 2024 Vantor, Vantor Open Data Program, CC BY-NC 4.0'],
    ['maxar', 'CC-BY-NC-4.0', '© 2024 Maxar, Maxar Open Data Program, CC BY-NC 4.0'],
    ['planet', 'CC-BY-NC-4.0', '© 2024 Planet Labs PBC, CC BY-NC 4.0'],
    [
      'noaa',
      'NOAA open data',
      'Derived from NOAA National Geodetic Survey Emergency Response Imagery, 2024',
    ],
  ] as const)('gives %s its license and its credit line', (source, license, credit) => {
    expect(SOURCE_LICENSES[source]).toBe(license);
    expect(sceneCredit(source, { year: 2024, satelliteNumber: 8 })).toBe(credit);
  });

  it('credits an upload with what its uploader declared', () => {
    const creditOf = (facts: { license?: string; producer?: string }) =>
      sceneCredit('openaerialmap', { year: 2024, ...facts });
    expect(creditOf({ license: 'CC BY-SA 4.0', producer: 'Global Medic' })).toBe(
      'Global Medic, via OpenAerialMap, CC BY-SA 4.0',
    );
    expect(creditOf({ license: 'CC-BY 4.0' })).toBe('OpenAerialMap, CC-BY 4.0');
    expect(creditOf({ producer: 'Global Medic' })).toBe(
      'Global Medic, via OpenAerialMap, not stated',
    );
    expect(creditOf({})).toBe('OpenAerialMap, not stated');
  });

  it('leaves out the number of a Landsat satellite that is not known', () => {
    expect(sceneCredit('landsat', { year: 1984 })).toBe(
      'Landsat image courtesy of the U.S. Geological Survey, 1984',
    );
  });

  it('has the wording that each data set asks for', () => {
    expect(landCoverCredit('2017 and 2023')).toBe(
      'Annual land cover 2017 and 2023 by Impact Observatory and Esri, CC BY 4.0',
    );
    expect(LAND_COVER_LICENSE).toBe('CC-BY-4.0');
    expect(WATER_RECORD_CREDIT).toBe(
      'Source: EC JRC/Google. Pekel et al., Nature 540, 418-422 (2016)',
    );
    expect(SLOPE_CREDIT).toBe(
      'Produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved',
    );
    expect(PLACE_CREDIT).toBe('Place lookup © OpenStreetMap contributors, ODbL');
  });

  it.each([
    ['CC-BY-NC-4.0', true],
    ['CC BY-NC 4.0', true],
    ['cc-by-nc-sa-4.0', true],
    ['CC BY-NC-ND 4.0', true],
    ['CC-BY-4.0', false],
    ['CC BY-SA 4.0', false],
    ['CC0-1.0', false],
    ['not stated', false],
    ['Public domain (USGS)', false],
    // The two letters inside a word are no license term.
    ['Open Government Licence - Canada', false],
  ])('reads %s as forbidding commercial use: %s', (license, expected) => {
    expect(isNonCommercial(license)).toBe(expected);
  });
});

describe('limits', () => {
  it('has the caps and defaults of the design', () => {
    expect(LIMITS).toMatchObject({
      minSideKm: 0.1,
      maxSideKm: 110,
      pointSideKm: 5,
      minPlaceSideKm: 1,
      cutPlaceSideKm: 40,
      geometryPositions: 5000,
      minPicturePx: 64,
      maxPicturePx: 2048,
      defaultPicturePx: 1024,
      finestPictureShare: 0.5,
      measureGridPx: 1024,
      checkGridPx: 256,
      damageCheckPx: 64,
      maxSearchDays: 400,
      defaultImageSearchDays: 30,
      defaultCompareSearchDays: 45,
      occasionalSearchDays: 1100,
      imageChecks: 40,
      noaaTiles: 64,
      recentPictures: 16,
      compareChecksPerSide: 24,
      periodChecks: 6,
      listChecksPerRow: 3,
      checksAtOnce: 4,
      periodChecksAtOnce: 3,
      maxPoints: 12,
      defaultPoints: 6,
      periodsAtOnce: 4,
      maxScenesPerPage: 50,
      defaultScenesPerPage: 10,
      maxSceneIds: 50,
      maxEventsPerPage: 100,
      defaultEventsPerPage: 10,
      searchRecords: 10_000,
      requestsPerHost: 6,
      readsAtOnce: 4,
      callMs: 50_000,
      imagePickMs: 30_000,
      comparePickMs: 25_000,
      rasterCalls: 3,
      rasterQueue: 20,
      rasterWaitMs: 10_000,
      geocoderGapMs: 1000,
    });
  });

  it('gives each kind of read the time of the design', () => {
    expect(READ_TIMEOUTS).toEqual({
      search: { attemptMs: 8000, ladderMs: 12_000 },
      check: { attemptMs: 8000, ladderMs: 12_000 },
      read: { attemptMs: 20_000, ladderMs: 25_000 },
      geocode: { attemptMs: 8000, ladderMs: 12_000 },
    });
  });

  it('reads from encrypted addresses alone', () => {
    for (const url of Object.values(API_URLS)) expect(new URL(url).protocol).toBe('https:');
  });
});
