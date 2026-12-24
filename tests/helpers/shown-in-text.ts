/**
 * @fileoverview Compares the two surfaces of an answer that holds pictures.
 * @module tests/helpers/shown-in-text
 */

import { missingFromText, type ToolAnswer } from './tool-call.js';

/** A record of a picture, as far as its heading in the text repeats it. */
interface PictureRecord {
  block: number;
  role: string;
}

/** Fields of the result that the text does not show. The block and the role of a picture stand in its heading, and `complete` stands in bold under the text. */
export function notInText({
  result,
  text,
}: Pick<ToolAnswer<unknown>, 'result' | 'text'>): string[] {
  return missingFromText(result, text).filter((path) => {
    if (path === 'complete') return !text.includes(`**complete:** ${valueAt(result, path)}`);
    if (!/(?:^|\.)image\.block$/.test(path)) return true;
    const { block, role } = valueAt(result, path.replace(/\.block$/, '')) as PictureRecord;
    return !text.includes(`### Image block ${block}: ${role}`);
  });
}

function valueAt(result: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>((value, name) => (value as Record<string, unknown>)[name], result);
}
