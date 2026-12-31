/**
 * @fileoverview The `imagery_find_scenes` tool: the passes that exist for a place and period, how clear each one is over the area, and the original files.
 * @module mcp-server/tools/definitions/find-scenes.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { findByName, findInPeriod } from '@/mcp-server/tools/find-scenes/find-passes.js';
import {
  assetsNotices,
  emptyNotice,
  foundNotices,
  missingLatestNotice,
  pageNotices,
  sourcesAfter,
} from '@/mcp-server/tools/find-scenes/list-notices.js';
import { type ListRequest, readListRequest } from '@/mcp-server/tools/find-scenes/list-request.js';
import { nearestCall } from '@/mcp-server/tools/find-scenes/nearest-call.js';
import { clearestFirst, readPage } from '@/mcp-server/tools/find-scenes/read-page.js';
import {
  assetFilterOf,
  FileSchema,
  formatFiles,
  shapeFiles,
} from '@/mcp-server/tools/find-scenes/scene-files.js';
import { areaInput } from '@/mcp-server/tools/shared/area-input.js';
import { applyCap } from '@/mcp-server/tools/shared/caps.js';
import { utcDay } from '@/mcp-server/tools/shared/dates.js';
import {
  fieldLine,
  fields,
  formatArea,
  formatScene,
  nestedLines,
  renderNotice,
} from '@/mcp-server/tools/shared/format.js';
import {
  blank,
  CursorSchema,
  DateTextSchema,
  SceneIdSchema,
  SceneSourceSchema,
} from '@/mcp-server/tools/shared/inputs.js';
import { missingDisasters } from '@/mcp-server/tools/shared/missing-disasters.js';
import {
  AREA_ERRORS,
  AreaSchema,
  areaOutput,
  resultEnrichment,
  SceneSchema,
  SHARED_ERRORS,
  sceneOutput,
} from '@/mcp-server/tools/shared/outputs.js';
import { CURSOR_MISMATCH, INVALID_CURSOR } from '@/mcp-server/tools/shared/paging.js';
import { cutPlaceNotice } from '@/mcp-server/tools/shared/picture-notices.js';
import {
  DATES,
  isPublisher,
  LIMITS,
  SCENE_SOURCES,
  SOURCE_ALIASES,
} from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import { settledLookup, startBeside } from '@/services/selection/beside.js';
import { partReached } from '@/services/selection/pass-order.js';
import { startCallBudget } from '@/services/shared/call-budget.js';
import { failureReason } from '@/services/shared/http.js';
import type { Publisher, SceneFile, SceneSource } from '@/services/types.js';

/** Lists the passes over one area. */
export const findScenesTool = tool('imagery_find_scenes', {
  description:
    'List the satellite and aerial images that exist for a place and period, one row per pass, with cloud and cover measured over the area, license, and credit line. Use it to choose a scene_id for the other tools, to see what a sharper source has, or, with include_files or assets, to get the original band files for GIS software. Use imagery_get_image to see a picture.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  auth: ['tool:imagery_find_scenes:read'],
  input: z.object({
    ...areaInput,
    start: blank(DateTextSchema.optional()).describe(
      `First day, month, or year. Default ${LIMITS.defaultListDays} days before end for sentinel-2, landsat, and sentinel-1, and no limit for the other sources, which hold few images.`,
    ),
    end: blank(DateTextSchema.optional()).describe('Last day, month, or year. Default today.'),
    sources: blank(
      z.array(blank(SceneSourceSchema, SOURCE_ALIASES)).max(SCENE_SOURCES.length).optional(),
    ).describe(
      'Sources to list include sentinel-2, landsat, sentinel-1, naip, openaerialmap and the disaster publishers vantor, maxar, planet and noaa. Default all but sentinel-1.',
    ),
    max_area_cloud: blank(z.number().min(0).max(100).optional()).describe(
      'Leave out passes with more cloud than this over the area, in percent. Passes without a measured figure stay in and say so.',
    ),
    sort: blank(z.enum(['newest', 'clearest']).default('newest')).describe(
      "newest (default), or clearest: the pages run from the provider's lowest cloud figure up, and each page is then ordered by the clear ground measured over the area.",
    ),
    near_date: blank(DateTextSchema.optional()).describe(
      `A day as YYYY-MM-DD. Lists the passes nearest to it first, in place of sort. Without start and end, the period is ${LIMITS.defaultListDays} days either side of it for sentinel-2, landsat, and sentinel-1, and has no limit for the other sources.`,
    ),
    scene_ids: blank(z.array(SceneIdSchema).max(LIMITS.maxSceneIds).optional()).describe(
      'List exactly these passes over the area, on one page. Replaces the dates, sources, cloud filter, order, limit, and cursor.',
    ),
    include_files: blank(z.boolean().default(false)).describe(
      'Add every file of each pass with its URL, resolution, and size. Combine with scene_ids or assets for a short answer.',
    ),
    assets: blank(
      z.array(z.string().max(LIMITS.maxAssetChars)).max(LIMITS.maxAssets).optional(),
    ).describe(
      'Return only these file asset names per pass, matched without regard to case, such as ["B04", "B08", "SCL"] for sentinel-2 or ["red", "nir08", "qa_pixel"] for landsat. Naming any asset turns files on even without include_files.',
    ),
    limit: blank(z.number().int().min(1).default(LIMITS.defaultScenesPerPage)).describe(
      `Passes per page. Default ${LIMITS.defaultScenesPerPage}; a larger value than ${LIMITS.maxScenesPerPage} is lowered to ${LIMITS.maxScenesPerPage} and says so.`,
    ),
    cursor: blank(CursorSchema.optional()).describe(
      'next_cursor from the previous page, with the same inputs. limit, include_files, and assets may change.',
    ),
  }),
  output: z.object({
    area: AreaSchema.describe('The area searched.'),
    start: z
      .string()
      .optional()
      .describe(
        'First day searched in the sources that pass every few days. Absent with scene_ids, or when only other sources were searched without a start.',
      ),
    end: z
      .string()
      .optional()
      .describe(
        'Last day searched. With near_date alone it holds for the sources that pass every few days. Absent with scene_ids.',
      ),
    total_passes: z
      .number()
      .int()
      .describe(
        'Passes in the period before the cloud filter, on all pages together. It can change by a few from page to page when notice says that a page comes from the Earth Search copy, which can hold a pass that the main catalog lacks, or lack one.',
      ),
    scenes: z
      .array(
        SceneSchema.extend({
          area_checked: z
            .boolean()
            .describe(
              `False when the read ran out of time, the service failed, or a NOAA flight needed more than ${LIMITS.noaaTiles} tiles.`,
            ),
          files: z
            .array(FileSchema)
            .optional()
            .describe(
              'Files of the pass over the area. Present with include_files or assets; empty when none match assets.',
            ),
        }).describe('One pass.'),
      )
      .describe('The passes on this page.'),
    filtered_out: z.number().int().describe('Passes on this page left out by max_area_cloud.'),
    unknown_scene_ids: z
      .array(z.string())
      .describe('Values of scene_ids that are malformed or name no pass over this area.'),
    latest_by_source: z
      .array(
        z
          .object({
            source: z.enum(SCENE_SOURCES).describe('Source.'),
            date: z.string().describe('UTC date of its newest pass here, whatever the period.'),
            scene_id: z.string().describe('That pass.'),
          })
          .describe('One source.'),
      )
      .optional()
      .describe(
        'Newest pass of every source that has one here. Absent when the lookup did not finish.',
      ),
    next_cursor: z
      .string()
      .optional()
      .describe('Pass as cursor for the next page. Absent on the last page.'),
  }),
  enrichment: resultEnrichment,
  enrichmentTrailer: { notice: { render: renderNotice } },
  errors: [
    ...AREA_ERRORS,
    {
      ...SHARED_ERRORS.invalid_date,
      recovery: `Pass near_date as YYYY-MM-DD, and start and end as YYYY-MM-DD, YYYY-MM, or YYYY, between ${DATES.earliestDay.slice(0, 7)} and today.`,
    },
    {
      ...SHARED_ERRORS.unknown_scene,
      when: 'None of the scene_ids names a pass over the area.',
      recovery:
        'Call again without scene_ids, with the source in sources and the dates in start and end, to list the passes over this area with their IDs.',
    },
    SHARED_ERRORS.over_limit,
    CURSOR_MISMATCH,
    INVALID_CURSOR,
    {
      ...SHARED_ERRORS.source_unavailable,
      recovery: 'Retry shortly, or set sources to others, such as ["landsat"] or ["sentinel-1"].',
    },
    SHARED_ERRORS.deadline_exceeded,
  ],

  async handler(input, ctx) {
    ctx.enrich({ complete: true });
    using budget = startCallBudget(ctx.signal);
    const { areas, catalog } = getServices();
    const { cursor, max_area_cloud: maxAreaCloud } = input;
    const assetFilter = assetFilterOf(input.assets);
    const showFiles = input.include_files || assetFilter !== undefined;
    const sceneIds = [...new Set(input.scene_ids?.map((id) => id.trim()))];
    // Named passes replace everything a list is made from.
    let request = sceneIds.length === 0 ? readListRequest(input) : undefined;
    const limit = request
      ? applyCap('limit', input.limit, LIMITS.maxScenesPerPage)
      : { value: sceneIds.length };

    try {
      const area = await areas.resolve(input, budget, ctx);
      using newest = startBeside(budget, (own) => catalog.latestBySource(area, own, ctx));
      const search = (selection: ListRequest) =>
        findInPeriod(selection, { cursor, limit: limit.value, maxAreaCloud }, area, budget, ctx);
      const found = request
        ? await search(request).catch((error: unknown) => {
            if (!cursor || input.sources || failureReason(error) !== 'cursor_mismatch') throw error;
            // A list started before NOAA joined the defaults must finish with its original sources.
            const sources = SCENE_SOURCES.filter((id) => id !== 'sentinel-1' && id !== 'noaa');
            request = readListRequest({ ...input, sources });
            return search(request);
          })
        : await findByName(sceneIds, area, budget, ctx);
      if (!request && found.total === 0) {
        throw ctx.fail(
          'unknown_scene',
          `None of the scene_ids given (${sceneIds.length}) names a pass over this area.`,
        );
      }
      const rule = { limit: limit.value, maxAreaCloud: request && maxAreaCloud };
      const page = await readPage(found.passes, rule, area, budget, ctx);

      // An empty list waits for the full lookup; a populated page waits briefly so cached or fast lookups finish.
      const latestOutcome =
        found.total === 0 ? await newest.end() : await newest.endWithin(LIMITS.besideWaitMs);
      const latest = settledLookup(latestOutcome, ctx, 'The lookup of newest passes failed.');

      const nextCursor = found.cursorAfter(page.passed);
      const hasNextPage = nextCursor !== undefined;
      const isSortedByCloud =
        request !== undefined && !request.nearest && input.sort === 'clearest';
      const sources = request?.sources ?? SCENE_SOURCES;
      const emptyPeriod = found.total === 0 ? found.period : undefined;
      const emptySources = emptyPeriod
        ? sources.filter((source) => !found.failed.includes(source))
        : [];
      const emptyPublishers = emptySources.filter(
        (source): source is Publisher => isPublisher(source) && !latest?.has(source),
      );
      const [missingReleases, next] = await Promise.all([
        missingDisasters(area, emptyPublishers, budget, ctx),
        emptyPeriod &&
          nearestCall(
            sourcesAfter(emptyPeriod, emptySources, latest),
            emptyPeriod,
            area,
            budget,
            ctx,
          ),
      ]);
      const orderedRows = isSortedByCloud ? clearestFirst(page.rows) : page.rows;
      const availableBySource = new Map<SceneSource, Map<string, string>>();
      const scenes = orderedRows.map(({ check, pass }) => {
        // An image of one street leaves no pixel on the grid of a city, so its outline tells where it is.
        const part = check?.covers === 0 && pass.source !== 'noaa' && partReached(pass, area);
        const rawFiles = showFiles ? catalog.files(pass) : undefined;
        if (rawFiles && assetFilter)
          recordAvailableAssets(availableBySource, pass.source, rawFiles);
        return {
          ...sceneOutput(pass, { check, requested: request?.nearest }),
          ...(part && { covers_bbox: [...part] }),
          area_checked: check !== undefined,
          ...(rawFiles && { files: shapeFiles(rawFiles, assetFilter) }),
        };
      });
      const notices = [
        limit.notice,
        cutPlaceNotice(area),
        emptyPeriod && emptySources.length > 0
          ? emptyNotice(emptyPeriod, emptySources, latest, next, missingReleases, maxAreaCloud)
          : undefined,
        emptyPeriod && cursor ? 'Leave out cursor when changing the search.' : undefined,
        ...foundNotices(found, sources),
        ...pageNotices(page, {
          hasNextPage,
          isPagedByCloud: isSortedByCloud && (hasNextPage || cursor !== undefined),
          maxAreaCloud,
          sources,
        }),
        missingLatestNotice(latest),
        ...(assetFilter
          ? assetsNotices(
              assetFilter,
              new Map(
                Array.from(availableBySource, ([source, seen]) => [source, [...seen.values()]]),
              ),
            )
          : []),
      ].filter((notice) => notice !== undefined);
      const isWhole =
        found.completeBackTo === undefined &&
        [found.failed, found.unanswered, found.unknown].every(({ length }) => length === 0) &&
        page.rows.every(({ check }) => check) &&
        latest !== undefined;
      if (!isWhole) ctx.enrich({ complete: false });
      if (notices.length > 0) ctx.enrich.notice(notices.join(' '));

      return {
        area: areaOutput(area),
        ...(found.period?.from && { start: found.period.from }),
        ...(found.period && { end: found.period.to }),
        total_passes: found.total,
        scenes,
        filtered_out: page.filteredOut,
        unknown_scene_ids: [...found.unknown],
        ...(latest && {
          latest_by_source: Array.from(latest, ([source, { sceneId, takenAt }]) => ({
            source,
            date: utcDay(takenAt),
            scene_id: sceneId,
          })),
        }),
        ...(hasNextPage && { next_cursor: nextCursor }),
      };
    } catch (error) {
      if (!budget.expired) throw error;
      throw ctx.fail(
        'deadline_exceeded',
        `The search did not finish within ${LIMITS.callMs / 1000} s.`,
        {},
        { cause: error },
      );
    }
  },

  format: ({ area, scenes, ...list }) => [
    {
      type: 'text',
      text: [
        [
          `## Passes on this page: ${scenes.length}`,
          fieldLine({
            total_passes: list.total_passes,
            filtered_out: list.filtered_out,
            start: list.start,
            end: list.end,
          }),
          fieldLine({ next_cursor: list.next_cursor }),
          fieldLine({ unknown_scene_ids: list.unknown_scene_ids.join(', ') || 'none' }),
          ...formatLatest(list.latest_by_source),
        ].join('\n'),
        formatArea(area),
        ...scenes.map(({ area_checked, files, ...scene }, index) =>
          [
            `### Pass ${index + 1}: ${scene.source}, ${scene.taken_at.slice(0, 10)}`,
            formatScene(scene),
            fieldLine({ area_checked }),
            ...(files
              ? files.length > 0
                ? ['- files:', ...formatFiles(files)]
                : ['- files: none']
              : []),
          ].join('\n'),
        ),
      ].join('\n\n'),
    },
  ],
});

function recordAvailableAssets(
  bySource: Map<SceneSource, Map<string, string>>,
  source: SceneSource,
  files: readonly SceneFile[],
): void {
  let seen = bySource.get(source);
  if (!seen) {
    seen = new Map();
    bySource.set(source, seen);
  }
  for (const { asset } of files) {
    const key = asset.toLowerCase();
    if (!seen.has(key)) seen.set(key, asset);
  }
}

function formatLatest(
  latest: readonly { date: string; scene_id: string; source: string }[] | undefined,
): string[] {
  if (!latest) return [fieldLine({ latest_by_source: undefined })];
  return nestedLines(
    'latest_by_source',
    latest.map(({ date, scene_id, source }) => fields({ source, date, scene_id })),
  );
}
