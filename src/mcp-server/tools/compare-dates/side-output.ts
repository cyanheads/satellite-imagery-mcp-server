/**
 * @fileoverview The `before` and `after` parts of a comparison: their shape, the record of a side, and its text.
 * @module mcp-server/tools/compare-dates/side-output
 */

import { z } from '@cyanheads/mcp-ts-core';
import { isMade, type MadePair } from '@/mcp-server/tools/compare-dates/make-pair.js';
import type { PickedPair } from '@/mcp-server/tools/compare-dates/pick-pair.js';
import type { SideName } from '@/mcp-server/tools/compare-dates/sides.js';
import { utcDay } from '@/mcp-server/tools/shared/dates.js';
import {
  fieldLine,
  fields,
  formatPicture,
  formatScene,
  nestedLines,
} from '@/mcp-server/tools/shared/format.js';
import {
  ImageSchema,
  roundPercent,
  SceneSchema,
  sceneOutput,
} from '@/mcp-server/tools/shared/outputs.js';
import type { AddPicture } from '@/mcp-server/tools/shared/picture.js';
import { passAsRead } from '@/services/pixels/earth-search-copy.js';
import { LIMITS, THRESHOLDS } from '@/services/reference/reference-tables.js';
import type { Days } from '@/services/selection/pass-order.js';
import type { View } from '@/services/types.js';

/** One side of a comparison. */
export const SideSchema = z.object({
  status: z
    .enum(['usable', 'best_available', 'cloud_unknown', 'none', 'not_finished'])
    .describe(
      `usable: covers at least ${THRESHOLDS.usableCoverPercent}% of the area and meets max_area_cloud (radar and naip need the cover alone). best_available: this pass had the most clear ground of the passes checked when none met both limits. cloud_unknown: covers the area, and cloud was not measured. none: no picture could be shown. not_finished: no pass was read in time, or its picture was not made. See notice for the next call.`,
    ),
  scene: SceneSchema.optional().describe('The pass used. Absent when none was found.'),
  image: ImageSchema.optional().describe(
    'The picture of this side and its image block. Absent when none was made.',
  ),
  runners_up: z
    .array(
      z
        .object({
          scene_id: z.string().describe('Pass it as before or after to use this pass instead.'),
          date: z.string().describe('UTC date of the pass.'),
          area_cloud_percent: z.number().optional().describe('Cloud over the area.'),
          area_clear_percent: z
            .number()
            .optional()
            .describe('Ground over the area without cloud, haze, or shadow.'),
          covers_area_percent: z
            .number()
            .describe('Share of the area covered. For radar, by the outline of the pass.'),
          orbit_direction: z
            .enum(['ascending', 'descending'])
            .optional()
            .describe('Flight direction of a radar pass.'),
        })
        .describe('Another pass for this side.'),
    )
    .describe(
      `Up to ${LIMITS.maxRunnersUp} other passes, nearest the event first. For radar, the passes of other orbits, which were not read.`,
    ),
});

/** A side of a result. */
export type SideOutput = z.infer<typeof SideSchema>;

/**
 * The record of a side, and its picture as the next one of the response.
 * @param made Leave it out when no picture was started.
 * @param requested Days the distance of the pass is counted from.
 */
export function sideOutput(
  name: SideName,
  pair: PickedPair,
  made: MadePair | undefined,
  view: View,
  requested: Days | undefined,
  add: AddPicture,
): SideOutput {
  const { check, pass, runnersUp, status } = pair[name];
  const runners_up = runnersUp.map((other) => ({
    scene_id: other.pass.sceneId,
    date: utcDay(other.pass.takenAt),
    ...(other.check?.cloud !== undefined && {
      area_cloud_percent: roundPercent(other.check.cloud),
    }),
    ...(other.check?.clear !== undefined && {
      area_clear_percent: roundPercent(other.check.clear),
    }),
    covers_area_percent: roundPercent(other.covers),
    ...(other.pass.orbitDirection && { orbit_direction: other.pass.orbitDirection }),
  }));
  if (!pass || !check) return { status, runners_up };
  const picture = made?.pictures[name];
  if (!made || !isMade(picture)) {
    return { status: 'not_finished', scene: sceneOutput(pass, { check, requested }), runners_up };
  }
  const { sourceUrls } = picture.value;
  // The second service can have supplied the picture, the bands of the change, or both.
  const measured = isMade(made.change) ? made.change.value.passes[name] : pass;
  return {
    status,
    scene: sceneOutput(passAsRead(measured, check, picture.value), { check, requested }),
    image: add(
      picture.value,
      { grid: made.grid, nativeM: pass.nativeM, role: name, sourceUrls, view },
      { license: pass.license, credits: [pass.credit] },
    ),
    runners_up,
  };
}

/** The text of a side. */
export function formatSide(name: SideName, side: SideOutput): string {
  const { image, runners_up, scene, status } = side;
  // Every field is named, so that an absent one reads `not available`.
  const others = runners_up.map((other) =>
    fields({
      scene_id: other.scene_id,
      date: other.date,
      area_cloud_percent: other.area_cloud_percent,
      area_clear_percent: other.area_clear_percent,
      covers_area_percent: other.covers_area_percent,
      orbit_direction: other.orbit_direction,
    }),
  );
  const shown = image
    ? [formatPicture(image, scene)]
    : [`### No picture: ${name}`, ...(scene ? [formatScene(scene)] : ['- scene: not available'])];
  return [...shown, fieldLine({ status }), ...nestedLines('runners_up', others)].join('\n');
}
