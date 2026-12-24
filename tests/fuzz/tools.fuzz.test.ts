/**
 * @fileoverview Random input to every tool, on a network that finds nothing: first what the schemas allow and what attacks look like, then mixes of the values that callers send.
 * @module tests/fuzz/tools.fuzz.test
 */

import type { AnyToolDefinition } from '@cyanheads/mcp-ts-core';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { fuzzTool } from '@cyanheads/mcp-ts-core/testing/fuzz';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allToolDefinitions } from '@/mcp-server/tools/definitions/index.js';
import { disposeServices, initServices } from '@/services/init-services.js';
import { argumentsFor } from '../helpers/caller-values.js';
import { FakeNetwork } from '../helpers/fake-network.js';
import { runWithFiles } from '../helpers/file-clock.js';
import { useFreshClock } from '../helpers/fresh-clock.js';
import { plainText } from '../helpers/markdown.js';
import { serveNothing } from '../helpers/nothing-found.js';
import { notInText } from '../helpers/shown-in-text.js';

const SEED = 20_261_223;
const definitions = allToolDefinitions.map(
  (definition: AnyToolDefinition) => [definition.name, definition] as const,
);
const network = new FakeNetwork();

beforeEach(() => {
  useFreshClock('2026-12-23T12:00:00Z');
  network.install();
  serveNothing(network);
  initServices();
});

afterEach(() => {
  disposeServices();
  vi.useRealTimers();
  network.restore();
});

/** Runs on the fake clock, on which waiting costs nothing. */
async function onFakeTime<T>(run: () => Promise<T>): Promise<T> {
  const ending = await runWithFiles(run);
  if (ending.error !== undefined) throw ending.error;
  return ending.value as T;
}

describe('values of the right and of the wrong type', () => {
  it.each(definitions)('do not break %s, nor show what is inside it', async (_, definition) => {
    const report = await onFakeTime(() =>
      // Longer than the 50 s of a call, so one that runs on is reported as a crash.
      fuzzTool(definition, { numRuns: 50, numAdversarial: 30, seed: SEED, timeout: 60_000 }),
    );
    expect(report.crashes).toEqual([]);
    expect(report.leaks).toEqual([]);
    expect(report.prototypePollution).toBe(false);
  });
});

/** What no answer shows: a value that was missing, a stack, or a path of the server. */
const INSIDES = /\bundefined\b|\bNaN\b|\[object |node_modules|\/Users\/|\/home\/|\bat \S+ \(/;

interface Failure {
  data?: { reason?: string; recovery?: { hint?: string } };
}

describe('a mix of the values that callers send', () => {
  it.each(definitions)(
    'gets an answer from %s, or the reason why not with the next step',
    async (name, definition) => {
      const reasons = definition.errors?.map(({ reason }) => reason) ?? [];
      let answered = 0;
      const property = fc.asyncProperty(argumentsFor(name), async (args) => {
        const startedAt = Date.now();
        const { content, isError, structuredContent } = await runToolContract(definition, args);
        expect(Date.now() - startedAt).toBeLessThanOrEqual(50_000);
        const text = plainText(
          content.map((block) => (block.type === 'text' ? block.text : '')).join('\n'),
        );
        if (!isError) {
          answered++;
          expect(text).not.toMatch(INSIDES);
          expect(notInText({ result: structuredContent, text })).toEqual([]);
          return;
        }
        const { data } = (structuredContent as { error: Failure }).error;
        // The schema refused the arguments. Any other failure has a known reason and a way out.
        if (data?.reason === 'invalid_arguments') return;
        expect(reasons).toContain(data?.reason);
        expect(data?.recovery?.hint).toMatch(/\w+ \w+/);
        // The text sets the names of fields as code.
        expect(text.replaceAll('`', '')).toContain(data?.recovery?.hint);
      });
      await onFakeTime(() => fc.assert(property, { numRuns: 100, seed: SEED }));
      // Enough of the calls get past the schema and the checks of single fields.
      expect(answered).toBeGreaterThan(30);
    },
  );
});
