/**
 * @fileoverview Tests of the pixel service from the request to the figures and pictures. The crop services, the Earth Search catalog, and its open files are fakes of `fetch`; everything between is the server's own code.
 * @module tests/services/pixels/pixel-service.test
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupPasses } from '@/services/catalog/pass-grouping.js';
import { EarthSearchProvider } from '@/services/earth-search/earth-search-provider.js';
import { pictureGrid } from '@/services/geo/grid.js';
import { CropPixelService } from '@/services/pixels/pixel-service.js';
import { SOURCES } from '@/services/reference/reference-tables.js';
import { type Services, setServices } from '@/services/registry.js';
import { type CallBudget, startCallBudget } from '@/services/shared/call-budget.js';
import { disposeUpstreams } from '@/services/shared/http.js';
import type {
  AreaCheck,
  Bbox,
  LayerName,
  Pass,
  ResolvedArea,
  SceneSource,
  View,
} from '@/services/types.js';
import { areaOf } from '../../helpers/areas.js';
import { type Item, type RecordedItem, recordedItem, recordsFrom } from '../../helpers/catalog.js';
import { settle } from '../../helpers/clock.js';
import { cogFile, openFile } from '../../helpers/cog.js';
import { EARTH_SEARCH, earthItem, earthSearchOf, FIRST_FILES } from '../../helpers/earth-search.js';
import { failureOf } from '../../helpers/failure.js';
import { body, FakeNetwork, held, type Reply, silent, status } from '../../helpers/fake-network.js';
import { runWithFiles } from '../../helpers/file-clock.js';
import { useFreshClock } from '../../helpers/fresh-clock.js';
import { decodeJpeg, pixelAt } from '../../helpers/jpeg.js';
import { npyFile } from '../../helpers/npy.js';
import {
  cropIn,
  type Ground,
  HOT_CROPS,
  PICTURE,
  PLANETARY_CROPS,
  renderer,
} from '../../helpers/renderer.js';

/** Around Paiporta, Spain. A check reads it on 256 by 256 cells, 128 on each side of the middle. */
const BOX: Bbox = [-0.43, 39.41, -0.4, 39.433];
const MIDDLE = -0.415;
const AREA = areaOf(BOX, { widthKm: 2.56, heightKm: 2.56 });

const ctx = createMockContext();
const network = new FakeNetwork();
let pixels: CropPixelService;

beforeEach(() => {
  useFreshClock('2026-12-23T12:00:00Z');
  network.install();
  setServices({ fallback: new EarthSearchProvider() } as unknown as Services);
  pixels = new CropPixelService();
});

afterEach(() => {
  disposeUpstreams();
  vi.useRealTimers();
  network.restore();
});

async function finish<T>(work: (budget: CallBudget) => Promise<T>): Promise<T> {
  const { error, value } = await runWithFiles(async () => {
    using budget = startCallBudget(new AbortController().signal);
    return await work(budget);
  });
  if (error !== undefined) throw error;
  return value as T;
}

/** The pass of some items, laid over the area. */
function passOf(source: SceneSource, items: Item[], area = AREA): Pass {
  const [pass] = groupPasses(recordsFrom(items), source, SOURCES[source].catalog, area);
  if (!pass) throw new Error('The items give no pass.');
  return pass;
}
const over = (name: RecordedItem, changes: Partial<Item> = {}): Item =>
  recordedItem(name, { bbox: [...BOX], geometry: undefined, ...changes });

const check = (pass: Pass, area: ResolvedArea = AREA) =>
  finish((budget) => pixels.check(pass, area, budget, ctx));

/** What a check knew, for reads that come after it. */
const checked = (pass: Pass): AreaCheck => ({ covers: 100, suppliers: pass.records });

const isWest = (longitude: number) => longitude < MIDDLE;
const cuts = (ground: Ground) => network.on(PLANETARY_CROPS, renderer(ground));
const sentinel2 = () => passOf('sentinel-2', [over('sentinel2Tile30')]);

/** Answers every crop with a file of one type and number of bands, the same value everywhere. */
const filesOf =
  (
    Values: typeof Uint8Array | typeof Uint16Array | typeof Float32Array,
    bands: number,
    value: number,
  ): Reply =>
  (request) => {
    const { height, width } = cropIn(request);
    const values = new Values((bands + 1) * height * width).fill(value);
    return body(npyFile(values, [bands + 1, height, width]))(request);
  };

/** One pixel of Planet's mask, by the band that is set. */
const planetMask = (band: number) => Array.from({ length: 8 }, (_, index) => +(index + 1 === band));

describe('a check', () => {
  it('counts the classes of Sentinel-2', async () => {
    cuts((_, longitude) => (isWest(longitude) ? 9 : 4));
    const pass = sentinel2();
    expect(await check(pass)).toEqual({
      covers: 100,
      cloud: 50,
      haze: 0,
      shadow: 0,
      clear: 50,
      suppliers: pass.records,
    });
    expect(network.sent.map(cropIn)).toMatchObject([{ assets: ['SCL'], width: 256, height: 256 }]);
  });

  it('boxes the covered part of a pass that ends in the area', async () => {
    cuts((_, longitude) => (isWest(longitude) ? undefined : 4));
    expect(await check(sentinel2())).toMatchObject({
      covers: 50,
      coversBbox: [expect.closeTo(MIDDLE, 9), 39.41, -0.4, 39.433],
      clear: 100,
    });
  });

  it('counts the quality bits of Landsat', async () => {
    // Values the USGS lists for its quality band: 22280 is cloud, 21952 water, 1 fill.
    cuts((_, longitude, latitude) => {
      if (isWest(longitude)) return 22_280;
      return latitude > 39.4215 ? 21_952 : 1;
    });
    expect(await check(passOf('landsat', [over('landsat')]))).toMatchObject({
      covers: 75,
      cloud: expect.closeTo(200 / 3, 9),
      clear: expect.closeTo(100 / 3, 9),
    });
  });

  it('counts the cover of radar from VV, and knows no cloud', async () => {
    cuts((_, longitude) => (isWest(longitude) ? 0.1 : undefined));
    const found = await check(passOf('sentinel-1', [over('sentinel1')]));
    expect(found).toMatchObject({ covers: 50 });
    expect(found).not.toHaveProperty('cloud');
    expect(network.sent.map((request) => cropIn(request).assets)).toEqual([['vv']]);
  });

  it('counts the cover of a release from its picture', async () => {
    network.on(
      HOT_CROPS,
      renderer(() => [90, 90, 90]),
    );
    const pass = passOf('maxar', [over('maxar')]);
    expect(await check(pass)).toEqual({ covers: 100, suppliers: pass.records });
  });

  it.each(['vantor', 'drone'] as const)(
    'leaves the black border of %s out, noise of its compression included',
    async (name) => {
      network.on(
        HOT_CROPS,
        renderer((_, longitude) => (isWest(longitude) ? [4, 0, 3] : [5, 2, 0])),
      );
      const source = name === 'drone' ? 'openaerialmap' : name;
      expect(await check(passOf(source, [over(name)]))).toMatchObject({
        covers: 50,
        coversBbox: [expect.closeTo(MIDDLE, 9), 39.41, -0.4, 39.433],
      });
    },
  );

  it.each([
    ['maxar', 'maxar'],
    ['planet', 'planetNorth'],
  ] as const)(
    'of %s counts ground in black shade, because its files tell what they cover',
    async (source, name) => {
      network.on(
        HOT_CROPS,
        renderer((_, longitude) => (isWest(longitude) ? [0, 0, 0] : undefined)),
      );
      expect(await check(passOf(source, [over(name)]))).toMatchObject({ covers: 50 });
    },
  );

  it('counts a gray picture, which has one band', async () => {
    network.on(HOT_CROPS, filesOf(Uint8Array, 1, 90));
    expect(await check(passOf('maxar', [over('maxar')]))).toMatchObject({ covers: 100 });
  });

  it.each([
    ['16-bit values', filesOf(Uint16Array, 3, 900)],
    ['decimal numbers', filesOf(Float32Array, 3, 0.2)],
    ['five bands', filesOf(Uint8Array, 5, 90)],
  ])('of an upload with %s says at once that there is no picture', async (_, reply) => {
    network.on(HOT_CROPS, reply);
    const error = await failureOf(() => check(passOf('openaerialmap', [over('drone')])));
    expect(error.data?.reason).toBe('image_not_found');
    expect(network.sent).toHaveLength(1);
  });

  it('takes the cover of Planet from the picture and the cloud from the mask', async () => {
    network.on(
      HOT_CROPS,
      renderer(({ asset }, longitude) => {
        if (asset === 'visual') return [90, 90, 90];
        return planetMask(isWest(longitude) ? 6 : 1);
      }),
    );
    expect(await check(passOf('planet', [over('planetSouth')]))).toMatchObject({
      covers: 100,
      cloud: 50,
      clear: 50,
    });
  });

  it('of a Planet strip with a scene that lacks the mask knows no cloud', async () => {
    network.on(
      HOT_CROPS,
      renderer(() => [90, 90, 90]),
    );
    const found = await check(passOf('planet', [over('planetSouth'), over('planetNorth')]));
    expect(found.covers).toBe(100);
    expect(found).not.toHaveProperty('cloud');
    expect(network.sent.map((request) => cropIn(request).assets)).toEqual([['visual'], ['visual']]);
  });

  it('names the records that supply pixels, in the order of their tiles', async () => {
    const pass = passOf('sentinel-2', [over('sentinel2Tile31'), over('sentinel2Tile30')]);
    const suppliersOf = async (ground: Ground) => {
      cuts(ground);
      pixels = new CropPixelService();
      return (await check(pass)).suppliers;
    };
    expect((await suppliersOf(() => 4)).map(({ tile }) => tile)).toEqual(['30SYJ']);
    const halves: Ground = ({ item }, longitude) =>
      isWest(longitude) === item.includes('30SYJ') ? 4 : undefined;
    expect((await suppliersOf(halves)).map(({ tile }) => tile)).toEqual(['30SYJ', '31SBD']);
  });

  it('counts a geometry, and still names records outside it, because pictures show the box', async () => {
    const west: ResolvedArea = {
      ...AREA,
      geometry: [
        [
          [-0.43, 39.41],
          [MIDDLE, 39.41],
          [MIDDLE, 39.433],
          [-0.43, 39.433],
          [-0.43, 39.41],
        ],
      ],
    };
    cuts(({ item }, longitude) => {
      if (isWest(longitude)) return item.includes('30SYJ') ? 9 : undefined;
      return item.includes('31SBD') ? 4 : undefined;
    });
    const pass = passOf('sentinel-2', [over('sentinel2Tile30'), over('sentinel2Tile31')]);
    const found = await check(pass, west);
    expect(found).toMatchObject({ covers: 100, cloud: 100, clear: 0 });
    expect(found.suppliers).toHaveLength(2);
  });

  it('is kept for a pass and an area, also while the service is down', async () => {
    cuts(() => 4);
    const pass = sentinel2();
    const first = await check(pass);
    network.on(PLANETARY_CROPS, status(503));
    expect(await check(pass)).toEqual(first);
    expect(network.sent).toHaveLength(1);
  });

  it('is made again when the records it names are more than the cache holds', async () => {
    cuts(() => 4);
    const [record] = sentinel2().records;
    const corner = record?.footprint[0]?.[0];
    if (!record || !corner) throw new Error('The recorded item has an outline.');
    // With each 30 positions counted as a record, one more than the 20,000 kept.
    const footprint = [Array.from({ length: 600_000 }, () => corner)];
    const pass = { ...sentinel2(), records: [{ ...record, footprint }] };
    await check(pass);
    await check(pass);
    expect(network.sent).toHaveLength(2);
  });

  it('that is held is used while Sentinel-2 is sent to Earth Search', async () => {
    cuts(() => 4);
    const pass = sentinel2();
    const first = await check(pass);
    network.on(PLANETARY_CROPS, status(503));
    network.on(EARTH_SEARCH, status(503));
    await failureOf(() =>
      check(passOf('sentinel-2', [over('sentinel2Tile30'), over('sentinel2Tile31')])),
    );
    const asked = network.sent.length;
    expect(await check(pass)).toEqual(first);
    expect(network.sent).toHaveLength(asked);
  });

  it('of Planet covers ground that the mask leaves out and the picture shows', async () => {
    // The mask puts the western 4% outside the scene.
    network.on(
      HOT_CROPS,
      renderer(({ asset }, longitude) => {
        if (asset === 'visual') return [90, 90, 90];
        return planetMask(longitude < -0.4288 ? 8 : 1);
      }),
    );
    expect(await check(passOf('planet', [over('planetSouth')]))).toMatchObject({
      covers: 100,
      clear: 100,
    });
  });

  it('is made again when the pass gains a tile', async () => {
    cuts(() => 4);
    await check(sentinel2());
    await check(passOf('sentinel-2', [over('sentinel2Tile30'), over('sentinel2Tile31')]));
    expect(network.sent).toHaveLength(3);
  });
});

describe('damage', () => {
  const isDamaged = (red: Ground, scl: Ground = () => 4, area = AREA) => {
    cuts((file, ...place) => (file.asset === 'SCL' ? scl : red)(file, ...place));
    const pass = sentinel2();
    return finish((budget) => pixels.isDamaged(pass, checked(pass), area, budget, ctx));
  };

  it.each([
    ['0', 0],
    ['the offset', 1000],
  ])('is a red band of %s on all clear ground', async (_, stored) => {
    expect(await isDamaged(() => stored)).toBe(true);
    expect(network.sent.map(cropIn)).toMatchObject([
      { assets: ['SCL', 'B04'], width: 64, height: 64 },
    ]);
  });

  it('is not dark ground with values under the offset', async () => {
    expect(await isDamaged(() => 900)).toBe(false);
  });

  it('is not a pass with values on any clear ground', async () => {
    expect(await isDamaged((_, longitude) => (longitude > -0.4005 ? 1400 : 1000))).toBe(false);
  });

  it('is judged on clear ground alone', async () => {
    const cloudWest: Ground = (_, longitude) => (isWest(longitude) ? 9 : 4);
    expect(await isDamaged((_, longitude) => (isWest(longitude) ? 5000 : 1000), cloudWest)).toBe(
      true,
    );
  });

  it('is not assumed without any clear ground', async () => {
    expect(
      await isDamaged(
        () => 1000,
        () => 9,
      ),
    ).toBe(false);
  });

  it('is judged inside the geometry of the area alone', async () => {
    const west: ResolvedArea = {
      ...AREA,
      geometry: [
        [
          [-0.43, 39.41],
          [MIDDLE, 39.41],
          [MIDDLE, 39.433],
          [-0.43, 39.433],
          [-0.43, 39.41],
        ],
      ],
    };
    const emptyWest: Ground = (_, longitude) => (isWest(longitude) ? 1000 : 1400);
    expect(await isDamaged(emptyWest, () => 4, west)).toBe(true);
    expect(await isDamaged(emptyWest)).toBe(false);
  });

  describe('once looked for', () => {
    const askAbout = (pass: Pass, area = AREA) =>
      finish((budget) => pixels.isDamaged(pass, checked(pass), area, budget, ctx));

    it.each([
      ['damaged', 1000, true],
      ['sound', 1400, false],
    ])(
      'is known for a day when the pass is %s, also while the service is down',
      async (_, red, expected) => {
        expect(await isDamaged(() => red)).toBe(expected);
        network.on(PLANETARY_CROPS, status(503));
        network.on(EARTH_SEARCH, status(503));
        expect(await askAbout(sentinel2())).toBe(expected);
        expect(network.sent).toHaveLength(1);

        vi.setSystemTime(Date.now() + 25 * 3_600_000);
        await isDamaged(() => red);
        expect(network.sent).toHaveLength(2);
      },
    );

    it('is looked for again over another box, and when the pass gains a tile', async () => {
      // Values in the east alone: the whole box is sound, and its western part is not.
      expect(await isDamaged((_, longitude) => (isWest(longitude) ? 1000 : 1400))).toBe(false);
      const west = areaOf([-0.43, 39.41, -0.42, 39.433], { widthKm: 0.86, heightKm: 2.56 });
      expect(await askAbout(sentinel2(), west)).toBe(true);
      expect(network.sent).toHaveLength(2);
      await askAbout(passOf('sentinel-2', [over('sentinel2Tile30'), over('sentinel2Tile31')]));
      expect(network.sent.length).toBeGreaterThan(2);
    });

    it('is shared by calls that ask together, and one that leaves does not end it for the other', async () => {
      const { answer, reply } = held(renderer((file) => (file.asset === 'SCL' ? 4 : 1000)));
      network.on(PLANETARY_CROPS, reply);
      const pass = sentinel2();
      const client = new AbortController();
      const other = new AbortController();
      using leaving = startCallBudget(client.signal);
      using staying = startCallBudget(other.signal);
      const ask = (budget: CallBudget, { signal }: AbortController) =>
        pixels.isDamaged(pass, checked(pass), AREA, budget, createMockContext({ signal }));
      const left = ask(leaving, client);
      const kept = ask(staying, other);
      const failure = expect(left).rejects.toThrow('gone');
      await settle();
      client.abort(new Error('gone'));
      await failure;
      answer();
      await vi.runAllTimersAsync();
      expect(await kept).toBe(true);
      expect(network.sent).toHaveLength(1);
    });

    it('keeps nothing of a search that failed or was left', async () => {
      const pass = sentinel2();
      network.on(PLANETARY_CROPS, status(404));
      expect((await failureOf(() => askAbout(pass))).data?.reason).toBe('image_not_found');
      network.on(PLANETARY_CROPS, silent());
      const client = new AbortController();
      using budget = startCallBudget(client.signal);
      const left = expect(pixels.isDamaged(pass, checked(pass), AREA, budget, ctx)).rejects.toThrow(
        'gone',
      );
      await settle();
      client.abort(new Error('gone'));
      await left;
      expect(await isDamaged(() => 1000)).toBe(true);
    });
  });

  it('of other sources is never looked for', async () => {
    const pass = passOf('landsat', [over('landsat')]);
    const found = await finish((budget) =>
      pixels.isDamaged(pass, checked(pass), AREA, budget, ctx),
    );
    expect(found).toBe(false);
    expect(network.sent).toEqual([]);
  });
});

/** Cells of 40 m. */
const GRID = pictureGrid(AREA, 64, 10);

const readLayers = (pass: Pass, ...layers: LayerName[]) =>
  finish((budget) => pixels.readLayers(pass, checked(pass), GRID, layers, budget, ctx));
async function render(pass: Pass, view: Exclude<View, 'temperature'> = 'natural', grid = GRID) {
  const image = await finish((budget) =>
    pixels.render(pass, checked(pass), grid, view, budget, ctx),
  );
  if (!('jpeg' in image)) throw new Error(`Expected a JPEG for ${view}.`);
  return image;
}

describe('values', () => {
  it('come without the offset of their record, held at 0', async () => {
    cuts((_, longitude) => (isWest(longitude) ? 1500 : 900));
    const { bands, servedBy, valid } = await readLayers(sentinel2(), 'red');
    expect([bands[0]?.[0], bands[0]?.[63]]).toEqual([500, 0]);
    expect(valid.every((value) => value === 1)).toBe(true);
    expect(servedBy).toBeUndefined();
  });
});

describe('a picture', () => {
  it('of one file comes as the service renders it', async () => {
    cuts(() => undefined);
    const picture = await render(sentinel2());
    expect(picture.jpeg).toEqual(PICTURE);
    expect(picture.sourceUrls).toEqual([network.sent[0]?.url.href]);
    expect(network.sent.map((request) => cropIn(request).format)).toEqual(['jpg']);
  });

  it('is kept for a quarter of an hour, for the call that goes on from it', async () => {
    cuts(() => undefined);
    const first = await render(sentinel2());
    network.on(PLANETARY_CROPS, status(503));
    expect(await render(sentinel2())).toEqual(first);
    expect(network.sent).toHaveLength(1);
    cuts(() => undefined);
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    await render(sentinel2());
    expect(network.sent).toHaveLength(2);
  });

  it('of another view, size, or tile is made anew', async () => {
    cuts(() => 1500);
    await render(sentinel2());
    await render(sentinel2(), 'infrared');
    await render(sentinel2(), 'natural', pictureGrid(AREA, 128, 10));
    await render(passOf('sentinel-2', [over('sentinel2Tile31')]));
    expect(network.sent).toHaveLength(4);
    expect(new Set(network.sent.map(({ url }) => url.href)).size).toBe(4);
  });

  it('of several items from HOT merges their pixels and links to each picture', async () => {
    network.on(
      HOT_CROPS,
      renderer(({ item }, longitude) =>
        item.includes('073121') ? (isWest(longitude) ? [200, 40, 40] : undefined) : [40, 40, 200],
      ),
    );
    const picture = await render(passOf('planet', [over('planetSouth'), over('planetNorth')]));
    const decoded = decodeJpeg(picture.jpeg);
    expect(pixelAt(decoded, 8, 32)[0]).toBeGreaterThan(180);
    expect(pixelAt(decoded, 56, 32)[2]).toBeGreaterThan(180);
    expect(network.sent.flatMap((request) => cropIn(request).items)).toEqual([
      '20261218_073121_81_25a8',
      '20261218_073124_18_25a8',
    ]);
    expect(picture.sourceUrls).toEqual(
      network.sent.map(({ url }) => url.href.replace('.npy?', '.jpg?')),
    );
  });

  it('of two tiles is merged here, and names the picture of each tile', async () => {
    cuts(({ item }, longitude) => {
      if (item.includes('30SYJ')) return isWest(longitude) ? [200, 40, 40] : undefined;
      return [40, 40, 200];
    });
    const { jpeg, sourceUrls } = await render(
      passOf('sentinel-2', [over('sentinel2Tile31'), over('sentinel2Tile30')]),
    );
    const picture = decodeJpeg(jpeg);
    expect([picture.width, picture.height]).toEqual([64, 64]);
    const near = (color: number[]) => color.map((value) => expect.closeTo(value, -1));
    expect(pixelAt(picture, 8, 32)).toEqual(near([200, 40, 40]));
    expect(pixelAt(picture, 56, 32)).toEqual(near([40, 40, 200]));
    expect(sourceUrls.map((url) => /item=\w+_T(\w{5})/.exec(url)?.[1])).toEqual(['30SYJ', '31SBD']);
    expect(sourceUrls.every((url) => new URL(url).pathname.endsWith('/64x64.jpg'))).toBe(true);
  });

  it('across the 180° meridian is merged here, from every source', async () => {
    const box: Bbox = [179.99, -16.82, -179.99, -16.8];
    const taveuni = areaOf(box, { widthKm: 2.13, heightKm: 2.21 });
    const upload = recordedItem('drone', {
      bbox: [179.9, -16.9, 180.1, -16.7],
      geometry: undefined,
    });
    network.on(
      HOT_CROPS,
      renderer((_, longitude) => (longitude > 0 ? [250, 250, 250] : [5, 5, 5])),
    );
    const grid = pictureGrid(taveuni, 64, 10);
    const { jpeg, sourceUrls } = await render(
      passOf('openaerialmap', [upload], taveuni),
      'natural',
      grid,
    );
    const picture = decodeJpeg(jpeg);
    expect(pixelAt(picture, 4, 32)[0]).toBeGreaterThan(240);
    expect(pixelAt(picture, picture.width - 4, 32)[0]).toBeLessThan(15);
    expect(network.sent.map((request) => cropIn(request).format)).toEqual(['npy', 'npy']);
    expect(sourceUrls).toHaveLength(2);
  });

  it('across the 180° meridian is black on the side its image does not reach', async () => {
    const box: Bbox = [179.99, -16.82, -179.99, -16.8];
    const taveuni = areaOf(box, { widthKm: 2.13, heightKm: 2.21 });
    const upload = recordedItem('drone', { bbox: [179.9, -16.9, 180, -16.7], geometry: undefined });
    network.on(
      HOT_CROPS,
      renderer(() => [250, 250, 250]),
    );
    const { jpeg } = await render(
      passOf('openaerialmap', [upload], taveuni),
      'natural',
      pictureGrid(taveuni, 64, 10),
    );
    const picture = decodeJpeg(jpeg);
    expect(pixelAt(picture, 4, 32)[0]).toBeGreaterThan(240);
    expect(pixelAt(picture, picture.width - 4, 32)[0]).toBeLessThan(15);
  });

  it('of one band is gray where it is merged here', async () => {
    const box: Bbox = [179.99, -16.82, -179.99, -16.8];
    const taveuni = areaOf(box, { widthKm: 2.13, heightKm: 2.21 });
    const upload = recordedItem('drone', {
      bbox: [179.9, -16.9, 180.1, -16.7],
      geometry: undefined,
    });
    network.on(HOT_CROPS, filesOf(Uint8Array, 1, 120));
    const { jpeg } = await render(
      passOf('openaerialmap', [upload], taveuni),
      'natural',
      pictureGrid(taveuni, 64, 10),
    );
    const [red = 0, green, blue] = pixelAt(decodeJpeg(jpeg), 32, 32);
    expect(Math.abs(red - 120)).toBeLessThan(3);
    expect([green, blue]).toEqual([red, red]);
  });

  it('of ground without an image is black', async () => {
    network.on(HOT_CROPS, status(204));
    const { jpeg } = await render(passOf('maxar', [over('maxar')]));
    expect(pixelAt(decodeJpeg(jpeg), 32, 32)).toEqual([0, 0, 0]);
  });

  it('that does not exist is a failure of its own', async () => {
    network.on(HOT_CROPS, status(404));
    const error = await failureOf(() => render(passOf('maxar', [over('maxar')])));
    expect(error.data?.reason).toBe('image_not_found');
  });
});

describe('Sentinel-2 while Planetary Computer is down', () => {
  const ID = 'S2A_MSIL2A_20241026T105131_R051_T30SYJ_20241026T150453';
  const pass = () => passOf('sentinel-2', [over('sentinel2Tile30', { id: ID })]);

  /** Serves every file of the tile with one value on all pixels. */
  const files = (values: Record<string, number | number[]>): Reply => {
    // 10 km around the area, in the zone of the tile.
    const cog = (value: number | number[], bits: 8 | 16) =>
      cogFile({
        bits,
        epsg: 32_630,
        origin: [718_000, 4_372_000],
        pixelM: 40,
        samples: typeof value === 'number' ? 1 : value.length,
        sizePx: 256,
        tilePx: 128,
        value: () => value,
      });
    return (request) => {
      const name = /(\w+)\.tif$/.exec(request.url.pathname)?.[1] ?? '';
      const value = values[name];
      if (value === undefined) return status(404)(request);
      return openFile(cog(value, name === 'SCL' || name === 'TCI' ? 8 : 16))(request);
    };
  };

  beforeEach(() => {
    network.on(PLANETARY_CROPS, status(503));
    network.on(EARTH_SEARCH, earthSearchOf(earthItem('firstCollection')));
  });

  it('is checked from the open files', async () => {
    network.on(FIRST_FILES, files({ SCL: 9 }));
    const found = await check(pass());
    expect(found).toMatchObject({ covers: 100, cloud: 100, clear: 0 });
    expect(found.suppliers.map(({ id }) => id)).toEqual(['S2A_T30SYJ_20241026T105409_L2A']);
  });

  it('is read from there without its offset, and says so', async () => {
    network.on(FIRST_FILES, files({ B04: 1500 }));
    const { bands, servedBy } = await readLayers(pass(), 'red');
    expect(bands[0]?.every((value) => value === 500)).toBe(true);
    expect(servedBy).toBe('earth_search');
  });

  it('is painted from there, and names the files', async () => {
    network.on(FIRST_FILES, files({ TCI: [200, 40, 40] }));
    const { jpeg, sourceUrls } = await render(pass());
    expect(pixelAt(decodeJpeg(jpeg), 32, 32)[0]).toBeGreaterThan(190);
    expect(sourceUrls).toEqual([
      'https://e84-earth-search-sentinel-data.s3.us-west-2.amazonaws.com/sentinel-2-c1-l2a/30/S/YJ/2024/10/S2A_T30SYJ_20241026T105409_L2A/TCI.tif',
    ]);
  });

  it.each([
    [0, true],
    [900, false],
  ])('with a red band of %i there is damaged: %s', async (B04, expected) => {
    network.on(FIRST_FILES, files({ SCL: 4, B04 }));
    const damaged = await finish((budget) =>
      pixels.isDamaged(pass(), checked(pass()), AREA, budget, ctx),
    );
    expect(damaged).toBe(expected);
  });

  it('with a sound copy there does not speak for the files of Planetary Computer', async () => {
    network.on(FIRST_FILES, files({ SCL: 4, B04: 1500 }));
    const ask = () =>
      finish((budget) => pixels.isDamaged(pass(), checked(pass()), AREA, budget, ctx));
    expect(await ask()).toBe(false);
    const readFromCopy = network.sentTo(FIRST_FILES).length;
    expect(await ask()).toBe(false);
    // The copy was judged once.
    expect(network.sentTo(FIRST_FILES)).toHaveLength(readFromCopy);

    // After a minute the crop service is asked again, and its own file is damaged.
    await vi.advanceTimersByTimeAsync(61_000);
    cuts(({ asset }) => (asset === 'SCL' ? 4 : 1000));
    expect(await ask()).toBe(true);
  });

  it('stays with Earth Search for records that come from there, without asking the crop service', async () => {
    network.on(FIRST_FILES, files({ SCL: 4, B04: 1500 }));
    const { suppliers } = await check(pass());
    await vi.advanceTimersByTimeAsync(61_000);
    const asked = network.sentTo(PLANETARY_CROPS).length;
    await finish((budget) =>
      pixels.readLayers(pass(), { covers: 100, suppliers }, GRID, ['red'], budget, ctx),
    );
    expect(network.sentTo(PLANETARY_CROPS)).toHaveLength(asked);
  });

  it('fails when Earth Search lacks one of its tiles, because that ground would turn black', async () => {
    const other = ID.replace('T30SYJ', 'T31SBD');
    const both = passOf('sentinel-2', [
      over('sentinel2Tile30', { id: ID }),
      over('sentinel2Tile31', { id: other }),
    ]);
    const error = await failureOf(() => check(both));
    expect(error.data?.reason).toBe('source_unavailable');
    expect(error.message).toBe(
      'Planetary Computer did not answer, and Earth Search does not hold all of sentinel-2/S2A_20241026T105131_R051.',
    );
  });

  it('is never tried for other sources', async () => {
    const error = await failureOf(() => check(passOf('landsat', [over('landsat')])));
    expect(error.data?.reason).toBe('source_unavailable');
    expect(network.sentTo(EARTH_SEARCH)).toEqual([]);
  });
});
