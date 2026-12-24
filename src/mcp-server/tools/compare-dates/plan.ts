/**
 * @fileoverview Decides which sources and which view a comparison uses, and tells sides apart that cannot be compared.
 * @module mcp-server/tools/compare-dates/plan
 */

import type { BothSides, Side } from '@/mcp-server/tools/compare-dates/sides.js';
import { defaultView, type SourceGroup, sourceGroups } from '@/services/selection/search-scope.js';
import type { ChangeKind, SourceChoice, View } from '@/services/types.js';

/** What the caller asked for. */
export interface Wanted {
  readonly change: ChangeKind | undefined;
  readonly choice: SourceChoice;
  readonly view: View | undefined;
}

/** What to search and to show. Nothing here is checked yet against what the sources offer. */
export interface Plan {
  readonly groups: readonly SourceGroup[];
  /** True when disaster releases go before the sources of `groups`. */
  readonly prefersReleases: boolean;
  /** Sources each side can come from. */
  readonly sources: BothSides<SourceGroup>;
  readonly view: View;
}

/**
 * Sources and view of a comparison. A side given as a scene ID also sets the source of the other side, unless the caller names one.
 * @param firstDay First day of the before side, as YYYY-MM-DD. It decides between Sentinel-2 and Landsat for both sides.
 */
export function planOf(
  { after, before }: BothSides<Side>,
  { change, choice, view: wantedView }: Wanted,
  firstDay: string,
): Plan {
  const given = [before, after].flatMap((side) => (side.by === 'scene' ? side.pass.source : []));
  const [named] = given;
  const searched = choice === 'auto' && named ? named : choice;
  const ownView = given.includes('sentinel-1') ? 'radar' : defaultView(searched);
  const view = change === 'new_water_radar' ? 'radar' : (wantedView ?? ownView);
  const groups = named && given.length === 2 ? [[named]] : sourceGroups(searched, view, firstDay);
  const sourcesOf = (side: Side) => (side.by === 'scene' ? [side.pass.source] : groups.flat());
  return {
    groups,
    view,
    prefersReleases: choice === 'auto' && !named && !change && view === 'natural',
    sources: { before: sourcesOf(before), after: sourcesOf(after) },
  };
}

/** Says why two sides cannot be compared: a change needs one source, and two radar passes need one orbit. Nothing when they can. */
export function mismatchOf(
  { after, before }: BothSides<Side>,
  { sources }: Plan,
  change: ChangeKind | undefined,
): string | undefined {
  const [first, second] = [sources.before.join(' or '), sources.after.join(' or ')];
  if (change && first !== second) {
    return `${change} needs one source on both sides, and before is from ${first} and after from ${second}.`;
  }
  if (before.by !== 'scene' || after.by !== 'scene') return;
  const { pass: earlier } = before;
  const { pass: later } = after;
  return earlier.source === 'sentinel-1' && earlier.relativeOrbit !== later.relativeOrbit
    ? `before is ${earlier.sceneId} and after is ${later.sceneId}, which are radar passes from different orbits.`
    : undefined;
}
