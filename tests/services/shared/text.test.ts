/**
 * @fileoverview Tests of the one spelling that typed and pasted text is brought to.
 * @module tests/services/shared/text.test
 */

import { describe, expect, it } from 'vitest';
import { normalizeText } from '@/services/shared/text.js';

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
