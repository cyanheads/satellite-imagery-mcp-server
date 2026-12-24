/**
 * @fileoverview Scenes whose pixels a test paints by their place in a square, so that areas can be worked out by hand. Every scene has a picture of its own, and can answer its crops with a failure.
 *
 * ```ts
 * servePainted(network, [
 *   painted('sentinel2Tile30', '2024-10-26', { paint: { B8A: (east) => (east < 40 ? 4000 : 1500) } }),
 *   painted('sentinel2Tile30', '2024-11-10', { crops: ({ format }) => format === 'jpg' && status(503) }),
 * ]);
 * ```
 * @module tests/helpers/painted-scenes
 */

import type { Bbox } from '@/services/types.js';
import { catalogOf, HOT, type Item, PLANETARY } from './catalog.js';
import { body, type FakeNetwork, type Reply } from './fake-network.js';
import { type AskedCrop, cropIn, HOT_CROPS, PLANETARY_CROPS, renderer } from './renderer.js';
import { cropsOf, type Scene, sceneOf, serveScenes } from './scenes.js';

/** 2.00 km on a side, 4.00 square kilometers: 100 by 100 cells of 20 m, or 200 by 200 of 10 m. It lies inside the ground of every scene. */
export const SQUARE: Bbox = [-0.425, 39.411, -0.401773, 39.429016];

/** The south edge of the ground, 2.58 km long and 110 m high: a check reads it on 256 by 11 cells, which keeps a call over many passes short. */
export const STRIP: Bbox = [-0.43, 39.41, -0.4, 39.411];

/** Value of a file, or its value by the place in `SQUARE`: percent of the way from its west edge to the east one, and from the north edge to the south one. `undefined` is no data. */
export type Paint =
  number | ((eastPercent: number, southPercent: number) => number | readonly number[] | undefined);

/** A scene with its paint and its troubles. */
export interface PaintedScene extends Scene {
  /** Answers a crop of this scene in place of the usual reply. */
  crops?: ((crop: AskedCrop) => Reply | false | undefined) | undefined;
  /** By the name of the file, such as `B04`. Files left out are clear ground. */
  paint?: Readonly<Record<string, Paint>> | undefined;
}

type SceneFacts = NonNullable<Parameters<typeof sceneOf>[2]>;

/** What to change on a recorded item, how to paint it, and how it fails. */
export interface PaintedFacts extends SceneFacts, Pick<PaintedScene, 'crops' | 'paint'> {
  /** Outline the catalog states, when it is not all of the ground. */
  outline?: Bbox;
}

/** Undated ground below every scene. What a test leaves out is flat and never held water. */
export interface Undated {
  /** Answers a crop of an undated layer in place of the usual reply. `isRecord` and `isElevation` tell them apart. */
  crops?: PaintedScene['crops'];
  /** Elevation in meters. */
  elevation?: Paint;
  /** Percent of the observations with water. 255 is no figure. */
  occurrence?: Paint;
  /** The layers with a tile here. Both when left out. */
  tiles?: readonly ('elevation' | 'record')[];
  /** Codes of the transitions layer. 1 is permanent water. */
  transitions?: Paint;
  /** Months a year that hold water. */
  waterMonths?: Paint;
}

/** Clear ground in every kind of file. 21824 is the value the USGS lists for it. */
const CLEAR = new Map<string, number>([
  ['SCL', 4],
  ['qa_pixel', 21_824],
  ['vv', 0.1],
  ['vh', 0.1],
]);
const OTHER_VALUE = 3000;

/** A tile of the surface water record, by its ID and box. */
export const recordTile = (id: string, bbox: Bbox): Item => ({
  id,
  collection: 'jrc-gsw',
  bbox: [...bbox],
  properties: { start_datetime: '1984-03-01T00:00:00Z', end_datetime: '2020-12-31T11:59:59Z' },
});

/** A tile of the elevation data, by its ID and box. */
export const elevationTile = (id: string, bbox: Bbox): Item => ({
  id,
  collection: 'cop-dem-glo-30',
  bbox: [...bbox],
  properties: { datetime: '2021-04-22T00:00:00Z' },
});

/** The tiles of both layers below `SQUARE`. */
export const UNDATED_TILES = {
  record: recordTile('10W_40Nv1_3_2020', [-10, 30, 0, 40]),
  elevation: elevationTile('Copernicus_DSM_COG_10_N39_00_W001_00_DEM', [-1, 39, 0, 40]),
} as const;

/** True for a crop of the long record of an open water measurement. */
export const isRecord = ({ assets }: AskedCrop) => assets.includes('occurrence');
/** True for a crop of the elevation. */
export const isElevation = ({ assets }: AskedCrop) => assets.includes('data');

/** A recorded item moved to another day, with paint. */
export function painted(
  name: Parameters<typeof sceneOf>[0],
  day: string,
  { crops, outline, paint, ...facts }: PaintedFacts = {},
): PaintedScene {
  const scene = sceneOf(name, day, facts);
  const item = outline ? { ...scene.item, bbox: [...outline] } : scene.item;
  return { ...scene, item, crops, paint };
}

/** The bytes a scene sends for its picture. They pass for a JPEG file and hold its item ID. */
export function pictureOf({ item }: Scene): Uint8Array {
  return Uint8Array.of(0xff, 0xd8, ...new TextEncoder().encode(item.id), 0xff, 0xd9);
}

/** Serves scenes from their catalogs and crop services, and the undated layers beside them. */
export function servePainted(
  network: FakeNetwork,
  scenes: readonly PaintedScene[],
  undated: Undated = {},
): void {
  serveScenes(network, scenes);
  const { tiles = ['record', 'elevation'] } = undated;
  const items = [
    ...scenes.map(({ item }) => item),
    ...tiles.map((layer): Item => UNDATED_TILES[layer]),
  ];
  network.on(PLANETARY, catalogOf(items));
  network.on(HOT, catalogOf(items));
  network.on(PLANETARY_CROPS, paintedCrops(scenes, undated));
  network.on(HOT_CROPS, paintedCrops(scenes, undated));
}

/** The crops of painted scenes and of the undated layers. */
export function paintedCrops(scenes: readonly PaintedScene[], undated: Undated = {}): Reply {
  const byId = new Map(scenes.map((scene) => [scene.item.id, scene]));
  const { elevation = 0, occurrence = 0, transitions = 0, waterMonths = 0 } = undated;
  const undatedPaint = new Map([
    ['data', elevation],
    ['occurrence', occurrence],
    ['seasonality', waterMonths],
    ['transitions', transitions],
  ]);
  const [west, south, east, north] = SQUARE;
  const plain = cropsOf(scenes);
  const brush = renderer(({ asset, item }, longitude, latitude) => {
    const paint =
      undatedPaint.get(asset) ?? byId.get(item)?.paint?.[asset] ?? CLEAR.get(asset) ?? OTHER_VALUE;
    if (typeof paint === 'number') return paint;
    return paint(
      (100 * (longitude - west)) / (east - west),
      (100 * (north - latitude)) / (north - south),
    );
  });
  return (request) => {
    const crop = cropIn(request);
    const scene = crop.items.map((id) => byId.get(id)).find((found) => found !== undefined);
    const isUndated = crop.assets.some((asset) => undatedPaint.has(asset));
    const own = isUndated ? undated.crops?.(crop) : scene?.crops?.(crop);
    if (own) return own(request);
    if (scene && crop.format === 'jpg') return body(pictureOf(scene))(request);
    const isPainted = crop.assets.some((asset) => scene?.paint?.[asset] !== undefined);
    return (!scene || isPainted ? brush : plain)(request);
  };
}
