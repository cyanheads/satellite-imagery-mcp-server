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

/** The file of a finished picture: JPEG for a photograph, and PNG for a map, which keeps every color of its legend exact. */
export type PictureFile = { readonly jpeg: Uint8Array } | { readonly png: Uint8Array };

/** Adds a picture to the response and returns its record. */
export type AddPicture = (file: PictureFile, facts: Omit<ImageFacts, 'block'>) => ImageOutput;

/** Returns a function that adds pictures to the response and numbers them from 1 in the order they are added, which is their order in `content[]`. */
export function pictureBlocks({ content }: Pick<Context, 'content'>): AddPicture {
  let block = 0;
  return (file, facts) => {
    block++;
    const [bytes, mimeType] = 'png' in file ? [file.png, 'image/png'] : [file.jpeg, 'image/jpeg'];
    const { buffer, byteLength, byteOffset } = bytes;
    content.image(Buffer.from(buffer, byteOffset, byteLength).toString('base64'), mimeType);
    return imageOutput({ ...facts, block });
  };
}
