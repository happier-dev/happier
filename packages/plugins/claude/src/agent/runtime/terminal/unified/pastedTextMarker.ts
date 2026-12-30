const CLAUDE_PASTED_TEXT_MARKER = /\[\s*Pasted text(?:\s*#\s*\d+)?\s*\+\s*([0-9][0-9,._\s]*)\s+lines?\s*\]/i;
const CLAUDE_PASTED_TEXT_MARKER_ONLY = /^\s*\[\s*Pasted text(?:\s*#\s*\d+)?\s*\+\s*([0-9][0-9,._\s]*)\s+lines?\s*\]\s*$/i;
const CLAUDE_PASTED_TEXT_MARKER_WITHOUT_COUNT_ONLY = /^\s*\[\s*Pasted text(?:\s*#\s*\d+)?\s*\]\s*$/i;
const CLAUDE_IMAGE_MARKER = /\[Image\s*#\d+\]/gu;
const CLAUDE_IMAGE_MARKER_PREFIX = /^(?:\[Image\s*#\d+\]\s*)+/u;
const CLAUDE_PASTE_BLOCKS = /\[[^\]]+\]/g;

export function parseClaudePastedTextMarkerLineCount(text: string): number | null {
  const match = CLAUDE_PASTED_TEXT_MARKER.exec(text);
  if (!match) return null;
  const digits = match[1]?.replace(/\D/g, '') ?? '';
  if (!digits) return null;
  const parsed = Number.parseInt(digits, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function parseExactClaudePastedTextMarkerLineCount(text: string): number | null {
  const match = CLAUDE_PASTED_TEXT_MARKER_ONLY.exec(text);
  if (!match) return null;
  const digits = match[1]?.replace(/\D/g, '') ?? '';
  if (!digits) return null;
  const parsed = Number.parseInt(digits, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function isClaudeImageMarkerSequence(text: string): boolean {
  const parsed = readClaudeImageMarkerPrefix(text);
  return parsed.count > 0 && parsed.text.length === 0;
}

export function readClaudeImageMarkerPrefix(composer: string): Readonly<{ count: number; text: string }> {
  const prefix = CLAUDE_IMAGE_MARKER_PREFIX.exec(composer)?.[0] ?? '';
  return {
    count: [...prefix.matchAll(CLAUDE_IMAGE_MARKER)].length,
    text: composer.slice(prefix.length),
  };
}

/**
 * During an active paste, Claude can render a collapsed text block alongside native images.
 * Require a text block (with or without a line count) and account for the entire composer.
 * These markers provide evidence only for the paste currently being verified.
 */
export function isClaudeCollapsedPasteComposer(text: string): boolean {
  const blocks = text.match(CLAUDE_PASTE_BLOCKS);
  if (!blocks || text.replace(CLAUDE_PASTE_BLOCKS, '').trim().length !== 0) return false;
  const textBlocks = blocks.filter(block => !isClaudeImageMarkerSequence(block));
  return textBlocks.length > 0 && textBlocks.every(block => parseExactClaudePastedTextMarkerLineCount(block) !== null
    || CLAUDE_PASTED_TEXT_MARKER_WITHOUT_COUNT_ONLY.test(block));
}
