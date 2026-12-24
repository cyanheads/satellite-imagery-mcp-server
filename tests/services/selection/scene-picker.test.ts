/**
 * @fileoverview Tests of choosing a pass, from the list of passes to the crops that decide. The crop services and Earth Search are fakes of `fetch`; the pixel service and the picker are the server's own.
 * @module tests/services/selection/scene-picker.test
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupPasses } from '@/services/catalog/pass-grouping.js';
import { EarthSearchProvider } from '@/services/earth-search/earth-search-provider.js';
import { CropPixelService } from '@/services/pixels/pixel-service.js';
import { SOURCES } from '@/services/reference/reference-tables.js';
import { type Services, setServices } from '@/services/registry.js';
import { AreaScenePicker } from '@/services/selection/scene-picker.js';
import { startCallBudget } from '@/services/shared/call-budget.js';
import { disposeUpstreams } from '@/services/shared/http.js';
import type { Bbox, Pass, PickResult, PickRule, SceneSource } from '@/services/types.js';
import { areaOf } from '../../helpers/areas.js';
import { type Item, type RecordedItem, recordedItem, recordsFrom } from '../../helpers/catalog.js';
import { runToEnd } from '../../helpers/clock.js';
import { EARTH_SEARCH, earthItem, earthSearchOf, FIRST_FILES } from '../../helpers/earth-search.js';
import { delayed, FakeNetwork, type Reply, status } from '../../helpers/fake-network.js';
import { useFreshClock } from '../../helpers/fresh-clock.js';
import { openTiles } from '../../helpers/open-tiles.js';
import {
  cropIn,
  type Ground,
  HOT_CROPS,
  PLANETARY_CROPS,
  renderer,
} from '../../helpers/renderer.js';

/** Near Paiporta, Spain. The sizes make a check read it on 256 columns and 10 rows. */
const BOX: Bbox = [-0.43, 39.41, -0.4, 39.42];
const AREA = areaOf(BOX, { widthKm: 2.56, heightKm: 0.1 });
const COLUMNS = 256;
const ROWS = 10;

const ctx = createMockContext();
const network = new FakeNetwork();
const picker = new AreaScenePicker();
/** What each pass shows, by its day as YYYYMMDD. */
const scenes = new Map<string, Scene>();

/** What a made-up pass shows over the area. Without any field it is clear and covers all of it. */
interface Scene {
  /** Reply to every request for the pass, in place of a crop. */
  answer?: Reply;
  /** Reply to requests for the red band, which only the test for damage reads. */
  answerRed?: Reply;
  /** Columns under cloud, from the west edge on. */
  cloud?: number;
  /** Columns under thin cirrus, right after the cloud. */
  haze?: number;
  /** True when the red band holds the offset and nothing else. */
  isDamaged?: boolean;
  /** Rows the pass covers, from the north edge on. */
  rows?: number;
  /** Time a crop takes. */
  takesMs?: number;
}

/** Class codes of clear ground, cloud, and thin cirrus. The Landsat ones are values of its quality band. */
const CODES = { SCL: [4, 9, 10], qa_pixel: [21_824, 22_280, 54_596] };

const crops: Reply = (request) => {
  const { assets, items } = cropIn(request);
  const scene = scenes.get(dayIn(items[0] ?? '')) ?? {};
  const ground: Ground = ({ asset }, longitude, latitude) => {
    const { cloud = 0, haze = 0, isDamaged, rows = ROWS } = scene;
    if ((BOX[3] - latitude) / (BOX[3] - BOX[1]) > rows / ROWS) return;
    if (asset === 'B04') return isDamaged ? 1000 : 1400;
    const column = ((longitude - BOX[0]) / (BOX[2] - BOX[0])) * COLUMNS;
    const [clear, cloudy, hazy] = CODES[asset as keyof typeof CODES];
    if (column < cloud) return cloudy;
    return column < cloud + haze ? hazy : clear;
  };
  const special = assets.includes('B04') ? (scene.answerRed ?? scene.answer) : scene.answer;
  return delayed(scene.takesMs ?? 0, special ?? renderer(ground))(request);
};

beforeEach(() => {
  useFreshClock('2026-12-23T12:00:00Z');
  scenes.clear();
  network.install();
  network.on(PLANETARY_CROPS, crops);
  setServices({
    fallback: new EarthSearchProvider(),
    pixels: new CropPixelService(),
  } as unknown as Services);
});

afterEach(() => {
  disposeUpstreams();
  vi.useRealTimers();
  network.restore();
});

const dayIn = (id: string) => /_(\d{8})/.exec(id)?.[1] ?? '';

function passOf(source: SceneSource, ...items: Item[]): Pass {
  const [pass] = groupPasses(recordsFrom(items), source, SOURCES[source].catalog, AREA);
  if (!pass) throw new Error('The items give no pass.');
  return pass;
}

const over = (name: RecordedItem, changes: Partial<Item> = {}): Item =>
  recordedItem(name, { bbox: [...BOX], geometry: undefined, ...changes });

/** A pass of Sentinel-2 on a day such as `20241031`, and what it shows. */
function sentinel2(day: string, scene: Scene = {}): Pass {
  scenes.set(day, scene);
  return passOf(
    'sentinel-2',
    over('sentinel2Tile30', { id: `S2B_MSIL2A_${day}T105109_R051_T30SYJ_${day}T133016` }),
  );
}

/** A pass of Landsat, by the start of its product name. */
function landsat(day: string, scene: Scene = {}, sensor = 'LC08'): Pass {
  scenes.set(day, scene);
  const datetime = day.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3T10:37:22Z');
  return passOf(
    'landsat',
    over('landsat', { id: `${sensor}_L2SP_198033_${day}_02_T1`, properties: { datetime } }),
  );
}

const RULE: PickRule = {
  atOnce: 1,
  maxAreaCloud: 20,
  maxChecks: 40,
  stopAfterMs: 30_000,
  testDamage: false,
};

interface CallFacts {
  callMs?: number;
  signal?: AbortSignal;
}

/** A pick, and how long it took on the fake clock. */
function tryPick(
  passes: readonly Pass[],
  rule: Partial<PickRule> = {},
  { callMs, signal = new AbortController().signal }: CallFacts = {},
) {
  return runToEnd(async () => {
    using budget = startCallBudget(signal, callMs);
    return await picker.pick(passes, AREA, { ...RULE, ...rule }, budget, ctx);
  });
}

async function pick(...given: Parameters<typeof tryPick>): Promise<PickResult> {
  const { error, value } = await tryPick(...given);
  if (error !== undefined) throw error;
  return value as PickResult;
}

const dayOf = ({ records }: Pass) => dayIn(records[0]?.id ?? '');
const chosenDay = ({ pass }: PickResult) => pass && dayOf(pass);
/** Every pass looked at, with the reason it was passed over. */
const seenDays = ({ seen }: PickResult) =>
  seen.map(({ pass, rejected }) => [dayOf(pass), rejected]);
/** Days of the passes asked for, in the order the requests went out. */
const daysAsked = () =>
  network.sentTo(PLANETARY_CROPS).map((request) => dayIn(cropIn(request).items[0] ?? ''));

describe('a usable pass', () => {
  it('is the first in the order that covers the area and is clear enough', async () => {
    const passes = [
      sentinel2('20241031', { cloud: 128 }),
      sentinel2('20241026', { cloud: 32 }),
      sentinel2('20241021'),
    ];
    const result = await pick(passes);
    expect(result.status).toBe('usable');
    expect(chosenDay(result)).toBe('20241026');
    // 32 of 256 columns.
    expect(result.check).toMatchObject({ covers: 100, cloud: 12.5, clear: 87.5 });
    expect(seenDays(result)).toEqual([
      ['20241031', 'area_cloud'],
      ['20241026', undefined],
    ]);
    expect(result.notChecked).toBe(1);
    expect(daysAsked()).toEqual(['20241031', '20241026']);
  });

  it('can hold just as much cloud as allowed, and no more', async () => {
    const atLimit = await pick([sentinel2('20241031', { cloud: 64 })], { maxAreaCloud: 25 });
    expect([atLimit.status, atLimit.check?.cloud]).toEqual(['usable', 25]);
    const past = await pick([sentinel2('20241026', { cloud: 65 })], { maxAreaCloud: 25 });
    expect(past.status).toBe('best_available');
  });

  it('covers nine tenths of the area', async () => {
    const result = await pick([
      sentinel2('20241031', { rows: 8 }),
      sentinel2('20241026', { rows: 9 }),
    ]);
    expect([result.status, chosenDay(result)]).toEqual(['usable', '20241026']);
    expect(result.check?.covers).toBeCloseTo(90, 9);
    expect(seenDays(result)[0]).toEqual(['20241031', 'partial_cover']);
  });

  it('is judged by the cloud over the area, not by the figure for its scene', async () => {
    const pass = { ...sentinel2('20241031'), sceneCloudPercent: 99 };
    expect((await pick([pass])).status).toBe('usable');
  });

  it('of radar needs the cover alone', async () => {
    network.on(
      PLANETARY_CROPS,
      renderer(() => 0.1),
    );
    const pass = { ...passOf('sentinel-1', over('sentinel1')), sceneCloudPercent: 80 };
    const result = await pick([pass], { maxAreaCloud: 0 });
    expect(result.status).toBe('usable');
    expect(result.check).not.toHaveProperty('cloud');
  });

  it('of NAIP needs the cover alone', async () => {
    network.on(
      PLANETARY_CROPS,
      renderer(() => [90, 90, 90, 90]),
    );
    expect((await pick([passOf('naip', over('naipWest'))], { maxAreaCloud: 0 })).status).toBe(
      'usable',
    );
  });
});

describe('the best pass available', () => {
  it('is the one with the most clear ground when none is usable', async () => {
    const result = await pick([
      sentinel2('20241031', { cloud: 192 }), // 25% clear
      sentinel2('20241026', { cloud: 64, rows: 8 }), // 75% of 80% are 60% clear
      sentinel2('20241021', { cloud: 128 }), // 50% clear
      sentinel2('20241016', { rows: 5 }), // 50% covered and clear
    ]);
    expect([result.status, chosenDay(result)]).toEqual(['best_available', '20241026']);
    expect(result.check).toMatchObject({ covers: 80, clear: 75 });
    expect(seenDays(result)).toEqual([
      ['20241031', 'area_cloud'],
      ['20241026', undefined],
      ['20241021', 'area_cloud'],
      ['20241016', 'partial_cover'],
    ]);
    expect(result.notChecked).toBe(0);
  });

  it('goes by clear ground and not by the least cloud, because haze hides ground too', async () => {
    const result = await pick([
      sentinel2('20241031', { cloud: 77, haze: 128 }), // 30% cloud and 20% clear
      sentinel2('20241026', { cloud: 154 }), // 60% cloud and 40% clear
    ]);
    expect(chosenDay(result)).toBe('20241026');
  });

  it('is the earlier one in the order when two hold as much', async () => {
    const result = await pick([
      sentinel2('20241021', { cloud: 128 }),
      sentinel2('20241031', { cloud: 128 }),
    ]);
    expect(chosenDay(result)).toBe('20241021');
  });

  it("of a source without a cloud layer goes by the provider's figure", async () => {
    network.on(
      HOT_CROPS,
      renderer(() => [90, 90, 90]),
    );
    const strip = (catalogId: string, cloud: number) =>
      passOf(
        'maxar',
        over('maxar', {
          id: catalogId,
          properties: { catalog_id: catalogId, 'tile:clouds_percent': cloud },
        }),
      );
    const result = await pick([strip('10300101074E6F00', 70), strip('105001003E84F500', 40)]);
    expect([result.status, result.pass?.sceneId]).toEqual([
      'best_available',
      'maxar/105001003E84F500',
    ]);
  });
});

describe('a pass whose cloud over the area is not known', () => {
  beforeEach(() => {
    network.on(
      HOT_CROPS,
      renderer(({ asset }) => (asset === 'visual' ? [90, 90, 90] : [1, 0, 0, 0, 0, 0, 100, 0])),
    );
  });

  it.each([
    ["with a provider's figure within the limit", { 'tile:clouds_percent': 20 }],
    ['without any figure', { 'tile:clouds_percent': undefined }],
  ])('%s is chosen, and the status says so', async (_, properties) => {
    const result = await pick([passOf('maxar', over('maxar', { properties }))]);
    expect(result.status).toBe('cloud_unknown');
    expect(result.check?.covers).toBe(100);
  });

  it('with a figure over the limit is not usable', async () => {
    const result = await pick([
      passOf('maxar', over('maxar', { properties: { 'tile:clouds_percent': 21 } })),
      passOf('vantor', over('vantor')),
    ]);
    expect([result.status, result.pass?.source]).toEqual(['cloud_unknown', 'vantor']);
    expect(result.seen[0]?.rejected).toBe('area_cloud');
  });

  it('is a Planet scene without the mask, and not one with it', async () => {
    expect((await pick([passOf('planet', over('planetNorth'))], { maxAreaCloud: 50 })).status).toBe(
      'cloud_unknown',
    );
    expect((await pick([passOf('planet', over('planetSouth'))])).status).toBe('usable');
  });
});

describe('no pass', () => {
  it('is the answer to an empty list, without a request', async () => {
    expect(await pick([])).toEqual({ status: 'none', seen: [], notChecked: 0 });
    expect(network.sent).toEqual([]);
  });

  it('is the answer when none holds a pixel of the area', async () => {
    const result = await pick([sentinel2('20241031', { rows: 0 })]);
    expect(result.status).toBe('none');
    expect(result).not.toHaveProperty('pass');
    expect(seenDays(result)).toEqual([['20241031', 'no_data']]);
  });
});

describe('reading side by side', () => {
  it('takes as many passes at once as the rule says, in the order given', async () => {
    const scene = { cloud: 128, takesMs: 1000 };
    const days = ['20241031', '20241026', '20241021', '20241016', '20241011'];
    await pick(
      days.map((day) => sentinel2(day, scene)),
      { atOnce: 3 },
    );
    expect(daysAsked()).toEqual(days);
    const [first = 0] = network.sent.map(({ atMs }) => atMs);
    expect(network.sent.map(({ atMs }) => atMs - first)).toEqual([0, 0, 0, 1000, 1000]);
  });

  it('chooses the first usable pass of the order, whichever is read first', async () => {
    const result = await pick(
      [sentinel2('20241031', { takesMs: 3000 }), sentinel2('20241026', { takesMs: 100 })],
      { atOnce: 2 },
    );
    expect(chosenDay(result)).toBe('20241031');
  });

  it('lists passes read beside the chosen one without a judgment', async () => {
    const result = await pick(
      [
        sentinel2('20241031', { cloud: 200 }),
        sentinel2('20241026'),
        sentinel2('20241021', { cloud: 200 }),
        sentinel2('20241016'),
      ],
      { atOnce: 3 },
    );
    expect(seenDays(result)).toEqual([
      ['20241031', 'area_cloud'],
      ['20241026', undefined],
      ['20241021', undefined],
    ]);
    expect(result.seen[2]?.check?.cloud).toBe(78.125);
    expect(result.notChecked).toBe(1);
  });

  it('counts a pass after the chosen one as not read when its read failed', async () => {
    const result = await pick(
      [sentinel2('20241031'), sentinel2('20241026', { answer: status(404) })],
      { atOnce: 2 },
    );
    expect(seenDays(result)).toEqual([['20241031', undefined]]);
    expect(result.notChecked).toBe(1);
  });

  it('stops at the largest number of checks', async () => {
    const days = ['20241031', '20241026', '20241021', '20241016'];
    const result = await pick(
      days.map((day) => sentinel2(day, { cloud: 128 })),
      { atOnce: 2, maxChecks: 3 },
    );
    expect(daysAsked()).toEqual(days.slice(0, 3));
    expect([result.status, result.notChecked]).toEqual(['best_available', 1]);
  });
});

describe('Landsat 7 after the scan line corrector failed', () => {
  /** On the last day without gaps, and the next day. */
  const whole = () => landsat('20030531', { cloud: 128 }, 'LE07');
  const striped = (scene: Scene = {}) => landsat('20030601', scene, 'LE07');

  it('is read after every other pass, and listed in its place', async () => {
    const passes = [striped(), whole(), landsat('20030602', { cloud: 128 }, 'LT05')];
    const result = await pick(passes);
    expect(daysAsked()).toEqual(['20030531', '20030602', '20030601']);
    expect([result.status, chosenDay(result)]).toEqual(['usable', '20030601']);
    expect(seenDays(result)).toEqual([
      ['20030601', undefined],
      ['20030531', 'area_cloud'],
      ['20030602', 'area_cloud'],
    ]);
  });

  it('is not read when another pass is usable', async () => {
    const result = await pick([striped(), landsat('20030602', {}, 'LT05')]);
    expect(chosenDay(result)).toBe('20030602');
    expect(result.notChecked).toBe(1);
  });

  it('is the first to go when there are more passes than checks', async () => {
    const result = await pick([striped(), whole()], { maxChecks: 1 });
    expect([result.status, chosenDay(result)]).toEqual(['best_available', '20030531']);
  });
});

describe('damage', () => {
  const RED = { testDamage: true };
  const redAsked = () =>
    network
      .sentTo(PLANETARY_CROPS)
      .filter((request) => cropIn(request).assets.includes('B04'))
      .map((request) => dayIn(cropIn(request).items[0] ?? ''));

  it('is a reason to go on to the next pass', async () => {
    const result = await pick(
      [sentinel2('20241031', { isDamaged: true }), sentinel2('20241026')],
      RED,
    );
    expect([result.status, chosenDay(result)]).toEqual(['usable', '20241026']);
    expect(seenDays(result)[0]).toEqual(['20241031', 'damaged']);
  });

  it('is not looked for when the rule does not ask for it', async () => {
    const result = await pick([sentinel2('20241031', { isDamaged: true })]);
    expect(result.status).toBe('usable');
    expect(redAsked()).toEqual([]);
  });

  it('is looked for in passes that could be chosen, and in no other', async () => {
    await pick([sentinel2('20241031', { cloud: 128 }), sentinel2('20241026')], RED);
    expect(redAsked()).toEqual(['20241026']);
  });

  it('is looked for in the best pass available too', async () => {
    const result = await pick(
      [
        sentinel2('20241031', { cloud: 128 }),
        sentinel2('20241026', { cloud: 64, isDamaged: true }),
        sentinel2('20241021', { cloud: 192 }),
      ],
      RED,
    );
    expect([result.status, chosenDay(result)]).toEqual(['best_available', '20241031']);
    expect(seenDays(result)).toEqual([
      ['20241031', undefined],
      ['20241026', 'damaged'],
      ['20241021', 'area_cloud'],
    ]);
    expect(redAsked()).toEqual(['20241026', '20241031']);
  });

  it('of every pass leaves none to show', async () => {
    const result = await pick([sentinel2('20241031', { isDamaged: true })], RED);
    expect(result.status).toBe('none');
    expect(seenDays(result)).toEqual([['20241031', 'damaged']]);
  });

  it('that could not be read for sets the pass aside, with the check it had', async () => {
    const result = await pick(
      [sentinel2('20241031', { answerRed: status(404) }), sentinel2('20241026')],
      RED,
    );
    expect(chosenDay(result)).toBe('20241026');
    expect(result.seen[0]).toMatchObject({ rejected: 'read_failed', check: { cloud: 0 } });
  });

  it('is not assumed when the time runs out during the test', async () => {
    const result = await pick([sentinel2('20241031', { isDamaged: true, takesMs: 6000 })], {
      ...RED,
      stopAfterMs: 10_000,
    });
    expect([result.status, chosenDay(result)]).toEqual(['usable', '20241031']);
  });
});

describe('time', () => {
  const days = ['20241031', '20241026', '20241021', '20241016', '20241011'];
  /** 50%, 25%, 12.5% cloud and so on, every read 3 s long. */
  const slowPasses = () =>
    days.map((day, index) => sentinel2(day, { cloud: 128 >> index, takesMs: 3000 }));

  it('to pick that is over ends with the best pass read so far', async () => {
    const { elapsedMs, value } = await tryPick(slowPasses(), {
      maxAreaCloud: 5,
      stopAfterMs: 8000,
    });
    expect(elapsedMs).toBe(8000);
    expect(value).toMatchObject({ status: 'best_available', notChecked: 3 });
    expect(chosenDay(value!)).toBe('20241026');
    // The third pass was asked for, and its answer came too late.
    expect(daysAsked()).toEqual(days.slice(0, 3));
  });

  it('of the call that is over ends the same way, and is no error', async () => {
    const { elapsedMs, value } = await tryPick(slowPasses(), { maxAreaCloud: 5 }, { callMs: 5000 });
    expect(elapsedMs).toBe(5000);
    expect(value).toMatchObject({ status: 'best_available', notChecked: 4 });
  });

  it.each([
    ['to pick', { stopAfterMs: 2000 }, {}],
    ['of the call', {}, { callMs: 2000 }],
  ])('%s that is over before any answer leaves the pick unfinished', async (_, rule, call) => {
    const result = await pick(slowPasses(), rule, call);
    expect(result).toEqual({ status: 'not_finished', seen: [], notChecked: 5 });
  });
});

describe('after the time to pick', () => {
  it('no further check starts, not even one that is held from an earlier pick', async () => {
    const held = sentinel2('20241026');
    await pick([held]);
    const passes = [sentinel2('20241031', { takesMs: 3000 }), held];
    const result = await pick(passes, { stopAfterMs: 2000 });
    expect(result).toEqual({ status: 'not_finished', seen: [], notChecked: 2 });
  });
});

describe('a call the caller cancelled', () => {
  const reason = new Error('The client closed the call.');

  /** Cancels a pick at a time of the fake clock. */
  async function cancelAfter(ms: number, passes: Pass[], rule: Partial<PickRule> = {}) {
    const caller = new AbortController();
    setTimeout(() => caller.abort(reason), ms);
    return await tryPick(passes, rule, { signal: caller.signal });
  }

  it('throws the reason of the caller, and asks for nothing more', async () => {
    const passes = [
      sentinel2('20241031', { takesMs: 3000 }),
      sentinel2('20241026', { takesMs: 3000 }),
    ];
    const { elapsedMs, error } = await cancelAfter(1000, passes);
    expect(error).toBe(reason);
    expect(elapsedMs).toBe(1000);
    expect(network.sent).toHaveLength(1);
  });

  it('throws it during the test for damage too', async () => {
    const passes = [sentinel2('20241031', { takesMs: 3000 })];
    const { error } = await cancelAfter(4000, passes, { testDamage: true });
    expect(error).toBe(reason);
    expect(network.sent).toHaveLength(2);
  });

  it('throws it when the caller left before the first read', async () => {
    const { error } = await tryPick(
      [sentinel2('20241031')],
      {},
      { signal: AbortSignal.abort(reason) },
    );
    expect(error).toBe(reason);
    expect(network.sent).toEqual([]);
  });

  it('throws it while the best pass available is tested for damage', async () => {
    const passes = [sentinel2('20241031', { cloud: 128, takesMs: 3000 })];
    const { error } = await cancelAfter(4000, passes, { testDamage: true });
    expect(error).toBe(reason);
  });

  it('throws it although a pass that could be shown was read', async () => {
    const passes = [
      sentinel2('20241031', { cloud: 128 }),
      sentinel2('20241026', { takesMs: 3000 }),
    ];
    const { error } = await cancelAfter(1000, passes);
    expect(error).toBe(reason);
  });
});

describe('a read that fails', () => {
  const gone = { answer: status(404) };
  const down = { answer: status(503) };
  const refused = { answer: status(400) };

  it.each([
    ['not there', gone],
    ['refused', refused],
  ])('because the image is %s sets the pass aside', async (_, scene) => {
    const result = await pick([landsat('20241030', scene), landsat('20241022')]);
    expect([result.status, chosenDay(result)]).toEqual(['usable', '20241022']);
    expect(result.seen[0]).toMatchObject({ rejected: 'read_failed' });
    expect(result.seen[0]).not.toHaveProperty('check');
  });

  it('for every pass leaves none when the service has no image of any', async () => {
    const result = await pick([landsat('20241030', gone), landsat('20241022', gone)]);
    expect(result.status).toBe('none');
    expect(seenDays(result)).toEqual([
      ['20241030', 'read_failed'],
      ['20241022', 'read_failed'],
    ]);
  });

  it('for every pass is an error when the service refused, because none would pass for an empty archive', async () => {
    const { error } = await tryPick([landsat('20241030', gone), landsat('20241022', refused)]);
    expect(error).toMatchObject({
      message: 'planetarycomputer.microsoft.com refused a request built by this server (HTTP 400).',
    });
  });

  it('because the source is down is an error, and no further pass is tried', async () => {
    const passes = ['20241030', '20241022', '20241014', '20241006'].map((day) =>
      landsat(day, down),
    );
    const { error } = await tryPick(passes, { atOnce: 2 });
    expect(error).toMatchObject({ data: { reason: 'source_unavailable' } });
    expect(new Set(daysAsked())).toEqual(new Set(['20241030', '20241022']));
  });

  it('because the source went down later ends with the best pass read before', async () => {
    const passes = [
      landsat('20241030', { cloud: 128 }),
      landsat('20241022', down),
      landsat('20241014'),
    ];
    const result = await pick(passes);
    expect([result.status, chosenDay(result)]).toEqual(['best_available', '20241030']);
    expect(seenDays(result)[1]).toEqual(['20241022', 'read_failed']);
    expect(result.notChecked).toBe(1);
  });

  it('for one pass of several at once does not count as a source that is down', async () => {
    const passes = [
      landsat('20241030', down),
      landsat('20241022', { cloud: 128 }),
      landsat('20241014'),
    ];
    const result = await pick(passes, { atOnce: 2 });
    expect([result.status, chosenDay(result)]).toEqual(['usable', '20241014']);
  });

  it('because of a mistake in the server is thrown as it is', async () => {
    // Files of Earth Search without the class layer, which no record of the server's own lacks.
    const url = 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/x/TCI.tif';
    const pass = sentinel2('20241031');
    const records = pass.records.map((record) => ({
      ...record,
      assets: new Map([['visual', { url }]]),
    }));
    const { error } = await tryPick([{ ...pass, records }, sentinel2('20241026')]);
    expect(error).toMatchObject({ message: expect.stringContaining('has no layer class') });
  });
});

describe('Sentinel-2 while Planetary Computer is down', () => {
  const ID = 'S2A_MSIL2A_20241026T105131_R051_T30SYJ_20241026T150453';
  const pass = () => passOf('sentinel-2', over('sentinel2Tile30', { id: ID }));

  it('is picked from Earth Search, and the pass names the service and its records', async () => {
    network.on(PLANETARY_CROPS, status(503));
    network.on(EARTH_SEARCH, status(503));
    // The first pick finds out that Planetary Computer is down. The next one goes to Earth Search at once.
    await tryPick([pass()]);
    disposeUpstreams();
    network.on(EARTH_SEARCH, earthSearchOf(earthItem('firstCollection')));
    network.on(
      FIRST_FILES,
      openTiles({
        S2A_T30SYJ_20241026T105409_L2A: {
          epsg: 32_630,
          origin: [718_000, 4_372_000],
          pixelM: 40,
          sizePx: 256,
          files: { SCL: 4 },
        },
      }),
    );
    // The clock stands still, because unpacking a tile takes real time.
    using budget = startCallBudget(new AbortController().signal);
    const value = await picker.pick([pass()], AREA, RULE, budget, ctx);
    expect(value).toMatchObject({
      status: 'usable',
      pass: {
        sceneId: 'sentinel-2/S2A_20241026T105131_R051',
        servedBy: 'earth_search',
        records: [{ id: 'S2A_T30SYJ_20241026T105409_L2A' }],
      },
      check: { covers: 100, clear: 100 },
    });
    expect(value.seen[0]?.pass).toBe(value.pass);
  });

  it('fails when Earth Search is down too', async () => {
    network.on(PLANETARY_CROPS, status(503));
    network.on(EARTH_SEARCH, status(503));
    const { error } = await tryPick([pass()]);
    expect(error).toMatchObject({
      data: { reason: 'source_unavailable', host: 'earth-search.aws.element84.com' },
    });
  });
});

describe('pairing radar passes', () => {
  const radar = passOf('sentinel-1', recordedItem('sentinel1'));
  const at = (relativeOrbit: number | undefined, takenAt: string): Pass => {
    const { relativeOrbit: _, ...rest } = radar;
    return { ...rest, takenAt, ...(relativeOrbit !== undefined && { relativeOrbit }) };
  };
  const times = (pair: ReturnType<typeof picker.pairRadar>) =>
    pair && [pair.before.takenAt, pair.after.takenAt];

  it('takes the orbit with the fewest days between its two nearest passes', () => {
    const before = [
      at(8, '2024-10-28T18:02:09Z'),
      at(110, '2024-10-20T06:02:19Z'),
      at(8, '2024-10-16T18:02:09Z'),
    ];
    const after = [
      at(110, '2024-11-01T06:02:19Z'), // 12 days
      at(8, '2024-11-03T18:02:09Z'), // 6 days
      at(8, '2024-11-09T18:02:09Z'),
    ];
    expect(times(picker.pairRadar(before, after))).toEqual([
      '2024-10-28T18:02:09Z',
      '2024-11-03T18:02:09Z',
    ]);
  });

  it('takes the earlier pass after the event when two orbits are as many days apart', () => {
    // Twelve days and one second against twelve days less a second.
    const before = [at(8, '2024-10-22T18:02:09Z'), at(110, '2024-10-20T06:02:18Z')];
    const after = [at(8, '2024-11-03T18:02:08Z'), at(110, '2024-11-01T06:02:19Z')];
    expect(times(picker.pairRadar(before, after))).toEqual([
      '2024-10-20T06:02:18Z',
      '2024-11-01T06:02:19Z',
    ]);
  });

  it('finds none when no orbit has a pass on both sides', () => {
    const before = [at(8, '2024-10-22T18:02:09Z')];
    const after = [at(110, '2024-11-01T06:02:19Z')];
    expect(picker.pairRadar(before, after)).toBeUndefined();
    expect(picker.pairRadar(before, [])).toBeUndefined();
    expect(picker.pairRadar([], after)).toBeUndefined();
  });

  it('never pairs passes whose orbit is not known', () => {
    const before = [at(undefined, '2024-10-22T18:02:09Z')];
    const after = [at(undefined, '2024-11-01T06:02:19Z')];
    expect(picker.pairRadar(before, after)).toBeUndefined();
  });
});
