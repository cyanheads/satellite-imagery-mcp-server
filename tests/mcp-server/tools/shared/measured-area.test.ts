/**
 * @fileoverview Tests of the ground that figures are counted over, and of what a reader is told when it differs from the area described.
 * @module tests/mcp-server/tools/shared/measured-area.test
 */

import { describe, expect, it } from 'vitest';
import { areaNotes, areasByCode, measuredArea } from '@/mcp-server/tools/shared/measured-area.js';
import type { Bbox, Position, ResolvedArea } from '@/services/types.js';
import { areaOf } from '../../../helpers/areas.js';
import { gridAt } from '../../../helpers/grids.js';

/** Ten by ten cells of 100 m, so that a cell is 0.01 square kilometers, south of Valencia. */
const GRID = gridAt([-0.4, 39.4], [10, 10], { eastM: 100, southM: 100 });
const [WEST, SOUTH, EAST, NORTH] = GRID.bbox;

/** A place in the box, in percent from its west and its south edge. */
const at = (east: number, north: number): Position => [
  WEST + ((EAST - WEST) * east) / 100,
  SOUTH + ((NORTH - SOUTH) * north) / 100,
];
const area = (facts: Partial<ResolvedArea> = {}) =>
  areaOf(GRID.bbox, { widthKm: 1, heightKm: 1 }, facts);
/** An area with one ring around the edges given in percent. */
const within = (west: number, south: number, east: number, north: number) =>
  area({
    resolvedFrom: 'geometry',
    geometry: [
      [at(west, south), at(east, south), at(east, north), at(west, north), at(west, south)],
    ],
  });

/** Codes from west to east: the first four columns hold 1, and the others 2. */
const CODES = Uint8Array.from({ length: 100 }, (_, cell) => (cell % 10 < 4 ? 1 : 2));

describe('measuredArea', () => {
  it('counts every cell of a box', () => {
    const measured = measuredArea(area(), GRID);
    expect(measured.areaKm2).toBeCloseTo(1, 3);
    expect(measured).not.toHaveProperty('inside');
    expect(measured.cellAreasM2).toHaveLength(10);
    const areas = areasByCode(measured, CODES);
    expect(areas.get(1)).toBeCloseTo(0.4, 3);
    expect(areas.get(2)).toBeCloseTo(0.6, 3);
  });

  it('counts the cells of a geometry alone', () => {
    // The west half and the south three tenths: five by three cells.
    const measured = measuredArea(within(0, 0, 50, 30), GRID);
    expect(measured.areaKm2).toBeCloseTo(0.15, 4);
    const areas = areasByCode(measured, CODES);
    expect(areas.get(1)).toBeCloseTo(0.12, 4);
    expect(areas.get(2)).toBeCloseTo(0.03, 4);
  });

  it('counts the whole box when a geometry holds the center of no cell', () => {
    // Between the centers of two columns, which lie at 45% and 55%.
    const measured = measuredArea(within(48, 0, 52, 100), GRID);
    expect(measured.areaKm2).toBeCloseTo(1, 3);
    expect(measured).not.toHaveProperty('inside');
  });
});

describe('areaNotes', () => {
  const notes = (resolved: ResolvedArea) => areaNotes(resolved, { grid: GRID });

  it('says nothing when the figures cover the area described', () => {
    expect(notes(area())).toEqual([]);
    expect(notes(within(0, 0, 50, 30))).toEqual([]);
    expect(notes(area({ adjusted: 'padded_to_minimum' }))).toEqual([]);
  });

  it('names the square that stands for a place cut to its center', () => {
    expect(notes(area({ adjusted: 'cut_to_center', resolvedFrom: 'place' }))).toEqual([
      'The place is over 110 km on a side, so the result covers a 40 km square around its center alone. Name a town in it or pass a bbox for another part.',
    ]);
  });

  it('names the box that stands for a geometry narrower than a pixel', () => {
    expect(notes(within(48, 0, 52, 100))).toEqual([
      'The geometry is narrower than one measured pixel, so the figures cover the box around it.',
    ]);
  });
});

it('a grid across the 180° meridian counts both of its parts', () => {
  // Taveuni in Fiji: 0.1° on either side of the meridian, 21.3 by 11.1 km.
  const bbox: Bbox = [179.9, -17, -179.9, -16.9];
  const grid = {
    bbox,
    height: 2,
    width: 4,
    pixelM: 5320,
    parts: [
      { bbox: [179.9, -17, 180, -16.9], column: 0, width: 2 },
      { bbox: [-180, -17, -179.9, -16.9], column: 2, width: 2 },
    ],
  } as const;
  const measured = measuredArea(areaOf(bbox, { widthKm: 21.3, heightKm: 11.1 }), grid);
  const areas = areasByCode(measured, Uint8Array.of(1, 1, 2, 2, 1, 1, 2, 2));
  // 0.2° of longitude at 16.95° S are 106.5 km a degree, and 0.1° of latitude is 11.07 km.
  expect(measured.areaKm2).toBeCloseTo(235.8, 0);
  expect(areas.get(1)).toBeCloseTo(areas.get(2) ?? 0, 9);
});
