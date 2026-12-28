import type { MarkdownSpan } from './parseMarkdown';
import type { MarkdownLinkNormalizationOptions } from './markdownLinkPolicyCore';
import { markdownUiLinkPolicy } from './enriched/enrichedMarkdownLinkHandling';
import { parseMarkdownSpans as parseMarkdownSpansCore, type EmitSpan } from './parseMarkdownSpansCore';

export { readMarkdownWebAutoLinkAt, splitPlainTextWithAutoLinks } from './parseMarkdownSpansCore';

/** The app facade retains its configured app-link and workspace-file policies. */
export function parseMarkdownSpans(
    markdown: string,
    header: boolean,
    options: MarkdownLinkNormalizationOptions = {},
    onSpanSource?: EmitSpan,
): MarkdownSpan[] {
    return parseMarkdownSpansCore(markdown, header, options, onSpanSource, markdownUiLinkPolicy);
}
