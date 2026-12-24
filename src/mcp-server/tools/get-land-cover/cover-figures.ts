/**
 * @fileoverview Square kilometers by land cover class: of one map, and of the change between two.
 * @module mcp-server/tools/get-land-cover/cover-figures
 */

import { areasByCode, type MeasuredArea } from '@/mcp-server/tools/shared/measured-area.js';
import { roundKm2, roundPercent } from '@/mcp-server/tools/shared/outputs.js';
import { LAND_COVER, LAND_COVER_CLASSES } from '@/services/reference/reference-tables.js';
import type { LandCoverClass } from '@/services/types.js';

/** Figures of one map, rounded. */
export interface CoverFigures {
  /** Every class, largest first. Empty when nothing is mapped. */
  classes: { class: LandCoverClass; km2: number; percent: number }[];
  mapped_percent: number;
}

/** Change of one class between two maps, rounded. */
export interface CoverChange {
  change_km2: number;
  class: LandCoverClass;
  first_km2: number;
  last_km2: number;
}

const CLASS_CODES: ReadonlySet<number> = new Set(Object.values(LAND_COVER).map(({ code }) => code));

/** True for a code that stands for a class. The maps also hold codes for no data and cloud. */
export function isClassCode(code = 0): boolean {
  return CLASS_CODES.has(code);
}

/** Figures of one map. */
export function coverOf(codes: Uint8Array, measured: MeasuredArea): CoverFigures {
  const { byClass, mappedKm2 } = tally(codes, measured);
  if (mappedKm2 === 0) return { mapped_percent: 0, classes: [] };
  return {
    mapped_percent: roundPercent((100 * mappedKm2) / measured.areaKm2),
    classes: byClass
      .toSorted((a, b) => b.km2 - a.km2)
      .map(({ km2, name }) => ({
        class: name,
        km2: roundKm2(km2),
        percent: roundPercent((100 * km2) / mappedKm2),
      })),
  };
}

/** Change of every class from one map to a later one, counted only where both have a class. Empty when no ground does. */
export function coverChange(
  first: Uint8Array,
  last: Uint8Array,
  measured: MeasuredArea,
): CoverChange[] {
  const common = (codes: Uint8Array, other: Uint8Array) =>
    codes.map((code, cell) => (isClassCode(other[cell]) ? code : 0));
  const before = tally(common(first, last), measured);
  const after = tally(common(last, first), measured);
  if (before.mappedKm2 === 0) return [];
  return before.byClass.map(({ km2, name }, index) => {
    const lastKm2 = after.byClass[index]?.km2 ?? 0;
    return {
      class: name,
      first_km2: roundKm2(km2),
      last_km2: roundKm2(lastKm2),
      change_km2: roundKm2(lastKm2 - km2),
    };
  });
}

/** Square kilometers of every class in table order, zero included, and of all of them together. */
function tally(
  codes: Uint8Array,
  measured: MeasuredArea,
): { byClass: { km2: number; name: LandCoverClass }[]; mappedKm2: number } {
  const areas = areasByCode(measured, codes);
  const byClass = LAND_COVER_CLASSES.map((name) => ({
    name,
    km2: areas.get(LAND_COVER[name].code) ?? 0,
  }));
  return { byClass, mappedKm2: byClass.reduce((sum, { km2 }) => sum + km2, 0) };
}
