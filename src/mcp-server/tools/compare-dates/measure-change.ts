/**
 * @fileoverview Reads the bands a change method needs on both dates, works out the change, and measures it over the area.
 * @module mcp-server/tools/compare-dates/measure-change
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { BothSides } from '@/mcp-server/tools/compare-dates/sides.js';
import { areasByCode, clippedTo, measuredArea } from '@/mcp-server/tools/shared/measured-area.js';
import {
  readTerrain,
  type TerrainReading,
  type TerrainSources,
} from '@/mcp-server/tools/shared/terrain.js';
import { type Grid, measureGrid } from '@/services/geo/grid.js';
import { isClear, PIXEL_STATES, pixelStates } from '@/services/pixels/class-layers.js';
import { passAsRead } from '@/services/pixels/earth-search-copy.js';
import { openWater } from '@/services/pixels/open-water.js';
import { burnedArea, vegetationChange, waterChange } from '@/services/raster/change-detection.js';
import { grayBackdrop, paintReducedChangeMap, reduceGrid } from '@/services/raster/change-map.js';
import { normalizedDifference, summarizeIndex } from '@/services/raster/indices.js';
import { encodeJpeg } from '@/services/raster/jpeg-encoder.js';
import { bytesFrom, floatsFrom } from '@/services/raster/pixel-values.js';
import { newWaterByRadar } from '@/services/raster/radar-change.js';
import { toReflectance } from '@/services/raster/reflectance.js';
import {
  BACKDROP_STRETCH,
  CHANGE_CLASSES,
  CHANGE_EXCLUSIONS,
  CHANGE_METHODS,
  EXCLUSION_REASONS,
  LIMITS,
  type MethodInput,
} from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import { type CallBudget, untilOneFails } from '@/services/shared/call-budget.js';
import type {
  AreaCheck,
  BandPair,
  ChangeKind,
  ChangeResult,
  ExclusionReason,
  LayerName,
  Pass,
  Reflectance,
  ResolvedArea,
} from '@/services/types.js';

/** A pass and what was found over the area. */
export interface CheckedPass {
  readonly check: AreaCheck;
  readonly pass: Pass;
}

/** Change over an area. Shares are percent of the whole area, unrounded, and add to 100 with `comparedPercent`. */
export interface MeasuredChange {
  /** Every class of the method in table order, zero included. */
  readonly classesKm2: readonly number[];
  readonly comparedKm2: number;
  readonly comparedPercent: number;
  /** Every reason the method leaves ground out for, zero included. */
  readonly excluded: readonly { readonly percent: number; readonly reason: ExclusionReason }[];
  readonly grid: Grid;
  /** Grid of `mapJpeg`, reduced from `grid` when `sizePx` is smaller than its longest side. */
  readonly mapGrid: Grid;
  readonly mapJpeg: Uint8Array;
  /** Median index over the compared ground on each date, for `vegetation`. */
  readonly medians?: { readonly after: number; readonly before: number } | undefined;
  /** Both passes, with the service that supplied the bands. */
  readonly passes: BothSides<Pass>;
  /** The undated layers that `open_water` went by. */
  readonly terrain?: TerrainSources;
  /** Share of the area without elevation data, for `new_water_radar`. */
  readonly unknownSlopePercent?: number;
}

/** Change before it is measured. */
interface Detected {
  /** One gray value per pixel. */
  readonly backdrop: Uint8Array;
  readonly indexes?: BothSides<BandPair>;
  readonly passes: BothSides<Pass>;
  readonly result: ChangeResult;
  /** 1 where the elevation is known. */
  readonly slopeKnown?: Uint8Array;
  readonly terrain?: TerrainSources;
}

/** What every read of one measurement shares. */
interface Reading {
  readonly budget: CallBudget;
  readonly ctx: Context;
  readonly grid: Grid;
}

/** One optical date: the bands of the index and the state of every pixel. */
interface OpticalDate {
  readonly bands: readonly Reflectance[];
  readonly pass: Pass;
  readonly states: Uint8Array;
}

type OpticalKind = Exclude<ChangeKind, 'new_water_radar'>;
type OpticalSource = 'sentinel-2' | 'landsat';

/** Time kept back from the undated layers, for the figures, the map, and the answer. */
const CLOSING_MS = 5000;

/** `undated` is read for `open_water` alone. */
const DETECTORS: Readonly<
  Record<
    OpticalKind,
    (
      before: OpticalDate,
      after: OpticalDate,
      excluded: Uint8Array,
      undated?: TerrainReading,
    ) => ChangeResult
  >
> = {
  burned_area: (before, after, excluded) => burnedArea(pairOf(before), pairOf(after), excluded),
  vegetation: (before, after, excluded) =>
    vegetationChange(pairOf(before), pairOf(after), excluded),
  open_water: (before, after, excluded, undated) =>
    waterChange(waterOf(before, undated), waterOf(after, undated), excluded),
};

/** Which water a method leaves out. The burn index is noise on ground that was water before; NDVI on ground that is water on both dates. */
const LEAVES_OUT_WATER: Readonly<
  Record<OpticalKind, (wasWater: boolean, isWater: boolean) => boolean>
> = {
  burned_area: (wasWater) => wasWater,
  vegetation: (wasWater, isWater) => wasWater && isWater,
  open_water: () => false,
};

/**
 * Measures the change between two passes of one source. Runs inside the raster slot of the call.
 * @throws `source_unavailable`, `image_not_found`
 */
export async function measureChange(
  kind: ChangeKind,
  before: CheckedPass,
  after: CheckedPass,
  area: ResolvedArea,
  budget: CallBudget,
  ctx: Context,
  sizePx: number = LIMITS.defaultPicturePx,
): Promise<MeasuredChange> {
  const { source } = after.pass;
  const input = methodInput(kind, after.pass);
  const reading = { budget, ctx, grid: measureGrid(area, input.pixelM) };
  const isOptical = source === 'sentinel-2' || source === 'landsat';
  const detected =
    kind === 'new_water_radar' || !isOptical
      ? await detectNewWater(before, after, input, reading)
      : await detectOptical(kind, before, after, input, source, reading);
  return summarize(detected, area, reading.grid, sizePx);
}

/** What a source supplies to a method. Throws a plain `Error` when it supplies nothing, which the handler rules out before any pass is read. */
export function methodInput(kind: ChangeKind, { source }: Pick<Pass, 'source'>): MethodInput {
  const input = CHANGE_METHODS[kind].inputs[source];
  if (!input) throw new Error(`${source} does not supply ${kind}.`);
  return input;
}

async function detectOptical(
  kind: OpticalKind,
  before: CheckedPass,
  after: CheckedPass,
  { layers }: MethodInput,
  source: OpticalSource,
  reading: Reading,
): Promise<Detected> {
  // The map is drawn over near infrared, which the water index does not read.
  const nearInfrared = layers.find((layer) => layer === 'nir' || layer === 'nir_narrow');
  const layersAfter = nearInfrared ? layers : [...layers, 'nir_narrow' as const];
  const { ctx, grid } = reading;
  const [first, second, undated] = await untilOneFails(reading.budget, (budget) => {
    const shared = { budget, ctx, grid };
    const waitMs = Math.max(0, budget.remainingMs() - CLOSING_MS);
    return Promise.all([
      readOptical(before, layers, source, shared),
      readOptical(after, layersAfter, source, shared),
      kind === 'open_water' ? readTerrain(grid, waitMs, budget, ctx) : undefined,
    ]);
  });
  const excluded = excludedGround(kind, first.states, second.states);
  const backdropBand = second.bands[layersAfter.indexOf(nearInfrared ?? 'nir_narrow')];
  return {
    passes: { before: first.pass, after: second.pass },
    result: DETECTORS[kind](first, second, excluded, undated),
    backdrop: grayBackdrop(backdropBand ?? new Float32Array(), BACKDROP_STRETCH.nir),
    ...(undated && { terrain: undated }),
    ...(kind === 'vegetation' && {
      indexes: { before: pairOf(first), after: pairOf(second) },
    }),
  };
}

async function readOptical(
  { check, pass }: CheckedPass,
  layers: readonly LayerName[],
  source: OpticalSource,
  { budget, ctx, grid }: Reading,
): Promise<OpticalDate> {
  const wanted = [...layers, 'class'] as const;
  const stack = await getServices().pixels.readLayers(pass, check, grid, wanted, budget, ctx);
  const { bands, valid } = stack;
  return {
    pass: passAsRead(pass, check, stack),
    states: pixelStates(source, bands[layers.length] ?? new Uint8Array(), valid),
    bands: bands.slice(0, layers.length).map((band) => toReflectance(band, source)),
  };
}

/**
 * Exclusion code of every pixel, by one rule for both dates: the first reason that applies on either, in the order of `EXCLUSION_REASONS`.
 *
 * Snow on one date changes every index by more than fire, harvest, or a flood does, and it hides whether a lake below it is still there.
 */
function excludedGround(kind: OpticalKind, before: Uint8Array, after: Uint8Array): Uint8Array {
  const [cloud, noData] = [codeOf('cloud'), codeOf('no_data')];
  const [water, snow] = [codeOf('water'), codeOf('snow')];
  const isHidden = (state: number) => !isClear(state) && state !== PIXEL_STATES.leftOut;
  const leavesOutWater = LEAVES_OUT_WATER[kind];
  return bytesFrom(before, (first, pixel) => {
    const second = after[pixel] ?? PIXEL_STATES.leftOut;
    if (isHidden(first) || isHidden(second)) return cloud;
    if (!isClear(first) || !isClear(second)) return noData;
    if (leavesOutWater(first === PIXEL_STATES.water, second === PIXEL_STATES.water)) return water;
    return first === PIXEL_STATES.snow || second === PIXEL_STATES.snow ? snow : 0;
  });
}

async function detectNewWater(
  before: CheckedPass,
  after: CheckedPass,
  { layers }: MethodInput,
  { budget, ctx, grid }: Reading,
): Promise<Detected> {
  const { pixels } = getServices();
  const read = ({ check, pass }: CheckedPass) =>
    pixels.readLayers(pass, check, grid, layers, budget, ctx);
  // The two undated layers cover different ground, so each is read by itself.
  const [first, second, seasonality, elevation] = await Promise.all([
    read(before),
    read(after),
    pixels.readStatic(['water_seasonality'], grid, budget, ctx),
    pixels.readStatic(['elevation'], grid, budget, ctx),
  ]);
  const result = newWaterByRadar({
    before: first,
    after: second,
    elevation: new Float32Array(elevation.bands[0] ?? []),
    elevationValid: elevation.valid,
    grid,
    seasonality: new Uint8Array(seasonality.bands[0] ?? []),
  });
  const decibels = floatsFrom(
    second.bands[0] ?? new Float32Array(),
    (power) => 10 * Math.log10(power),
  );
  return {
    passes: { before: before.pass, after: after.pass },
    result,
    backdrop: grayBackdrop(decibels, BACKDROP_STRETCH.vh),
    slopeKnown: elevation.valid,
  };
}

/** Measures the change over the geometry of the area, or over its box without one. */
function summarize(
  { backdrop, indexes, passes, result, slopeKnown, terrain }: Detected,
  area: ResolvedArea,
  grid: Grid,
  sizePx: number,
): MeasuredChange {
  const { classes, excluded, kind } = result;
  const measured = measuredArea(area, grid);
  const { inside } = measured;
  const areasOf = (codes: Uint8Array) => areasByCode(measured, codes);
  const groundKm2 = areasOf(excluded);
  const totalKm2 = groundKm2.values().reduce((sum, km2) => sum + km2, 0);
  const percentOf = (km2 = 0) => (100 * km2) / totalKm2;
  const comparedKm2 = groundKm2.get(0) ?? 0;
  const classKm2 = areasOf(classes);

  const compared = excluded.map((code, pixel) => (code === 0 && inside?.[pixel] !== 0 ? 1 : 0));
  const medianOf = ({ a, b }: BandPair) =>
    summarizeIndex(normalizedDifference(a, b, compared))?.median;
  const medianBefore = indexes && medianOf(indexes.before);
  const medianAfter = indexes && medianOf(indexes.after);
  const { jpeg: mapJpeg, mapGrid } = drawMap(result, backdrop, inside, grid, sizePx);
  return {
    grid,
    mapGrid,
    passes,
    comparedKm2,
    comparedPercent: percentOf(comparedKm2),
    classesKm2: CHANGE_CLASSES[kind].map((_, index) => classKm2.get(index + 1) ?? 0),
    excluded: CHANGE_EXCLUSIONS[kind].map((reason) => ({
      reason,
      percent: percentOf(groundKm2.get(codeOf(reason))),
    })),
    mapJpeg,
    ...(medianBefore !== undefined &&
      medianAfter !== undefined && { medians: { before: medianBefore, after: medianAfter } }),
    ...(terrain && { terrain }),
    ...(slopeKnown && { unknownSlopePercent: percentOf(areasOf(slopeKnown).get(0)) }),
  };
}

/** The map of the box. Outside a geometry it shows the backdrop alone, so that the colors match the figures. */
function drawMap(
  { classes, excluded, kind }: ChangeResult,
  backdrop: Uint8Array,
  inside: Uint8Array | undefined,
  grid: Grid,
  sizePx: number,
): { jpeg: Uint8Array; mapGrid: Grid } {
  const shown = {
    kind,
    classes: clippedTo(classes, inside),
    excluded: clippedTo(excluded, inside),
  };
  const mapGrid = reduceGrid(grid, sizePx);
  const rgb = paintReducedChangeMap(shown, backdrop, grid, mapGrid);
  return {
    mapGrid,
    jpeg: encodeJpeg(rgb, mapGrid.width, mapGrid.height, LIMITS.mapQuality),
  };
}

/** The two bands of the index, which come first in every method. */
function pairOf({ bands: [a, b] }: OpticalDate): BandPair {
  if (!a || !b) throw new Error('An index needs two bands.');
  return { a, b };
}

/** 1 for the pixels of open water on one date. */
function waterOf(date: OpticalDate, undated?: TerrainReading): Uint8Array {
  const { a: green, b: shortwave } = pairOf(date);
  return openWater(green, shortwave, date.states, undated?.at(date.pass.takenAt) ?? {});
}

/** Code of a reason in `ChangeResult.excluded`. */
function codeOf(reason: ExclusionReason): number {
  return EXCLUSION_REASONS.indexOf(reason) + 1;
}
