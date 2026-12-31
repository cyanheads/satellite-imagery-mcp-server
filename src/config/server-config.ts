/**
 * @fileoverview Environment variables of this server, apart from the framework's own.
 * @module config/server-config
 */

import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';

const ServerConfigSchema = z.object({
  geocoderUrl: z
    .url({ protocol: /^https?$/ })
    .default('https://nominatim.openstreetmap.org')
    .transform((url) => url.replace(/\/+$/, ''))
    .describe('Base URL of a Nominatim-compatible geocoder, without a slash at the end.'),
  clampLimits: z
    .stringbool()
    .default(true)
    .describe('True lowers a count above its cap and says so. False rejects it.'),
  saveDir: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Existing folder for saving pictures over stdio.'),
});

/** Parsed settings of this server. */
export type ServerConfig = z.infer<typeof ServerConfigSchema>;

let parsed: ServerConfig | undefined;

/** The settings, parsed on the first call. Throws a `ConfigurationError` that names the variable, so `setup` calls it to stop a bad start. */
export function getServerConfig(): ServerConfig {
  parsed ??= parseEnvConfig(ServerConfigSchema, {
    geocoderUrl: 'IMAGERY_GEOCODER_URL',
    clampLimits: 'IMAGERY_CLAMP_LIMITS',
    saveDir: 'IMAGERY_SAVE_DIR',
  });
  return parsed;
}
