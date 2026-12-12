import type { MarkdownSpan } from './parseMarkdown';
import { normalizeMarkdownLinkUrl, readInlineCodeExternalUrl, trimAutoLinkText } from './markdownLinkPolicy';
import { readMarkdownInlineCode, type MarkdownInlineCode } from './markdownSyntax';

// Positional groups keep composed patterns compatible with the native regex transform.
const linkPattern = /\[([^\]]+)\](?:\(([^)]+)\))?/;
const codePattern = /(\x00+)/;
const emphasisTokens = [
    [String.raw`\*\*`, /.+?/],
    [String.raw`\*`, /[^\s*](?:[^*]*[^\s*])?/],
] as const;

function emphasisSyntax(capture: boolean): string {
    return emphasisTokens.map(([delimiter, content]) => (
        `${delimiter}${capture ? `(${content.source})` : content.source}${delimiter}`
    )).join('|');
}

// Balanced brackets can be part of a URL (e.g. query keys or IPv6). A bracketed
// label followed by a destination belongs to the explicit link token.
const urlCharacters = /[^\s<>`*\x00[\]]|\[[^\s<>`\x00[\]]*\](?!\()/;
function autoLinkSyntax(asterisk: string): string {
    return String.raw`\b((?:https?:\/\/|www\.)(?:${urlCharacters.source}|${asterisk})+)`;
}

const inlineSyntax = `${linkPattern.source}|${codePattern.source}`;
const plainAutoLink = autoLinkSyntax(String.raw`\*`);
// Markdown emphasis can start directly after a URL. An asterisk in raw text
// (including a URL path) remains literal when Markdown is not being parsed.
const markdownAutoLink = autoLinkSyntax(String.raw`(?=\*)(?!(?:${emphasisSyntax(false)}))\*`);
const styledPattern = new RegExp(`${inlineSyntax}|${plainAutoLink}`, 'g');
const unstyledPattern = new RegExp(`${inlineSyntax}|${markdownAutoLink}|${emphasisSyntax(true)}`, 'g');
const plainPattern = new RegExp(plainAutoLink, 'g');
type AppendSpan = (span: MarkdownSpan) => void;

function pushMergedSpan(out: MarkdownSpan[], span: MarkdownSpan): void {
    const previous = out[out.length - 1];
    if (previous?.url === null && span.url === null && previous.styles === span.styles) {
        previous.text += span.text;
    } else {
        out.push(span);
    }
}

function appendAutoLink(full: string, styles: MarkdownSpan['styles'], append: AppendSpan): void {
    const text = trimAutoLinkText(full);
    const href = text.startsWith('www.') ? `https://${text}` : text;
    append({ styles, text, url: href });
    if (text.length < full.length) {
        append({ styles, text: full.slice(text.length), url: null });
    }
}

/** Plain text with its bare http(s)/www URLs as link spans; markdown syntax stays literal. */
export function splitPlainTextWithAutoLinks(text: string): MarkdownSpan[] {
    const spans: MarkdownSpan[] = [];
    let lastIndex = 0;
    for (const match of text.matchAll(plainPattern)) {
        if (match.index > lastIndex) {
            spans.push({ styles: [], text: text.slice(lastIndex, match.index), url: null });
        }
        appendAutoLink(match[0], [], (span) => spans.push(span));
        lastIndex = match.index + match[0].length;
    }
    if (lastIndex < text.length) {
        spans.push({ styles: [], text: text.slice(lastIndex), url: null });
    }
    return spans;
}

function appendInlineCode(
    markdown: string,
    codes: readonly MarkdownInlineCode[],
    styles: MarkdownSpan['styles'],
    append: AppendSpan,
): void {
    const link = codes[0].explicitLink;
    const url = link?.destination ? normalizeMarkdownLinkUrl(link.destination) : null;
    let cursor = link?.labelFrom ?? codes[0].from;
    for (const code of codes) {
        if (cursor < code.from) {
            append({ styles, text: markdown.slice(cursor, code.from), url });
        }
        append({
            styles: [...styles, 'code'],
            text: code.text,
            url: link ? url : readInlineCodeExternalUrl(code.text),
        });
        cursor = code.to;
    }
    if (link && cursor < link.labelTo) {
        append({ styles, text: markdown.slice(cursor, link.labelTo), url });
    }
}

function parseInlineSpans(
    markdown: string,
    masked: string,
    codeTokens: ReadonlyMap<number, readonly MarkdownInlineCode[]>,
    from: number,
    to: number,
    header: boolean,
    emphasis?: MarkdownSpan['styles'],
): MarkdownSpan[] {
    const spans: MarkdownSpan[] = [];
    const styles = emphasis ?? [];
    const append: AppendSpan = emphasis ? (span) => pushMergedSpan(spans, span) : (span) => spans.push(span);
    const pattern = new RegExp(emphasis ? styledPattern : unstyledPattern);
    const input = masked.slice(from, to);
    let cursor = from;
    for (let match = pattern.exec(input); match; match = pattern.exec(input)) {
        const start = from + match.index;
        if (start > cursor) {
            append({ styles, text: markdown.slice(cursor, start), url: null });
        }

        const [, label, destination, codeToken, autoLink, bold, italic] = match;
        const codes = codeToken ? codeTokens.get(start) : undefined;
        cursor = start + match[0].length;
        if (bold || italic) {
            const contentStart = start + (bold ? 2 : 1);
            spans.push(...parseInlineSpans(markdown, masked, codeTokens, contentStart,
                contentStart + (bold || italic).length, header, header ? [] : [bold ? 'bold' : 'italic']));
        } else if (codes) {
            const code = codes[0];
            cursor = code.explicitLink?.to ?? code.to;
            pattern.lastIndex = cursor - from;
            if (emphasis && !code.explicitLink && !readInlineCodeExternalUrl(code.text)) {
                append({ styles, text: markdown.slice(start, cursor), url: null });
            } else {
                appendInlineCode(markdown, codes, styles, append);
            }
        } else if (label && destination) {
            append({ styles, text: label, url: normalizeMarkdownLinkUrl(destination) });
        } else if (autoLink) {
            appendAutoLink(autoLink, styles, append);
        } else {
            append({ styles, text: markdown.slice(start, cursor), url: null });
        }
    }
    if (cursor < to) {
        append({ styles, text: markdown.slice(cursor, to), url: null });
    }
    return spans;
}

export function parseMarkdownSpans(markdown: string, header: boolean): MarkdownSpan[] {
    const codeTokens = new Map<number, MarkdownInlineCode[]>();
    const chunks: string[] = [];
    let cursor = 0;
    for (const code of readMarkdownInlineCode(markdown)) {
        const from = code.explicitLink?.from ?? code.from;
        const to = code.explicitLink?.to ?? code.to;
        const token = codeTokens.get(from);
        if (token) {
            token.push(code);
            continue;
        }
        // Keep source offsets and shield code from the surrounding text/emphasis matcher.
        chunks.push(markdown.slice(cursor, from), '\0'.repeat(to - from));
        codeTokens.set(from, [code]);
        cursor = to;
    }
    const masked = cursor === 0 ? markdown : chunks.join('') + markdown.slice(cursor);
    return parseInlineSpans(markdown, masked, codeTokens, 0, markdown.length, header);
}
