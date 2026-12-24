import * as React from 'react';
import { View, StyleSheet } from 'react-native';
import type { HappierUiTheme } from '../../environment/types.js';
import { useOptionalHappierUiPalette, useOptionalHappierUiTypography } from '../../environment/context.js';
import { resolveHappierUiPalette } from '../../environment/hostedRealmPalette.js';
import { HappierText as Text, useHappierTextPresentation } from '../text/Text.js';
import { resolveHappierTypeRoleStyle } from '../text/typeRole.js';
import { HAPPIER_PAGE_METRICS } from '../layout/pageMetrics.js';
import { useHappierPageSection } from '../layout/PageSection.js';
import { HappierProgress } from '../content/Foundation.js';
import { CapacityBar } from './CapacityBar.js';

/**
 * The shared column widths of a usage meter: window name, the bar (flexible), what is left, when it
 * resets. Every usage surface (the Connected services page, account detail, the Usage popover and its
 * peek, Home) renders meters through `UsageMeterRow`, so their columns line up everywhere.
 */
export const USAGE_METER_METRICS = Object.freeze({
    /**
     * The name column every meter starts at ("Weekly · Sonnet" fits); a longer name grows past it while the
     * bar keeps `minBarWidthPx`. The narrow card column is `cardLabelWidthPx`.
     */
    labelWidthPx: 100,
    cardLabelWidthPx: 70,
    valueWidthPx: 62,
    /** The countdown ("in 4d 6h", "next in 3d 2h"); wide surfaces add the clock time. */
    resetWidthPx: 72,
    cardResetWidthPx: 66,
    wideResetWidthPx: 136,
    minBarWidthPx: 28,
    gapPx: 8,
    barHeightPx: 5,
    rowGapPx: 7,
});

/**
 * A stack's one name column: every inline row in a {@link UsageMeterStack} reports its name's natural width and
 * takes the widest, so the bars of one table start (and end) on the same x whatever their names (owner 11-01).
 */
type UsageMeterNameColumn = Readonly<{ widthPx: number; report: (rowId: string, widthPx: number | null) => void }>;
const UsageMeterNameColumnContext = React.createContext<UsageMeterNameColumn | null>(null);

/** Where the meter sits: a page or popover row, a narrow card (Home, the grid), or a wide detail. */
export type UsageMeterSize = 'default' | 'card' | 'wide';

/** Presentation facts only: callers own units, localized wording, quota thresholds and time. */
export type UsageMeterTone = 'success' | 'neutral' | 'warning' | 'danger';
export type UsageMeterRowProps = Readonly<{
    theme: HappierUiTheme;
    label: string;
    /**
     * The bar's fill, 0–100, on the caller's axis: what is left of a provider window, or what is used of a limit
     * (a limit cell). Null when unknown or uncapped.
     */
    remainingPct: number | null;
    /** Fully formatted value, or empty when the row only presents its reset-column text. */
    value: string;
    /** A quiet tail read after the value ("of 25,000"), so the count itself leads. */
    valueTail?: string;
    valueKnown: boolean;
    /** Amount values grow to fit; an uncapped amount draws no exhausted-looking bar. */
    amount?: boolean;
    resetText?: string;
    /** The reset-column text is a verdict that needs the viewer ("runs out Tue 3:34 AM"): it reads in the warning ink. */
    resetTone?: 'warning';
    /** Optional clock-time wording used only when a wide row has room. */
    wideResetText?: string;
    accessibilityLabel: string;
    wideAccessibilityLabel?: string;
    tone?: UsageMeterTone;
    loading?: boolean;
    layout?: 'inline' | 'stacked';
    size?: UsageMeterSize;
    pace?: Readonly<{ evenPaceRemainingFraction: number; projectedRemainingFraction: number }>;
    /**
     * Stacked limit cell: one line under the name saying what the limit covers. It never wraps and always holds its
     * height, so cells of one grid line up. A `mark` reads tinted inside it ("Reset applied: +25,000 until 31 Dec").
     * With a `sub`, the name leads in the label role and the bar follows the sub line. A dated change to the limit
     * itself ("Lowers to 20,000 on Feb 1") is a `glyph` and its `text`: it reads one step stronger than a plain sub,
     * behind the glyph (the caller's icon at its beside-meta-text size), and takes the `marker` where the new limit
     * falls.
     */
    sub?: string | Readonly<{ before: string; mark: string; after: string }> | Readonly<{ glyph: React.ReactNode; text: string }>;
    /** A short word closing the sub line ("All in use", "At the limit"), in the value's tone. */
    note?: string;
    /** A fixed tick on the bar, 0–1 of its scale: where a plan's own limit sits once a reset raised the scale, or where a lower limit will fall. */
    marker?: number;
    neutralFillColor?: string;
    trackColor?: string;
    placeholderColor?: string;
    testID?: string;
}>;

export const UsageMeterRow = React.memo(function UsageMeterRow(props: UsageMeterRowProps) {
    const { theme } = props;
    const typography = useOptionalHappierUiTypography();
    const palette = useOptionalHappierUiPalette(theme) ?? resolveHappierUiPalette(theme);
    // The text columns grow with the text they hold.
    const { metricScale } = useHappierTextPresentation({});
    const styles = React.useMemo(() => createStyles(theme, typography, metricScale, props.placeholderColor), [theme, typography, metricScale, props.placeholderColor]);
    const remaining = props.remainingPct;
    const barTone = props.tone === 'success' ? 'neutral' : props.tone ?? 'neutral';
    const fillColor = barTone === 'neutral' ? props.neutralFillColor ?? theme.colors.secondaryText : theme.colors[barTone];
    const [narrow, setNarrow] = React.useState(false);
    const nameColumn = React.useContext(UsageMeterNameColumnContext);
    const rowId = React.useId();
    const reportName = nameColumn?.report;
    React.useEffect(() => () => reportName?.(rowId, null), [reportName, rowId]);
    const size = props.size === 'wide' && narrow ? 'default' : props.size ?? 'default';
    const amountMode = props.amount === true;
    const valueKnown = props.valueKnown;
    const value = props.value;
    const resetAt = (size === 'wide' ? props.wideResetText : undefined) ?? props.resetText ?? '';
    const accessibilityLabel = (size === 'wide' ? props.wideAccessibilityLabel : undefined) ?? props.accessibilityLabel;
    const valueStyle = [
        styles.value,
        !valueKnown ? styles.valueUnknown : null,
        props.tone === 'warning' ? styles.valueWarning : null,
        props.tone === 'danger' ? styles.valueDanger : null,
    ];
    const pace = props.pace && remaining !== null ? props.pace : null;
    const bar = amountMode && remaining === null ? null : pace ? (
        <CapacityBar theme={theme} label={accessibilityLabel} value={remaining} capacity={100}
            evenPace={pace.evenPaceRemainingFraction * 100} projected={pace.projectedRemainingFraction * 100}
            projection="remaining" showCaption={false} height={USAGE_METER_METRICS.barHeightPx}
            color={fillColor} markerColor={theme.colors.text}
            trackColor={props.trackColor ?? theme.colors.divider}
            style={props.layout === 'stacked' ? undefined : styles.bar}
            testID={props.testID ? `${props.testID}:bar` : undefined} />
    ) : (
        <View testID={props.testID ? `${props.testID}:bar` : undefined} style={props.layout === 'stacked' ? undefined : styles.bar}>
            <HappierProgress theme={theme} semantics="none" label=""
                value={remaining !== null ? remaining / 100 : 0}
                height={USAGE_METER_METRICS.barHeightPx} fillColor={fillColor}
                trackColor={props.trackColor ?? theme.colors.divider}
                testID={props.testID ? `${props.testID}:bar:track` : undefined}
                fillTestID={props.testID ? `${props.testID}:bar:fill` : undefined}
                style={{ width: '100%' }} />
            {props.marker !== undefined && !props.loading ? (
                <View testID={props.testID ? `${props.testID}:bar:marker` : undefined} pointerEvents="none"
                    accessibilityElementsHidden importantForAccessibility="no"
                    style={[styles.marker, { left: `${Math.max(0, Math.min(1, props.marker)) * 100}%`, backgroundColor: palette.sheet }]}>
                    <View style={styles.markerInk} />
                </View>
            ) : null}
        </View>
    );
    if (props.layout === 'stacked' && props.sub !== undefined) {
        const sub = props.sub;
        return (
            <View testID={props.testID} style={styles.limit} accessible accessibilityLabel={accessibilityLabel}>
                <View style={styles.stackedLine}>
                    <Text numberOfLines={1} style={[styles.limitLabel, styles.stackedLabel]}>{props.label}</Text>
                    {props.loading
                        ? <View style={styles.valuePlaceholder} />
                        : value ? (
                            <Text tabularNumbers numberOfLines={1} style={[valueStyle, styles.stackedValue]}>
                                {value}{props.valueTail ? <Text style={styles.valueTail}>{props.valueTail}</Text> : null}
                            </Text>
                        ) : null}
                </View>
                <View style={styles.stackedLine}>
                    {typeof sub !== 'string' && 'glyph' in sub ? (
                        <View style={styles.subChange}>
                            {sub.glyph}
                            <Text numberOfLines={1} testID={props.testID ? `${props.testID}:sub` : undefined} style={[styles.sub, styles.subChangeText]}>{sub.text}</Text>
                        </View>
                    ) : (
                        <Text numberOfLines={1} testID={props.testID ? `${props.testID}:sub` : undefined} style={[styles.sub, styles.stackedLabel]}>
                            {typeof sub === 'string' ? sub : <>
                                {sub.before}
                                <Text testID={props.testID ? `${props.testID}:mark` : undefined}
                                    style={[styles.mark, { backgroundColor: palette.segmentTrack }]}>{sub.mark}</Text>
                                {sub.after}
                            </>}
                        </Text>
                    )}
                    {props.note && !props.loading ? (
                        <Text numberOfLines={1} style={[styles.note,
                            props.tone === 'warning' ? styles.valueWarning : props.tone === 'danger' ? styles.valueDanger : null]}>{props.note}</Text>
                    ) : null}
                </View>
                <View style={styles.limitBar}>{bar}</View>
            </View>
        );
    }
    if (props.layout === 'stacked') {
        return (
            <View testID={props.testID} style={styles.stacked} accessible accessibilityLabel={accessibilityLabel}>
                <View style={styles.stackedLine}>
                    <Text style={[styles.label, styles.stackedLabel]}>{props.label}</Text>
                    {props.loading
                        ? <View style={styles.valuePlaceholder} />
                        : value ? <Text tabularNumbers style={[valueStyle, styles.stackedValue]}>{value}</Text> : null}
                </View>
                {bar}
                {resetAt ? (
                    <Text tabularNumbers style={[styles.reset, styles.stackedReset, props.resetTone === 'warning' ? styles.valueWarning : null]} numberOfLines={1}>{resetAt}</Text>
                ) : null}
            </View>
        );
    }
    const labelWidth = (size === 'card' ? USAGE_METER_METRICS.cardLabelWidthPx : USAGE_METER_METRICS.labelWidthPx) * metricScale;
    const resetWidth = (size === 'card'
        ? USAGE_METER_METRICS.cardResetWidthPx
        : size === 'wide' ? USAGE_METER_METRICS.wideResetWidthPx : USAGE_METER_METRICS.resetWidthPx) * metricScale;
    return (
        <View testID={props.testID} style={styles.row} onLayout={props.size === 'wide' ? (event) => {
            const next = event.nativeEvent.layout.width;
            if (Number.isFinite(next) && next > 0) setNarrow(next < HAPPIER_PAGE_METRICS.rowStackBelowWidthPx * metricScale);
        } : undefined} accessible accessibilityLabel={accessibilityLabel}>
            {/* The name holds its column (its stack's widest name) and grows past it rather than truncating while the
                bar has room; the name itself is measured at its own width so the stack can find the widest. */}
            <View style={[styles.labelColumn, { minWidth: Math.max(labelWidth, nameColumn?.widthPx ?? 0) }]}>
                <Text style={[styles.label, styles.inlineLabel]} onLayout={reportName ? (event) => {
                    const next = event.nativeEvent.layout.width;
                    if (Number.isFinite(next) && next > 0) reportName(rowId, Math.ceil(next));
                } : undefined}>{props.label}</Text>
            </View>
            {bar ?? <View style={styles.bar} />}
            {props.loading ? (
                <View style={[styles.valueSlot, { marginRight: resetWidth + USAGE_METER_METRICS.gapPx }]}>
                    <View style={styles.valuePlaceholder} />
                </View>
            ) : !value ? (
                // The verdict column is held empty or not, so every bar of a list ends on one x (USAGE 346 D3).
                <Text tabularNumbers style={[styles.reset, { width: resetWidth }, props.resetTone === 'warning' ? styles.valueWarning : null]} numberOfLines={1}>{resetAt}</Text>
            ) : amountMode ? (
                <>
                    <Text tabularNumbers style={[valueStyle, styles.amount]}>{value}</Text>
                    {resetAt ? <Text tabularNumbers style={[styles.reset, { width: resetWidth }]} numberOfLines={1}>{resetAt}</Text> : null}
                </>
            ) : remaining === null ? (
                // Unknown usage spans both columns so the unavailable label and any reset remain readable.
                <Text style={[styles.value, styles.valueUnknown, { width: USAGE_METER_METRICS.valueWidthPx * metricScale + USAGE_METER_METRICS.gapPx + resetWidth, textAlign: 'left' }]}>
                    {resetAt ? `${value} · ${resetAt}` : value}
                </Text>
            ) : (
                <>
                    <Text tabularNumbers style={valueStyle}>{value}</Text>
                    <Text tabularNumbers style={[styles.reset, { width: resetWidth }]} numberOfLines={1}>{resetAt}</Text>
                </>
            )}
        </View>
    );
});

export type UsageMeterStackProps = Readonly<{ children: React.ReactNode; testID?: string }>;

/** A stack of meters with the shared row gap and one name column, so it reads as one table. */
export const UsageMeterStack = React.memo(function UsageMeterStack(props: UsageMeterStackProps) {
    const [names, setNames] = React.useState<ReadonlyMap<string, number>>(() => new Map());
    const report = React.useCallback((rowId: string, widthPx: number | null) => setNames((current) => {
        if ((current.get(rowId) ?? null) === widthPx) return current;
        const next = new Map(current);
        if (widthPx === null) next.delete(rowId); else next.set(rowId, widthPx);
        return next;
    }), []);
    const widthPx = names.size > 0 ? Math.max(...names.values()) : 0;
    const column = React.useMemo(() => ({ widthPx, report }), [report, widthPx]);
    return (
        <UsageMeterNameColumnContext.Provider value={column}>
            <View testID={props.testID} style={{ gap: USAGE_METER_METRICS.rowGapPx }}>{props.children}</View>
        </UsageMeterNameColumnContext.Provider>
    );
});

/** Below this measured width a {@link UsageMeterGrid} lays its cells out in one column. */
export const USAGE_METER_GRID_ONE_COLUMN_BELOW_PX = 560;

export type UsageMeterGridProps = Readonly<{
    theme: HappierUiTheme;
    /** Equal columns on a wide surface; one column below {@link USAGE_METER_GRID_ONE_COLUMN_BELOW_PX}. */
    columns?: 2 | 3;
    /** One stacked limit cell per child, in reading order. */
    children: React.ReactNode;
    testID?: string;
}>;

/**
 * Limit cells (stacked {@link UsageMeterRow}s with a `sub`) in equal columns, with a hairline between every row and
 * every cell and none outside, so it sits open inside the sheet that holds it. Every cell of a row has the row's
 * height; a short row keeps its empty cells, so columns stay aligned and the row hairline runs through, but an empty
 * cell draws no rule beside it (a lone meter is not a meter beside empty boxes). Below
 * {@link USAGE_METER_GRID_ONE_COLUMN_BELOW_PX} it is one column and drops the empty cells.
 */
export const UsageMeterGrid = React.memo(function UsageMeterGrid(props: UsageMeterGridProps) {
    const { theme } = props;
    const palette = useOptionalHappierUiPalette(theme) ?? resolveHappierUiPalette(theme);
    const [narrow, setNarrow] = React.useState(false);
    const columns = narrow ? 1 : props.columns ?? 3;
    const cells = React.Children.toArray(props.children);
    const rows: React.ReactNode[][] = [];
    for (let index = 0; index < cells.length; index += columns) rows.push(cells.slice(index, index + columns));
    // In a page section the grid draws the section's own row line. Laid flat, the cells' padding reaches into the
    // margin and the line between rows stops on the text edges.
    const section = useHappierPageSection();
    const rule = section?.rowDividerColor ?? palette.listRowRule ?? palette.rowDivider;
    const ruleInsetPx = section?.framed === false ? section.rowInsetPx : 0;
    return (
        <View testID={props.testID} onLayout={(event) => {
            const next = event.nativeEvent.layout.width;
            if (Number.isFinite(next) && next > 0) setNarrow(next < USAGE_METER_GRID_ONE_COLUMN_BELOW_PX);
        }}>
            {rows.map((row, rowIndex) => (
                <React.Fragment key={rowIndex}>
                {rowIndex > 0 ? <View role="separator" style={{ height: StyleSheet.hairlineWidth, marginHorizontal: ruleInsetPx, backgroundColor: rule }} /> : null}
                <View style={gridStyles.row}>
                    {Array.from({ length: columns }, (_, cellIndex) => (
                        <View key={cellIndex} style={[gridStyles.cell, {
                            paddingVertical: theme.spacing.medium, paddingHorizontal: theme.spacing.large,
                        }, cellIndex > 0 && row[cellIndex] !== undefined ? { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: rule } : null]}>
                            {row[cellIndex] ?? null}
                        </View>
                    ))}
                </View>
                </React.Fragment>
            ))}
        </View>
    );
});

const gridStyles = StyleSheet.create({
    row: { flexDirection: 'row', alignItems: 'stretch' },
    cell: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 },
});

function createStyles(theme: HappierUiTheme, typography: ReturnType<typeof useOptionalHappierUiTypography>, metricScale: number, placeholderColor?: string) {
    return StyleSheet.create({
        row: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: USAGE_METER_METRICS.gapPx,
        },
        stacked: {
            gap: theme.spacing.xsmall,
        },
        limit: {
            minWidth: 0,
        },
        limitBar: {
            marginTop: theme.spacing.small,
        },
        limitLabel: {
            ...resolveHappierTypeRoleStyle('label', theme, typography),
            color: theme.colors.text,
        },
        sub: {
            ...resolveHappierTypeRoleStyle('meta', theme, typography),
            color: theme.colors.mutedText,
            minWidth: 0,
        },
        /** A dated change holds the sub line's own height: the glyph centres on the words, which never wrap. */
        subChange: {
            flexDirection: 'row',
            alignItems: 'center',
            alignSelf: 'center',
            gap: theme.spacing.xsmall,
            flexShrink: 1,
            minWidth: 0,
        },
        subChangeText: {
            color: theme.colors.secondaryText,
            flexShrink: 1,
        },
        mark: {
            ...resolveHappierTypeRoleStyle('meta', theme, typography, 'medium'),
            color: theme.colors.text,
            borderRadius: theme.radii.small,
            paddingHorizontal: theme.spacing.xsmall,
        },
        note: {
            ...resolveHappierTypeRoleStyle('meta', theme, typography),
            color: theme.colors.secondaryText,
            flexShrink: 0,
        },
        valueTail: {
            ...resolveHappierTypeRoleStyle('meta', theme, typography),
            color: theme.colors.secondaryText,
        },
        marker: {
            position: 'absolute',
            top: -2,
            bottom: -2,
            width: 5,
            marginLeft: -2.5,
            paddingHorizontal: 1.5,
            borderRadius: 2,
        },
        markerInk: {
            flex: 1,
            borderRadius: 1,
            backgroundColor: theme.colors.secondaryText,
        },
        stackedLine: {
            flexDirection: 'row',
            alignItems: 'baseline',
            justifyContent: 'space-between',
            gap: USAGE_METER_METRICS.gapPx,
        },
        stackedLabel: {
            width: 'auto',
            flexShrink: 1,
        },
        stackedValue: {
            width: 'auto',
            flexShrink: 0,
        },
        stackedReset: {
            width: 'auto',
            textAlign: 'left',
        },
        label: {
            width: USAGE_METER_METRICS.labelWidthPx * metricScale,
            ...resolveHappierTypeRoleStyle('meta', theme, typography),
            color: theme.colors.secondaryText,
        },
        inlineLabel: {
            width: 'auto',
            alignSelf: 'flex-start',
        },
        labelColumn: {
            flexShrink: 1,
            minWidth: 0,
        },
        bar: {
            flex: 1,
            minWidth: USAGE_METER_METRICS.minBarWidthPx,
        },
        value: {
            minWidth: USAGE_METER_METRICS.valueWidthPx * metricScale,
            flexShrink: 0,
            textAlign: 'right',
            ...resolveHappierTypeRoleStyle('meta', theme, typography, 'medium'),
            color: theme.colors.text,
        },
        /** An amount keeps the value column's minimum and grows for "$7.00 of $10.00 left". */
        amount: {
            minWidth: USAGE_METER_METRICS.valueWidthPx * metricScale,
        },
        valueSlot: {
            width: USAGE_METER_METRICS.valueWidthPx * metricScale,
            alignItems: 'flex-end',
        },
        valuePlaceholder: {
            width: 44,
            height: 9,
            borderRadius: 4,
            backgroundColor: placeholderColor ?? theme.colors.controlDisabled,
        },
        valueUnknown: {
            ...resolveHappierTypeRoleStyle('micro', theme, typography),
            color: theme.colors.mutedText,
        },
        valueWarning: {
            color: theme.statusText?.warning ?? theme.colors.warning,
        },
        valueDanger: {
            color: theme.statusText?.danger ?? theme.colors.danger,
        },
        reset: {
            width: USAGE_METER_METRICS.resetWidthPx * metricScale,
            textAlign: 'right',
            ...resolveHappierTypeRoleStyle('micro', theme, typography),
            color: theme.colors.mutedText,
        },
    });
}
