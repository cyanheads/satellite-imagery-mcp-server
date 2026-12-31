/**
 * @fileoverview Groups the records of one source into passes: which belong together, which copy of a tile stays, and what the pass says about itself.
 * @module services/catalog/pass-grouping
 */

import { landsatSensor, sceneIdOf, sentinelCode } from '@/services/catalog/scene-id.js';
import { suppliedShares } from '@/services/geo/footprint.js';
import { ringAreaKm2 } from '@/services/geo/grid.js';
import { SOURCE_LICENSES, sceneCredit } from '@/services/reference/reference-tables.js';
import { compareText } from '@/services/shared/text.js';
import { dayFromStamp, dayOf, wholeSeconds } from '@/services/shared/time.js';
import type { CatalogRecord, Pass, ResolvedArea, SceneSource, ServedBy } from '@/services/types.js';

/** Longest time between two records of one pass. Neighboring scenes are seconds apart, and the next pass on the same track days. */
export const PASS_GAP_MS = 5 * 60_000;

/**
 * Passes of one source over an area, in no set order. A pass is dated by its first record, so one that runs over midnight UTC stays whole.
 * @param records Records of that source, all touching the area.
 */
export function groupPasses(
  records: readonly CatalogRecord[],
  source: SceneSource,
  servedBy: ServedBy,
  area: ResolvedArea,
): Pass[] {
  return [...passesFrom(records, source, servedBy, area)];
}

/** What `groupPasses` gives, each pass made when it is asked for, so that a caller can let other work run between two of them. */
export function* passesFrom(
  records: readonly CatalogRecord[],
  source: SceneSource,
  servedBy: ServedBy,
  area: ResolvedArea,
): Generator<Pass, void> {
  const groups = new Map<string, CatalogRecord[]>();
  for (const record of records) {
    const key = groupKey(source, record);
    const group = groups.get(key);
    if (group) group.push(record);
    else groups.set(key, [record]);
  }
  // Only these two sources use one key again on every return to the track.
  const returns = source === 'landsat' || source === 'sentinel-1';
  for (const group of groups.values()) {
    for (const own of returns ? splitByTime(group) : [group]) {
      yield passOf(latestCopies(own), source, servedBy, area);
    }
  }
}

/** Keep the public scene ID even when the first row lacks temperature and the next crosses midnight. */
export function thermalPasses(passes: readonly Pass[], area: ResolvedArea): Pass[] {
  return passes.flatMap((pass) => {
    const records = pass.records.filter(({ thermalAsset }) => thermalAsset !== undefined);
    if (!records.length) return [];
    const subset =
      records.length === pass.records.length
        ? pass
        : passOf(records, pass.source, pass.servedBy, area);
    return [{ ...subset, sceneId: pass.sceneId, thermal: true as const }];
  });
}

/** Day of a pass as its ID gives it, as YYYY-MM-DD. Sentinel-2 passes go by the start of the sensing run, which every service states alike. */
export function passDay({ records, takenAt }: Pick<Pass, 'records' | 'takenAt'>): string {
  const start = records[0]?.sensingStart;
  return start ? dayFromStamp(start) : dayOf(takenAt);
}

function groupKey(source: SceneSource, record: CatalogRecord): string {
  switch (source) {
    case 'sentinel-2':
      return `${sentinelCode(record)} ${record.sensingStart} ${record.relativeOrbit}`;
    case 'sentinel-1':
      return `${sentinelCode(record)} ${record.relativeOrbit}`;
    case 'landsat':
      return `${landsatSensor(record)} ${record.passId}`;
    default:
      return record.passId ?? record.id;
  }
}

function splitByTime(records: readonly CatalogRecord[]): CatalogRecord[][] {
  const groups: CatalogRecord[][] = [];
  let previousMs = Number.NEGATIVE_INFINITY;
  for (const record of records.toSorted(byTime)) {
    const timeMs = Date.parse(record.takenAt);
    if (timeMs - previousMs > PASS_GAP_MS) groups.push([]);
    groups.at(-1)?.push(record);
    previousMs = timeMs;
  }
  return groups;
}

/** One record per tile, the one processed last, sorted by tile name. */
function latestCopies(records: readonly CatalogRecord[]): CatalogRecord[] {
  const kept = new Map<string, CatalogRecord>();
  for (const record of records) {
    const other = kept.get(record.tile);
    if (!other || processedMs(record) > processedMs(other)) kept.set(record.tile, record);
  }
  return [...kept.values()].sort((a, b) => compareText(a.tile, b.tile));
}

function passOf(
  records: readonly CatalogRecord[],
  source: SceneSource,
  servedBy: ServedBy,
  area: ResolvedArea,
): Pass {
  const [first, ...later] = records.toSorted(byTime);
  if (!first) throw new Error('A pass needs at least one record.');
  const takenAt = wholeSeconds(first.takenAt);
  const lastMs = Math.max(
    ...records.map((record) => Date.parse(record.takenUntil ?? record.takenAt)),
  );
  const last = wholeSeconds(new Date(lastMs).toISOString());
  const { orbitDirection, relativeOrbit, satellite } = first;
  const license = (source === 'openaerialmap' && first.license) || SOURCE_LICENSES[source];
  const title = later.length === 0 ? first.title : sharedTitle(records);
  const cloudPercent = sceneCloud(records, source, area);
  const day = passDay({ records, takenAt });
  return {
    sceneId: sceneIdOf(source, first, day),
    ...(source === 'landsat' && records.some(({ id }) => id.endsWith('_T2')) && { tier: 'T2' }),
    source,
    servedBy,
    records,
    takenAt,
    ...(dayOf(last) !== dayOf(takenAt) && { takenUntil: last }),
    nativeM: Math.min(...records.map(({ nativeM }) => nativeM)),
    ...(satellite && { satellite }),
    ...(relativeOrbit !== undefined && { relativeOrbit }),
    ...(orbitDirection && { orbitDirection }),
    ...(cloudPercent !== undefined && { sceneCloudPercent: cloudPercent }),
    ...(title && { title }),
    license,
    credit: sceneCredit(source, {
      year: source === 'naip' ? (first.passId ?? '') : day.slice(0, 4),
      license,
      ...(first.producer && { producer: first.producer }),
      ...(source === 'landsat' && satellite && { satelliteNumber: satellite.replace(/\D/g, '') }),
    }),
  };
}

/**
 * The provider's cloud figures of the records as one. Maxar tiles count by the ground each holds. Elsewhere tiles overlap, and a record counts by the share of the area it supplies.
 */
function sceneCloud(
  records: readonly CatalogRecord[],
  source: SceneSource,
  area: ResolvedArea,
): number | undefined {
  const figures = records.map(({ cloudPercent }) => cloudPercent);
  if (records.length === 1) return figures[0];
  if (figures.every((figure) => figure === undefined)) return;
  const outlines = records.map(({ footprint }) => footprint);
  const weights =
    source === 'maxar'
      ? outlines.map((rings) => rings.reduce((sum, ring) => sum + ringAreaKm2(ring), 0))
      : suppliedShares(outlines, area);
  let sum = 0;
  let total = 0;
  figures.forEach((figure, index) => {
    const weight = weights[index] ?? 0;
    if (figure === undefined) return;
    sum += figure * weight;
    total += weight;
  });
  return total > 0 ? sum / total : figures.find((figure) => figure !== undefined);
}

/** What the titles of all records begin with, in parts set off by dashes: publishers end each title with the name of the tile. */
function sharedTitle(records: readonly CatalogRecord[]): string | undefined {
  const [first = [], ...others] = records.map(({ title }) => title?.split(' - ') ?? []);
  const differs = first.findIndex((part, index) => others.some((parts) => parts[index] !== part));
  return (differs < 0 ? first : first.slice(0, differs)).join(' - ') || records[0]?.title;
}

function byTime(a: CatalogRecord, b: CatalogRecord): number {
  return Date.parse(a.takenAt) - Date.parse(b.takenAt) || compareText(a.tile, b.tile);
}

function processedMs({ processedAt }: CatalogRecord): number {
  return processedAt ? Date.parse(processedAt) : 0;
}
