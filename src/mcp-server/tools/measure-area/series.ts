/**
 * @fileoverview Lays out a series: the periods one call works through, the passes of each, and where the next call starts.
 * @module mcp-server/tools/measure-area/series
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { validationError } from '@cyanheads/mcp-ts-core/errors';
import {
  monthPeriods,
  type Period,
  pageOf,
  type Season,
  yearPeriods,
} from '@/mcp-server/tools/measure-area/periods.js';
import { earlierOf } from '@/mcp-server/tools/shared/dates.js';
import { passDay, thermalPasses } from '@/services/catalog/pass-grouping.js';
import { DATES, SOURCES } from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import type { Days } from '@/services/selection/pass-order.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import { addDays, today as todayUtc } from '@/services/shared/time.js';
import type { Pass, ResolvedArea } from '@/services/types.js';

/** Satellite families a series can be measured from. */
export const SERIES_SOURCES = ['sentinel-2', 'landsat'] as const;

/** One of `SERIES_SOURCES`. */
export type SeriesSource = (typeof SERIES_SOURCES)[number];

/** The series asked for. */
export interface SeriesRequest {
  area: ResolvedArea;
  every: 'pass' | 'month' | 'year';
  /** Entries to work through in this call. */
  most: number;
  /** Months of each year to use. Default all. */
  season?: Season | undefined;
  source: SeriesSource;
  thermal?: boolean;
  window: Days;
}

/** A period and the passes over the area taken in it, oldest first. */
export interface Entry extends Pick<Period, 'isRunning' | 'label'> {
  passes: readonly Pass[];
}

/** The part of a series that one call works through. */
export interface Series {
  /** Oldest first. Empty when no pass, or no image of the source, falls in the window. */
  entries: readonly Entry[];
  /** Label of the first period after these. Absent at the end of the series. */
  next?: string;
  /** Last year asked for, when its season has not begun. It has no entry. */
  notBegun?: string;
  /** First month of the source as YYYY-MM, when periods before it were left out. */
  sourceFrom?: string;
}

const WHOLE_YEAR: Season = { first: 1, last: 12 };

/** Days of the first search for single passes. Every further one is twice as long as the one before. */
const FIRST_STRETCH_DAYS = 120;

/** Source `auto` stands for, by the year a series starts in. */
export function autoSource(start: string): SeriesSource {
  return Number(start.slice(0, 4)) < DATES.landsatSeriesBeforeYear ? 'landsat' : 'sentinel-2';
}

/**
 * Finds the entries of a series.
 * @throws `invalid_date` when the only period asked for has not begun
 * @throws `source_unavailable`
 */
export function findSeries(
  request: SeriesRequest,
  budget: CallBudget,
  ctx: Context,
): Promise<Series> {
  return request.every === 'pass'
    ? passSeries(request, budget, ctx)
    : calendarSeries(request, budget, ctx);
}

/** One entry per month or year. Years are searched one by one side by side: a season is a small part of the years around it, and the catalog hands out a long list page after page. */
async function calendarSeries(
  { area, every, most, season = WHOLE_YEAR, source, window, thermal }: SeriesRequest,
  budget: CallBudget,
  ctx: Context,
): Promise<Series> {
  const today = todayUtc();
  const lastYear = window.to.slice(0, 4);
  const wanted =
    every === 'month'
      ? monthPeriods(window, today)
      : yearPeriods(Number(window.from.slice(0, 4)), Number(lastYear), season, today);
  if (wanted.length === 0) {
    throw validationError(`The season of ${lastYear} asked for has not begun.`, {
      reason: 'invalid_date',
      field: 'start',
      recovery: {
        hint: `Set start to ${Number(lastYear) - 1} or earlier, or call again once the season has begun.`,
      },
    });
  }
  const sourceFrom = SOURCES[source].from ?? '';
  const existing = wanted.filter(({ to }) => to.slice(0, 7) >= sourceFrom);
  const { next, page } = pageOf(existing, most);

  const [first] = page;
  const last = page.at(-1);
  const windows = every === 'month' && first && last ? [{ from: first.from, to: last.to }] : page;
  const found = await Promise.all(
    windows.map((stretch) => passesIn(stretch, area, source, budget, ctx)),
  );
  const passes = thermal ? thermalPasses(found.flat(), area) : found.flat();
  return {
    entries: page.map(({ from, isRunning, label, to }) => ({
      label,
      isRunning,
      passes: passes.filter((pass) => passDay(pass) >= from && passDay(pass) <= to),
    })),
    ...(next && { next }),
    ...(existing.length < wanted.length && { sourceFrom }),
    ...(every === 'year' && wanted.at(-1)?.label !== lastYear && { notBegun: lastYear }),
  };
}

/** One entry per pass. Searches in growing stretches from the start, until one pass more is known than the call works through. */
async function passSeries(
  { area, most, source, window, thermal }: SeriesRequest,
  budget: CallBudget,
  ctx: Context,
): Promise<Series> {
  const sourceFrom = SOURCES[source].from ?? '';
  const isCut = window.from.slice(0, 7) < sourceFrom;
  const entries: Entry[] = [];
  let from = isCut ? `${sourceFrom}-01` : window.from;
  let page = pageOf(entries, most);
  for (let days = FIRST_STRETCH_DAYS; from <= window.to && !page.next; days *= 2) {
    const to = earlierOf(addDays(from, days - 1), window.to);
    const found = await passesIn({ from, to }, area, source, budget, ctx);
    for (const pass of thermal ? thermalPasses(found, area) : found) {
      entries.push({ label: passDay(pass), isRunning: false, passes: [pass] });
    }
    page = pageOf(entries, most);
    from = addDays(to, 1);
  }
  return {
    entries: page.page,
    ...(page.next && { next: page.next }),
    ...(isCut && { sourceFrom }),
  };
}

/** Every pass of a source in a window, by day and then by time, oldest first. */
async function passesIn(
  { from, to }: Days,
  area: ResolvedArea,
  source: SeriesSource,
  budget: CallBudget,
  ctx: Context,
): Promise<Pass[]> {
  const { catalog } = getServices();
  const passes: Pass[] = [];
  let end = to;
  while (end >= from) {
    const window = new Map([[source, { from, to: end }]]);
    const { completeBackTo, passes: found } = await catalog.search(area, window, budget, ctx);
    passes.push(...found);
    if (!completeBackTo) break;
    // The search stopped at its cap of records, newest first. What lies before that day is still to be asked for.
    end = addDays(completeBackTo, -1);
  }
  // The day of a pass is that of its ID, which can be the one before its first image was taken.
  const keyOf = (pass: Pass) => `${passDay(pass)} ${pass.takenAt} ${pass.sceneId}`;
  return passes.sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));
}
