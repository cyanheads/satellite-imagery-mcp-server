/**
 * @fileoverview Tests of the orders in which passes are read.
 * @module tests/services/selection/pass-order.test
 */

import { describe, expect, it } from 'vitest';
import { groupPasses } from '@/services/catalog/pass-grouping.js';
import {
  clearestWithinFirst,
  coveringFirst,
  isLikelyToCover,
  nearestFirst,
} from '@/services/selection/pass-order.js';
import type { Bbox, CatalogRecord, Pass, ResolvedArea, SceneSource } from '@/services/types.js';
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
