/**
 * @fileoverview Tests of the figures of land cover maps, worked out by hand on a few cells.
 * @module tests/mcp-server/tools/get-land-cover/cover-figures.test
 */

import { describe, expect, it } from 'vitest';
import {
  coverChange,
  coverOf,
  isClassCode,
} from '@/mcp-server/tools/get-land-cover/cover-figures.js';
import type { MeasuredArea } from '@/mcp-server/tools/shared/measured-area.js';
import { CODE } from '../../../helpers/land-cover-maps.js';

const { cloud, crops, noData, trees, water } = CODE;

/** An area on rows of cells of the given sizes in square kilometers. */
function areaOf(
  rowsKm2: readonly number[],
  columns: number,
  inside?: readonly number[],
): MeasuredArea {
  const height = rowsKm2.length;
  const bbox = [0, 0, columns, height] as const;
  const sizeOf = (cell: number) => rowsKm2[Math.floor(cell / columns)] ?? 0;
  const cells = Array.from({ length: columns * height }, (_, cell) => cell);
  return {
    areaKm2: cells
      .filter((cell) => inside?.[cell] !== 0)
      .reduce((sum, cell) => sum + sizeOf(cell), 0),
    cellAreasM2: Float64Array.from(rowsKm2, (km2) => km2 * 1e6),
    grid: { bbox, height, width: columns, parts: [{ bbox, column: 0, width: columns }], pixelM: 1 },
    ...(inside && { inside: Uint8Array.from(inside) }),
  };
}

/** Classes that have ground, as `name km2 percent`. */
const withGround = ({ classes }: ReturnType<typeof coverOf>) =>
  classes.filter(({ km2 }) => km2 > 0).map((one) => `${one.class} ${one.km2} ${one.percent}`);
/** Classes with ground in either map, as `name first last change`. */
const moved = (change: ReturnType<typeof coverChange>) =>
  change
    .filter(({ first_km2, last_km2 }) => first_km2 + last_km2 > 0)
    .map((one) => `${one.class} ${one.first_km2} ${one.last_km2} ${one.change_km2}`);

describe('isClassCode', () => {
  it('is true for the eight codes of the maps that stand for a class', () => {
    const codes = Array.from({ length: 256 }, (_, code) => code);
    expect(codes.filter(isClassCode)).toEqual([1, 2, 4, 5, 7, 8, 9, 11]);
    expect(isClassCode()).toBe(false);
  });
});

describe('coverOf', () => {
  it('counts each cell with the size of its row', () => {
    // Cells of 1 square kilometer in the north and of 2 in the south, 12 in all.
    const area = areaOf([1, 2], 4);
    const codes = Uint8Array.from([
      ...[water, water, crops, noData],
      ...[crops, crops, trees, cloud],
    ]);
    const cover = coverOf(codes, area);
    // Crops 1 + 4, water 1 + 1, trees 2: 9 of 12 are mapped.
    expect(cover.mapped_percent).toBe(75);
    expect(withGround(cover)).toEqual(['crops 5 55.6', 'water 2 22.2', 'trees 2 22.2']);
    expect(cover.classes).toHaveLength(8);
  });

  it('counts the cells of a geometry alone', () => {
    const area = areaOf([1, 1], 2, [1, 0, 1, 0]);
    const cover = coverOf(Uint8Array.from([water, crops, noData, crops]), area);
    expect(cover.mapped_percent).toBe(50);
    expect(withGround(cover)).toEqual(['water 1 100']);
  });

  it('has no classes when no cell of the area is mapped, even with a map around it', () => {
    const area = areaOf([1], 3, [1, 1, 0]);
    expect(coverOf(Uint8Array.from([noData, cloud, water]), area)).toEqual({
      mapped_percent: 0,
      classes: [],
    });
  });

  it('gives two decimals below 100 square kilometers and one from there on', () => {
    const area = areaOf([123.456, 1.2345], 1);
    const { classes } = coverOf(Uint8Array.from([water, crops]), area);
    expect(classes.slice(0, 2)).toEqual([
      { class: 'water', km2: 123.5, percent: 99 },
      { class: 'crops', km2: 1.23, percent: 1 },
    ]);
  });
});

describe('coverChange', () => {
  it('compares the cells that have a class in both maps, by the size of their rows', () => {
    const area = areaOf([1, 2], 3);
    const first = Uint8Array.from([...[water, water, cloud], ...[crops, crops, trees]]);
    const last = Uint8Array.from([...[water, crops, trees], ...[water, noData, trees]]);
    // Cells 3 and 5 are left out. Water loses a cell of 1 and gains one of 2.
    const change = coverChange(first, last, area);
    expect(moved(change)).toEqual(['water 2 3 1', 'trees 2 2 0', 'crops 2 1 -1']);
    expect(change).toHaveLength(8);
  });

  it('leaves the ground outside a geometry out', () => {
    const area = areaOf([1], 3, [0, 1, 1]);
    const change = coverChange(
      Uint8Array.from([water, water, water]),
      Uint8Array.from([crops, crops, water]),
      area,
    );
    expect(moved(change)).toEqual(['water 2 1 -1', 'crops 0 1 1']);
  });

  it('is empty when no cell has a class in both', () => {
    const area = areaOf([1], 3);
    const [first, last] = [Uint8Array.of(water, noData, cloud), Uint8Array.of(cloud, crops, trees)];
    expect(coverChange(first, last, area)).toEqual([]);
  });

  it('gives zero for a class that stayed the same, never a negative zero', () => {
    const codes = Uint8Array.of(water, crops);
    const change = coverChange(codes, codes, areaOf([1], 2));
    expect(change.every(({ change_km2 }) => Object.is(change_km2, 0))).toBe(true);
  });

  it('is rounded from the exact areas', () => {
    // 31 and 34 cells of 0.004 square kilometers: 0.124 and 0.136.
    const strip = (cells: number) =>
      Uint8Array.from({ length: 100 }, (_, cell) => (cell < cells ? water : crops));
    const [ofWater] = coverChange(strip(31), strip(34), areaOf([0.004], 100));
    expect(ofWater).toEqual({ class: 'water', first_km2: 0.12, last_km2: 0.14, change_km2: 0.01 });
  });
});
