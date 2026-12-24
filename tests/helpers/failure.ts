/**
 * @fileoverview Catches what a call throws, so a test can look at every part of it.
 * @module tests/helpers/failure
 */

import { McpError } from '@cyanheads/mcp-ts-core/errors';

/** What a call throws or rejects with. Throws when the call succeeds. */
export async function thrownBy(run: () => unknown): Promise<unknown> {
  let result: unknown;
  try {
    result = await run();
  } catch (error) {
    return error;
  }
  throw new Error(`The call should have failed. It returned ${JSON.stringify(result)}.`);
}

/** The same for a call that must fail with an `McpError`. */
export async function failureOf(run: () => unknown): Promise<McpError> {
  const error = await thrownBy(run);
  if (error instanceof McpError) return error;
  throw new Error('The call failed with something other than an McpError.', { cause: error });
}
