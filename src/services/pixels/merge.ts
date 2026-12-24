/**
 * @fileoverview Lays crops of several records onto one grid, with the same result in whatever order they arrive.
 * @module services/pixels/merge
 */

import type { Grid } from '@/services/geo/grid.js';
import type { GridWindow } from '@/services/pixels/crop-requests.js';
import { bytesFrom } from '@/services/raster/pixel-values.js';
import type { BandValues, LayerStack } from '@/services/types.js';

/** Values of one record on the cells of one window. */
export interface Piece {
  readonly bands: readonly BandValues[];
  /** Place of the record in the merge order, from 0. */
  readonly rank: number;
  /** 1 where the record has a value, else 0. */
  readonly valid: Uint8Array;
  readonly window: Pick<GridWindow, 'column' | 'height' | 'row' | 'width'>;
}

/** Bands of one grid, filled piece by piece. Where records overlap, the one with the lowest rank supplies the pixel. */
export class Mosaic {
  readonly #bands: BandValues[];
  readonly #grid: Grid;
  /** Rank plus 1 of the record each pixel comes from. 0 is none. */
  readonly #owners: Uint16Array;

  /** @param bands Empty arrays of the whole grid, one per band of every piece. They become the result. */
  constructor(grid: Grid, bands: BandValues[]) {
    this.#grid = grid;
    this.#bands = bands;
    this.#owners = new Uint16Array(grid.width * grid.height);
  }

  /** Writes the pixels that no record of a lower rank has supplied. The piece is not kept. */
  add({ bands, rank, valid, window }: Piece): void {
    const owner = rank + 1;
    const owners = this.#owners;
    for (let row = 0; row < window.height; row++) {
      const from = row * window.width;
      const to = (window.row + row) * this.#grid.width + window.column;
      for (let column = 0; column < window.width; column++) {
        if (valid[from + column] !== 1) continue;
        const current = owners[to + column] ?? 0;
        if (current === 0 || current > owner) owners[to + column] = owner;
      }
      for (const [index, band] of this.#bands.entries()) {
        const values = bands[index];
        if (!values) continue;
        for (let column = 0; column < window.width; column++) {
          if (valid[from + column] !== 1 || owners[to + column] !== owner) continue;
          band[to + column] = values[from + column] ?? 0;
        }
      }
    }
  }

  /** The merged bands. Later pieces would still change them. */
  stack(): LayerStack {
    return {
      grid: this.#grid,
      bands: this.#bands,
      valid: bytesFrom(this.#owners, (owner) => (owner === 0 ? 0 : 1)),
    };
  }

  /** Ranks of the records that supply at least one pixel, in ascending order. */
  suppliers(): number[] {
    return [...new Set(this.#owners)]
      .filter((owner) => owner > 0)
      .map((owner) => owner - 1)
      .sort((a, b) => a - b);
  }
}
