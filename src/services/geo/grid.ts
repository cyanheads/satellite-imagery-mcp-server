/**
 * @fileoverview Lengths and areas on the WGS84 ellipsoid, and the pixel grids that pictures, measurements, and checks are read on.
 * @module services/geo/grid
 */

import { maskOfRings } from '@/services/geo/polygon-mask.js';
import { LIMITS } from '@/services/reference/reference-tables.js';
import type { Bbox, Position, ResolvedArea } from '@/services/types.js';

/** The columns of a grid that one part of the area fills. */
export interface GridPart {
  bbox: Bbox;
  /** First column, counted from 0. */
  column: number;
  /** Columns filled. The height is the grid's own. */
  width: number;
}

/**
 * A grid of equal steps in longitude and latitude over an area, in rows from north to south.
 * An area across the 180° meridian has two parts side by side, west part first.
 */
export interface Grid {
  bbox: Bbox;
  height: number;
  parts: readonly GridPart[];
  /** Ground size of one pixel in meters, along the longest side. */
  pixelM: number;
  width: number;
}

/** Where the cells of a grid lie on the ground, in meters. */
export interface CellSpacing {
  /** Distance of each row's center from the north edge. */
  readonly southM: Float64Array;
  /** Width of a cell in each row. */
  readonly widthM: Float64Array;
}

/** The WGS84 ellipsoid. */
export const EQUATOR_RADIUS_M = 6_378_137;
export const FLATTENING = 1 / 298.257223563;
/** First eccentricity squared, and the eccentricity. */
const E2 = FLATTENING * (2 - FLATTENING);
const E = Math.sqrt(E2);
/** Half the square of the polar radius. */
const HALF_B2 = (EQUATOR_RADIUS_M ** 2 * (1 - E2)) / 2;
export const RADIANS = Math.PI / 180;

/** Size of the box in kilometers: east to west at its middle latitude, and north to south along the meridian. */
export function boxSidesKm(bbox: Bbox): { heightKm: number; widthKm: number } {
  const [, south, , north] = bbox;
  const middle = (south + north) / 2;
  const sine = Math.sin(middle * RADIANS);
  const primeVertical = EQUATOR_RADIUS_M / Math.sqrt(1 - E2 * sine * sine);
  const parallelRadius = primeVertical * Math.cos(middle * RADIANS);
  // Simpson's rule over the meridian arc, exact to a millimeter for a box of 110 km.
  const meanMeridianRadius =
    (meridianRadius(south) + 4 * meridianRadius(middle) + meridianRadius(north)) / 6;
  return {
    widthKm: (parallelRadius * widthDegrees(bbox) * RADIANS) / 1000,
    heightKm: (meanMeridianRadius * (north - south) * RADIANS) / 1000,
  };
}

/** Area of the box on the ellipsoid in square kilometers. */
export function boxAreaKm2(bbox: Bbox): number {
  const [, south, , north] = bbox;
  return cellAreaM2(south, north, widthDegrees(bbox)) / 1e6;
}

/** Area inside one closed ring on the ellipsoid in square kilometers, whichever way the ring runs. Its edges are straight in longitude and latitude. */
export function ringAreaKm2(ring: readonly Position[]): number {
  let sum = 0;
  let from = ring[0];
  for (const to of ring.slice(1)) {
    if (from) {
      const middle = authalic((from[1] + to[1]) / 2);
      sum += ((to[0] - from[0]) * (authalic(from[1]) + 4 * middle + authalic(to[1]))) / 6;
    }
    from = to;
  }
  return (Math.abs(sum) * RADIANS * HALF_B2) / 1e6;
}

/** Grid of a picture: `sizePx` on the longest side, or fewer when that would make pixels finer than half the sensor's. */
export function pictureGrid(area: ResolvedArea, sizePx: number, nativeM: number): Grid {
  return gridOf(area, sizePx, nativeM * LIMITS.finestPictureShare);
}

/** Grid of a measurement: the sensor's own pixel size, or coarser so that the longest side stays within the cap. */
export function measureGrid(area: ResolvedArea, nativeM: number): Grid {
  return gridOf(area, LIMITS.measureGridPx, nativeM);
}

/** Grid that cover and cloud are counted on. It follows from the area alone, so checks of different passes compare. */
export function checkGrid(area: ResolvedArea): Grid {
  return gridOf(area, LIMITS.checkGridPx, 0);
}

/** Area of one cell of each row in square meters, from north to south. */
export function rowCellAreasM2(grid: Grid): Float64Array {
  const [, south, , north] = grid.bbox;
  const step = (north - south) / grid.height;
  const cellDegrees = widthDegrees(grid.bbox) / grid.width;
  return Float64Array.from({ length: grid.height }, (_, row) =>
    cellAreaM2(north - (row + 1) * step, north - row * step, cellDegrees),
  );
}

/** Where the rows and the cells of a grid lie on the ground. */
export function cellSpacing({ bbox, height, width }: Grid): CellSpacing {
  const [west, south, east, north] = bbox;
  const step = (north - south) / height;
  const southM = new Float64Array(height);
  const widthM = new Float64Array(height);
  let edgeM = 0;
  for (let row = 0; row < height; row++) {
    const top = north - row * step;
    const { heightKm, widthKm } = boxSidesKm([west, top - step, east, top]);
    southM[row] = edgeM + heightKm * 500;
    widthM[row] = (widthKm * 1000) / width;
    edgeM += heightKm * 1000;
  }
  return { southM, widthM };
}

/** 1 for every cell whose center lies inside the area's geometry, else 0. `undefined` when the area is its box. */
export function insideMask(grid: Grid, area: ResolvedArea): Uint8Array | undefined {
  return area.geometry && maskOfRings(grid, area.geometry);
}

/** The cells to count: `insideMask`, except that a geometry thinner than a cell can miss the center of every one, and then its box stands for it. */
export function insideOf(grid: Grid, area: ResolvedArea): Uint8Array | undefined {
  const inside = insideMask(grid, area);
  return inside?.includes(1) ? inside : undefined;
}

function gridOf(area: ResolvedArea, maxPx: number, finestM: number): Grid {
  const widthM = area.widthKm * 1000;
  const heightM = area.heightKm * 1000;
  const longestM = Math.max(widthM, heightM);
  const wantedM = Math.max(longestM / maxPx, finestM);
  const width = Math.max(area.parts.length, wholePixels(widthM, wantedM));
  const height = wholePixels(heightM, wantedM);
  return {
    width,
    height,
    bbox: area.bbox,
    parts: partsOf(area, width),
    pixelM: widthM >= heightM ? widthM / width : heightM / height,
  };
}

/** Pixels that fit a side without getting finer than wanted. The small allowance keeps an exact fit whole despite rounding. */
function wholePixels(sideM: number, pixelM: number): number {
  return Math.max(1, Math.floor(sideM / pixelM + 1e-3));
}

/** Shares the columns out by width in degrees. Every part gets at least one. */
function partsOf({ bbox, parts }: ResolvedArea, width: number): GridPart[] {
  const [west, east] = parts;
  if (!west || !east) return [{ bbox, column: 0, width }];
  const share = widthDegrees(west) / widthDegrees(bbox);
  const split = Math.min(width - 1, Math.max(1, Math.round(width * share)));
  return [
    { bbox: west, column: 0, width: split },
    { bbox: east, column: split, width: width - split },
  ];
}

function widthDegrees([west, , east]: Bbox): number {
  return east < west ? east - west + 360 : east - west;
}

/** Radius of curvature along the meridian in meters. */
function meridianRadius(latitude: number): number {
  const sine = Math.sin(latitude * RADIANS);
  return (EQUATOR_RADIUS_M * (1 - E2)) / (1 - E2 * sine * sine) ** 1.5;
}

/** Area between two latitudes over a span of longitude, in square meters. */
function cellAreaM2(south: number, north: number, degrees: number): number {
  return HALF_B2 * degrees * RADIANS * (authalic(north) - authalic(south));
}

/** Grows with latitude in proportion to the ellipsoid's area south of it. */
function authalic(latitude: number): number {
  const sine = Math.sin(latitude * RADIANS);
  return sine / (1 - E2 * sine * sine) + Math.log((1 + E * sine) / (1 - E * sine)) / (2 * E);
}
