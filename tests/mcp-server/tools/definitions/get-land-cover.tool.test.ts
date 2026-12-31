/**
 * @fileoverview Tests of `imagery_get_land_cover` as a client calls it. The catalog, the crop service, and the geocoder are fakes of `fetch`; everything between is the server's own code.
 * @module tests/mcp-server/tools/definitions/get-land-cover.tool.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getLandCoverTool } from '@/mcp-server/tools/definitions/get-land-cover.tool.js';
import { disposeServices, initServices } from '@/services/init-services.js';
import type { Bbox } from '@/services/types.js';
import { catalogOf } from '../../../helpers/catalog.js';
import { runToEnd } from '../../../helpers/clock.js';
import { delayed, FakeNetwork, json, silent, status } from '../../../helpers/fake-network.js';
import { useFreshClock } from '../../../helpers/fresh-clock.js';
import { GEOCODER, match, recordedPlace } from '../../../helpers/geocoder.js';
import { pixelAt } from '../../../helpers/jpeg.js';
import {
  CODE,
  IMPACT,
  MAP_FILES,
  mapFile,
  mapsAsked,
  mapTile,
  SHORE,
  type Strips,
  serveMaps,
} from '../../../helpers/land-cover-maps.js';
import { decodePng } from '../../../helpers/png.js';
import {
  fillRasterSlots,
  SHARED_REASONS,
  withStrictLimits,
} from '../../../helpers/shared-reasons.js';
import { notInText } from '../../../helpers/shown-in-text.js';
import { callTool, failingCall } from '../../../helpers/tool-call.js';

type Cover = z.infer<typeof getLandCoverTool.output> & { complete: boolean; notice?: string };

const network = new FakeNetwork();

beforeEach(() => {
  useFreshClock('2026-12-23T12:00:00Z');
  network.install();
  initServices();
});

afterEach(() => {
  disposeServices();
  vi.useRealTimers();
  network.restore();
});

const cover = (args: Record<string, unknown> = {}) =>
  callTool<Cover>(getLandCoverTool, { bbox: [...SHORE], ...args }, undefined, runToEnd);
const failing = (args: Record<string, unknown> = {}, signal?: AbortSignal) =>
  failingCall(getLandCoverTool, { bbox: [...SHORE], ...args }, signal, runToEnd);

/** Square kilometers by class, without the classes that have none. */
const km2Of = ({ classes }: Cover['years'][number]) =>
  Object.fromEntries(classes.filter(({ km2 }) => km2 > 0).map((one) => [one.class, one.km2]));
/** First, last, and change of every class that has ground in either year. */
const changeOf = ({ change }: Cover) =>
  Object.fromEntries(
    change
      .filter(({ first_km2, last_km2 }) => first_km2 > 0 || last_km2 > 0)
      .map((one) => [one.class, [one.first_km2, one.last_km2, one.change_km2]]),
  );

const { bareGround, builtArea, cloud, crops, floodedVegetation, noData } = CODE;
const { rangeland, snowIce, trees, water } = CODE;
/** Every class once, in 4 to 24% of the shore. */
const ALL_CLASSES: Strips = [
  [snowIce, 5],
  [water, 24],
  [trees, 19],
  [floodedVegetation, 16],
  [crops, 13],
  [builtArea, 11],
  [bareGround, 8],
  [rangeland, 4],
];
const NOISE =
  'The maps are classified by a model each year, so small changes can be classification noise.';

describe('a plain call', () => {
  it('measures the first and the last year, and the change between them', async () => {
    serveMaps(network, {
      2017: [
        [water, 50],
        [crops, 30],
        [builtArea, 20],
      ],
      2020: [[trees, 100]],
      2025: [
        [water, 44],
        [crops, 25],
        [builtArea, 31],
      ],
    });
    const { pictures, result, text } = await cover();
    expect(result).toMatchObject({
      status: 'ok',
      area: { resolved_from: 'bbox', bbox: [...SHORE], width_km: 4, height_km: 0.25, area_km2: 1 },
      missing_years: [],
      method: {
        formula: 'Ground area of the map pixels of each class',
        pixel_m: 10,
        scene_ids: [],
        credits: ['Annual land cover 2017, 2025 by Impact Observatory and Esri, CC BY 4.0'],
      },
      license: 'CC-BY-4.0',
      credit: 'Annual land cover 2017, 2025 by Impact Observatory and Esri, CC BY 4.0',
      complete: true,
      notice: NOISE,
    });
    // One percent of the shore is 0.01 square kilometers.
    expect(result.years).toEqual([
      {
        year: 2017,
        mapped_percent: 100,
        classes: [
          { class: 'water', km2: 0.5, percent: 50 },
          { class: 'crops', km2: 0.3, percent: 30 },
          { class: 'built_area', km2: 0.2, percent: 20 },
          { class: 'trees', km2: 0, percent: 0 },
          { class: 'flooded_vegetation', km2: 0, percent: 0 },
          { class: 'bare_ground', km2: 0, percent: 0 },
          { class: 'snow_ice', km2: 0, percent: 0 },
          { class: 'rangeland', km2: 0, percent: 0 },
        ],
      },
      expect.objectContaining({ year: 2025, mapped_percent: 100 }),
    ]);
    expect(result.years.map(km2Of)[1]).toEqual({ water: 0.44, built_area: 0.31, crops: 0.25 });
    expect(result.change).toHaveLength(8);
    expect(changeOf(result)).toEqual({
      water: [0.5, 0.44, -0.06],
      crops: [0.3, 0.25, -0.05],
      built_area: [0.2, 0.31, 0.11],
    });
    expect(pictures).toEqual([]);
    expect(notInText({ result, text })).toEqual([]);
    expect(text).toContain('### Change from 2017 to 2025, on ground mapped in both');
    expect(mapsAsked(network).sort()).toEqual(['30S-2017', '30S-2025']);
  });

  it('knows each class by its code in the maps, and lists the largest first', async () => {
    serveMaps(network, { 2020: ALL_CLASSES });
    const { result } = await cover({ years: [2020] });
    expect(result.years[0]?.classes).toEqual([
      { class: 'water', km2: 0.24, percent: 24 },
      { class: 'trees', km2: 0.19, percent: 19 },
      { class: 'flooded_vegetation', km2: 0.16, percent: 16 },
      { class: 'crops', km2: 0.13, percent: 13 },
      { class: 'built_area', km2: 0.11, percent: 11 },
      { class: 'bare_ground', km2: 0.08, percent: 8 },
      { class: 'snow_ice', km2: 0.05, percent: 5 },
      { class: 'rangeland', km2: 0.04, percent: 4 },
    ]);
  });

  it('takes the blank fields of a form as left out', async () => {
    serveMaps(network, { 2017: [[water, 100]], 2025: [[water, 100]] });
    const { pictures, result } = await cover({
      place: ' ',
      bbox: '-0.36, 39.34, -0.3136, 39.342252',
      include_map: '',
    });
    expect(result.area.bbox).toEqual([...SHORE]);
    expect(result.years.map(({ year }) => year)).toEqual([2017, 2025]);
    expect(pictures).toEqual([]);
  });
});

describe('ground without a class', () => {
  it('is cloud, no data, and every code the table of classes lacks', async () => {
    // Codes 3 and 6 belonged to grass and scrub in the first edition of the maps.
    serveMaps(network, {
      2020: [
        [cloud, 10],
        [noData, 10],
        [3, 5],
        [6, 5],
        [12, 5],
        [255, 5],
        [water, 45],
        [crops, 15],
      ],
    });
    const { result, text } = await cover({ years: [2020] });
    const [year] = result.years;
    // 60 of 100 parts have a class, and 45 of these 60 are water.
    expect(year?.mapped_percent).toBe(60);
    expect(year?.classes.slice(0, 3)).toEqual([
      { class: 'water', km2: 0.45, percent: 75 },
      { class: 'crops', km2: 0.15, percent: 25 },
      { class: 'trees', km2: 0, percent: 0 },
    ]);
    expect(result.complete).toBe(true);
    expect(text).toContain('mapped_percent: 60');
  });

  it('in either year is left out of the change', async () => {
    serveMaps(network, {
      2017: [
        [cloud, 20],
        [water, 40],
        [crops, 40],
      ],
      2025: [
        [water, 50],
        [builtArea, 30],
        [noData, 20],
      ],
    });
    const { result } = await cover();
    expect(result.years.map(km2Of)).toEqual([
      { water: 0.4, crops: 0.4 },
      { water: 0.5, built_area: 0.3 },
    ]);
    // Mapped in both are the parts from 20 to 80: water to 60 and crops to 80 at first, water to 50
    // and built area to 80 at last.
    expect(changeOf(result)).toEqual({
      water: [0.4, 0.3, -0.1],
      crops: [0.2, 0, -0.2],
      built_area: [0, 0.3, 0.3],
    });
  });

  it('that no other year shares with it gives no change', async () => {
    serveMaps(network, {
      2017: [[water, 50]],
      2025: [
        [cloud, 50],
        [water, 50],
      ],
    });
    const { result, text } = await cover();
    expect(result).toMatchObject({ status: 'ok', change: [], complete: true });
    expect(result).not.toHaveProperty('notice');
    expect(text).toContain('### Change\n- none');
  });
});

describe('years', () => {
  it('come once each and oldest first, whatever their order', async () => {
    serveMaps(network, {
      2017: [[water, 100]],
      2018: [[crops, 100]],
      2019: [[trees, 100]],
      2023: [
        [water, 90],
        [crops, 10],
      ],
    });
    const { result } = await cover({ years: [2023, 2018, 2017, 2023, 2019, 2017] });
    expect(result.years.map(({ year }) => year)).toEqual([2017, 2018, 2019, 2023]);
    expect(changeOf(result)).toEqual({ water: [1, 0.9, -0.1], crops: [0, 0.1, 0.1] });
    expect(result.credit).toBe(
      'Annual land cover 2017-2019, 2023 by Impact Observatory and Esri, CC BY 4.0',
    );
    expect(mapsAsked(network)).toHaveLength(4);
  });

  it('can be one, which has no change and nothing to warn of', async () => {
    serveMaps(network, { 2020: [[water, 100]] });
    const { result, text } = await cover({ years: [2020, 2020] });
    expect(result).toMatchObject({ status: 'ok', change: [], missing_years: [], complete: true });
    expect(result).not.toHaveProperty('notice');
    expect(notInText({ result, text })).toEqual([]);
  });

  it.each([
    ['before the first map', [2016]],
    ['after the last map', [2017, 2026]],
    ['between two years', [2019.5]],
    ['in words that name none', 'the last two'],
  ])('%s are refused, and the message names the field', async (_, years) => {
    const { code, text } = await failing({ years });
    expect(code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(text).toContain('years');
    expect(network.sent).toEqual([]);
  });
});

describe('a year that can not be read', () => {
  const RECOVERED = {
    2017: [
      [water, 60],
      [crops, 40],
    ],
    2020: [[water, 100]],
    2023: [
      [water, 50],
      [crops, 50],
    ],
  } satisfies Record<number, Strips>;

  it('is named, the others are measured, and the call it advises reads it', async () => {
    serveMaps(network, { ...RECOVERED, 2017: status(503) });
    const { result, text } = await cover({ years: [2017, 2020, 2023] });
    expect(result.years.map(({ year }) => year)).toEqual([2020, 2023]);
    expect(result).toMatchObject({
      status: 'ok',
      missing_years: [2017],
      complete: false,
      notice: `2017 could not be read; call again with years set to them. ${NOISE}`,
      credit: 'Annual land cover 2020, 2023 by Impact Observatory and Esri, CC BY 4.0',
    });
    // The change starts at the first year that was read.
    expect(changeOf(result)).toEqual({ water: [1, 0.5, -0.5], crops: [0, 0.5, 0.5] });
    expect(text).toContain('### Change from 2020 to 2023');
    expect(text).toContain('missing_years: 2017');
    expect(notInText({ result, text })).toEqual([]);

    serveMaps(network, RECOVERED);
    const again = await cover({ years: result.missing_years });
    expect(again.result).toMatchObject({ missing_years: [], complete: true });
    expect(again.result.years.map(km2Of)).toEqual([{ water: 0.6, crops: 0.4 }]);
  });

  it('because the service lacks its file is missing too', async () => {
    serveMaps(network, { ...RECOVERED, 2020: status(404), 2023: status(404) });
    const { result } = await cover({ years: [2017, 2020, 2023] });
    expect(result).toMatchObject({ missing_years: [2020, 2023], change: [], complete: false });
    expect(result.notice).toBe('2020, 2023 could not be read; call again with years set to them.');
  });
});

describe('an area the maps do not cover', () => {
  it('is not mapped, and the notice names the tool that shows it', async () => {
    serveMaps(network, {});
    const { pictures, result, text } = await cover({ include_map: true });
    const none = { mapped_percent: 0, classes: [] };
    expect(result).toMatchObject({
      status: 'not_mapped',
      years: [
        { year: 2017, ...none },
        { year: 2025, ...none },
      ],
      change: [],
      missing_years: [],
      complete: true,
      notice:
        'The land cover maps hold no data here. Use imagery_get_image for a picture of the area.',
    });
    for (const year of result.years) expect(year).not.toHaveProperty('image');
    expect(pictures).toEqual([]);
    expect(mapsAsked(network)).toEqual([]);
    expect(text).toContain('status: not_mapped');
    expect(text).toContain('- classes: none');
  });

  it('in some years only is measured in the others', async () => {
    serveMaps(network, { 2017: [[noData, 100]], 2025: [[water, 100]] });
    const { pictures, result } = await cover({ include_map: true });
    expect(result).toMatchObject({ status: 'ok', change: [], complete: true });
    expect(result.years[0]).toEqual({ year: 2017, mapped_percent: 0, classes: [] });
    expect(result.years[1]?.image?.block).toBe(1);
    expect(pictures).toHaveLength(1);
  });
});

describe('include_map', () => {
  /** Colors of the classes as red, green, and blue. */
  const BLUE = [0x41, 0x9b, 0xdf];
  const ORANGE = [0xe4, 0x96, 0x35];
  const RED = [0xc4, 0x28, 0x1b];
  const DARK = [0x28, 0x28, 0x28];

  /** Colors along the middle of a map, at the percents given from west to east. */
  const colorsAt = (png: Uint8Array | undefined, percents: readonly number[]) => {
    if (!png) throw new Error('There is no such picture.');
    const picture = decodePng(png);
    const middle = Math.floor(picture.height / 2);
    return percents.map((percent) =>
      pixelAt(picture, Math.floor((percent * picture.width) / 100), middle),
    );
  };

  it('draws one map a year in the colors of its classes, with the same facts in both surfaces', async () => {
    serveMaps(network, {
      2017: [
        [water, 50],
        [crops, 30],
        [cloud, 20],
      ],
      2025: [
        [water, 25],
        [builtArea, 75],
      ],
    });
    const { mimeTypes, pictures, result, text } = await cover({ include_map: true });
    expect(result.years.map(({ image }) => image)).toEqual([
      {
        block: 1,
        role: 'land_cover',
        // 400 by 25 cells, each repeated twice to stay under 1024 pixels.
        width_px: 800,
        height_px: 50,
        m_per_px: 5,
        enlarged: true,
        legend: [
          { color: '#419BDF', label: 'water' },
          { color: '#E49635', label: 'crops' },
          { color: '#282828', label: 'no data or cloud' },
        ],
        source_urls: [],
      },
      expect.objectContaining({
        block: 2,
        legend: [
          { color: '#419BDF', label: 'water' },
          { color: '#C4281B', label: 'built area' },
        ],
      }),
    ]);
    const [first, second] = pictures;
    expect(mimeTypes).toEqual(['image/png', 'image/png']);
    expect(decodePng(first ?? new Uint8Array())).toMatchObject({ width: 800, height: 50 });
    expect(colorsAt(first, [2, 48, 52, 78, 82, 98])).toEqual([
      BLUE,
      BLUE,
      ORANGE,
      ORANGE,
      DARK,
      DARK,
    ]);
    expect(colorsAt(second, [2, 23, 27, 98])).toEqual([BLUE, BLUE, RED, RED]);
    expect(notInText({ result, text })).toEqual([]);
    expect(text).toContain('### Image block 2: land_cover');
  });

  it.each([64, 128, 1024])(
    'at size_px %d shows the colors of its legend and no others, also where a class is one pixel wide',
    async (size_px) => {
      // Channels of 4 cells between fields of 8, which a reduced map draws one or two pixels wide.
      const channels = Array.from(
        { length: 33 },
        () =>
          [
            [water, 1],
            [crops, 2],
          ] as const,
      ).flat();
      serveMaps(network, { 2017: [...channels, [water, 1]], 2025: [[trees, 100]] });
      const { pictures, result } = await cover({ include_map: true, size_px });
      const { height, rgb, width } = decodePng(pictures[0] ?? new Uint8Array());
      const shown = new Set(
        Array.from({ length: width * height }, (_, pixel) =>
          `#${[...rgb.subarray(3 * pixel, 3 * pixel + 3)].map((value) => value.toString(16).padStart(2, '0')).join('')}`.toUpperCase(),
        ),
      );
      const legend = result.years[0]?.image?.legend.map(({ color }) => color);
      expect([...shown].sort()).toEqual(legend?.toSorted());
      expect(legend).toEqual(['#419BDF', '#E49635']);
    },
  );

  it('names every class of the map in the legend, by the color it has there', async () => {
    serveMaps(network, { 2020: ALL_CLASSES });
    const { pictures, result } = await cover({ years: [2020], include_map: true });
    const legend = result.years[0]?.image?.legend ?? [];
    expect(legend).toEqual([
      { color: '#419BDF', label: 'water' },
      { color: '#397D49', label: 'trees' },
      { color: '#7A87C6', label: 'flooded vegetation' },
      { color: '#E49635', label: 'crops' },
      { color: '#C4281B', label: 'built area' },
      { color: '#A59B8F', label: 'bare ground' },
      { color: '#A8EBFF', label: 'snow and ice' },
      { color: '#E3E2C3', label: 'rangeland' },
    ]);
    const byLabel = new Map(legend.map(({ color, label }) => [label, color]));
    const inOrder = [
      'snow and ice',
      'water',
      'trees',
      'flooded vegetation',
      'crops',
      'built area',
      'bare ground',
      'rangeland',
    ].map((label) => (byLabel.get(label) ?? '').slice(1).match(/../g) ?? []);
    // The middle of each strip.
    expect(colorsAt(pictures[0], [2.5, 17, 38.5, 56, 70.5, 82.5, 92, 98])).toEqual(
      inOrder.map((pairs) => pairs.map((pair) => Number.parseInt(pair, 16))),
    );
  });

  it('shows a map over 512 pixels long as it was measured', async () => {
    // 6.00 km by 0.10 km: 600 by 10 cells, and twice as many would be over 1024.
    const long: Bbox = [-0.36, 39.34, -0.290401, 39.340901];
    serveMaps(network, { 2020: [[water, 100]] }, long);
    const { result } = await cover({ bbox: long, years: [2020], include_map: true });
    expect(result.years[0]?.image).toMatchObject({
      width_px: 600,
      height_px: 10,
      m_per_px: 10,
      enlarged: false,
    });
  });

  it('limits map size with size_px without changing measurements or adding requests', async () => {
    serveMaps(network, {
      2017: [
        [water, 50],
        [crops, 30],
        [cloud, 20],
      ],
      2025: [
        [water, 25],
        [builtArea, 75],
      ],
    });
    const full = await cover({ include_map: true, size_px: 1024 });
    const askedBefore = network.sent.length;
    const small = await cover({ include_map: true, size_px: 128 });
    expect(
      small.result.years.map(({ classes, mapped_percent }) => ({ classes, mapped_percent })),
    ).toEqual(
      full.result.years.map(({ classes, mapped_percent }) => ({ classes, mapped_percent })),
    );
    expect(small.result.change).toEqual(full.result.change);
    expect(small.result.method.pixel_m).toBe(10);
    expect(small.result.years[0]?.image).toMatchObject({
      block: 1,
      role: 'land_cover',
      width_px: 128,
      height_px: 8,
      m_per_px: 31.3,
      enlarged: false,
    });
    expect(decodePng(small.pictures[0] ?? new Uint8Array())).toMatchObject({
      width: 128,
      height: 8,
    });
    expect(small.pictures[0]?.byteLength).toBeLessThan(full.pictures[0]?.byteLength ?? 0);
    expect(notInText({ result: small.result, text: small.text })).toEqual([]);
    // Changing map size never needs more byte ranges.
    expect(network.sent.length - askedBefore).toBeLessThanOrEqual(askedBefore);

    // Enlargement caps at min(size_px, 1024): 500 -> 1x (400x25); 2048 -> 2x (800x50, same as 1024).
    const cappedEnlarge = await cover({ include_map: true, size_px: 500 });
    expect(cappedEnlarge.result.years[0]?.image).toMatchObject({
      width_px: 400,
      height_px: 25,
      m_per_px: 10,
      enlarged: false,
    });
    const large = await cover({ include_map: true, size_px: 2048 });
    expect(large.result.years[0]?.image).toEqual(full.result.years[0]?.image);
    const blankSize = await cover({ include_map: true, size_px: '' });
    expect(blankSize.result).toEqual(full.result);
    const clamped = await cover({ include_map: true, size_px: 3000 });
    expect(clamped.result.years[0]?.image).toEqual(full.result.years[0]?.image);
    expect(clamped.result.notice).toContain(
      'size_px was lowered from 3000 to 2048, the largest value accepted.',
    );
  });

  it('refuses size_px below 64, and over_limit when IMAGERY_CLAMP_LIMITS is false', async () => {
    const tooSmall = await failing({ include_map: true, size_px: 63 });
    expect(tooSmall.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(tooSmall.text).toContain('size_px');

    const strict = await withStrictLimits(
      async () =>
        (await import('@/mcp-server/tools/definitions/get-land-cover.tool.js')).getLandCoverTool,
    );
    const over = await failingCall(strict, { bbox: [...SHORE], include_map: true, size_px: 3000 });
    expect(over.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(over.data.reason).toBe('over_limit');
    expect(over.message).toMatch(/size_px.*2048/);
    expect(over.text).toContain('Lower the field named in this message to its cap');
  });
});

describe('a geometry', () => {
  const [west, south, east, north] = SHORE;
  const at = (percent: number) => west + ((east - west) * percent) / 100;
  /** The part of the shore between two percents of its length. */
  const between = (from: number, to: number) => [
    [
      [at(from), south],
      [at(to), south],
      [at(to), north],
      [at(from), north],
      [at(from), south],
    ],
  ];

  it('is measured inside its outline alone, and the map is dark around it', async () => {
    serveMaps(network, {
      2020: [
        [trees, 25],
        [water, 25],
        [cloud, 15],
        [crops, 35],
      ],
    });
    // Two pieces that together span the shore: 0 to 40, and 60 to 100.
    const { pictures, result, text } = await cover({
      bbox: undefined,
      geometry: { type: 'MultiPolygon', coordinates: [between(0, 40), between(60, 100)] },
      years: [2020],
      include_map: true,
    });
    expect(result.area).toMatchObject({ resolved_from: 'geometry', width_km: 4, area_km2: 0.8 });
    // Trees to 25, water to 40, cloud from 60 to 65, and crops to 100: 75 of 80 parts are mapped.
    expect(result.years[0]).toMatchObject({ mapped_percent: 93.8 });
    expect(result.years.map(km2Of)).toEqual([{ crops: 0.35, trees: 0.25, water: 0.15 }]);
    expect(result.years[0]?.classes[0]?.percent).toBe(46.7);
    expect(result.years[0]?.image?.legend).toEqual([
      { color: '#419BDF', label: 'water' },
      { color: '#397D49', label: 'trees' },
      { color: '#E49635', label: 'crops' },
      { color: '#282828', label: 'outside the geometry, or no data or cloud' },
    ]);
    const picture = decodePng(pictures[0] ?? new Uint8Array());
    const dark = (percent: number) =>
      Math.max(...pixelAt(picture, Math.floor(percent * 8), 25)) < 60;
    expect([5, 38, 42, 58, 62, 68, 98].map(dark)).toEqual([
      false,
      false,
      true,
      true,
      true,
      false,
      false,
    ]);
    expect(result).not.toHaveProperty('notice');
    expect(notInText({ result, text })).toEqual([]);
  });

  it('leaves out the classes around it, in the figures, the change, and the legend', async () => {
    serveMaps(network, {
      2017: [
        [trees, 50],
        [crops, 50],
      ],
      2025: [
        [builtArea, 50],
        [crops, 20],
        [builtArea, 30],
      ],
    });
    const outline = { type: 'Polygon', coordinates: between(50, 100) };
    const { result } = await cover({ bbox: undefined, geometry: outline, include_map: true });
    expect(result.years.map(km2Of)).toEqual([{ crops: 0.5 }, { built_area: 0.3, crops: 0.2 }]);
    expect(changeOf(result)).toEqual({ crops: [0.5, 0.2, -0.3], built_area: [0, 0.3, 0.3] });
    // The box of this geometry is the geometry itself, so nothing lies outside.
    expect(result.years[0]?.image?.legend).toEqual([{ color: '#E49635', label: 'crops' }]);
  });

  it('narrower than one measured pixel is measured with the box around it, and the notice says so', async () => {
    serveMaps(network, { 2020: [[water, 100]] });
    // A strip of 2 m along the south edge, and one along the north edge. The first row of cells has
    // its centers 5 m from each.
    const strip = (from: number, to: number) => [
      [
        [west, from],
        [east, from],
        [east, to],
        [west, to],
        [west, from],
      ],
    ];
    const { result, text } = await cover({
      bbox: undefined,
      geometry: {
        type: 'MultiPolygon',
        coordinates: [strip(south, south + 0.000018), strip(north - 0.000018, north)],
      },
      years: [2020],
    });
    expect(result.area).toMatchObject({ bbox: [...SHORE], area_km2: 0.02 });
    expect(result.years).toMatchObject([{ mapped_percent: 100 }]);
    expect(result.years.map(km2Of)).toEqual([{ water: 1 }]);
    expect(result.notice).toBe(
      'The geometry is narrower than one measured pixel, so the figures cover the box around it.',
    );
    expect(text).toContain('The geometry is narrower than one measured pixel');
    expect(result.complete).toBe(true);
  });
});

describe('a place', () => {
  it('over 110 km on a side is measured around its center, and the notice says so', async () => {
    network.on(GEOCODER, recordedPlace('jamaica'));
    // A map of 0.02 by 0.02 degrees inside the 40 km around the middle of the island.
    const forest: Bbox = [-77.32, 18.14, -77.3, 18.16];
    network.on(IMPACT, catalogOf([mapTile('18Q', 2020, forest)]));
    network.on(
      MAP_FILES,
      mapFile(forest, 18, (x, y) => (x >= 0 && x < 1 && y >= 0 && y < 1 ? trees : 0)),
    );
    const { result, text } = await cover({ bbox: undefined, place: 'Jamaica', years: [2020] });
    expect(result.area).toMatchObject({
      adjusted: 'cut_to_center',
      width_km: 40,
      height_km: 40,
      area_km2: 1600,
    });
    expect(result.method.pixel_m).toBe(39.1);
    expect(result.notice).toBe(
      'The place is over 110 km on a side, so the result covers a 40 km square around its center alone. Name a town in it or pass a bbox for another part.',
    );
    expect(text).toContain('Name a town in it or pass a bbox');
    // At 18.15 degrees the map is 2.12 km wide and 2.21 km high: 4.68 of 1600 square kilometers.
    const [year] = result.years;
    expect(year).toMatchObject({ mapped_percent: 0.3 });
    expect(year?.classes[0]).toMatchObject({ class: 'trees', percent: 100 });
    expect(year?.classes[0]?.km2).toBeCloseTo(4.68, 0);
    expect(result.complete).toBe(true);
  });

  it('is found the same way however its name is typed', async () => {
    serveMaps(network, { 2020: [[water, 100]] });
    network.on(GEOCODER, json([match("L'Albufera de València, Spain", SHORE)]));
    const typed = [
      "L'Albufera de València",
      // Curly apostrophe, accent as a mark of its own, two spaces, and a zero-width space.
      'L\u2019Albufera  de Vale\u0300ncia\u200b ',
    ];
    const answers = [];
    for (const place of typed) {
      answers.push(await cover({ bbox: undefined, place, years: [2020] }));
    }
    // A place under 1 km on a side is widened to it: 4 km by 1 km.
    expect(answers[0]?.result.years.map(km2Of)).toEqual([{ water: 4 }]);
    expect(answers[0]?.result.area.adjusted).toBe('padded_to_minimum');
    expect(answers[1]?.result).toEqual(answers[0]?.result);
    expect(network.sentTo(GEOCODER).map(({ url }) => url.searchParams.get('q'))).toEqual([
      "L'Albufera de València",
    ]);
    expect(answers[0]?.result.area.attribution).toBe(
      'Place lookup © OpenStreetMap contributors, ODbL',
    );
  });
});

describe('an area across the 180° meridian', () => {
  /** Taveuni, Fiji: 2.00 km by 0.25 km, half on each side. */
  const TAVEUNI: Bbox = [179.990616, -16.85, -179.990616, -16.84774];
  /** The catalog states the whole globe as the box of both zones. */
  const GLOBE = [-180, -24.02922, 180, -15.97911];
  const zones = (year: number) => [mapTile('60K', year, GLOBE), mapTile('01K', year, GLOBE)];
  const FRAGMENT =
    'Along the 180° meridian the maps have gaps and show some land as water. Compare mapped_percent between years, and check the area with imagery_get_image.';

  it('is measured on both sides, with a word on the maps there', async () => {
    network.on(IMPACT, catalogOf(zones(2020)));
    // Zone 60K holds the ground west of the meridian, and 01K half of the ground east of it.
    network.on(
      `${MAP_FILES.slice(0, -1)}60K*`,
      mapFile([TAVEUNI[0], TAVEUNI[1], 180, TAVEUNI[3]], 60, (x) => (x < 1 ? trees : 0)),
    );
    network.on(
      `${MAP_FILES.slice(0, -1)}01K*`,
      mapFile([-180, TAVEUNI[1], TAVEUNI[2], TAVEUNI[3]], 1, (x) =>
        x >= 0 && x < 0.5 ? water : 0,
      ),
    );
    const { pictures, result, text } = await cover({
      bbox: TAVEUNI,
      years: [2020],
      include_map: true,
    });
    expect(result.area).toMatchObject({ width_km: 2, area_km2: 0.5 });
    expect(result.years[0]?.mapped_percent).toBe(75);
    expect(result.years.map(km2Of)).toEqual([{ trees: 0.25, water: 0.13 }]);
    expect(result.notice).toBe(FRAGMENT);
    expect(text).toContain('Along the 180° meridian');
    // The part west of the meridian is on the left.
    const picture = decodePng(pictures[0] ?? new Uint8Array());
    const [green, blue, dark] = [10, 60, 90].map((percent) =>
      pixelAt(picture, Math.floor((percent * picture.width) / 100), 30),
    );
    expect(green?.[1]).toBeGreaterThan(green?.[2] ?? 255);
    expect(blue?.[2]).toBeGreaterThan(200);
    expect(Math.max(...(dark ?? [255]))).toBeLessThan(60);
  });

  it('that no map covers gets no word on them', async () => {
    network.on(IMPACT, catalogOf([]));
    const { result } = await cover({ bbox: TAVEUNI });
    expect(result.status).toBe('not_mapped');
    expect(result.notice).not.toContain('meridian');
  });
});

describe('the time of a call', () => {
  it('ends it with the years read by then', async () => {
    const strips: Strips = [[water, 100]];
    const never = silent();
    serveMaps(network, {
      2017: strips,
      2018: never,
      2019: never,
      2020: never,
      2021: never,
      2022: never,
      2023: never,
    });
    const { elapsedMs, result, text } = await cover({
      years: [2017, 2018, 2019, 2020, 2021, 2022, 2023],
      include_map: true,
    });
    expect(elapsedMs).toBeLessThanOrEqual(50_000);
    expect(result.years.map(({ year }) => year)).toEqual([2017]);
    expect(result.years[0]?.image?.block).toBe(1);
    expect(result).toMatchObject({
      status: 'ok',
      missing_years: [2018, 2019, 2020, 2021, 2022, 2023],
      complete: false,
      notice:
        '2018, 2019, 2020, 2021, 2022, 2023 could not be read; call again with years set to them.',
      credit: 'Annual land cover 2017 by Impact Observatory and Esri, CC BY 4.0',
    });
    expect(text).toContain('missing_years: 2018, 2019, 2020, 2021, 2022, 2023');
  });

  it('is up before any map is read when the lookup, the wait for a slot, the search, and the maps are all slow', async () => {
    // The TIFF header arrives after 4 s. The pixel range never answers.
    const file = mapFile(SHORE, 30, () => water);
    const slow: typeof file = (request) =>
      request.headers.get('Range')?.startsWith('bytes=0-')
        ? delayed(4000, file)(request)
        : silent()(request);
    serveMaps(network, { 2017: slow, 2025: slow });
    const town = json([match('El Palmar, Valencia, Spain', SHORE)]);
    // Each answers its second request, after an attempt of 8 s that got nothing.
    network.on(GEOCODER, silent(), delayed(2500, town));
    network.on(
      IMPACT,
      silent(),
      delayed(2500, catalogOf([mapTile('30S', 2017), mapTile('30S', 2025)])),
    );
    const release = fillRasterSlots();
    setTimeout(release, 20_000);
    const failure = await failing({ bbox: undefined, place: 'El Palmar' });
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: { reason: 'deadline_exceeded', retryable: true },
      message: 'The call reached its limit of 50 s before the map of a year was read.',
    });
    expect(failure.elapsedMs).toBe(50_000);
    expect(failure.text).toContain('Call again with a smaller area or fewer years');
  });
});

describe('a call that fails', () => {
  it('when no year can be read says so, and names the tool that measures without the maps', async () => {
    serveMaps(network, { 2017: status(503), 2025: status(503) });
    const failure = await failing();
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'source_unavailable', retryable: true },
    });
    expect(failure.message).toContain('io-10m-annual-lulc.s3.us-west-2.amazonaws.com');
    expect(failure.data.recovery).toMatchObject({
      hint: expect.stringContaining('imagery_measure_area'),
    });
    expect(failure.text).toContain('call imagery_measure_area for vegetation or water');
  });

  it('when the service has none of the files names the years', async () => {
    serveMaps(network, { 2019: status(404), 2021: status(404) });
    const failure = await failing({ years: [2021, 2019] });
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'source_unavailable' },
      message: 'The map service did not deliver the maps of 2019, 2021 for this area.',
    });
    expect(failure.text).toContain('Retry shortly');
  });

  it('when the search for maps fails is no area without maps', async () => {
    network.on(IMPACT, status(503));
    expect((await failing()).data.reason).toBe('source_unavailable');
  });

  it('when every slot stays taken tells how long to wait', async () => {
    serveMaps(network, { 2020: [[water, 100]] });
    const release = fillRasterSlots();
    const failure = await failing({ years: [2020] });
    release();
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'server_busy', retryAfter: expect.any(Number), retryable: true },
    });
    expect(failure.elapsedMs).toBe(10_000);
    expect(failure.text).toContain(`Try again in ${failure.data.retryAfter} s`);
    expect(failure.text).toContain('Wait the number of seconds in retryAfter');
    expect(mapsAsked(network)).toEqual([]);
  });

  it('when the caller leaves ends with the reason of the caller', async () => {
    serveMaps(network, { 2017: [[water, 100]], 2025: silent() });
    const caller = new AbortController();
    setTimeout(() => caller.abort(new Error('The client closed the call.')), 500);
    const failure = await failing({}, caller.signal);
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.RequestCancelled,
      message: expect.stringContaining('The client closed the call.'),
    });
    expect(failure.elapsedMs).toBe(500);
  });

  const OF_THE_AREA = [
    'invalid_area',
    'ambiguous_place',
    'place_not_found',
    'geocoder_unavailable',
    'area_too_large',
  ];
  it.each(SHARED_REASONS.filter(({ reason }) => OF_THE_AREA.includes(reason)))(
    'for $reason says what to do on both surfaces',
    async ({ args, arrange, code, message, reason, recovery }) => {
      arrange?.(network);
      const failure = await failing(args);
      expect(failure).toMatchObject({ code, data: { reason } });
      expect(failure.message).toMatch(message);
      expect(failure.data.recovery).toMatchObject({ hint: expect.stringMatching(recovery) });
      expect(failure.text).toMatch(message);
      expect(failure.text).toMatch(recovery);
      expect(network.sentTo(IMPACT)).toEqual([]);
    },
  );
});
