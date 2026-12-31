/**
 * @fileoverview Landsat surface temperature validity, colors and statistics over the intersection of two dates.
 * @module tests/services/raster/temperature.test
 */
import { describe, expect, it } from 'vitest';
import { changeBetween, figuresOf } from '@/mcp-server/tools/measure-area/ground.js';
import { measuredArea } from '@/mcp-server/tools/shared/measured-area.js';
import { paintTemperature, thermalGround } from '@/services/raster/temperature.js';
import { areaOf } from '../../helpers/areas.js';
import { gridAt } from '../../helpers/grids.js';

const grid = gridAt([-0.4, 39.4], [10, 1], { eastM: 1000, southM: 1000 });
const area = measuredArea(areaOf(grid.bbox, { widthKm: 10, heightKm: 1 }), grid);
const valid = new Uint8Array(10).fill(1);
const clear = 21824;

describe('Landsat thermal samples', () => {
  it('excludes zero fill, clouds, haze, shadow, QA fill, the crop mask and cells outside the polygon', () => {
    const classes = Uint16Array.of(
      clear,
      21952,
      30048,
      clear,
      22280,
      21828,
      23888,
      1,
      clear,
      clear,
    );
    const raw = Uint16Array.of(30000, 40000, 50000, 0, 44000, 44000, 44000, 44000, 44000, 44000);
    const stack = { grid, bands: [raw, classes], valid: valid.with(8, 0) };
    const ground = thermalGround(stack, valid.with(9, 0));
    expect([...ground.codes]).toEqual([1, 1, 1, 0, 0, 0, 0, 0, 0, 0]);
    expect(figuresOf(ground, area)).toEqual({
      clear_percent: 30,
      mean_c: 12.57,
      median_c: 12.57,
      p10_c: -14.77,
      p90_c: 39.91,
    });
    const rgb = paintTemperature(stack);
    expect([...rgb.slice(0, 9)]).toEqual([49, 54, 149, 171, 217, 233, 244, 109, 67]);
    expect([...rgb.slice(9, 27)]).toEqual(Array(18).fill(40));
  });
  it('subtracts medians of only the common valid surface and omits change over disjoint ground', () => {
    const classes = new Uint16Array(10).fill(clear);
    const ground = (...raw: number[]) =>
      thermalGround({ bands: [Uint16Array.from(raw), classes], valid });
    const first = ground(31000, 44000, 0, 0, 0, 0, 0, 0, 0, 0);
    const last = ground(0, 45000, 56000, 0, 0, 0, 0, 0, 0, 0);
    expect(changeBetween(first, last, area)).toEqual({
      common_clear_percent: 10,
      median_change_c: 3.42,
    });
    const separate = ground(0, 0, 46000, 0, 0, 0, 0, 0, 0, 0);
    expect(changeBetween(first, separate, area)).toBeUndefined();
    const fill = ground(0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    expect(figuresOf(fill, area)).toBeUndefined();
  });
});
