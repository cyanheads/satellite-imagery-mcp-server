/**
 * @fileoverview Tests of what a pass shows of an area and of the figures made from it, on ten cells of one square kilometer in a row.
 * @module tests/mcp-server/tools/measure-area/ground.test
 */

import { describe, expect, it } from 'vitest';
import {
  changeBetween,
  figuresOf,
  type Ground,
  groundOf,
  layersOf,
  measureInput,
} from '@/mcp-server/tools/measure-area/ground.js';
import { measuredArea } from '@/mcp-server/tools/shared/measured-area.js';
import type { Measure, Terrain } from '@/services/types.js';
import { areaOf } from '../../../helpers/areas.js';
import { cellsOf } from '../../../helpers/cells.js';
import { gridAt } from '../../../helpers/grids.js';
import { storedByLandsat } from '../../../helpers/measuring.js';

/** Ten by one cells of 1 km. */
const GRID = gridAt([-0.4, 39.4], [10, 1], { eastM: 1000, southM: 1000 });
const SIDES = { widthKm: 10, heightKm: 1 };
const ROW = measuredArea(areaOf(GRID.bbox, SIDES), GRID);

type Source = 'landsat' | 'sentinel-2';

/** Codes of the class layers. The Landsat ones are values the USGS lists, for low cloud cover. */
const CODES: Record<Source, Record<string, number>> = {
  'sentinel-2': { land: 4, bare: 5, water: 6, snow: 11, cloud: 9, haze: 10, shadow: 3, none: 0 },
  landsat: {
    land: 21_824,
    bare: 21_824,
    water: 21_952,
    snow: 30_048,
    cloud: 22_280,
    haze: 21_828,
    shadow: 23_888,
    none: 1,
  },
};

/** One cell: its class, and the reflectance of the two bands of the measure. */
type Cell = readonly [name: string, first: number, second: number];

/** The ground of ten cells, as a source stores them. */
function ground(
  measure: Measure,
  source: Source,
  cells: readonly Cell[],
  terrain?: Terrain,
): Ground {
  const store = (reflectance: number) =>
    source === 'landsat' ? storedByLandsat(reflectance) : reflectance * 10_000;
  const classes = Uint16Array.from(cells, ([name]) => CODES[source][name] ?? 0);
  const bands = [
    Uint16Array.from(cells, ([, first]) => store(first)),
    Uint16Array.from(cells, ([, , second]) => store(second)),
  ];
  const stack = {
    bands: measure === 'snow' ? [classes] : [...bands, classes],
    grid: GRID,
    // A crop masks the cells without data.
    valid: Uint8Array.from(cells, ([name]) => (name === 'none' ? 0 : 1)),
  };
  return groundOf(measure, source, stack, ROW, terrain);
}

const BOTH = ['sentinel-2', 'landsat'] as const;

describe('what is read', () => {
  it('is two bands and the class layer, which comes last, or that layer alone for snow', () => {
    for (const source of BOTH) {
      expect(layersOf('vegetation', source)).toEqual(['nir', 'red', 'class']);
      expect(layersOf('open_water', source)).toEqual(['green', 'swir16', 'class']);
      expect(layersOf('snow', source)).toEqual(['class']);
    }
  });

  it('is measured on the pixels of the coarsest file used', () => {
    const pixelM = (source: Source) =>
      (['vegetation', 'open_water', 'snow'] as const).map(
        (measure) => measureInput(measure, source).pixelM,
      );
    expect(pixelM('sentinel-2')).toEqual([10, 20, 20]);
    expect(pixelM('landsat')).toEqual([30, 30, 30]);
  });
});

describe.each(BOTH)('one pass of %s', (source) => {
  it('counts open water on clear ground, and no snow, bright land, or cloud', () => {
    const shown = ground('open_water', source, [
      ['land', 0.05, 0.01], // Dark water that the class layer took for land.
      ['water', 0.05, 0.01],
      ['water', 0.3, 0.1], // Shallow water over white sand.
      ['bare', 0.3, 0.1], // Salt crust.
      ['snow', 0.6, 0.05],
      ['land', 0.1, 0.2],
      ['water', 0.05, 0.08], // Muddy water: the index is below 0.
      ['cloud', 0.05, 0.01],
      ['shadow', 0.05, 0.01],
      ['none', 0, 0],
    ]);
    // Seven of the ten cells are clear, and the first three of them are water.
    expect(figuresOf(shown, ROW)).toEqual({ clear_percent: 70, km2: 3, percent_of_clear: 42.9 });
  });

  it('says how much of the usual water was clear, whatever it showed there', () => {
    const shown = (occurrence: readonly number[]) =>
      figuresOf(
        ground(
          'open_water',
          source,
          [
            ['water', 0.05, 0.01],
            ['water', 0.05, 0.01],
            ['bare', 0.3, 0.4], // A shore that fell dry.
            ['cloud', 0.6, 0.5],
            ['shadow', 0.05, 0.01],
            ['none', 0, 0],
            ['land', 0.1, 0.2],
            ['land', 0.1, 0.2],
            ['cloud', 0.6, 0.5],
            ['cloud', 0.6, 0.5],
          ],
          { occurrence: Uint8Array.from(occurrence) },
        ),
        ROW,
      );
    // Three of the six cells that held water in half of the observations or more.
    expect(shown([100, 90, 50, 90, 90, 90, 49, 0, 49, 0])).toEqual({
      clear_percent: 50,
      km2: 2,
      percent_of_clear: 40,
      usual_water_clear_percent: 50,
    });
    // The record knows no such ground here.
    expect(shown([49, 0, 0, 0, 0, 0, 0, 0, 0, 0])).not.toHaveProperty('usual_water_clear_percent');
  });

  it('counts snow by the class layer alone', () => {
    const names = ['snow', 'snow', 'land', 'water', 'bare', 'cloud', 'haze', 'shadow', 'none'];
    const shown = ground(
      'snow',
      source,
      ['snow', ...names].map((name) => [name, 0, 0]),
    );
    // Three of the six clear cells.
    expect(figuresOf(shown, ROW)).toEqual({ clear_percent: 60, km2: 3, percent_of_clear: 50 });
  });

  it('takes the greenness of all clear ground, water and snow among it', () => {
    const shown = ground('vegetation', source, [
      ['water', 0.02, 0.06], // -0.5
      ['snow', 0.45, 0.55], // -0.1
      ['bare', 0.3, 0.2], // 0.2
      ['land', 0.35, 0.15], // 0.4
      ['land', 0.4, 0.1], // 0.6
      ['cloud', 0.9, 0.1],
      ['haze', 0.9, 0.1],
      ['shadow', 0.9, 0.1],
      ['none', 0, 0],
      ['none', 0, 0],
    ]);
    // Of five values the 10th percentile lies 0.4 of the way from the first to the second: -0.5 + 0.4 * 0.4.
    const { clear_percent, mean, median, p10, p90, ...others } = figuresOf(shown, ROW) ?? {};
    expect(others).toEqual({});
    expect(clear_percent).toBe(50);
    expect(mean).toBeCloseTo(0.12, 2);
    expect(median).toBeCloseTo(0.2, 2);
    expect(p10).toBeCloseTo(-0.34, 2);
    expect(p90).toBeCloseTo(0.52, 2);
  });
});

describe('figures', () => {
  /** Codes of the cells: `.` was not measured, `o` was clear, and `#` was counted. */
  const codes = (row: string): Ground => ({
    codes: Uint8Array.from(cellsOf([row], (symbol) => '.o#'.indexOf(symbol))),
  });

  it('do not exist for a pass that shows none of the area', () => {
    expect(figuresOf(codes('..........'), ROW)).toBeUndefined();
    expect(figuresOf({ ...codes('..........'), index: new Float32Array(10) }, ROW)).toBeUndefined();
  });

  it('are 0 when nothing was counted', () => {
    expect(figuresOf(codes('oooooooooo'), ROW)).toEqual({
      clear_percent: 100,
      km2: 0,
      percent_of_clear: 0,
    });
  });

  it('cover a geometry alone', () => {
    const [west, south, , north] = GRID.bbox;
    const east = west + (GRID.bbox[2] - west) * 0.4;
    const measured = measuredArea(
      areaOf(GRID.bbox, SIDES, {
        resolvedFrom: 'geometry',
        geometry: [
          [
            [west, south],
            [east, south],
            [east, north],
            [west, north],
            [west, south],
          ],
        ],
      }),
      GRID,
    );
    // The four cells in the west, of which three are clear and two counted.
    expect(figuresOf(codes('##o.######'), measured)).toEqual({
      clear_percent: 75,
      km2: 2,
      percent_of_clear: 66.7,
    });
  });

  it('of a change count the ground clear on both dates alone', () => {
    expect(changeBetween(codes('###ooo##..'), codes('..#o####oo'), ROW)).toEqual({
      common_clear_percent: 60,
      // Cells 3, 7, and 8 on the first date, and 3 and 5 to 8 on the last.
      from_km2: 3,
      to_km2: 5,
      change_km2: 2,
    });
    expect(changeBetween(codes('##########'), codes('#ooooooooo'), ROW)).toMatchObject({
      change_km2: -9,
    });
  });

  it('of a change do not exist without ground clear on both dates', () => {
    expect(changeBetween(codes('#####.....'), codes('.....#####'), ROW)).toBeUndefined();
  });

  it('of a change in greenness compare the medians of the common ground', () => {
    const green = (row: string, values: readonly number[]): Ground => ({
      ...codes(row),
      index: Float32Array.from(values, (value, cell) => (row[cell] === '.' ? Number.NaN : value)),
    });
    const first = green('oooooo....', [0.1, 0.1, 0.1, 0.1, 0.7, 0.7, 0, 0, 0, 0]);
    const last = green('...ooooooo', [0, 0, 0, 0.5, 0.5, 0.2, 0.9, 0.9, 0.9, 0.9]);
    // Common are the fourth, fifth, and sixth cell: 0.1, 0.7, 0.7 and 0.5, 0.5, 0.2.
    const change = changeBetween(first, last, ROW);
    expect(change).toEqual({ common_clear_percent: 30, median_change: -0.2 });
  });
});
