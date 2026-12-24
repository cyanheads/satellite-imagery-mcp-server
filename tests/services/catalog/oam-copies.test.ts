/**
 * @fileoverview Tests of which uploads count as copies of a disaster release. Titles and IDs are ones uploaders wrote.
 * @module tests/services/catalog/oam-copies.test
 */

import { describe, expect, it } from 'vitest';
import {
  namedOriginals,
  type Original,
  originalOf,
  publishersOfCopies,
} from '@/services/catalog/oam-copies.js';
import type { StacItem } from '@/services/shared/stac-client.js';
import { type Item, recordedItem, recordFrom } from '../../helpers/catalog.js';

/** Item IDs of the uploads that seem to name an original. */
const namesIn = (...items: Item[]) => [...namedOriginals(items as unknown as StacItem[]).keys()];

/** Publishers of the originals of uploads, by item ID. */
const copiesIn = (items: Item[], originals: Original[]) =>
  Object.fromEntries(publishersOfCopies(namedOriginals(items as unknown as StacItem[]), originals));

const upload = (title: string, externalId?: string) =>
  recordedItem('drone', { properties: { title, 'oam:external_id': externalId } });

describe('text that seems to name an original', () => {
  it.each([
    'Maxar 10300101074E6F00 Valencia',
    '[POST] Vantor LG02 Image B1200011012B2A10',
    'midwest-floods_1050010016812F00',
    'maxar -10300100c52cad00',
    '103001011C343100-visual - Vantor Open Data Program',
  ])('%s', (title) => {
    expect(namesIn(upload(title))).toHaveLength(1);
  });

  it('the ID of a Planet item, given beside the title', () => {
    expect(namesIn(upload('Dar es Salaam', '20261218_075217_89_300b'))).toHaveLength(1);
  });

  it.each([
    'Mabibo Mburahati 2024',
    'Maxar Flood Capture: Valencia 2024',
    'maxar - 0300100C4171800',
    '20261218_flight',
  ])('not in: %s', (title) => {
    expect(namesIn(upload(title))).toEqual([]);
  });

  it('an upload without a title or an outside ID names none', () => {
    expect(namesIn(recordedItem('drone', { properties: { title: undefined } }))).toEqual([]);
  });
});

describe('copies', () => {
  const maxar = originalOf('maxar', recordFrom(recordedItem('maxar')));
  const planet = originalOf('planet', recordFrom(recordedItem('planetSouth')));

  it('an upload is a copy when the collection of the publisher holds the original', () => {
    expect(copiesIn([recordedItem('maxarCopy')], [maxar])).toEqual({
      '6726241a5e025700012e1b92': 'maxar',
    });
  });

  it('an upload of an original that no collection holds is no copy', () => {
    expect(copiesIn([recordedItem('maxarCopy')], [planet])).toEqual({});
    expect(copiesIn([recordedItem('maxarCopy')], [])).toEqual({});
  });

  it('a Maxar upload names the strip, and a Planet upload the single scene', () => {
    expect(maxar.id).toBe('10300101074e6f00');
    expect(planet.id).toBe('20261218_073124_18_25a8');
  });

  it('a Planet upload of another scene of the same strip is no copy', () => {
    const north = { ...recordedItem('planetCopy'), id: 'north' };
    north.properties['oam:external_id'] = north.properties.title = '20261218_073121_81_25a8';
    expect(copiesIn([north], [planet])).toEqual({});
    expect(
      copiesIn([north], [originalOf('planet', recordFrom(recordedItem('planetNorth')))]),
    ).toEqual({ north: 'planet' });
  });

  it('letter case does not matter on either side', () => {
    const item = upload('MAXAR 10300101074e6f00 VALENCIA');
    expect(copiesIn([item], [maxar])).toEqual({ [item.id]: 'maxar' });
  });
});
