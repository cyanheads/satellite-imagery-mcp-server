/**
 * @fileoverview Tests of how the area fields of an input become one area. Place lookups run through the real place service, with recorded answers of the geocoder.
 * @module tests/services/geo/area-resolver.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AreaInputResolver } from '@/services/geo/area-resolver.js';
import { roundBox } from '@/services/geo/box.js';
import { boxAreaKm2 } from '@/services/geo/grid.js';
import { NominatimPlaceService } from '@/services/place/place-service.js';
import { type Services, setServices } from '@/services/registry.js';
import { startCallBudget } from '@/services/shared/call-budget.js';
import { disposeUpstreams } from '@/services/shared/http.js';
import type { AreaInput, Position, ResolvedArea } from '@/services/types.js';
import { runToEnd } from '../../helpers/clock.js';
import { failureOf } from '../../helpers/failure.js';
import { FakeNetwork, json, silent, status } from '../../helpers/fake-network.js';
import { GEOCODER, match, type RecordedPlace, recordedPlace } from '../../helpers/geocoder.js';

const never = new AbortController().signal;
const ctx = createMockContext();
const network = new FakeNetwork();
const areas = new AreaInputResolver();

beforeEach(() => {
  vi.useFakeTimers();
  network.install();
  setServices({ areas, places: new NominatimPlaceService() } as unknown as Services);
});

afterEach(() => {
  disposeUpstreams();
  vi.useRealTimers();
  network.restore();
});

async function resolve(input: AreaInput): Promise<ResolvedArea> {
  using budget = startCallBudget(never);
  return await areas.resolve(input, budget, ctx);
}

async function resolveWhole(input: AreaInput): Promise<ResolvedArea> {
  using budget = startCallBudget(never);
  return await areas.resolveWhole(input, budget, ctx);
}

const SQUARE: Position[] = [
  [10, 50],
  [10.1, 50],
  [10.1, 50.1],
  [10, 50.1],
  [10, 50],
];

const polygon = (...rings: unknown[]) => ({ type: 'Polygon' as const, coordinates: rings });
const multiPolygon = (...polygons: unknown[]) => ({
  type: 'MultiPolygon' as const,
  coordinates: polygons,
});

/** A ring of so many positions around a point, a few hundred meters wide. Not closed. */
const circle = (positions: number): Position[] =>
  Array.from({ length: positions }, (_, index) => {
    const angle = (2 * Math.PI * index) / positions;
    return [10 + Math.cos(angle) / 100, 50 + Math.sin(angle) / 100];
  });

describe('the form of an area', () => {
  it.each<[string, AreaInput, string]>([
    ['nothing', {}, 'No area was given.'],
    [
      'a size alone',
      { size_km: 5 },
      'size_km was given without a place, or a latitude and longitude, to put the square around.',
    ],
    [
      'a place and a box',
      { place: 'Paris', bbox: [1, 1, 2, 2] },
      'The area was given in 2 ways: place; bbox.',
    ],
    [
      'three forms, one of them half',
      { place: 'Paris', latitude: 3, geometry: polygon(SQUARE) },
      'The area was given in 3 ways: place; latitude and longitude; geometry.',
    ],
    ['a latitude alone', { latitude: 3 }, 'latitude was given without longitude.'],
    ['a longitude alone', { longitude: 3 }, 'longitude was given without latitude.'],
    [
      'a box with a size',
      { bbox: [1, 1, 2, 2], size_km: 4 },
      'size_km was given with bbox, which has a size of its own.',
    ],
    [
      'a geometry with a size',
      { geometry: polygon(SQUARE), size_km: 4 },
      'size_km was given with geometry, which has a size of its own.',
    ],
    [
      'coordinates as a place',
      { place: '39.43, \u22120.41' },
      'place is "39.43, \u22120.41", which holds numbers and no name. Coordinates go in latitude and longitude, or in bbox.',
    ],
    [
      'a postal code as a place',
      { place: '90210' },
      'place is "90210", which holds numbers and no name. Coordinates go in latitude and longitude, or in bbox.',
    ],
  ])('refuses %s', async (_, input, message) => {
    const error = await failureOf(() => resolve(input));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message,
      data: { reason: 'invalid_area' },
    });
    expect(network.sent).toHaveLength(0);
  });

  it('looks up a name that holds numbers too', async () => {
    network.on(GEOCODER, json([match('100 Mile House', [-121.4, 51.6, -121.2, 51.7])]));
    await expect(resolve({ place: '100 Mile House' })).resolves.toMatchObject({
      label: '100 Mile House',
    });
  });
});

describe('a box', () => {
  it('is used as it is, with its sizes on the ellipsoid', async () => {
    // Half a degree at 45 degrees: 78.847 / 2 km east and 111.132 / 2 km north.
    const area = await resolve({ bbox: [10, 44.75, 10.5, 45.25] });
    expect(area).toMatchObject({
      bbox: [10, 44.75, 10.5, 45.25],
      parts: [[10, 44.75, 10.5, 45.25]],
      resolvedFrom: 'bbox',
      label: 'Box from longitude 10 to 10.5 and latitude 44.75 to 45.25',
      otherMatches: [],
    });
    expect(area.widthKm).toBeCloseTo(39.4235, 2);
    expect(area.heightKm).toBeCloseTo(55.566, 2);
    expect(area.areaKm2).toBeCloseTo(39.4235 * 55.566, 0);
    expect(area).not.toHaveProperty('adjusted');
    expect(area).not.toHaveProperty('attribution');
    expect(area).not.toHaveProperty('geometry');
  });

  it.each<[string, number[], string]>([
    [
      'south above north',
      [1, 2, 2, 1],
      'The south edge of bbox, 2, is not below its north edge, 1. The order is [west, south, east, north].',
    ],
    [
      'no height',
      [1, 1, 2, 1],
      'The south edge of bbox, 1, is not below its north edge, 1. The order is [west, south, east, north].',
    ],
    [
      'a longitude past 180',
      [170, 1, 190, 2],
      'bbox runs from longitude 170 to 190, outside -180 to 180. The order is [west, south, east, north].',
    ],
    [
      'longitudes in the place of latitudes',
      [39.36, -118.4, 39.46, -118.3],
      'bbox runs from latitude -118.4 to -118.3, outside -90 to 90. The order is [west, south, east, north].',
    ],
    ['three numbers', [1, 2, 3], 'bbox needs four numbers, [west, south, east, north].'],
  ])('is refused with %s', async (_, bbox, message) => {
    const error = await failureOf(() => resolve({ bbox }));
    expect(error).toMatchObject({ message, data: { reason: 'invalid_area' } });
  });

  it('is refused over 110 km on a side, and the message gives both sides', async () => {
    const error = await failureOf(() => resolve({ bbox: [1, 1, 3, 1.5] }));
    // Two degrees east at latitude 1.25, and half a degree north.
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message:
        'The area is 222.6 km from west to east and 55.3 km from south to north. A side can be 110 km at most.',
      data: { reason: 'area_too_large' },
    });
    await expect(resolve({ bbox: [-180, -10, 180, 10] })).rejects.toMatchObject({
      data: { reason: 'area_too_large' },
    });
  });

  it('says that a west edge greater than the east edge crosses the 180° meridian', async () => {
    const error = await failureOf(() => resolve({ bbox: [-0.402, 39.413, -0.426, 39.437] }));
    expect(error.data).toMatchObject({ reason: 'area_too_large' });
    expect(error.message).toContain(
      'Its west edge, -0.402, is greater than its east edge, -0.426, so it runs across the 180° meridian. The order is [west, south, east, north].',
    );
  });

  it('with west and east swapped says to swap them, in values that work', async () => {
    const error = await failureOf(() => resolve({ bbox: [-0.4, 39.41, -0.42, 39.43] }));
    expect(error.data).toMatchObject({
      reason: 'area_too_large',
      recovery: {
        hint: 'Swap west and east: pass bbox as [-0.42, 39.41, -0.4, 39.43]. Only when a box across the 180° meridian was meant, pass a smaller one.',
      },
    });
    await expect(resolve({ bbox: [-0.42, 39.41, -0.4, 39.43] })).resolves.toBeDefined();
  });

  it('that is swapped and too large as well is to be swapped and made smaller', async () => {
    const error = await failureOf(() => resolve({ bbox: [10, 0, -10, 5] }));
    expect(error.data?.recovery).toEqual({
      hint: 'Swap west and east, and pass a part of that box of up to 110 km a side. Only when a box across the 180° meridian was meant, pass a smaller one.',
    });
  });

  it('that crosses the meridian on purpose is to be made smaller', async () => {
    // 4 degrees at Fiji, and 356 when swapped.
    const error = await failureOf(() => resolve({ bbox: [178, -18, -178, -17] }));
    expect(error.data).toEqual({ reason: 'area_too_large' });
  });

  it('never reads as allowed when a side is a little over the limit', async () => {
    // At 111.3195 km a degree, 0.98815 degrees are 110.0004 km, which six decimals can add, and 0.98816 are 110.0015 km.
    const largest = await resolve({ bbox: [0, -0.05, 0.98815, 0.05] });
    expect(largest.widthKm).toBeCloseTo(110.0004, 3);
    const error = await failureOf(() => resolve({ bbox: [0, -0.05, 0.98816, 0.05] }));
    expect(error.message).toContain('110.1 km from west to east');
  });

  it('is widened to 100 m around its middle when it is smaller', async () => {
    const area = await resolve({ bbox: [10, 50, 10.0001, 50.0001] });
    expect(area.adjusted).toBe('padded_to_minimum');
    expect(area.widthKm).toBeCloseTo(0.1, 3);
    expect(area.heightKm).toBeCloseTo(0.1, 3);
    const [west, south, east, north] = area.bbox;
    expect((west + east) / 2).toBeCloseTo(10.00005, 5);
    expect((south + north) / 2).toBeCloseTo(50.00005, 5);
  });

  it('is widened on its short side alone', async () => {
    const area = await resolve({ bbox: [10, 50, 10.0001, 50.05] });
    expect(area.adjusted).toBe('padded_to_minimum');
    expect(area.widthKm).toBeCloseTo(0.1, 3);
    expect(area.bbox[1]).toBeCloseTo(50, 6);
    expect(area.bbox[3]).toBeCloseTo(50.05, 6);
  });

  it('is split where it crosses the 180 degree meridian', async () => {
    const area = await resolve({ bbox: [179.7, -17.1, -179.7, -16.6] });
    expect(area.bbox).toEqual([179.7, -17.1, -179.7, -16.6]);
    expect(area.parts).toEqual([
      [179.7, -17.1, 180, -16.6],
      [-180, -17.1, -179.7, -16.6],
    ]);
    const beside = await resolve({ bbox: [10, -17.1, 10.6, -16.6] });
    expect(area.widthKm).toBeCloseTo(beside.widthKm, 6);
    expect(area.areaKm2).toBeCloseTo(beside.areaKm2, 6);
  });

  it.each([
    [
      [180, 1, -179.9, 1.1],
      [-180, 1, -179.9, 1.1],
    ],
    [
      [179.9, 1, -180, 1.1],
      [179.9, 1, 180, 1.1],
    ],
    [
      [179.9, 1, 180, 1.1],
      [179.9, 1, 180, 1.1],
    ],
    [
      [-180, 1, -179.9, 1.1],
      [-180, 1, -179.9, 1.1],
    ],
  ])('%j touches the meridian without crossing it', async (given, bbox) => {
    const area = await resolve({ bbox: given });
    expect(area.bbox).toEqual(bbox);
    expect(area.parts).toEqual([bbox]);
  });

  it('a few centimeters wide on the meridian stays narrow', async () => {
    // Both edges round to the meridian itself, one from each side. The box is widened to 100 m like any other.
    const area = await resolve({ bbox: [179.9999996, 1, -179.9999996, 1.1] });
    expect(area.adjusted).toBe('padded_to_minimum');
    expect(area.widthKm).toBeCloseTo(0.1, 3);
  });
});

describe('a point', () => {
  it('stands for a square of 5 km around it', async () => {
    const area = await resolve({ latitude: 39.43, longitude: -0.41 });
    expect(area).toMatchObject({
      resolvedFrom: 'point',
      label: 'Latitude 39.43, longitude -0.41',
    });
    expect(area.widthKm).toBeCloseTo(5, 3);
    expect(area.heightKm).toBeCloseTo(5, 3);
    const [west, south, east, north] = area.bbox;
    expect((west + east) / 2).toBeCloseTo(-0.41, 6);
    expect((south + north) / 2).toBeCloseTo(39.43, 6);
    expect(area).not.toHaveProperty('adjusted');
  });

  it.each([0.1, 1, 110])('takes a size of %d km', async (size_km) => {
    const area = await resolve({ latitude: -33.9, longitude: 18.4, size_km });
    expect(area.widthKm).toBeCloseTo(size_km, 3);
    expect(area.heightKm).toBeCloseTo(size_km, 3);
  });

  it('can lie on the equator and on the prime meridian', async () => {
    const area = await resolve({ latitude: 0, longitude: 0 });
    expect(area.bbox[0]).toBeCloseTo(-area.bbox[2], 6);
    expect(area.bbox[1]).toBeCloseTo(-area.bbox[3], 6);
  });

  it('gets a square across the 180 degree meridian when it lies beside it', async () => {
    const area = await resolve({ latitude: -16.8, longitude: 179.99, size_km: 10 });
    const [west, , east] = area.bbox;
    expect(west).toBeGreaterThan(179.9);
    expect(east).toBeLessThan(-179.9);
    expect(area.parts).toHaveLength(2);
    expect(area.widthKm).toBeCloseTo(10, 3);
  });

  it.each([
    [90, 3],
    [-90, 1],
  ])('at the pole %i gets a box that ends there', async (latitude, edge) => {
    const area = await resolve({ latitude, longitude: 10, size_km: 20 });
    expect(area.bbox[edge]).toBe(latitude);
    expect(area.heightKm).toBeCloseTo(20, 2);
    expect(area.widthKm).toBeLessThan(20.01);
  });
});

describe('a geometry', () => {
  it('keeps its outline and its own area inside its box', async () => {
    const hole = [
      [10.02, 50.02],
      [10.05, 50.02],
      [10.05, 50.05],
      [10.02, 50.05],
    ];
    const area = await resolve({ geometry: polygon(SQUARE, hole) });
    expect(area).toMatchObject({
      resolvedFrom: 'geometry',
      bbox: [10, 50, 10.1, 50.1],
      label: 'Polygon from longitude 10 to 10.1 and latitude 50 to 50.1',
    });
    // The hole came open and is closed.
    expect(area.geometry).toEqual([SQUARE, [...hole, hole[0]]]);
    const outer = boxAreaKm2([10, 50, 10.1, 50.1]);
    const inner = boxAreaKm2([10.02, 50.02, 10.05, 50.05]);
    expect(area.areaKm2).toBeCloseTo(outer - inner, 6);
  });

  it('adds up the polygons of a MultiPolygon', async () => {
    const second = SQUARE.map(([longitude, latitude]) => [longitude + 0.3, latitude]);
    const area = await resolve({ geometry: multiPolygon([SQUARE], [second]) });
    expect(area.bbox).toEqual([10, 50, 10.4, 50.1]);
    expect(area.geometry).toHaveLength(2);
    expect(area.areaKm2).toBeCloseTo(2 * boxAreaKm2([10, 50, 10.1, 50.1]), 6);
  });

  it('leaves out the height of a position', async () => {
    const high = SQUARE.map(([longitude, latitude]) => [longitude, latitude, 120]);
    const area = await resolve({ geometry: polygon(high) });
    expect(area.geometry).toEqual([SQUARE]);
  });

  it('is the same area whether it was cut at the 180 degree meridian or jumps across it', async () => {
    const cut = multiPolygon(
      [
        [
          [179.8, 1],
          [180, 1],
          [180, 1.2],
          [179.8, 1.2],
          [179.8, 1],
        ],
      ],
      [
        [
          [-180, 1],
          [-179.9, 1],
          [-179.9, 1.2],
          [-180, 1.2],
          [-180, 1],
        ],
      ],
    );
    const jumping = polygon([
      [179.8, 1],
      [-179.9, 1],
      [-179.9, 1.2],
      [179.8, 1.2],
    ]);
    const expected = boxAreaKm2([10, 1, 10.3, 1.2]);
    for (const geometry of [cut, jumping]) {
      const area = await resolve({ geometry });
      expect(area.bbox).toEqual([179.8, 1, -179.9, 1.2]);
      expect(area.parts).toHaveLength(2);
      expect(area.areaKm2).toBeCloseTo(expected, 6);
    }
  });

  it('keeps its own area when its box is widened', async () => {
    const corner: Position[] = [
      [10, 50],
      [10.0002, 50],
      [10.0002, 50.0002],
    ];
    const area = await resolve({ geometry: polygon(corner) });
    expect(area.adjusted).toBe('padded_to_minimum');
    expect(area.widthKm).toBeCloseTo(0.1, 3);
    // Half of 14.3 m by 22.2 m.
    expect(area.areaKm2 * 1e6).toBeCloseTo((14.34 * 22.25) / 2, 0);
  });

  it('may have 5,000 positions as given, closed or not', async () => {
    const area = await resolve({ geometry: polygon(circle(5000)) });
    expect(area.geometry?.[0]).toHaveLength(5001);
    const error = await failureOf(() => resolve({ geometry: polygon(circle(5001)) }));
    expect(error).toMatchObject({
      message: 'geometry has 5001 positions, and 5000 are allowed. Simplify it, or pass its bbox.',
      data: { reason: 'invalid_area' },
    });
  });

  it.each<[string, NonNullable<AreaInput['geometry']>, string]>([
    ['no ring', polygon(), 'geometry.coordinates should be a list with at least one ring.'],
    [
      'an empty ring',
      polygon([]),
      'geometry.coordinates[0] should be a list with at least one position.',
    ],
    [
      'a ring of two corners',
      polygon([
        [1, 1],
        [2, 2],
        [1, 1],
      ]),
      'geometry.coordinates[0] is a ring with too few corners (2). A ring needs at least 3.',
    ],
    [
      'a ring where a list of rings belongs',
      polygon(...SQUARE),
      'geometry.coordinates[0][0] is not a [longitude, latitude] position. Check how deep it is nested.',
    ],
    [
      'a list too much',
      polygon([SQUARE]),
      'geometry.coordinates[0][0] is not a [longitude, latitude] position. Check how deep it is nested.',
    ],
    [
      'a word deep inside',
      multiPolygon(
        [SQUARE],
        [
          [
            [1, 1],
            [2, 'x'],
            [2, 2],
          ],
        ],
      ),
      'geometry.coordinates[1][0][1] is not a [longitude, latitude] position. Check how deep it is nested.',
    ],
    [
      'latitude before longitude',
      polygon([
        [39.4, -118.5],
        [39.5, -118.5],
        [39.5, -118.4],
      ]),
      'geometry.coordinates[0][0] is [39.4, -118.5], outside longitude -180 to 180 and latitude -90 to 90. The order is [longitude, latitude].',
    ],
    [
      'all corners on one line',
      polygon([
        [1, 1],
        [1.1, 1.1],
        [1.2, 1.2],
      ]),
      'geometry encloses no ground.',
    ],
  ])('is refused with %s', async (_, geometry, message) => {
    const error = await failureOf(() => resolve({ geometry }));
    expect(error).toMatchObject({ message, data: { reason: 'invalid_area' } });
  });

  it('is refused over 110 km on a side', async () => {
    const wide = polygon([
      [1, 1],
      [3, 1],
      [3, 1.5],
    ]);
    await expect(resolve({ geometry: wide })).rejects.toMatchObject({
      data: { reason: 'area_too_large' },
    });
  });
});

describe('a place', () => {
  it('is the best match, credited, with the other places of the name', async () => {
    network.on(GEOCODER, recordedPlace('paris'));
    const area = await resolve({ place: 'Paris' });
    expect(area).toMatchObject({
      resolvedFrom: 'place',
      label: 'Paris, Ile-de-France, Metropolitan France, France',
      bbox: [2.224122, 48.815576, 2.46976, 48.902156],
      attribution: 'Place lookup © OpenStreetMap contributors, ODbL',
    });
    // The suburb and the district of the same box are no other place.
    expect(area.otherMatches).toMatchObject([
      {
        label: 'Paris, Lamar County, Texas, United States',
        type: 'town',
        bbox: [-95.627904, 33.620631, -95.435401, 33.738313],
      },
    ]);
    expect(area).not.toHaveProperty('adjusted');
  });

  it.each(['Z\u00fcrich', 'Zu\u0308rich', 'Z\u00dcRICH', ' z\u00fcrich  '])(
    'is found as %j',
    async (place) => {
      network.on(GEOCODER, recordedPlace('zurich'));
      // The city leads the canton of the same name by 0.113.
      await expect(resolve({ place })).resolves.toMatchObject({
        label: 'Zurich, District Zurich, Zurich, Switzerland',
        bbox: [8.448018, 47.320218, 8.625453, 47.434665],
      });
      expect(network.sent[0]?.url.searchParams.get('q')?.toLowerCase()).toBe('z\u00fcrich');
    },
  );

  it('is refused when no match leads, and the message lists every candidate with its box', async () => {
    network.on(GEOCODER, recordedPlace('springfield'));
    const error = await failureOf(() => resolve({ place: 'Springfield' }));
    const boxes = [
      '[-89.773182, 39.653656, -89.56851, 39.87417]',
      '[-72.622158, 42.063736, -72.471087, 42.162219]',
      '[-93.413223, 37.088789, -93.178496, 37.276984]',
    ];
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message: [
        '"Springfield" could mean 3 places:',
        `Springfield, Sangamon County, Illinois, United States (city) ${boxes[0]}`,
        `Springfield, Hampden County, Massachusetts, United States (city) ${boxes[1]}`,
        `Springfield, Greene County, Missouri, United States (city) ${boxes[2]}`,
      ].join('\n'),
      data: { reason: 'ambiguous_place' },
    });
    expect(error.data?.candidates).toMatchObject([
      {
        label: 'Springfield, Sangamon County, Illinois, United States',
        type: 'city',
        bbox: [-89.773182, 39.653656, -89.56851, 39.87417],
      },
      { bbox: [-72.622158, 42.063736, -72.471087, 42.162219] },
      { bbox: [-93.413223, 37.088789, -93.178496, 37.276984] },
    ]);
    // Boxes are to be sent back as they are, so no client may see them escaped.
    expect(error.literals).toEqual(boxes);
  });

  // The geocoder's answers of 2026-12-24.
  it.each<[RecordedPlace, string, string, string]>([
    ['valencia-spain', 'Valencia, Spain', 'its city, province, and state', 'Valencia, Comarca'],
    ['new-york', 'New York', 'a city and the state around it', 'New York, United States'],
    ['rhodes-greece', 'Rhodes, Greece', 'a city on the island', 'Rhodes, Municipal Unit'],
    ['hawaii', 'Hawaii', 'a state, its island, and its county', 'Hawaii, United States'],
    ['north-sea', 'North Sea', 'a sea mapped twice', 'North Sea'],
    ['sao-paulo-brazil', 'São Paulo, Brazil', 'a city, not the suburb', 'São Paulo, Southeast'],
    ['sao-paulo-brazil', 'Sa\u0303o Paulo, Brazil', 'the same decomposed', 'São Paulo, Southeast'],
    ['sao-paulo-brazil', 'sao paulo , Brazil', 'the same without accent', 'São Paulo, Southeast'],
    ['santiago', 'Santiago', 'the capital, not the village', 'Santiago, Provincia de Santiago'],
    ['mississippi', 'Mississippi', 'the state, not the river', 'Mississippi, United States'],
    ['bali', 'Bali', 'the island, not Paris', 'Bali, Indonesia'],
  ])('%s: %s is %s: %s', async (recorded, place, _, label) => {
    network.on(GEOCODER, recordedPlace(recorded));
    const area = await resolve({ place, size_km: 5 });
    expect(area.label.startsWith(label)).toBe(true);
    expect(area.otherMatches.map((other) => other.label)).not.toContain('Paris, France');
  });

  it('that is a city takes its box and lists the areas around it as other matches', async () => {
    network.on(GEOCODER, recordedPlace('new-york'));
    const area = await resolve({ place: 'New York' });
    expect(area.bbox).toEqual([-74.258843, 40.476578, -73.700233, 40.91763]);
    expect(area.otherMatches).toMatchObject([{ label: 'New York, United States', type: 'state' }]);
  });

  it.each<[RecordedPlace, string, string]>([
    // The box of the city in Missouri holds the point of the one in Kansas.
    ['kansas-city', 'Kansas City', 'two cities side by side'],
    ['georgia', 'Georgia', 'a country and a state elsewhere'],
    ['amazon', 'Amazon', 'five warehouses of one company'],
  ])('%s: %s stays in doubt between %s', async (recorded, place) => {
    network.on(GEOCODER, recordedPlace(recorded));
    await expect(resolve({ place })).rejects.toMatchObject({ data: { reason: 'ambiguous_place' } });
  });

  it('names for every candidate a box that the same call takes', async () => {
    network.on(GEOCODER, recordedPlace('georgia'));
    const error = await failureOf(() => resolve({ place: 'Georgia' }));
    const { candidates } = error.data as { candidates: { bbox: number[]; label: string }[] };
    expect(candidates.map(({ label }) => label)).toEqual(['Georgia', 'Georgia, United States']);
    for (const { bbox } of candidates) {
      const area = await resolve({ bbox });
      expect(area.widthKm).toBeCloseTo(40, 2);
    }
    expect(error.message).toContain('(state), cut to 40 km around its center [');
    // A search over whole places takes the whole box.
    const whole = await failureOf(() => resolveWhole({ place: 'Georgia' }));
    expect(whole.message).toMatch(/\(state\) \[-85\.6\d+, 30\.3\d+, -80\.7\d+, 35\.0\d+\]/);
  });

  it.each([
    [0.6, 0.5, true],
    [0.7, 0.6, true],
    [0.3, 0.2, true],
    [0.599, 0.5, false],
    [0.5, 0.5, false],
  ])('with importance %d against %d is settled: %s', async (best, next, isSettled) => {
    network.on(
      GEOCODER,
      json([
        match('first', [1, 1, 1.2, 1.2], { importance: best }),
        match('second', [2, 2, 2.2, 2.2], { importance: next }),
      ]),
    );
    const outcome = await resolve({ place: 'x' }).then(
      ({ label }) => label,
      (error: { data: { reason: string } }) => error.data.reason,
    );
    expect(outcome).toBe(isSettled ? 'first' : 'ambiguous_place');
  });

  it('is not found when the geocoder has no match', async () => {
    network.on(GEOCODER, json([]));
    await expect(resolve({ place: 'Xyzzyqwv' })).rejects.toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      message: 'The geocoder has no match for "Xyzzyqwv".',
      data: { reason: 'place_not_found' },
    });
  });

  it('is cut to 40 km around the point of the geocoder when it is over 110 km', async () => {
    network.on(GEOCODER, recordedPlace('tokyo'));
    const area = await resolve({ place: 'Tokyo' });
    expect(area.adjusted).toBe('cut_to_center');
    expect(area.widthKm).toBeCloseTo(40, 3);
    expect(area.heightKm).toBeCloseTo(40, 3);
    // The box of the prefecture reaches far islands, and its middle is open sea.
    const [west, south, east, north] = area.bbox;
    expect((west + east) / 2).toBeCloseTo(139.7638947, 5);
    expect((south + north) / 2).toBeCloseTo(35.6768601, 5);
  });

  it('gives way to a square of the size asked for, which counts as not adjusted', async () => {
    network.on(GEOCODER, recordedPlace('tokyo'));
    const area = await resolve({ place: 'Tokyo', size_km: 20 });
    expect(area.widthKm).toBeCloseTo(20, 3);
    expect(area.heightKm).toBeCloseTo(20, 3);
    expect(area).not.toHaveProperty('adjusted');
    expect(area.label).toBe('Tokyo, Japan');
  });

  it('is widened to 1 km on each side that is shorter', async () => {
    network.on(GEOCODER, json([match('hamlet', [10, 50, 10.001, 50.05])]));
    const area = await resolve({ place: 'hamlet' });
    expect(area.adjusted).toBe('padded_to_minimum');
    expect(area.widthKm).toBeCloseTo(1, 3);
    expect(area.heightKm).toBeCloseTo(5.56, 2);
  });

  it('across the 180 degree meridian is found on both of its sides', async () => {
    // The geocoder gives the island a box around the whole globe.
    network.on(GEOCODER, recordedPlace('taveuni'));
    const area = await resolve({ place: 'Taveuni, Fiji' });
    expect(area.adjusted).toBe('cut_to_center');
    expect(area.widthKm).toBeCloseTo(40, 3);
    expect(area.bbox[0]).toBeGreaterThan(179);
    expect(area.bbox[2]).toBeLessThan(-179);
    expect(area.parts).toHaveLength(2);
  });

  it('passes on that the geocoder is down', async () => {
    network.on(GEOCODER, status(503));
    const { error } = await runToEnd(() => resolve({ place: 'Paris' }));
    expect(error).toMatchObject({ data: { reason: 'geocoder_unavailable' } });
  });

  it('passes on the reason of a caller who leaves', async () => {
    network.on(GEOCODER, silent());
    const caller = new AbortController();
    const left = new Error('the caller left');
    using budget = startCallBudget(caller.signal);
    const outcome = areas.resolve({ place: 'Paris' }, budget, ctx).catch((error) => error);
    await vi.advanceTimersByTimeAsync(10);
    caller.abort(left);
    await expect(outcome).resolves.toBe(left);
  });
});

describe('resolveWhole', () => {
  it('keeps the outline of a place that resolve would cut', async () => {
    network.on(GEOCODER, recordedPlace('jamaica'));
    const area = await resolveWhole({ place: 'Jamaica' });
    expect(area.bbox).toEqual([-78.578237, 16.602857, -75.769628, 18.715702]);
    expect(area.geometry).toHaveLength(1);
    expect(area.geometry?.[0]).toHaveLength(12);
    expect(area).not.toHaveProperty('adjusted');
    expect(Math.abs(area.areaKm2 / sphereAreaKm2(area.geometry?.[0] ?? []) - 1)).toBeLessThan(
      0.005,
    );
    await expect(resolve({ place: 'Jamaica' })).resolves.toMatchObject({
      adjusted: 'cut_to_center',
    });
  });

  it('takes the box of a large place without an outline', async () => {
    network.on(GEOCODER, recordedPlace('tokyo'));
    const area = await resolveWhole({ place: 'Tokyo' });
    expect(area.bbox).toEqual([135.853686, 20.214581, 154.205541, 35.898424]);
    expect(area).not.toHaveProperty('geometry');
    expect(area).not.toHaveProperty('adjusted');
  });

  it('gives an outline on both sides of the 180 degree meridian its narrow box', async () => {
    const outline = multiPolygon(
      [
        [
          [172, 52],
          [179.5, 52],
          [179.5, 53],
          [172, 53],
          [172, 52],
        ],
      ],
      [
        [
          [-179, 51],
          [-130, 51],
          [-130, 71],
          [-179, 71],
          [-179, 51],
        ],
      ],
    );
    network.on(GEOCODER, json([match('Alaska', [-180, 51, 180, 71], { geojson: outline })]));
    const area = await resolveWhole({ place: 'Alaska' });
    expect(area.bbox).toEqual([172, 51, -130, 71]);
    expect(area.parts).toEqual([
      [172, 51, 180, 71],
      [-180, 51, -130, 71],
    ]);
  });

  it('has no limit on the positions of an outline', async () => {
    const ring = circle(6000).map(([longitude, latitude]) => [
      10 + 200 * (longitude - 10),
      50 + 100 * (latitude - 50),
    ]);
    network.on(GEOCODER, json([match('large', [8, 49, 12, 51], { geojson: polygon(ring) })]));
    const area = await resolveWhole({ place: 'large' });
    expect(area.geometry?.[0]).toHaveLength(6001);
  });

  it('refuses a box whose west and east are swapped, which would run around the globe', async () => {
    const error = await failureOf(() => resolveWhole({ bbox: [-76, 17, -78, 19] }));
    expect(error.data).toEqual({
      reason: 'invalid_area',
      recovery: {
        hint: 'Swap west and east: pass bbox as [-78, 17, -76, 19]. For a box across the 180° meridian that is wider than half the globe, call once for each side of the meridian.',
      },
    });
    expect(error.message).toBe(
      'The west edge of bbox, -76, is greater than its east edge, -78, so the box runs over 358° across the 180° meridian. The order is [west, south, east, north].',
    );
    await expect(resolveWhole({ bbox: [165, -25, -165, 0] })).resolves.toMatchObject({
      bbox: [165, -25, -165, 0],
    });
  });

  it('has no limit on the size of a box or a geometry', async () => {
    const area = await resolveWhole({ bbox: [-90, 10, -60, 30] });
    expect(area.bbox).toEqual([-90, 10, -60, 30]);
    const ring = [
      [-90, 10],
      [-60, 10],
      [-60, 30],
      [-90, 30],
    ];
    await expect(resolveWhole({ geometry: polygon(ring) })).resolves.toMatchObject({
      bbox: [-90, 10, -60, 30],
    });
    await expect(resolveWhole({ bbox: [-180, -90, 180, 90] })).resolves.toMatchObject({
      bbox: [-180, -90, 180, 90],
      parts: [[-180, -90, 180, 90]],
    });
  });

  it.each<[string, AreaInput]>([
    ['a small place', { place: 'Zurich' }],
    ['a place with a size', { place: 'Zurich', size_km: 20 }],
    ['a point', { latitude: 1, longitude: 2 }],
  ])('gives %s the area that resolve gives', async (_, input) => {
    network.on(GEOCODER, recordedPlace('zurich'));
    expect(await resolveWhole(input)).toEqual(await resolve(input));
  });

  it('refuses what resolve refuses, apart from the size', async () => {
    network.on(GEOCODER, recordedPlace('springfield'));
    await expect(resolveWhole({})).rejects.toMatchObject({ data: { reason: 'invalid_area' } });
    await expect(resolveWhole({ place: 'Springfield' })).rejects.toMatchObject({
      data: { reason: 'ambiguous_place' },
    });
  });
});

describe('a box that is passed in again', () => {
  /** Resolves an area, then its box, and compares the two. */
  async function expectSameAgain(input: AreaInput) {
    const area = await resolve(input);
    const again = await resolve({ bbox: [...area.bbox] });
    expect(again.bbox).toEqual(area.bbox);
    expect(again.parts).toEqual(area.parts);
    expect([again.widthKm, again.heightKm]).toEqual([area.widthKm, area.heightKm]);
    expect(again.adjusted).toBeUndefined();
    for (const edge of area.bbox) {
      expect(Number(edge.toFixed(6))).toBe(edge);
      expect(Object.is(edge, -0)).toBe(false);
    }
  }

  it('gives the same area, for points anywhere and of any size', async () => {
    const degrees = (limit: number) =>
      fc.double({ min: -limit, max: limit, noNaN: true, noDefaultInfinity: true });
    const sizeKm = fc.oneof(
      fc.constantFrom(0.1, 1, 5, 110),
      fc.double({ min: 0.1, max: 110, noNaN: true }),
    );
    await fc.assert(
      fc.asyncProperty(degrees(90), degrees(180), sizeKm, (latitude, longitude, size_km) =>
        expectSameAgain({ latitude, longitude, size_km }),
      ),
      { seed: 20261223, numRuns: 400 },
    );
  });

  it('gives the same area, for boxes down to a few centimeters', async () => {
    const side = fc.double({ min: -7, max: -0.2, noNaN: true }).map((power) => 10 ** power);
    const corner = fc.tuple(
      fc.double({ min: -180, max: 180, noNaN: true }),
      fc.double({ min: -84, max: 83, noNaN: true }),
    );
    await fc.assert(
      fc.asyncProperty(corner, side, side, ([west, south], width, height) => {
        const east = west + width > 180 ? west + width - 360 : west + width;
        // Boxes with both edges within 5 cm of the 180 degree meridian have a test of their own.
        fc.pre(east > west || west < 179.9999995 || east > -179.9999995);
        return expectSameAgain({ bbox: [west, south, east, south + height] });
      }),
      { seed: 20261223, numRuns: 400 },
    );
  });
});

describe('roundBox', () => {
  it('keeps six decimals and never writes a negative zero', () => {
    const box = roundBox([-0.0000001, 1.23456789, 2.0000004, -3.9999999]);
    expect(box).toEqual([0, 1.234568, 2, -4]);
    expect(Object.is(box[0], 0)).toBe(true);
  });
});

/** Area of a ring on a sphere with the surface of the ellipsoid, from its sinusoidal projection. Good to a few tenths of a percent. */
function sphereAreaKm2(ring: readonly Position[]): number {
  const radiusKm = 6371.0072;
  const radians = Math.PI / 180;
  const points = ring.map(([longitude, latitude]) => [
    radiusKm * longitude * radians * Math.cos(latitude * radians),
    radiusKm * latitude * radians,
  ]);
  let sum = 0;
  for (const [index, [x2 = 0, y2 = 0]] of points.entries()) {
    const [x1 = 0, y1 = 0] = points.at(index - 1) ?? [];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}
