/**
 * @fileoverview What a `source` input means: which sources are searched, in which order they stand in for each other, and how far around a date each is searched.
 * @module services/selection/search-scope
 */

import { DATES, LIMITS, PUBLISHERS, SOURCES } from '@/services/reference/reference-tables.js';
import type { SceneSource, SourceChoice, View } from '@/services/types.js';

/** Sources searched together. */
export type SourceGroup = readonly SceneSource[];

/**
 * Sources to search for a choice. A later group is searched only when the one before has no pass over the area; passes that exist but are cloudy do not count as none.
 * @param earliestDay First of the days asked for, as YYYY-MM-DD. It decides between Sentinel-2 and Landsat for `auto`.
 */
export function sourceGroups(
  choice: SourceChoice,
  view: View,
  earliestDay: string,
): readonly SourceGroup[] {
  if (choice === 'disaster_release') return [PUBLISHERS];
  if (choice !== 'auto') return [[choice]];
  if (view === 'radar') return [['sentinel-1']];
  if (view === 'temperature') return [['landsat']];
  return earliestDay >= DATES.autoSentinel2From ? [['sentinel-2'], ['landsat']] : [['landsat']];
}

/** Days a source is searched on either side of a date. An occasional source holds a few images of a place, often years apart, so the caller's own figure does not limit it. */
export function reachDays(source: SceneSource, searchDays: number): number {
  return SOURCES[source].kind === 'occasional' ? LIMITS.occasionalSearchDays : searchDays;
}

/** The view to show when the caller named none. */
export function defaultView(source: SourceChoice): View {
  return source === 'sentinel-1' ? 'radar' : 'natural';
}

/** Whether a source can show a view. */
export function hasView(source: SceneSource, view: View): boolean {
  return SOURCES[source].views.includes(view);
}
