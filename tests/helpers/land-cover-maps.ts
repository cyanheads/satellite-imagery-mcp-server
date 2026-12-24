/**
 * @fileoverview Annual land cover maps painted in strips from west to east, so that square kilometers can be worked out by hand.
 *
 * ```ts
 * serveMaps(network, {
 *   2017: [[CODE.water, 50], [CODE.crops, 50]],
 *   2020: status(503),
 *   2023: [[CODE.water, 40], [CODE.crops, 60]],
 * });
 * ```
 *
 * A year that is not named has no map.
 * @module tests/helpers/land-cover-maps
 */

import type { Bbox } from '@/services/types.js';
import { catalogOf, type Item, PLANETARY } from './catalog.js';
import type { FakeNetwork, Reply } from './fake-network.js';
import { type AskedCrop, cropIn, PLANETARY_CROPS, renderer } from './renderer.js';

/** A box on the shore of the Albufera, Spain: 4.00 km by 0.25 km, 400 by 25 cells of 10 m, 1.00 square kilometer. One percent of its length is 4 columns and 0.01 square kilometers. */
export const SHORE: Bbox = [-0.36, 39.34, -0.3136, 39.342252];

/** Values of the map files as Impact Observatory publishes them. */
export const CODE = {
  noData: 0,
  water: 1,
  trees: 2,
  floodedVegetation: 4,
  crops: 5,
  builtArea: 7,
  bareGround: 8,
  snowIce: 9,
  cloud: 10,
  rangeland: 11,
} as const;

/** Strips from the west edge of a box to its east edge. Ground east of the last one has no data. */
export type Strips = readonly (readonly [code: number, percent: number])[];

/** The recorded box of the map tile of zone 30S. */
const ZONE_30S = [-6.31955, 31.96459, 0.31955, 40.03866];

/** Item of one map tile, such as `30S-2020`. */
export function mapTile(zone: string, year: number, bbox: readonly number[] = ZONE_30S): Item {
  return {
    id: `${zone}-${year}`,
    collection: 'io-lulc-annual-v02',
    bbox: [...bbox],
    properties: {
      start_datetime: `${year}-01-01T00:00:00Z`,
      end_datetime: `${year + 1}-01-01T00:00:00Z`,
    },
  };
}

/** Serves one map per year, each painted over the box, or answered by a reply of its own. */
export function serveMaps(
  network: FakeNetwork,
  years: Readonly<Record<number, Strips | Reply>>,
  [west, , east]: Bbox = SHORE,
): void {
  const maps = new Map(Object.entries(years));
  network.on(PLANETARY, catalogOf([...maps.keys()].map((year) => mapTile('30S', Number(year)))));
  const brush = renderer(({ item }, longitude) => {
    const map = maps.get(yearOf(item));
    return typeof map === 'object'
      ? codeAt(map, (100 * (longitude - west)) / (east - west))
      : undefined;
  });
  network.on(PLANETARY_CROPS, (request) => {
    const map = maps.get(yearOf(cropIn(request).items[0]));
    return (typeof map === 'function' ? map : brush)(request);
  });
}

/** The crops asked for so far. */
export function mapsAsked(network: FakeNetwork): AskedCrop[] {
  return network.sentTo(PLANETARY_CROPS).map(cropIn);
}

function yearOf(item = ''): string {
  return item.slice(-4);
}

/** The code of a strip. The service sends no data as an empty cell. */
function codeAt(strips: Strips, percent: number): number | undefined {
  let edge = 0;
  for (const [code, width] of strips) {
    edge += width;
    if (percent < edge) return code || undefined;
  }
  return;
}
