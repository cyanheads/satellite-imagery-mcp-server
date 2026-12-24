/**
 * @fileoverview Outlines made for a test, and the plainest way to tell whether two of them meet.
 * @module tests/helpers/outlines
 */

import type { MultiPolygonRings, Position } from '@/services/types.js';

/** A closed ring around a center whose corners lie at random distances from it, up to `reach` degrees. It never crosses itself. */
export function wavyRing(
  random: () => number,
  [longitude, latitude]: Position,
  reach: number,
  corners: number,
): Position[] {
  const ring = Array.from({ length: corners }, (_, index): Position => {
    const angle = (2 * Math.PI * index) / corners;
    const distance = reach * (0.5 + random() / 2);
    return [longitude + distance * Math.cos(angle), latitude + distance * Math.sin(angle)];
  });
  return ring[0] ? [...ring, ring[0]] : ring;
}

/** A ring that counts how often one of its numbers is read. */
export function countingReads(ring: readonly Position[]): {
  reads: () => number;
  ring: Position[];
} {
  let reads = 0;
  const counted = ring.map(
    (position) =>
      new Proxy(position, {
        get: (target, key) => {
          if (key === '0' || key === '1') reads++;
          return Reflect.get(target, key);
        },
      }),
  );
  return { reads: () => reads, ring: counted };
}

/** Whether two outlines share ground or touch in any turn of the globe, by comparing every edge of one with every edge of the other. */
export function meetSomewhere(a: MultiPolygonRings, b: MultiPolygonRings): boolean {
  return [-360, 0, 360].some((turn) => {
    const turned = b.map((ring) => ring.map(([x, y]): Position => [x + turn, y]));
    const edges = edgesOf(a);
    const others = edgesOf(turned);
    return (
      edges.some((edge) => others.some((other) => segmentsMeet(edge, other))) ||
      a.some(([corner]) => corner && holds(others, corner)) ||
      turned.some(([corner]) => corner && holds(edges, corner))
    );
  });
}

type Edge = readonly [Position, Position];

function edgesOf(rings: MultiPolygonRings): Edge[] {
  return rings.flatMap((ring) =>
    ring.flatMap((to, index): Edge[] => {
      const from = ring[index - 1];
      return from ? [[from, to]] : [];
    }),
  );
}

/** Counts the edges east of a point. An odd number means that it lies inside. */
function holds(edges: readonly Edge[], [x, y]: Position): boolean {
  const east = edges.filter(([[x1, y1], [x2, y2]]) => {
    if (y1 > y === y2 > y) return false;
    return x1 + ((y - y1) * (x2 - x1)) / (y2 - y1) > x;
  });
  return east.length % 2 === 1;
}

/** Two lines meet when each has the ends of the other on both of its sides, and their boxes meet. */
function segmentsMeet([a, b]: Edge, [c, d]: Edge): boolean {
  const side = (from: Position, to: Position, [x, y]: Position) =>
    Math.sign((to[0] - from[0]) * (y - from[1]) - (to[1] - from[1]) * (x - from[0]));
  const apart = ([0, 1] as const).some(
    (axis) =>
      Math.max(a[axis], b[axis]) < Math.min(c[axis], d[axis]) ||
      Math.max(c[axis], d[axis]) < Math.min(a[axis], b[axis]),
  );
  return !apart && side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0;
}
