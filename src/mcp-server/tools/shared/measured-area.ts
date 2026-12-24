/**
 * @fileoverview The ground that figures are counted over, on one measurement grid: which cells belong to the area and how large they are.
 * @module mcp-server/tools/shared/measured-area
 */

import { cutPlaceNotice } from '@/mcp-server/tools/shared/picture-notices.js';
import { type Grid, insideMask, insideOf, rowCellAreasM2 } from '@/services/geo/grid.js';
import { classAreasKm2 } from '@/services/raster/indices.js';
import type { ResolvedArea } from '@/services/types.js';

/** An area on the grid it is measured on. */
export interface MeasuredArea {
  /** Square kilometers of all cells counted. */
  areaKm2: number;
  /** Square meters of one cell of each row, from north to south. */
  cellAreasM2: Float64Array;
  grid: Grid;
  /** 1 for the cells of the geometry, else 0. Absent when the whole box counts. */
  inside?: Uint8Array;
}

/** Lays an area on a grid. A geometry too thin to hold the center of any cell counts with its whole box, as it does in the checks of cover and cloud. */
export function measuredArea(area: ResolvedArea, grid: Grid): MeasuredArea {
  const inside = insideOf(grid, area);
  const cellAreasM2 = rowCellAreasM2(grid);
  const areaKm2 = inside
    ? (classAreasKm2(inside, cellAreasM2).get(1) ?? 0)
    : (cellAreasM2.reduce((sum, cellM2) => sum + cellM2, 0) * grid.width) / 1e6;
  return { areaKm2, cellAreasM2, grid, ...(inside && { inside }) };
}

/** The codes of a box with 0 for the cells outside the geometry, so that a map drawn from them matches the figures. The same array when the whole box counts. */
export function clippedTo(codes: Uint8Array, inside: Uint8Array | undefined): Uint8Array {
  return inside ? codes.map((code, cell) => (inside[cell] === 0 ? 0 : code)) : codes;
}

/** Square kilometers by code over the cells of an area. */
export function areasByCode(
  { cellAreasM2, inside }: MeasuredArea,
  codes: Uint8Array,
): Map<number, number> {
  return classAreasKm2(codes, cellAreasM2, inside);
}

/** What a reader has to know when the figures cover other ground than the input described. */
export function areaNotes(area: ResolvedArea, { grid }: Pick<MeasuredArea, 'grid'>): string[] {
  const isTooThin = area.geometry && !insideMask(grid, area)?.includes(1);
  const cut = cutPlaceNotice(area);
  return [
    ...(cut ? [cut] : []),
    ...(isTooThin
      ? [
          'The geometry is narrower than one measured pixel, so the figures cover the box around it.',
        ]
      : []),
  ];
}
