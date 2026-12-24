/**
 * @fileoverview Tests of `imagery_measure_area` in January, when most seasons of the year have not begun.
 * @module tests/mcp-server/tools/measure-area/season-ahead.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import {
  landsat,
  measure,
  network,
  refused,
  serve,
  useMeasuring,
} from '../../../helpers/measuring.js';

useMeasuring('2027-01-10T08:00:00Z');

const SUMMER = { every: 'year', season: '7-8' };

describe('a season that has not begun', () => {
  it('ends the call when no other year was asked for, and says which year to start from', async () => {
    serve([landsat(8, '2026-07-10')]);
    const { code, data, message, text } = await refused({ ...SUMMER, start: '2027', end: '2027' });
    expect(code).toBe(JsonRpcErrorCode.ValidationError);
    expect(message).toBe('The season of 2027 asked for has not begun.');
    expect(data).toMatchObject({
      reason: 'invalid_date',
      field: 'start',
      recovery: {
        hint: 'Set start to 2026 or earlier, or call again once the season has begun.',
      },
    });
    expect(text).toContain(message);
    expect(text).toContain('Set start to 2026 or earlier');
    expect(text).not.toContain('Pass dates as YYYY-MM-DD');
    expect(network.sent).toEqual([]);
    const next = await measure({ ...SUMMER, start: '2026', end: '2027' });
    expect(next.result.rows).toMatchObject([{ period: '2026' }]);
  });

  it('is left out behind the years that have one, and named', async () => {
    serve([landsat(8, '2025-07-10'), landsat(8, '2026-07-10')]);
    const { result } = await measure({ ...SUMMER, start: '2025' });
    expect(result.rows.map(({ period }) => period)).toEqual(['2025', '2026']);
    expect(result.gaps).toEqual([]);
    expect(result).toMatchObject({
      complete: true,
      notice: 'The season of 2027 has not begun, so that year is left out.',
    });
  });

  it('is no matter for a season over New Year, which belongs to the year it ends in', async () => {
    serve([landsat(8, '2026-01-10'), landsat(8, '2026-12-12')]);
    const { result } = await measure({ every: 'year', season: 'Dec–Feb', start: '2026' });
    expect(result.rows).toMatchObject([
      { period: '2026', date: '2026-01-10' },
      { period: '2027', date: '2026-12-12' },
    ]);
    expect(result.notice).toBe(
      '2027 is not over, so a later pass can still change its row or fill its gap.',
    );
  });
});
