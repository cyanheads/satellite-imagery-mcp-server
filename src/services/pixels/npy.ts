/**
 * @fileoverview Band values out of the NumPy files the crop services answer with.
 * @module services/pixels/npy
 */

import { internalError } from '@cyanheads/mcp-ts-core/errors';
import { readNumpyHeader } from '@/services/shared/http.js';
import type { BandValues } from '@/services/types.js';

/** One crop as it arrived, in rows from north to south. */
export interface Crop {
  /** One array per band, in the order asked for. They view the body in place, so writing to them changes it. */
  readonly bands: readonly BandValues[];
  /** 0 where no band holds a value. The other values depend on the type of the file. */
  readonly mask: BandValues;
}

/**
 * Reads a body whose form `getBytes` has checked. The mask is the last layer, which both services append.
 * @throws `InternalError` when the body was not checked and is no NumPy file of a known type
 */
export function readCrop(body: Uint8Array): Crop {
  const header = readNumpyHeader(body);
  if (!header) throw internalError('A crop is not a NumPy file of a known type.');
  const { dataOffset, height, layers, type, width } = header;
  const pixels = width * height;
  const start = body.byteOffset + dataOffset;
  const view = (layer: number): BandValues => {
    switch (type) {
      case '|u1':
        return new Uint8Array(body.buffer, start + layer * pixels, pixels);
      case '<u2':
        return new Uint16Array(body.buffer, start + 2 * layer * pixels, pixels);
      case '<f4':
        return new Float32Array(body.buffer, start + 4 * layer * pixels, pixels);
    }
  };
  return {
    bands: Array.from({ length: layers - 1 }, (_, layer) => view(layer)),
    mask: view(layers - 1),
  };
}
