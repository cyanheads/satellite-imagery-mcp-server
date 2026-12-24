/**
 * @fileoverview Tests of steep ground, on heights worked out by hand.
 * @module tests/services/raster/slope.test
 */

import { describe, expect, it } from 'vitest';
import { type SteepRule, steepGround } from '@/services/raster/slope.js';
import { drawn } from '../../helpers/cells.js';
import { type CellSize, gridAt } from '../../helpers/grids.js';

/** The rule of open water. */
const RULE: SteepRule = { abovePercent: 5, reachM: 30 };

const FIVE = [5, 5] as const;
const ALL = Array(5).fill('#####');
const NONE = Array(5).fill('.....');
const SQUARE = { eastM: 60, southM: 60 };

/** Steep ground on a grid of `columns` by `rows` cells, whose heights in meters follow from column and row. */
function steepOn(
  cell: CellSize,
  [columns, rows]: readonly [number, number],
  heightOf: (column: number, row: number) => number | undefined,
  { latitude = 39.42, rule = RULE } = {},
) {
  const heights = Array.from({ length: columns * rows }, (_, index) =>
    heightOf(index % columns, Math.floor(index / columns)),
  );
  const steep = steepGround(
    {
      // Ground without elevation holds a value that would be a cliff.
      elevation: Float32Array.from(heights, (height) => height ?? -9999),
      elevationValid: Uint8Array.from(heights, (height) => (height === undefined ? 0 : 1)),
      grid: gridAt([20, latitude], [columns, rows], cell),
    },
    rule,
  );
  return drawn(steep, columns);
}

describe('steepGround', () => {
  it.each([
    ['4.9% to the east', 0.049, 0, NONE],
    ['5.1% to the east', 0.051, 0, ALL],
    ['5.1% to the south', 0, 0.051, ALL],
    ['5.1% to the west', -0.051, 0, ALL],
    ['3% to the east and 3% to the south, 4.2% together', 0.03, 0.03, NONE],
    ['4% to the east and 4% to the south, 5.7% together', 0.04, 0.04, ALL],
  ])('judges a slope of %s up to the edges, on cells of any size', (_, east, south, expected) => {
    for (const cellM of [10, 30, 60]) {
      const heightOf = (column: number, row: number) => cellM * (east * column + south * row);
      const cell = { eastM: cellM, southM: cellM };
      expect(steepOn(cell, FIVE, heightOf)).toEqual(expected);
      // An even slope is the same over any distance.
      expect(steepOn(cell, FIVE, heightOf, { rule: { ...RULE, reachM: 90 } })).toEqual(expected);
    }
  });

  it('measures the run on the ground, where a degree of longitude shrinks towards the pole', () => {
    // 2.4 m a cell is 4% over 60 m and 8% over 30 m.
    const east = (column: number) => 2.4 * column;
    const south = (_: number, row: number) => 2.4 * row;
    for (const latitude of [0, 60, -75]) {
      expect(steepOn(SQUARE, FIVE, east, { latitude })).toEqual(NONE);
      expect(steepOn({ eastM: 30, southM: 60 }, FIVE, east, { latitude })).toEqual(ALL);
      expect(steepOn({ eastM: 60, southM: 30 }, FIVE, east, { latitude })).toEqual(NONE);
      expect(steepOn({ eastM: 60, southM: 30 }, FIVE, south, { latitude })).toEqual(ALL);
      expect(steepOn({ eastM: 30, southM: 60 }, FIVE, south, { latitude })).toEqual(NONE);
    }
  });

  it('finds the same steep ground on a grid of 10 m as on one of 30 m', () => {
    // Level for 150 m, then 300 m up at 6%, then level for 150 m. From 30 m on each side it is over 5% between 170 and 430 m.
    const heightAt = (eastM: number) => 0.06 * Math.min(300, Math.max(0, eastM - 150));
    const hillside = (cellM: number, columns: number) =>
      steepOn({ eastM: cellM, southM: cellM }, [columns, 1], (column) =>
        heightAt((column + 0.5) * cellM),
      )[0];
    // Centers from 175 to 425 m, and from 195 to 405 m.
    expect(hillside(10, 60)).toBe(`${'.'.repeat(17)}${'#'.repeat(26)}${'.'.repeat(17)}`);
    expect(hillside(30, 20)).toBe(`${'.'.repeat(6)}${'#'.repeat(8)}${'.'.repeat(6)}`);
  });

  it('marks the cells at the reach from a single raised one, and not its neighbors', () => {
    // 3.2 m over the 60 m from one side to the other is 5.3%.
    const raised = (column: number, row: number) => (column === 6 && row === 6 ? 3.2 : 0);
    const level = '.............';
    const row = (cells: ReadonlyMap<number, string>) =>
      Array.from({ length: 13 }, (_, index) => cells.get(index) ?? level);
    expect(steepOn({ eastM: 10, southM: 10 }, [13, 13], raised)).toEqual(
      row(
        new Map([
          [3, '......#......'],
          [6, '...#.....#...'],
          [9, '......#......'],
        ]),
      ),
    );
    // On cells of 15 m that is two cells, and on cells of 10 by 30 m three columns and one row.
    expect(steepOn({ eastM: 15, southM: 15 }, [13, 13], raised)).toEqual(
      row(
        new Map([
          [4, '......#......'],
          [6, '....#...#....'],
          [8, '......#......'],
        ]),
      ),
    );
    expect(steepOn({ eastM: 10, southM: 30 }, [13, 13], raised)).toEqual(
      row(
        new Map([
          [5, '......#......'],
          [6, '...#.....#...'],
          [7, '......#......'],
        ]),
      ),
    );
  });

  it('takes the neighboring cells where a cell is wider than the reach', () => {
    // One column 7 m higher. Beside it the rise is 7 m over 120 m, 5.8%, and across its own top it is 0.
    const bank = (column: number) => (column === 2 ? 7 : 0);
    expect(steepOn(SQUARE, FIVE, bank)).toEqual(Array(5).fill('.#.#.'));
  });

  it('takes ground without elevation for flat, and measures beside it from the cell itself', () => {
    // Heights rise 4%, with a gap of two cells in the third row.
    const heightOf = (column: number, row: number) =>
      row === 2 && (column === 2 || column === 3) ? undefined : 2.4 * column;
    expect(steepOn(SQUARE, FIVE, heightOf)).toEqual(NONE);
  });
});
