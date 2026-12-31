/**
 * @fileoverview Types shared by the services, the raster functions, and the tools, and the interface of every service. Types only: the values behind the unions are in the reference tables.
 * @module services/types
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { McpError } from '@cyanheads/mcp-ts-core/errors';
import type { Grid } from '@/services/geo/grid.js';
import type {
  CHANGE_KINDS,
  CLOUD_BASES,
  EXCLUSION_REASONS,
  IMAGES_SEARCHABLE,
  LAND_COVER_CLASSES,
  LAYER_NAMES,
  MEASURES,
  PUBLISHERS,
  SCENE_SOURCES,
  SERVED_BY,
  SKIP_REASONS,
  SOURCE_CHOICES,
  VIEWS,
  WATER_TRANSITIONS,
} from '@/services/reference/reference-tables.js';
import type { CallBudget } from '@/services/shared/call-budget.js';

// --- Vocabulary ---

/** Catalog source of a pass, such as `sentinel-2`. */
export type SceneSource = (typeof SCENE_SOURCES)[number];

/** Value of a `source` input: a source, `auto`, or `disaster_release`. */
export type SourceChoice = (typeof SOURCE_CHOICES)[number];

/** Publisher of disaster releases. Every publisher is also a source. */
export type Publisher = (typeof PUBLISHERS)[number];

/** How much of a disaster event's imagery is searchable in the OpenAerialMap copy. */
export type ImagesSearchable = (typeof IMAGES_SEARCHABLE)[number];

/** Band combination of a picture. */
export type View = (typeof VIEWS)[number];

/** Service the pixels came from. */
export type ServedBy = (typeof SERVED_BY)[number];

/** What a comparison measures. The input value `none` is not a kind. */
export type ChangeKind = (typeof CHANGE_KINDS)[number];

/** What a series measures. */
export type Measure = (typeof MEASURES)[number];

/** Why a pass was rejected. */
export type SkipReason = (typeof SKIP_REASONS)[number];

/** Where a pass's cloud figure comes from. */
export type CloudBasis = (typeof CLOUD_BASES)[number];

/** Why ground was left out of a change. */
export type ExclusionReason = (typeof EXCLUSION_REASONS)[number];

/** Class of the annual land cover maps. */
export type LandCoverClass = (typeof LAND_COVER_CLASSES)[number];

/** Class of the surface water record's transitions layer. */
export type WaterTransition = (typeof WATER_TRANSITIONS)[number];

/** Role of a layer, whatever the provider calls the asset. */
export type LayerName = (typeof LAYER_NAMES)[number];

/** Flight direction of a radar pass. */
export type OrbitDirection = 'ascending' | 'descending';

/** Outcome of choosing a pass. `not_finished`: the time to pick ran out before any check finished. */
export type PickStatus = 'usable' | 'best_available' | 'cloud_unknown' | 'none' | 'not_finished';

// --- Areas ---

/** Box in decimal degrees. West greater than east means it crosses the 180° meridian. */
export type Bbox = readonly [west: number, south: number, east: number, north: number];

/** Longitude and latitude in decimal degrees. */
export type Position = readonly [longitude: number, latitude: number];

/**
 * Closed rings of every polygon in one flat list, outer rings and holes alike; the even-odd rule tells them apart.
 * A ring that crosses the 180° meridian is unwrapped: its longitudes run on past 180 or -180.
 */
export type MultiPolygonRings = readonly (readonly Position[])[];

/** The area fields of a tool input after schema validation. The resolver checks everything that spans fields. */
export interface AreaInput {
  bbox?: number[] | undefined;
  geometry?: GeometryInput | undefined;
  latitude?: number | undefined;
  longitude?: number | undefined;
  place?: string | undefined;
  size_km?: number | undefined;
}

/** A GeoJSON geometry whose nesting has not been checked. */
export interface GeometryInput {
  coordinates: unknown[];
  type: 'Polygon' | 'MultiPolygon';
}

/** An area every later step works on. Sizes are unrounded and follow the WGS84 ellipsoid. */
export interface ResolvedArea {
  adjusted?: 'padded_to_minimum' | 'cut_to_center';
  /** Square kilometers of the geometry, or of the box without one. */
  areaKm2: number;
  /** Credit for the place lookup. Present when a place was looked up. */
  attribution?: string;
  bbox: Bbox;
  geometry?: MultiPolygonRings;
  heightKm: number;
  label: string;
  /** Other places the name could mean. Empty unless a place was looked up. */
  otherMatches: PlaceMatch[];
  /** The box itself, or its west and east parts when it crosses the 180° meridian. No part crosses it. */
  parts: readonly Bbox[];
  resolvedFrom: 'place' | 'bbox' | 'point' | 'geometry';
  widthKm: number;
}

/** One match of a place lookup. */
export interface PlaceMatch {
  bbox: Bbox;
  /** The geocoder's own point for the place. The middle of the box is no substitute: Tokyo's box reaches islands 1,800 km away, and its middle is open sea. */
  center: Position;
  /** The geocoder's own prominence figure, 0 to 1. */
  importance: number;
  /** Full place name. Written by OpenStreetMap contributors. */
  label: string;
  /** Outline of a place too large for one picture, simplified to about 5 km. Its box can be mostly foreign ground: the one of the United States runs around the globe. */
  outline?: GeometryInput;
  /** Kind of place, such as city or county. */
  type: string;
}

/** Looks places up by name. */
export interface PlaceService {
  /**
   * Distinct matches, most important first. Empty when the geocoder has none.
   * @throws `geocoder_unavailable`
   */
  search(place: string, budget: CallBudget, ctx: Context): Promise<PlaceMatch[]>;
}

/** Turns the area fields of an input into one area. */
export interface AreaResolver {
  /** @throws `invalid_area`, `ambiguous_place`, `place_not_found`, `area_too_large`, `geocoder_unavailable` */
  resolve(input: AreaInput, budget: CallBudget, ctx: Context): Promise<ResolvedArea>;
  /**
   * The same without an upper limit on size, for searches that read no pixels. A place too large for one picture comes with its outline as `geometry`, where `resolve` cuts it to a square around its center.
   * @throws `invalid_area`, `ambiguous_place`, `place_not_found`, `geocoder_unavailable`
   */
  resolveWhole(input: AreaInput, budget: CallBudget, ctx: Context): Promise<ResolvedArea>;
}

// --- Catalog ---

/** Days to search in UTC, as YYYY-MM-DD, both included. Without `from` the search has no lower limit. */
export interface DateWindow {
  from?: string;
  /** Also takes images put together over several days of which only some lie in the window. */
  partly?: boolean;
  to: string;
}

/** One file of a catalog record. */
export interface CatalogAsset {
  heightPx?: number;
  /** Ground size of one pixel in meters. */
  mPerPx?: number;
  sizeBytes?: number;
  title?: string;
  url: string;
  widthPx?: number;
}

/** One tile or item as a catalog lists it, with what grouping into passes needs. */
export interface CatalogRecord {
  /** Files by the catalog's asset name. */
  assets: ReadonlyMap<string, CatalogAsset>;
  bbox: Bbox;
  /** The provider's cloud figure for the record, 0 to 100. */
  cloudPercent?: number;
  collection: string;
  /** The item's own outline. Its box can be mostly empty. */
  footprint: MultiPolygonRings;
  id: string;
  /** License declared on the item, or else on its collection. */
  license?: string;
  /** Ground size of one pixel in meters. */
  nativeM: number;
  /** Sentinel-2: value to subtract from every stored band. `visual` never carries it. */
  offset?: number;
  orbitDirection?: OrbitDirection;
  /** What the records of a pass share besides satellite and time: catalog ID, strip ID, WRS path, or flight year. */
  passId?: string;
  /** Processing time in UTC, ISO 8601. The latest copy of a tile wins. */
  processedAt?: string;
  /** Producer written by the uploader. */
  producer?: string;
  relativeOrbit?: number;
  satellite?: string;
  /** Start of the sensing run as Sentinel-2 names it, such as 20241026T105131. */
  sensingStart?: string;
  /** UTC time of the record, ISO 8601. */
  takenAt: string;
  /** Last UTC time of the record, when it spans a period. */
  takenUntil?: string;
  /** Surface temperature file present on this Landsat product. */
  thermalAsset?: 'lwir' | 'lwir11';
  /** Name that orders records and tells copies of one tile apart. */
  tile: string;
  /** Title written by the uploader or publisher. */
  title?: string;
}

/** One satellite pass, or one flight year, over the area it was searched with. */
export interface Pass {
  /** Credit line to show with the image. */
  credit: string;
  license: string;
  /** Ground size of one sensor pixel in meters. */
  nativeM: number;
  orbitDirection?: OrbitDirection;
  /** The records that make up the pass, sorted by tile name. */
  records: readonly CatalogRecord[];
  relativeOrbit?: number;
  satellite?: string;
  /** The provider's cloud figure for the pass, 0 to 100. */
  sceneCloudPercent?: number;
  /** ID a tool accepts, such as `sentinel-2/S2A_20241026T105131_R051`. */
  sceneId: string;
  servedBy: ServedBy;
  source: SceneSource;
  /** First UTC time among the records, ISO 8601. */
  takenAt: string;
  /** Last UTC time among the records, when it falls on another day than the first. */
  takenUntil?: string;
  /** Only Landsat records carrying a temperature band, checked for valid samples. */
  thermal?: true;
  /** At least one retained Landsat product falls outside Tier 1 specifications. */
  tier?: 'T2';
  title?: string;
}

/** Answer to a search over one or more sources. */
export interface PassSearch {
  /** First UTC day the answer is complete from, when a search stopped at the record cap. */
  completeBackTo?: string;
  /** OpenAerialMap copies left out, by the publisher of the original. */
  copies: ReadonlyMap<SceneSource, number>;
  /** Sources that did not answer. */
  failed: readonly SceneSource[];
  /** Passes of every source that answered, newest first. */
  passes: Pass[];
}

/** One original file of a pass. */
export interface SceneFile {
  /** Asset name, such as `B04` or `visual`. */
  asset: string;
  heightPx?: number;
  /** Ground size of one pixel in meters. */
  mPerPx?: number;
  /** URL whose JSON answer holds a link that works for a short time. Absent when `url` opens directly. */
  openWith?: string;
  sizeBytes?: number;
  /** UTC time of the tile, ISO 8601. */
  takenAt: string;
  /** Tile or item the file belongs to: the publisher's own file ID. */
  tile: string;
  title?: string;
  url: string;
  widthPx?: number;
}

/** Lists the passes that exist. */
export interface CatalogService {
  /**
   * One pass by its ID, with the records that touch the area. `undefined` when the ID is malformed, does not exist, or misses the area.
   * @throws `source_unavailable`
   */
  byId(
    sceneId: string,
    area: ResolvedArea,
    budget: CallBudget,
    ctx: Context,
  ): Promise<Pass | undefined>;
  /** The original files of a pass over the area it was searched with. */
  files(pass: Pass): SceneFile[];
  /**
   * First pass over the area after a day, of a source that passes every few days. `undefined` when none follows.
   * @throws `source_unavailable`, also for Sentinel-2 while Planetary Computer does not answer
   */
  firstAfter(
    source: SceneSource,
    day: string,
    area: ResolvedArea,
    budget: CallBudget,
    ctx: Context,
  ): Promise<Pass | undefined>;
  /** Last pass over the area before a day, if one precedes it. */
  lastBefore(
    source: SceneSource,
    day: string,
    area: ResolvedArea,
    budget: CallBudget,
    ctx: Context,
  ): Promise<Pass | undefined>;
  /** Newest pass of every source that has one over the area. */
  latestBySource(
    area: ResolvedArea,
    budget: CallBudget,
    ctx: Context,
  ): Promise<Map<SceneSource, Pass>>;
  /**
   * Passes over the area in one window per source.
   * @throws `source_unavailable` when every source failed
   */
  search(
    area: ResolvedArea,
    windows: ReadonlyMap<SceneSource, DateWindow>,
    budget: CallBudget,
    ctx: Context,
  ): Promise<PassSearch>;
}

// --- Pixels ---

/** Values of one band, in rows from north to south. */
export type BandValues = Uint8Array | Uint16Array | Float32Array;

/** Bands read onto one grid. */
export interface LayerStack {
  /**
   * Stored values, one array per layer in the order asked for. `visual` fills three, in red, green, blue order.
   * Sentinel-2 reflectance bands come without the offset: each record's own is subtracted as the record is merged, and a result under 0 is held at 0.
   */
  bands: BandValues[];
  grid: Grid;
  /** Set when the open files of Earth Search supplied the values in place of Planetary Computer. */
  servedBy?: 'earth_search';
  /** 1 where a record supplied the pixel, else 0. */
  valid: Uint8Array;
}

/** What the undated layers say about every cell of a grid at the time of one pass, for the open water rule. A layer that could not be read is absent. */
export interface Terrain {
  /** Share of the observations of the surface water record in which the ground held water, in percent. 0 outside the record. */
  occurrence?: Uint8Array;
  slopes?: Slopes;
}

/** Steep ground, and the sun on it. */
export interface Slopes {
  /** True when the sun reached a steep cell. */
  isSunlit: (cell: number) => boolean;
  /** 1 for ground steeper than `THRESHOLDS.waterMaxSlopePercent`, else 0. */
  steep: Uint8Array;
}

/** What a pass holds over an area, counted from pixels. All shares are percent, unrounded. */
export interface AreaCheck {
  /** Clear ground, water, or snow over the covered part. */
  clear?: number;
  /** Cloud over the covered part. Absent, with the other three, when the source has no class layer. */
  cloud?: number;
  /** Share of the area the pass covers. */
  covers: number;
  /** Box around the covered part, clipped to the area. Absent when `covers` is 100, and when the box is nearly the area's own. */
  coversBbox?: Bbox;
  /** Thin cirrus over the covered part. */
  haze?: number;
  /** Cloud shadow over the covered part. */
  shadow?: number;
  /** Records that supply covered pixels, in tile order. Later reads use these alone. */
  suppliers: readonly CatalogRecord[];
  /** Part of `clear` that the source could not classify. Absent when there is none. */
  unclassified?: number;
}

/** Layer of a collection that carries no pass. `landCoverYear` is a map year. */
export type StaticLayer =
  | 'water_seasonality'
  | 'water_transitions'
  | 'water_occurrence'
  | 'elevation'
  | { landCoverYear: number };

/** A finished picture. */
export type RenderedImage = ({ jpeg: Uint8Array } | { png: Uint8Array }) & {
  /** Public URLs that show the same crop, or the open files it was read from. */
  sourceUrls: string[];
};

/** Reads crops of passes and static layers. */
export interface PixelService {
  /** Cover and cloud over the area, read at the size of `checkGrid`. */
  check(pass: Pass, area: ResolvedArea, budget: CallBudget, ctx: Context): Promise<AreaCheck>;
  /** True when a Sentinel-2 pass holds no usable values over the area. Always false for other sources. */
  isDamaged(
    pass: Pass,
    check: AreaCheck,
    area: ResolvedArea,
    budget: CallBudget,
    ctx: Context,
  ): Promise<boolean>;
  /** Stored values of a pass on a grid, merged over its records. */
  readLayers(
    pass: Pass,
    check: AreaCheck,
    grid: Grid,
    layers: readonly LayerName[],
    budget: CallBudget,
    ctx: Context,
  ): Promise<LayerStack>;
  /** Values of undated collections on a grid, merged over their tiles. */
  readStatic(
    layers: readonly StaticLayer[],
    grid: Grid,
    budget: CallBudget,
    ctx: Context,
  ): Promise<LayerStack>;
  /** The picture of a pass on a grid. */
  render(
    pass: Pass,
    check: AreaCheck,
    grid: Grid,
    view: View,
    budget: CallBudget,
    ctx: Context,
  ): Promise<RenderedImage>;
}

/** Second source of Sentinel-2, used when the first does not answer. */
export interface SentinelFallback {
  /** Stored values of the records on a grid, read from the open files. */
  readLayers(
    records: readonly CatalogRecord[],
    grid: Grid,
    layers: readonly LayerName[],
    budget: CallBudget,
    ctx: Context,
  ): Promise<LayerStack>;
  /** The same tiles of a pass, as this service lists them. */
  recordsOf(
    pass: Pass,
    area: ResolvedArea,
    budget: CallBudget,
    ctx: Context,
  ): Promise<CatalogRecord[]>;
  /** Records over the area in the window, and the first UTC day they are complete from when the search stopped at the record cap. The catalog service groups them into passes. */
  search(
    area: ResolvedArea,
    window: DateWindow,
    budget: CallBudget,
    ctx: Context,
  ): Promise<{ readonly completeBackTo?: string; readonly records: CatalogRecord[] }>;
}

// --- Choosing a pass ---

/** Limits of one search for a usable pass. */
export interface PickRule {
  /** Checks that run side by side. */
  atOnce: number;
  /** Whether haze and shadow count as cloud, for a measurement that leaves out all three. */
  judgesHaze?: boolean;
  /** Most cloud accepted over the area, in percent. */
  maxAreaCloud: number;
  maxChecks: number;
  /** Refused reads shared by successive picks of the same passes within one request. */
  refusals?: Map<Pass, McpError> | undefined;
  /** Time from the start of the pick after which no further check starts. */
  stopAfterMs: number;
  /** Whether Sentinel-2 passes are tested for damage. */
  testDamage: boolean;
}

/** A pass that was looked at. `rejected` is absent on the pass chosen and on those never judged. */
export interface SeenPass {
  check?: AreaCheck;
  pass: Pass;
  rejected?: SkipReason;
  /** A failed check other than a missing file. */
  uncertain?: true | 'noaa_tile_limit';
}

/** Outcome of a pick. */
export interface PickResult {
  /** Check of the chosen pass. */
  check?: AreaCheck;
  /** Passes in the window that were not read. */
  notChecked: number;
  /** The chosen pass. Absent when the status is `none` or `not_finished`. */
  pass?: Pass;
  /** Every pass read, in the order given to `pick`. */
  seen: readonly SeenPass[];
  status: PickStatus;
}

/** Chooses passes. */
export interface ScenePicker {
  /** The first pass in the given order that meets the rule, else the one with the most clear ground. */
  pick(
    ordered: readonly Pass[],
    area: ResolvedArea,
    rule: PickRule,
    budget: CallBudget,
    ctx: Context,
  ): Promise<PickResult>;
}

// --- Static records and events ---

/** Reads the annual land cover maps. */
export interface LandCoverService {
  /** Class codes of one map year on the measurement grid. 0 is no data and 10 is cloud. */
  year(
    area: ResolvedArea,
    year: number,
    budget: CallBudget,
    ctx: Context,
  ): Promise<{ classes: Uint8Array; grid: Grid }>;
}

/** What the surface water record says about an area. */
export interface WaterRecord {
  /** Every class of the transitions layer in code order, zero included. */
  classes: { class: WaterTransition; km2: number }[];
  /** Share of the area the record covers, in percent. With 0 every other figure is 0 too and says nothing about water. */
  covers: number;
  credit: string;
  /** Ground that was water at least once. */
  everWaterKm2: number;
  /** First month of the record, as YYYY-MM. */
  from: string;
  /** Last month of the record, as YYYY-MM. */
  to: string;
  /** Ground that was water in at least half of the observations. */
  usualWaterKm2: number;
}

/** Reads the surface water record. */
export interface WaterRecordService {
  read(area: ResolvedArea, budget: CallBudget, ctx: Context): Promise<WaterRecord>;
}

/** One disaster with released images. Names and descriptions are written by the publisher. */
export interface DisasterEvent {
  /** Boxes photographed, largest first. Each fits the largest area a tool accepts. */
  areas: Bbox[];
  /** The publisher's catalog document of the event. */
  catalogUrl: string;
  credit: string;
  description?: string;
  /** Day of the event as YYYY-MM-DD, when published. */
  eventDate?: string;
  /** Publisher and event, such as `maxar/Floods-Spain-Oct24`. */
  eventId: string;
  /** Day of the earliest image, as YYYY-MM-DD. */
  firstImageDate?: string;
  imageCount?: number;
  /** How much of the event's imagery is searchable in the OpenAerialMap copy, when already read. */
  imagesSearchable?: ImagesSearchable;
  /** Day of the latest image, as YYYY-MM-DD. */
  lastImageDate?: string;
  license: string;
  name: string;
  nonCommercial: boolean;
  publisher: Publisher;
  /** Publication year when a historical event carries no specific day. */
  releaseYear?: number;
}

/** A listed disaster event whose imagery over an area is verified missing from the searched OpenAerialMap copy. */
export interface MissingRelease {
  readonly catalogUrl: string;
  readonly eventId: string;
  readonly publisher: Publisher;
}

/** Lists the disaster releases. */
export interface DisasterIndex {
  /**
   * How much of each event's imagery is searchable in the OpenAerialMap copy, keyed by `eventId`.
   * Checks only the events given; Maxar checks run lazily, cached for a day, with failures uncached as `'unknown'`.
   */
  availabilityOf(
    events: readonly DisasterEvent[],
    budget: CallBudget,
    ctx: Context,
  ): Promise<ReadonlyMap<string, ImagesSearchable>>;
  /**
   * Every event known. `missing` names publishers whose catalog could not be read and of which no copy is held.
   * @throws `source_unavailable` when every publisher is missing
   */
  events(
    budget: CallBudget,
    ctx: Context,
  ): Promise<{ events: readonly DisasterEvent[]; missing: readonly Publisher[] }>;
  /**
   * Events of the named publishers alone, without reading catalogs of publishers not asked for.
   * @throws `source_unavailable` when every asked publisher is missing
   */
  eventsFor(
    publishers: readonly Publisher[],
    budget: CallBudget,
    ctx: Context,
  ): Promise<{ events: readonly DisasterEvent[]; missing: readonly Publisher[] }>;
  /**
   * Listed events of the named publishers that cover `area` and are verified missing from the searched OpenAerialMap copy there.
   * Returns empty when no listed event covers `area`, when the touching listed areas hold scenes in the copy, or when availability cannot be verified.
   */
  missingAt(
    area: Pick<ResolvedArea, 'bbox' | 'geometry'>,
    publishers: readonly Publisher[],
    budget: CallBudget,
    ctx: Context,
  ): Promise<readonly MissingRelease[]>;
}

// --- Raster functions ---

/** Reflectance of one band, offset removed and held at 0.0001 or above. */
export type Reflectance = Float32Array;

/** Bands of the index (a - b) / (a + b). */
export interface BandPair {
  a: Reflectance;
  b: Reflectance;
}

/** What the radar method reads. All arrays share `grid`. */
export interface RadarChangeInput {
  /** VH as linear power, in `bands[0]`. */
  after: LayerStack;
  /** VH as linear power, in `bands[0]`. */
  before: LayerStack;
  /** Meters above sea level. */
  elevation: Float32Array;
  /** 1 where `elevation` holds a value, else 0. */
  elevationValid: Uint8Array;
  grid: Grid;
  /** Months a year the ground holds water, 0 to 12. */
  seasonality: Uint8Array;
}

/** Change on one grid. */
export interface ChangeResult {
  /** 0 for no class, else the position in `CHANGE_CLASSES[kind]` plus 1. */
  classes: Uint8Array;
  /** 0 for compared ground, else the position in `EXCLUSION_REASONS` plus 1. */
  excluded: Uint8Array;
  /** Tells which classes, labels, and colors apply. */
  kind: ChangeKind;
}

/** Spread of an index over the clear pixels. */
export interface IndexSummary {
  mean: number;
  median: number;
  /** 10th percentile. */
  p10: number;
  /** 90th percentile. */
  p90: number;
}
