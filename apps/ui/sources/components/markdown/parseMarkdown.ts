import { parseMarkdownBlock } from "./parseMarkdownBlock"

export type MarkdownTableAlignment = 'left' | 'center' | 'right' | 'default';

export type MarkdownSourceRange = {
    startLine: number;
    endLine: number;
    startColumn?: number;
    endColumn?: number;
};

type MarkdownSourceFields = {
    sourceRange?: MarkdownSourceRange;
};

export type MarkdownBlock = ({
    type: 'text'
    content: MarkdownSpan[]
} | {
    type: 'image',
    alt: string,
    destination: string,
} | {
    type: 'header'
    level: 1 | 2 | 3 | 4 | 5 | 6
    content: MarkdownSpan[]
} | {
    type: 'list',
    items: { depth: number, spans: MarkdownSpan[] }[]
} | {
    type: 'numbered-list',
    items: { depth: number, number: number, spans: MarkdownSpan[] }[]
} | {
    type: 'code-block',
    language: string | null,
    content: string,
    /** The source ends before the closing fence: a reply still writing this block, or one cut off inside it. */
    unclosed?: true
} | {
    type: 'mermaid',
    content: string
} | {
    type: 'horizontal-rule'
} | {
    type: 'options',
    items: string[]
} | {
    type: 'table',
    headers: string[],
    rows: string[][],
    alignments: MarkdownTableAlignment[],
}) & MarkdownSourceFields;

export type MarkdownSpan = {
    styles: ('italic' | 'bold' | 'semibold' | 'code' | 'strikethrough')[],
    text: string,
    url: string | null
}

export function parseMarkdown(markdown: string, options: Readonly<{ imagesEnabled?: boolean }> = {}) {
    return parseMarkdownBlock(markdown, options);
}
