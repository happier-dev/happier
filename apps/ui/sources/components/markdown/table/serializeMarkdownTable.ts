import { isExternallyOpenableMarkdownLink } from '../enriched/enrichedMarkdownLinkHandling';
import type { MarkdownSpan, MarkdownTableAlignment } from '../parseMarkdown';
import { parseMarkdownSpans } from '../parseMarkdownSpans';
import { markdownTableCodePointWidth } from './markdownTableCharacterWidth';

type Table = Readonly<{
    headers: readonly string[];
    rows: readonly (readonly string[])[];
    alignments: readonly MarkdownTableAlignment[];
}>;

const SEPARATOR_BY_ALIGNMENT: Record<MarkdownTableAlignment, string> = {
    default: '---',
    left: ':---',
    center: ':---:',
    right: '---:',
};

function serializeRow(cells: readonly string[]): string {
    return `| ${cells.join(' | ')} |`;
}

function escapeCell(cell: string): string {
    return cell.replaceAll('|', '\\|');
}

/**
 * Rebuilds GitHub-flavored table markdown from a parsed table block (inverse of `parseMarkdownBlock`).
 * Rows are fitted to the header column count, matching what the table renders.
 */
export function serializeMarkdownTable(table: Table): string {
    const separator = table.headers.map((_, columnIndex) =>
        SEPARATOR_BY_ALIGNMENT[table.alignments[columnIndex] ?? 'default'],
    );
    const rows = table.rows.map((row) =>
        table.headers.map((_, columnIndex) => escapeCell(row[columnIndex] ?? '')),
    );
    return [
        serializeRow(table.headers.map(escapeCell)),
        serializeRow(separator),
        ...rows.map(serializeRow),
    ].join('\n');
}

function escapeCsvField(cell: string): string {
    return /[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
}

function serializeCsvRow(cells: readonly string[]): string {
    return cells.map(escapeCsvField).join(',');
}

/**
 * Serializes a parsed table block as CSV (RFC 4180 quoting, `\n` line breaks) for pasting into
 * spreadsheets. Cells keep their markdown text; rows are fitted to the header column count.
 */
export function serializeMarkdownTableCsv(table: Readonly<{
    headers: readonly string[];
    rows: readonly (readonly string[])[];
}>): string {
    return [
        serializeCsvRow(table.headers),
        ...table.rows.map((row) => serializeCsvRow(table.headers.map((_, columnIndex) => row[columnIndex] ?? ''))),
    ].join('\n');
}

let graphemeSegmenterCtor: typeof Intl.Segmenter | undefined;
let graphemeSegmenter: Intl.Segmenter | undefined;

function displayWidth(text: string): number {
    if (/^[\x00-\x7f]*$/u.test(text)) return text.length;
    const SegmenterCtor = typeof Intl !== 'undefined' ? Intl.Segmenter : undefined;
    if (typeof SegmenterCtor !== 'function') {
        // Older native runtimes lack Intl segmentation. Keep joined emoji together there too.
        let total = 0;
        let cluster = 0;
        let joined = false;
        for (const character of text) {
            if (character === '\u200d') {
                joined = true;
                continue;
            }
            const cells = markdownTableCodePointWidth(character, character.codePointAt(0)!);
            if (cells === 0) continue;
            if (!joined) {
                total += cluster;
                cluster = 0;
            }
            cluster = Math.max(cluster, cells);
            joined = false;
        }
        return total + cluster;
    }
    if (graphemeSegmenterCtor !== SegmenterCtor || !graphemeSegmenter) {
        graphemeSegmenterCtor = SegmenterCtor;
        graphemeSegmenter = new SegmenterCtor(undefined, { granularity: 'grapheme' });
    }
    let total = 0;
    for (const { segment } of graphemeSegmenter.segment(text)) {
        let cells = 0;
        for (const character of segment) {
            cells = Math.max(cells, markdownTableCodePointWidth(character, character.codePointAt(0)!));
        }
        // A keycap or variation-selector emoji can have a narrow base character.
        total += /[\ufe0f\u20e3]/u.test(segment) ? Math.max(cells, 2) : cells;
    }
    return total;
}

function projectTableCells<Cell>(table: Table, project: (spans: readonly MarkdownSpan[]) => Cell): [Cell[], ...Cell[][]] {
    const projectRow = (row: readonly string[], header: boolean) => table.headers.map((_, columnIndex) =>
        project(parseMarkdownSpans(row[columnIndex] ?? '', header)),
    );
    return [projectRow(table.headers, true), ...table.rows.map(row => projectRow(row, false))];
}

function plainCellText(spans: readonly MarkdownSpan[]): string {
    return spans.map(span => span.text).join('');
}

/** A menu sample uses the header alone, since column widths in the full copy depend on the body. */
export function serializeMarkdownTableHeaderPreview(
    headers: Table['headers'],
    format: 'markdown' | 'csv' | 'aligned',
): string {
    const header = format === 'markdown' ? serializeRow(headers.map(escapeCell))
        : format === 'csv' ? serializeCsvRow(headers)
        : headers.map(cell => plainCellText(parseMarkdownSpans(cell, true))).join('  ');
    const lineEnd = header.search(/\r?\n/);
    return (lineEnd === -1 ? header : header.slice(0, lineEnd)).trimEnd();
}

function alignTableText(rows: readonly (readonly string[])[], alignments: Table['alignments']): string {
    const widths = rows[0]!.map(() => 0);
    const measured = rows.map(row => row.map((text, column) => {
        const width = displayWidth(text);
        widths[column] = Math.max(widths[column]!, width);
        return { text, width };
    }));
    return measured.map(row => row.map(({ text, width }, column) => {
        const padding = widths[column]! - width;
        const alignment = alignments[column];
        const leading = alignment === 'right' ? padding : alignment === 'center' ? Math.floor(padding / 2) : 0;
        return `${' '.repeat(leading)}${text}${' '.repeat(padding - leading)}`;
    }).join('  ').trimEnd()).join('\n');
}

export function serializeMarkdownTableAlignedText(table: Table): string {
    return alignTableText(projectTableCells(table, plainCellText), table.alignments);
}

function escapeHtml(text: string): string {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

const HTML_TAG_BY_SPAN_STYLE: Record<MarkdownSpan['styles'][number], string> = {
    bold: 'strong',
    semibold: 'strong',
    italic: 'em',
    code: 'code',
    strikethrough: 's',
};

function spanHtml(span: MarkdownSpan): string {
    let content = escapeHtml(span.text);
    for (const style of span.styles) {
        const tag = HTML_TAG_BY_SPAN_STYLE[style];
        content = `<${tag}>${content}</${tag}>`;
    }
    if (span.url && isExternallyOpenableMarkdownLink(span.url)) {
        content = `<a href="${escapeHtml(span.url)}">${content}</a>`;
    }
    return content;
}

const HTML_ALIGNMENT_ATTRIBUTE: Record<MarkdownTableAlignment, string> = {
    default: '',
    left: ' style="text-align: left"',
    center: ' style="text-align: center"',
    right: ' style="text-align: right"',
};

export function serializeMarkdownTableHtml(table: Table): Readonly<{ text: string; html: string }> {
    const rows = projectTableCells(table, spans => ({
        text: plainCellText(spans),
        html: spans.map(spanHtml).join(''),
    }));
    const [header, ...body] = rows;
    const rowHtml = (row: typeof header, headerRow: boolean) => {
        const tag = headerRow ? 'th' : 'td';
        const scope = headerRow ? ' scope="col"' : '';
        return `<tr>${row.map(({ html }, column) => {
            const alignment = HTML_ALIGNMENT_ATTRIBUTE[table.alignments[column] ?? 'default'];
            return `<${tag}${scope}${alignment}>${html}</${tag}>`;
        }).join('')}</tr>`;
    };
    return {
        text: alignTableText(rows.map(row => row.map(cell => cell.text)), table.alignments),
        html: `<table><thead>${rowHtml(header, true)}</thead><tbody>${body.map(row => rowHtml(row, false)).join('')}</tbody></table>`,
    };
}
