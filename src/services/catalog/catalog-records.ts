/**
 * @fileoverview Turns catalog items into records: what each source is asked for, and how its items are read. An item that can't be dated, sized, or shown is left out.
 * @module services/catalog/catalog-records
 */

import { boxOf, outlineOf } from '@/services/geo/footprint.js';
import { boxSidesKm } from '@/services/geo/grid.js';
import { LAYER_ASSETS, SENTINEL_2_OFFSET, SOURCES } from '@/services/reference/reference-tables.js';
import type { StacAsset, StacItem } from '@/services/shared/stac-client.js';
import { cleanLine } from '@/services/shared/text.js';
import { dayFromStamp, isoFromStamp } from '@/services/shared/time.js';
import type { Bbox, CatalogAsset, CatalogRecord, SceneSource } from '@/services/types.js';

/** What HOT is asked for. Files come whole, because publishers name them freely. */
const HOT_FIELDS = [
  'properties.datetime',
  'properties.start_datetime',
  'properties.end_datetime',
  'properties.title',
  'properties.gsd',
  'properties.license',
  'properties.platform',
  'properties.constellation',
  'properties.catalog_id',
  'properties.eo:cloud_cover',
  'properties.grid:code',
  'properties.oam:external_id',
  'properties.oam:producer_name',
  'properties.pl:strip_id',
  'properties.proj:code',
  'properties.tile:clouds_percent',
  'assets',
];

/** Fields to ask for, by source. Reflectance file addresses follow from the visual or pixel QA file. */
export const SOURCE_FIELDS: Readonly<Record<SceneSource, readonly string[]>> = {
  'sentinel-2': [
    'properties.datetime',
    'properties.eo:cloud_cover',
    'properties.s2:datastrip_id',
    'properties.s2:processing_baseline',
    'assets.visual.href',
  ],
  landsat: [
    'properties.created',
    'properties.datetime',
    'properties.eo:cloud_cover',
    'properties.proj:shape',
    'assets.qa_pixel.href',
    'assets.lwir11.href',
    'assets.lwir.href',
    'assets.qa.href',
  ],
  'sentinel-1': [
    'properties.datetime',
    'properties.proj:shape',
    'properties.s1:processing_datetime',
    'properties.sat:orbit_state',
    'properties.sat:relative_orbit',
    ...['vv', 'vh'].flatMap((band) => [
      `assets.${band}.href`,
      `assets.${band}.title`,
      `assets.${band}.file:size`,
    ]),
  ],
  naip: [
    'properties.datetime',
    'properties.gsd',
    'properties.naip:year',
    'properties.proj:shape',
    'assets.image.href',
    'assets.image.title',
  ],
  vantor: HOT_FIELDS,
  maxar: HOT_FIELDS,
  planet: HOT_FIELDS,
  noaa: [],
  openaerialmap: HOT_FIELDS,
};

const SOURCE_BY_COLLECTION: ReadonlyMap<string, SceneSource> = new Map(
  Object.entries(SOURCES).map(([source, { collection }]) => [collection, source as SceneSource]),
);

const SENTINEL_2_ITEM = /^S(2[A-Z])_MSIL2A_(\d{8}T\d{6})_R(\d{3})_T(\w{5})_(\d{8}T\d{6})$/;
const SENTINEL_1_ITEM = /^S(1[A-Z])_\w{2}_GRD\w_\w{4}_(\d{8}T\d{6})_/;
const LANDSAT_ITEM = /^L[A-Z](\d{2})_L2S[PR]_(\d{3})(\d{3})_/;
/** The quarter quad of a NAIP photograph, and the day its file was made when the name carries one. */
const NAIP_ITEM = /_m_(\d{7}_[ns][ew])_\d+_[\w.]+?_\d{8}(?:_(\d{8}))?$/;

/** Side of a Sentinel-2 tile in meters. */
const SENTINEL_2_TILE_M = 109_800;

/** Files of a Sentinel-2 tile: title and ground size of a pixel in meters. */
const SENTINEL_2_FILES: readonly (readonly [asset: string, title: string, mPerPx: number])[] = [
  ['visual', 'True color image', 10],
  ['B01', 'Band 1 - Coastal aerosol', 60],
  ['B02', 'Band 2 - Blue', 10],
  ['B03', 'Band 3 - Green', 10],
  ['B04', 'Band 4 - Red', 10],
  ['B05', 'Band 5 - Vegetation red edge 1', 20],
  ['B06', 'Band 6 - Vegetation red edge 2', 20],
  ['B07', 'Band 7 - Vegetation red edge 3', 20],
  ['B08', 'Band 8 - NIR', 10],
  ['B8A', 'Band 8A - Vegetation red edge 4', 20],
  ['B09', 'Band 9 - Water vapor', 60],
  ['B11', 'Band 11 - SWIR (1.6)', 20],
  ['B12', 'Band 12 - SWIR (2.2)', 20],
  ['SCL', 'Scene classification map', 20],
];

/** Files of a Landsat scene, with the band number in the file name of Landsat 4, 5, and 7 and of Landsat 8 and 9. */
const LANDSAT_FILES: readonly (readonly [
  asset: string,
  title: string,
  bandTo7: number | undefined,
  bandFrom8: number,
])[] = [
  ['coastal', 'Coastal/Aerosol Band', undefined, 1],
  ['blue', 'Blue Band', 1, 2],
  ['green', 'Green Band', 2, 3],
  ['red', 'Red Band', 3, 4],
  ['nir08', 'Near Infrared Band 0.8', 4, 5],
  ['swir16', 'Short-wave Infrared Band 1.6', 5, 6],
  ['swir22', 'Short-wave Infrared Band 2.2', 7, 7],
];

/** What every record has, whatever its source. */
type Common = Pick<
  CatalogRecord,
  'bbox' | 'collection' | 'footprint' | 'id' | 'takenAt' | 'takenUntil'
>;

/**
 * Records of the items that can be used, in the order given.
 * @param collectionLicense License of OpenAerialMap items that name none.
 */
export function recordsOf(items: readonly StacItem[], collectionLicense?: string): CatalogRecord[] {
  const strips = new Map<string, string>();
  const records = items.flatMap((item) => {
    const record = recordOf(item, collectionLicense);
    const strip = stripOf(item.properties['s2:datastrip_id']);
    if (record && strip) strips.set(record.id, strip);
    return record ?? [];
  });
  return tellHalvesApart(records, strips);
}

/** Time of the data strip that a Sentinel-2 item was cut from, such as 20241026T105131. */
export function stripOf(datastripId: string | undefined): string | undefined {
  return /_S(\d{8}T\d{6})_/.exec(datastripId ?? '')?.[1];
}

/** Files of a Sentinel-2 tile by asset name, for those `urlOf` has an address for. */
export function sentinel2Files(
  urlOf: (asset: string, mPerPx: number) => string | undefined,
): ReadonlyMap<string, CatalogAsset> {
  return new Map(
    SENTINEL_2_FILES.flatMap(([asset, title, mPerPx]): [string, CatalogAsset][] => {
      const url = urlOf(asset, mPerPx);
      const side = SENTINEL_2_TILE_M / mPerPx;
      return url ? [[asset, { url, title, mPerPx, widthPx: side, heightPx: side }]] : [];
    }),
  );
}

/**
 * Gives the later half of a Sentinel-2 tile a name of its own.
 * Where the satellite changed ground stations over a tile, the tile comes as two items with different ground, each from its own data strip. Under one name they would pass for copies.
 */
function tellHalvesApart(
  records: CatalogRecord[],
  strips: ReadonlyMap<string, string>,
): CatalogRecord[] {
  const nameOf = ({ satellite, sensingStart, tile }: CatalogRecord) =>
    `${satellite} ${sensingStart} ${tile}`;
  const firstStrips = new Map<string, string>();
  for (const record of records) {
    const strip = strips.get(record.id);
    const first = firstStrips.get(nameOf(record));
    if (strip && (!first || strip < first)) firstStrips.set(nameOf(record), strip);
  }
  return records.map((record) => {
    const strip = strips.get(record.id);
    const isLater = strip !== undefined && strip !== firstStrips.get(nameOf(record));
    return isLater ? { ...record, tile: `${record.tile}_${strip}` } : record;
  });
}

function recordOf(
  item: StacItem,
  collectionLicense: string | undefined,
): CatalogRecord | undefined {
  const source = SOURCE_BY_COLLECTION.get(item.collection);
  const common = commonOf(item);
  if (!source || !common) return;
  switch (source) {
    case 'sentinel-2':
      return sentinel2Record(item, common);
    case 'landsat':
      return landsatRecord(item, common);
    case 'sentinel-1':
      return sentinel1Record(item, common);
    case 'naip':
      return naipRecord(item, common);
    case 'noaa':
      return; // Flights are indexed from NOAA's own bucket, never STAC.
    default:
      return releaseRecord(item, common, source, collectionLicense);
  }
}

function commonOf({ bbox, collection, geometry, id, properties }: StacItem): Common | undefined {
  const { datetime, end_datetime, start_datetime } = properties;
  const takenAt = utcTime(datetime) ?? utcTime(start_datetime) ?? utcTime(end_datetime);
  const footprint = outlineOf({ bbox, geometry });
  if (!takenAt || !footprint) return;
  const end = datetime ? undefined : utcTime(end_datetime);
  return {
    id,
    collection,
    footprint,
    bbox: boxOf(footprint, bbox),
    takenAt,
    ...(end && Date.parse(end) > Date.parse(takenAt) && { takenUntil: end }),
  };
}

function sentinel2Record(
  { assets, id, properties }: StacItem,
  common: Common,
): CatalogRecord | undefined {
  // The name holds what identifies the pass. Some items lack the property for the tile.
  const [, satellite, sensingStart, orbit, tile, processed] = SENTINEL_2_ITEM.exec(id) ?? [];
  const baseline = Number(properties['s2:processing_baseline']);
  if (!sensingStart || !tile || !processed || Number.isNaN(baseline)) return;
  const processedAt = utcTime(isoFromStamp(processed));
  const visual = assets?.visual?.href;
  return {
    ...common,
    ...cloudOf(properties['eo:cloud_cover']),
    satellite: `Sentinel-${satellite}`,
    sensingStart,
    relativeOrbit: Number(orbit),
    tile,
    nativeM: SOURCES['sentinel-2'].pixelM[0],
    offset: baseline >= Number(SENTINEL_2_OFFSET.fromBaseline) ? SENTINEL_2_OFFSET.value : 0,
    ...(processedAt && { processedAt }),
    // Worked out when read, for the file list alone.
    get assets() {
      return filesBeside(visual);
    },
  };
}

function landsatRecord(
  { assets, id, properties }: StacItem,
  common: Common,
): CatalogRecord | undefined {
  const [, satellite, path, row] = LANDSAT_ITEM.exec(id) ?? [];
  if (!path || !row) return;
  const processedAt = utcTime(properties.created);
  const quality = assets?.qa_pixel?.href;
  const thermalAsset = Number(satellite) < 8 ? 'lwir' : 'lwir11';
  const thermal = id.includes('_L2SP_') && assets?.[thermalAsset]?.href;
  const uncertainty = id.includes('_L2SP_') && assets?.qa?.href;
  const shape = properties['proj:shape'];
  return {
    ...common,
    ...cloudOf(properties['eo:cloud_cover']),
    satellite: `Landsat ${Number(satellite)}`,
    passId: path,
    tile: `${path}${row}`,
    nativeM: SOURCES.landsat.pixelM[0],
    ...(thermal && quality && { thermalAsset }),
    ...(processedAt && { processedAt }),
    get assets() {
      const files = landsatFiles(quality, Number(satellite), shape);
      const facts = { mPerPx: SOURCES.landsat.pixelM[0], ...sizeOf(shape) };
      if (thermal)
        files.set(thermalAsset, { url: thermal, title: 'Surface temperature', ...facts });
      if (uncertainty)
        files.set('qa', { url: uncertainty, title: 'Surface temperature uncertainty', ...facts });
      return files;
    },
  };
}

function sentinel1Record(
  { assets, id, properties }: StacItem,
  common: Common,
): CatalogRecord | undefined {
  const [, satellite, start] = SENTINEL_1_ITEM.exec(id) ?? [];
  const relativeOrbit = properties['sat:relative_orbit'];
  const direction = properties['sat:orbit_state'];
  const { vh, vv } = assets ?? {};
  // Items with one polarization, or with the horizontal pair, serve neither the view nor the method.
  if (!start || relativeOrbit === undefined || !vh?.href || !vv?.href) return;
  const processedAt = utcTime(properties['s1:processing_datetime']);
  const nativeM = SOURCES['sentinel-1'].pixelM[0];
  const facts = { ...sizeOf(properties['proj:shape']), mPerPx: nativeM };
  return {
    ...common,
    satellite: `Sentinel-${satellite}`,
    relativeOrbit,
    ...((direction === 'ascending' || direction === 'descending') && { orbitDirection: direction }),
    tile: start,
    nativeM,
    ...(processedAt && { processedAt }),
    assets: new Map([
      ['vv', { ...fileOf(vv, vv.href), ...facts }],
      ['vh', { ...fileOf(vh, vh.href), ...facts }],
    ]),
  };
}

function naipRecord(
  { assets, id, properties }: StacItem,
  common: Common,
): CatalogRecord | undefined {
  const { gsd, 'naip:year': year } = properties;
  const asset = LAYER_ASSETS.naip.visual ?? '';
  const image = assets?.[asset];
  if (!gsd || year === undefined || !image?.href) return;
  const [, quarterQuad = id, made] = NAIP_ITEM.exec(id) ?? [];
  const processedAt = made && utcTime(`${dayFromStamp(made)}T00:00:00Z`);
  return {
    ...common,
    passId: String(year),
    tile: quarterQuad,
    nativeM: gsd,
    ...(processedAt && { processedAt }),
    assets: new Map([
      [asset, { ...fileOf(image, image.href), ...sizeOf(properties['proj:shape']), mPerPx: gsd }],
    ]),
  };
}

function releaseRecord(
  { assets, id, properties }: StacItem,
  common: Common,
  source: 'vantor' | 'maxar' | 'planet' | 'openaerialmap',
  collectionLicense: string | undefined,
): CatalogRecord | undefined {
  const visual = assets?.visual;
  const nativeM =
    source === 'openaerialmap' ? groundPixelM(properties.gsd, common.bbox, visual) : properties.gsd;
  const shownId = cleanLine(id);
  if (!nativeM || !visual?.href || !shownId) return;
  const satellite = cleanLine(
    [source === 'planet' && properties.constellation, properties.platform]
      .filter(Boolean)
      .join(' '),
  );
  const passId = {
    vantor: properties.catalog_id,
    maxar: properties.catalog_id,
    planet: properties['pl:strip_id'],
    openaerialmap: undefined,
  }[source];
  const title = cleanLine(properties.title);
  const license = cleanLine(properties.license) ?? cleanLine(collectionLicense);
  const producer = cleanLine(properties['oam:producer_name']);
  return {
    ...common,
    ...cloudOf(properties['tile:clouds_percent'] ?? properties['eo:cloud_cover']),
    ...(satellite && { satellite }),
    passId: cleanLine(passId) ?? shownId,
    tile: cleanLine(properties['grid:code']) ?? shownId,
    nativeM,
    ...(title && { title }),
    ...(license && { license }),
    ...(producer && { producer }),
    assets: new Map(
      Object.entries(assets ?? {}).flatMap(([written, asset]) => {
        const name = cleanLine(written);
        if (!name || !asset?.href || !asset.type?.startsWith('image/tiff')) return [];
        const mPerPx =
          utmPixelM(asset, properties['proj:code']) ??
          (source === 'openaerialmap' && asset === visual ? nativeM : undefined);
        return [[name, { ...fileOf(asset, asset.href), ...(mPerPx && { mPerPx }) }]];
      }),
    ),
  };
}

/** Addresses of a Sentinel-2 tile's files. They differ from the one of `visual` in the band and its pixel size alone. */
function filesBeside(visual: string | undefined): ReadonlyMap<string, CatalogAsset> {
  const [, folder, name] = /^(.+\/)R10m\/(\w+)_TCI_10m\.tif$/.exec(visual ?? '') ?? [];
  return sentinel2Files((asset, mPerPx) =>
    asset === 'visual' ? visual : folder && `${folder}R${mPerPx}m/${name}_${asset}_${mPerPx}m.tif`,
  );
}

/** Reflectance file addresses differ from the one of `qa_pixel` in the band alone. */
function landsatFiles(
  quality: string | undefined,
  satellite: number,
  shape: StacAsset['proj:shape'],
): Map<string, CatalogAsset> {
  if (!quality) return new Map();
  const facts = { mPerPx: SOURCES.landsat.pixelM[0], ...sizeOf(shape) };
  const stem = /^(.+)_QA_PIXEL\.TIF$/.exec(quality)?.[1];
  return new Map([
    ...LANDSAT_FILES.flatMap(([asset, title, bandTo7, bandFrom8]): [string, CatalogAsset][] => {
      const band = satellite < 8 ? bandTo7 : bandFrom8;
      return stem && band ? [[asset, { url: `${stem}_SR_B${band}.TIF`, title, ...facts }]] : [];
    }),
    ['qa_pixel', { url: quality, title: 'Pixel Quality Assessment Band', ...facts }],
  ]);
}

function fileOf(asset: StacAsset, url: string): CatalogAsset {
  const { 'file:size': sizeBytes, 'proj:shape': shape } = asset;
  const title = cleanLine(asset.title);
  return {
    url,
    ...(title && { title }),
    ...(sizeBytes !== undefined && { sizeBytes }),
    ...sizeOf(shape),
  };
}

/** Width and height from a shape, which counts rows first. */
function sizeOf(shape: StacAsset['proj:shape']): Pick<CatalogAsset, 'heightPx' | 'widthPx'> {
  return shape ? { heightPx: shape[0], widthPx: shape[1] } : {};
}

/**
 * Ground size of a pixel of an uploaded image in meters.
 * Upload tools wrote `gsd` in the unit of the file's map projection, which can be degrees, feet, or Mercator meters. UTM files are in true meters. For the others the size follows from the box and the rows, unless the two agree.
 */
function groundPixelM(
  gsd: number | undefined,
  bbox: Bbox,
  visual: StacAsset | undefined,
): number | undefined {
  const rows = visual?.['proj:shape']?.[0];
  if (isUtm(visual?.['proj:code']) || !rows) return gsd;
  const measuredM = (boxSidesKm(bbox).heightKm * 1000) / rows;
  return gsd && Math.abs(gsd / measuredM - 1) < 0.1 ? gsd : measuredM;
}

/** Pixel size of a file in a UTM projection, where it is a ground size in meters. */
function utmPixelM(asset: StacAsset, itemCode: string | undefined): number | undefined {
  const size = asset['proj:transform']?.[0];
  return size && isUtm(asset['proj:code'] ?? itemCode) ? Math.abs(size) : undefined;
}

function isUtm(code: string | undefined): boolean {
  return /^EPSG:32[67]\d{2}$/.test(code ?? '');
}

/** Drops figures outside the scale, which some catalogs use for "not computed". */
function cloudOf(percent: number | undefined): Pick<CatalogRecord, 'cloudPercent'> {
  return percent !== undefined && percent >= 0 && percent <= 100 ? { cloudPercent: percent } : {};
}

/** The time in UTC as ISO 8601, with all the digits the catalog gave. `undefined` when it is missing or no time. */
function utcTime(value: string | undefined): string | undefined {
  const time = new Date(value ?? '');
  if (value === undefined || Number.isNaN(time.getTime())) return;
  return /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value) ? value : time.toISOString();
}
