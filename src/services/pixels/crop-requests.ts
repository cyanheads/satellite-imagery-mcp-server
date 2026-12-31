/**
 * @fileoverview Which crops a read takes, and their addresses. Both crop services accept and ignore names they do not know, so every parameter sent is written here.
 * @module services/pixels/crop-requests
 */

import { unwrappedEast } from '@/services/geo/box.js';
import { boxAreaKm2, boxSidesKm, type Grid } from '@/services/geo/grid.js';
import { channelLimits, layersOfView } from '@/services/pixels/view-painting.js';
import {
  API_URLS,
  LAYER_ASSETS,
  NAIP_VIEW_BANDS,
  RADAR_NO_DATA,
  SOURCES,
  VIEW_CHANNELS,
} from '@/services/reference/reference-tables.js';
import type {
  Bbox,
  CatalogRecord,
  LayerName,
  ResolvedArea,
  SceneSource,
  View,
} from '@/services/types.js';

/** A block of whole cells of a grid. */
export interface GridWindow {
  /** Ground the block covers. Its edges lie on edges of cells, and it never crosses the 180° meridian. */
  readonly bbox: Bbox;
  /** First column, counted from 0. */
  readonly column: number;
  readonly height: number;
  /** First row, counted from 0. */
  readonly row: number;
  readonly width: number;
}

/** One crop of a read. */
export interface PlannedCrop {
  /** Place in the merge order, from 0. */
  readonly rank: number;
  readonly record: CatalogRecord;
  readonly window: GridWindow;
}

/** Form and content of a crop. */
export interface CropContent {
  readonly format: 'jpg' | 'npy';
  readonly layers: readonly LayerName[];
  readonly source: SceneSource;
  /** Set when the crop is or becomes a picture, which is read smoothed. Measured values are sensor values. */
  readonly view?: Exclude<View, 'temperature'> | undefined;
}

/** The ground of a grid as an area without a name, for searches that take one. */
export function areaOfGrid({ bbox, parts }: Grid): ResolvedArea {
  return {
    ...boxSidesKm(bbox),
    areaKm2: boxAreaKm2(bbox),
    bbox,
    label: '',
    otherMatches: [],
    parts: parts.map((part) => part.bbox),
    resolvedFrom: 'bbox',
  };
}

/** Blocks of a grid that a box touches, one for each part of the grid. */
export function windowsOver(grid: Grid, [west, south, right, north]: Bbox): GridWindow[] {
  const east = unwrappedEast(west, right);
  const [, gridSouth, , gridNorth] = grid.bbox;
  const rowStep = (gridNorth - gridSouth) / grid.height;
  const [row, rowEnd] = cellsBetween(
    (gridNorth - north) / rowStep,
    (gridNorth - south) / rowStep,
    grid.height,
  );
  if (rowEnd <= row) return [];
  return grid.parts.flatMap(({ bbox: [partWest, , partEast], column, width }) => {
    const step = (partEast - partWest) / width;
    // A box that runs past 180 meets the part beyond the meridian one turn of the globe away.
    return [-360, 0, 360].flatMap((turn): GridWindow[] => {
      const [first, end] = cellsBetween(
        (west + turn - partWest) / step,
        (east + turn - partWest) / step,
        width,
      );
      if (end <= first) return [];
      return [
        {
          column: column + first,
          row,
          width: end - first,
          height: rowEnd - row,
          bbox: [
            partWest + first * step,
            rowEnd === grid.height ? gridSouth : gridNorth - rowEnd * rowStep,
            end === width ? partEast : partWest + end * step,
            gridNorth - row * rowStep,
          ],
        },
      ];
    });
  });
}

/** The parts of a grid as blocks. */
export function wholeWindows({ height, parts }: Grid): GridWindow[] {
  return parts.map(({ bbox, column, width }) => ({ bbox, column, width, height, row: 0 }));
}

/** Each item supplies only the windows it touches, in merge order. HOT collection requests can refuse even public items. */
export function planCrops(records: readonly CatalogRecord[], grid: Grid): PlannedCrop[] {
  return records.flatMap((record, rank) =>
    windowsOver(grid, record.bbox).map((window) => ({ rank, window, record })),
  );
}

/** A block cut into blocks of at most `maxPx` on each side. */
export function blocksWithin(window: GridWindow, maxPx: number): GridWindow[] {
  if (Math.max(window.width, window.height) <= maxPx) return [window];
  return halvesOf(window).flatMap((half) => blocksWithin(half, maxPx));
}

/** Address of a crop. It needs no key, so it can be shown to a user as it is. */
export function cropUrl(
  { record, window }: Pick<PlannedCrop, 'record' | 'window'>,
  grid: Grid,
  content: CropContent,
): string {
  const { format, source } = content;
  const { catalog, collection } = SOURCES[source];
  const crop = `${boxPath(window)}.${format}`;
  const reproject = smoothing(grid, content);
  if (catalog === 'hot_openaerialmap') {
    return withQuery(
      `${API_URLS.hotRaster}/collections/${collection}/items/${encodeURIComponent(record.id)}/bbox/${crop}`,
      [
        ...assetsOf(source, content.layers).map((asset): Parameter => ['assets', asset]),
        ...reproject,
      ],
    );
  }
  return withQuery(`${API_URLS.planetaryComputerData}/item/bbox/${crop}`, [
    ['collection', collection],
    ['item', record.id],
    ...bandParameters(record, content),
    ['nodata', String(source === 'sentinel-1' ? RADAR_NO_DATA : 0)],
    ...reproject,
  ]);
}

/** Address of a crop of a collection that carries no pass, as values. */
export function staticCropUrl(
  item: { readonly collection: string; readonly id: string },
  window: GridWindow,
  assets: readonly string[],
  { nodata, reproject }: { readonly nodata?: number; readonly reproject?: 'bilinear' },
): string {
  return withQuery(`${API_URLS.planetaryComputerData}/item/bbox/${boxPath(window)}.npy`, [
    ['collection', item.collection],
    ['item', item.id],
    ...assets.map((asset): Parameter => ['assets', asset]),
    ...(nodata === undefined ? [] : [['nodata', String(nodata)] satisfies Parameter]),
    ...(reproject ? [['reproject', reproject] satisfies Parameter] : []),
  ]);
}

/** Files that hold the layers, each once. Two roles can share a file. */
export function assetsOf(source: SceneSource, layers: readonly LayerName[]): string[] {
  return [...new Set(layers.map((layer) => assetOf(source, layer)))];
}

/** File that plays a role in a source. A role the source lacks is a mistake in this code: tools check the view and the method first. */
export function assetOf(source: SceneSource, layer: LayerName): string {
  const asset = LAYER_ASSETS[source][layer];
  if (!asset) throw new Error(`${source} has no ${layer} layer.`);
  return asset;
}

type Parameter = [name: string, value: string];

/** Bands of one Planetary Computer item, and for a picture the values shown as black and white. */
function bandParameters(
  record: CatalogRecord,
  { format, layers, source, view }: CropContent,
): Parameter[] {
  const isPicture = format === 'jpg' && view !== undefined;
  const isReady = layers[0] === 'visual';
  const rescale =
    isPicture && !isReady
      ? VIEW_CHANNELS[view].map(
          (channel): Parameter => [
            'rescale',
            channelLimits(source, channel, record.offset).join(','),
          ],
        )
      : [];
  if (isPicture && view === 'radar') {
    const [band] = assetsOf(source, layersOfView(source, view));
    return [['expression', `10*log10(${band})`], ['asset_as_band', 'true'], ...rescale];
  }
  const assets = assetsOf(source, layers);
  const bands = source === 'naip' && NAIP_VIEW_BANDS[view === 'infrared' ? view : 'natural'];
  return [
    ...assets.map((asset): Parameter => ['assets', asset]),
    ...(bands ? [['asset_bidx', `${assets[0]}|${bands.join(',')}`] satisfies Parameter] : []),
    ...rescale,
  ];
}

/** How values are taken from the file. Without a word the service takes the nearest pixel. */
function smoothing(grid: Grid, { source, view }: CropContent): Parameter[] {
  if (source === 'sentinel-1' && grid.pixelM > SOURCES[source].pixelM[0]) {
    return [['reproject', 'average']];
  }
  return view ? [['reproject', 'bilinear']] : [];
}

/** A block of two cells or more, cut across its longer side on an edge between cells. */
function halvesOf(window: GridWindow): GridWindow[] {
  const { bbox, column, height, row, width } = window;
  const [west, south, east, north] = bbox;
  if (height >= width) {
    const rows = height >> 1;
    const cut = north - (rows * (north - south)) / height;
    return [
      { ...window, height: rows, bbox: [west, cut, east, north] },
      { ...window, row: row + rows, height: height - rows, bbox: [west, south, east, cut] },
    ];
  }
  const columns = width >> 1;
  const cut = west + (columns * (east - west)) / width;
  return [
    { ...window, width: columns, bbox: [west, south, cut, north] },
    {
      ...window,
      column: column + columns,
      width: width - columns,
      bbox: [cut, south, east, north],
    },
  ];
}

/** First cell touched and the one after the last, held inside the grid. */
function cellsBetween(from: number, to: number, cells: number): [first: number, end: number] {
  const hold = (cell: number) => Math.min(cells, Math.max(0, cell));
  return [hold(Math.floor(from)), hold(Math.ceil(to))];
}

function boxPath({ bbox, height, width }: GridWindow): string {
  return `${bbox.map(degrees).join(',')}/${width}x${height}`;
}

/** Nine decimals, a tenth of a millimeter, without zeros at the end and never with an exponent. */
function degrees(value: number): string {
  return value.toFixed(9).replace(/\.?0+$/, '');
}

function withQuery(address: string, parameters: readonly Parameter[]): string {
  return `${address}?${new URLSearchParams(parameters.map(([name, value]) => [name, value]))}`;
}
