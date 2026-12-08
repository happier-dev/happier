import { parseTrailingJsonObject } from './parseTrailingJsonObject';

function findTrailingJsonObjectSpan(text: string): Readonly<{ startIndex: number; endIndex: number }> | null {
  const endIndex = text.lastIndexOf('}');
  if (endIndex < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = endIndex; index >= 0; index -= 1) {
    const ch = text[index]!;

    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }

      if (ch === '\\') {
        escaped = true;
        continue;
      }

      if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === '}') {
      depth += 1;
      continue;
    }

    if (ch === '{') {
      depth -= 1;
      if (depth === 0) {
        return { startIndex: index, endIndex };
      }
    }
  }

  return null;
}

export function createStructuredSidechainTextProjection(
  outputKeys: readonly string[],
): (text: string, appendedFrom?: number) => string {
  let cursor = 0;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let rootStart = -1;
  let firstKey: string | null = null;
  let rootProse: string | undefined;
  let confirmedProse: string | undefined;
  let firstContent = -1;
  let lastContent = -1;
  let lastFence = -1;

  return (text, appendedFrom) => {
    if (appendedFrom !== cursor || text.length < cursor) {
      cursor = 0;
      depth = 0;
      inString = false;
      escaped = false;
      rootStart = -1;
      firstKey = null;
      rootProse = undefined;
      confirmedProse = undefined;
      firstContent = -1;
      lastContent = -1;
      lastFence = -1;
    }

    for (; cursor < text.length; cursor += 1) {
      const ch = text[cursor]!;
      const whitespace = /\s/u.test(ch);
      if (!whitespace) {
        if (firstContent === -1) firstContent = cursor;
        lastContent = cursor;
      }
      if (ch === '`' && text[cursor - 1] === '\n') lastFence = cursor;
      if (confirmedProse !== undefined) continue;

      if (rootStart !== -1) {
        if (firstKey === null) {
          if (ch === '"' && outputKeys.length > 0) firstKey = '';
          else if (!whitespace) rootStart = -1;
        } else if (ch === '"') {
          confirmedProse = rootProse ?? readProseBeforeStructuredRoot(text, rootStart);
          continue;
        } else {
          const nextKey = firstKey + ch;
          if (outputKeys.some(key => key.startsWith(nextKey))) firstKey = nextKey;
          else rootStart = -1;
        }
        if (rootStart === -1) rootProse = undefined;
      }

      // Skip unrelated JSON containers including nested output-like keys.
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (depth > 0 && ch === '"') {
        inString = true;
        continue;
      }
      if (depth === 0 && ch === '{') {
        rootStart = cursor;
        firstKey = null;
      }
      if (ch === '{' || ch === '[') depth += 1;
      else if (depth > 0 && (ch === '}' || ch === ']')) depth -= 1;
    }

    if (firstContent === -1) return '';
    const fence = '```json';
    const leadingFence = text[firstContent] === fence[0];
    const fenceStart = leadingFence ? firstContent : lastFence;
    if (fenceStart >= 0 && lastContent - fenceStart < fence.length
      && fence.startsWith(text.slice(fenceStart, lastContent + 1))) {
      return text.slice(0, leadingFence ? fenceStart : fenceStart - 1).trimEnd();
    }
    if (confirmedProse !== undefined) return confirmedProse;
    if (rootStart === -1) return text;
    rootProse ??= readProseBeforeStructuredRoot(text, rootStart);
    return rootProse;
  };
}

function readProseBeforeStructuredRoot(text: string, start: number): string {
  return text.slice(0, start).replace(/(?:^|\n)[ \t]*```(?:json)?\s*$/u, '').trimEnd();
}

export function stripTrailingJsonObjectFromText(text: string, outputKeys?: readonly string[]): string {
  const trimmed = String(text ?? '');
  if (outputKeys) return createStructuredSidechainTextProjection(outputKeys)(trimmed);
  if (!trimmed.trim()) return '';

  const t = trimmed.trimEnd();
  const fencedTailPattern = /^(?<prefix>[\s\S]*?)(?:\r?\n)?```(?:json)?\s*\r?\n(?<body>[\s\S]*?)\r?\n```\s*$/u;
  const fencedMatch = fencedTailPattern.exec(t);
  if (fencedMatch?.groups) {
    const body = String(fencedMatch.groups.body ?? '').trim();
    if (parseTrailingJsonObject(body) !== null) {
      return String(fencedMatch.groups.prefix ?? '').trimEnd();
    }
  }

  const span = findTrailingJsonObjectSpan(t);
  if (span) {
    const candidate = t.slice(span.startIndex, span.endIndex + 1);
    if (parseTrailingJsonObject(candidate) !== null) {
      return t.slice(0, span.startIndex).trimEnd();
    }
  }

  return trimmed;
}
