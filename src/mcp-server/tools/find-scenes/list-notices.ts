/**
 * @fileoverview What the notice of `imagery_find_scenes` says: why passes are missing or unread, and the next call that helps.
 * @module mcp-server/tools/find-scenes/list-notices
 */

import type { FoundPasses } from '@/mcp-server/tools/find-scenes/find-passes.js';
import type { NearestCall } from '@/mcp-server/tools/find-scenes/nearest-call.js';
import type { PageRow, ScenePage } from '@/mcp-server/tools/find-scenes/read-page.js';
import type { AssetFilter } from '@/mcp-server/tools/find-scenes/scene-files.js';
import {
  type Fragments,
  incompleteSearchNotice,
  listed,
  missingReleasesNotice,
  neverHereNotice,
  outOfRangeNotice,
} from '@/mcp-server/tools/shared/picture-notices.js';
import { isPublisher, LIMITS, SCENE_SOURCES } from '@/services/reference/reference-tables.js';
import type { DateWindow, MissingRelease, Pass, SceneSource } from '@/services/types.js';

/** What a page was asked to hold, as far as the notice repeats it. */
interface PageFacts {
  readonly hasNextPage: boolean;
  /** True for one of several pages ordered by the provider's cloud figure. */
  readonly isPagedByCloud: boolean;
  readonly maxAreaCloud?: number | undefined;
  readonly sources: readonly SceneSource[];
}

/**
 * Says that the period holds no pass, and how to reach the ones there are.
 * @param sources Sources listed that answered.
 * @param newest Newest pass of every source. `undefined` when the lookup did not finish.
 * @param next Day to go on with. `undefined` when it was not found out.
 */
export function emptyNotice(
  { from, to }: DateWindow,
  sources: readonly SceneSource[],
  newest: ReadonlyMap<SceneSource, Pass> | undefined,
  next: NearestCall | undefined,
  missingReleases: readonly MissingRelease[] = [],
  maxAreaCloud?: number,
): string {
  if (newest?.size === 0) {
    if (sources.length > 0 && sources.every(isPublisher)) {
      return neverHereNotice(sources, missingReleases);
    }
    if (sources.some(isPublisher)) {
      const missing = missingReleasesNotice(missingReleases);
      return [
        'No source in the searched catalogs has an image of this area. Regular sources cover land and coast, not the poles.',
        missing,
      ]
        .filter(Boolean)
        .join(' ');
    }
    return 'No source has an image of this area at any date. They cover land and coast, not the poles.';
  }
  const days = newestDays(sources, newest);
  if (sources.length > 0 && (newest ? days.length === 0 : !from)) {
    const others = newest ? ' The newest pass of the other sources is in latest_by_source.' : '';
    return `${neverHereNotice(sources, missingReleases)}${others}`;
  }
  const [earliest] = days;
  if (!newest || !earliest) {
    const missing = missingReleasesNotice(missingReleases);
    const advice =
      (sources.length > 0 && outOfRangeNotice(sources, from, to)) ||
      'Set an earlier start or a later end to look further.';
    return ['No pass in this period.', advice, missing].filter(Boolean).join(' ');
  }
  const before = days.findLast((day) => from && day < from);
  const cloudAdvice =
    maxAreaCloud === undefined ? '' : ' Leave out max_area_cloud to see it regardless of cloud.';
  if (before) {
    return `No pass in this period. The newest pass of each source here is in latest_by_source; set start to ${before} or earlier to reach it.${cloudAdvice}`;
  }
  const archive = outOfRangeNotice(
    sources.filter((source) => newest.has(source)),
    from,
    to,
  );
  // The newest pass can be years after the period, and the passes nearest to it are the ones wanted.
  const advice = next
    ? [
        next.side &&
          `The ${next.side === 'before' ? 'last' : 'first'} ${next.source} pass here ${next.side} the period is from ${next.day}.`,
        `Pass near_date as ${next.day}, without ${maxAreaCloud === undefined ? 'start and end' : 'start, end or max_area_cloud'}, to list the passes nearest to it.`,
        'The newest pass of each source here is in latest_by_source.',
      ]
    : [
        `The newest pass of each source here is in latest_by_source; set end to ${days.find((day) => day > to) ?? earliest} or later to reach it.${cloudAdvice}`,
      ];
  return ['No pass in this period.', archive, ...advice].filter(Boolean).join(' ');
}

/** Sources of an empty list that have images here, when all of these are from after its period. Empty when one source has its newest pass before it, because an earlier start reaches that. */
export function sourcesAfter(
  { from }: DateWindow,
  sources: readonly SceneSource[],
  newest: ReadonlyMap<SceneSource, Pass> | undefined,
): SceneSource[] {
  const isBefore = newestDays(sources, newest).some((day) => from && day < from);
  return isBefore ? [] : sources.filter((source) => newest?.has(source));
}

/** Days of the newest passes of the sources, in order. */
function newestDays(
  sources: readonly SceneSource[],
  newest: ReadonlyMap<SceneSource, Pass> | undefined,
): string[] {
  return sources.flatMap((source) => newest?.get(source)?.takenAt.slice(0, 10) ?? []).sort();
}

/**
 * Says what was left out of a list or could not be reached.
 * @param sources Sources listed.
 */
export function foundNotices(
  { completeBackTo, copies, failed, unanswered, unknown }: FoundPasses,
  sources: readonly SceneSource[],
): Fragments {
  const originals = [...copies].filter(([publisher]) => !sources.includes(publisher));
  const count = originals.reduce((sum, [, copied]) => sum + copied, 0);
  const publishers = listed(
    originals.map(([publisher]) => publisher),
    'conjunction',
  );
  return [
    count > 0
      ? `${count} OpenAerialMap ${count === 1 ? `entry is a copy of ${publishers} images and was` : `entries are copies of ${publishers} images and were`} left out; add ${publishers} to sources to list the originals.`
      : undefined,
    unknown.length > 0
      ? `${unknown.length} ${unknown.length === 1 ? 'scene_id matches' : 'scene_ids match'} no pass over this area; list the area without scene_ids to get valid ones.`
      : undefined,
    unanswered.length > 0
      ? `The source of ${listed(unanswered, 'conjunction')} did not answer; call again with ${unanswered.length === 1 ? 'that value' : 'those values'} in scene_ids.`
      : undefined,
    failed.includes('noaa')
      ? incompleteSearchNotice(failed)
      : failed.length > 0
        ? `${listed(failed, 'conjunction')} did not answer and ${failed.length === 1 ? 'is' : 'are'} missing from this list; call again with sources set to ${failed.length === 1 ? 'it' : 'them'}.`
        : undefined,
    completeBackTo === undefined
      ? undefined
      : `The period holds more records than one search returns; total_passes counts back to ${completeBackTo}. Shorten the period for the rest.`,
  ];
}

/** Says what was not read over the area, and that a cloud limit left nothing. */
export function pageNotices(
  { filteredOut, rows }: ScenePage,
  { hasNextPage, isPagedByCloud, maxAreaCloud, sources }: PageFacts,
): Fragments {
  const count = (reason: PageRow['unread']) =>
    rows.filter(({ unread }) => unread === reason).length;
  const [late, failed, missing] = [count('late'), count('failed'), count('missing')];
  const copies = rows.filter(({ pass }) => pass.servedBy === 'earth_search').length;
  const isEmptied = filteredOut > 0 && rows.length === 0;
  return [
    isEmptied
      ? `${filteredOut === 1 ? 'The one pass' : `All ${filteredOut} passes`} read had more than ${maxAreaCloud}% cloud over the area. Raise max_area_cloud${sources.includes('sentinel-1') ? '' : ', or add sentinel-1 to sources'}.`
      : undefined,
    isEmptied && hasNextPage ? 'More passes follow on the page of next_cursor.' : undefined,
    count('noaa_tile_limit') > 0
      ? `NOAA flights needing more than ${LIMITS.noaaTiles} tiles were not checked. Pass a smaller bbox.`
      : undefined,
    late > 0
      ? `${late} ${late === 1 ? 'row was' : 'rows were'} not read over the area in time; call again with ${late === 1 ? 'its scene_id' : 'their scene_ids'}.`
      : undefined,
    failed > 0
      ? `The image service did not deliver ${failed} ${failed === 1 ? 'row' : 'rows'}, so cover and cloud over the area are missing there; call again with ${failed === 1 ? 'its scene_id' : 'their scene_ids'}.`
      : undefined,
    missing > 0
      ? `The image service has no image of ${missing} ${missing === 1 ? 'row' : 'rows'} over this area, so ${missing === 1 ? 'that pass' : 'those passes'} cannot be shown.`
      : undefined,
    copies > 0
      ? `Planetary Computer did not answer, so ${copies === 1 ? '1 Sentinel-2 pass comes' : `${copies} Sentinel-2 passes come`} from the Earth Search copy.`
      : undefined,
    copies > 0 && isPagedByCloud
      ? 'The copy can give a pass another cloud figure, which moves it in the order of sort clearest. When the pages come from both catalogs, a pass can be on two of them or on none; with sort newest each keeps its place.'
      : undefined,
  ];
}

/** Says that `latest_by_source` is absent because its lookup did not finish. */
export function missingLatestNotice(
  latest: ReadonlyMap<SceneSource, Pass> | undefined,
): string | undefined {
  return latest
    ? undefined
    : 'The newest pass of each source is not listed in latest_by_source, because the lookup did not finish.';
}

/**
 * Reports requested `assets` names that no pass on the page has, and any source on the page that matched none of the requested names along with the asset names it does have on the page.
 * Emits nothing when the page has no scenes.
 */
export function assetsNotices(
  filter: AssetFilter,
  availableBySource: ReadonlyMap<SceneSource, readonly string[]>,
): Fragments {
  if (availableBySource.size === 0) return [];
  const allPageKeys = new Set<string>();
  for (const assets of availableBySource.values()) {
    for (const asset of assets) allPageKeys.add(asset.toLowerCase());
  }
  const unmatched = filter.names.filter((name) => !allPageKeys.has(name.toLowerCase()));
  const emptySources = SCENE_SOURCES.filter((source) => {
    const assets = availableBySource.get(source);
    if (!assets) return false;
    return !assets.some((asset) => filter.keys.has(asset.toLowerCase()));
  });
  return [
    unmatched.length === 0
      ? undefined
      : unmatched.length === 1
        ? `No pass on this page has an asset named ${unmatched[0]}.`
        : `No pass on this page has assets named ${listed(unmatched, 'disjunction')}.`,
    emptySources.length === 0 ? undefined : emptySourcesNotice(emptySources, availableBySource),
  ];
}

function emptySourcesNotice(
  emptySources: readonly SceneSource[],
  availableBySource: ReadonlyMap<SceneSource, readonly string[]>,
): string {
  const [only] = emptySources;
  if (emptySources.length === 1 && only) {
    const available = availableBySource.get(only) ?? [];
    const detail = available.length > 0 ? `available: ${available.join(', ')}` : 'no files listed';
    return `${only} has none of the requested assets on this page (${detail}).`;
  }
  const details = emptySources
    .map((source) => {
      const available = availableBySource.get(source) ?? [];
      return `${source} (${available.length > 0 ? available.join(', ') : 'no files listed'})`;
    })
    .join('; ');
  return `${listed(emptySources, 'conjunction')} have none of the requested assets on this page. Available assets: ${details}.`;
}
