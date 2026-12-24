/**
 * @fileoverview Connected groups of marked pixels.
 * @module services/raster/pixel-groups
 */

/**
 * A copy of the mask without its small groups. Pixels that touch by a side or a corner are one group.
 * @param mask 1 for marked pixels, else 0, rows of `width`.
 * @param maxPixels Largest group that is dropped.
 */
export function dropSmallGroups(mask: Uint8Array, width: number, maxPixels: number): Uint8Array {
  const lastRow = mask.length / width - 1;
  const kept = new Uint8Array(mask.length);
  /** Marked pixels that no group holds yet. */
  const unvisited = mask.slice();
  /** Pixels of the current group. The ones from `next` on still have to be searched around. */
  const group = new Int32Array(mask.length);
  for (let start = 0; start < mask.length; start++) {
    if (unvisited[start] !== 1) continue;
    unvisited[start] = 0;
    group[0] = start;
    let size = 1;
    for (let next = 0; next < size; next++) {
      const pixel = group[next] ?? 0;
      const row = Math.floor(pixel / width);
      const column = pixel - row * width;
      const west = Math.max(0, column - 1);
      const east = Math.min(width - 1, column + 1);
      const south = Math.min(lastRow, row + 1);
      for (let y = Math.max(0, row - 1); y <= south; y++) {
        for (let neighbor = y * width + west; neighbor <= y * width + east; neighbor++) {
          if (unvisited[neighbor] !== 1) continue;
          unvisited[neighbor] = 0;
          group[size++] = neighbor;
        }
      }
    }
    if (size <= maxPixels) continue;
    for (const pixel of group.subarray(0, size)) kept[pixel] = 1;
  }
  return kept;
}
