/**
 * @fileoverview Items recorded from Earth Search, and a reply that searches a list of items by collection and time.
 * @module tests/helpers/earth-search
 */

import recorded from '../fixtures/earth-search/items.json' with { type: 'json' };
import type { Item } from './catalog.js';
import { json, type Reply } from './fake-network.js';

/** Address of the catalog, for `FakeNetwork.on`. */
export const EARTH_SEARCH = 'earth-search.aws.element84.com/v1/search';
/** Hosts of its open files, each with every path. */
export const FIRST_FILES = 'e84-earth-search-sentinel-data.s3.us-west-2.amazonaws.com/*';
export const SECOND_FILES = 'sentinel-cogs.s3.us-west-2.amazonaws.com/*';

/** Recorded items by what is particular about them. They come without their outline, and the box stands for it. */
export type EarthItem = keyof typeof recorded;

/** A recorded item. `properties` are changed one by one, and the others are replaced. */
export function earthItem(name: EarthItem, changes: Partial<Item> = {}): Item {
  const copy: Item = structuredClone(recorded[name]);
  return { ...copy, ...changes, properties: { ...copy.properties, ...changes.properties } };
}

/** Answers a search with the items of the collection and the days asked for, newest first. */
export function earthSearchOf(...items: Item[]): Reply {
  return (request) => {
    const { collections, datetime } = request.json as { collections: string[]; datetime: string };
    const [from = '', to = ''] = datetime.split('/');
    const timeOf = ({ properties }: Item) => String(properties.datetime);
    const features = items
      .filter(({ collection }) => collections.includes(collection))
      .filter((item) => (from === '..' || timeOf(item) >= from) && timeOf(item) <= to)
      .sort((a, b) => (timeOf(a) < timeOf(b) ? 1 : -1));
    // The catalog sends a link to a next page with the last one too.
    return json({ features, links: [{ rel: 'next', body: { next: 'more' } }] })(request);
  };
}
