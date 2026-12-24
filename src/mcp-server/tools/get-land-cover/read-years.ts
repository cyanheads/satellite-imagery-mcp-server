/**
 * @fileoverview Reads the land cover maps of several years and keeps those that arrive.
 * @module mcp-server/tools/get-land-cover/read-years
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { McpError } from '@cyanheads/mcp-ts-core/errors';
import { readFailure, workInTurn } from '@/mcp-server/tools/shared/in-turn.js';
import type { Grid } from '@/services/geo/grid.js';
import { LIMITS } from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import { withRasterSlot } from '@/services/shared/raster-gate.js';
import type { ResolvedArea } from '@/services/types.js';

/** The map of one year. All years of an area share one grid. */
export interface MapYear {
  /** Class codes for the whole box of the area, as the maps store them. */
  readonly codes: Uint8Array;
  readonly grid: Grid;
  readonly year: number;
}

/** What one call read. */
export interface MapYears {
  /** What the source threw for the years that failed. Years the time did not reach have no entry. */
  readonly failures: readonly McpError[];
  /** In the order asked for. */
  readonly maps: readonly MapYear[];
}

/**
 * Reads the maps in one raster slot. A year that fails, or that the time does not reach, is left out.
 * @throws `server_busy`, and the budget's abort reason when the time was up before a slot opened
 */
export async function readYears(
  years: readonly number[],
  area: ResolvedArea,
  budget: CallBudget,
  ctx: Context,
): Promise<MapYears> {
  const failures: McpError[] = [];
  const readYear = async (year: number, shared: CallBudget): Promise<MapYear | undefined> => {
    try {
      const { classes, grid } = await getServices().landCover.year(area, year, shared, ctx);
      return { codes: classes, grid, year };
    } catch (error) {
      failures.push(readFailure(error, shared));
      return;
    }
  };
  const maps = await withRasterSlot(budget, () =>
    workInTurn(years, LIMITS.readsAtOnce, budget, readYear),
  );
  return { failures, maps: maps.filter((map) => map !== undefined) };
}
