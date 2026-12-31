/**
 * @fileoverview Thermal selection, temperatures, map colors and product tiers through the tool contracts.
 * @module tests/mcp-server/tools/definitions/landsat.tool.test
 */

import { describe, expect, it } from 'vitest';
import { compareDatesTool } from '@/mcp-server/tools/definitions/compare-dates.tool.js';
import { findScenesTool } from '@/mcp-server/tools/definitions/find-scenes.tool.js';
import { getImageTool } from '@/mcp-server/tools/definitions/get-image.tool.js';
import { landsat, measure, network, refused, useMeasuring } from '../../../helpers/measuring.js';
import { type Paint, STRIP, servePainted } from '../../../helpers/painted-scenes.js';
import { decodePng } from '../../../helpers/png.js';
import { notInText } from '../../../helpers/shown-in-text.js';
import { callTool, failingCall } from '../../../helpers/tool-call.js';

useMeasuring();
const day = '2024-10-30';
const sceneId = 'landsat/LC08_198_20241030';
const thermal = (when: string, value: Paint, old = false) => {
  const asset = old ? 'lwir' : 'lwir11';
  const scene = landsat(old ? 5 : 8, when, { paint: { [asset]: value } });
  scene.item.assets = {
    ...scene.item.assets,
    [asset]: { href: 'https://example.org/thermal.TIF' },
    qa: { href: 'https://example.org/qa.TIF' },
  };
  if (!old) scene.item.id = scene.item.id.replace('_T1', '_T2');
  return scene;
};
const wanted = { measure: 'surface_temperature', start: day, end: day, source: 'auto' };
const picture = { bbox: [...STRIP], view: 'temperature', size_px: 64 };

describe('Landsat temperature', () => {
  it('uses the thermal subset before ordering and paging, and never proposes surface_temperature as a change type', async () => {
    const optical = landsat(8, '2024-10-02');
    optical.item.id = optical.item.id.replace('L2SP', 'L2SR');
    servePainted(network, [
      optical,
      thermal('2024-10-06', 42000),
      thermal('2024-10-18', 43000),
      thermal(day, 44000),
    ]);
    const first = await measure({ ...wanted, start: '2024-10', every: 'pass', max_points: 2 });
    expect(first.result.next_start).toBe(day);
    expect(first.result.rows.map((row) => row.date)).toEqual(['2024-10-06', '2024-10-18']);
    expect(first.result.first_to_last).toMatchObject({
      median_change_c: 3.42,
      common_clear_percent: 100,
    });
    expect(first.text).not.toContain('change surface_temperature');
    expect(notInText(first)).toEqual([]);
    const last = await measure({
      ...wanted,
      start: first.result.next_start,
      every: 'pass',
      max_points: 2,
    });
    expect(last.result.rows.map((row) => row.date)).toEqual([day]);
    expect(last.result.next_start).toBeUndefined();
    const empty = await measure({ ...wanted, start: '2024-11', end: '2024-11', every: 'pass' });
    expect(empty.result).toMatchObject({ rows: [], status: 'no_usable_dates' });
    const image = await callTool(getImageTool, { ...picture, date: '2024-10-02' });
    expect(image.result).toMatchObject({ scene: { scene_id: 'landsat/LC08_198_20241006' } });
  });
  it('rejects an explicit reflectance-only pass on either tool and preserves its natural view', async () => {
    const optical = landsat(8, day);
    optical.item.id = optical.item.id.replace('L2SP', 'L2SR');
    servePainted(network, [optical]);
    const args = { ...picture, scene_id: sceneId };
    const first = await failingCall(getImageTool, args);
    const second = await failingCall(compareDatesTool, {
      ...picture,
      before: '2024-09-01',
      after: sceneId,
    });
    for (const error of [first, second]) {
      expect(error.data.reason).toBe('view_not_available');
      expect(error.text).toContain('lwir11');
    }
    const image = await callTool(getImageTool, { ...args, view: 'natural' });
    expect(image.mimeTypes).toEqual(['image/jpeg']);
  });
  it.each(['before', 'after'])(
    'warns for measured change when only %s is Tier 2',
    async (tier2) => {
      const first = thermal('2024-10-10', 42000);
      const last = thermal(day, 44000);
      const tier1 = tier2 === 'before' ? last : first;
      tier1.item.id = tier1.item.id.replace('_T2', '_T1');
      servePainted(network, [first, last]);
      const answer = await callTool(compareDatesTool, {
        ...picture,
        before: '2024-10-10',
        after: sceneId,
        change: 'vegetation',
      });
      expect(answer.result).toMatchObject({
        notice: expect.stringContaining('alignment artifacts'),
      });
      expect(answer.text).toContain('alignment artifacts');
    },
  );
  it('keeps the QA check of an optical pass separate from the valid temperature footprint', async () => {
    servePainted(network, [thermal(day, 0), thermal('2024-10-31', 43000)]);
    const photo = await callTool(getImageTool, { ...picture, view: 'natural', scene_id: sceneId });
    expect(photo.result).toMatchObject({ scene: { covers_area_percent: 100 } });
    const map = await callTool(getImageTool, { ...picture, date: day });
    expect(map.result).toMatchObject({ scene: { scene_id: 'landsat/LC08_198_20241031' } });
    const calendar = await measure({
      ...wanted,
      measure: ' SURFACE_TEMPERATURE ',
      source: ' ',
      start: '2024-10',
      end: '2024-10',
    });
    expect(calendar.result.rows.map((row) => row.date)).toEqual(['2024-10-31']);
  });
  it('refuses radar change with a thermal view and identifies the compatible mode', async () => {
    const error = await failingCall(compareDatesTool, {
      ...picture,
      before: '2024-10-01',
      after: day,
      change: 'new_water_radar',
    });
    expect(error.data.reason).toBe('view_not_available');
    expect(error.text).toContain('change to none');
  });
  it('reports degrees on both surfaces, including Tier 2 and emissivity caveats', async () => {
    servePainted(network, [thermal(day, 44000)]);
    const { result, text } = await measure(wanted);
    expect(result).toMatchObject({
      source: 'landsat',
      rows: [
        {
          scene_id: sceneId,
          tier: 'T2',
          mean_c: 26.24,
          median_c: 26.24,
          p10_c: 26.24,
          p90_c: 26.24,
        },
      ],
    });
    expect(result.notice).toMatch(/offset.*artifacts/);
    expect(text).toContain('2000–2008');
    expect(text).toContain('overpass');
    expect(notInText({ result, text })).toEqual([]);
  });
  it('rejects nonthermal sources with recovery on both surfaces', async () => {
    const error = await refused({ ...wanted, source: 'sentinel-2' });
    expect(error.data).toMatchObject({
      reason: 'measure_not_available',
      recovery: { hint: expect.stringContaining('landsat') },
    });
    expect(error.text).toContain('landsat');
    const image = await failingCall(getImageTool, { ...picture, source: 'sentinel-2' });
    expect(image.data.reason).toBe('view_not_available');
    expect(image.text).toContain('temperature');
  });
  it('omits missing bands and fill from a page of passes', async () => {
    servePainted(network, [landsat(8, '2024-10-02'), thermal(day, 0)]);
    const { result, text } = await measure({ ...wanted, start: '2024-10', every: 'pass' });
    expect(result.rows).toEqual([]);
    expect(result.gaps).toMatchObject([{ period: day }]);
    expect(result.notice).toMatch(/temperature/);
    expect(text).not.toContain('mean_c: 0');
  });
  it('returns a PNG and a Celsius legend for an explicit pass', async () => {
    servePainted(network, [thermal(day, 44000)]);
    const { result, text, mimeTypes, pictures } = await callTool(getImageTool, {
      ...picture,
      view: ' TeMPeraTure ',
      scene_id: sceneId,
    });
    expect(result).toMatchObject({
      scene: { tier: 'T2', scene_id: sceneId },
      image: { view: 'temperature' },
    });
    expect(text).toContain('°C');
    expect(text).toContain('60–120 m');
    expect(mimeTypes).toEqual(['image/png']);
    expect([...decodePng(pictures[0]!).rgb.slice(0, 3)]).toEqual([255, 255, 191]);
    expect(notInText({ result, text })).toEqual([]);
  });
  it('uses identical colors across sensors and dates, with no change warning for a plain pair', async () => {
    servePainted(network, [thermal('1985-08-08', 44000, true), thermal(day, 44000)]);
    const { result, text, pictures } = await callTool(compareDatesTool, {
      ...picture,
      before: '1985-08-08',
      after: sceneId,
    });
    expect(result).toMatchObject({
      before: { scene: { source: 'landsat' } },
      after: { scene: { tier: 'T2' } },
    });
    expect(text).not.toContain('alignment artifacts');
    expect(text).toContain('°C');
    expect(notInText({ result, text })).toEqual([]);
    expect(pictures).toHaveLength(2);
    expect(pictures[0]).toEqual(pictures[1]);
  });
  it('keeps all three files distinct in the scene catalog', async () => {
    servePainted(network, [thermal(day, 44000)]);
    const { result, text } = await callTool(findScenesTool, {
      bbox: [...STRIP],
      scene_ids: [sceneId],
      include_files: true,
    });
    expect(text).toContain('lwir11');
    expect(text).toContain('qa_pixel');
    expect(text).toContain('asset: qa;');
    expect(text).toContain('tier: T2');
    expect(notInText({ result, text })).toEqual([]);
  });
});
