/**
 * @fileoverview Turns the bands of a crop into the layers asked for: which band holds what, the Sentinel-2 offset, and which pixels count as data.
 * @module services/pixels/layer-values
 */

import {
  type ClassSource,
  PIXEL_STATES,
  packPlanetMask,
  pixelStates,
} from '@/services/pixels/class-layers.js';
import { assetOf } from '@/services/pixels/crop-requests.js';
import type { Crop } from '@/services/pixels/npy.js';
import { PLANET_MASK_BANDS } from '@/services/reference/reference-tables.js';
import type { BandValues, LayerName, SceneSource } from '@/services/types.js';

/** Layers of one source. */
export interface LayerChoice {
  readonly layers: readonly LayerName[];
  readonly source: SceneSource;
}

/** Bands of one file inside a crop. */
interface FileBands {
  readonly count: number;
  /** First role the file plays among the layers asked for. */
  readonly layer: LayerName;
  readonly start: number;
}

/** Arrays without values for a whole grid, one per band that `unpackCrop` returns. */
export function emptyBands({ layers, source }: LayerChoice, pixels: number): BandValues[] {
  return layers.flatMap((layer): BandValues[] => {
    if (layer === 'visual') return Array.from({ length: 3 }, () => new Uint8Array(pixels));
    if (source === 'sentinel-1') return [new Float32Array(pixels)];
    const isByte = layer === 'class' && source !== 'landsat';
    return [isByte ? new Uint8Array(pixels) : new Uint16Array(pixels)];
  });
}

/** Bands a crop of these layers holds, without the mask. */
export function bandsInCrop(choice: LayerChoice): number {
  return [...new Set(filesOf(choice))].reduce((sum, { count }) => sum + count, 0);
}

/**
 * The bands of `emptyBands` with values, and 1 for every pixel that is data. Ground that the class layer leaves out is no data.
 * @param crop Its arrays are changed when an offset is subtracted.
 * @param offset Subtracted from the reflectance bands. A result under 0 is held at 0.
 */
export function unpackCrop(
  choice: LayerChoice,
  crop: Crop,
  offset: number,
): { bands: BandValues[]; valid: Uint8Array } {
  const files = filesOf(choice);
  for (const { layer, start } of new Set(files)) {
    const isReflectance = layer !== 'visual' && layer !== 'class';
    if (isReflectance && offset > 0) subtract(crop.bands[start], offset);
  }
  const valid = Uint8Array.from(crop.mask, (value) => (value === 0 ? 0 : 1));
  const bands = files.flatMap(({ count, layer, start }) => {
    const own = crop.bands.slice(start, start + count);
    if (layer !== 'class') return own;
    // Only these three sources have a file for the role, which `assetOf` has checked.
    const source = choice.source as ClassSource;
    const classes = source === 'planet' ? packPlanetMask(own) : (own[0] ?? new Uint8Array());
    leaveOut(valid, pixelStates(source, classes, valid));
    return [classes];
  });
  return { bands, valid };
}

/** File of each layer, in the order of the layers. Layers in one file share one entry. */
function filesOf({ layers, source }: LayerChoice): FileBands[] {
  const files = new Map<string, FileBands>();
  let start = 0;
  return layers.map((layer) => {
    const asset = assetOf(source, layer);
    const known = files.get(asset);
    if (known) return known;
    const file = { count: bandCount(source, layer), layer, start };
    files.set(asset, file);
    start += file.count;
    return file;
  });
}

function bandCount(source: SceneSource, layer: LayerName): number {
  if (layer === 'visual') return 3;
  return layer === 'class' && source === 'planet' ? PLANET_MASK_BANDS.outside : 1;
}

function leaveOut(valid: Uint8Array, states: Uint8Array): void {
  for (let pixel = 0; pixel < states.length; pixel++) {
    if (states[pixel] === PIXEL_STATES.leftOut) valid[pixel] = 0;
  }
}

function subtract(values: BandValues | undefined, offset: number): void {
  if (!values) return;
  for (let pixel = 0; pixel < values.length; pixel++) {
    values[pixel] = Math.max(0, (values[pixel] ?? 0) - offset);
  }
}
