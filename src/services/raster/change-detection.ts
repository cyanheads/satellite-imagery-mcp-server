/**
 * @fileoverview Change between two optical images. Every function takes the ground to leave out as exclusion codes: 0 for ground measured on both dates, else the position in `EXCLUSION_REASONS` plus 1.
 * @module services/raster/change-detection
 */

import { indexAt, LIMIT_SLACK } from '@/services/raster/indices.js';
import { CHANGE_CLASSES, THRESHOLDS } from '@/services/reference/reference-tables.js';
import type { BandPair, ChangeKind, ChangeResult } from '@/services/types.js';

/**
 * Burn classes from the drop in burn ratio, by `THRESHOLDS.burnBreaks`.
 * @param before Near infrared as `a` and shortwave infrared 2 as `b`.
 * @param after The same bands on the later date.
 * @param excluded Exclusion codes. Returned unchanged as `excluded`; pixels with a code get class 0.
 */
export function burnedArea(before: BandPair, after: BandPair, excluded: Uint8Array): ChangeResult {
  const [low, moderateLow, moderateHigh, high] = THRESHOLDS.burnBreaks;
  // The breaks are in the order of the classes, so the class is the number of breaks passed.
  return classify('burned_area', excluded, (pixel) => {
    const drop = indexAt(before, pixel) - indexAt(after, pixel);
    if (drop > high + LIMIT_SLACK) return 4;
    if (drop > moderateHigh + LIMIT_SLACK) return 3;
    if (drop > moderateLow + LIMIT_SLACK) return 2;
    return drop >= low - LIMIT_SLACK ? 1 : 0;
  });
}

/**
 * Loss and gain of green cover, by `THRESHOLDS.vegetationChange`.
 * @param before Near infrared as `a` and red as `b`.
 * @param after The same bands on the later date.
 * @param excluded As for `burnedArea`.
 */
export function vegetationChange(
  before: BandPair,
  after: BandPair,
  excluded: Uint8Array,
): ChangeResult {
  const loss = classCode('vegetation', 'loss');
  const gain = classCode('vegetation', 'gain');
  const least = THRESHOLDS.vegetationChange - LIMIT_SLACK;
  return classify('vegetation', excluded, (pixel) => {
    const rise = indexAt(after, pixel) - indexAt(before, pixel);
    if (rise <= -least) return loss;
    return rise >= least ? gain : 0;
  });
}

/**
 * Water gained, lost, and present on both dates.
 * @param before 1 for the pixels of open water, else 0.
 * @param after The same on the later date.
 * @param excluded As for `burnedArea`.
 */
export function waterChange(
  before: Uint8Array,
  after: Uint8Array,
  excluded: Uint8Array,
): ChangeResult {
  const gained = classCode('open_water', 'gained');
  const lost = classCode('open_water', 'lost');
  const both = classCode('open_water', 'both');
  return classify('open_water', excluded, (pixel) => {
    if (after[pixel] === 1) return before[pixel] === 1 ? both : gained;
    return before[pixel] === 1 ? lost : 0;
  });
}

/** Classes of the ground that was measured on both dates. */
function classify(
  kind: ChangeKind,
  excluded: Uint8Array,
  classOf: (pixel: number) => number,
): ChangeResult {
  const classes = new Uint8Array(excluded.length);
  for (let pixel = 0; pixel < classes.length; pixel++) {
    if (excluded[pixel] === 0) classes[pixel] = classOf(pixel);
  }
  return { kind, classes, excluded };
}

/** Code of a class in `ChangeResult.classes`. */
function classCode(kind: ChangeKind, key: string): number {
  return CHANGE_CLASSES[kind].findIndex((changeClass) => changeClass.key === key) + 1;
}
