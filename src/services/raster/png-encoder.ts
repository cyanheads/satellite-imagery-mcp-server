/**
 * @fileoverview Encodes a picture of few colors, such as a map, as a palette PNG file. Every pixel keeps its exact color.
 * @module services/raster/png-encoder
 */

import { Buffer } from 'node:buffer';
import { crc32, deflateSync } from 'node:zlib';

const SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

/** Most colors a palette holds. */
const MAX_COLORS = 256;

/** Bits a pixel can take. All its palette entries must fit. */
const BIT_DEPTHS = [1, 2, 4, 8] as const;

/** Color type of a header: each pixel is a place in the palette. */
const FROM_PALETTE = 3;

/**
 * Encodes interleaved RGB as a PNG file.
 * @throws when the picture has more than 256 colors
 */
export function encodePng(rgb: Uint8Array, width: number, height: number): Uint8Array {
  const { entries, palette } = indexed(rgb);
  const bitDepth = BIT_DEPTHS.find((bits) => palette.length <= 3 * 2 ** bits) ?? 8;

  const header = new Uint8Array(13);
  const sizes = new DataView(header.buffer);
  sizes.setUint32(0, width);
  sizes.setUint32(4, height);
  // The three bytes after these stay 0: deflate, the usual filters, and rows in their order.
  header.set([bitDepth, FROM_PALETTE], 8);

  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', header),
    chunk('PLTE', palette),
    chunk('IDAT', deflateSync(packedRows(entries, width, height, bitDepth))),
    chunk('IEND', new Uint8Array()),
  ]);
}

/** The colors of a picture in the order they first occur, three bytes each, and the place of every pixel's color among them. */
function indexed(rgb: Uint8Array): { entries: Uint8Array; palette: Uint8Array } {
  const places = new Map<number, number>();
  const colors: number[] = [];
  const entries = new Uint8Array(rgb.length / 3);
  for (let pixel = 0; pixel < entries.length; pixel++) {
    const at = 3 * pixel;
    const [red = 0, green = 0, blue = 0] = [rgb[at], rgb[at + 1], rgb[at + 2]];
    const color = (red << 16) | (green << 8) | blue;
    let place = places.get(color);
    if (place === undefined) {
      place = places.size;
      if (place === MAX_COLORS) throw new Error('A map cannot have more than 256 colors.');
      places.set(color, place);
      colors.push(red, green, blue);
    }
    entries[pixel] = place;
  }
  return { entries, palette: Uint8Array.from(colors) };
}

/** The rows as the file stores them: a 0 for no filter, and then the pixels, packed from the highest bit of each byte down. */
function packedRows(
  entries: Uint8Array,
  width: number,
  height: number,
  bitDepth: number,
): Uint8Array {
  const rowBytes = 1 + Math.ceil((width * bitDepth) / 8);
  const rows = new Uint8Array(rowBytes * height);
  for (let row = 0; row < height; row++) {
    const start = row * rowBytes + 1;
    for (let column = 0; column < width; column++) {
      const bit = column * bitDepth;
      const at = start + (bit >> 3);
      const shifted = (entries[row * width + column] ?? 0) << (8 - bitDepth - (bit & 7));
      rows[at] = (rows[at] ?? 0) | shifted;
    }
  }
  return rows;
}

/** One part of the file: its length, its name, its data, and a checksum of name and data. */
function chunk(name: string, data: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(12 + data.length);
  const view = new DataView(bytes.buffer);
  const end = 8 + data.length;
  view.setUint32(0, data.length);
  bytes.set(Buffer.from(name, 'latin1'), 4);
  bytes.set(data, 8);
  view.setUint32(end, crc32(bytes.subarray(4, end)));
  return bytes;
}
