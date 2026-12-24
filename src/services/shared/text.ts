/**
 * @fileoverview One spelling for text that people type and paste in several forms, and one order for text.
 * @module services/shared/text
 */

/** Order by code unit, the same on every machine. */
export function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Composes accents, straightens quotes, turns every dash into a hyphen, drops marks that take no room, and leaves single spaces. */
export function normalizeText(value: string): string {
  return value
    .normalize('NFC')
    .replace(/[\u200B\u2060\uFEFF]/g, '')
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/\p{Dash}/gu, '-')
    .replace(/\s+/g, ' ')
    .trim();
}
