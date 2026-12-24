/**
 * @fileoverview Tests of ground newly dark to radar, on scenes worked out by hand. Backscatter is written in decibels.
 * @module tests/services/raster/radar-change.test
 */

import { describe, expect, it } from 'vitest';
import type { Grid } from '@/services/geo/grid.js';
import { newWaterByRadar } from '@/services/raster/radar-change.js';
import type { RadarChangeInput } from '@/services/types.js';
import { cellsOf, drawn } from '../../helpers/cells.js';
import { gridAt } from '../../helpers/grids.js';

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
  /** Ground left out on 30 by 30 cells of 10 m, whose heights in meters follow from column and row. */
  function leftOn(heightOf: (column: number, row: number) => number | undefined) {
    const heights = Array.from({ length: 900 }, (_, cell) =>
      heightOf(cell % 30, Math.floor(cell / 30)),
    );
    return changeOf(gridAt(VALENCIA, [30, 30], { eastM: 10, southM: 10 }), {
      // Ground without elevation holds a value that would be a cliff.
      elevation: heights.map((height) => height ?? -9999),
      elevationValid: heights.map((height) => (height === undefined ? 0 : 1)),
    }).left;
  }
  const everywhere = (symbol: string) => Array(30).fill(symbol.repeat(30));

  it.each([
    ['judges a slope of 4.9 degrees', 0.0857, '.'],
    ['leaves out a slope of 5.1 degrees', 0.0893, 'S'],
  ])('%s', (_, rise, symbol) => {
    expect(leftOn((column) => 10 * rise * column)).toEqual(everywhere(symbol));
    expect(leftOn((_column, row) => -10 * rise * row)).toEqual(everywhere(symbol));
  });

  it('judges level ground with trees and houses on it', () => {
    // Blocks of 30 m that stand 8 m above the fields, 90 m from one to the next. Over 60 m that is 13%, and over 180 m 4.4%.
    const isBlock = (cell: number) => cell % 9 < 3;
    const village = (column: number, row: number) => (isBlock(column) && isBlock(row) ? 8 : 0);
    expect(leftOn(village)).toEqual(everywhere('.'));
  });

  it('judges ground without elevation, and the ground beside it', () => {
    const gap = (column: number, row: number) =>
      column >= 12 && column < 16 && row >= 12 && row < 16 ? undefined : 0.4 * column;
    expect(leftOn(gap)).toEqual(everywhere('.'));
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
