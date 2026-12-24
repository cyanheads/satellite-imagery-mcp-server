/**
 * @fileoverview Reads the GeoJSON geometry of a tool input: checks it, closes and unwraps its rings, and measures the box and ground it covers.
 * @module services/geo/input-geometry
 */

import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { toBox, turned } from '@/services/geo/box.js';
import { unwrapRing } from '@/services/geo/footprint.js';
import { ringAreaKm2 } from '@/services/geo/grid.js';
import type { Bbox, GeometryInput, MultiPolygonRings, Position } from '@/services/types.js';

/** One square meter. A ring whose corners lie on one line encloses less. */
const SMALLEST_GEOMETRY_KM2 = 1e-6;

/** The error of an area given in a form that can't be used. */
export function invalidArea(message: string) {
  return validationError(message, { reason: 'invalid_area' });
}

/**
 * The closed and unwrapped rings of every polygon, outer ring first and then its holes. Checks the nesting, the number of positions as given, and each of them.
 * @throws `invalid_area`
 */
export function readPolygons(
  { coordinates, type }: GeometryInput,
  maxPositions: number,
): Position[][][] {
  const root = 'geometry.coordinates';
  const polygons =
    type === 'Polygon'
      ? [readRings(coordinates, root)]
      : readList(coordinates, root, 'polygon').map((polygon, index) =>
          readRings(polygon, `${root}[${index}]`),
        );
  const positions = polygons.flat().reduce((sum, ring) => sum + ring.length, 0);
  if (positions > maxPositions) {
    throw invalidArea(
      `geometry has ${positions} positions, and ${maxPositions} are allowed. Simplify it, or pass its bbox.`,
    );
  }
  return polygons.map((rings) => rings.map((ring) => unwrapRing(closed(ring))));
}

/**
 * Area of all polygons, holes taken out.
 * @throws `invalid_area` when they enclose no ground
 */
export function polygonsAreaKm2(polygons: readonly Position[][][]): number {
  const areaKm2 = polygons
    .flatMap((rings) => rings.map((ring, index) => ringAreaKm2(ring) * (index === 0 ? 1 : -1)))
    .reduce((sum, part) => sum + part, 0);
  if (areaKm2 < SMALLEST_GEOMETRY_KM2) throw invalidArea('geometry encloses no ground.');
  return areaKm2;
}

/** The narrowest box around the rings. It is what the widest gap between them leaves, so polygons cut at the 180° meridian give one box across it. */
export function boxOfRings(rings: MultiPolygonRings): Bbox {
  const latitudes = rings.flat().map(([, latitude]) => latitude);
  const spans = rings
    .map((ring) => {
      const longitudes = ring.map(([longitude]) => longitude);
      const west = Math.min(...longitudes);
      return { west: turned(west), width: Math.max(...longitudes) - west };
    })
    .sort((a, b) => a.west - b.west);

  let gap = 0;
  let west = -180;
  let reach = Math.min(...spans.map((span) => span.west));
  // The spans go around twice, so the gap that ends at the first one is seen too.
  for (const span of [...spans, ...spans.map((one) => ({ ...one, west: one.west + 360 }))]) {
    if (span.west - reach > gap) {
      gap = span.west - reach;
      west = span.west;
    }
    reach = Math.max(reach, span.west + span.width);
  }
  return toBox(west, Math.min(...latitudes), west + 360 - gap, Math.max(...latitudes));
}

function readRings(value: unknown, path: string): Position[][] {
  return readList(value, path, 'ring').map((ring, index) => readRing(ring, `${path}[${index}]`));
}

function readRing(value: unknown, path: string): Position[] {
  const ring = readList(value, path, 'position').map((position, index) =>
    readPosition(position, `${path}[${index}]`),
  );
  const corners = closed(ring).length - 1;
  if (corners < 3) {
    throw invalidArea(
      `${path} is a ring with too few corners (${corners}). A ring needs at least 3.`,
    );
  }
  return ring;
}

function readPosition(value: unknown, path: string): Position {
  const [longitude, latitude] = Array.isArray(value) ? value : [];
  if (typeof longitude !== 'number' || typeof latitude !== 'number') {
    throw invalidArea(
      `${path} is not a [longitude, latitude] position. Check how deep it is nested.`,
    );
  }
  if (Math.abs(longitude) > 180 || Math.abs(latitude) > 90) {
    throw invalidArea(
      `${path} is [${longitude}, ${latitude}], outside longitude -180 to 180 and latitude -90 to 90. The order is [longitude, latitude].`,
    );
  }
  return [longitude, latitude];
}

function readList(value: unknown, path: string, entry: string): unknown[] {
  if (Array.isArray(value) && value.length > 0) return value;
  throw invalidArea(`${path} should be a list with at least one ${entry}.`);
}

/** The ring itself when it ends where it starts, else with its first position again at the end. */
function closed(ring: readonly Position[]): readonly Position[] {
  const [first] = ring;
  const last = ring.at(-1);
  if (!first || !last) return ring;
  const endsAtStart = ring.length > 1 && first[0] === last[0] && first[1] === last[1];
  return endsAtStart ? ring : [...ring, first];
}
