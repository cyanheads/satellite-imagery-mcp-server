/**
 * @fileoverview The `change` part of a comparison: its shape, the record made from a measurement, and its text.
 * @module mcp-server/tools/compare-dates/change-output
 */

import { z } from '@cyanheads/mcp-ts-core';
import {
  type MeasuredChange,
  methodInput,
} from '@/mcp-server/tools/compare-dates/measure-change.js';
import {
  fieldLine,
  fields,
  formatMethod,
  formatPicture,
  nestedLines,
} from '@/mcp-server/tools/shared/format.js';
import {
  ImageSchema,
  type MethodOutput,
  MethodSchema,
  roundIndex,
  roundKm2,
  roundPercent,
  roundPixelM,
} from '@/mcp-server/tools/shared/outputs.js';
import type { AddPicture } from '@/mcp-server/tools/shared/picture.js';
import { measureGrid } from '@/services/geo/grid.js';
import {
  CHANGE_CLASSES,
  CHANGE_KINDS,
  CHANGE_METHODS,
  EXCLUSION_REASONS,
  EXCLUSIONS,
  SLOPE_CREDIT,
  THRESHOLDS,
  WATER_RECORD_CREDIT,
} from '@/services/reference/reference-tables.js';
import type { ChangeKind, Pass, ResolvedArea, SceneSource } from '@/services/types.js';

/** What changed between two passes. */
export const ChangeSchema = z.object({
  kind: z.enum(CHANGE_KINDS).describe('The change asked for.'),
  status: z
    .enum(['measured', 'not_measured'])
    .describe('Whether the change could be measured. When not, reason says why.'),
  reason: z
    .enum(['side_missing', 'no_common_clear_ground', 'steep_terrain', 'not_finished'])
    .optional()
    .describe(
      `Why nothing was measured. side_missing: a side has no pass. no_common_clear_ground: under ${THRESHOLDS.minComparedPercent}% of the area could be judged on both dates. steep_terrain: the same, mostly because of slopes, where radar cannot tell water from terrain. not_finished: a pass, a picture, or the bands were not read, because the time ran out or the image service failed; notice gives the next call.`,
    ),
  changed_km2: z
    .number()
    .optional()
    .describe('Square kilometers that changed: the sum of the classes with counted true.'),
  compared_percent: z
    .number()
    .optional()
    .describe(
      'Share of the area the method could judge: read on both dates and not in excluded. Every square kilometer in this record lies there.',
    ),
  excluded: z
    .array(
      z
        .object({
          reason: z
            .enum(EXCLUSION_REASONS)
            .describe('Why the ground was left out. cloud includes haze and shadow.'),
          percent: z.number().describe('Share of the whole area.'),
        })
        .describe('Ground left out.'),
    )
    .describe(
      'Ground left out, as shares of the whole area that add to 100 with compared_percent. Ground with several reasons counts for the first. Left-out ground is unknown, not unchanged.',
    ),
  classes: z
    .array(
      z
        .object({
          key: z.string().describe('Name of the class.'),
          label: z.string().describe('What the class means.'),
          color: z.string().describe('Color on the change map as #RRGGBB.'),
          km2: z.number().describe('Square kilometers.'),
          percent_of_compared: z.number().describe('Share of the compared ground.'),
          counted: z.boolean().describe('True when the class is part of changed_km2.'),
        })
        .describe('One class of change.'),
    )
    .describe('Every class of the method, zero included. Empty when nothing was measured.'),
  before_km2: z
    .number()
    .optional()
    .describe('Open water on the earlier date over the compared ground. Present for open_water.'),
  after_km2: z
    .number()
    .optional()
    .describe('Open water on the later date over the compared ground. Present for open_water.'),
  before_median: z
    .number()
    .optional()
    .describe(
      'Median vegetation index on the earlier date over the compared ground, -1 to 1. Present for vegetation.',
    ),
  after_median: z
    .number()
    .optional()
    .describe(
      'Median vegetation index on the later date over the compared ground, -1 to 1. Present for vegetation.',
    ),
  image: ImageSchema.optional().describe(
    'The change map and its image block. Present when measured.',
  ),
  method: MethodSchema.describe('How the change was measured.'),
});

/** The `change` of a result. */
export type ChangeOutput = z.infer<typeof ChangeSchema>;

/** Why nothing was measured. */
type MissingReason = NonNullable<ChangeOutput['reason']>;

/** What the record of a change is made from. */
export interface ChangeFacts {
  readonly area: ResolvedArea;
  readonly kind: ChangeKind;
  /** The passes found, before first. */
  readonly passes: readonly Pass[];
  /** Source of the bands, also when no pass was found. */
  readonly source: SceneSource;
}

/** The record of a change that no figures exist for. */
export function unmeasuredOutput(facts: ChangeFacts, reason: MissingReason): ChangeOutput {
  return {
    kind: facts.kind,
    status: 'not_measured',
    reason,
    excluded: [],
    classes: [],
    method: methodOutput(
      facts,
      measureGrid(facts.area, methodInput(facts.kind, facts).pixelM).pixelM,
    ),
  };
}

/** The record of a measurement, and its map as the next picture. Below `THRESHOLDS.minComparedPercent` of compared ground it says why there are no figures. */
export function measuredOutput(
  facts: ChangeFacts,
  measured: MeasuredChange,
  add: AddPicture,
): ChangeOutput {
  const { kind, source } = facts;
  const { classesKm2, comparedKm2, comparedPercent, excluded, grid, mapGrid, medians } = measured;
  const shares = {
    compared_percent: roundPercent(comparedPercent),
    excluded: excluded.map(({ percent, reason }) => ({ reason, percent: roundPercent(percent) })),
  };
  const { terrain, unknownSlopePercent } = measured;
  if (comparedPercent < THRESHOLDS.minComparedPercent) {
    const [largest] = excluded.toSorted((a, b) => b.percent - a.percent);
    const reason = largest?.reason === 'steep_terrain' ? 'steep_terrain' : 'no_common_clear_ground';
    const method = methodOutput(facts, grid.pixelM, { unknownSlopePercent });
    return { kind, status: 'not_measured', reason, ...shares, classes: [], method };
  }

  const classes = CHANGE_CLASSES[kind].map((facts, index) => ({
    ...facts,
    exactKm2: classesKm2[index] ?? 0,
  }));
  const sumOf = (keys: (one: (typeof classes)[number]) => boolean) =>
    roundKm2(classes.filter(keys).reduce((sum, { exactKm2 }) => sum + exactKm2, 0));
  const method = methodOutput(facts, grid.pixelM, {
    credits: terrain?.credits,
    unknownSlopePercent,
  });
  return {
    kind,
    status: 'measured',
    changed_km2: sumOf(({ counted }) => counted),
    ...shares,
    classes: classes.map(({ color, counted, exactKm2, key, label }) => ({
      key,
      label,
      color,
      km2: roundKm2(exactKm2),
      percent_of_compared: roundPercent((100 * exactKm2) / comparedKm2),
      counted,
    })),
    ...(kind === 'open_water' && {
      before_km2: sumOf(({ key }) => key === 'lost' || key === 'both'),
      after_km2: sumOf(({ key }) => key === 'gained' || key === 'both'),
    }),
    ...(medians && {
      before_median: roundIndex(medians.before),
      after_median: roundIndex(medians.after),
    }),
    image: add(
      { png: measured.mapPng },
      {
        grid: mapGrid,
        legend: [
          ...classes.map(({ color, label }) => ({ color, label })),
          ...excluded.filter(({ percent }) => percent > 0).map(({ reason }) => EXCLUSIONS[reason]),
        ],
        nativeM: methodInput(kind, { source }).pixelM,
        role: 'change_map',
        sourceUrls: [],
      },
      {
        license: [...new Set(facts.passes.map((pass) => pass.license))].join(', '),
        credits: method.credits,
      },
    ),
    method,
  };
}

/** The text of a change. */
export function formatChange(change: ChangeOutput): string {
  const { classes, excluded, image, method } = change;
  return [
    `### Change: ${change.kind}`,
    fieldLine({ kind: change.kind, status: change.status, reason: change.reason }),
    fieldLine({ changed_km2: change.changed_km2, compared_percent: change.compared_percent }),
    ...nestedLines(
      'excluded',
      excluded.map(({ percent, reason }) => fields({ reason, percent })),
    ),
    ...nestedLines(
      'classes',
      classes.map(({ color, counted, key, km2, label, percent_of_compared }) =>
        fields({ key, label, km2, percent_of_compared, counted, color }),
      ),
    ),
    fieldLine({ before_km2: change.before_km2, after_km2: change.after_km2 }),
    fieldLine({ before_median: change.before_median, after_median: change.after_median }),
    '',
    ...(image ? [formatPicture(image), ''] : ['- image: not available', '']),
    formatMethod(method),
  ].join('\n');
}

/** What the undated layers of a measurement add to its method. */
interface UndatedFacts {
  /** Credit lines of the layers that `open_water` went by. */
  readonly credits?: readonly string[] | undefined;
  readonly unknownSlopePercent?: number | undefined;
}

function methodOutput(
  { kind, passes, source }: ChangeFacts,
  pixelM: number,
  { credits = [], unknownSlopePercent = 0 }: UndatedFacts = {},
): MethodOutput {
  const { caveat, formula, threshold } = CHANGE_METHODS[kind];
  const isRadar = kind === 'new_water_radar';
  const unknownSlope =
    unknownSlopePercent > 0
      ? ` ${roundPercent(unknownSlopePercent)}% of the area has no elevation data and was judged without a slope test.`
      : '';
  return {
    formula: `${formula}. Bands: ${methodInput(kind, { source }).bands}.`,
    ...(threshold !== undefined && { threshold }),
    pixel_m: roundPixelM(pixelM),
    scene_ids: passes.map(({ sceneId }) => sceneId),
    caveat: `${caveat}${unknownSlope}`,
    credits: [
      ...new Set([
        ...passes.map(({ credit }) => credit),
        ...(isRadar ? [WATER_RECORD_CREDIT, SLOPE_CREDIT] : credits),
      ]),
    ],
  };
}
