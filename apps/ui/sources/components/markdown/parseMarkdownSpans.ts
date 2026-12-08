import type { MarkdownSpan } from './parseMarkdown';
import { normalizeMarkdownLinkUrl, readInlineCodeWorkspaceFileReference, type MarkdownLinkNormalizationOptions } from './enriched/enrichedMarkdownLinkHandling';

// Streaming repair completes partial markup before parsing. Keep literal delimiters in finished text.
// Positional groups keep composed patterns compatible with the native regex transform.
const linkPattern = /\[([^\]]+)\](?:\(([^)]+)\))?/;
const codePattern = /`([^`]+)`/;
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
const urlCharacters = /[^\s<>`*[\]]|\[[^\s<>`[\]]*\](?!\()/;
const autoLinkPrefix = /\b(?:https?:\/\/|www\.)/;
function autoLinkSyntax(asterisk: string): string {
    return `(${autoLinkPrefix.source}(?:${urlCharacters.source}|${asterisk})+)`;
}

const inlineSyntax = `${linkPattern.source}|${codePattern.source}`;
const plainAutoLink = autoLinkSyntax(String.raw`\*`);
// Markdown emphasis can start directly after a URL. An asterisk in raw text
// (including a URL path) remains literal when Markdown is not being parsed.
const markdownAutoLink = autoLinkSyntax(String.raw`(?=\*)(?!(?:${emphasisSyntax(false)}))\*`);
const styledPattern = new RegExp(`${inlineSyntax}|${plainAutoLink}`, 'g');
const unstyledPattern = new RegExp(`${inlineSyntax}|${markdownAutoLink}|${emphasisSyntax(true)}`, 'g');
const webPrefixAt = new RegExp(autoLinkPrefix, 'y');
const webAutoLinkAt = new RegExp(markdownAutoLink, 'y');
const plainPattern = new RegExp(plainAutoLink, 'g');
const trailingPunctuationPattern = /[.,}]/;

// The outer syntax tree still needs to see emphasis closers after a URL.
const syntaxTrailingPunctuationPattern = /[.,!?;:}*_~]/;

function trimAutoLinkText(full: string, punctuation: RegExp): string {
    let end = full.length;
    while (end > 0 && punctuation.test(full.charAt(end - 1))) end--;
    if (full[end - 1] === ')') {
        let balance = 0;
        for (let index = 0; index < end; index++) {
            if (full[index] === '(') balance++;
            else if (full[index] === ')') balance--;
        }
        while (end > 0) {
            const last = full.charAt(end - 1);
            if (punctuation.test(last)) end--;
            else if (last === ')' && balance < 0) {
                balance++;
                end--;
            } else break;
        }
    }
    return full.slice(0, end);
}

function webAutoLinkHref(text: string): string {
    return text.startsWith('www.') ? `https://${text}` : text;
}

/** A missing web prefix leaves the other GFM autolink forms to Lezer. */
export function readMarkdownWebAutoLinkAt(source: string, start: number): { text: string; url: string } | null | undefined {
    webPrefixAt.lastIndex = start;
    if (!webPrefixAt.test(source)) return undefined;
    const prefixEnd = webPrefixAt.lastIndex;
    webAutoLinkAt.lastIndex = start;
    const match = webAutoLinkAt.exec(source);
    const text = match ? trimAutoLinkText(match[0], syntaxTrailingPunctuationPattern) : '';
    return text && start + text.length > prefixEnd ? { text, url: webAutoLinkHref(text) } : null;
}

type EmitSpan = (span: MarkdownSpan, sourceStart: number) => void;

function emitAutoLink(full: string, sourceStart: number, styles: MarkdownSpan['styles'], emit: EmitSpan): void {
    const text = trimAutoLinkText(full, trailingPunctuationPattern);
    emit({ styles, text, url: webAutoLinkHref(text) }, sourceStart);
    if (text.length < full.length) {
        emit({ styles, text: full.slice(text.length), url: null }, sourceStart + text.length);
    }
}

function emitPlainTextWithAutoLinks(text: string, sourceStart: number, styles: MarkdownSpan['styles'], emit: EmitSpan): void {
    let lastIndex = 0;
    for (const match of text.matchAll(plainPattern)) {
        if (match.index > lastIndex) {
            emit({ styles, text: text.slice(lastIndex, match.index), url: null }, sourceStart + lastIndex);
        }
        emitAutoLink(match[0], sourceStart + match.index, styles, emit);
        lastIndex = match.index + match[0].length;
    }
    if (lastIndex < text.length) {
        emit({ styles, text: text.slice(lastIndex), url: null }, sourceStart + lastIndex);
    }
}

/** Plain text with its bare http(s)/www URLs as link spans; markdown syntax stays literal. */
export function splitPlainTextWithAutoLinks(text: string): MarkdownSpan[] {
    const spans: MarkdownSpan[] = [];
    emitPlainTextWithAutoLinks(text, 0, [], (span) => { spans.push(span); });
    return spans;
}

function emitInlineSpans(
    markdown: string,
    sourceStart: number,
    header: boolean,
    options: MarkdownLinkNormalizationOptions,
    emit: EmitSpan,
    emphasis?: MarkdownSpan['styles'],
): void {
    const styles = emphasis ?? [];
    let styledText = '';
    let styledTextStart = 0;
    const flush = () => {
        if (styledText) emit({ styles, text: styledText, url: null }, styledTextStart);
        styledText = '';
    };
    const append: EmitSpan = emphasis ? (span, start) => {
        if (span.url !== null) {
            flush();
            emit(span, start);
            return;
        }
        if (styledTextStart + styledText.length !== start) flush();
        if (!styledText) styledTextStart = start;
        styledText += span.text;
    } : emit;

    let lastIndex = 0;
    for (const match of markdown.matchAll(emphasis ? styledPattern : unstyledPattern)) {
        if (match.index > lastIndex) {
            append({ styles, text: markdown.slice(lastIndex, match.index), url: null }, sourceStart + lastIndex);
        }
        const [, label, destination, code, autoLink, bold, italic] = match;
        const start = sourceStart + match.index;
        const codeUrl = code && options.workspaceFileLinks ? readInlineCodeWorkspaceFileReference(code) : null;
        if (bold || italic) {
            emitInlineSpans(bold || italic, start + (bold ? 2 : 1), header, options, emit, header ? [] : [bold ? 'bold' : 'italic']);
        } else if (label && destination) {
            append({ styles, text: label, url: normalizeMarkdownLinkUrl(destination, options) }, start + 1);
        } else if (code && (!emphasis || codeUrl)) {
            append({ styles: [...styles, 'code'], text: code, url: codeUrl }, start + 1);
        } else if (autoLink) {
            emitAutoLink(autoLink, start, styles, append);
        } else {
            append({ styles, text: match[0], url: null }, start);
        }
        lastIndex = match.index + match[0].length;
    }
    if (lastIndex < markdown.length) {
        append({ styles, text: markdown.slice(lastIndex), url: null }, sourceStart + lastIndex);
    }
    flush();
}

export function parseMarkdownSpans(
    markdown: string,
    header: boolean,
    options: MarkdownLinkNormalizationOptions = {},
    // Table Find projects the same leaves back into the original cell text.
    onSpanSource?: EmitSpan,
): MarkdownSpan[] {
    const spans: MarkdownSpan[] = [];
    emitInlineSpans(markdown, 0, header, options, (span, sourceStart) => {
        spans.push(span);
        onSpanSource?.(span, sourceStart);
    });
    return spans;
}
