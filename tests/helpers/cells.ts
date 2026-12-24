/**
 * @fileoverview Grids of cells as rows of text, so that a test shows its scene.
 * @module tests/helpers/cells
 */

/** The cells of a scene from north to south, one value for each character. */
export function cellsOf(rows: readonly string[], toValue: (symbol: string) => number): number[] {
  return rows.flatMap((row) => Array.from(row, (symbol) => toValue(symbol)));
}

/** Cells as rows of text. The value of a cell is the position of its symbol: `.` for 0 and `#` for 1 unless told otherwise. */
export function drawn(cells: ArrayLike<number>, width: number, symbols = '.#'): string[] {
  return Array.from({ length: cells.length / width }, (_, row) =>
    Array.from({ length: width }, (_, column) => symbols[cells[row * width + column] ?? 0]).join(
      '',
    ),
  );
}
