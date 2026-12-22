import * as React from 'react';
import { View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';

import { packWidgetGroupBands, type WidgetGroupBand } from '@happier-dev/plugin-ui/presentation';

import { ItemGroupColumn, ItemGroupColumns } from '@/components/ui/lists/ItemGroupColumns';
import { useResolvedUiTextScale } from '@/components/ui/text/resolvedUiTextScale';
import { useDeviceType } from '@/utils/platform/responsive';

import { ResponsiveCardLayout } from './ResponsiveCardLayout';
import { CARD_GRID, resolveCardGridColumns } from './cardGridMetrics';

/**
 * A card that takes more than one column: `2`, or the whole `row` (it falls back to the columns
 * there are, so on a phone every card is one column). Plain children take one column each.
 * `rows` is its height in grid rows (a widget footprint's `rowSpan`): see `CardGrid`.
 * `columns` gives a mixed row its capacity; `startRow` keeps its boundary when fewer columns fit.
 */
export function CardGridCell(props: Readonly<{ span?: 2 | 'row'; rows?: number; columns?: 1 | 2 | 3; startRow?: boolean; children: React.ReactNode }>) {
    return <>{props.children}</>;
}

type CardGridEntry = Readonly<{ id: string; span: 2 | 'row' | undefined; rows: number | undefined; columns: 1 | 2 | 3 | undefined; startRow: boolean; node: React.ReactNode }>;

/**
 * The card grid: the shared column owner (`ItemGroupColumns`) at the card rhythm (`CARD_GRID`). Each
 * child is one card; cards in a row share its height. It measures its own width (never the window) and passes
 * the resolved count down, so the count has one owner, and reports it for callers that lay things
 * over the grid (the set-up block morph).
 */
export const CardGrid = React.memo(function CardGrid(props: Readonly<{
    children: React.ReactNode;
    /** At most this many columns (default three). */
    columns?: 1 | 2 | 3;
    /** Compact cards (`CARD_GRID.compactMinColumnWidthPx`): two fit on a phone. */
    compact?: boolean;
    onColumnCountChange?: (columns: number) => void;
    testID?: string;
    style?: StyleProp<ViewStyle>;
}>) {
    const requested = props.columns ?? CARD_GRID.columns;
    const [columns, setColumns] = React.useState(1);
    const onColumnCountChange = props.onColumnCountChange;
    const textScale = useResolvedUiTextScale();
    const compact = props.compact === true;
    // The last measured width; a text-size change re-resolves against it without waiting for a new layout.
    const widthRef = React.useRef(0);
    const resolveColumns = React.useCallback((width: number) => {
        const next = resolveCardGridColumns(width, { columns: requested, compact, textScale });
        setColumns((current) => (current === next ? current : next));
    }, [requested, compact, textScale]);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const width = event.nativeEvent.layout.width;
        if (!Number.isFinite(width) || width <= 0) return;
        widthRef.current = width;
        resolveColumns(width);
    }, [resolveColumns]);
    React.useEffect(() => {
        if (widthRef.current > 0) resolveColumns(widthRef.current);
    }, [resolveColumns]);
    React.useEffect(() => { onColumnCountChange?.(columns); }, [columns, onColumnCountChange]);

    const phone = useDeviceType() === 'phone';
    const entries: CardGridEntry[] = [];
    React.Children.forEach(props.children, (child) => {
        if (child == null || child === false) return;
        const cell = React.isValidElement<React.ComponentProps<typeof CardGridCell>>(child) && child.type === CardGridCell
            ? child.props : undefined;
        const key = React.isValidElement(child) && child.key != null ? String(child.key) : String(entries.length);
        entries.push({ id: key, span: cell?.span, rows: cell?.rows, columns: cell?.columns, startRow: cell?.startRow === true, node: child });
    });
    if (requested === 2 && entries.some((entry) => entry.rows !== undefined)) {
        const byId = new Map(entries.map((entry) => [entry.id, entry]));
        // `customize` keeps a lone half card at its half; the grid never stretches a card wider than its size.
        const bands = packWidgetGroupBands(entries.map((entry) => ({ id: entry.id, columnSpan: entry.span ? 2 : 1, rowSpan: entry.rows ?? 1 })), 2, 'customize');
        return (
            <View testID={props.testID} style={[bandListStyle, props.style]} onLayout={onLayout}>
                <ResponsiveCardLayout arrange={(place) => {
                    let nextEntry = 0;
                    return bands.map((band) => {
                        if (band.kind === 'slot') return null;
                        const start = nextEntry;
                        nextEntry += band.kind === 'row' ? 1 : band.columns[0].length + band.columns[1].length;
                        // The phone's flat cells follow the saved list in both visual and keyboard order.
                        if (phone && band.kind === 'columns') {
                            const stacked = entries.slice(start, nextEntry)
                                .map((entry) => ({ ...entry, node: place(entry.id, entry.node) }));
                            return <CardGridFlatCells key={band.key} entries={stacked} requested={requested} columns={columns} />;
                        }
                        return renderCardGridBand(band, id => place(id, byId.get(id)?.node), columns < 2, props.testID);
                    });
                }} />
            </View>
        );
    }

    return (
        <View testID={props.testID} style={props.style} onLayout={onLayout}>
            <CardGridFlatCells entries={entries} requested={requested} columns={columns} />
        </View>
    );
});

function CardGridFlatCells({ entries, columns, requested }: Readonly<{
    entries: readonly CardGridEntry[];
    columns: number;
    requested: 1 | 2 | 3;
}>) {
    // Mixed row capacities keep every card under one keyed parent. Finish a partial row before the
    // next capacity starts (a trio collapsed to two columns must not borrow the following pair).
    const cells: React.ReactNode[] = [];
    let previousCapacity = requested;
    let used = 0;
    for (const entry of entries) {
        const capacity = entry.columns ?? requested;
        if ((entry.startRow || capacity !== previousCapacity) && used > 0) {
            const remaining = Math.min(previousCapacity, columns) - used;
            cells.push(<ItemGroupColumn key={`gap:${entry.id}`} columns={previousCapacity} span={remaining === 2 ? 2 : 1}>{null}</ItemGroupColumn>);
            used = 0;
        }
        const count = Math.min(capacity, columns);
        const span = entry.span === 'row' ? capacity : entry.span;
        cells.push(<ItemGroupColumn key={`card:${entry.id}`} columns={capacity} span={span} style={cellStyle}>{entry.node}</ItemGroupColumn>);
        const occupied = Math.min(span ?? 1, count);
        used = ((used + occupied > count ? 0 : used) + occupied) % count;
        previousCapacity = capacity;
    }
    return (
        <ItemGroupColumns
            activeColumns={columns}
            paddingHorizontal={0}
            paddingVertical={0}
            columnGap={CARD_GRID.gapPx}
            rowGap={CARD_GRID.gapPx}
        >
            {cells}
        </ItemGroupColumns>
    );
}

/**
 * One band: a full-width card, or two columns. The column holding the band's rows shares its height among its
 * cards in proportion to their rows; a column with fewer rows keeps each card at its own height and leaves quiet
 * paper under it (lab widget-groups), so a Small never stretches to a Medium's height.
 */
function renderCardGridBand(
    band: Exclude<WidgetGroupBand, { kind: 'slot' }>,
    renderCard: (id: string) => React.ReactNode,
    stacked: boolean,
    testID: string | undefined,
) {
    if (band.kind === 'row') return <View key={band.key} style={rowBandStyle}>{renderCard(band.cell.id)}</View>;
    const rows = band.columns.map((column) => column.reduce((total, cell) => total + cell.rowSpan, 0));
    const bandRows = Math.max(...rows);
    return (
        <View key={band.key} testID={testID ? `${testID}.band.${band.key}` : undefined} style={stacked ? stackedBandStyle : columnsBandStyle}>
            {band.columns.map((column, index) => (
                <View key={index} testID={testID ? `${testID}.band.${band.key}.column.${index}` : undefined}
                    style={stacked ? stackedColumnStyle : bandColumnStyle}>
                    {column.map((cell) => (
                        <View key={cell.id} style={{ flexGrow: stacked || rows[index] === bandRows ? cell.rowSpan : 0 }}>
                            {renderCard(cell.id)}
                        </View>
                    ))}
                </View>
            ))}
        </View>
    );
}

// A card fills its cell, so every card in a row is as tall as the tallest. Grow from the card's own
// height, never `flex: 1`: native Yoga gives that a zero basis, so a height-bounded host (a sheet)
// shrinks every card to nothing and the rows draw stacked over each other.
const cellStyle: ViewStyle = { flexGrow: 1 };
const bandListStyle: ViewStyle = { rowGap: CARD_GRID.gapPx };
const rowBandStyle: ViewStyle = { flexDirection: 'column' };
const columnsBandStyle: ViewStyle = { flexDirection: 'row', columnGap: CARD_GRID.gapPx };
const stackedBandStyle: ViewStyle = { flexDirection: 'column', rowGap: CARD_GRID.gapPx };
const bandColumnStyle: ViewStyle = { flex: 1, minWidth: 0, rowGap: CARD_GRID.gapPx };
const stackedColumnStyle: ViewStyle = { rowGap: CARD_GRID.gapPx };
