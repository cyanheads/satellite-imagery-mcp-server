/**
 * @fileoverview Compares points and edges with the edges of rings: one by one for a small outline, and through an index for the outline of an area, which many others are compared with.
 * @module services/geo/ring-edges
 */

import type { Bbox, MultiPolygonRings, Position } from '@/services/types.js';

type Edge = readonly [from: Position, to: Position];

/** Rows of latitude that an index sorts edges into. */
const ROWS = 64;

/** Even-odd rule over all rings. A ring that is not closed counts as closed. */
export function isInside(point: Position, rings: MultiPolygonRings): boolean {
  let inside = false;
  for (const ring of rings) {
    let from = ring.at(-1);
    for (const to of ring) {
      if (from && passesEastOf(point, from, to)) inside = !inside;
      from = to;
    }
  }
  return inside;
}

/** Whether a point lies in a box or on its edge. The box has west below east. */
export function isInBox(
  [longitude, latitude]: Position,
  [west, south, east, north]: Bbox,
): boolean {
  return longitude >= west && longitude <= east && latitude >= south && latitude <= north;
}

/** The edges of closed rings by latitude. A comparison looks only at those that reach the same rows. */
export class EdgeIndex {
  readonly #edges: readonly Edge[];
  readonly #extent: Bbox;
  readonly #rows: readonly Edge[][];

  /** @param extent The box around the rings, west below east. */
  constructor(rings: MultiPolygonRings, extent: Bbox) {
    this.#extent = extent;
    this.#edges = rings.flatMap(edgesOf);
    this.#rows = Array.from({ length: ROWS }, (): Edge[] => []);
    for (const edge of this.#edges) {
      for (const row of this.#rowsOf(edge)) row.push(edge);
    }
  }

  /** What `isInside` gives for the rings. */
  holds(point: Position): boolean {
    if (!isInBox(point, this.#extent)) return false;
    const row = this.#rows[this.#rowAt(point[1])] ?? [];
    return row.reduce(
      (inside, [from, to]) => (passesEastOf(point, from, to) ? !inside : inside),
      false,
    );
  }

  /** Whether any edge of an outline touches one of the rings. */
  meets(outline: MultiPolygonRings): boolean {
    return outline.some((ring) => edgesOf(ring).some((edge) => this.#meetsEdge(edge)));
  }

  #meetsEdge(edge: Edge): boolean {
    const [[x1, y1], [x2, y2]] = edge;
    const [west, south, east, north] = this.#extent;
    if (Math.max(x1, x2) < west || Math.min(x1, x2) > east) return false;
    if (Math.max(y1, y2) < south || Math.min(y1, y2) > north) return false;
    const rows = this.#rowsOf(edge);
    // An edge of the rings stands in every row it reaches, so over many rows all edges once are the shorter list.
    const listed = rows.reduce((sum, row) => sum + row.length, 0);
    const lists = listed < this.#edges.length ? rows : [this.#edges];
    return lists.some((edges) => edges.some((other) => edgesMeet(edge, other)));
  }

  #rowsOf([[, y1], [, y2]]: Edge): Edge[][] {
    return this.#rows.slice(this.#rowAt(Math.min(y1, y2)), this.#rowAt(Math.max(y1, y2)) + 1);
  }

  /** Grows with the latitude, so two edges that share a latitude share a row. Beyond the rings it is the row at their edge. */
  #rowAt(latitude: number): number {
    const [, south, , north] = this.#extent;
    const row = Math.floor(((latitude - south) / (north - south || 1)) * ROWS);
    return Math.min(ROWS - 1, Math.max(0, row));
  }
}

function edgesOf(ring: readonly Position[]): Edge[] {
  return ring.slice(1).map((to, index) => [ring[index] ?? to, to]);
}

/** Whether an edge crosses the parallel of a point to the east of it. A corner on the parallel belongs to the edge south of it, so it counts once. */
function passesEastOf([x, y]: Position, from: Position, to: Position): boolean {
  if (from[1] > y === to[1] > y) return false;
  return from[0] + ((y - from[1]) / (to[1] - from[1])) * (to[0] - from[0]) > x;
}

/** Touching counts, so that an area equal to an outline still meets it. */
function edgesMeet([a, b]: Edge, [c, d]: Edge): boolean {
  return (
    Math.max(a[0], b[0]) >= Math.min(c[0], d[0]) &&
    Math.max(c[0], d[0]) >= Math.min(a[0], b[0]) &&
    Math.max(a[1], b[1]) >= Math.min(c[1], d[1]) &&
    Math.max(c[1], d[1]) >= Math.min(a[1], b[1]) &&
    sideOf(a, b, c) * sideOf(a, b, d) <= 0 &&
    sideOf(c, d, a) * sideOf(c, d, b) <= 0
  );
}

/** Positive when a point lies left of the line from `a` to `b`, negative when it lies right. */
function sideOf(a: Position, b: Position, point: Position): number {
  return (b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0]);
}
