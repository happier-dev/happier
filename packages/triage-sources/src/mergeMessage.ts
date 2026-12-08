import type { TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';

export const MERGE_MESSAGE_STRIPPING_UNAVAILABLE: TriageSourceFailureV1 = Object.freeze({
  class: 'unsupportedContract',
  code: 'merge_message_stripping_unavailable',
});

/** GitHub defaults only when the caller supplied neither a title nor a body. */
export function hasExplicitMergeMessage(input: unknown): boolean {
  if (typeof input !== 'object' || input === null) return false;
  return ('commitTitle' in input && typeof input.commitTitle === 'string' && input.commitTitle.trim().length > 0)
    || ('commitMessage' in input && typeof input.commitMessage === 'string' && input.commitMessage.trim().length > 0);
}

// Exact agent attribution addresses seen in this repository's commit history.
const AGENT_CO_AUTHOR_EMAILS = new Set([
  'antigravity@happier.dev',
  'cursoragent@cursor.com',
  'noreply@anthropic.com',
  'noreply@openai.com',
]);

const TRAILER = /^([a-z0-9][a-z0-9-]*):[\t ]*(.*)$/iu;
const CO_AUTHOR = /^[^<>\r\n]+<([^<>\s]+)>[\t ]*$/u;

function lineText(line: string): string {
  return line.replace(/\r?\n$/u, '');
}

/** Drop known agent co-authors from a final trailer paragraph, preserving the bytes of other trailers. */
export function stripAgentCoAuthorTrailers(message: string): string {
  const lines = message.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
  let end = lines.length;
  while (end > 0 && lineText(lines[end - 1]!).trim() === '') end -= 1;
  let start = end;
  while (start > 0 && lineText(lines[start - 1]!).trim() !== '') start -= 1;

  const retained: string[] = [];
  let removed = false;
  let discardContinuation = false;
  for (let index = start; index < end; index += 1) {
    const line = lines[index]!;
    if (index > start && /^[\t ]/u.test(line)) {
      if (!discardContinuation) retained.push(line);
      continue;
    }
    const trailer = TRAILER.exec(lineText(line));
    if (trailer === null) return message;
    const coAuthor = trailer[1]!.toLowerCase() === 'co-authored-by' ? CO_AUTHOR.exec(trailer[2]!) : null;
    discardContinuation = coAuthor !== null && AGENT_CO_AUTHOR_EMAILS.has(coAuthor[1]!.toLowerCase());
    if (discardContinuation) removed = true;
    else retained.push(line);
  }
  if (!removed) return message;
  if (retained.length > 0) return [...lines.slice(0, start), ...retained, ...lines.slice(end)].join('');

  // Remove the footer separator as well when the footer contained only agents.
  while (start > 0 && lineText(lines[start - 1]!).trim() === '') start -= 1;
  return [...lines.slice(0, start), ...lines.slice(end)].join('');
}
