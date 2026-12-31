import { stripMarkdown } from '@happier-dev/protocol/messages/markdownPlainText';
import type { HappierArtifactPreview } from '@happier-dev/plugin-ui/presentation';

import { parseMarkdownBlock } from '@/components/markdown/parseMarkdownBlockCore';
import type { MarkdownBlock, MarkdownSpan } from '@/components/markdown/parseMarkdown';

type PreviewLine = Extract<HappierArtifactPreview, { kind: 'markdown' }>['lines'][number];

/** The picture shows words without their styles, so a block keeps its source and `plain` takes the marks off. */
const projectSpans = (text: string): MarkdownSpan[] => [{ styles: [], text, url: null }];
const source = (spans: readonly MarkdownSpan[]) => spans.map(span => span.text).join('');
const plain = (text: string) => stripMarkdown(text, { preservePipes: true });

/** A document's first lines for its small picture, from the parser the opened document uses; `text` is already only its beginning. */
export function readDocumentPreviewLines(text: string): readonly PreviewLine[] {
    return parseMarkdownBlock(text, { projectSpans }).flatMap(readBlock);
}

function readBlock(block: MarkdownBlock): readonly PreviewLine[] {
    switch (block.type) {
        case 'header': return [{ kind: 'heading', text: plain(source(block.content)) }];
        case 'list': return block.items.map(item => readListItem(source(item.spans)));
        case 'numbered-list': return block.items.map(item => ({ kind: 'bullet', text: plain(source(item.spans)), mark: `${item.number}.` }));
        case 'code-block':
        case 'mermaid': return block.content.split('\n').map(line => ({ kind: 'code', text: line }));
        case 'table': return [{ kind: 'table', headers: block.headers.map(plain), rows: block.rows.map(row => row.map(plain)), alignments: block.alignments }];
        case 'text': return readProse(source(block.content));
        case 'options': return block.items.map(item => ({ kind: 'bullet', text: plain(item) }));
        case 'image':
        case 'horizontal-rule': return [];
    }
}

function readListItem(item: string): PreviewLine {
    const check = /^\[([ xX])\]\s+(.*)$/s.exec(item);
    return check ? { kind: 'check', text: plain(check[2]!), done: check[1] !== ' ' } : { kind: 'bullet', text: plain(item) };
}

/** What the block parser leaves as prose: quotes, rules, the other list marks, and rows of a table that isn't one. */
function readProse(raw: string): readonly PreviewLine[] {
    const line = raw.replace(/^(?:>\s*)+/, '');
    if (/^(?:=+|([-*_])(?:\s*\1){2,})$/.test(line)) return [];
    const bullet = /^[-*+]\s+(.*)$/.exec(line);
    if (bullet) return [readListItem(bullet[1]!)];
    const numbered = /^(\d+)[.)]\s+(.*)$/.exec(line);
    if (numbered) return [{ kind: 'bullet', text: plain(numbered[2]!), mark: `${numbered[1]}.` }];
    const text = line.startsWith('|') ? stripMarkdown(line) : plain(line);
    return text ? [{ kind: 'text', text }] : [];
}
