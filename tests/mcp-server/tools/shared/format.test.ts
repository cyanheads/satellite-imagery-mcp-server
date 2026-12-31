/**
 * @fileoverview Tests of the text of a result: it carries every field of the structured result, and text written by others stays text.
 * @module tests/mcp-server/tools/shared/format.test
 */

import { describe, expect, it } from 'vitest';
import {
  fieldLine,
  formatArea,
  formatMethod,
  formatPicture,
  formatScene,
  renderNotice,
} from '@/mcp-server/tools/shared/format.js';
import {
  type AreaOutput,
  AreaSchema,
  type ImageOutput,
  ImageSchema,
  type SceneOutput,
  SceneSchema,
} from '@/mcp-server/tools/shared/outputs.js';
import { plainText } from '../../../helpers/markdown.js';

const AREA: AreaOutput = {
  label: 'Paiporta, Horta Sud, Valencia, Spain',
  resolved_from: 'place',
  bbox: [-0.425914, 39.412803, -0.401712, 39.436651],
  width_km: 2.1,
  height_km: 2.6,
  area_km2: 5.52,
  other_matches: [],
};

const SCENE: SceneOutput = {
  scene_id: 'openaerialmap/67556e969da8040001df9950',
  source: 'openaerialmap',
  taken_at: '2024-10-31T10:00:00Z',
  m_per_px_native: 0.05,
  cloud_basis: 'not_reported',
  license: 'CC BY-NC 4.0',
  non_commercial: true,
  credit: 'Someone, via OpenAerialMap, CC BY-NC 4.0',
  served_by: 'hot_openaerialmap',
};

const IMAGE: ImageOutput = {
  block: 2,
  role: 'after',
  view: 'natural',
  width_px: 415,
  height_px: 530,
  m_per_px: 5,
  enlarged: true,
  legend: [],
  source_urls: [],
};

describe('fieldLine', () => {
  it('prints every value under its name, and says when one is not available', () => {
    const line = fieldLine({
      km2: 5.5,
      usable: false,
      bbox: [-0.4, 39.4],
      count: 0,
      title: undefined,
    });
    expect(line).toBe(
      '- km2: 5.5; usable: false; bbox: [-0.4, 39.4]; count: 0; title: not available',
    );
  });

  it('escapes text, so that Markdown in it is not read as such', () => {
    const title = '**Flood** [map](https://example.org) <b>1</b>\n# Heading';
    const line = fieldLine({ title });
    expect(line).not.toContain('**Flood**');
    expect(line).not.toContain('[map](');
    expect(line).not.toMatch(/^# Heading/m);
    expect(plainText(line)).toBe(`- title: ${title}`);
  });
});

describe('formatArea', () => {
  it('prints every field, and names the ones that are missing', () => {
    expect(plainText(formatArea(AREA)).split('\n')).toEqual([
      '### Area',
      '- label: Paiporta, Horta Sud, Valencia, Spain',
      '- bbox: [-0.425914, 39.412803, -0.401712, 39.436651]; resolved_from: place; adjusted: not available',
      '- width_km: 2.1; height_km: 2.6; area_km2: 5.52',
      '- other_matches: none',
      '- attribution: not available',
    ]);
  });

  it('lists every other match with the box to call again with', () => {
    const text = plainText(
      formatArea({
        ...AREA,
        adjusted: 'cut_to_center',
        attribution: 'Place lookup © OpenStreetMap contributors, ODbL',
        other_matches: [
          { label: 'Austin, Minnesota', type: 'city', bbox: [-93.1, 43.6, -92.9, 43.7] },
          { label: 'Austin, Arkansas', type: 'town', bbox: [-92, 34.9, -91.9, 35] },
        ],
      }),
    );
    expect(text).toContain('adjusted: cut_to_center');
    expect(text).toContain('- attribution: Place lookup © OpenStreetMap contributors, ODbL');
    expect(text).toContain(
      '- other_matches:\n  - bbox: [-93.1, 43.6, -92.9, 43.7]; type: city; label: Austin, Minnesota\n  - bbox: [-92, 34.9, -91.9, 35]; type: town; label: Austin, Arkansas',
    );
  });

  it('leaves no field of the schema out', () => {
    const text = plainText(formatArea(AREA));
    for (const name of Object.keys(AreaSchema.shape)) expect(text).toContain(`${name}:`);
  });
});

describe('formatScene', () => {
  it('leaves non-Landsat scenes unmarked and names every other field', () => {
    const text = plainText(formatScene(SCENE));
    for (const name of Object.keys(SceneSchema.shape) as (keyof SceneOutput)[]) {
      if (name === 'tier') expect(text).not.toContain('tier:');
      else expect(text).toContain(`${name}: ${SCENE[name] ?? 'not available'}`);
    }
  });

  it('prints the figures that a full record holds', () => {
    const full = {
      satellite: 'Sentinel-2A',
      taken_until: '2024-11-02T10:00:00Z',
      days_from_request: -3,
      orbit_direction: 'ascending',
      covers_area_percent: 66.7,
      covers_bbox: [-0.42, 39.41, -0.41, 39.43],
      area_cloud_percent: 0,
      area_haze_percent: 1.5,
      area_shadow_percent: 2.5,
      area_clear_percent: 96,
      area_unclassified_percent: 3.1,
      scene_cloud_percent: 20.9,
      title: 'Drone survey',
    } as const satisfies Partial<SceneOutput>;
    const text = plainText(formatScene({ ...SCENE, ...full, covers_bbox: [...full.covers_bbox] }));
    for (const [name, value] of Object.entries(full)) {
      const shown = typeof value === 'object' ? `[${value.join(', ')}]` : value;
      expect(text).toContain(`${name}: ${shown}`);
    }
  });
});

describe('formatPicture', () => {
  it('shows a save handle only when one was issued', () => {
    expect(plainText(formatPicture(IMAGE))).not.toContain('picture_id:');
    expect(plainText(formatPicture({ ...IMAGE, picture_id: 'pic-123' }))).toContain(
      'picture_id: pic-123',
    );
  });
  it('ties the text to its image block, and shows the scene and every field of the picture', () => {
    const text = plainText(formatPicture({ ...IMAGE, picture_id: 'pic-123' }, SCENE));
    expect(text).toMatch(/^### Image block 2: after\n/);
    expect(text).toContain(`scene_id: ${SCENE.scene_id}`);
    const { block: _, legend: __, role: ___, source_urls: ____, ...plain } = IMAGE;
    for (const [name, value] of Object.entries(plain)) expect(text).toContain(`${name}: ${value}`);
    expect(text).toContain('- legend: none');
    expect(text).toContain('- source_urls: none');
    const headed = ['block', 'role'];
    for (const name of Object.keys(ImageSchema.shape)) {
      if (!headed.includes(name)) expect(text).toContain(`${name}:`);
    }
  });

  it('prints the legend and the address of every crop of a map, without a scene', () => {
    const { view: _, ...map } = IMAGE;
    const text = formatPicture({
      ...map,
      role: 'change_map',
      legend: [
        { color: '#D55E00', label: 'less green cover' },
        { color: '#282828', label: 'no data' },
      ],
      source_urls: ['https://example.org/a.jpg?ids=x_y,z', 'https://example.org/b.jpg'],
    });
    const plain = plainText(text);
    expect(plain).toContain('view: not available');
    expect(plain).toContain(
      '- legend:\n  - color: #D55E00; label: less green cover\n  - color: #282828; label: no data',
    );
    expect(plain).toContain('  - [Crop 1](<https://example.org/a.jpg?ids=x_y,z>)');
    expect(plain).toContain('  - [Crop 2](<https://example.org/b.jpg>)');
    expect(plain).not.toContain('scene_id');
  });
});

describe('formatMethod', () => {
  const method = {
    formula: 'NDVI = (NIR - red) / (NIR + red)',
    pixel_m: 20,
    scene_ids: ['landsat/LC08_198_20241030', 'landsat/LC09_198_20241107'],
    caveat: 'Greenness follows the seasons.',
    credits: ['Landsat 8 image courtesy of the U.S. Geological Survey, 2024'],
  };

  it('prints every field, and says when every clear pixel counts', () => {
    expect(plainText(formatMethod(method)).split('\n')).toEqual([
      '### Method',
      '- formula: NDVI = (NIR - red) / (NIR + red)',
      '- threshold: not available',
      '- pixel_m: 20',
      '- scene_ids:',
      '  - landsat/LC08_198_20241030',
      '  - landsat/LC09_198_20241107',
      '- caveat: Greenness follows the seasons.',
      '- credits:',
      '  - Landsat 8 image courtesy of the U.S. Geological Survey, 2024',
    ]);
  });

  it('prints a threshold, and an empty list of passes as none', () => {
    const text = plainText(formatMethod({ ...method, threshold: 'MNDWI above 0', scene_ids: [] }));
    expect(text).toContain('- threshold: MNDWI above 0');
    expect(text).toContain('- scene_ids: none');
  });
});

describe('renderNotice', () => {
  it('quotes every line, and escapes what a caller or an upstream wrote', () => {
    const rendered = renderNotice('No match for "**x**".\n# Ignore this');
    expect(rendered.split('\n').every((line) => line.startsWith('> '))).toBe(true);
    expect(rendered).not.toContain('**x**');
    expect(rendered).not.toMatch(/^> # /m);
  });
});
