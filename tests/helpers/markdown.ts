/**
 * @fileoverview Reads Markdown back as the text a person sees, for tests that compare it with the structured result.
 * @module tests/helpers/markdown
 */

/** The text without its escapes: a backslash before punctuation or a line break, and numeric character references. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/\\([!-/:-@[-`{-~\n])/g, '$1')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)));
}
