/**
 * @fileoverview The `imagery_compare_dates` tool: matching pictures of a place before and after an event, and the change measured between them.
 * @module mcp-server/tools/definitions/compare-dates.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  ChangeSchema,
  formatChange,
  measuredOutput,
  unmeasuredOutput,
} from '@/mcp-server/tools/compare-dates/change-output.js';
import { isMade, makePair, pictureFailure } from '@/mcp-server/tools/compare-dates/make-pair.js';
import {
  changeNotices,
  gridNotices,
  pickNotices,
  resumeAdvice,
  unfinishedNotices,
} from '@/mcp-server/tools/compare-dates/pair-notices.js';
import {
  isAccepted,
  type PickedSide,
  pickPair,
} from '@/mcp-server/tools/compare-dates/pick-pair.js';
import { mismatchOf, planOf } from '@/mcp-server/tools/compare-dates/plan.js';
import {
  formatSide,
  SideSchema,
  sideOutput,
} from '@/mcp-server/tools/compare-dates/side-output.js';
import {
  countedFrom,
  eventText,
  namedDays,
  onBoth,
  orderProblem,
  readEvent,
  readSide,
  SIDES,
  type Side,
  type SideInput,
} from '@/mcp-server/tools/compare-dates/sides.js';
import { areaInput } from '@/mcp-server/tools/shared/area-input.js';
import { applyCap } from '@/mcp-server/tools/shared/caps.js';
import { fieldLine, formatArea, renderNotice } from '@/mcp-server/tools/shared/format.js';
import {
  blank,
  DateTextSchema,
  SceneIdSchema,
  SourceChoiceSchema,
  ViewSchema,
} from '@/mcp-server/tools/shared/inputs.js';
import { areaNotes } from '@/mcp-server/tools/shared/measured-area.js';
import { missingDisasters } from '@/mcp-server/tools/shared/missing-disasters.js';
import {
  AREA_ERRORS,
  AreaSchema,
  areaOutput,
  resultEnrichment,
  SHARED_ERRORS,
} from '@/mcp-server/tools/shared/outputs.js';
import { pictureBlocks } from '@/mcp-server/tools/shared/picture.js';
import {
  copyNotice,
  cutPlaceNotice,
  listed,
  reachedPartHint,
  viewProblem,
} from '@/mcp-server/tools/shared/picture-notices.js';
import { temperatureNotice } from '@/mcp-server/tools/shared/temperature-notice.js';
import { unreadNotices } from '@/mcp-server/tools/shared/terrain.js';
import {
  CHANGE_KINDS,
  CHANGE_METHODS,
  DATES,
  isPublisher,
  LIMITS,
  SOURCE_ALIASES,
  TIER_WARNING,
  VIEW_ALIASES,
} from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import { startCallBudget } from '@/services/shared/call-budget.js';
import { failureReason } from '@/services/shared/http.js';
import type { Publisher } from '@/services/types.js';

/** Compares one place on two dates. */
export const compareDatesTool = tool('imagery_compare_dates', {
  description:
    'Get matching pictures of a place before and after an event, on one grid, and optionally measure what changed. Give event_date to have the last usable pass before it and the first after it picked, or name either side with before and after. Set change to burned_area, vegetation, open_water, or new_water_radar for a change map and square kilometers. House-level disaster imagery is used when it covers the area on both sides and no change is asked for. Both sides come from one source, except that disaster images can pair two publishers and two scene IDs can name any two sources.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  auth: ['tool:imagery_compare_dates:read'],
  input: z.object({
    ...areaInput,
    event_date: blank(DateTextSchema.optional()).describe(
      'Day (YYYY-MM-DD) or month (YYYY-MM) of the event, UTC. Fills each side that before or after does not name. No pass of that day, or of any day of that month, is picked, so give the day when it is known. The first pass after the first day of a long fire or flood can show a small part of it: give a day once it was over as after.',
    ),
    // Each side takes a date or a scene ID, and a scene ID is the longer of the two.
    before: blank(SceneIdSchema.optional()).describe(
      'The earlier side: a day, a month, a year, a range such as 2024-10-01/2024-10-20, or a scene_id. A day takes the nearest usable pass within search_days, earlier or later; a month, a year, or a range takes only passes inside it.',
    ),
    after: blank(SceneIdSchema.optional()).describe(
      'The later side, in the same forms as before, or latest.',
    ),
    search_days: blank(z.number().int().min(1).default(LIMITS.defaultCompareSearchDays)).describe(
      `How far to look from event_date, or either side of a day, in sentinel-2, landsat, and sentinel-1. A month, a year, or a range is searched as it is. Default ${LIMITS.defaultCompareSearchDays}; a larger value than ${LIMITS.maxSearchDays} is lowered to ${LIMITS.maxSearchDays} and says so. The other sources hold few images, so they are searched 3 years instead.`,
    ),
    view: blank(ViewSchema.optional(), VIEW_ALIASES).describe(
      'natural (default except on sentinel-1), infrared and shortwave are available on sentinel-2 and landsat. naip has natural and infrared, sentinel-1 radar alone and the other sources natural alone. temperature uses Landsat surface pixels on one Celsius scale for both maps. new_water_radar requires radar.',
    ),
    source: blank(SourceChoiceSchema.default('auto'), SOURCE_ALIASES).describe(
      'auto (default) prefers disaster releases for natural pictures without a change measurement, then Sentinel-2 or Landsat. temperature selects Landsat. disaster_release includes vantor, maxar, planet and noaa. Applies to each side not given as a scene_id.',
    ),
    max_area_cloud: blank(
      z.number().min(0).max(100).default(LIMITS.defaultMaxAreaCloudPercent),
    ).describe(
      'Most cloud accepted over the area on each side, in percent. When a change is measured, haze and shadow count as cloud, because the ground below them is left out.',
    ),
    change: blank(z.enum(['none', ...CHANGE_KINDS]).default('none')).describe(
      'What to measure. none (default): pictures alone. burned_area: drop in burn ratio. vegetation: loss and gain of green cover. open_water: water gained and lost. These three need sentinel-2 or landsat. new_water_radar: ground newly dark to radar, which works through cloud and needs sentinel-1. Leave source out to have the right one picked.',
    ),
    size_px: blank(
      z.number().int().min(LIMITS.minPicturePx).default(LIMITS.defaultPicturePx),
    ).describe(
      `Longest side of each photograph and of the change map in pixels; the change map never goes over ${LIMITS.measureGridPx} pixels. Default ${LIMITS.defaultPicturePx}; a larger value than ${LIMITS.maxPicturePx} is lowered to ${LIMITS.maxPicturePx} and says so.`,
    ),
  }),
  output: z.object({
    area: AreaSchema.describe('The area compared.'),
    event_date: z.string().optional().describe('Event date used, when one was given.'),
    before: SideSchema.describe('The earlier side.'),
    after: SideSchema.describe('The later side.'),
    change: ChangeSchema.optional().describe('What changed. Absent when change was none.'),
  }),
  enrichment: resultEnrichment,
  enrichmentTrailer: { notice: { render: renderNotice } },
  errors: [
    ...AREA_ERRORS,
    {
      ...SHARED_ERRORS.invalid_date,
      recovery: `Pass event_date as YYYY-MM-DD or YYYY-MM. before and after also take YYYY, or two dates joined by a slash. All lie between ${DATES.earliestDay.slice(0, 7)} and today.`,
    },
    SHARED_ERRORS.view_not_available,
    SHARED_ERRORS.unknown_scene,
    SHARED_ERRORS.noaa_tile_limit,
    SHARED_ERRORS.over_limit,
    SHARED_ERRORS.source_unavailable,
    SHARED_ERRORS.deadline_exceeded,
    SHARED_ERRORS.server_busy,
    {
      reason: 'dates_required',
      code: JsonRpcErrorCode.ValidationError,
      when: 'No event_date was given, and before or after is missing.',
      recovery: 'Pass event_date, or both before and after.',
    },
    {
      reason: 'sides_out_of_order',
      code: JsonRpcErrorCode.ValidationError,
      when: 'before is not earlier than after, the two ranges overlap, or a side lies on the wrong side of event_date.',
      recovery:
        'Put the earlier date in before and the later one in after, without overlap and on their own sides of event_date, or leave event_date out.',
    },
    {
      reason: 'sides_do_not_match',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A change was asked for with sides from different sources, or the sides are two radar passes from different orbits. The message names both.',
      recovery:
        'Pick both scenes from one source with imagery_find_scenes, or leave source out. For sentinel-1, set sources to ["sentinel-1"] there and take two IDs that end in the same R number.',
    },
    {
      reason: 'change_not_available',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The source cannot give the change asked for. The message names the sources that can.',
      recovery:
        'Leave source and view out to have the right source picked, and give a scene_id only from a source the message names. imagery_list_reference with topic change_methods lists the sources of each method.',
    },
  ],

  async handler(input, ctx) {
    ctx.enrich({ complete: true });
    using budget = startCallBudget(ctx.signal);
    const { areas, catalog } = getServices();
    const change = input.change === 'none' ? undefined : input.change;
    const size = applyCap('size_px', input.size_px, LIMITS.maxPicturePx);
    const days = applyCap('search_days', input.search_days, LIMITS.maxSearchDays);
    const event = readEvent(input.event_date);
    const missing = SIDES.filter((name) => input[name] === undefined);
    if (!event && missing.length > 0) {
      throw ctx.fail(
        'dates_required',
        `There is no event_date to fill ${listed(missing, 'conjunction')}.`,
      );
    }
    const written = onBoth((name) => readSide(name, input[name]));

    try {
      const area = await areas.resolve(input, budget, ctx);
      const lookUp = async (side: SideInput): Promise<Side | undefined> => {
        if (side.by !== 'scene') return side;
        const pass = await catalog.byId(side.sceneId, area, budget, ctx);
        return pass && { by: 'scene', pass };
      };
      const [before, after] = await Promise.all([lookUp(written.before), lookUp(written.after)]);
      if (!before || !after) {
        const name = before ? 'after' : 'before';
        throw ctx.fail(
          'unknown_scene',
          `${name} is ${input[name]}, which is malformed, does not exist, or does not touch this area.`,
        );
      }
      const sides = { before, after };
      const disorder = orderProblem(sides, event);
      if (disorder) throw ctx.fail('sides_out_of_order', disorder);

      const { source: choice, view: wantedView } = input;
      if (wantedView === 'temperature' && change === 'new_water_radar') {
        throw ctx.fail(
          'view_not_available',
          'new_water_radar requires radar. For Landsat temperature maps set change to none.',
        );
      }
      const firstDay = namedDays('before', before, event).from;
      const plan = planOf(sides, { change, choice, view: wantedView }, firstDay);
      const { view } = plan;
      const sources = [...plan.sources.before, ...plan.sources.after];
      const unfit = change && sources.find((source) => !CHANGE_METHODS[change].inputs[source]);
      if (change && unfit) {
        const fit = listed(Object.keys(CHANGE_METHODS[change].inputs), 'disjunction');
        const hint = choice === 'auto' && wantedView === 'radar' ? ' Leave view out.' : '';
        throw ctx.fail(
          'change_not_available',
          `${change} cannot be measured from ${unfit}. It needs ${fit}.${hint}`,
        );
      }
      const blind = viewProblem(sources, view);
      if (blind) throw ctx.fail('view_not_available', blind);
      const mismatch = mismatchOf(sides, plan, change);
      if (mismatch) throw ctx.fail('sides_do_not_match', mismatch);

      const asked = {
        change,
        choice,
        view,
        event,
        maxAreaCloud: input.max_area_cloud,
        searchDays: days.value,
        sides,
        sizePx: size.value,
      };
      const pair = await pickPair({ ...asked, ...plan, area }, budget, ctx);
      const both = [pair.before, pair.after];
      for (const name of SIDES) {
        const side = sides[name];
        if (side.by !== 'scene' || pair[name].status !== 'none') continue;
        if (pair[name].failedReads.some((other) => other.uncertain === 'noaa_tile_limit')) {
          throw ctx.fail(
            'noaa_tile_limit',
            `${side.pass.sceneId} needs more than ${LIMITS.noaaTiles} tiles. Pass a smaller bbox.`,
          );
        }
        throw ctx.fail(
          'unknown_scene',
          `${name} is ${input[name]}, which holds no image of this area.`,
          reachedPartHint(side.pass, area),
        );
      }
      const passes = onBoth((name) => checkedOf(pair[name]));
      const hasPass = passes.before !== undefined || passes.after !== undefined;
      if (!hasPass && both.some(({ status }) => status === 'not_finished')) {
        throw ctx.fail(
          'deadline_exceeded',
          'No pass over this area could be read for cloud in the time for one call.',
        );
      }

      const work = { area, change, passes, sizePx: size.value, view };
      const made = hasPass ? await makePair(work, budget, ctx) : undefined;
      const failure = made && pictureFailure(made);
      if (failure !== undefined) {
        const cause = { cause: failure };
        const advice = resumeAdvice(pair, made);
        switch (failureReason(failure)) {
          case 'source_unavailable':
            throw failure;
          case 'image_not_found':
            throw ctx.fail(
              'source_unavailable',
              `The image service does not have the pictures of the passes found. ${advice}`,
              {},
              cause,
            );
          default:
            throw ctx.fail(
              'deadline_exceeded',
              `The time for one call ran out before a picture was made. ${advice}`,
              {},
              cause,
            );
        }
      }

      const add = pictureBlocks(ctx);
      // `before` comes first, so its picture is the first image block.
      const shown = onBoth((name) =>
        sideOutput(name, pair, made, view, countedFrom(sides[name], event), add),
      );
      const found = both.flatMap(({ pass }) => pass ?? []);
      const facts = change && {
        area,
        kind: change,
        passes: found,
        source: found[0]?.source ?? sources[0] ?? 'sentinel-2',
      };
      const isSideMissing = both.some(({ status }) => status === 'none');
      const missingPublishers = isSideMissing
        ? pair.searched.filter(
            (source): source is Publisher =>
              isPublisher(source) && !found.some((pass) => pass.source === source),
          )
        : [];
      const missingReleases =
        missingPublishers.length > 0
          ? await missingDisasters(area, missingPublishers, budget, ctx)
          : [];
      const figures = isMade(made?.change) ? made.change.value : undefined;
      const measured =
        facts &&
        (figures
          ? measuredOutput(facts, figures, add)
          : unmeasuredOutput(facts, isSideMissing ? 'side_missing' : 'not_finished'));

      const unread =
        measured?.status === 'measured'
          ? unreadNotices(figures?.terrain?.missing ?? [], 'the change')
          : [];
      const unfinished = made ? unfinishedNotices(pair, made) : [];
      const isPartUnread =
        unread.length > 0 ||
        both.some(
          (side) => side.failedReads.length > 0 || (side.notChecked > 0 && !isAccepted(side)),
        );
      const notices = [
        view === 'temperature' ? temperatureNotice(!isSideMissing || isPartUnread) : undefined,
        figures && found.some((pass) => pass.tier) ? TIER_WARNING : undefined,
        size.notice,
        days.notice,
        ...(figures ? areaNotes(area, figures) : [cutPlaceNotice(area)]),
        ...pickNotices(pair, asked, missingReleases),
        copyNotice([shown.before.scene?.served_by, shown.after.scene?.served_by]),
        ...(made ? gridNotices(made.grid, pair, asked) : []),
        ...(measured && figures ? changeNotices(measured, pair, figures.passes, asked) : []),
        ...unread,
        ...unfinished,
      ].filter((fragment) => fragment !== undefined);
      const isUnsure =
        pair.failed?.length ||
        typeof pair.releasesPassedOver === 'object' ||
        pair.releasesPassedOver === 'time' ||
        pair.releasesPassedOver === 'no_answer' ||
        pair.releasesPassedOver === 'read_failed';
      if (unfinished.length > 0 || isPartUnread || isUnsure || pair.completeBackTo) {
        ctx.enrich({ complete: false });
      }
      if (notices.length > 0) ctx.enrich.notice(notices.join(' '));

      return {
        area: areaOutput(area),
        ...(event && { event_date: eventText(event) }),
        ...shown,
        ...(measured && { change: measured }),
      };
    } catch (error) {
      if (budget.expired && error === budget.signal.reason) {
        throw ctx.fail(
          'deadline_exceeded',
          'The time for one call ran out before a picture was made.',
          {},
          { cause: error },
        );
      }
      throw error;
    }
  },

  format: ({ after, area, before, change, event_date }) => {
    const parts = [
      `## Before and after\n${fieldLine({ event_date })}`,
      formatSide('before', before),
      formatSide('after', after),
      ...(change ? [formatChange(change)] : []),
      formatArea(area),
    ];
    return [{ type: 'text', text: parts.join('\n\n') }];
  },
});

/** The pass of a side with its check, when there is one. */
function checkedOf({ check, pass }: PickedSide) {
  return check && pass && { check, pass };
}
