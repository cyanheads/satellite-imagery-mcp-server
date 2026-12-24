/**
 * @fileoverview The `years` input of the land cover maps.
 * @module mcp-server/tools/get-land-cover/years-input
 */

import { z } from '@cyanheads/mcp-ts-core';
import { filledList } from '@/mcp-server/tools/shared/inputs.js';
import { normalizeText } from '@/services/shared/text.js';

/**
 * A list of years. It also reads one year, and years or ranges of years written as text, such as `2017, 2020-2023`. A year named twice counts once.
 * @param first First year with a map.
 * @param last Last year with a map.
 */
export function yearsInput(first: number, last: number) {
  const outside = `The land cover maps cover ${first} to ${last}. For other years, imagery_measure_area measures vegetation, open water, or snow.`;
  const year = z.number().int().min(first, { error: outside }).max(last, { error: outside });
  const list = z.array(year, {
    error: `Takes years as a list, such as [${first}, ${last}].`,
  });
  return z.preprocess(yearsOf, list.max(last - first + 1).default([first, last]));
}

function yearsOf(value: unknown): unknown {
  if (typeof value === 'number') return [value];
  if (Array.isArray(value)) {
    const years = filledList(value);
    return years && [...new Set(years)];
  }
  if (typeof value !== 'string') return value;
  const text = normalizeText(value).replace(/^\[ ?| ?\]$/g, '');
  if (text === '') return;
  const parts = text.split(/ ?[,;] ?| and /).map((part) => {
    const [, from, to = from] = /^(\d{4})(?: ?(?:-|\/|\.\.|to) ?(\d{4}))?$/.exec(part) ?? [];
    const count = Number(to) - Number(from) + 1;
    return count > 0 ? Array.from({ length: count }, (_, index) => Number(from) + index) : [];
  });
  return parts.every((years) => years.length > 0) ? [...new Set(parts.flat())] : value;
}
