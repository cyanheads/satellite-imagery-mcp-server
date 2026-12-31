/**
 * @fileoverview Scene IDs: writing the ID of a pass, and reading every form a caller can give.
 * @module services/catalog/scene-id
 */

import { SOURCE_ALIASES } from '@/services/reference/reference-tables.js';
import { normalizeText } from '@/services/shared/text.js';
import { dayFromStamp, isDay } from '@/services/shared/time.js';
import type { CatalogRecord, SceneSource } from '@/services/types.js';

/** What a scene ID says, and what a search needs to find its pass. */
export interface SceneReference {
  /** UTC day of the pass as YYYY-MM-DD. Given for the sources that pass every few days. */
  readonly day?: string;
  /** Upload on OpenAerialMap or NOAA flight. */
  readonly itemId?: string;
  /** The ID in the form that passes carry. */
  readonly sceneId: string;
  readonly source: SceneSource;
}

const SENTINEL_2_PASS = /^(S2[A-Z])_(\d{8})(T\d{6})_R(\d{3})$/i;
/** Product names carry the processing baseline (`N0511`), and the catalog's item names leave it out. */
const SENTINEL_2_PRODUCT =
  /^(S2[A-Z])_MSIL(?:1C|2A)_(\d{8})(T\d{6})_(?:N\d{4}_)?R(\d{3})_T\w{5}_\d{8}T\d{6}(?:\.SAFE)?$/i;
const LANDSAT_PASS = /^(L[A-Z]\d{2})_(\d{3})_(\d{8})$/i;
/** Product names carry the processing date after the day, and the catalog's item names leave it out. */
const LANDSAT_PRODUCT =
  /^(L[A-Z]\d{2})_L[12][A-Z]{2}_(\d{3})\d{3}_(\d{8})_(?:\d{8}_)?\d{2}_[A-Z][A-Z0-9]$/i;
const SENTINEL_1_PASS = /^(S1[A-Z])_(\d{8})_R(\d{3})$/i;
const CATALOG_ID = /^[0-9A-F]{16}$/i;
/** Strip IDs, and the item IDs of scenes without a strip. */
const PLANET_ID = /^[\w.-]+$/;
const ITEM_ID = /^(?:[0-9a-f]{24}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

/** Reads a scene ID, or a Sentinel-2 or Landsat product name. Both sources are also known by the name alone, without the source in front. `undefined` when the value is none of them. */
export function parseSceneId(value: string): SceneReference | undefined {
  const given = normalizeText(value);
  const slash = given.indexOf('/');
  if (slash < 0) return parseSentinel2(given) ?? parseLandsat(given);
  const source = SOURCE_ALIASES.get(given.slice(0, slash).toLowerCase());
  const name = given.slice(slash + 1);
  switch (source) {
    case 'sentinel-2':
      return parseSentinel2(name);
    case 'landsat':
      return parseLandsat(name);
    case 'sentinel-1': {
      const [, satellite = '', date = '', orbit = ''] = SENTINEL_1_PASS.exec(name) ?? [];
      return onDay(source, date, `${satellite}_${date}_R${orbit}`);
    }
    case 'naip':
      return /^\d{4}$/.test(name) ? { source, sceneId: `${source}/${name}` } : undefined;
    case 'vantor':
    case 'maxar':
      return CATALOG_ID.test(name)
        ? { source, sceneId: `${source}/${name.toUpperCase()}` }
        : undefined;
    case 'planet':
      return PLANET_ID.test(name) ? { source, sceneId: `${source}/${name}` } : undefined;
    case 'noaa': {
      if (!/^\d{8}[a-z]$/i.test(name) || !isDay(dayFromStamp(name))) return;
      const itemId = name.toLowerCase();
      return { source, sceneId: `${source}/${itemId}`, itemId };
    }
    case 'openaerialmap': {
      const itemId = name.toLowerCase();
      return ITEM_ID.test(name) ? { source, sceneId: `${source}/${itemId}`, itemId } : undefined;
    }
    default:
      return;
  }
}

/** The ID of a pass, from its earliest record and its first day as YYYY-MM-DD. */
export function sceneIdOf(source: SceneSource, first: CatalogRecord, day: string): string {
  const orbit = `R${String(first.relativeOrbit).padStart(3, '0')}`;
  const date = day.replaceAll('-', '');
  switch (source) {
    case 'sentinel-2':
      return `${source}/${sentinelCode(first)}_${first.sensingStart}_${orbit}`;
    case 'sentinel-1':
      return `${source}/${sentinelCode(first)}_${date}_${orbit}`;
    case 'landsat':
      return `${source}/${landsatSensor(first)}_${first.passId}_${date}`;
    default:
      return `${source}/${first.passId ?? first.id}`;
  }
}

/** Satellite in the form Sentinel product names use, such as `S2A` for `Sentinel-2A`. */
export function sentinelCode({ satellite }: CatalogRecord): string {
  return `S${satellite?.slice(-2).toUpperCase()}`;
}

/** Sensor and satellite as Landsat product names start with them, such as `LC08`. */
export function landsatSensor({ id }: CatalogRecord): string {
  return id.slice(0, 4);
}

function parseSentinel2(name: string): SceneReference | undefined {
  const found = SENTINEL_2_PASS.exec(name) ?? SENTINEL_2_PRODUCT.exec(name);
  const [, satellite = '', date = '', time = '', orbit = ''] = found ?? [];
  return onDay('sentinel-2', date, `${satellite}_${date}${time}_R${orbit}`);
}

function parseLandsat(name: string): SceneReference | undefined {
  const found = LANDSAT_PASS.exec(name) ?? LANDSAT_PRODUCT.exec(name);
  const [, sensor = '', path = '', date = ''] = found ?? [];
  return onDay('landsat', date, `${sensor}_${path}_${date}`);
}

/** `undefined` when the digits are not a day of the calendar. */
function onDay(source: SceneSource, date: string, name: string): SceneReference | undefined {
  const day = dayFromStamp(date);
  if (!isDay(day)) return;
  return { source, sceneId: `${source}/${name.toUpperCase()}`, day };
}
