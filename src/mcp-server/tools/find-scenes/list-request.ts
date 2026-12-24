/**
 * @fileoverview What a call of `imagery_find_scenes` asks to list: the sources, the days searched in each, and the order of the passes.
 * @module mcp-server/tools/find-scenes/list-request
 */

import { validationError } from '@cyanheads/mcp-ts-core/errors';
import {
  type DateSpan,
  daysBetween,
  daysFrom,
  parseDate,
  parseWindow,
  utcDay,
} from '@/mcp-server/tools/shared/dates.js';
import type { SortKey } from '@/mcp-server/tools/shared/paging.js';
import { LIMITS, SCENE_SOURCES, SOURCES } from '@/services/reference/reference-tables.js';
import { addDays, today as todayUtc, wholeSeconds } from '@/services/shared/time.js';
import type { DateWindow, Pass, SceneSource } from '@/services/types.js';

/** Sort place of a pass without a cloud figure: after every percentage. */
const NO_CLOUD_FIGURE = 101;

/** The inputs that decide what is listed. */
export interface ListInputs {
  readonly end?: string | undefined;
  readonly near_date?: string | undefined;
  readonly sort: 'newest' | 'clearest';
  readonly sources?: readonly SceneSource[] | undefined;
  readonly start?: string | undefined;
}

/** A list to make. */
export interface ListRequest {
  /** What tells this list from others, for its cursors. The dates stay as written, because a period that ends today moves on overnight. */
  readonly identity: readonly unknown[];
  /** Numbers in front of the ID in a key: the time of the pass alone, or its cloud or its distance too. */
  readonly keyNumbers: 1 | 2;
  readonly keyOf: (pass: Pass) => SortKey;
  /** The day given as `near_date`. */
  readonly nearest?: DateSpan | undefined;
  readonly sources: readonly SceneSource[];
  /** @param lastDay Last day of the first page, on the pages after it. */
  readonly windowsUntil: (lastDay: string | undefined) => ListWindows;
}

/** Days to search. */
export interface ListWindows {
  readonly bySource: ReadonlyMap<SceneSource, DateWindow>;
  /** Days searched in the sources that pass every few days, or in the others when only those are listed. */
  readonly period: DateWindow;
}

/**
 * Reads the inputs of a list.
 * @throws `invalid_date`
 */
export function readListRequest(inputs: ListInputs): ListRequest {
  const { end, near_date: nearDate, sort, start } = inputs;
  const asked = new Set(inputs.sources ?? SCENE_SOURCES.filter((id) => id !== 'sentinel-1'));
  const sources = SCENE_SOURCES.filter((source) => asked.has(source));
  const nearest = nearDate === undefined ? undefined : readNearDate(nearDate);
  const given = parseWindow(['start', start], ['end', end]);
  // Nearest to today is the newest first of the usual period. Said that way, both still hold on a page asked for after midnight.
  const [anchor, order] =
    nearest?.kind === 'latest' ? ([undefined, 'newest'] as const) : ([nearest, sort] as const);
  // The days before today say nothing about a day long ago, so a day given alone brings its own period.
  const around =
    anchor && start === undefined && end === undefined ? daysAround(anchor) : undefined;
  return {
    identity: [sources, start, end, anchor?.from ?? order],
    keyNumbers: anchor || order === 'clearest' ? 2 : 1,
    keyOf: sortKeyOf(anchor, order),
    nearest,
    sources,
    windowsUntil: (lastDay = around?.to ?? given.to) => {
      const from = given.from ?? around?.from ?? addDays(lastDay, -LIMITS.defaultListDays);
      const regular = { from, to: lastDay };
      const occasional = around ? given : { ...given, to: lastDay };
      const isRegular = (source: SceneSource) => SOURCES[source].kind === 'regular';
      return {
        bySource: new Map(
          sources.map((source): [SceneSource, DateWindow] => [
            source,
            { ...(isRegular(source) ? regular : occasional), partly: true },
          ]),
        ),
        period: sources.some(isRegular) ? regular : occasional,
      };
    },
  };
}

function daysAround({ from, to }: DateSpan): { from: string; to: string } {
  const days = LIMITS.defaultListDays;
  return {
    from: addDays(from, -days),
    to: addDays(to, Math.min(days, daysBetween(to, todayUtc()))),
  };
}

function readNearDate(text: string): DateSpan {
  const span = parseDate('near_date', text, 'a day (YYYY-MM-DD) or latest');
  if (span.kind === 'day' || span.kind === 'latest') return span;
  throw validationError(
    `near_date is "${text}", a ${span.kind}. It takes one day as YYYY-MM-DD. For a whole period, pass start and end.`,
    { reason: 'invalid_date', field: 'near_date' },
  );
}

/** Among equals the newest pass comes first. */
function sortKeyOf(
  nearest: DateSpan | undefined,
  sort: ListInputs['sort'],
): (pass: Pass) => SortKey {
  // The two Sentinel-2 catalogs date a pass milliseconds apart. By the second it keeps its place when a later page comes from the other one.
  const newest = ({ sceneId, takenAt }: Pass): SortKey => [
    -Date.parse(wholeSeconds(takenAt)),
    sceneId,
  ];
  if (nearest) {
    return (pass) => [Math.abs(daysFrom(nearest, utcDay(pass.takenAt))), ...newest(pass)];
  }
  return sort === 'newest'
    ? newest
    : (pass) => [pass.sceneCloudPercent ?? NO_CLOUD_FIGURE, ...newest(pass)];
}
