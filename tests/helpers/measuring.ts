/**
 * @fileoverview The setup that every test file of `imagery_measure_area` shares: a server with a fake network, calls over `STRIP`, and passes of every Landsat satellite with undated ground below them.
 * @module tests/helpers/measuring
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { afterEach, beforeEach, vi } from 'vitest';
import { measureAreaTool } from '@/mcp-server/tools/definitions/measure-area.tool.js';
import { disposeServices, initServices } from '@/services/init-services.js';
import { runToEnd } from './clock.js';
import { FakeNetwork } from './fake-network.js';
import { useFreshClock } from './fresh-clock.js';
import {
  type Paint,
  type PaintedFacts,
  type PaintedScene,
  painted,
  STRIP,
  servePainted,
  type Undated,
} from './painted-scenes.js';
import { cropIn, PLANETARY_CROPS } from './renderer.js';
import { callTool, failingCall } from './tool-call.js';

/** The answer of a measurement with its enrichment. */
export type Measured = z.infer<typeof measureAreaTool.output> & {
  complete: boolean;
  notice?: string;
};

type Args = Readonly<Record<string, unknown>>;

/** The network of every test in a file that calls `useMeasuring`. */
export const network = new FakeNetwork();

/** Starts a fresh server for every test of a file. */
export function useMeasuring(now = '2026-12-23T12:00:00Z'): void {
  beforeEach(() => {
    useFreshClock(now);
    network.install();
    initServices();
  });
  afterEach(() => {
    disposeServices();
    vi.unstubAllEnvs();
    vi.useRealTimers();
    network.restore();
  });
}

const withDefaults = (args: Args): Args => ({
  bbox: [...STRIP],
  measure: 'vegetation',
  source: 'landsat',
  ...args,
});

/** Measures the greenness of `STRIP` from Landsat, unless told otherwise. */
export const measure = (args: Args) => callTool<Measured>(measureAreaTool, withDefaults(args));

/** The same for a call that waits long for answers and reads no open file. */
export const measureSlowly = (args: Args) =>
  callTool<Measured>(measureAreaTool, withDefaults(args), undefined, runToEnd);

/** The failure of a measurement. */
export const refused = (args: Args) =>
  failingCall(measureAreaTool, withDefaults(args), undefined, runToEnd);

// --- Scenes ---

/** The first letters of Landsat product names. */
const LANDSAT_SENSORS = { 4: 'LT04', 5: 'LT05', 7: 'LE07', 8: 'LC08', 9: 'LC09' } as const;

type LandsatNumber = keyof typeof LANDSAT_SENSORS;

/** A pass of a Landsat satellite. */
export const landsat = (number: LandsatNumber, day: string, facts: PaintedFacts = {}) =>
  painted('landsat', day, {
    id: `${LANDSAT_SENSORS[number]}_L2SP_198033_${day.replaceAll('-', '')}_02_T1`,
    ...facts,
  });

export const sentinel2 = (day: string, facts?: PaintedFacts) =>
  painted('sentinel2Tile30', day, facts);

/** IDs of the passes that the functions above make. */
export const landsatId = (number: LandsatNumber, day: string) =>
  `landsat/${LANDSAT_SENSORS[number]}_198_${day.replaceAll('-', '')}`;
export const s2Id = (day: string) => `sentinel-2/S2B_${day.replaceAll('-', '')}T105109_R051`;

/** Serves passes, with undated ground below them. */
export const serve = (scenes: readonly PaintedScene[], undated?: Undated) =>
  servePainted(network, scenes, undated);

// --- Paint ---

/** Reflectance as Sentinel-2 files store it since processing baseline 04.00, and as Landsat files do. */
export const stored = (reflectance: number) => Math.round(reflectance * 10_000 + 1000);
export const storedByLandsat = (reflectance: number) =>
  Math.round((reflectance + 0.2) / 0.000_027_5);

/** Values from west to east: each holds up to the percent in front of it. */
export const strips =
  (...steps: readonly (readonly [until: number, value: number])[]): Paint =>
  (east) =>
    steps.find(([until]) => east < until)?.[1];

/** Red and near infrared reflectance by the vegetation index they give, such as 0.2 / 0.5 for 0.4. */
export const GREENNESS = {
  0.1: { red: 0.18, nir: 0.22 },
  0.4: { red: 0.15, nir: 0.35 },
  0.6: { red: 0.1, nir: 0.4 },
  0.8: { red: 0.05, nir: 0.45 },
} as const;

/** Strips of greenness from west to east in the bands of Sentinel-2. */
export function greenStrips(
  ...steps: readonly (readonly [until: number, index: keyof typeof GREENNESS])[]
): Record<'B04' | 'B08', Paint> {
  const band = (name: 'nir' | 'red') =>
    strips(...steps.map(([until, index]) => [until, stored(GREENNESS[index][name])] as const));
  return { B04: band('red'), B08: band('nir') };
}

// --- Requests ---

/** Days of the passes whose class layer was read for cover and cloud over `STRIP`, in the order they were asked for. */
export function checkedDays(): string[] {
  return network
    .sentTo(PLANETARY_CROPS)
    .map(cropIn)
    .filter(({ assets, width }) => width === 256 && /^(?:SCL|qa_pixel)$/.test(assets.join()))
    .map(({ items: [id = ''] }) =>
      (/_(\d{8})/.exec(id)?.[1] ?? '').replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3'),
    );
}
