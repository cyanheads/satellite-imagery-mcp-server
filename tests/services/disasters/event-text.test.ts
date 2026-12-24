/**
 * @fileoverview Tests of the text rules of the disaster events, on names and descriptions the publishers wrote.
 * @module tests/services/disasters/event-text.test
 */

import { describe, expect, it } from 'vitest';
import { cleanText, eventName, matchEvents, nearMatches } from '@/services/disasters/event-text.js';
import { eventOf } from '../../helpers/disasters.js';

const EVENTS = [
  eventOf('maxar/Floods-Spain-Oct24', { lastImageDate: '2024-11-10' }),
  eventOf('maxar/HurricaneHelene-Oct24', {
    name: 'Hurricane Helene',
    description:
      'Hurricane Helene made landfall in the Big Bend area of the Florida Gulf Coast as a Category 4 storm late in the evening of September 26, 2024. Helene caused significant impacts across a large portion of the Southeast U.S., especially around the southern Appalachians.',
  }),
  eventOf('maxar/Kahramanmaras-turkey-earthquake-23', {
    name: 'Turkey and Syria Earthquake 2023',
    lastImageDate: '2023-03-11',
  }),
  eventOf('maxar/Kalehe-DRC-Flooding-5-8-23', { name: 'Kalehe DRC Flooding 2023' }),
  eventOf('maxar/WildFires-LosAngeles-Jan-2025', { name: 'Los Angeles Wildfires 2025' }),
  eventOf('maxar/Typhoon-Kalmaegi-Nov-2025', {
    name: 'Typhoons Kalmaegi and Fung-wong November 2025',
  }),
  eventOf('maxar/PNG-Landslide-June24', { name: 'Papua New Guinea Landslide' }),
  eventOf('maxar/Nigeria-Floods-Sept-2024', { name: 'Nigeria Flooding 2024' }),
  eventOf('maxar/volcano-indonesia21', { name: 'Mount Semeru Eruption' }),
  eventOf('maxar/NWT-Canada-Aug-23', { name: 'Northwest Territories Fires' }),
  eventOf('planet/nepal-flash-flood-2026-08-26', {
    name: 'Bhote Koshi–Trishuli Outburst Flood, Nepal (2026)',
  }),
  eventOf('planet/bhutan-shintaphu-glof-2026-10-29', {
    name: 'Glacial Lake Outburst Flood, Sintaphu Lake, Gasa, Bhutan (October 2026)',
  }),
  eventOf('planet/galapagos-santa-cruz-floods-2026-10-30', {
    name: 'Floods, Santa Cruz Island, Galápagos, Ecuador (October 2026)',
  }),
  eventOf('vantor/Tibet-Earthquake-Oct-2026', { eventDate: '2026-10-22' }),
];

/** IDs without the publisher, in the order of `EVENTS`. */
const found = (query: string) =>
  matchEvents(query, EVENTS).map(({ eventId }) => eventId.split('/')[1]);

const SPAIN = 'Floods-Spain-Oct24';
const HELENE = 'HurricaneHelene-Oct24';
const TURKEY = 'Kahramanmaras-turkey-earthquake-23';
const CONGO = 'Kalehe-DRC-Flooding-5-8-23';
const LOS_ANGELES = 'WildFires-LosAngeles-Jan-2025';
const TYPHOONS = 'Typhoon-Kalmaegi-Nov-2025';
const PAPUA = 'PNG-Landslide-June24';
const NIGERIA = 'Nigeria-Floods-Sept-2024';
const SEMERU = 'volcano-indonesia21';
const CANADA = 'NWT-Canada-Aug-23';
const NEPAL = 'nepal-flash-flood-2026-08-26';
const BHUTAN = 'bhutan-shintaphu-glof-2026-10-29';
const GALAPAGOS = 'galapagos-santa-cruz-floods-2026-10-30';
const TIBET = 'Tibet-Earthquake-Oct-2026';

describe('a query', () => {
  it('finds the events that hold every word of it, in any order and case', () => {
    expect(found('spain flood')).toEqual([SPAIN]);
    expect(found('FLOODS, SPAIN')).toEqual([SPAIN]);
    expect(found('spain earthquake')).toEqual([]);
  });

  it('keeps the order of the events', () => {
    expect(found('october')).toEqual([SPAIN, HELENE, BHUTAN, GALAPAGOS, TIBET]);
  });

  it('looks into the description too', () => {
    expect(found('Florida')).toEqual([HELENE]);
    expect(found('Appalachians')).toEqual([HELENE]);
  });

  it('is the ID of an event, as one tool gives it to the next', () => {
    expect(found('planet/nepal-flash-flood-2026-08-26')).toEqual([NEPAL]);
    expect(found('maxar/Kahramanmaras-turkey-earthquake-23')).toEqual([TURKEY]);
  });

  it.each(['', '   ', '?!', '–'])('without a letter or a digit finds nothing: "%s"', (query) => {
    expect(found(query)).toEqual([]);
  });
});

describe('a word', () => {
  it.each([
    ['singular for plural', 'typhoon', [TYPHOONS]],
    ['plural for singular', 'volcanoes', [SEMERU]],
    ['plural in -ies', 'Territory', [CANADA]],
    ['without -ing', 'flooding Spain', [SPAIN]],
  ])('matches in another form: %s', (_, query, ids) => {
    expect(found(query)).toEqual(ids);
  });

  it('of four letters or more matches the start of a longer one', () => {
    expect(found('kahraman')).toEqual([TURKEY]);
    expect(found('Hele')).toEqual([HELENE]);
  });

  it('of three letters matches whole', () => {
    expect(found('kah')).toEqual([]);
    expect(found('spa')).toEqual([]);
  });

  it('never matches in the middle or at the end of another', () => {
    expect(found('mara')).toEqual([]);
    expect(found('geles')).toEqual([]);
  });

  it.each([
    ['fire', [LOS_ANGELES, CANADA]],
    ['quake', [TURKEY, TIBET]],
    ['slide', [PAPUA]],
  ])('that people use for a compound finds it: %s', (query, ids) => {
    expect(found(query)).toEqual(ids);
  });

  it('is found inside an ID that runs its words together', () => {
    const [helene] = EVENTS.filter(({ eventId }) => eventId.endsWith(HELENE));
    if (!helene) throw new Error('Helene is one of the events.');
    const unnamed = { ...helene, name: 'HurricaneHelene Oct24', description: '' };
    expect(matchEvents('Helene', [unnamed])).toEqual([unnamed]);
  });

  it('that only names a country is not taken for the start of another', () => {
    expect(found('Niger')).toEqual([]);
    expect(found('Nigeria')).toEqual([NIGERIA]);
    const helene = eventOf('maxar/HurricaneHelene-Oct24', {
      description: 'Rain fell from the Dominican Republic to Indiana.',
    });
    expect(matchEvents('India', [helene])).toEqual([]);
    expect(matchEvents('Dominica', [helene])).toEqual([]);
    expect(matchEvents('Dominican', [helene])).toEqual([helene]);
  });

  it.each(['flood in Spain', 'the Spain flood', 'satellite images of Spain', 'Spain disaster'])(
    'that tells no event apart is left out: %s',
    (query) => {
      expect(found(query)).toEqual([SPAIN]);
    },
  );

  it('that tells no event apart counts when there is no other', () => {
    expect(found('the')).toEqual([HELENE]);
    expect(found('province')).toEqual([]);
  });
});

describe('a name with several spellings', () => {
  it.each([
    ['Türkiye', [TURKEY]],
    ['Turkiye earthquake', [TURKEY]],
    ['Democratic Republic of the Congo', [CONGO]],
    ['Democratic Republic of Congo flood', [CONGO]],
    ['DR Congo', [CONGO]],
    ['drc', [CONGO]],
    ['PNG', [PAPUA]],
    ['Papua New Guinea', [PAPUA]],
    ['Xizang', [TIBET]],
    ['Northwest Territories', [CANADA]],
    ['North West Territories', [CANADA]],
    ['Mt Semeru', [SEMERU]],
    ['Mt. Semeru', [SEMERU]],
    ['GLOF Bhutan', [BHUTAN]],
    ['outburst flood', [NEPAL, BHUTAN]],
    ['bush fire', [LOS_ANGELES, CANADA]],
    ['forest fires Los Angeles', [LOS_ANGELES]],
    ['wild fire Canada', [CANADA]],
    ['United States hurricane', [HELENE]],
    ['USA hurricane', [HELENE]],
    ['U.S. hurricane', [HELENE]],
  ])('finds the event under each of them: %s', (query, ids) => {
    expect(found(query)).toEqual(ids);
  });

  it('works one way for LA, which other languages write everywhere', () => {
    expect(found('LA fires')).toEqual([LOS_ANGELES]);
    const emnati = eventOf('maxar/cyclone-emnati22', { description: 'It passed La Digue.' });
    expect(matchEvents('La Digue', [emnati])).toEqual([emnati]);
    expect(matchEvents('Los Angeles', [emnati])).toEqual([]);
  });

  it('finds a volcano by its eruption, and an eruption by its volcano', () => {
    const tonga = eventOf('maxar/tonga-volcano21', { name: 'Tonga Volcano' });
    expect(matchEvents('Tonga eruption', [tonga])).toEqual([tonga]);
    expect(matchEvents('volcanic', [tonga])).toEqual([tonga]);
    expect(found('Semeru volcano')).toEqual([SEMERU]);
  });

  it('finds a mudslide by mud', () => {
    const mudslide = eventOf('maxar/shovi-georgia-landslide-8Aug23', {
      description: 'A mudslide struck the resort of Shovi.',
    });
    expect(matchEvents('mud', [mudslide])).toEqual([mudslide]);
  });
});

describe('a query as people type or paste it', () => {
  it.each([
    ['curly quotes', '“Spain” flood', [SPAIN]],
    ['a curly apostrophe', 'Spain’s flood', [SPAIN]],
    ['a straight apostrophe', "Spain's floods", [SPAIN]],
    ['an en dash', 'Koshi–Trishuli', [NEPAL]],
    ['a hyphen where the publisher has an en dash', 'Koshi-Trishuli', [NEPAL]],
    ['no accent', 'Galapagos', [GALAPAGOS]],
    ['an accent in one character', 'Gal\u00e1pagos', [GALAPAGOS]],
    ['an accent as a character of its own', 'Gala\u0301pagos', [GALAPAGOS]],
    ['an accent the publisher leaves out', 'Kahramanmaraş', [TURKEY]],
    ['the same accent as a character of its own', 'Kahramanmaras\u0327', [TURKEY]],
    ['a non-breaking space', 'Spain\u00a0flood', [SPAIN]],
    ['a hyphenated name', 'Fung-wong', [TYPHOONS]],
    ['a hyphenated name as one word', 'Typhoon Fungwong', [TYPHOONS]],
    ['a hyphenated name as two words', 'fung wong', [TYPHOONS]],
  ])('finds what the plain form finds, with %s', (_, query, ids) => {
    expect(found(query)).toEqual(ids);
  });

  it('spells letters that have no accent to drop as English does', () => {
    const event = eventOf('maxar/Iceland-Volcano_Eruption-Dec-2023', {
      description: 'Seyðisfjörður, Łódź, Strøm, Weißwasser',
    });
    for (const query of ['Seydisfjordur', 'Lodz', 'Strom', 'Weisswasser']) {
      expect(matchEvents(query, [event]), query).toEqual([event]);
    }
  });
});

describe('a date in a query', () => {
  it.each([
    ['a year', '2024', [SPAIN, HELENE, PAPUA, NIGERIA]],
    ['a short year', 'Spain 24', [SPAIN]],
    ['a month and year', 'October 2024', [SPAIN, HELENE]],
    ['a short month', 'oct 24', [SPAIN, HELENE]],
    ['an ISO month', '2024-10', [SPAIN, HELENE]],
    ['a month in digits without zero', 'Papua 6', [PAPUA]],
    ['a month in digits with zero', 'Papua 06', [PAPUA]],
    ['a published day', '22 October 2026', [TIBET]],
    ['an ordinal day', 'October 22nd', [TIBET]],
  ])('matches %s', (_, query, ids) => {
    expect(found(query)).toEqual(ids);
  });

  it('matches numbers whole', () => {
    expect(found('Spain 202')).toEqual([]);
    expect(found('Spain 4')).toEqual([]);
  });

  it('matches no part of a number with a comma', () => {
    const morocco = eventOf('maxar/Morocco-Earthquake-Sept-2023', {
      description: 'The media reported more than 2,100 people have been killed and 2,400 injured.',
    });
    expect(matchEvents('2023-09 earthquake', [morocco])).toEqual([morocco]);
    expect(matchEvents('2023-02 earthquake', [morocco])).toEqual([]);
  });

  it('reads a decimal as one number, and a date with full stops as three', () => {
    const quake = eventOf('maxar/Morocco-Earthquake-Sept-2023', {
      description: 'A 6.8 magnitude earthquake. Images at 0.5 m.',
    });
    for (const query of ['magnitude 6.8', 'M6.8 Morocco', '09.2023 Morocco']) {
      expect(matchEvents(query, [quake]), query).toEqual([quake]);
    }
    for (const query of ['2023-08 earthquake', '2023-05 earthquake', 'magnitude 6.7']) {
      expect(matchEvents(query, [quake]), query).toEqual([]);
    }
    expect(found('22.10.2026')).toEqual([TIBET]);
  });
});

describe('the words that keep events out', () => {
  /** What is lacking, and the IDs without the publisher. */
  const near = (query: string) =>
    nearMatches(query, EVENTS).map(({ events, lacking }) => [
      lacking,
      events.map(({ eventId }) => eventId.split('/')[1]),
    ]);

  it('are named with the events that hold all the others', () => {
    expect(near('Valencia Spain')).toEqual([[['valencia'], [SPAIN]]]);
  });

  it('come as each smallest group, the fewest words and then the fewest events first', () => {
    // Without "bhutan" two earthquakes are left, and without "earthquake" one event of Bhutan.
    expect(near('Bhutan earthquake')).toEqual([
      [['earthquake'], [BHUTAN]],
      [['bhutan'], [TURKEY, TIBET]],
    ]);
  });

  it('come with the fewest words first, whatever the order of the events', () => {
    expect(near('Spain Kahramanmaras Syria')).toEqual([
      [['spain'], [TURKEY]],
      [['kahramanmaras', 'syria'], [SPAIN]],
    ]);
  });

  it('leave out a group that holds another one', () => {
    // Four other events of October lack both words, and Spain only the first.
    expect(near('Paiporta Spain October')).toEqual([[['paiporta'], [SPAIN]]]);
  });

  it('come together when only all of them open the way', () => {
    expect(near('Palisades Eaton Canada')).toEqual([[['palisades', 'eaton'], [CANADA]]]);
  });

  it('are given as they were typed when they stand for a name', () => {
    expect(near('United Kingdom flood').map(([lacking]) => lacking)).toEqual([['united kingdom']]);
  });

  it('are none for a query of one word, or one whose words are in no event', () => {
    expect(near('Paiporta')).toEqual([]);
    expect(near('Paiporta Chiva')).toEqual([]);
    expect(near('?!')).toEqual([]);
  });

  it('are none that tell no event apart', () => {
    expect(near('images of the Paiporta flood in Spain')).toEqual([[['paiporta'], [SPAIN]]]);
  });
});

describe('text of a publisher', () => {
  it('keeps its paragraphs and loses what cannot be seen', () => {
    expect(
      cleanText(' Heavy  rains\r\n\r\n\r\n\r\nin\u00a0early\u200b 2026\u0007 \n caused '),
    ).toBe('Heavy rains\n\nin early 2026\ncaused');
  });

  it('keeps the joiners that some scripts need', () => {
    expect(cleanText('می\u200cخواهم')).toBe('می\u200cخواهم');
  });

  it.each([undefined, '', '  \n\t ', '\u200b'])('is absent when nothing is left of it', (text) => {
    expect(cleanText(text)).toBeUndefined();
  });
});

describe('the name of an event', () => {
  it('is the title on one line', () => {
    expect(eventName('Hurricane\nHelene ', 'HurricaneHelene-Oct24')).toBe('Hurricane Helene');
  });

  it('comes without the words Planet puts in front of every title', () => {
    expect(
      eventName('Planet Crisis Response — Hurricane Melissa, Jamaica (2025)', 'hurricane-melissa'),
    ).toBe('Hurricane Melissa, Jamaica (2025)');
  });

  it.each([undefined, '', ' ', 'Spain-Portugal-Flooding-Feb-2026'])(
    'is the ID with spaces when the title is %s',
    (title) => {
      expect(eventName(title, 'Spain-Portugal-Flooding-Feb-2026')).toBe(
        'Spain Portugal Flooding Feb 2026',
      );
    },
  );

  it('has no underscore either', () => {
    expect(eventName('', 'Iceland-Volcano_Eruption-Dec-2023')).toBe(
      'Iceland Volcano Eruption Dec 2023',
    );
  });
});
