/**
 * @fileoverview What names each side of a comparison, whether the two are in order, and which days are searched for each. The two windows never overlap.
 * @module mcp-server/tools/compare-dates/sides
 */

import { validationError } from '@cyanheads/mcp-ts-core/errors';
import {
  type DateSpan,
  daysBetween,
  earlierOf,
  laterOf,
  parseDate,
  parseDateOrRange,
  utcDay,
} from '@/mcp-server/tools/shared/dates.js';
import { parseSceneId } from '@/services/catalog/scene-id.js';
import { DATES, SOURCE_ALIASES } from '@/services/reference/reference-tables.js';
import type { Days } from '@/services/selection/pass-order.js';
import { addDays, today as todayUtc } from '@/services/shared/time.js';
import type { Pass } from '@/services/types.js';

/** Name of a side. */
export type SideName = 'before' | 'after';

/** One value for each side. */
export type BothSides<T> = Readonly<Record<SideName, T>>;

/** Both names, earlier first. */
export const SIDES = ['before', 'after'] as const satisfies readonly SideName[];

/** A value for each side, made for `before` first. */
export function onBoth<T>(of: (name: SideName) => T): BothSides<T> {
  return { before: of('before'), after: of('after') };
}

/** A side that is not given as a scene. `event` stands for one that was left out, which the event fills. */
type Unnamed = { readonly by: 'event' } | { readonly by: 'date'; readonly span: DateSpan };

/** What a side input holds. */
export type SideInput = Unnamed | { readonly by: 'scene'; readonly sceneId: string };

/** What names a side, once the pass of a scene ID was looked up. */
export type Side = Unnamed | { readonly by: 'scene'; readonly pass: Pass };

/**
 * Reads one side. A value that starts with a source name and a slash, or is a product name, is a scene ID. Every other value is a date.
 * @throws `invalid_date`
 */
export function readSide(name: SideName, text: string | undefined): SideInput {
  if (text === undefined) return { by: 'event' };
  const [prefix = '', ...rest] = text.split('/');
  const isScene =
    (rest.length > 0 && SOURCE_ALIASES.has(prefix.trim().toLowerCase())) || parseSceneId(text);
  return isScene
    ? { by: 'scene', sceneId: text }
    : { by: 'date', span: parseDateOrRange(name, text) };
}

/**
 * Reads the event, which is a day or a month.
 * @throws `invalid_date`
 */
export function readEvent(text: string | undefined): DateSpan | undefined {
  if (text === undefined) return;
  const takes = 'a day (YYYY-MM-DD) or a month (YYYY-MM)';
  const event = parseDate('event_date', text, takes);
  if (event.kind === 'day' || event.kind === 'month') return event;
  throw validationError(`event_date is "${text}". It takes ${takes}.`, {
    reason: 'invalid_date',
    field: 'event_date',
  });
}

/** The event as the result gives it back: a day, or a month without days. */
export function eventText({ from, kind }: DateSpan): string {
  return kind === 'month' ? from.slice(0, 7) : from;
}

/**
 * Says why the sides are not in order, or nothing when they are.
 * A side that names the event day itself is in order: a search for it leaves that day out, and a scene ID is taken at its word.
 */
export function orderProblem(
  sides: BothSides<Side>,
  event: DateSpan | undefined,
): string | undefined {
  const { after, before } = sides;
  const astray =
    wrongSideProblem('before', before, event) ?? wrongSideProblem('after', after, event);
  if (astray) return astray;
  if (before.by === 'scene' && after.by === 'scene') {
    // Two passes of one day are in order by the hour.
    const { sceneId, takenAt, takenUntil = takenAt } = before.pass;
    return takenUntil < after.pass.takenAt
      ? undefined
      : `before is ${sceneId}, taken at ${takenUntil}, which is not earlier than after, ${after.pass.sceneId}, taken at ${after.pass.takenAt}.`;
  }
  const first = namedDays('before', before, event);
  const second = namedDays('after', after, event);
  return first.to < second.from
    ? undefined
    : `before ends on ${first.to}, which is not earlier than ${second.from}, the first day of after.`;
}

/**
 * Days to search for one side, or `undefined` when none are left, as after an event of today.
 * @param reach Days to look on either side of a day, and away from an event. A month, a year, and a range are searched as they are.
 */
export function sideWindow(
  name: SideName,
  sides: BothSides<Side>,
  event: DateSpan | undefined,
  reach: number,
): Days | undefined {
  const side = isInside(sides[name], event) ? { by: 'event' as const } : sides[name];
  const days = namedDays(name, side, event);
  const { firstAfter, lastBefore } = edgesOf(sides, event);
  // The day beside the event is itself the first of the days to look.
  const away = (isOutward: boolean): number => {
    if (isDay(side)) return reach;
    return side.by === 'event' && isOutward ? reach - 1 : 0;
  };
  const from = addDays(days.from, -away(name === 'before'));
  const to = earlierOf(addDays(days.to, away(name === 'after')), todayUtc());
  const window =
    name === 'before'
      ? { from, to: earlierOf(to, lastBefore) }
      : { from: laterOf(from, firstAfter), to };
  return window.from <= window.to ? window : undefined;
}

/**
 * Days a side stands for. An event side stands for the day beside the event. A month, a year, or a range loses its days on the far side of the event, and can end up with none: `from` is then after `to`.
 */
export function namedDays(name: SideName, side: Side, event: DateSpan | undefined): Days {
  if (side.by === 'scene') {
    const { takenAt, takenUntil = takenAt } = side.pass;
    return { from: utcDay(takenAt), to: utcDay(takenUntil) };
  }
  if (side.by === 'event') {
    if (!event) throw new Error('A side without a date needs an event.');
    const day = name === 'before' ? addDays(event.from, -1) : addDays(event.to, 1);
    return { from: day, to: day };
  }
  const { from, to } = side.span;
  if (!event || isDay(side)) return { from, to };
  return name === 'before'
    ? { from, to: earlierOf(to, addDays(event.from, -1)) }
    : { from: laterOf(from, addDays(event.to, 1)), to };
}

/** Days that the distance of a pass is counted from: the event, or else the side's own date. `latest` and a scene ID have none. */
export function countedFrom(side: Side, event: DateSpan | undefined): Days | undefined {
  if (event) return event;
  return side.by === 'date' && side.span.kind !== 'latest' ? side.span : undefined;
}

/** True for a side that names one day, so that the nearest pass is wanted, earlier or later. */
export function isDay(side: Side): boolean {
  return side.by === 'date' && (side.span.kind === 'day' || side.span.kind === 'latest');
}

/** True for a side that names a day of the event. No day of the event is searched, so such a side starts beside it, as one without a date does. */
function isInside(side: Side, event: DateSpan | undefined): boolean {
  if (!event || side.by !== 'date' || !isDay(side)) return false;
  return side.span.from >= event.from && side.span.to <= event.to;
}

/** Says that a side lies wholly on the wrong side of the event. */
function wrongSideProblem(
  name: SideName,
  side: Side,
  event: DateSpan | undefined,
): string | undefined {
  if (!event || side.by === 'event') return;
  const { from, to } = namedDays(name, side, event);
  const isWrong = from > to || (name === 'before' ? from > event.to : to < event.from);
  return isWrong
    ? `${name} does not lie ${name} event_date, which is ${eventText(event)}.`
    : undefined;
}

/** Last day that can belong to the before side, and first day that can belong to the after side. */
function edgesOf(
  { after, before }: BothSides<Side>,
  event: DateSpan | undefined,
): { firstAfter: string; lastBefore: string } {
  const first = namedDays('before', before, event);
  const second = namedDays('after', after, event);
  if (!event && isDay(before) && isDay(after)) {
    // Two days share the time between them.
    const middle = addDays(first.to, Math.floor(daysBetween(first.to, second.from) / 2));
    return { lastBefore: middle, firstAfter: addDays(middle, 1) };
  }
  // A day is no edge: its pass can lie on either side of it, up to the edge that the event or the other side sets.
  return {
    lastBefore: earlierOf(
      event ? addDays(event.from, -1) : todayUtc(),
      isDay(after) ? todayUtc() : addDays(second.from, -1),
    ),
    firstAfter: laterOf(
      event ? addDays(event.to, 1) : DATES.earliestDay,
      isDay(before) ? DATES.earliestDay : addDays(first.to, 1),
    ),
  };
}
