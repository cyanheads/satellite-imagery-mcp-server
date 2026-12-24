/**
 * @fileoverview What happens to a count above its cap.
 * @module mcp-server/tools/shared/caps
 */

import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '@/config/server-config.js';

/** A count to work with. */
export interface CappedCount {
  /** Text for the notice. Present when the value was lowered. */
  notice?: string;
  value: number;
}

/**
 * Lowers a count to its cap and says so.
 * @param field Name of the input, such as `size_px`.
 * @throws `over_limit` instead, when `IMAGERY_CLAMP_LIMITS` is false
 */
export function applyCap(field: string, value: number, cap: number): CappedCount {
  if (value <= cap) return { value };
  if (!getServerConfig().clampLimits) {
    throw validationError(`${field} is ${value}, and the largest value accepted is ${cap}.`, {
      reason: 'over_limit',
      field,
      cap,
    });
  }
  return {
    value: cap,
    notice: `${field} was lowered from ${value} to ${cap}, the largest value accepted.`,
  };
}
