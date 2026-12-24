/**
 * @fileoverview The `imagery_get_image` tool: the picture of a place, from the latest usable pass or the one nearest a date.
 * @module mcp-server/tools/definitions/get-image.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import {
  findCandidates,
  findPicture,
  onlyCandidate,
} from '@/mcp-server/tools/get-image/find-picture.js';
import {
  nothingNotices,
  shownNotices,
  unreadNotice,
} from '@/mcp-server/tools/get-image/image-notices.js';
import {
  finishedLookup,
  missingSharperNotice,
  searchSharper,
  sharperThan,
} from '@/mcp-server/tools/get-image/sharper.js';
import { areaInput } from '@/mcp-server/tools/shared/area-input.js';
import { applyCap } from '@/mcp-server/tools/shared/caps.js';
import { parseDate, utcDay } from '@/mcp-server/tools/shared/dates.js';
import {
  fieldLine,
  formatArea,
  formatPicture,
  renderNotice,
} from '@/mcp-server/tools/shared/format.js';
import { blank, SourceChoiceSchema, ViewSchema } from '@/mcp-server/tools/shared/inputs.js';
import {
  AREA_ERRORS,
  AreaSchema,
  areaOutput,
  ImageSchema,
  resultEnrichment,
  roundPercent,
  SceneSchema,
  SHARED_ERRORS,
  SkippedSchema,
  sceneOutput,
} from '@/mcp-server/tools/shared/outputs.js';
import { pictureBlocks } from '@/mcp-server/tools/shared/picture.js';
import {
  cutPlaceNotice,
  cutSearchNotice,
  listed,
} from '@/mcp-server/tools/shared/picture-notices.js';
import { passAsRead } from '@/services/pixels/earth-search-copy.js';
import {
  LIMITS,
  SOURCE_ALIASES,
  SOURCES,
  THRESHOLDS,
  VIEW_ALIASES,
} from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import { startBeside } from '@/services/selection/beside.js';
import { defaultView, hasView, sourceGroups } from '@/services/selection/search-scope.js';
import { startCallBudget } from '@/services/shared/call-budget.js';
import type { SceneSource, SeenPass } from '@/services/types.js';

const SharperSchema = z
  .object({
    scene_id: z.string().describe('Pass it with the same area to imagery_get_image.'),
    date: z.string().describe('UTC date of the image.'),
    m_per_px: z.number().describe('Ground size of one pixel in meters.'),
    license: z.string().describe('License of the image.'),
    non_commercial: z.boolean().describe('True when the license forbids commercial use.'),
  })
  .describe('A sharper image that touches the area. Its cover was not measured.');

/** Shows one place on one date. */
export const getImageTool = tool('imagery_get_image', {
  description:
    'Get a satellite or aerial picture of a place. Returns the most recent usable pass by default, or the usable pass nearest a date, as one JPEG image, north up, with its date, source, cloud over the area, license, and credit line. Free satellite images show fields, coastlines, and city blocks at 10 to 30 m per pixel; sharper images that exist for the place are listed, not substituted. Use imagery_compare_dates for before and after an event.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  auth: ['tool:imagery_get_image:read'],
  input: z.object({
    ...areaInput,
    date: blank(z.string().default('latest')).describe(
      'latest (default), a day as YYYY-MM-DD, a month as YYYY-MM, or a year as YYYY. A day returns the nearest usable pass, before or after it; a month or year prefers passes inside it.',
    ),
    search_days: blank(z.number().int().min(1).default(LIMITS.defaultImageSearchDays)).describe(
      `How far to look in sentinel-2, landsat, and sentinel-1: back from today for latest, either side of a date. Default ${LIMITS.defaultImageSearchDays}; a larger value than ${LIMITS.maxSearchDays} is lowered to ${LIMITS.maxSearchDays} and says so. The other sources hold few images, so they are searched 3 years either side of a date, and back to their newest image for latest.`,
    ),
    scene_id: blank(z.string().optional()).describe(
      'A pass from imagery_find_scenes or an earlier result. Replaces date, search_days, and source, and is shown whatever its cloud.',
    ),
    view: blank(ViewSchema.optional(), VIEW_ALIASES).describe(
      'natural (default, but radar with sentinel-1) is true color; infrared shows healthy plants in red; shortwave separates burned ground, bare soil, and water; radar sees through cloud and darkness. sentinel-2 and landsat have all but radar, sentinel-1 has radar alone, naip natural and infrared, and the other sources natural alone. With source auto, radar means sentinel-1.',
    ),
    source: blank(SourceChoiceSchema.default('auto'), SOURCE_ALIASES).describe(
      'auto (default) uses Sentinel-2 from July 2015 and Landsat before. Or sentinel-2, landsat, sentinel-1, naip, vantor, maxar, planet, disaster_release (the last three together), or openaerialmap.',
    ),
    max_area_cloud: blank(
      z.number().min(0).max(100).default(LIMITS.defaultMaxAreaCloudPercent),
    ).describe(
      'Most cloud accepted over the area, in percent. When no pass meets it, the clearest one is returned and marked best_available.',
    ),
    size_px: blank(
      z.number().int().min(LIMITS.minPicturePx).default(LIMITS.defaultPicturePx),
    ).describe(
      `Longest side of the picture in pixels. Default ${LIMITS.defaultPicturePx}; a larger value than ${LIMITS.maxPicturePx} is lowered to ${LIMITS.maxPicturePx} and says so.`,
    ),
  }),
  output: z.object({
    status: z
      .enum(['usable', 'best_available', 'cloud_unknown', 'none'])
      .describe(
        `usable: covers at least ${THRESHOLDS.usableCoverPercent}% of the area and meets max_area_cloud (radar and naip need the cover alone). best_available: no pass met both, and this one has the most clear ground; read covers_area_percent and area_cloud_percent. cloud_unknown: covers the area, and cloud was not measured. none: no picture.`,
      ),
    area: AreaSchema.describe('The area shown.'),
    scene: SceneSchema.optional().describe('The pass shown. Absent when status is none.'),
    image: ImageSchema.optional().describe(
      'The picture in image block 1. Absent when status is none.',
    ),
    skipped: z
      .array(SkippedSchema.describe('A pass that was read and not used.'))
      .describe(
        'Passes that were read and rejected, in the order they were tried: nearest the requested date first, or within a month or year those with the lowest provider cloud figure first.',
      ),
    not_checked: z.number().int().describe('Passes in the window that were not read for cloud.'),
    sharper: z
      .array(SharperSchema)
      .optional()
      .describe(
        `The image nearest the requested date from each sharper source, up to ${LIMITS.maxSharper}. Absent when the lookup did not finish.`,
      ),
  }),
  enrichment: resultEnrichment,
  enrichmentTrailer: { notice: { render: renderNotice } },
  errors: [
    ...AREA_ERRORS,
    SHARED_ERRORS.invalid_date,
    SHARED_ERRORS.view_not_available,
    SHARED_ERRORS.unknown_scene,
    SHARED_ERRORS.over_limit,
    SHARED_ERRORS.source_unavailable,
    SHARED_ERRORS.deadline_exceeded,
    SHARED_ERRORS.server_busy,
  ],

  async handler(input, ctx) {
    ctx.enrich({ complete: true });
    using budget = startCallBudget(ctx.signal);
    const { areas, catalog } = getServices();
    const { max_area_cloud: maxAreaCloud, scene_id: sceneId, source: choice } = input;
    const size = applyCap('size_px', input.size_px, LIMITS.maxPicturePx);
    const days = applyCap('search_days', input.search_days, LIMITS.maxSearchDays);
    // A scene_id takes the place of the date, so what `date` holds is not read then.
    const date = parseDate('date', sceneId === undefined ? input.date : 'latest');

    try {
      const area = await areas.resolve(input, budget, ctx);
      const named =
        sceneId === undefined ? undefined : await catalog.byId(sceneId, area, budget, ctx);
      if (sceneId !== undefined && !named) {
        throw ctx.fail(
          'unknown_scene',
          `scene_id ${sceneId} is malformed, does not exist, or does not touch this area.`,
        );
      }
      const view = input.view ?? defaultView(named?.source ?? choice);
      const groups = named ? [[named.source]] : sourceGroups(choice, view, date.from);
      const blind = groups.flat().find((source) => !hasView(source, view));
      if (blind) {
        throw ctx.fail(
          'view_not_available',
          `${blind} has no ${view} view. It has ${listed(SOURCES[blind].views, 'conjunction')}.`,
        );
      }

      const requested = named ? undefined : date;
      const day = named && utcDay(named.takenAt);
      const around = day === undefined ? date : ({ kind: 'day', from: day, to: day } as const);
      using sharperLookup = startBeside(budget, (own) => searchSharper(around, area, own, ctx));
      const candidates = named
        ? onlyCandidate(named)
        : await findCandidates(
            { groups, requested: date, searchDays: days.value },
            area,
            budget,
            ctx,
          );
      const rule = { maxAreaCloud, sizePx: size.value, testDamage: !named, view };
      const found = await findPicture(candidates, rule, area, budget, ctx);
      const { picked, rejected, shown } = found;
      if (picked.status === 'not_finished') {
        throw ctx.fail(
          'deadline_exceeded',
          'No pass over this area could be read for cloud in the time for one call.',
        );
      }
      if (named && !shown) {
        // The service lists scenes whose file is gone, or holds measured values in place of a picture.
        if (rejected.some(({ rejected: reason }) => reason === 'read_failed')) {
          throw ctx.fail(
            'unknown_scene',
            `${named.sceneId} is listed for this area, but the image service has no picture of it here.`,
            {
              recovery: {
                hint: 'Use another scene: pass a different scene_id from imagery_find_scenes, or leave scene_id out for the best pass there is.',
              },
            },
          );
        }
        throw ctx.fail('unknown_scene', `${named.sceneId} holds no image of this area.`);
      }

      // The lookup never holds a picture back. Without a picture it is the best answer left.
      const sharper = finishedLookup(shown ? sharperLookup.ended : await sharperLookup.end(), ctx);
      // Without any pass, the advice depends on whether the area has one at another date.
      const isEmpty = candidates.passes.length === 0;
      using lookup = isEmpty
        ? startBeside(budget, (own) => catalog.latestBySource(area, own, ctx))
        : undefined;
      const newest = await lookup?.end();
      ctx.signal.throwIfAborted();
      const asked = {
        choice,
        maxAreaCloud,
        requested,
        searchDays: days.value,
        sizePx: size.value,
      };
      const isUnread =
        picked.notChecked > 0 && (picked.status === 'none' || picked.status === 'best_available');
      const notices = [
        size.notice,
        requested && days.notice,
        cutPlaceNotice(area),
        ...(shown
          ? shownNotices(shown, candidates, rejected, asked)
          : nothingNotices(
              candidates,
              asked,
              newest && 'value' in newest ? newest.value : undefined,
            )),
        isUnread ? unreadNotice(picked.notChecked) : undefined,
        cutSearchNotice(candidates.completeBackTo),
        missingSharperNotice(sharper),
      ].filter((fragment) => fragment !== undefined);
      if (isUnread || candidates.completeBackTo || !sharper || sharper.failed.length > 0) {
        ctx.enrich({ complete: false });
      }
      if (notices.length > 0) ctx.enrich.notice(notices.join(' '));

      const add = pictureBlocks(ctx);
      return {
        status: picked.status,
        area: areaOutput(area),
        ...(shown && {
          scene: sceneOutput(passAsRead(shown.pass, shown.check, shown.rendered), {
            check: shown.check,
            requested: requested?.kind === 'latest' ? undefined : requested,
          }),
          image: add(shown.rendered.jpeg, {
            grid: shown.grid,
            nativeM: shown.pass.nativeM,
            role: 'scene',
            sourceUrls: shown.rendered.sourceUrls,
            view,
          }),
        }),
        skipped: rejected.map(skippedOutput),
        not_checked: picked.notChecked,
        ...(sharper && {
          sharper: sharperThan(shown?.pass.nativeM ?? coarsestOf(candidates.searched), sharper),
        }),
      };
    } catch (error) {
      if (budget.expired && error === budget.signal.reason) {
        throw ctx.fail(
          'deadline_exceeded',
          'The time for one call ran out before the picture was made.',
          {},
          { cause: error },
        );
      }
      throw error;
    }
  },

  format: ({ area, image, not_checked, scene, sharper, skipped, status }) => {
    const lines = [
      `## Picture: ${status}`,
      fieldLine({ status, not_checked }),
      '',
      ...(image ? [formatPicture(image, scene), ''] : []),
      formatArea(area),
      '',
      '### Skipped passes',
      ...(skipped.length > 0
        ? skipped.map(({ area_cloud_percent, covers_area_percent, date, reason, scene_id }) =>
            fieldLine({ scene_id, date, reason, area_cloud_percent, covers_area_percent }),
          )
        : ['- skipped: none']),
      '',
      '### Sharper images',
      ...sharperLines(sharper),
    ];
    return [{ type: 'text', text: lines.join('\n') }];
  },
});

/** The record of a rejected pass. */
function skippedOutput({ check, pass, rejected = 'read_failed' }: SeenPass) {
  return {
    scene_id: pass.sceneId,
    date: utcDay(pass.takenAt),
    reason: rejected,
    ...(check?.cloud !== undefined && { area_cloud_percent: roundPercent(check.cloud) }),
    ...(check && { covers_area_percent: roundPercent(check.covers) }),
  };
}

/** Coarsest pixel of the sources searched, in meters. Anything finer is news when they hold no image. */
function coarsestOf(sources: readonly SceneSource[]): number {
  return Math.max(...sources.map((source) => SOURCES[source].pixelM[1]));
}

function sharperLines(sharper: z.infer<typeof SharperSchema>[] | undefined): string[] {
  if (!sharper) return ['- sharper: not available'];
  if (sharper.length === 0) return ['- sharper: none'];
  return sharper.map(({ date, license, m_per_px, non_commercial, scene_id }) =>
    fieldLine({ scene_id, date, m_per_px, license, non_commercial }),
  );
}
