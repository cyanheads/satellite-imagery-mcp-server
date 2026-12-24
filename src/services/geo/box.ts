/**
 * @fileoverview Arithmetic on boxes of longitude and latitude: the one form a box has, the 180° meridian, and whether two boxes meet.
 * @module services/geo/box
 */

import type { Bbox } from '@/services/types.js';

/** Six decimals, the precision of every box in results and upstream requests. Adding 0 turns a negative zero into zero. */
export function roundDegrees(degrees: number): number {
  return Number(degrees.toFixed(6)) + 0;
}

/** A box with six decimals. */
export function roundBox([west, south, east, north]: Bbox): Bbox {
  return [roundDegrees(west), roundDegrees(south), roundDegrees(east), roundDegrees(north)];
}

/** The east edge as a longitude not less than the west one, running past 180 when the box crosses the meridian. */
export function unwrappedEast(west: number, east: number): number {
  return east < west ? east + 360 : east;
}

/** The box with its east side past 180 instead of west above east. */
export function unwrapBox([west, south, east, north]: Bbox): Bbox {
  return [west, south, unwrappedEast(west, east), north];
}

/** The same longitude from -180 to below 180. */
export function turned(longitude: number): number {
  return longitude - 360 * Math.round(longitude / 360);
}

/**
 * The form every box has: six decimals, longitudes from -180 to 180, and west greater than east only when the box crosses the 180° meridian.
 * @param east Not less than `west`: it runs on past 180.
 */
export function toBox(west: number, south: number, east: number, north: number): Bbox {
  if (east - west >= 360) return roundBox([-180, south, 180, north]);
  const [from, bottom, to, top] = roundBox([turned(west), south, turned(east), north]);
  // Rounding can put both edges of a narrow box on the meridian, one from each side.
  if (from === to || (from === 180 && to === -180)) return [from, bottom, from, top];
  // An edge on the meridian itself takes the sign of the side the box lies on.
  return [from === 180 ? -180 : from, bottom, to === -180 ? 180 : to, top];
}

/** True when two boxes share ground or touch. Both have west below east, in one turn of the globe. */
export function boxesMeet(a: Bbox, b: Bbox): boolean {
  return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
}
