/**
 * @fileoverview Tests of the counts of cover, cloud, haze, shadow, and clear ground over an area.
 * @module tests/services/pixels/area-check.test
 */

import { describe, expect, it } from 'vitest';
import type { Grid } from '@/services/geo/grid.js';
import { countArea } from '@/services/pixels/area-check.js';
import { PIXEL_STATES } from '@/services/pixels/class-layers.js';
import type { Bbox, MultiPolygonRings } from '@/services/types.js';
import { areaOf } from '../../helpers/areas.js';
import { cellsOf } from '../../helpers/cells.js';

/** One letter per state, and `-` for ground the pass does not cover. */
const STATE_OF = new Map<string, number>([
  ['-', PIXEL_STATES.leftOut],
  ['?', PIXEL_STATES.leftOut],
  ['.', PIXEL_STATES.clear],
  ['w', PIXEL_STATES.water],
  ['n', PIXEL_STATES.snow],
  ['c', PIXEL_STATES.cloud],
  ['h', PIXEL_STATES.haze],
  ['s', PIXEL_STATES.shadow],
  ['u', PIXEL_STATES.unclassified],
]);

/** Counts a scene drawn from north to south, one degree per cell, with its south west corner at 10° E, 50° N. */
function count(rows: string[], geometry?: MultiPolygonRings, west = 10) {
  const [width, height] = [rows[0]?.length ?? 0, rows.length];
  const right = west + width;
  const bbox: Bbox = [west, 50, right > 180 ? right - 360 : right, 50 + height];
  const area = areaOf(bbox, { widthKm: 1, heightKm: 1 }, geometry && { geometry });
  const [first = bbox] = area.parts;
  const split = area.parts.length > 1 ? 180 - west : width;
  const parts = area.parts.map((part) =>
    part === first
      ? { bbox: part, column: 0, width: split }
      : { bbox: part, column: split, width: width - split },
  );
  const grid: Grid = { bbox, width, height, parts, pixelM: 10 };
  const valid = Uint8Array.from(cellsOf(rows, (cell) => (cell === '-' ? 0 : 1)));
  const states = Uint8Array.from(cellsOf(rows, (cell) => STATE_OF.get(cell) ?? Number.NaN));
  return {
    withClasses: countArea({ grid, valid }, area, states),
    cover: countArea({ grid, valid }, area),
  };
}

describe('over a box', () => {
  it('counts every state as a share of the covered ground', () => {
    // 16 cells, all covered: 4 cloud, 2 haze, 1 shadow, and 9 clear, water and snow among them.
    expect(count(['cccc', 'hhs.', '..ww', '..nn']).withClasses).toEqual({
      covers: 100,
      cloud: 25,
      haze: 12.5,
      shadow: 6.25,
      clear: 56.25,
    });
  });

  it('counts ground the source could not classify as clear, and names its share', () => {
    expect(count(['uu..', 'cc..']).withClasses).toEqual({
      covers: 100,
      cloud: 25,
      haze: 0,
      shadow: 0,
      clear: 75,
      unclassified: 25,
    });
  });

  it('leaves uncovered ground out of the shares, and boxes the covered part', () => {
    // 6 of 16 cells are covered, and 3 of those are cloud.
    expect(count(['----', '-cc-', '-c.-', '-..-']).withClasses).toEqual({
      covers: 37.5,
      coversBbox: [11, 50, 13, 53],
      cloud: 50,
      haze: 0,
      shadow: 0,
      clear: 50,
    });
  });

  it('gives no box when the gaps lie inside it, because no smaller box avoids them', () => {
    expect(count(['.-.-', '-.-.']).cover).toEqual({ covers: 50 });
    // Of ten rows the pass covers nine, and of twenty nineteen.
    const rows = (covered: number) => [...Array.from({ length: covered }, () => '..'), '--'];
    expect(count(rows(8)).cover).toHaveProperty('coversBbox');
    expect(count(rows(19)).cover).toEqual({ covers: 95 });
  });

  it('gives the cover alone for a source without classes', () => {
    expect(count(['..', '--']).cover).toEqual({ covers: 50, coversBbox: [10, 51, 12, 52] });
  });

  it('of nothing covered has no box and no shares', () => {
    expect(count(['--', '--']).withClasses).toEqual({ covers: 0 });
  });

  it('gives no shares when less than 90% of the covered ground has a known state', () => {
    // 9 of 10 cells known, then 8 of 10.
    expect(count(['?cccccccc.']).withClasses).toMatchObject({ covers: 100, clear: 100 / 9 });
    expect(count(['??cccccc..']).withClasses).toEqual({ covers: 100 });
  });

  it('boxes the covered part across the 180° meridian, with west above east', () => {
    expect(count(['-..-'], undefined, 178).withClasses.coversBbox).toEqual([179, 50, -179, 51]);
    expect(count(['..--'], undefined, 178).withClasses.coversBbox).toEqual([178, 50, 180, 51]);
    expect(count(['--..'], undefined, 178).withClasses.coversBbox).toEqual([-180, 50, -178, 51]);
  });
});

describe('over a geometry', () => {
  const box = (west: number, south: number, east: number, north: number): MultiPolygonRings => [
    [
      [west, south],
      [east, south],
      [east, north],
      [west, north],
      [west, south],
    ],
  ];

  it('counts the cells whose center lies inside it', () => {
    // The west half: two cells of cloud above two clear ones.
    const rows = ['cc..', '..cc'];
    expect(count(rows, box(10, 50, 12, 52)).withClasses).toMatchObject({ cloud: 50, clear: 50 });
    expect(count(rows, box(10, 51, 12, 52)).withClasses).toMatchObject({ cloud: 100, clear: 0 });
  });

  it('takes cover from the geometry, whatever the box around it lacks', () => {
    expect(count(['..--', '..--'], box(10, 50, 12, 52)).withClasses).toEqual({
      covers: 100,
      cloud: 0,
      haze: 0,
      shadow: 0,
      clear: 100,
    });
  });

  it('leaves out its holes', () => {
    const [outer = []] = box(10, 50, 13, 53);
    const [hole = []] = box(11, 51, 12, 52);
    expect(count(['...', '.c.', '...'], [outer, hole]).withClasses.clear).toBe(100);
  });

  it('thinner than a cell stands for its box when it misses every center', () => {
    expect(count(['c.', '..'], box(10.1, 50, 10.2, 52)).withClasses).toMatchObject({
      covers: 100,
      cloud: 25,
    });
  });
});
