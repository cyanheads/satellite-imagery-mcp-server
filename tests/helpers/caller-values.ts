/**
 * @fileoverview Random arguments for every tool, mixed from the values that people and programs send. Most of a value's spellings are right, some are the usual mistakes, and a few are attacks or belong to another type.
 * @module tests/helpers/caller-values
 */

import { ADVERSARIAL_STRINGS } from '@cyanheads/mcp-ts-core/testing/fuzz';
import * as fc from 'fast-check';

type Values = fc.Arbitrary<unknown>;

/** Attacks on parsers, as far as they fit into a field. */
const ATTACKS = ADVERSARIAL_STRINGS.filter((text) => text.length <= 200);

function mixed(right: readonly unknown[], mistaken: readonly unknown[]): Values {
  return fc.oneof(
    { weight: 20, arbitrary: fc.constantFrom(...right) },
    { weight: 3, arbitrary: fc.constantFrom(...mistaken) },
    { weight: 1, arbitrary: fc.oneof(fc.string({ maxLength: 40 }), fc.constantFrom(...ATTACKS)) },
    { weight: 1, arbitrary: fc.constantFrom('', ' ', null, 0, -1, true, [], {}) },
  );
}

const DAY = mixed(
  ['2024-10-29', '2024/10/29', '2024-10-29T11:00:00+02:00', '2024-10', '2024', '2015-06-23'],
  ['2023-02-29', '1982-07-31', '2027', '29.10.2024', 'Oct 29, 2024', 'last week', '20241029'],
);
const EARLIER = mixed(['1984', '2016-07', '2019-12-31', '2024-01-01'], ['1066', '2024-13']);
const LATER = mixed(['2024-11', '2025', '2026-12-23'], ['2030', '31/12/2025']);
const LATEST = mixed(['latest', 'Today', '2024-10-29', '2024-10', '1982-08-01'], ['newest']);
const BEFORE = mixed(
  ['2024-10-01/2024-10-28', '2024-09..2024-10', '2023 to 2024-06', '2024-10-20', 'naip/2023'],
  ['2024-10-28/2024-10-01', 'naip', 'before the flood'],
);
const AFTER = mixed(
  ['2024-10-30/2024-11-30', '2024-11', '2025', 'sentinel-2/S2B_20241031T105109_R051'],
  ['2024-11/2024-10', 'landsat/', '1984'],
);
const SCENE = mixed(
  [
    'sentinel-2/S2B_20241031T105109_R051',
    'landsat/LC08_198_20241030',
    'LC08_L2SP_198033_20241030_20241107_02_T1',
    'sentinel-1/S1A_20241101_R110',
    'naip/2023',
    'maxar/105001003E84F500',
    'planet/9171091',
    'openaerialmap/67556e969da8040001df9950',
  ],
  ['landsat/LC08_198_20240230', 'landsat/', '/2023', 'naip/1e3', 'the clear one'],
);
const SOURCE = mixed(
  ['auto', 'S2', 'Landsat', 'landsat', 'sentinel-2'],
  ['s1', 'naip', 'oam', 'disaster_release', 'modis'],
);
const LISTED_SOURCE = mixed(
  ['S2', 'Landsat', 's1', 'naip', 'vantor', 'oam', 'noaa'],
  ['auto', 'modis'],
);
const VIEW = mixed(['natural', 'RGB', 'nir', 'swir', 'temperature'], ['radar', 'false_color']);
const COUNT = mixed([1, 6, 50, 5000, Number.MAX_SAFE_INTEGER], [2.5, 1e308, '10']);
const PIXELS = mixed([64, 100, 1024, 5000], [63, 512.5, '1024']);
const PERCENT = mixed([1, 20, 99.9, 100], [101, '20', -0.1]);
const CURSOR = mixed(
  ['page-2', 'eyJvZmZzZXQiOi0xfQ', 'eyJfX3Byb3RvX18iOnt9fQ', 'bnVsbA', 'W10', 'MTA='],
  ['next', '2'],
);
const FLAG = mixed([true, false], ['true', 1]);
const ASSET = mixed(
  ['B04', 'b08', 'SCL', 'visual', 'red', 'nir08', 'qa_pixel', 'vv', 'image', 'udm2', 'ms_analytic'],
  ['B99', ' B04 ', '\u200B'],
);

const RING = [
  [-0.43, 39.41],
  [-0.427, 39.41],
  [-0.427, 39.412],
  [-0.43, 39.412],
  [-0.43, 39.41],
];
const POLYGON = { type: 'Polygon', coordinates: [RING] };

/** One form of area, and now and then any handful of its fields. The right ones are a few hundred meters wide, which keeps a call over many years short. */
const AREA = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({
      latitude: fc.double({ min: -90, max: 90, noNaN: true }),
      longitude: fc.double({ min: -180, max: 180, noNaN: true }),
      size_km: fc.constantFrom(0.1, 0.25, 0.5),
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      bbox: mixed(
        [
          [-0.43, 39.41, -0.427, 39.412],
          '-0.43,39.41,-0.427,39.412',
          '[179.999 -16.802 -179.999 -16.8]',
          { west: -0.43, south: 39.41, east: -0.427, north: 39.412 },
          [0, 89.999, 0.1, 90],
        ],
        [[-180, -90, 180, 90], [39.41, -0.43, 39.433, -0.4], [1, 2, 3], '1,,3,4', [0, 0, 0, 0]],
      ),
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      geometry: mixed(
        [
          POLYGON,
          { type: 'MultiPolygon', coordinates: [[RING], [[...RING].reverse()]] },
          { type: 'Feature', properties: {}, geometry: POLYGON },
          { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: POLYGON }] },
        ],
        [
          { type: 'Polygon', coordinates: RING },
          { type: 'Polygon', coordinates: [[null, 'x', [1], [1, 2, 3]]] },
          { type: 'Polygon', coordinates: [] },
          { type: 'Point', coordinates: [-0.4, 39.4] },
        ],
      ),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record(
      {
        place: DAY,
        bbox: COUNT,
        latitude: PERCENT,
        longitude: PERCENT,
        size_km: mixed([0.1, 0.5], [200, '5 km']),
      },
      { requiredKeys: ['size_km'] },
    ),
  },
  { weight: 1, arbitrary: fc.record({ place: mixed(['Paiporta, Spain'], ['39.4, -0.4']) }) },
);

/** What goes with a call of a tool. */
interface CallParts {
  /** Fields given in every call. */
  always: fc.Arbitrary<Record<string, unknown>>;
  /** Fields of which a call gets up to three. */
  others: Readonly<Record<string, Values>>;
}

const CALLS: Readonly<Record<string, CallParts>> = {
  imagery_get_image: {
    always: AREA,
    others: {
      date: LATEST,
      search_days: COUNT,
      scene_id: SCENE,
      view: VIEW,
      source: SOURCE,
      max_area_cloud: PERCENT,
      size_px: PIXELS,
    },
  },
  imagery_compare_dates: {
    always: joined(
      AREA,
      fc.oneof(
        { weight: 5, arbitrary: fc.record({ event_date: DAY }) },
        { weight: 5, arbitrary: fc.record({ before: BEFORE, after: AFTER }) },
        { weight: 1, arbitrary: fc.record({ before: BEFORE }) },
        { weight: 1, arbitrary: fc.record({ event_date: DAY, after: AFTER }) },
      ),
    ),
    others: {
      search_days: COUNT,
      view: VIEW,
      source: SOURCE,
      max_area_cloud: PERCENT,
      change: mixed(['none', 'burned_area', 'vegetation', 'open_water'], ['radar', 'flood']),
      size_px: PIXELS,
    },
  },
  imagery_measure_area: {
    always: joined(
      AREA,
      fc.record({
        measure: mixed(['vegetation', 'open_water', 'snow', 'surface_temperature'], ['NDVI']),
      }),
      fc.record({ start: EARLIER }),
    ),
    others: {
      end: LATER,
      every: mixed(['pass', 'month', 'year'], ['week']),
      season: mixed(['7', '7-8', '12-2', 'jul-aug'], ['summer', '13', '0-2']),
      min_clear_percent: PERCENT,
      source: mixed(['auto', 's2', 'landsat'], ['naip']),
      max_points: COUNT,
    },
  },
  imagery_get_land_cover: {
    always: AREA,
    others: {
      years: fc.oneof(
        {
          weight: 5,
          arbitrary: fc.array(fc.integer({ min: 2017, max: 2025 }), { minLength: 1, maxLength: 9 }),
        },
        { weight: 1, arbitrary: mixed([[2020]], [[2017, 2026], '2017-2023', 2020, ['2020']]) },
      ),
      include_map: FLAG,
      size_px: PIXELS,
    },
  },
  imagery_find_scenes: {
    always: AREA,
    others: {
      start: EARLIER,
      end: LATER,
      sources: fc.array(LISTED_SOURCE, { maxLength: 4 }),
      max_area_cloud: PERCENT,
      sort: mixed(['newest', 'clearest'], ['oldest']),
      near_date: DAY,
      scene_ids: fc.array(SCENE, { maxLength: 4 }),
      include_files: FLAG,
      assets: fc.array(ASSET, { maxLength: 5 }),
      limit: COUNT,
      cursor: CURSOR,
    },
  },
  imagery_find_disasters: {
    always: fc.oneof({ weight: 2, arbitrary: fc.constant({}) }, { weight: 1, arbitrary: AREA }),
    others: {
      query: mixed(['flood', '\u201cSpain\u201d floods', 'Aude 2025', 'hurricane'], ['.*', '%']),
      since: EARLIER,
      until: LATER,
      publisher: mixed(['vantor', 'Maxar', 'planet', 'noaa'], ['nasa']),
      limit: COUNT,
      cursor: CURSOR,
    },
  },
  imagery_list_reference: {
    always: fc.record({
      topic: mixed(['sources', 'views', 'measures', 'licenses', 'limits'], ['all', 'classes']),
    }),
    others: {},
  },
};

/** Arguments of a call as they arrive, after JSON. */
export function argumentsFor(tool: string): fc.Arbitrary<Record<string, unknown>> {
  const parts = CALLS[tool];
  if (!parts) throw new Error(`There are no values for ${tool}.`);
  const names = Object.keys(parts.others);
  return fc
    .tuple(
      parts.always,
      fc.subarray(names, { maxLength: Math.min(3, names.length) }),
      fc.record(parts.others),
    )
    .map(([always, chosen, values]) => {
      const others = Object.entries(values).filter(([name]) => chosen.includes(name));
      return JSON.parse(JSON.stringify({ ...always, ...Object.fromEntries(others) }));
    });
}

function joined(
  ...records: fc.Arbitrary<Record<string, unknown>>[]
): fc.Arbitrary<Record<string, unknown>> {
  return fc.tuple(...records).map((all) => Object.assign({}, ...all));
}
