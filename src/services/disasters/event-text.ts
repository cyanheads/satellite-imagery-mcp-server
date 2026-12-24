/**
 * @fileoverview Text rules of the disaster events: cleaning what publishers write, and finding the events that hold every word of a query.
 * @module services/disasters/event-text
 */

import { dateNames } from '@/services/disasters/event-dates.js';
import { normalizeText } from '@/services/shared/text.js';
import type { DisasterEvent } from '@/services/types.js';

/** One word in the form both sides of a comparison have: lowercase, without accents and apostrophes. */
interface Word {
  plain: string;
  /** Without a plural or `-ing` ending. */
  stem: string;
  /** The words of a name that this one stands for. */
  typed?: string;
}

/** What a query is compared with. */
interface EventWords {
  plain: ReadonlySet<string>;
  stems: ReadonlySet<string>;
}

/** Planet writes this in front of every title. */
const TITLE_PREFIX = /^Planet Crisis Response\s*\p{Dash}\s*/u;

/** Letters that stay whole when accents are split off, with their usual spelling in English. */
const PLAIN_LETTERS: ReadonlyMap<string, string> = new Map([
  ['ı', 'i'],
  ['ø', 'o'],
  ['ł', 'l'],
  ['đ', 'd'],
  ['ð', 'd'],
  ['þ', 'th'],
  ['ß', 'ss'],
  ['æ', 'ae'],
  ['œ', 'oe'],
]);

/** Words, as stems, that say nothing about one event: linking words, kinds of region, and words for what every release holds. A query is compared without them. */
const IDLE_WORDS: ReadonlySet<string> = new Set(
  'a an and at by for from in near of on or the to county province region state after before disaster event image imagery photo picture satellite'.split(
    ' ',
  ),
);

/** Second halves of words such as wildfire, earthquake, and landslide, which people also type alone. */
const WORD_ENDS: ReadonlySet<string> = new Set(
  'fire flood quake shock slide storm water'.split(' '),
);

/** Places whose name begins the name of another place: Nigeria, the Dominican Republic, Indiana. */
const WHOLE_NAMES: ReadonlySet<string> = new Set(['niger', 'dominica', 'india']);

/** Names that mean the same. The places are those that English writes in several ways: official names, earlier names, and abbreviations. */
const SAME_NAMES = [
  ['United States', 'United States of America', 'USA', 'US'],
  ['United Kingdom', 'Great Britain', 'UK'],
  ['United Arab Emirates', 'UAE'],
  [
    'DR Congo',
    'DRC',
    'Democratic Republic of the Congo',
    'Democratic Republic of Congo',
    'Congo-Kinshasa',
  ],
  ['Papua New Guinea', 'PNG'],
  ['New Zealand', 'NZ'],
  ['Northwest Territories', 'North West Territories', 'NWT'],
  ['British Columbia', 'BC'],
  ['Los Angeles'],
  ['Turkey', 'Türkiye'],
  ['Myanmar', 'Burma'],
  ['Tibet', 'Xizang'],
  ['Ivory Coast', "Côte d'Ivoire"],
  ['Cape Verde', 'Cabo Verde'],
  ['East Timor', 'Timor-Leste'],
  ['Eswatini', 'Swaziland'],
  ['Czech Republic', 'Czechia'],
  ['North Macedonia', 'Macedonia'],
  ['Vietnam', 'Viet Nam'],
  ['Kyiv', 'Kiev'],
  ['Marrakech', 'Marrakesh'],
  ['Réunion', 'La Réunion'],
  ['Saint', 'St'],
  ['Mount', 'Mt'],
  ['Fort', 'Ft'],
  ['wildfire', 'wild fire', 'bushfire', 'bush fire', 'forest fire'],
  ['outburst flood', 'glacial lake outburst flood', 'GLOF'],
];

/** Every spelling of `SAME_NAMES` with the key of its row, longest first, so that a name inside a longer one is not taken for it. */
const SPELLINGS = SAME_NAMES.flatMap(([first = '', ...others]) =>
  [first, ...others].map((name) => ({ key: keyOf(first), stems: stemsOf(name) })),
).sort((a, b) => b.stems.length - a.stems.length);

/** What a word of a query also finds, but not the other way round: "La" in a text is rarely Los Angeles, and some publishers call a wildfire a fire. Words of up to three letters match whole, so "mud" needs its own entry. */
const ALSO_FINDS: ReadonlyMap<string, string> = new Map([
  ['la', keyOf('Los Angeles')],
  ['wildfire', 'fire'],
  ['mud', 'mudslide'],
  ['volcanic', 'volcano'],
  ['eruption', 'volcano'],
]);

/** Publisher text as it was written, paragraphs included, without control characters, invisible characters, and extra spaces. `undefined` when nothing is left. */
export function cleanText(text: string | undefined): string | undefined {
  const cleaned = text
    ?.replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/[[\p{Cc}\p{Cf}]--[\n\p{Join_Control}]]/gv, '')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return cleaned || undefined;
}

/**
 * Name of an event on one line. The ID stands in, with spaces for hyphens, when the title is empty or only repeats it.
 * @param id The event's ID in the publisher's catalog, such as `Floods-Spain-Oct24`.
 */
export function eventName(title: string | undefined, id: string): string {
  const name = cleanText(title)?.replace(/\n+/g, ' ').replace(TITLE_PREFIX, '');
  return name && name !== id ? name : id.replace(/[-_]+/g, ' ');
}

/**
 * The events that hold every word of the query in their ID, name, description, or date, in the order given.
 * None when the query holds no letter or digit.
 * @param query What the caller typed, in any spelling, case, and punctuation.
 */
export function matchEvents(query: string, events: readonly DisasterEvent[]): DisasterEvent[] {
  const wanted = wantedWords(query);
  if (wanted.length === 0) return [];
  return events.filter((event) => {
    const held = wordsOfEvent(event);
    return wanted.every((word) => finds(word, held));
  });
}

/**
 * For a query of several words that finds nothing: which words keep events out. Each entry has the words that its events lack, and the events hold all the others. An entry is left out when another one lacks only some of its words. The fewest words come first, then the fewest events.
 * @param query What `matchEvents` was given.
 */
export function nearMatches(
  query: string,
  events: readonly DisasterEvent[],
): { events: DisasterEvent[]; lacking: string[] }[] {
  const wanted = wantedWords(query);
  const groups = Map.groupBy(events, (event) => {
    const held = wordsOfEvent(event);
    return wanted.flatMap((word, index) => (finds(word, held) ? [] : [index])).join();
  });
  const found = Array.from(groups, ([key, group]) => ({
    events: group,
    lacked: new Set(key.split(',').map(Number)),
  })).filter(({ lacked }) => lacked.size < wanted.length);
  return found
    .filter(
      ({ lacked }) =>
        !found.some((other) => other.lacked.size < lacked.size && other.lacked.isSubsetOf(lacked)),
    )
    .sort((a, b) => a.lacked.size - b.lacked.size || a.events.length - b.events.length)
    .map(({ events: group, lacked }) => ({
      events: group,
      lacking: [...lacked].flatMap((index) => {
        const word = wanted[index];
        return word ? [word.typed ?? word.plain] : [];
      }),
    }));
}

/** The words of a query that tell events apart, or all of them when none does. */
function wantedWords(query: string): Word[] {
  const words = withSameNames(wordsOf(query));
  const telling = words.filter(({ stem }) => !IDLE_WORDS.has(stem));
  return telling.length > 0 ? telling : words;
}

function finds(word: Word, held: EventWords): boolean {
  const other = ALSO_FINDS.get(word.stem);
  return isIn(word, held) || (other !== undefined && held.stems.has(other));
}

/** True for the same word in singular or plural, for the start of a longer word, and for the second half of one such as wildfire. Numbers and words of up to three letters match whole. */
function isIn({ plain, stem }: Word, held: EventWords): boolean {
  if (held.stems.has(stem)) return true;
  if (plain.length < 4 || /\p{N}/u.test(plain)) return false;
  if (!WHOLE_NAMES.has(plain) && held.plain.values().some((word) => word.startsWith(plain))) {
    return true;
  }
  return WORD_ENDS.has(stem) && held.stems.values().some((word) => word.endsWith(stem));
}

function wordsOfEvent(event: DisasterEvent): EventWords {
  const { description = '', eventId, name } = event;
  // IDs run words together, as in HurricaneHelene-Oct24.
  const apart = `${eventId} ${name}`.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2');
  // People also write a name such as Fung-wong as one word.
  const joined = `${name} ${description}`.replace(/(?<=\p{L})\p{Dash}(?=\p{L})/gu, '');
  const words = [eventId, name, description, apart, joined, dateNames(event)].flatMap((text) => {
    const found = wordsOf(text);
    return [...found, ...withSameNames(found)];
  });
  return {
    plain: new Set(words.map(({ plain }) => plain)),
    stems: new Set(words.map(({ stem }) => stem)),
  };
}

// --- Words ---

/** The words of a text, split at everything but letters and digits, and between a letter and a digit. A number such as 2,100 or 6.8 is one word. */
function wordsOf(text: string): Word[] {
  const folded = normalizeText(text.replace(/[ʻʼ´`′]/g, "'"))
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\P{ASCII}/gu, (letter) => PLAIN_LETTERS.get(letter) ?? letter)
    .replace(/'s(?![\p{L}\p{N}])/gu, '')
    .replaceAll("'", '')
    // U.S. is one word, and 22nd is a number.
    .replace(/(?<!\p{L})\p{L}(?:\.\p{L})+(?!\p{L})/gu, (initials) => initials.replaceAll('.', ''))
    .replace(/(?<=\p{N})(?:st|nd|rd|th)(?!\p{L})/gu, '')
    .replace(/(?<=\p{N}),(?=\p{N}{3}(?!\p{N}))/gu, '');
  // One or two digits after a full stop are a decimal. Otherwise it is part of a date, such as 29.10.2024 or 10.2024.
  const words = folded.match(
    /\p{L}+|(?<!\p{N}\.|\p{N})\p{N}+\.\p{N}{1,2}(?!\p{N}|\.\p{N})|\p{N}+/gu,
  );
  return (words ?? []).map((word) => {
    const plain = word.replace(/^0+(?=\p{N})/u, '');
    return { plain, stem: stemOf(plain) };
  });
}

/** The word without a plural ending, or without `-ing` when four letters remain. */
function stemOf(word: string): string {
  if (word.length < 4) return word;
  if (/..ies$/u.test(word)) return `${word.slice(0, -3)}y`;
  if (/(?:ss|sh|x|zz|o)es$/.test(word)) return word.slice(0, -2);
  if (/[^s]s$/.test(word)) return word.slice(0, -1);
  return word.replace(/(?<=\p{L}{4})ing$/u, '');
}

function stemsOf(text: string): string[] {
  return wordsOf(text).map(({ stem }) => stem);
}

/** One word that stands for a name. The hyphens in it tell it from the words of a text. */
function keyOf(name: string): string {
  return stemsOf(name).join('-');
}

/** The words with every name of `SAME_NAMES` replaced by the key of its row. */
function withSameNames(words: readonly Word[]): Word[] {
  const replaced: Word[] = [];
  let at = 0;
  for (let word = words[at]; word; word = words[at]) {
    const found = SPELLINGS.find(({ stems }) =>
      stems.every((stem, offset) => words[at + offset]?.stem === stem),
    );
    const length = found?.stems.length ?? 1;
    const typed = words.slice(at, at + length).map(({ plain }) => plain);
    replaced.push(found ? { plain: found.key, stem: found.key, typed: typed.join(' ') } : word);
    at += length;
  }
  return replaced;
}
