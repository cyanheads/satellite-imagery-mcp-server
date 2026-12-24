/**
 * @fileoverview How the ground rises, and which ground is steep, from the elevation of the cells around it.
 * @module services/raster/slope
 */

import { cellSpacing, type Grid } from '@/services/geo/grid.js';
import { THRESHOLDS } from '@/services/reference/reference-tables.js';

/** Elevation on a grid. */
export interface Heights {
  /** Meters above sea level. */
  elevation: Float32Array;
  /** 1 where `elevation` holds a value, else 0. */
  elevationValid: Uint8Array;
  grid: Grid;
}

/** Rise of the ground in meters per meter. */
export interface Gradient {
  east: number;
  north: number;
}

/** Ground size of one elevation pixel in meters. A slope between two points closer than that says more about the grid than about the ground. */
export const ELEVATION_PIXEL_M = 30;

/** 1 for every cell with a slope above `THRESHOLDS.maxSlopePercent`, else 0. Ground without elevation counts as flat. */
export function steepGround(heights: Heights): Uint8Array {
  const { height, width } = heights.grid;
  const gradientAt = gradients(heights);
  const steep = new Uint8Array(width * height);
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const { east, north } = gradientAt(row, column);
      if (100 * Math.sqrt(east * east + north * north) > THRESHOLDS.maxSlopePercent) {
        steep[row * width + column] = 1;
      }
    }
  }
  return steep;
}

/**
 * Reads the gradient of one cell at a time, by central differences over ground distance, from one elevation pixel on each side whatever the size of a cell, so that the share of steep ground does not depend on the grid. Near an edge of the grid the difference is shorter, and beside a pixel without elevation it starts at the pixel itself.
 * 0 for a pixel without elevation.
 */
export function gradients({
  elevation,
  elevationValid,
  grid,
}: Heights): (row: number, column: number) => Gradient {
  const { height, width } = grid;
  const { southM, widthM } = cellSpacing(grid);
  const rows = cellsPerElevationPixel(((southM.at(-1) ?? 0) - (southM[0] ?? 0)) / (height - 1));
  return (row, column) => {
    const pixel = row * width + column;
    if (elevationValid[pixel] !== 1) return { east: 0, north: 0 };
    const columns = cellsPerElevationPixel(widthM[row] ?? 0);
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
    const riseNorth =
      (elevation[pixel - north * width] ?? 0) - (elevation[pixel + south * width] ?? 0);
    const runEastM = (west + east) * (widthM[row] ?? 0);
    const runNorthM = (southM[row + south] ?? 0) - (southM[row - north] ?? 0);
    return {
      east: runEastM > 0 ? riseEast / runEastM : 0,
      north: runNorthM > 0 ? riseNorth / runNorthM : 0,
    };
  };
}

function cellsPerElevationPixel(cellM: number): number {
  return cellM > 0 ? Math.max(1, Math.round(ELEVATION_PIXEL_M / cellM)) : 1;
}
