/**
 * @fileoverview Answers of the geocoder: recorded ones from `tests/fixtures/geocoder`, and small ones built in a test.
 * @module tests/helpers/geocoder
 */

import { readFileSync } from 'node:fs';
import { json, type Reply } from './fake-network.js';

/** Address of the geocoder without configuration, for `FakeNetwork.on`. */
export const GEOCODER = 'nominatim.openstreetmap.org/search';

/** Names of the recorded answers. */
export type RecordedPlace =
  | 'amazon'
  | 'bali'
  | 'georgia'
  | 'hawaii'
  | 'jamaica'
  | 'kansas-city'
  | 'mississippi'
  | 'new-york'
  | 'north-sea'
  | 'paris'
  | 'rhodes-greece'
  | 'santiago'
  | 'sao-paulo-brazil'
  | 'springfield'
  | 'taveuni'
  | 'tokyo'
  | 'valencia-spain'
  | 'zurich';

/** One match in the words of the geocoder. */
export interface GeocoderMatch {
  addresstype?: string;
  boundingbox: [south: string, north: string, west: string, east: string];
  display_name: string;
  geojson?: unknown;
  importance: number;
  lat: string;
  lon: string;
  type: string;
}

/** The recorded answer for a place. */
export function recordedPlace(name: RecordedPlace): Reply {
  const file = new URL(`../fixtures/geocoder/${name}.json`, import.meta.url);
  return json(JSON.parse(readFileSync(file, 'utf8')));
}

/** One match with the point in the middle of its box. */
export function match(
  name: string,
  [west, south, east, north]: readonly [number, number, number, number],
  facts: Partial<GeocoderMatch> = {},
): GeocoderMatch {
  return {
    display_name: name,
    type: 'administrative',
    addresstype: 'city',
    importance: 0.5,
    lat: String((south + north) / 2),
    lon: String((west + east) / 2),
    boundingbox: [String(south), String(north), String(west), String(east)],
    ...facts,
  };
}
