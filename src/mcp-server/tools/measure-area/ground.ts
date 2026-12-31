/**
 * @fileoverview Turns the bands of one pass into the ground they show, and the ground into figures: of one pass, and of the change between two.
 * @module mcp-server/tools/measure-area/ground
 */

import type { SeriesSource } from '@/mcp-server/tools/measure-area/series.js';
import { areasByCode, type MeasuredArea } from '@/mcp-server/tools/shared/measured-area.js';
import {
  roundCelsius,
  roundIndex,
  roundKm2,
  roundPercent,
} from '@/mcp-server/tools/shared/outputs.js';
import { isClear, PIXEL_STATES, pixelStates } from '@/services/pixels/class-layers.js';
import { openWater } from '@/services/pixels/open-water.js';
import { normalizedDifference, summarizeIndex } from '@/services/raster/indices.js';
import { bytesFrom } from '@/services/raster/pixel-values.js';
import { toReflectance } from '@/services/raster/reflectance.js';
import { summarizeTemperature, thermalGround } from '@/services/raster/temperature.js';
import {
  MEASURE_METHODS,
  type MethodInput,
  THRESHOLDS,
} from '@/services/reference/reference-tables.js';
import type { BandValues, LayerName, LayerStack, Measure, Terrain } from '@/services/types.js';

/** What a cell of the area showed in one pass. */
const GROUND = {
  /** Outside the area, without data, or under cloud, haze, or shadow. */
  notMeasured: 0,
  clear: 1,
  /** Clear, and open water or snow, whichever is measured. */
  counted: 2,
} as const;

/** One pass on the measurement grid. */
export interface Ground {
  /** A value of `GROUND` for every cell. */
  codes: Uint8Array;
  /** Vegetation index, not a number where the ground was not measured. Present for `vegetation` alone. */
  index?: Float32Array;
  /** Stored temperatures. Only cells marked clear in codes have a value. */
  temperature?: BandValues;
  /** Clear share of the ground that is usually water, in percent. Present for `open_water` where the record has such ground. */
  usualWaterClear?: number;
}

/** Figures of one pass, rounded. */
export interface GroundFigures {
  clear_percent: number;
  km2?: number;
  mean?: number;
  mean_c?: number;
  median?: number;
  median_c?: number;
  p10?: number;
  p10_c?: number;
  p90?: number;
  p90_c?: number;
  percent_of_clear?: number;
  usual_water_clear_percent?: number;
}

/** Change between two passes over the ground clear in both, rounded. */
export interface GroundChange {
  change_km2?: number;
  common_clear_percent: number;
  from_km2?: number;
  median_change?: number;
  median_change_c?: number;
  to_km2?: number;
}

/** What a source supplies to a measure. */
export function measureInput(measure: Measure, source: SeriesSource): MethodInput {
  const input = MEASURE_METHODS[measure].inputs[source];
  if (!input) throw new Error(`${source} has no bands for ${measure}.`);
  return input;
}

/** Layers to read for a measure. The class layer comes last. */
export function layersOf(measure: Measure, source: SeriesSource): LayerName[] {
  const { layers } = measureInput(measure, source);
  return [...layers.filter((layer) => layer !== 'class'), 'class'];
}

/**
 * What a pass shows of the area.
 * @param stack The layers of `layersOf`, in that order.
 * @param terrain Used by `open_water` alone.
 */
export function groundOf(
  measure: Measure,
  source: SeriesSource,
  { bands, valid }: LayerStack,
  measured: MeasuredArea,
  terrain: Terrain = {},
): Ground {
  const { inside } = measured;
  if (measure === 'surface_temperature') return thermalGround({ bands, valid }, inside);
  const classes = bands.at(-1);
  if (!classes) throw new Error('A pass was read without its class layer.');
  const states = pixelStates(source, classes, valid);
  const codes = states.map((state, cell) =>
    isClear(state) && inside?.[cell] !== 0 ? GROUND.clear : GROUND.notMeasured,
  );
  if (measure === 'snow') {
    return { codes: counting(codes, (cell) => states[cell] === PIXEL_STATES.snow) };
  }
  const [first, second] = bands;
  if (!first || !second || bands.length < 3) throw new Error('A pass was read without a band.');
  const reflectances = [toReflectance(first, source), toReflectance(second, source)] as const;
  if (measure === 'vegetation') {
    return { codes, index: normalizedDifference(...reflectances, codes) };
  }
  const water = openWater(...reflectances, states, terrain);
  const usualWaterClear = clearShareOfUsualWater(codes, terrain, measured);
  return {
    codes: counting(codes, (cell) => water[cell] === 1),
    ...(usualWaterClear !== undefined && { usualWaterClear }),
  };
}

/** `Ground.usualWaterClear`, from the codes of the clear cells. */
function clearShareOfUsualWater(
  codes: Uint8Array,
  { occurrence }: Terrain,
  measured: MeasuredArea,
): number | undefined {
  if (!occurrence) return;
  const [clear, hidden] = [1, 2];
  const areas = areasByCode(
    measured,
    bytesFrom(codes, (code, cell) => {
      if ((occurrence[cell] ?? 0) < THRESHOLDS.usualWaterPercent) return 0;
      return code === GROUND.notMeasured ? hidden : clear;
    }),
  );
  const clearKm2 = areas.get(clear) ?? 0;
  const usualKm2 = clearKm2 + (areas.get(hidden) ?? 0);
  return usualKm2 > 0 ? (100 * clearKm2) / usualKm2 : undefined;
}

/** Figures of one pass. `undefined` when none of the area was clear. */
export function figuresOf(
  { codes, index, temperature, usualWaterClear }: Ground,
  measured: MeasuredArea,
): GroundFigures | undefined {
  const { clearKm2, countedKm2 } = tally(codes, measured);
  if (clearKm2 === 0) return;
  const clear_percent = roundPercent((100 * clearKm2) / measured.areaKm2);
  if (temperature) {
    const { mean, median, p10, p90 } = summarizeTemperature(temperature, codes);
    return {
      clear_percent,
      mean_c: roundCelsius(mean),
      median_c: roundCelsius(median),
      p10_c: roundCelsius(p10),
      p90_c: roundCelsius(p90),
    };
  }
  if (!index) {
    return {
      clear_percent,
      km2: roundKm2(countedKm2),
      percent_of_clear: roundPercent((100 * countedKm2) / clearKm2),
      ...(usualWaterClear !== undefined && {
        usual_water_clear_percent: roundPercent(usualWaterClear),
      }),
    };
  }
  const summary = summarizeIndex(index);
  return {
    clear_percent,
    ...(summary && {
      mean: roundIndex(summary.mean),
      median: roundIndex(summary.median),
      p10: roundIndex(summary.p10),
      p90: roundIndex(summary.p90),
    }),
  };
}

/** Change from one pass to a later one, counted only where both were clear. `undefined` when no ground was. */
export function changeBetween(
  from: Ground,
  to: Ground,
  measured: MeasuredArea,
): GroundChange | undefined {
  const common = (codes: Uint8Array, other: Uint8Array) =>
    codes.map((code, cell) => (other[cell] === GROUND.notMeasured ? GROUND.notMeasured : code));
  const before = common(from.codes, to.codes);
  const { clearKm2, countedKm2: fromKm2 } = tally(before, measured);
  if (clearKm2 === 0) return;
  const common_clear_percent = roundPercent((100 * clearKm2) / measured.areaKm2);
  if (from.temperature && to.temperature) {
    const first = summarizeTemperature(from.temperature, before);
    const last = summarizeTemperature(to.temperature, before);
    return { common_clear_percent, median_change_c: roundCelsius(last.median - first.median) };
  }
  if (from.index && to.index) {
    // `before` holds 1 where both passes were clear, which is the mask the summary takes.
    const first = summarizeIndex(from.index, before);
    const last = summarizeIndex(to.index, before);
    if (!first || !last) return;
    return { common_clear_percent, median_change: roundIndex(last.median - first.median) };
  }
  const { countedKm2: toKm2 } = tally(common(to.codes, from.codes), measured);
  return {
    common_clear_percent,
    from_km2: roundKm2(fromKm2),
    to_km2: roundKm2(toKm2),
    change_km2: roundKm2(toKm2 - fromKm2),
  };
}

/** The codes with the clear cells that pass the test marked as counted. */
function counting(codes: Uint8Array, isCounted: (cell: number) => boolean): Uint8Array {
  return codes.map((code, cell) =>
    code === GROUND.clear && isCounted(cell) ? GROUND.counted : code,
  );
}

function tally(
  codes: Uint8Array,
  measured: MeasuredArea,
): { clearKm2: number; countedKm2: number } {
  const areas = areasByCode(measured, codes);
  const countedKm2 = areas.get(GROUND.counted) ?? 0;
  return { countedKm2, clearKm2: (areas.get(GROUND.clear) ?? 0) + countedKm2 };
}
