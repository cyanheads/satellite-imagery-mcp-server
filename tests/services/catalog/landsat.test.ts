/**
 * @fileoverview Landsat product levels, processing tiers and the files that survive selection.
 * @module tests/services/catalog/landsat.test
 */

import { describe, expect, it } from 'vitest';
import { groupPasses, thermalPasses } from '@/services/catalog/pass-grouping.js';
import { areaOf } from '../../helpers/areas.js';
import { type Item, recordedItem, recordsFrom } from '../../helpers/catalog.js';

const area = areaOf([-0.4259, 39.4128, -0.4017, 39.4367], { widthKm: 2.1, heightKm: 2.7 });
const grouped = (...items: Item[]) =>
  groupPasses(recordsFrom(items), 'landsat', 'planetary_computer', area)[0];
const earlier = recordedItem('landsat', {
  id: 'LC08_L2SP_198033_20241030_02_T2',
  properties: { created: '2024-11-01T01:00:00Z' },
});
const newest = recordedItem('landsat', { properties: { created: '2024-11-02T01:00:00Z' } });

describe('Landsat passes', () => {
  const neighbor = recordedItem('landsat', { id: 'LC08_L2SR_198032_20241030_02_T2' });
  it('recomputes the thermal subset after deduplication without changing the optical pass', () => {
    const product = recordedItem('landsat', {
      assets: { ...newest.assets, lwir11: { href: 'https://example.org/thermal' } },
    });
    const mixed = grouped(neighbor, product);
    if (!mixed) throw new Error('Expected a Landsat pass.');
    const [thermal] = thermalPasses([mixed], area);
    expect(thermal?.records.map((record) => record.tile)).toEqual(['198033']);
    expect(thermal?.tier).toBeUndefined();
    expect(mixed.tier).toBe('T2');
    expect(mixed.records).toHaveLength(2);
    expect(thermalPasses([grouped(neighbor, newest)!], area)).toEqual([]);
  });
  it('flags any retained Tier 2 row in either order', () => {
    expect(grouped(neighbor, newest)).toHaveProperty('tier', 'T2');
    expect(grouped(newest, neighbor)).toHaveProperty('tier', 'T2');
  });
  it.each([
    ['LT04', 'lwir'],
    ['LT05', 'lwir'],
    ['LE07', 'lwir'],
    ['LC08', 'lwir11'],
    ['LC09', 'lwir11'],
  ])('lists the published thermal and uncertainty files on %s', (sensor, asset) => {
    const files = grouped(
      recordedItem('landsat', {
        id: `${sensor}_L2SP_198033_20241030_02_T1`,
        assets: {
          ...newest.assets,
          [asset]: { href: 'https://example.org/temp' },
          qa: { href: 'https://example.org/error' },
        },
      }),
    )?.records[0]?.assets;
    expect(files?.get(asset)?.url).toBe('https://example.org/temp');
    expect(files?.get('qa')?.url).toBe('https://example.org/error');
    expect(files?.has('qa_pixel')).toBe(true);
  });
  it('keeps only the newest copy and leaves Tier 1 unmarked', () => {
    const pass = grouped(newest, earlier);
    expect(pass?.records.map(({ id }) => id)).toEqual(['LC08_L2SP_198033_20241030_02_T1']);
    expect(pass).not.toHaveProperty('tier');
    expect(pass?.records[0]?.assets.has('qa_pixel')).toBe(true);
  });
});
