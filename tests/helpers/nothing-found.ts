/**
 * @fileoverview A network that answers every request and finds no image and no place. The lists of disaster events are the recorded ones, because a list without events counts as one that could not be read.
 * @module tests/helpers/nothing-found
 */

import { HOT, HOT_LICENSE, PLANETARY } from './catalog.js';
import {
  documentsOf,
  MAXAR_FILES,
  PLANET_FILES,
  recordedCatalogs,
  scenesOf,
  VANTOR_FILES,
} from './disasters.js';
import { EARTH_SEARCH } from './earth-search.js';
import { type FakeNetwork, json } from './fake-network.js';
import { GEOCODER } from './geocoder.js';

/** Sets the replies of the geocoder, the catalogs, and the disaster publishers. The crop services get none, so a crop of nothing fails the test. */
export function serveNothing(network: FakeNetwork): void {
  const catalogs = recordedCatalogs();
  const none = json({ type: 'FeatureCollection', features: [], links: [] });
  const scenes = scenesOf(catalogs);
  network.on(GEOCODER, json([]));
  network.on(PLANETARY, none);
  network.on('api.impactobservatory.com/stac-aws/search', none);
  network.on(
    'noaa-eri-pds.s3.amazonaws.com/',
    () => new Response('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>'),
  );
  network.on(EARTH_SEARCH, none);
  // The disaster index lists all scenes of Planet. Every search over an area or CQL2 availability probe finds nothing.
  network.on(HOT, (request) =>
    (request.method === 'POST' ||
      request.url.searchParams.has('intersects') ||
      request.url.searchParams.get('collections') !== 'planet-opendata'
      ? none
      : scenes)(request),
  );
  network.on(HOT_LICENSE, json({ id: 'openaerialmap', license: 'CC-BY-4.0' }));
  for (const files of [VANTOR_FILES, MAXAR_FILES, PLANET_FILES]) {
    network.on(files, documentsOf(catalogs));
  }
}
