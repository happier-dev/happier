import { parseMarkdownBlock } from "./parseMarkdownBlock"

export type { MarkdownBlock, MarkdownSourceRange, MarkdownSpan, MarkdownTableAlignment } from './markdownTypes';

export function parseMarkdown(markdown: string, options: Readonly<{ imagesEnabled?: boolean }> = {}) {
    return parseMarkdownBlock(markdown, options);
}
