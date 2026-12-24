/**
 * @fileoverview Makes the two pictures of a comparison on one grid, and then measures the change. What was finished stays when a later step is not.
 * @module mcp-server/tools/compare-dates/make-pair
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import {
  type CheckedPass,
  type MeasuredChange,
  measureChange,
} from '@/mcp-server/tools/compare-dates/measure-change.js';
import type { BothSides } from '@/mcp-server/tools/compare-dates/sides.js';
import { type Grid, pictureGrid } from '@/services/geo/grid.js';
import { LIMITS } from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import type { Outcome } from '@/services/selection/beside.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import { failureReason } from '@/services/shared/http.js';
import { withRasterSlot } from '@/services/shared/raster-gate.js';
import type { ChangeKind, RenderedImage, ResolvedArea, View } from '@/services/types.js';

/** What to make. */
export interface PairWork {
  readonly area: ResolvedArea;
  readonly change: ChangeKind | undefined;
  /** The passes found. A side without one gets no picture. */
  readonly passes: BothSides<CheckedPass | undefined>;
  readonly sizePx: number;
  readonly view: View;
}

/** What was made. A step that was not finished carries the failure that ended it, and one that was not started is `undefined`. */
export interface MadePair {
  readonly change: Outcome<MeasuredChange> | undefined;
  /** Grid of both pictures. */
  readonly grid: Grid;
  readonly pictures: BothSides<Outcome<RenderedImage> | undefined>;
}

/**
 * Makes both pictures and measures the change, in that order, inside one raster slot.
 * Large pictures are made one after the other, to hold less at once.
 * @throws `server_busy`
 */
export async function makePair(
  { area, change, passes, sizePx, view }: PairWork,
  budget: CallBudget,
  ctx: Context,
): Promise<MadePair> {
  const { after, before } = passes;
  const sizesM = [before, after].flatMap((side) => side?.pass.nativeM ?? []);
  const grid = pictureGrid(area, sizePx, Math.min(...sizesM));
  const draw = async (side: CheckedPass | undefined) =>
    side &&
    (await attempt(budget, () =>
      getServices().pixels.render(side.pass, side.check, grid, view, budget, ctx),
    ));
  return await withRasterSlot(budget, async () => {
    const isLarge = Math.max(grid.width, grid.height) > LIMITS.defaultPicturePx;
    const first = draw(before);
    if (isLarge) await first;
    const [shownBefore, shownAfter] = await Promise.all([first, draw(after)]);
    const pictures = { before: shownBefore, after: shownAfter };
    const canMeasure = isMade(shownBefore) && isMade(shownAfter);
    const measured =
      change && before && after && canMeasure
        ? await attempt(budget, () =>
            measureChange(change, before, after, area, budget, ctx, sizePx),
          )
        : undefined;
    return { change: measured, grid, pictures };
  });
}

/** True for a step that was finished. */
export function isMade<T>(outcome: Outcome<T> | undefined): outcome is { readonly value: T } {
  return outcome !== undefined && 'value' in outcome;
}

/** What ended the pictures when none was made, or nothing when there is one to return. */
export function pictureFailure({ pictures }: MadePair): unknown {
  const started = [pictures.before, pictures.after].filter((picture) => picture !== undefined);
  if (started.some(isMade)) return;
  return started.flatMap((picture) => ('failure' in picture ? picture.failure : []))[0];
}

/** Keeps the end of the call's time and a failed image service as the outcome of a step. Any other failure, and a call the caller left, ends the call. */
async function attempt<T>(budget: CallBudget, step: () => Promise<T>): Promise<Outcome<T>> {
  try {
    return { value: await step() };
  } catch (failure) {
    const isOutOfTime = budget.expired && failure === budget.signal.reason;
    const reason = failureReason(failure);
    if (isOutOfTime || reason === 'source_unavailable' || reason === 'image_not_found') {
      return { failure };
    }
    throw failure;
  }
}
