/** Protect fenced code bodies before the inline matcher can consume their delimiters. */
function protectFencedCode(text: string, protectCode: (code: string) => string): string {
  const parts: string[] = [];
  let proseStart = 0;
  let opening: { index: number; bodyStart: number; marker: string; rolePrefix: string } | undefined;

  // Indexed conversations can put a role prefix in front of a message's opening fence.
  for (const match of text.matchAll(/^((?:User|Assistant):[ \t]+)? {0,3}(`{3,}|~{3,})([^\r\n]*)(?:\r?\n|$)/gm)) {
    const [line, rolePrefix = '', marker = '', info = ''] = match;
    if (opening) {
      if (rolePrefix || info.trim() || marker[0] !== opening.marker[0] || marker.length < opening.marker.length) continue;
      parts.push(text.slice(proseStart, opening.index), opening.rolePrefix, protectCode(text.slice(opening.bodyStart, match.index)), '\n');
      proseStart = match.index + line.length;
      opening = undefined;
      continue;
    }

    // A backtick in the info string makes this an inline span or ordinary text.
    if (marker[0] === '`' && info.includes('`')) continue;
    opening = { index: match.index, bodyStart: match.index + line.length, marker, rolePrefix };
  }

  if (opening) {
    // A streaming or clipped preview can end before the closing marker arrives.
    parts.push(text.slice(proseStart, opening.index), opening.rolePrefix, protectCode(text.slice(opening.bodyStart)));
  } else {
    if (parts.length === 0) return text;
    parts.push(text.slice(proseStart));
  }
  return parts.join('');
}

/** Canonical Markdown-to-plain preview. Structured reference labels are already literal text. */
export function stripMarkdown(input: string | readonly (string | Readonly<{ literal: string }>)[], options?: Readonly<{
  /** Indexed conversation snippets prefix original message bodies with these roles. */
  omitRolePrefixes?: boolean;
  /** Search can match the number itself; previews must retain that searchable text. */
  preserveOrderedListNumbers?: boolean;
  /** Line-by-line previews retain pipes because they do not have the surrounding table context. */
  preservePipes?: boolean;
}>): string {
  const literals: string[] = [];
  const protectLiteral = (literal: string) => {
    literals.push(literal);
    return `\u0000${literals.length - 1}\u0000`;
  };
  const restoreLiterals = (text: string) => text.replace(/\u0000(\d+)\u0000/g, (_match, index: string) => literals[Number(index)]!);

  // Protect source NULs before introducing restoration tokens or joining formatted fragments.
  const protectSourceText = (source: string) => source.replace(/\u0000/g, protectLiteral);
  const text = typeof input === 'string' ? protectSourceText(input) : input.map(part => (
    typeof part === 'string' ? protectSourceText(part) : protectLiteral(part.literal)
  )).join('');

  // Code contents are literal, including pipes and Markdown emphasis/link syntax.
  const protectCode = (code: string) => protectLiteral(restoreLiterals(code));
  const protectedText = protectFencedCode(text, protectCode).replace(
    /(^|[^`])(`+)(?!`)([\s\S]*?[^`])\2(?!`)/g,
    (_match, prefix: string, _delimiter: string, code: string) => `${prefix}${protectCode(code)}`,
  );
  const previewText = options?.omitRolePrefixes
    ? protectedText.replace(/^(?:User|Assistant):[ \t]+/gm, '')
    : protectedText;
  const withoutHeadings = previewText.replace(/^#{1,6}\s+/gm, '');
  const withoutTables = options?.preservePipes
    ? withoutHeadings
    : withoutHeadings.replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/gm, '').replace(/\|/g, ' ');
  const withoutMarkdown = withoutTables
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    // Underscore emphasis never opens or closes inside a word (CommonMark), so PROBE_OK_2 and snake_case stay whole.
    .replace(/(^|[^\p{L}\p{N}_])__([^_]+)__(?![\p{L}\p{N}_])/gu, '$1$2')
    .replace(/(^|[^\p{L}\p{N}_])_([^_]+)_(?![\p{L}\p{N}_])/gu, '$1$2')
    .replace(/~~([^~]+)~~/g, '$1')
    // A picture is told by its description.
    .replace(/!?\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^---+$/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, (marker) => options?.preserveOrderedListNumbers ? marker : '');
  return restoreLiterals(withoutMarkdown).replace(/\s+/g, ' ').trim();
}

/** First prose paragraph, without headings or fenced code; the consuming surface owns truncation. */
export function firstMarkdownProse(text: string): string {
  const lines = text.split(/\r?\n/);
  const paragraph: string[] = [];
  let fence: string | undefined;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!.trim().replace(/^(?:>\s*)+/, '');
    const fenceMarker = /^(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (fenceMarker?.[0] === fence[0] && fenceMarker.length >= fence.length) fence = undefined;
      continue;
    }
    const isHeading = /^#{1,6}(?:\s|$)/.test(line)
      || (line.length > 0 && /^\s*(?:=+|-+)\s*$/.test(lines[index + 1] ?? ''));
    const isRule = /^(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,}|=+)$/.test(line);
    if (!line || fenceMarker || isHeading || isRule) {
      if (paragraph.length > 0) break;
      if (fenceMarker) fence = fenceMarker;
      continue;
    }
    const prose = stripMarkdown(line.replace(/^\d+[.)]\s+/, ''));
    if (prose) paragraph.push(prose);
  }
  return paragraph.join(' ');
}
