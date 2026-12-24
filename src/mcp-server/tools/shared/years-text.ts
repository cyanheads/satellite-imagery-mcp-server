/**
 * @fileoverview Years as text for a credit line.
 * @module mcp-server/tools/shared/years-text
 */

/** Years in ascending order and each once, with those in a row as one range: `2000, 2003-2006`. */
export function yearsText(years: readonly number[]): string {
  const ranges: { first: number; last: number }[] = [];
  for (const year of [...new Set(years)].sort((a, b) => a - b)) {
    const range = ranges.at(-1);
    if (range && year === range.last + 1) range.last = year;
    else ranges.push({ first: year, last: year });
  }
  return ranges.map(({ first, last }) => (first === last ? first : `${first}-${last}`)).join(', ');
}
