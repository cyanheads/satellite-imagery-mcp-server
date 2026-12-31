/**
 * @fileoverview Turns finished pictures into image blocks with their records.
 * @module mcp-server/tools/shared/picture
 */

import { Buffer } from 'node:buffer';
import type { Context } from '@cyanheads/mcp-ts-core';
import {
  type ImageFacts,
  type ImageOutput,
  imageOutput,
} from '@/mcp-server/tools/shared/outputs.js';
import { type PictureCredit, recentPictures } from '@/services/pictures/recent-pictures.js';

/** The file of a finished picture: JPEG for a photograph, and PNG for a map, which keeps every color of its legend exact. */
export type PictureFile = { readonly jpeg: Uint8Array } | { readonly png: Uint8Array };

/** Adds a picture to the response and returns its record. */
export type AddPicture = (
  file: PictureFile,
  facts: Omit<ImageFacts, 'block'>,
  credit: PictureCredit,
) => ImageOutput;

/** Returns a function that adds pictures to the response and numbers them from 1 in the order they are added, which is their order in `content[]`. */
export function pictureBlocks({ content }: Pick<Context, 'content'>): AddPicture {
  let block = 0;
  return (file, facts, credit) => {
    block++;
    const [bytes, mimeType] =
      'png' in file ? ([file.png, 'image/png'] as const) : ([file.jpeg, 'image/jpeg'] as const);
    const { buffer, byteLength, byteOffset } = bytes;
    const data = Buffer.from(buffer, byteOffset, byteLength).toString('base64');
    content.image(data, mimeType);
    const image = imageOutput({ ...facts, block });
    if (recentPictures) {
      image.picture_id = recentPictures.remember({
        data,
        mimeType,
        role: image.role,
        legend: image.legend,
        ...credit,
      });
    }
    return image;
  };
}
