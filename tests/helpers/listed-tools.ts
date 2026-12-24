/**
 * @fileoverview The answer of a server to `tools/list`, as a client reads it.
 * @module tests/helpers/listed-tools
 */

import type { AnyToolDefinition } from '@cyanheads/mcp-ts-core';
import { createWorkerHandler } from '@cyanheads/mcp-ts-core/worker';

/** JSON Schema of an object. */
export interface ListedSchema {
  properties: Record<string, Readonly<Record<string, unknown>>>;
  required?: string[];
  type: string;
}

/** One tool of the list. */
export interface ListedTool {
  annotations?: Record<string, unknown>;
  description?: string;
  inputSchema: ListedSchema;
  name: string;
  outputSchema?: ListedSchema;
}

const PROTOCOL = '2026-07-28';

/** Lists the tools of a server that registers these definitions. */
export async function listedTools(tools: readonly AnyToolDefinition[]): Promise<ListedTool[]> {
  const server = createWorkerHandler({ name: 'test', title: 'test', tools: [...tools] });
  const request = new Request('https://server.test/mcp', {
    method: 'POST',
    headers: {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      'MCP-Protocol-Version': PROTOCOL,
      'Mcp-Method': 'tools/list',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {
        _meta: {
          'io.modelcontextprotocol/protocolVersion': PROTOCOL,
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
  });
  const background = { passThroughOnException() {}, waitUntil() {} };
  const answer = await server.fetch(request, { LOG_LEVEL: 'error' } as never, background as never);
  const { result } = (await answer.json()) as { result: { tools: ListedTool[] } };
  return result.tools;
}
