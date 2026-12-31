/**
 * @fileoverview Tests of the wording of the notices of `imagery_find_scenes` for one and for several passes, sources, and IDs. The calls that produce them are in the tests of the tool.
 * @module tests/mcp-server/tools/find-scenes/list-notices.test
 */

import { describe, expect, it } from 'vitest';
import type { FoundPasses } from '@/mcp-server/tools/find-scenes/find-passes.js';
import {
  assetsNotices,
  emptyNotice,
  foundNotices,
  missingLatestNotice,
  pageNotices,
} from '@/mcp-server/tools/find-scenes/list-notices.js';
import type { PageRow } from '@/mcp-server/tools/find-scenes/read-page.js';
import { assetFilterOf } from '@/mcp-server/tools/find-scenes/scene-files.js';
import type { Pass, SceneSource } from '@/services/types.js';

const FOUND: FoundPasses = {
  copies: new Map(),
  cursorAfter: () => undefined,
  failed: [],
  passes: [],
  total: 0,
  unanswered: [],
  unknown: [],
};
const found = (facts: Partial<FoundPasses>, sources: Parameters<typeof foundNotices>[1] = []) =>
  foundNotices({ ...FOUND, ...facts }, sources).filter(Boolean);

const row = (unread?: PageRow['unread'], servedBy: Pass['servedBy'] = 'planetary_computer') =>
  ({ pass: { servedBy }, ...(unread && { unread }) }) as PageRow;
const page = (
  rows: PageRow[],
  filteredOut = 0,
  facts: Partial<Parameters<typeof pageNotices>[1]> = {},
) =>
  pageNotices(
    { filteredOut, passed: filteredOut + rows.length, rows },
    { hasNextPage: false, isPagedByCloud: false, sources: ['sentinel-2'], ...facts },
  ).filter(Boolean);

describe('what was left out of a list', () => {
  it('is nothing for a whole one', () => {
    expect(found({})).toEqual([]);
    expect(page([row(), row()])).toEqual([]);
  });

  it('are copies of images, and the sources that hold the originals', () => {
    expect(found({ copies: new Map([['maxar', 1]]) })).toEqual([
      '1 OpenAerialMap entry is a copy of maxar images and was left out; add maxar to sources to list the originals.',
    ]);
    const two = new Map([
      ['maxar', 2],
      ['planet', 3],
    ] as const);
    expect(found({ copies: two })).toEqual([
      '5 OpenAerialMap entries are copies of maxar and planet images and were left out; add maxar and planet to sources to list the originals.',
    ]);
    // Only the copies whose originals are not in the list count.
    expect(found({ copies: two }, ['planet'])).toEqual([
      '2 OpenAerialMap entries are copies of maxar images and were left out; add maxar to sources to list the originals.',
    ]);
    expect(found({ copies: two }, ['maxar', 'planet'])).toEqual([]);
  });

  it('are IDs of no pass here, and IDs whose source did not answer', () => {
    expect(found({ unknown: ['naip/1999'] })).toEqual([
      '1 scene_id matches no pass over this area; list the area without scene_ids to get valid ones.',
    ]);
    expect(found({ unknown: ['naip/1999', 'x'] })[0]).toMatch(/^2 scene_ids match no pass/);
    expect(found({ unanswered: ['naip/2023'] })).toEqual([
      'The source of naip/2023 did not answer; call again with that value in scene_ids.',
    ]);
    expect(found({ unanswered: ['naip/2023', 'naip/2021'] })).toEqual([
      'The source of naip/2023 and naip/2021 did not answer; call again with those values in scene_ids.',
    ]);
  });

  it('are sources that did not answer', () => {
    expect(found({ failed: ['landsat'] })).toEqual([
      'landsat did not answer and is missing from this list; call again with sources set to it.',
    ]);
    expect(found({ failed: ['landsat', 'naip', 'planet'] })).toEqual([
      'landsat, naip, and planet did not answer and are missing from this list; call again with sources set to them.',
    ]);
  });
});

describe('what is missing on a page', () => {
  it('are rows not read in time', () => {
    expect(page([row('late'), row()])).toEqual([
      '1 row was not read over the area in time; call again with its scene_id.',
    ]);
    expect(page([row('late'), row('late')])).toEqual([
      '2 rows were not read over the area in time; call again with their scene_ids.',
    ]);
  });

  it('are rows the image service failed on', () => {
    expect(page([row('failed')])).toEqual([
      'The image service did not deliver 1 row, so cover and cloud over the area are missing there; call again with its scene_id.',
    ]);
    expect(page([row('failed'), row('failed')])).toEqual([
      'The image service did not deliver 2 rows, so cover and cloud over the area are missing there; call again with their scene_ids.',
    ]);
  });

  it('are rows without an image', () => {
    expect(page([row('missing')])).toEqual([
      'The image service has no image of 1 row over this area, so that pass cannot be shown.',
    ]);
    expect(page([row('missing'), row('missing')])).toEqual([
      'The image service has no image of 2 rows over this area, so those passes cannot be shown.',
    ]);
  });

  it('are passes of the first service that came from the second', () => {
    const copy = row(undefined, 'earth_search');
    expect(page([copy, row()])).toEqual([
      'Planetary Computer did not answer, so 1 Sentinel-2 pass comes from the Earth Search copy.',
    ]);
    expect(page([copy, copy])).toEqual([
      'Planetary Computer did not answer, so 2 Sentinel-2 passes come from the Earth Search copy.',
    ]);
  });

  it('is everything when the cloud limit left no row', () => {
    expect(page([], 1, { maxAreaCloud: 20 })).toEqual([
      'The one pass read had more than 20% cloud over the area. Raise max_area_cloud, or add sentinel-1 to sources.',
    ]);
    // Radar is no advice for a list that holds it.
    expect(page([], 3, { maxAreaCloud: 5, sources: ['sentinel-1', 'sentinel-2'] })).toEqual([
      'All 3 passes read had more than 5% cloud over the area. Raise max_area_cloud.',
    ]);
    expect(page([], 3, { maxAreaCloud: 5, hasNextPage: true })).toContain(
      'More passes follow on the page of next_cursor.',
    );
    expect(page([row()], 3, { maxAreaCloud: 5, hasNextPage: true })).toEqual([]);
  });
});

describe('emptyNotice', () => {
  const period = { from: '2025-03-01', to: '2025-11-30' };

  const newestOf = (...days: [SceneSource, string][]) =>
    new Map(days.map(([source, day]) => [source, { takenAt: `${day}T10:51:09Z` } as Pass]));

  it('keeps "at any date" for non-publisher sources when newest is empty', () => {
    expect(emptyNotice(period, ['sentinel-2', 'landsat'], new Map(), undefined)).toBe(
      'No source has an image of this area at any date. They cover land and coast, not the poles.',
    );
  });

  it('never denies disaster publishers "at any date" even when newest is empty', () => {
    const maxarOnly = emptyNotice(period, ['maxar'], new Map(), undefined);
    expect(maxarOnly).not.toContain('at any date');
    expect(maxarOnly).toContain('searched OpenAerialMap catalog');

    const mixedWithEmptyNewest = emptyNotice(period, ['sentinel-2', 'maxar'], new Map(), undefined);
    expect(mixedWithEmptyNewest).not.toContain('at any date');
  });

  const LATEST = 'The newest pass of each source here is in latest_by_source.';

  it('names the archive of every source with images here when the period ends before it', () => {
    const early = { from: '2013-01-01', to: '2013-12-31' };
    const next = { day: '2014-10-12', side: 'after', source: 'sentinel-1' } as const;
    const newest = newestOf(['sentinel-2', '2026-12-20'], ['sentinel-1', '2026-12-18']);
    expect(emptyNotice(early, ['sentinel-2', 'sentinel-1'], newest, next)).toBe(
      `No pass in this period. The days searched lie outside the archive: sentinel-2 images run from 2015-06 on and sentinel-1 images run from 2014-10 on. The first sentinel-1 pass here after the period is from 2014-10-12. Pass near_date as 2014-10-12, without start and end, to list the passes nearest to it. ${LATEST}`,
    );
    // naip has no image here, so the days its archive covers say nothing.
    const withNaip = emptyNotice(early, ['sentinel-2', 'naip'], newest, next);
    expect(withNaip).toContain('outside the archive: sentinel-2 images run from 2015-06 on.');
    // Landsat has images of these years elsewhere, so the period is not outside its archive.
    const landsat = newestOf(['sentinel-2', '2026-12-20'], ['landsat', '2026-12-15']);
    expect(emptyNotice(early, ['sentinel-2', 'landsat'], landsat, next)).not.toContain('archive');
  });

  it('points to the newest pass when no nearer one was found out', () => {
    const early = { from: '2013-01-01', to: '2013-12-31' };
    const newest = newestOf(['sentinel-2', '2026-12-20']);
    expect(emptyNotice(early, ['sentinel-2'], newest, undefined)).toBe(
      'No pass in this period. The days searched lie outside the archive: sentinel-2 images run from 2015-06 on. The newest pass of each source here is in latest_by_source; set end to 2026-12-20 or later to reach it.',
    );
  });

  it('without the newest passes gives no advice to go further back before the archive', () => {
    const early = { from: '2013-01-01', to: '2013-12-31' };
    expect(emptyNotice(early, ['sentinel-2'], undefined, undefined)).toBe(
      'No pass in this period. The days searched lie outside the archive: sentinel-2 images run from 2015-06 on.',
    );
    expect(emptyNotice(period, ['sentinel-2'], undefined, undefined)).toBe(
      'No pass in this period. Set an earlier start or a later end to look further.',
    );
  });

  it('after the newest pass of a source points back to it, whatever comes next elsewhere', () => {
    const newest = newestOf(['sentinel-2', '2026-12-20'], ['maxar', '2024-10-31']);
    expect(emptyNotice(period, ['sentinel-2', 'maxar'], newest, { day: '2025-11-30' })).toBe(
      'No pass in this period. The newest pass of each source here is in latest_by_source; set start to 2024-10-31 or earlier to reach it.',
    );
  });
});

describe('missingLatestNotice', () => {
  it('is absent when latest_by_source settled (even empty), and explains when missing', () => {
    expect(missingLatestNotice(new Map())).toBeUndefined();
    expect(missingLatestNotice(undefined)).toBe(
      'The newest pass of each source is not listed in latest_by_source, because the lookup did not finish.',
    );
  });
});

describe('assetsNotices', () => {
  const filter = (names: string[]) => assetFilterOf(names)!;
  const notice = (names: string[], available: [SceneSource, readonly string[]][]) =>
    assetsNotices(filter(names), new Map(available)).filter(Boolean);

  it('is silent on an empty page or when every requested name and source matched', () => {
    expect(notice(['B04', 'bogus'], [])).toEqual([]);
    expect(
      notice(
        ['b04', 'RED'],
        [
          ['sentinel-2', ['visual', 'B04', 'SCL']],
          ['landsat', ['red', 'qa_pixel']],
        ],
      ),
    ).toEqual([]);
  });

  it('names one or several unmatched requested assets keeping first spelling', () => {
    expect(notice(['B04', 'B99', 'b99'], [['sentinel-2', ['B04', 'SCL']]])).toEqual([
      'No pass on this page has an asset named B99.',
    ]);
    expect(notice(['B04', 'B99', 'Extra'], [['sentinel-2', ['B04', 'SCL']]])).toEqual([
      'No pass on this page has assets named B99 or Extra.',
    ]);
  });

  it('names one or several empty sources in canonical order with their available assets', () => {
    expect(
      notice(
        ['B04'],
        [
          ['sentinel-2', ['B04', 'SCL']],
          ['landsat', ['red', 'nir08', 'qa_pixel']],
        ],
      ),
    ).toEqual([
      'landsat has none of the requested assets on this page (available: red, nir08, qa_pixel).',
    ]);
    // Pass sources in reverse order; output follows SCENE_SOURCES order.
    expect(
      notice(
        ['B04'],
        [
          ['openaerialmap', ['visual', 'original']],
          ['maxar', ['visual', 'ms_analytic']],
          ['sentinel-2', ['B04', 'SCL']],
        ],
      ),
    ).toEqual([
      'maxar and openaerialmap have none of the requested assets on this page. Available assets: maxar (visual, ms_analytic); openaerialmap (visual, original).',
    ]);
  });

  it('handles a source with no files listed gracefully', () => {
    expect(notice(['B04'], [['openaerialmap', []]])).toEqual([
      'No pass on this page has an asset named B04.',
      'openaerialmap has none of the requested assets on this page (no files listed).',
    ]);
  });
});
