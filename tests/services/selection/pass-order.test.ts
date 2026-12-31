/**
 * @fileoverview Tests of the orders in which passes are read.
 * @module tests/services/selection/pass-order.test
 */

import { describe, expect, it } from 'vitest';
import { sharperThan } from '@/mcp-server/tools/get-image/sharper.js';
import { reachedPartHint } from '@/mcp-server/tools/shared/picture-notices.js';
import { groupPasses } from '@/services/catalog/pass-grouping.js';
import { ringOfBox } from '@/services/geo/footprint.js';
import {
  clearestWithinFirst,
  coverByOutline,
  coveringFirst,
  isLikelyToCover,
  nearestFirst,
  partReached,
} from '@/services/selection/pass-order.js';
import type {
  Bbox,
  CatalogRecord,
  Pass,
  Position,
  ResolvedArea,
  SceneSource,
} from '@/services/types.js';
import { areaOf } from '../../helpers/areas.js';
import { recordedItem, recordFrom } from '../../helpers/catalog.js';

/** Around Paiporta, Spain. 0.016 degrees wide, so that a column of the 16 by 16 points a share is counted on is 0.001 degrees. */
const BOX: Bbox = [-0.424, 39.41, -0.408, 39.426];
const AREA = areaOf(BOX, { widthKm: 1.4, heightKm: 1.8 });

const [LANDSAT] = groupPasses(
  [recordFrom(recordedItem('landsat'))],
  'landsat',
  'planetary_computer',
  AREA,
);

/** A pass at a time, with the provider's cloud figure. */
function passAt(takenAt: string, sceneCloudPercent?: number): Pass {
  const { sceneCloudPercent: _, ...pass } = LANDSAT!;
  return {
    ...pass,
    sceneId: `landsat/${takenAt}`,
    takenAt,
    ...(sceneCloudPercent !== undefined && { sceneCloudPercent }),
  };
}

/** A pass whose one record has this outline. */
function outlinedBy(...ring: Position[]): Pass {
  const [record] = LANDSAT!.records;
  return { ...LANDSAT!, records: [{ ...record!, footprint: [ring] }] };
}

/** A pass whose one record has the outline of a box. */
const boxed = (bbox: Bbox): Pass => outlinedBy(...ringOfBox(bbox));

describe('the part of an area that a pass reaches', () => {
  it('does not recommend a smaller area from a NOAA tile boundary that may be transparent', () => {
    const flight = { ...boxed([-0.424, 39.41, -0.416, 39.426]), source: 'noaa' as const };
    expect(reachedPartHint(flight, AREA)).toEqual({});
    const lookup = { failed: [], passes: [flight] };
    expect(sharperThan(60, lookup, AREA)).toMatchObject([{ covers_area_percent: 50 }]);
    expect(
      sharperThan(60, lookup, AREA, [{ pass: flight, check: { covers: 0, suppliers: [] } }]),
    ).toEqual([]);
  });

  it('is the box of an upload too small to show in the area', () => {
    const drone = boxed([-0.4201, 39.4152, -0.4199, 39.4155]);
    expect(partReached(drone, AREA)).toEqual([-0.4201, 39.4152, -0.4199, 39.4155]);
    // A named pass can still offer a smaller box when it is too small for the sharper list.
    expect(reachedPartHint(drone, AREA).recovery?.hint).toContain(
      'Pass bbox as [-0.4201, 39.4152, -0.4199, 39.4155], without the other area fields',
    );
    const lookup = { failed: [], passes: [{ ...drone, source: 'naip' as const }] };
    expect(coverByOutline(drone, AREA)).toBe(0);
    expect(sharperThan(60, lookup, AREA)).toEqual([]);
  });

  it('ends at the edge of the area', () => {
    expect(partReached(boxed([-0.5, 39.42, -0.41, 39.5]), AREA)).toEqual([
      -0.424, 39.42, -0.41, 39.426,
    ]);
  });

  it('is what a scene holds whose edge runs aslant through the area, not the box of the scene', () => {
    // The edge climbs by one degree of latitude for each of longitude and enters the area at its south side.
    const scene = outlinedBy([-1, 38.824], [0, 39.824], [0, 38], [-1, 38], [-1, 38.824]);
    expect(partReached(scene, AREA)).toEqual([-0.414, 39.41, -0.408, 39.416]);
  });

  it('is found on both sides of the 180° meridian', () => {
    const area = areaOf([179.9, 10, -179.9, 10.2], { widthKm: 21.9, heightKm: 22.1 });
    expect(partReached(boxed([-179.99, 10.1, -179.95, 10.15]), area)).toEqual([
      -179.99, 10.1, -179.95, 10.15,
    ]);
    expect(partReached(boxed([179.95, 10.1, 180.05, 10.15]), area)).toEqual([
      179.95, 10.1, -179.95, 10.15,
    ]);
  });

  it('is not given for a pass over the whole area, nor for one beside it', () => {
    expect(partReached(boxed([-0.5, 39.3, -0.3, 39.5]), AREA)).toBeUndefined();
    expect(partReached(boxed([-0.408, 39.41, -0.3, 39.426]), AREA)).toBeUndefined();
    expect(reachedPartHint(boxed([-0.5, 39.3, -0.3, 39.5]), AREA)).toEqual({});
  });

  it('is not given when its box is nearly the area, whose gaps then lie inside it', () => {
    // Half of the area, on one side of its diagonal.
    const half = outlinedBy([-0.424, 39.41], [-0.408, 39.426], [-0.408, 39.41], [-0.424, 39.41]);
    expect(coverByOutline(half, AREA)).toBeCloseTo(50, -1);
    expect(partReached(half, AREA)).toBeUndefined();
  });
});

const timesOf = (passes: Pass[]) => passes.map(({ takenAt }) => takenAt);

/** October 29 and 30, both whole. */
const DAYS = { from: '2024-10-29', to: '2024-10-30' };

describe('nearest first', () => {
  it('counts the time to the edge of the days asked for, on either side', () => {
    const passes = [
      '2024-10-27T10:51:09Z', // 37 h 9 min before October 29 begins
      '2024-11-01T10:37:22Z', // 34 h 37 min after October 30 ends
      '2024-10-28T12:00:00Z', // 12 h before
      '2024-10-31T10:00:00Z', // 10 h after
      '2024-10-29T10:51:09Z', // within
    ].map((time) => passAt(time));
    expect(timesOf(nearestFirst(passes, DAYS))).toEqual([
      '2024-10-29T10:51:09Z',
      '2024-10-31T10:00:00Z',
      '2024-10-28T12:00:00Z',
      '2024-11-01T10:37:22Z',
      '2024-10-27T10:51:09Z',
    ]);
  });

  it('keeps the given order of passes within the days, from the first second to the last', () => {
    const times = ['2024-10-30T23:59:59Z', '2024-10-29T00:00:00Z', '2024-10-30T10:51:09Z'];
    expect(
      timesOf(
        nearestFirst(
          times.map((time) => passAt(time)),
          DAYS,
        ),
      ),
    ).toEqual(times);
  });

  it('leaves the list it was given as it is', () => {
    const passes = [passAt('2024-10-20T10:00:00Z'), passAt('2024-10-29T10:00:00Z')];
    const given = [...passes];
    nearestFirst(passes, DAYS);
    expect(passes).toEqual(given);
  });
});

describe('clearest within the days first', () => {
  it("goes by the provider's cloud figure, and puts passes without one last", () => {
    const passes = [
      passAt('2024-10-29T10:00:00Z'),
      passAt('2024-10-29T11:00:00Z', 61.2),
      passAt('2024-10-30T10:00:00Z', 0),
      passAt('2024-10-30T11:00:00Z', 1.69),
    ];
    expect(timesOf(clearestWithinFirst(passes, DAYS))).toEqual([
      '2024-10-30T10:00:00Z',
      '2024-10-30T11:00:00Z',
      '2024-10-29T11:00:00Z',
      '2024-10-29T10:00:00Z',
    ]);
  });

  it('puts passes outside the days after all of them, by distance and not by cloud', () => {
    const passes = [
      passAt('2024-11-05T10:00:00Z', 0),
      passAt('2024-10-31T10:00:00Z', 90),
      passAt('2024-10-28T18:00:00Z', 99),
      passAt('2024-10-29T10:00:00Z', 100),
    ];
    expect(timesOf(clearestWithinFirst(passes, DAYS))).toEqual([
      '2024-10-29T10:00:00Z',
      '2024-10-28T18:00:00Z',
      '2024-10-31T10:00:00Z',
      '2024-11-05T10:00:00Z',
    ]);
  });
});

/** An outline over the area from its west edge on, a number of its 16 columns wide. */
const columns = (count: number, first = 0): Bbox => [
  BOX[0] + first * 0.001,
  BOX[1],
  BOX[0] + (first + count) * 0.001,
  BOX[3],
];

/** A pass of records with these outlines. */
function passOver(source: SceneSource, name: string, ...boxes: Bbox[]): Pass {
  const recorded = { landsat: 'landsat', maxar: 'maxar', naip: 'naipWest' } as const;
  const key = recorded[source as keyof typeof recorded];
  const records = boxes.map(
    (bbox): CatalogRecord =>
      recordFrom(recordedItem(key, { bbox: [...bbox], geometry: undefined })),
  );
  return { ...LANDSAT!, source, sceneId: name, records };
}

describe('whether a pass is likely to cover the area', () => {
  it('takes nine tenths of it, the share a usable pass covers', () => {
    // 15 of 16 columns are 93.75% and 14 are 87.5%.
    expect(isLikelyToCover(passOver('maxar', 'a', columns(15)), AREA)).toBe(true);
    expect(isLikelyToCover(passOver('maxar', 'b', columns(14)), AREA)).toBe(false);
  });

  it('adds up the ground of its records, and counts ground under two of them once', () => {
    expect(isLikelyToCover(passOver('maxar', 'a', columns(8), columns(8, 8)), AREA)).toBe(true);
    expect(isLikelyToCover(passOver('maxar', 'b', columns(8), columns(8, 4)), AREA)).toBe(false);
  });

  it('goes by the geometry of the area when it has one', () => {
    const [west, south, , north] = BOX;
    const quarter: ResolvedArea = {
      ...AREA,
      geometry: [
        [
          [west, south],
          [west + 0.004, south],
          [west + 0.004, north],
          [west, north],
          [west, south],
        ],
      ],
    };
    const pass = passOver('maxar', 'a', columns(5));
    expect(isLikelyToCover(pass, quarter)).toBe(true);
    expect(isLikelyToCover(pass, AREA)).toBe(false);
  });
});

describe('covering first', () => {
  it('moves passes of occasional sources that miss much of the area to the end, and keeps the order otherwise', () => {
    const passes = [
      passOver('maxar', 'corner', columns(2)),
      passOver('naip', 'half', columns(8)),
      passOver('maxar', 'whole', columns(16)),
      passOver('naip', 'also whole', columns(16)),
    ];
    expect(coveringFirst(passes, AREA).map(({ sceneId }) => sceneId)).toEqual([
      'whole',
      'also whole',
      'corner',
      'half',
    ]);
  });

  it('leaves passes of regular sources where they are, whatever their outline', () => {
    const passes = [
      passOver('landsat', 'edge of a scene', columns(2)),
      passOver('maxar', 'corner', columns(2)),
      passOver('landsat', 'whole', columns(16)),
    ];
    expect(coveringFirst(passes, AREA).map(({ sceneId }) => sceneId)).toEqual([
      'edge of a scene',
      'whole',
      'corner',
    ]);
  });
});
