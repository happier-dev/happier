import type { MarkdownSpan } from './parseMarkdown';
import { normalizeMarkdownLinkUrl } from './enriched/enrichedMarkdownLinkHandling';

// Positional groups keep composed patterns compatible with the native regex transform.
const linkPattern = /\[([^\]]+)\](?:\(([^)]+)\))?/;
const singleBacktickCode = /`*`([^`]+)`/y;
const codeOpener = /(`+)/;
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
function autoLinkSyntax(asterisk: string): string {
    return String.raw`\b((?:https?:\/\/|www\.)(?:${urlCharacters.source}|${asterisk})+)`;
}

const inlineSyntax = `${linkPattern.source}|${codeOpener.source}`;
const plainAutoLink = autoLinkSyntax(String.raw`\*`);
// Markdown emphasis can start directly after a URL. An asterisk in raw text
// (including a URL path) remains literal when Markdown is not being parsed.
const markdownAutoLink = autoLinkSyntax(String.raw`(?=\*)(?!(?:${emphasisSyntax(false)}))\*`);
const styledPattern = new RegExp(`${inlineSyntax}|${plainAutoLink}`, 'g');
const unstyledPattern = new RegExp(`${inlineSyntax}|${markdownAutoLink}|${emphasisSyntax(true)}`, 'g');
const plainPattern = new RegExp(plainAutoLink, 'g');
const trailingPunctuationPattern = /[.,}]/;

function trimAutoLinkText(full: string): string {
    let end = full.length;
    while (end > 0 && trailingPunctuationPattern.test(full.charAt(end - 1))) end--;
    if (full[end - 1] === ')') {
        let balance = 0;
        for (let index = 0; index < end; index++) {
            if (full[index] === '(') balance++;
            else if (full[index] === ')') balance--;
        }
        while (end > 0) {
            const last = full.charAt(end - 1);
            if (trailingPunctuationPattern.test(last)) end--;
            else if (last === ')' && balance < 0) {
                balance++;
                end--;
            } else break;
        }
    }
    return full.slice(0, end);
}

type AppendSpan = (span: MarkdownSpan) => void;

function pushMergedSpan(out: MarkdownSpan[], span: MarkdownSpan): void {
    const previous = out[out.length - 1];
    if (previous?.url === null && span.url === null && !previous.styles.includes('code') && !span.styles.includes('code')) {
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

function indexMultiBacktickClosers(markdown: string): Map<number, number> {
    const previousByLength = new Map<number, number>();
    const closerByOpener = new Map<number, number>();
    for (const { 0: run, index } of markdown.matchAll(/`{2,}/g)) {
        const previous = previousByLength.get(run.length);
        if (previous !== undefined) closerByOpener.set(previous, index);
        previousByLength.set(run.length, index);
    }
    return closerByOpener;
}

function normalizeInlineCodeText(rawCode: string): string {
    const text = rawCode.replace(/\n/g, ' ');
    const leadingPadding = text.startsWith(' ') && text.endsWith(' ') && /[^ ]/.test(text) ? 1 : 0;
    return leadingPadding ? text.slice(1, -1) : text;
}

function parseInlineSpans(markdown: string, header: boolean, emphasis?: MarkdownSpan['styles']): MarkdownSpan[] {
    const spans: MarkdownSpan[] = [];
    const styles = emphasis ?? [];
    const append: AppendSpan = emphasis ? (span) => pushMergedSpan(spans, span) : (span) => spans.push(span);
    let lastIndex = 0;
    const pattern = emphasis ? styledPattern : unstyledPattern;
    pattern.lastIndex = 0;
    let multiBacktickClosers: Map<number, number> | undefined;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(markdown)) !== null) {
        const [, label, destination, ticks, autoLink, bold, italic] = match;
        let token = match[0];
        let multiCode: string | undefined;
        let singleCode: string | undefined;
        if (ticks) {
            // A previous single-backtick span can already have consumed the first tick in this run.
            const close = ticks.length > 1 && markdown[match.index - 1] !== '`'
                ? (multiBacktickClosers ??= indexMultiBacktickClosers(markdown)).get(match.index)
                : undefined;
            if (close === undefined) {
                singleBacktickCode.lastIndex = match.index;
                const legacy = singleBacktickCode.exec(markdown);
                if (!legacy) continue;
                [token, singleCode] = legacy;
                pattern.lastIndex = singleBacktickCode.lastIndex;
            } else {
                multiCode = markdown.slice(match.index + ticks.length, close);
                pattern.lastIndex = close + ticks.length;
            }
        }
        const plainEnd = match.index + (singleCode !== undefined && !emphasis ? token.length - singleCode.length - 2 : 0);
        if (plainEnd > lastIndex) {
            append({ styles, text: markdown.slice(lastIndex, plainEnd), url: null });
        }
        if (bold || italic) {
            const savedLastIndex = pattern.lastIndex;
            for (const span of parseInlineSpans(bold || italic, header, header ? [] : [bold ? 'bold' : 'italic'])) {
                spans.push(span);
            }
            pattern.lastIndex = savedLastIndex;
        } else if (label && destination) {
            append({ styles, text: label, url: normalizeMarkdownLinkUrl(destination) });
        } else if (multiCode !== undefined) {
            append({ styles: [...styles, 'code'], text: normalizeInlineCodeText(multiCode), url: null });
        } else if (singleCode !== undefined && !emphasis) {
            append({ styles: ['code'], text: singleCode, url: null });
        } else if (autoLink) {
            appendAutoLink(autoLink, styles, append);
        } else {
            append({ styles, text: token, url: null });
        }
        lastIndex = pattern.lastIndex;
    }
    if (lastIndex < markdown.length) {
        append({ styles, text: markdown.slice(lastIndex), url: null });
    }
    return spans;
}

export function parseMarkdownSpans(markdown: string, header: boolean): MarkdownSpan[] {
    return parseInlineSpans(markdown, header);
}
