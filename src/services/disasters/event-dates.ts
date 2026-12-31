/**
 * @fileoverview When a disaster was, as closely as its publisher says: from the date of the event, its ID, and its images.
 * @module services/disasters/event-dates
 */

import { MONTHS, monthNamed } from '@/services/shared/time.js';
import type { DisasterEvent } from '@/services/types.js';

/** The dates a publisher gives for an event. */
type EventDates = Pick<
  DisasterEvent,
  'eventDate' | 'eventId' | 'firstImageDate' | 'lastImageDate' | 'releaseYear'
>;

/** A month that a publisher names, with its day when that is published. */
interface NamedMonth {
  day?: number | undefined;
  month: number;
  year: number;
}

/** The date of an event in the forms people type: 2024-10, October 2024, Oct 24. Without a month of its own, the event goes by that of its latest image. */
export function dateNames(event: EventDates): string {
  const [year, month] = event.lastImageDate?.split('-').map(Number) ?? [];
  const time = namedMonth(event) ?? { year, month, day: undefined };
  const name = time.month && MONTHS[time.month - 1];
  return [
    ...(time.year ? [time.year, time.year % 100] : []),
    ...(name ? [time.month, name, name.slice(0, 3)] : []),
    ...(time.day ? [time.day] : []),
  ].join(' ');
}

/**
 * First and last day an event can stand for, as YYYY-MM-DD. The images alone don't tell: publishers add older ones that show the ground before.
 *
 * It begins on the published day. Without one it begins a month before the month in the ID, because some releases carry the time they came out, or with the year in the ID, or with the first image. It ends with the event or the last image, whichever is later; the event is over on the day in the ID, or at the end of the month when the ID names no day.
 */
export function eventSpan(event: EventDates): { from?: string; to?: string } {
  const { eventDate, firstImageDate, lastImageDate } = event;
  if (event.releaseYear !== undefined) {
    return {
      from:
        firstImageDate && firstImageDate.slice(0, 4) === String(event.releaseYear)
          ? firstImageDate
          : dayText(event.releaseYear, 1, 1),
      to: lastImageDate ?? dayText(event.releaseYear, 12, 31),
    };
  }
  const named = namedMonth(event);
  const year = named ? undefined : yearInId(event);
  const from =
    eventDate ??
    (named && dayText(named.year, named.month - 1, 1)) ??
    (year ? dayText(year, 1, 1) : firstImageDate);
  // Day 0 of the next month is the last one of this month.
  const over =
    named &&
    (named.day
      ? dayText(named.year, named.month, named.day)
      : dayText(named.year, named.month + 1, 0));
  const to = over && lastImageDate ? laterOf(over, lastImageDate) : (over ?? lastImageDate);
  return { ...(from && { from }), ...(to && { to }) };
}

/** The published day, else the month in the ID. */
function namedMonth({ eventDate, eventId, lastImageDate }: EventDates): NamedMonth | undefined {
  if (eventDate) {
    const [year = 0, month = 0, day] = eventDate.split('-').map(Number);
    return { year, month, day };
  }

  const iso = /(?<!\d)(\d{4})-(0[1-9]|1[0-2])(?:-(\d\d))?(?!\d)/.exec(eventId);
  if (iso) return onDay({ year: Number(iso[1]), month: Number(iso[2]) }, iso[3]);

  const [lastYear, lastMonth] = lastImageDate?.split('-').map(Number) ?? [];
  // The day can stand in front, as in shovi-georgia-landslide-8Aug23.
  const written = eventId.matchAll(/(?:(?<!\d)(\d{1,2}))?(\p{L}{3,})-?(\d{4}|\d\d)(?!\d)/gu);
  for (const [, day, word = '', digits = ''] of written) {
    const month = monthNamed(word);
    if (!month) continue;
    const year = digits.length === 4 ? Number(digits) : 2000 + Number(digits);
    if (digits.length === 4 || !lastYear || !lastMonth || Math.abs(year - lastYear) <= 1) {
      return onDay({ year, month }, day);
    }
    // Two digits can be a day: the images of Vanuatu-Earthquake-Dec17 are from 2024.
    return onDay({ year: month > lastMonth ? lastYear - 1 : lastYear, month }, digits);
  }

  // Maxar writes the month first, as in Hurricane-Ian-9-26-2022.
  const numbers = /(?<!\d)(\d{1,2})-(\d{1,2})-(\d{4}|\d\d)(?!\d)/.exec(eventId);
  if (!numbers) return;
  return onDay({ year: 2000 + (Number(numbers[3]) % 100), month: Number(numbers[1]) }, numbers[2]);
}

/** The month with a day written in an ID, when the month has that day. */
function onDay({ month, year }: NamedMonth, digits: string | undefined): NamedMonth {
  const day = Number(digits);
  return day >= 1 && dayText(year, month, day) <= dayText(year, month + 1, 0)
    ? { year, month, day }
    : { year, month };
}

/** The year in an ID without a month, such as tonga-volcano21. Two digits count when the images are from that year or the next to it. */
function yearInId({ eventId, lastImageDate }: EventDates): number | undefined {
  const [, digits] = /(?<!\d)(\d{4}|\d\d)(?!\d)/.exec(eventId) ?? [];
  if (!digits) return;
  if (digits.length === 4) return Number(digits);
  const year = 2000 + Number(digits);
  return Math.abs(year - Number(lastImageDate?.slice(0, 4))) <= 1 ? year : undefined;
}

/** A day as YYYY-MM-DD. Month 0 is the last one of the year before, and day 0 the last one of the month before. */
function dayText(year: number, month: number, day: number): string {
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
}

function laterOf(a: string, b: string): string {
  return a > b ? a : b;
}
