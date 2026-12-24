/**
 * @fileoverview The tools this server registers.
 * @module mcp-server/tools/definitions
 */

import { compareDatesTool } from '@/mcp-server/tools/definitions/compare-dates.tool.js';
import { findDisastersTool } from '@/mcp-server/tools/definitions/find-disasters.tool.js';
import { findScenesTool } from '@/mcp-server/tools/definitions/find-scenes.tool.js';
import { getImageTool } from '@/mcp-server/tools/definitions/get-image.tool.js';
import { getLandCoverTool } from '@/mcp-server/tools/definitions/get-land-cover.tool.js';
import { listReferenceTool } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import { measureAreaTool } from '@/mcp-server/tools/definitions/measure-area.tool.js';

/** Every tool, in the order `tools/list` returns them. */
export const allToolDefinitions = [
  getImageTool,
  compareDatesTool,
  measureAreaTool,
  getLandCoverTool,
  findScenesTool,
  findDisastersTool,
  listReferenceTool,
];
