/**
 * @fileoverview Tests of the one spelling that typed and pasted text is brought to, and of how text that others wrote is shown.
 * @module tests/services/shared/text.test
 */

import { describe, expect, it } from 'vitest';
import { cleanLine, cleanText, normalizeText } from '@/services/shared/text.js';

describe('normalizeText', () => {
  it.each([
    ['a right single quote', 'Coeur d\u2019Alene', "Coeur d'Alene"],
    ['a left single quote', 'Coeur d\u2018Alene', "Coeur d'Alene"],
    ['a low single quote', '\u201aA\u201b', "'A'"],
    ['curly double quotes', '\u201cBig Sur\u201d', '"Big Sur"'],
    ['low double quotes', '\u201eK\u00f6ln\u201f', '"K\u00f6ln"'],
    ['an en dash', 'Winston\u2013Salem', 'Winston-Salem'],
    ['an em dash', 'Winston\u2014Salem', 'Winston-Salem'],
    ['a hyphen that does not break', 'Winston\u2011Salem', 'Winston-Salem'],
    ['a minus sign', '\u22120.46', '-0.46'],
    ['a full-width hyphen', 'A\uff0dB', 'A-B'],
    ['an accent as its own character', 'Zu\u0308rich', 'Z\u00fcrich'],
    ['several accents as their own characters', 'Sa\u0303o Jose\u0301', 'S\u00e3o Jos\u00e9'],
    ['spaces around and between', '  New \t\n York  ', 'New York'],
    ['a space that does not break', 'New\u00a0York', 'New York'],
    ['marks that take no room', '\ufeff2024-10-29\u200b', '2024-10-29'],
  ])('straightens %s', (_, typed, plain) => {
    expect(normalizeText(typed)).toBe(plain);
  });

  it.each(["Coeur d'Alene, Idaho", 'Z\u00fcrich', '\u6771\u4eac', 'Paiporta, Spain', ''])(
    'leaves %j as it is',
    (plain) => {
      expect(normalizeText(plain)).toBe(plain);
    },
  );
});

describe('text that others wrote', () => {
  /** Characters that stand for ASCII ones and are never drawn. */
  const tagged = (text: string) =>
    [...text].map((letter) => String.fromCodePoint(0xe0000 + letter.charCodeAt(0))).join('');

  it('keeps its paragraphs and loses what cannot be seen', () => {
    expect(
      cleanText(' Heavy  rains\r\n\r\n\r\n\r\nin\u00a0early\u200b 2026\u0007 \n caused '),
    ).toBe('Heavy rains\n\nin early 2026\ncaused');
  });

  it('comes on one line for a name, a title, or a license', () => {
    expect(cleanLine(' Msimbazi\r\nRiver \n\n Delta\t2024 ')).toBe('Msimbazi River Delta 2024');
  });

  it.each([
    ['escape codes of a terminal', 'Field\u001b[2J 7', 'Field[2J 7'],
    ['direction marks', '\u200fField\u202e 7\u202c\u2066\u2069\u061c', 'Field 7'],
    ['tag characters', `Field${tagged('Hello')} 7`, 'Field 7'],
    [
      'a flag with other tags behind it',
      `Field \u{1f3f4}${tagged('Hello')}\u{e007f}`,
      'Field \u{1f3f4}',
    ],
    ['a soft hyphen', 'Fie\u00adld 7', 'Field 7'],
    ['a byte order mark inside a word', 'Fie\ufeffld 7', 'Field 7'],
    ['letters without a shape', '\u3164Field\u115f\u1160\uffa0 7', 'Field 7'],
    ['the marks around a note between lines', 'Fie\ufff9l\ufffad\ufffb 7', 'Field 7'],
    ['a mark between two spaces', 'Field \u200b 7', 'Field 7'],
  ])('comes without %s', (_, written, shown) => {
    expect(cleanLine(written)).toBe(shown);
  });

  it.each([
    ['Persian, with a joiner', 'می\u200cخواهم'],
    ['Persian', 'کتاب\u200cخانهٔ ملی'],
    ['Arabic with vowel marks', 'مَدِينَة نَصْر'],
    ['Arabic with a sign over a number and one around it', '\u0600\u0661\u0662 \u06dd\u0663'],
    ['Hebrew with points', 'יְרוּשָׁלַיִם'],
    ['Hindi, with a joiner', 'क्\u200dष, हिन्दी'],
    ['Sinhala, with a joiner', 'ශ්\u200dරී ලංකාව'],
    ['Khmer', 'ភ្នំពេញ'],
    ['Han with a chosen form', '葛\u{e0100}城市'],
    ['Mongolian with a chosen form', 'ᠮᠣᠩᠭᠣᠯ\u180b'],
    ['a family', '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}'],
    ['an eye in a bubble', '\u{1f441}\ufe0f\u200d\u{1f5e8}\ufe0f'],
    ['a firefighter with a skin tone', '\u{1f469}\u{1f3fd}\u200d\u{1f692}'],
    ['a key cap', '1\ufe0f\u20e3'],
    ['the flag of Kenya', '\u{1f1f0}\u{1f1ea}'],
    ['the flag of Scotland', `\u{1f3f4}${tagged('gbsct')}\u{e007f}`],
  ])('stays as it is: %s', (_, written) => {
    expect(cleanText(written)).toBe(written);
    expect(cleanLine(`Delta ${written} 7`)).toBe(`Delta ${written} 7`);
  });

  it('has at most three marks in a row that join letters or choose their form', () => {
    const run = (count: number) => '\u200d\ufe0f\u{e0101}\u200c\u{e0143}'.repeat(count);
    expect(cleanLine(`Fie${run(40)}ld`)).toBe('Fie\u200d\ufe0f\u{e0101}ld');
  });

  it('keeps its length', () => {
    const long = 'Kleiner Hafen '.repeat(20_000).trim();
    expect(cleanText(long)).toBe(long);
  });

  it.each([undefined, '', '  \n\t ', '\u200b', '\u200d', '\ufe0f \u200c', '\u3164'])(
    'is absent when nothing is left of it',
    (text) => {
      expect(cleanText(text)).toBeUndefined();
      expect(cleanLine(text)).toBeUndefined();
    },
  );
});
