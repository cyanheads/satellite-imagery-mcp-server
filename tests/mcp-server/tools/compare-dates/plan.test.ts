/**
 * @fileoverview Tests of the plan of a comparison: which sources are searched, which view is shown, and which sides cannot be compared.
 * @module tests/mcp-server/tools/compare-dates/plan.test
 */

import { describe, expect, it } from 'vitest';
import { mismatchOf, planOf, type Wanted } from '@/mcp-server/tools/compare-dates/plan.js';
import type { BothSides, Side } from '@/mcp-server/tools/compare-dates/sides.js';
import type { Pass, SceneSource } from '@/services/types.js';

const EVENT: Side = { by: 'event' };
const passOf = (source: SceneSource, relativeOrbit?: number): Side => ({
  by: 'scene',
  pass: { sceneId: `${source}/R${relativeOrbit}`, source, relativeOrbit } as Pass,
});
const plan = (
  sides: Partial<BothSides<Side>>,
  wanted: Partial<Wanted> = {},
  firstDay = '2024-10-28',
) =>
  planOf(
    { before: EVENT, after: EVENT, ...sides },
    { change: undefined, choice: 'auto', view: undefined, ...wanted },
    firstDay,
  );

const RELEASES = ['vantor', 'maxar', 'planet', 'noaa'];

describe('the plan', () => {
  it('of two dates puts disaster releases before Sentinel-2, and Landsat last', () => {
    expect(plan({})).toMatchObject({
      groups: [['sentinel-2'], ['landsat']],
      prefersReleases: true,
      view: 'natural',
    });
  });

  it('takes Landsat for both sides when the first is before July 2015', () => {
    expect(plan({}, {}, '2015-06-30').groups).toEqual([['landsat']]);
    expect(plan({}, {}, '2015-07-01').groups).toEqual([['sentinel-2'], ['landsat']]);
  });

  it.each<[string, Partial<Wanted>, string[][], string]>([
    ['a change', { change: 'vegetation' }, [['sentinel-2'], ['landsat']], 'natural'],
    ['another view', { view: 'infrared' }, [['sentinel-2'], ['landsat']], 'infrared'],
    ['the radar view', { view: 'radar' }, [['sentinel-1']], 'radar'],
    ['the temperature view', { view: 'temperature' }, [['landsat']], 'temperature'],
    ['a named source', { choice: 'naip' }, [['naip']], 'natural'],
    ['named radar', { choice: 'sentinel-1' }, [['sentinel-1']], 'radar'],
    ['named releases', { choice: 'disaster_release' }, [RELEASES], 'natural'],
    [
      'radar change, whatever the view',
      { change: 'new_water_radar', view: 'natural' },
      [['sentinel-1']],
      'radar',
    ],
  ])('with %s looks for no releases on the side', (_, wanted, groups, view) => {
    expect(plan({}, wanted)).toMatchObject({ groups, prefersReleases: false, view });
  });

  it('gives the source of a named pass to the other side, unless one is named', () => {
    const before = passOf('landsat');
    expect(plan({ before })).toMatchObject({
      groups: [['landsat']],
      prefersReleases: false,
      sources: { before: ['landsat'], after: ['landsat'] },
    });
    expect(plan({ before }, { choice: 'sentinel-2' }).sources).toEqual({
      before: ['landsat'],
      after: ['sentinel-2'],
    });
    expect(plan({ after: passOf('sentinel-1', 110) })).toMatchObject({
      groups: [['sentinel-1']],
      view: 'radar',
    });
  });

  it('of two named passes searches nothing else', () => {
    expect(plan({ before: passOf('maxar'), after: passOf('sentinel-2') })).toMatchObject({
      groups: [['maxar']],
      sources: { before: ['maxar'], after: ['sentinel-2'] },
      view: 'natural',
    });
  });
});

describe('two sides', () => {
  const mismatch = (sides: Partial<BothSides<Side>>, wanted: Partial<Wanted> = {}) =>
    mismatchOf({ before: EVENT, after: EVENT, ...sides }, plan(sides, wanted), wanted.change);

  it('from two sources match for pictures and not for a change', () => {
    const sides = { before: passOf('landsat'), after: passOf('sentinel-2') };
    expect(mismatch(sides)).toBeUndefined();
    expect(mismatch(sides, { change: 'burned_area' })).toBe(
      'burned_area needs one source on both sides, and before is from landsat and after from sentinel-2.',
    );
    expect(
      mismatch({ before: passOf('sentinel-2') }, { change: 'vegetation', choice: 'landsat' }),
    ).toContain('before is from sentinel-2 and after from landsat');
  });

  it('of radar need one orbit, for pictures too', () => {
    const before = passOf('sentinel-1', 110);
    expect(mismatch({ before, after: passOf('sentinel-1', 110) })).toBeUndefined();
    expect(mismatch({ before, after: passOf('sentinel-1', 8) })).toBe(
      'before is sentinel-1/R110 and after is sentinel-1/R8, which are radar passes from different orbits.',
    );
    expect(mismatch({ before })).toBeUndefined();
  });
});
