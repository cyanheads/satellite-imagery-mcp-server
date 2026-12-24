/**
 * @fileoverview Outlines of catalog items: reading them from GeoJSON, across the 180° meridian too, and telling which ones touch an area and how much of it each supplies.
 * @module services/geo/footprint
 */

import { boxesMeet, roundBox, unwrapBox } from '@/services/geo/box.js';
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
  const middle = middleOf(target);
  const extent = extentOf(target);
  return (footprint) => {
    const outline = alignTo(middle, footprint);
    return boxesMeet(extent, extentOf(outline)) && polygonsMeet(outline, target);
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
  const [west, south, east, north] = unwrapBox(area.bbox);
  const outlines = footprints.map((footprint) => alignTo((west + east) / 2, footprint));
  const counts = outlines.map(() => 0);
  let points = 0;
  for (let row = 0; row < LATTICE_SIDE; row++) {
    for (let column = 0; column < LATTICE_SIDE; column++) {
      const point: Position = [
        west + ((column + 0.5) / LATTICE_SIDE) * (east - west),
        south + ((row + 0.5) / LATTICE_SIDE) * (north - south),
      ];
      if (area.geometry && !isInside(point, alignTo(point[0], area.geometry))) continue;
      points++;
      const supplier = outlines.findIndex((outline) => isInside(point, outline));
      if (supplier >= 0) counts[supplier] = (counts[supplier] ?? 0) + 1;
    }
  }
  return counts.map((count) => (points === 0 ? 0 : count / points));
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

/** Without a crossing of edges a ring lies wholly inside or outside the other polygon, so one vertex of it settles the question. */
function polygonsMeet(a: MultiPolygonRings, b: MultiPolygonRings): boolean {
  const startsInside = (rings: MultiPolygonRings, other: MultiPolygonRings) =>
    rings.some(([start]) => start !== undefined && isInside(start, other));
  return startsInside(b, a) || startsInside(a, b) || edgesMeet(a, b);
}

/** Even-odd rule over all rings. */
function isInside([x, y]: Position, rings: MultiPolygonRings): boolean {
  let inside = false;
  for (const ring of rings) {
    let from = ring.at(-1);
    for (const to of ring) {
      if (from && from[1] > y !== to[1] > y) {
        const crossing = from[0] + ((y - from[1]) / (to[1] - from[1])) * (to[0] - from[0]);
        if (crossing > x) inside = !inside;
      }
      from = to;
    }
  }
  return inside;
}

function edgesMeet(a: MultiPolygonRings, b: MultiPolygonRings): boolean {
  return a.some((ring) =>
    ring.some((end, index) => {
      const start = ring[index - 1];
      return start !== undefined && b.some((other) => edgeMeetsRing(start, end, other));
    }),
  );
}

function edgeMeetsRing(start: Position, end: Position, ring: readonly Position[]): boolean {
  return ring.some((to, index) => {
    const from = ring[index - 1];
    return from !== undefined && segmentsMeet(start, end, from, to);
  });
}

/** Touching counts, so that an area equal to an outline still meets it. */
function segmentsMeet(a: Position, b: Position, c: Position, d: Position): boolean {
  return (
    Math.max(a[0], b[0]) >= Math.min(c[0], d[0]) &&
    Math.max(c[0], d[0]) >= Math.min(a[0], b[0]) &&
    Math.max(a[1], b[1]) >= Math.min(c[1], d[1]) &&
    Math.max(c[1], d[1]) >= Math.min(a[1], b[1]) &&
    sideOf(a, b, c) * sideOf(a, b, d) <= 0 &&
    sideOf(c, d, a) * sideOf(c, d, b) <= 0
  );
}

/** Positive when a point lies left of the line from `a` to `b`, negative when it lies right. */
function sideOf(a: Position, b: Position, point: Position): number {
  return (b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0]);
}

function wrap(longitude: number): number {
  if (longitude > 180) return longitude - 360;
  return longitude < -180 ? longitude + 360 : longitude;
}
