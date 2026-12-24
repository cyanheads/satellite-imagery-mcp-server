/**
 * @fileoverview Tests of ground newly dark to radar, on scenes worked out by hand. Backscatter is written in decibels.
 * @module tests/services/raster/radar-change.test
 */

import { describe, expect, it } from 'vitest';
import type { Grid } from '@/services/geo/grid.js';
import { newWaterByRadar } from '@/services/raster/radar-change.js';
import type { RadarChangeInput } from '@/services/types.js';
import { cellsOf, drawn } from '../../helpers/cells.js';
import { type CellSize, gridAt } from '../../helpers/grids.js';

/** Around Paiporta, Spain. */
const VALENCIA = [-0.42, 39.42] as const;

/** Symbols of the exclusion codes: compared, cloud, no data, permanent water, steep terrain. */
const REASONS = '.CNWS';

const power = (decibels: number) => 10 ** (decibels / 10);

/** What a scene holds beyond flat, dry, fully measured ground at -16 dB on both dates. One value for the whole grid or one per cell. */
interface Scene {
  after?: number | readonly number[];
  before?: number | readonly number[];
  elevation?: readonly number[];
  elevationValid?: readonly number[];
  months?: readonly number[];
  validAfter?: readonly number[];
  validBefore?: readonly number[];
}

function changeOf(grid: Grid, scene: Scene) {
  const cells = grid.width * grid.height;
  const all = (value: number) => Array<number>(cells).fill(value);
  const vhOf = (decibels: number | readonly number[] = -16) =>
    Float32Array.from(typeof decibels === 'number' ? all(decibels) : decibels, power);
  const input: RadarChangeInput = {
    grid,
    before: {
      grid,
      bands: [vhOf(scene.before)],
      valid: Uint8Array.from(scene.validBefore ?? all(1)),
    },
    after: {
      grid,
      bands: [vhOf(scene.after)],
      valid: Uint8Array.from(scene.validAfter ?? all(1)),
    },
    elevation: Float32Array.from(scene.elevation ?? all(12)),
    elevationValid: Uint8Array.from(scene.elevationValid ?? all(1)),
    seasonality: Uint8Array.from(scene.months ?? all(0)),
  };
  const { classes, excluded, kind } = newWaterByRadar(input);
  expect(kind).toBe('new_water_radar');
  return { dark: drawn(classes, grid.width), left: drawn(excluded, grid.width, REASONS) };
}

describe('newWaterByRadar, on cells wider than the smoothing', () => {
  // Cells of 60 m: no other center lies within 50 m, so every cell is judged alone.
  const WIDE = { eastM: 60, southM: 60 };

  it('marks groups of more than 8 cells whose decibels grew by more than a quarter', () => {
    // -16 dB before. D: -21 dB, a ratio of 1.3125. E: -20 dB, exactly 1.25. G: -20.01 dB, just above.
    const rows = [
      'DDD...DDDD..EEEE',
      'DDD...DDDD..EEEE',
      'DDD.........EEEE',
      '...D............',
      '................',
      'GGGG......DDDDDD',
      'GGGG......DDDDDD',
      'GGGG............',
    ];
    const decibels = new Map([
      ['D', -21],
      ['E', -20],
      ['G', -20.01],
    ]);
    const after = cellsOf(rows, (symbol) => decibels.get(symbol) ?? -16);
    const { dark, left } = changeOf(gridAt(VALENCIA, [16, 8], WIDE), { after });
    // The block of 9 takes its diagonal neighbor along. The block of 8 is dropped.
    expect(dark).toEqual([
      '###.............',
      '###.............',
      '###.............',
      '...#............',
      '................',
      '####......######',
      '####......######',
      '####............',
    ]);
    expect(new Set(left)).toEqual(new Set(['................']));
  });

  it('leaves out cells without a value on either date, and permanent water', () => {
    // B: masked before. A: masked after. Z: no signal after, U: none before. 9 to 12: months with water. X: 255, no data in the water layer.
    const rows = ['BAZU..', '9012XX', '......'];
    const at = (symbol: string, value: number, other: number) =>
      cellsOf(rows, (cell) => (cell === symbol ? value : other));
    const months = new Map([
      ['9', 9],
      ['0', 10],
      ['1', 11],
      ['2', 12],
      ['X', 255],
    ]);
    const { dark, left } = changeOf(gridAt(VALENCIA, [6, 3], WIDE), {
      after: at('Z', -Infinity, -25),
      before: at('U', -Infinity, -16),
      validBefore: at('B', 0, 1),
      validAfter: at('A', 0, 1),
      months: cellsOf(rows, (symbol) => months.get(symbol) ?? 0),
    });
    expect(left).toEqual(['NNNN..', '.WWW..', '......']);
    // Everything compared went dark, and nothing that was left out is marked with it.
    expect(dark).toEqual(['....##', '#...##', '######']);
  });

  it('names the first reason that applies: no data, then permanent water, then steep terrain', () => {
    // A cliff of 100 m between the fourth and the fifth column is steep on both of its sides.
    const columns = Array.from({ length: 24 }, (_, cell) => cell % 8);
    const { left } = changeOf(gridAt([-65, -20], [8, 3], WIDE), {
      elevation: columns.map((column) => (column < 4 ? 0 : 100)),
      months: columns.map((_, cell) => (cell === 3 || cell === 4 ? 12 : 0)),
      validBefore: columns.map((_, cell) => (cell === 3 ? 0 : 1)),
    });
    expect(left).toEqual(['...NW...', '...SS...', '...SS...']);
  });

  it.each([
    ['above 0 dB', 1],
    ['at exactly 0 dB', 0],
  ])('never marks ground that was %s before', (_, before) => {
    // Dividing decibels says nothing there: the sign of the earlier value turns the ratio around.
    const { dark, left } = changeOf(gridAt(VALENCIA, [4, 3], WIDE), { before, after: 3 });
    expect(dark).toEqual(['....', '....', '....']);
    expect(left).toEqual(['....', '....', '....']);
  });

  it('does not mark ground that got brighter', () => {
    const { dark } = changeOf(gridAt(VALENCIA, [4, 3], WIDE), { before: -21, after: -16 });
    expect(dark).toEqual(['....', '....', '....']);
  });
});

describe('newWaterByRadar, on slopes', () => {
  /** Ground left out on a grid of `columns` by `rows` cells, whose heights in meters follow from column and row. */
  function steepOn(
    cell: CellSize,
    [columns, rows]: readonly [number, number],
    heightOf: (column: number, row: number) => number,
    latitude = 39.42,
  ) {
    const elevation = Array.from({ length: columns * rows }, (_, index) =>
      heightOf(index % columns, Math.floor(index / columns)),
    );
    return changeOf(gridAt([20, latitude], [columns, rows], cell), { elevation }).left;
  }
  const FIVE = [5, 5] as const;
  const ALL = Array(5).fill('SSSSS');
  const NONE = Array(5).fill('.....');
  const SQUARE = { eastM: 60, southM: 60 };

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
      expect(steepOn({ eastM: cellM, southM: cellM }, FIVE, heightOf)).toEqual(expected);
    }
  });

  it('measures the run on the ground, where a degree of longitude shrinks towards the pole', () => {
    // 2.4 m a cell is 4% over 60 m and 8% over 30 m.
    const east = (column: number) => 2.4 * column;
    const south = (_: number, row: number) => 2.4 * row;
    for (const latitude of [0, 60, -75]) {
      expect(steepOn(SQUARE, FIVE, east, latitude)).toEqual(NONE);
      expect(steepOn({ eastM: 30, southM: 60 }, FIVE, east, latitude)).toEqual(ALL);
      expect(steepOn({ eastM: 60, southM: 30 }, FIVE, east, latitude)).toEqual(NONE);
      expect(steepOn({ eastM: 60, southM: 30 }, FIVE, south, latitude)).toEqual(ALL);
      expect(steepOn({ eastM: 30, southM: 60 }, FIVE, south, latitude)).toEqual(NONE);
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
    expect(hillside(10, 60)).toBe(`${'.'.repeat(17)}${'S'.repeat(26)}${'.'.repeat(17)}`);
    expect(hillside(30, 20)).toBe(`${'.'.repeat(6)}${'S'.repeat(8)}${'.'.repeat(6)}`);
  });

  it('marks the cells 30 m from a single raised one, and not its neighbors', () => {
    // 3.2 m over the 60 m from one side to the other is 5.3%.
    const raised = (column: number, row: number) => (column === 6 && row === 6 ? 3.2 : 0);
    const level = '.............';
    const row = (cells: ReadonlyMap<number, string>) =>
      Array.from({ length: 13 }, (_, index) => cells.get(index) ?? level);
    expect(steepOn({ eastM: 10, southM: 10 }, [13, 13], raised)).toEqual(
      row(
        new Map([
          [3, '......S......'],
          [6, '...S.....S...'],
          [9, '......S......'],
        ]),
      ),
    );
    // On cells of 15 m that is two cells, and on cells of 10 by 30 m three columns and one row.
    expect(steepOn({ eastM: 15, southM: 15 }, [13, 13], raised)).toEqual(
      row(
        new Map([
          [4, '......S......'],
          [6, '....S...S....'],
          [8, '......S......'],
        ]),
      ),
    );
    expect(steepOn({ eastM: 10, southM: 30 }, [13, 13], raised)).toEqual(
      row(
        new Map([
          [5, '......S......'],
          [6, '...S.....S...'],
          [7, '......S......'],
        ]),
      ),
    );
  });

  it('takes the neighboring cells where a cell is wider than 30 m', () => {
    // One column 7 m higher. Beside it the rise is 7 m over 120 m, 5.8%, and across its own top it is 0.
    const bank = (column: number) => (column === 2 ? 7 : 0);
    expect(steepOn(SQUARE, FIVE, bank)).toEqual(Array(5).fill('.S.S.'));
  });

  it('judges ground without elevation, and measures beside it from the cell itself', () => {
    // Heights rise 4%. The gap of two cells holds a value that would be a cliff.
    const cells = Array.from({ length: 25 }, (_, index) => index);
    const isGap = (index: number) => index === 12 || index === 13;
    const elevation = cells.map((index) => (isGap(index) ? -9999 : 2.4 * (index % 5)));
    const elevationValid = cells.map((index) => (isGap(index) ? 0 : 1));
    const grid = gridAt(VALENCIA, [5, 5], SQUARE);
    expect(changeOf(grid, { elevation, elevationValid }).left).toEqual(NONE);
  });
});

describe('newWaterByRadar, smoothing within 50 m', () => {
  it('averages power, not decibels', () => {
    // Nine cells of 10 m, all within reach of each other. Before -10 dB, so the limit is a mean power of 0.0562 (-12.5 dB).
    const grid = gridAt(VALENCIA, [3, 3], { eastM: 10, southM: 10 });
    const mixed = (dark: number) => [-10, -10, -10, -10, -10, dark, dark, dark, dark];
    // (5 × 0.1 + 4 × 0.01) / 9 = 0.06. The mean of the decibels would be -14.4.
    expect(changeOf(grid, { before: -10, after: mixed(-20) }).dark).toEqual(['...', '...', '...']);
    // (5 × 0.1 + 4 × 0.0001) / 9 = 0.0556. Every cell sees the same mean.
    expect(changeOf(grid, { before: -10, after: mixed(-40) }).dark).toEqual(['###', '###', '###']);
  });

  it('counts a cell without a value on one date toward neither average', () => {
    // Ten cells within 42 m. The first is bright after and masked before, so it says nothing about the other nine.
    const grid = gridAt(VALENCIA, [5, 2], { eastM: 10, southM: 10 });
    const after = [20, ...Array<number>(9).fill(-13)];
    const validBefore = [0, ...Array<number>(9).fill(1)];
    expect(changeOf(grid, { before: -10, after, validBefore })).toEqual({
      dark: ['.####', '#####'],
      left: ['N....', '.....'],
    });
  });

  it('counts permanent water toward the averages', () => {
    // One cell of permanent water at 0 dB: (1 + 9 × 0.04) / 10 = 0.136 is brighter than the 0.1 before.
    const grid = gridAt(VALENCIA, [5, 2], { eastM: 10, southM: 10 });
    const after = [0, ...Array<number>(9).fill(-14)];
    const months = [12, ...Array<number>(9).fill(0)];
    expect(changeOf(grid, { before: -10, after, months })).toEqual({
      dark: ['.....', '.....'],
      left: ['W....', '.....'],
    });
  });

  it('reaches 50 m along a row and along a column, the cell at exactly 50 m included', () => {
    // From cell 20 on the power fell from 0.1 to 0.05. The limit, 0.0562, allows 12% of bright cells: 1 of 11.
    const cell = { eastM: 10, southM: 10 };
    const after = Array.from({ length: 40 }, (_, index) => (index < 20 ? -10 : -13.0103));
    // Cell 24 sees cells 19 to 29, one of them bright. Cell 23 sees two.
    const expected = `${'.'.repeat(24)}${'#'.repeat(16)}`;
    const row = changeOf(gridAt(VALENCIA, [40, 1], cell), { before: -10, after });
    const column = changeOf(gridAt(VALENCIA, [1, 40], cell), { before: -10, after });
    expect(row.dark.join('')).toBe(expected);
    expect(column.dark.join('')).toBe(expected);
  });

  it('averages over a circle, not over a square', () => {
    // From column 20 on -26 dB, west of it -16 dB as before. A mean of -20 dB takes 33.1% of bright cells.
    // Of the 81 cells in the circle, column 21 sees 26 bright ones (32.1%) and column 20 sees 35. In a square column 21 would see 36.4%.
    const grid = gridAt(VALENCIA, [40, 30], { eastM: 9.99, southM: 9.99 });
    const after = Array.from({ length: 1200 }, (_, cell) => (cell % 40 < 20 ? -16 : -26));
    const { dark } = changeOf(grid, { after });
    // Away from the top and the bottom edge, which cut the circle.
    expect(new Set(dark.slice(5, 25))).toEqual(new Set([`${'.'.repeat(21)}${'#'.repeat(19)}`]));
  });
});
