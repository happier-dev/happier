import * as React from 'react';
import { PixelRatio, Platform, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Typography } from '@/constants/Typography';
import { useLocalSetting } from '@/sync/store/settingsReadHooks';

import type { MarkdownTableAlignment } from '../parseMarkdown';
import {
    createMarkdownTableLayoutEstimator,
    type MarkdownTableLayout,
    type MarkdownTableLayoutEstimator,
} from './estimateMarkdownTableLayout';

const CELL_FONT_SIZE = 16;
const CELL_PADDING_HORIZONTAL = 16;
const CELL_BORDER_WIDTH = 1;

export type MarkdownTableContent = Readonly<{
    headers: string[];
    rows: string[][];
    alignments: MarkdownTableAlignment[];
}>;

export type MarkdownTableCell = Readonly<{
    markdown: string;
    header: boolean;
    /** -1 for the header row. */
    rowIndex: number;
    columnIndex: number;
    textStyle: StyleProp<TextStyle>;
}>;

/**
 * Renders one cell's inline markdown. The block owner supplies it so cells keep the transcript's
 * span styling, link handling, math and find decorations in both the inline table and the viewer.
 */
export type RenderMarkdownTableCell = (cell: MarkdownTableCell) => React.ReactNode;

function readSystemFontScale(): number {
    if (Platform.OS === 'web' || typeof PixelRatio.getFontScale !== 'function') return 1;
    const scale = PixelRatio.getFontScale();
    return Number.isFinite(scale) && scale > 0 ? scale : 1;
}

function areMarkdownTableLayoutsEqual(
    left: MarkdownTableLayout | null,
    right: MarkdownTableLayout,
): boolean {
    if (!left) return false;
    if (
        left.naturalWidth !== right.naturalWidth
        || left.floorWidth !== right.floorWidth
        || left.columns.length !== right.columns.length
    ) {
        return false;
    }
    for (let i = 0; i < right.columns.length; i += 1) {
        const a = left.columns[i]!;
        const b = right.columns[i]!;
        if (a.natural !== b.natural || a.floor !== b.floor || a.shrink !== b.shrink) {
            return false;
        }
    }
    return true;
}

/**
 * Column widths for one table's content. Recomputes only when the content or the font scale the
 * text primitives apply changes; rotation and resizing are absorbed by flex layout.
 * Retains the previous layout identity when column measurements are unchanged so streaming
 * updates inside settled columns avoid cascading through headers and unchanged cells.
 */
export function useMarkdownTableLayout(headers: readonly string[], rows: readonly (readonly string[])[]): MarkdownTableLayout {
    const uiFontScale = useLocalSetting('uiFontScale');
    const fontScale = uiFontScale * readSystemFontScale();
    const previousLayoutRef = React.useRef<MarkdownTableLayout | null>(null);
    const estimatorRef = React.useRef<MarkdownTableLayoutEstimator | null>(null);
    return React.useMemo(() => {
        if (!estimatorRef.current) {
            estimatorRef.current = createMarkdownTableLayoutEstimator();
        }
        const next = estimatorRef.current.estimate({
            headers,
            rows,
            fontSize: CELL_FONT_SIZE,
            fontScale,
            cellHorizontalChrome: CELL_PADDING_HORIZONTAL * 2 + CELL_BORDER_WIDTH,
        });
        if (areMarkdownTableLayoutsEqual(previousLayoutRef.current, next)) {
            return previousLayoutRef.current!;
        }
        previousLayoutRef.current = next;
        return next;
    }, [fontScale, headers, rows]);
}

export function useMarkdownTableColumnStyles(layout: MarkdownTableLayout): readonly ViewStyle[] {
    const previousStylesRef = React.useRef<readonly ViewStyle[] | null>(null);
    return React.useMemo(() => {
        const previous = previousStylesRef.current;
        let allReused = previous !== null && previous.length === layout.columns.length;
        const next = layout.columns.map((column, index) => {
            const prior = previous?.[index];
            if (
                prior
                && prior.width === column.natural
                && prior.flexShrink === column.shrink
                && prior.minWidth === column.floor
            ) {
                return prior;
            }
            allReused = false;
            return {
                // The flex basis comes from `width`, not `flexBasis`: Yoga keeps a cell's first computed
                // `flexBasis` while React Native only marks the node dirty, so a cell laid out mid-stream
                // keeps that stale basis and its row leaves the grid. A `width` basis is re-resolved on
                // every layout.
                width: column.natural,
                // Only grows when the frame is wider than the table (its footer needs more room).
                flexGrow: 1,
                flexShrink: column.shrink,
                minWidth: column.floor,
            } satisfies ViewStyle;
        });
        if (allReused && previous) {
            return previous;
        }
        previousStylesRef.current = next;
        return next;
    }, [layout]);
}

type MarkdownTableRowsProps = MarkdownTableContent & Readonly<{
    layout: MarkdownTableLayout;
    renderCell: RenderMarkdownTableCell;
    /** Caller text style applied after the cell typography. */
    textStyle?: StyleProp<TextStyle>;
}>;

export const MarkdownTableHeaderRow = React.memo(function MarkdownTableHeaderRow(props: MarkdownTableRowsProps & Readonly<{
    style?: StyleProp<ViewStyle>;
}>) {
    const columnStyles = useMarkdownTableColumnStyles(props.layout);
    const hasRows = props.rows.length > 0;
    return (
        <View style={[styles.row, styles.headerRow, !hasRows && styles.rowLast, props.style]}>
            {props.headers.map((header, columnIndex) => (
                <MarkdownTableCellView
                    key={columnIndex}
                    markdown={header}
                    header
                    rowIndex={-1}
                    columnIndex={columnIndex}
                    last={columnIndex === props.headers.length - 1}
                    columnStyle={columnStyles[columnIndex]}
                    alignment={props.alignments[columnIndex] ?? 'default'}
                    textStyle={props.textStyle}
                    renderCell={props.renderCell}
                />
            ))}
        </View>
    );
}, (prev, next) => (
    prev.headers === next.headers
    && prev.alignments === next.alignments
    && prev.layout === next.layout
    && prev.renderCell === next.renderCell
    && prev.textStyle === next.textStyle
    && prev.style === next.style
    && (prev.rows.length === 0) === (next.rows.length === 0)
));

export const MarkdownTableBodyRow = React.memo(function MarkdownTableBodyRow(props: Readonly<{
    row: readonly string[];
    rowIndex: number;
    isLastRow: boolean;
    columnCount: number;
    columnStyles: readonly ViewStyle[];
    alignments: readonly MarkdownTableAlignment[];
    textStyle?: StyleProp<TextStyle>;
    renderCell: RenderMarkdownTableCell;
}>) {
    const lastColumnIndex = props.columnCount - 1;
    return (
        <View style={[styles.row, props.isLastRow && styles.rowLast]}>
            {props.columnStyles.map((columnStyle, columnIndex) => (
                <MarkdownTableCellView
                    key={columnIndex}
                    markdown={props.row[columnIndex] ?? ''}
                    header={false}
                    rowIndex={props.rowIndex}
                    columnIndex={columnIndex}
                    last={columnIndex === lastColumnIndex}
                    columnStyle={columnStyle}
                    alignment={props.alignments[columnIndex] ?? 'default'}
                    textStyle={props.textStyle}
                    renderCell={props.renderCell}
                />
            ))}
        </View>
    );
});

export const MarkdownTableBodyRows = React.memo(function MarkdownTableBodyRows(props: MarkdownTableRowsProps) {
    const columnStyles = useMarkdownTableColumnStyles(props.layout);
    const columnCount = props.headers.length;
    const lastRowIndex = props.rows.length - 1;
    return (
        <>
            {props.rows.map((row, rowIndex) => (
                <MarkdownTableBodyRow
                    key={rowIndex}
                    row={row}
                    rowIndex={rowIndex}
                    isLastRow={rowIndex === lastRowIndex}
                    columnCount={columnCount}
                    columnStyles={columnStyles}
                    alignments={props.alignments}
                    textStyle={props.textStyle}
                    renderCell={props.renderCell}
                />
            ))}
        </>
    );
});

const MarkdownTableCellView = React.memo(function MarkdownTableCellView(props: Readonly<{
    markdown: string;
    header: boolean;
    rowIndex: number;
    columnIndex: number;
    last: boolean;
    columnStyle: ViewStyle | undefined;
    alignment: MarkdownTableAlignment;
    textStyle?: StyleProp<TextStyle>;
    renderCell: RenderMarkdownTableCell;
}>) {
    const cellTextStyle = React.useMemo(
        () => [props.header ? styles.headerText : styles.cellText, textAlignmentStyle(props.alignment), webCellTextWrapStyle, props.textStyle],
        [props.alignment, props.header, props.textStyle],
    );
    return (
        <View
            style={[
                styles.cell,
                props.columnStyle,
                cellAlignmentStyle(props.alignment),
                props.header && styles.headerCell,
                props.last && styles.cellLast,
            ]}
        >
            {props.renderCell({
                markdown: props.markdown,
                header: props.header,
                rowIndex: props.rowIndex,
                columnIndex: props.columnIndex,
                textStyle: cellTextStyle,
            })}
        </View>
    );
});

// Web: constrain the text flex item so long tokens in nested spans can wrap inside the column.
// Native text layout already breaks a word that does not fit its line.
const webCellTextWrapStyle = Platform.OS === 'web'
    ? ({ maxWidth: '100%', overflowWrap: 'anywhere' } as unknown as TextStyle)
    : null;

const styles = StyleSheet.create((theme) => ({
    row: {
        flexDirection: 'row',
        borderBottomWidth: CELL_BORDER_WIDTH,
        borderBottomColor: theme.colors.border.default,
    },
    rowLast: {
        borderBottomWidth: 0,
    },
    headerRow: {
        backgroundColor: theme.colors.surface.inset,
    },
    cell: {
        paddingHorizontal: CELL_PADDING_HORIZONTAL,
        paddingVertical: 10,
        borderRightWidth: CELL_BORDER_WIDTH,
        borderRightColor: theme.colors.border.default,
    },
    cellLast: {
        borderRightWidth: 0,
    },
    headerCell: {
        backgroundColor: theme.colors.surface.inset,
    },
    cellAlignLeft: {
        alignItems: 'flex-start',
    },
    cellAlignCenter: {
        alignItems: 'center',
    },
    cellAlignRight: {
        alignItems: 'flex-end',
    },
    textAlignLeft: {
        textAlign: 'left',
    },
    textAlignCenter: {
        textAlign: 'center',
    },
    textAlignRight: {
        textAlign: 'right',
    },
    headerText: {
        ...Typography.default('semiBold'),
        color: theme.colors.text.primary,
        fontSize: CELL_FONT_SIZE,
        lineHeight: 24,
    },
    cellText: {
        ...Typography.default(),
        color: theme.colors.text.primary,
        fontSize: CELL_FONT_SIZE,
        lineHeight: 24,
    },
}));

function cellAlignmentStyle(alignment: MarkdownTableAlignment) {
    if (alignment === 'center') return styles.cellAlignCenter;
    if (alignment === 'right') return styles.cellAlignRight;
    return styles.cellAlignLeft;
}

function textAlignmentStyle(alignment: MarkdownTableAlignment) {
    if (alignment === 'center') return styles.textAlignCenter;
    if (alignment === 'right') return styles.textAlignRight;
    return styles.textAlignLeft;
}
