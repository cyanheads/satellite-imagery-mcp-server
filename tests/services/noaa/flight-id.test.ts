/**
 * @fileoverview Reopening a dated flight and distinguishing same-day flights.
 * @module tests/services/noaa/flight-id.test
 */
import { expect, it } from 'vitest';
import { parseSceneId } from '@/services/catalog/scene-id.js';

it('rejects invalid flight days', () => expect(parseSceneId('noaa/20260231a')).toBeUndefined());
it('accepts each distinct flight on the same day', () => {
  for (const name of ['20261011a', '20261011b']) {
    expect(parseSceneId(` NOAA/${name.toUpperCase()} `)).toEqual({
      source: 'noaa',
      sceneId: `noaa/${name}`,
      itemId: name,
    });
  }
});
