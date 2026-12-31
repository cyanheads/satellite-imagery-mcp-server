/**
 * @fileoverview Markdown of the records that several tools return. Every field is printed under its own name with the value it has in `structuredContent`, so a reader of the text can use it in the next call.
 * @module mcp-server/tools/shared/format
 */

import { escapeMarkdownInline, markdownLink } from '@cyanheads/mcp-ts-core/utils';
import type {
  AreaOutput,
  ImageOutput,
  MethodOutput,
  SceneOutput,
} from '@/mcp-server/tools/shared/outputs.js';

/** A value of a record. A list of numbers is a box. */
type FieldValue = string | number | boolean | readonly number[] | undefined;

/** The `area` of a result, under a heading of its own. */
export function formatArea(area: AreaOutput): string {
  return [
    '### Area',
    fieldLine({ label: area.label }),
    fieldLine({ bbox: area.bbox, resolved_from: area.resolved_from, adjusted: area.adjusted }),
    fieldLine({ width_km: area.width_km, height_km: area.height_km, area_km2: area.area_km2 }),
    ...nestedLines(
      'other_matches',
      area.other_matches.map(({ bbox, label, type }) => fields({ bbox, type, label })),
    ),
    fieldLine({ attribution: area.attribution }),
  ].join('\n');
}

/**
 * An `image` under the heading that ties the text to its block, such as `### Image block 1: before`.
 * @param scene The pass shown. Leave it out for a map.
 */
export function formatPicture(image: ImageOutput, scene?: SceneOutput): string {
  return [
    `### Image block ${image.block}: ${image.role}`,
    ...(image.picture_id ? [fieldLine({ picture_id: image.picture_id })] : []),
    ...(scene ? [formatScene(scene)] : []),
    fieldLine({
      view: image.view,
      width_px: image.width_px,
      height_px: image.height_px,
      m_per_px: image.m_per_px,
      enlarged: image.enlarged,
    }),
    ...nestedLines(
      'legend',
      image.legend.map(({ color, label }) => fields({ color, label })),
    ),
    ...nestedLines(
      'source_urls',
      image.source_urls.map((url, index) => markdownLink(`Crop ${index + 1}`, url)),
    ),
  ].join('\n');
}

/** The lines of a `scene`, without a heading. */
export function formatScene(scene: SceneOutput): string {
  return [
    fieldLine({ scene_id: scene.scene_id }),
    fieldLine({
      source: scene.source,
      ...(scene.tier && { tier: scene.tier }),
      satellite: scene.satellite,
      served_by: scene.served_by,
      m_per_px_native: scene.m_per_px_native,
      orbit_direction: scene.orbit_direction,
    }),
    fieldLine({
      taken_at: scene.taken_at,
      taken_until: scene.taken_until,
      days_from_request: scene.days_from_request,
    }),
    fieldLine({ covers_area_percent: scene.covers_area_percent, covers_bbox: scene.covers_bbox }),
    fieldLine({
      cloud_basis: scene.cloud_basis,
      area_cloud_percent: scene.area_cloud_percent,
      area_haze_percent: scene.area_haze_percent,
      area_shadow_percent: scene.area_shadow_percent,
      area_clear_percent: scene.area_clear_percent,
      area_unclassified_percent: scene.area_unclassified_percent,
      scene_cloud_percent: scene.scene_cloud_percent,
    }),
    fieldLine({ title: scene.title }),
    fieldLine({
      non_commercial: scene.non_commercial,
      license: scene.license,
      credit: scene.credit,
    }),
  ].join('\n');
}

/** The `method` of a result, under a heading of its own. */
export function formatMethod(method: MethodOutput): string {
  return [
    '### Method',
    fieldLine({ formula: method.formula }),
    fieldLine({ threshold: method.threshold }),
    fieldLine({ pixel_m: method.pixel_m }),
    ...nestedLines('scene_ids', method.scene_ids.map(escapeMarkdownInline)),
    fieldLine({ caveat: method.caveat }),
    ...nestedLines('credits', method.credits.map(escapeMarkdownInline)),
  ].join('\n');
}

/** Quotes a notice, which can hold text of the caller or of an upstream. Give it as `enrichmentTrailer: { notice: { render: renderNotice } }`. */
export function renderNotice(notice: string): string {
  return `> ${escapeMarkdownInline(notice).replaceAll('\n', '\n> ')}`;
}

/** One list item with `name: value` for every field named. A field whose value is `undefined` reads `not available`, so name each optional field instead of passing a record that may lack it. */
export function fieldLine(record: Readonly<Record<string, FieldValue>>): string {
  return `- ${fields(record)}`;
}

/** `name: value` for every field named, as in `fieldLine` but without the list marker, for an entry of `nestedLines`. */
export function fields(record: Readonly<Record<string, FieldValue>>): string {
  return Object.entries(record)
    .map(([name, value]) => `${name}: ${valueText(value)}`)
    .join('; ');
}

/** A list item with the entries as items under it, or `none` when there are none. The entries are Markdown already. */
export function nestedLines(name: string, entries: readonly string[]): string[] {
  if (entries.length === 0) return [`- ${name}: none`];
  return [`- ${name}:`, ...entries.map((entry) => `  - ${entry}`)];
}

function valueText(value: FieldValue): string {
  if (value === undefined) return 'not available';
  if (typeof value === 'string') return escapeMarkdownInline(value);
  if (typeof value === 'object') return `[${value.join(', ')}]`;
  return String(value);
}
