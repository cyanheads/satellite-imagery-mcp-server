/**
 * @fileoverview Tells which of the matches of a name is meant, and when nobody can tell.
 * @module services/place/place-choice
 */

import { boxOf, footprintOf } from '@/services/geo/footprint.js';
import { THRESHOLDS } from '@/services/reference/reference-tables.js';
import { normalizeText } from '@/services/shared/text.js';
import type { Bbox, PlaceMatch } from '@/services/types.js';

/** The geocoder gives a place without a Wikipedia article an importance from its level alone, 0.35 at most. Above that the figure belongs to the article, so two matches with the same one are the same article. */
const MOST_WITHOUT_ARTICLE = 0.35;

/** Kinds of place that are a city or a town. Brazil and Spain call theirs municipalities. */
const CITY_TYPES: ReadonlySet<string> = new Set(['city', 'town', 'municipality']);

/**
 * The match that a name means. `undefined` when it could be several places.
 *
 * It is the most important match when no other comes near. Matches that come near leave no doubt either when all of them are one place: its city, district, and state, or its pieces. The city or town then stands for them.
 * @param place What the caller typed. What follows the first comma only narrows the search down.
 * @param matches Most important first, and at least one.
 */
export function choosePlace(
  place: string,
  matches: readonly [PlaceMatch, ...PlaceMatch[]],
): PlaceMatch | undefined {
  const name = plainName(place);
  const near = nearest(matches);
  // Mississippi is the state, although the river of a longer name comes near.
  const [best = matches[0], ...others] = near.some((match) => plainName(match.label) === name)
    ? nearest(matches.filter((match) => plainName(match.label) === name))
    : near;
  const contenders = [best, ...others];
  // A suburb that is linked to the article of São Paulo by mistake is not a second São Paulo.
  const places = contenders.filter((match) => match === standsFor(match, contenders));
  const isOne = places.every((match, index) =>
    places.slice(index + 1).every((other) => isNested(match, other)),
  );
  if (!isOne) return;
  return others.length === 0 ? best : (places.find(isCity) ?? places[0]);
}

/** Of the matches with the article and the name of this one, the city, or else the first. They are the pieces of a river, or one place mapped twice. */
function standsFor(match: PlaceMatch, contenders: readonly PlaceMatch[]): PlaceMatch | undefined {
  const same = contenders.filter(
    (other) =>
      other === match ||
      (match.importance > MOST_WITHOUT_ARTICLE &&
        other.importance === match.importance &&
        plainName(other.label) === plainName(match.label)),
  );
  return same.find(isCity) ?? same[0];
}

/** Whether the name of a match holds every word typed. The geocoder also returns places that a word only resembles. */
export function holdsName(label: string, place: string): boolean {
  const name = plainName(label);
  return plainName(place)
    .split(' ')
    .every((word) => name.includes(word));
}

/** The matches that the first one does not lead by enough. The small allowance keeps a lead of exactly the threshold, which binary fractions miss. */
function nearest(matches: readonly PlaceMatch[]): PlaceMatch[] {
  const [first] = matches;
  return matches.filter(
    ({ importance }) =>
      first && first.importance - importance < THRESHOLDS.placeImportanceLead - 1e-9,
  );
}

/** Whether the point of one match lies in the other. Two of a kind never nest: Kansas City in Missouri has the point of the one in Kansas in its box. */
function isNested(a: PlaceMatch, b: PlaceMatch): boolean {
  return a.type !== b.type && (holdsPoint(a, b) || holdsPoint(b, a));
}

function holdsPoint(match: PlaceMatch, { center: [longitude, latitude] }: PlaceMatch): boolean {
  const [west, south, east, north] = extentOf(match);
  const isBetween =
    west <= east ? longitude >= west && longitude <= east : longitude >= west || longitude <= east;
  return isBetween && latitude >= south && latitude <= north;
}

/** The box, or that of the outline. The geocoder gives a place on both sides of the 180° meridian a box around the globe, which holds every point. */
function extentOf({ bbox, outline }: PlaceMatch): Bbox {
  const rings = outline && footprintOf(outline.coordinates);
  return rings ? boxOf(rings, bbox) : bbox;
}

function isCity({ type }: PlaceMatch): boolean {
  return CITY_TYPES.has(type);
}

/** The name in front of the first comma, without case, accents, and apostrophes. */
function plainName(text: string): string {
  const [name = ''] = normalizeText(text).split(',');
  return name
    .normalize('NFKD')
    .replace(/[\p{M}'ʻʼ]/gu, '')
    .toLowerCase()
    .trim();
}
