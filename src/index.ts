#!/usr/bin/env node
/**
 * @fileoverview satellite-imagery-mcp-server MCP server entry point.
 * @module index
 */

import { createApp } from '@cyanheads/mcp-ts-core';
import { getServerConfig } from '@/config/server-config.js';
import { SERVER_INSTRUCTIONS } from '@/mcp-server/server-instructions.js';
import { allToolDefinitions } from '@/mcp-server/tools/definitions/index.js';
import { disposeServices, initServices } from '@/services/init-services.js';

await createApp({
  name: 'satellite-imagery-mcp-server',
  title: 'satellite-imagery-mcp-server',
  instructions: SERVER_INSTRUCTIONS,
  sessionMode: 'stateless',
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  tools: allToolDefinitions,
  skills: 'skills',
  setup() {
    getServerConfig();
    initServices();
  },
  teardown() {
    disposeServices();
  },
});
