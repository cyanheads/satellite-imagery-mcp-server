/**
 * @fileoverview Reads the date inputs of the tools as UTC days, and counts days.
 * @module mcp-server/tools/shared/dates
 */

import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { DATES, LIMITS } from '@/services/reference/reference-tables.js';
import { normalizeText } from '@/services/shared/text.js';
import { DAY_MS, today as todayUtc } from '@/services/shared/time.js';
import type { DateWindow } from '@/services/types.js';

/** The days an input stands for, in UTC as YYYY-MM-DD, both included. */
export interface DateSpan {
  from: string;
  /** What was written. `latest` stands for today, and a `range` is two of the others joined. */
  kind: 'latest' | 'day' | 'month' | 'year' | 'range';
  /** Never after today: a month or year that is still running ends today. */
  to: string;
}

/** Name of an input and what the caller wrote in it. */
export type DateField = readonly [field: string, text: string | undefined];

/** The forms that `parseDate` reads, except for `latest`. */
const ANY_DATE = 'a day (YYYY-MM-DD), a month (YYYY-MM), or a year (YYYY)';

const LATEST: ReadonlySet<string> = new Set(['latest', 'now', 'today']);

/** A year, month, or day, or an ISO datetime. Groups: year, separator, month, day, hour, minute, second, offset. */
const DATE =
  /^(\d{4})(?:([-/])(\d{2})(?:\2(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,]\d+)?)?(Z|[+-]\d{2}(?::?\d{2})?)?)?)?)?$/i;

/** Other ways to write a day or a month in which the order of the parts is beyond doubt: 2024-7-3, 20240703, 3 July 2024, and July 3, 2024. */
const WRITTEN_DATES = [
  /^(?<year>\d{4})(?<separator>[-/])(?<month>\d{1,2})(?:\k<separator>(?<day>\d{1,2}))?$/,
  /^(?<year>\d{4})(?<month>\d{2})(?<day>\d{2})$/,
  /^(?:(?<day>\d{1,2})(?:st|nd|rd|th)? )?(?<month>\p{L}+)\.?,? (?<year>\d{4})$/iu,
  /^(?<month>\p{L}+)\.? (?<day>\d{1,2})(?:st|nd|rd|th)?,? (?<year>\d{4})$/iu,
];

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

/** Farthest offset from UTC in use, on the Line Islands. */
const MAX_OFFSET_MINUTES = 14 * 60;

/**
 * Reads a day, a month, a year, or `latest`. Forms such as `3 July 2024`, `July 2024`, `2024-7-3`, and `20240703` are read too.
 * @param field Name of the input, for the error message.
 * @param takes The forms the input takes, for the error message. A caller that takes fewer than all checks the kind.
 * @throws `invalid_date`
 */
export function parseDate(field: string, text: string, takes = ANY_DATE): DateSpan {
  const written = shortText(field, text);
  const span = readSpan(field, written);
  if (span) return span;
  throw invalidDate(
    field,
    splitRange(field, written)
      ? `${field} is "${text}", a range. It takes ${takes}.`
      : `${field} is "${text}", which is not ${takes}.`,
  );
}

/**
 * Reads what `parseDate` reads, or two days, months, or years joined by `/`, `..`, a dash, or ` to `.
 * @param field Name of the input, for the error message.
 * @throws `invalid_date`
 */
export function parseDateOrRange(field: string, text: string): DateSpan {
  const written = shortText(field, text);
  const span = readSpan(field, written);
  if (span) return span;
  const range = splitRange(field, written);
  if (!range) {
    throw invalidDate(
      field,
      `${field} is "${text}", which is not a day (YYYY-MM-DD), a month (YYYY-MM), a year (YYYY), two of them joined by a slash, or latest.`,
    );
  }
  const [{ from }, { to }] = range;
  if (from > to) {
    throw invalidDate(field, `${field} is "${text}", a range that starts after its end.`);
  }
  return { kind: 'range', from, to };
}

/**
 * Reads two inputs that bound a period, such as `start` and `end`: the first day of one and the last day of the other. A last day left out is today, and a first day left out is no limit.
 * @throws `invalid_date`
 */
export function parseWindow(first: DateField, last: DateField): DateWindow {
  const [firstField, firstText] = first;
  const [lastField, lastText] = last;
  const to = lastText === undefined ? todayUtc() : parseDate(lastField, lastText).to;
  if (firstText === undefined) return { to };
  const written = shortText(firstField, firstText);
  if (!readSpan(firstField, written) && splitRange(firstField, written)) {
    throw invalidDate(
      firstField,
      `${firstField} is "${firstText}", a range. Put its first part in ${firstField} and its last part in ${lastField}.`,
    );
  }
  const { from } = parseDate(firstField, firstText);
  if (from > to) {
    throw invalidDate(firstField, `${firstField} is ${from}, which is after ${lastField}, ${to}.`);
  }
  return { from, to };
}

/** UTC day of an ISO 8601 time with any offset, as YYYY-MM-DD. */
export function utcDay(time: string): string {
  return dayOf(Date.parse(time));
}

/** The earlier of two days written as YYYY-MM-DD, which sort by date as text. */
export function earlierOf(a: string, b: string): string {
  return a < b ? a : b;
}

/** The later of two days written as YYYY-MM-DD. */
export function laterOf(a: string, b: string): string {
  return a > b ? a : b;
}

/** Days from a span to a day: negative before it, 0 inside it, and counted from the nearest day of the span. */
export function daysFrom({ from, to }: Pick<DateSpan, 'from' | 'to'>, day: string): number {
  if (day < from) return daysBetween(from, day);
  return day > to ? daysBetween(to, day) : 0;
}

/** Days from one day to another, negative when the second is earlier. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
}

/** The text of a date in one spelling. An input that also takes a scene ID can hold more than a date does. */
function shortText(field: string, text: string): string {
  if (text.length <= LIMITS.maxDateChars) return normalizeText(text);
  throw invalidDate(
    field,
    `${field} has ${text.length} characters, and a date has ${LIMITS.maxDateChars} at most.`,
  );
}

/** One date without a range. `undefined` when the text has another form. */
function readSpan(field: string, text: string): DateSpan | undefined {
  const today = todayUtc();
  if (LATEST.has(text.toLowerCase())) return { kind: 'latest', from: today, to: today };
  const found = DATE.exec(isoForm(text));
  if (!found) return;

  const [, year = '', , month, day, hour, minute, second, offset] = found;
  const kind = day ? 'day' : month ? 'month' : 'year';
  const start = new Date(`${year}-${month ?? '01'}-${day ?? '01'}T00:00:00Z`);
  // An impossible day either fails to parse or rolls over into the next month, depending on the runtime.
  const exists =
    !Number.isNaN(start.getTime()) &&
    (day === undefined || start.getUTCDate() === Number(day)) &&
    Number(hour ?? 0) < 24 &&
    Number(minute ?? 0) < 60 &&
    Number(second ?? 0) < 60 &&
    Math.abs(offsetMinutes(offset)) <= MAX_OFFSET_MINUTES;
  if (!exists) {
    throw invalidDate(field, `${field} is "${text}", which is not on the calendar or the clock.`);
  }

  const minutes = Number(hour ?? 0) * 60 + Number(minute ?? 0) - offsetMinutes(offset);
  const first = start.getTime() + minutes * 60_000;
  // Months count from 0 here, so the written month is the next one, and its day 0 is the last of the month before.
  const last = day ? first : new Date(start).setUTCMonth(Number(month ?? 12), 0);
  const from = dayOf(first);
  if (from > today) {
    throw invalidDate(field, `${field} is ${text}, which is after today, ${today} (UTC).`);
  }
  if (dayOf(last) < DATES.earliestDay) {
    throw invalidDate(
      field,
      `${field} is ${text}, which is before the oldest image, ${DATES.earliestDay}.`,
    );
  }
  return { kind, from, to: dayOf(Math.min(last, Date.parse(today))) };
}

/** A date in the form that `DATE` reads. Any other text comes back as it is. */
function isoForm(text: string): string {
  for (const form of WRITTEN_DATES) {
    const { day, month = '', year } = form.exec(text)?.groups ?? {};
    const number = /^\d/.test(month) ? month : monthNamed(month);
    if (!year || !number) continue;
    return [year, number, ...(day ? [day] : [])]
      .map((part) => String(part).padStart(2, '0'))
      .join('-');
  }
  return text;
}

/** Number of a month, 1 to 12, from its English name in full or by its first three letters or more. */
export function monthNamed(name: string): number | undefined {
  const index =
    name.length < 3 ? -1 : MONTHS.findIndex((month) => month.startsWith(name.toLowerCase()));
  return index < 0 ? undefined : index + 1;
}

/** Both ends of a range. A slash or a dash also separates the parts of a date, so every separator is tried. */
function splitRange(field: string, text: string): [DateSpan, DateSpan] | undefined {
  for (const { 0: separator, index } of text.matchAll(/ ?(?:\/|\.\.|-) ?| to /gi)) {
    const ends = [text.slice(0, index), text.slice(index + separator.length)] as const;
    if (!ends.every((end) => DATE.test(isoForm(end)))) continue;
    const [first, last] = ends.map((end) => readSpan(field, end));
    if (first && last) return [first, last];
  }
  return;
}

/** Minutes east of UTC. A time without an offset is UTC. */
function offsetMinutes(offset: string | undefined): number {
  if (!offset || /^z$/i.test(offset)) return 0;
  const hours = Number(offset.slice(1, 3));
  const minutes = Number(offset.slice(3).replace(':', ''));
  return (offset.startsWith('-') ? -1 : 1) * (hours * 60 + minutes);
}

function dayOf(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

function invalidDate(field: string, message: string) {
  return validationError(message, { reason: 'invalid_date', field });
}
