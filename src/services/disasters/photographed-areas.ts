/**
 * @fileoverview The boxes of an event's images joined into the areas that were photographed, each small enough to pass to a tool.
 * @module services/disasters/photographed-areas
 */

import { boxesMeet, roundBox, toBox, unwrappedEast } from '@/services/geo/box.js';
import { boxAreaKm2, boxSidesKm } from '@/services/geo/grid.js';
import { LIMITS } from '@/services/reference/reference-tables.js';
import type { Bbox } from '@/services/types.js';

/**
 * The boxes with overlapping ones joined, largest first. Every side fits the largest area a tool accepts: a longer box is cut, and two are joined only when the box around both still fits.
 * Boxes too long for an image are left out before that, and so are the last ones of an event that would be cut into more than `LIMITS.eventParts`.
 */
export function photographedAreas(boxes: readonly Bbox[]): { areas: Bbox[]; leftOut: number } {
  const footprints = boxes.filter((box) => fits(box, LIMITS.eventBoxKm));
  const [reference] = footprints;
  if (!reference) return { areas: [], leftOut: boxes.length };
  const waiting: Bbox[] = [];
  let used = 0;
  for (const box of footprints) {
    // Next to the 180° meridian all longitudes run on from the first box, so that boxes on its two sides can be joined.
    const parts = cutToFit(unwrapped(box, reference[0]));
    if (waiting.length + parts.length > LIMITS.eventParts) break;
    waiting.push(...parts);
    used++;
  }

  waiting.sort(largestFirst);
  const joined: Bbox[] = [];
  for (let next = waiting.shift(); next; next = waiting.shift()) {
    const box = next;
    // Touching edges count as overlap.
    const at = joined.findIndex((other) => boxesMeet(other, box) && fits(around(other, box)));
    const [partner] = at < 0 ? [] : joined.splice(at, 1);
    // The joined box can overlap one that was too far from both.
    if (partner) waiting.unshift(around(partner, box));
    else joined.push(box);
  }
  return {
    areas: joined.sort(largestFirst).map((box) => toBox(...box)),
    leftOut: boxes.length - used,
  };
}

/** The box in equal parts, along each side that is too long. */
function cutToFit(box: Bbox): Bbox[] {
  if (fits(box)) return [box];
  const [west, south, east, north] = box;
  const { heightKm, widthKm } = boxSidesKm(box);
  const parts = Math.ceil(Math.max(heightKm, widthKm) / LIMITS.maxSideKm);
  return Array.from({ length: parts }, (_, index): Bbox => {
    const [from, to] = [index / parts, (index + 1) / parts];
    return widthKm > heightKm
      ? roundBox([west + from * (east - west), south, west + to * (east - west), north])
      : roundBox([west, south + from * (north - south), east, south + to * (north - south)]);
    // A part nearer to the equator is wider than the whole was at its middle.
  }).flatMap(cutToFit);
}

function fits(box: Bbox, maxKm: number = LIMITS.maxSideKm): boolean {
  const { heightKm, widthKm } = boxSidesKm(box);
  return Math.max(heightKm, widthKm) <= maxKm;
}

function around(a: Bbox, b: Bbox): Bbox {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

function largestFirst(a: Bbox, b: Bbox): number {
  return boxAreaKm2(b) - boxAreaKm2(a);
}

/** The box with east above west, in the turn of the globe where its west edge is nearest to a longitude. */
function unwrapped([west, south, east, north]: Bbox, longitude: number): Bbox {
  const turn = 360 * Math.round((longitude - west) / 360);
  return roundBox([west + turn, south, unwrappedEast(west, east) + turn, north]);
}
