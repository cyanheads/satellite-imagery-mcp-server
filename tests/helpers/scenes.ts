/**
 * @fileoverview Answers a search and the crops of what it found from one list of made-up scenes over Paiporta, Spain.
 *
 * ```ts
 * serveScenes(network, [
 *   sceneOf('sentinel2Tile30', '2026-12-01', { cloud: 25 }),
 *   sceneOf('landsat', '2026-12-03', { covers: 50 }),
 * ]);
 * ```
 * @module tests/helpers/scenes
 */

import type { Bbox } from '@/services/types.js';
import {
  catalogOf,
  HOT,
  HOT_LICENSE,
  type Item,
  PLANETARY,
  type RecordedItem,
  recordedItem,
} from './catalog.js';
import { MAXAR_FILES, MAXAR_URL, VANTOR_FILES, VANTOR_URL } from './disasters.js';
import { type FakeNetwork, json, type Reply, status } from './fake-network.js';
import { cropIn, HOT_CROPS, PLANETARY_CROPS, renderer } from './renderer.js';

/** The area to search. It is 2.6 km on a side, and a check reads it on 256 columns, so that quarters of it are exact. */
export const PAIPORTA: Bbox = [-0.43, 39.41, -0.4, 39.433];

/** One scene and what its pixels show. */
export interface Scene {
  /** Cloud over the ground it covers, in percent, from the west. */
  cloud: number;
  /** Part of the area it covers, in percent, from the west. */
  covers: number;
  item: Item;
}

/** What to change on a recorded item. */
interface SceneFacts extends Partial<Omit<Scene, 'item'>> {
  /** Replaces the ID, for sources whose IDs hold no date. */
  id?: string;
  properties?: Record<string, unknown>;
  /** The provider's cloud figure for the whole scene. */
  sceneCloud?: number;
}

/** Codes of cloud and of clear ground in the files that have them. 22280 and 21824 are values the USGS lists. */
const CODES = new Map<string, readonly [cloud: number, clear: number]>([
  ['SCL', [9, 4]],
  ['qa_pixel', [22_280, 21_824]],
]);
const GRAY = [90, 90, 90, 90];
/** Bands 6 and 1 of Planet's mask. */
const PLANET_CLOUD = [0, 0, 0, 0, 0, 1, 0, 0];
const PLANET_CLEAR = [1, 0, 0, 0, 0, 0, 0, 0];

/** A recorded item moved to another day and over the area. Every date in it moves along, so its ID and files stay true to form. */
export function sceneOf(name: RecordedItem, day: string, facts: SceneFacts = {}): Scene {
  const { cloud = 0, covers = 100, id, properties, sceneCloud } = facts;
  const recorded = recordedItem(name);
  const was = String(recorded.properties.datetime ?? recorded.properties.start_datetime);
  const text = JSON.stringify(recorded)
    .replaceAll(was.slice(0, 10).replaceAll('-', ''), day.replaceAll('-', ''))
    .replaceAll(was.slice(0, 10), day);
  const item = JSON.parse(text) as Item;
  return {
    cloud,
    covers,
    item: {
      ...item,
      ...(id !== undefined && { id }),
      bbox: [...PAIPORTA],
      geometry: undefined,
      properties: {
        ...item.properties,
        ...(sceneCloud !== undefined && { 'eo:cloud_cover': sceneCloud }),
        ...properties,
      },
    },
  };
}

/** The search of both catalogs over the scenes. */
export function searchOf(scenes: readonly Scene[]): Reply {
  return catalogOf(scenes.map(({ item }) => item));
}

/** Crops made so far, by what they show. Most scenes of a test look alike. */
const made = new Map<string, Uint8Array>();

/** The crops of the scenes. */
export function cropsOf(scenes: readonly Scene[]): Reply {
  const byId = new Map(scenes.map((scene) => [scene.item.id, scene]));
  const render = rendererOf(byId);
  return async (request) => {
    const { assets, bbox, format, height, items, parameters, width } = cropIn(request);
    const shown = items.map((id) => [byId.get(id)?.cloud, byId.get(id)?.covers]);
    const bands = [parameters.get('asset_bidx'), parameters.get('collection')];
    const key = JSON.stringify([assets, bbox, format, height, width, shown, bands]);
    const known = made.get(key);
    if (known) return new Response(known.slice());
    const answer = await render(request);
    if (answer.status !== 200) return answer;
    const file = new Uint8Array(await answer.arrayBuffer());
    made.set(key, file);
    return new Response(file.slice());
  };
}

function rendererOf(byId: ReadonlyMap<string, Scene>): Reply {
  const [west, , east] = PAIPORTA;
  return renderer(({ asset, item }, longitude) => {
    const scene = byId.get(item);
    if (!scene) return;
    const percent = (100 * (longitude - west)) / (east - west);
    if (percent >= scene.covers) return;
    const isCloud = percent < (scene.cloud * scene.covers) / 100;
    if (asset === 'udm2') return isCloud ? PLANET_CLOUD : PLANET_CLEAR;
    const codes = CODES.get(asset);
    if (codes) return codes[isCloud ? 0 : 1];
    return asset === 'vv' || asset === 'vh' ? 0.1 : GRAY;
  });
}

/** Quiet disaster catalogs with one far-away event (Vanuatu) so empty publisher searches over Paiporta make 0 HOT probes unless a test overrides them. */
function quietPublisherReply(baseUrl: string, id: string): Reply {
  const catalogUrl = `${baseUrl}/catalog.json`;
  const eventUrl = `${baseUrl}/${id}/collection.json`;
  return (request) => {
    if (request.url.href === catalogUrl) {
      return json({ id, links: [{ rel: 'child', href: eventUrl }] })(request);
    }
    if (request.url.href === eventUrl) {
      return json({
        id,
        title: id,
        license: 'CC-BY-NC-4.0',
        extent: {
          spatial: { bbox: [[168.27, -17.78, 168.37, -17.7]] },
          temporal: { interval: [['2024-12-01T00:00:00Z', '2024-12-02T00:00:00Z']] },
        },
        links: [],
      })(request);
    }
    return status(404)(request);
  };
}

/** Serves the scenes from the catalogs and crop services that hold their collections. */
export function serveScenes(network: FakeNetwork, scenes: readonly Scene[]): void {
  network.on(
    'noaa-eri-pds.s3.amazonaws.com/',
    () => new Response('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>'),
  );
  network.on(PLANETARY, searchOf(scenes));
  network.on(HOT, searchOf(scenes));
  network.on(HOT_LICENSE, json({ id: 'openaerialmap', license: 'CC-BY-4.0' }));
  network.on(PLANETARY_CROPS, cropsOf(scenes));
  network.on(HOT_CROPS, cropsOf(scenes));
  network.on(VANTOR_FILES, quietPublisherReply(VANTOR_URL, 'Quiet-Vantor-Event'));
  network.on(MAXAR_FILES, quietPublisherReply(MAXAR_URL, 'Quiet-Maxar-Event'));
}
