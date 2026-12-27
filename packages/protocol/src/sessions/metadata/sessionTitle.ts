import { isHappierSessionTitleInstructionEchoV1 } from '../../prompts/sessionTitleInstructionsV1.js';
import { readSessionInputPromptTitleTextV1 } from '../messages/sessionInputPromptFramesV1.js';

/** A Happier Session title survives native Agent conversation replacement. */
export function readSessionTitleInMetadata(sessionMetadata: unknown): string | null {
  const metadata = sessionMetadata && typeof sessionMetadata === 'object' && !Array.isArray(sessionMetadata)
    ? sessionMetadata as Record<string, unknown>
    : null;
  const summary = metadata?.summary;
  const summaryText = summary && typeof summary === 'object' && !Array.isArray(summary) && 'text' in summary
    ? summary.text
    : null;
  const title = typeof summaryText === 'string' ? summaryText.trim() : '';
  if (title && !isHappierSessionTitleInstructionEchoV1(readSessionInputPromptTitleTextV1(title))) return title;
  const legacyName = metadata?.name;
  return typeof legacyName === 'string' ? legacyName.trim() || null : null;
}

export function hasSessionTitleInMetadata(sessionMetadata: unknown): boolean {
  return readSessionTitleInMetadata(sessionMetadata) !== null;
}

/**
 * Read a literal title directive from the first line of new Session input.
 * A start is read more than once on its way, so a body that begins like a title keeps an empty line before it.
 */
export function readFirstMessageTitle(text: string): { title: string; body: string } | null {
  const newline = text.indexOf('\n');
  const line = newline < 0 ? text : text.slice(0, newline);
  const title = /^TITLE:[ \t]+(.*)$/.exec(line.trimEnd())?.[1]?.trim();
  if (!title) return null;
  const body = newline < 0 ? '' : text.slice(newline + 1);
  if (!body.trim()) return { title, body: '' };
  return { title, body: /^TITLE:[ \t]/.test(body) ? `\n${body}` : body };
}
