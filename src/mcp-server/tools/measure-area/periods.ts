/**
 * @fileoverview The periods of a series: calendar months, calendar years or a season of each, and single passes grouped by day.
 * @module mcp-server/tools/measure-area/periods
 */

import { addDays, monthNamed } from '@/mcp-server/tools/shared/dates.js';
import { normalizeText } from '@/services/shared/text.js';
import type { DateWindow } from '@/services/types.js';

/** A stretch of days that gets one row or one gap. Days are UTC, both included. */
export interface Period {
  from: string;
  /** True while the month, year, or season still runs today. */
  isRunning: boolean;
  /** `YYYY-MM-DD`, `YYYY-MM`, or `YYYY`. Given as `start`, it begins a series with this period. */
  label: string;
  /** Never after today. */
  to: string;
}

/** Days from a first to a last, in UTC as YYYY-MM-DD, both included. */
export type Window = Required<Pick<DateWindow, 'from' | 'to'>>;

/** Months of a season, 1 to 12, both included. A first month after the last one means the season crosses New Year. */
export interface Season {
  first: number;
  last: number;
}

/** Between the first and the last month of a season. */
const TO = / ?(?:-|\/|\.\.|\b(?:to|through|thru|till|until)\b) ?/i;

/** Between months that are listed. They make a season when each follows the one before. */
const AND = /, ?(?:and )?| ?& ?| and /i;

/** Reads `7`, `7-8`, `12-2`, `jul-aug`, `July–August`, `from Dec to Feb`, or `June, July and August`. `undefined` for any other text. */
export function parseSeason(text: string): Season | undefined {
  const written = normalizeText(text).replace(/^from /i, '');
  const ends = written.split(TO);
  const parts = ends.length > 1 ? ends : written.split(AND);
  const months = parts.flatMap((part) => monthOf(part) ?? []);
  const [first, second] = months;
  const last = months.at(-1);
  if (!first || !last || months.length < parts.length || ends.length > 2) return;
  const isRow = months.every((month, index) => month === ((first - 1 + index) % 12) + 1);
  return ends.length > 1 || second === undefined || isRow ? { first, last } : undefined;
}

/** The calendar months a window touches. The first and the last hold only the days inside it. */
export function monthPeriods({ from, to }: Window, today: string): Period[] {
  const periods: Period[] = [];
  for (let first = `${from.slice(0, 7)}-01`; first <= to; first = nextMonth(first)) {
    const last = addDays(nextMonth(first), -1);
    periods.push({
      label: first.slice(0, 7),
      from: laterOf(first, from),
      to: earlierOf(last, to),
      isRunning: to === today && last > today,
    });
  }
  return periods;
}

/**
 * The years from one to another, each cut to its season. A season that crosses New Year belongs to the year it ends in.
 * Years whose days all lie after today are left out.
 */
export function yearPeriods(
  firstYear: number,
  lastYear: number,
  { first, last }: Season,
  today: string,
): Period[] {
  return Array.from({ length: lastYear - firstYear + 1 }, (_, index): Period => {
    const year = firstYear + index;
    const end = addDays(nextMonth(monthStart(year, last)), -1);
    return {
      label: String(year),
      from: monthStart(first > last ? year - 1 : year, first),
      to: earlierOf(end, today),
      isRunning: end > today,
    };
  }).filter(({ from }) => from <= today);
}

/**
 * The entries one call works through and the label of the first one it leaves for the next.
 *
 * Entries with one label stay together, because the next call starts at a label: a day split between two calls would lose a pass or return one twice. The first label is taken whole even when it holds more entries than asked for.
 * @param entries Oldest first.
 */
export function pageOf<T extends { readonly label: string }>(
  entries: readonly T[],
  most: number,
): { next?: string; page: readonly T[] } {
  const next = entries[most];
  if (!next) return { page: entries };
  const cut = entries.findIndex(({ label }) => label === next.label);
  const end = cut > 0 ? cut : entries.findIndex(({ label }) => label !== next.label);
  const following = entries[end];
  return following ? { page: entries.slice(0, end), next: following.label } : { page: entries };
}

/** Month from its number or from its English name, in full or by its first three letters or more. */
function monthOf(text: string): number | undefined {
  const name = text.replace(/\.$/, '');
  if (/^\d{1,2}$/.test(name)) {
    const month = Number(name);
    return month >= 1 && month <= 12 ? month : undefined;
  }
  return monthNamed(name);
}

function monthStart(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}-01`;
}

/** First day of the month after the one a day lies in. */
function nextMonth(day: string): string {
  const [year = 0, month = 0] = day.split('-').map(Number);
  return month === 12 ? monthStart(year + 1, 1) : monthStart(year, month + 1);
}

/** The earlier of two days. */
export function earlierOf(a: string, b: string): string {
  return a < b ? a : b;
}

function laterOf(a: string, b: string): string {
  return a > b ? a : b;
}
