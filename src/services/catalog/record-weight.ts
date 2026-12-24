/**
 * @fileoverview The weight of catalog records, and of all else that has an outline, in the caches that keep them.
 * @module services/catalog/record-weight
 */

import type { MultiPolygonRings } from '@/services/types.js';

/** Something with an outline, such as a catalog record. */
interface Outlined {
  readonly footprint: MultiPolygonRings;
}

/** Positions of an outline that take as much memory as the rest of a record, about 2 KB. */
const POSITIONS_PER_RECORD = 30;

/** Positions of an outline, over all its rings. A satellite scene has about five, and an upload can have thousands. */
export function positionsIn({ footprint }: Outlined): number {
  return footprint.reduce((sum, ring) => sum + ring.length, 0);
}

/** Records, with every `POSITIONS_PER_RECORD` positions of their outlines counted as another one. A weight of 1,000 stands for about 2 MB. */
export function weightOf(records: readonly Outlined[]): number {
  return records.reduce((sum, one) => sum + 1 + positionsIn(one) / POSITIONS_PER_RECORD, 0);
}
