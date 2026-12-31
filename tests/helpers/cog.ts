/**
 * @fileoverview Writes tiled GeoTIFF files with overviews, laid out as the open Sentinel-2 files are, and serves them by byte range.
 * @module tests/helpers/cog
 */

import { deflateSync } from 'node:zlib';
import type { Reply } from './fake-network.js';

/** What a file holds. */
export interface CogContent {
  bits?: 8 | 16;
  /** Projection by EPSG number. 32630 is UTM zone 30 north, 32730 zone 30 south. */
  epsg: number;
  /** Stores every value as the difference from the pixel to its left, as the files of Earth Search do. */
  isDifferenced?: boolean;
  /** True for tiles the writer leaves empty, by their place in the level. */
  isEmpty?: (tile: number, level: number) => boolean;
  /** Resolutions, each with half the pixels of the one before. */
  levels?: number;
  /** Upper left corner in meters. */
  origin: readonly [eastM: number, northM: number];
  /** Bytes put before the directories, before the tiles, and between two tiles, to move them apart. */
  padding?: { between?: number; directories?: number; tiles?: number };
  /** Side of a pixel of the full image in meters. */
  pixelM: number;
  samples?: number;
  /** Side of the full image. */
  sizePx: number;
  tilePx: number;
  /** Values of a pixel, by its column and row in its level. */
  value: (column: number, row: number, level: number) => number | readonly number[];
}

/** A directory entry: its tag, its type (3 is 16-bit, 4 is 32-bit, 12 is double), and its values. */
type Entry = [tag: number, type: 3 | 4 | 12, values: readonly number[]];

const TYPE_BYTES = { 3: 2, 4: 4, 12: 8 } as const;

/** Writes the file: header, directories from the full image to the coarsest, and then the tiles, compressed with deflate. */
export function cogFile(content: CogContent): Uint8Array {
  const { bits = 16, epsg, levels = 1, origin, padding = {}, pixelM, samples = 1 } = content;
  const images = Array.from({ length: levels }, (_, level) => {
    const sizePx = Math.ceil(content.sizePx / 2 ** level);
    return { level, sizePx, tiles: tilesOf(content, sizePx, level) };
  });
  const entriesOf = ({ level, sizePx, tiles }: (typeof images)[number], offsets: number[]) => {
    const entries: Entry[] = [
      [254, 4, [level === 0 ? 0 : 1]],
      [256, 3, [sizePx]],
      [257, 3, [sizePx]],
      [258, 3, Array(samples).fill(bits)],
      [259, 3, [8]],
      [262, 3, [samples >= 3 ? 2 : 1]],
      ...(samples === 4 ? [[338, 3, [2]] satisfies Entry] : []),
      [277, 3, [samples]],
      [284, 3, [1]],
      ...(content.isDifferenced ? [[317, 3, [2]] satisfies Entry] : []),
      [322, 3, [content.tilePx]],
      [323, 3, [content.tilePx]],
      [324, 4, offsets],
      [325, 4, tiles.map(({ length }) => length)],
    ];
    if (level > 0) return entries;
    return [
      ...entries,
      [33_550, 12, [pixelM, pixelM, 0]],
      [33_922, 12, [0, 0, 0, ...origin, 0]],
      [
        34_735,
        3,
        [
          1,
          1,
          0,
          3,
          1024,
          0,
          1,
          epsg === 4326 ? 2 : 1,
          1025,
          0,
          1,
          1,
          epsg === 4326 ? 2048 : 3072,
          0,
          1,
          epsg,
        ],
      ],
    ] satisfies Entry[];
  };
  const sizeOf = (entries: Entry[]) =>
    6 + 12 * entries.length + entries.reduce((sum, entry) => sum + bytesBeside(entry), 0);

  const firstDirectory = 8 + (padding.directories ?? 0);
  const directoryBytes = images.map((image) =>
    sizeOf(entriesOf(image, Array(image.tiles.length).fill(0))),
  );
  let at = firstDirectory + directoryBytes.reduce((sum, bytes) => sum + bytes, 0);
  at += padding.tiles ?? 0;
  const placed = images.map((image) => ({
    ...image,
    offsets: image.tiles.map((tile) => {
      if (tile.length === 0) return 0;
      const offset = at;
      at += tile.length + (padding.between ?? 0);
      return offset;
    }),
  }));

  const file = new Uint8Array(at);
  const view = new DataView(file.buffer);
  file.set([0x49, 0x49, 42, 0]);
  view.setUint32(4, firstDirectory, true);
  let start = firstDirectory;
  for (const [index, image] of placed.entries()) {
    const next = start + (directoryBytes[index] ?? 0);
    writeDirectory(view, start, entriesOf(image, image.offsets), index < levels - 1 ? next : 0);
    for (const [place, tile] of image.tiles.entries()) file.set(tile, image.offsets[place]);
    start = next;
  }
  return file;
}

/** Answers byte ranges of a file with 206, as the open storage does. */
export function openFile(file: Uint8Array): Reply {
  return ({ headers }) => {
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(headers.get('Range') ?? '') ?? [];
    if (from === undefined) return new Response(file.slice(), { status: 200 });
    return new Response(file.slice(Number(from), Number(to) + 1), { status: 206 });
  };
}

function tilesOf(content: CogContent, sizePx: number, level: number): Uint8Array[] {
  const { bits = 16, isDifferenced, isEmpty, samples = 1, tilePx, value } = content;
  const perRow = Math.ceil(sizePx / tilePx);
  return Array.from({ length: perRow ** 2 }, (_, tile) => {
    if (isEmpty?.(tile, level)) return new Uint8Array();
    const values = new (bits === 8 ? Uint8Array : Uint16Array)(tilePx ** 2 * samples);
    for (let pixel = 0; pixel < tilePx ** 2; pixel++) {
      const column = (tile % perRow) * tilePx + (pixel % tilePx);
      const row = Math.floor(tile / perRow) * tilePx + Math.floor(pixel / tilePx);
      // The part of a tile past the image is filled up.
      if (column >= sizePx || row >= sizePx) continue;
      const found = value(column, row, level);
      values.set(typeof found === 'number' ? [found] : found, pixel * samples);
    }
    // From right to left, so that the pixel to the left still holds its own value.
    for (let at = values.length - 1; isDifferenced && at >= 0; at--) {
      if (at % (tilePx * samples) >= samples)
        values[at] = (values[at] ?? 0) - (values[at - samples] ?? 0);
    }
    return new Uint8Array(deflateSync(new Uint8Array(values.buffer)));
  });
}

/** Bytes an entry takes outside the directory. Values of up to four bytes lie in the entry itself. */
function bytesBeside([, type, values]: Entry): number {
  const bytes = TYPE_BYTES[type] * values.length;
  return bytes > 4 ? bytes : 0;
}

function writeDirectory(view: DataView, start: number, entries: Entry[], next: number): void {
  view.setUint16(start, entries.length, true);
  let beside = start + 6 + 12 * entries.length;
  entries.forEach((entry, index) => {
    const [tag, type, values] = entry;
    const at = start + 2 + 12 * index;
    view.setUint16(at, tag, true);
    view.setUint16(at + 2, type, true);
    view.setUint32(at + 4, values.length, true);
    const isInside = bytesBeside(entry) === 0;
    if (!isInside) view.setUint32(at + 8, beside, true);
    values.forEach((value, place) => {
      const to = (isInside ? at + 8 : beside) + place * TYPE_BYTES[type];
      if (type === 3) view.setUint16(to, value, true);
      else if (type === 4) view.setUint32(to, value, true);
      else view.setFloat64(to, value, true);
    });
    beside += bytesBeside(entry);
  });
  view.setUint32(start + 2 + 12 * entries.length, next, true);
}
