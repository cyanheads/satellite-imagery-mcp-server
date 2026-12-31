/**
 * @fileoverview What the notice of `imagery_get_image` says about the pass shown, or about finding none.
 * @module mcp-server/tools/get-image/image-notices
 */

import type { Candidates, Found, Shown } from '@/mcp-server/tools/get-image/find-picture.js';
import { type DateSpan, utcDay } from '@/mcp-server/tools/shared/dates.js';
import { roundPercent } from '@/mcp-server/tools/shared/outputs.js';
import {
  adviceOf,
  cloudInWords,
  copyNotice,
  detailNotice,
  type Fragments,
  isCloudJudged,
  listed,
  missingReleasesNotice,
  neverHereNotice,
  noReleaseNotice,
  outOfRangeNotice,
  radarAdvice,
  SCATTERED_GAPS,
  smallNotice,
  unknownCloudNotice,
} from '@/mcp-server/tools/shared/picture-notices.js';
import { passAsRead } from '@/services/pixels/earth-search-copy.js';
import { isPublisher, LIMITS, SOURCES, THRESHOLDS } from '@/services/reference/reference-tables.js';
import type {
  AreaCheck,
  MissingRelease,
  Pass,
  SceneSource,
  SourceChoice,
} from '@/services/types.js';

/** What the caller asked for, as far as the notice repeats it. */
export interface Asked {
  readonly choice: SourceChoice;
  readonly maxAreaCloud: number;
  /** Absent when the caller named a pass. */
  readonly requested?: DateSpan | undefined;
  readonly searchDays: number;
  readonly sizePx: number;
}

/**
 * Says that no pass was found, and where to look instead.
 * @param newest Newest pass of every source over the area, whatever the date. `undefined` when it is not known.
 */
export function nothingNotices(
  { copies, searched, window }: Candidates,
  { requested, searchDays }: Asked,
  newest: ReadonlyMap<SceneSource, Pass> | undefined,
  missingReleases: readonly MissingRelease[] = [],
): Fragments {
  const outOfRange = outOfRangeNotice(searched, window.from, window.to);
  const isLatest = requested?.kind === 'latest';
  const here = searched.flatMap((source) => newest?.get(source) ?? []);
  // An occasional source is searched over all its dates for `latest`.
  const isNeverHere = newest ? here.length === 0 : isLatest && !window.from;
  if (isNeverHere) {
    const others = [...(newest?.keys() ?? [])];
    return [
      neverHereNotice(searched, missingReleases),
      ...copiesNotices(copies),
      others.length > 0
        ? `Set source to ${listed(others, 'disjunction')}, which ${others.length > 1 ? 'have' : 'has'} images here.`
        : undefined,
    ];
  }
  const newestDay = here
    .map(({ takenAt }) => utcDay(takenAt))
    .sort()
    .at(-1);
  if (isLatest && newestDay) {
    return [
      `No ${listed(searched, 'disjunction')} pass covers this area within ${searchDays} days of today. The newest is from ${newestDay}; pass that day as date to see it.`,
    ];
  }
  const date = requested && daysInWords(requested);
  if (searched.every((source) => SOURCES[source].kind === 'regular')) {
    const canWiden = searchDays < LIMITS.maxSearchDays && !outOfRange;
    return [
      `No ${listed(searched, 'disjunction')} pass covers this area within ${searchDays} days of ${isLatest ? 'today' : date}.`,
      outOfRange,
      `${canWiden ? 'Raise search_days, or call' : 'Call'} imagery_find_scenes with a wider start and end.`,
    ];
  }
  const names = listed(searched, 'conjunction');
  if (searched.some(isPublisher)) {
    const scope = isLatest ? 'of this area' : `of this area near ${date}`;
    return [
      noReleaseNotice(searched, scope),
      missingReleasesNotice(missingReleases),
      outOfRange,
      ...copiesNotices(copies),
      `Call imagery_find_scenes with sources set to ${names} for the dates in the searched ${searched.includes('noaa') ? 'catalogs' : 'copy'}, or set source to auto.`,
    ];
  }
  const [has, it] = searched.length > 1 ? ['have', 'they have'] : ['has', 'it has'];
  return [
    `${names} ${has} no image of this area ${isLatest ? 'at all' : `near ${date}`}.`,
    outOfRange,
    ...copiesNotices(copies),
    `Call imagery_find_scenes with sources set to ${names} for every date ${it}, or set source to auto.`,
  ];
}

/** Says what the pass shown lacks, what was not read, and how to see more. */
export function shownNotices(
  { check, grid, pass, rendered }: Shown,
  { searched }: Candidates,
  rejected: Found['rejected'],
  asked: Asked,
): Fragments {
  return [
    cloudNotice(check, pass, rejected, asked),
    coverNotice(check, rejected, asked),
    unknownCloudNotice(pass, check),
    pass.source === 'landsat' && searched.includes('sentinel-2')
      ? 'Sentinel-2 has no pass here in this window, so Landsat at 30 m was used.'
      : undefined,
    detailNotice(grid, pass.nativeM),
    smallNotice(grid, pass, asked.sizePx),
    copyNotice([passAsRead(pass, check, rendered).servedBy]),
  ];
}

/** Says how many passes were left unread, when none of those read is good enough. They are the last in the order, so a smaller `search_days` would only drop them. */
export function unreadNotice(notChecked: number): string {
  return `${notChecked} more passes in the window were not read. Set date to another day to reach them, or call imagery_find_scenes with max_area_cloud to list the clear ones.`;
}

/** Says which uploads were left out because a publisher's own collection holds the original. */
function copiesNotices(copies: Candidates['copies']): string[] {
  return Array.from(
    copies,
    ([publisher, count]) =>
      `Uploads left out because they repeat a ${publisher} image: ${count}. Set source to ${publisher} to see the originals.`,
  );
}

/** A day, or the first and the last of several. */
function daysInWords({ from, to }: Pick<DateSpan, 'from' | 'to'>): string {
  return from === to ? from : `${from} to ${to}`;
}

function cloudNotice(
  check: AreaCheck,
  pass: Pass,
  rejected: Found['rejected'],
  { choice, maxAreaCloud, requested, searchDays }: Asked,
): string | undefined {
  if (pass.thermal && check.clear !== undefined && 100 - check.clear > maxAreaCloud) {
    return `This Landsat pass has ${roundPercent(100 - check.clear)}% cloud, haze or shadow over valid temperature pixels. Choose another date for a clearer map.`;
  }
  const cloudPercent = check.cloud ?? pass.sceneCloudPercent ?? 0;
  if (!isCloudJudged(pass.source) || cloudPercent <= maxAreaCloud) return;
  const cloud = cloudInWords(check, pass);
  if (!requested) return `This pass has ${cloud}. Leave scene_id out to get a clearer one.`;

  const isEveryCloudy =
    check.cloud !== undefined && rejected.every((other) => other.rejected === 'area_cloud');
  const finding = rejected.some((other) => other.uncertain)
    ? `This pass has ${cloud}.`
    : isEveryCloudy
      ? `Every pass checked had more than ${maxAreaCloud}% cloud over the area; this is the clearest.`
      : `No pass that covers the area had ${maxAreaCloud}% cloud or less. This one has the most clear ground, with ${cloud}.`;
  const canWiden = SOURCES[pass.source].kind === 'regular' && searchDays < LIMITS.maxSearchDays;
  return [finding, adviceOf([canWiden && 'raise search_days', radarAdvice(choice, requested.to)])]
    .filter(Boolean)
    .join(' ');
}

function coverNotice(
  { covers, coversBbox }: AreaCheck,
  rejected: Found['rejected'],
  { requested }: Asked,
): string | undefined {
  const least = THRESHOLDS.usableCoverPercent;
  if (covers >= least) return;
  const isRarelyCovered = rejected.every(
    (other) => !other.uncertain && (other.check?.covers ?? 0) < least,
  );
  const finding =
    requested && isRarelyCovered
      ? `No pass covers ${least}% of the area; this one covers ${roundPercent(covers)}%.`
      : `This pass covers ${roundPercent(covers)}% of the area.`;
  const advice = coversBbox
    ? 'Pass its covers_bbox as bbox to see that part alone.'
    : SCATTERED_GAPS;
  return `${finding} ${advice}`;
}
