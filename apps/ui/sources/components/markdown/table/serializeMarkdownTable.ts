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
    let isAscii = true;
    for (let i = 0; i < text.length; i += 1) {
        if (text.charCodeAt(i) > 0x7f) {
            isAscii = false;
            break;
        }
    }
    if (isAscii) return text.length;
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

function hasInlineMarkdownTrigger(cell: string): boolean {
    for (let i = 0; i < cell.length; i += 1) {
        const code = cell.charCodeAt(i);
        // Matches `hasUnstyledTriggerPattern` (`[\[`*]|https?:\/\/|www\.`).
        if (code === 91 || code === 96 || code === 42) return true;
        if (code === 58 && cell.charCodeAt(i + 1) === 47 && cell.charCodeAt(i + 2) === 47) return true;
        if (code === 119 && cell.charCodeAt(i + 1) === 119 && cell.charCodeAt(i + 2) === 119 && cell.charCodeAt(i + 3) === 46) {
            return true;
        }
    }
    return false;
}

function projectPlainTableCells(table: Table): [string[], ...string[][]] {
    const colCount = table.headers.length;
    const projectRow = (row: readonly string[], header: boolean): string[] => {
        const out: string[] = new Array(colCount);
        for (let c = 0; c < colCount; c += 1) {
            const raw = row[c] ?? '';
            out[c] = raw.length === 0 || !hasInlineMarkdownTrigger(raw)
                ? raw
                : plainCellText(parseMarkdownSpans(raw, header));
        }
        return out;
    };
    const rows: [string[], ...string[][]] = [projectRow(table.headers, true)];
    for (let r = 0; r < table.rows.length; r += 1) {
        rows.push(projectRow(table.rows[r]!, false));
    }
    return rows;
}

function plainCellText(spans: readonly MarkdownSpan[]): string {
    if (spans.length === 0) return '';
    if (spans.length === 1) return spans[0]!.text;
    let out = '';
    for (let i = 0; i < spans.length; i += 1) out += spans[i]!.text;
    return out;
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
    const rowCount = rows.length;
    const colCount = rows[0]!.length;
    const widths = new Int32Array(colCount);
    const cellWidths = new Int32Array(rowCount * colCount);
    for (let r = 0; r < rowCount; r += 1) {
        const row = rows[r]!;
        const rowOffset = r * colCount;
        for (let c = 0; c < colCount; c += 1) {
            const width = displayWidth(row[c]!);
            cellWidths[rowOffset + c] = width;
            if (width > widths[c]!) widths[c] = width;
        }
    }
    const lines: string[] = new Array(rowCount);
    const paddedCells: string[] = new Array(colCount);
    for (let r = 0; r < rowCount; r += 1) {
        const row = rows[r]!;
        const rowOffset = r * colCount;
        for (let c = 0; c < colCount; c += 1) {
            const text = row[c]!;
            const padding = widths[c]! - cellWidths[rowOffset + c]!;
            if (padding === 0) {
                paddedCells[c] = text;
            } else {
                const alignment = alignments[c];
                const leading = alignment === 'right' ? padding : alignment === 'center' ? (padding >> 1) : 0;
                const trailing = padding - leading;
                paddedCells[c] = `${leading > 0 ? ' '.repeat(leading) : ''}${text}${trailing > 0 ? ' '.repeat(trailing) : ''}`;
            }
        }
        lines[r] = paddedCells.join('  ').trimEnd();
    }
    return lines.join('\n');
}

export function serializeMarkdownTableAlignedText(table: Table): string {
    return alignTableText(projectPlainTableCells(table), table.alignments);
}

function escapeHtml(text: string): string {
    let out = '';
    let segmentStart = 0;
    for (let i = 0; i < text.length; i += 1) {
        const code = text.charCodeAt(i);
        let replacement: string | null = null;
        if (code === 38) replacement = '&amp;';
        else if (code === 60) replacement = '&lt;';
        else if (code === 62) replacement = '&gt;';
        else if (code === 34) replacement = '&quot;';
        else if (code === 39) replacement = '&#39;';
        if (replacement !== null) {
            if (i > segmentStart) out += text.slice(segmentStart, i);
            out += replacement;
            segmentStart = i + 1;
        }
    }
    if (segmentStart === 0) return text;
    if (segmentStart < text.length) out += text.slice(segmentStart);
    return out;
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
    const colCount = table.headers.length;
    const alignAttrs: string[] = new Array(colCount);
    for (let c = 0; c < colCount; c += 1) {
        alignAttrs[c] = HTML_ALIGNMENT_ATTRIBUTE[table.alignments[c] ?? 'default'];
    }
    const plainRows: string[][] = new Array(table.rows.length + 1);
    const renderHtmlCell = (spans: readonly MarkdownSpan[]): string => {
        if (spans.length === 0) return '';
        if (spans.length === 1) return spanHtml(spans[0]!);
        let out = '';
        for (let i = 0; i < spans.length; i += 1) out += spanHtml(spans[i]!);
        return out;
    };
    const headerPlain: string[] = new Array(colCount);
    let headerHtml = '<tr>';
    for (let c = 0; c < colCount; c += 1) {
        const raw = table.headers[c] ?? '';
        if (raw.length === 0 || !hasInlineMarkdownTrigger(raw)) {
            headerPlain[c] = raw;
            headerHtml += `<th scope="col"${alignAttrs[c]!}>${escapeHtml(raw)}</th>`;
        } else {
            const spans = parseMarkdownSpans(raw, false);
            headerPlain[c] = plainCellText(spans);
            headerHtml += `<th scope="col"${alignAttrs[c]!}>${renderHtmlCell(spans)}</th>`;
        }
    }
    headerHtml += '</tr>';
    plainRows[0] = headerPlain;

    const bodyHtmlParts: string[] = new Array(table.rows.length);
    for (let r = 0; r < table.rows.length; r += 1) {
        const rawRow = table.rows[r]!;
        const rowPlain: string[] = new Array(colCount);
        let rowHtml = '<tr>';
        for (let c = 0; c < colCount; c += 1) {
            const raw = rawRow[c] ?? '';
            if (raw.length === 0 || !hasInlineMarkdownTrigger(raw)) {
                rowPlain[c] = raw;
                rowHtml += `<td${alignAttrs[c]!}>${escapeHtml(raw)}</td>`;
            } else {
                const spans = parseMarkdownSpans(raw, false);
                rowPlain[c] = plainCellText(spans);
                rowHtml += `<td${alignAttrs[c]!}>${renderHtmlCell(spans)}</td>`;
            }
        }
        rowHtml += '</tr>';
        plainRows[r + 1] = rowPlain;
        bodyHtmlParts[r] = rowHtml;
    }
    return {
        text: alignTableText(plainRows, table.alignments),
        html: `<table><thead>${headerHtml}</thead><tbody>${bodyHtmlParts.join('')}</tbody></table>`,
    };
}
