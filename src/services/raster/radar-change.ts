/**
 * @fileoverview Ground newly dark to radar, by UN-SPIDER's recommended practice for Sentinel-1.
 * @module services/raster/radar-change
 */

import { boxSidesKm, type Grid } from '@/services/geo/grid.js';
import { LIMIT_SLACK } from '@/services/raster/indices.js';
import { dropSmallGroups } from '@/services/raster/pixel-groups.js';
import { EXCLUSION_REASONS, THRESHOLDS } from '@/services/reference/reference-tables.js';
import type { BandValues, ChangeResult, LayerStack, RadarChangeInput } from '@/services/types.js';

/** Where the cells of a grid lie on the ground, in meters. */
interface CellSpacing {
  /** Distance of each row's center from the north edge. */
  readonly southM: Float64Array;
  /** Width of a cell in each row. */
  readonly widthM: Float64Array;
}

/** Codes in `ChangeResult.excluded`. */
const NO_DATA = EXCLUSION_REASONS.indexOf('no_data') + 1;
const PERMANENT_WATER = EXCLUSION_REASONS.indexOf('permanent_water') + 1;
const STEEP_TERRAIN = EXCLUSION_REASONS.indexOf('steep_terrain') + 1;

/** Ground size of one elevation pixel in meters. A slope between two points closer than that says more about the grid than about the ground. */
const ELEVATION_PIXEL_M = 30;

/** Keeps a cell whose center lies on the smoothing radius inside it, whichever way its distance was rounded. */
const RADIUS_SLACK_M = 0.001;

/**
 * Marks ground whose VH backscatter fell between two passes of one orbit. Smooths each date over `THRESHOLDS.radarSmoothingM`, leaves out permanent water and steep slopes, keeps ratios above `THRESHOLDS.radarRatio`, and drops groups of `THRESHOLDS.radarGroupPixels` pixels or fewer.
 *
 * A pixel is `no_data` when either date is masked or not above 0. Ground without elevation data is judged, not left out.
 */
export function newWaterByRadar(input: RadarChangeInput): ChangeResult {
  const spacing = cellSpacing(input.grid);
  const excluded = excludedGround(input, spacing);
  const darker = darkerGround(input, spacing, excluded);
  // The kind has a single class, so a mask already holds its code.
  const classes = dropSmallGroups(darker, input.grid.width, THRESHOLDS.radarGroupPixels);
  return { kind: 'new_water_radar', classes, excluded };
}

/** Exclusion code of every pixel: the first reason that applies, in the order of `EXCLUSION_REASONS`. */
function excludedGround(input: RadarChangeInput, spacing: CellSpacing): Uint8Array {
  const { after, before, grid, seasonality } = input;
  const vhBefore = vhOf(before);
  const vhAfter = vhOf(after);
  const excluded = new Uint8Array(grid.width * grid.height);
  for (let row = 0; row < grid.height; row++) {
    for (let column = 0; column < grid.width; column++) {
      const pixel = row * grid.width + column;
      const months = seasonality[pixel] ?? 0;
      const measured =
        before.valid[pixel] === 1 &&
        after.valid[pixel] === 1 &&
        (vhBefore[pixel] ?? 0) > 0 &&
        (vhAfter[pixel] ?? 0) > 0;
      if (!measured) {
        excluded[pixel] = NO_DATA;
      } else if (months >= THRESHOLDS.permanentWaterMonths && months <= THRESHOLDS.waterMonthsMax) {
        excluded[pixel] = PERMANENT_WATER;
      } else if (slopePercent(input, spacing, row, column) > THRESHOLDS.maxSlopePercent) {
        excluded[pixel] = STEEP_TERRAIN;
      }
    }
  }
  return excluded;
}

/**
 * Slope by central differences over ground distance, from one elevation pixel on each side whatever the size of a cell, so that the share of steep ground does not depend on the grid. Near an edge of the grid the difference is shorter, and beside a pixel without elevation it starts at the pixel itself.
 * 0 for a pixel without elevation.
 */
function slopePercent(
  { elevation, elevationValid, grid }: RadarChangeInput,
  { southM, widthM }: CellSpacing,
  row: number,
  column: number,
): number {
  const { height, width } = grid;
  const pixel = row * width + column;
  if (elevationValid[pixel] !== 1) return 0;
  const columns = cellsPerElevationPixel(widthM[row] ?? 0);
  const rows = cellsPerElevationPixel(((southM.at(-1) ?? 0) - (southM[0] ?? 0)) / (height - 1));
  /** Cells to go in one direction, at most `free`, or 0 when no elevation is known there. */
  const reach = (cells: number, free: number, step: number): number => {
    const distance = Math.min(cells, free);
    return elevationValid[pixel + distance * step] === 1 ? distance : 0;
  };
  const west = reach(columns, column, -1);
  const east = reach(columns, width - 1 - column, 1);
  const north = reach(rows, row, -width);
  const south = reach(rows, height - 1 - row, width);
  const riseEast = (elevation[pixel + east] ?? 0) - (elevation[pixel - west] ?? 0);
  const riseSouth =
    (elevation[pixel + south * width] ?? 0) - (elevation[pixel - north * width] ?? 0);
  const runEastM = (west + east) * (widthM[row] ?? 0);
  const runSouthM = (southM[row + south] ?? 0) - (southM[row - north] ?? 0);
  const slopeEast = runEastM > 0 ? riseEast / runEastM : 0;
  const slopeSouth = runSouthM > 0 ? riseSouth / runSouthM : 0;
  return 100 * Math.sqrt(slopeEast * slopeEast + slopeSouth * slopeSouth);
}

function cellsPerElevationPixel(cellM: number): number {
  return cellM > 0 ? Math.max(1, Math.round(ELEVATION_PIXEL_M / cellM)) : 1;
}

/**
 * 1 for compared ground that is newly dark, else 0. The power of each date is first averaged over the pixels whose centers lie within `THRESHOLDS.radarSmoothingM`.
 * Pixels without data on either date count toward neither average, so both cover the same ground.
 */
function darkerGround(
  { after, before, grid }: RadarChangeInput,
  { southM, widthM }: CellSpacing,
  excluded: Uint8Array,
): Uint8Array {
  const { height, width } = grid;
  const measured = excluded.map((code) => (code === NO_DATA ? 0 : 1));
  const totalsBefore = totalsAlongRows(vhOf(before), measured, width);
  const totalsAfter = totalsAlongRows(vhOf(after), measured, width);
  const totalsMeasured = totalsAlongRows(measured, measured, width);

  const radiusM = THRESHOLDS.radarSmoothingM + RADIUS_SLACK_M;
  const darker = new Uint8Array(excluded.length);
  const sumBefore = new Float64Array(width);
  const sumAfter = new Float64Array(width);
  const cells = new Float64Array(width);
  for (let row = 0; row < height; row++) {
    const centerM = southM[row] ?? 0;
    sumBefore.fill(0);
    sumAfter.fill(0);
    cells.fill(0);
    // The circle is one run of cells in every row it touches.
    for (const [other, otherM] of rowsWithin(southM, row, radiusM)) {
      const halfChordM = Math.sqrt(radiusM ** 2 - (otherM - centerM) ** 2);
      const reach = Math.floor(halfChordM / (widthM[row] ?? 0));
      const start = other * (width + 1);
      for (let column = 0; column < width; column++) {
        const from = start + Math.max(0, column - reach);
        const to = start + Math.min(width, column + reach + 1);
        sumBefore[column] =
          (sumBefore[column] ?? 0) + (totalsBefore[to] ?? 0) - (totalsBefore[from] ?? 0);
        sumAfter[column] =
          (sumAfter[column] ?? 0) + (totalsAfter[to] ?? 0) - (totalsAfter[from] ?? 0);
        cells[column] =
          (cells[column] ?? 0) + (totalsMeasured[to] ?? 0) - (totalsMeasured[from] ?? 0);
      }
    }
    for (let column = 0; column < width; column++) {
      const pixel = row * width + column;
      if (excluded[pixel] !== 0) continue;
      const count = cells[column] ?? 1;
      if (isNewlyDark((sumBefore[column] ?? 0) / count, (sumAfter[column] ?? 0) / count)) {
        darker[pixel] = 1;
      }
    }
  }
  return darker;
}

/**
 * Whether decibels after, divided by decibels before, pass the limit.
 * The ratio grows as ground gets darker only while the earlier value is under 0 dB. Ground at 0 dB or above is never marked.
 */
function isNewlyDark(powerBefore: number, powerAfter: number): boolean {
  // The factor of 10 that turns both logarithms into decibels cancels out.
  const logBefore = Math.log10(powerBefore);
  if (logBefore >= 0) return false;
  return Math.log10(powerAfter) / logBefore > THRESHOLDS.radarRatio + LIMIT_SLACK;
}

/** Rows whose centers lie within a distance of a row's own, each with its place in meters. */
function rowsWithin(southM: Float64Array, row: number, distanceM: number): [number, number][] {
  const centerM = southM[row] ?? 0;
  const first = southM.findIndex((otherM) => centerM - otherM <= distanceM);
  const last = southM.findLastIndex((otherM) => otherM - centerM <= distanceM);
  return Array.from(southM.subarray(first, last + 1), (otherM, index) => [first + index, otherM]);
}

/** Running totals of the measured values along each row, one more than the row has cells: the difference of two is the sum of the cells between them. */
function totalsAlongRows(values: BandValues, measured: Uint8Array, width: number): Float64Array {
  const height = measured.length / width;
  const totals = new Float64Array((width + 1) * height);
  for (let row = 0; row < height; row++) {
    let total = 0;
    for (let column = 0; column < width; column++) {
      const pixel = row * width + column;
      if (measured[pixel] === 1) total += values[pixel] ?? 0;
      totals[row * (width + 1) + column + 1] = total;
    }
  }
  return totals;
}

function cellSpacing({ bbox, height, width }: Grid): CellSpacing {
  const [west, south, east, north] = bbox;
  const step = (north - south) / height;
  const southM = new Float64Array(height);
  const widthM = new Float64Array(height);
  let edgeM = 0;
  for (let row = 0; row < height; row++) {
    const top = north - row * step;
    const { heightKm, widthKm } = boxSidesKm([west, top - step, east, top]);
    southM[row] = edgeM + heightKm * 500;
    widthM[row] = (widthKm * 1000) / width;
    edgeM += heightKm * 1000;
  }
  return { southM, widthM };
}

/** Linear VH power of one date. */
function vhOf(stack: LayerStack): BandValues {
  return stack.bands[0] ?? new Float32Array();
}
