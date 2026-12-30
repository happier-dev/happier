export type TrailingJsonObject = Readonly<{ startIndex: number; value: unknown }>;

function stripTrailingCommas(candidate: string): string {
  let inString = false;
  let escaped = false;
  let result = '';

  for (let i = 0; i < candidate.length; i += 1) {
    const ch = candidate[i]!;

    if (inString) {
      result += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }

    if (ch === '"') {
      inString = true;
      result += ch;
      continue;
    }

    if (ch === ',') {
      let nextIndex = i + 1;
      while (nextIndex < candidate.length && /\s/.test(candidate[nextIndex]!)) nextIndex += 1;
      const next = candidate[nextIndex];
      if (next === '}' || next === ']') continue;
    }

    result += ch;
  }

  return result;
}

function parseObject(candidate: string): unknown | null {
  try {
    return JSON.parse(candidate);
  } catch {
    // Models often leave trailing commas.
  }
  if (!candidate.includes(',')) return null;
  try {
    return JSON.parse(stripTrailingCommas(candidate));
  } catch {
    return null;
  }
}

/** Index after the brace that closes the object at `start`, or -1 when it never closes. */
function findObjectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/** Read a cut-off object through the last fully emitted object in a named top-level array. */
export function parseInterruptedObjectArrayPrefix(text: string, arrayKey: string): unknown | null {
  const start = text.indexOf('{');
  if (start < 0 || findObjectEnd(text, start) >= 0) return null;

  const key = JSON.stringify(arrayKey);
  const arrayStart = /\s*:\s*\[\s*/y;
  const separator = /\s*,\s*/y;
  let depth = 0;
  for (const token of text.slice(start).matchAll(/"(?:[^"\\]|\\[\s\S])*"|[{}\[\]]/g)) {
    const value = token[0];
    if (value === '{' || value === '[') depth += 1;
    else if (value === '}' || value === ']') depth -= 1;
    if (depth !== 1 || value !== key) continue;

    arrayStart.lastIndex = start + token.index + value.length;
    if (!arrayStart.test(text)) continue;
    let itemStart = arrayStart.lastIndex;
    let lastEnd = itemStart;
    while (text[itemStart] === '{') {
      const end = findObjectEnd(text, itemStart);
      if (end < 0) break;
      lastEnd = end;
      separator.lastIndex = end;
      if (!separator.test(text)) break;
      itemStart = separator.lastIndex;
    }
    return lastEnd > arrayStart.lastIndex ? parseObject(text.slice(start, lastEnd) + ']}') : null;
  }
  return null;
}

/**
 * The last JSON object in a model reply, which may surround it with prose or a code fence.
 * It reads forwards because an escaped quote can't be recognised from its right-hand side.
 */
export function findTrailingJsonObject(text: string): TrailingJsonObject | null {
  let last: TrailingJsonObject | null = null;
  let start = text.indexOf('{');
  while (start >= 0) {
    const end = findObjectEnd(text, start);
    // An unclosed brace is prose or a cut-off object; a closed one is read or skipped as a whole.
    if (end < 0) {
      start = text.indexOf('{', start + 1);
      continue;
    }
    const value = parseObject(text.slice(start, end));
    if (value !== null) last = { startIndex: start, value };
    start = text.indexOf('{', end);
  }
  return last;
}

export function parseTrailingJsonObject(text: string): unknown | null {
  return findTrailingJsonObject(text)?.value ?? null;
}
