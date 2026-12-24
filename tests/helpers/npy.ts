/**
 * @fileoverview Writes NumPy files, as the upstream renderers send band values.
 * @module tests/helpers/npy
 */

/** Values by NumPy type name. */
type NpyValues = Uint8Array | Uint16Array | Float32Array;

const MAGIC = [0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59];

/**
 * A version 1.0 file of a three-dimensional array in C order: magic, version, header length in two bytes, and a header padded with spaces and one line break to a multiple of 64.
 * @param shape Layers, rows, columns.
 */
export function npyFile(values: NpyValues, shape: readonly [number, number, number]): Uint8Array {
  const type = values instanceof Uint8Array ? '|u1' : values instanceof Uint16Array ? '<u2' : '<f4';
  return npyWithHeader(
    `{'descr': '${type}', 'fortran_order': False, 'shape': (${shape.join(', ')}), }`,
    values,
  );
}

/** The same with any header text and version, for files the server must refuse. */
export function npyWithHeader(
  header: string,
  values: NpyValues,
  version: readonly [number, number] = [1, 0],
): Uint8Array {
  const start = MAGIC.length + version.length + 2;
  const length = Math.ceil((start + header.length + 1) / 64) * 64 - start;
  const text = `${header.padEnd(length - 1)}\n`;
  return Uint8Array.from([
    ...MAGIC,
    ...version,
    length & 0xff,
    length >> 8,
    ...new TextEncoder().encode(text),
    ...new Uint8Array(values.buffer, values.byteOffset, values.byteLength),
  ]);
}
