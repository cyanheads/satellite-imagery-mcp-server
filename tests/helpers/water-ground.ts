/**
 * @fileoverview Kinds of ground the open water rule tells apart, with values that real passes gave for them, and a strait across the 180° meridian that holds two of them.
 *
 * ```ts
 * serve([sentinel2('2020-07-16', { paint: eastHalf('sentinel-2', GLINTING_LAKE) })], below(GLINTING_LAKE));
 * ```
 * @module tests/helpers/water-ground
 */

import type { Bbox } from '@/services/types.js';
import { catalogOf, PLANETARY } from './catalog.js';
import type { FakeNetwork } from './fake-network.js';
import { stored, storedByLandsat, strips } from './measuring.js';
import {
  elevationTile,
  type Paint,
  painted,
  recordTile,
  servePainted,
  type Undated,
} from './painted-scenes.js';
import { renderer } from './renderer.js';

/** Satellites that open water is measured from. */
export type WaterSource = 'landsat' | 'sentinel-2';

type Bands = readonly [green: number, shortwave: number];

/** Ground as the passes and the undated layers show it. */
export interface WaterGround {
  /** Reflectance in green and shortwave infrared 1. */
  bands: Readonly<Record<WaterSource, Bands>>;
  /** True when the source's own class layer calls it water. */
  isClassed: boolean;
  /** Percent of the observations with water. 255 is no figure. */
  occurrence: number;
  /** Fall to the south. Negative ground rises to the south, so it faces north. */
  slopePercent: number;
  /** Code of the transitions layer. */
  transition: number;
}

const both = (bands: Bands) => ({ landsat: bands, 'sentinel-2': bands });

/** Lake Tahoe on 2025-01-15 with Sentinel-2 and on 2025-07-15 with Landsat. */
export const GLINTING_LAKE: WaterGround = {
  bands: { 'sentinel-2': [-0.0076, -0.0024], landsat: [0.0073, 0.009] },
  isClassed: true,
  occurrence: 90,
  slopePercent: 0,
  transition: 1,
};
/** The Bahamas. The record has no figure for the open sea and calls it permanent. */
export const GLINTING_SEA: WaterGround = {
  ...GLINTING_LAKE,
  bands: both([0.0053, 0.0069]),
  occurrence: 255,
};
/** The Dolomites on 2024-12-13. */
export const SHADED_SLOPE: WaterGround = {
  bands: both([0.0819, 0.0122]),
  isClassed: false,
  occurrence: 0,
  slopePercent: 52,
  transition: 0,
};
/** Fields near Valencia on 2024-10-30. */
export const FLOOD: WaterGround = {
  bands: both([0.1565, 0.0794]),
  isClassed: false,
  occurrence: 5,
  slopePercent: 0.5,
  transition: 9,
};
/** Clear dark water between steep banks. */
export const GORGE_RIVER: WaterGround = {
  bands: both([0.06, 0.01]),
  isClassed: false,
  occurrence: 95,
  slopePercent: 52,
  transition: 1,
};
/** The upper shore of Lake Powell on 1999-09-08, when the lake was full. */
export const FULL_RESERVOIR: WaterGround = {
  bands: both([0.0348, 0.014]),
  isClassed: false,
  occurrence: 10,
  slopePercent: 12,
  transition: 5,
};
/** The reservoir of the Grand Ethiopian Renaissance Dam in January 2025, on hills that held no water up to 2020. */
export const NEW_RESERVOIR: WaterGround = {
  bands: { 'sentinel-2': [0.0296, 0.0098], landsat: [0.0196, 0.0079] },
  isClassed: true,
  occurrence: 0,
  slopePercent: 12,
  transition: 0,
};
/** A slope that faces north in winter and that the source calls water: beside the Jinsha River on 2023-01-09 with Landsat. */
export const SHADE_CLASSED_AS_WATER: WaterGround = {
  bands: both([0.0171, 0.0116]),
  isClassed: true,
  occurrence: 0,
  slopePercent: -52,
  transition: 0,
};
/** Dry fields. */
export const LAND: WaterGround = {
  bands: both([0.08, 0.2]),
  isClassed: false,
  occurrence: 0,
  slopePercent: 0,
  transition: 0,
};

const STORAGE = {
  'sentinel-2': { files: ['B03', 'B11', 'SCL'], land: 4, store: stored, water: 6 },
  landsat: {
    files: ['green', 'swir16', 'qa_pixel'],
    land: 21_824,
    store: storedByLandsat,
    water: 21_952,
  },
} as const;

/** Values of the files of a pass that shows one kind of ground everywhere. */
export function filesOf(source: WaterSource, ground: WaterGround): Record<string, number> {
  const { files, land, store, water } = STORAGE[source];
  const [green, shortwave] = ground.bands[source];
  const values = [store(green), store(shortwave), ground.isClassed ? water : land];
  return Object.fromEntries(files.map((file, index) => [file, values[index] ?? 0]));
}

/** Paint of a pass over `SQUARE` that shows the ground in the east half, 2.00 square kilometers, and dry fields in the west half. */
export function eastHalf(source: WaterSource, ground: WaterGround): Record<string, Paint> {
  const [land, shown] = [filesOf(source, LAND), filesOf(source, ground)];
  return Object.fromEntries(
    Object.entries(land).map(([file, value]) => [
      file,
      strips([50, value], [100, shown[file] ?? 0]),
    ]),
  );
}

/** The undated layers below that pass. All of the square falls to the south with the slope of the ground. */
export function below({ occurrence, slopePercent, transition }: WaterGround): Undated {
  return {
    occurrence: strips([50, 0], [100, occurrence]),
    transitions: strips([50, 0], [100, transition]),
    // One percent of the way to the south is 20 m.
    elevation: (_, south) => -0.2 * slopePercent * south,
  };
}

/** A box of 3.2 by 2.2 km beside Taveuni, Fiji. Two thirds of it lie west of the 180° meridian: 71 of the 106 columns of a Landsat grid. */
export const STRAIT: Bbox = [179.98, -16.82, -179.99, -16.8];

/**
 * Serves Landsat passes over `STRAIT`, each of one scene on either side of the meridian. The undated layers show a lake in the west and a steep slope in the east.
 * @param wetDay The west glints, and the east lies in shade.
 * @param dryDay Both sides are dry fields.
 */
export function serveStrait(network: FakeNetwork, wetDay: string, dryDay?: string): void {
  const [west, east] = [
    [179, -17, 180, -16],
    [-180, -17, -179, -16],
  ] as const;
  const passOn = (day: string, inWest: WaterGround, inEast: WaterGround) => {
    const date = day.replaceAll('-', '');
    return [
      { box: west, ground: inWest, id: `LC08_L2SP_074072_${date}_02_T1` },
      { box: east, ground: inEast, id: `LC08_L2SP_074073_${date}_02_T1` },
    ].map(({ box, ground, id }) =>
      painted('landsat', day, { id, outline: box, paint: filesOf('landsat', ground) }),
    );
  };
  const scenes = [
    ...passOn(wetDay, GLINTING_LAKE, SHADED_SLOPE),
    ...(dryDay ? passOn(dryDay, LAND, LAND) : []),
  ];
  const undated = renderer(({ asset }, longitude, latitude) => {
    const { occurrence, slopePercent, transition } = longitude > 0 ? GLINTING_LAKE : SHADED_SLOPE;
    // One degree of latitude is 110.65 km here.
    if (asset === 'data') return (slopePercent / 100) * 110_650 * (latitude + 17);
    return asset === 'transitions' ? transition : occurrence;
  });
  servePainted(network, scenes, { crops: () => undated });
  network.on(
    PLANETARY,
    catalogOf([
      ...scenes.map(({ item }) => item),
      recordTile('170E_10Sv1_3_2020', [170, -20, 180, -10]),
      recordTile('180W_10Sv1_3_2020', [-180, -20, -170, -10]),
      elevationTile('Copernicus_DSM_COG_10_S17_00_E179_00_DEM', west),
      elevationTile('Copernicus_DSM_COG_10_S17_00_W180_00_DEM', east),
    ]),
  );
}
