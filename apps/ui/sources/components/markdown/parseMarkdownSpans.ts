import type { MarkdownSpan } from "./parseMarkdown";
import { normalizeMarkdownLinkUrl } from './enriched/enrichedMarkdownLinkHandling';

// Streaming repair completes partial markup before parsing. Keep literal delimiters in finished text.
// Whole literals only: on native, Babel rewrites named groups and drops the names from `.source`,
// so a RegExp rebuilt from sources matches with `groups` undefined.
const pattern = /\*\*(?<bold>.+?)\*\*|\*(?<italic>[^\s*](?:[^*]*[^\s*])?)\*|\[(?<linkText>[^\]]+)\](?:\((?<destination>[^)]+)\))?|`(?<code>[^`]+)`/g;
const boldContentPattern = /`(?<code>[^`]+)`|\[(?<linkText>[^\]]+)\](?:\((?<destination>[^)]+)\))?/g;

const autoLinkPattern = /\b((?:https?:\/\/|www\.)[^\s<]+)/g;
const trailingPunctuationPattern = /[.,)\]}]+$/;

function splitPlainTextWithAutoLinks(text: string): MarkdownSpan[] {
    const out: MarkdownSpan[] = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = autoLinkPattern.exec(text)) !== null) {
        const full = match[1] ?? '';
        const start = match.index;

        if (start > lastIndex) {
            out.push({ styles: [], text: text.slice(lastIndex, start), url: null });
        }

        let urlText = full;
        const trimmed = urlText.replace(trailingPunctuationPattern, '');
        urlText = trimmed || urlText;

        const trailing = full.slice(urlText.length);

        const href = urlText.startsWith('www.') ? `https://${urlText}` : urlText;
        out.push({ styles: [], text: urlText, url: href });

        if (trailing) {
            out.push({ styles: [], text: trailing, url: null });
        }

        lastIndex = start + full.length;
    }

    if (lastIndex < text.length) {
        out.push({ styles: [], text: text.slice(lastIndex), url: null });
    }

    return out;
}

function explicitLinkSpan(text: string, destination: string, styles: MarkdownSpan['styles'] = []): MarkdownSpan {
    return { styles, text, url: normalizeMarkdownLinkUrl(destination) };
}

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
