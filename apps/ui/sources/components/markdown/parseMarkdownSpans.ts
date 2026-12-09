import type { MarkdownSpan } from './parseMarkdown';
import { normalizeMarkdownLinkUrl } from './enriched/enrichedMarkdownLinkHandling';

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
    if (previous?.url === null && span.url === null) {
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


/**
 * Splits the text around multi-backtick code spans (`` `` `` and longer). A span only closes on a
 * backtick run of exactly the same length as its opener, so single backticks inside them stay literal.
 * Runs of length one are left for the legacy single-backtick pattern untouched, and unmatched runs fall
 * through to it as before. Returns null when no multi-backtick span is present, so the common path
 * allocates nothing.
 */
function splitMultiBacktickCodeSegments(markdown: string): Array<{ code: boolean; text: string }> | null {
    if (!markdown.includes('``')) return null;
    const segments: Array<{ code: boolean; text: string }> = [];
    let plainStart = 0;
    let index = 0;
    let found = false;
    while (index < markdown.length) {
        if (markdown[index] !== '`') {
            index++;
            continue;
        }
        let runEnd = index + 1;
        while (runEnd < markdown.length && markdown[runEnd] === '`') runEnd++;
        const runLength = runEnd - index;
        if (runLength < 2) {
            index = runEnd;
            continue;
        }
        let closeStart = -1;
        let closeEnd = -1;
        let search = runEnd;
        while (search < markdown.length) {
            const tick = markdown.indexOf('`', search);
            if (tick === -1) break;
            let end = tick + 1;
            while (end < markdown.length && markdown[end] === '`') end++;
            if (end - tick === runLength) {
                closeStart = tick;
                closeEnd = end;
                break;
            }
            search = end;
        }
        if (closeStart === -1) {
            index = runEnd;
            continue;
        }
        segments.push({ code: false, text: markdown.slice(plainStart, index) });
        segments.push({ code: true, text: markdown.slice(runEnd, closeStart) });
        plainStart = closeEnd;
        index = closeEnd;
        found = true;
    }
    if (!found) return null;
    segments.push({ code: false, text: markdown.slice(plainStart) });
    return segments;
}

function parseInlineSpansPlain(markdown: string, header: boolean, emphasis?: MarkdownSpan['styles']): MarkdownSpan[] {
    const spans: MarkdownSpan[] = [];
    const styles = emphasis ?? [];
    const append: AppendSpan = emphasis ? (span) => pushMergedSpan(spans, span) : (span) => spans.push(span);
    let lastIndex = 0;
    for (const match of markdown.matchAll(emphasis ? styledPattern : unstyledPattern)) {
        if (match.index > lastIndex) {
            append({ styles, text: markdown.slice(lastIndex, match.index), url: null });
        }

        const [, label, destination, code, autoLink, bold, italic] = match;
        if (bold || italic) {
            spans.push(...parseInlineSpans(bold || italic, header, header ? [] : [bold ? 'bold' : 'italic']));
        } else if (label && destination) {
            append({ styles, text: label, url: normalizeMarkdownLinkUrl(destination) });
        } else if (code && !emphasis) {
            append({ styles: ['code'], text: code, url: null });
        } else if (autoLink) {
            appendAutoLink(autoLink, styles, append);
        } else {
            append({ styles, text: match[0], url: null });
        }
        lastIndex = match.index + match[0].length;
    }
    if (lastIndex < markdown.length) {
        append({ styles, text: markdown.slice(lastIndex), url: null });
    }
    return spans;
}

function parseInlineSpans(markdown: string, header: boolean, emphasis?: MarkdownSpan['styles']): MarkdownSpan[] {
    if (!emphasis) {
        const segments = splitMultiBacktickCodeSegments(markdown);
        if (segments) {
            const spans: MarkdownSpan[] = [];
            for (const segment of segments) {
                if (segment.code) {
                    spans.push({ styles: ['code'], text: segment.text, url: null });
                } else if (segment.text.length > 0) {
                    spans.push(...parseInlineSpansPlain(segment.text, header, undefined));
                }
            }
            return spans;
        }
    }
    return parseInlineSpansPlain(markdown, header, emphasis);
}

export function parseMarkdownSpans(markdown: string, header: boolean): MarkdownSpan[] {
    return parseInlineSpans(markdown, header);
}
