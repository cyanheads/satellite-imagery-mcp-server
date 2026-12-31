/**
 * @fileoverview Tests of what each view is made of and of the pictures painted from merged layers.
 * @module tests/services/pixels/view-painting.test
 */

import { describe, expect, it } from 'vitest';
import type { Grid } from '@/services/geo/grid.js';
import { channelLimits, layersOfView, paintView } from '@/services/pixels/view-painting.js';
import type { BandValues, LayerName, SceneSource, View } from '@/services/types.js';

/** A row of pixels. Its place on the ground does not matter here. */
const stackOf = (...bands: BandValues[]) => {
  const width = bands[0]?.length ?? 0;
  const grid: Grid = { bbox: [0, 0, 1, 1], width, height: 1, parts: [], pixelM: 10 };
  return { bands, grid, valid: new Uint8Array(width).fill(1) };
};

/** The painted pixels as red, green, and blue. */
function paint(
  source: SceneSource,
  view: Exclude<View, 'temperature'>,
  ...bands: BandValues[]
): number[][] {
  const rgb = [...paintView(source, view, stackOf(...bands))];
  return Array.from({ length: rgb.length / 3 }, (_, pixel) => rgb.slice(3 * pixel, 3 * pixel + 3));
}

describe('the layers of a view', () => {
  it.each<[SceneSource, Exclude<View, 'temperature'>, LayerName[]]>([
    ['sentinel-2', 'natural', ['visual']],
    ['sentinel-2', 'infrared', ['nir', 'red', 'green']],
    ['sentinel-2', 'shortwave', ['swir22', 'nir_narrow', 'red']],
    ['landsat', 'natural', ['red', 'green', 'blue']],
    ['landsat', 'infrared', ['nir', 'red', 'green']],
    ['naip', 'natural', ['visual']],
    ['naip', 'infrared', ['visual']],
    ['sentinel-1', 'radar', ['vv']],
    ['openaerialmap', 'natural', ['visual']],
  ])('%s in %s: %j', (source, view, layers) => {
    expect(layersOfView(source, view)).toEqual(layers);
  });
});

describe('the stored values shown as black and white', () => {
  const infrared = { layer: 'nir', lo: 0, hi: 0.5 } as const;

  it('are ten thousandths of reflectance for Sentinel-2, moved by the offset', () => {
    expect(channelLimits('sentinel-2', infrared)).toEqual([0, 5000]);
    expect(channelLimits('sentinel-2', infrared, 1000)).toEqual([1000, 6000]);
  });

  it('follow the scale and the shift of Landsat', () => {
    // 0.2 / 0.0000275 = 7272.7 and 0.7 / 0.0000275 = 25454.5
    expect(channelLimits('landsat', infrared)).toEqual([7273, 25_455]);
  });

  it('are decibels for radar', () => {
    expect(channelLimits('sentinel-1', { layer: 'vv', lo: -22, hi: 0 })).toEqual([-22, 0]);
  });
});

describe('a painted picture', () => {
  it('shows a true color image unchanged', () => {
    const [red, green, blue] = [
      Uint8Array.of(0, 200),
      Uint8Array.of(10, 255),
      Uint8Array.of(20, 1),
    ];
    expect(paint('sentinel-2', 'natural', red, green, blue)).toEqual([
      [0, 10, 20],
      [200, 255, 1],
    ]);
  });

  it('stretches Sentinel-2 bands without their offset, each between its own limits', () => {
    // Half of 5000 and of 3000 is 127.5, whose fraction is cut off.
    const nir = Uint16Array.of(0, 2500, 5000, 9000);
    const red = Uint16Array.of(0, 1500, 3000, 9000);
    const green = Uint16Array.of(0, 750, 3000, 0);
    expect(paint('sentinel-2', 'infrared', nir, red, green)).toEqual([
      [0, 0, 0],
      [127, 127, 63],
      [255, 255, 255],
      [255, 255, 0],
    ]);
  });

  it('shows Landsat pixels without data, stored as 0, in black', () => {
    const band = Uint16Array.of(0, 7273, 20_211);
    expect(paint('landsat', 'natural', band, band, band)).toEqual([
      [0, 0, 0],
      [0, 0, 0],
      [255, 255, 255],
    ]);
  });

  it('shows radar power in decibels as one gray, and power of 0 or below in black', () => {
    // 0.1 is -10 dB, 12/22 of the way: 139.09. 0.01 is -20 dB, 2/22: 23.18.
    const power = Float32Array.of(1, 0.1, 0.01, 0.001, 0, -1);
    expect(paint('sentinel-1', 'radar', power).map(([red]) => red)).toEqual([
      255, 139, 23, 0, 0, 0,
    ]);
    expect(paint('sentinel-1', 'radar', Float32Array.of(0.1))).toEqual([[139, 139, 139]]);
  });
});
