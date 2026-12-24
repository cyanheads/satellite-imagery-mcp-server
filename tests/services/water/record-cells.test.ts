/**
 * @fileoverview Tests of what one cell of the surface water record says.
 * @module tests/services/water/record-cells.test
 */

import { describe, expect, it } from 'vitest';
import { hasFigure, occurrenceOf, occurrenceOnGrid } from '@/services/water/record-cells.js';
import { gridAt } from '../../helpers/grids.js';

/** Codes of the transitions layer. */
const PERMANENT = 1;
const SEASONAL = 4;
/** What the occurrence layer stores where it has no figure. */
const NO_FIGURE = 255;

describe('occurrenceOf', () => {
  it.each([
    ['dry ground', 0, 0, 0],
    ['a pond that dries up', SEASONAL, 49, 49],
    ['a lake', PERMANENT, 100, 100],
    ['open sea, which has no figure', PERMANENT, NO_FIGURE, 100],
    ['ground outside the record', 0, NO_FIGURE, undefined],
    ['a figure above 100 on ground that is not permanent water', SEASONAL, 101, undefined],
  ])('of %s', (_, transition, occurrence, expected) => {
    expect(occurrenceOf(transition, occurrence)).toBe(expected);
  });
});

describe('hasFigure', () => {
  it.each([
    ['dry ground', [0, 0], [0, 0], [1, 1], true],
    ['the open sea', [PERMANENT, PERMANENT], [NO_FIGURE, NO_FIGURE], [1, 1], true],
    ['one cell among others without a figure', [0, 0], [NO_FIGURE, 12], [1, 1], true],
    ['a tile without any figure', [0, 0], [NO_FIGURE, NO_FIGURE], [1, 1], false],
    ['ground without a tile', [0, 0], [0, 0], [0, 0], false],
  ])('of %s', (_, transitions, occurrence, valid, expected) => {
    const stack = {
      grid: gridAt([-0.35, 39.33], [2, 1], { eastM: 30, southM: 30 }),
      bands: [Uint8Array.from(transitions), Uint8Array.from(occurrence)],
      valid: Uint8Array.from(valid),
    };
    expect(hasFigure(stack)).toBe(expected);
  });
});

describe('occurrenceOnGrid', () => {
  it('holds the share of every cell, 100 for the open sea, and 0 where the record says nothing', () => {
    // Around the Albufera, south of Valencia.
    const grid = gridAt([-0.35, 39.33], [6, 1], { eastM: 30, southM: 30 });
    const percent = occurrenceOnGrid({
      grid,
      bands: [
        Uint8Array.of(PERMANENT, SEASONAL, SEASONAL, PERMANENT, 0, PERMANENT),
        Uint8Array.of(100, 50, 1, NO_FIGURE, NO_FIGURE, 100),
      ],
      valid: Uint8Array.of(1, 1, 1, 1, 1, 0),
    });
    expect(Array.from(percent)).toEqual([100, 50, 1, 100, 0, 0]);
  });
});
