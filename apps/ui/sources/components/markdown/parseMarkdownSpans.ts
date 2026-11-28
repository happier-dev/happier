import type { MarkdownSpan } from "./parseMarkdown";
import { normalizeMarkdownLinkUrl } from './enriched/enrichedMarkdownLinkHandling';

// Streaming repair completes partial markup before parsing. Keep literal delimiters in finished text.
const pattern = /(\*\*(.+?)\*\*)|(\*([^\s*](?:[^*]*[^\s*])?)\*)|(\[([^\]]+)\](?:\(([^)]+)\))?)|(`([^`]+)`)/g;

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

const boldInnerLinkPattern = /\[([^\]]+)\]\(([^)]+)\)/g;

// Bold text is kept literal (no nested emphasis), but explicit links inside it must stay clickable.
function parseBoldSpans(inner: string, header: boolean): MarkdownSpan[] {
    const styles: MarkdownSpan['styles'] = header ? [] : ['bold'];
    const out: MarkdownSpan[] = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    boldInnerLinkPattern.lastIndex = 0;
    while ((match = boldInnerLinkPattern.exec(inner)) !== null) {
        if (match.index > lastIndex) {
            out.push({ styles: [...styles], text: inner.slice(lastIndex, match.index), url: null });
        }
        out.push({ styles: [...styles], text: match[1], url: normalizeMarkdownLinkUrl(match[2]) });
        lastIndex = boldInnerLinkPattern.lastIndex;
    }

    if (out.length === 0) {
        return [{ styles, text: inner, url: null }];
    }
    if (lastIndex < inner.length) {
        out.push({ styles: [...styles], text: inner.slice(lastIndex), url: null });
    }
    return out;
}

export function parseMarkdownSpans(markdown: string, header: boolean) {
    const spans: MarkdownSpan[] = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = pattern.exec(markdown)) !== null) {
        // Capture the text between the end of the last match and the start of this match as plain text
        const plainText = markdown.slice(lastIndex, match.index);
        if (plainText) {
            spans.push(...splitPlainTextWithAutoLinks(plainText));
        }

        if (match[1]) {
            // Bold
            spans.push(...parseBoldSpans(match[2], header));
        } else if (match[3]) {
            // Italic
            if (header) {
                spans.push({ styles: [], text: match[4], url: null });
            } else {
                spans.push({ styles: ['italic'], text: match[4], url: null });
            }
        } else if (match[5]) {
            // Link - handle incomplete links (no URL part)
            if (match[7]) {
                spans.push({ styles: [], text: match[6], url: normalizeMarkdownLinkUrl(match[7]) });
            } else {
                // If no URL part, treat as plain text with brackets
                spans.push({ styles: [], text: `[${match[6]}]`, url: null });
            }
        } else if (match[8]) {
            // Inline code
            spans.push({ styles: ['code'], text: match[9], url: null });
        }

        lastIndex = pattern.lastIndex;
    }

    // If there's any text remaining after the last match, treat it as plain
    if (lastIndex < markdown.length) {
        spans.push(...splitPlainTextWithAutoLinks(markdown.slice(lastIndex)));
    }

    return spans;
}
