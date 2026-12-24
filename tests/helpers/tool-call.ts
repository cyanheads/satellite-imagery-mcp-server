/**
 * @fileoverview Calls a tool on fake timers and reads its answer on both surfaces, the structured one and the text. Call `useFreshClock` first.
 * @module tests/helpers/tool-call
 */

import type { AnyToolDefinition } from '@cyanheads/mcp-ts-core';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { runToEnd } from './clock.js';
import { runWithFiles } from './file-clock.js';
import { plainText } from './markdown.js';

/** The failure of a call as a client reads it. */
export interface ToolFailure {
  code: number;
  data: Record<string, unknown>;
  message: string;
}

/** One answer. `T` is the output of the tool with its enrichment. */
export interface ToolAnswer<T> {
  elapsedMs: number;
  /** The image blocks in their order, as JPEG files. */
  pictures: Uint8Array[];
  /** The structured result. Reading it throws when the call failed. */
  readonly result: T;
  /** The text blocks as a person sees them, without Markdown escapes. */
  text: string;
  /** The text blocks as they were sent. */
  textSent: string;
}

/**
 * Sends a call and waits for its answer. Throws when it fails.
 * @param drive Runs the clock. `runToEnd` skips over the waiting of a call that unpacks no file.
 */
export async function callTool<T>(
  definition: AnyToolDefinition,
  args: Readonly<Record<string, unknown>>,
  signal: AbortSignal = new AbortController().signal,
  drive: typeof runToEnd = runWithFiles,
): Promise<ToolAnswer<T>> {
  const { elapsedMs, isError, pictures, structured, textSent } = await send(
    definition,
    args,
    signal,
    drive,
  );
  if (isError) throw new Error(`The call failed: ${textSent}`);
  return { elapsedMs, pictures, result: structured as T, text: plainText(textSent), textSent };
}

/** Sends a call that must fail, and gives its failure with the text beside it. The call must not unpack a file. */
export async function failingCall(
  definition: AnyToolDefinition,
  args: Readonly<Record<string, unknown>>,
  signal: AbortSignal = new AbortController().signal,
  drive = runToEnd,
): Promise<ToolFailure & { elapsedMs: number; text: string }> {
  const { elapsedMs, isError, structured, textSent } = await send(definition, args, signal, drive);
  if (!isError) throw new Error(`The call should have failed. It answered: ${textSent}`);
  const { error } = structured as { error: ToolFailure };
  return { ...error, data: error.data ?? {}, elapsedMs, text: plainText(textSent) };
}

async function send(
  definition: AnyToolDefinition,
  args: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
  drive: typeof runToEnd,
) {
  const { elapsedMs, error, value } = await drive(() =>
    runToolContract(definition, args, { context: { signal } }),
  );
  if (!value) throw error;
  const { content, isError, structuredContent } = value;
  const textSent = content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
  const pictures = content.flatMap((block): Uint8Array[] =>
    block.type === 'image' ? [Uint8Array.from(Buffer.from(block.data, 'base64'))] : [],
  );
  return {
    elapsedMs,
    isError: isError === true,
    pictures,
    structured: structuredContent,
    textSent,
  };
}

/**
 * Fields of a structured result whose value the text does not show, by their path. A string counts when the text holds it anywhere, and a number or a boolean only behind its own name.
 * @param text Without Markdown escapes.
 */
export function missingFromText(result: unknown, text: string, path = ''): string[] {
  if (result === undefined) return [];
  if (Array.isArray(result) && result.every((entry) => typeof entry === 'number')) {
    return text.includes(result.join(', ')) ? [] : [path];
  }
  if (typeof result === 'object' && result !== null) {
    return Object.entries(result).flatMap(([name, value]) =>
      missingFromText(value, text, path ? `${path}.${name}` : name),
    );
  }
  const name = path.split('.').at(-1);
  const isShown =
    typeof result === 'string' ? holds(text, result) : text.includes(`${name}: ${result}`);
  return isShown ? [] : [path];
}

/** Text of several lines stands in a quote, with a mark in front of every line. */
function holds(text: string, value: string): boolean {
  return value.split('\n').every((line) => text.includes(line));
}
