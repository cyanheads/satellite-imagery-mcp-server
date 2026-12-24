/**
 * @fileoverview Areas built by hand, for code that takes one after it was resolved.
 * @module tests/helpers/areas
 */

import type { Bbox, ResolvedArea } from '@/services/types.js';

/**
 * An area from a box and the sizes a test wants it to have. The sizes are taken as they are: they need not fit the box.
 * A box across the 180° meridian gets its two parts.
 */
export function areaOf(
  bbox: Bbox,
  sizes: Pick<ResolvedArea, 'heightKm' | 'widthKm'>,
  facts: Partial<ResolvedArea> = {},
): ResolvedArea {
  const [west, south, east, north] = bbox;
  return {
    bbox,
    ...sizes,
    areaKm2: sizes.widthKm * sizes.heightKm,
    label: 'Test area',
    otherMatches: [],
    parts:
      west <= east
        ? [bbox]
        : [
            [west, south, 180, north],
            [-180, south, east, north],
          ],
    resolvedFrom: 'bbox',
    ...facts,
  };
}
