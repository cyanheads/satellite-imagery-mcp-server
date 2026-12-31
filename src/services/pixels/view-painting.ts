/**
 * @fileoverview What each view is made of: the layers it reads, the stored values shown as black and white, and the picture painted from merged layers.
 * @module services/pixels/view-painting
 */

import { floatsFrom } from '@/services/raster/pixel-values.js';
import { stretchBand } from '@/services/raster/stretch.js';
import {
  LAYER_ASSETS,
  REFLECTANCE_ENCODING,
  VIEW_CHANNELS,
  type ViewChannel,
} from '@/services/reference/reference-tables.js';
import type { BandValues, LayerName, LayerStack, SceneSource, View } from '@/services/types.js';

/** Layers a view reads from a source. A source with its own true color image shows that one unchanged, and NAIP takes its infrared view from the same file. */
export function layersOfView(source: SceneSource, view: Exclude<View, 'temperature'>): LayerName[] {
  const isReady = LAYER_ASSETS[source].visual && (view === 'natural' || source === 'naip');
  return isReady ? ['visual'] : VIEW_CHANNELS[view].map(({ layer }) => layer);
}

/**
 * Stored values that a channel shows as 0 and 255, whole numbers for reflectance and decibels for radar.
 * The crop service and `paintView` both stretch between these, which makes their pictures equally bright.
 * @param offset The record's own, when the values still carry it.
 */
export function channelLimits(
  source: SceneSource,
  { hi, lo }: ViewChannel,
  offset = 0,
): [lo: number, hi: number] {
  if (source !== 'sentinel-2' && source !== 'landsat') return [lo, hi];
  const { add, scale } = REFLECTANCE_ENCODING[source];
  const stored = (reflectance: number) => Math.round((reflectance + add) / scale) + offset;
  return [stored(lo), stored(hi)];
}

/**
 * Interleaved RGB of a view. Pixels without data are black.
 * @param stack The layers of `layersOfView`, in that order, with Sentinel-2 values free of their offset.
 */
export function paintView(
  source: SceneSource,
  view: Exclude<View, 'temperature'>,
  { bands, grid }: LayerStack,
): Uint8Array {
  const rgb = new Uint8Array(3 * grid.width * grid.height);
  if (layersOfView(source, view)[0] === 'visual') {
    for (const [channel, band] of bands.entries()) {
      for (let pixel = 0; pixel < band.length; pixel++) rgb[3 * pixel + channel] = band[pixel] ?? 0;
    }
    return rgb;
  }
  for (const channel of [0, 1, 2] as const) {
    // Radar is one gray channel, shown in all three colors.
    const index = view === 'radar' ? 0 : channel;
    const shown = VIEW_CHANNELS[view][index];
    const band = bands[index];
    if (!shown || !band) continue;
    const [lo, hi] = channelLimits(source, shown);
    stretchBand(view === 'radar' ? decibels(band) : band, lo, hi, rgb, channel);
  }
  return rgb;
}

/** Linear power in decibels. Power of 0 gives minus infinity, which is drawn black. */
function decibels(power: BandValues): Float32Array {
  return floatsFrom(power, (value) => 10 * Math.log10(value));
}
