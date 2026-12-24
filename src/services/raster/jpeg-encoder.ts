/**
 * @fileoverview Baseline JPEG encoder.
 * @module services/raster/jpeg-encoder
 */

import { LIMITS } from '@/services/reference/reference-tables.js';

/** Huffman table as the file stores it: how many codes of each length from 1 to 16 bits, then the symbols in code order. */
interface HuffmanSpec {
  readonly lengthCounts: readonly number[];
  readonly symbols: readonly number[];
}

/** Code and code length in bits of every symbol. */
interface HuffmanCodes {
  readonly codes: Uint16Array;
  readonly lengths: Uint8Array;
}

/** What coding a block of one component takes. */
interface BlockCoder {
  readonly ac: HuffmanCodes;
  readonly dc: HuffmanCodes;
  /** Factor of each coefficient in row order: undoes the scale the transform leaves and divides by the quantizer. */
  readonly factors: Float64Array;
}

/** Position in row order of each coefficient in zigzag order. */
const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20,
  13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52,
  45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

/** Quantizers at quality 50 in row order, from Annex K of ITU-T T.81, as are the Huffman tables. */
const LUMA_QUANTIZERS = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113,
  92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];
const CHROMA_QUANTIZERS = [
  17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99,
  47, 66, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
];

const DC_SYMBOLS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const LUMA_DC: HuffmanSpec = {
  lengthCounts: [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0],
  symbols: DC_SYMBOLS,
};
const CHROMA_DC: HuffmanSpec = {
  lengthCounts: [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0],
  symbols: DC_SYMBOLS,
};
const LUMA_AC: HuffmanSpec = {
  lengthCounts: [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 125],
  symbols: bytesOfHex(
    '01020300041105122131410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a434445464748494a535455565758595a636465666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9fa',
  ),
};
const CHROMA_AC: HuffmanSpec = {
  lengthCounts: [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 119],
  symbols: bytesOfHex(
    '000102031104052131061241510761711322328108144291a1b1c109233352f0156272d10a162434e125f11718191a262728292a35363738393a434445464748494a535455565758595a636465666768696a737475767778797a82838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9eaf2f3f4f5f6f7f8f9fa',
  ),
};

/** Symbols for 16 zeros in a row, and for nothing but zeros up to the end of the block. */
const ZERO_RUN = 0xf0;
const END_OF_BLOCK = 0;

/** Scale the transform leaves on each row and column, on top of a factor of 8 for the whole block. */
const TRANSFORM_SCALE = [
  1, 1.387039845, 1.306562965, 1.175875602, 1, 0.785694958, 0.5411961, 0.275899379,
];

/** One unit covers 16 × 16 pixels: four blocks of luma, then one of each color difference. */
const UNIT_SAMPLES = 6 * 64;
const BLUE_BLOCK = 4 * 64;
const RED_BLOCK = 5 * 64;

/** Most bytes one block can take: 64 values of 26 bits, each byte followed by a stuffed zero. */
const BLOCK_BYTES = 416;

/**
 * Encodes a picture as a baseline JPEG with 4:2:0 color, the same bytes under every runtime.
 * @param rgb Interleaved red, green, blue, 3 × width × height bytes, rows from north to south.
 * @param quality 1 to 100. Default `LIMITS.photoQuality`; maps use `LIMITS.mapQuality`.
 */
export function encodeJpeg(
  rgb: Uint8Array,
  width: number,
  height: number,
  quality: number = LIMITS.photoQuality,
): Uint8Array {
  const lumaQuantizers = quantizersAt(quality, LUMA_QUANTIZERS);
  const chromaQuantizers = quantizersAt(quality, CHROMA_QUANTIZERS);
  const luma = blockCoder(lumaQuantizers, LUMA_DC, LUMA_AC);
  const chroma = blockCoder(chromaQuantizers, CHROMA_DC, CHROMA_AC);

  const out = new JpegWriter(4096 + ((width * height) >> 1));
  writeHeader(out, width, height, lumaQuantizers, chromaQuantizers);

  // The picture is padded to whole units by repeating its last column and row.
  const columnOffsets = Int32Array.from(
    { length: Math.ceil(width / 16) * 16 },
    (_, column) => 3 * Math.min(column, width - 1),
  );
  const samples = new Float64Array(UNIT_SAMPLES);
  const levels = new Int16Array(64);
  let lumaDc = 0;
  let blueDc = 0;
  let redDc = 0;
  for (let top = 0; top < height; top += 16) {
    for (let left = 0; left < width; left += 16) {
      readUnit(rgb, width, height, columnOffsets, left, top, samples);
      out.reserve(6 * BLOCK_BYTES);
      for (let block = 0; block < BLUE_BLOCK; block += 64) {
        lumaDc = writeBlock(out, samples, block, levels, luma, lumaDc);
      }
      blueDc = writeBlock(out, samples, BLUE_BLOCK, levels, chroma, blueDc);
      redDc = writeBlock(out, samples, RED_BLOCK, levels, chroma, redDc);
    }
  }
  return out.finish();
}

/** Grows a byte array and packs codes of any length into it. */
class JpegWriter {
  #bytes: Uint8Array;
  #length = 0;
  /** Bits not written yet, in the low end, and how many: fewer than 8 between calls. */
  #pending = 0;
  #pendingBits = 0;

  constructor(expectedBytes: number) {
    this.#bytes = new Uint8Array(expectedBytes);
  }

  /** Makes room for more bytes. `code` relies on it and does not check. */
  reserve(more: number): void {
    if (this.#length + more <= this.#bytes.length) return;
    const larger = new Uint8Array(2 * this.#bytes.length + more);
    larger.set(this.#bytes.subarray(0, this.#length));
    this.#bytes = larger;
  }

  /** Writes a marker, followed by a segment when a body is given: its length, which counts its own two bytes, and the body. */
  marker(code: number, body?: readonly number[]): void {
    const segment = body ? [(body.length + 2) >> 8, (body.length + 2) & 0xff, ...body] : [];
    this.reserve(2 + segment.length);
    this.#bytes.set([0xff, code, ...segment], this.#length);
    this.#length += 2 + segment.length;
  }

  /** Appends `value` in `length` bits, at most 16, which it must fit. A byte of 255 is followed by a zero, so that no code reads as a marker. */
  code(value: number, length: number): void {
    let pending = (this.#pending << length) | value;
    let pendingBits = this.#pendingBits + length;
    while (pendingBits >= 8) {
      pendingBits -= 8;
      const byte = pending >>> pendingBits;
      this.#bytes[this.#length++] = byte;
      if (byte === 0xff) this.#bytes[this.#length++] = 0;
      pending &= (1 << pendingBits) - 1;
    }
    this.#pending = pending;
    this.#pendingBits = pendingBits;
  }

  /** Fills the last byte with ones, ends the file, and returns it. */
  finish(): Uint8Array {
    const missingBits = (8 - this.#pendingBits) % 8;
    this.reserve(2);
    this.code((1 << missingBits) - 1, missingBits);
    this.marker(0xd9);
    return this.#bytes.slice(0, this.#length);
  }
}

function writeHeader(
  out: JpegWriter,
  width: number,
  height: number,
  lumaQuantizers: readonly number[],
  chromaQuantizers: readonly number[],
): void {
  const inZigzag = (quantizers: readonly number[]) => ZIGZAG.map((index) => quantizers[index] ?? 0);
  const huffman = (id: number, { lengthCounts, symbols }: HuffmanSpec) => [
    id,
    ...lengthCounts,
    ...symbols,
  ];
  const size = [height >> 8, height & 0xff, width >> 8, width & 0xff];
  out.marker(0xd8);
  // "JFIF", version 1.1, square pixels without a unit, no thumbnail.
  out.marker(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  out.marker(0xdb, [0, ...inZigzag(lumaQuantizers), 1, ...inZigzag(chromaQuantizers)]);
  // 8 bits a sample, then for each component its ID, sampling factors, and quantizer table.
  out.marker(0xc0, [8, ...size, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  out.marker(0xc4, [
    ...huffman(0x00, LUMA_DC),
    ...huffman(0x10, LUMA_AC),
    ...huffman(0x01, CHROMA_DC),
    ...huffman(0x11, CHROMA_AC),
  ]);
  // The ID and Huffman tables of each component, then all 64 coefficients in one scan.
  out.marker(0xda, [3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]);
}

/** Fills `samples` with one unit in YCbCr, centered on 0. Each color difference is the mean over 2 × 2 pixels. */
function readUnit(
  rgb: Uint8Array,
  width: number,
  height: number,
  columnOffsets: Int32Array,
  left: number,
  top: number,
  samples: Float64Array,
): void {
  samples.fill(0, BLUE_BLOCK);
  for (let y = 0; y < 16; y++) {
    const row = 3 * width * Math.min(top + y, height - 1);
    const lumaRow = (y >> 3) * 128 + (y & 7) * 8;
    const blueRow = BLUE_BLOCK + (y >> 1) * 8;
    const redRow = RED_BLOCK + (y >> 1) * 8;
    for (let x = 0; x < 16; x++) {
      const pixel = row + (columnOffsets[left + x] ?? 0);
      const red = rgb[pixel] ?? 0;
      const green = rgb[pixel + 1] ?? 0;
      const blue = rgb[pixel + 2] ?? 0;
      const blueAt = blueRow + (x >> 1);
      const redAt = redRow + (x >> 1);
      const toBlue = 0.5 * blue - 0.168736 * red - 0.331264 * green;
      const toRed = 0.5 * red - 0.418688 * green - 0.081312 * blue;
      samples[lumaRow + (x >> 3) * 64 + (x & 7)] = 0.299 * red + 0.587 * green + 0.114 * blue - 128;
      samples[blueAt] = (samples[blueAt] ?? 0) + toBlue / 4;
      samples[redAt] = (samples[redAt] ?? 0) + toRed / 4;
    }
  }
}

/** Transforms, quantizes, and writes the block that starts at `start`. Returns its DC level, from which the component's next block is coded as a difference. */
function writeBlock(
  out: JpegWriter,
  samples: Float64Array,
  start: number,
  levels: Int16Array,
  { ac, dc, factors }: BlockCoder,
  previousDc: number,
): number {
  for (let row = 0; row < 8; row++) transform(samples, start + 8 * row, 1);
  for (let column = 0; column < 8; column++) transform(samples, start + column, 8);
  let last = 0;
  for (let index = 0; index < 64; index++) {
    const from = ZIGZAG[index] ?? 0;
    const level = Math.round((samples[start + from] ?? 0) * (factors[from] ?? 0));
    levels[index] = level;
    if (level !== 0) last = index;
  }

  const dcLevel = levels[0] ?? 0;
  writeLevel(out, dc, 0, dcLevel - previousDc);
  let zeros = 0;
  for (let index = 1; index <= last; index++) {
    const level = levels[index] ?? 0;
    if (level === 0) {
      zeros++;
      continue;
    }
    for (; zeros > 15; zeros -= 16) writeSymbol(out, ac, ZERO_RUN);
    writeLevel(out, ac, zeros, level);
    zeros = 0;
  }
  if (last < 63) writeSymbol(out, ac, END_OF_BLOCK);
  return dcLevel;
}

/** Writes one symbol for the zeros before a level and the level's size in bits, then those bits. A negative level is stored in ones' complement. */
function writeLevel(out: JpegWriter, table: HuffmanCodes, zeros: number, level: number): void {
  const size = 32 - Math.clz32(Math.abs(level));
  writeSymbol(out, table, (zeros << 4) | size);
  out.code(level < 0 ? level + (1 << size) - 1 : level, size);
}

function writeSymbol(out: JpegWriter, { codes, lengths }: HuffmanCodes, symbol: number): void {
  out.code(codes[symbol] ?? 0, lengths[symbol] ?? 0);
}

/**
 * Forward cosine transform of 8 values that lie `step` apart, in place, by Arai, Agui, and Nakajima. Its results carry `TRANSFORM_SCALE`.
 * It uses sums and products alone, which every runtime rounds the same way. The last digit of `Math.cos` is up to the runtime.
 */
function transform(values: Float64Array, start: number, step: number): void {
  const v0 = values[start] ?? 0;
  const v1 = values[start + step] ?? 0;
  const v2 = values[start + 2 * step] ?? 0;
  const v3 = values[start + 3 * step] ?? 0;
  const v4 = values[start + 4 * step] ?? 0;
  const v5 = values[start + 5 * step] ?? 0;
  const v6 = values[start + 6 * step] ?? 0;
  const v7 = values[start + 7 * step] ?? 0;

  const sum07 = v0 + v7;
  const sum16 = v1 + v6;
  const sum25 = v2 + v5;
  const sum34 = v3 + v4;
  const outer = sum07 + sum34;
  const inner = sum16 + sum25;
  const outerSpread = sum07 - sum34;
  const evenTurn = (sum16 - sum25 + outerSpread) * Math.SQRT1_2;
  values[start] = outer + inner;
  values[start + 4 * step] = outer - inner;
  values[start + 2 * step] = outerSpread + evenTurn;
  values[start + 6 * step] = outerSpread - evenTurn;

  const spread07 = v0 - v7;
  const spread16 = v1 - v6;
  const spread25 = v2 - v5;
  const low = v3 - v4 + spread25;
  const middle = (spread25 + spread16) * Math.SQRT1_2;
  const high = spread16 + spread07;
  const shared = (low - high) * 0.382683433;
  const lowTurn = 0.5411961 * low + shared;
  const highTurn = 1.306562965 * high + shared;
  values[start + 5 * step] = spread07 - middle + lowTurn;
  values[start + 3 * step] = spread07 - middle - lowTurn;
  values[start + step] = spread07 + middle + highTurn;
  values[start + 7 * step] = spread07 + middle - highTurn;
}

/** Quantizers at a quality from 1 to 100, scaled as the Independent JPEG Group's library does. */
function quantizersAt(quality: number, atQuality50: readonly number[]): number[] {
  const percent = quality < 50 ? Math.floor(5000 / quality) : 200 - 2 * quality;
  return atQuality50.map((quantizer) =>
    Math.min(255, Math.max(1, Math.floor((quantizer * percent + 50) / 100))),
  );
}

function blockCoder(quantizers: readonly number[], dc: HuffmanSpec, ac: HuffmanSpec): BlockCoder {
  const factors = Float64Array.from(quantizers, (quantizer, index) => {
    const rowScale = TRANSFORM_SCALE[index >> 3] ?? 1;
    const columnScale = TRANSFORM_SCALE[index & 7] ?? 1;
    return 1 / (8 * rowScale * columnScale * quantizer);
  });
  return { ac: huffmanCodes(ac), dc: huffmanCodes(dc), factors };
}

/** Codes count up in symbol order. The first code of each length is twice the number that follows the code before it. */
function huffmanCodes({ lengthCounts, symbols }: HuffmanSpec): HuffmanCodes {
  const codes = new Uint16Array(256);
  const lengths = new Uint8Array(256);
  let code = 0;
  let first = 0;
  for (const [index, count] of lengthCounts.entries()) {
    for (const symbol of symbols.slice(first, first + count)) {
      codes[symbol] = code++;
      lengths[symbol] = index + 1;
    }
    first += count;
    code *= 2;
  }
  return { codes, lengths };
}

function bytesOfHex(hex: string): number[] {
  return Array.from({ length: hex.length / 2 }, (_, index) =>
    Number.parseInt(hex.slice(2 * index, 2 * index + 2), 16),
  );
}
