/**
 * @fileoverview Parts of the notice about a pass and its picture that hold for one picture and for a pair alike.
 * @module mcp-server/tools/shared/picture-notices
 */

import { roundPercent, roundPixelM } from '@/mcp-server/tools/shared/outputs.js';
import type { Grid } from '@/services/geo/grid.js';
import { isPublisher, LIMITS, SOURCES } from '@/services/reference/reference-tables.js';
import { partReached } from '@/services/selection/pass-order.js';
import { hasView } from '@/services/selection/search-scope.js';
import type {
  AreaCheck,
  MissingRelease,
  Pass,
  ResolvedArea,
  SceneSource,
  SeenPass,
  ServedBy,
  SourceChoice,
  View,
} from '@/services/types.js';

/** Parts of a notice. The ones that do not apply are `undefined`. */
export type Fragments = (string | undefined)[];

/** Count attempted reads only. A file known to be missing has a conclusive answer. */
export function failedReadNotice(
  failed: readonly SeenPass[],
  side?: 'before' | 'after',
  disaster = false,
): string | undefined {
  if (!failed.length) return;
  const where = side ? ` for ${side}` : '';
  const what = disaster ? 'disaster ' : '';
  const limit = failed.filter((pass) => pass.uncertain === 'noaa_tile_limit').length;
  const count = failed.length - limit;
  return [
    count &&
      `${count} ${what}${count === 1 ? 'pass' : 'passes'}${where} could not be checked. Retry to include ${count === 1 ? 'it' : 'them'}.`,
    limit &&
      `${limit} NOAA ${limit === 1 ? 'flight' : 'flights'}${where} needed more than ${LIMITS.noaaTiles} tiles. Pass a smaller bbox.`,
  ]
    .filter(Boolean)
    .join(' ');
}

/** A catalog can return some flights even when a refresh fails. */
export function incompleteSearchNotice(
  failed: readonly SceneSource[] | undefined,
): string | undefined {
  if (!failed?.length) return;
  return `The search of ${listed(failed, 'conjunction')} was incomplete. Retry to check for more passes.`;
}

/** A picture this many times coarser than the sensor hides detail that a smaller area would show. */
const COARSE_TIMES = 4;

/** A picture smaller than this on its longest side shows little. */
const SMALL_PICTURE_PX = 100;

/** Takes the place of the advice to look at the covered part alone, for a check without `coversBbox`. */
export const SCATTERED_GAPS =
  'The gaps lie all over the area, so a smaller box does not avoid them.';

/** Says how to reach full detail when the picture is much coarser than the sensor. */
export function detailNotice({ height, pixelM, width }: Grid, nativeM: number): string | undefined {
  if (pixelM <= COARSE_TIMES * nativeM) return;
  const { maxPicturePx, minSideKm } = LIMITS;
  const sizes = `The source has ${roundPixelM(nativeM)} m pixels and this picture ${roundPixelM(pixelM)} m.`;
  const longestPx = Math.max(height, width);
  const longestM = longestPx * pixelM;
  const neededPx = Math.round(longestM / nativeM);
  // A box of the smallest side is up to 1 m larger once its edges are rounded.
  const isSmallest = longestM <= minSideKm * 1000 + 1;
  if (neededPx <= maxPicturePx || isSmallest) {
    return longestPx < maxPicturePx
      ? `${sizes} For full detail, raise size_px to ${Math.min(neededPx, maxPicturePx)}.`
      : undefined;
  }
  const sideKm = Math.max(minSideKm, (maxPicturePx * nativeM) / 1000);
  // Rounded down, so that the size named does reach full detail.
  const digits = 10 ** (1 - Math.floor(Math.log10(sideKm)));
  const fullKm = Math.floor(sideKm * digits + 1e-9) / digits;
  return `${sizes} For full detail, pass an area of ${fullKm} km or less with size_px ${maxPicturePx}.`;
}

/** Says that a square stands for a place too large for one picture, and how to see another part. */
export function cutPlaceNotice({ adjusted }: Pick<ResolvedArea, 'adjusted'>): string | undefined {
  return adjusted === 'cut_to_center'
    ? `The place is over ${LIMITS.maxSideKm} km on a side, so the result covers a ${LIMITS.cutPlaceSideKm} km square around its center alone. Name a town in it or pass a bbox for another part.`
    : undefined;
}

/** Data of the failure for a named pass without pixels on the grid of an area. An upload of one street is lost in the area of a city, so its own box is the way to see it. Empty for a pass whose outline runs over the whole area. */
export function reachedPartHint(pass: Pass, area: ResolvedArea): { recovery?: { hint: string } } {
  // A NOAA tile can be transparent throughout its intersection with the area.
  if (pass.source === 'noaa') return {};
  const part = partReached(pass, area);
  if (!part) return {};
  const hint = `The outline of this image reaches only a part of the area. Pass bbox as [${part.join(', ')}], without the other area fields, to see that part, or take another scene_id from imagery_find_scenes.`;
  return { recovery: { hint } };
}

/** Says that the sensor has few pixels over the area. A picture that is small because `size_px` asked for it gets no such line. */
export function smallNotice(
  { height, pixelM, width }: Grid,
  { nativeM, source }: Pick<Pass, 'nativeM' | 'source'>,
  sizePx: number,
): string | undefined {
  const longestPx = Math.max(width, height);
  if (longestPx >= SMALL_PICTURE_PX || longestPx >= sizePx) return;
  const across = Math.round((longestPx * pixelM) / nativeM);
  return `The area is only ${across} ${source} pixels across. Pass a larger area, or use a sharper source.`;
}

/** Says that cloud over the area is unknown, for a source that cloud can hide the ground of. A layer that leaves out a good part of the ground counts for none. */
export function unknownCloudNotice(
  { source }: Pick<Pass, 'source'>,
  { cloud }: AreaCheck,
): string | undefined {
  if (cloud !== undefined || !isCloudJudged(source)) return;
  // Most planet images do come with one.
  const lacks =
    source === 'planet'
      ? 'This planet image has no cloud layer for this area'
      : `${source} publishes no cloud layer`;
  return `${lacks}, so cloud over the area was not measured.`;
}

/** Says that the pixels of a pass came from the second service. */
export function copyNotice(servedBy: readonly (ServedBy | undefined)[]): string | undefined {
  return servedBy.includes('earth_search')
    ? 'Planetary Computer did not answer, so the same pass was read from the Earth Search copy.'
    : undefined;
}

/** Says from which day on a search holds every pass, when it stopped at the most records one search returns. */
export function cutSearchNotice(completeBackTo: string | undefined): string | undefined {
  return completeBackTo === undefined
    ? undefined
    : `The search stopped at ${LIMITS.searchRecords} records, so passes before ${completeBackTo} are missing. Pass a smaller area or an earlier date to reach them.`;
}

/** Cloud a pass was judged by, in words: counted over the area, or else the provider's figure. */
export function cloudInWords({ cloud }: AreaCheck, { sceneCloudPercent = 0 }: Pass): string {
  return cloud === undefined
    ? `${roundPercent(sceneCloudPercent)}% cloud by the provider's figure for the whole scene`
    : `${roundPercent(cloud)}% cloud over the area`;
}

/**
 * How to look through cloud, in values that work together with the `source` given.
 * @param lastDay Last day asked for, as YYYY-MM-DD. There is no advice for days before the first radar pass.
 */
export function radarAdvice(choice: SourceChoice, lastDay: string): string | undefined {
  if (lastDay.slice(0, 7) < (SOURCES['sentinel-1'].from ?? '')) return;
  return choice === 'auto'
    ? 'set view to radar to see through cloud'
    : 'set source to sentinel-1 and view to radar to see through cloud';
}

/** A sentence that offers every way that applies, or nothing when none does. */
export function adviceOf(ways: readonly (string | false | undefined)[]): string | undefined {
  const advice = listed(
    ways.filter((way) => typeof way === 'string'),
    'disjunction',
  );
  return advice ? `${advice.charAt(0).toUpperCase()}${advice.slice(1)}.` : undefined;
}

const LIST_FORMATS = {
  conjunction: new Intl.ListFormat('en', { type: 'conjunction' }),
  disjunction: new Intl.ListFormat('en', { type: 'disjunction' }),
} as const;

/** Names in a sentence, such as `vantor, maxar, and planet`. */
export function listed(names: readonly string[], type: 'conjunction' | 'disjunction'): string {
  return LIST_FORMATS[type].format(names);
}

/** Says which of the sources can't show a view, and what it has instead. Nothing when all of them can. */
export function viewProblem(sources: readonly SceneSource[], view: View): string | undefined {
  const blind = sources.find((source) => !hasView(source, view));
  return (
    blind && `${blind} has no ${view} view. It has ${listed(SOURCES[blind].views, 'conjunction')}.`
  );
}

/** True for a source whose cloud can be judged. A radar sees through cloud, and naip publishes no figure. */
export function isCloudJudged(source: SceneSource): boolean {
  return source !== 'sentinel-1' && source !== 'naip';
}

/** Most missing listed events named one by one in a notice. */
const NAMED_MISSING = 3;

/** Names listed disaster events whose imagery over an area is verified missing from the searched copy. */
export function missingReleasesNotice(missing: readonly MissingRelease[]): string | undefined {
  if (missing.length === 0) return;
  const shown = missing
    .slice(0, NAMED_MISSING)
    .map(({ catalogUrl, eventId }) => `${eventId} (${catalogUrl})`);
  const more = missing.length > NAMED_MISSING ? `, and ${missing.length - NAMED_MISSING} more` : '';
  const heading =
    missing.length === 1
      ? 'Listed event missing from the searched copy here'
      : 'Listed events missing from the searched copy here';
  return `${heading}: ${shown.join(', ')}${more}.`;
}

/** Scope a publisher miss to the archive searched. NOAA's own flights are independent of the OpenAerialMap copy. */
export function noReleaseNotice(sources: readonly SceneSource[], scope: string): string {
  const copied = sources.filter((source) => SOURCES[source].catalog === 'hot_openaerialmap');
  return [
    copied.length &&
      `The searched OpenAerialMap catalog holds no ${listed(copied, 'disjunction')} image ${scope}.`,
    sources.includes('noaa') && `The NOAA flight index lists no image ${scope}.`,
  ]
    .filter(Boolean)
    .join(' ');
}

/** Says that sources have no image of an area, and where they do have some. */
export function neverHereNotice(
  sources: readonly SceneSource[],
  missingReleases: readonly MissingRelease[] = [],
): string {
  const other = sources.filter((source) => !isPublisher(source));
  const publishers = sources.filter(isPublisher);
  const parts: string[] = [];
  if (other.length > 0) {
    const have = other.length === 1 ? 'has' : 'have';
    parts.push(
      `${listed(other, 'conjunction')} ${have} no image of this area at any date. ${coverageSentence(other)}`,
    );
  }
  if (publishers.length > 0) {
    const missing = missingReleasesNotice(missingReleases);
    parts.push(
      `${noReleaseNotice(publishers, 'of this area')} ${coverageSentence(publishers)}${missing ? ` ${missing}` : ''}`,
    );
  }
  return parts.join(' ');
}

function coverageSentence(sources: readonly SceneSource[]): string {
  const their = sources.length === 1 ? 'Its' : 'Their';
  const coverages = Map.groupBy(sources, (source) =>
    SOURCES[source].kind === 'regular' ? 'land and coast, not the poles' : SOURCES[source].coverage,
  );
  const covered = Array.from(coverages, ([coverage, names]) =>
    coverages.size === 1 ? coverage : `${coverage} (${names.join(', ')})`,
  );
  return `${their} coverage: ${covered.join('; ')}.`;
}

/** Says that the days searched lie outside the time a source has images of. */
export function outOfRangeNotice(
  sources: readonly SceneSource[],
  from: string | undefined,
  to: string,
): string | undefined {
  const spans = sources.flatMap((source) => {
    const { from: first = '', until = '9999', untilScope } = SOURCES[source];
    if (to.slice(0, 7) >= first && (from ?? '').slice(0, 7) <= until) return [];
    if (until === '9999') return [`${source} images run from ${first} on`];
    return [
      untilScope
        ? `${source} images in ${untilScope} run from ${first} to ${until}`
        : `${source} images run from ${first} to ${until}`,
    ];
  });
  return spans.length === sources.length
    ? `The days searched lie outside the archive: ${listed(spans, 'conjunction')}.`
    : undefined;
}
