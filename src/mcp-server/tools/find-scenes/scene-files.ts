/**
 * @fileoverview The original files of a pass: their shape in the result of `imagery_find_scenes`, and their lines in its text.
 * @module mcp-server/tools/find-scenes/scene-files
 */

import { z } from '@cyanheads/mcp-ts-core';
import { markdownLink } from '@cyanheads/mcp-ts-core/utils';
import { fieldLine } from '@/mcp-server/tools/shared/format.js';
import { roundPixelM } from '@/mcp-server/tools/shared/outputs.js';
import { getServices } from '@/services/registry.js';
import type { Pass } from '@/services/types.js';

/** One file. */
export const FileSchema = z
  .object({
    asset: z.string().describe('Name of the file in the catalog, such as B04 or visual.'),
    title: z.string().optional().describe('What the file holds, as the publisher says it.'),
    url: z.string().describe('Address of the file.'),
    m_per_px: z.number().optional().describe('Ground size of one pixel in meters.'),
    width_px: z.number().int().optional().describe('Width in pixels.'),
    height_px: z.number().int().optional().describe('Height in pixels.'),
    size_bytes: z.number().int().optional().describe('Size of the file in bytes.'),
    tile: z
      .string()
      .describe("Tile or item the file belongs to, under the publisher's own file ID."),
    taken_at: z.string().describe('UTC time of that tile, ISO 8601.'),
    open_with: z
      .string()
      .optional()
      .describe(
        'Open this URL first; its JSON answer holds a link to the file that works for a short time. Absent when url opens directly.',
      ),
  })
  .describe('One file.');

type FileOutput = z.infer<typeof FileSchema>;

/** The files of a pass over the area it was searched with. */
export function filesOutput(pass: Pass): FileOutput[] {
  return getServices()
    .catalog.files(pass)
    .map(
      ({ asset, heightPx, mPerPx, openWith, sizeBytes, takenAt, tile, title, url, widthPx }) => ({
        asset,
        ...(title !== undefined && { title }),
        url,
        ...(mPerPx !== undefined && { m_per_px: roundPixelM(mPerPx) }),
        ...(widthPx !== undefined && { width_px: widthPx }),
        ...(heightPx !== undefined && { height_px: heightPx }),
        ...(sizeBytes !== undefined && { size_bytes: sizeBytes }),
        tile,
        taken_at: takenAt,
        ...(openWith !== undefined && { open_with: openWith }),
      }),
    );
}

/** Every file under the tile it belongs to. */
export function formatFiles(files: readonly FileOutput[]): string[] {
  const tiles = Map.groupBy(files, ({ taken_at, tile }) => fieldLine({ tile, taken_at }));
  return Array.from(tiles, ([heading, own]) => [
    `  ${heading}`,
    ...own.map(({ asset, height_px, m_per_px, open_with, size_bytes, title, url, width_px }) => {
      const facts = fieldLine({ asset, title, m_per_px, width_px, height_px, size_bytes });
      const way = open_with === undefined ? 'not available' : markdownLink('open first', open_with);
      return `    ${facts}; url: ${markdownLink(asset, url)}; open_with: ${way}`;
    }),
  ]).flat();
}
