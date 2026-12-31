/**
 * @fileoverview Paged bucket discovery, refresh, and coverage of NOAA releases through the caller-facing tools.
 * @module tests/services/noaa/flight-catalog.test
 */
import type { z } from '@cyanheads/mcp-ts-core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { compareDatesTool } from '@/mcp-server/tools/definitions/compare-dates.tool.js';
import { findDisastersTool } from '@/mcp-server/tools/definitions/find-disasters.tool.js';
import { findScenesTool } from '@/mcp-server/tools/definitions/find-scenes.tool.js';
import { getImageTool } from '@/mcp-server/tools/definitions/get-image.tool.js';
import { disposeServices, initServices } from '@/services/init-services.js';
import { tilesOf } from '@/services/noaa/flight-index.js';
import snapshot from '@/services/noaa/flights.json' with { type: 'json' };
import { DAY_MS } from '@/services/shared/time.js';
import { cogFile, openFile } from '../../helpers/cog.js';
import { body, FakeNetwork, silent, status } from '../../helpers/fake-network.js';
import { useFreshClock } from '../../helpers/fresh-clock.js';
import { serveNothing } from '../../helpers/nothing-found.js';
import { callTool, failingCall } from '../../helpers/tool-call.js';

const network = new FakeNetwork();
const root = 'noaa-eri-pds.s3.amazonaws.com/';
const event = '2026_Hurricane_Isaias/';
const old = '2005_Hurricane_Katrina/';
const flight = '20261010a_RGB/';
const key = 'C0851715w294800n.tif';
const box = [-85.286, 29.789, -85.278, 29.799];
const query = { bbox: box, publisher: ' NOAA ', since: '2026' };
const page = (content: string, token = '') =>
  body(
    `<ListBucketResult><IsTruncated>${Boolean(token)}</IsTruncated>${content}${token ? `<NextContinuationToken>${token}</NextContinuationToken>` : ''}</ListBucketResult>`,
  );
const dirs = (...names: string[]) =>
  names.map((name) => `<CommonPrefixes><Prefix>${name}</Prefix></CommonPrefixes>`).join('');
const jpgTile = (alpha: (x: number) => number) =>
  openFile(
    cogFile({
      epsg: 4326,
      origin: [-85.2876, 29.8001],
      sizePx: 64,
      pixelM: 0.0127 / 64,
      samples: 4,
      bits: 8,
      tilePx: 16,
      value: (x) => [200, 100, 50, alpha(x)],
    }),
  );
const dates = (...names: string[]) =>
  network.on(root, page(dirs(old, event)), page(dirs(...names.map((name) => event + name))));
type Listed = z.infer<typeof findDisastersTool.output> & { complete: boolean; notice?: string };
const events = (args: Record<string, unknown>) => callTool<Listed>(findDisastersTool, args);

beforeEach(() => {
  useFreshClock('2026-12-23T12:00:00Z');
  network.install();
  serveNothing(network);
  initServices();
});
afterEach(() => {
  disposeServices();
  vi.useRealTimers();
  network.restore();
});

it('keeps literal keys across the archive, including shortened seconds, Lee, and the eastern part of Ian', () => {
  const names = new Set(
    snapshot.flatMap((release) =>
      release.flights.flatMap((file) => [...tilesOf(file)].map((tile) => tile.filename())),
    ),
  );
  expect(names.has('20210823aC0703044w412100n.tif')).toBe(true);
  expect(names.has('20220929aC0821630w264030n.tif')).toBe(true);
  expect(names.has('20230917aC0665530w444845n.tif')).toBe(true);
  expect(names.has('20261010a_RGB.tif')).toBe(false);
  expect(snapshot.some((release) => release.folder.includes('Pre_Event'))).toBe(false);
});

it('reports day precision, a browse link, and verified historical boundaries on both surfaces', async () => {
  dates(flight);
  const { result, text } = await events(query);
  expect(result.events).toMatchObject([
    {
      event_id: 'noaa/2026_Hurricane_Isaias',
      first_image_date: '2026-10-10',
      images_searchable: 'all',
      non_commercial: false,
      image_count: 1,
    },
  ]);
  expect(result.events[0]).not.toHaveProperty('event_date');
  expect(text).toContain('NOAA National Geodetic Survey');
  expect(text).toContain('images_searchable: all');
  expect(text).toContain('index.html#2026_Hurricane_Isaias/');
  const past = await events({ publisher: 'noaa', since: '2005', until: '2005' });
  expect(past.result.events).toMatchObject([
    { event_id: 'noaa/2005_Hurricane_Katrina', images_searchable: 'none', areas: [] },
  ]);
  expect(past.text).toContain('images_searchable: none');
  expect(past.result.events[0]).not.toHaveProperty('first_image_date');
  expect(
    (await events({ publisher: 'noaa', since: '2006', until: '2020' })).result.total_events,
  ).toBe(0);
  const unmapped = await events({ publisher: 'noaa', until: '2005', bbox: box });
  expect(unmapped.result.complete).toBe(false);
  expect(unmapped.text).toContain('without mapped bounds');
});

it('walks an S3 listing and picks up a new event and a second flight in a known event after the cache expires', async () => {
  dates(flight);
  expect((await events(query)).result.events[0]?.image_count).toBe(1);
  vi.advanceTimersByTime(DAY_MS);
  const newEvent = '2026_Coast/';
  const added = '20261011c_RGB/';
  const second = '20261101a_RGB/';
  const files = jpgTile(() => 255);
  network.on(root, (request) => {
    const q = request.url.searchParams,
      prefix = q.get('prefix'),
      token = q.get('continuation-token');
    if (!prefix)
      return (token ? page(dirs(newEvent)) : page(dirs(event, '2026_Pre_Event/'), 'a+b'))(request);
    if (prefix === event)
      return page(dirs(event + flight, event + added, `${event}downloads/`))(request);
    if (prefix === newEvent) return page(dirs(newEvent + second))(request);
    const id = prefix.split('/')[1]?.slice(0, 9);
    return (
      token
        ? page(`<Key>${prefix}${id}${key}</Key>`)
        : page(`<Key>${prefix}${id}_RGB.tif</Key>`, 'next')
    )(request);
  });
  network.on(`${root}*`, files);
  const { result } = await events(query);
  expect(result.events.map((e) => [e.event_id, e.image_count])).toEqual([
    ['noaa/2026_Coast', 1],
    ['noaa/2026_Hurricane_Isaias', 2],
  ]);
  expect(
    network
      .sentTo(root)
      .map((r) => r.url.searchParams.get('continuation-token'))
      .filter(Boolean),
  ).toEqual(['a+b', 'next', 'next']);
  expect(network.sentTo(`${root}*`).filter((r) => r.headers.has('Range'))).toHaveLength(2);
  expect(
    network.sentTo(root).some((r) => r.url.searchParams.get('prefix')?.includes('downloads')),
  ).toBe(false);
});

it('keeps confirmed flights when a sibling directory is malformed, without claiming completeness', async () => {
  dates(flight, '20260231a_RGB/');
  const { result, text } = await events(query);
  expect(result.complete).toBe(false);
  expect(result.events).toMatchObject([{ images_searchable: 'unknown', image_count: 1 }]);
  expect(text).toContain('could not be fully refreshed');
});

it('keeps known flights when the bucket returns fewer entries than its count', async () => {
  network.on(root, page(`<KeyCount>2</KeyCount>${dirs(old)}`));
  const { result, text } = await events(query);
  expect(network.sentTo(root)).toHaveLength(1);
  expect(result.complete).toBe(false);
  expect(result.events).toMatchObject([
    { event_id: 'noaa/2026_Hurricane_Isaias', image_count: 6, images_searchable: 'unknown' },
  ]);
  expect(text).toContain('could not be fully refreshed');
});

it('counts both grouped folders and individual objects on each bucket page', async () => {
  network.on(
    root,
    page(`<KeyCount>2</KeyCount><Contents><Key>index.html</Key></Contents>${dirs(event)}`),
    page(`<KeyCount>1</KeyCount>${dirs(event + flight)}`),
  );
  const { result } = await events(query);
  expect(network.sentTo(root)).toHaveLength(2);
  expect(result.complete).toBe(true);
  expect(result.events).toMatchObject([{ image_count: 1, images_searchable: 'all' }]);
});

it('rejects a looping continuation token and uses the bundled catalog as incomplete', async () => {
  network.on(root, page(dirs(event), 'loop'));
  const { result } = await events(query);
  expect(result.complete).toBe(false);
  expect(result.events[0]?.images_searchable).toBe('unknown');
  expect(network.sentTo(root)).toHaveLength(2);
});

it('bounds a silent refresh across all retries and retains the last successful index', async () => {
  dates(flight);
  expect((await events(query)).result.events[0]?.image_count).toBe(1);
  vi.advanceTimersByTime(DAY_MS);
  network.on(root, silent());
  const { elapsedMs, result } = await events(query);
  expect(elapsedMs).toBe(8000);
  expect(result.complete).toBe(false);
  expect(result.events[0]?.image_count).toBe(1);
  expect(result.events[0]?.images_searchable).toBe('unknown');
});

it('retains the index when listing fails, and cancels an abandoned refresh', async () => {
  network.on(root, status(403));
  const { result, text } = await events(query);
  expect(result.complete).toBe(false);
  expect(result.events).toMatchObject([{ images_searchable: 'unknown', image_count: 6 }]);
  expect(text).toContain('images_searchable: unknown');
  vi.advanceTimersByTime(DAY_MS);
  network.on(root, silent());
  const caller = new AbortController();
  setTimeout(() => caller.abort(), 50);
  const failure = await failingCall(findDisastersTool, query, caller.signal);
  expect(failure.elapsedMs).toBe(50);
  expect(network.sentTo(root).at(-1)?.signal?.aborted).toBe(true);
});

it('checks alpha, reopens one flight and compares two without asking HOT for NOAA files', async () => {
  dates(flight, '20261013a_RGB/');
  network.on(
    `${root}*`,
    jpgTile((x) => (x < 32 ? 255 : 0)),
  );
  const args = { bbox: box, scene_id: 'noaa/20261010a' };
  const scene = await callTool<z.infer<typeof findScenesTool.output>>(findScenesTool, {
    bbox: box,
    scene_ids: [args.scene_id],
    include_files: true,
  });
  expect(scene.result.scenes).toMatchObject([
    {
      source: 'noaa',
      scene_id: args.scene_id,
      area_checked: true,
      non_commercial: false,
      taken_at: '2026-10-10',
    },
  ]);
  expect(scene.result.scenes[0]?.covers_area_percent).toBeGreaterThan(0);
  expect(scene.result.scenes[0]?.covers_area_percent).toBeLessThan(100);
  expect(scene.text).toContain(key);
  const image = await callTool<z.infer<typeof getImageTool.output>>(getImageTool, args);
  expect(image.mimeTypes).toEqual(['image/jpeg']);
  expect(image.result.scene?.scene_id).toBe(args.scene_id);
  expect(image.text).toContain('NOAA National Geodetic Survey');
  const pair = await callTool<z.infer<typeof compareDatesTool.output>>(compareDatesTool, {
    bbox: box,
    before: args.scene_id,
    after: 'noaa/20261013a',
    size_px: 128,
  });
  expect(pair.mimeTypes).toEqual(['image/jpeg', 'image/jpeg']);
  expect(pair.result.before.scene?.scene_id).toBe(args.scene_id);
  expect(pair.result.after.scene?.scene_id).toBe('noaa/20261013a');
  expect(pair.text).toContain('noaa/20261013a');
  expect(pair.text).toContain(args.scene_id);
  expect(
    network.sent
      .filter((r) => r.url.hostname === 'api.imagery.hotosm.org')
      .every((r) => !r.url.search.includes('noaa')),
  ).toBe(true);
});

it('never claims area coverage for transparent imagery', async () => {
  dates(flight);
  network.on(
    `${root}*`,
    jpgTile(() => 0),
  );
  const failure = await failingCall(getImageTool, { bbox: box, scene_id: 'noaa/20261010a' });
  expect(failure.data.reason).toBe('unknown_scene');
});

it('checks all 64 real tiles at the limit and reports a smaller-box recovery for 65', async () => {
  const session = '2023_California/';
  network.on(root, page(dirs(session)), page(dirs(`${session}20230129a_RGB/`)));
  network.on(
    `${root}*`,
    jpgTile(() => 255),
  );
  const scene_id = 'noaa/20230129a';
  const bbox = [-124.711599, 48.350899, -124.576099, 48.448899];
  const scene = await callTool<z.infer<typeof findScenesTool.output>>(findScenesTool, {
    bbox,
    scene_ids: [scene_id],
  });
  expect(scene.result.scenes).toMatchObject([{ area_checked: false }]);
  expect(scene.text).toContain('smaller bbox');
  for (const [tool, args] of [
    [getImageTool, { bbox, scene_id }],
    [compareDatesTool, { bbox, before: scene_id, after: '2026', source: 'noaa' }],
  ] as const) {
    const failure = await failingCall(tool, args);
    expect(failure.data.reason).toBe('noaa_tile_limit');
    expect(failure.text).toContain('smaller bbox');
  }
  expect(network.sentTo(`${root}*`).filter((r) => r.headers.has('Range'))).toHaveLength(0);
  const smaller = [-124.736599, 48.325899, -124.638599, 48.436399];
  const allowed = await callTool<z.infer<typeof findScenesTool.output>>(findScenesTool, {
    bbox: smaller,
    scene_ids: [scene_id],
  });
  expect(allowed.result.scenes).toMatchObject([{ area_checked: true }]);
  expect(network.sentTo(`${root}*`).filter((r) => r.headers.has('Range'))).toHaveLength(64);
});
