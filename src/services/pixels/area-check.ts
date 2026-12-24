/**
 * @fileoverview Counts cover, cloud, haze, shadow, and clear ground over an area.
 * @module services/pixels/area-check
 */

import { type Grid, insideMask } from '@/services/geo/grid.js';
import { isClear, PIXEL_STATES } from '@/services/pixels/class-layers.js';
import { THRESHOLDS } from '@/services/reference/reference-tables.js';
import type { AreaCheck, Bbox, LayerStack, ResolvedArea } from '@/services/types.js';

/**
 * Cover and cloud, counted over the geometry of the area, or over its box without one.
 *
 * Cloud, haze, shadow, and clear are shares of the covered ground whose state is known. They are absent when less than `THRESHOLDS.usableCoverPercent` of the covered ground has one: some Planet scenes come with a class layer that leaves most of the picture out.
 * @param cover Its `valid` tells the cover.
 * @param states State of every pixel, for a source with a class layer.
 */
export function countArea(
  { grid, valid }: Pick<LayerStack, 'grid' | 'valid'>,
  area: ResolvedArea,
  states?: Uint8Array,
): Omit<AreaCheck, 'suppliers'> {
  const inside = insideOf(grid, area);
  const counts = new Uint32Array(Object.keys(PIXEL_STATES).length);
  const coveredCells = new Uint8Array(valid.length);
  let cells = 0;
  let covered = 0;
  for (let pixel = 0; pixel < valid.length; pixel++) {
    if (inside?.[pixel] === 0) continue;
    cells++;
    if (valid[pixel] !== 1) continue;
    covered++;
    coveredCells[pixel] = 1;
    const state = states?.[pixel] ?? PIXEL_STATES.leftOut;
    counts[state] = (counts[state] ?? 0) + 1;
  }

  const known = covered - (counts[PIXEL_STATES.leftOut] ?? 0);
  const isMeasured = known > 0 && 100 * known >= THRESHOLDS.usableCoverPercent * covered;
  const share = (count = 0) => (100 * count) / known;
  const clear = counts.reduce((sum, count, state) => (isClear(state) ? sum + count : sum), 0);
  const unclassified = counts[PIXEL_STATES.unclassified] ?? 0;
  const coversBbox = covered < cells ? smallerBoxAround(coveredCells, grid) : undefined;
  return {
    covers: (100 * covered) / cells,
    ...(coversBbox && { coversBbox }),
    ...(isMeasured && {
      cloud: share(counts[PIXEL_STATES.cloud]),
      haze: share(counts[PIXEL_STATES.haze]),
      shadow: share(counts[PIXEL_STATES.shadow]),
      clear: share(clear),
      ...(unclassified > 0 && { unclassified: share(unclassified) }),
    }),
  };
}

/** The cells to count. A geometry thinner than a cell can miss the center of every one, and then its box stands for it. */
export function insideOf(grid: Grid, area: ResolvedArea): Uint8Array | undefined {
  const inside = insideMask(grid, area);
  return inside?.includes(1) ? inside : undefined;
}

/** Box around the marked cells. `undefined` when none is marked, and when it is nearly the whole grid: the gaps then lie inside it. */
function smallerBoxAround(
  marked: Uint8Array,
  { bbox, height, parts, width }: Grid,
): Bbox | undefined {
  let [west, south, east, north] = [width, -1, -1, height];
  for (let pixel = marked.indexOf(1); pixel >= 0; pixel = marked.indexOf(1, pixel + 1)) {
    const row = Math.floor(pixel / width);
    const column = pixel - row * width;
    west = Math.min(west, column);
    east = Math.max(east, column);
    north = Math.min(north, row);
    south = Math.max(south, row);
  }
  if (east < 0) return;
  const cells = (east - west + 1) * (south - north + 1);
  if (100 * cells > THRESHOLDS.usableCoverPercent * width * height) return;
  const rowStep = (bbox[3] - bbox[1]) / height;
  /** Longitude of the west or east edge of a column, in the part that holds it. */
  const edgeOf = (column: number, side: 0 | 1): number => {
    const part = parts.find((other) => column < other.column + other.width) ?? parts[0];
    if (!part) throw new Error('A grid has at least one part.');
    const [partWest, , partEast] = part.bbox;
    const steps = column - part.column + side;
    return steps === part.width
      ? partEast
      : partWest + (steps * (partEast - partWest)) / part.width;
  };
  return [
    edgeOf(west, 0),
    south === height - 1 ? bbox[1] : bbox[3] - (south + 1) * rowStep,
    edgeOf(east, 1),
    bbox[3] - north * rowStep,
  ];
}
