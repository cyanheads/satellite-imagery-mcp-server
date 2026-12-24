/**
 * @fileoverview Turns the area fields of a tool input into one area: checks which form was given, looks places up, and pads, cuts, and splits boxes.
 * @module services/geo/area-resolver
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { notFound, validationError } from '@cyanheads/mcp-ts-core/errors';
import { boxAreaKm2, boxSidesKm, ringAreaKm2 } from '@/services/geo/grid.js';
import { choosePlace } from '@/services/place/place-choice.js';
import { LIMITS, PLACE_CREDIT } from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import type {
  AreaInput,
  AreaResolver,
  Bbox,
  GeometryInput,
  MultiPolygonRings,
  PlaceMatch,
  Position,
  ResolvedArea,
} from '@/services/types.js';

/** The one form of area an input holds. */
type AreaForm =
  | { kind: 'place'; place: string; sizeKm: number | undefined }
  | { kind: 'bbox'; bbox: number[] }
  | { kind: 'point'; latitude: number; longitude: number; sizeKm: number }
  | { geometry: GeometryInput; kind: 'geometry' };

/** A box, how it differs from the one described, and the outline inside it when there is one. */
type BoxFacts = Pick<ResolvedArea, 'adjusted' | 'bbox'> &
  Partial<Pick<ResolvedArea, 'areaKm2' | 'geometry'>>;

/** What tells one area from another. The rest follows from the box. */
type AreaFacts = BoxFacts &
  Pick<ResolvedArea, 'label' | 'resolvedFrom'> &
  Partial<Pick<ResolvedArea, 'attribution' | 'otherMatches'>>;

/** Six decimals move an edge by up to 6 cm. Sides are compared with this allowance, so a box that was padded, or is as large as allowed, passes unchanged when it is given again. */
const ROUNDING_KM = 0.0005;

/** One square meter. A ring whose corners lie on one line encloses less. */
const SMALLEST_GEOMETRY_KM2 = 1e-6;

/** Resolves areas. The box of every area has six decimals, and passing it in again as `bbox` gives the same box and sizes. */
export class AreaInputResolver implements AreaResolver {
  /** @throws `invalid_area`, `ambiguous_place`, `place_not_found`, `area_too_large`, `geocoder_unavailable` */
  async resolve(input: AreaInput, budget: CallBudget, ctx: Context): Promise<ResolvedArea> {
    const area = await this.#read(input, placeBox, budget, ctx);
    if (isOver(area.widthKm) || isOver(area.heightKm)) throw tooLarge(area);
    return area;
  }

  /** @throws `invalid_area`, `ambiguous_place`, `place_not_found`, `geocoder_unavailable` */
  async resolveWhole(input: AreaInput, budget: CallBudget, ctx: Context): Promise<ResolvedArea> {
    const area = await this.#read(input, wholePlace, budget, ctx);
    if (area.resolvedFrom === 'bbox') refuseSwapped(area.bbox);
    return area;
  }

  /** @param extentOf The ground a match stands for, and the size asked for with it. */
  async #read(
    input: AreaInput,
    extentOf: typeof placeBox,
    budget: CallBudget,
    ctx: Context,
  ): Promise<ResolvedArea> {
    const form = readForm(input);
    switch (form.kind) {
      case 'place': {
        const matches = await getServices().places.search(form.place, budget, ctx);
        const meant = placeMeant(form, matches, extentOf);
        return toArea({
          ...extentOf(meant, form.sizeKm),
          resolvedFrom: 'place',
          label: meant.label,
          otherMatches: matches
            .filter((match) => match !== meant)
            .map((match) => ({ ...match, bbox: roundBox(match.bbox) })),
          attribution: PLACE_CREDIT,
        });
      }
      case 'bbox':
        return explicitArea({
          resolvedFrom: 'bbox',
          bbox: readBox(form.bbox),
          label: boxLabel('Box', form.bbox),
        });
      case 'point': {
        const { latitude, longitude, sizeKm } = form;
        return toArea({
          resolvedFrom: 'point',
          bbox: boxAround([longitude, latitude], sizeKm, sizeKm),
          label: `Latitude ${latitude}, longitude ${longitude}`,
        });
      }
      case 'geometry': {
        const polygons = readPolygons(form.geometry, LIMITS.geometryPositions);
        const bbox = boxOfRings(polygons.flat());
        return explicitArea({
          resolvedFrom: 'geometry',
          bbox,
          geometry: polygons.flat(),
          areaKm2: polygonsAreaKm2(polygons),
          label: boxLabel(form.geometry.type, bbox),
        });
      }
    }
  }
}

/** A box with six decimals, the precision of every box in results and upstream requests. */
export function roundBox([west, south, east, north]: Bbox): Bbox {
  return [roundDegrees(west), roundDegrees(south), roundDegrees(east), roundDegrees(north)];
}

// --- Forms ---

function readForm(input: AreaInput): AreaForm {
  const { bbox, geometry, latitude, longitude, place, size_km: sizeKm } = input;
  const given = [
    place !== undefined && 'place',
    bbox !== undefined && 'bbox',
    (latitude !== undefined || longitude !== undefined) && 'latitude and longitude',
    geometry !== undefined && 'geometry',
  ].filter((name) => name !== false);
  if (given.length > 1) {
    throw invalidArea(`The area was given in ${given.length} ways: ${given.join('; ')}.`);
  }

  if (place !== undefined) {
    if (/\p{N}/u.test(place) && !/\p{L}/u.test(place)) {
      throw invalidArea(
        `place is "${place}", which holds numbers and no name. Coordinates go in latitude and longitude, or in bbox.`,
      );
    }
    return { kind: 'place', place, sizeKm };
  }
  if (latitude !== undefined || longitude !== undefined) {
    if (longitude === undefined) throw invalidArea('latitude was given without longitude.');
    if (latitude === undefined) throw invalidArea('longitude was given without latitude.');
    return { kind: 'point', latitude, longitude, sizeKm: sizeKm ?? LIMITS.pointSideKm };
  }
  const form: AreaForm | undefined = bbox
    ? { kind: 'bbox', bbox }
    : geometry && { kind: 'geometry', geometry };
  if (sizeKm !== undefined) {
    throw invalidArea(
      form
        ? `size_km was given with ${form.kind}, which has a size of its own.`
        : 'size_km was given without a place, or a latitude and longitude, to put the square around.',
    );
  }
  if (!form) throw invalidArea('No area was given.');
  return form;
}

/** The area of an explicit box or geometry, which is never cut. */
function explicitArea(facts: AreaFacts): ResolvedArea {
  return toArea({ ...facts, ...padded(facts.bbox, LIMITS.minSideKm) });
}

function tooLarge({ bbox, heightKm, resolvedFrom, widthKm }: ResolvedArea) {
  const [west, , east] = bbox;
  const isCrossing = resolvedFrom === 'bbox' && west > east;
  const crossing = isCrossing
    ? ` Its west edge, ${west}, is greater than its east edge, ${east}, so it runs across the 180° meridian. The order is [west, south, east, north].`
    : '';
  return validationError(
    `The area is ${upToTenths(widthKm)} km from west to east and ${upToTenths(heightKm)} km from south to north. A side can be ${LIMITS.maxSideKm} km at most.${crossing}`,
    {
      reason: 'area_too_large',
      ...(isCrossing && west - east < 180 && { recovery: { hint: swapHint(bbox) } }),
    },
  );
}

/** Turns away a box that takes the long way around the globe. No limit on its size would tell the caller. */
function refuseSwapped([west, south, east, north]: Bbox): void {
  if (west <= east || west - east >= 180) return;
  throw validationError(
    `The west edge of bbox, ${west}, is greater than its east edge, ${east}, so the box runs over ${roundDegrees(360 - west + east)}° across the 180° meridian. The order is [west, south, east, north].`,
    {
      reason: 'invalid_area',
      recovery: {
        hint: `Swap west and east: pass bbox as [${[east, south, west, north].join(', ')}]. For a box across the 180° meridian that is wider than half the globe, call once for each side of the meridian.`,
      },
    },
  );
}

/** What to do with a box that takes the long way around the globe. Its two edges are most often in the wrong order. */
function swapHint([west, south, east, north]: Bbox): string {
  const swapped: Bbox = [east, south, west, north];
  const { heightKm, widthKm } = boxSidesKm(swapped);
  const swap =
    isOver(widthKm) || isOver(heightKm)
      ? `Swap west and east, and pass a part of that box of up to ${LIMITS.maxSideKm} km a side.`
      : `Swap west and east: pass bbox as [${swapped.join(', ')}].`;
  return `${swap} Only when a box across the 180° meridian was meant, pass a smaller one.`;
}

/** The place meant, when the matches leave no doubt about it. */
function placeMeant(
  { place, sizeKm }: Extract<AreaForm, { kind: 'place' }>,
  matches: readonly PlaceMatch[],
  extentOf: typeof placeBox,
): PlaceMatch {
  const [first, ...others] = matches;
  if (!first) {
    throw notFound(`The geocoder has no match for "${place}".`, { reason: 'place_not_found' });
  }
  const meant = choosePlace(place, [first, ...others]);
  if (meant) return meant;
  throw ambiguousPlace(
    place,
    matches.map((match) => ({ ...match, ...extentOf(match, sizeKm) })),
  );
}

/** The square asked for, else the place's own box, cut when it is too large and padded when it is too small. */
function placeBox(match: PlaceMatch, sizeKm: number | undefined): BoxFacts {
  if (sizeKm !== undefined) return { bbox: boxAround(match.center, sizeKm, sizeKm) };
  const own = roundBox(match.bbox);
  const { heightKm, widthKm } = boxSidesKm(own);
  if (!isOver(widthKm) && !isOver(heightKm)) return padded(own, LIMITS.minPlaceSideKm);
  const { cutPlaceSideKm } = LIMITS;
  return {
    bbox: boxAround(match.center, cutPlaceSideKm, cutPlaceSideKm),
    adjusted: 'cut_to_center',
  };
}

/** What `placeBox` gives, except that a place too large for one picture keeps its whole outline, or its own box when it has none. */
function wholePlace(match: PlaceMatch, sizeKm: number | undefined): BoxFacts {
  const facts = placeBox(match, sizeKm);
  if (facts.adjusted !== 'cut_to_center') return facts;
  if (!match.outline) return { bbox: roundBox(match.bbox) };
  const polygons = readPolygons(match.outline, Number.POSITIVE_INFINITY);
  const rings = polygons.flat();
  return { bbox: boxOfRings(rings), geometry: rings, areaKm2: polygonsAreaKm2(polygons) };
}

/**
 * Lists the candidates in the message too, because some clients show only that.
 * @param matches Each with the ground that the call takes for it, so that every box works when it is sent back.
 */
function ambiguousPlace(place: string, matches: readonly (PlaceMatch & BoxFacts)[]) {
  const candidates = matches.map(({ adjusted, bbox, label, type }) => ({
    label,
    type,
    bbox,
    ...(adjusted && { adjusted }),
  }));
  const boxes = candidates.map(({ bbox }) => `[${bbox.join(', ')}]`);
  const lines = candidates.map(({ adjusted, label, type }, index) => {
    const cut =
      adjusted === 'cut_to_center' ? `, cut to ${LIMITS.cutPlaceSideKm} km around its center` : '';
    return `${label} (${type})${cut} ${boxes[index]}`;
  });
  return validationError(
    `"${place}" could mean ${candidates.length} places:\n${lines.join('\n')}`,
    { reason: 'ambiguous_place', candidates },
    { literals: boxes },
  );
}

function toArea(facts: AreaFacts): ResolvedArea {
  const { bbox } = facts;
  return {
    areaKm2: boxAreaKm2(bbox),
    otherMatches: [],
    ...facts,
    ...boxSidesKm(bbox),
    parts: partsOf(bbox),
  };
}

// --- Boxes ---

function readBox(numbers: number[]): Bbox {
  const [west, south, east, north] = numbers;
  if (west === undefined || south === undefined || east === undefined || north === undefined) {
    throw invalidArea('bbox needs four numbers, [west, south, east, north].');
  }
  if (Math.abs(west) > 180 || Math.abs(east) > 180) {
    throw invalidArea(
      `bbox runs from longitude ${west} to ${east}, outside -180 to 180. The order is [west, south, east, north].`,
    );
  }
  if (Math.abs(south) > 90 || Math.abs(north) > 90) {
    throw invalidArea(
      `bbox runs from latitude ${south} to ${north}, outside -90 to 90. The order is [west, south, east, north].`,
    );
  }
  if (south >= north) {
    throw invalidArea(
      `The south edge of bbox, ${south}, is not below its north edge, ${north}. The order is [west, south, east, north].`,
    );
  }
  return toBox(west, south, unwrappedEast(west, east), north);
}

/** The box, or one around the same middle with every side under `minKm` widened to it. */
function padded(bbox: Bbox, minKm: number): BoxFacts {
  const { heightKm, widthKm } = boxSidesKm(bbox);
  if (Math.min(heightKm, widthKm) >= minKm - ROUNDING_KM) return { bbox };
  return {
    bbox: boxAround(middleOf(bbox), Math.max(widthKm, minKm), Math.max(heightKm, minKm)),
    adjusted: 'padded_to_minimum',
  };
}

/** A box of the given sides around a point. Next to a pole it is moved to end there, and it never goes around the globe more than once. */
function boxAround([longitude, latitude]: Position, widthKm: number, heightKm: number): Bbox {
  const height = heightKm / boxSidesKm([0, latitude - 0.5, 1, latitude + 0.5]).heightKm;
  const south = Math.min(Math.max(latitude - height / 2, -90), 90 - height);
  const north = south + height;
  const width = Math.min(360, widthKm / boxSidesKm([0, south, 1, north]).widthKm);
  return toBox(longitude - width / 2, south, longitude + width / 2, north);
}

/**
 * The form every box has: six decimals, longitudes from -180 to 180, and west greater than east only when the box crosses the 180° meridian.
 * @param east Not less than `west`: it runs on past 180.
 */
function toBox(west: number, south: number, east: number, north: number): Bbox {
  if (east - west >= 360) return roundBox([-180, south, 180, north]);
  const [from, bottom, to, top] = roundBox([turned(west), south, turned(east), north]);
  // Rounding can put both edges of a narrow box on the meridian, one from each side.
  if (from === to || (from === 180 && to === -180)) return [from, bottom, from, top];
  // An edge on the meridian itself takes the sign of the side the box lies on.
  return [from === 180 ? -180 : from, bottom, to === -180 ? 180 : to, top];
}

/** The box itself, or its west and east parts when it crosses the 180° meridian. */
function partsOf(bbox: Bbox): Bbox[] {
  const [west, south, east, north] = bbox;
  if (west <= east) return [bbox];
  return [
    [west, south, 180, north],
    [-180, south, east, north],
  ];
}

function middleOf([west, south, east, north]: Bbox): Position {
  return [(west + unwrappedEast(west, east)) / 2, (south + north) / 2];
}

function unwrappedEast(west: number, east: number): number {
  return east < west ? east + 360 : east;
}

/** The same longitude from -180 to below 180. */
function turned(longitude: number): number {
  return longitude - 360 * Math.round(longitude / 360);
}

/** Adding 0 turns a negative zero into zero. */
function roundDegrees(degrees: number): number {
  return Number(degrees.toFixed(6)) + 0;
}

function isOver(sideKm: number): boolean {
  return sideKm > LIMITS.maxSideKm + ROUNDING_KM;
}

/** Rounded up, so a side over the limit never reads as the limit. */
function upToTenths(sideKm: number): number {
  return Math.ceil(sideKm * 10) / 10;
}

function boxLabel(kind: string, [west, south, east, north]: readonly number[]): string {
  return `${kind} from longitude ${west} to ${east} and latitude ${south} to ${north}`;
}

// --- Geometries ---

/** The closed and unwrapped rings of every polygon, outer ring first and then its holes. Checks the nesting, the number of positions as given, and each of them. */
function readPolygons({ coordinates, type }: GeometryInput, maxPositions: number): Position[][][] {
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
  return polygons.map((rings) => rings.map((ring) => unwrapped(closed(ring))));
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

/** The ring with longitudes that run on past 180 or -180. A jump of more than half the globe between two positions is a crossing of the meridian. */
function unwrapped(ring: readonly Position[]): Position[] {
  let turns = 0;
  let previous: number | undefined;
  return ring.map(([longitude, latitude]) => {
    if (previous !== undefined && Math.abs(longitude - previous) > 180) {
      turns += longitude < previous ? 1 : -1;
    }
    previous = longitude;
    return [longitude + turns * 360, latitude];
  });
}

/** Area of all polygons, holes taken out. */
function polygonsAreaKm2(polygons: readonly Position[][][]): number {
  const areaKm2 = polygons
    .flatMap((rings) => rings.map((ring, index) => ringAreaKm2(ring) * (index === 0 ? 1 : -1)))
    .reduce((sum, part) => sum + part, 0);
  if (areaKm2 < SMALLEST_GEOMETRY_KM2) throw invalidArea('geometry encloses no ground.');
  return areaKm2;
}

/** The narrowest box around the rings. It is what the widest gap between them leaves, so polygons cut at the 180° meridian give one box across it. */
function boxOfRings(rings: MultiPolygonRings): Bbox {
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

function invalidArea(message: string) {
  return validationError(message, { reason: 'invalid_area' });
}
