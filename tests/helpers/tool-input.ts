/**
 * @fileoverview Shows input fields the way a client meets them: the schema that `tools/list` answers with, and what a call makes of its arguments.
 * @module tests/helpers/tool-input
 */

import { type AnyToolDefinition, tool, z } from '@cyanheads/mcp-ts-core';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { createWorkerHandler } from '@cyanheads/mcp-ts-core/worker';

/** JSON Schema of one input field. */
export type FieldSchema = Readonly<Record<string, unknown>>;

/** What a call makes of its arguments: the parsed input, or the message that refuses them. */
export type Reading =
  { input: Record<string, unknown>; refusal?: undefined } | { input?: undefined; refusal: string };

/** A tool that takes the fields and gives back the input as its handler got it. */
function echoOf(fields: z.ZodRawShape) {
  return tool('imagery_echo', {
    description: 'Gives back its input.',
    input: z.object(fields),
    output: z.object({ input: z.string().describe('The parsed input as JSON.') }),
    handler: (input) => ({ input: JSON.stringify(input) }),
    format: ({ input }) => [{ type: 'text', text: input }],
  });
}

/** Sends arguments through the validation of a real call. */
export async function readAs(
  fields: z.ZodRawShape,
  args: Readonly<Record<string, unknown>>,
): Promise<Reading> {
  const { content, isError, structuredContent } = await runToolContract(echoOf(fields), args);
  const [text] = content;
  if (isError) return { refusal: text?.type === 'text' ? text.text : '' };
  return { input: JSON.parse((structuredContent as { input: string }).input) };
}

/** Input schema of a tool in the answer of a server to `tools/list`. */
export async function listedSchema(definition: AnyToolDefinition): Promise<{
  properties: Record<string, FieldSchema>;
  required?: string[];
}> {
  const PROTOCOL = '2026-07-28';
  const server = createWorkerHandler({ name: 'test', title: 'test', tools: [definition] });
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
  const settings = { LOG_LEVEL: 'error' };
  const background = { passThroughOnException() {}, waitUntil() {} };
  const answer = await server.fetch(request, settings as never, background as never);
  const { result } = (await answer.json()) as { result: { tools: { inputSchema: never }[] } };
  const [listed] = result.tools;
  if (!listed) throw new Error('The server listed no tool.');
  return listed.inputSchema;
}

/** The same for fields without a tool of their own. */
export const listedFields = (fields: z.ZodRawShape) => listedSchema(echoOf(fields));
