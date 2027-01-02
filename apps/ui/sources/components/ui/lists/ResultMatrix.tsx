import * as React from 'react';
import { Platform, View } from 'react-native';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { Text } from '@/components/ui/text/Text';

/** Lab `q-mx`. */
const TITLE_SHARE = { few: '40%', many: '36%' } as const;
const FEW_COLUMNS = 3;
const ROW_HEIGHT = 56;
const CELL_HEIGHT = 32;
/** The mark of one result. */
export const RESULT_MATRIX_GLYPH = 17;
/** React Native Web hands `sticky` to the browser; elsewhere the columns' names scroll with the page. */
const PINNED = Platform.OS === 'web' ? { position: 'sticky' as 'relative', top: 0, zIndex: 1 } : null;

/** One thing everything was tried on: its device, its name and its width. */
export type ResultMatrixColumn = Readonly<{ key: string; icon: IconName; name: string; detail: string | null }>;

/**
 * What was tried down, what it was tried on across, one result in each crossing. A narrow place gives every row its
 * title over its results, and keeps the columns' names in view.
 */
export function ResultMatrix<Row extends Readonly<{ key: string; title: string }>>(props: Readonly<{
    columns: readonly ResultMatrixColumn[];
    rows: readonly Row[];
    /** A `ResultMatrixCell` or a `ResultMatrixNone`. */
    renderCell: (row: Row, column: ResultMatrixColumn) => React.ReactNode;
    stacked: boolean;
    testID: string;
}>): React.ReactElement {
    const { columns, rows, stacked, testID } = props;
    const title = (row: Row) => <Text variant="label" emphasis="medium" style={styles.title}>{row.title}</Text>;
    const cells = (row: Row) => columns.map(column => <View key={column.key} role="cell" style={[styles.column, styles.crossing, stacked ? null : styles.crossingBeside]}>{props.renderCell(row, column)}</View>);
    const heads = columns.map(column => <ColumnHead key={column.key} column={column} />);
    const titleWidth = { width: columns.length > FEW_COLUMNS ? TITLE_SHARE.many : TITLE_SHARE.few } as const;
    return stacked ? <View role="table" testID={testID}>
        <View role="row" style={[styles.columns, styles.line, styles.headPinned, PINNED]}>{heads}</View>
        {rows.map(row => <View key={row.key} role="row" style={[styles.line, styles.rowStacked]}>
            <View role="rowheader">{title(row)}</View>
            <View style={[styles.columns, styles.cellsStacked]}>{cells(row)}</View>
        </View>)}
    </View> : <SurfaceCard padding="none" style={styles.card}><View role="table" testID={testID}>
        <View role="row" style={[styles.columns, styles.line, styles.head]}><View style={titleWidth} />{heads}</View>
        {rows.map((row, index) => <View key={row.key} role="row" style={[styles.columns, styles.row, index === rows.length - 1 ? null : styles.line]}>
            <View role="rowheader" style={[styles.rowTitle, titleWidth]}>{title(row)}</View>
            {cells(row)}
        </View>)}
    </View></SurfaceCard>;
}

function ColumnHead(props: Readonly<{ column: ResultMatrixColumn }>) {
    const { theme } = useUnistyles();
    const { detail, icon, name } = props.column;
    return <View role="columnheader" style={styles.column}>
        <Icon name={icon} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
        <Text variant="body" emphasis="medium" style={styles.columnName}>{name}</Text>
        {detail === null ? null : <Text variant="meta" style={styles.columnDetail}>{detail}</Text>}
    </View>;
}

/** One result to open. A bad one stands on its state's quiet fill. */
export function ResultMatrixCell(props: Readonly<{
    testID: string;
    accessibilityLabel: string;
    onPress: (event?: unknown) => void;
    bad: boolean;
    stacked: boolean;
    /** Nothing but its mark, which stands in the middle. */
    markOnly?: boolean;
    /** This result is open beside the matrix. */
    selected?: boolean;
    children: React.ReactNode;
}>): React.ReactElement {
    const { bad, selected = false, stacked } = props;
    const { theme } = useUnistyles();
    return <HappierPressable testID={props.testID} onPress={props.onPress} accessibilityLabel={props.accessibilityLabel}
        {...(props.selected === undefined ? {} : { selected })}
        style={state => [styles.cell, stacked ? styles.cellStacked : null, props.markOnly ? styles.cellMark : null, bad ? styles.cellBad : selected ? styles.cellSelected : null,
            bad && selected ? styles.cellBadRing : null,
            state.hovered || state.pressed ? bad ? styles.cellBadRing : selected ? null : styles.cellHovered : null,
            focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>
        {props.children}
    </HappierPressable>;
}

/** A crossing nobody tried. */
export function ResultMatrixNone(props: Readonly<{ accessibilityLabel: string }>): React.ReactElement {
    return <View accessible accessibilityRole="text" accessibilityLabel={props.accessibilityLabel} style={styles.cell}><ResultMatrixDash /></View>;
}

export function ResultMatrixDash(): React.ReactElement {
    return <Text variant="body" style={styles.none}>–</Text>;
}

const styles = StyleSheet.create(theme => ({
    card: { width: 'auto', overflow: 'hidden' },
    columns: { flexDirection: 'row', alignItems: 'center' },
    column: { flex: 1, minWidth: 0, alignItems: 'center' },
    /** As tall before a result is there as with it. */
    crossing: { minHeight: CELL_HEIGHT, justifyContent: 'center' },
    crossingBeside: { paddingVertical: theme.space.s4, paddingHorizontal: theme.space.s2 },
    line: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border.default },
    head: { paddingTop: theme.space.s14, paddingBottom: theme.space.s12, alignItems: 'flex-start' },
    headPinned: { paddingTop: theme.space.s8, paddingBottom: theme.space.s10, alignItems: 'flex-start', backgroundColor: theme.colors.surface.base },
    columnName: { color: theme.colors.text.primary, marginTop: theme.space.s4, textAlign: 'center' },
    columnDetail: { color: theme.colors.text.tertiary, fontVariant: ['tabular-nums'] },
    row: { minHeight: ROW_HEIGHT },
    rowStacked: { paddingTop: theme.space.s12, paddingBottom: theme.space.s8 },
    rowTitle: { paddingLeft: 18, paddingRight: theme.space.s12, paddingVertical: theme.space.s8 },
    cellsStacked: { marginTop: theme.space.s6 },
    title: { color: theme.colors.text.primary },
    cell: { maxWidth: '100%', minHeight: CELL_HEIGHT, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: theme.space.s8, borderRadius: theme.borderRadius.md },
    cellStacked: { paddingHorizontal: 5 },
    cellMark: { paddingHorizontal: theme.space.s8 },
    cellHovered: { backgroundColor: theme.colors.surface.hover },
    cellSelected: { backgroundColor: theme.colors.surface.selected },
    // A word too long to stand beside its mark goes below it.
    cellBad: { flexWrap: 'wrap', alignContent: 'center', justifyContent: 'center', rowGap: 0, paddingVertical: theme.space.s4, paddingHorizontal: theme.space.s6, backgroundColor: theme.colors.state.danger.background },
    // Drawn outside the fill, so nothing moves under the pointer.
    cellBadRing: { boxShadow: `0 0 0 1.5px ${theme.colors.state.danger.textForeground}` },
    none: { color: theme.colors.text.tertiary },
}));
