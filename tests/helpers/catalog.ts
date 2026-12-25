/**
 * @fileoverview Catalog items recorded from Planetary Computer and HOT, and a reply that searches a list of items as the two catalogs do.
 * @module tests/helpers/catalog
 */

import { recordsOf } from '@/services/catalog/catalog-records.js';
import type { StacItem } from '@/services/shared/stac-client.js';
import type { CatalogRecord } from '@/services/types.js';
import recorded from '../fixtures/catalog/items.json' with { type: 'json' };
import { json, type Reply, type SentRequest } from './fake-network.js';

/** Addresses of the two catalogs, for `FakeNetwork.on`. */
export const PLANETARY = 'planetarycomputer.microsoft.com/api/stac/v1/search';
export const HOT = 'api.imagery.hotosm.org/stac/search';
export const HOT_LICENSE = 'api.imagery.hotosm.org/stac/collections/openaerialmap';

/** An item as a catalog sends it. */
export interface Item {
  assets?: Record<string, Record<string, unknown>>;
  bbox?: number[] | undefined;
  collection: string;
  geometry?: unknown;
  id: string;
  properties: Record<string, unknown>;
}

/** Recorded items by a short name. Items with an outline of hundreds of positions come without it, and their box stands for it. */
const RECORDED_IDS = {
  sentinel2Tile31: 'S2B_MSIL2A_20241031T105109_R051_T31SBD_20241031T133016',
  sentinel2Tile30: 'S2B_MSIL2A_20241031T105109_R051_T30SYJ_20241031T133016',
  /** Two halves of one tile over Fiji, received by two ground stations. */
  fijiSouth: 'S2B_MSIL2A_20261009T221939_R029_T60KYG_20261010T012908',
  fijiNorth: 'S2B_MSIL2A_20261009T221939_R029_T60KYG_20261009T235634',
  landsat: 'LC08_L2SP_198033_20241030_02_T1',
  sentinel1: 'S1A_IW_GRDH_1SDV_20241101T060207_20241101T060232_056357_06E766_rtc',
  naipWest: 'wa_m_4712230_nw_10_060_20231007_20240209',
  naipEast: 'wa_m_4712230_ne_10_060_20231007_20240209',
  vantor: 'B110001101732410',
  maxar: '30-120020121320-10300101074E6F00',
  /** Two scenes of one Planet strip. */
  planetSouth: '20261218_073124_18_25a8',
  planetNorth: '20261218_073121_81_25a8',
  drone: '67556e969da8040001df9950',
  /** An upload of the strip that `maxar` is a tile of. */
  maxarCopy: '6726241a5e025700012e1b92',
  /** An upload of a Planet scene that is not among these items. */
  planetCopy: '30360d39-850c-46df-8ef0-fe3fcf47ccca',
} as const;

export type RecordedItem = keyof typeof RECORDED_IDS;

/** A recorded item, with changes. `properties` are changed one by one, and the others are replaced. */
export function recordedItem(name: RecordedItem, changes: Partial<Item> = {}): Item {
  const item = (recorded as Item[]).find(({ id }) => id === RECORDED_IDS[name]);
  if (!item) throw new Error(`No item is recorded for ${name}.`);
  const copy = structuredClone(item);
  return { ...copy, ...changes, properties: { ...copy.properties, ...changes.properties } };
}

/** Records of items, read by the server's own code. */
export function recordsFrom(items: readonly Item[], license?: string): CatalogRecord[] {
  return recordsOf(items as unknown as StacItem[], license);
}

/** The one record of an item. Throws when the item is left out. */
export function recordFrom(item: Item): CatalogRecord {
  const [record] = recordsFrom([item]);
  if (!record) throw new Error(`${item.id} gives no record.`);
  return record;
}

/**
 * Answers a search over items: by collection, ID, time, and box, in pages, newest first unless the request asks for the oldest first.
 * Boxes are compared as plain numbers, as the catalogs do, so an outline stored past 180 is found under a box past 180 alone.
 * @param pageSize Most items in one answer, whatever the request asks for.
 */
export function catalogOf(items: readonly Item[], pageSize = Number.POSITIVE_INFINITY): Reply {
  return (request) => {
    const { boxes, collections, datetime, ids, isOldestFirst, likePattern, limit, token } =
      searchIn(request);
    const [from, to] = datetime.split('/').map((time) => Date.parse(time));
    const hrefMatch = likePattern === undefined ? undefined : likeToRegex(likePattern);
    const found = items
      .filter(
        (item) =>
          collections.includes(item.collection) &&
          (!ids || ids.includes(item.id)) &&
          !(lastMs(item) < (from ?? Number.NaN)) &&
          !(firstMs(item) > (to ?? Number.NaN)) &&
          (boxes.length === 0 || boxes.some((box) => meets(item.bbox, box))) &&
          (!hrefMatch || hrefMatch.test(String(item.assets?.visual?.href ?? ''))),
      )
      .sort((a, b) => (isOldestFirst ? firstMs(a) - firstMs(b) : firstMs(b) - firstMs(a)));
    const start = Number(token ?? 0);
    const end = start + Math.min(limit, pageSize);
    const next = String(end);
    // The addresses lead elsewhere on purpose: only the token of a link may be used.
    const link =
      request.method === 'POST'
        ? { rel: 'next', method: 'POST', href: 'https://example.org/', body: { token: next } }
        : { rel: 'next', href: `https://example.org/?token=${next}` };
    return json({
      type: 'FeatureCollection',
      features: found.slice(start, end),
      links: end < found.length ? [{ rel: 'self', href: 'https://example.org/' }, link] : [],
    })(request);
  };
}

interface Search {
  box: number[];
  boxes: number[][];
  collections: string[];
  datetime: string;
  ids: string[] | undefined;
  isOldestFirst: boolean;
  likePattern: string | undefined;
  limit: number;
  token: string | undefined;
}

/** What a request asks a catalog for, in either form. */
export function searchIn({ json: sent, url }: SentRequest): Search {
  const given = (sent ?? Object.fromEntries(url.searchParams)) as Record<string, unknown>;
  const { collections, datetime = '../..', filter, ids, intersects, limit, sortby, token } = given;
  const list = (value: unknown) => (Array.isArray(value) ? value : String(value).split(','));
  const boxes = boxesOf(intersects);
  return {
    box: boxes[0] ?? [],
    boxes,
    collections: list(collections),
    datetime: String(datetime),
    ids: ids === undefined ? undefined : list(ids),
    isOldestFirst: JSON.stringify(sortby ?? '').includes('"asc"'),
    likePattern: likePatternOf(filter),
    limit: Number(limit),
    token: token === undefined ? undefined : String(token),
  };
}

function boxesOf(intersects: unknown): number[][] {
  if (intersects === undefined) return [];
  const outline = (typeof intersects === 'string' ? JSON.parse(intersects) : intersects) as {
    coordinates?: unknown[];
    type?: string;
  };
  if (outline.type === 'MultiPolygon') {
    return ((outline.coordinates ?? []) as [number, number][][][]).map(boxOfPolygon);
  }
  return [boxOfPolygon((outline.coordinates ?? []) as [number, number][][])];
}

function boxOfPolygon(polygon: [number, number][][]): number[] {
  const [ring] = polygon;
  const [southWest, , northEast] = ring ?? [];
  return [...(southWest ?? []), ...(northEast ?? [])];
}

function likePatternOf(filter: unknown): string | undefined {
  if (typeof filter !== 'object' || filter === null) return;
  const { args, op } = filter as { args?: unknown[]; op?: string };
  if (op !== 'like' || !Array.isArray(args)) return;
  return typeof args[1] === 'string' ? args[1] : undefined;
}

/** Converts a SQL/CQL2 LIKE pattern (with `\` as escape character) to a RegExp. */
function likeToRegex(pattern: string): RegExp {
  let source = '^';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i] ?? '';
    if (ch === '\\' && i + 1 < pattern.length) {
      i++;
      source += escapeRegex(pattern[i] ?? '');
    } else if (ch === '%') {
      source += '.*';
    } else if (ch === '_') {
      source += '.';
    } else {
      source += escapeRegex(ch);
    }
  }
  return new RegExp(`${source}$`);
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function firstMs({ properties }: Item): number {
  return Date.parse(String(properties.datetime ?? properties.start_datetime));
}

function lastMs({ properties }: Item): number {
  return Date.parse(String(properties.datetime ?? properties.end_datetime));
}

function meets(a: number[] | undefined, b: number[]): boolean {
  const [west = 0, south = 0, east = 0, north = 0] = a ?? [];
  const [otherWest = 0, otherSouth = 0, otherEast = 0, otherNorth = 0] = b;
  return west <= otherEast && otherWest <= east && south <= otherNorth && otherSouth <= north;
}
