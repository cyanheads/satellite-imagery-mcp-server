/**
 * @fileoverview Tests of the `years` input: what it reads, and what it says to the rest.
 * @module tests/mcp-server/tools/get-land-cover/years-input.test
 */

import { describe, expect, it } from 'vitest';
import { yearsInput } from '@/mcp-server/tools/get-land-cover/years-input.js';
import { listedFields, readAs } from '../../../helpers/tool-input.js';

const fields = { years: yearsInput(2017, 2023) };

describe('yearsInput', () => {
  it('is listed as an array with its limits and its default', async () => {
    const { properties } = await listedFields(fields);
    expect(properties.years).toMatchObject({
      type: 'array',
      default: [2017, 2023],
      maxItems: 7,
      items: { type: 'integer', minimum: 2017, maximum: 2023 },
    });
  });

  it.each([
    ['a list', [2019, 2017], [2019, 2017]],
    ['a list that names a year twice', [2017, 2018, 2019, 2020, 2021, 2022, 2023, 2023], 7],
    ['one year', 2020, [2020]],
    ['one year as text', '2020', [2020]],
    ['years with commas', '2017, 2023', [2017, 2023]],
    ['a list as text', '[2017, 2020, 2023]', [2017, 2020, 2023]],
    ['two years in words', '2017 and 2023', [2017, 2023]],
    ['a range', '2017-2023', 7],
    ['a range with an en dash', '2019 – 2021', [2019, 2020, 2021]],
    ['a range in words', '2021 to 2023', [2021, 2022, 2023]],
    ['a year and a range that overlap', '2020, 2019-2021', [2020, 2019, 2021]],
    ['nothing', undefined, [2017, 2023]],
    ['an empty field of a form', ' ', [2017, 2023]],
    ['an empty list', [], [2017, 2023]],
    ['a list with one blank entry', [''], [2017, 2023]],
    ['a list with a blank entry beside a year', [2020, ''], [2020]],
  ])('reads %s', async (_, years, expected) => {
    const { input } = await readAs(fields, { years });
    if (typeof expected === 'number') expect(input?.years).toHaveLength(expected);
    else expect(input?.years).toEqual(expected);
  });

  it.each([[2024], [[2017, 2025]], ['2023-2026'], ['2016-2023'], ['2017-9999'], [[2016]]])(
    'says for %j which years there are, and where to go for others',
    async (years) => {
      const { refusal } = await readAs(fields, { years });
      expect(refusal).toContain('The land cover maps cover 2017 to 2023.');
      expect(refusal).toContain('imagery_measure_area');
    },
  );

  it('reads no more years of a range than it takes to refuse it', () => {
    const { error } = fields.years.safeParse('0000-9999');
    expect(error?.issues.length).toBeLessThan(20);
    expect(error?.issues[0]?.message).toContain('The land cover maps cover 2017 to 2023.');
  });

  it('reads text of up to 200 characters', async () => {
    const { input } = await readAs(fields, { years: '2017, 2020'.padStart(200) });
    expect(input?.years).toEqual([2017, 2020]);
    const { refusal } = await readAs(fields, { years: '2017, 2020'.padStart(201) });
    expect(refusal).toContain('Takes years as a list');
  });

  it.each(['latest', 'all', '17, 23', '2023-2017', '2017,', { from: 2017, to: 2023 }])(
    'shows for %j how a list is written',
    async (years) => {
      const { refusal } = await readAs(fields, { years });
      expect(refusal).toMatch(/Takes years as a list, such as \S*2017, 2023/);
    },
  );
});
