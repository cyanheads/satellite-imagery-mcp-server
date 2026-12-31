/**
 * @fileoverview The notice of a series: what was left out or not finished, how to get it, and what to mind when the rows are compared.
 * @module mcp-server/tools/measure-area/series-notice
 */

import {
  type MeasuredSeries,
  type Row,
  rowsOf,
} from '@/mcp-server/tools/measure-area/measure-series.js';
import type { Season } from '@/mcp-server/tools/measure-area/periods.js';
import {
  autoSource,
  SERIES_SOURCES,
  type Series,
  type SeriesRequest,
} from '@/mcp-server/tools/measure-area/series.js';
import { daysBetween } from '@/mcp-server/tools/shared/dates.js';
import { roundPercent } from '@/mcp-server/tools/shared/outputs.js';
import { neverHereNotice, SCATTERED_GAPS } from '@/mcp-server/tools/shared/picture-notices.js';
import { unreadNotices } from '@/mcp-server/tools/shared/terrain.js';
import { roundBox } from '@/services/geo/box.js';
import { DATES, THRESHOLDS, TIER_WARNING } from '@/services/reference/reference-tables.js';
import type { Measure, Pass, SceneSource } from '@/services/types.js';

/** What the notice is written from. */
export interface NoticeFacts extends Pick<SeriesRequest, 'every' | 'season' | 'source' | 'window'> {
  /** True when the caller left the choice of the source to the server. */
  isAutoSource: boolean;
  measure: Measure;
  minClear: number;
  /** Newest pass of every source over the area, whatever the date. `undefined` when it was not looked up or is not known. */
  newest: ReadonlyMap<SceneSource, Pass> | undefined;
  /** Where the next call starts. */
  nextStart: string | undefined;
  result: MeasuredSeries;
  series: Series;
}

/** Days of the longest year. A longer series holds the same months more than once. */
const YEAR_DAYS = 366;

/** Rows of a season that lie no further apart within it than this show like with like. */
const SAME_WEEKS_DAYS = 30;

/** Landsat satellites by the generation of their sensor. */
const LANDSAT_GENERATIONS = [
  ['4', '5', '7'],
  ['8', '9'],
] as const;

/** Fragments of the notice, in the order they are read. */
export function seriesNotice(facts: NoticeFacts): string[] {
  const rows = rowsOf(facts.result.finished);
  return [
    facts.result.unfinished && 'The time for one call ran out before the series ended.',
    nextFragment(facts),
    rows.length === 0 && noRowsFragment(facts),
    failedFragment(facts),
    startFragment(facts),
    facts.series.notBegun &&
      `The season of ${facts.series.notBegun} has not begun, so that year is left out.`,
    runningFragment(facts),
    rows.length > 1 &&
      !facts.result.change &&
      'No ground was clear in both the first and the last row, so first_to_last is left out.',
    copyFragment(rows),
    ...unreadNotices(
      facts.result.terrain?.missing ?? [],
      'the rows',
      facts.measure === 'open_water' && !facts.result.waterRecord,
    ),
    hiddenWaterFragment(facts, rows),
    recordFragment(facts, rows),
    comparisonFragment(facts, rows),
    sensorFragment(rows),
    rows.some(({ pass }) => pass.tier) && TIER_WARNING,
  ].filter((fragment) => typeof fragment === 'string');
}

function nextFragment({
  isAutoSource,
  measure,
  nextStart,
  result: { change, finished },
  source,
}: NoticeFacts): string | undefined {
  const first = finished[0]?.entry.label;
  const last = finished.at(-1)?.entry.label;
  if (!nextStart || !first || !last) return;
  const covered = first === last ? first : `${first} to ${last}`;
  // `auto` goes by the year of `start`, so a later start can stand for another satellite.
  const keep =
    isAutoSource && measure !== 'surface_temperature' && autoSource(nextStart) !== source
      ? ` and source ${source}`
      : '';
  const whole =
    measure === 'snow' || measure === 'surface_temperature'
      ? ''
      : ` For the change over the whole series, pass its first and last scene_id to imagery_compare_dates as before and after, with change ${measure}.`;
  const reach = change ? ` first_to_last covers this call alone.${whole}` : '';
  return `This call covered ${covered}. Call again with start ${nextStart}${keep} for the rest.${reach}`;
}

function noRowsFragment({
  every,
  measure,
  minClear,
  newest,
  result: { finished },
  season,
  series: { sourceFrom },
  source,
}: NoticeFacts): string | undefined {
  const orLandsat = source === 'sentinel-2' ? ', or set source to landsat' : '';
  if (finished.some(({ outcome }) => outcome.kind === 'gap' && outcome.incomplete)) return;
  // Failed reads, and a source that began later, have a fragment of their own.
  const reasons = finished.flatMap(({ outcome }) =>
    outcome.kind === 'gap' && outcome.reason !== 'read_failed' ? [outcome.reason] : [],
  );
  if (reasons.length === 0 && (finished.length > 0 || sourceFrom)) return;
  if (measure === 'surface_temperature')
    return 'No Landsat pass provided enough clear ground with valid surface temperatures. Try other dates or a smaller area. L2SR records lack the temperature band.';
  if (reasons.every((reason) => reason === 'no_pass')) {
    if (newest && !newest.has(source)) {
      const [other] = SERIES_SOURCES.filter((one) => newest.has(one));
      return `${neverHereNotice([source])}${other ? ` Set source to ${other}, which has images here.` : ''}`;
    }
    return `No ${source} pass covers this area in the periods searched. Call imagery_find_scenes with a wider start and end to see which passes exist${orLandsat}.`;
  }
  if (reasons.every((reason) => reason === 'no_pass' || reason === 'partial_cover')) {
    const finding = `No pass read covers ${THRESHOLDS.usableCoverPercent}% of the area.`;
    const [part] = finished.flatMap(({ entry, outcome }) =>
      outcome.kind === 'gap' && outcome.coversBbox
        ? [{ box: roundBox(outcome.coversBbox), label: entry.label }]
        : [],
    );
    return part
      ? `${finding} Use a smaller area: pass bbox as [${part.box.join(', ')}], the part that the pass of ${part.label} covers.`
      : `${finding} ${SCATTERED_GAPS} Choose other periods.`;
  }
  if (!reasons.includes('too_cloudy')) {
    return `The passes found here hold no usable values. Choose other periods${orLandsat}.`;
  }
  const wider = every === 'year' ? 'widen season' : 'set every to year';
  const others = every === 'year' && !season ? '' : `, ${wider}`;
  return `No period had a pass at least ${minClear}% clear. Lower min_clear_percent${others}, or use a smaller area.`;
}

/** Names the source, because `auto` can stand for the other satellite when the call covers these periods alone. */
function failedFragment({ result: { finished }, source }: NoticeFacts): string | undefined {
  // Two passes of one day have the same label.
  const labels = new Set(
    finished.flatMap(({ entry, outcome }) =>
      outcome.kind === 'gap' && (outcome.reason === 'read_failed' || outcome.incomplete)
        ? [entry.label]
        : [],
    ),
  );
  const [first] = labels;
  if (!first) return;
  const subject = finished.some(({ outcome }) => outcome.kind === 'gap' && outcome.incomplete)
    ? 'Some images'
    : 'The images';
  return `${subject} of ${[...labels].join(', ')} could not be read. Call again with source ${source} and start and end set to ${labels.size === 1 ? first : 'one of them'} to try once more.`;
}

function startFragment({
  result: { finished },
  series: { sourceFrom },
  source,
}: NoticeFacts): string | undefined {
  if (!sourceFrom) return;
  const effect = finished.length > 0 ? ', so the series starts there' : '';
  const other = source === 'sentinel-2' ? ' Set source to landsat for earlier dates.' : '';
  return `${source} has no images before ${sourceFrom}${effect}.${other}`;
}

function runningFragment({ result: { finished } }: NoticeFacts): string | undefined {
  const running = finished.find(({ entry }) => entry.isRunning)?.entry.label;
  return (
    running && `${running} is not over, so a later pass can still change its row or fill its gap.`
  );
}

function copyFragment(rows: readonly Row[]): string | undefined {
  const dates = rows.flatMap(({ date, pass }) => (pass.servedBy === 'earth_search' ? [date] : []));
  if (dates.length === 0) return;
  return `Planetary Computer did not answer, so the passes of ${dates.join(', ')} were read from the Earth Search copy.`;
}

/** A lake can fill a small part of the area, and then the clear share of the area says little about it. */
function hiddenWaterFragment({ every }: NoticeFacts, rows: readonly Row[]): string | undefined {
  const dates = rows.flatMap(({ date, figures: { usual_water_clear_percent: clear = 100 } }) =>
    100 - clear > THRESHOLDS.hiddenWaterPercent ? [date] : [],
  );
  if (dates.length === 0) return;
  const finding = `Cloud, or sun glint that the source takes for cloud, hid over ${THRESHOLDS.hiddenWaterPercent}% of the usual water on ${dates.join(', ')}, so km2 misses part of it there.`;
  return every === 'pass'
    ? finding
    : `${finding} Set every to pass over the same months to see their other passes.`;
}

function recordFragment(
  { result: { waterRecord } }: NoticeFacts,
  rows: readonly Row[],
): string | undefined {
  if (!waterRecord) return;
  if (roundPercent(waterRecord.covers) === 0) {
    return 'The surface water record holds nothing for this area, so water_record is left out.';
  }
  return rows.some(({ date }) => date.slice(0, 7) > DATES.waterRecordTo)
    ? 'The surface water record ends in December 2020, so water_record does not cover later rows.'
    : undefined;
}

function comparisonFragment(
  { every, measure, season, window }: NoticeFacts,
  rows: readonly Row[],
): string | undefined {
  if (rows.length === 0) return;
  if (every === 'year') {
    return season
      ? withinSeasonNotice(measure, season, rows)
      : 'Each row is the clearest pass of its year, so rows come from different months. Set season, such as 7-8, to compare like with like.';
  }
  return measure === 'vegetation' && daysBetween(window.from, window.to) > YEAR_DAYS
    ? 'Greenness follows the seasons; compare the same months, or set every to year with a season.'
    : undefined;
}

/** Says that the rows of a season of several months come from different weeks of it, for the measures that change within weeks. */
function withinSeasonNotice(
  measure: Measure,
  { first }: Season,
  rows: readonly Row[],
): string | undefined {
  if (measure === 'open_water') return;
  const start = String(first).padStart(2, '0');
  const placed = rows
    .map(({ date }) => {
      const [year = '', month = ''] = date.split('-');
      // A season across New Year began in the year before its last months.
      const began = month >= start ? year : String(Number(year) - 1);
      return { date, day: daysBetween(`${began}-${start}-01`, date) };
    })
    .sort((a, b) => a.day - b.day);
  const earliest = placed[0];
  const latest = placed.at(-1);
  if (!earliest || !latest || latest.day - earliest.day <= SAME_WEEKS_DAYS) return;
  const subject =
    measure === 'snow'
      ? 'Snow cover'
      : measure === 'surface_temperature'
        ? 'Surface temperature'
        : 'Greenness';
  return `Within the season the passes lie up to ${latest.day - earliest.day} days apart, from ${earliest.date} to ${latest.date}. ${subject} changes in that time, so narrow season to compare like with like.`;
}

function sensorFragment(rows: readonly Row[]): string | undefined {
  const numbers = new Set(rows.map(({ pass }) => landsatNumber(pass)));
  const [older, newer] = LANDSAT_GENERATIONS.map((generation) =>
    generation.filter((number) => numbers.has(number)).join(', '),
  );
  return older && newer
    ? `Rows mix Landsat ${older} and Landsat ${newer} sensors, whose bands differ slightly.`
    : undefined;
}

/** Number of a Landsat satellite as text. `undefined` for any other satellite. */
export function landsatNumber({ satellite }: Row['pass']): string | undefined {
  return /^Landsat (\d+)$/.exec(satellite ?? '')?.[1];
}
