/**
 * @fileoverview Longitude and latitude to UTM on the WGS84 ellipsoid.
 * @module services/earth-search/utm
 */

/** A UTM zone. The northings of the southern half count from 10,000 km south of the equator. */
export interface UtmZone {
  /** 1 to 60, from 180° west. */
  readonly number: number;
  readonly south: boolean;
}

const EQUATOR_RADIUS_M = 6_378_137;
const FLATTENING = 1 / 298.257223563;
const SCALE = 0.9996;
const FALSE_EASTING_M = 500_000;
const FALSE_NORTHING_SOUTH_M = 10_000_000;
const RADIANS = Math.PI / 180;

/** Third flattening and its powers. */
const N = FLATTENING / (2 - FLATTENING);
const N2 = N ** 2;
const N3 = N ** 3;
const N4 = N ** 4;
const ECCENTRICITY = Math.sqrt(FLATTENING * (2 - FLATTENING));
/** Radius of the circle as long as a meridian, times the scale on the central one. */
const SCALED_RADIUS_M = ((SCALE * EQUATOR_RADIUS_M) / (1 + N)) * (1 + N2 / 4 + N4 / 64);
/** Krüger's series to the fourth order. */
const ALPHA = [
  N / 2 - (2 * N2) / 3 + (5 * N3) / 16 + (41 * N4) / 180,
  (13 * N2) / 48 - (3 * N3) / 5 + (557 * N4) / 1440,
  (61 * N3) / 240 - (103 * N4) / 140,
  (49_561 * N4) / 161_280,
];

/**
 * Easting and northing in meters. Holds to a millimeter well past the 6 degrees of the zone, because tiles and areas run over its edge.
 * @param longitude Any turn of the globe: 180.5 and -179.5 are one place.
 */
export function utmForward(
  longitude: number,
  latitude: number,
  { number, south }: UtmZone,
): [eastingM: number, northingM: number] {
  const sine = Math.sin(latitude * RADIANS);
  // Tangent of the conformal latitude.
  const tangent = Math.sinh(Math.atanh(sine) - ECCENTRICITY * Math.atanh(ECCENTRICITY * sine));
  const fromCenter = (longitude - (number * 6 - 183)) * RADIANS;
  const xi = Math.atan2(tangent, Math.cos(fromCenter));
  const eta = Math.asinh(Math.sin(fromCenter) / Math.hypot(tangent, Math.cos(fromCenter)));
  let east = eta;
  let north = xi;
  for (const [index, alpha] of ALPHA.entries()) {
    const turns = 2 * (index + 1);
    east += alpha * Math.cos(turns * xi) * Math.sinh(turns * eta);
    north += alpha * Math.sin(turns * xi) * Math.cosh(turns * eta);
  }
  return [
    FALSE_EASTING_M + SCALED_RADIUS_M * east,
    (south ? FALSE_NORTHING_SOUTH_M : 0) + SCALED_RADIUS_M * north,
  ];
}
