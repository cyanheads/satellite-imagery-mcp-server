/**
 * @fileoverview Tests of `imagery_find_scenes` as a client calls it. The catalogs, the crop services, the open files, and the geocoder are fakes of `fetch`; everything between is the server's own code.
 * @module tests/mcp-server/tools/definitions/find-scenes.tool.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { decodeCursor, encodeCursor, type PaginationState } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findScenesTool } from '@/mcp-server/tools/definitions/find-scenes.tool.js';
import { disposeServices, initServices } from '@/services/init-services.js';
import { getServices } from '@/services/registry.js';
import { HOT, HOT_LICENSE, type Item, PLANETARY, searchIn } from '../../../helpers/catalog.js';
import { runToEnd } from '../../../helpers/clock.js';
import {
  documentsOf,
  MAXAR_FILES,
  MAXAR_URL,
  PLANET_FILES,
  recordedCatalogs,
  VANTOR_FILES,
} from '../../../helpers/disasters.js';
import {
  EARTH_SEARCH,
  earthItem,
  earthSearchOf,
  FIRST_FILES,
} from '../../../helpers/earth-search.js';
import {
  delayed,
  FakeNetwork,
  json,
  type Reply,
  type SentRequest,
  silent,
  status,
} from '../../../helpers/fake-network.js';
import { useFreshClock } from '../../../helpers/fresh-clock.js';
import { GEOCODER, match, recordedPlace } from '../../../helpers/geocoder.js';
import { plainText } from '../../../helpers/markdown.js';
import { openTiles } from '../../../helpers/open-tiles.js';
import { cropIn, HOT_CROPS, PLANETARY_CROPS } from '../../../helpers/renderer.js';
import {
  cropsOf,
  PAIPORTA,
  type Scene,
  sceneOf,
  searchOf,
  serveScenes,
} from '../../../helpers/scenes.js';
import { notInText } from '../../../helpers/shown-in-text.js';
import { callTool, failingCall, missingFromText } from '../../../helpers/tool-call.js';

type Listed = z.infer<typeof findScenesTool.output> & { complete: boolean; notice?: string };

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

const list = (args: Record<string, unknown> = {}) =>
  callTool<Listed>(findScenesTool, { bbox: PAIPORTA, ...args });
const fails = (args: Record<string, unknown>) =>
  failingCall(findScenesTool, { bbox: PAIPORTA, ...args });
/** Sends a call that mostly waits, with a clock that jumps from one timer to the next. */
async function waitingCall(args: Record<string, unknown>) {
  const { elapsedMs, error, value } = await runToEnd(() =>
    runToolContract(findScenesTool, { bbox: PAIPORTA, ...args }),
  );
  if (!value) throw error;
  const text = value.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
  return { elapsedMs, structured: value.structuredContent as unknown, text: plainText(text) };
}
const idsOf = ({ scenes }: Pick<Listed, 'scenes'>) => scenes.map(({ scene_id }) => scene_id);

const s2 = (day: string) => `sentinel-2/S2B_${day.replaceAll('-', '')}T105109_R051`;
const landsat = (day: string) => `landsat/LC08_198_${day.replaceAll('-', '')}`;
const sentinel2On = (day: string, facts?: Parameters<typeof sceneOf>[2]) =>
  sceneOf('sentinel2Tile30', day, facts);
const landsatOn = (day: string, facts?: Parameters<typeof sceneOf>[2]) =>
  sceneOf('landsat', day, facts);

/** True for the search that looks for the first pass after a day. */
const isOldestFirst = (request: SentRequest) => searchIn(request).isOldestFirst;

/** True for the search of the 60 days around 2013-12-31. */
const isAroundEndOf2013 = (request: SentRequest) =>
  /^2013-1[01]-.*\/2014-03-/.test(searchIn(request).datetime);

/** Fails a reply for the collections named, and answers the others. */
const failingFor = (collections: string[], reply: Reply): Reply => {
  const down = status(503);
  return (request) =>
    (searchIn(request).collections.some((one) => collections.includes(one)) ? down : reply)(
      request,
    );
};

/** One scene of every source. */
const everySource = (): Scene[] => [
  sentinel2On('2026-12-20', { cloud: 25, sceneCloud: 61.24 }),
  landsatOn('2026-12-15', { cloud: 50, covers: 50 }),
  sceneOf('sentinel1', '2026-12-18'),
  sceneOf('naipWest', '2023-10-07', { covers: 75 }),
  sceneOf('vantor', '2026-11-05'),
  sceneOf('maxar', '2024-10-31'),
  sceneOf('planetSouth', '2026-12-18', { cloud: 50 }),
  sceneOf('drone', '2024-10-01'),
];

describe('a plain call', () => {
  it('lists the passes of every source but radar, newest first, as checked over the area', async () => {
    serveScenes(network, everySource());
    const { result } = await list();
    expect(idsOf(result)).toEqual([
      s2('2026-12-20'),
      'planet/9171091',
      landsat('2026-12-15'),
      'vantor/B110001101732410',
      'maxar/10300101074E6F00',
      'openaerialmap/67556e969da8040001df9950',
      'naip/2023',
    ]);
    expect(result).toMatchObject({
      start: '2026-10-24',
      end: '2026-12-23',
      total_passes: 7,
      filtered_out: 0,
      unknown_scene_ids: [],
      complete: true,
    });
    expect(result).not.toHaveProperty('next_cursor');
    expect(result).not.toHaveProperty('notice');
    expect(result.scenes[0]).toMatchObject({
      source: 'sentinel-2',
      satellite: 'Sentinel-2B',
      taken_at: '2026-12-20T10:51:09Z',
      m_per_px_native: 10,
      covers_area_percent: 100,
      area_cloud_percent: 25,
      area_clear_percent: 75,
      scene_cloud_percent: 61.2,
      area_checked: true,
      served_by: 'planetary_computer',
      credit: 'Contains modified Copernicus Sentinel data 2026',
    });
    expect(result.scenes[2]).toMatchObject({
      covers_area_percent: 50,
      area_cloud_percent: 50,
      covers_bbox: [-0.43, 39.41, -0.415, 39.433],
    });
    expect(result.scenes[6]).toMatchObject({ covers_area_percent: 75, area_checked: true });
    expect(result.scenes[6]).not.toHaveProperty('area_cloud_percent');
    expect(result.scenes[0]).not.toHaveProperty('days_from_request');
    expect(result.scenes[0]).not.toHaveProperty('files');
  });

  it('says where an image lies that is too small to leave a pixel in the area', async () => {
    const drone = sceneOf('drone', '2024-10-01', { covers: 0 });
    drone.item.bbox = [-0.42, 39.42, -0.4198, 39.4202];
    serveScenes(network, [drone]);
    const { result, text } = await list();
    expect(result.scenes[0]).toMatchObject({
      covers_area_percent: 0,
      covers_bbox: [-0.42, 39.42, -0.4198, 39.4202],
      area_checked: true,
    });
    expect(notInText({ result, text })).toEqual([]);
  });

  it('names the newest pass of every source, radar among them', async () => {
    serveScenes(network, [...everySource(), sentinel2On('2026-09-01')]);
    const { result } = await list({ end: '2026-10', start: '2026-10' });
    expect(result.scenes).toEqual([]);
    expect(result.latest_by_source).toEqual([
      { source: 'sentinel-2', date: '2026-12-20', scene_id: s2('2026-12-20') },
      { source: 'landsat', date: '2026-12-15', scene_id: landsat('2026-12-15') },
      { source: 'sentinel-1', date: '2026-12-18', scene_id: 'sentinel-1/S1A_20261218_R110' },
      { source: 'naip', date: '2023-10-07', scene_id: 'naip/2023' },
      { source: 'vantor', date: '2026-11-05', scene_id: 'vantor/B110001101732410' },
      { source: 'maxar', date: '2024-10-31', scene_id: 'maxar/10300101074E6F00' },
      { source: 'planet', date: '2026-12-18', scene_id: 'planet/9171091' },
      {
        source: 'openaerialmap',
        date: '2024-10-01',
        scene_id: 'openaerialmap/67556e969da8040001df9950',
      },
    ]);
  });

  it('shows every field in the text too', async () => {
    serveScenes(network, everySource());
    const { result, text } = await list({
      include_files: true,
      near_date: '2026-12-01',
      limit: 3,
    });
    const { complete, ...fields } = result;
    expect(complete).toBe(true);
    expect(result.next_cursor).toBeTypeOf('string');
    expect(missingFromText(fields, text)).toEqual([]);
    expect(text).toContain('Passes on this page: 3');
  });

  it('takes blank fields of a form as left out', async () => {
    serveScenes(network, [landsatOn('2026-12-15')]);
    const blanks = { place: '', start: '', end: ' ', sort: '', near_date: '', cursor: '' };
    const { result } = await list({ ...blanks, scene_ids: ['', ' '] });
    expect(idsOf(result)).toEqual([landsat('2026-12-15')]);
    for (const sources of [[], [''], ['', ' ']]) {
      expect(idsOf((await list({ sources })).result)).toEqual([landsat('2026-12-15')]);
    }
  });

  it('of a place too large for one call lists its center, and the notice says so', async () => {
    serveScenes(network, []);
    network.on(GEOCODER, recordedPlace('jamaica'));
    const { result } = await list({ bbox: undefined, place: 'Jamaica' });
    expect(result.notice).toMatch(/^The place is over 110 km on a side, so the result covers a 40/);
  });
});

describe('sources and dates', () => {
  it('limit the list, under any name people use for a source', async () => {
    serveScenes(network, everySource());
    const { result } = await list({ sources: ['S1', ' Landsat '] });
    expect(idsOf(result)).toEqual(['sentinel-1/S1A_20261218_R110', landsat('2026-12-15')]);
    expect(result.scenes[0]).not.toHaveProperty('area_cloud_percent');
  });

  it('take a month or a year as a whole', async () => {
    serveScenes(network, [
      landsatOn('2024-09-28'),
      landsatOn('2024-10-14'),
      landsatOn('2024-10-30'),
      landsatOn('2024-11-07'),
    ]);
    const { result } = await list({ start: '2024-10', end: '2024/10' });
    expect(result).toMatchObject({ start: '2024-10-01', end: '2024-10-31', total_passes: 2 });
    expect(idsOf(result)).toEqual([landsat('2024-10-30'), landsat('2024-10-14')]);
  });

  it('have no first day for the sources that hold few images', async () => {
    serveScenes(network, everySource());
    const { result, text } = await list({ sources: ['maxar', 'naip'] });
    expect(idsOf(result)).toEqual(['maxar/10300101074E6F00', 'naip/2023']);
    expect(result).not.toHaveProperty('start');
    expect(text).toContain('start: not available');
  });
});

describe('the order', () => {
  const autumn = () => [
    landsatOn('2024-10-14', { sceneCloud: 5, cloud: 50 }),
    landsatOn('2024-10-30', { sceneCloud: 10, cloud: 0 }),
    landsatOn('2024-11-07', { sceneCloud: 90, cloud: 0 }),
    landsatOn('2024-11-15', { sceneCloud: 20, cloud: 25, covers: 50 }),
  ];
  const PERIOD = { start: '2024-10', end: '2024-11', sources: ['landsat'] };

  it('clearest reads the least cloudy scenes, and puts the most clear ground first', async () => {
    serveScenes(network, autumn());
    const first = await list({ ...PERIOD, sort: 'clearest', limit: 3 });
    // The three with the lowest figures of the provider. Clear ground in the area: 100%, 50%, and
    // 75% of the half that the last one covers.
    expect(idsOf(first.result)).toEqual([
      landsat('2024-10-30'),
      landsat('2024-10-14'),
      landsat('2024-11-15'),
    ]);
    const cursor = first.result.next_cursor;
    const second = await list({ ...PERIOD, sort: 'clearest', limit: 3, cursor });
    expect(idsOf(second.result)).toEqual([landsat('2024-11-07')]);
  });

  it('near_date puts the nearest first and tells the distance of each', async () => {
    serveScenes(network, autumn());
    const { result, text } = await list({ near_date: '2024-10-29', sources: ['landsat'] });
    expect(
      result.scenes.map(({ days_from_request, scene_id }) => [scene_id, days_from_request]),
    ).toEqual([
      [landsat('2024-10-30'), 1],
      [landsat('2024-11-07'), 9],
      [landsat('2024-10-14'), -15],
      [landsat('2024-11-15'), 17],
    ]);
    expect(result).toMatchObject({ start: '2024-08-30', end: '2024-12-28' });
    expect(text).toContain('days_from_request: -15');
  });
});

describe('max_area_cloud', () => {
  it('leaves out what is cloudier over the area, and keeps passes without a figure', async () => {
    serveScenes(network, [
      landsatOn('2026-12-15', { cloud: 25, sceneCloud: 99 }),
      landsatOn('2026-12-07', { cloud: 50, sceneCloud: 0 }),
      sceneOf('sentinel1', '2026-12-18'),
    ]);
    const { result } = await list({ sources: ['landsat', 'sentinel-1'], max_area_cloud: 25 });
    expect(idsOf(result)).toEqual(['sentinel-1/S1A_20261218_R110', landsat('2026-12-15')]);
    expect(result).toMatchObject({ total_passes: 3, filtered_out: 1, complete: true });
  });

  it('reads three passes for every row asked for, and the next page goes on behind them', async () => {
    const cloudy = ['2026-12-20', '2026-12-18', '2026-12-16', '2026-12-14'].map((day) =>
      landsatOn(day, { cloud: 100 }),
    );
    serveScenes(network, [...cloudy, landsatOn('2026-12-01')]);
    const args = { sources: ['landsat'], max_area_cloud: 20, limit: 1 };
    const first = await list(args);
    expect(first.result).toMatchObject({ scenes: [], filtered_out: 3, total_passes: 5 });
    expect(first.result.notice).toBe(
      'All 3 passes read had more than 20% cloud over the area. Raise max_area_cloud, or add sentinel-1 to sources. More passes follow on the page of next_cursor.',
    );
    expect(first.text).toContain('Raise max_area_cloud');
    const second = await list({ ...args, cursor: first.result.next_cursor });
    expect(idsOf(second.result)).toEqual([landsat('2026-12-01')]);
    expect(second.result.filtered_out).toBe(1);
    // What the notice advises brings the passes back.
    const raised = await list({ ...args, max_area_cloud: 100 });
    expect(idsOf(raised.result)).toEqual([landsat('2026-12-20')]);
  });
});

describe('scene_ids', () => {
  it('list these passes in their order, whatever the other inputs say', async () => {
    serveScenes(network, everySource());
    const ids = ['naip/2023', s2('2026-12-20'), ' naip/2023 ', 'planet/9171091'];
    const { result } = await list({
      scene_ids: ids,
      start: '1990',
      end: '1991',
      sources: ['landsat'],
      max_area_cloud: 0,
      limit: 1,
    });
    expect(idsOf(result)).toEqual(['naip/2023', s2('2026-12-20'), 'planet/9171091']);
    expect(result).toMatchObject({ total_passes: 3, filtered_out: 0, complete: true });
    for (const field of ['start', 'end', 'next_cursor']) expect(result).not.toHaveProperty(field);
  });

  it('take the name of a product, and give one pass once', async () => {
    serveScenes(network, everySource());
    const { result } = await list({
      scene_ids: ['LC08_L2SP_198033_20261215_20261220_02_T1', landsat('2026-12-15')],
    });
    expect(idsOf(result)).toEqual([landsat('2026-12-15')]);
  });

  it('that name no pass here are listed beside those that do', async () => {
    serveScenes(network, everySource());
    const { result, text } = await list({
      scene_ids: ['naip/2023', 'naip/1999', 'the clear one'],
    });
    expect(idsOf(result)).toEqual(['naip/2023']);
    expect(result).toMatchObject({
      unknown_scene_ids: ['naip/1999', 'the clear one'],
      complete: false,
      notice:
        '2 scene_ids match no pass over this area; list the area without scene_ids to get valid ones.',
    });
    expect(text).toContain('unknown_scene_ids: naip/1999, the clear one');
  });

  it('that name no pass at all fail the call', async () => {
    serveScenes(network, everySource());
    const failure = await fails({ scene_ids: ['naip/1999', 'nonsense'] });
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      data: { reason: 'unknown_scene' },
      message: 'None of the scene_ids given (2) names a pass over this area.',
    });
    expect(failure.text).toContain('Call again without scene_ids');
  });

  it('whose source does not answer are named, and the others listed', async () => {
    serveScenes(network, everySource());
    network.on(HOT, status(503));
    const { result } = await list({ scene_ids: ['naip/2023', 'maxar/10300101074E6F00'] });
    expect(idsOf(result)).toEqual(['naip/2023']);
    expect(result).toMatchObject({
      complete: false,
      unknown_scene_ids: [],
      notice:
        'The source of maxar/10300101074E6F00 did not answer; call again with that value in scene_ids. The newest pass of each source is not listed in latest_by_source, because the lookup did not finish.',
    });
    expect((await fails({ scene_ids: ['maxar/10300101074E6F00'] })).data.reason).toBe(
      'source_unavailable',
    );
  });

  it('are 50 at most', async () => {
    const { code, text } = await fails({ scene_ids: Array(51).fill('naip/2023') });
    expect(code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(text).toContain('scene_ids');
  });
});

describe('include_files', () => {
  it('lists the files of each source, with a signing address for Planetary Computer alone', async () => {
    serveScenes(network, everySource());
    const { result, text } = await list({
      include_files: true,
      sources: ['s2', 'landsat', 's1', 'naip', 'vantor', 'maxar', 'planet', 'openaerialmap'],
    });
    const filesOf = (source: string) =>
      result.scenes.find((scene) => scene.source === source)?.files ?? [];
    const names = (source: string) => filesOf(source).map(({ asset }) => asset);
    // The picture, twelve bands, and the scene classes.
    expect(names('sentinel-2')).toHaveLength(14);
    expect(names('sentinel-2')).toEqual(expect.arrayContaining(['visual', 'B04', 'B8A', 'SCL']));
    expect(names('landsat')).toEqual(expect.arrayContaining(['red', 'nir08', 'qa_pixel']));
    expect(names('sentinel-1')).toEqual(['vv', 'vh']);
    expect(names('naip')).toEqual(['image']);
    expect(names('vantor')).toEqual(['visual']);
    expect(names('maxar')).toEqual(['visual']);
    expect(names('planet').sort()).toEqual(['udm2', 'visual']);
    expect(names('openaerialmap')).toEqual(['visual']);

    for (const source of ['sentinel-2', 'landsat', 'sentinel-1', 'naip']) {
      for (const { open_with, url } of filesOf(source)) {
        expect(open_with).toBe(
          `https://planetarycomputer.microsoft.com/api/sas/v1/sign?href=${encodeURIComponent(url)}`,
        );
      }
    }
    for (const source of ['vantor', 'maxar', 'planet', 'openaerialmap']) {
      for (const file of filesOf(source)) expect(file).not.toHaveProperty('open_with');
    }
    expect(filesOf('openaerialmap')[0]).toMatchObject({
      size_bytes: 649_223_085,
      width_px: 64_088,
      height_px: 51_306,
      tile: '67556e969da8040001df9950',
      taken_at: '2024-10-01T13:00:00Z',
    });
    expect(missingFromText(result.scenes, text)).toEqual([]);
  });

  it('works with scene_ids and lets include_files change across cursor pages', async () => {
    const scenes = [landsatOn('2026-12-20'), landsatOn('2026-12-18')];
    serveScenes(network, scenes);
    const named = await list({ scene_ids: [landsat('2026-12-20')], include_files: true });
    expect(named.result.scenes[0]?.files?.map(({ asset }) => asset)).toEqual(
      expect.arrayContaining(['red', 'nir08', 'qa_pixel']),
    );
    const page1 = await list({ sources: ['landsat'], limit: 1, include_files: true });
    expect(page1.result.scenes[0]?.files).toBeDefined();
    const page2 = await list({
      sources: ['landsat'],
      limit: 1,
      include_files: false,
      cursor: page1.result.next_cursor,
    });
    expect(idsOf(page2.result)).toEqual([landsat('2026-12-18')]);
    expect(page2.result.scenes[0]).not.toHaveProperty('files');
  });
});

describe('assets', () => {
  it('turns files on without include_files, matches without regard to case, and drops unwanted assets', async () => {
    serveScenes(network, [sentinel2On('2026-12-20')]);
    for (const includeFiles of [undefined, false]) {
      const { result, text } = await list({
        sources: ['sentinel-2'],
        assets: [' B04 ', 'b08', 'B04', 'SCL'],
        ...(includeFiles !== undefined && { include_files: includeFiles }),
      });
      expect(result.complete).toBe(true);
      expect(result).not.toHaveProperty('notice');
      expect(result.scenes[0]?.files?.map(({ asset }) => asset)).toEqual(['B04', 'B08', 'SCL']);
      expect(missingFromText(result.scenes, text)).toEqual([]);
    }
  });

  it('keeps passes without matches with empty files rendered as none, and reports unmatched names and empty sources', async () => {
    const l7 = sceneOf('landsat', '2026-12-10', {
      id: 'LE07_L2SP_198033_20261210_20261215_02_T1',
      properties: { platform: 'landsat-7' },
    });
    delete l7.item.assets?.coastal;
    const maxar = sceneOf('maxar', '2024-10-31');
    maxar.item.assets = {
      ...maxar.item.assets,
      ms_analytic: {
        href: 'https://example.com/maxar-ms.tif',
        type: 'image/tiff; application=geotiff',
      },
      'healthy-vegetation-mask-raster': {
        href: 'https://example.com/maxar-veg.tif',
        type: 'image/tiff; application=geotiff',
      },
    };
    const oam = sceneOf('drone', '2024-10-01');
    oam.item.assets = {
      ...oam.item.assets,
      original: {
        href: 'https://example.com/oam-orig.tif',
        type: 'image/tiff; application=geotiff',
      },
    };
    serveScenes(network, [sentinel2On('2026-12-20'), landsatOn('2026-12-15'), l7, maxar, oam]);
    const { result, text } = await list({
      sources: ['sentinel-2', 'landsat', 'maxar', 'openaerialmap'],
      assets: ['coastal', 'ms_analytic', 'B99'],
    });
    expect(result.complete).toBe(true);
    const byId = new Map(result.scenes.map((scene) => [scene.scene_id, scene]));
    // Landsat 8 has coastal; Landsat 7 does not, so L7 stays listed with files: [].
    expect(byId.get(landsat('2026-12-15'))?.files?.map(({ asset }) => asset)).toEqual(['coastal']);
    expect(byId.get('landsat/LE07_198_20261210')?.files).toEqual([]);
    expect(byId.get('maxar/10300101074E6F00')?.files?.map(({ asset }) => asset)).toEqual([
      'ms_analytic',
    ]);
    expect(byId.get(s2('2026-12-20'))?.files).toEqual([]);
    expect(byId.get('openaerialmap/67556e969da8040001df9950')?.files).toEqual([]);
    expect(result.notice).toContain('B99');
    expect(result.notice).toContain('sentinel-2');
    expect(result.notice).toContain('openaerialmap');
    expect(result.notice).toContain('B04');
    expect(result.notice).toContain('original');
    // landsat matched on L8 and maxar matched ms_analytic, so neither is listed as empty.
    expect(result.notice).not.toContain('landsat');
    expect(result.notice).not.toContain('maxar');
    expect(text).toContain('- files: none');
    expect(text).not.toMatch(/- files:\n(?:###|$)/);
  });

  it('treats blank and invisible-only assets as omitted', async () => {
    serveScenes(network, [sentinel2On('2026-12-20')]);
    for (const assets of ['', [], ['', ' '], ['\u200B', '\x00']]) {
      const off = await list({ sources: ['sentinel-2'], assets });
      expect(off.result.scenes[0]).not.toHaveProperty('files');
      expect(off.result).not.toHaveProperty('notice');
      const on = await list({ sources: ['sentinel-2'], assets, include_files: true });
      expect(on.result.scenes[0]?.files).toHaveLength(14);
    }
  });

  it('works with scene_ids and lets assets change across cursor pages', async () => {
    const scenes = [landsatOn('2026-12-20'), landsatOn('2026-12-18'), landsatOn('2026-12-16')];
    serveScenes(network, scenes);
    const named = await list({ scene_ids: [landsat('2026-12-20')], assets: ['RED', 'qa_pixel'] });
    expect(named.result.scenes[0]?.files?.map(({ asset }) => asset)).toEqual(['red', 'qa_pixel']);

    const page1 = await list({ sources: ['landsat'], limit: 1, assets: ['red'] });
    expect(page1.result.scenes[0]?.files?.map(({ asset }) => asset)).toEqual(['red']);
    const page2 = await list({
      sources: ['landsat'],
      limit: 1,
      assets: ['qa_pixel'],
      cursor: page1.result.next_cursor,
    });
    expect(page2.result.scenes[0]?.files?.map(({ asset }) => asset)).toEqual(['qa_pixel']);
    const page3 = await list({
      sources: ['landsat'],
      limit: 1,
      cursor: page2.result.next_cursor,
    });
    expect(page3.result.scenes[0]).not.toHaveProperty('files');
  });

  it('emits no assets notice on an empty page', async () => {
    serveScenes(network, [landsatOn('2024-10-30')]);
    const { result } = await list({ sources: ['landsat'], assets: ['bogus'] });
    expect(result.scenes).toEqual([]);
    expect(result.notice).not.toContain('bogus');
  });

  it('rejects more than 50 assets or an asset name over 100 characters', async () => {
    const tooMany = await fails({ assets: Array(51).fill('B04') });
    expect(tooMany.code).toBe(JsonRpcErrorCode.InvalidParams);
    const tooLong = await fails({ assets: ['a'.repeat(101)] });
    expect(tooLong.code).toBe(JsonRpcErrorCode.InvalidParams);
  });
});

describe('a walk through the pages', () => {
  const DAYS = ['2026-12-20', '2026-12-18', '2026-12-16', '2026-12-14', '2026-12-12'];
  const five = () => DAYS.map((day) => landsatOn(day));
  const LANDSAT = { sources: ['landsat'] };

  it('finishes a default list started before NOAA without changing its source set', async () => {
    serveScenes(network, everySource());
    // Last row of the first three passes returned by 0.2.1 for this area and date.
    const cursor =
      'eyJhZnRlciI6WzE5LC0xNzk3NzYzODY5MDAwLCJzZW50aW5lbC0yL1MyQl8yMDI2MTIyMFQxMDUxMDlfUjA1MSJdLCJsYXN0RGF5IjoiMjAyNi0xMi0yMyIsIm9mZnNldCI6MywibGltaXQiOjMsImxpc3QiOiJtYVVlcTF1N3BLc25SVlkxIn0';
    const args = { near_date: '2026-12-01', cursor, limit: 2 };
    const { result } = await list(args);
    expect(idsOf(result)).toEqual(['vantor/B110001101732410', 'maxar/10300101074E6F00']);
    expect(result.next_cursor).toBeDefined();
    const last = await list({ ...args, cursor: result.next_cursor });
    expect(idsOf(last.result)).toEqual(['openaerialmap/67556e969da8040001df9950', 'naip/2023']);
    expect(last.result.next_cursor).toBeUndefined();
    for (const changed of [
      { sources: ['landsat'] },
      { near_date: '2026-12-02' },
      { max_area_cloud: 5 },
    ]) {
      expect((await fails({ ...args, ...changed })).data.reason).toBe('cursor_mismatch');
    }
  });

  it('gives each pass once, also when limit changes, and ends without a cursor', async () => {
    serveScenes(network, five());
    const seen: string[] = [];
    let cursor: string | undefined;
    for (const limit of [2, 1, 2]) {
      const { result } = await list({ ...LANDSAT, limit, ...(cursor && { cursor }) });
      expect(result).toMatchObject({ total_passes: 5, complete: true });
      seen.push(...idsOf(result));
      cursor = result.next_cursor;
    }
    expect(seen).toEqual(DAYS.map(landsat));
    expect(cursor).toBeUndefined();
  });

  it('gives each pass once when a newer one is published between two pages', async () => {
    serveScenes(network, five());
    const first = await list({ ...LANDSAT, limit: 2 });
    serveScenes(network, [landsatOn('2026-12-22'), ...five()]);
    // The search is kept for ten minutes.
    vi.advanceTimersByTime(11 * 60_000);
    const { result } = await list({ ...LANDSAT, limit: 5, cursor: first.result.next_cursor });
    expect(result.total_passes).toBe(6);
    expect(idsOf(result)).toEqual(DAYS.slice(2).map(landsat));
  });

  it('keeps its period over midnight', async () => {
    vi.setSystemTime(new Date('2026-12-23T23:55:00Z'));
    serveScenes(network, [...five(), landsatOn('2026-10-24')]);
    const first = await list({ ...LANDSAT, limit: 5 });
    vi.advanceTimersByTime(10 * 60_000);
    const { result } = await list({ ...LANDSAT, limit: 5, cursor: first.result.next_cursor });
    expect(result).toMatchObject({ start: '2026-10-24', end: '2026-12-23' });
    expect(idsOf(result)).toEqual([landsat('2026-10-24')]);
  });

  // 24 October is the first of the 60 days before 23 December, and of those before 24 December no longer.
  it.each([
    ['latest', [...DAYS, '2026-10-24']],
    ['today', [...DAYS, '2026-10-24']],
    // 2, 0, 2, 4, and 6 days away, the later of two as near first.
    ['2026-12-18', [DAYS[1], DAYS[0], ...DAYS.slice(2), '2026-10-24']],
  ])('goes on over midnight with near_date %s, without a repeat or a gap', async (day, days) => {
    vi.setSystemTime(new Date('2026-12-23T23:55:00Z'));
    serveScenes(network, [...five(), landsatOn('2026-10-24')]);
    const args = { ...LANDSAT, near_date: day };
    const first = await list({ ...args, limit: 2 });
    vi.advanceTimersByTime(10 * 60_000);
    const second = await list({ ...args, limit: 10, cursor: first.result.next_cursor });
    expect([...idsOf(first.result), ...idsOf(second.result)]).toEqual(
      days.map((one = '') => landsat(one)),
    );
    expect(second.result).toMatchObject({
      start: first.result.start,
      end: '2026-12-23',
      total_passes: 6,
    });
    expect(second.result).not.toHaveProperty('next_cursor');
  });

  it('goes on with the box that a place gave', async () => {
    serveScenes(network, five());
    network.on(GEOCODER, json([match('Paiporta, Valencia, Spain', PAIPORTA)]));
    const first = await list({ ...LANDSAT, limit: 3, bbox: undefined, place: 'Paiporta' });
    const { result } = await list({
      ...LANDSAT,
      bbox: first.result.area.bbox,
      cursor: first.result.next_cursor,
    });
    expect(idsOf(result)).toEqual(DAYS.slice(3).map(landsat));
  });

  it.each([
    ['other sources', { sources: ['naip'] }],
    ['another period', { ...LANDSAT, start: '2026-12' }],
    ['another order', { ...LANDSAT, sort: 'clearest' }],
    ['another cloud limit', { ...LANDSAT, max_area_cloud: 50 }],
    ['another area', { ...LANDSAT, bbox: [-0.43, 39.41, -0.41, 39.433] }],
  ])('refuses the cursor with %s', async (_, args) => {
    serveScenes(network, five());
    const { result } = await list({ ...LANDSAT, limit: 1 });
    const failure = await fails({ ...args, limit: 1, cursor: result.next_cursor });
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'cursor_mismatch' },
    });
    expect(failure.text).toContain('leave cursor out to start again');
  });

  it('refuses a cursor that cannot be read', async () => {
    serveScenes(network, five());
    expect((await fails({ cursor: 'page-2' })).data.reason).toBe('invalid_cursor');
  });

  // A pass is placed by its time, or by its cloud or its distance and then by its time.
  it.each([
    ['newest', {}, 1],
    ['clearest', { sort: 'clearest' }, 2],
    ['near a date', { near_date: '2026-12-18' }, 2],
  ])('refuses a cursor with changed parts in the order %s', async (_, order, numbers) => {
    serveScenes(network, five());
    const args = { ...LANDSAT, ...order, limit: 1 };
    const { result } = await list(args);
    const place = decodeCursor(result.next_cursor ?? '', createMockContext()) as PaginationState & {
      after: unknown[];
    };
    expect(place.after).toHaveLength(numbers + 1);
    for (const change of [
      { offset: Number.MAX_SAFE_INTEGER },
      { after: place.after.slice(1) },
      { lastDay: '9999-12-31' },
    ]) {
      const failure = await fails({ ...args, cursor: encodeCursor({ ...place, ...change }) });
      expect(failure).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: { reason: 'cursor_mismatch' },
      });
      expect(failure.text).toContain('leave cursor out to start again');
    }
  });
});

describe('limit', () => {
  it('above 50 is lowered with a notice', async () => {
    serveScenes(network, [landsatOn('2026-12-15')]);
    const { result } = await list({ sources: ['landsat'], limit: 200 });
    expect(result).toMatchObject({
      complete: true,
      notice: 'limit was lowered from 200 to 50, the largest value accepted.',
    });
  });

  it('above 50 fails on a server that rejects values above a cap', async () => {
    vi.stubEnv('IMAGERY_CLAMP_LIMITS', 'false');
    vi.resetModules();
    const { findScenesTool: strict } = await import(
      '@/mcp-server/tools/definitions/find-scenes.tool.js'
    );
    const services = await import('@/services/init-services.js');
    services.initServices();
    const failure = await failingCall(strict, { bbox: PAIPORTA, limit: 51 });
    services.disposeServices();
    vi.unstubAllEnvs();
    expect(failure.data).toMatchObject({ reason: 'over_limit', field: 'limit', cap: 50 });
    expect(failure.text).toContain('Lower the field named');
  });
});

describe('an empty list', () => {
  it('points to the newest passes, and a wider period reaches them', async () => {
    serveScenes(network, [landsatOn('2024-10-30')]);
    const { result, text } = await list({ sources: ['landsat'] });
    expect(result).toMatchObject({
      total_passes: 0,
      complete: true,
      latest_by_source: [{ source: 'landsat', scene_id: landsat('2024-10-30') }],
      notice:
        'No pass in this period. The newest pass of each source here is in latest_by_source; set start to 2024-10-30 or earlier to reach it.',
    });
    expect(text).toContain('The newest pass of each source here is in latest_by_source');
    const wider = await list({ sources: ['landsat'], start: '2024-10-30' });
    expect(idsOf(wider.result)).toEqual([landsat('2024-10-30')]);
  });

  it('reports an unverified NOAA search on both surfaces without claiming no imagery', async () => {
    serveScenes(network, []);
    network.on('noaa-eri-pds.s3.amazonaws.com/', status(403));
    const { result, text } = await list({ sources: ['noaa'] });
    expect(result).toMatchObject({ complete: false, total_passes: 0 });
    expect(result.notice).toContain('search of noaa was incomplete');
    expect(result.notice).not.toContain('no image');
    expect(text).toContain(result.notice);
  });

  it('before the newest pass points to the passes nearest to its period', async () => {
    serveScenes(network, [landsatOn('2024-07-10'), landsatOn('2024-10-30')]);
    const { result } = await list({ sources: ['landsat'], start: '2024-06-10', end: '2024-06-14' });
    expect(result.notice).toBe(
      'No pass in this period. Pass near_date as 2024-06-14, without start and end, to list the passes nearest to it. The newest pass of each source here is in latest_by_source.',
    );
    const near = await list({ sources: ['landsat'], near_date: '2024-06-14' });
    expect(idsOf(near.result)).toEqual([landsat('2024-07-10')]);
  });

  it.each([
    ['2024-01-02', '2024-04-10', 'last landsat pass here before', '2024-01-01'],
    ['2024-04-01', '2024-08-23', 'first sentinel-2 pass here after', '2024-11-01'],
    ['2024-03-11', '2024-08-23', 'first sentinel-2 pass here after', '2024-11-01'],
  ])('compares both ends of a gap from %s to %s', async (start, end, description, day) => {
    serveScenes(network, [
      landsatOn('2024-01-01'),
      landsatOn('2024-12-01'),
      sentinel2On('2024-11-01'),
    ]);
    const sources = ['landsat', 'sentinel-2'];
    const { result, text } = await list({ sources, start, end });
    expect(result.notice).toContain(
      `The ${description} the period is from ${day}. Pass near_date as ${day}, without start and end`,
    );
    expect(text).toContain(result.notice);
    expect((await list({ sources, near_date: day })).result.total_passes).toBeGreaterThan(0);
  });

  it('drops the cloud filter from gap advice when it would hide the nearest pass', async () => {
    serveScenes(network, [landsatOn('2024-01-01', { cloud: 100 }), landsatOn('2024-12-01')]);
    const sources = ['landsat'];
    const { result, text } = await list({
      sources,
      start: '2024-02-01',
      end: '2024-04-01',
      max_area_cloud: 0,
    });
    expect(result.total_passes).toBe(0);
    const near = { sources, near_date: '2024-01-01' };
    expect((await list({ ...near, max_area_cloud: 0 })).result.filtered_out).toBe(1);
    expect(idsOf((await list(near)).result)).toEqual([landsat('2024-01-01')]);
    expect(result.notice).toContain(
      'near_date as 2024-01-01, without start, end or max_area_cloud',
    );
    expect(text).toContain(result.notice);
  });

  it.each([
    ['start', '2026-01-01'],
    ['end', '2013-01-01'],
  ])('removes a cloud filter when widening %s to the newest pass', async (field, start) => {
    const scenes = [landsatOn('2024-07-01', { cloud: 100 })];
    serveScenes(network, scenes);
    const normal = searchOf(scenes);
    network.on(PLANETARY, (request) => (isOldestFirst(request) ? status(403) : normal)(request));
    const sources = ['landsat'];
    const args = { sources, sort: 'clearest', start, end: start };
    const { result, text } = await list({ ...args, max_area_cloud: 5 });
    expect(result.total_passes).toBe(0);
    const wider = { ...args, [field]: '2024-07-01' };
    expect((await list({ ...wider, max_area_cloud: 5 })).result.filtered_out).toBe(1);
    expect(idsOf((await list(wider)).result)).toEqual([landsat('2024-07-01')]);
    expect(result.notice).toContain(`set ${field} to 2024-07-01`);
    expect(result.notice).toContain('Leave out max_area_cloud');
    expect(text).toContain(result.notice);
  });

  it('skips earlier searches up to and including the first day of each archive', async () => {
    const scenes = [sentinel2On('2024-11-01'), landsatOn('2024-12-01')];
    serveScenes(network, scenes);
    await list({ sources: ['landsat', 'sentinel-2'], start: '2015-06-01', end: '2015-07-01' });
    const earlier = network
      .sentTo(PLANETARY)
      .map(searchIn)
      .filter((request) => request.datetime.startsWith('../2015-06-01'));
    expect(earlier.map((request) => request.collections)).toEqual([['landsat-c2-l2']]);
  });

  it.each(['failure', 'timeout', 'cancellation'])(
    'keeps the shared clock during the earlier lookup on %s',
    async (mode) => {
      const scenes = [landsatOn('2024-01-01'), landsatOn('2024-11-01')];
      serveScenes(network, scenes);
      const normal = searchOf(scenes);
      const earlier = (request: SentRequest) =>
        searchIn(request).datetime.startsWith('../2024-02-01');
      const blocked = mode === 'failure' ? status(403) : silent();
      network.on(PLANETARY, (request) =>
        (earlier(request) ? blocked : isOldestFirst(request) ? delayed(5000, normal) : normal)(
          request,
        ),
      );
      const args = { bbox: PAIPORTA, sources: ['landsat'], start: '2024-02-01', end: '2024-04-01' };
      if (mode === 'cancellation') {
        const client = new AbortController();
        setTimeout(() => client.abort(), 6000);
        expect((await failingCall(findScenesTool, args, client.signal)).code).toBe(
          JsonRpcErrorCode.RequestCancelled,
        );
      } else {
        const { result, text, elapsedMs } = await list(args);
        expect(elapsedMs).toBeLessThanOrEqual(10000);
        expect(result.complete).toBe(true);
        expect(result.notice).toContain('set end to 2024-11-01');
        expect(text).toContain(result.notice);
      }
      expect(network.sentTo(PLANETARY).some(earlier)).toBe(true);
    },
  );

  it('far from any pass names the first one after its period, and that day lists it', async () => {
    serveScenes(network, [
      sentinel2On('2015-07-06'),
      sentinel2On('2015-07-16'),
      sentinel2On('2026-12-20'),
    ]);
    const before = { sources: ['sentinel-2'], start: '2013-01-01', end: '2013-12-31' };
    const { result, text } = await list(before);
    expect(result).toMatchObject({
      total_passes: 0,
      complete: true,
      notice:
        'No pass in this period. The days searched lie outside the archive: sentinel-2 images run from 2015-06 on. The first sentinel-2 pass here after the period is from 2015-07-06. Pass near_date as 2015-07-06, without start and end, to list the passes nearest to it. The newest pass of each source here is in latest_by_source.',
    });
    expect(text).toContain(result.notice);
    const near = await list({ sources: ['sentinel-2'], near_date: '2015-07-06' });
    expect(idsOf(near.result)).toEqual([s2('2015-07-06'), s2('2015-07-16')]);

    // A search around a day gets the same help, also inside the range of the archive.
    const around = await list({ sources: ['sentinel-2'], near_date: '2016-06-14' });
    expect(around.result.total_passes).toBe(0);
    expect(around.result.notice).toBe(
      'No pass in this period. The last sentinel-2 pass here before the period is from 2015-07-16. Pass near_date as 2015-07-16, without start and end, to list the passes nearest to it. The newest pass of each source here is in latest_by_source.',
    );
  });

  it('names the earliest of the first passes of several sources', async () => {
    serveScenes(network, [
      landsatOn('2014-06-14'),
      sentinel2On('2015-07-06'),
      sentinel2On('2026-12-20'),
      landsatOn('2026-12-15'),
    ]);
    const { result } = await list({
      sources: ['sentinel-2', 'landsat'],
      start: '2013-01-01',
      end: '2013-12-31',
    });
    expect(result.notice).toContain(
      'The first landsat pass here after the period is from 2014-06-14. Pass near_date as 2014-06-14,',
    );
  });

  it('keeps near its period when the nearest pass came before it and the next one is far', async () => {
    serveScenes(network, [
      landsatOn('2020-01-10'),
      landsatOn('2021-01-10'),
      landsatOn('2026-12-15'),
    ]);
    const { result } = await list({ sources: ['landsat'], start: '2020-01-20', end: '2020-01-25' });
    expect(result.notice).toBe(
      'No pass in this period. Pass near_date as 2020-01-25, without start and end, to list the passes nearest to it. The newest pass of each source here is in latest_by_source.',
    );
    const near = await list({ sources: ['landsat'], near_date: '2020-01-25' });
    expect(idsOf(near.result)).toEqual([landsat('2020-01-10')]);
  });

  it('of a source that holds few images points to the day itself, without another search', async () => {
    serveScenes(network, [sceneOf('maxar', '2024-10-31')]);
    const { result } = await list({ sources: ['maxar'], start: '2015-01-01', end: '2015-12-31' });
    expect(result.notice).toBe(
      'No pass in this period. Pass near_date as 2015-12-31, without start and end, to list the passes nearest to it. The newest pass of each source here is in latest_by_source.',
    );
    expect(network.sentTo(PLANETARY).filter(isOldestFirst)).toEqual([]);
    const near = await list({ sources: ['maxar'], near_date: '2015-12-31' });
    expect(near.result.total_passes).toBe(1);
  });

  it('keeps near its period when a source that holds few images has one nearer than the first pass', async () => {
    serveScenes(network, [
      sceneOf('maxar', '2014-03-30'),
      sentinel2On('2015-07-06'),
      sentinel2On('2026-12-20'),
    ]);
    const sources = ['sentinel-2', 'maxar'];
    const { result } = await list({ sources, start: '2013-01-01', end: '2013-12-31' });
    expect(result.notice).toBe(
      'No pass in this period. Pass near_date as 2013-12-31, without start and end, to list the passes nearest to it. The newest pass of each source here is in latest_by_source.',
    );
    const near = await list({ sources, near_date: '2013-12-31' });
    expect(idsOf(near.result)).toEqual(['maxar/10300101074E6F00']);
  });

  it('names the first pass when it is nearer than every image of a source that holds few', async () => {
    serveScenes(network, [
      sentinel2On('2015-07-06'),
      sentinel2On('2026-12-20'),
      sceneOf('maxar', '2024-10-31'),
    ]);
    const sources = ['sentinel-2', 'maxar'];
    const { result } = await list({ sources, start: '2013-01-01', end: '2013-12-31' });
    expect(result.notice).toContain(
      'The first sentinel-2 pass here after the period is from 2015-07-06. Pass near_date as 2015-07-06,',
    );
    const near = await list({ sources, near_date: '2015-07-06' });
    expect(idsOf(near.result)).toEqual([s2('2015-07-06'), 'maxar/10300101074E6F00']);
  });

  it.each([
    ['fails', () => status(503)],
    ['hangs', () => silent()],
    ['is slow', () => delayed(11_000, searchOf([sentinel2On('2015-07-06')]))],
  ])('still answers when the search for the next pass %s', async (_, reply) => {
    const scenes = [sentinel2On('2015-07-06'), sentinel2On('2026-12-20')];
    serveScenes(network, scenes);
    const next = reply();
    const others = searchOf(scenes);
    network.on(PLANETARY, (request) => (isOldestFirst(request) ? next : others)(request));
    const { elapsedMs, result } = await list({
      sources: ['sentinel-2'],
      start: '2013-01-01',
      end: '2013-12-31',
    });
    expect(result.complete).toBe(true);
    expect(result.notice).toBe(
      'No pass in this period. The days searched lie outside the archive: sentinel-2 images run from 2015-06 on. The newest pass of each source here is in latest_by_source; set end to 2026-12-20 or later to reach it.',
    );
    expect(elapsedMs).toBeLessThanOrEqual(10_000);
  });

  it.each([
    ['fails', () => status(503)],
    ['hangs', () => silent()],
  ])('still answers when the search around the end of its period %s', async (_, reply) => {
    const scenes = [landsatOn('2015-07-06'), landsatOn('2026-12-20')];
    serveScenes(network, scenes);
    const around = reply();
    const others = searchOf(scenes);
    network.on(PLANETARY, (request) => (isAroundEndOf2013(request) ? around : others)(request));
    const { elapsedMs, result } = await list({
      sources: ['landsat'],
      start: '2013-01-01',
      end: '2013-12-31',
    });
    expect(network.sentTo(PLANETARY).filter(isAroundEndOf2013)).not.toEqual([]);
    expect(result.complete).toBe(true);
    expect(result.notice).toBe(
      'No pass in this period. The newest pass of each source here is in latest_by_source; set end to 2026-12-20 or later to reach it.',
    );
    expect(elapsedMs).toBeLessThanOrEqual(10_000);
  });

  it.each([
    ['around the end of its period', isAroundEndOf2013],
    ['for the next pass', isOldestFirst],
  ])('is a cancelled call when the client leaves during the search %s', async (_, isHanging) => {
    const scenes = [sentinel2On('2026-12-20')];
    serveScenes(network, scenes);
    const others = searchOf(scenes);
    network.on(PLANETARY, (request) => (isHanging(request) ? silent() : others)(request));
    const client = new AbortController();
    setTimeout(() => client.abort(), 3000);
    const { code, elapsedMs } = await failingCall(
      findScenesTool,
      { bbox: PAIPORTA, sources: ['sentinel-2'], start: '2013-01-01', end: '2013-12-31' },
      client.signal,
    );
    expect(code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(elapsedMs).toBe(3000);
  });

  it('of a source without any image here names its coverage and no other dates', async () => {
    serveScenes(network, [landsatOn('2026-12-15')]);
    const { result, text } = await list({ sources: ['naip'] });
    expect(result.notice).toBe(
      'naip has no image of this area at any date. Its coverage: United States, every 2 to 3 years. The newest pass of the other sources is in latest_by_source.',
    );
    expect(text).toContain(result.notice);
  });

  it('says when no source has any image here', async () => {
    serveScenes(network, []);
    const { result, text } = await list();
    expect(result.notice).toBe(
      'No source in the searched catalogs has an image of this area. Regular sources cover land and coast, not the poles.',
    );
    expect(result.latest_by_source).toEqual([]);
    expect(text).toContain('latest_by_source: none');

    // Non-publisher sources alone keep the verbatim "at any date" wording.
    const regularOnly = await list({ sources: ['sentinel-2', 'landsat'] });
    expect(regularOnly.result.notice).toBe(
      'No source has an image of this area at any date. They cover land and coast, not the poles.',
    );
  });

  it('uses searched-catalog wording and names a verified missing event without denying disaster releases "at any date"', async () => {
    const catalogs = recordedCatalogs();
    // Floods-Spain-Oct24 covers PAIPORTA; serve 0 Maxar scenes in HOT so its area is verified missing.
    serveScenes(network, [landsatOn('2026-12-15')]);
    network.on(MAXAR_FILES, documentsOf(catalogs));

    const { result } = await list({ sources: ['maxar'], start: '2024-03-01', end: '2024-11-30' });
    expect(result.notice).not.toContain('at any date');
    expect(result.notice).toContain(
      'The searched OpenAerialMap catalog holds no maxar image of this area.',
    );
    expect(result.notice).toContain(
      `Listed event missing from the searched copy here: maxar/Floods-Spain-Oct24 (${MAXAR_URL}/Floods-Spain-Oct24/collection.json).`,
    );
    expect(result.notice).toContain('The newest pass of the other sources is in latest_by_source.');
    // Publisher-scoped lookup: only Maxar S3 was read, not Vantor or Planet.
    expect(network.sentTo(VANTOR_FILES)).toHaveLength(0);
    expect(network.sentTo(PLANET_FILES)).toHaveLength(0);

    // Mixed sources: naip keeps "at any date", maxar uses searched-catalog wording + missing event.
    const mixed = await list({
      sources: ['naip', 'maxar'],
      start: '2024-03-01',
      end: '2024-11-30',
    });
    expect(mixed.result.notice).toContain(
      'naip has no image of this area at any date. Its coverage: United States, every 2 to 3 years.',
    );
    expect(mixed.result.notice).toContain(
      'The searched OpenAerialMap catalog holds no maxar image of this area.',
    );
    expect(mixed.result.notice).toContain('maxar/Floods-Spain-Oct24');
  });

  it('makes zero HOT availability probes when no listed event covers the area and does not mark a copied event area missing', async () => {
    const catalogs = recordedCatalogs();
    // Area in Germany covered by no listed event.
    serveScenes(network, [landsatOn('2026-12-15')]);
    network.on(MAXAR_FILES, documentsOf(catalogs));
    const hotPostsBefore = network.sentTo(HOT).filter(({ method }) => method === 'POST').length;
    const quiet = await list({ bbox: [10, 50, 10.05, 50.05], sources: ['maxar'] });
    expect(quiet.result.notice).not.toContain('at any date');
    expect(quiet.result.notice).not.toContain('Listed event missing');
    expect(network.sentTo(HOT).filter(({ method }) => method === 'POST').length).toBe(
      hotPostsBefore,
    );

    // Sub-box inside Spain's copied event area (ground between images): HOT holds a tile in another corner of the listed event box.
    const tileInOtherCorner = sceneOf('maxar', '2024-10-31');
    tileInOtherCorner.item.bbox = [-0.35, 39.48, -0.31, 39.52];
    tileInOtherCorner.item.assets = {
      visual: {
        href: `${MAXAR_URL}/Floods-Spain-Oct24/ard/30/visual.tif`,
      },
    };
    serveScenes(network, [landsatOn('2026-12-15'), tileInOtherCorner]);
    network.on(MAXAR_FILES, documentsOf(catalogs));
    const betweenImages = await list({
      sources: ['maxar'],
      start: '2024-03-01',
      end: '2024-11-30',
    });
    expect(betweenImages.result.notice).not.toContain('at any date');
    expect(betweenImages.result.notice).not.toContain('Listed event missing');
  });

  it('makes no claim about other dates when the newest passes were not found out', async () => {
    serveScenes(network, []);
    network.on(HOT, status(503));
    const { result, text } = await list({ sources: ['landsat'] });
    expect(result.complete).toBe(false);
    expect(result.notice).toBe(
      'No pass in this period. Set an earlier start or a later end to look further. The newest pass of each source is not listed in latest_by_source, because the lookup did not finish.',
    );
    expect(result).not.toHaveProperty('latest_by_source');
    expect(text).toContain('latest_by_source: not available');
  });
});

describe('a source that fails', () => {
  it('waits briefly for latest_by_source that finishes within one second, and keeps it on a repeated call', async () => {
    serveScenes(network, everySource());
    network.on(HOT, delayed(400, searchOf(everySource())));
    const first = await list({ sources: ['landsat'] });
    expect(first.result.complete).toBe(true);
    expect(first.result.latest_by_source).toHaveLength(8);
    expect(first.elapsedMs).toBeLessThanOrEqual(1000);

    const sentBeforeRepeat =
      network.sentTo(PLANETARY).length +
      network.sentTo(HOT).length +
      network.sentTo(PLANETARY_CROPS).length +
      network.sentTo(HOT_CROPS).length;
    const second = await list({ sources: ['landsat'] });
    const sentAfterRepeat =
      network.sentTo(PLANETARY).length +
      network.sentTo(HOT).length +
      network.sentTo(PLANETARY_CROPS).length +
      network.sentTo(HOT_CROPS).length;
    expect(second.result.complete).toBe(true);
    expect(second.result.latest_by_source).toEqual(first.result.latest_by_source);
    expect(sentAfterRepeat - sentBeforeRepeat).toBe(0);
  });

  it('cancels the latest_by_source wait immediately when the caller leaves', async () => {
    serveScenes(network, everySource());
    network.on(HOT, silent());
    const client = new AbortController();
    setTimeout(() => client.abort(), 200);
    const { code, elapsedMs } = await failingCall(
      findScenesTool,
      { bbox: PAIPORTA, sources: ['landsat'] },
      client.signal,
    );
    expect(code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(elapsedMs).toBeLessThan(500);
  });

  it('is named, and the others are listed after a short wait for the newest passes', async () => {
    serveScenes(network, everySource());
    network.on(HOT, silent());
    const { elapsedMs, result, text } = await list({ sources: ['landsat'] });
    expect(elapsedMs).toBeLessThanOrEqual(1000);
    expect(idsOf(result)).toEqual([landsat('2026-12-15')]);
    expect(result).not.toHaveProperty('latest_by_source');
    expect(text).toContain('latest_by_source: not available');
    expect(result.complete).toBe(false);
    expect(result.notice).toContain('latest_by_source');
  });

  it('returns the finished page when the call deadline runs out during the latest_by_source wait', async () => {
    const days = Array.from({ length: 24 }, (_, index) =>
      new Date(Date.parse('2026-12-22') - index * 2 * 86_400_000).toISOString().slice(0, 10),
    );
    const scenes = days.map((day) => landsatOn(day));
    serveScenes(network, scenes);
    const town = json([match('Paiporta, Valencia, Spain', PAIPORTA)]);
    const fast = searchOf(scenes);
    const slowById = delayed(7000, fast);
    // 7.5 s geocode + 6 rounds of 4 byId searches × 7 s = 49.5 s; readPage skips immediately (< 2 s left), leaving 500 ms for the latest_by_source wait.
    network.on(GEOCODER, delayed(7500, town));
    network.on(PLANETARY, (request) =>
      (searchIn(request).limit === 100 ? fast : slowById)(request),
    );
    const filler = sceneOf('maxar', '2024-10-31').item;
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
    const { elapsedMs, structured } = await waitingCall({
      bbox: undefined,
      place: 'Paiporta',
      scene_ids: days.map(landsat),
    });
    const result = structured as Listed;
    expect(elapsedMs).toBe(50_000);
    expect(result.scenes).toHaveLength(24);
    expect(result.complete).toBe(false);
    expect(result).not.toHaveProperty('latest_by_source');
    expect(result.notice).toContain('latest_by_source');
  });

  it('rethrows a programmer error from latest_by_source instead of swallowing it', async () => {
    serveScenes(network, [landsatOn('2026-12-15')]);
    vi.spyOn(getServices().catalog, 'latestBySource').mockRejectedValueOnce(
      new TypeError('unexpected shape'),
    );
    const failure = await fails({ sources: ['landsat'] });
    expect(failure.code).toBe(JsonRpcErrorCode.InternalError);
  });

  it('is missing from the list, and the notice says how to ask for it', async () => {
    serveScenes(network, everySource());
    network.on(PLANETARY, failingFor(['landsat-c2-l2'], searchOf(everySource())));
    const { result, text } = await list({ sources: ['landsat', 'naip'] });
    expect(idsOf(result)).toEqual(['naip/2023']);
    expect(result).toMatchObject({
      complete: false,
      notice:
        'landsat did not answer and is missing from this list; call again with sources set to it. The newest pass of each source is not listed in latest_by_source, because the lookup did not finish.',
    });
    expect(text).toContain('landsat did not answer');
  });

  it('fails the call when it is the only one', async () => {
    serveScenes(network, []);
    network.on(PLANETARY, status(503, { 'Retry-After': '20' }));
    // The newest passes of Sentinel-2 are looked up there meanwhile.
    network.on(EARTH_SEARCH, earthSearchOf());
    const failure = await fails({ sources: ['landsat'] });
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'source_unavailable', retryable: true, retryAfter: 20 },
    });
    expect(failure.text).toContain('set sources to others');
  });
});

describe('copies on OpenAerialMap', () => {
  it('are left out with a word on the originals, and adding their source lists these', async () => {
    serveScenes(network, [sceneOf('maxarCopy', '2024-10-31'), sceneOf('maxar', '2024-10-31')]);
    const { result } = await list({ sources: ['openaerialmap'] });
    expect(result).toMatchObject({ total_passes: 0, scenes: [] });
    expect(result.notice).toContain(
      '1 OpenAerialMap entry is a copy of maxar images and was left out; add maxar to sources to list the originals.',
    );
    const both = await list({ sources: ['openaerialmap', 'maxar'] });
    expect(idsOf(both.result)).toEqual(['maxar/10300101074E6F00']);
    expect(both.result).not.toHaveProperty('notice');
  });
});

describe('rows that are not read', () => {
  const every = (count: number, stepDays = 2) =>
    Array.from({ length: count }, (_, index) =>
      landsatOn(
        new Date(Date.parse('2026-12-22') - index * stepDays * 86_400_000)
          .toISOString()
          .slice(0, 10),
        { cloud: 25 },
      ),
    );

  it('for lack of time come back unread, and a call with their IDs reads them', async () => {
    const scenes = every(18);
    serveScenes(network, scenes);
    const town = json([match('Paiporta, Valencia, Spain', PAIPORTA)]);
    network.on(GEOCODER, delayed(7900, town));
    network.on(PLANETARY, delayed(7900, searchOf(scenes)));
    network.on(PLANETARY_CROPS, delayed(7900, cropsOf(scenes)));
    const { elapsedMs, structured, text } = await waitingCall({
      bbox: undefined,
      place: 'Paiporta',
      sources: ['landsat'],
      limit: 18,
    });
    const result = structured as Listed;
    // The lookup and the search take 15.8 of the 48 seconds. Four rounds of four reads fit the rest.
    const unread = result.scenes.filter(({ area_checked }) => !area_checked);
    expect(result.scenes).toHaveLength(18);
    expect(unread).toHaveLength(2);
    expect(unread[0]).not.toHaveProperty('covers_area_percent');
    expect(elapsedMs).toBeLessThan(50_000);
    expect(result).toMatchObject({
      complete: false,
      notice: '2 rows were not read over the area in time; call again with their scene_ids.',
    });
    expect(text).toContain('area_checked: false');
    network.on(PLANETARY, searchOf(scenes));
    network.on(PLANETARY_CROPS, cropsOf(scenes));
    const again = await list({ scene_ids: unread.map(({ scene_id }) => scene_id) });
    expect(again.result.complete).toBe(true);
    expect(again.result.scenes.map(({ area_checked }) => area_checked)).toEqual([true, true]);
  });

  it('because the image service is down are named, and after four failures it is not asked again', async () => {
    serveScenes(network, every(20));
    network.on(PLANETARY_CROPS, status(503));
    const { result } = await list({ sources: ['landsat'], limit: 20 });
    expect(result.scenes.map(({ area_checked }) => area_checked)).toEqual(Array(20).fill(false));
    expect(result).toMatchObject({
      complete: false,
      notice:
        'The image service did not deliver 20 rows, so cover and cloud over the area are missing there; call again with their scene_ids.',
    });
    const asked = new Set(network.sentTo(PLANETARY_CROPS).map((sent) => cropIn(sent).items[0]));
    // Four reads run at once, so three more are under way when the fourth one fails.
    expect(asked.size).toBe(7);
  });

  it('are only the failed ones while the image service still answers in between', async () => {
    const scenes = every(14);
    serveScenes(network, scenes);
    // Three fail, then four are read, and then three more fail: six in all, but never four in a row.
    const failing = new Set([0, 1, 2, 7, 8, 9].map((index) => scenes[index]?.item.id));
    const [down, crops] = [status(503), delayed(3000, cropsOf(scenes))];
    network.on(PLANETARY_CROPS, (request) =>
      (cropIn(request).items.some((id) => failing.has(id)) ? down : crops)(request),
    );
    const { structured } = await waitingCall({ sources: ['landsat'], limit: 14 });
    const { notice, scenes: rows } = structured as Listed;
    expect(rows.flatMap(({ area_checked }, index) => (area_checked ? [] : [index]))).toEqual([
      0, 1, 2, 7, 8, 9,
    ]);
    expect(notice).toContain('The image service did not deliver 6 rows');
  });

  it('because the image service has no such image are told apart from failed ones', async () => {
    const scenes = every(3);
    serveScenes(network, scenes);
    const [newest] = scenes;
    const crops = cropsOf(scenes);
    network.on(PLANETARY_CROPS, (request) =>
      (cropIn(request).items.includes(newest?.item.id ?? '') ? status(404) : crops)(request),
    );
    const { result } = await list({ sources: ['landsat'] });
    expect(result.scenes.map(({ area_checked }) => area_checked)).toEqual([false, true, true]);
    expect(result.notice).toBe(
      'The image service has no image of 1 row over this area, so that pass cannot be shown.',
    );
    expect(result.complete).toBe(false);
  });

  it('stay on the page when a cloud limit is set', async () => {
    serveScenes(network, every(2));
    network.on(PLANETARY_CROPS, status(503));
    const { result } = await list({ sources: ['landsat'], max_area_cloud: 0 });
    expect(result).toMatchObject({ filtered_out: 0, total_passes: 2 });
    expect(result.scenes).toHaveLength(2);
  });
});

describe('Sentinel-2 while Planetary Computer is down', () => {
  it('comes from the Earth Search copy, with files that open directly', async () => {
    const item: Item = earthItem('firstCollection');
    serveScenes(network, []);
    network.on(PLANETARY, status(503));
    network.on(EARTH_SEARCH, earthSearchOf(item));
    // 10 km around the area, in the zone of the tile. Class 9 is cloud.
    const place = { epsg: 32_630, origin: [718_000, 4_372_000], pixelM: 40, sizePx: 256 } as const;
    network.on(FIRST_FILES, openTiles({ [item.id]: { ...place, files: { SCL: 9 } } }));
    const { result, text } = await list({
      sources: ['sentinel-2'],
      start: '2024-10-26',
      end: '2024-10-26',
      include_files: true,
    });
    expect(result).toMatchObject({
      scenes: [
        {
          scene_id: 'sentinel-2/S2A_20241026T105131_R051',
          served_by: 'earth_search',
          area_cloud_percent: 100,
        },
      ],
      notice:
        'Planetary Computer did not answer, so 1 Sentinel-2 pass comes from the Earth Search copy. The newest pass of each source is not listed in latest_by_source, because the lookup did not finish.',
      complete: false,
    });
    expect(result.scenes[0]?.files?.some(({ open_with }) => open_with !== undefined)).toBe(false);
    expect(text).toContain('served_by: earth_search');
  });

  it('warns on every page of sort clearest that a pass can move between the pages', async () => {
    const later = earthItem('firstCollection');
    // The same files stand for the pass five days before.
    const earlier = earthItem('firstCollection', {
      id: 'S2B_T30SYJ_20241021T105009_L2A',
      properties: {
        datetime: '2024-10-21T10:59:56.000000Z',
        'eo:cloud_cover': 5,
        's2:product_uri': 'S2B_MSIL2A_20241021T105009_N0511_R051_T30SYJ_20241021T134012.SAFE',
      },
    });
    serveScenes(network, []);
    network.on(PLANETARY, status(503));
    network.on(EARTH_SEARCH, earthSearchOf(later, earlier));
    const place = { epsg: 32_630, origin: [718_000, 4_372_000], pixelM: 40, sizePx: 256 } as const;
    network.on(FIRST_FILES, openTiles({ [later.id]: { ...place, files: { SCL: 4 } } }));
    const period = { sources: ['sentinel-2'], start: '2024-10-21', end: '2024-10-26' };
    const warning = 'a pass can be on two of them or on none';

    const first = await list({ ...period, sort: 'clearest', limit: 1 });
    expect(idsOf(first.result)).toEqual(['sentinel-2/S2B_20241021T105009_R051']);
    expect(first.result.notice).toContain(warning);
    const cursor = first.result.next_cursor;
    const second = await list({ ...period, sort: 'clearest', limit: 1, cursor });
    expect(idsOf(second.result)).toEqual(['sentinel-2/S2A_20241026T105131_R051']);
    expect(second.result.notice).toContain(warning);

    // Without a second page, or in the order of time, nothing can move.
    expect((await list({ ...period, sort: 'clearest' })).result.notice).not.toContain(warning);
    expect((await list({ ...period, limit: 1 })).result.notice).not.toContain(warning);
  });
});

describe('a period with more records than one search returns', () => {
  it('is counted back to the first whole day, and the notice names it', async () => {
    const [recent, old] = [landsatOn('2026-12-20'), landsatOn('2026-12-10')];
    const items = Array.from({ length: 10_001 }, (_, index) => {
      const { item } = index < 6000 ? recent : old;
      return index === 0 || index === 6000 ? item : { ...item, id: `${item.id}-${index}` };
    });
    serveScenes(network, [recent, old]);
    const search = searchOf(items.map((item) => ({ cloud: 0, covers: 100, item })));
    network.on(PLANETARY, search);
    const { result } = await list({ sources: ['landsat'] });
    expect(result).toMatchObject({ total_passes: 1, complete: false });
    expect(result.notice).toContain(
      'The period holds more records than one search returns; total_passes counts back to 2026-12-11. Shorten the period for the rest.',
    );
  });
});

describe('a call that fails', () => {
  const { NotFound, ServiceUnavailable, Timeout, ValidationError } = JsonRpcErrorCode;

  it.each([
    ['invalid_area', ValidationError, { bbox: undefined }, 'Pass exactly one of place'],
    ['area_too_large', ValidationError, { bbox: [-2, 38, 1, 40] }, 'split the area'],
    ['invalid_date', ValidationError, { start: 'last week' }, 'Pass near_date as YYYY-MM-DD'],
    ['invalid_date', ValidationError, { near_date: '2024-10' }, 'pass start and end'],
    ['invalid_date', ValidationError, { start: '2025', end: '2024' }, 'between 1982-08 and today'],
  ])('gives %s with advice on both surfaces', async (reason, code, args, advice) => {
    const failure = await fails(args);
    expect(failure).toMatchObject({ code, data: { reason } });
    expect(failure.data.recovery).toMatchObject({ hint: expect.any(String) });
    expect(failure.text).toContain(advice);
    expect(failure.text).toContain(String((failure.data.recovery as { hint: string }).hint));
  });

  it.each([
    ['ambiguous_place', ValidationError, recordedPlace('springfield'), 'intended candidate'],
    ['place_not_found', NotFound, json([]), 'Check the spelling of place'],
    ['geocoder_unavailable', ServiceUnavailable, status(503), 'need no place lookup'],
  ])('gives %s for a place', async (reason, code, reply, advice) => {
    network.on(GEOCODER, reply);
    const failure = await fails({ bbox: undefined, place: 'Springfield' });
    expect(failure).toMatchObject({ code, data: { reason } });
    expect(failure.text).toContain(advice);
  });

  it('gives deadline_exceeded when the time of the call is up', async () => {
    for (const address of [
      PLANETARY,
      HOT,
      HOT_LICENSE,
      EARTH_SEARCH,
      'noaa-eri-pds.s3.amazonaws.com/',
    ]) {
      network.on(address, silent());
    }
    // Each day is a search of its own that is given up after 12 seconds, and four run at once.
    const days = Array.from({ length: 28 }, (_, day) => String(day + 1).padStart(2, '0'));
    const { elapsedMs, structured, text } = await waitingCall({
      scene_ids: days.map((day) => landsat(`2024-02-${day}`)),
    });
    expect(elapsedMs).toBe(50_000);
    expect(structured).toMatchObject({
      error: {
        code: Timeout,
        data: { reason: 'deadline_exceeded', retryable: true },
        message: 'The search did not finish within 50 s.',
      },
    });
    expect(text).toContain('Call again with a smaller area or a shorter date range');
  });

  it('is a cancelled one when the client left while rows were read', async () => {
    serveScenes(network, [landsatOn('2026-12-15')]);
    network.on(PLANETARY_CROPS, silent());
    network.on(HOT_CROPS, silent());
    const client = new AbortController();
    setTimeout(() => client.abort(), 3000);
    const { code } = await failingCall(
      findScenesTool,
      { bbox: PAIPORTA, sources: ['landsat'] },
      client.signal,
    );
    expect(code).toBe(JsonRpcErrorCode.RequestCancelled);
  });
});
