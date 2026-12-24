/**
 * @fileoverview The input fields that name an area, the same in every tool that takes one.
 * @module mcp-server/tools/shared/area-input
 */

import { z } from '@cyanheads/mcp-ts-core';
import { blank, boxInput } from '@/mcp-server/tools/shared/inputs.js';
import { LIMITS } from '@/services/reference/reference-tables.js';

/** A GeoJSON geometry, also taken out of a `Feature` or of a `FeatureCollection` with one feature. The area resolver checks what `coordinates` holds. */
const GeometrySchema = z.preprocess(
  geometryOf,
  z.strictObject({
    type: z
      .enum(['Polygon', 'MultiPolygon'], {
        error:
          'Takes one Polygon or MultiPolygon, or one feature that holds it. Join several features into one MultiPolygon.',
      })
      .describe('Kind of geometry.'),
    coordinates: z
      .array(z.unknown())
      .describe(
        'Rings of [longitude, latitude] positions for a Polygon, or a list of such polygons for a MultiPolygon.',
      ),
  }),
);

/** Fields to spread into the input of a tool. They are all optional here: the area resolver checks that exactly one form was given. */
export const areaInput = {
  place: blank(z.string().max(LIMITS.maxPlaceChars).optional()).describe(
    `Name of a place on Earth, such as "Paiporta, Spain" or "Lake Mead". Add a state or country when the name is common. Give exactly one of place, bbox, latitude with longitude, or geometry. A place stands for the box around it, not its boundary; pass geometry to measure inside one. A place over ${LIMITS.maxSideKm} km a side is cut to a square of ${LIMITS.cutPlaceSideKm} km around its center, and area.adjusted says so.`,
  ),
  bbox: boxInput().describe(
    `Box in decimal degrees as [west, south, east, north], up to ${LIMITS.maxSideKm} km a side. West greater than east means the box crosses the 180° meridian.`,
  ),
  latitude: blank(z.number().min(-90).max(90).optional()).describe(
    'Latitude of the center point in decimal degrees. Needs longitude.',
  ),
  longitude: blank(z.number().min(-180).max(180).optional()).describe(
    'Longitude of the center point in decimal degrees. Needs latitude.',
  ),
  size_km: blank(z.number().min(LIMITS.minSideKm).max(LIMITS.maxSideKm).optional()).describe(
    `Side of a square area in kilometers, ${LIMITS.minSideKm} to ${LIMITS.maxSideKm}. Goes only with place or with latitude and longitude. With latitude and longitude the default is ${LIMITS.pointSideKm}. With place it replaces the place's own box with a square around its center. Single houses show at 1 or less, in the sharper sources.`,
  ),
  geometry: blank(GeometrySchema.optional()).describe(
    `GeoJSON Polygon or MultiPolygon in longitude, latitude order, up to ${LIMITS.maxSideKm} km a side and ${LIMITS.geometryPositions} positions. Measurements are clipped to it; pictures show its bounding box.`,
  ),
};

/** The geometry inside a GeoJSON feature, without the `bbox` that GeoJSON allows on every object. Anything else comes back as it is, for the schema to judge. */
function geometryOf(value: unknown): unknown {
  const only =
    isRecord(value) &&
    value.type === 'FeatureCollection' &&
    Array.isArray(value.features) &&
    value.features.length === 1
      ? value.features[0]
      : value;
  const geometry = isRecord(only) && only.type === 'Feature' ? only.geometry : only;
  if (!isRecord(geometry)) return geometry;
  const { bbox: _, ...members } = geometry;
  return members;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
