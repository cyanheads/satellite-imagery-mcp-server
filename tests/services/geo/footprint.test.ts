/**
 * @fileoverview Tests of outlines of catalog items: reading them, matching them with an area, and sharing an area out among them.
 * @module tests/services/geo/footprint.test
 */

import { describe, expect, it } from 'vitest';
import {
  boxOf,
  footprintOf,
  ringOfBox,
  searchBoxes,
  suppliedShares,
  touchesArea,
} from '@/services/geo/footprint.js';
import type { Bbox, MultiPolygonRings, Position } from '@/services/types.js';
import { areaOf } from '../../helpers/areas.js';
import { countingReads, meetSomewhere, wavyRing } from '../../helpers/outlines.js';
import { seededRandom } from '../../helpers/random.js';

const SIZE = { widthKm: 10, heightKm: 10 };
const boxed = (...bbox: Bbox) => areaOf(bbox, SIZE);
const ring = (...bbox: Bbox): Position[] => ringOfBox(bbox);
const shaped = (geometry: MultiPolygonRings, ...bbox: Bbox) => areaOf(bbox, SIZE, { geometry });

describe('reading an outline', () => {
  const outer = ring(0, 0, 10, 10);
  const hole = ring(4, 4, 6, 6);
  const island = ring(20, 0, 21, 1);

  it('takes every ring of a polygon and of a multipolygon', () => {
    expect(footprintOf([outer, hole])).toEqual([outer, hole]);
    expect(footprintOf([[outer, hole], [island]])).toEqual([outer, hole, island]);
  });

  it('takes the first two numbers of a position with a height', () => {
    expect(footprintOf([outer.map(([x, y]) => [x, y, 120])])).toEqual([outer]);
  });

  it.each([
    ['nothing', []],
    ['an empty polygon', [[]]],
    [
      'two positions',
      [
        [
          [0, 0],
          [1, 1],
        ],
      ],
    ],
    ['text', ['0 0', '1 1', '2 2']],
    [
      'positions of text',
      [
        [
          ['0', '0'],
          ['1', '1'],
          ['2', '2'],
        ],
      ],
    ],
  ])('gives undefined for %s', (_, coordinates) => {
    expect(footprintOf(coordinates)).toBeUndefined();
  });

  it('joins a ring that jumps over the 180° meridian', () => {
    const jumping = [
      [179, -17],
      [-179, -17],
      [-179, -16],
      [179, -16],
      [179, -17],
    ];
    expect(footprintOf([jumping])).toEqual([ring(179, -17, 181, -16)]);
    expect(footprintOf([jumping.map(([x = 0, y]) => [-x, y])])).toEqual([
      [
        [-179, -17],
        [-181, -17],
        [-181, -16],
        [-179, -16],
        [-179, -17],
      ],
    ]);
  });

  it('lays the parts of a scene cut at the meridian side by side', () => {
    const [west, east] = [ring(179, -17, 180, -16), ring(-180, -17, -179, -16)];
    expect(footprintOf([[west], [east]])).toEqual([west, ring(180, -17, 181, -16)]);
  });
});

describe('the box of a record', () => {
  it('keeps a valid crossing wider than the outline', () => {
    expect(boxOf([ring(179, -17, 181, -16)], [178, -18, -178, -15])).toEqual([178, -18, -178, -15]);
  });

  it('takes both axes from the outline when latitudes are reversed', () => {
    expect(
      boxOf(
        [ring(-13.2996055, 8.3971738, -13.1247257, 8.5004312)],
        [-13.2991565, 8.5004312, -13.1252206, 8.3971738],
      ),
    ).toEqual([-13.2996055, 8.3971738, -13.1247257, 8.5004312]);
  });

  it('is the one of the catalog', () => {
    expect(boxOf([ring(0, 0, 1, 1)], [0, 0, 1.1, 1.1])).toEqual([0, 0, 1.1, 1.1]);
  });

  it('comes from the outline when the catalog gives none, or one around the globe', () => {
    const outline = [ring(179, -17, 181, -16)];
    expect(boxOf(outline, undefined)).toEqual([179, -17, -179, -16]);
    expect(boxOf(outline, [-180, -17, 180, -16])).toEqual([179, -17, -179, -16]);
  });

  it('brings a box past 180 or -180 back, with west above east', () => {
    expect(boxOf([], [179.239, -17.2, 180.276, -16.6])).toEqual([
      179.239,
      -17.2,
      expect.closeTo(-179.724, 9),
      -16.6,
    ]);
    expect(boxOf([], [-180.5, -17.2, -179.5, -16.6])).toEqual([179.5, -17.2, -179.5, -16.6]);
  });
});

describe('the boxes to search', () => {
  it('are the area alone away from the meridian', () => {
    expect(searchBoxes(boxed(-0.4259, 39.4128, -0.4017, 39.4367))).toEqual([
      [-0.4259, 39.4128, -0.4017, 39.4367],
    ]);
  });

  it('are two for an area across it, one in each frame', () => {
    expect(searchBoxes(boxed(179.5, -17, -179.5, -16))).toEqual([
      [179.5, -17, 180.5, -16],
      [-180.5, -17, -179.5, -16],
    ]);
  });

  it('are two within a scene of it, on either side', () => {
    // 300 km at 17° S are 300 / (111.32 × cos 17°) = 2.82 degrees.
    expect(searchBoxes(boxed(177, -17, 177.2, -16.9))).toEqual([
      [177, -17, 177.2, -16.9],
      [-183, -17, expect.closeTo(-182.8, 9), -16.9],
    ]);
    expect(searchBoxes(boxed(-177.2, -17, -177.19, -16.9))).toHaveLength(2);
    expect(searchBoxes(boxed(177, -17, 177.17, -16.9))).toHaveLength(1);
    expect(searchBoxes(boxed(-177.17, -17, -177, -16.9))).toHaveLength(1);
  });

  it('reach further in degrees toward a pole', () => {
    // At 70° N the same 300 km are 7.88 degrees.
    expect(searchBoxes(boxed(172.1, 69.9, 172.2, 70))).toHaveLength(2);
    expect(searchBoxes(boxed(172, 69.9, 172.1, 70))).toHaveLength(1);
  });
});

describe('touching an area', () => {
  const area = boxed(10, 50, 11, 51);
  const touches = touchesArea(area);

  it.each<[name: string, outline: Bbox, expected: boolean]>([
    ['the same box', [10, 50, 11, 51], true],
    ['a box around it', [0, 40, 20, 60], true],
    ['a box inside it', [10.4, 50.4, 10.6, 50.6], true],
    ['a cross over it without a corner inside', [10.4, 40, 10.6, 60], true],
    ['a box that shares an edge', [11, 50, 12, 51], true],
    ['a box that shares a corner', [11, 51, 12, 52], true],
    ['a box beside it', [11.01, 50, 12, 51], false],
    ['a box below it', [10, 48, 11, 49.99], false],
  ])('%s: %s is %s', (_, outline, expected) => {
    expect(touches([ring(...outline)])).toBe(expected);
  });

  it('a slanted scene misses ground in the corner of its box', () => {
    const slanted: Position[] = [
      [10, 45],
      [20, 45],
      [20, 60],
      [10, 45],
    ];
    expect(touches([slanted])).toBe(false);
    expect(touchesArea(boxed(18, 46, 19, 47))([slanted])).toBe(true);
  });

  it('an area inside a hole is not touched, and one over its edge is', () => {
    const holed = [ring(0, 40, 20, 60), ring(9, 49, 12, 52)];
    expect(touches(holed)).toBe(false);
    expect(touchesArea(boxed(11, 50, 13, 51))(holed)).toBe(true);
  });

  it('any one part is enough', () => {
    const [far, near] = [ring(60, 0, 61, 1), ring(10.4, 50.4, 10.6, 50.6)];
    expect(touches([far, near])).toBe(true);
    expect(touches([near, far])).toBe(true);
    expect(touches([far])).toBe(false);
  });

  it('counts the geometry of the area, not its box', () => {
    const corner: Position[] = [
      [10, 50],
      [10.2, 50],
      [10, 50.2],
      [10, 50],
    ];
    const target = shaped([corner], 10, 50, 11, 51);
    expect(touchesArea(target)([ring(10.5, 50.5, 11, 51)])).toBe(false);
    expect(touchesArea(target)([ring(10, 50, 10.1, 50.1)])).toBe(true);
  });

  it.each<[name: string, outline: Bbox]>([
    ['past 180', [179, -17, 181, -16]],
    ['past -180', [-181, -17, -179, -16]],
  ])('a scene stored %s touches areas on both sides of the meridian', (_, outline) => {
    const footprint = [ring(...outline)];
    expect(touchesArea(boxed(179.8, -16.6, 179.9, -16.5))(footprint)).toBe(true);
    expect(touchesArea(boxed(-179.9, -16.6, -179.8, -16.5))(footprint)).toBe(true);
    expect(touchesArea(boxed(179.9, -16.6, -179.9, -16.5))(footprint)).toBe(true);
    expect(touchesArea(boxed(178, -16.6, 178.5, -16.5))(footprint)).toBe(false);
    expect(touchesArea(boxed(-178.5, -16.6, -178, -16.5))(footprint)).toBe(false);
  });

  it.each<[where: string, longitude: number]>([
    ['away from the 180° meridian', 10],
    ['at the 180° meridian', 180],
  ])('%s is what comparing every edge with every other one gives', (_, longitude) => {
    const random = seededRandom(20_261_224);
    const between = (from: number, to: number) => from + random() * (to - from);
    const outlineAround = (reach: number, most: number): MultiPolygonRings => {
      const center: Position = [longitude + between(-reach, reach), between(49, 51)];
      const size = between(0.05, 1);
      const outer = wavyRing(random, center, size, Math.round(between(3, most)));
      // Every third outline has a hole, and every third a second part.
      const kind = Math.floor(between(0, 3));
      if (kind === 1) return [outer, wavyRing(random, center, size * 0.4, 7)];
      if (kind === 2) return [outer, wavyRing(random, [center[0] + 2, center[1]], size, 9)];
      return [outer];
    };
    const answers = Array.from({ length: 300 }, () => {
      const geometry = outlineAround(0.8, 300);
      const footprint = outlineAround(1.5, 40);
      const turns = longitude === 180 ? Math.floor(between(-1, 2)) * 360 : 0;
      const stored = footprint.map((one) => one.map(([x, y]): Position => [x + turns, y]));
      const expected = meetSomewhere(geometry, stored);
      expect(touchesArea(shaped(geometry, 0, 0, 1, 1))(stored)).toBe(expected);
      return expected;
    });
    // Both answers come often.
    expect(answers.filter(Boolean).length).toBeGreaterThan(60);
    expect(answers.filter((answer) => !answer).length).toBeGreaterThan(60);
  });

  it('reads the outline of the area once, however many scenes run around it or beside it', () => {
    const { reads, ring: counted } = countingReads(
      wavyRing(seededRandom(1), [10.5, 50.5], 0.4, 2000),
    );
    const touches = touchesArea(shaped([counted], 10.1, 50.1, 10.9, 50.9));
    const before = reads();
    // It runs along two sides of the area, so the two boxes meet and the outlines do not.
    const beside: Position[] = [
      [9, 49],
      [12, 49],
      [12, 52],
      [11.5, 52],
      [11.5, 49.5],
      [9, 49.5],
      [9, 49],
    ];
    for (let scene = 0; scene < 100; scene++) {
      expect(touches([ring(9, 49, 12, 52)])).toBe(true);
      expect(touches([beside])).toBe(false);
    }
    // Far fewer than the 2,001 positions for each of the 200 scenes: only where the ring begins is compared.
    expect(reads() - before).toBeLessThanOrEqual(200 * 20);
  });
});

describe('the shares of an area', () => {
  // The lattice has 16 points a side, so shares cut on eighths are exact.
  const area = boxed(0, 0, 8, 8);

  it('go to the first outline that holds the ground', () => {
    const [left, whole] = [ring(0, 0, 2, 8), ring(0, 0, 8, 8)];
    expect(suppliedShares([[left], [whole]], area)).toEqual([0.25, 0.75]);
    expect(suppliedShares([[whole], [left]], area)).toEqual([1, 0]);
  });

  it('leave out holes and ground nobody holds', () => {
    const holed = [ring(0, 0, 4, 8), ring(0, 0, 2, 8)];
    expect(suppliedShares([holed], area)).toEqual([0.25]);
  });

  it('are counted over the geometry of the area', () => {
    const target = shaped([ring(0, 0, 4, 8)], 0, 0, 8, 8);
    expect(suppliedShares([[ring(0, 0, 2, 8)], [ring(4, 0, 8, 8)]], target)).toEqual([0.5, 0]);
  });

  it('are 0 for a geometry between the points', () => {
    const sliver = shaped([ring(0.01, 0.01, 0.02, 0.02)], 0, 0, 8, 8);
    expect(suppliedShares([[ring(0, 0, 8, 8)]], sliver)).toEqual([0]);
  });

  it('are right across the meridian, whichever way the outlines are stored', () => {
    const taveuni = boxed(179, -17, -179, -15);
    const west = [ring(178, -17, 180, -15)];
    const east = [ring(-180, -17, -178, -15)];
    expect(suppliedShares([west, east], taveuni)).toEqual([0.5, 0.5]);
    expect(suppliedShares([[ring(-182, -17, -180, -15)], east], taveuni)).toEqual([0.5, 0.5]);
  });

  it('cover a geometry across the meridian', () => {
    const geometry = [ring(-180, -17, -179, -15)];
    const area = shaped(geometry, 179, -17, -179, -15);
    expect(suppliedShares([[ring(180, -17, 180.5, -15)], geometry], area)).toEqual([0.5, 0.5]);
  });

  it('read the geometry of the area for the first pass alone', () => {
    const { reads, ring: counted } = countingReads(ring(0, 0, 4, 8));
    const target = shaped([counted], 0, 0, 8, 8);
    const scene = [[ring(0, 0, 2, 8)]];
    expect(suppliedShares(scene, target)).toEqual([0.5]);
    const before = reads();
    for (let pass = 0; pass < 50; pass++) expect(suppliedShares(scene, target)).toEqual([0.5]);
    expect(reads()).toBe(before);
  });
});
