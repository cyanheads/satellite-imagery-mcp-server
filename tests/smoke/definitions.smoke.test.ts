/**
 * @fileoverview Tests of the whole surface: the tools a client finds in `tools/list`, and that each one answers a plain call.
 * @module tests/smoke/definitions.smoke.test
 */

import type { AnyToolDefinition } from '@cyanheads/mcp-ts-core';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { allToolDefinitions, readOnlyTools } from '@/mcp-server/tools/definitions/index.js';
import { disposeServices, initServices } from '@/services/init-services.js';
import { FakeNetwork } from '../helpers/fake-network.js';
import { useFreshClock } from '../helpers/fresh-clock.js';
import { type ListedTool, listedTools } from '../helpers/listed-tools.js';
import { serveNothing } from '../helpers/nothing-found.js';
import { callTool } from '../helpers/tool-call.js';
import type { FieldSchema } from '../helpers/tool-input.js';

const definitions: readonly AnyToolDefinition[] = readOnlyTools;

/** What a client can leave out, by tool, with the value it gets then. */
const DEFAULTS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  imagery_get_image: {
    date: 'latest',
    search_days: 30,
    source: 'auto',
    max_area_cloud: 20,
    size_px: 1024,
  },
  imagery_compare_dates: {
    search_days: 45,
    source: 'auto',
    max_area_cloud: 20,
    change: 'none',
    size_px: 1024,
  },
  imagery_measure_area: { every: 'month', min_clear_percent: 80, source: 'auto', max_points: 6 },
  imagery_get_land_cover: { years: [2017, 2025], include_map: false, size_px: 1024 },
  imagery_find_scenes: { sort: 'newest', include_files: false, limit: 10 },
  imagery_find_disasters: { limit: 10 },
  imagery_list_reference: {},
};
const NAMES = Object.keys(DEFAULTS);
const AREA_FIELDS = ['place', 'bbox', 'latitude', 'longitude', 'size_km', 'geometry'];

/** Every part of a JSON Schema that is of a type, with its path. It looks inside lists and objects too. */
function partsOfType(
  type: 'array' | 'string',
  schema: unknown,
  path: string,
): [path: string, schema: FieldSchema][] {
  if (typeof schema !== 'object' || schema === null) return [];
  const inside = Object.entries(schema).flatMap(([key, value]) =>
    partsOfType(type, value, `${path}.${key}`),
  );
  const isOfType = 'type' in schema && [schema.type].flat().includes(type);
  return isOfType ? [[path, schema as FieldSchema], ...inside] : inside;
}

describe('the list of tools', () => {
  let listed: ListedTool[];
  beforeAll(async () => {
    listed = await listedTools(allToolDefinitions);
  });
  const tool = (name: string) => {
    const found = listed.find((one) => one.name === name);
    if (!found) throw new Error(`${name} is not listed.`);
    return found;
  };

  it('holds the seven tools, the picture of a place first', () => {
    expect(listed.map(({ name }) => name)).toEqual(NAMES);
  });

  it.each(NAMES)('describes %s and every field it takes and returns', (name) => {
    const { description = '', inputSchema, outputSchema } = tool(name);
    expect(description).toMatch(/^[A-Z].{80,}\.$/s);
    expect(inputSchema.type).toBe('object');
    expect(outputSchema?.type).toBe('object');
    const fields = Object.entries({ ...inputSchema.properties, ...outputSchema?.properties });
    const undescribed = fields.filter(([, { description: text }]) => !text).map(([field]) => field);
    expect(undescribed).toEqual([]);
  });

  it.each(NAMES)('shows the default of every field of %s that has one', (name) => {
    const { properties } = tool(name).inputSchema;
    const defaults = Object.entries(properties)
      .filter(([, schema]) => 'default' in schema)
      .map(([field, schema]) => [field, schema.default]);
    expect(Object.fromEntries(defaults)).toEqual(DEFAULTS[name]);
  });

  it.each(NAMES)('states the longest text of every string that %s takes', (name) => {
    const { properties } = tool(name).inputSchema;
    const strings = partsOfType('string', properties, name);
    expect(strings.length, 'strings and enums found').toBeGreaterThan(0);
    const open = strings.filter(
      ([, schema]) => !schema.enum && !Number.isInteger(schema.maxLength),
    );
    expect(open.map(([path]) => path)).toEqual([]);
  });

  it('states the most entries of every list, but for the positions of a geometry', () => {
    const lists = listed.flatMap(({ inputSchema, name }) =>
      partsOfType('array', inputSchema.properties, name),
    );
    expect(lists.length).toBeGreaterThan(0);
    const open = lists.filter(([, schema]) => !Number.isInteger(schema.maxItems));
    // The area resolver counts those.
    expect(open.filter(([path]) => !path.endsWith('.geometry.properties.coordinates'))).toEqual([]);
  });

  it('asks for no field but the measure with its first day, and the topic', () => {
    const required = listed.flatMap(({ inputSchema, name }) =>
      (inputSchema.required ?? []).map((field) => `${name} ${field}`),
    );
    expect(required).toEqual([
      'imagery_measure_area measure',
      'imagery_measure_area start',
      'imagery_list_reference topic',
    ]);
  });

  it.each(definitions)('reads the empty fields of a form as left out in %s', ({ input, name }) => {
    const { properties, required = [] } = tool(name).inputSchema;
    const needed: Record<string, unknown> = {
      measure: 'snow',
      start: '2024',
      topic: 'limits',
    };
    const args = Object.fromEntries(required.map((field) => [field, needed[field]]));
    const empty = Object.fromEntries(Object.keys(properties).map((field) => [field, '']));
    expect(input.parse({ ...empty, ...args })).toEqual(input.parse(args));
  });

  it('takes an area in the same fields everywhere but in the reference', () => {
    for (const { inputSchema, name } of listed) {
      const own = AREA_FIELDS.filter((field) => field in inputSchema.properties);
      expect(own, name).toEqual(name === 'imagery_list_reference' ? [] : AREA_FIELDS);
    }
  });

  it('marks every tool as one that only reads, and the reference as one that asks nobody', () => {
    for (const { annotations, name } of listed) {
      expect(annotations, name).toMatchObject({
        readOnlyHint: true,
        openWorldHint: name !== 'imagery_list_reference',
      });
    }
  });

  it('gives each tool a scope of its own', () => {
    expect(definitions.map(({ auth }) => auth)).toEqual(NAMES.map((name) => [`tool:${name}:read`]));
  });
});

describe('a plain call', () => {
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

  const point = { latitude: 39.42, longitude: -0.42, size_km: 1 };
  it.each<[name: string, args: Record<string, unknown>, status: string | undefined]>([
    ['imagery_get_image', point, 'none'],
    ['imagery_compare_dates', { ...point, event_date: '2024-10-29' }, undefined],
    ['imagery_measure_area', { ...point, measure: 'vegetation', start: '2024' }, undefined],
    ['imagery_get_land_cover', point, 'not_mapped'],
    ['imagery_find_scenes', point, undefined],
    ['imagery_find_disasters', {}, undefined],
    ['imagery_list_reference', { topic: 'limits' }, undefined],
  ])('of %s is answered, also where nothing was ever photographed', async (name, args, status) => {
    const definition = definitions.find((one) => one.name === name);
    if (!definition) throw new Error(`${name} is not registered.`);
    const { result, text } = await callTool<Record<string, unknown>>(definition, args);
    expect(result).toBeTypeOf('object');
    if (status) expect(result.status).toBe(status);
    expect(text).toMatch(/^## /);
  });
});
