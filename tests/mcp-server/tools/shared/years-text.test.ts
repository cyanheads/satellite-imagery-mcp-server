/**
 * @fileoverview Tests of the years in a credit line.
 * @module tests/mcp-server/tools/shared/years-text.test
 */

import { expect, it } from 'vitest';
import { yearsText } from '@/mcp-server/tools/shared/years-text.js';

it.each([
  ['one year', [2020], '2020'],
  ['two years in a row', [2022, 2023], '2022-2023'],
  ['two years apart', [2017, 2023], '2017, 2023'],
  ['a long row as one range', [2017, 2018, 2019, 2020, 2021, 2022, 2023], '2017-2023'],
  [
    'rows and single years',
    [1999, 2003, 2004, 2005, 2006, 2010, 2012, 2013],
    '1999, 2003-2006, 2010, 2012-2013',
  ],
  ['years out of order and repeated', [2023, 2017, 2018, 2023, 2017], '2017-2018, 2023'],
  ['a row over the turn of a century', [2000, 1999, 2001], '1999-2001'],
  ['no year', [], ''],
])('%s', (_, years, text) => {
  expect(yearsText(years)).toBe(text);
});
