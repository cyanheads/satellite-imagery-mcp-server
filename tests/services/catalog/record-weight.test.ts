/**
 * @fileoverview Tests of the weight that records have in a cache.
 * @module tests/services/catalog/record-weight.test
 */

import { describe, expect, it } from 'vitest';
import { positionsIn, weightOf } from '@/services/catalog/record-weight.js';
import type { CatalogRecord, Position } from '@/services/types.js';

const CORNER: Position = [-0.41, 39.42];
/** A record whose outline has rings of these many positions. */
const outlined = (...rings: number[]) =>
  ({
    footprint: rings.map((count) => Array.from({ length: count }, () => CORNER)),
  }) as unknown as CatalogRecord;

describe('the weight of records', () => {
  it('counts each record, and each 30 positions of its outline as another', () => {
    expect(weightOf([])).toBe(0);
    expect(weightOf([outlined(30)])).toBe(2);
    expect(weightOf([outlined(30), outlined(3000)])).toBe(103);
  });

  it('counts the positions of every ring', () => {
    expect(positionsIn(outlined(5, 20, 5))).toBe(30);
    expect(weightOf([outlined(5, 20, 5)])).toBe(2);
  });
});
