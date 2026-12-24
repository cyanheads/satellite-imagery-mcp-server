/**
 * @fileoverview The setup that every test file of `imagery_compare_dates` shares: a server with a fake network, calls around the event of 2024-10-29, and short names for the scenes.
 * @module tests/helpers/comparison
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { afterEach, beforeEach, vi } from 'vitest';
import { compareDatesTool } from '@/mcp-server/tools/definitions/compare-dates.tool.js';
import { disposeServices, initServices } from '@/services/init-services.js';
import { runToEnd } from './clock.js';
import { FakeNetwork } from './fake-network.js';
import { useFreshClock } from './fresh-clock.js';
import {
  type PaintedFacts,
  type PaintedScene,
  painted,
  STRIP,
  servePainted,
  type Undated,
} from './painted-scenes.js';
import { callTool, failingCall } from './tool-call.js';

/** The answer of a comparison with its enrichment. */
export type Compared = z.infer<typeof compareDatesTool.output> & {
  complete: boolean;
  notice?: string;
};

type Args = Readonly<Record<string, unknown>>;

/** The network of every test in a file that calls `useComparison`. */
export const network = new FakeNetwork();

/** Starts a fresh server for every test of a file, on 2026-12-23. */
export function useComparison(): void {
  beforeEach(() => {
    useFreshClock('2026-12-23T12:00:00Z');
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

const withDefaults = (args: Args): Args => ({ bbox: [...STRIP], size_px: 100, ...args });

/** Compares around 2024-10-29 over `STRIP`, unless told otherwise. */
export const compare = (args: Args = {}) =>
  callTool<Compared>(compareDatesTool, withDefaults({ event_date: '2024-10-29', ...args }));

/** The same for a call that waits long for answers and reads no open file. */
export const compareSlowly = (args: Args = {}) =>
  callTool<Compared>(
    compareDatesTool,
    withDefaults({ event_date: '2024-10-29', ...args }),
    undefined,
    runToEnd,
  );

/** The same for a call without an event. */
export const compareDays = (before: string, after: string, args: Args = {}) =>
  callTool<Compared>(compareDatesTool, withDefaults({ before, after, ...args }));

/** The failure of a comparison. It gets no event of its own. */
export const refused = (args: Args = {}) =>
  failingCall(compareDatesTool, withDefaults(args), undefined, runToEnd);

/** Serves scenes, with undated ground below them. */
export const serve = (scenes: readonly PaintedScene[], undated?: Undated) =>
  servePainted(network, scenes, undated);

export const sentinel2 = (day: string, facts?: PaintedFacts) =>
  painted('sentinel2Tile30', day, facts);
export const landsat = (day: string, facts?: PaintedFacts) => painted('landsat', day, facts);
export const radar = (day: string, orbit = 110, facts: PaintedFacts = {}) =>
  painted('sentinel1', day, { properties: { 'sat:relative_orbit': orbit }, ...facts });

/** A Maxar image with a catalog ID of its own. */
export const maxar = (day: string, catalogId: string, facts: PaintedFacts = {}) =>
  painted('maxar', day, {
    ...facts,
    id: `30-120020121320-${catalogId}`,
    properties: { catalog_id: catalogId, ...facts.properties },
  });
/** A Vantor image with a catalog ID of its own. */
export const vantor = (day: string, catalogId: string, facts: PaintedFacts = {}) =>
  painted('vantor', day, {
    ...facts,
    id: catalogId,
    properties: { catalog_id: catalogId, ...facts.properties },
  });

/** A Planet image of its own strip, with the size of its pixels in meters. */
export const planet = (day: string, stripId: string, gsd: number, facts: PaintedFacts = {}) =>
  painted('planetSouth', day, {
    ...facts,
    id: stripId,
    properties: { 'pl:strip_id': stripId, gsd, ...facts.properties },
  });

/** IDs of the passes that the functions above make. */
export const s2Id = (day: string) => `sentinel-2/S2B_${day.replaceAll('-', '')}T105109_R051`;
export const landsatId = (day: string) => `landsat/LC08_198_${day.replaceAll('-', '')}`;
export const radarId = (day: string, orbit = 110) =>
  `sentinel-1/S1A_${day.replaceAll('-', '')}_R${String(orbit).padStart(3, '0')}`;
