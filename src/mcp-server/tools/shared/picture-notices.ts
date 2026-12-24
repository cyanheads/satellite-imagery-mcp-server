/**
 * @fileoverview Parts of the notice about a pass and its picture that hold for one picture and for a pair alike.
 * @module mcp-server/tools/shared/picture-notices
 */

import { roundPercent, roundPixelM } from '@/mcp-server/tools/shared/outputs.js';
import type { Grid } from '@/services/geo/grid.js';
import { LIMITS, SOURCES } from '@/services/reference/reference-tables.js';
import { hasView } from '@/services/selection/search-scope.js';
import type {
  AreaCheck,
  Pass,
  ResolvedArea,
  SceneSource,
  ServedBy,
  SourceChoice,
  View,
} from '@/services/types.js';

/** Parts of a notice. The ones that do not apply are `undefined`. */
export type Fragments = (string | undefined)[];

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
    : `The search stopped at ${LIMITS.searchRecords} records, so passes before ${completeBackTo} are missing. Pass a smaller area or a later date to reach them.`;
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

/** Names in a sentence, such as `vantor, maxar, and planet`. */
export function listed(names: readonly string[], type: 'conjunction' | 'disjunction'): string {
  return new Intl.ListFormat('en', { type }).format(names);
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

/** Says that sources have no image of an area whatever the date, and where they do have some. No other date can help then. */
export function neverHereNotice(sources: readonly SceneSource[]): string {
  const [have, their] = sources.length === 1 ? ['has', 'Its'] : ['have', 'Their'];
  const coverages = Map.groupBy(sources, (source) =>
    SOURCES[source].kind === 'regular' ? 'land and coast, not the poles' : SOURCES[source].coverage,
  );
  const covered = Array.from(coverages, ([coverage, names]) =>
    coverages.size === 1 ? coverage : `${coverage} (${names.join(', ')})`,
  );
  return `${listed(sources, 'conjunction')} ${have} no image of this area at any date. ${their} coverage: ${covered.join('; ')}.`;
}

/** Says that the days searched lie outside the time a source has images of. */
export function outOfRangeNotice(
  sources: readonly SceneSource[],
  from: string | undefined,
  to: string,
): string | undefined {
  const spans = sources.flatMap((source) => {
    const { from: first = '', until = '9999' } = SOURCES[source];
    if (to.slice(0, 7) >= first && (from ?? '').slice(0, 7) <= until) return [];
    return [`${source} images run from ${first}${until === '9999' ? ' on' : ` to ${until}`}`];
  });
  return spans.length === sources.length
    ? `The days searched lie outside the archive: ${listed(spans, 'conjunction')}.`
    : undefined;
}
