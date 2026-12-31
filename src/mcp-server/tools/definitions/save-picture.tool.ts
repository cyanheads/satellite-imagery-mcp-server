/**
 * @fileoverview Saves a previously returned image block in the operator's local folder.
 * @module mcp-server/tools/definitions/save-picture.tool
 */

import { disabledTool, tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { fieldLine, fields, nestedLines } from '@/mcp-server/tools/shared/format.js';
import { ImageSchema, MethodSchema, SceneSchema } from '@/mcp-server/tools/shared/outputs.js';
import { recentPictures } from '@/services/pictures/recent-pictures.js';
import { isNonCommercial, LIMITS } from '@/services/reference/reference-tables.js';
import { startCallBudget } from '@/services/shared/call-budget.js';

const savePicture = tool('imagery_save_picture', {
  description: `Save the exact JPEG or PNG from one of this server's last ${LIMITS.recentPictures} picture blocks to the configured local folder. Pass picture_id from the image record. Each call creates a new file, even for the same ID. Keep the returned legend, license and credits with it.`,
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  auth: ['tool:imagery_save_picture:write'],
  input: z.object({
    picture_id: z
      .string()
      .min(1)
      .max(36)
      .describe(
        'ID from an image returned by imagery_get_image, imagery_compare_dates or imagery_get_land_cover in this session.',
      ),
  }),
  output: z.object({
    path: z.string().describe('Absolute path of the new file on the computer running this server.'),
    file_name: z.string().describe('File name within the configured folder.'),
    size_bytes: z.number().int().describe('Number of bytes written.'),
    mime_type: z.enum(['image/jpeg', 'image/png']).describe('Media type of the saved image.'),
    legend: ImageSchema.shape.legend,
    license: SceneSchema.shape.license,
    non_commercial: SceneSchema.shape.non_commercial,
    credits: MethodSchema.shape.credits,
  }),
  errors: [
    {
      reason: 'unknown_picture',
      code: JsonRpcErrorCode.NotFound,
      when: 'The ID is unknown or the picture is no longer in memory.',
      recovery:
        'Repeat the original picture or map call and use the new picture_id from its image record.',
    },
    {
      reason: 'save_failed',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The server could not write the picture to the configured folder.',
      recovery:
        'Check that IMAGERY_SAVE_DIR exists, is writable and has space. Check for an incomplete file before calling again.',
    },
  ],
  async handler({ picture_id }, ctx) {
    using budget = startCallBudget(ctx.signal);
    const saved = await recentPictures?.save(picture_id, budget.signal).catch((error: unknown) => {
      ctx.signal.throwIfAborted();
      if (!budget.expired && !(error instanceof Error && 'code' in error && 'syscall' in error))
        throw error;
      throw ctx.fail(
        'save_failed',
        'Could not save the image in IMAGERY_SAVE_DIR.',
        {},
        { cause: error },
      );
    });
    if (!saved)
      throw ctx.fail('unknown_picture', 'This server has no recent picture with that ID.');
    return { ...saved, non_commercial: isNonCommercial(saved.license) };
  },
  format: ({
    path,
    file_name,
    size_bytes,
    mime_type,
    legend,
    license,
    non_commercial,
    credits,
  }) => [
    {
      type: 'text',
      text: [
        '## Saved picture',
        fieldLine({ path, file_name, size_bytes, mime_type }),
        ...nestedLines(
          'legend',
          legend.map(({ color, label }) => fields({ color, label })),
        ),
        fieldLine({ license, non_commercial }),
        ...nestedLines('credits', credits.map(escapeMarkdownInline)),
      ].join('\n'),
    },
  ],
});

/** Show the operator how to enable saving without exposing file writes to HTTP clients. */
export const savePictureTool = recentPictures
  ? savePicture
  : disabledTool(savePicture, {
      reason: 'Saving requires a local stdio connection and a destination folder.',
      hint: 'Set IMAGERY_SAVE_DIR to an existing folder and start the server over stdio.',
    });
