/**
 * @fileoverview Tests of the wording of the notices of `imagery_get_image` about the ground a pass leaves out. The calls that produce them are in the tests of the tool.
 * @module tests/mcp-server/tools/get-image/image-notices.test
 */

import { describe, expect, it } from 'vitest';
import type { Candidates, Shown } from '@/mcp-server/tools/get-image/find-picture.js';
import { type Asked, shownNotices } from '@/mcp-server/tools/get-image/image-notices.js';
import type { AreaCheck, Bbox } from '@/services/types.js';

const WEST_HALF: Bbox = [-0.43, 39.41, -0.415, 39.433];
const CANDIDATES = { searched: ['landsat'] } as unknown as Candidates;
const ASKED: Asked = {
  choice: 'landsat',
  maxAreaCloud: 20,
  requested: { from: '2010-06-01', kind: 'day', to: '2010-06-01' },
  searchDays: 30,
  sizePx: 1024,
};

const about = (facts: Partial<AreaCheck>, asked: Partial<Asked> = {}) =>
  shownNotices(
    {
      check: { cloud: 0, covers: 100, suppliers: [], ...facts },
      grid: { height: 1024, pixelM: 30, width: 1024 },
      pass: { nativeM: 30, servedBy: 'planetary_computer', source: 'landsat' },
      rendered: {},
    } as unknown as Shown,
    CANDIDATES,
    [],
    { ...ASKED, ...asked },
  ).filter(Boolean);

describe('the ground a pass leaves out', () => {
  it('is avoided with the box of the covered part', () => {
    expect(about({ covers: 50, coversBbox: WEST_HALF })).toEqual([
      'No pass covers 90% of the area; this one covers 50%. Pass its covers_bbox as bbox to see that part alone.',
    ]);
  });

  it('is not avoided by a smaller box when the gaps lie all over the area', () => {
    // A Landsat 7 pass with striped gaps.
    expect(about({ covers: 78.04 })).toEqual([
      'No pass covers 90% of the area; this one covers 78%. The gaps lie all over the area, so a smaller box does not avoid them.',
    ]);
    expect(about({ covers: 78.04 }, { requested: undefined })).toEqual([
      'This pass covers 78% of the area. The gaps lie all over the area, so a smaller box does not avoid them.',
    ]);
  });

  it('is no matter from 90% cover on', () => {
    expect(about({ covers: 90 })).toEqual([]);
  });
});
