/**
 * @fileoverview Tests of how catalog items are read, and which ones are left out.
 * @module tests/services/catalog/catalog-records.test
 */

import { describe, expect, it } from 'vitest';
import {
  type Item,
  type RecordedItem,
  recordedItem,
  recordFrom,
  recordsFrom,
} from '../../helpers/catalog.js';

const VISUAL = 'https://oin-hotosm-prod.s3.us-east-1.amazonaws.com/image.tif';

/** The recorded item without some of its properties or files. */
function without(name: RecordedItem, ...fields: string[]): Item {
  const item = recordedItem(name);
  for (const field of fields) {
    delete item.properties[field];
    delete item.assets?.[field];
  }
  return item;
}

describe('the time of an item', () => {
  it('without a datetime runs from its start to its end', () => {
    expect(recordFrom(recordedItem('drone'))).toMatchObject({
      takenAt: '2024-10-01T13:00:00Z',
      takenUntil: '2024-10-03T15:00:00Z',
    });
  });

  it.each([
    ['its start alone', { end_datetime: undefined }, '2024-10-01T13:00:00Z'],
    ['its end alone', { start_datetime: undefined }, '2024-10-03T15:00:00Z'],
    ['a null datetime', { datetime: null, end_datetime: undefined }, '2024-10-01T13:00:00Z'],
    ['a datetime beside them', { datetime: '2024-10-02T09:00:00Z' }, '2024-10-02T09:00:00Z'],
    ['an end before its start', { end_datetime: '2024-09-01T00:00:00Z' }, '2024-10-01T13:00:00Z'],
  ])('with %s is a single moment', (_, properties, takenAt) => {
    const record = recordFrom(recordedItem('drone', { properties }));
    expect(record.takenAt).toBe(takenAt);
    expect(record).not.toHaveProperty('takenUntil');
  });

  it('is turned into UTC, and keeps every digit when it is UTC already', () => {
    const at = (datetime: string) =>
      recordFrom(recordedItem('drone', { properties: { datetime } }));
    expect(at('2024-10-02T09:00:00+03:00').takenAt).toBe('2024-10-02T06:00:00.000Z');
    expect(at('2026-12-18T07:31:24.188160Z').takenAt).toBe('2026-12-18T07:31:24.188160Z');
  });

  it('an item with none of the three times, or with words in their place, is left out', () => {
    const undated = without('drone', 'start_datetime', 'end_datetime');
    const words = recordedItem('drone', {
      properties: { start_datetime: 'last spring', end_datetime: 'unknown' },
    });
    expect(recordsFrom([undated, words, recordedItem('drone')])).toHaveLength(1);
  });
});

describe('the outline of an item', () => {
  it('is its box when the catalog gives no geometry', () => {
    const [west, south, east, north] = [39.24, -6.87, 39.28, -6.8];
    const item = recordedItem('drone', { geometry: undefined, bbox: [west, south, east, north] });
    expect(recordFrom(item).footprint).toEqual([
      [
        [west, south],
        [east, south],
        [east, north],
        [west, north],
        [west, south],
      ],
    ]);
  });

  it('gives the box when the catalog gives none', () => {
    const { bbox } = recordFrom(recordedItem('drone', { bbox: undefined }));
    expect(bbox).toEqual([39.229123, -6.813991, 39.241473, -6.804107]);
  });

  it('an item with neither is left out', () => {
    expect(recordsFrom([recordedItem('drone', { bbox: undefined, geometry: undefined })])).toEqual(
      [],
    );
  });
});

it('an item of a collection the server does not use is left out', () => {
  expect(recordsFrom([recordedItem('drone', { collection: 'sentinel-3-olci' })])).toEqual([]);
});

describe('Sentinel-2', () => {
  it('reads what identifies the pass from the name of the item', () => {
    expect(recordFrom(recordedItem('sentinel2Tile31'))).toMatchObject({
      satellite: 'Sentinel-2B',
      sensingStart: '20241031T105109',
      relativeOrbit: 51,
      tile: '31SBD',
      processedAt: '2024-10-31T13:30:16Z',
      cloudPercent: 61.243707,
      nativeM: 10,
    });
  });

  it.each([
    ['02.14', 0],
    ['03.01', 0],
    ['04.00', 1000],
    ['05.11', 1000],
  ])('baseline %s carries an offset of %i', (baseline, offset) => {
    const properties = { 's2:processing_baseline': baseline };
    expect(recordFrom(recordedItem('sentinel2Tile30', { properties })).offset).toBe(offset);
  });

  it('an item without a baseline is left out, because its offset is not known', () => {
    expect(recordsFrom([without('sentinel2Tile30', 's2:processing_baseline')])).toEqual([]);
  });

  it('lists the files of the tile at their own pixel sizes', () => {
    const { assets } = recordFrom(recordedItem('sentinel2Tile30'));
    const folder =
      'https://sentinel2l2a01.blob.core.windows.net/sentinel2-l2/30/S/YJ/2024/10/31/S2B_MSIL2A_20241031T105109_N0511_R051_T30SYJ_20241031T133016.SAFE/GRANULE/L2A_T30SYJ_A039974_20241031T105832/IMG_DATA';
    expect([...assets.keys()].sort()).toEqual(
      'B01 B02 B03 B04 B05 B06 B07 B08 B09 B11 B12 B8A SCL visual'.split(' '),
    );
    expect(assets.get('visual')).toEqual({
      url: `${folder}/R10m/T30SYJ_20241031T105109_TCI_10m.tif`,
      title: 'True color image',
      mPerPx: 10,
      widthPx: 10_980,
      heightPx: 10_980,
    });
    expect(assets.get('B12')).toMatchObject({
      url: `${folder}/R20m/T30SYJ_20241031T105109_B12_20m.tif`,
      widthPx: 5490,
    });
    expect(assets.get('B01')).toMatchObject({
      url: `${folder}/R60m/T30SYJ_20241031T105109_B01_60m.tif`,
      widthPx: 1830,
    });
  });

  it('lists the true color file alone when its address has another form', () => {
    const visual = { href: 'https://sentinel2l2a01.blob.core.windows.net/other/TCI.tif' };
    const { assets } = recordFrom(recordedItem('sentinel2Tile30', { assets: { visual } }));
    expect([...assets.keys()]).toEqual(['visual']);
  });

  it('gives the later half of a tile a name of its own, in whatever order they are listed', () => {
    const halves = [recordedItem('fijiSouth'), recordedItem('fijiNorth')];
    for (const items of [halves, halves.toReversed()]) {
      const names = recordsFrom(items).map(({ id, tile }) => [id.slice(-15), tile]);
      expect(Object.fromEntries(names)).toEqual({
        '20261009T235634': '60KYG',
        '20261010T012908': '60KYG_20261009T222035',
      });
    }
  });

  it('two copies from one data strip keep one name', () => {
    const copy = recordedItem('fijiNorth', {
      id: 'S2B_MSIL2A_20261009T221939_R029_T60KYG_20261101T000000',
    });
    const tiles = recordsFrom([recordedItem('fijiNorth'), copy]).map(({ tile }) => tile);
    expect(tiles).toEqual(['60KYG', '60KYG']);
  });
});

describe('Landsat', () => {
  const QUALITY = 'https://landsateuwest.blob.core.windows.net/landsat-c2/scene_QA_PIXEL.TIF';
  const filesOf = (id: string) => {
    const { assets } = recordFrom(
      recordedItem('landsat', { id, assets: { qa_pixel: { href: QUALITY } } }),
    );
    return Object.fromEntries(
      Array.from(assets, ([name, { url }]) => [name, /scene_(.+)\.TIF$/.exec(url)?.[1]]),
    );
  };

  it('reads satellite, path, and row from the name of the item', () => {
    expect(recordFrom(recordedItem('landsat'))).toMatchObject({
      satellite: 'Landsat 8',
      passId: '198',
      tile: '198033',
      processedAt: '2024-11-19T09:38:21.124277Z',
      nativeM: 30,
    });
  });

  it('numbers the bands of Landsat 8 and 9 and of the satellites before them each their way', () => {
    expect(filesOf('LC09_L2SP_199033_20241029_02_T1')).toEqual({
      coastal: 'SR_B1',
      blue: 'SR_B2',
      green: 'SR_B3',
      red: 'SR_B4',
      nir08: 'SR_B5',
      swir16: 'SR_B6',
      swir22: 'SR_B7',
      qa_pixel: 'QA_PIXEL',
    });
    expect(filesOf('LE07_L2SP_199033_20030528_02_T1')).toEqual({
      blue: 'SR_B1',
      green: 'SR_B2',
      red: 'SR_B3',
      nir08: 'SR_B4',
      swir16: 'SR_B5',
      swir22: 'SR_B7',
      qa_pixel: 'QA_PIXEL',
    });
  });

  it('gives files the size of the scene, rows first in the catalog', () => {
    expect(recordFrom(recordedItem('landsat')).assets.get('red')).toMatchObject({
      heightPx: 8001,
      widthPx: 7881,
      mPerPx: 30,
    });
  });

  it('lists no files without the address of the quality band', () => {
    expect(recordFrom(recordedItem('landsat', { assets: {} })).assets.size).toBe(0);
  });

  it('drops a cloud figure of -1, which stands for not computed', () => {
    const record = recordFrom(recordedItem('landsat', { properties: { 'eo:cloud_cover': -1 } }));
    expect(record).not.toHaveProperty('cloudPercent');
  });
});

describe('Sentinel-1', () => {
  it('reads orbit, direction, and both files', () => {
    const record = recordFrom(recordedItem('sentinel1'));
    expect(record).toMatchObject({
      satellite: 'Sentinel-1A',
      relativeOrbit: 110,
      orbitDirection: 'descending',
      tile: '20241101T060207',
    });
    expect(record.assets.get('vh')).toMatchObject({
      title: 'VH: vertical transmit, horizontal receive',
      sizeBytes: 1_819_104_595,
      widthPx: 29_263,
      heightPx: 21_788,
      mPerPx: 10,
    });
  });

  it.each([
    ['VH', 'vh'],
    ['VV', 'vv'],
    ['a relative orbit', 'sat:relative_orbit'],
  ])('an item without %s is left out', (_, field) => {
    expect(recordsFrom([without('sentinel1', field)])).toEqual([]);
  });

  it('a direction in other words is not passed on', () => {
    const properties = { 'sat:orbit_state': 'geostationary' };
    expect(recordFrom(recordedItem('sentinel1', { properties }))).not.toHaveProperty(
      'orbitDirection',
    );
  });
});

describe('NAIP', () => {
  it('goes by flight year and quarter quad', () => {
    expect(recordFrom(recordedItem('naipWest'))).toMatchObject({
      passId: '2023',
      tile: '4712230_nw',
      nativeM: 0.6,
      processedAt: '2024-02-09T00:00:00Z',
    });
  });

  it('a name without the day the file was made has no processing time', () => {
    const item = recordedItem('naipWest', { id: 'ca_m_3912120_nw_10_060_20240711' });
    const record = recordFrom(item);
    expect(record.tile).toBe('3912120_nw');
    expect(record).not.toHaveProperty('processedAt');
  });

  it.each(['gsd', 'naip:year', 'image'])('an item without %s is left out', (field) => {
    expect(recordsFrom([without('naipWest', field)])).toEqual([]);
  });
});

describe('disaster releases', () => {
  it('Maxar tiles go by strip and tile, with the cloud figure of the tile', () => {
    const properties = { 'eo:cloud_cover': 40, 'tile:clouds_percent': 8 };
    expect(recordFrom(recordedItem('maxar', { properties }))).toMatchObject({
      passId: '10300101074E6F00',
      tile: 'MXRA-Z30-120020121320',
      cloudPercent: 8,
      nativeM: 0.8,
      satellite: 'WV02',
    });
  });

  it('lists image files alone, and their pixel size when the file is in UTM', () => {
    const { assets } = recordFrom(recordedItem('maxar'));
    expect([...assets]).toEqual([
      [
        'visual',
        {
          url: 'https://maxar-opendata.s3.amazonaws.com/events/Floods-Spain-Oct24/ard/30/120020121320/2024-10-31/10300101074E6F00-visual.tif',
          title: 'Visual Image',
          widthPx: 17_408,
          heightPx: 17_408,
          mPerPx: 0.30517578125,
        },
      ],
    ]);
  });

  it('names constellation and satellite for Planet, and the satellite for Vantor', () => {
    expect(recordFrom(recordedItem('planetSouth')).satellite).toBe('planetscope 25a8');
    expect(recordFrom(recordedItem('vantor')).satellite).toBe('LG01');
  });

  it('name satellite, strip, and tile without what cannot be seen', () => {
    const planet = { platform: '25a8\u202e', constellation: 'planet\u200bscope\n' };
    expect(
      recordFrom(
        recordedItem('planetSouth', { properties: { ...planet, 'pl:strip_id': '89\u{e0041}7' } }),
      ),
    ).toMatchObject({ satellite: 'planetscope 25a8', passId: '897' });
    const maxar = { catalog_id: '10300101074E6F00\u2060', 'grid:code': 'MXRA-Z30-\u200b1' };
    expect(recordFrom(recordedItem('maxar', { properties: maxar }))).toMatchObject({
      passId: '10300101074E6F00',
      tile: 'MXRA-Z30-1',
    });
  });

  it.each<RecordedItem>(['vantor', 'maxar', 'planetSouth'])(
    '%s without a picture or a pixel size is left out',
    (name) => {
      expect(recordsFrom([without(name, 'visual'), without(name, 'gsd')])).toEqual([]);
    },
  );
});

describe('uploads', () => {
  const pixelOf = (gsd: number | undefined, visual: Record<string, unknown> = {}) =>
    recordFrom(
      recordedItem('maxarCopy', {
        properties: { gsd },
        assets: {
          visual: { href: VISUAL, type: 'image/tiff', 'proj:shape': [68_118, 67_339], ...visual },
        },
      }),
    ).nativeM;

  // The box is 0.1868 degrees high. At 39.45° N a degree is 111,024 m long, so a row is 20,739 m / 68,118 = 0.3045 m.
  it.each([
    ['Mercator meters', 0.39533894066162406],
    ['degrees', 0.0000027],
    ['feet', 0.999],
    ['nothing', undefined],
  ])('with a pixel size in %s take it from the box and the rows', (_, gsd) => {
    expect(pixelOf(gsd, { 'proj:code': 'EPSG:3857' })).toBeCloseTo(0.3045, 4);
  });

  it('keep a stated size that is within a tenth of it', () => {
    expect(pixelOf(0.33)).toBe(0.33);
    expect(pixelOf(0.34)).toBeCloseTo(0.3045, 4);
  });

  it('keep the size of a file in UTM, which is in true meters', () => {
    expect(pixelOf(0.5, { 'proj:code': 'EPSG:32630' })).toBe(0.5);
    expect(pixelOf(0.5, { 'proj:code': 'EPSG:32737' })).toBe(0.5);
  });

  it('keep the stated size when the file has no shape, and are left out with neither', () => {
    expect(pixelOf(0.5, { 'proj:shape': undefined })).toBe(0.5);
    const bare = recordedItem('drone', {
      properties: { gsd: undefined },
      assets: { visual: { href: VISUAL } },
    });
    expect(recordsFrom([bare])).toEqual([]);
  });

  it('take the license of the collection when they name none', () => {
    const items = [recordedItem('drone'), without('drone', 'license')];
    const blank = recordedItem('drone', { properties: { license: ' ' } });
    expect(recordsFrom([...items, blank], 'CC-BY-SA-4.0').map(({ license }) => license)).toEqual([
      'CC-BY-4.0',
      'CC-BY-SA-4.0',
      'CC-BY-SA-4.0',
    ]);
  });

  it('carry the producer, the title, and the license on one line, without what cannot be seen', () => {
    const properties = {
      title: 'Msimbazi\nRiver\u202e Delta\u001b\u{e0041}',
      'oam:producer_name': 'OMDTZ\u2066\r\nTanzania\u{e0042}',
      license: 'CC-BY\u200b-NC-4.0\n',
    };
    const [record] = recordsFrom([recordedItem('drone', { properties })]);
    expect(record).toMatchObject({
      title: 'Msimbazi River Delta',
      producer: 'OMDTZ Tanzania',
      license: 'CC-BY-NC-4.0',
    });
  });

  it('take the license of the collection in the same form, also in place of an invisible one', () => {
    const item = recordedItem('drone', { properties: { license: '\u200b' } });
    const [record] = recordsFrom([item], ' CC-BY\u2060-4.0 ');
    expect(record?.license).toBe('CC-BY-4.0');
  });

  it('keep a title and a producer of any length whole', () => {
    const title = 'Karhusaarensolmu '.repeat(500).trim();
    const properties = { title, 'oam:producer_name': title };
    expect(recordFrom(recordedItem('drone', { properties }))).toMatchObject({
      title,
      producer: title,
    });
  });

  it('without a title or a producer that can be seen have none', () => {
    const properties = { title: '\u200b\u202e', 'oam:producer_name': '\u3164' };
    const record = recordFrom(recordedItem('drone', { properties }));
    expect(record).not.toHaveProperty('title');
    expect(record).not.toHaveProperty('producer');
  });

  it('list their files by a name and a title in the same form', () => {
    const file = { href: VISUAL, type: 'image/tiff' };
    const item = recordedItem('drone', {
      assets: { visual: file, 'original\u202e\n2': { ...file, title: 'As\u{e0041}\nuploaded' } },
    });
    const { assets } = recordFrom(item);
    expect([...assets.keys()]).toEqual(['visual', 'original 2']);
    expect(assets.get('original 2')?.title).toBe('As uploaded');
  });

  it('go by their ID as it can be shown, and are asked for by the one of the catalog', () => {
    const id = '67556e969da8040001df9950\u202e';
    expect(recordFrom(recordedItem('drone', { id }))).toMatchObject({
      id,
      passId: '67556e969da8040001df9950',
      tile: '67556e969da8040001df9950',
    });
  });

  it('carry the producer and the title without spaces around them', () => {
    const properties = { title: ' Msimbazi River Delta ', 'oam:producer_name': ' OMDTZ ' };
    expect(recordFrom(recordedItem('drone', { properties }))).toMatchObject({
      title: 'Msimbazi River Delta',
      producer: 'OMDTZ',
    });
  });
});
