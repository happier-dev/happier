import { parseBoundedString, parseTrimmedString } from '@happier-dev/plugin-sdk/validation';

export const CURSOR_OPAQUE_ID_MAX = 512;
export const CURSOR_SHORT_TEXT_MAX = 16 * 1024;

export function parseCursorOpaqueId(value: unknown): string | null {
  const bounded = parseBoundedString(value, 1, CURSOR_OPAQUE_ID_MAX);
  if (bounded === null || bounded.trim().length === 0) return null;
  return bounded;
}

export function parseCursorShortText(value: unknown): string | null {
  return parseTrimmedString(value, 1, CURSOR_SHORT_TEXT_MAX);
}
