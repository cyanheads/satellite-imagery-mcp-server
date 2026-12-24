/**
 * @fileoverview Sums up the surface water record of an area: where water was from 1984 to 2020, and how it changed.
 * @module services/water/water-record-service
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { insideOf, measureGrid, rowCellAreasM2 } from '@/services/geo/grid.js';
import {
  DATES,
  THRESHOLDS,
  WATER_RECORD_CREDIT,
  WATER_TRANSITION_CODES,
} from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import type {
  LayerStack,
  ResolvedArea,
  WaterRecord,
  WaterRecordService,
} from '@/services/types.js';
import { occurrenceOf, RECORD_LAYERS } from '@/services/water/record-cells.js';

/** Ground size of one pixel of the record in meters. */
const RECORD_PIXEL_M = 30;

/** Ground of an area by what the record says about it. */
interface Tally {
  everM2: number;
  recordedM2: number;
  totalM2: number;
  /** Square meters by code of the transitions layer. */
  transitionsM2: Map<number, number>;
  usualM2: number;
}

/** The record as `PixelService.readStatic` returns it. */
export class SurfaceWaterRecordService implements WaterRecordService {
  /**
   * Square kilometers, unrounded, over the geometry of the area, or over its box without one.
   * @throws what `readStatic` throws, `source_unavailable` among it
   */
  async read(area: ResolvedArea, budget: CallBudget, ctx: Context): Promise<WaterRecord> {
    const grid = measureGrid(area, RECORD_PIXEL_M);
    const stack = await getServices().pixels.readStatic(RECORD_LAYERS, grid, budget, ctx);
    const { everM2, recordedM2, totalM2, transitionsM2, usualM2 } = tallyOf(stack, area);
    return {
      from: DATES.waterRecordFrom,
      to: DATES.waterRecordTo,
      covers: totalM2 > 0 ? (100 * recordedM2) / totalM2 : 0,
      everWaterKm2: everM2 / 1e6,
      usualWaterKm2: usualM2 / 1e6,
      classes: Array.from(WATER_TRANSITION_CODES, ([code, name]) => ({
        class: name,
        km2: (transitionsM2.get(code) ?? 0) / 1e6,
      })),
      credit: WATER_RECORD_CREDIT,
    };
  }
}

/** Adds up the ground of an area. */
function tallyOf({ bands, grid, valid }: LayerStack, area: ResolvedArea): Tally {
  const [transitions, occurrence] = bands;
  if (!transitions || !occurrence) throw new Error('The water record was read without a layer.');
  const inside = insideOf(grid, area);
  const tally: Tally = {
    everM2: 0,
    recordedM2: 0,
    totalM2: 0,
    transitionsM2: new Map(),
    usualM2: 0,
  };
  for (const [row, cellM2] of rowCellAreasM2(grid).entries()) {
    for (let cell = row * grid.width; cell < (row + 1) * grid.width; cell++) {
      if (inside?.[cell] === 0) continue;
      tally.totalM2 += cellM2;
      const transition = transitions[cell] ?? 0;
      const percent = occurrenceOf(transition, occurrence[cell] ?? 0);
      if (valid[cell] !== 1 || percent === undefined) continue;
      tally.recordedM2 += cellM2;
      if (percent >= THRESHOLDS.everWaterPercent) tally.everM2 += cellM2;
      if (percent >= THRESHOLDS.usualWaterPercent) tally.usualM2 += cellM2;
      const { transitionsM2 } = tally;
      transitionsM2.set(transition, (transitionsM2.get(transition) ?? 0) + cellM2);
    }
  }
  return tally;
}
