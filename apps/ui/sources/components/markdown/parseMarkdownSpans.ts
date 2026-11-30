import type { MarkdownSpan } from "./parseMarkdown";
import { normalizeMarkdownLinkUrl } from './enriched/enrichedMarkdownLinkHandling';

// Streaming repair completes partial markup before parsing. Keep literal delimiters in finished text.
const linkPattern = /\[(?<linkText>[^\]]+)\](?:\((?<destination>[^)]+)\))?/;
const codePattern = /`(?<code>[^`]+)`/;
const pattern = new RegExp([
    /\*\*(?<bold>.+?)\*\*/,
    /\*(?<italic>[^\s*](?:[^*]*[^\s*])?)\*/,
    linkPattern,
    codePattern,
].map((token) => token.source).join('|'), 'g');
const styledContentPattern = new RegExp(`${codePattern.source}|${linkPattern.source}`, 'g');
const boldContentPattern = new RegExp(`${codePattern.source}|${linkPattern.source}`, 'g');

const autoLinkPattern = /\b((?:https?:\/\/|www\.)[^\s<]+)/g;
const trailingPunctuationPattern = /[.,)\]}]+$/;

function splitPlainTextWithAutoLinks(text: string, styles: MarkdownSpan['styles'] = []): MarkdownSpan[] {
    const out: MarkdownSpan[] = [];
    let lastIndex = 0;

    for (const match of text.matchAll(autoLinkPattern)) {
        const full = match[1] ?? '';
        const start = match.index;

        if (start > lastIndex) {
            out.push({ styles: [...styles], text: text.slice(lastIndex, start), url: null });
        }

        let urlText = full;
        const trimmed = urlText.replace(trailingPunctuationPattern, '');
        urlText = trimmed || urlText;

        const trailing = full.slice(urlText.length);

        const href = urlText.startsWith('www.') ? `https://${urlText}` : urlText;
        out.push({ styles: [...styles], text: urlText, url: href });

        if (trailing) {
            out.push({ styles: [...styles], text: trailing, url: null });
        }

        lastIndex = start + full.length;
    }

    if (lastIndex < text.length) {
        out.push({ styles: [...styles], text: text.slice(lastIndex), url: null });
    }

    return out;
}

function pushMergedSpans(target: MarkdownSpan[], next: MarkdownSpan[]): void {
    for (const span of next) {
        const prev = target[target.length - 1];
        if (
            prev &&
            prev.url === null &&
            span.url === null &&
            prev.styles.length === span.styles.length &&
            prev.styles.every((style, i) => style === span.styles[i])
        ) {
            prev.text += span.text;
        } else {
            target.push(span);
        }
    }
}

function explicitLinkSpan(text: string, destination: string, styles: MarkdownSpan['styles'] = []): MarkdownSpan {
    return { styles, text, url: normalizeMarkdownLinkUrl(destination) };
}

function parseStyledSpans(inner: string, styles: MarkdownSpan['styles']): MarkdownSpan[] {
    const spans: MarkdownSpan[] = [];
    let lastIndex = 0;

    for (const match of inner.matchAll(styledContentPattern)) {
        const { code, linkText, destination } = match.groups!;
        if (code) {
            if (match.index > lastIndex) {
                pushMergedSpans(spans, splitPlainTextWithAutoLinks(inner.slice(lastIndex, match.index), styles));
            }
            pushMergedSpans(spans, [{ styles: [...styles], text: match[0], url: null }]);
            lastIndex = match.index + match[0].length;
            continue;
        }
        // Keep unfinished link syntax literal inside styled text.
        if (!linkText || !destination) continue;
        if (match.index > lastIndex) {
            pushMergedSpans(spans, splitPlainTextWithAutoLinks(inner.slice(lastIndex, match.index), styles));
function parseBoldSpans(inner: string, header: boolean): MarkdownSpan[] {
    const styles: MarkdownSpan['styles'] = header ? [] : ['bold'];
    const spans: MarkdownSpan[] = [];
    let lastIndex = 0;

    for (const match of inner.matchAll(boldContentPattern)) {
        const { linkText, destination } = match.groups!;
        // Keep code and unfinished link syntax literal inside bold text.
        if (!linkText || !destination) continue;
        if (match.index > lastIndex) {
            spans.push({ styles: [...styles], text: inner.slice(lastIndex, match.index), url: null });
        }
        spans.push(explicitLinkSpan(linkText, destination, [...styles]));
        lastIndex = match.index + match[0].length;
    }
    if (lastIndex < inner.length) {
        pushMergedSpans(spans, splitPlainTextWithAutoLinks(inner.slice(lastIndex), styles));
        spans.push({ styles, text: inner.slice(lastIndex), url: null });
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

        const { bold, italic, linkText, destination, code } = match.groups!;
        if (bold) {
            spans.push(...parseStyledSpans(bold, header ? [] : ['bold']));
        } else if (italic) {
            spans.push(...parseStyledSpans(italic, header ? [] : ['italic']));
            spans.push(...parseBoldSpans(bold, header));
        } else if (italic) {
            spans.push({ styles: header ? [] : ['italic'], text: italic, url: null });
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
