/**
 * @fileoverview A reply that serves the open files of made-up Sentinel-2 tiles by byte range.
 * @module tests/helpers/open-tiles
 */

import { type CogContent, cogFile, openFile } from './cog.js';
import { type Reply, status } from './fake-network.js';

/** Values of a file: one for every pixel, or by the column and row of its full image. */
export type TileValue = number | readonly number[] | ((column: number, row: number) => number);

/** One tile: where it lies, and its files by the name they have in their folder, such as `B04`, `SCL`, or `TCI`. */
export interface OpenTile extends Pick<CogContent, 'epsg' | 'origin' | 'pixelM' | 'sizePx'> {
  files: Readonly<Record<string, TileValue>>;
}

/** Files of 8 bits. All others have 16. */
const BYTE_FILES = new Set(['SCL', 'TCI']);

/**
 * Serves the files of tiles by the name of their folder, which is the ID of the Earth Search item. Any other file is a 404.
 * Every file has one resolution, and tiles of half its side.
 */
export function openTiles(tiles: Readonly<Record<string, OpenTile>>): Reply {
  const written = new Map<string, Uint8Array>();
  return (request) => {
    const { pathname } = request.url;
    const [, folder = '', name = ''] = /([^/]+)\/(\w+)\.tif$/.exec(pathname) ?? [];
    const tile = tiles[folder];
    const value = tile?.files[name];
    if (!tile || value === undefined) return status(404)(request);
    const file = written.get(pathname) ?? write(tile, name, value);
    written.set(pathname, file);
    return openFile(file)(request);
  };
}

function write({ files: _, ...place }: OpenTile, name: string, value: TileValue): Uint8Array {
  return cogFile({
    ...place,
    bits: BYTE_FILES.has(name) ? 8 : 16,
    samples: Array.isArray(value) ? value.length : 1,
    tilePx: Math.ceil(place.sizePx / 2),
    value: typeof value === 'function' ? value : () => value,
  });
}
