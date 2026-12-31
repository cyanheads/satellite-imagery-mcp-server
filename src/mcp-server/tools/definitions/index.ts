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
import { savePictureTool } from '@/mcp-server/tools/definitions/save-picture.tool.js';

/** The tools shared by all deployments, in listing order. */
export const readOnlyTools = [
  getImageTool,
  compareDatesTool,
  measureAreaTool,
  getLandCoverTool,
  findScenesTool,
  findDisastersTool,
  listReferenceTool,
];

/** The framework omits disabled tools from MCP registration. */
export const allToolDefinitions = [...readOnlyTools, savePictureTool];
