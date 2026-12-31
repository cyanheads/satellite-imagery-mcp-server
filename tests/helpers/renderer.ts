/**
 * @fileoverview A reply that cuts crops as the two crop services do, from ground a test describes by longitude and latitude.
 * @module tests/helpers/renderer
 */

import { body, type Reply, type SentRequest, status } from './fake-network.js';
import { npyFile } from './npy.js';

/** Addresses of the crop services, for `FakeNetwork.on`. */
export const PLANETARY_CROPS = 'planetarycomputer.microsoft.com/api/data/v1/item/bbox/*';
export const HOT_CROPS = 'api.imagery.hotosm.org/raster/collections/*';

/** Bytes that pass for a JPEG file, sent for every crop asked for as a picture. */
export const PICTURE = Uint8Array.of(0xff, 0xd8, 1, 2, 3, 0xff, 0xd9);

/** Values of a file at a point, one per band, or one number for a file of one band. `undefined` stands for no data. */
export type Ground = (
  file: { asset: string; item: string },
  longitude: number,
  latitude: number,
) => number | readonly number[] | undefined;

/** A crop as a request asks for it. */
export interface AskedCrop {
  assets: string[];
  bbox: number[];
  format: string;
  height: number;
  items: string[];
  parameters: URLSearchParams;
  width: number;
}

/** Bands of the files that hold more than one. */
const BANDS = new Map([
  ['visual', 3],
  ['image', 4],
  ['udm2', 8],
]);
const BYTE_FILES = new Set([
  'visual',
  'image',
  'udm2',
  'SCL',
  'seasonality',
  'transitions',
  'occurrence',
  'data',
]);
/** Collections of decimal numbers. */
const FLOAT_COLLECTIONS = new Set(['sentinel-1-rtc', 'cop-dem-glo-30']);

export function cropIn({ url }: SentRequest): AskedCrop {
  const [, box = '', width, height, format = ''] =
    /\/bbox\/([^/]+)\/(\d+)x(\d+)\.(\w+)$/.exec(url.pathname) ?? [];
  const parameters = url.searchParams;
  return {
    assets: parameters.getAll('assets'),
    bbox: box.split(',').map(Number),
    format,
    height: Number(height),
    items: [
      parameters.get('item') ??
        decodeURIComponent(url.pathname.split('/items/')[1]?.split('/')[0] ?? ''),
    ],
    parameters,
    width: Number(width),
  };
}

/** Cuts crops out of the ground. The first of several items with a value supplies a pixel, and the mask is 0 where none has one. */
export function renderer(ground: Ground): Reply {
  return (request) => {
    const { assets, bbox, format, height, items, parameters, width } = cropIn(request);
    if (format === 'jpg') return body(PICTURE)(request);
    const [west = 0, south = 0, east = 0, north = 0] = bbox;
    const chosen = parameters.get('asset_bidx')?.split('|')[1]?.split(',').map(Number);
    const counts = assets.map((asset) => chosen?.length ?? BANDS.get(asset) ?? 1);
    const layers = counts.reduce((sum, count) => sum + count, 1);
    const pixels = width * height;
    const values = new (arrayFor(assets, parameters.get('collection')))(layers * pixels);
    let isEmpty = true;
    for (let pixel = 0; pixel < pixels; pixel++) {
      const longitude = west + (((pixel % width) + 0.5) * (east - west)) / width;
      const latitude = north - ((Math.floor(pixel / width) + 0.5) * (north - south)) / height;
      let layer = 0;
      let hasAll = true;
      for (const [index, asset] of assets.entries()) {
        const found = items
          .map((item) => ground({ asset, item }, longitude, latitude))
          .find((value) => value !== undefined);
        const bands = typeof found === 'number' ? [found] : found;
        hasAll &&= bands !== undefined;
        for (let band = 0; band < (counts[index] ?? 1); band++) {
          values[layer * pixels + pixel] = bands?.[chosen ? (chosen[band] ?? 0) - 1 : band] ?? 0;
          layer++;
        }
      }
      if (!hasAll) continue;
      values[layer * pixels + pixel] = 255;
      isEmpty = false;
    }
    // Outside every image HOT answers without a body, and Planetary Computer with an empty crop.
    if (isEmpty && request.url.pathname.includes('/items/')) return status(204)(request);
    return body(npyFile(values, [layers, height, width]))(request);
  };
}

function arrayFor(assets: readonly string[], collection: string | null) {
  if (collection && FLOAT_COLLECTIONS.has(collection)) return Float32Array;
  return assets.every((asset) => BYTE_FILES.has(asset)) ? Uint8Array : Uint16Array;
}
