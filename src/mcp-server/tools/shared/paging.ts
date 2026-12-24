/**
 * @fileoverview Pages of a list that can grow between two calls. A cursor names the place of the last entry passed instead of only counting entries, so one that is added later shifts nothing.
 * @module mcp-server/tools/shared/paging
 */

import { createHash } from 'node:crypto';
import { type Context, z } from '@cyanheads/mcp-ts-core';
import {
  type ErrorContract,
  JsonRpcErrorCode,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import { decodeCursor, encodeCursor } from '@cyanheads/mcp-ts-core/utils';
import { DATES, LIMITS } from '@/services/reference/reference-tables.js';
import { today } from '@/services/shared/time.js';

/** Place of an entry in its list. Keys are compared part by part, smaller first, and their last part is an ID, so that no two entries share one. */
export type SortKey = readonly (number | string)[];

/** How far a caller has read a list. */
export interface ListPlace {
  /** Key of the last entry passed. */
  readonly after: SortKey;
  /** Last day of the list as YYYY-MM-DD, for a period that ends today. The following pages keep it when they are read after midnight. */
  readonly lastDay?: string | undefined;
  /** Entries passed so far. */
  readonly offset: number;
}

/** The failure of a cursor that belongs to another list. Name it in the `errors` of a tool that takes a cursor. */
export const CURSOR_MISMATCH = {
  reason: 'cursor_mismatch',
  code: JsonRpcErrorCode.ValidationError,
  when: 'The cursor came from a call with other inputs.',
  recovery:
    'Repeat the inputs of the call that returned this cursor, or leave cursor out to start again.',
  thrownBy: 'service',
} as const satisfies ErrorContract;

/** The failure of a cursor that can't be read. Name it in the `errors` of a tool that takes a cursor. */
export const INVALID_CURSOR = {
  reason: 'invalid_cursor',
  code: JsonRpcErrorCode.InvalidParams,
  when: 'The cursor is not one that this tool returned, or parts of it are missing.',
  recovery: 'Pass next_cursor exactly as it was returned, or leave cursor out to start again.',
  thrownBy: 'service',
} as const satisfies ErrorContract;

const IdSchema = z.string().max(LIMITS.maxSceneIdChars);

const PlaceSchema = z.object({
  list: z.string(),
  after: z.union([z.tuple([z.number(), IdSchema]), z.tuple([z.number(), z.number(), IdSchema])]),
  lastDay: z.iso
    .date()
    .refine((day) => day >= DATES.earliestDay && day <= today())
    .optional(),
  offset: z.number().int().min(0).max(LIMITS.maxCursorOffset),
});

/**
 * Name of the list that a set of inputs asks for, to tell its cursors from those of other lists.
 * @param inputs Every input that decides what is in the list and in which order, in a fixed order themselves, with the name of the tool. The page size is none of them.
 */
export function listName(inputs: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(inputs)).digest('base64url').slice(0, 16);
}

/**
 * Reads a cursor. `undefined` without one, which stands for the start of the list.
 * @param numbers Numbers in front of the ID in the sort keys of the list.
 * @throws `cursor_mismatch` when it belongs to another list, or holds a place that no list has
 * @throws `invalid_cursor`, from the framework, when it is damaged
 */
export function readCursor(
  cursor: string | undefined,
  list: string,
  ctx: Context,
  numbers: 1 | 2 = 1,
): ListPlace | undefined {
  if (cursor === undefined) return;
  const { data: place } = PlaceSchema.safeParse(decodeCursor(cursor, ctx));
  if (place?.list === list && place.after.length === numbers + 1) return place;
  throw validationError('The cursor belongs to a list with other inputs.', {
    reason: CURSOR_MISMATCH.reason,
  });
}

/** The cursor that goes on after a place. */
export function writeCursor(list: string, place: ListPlace, limit: number): string {
  return encodeCursor({ ...place, limit, list });
}

/** The entries in the order of their keys, from the first one after a place. Without a place, all of them. */
export function inOrder<T>(
  entries: readonly T[],
  keyOf: (entry: T) => SortKey,
  after?: SortKey,
): T[] {
  return entries
    .map((entry) => ({ entry, key: keyOf(entry) }))
    .filter(({ key }) => !after || compareKeys(key, after) > 0)
    .sort((a, b) => compareKeys(a.key, b.key))
    .map(({ entry }) => entry);
}

function compareKeys(a: SortKey, b: SortKey): number {
  for (const [index, part] of a.entries()) {
    const other = b[index];
    if (other === undefined || part > other) return 1;
    if (part < other) return -1;
  }
  return 0;
}
