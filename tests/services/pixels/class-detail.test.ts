/**
 * @fileoverview Tests of the class layer of Sentinel-2 on coarse grids: it is read finer than the grid, and a cell gets one of the codes that lie in it.
 * @module tests/services/pixels/class-detail.test
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { classDetail, middleOfCells, withClasses } from '@/services/pixels/class-detail.js';
import { readCrops } from '@/services/pixels/crop-reader.js';
import { startCallBudget } from '@/services/shared/call-budget.js';
import { disposeUpstreams } from '@/services/shared/http.js';
import type { CatalogRecord, LayerName, SceneSource } from '@/services/types.js';
import { cellsOf, drawn } from '../../helpers/cells.js';
import { body, FakeNetwork } from '../../helpers/fake-network.js';
import { gridAt } from '../../helpers/grids.js';
import { npyFile } from '../../helpers/npy.js';

describe('classDetail', () => {
  it.each([
    [10, 4, 1],
    [30, 4, 1],
    [30.1, 4, 2],
    [60, 4, 2],
    [75, 4, 3],
    [107, 4, 4],
    [430, 4, 4],
    [430, 3, 3],
  ])('reads cells of %d m, at most %d times as fine, %d times as fine', (pixelM, most, times) => {
    const reading = { layers: ['red', 'class'], source: 'sentinel-2' } as const;
    expect(classDetail(reading, { pixelM }, most)).toBe(times);
  });

  it.each<[string, SceneSource, LayerName[]]>([
    ['bands without the class layer', 'sentinel-2', ['red', 'nir']],
    ['Landsat, whose reduced copies hold true codes', 'landsat', ['class']],
    ['Planet', 'planet', ['class']],
  ])('reads %s once for every cell', (_, source, layers) => {
    expect(classDetail({ layers, source }, { pixelM: 100 }, 4)).toBe(1);
  });
});

describe('middleOfCells', () => {
  it.each([
    // One row of two cells. The middle of three is the second, of two the second, and of four the third.
    [3, ['444555', '484565', '444555'], '86'],
    [2, ['4455', '4855'], '85'],
    [4, ['44445555', '44445555', '44845565', '44445555'], '86'],
  ])('takes the code in the middle of %d by %d reads', (detail, rows, expected) => {
    const values = Uint8Array.from(cellsOf(rows, Number));
    const crop = { bands: [values], mask: values.map(() => 255) };
    const { bands, mask } = middleOfCells(crop, { width: 2, height: 1 }, detail);
    expect(Array.from(bands[0] ?? []).join('')).toBe(expected);
    expect(Array.from(mask)).toEqual([255, 255]);
  });

  it('takes the mask from the same place', () => {
    const mask = Uint8Array.from(cellsOf(['111000', '101010', '111000'], Number));
    const { mask: picked } = middleOfCells({ bands: [], mask }, { width: 2, height: 1 }, 3);
    expect(Array.from(picked)).toEqual([0, 1]);
  });
});

describe('withClasses', () => {
  it('puts the classes at their place among the bands, and keeps pixels that both crops have', () => {
    const red = Uint16Array.of(1, 2, 3, 4);
    const nir = Uint16Array.of(5, 6, 7, 8);
    const codes = Uint8Array.of(4, 5, 6, 8);
    const joined = withClasses(
      { bands: [red, nir], mask: Uint16Array.of(65_535, 65_535, 0, 0) },
      { bands: [codes], mask: Uint8Array.of(255, 0, 255, 0) },
      1,
    );
    expect(joined.bands).toEqual([red, codes, nir]);
    expect(Array.from(joined.mask)).toEqual([1, 0, 0, 0]);
  });
});

describe('a read of Sentinel-2 bands with their class layer', () => {
  const network = new FakeNetwork();
  beforeEach(() => network.install());
  afterEach(() => {
    disposeUpstreams();
    network.restore();
  });

  const record: CatalogRecord = {
    id: 'S2A_MSIL2A_20250112T183731_R027_T11SLT_20250112T222951',
    collection: 'sentinel-2-l2a',
    assets: new Map(),
    bbox: [-119.2, 33.3, -117.9, 34.4],
    footprint: [],
    nativeM: 10,
    offset: 1000,
    takenAt: '2025-01-12T18:37:31Z',
    tile: 'T11SLT',
  };

  it('asks for the classes twice as fine on cells of 60 m, and gives no code that the file lacks', async () => {
    // Pacific Palisades. Vegetation (4) and cloud (8) in turn: their mean would be water (6).
    const fine = ['484848', '848484', '888444', '884444'];
    const asked: string[] = [];
    network.on('planetarycomputer.microsoft.com/api/data/v1/item/bbox/*', (request) => {
      const { pathname, searchParams } = request.url;
      const asset = searchParams.getAll('assets').join();
      asked.push(`${asset} ${pathname.split('/').at(-1)}`);
      const codes = [...cellsOf(fine, Number), ...Array(24).fill(255)];
      const red = [...Array(6).fill(1500), ...Array(6).fill(65_535)];
      const file =
        asset === 'SCL'
          ? npyFile(Uint8Array.from(codes), [2, 4, 6])
          : npyFile(Uint16Array.from(red), [2, 2, 3]);
      return body(file)(request);
    });

    using budget = startCallBudget(new AbortController().signal);
    const grid = gridAt([-118.55, 34.04], [3, 2], { eastM: 60, southM: 60 });
    const reading = {
      classReads: 4,
      kind: 'read',
      layers: ['class', 'red'],
      source: 'sentinel-2',
    } as const;
    const { stack } = await readCrops(reading, [record], grid, budget, createMockContext());

    expect(asked.sort()).toEqual(['B04 3x2.npy', 'SCL 6x4.npy']);
    // The lower right of each block of four: the second and fourth row, every second column.
    expect(drawn(stack.bands[0] ?? [], 3, '0123456789')).toEqual(['444', '844']);
    // The offset of the record is off the band.
    expect(Array.from(stack.bands[1] ?? [])).toEqual(Array(6).fill(500));
    expect(Array.from(stack.valid)).toEqual(Array(6).fill(1));
  });
});
