/**
 * @fileoverview Tests of which crops a read takes and of their addresses.
 * @module tests/services/pixels/crop-requests.test
 */

import { describe, expect, it } from 'vitest';
import type { Grid } from '@/services/geo/grid.js';
import {
  areaOfGrid,
  assetOf,
  assetsOf,
  blocksWithin,
  type CropContent,
  cropUrl,
  type GridWindow,
  planCrops,
  staticCropUrl,
  wholeWindows,
  windowsOver,
} from '@/services/pixels/crop-requests.js';
import type { Bbox, CatalogRecord } from '@/services/types.js';
import { type RecordedItem, recordedItem, recordFrom } from '../../helpers/catalog.js';

/** Ten by ten cells of one degree. */
const GRID: Grid = {
  bbox: [0, 0, 10, 10],
  width: 10,
  height: 10,
  parts: [{ bbox: [0, 0, 10, 10], column: 0, width: 10 }],
  pixelM: 10,
};

/** Four by two cells of one degree, two on each side of the 180° meridian. */
const MERIDIAN: Grid = {
  bbox: [178, -18, -178, -16],
  width: 4,
  height: 2,
  parts: [
    { bbox: [178, -18, 180, -16], column: 0, width: 2 },
    { bbox: [-180, -18, -178, -16], column: 2, width: 2 },
  ],
  pixelM: 10,
};

const record = (name: RecordedItem, changes: Partial<CatalogRecord> = {}): CatalogRecord => ({
  ...recordFrom(recordedItem(name)),
  ...changes,
});

/** Copies of a record under numbered IDs. */
const many = (count: number, bbox: Bbox, prefix = 'tile'): CatalogRecord[] =>
  Array.from({ length: count }, (_, index) => record('maxar', { id: `${prefix}-${index}`, bbox }));

describe('the block of a grid that a box touches', () => {
  it('is made of whole cells', () => {
    expect(windowsOver(GRID, [2.5, 3, 4.2, 6.1])).toEqual([
      { column: 2, row: 3, width: 3, height: 4, bbox: [2, 3, 5, 7] },
    ]);
  });

  it('is held inside the grid', () => {
    expect(windowsOver(GRID, [-5, -5, 50, 50])).toEqual(wholeWindows(GRID));
  });

  it.each<[string, Bbox]>([
    ['beside', [11, 0, 12, 10]],
    ['above', [0, 10.5, 10, 11]],
    ['touching the edge of', [10, 0, 12, 10]],
  ])('is none for a box %s it', (_, box) => {
    expect(windowsOver(GRID, box)).toEqual([]);
  });

  it('is one on each side of the 180° meridian, never one across it', () => {
    expect(windowsOver(MERIDIAN, [179, -17, -179, -16])).toEqual([
      { column: 1, row: 0, width: 1, height: 1, bbox: [179, -17, 180, -16] },
      { column: 2, row: 0, width: 1, height: 1, bbox: [-180, -17, -179, -16] },
    ]);
  });
});

describe('the crops of a read', () => {
  const west: Bbox = [0, 0, 5, 10];
  const east: Bbox = [5, 0, 10, 10];

  it('are one per record from Planetary Computer, each over its own ground', () => {
    const records = [
      record('sentinel2Tile30', { bbox: west }),
      record('sentinel2Tile31', { bbox: [20, 0, 30, 10] }),
      record('sentinel2Tile31', { bbox: east }),
    ];
    const crops = planCrops(records, GRID, { layers: ['red'], source: 'sentinel-2' });
    expect(crops.map(({ rank, window }) => [rank, window.column, window.width])).toEqual([
      [0, 0, 5],
      [2, 5, 5],
    ]);
  });

  it('are one for all records from HOT, which merges them', () => {
    const records = [...many(60, west, 'west'), ...many(40, east, 'east')];
    const crops = planCrops(records, GRID, { layers: ['visual'], source: 'maxar' });
    expect(crops).toHaveLength(1);
    expect(crops[0]).toMatchObject({ rank: 0, window: { width: 10, height: 10 } });
    expect(crops[0]?.records).toHaveLength(100);
  });

  it('are none where no record from HOT touches the grid', () => {
    const records = many(2, [20, 20, 21, 21]);
    expect(planCrops(records, GRID, { layers: ['visual'], source: 'maxar' })).toEqual([]);
  });

  it('are cut smaller over ground with more than 100 items', () => {
    const records = [...many(60, west, 'west'), ...many(60, east, 'east')];
    // A square is cut into north and south first. That changes no count, and the second cut parts west from east.
    const crops = planCrops(records, GRID, { layers: ['visual'], source: 'maxar' });
    expect(
      crops.map(({ records: own, window }) => [own.length, window.column, window.row]),
    ).toEqual([
      [60, 0, 0],
      [60, 5, 0],
      [60, 0, 5],
      [60, 5, 5],
    ]);
  });

  it('stop at single cells where every cell has more than 100', () => {
    const pair: Grid = { ...GRID, width: 2, height: 1, parts: [{ ...GRID.parts[0]!, width: 2 }] };
    const crops = planCrops(many(101, GRID.bbox), pair, { layers: ['visual'], source: 'maxar' });
    expect(crops.map(({ records, window }) => [records.length, window.width])).toEqual([
      [101, 1],
      [101, 1],
    ]);
  });

  it("are one per record for Planet's class layer, whose files hide each other", () => {
    const records = [
      record('planetSouth', { bbox: GRID.bbox }),
      record('planetNorth', { bbox: GRID.bbox }),
    ];
    const read = (layers: ['class'] | ['visual']) =>
      planCrops(records, GRID, { layers, source: 'planet' }).map(({ records: own }) => own.length);
    expect(read(['class'])).toEqual([1, 1]);
    expect(read(['visual'])).toEqual([2]);
  });
});

describe('blocks of a limited size', () => {
  it('hold every cell once, with their corners on the edges of cells', () => {
    const window: GridWindow = { column: 3, row: 1, width: 7, height: 5, bbox: [3, 4, 10, 9] };
    const blocks = blocksWithin(window, 3);
    const cells = blocks.flatMap(({ column, height, row, width }) =>
      Array.from({ length: width * height }, (_, cell) => [
        column + (cell % width),
        row + Math.floor(cell / width),
      ]).map(String),
    );
    expect(new Set(cells).size).toBe(35);
    expect(cells).toHaveLength(35);
    for (const { bbox, column, height, row, width } of blocks) {
      expect(Math.max(width, height)).toBeLessThanOrEqual(3);
      // Column c starts at longitude c, and row r at latitude 10 - r.
      const edges = [column, 10 - row - height, column + width, 10 - row];
      expect(bbox).toEqual(edges.map((edge) => expect.closeTo(edge, 9)));
    }
  });

  it('are the block itself when it fits', () => {
    const [window] = wholeWindows(GRID);
    expect(window && blocksWithin(window, 10)).toEqual([window]);
  });
});

describe('the address of a crop', () => {
  const window: GridWindow = {
    column: 0,
    row: 0,
    width: 256,
    height: 200,
    bbox: [-0.43, 39.4100000004, -0.4, 39.44],
  };
  const address = (records: CatalogRecord[], content: CropContent, pixelM = 10) =>
    new URL(cropUrl({ records, window }, { ...GRID, pixelM }, content));
  const queryOf = (url: URL) => Array.from(url.searchParams, ([name, value]) => `${name}=${value}`);
  const HOT_PATH = 'https://api.imagery.hotosm.org/raster/collections';

  it('of values names item and files, and asks for no smoothing', () => {
    const url = address([record('sentinel2Tile30')], {
      format: 'npy',
      layers: ['nir', 'red'],
      source: 'sentinel-2',
    });
    expect(url.origin + url.pathname).toBe(
      'https://planetarycomputer.microsoft.com/api/data/v1/item/bbox/-0.43,39.41,-0.4,39.44/256x200.npy',
    );
    expect(queryOf(url)).toEqual([
      'collection=sentinel-2-l2a',
      'item=S2B_MSIL2A_20241031T105109_R051_T30SYJ_20241031T133016',
      'assets=B08',
      'assets=B04',
      'nodata=0',
    ]);
  });

  it.each([
    [1000, ['rescale=1000,6000', 'rescale=1000,4000', 'rescale=1000,4000']],
    [0, ['rescale=0,5000', 'rescale=0,3000', 'rescale=0,3000']],
  ])('of a picture stretches between limits that carry the offset of %i', (offset, rescale) => {
    const content = {
      format: 'jpg',
      layers: ['nir', 'red', 'green'],
      source: 'sentinel-2',
      view: 'infrared',
    } as const;
    expect(queryOf(address([record('sentinel2Tile30', { offset })], content)).slice(2)).toEqual([
      'assets=B08',
      'assets=B04',
      'assets=B03',
      ...rescale,
      'nodata=0',
      'reproject=bilinear',
    ]);
  });

  it('of the true color image is not stretched', () => {
    const content = {
      format: 'jpg',
      layers: ['visual'],
      source: 'sentinel-2',
      view: 'natural',
    } as const;
    expect(queryOf(address([record('sentinel2Tile30')], content)).slice(2)).toEqual([
      'assets=visual',
      'nodata=0',
      'reproject=bilinear',
    ]);
  });

  it('of a Landsat picture has the limits of its own scale', () => {
    const content = {
      format: 'jpg',
      layers: ['red', 'green', 'blue'],
      source: 'landsat',
      view: 'natural',
    } as const;
    // (0 + 0.2) / 0.0000275 and (0.3558 + 0.2) / 0.0000275
    expect(address([record('landsat')], content).searchParams.getAll('rescale')).toEqual([
      '7273,20211',
      '7273,20211',
      '7273,20211',
    ]);
  });

  it('of a radar picture is in decibels, averaged when its pixels are coarser than 10 m', () => {
    const content = {
      format: 'jpg',
      layers: ['vv'],
      source: 'sentinel-1',
      view: 'radar',
    } as const;
    const query = (pixelM: number) => queryOf(address([record('sentinel1')], content, pixelM));
    expect(query(10.1).slice(2)).toEqual([
      'expression=10*log10(vv)',
      'asset_as_band=true',
      'rescale=-22,0',
      'nodata=-32768',
      'reproject=average',
    ]);
    expect(query(10).at(-1)).toBe('reproject=bilinear');
  });

  it('of radar values averages by the same rule, and takes the nearest pixel otherwise', () => {
    const content = { format: 'npy', layers: ['vh'], source: 'sentinel-1' } as const;
    const query = (pixelM: number) => queryOf(address([record('sentinel1')], content, pixelM));
    expect(query(20).slice(2)).toEqual(['assets=vh', 'nodata=-32768', 'reproject=average']);
    expect(query(10).slice(2)).toEqual(['assets=vh', 'nodata=-32768']);
  });

  it.each([
    ['natural', 'image|1,2,3'],
    ['infrared', 'image|4,1,2'],
  ] as const)('of a NAIP picture in %s takes bands %s of one file', (view, bands) => {
    const content = { format: 'jpg', layers: ['visual'], source: 'naip', view } as const;
    expect(queryOf(address([record('naipWest')], content)).slice(2)).toEqual([
      'assets=image',
      `asset_bidx=${bands}`,
      'nodata=0',
      'reproject=bilinear',
    ]);
  });

  it('at HOT names up to 25 items, and the time range of more', () => {
    const content = {
      format: 'jpg',
      layers: ['visual'],
      source: 'maxar',
      view: 'natural',
    } as const;
    const records = many(26, GRID.bbox).map((one, index) => ({
      ...one,
      takenAt: `2024-10-31T10:22:${String(59 - index)}.5Z`,
    }));
    const named = address(records.slice(0, 25), content);
    expect(named.origin + named.pathname).toBe(
      `${HOT_PATH}/maxar-opendata/bbox/-0.43,39.41,-0.4,39.44/256x200.jpg`,
    );
    expect(named.searchParams.get('ids')?.split(',')).toHaveLength(25);
    expect(queryOf(address(records, content))).toEqual([
      'assets=visual',
      'datetime=2024-10-31T10:22:34.5Z/2024-10-31T10:22:59.5Z',
      'reproject=bilinear',
    ]);
  });

  it('at HOT ends the range with the end of a record that has one', () => {
    const [first, ...others] = many(26, GRID.bbox);
    const records = [{ ...first!, takenUntil: '2024-11-02T00:00:00Z' }, ...others];
    const content = { format: 'npy', layers: ['visual'], source: 'maxar' } as const;
    expect(address(records, content).searchParams.get('datetime')).toBe(
      '2024-10-31T10:22:24Z/2024-11-02T00:00:00Z',
    );
  });

  it('writes tiny numbers without an exponent', () => {
    const tiny = { ...window, bbox: [-0.0000001, 0, 0.0000002, 100] as const };
    const content = { format: 'npy', layers: ['red'], source: 'landsat' } as const;
    expect(cropUrl({ records: [record('landsat')], window: tiny }, GRID, content)).toContain(
      '/bbox/-0.0000001,0,0.0000002,100/',
    );
  });

  it('of an undated layer has the no-data value and the smoothing its file needs', () => {
    const item = { collection: 'cop-dem-glo-30', id: 'Copernicus_DSM_COG_10_N39_00_W001_00_DEM' };
    const query = (options: Parameters<typeof staticCropUrl>[3]) =>
      queryOf(new URL(staticCropUrl(item, window, ['data'], options))).slice(2);
    expect(query({})).toEqual(['assets=data']);
    expect(query({ nodata: 0 })).toEqual(['assets=data', 'nodata=0']);
    expect(query({ reproject: 'bilinear' })).toEqual(['assets=data', 'reproject=bilinear']);
  });
});

it('two roles that share a file name it once', () => {
  expect(assetsOf('landsat', ['nir', 'nir_narrow', 'red'])).toEqual(['nir08', 'red']);
});

it('a role the source lacks is an error', () => {
  expect(() => assetOf('sentinel-1', 'red')).toThrow('sentinel-1 has no red layer.');
});

it('the ground of a grid is an area with its parts', () => {
  const area = areaOfGrid(MERIDIAN);
  expect(area.bbox).toEqual([178, -18, -178, -16]);
  expect(area.parts).toEqual([
    [178, -18, 180, -16],
    [-180, -18, -178, -16],
  ]);
  // Four degrees of longitude at 17° S: 4 × 111.320 km × cos 17° = 425.8 km on a sphere, 426.0 km on the ellipsoid.
  expect(area.widthKm).toBeCloseTo(425.9, 0);
});
