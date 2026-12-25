/**
 * @fileoverview Maps painted from class arrays, as interleaved RGB for the PNG encoder.
 * @module services/raster/change-map
 */

import type { Grid, GridPart } from '@/services/geo/grid.js';
import { bytesFrom } from '@/services/raster/pixel-values.js';
import {
  BACKDROP_GRAY,
  CHANGE_CLASSES,
  EXCLUSION_REASONS,
  EXCLUSIONS,
  LAND_COVER,
  MAP_NO_DATA_COLOR,
} from '@/services/reference/reference-tables.js';
import type { ChangeResult } from '@/services/types.js';

/** Turns a gray value into a color packed as 0xRRGGBB. */
const GRAY = 0x010101;

const LAND_COVER_ENTRIES = Object.values(LAND_COVER);
const LAND_COVER_BUCKETS = new Int8Array(256).fill(-1);
const NO_DATA_PACKED = packedColor(MAP_NO_DATA_COLOR);
const LAND_COVER_COLORS = new Uint32Array(256).fill(NO_DATA_PACKED);
for (const [index, { code, color }] of LAND_COVER_ENTRIES.entries()) {
  LAND_COVER_BUCKETS[code] = index;
  LAND_COVER_COLORS[code] = packedColor(color);
}

/** A reduced land cover map and which kinds of unmapped pixels won a dark pixel. */
export interface ReducedLandCover {
  readonly codes: Uint8Array;
  readonly hasNoDataOrCloud: boolean;
  readonly hasOutside: boolean;
}

/**
 * Scales a grid down so its longest side fits `sizePx`, keeping aspect ratio and 180°-meridian parts.
 * Returns `grid` unchanged when it already fits.
 */
export function reduceGrid(grid: Grid, sizePx: number): Grid {
  const { bbox, height, parts, pixelM, width } = grid;
  if (Math.max(width, height) <= sizePx) return grid;
  const outWidth =
    width >= height ? sizePx : Math.max(parts.length, Math.round((width * sizePx) / height));
  const outHeight = height > width ? sizePx : Math.max(1, Math.round((height * sizePx) / width));
  const outPixelM = width >= height ? (pixelM * width) / outWidth : (pixelM * height) / outHeight;
  return {
    bbox,
    width: outWidth,
    height: outHeight,
    pixelM: outPixelM,
    parts: reducedParts(parts, width, outWidth),
  };
}

/**
 * Gray backdrop of a change map from one band, inside `BACKDROP_GRAY`. A value that is not a number gets the darkest gray.
 * @param values Reflectance, or decibels for radar.
 * @param stretch The entry of `BACKDROP_STRETCH` for the band.
 */
export function grayBackdrop(
  values: Float32Array,
  { hi, lo }: { readonly hi: number; readonly lo: number },
): Uint8Array {
  const { darkest, lightest } = BACKDROP_GRAY;
  return bytesFrom(values, (value) => {
    const share = (value - lo) / (hi - lo);
    // A share that is not a number fails the test.
    return share > 0 ? darkest + Math.min(share, 1) * (lightest - darkest) : darkest;
  });
}

/**
 * Paints a change map: class colors of `CHANGE_CLASSES[result.kind]` over a gray backdrop, and the colors of `EXCLUSIONS` where ground was left out.
 * @param backdrop One gray value per pixel, as `grayBackdrop` returns them. They are drawn in the steps of `BACKDROP_GRAY`.
 */
export function paintChangeMap(
  { classes, excluded, kind }: ChangeResult,
  backdrop: Uint8Array,
): Uint8Array {
  // Code 0 of both arrays has no color of its own.
  const classColors = [undefined, ...CHANGE_CLASSES[kind].map(({ color }) => packedColor(color))];
  const exclusionColors = [
    undefined,
    ...EXCLUSION_REASONS.map((reason) => packedColor(EXCLUSIONS[reason].color)),
  ];
  return paint(
    classes.length,
    (pixel) =>
      exclusionColors[excluded[pixel] ?? 0] ??
      classColors[classes[pixel] ?? 0] ??
      backdropColor(backdrop[pixel] ?? 0),
  );
}

/**
 * Paints a change map reduced to `outGrid` by majority vote over source pixel centers.
 * Ties break in legend order (change classes, then exclusion colors in table order, unchanged last).
 * An output pixel won by unchanged ground takes the mean gray of its unchanged source pixels.
 */
export function paintReducedChangeMap(
  result: ChangeResult,
  backdrop: Uint8Array,
  grid: Grid,
  outGrid: Grid,
): Uint8Array {
  if (outGrid.width === grid.width && outGrid.height === grid.height) {
    return paintChangeMap(result, backdrop);
  }
  const { classes, excluded, kind } = result;
  const classColors = CHANGE_CLASSES[kind].map(({ color }) => packedColor(color));
  const classCount = classColors.length;
  const exclusionColors: number[] = [];
  const exclusionBucket = new Int32Array(EXCLUSION_REASONS.length + 1).fill(-1);
  for (const [index, reason] of EXCLUSION_REASONS.entries()) {
    const color = packedColor(EXCLUSIONS[reason].color);
    const existing = exclusionColors.indexOf(color);
    if (existing === -1) {
      exclusionBucket[index + 1] = classCount + exclusionColors.length;
      exclusionColors.push(color);
    } else {
      exclusionBucket[index + 1] = classCount + existing;
    }
  }
  const palette = [...classColors, ...exclusionColors];
  const unchangedBucket = palette.length;
  const counts = new Uint32Array(unchangedBucket + 1);
  const xEdges = binEdges(grid.width, outGrid.width);
  const yEdges = binEdges(grid.height, outGrid.height);
  const rgb = new Uint8Array(3 * outGrid.width * outGrid.height);

  for (let oy = 0; oy < outGrid.height; oy++) {
    const syFrom = yEdges[oy] ?? 0;
    const syTo = yEdges[oy + 1] ?? 0;
    const outRow = oy * outGrid.width;
    for (let ox = 0; ox < outGrid.width; ox++) {
      const sxFrom = xEdges[ox] ?? 0;
      const sxTo = xEdges[ox + 1] ?? 0;
      counts.fill(0);
      let graySum = 0;
      for (let sy = syFrom; sy < syTo; sy++) {
        const srcRow = sy * grid.width;
        for (let sx = sxFrom; sx < sxTo; sx++) {
          const pixel = srcRow + sx;
          const ex = excluded[pixel] ?? 0;
          const exBucket = exclusionBucket[ex] ?? -1;
          if (ex > 0 && exBucket >= 0) {
            counts[exBucket] = (counts[exBucket] ?? 0) + 1;
            continue;
          }
          const cls = classes[pixel] ?? 0;
          if (cls > 0 && cls <= classCount) {
            counts[cls - 1] = (counts[cls - 1] ?? 0) + 1;
            continue;
          }
          counts[unchangedBucket] = (counts[unchangedBucket] ?? 0) + 1;
          graySum += backdrop[pixel] ?? 0;
        }
      }
      const winner = winningBucket(counts);
      const color =
        winner === unchangedBucket
          ? backdropColor(graySum / (counts[unchangedBucket] || 1))
          : (palette[winner] ?? 0);
      const at = 3 * (outRow + ox);
      rgb[at] = color >> 16;
      rgb[at + 1] = color >> 8;
      rgb[at + 2] = color;
    }
  }
  return rgb;
}

/**
 * Reduces a land cover map to `outGrid` by majority vote over source pixel centers.
 * Ties break in `LAND_COVER` order, with dark (`#282828`: outside geometry, no data, or cloud) last.
 */
export function reduceLandCover(
  codes: Uint8Array,
  inside: Uint8Array | undefined,
  grid: Grid,
  outGrid: Grid,
): ReducedLandCover {
  const darkBucket = LAND_COVER_ENTRIES.length;
  const counts = new Uint32Array(darkBucket + 1);
  const xEdges = binEdges(grid.width, outGrid.width);
  const yEdges = binEdges(grid.height, outGrid.height);
  const outCodes = new Uint8Array(outGrid.width * outGrid.height);
  let hasOutside = false;
  let hasNoDataOrCloud = false;

  for (let oy = 0; oy < outGrid.height; oy++) {
    const syFrom = yEdges[oy] ?? 0;
    const syTo = yEdges[oy + 1] ?? 0;
    const outRow = oy * outGrid.width;
    for (let ox = 0; ox < outGrid.width; ox++) {
      const sxFrom = xEdges[ox] ?? 0;
      const sxTo = xEdges[ox + 1] ?? 0;
      counts.fill(0);
      let outsideCount = 0;
      let unmappedInsideCount = 0;
      for (let sy = syFrom; sy < syTo; sy++) {
        const srcRow = sy * grid.width;
        for (let sx = sxFrom; sx < sxTo; sx++) {
          const pixel = srcRow + sx;
          if (inside?.[pixel] === 0) {
            outsideCount++;
          } else {
            const bucket = LAND_COVER_BUCKETS[codes[pixel] ?? 0] ?? -1;
            if (bucket >= 0) counts[bucket] = (counts[bucket] ?? 0) + 1;
            else unmappedInsideCount++;
          }
        }
      }
      counts[darkBucket] = outsideCount + unmappedInsideCount;
      const winner = winningBucket(counts);
      if (winner === darkBucket) {
        outCodes[outRow + ox] = 0;
        if (outsideCount > 0) hasOutside = true;
        if (unmappedInsideCount > 0) hasNoDataOrCloud = true;
      } else {
        outCodes[outRow + ox] = LAND_COVER_ENTRIES[winner]?.code ?? 0;
      }
    }
  }
  return { codes: outCodes, hasOutside, hasNoDataOrCloud };
}

/**
 * Paints a land cover map in the colors of `LAND_COVER`. Codes without a class get `MAP_NO_DATA_COLOR`.
 * @param classes Codes as the maps store them.
 */
export function paintLandCoverMap(classes: Uint8Array): Uint8Array {
  return paint(classes.length, (pixel) => LAND_COVER_COLORS[classes[pixel] ?? 0] ?? NO_DATA_PACKED);
}

/** The shade of the backdrop nearest to a gray value, packed. */
function backdropColor(gray: number): number {
  const { step } = BACKDROP_GRAY;
  return Math.round(gray / step) * step * GRAY;
}

/** Interleaved RGB from the packed color of every pixel. */
function paint(pixels: number, colorOf: (pixel: number) => number): Uint8Array {
  const rgb = new Uint8Array(3 * pixels);
  for (let pixel = 0; pixel < pixels; pixel++) {
    const color = colorOf(pixel);
    // A byte array keeps the low 8 bits of what it is given.
    rgb[3 * pixel] = color >> 16;
    rgb[3 * pixel + 1] = color >> 8;
    rgb[3 * pixel + 2] = color;
  }
  return rgb;
}

/** Contiguous source intervals whose pixel centers map to each output index via `floor(((s + 0.5) * out) / src)`. */
function binEdges(src: number, out: number): Int32Array {
  const edges = new Int32Array(out + 1);
  let current = 0;
  for (let source = 0; source < src; source++) {
    const bin = Math.min(out - 1, Math.floor(((source + 0.5) * out) / src));
    while (current < bin) edges[++current] = source;
  }
  while (current < out) edges[++current] = src;
  return edges;
}

/** Index of the largest count; ties go to the earliest bucket. */
function winningBucket(counts: Uint32Array): number {
  let best = 0;
  let bestCount = counts[0] ?? 0;
  for (let bucket = 1; bucket < counts.length; bucket++) {
    const count = counts[bucket] ?? 0;
    if (count > bestCount) {
      bestCount = count;
      best = bucket;
    }
  }
  return best;
}

/** Scales grid parts proportionally to `outWidth`, keeping at least one column per part. */
function reducedParts(parts: readonly GridPart[], width: number, outWidth: number): GridPart[] {
  const [west, east] = parts;
  if (!west || !east) return parts.map(({ bbox }) => ({ bbox, column: 0, width: outWidth }));
  const split = Math.min(outWidth - 1, Math.max(1, Math.round((west.width * outWidth) / width)));
  return [
    { bbox: west.bbox, column: 0, width: split },
    { bbox: east.bbox, column: split, width: outWidth - split },
  ];
}

/** 0xRRGGBB from #RRGGBB. */
function packedColor(color: string): number {
  return Number.parseInt(color.slice(1), 16);
}
