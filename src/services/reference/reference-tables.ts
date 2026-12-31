/**
 * @fileoverview Every fixed fact of the server: vocabularies, sources, views, stretches, class codes, methods, thresholds, colors, credit lines, and caps. Services compute from these tables and `imagery_list_reference` prints them.
 * @module services/reference/reference-tables
 */

import type {
  ChangeKind,
  ExclusionReason,
  LandCoverClass,
  LayerName,
  Measure,
  SceneSource,
  ServedBy,
  SourceChoice,
  View,
  WaterTransition,
} from '@/services/types.js';

// --- Vocabularies ---

/** Catalog sources, in the order every list and table uses. */
export const SCENE_SOURCES = [
  'sentinel-2',
  'landsat',
  'sentinel-1',
  'naip',
  'vantor',
  'maxar',
  'planet',
  'noaa',
  'openaerialmap',
] as const;

/** Values of a `source` input: the sources, `auto`, and the group `disaster_release`. */
export const SOURCE_CHOICES = ['auto', ...SCENE_SOURCES, 'disaster_release'] as const;

/** Publishers of disaster releases. `disaster_release` stands for these sources together. */
export const PUBLISHERS = ['vantor', 'maxar', 'planet', 'noaa'] as const;

/** True when a source is one of the disaster release publishers. */
export function isPublisher(source: SceneSource): source is (typeof PUBLISHERS)[number] {
  return (PUBLISHERS as readonly string[]).includes(source);
}

/** How much of a disaster event's imagery is searchable by the image tools. */
export const IMAGES_SEARCHABLE = ['all', 'some', 'none', 'unknown'] as const;

/** Band combinations a picture can show. */
export const VIEWS = ['natural', 'infrared', 'shortwave', 'radar', 'temperature'] as const;

/** Services pixels can come from. */
export const SERVED_BY = [
  'planetary_computer',
  'hot_openaerialmap',
  'earth_search',
  'noaa',
] as const;

/** What `change` can measure between two dates. */
export const CHANGE_KINDS = ['burned_area', 'vegetation', 'open_water', 'new_water_radar'] as const;

/** What `imagery_measure_area` can measure on one date. */
export const MEASURES = ['vegetation', 'open_water', 'snow', 'surface_temperature'] as const;

/** Why a pass was passed over. */
export const SKIP_REASONS = [
  'area_cloud',
  'partial_cover',
  'damaged',
  'no_data',
  'read_failed',
] as const;

/** Where the cloud figure of a pass comes from. */
export const CLOUD_BASES = ['measured', 'provider_only', 'not_reported', 'not_affected'] as const;

/** Why ground was left out of a change. The code in `ChangeResult.excluded` is the position plus 1. */
export const EXCLUSION_REASONS = [
  'cloud',
  'no_data',
  'permanent_water',
  'steep_terrain',
  'water',
  'snow',
] as const;

/** Classes of the annual land cover maps. */
export const LAND_COVER_CLASSES = [
  'water',
  'trees',
  'flooded_vegetation',
  'crops',
  'built_area',
  'bare_ground',
  'snow_ice',
  'rangeland',
] as const;

/** Classes of the surface water record's transitions layer. The layer's code is the position plus 1. */
export const WATER_TRANSITIONS = [
  'permanent',
  'new_permanent',
  'lost_permanent',
  'seasonal',
  'new_seasonal',
  'lost_seasonal',
  'seasonal_to_permanent',
  'permanent_to_seasonal',
  'ephemeral_permanent',
  'ephemeral_seasonal',
] as const;

/**
 * Roles a layer plays, whatever the provider calls the asset.
 * `visual` holds three 8-bit bands in red, green, blue order; every other role is one band.
 * `nir_narrow` is Sentinel-2's 20 m near infrared band, and the only near infrared band on Landsat.
 */
export const LAYER_NAMES = [
  'visual',
  'red',
  'green',
  'blue',
  'nir',
  'nir_narrow',
  'swir16',
  'swir22',
  'lwir',
  'lwir11',
  'class',
  'vv',
  'vh',
] as const;

/** Every accepted spelling of a source in lowercase, the values themselves included. */
export const SOURCE_ALIASES: ReadonlyMap<string, SourceChoice> = new Map<string, SourceChoice>([
  ...SOURCE_CHOICES.map((choice): [string, SourceChoice] => [choice, choice]),
  ['sentinel2', 'sentinel-2'],
  ['s2', 'sentinel-2'],
  ['sentinel1', 'sentinel-1'],
  ['s1', 'sentinel-1'],
  ['oam', 'openaerialmap'],
]);

/** Every accepted spelling of a view in lowercase, the values themselves included. `false_color` names two views, so it is absent. */
export const VIEW_ALIASES: ReadonlyMap<string, View> = new Map<string, View>([
  ...VIEWS.map((view): [string, View] => [view, view]),
  ['true_color', 'natural'],
  ['rgb', 'natural'],
  ['nir', 'infrared'],
  ['swir', 'shortwave'],
  ['sar', 'radar'],
]);

// --- Upstream addresses ---

/** Base URLs and catalog documents of the upstream services. The geocoder's address is configuration. */
export const API_URLS = {
  impactSearch: 'https://api.impactobservatory.com/stac-aws/search',
  impactFiles: 'https://io-10m-annual-lulc.s3.us-west-2.amazonaws.com',
  noaaFiles: 'https://noaa-eri-pds.s3.amazonaws.com',
  planetaryComputerSearch: 'https://planetarycomputer.microsoft.com/api/stac/v1/search',
  planetaryComputerData: 'https://planetarycomputer.microsoft.com/api/data/v1',
  /** Shown to the user with `?href=` and a URL-encoded file address. The server never requests it. */
  planetaryComputerSign: 'https://planetarycomputer.microsoft.com/api/sas/v1/sign',
  hotSearch: 'https://api.imagery.hotosm.org/stac/search',
  hotRaster: 'https://api.imagery.hotosm.org/raster',
  earthSearch: 'https://earth-search.aws.element84.com/v1/search',
  vantorEvents: 'https://vantor-opendata.s3.amazonaws.com/events/catalog.json',
  maxarEvents: 'https://maxar-opendata.s3.amazonaws.com/events/catalog.json',
  planetEvents: 'https://data.source.coop/planet/disasterdata/catalog.json',
} as const;

/** Hosts of the open Sentinel-2 files that Earth Search records point to, one per collection. */
export const EARTH_SEARCH_FILE_HOSTS = [
  'e84-earth-search-sentinel-data.s3.us-west-2.amazonaws.com',
  'sentinel-cogs.s3.us-west-2.amazonaws.com',
] as const;

/** Collections that carry no pass: one layer per place, or per place and year. */
export const STATIC_COLLECTIONS = {
  landCover: 'io-10m-annual-lulc',
  waterRecord: 'jrc-gsw',
  elevation: 'cop-dem-glo-30',
} as const;

/** Earth Search collections in the order they are searched. The second fills in tiles the first lacks. */
export const EARTH_SEARCH_COLLECTIONS = ['sentinel-2-c1-l2a', 'sentinel-2-l2a'] as const;

// --- Sources ---

/** Fixed facts of one source. */
export interface SourceFacts {
  /** Service that lists and serves the source. */
  readonly catalog: Exclude<ServedBy, 'earth_search'>;
  /** How cloud over the requested area is known. */
  readonly cloud: string;
  /** Collection ID in that service. */
  readonly collection: string;
  /** Where and how often images exist. */
  readonly coverage: string;
  readonly description: string;
  /** First month with images, as YYYY-MM. Absent when uploads set the range. */
  readonly from?: string;
  /** A regular source passes every few days. An occasional one holds a few images of a place. */
  readonly kind: 'regular' | 'occasional';
  /** Finest and coarsest ground size of one pixel in meters. */
  readonly pixelM: readonly [finest: number, coarsest: number];
  /** Last month with images in the searched catalog, as YYYY-MM. Absent while images are still added. */
  readonly until?: string;
  /** Copy that `until` applies to, when the publisher's own catalog runs past it. */
  readonly untilScope?: string;
  readonly views: readonly View[];
}

/** The sources of dated imagery. */
export const SOURCES: Readonly<Record<SceneSource, SourceFacts>> = {
  'sentinel-2': {
    kind: 'regular',
    description: 'Optical satellite pictures with near and shortwave infrared bands.',
    catalog: 'planetary_computer',
    collection: 'sentinel-2-l2a',
    pixelM: [10, 10],
    views: ['natural', 'infrared', 'shortwave'],
    from: '2015-06',
    coverage: 'Land and coast worldwide, every few days',
    cloud: 'Counted over the area from the scene class layer',
  },
  landsat: {
    kind: 'regular',
    description:
      'Optical satellite pictures from Landsat 4 to 9, plus surface temperature on L2SP products. Tier T2 images may be offset.',
    catalog: 'planetary_computer',
    collection: 'landsat-c2-l2',
    pixelM: [30, 30],
    views: ['natural', 'infrared', 'shortwave', 'temperature'],
    from: '1982-08',
    coverage:
      'Land and coast worldwide, every 8 to 16 days; Landsat 7 has striped gaps after 2003-05-31',
    cloud: 'Counted over the area from the pixel quality layer',
  },
  'sentinel-1': {
    kind: 'regular',
    description: 'Radar pictures, corrected for terrain. Radar sees through cloud and darkness.',
    catalog: 'planetary_computer',
    collection: 'sentinel-1-rtc',
    pixelM: [10, 10],
    views: ['radar'],
    from: '2014-10',
    coverage: 'Land and coast worldwide, every 6 to 12 days in most places',
    cloud: 'Not affected by cloud',
  },
  naip: {
    kind: 'occasional',
    description: 'Aerial photographs with a near infrared band, taken in the growing season.',
    catalog: 'planetary_computer',
    collection: 'naip',
    pixelM: [0.3, 1],
    views: ['natural', 'infrared'],
    from: '2010-01',
    coverage: 'United States, every 2 to 3 years',
    cloud: 'Not reported',
  },
  vantor: {
    kind: 'occasional',
    description: 'Satellite pictures that show single houses, released after disasters.',
    catalog: 'hot_openaerialmap',
    collection: 'vantor-opendata',
    pixelM: [0.3, 0.8],
    views: ['natural'],
    from: '2021-10',
    coverage: 'Places hit by disasters the publisher chose',
    cloud: "The provider's figure for the whole scene",
  },
  maxar: {
    kind: 'occasional',
    description:
      'Satellite pictures that show single houses, released after disasters. Those of WorldView-1 are gray.',
    catalog: 'hot_openaerialmap',
    collection: 'maxar-opendata',
    pixelM: [0.3, 0.8],
    views: ['natural'],
    from: '2010-06',
    until: '2025-11',
    untilScope: 'the searched OpenAerialMap copy',
    coverage: 'Places hit by disasters the publisher chose',
    cloud: "The provider's figure for the tiles in the area",
  },
  planet: {
    kind: 'occasional',
    description: 'Satellite pictures released after disasters, the sharpest showing single houses.',
    catalog: 'hot_openaerialmap',
    collection: 'planet-opendata',
    pixelM: [0.5, 4],
    views: ['natural'],
    from: '2023-10',
    coverage: 'Places hit by disasters the publisher chose',
    cloud: 'Counted over the area from the usable data mask, where the scene has one',
  },
  noaa: {
    kind: 'occasional',
    description:
      'Emergency response aerial photographs from NOAA National Geodetic Survey. Search by flight from 2021. Earlier events have catalog links only.',
    catalog: 'noaa',
    collection: 'noaa-eri-pds',
    pixelM: [0.075, 0.3],
    views: ['natural'],
    from: '2021-08',
    coverage:
      'Areas photographed after selected storms, floods and fires, including outside the United States',
    cloud: 'Not reported',
  },
  openaerialmap: {
    kind: 'occasional',
    description: 'Drone, aerial, and satellite pictures uploaded by the community. A few are gray.',
    catalog: 'hot_openaerialmap',
    collection: 'openaerialmap',
    pixelM: [0.01, 4],
    views: ['natural'],
    coverage: 'Places where someone uploaded an image',
    cloud: "The uploader's figure, or none",
  },
};

/** Days and years that decide which source or record applies. Days are UTC. */
export const DATES = {
  /** No image a source here holds is older. */
  earliestDay: '1982-08-01',
  /** `auto` uses Sentinel-2 from this day and Landsat before it. */
  autoSentinel2From: '2015-07-01',
  /** `auto` measures a whole series from Landsat when it starts before this year. */
  landsatSeriesBeforeYear: 2016,
  /** Landsat 7 images taken after this day have striped gaps. */
  landsat7StripesAfter: '2003-05-31',
  landCoverFirstYear: 2017,
  landCoverLastYear: 2025,
  waterRecordFrom: '1984-03',
  waterRecordTo: '2020-12',
} as const;

// --- Layers, views, and stretch ---

/** Asset that plays each role in the image catalogs. NAIP's `image` holds red, green, blue, and near infrared. */
export const LAYER_ASSETS: Readonly<
  Record<SceneSource, Readonly<Partial<Record<LayerName, string>>>>
> = {
  'sentinel-2': {
    visual: 'visual',
    red: 'B04',
    green: 'B03',
    blue: 'B02',
    nir: 'B08',
    nir_narrow: 'B8A',
    swir16: 'B11',
    swir22: 'B12',
    class: 'SCL',
  },
  landsat: {
    red: 'red',
    green: 'green',
    blue: 'blue',
    nir: 'nir08',
    nir_narrow: 'nir08',
    swir16: 'swir16',
    swir22: 'swir22',
    class: 'qa_pixel',
    lwir: 'lwir',
    lwir11: 'lwir11',
  },
  'sentinel-1': { vv: 'vv', vh: 'vh' },
  naip: { visual: 'image' },
  vantor: { visual: 'visual' },
  maxar: { visual: 'visual' },
  planet: { visual: 'visual', class: 'udm2' },
  noaa: { visual: 'visual' },
  openaerialmap: { visual: 'visual' },
};

/** One color channel of a view: the layer and the values shown as 0 and 255. */
export interface ViewChannel {
  readonly hi: number;
  readonly layer: LayerName;
  readonly lo: number;
}

/**
 * Channels of each view in red, green, blue order. Limits are surface reflectance, and decibels for `radar`, which is one gray channel.
 * Sentinel-2's natural view is its own 8-bit `visual` asset, made with the same limits, and is shown unchanged.
 */
export const VIEW_CHANNELS: Readonly<Record<Exclude<View, 'temperature'>, readonly ViewChannel[]>> =
  {
    natural: [
      { layer: 'red', lo: 0, hi: 0.3558 },
      { layer: 'green', lo: 0, hi: 0.3558 },
      { layer: 'blue', lo: 0, hi: 0.3558 },
    ],
    infrared: [
      { layer: 'nir', lo: 0, hi: 0.5 },
      { layer: 'red', lo: 0, hi: 0.3 },
      { layer: 'green', lo: 0, hi: 0.3 },
    ],
    shortwave: [
      { layer: 'swir22', lo: 0, hi: 0.4 },
      { layer: 'nir_narrow', lo: 0, hi: 0.5 },
      { layer: 'red', lo: 0, hi: 0.3 },
    ],
    radar: [{ layer: 'vv', lo: -22, hi: 0 }],
  };

/** Bands of NAIP's `image` asset shown as red, green, and blue, counted from 1. The values are shown unchanged. */
export const NAIP_VIEW_BANDS = { natural: [1, 2, 3], infrared: [4, 1, 2] } as const;

/** How stored integers encode reflectance: `stored = (reflectance + add) / scale + offset`, where `offset` is the record's own (`CatalogRecord.offset`). */
export const REFLECTANCE_ENCODING = {
  'sentinel-2': { add: 0, scale: 0.0001 },
  landsat: { add: 0.2, scale: 0.0000275 },
} as const;

/** Landsat Collection 2 Level 2 surface temperatures. Zero is fill. */
export const TEMPERATURE_ENCODING = { scale: 0.00341802, offsetK: 149, freezingK: 273.15 } as const;

/** Fixed Celsius thresholds so every pair uses the same colors. */
export const TEMPERATURE_COLORS = [
  { belowC: -20, color: '#313695' },
  { belowC: 0, color: '#4575b4' },
  { belowC: 10, color: '#74add1' },
  { belowC: 20, color: '#abd9e9' },
  { belowC: 30, color: '#ffffbf' },
  { belowC: 40, color: '#fdae61' },
  { belowC: 50, color: '#f46d43' },
  { belowC: 60, color: '#d73027' },
  { belowC: Infinity, color: '#a50026' },
] as const;

/** Geometric uncertainty of a comparison involving any Landsat Tier 2 record. */
export const TIER_WARNING =
  'Landsat Tier 2 images may be offset. Narrow bands of change along edges may be alignment artifacts.';

/** Sentinel-2 values carry this offset from the given processing baseline on, and none before it. `visual` never does. */
export const SENTINEL_2_OFFSET = { fromBaseline: '04.00', value: 1000 } as const;

/** Value Sentinel-1 files hold where there is no data. */
export const RADAR_NO_DATA = -32768;

// --- Class layers ---

/** Codes of Sentinel-2's scene class layer. `leftOut` is no data and defective pixels. `snow` and `water` are also clear. */
export const SENTINEL_2_CLASSES = {
  leftOut: [0, 1],
  shadow: [3],
  cloud: [8, 9],
  haze: [10],
  clear: [2, 4, 5, 6, 7, 11],
  snow: 11,
  /** What the classifier could not tell. It is the edge of cloud in some scenes, and burned ground or coastal water in others. */
  unclassified: 7,
  water: 6,
} as const;

/** Coarsest pixel in meters at which the crop service still reads Sentinel-2's class layer from the full image. Beyond it come reduced copies with blended codes: cloud (8) beside vegetation (4) reads as water (6). */
export const SENTINEL_2_CLASS_FULL_M = 30;

/** Bits of Landsat's `qa_pixel`, counted from 0. A pixel takes the first match in the order fill, cloud, haze, shadow; the rest is clear. */
export const LANDSAT_QA_BITS = {
  leftOut: [0],
  cloud: [1, 3],
  haze: [2],
  shadow: [4],
  snow: 5,
  water: 7,
} as const;

/** Bands of Planet's `udm2`, counted from 1. Each holds 0 or 1, except `outside`, whose bit 0 marks ground outside the scene. */
export const PLANET_MASK_BANDS = {
  clear: [1, 2],
  shadow: [3],
  haze: [4, 5],
  cloud: [6],
  outside: 8,
} as const;

// --- Thresholds ---

/** Fixed limits of the picking rules and the measurement methods. */
export const THRESHOLDS = {
  /** Least share of the area a usable pass covers, in percent. */
  usableCoverPercent: 90,
  /** A pixel of a photograph without a mask holds no image when no color is brighter, of 255. */
  blackBorderMax: 4,
  /** Largest pixel in meters that still shows single houses. */
  houseLevelM: 1,
  /** Points by which another pass has to be clearer to be worth naming, in percent of the area. */
  clearerByPercent: 10,
  /** Share of a pass the source could not classify from which a measured change says so, in percent. */
  unclassifiedPercent: 10,
  /** Share of the usual water hidden in a pass from which a series says so, in percent. */
  hiddenWaterPercent: 10,
  /** A period's search for a clearer pass stops at this clear share, in percent. */
  clearEnoughPercent: 95,
  /** A change is not measured when less of the area than this could be judged, in percent. */
  minComparedPercent: 1,
  /** Lead in the geocoder's importance that settles which place was meant. */
  placeImportanceLead: 0.1,
  /** Band values are held at this reflectance or above before an index is computed. */
  minReflectance: 0.0001,
  /** MNDWI above this is open water. */
  waterIndex: 0,
  /** Ground as bright as this in green reflectance is water only where the source's class layer says so. Salt crust starts here, and muddy rivers stay below. */
  waterMaxGreen: 0.2,
  /** Usual water that the source classes as water counts below this shortwave infrared reflectance, whatever its index. Sun glint on deep water stays below, and dry salt crust above. */
  waterClassMaxShortwave: 0.1,
  /** Lower bounds of the burn classes in dNBR: low (included), then moderate_low, moderate_high, and high (excluded). */
  burnBreaks: [0.1, 0.27, 0.44, 0.66],
  /** NDVI difference that counts as loss or gain, itself included. */
  vegetationChange: 0.2,
  /** Ratio of VH in decibels, after divided by before, above which ground is newly dark. */
  radarRatio: 1.25,
  /** Radius of the radar smoothing in meters. */
  radarSmoothingM: 50,
  /** Groups of newly dark pixels of this size or smaller are dropped. Diagonal neighbors count. */
  radarGroupPixels: 8,
  /** Slopes above this are left out of the radar method, in degrees. The script that UN-SPIDER publishes with its practice compares degrees, where the text of the practice says percent. */
  radarMaxSlopeDegrees: 5,
  /** Distance in meters to each side that the radar method takes a slope over. It is the pixel of the elevation model of that script. */
  radarSlopeReachM: 90,
  /** Open water on slopes above this needs more to count, in percent. */
  waterMaxSlopePercent: 5,
  /** The sun reaches ground when the cosine of the angle between the sun and the line upright on the ground is above this. Below it, shade cannot be told from water. */
  litCosine: 0.3,
  /** Ground that holds water this many months a year or more is permanent water. */
  permanentWaterMonths: 10,
  /** Highest valid month count. Greater codes are no data. */
  waterMonthsMax: 12,
  /** Occurrence in percent from which ground held water at least once. */
  everWaterPercent: 1,
  /** Occurrence in percent from which ground is usual water. */
  usualWaterPercent: 50,
  /** Highest valid occurrence. Greater codes are no data. */
  waterOccurrenceMax: 100,
  /** Equal bins between -1 and 1 that percentiles of an index are read from. */
  histogramBins: 2000,
} as const;

// --- Measurement methods ---

/** What one source supplies to a method. */
export interface MethodInput {
  /** Band names as the source writes them. */
  readonly bands: string;
  /** Layers to read. */
  readonly layers: readonly LayerName[];
  /** Ground size of the coarsest band in the formula, in meters. */
  readonly pixelM: number;
}

/** One measurement method. */
export interface MethodFacts {
  readonly caveat: string;
  /** What is counted and in which unit. */
  readonly counted: string;
  readonly description: string;
  readonly formula: string;
  /** Sources that can supply the method. */
  readonly inputs: Readonly<Partial<Record<SceneSource, MethodInput>>>;
  /** Limit a pixel passes to be counted. Absent when every clear pixel counts. */
  readonly threshold?: string;
  /** Datasets without a date that the method goes by besides the bands, and what for. */
  readonly undated?: string;
}

const VEGETATION_INPUTS: MethodFacts['inputs'] = {
  'sentinel-2': { bands: 'NIR B08, red B04', layers: ['nir', 'red'], pixelM: 10 },
  landsat: { bands: 'nir08 and red', layers: ['nir', 'red'], pixelM: 30 },
};

const OPEN_WATER_INPUTS: MethodFacts['inputs'] = {
  'sentinel-2': { bands: 'green B03, SWIR 1 B11', layers: ['green', 'swir16'], pixelM: 20 },
  landsat: { bands: 'green and swir16', layers: ['green', 'swir16'], pixelM: 30 },
};

/** Which pixels are open water, for both tools that measure it. */
const OPEN_WATER_RULE = `MNDWI above ${THRESHOLDS.waterIndex}, on ground with green reflectance under ${THRESHOLDS.waterMaxGreen} or classed as water by the source. Slopes over ${THRESHOLDS.waterMaxSlopePercent}% count only where the JRC surface water record ever saw water, or where the source classes them as water and the sun reaches them. Also ground classed as water with SWIR 1 reflectance under ${THRESHOLDS.waterClassMaxShortwave} that is water in ${THRESHOLDS.usualWaterPercent}% or more of the record's observations, or open sea. Snow and ice never count.`;

const OPEN_WATER_CAVEAT =
  'Misses muddy or shallow water, water under trees, and new water on shaded slopes. Dark lava and deep shadow on flat ground, as between tall buildings, can count as water. In a salt lake it can miss bright shallow water and count wet salt crust, and landsat can class a bright shore as cloud, shadow, or snow, which leaves it out. Look at a picture of the same pass there.';

const OPEN_WATER_UNDATED =
  'JRC Global Surface Water for where water was from 1984 to 2020, Copernicus DEM GLO-30 for slopes and shade';

/** Methods of `imagery_measure_area`. */
export const MEASURE_METHODS: Readonly<Record<Measure, MethodFacts>> = {
  surface_temperature: {
    description: 'Ground surface temperature at overpass time in °C. Air temperature can differ.',
    formula: `°C = value × ${TEMPERATURE_ENCODING.scale} + ${TEMPERATURE_ENCODING.offsetK} − ${TEMPERATURE_ENCODING.freezingK}`,
    counted:
      'Clear pixels with valid temperatures, excluding zero fill. Mean, median, 10th and 90th percentile.',
    caveat:
      'Thermal sensors resolve 60–120 m on a 30 m grid. Vegetation changes since the 2000–2008 emissivity baseline can bias temperatures.',
    inputs: {
      landsat: {
        bands:
          'L2SP lwir11 (Landsat 8–9) or lwir (4–7), with qa_pixel for clouds. The separate qa file estimates temperature uncertainty.',
        layers: ['lwir11', 'class'],
        pixelM: 30,
      },
    },
  },
  vegetation: {
    description: 'Greenness of the ground as NDVI, from -1 to 1. Dense green plants are near 0.8.',
    formula: 'NDVI = (NIR - red) / (NIR + red)',
    counted: 'Every clear pixel: mean, median, 10th and 90th percentile',
    caveat: 'Greenness follows the seasons, so compare like seasons. Snow on the ground lowers it.',
    inputs: VEGETATION_INPUTS,
  },
  open_water: {
    description: 'Square kilometers of open water.',
    formula: 'MNDWI = (green - SWIR 1) / (green + SWIR 1)',
    threshold: OPEN_WATER_RULE,
    undated: OPEN_WATER_UNDATED,
    counted: 'Square kilometers and percent of the clear ground',
    caveat: OPEN_WATER_CAVEAT,
    inputs: OPEN_WATER_INPUTS,
  },
  snow: {
    description: 'Square kilometers of snow and ice.',
    formula: "The snow class of the source's own class layer",
    threshold: 'Pixel classed as snow or ice',
    counted: 'Square kilometers and percent of the clear ground',
    caveat: 'Snow and bright cloud can be confused.',
    inputs: {
      'sentinel-2': { bands: 'SCL class 11', layers: ['class'], pixelM: 20 },
      landsat: { bands: 'qa_pixel bit 5', layers: ['class'], pixelM: 30 },
    },
  },
};

/** Methods of `change` in `imagery_compare_dates`. */
export const CHANGE_METHODS: Readonly<Record<ChangeKind, MethodFacts>> = {
  burned_area: {
    description: 'Ground burned between the two dates, by the drop in burn ratio.',
    formula: 'dNBR = NBR before - NBR after, with NBR = (NIR - SWIR 2) / (NIR + SWIR 2)',
    threshold: `dNBR above ${THRESHOLDS.burnBreaks[1]}, in the severity classes of the USGS table as published by UN-SPIDER, outside ground that was water on the earlier date and outside snow and ice on either date`,
    counted: 'Square kilometers of every class above the threshold',
    caveat:
      'Harvest and drying also lower the ratio. Low burn severity is listed and not counted, and a fire size published as the ground inside an outer line also holds unburned patches, so it can be larger.',
    inputs: {
      'sentinel-2': {
        bands: 'NIR B8A, SWIR 2 B12',
        layers: ['nir_narrow', 'swir22'],
        pixelM: 20,
      },
      landsat: {
        bands: 'NIR nir08, SWIR 2 swir22',
        layers: ['nir_narrow', 'swir22'],
        pixelM: 30,
      },
    },
  },
  vegetation: {
    description: 'Loss and gain of green cover between the two dates.',
    formula: 'NDVI after - NDVI before, with NDVI = (NIR - red) / (NIR + red)',
    threshold: `NDVI down or up by ${THRESHOLDS.vegetationChange} or more, a fixed limit of this server, outside ground that was water on both dates and outside snow and ice on either date`,
    counted: 'Square kilometers lost and gained, and the median NDVI of each date',
    caveat: 'Greenness follows the seasons, so passes weeks apart also show seasonal change.',
    inputs: VEGETATION_INPUTS,
  },
  open_water: {
    description: 'Open water gained and lost between the two dates.',
    formula: 'MNDWI = (green - SWIR 1) / (green + SWIR 1), on each date',
    threshold: OPEN_WATER_RULE,
    undated: OPEN_WATER_UNDATED,
    counted: 'Square kilometers gained and lost, and open water on each date',
    caveat: OPEN_WATER_CAVEAT,
    inputs: OPEN_WATER_INPUTS,
  },
  new_water_radar: {
    description:
      'Ground newly dark to radar between the two dates, which works through cloud. UN-SPIDER recommended practice for Sentinel-1.',
    formula: `VH in decibels after / VH in decibels before, each averaged within ${THRESHOLDS.radarSmoothingM} m`,
    threshold: `Ratio above ${THRESHOLDS.radarRatio}, in groups of more than ${THRESHOLDS.radarGroupPixels} pixels, outside ground that holds water ${THRESHOLDS.permanentWaterMonths} months a year or more and outside slopes above ${THRESHOLDS.radarMaxSlopeDegrees} degrees, taken over ${2 * THRESHOLDS.radarSlopeReachM} m`,
    undated: 'JRC Global Surface Water for permanent water, Copernicus DEM GLO-30 for slopes',
    counted: 'Square kilometers newly dark to radar',
    caveat:
      'Blind among buildings and under dense trees: a flood there goes unseen, though the ground counts as judged. Fields flooded for rice and open water where the wind dropped turn dark as well.',
    inputs: { 'sentinel-1': { bands: 'vh', layers: ['vh'], pixelM: 10 } },
  },
};

// --- Classes and map colors ---

/** One class of a change map. */
export interface ChangeClass {
  /** Color as #RRGGBB. */
  readonly color: string;
  /** True when the class is part of `changed_km2`. */
  readonly counted: boolean;
  readonly key: string;
  /** Legend text. */
  readonly label: string;
  /** Rule in words. */
  readonly rule: string;
}

const [BURN_LOW, BURN_MODERATE_LOW, BURN_MODERATE_HIGH, BURN_HIGH] = THRESHOLDS.burnBreaks;

/** Classes of each change. The code in `ChangeResult.classes` is the position plus 1; 0 is no class. */
export const CHANGE_CLASSES: Readonly<Record<ChangeKind, readonly ChangeClass[]>> = {
  burned_area: [
    {
      key: 'low',
      label: 'low burn severity',
      rule: `dNBR ${BURN_LOW} to ${BURN_MODERATE_LOW}`,
      color: '#FEE08B',
      counted: false,
    },
    {
      key: 'moderate_low',
      label: 'moderate to low burn severity',
      rule: `dNBR above ${BURN_MODERATE_LOW} to ${BURN_MODERATE_HIGH}`,
      color: '#FDAE61',
      counted: true,
    },
    {
      key: 'moderate_high',
      label: 'moderate to high burn severity',
      rule: `dNBR above ${BURN_MODERATE_HIGH} to ${BURN_HIGH}`,
      color: '#F46D43',
      counted: true,
    },
    {
      key: 'high',
      label: 'high burn severity',
      rule: `dNBR above ${BURN_HIGH}`,
      color: '#A50026',
      counted: true,
    },
  ],
  vegetation: [
    {
      key: 'loss',
      label: 'less green cover',
      rule: `NDVI down ${THRESHOLDS.vegetationChange} or more`,
      color: '#D55E00',
      counted: true,
    },
    {
      key: 'gain',
      label: 'more green cover',
      rule: `NDVI up ${THRESHOLDS.vegetationChange} or more`,
      color: '#009E73',
      counted: true,
    },
  ],
  open_water: [
    {
      key: 'gained',
      label: 'water gained',
      rule: 'water after, not before',
      color: '#0072B2',
      counted: true,
    },
    {
      key: 'lost',
      label: 'water lost',
      rule: 'water before, not after',
      color: '#D55E00',
      counted: true,
    },
    {
      key: 'both',
      label: 'water on both dates',
      rule: 'water on both dates',
      color: '#56B4E9',
      counted: false,
    },
  ],
  new_water_radar: [
    {
      key: 'newly_dark',
      label: 'newly dark to radar',
      rule: `ratio above ${THRESHOLDS.radarRatio} on ground the method can judge`,
      color: '#0072B2',
      counted: true,
    },
  ],
};

/** Legend text and color of ground left out of a change map. */
export const EXCLUSIONS: Readonly<
  Record<ExclusionReason, { readonly color: string; readonly label: string }>
> = {
  cloud: { label: 'cloud, haze, or shadow', color: '#282828' },
  no_data: { label: 'no data', color: '#282828' },
  permanent_water: { label: 'permanent water, not judged', color: '#56B4E9' },
  steep_terrain: { label: 'steep terrain, not judged', color: '#7F5539' },
  water: { label: 'water, not judged', color: '#56B4E9' },
  snow: { label: 'snow or ice, not judged', color: '#A8EBFF' },
};

/** Ground each kind of change leaves out. */
export const CHANGE_EXCLUSIONS: Readonly<Record<ChangeKind, readonly ExclusionReason[]>> = {
  burned_area: ['cloud', 'no_data', 'water', 'snow'],
  vegetation: ['cloud', 'no_data', 'water', 'snow'],
  open_water: ['cloud', 'no_data', 'snow'],
  new_water_radar: ['no_data', 'permanent_water', 'steep_terrain'],
};

/** Color of pixels without data in every map. In photographs they are black. */
export const MAP_NO_DATA_COLOR = '#282828';

/** Color key for temperature maps, including masked pixels. */
export const TEMPERATURE_LEGEND = [
  ...TEMPERATURE_COLORS.map(({ belowC, color }, index) => {
    const previous = TEMPERATURE_COLORS[index - 1];
    const label = !previous
      ? `below ${belowC} °C`
      : Number.isFinite(belowC)
        ? `${previous.belowC} to under ${belowC} °C`
        : `${previous.belowC} °C and above`;
    return { color, label };
  }),
  { color: MAP_NO_DATA_COLOR, label: 'Cloud, haze, shadow or no data' },
];

/** Gray range of a change map's backdrop, the after date's near infrared or radar band. It is drawn in shades a `step` apart, because fewer shades make a smaller file. */
export const BACKDROP_GRAY = { darkest: 60, lightest: 200, step: 5 } as const;

/** Values drawn as the darkest and the lightest gray of a backdrop: near infrared in reflectance, VH in decibels. */
export const BACKDROP_STRETCH = { nir: { lo: 0, hi: 0.5 }, vh: { lo: -28, hi: -8 } } as const;

/** One class of the annual land cover maps. */
export interface LandCoverFacts {
  /** Value in the map file. Codes 0 (no data) and 10 (cloud) are not mapped. */
  readonly code: number;
  /** Color as #RRGGBB. */
  readonly color: string;
  readonly description: string;
  /** Legend text. */
  readonly label: string;
}

/** The land cover classes. */
export const LAND_COVER: Readonly<Record<LandCoverClass, LandCoverFacts>> = {
  water: {
    code: 1,
    label: 'water',
    color: '#419BDF',
    description: 'Water present for most of the year.',
  },
  trees: {
    code: 2,
    label: 'trees',
    color: '#397D49',
    description: 'Clusters of tall, dense vegetation.',
  },
  flooded_vegetation: {
    code: 4,
    label: 'flooded vegetation',
    color: '#7A87C6',
    description: 'Vegetation mixed with water for most of the year, rice fields included.',
  },
  crops: {
    code: 5,
    label: 'crops',
    color: '#E49635',
    description: 'Planted cereals, grasses, and crops below tree height.',
  },
  built_area: {
    code: 7,
    label: 'built area',
    color: '#C4281B',
    description: 'Buildings, major roads and railways, and other paved ground.',
  },
  bare_ground: {
    code: 8,
    label: 'bare ground',
    color: '#A59B8F',
    description: 'Rock, soil, and sand with little or no vegetation all year.',
  },
  snow_ice: {
    code: 9,
    label: 'snow and ice',
    color: '#A8EBFF',
    description: 'Large areas of permanent snow or ice.',
  },
  rangeland: {
    code: 11,
    label: 'rangeland',
    color: '#E3E2C3',
    description: 'Open grassland and scrub with few or no taller plants.',
  },
};

/** Code of each class in the surface water record's transitions layer. */
export const WATER_TRANSITION_CODES: ReadonlyMap<number, WaterTransition> = new Map(
  WATER_TRANSITIONS.map((transition, index) => [index + 1, transition]),
);

// --- Licenses and credit lines ---

/** License shown for each source. OpenAerialMap images carry their own, and this value when none was declared. */
export const SOURCE_LICENSES: Readonly<Record<SceneSource, string>> = {
  'sentinel-2': 'Copernicus Sentinel data terms',
  landsat: 'Public domain (USGS)',
  'sentinel-1': 'CC-BY-4.0',
  naip: 'Public domain (USDA)',
  vantor: 'CC-BY-NC-4.0',
  maxar: 'CC-BY-NC-4.0',
  planet: 'CC-BY-NC-4.0',
  noaa: 'NOAA open data',
  openaerialmap: 'not stated',
};

/** Terms and duties of each source, in words. */
export const SOURCE_TERMS: Readonly<Record<SceneSource, string>> = {
  'sentinel-2':
    'Free to reproduce, distribute, and adapt with the notice in the credit line (Copernicus Sentinel data terms).',
  landsat: 'Public domain. The USGS asks for a statement of the source.',
  'sentinel-1':
    'Processed by Catalyst and licensed by Microsoft under CC BY 4.0, plus the Copernicus notice.',
  naip: 'Public domain. The Farm Service Agency asks for credit in this wording.',
  vantor: 'CC BY-NC 4.0: credit required, no commercial use.',
  maxar: 'CC BY-NC 4.0: credit required, no commercial use.',
  planet: 'CC BY-NC 4.0: credit required, no commercial use.',
  noaa: 'NOAA requests attribution. Do not imply endorsement or present derived images as unaltered originals.',
  openaerialmap: 'Declared per image by the uploader. Read the license of each image.',
};

/** What a credit line needs to know about an image. */
export interface CreditFacts {
  /** License of the image. Used by `openaerialmap` alone. */
  readonly license?: string;
  /** Producer written by the uploader. Used by `openaerialmap` alone. */
  readonly producer?: string;
  /** Landsat satellite number, such as 8. Used by `landsat` alone. */
  readonly satelliteNumber?: number | string;
  /** Year the image was taken. */
  readonly year: number | string;
}

/** Credit line of one image. `imagery_list_reference` passes placeholders in place of the facts to print the wording. */
export function sceneCredit(source: SceneSource, facts: CreditFacts): string {
  const { year } = facts;
  switch (source) {
    case 'sentinel-2':
      return `Contains modified Copernicus Sentinel data ${year}`;
    case 'sentinel-1':
      return `Contains modified Copernicus Sentinel data ${year}; terrain correction by Catalyst, licensed by Microsoft under CC BY 4.0`;
    case 'landsat':
      return `Landsat${facts.satelliteNumber === undefined ? '' : ` ${facts.satelliteNumber}`} image courtesy of the U.S. Geological Survey, ${year}`;
    case 'naip':
      return `U. S. Department of Agriculture, Farm Service Agency, NAIP ${year}`;
    case 'vantor':
      return `© ${year} Vantor, Vantor Open Data Program, CC BY-NC 4.0`;
    case 'maxar':
      return `© ${year} Maxar, Maxar Open Data Program, CC BY-NC 4.0`;
    case 'planet':
      return `© ${year} Planet Labs PBC, CC BY-NC 4.0`;
    case 'noaa':
      return `Derived from NOAA National Geodetic Survey Emergency Response Imagery, ${year}`;
    case 'openaerialmap': {
      const license = facts.license ?? SOURCE_LICENSES.openaerialmap;
      return facts.producer
        ? `${facts.producer}, via OpenAerialMap, ${license}`
        : `OpenAerialMap, ${license}`;
    }
  }
}

/** License of the annual land cover maps. */
export const LAND_COVER_LICENSE = 'CC-BY-4.0';

/** Credit line of the land cover maps, for the years used. */
export function landCoverCredit(years: string): string {
  return `Annual land cover ${years} by Impact Observatory and Esri, CC BY 4.0`;
}

/** Credit line of the permanent water layer and the surface water record. */
export const WATER_RECORD_CREDIT =
  'Source: EC JRC/Google. Pekel et al., Nature 540, 418-422 (2016)';

/** Credit line of the elevation data that slopes are computed from. */
export const SLOPE_CREDIT =
  'Produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved';

/** Credit line of a place lookup. */
export const PLACE_CREDIT = 'Place lookup © OpenStreetMap contributors, ODbL';

/** True when a license ID or name holds the `NC` term, in any spelling uploaders use. */
export function isNonCommercial(license: string): boolean {
  return /(?:^|[^a-z])nc(?:[^a-z]|$)/i.test(license);
}

// --- Caps ---

/** Every cap and default of the server. Lengths are kilometers or pixels and times are milliseconds, as the names say. */
export const LIMITS = {
  /** All nine annual maps in one response, with room for a comparison. */
  recentPictures: 16,
  noaaTiles: 64,
  minSideKm: 0.1,
  maxSideKm: 110,
  /** Side of a square around a point when `size_km` is left out. */
  pointSideKm: 5,
  /** A place smaller than this is padded to it. */
  minPlaceSideKm: 1,
  /** A place larger than `maxSideKm` is cut to a box of this side around its center. */
  cutPlaceSideKm: 40,
  geometryPositions: 5000,

  /** Characters of a place name. */
  maxPlaceChars: 200,
  /** Characters of the words to search events for. */
  maxQueryChars: 200,
  /** Characters of a date or a range of dates. A range of two times with offsets takes about 70. */
  maxDateChars: 100,
  /** Characters of a season. The names of all twelve months take about 100. */
  maxSeasonChars: 200,
  /** Characters of a scene ID. The longest ones listed have 62. */
  maxSceneIdChars: 200,
  /** Characters of an asset name in `assets`. Real keys are at most ~32. */
  maxAssetChars: 100,
  /** Characters of a cursor. One that names the longest scene ID has about 250. */
  maxCursorChars: 1000,
  /** Entries that a cursor can have passed. No list has as many. */
  maxCursorOffset: 1_000_000,
  /** Characters of a short list given as text, such as the four numbers of a box. */
  maxListChars: 200,

  minPicturePx: 64,
  maxPicturePx: 2048,
  defaultPicturePx: 1024,
  /** Picture pixels are never finer than this share of the sensor's pixel. */
  finestPictureShare: 0.5,
  measureGridPx: 1024,
  checkGridPx: 256,
  /** Most reads of the class layer for every cell of a grid, along each side. A check stops at 768 px, a measurement reads the full image at every size. */
  classReads: { check: 3, measure: 4 },
  /** Longest side of the red band read that tells a damaged scene. */
  damageCheckPx: 64,
  photoQuality: 82,

  maxSearchDays: 400,
  defaultImageSearchDays: 30,
  defaultCompareSearchDays: 45,
  /** Days before `end` that `imagery_find_scenes` lists when `start` is left out. */
  defaultListDays: 60,
  /** Days either side of a date that an occasional source is searched. */
  occasionalSearchDays: 1100,
  defaultMaxAreaCloudPercent: 20,
  defaultMinClearPercent: 80,

  imageChecks: 40,
  compareChecksPerSide: 24,
  periodChecks: 6,
  /** `imagery_find_scenes` reads at most this many passes for every row of a page. */
  listChecksPerRow: 3,
  checksAtOnce: 4,
  periodChecksAtOnce: 3,

  maxPoints: 12,
  defaultPoints: 6,
  periodsAtOnce: 4,
  maxScenesPerPage: 50,
  defaultScenesPerPage: 10,
  maxSceneIds: 50,
  /** Asset names accepted in one `assets` filter on `imagery_find_scenes`. */
  maxAssets: 50,
  /** A box of a disaster event with a longer side is a placeholder, not a photographed area. */
  eventBoxKm: 1000,
  /** Parts that the boxes of one event are cut into to fit `maxSideKm`. The event with the most images has 238 boxes. */
  eventParts: 2000,
  maxEventsPerPage: 100,
  defaultEventsPerPage: 10,
  maxSharper: SCENE_SOURCES.filter((source) => SOURCES[source].kind === 'occasional').length,
  maxRunnersUp: 5,

  /** Records one catalog search returns, over all its pages. */
  searchRecords: 10_000,
  /** Requests at once to one upstream host, for the whole process. */
  requestsPerHost: 6,
  /** Picture and band reads at once in one call. */
  readsAtOnce: 4,

  callMs: 50_000,
  imagePickMs: 30_000,
  comparePickMs: 25_000,
  /** Most time a completed picture or list waits for a side lookup (`sharper` or `latest_by_source`) to finish. */
  besideWaitMs: 1000,
  /** Most time an empty list waits for the search that finds the day to go on with. */
  nearestCallWaitMs: 10_000,

  /** Calls that work on rasters at once, for the whole process. */
  rasterCalls: 3,
  /** Calls that may wait for a raster slot. */
  rasterQueue: 20,
  rasterWaitMs: 10_000,

  /** Least time between two place lookups, for the whole process. */
  geocoderGapMs: 1000,
  geocoderQueue: 10,
  geocoderWaitMs: 10_000,
} as const;

/** Time for one attempt, and for all attempts of one request together, by kind of read. */
export const READ_TIMEOUTS = {
  search: { attemptMs: 8000, ladderMs: 12_000 },
  check: { attemptMs: 8000, ladderMs: 12_000 },
  read: { attemptMs: 20_000, ladderMs: 25_000 },
  geocode: { attemptMs: 8000, ladderMs: 12_000 },
} as const;

/** Longest body read of an answer, by its kind, in bytes after unpacking. A byte range and an array of known shape have the length that was asked for instead. */
export const BODY_LIMITS = {
  /** Five times the longest page of a catalog: 1,000 uploads with detailed outlines take 9.5 MB. */
  jsonBytes: 50_000_000,
  /** A JPEG file. The pixels of the largest picture take 12.6 MB before they are packed. */
  pictureBytes: 16_000_000,
  /** Layers of a picture read as an array, one byte a value: red, green, blue, and the mask. */
  pictureLayers: 4,
} as const;
