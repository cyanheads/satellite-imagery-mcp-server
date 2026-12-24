/**
 * @fileoverview Tests of the area fields: what a client is told about them, and the forms of a geometry that are taken.
 * @module tests/mcp-server/tools/shared/area-input.test
 */

import { describe, expect, it } from 'vitest';
import { areaInput } from '@/mcp-server/tools/shared/area-input.js';
import { listedFields, readAs } from '../../../helpers/tool-input.js';

describe('areaInput', () => {
  it('tells a client the form and the limits of every field, and asks for none', async () => {
    const { properties, required } = await listedFields(areaInput);
    expect(required ?? []).toEqual([]);
    expect(properties).toMatchObject({
      place: { type: 'string', maxLength: 200 },
      bbox: { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4 },
      latitude: { type: 'number', minimum: -90, maximum: 90 },
      longitude: { type: 'number', minimum: -180, maximum: 180 },
      size_km: { type: 'number', minimum: 0.1, maximum: 110 },
      geometry: {
        type: 'object',
        properties: { type: { enum: ['Polygon', 'MultiPolygon'] }, coordinates: { type: 'array' } },
        required: ['type', 'coordinates'],
        additionalProperties: false,
      },
    });
  });

  it.each([
    [
      'place',
      [
        'exactly one of place, bbox, latitude with longitude, or geometry',
        'over 110 km',
        'cut to a square of 40 km',
        'area.adjusted',
      ],
    ],
    ['bbox', ['[west, south, east, north]', 'up to 110 km', 'West greater than east', '180°']],
    ['latitude', ['decimal degrees', 'Needs longitude']],
    ['longitude', ['decimal degrees', 'Needs latitude']],
    [
      'size_km',
      [
        'kilometers, 0.1 to 110',
        'only with place or with latitude and longitude',
        'the default is 5',
      ],
    ],
    ['geometry', ['longitude, latitude order', 'up to 110 km', '5000 positions', 'clipped']],
  ])('describes %s with what a caller has to know', async (field, facts) => {
    const { properties } = await listedFields(areaInput);
    for (const fact of facts) expect(properties[field]?.description).toContain(fact);
  });

  it('reads blank text as left out, and trims a place', async () => {
    const { input } = await readAs(areaInput, { bbox: ' ', place: '\u00a0Paiporta, Spain ' });
    expect(input).toEqual({ place: 'Paiporta, Spain' });
  });

  it.each([
    ['place', { place: 'x'.repeat(201) }],
    ['latitude', { latitude: 90.1, longitude: 0 }],
    ['longitude', { latitude: 0, longitude: -180.1 }],
    ['size_km', { place: 'Paiporta, Spain', size_km: 110.1 }],
    ['size_km', { place: 'Paiporta, Spain', size_km: 0.09 }],
  ])('refuses a %s outside its limits, and names it', async (field, args) => {
    const { refusal } = await readAs(areaInput, args);
    expect(refusal).toContain(field);
  });
});

describe('geometry', () => {
  const polygon = {
    type: 'Polygon',
    coordinates: [
      [
        [-0.42, 39.42],
        [-0.4, 39.42],
        [-0.4, 39.44],
        [-0.42, 39.42],
      ],
    ],
  };
  const feature = { type: 'Feature', properties: { name: 'Paiporta' }, geometry: polygon };
  const multi = { type: 'MultiPolygon', coordinates: [polygon.coordinates] };

  it.each([
    ['a Polygon', polygon, polygon],
    ['a MultiPolygon', multi, multi],
    ['a Feature', feature, polygon],
    ['a Feature of a MultiPolygon', { ...feature, geometry: multi }, multi],
    ['a collection of one Feature', { type: 'FeatureCollection', features: [feature] }, polygon],
    ['a collection of one bare geometry', { type: 'FeatureCollection', features: [multi] }, multi],
    ['a Polygon with its box', { ...polygon, bbox: [-0.42, 39.42, -0.4, 39.44] }, polygon],
    ['a Polygon written as text', JSON.stringify(polygon), polygon],
    ['a Feature written as text', JSON.stringify(feature), polygon],
  ])('takes %s', async (_, geometry, expected) => {
    await expect(readAs(areaInput, { geometry })).resolves.toEqual({
      input: { geometry: expected },
    });
  });

  it.each([
    ['a collection of two', { type: 'FeatureCollection', features: [feature, feature] }],
    ['an empty collection', { type: 'FeatureCollection', features: [] }],
    ['a Feature without a geometry', { type: 'Feature', properties: {}, geometry: null }],
    ['a Point', { type: 'Point', coordinates: [-0.42, 39.42] }],
    ['a member that is not part of the format', { ...polygon, crs: 'EPSG:25830' }],
    ['a list', polygon.coordinates],
    ['a word', 'Paiporta'],
  ])('refuses %s, and names the field', async (_, geometry) => {
    const { refusal } = await readAs(areaInput, { geometry });
    expect(refusal).toContain('geometry');
  });

  it('says what to do with several features', async () => {
    const geometry = { type: 'FeatureCollection', features: [feature, feature] };
    const { refusal } = await readAs(areaInput, { geometry });
    expect(refusal).toContain('Join several features into one MultiPolygon.');
  });
});
