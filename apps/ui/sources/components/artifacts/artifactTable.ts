import { parseCsv } from '@happier-dev/plugin-ui/data';

import type { MarkdownTableAlignment } from '@/components/markdown/parseMarkdown';
import type { MarkdownTableContent } from '@/components/markdown/table/MarkdownTableRows';

const NUMBER = /^[-+]?[\p{Sc}\s]*[\d.,'\s]*\d[\p{Sc}%\s]*$/u;

/** A saved .csv or .tsv as a table: its first row is the head. Null when nothing is in it, or a quote never ends (the first lines of a longer file may be cut there). */
export function readArtifactTable(text: string, firstLines = false): MarkdownTableContent | null {
    const source = text.startsWith('\uFEFF') ? text.slice(1) : text;
    const { rows: [head, ...body], closed } = parseCsv(source, readSeparator(source));
    if (!head || (!closed && !firstLines)) return null;
    const width = body.reduce((most, row) => Math.max(most, row.length), head.length);
    const headers = Array.from({ length: width }, (_, column) => head[column] ?? '');
    return { headers, rows: body, alignments: headers.map((_, column) => readAlignment(body, column)) };
}

/** Spreadsheets write commas, semicolons where a comma is the decimal sign, or tabs: the first line says which. */
function readSeparator(text: string): string {
    const line = text.slice(0, /[\r\n]|$/u.exec(text)!.index).replace(/"[^"]*"/gu, '');
    return [',', ';', '\t'].reduce((best, separator) => line.split(separator).length > line.split(best).length ? separator : best);
}

function readAlignment(rows: readonly string[][], column: number): MarkdownTableAlignment {
    let numbers = false;
    for (const row of rows) {
        const value = row[column];
        if (!value) continue;
        if (!NUMBER.test(value)) return 'default';
        numbers = true;
    }
    return numbers ? 'right' : 'default';
}
