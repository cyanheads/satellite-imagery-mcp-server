/**
 * @fileoverview Reads the palette PNG files of maps. It follows the PNG specification and shares no code with the server's encoder.
 * @module tests/helpers/png
 */

import { inflateSync } from 'node:zlib';
import type { Picture } from './jpeg.js';

/** A decoded map, with how its file stores it. */
export interface PalettePicture extends Picture {
  bitDepth: number;
  /** Colors in the palette. */
  colors: number;
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Decodes a palette PNG file whose rows have no filter. Throws when it is another file, or when a length or a checksum in it is wrong. */
export function decodePng(file: Uint8Array): PalettePicture {
  if (SIGNATURE.some((byte, index) => file[index] !== byte)) throw new Error('Not a PNG file.');
  const chunks = chunksOf(file);
  const names = chunks.map(({ name }) => name);
  if (names.join() !== 'IHDR,PLTE,IDAT,IEND') throw new Error(`The chunks are ${names.join()}.`);
  const [header, palette, data] = chunks.map(({ body }) => body) as [
    Uint8Array,
    Uint8Array,
    Uint8Array,
  ];
  const [width, height] = [numberAt(header, 0), numberAt(header, 4)];
  const [bitDepth = 0, ...kind] = header.subarray(8);
  // Colors from a palette, deflate, the usual filters, and rows in their order.
  if (kind.join() !== '3,0,0,0') throw new Error(`The header ends in ${kind.join()}.`);

  const rows = new Uint8Array(inflateSync(data));
  const rowBytes = Math.ceil((width * bitDepth) / 8);
  if (rows.length !== height * (rowBytes + 1)) throw new Error('The rows have another length.');
  const rgb = new Uint8Array(3 * width * height);
  for (let row = 0; row < height; row++) {
    const start = row * (rowBytes + 1);
    if (rows[start] !== 0) throw new Error(`Row ${row} has filter ${rows[start]}.`);
    for (let column = 0; column < width; column++) {
      const bit = column * bitDepth;
      const byte = rows[start + 1 + Math.floor(bit / 8)] ?? 0;
      const entry = Math.floor(byte / 2 ** (8 - bitDepth - (bit % 8))) % 2 ** bitDepth;
      const color = palette.subarray(3 * entry, 3 * entry + 3);
      if (color.length !== 3) throw new Error(`The palette has no entry ${entry}.`);
      rgb.set(color, 3 * (row * width + column));
    }
  }
  return { bitDepth, colors: palette.length / 3, height, rgb, width };
}

function chunksOf(file: Uint8Array): { body: Uint8Array; name: string }[] {
  const chunks = [];
  let at = SIGNATURE.length;
  while (at < file.length) {
    const length = numberAt(file, at);
    const named = file.subarray(at + 4, at + 8 + length);
    if (numberAt(file, at + 8 + length) !== checksum(named)) throw new Error('A checksum is off.');
    chunks.push({ name: String.fromCharCode(...named.subarray(0, 4)), body: named.subarray(4) });
    at += 12 + length;
  }
  return chunks;
}

function numberAt(bytes: Uint8Array, at: number): number {
  const [a = 0, b = 0, c = 0, d = 0] = bytes.subarray(at, at + 4);
  return ((a * 256 + b) * 256 + c) * 256 + d;
}

/** CRC-32, bit by bit. */
function checksum(bytes: Uint8Array): number {
  let rest = 0xffffffff;
  for (const byte of bytes) {
    rest ^= byte;
    for (let bit = 0; bit < 8; bit++) rest = (rest >>> 1) ^ (rest & 1 ? 0xedb88320 : 0);
  }
  return (rest ^ 0xffffffff) >>> 0;
}
