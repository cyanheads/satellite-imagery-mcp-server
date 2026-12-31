/**
 * @fileoverview Tests of `imagery_list_reference` through the framework's own call path: every topic in the structured result and in the text.
 * @module tests/mcp-server/tools/definitions/list-reference.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { listReferenceTool } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import { plainText } from '../../../helpers/markdown.js';
import { listedSchema } from '../../../helpers/tool-input.js';

interface Row {
  description: string;
  facts: { name: string; value: string }[];
  id: string;
}

async function lookUp(topic: string) {
  const { content, isError, structuredContent } = await runToolContract(listReferenceTool, {
    topic,
  } as never);
  const [block] = content;
  const text = block?.type === 'text' ? block.text : '';
  const { rows = [], topic: returned } = structuredContent as { rows?: Row[]; topic?: string };
  /** One property of one row. */
  const fact = (id: string, name: string) =>
    rows.find((row) => row.id === id)?.facts.find((entry) => entry.name === name)?.value;
  return { fact, isError, returned, rows, structuredContent, text };
}

/** Every topic with the entries it must hold, in order. */
const TOPICS: [topic: string, ids: string[]][] = [
  [
    'sources',
    [
      'sentinel-2',
      'landsat',
      'sentinel-1',
      'naip',
      'vantor',
      'maxar',
      'planet',
      'noaa',
      'openaerialmap',
      'auto',
      'disaster_release',
    ],
  ],
  ['views', ['natural', 'infrared', 'shortwave', 'radar', 'temperature']],
  ['measures', ['vegetation', 'open_water', 'snow', 'surface_temperature']],
  ['change_methods', ['burned_area', 'vegetation', 'open_water', 'new_water_radar']],
  [
    'land_cover_classes',
    [
      'water',
      'trees',
      'flooded_vegetation',
      'crops',
      'built_area',
      'bare_ground',
      'snow_ice',
      'rangeland',
    ],
  ],
  [
    'licenses',
    [
      'sentinel-2',
      'landsat',
      'sentinel-1',
      'naip',
      'vantor',
      'maxar',
      'planet',
      'noaa',
      'openaerialmap',
      'land_cover',
      'surface_water_record',
      'elevation',
      'place_lookup',
    ],
  ],
  [
    'limits',
    [
      'area',
      'dates',
      'size_px',
      'search_days',
      'passes_read',
      'max_points',
      'limit',
      'scene_ids',
      'assets',
      'catalog_search',
      'pixels_measured',
      'time',
      'calls_at_once',
    ],
  ],
];

describe('imagery_list_reference', () => {
  it('offers a client the seven topics, and asks for one', async () => {
    const { properties, required } = await listedSchema(listReferenceTool);
    expect(required).toEqual(['topic']);
    expect(properties.topic).toMatchObject({ enum: TOPICS.map(([topic]) => topic) });
  });

  it.each(TOPICS)('returns the entries of %s', async (topic, ids) => {
    const { isError, returned, rows } = await lookUp(topic);
    expect(isError).toBeFalsy();
    expect(returned).toBe(topic);
    expect(rows.map(({ id }) => id)).toEqual(ids);
    for (const { description, facts } of rows) {
      expect(description).toMatch(/\.$/);
      expect(facts.length).toBeGreaterThan(0);
      // A value that was missing in a table would be printed as one of these.
      for (const { value } of facts) expect(value).not.toMatch(/undefined|null|NaN|\[object|^$/);
    }
  });

  it.each(TOPICS)('prints every entry of %s with all of its properties', async (topic) => {
    const { rows, text } = await lookUp(topic);
    const sections = plainText(text).split('\n\n### ');
    expect(sections[0]).toBe(`## ${topic}`);
    expect(sections.slice(1)).toEqual(
      rows.map(({ description, facts, id }) =>
        [id, description, '', ...facts.map(({ name, value }) => `- ${name}: ${value}`)].join('\n'),
      ),
    );
  });

  it.each(['Sources', '  SOURCES  '])('reads %j as the sources table', async (topic) => {
    const { isError, returned, text, fact } = await lookUp(topic);
    expect(isError).toBeFalsy();
    expect(returned).toBe('sources');
    expect(fact('sentinel-2', 'pixel size')).toBe('10 m');
    expect(plainText(text)).toContain('## sources\n\n### sentinel-2');
  });

  it.each(['weather', 'source', '', undefined])(
    'refuses the topic %j, and lists the seven',
    async (topic) => {
      const { isError, structuredContent, text } = await lookUp(topic as string);
      expect(isError).toBe(true);
      expect(structuredContent).toMatchObject({ error: { code: JsonRpcErrorCode.InvalidParams } });
      for (const [known] of TOPICS) expect(plainText(text)).toContain(known);
    },
  );

  it('gives the dates, the sharpness, and the other spellings of a source', async () => {
    const { fact } = await lookUp('sources');
    expect(fact('sentinel-2', 'dates')).toBe('2015-06 to today');
    expect(fact('sentinel-2', 'pixel size')).toBe('10 m');
    expect(fact('sentinel-2', 'also accepted')).toBe('sentinel2, s2');
    expect(fact('landsat', 'dates')).toBe('1982-08 to today');
    expect(fact('landsat', 'also accepted')).toBeUndefined();
    expect(fact('maxar', 'dates')).toBe(
      '2010-06 to 2025-11 (end of the searched OpenAerialMap copy)',
    );
    expect(fact('maxar', 'pixel size')).toBe('0.3 to 0.8 m');
    expect(fact('maxar', 'searched')).toBe(
      '1100 days either side of a date, and without a limit for latest',
    );
    expect(fact('openaerialmap', 'dates')).toBe('set by the uploads');
    expect(fact('openaerialmap', 'also accepted')).toBe('oam');
    expect(fact('auto', 'rule')).toBe(
      'sentinel-2 when the wanted dates are 2015-07-01 or later, landsat before that',
    );
  });

  it('gives the bands and the fixed limits of a view', async () => {
    const { fact } = await lookUp('views');
    expect(fact('natural', 'sources')).toBe(
      'sentinel-2, landsat, naip, vantor, maxar, planet, noaa, openaerialmap',
    );
    expect(fact('natural', 'sentinel-2 bands')).toBe('visual');
    expect(fact('natural', 'landsat bands')).toBe('red, green, blue');
    expect(fact('natural', 'also accepted')).toBe('true_color, rgb');
    expect(fact('infrared', 'sentinel-2 bands')).toBe('B08, B04, B03');
    expect(fact('infrared', 'naip bands')).toBe('bands 4, 1, 2 of image');
    expect(fact('infrared', 'black to white')).toBe(
      'nir 0 to 0.5, red 0 to 0.3, green 0 to 0.3 (reflectance), the same for every picture; 8-bit images are shown unchanged',
    );
    expect(fact('shortwave', 'sentinel-2 bands')).toBe('B12, B8A, B04');
    expect(fact('shortwave', 'landsat bands')).toBe('swir22, nir08, red');
    expect(fact('radar', 'sources')).toBe('sentinel-1');
    expect(fact('temperature', 'sources')).toBe('landsat');
    expect(fact('temperature', 'landsat bands')).toContain('lwir11');
    expect(fact('temperature', 'legend')).toContain('°C');
    expect(fact('radar', 'black to white')).toMatch(/^vv -22 to 0 \(dB\)/);
  });

  it('gives the formula, the threshold, and the classes of a method', async () => {
    const { fact } = await lookUp('change_methods');
    expect(fact('burned_area', 'formula')).toBe(
      'dNBR = NBR before - NBR after, with NBR = (NIR - SWIR 2) / (NIR + SWIR 2)',
    );
    expect(fact('burned_area', 'threshold')).toMatch(/^dNBR above 0\.27,/);
    expect(fact('burned_area', 'sentinel-2')).toBe(
      'NIR B8A, SWIR 2 B12; pixels of 20 m or coarser',
    );
    expect(fact('burned_area', 'class low')).toBe(
      'low burn severity: dNBR 0.1 to 0.27; #FEE08B; not part of changed_km2',
    );
    expect(fact('burned_area', 'class high')).toBe(
      'high burn severity: dNBR above 0.66; #A50026; part of changed_km2',
    );
    expect(fact('new_water_radar', 'left out')).toBe(
      'no_data (no data, #282828); permanent_water (permanent water, not judged, #56B4E9); steep_terrain (steep terrain, not judged, #7F5539)',
    );
    expect(fact('new_water_radar', 'landsat')).toBeUndefined();

    const measures = await lookUp('measures');
    expect(measures.fact('vegetation', 'threshold')).toBeUndefined();
    expect(measures.fact('open_water', 'threshold')).toBe(
      "MNDWI above 0, on ground with green reflectance under 0.2 or classed as water by the source. Slopes over 5% count only where the JRC surface water record ever saw water, or where the source classes them as water and the sun reaches them. Also ground classed as water with SWIR 1 reflectance under 0.1 that is water in 50% or more of the record's observations, or open sea. Snow and ice never count.",
    );
    expect(measures.fact('open_water', 'long record')).toMatch(/1984-03 to 2020-12/);
    expect(measures.fact('snow', 'landsat')).toBe('qa_pixel bit 5; pixels of 30 m or coarser');
    expect(measures.fact('surface_temperature', 'landsat')).toContain('qa_pixel');
    expect(measures.fact('surface_temperature', 'formula')).toContain('0.00341802');
  });

  it('names the undated layers a method goes by, and what each is used for', async () => {
    const OF_OPEN_WATER =
      'JRC Global Surface Water for where water was from 1984 to 2020, Copernicus DEM GLO-30 for slopes and shade';
    const [measures, changes, licenses] = await Promise.all(
      ['measures', 'change_methods', 'licenses'].map(lookUp),
    );
    expect(measures?.fact('open_water', 'undated layers')).toBe(OF_OPEN_WATER);
    expect(changes?.fact('open_water', 'undated layers')).toBe(OF_OPEN_WATER);
    expect(changes?.fact('new_water_radar', 'undated layers')).toBe(
      'JRC Global Surface Water for permanent water, Copernicus DEM GLO-30 for slopes',
    );
    for (const id of ['vegetation', 'snow']) {
      expect(measures?.fact(id, 'undated layers')).toBeUndefined();
    }
    for (const id of ['vegetation', 'burned_area']) {
      expect(changes?.fact(id, 'undated layers')).toBeUndefined();
    }
    const uses = (id: string) => licenses?.rows.find((row) => row.id === id)?.description;
    expect(uses('surface_water_record')).toBe(
      'JRC Global Surface Water, used for water_record, for the usual water of open_water, and for the permanent water of new_water_radar: free to use with acknowledgement and citation.',
    );
    expect(uses('elevation')).toBe(
      'Copernicus DEM GLO-30, used for the slopes of open_water and new_water_radar, where ground without elevation data counts as flat: free license, with this notice on modified data.',
    );
  });

  it('gives the wording of every credit line, with places for the facts', async () => {
    const { fact } = await lookUp('licenses');
    expect(fact('landsat', 'credit')).toBe(
      'Landsat {number} image courtesy of the U.S. Geological Survey, {year}',
    );
    expect(fact('openaerialmap', 'credit')).toBe('{producer}, via OpenAerialMap, {license}');
    expect(fact('noaa', 'credit')).toContain('NOAA National Geodetic Survey');
    expect(fact('noaa', 'non_commercial')).toBe('false');
    expect(fact('openaerialmap', 'license')).toBe('The uploader\'s, or "not stated"');
    expect(fact('land_cover', 'credit')).toBe(
      'Annual land cover {years} by Impact Observatory and Esri, CC BY 4.0',
    );
    expect(
      ['sentinel-2', 'landsat', 'sentinel-1', 'naip', 'vantor', 'maxar', 'planet'].map((id) =>
        fact(id, 'non_commercial'),
      ),
    ).toEqual(['false', 'false', 'false', 'false', 'true', 'true', 'true']);
  });

  it('gives the code and the color of a land cover class', async () => {
    const { fact } = await lookUp('land_cover_classes');
    expect(fact('rangeland', 'code in the map files')).toBe('11');
    expect(fact('built_area', 'color')).toBe('#C4281B');
    expect(fact('water', 'years')).toBe('2017 to 2025');
  });

  it('gives every limit with its unit', async () => {
    const { fact } = await lookUp('limits');
    expect(fact('area', 'largest')).toBe('110 km a side');
    expect(fact('area', 'smallest')).toBe('0.1 km; a smaller box is padded to it');
    expect(fact('dates', 'earliest')).toBe('1982-08-01');
    expect(fact('size_px', 'largest')).toBe('2048');
    expect(fact('size_px', 'maps')).toBe('1024 at most');
    expect(fact('search_days', 'default in imagery_compare_dates')).toBe('45 a side');
    expect(fact('passes_read', 'imagery_find_scenes')).toBe('3 for each row of limit');
    expect(fact('limit', 'imagery_find_disasters')).toBe('up to 100, default 10');
    expect(fact('assets', 'largest')).toBe('50');
    expect(fact('time', 'call')).toBe('50 s');
    expect(fact('time', 'picture or band read')).toBe('25 s with retries');
    expect(fact('calls_at_once', 'pictures and measurements')).toBe(
      '3 calls at once; 20 more wait up to 10 s, then server_busy',
    );
    expect(fact('calls_at_once', 'place lookups')).toBe('1 every 1 s');
  });
});
