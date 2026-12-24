/**
 * @fileoverview One spelling for text that people type and paste in several forms, one rule for showing text that others wrote, and one order for text.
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

/** Characters that are not drawn, but for white space: controls, direction marks, tags, fillers, and the marks around notes between lines. The flags of England, Scotland, and Wales are spelled with tags and stay, as the first group. */
const UNSEEN =
  /(\p{RGI_Emoji_Tag_Sequence})|[[\p{Cc}\p{Default_Ignorable_Code_Point}\uFFF9-\uFFFB]--[\t\n\v\f\p{Join_Control}\p{Variation_Selector}]]/gv;
/** Marks that join letters or choose their form. Persian, Hindi, and emoji need them, and no script more than three in a row. */
const LONG_RUN =
  /([\p{Join_Control}\p{Variation_Selector}]{3})[\p{Join_Control}\p{Variation_Selector}]+/gu;
const SEEN = /[^\s\p{Join_Control}\p{Variation_Selector}]/u;

/** Text as others wrote it, paragraphs included, without control characters, invisible characters, and extra spaces. `undefined` when nothing is left. */
export function cleanText(text: string | undefined): string | undefined {
  const cleaned = text
    ?.replace(/\r\n?/g, '\n')
    .replace(UNSEEN, '$1')
    .replace(LONG_RUN, '$1')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return cleaned && SEEN.test(cleaned) ? cleaned : undefined;
}

/** The same on one line, for names, titles, and licenses. */
export function cleanLine(text: string | undefined): string | undefined {
  return cleanText(text)?.replace(/\n+/g, ' ');
}
