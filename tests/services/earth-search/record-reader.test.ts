/**
 * @fileoverview Tests of reading one Sentinel-2 record onto a grid: which resolution is taken, and which pixel each cell gets.
 * @module tests/services/earth-search/record-reader.test
 */

import { setImmediate as turnOfTheLoop } from 'node:timers/promises';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { giveWay, type Piece, readRecord } from '@/services/earth-search/record-reader.js';
import { type UtmZone, utmForward } from '@/services/earth-search/utm.js';
import type { Grid } from '@/services/geo/grid.js';
import { startCallBudget } from '@/services/shared/call-budget.js';
import { disposeUpstreams } from '@/services/shared/http.js';
import type { CatalogRecord, LayerName } from '@/services/types.js';
import { recordedItem, recordFrom } from '../../helpers/catalog.js';
import { type CogContent, cogFile, openFile } from '../../helpers/cog.js';
import { SECOND_FILES } from '../../helpers/earth-search.js';
import { FakeNetwork, status } from '../../helpers/fake-network.js';
import { gridAt } from '../../helpers/grids.js';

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

const FOLDER = 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/x';

/** A record whose files lie in one folder. */
const RECORD: CatalogRecord = {
  ...recordFrom(recordedItem('sentinel2Tile30')),
  assets: new Map(
    ['B04', 'B08', 'SCL'].map((name) => [name, { url: `${FOLDER}/${name}.tif` }]),
  ).set('visual', { url: `${FOLDER}/TCI.tif` }),
};

/** Serves files by their name. */
function serve(files: Record<string, CogContent>): void {
  const written = new Map(
    Object.entries(files).map(([name, content]) => [name, openFile(cogFile(content))]),
  );
  network.on(SECOND_FILES, (request) => {
    const name = /(\w+)\.tif$/.exec(request.url.pathname)?.[1] ?? '';
    return (written.get(name) ?? status(404))(request);
  });
}

/** Reads on a clock that stands still, because unpacking a tile takes real time. */
async function read(grid: Grid, ...layers: LayerName[]): Promise<Piece[]> {
  using budget = startCallBudget(new AbortController().signal);
  return await readRecord(RECORD, grid, layers, { budget, ctx, kind: 'read' });
}

/** Around 40° north and 80° west, which the US National Geodetic Survey puts at 585,360.462 m east and 4,428,236.065 m north in zone 17. */
const PENNSYLVANIA: CogContent = {
  epsg: 32_617,
  origin: [585_000, 4_428_500],
  pixelM: 10,
  sizePx: 100,
  tilePx: 32,
  // Never 0, which stands for no data.
  value: (column, row) => 1 + 200 * row + column,
};

/** A grid of an odd number of cells whose middle one is centered on a place. */
function gridAround(
  [longitude, latitude]: readonly [number, number],
  cells: number,
  cellM: number,
) {
  const half = cells / 2;
  const [, , east, north] = gridAt([longitude, latitude], [half, half], {
    eastM: cellM,
    southM: cellM,
  }).bbox;
  const bbox = [2 * longitude - east, 2 * latitude - north, east, north] as const;
  const grid: Grid = {
    bbox,
    width: cells,
    height: cells,
    pixelM: cellM,
    parts: [{ bbox, column: 0, width: cells }],
  };
  return grid;
}

/** Value of a grid cell in a piece. `undefined` outside it. */
function cellOf({ bands, column, height, row, width }: Piece, x: number, y: number, band = 0) {
  const [left, top] = [x - column, y - row];
  if (left < 0 || top < 0 || left >= width || top >= height) return;
  return bands[band]?.[top * width + left];
}

describe('the resolution taken', () => {
  it.each([
    [5, 'the full image, because there is nothing finer', 1],
    [10, 'the full image', 1],
    [19.7, 'the full image, because the overview of 20 m is coarser than a cell', 1],
    [19.9, 'the overview of 20 m, which is coarser by half a percent only', 2],
    [20, 'the overview of 20 m', 2],
    [39, 'the overview of 20 m', 2],
    [40, 'the overview of 40 m', 3],
    [500, 'the overview of 80 m, the coarsest there is', 4],
  ])('for cells of %f m is %s', async (cellM, _, expected) => {
    serve({
      B04: { ...PENNSYLVANIA, levels: 4, sizePx: 64, value: (_column, _row, level) => level + 1 },
    });
    const [piece] = await read(gridAround([-80, 40], 1, cellM), 'red');
    expect(piece?.bands[0]?.[0]).toBe(expected);
  });

  it('is chosen for each file by its own pixels', async () => {
    const value = (_column: number, _row: number, level: number) => level + 1;
    serve({
      SCL: { ...PENNSYLVANIA, bits: 8, levels: 2, pixelM: 20, sizePx: 50, value },
      B04: { ...PENNSYLVANIA, levels: 2, value },
    });
    const [piece] = await read(gridAround([-80, 40], 1, 20), 'class', 'red');
    expect(piece?.bands.map(([first]) => first)).toEqual([1, 2]);
  });
});

/**
 * Compares every cell with the pixel its center falls in, and gives the number of cells inside the file.
 * Cells within a thirtieth of a pixel of an edge are left out, because the lattice may put them on either side.
 */
function countRightCells(pieces: Piece[], grid: Grid, zone: UtmZone, content: CogContent): number {
  const [originE, originN] = content.origin;
  let inside = 0;
  for (const part of grid.parts) {
    const [west, , east, north] = part.bbox;
    const south = part.bbox[1];
    for (let y = 0; y < grid.height; y++) {
      for (let x = 0; x < part.width; x++) {
        const longitude = west + ((x + 0.5) * (east - west)) / part.width;
        const latitude = north - ((y + 0.5) * (north - south)) / grid.height;
        const [eastM, northM] = utmForward(longitude, latitude, zone);
        const [column, row] = [
          (eastM - originE) / content.pixelM,
          (originN - northM) / content.pixelM,
        ];
        const isNearEdge = [column, row].some((at) => Math.abs(at - Math.round(at)) < 1 / 30);
        if (isNearEdge) continue;
        const isInside = [column, row].every((at) => at >= 0 && at < content.sizePx);
        const expected = isInside ? content.value(Math.floor(column), Math.floor(row), 0) : 0;
        const found = pieces.map((piece) => cellOf(piece, part.column + x, y)).find(Boolean) ?? 0;
        if (found !== expected) {
          throw new Error(`Cell ${part.column + x}, ${y} holds ${found} in place of ${expected}.`);
        }
        if (isInside) inside++;
      }
    }
  }
  return inside;
}

describe('the pixel of a cell', () => {
  it.each([1, 33, 49])(
    'in the middle of %i cells is the one a surveyed place lies in',
    async (cells) => {
      serve({ B04: PENNSYLVANIA });
      const [piece] = await read(gridAround([-80, 40], cells, 7), 'red');
      const middle = (cells - 1) / 2;
      // 360.462 m east of the corner is column 36, and 263.935 m south of it row 26.
      expect(cellOf(piece!, middle, middle)).toBe(1 + 200 * 26 + 36);
    },
  );

  it('is the one its center falls in over the whole file, and none past its edges', async () => {
    serve({ B04: PENNSYLVANIA });
    // 120 by 120 cells of 11 m, which reach past the file on the west and the north side.
    const grid = gridAround([-80.003, 40.001], 120, 11);
    const pieces = await read(grid, 'red');
    const zone = { number: 17, south: false };
    // About 69 columns by 74 rows lie in the file, and one cell in eight too near an edge.
    expect(countRightCells(pieces, grid, zone, PENNSYLVANIA)).toBeGreaterThan(4400);
  });

  it('is none past the last column and the last row of a file whose tiles are all full', async () => {
    const content: CogContent = { ...PENNSYLVANIA, sizePx: 96 };
    serve({ B04: content });
    const grid = gridAround([-79.9915, 39.9915], 60, 11);
    const pieces = await read(grid, 'red');
    const inside = countRightCells(pieces, grid, { number: 17, south: false }, content);
    // About 18 columns by 7 rows lie in the file, and one cell in eight too near an edge.
    expect(inside).toBeGreaterThan(100);
  });

  it('is found on both sides of the 180° meridian', async () => {
    // In zone 1, whose tiles reach over the meridian to the west.
    const zone = { number: 1, south: true };
    const [eastM, northM] = utmForward(180, -17, zone);
    const content: CogContent = {
      ...PENNSYLVANIA,
      epsg: 32_701,
      origin: [Math.round(eastM) - 500, Math.round(northM) + 500],
    };
    serve({ B04: content });
    const west = [179.9965, -17.003, 180, -16.997] as const;
    const east = [-180, -17.003, -179.9965, -16.997] as const;
    const grid: Grid = {
      bbox: [west[0], west[1], east[2], west[3]],
      width: 60,
      height: 50,
      pixelM: 13.3,
      parts: [
        { bbox: west, column: 0, width: 30 },
        { bbox: east, column: 30, width: 30 },
      ],
    };
    const pieces = await read(grid, 'red');
    expect(pieces.map(({ column, width }) => [column, width])).toEqual([
      [0, 30],
      [30, 30],
    ]);
    // All 60 by 50 cells lie in the file, and one in eight too near an edge.
    expect(countRightCells(pieces, grid, zone, content)).toBeGreaterThan(2500);
  });
});

describe('a piece', () => {
  it('spans the whole blocks of 16 cells that touch the tile', async () => {
    serve({ B04: { ...PENNSYLVANIA, sizePx: 20 } });
    // The tile is 200 m wide, and its corner lies 360 m west and 264 m north of the middle of the grid.
    const [piece] = await read(gridAround([-80, 40], 97, 10), 'red');
    expect(piece).toMatchObject({ column: 0, row: 16, width: 48, height: 32 });
  });

  it('holds the layers in the order asked for, and three bands for the color image', async () => {
    serve({
      B04: { ...PENNSYLVANIA, value: () => 4 },
      B08: { ...PENNSYLVANIA, value: () => 8 },
      TCI: { ...PENNSYLVANIA, bits: 8, samples: 3, value: () => [1, 2, 3] },
    });
    const [piece] = await read(gridAround([-80, 40], 1, 10), 'nir', 'visual', 'red');
    expect(piece?.bands.map(([first]) => first)).toEqual([8, 1, 2, 3, 4]);
  });

  it('is none where the tile does not touch the grid, and no tile of the file is asked for', async () => {
    serve({ B04: PENNSYLVANIA });
    expect(await read(gridAround([-80.1, 40], 17, 10), 'red')).toEqual([]);
    expect(network.sent).toHaveLength(1);
  });

  it('is 0 where the file has an empty tile', async () => {
    serve({ B04: { ...PENNSYLVANIA, isEmpty: (tile) => tile === 1 } });
    // Tile 1 covers the columns 32 to 63 of the rows 0 to 31.
    const [piece] = await read(gridAround([-80, 40], 17, 20), 'red');
    expect(cellOf(piece!, 8, 8)).toBe(0);
    expect(cellOf(piece!, 8, 13)).toBeGreaterThan(0);
  });

  it('of a layer the record does not have is a mistake in the server', async () => {
    serve({});
    await expect(read(gridAround([-80, 40], 1, 10), 'swir22')).rejects.toThrow(
      'The record S2B_MSIL2A_20241031T105109_R051_T30SYJ_20241031T133016 has no layer swir22.',
    );
  });
});

describe('giving way to other work', () => {
  it('lets work that waits go first', async () => {
    using budget = startCallBudget(new AbortController().signal);
    const order: string[] = [];
    const waiting = turnOfTheLoop().then(() => order.push('waiting work'));
    await giveWay(budget);
    order.push('this work');
    await waiting;
    expect(order).toEqual(['waiting work', 'this work']);
  });

  it('ends work whose call was cancelled or is out of time', async () => {
    const reason = new Error('The client closed the call.');
    using cancelled = startCallBudget(AbortSignal.abort(reason));
    await expect(giveWay(cancelled)).rejects.toBe(reason);
    using late = startCallBudget(new AbortController().signal, 1000);
    // The clock is past the limit, and its timer did not fire yet.
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 1001);
    await expect(giveWay(late)).rejects.toMatchObject({ name: 'TimeoutError' });
    vi.restoreAllMocks();
  });
});
