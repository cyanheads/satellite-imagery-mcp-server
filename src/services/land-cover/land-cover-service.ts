/**
 * @fileoverview Reads the annual land cover maps on the measurement grid of an area.
 * @module services/land-cover/land-cover-service
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { type Grid, measureGrid } from '@/services/geo/grid.js';
import { bytesFrom } from '@/services/raster/pixel-values.js';
import { getServices } from '@/services/registry.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import type { LandCoverService, ResolvedArea } from '@/services/types.js';

/** Ground size of one map pixel in meters. */
const MAP_PIXEL_M = 10;

/** The maps as `PixelService.readStatic` returns them. */
export class AnnualLandCoverService implements LandCoverService {
  /**
   * Class codes of one map year for the whole box of the area. 0 is no data and 10 is cloud; the codes of the classes are in `LAND_COVER`.
   * @param year A year from `DATES.landCoverFirstYear` to `DATES.landCoverLastYear`.
   * @throws what `readStatic` throws, `source_unavailable` among it
   */
  async year(
    area: ResolvedArea,
    year: number,
    budget: CallBudget,
    ctx: Context,
  ): Promise<{ classes: Uint8Array; grid: Grid }> {
    const grid = measureGrid(area, MAP_PIXEL_M);
    const { bands, valid } = await getServices().pixels.readStatic(
      [{ landCoverYear: year }],
      grid,
      budget,
      ctx,
    );
    const [codes] = bands;
    // Pixels that no map tile supplied count as no data, whatever the array holds there.
    const classes = bytesFrom(valid, (isValid, cell) => (isValid ? (codes?.[cell] ?? 0) : 0));
    return { classes, grid };
  }
}
