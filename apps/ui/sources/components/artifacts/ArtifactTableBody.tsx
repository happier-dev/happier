import * as React from 'react';
import { Platform, useWindowDimensions, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { MarkdownTableBlock } from '@/components/markdown/table/MarkdownTableBlock';
import { MarkdownTableCopyFooter } from '@/components/markdown/table/MarkdownTableCopyFooter';
import { MARKDOWN_TABLE_SHEET_ROW_HEIGHT, MarkdownTableBodyRow, MarkdownTableHeaderRow, markdownTableSheetFadeStyles, useMarkdownTableColumnStyles, useMarkdownTableLayout, type MarkdownTableContent, type RenderMarkdownTableCell } from '@/components/markdown/table/MarkdownTableRows';
import { usePinnedTableColumn } from '@/components/markdown/table/pinnedTableColumn';
import { VirtualizedList } from '@/components/ui/lists/virtualized';
import { HorizontalOverflowScrollView } from '@/components/ui/scroll/HorizontalOverflowScrollView';
import { ScrollEdgeFades } from '@/components/ui/scroll/ScrollEdgeFades';
import { useScrollEdgeFades } from '@/components/ui/scroll/useScrollEdgeFades';
import { Text } from '@/components/ui/text/Text';

import { artifactDocumentMarkdown } from './artifactCodeLanguage';
import { ArtifactProseBody } from './ArtifactProseBody';
import { readArtifactTable } from './artifactTable';

const SIDE_EDGES = { left: true, right: true } as const;
const HEAD_FIRST = [0];

/** A saved .csv or .tsv as a table. A long one keeps its head in place and draws only the rows in view. */
export const ArtifactTableBody = React.memo(function ArtifactTableBody({ text }: Readonly<{ text: string }>) {
    const table = React.useMemo(() => readArtifactTable(text), [text]);
    // The height a page or a PDF takes here before it scrolls by itself.
    const most = Math.max(560, Math.round(useWindowDimensions().height * 0.75));
    if (!table) return <ArtifactProseBody testID="artifact:body" markdown={artifactDocumentMarkdown(text, text === '' ? null : 'csv')} />;
    return <View testID="artifact:table">
        {table.rows.length * MARKDOWN_TABLE_SHEET_ROW_HEIGHT <= most
            ? <MarkdownTableBlock {...table} sheet first last selectable renderCell={cell} renderViewerCell={cell} />
            : <LongTable table={table} height={most} />}
    </View>;
});

function LongTable({ table, height }: Readonly<{ table: MarkdownTableContent; height: number }>) {
    const { theme } = useUnistyles();
    const { headers, rows, alignments } = table;
    const layout = useMarkdownTableLayout(headers, rows, true);
    const columnStyles = useMarkdownTableColumnStyles(layout);
    const pin = usePinnedTableColumn();
    const fades = useScrollEdgeFades({ enabledEdges: SIDE_EDGES, overflowThreshold: 2, edgeThreshold: 2 });
    const { onContentSizeChange, onScroll } = fades;
    React.useEffect(() => onContentSizeChange(layout.floorWidth, height), [height, layout.floorWidth, onContentSizeChange]);
    const content = React.useMemo(() => ({ width: '100%' as const, minWidth: layout.floorWidth }), [layout.floorWidth]);
    const head = <MarkdownTableHeaderRow {...table} layout={layout} sheet={pin} renderCell={cell} />;
    const renderRow = (row: string[], index: number) => <MarkdownTableBodyRow row={row} rowIndex={index} isLastRow={index === rows.length - 1}
        columnCount={headers.length} columnStyles={columnStyles} alignments={alignments} sheet={pin} renderCell={cell} />;
    const list = { testID: 'artifact:table-rows', keyExtractor: rowKey, estimatedItemSize: MARKDOWN_TABLE_SHEET_ROW_HEIGHT };
    return <View style={styles.frame}>
        <View style={styles.viewport} onLayout={fades.onViewportLayout}>
            {Platform.OS === 'web'
                // One scroller for both directions: only then can the browser hold the head and the first column in place.
                ? <View style={{ height }}>
                    <VirtualizedList {...list} data={[headers, ...rows]} stickyHeaderIndices={HEAD_FIRST} contentContainerStyle={content}
                        renderItem={({ item, index }) => index === 0 ? head : renderRow(item, index - 1)}
                        webScrollHandlers={{ onScrollCapture: event => {
                            const { scrollLeft, scrollTop, scrollWidth, scrollHeight, clientWidth, clientHeight } = event.currentTarget;
                            onScroll({ nativeEvent: { contentOffset: { x: scrollLeft, y: scrollTop }, contentSize: { width: scrollWidth, height: scrollHeight },
                                layoutMeasurement: { width: clientWidth, height: clientHeight } } });
                        } }} />
                </View>
                : <HorizontalOverflowScrollView testID="artifact:table-scroll" showsHorizontalScrollIndicator keepNativeTextSelection
                    scrollRef={pin.scrollRef} onScroll={onScroll} style={styles.scroll} contentContainerStyle={[styles.content, content]}>
                    {head}
                    {/* The list fills its box; a height of its own would give way to its rows, and all of them would be drawn. */}
                    <View style={{ height }}>
                        <VirtualizedList {...list} data={rows} renderItem={({ item, index }) => renderRow(item, index)} nestedScrollEnabled />
                    </View>
                </HorizontalOverflowScrollView>}
            <ScrollEdgeFades color={theme.colors.surface.base} size={16} edges={fades.visibility} {...markdownTableSheetFadeStyles(layout)} />
        </View>
        <MarkdownTableCopyFooter headers={headers} rows={rows} alignments={alignments} />
    </View>;
}

const rowKey = (_row: string[], index: number) => String(index);

/** What a file says is text, never formatting: a price with asterisks keeps them. */
const cell: RenderMarkdownTableCell = ({ markdown, textStyle }) => <Text selectable style={textStyle}>{markdown}</Text>;

const styles = StyleSheet.create(theme => ({
    frame: { borderWidth: 1, borderColor: theme.colors.border.default, borderRadius: 8 },
    viewport: { overflow: 'hidden', borderTopLeftRadius: 7, borderTopRightRadius: 7 },
    scroll: { flexGrow: 0 },
    content: { flexDirection: 'column' },
}));
