/**
 * @fileoverview Turns Earth Search items into the records the main catalog gives for the same tiles, so that both group into the same passes under the same scene IDs.
 * @module services/earth-search/earth-search-records
 */

import { recordsOf, sentinel2Files, stripOf } from '@/services/catalog/catalog-records.js';
import type { EarthSearchItem } from '@/services/earth-search/earth-search-items.js';
import {
  EARTH_SEARCH_COLLECTIONS,
  EARTH_SEARCH_FILE_HOSTS,
  SOURCES,
} from '@/services/reference/reference-tables.js';
import { isoFromStamp } from '@/services/shared/time.js';
import type { CatalogAsset, CatalogRecord } from '@/services/types.js';

/** Product name, such as S2A_MSIL2A_20241026T105131_N0511_R051_T30SYJ_20241026T150453.SAFE. */
const PRODUCT = /^(S2[A-Z]_MSIL2A_(\d{8}T\d{6}))_N\d{4}(_R\d{3}_(T\w{5})_(\d{8}T\d{6}))/;

/** The collection whose files hold the values of the product unchanged. */
const [AS_PUBLISHED] = EARTH_SEARCH_COLLECTIONS;
/** Processing time from which the files of the other collection hold values less the offset, as their pixels show against the first collection and Planetary Computer. */
const CORRECTED_FROM = '20220227T190000';

/** What a record takes from its Earth Search item alone. */
interface Origin {
  readonly folder: string;
  readonly item: EarthSearchItem;
}

/**
 * Records of the items whose files are open, one per product.
 *
 * The older collection lists some tiles, above all along the 180° meridian, whose files lie in a bucket that takes an account. They are left out, so that an open copy of the same tile is used.
 * @param answers Items of each collection, in the order of `EARTH_SEARCH_COLLECTIONS`. A collection adds only the tiles that none before it holds: the first keeps the stored values as published, and the second holds the same products.
 */
export function recordsFrom(answers: readonly (readonly EarthSearchItem[])[]): CatalogRecord[] {
  const origins = new Map<string, Origin>();
  const held = new Set<string>();
  for (const items of answers) {
    const added: string[] = [];
    for (const item of items) {
      const [, run, , rest, tile] = PRODUCT.exec(item.properties['s2:product_uri']) ?? [];
      const folder = openFolder(item.assets.visual.href);
      if (!run || !rest || !folder) continue;
      const strip = stripOf(item.properties['s2:datastrip_id']);
      const piece = `${run} ${tile} ${strip}`;
      const name = `${run}${rest}`;
      if (held.has(piece) || origins.has(name)) continue;
      origins.set(name, { folder, item });
      added.push(piece);
    }
    for (const piece of added) held.add(piece);
  }

  const listed = recordsOf(Array.from(origins, ([name, { item }]) => asMainCatalog(name, item)));
  return listed.flatMap((record) => {
    const origin = origins.get(record.id);
    return origin ? withOrigin(record, origin) : [];
  });
}

/** The record under the name that Earth Search has for it. It stands outside `recordsFrom`, because the getter keeps all that is in reach where it is written, and a record can be kept long after its search. */
function withOrigin(record: CatalogRecord, { folder, item }: Origin): CatalogRecord {
  return {
    ...record,
    id: item.id,
    collection: item.collection,
    offset: offsetOf(item),
    // Worked out when read, because a search holds far more records than are ever opened.
    get assets() {
      return filesIn(folder);
    },
  };
}

/** The item as the main catalog would list it: named after the product without its baseline, and dated by the start of the sensing run. */
function asMainCatalog(name: string, { bbox, geometry, properties }: EarthSearchItem) {
  const start = PRODUCT.exec(properties['s2:product_uri'])?.[2] ?? '';
  return {
    id: name,
    collection: SOURCES['sentinel-2'].collection,
    bbox,
    geometry,
    properties: {
      datetime: isoFromStamp(start),
      'eo:cloud_cover': properties['eo:cloud_cover'],
      's2:datastrip_id': properties['s2:datastrip_id'],
      's2:processing_baseline': properties['s2:processing_baseline'],
    },
  };
}

/**
 * Value to subtract from every stored band.
 * Items of the second collection state the offset of the product, but their files hold corrected values: where the flag is set, and also where it says no, unless the product was processed before the correction began.
 */
function offsetOf({ assets, collection, properties }: EarthSearchItem): number {
  const [{ offset, scale }] = assets.red['raster:bands'];
  const processed = PRODUCT.exec(properties['s2:product_uri'])?.[5] ?? '';
  const isCorrected =
    collection !== AS_PUBLISHED &&
    (properties['earthsearch:boa_offset_applied'] === true || processed >= CORRECTED_FROM);
  return isCorrected || offset === 0 ? 0 : Math.round(-offset / scale);
}

/** Address of the folder that holds a tile's files. `undefined` when they are not on one of the open hosts. */
function openFolder(visual: string): string | undefined {
  const host = URL.parse(visual)?.host;
  if (!EARTH_SEARCH_FILE_HOSTS.some((open) => open === host)) return;
  return /^(.+\/)TCI\.tif$/.exec(visual)?.[1];
}

/** Every file of a tile lies in one folder. A band has its own name there, and the true color image is `TCI`. */
function filesIn(folder: string): ReadonlyMap<string, CatalogAsset> {
  return sentinel2Files((asset) => `${folder}${asset === 'visual' ? 'TCI' : asset}.tif`);
}
