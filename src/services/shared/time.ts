/**
 * @fileoverview Days and times in UTC, in the text forms the server reads and writes.
 * @module services/shared/time
 */

export const MINUTE_MS = 60_000;
export const DAY_MS = 24 * 60 * MINUTE_MS;

/** English names of the months in lowercase, January first. */
export const MONTHS = [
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
] as const;

/** A time as Sentinel names write it, such as 20241026T105131. */
const STAMP = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/;

/** UTC day of an ISO 8601 time in UTC, as YYYY-MM-DD. */
export function dayOf(time: string): string {
  return time.slice(0, 10);
}

/** Today in UTC, as YYYY-MM-DD. */
export function today(): string {
  return dayOf(new Date(Date.now()).toISOString());
}

/** The day that many days after a day, or before it when the count is negative. */
export function addDays(day: string, days: number): string {
  return dayOf(new Date(Date.parse(day) + days * DAY_MS).toISOString());
}

/** True for YYYY-MM-DD that names a day of the calendar. */
export function isDay(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const time = new Date(`${text}T00:00:00Z`);
  // Some engines turn February 31 into March 3.
  return !Number.isNaN(time.getTime()) && time.toISOString().startsWith(text);
}

/** Number of a month, 1 to 12, from its English name in full or by its first three letters or more. */
export function monthNamed(name: string): number | undefined {
  const index =
    name.length < 3 ? -1 : MONTHS.findIndex((month) => month.startsWith(name.toLowerCase()));
  return index < 0 ? undefined : index + 1;
}

/** A time cut to whole seconds, as ISO 8601 in UTC. */
export function wholeSeconds(time: string): string {
  return `${new Date(time).toISOString().slice(0, 19)}Z`;
}

/** YYYY-MM-DD of text that begins with eight digits of a date, such as 20241026T105131. Other text comes back as it is. */
export function dayFromStamp(stamp: string): string {
  return stamp.replace(/^(\d{4})(\d{2})(\d{2}).*$/, '$1-$2-$3');
}

/** ISO 8601 in UTC of a time such as 20241026T105131. Other text comes back as it is. */
export function isoFromStamp(stamp: string): string {
  return stamp.replace(STAMP, '$1-$2-$3T$4:$5:$6Z');
}
