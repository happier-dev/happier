/**
 * JSON stdout filtering helpers for ACP transports.
 *
 * ACP messages are sent as ndJSON where each line must be a JSON object (or an array for batches).
 * Many CLIs emit debug/progress output on stdout; we must drop those lines to avoid breaking ACP parsing.
 */

const PURE_JSON_OBJECT_OR_ARRAY_FILTER = Symbol('happier.acp.pureJsonObjectOrArrayFilter');

/**
 * Mark a stdout filter that only enforces the canonical JSON object/array check
 * (without rewriting or dropping valid JSON objects/arrays), so the ACP stdout
 * frame reader does not invoke `JSON.parse` a second time on already-parsed lines.
 */
export function markPureJsonObjectOrArrayStdoutFilter<T extends (line: string) => string | null>(filter: T): T {
  Object.defineProperty(filter, PURE_JSON_OBJECT_OR_ARRAY_FILTER, { value: true });
  return filter;
}

export function isPureJsonObjectOrArrayStdoutFilter(filter: ((line: string) => string | null) | undefined): boolean {
  return typeof filter === 'function'
    && (filter as { [PURE_JSON_OBJECT_OR_ARRAY_FILTER]?: boolean })[PURE_JSON_OBJECT_OR_ARRAY_FILTER] === true;
}

/**
 * Returns the original line when it is valid JSON and parses to an object/array; otherwise null.
 * Keeps the original `line` string (including its whitespace/newline) to preserve ndJSON framing.
 */
export const filterJsonObjectOrArrayLine = markPureJsonObjectOrArrayStdoutFilter(function filterJsonObjectOrArrayLine(
  line: string,
): string | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  // Fast-path: must start like JSON object/array.
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;

  // Validate it is parseable JSON and not a primitive.
  try {
    const parsed = JSON.parse(trimmed);
    if (typeof parsed !== 'object' || parsed === null) return null;
    return line;
  } catch {
    return null;
  }
});

