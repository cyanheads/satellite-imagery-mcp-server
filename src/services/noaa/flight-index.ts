/**
 * @fileoverview Lists NOAA event folders and indexes only new flights by their actual tile keys.
 * @module services/noaa/flight-index
 */
import type { Context } from '@cyanheads/mcp-ts-core';
import { McpError, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { openGeographicCog } from '@/services/earth-search/cog-reader.js';
import { forEachAtOnce } from '@/services/pixels/crop-reader.js';
import { API_URLS } from '@/services/reference/reference-tables.js';
import type { CallBudget } from '@/services/shared/call-budget.js';
import { getBytes, upstreamFor } from '@/services/shared/http.js';
import { compareText } from '@/services/shared/text.js';
import { dayFromStamp, isDay } from '@/services/shared/time.js';
import type { Bbox } from '@/services/types.js';

/** Rows store the exact longitude and latitude in arcseconds of the westernmost key and the number of adjacent tiles. */
export interface Flight {
  folder: string;
  /** Some eras put the geotransform half a pixel before the nominal grid. */
  pad: number;
  rows: number[][];
  width: number;
}
/** A release's dated imagery. Older releases have no searchable flights. */
export interface Release {
  days: string[];
  flights: Flight[];
  folder: string;
}

const GRID_SECONDS = 45;
export const FIRST_YEAR = 2021;
/** Angular width and height of a NOAA tile, including its margins. */
export const TILE_DEGREES = 0.0127;
const TILE = /^(\d{8}[a-z])C(\d{3})(\d\d)(\d\d)w(\d\d)(\d\d)(\d\d)n\.tif$/;

/** Rebuilds from the bucket when `known` is empty. Otherwise reuses the per-flight tile rows and looks for added flights in every recent event. */
export async function discoverFlights(known: readonly Release[], budget: CallBudget, ctx: Context) {
  const previous = new Map(known.map((event) => [event.folder, event]));
  const events: Release[] = [];
  let incomplete = false;
  const folders = (await listing('', true, budget, ctx)).filter(
    (folder) => /^\d{4}_[\w.-]+\/$/.test(folder) && !folder.includes('Pre_Event'),
  );
  await forEachAtOnce(folders, budget, async (folder, shared) => {
    const older = Number(folder.slice(0, 4)) < FIRST_YEAR;
    const prior = previous.get(folder);
    if (older && prior) {
      events.push(prior);
      return;
    }
    let children: string[];
    try {
      children = await listing(folder, true, shared, ctx);
    } catch (error) {
      shared.signal.throwIfAborted();
      if (!(error instanceof McpError)) throw error;
      incomplete = true;
      events.push(prior ?? { folder, days: [], flights: [] });
      return;
    }
    const flights: Flight[] = [];
    const days = new Set<string>();
    for (const child of children) {
      const name = child.slice(folder.length);
      if (!/^\d{8}[a-z]/i.test(name)) continue;
      const day = dayFromStamp(name);
      if (!isDay(day)) {
        incomplete = true;
        continue;
      }
      if (older) {
        days.add(day);
        continue;
      }
      if (!/^\d{8}[a-z][_-]rgb\/$/i.test(name)) {
        incomplete = true;
        continue;
      }
      try {
        const found =
          prior?.flights.find((f) => f.folder === name) ??
          (await indexFlight(child, name, shared, ctx));
        if (!found) continue;
        days.add(day);
        flights.push(found);
      } catch (error) {
        shared.signal.throwIfAborted();
        if (!(error instanceof McpError)) throw error;
        incomplete = true;
      }
    }
    events.push({ folder, days: [...days].sort(), flights });
  });
  return { releases: events.sort((a, b) => compareText(a.folder, b.folder)), incomplete };
}

async function indexFlight(
  prefix: string,
  folder: string,
  budget: CallBudget,
  ctx: Context,
): Promise<Flight | undefined> {
  const keys = await listing(prefix, false, budget, ctx);
  const tiles: { west: number; north: number; key: string }[] = [];
  for (const key of keys) {
    const name = key.slice(prefix.length);
    if (!/\.tiff?$/i.test(name) || /^\d{8}[a-z][_-]rgb\.tif$/i.test(name)) continue;
    const m = TILE.exec(name);
    if (!m || m[1] !== folder.slice(0, 9)) throw invalidListing();
    const seconds = (at: number) =>
      Number(m[at]) * 3600 + Number(m[at + 1]) * 60 + Number(m[at + 2]);
    tiles.push({ west: seconds(2), north: seconds(5), key });
  }
  // Lee has a second prefix containing only metadata.json.
  const first = tiles[0];
  if (!first) return;
  const header = await openGeographicCog(`${API_URLS.noaaFiles}/${first.key}`, {
    budget,
    ctx,
    kind: 'check',
  });
  const [left, bottom, right, top] = header.bbox;
  if (Math.abs(right - left - TILE_DEGREES) > 1e-8 || Math.abs(top - bottom - TILE_DEGREES) > 1e-8)
    throw invalidListing();
  const rows: [number, number, number][] = [];
  for (const { west, north } of tiles.sort((a, b) => b.north - a.north || b.west - a.west)) {
    const row = rows.at(-1);
    if (row && row[1] === north && row[0] - row[2] * GRID_SECONDS === west) row[2]++;
    else rows.push([west, north, 1]);
  }
  const [full] = header.levels;
  if (!full) throw invalidListing();
  return {
    folder,
    width: full.widthPx,
    pad: Number((-snapped(first.west) - left).toFixed(12)),
    rows,
  };
}

/** NOAA truncates some DMS seconds in object keys, e.g. 30′44″ for a grid edge at 30′45″. */
function snapped(seconds: number) {
  return (Math.round(seconds / GRID_SECONDS) * GRID_SECONDS) / 3600;
}

/** Geographic bounds of one listed tile, including its margins. */
function tileBox(west: number, north: number, pad: number): Bbox {
  const w = -snapped(west) - pad,
    n = snapped(north) + pad;
  return [w, n - TILE_DEGREES, w + TILE_DEGREES, n];
}

/** Recovers the exact filenames, including any shortened seconds. */
export function* tilesOf({ rows, pad, folder }: Flight, area?: Bbox) {
  for (const [first, north, count] of rows) {
    if (first === undefined || north === undefined || count === undefined) throw invalidListing();
    if (area) {
      const [west, south, east, top] = tileBox(first, north, pad);
      if (
        area[0] > east + ((count - 1) * GRID_SECONDS) / 3600 ||
        area[2] < west ||
        area[1] > top ||
        area[3] < south
      )
        continue;
    }
    for (let i = 0; i < count; i++) {
      const west = first - i * GRID_SECONDS;
      const bbox = tileBox(west, north, pad);
      yield { bbox, filename: () => `${folder.slice(0, 9)}C${dms(west, 3)}w${dms(north, 2)}n.tif` };
    }
  }
}

function dms(seconds: number, width: number) {
  return `${String(Math.floor(seconds / 3600)).padStart(width, '0')}${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}${String(seconds % 60).padStart(2, '0')}`;
}

function invalidListing() {
  return serviceUnavailable('NOAA returned an incomplete or unfamiliar flight listing.', {
    reason: 'source_unavailable',
  });
}

/** The delimiter keeps downloads, raw camera files and all other subtrees out. Never follow an address from the response. */
async function listing(
  prefix: string,
  folders: boolean,
  budget: CallBudget,
  ctx: Context,
): Promise<string[]> {
  const url = new URL(API_URLS.noaaFiles);
  url.search = new URLSearchParams({
    'list-type': '2',
    delimiter: '/',
    ...(prefix && { prefix }),
  }).toString();
  const entries: string[] = [];
  const seen = new Set<string>();
  while (true) {
    const bytes = await getBytes(
      upstreamFor(url.href),
      { url: url.href, kind: 'search' },
      budget,
      ctx,
    );
    const xml = new TextDecoder().decode(bytes);
    if (!xml.includes('</ListBucketResult>')) throw invalidListing();
    // S3 counts each grouped prefix as one entry alongside the individual files.
    const count = /<KeyCount>([^<]*)<\/KeyCount>/.exec(xml)?.[1];
    let seenEntries = 0;
    const pattern = /<CommonPrefixes>\s*<Prefix>([^<]+)<\/Prefix>|<Key>([^<]+)<\/Key>/g;
    for (const [, directory, key] of xml.matchAll(pattern)) {
      seenEntries++;
      const name = folders ? directory : key;
      if (name === undefined) continue;
      if (!name.startsWith(prefix)) throw invalidListing();
      entries.push(name);
    }
    if (count !== undefined && count !== String(seenEntries)) throw invalidListing();
    if (xml.includes('<IsTruncated>false</IsTruncated>')) return entries;
    const token = /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml)?.[1];
    if (!token || seen.has(token)) throw invalidListing();
    seen.add(token);
    url.searchParams.set('continuation-token', token);
  }
}
