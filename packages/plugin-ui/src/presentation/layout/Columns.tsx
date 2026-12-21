import * as React from 'react';
import { View, type ViewStyle } from 'react-native';
import type { HappierLayoutChangeEvent, HappierStyleProp } from '../portableTypes.js';
import { resolveHappierCollectionGridGeometry } from '../collection/collectionTable.js';

import {
    HAPPIER_COLUMN_GAP_PX,
    resolveHappierColumnCountForWidth,
} from './columnLayout.js';

type HappierColumnsContextValue = Readonly<{
    activeColumns: number;
    cellGutter: number;
    cellInset: number;
}>;

const HappierColumnsContext = React.createContext<HappierColumnsContextValue>({ activeColumns: 1, cellGutter: 0, cellInset: 0 });

type HappierColumnsLayout = Readonly<{
    children?: React.ReactNode;
    /**
     * Explicit resolved column count, for a caller that ALREADY measures.
     *
     * `ItemGroup` resolves the count itself because it must know it before
     * rendering — the count decides each row's cell width and whether the rows
     * share a card or become standalone ones. Passing it here keeps the layout
     * and that decision from ever disagreeing, and suppresses this component's
     * own measurement so the number has exactly one owner.
     */
    activeColumns?: number;
    style?: HappierStyleProp;
    testID?: string;
    paddingHorizontal?: number;
    paddingVertical?: number;
    columnGap?: number;
    rowGap?: number;
}>;

export type HappierColumnsProps = HappierColumnsLayout & (Readonly<{
    columns?: 1 | 2 | 3 | 4;
    /** Narrowest readable cell, defaulting to the list-row floor. */
    minColumnWidthPx?: number;
    cellInset?: undefined;
}> | Readonly<{
    /** Use the uncapped Collection track count at the same available width. */
    columns: 'collection';
    minColumnWidthPx: number;
    cellInset: number;
}>);

export type HappierColumnProps = Readonly<{
    children?: React.ReactNode;
    span?: 1 | 2 | 3 | 4;
    /** This cell's row capacity, capped by the container's resolved count (mixed half/third card rows). */
    columns?: 1 | 2 | 3 | 4;
    style?: HappierStyleProp;
    testID?: string;
}>;

const stylesheet = {
    container: {
        width: '100%',
    },
    // Cells in one row share its height; a cell's content decides whether it fills it (a card does).
    row: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'stretch',
    },
    column: {
        minWidth: 0,
        flexShrink: 0,
    },
} satisfies Record<string, ViewStyle>;

/**
 * A wrapping grid whose column count comes from ONE input: the width this
 * container actually got.
 *
 * Not the window. A grid is routinely a `flex: 1` pane beside a fixed rail — a
 * settings pane, a docked column — where the window width says nothing about the
 * room a cell gets, and a device-class rule reads a narrow pane in a wide window
 * exactly backwards. `ItemGroup` resolves the same rule off its own box for the
 * same reason.
 *
 * The COUNT is the state, never the width. A web ResizeObserver reports a fresh
 * width for every sub-pixel reflow; holding the raw number would re-render every
 * cell for an identical layout. The width lives in a ref because nothing renders
 * it — it is only ever this resolver's input.
 */
export const HappierColumns = React.memo<HappierColumnsProps>((props) => {
    const styles = stylesheet;
    const { activeColumns: explicitColumns, minColumnWidthPx, columns } = props;
    const paddingHorizontal = props.paddingHorizontal ?? 16;
    const columnGap = props.columnGap ?? HAPPIER_COLUMN_GAP_PX;

    const cellInset = props.cellInset ?? 0;
    const measuredWidthRef = React.useRef<number | undefined>(undefined);
    const [measuredColumns, setMeasuredColumns] = React.useState(1);

    const resolveColumnCount = React.useCallback((width: number | undefined): number => {
        if (width === undefined) return 1;
        // The layout width is the border box. Its padding is never available to a column.
        const contentWidthPx = width - 2 * paddingHorizontal;
        if (columns === 'collection') {
            return resolveHappierCollectionGridGeometry({
                width: contentWidthPx, minCardWidth: minColumnWidthPx, gap: columnGap,
            }).columns;
        }
        return resolveHappierColumnCountForWidth({
            availableWidthPx: contentWidthPx,
            requestedColumns: columns ?? 2,
            minColumnWidthPx,
            columnGapPx: columnGap,
        });
    }, [columnGap, minColumnWidthPx, paddingHorizontal, columns]);

    // Holding the count rather than the width would otherwise strand a stale
    // count whenever the resolver's OWN inputs move — a caller narrowing
    // `columns` or its cell floor. No-op on mount, where both sides are 1.
    React.useEffect(() => {
        const next = resolveColumnCount(measuredWidthRef.current);
        setMeasuredColumns((current) => (current === next ? current : next));
    }, [resolveColumnCount]);

    const handleMeasureLayout = React.useCallback((event: HappierLayoutChangeEvent) => {
        const measuredWidthPx = event.nativeEvent.layout.width;
        if (!Number.isFinite(measuredWidthPx) || measuredWidthPx <= 0) return;
        measuredWidthRef.current = measuredWidthPx;
        const next = resolveColumnCount(measuredWidthPx);
        setMeasuredColumns((current) => (current === next ? current : next));
    }, [resolveColumnCount]);

    const activeColumns = explicitColumns != null
        ? Math.max(1, Math.floor(explicitColumns))
        : measuredColumns;
    const cellGutter = activeColumns > 1 ? columnGap / 2 : 0;
    const contextValue = React.useMemo<HappierColumnsContextValue>(() => ({
        activeColumns,
        cellGutter,
        cellInset,
    }), [activeColumns, cellGutter, cellInset]);

    return (
        <HappierColumnsContext.Provider value={contextValue}>
            <View
                // A caller that passed a count already measured; measuring again
                // here would make the same number have two owners.
                testID={props.testID}
                onLayout={explicitColumns != null ? undefined : handleMeasureLayout}
                style={[
                    styles.container,
                    {
                        paddingHorizontal,
                        paddingVertical: props.paddingVertical ?? 16,
                    },
                    props.style,
                ]}
            >
                <View style={[
                    styles.row,
                    {
                        marginHorizontal: -cellGutter,
                        rowGap: props.rowGap ?? 16,
                    },
                ]}>
                    {props.children}
                </View>
            </View>
        </HappierColumnsContext.Provider>
    );
});

export const HappierColumn = React.memo<HappierColumnProps>((props) => {
    const styles = stylesheet;
    const { activeColumns, cellGutter, cellInset } = React.useContext(HappierColumnsContext);
    const columns = Math.min(props.columns ?? activeColumns, activeColumns);
    const resolvedSpan = Math.max(1, Math.min(props.span ?? 1, columns));

    return (
        <View
            style={[
                styles.column,
                {
                    // Percentage cells enforce the requested row capacity. The
                    // gutter is padding, since a percentage basis plus a flex
                    // gap would wrap before the requested cells fit. The row's
                    // matching negative margin keeps both outside edges flush.
                    width: `${100 * resolvedSpan / columns}%`,
                    paddingHorizontal: cellGutter + cellInset,
                },
            ]}
        >
            <View testID={props.testID} style={props.style}>
                {props.children}
            </View>
        </View>
    );
});
