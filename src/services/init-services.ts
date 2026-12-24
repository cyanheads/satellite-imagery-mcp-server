/**
 * @fileoverview Startup and shutdown of the services.
 * @module services/init-services
 */

import { StacCatalogService } from '@/services/catalog/catalog-service.js';
import { PublisherDisasterIndex } from '@/services/disasters/disaster-index.js';
import { EarthSearchProvider } from '@/services/earth-search/earth-search-provider.js';
import { AreaInputResolver } from '@/services/geo/area-resolver.js';
import { AnnualLandCoverService } from '@/services/land-cover/land-cover-service.js';
import { CropPixelService } from '@/services/pixels/pixel-service.js';
import { NominatimPlaceService } from '@/services/place/place-service.js';
import { setServices } from '@/services/registry.js';
import { AreaScenePicker } from '@/services/selection/scene-picker.js';
import { disposeUpstreams } from '@/services/shared/http.js';
import { disposeRasterGate } from '@/services/shared/raster-gate.js';
import { SurfaceWaterRecordService } from '@/services/water/water-record-service.js';

/** Builds every service and registers the set with `setServices`. Runs once, in `setup`, after the configuration was parsed. */
export function initServices(): void {
  setServices({
    areas: new AreaInputResolver(),
    catalog: new StacCatalogService(),
    disasters: new PublisherDisasterIndex(),
    fallback: new EarthSearchProvider(),
    landCover: new AnnualLandCoverService(),
    picker: new AreaScenePicker(),
    pixels: new CropPixelService(),
    places: new NominatimPlaceService(),
    water: new SurfaceWaterRecordService(),
  });
}

/** Turns away every waiting request and disposes every queue. Runs in `teardown`, on every shutdown path. */
export function disposeServices(): void {
  disposeRasterGate();
  disposeUpstreams();
}
