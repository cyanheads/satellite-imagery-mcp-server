/**
 * @fileoverview Tests of telling pixels of Earth Search apart from those of Planetary Computer.
 * @module tests/services/pixels/earth-search-copy.test
 */

import { describe, expect, it } from 'vitest';
import { groupPasses } from '@/services/catalog/pass-grouping.js';
import { recordsFrom as copiesFrom } from '@/services/earth-search/earth-search-records.js';
import { filesRead, isEarthSearchCopy, passAsRead } from '@/services/pixels/earth-search-copy.js';
import type { CatalogRecord, Pass } from '@/services/types.js';
import { areaOf } from '../../helpers/areas.js';
import { type RecordedItem, recordedItem, recordsFrom } from '../../helpers/catalog.js';
import { earthItem } from '../../helpers/earth-search.js';

const AREA = areaOf([-0.4259, 39.4128, -0.4017, 39.4367], { widthKm: 2.1, heightKm: 2.7 });
const FOLDER =
  'https://e84-earth-search-sentinel-data.s3.us-west-2.amazonaws.com/sentinel-2-c1-l2a/30/S/YJ/2024/10/S2A_T30SYJ_20241026T105409_L2A';

const copies: CatalogRecord[] = copiesFrom([[earthItem('firstCollection')] as never, []]);
const passOf = (name: RecordedItem, source: Pass['source'] = 'sentinel-2'): Pass => {
  const [pass] = groupPasses(recordsFrom([recordedItem(name)]), source, 'planetary_computer', AREA);
  if (!pass) throw new Error('The item gives no pass.');
  return pass;
};
const pass = passOf('sentinel2Tile30');
const own = { suppliers: pass.records };

it('a record is a copy when its files lie on the open hosts', () => {
  expect(copies.map(isEarthSearchCopy)).toEqual([true]);
  expect(pass.records.map(isEarthSearchCopy)).toEqual([false]);
});

it('a record without files is no copy', () => {
  expect(isEarthSearchCopy({ ...pass.records[0]!, assets: new Map() })).toBe(false);
});

it('a host that starts like an open one is no copy', () => {
  const url = 'https://sentinel-cogs.s3.us-west-2.amazonaws.com.example.org/TCI.tif';
  expect(isEarthSearchCopy({ ...pass.records[0]!, assets: new Map([['visual', { url }]]) })).toBe(
    false,
  );
});

it('the files read are those of the layers', () => {
  expect(filesRead(copies, ['nir', 'red'])).toEqual([`${FOLDER}/B08.tif`, `${FOLDER}/B04.tif`]);
  expect(filesRead(copies, ['visual'])).toEqual([`${FOLDER}/TCI.tif`]);
});

describe('the pass as it was read', () => {
  const stack = { servedBy: 'earth_search' } as const;

  it('is the same object when Planetary Computer supplied everything', () => {
    expect(passAsRead(pass, own)).toBe(pass);
    expect(passAsRead(pass, own, {})).toBe(pass);
    expect(
      passAsRead(pass, own, { sourceUrls: ['https://planetarycomputer.microsoft.com/x'] }),
    ).toBe(pass);
  });

  it('takes service and records from a check that Earth Search supplied', () => {
    expect(passAsRead(pass, { suppliers: copies })).toEqual({
      ...pass,
      servedBy: 'earth_search',
      records: copies,
    });
  });

  it('takes the service from a picture or values that Earth Search supplied after the check', () => {
    const expected = { ...pass, servedBy: 'earth_search' };
    expect(passAsRead(pass, own, { sourceUrls: [`${FOLDER}/TCI.tif`] })).toEqual(expected);
    expect(passAsRead(pass, own, stack)).toEqual(expected);
  });

  it('is unchanged for a pass that Earth Search listed, and for other sources', () => {
    const listed: Pass = { ...pass, servedBy: 'earth_search' };
    expect(passAsRead(listed, { suppliers: copies }, stack)).toBe(listed);
    const landsat = passOf('landsat', 'landsat');
    expect(passAsRead(landsat, { suppliers: landsat.records }, stack)).toBe(landsat);
  });
});
