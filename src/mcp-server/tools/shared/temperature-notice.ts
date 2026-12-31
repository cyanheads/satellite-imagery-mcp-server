/**
 * @fileoverview Reading Landsat temperature maps.
 * @module mcp-server/tools/shared/temperature-notice
 */
import { MEASURE_METHODS } from '@/services/reference/reference-tables.js';

/** Includes recovery when a search yields no temperature map. */
export function temperatureNotice(complete: boolean): string {
  const { description, caveat } = MEASURE_METHODS.surface_temperature;
  const missing = complete
    ? ''
    : ' At least one date lacks a usable temperature image. Look for lwir11 or lwir in imagery_find_scenes with include_files enabled.';
  return `${description} ${caveat} Only clear pixels with valid temperatures from L2SP records are colored.${missing}`;
}
