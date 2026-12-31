/**
 * @fileoverview Tests of what a `source` input means: which sources are searched, in which order, how far around a date, and with which view.
 * @module tests/services/selection/search-scope.test
 */

import { describe, expect, it } from 'vitest';
import {
  defaultView,
  hasView,
  reachDays,
  sourceGroups,
} from '@/services/selection/search-scope.js';
import type { SceneSource, SourceChoice, View } from '@/services/types.js';

describe('the sources searched', () => {
  it('for auto are Sentinel-2 and then Landsat, from July 2015 on', () => {
    expect(sourceGroups('auto', 'natural', '2024-10-01')).toEqual([['sentinel-2'], ['landsat']]);
    expect(sourceGroups('auto', 'shortwave', '2015-07-01')).toEqual([['sentinel-2'], ['landsat']]);
  });

  it('for auto are Landsat alone before that', () => {
    expect(sourceGroups('auto', 'natural', '2015-06-30')).toEqual([['landsat']]);
    expect(sourceGroups('auto', 'infrared', '1984-07-01')).toEqual([['landsat']]);
  });

  it.each(['2024-10-01', '2003-05-31'])(
    'for auto with the radar view on %s are Sentinel-1',
    (day) => {
      expect(sourceGroups('auto', 'radar', day)).toEqual([['sentinel-1']]);
      expect(sourceGroups('auto', 'temperature', day)).toEqual([['landsat']]);
    },
  );

  it('for disaster_release are the four publishers together', () => {
    expect(sourceGroups('disaster_release', 'natural', '2024-10-01')).toEqual([
      ['vantor', 'maxar', 'planet', 'noaa'],
    ]);
  });

  it.each<SceneSource>([
    'sentinel-2',
    'landsat',
    'sentinel-1',
    'naip',
    'vantor',
    'maxar',
    'planet',
    'noaa',
    'openaerialmap',
  ])('for %s are that one alone, on any day', (source) => {
    expect(sourceGroups(source, 'natural', '1990-01-01')).toEqual([[source]]);
    expect(sourceGroups(source, 'natural', '2026-01-01')).toEqual([[source]]);
  });
});

describe('the days searched around a date', () => {
  it.each<SceneSource>(['sentinel-2', 'landsat', 'sentinel-1'])(
    'for %s are those the caller asked for',
    (source) => {
      expect(reachDays(source, 30)).toBe(30);
      expect(reachDays(source, 400)).toBe(400);
    },
  );

  it.each<SceneSource>(['naip', 'vantor', 'maxar', 'planet', 'noaa', 'openaerialmap'])(
    'for %s are 1,100, because it holds a few images of a place',
    (source) => {
      expect(reachDays(source, 30)).toBe(1100);
    },
  );
});

describe('the view', () => {
  it('shown without a choice is radar for Sentinel-1 and natural colors for everything else', () => {
    expect(defaultView('sentinel-1')).toBe('radar');
    const others: SourceChoice[] = ['auto', 'sentinel-2', 'landsat', 'naip', 'disaster_release'];
    expect(others.map(defaultView)).toEqual(others.map(() => 'natural'));
  });

  it.each<[SceneSource, View[]]>([
    ['sentinel-2', ['natural', 'infrared', 'shortwave']],
    ['landsat', ['natural', 'infrared', 'shortwave', 'temperature']],
    ['sentinel-1', ['radar']],
    ['naip', ['natural', 'infrared']],
    ['vantor', ['natural']],
    ['maxar', ['natural']],
    ['planet', ['natural']],
    ['noaa', ['natural']],
    ['openaerialmap', ['natural']],
  ])('of %s can be %j', (source, expected) => {
    const views: View[] = ['natural', 'infrared', 'shortwave', 'radar', 'temperature'];
    expect(views.filter((view) => hasView(source, view))).toEqual(expected);
  });
});
