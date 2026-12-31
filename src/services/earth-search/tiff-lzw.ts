/**
 * @fileoverview TIFF 6.0 LZW, MSB first with the early code-width change.
 * @module services/earth-search/tiff-lzw
 */

/**
 * Expands exactly one tile into fixed storage. Each dictionary entry names a previous
 * output run plus the next byte, including the case when that byte is still to be written.
 * @throws if a code is missing, refers past the dictionary or overruns the tile
 */
export function decodeLzw(packed: ArrayBuffer, sizeBytes: number): ArrayBuffer {
  const data = new Uint8Array(packed);
  const result = new Uint8Array(sizeBytes);
  const starts = new Uint32Array(4096);
  const lengths = new Uint16Array(4096);
  let width = 9;
  let next = 258;
  let previous = -1;
  let written = 0;
  let buffer = 0;
  let bits = 0;
  let at = 0;
  while (true) {
    while (bits < width) {
      const byte = data[at++];
      if (byte === undefined) throw new Error('Missing LZW end code.');
      buffer = (buffer << 8) | byte;
      bits += 8;
    }
    bits -= width;
    const code = (buffer >>> bits) & ((1 << width) - 1);
    if (code === 257) {
      if (written !== sizeBytes) throw new Error('Short LZW tile.');
      return result.buffer;
    }
    if (code === 256) {
      width = 9;
      next = 258;
      previous = -1;
      continue;
    }
    if (previous >= 0 && next < 4096) {
      starts[next] = previous;
      lengths[next++] = written - previous + 1;
      if (width < 12 && next === (1 << width) - 1) width++;
    }
    if (code >= next) throw new Error('Invalid LZW code.');
    previous = written;
    const count = code < 256 ? 1 : lengths[code];
    if (!count) throw new Error('Invalid LZW dictionary length.');
    if (written + count > sizeBytes) throw new Error('Oversized LZW tile.');
    if (code < 256) result[written++] = code;
    else {
      const start = starts[code];
      if (start === undefined) throw new Error('Invalid LZW dictionary index.');
      // The last byte of a newly referenced run is its first byte.
      if (start + count > written) result.copyWithin(written, start, start + 1);
      result.copyWithin(written, start, start + count);
      written += count;
    }
  }
}
