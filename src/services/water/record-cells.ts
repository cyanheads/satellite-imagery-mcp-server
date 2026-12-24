/**
 * @fileoverview What the surface water record says about one cell: how often it held water.
 * @module services/water/record-cells
 */

import { bytesFrom } from '@/services/raster/pixel-values.js';
import { THRESHOLDS, WATER_TRANSITIONS } from '@/services/reference/reference-tables.js';
import type { LayerStack } from '@/services/types.js';

/** The layers these functions go by, in the order they are read. */
export const RECORD_LAYERS = ['water_transitions', 'water_occurrence'] as const;

/** Code of water that was there from the start to the end of the record. */
const PERMANENT = WATER_TRANSITIONS.indexOf('permanent') + 1;

/** Share of the observations in which a cell held water, in percent. The open sea has no figure and is permanent water in the transitions layer, so it holds water at all times. `undefined` outside the record. */
export function occurrenceOf(transition: number, occurrence: number): number | undefined {
  if (occurrence <= THRESHOLDS.waterOccurrenceMax) return occurrence;
  return transition === PERMANENT ? 100 : undefined;
}

/**
 * True when the record says how often any cell of a grid held water. A tile can lie over ground it has no figure for.
 * @param stack `RECORD_LAYERS` on a grid.
 */
export function hasFigure({ bands: [transitions, occurrence], valid }: LayerStack): boolean {
  if (!transitions || !occurrence) throw new Error('The water record was read without a layer.');
  return valid.some(
    (held, cell) =>
      held === 1 && occurrenceOf(transitions[cell] ?? 0, occurrence[cell] ?? 0) !== undefined,
  );
}

/**
 * `occurrenceOf` every cell, or 0 where the record says nothing.
 * @param stack `RECORD_LAYERS` on a grid.
 */
export function occurrenceOnGrid({ bands, valid }: LayerStack): Uint8Array {
  const [transitions, occurrence] = bands;
  if (!transitions || !occurrence) throw new Error('The water record was read without a layer.');
  return bytesFrom(occurrence, (stored, cell) =>
    valid[cell] === 1 ? (occurrenceOf(transitions[cell] ?? 0, stored) ?? 0) : 0,
  );
}
