/**
 * @fileoverview Tests of the UTM projection against coordinates that survey offices publish.
 * @module tests/services/earth-search/utm.test
 */

import { describe, expect, it } from 'vitest';
import { utmForward } from '@/services/earth-search/utm.js';

/** Farthest a coordinate may lie from the published one, which is rounded to a millimeter. */
const MILLIMETER = 0.001;

/** Longitude, latitude, zone, easting, and northing, as the coordinate conversion tool of the US National Geodetic Survey gives them. */
const PUBLISHED: [lon: number, lat: number, zone: number, east: number, north: number][] = [
  [-80, 40, 17, 585_360.462, 4_428_236.065],
  [-77.0353, 38.8895, 18, 323_478.063, 4_306_483.242],
  [-157.8583, 21.3069, 4, 618_417.09, 2_356_542.457],
  [-149.1645, 61.4745, 6, 384_696.459, 6_817_555.068],
  // The two edges of zone 10.
  [-120.0001, 47.6062, 10, 725_467.495, 5_276_893.594],
  [-125.9999, 47.6062, 10, 274_532.505, 5_276_893.594],
];

function expectWithin(limitM: number, found: number[], expected: number[]) {
  const offM = found.map((value, index) => Math.abs(value - (expected[index] ?? Number.NaN)));
  expect(Math.max(...offM)).toBeLessThan(limitM);
}

describe('a place in UTM', () => {
  it.each(PUBLISHED)(
    'at %f, %f in zone %i agrees with the survey',
    (lon, lat, number, east, north) => {
      expectWithin(MILLIMETER, utmForward(lon, lat, { number, south: false }), [east, north]);
    },
  );

  it.each(PUBLISHED)(
    'at %f and the mirror image of %f lies as far south of the equator, counted from 10,000 km',
    (lon, lat, number, east, north) => {
      const found = utmForward(lon, -lat, { number, south: true });
      expectWithin(MILLIMETER, found, [east, 10_000_000 - north]);
    },
  );

  it('past the edge of its zone agrees with the survey too', () => {
    // Buninyong, Australia, lies in zone 54. The Geocentric Datum of Australia Technical Manual gives it in zone 55 as well.
    const longitude = 143 + 55 / 60 + 35.3839 / 3600;
    const latitude = -(37 + 39 / 60 + 10.1561 / 3600);
    // The manual states the angles to a ten thousandth of a second, which is 3 mm.
    const own = utmForward(longitude, latitude, { number: 54, south: true });
    expectWithin(0.003, own, [758_173.797, 5_828_674.34]);
    const beside = utmForward(longitude, latitude, { number: 55, south: true });
    expectWithin(0.003, beside, [228_854.052, 5_828_259.038]);
  });

  it('on the central meridian has an easting of 500 km, and on the equator a northing of 0', () => {
    const [east, north] = utmForward(3, 0, { number: 31, south: false });
    expect([east, north]).toEqual([500_000, 0]);
    expect(utmForward(3, 0, { number: 31, south: true })[1]).toBe(10_000_000);
  });

  it('is the same on every turn of the globe', () => {
    const zone = { number: 1, south: true };
    expectWithin(1e-6, utmForward(180.5, -17, zone), utmForward(-179.5, -17, zone));
    // West of the 180° meridian and still counted in zone 1, whose central meridian is 177° west.
    const [east] = utmForward(179.9, -17, zone);
    expect(east).toBeLessThan(500_000);
    expectWithin(1e-6, utmForward(179.9, -17, zone), utmForward(-180.1, -17, zone));
  });
});
