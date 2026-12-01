import type { MarkdownSpan } from "./parseMarkdown";
import { normalizeMarkdownLinkUrl } from './enriched/enrichedMarkdownLinkHandling';

// Streaming repair completes partial markup before parsing. Keep literal delimiters in finished text.
// Positional groups only: Babel emulates named groups with a RegExp subclass, and Hermes' matchAll
// ignores subclasses, so `match.groups` is undefined on native.
const linkPattern = /\[([^\]]+)\](?:\(([^)]+)\))?/;
const codePattern = /`([^`]+)`/;
const pattern = new RegExp([
    /\*\*(.+?)\*\*/,
    /\*([^\s*](?:[^*]*[^\s*])?)\*/,
    linkPattern,
    codePattern,
].map((token) => token.source).join('|'), 'g');
const styledContentPattern = new RegExp(`${codePattern.source}|${linkPattern.source}`, 'g');

const autoLinkPattern = /\b((?:https?:\/\/|www\.)[^\s<]+)/g;
const trailingPunctuationPattern = /[.,)\]}]+$/;

function sameStyles(a: MarkdownSpan['styles'], b: MarkdownSpan['styles']): boolean {
    return a.length === b.length && a.every((s, i) => s === b[i]);
}

function pushMergedSpan(out: MarkdownSpan[], span: MarkdownSpan): void {
    const prev = out[out.length - 1];
    if (prev && prev.url === null && span.url === null && sameStyles(prev.styles, span.styles)) {
        prev.text += span.text;
        return;
    }
    out.push(span);
}

function splitPlainTextWithAutoLinks(text: string, styles: MarkdownSpan['styles'] = []): MarkdownSpan[] {
/** Plain text with its bare http(s)/www URLs as link spans; markdown syntax stays literal. */
export function splitPlainTextWithAutoLinks(text: string): MarkdownSpan[] {
    const out: MarkdownSpan[] = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    autoLinkPattern.lastIndex = 0;

    while ((match = autoLinkPattern.exec(text)) !== null) {
        const full = match[1] ?? '';
        const start = match.index;

        if (start > lastIndex) {
            pushMergedSpan(out, { styles: [...styles], text: text.slice(lastIndex, start), url: null });
        }

        let urlText = full;
        const trimmed = urlText.replace(trailingPunctuationPattern, '');
        urlText = trimmed || urlText;

        const trailing = full.slice(urlText.length);

        const href = urlText.startsWith('www.') ? `https://${urlText}` : urlText;
        out.push({ styles: [...styles], text: urlText, url: href });

        if (trailing) {
            pushMergedSpan(out, { styles: [...styles], text: trailing, url: null });
        }

        lastIndex = start + full.length;
    }

    if (lastIndex < text.length) {
        pushMergedSpan(out, { styles: [...styles], text: text.slice(lastIndex), url: null });
    }

    return out;
}

function explicitLinkSpan(text: string, destination: string, styles: MarkdownSpan['styles'] = []): MarkdownSpan {
    return { styles, text, url: normalizeMarkdownLinkUrl(destination) };
}

function parseStyledSpans(inner: string, styles: MarkdownSpan['styles']): MarkdownSpan[] {
    const spans: MarkdownSpan[] = [];
    let lastIndex = 0;

    for (const match of inner.matchAll(styledContentPattern)) {
        const { linkText, destination } = match.groups!;
    for (const match of inner.matchAll(boldContentPattern)) {
        const [, , linkText, destination] = match;
        // Keep code and unfinished link syntax literal inside bold text.
        if (!linkText || !destination) continue;
        if (match.index > lastIndex) {
            for (const s of splitPlainTextWithAutoLinks(inner.slice(lastIndex, match.index), styles)) {
                pushMergedSpan(spans, s);
            }
        }
        if (linkText && destination) {
            spans.push(explicitLinkSpan(linkText, destination, [...styles]));
        } else {
            // Keep inline code and unfinished bracket syntax literal without auto-linking.
            pushMergedSpan(spans, { styles: [...styles], text: match[0], url: null });
        }
        lastIndex = match.index + match[0].length;
    }
    if (lastIndex < inner.length) {
        for (const s of splitPlainTextWithAutoLinks(inner.slice(lastIndex), styles)) {
            pushMergedSpan(spans, s);
        }
    }
    return spans;
}

export function parseMarkdownSpans(markdown: string, header: boolean) {
    const spans: MarkdownSpan[] = [];
    let lastIndex = 0;
    for (const match of markdown.matchAll(pattern)) {
        const plainText = markdown.slice(lastIndex, match.index);
        if (plainText) {
            spans.push(...splitPlainTextWithAutoLinks(plainText));
        }

        const [, bold, italic, linkText, destination, code] = match;
        if (bold) {
            spans.push(...parseStyledSpans(bold, header ? [] : ['bold']));
        } else if (italic) {
            spans.push(...parseStyledSpans(italic, header ? [] : ['italic']));
        } else if (linkText) {
            spans.push(destination
                ? explicitLinkSpan(linkText, destination)
                : { styles: [], text: `[${linkText}]`, url: null });
        } else if (code) {
            spans.push({ styles: ['code'], text: code, url: null });
        }
        lastIndex = match.index + match[0].length;
    }

    // If there's any text remaining after the last match, treat it as plain
    if (lastIndex < markdown.length) {
        spans.push(...splitPlainTextWithAutoLinks(markdown.slice(lastIndex)));
    }

    return spans;
}
