/**
 * @fileoverview Tests of reading parts of GeoTIFF files by byte range: what a file says about itself, which bytes are asked for, and what becomes of a file or an answer that is not right.
 * @module tests/services/earth-search/cog-reader.test
 */

import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type Cog,
  type CogTile,
  openCog,
  type ReadScope,
  readTiles,
} from '@/services/earth-search/cog-reader.js';
import { startCallBudget } from '@/services/shared/call-budget.js';
import { disposeUpstreams } from '@/services/shared/http.js';
import { runToEnd } from '../../helpers/clock.js';
import { type CogContent, cogFile, openFile } from '../../helpers/cog.js';
import { SECOND_FILES } from '../../helpers/earth-search.js';
import { body, FakeNetwork, type Reply, silent, status } from '../../helpers/fake-network.js';

const URL_OF_FILE = 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/x/B04.tif';
const HEAD = 'bytes=0-16383';

/** Upper left corner of tile 30SYJ. */
const VALENCIA = { epsg: 32_630, origin: [699_960, 4_400_040] } as const;

const ctx = createMockContext();
const network = new FakeNetwork();

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
  network.install();
});

afterEach(() => {
  disposeUpstreams();
  vi.useRealTimers();
  network.restore();
});

/** Works with a file on a clock that stands still, because unpacking a tile takes real time. */
async function finish<T>(work: (scope: ReadScope) => Promise<T>): Promise<T> {
  using budget = startCallBudget(new AbortController().signal);
  return await work({ budget, ctx, kind: 'read' });
}

const serve = (file: Uint8Array | Reply) =>
  network.on(SECOND_FILES, typeof file === 'function' ? file : openFile(file));
const open = () => finish((scope) => openCog(URL_OF_FILE, scope));
const rangesSent = () => network.sent.map(({ headers }) => headers.get('Range'));

/** Tiles of a level by their place, and the ranges they were asked for with. */
async function tilesOf(file: Cog, level: number, indices: readonly number[]) {
  network.sent.length = 0;
  const tiles: CogTile[] = [];
  await finish((scope) =>
    readTiles(file, file.levels[level]!, indices, scope, async (tile) => {
      tiles.push(tile);
    }),
  );
  return { ranges: rangesSent(), tiles: tiles.sort((a, b) => a.y - b.y || a.x - b.x) };
}

/** 60 by 60 pixels of 10 m in tiles of 16, with values that tell column, row, and level. */
const SMALL: CogContent = {
  ...VALENCIA,
  levels: 2,
  pixelM: 10,
  sizePx: 60,
  tilePx: 16,
  value: (column, row, level) => 10_000 * level + 100 * row + column,
};

describe('opening a file', () => {
  it('reads its place, resolutions, and kind of values with one request for the first 16 KB', async () => {
    serve(cogFile({ ...SMALL, levels: 3 }));
    const file = await open();
    expect(file).toMatchObject({
      url: URL_OF_FILE,
      bitsPerSample: 16,
      samples: 1,
      ground: {
        eastM: 699_960,
        northM: 4_400_040,
        widthM: 600,
        heightM: 600,
        zone: { number: 30, south: false },
      },
    });
    expect(file.levels.map(({ heightPx, pixelM, widthPx }) => [widthPx, heightPx, pixelM])).toEqual(
      [
        [60, 60, 10],
        [30, 30, 20],
        [15, 15, 40],
      ],
    );
    expect(rangesSent()).toEqual([HEAD]);
  });

  it('gives the pixels of an overview their true size when it is no exact half', async () => {
    // 45 pixels of 10 m are 23 pixels in the overview.
    serve(cogFile({ ...SMALL, sizePx: 45 }));
    const { levels } = await open();
    expect(levels[1]?.widthPx).toBe(23);
    expect(levels[1]?.pixelM).toBeCloseTo(450 / 23, 9);
  });

  it('knows the southern half of a zone, and a color image of 8 bits', async () => {
    serve(cogFile({ ...SMALL, epsg: 32_701, bits: 8, samples: 3, value: () => [1, 2, 3] }));
    expect(await open()).toMatchObject({
      bitsPerSample: 8,
      samples: 3,
      ground: { zone: { number: 1, south: true } },
    });
  });

  it('reads up to 16 resolutions, one after the other', async () => {
    serve(cogFile({ ...SMALL, levels: 16 }));
    const { levels } = await open();
    expect(levels).toHaveLength(16);
    // 60 pixels halve to one after six steps.
    expect(levels.map(({ widthPx }) => widthPx).slice(0, 7)).toEqual([60, 30, 15, 8, 4, 2, 1]);
  });

  it('asks again for directories that lie past the first 16 KB', async () => {
    serve(cogFile({ ...SMALL, padding: { directories: 20_000 } }));
    const file = await open();
    expect(file.levels.map(({ widthPx }) => widthPx)).toEqual([60, 30]);
    expect(rangesSent()[0]).toBe(HEAD);
    expect(rangesSent().length).toBeGreaterThan(1);
  });
});

describe('a file or an answer that is not right', () => {
  const unreadable = {
    message:
      "The image source failed: sentinel-cogs.s3.us-west-2.amazonaws.com holds a file that can't be read.",
    data: {
      reason: 'source_unavailable',
      host: 'sentinel-cogs.s3.us-west-2.amazonaws.com',
    },
  };

  it.each<[string, Uint8Array]>([
    ['is a web page', new TextEncoder().encode('<html>'.padEnd(20_000))],
    ['is empty', new Uint8Array()],
    ['lies in no UTM zone', cogFile({ ...SMALL, epsg: 4326 })],
    ['has a projection next to the UTM zones', cogFile({ ...SMALL, epsg: 32_530 })],
    ['ends inside its first directory', cogFile(SMALL).slice(0, 100)],
  ])('that %s is a source that failed', async (_, file) => {
    serve(file);
    await expect(open()).rejects.toMatchObject(unreadable);
  });

  it('that lists more than 16 images is a source that failed', async () => {
    serve(cogFile({ ...SMALL, levels: 17 }));
    await expect(open()).rejects.toMatchObject(unreadable);
  });

  it('whose last directory names the first as the next is a source that failed', async () => {
    const file = cogFile({ ...SMALL, levels: 2 });
    const view = new DataView(file.buffer);
    // A directory is a count, entries of 12 bytes, and the place of the next directory.
    const nextOf = (directory: number) => directory + 2 + 12 * view.getUint16(directory, true);
    const first = view.getUint32(4, true);
    const second = view.getUint32(nextOf(first), true);
    expect(view.getUint32(nextOf(second), true)).toBe(0);
    view.setUint32(nextOf(second), first, true);
    serve(file);
    await expect(open()).rejects.toMatchObject(unreadable);
  });

  it('that names a tile longer than 4 MB is a source that failed, and the tile is not asked for', async () => {
    const file = cogFile({ ...SMALL, levels: 1, sizePx: 16 });
    // The entry for the lengths of the tiles: tag 325 of type 4 with one value.
    const at = Buffer.from(file).indexOf(Buffer.from([0x45, 1, 4, 0, 1, 0, 0, 0]));
    new DataView(file.buffer).setUint32(at + 8, 4_194_305, true);
    serve(file);
    const opened = await open();
    await expect(tilesOf(opened, 0, [0])).rejects.toMatchObject(unreadable);
    expect(network.sent).toEqual([]);
  });

  it('that holds values of 32 bits is a source that failed', async () => {
    const file = cogFile({ ...SMALL, levels: 1 });
    // The entry for the bits: tag 258 of type 3 with one value.
    const at = Buffer.from(file).indexOf(Buffer.from([2, 1, 3, 0, 1, 0, 0, 0, 16, 0]));
    file[at + 8] = 32;
    serve(file);
    await expect(open()).rejects.toMatchObject(unreadable);
  });

  it('with a tile that is damaged is a source that failed', async () => {
    const file = cogFile({ ...SMALL, levels: 1 });
    file.fill(0, file.length - 20);
    serve(file);
    const opened = await open();
    await expect(tilesOf(opened, 0, [15])).rejects.toMatchObject(unreadable);
  });

  it('with a tile of another size than stated is a source that failed', async () => {
    const content = { ...SMALL, levels: 1, sizePx: 16 };
    const file = cogFile(content);
    const values = Uint16Array.from({ length: 256 }, (_, at) => 100 * (at >> 4) + (at % 16));
    const at = Buffer.from(file).indexOf(deflateSync(new Uint8Array(values.buffer)));
    expect(at).toBeGreaterThan(0);
    file.set(deflateSync(new Uint8Array(100)), at);
    serve(file);
    const opened = await open();
    await expect(tilesOf(opened, 0, [0])).rejects.toMatchObject(unreadable);
  });

  it('with a tile that unpacks to more than its pixels take is given up at that size', async () => {
    const content = { ...SMALL, levels: 1, sizePx: 16 };
    const file = cogFile(content);
    const values = Uint16Array.from({ length: 256 }, (_, at) => 100 * (at >> 4) + (at % 16));
    // 16 by 16 pixels of two bytes take 512 bytes.
    file.set(
      deflateSync(new Uint8Array(513)),
      Buffer.from(file).indexOf(deflateSync(new Uint8Array(values.buffer))),
    );
    serve(file);
    const opened = await open();
    await expect(tilesOf(opened, 0, [0])).rejects.toMatchObject({
      ...unreadable,
      cause: { code: 'ERR_BUFFER_TOO_LARGE' },
    });
  });

  it.each<[string, readonly number[], number, string]>([
    // 2,048 by 2,048 pixels of two bytes take 8 MB.
    ['tiles whose pixels take over 4 MB', [322, 323], 2048, 'pixels'],
    ['tiles packed in another way than deflate or LZW', [259], 7, 'packed'],
  ])('with %s is a source that failed, and no tile is asked for', async (_, tags, value, why) => {
    const file = cogFile({ ...SMALL, levels: 1 });
    const view = new DataView(file.buffer);
    const first = view.getUint32(4, true);
    for (let entry = 0; entry < view.getUint16(first, true); entry++) {
      const at = first + 2 + 12 * entry;
      if (tags.includes(view.getUint16(at, true))) view.setUint16(at + 8, value, true);
    }
    serve(file);
    const opened = await open();
    await expect(tilesOf(opened, 0, [0])).rejects.toMatchObject({
      ...unreadable,
      cause: { message: expect.stringContaining(why) },
    });
    expect(network.sent).toEqual([]);
  });

  it('that ignores the byte range is asked for again, and then a source that failed', async () => {
    serve(body(cogFile(SMALL)));
    const { error } = await runToEnd(open);
    expect(error).toMatchObject({ data: { reason: 'source_unavailable' } });
    expect(rangesSent()).toEqual([HEAD, HEAD, HEAD]);
  });

  it('that does not exist is an image that was not found', async () => {
    serve(status(404));
    await expect(open()).rejects.toMatchObject({ data: { reason: 'image_not_found' } });
  });
});

describe('the tiles of a level', () => {
  it('come with their place in the image and their values', async () => {
    serve(cogFile(SMALL));
    const file = await open();
    // Four tiles to a row. The last one of the second row covers the columns 48 to 59.
    const { tiles } = await tilesOf(file, 0, [0, 7]);
    expect(tiles.map(({ values: _, ...place }) => place)).toEqual([
      { x: 0, y: 0, endX: 16, endY: 16, stridePx: 16 },
      { x: 48, y: 16, endX: 60, endY: 32, stridePx: 16 },
    ]);
    // Column 3 of row 2, and column 50 of row 17.
    expect(tiles[0]?.values[2 * 16 + 3]).toBe(203);
    expect(tiles[1]?.values[1 * 16 + 2]).toBe(1750);
  });

  it('of an overview are those of the overview', async () => {
    serve(cogFile(SMALL));
    const { tiles } = await tilesOf(await open(), 1, [3]);
    expect(tiles).toMatchObject([{ x: 16, y: 16, endX: 30, endY: 30 }]);
    expect(tiles[0]?.values[0]).toBe(11_616);
  });

  it.each([
    ['8 bits and three samples', 8, 3],
    ['16 bits', 16, 1],
  ] as const)('stored as differences come back as they were, with %s', async (_, bits, samples) => {
    const value = (column: number, row: number) =>
      samples === 3 ? [column, 255 - row, (7 * column) % 256] : 4000 - 50 * column + row;
    serve(cogFile({ ...SMALL, bits, isDifferenced: true, levels: 1, samples, value }));
    const { tiles } = await tilesOf(await open(), 0, [5]);
    // Tile 5 starts at column 16 of row 16.
    const at = (3 * 16 + 9) * samples;
    expect([...(tiles[0]?.values.slice(at, at + samples) ?? [])]).toEqual(
      samples === 3 ? [25, 236, 175] : [2769],
    );
  });

  it('that the file leaves empty are skipped, without a request', async () => {
    serve(cogFile({ ...SMALL, isEmpty: (tile) => tile < 8 }));
    const file = await open();
    expect(await tilesOf(file, 0, [0, 5])).toEqual({ ranges: [], tiles: [] });
    const { ranges, tiles } = await tilesOf(file, 0, [5, 9]);
    expect(ranges).toHaveLength(1);
    expect(tiles.map(({ x, y }) => [x, y])).toEqual([[16, 32]]);
  });

  it('are found in a list of tiles that runs past the first 16 KB', async () => {
    // 64 by 64 tiles. Their places and lengths take 32 KB.
    serve(cogFile({ ...SMALL, levels: 1, sizePx: 128, tilePx: 2 }));
    const file = await open();
    const { tiles } = await tilesOf(file, 0, [4095]);
    // The last tile covers the columns and rows 126 and 127.
    expect(tiles).toMatchObject([{ x: 126, y: 126, endX: 128, endY: 128 }]);
    expect([...(tiles[0]?.values ?? [])]).toEqual([12_726, 12_727, 12_826, 12_827]);
  });
});

/** Length of a range such as `bytes=0-9`. */
const lengthOf = (range: string | null) => {
  const [from = 0, to = 0] = (range ?? '').replace('bytes=', '').split('-').map(Number);
  return to - from + 1;
};

describe('the ranges asked for', () => {
  it.each([
    [65_536, 1],
    [65_537, 2],
  ])('for two tiles with %i bytes between them are %i', async (between, expected) => {
    serve(cogFile({ ...SMALL, padding: { between } }));
    const { ranges, tiles } = await tilesOf(await open(), 0, [0, 1]);
    expect(ranges).toHaveLength(expected);
    expect(tiles.map(({ values }) => values[0])).toEqual([0, 16]);
  });

  it('hold as many tiles as fit in 4 MB', async () => {
    // 100 tiles of under 200 bytes, one every 60 KB.
    serve(cogFile({ ...SMALL, levels: 1, padding: { between: 60_000 }, sizePx: 160 }));
    const all = Array.from({ length: 100 }, (_, index) => index);
    const { ranges, tiles } = await tilesOf(await open(), 0, all);
    expect(tiles).toHaveLength(100);
    const [first = 0, ...others] = ranges.map(lengthOf);
    expect(others).toHaveLength(1);
    expect(first).toBeLessThanOrEqual(4_194_304);
    // Another tile would not have fit.
    expect(first).toBeGreaterThan(4_194_304 - 60_200);
  });

  it('give each tile its own values, in whatever order the tiles are named', async () => {
    serve(cogFile(SMALL));
    const { ranges, tiles } = await tilesOf(await open(), 0, [9, 1, 4]);
    expect(ranges).toHaveLength(1);
    // The corners lie at columns and rows (16, 0), (0, 16), and (16, 32).
    expect(tiles.map(({ values }) => values[0])).toEqual([16, 1600, 3216]);
  });
});

describe('a read the caller cancelled', () => {
  const reason = new Error('The client closed the call.');

  it.each([
    ['opening', 0],
    ['reading tiles', 1],
  ])('ends with the reason of the caller while %s', async (_, answered) => {
    const reply = openFile(cogFile(SMALL));
    serve(reply);
    const file = answered ? await open() : undefined;
    serve(silent());
    const caller = new AbortController();
    setTimeout(() => caller.abort(reason), 1000);
    const { error } = await runToEnd<unknown>(async () => {
      using budget = startCallBudget(caller.signal);
      const scope: ReadScope = { budget, ctx, kind: 'read' };
      return file
        ? await readTiles(file, file.levels[0]!, [0], scope, async () => {})
        : await openCog(URL_OF_FILE, scope);
    });
    expect(error).toBe(reason);
    expect(network.sent.at(-1)?.signal?.aborted).toBe(true);
  });
});

describe('a recorded file, the class layer of tile 30SYJ on 2024-10-26', () => {
  // The first 16 KB as the server sent them. They hold the directories and two of the four tiles of the coarsest overview.
  const recorded = new Uint8Array(
    readFileSync(new URL('../../fixtures/earth-search/scl-head.bin', import.meta.url)),
  );

  it('has the resolutions and the place of a Sentinel-2 tile', async () => {
    serve(recorded);
    const file = await open();
    expect(file.levels.map(({ widthPx }) => widthPx)).toEqual([5490, 2745, 1373, 687, 344]);
    expect(file.levels.map(({ pixelM }) => Math.round(pixelM))).toEqual([20, 40, 80, 160, 319]);
    expect(file).toMatchObject({
      bitsPerSample: 8,
      samples: 1,
      ground: {
        eastM: 699_960,
        northM: 4_400_040,
        widthM: 109_800,
        zone: { number: 30, south: false },
      },
    });
    expect(rangesSent()).toEqual([HEAD]);
  });

  it('gives the classes that zlib and a running sum give for the same tile', async () => {
    serve(recorded);
    const { tiles } = await tilesOf(await open(), 4, [0]);
    const counts = Array<number>(12).fill(0);
    for (const code of tiles[0]?.values ?? []) counts[code] = (counts[code] ?? 0) + 1;
    // Counted once with Python's zlib module: vegetation (4) and bare ground (5) on land, water (6) at sea, and a few clouds.
    expect(counts).toEqual([0, 0, 77, 718, 10_714, 15_677, 30_951, 1, 2425, 2638, 2335, 0]);
  });
});
