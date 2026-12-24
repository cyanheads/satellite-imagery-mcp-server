/**
 * @fileoverview Finds the OpenAerialMap uploads that repeat an image of a disaster release. Uploaders name the original's ID in the title, often years before or after the publisher released it here, so an upload counts as a copy only when the original is in the publisher's own collection.
 * @module services/catalog/oam-copies
 */

import type { StacItem } from '@/services/shared/stac-client.js';
import type { CatalogRecord, SceneSource } from '@/services/types.js';

/** A Maxar or Vantor catalog ID, or the start of a Planet item ID, anywhere in a text. */
const ORIGINAL_ID = /[0-9a-f]{16}|\d{8}_\d{6}_/;

/** An original image: its publisher, and the ID uploaders copy into their titles. */
export interface Original {
  readonly id: string;
  readonly publisher: SceneSource;
}

/** The text of every item that seems to name an original, by item ID. Empty when no lookup of originals is needed. */
export function namedOriginals(items: readonly StacItem[]): ReadonlyMap<string, string> {
  return new Map(
    items.flatMap(({ id, properties }): [string, string][] => {
      const text = `${properties.title ?? ''} ${properties['oam:external_id'] ?? ''}`.toLowerCase();
      return ORIGINAL_ID.test(text) ? [[id, text]] : [];
    }),
  );
}

/** The original of a release record. Maxar and Vantor uploads name the whole strip, and Planet uploads the single item. */
export function originalOf(publisher: SceneSource, record: CatalogRecord): Original {
  const id = publisher === 'planet' ? record.id : (record.passId ?? record.id);
  return { publisher, id: id.toLowerCase() };
}

/** Publisher of the original by item ID, for the items that are copies. */
export function publishersOfCopies(
  named: ReadonlyMap<string, string>,
  originals: readonly Original[],
): ReadonlyMap<string, SceneSource> {
  const distinct = [...new Map(originals.map((original) => [original.id, original])).values()];
  return new Map(
    [...named].flatMap(([itemId, text]): [string, SceneSource][] => {
      const original = distinct.find(({ id }) => text.includes(id));
      return original ? [[itemId, original.publisher]] : [];
    }),
  );
}
