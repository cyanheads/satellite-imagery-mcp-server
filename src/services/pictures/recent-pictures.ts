/**
 * @fileoverview The recent image blocks of one stdio process. No file or directory is created by rendering a picture.
 * @module services/pictures/recent-pictures
 */

import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { config } from '@cyanheads/mcp-ts-core/config';
import { getServerConfig } from '@/config/server-config.js';
import { LIMITS } from '@/services/reference/reference-tables.js';

/** Attribution for the pixels in one block, including any layers used in its measurement. */
export interface PictureCredit {
  credits: readonly string[];
  license: string;
}

interface Picture extends PictureCredit {
  data: string;
  legend: { color: string; label: string }[];
  mimeType: 'image/jpeg' | 'image/png';
  role: string;
}

class RecentPictures {
  readonly #directory: string;
  readonly #pictures = new Map<string, Picture>();

  constructor(directory: string) {
    this.#directory = resolve(directory);
  }

  remember(picture: Picture): string {
    const id = crypto.randomUUID();
    // Keep the exact base64 sent to the client. The renderer may reuse its buffer.
    this.#pictures.set(id, {
      ...picture,
      legend: structuredClone(picture.legend),
      credits: [...picture.credits],
    });
    if (this.#pictures.size > LIMITS.recentPictures) {
      const oldest = this.#pictures.keys().next();
      if (!oldest.done) this.#pictures.delete(oldest.value);
    }
    return id;
  }

  async save(id: string, signal: AbortSignal) {
    const picture = this.#pictures.get(id);
    if (!picture) return;
    const { data, mimeType, role, license, credits, legend } = picture;
    const extension = mimeType === 'image/png' ? 'png' : 'jpg';
    const bytes = Buffer.from(data, 'base64');
    // Exclusive creation also protects an existing symlink and simultaneous saves.
    for (let copy = 1; ; copy++) {
      signal.throwIfAborted();
      const fileName = `${role}-${id}${copy === 1 ? '' : `-${copy}`}.${extension}`;
      const path = resolve(this.#directory, fileName);
      try {
        await writeFile(path, bytes, { flag: 'wx', mode: 0o600, signal });
        return {
          path,
          file_name: fileName,
          size_bytes: bytes.byteLength,
          mime_type: mimeType,
          license,
          credits: [...credits],
          legend: structuredClone(legend),
        };
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
      }
    }
  }
}

const directory = config.mcpTransportType === 'stdio' && getServerConfig().saveDir;

/** Registration and retention share one gate. HTTP requests never retain pictures for saving. */
export const recentPictures = directory ? new RecentPictures(directory) : undefined;
