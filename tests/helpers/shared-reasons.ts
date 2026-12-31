/**
 * @fileoverview Calls that end in each reason the picture tools share, with the network that brings it about.
 * @module tests/helpers/shared-reasons
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { vi } from 'vitest';
import { startCallBudget } from '@/services/shared/call-budget.js';
import { withRasterSlot } from '@/services/shared/raster-gate.js';
import { type FakeNetwork, json, silent, status } from './fake-network.js';
import { GEOCODER, recordedPlace } from './geocoder.js';
import { type PaintedScene, painted, SQUARE, servePainted } from './painted-scenes.js';

/** One reason and how to get it. */
export interface ReasonCase {
  /** Changes to a call that works: it names `bbox`, the days from 2024-10 on, and `source` landsat. */
  args: Record<string, unknown>;
  arrange?: (network: FakeNetwork) => void;
  code: number;
  /** Words of the message that name what went wrong. */
  message: RegExp;
  reason: string;
  /** Words of the recovery that name the next step. */
  recovery: RegExp;
}

const { NotFound, ServiceUnavailable, Timeout, ValidationError } = JsonRpcErrorCode;

/** Twelve Landsat passes on each side of 2024-10-29. Every second answers 404, and the others never answer, so no batch of four is a source that is down. */
function unreadable(): PaintedScene[] {
  const days = Array.from({ length: 12 }, (_, index) => index + 1);
  return days.flatMap((step) =>
    [-step, step].map((distance) =>
      painted('landsat', new Date(Date.UTC(2024, 9, 29 + distance)).toISOString().slice(0, 10), {
        crops: () => (step % 2 === 0 ? status(404) : silent()),
      }),
    ),
  );
}

/** Every reason both tools declare. */
export const SHARED_REASONS: readonly ReasonCase[] = [
  {
    reason: 'invalid_area',
    code: ValidationError,
    args: { bbox: undefined },
    message: /No area was given/,
    recovery: /Pass exactly one of place, bbox/,
  },
  {
    reason: 'ambiguous_place',
    code: ValidationError,
    args: { bbox: undefined, place: 'Springfield' },
    arrange: (network) => network.on(GEOCODER, recordedPlace('springfield')),
    message: /Springfield/,
    recovery: /bbox of the intended candidate/,
  },
  {
    reason: 'place_not_found',
    code: NotFound,
    args: { bbox: undefined, place: 'Nowhere at all' },
    arrange: (network) => network.on(GEOCODER, json([])),
    message: /Nowhere at all/,
    recovery: /spelling of place/,
  },
  {
    reason: 'geocoder_unavailable',
    code: ServiceUnavailable,
    args: { bbox: undefined, place: 'Paiporta' },
    arrange: (network) => network.on(GEOCODER, status(503)),
    message: /place lookup failed/,
    recovery: /latitude and longitude or a bbox/,
  },
  {
    reason: 'area_too_large',
    code: ValidationError,
    args: { bbox: [-2, 38, 1, 40] },
    message: /110 km/,
    recovery: /smaller bbox/,
  },
  {
    reason: 'view_not_available',
    code: ValidationError,
    args: { view: 'radar' },
    message: /landsat has no radar view\. It has natural, infrared, shortwave, and temperature\./,
    recovery: /Leave view out/,
  },
  {
    reason: 'source_unavailable',
    code: ServiceUnavailable,
    args: {},
    arrange: (network) =>
      servePainted(network, [
        painted('landsat', '2024-10-20', { crops: () => status(503) }),
        painted('landsat', '2024-11-05', { crops: () => status(503) }),
      ]),
    message: /planetarycomputer\.microsoft\.com answered HTTP 503/,
    recovery: /Retry shortly/,
  },
  {
    reason: 'deadline_exceeded',
    code: Timeout,
    args: {},
    arrange: (network) => servePainted(network, unreadable()),
    message: /No pass over this area could be read for cloud in the time for one call\./,
    recovery: /smaller area/,
  },
];

/** Loads a tool anew, as a process that refuses counts above a cap starts it. */
export async function withStrictLimits<T>(load: () => Promise<T>): Promise<T> {
  vi.resetModules();
  vi.stubEnv('IMAGERY_CLAMP_LIMITS', 'false');
  const { initServices } = await import('@/services/init-services.js');
  initServices();
  return await load();
}

/** Three calls that hold every raster slot, until the returned function ends them. */
export function fillRasterSlots(): () => void {
  const { promise, resolve } = Promise.withResolvers<void>();
  for (let slot = 0; slot < 3; slot++) {
    void withRasterSlot(startCallBudget(new AbortController().signal), () => promise);
  }
  return resolve;
}

/** The call every case starts from, for the tool whose date fields are given. */
export function workingArgs(dates: Record<string, unknown>): Record<string, unknown> {
  return { bbox: [...SQUARE], size_px: 64, source: 'landsat', ...dates };
}
