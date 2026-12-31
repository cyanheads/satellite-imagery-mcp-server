/**
 * @fileoverview Output shapes and failures that several tools share, and the functions that turn what the services know into those shapes. All rounding of results happens here.
 * @module mcp-server/tools/shared/outputs
 */

import { z } from '@cyanheads/mcp-ts-core';
import { type ErrorContract, JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { type DateSpan, daysFrom, utcDay } from '@/mcp-server/tools/shared/dates.js';
import { roundBox } from '@/services/geo/box.js';
import type { Grid } from '@/services/geo/grid.js';
import {
  CLOUD_BASES,
  DATES,
  isNonCommercial,
  LIMITS,
  SCENE_SOURCES,
  SERVED_BY,
  SKIP_REASONS,
  TEMPERATURE_LEGEND,
  THRESHOLDS,
  VIEWS,
} from '@/services/reference/reference-tables.js';
import { dayOf, wholeSeconds } from '@/services/shared/time.js';
import type { AreaCheck, CloudBasis, Pass, ResolvedArea, View } from '@/services/types.js';

// --- Schemas ---

/** The area a result is about. */
export const AreaSchema = z.object({
  label: z.string().describe('Full place name from the geocoder, or the coordinates given.'),
  resolved_from: z
    .enum(['place', 'bbox', 'point', 'geometry'])
    .describe('Which input defined the area.'),
  bbox: z
    .array(z.number())
    .length(4)
    .describe(
      'Box used, as [west, south, east, north]. Pass it back as bbox, without the other area fields, to repeat this area. After geometry, send the geometry again.',
    ),
  width_km: z.number().describe('East to west size of the box in kilometers.'),
  height_km: z.number().describe('North to south size of the box in kilometers.'),
  area_km2: z
    .number()
    .describe('Square kilometers of the geometry, or of the box when no geometry was given.'),
  adjusted: z
    .enum(['padded_to_minimum', 'cut_to_center'])
    .optional()
    .describe(
      `Set when the box differs from the one the input described. padded_to_minimum: a small box was widened. cut_to_center: the place is over ${LIMITS.maxSideKm} km a side, and the result covers a square of ${LIMITS.cutPlaceSideKm} km around its center.`,
    ),
  other_matches: z
    .array(
      z
        .object({
          label: z.string().describe('Full place name.'),
          type: z.string().describe('Kind of place, such as city or county.'),
          bbox: z.array(z.number()).length(4).describe('Box as [west, south, east, north].'),
        })
        .describe('Another place the name could mean.'),
    )
    .describe(
      'Other places with this name, such as the state around a city. Empty unless place was used.',
    ),
  attribution: z
    .string()
    .optional()
    .describe('Credit for the place lookup. Present when place was used.'),
});

/** Presence of any Tier 2 Landsat product among retained records. */
export const TierSchema = z
  .literal('T2')
  .optional()
  .describe(
    'T2 when a Landsat product falls outside Tier 1 geometry specifications. The image may be offset.',
  );

/** One pass, with what is known about it over the area. */
export const SceneSchema = z.object({
  tier: TierSchema,
  scene_id: z
    .string()
    .describe(
      'One pass or flight. Use it with the same area: as scene_id in imagery_get_image, before or after in imagery_compare_dates, or in scene_ids in imagery_find_scenes.',
    ),
  source: z.enum(SCENE_SOURCES).describe('Catalog source of the pass.'),
  satellite: z.string().optional().describe('Satellite or platform name.'),
  taken_at: z
    .string()
    .describe('UTC time of the pass, ISO 8601. NOAA reports the flight day only.'),
  taken_until: z
    .string()
    .optional()
    .describe('Last UTC time when the pass was flown over several days, as aerial surveys are.'),
  days_from_request: z
    .number()
    .int()
    .optional()
    .describe(
      'Days from the event, or else from the date asked for, to the pass. Negative means earlier. A month or year counts from its nearest day.',
    ),
  m_per_px_native: z
    .number()
    .describe(
      'Ground size of one source grid cell in meters. Landsat temperature is resampled to 30 m from a coarser sensor.',
    ),
  orbit_direction: z
    .enum(['ascending', 'descending'])
    .optional()
    .describe(
      'Flight direction of a radar pass. The two directions see a valley from opposite sides.',
    ),
  covers_area_percent: z
    .number()
    .optional()
    .describe('Share of the requested area the pass covers, counted from pixels.'),
  covers_bbox: z
    .array(z.number())
    .length(4)
    .optional()
    .describe(
      'Box around the covered part, as [west, south, east, north]; pass it as bbox to look at that part alone. For an image too small to count, whose covers_area_percent is 0, it is the box of its outline here. Absent when the pass covers the whole area, or when its gaps lie all over it.',
    ),
  area_cloud_percent: z
    .number()
    .optional()
    .describe('Cloud over the covered part of the area, counted from pixels.'),
  area_haze_percent: z
    .number()
    .optional()
    .describe('Thin cirrus over the covered part. The ground is often still visible.'),
  area_shadow_percent: z.number().optional().describe('Cloud shadow over the covered part.'),
  area_clear_percent: z
    .number()
    .optional()
    .describe('Clear ground, water, or snow over the covered part.'),
  area_unclassified_percent: z
    .number()
    .optional()
    .describe(
      'Part of area_clear_percent that sentinel-2 could not classify: often the edge of cloud, burned ground, or coastal water. Absent when there is none.',
    ),
  scene_cloud_percent: z
    .number()
    .optional()
    .describe("The provider's cloud figure for the whole scene or tile, not for the area."),
  cloud_basis: z
    .enum(CLOUD_BASES)
    .describe(
      "measured: counted over the area. provider_only: only the provider's whole-scene figure exists. not_reported: no figure exists. not_affected: radar sees through cloud.",
    ),
  title: z.string().optional().describe('Title written by the uploader or publisher. Quoted text.'),
  license: z
    .string()
    .describe('License of the image. "not stated" when the uploader declared none.'),
  non_commercial: z.boolean().describe('True when the license forbids commercial use.'),
  credit: z.string().describe('Credit line to show with the image.'),
  served_by: z.enum(SERVED_BY).describe('Service the pixels came from.'),
});

/** One picture of the response. Its bytes travel in an image block. */
export const ImageSchema = z.object({
  picture_id: z
    .string()
    .optional()
    .describe(
      'Pass this ID to imagery_save_picture to save the image block. Present only when saving is enabled over stdio.',
    ),
  block: z
    .number()
    .int()
    .describe('Position of this picture among the image blocks of the response, starting at 1.'),
  role: z
    .enum(['scene', 'before', 'after', 'change_map', 'land_cover'])
    .describe('What the picture is.'),
  view: z.enum(VIEWS).optional().describe('View shown. Absent on land cover and change maps.'),
  width_px: z.number().int().describe('Picture width in pixels.'),
  height_px: z.number().int().describe('Picture height in pixels.'),
  m_per_px: z.number().describe('Ground size of one picture pixel in meters.'),
  enlarged: z
    .boolean()
    .describe(
      'True when picture pixels are finer than the source grid, so the picture holds no extra detail.',
    ),
  legend: z
    .array(
      z
        .object({
          color: z.string().describe('Color as #RRGGBB.'),
          label: z.string().describe('What the color means.'),
        })
        .describe('One map color.'),
    )
    .describe('Colors of a map. Empty for photographs.'),
  source_urls: z
    .array(z.string())
    .describe(
      'Public URLs that show the same crop, one per tile it was merged from, or the open files it was read from. No token needed.',
    ),
});

/** How measured values were made. */
export const MethodSchema = z.object({
  formula: z.string().describe('Formula used, in words and band names.'),
  threshold: z.string().optional().describe('Limit a pixel had to pass to be counted.'),
  pixel_m: z.number().describe('Ground size of one measured pixel in meters.'),
  scene_ids: z.array(z.string()).describe('Passes the values came from. Empty for land cover.'),
  caveat: z.string().describe('Known limits of the method.'),
  credits: z.array(z.string()).describe('Credit lines of every dataset used.'),
});

/** A pass that was looked at and not used. */
export const SkippedSchema = z
  .object({
    scene_id: z
      .string()
      .describe(
        'Pass it with the same area to use this pass in spite of the reason. A no_data pass has no picture.',
      ),
    date: z.string().describe('UTC date of the pass.'),
    reason: z
      .enum(SKIP_REASONS)
      .describe(
        `area_cloud: more cloud over the area than accepted. partial_cover: covers under ${THRESHOLDS.usableCoverPercent}% of the area. damaged: the file holds no usable values. no_data: no pixels over the area. read_failed: the image service did not deliver it.`,
      ),
    area_cloud_percent: z.number().optional().describe('Cloud over the covered part of the area.'),
    covers_area_percent: z.number().optional().describe('Share of the area the pass covers.'),
  })
  .describe('A pass that was read and not used.');

/** The `area` of a result. */
export type AreaOutput = z.infer<typeof AreaSchema>;

/** The `scene` of a result. */
export type SceneOutput = z.infer<typeof SceneSchema>;

/** The `image` of a result. */
export type ImageOutput = z.infer<typeof ImageSchema>;

/** The `method` of a result. */
export type MethodOutput = z.infer<typeof MethodSchema>;

/** The `enrichment` of every tool that takes an area. Write `complete` in the first statement of the handler. */
export const resultEnrichment = {
  complete: z
    .boolean()
    .describe(
      'False when part of what was asked for is missing; notice says what is missing and how to get it.',
    ),
  notice: z
    .string()
    .optional()
    .describe('What was adjusted, skipped, or left out, and the next call that helps.'),
};

// --- Failures ---

/**
 * Failures that several tools declare. Name each one in the tool's own `errors` list, such as `errors: [SHARED_ERRORS.invalid_area, SHARED_ERRORS.invalid_date]`; the reasons stay literal, so `ctx.fail` keeps checking them. A tool that words the way out differently spreads the entry and gives its own `recovery`.
 *
 * A handler throws `unknown_scene`, `view_not_available`, and `deadline_exceeded` itself. The others come from the services and from the helpers beside this file.
 */
export const SHARED_ERRORS = {
  invalid_area: {
    reason: 'invalid_area',
    code: JsonRpcErrorCode.ValidationError,
    when: 'Not exactly one form of area was given, or the one given is incomplete or malformed. The message names the problem.',
    recovery:
      'Pass exactly one of place, bbox as [west, south, east, north], latitude with longitude, or geometry, and size_km only with place or with latitude and longitude.',
    thrownBy: 'service',
  },
  ambiguous_place: {
    reason: 'ambiguous_place',
    code: JsonRpcErrorCode.ValidationError,
    when: 'Places in different parts of the world share the name and none is clearly the best known. The message lists the label, type, and box of each, and data.candidates holds the same.',
    recovery:
      'Call again with the bbox of the intended candidate from this message in place of place and size_km, or add its state or country to place, as in "Springfield, Illinois".',
    thrownBy: 'service',
  },
  place_not_found: {
    reason: 'place_not_found',
    code: JsonRpcErrorCode.NotFound,
    when: 'The geocoder has no match for place.',
    recovery: 'Check the spelling of place, or pass latitude and longitude or a bbox instead.',
    thrownBy: 'service',
  },
  geocoder_unavailable: {
    reason: 'geocoder_unavailable',
    code: JsonRpcErrorCode.ServiceUnavailable,
    when: 'The geocoder failed after retries, or too many lookups are waiting for it.',
    recovery:
      'Retry shortly, or pass latitude and longitude or a bbox, which need no place lookup.',
    retryable: true,
    thrownBy: 'service',
  },
  area_too_large: {
    reason: 'area_too_large',
    code: JsonRpcErrorCode.ValidationError,
    when: `The bbox or geometry is over ${LIMITS.maxSideKm} km on a side. The message gives both sides.`,
    recovery:
      'Pass a smaller bbox around the part that matters, or split the area and call once per part.',
    thrownBy: 'service',
  },
  invalid_date: {
    reason: 'invalid_date',
    code: JsonRpcErrorCode.ValidationError,
    when: `A date has another form, does not exist, lies after today or before ${DATES.earliestDay}, or a start is after its end. The message names the field.`,
    recovery: `Pass dates as YYYY-MM-DD, YYYY-MM, or YYYY between ${DATES.earliestDay.slice(0, 7)} and today; imagery_list_reference with topic sources lists each source's range.`,
    thrownBy: 'service',
  },
  noaa_tile_limit: {
    code: JsonRpcErrorCode.ValidationError,
    reason: 'noaa_tile_limit',
    when: `A named NOAA flight needs more than ${LIMITS.noaaTiles} tiles for this area.`,
    recovery: 'Pass a smaller bbox for that flight.',
  },
  view_not_available: {
    reason: 'view_not_available',
    code: JsonRpcErrorCode.ValidationError,
    when: 'The source does not have the view asked for.',
    recovery:
      'Leave view out, or call imagery_list_reference with topic views and set source to one that has the view. A scene_id sets its own source.',
  },
  unknown_scene: {
    reason: 'unknown_scene',
    code: JsonRpcErrorCode.NotFound,
    when: 'A scene_id is malformed, does not exist, or does not cover the area.',
    recovery: `Call imagery_find_scenes for this area to get valid scene_id values. Set start and end for passes older than ${LIMITS.defaultListDays} days, and name sentinel-1 in sources for radar passes.`,
  },
  over_limit: {
    reason: 'over_limit',
    code: JsonRpcErrorCode.ValidationError,
    when: 'A count is over its cap on a server that rejects such values. The message names the field and the cap.',
    recovery: 'Lower the field named in this message to its cap and call again.',
    thrownBy: 'service',
  },
  source_unavailable: {
    reason: 'source_unavailable',
    code: JsonRpcErrorCode.ServiceUnavailable,
    when: 'The image catalog or renderer failed after retries, and no other copy could answer.',
    recovery:
      'Retry shortly, or set source to another value from imagery_list_reference with topic sources.',
    retryable: true,
    thrownBy: 'service',
  },
  deadline_exceeded: {
    reason: 'deadline_exceeded',
    code: JsonRpcErrorCode.Timeout,
    when: 'The time for one call ran out with nothing to return.',
    recovery: 'Call again with a smaller area or a shorter date range, or retry in a minute.',
    retryable: true,
  },
  server_busy: {
    reason: 'server_busy',
    code: JsonRpcErrorCode.RateLimited,
    when: 'Too many calls are working on pictures and measurements at once. data.retryAfter gives the seconds to wait.',
    recovery: 'Wait the number of seconds in retryAfter, then send the same call again.',
    retryable: true,
    thrownBy: 'service',
  },
} as const satisfies Readonly<Record<string, ErrorContract>>;

/** The failures of the area fields. Spread it into the `errors` of every tool that takes them. */
export const AREA_ERRORS = [
  SHARED_ERRORS.invalid_area,
  SHARED_ERRORS.ambiguous_place,
  SHARED_ERRORS.place_not_found,
  SHARED_ERRORS.geocoder_unavailable,
  SHARED_ERRORS.area_too_large,
] as const;

// --- Rounding ---

/** Percent with one decimal. */
export function roundPercent(percent: number): number {
  return round(percent, 1);
}

/** Square kilometers with two decimals below 100, and one from there on. */
export function roundKm2(km2: number): number {
  return round(km2, Math.abs(km2) < 100 ? 2 : 1);
}

/** Celsius, two decimals. */
export function roundCelsius(value: number): number {
  return round(value, 2);
}

/** An index such as NDVI with three decimals. */
export function roundIndex(value: number): number {
  return round(value, 3);
}

/** The ground size of a pixel with three digits that count, because it runs from 1 cm to hundreds of meters. */
export function roundPixelM(meters: number): number {
  return Number(meters.toPrecision(3));
}

/** Adding 0 turns a negative zero into zero. */
function round(value: number, decimals: number): number {
  return Number(value.toFixed(decimals)) + 0;
}

// --- From the services to the output shapes ---

/** The `area` of a result. */
export function areaOutput(area: ResolvedArea): AreaOutput {
  const { adjusted, areaKm2, attribution, bbox, heightKm, label, otherMatches, widthKm } = area;
  return {
    label,
    resolved_from: area.resolvedFrom,
    bbox: [...bbox],
    width_km: roundSideKm(widthKm),
    height_km: roundSideKm(heightKm),
    area_km2: roundKm2(areaKm2),
    ...(adjusted && { adjusted }),
    other_matches: otherMatches.map((match) => ({
      label: match.label,
      type: match.type,
      bbox: [...match.bbox],
    })),
    ...(attribution !== undefined && { attribution }),
  };
}

/** What a scene record holds besides the pass. */
export interface SceneFacts {
  /** Cover and cloud over the area. Without it the record holds no figure for the area. */
  check?: AreaCheck | undefined;
  /** The event or the date asked for. Leave it out for `latest`. */
  requested?: Pick<DateSpan, 'from' | 'to'> | undefined;
}

/** The `scene` of a result. */
export function sceneOutput(pass: Pass, { check, requested }: SceneFacts = {}): SceneOutput {
  const { license, orbitDirection, satellite, sceneCloudPercent, takenAt, takenUntil, title } =
    pass;
  return {
    scene_id: pass.sceneId,
    ...(pass.tier && { tier: pass.tier }),
    source: pass.source,
    ...(satellite !== undefined && { satellite }),
    taken_at: pass.source === 'noaa' ? dayOf(takenAt) : wholeSeconds(takenAt),
    ...(takenUntil !== undefined && { taken_until: wholeSeconds(takenUntil) }),
    ...(requested && { days_from_request: daysFrom(requested, utcDay(takenAt)) }),
    m_per_px_native: roundPixelM(pass.nativeM),
    ...(orbitDirection && { orbit_direction: orbitDirection }),
    ...(check && checkOutput(check)),
    ...(sceneCloudPercent !== undefined && {
      scene_cloud_percent: roundPercent(sceneCloudPercent),
    }),
    cloud_basis: cloudBasis(pass, check),
    ...(title !== undefined && { title }),
    license,
    non_commercial: isNonCommercial(license),
    credit: pass.credit,
    served_by: pass.servedBy,
  };
}

/** What a picture record is made from. */
export interface ImageFacts {
  block: number;
  grid: Grid;
  /** Colors of a map. Leave it out for a photograph. */
  legend?: ImageOutput['legend'];
  /** Ground size of one sensor pixel in meters. */
  nativeM: number;
  role: ImageOutput['role'];
  sourceUrls: readonly string[];
  /** Leave it out for a map. */
  view?: View;
}

/** The `image` of a result. */
export function imageOutput(facts: ImageFacts): ImageOutput {
  const { block, grid, legend = [], nativeM, role, sourceUrls, view } = facts;
  const pixelM = roundPixelM(grid.pixelM);
  return {
    block,
    role,
    ...(view && { view }),
    width_px: grid.width,
    height_px: grid.height,
    m_per_px: pixelM,
    // Rounded first: a grid at the sensor's own size can be finer by a rounding error.
    enlarged: pixelM < roundPixelM(nativeM),
    legend: view === 'temperature' ? TEMPERATURE_LEGEND : legend,
    source_urls: [...sourceUrls],
  };
}

function checkOutput(check: AreaCheck): Partial<SceneOutput> {
  const { clear, cloud, covers, coversBbox, haze, shadow, unclassified } = check;
  return {
    covers_area_percent: roundPercent(covers),
    ...(coversBbox && { covers_bbox: [...roundBox(coversBbox)] }),
    ...(cloud !== undefined && { area_cloud_percent: roundPercent(cloud) }),
    ...(haze !== undefined && { area_haze_percent: roundPercent(haze) }),
    ...(shadow !== undefined && { area_shadow_percent: roundPercent(shadow) }),
    ...(clear !== undefined && { area_clear_percent: roundPercent(clear) }),
    ...(unclassified !== undefined && {
      area_unclassified_percent: roundPercent(unclassified),
    }),
  };
}

function cloudBasis(pass: Pass, check: AreaCheck | undefined): CloudBasis {
  if (pass.source === 'sentinel-1') return 'not_affected';
  if (check?.cloud !== undefined) return 'measured';
  return pass.sceneCloudPercent === undefined ? 'not_reported' : 'provider_only';
}

/** One decimal, and two below a kilometer, where one would hide a tenth of the side. */
function roundSideKm(sideKm: number): number {
  return round(sideKm, sideKm < 1 ? 2 : 1);
}
