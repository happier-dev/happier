import type { MarkdownBlock, MarkdownSpan } from '../../markdown/parseMarkdown';
import { parseMarkdownBlock } from '../../markdown/parseMarkdownBlockCore';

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
        // Public Community listings retain the canonical syntax policy but only make HTTPS destinations actionable.
        return span.url?.toLowerCase().startsWith('https://')
            ? `<a href="${escapeHtml(span.url)}" target="_blank" rel="noopener noreferrer">${content}</a>`
            : content;
    }).join('');
}

function renderList(items: readonly { spans: readonly MarkdownSpan[] }[], tag: 'ul' | 'ol'): string {
    return `<${tag}>${items.map((item) => `<li>${renderSpans(item.spans)}</li>`).join('')}</${tag}>`;
}

function renderTable(block: Extract<MarkdownBlock, { type: 'table' }>): string {
    const header = block.headers.map((cell) => `<th>${escapeHtml(cell)}</th>`).join('');
    const rows = block.rows.map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('');
    return `<table><thead><tr>${header}</tr></thead><tbody>${rows}</tbody></table>`;
}

function renderBlock(block: MarkdownBlock): string {
    switch (block.type) {
        case 'text':
            return `<p>${renderSpans(block.content)}</p>`;
        case 'header': {
            const tag = block.level <= 2 ? 'h3' : 'h4';
            return `<${tag}>${renderSpans(block.content)}</${tag}>`;
        }
        case 'list':
            return renderList(block.items, 'ul');
        case 'numbered-list':
            return renderList(block.items, 'ol');
        case 'code-block':
        case 'mermaid':
            return `<pre><code>${escapeHtml(block.content)}</code></pre>`;
        case 'horizontal-rule':
            return '<hr>';
        case 'options':
            return renderList(block.items.map((item) => ({ spans: [{ styles: [], text: item, url: null }] })), 'ul');
        case 'image':
            // The portable parser leaves images disabled; never turn an unexpected block into an external media load.
            return `<p>${escapeHtml(block.alt)}</p>`;
        case 'table':
            return renderTable(block);
    }
}

/**
 * The Store's single HTML boundary for Community listing Markdown. The shared core owns Markdown grammar and image
 * admission; this projection escapes raw text and limits public anchors to HTTPS destinations.
 */
export function renderCommunityListingMarkdown(markdown: unknown) {
    const text = String(markdown ?? '').replace(/\r\n?/g, '\n').trim();
    return text ? parseMarkdownBlock(text, { optionsEnabled: false }).map(renderBlock).join('') : '';
}
