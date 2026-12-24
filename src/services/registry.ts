/**
 * @fileoverview The one place handlers and services find each other. Nothing but the startup imports the class of a service; plain functions and tables are imported where they are needed.
 * @module services/registry
 */

import type {
  AreaResolver,
  CatalogService,
  DisasterIndex,
  LandCoverService,
  PixelService,
  PlaceService,
  ScenePicker,
  SentinelFallback,
  WaterRecordService,
} from '@/services/types.js';

/** Every service of the process. */
export interface Services {
  areas: AreaResolver;
  catalog: CatalogService;
  disasters: DisasterIndex;
  fallback: SentinelFallback;
  landCover: LandCoverService;
  picker: ScenePicker;
  pixels: PixelService;
  places: PlaceService;
  water: WaterRecordService;
}

let registered: Services | undefined;

/** Registers the services, replacing any earlier set. Called once at startup, and by tests with fakes. */
export function setServices(services: Services): void {
  registered = services;
}

/** The registered services. Throws a plain `Error` before `setServices` ran, which is a mistake in the startup order. */
export function getServices(): Services {
  if (!registered) throw new Error('Services are not registered: setServices() has not run.');
  return registered;
}
