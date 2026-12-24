/**
 * @fileoverview What the undated layers say about the ground of an open water measurement, read within a time of its own, and what the notice says when one of them is missing.
 * @module mcp-server/tools/shared/terrain
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { ifReadable } from '@/mcp-server/tools/shared/in-turn.js';
import type { Grid } from '@/services/geo/grid.js';
import { ELEVATION_PIXEL_M, type Heights, steepGround } from '@/services/raster/slope.js';
import { sunlight } from '@/services/raster/sunlight.js';
import {
  SLOPE_CREDIT,
  THRESHOLDS,
  WATER_RECORD_CREDIT,
} from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import { type CallBudget, startCallBudget } from '@/services/shared/call-budget.js';
import type { Terrain } from '@/services/types.js';
import { hasFigure, occurrenceOnGrid, RECORD_LAYERS } from '@/services/water/record-cells.js';

/** A dataset the open water rule goes by besides the bands: the surface water record, or the elevation. */
export type TerrainLayer = 'elevation' | 'record';

/** What a result says about both datasets. */
export interface TerrainSources {
  /** Credit lines of those that hold a value on the grid. */
  readonly credits: readonly string[];
  /** Those that could not be read. */
  readonly missing: readonly TerrainLayer[];
}

/** The ground, and where it was read from. */
export interface TerrainReading extends TerrainSources {
  /** The ground as the sun lit it at the time of a pass, in ISO 8601. */
  readonly at: (takenAt: string) => Terrain;
}

const SEND_AGAIN = 'Send the same call again to read it.';

/**
 * Reads both datasets side by side on the grid of a measurement. One that fails, or does not come within `waitMs`, is missing for the whole call.
 * @throws the budget's abort reason when the caller left or the call's own time is up
 */
export async function readTerrain(
  grid: Grid,
  waitMs: number,
  budget: CallBudget,
  ctx: Context,
): Promise<TerrainReading> {
  const { pixels } = getServices();
  using wait = startCallBudget(budget.signal, waitMs);
  const [record, relief] = await Promise.all([
    ifReadable(wait, () => pixels.readStatic(RECORD_LAYERS, grid, wait, ctx)),
    ifReadable(wait, () => pixels.readStatic(['elevation'], grid, wait, ctx)),
  ]);
  const occurrence = record && occurrenceOnGrid(record);
  const heights: Heights | undefined = relief && {
    elevation: new Float32Array(relief.bands[0] ?? []),
    elevationValid: relief.valid,
    grid,
  };
  const steep =
    heights &&
    steepGround(heights, {
      abovePercent: THRESHOLDS.waterMaxSlopePercent,
      reachM: ELEVATION_PIXEL_M,
    });
  return {
    credits: [
      ...(record && hasFigure(record) ? [WATER_RECORD_CREDIT] : []),
      ...(relief?.valid.includes(1) ? [SLOPE_CREDIT] : []),
    ],
    missing: [...(record ? [] : ['record' as const]), ...(relief ? [] : ['elevation' as const])],
    at: (takenAt) => ({
      ...(occurrence && { occurrence }),
      ...(steep && { slopes: { isSunlit: sunlight(heights, takenAt), steep } }),
    }),
  };
}

/**
 * Says what the answer is without because a dataset could not be read. Empty when nothing is missing.
 * @param figures What the tool calls its figures.
 * @param isRecordLeftOut True when `water_record` is missing from the answer.
 */
export function unreadNotices(
  missing: readonly TerrainLayer[],
  figures: 'the change' | 'the rows',
  isRecordLeftOut = false,
): string[] {
  const withoutRecord = [
    ...(isRecordLeftOut ? ['water_record is left out'] : []),
    ...(missing.includes('record')
      ? [`${figures} can miss water under sun glint or on shaded slopes`]
      : []),
  ];
  return [
    ...(withoutRecord.length > 0
      ? [
          `The surface water record could not be read, so ${withoutRecord.join(' and ')}. ${SEND_AGAIN}`,
        ]
      : []),
    ...(missing.includes('elevation')
      ? [
          `The elevation data could not be read, so ${figures} can count shaded slopes as water. ${SEND_AGAIN}`,
        ]
      : []),
  ];
}
