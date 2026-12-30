import * as React from 'react';
import { useWindowDimensions, View } from 'react-native';
import { parseCsv } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet } from 'react-native-unistyles';

import type { MarkdownTableAlignment } from '@/components/markdown/parseMarkdown';
import { MarkdownTableBlock } from '@/components/markdown/table/MarkdownTableBlock';
import { MarkdownTableCopyFooter } from '@/components/markdown/table/MarkdownTableCopyFooter';
import { MarkdownTableBodyRow, MarkdownTableHeaderRow, useMarkdownTableColumnStyles, useMarkdownTableLayout, type MarkdownTableContent, type RenderMarkdownTableCell } from '@/components/markdown/table/MarkdownTableRows';
import { VirtualizedList } from '@/components/ui/lists/virtualized';
import { HorizontalOverflowScrollView } from '@/components/ui/scroll/HorizontalOverflowScrollView';
import { Text } from '@/components/ui/text/Text';

import { artifactDocumentMarkdown } from './artifactCodeLanguage';
import { ArtifactProseBody } from './ArtifactProseBody';

/** One line of a cell with its padding: what a table of one-line rows needs at least. */
const ROW_HEIGHT = 45;
const NUMBER = /^[-+]?[\p{Sc}\s]*[\d.,'\s]*\d[\p{Sc}%\s]*$/u;

/** A saved .csv or .tsv as a table. A long one keeps its head in place and draws only the rows in view. */
export const ArtifactTableBody = React.memo(function ArtifactTableBody({ text }: Readonly<{ text: string }>) {
    const table = React.useMemo(() => readTable(text), [text]);
    // The height a page or a PDF takes here before it scrolls by itself.
    const most = Math.max(560, Math.round(useWindowDimensions().height * 0.75));
    if (!table) return <ArtifactProseBody testID="artifact:body" markdown={artifactDocumentMarkdown(text, text === '' ? null : 'csv')} />;
    return <View testID="artifact:table">
        {table.rows.length * ROW_HEIGHT <= most
            ? <MarkdownTableBlock {...table} first last selectable renderCell={cell} renderViewerCell={cell} />
            : <LongTable table={table} height={most} />}
    </View>;
});

function LongTable({ table, height }: Readonly<{ table: MarkdownTableContent; height: number }>) {
    const { headers, rows, alignments } = table;
    const layout = useMarkdownTableLayout(headers, rows);
    const columnStyles = useMarkdownTableColumnStyles(layout);
    const content = React.useMemo(() => ({ width: '100%' as const, minWidth: layout.floorWidth }), [layout.floorWidth]);
    const renderItem = React.useCallback(({ item, index }: { item: string[]; index: number }) => <MarkdownTableBodyRow row={item} rowIndex={index}
        isLastRow={index === rows.length - 1} columnCount={headers.length} columnStyles={columnStyles} alignments={alignments} renderCell={cell} />,
    [alignments, columnStyles, headers.length, rows.length]);
    return <View style={styles.frame}>
        <HorizontalOverflowScrollView testID="artifact:table-scroll" showsHorizontalScrollIndicator keepNativeTextSelection
            style={styles.scroll} contentContainerStyle={[styles.content, content]}>
            <MarkdownTableHeaderRow {...table} layout={layout} renderCell={cell} />
            {/* The list fills its box; a height of its own would give way to its rows, and all of them would be drawn. */}
            <View style={{ height }}>
                <VirtualizedList testID="artifact:table-rows" data={rows} keyExtractor={rowKey} renderItem={renderItem} nestedScrollEnabled />
            </View>
        </HorizontalOverflowScrollView>
        <MarkdownTableCopyFooter headers={headers} rows={rows} alignments={alignments} />
    </View>;
}

const rowKey = (_row: string[], index: number) => String(index);

/** What a file says is text, never formatting: a price with asterisks keeps them. */
const cell: RenderMarkdownTableCell = ({ markdown, textStyle }) => <Text selectable style={textStyle}>{markdown}</Text>;

/** Null when the text isn't a table: nothing in it, or a quote that never ends. */
function readTable(text: string): MarkdownTableContent | null {
    const source = text.startsWith('\uFEFF') ? text.slice(1) : text;
    const { rows: [head, ...body], closed } = parseCsv(source, readSeparator(source));
    if (!closed || !head) return null;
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

const styles = StyleSheet.create(theme => ({
    frame: { borderWidth: 1, borderColor: theme.colors.border.default, borderRadius: 8, overflow: 'hidden' },
    scroll: { flexGrow: 0 },
    content: { flexDirection: 'column' },
}));
