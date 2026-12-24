/**
 * @fileoverview Tests of the cells a polygon marks: shapes drawn by hand, and random ones against the winding angle around each cell's center.
 * @module tests/services/geo/polygon-mask.test
 */

import { describe, expect, it } from 'vitest';
import type { Grid } from '@/services/geo/grid.js';
import { maskOfRings } from '@/services/geo/polygon-mask.js';
import type { Bbox, MultiPolygonRings, Position } from '@/services/types.js';
import { drawn } from '../../helpers/cells.js';
import { seededRandom } from '../../helpers/random.js';

/** A grid over one box, or over the two parts of a box across the 180° meridian. */
function gridOver(bbox: Bbox, width: number, height: number, westWidth = width): Grid {
  const [west, south, east, north] = bbox;
  const parts =
    west <= east
      ? [{ bbox, column: 0, width }]
      : [
          { bbox: [west, south, 180, north] as const, column: 0, width: westWidth },
          {
            bbox: [-180, south, east, north] as const,
            column: westWidth,
            width: width - westWidth,
          },
        ];
  return { bbox, width, height, parts, pixelM: 1 };
}

const rectangle = (west: number, south: number, east: number, north: number): Position[] => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
  [west, south],
];

describe('maskOfRings', () => {
  // One cell is one degree, so centers lie at the halves.
  const grid = gridOver([0, 0, 8, 6], 8, 6);

  it('marks the cells whose center is inside', () => {
    const mask = maskOfRings(grid, [rectangle(1.4, 0.6, 5.4, 4.4)]);
    expect(drawn(mask, 8)).toEqual([
      '........',
      '........',
      '.####...',
      '.####...',
      '.####...',
      '........',
    ]);
  });

  it('marks a slanted shape row by row, with the north on top', () => {
    const mask = maskOfRings(grid, [
      [
        [0, 0],
        [6.8, 0],
        [0, 6.8],
        [0, 0],
      ],
    ]);
    // Inside where longitude and latitude add up to less than 6.8.
    expect(drawn(mask, 8)).toEqual([
      '#.......',
      '##......',
      '###.....',
      '####....',
      '#####...',
      '######..',
    ]);
  });

  it('leaves holes out, and marks an island inside a hole', () => {
    const rings = [rectangle(0, 0, 8, 6), rectangle(1, 1, 7, 5), rectangle(3, 2, 5, 4)];
    expect(drawn(maskOfRings(grid, rings), 8)).toEqual([
      '########',
      '#......#',
      '#..##..#',
      '#..##..#',
      '#......#',
      '########',
    ]);
  });

  it('counts a corner that lies on the line of the centers once', () => {
    const diamond: Position[] = [
      [4, 0],
      [8, 2.5],
      [4, 5],
      [0, 2.5],
      [4, 0],
    ];
    const marked = drawn(maskOfRings(grid, [diamond]), 8);
    expect(marked[3]).toBe('########');
    expect(marked[0]).toBe('........');
  });

  it('gives a cell on the border of two neighbors to one of them', () => {
    // The shared borders run through centers, 3.5 east and 2.5 north.
    const quarters = [
      rectangle(0, 0, 3.5, 2.5),
      rectangle(3.5, 0, 8, 2.5),
      rectangle(0, 2.5, 3.5, 6),
      rectangle(3.5, 2.5, 8, 6),
    ].map((ring) => maskOfRings(grid, [ring]));
    const holders = Array.from({ length: 48 }, (_, cell) =>
      quarters.reduce((sum, mask) => sum + (mask[cell] ?? 0), 0),
    );
    expect(holders).toEqual(Array(48).fill(1));
  });

  it('takes a ring that is not closed as closed', () => {
    const open = rectangle(1, 1, 3, 3).slice(0, -1);
    expect(maskOfRings(grid, [open])).toEqual(maskOfRings(grid, [rectangle(1, 1, 3, 3)]));
  });

  it('marks nothing without rings, and everything inside a ring around the grid', () => {
    expect(maskOfRings(grid, []).every((cell) => cell === 0)).toBe(true);
    expect(maskOfRings(grid, [rectangle(-9, -9, 9, 9)]).every((cell) => cell === 1)).toBe(true);
  });

  it.each([
    ['past 180', rectangle(178, 1, 183, 3)],
    ['past -180', rectangle(-182, 1, -177, 3)],
  ])('marks both parts of a grid across the meridian for a ring that runs on %s', (_, ring) => {
    // Columns from 176 to 180 and from -180 to -176.
    const across = gridOver([176, 0, -176, 4], 8, 4, 4);
    expect(drawn(maskOfRings(across, [ring]), 8)).toEqual([
      '........',
      '..#####.',
      '..#####.',
      '........',
    ]);
  });

  it('agrees with the winding angle around every center, for random shapes', () => {
    const random = seededRandom(7);
    let marked = 0;
    for (let shape = 0; shape < 60; shape++) {
      const across = shape % 3 === 0;
      const west = across ? 179.2 : random() * 300 - 170;
      const south = random() * 120 - 60;
      const bbox: Bbox = [west, south, across ? west + 1.7 - 360 : west + 1.7, south + 1.3];
      const grid = gridOver(bbox, 34, 23, 16);
      const rings = Array.from({ length: 1 + (shape % 4) }, () =>
        star(random, west + random() * 1.7, south + random() * 1.3),
      );
      const mask = maskOfRings(grid, rings);
      for (let row = 0; row < grid.height; row++) {
        const latitude = south + 1.3 - ((row + 0.5) * 1.3) / grid.height;
        for (const part of grid.parts) {
          const [partWest, , partEast] = part.bbox;
          for (let column = 0; column < part.width; column++) {
            const step = (partEast - partWest) / part.width;
            const place = partWest + (column + 0.5) * step;
            const center: Position = [place < west ? place + 360 : place, latitude];
            const cell = mask[row * grid.width + part.column + column];
            if (cell !== parityByAngle(center, rings)) {
              throw new Error(`Shape ${shape}, row ${row}, column ${part.column + column}`);
            }
            marked += cell;
          }
        }
      }
    }
    // The shapes cover a good part of the grids, so the comparison means something.
    expect(marked).toBeGreaterThan(5000);
  });
});

/** A closed star around a point, with corners at random distances. It never crosses itself. */
function star(random: () => number, longitude: number, latitude: number): Position[] {
  const corners = 3 + Math.floor(random() * 12);
  const ring = Array.from({ length: corners }, (_, corner): Position => {
    const angle = (2 * Math.PI * (corner + 0.8 * random())) / corners;
    const reach = 0.1 + 0.8 * random();
    return [longitude + reach * Math.cos(angle), latitude + reach * Math.sin(angle)];
  });
  return [...ring, ring[0]!];
}

/** 1 when the rings turn around a point an odd number of times. The angles from the point to the corners of a ring add up to one full turn, or to none. */
function parityByAngle([x, y]: Position, rings: MultiPolygonRings): 0 | 1 {
  let turns = 0;
  for (const ring of rings) {
    let sum = 0;
    for (const [index, [x2, y2]] of ring.entries()) {
      const [x1, y1] = ring.at(index - 1)!;
      const [ax, ay, bx, by] = [x1 - x, y1 - y, x2 - x, y2 - y];
      sum += Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
    }
    turns += Math.round(Math.abs(sum) / (2 * Math.PI));
  }
  return turns % 2 === 1 ? 1 : 0;
}
