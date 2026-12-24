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

/** Adds a picture to the response and returns its record. */
export type AddPicture = (jpeg: Uint8Array, facts: Omit<ImageFacts, 'block'>) => ImageOutput;

/** Returns a function that adds pictures to the response and numbers them from 1 in the order they are added, which is their order in `content[]`. */
export function pictureBlocks({ content }: Pick<Context, 'content'>): AddPicture {
  let block = 0;
  return (jpeg, facts) => {
    block++;
    const bytes = Buffer.from(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength);
    content.image(bytes.toString('base64'), 'image/jpeg');
    return imageOutput({ ...facts, block });
  };
}
