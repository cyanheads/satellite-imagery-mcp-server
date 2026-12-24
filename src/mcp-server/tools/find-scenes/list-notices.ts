/**
 * @fileoverview What the notice of `imagery_find_scenes` says: why passes are missing or unread, and the next call that helps.
 * @module mcp-server/tools/find-scenes/list-notices
 */

import type { FoundPasses } from '@/mcp-server/tools/find-scenes/find-passes.js';
import type { PageRow, ScenePage } from '@/mcp-server/tools/find-scenes/read-page.js';
import { neverHereNotice } from '@/mcp-server/tools/shared/picture-notices.js';
import type { DateWindow, Pass, SceneSource } from '@/services/types.js';

/** Parts of a notice. The ones that do not apply are `undefined`. */
type Fragments = (string | undefined)[];

/** What a page was asked to hold, as far as the notice repeats it. */
interface PageFacts {
  readonly hasNextPage: boolean;
  readonly maxAreaCloud?: number | undefined;
  readonly sources: readonly SceneSource[];
}

/**
 * Says that the period holds no pass, and how to reach the ones there are.
 * @param sources Sources listed that answered.
 * @param newest Newest pass of every source. `undefined` when the lookup did not finish.
 */
export function emptyNotice(
  { from, to }: DateWindow,
  sources: readonly SceneSource[],
  newest: ReadonlyMap<SceneSource, Pass> | undefined,
): string {
  if (newest?.size === 0) {
    return 'No source has an image of this area at any date. They cover land and coast, not the poles.';
  }
  const days = sources.flatMap((source) => newest?.get(source)?.takenAt.slice(0, 10) ?? []).sort();
  if (sources.length > 0 && (newest ? days.length === 0 : !from)) {
    const others = newest ? ' The newest pass of the other sources is in latest_by_source.' : '';
    return `${neverHereNotice(sources)}${others}`;
  }
  const [earliest] = days;
  if (!newest || !earliest) {
    return 'No pass in this period. Set an earlier start or a later end to look further.';
  }
  const before = days.findLast((day) => from && day < from);
  const reach = before
    ? `set start to ${before} or earlier`
    : `set end to ${days.find((day) => day > to) ?? earliest} or later`;
  return `No pass in this period. The newest pass of each source here is in latest_by_source; ${reach} to reach it.`;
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
  const publishers = listed(originals.map(([publisher]) => publisher));
  return [
    count > 0
      ? `${count} OpenAerialMap ${count === 1 ? `entry is a copy of ${publishers} images and was` : `entries are copies of ${publishers} images and were`} left out; add ${publishers} to sources to list the originals.`
      : undefined,
    unknown.length > 0
      ? `${unknown.length} ${unknown.length === 1 ? 'scene_id matches' : 'scene_ids match'} no pass over this area; list the area without scene_ids to get valid ones.`
      : undefined,
    unanswered.length > 0
      ? `The source of ${listed(unanswered)} did not answer; call again with ${unanswered.length === 1 ? 'that value' : 'those values'} in scene_ids.`
      : undefined,
    failed.length > 0
      ? `${listed(failed)} did not answer and ${failed.length === 1 ? 'is' : 'are'} missing from this list; call again with sources set to ${failed.length === 1 ? 'it' : 'them'}.`
      : undefined,
    completeBackTo === undefined
      ? undefined
      : `The period holds more records than one search returns; total_passes counts back to ${completeBackTo}. Shorten the period for the rest.`,
  ];
}

/** Says what was not read over the area, and that a cloud limit left nothing. */
export function pageNotices(
  { filteredOut, rows }: ScenePage,
  { hasNextPage, maxAreaCloud, sources }: PageFacts,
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
  ];
}

function listed(names: readonly string[]): string {
  return new Intl.ListFormat('en', { type: 'conjunction' }).format(names);
}
