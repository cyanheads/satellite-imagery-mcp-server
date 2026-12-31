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

import { utmForward } from '@/services/earth-search/utm.js';
import type { Bbox } from '@/services/types.js';
import { catalogOf, type Item } from './catalog.js';
import { cogFile, openFile } from './cog.js';
import type { FakeNetwork, Reply } from './fake-network.js';

export const IMPACT = 'api.impactobservatory.com/stac-aws/search';
export const MAP_FILES = 'io-10m-annual-lulc.s3.us-west-2.amazonaws.com/*';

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
    collection: 'io-10m-annual-lulc',
    assets: {
      supercell: {
        href: `https://${year < 2023 ? 's3.us-west-2.amazonaws.com/io-10m-annual-lulc' : MAP_FILES.slice(0, -2)}/${zone}_${year}.tif`,
      },
    },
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
  bbox: Bbox = SHORE,
): void {
  const maps = new Map(Object.entries(years));
  network.on(IMPACT, catalogOf([...maps.keys()].map((year) => mapTile('30S', Number(year)))));
  for (const [year, map] of maps) {
    network.on(
      `${MAP_FILES.slice(0, -1)}30S_${year}.tif`,
      typeof map === 'function' ? map : mapFile(bbox, 30, (along) => codeAt(map, 100 * along) ?? 0),
    );
  }
}

/** The files opened so far. */
export function mapsAsked(network: FakeNetwork) {
  return network
    .sentTo(MAP_FILES)
    .filter((r) => r.headers.get('Range')?.startsWith('bytes=0-'))
    .map(({ url }) => url.pathname.slice(1, -4).replaceAll('_', '-'));
}

/** Paint a small UTM square by fraction across and down a box using a local tangent plane. */
export function mapFile(
  [west, south, east, north]: Bbox,
  zone: number,
  paint: (along: number, down: number) => number,
): Reply {
  const projection = { number: zone, south: south < 0 };
  const [x, y] = utmForward(west, north, projection);
  const [right, bottom] = utmForward(east, north, projection);
  const [lowerX, lowerY] = utmForward(west, south, projection);
  const dx = right - x,
    dy = bottom - y,
    hx = lowerX - x,
    hy = lowerY - y;
  const determinant = dx * hy - hx * dy;
  const pixelM = Math.max(Math.abs(dx), Math.abs(hy)) / 960;
  const origin = [x + (dx + hx) * 0.5 - 640 * pixelM, y + (dy + hy) * 0.5 + 640 * pixelM] as const;
  const sizePx = 1280;
  return openFile(
    cogFile({
      origin,
      epsg: (south < 0 ? 32700 : 32600) + zone,
      bits: 8,
      tilePx: 256,
      sizePx,
      pixelM,
      value(col, row) {
        const eastM = origin[0] + (col + 0.5) * pixelM - x,
          northM = origin[1] - (row + 0.5) * pixelM - y;
        return paint(
          (eastM * hy - northM * hx) / determinant,
          (northM * dx - eastM * dy) / determinant,
        );
      },
    }),
  );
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
