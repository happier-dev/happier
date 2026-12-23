import type { MarkdownBlock, MarkdownSpan } from './markdownTypes';
import { parseMarkdownBlock } from './parseMarkdownBlockCore';
import { parseMarkdownSpans } from './parseMarkdownSpansCore';

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (character) => ESC[character as keyof typeof ESC]);

function renderSpans(spans: readonly MarkdownSpan[]): string {
    return spans.map((span) => {
        let content = escapeHtml(span.text);
        for (const style of span.styles) {
            if (style === 'bold' || style === 'semibold') content = `<strong>${content}</strong>`;
            else if (style === 'italic') content = `<em>${content}</em>`;
            else if (style === 'code') content = `<code>${content}</code>`;
            else if (style === 'strikethrough') content = `<s>${content}</s>`;
        }
        // Anyone may read these pages: the canonical syntax policy stays, and only HTTPS destinations are actionable.
        return span.url?.toLowerCase().startsWith('https://')
            ? `<a href="${escapeHtml(span.url)}" target="_blank" rel="noopener noreferrer">${content}</a>`
            : content;
    }).join('');
}

/** Where the author's heading levels sit under the page's own. */
type HeadingTag = (level: 1 | 2 | 3 | 4 | 5 | 6) => 'h2' | 'h3' | 'h4' | 'h5' | 'h6';

/** A numbered item carries its number; the parser starts a new block wherever bullets and numbers alternate. */
type ListItem = Readonly<{ depth: number; number?: number; spans: readonly MarkdownSpan[] }>;

/** Deeper items nest inside the item above them; bullets and numbers on one level are separate lists. */
function renderList(items: readonly ListItem[]): string {
    let html = '';
    let open: 'ul' | 'ol' | null = null;
    for (let index = 0; index < items.length;) {
        const item = items[index]!;
        const tag = item.number === undefined ? 'ul' : 'ol';
        if (tag !== open) {
            html += `${open === null ? '' : `</${open}>`}<${tag}${item.number === undefined || item.number === 1 ? '' : ` start="${item.number}"`}>`;
            open = tag;
        }
        let next = index + 1;
        while (next < items.length && items[next]!.depth > item.depth) next += 1;
        html += `<li>${renderSpans(item.spans)}${renderList(items.slice(index + 1, next))}</li>`;
        index = next;
    }
    return open === null ? '' : `${html}</${open}>`;
}

function renderTable(block: Extract<MarkdownBlock, { type: 'table' }>): string {
    const renderCell = (cell: string) => renderSpans(parseMarkdownSpans(cell, false));
    const header = block.headers.map((cell) => `<th>${renderCell(cell)}</th>`).join('');
    const rows = block.rows.map((row) => `<tr>${row.map((cell) => `<td>${renderCell(cell)}</td>`).join('')}</tr>`).join('');
    return `<table><thead><tr>${header}</tr></thead><tbody>${rows}</tbody></table>`;
}

function renderBlock(block: MarkdownBlock, headingTag: HeadingTag): string {
    switch (block.type) {
        case 'text':
            return `<p>${renderSpans(block.content)}</p>`;
        case 'header': {
            const tag = headingTag(block.level);
            return `<${tag}>${renderSpans(block.content)}</${tag}>`;
        }
        case 'list':
        case 'numbered-list':
            return renderList(block.items);
        case 'code-block':
        case 'mermaid':
            return `<pre><code>${escapeHtml(block.content)}</code></pre>`;
        case 'horizontal-rule':
            return '<hr>';
        case 'options':
            return renderList(block.items.map((item) => ({ depth: 0, spans: [{ styles: [], text: item, url: null }] })));
        case 'image':
            // The portable parser leaves images disabled; never turn an unexpected block into an external media load.
            return `<p>${escapeHtml(block.alt)}</p>`;
        case 'table':
            return renderTable(block);
    }
}

const isList = (block: MarkdownBlock): block is Extract<MarkdownBlock, { type: 'list' | 'numbered-list' }> => (
    block.type === 'list' || block.type === 'numbered-list');

/**
 * The one HTML boundary for Markdown on pages outside the app (a Store listing, a public link). The shared core owns
 * Markdown grammar and image admission; this projection escapes raw text and limits anchors to HTTPS destinations.
 */
export function renderPortableMarkdownHtml(markdown: unknown, options: Readonly<{ headingTag: HeadingTag }>): string {
    const text = String(markdown ?? '').replace(/\r\n?/g, '\n').trim();
    if (!text) return '';
    const blocks: MarkdownBlock[] = [];
    for (const block of parseMarkdownBlock(text, { optionsEnabled: false })) {
        const last = blocks.at(-1);
        if (isList(block) && last !== undefined && isList(last)) blocks[blocks.length - 1] = { type: 'list', items: [...last.items, ...block.items] };
        else blocks.push(block);
    }
    return blocks.map(block => renderBlock(block, options.headingTag)).join('\n');
}
