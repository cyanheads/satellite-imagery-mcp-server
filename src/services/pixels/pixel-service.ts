/**
 * @fileoverview Reads the pixels of passes and undated layers: checks of cover and cloud, values for measurements, and pictures.
 * @module services/pixels/pixel-service
 */

import { createHash } from 'node:crypto';
import type { Context } from '@cyanheads/mcp-ts-core';
import { weightOf } from '@/services/catalog/record-weight.js';
import { checkGrid, type Grid, insideOf, pictureGrid } from '@/services/geo/grid.js';
import { readFlight, renderFlight } from '@/services/noaa/flight-reader.js';
import { countArea } from '@/services/pixels/area-check.js';
import { classSourceOf, isClear, pixelStates } from '@/services/pixels/class-layers.js';
import { inTileOrder, type MergedCrops, readCrops } from '@/services/pixels/crop-reader.js';
import { cropUrl, planCrops, wholeWindows } from '@/services/pixels/crop-requests.js';
import { filesRead } from '@/services/pixels/earth-search-copy.js';
import {
  onEitherService,
  type ReadSubject,
  readClassCopies,
} from '@/services/pixels/either-service.js';
import { StaticTiles } from '@/services/pixels/static-tiles.js';
import { layersOfView, paintView } from '@/services/pixels/view-painting.js';
import { encodeJpeg } from '@/services/raster/jpeg-encoder.js';
import { encodePng } from '@/services/raster/png-encoder.js';
import { paintTemperature, temperatureLayers } from '@/services/raster/temperature.js';
import { LIMITS } from '@/services/reference/reference-tables.js';
import { getServices } from '@/services/registry.js';
import { SharedCache } from '@/services/shared/cache.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import { getBytes, upstreamFor } from '@/services/shared/http.js';
import { DAY_MS } from '@/services/shared/time.js';
import type {
  AreaCheck,
  CatalogRecord,
  LayerName,
  LayerStack,
  Pass,
  PixelService,
  RenderedImage,
  ResolvedArea,
  StaticLayer,
  View,
} from '@/services/types.js';

/** Pictures are kept for the call that goes on from an unfinished one. The largest have about 2 MB. */
const PICTURES = { maxAgeMs: 15 * 60_000, maxEntries: 16 } as const;

/** Reads crops from the two services that cut them, and Sentinel-2 from Earth Search while Planetary Computer does not answer. */
export class CropPixelService implements PixelService {
  readonly #checks = new SharedCache<AreaCheck>({
    maxAgeMs: DAY_MS,
    maxEntries: 2000,
    weight: { of: ({ suppliers }) => weightOf(suppliers), total: 20_000 },
  });
  readonly #damage = new SharedCache<boolean>({ maxAgeMs: DAY_MS, maxEntries: 2000 });
  readonly #pictures = new SharedCache<RenderedImage>(PICTURES);
  readonly #staticTiles = new StaticTiles();

  /**
   * Cover and cloud over the area. `suppliers` name every record that holds a pixel of the box, also outside a geometry, because pictures show the whole box.
   * @throws `source_unavailable`, `image_not_found`
   */
  check(pass: Pass, area: ResolvedArea, budget: CallBudget, ctx: Context): Promise<AreaCheck> {
    const grid = checkGrid(area);
    return keptFinding(
      this.#checks,
      { grid, pass, records: pass.records },
      area,
      {
        crops: (shared) => checkCrops(pass, area, grid, shared, ctx),
        copies: async (copies, shared) =>
          checkOfClasses(await readClassCopies(copies, grid, shared, ctx), area, 'sentinel-2'),
      },
      budget,
      ctx,
    );
  }

  /**
   * True when no clear pixel of a Sentinel-2 pass has a value in the red band.
   *
   * The values are compared as the file stores them. Ground in deep shade and open water can lie under the offset, so once the offset is gone and the rest is held at 0, a dark but sound pass looks the same as an empty one.
   * @throws `source_unavailable`, `image_not_found`
   */
  async isDamaged(
    pass: Pass,
    { suppliers: records }: AreaCheck,
    area: ResolvedArea,
    budget: CallBudget,
    ctx: Context,
  ): Promise<boolean> {
    const { source } = pass;
    if (source !== 'sentinel-2') return false;
    const grid = pictureGrid(area, LIMITS.damageCheckPx, pass.nativeM);
    const inside = insideOf(grid, area);
    const isWithoutValues = (
      { bands: [classes = new Uint8Array()], valid }: LayerStack,
      isEmpty: (pixel: number) => boolean,
    ): boolean => {
      const states = pixelStates(source, classes, valid);
      const isJudged = (pixel: number) => isClear(states[pixel]) && inside?.[pixel] !== 0;
      const clear = Array.from(states.keys()).filter(isJudged);
      return clear.length > 0 && clear.every(isEmpty);
    };
    return await keptFinding(
      this.#damage,
      { grid, pass, records },
      area,
      {
        crops: async (shared) => {
          const reading = {
            asStored: true,
            kind: 'check',
            layers: ['class', 'red'],
            source,
          } as const;
          const { stack } = await readCrops(reading, records, grid, shared, ctx);
          const empty = new Set([0, ...records.map(({ offset = 0 }) => offset)]);
          return isWithoutValues(stack, (pixel) => empty.has(stack.bands[1]?.[pixel] ?? 0));
        },
        copies: async (copies, shared) => {
          const { fallback } = getServices();
          const [classes, red] = await Promise.all([
            fallback.readLayers(copies, grid, ['class'], shared, ctx),
            // Read alone, so that its mask speaks for the red band.
            fallback.readLayers(copies, grid, ['red'], shared, ctx),
          ]);
          return isWithoutValues(classes, (pixel) => red.valid[pixel] !== 1);
        },
      },
      budget,
      ctx,
    );
  }

  /**
   * Stored values on a grid. Ground that a `class` layer leaves out is not valid, so another record can supply it.
   * @throws `source_unavailable`, `image_not_found`
   */
  async readLayers(
    pass: Pass,
    { suppliers: records }: AreaCheck,
    grid: Grid,
    layers: readonly LayerName[],
    budget: CallBudget,
    ctx: Context,
  ): Promise<LayerStack> {
    const classReads = LIMITS.classReads.measure;
    const reading = { classReads, kind: 'read', layers, source: pass.source } as const;
    return await onEitherService(
      { grid, pass, records },
      {
        crops: async () => (await readCrops(reading, records, grid, budget, ctx)).stack,
        copies: async (copies) => ({
          ...(await getServices().fallback.readLayers(copies, grid, layers, budget, ctx)),
          servedBy: 'earth_search',
        }),
      },
      budget,
      ctx,
    );
  }

  /**
   * Values of undated layers, one array per layer in the order asked for. `valid` is 1 where every layer has a value: inside a tile's box for the water layers, whose 0 is ground that never held water, and by the mask for elevation and land cover.
   * @throws `source_unavailable`, `image_not_found`
   */
  readStatic(
    layers: readonly StaticLayer[],
    grid: Grid,
    budget: CallBudget,
    ctx: Context,
  ): Promise<LayerStack> {
    return this.#staticTiles.read(layers, grid, budget, ctx);
  }

  /**
   * The picture of a pass, kept for a while. A single photograph comes as the service renders it. Several files are read as values, merged, and encoded here with the same limits of brightness.
   * @throws `source_unavailable`, `image_not_found`
   */
  render(
    pass: Pass,
    { suppliers }: AreaCheck,
    grid: Grid,
    view: View,
    budget: CallBudget,
    ctx: Context,
  ): Promise<RenderedImage> {
    const { bbox, height, width } = grid;
    const key = readKey(pass, suppliers, [bbox, width, height, view]);
    return this.#pictures.getOrLoad(key, budget, (shared) =>
      makePicture(pass, suppliers, grid, view, shared, ctx),
    );
  }
}

/** How to find something out about a pass, from either service. The work must use the budget it is handed, which other calls can share. */
interface Finding<V> {
  copies(copies: readonly CatalogRecord[], shared: CallBudget): Promise<V>;
  crops(shared: CallBudget): Promise<V>;
}

/**
 * What was found out about a pass over an area, from the cache or by the work given.
 *
 * It is kept under the records that were read, because the files of the two services can differ: a file damaged on one of them can be sound on the other. What the records of the pass itself told answers also while Planetary Computer is down.
 */
async function keptFinding<V extends NonNullable<unknown>>(
  cache: SharedCache<V>,
  subject: ReadSubject,
  area: ResolvedArea,
  { copies, crops }: Finding<V>,
  budget: CallBudget,
  ctx: Context,
): Promise<V> {
  const { pass, records } = subject;
  const keep = (read: readonly CatalogRecord[], load: (shared: CallBudget) => Promise<V>) =>
    cache.getOrLoad(checkKey(pass, read, area), budget, load);
  return (
    cache.get(checkKey(pass, records, area)) ??
    (await onEitherService(
      subject,
      {
        crops: () => keep(records, crops),
        copies: (read) => keep(read, (shared) => copies(read, shared)),
      },
      budget,
      ctx,
    ))
  );
}

/** Makes the picture of a pass from the records that supply it. */
async function makePicture(
  pass: Pass,
  records: readonly CatalogRecord[],
  grid: Grid,
  view: View,
  budget: CallBudget,
  ctx: Context,
): Promise<RenderedImage> {
  const { source } = pass;
  if (source === 'noaa') return renderFlight(records, grid, budget, ctx);
  if (view === 'temperature') {
    const reading = { kind: 'read', layers: temperatureLayers(records), source } as const;
    const { stack } = await readCrops(reading, records, grid, budget, ctx);
    const sourceUrls = planCrops(inTileOrder(records), grid).map((part) =>
      cropUrl(part, grid, { ...reading, format: 'npy' }),
    );
    return { png: encodePng(paintTemperature(stack), grid.width, grid.height), sourceUrls };
  }
  const layers = layersOfView(source, view);
  const encode = (stack: LayerStack) =>
    encodeJpeg(paintView(source, view, stack), grid.width, grid.height);
  return await onEitherService(
    { grid, pass, records },
    {
      crops: async () => {
        const reading = { kind: 'read', layers, source, view } as const;
        const crops = planCrops(inTileOrder(records), grid);
        const windows = wholeWindows(grid);
        const [crop] = crops;
        const [window] = windows;
        if (crop && window && crops.length === 1 && windows.length === 1) {
          const { record } = crop;
          const content = { ...reading, format: 'jpg' } as const;
          const url = cropUrl({ record, window }, grid, content);
          const request = { expect: { format: 'jpeg' }, kind: 'read', url } as const;
          const jpeg = await getBytes(upstreamFor(url), request, budget, ctx);
          if (jpeg) return { jpeg, sourceUrls: [url] };
        }
        const { stack } = await readCrops(reading, records, grid, budget, ctx);
        return {
          jpeg: encode(stack),
          sourceUrls: crops.map((part) => cropUrl(part, grid, { ...reading, format: 'jpg' })),
        };
      },
      copies: async (copies) => ({
        jpeg: encode(await getServices().fallback.readLayers(copies, grid, layers, budget, ctx)),
        sourceUrls: filesRead(copies, layers),
      }),
    },
    budget,
    ctx,
  );
}

/** The check of a pass from crops of the service that lists it. */
async function checkCrops(
  pass: Pass,
  area: ResolvedArea,
  grid: Grid,
  budget: CallBudget,
  ctx: Context,
): Promise<AreaCheck> {
  const { records, source } = pass;
  if (source === 'noaa') {
    const stack = await readFlight(records, grid, { budget, ctx, kind: 'check' });
    return { ...countArea(stack, area), suppliers: records };
  }
  if (pass.thermal) {
    const layers = temperatureLayers(records);
    const { stack, suppliers } = await readCrops(
      { kind: 'check', source, layers },
      records,
      grid,
      budget,
      ctx,
    );
    const classes = stack.bands[1];
    if (!classes) throw new Error('Missing Landsat pixel QA.');
    const states = pixelStates('landsat', classes, stack.valid);
    return { ...countArea(stack, area, states), suppliers };
  }
  const classReads = LIMITS.classReads.check;
  const read = (layer: LayerName) =>
    readCrops({ classReads, kind: 'check', layers: [layer], source }, records, grid, budget, ctx);
  const classSource = classSourceOf(pass);
  if (classSource && classSource !== 'planet') {
    return checkOfClasses(await read('class'), area, classSource);
  }
  if (!classSource) {
    const { stack, suppliers } = await read(source === 'sentinel-1' ? 'vv' : 'visual');
    return { ...countArea(stack, area), suppliers };
  }
  // Planet's class layer can leave out ground that the picture shows, so the cover comes from the picture.
  const [picture, classes] = await Promise.all([read('visual'), read('class')]);
  const { bands, valid } = classes.stack;
  const states = pixelStates(classSource, bands[0] ?? new Uint8Array(), valid);
  return { ...countArea(picture.stack, area, states), suppliers: picture.suppliers };
}

/** The check of a pass whose class layer tells both the cover and the cloud. */
function checkOfClasses(
  { stack, suppliers }: MergedCrops,
  area: ResolvedArea,
  source: 'sentinel-2' | 'landsat',
): AreaCheck {
  const states = pixelStates(source, stack.bands[0] ?? new Uint8Array(), stack.valid);
  return { ...countArea(stack, area, states), suppliers };
}

/** Names a check by its scene and area. */
function checkKey(
  pass: Pass,
  records: readonly CatalogRecord[],
  { bbox, geometry }: ResolvedArea,
): string {
  return readKey(pass, records, [bbox, geometry, pass.thermal]);
}

/** Names what was read of a scene. The records are part of it, because the newest passes gain tiles while they are published. */
function readKey(
  { sceneId }: Pass,
  records: readonly CatalogRecord[],
  what: readonly unknown[],
): string {
  const ids = records.map(({ id }) => id).sort();
  return createHash('sha256')
    .update(JSON.stringify([sceneId, ids, ...what]))
    .digest('hex');
}
