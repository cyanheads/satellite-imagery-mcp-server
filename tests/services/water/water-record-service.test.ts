/**
 * @fileoverview Tests of the surface water record of an area, from the catalog search and the crop to the sums. Only `fetch` is faked.
 * @module tests/services/water/water-record-service.test
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { disposeServices, initServices } from '@/services/init-services.js';
import { getServices } from '@/services/registry.js';
import { startCallBudget } from '@/services/shared/call-budget.js';
import type { Bbox, Position, ResolvedArea, WaterRecord } from '@/services/types.js';
import { areaOf } from '../../helpers/areas.js';
import { cellsOf } from '../../helpers/cells.js';
import { runToEnd } from '../../helpers/clock.js';
import { body, FakeNetwork, json, status } from '../../helpers/fake-network.js';
import { npyFile } from '../../helpers/npy.js';

const SEARCH = 'planetarycomputer.microsoft.com/api/stac/v1/search';
const CROP = 'planetarycomputer.microsoft.com/api/data/v1/item/bbox/*';

/** The tile of the record over eastern Spain. */
const SPAIN = { id: '10W_40Nv1_3_2020', bbox: [-10, 30, 0, 40] } as const;

/** The Albufera, south of Valencia: four by four cells of 0.001°. */
const ALBUFERA: Bbox = [-0.352, 39.33, -0.348, 39.334];
/** 86.220 m of longitude by 111.022 m of latitude. */
const CELL_KM2 = 0.0095723;

const network = new FakeNetwork();

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
  network.install();
  initServices();
});

afterEach(() => {
  disposeServices();
  vi.useRealTimers();
  network.restore();
});

/** Sets the tiles that a search finds. */
function catalogHas(...tiles: { bbox: readonly number[]; id: string }[]): void {
  const features = tiles.map(({ bbox: [west = 0, south = 0, east = 0, north = 0], id }) => {
    const ring = [
      [west, south],
      [east, south],
      [east, north],
      [west, north],
      [west, south],
    ];
    return {
      id,
      collection: 'jrc-gsw',
      bbox: [west, south, east, north],
      geometry: { type: 'Polygon', coordinates: [ring] },
      properties: { start_datetime: '1984-03-01T00:00:00Z' },
    };
  });
  network.on(SEARCH, json({ features, links: [] }));
}

/** Sets the values a crop holds. The service masks values of 0, although here they are findings. */
function cropHolds(transitions: readonly number[], occurrence: readonly number[], rows = 4): void {
  const mask = transitions.map((value) => (value === 0 ? 0 : 255));
  const values = Uint8Array.from([...transitions, ...occurrence, ...mask]);
  network.on(CROP, body(npyFile(values, [3, rows, transitions.length / rows])));
}

async function read(area: ResolvedArea): Promise<WaterRecord> {
  using budget = startCallBudget(new AbortController().signal);
  return await getServices().water.read(area, budget, createMockContext());
}

/** An area whose grid has as many cells of 30 m as asked for. */
const areaWith = (bbox: Bbox, columns = 4, rows = 4, facts: Partial<ResolvedArea> = {}) =>
  areaOf(bbox, { widthKm: 0.03 * columns, heightKm: 0.03 * rows }, facts);

/** Cells of every class that has some. */
const cellsByClass = ({ classes }: WaterRecord) =>
  Object.fromEntries(
    classes.flatMap(({ class: name, km2 }) =>
      km2 > 0 ? [[name, Number((km2 / CELL_KM2).toFixed(3))]] : [],
    ),
  );

const cells = (km2: number) => Number((km2 / CELL_KM2).toFixed(3));

describe('SurfaceWaterRecordService', () => {
  it('counts water seen at least once, water in half of the observations or more, and every class', async () => {
    catalogHas(SPAIN);
    // P permanent, L lost permanent, S seasonal, E ephemeral seasonal, dots for dry land.
    const rows = ['PPS.', 'PLS.', '..E.', '....'];
    const transitions = new Map([
      ['P', 1],
      ['L', 3],
      ['S', 4],
      ['E', 10],
    ]);
    cropHolds(
      cellsOf(rows, (symbol) => transitions.get(symbol) ?? 0),
      // Exactly half counts as usual water, and 49% does not. A single percent is water once.
      [100, 98, 49, 0, 97, 50, 30, 0, 0, 0, 1, 0, 0, 0, 0, 0],
    );

    const record = await read(areaWith(ALBUFERA));
    expect(cells(record.everWaterKm2)).toBe(7);
    expect(cells(record.usualWaterKm2)).toBe(4);
    expect(cellsByClass(record)).toEqual({
      permanent: 3,
      lost_permanent: 1,
      seasonal: 2,
      ephemeral_seasonal: 1,
    });
    expect(record.covers).toBe(100);
    expect(record.classes.map(({ class: name }) => name)).toEqual([
      'permanent',
      'new_permanent',
      'lost_permanent',
      'seasonal',
      'new_seasonal',
      'lost_seasonal',
      'seasonal_to_permanent',
      'permanent_to_seasonal',
      'ephemeral_permanent',
      'ephemeral_seasonal',
    ]);
    expect(record).toMatchObject({
      from: '1984-03',
      to: '2020-12',
      credit: 'Source: EC JRC/Google. Pekel et al., Nature 540, 418-422 (2016)',
    });
  });

  it('reads both layers of the tile in one crop', async () => {
    catalogHas(SPAIN);
    cropHolds(Array(16).fill(1), Array(16).fill(100));
    await read(areaWith(ALBUFERA));
    const [search, crop] = network.sent;
    expect(search?.json).toMatchObject({ collections: ['jrc-gsw'] });
    expect(network.sentTo(CROP)).toHaveLength(1);
    expect(crop?.url.pathname).toMatch(/\/-0\.352,39\.33,-0\.348,39\.334\/4x4\.npy$/);
    expect(crop?.url.searchParams.get('item')).toBe('10W_40Nv1_3_2020');
    expect(crop?.url.searchParams.getAll('assets')).toEqual(['transitions', 'occurrence']);
  });

  it('counts the open sea as water that is always there', async () => {
    catalogHas(SPAIN);
    // Off Castellón the record has transition 1 and no occurrence figure.
    cropHolds(Array(16).fill(1), Array(16).fill(255));
    const record = await read(areaWith(ALBUFERA));
    expect(cellsByClass(record)).toEqual({ permanent: 16 });
    expect(cells(record.everWaterKm2)).toBe(16);
    expect(cells(record.usualWaterKm2)).toBe(16);
    expect(record.covers).toBe(100);
  });

  it('reports 0 for dry land inside the record, where the service masks every pixel', async () => {
    catalogHas(SPAIN);
    cropHolds(Array(16).fill(0), Array(16).fill(0));
    const record = await read(areaWith(ALBUFERA));
    expect(record.covers).toBe(100);
    expect(record.everWaterKm2).toBe(0);
    expect(record.usualWaterKm2).toBe(0);
    expect(record.classes).toHaveLength(10);
    expect(cellsByClass(record)).toEqual({});
  });

  it('covers 0 where the record has no tile, and asks for no crop', async () => {
    catalogHas();
    const record = await read(areaWith([-0.352, -75.002, -0.348, -74.998]));
    expect(record).toMatchObject({ covers: 0, everWaterKm2: 0, usualWaterKm2: 0 });
    expect(network.sent).toHaveLength(1);
  });

  it('gives the share of a place that lies half inside', async () => {
    // The tile ends on the Greenwich meridian, in the middle of the box.
    catalogHas(SPAIN);
    cropHolds(Array(8).fill(1), Array(8).fill(255));
    const record = await read(areaWith([-0.002, 39.33, 0.002, 39.334]));
    expect(network.sentTo(CROP)[0]?.url.pathname).toMatch(/\/2x4\.npy$/);
    expect(record.covers).toBeCloseTo(50, 9);
    expect(cells(record.everWaterKm2)).toBe(8);
  });

  it('takes a cell without a figure, other than open sea, as outside the record', async () => {
    catalogHas(SPAIN);
    // A quarter of the cells has neither a class nor an occurrence.
    const outside = [255, 255, 255, 255];
    cropHolds([...Array(12).fill(2), 0, 0, 0, 0], [...Array(12).fill(60), ...outside]);
    const record = await read(areaWith(ALBUFERA));
    expect(record.covers).toBeCloseTo(75, 1);
    expect(cellsByClass(record)).toEqual({ new_permanent: 12 });
    expect(cells(record.everWaterKm2)).toBe(12);
  });

  it('counts the ground inside the geometry alone', async () => {
    catalogHas(SPAIN);
    // Seasonal water in the west half of the box, permanent water in the east half.
    const rows = Array<string>(4).fill('SSPP');
    cropHolds(
      cellsOf(rows, (symbol) => (symbol === 'S' ? 4 : 1)),
      cellsOf(rows, (symbol) => (symbol === 'S' ? 20 : 99)),
    );
    const west: Position[] = [
      [-0.352, 39.33],
      [-0.35, 39.33],
      [-0.35, 39.334],
      [-0.352, 39.334],
      [-0.352, 39.33],
    ];
    const record = await read(areaWith(ALBUFERA, 4, 4, { geometry: [west] }));
    expect(record.covers).toBe(100);
    expect(cellsByClass(record)).toEqual({ seasonal: 8 });
    expect(cells(record.everWaterKm2)).toBe(8);
    expect(record.usualWaterKm2).toBe(0);
  });

  it('fails when the catalog does not answer, instead of reporting no water', async () => {
    network.on(SEARCH, status(503));
    const { error } = await runToEnd(() => read(areaWith(ALBUFERA)));
    expect(error).toMatchObject({ data: { reason: 'source_unavailable', status: 503 } });
  });
});
