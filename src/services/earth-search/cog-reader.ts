/**
 * @fileoverview Reads parts of cloud-optimized GeoTIFF files by byte range: the directories first, then only the tiles asked for. Every byte comes through the server's own HTTP helper.
 * @module services/earth-search/cog-reader
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { McpError, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { GeoTIFF, type GeoTIFFImage, getDecoder } from 'geotiff';
import type { TileGround } from '@/services/earth-search/utm-lattice.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import { getBytes, type ReadKind, upstreamFor } from '@/services/shared/http.js';

/** Read when a file is opened. The directories of every level of a Sentinel-2 file take under 5 KB. */
const HEAD_BYTES = 16_384;
/** Tiles this close together in the file come in one request. */
const GAP_BYTES = 65_536;
/** Longest range of one request, unless a single tile is longer. */
const RANGE_BYTES = 4_194_304;

/** One resolution of a file: the full image, or an overview of it. */
export interface CogLevel {
  readonly heightPx: number;
  readonly image: GeoTIFFImage;
  /** Side of a pixel in meters. */
  readonly pixelM: number;
  readonly widthPx: number;
}

/** An open file. */
export interface Cog {
  /** 8 for `visual` and the class layer, 16 for a reflectance band. */
  readonly bitsPerSample: 8 | 16;
  readonly ground: TileGround;
  /** From the full image to the coarsest overview. */
  readonly levels: readonly CogLevel[];
  /** 3 for `visual`, else 1. */
  readonly samples: number;
  readonly url: string;
}

/** The pixels of one tile of a level. */
export interface CogTile {
  /** First column of the image after the tile. */
  readonly endX: number;
  /** First row of the image after the tile. */
  readonly endY: number;
  /** Pixels from one row to the next. The tiles at the right edge are filled up past the image. */
  readonly stridePx: number;
  /** Values from left to right and top to bottom, the samples of a pixel side by side. */
  readonly values: Uint8Array | Uint16Array;
  /** Column of the image the tile starts at. */
  readonly x: number;
  /** Row of the image the tile starts at. */
  readonly y: number;
}

/** What every read of one call shares. */
export interface ReadScope {
  readonly budget: CallBudget;
  readonly ctx: Context;
  /** Picks the timeouts of the pixel reads. */
  readonly kind: ReadKind;
}

type ReadRange = (offset: number, length: number) => Promise<Uint8Array>;

/**
 * Opens a file with one request.
 * @throws what `getBytes` throws, and `source_unavailable` when the body is no GeoTIFF in a UTM zone
 */
export function openCog(url: string, scope: ReadScope): Promise<Cog> {
  return asSource(url, scope, async () => {
    const file = await GeoTIFF.fromSource(new HeadSource(rangeReader(url, 'check', scope)));
    const count = await file.getImageCount();
    const images = await Promise.all(Array.from({ length: count }, (_, i) => file.getImage(i)));
    const [full] = images;
    if (!full) throw new Error('The file holds no image.');
    const [eastM = Number.NaN, northM = Number.NaN] = full.getOrigin();
    const [pixelM = Number.NaN] = full.getResolution();
    const [, half, number] =
      /^32([67])(\d{2})$/.exec(String(full.getGeoKeys()?.ProjectedCSTypeGeoKey)) ?? [];
    if (!half) throw new Error('The file is not in a UTM zone.');
    const [bitsPerSample] = (await full.getFileDirectory().loadValue('BitsPerSample')) ?? [];
    if (bitsPerSample !== 8 && bitsPerSample !== 16) {
      throw new Error(`The file holds values of ${bitsPerSample} bits.`);
    }
    const widthM = full.getWidth() * pixelM;
    return {
      url,
      bitsPerSample,
      samples: full.getSamplesPerPixel(),
      ground: {
        eastM,
        northM,
        widthM,
        heightM: full.getHeight() * pixelM,
        zone: { number: Number(number), south: half === '7' },
      },
      levels: images.map((image) => ({
        image,
        widthPx: image.getWidth(),
        heightPx: image.getHeight(),
        pixelM: widthM / image.getWidth(),
      })),
    };
  });
}

/**
 * Reads tiles of a level and hands each one over as it arrives, in no set order. Tiles the file leaves empty are skipped.
 * @param indices Tiles counted from the upper left corner, row by row.
 * @throws what `getBytes` throws, and `source_unavailable` when a tile can't be decoded
 */
export async function readTiles(
  { bitsPerSample, samples, url }: Cog,
  { heightPx, image, widthPx }: CogLevel,
  indices: readonly number[],
  scope: ReadScope,
  use: (tile: CogTile) => Promise<void>,
): Promise<void> {
  const stridePx = image.getTileWidth();
  const rowsPx = image.getTileHeight();
  const perRow = Math.ceil(widthPx / stridePx);
  const read = rangeReader(url, scope.kind, scope);
  const { decoder, ranges } = await asSource(url, scope, async () => ({
    decoder: await decoderOf(image),
    ranges: rangesOf(await Promise.all(indices.map((index) => locate(image, index)))),
  }));
  await Promise.all(
    ranges.map(async (range) => {
      const from = range[0]?.offset ?? 0;
      const last = range.at(-1) ?? { offset: 0, length: 0 };
      const body = await read(from, last.offset + last.length - from);
      for (const { index, length, offset } of range) {
        const values = await asSource(url, scope, async () => {
          const packed = body.slice(offset - from, offset - from + length);
          const bytes = await decoder.decode(packed.buffer);
          if (bytes.byteLength !== (stridePx * rowsPx * samples * bitsPerSample) / 8) {
            throw new Error('A tile of the file has another size than stated.');
          }
          return bitsPerSample === 8 ? new Uint8Array(bytes) : new Uint16Array(bytes);
        });
        const x = (index % perRow) * stridePx;
        const y = Math.floor(index / perRow) * rowsPx;
        await use({
          x,
          y,
          endX: Math.min(x + stridePx, widthPx),
          endY: Math.min(y + rowsPx, heightPx),
          stridePx,
          values,
        });
      }
    }),
  );
}

/** Serves the GeoTIFF library from the first bytes of a file, and by further requests in the rare case that a directory lies beyond them. */
class HeadSource {
  readonly fileSize = null;
  readonly #read: ReadRange;
  #head: Promise<Uint8Array> | undefined;

  constructor(read: ReadRange) {
    this.#read = read;
  }

  fetch(slices: { length: number; offset: number }[]): Promise<ArrayBufferLike[]> {
    return Promise.all(slices.map((slice) => this.#bytes(slice)));
  }

  async fetchSlice(slice: { length: number; offset: number }) {
    return { ...slice, data: await this.#bytes(slice) };
  }

  async close(): Promise<void> {}

  async #bytes({ length, offset }: { length: number; offset: number }): Promise<ArrayBufferLike> {
    this.#head ??= this.#read(0, HEAD_BYTES);
    const head = await this.#head;
    const isWholeFile = head.length < HEAD_BYTES;
    if (isWholeFile || offset + length <= head.length) {
      return head.slice(offset, offset + length).buffer;
    }
    const bytes = await this.#read(offset, length);
    return bytes.slice().buffer;
  }
}

function rangeReader(url: string, kind: ReadKind, { budget, ctx }: ReadScope): ReadRange {
  const upstream = upstreamFor(url);
  return async (offset, length) => {
    const headers = { Range: `bytes=${offset}-${offset + length - 1}` };
    const body = await getBytes(upstream, { url, kind, headers }, budget, ctx);
    return body ?? new Uint8Array();
  };
}

/** Where a tile lies in the file. */
interface FileTile {
  readonly index: number;
  readonly length: number;
  readonly offset: number;
}

async function locate(image: GeoTIFFImage, index: number): Promise<FileTile> {
  const directory = image.getFileDirectory();
  const [offset, length] = await Promise.all([
    directory.loadValueIndexed('TileOffsets', index),
    directory.loadValueIndexed('TileByteCounts', index),
  ]);
  if (offset === undefined || length === undefined) {
    throw new Error(`The file lists no tile ${index}.`);
  }
  return { index, offset: Number(offset), length: Number(length) };
}

/** Joins tiles that lie close together into the ranges to ask for. */
function rangesOf(tiles: readonly FileTile[]): FileTile[][] {
  const ranges: FileTile[][] = [];
  for (const tile of tiles.toSorted((a, b) => a.offset - b.offset)) {
    // The writer marks a tile without any data by a length of 0.
    if (tile.length === 0) continue;
    const range = ranges.at(-1);
    const first = range?.[0];
    const last = range?.at(-1);
    const joins =
      first &&
      last &&
      tile.offset - (last.offset + last.length) <= GAP_BYTES &&
      tile.offset + tile.length - first.offset <= RANGE_BYTES;
    if (joins) range.push(tile);
    else ranges.push([tile]);
  }
  return ranges;
}

async function decoderOf(image: GeoTIFFImage) {
  const directory = image.getFileDirectory();
  const [compression, predictor, bitsPerSample, planarConfiguration] = await Promise.all([
    directory.loadValue('Compression'),
    directory.loadValue('Predictor'),
    directory.loadValue('BitsPerSample'),
    directory.loadValue('PlanarConfiguration'),
  ]);
  return getDecoder(compression ?? 1, {
    tileWidth: image.getTileWidth(),
    tileHeight: image.getTileHeight(),
    predictor: predictor ?? 1,
    bitsPerSample: bitsPerSample ?? 1,
    planarConfiguration: planarConfiguration ?? 1,
  });
}

/** Runs work on the content of a file. What the library throws at a damaged file becomes a failed source; failures of a request and the end of the call pass unchanged. */
async function asSource<T>(url: string, { budget }: ReadScope, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof McpError || budget.signal.aborted) throw error;
    const { host } = new URL(url);
    throw serviceUnavailable(
      `The image source failed: ${host} holds a file that can't be read.`,
      { reason: 'source_unavailable', host },
      { cause: error },
    );
  }
}
