/**
 * @fileoverview What the class layers of Sentinel-2, Landsat, and Planet say about each pixel, in one set of states for all three.
 * @module services/pixels/class-layers
 */

import { bytesFrom } from '@/services/raster/pixel-values.js';
import {
  LANDSAT_QA_BITS,
  LAYER_ASSETS,
  PLANET_MASK_BANDS,
  SENTINEL_2_CLASSES,
} from '@/services/reference/reference-tables.js';
import type { BandValues, Pass } from '@/services/types.js';

/** States of a pixel. `water`, `snow`, and `unclassified` are clear ground too: test for clear ground with `isClear`. */
export const PIXEL_STATES = {
  /** No data, a defective pixel, or a code the source does not define. */
  leftOut: 0,
  /** Clear ground that is neither water nor snow. */
  clear: 1,
  water: 2,
  snow: 3,
  cloud: 4,
  haze: 5,
  shadow: 6,
  /** Ground that Sentinel-2's classifier could not tell. */
  unclassified: 7,
} as const;

/** One value of `PIXEL_STATES`. */
export type PixelState = (typeof PIXEL_STATES)[keyof typeof PIXEL_STATES];

/** Sources with a class layer. */
export type ClassSource = 'sentinel-2' | 'landsat' | 'planet';

/** State of every code a source can store. Worked out once per source. */
const stateTables = new Map<ClassSource, Uint8Array>();

const CODES: Readonly<Record<ClassSource, number>> = {
  'sentinel-2': 256,
  landsat: 65_536,
  planet: 256,
};

/** The source as one that has a class layer, when every record of the pass comes with it. Some Planet scenes lack the file. */
export function classSourceOf({
  records,
  source,
}: Pick<Pass, 'records' | 'source'>): ClassSource | undefined {
  switch (source) {
    case 'sentinel-2':
    case 'landsat':
      return source;
    case 'planet': {
      const asset = LAYER_ASSETS.planet.class ?? '';
      return records.every(({ assets }) => assets.has(asset)) ? source : undefined;
    }
    default:
      return;
  }
}

/**
 * State of every pixel, as a value of `PIXEL_STATES`.
 * @param classes The `class` layer as `PixelService.readLayers` returns it.
 * @param valid `LayerStack.valid` of the same read. Pixels with 0 are left out.
 */
export function pixelStates(
  source: ClassSource,
  classes: BandValues,
  valid: Uint8Array,
): Uint8Array {
  const table = stateTable(source);
  return bytesFrom(classes, (code, pixel) =>
    valid[pixel] === 1 ? (table[code] ?? PIXEL_STATES.leftOut) : PIXEL_STATES.leftOut,
  );
}

const CLEAR_STATES: ReadonlySet<number | undefined> = new Set([
  PIXEL_STATES.clear,
  PIXEL_STATES.water,
  PIXEL_STATES.snow,
  PIXEL_STATES.unclassified,
]);

/** True for clear ground, with water, snow, and unclassified ground: the pixels a measurement uses. */
export function isClear(state: number | undefined): boolean {
  return CLEAR_STATES.has(state);
}

/**
 * Packs the eight bands of Planet's mask into one value per pixel, the form of a `class` layer for that source. Bit n - 1 stands for band n.
 * Band 7 is a confidence in percent and is left out.
 */
export function packPlanetMask(bands: readonly BandValues[]): Uint8Array {
  const { clear, cloud, haze, outside, shadow } = PLANET_MASK_BANDS;
  const packed = new Uint8Array(bands[0]?.length ?? 0);
  for (const number of [...clear, ...shadow, ...haze, ...cloud]) {
    const band = bands[number - 1] ?? [];
    for (let pixel = 0; pixel < packed.length; pixel++) {
      if (band[pixel]) packed[pixel] = (packed[pixel] ?? 0) | bitOfBand(number);
    }
  }
  // This band flags several defects in one value, of which the lowest bit means outside the scene.
  const flags = bands[outside - 1] ?? [];
  for (let pixel = 0; pixel < packed.length; pixel++) {
    if ((flags[pixel] ?? 0) & 1) packed[pixel] = (packed[pixel] ?? 0) | bitOfBand(outside);
  }
  return packed;
}

function stateTable(source: ClassSource): Uint8Array {
  const known = stateTables.get(source);
  if (known) return known;
  const stateOf = { 'sentinel-2': sentinel2State, landsat: landsatState, planet: planetState }[
    source
  ];
  const table = Uint8Array.from({ length: CODES[source] }, (_, code) => stateOf(code));
  stateTables.set(source, table);
  return table;
}

function sentinel2State(code: number): PixelState {
  const { clear, cloud, haze, shadow, snow, unclassified, water } = SENTINEL_2_CLASSES;
  const isIn = (codes: readonly number[]) => codes.includes(code);
  if (code === water) return PIXEL_STATES.water;
  if (code === snow) return PIXEL_STATES.snow;
  if (code === unclassified) return PIXEL_STATES.unclassified;
  if (isIn(clear)) return PIXEL_STATES.clear;
  if (isIn(cloud)) return PIXEL_STATES.cloud;
  if (isIn(haze)) return PIXEL_STATES.haze;
  return isIn(shadow) ? PIXEL_STATES.shadow : PIXEL_STATES.leftOut;
}

function landsatState(code: number): PixelState {
  const { cloud, haze, leftOut, shadow, snow, water } = LANDSAT_QA_BITS;
  const hasAny = (bits: readonly number[]) => bits.some((bit) => (code >> bit) & 1);
  if (hasAny(leftOut)) return PIXEL_STATES.leftOut;
  if (hasAny(cloud)) return PIXEL_STATES.cloud;
  if (hasAny(haze)) return PIXEL_STATES.haze;
  if (hasAny(shadow)) return PIXEL_STATES.shadow;
  if (hasAny([snow])) return PIXEL_STATES.snow;
  return hasAny([water]) ? PIXEL_STATES.water : PIXEL_STATES.clear;
}

/** Reads a packed mask. */
function planetState(code: number): PixelState {
  const { clear, cloud, haze, outside, shadow } = PLANET_MASK_BANDS;
  const hasAny = (bands: readonly number[]) => bands.some((band) => code & bitOfBand(band));
  if (hasAny([outside])) return PIXEL_STATES.leftOut;
  if (hasAny(cloud)) return PIXEL_STATES.cloud;
  if (hasAny(haze)) return PIXEL_STATES.haze;
  if (hasAny(shadow)) return PIXEL_STATES.shadow;
  return hasAny(clear) ? PIXEL_STATES.clear : PIXEL_STATES.leftOut;
}

function bitOfBand(band: number): number {
  return 1 << (band - 1);
}
