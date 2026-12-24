/**
 * @fileoverview Tests of band values read from NumPy files.
 * @module tests/services/pixels/npy.test
 */

import { describe, expect, it } from 'vitest';
import { readCrop } from '@/services/pixels/npy.js';
import { failureOf } from '../../helpers/failure.js';
import { npyFile, npyWithHeader } from '../../helpers/npy.js';

describe('readCrop', () => {
  it.each([
    ['bytes', Uint8Array.of(1, 2, 3, 4, 5, 6, 255, 0, 255, 0, 255, 0)],
    ['16-bit integers', Uint16Array.of(1, 2, 3, 40_000, 5, 6, 65_535, 0, 65_535, 0, 65_535, 0)],
    ['decimals', Float32Array.of(0.5, 2, 3, -32_768, 5, 6, 1, 0, 1, 0, 1, 0)],
  ])('takes %s apart into bands of rows, with the last layer as the mask', (_, values) => {
    const pixels = 4;
    const { bands, mask } = readCrop(npyFile(values, [3, 2, 2]));
    expect(bands).toEqual([values.slice(0, pixels), values.slice(pixels, 2 * pixels)]);
    expect(mask).toEqual(values.slice(2 * pixels));
  });

  it('refuses anything else', async () => {
    const values = Uint8Array.of(1, 2);
    for (const file of [
      new TextEncoder().encode('{"detail":"Not Found"}'),
      npyWithHeader("{'descr': '<f8', 'fortran_order': False, 'shape': (1, 1, 2), }", values),
    ]) {
      expect((await failureOf(() => readCrop(file))).message).toContain('NumPy');
    }
  });
});
