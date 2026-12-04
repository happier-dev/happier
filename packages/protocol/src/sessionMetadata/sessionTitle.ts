import { isHappierSessionTitleInstructionEchoV1 } from '../prompts/sessionTitleInstructionsV1.js';

/** Whether the Session already has a title that automatic initialization must preserve. */
export function hasSessionTitleInMetadata(sessionMetadata: unknown): boolean {
  const metadata = sessionMetadata && typeof sessionMetadata === 'object' && !Array.isArray(sessionMetadata)
    ? sessionMetadata as Record<string, unknown>
    : null;
  const summary = metadata?.summary;
  const summaryText = summary && typeof summary === 'object' && !Array.isArray(summary) && 'text' in summary
    ? summary.text
    : null;
  // A native preview could have filled summary.text before echo filtering was added.
  if (typeof summaryText === 'string' && summaryText.trim() && !isHappierSessionTitleInstructionEchoV1(summaryText)) return true;
  const legacyName = metadata?.name;
  return typeof legacyName === 'string' && legacyName.trim().length > 0;
}

/** Interpret a literal title directive in the first line of a new session's message. */
export function readFirstMessageTitle(text: string): { title: string; hasBody: boolean } | null {
  const newline = text.indexOf('\n');
  const line = newline < 0 ? text : text.slice(0, newline);
  const title = /^TITLE:[ \t]+(.*)$/.exec(line.trimEnd())?.[1]?.trim();
  return title ? { title, hasBody: newline >= 0 && text.slice(newline + 1).trim().length > 0 } : null;
}
