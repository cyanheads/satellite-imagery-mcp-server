/**
 * @fileoverview Tests of the pages of a list that can grow between two calls.
 * @module tests/mcp-server/tools/shared/paging.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { encodeCursor } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  inOrder,
  listName,
  readCursor,
  type SortKey,
  writeCursor,
} from '@/mcp-server/tools/shared/paging.js';
import { failureOf } from '../../../helpers/failure.js';

const ctx = createMockContext();
const LIST = listName(['imagery_find_scenes', [-0.43, 39.41, -0.4, 39.43], ['landsat']]);

describe('the name of a list', () => {
  it('is the same for the same inputs, and another for any other', () => {
    const inputs = ['imagery_find_disasters', 'spain flood', undefined, '2024', undefined];
    expect(listName([...inputs])).toBe(listName(inputs));
    const others = [
      ['imagery_find_scenes', 'spain flood', undefined, '2024', undefined],
      ['imagery_find_disasters', 'spain floods', undefined, '2024', undefined],
      // The same value given as another input.
      ['imagery_find_disasters', 'spain flood', undefined, undefined, '2024'],
      ['imagery_find_disasters', 'spain flood', '2024', undefined, undefined],
    ];
    expect(new Set([inputs, ...others].map(listName)).size).toBe(5);
  });
});

describe('a cursor', () => {
  it('gives back the place it was written for', () => {
    const place = { after: [-1_730_371_869_000, 'landsat/LC08_198_20241030'], offset: 10 };
    expect(readCursor(writeCursor(LIST, place, 10), LIST, ctx)).toMatchObject(place);
    const dated = { ...place, lastDay: '2024-10-31' };
    expect(readCursor(writeCursor(LIST, dated, 10), LIST, ctx)).toMatchObject(dated);
  });

  it('is absent at the start of a list', () => {
    expect(readCursor(undefined, LIST, ctx)).toBeUndefined();
  });

  it('holds for any page size', () => {
    const place = { after: [1, 'a'], offset: 3 };
    for (const limit of [1, 3, 50]) {
      expect(readCursor(writeCursor(LIST, place, limit), LIST, ctx)).toMatchObject(place);
    }
  });

  it('of a list with other inputs is refused by name', async () => {
    const cursor = writeCursor(
      listName(['imagery_find_disasters']),
      { after: ['a'], offset: 1 },
      1,
    );
    const failure = await failureOf(() => readCursor(cursor, LIST, ctx));
    expect(failure.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(failure.message).toBe('The cursor belongs to a list with other inputs.');
    expect(failure.data).toEqual({ reason: 'cursor_mismatch' });
  });

  it.each([
    ['only a count', { offset: 10, limit: 10 }],
    ['no place', { list: LIST, offset: 10, limit: 10 }],
    ['an empty place', { list: LIST, after: [], offset: 10, limit: 10 }],
    ['a last day that is none', { list: LIST, after: [1], lastDay: 'x', offset: 1, limit: 1 }],
  ])('with %s is refused as one of another list', async (_, state) => {
    const failure = await failureOf(() => readCursor(encodeCursor(state), LIST, ctx));
    expect(failure.data).toEqual({ reason: 'cursor_mismatch' });
  });

  describe('on the evening of 2026-12-23', () => {
    beforeEach(() => {
      vi.useFakeTimers({ now: new Date('2026-12-23T18:00:00Z') });
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const PLACE = { list: LIST, after: [-5, 'a'], offset: 10, limit: 10 };
    const longId = (length: number) => 'a'.repeat(length);

    it.each([
      ['the most entries passed', { offset: 1_000_000 }],
      ['the first day with images', { lastDay: '1982-08-01' }],
      ['today', { lastDay: '2026-12-23' }],
      ['the longest ID', { after: [-5, longId(200)] }],
    ])('may hold %s', (_, facts) => {
      const cursor = encodeCursor({ ...PLACE, ...facts });
      expect(readCursor(cursor, LIST, ctx)).toMatchObject(facts);
    });

    it.each([
      ['more entries passed than any list has', { offset: 1_000_001 }],
      ['as many as a number can count', { offset: Number.MAX_SAFE_INTEGER }],
      ['a day before the first image', { lastDay: '1982-07-31' }],
      ['tomorrow', { lastDay: '2026-12-24' }],
      ['an ID that is too long', { after: [-5, longId(201)] }],
      ['an ID alone', { after: ['a'] }],
      ['a number alone', { after: [-5] }],
      ['a number for the ID', { after: [-5, 7] }],
      ['text for the number', { after: ['-5', 'a'] }],
      ['the parts the other way round', { after: ['a', -5] }],
      ['a number too many', { after: [3, -5, 'a'] }],
      ['an ID too many', { after: [-5, 'a', 'b'] }],
    ])('with %s is refused as one of another list', async (_, facts) => {
      const cursor = encodeCursor({ ...PLACE, ...facts });
      const failure = await failureOf(() => readCursor(cursor, LIST, ctx));
      expect(failure.data).toEqual({ reason: 'cursor_mismatch' });
    });

    it('holds two numbers in a list that has two', async () => {
      const cursor = encodeCursor({ ...PLACE, after: [3, -5, 'a'] });
      expect(readCursor(cursor, LIST, ctx, 2)).toMatchObject({ after: [3, -5, 'a'] });
      const failure = await failureOf(() => readCursor(encodeCursor(PLACE), LIST, ctx, 2));
      expect(failure.data).toEqual({ reason: 'cursor_mismatch' });
    });
  });

  it.each(['abc', '%%%', '2', 'eyJvZmZzZXQiOjEwLCJsaW1pd'])(
    'that cannot be read is refused by the framework: %s',
    async (cursor) => {
      const failure = await failureOf(() => readCursor(cursor, LIST, ctx));
      expect(failure.code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(failure.data).toMatchObject({ reason: 'invalid_cursor' });
    },
  );
});

describe('entries in order', () => {
  const keyOf = ([cloud, time, id]: readonly [number, number, string]): SortKey => [
    cloud,
    time,
    id,
  ];
  const ENTRIES = [
    [20, -5, 'c'],
    [3, -7, 'b'],
    [20, -9, 'a'],
    [3, -7, 'a'],
    [100, -9, 'd'],
  ] as const;

  it('go by the first part of their keys, then by the next', () => {
    expect(inOrder(ENTRIES, keyOf)).toEqual([
      // As text, 100 would come before 20.
      [3, -7, 'a'],
      [3, -7, 'b'],
      [20, -9, 'a'],
      [20, -5, 'c'],
      [100, -9, 'd'],
    ]);
  });

  it('go on behind a place, whether its entry is still there or not', () => {
    const behind = [
      [20, -9, 'a'],
      [20, -5, 'c'],
      [100, -9, 'd'],
    ];
    expect(inOrder(ENTRIES, keyOf, [3, -7, 'b'])).toEqual(behind);
    const without = ENTRIES.filter(([, , id]) => id !== 'b');
    expect(inOrder(without, keyOf, [3, -7, 'b'])).toEqual(behind);
  });

  it('are none behind the last one', () => {
    expect(inOrder(ENTRIES, keyOf, [100, -9, 'd'])).toEqual([]);
  });

  it('come each once in a walk, also when one is added in front and one behind', () => {
    const start: (readonly [number, number, string])[] = [...ENTRIES];
    const [first, second] = inOrder(start, keyOf);
    if (!second) throw new Error('The first page holds two entries.');
    const grown = [...start, [1, -1, 'new'] as const, [50, -1, 'new'] as const];
    expect([first, second, ...inOrder(grown, keyOf, keyOf(second))]).toEqual([
      [3, -7, 'a'],
      [3, -7, 'b'],
      [20, -9, 'a'],
      [20, -5, 'c'],
      [50, -1, 'new'],
      [100, -9, 'd'],
    ]);
  });

  it('leave the list given as it was', () => {
    const list = [...ENTRIES];
    inOrder(list, keyOf);
    expect(list).toEqual(ENTRIES);
  });
});
