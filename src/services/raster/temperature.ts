/**
 * @fileoverview Landsat Collection 2 surface temperatures on clear ground.
 * @module services/raster/temperature
 */

import { isClear, pixelStates } from '@/services/pixels/class-layers.js';
import {
  MAP_NO_DATA_COLOR,
  TEMPERATURE_COLORS,
  TEMPERATURE_ENCODING,
} from '@/services/reference/reference-tables.js';
import type {
  BandValues,
  CatalogRecord,
  IndexSummary,
  LayerName,
  LayerStack,
} from '@/services/types.js';

/** Landsat passes group a single sensor. The associated thermal band changes at Landsat 8. */
export function temperatureLayers(records: readonly CatalogRecord[]): LayerName[] {
  const asset = records[0]?.thermalAsset;
  if (!asset) throw new Error('A temperature pass needs a thermal asset.');
  return [asset, 'class'];
}

function celsius(raw: number): number {
  const { scale, offsetK, freezingK } = TEMPERATURE_ENCODING;
  return raw * scale + offsetK - freezingK;
}

/** The same validity and cloud mask for maps and series. */
export function thermalGround(
  { bands, valid }: Pick<LayerStack, 'bands' | 'valid'>,
  inside?: Uint8Array,
) {
  const [temperature, classes] = bands;
  if (!temperature || !classes)
    throw new Error('Surface temperature needs both temperature and pixel QA.');
  const states = pixelStates('landsat', classes, valid);
  const codes = states.map((state, pixel) =>
    isClear(state) && inside?.[pixel] !== 0 && temperature[pixel] ? 1 : 0,
  );
  return { codes, temperature };
}

/** Mean and interpolated percentiles in Celsius. The mask must contain at least one valid pixel. */
export function summarizeTemperature(values: BandValues, codes: Uint8Array): IndexSummary {
  const sorted = values.filter((_, i) => codes[i] === 1).sort();
  const at = (place: number) => {
    const value = sorted[place];
    if (value === undefined) throw new Error('No valid temperature sample.');
    return value;
  };
  const percentile = (fraction: number) => {
    const place = (sorted.length - 1) * fraction;
    const low = at(Math.floor(place));
    return celsius(low + (at(Math.ceil(place)) - low) * (place % 1));
  };
  let sum = 0;
  for (const value of sorted) sum += value;
  return {
    mean: celsius(sum / sorted.length),
    median: percentile(0.5),
    p10: percentile(0.1),
    p90: percentile(0.9),
  };
}

const palette = TEMPERATURE_COLORS.map(({ belowC, color }) => ({
  belowC,
  rgb: Number.parseInt(color.slice(1), 16),
}));
const noData = Number.parseInt(MAP_NO_DATA_COLOR.slice(1), 16);

/** Fixed colors across dates. Unmeasured cells retain a distinct legend color. */
export function paintTemperature(stack: LayerStack): Uint8Array {
  const { codes, temperature } = thermalGround(stack);
  const rgb = new Uint8Array(codes.length * 3);
  for (const [i, raw] of temperature.entries()) {
    const degrees = celsius(raw);
    const color = codes[i] ? palette.find(({ belowC }) => degrees < belowC)?.rgb : undefined;
    const value = color ?? noData;
    rgb[3 * i] = value >> 16;
    rgb[3 * i + 1] = value >> 8;
    rgb[3 * i + 2] = value;
  }
  return rgb;
}
