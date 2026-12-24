/**
 * @fileoverview Outlines of catalog items: reading them from GeoJSON, across the 180° meridian too, and telling which ones touch an area and how much of it each supplies.
 * @module services/geo/footprint
 */

import { boxesMeet, roundBox, toBox, unwrapBox } from '@/services/geo/box.js';
import { EdgeIndex, isInBox, isInside } from '@/services/geo/ring-edges.js';
import type { Bbox, MultiPolygonRings, Position, ResolvedArea } from '@/services/types.js';

/** Longest side of a scene in kilometers, rounded up. It bounds how far an outline can run past the 180° meridian. */
const WIDEST_SCENE_KM = 300;
const KM_PER_DEGREE = 111.32;

/** Points per side of the lattice that shares of an area are counted on. */
const LATTICE_SIDE = 16;

/**
 * Boxes to search for an area, west below east.
 * Catalogs keep the outline of a scene across the 180° meridian in one piece that runs past 180 or past -180, whichever the publisher chose. A box within reach of the meridian is therefore searched in both forms.
 */
export function searchBoxes({ bbox }: ResolvedArea): Bbox[] {
  const [west, south, right, north] = unwrapBox(bbox);
  const farthest = Math.max(Math.abs(south), Math.abs(north));
  const reach = WIDEST_SCENE_KM / (KM_PER_DEGREE * Math.cos((farthest * Math.PI) / 180));
  const boxes: Bbox[] = [[west, south, right, north]];
  if (right + reach > 180) boxes.push([west - 360, south, right - 360, north]);
  if (west - reach < -180) boxes.push([west + 360, south, right + 360, north]);
  return boxes;
}

/** Rings of a GeoJSON polygon or multipolygon in one frame of longitudes, or `undefined` when it holds none. */
export function footprintOf(coordinates: readonly unknown[]): MultiPolygonRings | undefined {
  const rings = ringsIn(coordinates).map(unwrapRing);
  const first = rings[0];
  if (!first) return;
  const middle = middleOf([first]);
  return rings.map((ring) => shiftRing(ring, turnsTo(middle, middleOf([ring]))));
}

/** The ring of a box. */
export function ringOfBox(bbox: Bbox): Position[] {
  const [west, south, right, north] = unwrapBox(bbox);
  return [
    [west, south],
    [right, south],
    [right, north],
    [west, north],
    [west, south],
  ];
}

/** A box as the coordinates of a GeoJSON polygon, with six decimals. */
export function boxPolygon(box: Bbox): Position[][] {
  return [ringOfBox(roundBox(box))];
}

/** Outline of a catalog item: its geometry, else the ring of its box. `undefined` when it has neither. */
export function outlineOf({
  bbox,
  geometry,
}: {
  bbox?: Bbox | undefined;
  geometry?: { coordinates: readonly unknown[] } | undefined;
}): MultiPolygonRings | undefined {
  return footprintOf(geometry?.coordinates ?? []) ?? (bbox && [ringOfBox(bbox)]);
}

/** Box of a record, with west above east across the 180° meridian. The outline decides when the catalog's box is missing or spans the globe, as it does for scenes cut at the meridian. */
export function boxOf(footprint: MultiPolygonRings, given: Bbox | undefined): Bbox {
  const [west, south, east, north] =
    given && given[2] - given[0] <= 180 ? given : extentOf(footprint);
  return [wrap(west), south, wrap(east), north];
}

/** Returns a test that tells whether an outline touches an area, its edge included. */
export function touchesArea(
  area: Pick<ResolvedArea, 'bbox' | 'geometry'>,
): (footprint: MultiPolygonRings) => boolean {
  const target = area.geometry ?? [ringOfBox(area.bbox)];
  const extent = extentOf(target);
  const middle = middleOf(target);
  const starts = startsOf(target);
  const edges = new EdgeIndex(target, extent);
  return (footprint) => {
    const outline = alignTo(middle, footprint);
    const around = extentOf(outline);
    if (!boxesMeet(extent, around)) return false;
    // Without a crossing of edges a ring lies wholly inside or outside the other outline, so one corner of it settles the question.
    return (
      starts.some((start) => isInBox(start, around) && isInside(start, outline)) ||
      startsOf(outline).some((start) => edges.holds(start)) ||
      edges.meets(outline)
    );
  };
}

/**
 * Share of an area each outline supplies when they are laid down in this order and the first one wins, from 0 to 1.
 * Counted on a lattice of points, which is enough to weigh one figure against another.
 */
export function suppliedShares(
  footprints: readonly MultiPolygonRings[],
  area: ResolvedArea,
): number[] {
  const [west, , east] = unwrapBox(area.bbox);
  const outlines = footprints.map((footprint) => {
    const rings = alignTo((west + east) / 2, footprint);
    return { around: extentOf(rings), rings };
  });
  const counts = outlines.map(() => 0);
  const points = pointsIn(area);
  for (const point of points) {
    const supplier = outlines.findIndex(
      ({ around, rings }) => isInBox(point, around) && isInside(point, rings),
    );
    if (supplier >= 0) counts[supplier] = (counts[supplier] ?? 0) + 1;
  }
  return counts.map((count) => (points.length === 0 ? 0 : count / points.length));
}

/** Box around the ground in the box of an area that some outlines reach. `undefined` when they no more than touch its edge. */
export function boxReached(
  footprints: readonly MultiPolygonRings[],
  { bbox }: Pick<ResolvedArea, 'bbox'>,
): Bbox | undefined {
  const box = unwrapBox(bbox);
  const middle = (box[0] + box[2]) / 2;
  const reached = footprints
    .flatMap((rings) => alignTo(middle, rings))
    .map((ring) => cutToBox(ring, box));
  const [left, bottom, right, top] = roundBox(extentOf(reached));
  return left < right && bottom < top ? toBox(left, bottom, right, top) : undefined;
}

/** The corners of what a box with west below east holds of a ring, by cutting along one side after the other. The edge of a scene runs aslant, so the box around the whole ring says little about where it meets another. */
function cutToBox(ring: readonly Position[], [west, south, east, north]: Bbox) {
  const sides = [
    { axis: 0, limit: west, inward: 1 },
    { axis: 0, limit: east, inward: -1 },
    { axis: 1, limit: south, inward: 1 },
    { axis: 1, limit: north, inward: -1 },
  ] as const;
  return sides.reduce((corners, { axis, inward, limit }) => {
    const isKept = (corner: Position) => inward * (corner[axis] - limit) >= 0;
    return corners.flatMap((to, index): Position[] => {
      const from = corners.at(index - 1) ?? to;
      const own = isKept(to) ? [to] : [];
      if (isKept(from) === isKept(to)) return own;
      const share = (limit - from[axis]) / (to[axis] - from[axis]);
      const crossing: Position = [
        from[0] + share * (to[0] - from[0]),
        from[1] + share * (to[1] - from[1]),
      ];
      return [crossing, ...own];
    });
  }, ring);
}

/** Points of the lattice inside each area. They are the same for every pass over it. */
const LATTICES = new WeakMap<ResolvedArea, readonly Position[]>();

function pointsIn(area: ResolvedArea): readonly Position[] {
  const known = LATTICES.get(area);
  if (known) return known;
  const [west, south, east, north] = unwrapBox(area.bbox);
  const lattice = Array.from({ length: LATTICE_SIDE ** 2 }, (_, index): Position => {
    const column = index % LATTICE_SIDE;
    const row = Math.floor(index / LATTICE_SIDE);
    return [
      west + ((column + 0.5) / LATTICE_SIDE) * (east - west),
      south + ((row + 0.5) / LATTICE_SIDE) * (north - south),
    ];
  });
  const points = area.geometry ? lattice.filter(insideOf(area.geometry)) : lattice;
  LATTICES.set(area, points);
  return points;
}

/** Returns a test that tells whether a point lies inside a geometry, in whichever turn of the globe either is written. */
function insideOf(geometry: MultiPolygonRings): (point: Position) => boolean {
  const middle = middleOf(geometry);
  const byTurns = new Map<number, EdgeIndex>();
  return (point) => {
    const turns = turnsTo(point[0], middle);
    let edges = byTurns.get(turns);
    if (!edges) {
      const rings = geometry.map((ring) => shiftRing(ring, turns));
      edges = new EdgeIndex(rings, extentOf(rings));
      byTurns.set(turns, edges);
    }
    return edges.holds(point);
  };
}

/** Every array of positions, however deep it lies. Polygons and multipolygons differ only in depth. */
function ringsIn(node: readonly unknown[]): Position[][] {
  const positions = node.map(positionOf);
  if (positions.length > 2 && positions.every((position) => position !== undefined)) {
    return [positions];
  }
  return node.flatMap((child) => (Array.isArray(child) ? ringsIn(child) : []));
}

function positionOf(value: unknown): Position | undefined {
  if (!Array.isArray(value)) return;
  const [longitude, latitude]: unknown[] = value;
  return typeof longitude === 'number' && typeof latitude === 'number'
    ? [longitude, latitude]
    : undefined;
}

/** Removes the jump of 360 degrees from a ring that crosses the 180° meridian: a step of more than half the globe between two positions is a crossing. */
export function unwrapRing(ring: readonly Position[]): Position[] {
  let offset = 0;
  let previous = ring[0]?.[0] ?? 0;
  return ring.map(([longitude, latitude]) => {
    if (longitude - previous > 180) offset -= 360;
    else if (previous - longitude > 180) offset += 360;
    previous = longitude;
    return [longitude + offset, latitude];
  });
}

/** The outline in the turn of the globe that lies nearest a longitude. */
function alignTo(longitude: number, rings: MultiPolygonRings): MultiPolygonRings {
  const turns = turnsTo(longitude, middleOf(rings));
  return turns === 0 ? rings : rings.map((ring) => shiftRing(ring, turns));
}

function shiftRing(ring: readonly Position[], turns: number): readonly Position[] {
  return turns === 0
    ? ring
    : ring.map(([longitude, latitude]) => [longitude + turns * 360, latitude]);
}

/** Whole turns that bring a longitude nearest another. */
function turnsTo(target: number, longitude: number): number {
  return Math.round((target - longitude) / 360);
}

function middleOf(rings: MultiPolygonRings): number {
  const [west, , east] = extentOf(rings);
  return (west + east) / 2;
}

function extentOf(rings: MultiPolygonRings): Bbox {
  let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const ring of rings) {
    for (const [longitude, latitude] of ring) {
      west = Math.min(west, longitude);
      east = Math.max(east, longitude);
      south = Math.min(south, latitude);
      north = Math.max(north, latitude);
    }
  }
  return [west, south, east, north];
}

/** The first corner of every ring. */
function startsOf(rings: MultiPolygonRings): Position[] {
  return rings.flatMap(([start]) => (start ? [start] : []));
}

function wrap(longitude: number): number {
  if (longitude > 180) return longitude - 360;
  return longitude < -180 ? longitude + 360 : longitude;
}
