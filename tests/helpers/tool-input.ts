/**
 * @fileoverview Shows input fields the way a client meets them: the schema that `tools/list` answers with, and what a call makes of its arguments.
 * @module tests/helpers/tool-input
 */

import { type AnyToolDefinition, tool, z } from '@cyanheads/mcp-ts-core';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { listedTools } from './listed-tools.js';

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
export async function listedSchema(
  definition: AnyToolDefinition,
): Promise<{ properties: Record<string, FieldSchema>; required?: string[] }> {
  const [listed] = await listedTools([definition]);
  if (!listed) throw new Error('The server listed no tool.');
  return listed.inputSchema;
}

/** The same for fields without a tool of their own. */
export const listedFields = (fields: z.ZodRawShape) => listedSchema(echoOf(fields));
