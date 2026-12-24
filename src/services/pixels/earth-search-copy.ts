/**
 * @fileoverview Tells pixels that came from Earth Search apart from those of Planetary Computer, by the address of the files.
 * @module services/pixels/earth-search-copy
 */

import { assetsOf } from '@/services/pixels/crop-requests.js';
import { EARTH_SEARCH_FILE_HOSTS } from '@/services/reference/reference-tables.js';
import type {
  AreaCheck,
  CatalogRecord,
  LayerName,
  LayerStack,
  Pass,
  RenderedImage,
} from '@/services/types.js';

const HOSTS: ReadonlySet<string> = new Set(EARTH_SEARCH_FILE_HOSTS);

/** True for a record as Earth Search lists it. The crop service of Planetary Computer does not know such a record. */
export function isEarthSearchCopy({ assets }: CatalogRecord): boolean {
  const [file] = assets.values();
  return file !== undefined && isOpenFile(file.url);
}

/** Addresses of the files that hold the layers, which open without a key. */
export function filesRead(
  records: readonly CatalogRecord[],
  layers: readonly LayerName[],
): string[] {
  const names = assetsOf('sentinel-2', layers);
  return records.flatMap(({ assets }) => names.flatMap((name) => assets.get(name)?.url ?? []));
}

/**
 * The pass with `servedBy` set to the service its pixels came from. A search can find a pass on Planetary Computer whose check or picture Earth Search then supplies.
 *
 * Returns the same object when nothing changed. After a check from Earth Search, `records` are the open files that were read.
 * @param read The picture made or the values read after the check, because the switch can happen between the two.
 */
export function passAsRead(
  pass: Pass,
  check: Pick<AreaCheck, 'suppliers'>,
  read?: Pick<LayerStack, 'servedBy'> | Pick<RenderedImage, 'sourceUrls'>,
): Pass {
  if (pass.servedBy === 'earth_search' || pass.source !== 'sentinel-2') return pass;
  if (check.suppliers.some(isEarthSearchCopy)) {
    return { ...pass, servedBy: 'earth_search', records: check.suppliers };
  }
  if (!read) return pass;
  const isCopy =
    'sourceUrls' in read
      ? read.sourceUrls.some(isOpenFile)
      : 'servedBy' in read && read.servedBy === 'earth_search';
  return isCopy ? { ...pass, servedBy: 'earth_search' } : pass;
}

function isOpenFile(url: string): boolean {
  return HOSTS.has(URL.parse(url)?.host ?? '');
}
