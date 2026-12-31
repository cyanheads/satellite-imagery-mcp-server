/**
 * @fileoverview The `imagery_get_land_cover` tool: how much of an area each land cover class fills in the annual maps, and how that changed.
 * @module mcp-server/tools/definitions/get-land-cover.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { coverChange, coverOf } from '@/mcp-server/tools/get-land-cover/cover-figures.js';
import { drawCoverMap } from '@/mcp-server/tools/get-land-cover/cover-map.js';
import { readYears } from '@/mcp-server/tools/get-land-cover/read-years.js';
import { yearsInput } from '@/mcp-server/tools/get-land-cover/years-input.js';
import { areaInput } from '@/mcp-server/tools/shared/area-input.js';
import { applyCap } from '@/mcp-server/tools/shared/caps.js';
import {
  fieldLine,
  formatArea,
  formatMethod,
  formatPicture,
  renderNotice,
} from '@/mcp-server/tools/shared/format.js';
import { unlessTimeIsUp } from '@/mcp-server/tools/shared/in-turn.js';
import { blank } from '@/mcp-server/tools/shared/inputs.js';
import { areaNotes, measuredArea } from '@/mcp-server/tools/shared/measured-area.js';
import {
  AREA_ERRORS,
  AreaSchema,
  areaOutput,
  ImageSchema,
  MethodSchema,
  resultEnrichment,
  roundPixelM,
  SHARED_ERRORS,
} from '@/mcp-server/tools/shared/outputs.js';
import { pictureBlocks } from '@/mcp-server/tools/shared/picture.js';
import { yearsText } from '@/mcp-server/tools/shared/years-text.js';
import {
  DATES,
  LAND_COVER_CLASSES,
  LAND_COVER_LICENSE,
  LIMITS,
  landCoverCredit,
} from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import { startCallBudget } from '@/services/shared/call-budget.js';
import { failureReason } from '@/services/shared/http.js';

const { landCoverFirstYear: FIRST_YEAR, landCoverLastYear: LAST_YEAR } = DATES;

const ClassSchema = z.enum(LAND_COVER_CLASSES).describe('Land cover class.');

const YearSchema = z.object({
  year: z.number().int().describe('Map year.'),
  mapped_percent: z
    .number()
    .describe('Share of the area with a class. The rest is no data or cloud.'),
  classes: z
    .array(
      z
        .object({
          class: ClassSchema,
          km2: z.number().describe('Square kilometers.'),
          percent: z.number().describe('Percent of the mapped part.'),
        })
        .describe('One class.'),
    )
    .describe('Every class, largest first. Empty when nothing is mapped.'),
  image: ImageSchema.optional().describe(
    'The map and its image block. Present with include_map when anything is mapped.',
  ),
});

/** Measures the annual land cover maps. */
export const getLandCoverTool = tool('imagery_get_land_cover', {
  description: `Get how much of an area is water, trees, flooded vegetation, crops, built area, bare ground, snow and ice, or rangeland, in square kilometers and percent, for any years from ${FIRST_YEAR} to ${LAST_YEAR}, and how each class changed. Set include_map for a color-coded map per year. For change after ${LAST_YEAR}, use imagery_compare_dates, which measures green cover or open water gained and lost between two dates.`,
  annotations: { readOnlyHint: true, openWorldHint: true },
  auth: ['tool:imagery_get_land_cover:read'],
  input: z.object({
    ...areaInput,
    years: yearsInput(FIRST_YEAR, LAST_YEAR).describe(
      `Years to report, ${FIRST_YEAR} to ${LAST_YEAR}. Default the first and last year available.`,
    ),
    include_map: blank(z.boolean().default(false)).describe(
      'Also return one color-coded map per year as image blocks.',
    ),
    size_px: blank(
      z.number().int().min(LIMITS.minPicturePx).default(LIMITS.defaultPicturePx),
    ).describe(
      `Longest side of each map in pixels when include_map is true; maps never go over ${LIMITS.measureGridPx} pixels. Default ${LIMITS.defaultPicturePx}; a larger value than ${LIMITS.maxPicturePx} is lowered to ${LIMITS.maxPicturePx} and says so.`,
    ),
  }),
  output: z.object({
    status: z
      .enum(['ok', 'not_mapped'])
      .describe('not_mapped means the maps hold no data for this area.'),
    area: AreaSchema.describe('The area measured.'),
    years: z.array(YearSchema.describe('One year.')).describe('One entry per year, oldest first.'),
    change: z
      .array(
        z
          .object({
            class: ClassSchema,
            first_km2: z.number().describe('Square kilometers in the first year.'),
            last_km2: z.number().describe('Square kilometers in the last year.'),
            change_km2: z.number().describe('Last minus first.'),
          })
          .describe('One class.'),
      )
      .describe(
        'Change from the first to the last year in years, on ground mapped in both. Empty with one year, or when no ground is mapped in both.',
      ),
    missing_years: z.array(z.number().int()).describe('Requested years that could not be read.'),
    method: MethodSchema.describe('How the values were made.'),
    license: z.string().describe('License of the maps.'),
    credit: z.string().describe('Credit line to show with the numbers.'),
  }),
  enrichment: resultEnrichment,
  enrichmentTrailer: { notice: { render: renderNotice } },
  errors: [
    ...AREA_ERRORS,
    SHARED_ERRORS.over_limit,
    {
      ...SHARED_ERRORS.source_unavailable,
      recovery:
        'Retry shortly, or call imagery_measure_area for vegetation or water from the satellite passes themselves.',
    },
    {
      ...SHARED_ERRORS.deadline_exceeded,
      recovery: 'Call again with a smaller area or fewer years, or retry in a minute.',
    },
    SHARED_ERRORS.server_busy,
  ],

  async handler(input, ctx) {
    ctx.enrich({ complete: true });
    using budget = startCallBudget(ctx.signal);
    const size = applyCap('size_px', input.size_px, LIMITS.maxPicturePx);
    const wanted = input.years.toSorted((a, b) => a - b);

    const work = await unlessTimeIsUp(budget, async () => {
      const area = await getServices().areas.resolve(input, budget, ctx);
      return { area, ...(await readYears(wanted, area, budget, ctx)) };
    });
    const first = work?.maps[0];
    if (!work || !first) {
      const failure = work?.failures[0];
      if (failure && failureReason(failure) === 'source_unavailable') throw failure;
      if (failure) {
        const message = `The map service did not deliver the maps of ${wanted.join(', ')} for this area.`;
        throw ctx.fail('source_unavailable', message, {}, { cause: failure });
      }
      throw ctx.fail(
        'deadline_exceeded',
        `The call reached its limit of ${LIMITS.callMs / 1000} s before the map of a year was read.`,
      );
    }

    const { area, maps } = work;
    const measured = measuredArea(area, first.grid);
    const add = pictureBlocks(ctx);
    const years = maps.map(({ codes, year }) => {
      const cover = coverOf(codes, measured);
      if (!input.include_map || cover.classes.length === 0) return { year, ...cover };
      const { grid, legend, png } = drawCoverMap(codes, measured, size.value);
      const nativeM = measured.grid.pixelM;
      const image = add(
        { png },
        { grid, legend, nativeM, role: 'land_cover', sourceUrls: [] },
        { license: LAND_COVER_LICENSE, credits: [landCoverCredit(String(year))] },
      );
      return { year, ...cover, image };
    });
    const last = maps.at(-1) ?? first;
    const change = last === first ? [] : coverChange(first.codes, last.codes, measured);
    const isMapped = years.some(({ classes }) => classes.length > 0);
    const missing = wanted.filter((year) => !maps.some((map) => map.year === year));

    if (missing.length > 0) ctx.enrich({ complete: false });
    const notes = [
      size.notice,
      ...areaNotes(area, measured),
      !isMapped &&
        'The land cover maps hold no data here. Use imagery_get_image for a picture of the area.',
      isMapped &&
        area.parts.length > 1 &&
        'Along the 180° meridian the maps have gaps and show some land as water. Compare mapped_percent between years, and check the area with imagery_get_image.',
      missing.length > 0 &&
        `${missing.join(', ')} could not be read; call again with years set to them.`,
      change.length > 0 &&
        'The maps are classified by a model each year, so small changes can be classification noise.',
    ].filter((note): note is string => typeof note === 'string');
    if (notes.length > 0) ctx.enrich.notice(notes.join(' '));

    const credit = landCoverCredit(yearsText(maps.map(({ year }) => year)));
    return {
      status: isMapped ? ('ok' as const) : ('not_mapped' as const),
      area: areaOutput(area),
      years,
      change,
      missing_years: missing,
      method: {
        formula: 'Ground area of the map pixels of each class',
        pixel_m: roundPixelM(measured.grid.pixelM),
        scene_ids: [],
        caveat:
          'A model assigns the classes from the Sentinel-2 images of a whole year, so similar classes such as crops and rangeland can be confused, and a pixel holds one class even where several meet.',
        credits: [credit],
      },
      license: LAND_COVER_LICENSE,
      credit,
    };
  },

  format: ({ area, change, credit, license, method, missing_years, status, years }) => {
    const [from, to] = [years[0]?.year, years.at(-1)?.year];
    const lines = [
      '## Land cover',
      fieldLine({ status, missing_years: missing_years.join(', ') || 'none' }),
      ...years.flatMap(({ classes, image, mapped_percent, year }) => [
        '',
        `### ${year}`,
        fieldLine({ year, mapped_percent }),
        ...(classes.length > 0
          ? classes.map(({ class: name, km2, percent }) => fieldLine({ class: name, km2, percent }))
          : ['- classes: none']),
        ...(image ? ['', formatPicture(image)] : []),
      ]),
      '',
      ...(change.length > 0
        ? [
            `### Change from ${from} to ${to}, on ground mapped in both`,
            ...change.map(({ change_km2, class: name, first_km2, last_km2 }) =>
              fieldLine({ class: name, first_km2, last_km2, change_km2 }),
            ),
          ]
        : ['### Change', '- none']),
      '',
      formatMethod(method),
      fieldLine({ license, credit }),
      '',
      formatArea(area),
    ];
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
