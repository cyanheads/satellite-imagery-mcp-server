/**
 * @fileoverview What the notice of `imagery_compare_dates` says about the two sides, the pictures, and the change between them.
 * @module mcp-server/tools/compare-dates/pair-notices
 */

import type { ChangeOutput } from '@/mcp-server/tools/compare-dates/change-output.js';
import { isMade, type MadePair } from '@/mcp-server/tools/compare-dates/make-pair.js';
import {
  isAccepted,
  type PickedPair,
  type PickedSide,
  type ReleasesPassedOver,
} from '@/mcp-server/tools/compare-dates/pick-pair.js';
import {
  type BothSides,
  eventText,
  namedDays,
  SIDES,
  type Side,
  type SideName,
  sideWindow,
} from '@/mcp-server/tools/compare-dates/sides.js';
import { type DateSpan, daysBetween, utcDay } from '@/mcp-server/tools/shared/dates.js';
import { roundPercent } from '@/mcp-server/tools/shared/outputs.js';
import {
  adviceOf,
  cloudInWords,
  cutSearchNotice,
  detailNotice,
  type Fragments,
  failedReadNotice,
  incompleteSearchNotice,
  isCloudJudged,
  listed,
  missingReleasesNotice,
  noReleaseNotice,
  outOfRangeNotice,
  radarAdvice,
  SCATTERED_GAPS,
  smallNotice,
  unknownCloudNotice,
} from '@/mcp-server/tools/shared/picture-notices.js';
import type { Grid } from '@/services/geo/grid.js';
import { isPublisher, LIMITS, SOURCES, THRESHOLDS } from '@/services/reference/reference-tables.js';
import type { Outcome } from '@/services/selection/beside.js';
import { reachDays } from '@/services/selection/search-scope.js';
import { failureReason } from '@/services/shared/http.js';
import { addDays, today as todayUtc } from '@/services/shared/time.js';
import type { ChangeKind, MissingRelease, Pass, SourceChoice, View } from '@/services/types.js';

/** What the caller asked for, as far as the notice repeats it. */
export interface PairAsked {
  readonly change: ChangeKind | undefined;
  readonly choice: SourceChoice;
  readonly event: DateSpan | undefined;
  readonly maxAreaCloud: number;
  readonly searchDays: number;
  readonly sides: BothSides<Side>;
  readonly sizePx: number;
  readonly view?: View;
}

/** Passes further apart than this also show the change of the seasons. */
const SEASONAL_DAYS = 60;

/** Below this share of compared ground the figures say little about the whole area. */
const MOST_COMPARED_PERCENT = 70;

/** Says what the search and the choice of the passes left out. */
export function pickNotices(
  pair: PickedPair,
  asked: PairAsked,
  missingReleases: readonly MissingRelease[] = [],
): Fragments {
  const { after, before, completeBackTo, releasesPassedOver, searched } = pair;
  const passes = [before.pass, after.pass].filter((pass) => pass !== undefined);
  const [first, second] = passes.map(({ source }) => source);
  const isSideMissing = before.status === 'none' || after.status === 'none';
  return [
    ...SIDES.flatMap((name) => sideNotices(name, pair, asked)),
    incompleteSearchNotice(pair.failed),
    isSideMissing ? missingReleasesNotice(missingReleases) : undefined,
    searched.length > 1 && passes.some(({ source }) => source === 'landsat')
      ? 'Sentinel-2 does not have a pass on both sides here, so Landsat at 30 m was used.'
      : undefined,
    second && first !== second
      ? `Before is from ${first} and after from ${second}; their cameras differ in color and sharpness.`
      : undefined,
    ...(typeof releasesPassedOver === 'object'
      ? SIDES.map((name) => failedReadNotice(releasesPassedOver[name], name, true))
      : [releasesPassedOver && releasesNotice(releasesPassedOver, asked.maxAreaCloud)]),
    ...new Set(
      [before, after].map(({ check, pass }) => check && pass && unknownCloudNotice(pass, check)),
    ),
    cutSearchNotice(completeBackTo),
  ];
}

/** Says how to see more in the pictures. */
export function gridNotices(grid: Grid, pair: PickedPair, { sizePx }: PairAsked): Fragments {
  const [sharper] = [pair.before.pass, pair.after.pass]
    .filter((pass) => pass !== undefined)
    .sort((a, b) => a.nativeM - b.nativeM);
  if (!sharper) return [];
  return [detailNotice(grid, sharper.nativeM), smallNotice(grid, sharper, sizePx)];
}

/**
 * Says how far the figures of a change reach.
 * @param read Both passes, with the service that supplied the bands.
 */
export function changeNotices(
  { compared_percent: compared, excluded, kind, reason, status }: ChangeOutput,
  pair: PickedPair,
  read: BothSides<Pass>,
  { event, sides }: Pick<PairAsked, 'event' | 'sides'>,
): Fragments {
  const { after, before } = pair;
  if (compared === undefined || !before.pass || !after.pass) return [];
  const leftOut = excluded
    .filter(({ percent }) => percent > 0)
    .sort((a, b) => b.percent - a.percent)
    .map((one) => `${one.reason.replaceAll('_', ' ')} ${one.percent}%`)
    .join(', ');
  if (reason === 'steep_terrain') {
    const steep = excluded.find((one) => one.reason === 'steep_terrain')?.percent;
    return [
      `Slopes over ${THRESHOLDS.radarMaxSlopeDegrees} degrees fill ${steep}% of the area, and there radar cannot tell new water from terrain. Compare the two radar pictures, and call again with source sentinel-2, change none, and view left out for the first clear pass after the event.`,
    ];
  }
  if (status === 'not_measured') {
    const advice =
      kind === 'new_water_radar'
        ? ''
        : ' Pass clearer passes from runners_up as before or after, or raise search_days.';
    return [
      `Only ${compared}% of the area could be judged on both dates, so no change was measured. Left out: ${leftOut}.${advice}`,
    ];
  }
  const daysApart = calendarDaysApart(utcDay(before.pass.takenAt), utcDay(after.pass.takenAt));
  const isSeasonal = kind === 'burned_area' || kind === 'vegetation';
  return [
    // A caller who named the later side chose how late it is.
    kind === 'burned_area' && event && sides.after.by === 'event'
      ? laterBurnNotice(event, after.pass)
      : undefined,
    isSeasonal && daysApart > SEASONAL_DAYS
      ? `The passes are ${daysApart} days apart in the calendar year, so seasonal change is part of the result.`
      : undefined,
    compared < MOST_COMPARED_PERCENT
      ? `The method could judge ${compared}% of the area; changed_km2 covers that part alone. Left out: ${leftOut}.`
      : undefined,
    ...SIDES.flatMap((name) => [
      clearerPassNotice(name, pair[name]),
      // The two services can hold different versions of a class layer, and a check says nothing about the other one.
      pair[name].pass?.servedBy === read[name].servedBy
        ? unclassifiedNotice(name, pair[name])
        : undefined,
    ]),
  ];
}

/** Shortest distance between two UTC days (YYYY-MM-DD) in the calendar year, wrapping across New Year. */
function calendarDaysApart(first: string, second: string): number {
  const [anchor, moved] = first.endsWith('-02-29') ? [first, second] : [second, first];
  if (anchor.slice(5) === moved.slice(5)) return 0;
  const year = Number(anchor.slice(0, 4));
  const monthDay = moved.slice(5);
  return Math.min(
    ...[-1, 0, 1].map((offset) => Math.abs(daysBetween(anchor, `${year + offset}-${monthDay}`))),
  );
}

/** Says that a fire can have burned on after the later pass, whose figure then is a part of the whole. A large fire can burn for months, so no pass is late enough to leave this out. */
function laterBurnNotice({ to }: DateSpan, { takenAt }: Pass): string {
  const day = utcDay(takenAt);
  const days = daysBetween(to, day);
  return `The pass after is from ${day}, ${days} ${days === 1 ? 'day' : 'days'} after event_date, and ground that burned later is not in changed_km2. If the fire went on, call again with after set to a day once it was out.`;
}

/** Says how much of a pass its source could not classify. The change takes that ground as clear. */
function unclassifiedNotice(name: SideName, { check, pass }: PickedSide): string | undefined {
  const share = check?.unclassified ?? 0;
  if (!pass || share < THRESHOLDS.unclassifiedPercent) return;
  return `${pass.source} could not classify ${roundPercent(share)}% of the ${name} pass, and that ground was measured as clear. It is often the edge of cloud, burned ground, or coastal water; the ${name} picture shows which.`;
}

/** Names a pass that would show clearly more of the ground, when one was read. */
function clearerPassNotice(
  name: SideName,
  { check, pass, runnersUp }: PickedSide,
): string | undefined {
  const clearOf = (one: typeof check) => ((one?.clear ?? 0) * (one?.covers ?? 0)) / 100;
  const [best] = runnersUp
    .filter((other) => other.pass.source === pass?.source)
    .toSorted((a, b) => clearOf(b.check) - clearOf(a.check));
  if (!best || clearOf(best.check) < clearOf(check) + THRESHOLDS.clearerByPercent) return;
  const [own, other] = [check, best.check].map((one) => `${roundPercent(clearOf(one))}%`);
  return `The ${name} pass is clear over ${own} of the area, and ${best.pass.sceneId} of ${utcDay(best.pass.takenAt)} over ${other}. Pass that as ${name} to judge more of the ground.`;
}

/** Says what was not finished, and which passes to name to go on from there. */
export function unfinishedNotices(pair: PickedPair, made: MadePair): Fragments {
  const problems = [
    ...SIDES.map((name) => {
      if (pair[name].status === 'not_finished') {
        return `No pass for ${name} could be read for cloud in time.`;
      }
      const cause = causeOf(made.pictures[name]);
      return cause && `The ${name} picture was not made ${cause}.`;
    }),
    made.change && !isMade(made.change)
      ? `The change was not measured ${causeOf(made.change)}.`
      : undefined,
  ].filter((problem) => problem !== undefined);
  return problems.length > 0 ? [...problems, resumeAdvice(pair, made)] : [];
}

/** Which passes to name in the next call. One that the image service does not have gives way to the next that can stand beside the other side, or to another day. */
export function resumeAdvice(pair: PickedPair, made?: MadePair): string {
  const known = SIDES.flatMap((name) => {
    const { pass, runnersUp } = pair[name];
    if (!pass) return [];
    const picture = made?.pictures[name];
    const isMissing =
      picture && !isMade(picture) && failureReason(picture.failure) === 'image_not_found';
    if (!isMissing) return [`${name} set to ${pass.sceneId}`];
    // Radar passes are compared within one orbit, and the runners-up of radar come from the others.
    const next = runnersUp.find(
      ({ pass: { relativeOrbit, source } }) =>
        source !== 'sentinel-1' || relativeOrbit === pass.relativeOrbit,
    );
    return [`${name} set to ${next?.pass.sceneId ?? 'another day'}`];
  });
  return known.length > 0
    ? `Call again with ${known.join(' and ')} to go on from there.`
    : 'Send the same call again to go on from there.';
}

/** Why a step was not finished, or nothing when it was. */
function causeOf(outcome: Outcome<unknown> | undefined): string | undefined {
  if (!outcome || isMade(outcome)) return;
  switch (failureReason(outcome.failure)) {
    case 'source_unavailable':
      return 'because the image service failed';
    case 'image_not_found':
      return 'because the image service does not have it';
    default:
      return 'in time';
  }
}

function sideNotices(name: SideName, pair: PickedPair, asked: PairAsked): Fragments {
  const side = pair[name];
  const failed = failedReadNotice(side.failedReads, name);
  if (side.status === 'none') {
    if (failed || pair.failed?.length)
      return [failed, side.notChecked ? unreadNotice(name, side.notChecked) : undefined];
    return missingNotices(name, pair, asked);
  }
  if (!side.pass || !side.check || isAccepted(side)) return [failed];
  const { check, notChecked, pass } = side;
  const { change, maxAreaCloud } = asked;
  const hidden =
    (change || asked.view === 'temperature') && check.clear !== undefined
      ? 100 - check.clear
      : undefined;
  const cloud = hidden ?? check.cloud ?? pass.sceneCloudPercent ?? 0;
  const isCloudy = isCloudJudged(pass.source) && cloud > maxAreaCloud;
  const inWords =
    hidden === undefined
      ? cloudInWords(check, pass)
      : `${roundPercent(hidden)}% cloud, haze, or shadow over the area`;
  return [
    isCloudy ? `The ${name} picture has ${inWords}.` : undefined,
    isCloudy ? clearerAdvice(name, side, asked) : undefined,
    check.covers < THRESHOLDS.usableCoverPercent
      ? `The ${name} picture covers ${roundPercent(check.covers)}% of the area. ${check.coversBbox ? 'Pass its covers_bbox as bbox to compare that part alone.' : SCATTERED_GAPS}`
      : undefined,
    notChecked > 0 ? unreadNotice(name, notChecked) : undefined,
    failed,
  ];
}

/** Ways to a side with less cloud that work with what was asked for. */
function clearerAdvice(
  name: SideName,
  { pass, runnersUp }: PickedSide,
  { change, choice, event, searchDays, sides, view }: PairAsked,
): string | undefined {
  const side = sides[name];
  const radar = view !== 'temperature' && radarAdvice(choice, namedDays(name, side, event).to);
  const isRegular = pass !== undefined && SOURCES[pass.source].kind === 'regular';
  const canWiden = isRegular && searchDays < LIMITS.maxSearchDays && looksAround(side);
  return adviceOf([
    runnersUp.length > 0 && 'pick another from runners_up',
    canWiden && 'raise search_days',
    side.by === 'scene' && 'call imagery_find_scenes for a clearer pass',
    side.by !== 'scene' && !change && radar,
    change === 'open_water' && radar && 'set change to new_water_radar, which works through cloud',
  ]);
}

/** Says that a side has no pass, over which days that holds, and what to try. */
function missingNotices(
  name: SideName,
  { lacksSharedOrbit, searched, [name]: { notChecked } }: PickedPair,
  { choice, event, searchDays, sides, view }: PairAsked,
): Fragments {
  if (lacksSharedOrbit) {
    return [
      `The sentinel-1 passes before and after are from different orbits, which see the ground from different sides, so none is shown for ${name}. Raise search_days to reach an orbit that both sides share, or call imagery_get_image with a scene_id from runners_up.`,
    ];
  }
  const side = sides[name];
  const [first = 'sentinel-2'] = searched;
  const window = sideWindow(name, sides, event, reachDays(first, searchDays));
  if (!window) {
    if (name === 'after' && event?.kind === 'month' && event.from < todayUtc()) {
      return [
        `The month ${eventText(event)} has not ended yet, so no day after it has passed. Give the event day as YYYY-MM-DD in event_date to look for passes after that day.`,
      ];
    }
    return [
      `No day ${name} ${event ? 'the event' : 'the other side'} has passed yet, so no pass exists. Call again in a few days.`,
    ];
  }
  const outOfRange = outOfRangeNotice(searched, window.from, window.to);
  const isBesideEvent = side.by === 'event' && event;
  const daysSearched = `from ${window.from} to ${window.to}`;
  const unread = notChecked > 0 ? unreadNotice(name, notChecked) : undefined;
  if (view === 'temperature')
    return [
      `No usable Landsat temperature image was found for ${name} ${daysSearched}. Try a wider date range.`,
      outOfRange,
      unread,
    ];

  if (SOURCES[first].kind === 'occasional') {
    const names = listed(searched, 'conjunction');
    if (searched.some(isPublisher)) {
      return [
        noReleaseNotice(
          searched,
          isBesideEvent ? `${name} the event here` : `here ${daysSearched}`,
        ),
        outOfRange,
        `Set source to ${choice === 'auto' ? 'another value' : 'auto'}, or call imagery_find_scenes with sources set to ${names} for the dates in the searched ${searched.includes('noaa') ? 'catalogs' : 'copy'}.`,
        unread,
      ];
    }
    const [has, it] = searched.length > 1 ? ['have', 'they have'] : ['has', 'it has'];
    return [
      `${names} ${has} no image ${isBesideEvent ? `${name} the event here` : `here ${daysSearched}`}.`,
      outOfRange,
      `Set source to ${choice === 'auto' ? 'another value' : 'auto'}, or call imagery_find_scenes with sources set to ${names} for every date ${it}.`,
      unread,
    ];
  }
  const names = listed(searched, 'disjunction');
  // Passes after a recent event are still to come.
  const isCutByToday =
    name === 'after' && isBesideEvent && addDays(event.to, searchDays) > todayUtc();
  if (isCutByToday) {
    return [
      `No ${names} pass was found after the event up to today, ${todayUtc()}. New passes come every few days, so call again later, or call imagery_find_scenes to see which passes of other sources exist.`,
      unread,
    ];
  }
  const canWiden = searchDays < LIMITS.maxSearchDays && !outOfRange;
  const wider = looksAround(side) ? 'Raise search_days' : `Give a longer period as ${name}`;
  return [
    `No ${names} pass was found ${isBesideEvent ? `${name} the event within ${searchDays} days` : `for ${name} ${daysSearched}`}.`,
    outOfRange,
    `${canWiden ? `${wider}, or call` : 'Call'} imagery_find_scenes to see which passes exist.`,
    unread,
  ];
}

/** True for a side whose window grows with `search_days`. */
function looksAround(side: Side): boolean {
  return side.by === 'event' || (side.by === 'date' && ['day', 'latest'].includes(side.span.kind));
}

function unreadNotice(name: SideName, notChecked: number): string {
  return `${notChecked} more passes for ${name} were not read. Name another day as ${name} to reach them, or call imagery_find_scenes with max_area_cloud to list the clear ones.`;
}

/** Says that sharper images exist and why they are not shown, or that nobody could tell. */
function releasesNotice(why: Extract<ReleasesPassedOver, string>, maxAreaCloud: number): string {
  switch (why) {
    case 'cover':
      return `Sharper disaster images exist here but do not cover ${THRESHOLDS.usableCoverPercent}% of the area on both sides. Pass a smaller bbox, or set source to disaster_release.`;
    case 'cloud':
      return `Sharper disaster images exist here but have more than ${maxAreaCloud}% cloud on a side. Set source to disaster_release to see them.`;
    case 'time':
      return 'Sharper disaster images exist here but could not be read in time. Set source to disaster_release to see them.';
    case 'read_failed':
      return 'The image service could not read the disaster passes. Retry with source set to disaster_release.';
    case 'no_answer':
      return 'The catalog of disaster images did not answer, so sharper images may exist. Set source to disaster_release to look for them.';
  }
}
