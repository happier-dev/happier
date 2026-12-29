import type { MarkdownBlock, MarkdownSpan } from './markdownTypes';
import { parseMarkdownBlock } from './parseMarkdownBlockCore';
import { parseMarkdownSpans } from './parseMarkdownSpansCore';
import { createMarkdownReferenceSyntax, readMarkdownReferenceContext, readMarkdownReferenceLinks } from './markdownReferenceSyntax';
import { parseMarkdownSyntax } from './markdownSyntax';
import { normalizeMarkdownLinkUrl } from './markdownLinkPolicyCore';

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (character) => ESC[character as keyof typeof ESC]);
const isPublicMarkdownLink = (url: string | null): url is string => url?.toLowerCase().startsWith('https://') === true;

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
        return isPublicMarkdownLink(span.url)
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

type ProjectSpans = (text: string, header: boolean) => MarkdownSpan[];

function renderTable(block: Extract<MarkdownBlock, { type: 'table' }>, projectSpans: ProjectSpans): string {
    const renderCell = (cell: string) => renderSpans(projectSpans(cell, false));
    const header = block.headers.map((cell) => `<th>${renderCell(cell)}</th>`).join('');
    const rows = block.rows.map((row) => `<tr>${row.map((cell) => `<td>${renderCell(cell)}</td>`).join('')}</tr>`).join('');
    return `<table><thead><tr>${header}</tr></thead><tbody>${rows}</tbody></table>`;
}

type PortableBlock = Exclude<MarkdownBlock, { type: 'table' }> | Readonly<{ type: 'table'; html: string }>;

function projectBlocks(source: string, projectSpans: ProjectSpans): PortableBlock[] {
    return parseMarkdownBlock(source, { optionsEnabled: false, projectSpans }).map(block => block.type === 'table'
        ? { type: 'table', html: renderTable(block, projectSpans) }
        : block);
}

function renderBlock(block: PortableBlock, headingTag: HeadingTag): string {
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
            return block.html;
    }
}

const isList = (block: PortableBlock): block is Extract<PortableBlock, { type: 'list' | 'numbered-list' }> => (
    block.type === 'list' || block.type === 'numbered-list');

function projectPublicBlocks(text: string): PortableBlock[] {
    if (!text.includes(']:')) return projectBlocks(text, parseMarkdownSpans);
    const { definitions, destinations } = readMarkdownReferenceContext(text, parseMarkdownSyntax(text));
    const publicDestinations = new Map<string, string>();
    for (const [key, address] of destinations) {
        if (key.startsWith('^') || !isPublicMarkdownLink(address)) continue;
        const url = normalizeMarkdownLinkUrl(address);
        if (url !== null) publicDestinations.set(key, url);
    }
    if (publicDestinations.size === 0) return projectBlocks(text, parseMarkdownSpans);

    const syntax = createMarkdownReferenceSyntax(publicDestinations);
    const used = new Set<string>();
    const projectSpans: ProjectSpans = (source, header) => {
        const spans = parseMarkdownSpans(source, header, undefined, undefined, undefined,
            readMarkdownReferenceLinks(source, publicDestinations, syntax));
        for (const span of spans) {
            if (span.referenceKey && isPublicMarkdownLink(span.url)) used.add(span.referenceKey);
        }
        return spans;
    };

    // Keep definitions apart from prose so their own labels cannot count as reference links.
    const sections: { source: string; definition?: string }[] = [];
    let cursor = 0;
    for (const { key, node } of definitions) {
        const start = text.lastIndexOf('\n', node.from - 1) + 1;
        const newline = text.indexOf('\n', node.to);
        const end = newline < 0 ? text.length : newline + 1;
        sections.push({ source: text.slice(cursor, start) }, { source: text.slice(start, end), definition: key });
        cursor = end;
    }
    sections.push({ source: text.slice(cursor) });
    const projected = sections.map(section => ({
        definition: section.definition,
        blocks: projectBlocks(section.source, section.definition === undefined ? projectSpans : parseMarkdownSpans),
    }));
    // Drop only the effective definition for a reference that produced a visible anchor.
    return projected.flatMap(section => section.definition !== undefined && used.delete(section.definition) ? [] : section.blocks);
}

/**
 * The one HTML boundary for Markdown on pages outside the app (a Store listing, a public link). The shared core owns
 * Markdown grammar and image admission; this projection escapes raw text and limits anchors to HTTPS destinations.
 */
export function renderPortableMarkdownHtml(markdown: unknown, options: Readonly<{ headingTag: HeadingTag }>): string {
    const text = String(markdown ?? '').replace(/\r\n?/g, '\n').trim();
    if (!text) return '';
    const blocks: PortableBlock[] = [];
    for (const block of projectPublicBlocks(text)) {
        const last = blocks.at(-1);
        if (isList(block) && last !== undefined && isList(last)) blocks[blocks.length - 1] = { type: 'list', items: [...last.items, ...block.items] };
        else blocks.push(block);
    }
    return blocks.map(block => renderBlock(block, options.headingTag)).join('\n');
}
