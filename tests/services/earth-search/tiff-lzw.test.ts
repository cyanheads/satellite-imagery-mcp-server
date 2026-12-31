/**
 * @fileoverview TIFF code stream boundaries, independent of directory parsing.
 * @module tests/services/earth-search/tiff-lzw.test
 */
import { expect, it } from 'vitest';
import { decodeLzw } from '@/services/earth-search/tiff-lzw.js';

/** Pack a short stream which never leaves 9-bit codes. */
function packed(...codes: number[]) {
  const bits = codes.map((code) => code.toString(2).padStart(9, '0')).join('');
  return Uint8Array.from({ length: Math.ceil(bits.length / 8) }, (_, i) =>
    Number.parseInt(bits.slice(8 * i, 8 * i + 8).padEnd(8, '0'), 2),
  ).buffer;
}

it('expands self-referencing codes, then clears the dictionary', () => {
  expect(new Uint8Array(decodeLzw(packed(256, 1, 258, 259, 256, 3, 4, 258, 257), 10))).toEqual(
    new Uint8Array([1, 1, 1, 1, 1, 1, 3, 4, 3, 4]),
  );
});
it('switches from nine to twelve bits one code early, then starts fresh after a clear', () => {
  const clear = '100000000';
  const ones = (bits: number, count: number) => '1'.padStart(bits, '0').repeat(count);
  const stream = [
    clear,
    ones(9, 254),
    ones(10, 512),
    ones(11, 1024),
    ones(12, 2),
    '000100000000',
    '000000010',
    '100000001',
  ].join('');
  const packedBytes = Uint8Array.from({ length: Math.ceil(stream.length / 8) }, (_, i) =>
    Number.parseInt(stream.slice(i * 8, i * 8 + 8).padEnd(8, '0'), 2),
  );
  const out = new Uint8Array(decodeLzw(packedBytes.buffer, 1793));
  expect(out.slice(0, -1).every((byte) => byte === 1)).toBe(true);
  expect(out.at(-1)).toBe(2);
});
it.each([
  [[256, 1, 258, 259, 257], 5, 'Oversized'],
  [[256, 1, 257], 2, 'Short'],
  [[256, 1], 1, 'Missing'],
  [[256, 1, 259, 257], 2, 'Invalid'],
  [[256, 1, 258, 256, 258, 257], 5, 'Invalid'],
] as const)('rejects invalid codes %j', (codes, size, message) => {
  expect(() => decodeLzw(packed(...codes), size)).toThrow(message);
});
