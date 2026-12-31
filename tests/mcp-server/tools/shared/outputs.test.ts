/**
 * @fileoverview Tests of the shapes that several tools return: which facts are named, which are left out, and how each is rounded.
 * @module tests/mcp-server/tools/shared/outputs.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import {
  AREA_ERRORS,
  AreaSchema,
  areaOutput,
  ImageSchema,
  imageOutput,
  roundIndex,
  roundKm2,
  roundPercent,
  roundPixelM,
  SceneSchema,
  SHARED_ERRORS,
  sceneOutput,
} from '@/mcp-server/tools/shared/outputs.js';
import type { AreaCheck, Pass } from '@/services/types.js';
import { areaOf } from '../../../helpers/areas.js';
import { gridAt } from '../../../helpers/grids.js';

describe('rounding', () => {
  it('gives square kilometers two decimals below 100 and one from there on', () => {
    expect([0.004, 5.5249, 99.994, 99.996, 100.04, 1234.56].map(roundKm2)).toEqual([
      0, 5.52, 99.99, 100, 100, 1234.6,
    ]);
  });

  it('gives percent one decimal and an index three', () => {
    expect([0, 33.3333, 99.95001, 100].map(roundPercent)).toEqual([0, 33.3, 100, 100]);
    expect([0.64449, -0.1236].map(roundIndex)).toEqual([0.644, -0.124]);
  });

  it('gives the size of a pixel three digits that count', () => {
    expect([0.012345, 0.4721, 4.9988, 107.42].map(roundPixelM)).toEqual([0.0123, 0.472, 5, 107]);
  });

  it('never gives a negative zero', () => {
    for (const value of [roundPercent(-0.04), roundKm2(-0.001), roundIndex(-0.0004)]) {
      expect(Object.is(value, 0)).toBe(true);
    }
  });
});

describe('areaOutput', () => {
  it('names a place with its other matches and the credit of the lookup', () => {
    const area = areaOf(
      [-97.936, 30.099, -97.561, 30.516],
      { widthKm: 36.04, heightKm: 46.26 },
      {
        label: 'Austin, Travis County, Texas, United States',
        resolvedFrom: 'place',
        attribution: 'Place lookup © OpenStreetMap contributors, ODbL',
        otherMatches: [
          {
            label: 'Austin, Mower County, Minnesota, United States',
            type: 'city',
            bbox: [-93.026, 43.633, -92.935, 43.704],
            center: [-92.974, 43.668],
            importance: 0.51,
          },
        ],
      },
    );
    const output = areaOutput(area);
    expect(AreaSchema.parse(output)).toEqual({
      label: 'Austin, Travis County, Texas, United States',
      resolved_from: 'place',
      bbox: [-97.936, 30.099, -97.561, 30.516],
      width_km: 36,
      height_km: 46.3,
      area_km2: 1667.2,
      other_matches: [
        {
          label: 'Austin, Mower County, Minnesota, United States',
          type: 'city',
          bbox: [-93.026, 43.633, -92.935, 43.704],
        },
      ],
      attribution: 'Place lookup © OpenStreetMap contributors, ODbL',
    });
    expect(output).not.toHaveProperty('adjusted');
  });

  it('gives a side below a kilometer two decimals, and says when the box was changed', () => {
    const area = areaOf([-0.4, 39.4, -0.397, 39.402], { widthKm: 0.25, heightKm: 0.996 });
    const output = areaOutput({ ...area, adjusted: 'padded_to_minimum' });
    expect(output).toMatchObject({
      width_km: 0.25,
      height_km: 1,
      area_km2: 0.25,
      adjusted: 'padded_to_minimum',
      other_matches: [],
    });
    expect(output).not.toHaveProperty('attribution');
  });
});

/** A pass over Paiporta, three days before the flood of 2024-10-29. */
const PASS: Pass = {
  sceneId: 'sentinel-2/S2A_20241026T105131_R051',
  source: 'sentinel-2',
  satellite: 'Sentinel-2A',
  takenAt: '2024-10-26T10:51:31.024000Z',
  nativeM: 10,
  sceneCloudPercent: 20.8678,
  license: 'Copernicus Sentinel data terms',
  credit: 'Contains modified Copernicus Sentinel data 2024',
  servedBy: 'planetary_computer',
  records: [],
};

const FLOOD = { from: '2024-10-29', to: '2024-10-29' };

describe('sceneOutput', () => {
  it('gives the pass, its distance from the event, and what was counted over the area', () => {
    const check: AreaCheck = {
      covers: 66.6667,
      coversBbox: [-0.4259141, 39.4128034, -0.41, 39.4366509],
      cloud: 33.3333,
      haze: 0.04,
      shadow: 1.25,
      clear: 65.3767,
      suppliers: [],
    };
    const output = sceneOutput(PASS, { check, requested: FLOOD });
    expect(SceneSchema.parse(output)).toEqual({
      scene_id: 'sentinel-2/S2A_20241026T105131_R051',
      source: 'sentinel-2',
      satellite: 'Sentinel-2A',
      taken_at: '2024-10-26T10:51:31Z',
      days_from_request: -3,
      m_per_px_native: 10,
      covers_area_percent: 66.7,
      covers_bbox: [-0.425914, 39.412803, -0.41, 39.436651],
      area_cloud_percent: 33.3,
      area_haze_percent: 0,
      area_shadow_percent: 1.3,
      area_clear_percent: 65.4,
      scene_cloud_percent: 20.9,
      cloud_basis: 'measured',
      license: 'Copernicus Sentinel data terms',
      non_commercial: false,
      credit: 'Contains modified Copernicus Sentinel data 2024',
      served_by: 'planetary_computer',
    });
  });

  it('leaves out what is not known, instead of giving it as 0', () => {
    const { satellite: _, sceneCloudPercent: __, ...upload } = PASS;
    const output = sceneOutput({
      ...upload,
      sceneId: 'openaerialmap/67556e969da8040001df9950',
      source: 'openaerialmap',
      title: 'Drone survey',
      license: 'CC BY-NC 4.0',
      takenUntil: '2024-10-28T00:00:00.5Z',
      servedBy: 'hot_openaerialmap',
    });
    expect(SceneSchema.parse(output)).toEqual({
      scene_id: 'openaerialmap/67556e969da8040001df9950',
      source: 'openaerialmap',
      taken_at: '2024-10-26T10:51:31Z',
      taken_until: '2024-10-28T00:00:00Z',
      m_per_px_native: 10,
      cloud_basis: 'not_reported',
      title: 'Drone survey',
      license: 'CC BY-NC 4.0',
      non_commercial: true,
      credit: 'Contains modified Copernicus Sentinel data 2024',
      served_by: 'hot_openaerialmap',
    });
  });

  it('says where the cloud figure comes from', () => {
    const uncounted: AreaCheck = { covers: 100, suppliers: [] };
    const basisOf = (pass: Partial<Pass>, check?: AreaCheck) =>
      sceneOutput({ ...PASS, ...pass }, { check }).cloud_basis;
    expect(basisOf({}, { ...uncounted, cloud: 0 })).toBe('measured');
    expect(basisOf({ source: 'vantor' }, uncounted)).toBe('provider_only');
    expect(basisOf({})).toBe('provider_only');
    expect(basisOf({ source: 'sentinel-1' }, uncounted)).toBe('not_affected');
  });

  it('counts the days in UTC, and from the nearest day of a month', () => {
    const daysTo = (takenAt: string, requested: { from: string; to: string }) =>
      sceneOutput({ ...PASS, takenAt }, { requested }).days_from_request;
    expect(daysTo('2024-10-31T23:59:59Z', FLOOD)).toBe(2);
    const october = { from: '2024-10-01', to: '2024-10-31' };
    expect(daysTo('2024-10-12T10:00:00Z', october)).toBe(0);
    expect(daysTo('2024-11-05T10:00:00Z', october)).toBe(5);
  });

  it('gives the direction of a radar pass', () => {
    const radar: Pass = { ...PASS, source: 'sentinel-1', orbitDirection: 'descending' };
    expect(sceneOutput(radar).orbit_direction).toBe('descending');
  });
});

describe('imageOutput', () => {
  const grid = gridAt([-0.42, 39.42], [415, 530], { eastM: 5, southM: 5 });

  it('describes a photograph, whose pixels can be finer than those of the sensor', () => {
    const output = imageOutput({
      block: 1,
      role: 'before',
      view: 'natural',
      grid,
      nativeM: 10,
      sourceUrls: ['https://planetarycomputer.microsoft.com/api/data/v1/item/bbox/a.jpg'],
    });
    expect(ImageSchema.parse(output)).toEqual({
      block: 1,
      role: 'before',
      view: 'natural',
      width_px: 415,
      height_px: 530,
      m_per_px: 5,
      enlarged: true,
      legend: [],
      source_urls: ['https://planetarycomputer.microsoft.com/api/data/v1/item/bbox/a.jpg'],
    });
  });

  it('describes a map, with its legend and without a view', () => {
    const legend = [{ color: '#FEE08B', label: 'low burn severity' }];
    const output = imageOutput({
      block: 3,
      role: 'change_map',
      // Finer than 20 m by a rounding error, which is not finer.
      grid: { ...grid, pixelM: 19.9999 },
      legend,
      nativeM: 20,
      sourceUrls: [],
    });
    expect(output).toMatchObject({ m_per_px: 20, enlarged: false, legend });
    expect(output).not.toHaveProperty('view');
  });
});

describe('the shared failures', () => {
  const { NotFound, RateLimited, ServiceUnavailable, Timeout, ValidationError } = JsonRpcErrorCode;
  /** Code, whether the same call can succeed later, and what the way out has to name. */
  const FAILURES: [reason: string, code: number, retryable: boolean, named: string[]][] = [
    [
      'invalid_area',
      ValidationError,
      false,
      [
        'exactly one',
        'place',
        'bbox as [west, south, east, north]',
        'latitude with longitude',
        'geometry',
        'size_km only with',
      ],
    ],
    ['ambiguous_place', ValidationError, false, ['bbox', 'candidate', 'state or country']],
    ['place_not_found', NotFound, false, ['spelling', 'latitude and longitude', 'bbox']],
    ['geocoder_unavailable', ServiceUnavailable, true, ['Retry', 'latitude and longitude', 'bbox']],
    ['area_too_large', ValidationError, false, ['smaller bbox', 'split']],
    ['noaa_tile_limit', ValidationError, false, ['smaller bbox', 'flight']],
    [
      'invalid_date',
      ValidationError,
      false,
      ['YYYY-MM-DD', 'YYYY-MM,', 'YYYY between 1982-08 and today', 'topic sources'],
    ],
    [
      'view_not_available',
      ValidationError,
      false,
      ['view', 'imagery_list_reference with topic views', 'source', 'scene_id'],
    ],
    [
      'unknown_scene',
      NotFound,
      false,
      ['imagery_find_scenes', 'scene_id', 'start and end', '60 days', 'sentinel-1 in sources'],
    ],
    ['over_limit', ValidationError, false, ['the field named in this message', 'cap']],
    [
      'source_unavailable',
      ServiceUnavailable,
      true,
      ['Retry', 'source', 'imagery_list_reference with topic sources'],
    ],
    ['deadline_exceeded', Timeout, true, ['smaller area', 'shorter date range']],
    ['server_busy', RateLimited, true, ['seconds in retryAfter', 'same call']],
  ];

  it.each(FAILURES)('tell what to do about %s', (reason, code, retryable, named) => {
    const entry = Object.values(SHARED_ERRORS).find((failure) => failure.reason === reason);
    expect(entry?.code).toBe(code);
    expect(entry !== undefined && 'retryable' in entry).toBe(retryable);
    for (const words of named) expect(entry?.recovery).toContain(words);
  });

  it('are each under their own reason', () => {
    expect(Object.keys(SHARED_ERRORS).sort()).toEqual(FAILURES.map(([reason]) => reason).sort());
    for (const [key, { reason }] of Object.entries(SHARED_ERRORS)) expect(reason).toBe(key);
  });

  it('are five for the area fields', () => {
    expect(AREA_ERRORS.map(({ reason }) => reason)).toEqual([
      'invalid_area',
      'ambiguous_place',
      'place_not_found',
      'geocoder_unavailable',
      'area_too_large',
    ]);
  });
});
