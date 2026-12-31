/**
 * @fileoverview The `imagery_measure_area` tool: vegetation, open water, snow or surface temperature through time, one real pass per row.
 * @module mcp-server/tools/definitions/measure-area.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, validationError } from '@cyanheads/mcp-ts-core/errors';
import { measureInput } from '@/mcp-server/tools/measure-area/ground.js';
import {
  type FinishedEntry,
  measureSeries,
  type Row,
  rowsOf,
} from '@/mcp-server/tools/measure-area/measure-series.js';
import { GAP_REASONS } from '@/mcp-server/tools/measure-area/period-pick.js';
import { parseSeason } from '@/mcp-server/tools/measure-area/periods.js';
import {
  autoSource,
  findSeries,
  SERIES_SOURCES,
  type SeriesSource,
} from '@/mcp-server/tools/measure-area/series.js';
import { landsatNumber, seriesNotice } from '@/mcp-server/tools/measure-area/series-notice.js';
import { areaInput } from '@/mcp-server/tools/shared/area-input.js';
import { applyCap } from '@/mcp-server/tools/shared/caps.js';
import { parseDate, parseWindow } from '@/mcp-server/tools/shared/dates.js';
import {
  fieldLine,
  formatArea,
  formatMethod,
  renderNotice,
} from '@/mcp-server/tools/shared/format.js';
import { unlessTimeIsUp } from '@/mcp-server/tools/shared/in-turn.js';
import { blank, DateTextSchema } from '@/mcp-server/tools/shared/inputs.js';
import { areaNotes, measuredArea } from '@/mcp-server/tools/shared/measured-area.js';
import { newestPasses } from '@/mcp-server/tools/shared/newest-passes.js';
import {
  AREA_ERRORS,
  AreaSchema,
  areaOutput,
  MethodSchema,
  resultEnrichment,
  roundKm2,
  roundPercent,
  roundPixelM,
  SHARED_ERRORS,
  TierSchema,
} from '@/mcp-server/tools/shared/outputs.js';
import { yearsText } from '@/mcp-server/tools/shared/years-text.js';
import { measureGrid } from '@/services/geo/grid.js';
import {
  DATES,
  LIMITS,
  MEASURE_METHODS,
  MEASURES,
  SOURCE_ALIASES,
  SOURCE_LICENSES,
  sceneCredit,
  THRESHOLDS,
  WATER_TRANSITIONS,
} from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import type { Days } from '@/services/selection/pass-order.js';
import { startCallBudget } from '@/services/shared/call-budget.js';
import type { WaterRecord } from '@/services/types.js';

const RowSchema = z.object({
  tier: TierSchema,
  mean_c: z.number().optional().describe('Mean surface temperature in °C.'),
  median_c: z.number().optional().describe('Median surface temperature in °C.'),
  p10_c: z.number().optional().describe('10th percentile of surface temperature in °C.'),
  p90_c: z.number().optional().describe('90th percentile of surface temperature in °C.'),
  period: z.string().describe('The pass date, month, or year.'),
  date: z.string().describe('UTC date of the pass measured.'),
  scene_id: z
    .string()
    .describe('The pass measured. Pass it with the same area to imagery_get_image to see it.'),
  clear_percent: z
    .number()
    .describe('Share of the area that was clear in this pass. The values cover this part alone.'),
  mean: z.number().optional().describe('Mean NDVI of the clear ground. Present with vegetation.'),
  median: z.number().optional().describe('Median NDVI. Present with vegetation.'),
  p10: z.number().optional().describe('10th percentile of NDVI. Present with vegetation.'),
  p90: z.number().optional().describe('90th percentile of NDVI. Present with vegetation.'),
  km2: z
    .number()
    .optional()
    .describe(
      'Square kilometers of open water, or of snow and ice, seen on the clear ground. Present with open_water and snow.',
    ),
  percent_of_clear: z
    .number()
    .optional()
    .describe('The same as a share of the clear ground. Present with open_water and snow.'),
  usual_water_clear_percent: z
    .number()
    .optional()
    .describe(
      'How much of the usual water of the area was clear in this pass, in percent. Usual water is ground that was water in at least half of the observations of the surface water record. Well under 100, km2 misses water that cloud hid. Present with open_water when the record could be read and has such ground.',
    ),
});

const GapSchema = z.object({
  period: z.string().describe('The pass date, month, or year.'),
  reason: z
    .enum(GAP_REASONS)
    .describe(
      `Why it has no row. no_pass: no pass with the required bands over the area. too_cloudy: clear, valid pixels fell short of min_clear_percent. Up to ${LIMITS.periodChecks} passes are checked per month or year, starting with the least cloud by the provider's figure. partial_cover: the best pass covers under ${THRESHOLDS.usableCoverPercent}% of the area. damaged: the file holds no usable values. read_failed: the image service did not deliver it.`,
    ),
  best_clear_percent: z
    .number()
    .optional()
    .describe('Clear share of the area in the best pass seen.'),
});

const FirstToLastSchema = z.object({
  from: z.string().describe('Date of the first row.'),
  median_change_c: z
    .number()
    .optional()
    .describe(
      'Last median surface temperature minus first in °C on pixels valid and clear in both passes.',
    ),
  to: z.string().describe('Date of the last row.'),
  common_clear_percent: z
    .number()
    .describe('Share of the area that was clear on both dates. The change covers this part alone.'),
  median_change: z
    .number()
    .optional()
    .describe('Median NDVI of the last row minus that of the first. Present with vegetation.'),
  from_km2: z
    .number()
    .optional()
    .describe('Square kilometers on the first date. Present with open_water and snow.'),
  to_km2: z
    .number()
    .optional()
    .describe('Square kilometers on the last date. Present with open_water and snow.'),
  change_km2: z.number().optional().describe('Last minus first. Present with open_water and snow.'),
});

const WaterRecordSchema = z.object({
  from: z.string().describe('First month of the record.'),
  to: z.string().describe('Last month of the record.'),
  covers_percent: z
    .number()
    .describe('Share of the area the record covers. Its figures count this part alone.'),
  ever_water_km2: z.number().describe('Square kilometers where water was seen at least once.'),
  usual_water_km2: z
    .number()
    .describe('Square kilometers that were water in at least half of the observations.'),
  classes: z
    .array(
      z
        .object({
          class: z
            .enum(WATER_TRANSITIONS)
            .describe('How the water changed from the first to the last year of the record.'),
          km2: z.number().describe('Square kilometers.'),
        })
        .describe('One class.'),
    )
    .describe('Every class of the record, in its own order.'),
  credit: z.string().describe('Credit line to show with these figures.'),
});

/** Measures vegetation, open water, or snow through time. */
export const measureAreaTool = tool('imagery_measure_area', {
  description:
    'Measure vegetation, open water, snow or surface temperature over time. Each row gives one pass, its date, the clear share of the area and its measured values. Cloudy periods appear as gaps. Set every to year with a season such as 7-8 to compare the same months across years, back to 1982. For open_water the result includes the 1984 to 2020 surface water record.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  auth: ['tool:imagery_measure_area:read'],
  input: z.object({
    ...areaInput,
    measure: z
      .enum(MEASURES)
      .describe(
        'vegetation gives NDVI. open_water and snow give square kilometers. surface_temperature gives Landsat ground surface temperatures at overpass time in °C, which can differ from air temperatures.',
      ),
    start: DateTextSchema.describe(
      'First day (YYYY-MM-DD), month (YYYY-MM), or year (YYYY). With every: year only its year counts.',
    ),
    end: blank(DateTextSchema.optional()).describe(
      'Last day, month, or year. Default today. With every: year only its year counts.',
    ),
    every: blank(z.enum(['pass', 'month', 'year']).default('month')).describe(
      'One row per satellite pass, per month (default), or per year.',
    ),
    season: blank(z.string().max(LIMITS.maxSeasonChars).optional()).describe(
      "Months to use with every: year, as numbers or English names, such as 7, 7-8, 12-2, or jul-aug. Without it a year's row can come from any month. A season that crosses New Year belongs to the year it ends in.",
    ),
    min_clear_percent: blank(
      z.number().min(1).max(100).default(LIMITS.defaultMinClearPercent),
    ).describe('Least clear share of the area for a row, in percent.'),
    source: blank(z.enum(['auto', ...SERIES_SOURCES]).default('auto'), SOURCE_ALIASES).describe(
      `auto (default) uses Landsat for surface_temperature and series starting before ${DATES.landsatSeriesBeforeYear}, otherwise Sentinel-2. Only Landsat supports surface_temperature.`,
    ),
    max_points: blank(z.number().int().min(1).default(LIMITS.defaultPoints)).describe(
      `Periods to work through in this call, oldest first. Default ${LIMITS.defaultPoints}; a larger value than ${LIMITS.maxPoints} is lowered to ${LIMITS.maxPoints} and says so. next_start continues the series.`,
    ),
  }),
  output: z.object({
    status: z
      .enum(['ok', 'no_usable_dates'])
      .describe('no_usable_dates means no period produced a row; gaps gives the reason for each.'),
    area: AreaSchema.describe('The area measured.'),
    measure: z.enum(MEASURES).describe('What was measured.'),
    source: z.enum(SERIES_SOURCES).describe('Satellite family used for every row.'),
    rows: z
      .array(RowSchema.describe('One measured pass.'))
      .describe('One row per period with a usable pass, oldest first.'),
    gaps: z
      .array(GapSchema.describe('A period with no row.'))
      .describe('Periods worked through without a usable pass.'),
    first_to_last: FirstToLastSchema.optional().describe(
      'Change between the first and last row of this call, on ground clear on both dates. Absent with fewer than 2 rows, or when no ground was clear on both.',
    ),
    water_record: WaterRecordSchema.optional().describe(
      'What the JRC Global Surface Water record says about the same area. Present with open_water when the record covers the area and could be read.',
    ),
    method: MethodSchema.describe('How the values were made.'),
    license: z
      .string()
      .optional()
      .describe('License of the images measured. Absent without a row.'),
    credit: z
      .string()
      .optional()
      .describe('Credit line to show with the numbers in rows. Absent without a row.'),
    next_start: z
      .string()
      .optional()
      .describe(
        'Pass as start, with source set to the source of this result and every other input unchanged, for the periods after these. Absent when the series is finished.',
      ),
  }),
  enrichment: resultEnrichment,
  enrichmentTrailer: { notice: { render: renderNotice } },
  errors: [
    ...AREA_ERRORS,
    {
      ...SHARED_ERRORS.invalid_date,
      when: `${SHARED_ERRORS.invalid_date.when} Also raised when the only season asked for has not begun.`,
    },
    {
      reason: 'invalid_season',
      code: JsonRpcErrorCode.ValidationError,
      when: 'season is not one month or a range of months, or is given without every set to year.',
      recovery: 'Pass season as a month or range such as 7-8 together with every set to year.',
    },
    SHARED_ERRORS.over_limit,
    {
      reason: 'measure_not_available',
      code: JsonRpcErrorCode.ValidationError,
      when: 'surface_temperature was requested from sentinel-2.',
      recovery: 'Set source to landsat or auto for surface_temperature.',
    },
    {
      ...SHARED_ERRORS.source_unavailable,
      recovery:
        'Retry shortly. For measures other than surface_temperature, set source to landsat or sentinel-2, whichever was not used.',
    },
    SHARED_ERRORS.deadline_exceeded,
    SHARED_ERRORS.server_busy,
  ],

  async handler(input, ctx) {
    ctx.enrich({ complete: true });
    using budget = startCallBudget(ctx.signal);
    const { every, measure } = input;
    const season = input.season === undefined ? undefined : parseSeason(input.season);
    if (input.season !== undefined && !season) {
      throw ctx.fail(
        'invalid_season',
        `season is "${input.season}", which is not a month or a range from one month to another.`,
      );
    }
    if (season && every !== 'year') {
      throw ctx.fail(
        'invalid_season',
        `season is "${input.season}", and every is ${every}. A season is taken from each year of a series with one row per year.`,
      );
    }
    const window = seriesWindow(input.start, input.end);
    const points = applyCap('max_points', input.max_points, LIMITS.maxPoints);
    const thermal = measure === 'surface_temperature';
    if (thermal && input.source === 'sentinel-2')
      throw ctx.fail(
        'measure_not_available',
        'sentinel-2 has no thermal band. Use landsat for surface_temperature.',
      );
    const source = thermal
      ? 'landsat'
      : input.source === 'auto'
        ? autoSource(window.from)
        : input.source;
    const { bands, pixelM } = measureInput(measure, source);

    const work = await unlessTimeIsUp(budget, async () => {
      const area = await getServices().areas.resolve(input, budget, ctx);
      const wanted = { area, every, most: points.value, season, source, window, thermal };
      const series = await findSeries(wanted, budget, ctx);
      const measured = measuredArea(area, measureGrid(area, pixelM));
      const minClear = input.min_clear_percent;
      const request = { area, measure, measured, minClear, source };
      const result = await measureSeries(series.entries, request, budget, ctx);
      // Without any pass, the advice depends on whether the area has one at another date.
      const isEmpty = series.entries.every(({ passes }) => passes.length === 0);
      const newest = isEmpty && !thermal ? await newestPasses(area, budget, ctx) : undefined;
      ctx.signal.throwIfAborted();
      return { area, measured, newest, result, series };
    });
    if (!work || (work.result.unfinished && work.result.finished.length === 0)) {
      throw ctx.fail(
        'deadline_exceeded',
        `The time for one call, ${LIMITS.callMs / 1000} s, was not enough to measure the first period.`,
      );
    }

    const { area, measured, newest, result, series } = work;
    const { change, finished, terrain, waterRecord } = result;
    const rows = rowsOf(finished);
    const nextStart = result.unfinished ?? series.next;
    const recordHolds = waterRecord !== undefined && roundPercent(waterRecord.covers) > 0;
    const isMissingPart =
      result.unfinished !== undefined ||
      (measure === 'open_water' && !waterRecord) ||
      (terrain !== undefined && terrain.missing.length > 0) ||
      finished.some(
        ({ outcome }) =>
          outcome.kind === 'gap' && (outcome.reason === 'read_failed' || outcome.incomplete),
      );
    if (isMissingPart) ctx.enrich({ complete: false });

    const isAutoSource = input.source === 'auto';
    const { min_clear_percent: minClear } = input;
    const notes = [
      ...(points.notice ? [points.notice] : []),
      ...areaNotes(area, measured),
      ...seriesNotice({
        every,
        isAutoSource,
        measure,
        minClear,
        newest,
        nextStart,
        result,
        season,
        series,
        source,
        window,
      }),
    ];
    if (notes.length > 0) ctx.enrich.notice(notes.join(' '));

    const method = MEASURE_METHODS[measure];
    const credit = rows.length > 0 ? seriesCredit(source, rows) : undefined;
    return {
      status: rows.length > 0 ? ('ok' as const) : ('no_usable_dates' as const),
      area: areaOutput(area),
      measure,
      source,
      rows: finished.flatMap(rowOutput),
      gaps: finished.flatMap(gapOutput),
      ...(change && { first_to_last: change }),
      ...(recordHolds && { water_record: recordOutput(waterRecord) }),
      method: {
        formula: `${method.formula}; ${source}: ${bands}`,
        ...(method.threshold && { threshold: method.threshold }),
        pixel_m: roundPixelM(measured.grid.pixelM),
        scene_ids: rows.map(({ pass }) => pass.sceneId),
        caveat: thermal
          ? `${method.description} ${method.counted} ${method.caveat}`
          : method.caveat,
        credits: [
          ...new Set([
            ...(credit ? [credit] : []),
            ...(recordHolds ? [waterRecord.credit] : []),
            ...(terrain?.credits ?? []),
          ]),
        ],
      },
      ...(credit && { license: SOURCE_LICENSES[source], credit }),
      ...(nextStart && { next_start: nextStart }),
    };
  },

  format: (result) => [
    {
      type: 'text',
      text: [
        '## Measured area',
        fieldLine({
          status: result.status,
          measure: result.measure,
          source: result.source,
          next_start: result.next_start,
        }),
        ...listOf(
          'Rows',
          result.rows,
          ({ km2, mean, median, p10, p90, percent_of_clear, ...row }) => ({
            ...row,
            ...(median !== undefined && { mean, median, p10, p90 }),
            ...(km2 !== undefined && { km2, percent_of_clear }),
          }),
        ),
        ...listOf('Gaps', result.gaps, ({ best_clear_percent, period, reason }) => ({
          period,
          reason,
          best_clear_percent,
        })),
        ...changeText(result.first_to_last),
        ...recordText(result.water_record),
        '',
        formatMethod(result.method),
        fieldLine({ license: result.license, credit: result.credit }),
        '',
        formatArea(result.area),
      ].join('\n'),
    },
  ],
});

type FirstToLast = z.infer<typeof FirstToLastSchema>;
type WaterRecordOutput = z.infer<typeof WaterRecordSchema>;

/**
 * Days the series runs over.
 * @throws `invalid_date`
 */
function seriesWindow(start: string, end: string | undefined): Days {
  const { to } = parseWindow(['start', start], ['end', end]);
  const { from, kind } = parseDate('start', start);
  if (kind === 'latest') {
    throw validationError(
      `start is "${start}". A series starts on a day, in a month, or in a year.`,
      { reason: 'invalid_date', field: 'start' },
    );
  }
  return { from, to };
}

function rowOutput({ entry, outcome }: FinishedEntry): z.infer<typeof RowSchema>[] {
  if (outcome.kind !== 'row') return [];
  const { date, figures, pass } = outcome;
  return [
    {
      period: entry.label,
      date,
      scene_id: pass.sceneId,
      ...(pass.tier && { tier: pass.tier }),
      ...figures,
    },
  ];
}

function gapOutput({ entry, outcome }: FinishedEntry): z.infer<typeof GapSchema>[] {
  if (outcome.kind !== 'gap') return [];
  const { bestClear, reason } = outcome;
  return [
    {
      period: entry.label,
      reason,
      ...(bestClear !== undefined && { best_clear_percent: roundPercent(bestClear) }),
    },
  ];
}

function recordOutput(record: WaterRecord): WaterRecordOutput {
  return {
    from: record.from,
    to: record.to,
    covers_percent: roundPercent(record.covers),
    ever_water_km2: roundKm2(record.everWaterKm2),
    usual_water_km2: roundKm2(record.usualWaterKm2),
    classes: record.classes.map(({ class: name, km2 }) => ({ class: name, km2: roundKm2(km2) })),
    credit: record.credit,
  };
}

/** One credit line for all rows. */
function seriesCredit(source: SeriesSource, rows: readonly Row[]): string {
  const satellites = rows.flatMap(({ pass }) => landsatNumber(pass) ?? []);
  return sceneCredit(source, {
    year: yearsText(rows.map(({ date }) => Number(date.slice(0, 4)))),
    ...(satellites.length > 0 && { satelliteNumber: [...new Set(satellites)].sort().join(', ') }),
  });
}

/** A heading and one line per item, or `none`. */
function listOf<T>(
  heading: string,
  items: readonly T[],
  fieldsOf: (item: T) => Parameters<typeof fieldLine>[0],
): string[] {
  const lines = items.map((item) => fieldLine(fieldsOf(item)));
  return ['', `### ${heading}`, ...(lines.length > 0 ? lines : ['- none'])];
}

function changeText(change: FirstToLast | undefined): string[] {
  if (!change) return ['', '### First to last', '- not available'];
  const { change_km2, common_clear_percent, from, from_km2, median_change, to, to_km2 } = change;
  return [
    '',
    '### First to last, on ground clear on both dates',
    fieldLine({
      from,
      to,
      common_clear_percent,
      ...(median_change !== undefined && { median_change }),
      ...(change.median_change_c !== undefined && { median_change_c: change.median_change_c }),
      ...(change_km2 !== undefined && { from_km2, to_km2, change_km2 }),
    }),
  ];
}

function recordText(record: WaterRecordOutput | undefined): string[] {
  if (!record) return [];
  const { classes, covers_percent, credit, ever_water_km2, from, to, usual_water_km2 } = record;
  return [
    '',
    '### Surface water record',
    fieldLine({ from, to, covers_percent }),
    fieldLine({ ever_water_km2, usual_water_km2 }),
    ...classes.map(({ class: name, km2 }) => fieldLine({ class: name, km2 })),
    fieldLine({ credit }),
  ];
}
