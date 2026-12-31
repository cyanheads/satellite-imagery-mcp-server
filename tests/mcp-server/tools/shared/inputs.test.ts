/**
 * @fileoverview Tests of the wrappers that tidy what a caller sent, and of the schema a client gets to see through them.
 * @module tests/mcp-server/tools/shared/inputs.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import {
  blank,
  boxInput,
  SceneSourceSchema,
  SourceChoiceSchema,
  ViewSchema,
} from '@/mcp-server/tools/shared/inputs.js';
import { SOURCE_ALIASES, VIEW_ALIASES } from '@/services/reference/reference-tables.js';
import { listedFields, readAs } from '../../../helpers/tool-input.js';

const fields = {
  bbox: boxInput().describe('Box.'),
  place: blank(z.string().max(20).optional()).describe('Place.'),
  source: blank(SourceChoiceSchema.default('auto'), SOURCE_ALIASES).describe('Source.'),
  sources: z
    .array(blank(SceneSourceSchema, SOURCE_ALIASES))
    .optional()
    .describe('Several sources.'),
  view: blank(ViewSchema.optional(), VIEW_ALIASES).describe('View.'),
};

describe('blank', () => {
  it('shows a client the values, the default, and the description', async () => {
    const { properties, required } = await listedFields(fields);
    expect(required ?? []).toEqual([]);
    expect(properties.source).toMatchObject({
      type: 'string',
      default: 'auto',
      description: 'Source.',
      enum: [
        'auto',
        'sentinel-2',
        'landsat',
        'sentinel-1',
        'naip',
        'vantor',
        'maxar',
        'planet',
        'noaa',
        'openaerialmap',
        'disaster_release',
      ],
    });
    expect(properties.view).toMatchObject({
      type: 'string',
      description: 'View.',
      enum: ['natural', 'infrared', 'shortwave', 'radar', 'temperature'],
    });
    expect(properties.view).not.toHaveProperty('default');
    expect(properties.place).toMatchObject({ type: 'string', maxLength: 20 });
  });

  it.each(['', '   ', '\t\n'])('reads the empty text %j as left out', async (text) => {
    const { input } = await readAs(fields, { bbox: text, place: text, source: text, view: text });
    expect(input).toEqual({ source: 'auto' });
  });

  it('trims text, and keeps its case where no spellings are listed', async () => {
    const { input } = await readAs(fields, { place: '  Lake Mead\n' });
    expect(input).toMatchObject({ place: 'Lake Mead' });
  });

  it.each([
    ['s2', 'sentinel-2'],
    [' Sentinel2 ', 'sentinel-2'],
    ['SENTINEL-1', 'sentinel-1'],
    ['S1', 'sentinel-1'],
    ['OAM', 'openaerialmap'],
    [' NOAA ', 'noaa'],
    ['Landsat', 'landsat'],
    ['Auto', 'auto'],
    ['DISASTER_RELEASE', 'disaster_release'],
  ])('takes the source %j as %s', async (typed, source) => {
    const { input } = await readAs(fields, { source: typed });
    expect(input).toEqual({ source });
  });

  it.each([
    ['true_color', 'natural'],
    ['RGB', 'natural'],
    ['nir', 'infrared'],
    ['Swir', 'shortwave'],
    ['SAR', 'radar'],
    [' Temperature ', 'temperature'],
  ])('takes the view %j as %s', async (typed, view) => {
    const { input } = await readAs(fields, { view: typed });
    expect(input).toMatchObject({ view });
  });

  it('reads every entry of a list the same way', async () => {
    const { input } = await readAs(fields, { sources: ['S1', ' oam ', 'naip'] });
    expect(input).toMatchObject({ sources: ['sentinel-1', 'openaerialmap', 'naip'] });
  });

  it.each([[[]], [['']], [[' ', '\t']]])(
    'reads the blank list %j as left out',
    async (blankList) => {
      const list = blank(z.array(blank(SceneSourceSchema, SOURCE_ALIASES)).optional());
      const { input } = await readAs(
        { ...fields, sources: list.describe('Several sources.') },
        { bbox: blankList, sources: blankList },
      );
      expect(input).toEqual({ source: 'auto' });
    },
  );

  it('drops the blank entries between others', async () => {
    const list = blank(z.array(blank(SceneSourceSchema, SOURCE_ALIASES)).optional());
    const { input } = await readAs({ sources: list.describe('x') }, { sources: ['', 'S2', ' '] });
    expect(input).toEqual({ sources: ['sentinel-2'] });
  });

  it.each([
    ['view', 'false_color'],
    ['source', 'modis'],
    ['source', '__proto__'],
    ['source', 'constructor'],
  ])('refuses the %s %s, and lists the values there are', async (field, value) => {
    const { refusal } = await readAs(fields, { [field]: value });
    expect(refusal).toContain(field);
    expect(refusal).toContain(field === 'view' ? 'shortwave' : 'openaerialmap');
  });

  it.each([['auto'], ['disaster_release']])(
    'takes %s for one source alone, not in a list',
    async (value) => {
      const { refusal } = await readAs(fields, { sources: [value] });
      expect(refusal).toContain('sources');
    },
  );
});

describe('boxInput', () => {
  const PAIPORTA = [-0.46, 39.36, -0.3, 39.46];

  it('shows a client a list of four numbers', async () => {
    const { properties } = await listedFields(fields);
    expect(properties.bbox).toMatchObject({
      type: 'array',
      items: { type: 'number' },
      minItems: 4,
      maxItems: 4,
      description: 'Box.',
    });
  });

  it.each([
    ['a list', PAIPORTA],
    ['text with commas', '-0.46,39.36,-0.30,39.46'],
    ['text with spaces', ' -0.46, 39.36 , -0.3,  39.46 '],
    ['text with minus signs', '\u22120.46, 39.36, \u22120.30, 39.46'],
    ['text with en dashes', '\u20130.46, 39.36, \u20130.30, 39.46'],
    ['text with spaces that do not break', '-0.46,\u00a039.36,\u00a0-0.3,\u00a039.46'],
    ['a list written as text', '[-0.46, 39.36, -0.3, 39.46]'],
    ['text in round brackets', '(-0.46, 39.36, -0.3, 39.46)'],
    ['text with spaces alone', '-0.46 39.36  -0.3 39.46'],
    ['text with semicolons', '-0.46; 39.36; -0.3; 39.46'],
    ['four named edges in any order', { north: 39.46, south: 39.36, east: -0.3, west: -0.46 }],
  ])('reads %s', async (_, bbox) => {
    const { input } = await readAs(fields, { bbox });
    expect(input).toMatchObject({ bbox: PAIPORTA });
  });

  it('reads text of up to 200 characters', async () => {
    const box = '-0.46,39.36,-0.3,39.46';
    const { input } = await readAs(fields, { bbox: box.padStart(200) });
    expect(input).toMatchObject({ bbox: PAIPORTA });
    const { refusal } = await readAs(fields, { bbox: box.padStart(201) });
    expect(refusal).toContain('Takes four numbers in decimal degrees');
  });

  it.each([
    ['three numbers', '-0.46,39.36,-0.3'],
    ['five numbers', '1,2,3,4,5'],
    ['a gap', '-0.46,,39.36,-0.3'],
    ['a gap at the end', '-0.46,39.36,-0.3,'],
    ['a comma too many', '-0.46,39.36,-0.3,39.46,'],
    ['decimal commas', '-0,46 39,36 -0,3 39,46'],
    ['three named edges', { north: 39.46, south: 39.36, east: -0.3 }],
    ['words', 'west,south,east,north'],
    ['a list of three', [-0.46, 39.36, -0.3]],
    ['an endless number', '-0.46,39.36,-0.3,Infinity'],
  ])('refuses %s, and says what the field takes', async (_, bbox) => {
    const { refusal } = await readAs(fields, { bbox });
    expect(refusal).toContain('bbox');
    expect(refusal).toContain('west, south, east, north');
  });
});
