/**
 * @fileoverview Building blocks of the tool inputs: wrappers that tidy what a caller sent before it is validated, and the enums that several tools share.
 * @module mcp-server/tools/shared/inputs
 */

import { z } from '@cyanheads/mcp-ts-core';
import {
  LIMITS,
  SCENE_SOURCES,
  SOURCE_CHOICES,
  VIEWS,
} from '@/services/reference/reference-tables.js';
import { normalizeText } from '@/services/shared/text.js';

/** A day, a month, a year, or a range of them as text. Wrap it with `blank`, and read it with `parseDate` or one of its kin. */
export const DateTextSchema = z.string().max(LIMITS.maxDateChars);

/** A scene ID as text. Wrap it with `blank`. */
export const SceneIdSchema = z.string().max(LIMITS.maxSceneIdChars);

/** The place in a list to go on from. Wrap it with `blank`, and read it with `readCursor`. */
export const CursorSchema = z.string().max(LIMITS.maxCursorChars);

/** Values of a `source` input. Wrap it with `blank` and `SOURCE_ALIASES`. */
export const SourceChoiceSchema = z.enum(SOURCE_CHOICES);

/** Values of one entry of a `sources` input. Wrap it with `blank` and `SOURCE_ALIASES`. */
export const SceneSourceSchema = z.enum(SCENE_SOURCES);

/** Values of a `view` input. Wrap it with `blank` and `VIEW_ALIASES`. */
export const ViewSchema = z.enum(VIEWS);

/**
 * Trims a string, reads an empty one as left out, and replaces an accepted spelling by its value. Around a field of another type it reads the empty string of a form as left out, and around a list it also drops the empty entries: a list without any other counts as left out.
 *
 * `.optional()` and `.default()` go on the schema inside and `.describe()` on the result. `tools/list` loses the default of a wrapper that sits inside another one.
 * @param aliases Every accepted spelling in lowercase, the values themselves included.
 */
export function blank<T extends z.ZodType>(schema: T, aliases?: ReadonlyMap<string, string>) {
  return z.preprocess((value) => {
    if (Array.isArray(value)) return filledList(value);
    if (typeof value !== 'string') return value;
    const text = value.trim();
    if (text === '') return;
    return aliases?.get(text.toLowerCase()) ?? text;
  }, schema);
}

/** The entries of a list that hold something. `undefined` when none does, as in a form whose list was left blank. */
export function filledList(entries: readonly unknown[]): unknown[] | undefined {
  const filled = entries.filter((entry) => typeof entry !== 'string' || entry.trim() !== '');
  return filled.length > 0 ? filled : undefined;
}

/** The four edges of a box in the order of `bbox`. */
const EDGES = ['west', 'south', 'east', 'north'] as const;

/**
 * The input field for a box: four numbers, `[west, south, east, north]`.
 *
 * It also reads them from text, with commas or spaces between and with or without brackets around, and from an object that names the four edges. A place left empty between two commas is refused, because the number that belongs there is not known.
 */
export function boxInput() {
  const error = `Takes four numbers in decimal degrees, in this order: [${EDGES.join(', ')}].`;
  return z.preprocess(boxOf, z.array(z.number(), { error }).length(4, { error }).optional());
}

function boxOf(value: unknown): unknown {
  // A gap between numbers stays, to be refused.
  if (Array.isArray(value)) return filledList(value) && value;
  if (typeof value === 'object' && value !== null) {
    const edges = new Map(Object.entries(value));
    return EDGES.every((edge) => edges.has(edge)) ? EDGES.map((edge) => edges.get(edge)) : value;
  }
  if (typeof value !== 'string' || value.length > LIMITS.maxListChars) return value;
  const text = normalizeText(value);
  if (text === '') return;
  const inside = text.replace(/^[[(] ?/, '').replace(/ ?[\])]$/, '');
  const numbers = inside
    .split(/ ?[,;] ?| /)
    .map((part) => (part === '' ? Number.NaN : Number(part)));
  return numbers.length === EDGES.length && numbers.every(Number.isFinite) ? numbers : value;
}
