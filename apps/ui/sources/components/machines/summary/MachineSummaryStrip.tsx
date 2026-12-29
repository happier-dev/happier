import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { readHappierVisibleLayoutWidth } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { CapacityBar, StackedSeriesChart } from '@happier-dev/plugin-ui/presentation';
import { formatAppDataBytes, formatAppDataBytesParts } from '@/utils/datetime/formatAppDataBytes';
import type { MachineResourceAttentionV1, MachineResourceSummaryV1 } from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';
import { resolveMachineCoreCount } from '@/components/machines/vitals/machineVitalsPresentation';

import { usageSignatureAccent } from '@/components/settings/usage/usageAccent';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Tooltip } from '@/components/ui/overlays/Tooltip';
import { CapacityRing } from '@/components/ui/progress/CapacityRing';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useAnyMachineResourceSummary, type MachineResourceAvailability } from '@/sync/domains/machines/resources/useMachineResourceSummary';
import type { MachineResourceKey } from '@/sync/domains/machines/resources/machineRpc';
import { t } from '@/text';
import { vitalsAreaWash } from '@/components/machines/vitals/vitalsFormat';
import { describeMachineSummaryCaption } from './MachineSummaryCaption';

import {
    buildMachineSummaryInstruments,
    fitMachineSummaryMetrics,
    hasMachineSummaryColumnReading,
    resolveMachineResourceToneColor,
    selectMeasuredMachineSummaryMetrics,
    type MachineSummaryInstrument,
    type MachineSummaryMetric,
    type MachineSummaryStyle,
} from './machineSummaryStripModel';

/**
 * Where the strip stands: `under` a row's name (popover, phone list; fixed value slots), `inline` on the
 * name's line (the machine list column; instruments without figures), one metric per table `cells`,
 * a card's `tiles`, a static `preview` (the style tiles), the one-line memory `fact` (New Session), the popover row's
 * aligned `columns` (a used figure over a short meter, under `MachineSummaryColumnCaptions`) and the Needs-you
 * `readings` (each metric named, its figure, a meter and its free amount; machine-surfaces-1204 a1).
 */
export type MachineSummaryStripLayout = 'under' | 'inline' | 'cells' | 'tiles' | 'preview' | 'fact' | 'columns' | 'labelled-columns' | 'readings';

/** The layouts drawn as one instrument per metric; the others have a view of their own. */
type InstrumentLayout = Exclude<MachineSummaryStripLayout, 'fact' | 'columns' | 'labelled-columns' | 'readings'>;

/** True in a picker too narrow for the size columns: its rows keep their name and show one trailing fact, as on a phone. */
export const CompactMachineSizeColumnsContext = React.createContext(false);

/** The instrument widths the layouts draw (the figure slots are tabular and fixed so live values never shift). */
const LINE_WIDTH = { under: 44, inline: 28, cells: 56, tiles: 120, preview: 36 } as const satisfies Record<InstrumentLayout, number>;
const LINE_HEIGHT = { under: 12, inline: 10, cells: 14, tiles: 24, preview: 10 } as const satisfies Record<InstrumentLayout, number>;
const RING_SIZE = { under: 16, inline: 14, cells: 16, tiles: 28, preview: 14 } as const satisfies Record<InstrumentLayout, number>;
/** The popover row's aligned columns (machine-surfaces-1204 round 3): one fixed cell per metric, its meter inside it. */
const COLUMN_WIDTH = 46;
const COLUMN_METER_WIDTH = 36;
/**
 * A list whose rows can also show a machine's size ("8 vCPU", with its glyph; machine-pick-1204 p-cols) needs a wider
 * cell: every row of that list, live or sized, draws in it so the columns stay aligned, and the meter spans the cell.
 */
const SIZE_COLUMN_WIDTH = 64;
/** One size cell's width, for a phone row's one trailing fact that holds the same room (machine-pick-1204, 390). */
export const MACHINE_SUMMARY_SIZE_CELL_WIDTH = SIZE_COLUMN_WIDTH;
const SIZE_GLYPH = 16;

/**
 * How a list draws its columns: `cells` is the cell its rows need (`figure` for live readings only, `size` when a row
 * may show a size instead), and `disk` whether the disk column says how much is used or how much is free (a picker
 * asks "will this fit?", so it says what is free; the meter still fills by what is used).
 */
export type MachineSummaryColumnsShape = Readonly<{ cells?: 'figure' | 'size'; disk?: 'used' | 'free' }>;

function usesWideSummaryColumn(metric: MachineSummaryMetric, shape: MachineSummaryColumnsShape | undefined): boolean {
    return shape?.cells === 'size' || metric === 'network' || (metric === 'disk' && shape?.disk === 'free');
}

/** A machine's size, when it is not reporting live: what it has (published host facts, or what a preset makes). */
export type MachineSizeFacts = Readonly<{ cpuCores?: number | null; memoryBytes?: number | null; diskBytes?: number | null }>;
/** The Needs-you readings' meter is one step heavier than a row's, so the reading that needs you leads. */
const READING_METER_HEIGHT = 4;
const ROW_METER_HEIGHT = 3;
/** A card's rings stand as instruments (lab `rw` V): the ring, its figure, then its name, centred. */
const RING_FIGURE_SIZE = 52;
/** The lab's ring (`rw` V) draws its arc at about a tenth of its diameter, on a track one step up from a hairline. */
const RING_FIGURE_STROKE = 5;
/**
 * The list column's row (lab `rm` R): every chosen instrument stands on the name's line as a small drawing without
 * figures. Numbers are the one style with no drawing, so it keeps the name's line with a single figure (the metric in
 * trouble first, else the first chosen).
 */
const INLINE_NUMBERS_CAPACITY = 1;
/** The room one `under` instrument takes by style: its drawing, the gap and its figure slot. */
const UNDER_FIGURE_SLOT = 44;
const UNDER_UNIT_WIDTH: Readonly<Record<MachineSummaryStyle, number>> = {
    numbers: UNDER_FIGURE_SLOT,
    rings: RING_SIZE.under + 4 + UNDER_FIGURE_SLOT,
    bars: LINE_WIDTH.under + 4 + UNDER_FIGURE_SLOT,
    sparklines: LINE_WIDTH.under + 4 + UNDER_FIGURE_SLOT,
};

/**
 * How many instruments the `under` row has room for at its measured width (upstream's density steps, MPG-20):
 * the row sits under a name in a block that gives it the whole width (the popover, a phone list line, a card),
 * so its own width is the room. Calm metrics yield first and a toned one is never dropped (`fitMachineSummaryMetrics`);
 * before the first measurement every chosen metric shows. At least one always fits.
 */
export function machineSummaryUnderCapacity(style: MachineSummaryStyle, availableWidth: number | null, gap: number): number {
    if (availableWidth === null) return Number.POSITIVE_INFINITY;
    return Math.max(1, Math.floor((availableWidth + gap) / (UNDER_UNIT_WIDTH[style] + gap)));
}

export type MachineSummaryStripProps = Readonly<{
    availability: MachineResourceAvailability | null;
    style: MachineSummaryStyle;
    metrics: readonly MachineSummaryMetric[];
    layout: MachineSummaryStripLayout;
    /**
     * `tiles` only: the tile takes the room its host gives it, figure at the top and the line filling the rest (a Small
     * Metric widget, lab `rw` M), with no label of its own: the host's frame names the metric. Otherwise the tile keeps its card height with a short line.
     */
    fill?: boolean;
    /**
     * `readings` only: the machine's attention (a memory-pressure reason carries its swap amounts) and where each meter's
     * alert threshold stands, as a share used (CPU and disk; memory alerts on pressure, so it has none).
     */
    readingFacts?: Readonly<{ attention?: MachineResourceAttentionV1 | null; thresholds?: Partial<Readonly<Record<'cpu' | 'disk', number>>> }>;
    /** `columns` only: the list's column shape (`MachineSummaryColumnCaptions` takes the same). */
    columns?: MachineSummaryColumnsShape;
    testID?: string;
}>;

/**
 * The single owner of a machine's resource summary (MPG-20). Values, tone and lines are plan 20's: CPU is
 * percent in use, memory and disk are what is free (bars and rings fill by what is used, R9), a metric in
 * trouble takes its word or figure in tone, calm is ink. Unmeasured values show nothing, never "0"; a held
 * summary keeps full strength when stale, the freshness line beside it says so. The strip keeps its height whatever it holds, so rows never move.
 */
export const MachineSummaryStrip = React.memo(function MachineSummaryStrip(props: MachineSummaryStripProps) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const summary = props.availability?.kind === 'reporting' ? props.availability.summary : null;
    const instruments = React.useMemo(() => (summary ? buildMachineSummaryInstruments(summary) : null), [summary]);
    const [underWidth, setUnderWidth] = React.useState<number | null>(null);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const visibleWidth = readHappierVisibleLayoutWidth(event.nativeEvent.layout.width);
        if (visibleWidth === null) return;
        const width = Math.round(visibleWidth);
        setUnderWidth(current => (current === width ? current : width));
    }, []);
    if (props.metrics.length === 0) return null;
    if (props.availability?.kind === 'monitoring_off') {
        return <Text testID={props.testID} numberOfLines={1} style={styles.label}>{t('machineVitals.monitoring.modes.off')}</Text>;
    }
    if (props.layout === 'fact') return <MachineMemoryFact instruments={instruments} metric={props.metrics[0] === 'disk' ? 'disk' : 'memory'} testID={props.testID} />;
    if (props.layout === 'columns' || props.layout === 'labelled-columns' || props.layout === 'readings') {
        return <MachineSummaryColumns instruments={instruments} metrics={props.metrics} summary={summary} shape={props.columns}
            labelled={props.layout === 'labelled-columns'} readings={props.layout === 'readings'} style={props.style}
            readingFacts={props.readingFacts} testID={props.testID} />;
    }
    // Held in a const so the narrowing reaches the instruments drawn below.
    const layout = props.layout;
    // Only what the machine measured is drawn; an unknown fact leaves no dash or empty track. The row itself stays
    // (empty while nothing is held) so it keeps its height and its live demand can measure where it stands.
    const measured = selectMeasuredMachineSummaryMetrics(props.metrics, instruments);
    const shown = props.layout === 'inline' && props.style === 'numbers'
        ? fitMachineSummaryMetrics(measured, instruments, INLINE_NUMBERS_CAPACITY)
        : props.layout === 'under'
            ? fitMachineSummaryMetrics(measured, instruments, machineSummaryUnderCapacity(props.style, underWidth, theme.space.s12))
            : measured;
    const accessibilityLabel = describeMachineSummary(instruments, shown);
    return (
        <View
            testID={props.testID}
            accessible={shown.length > 0}
            accessibilityLabel={accessibilityLabel}
            onLayout={props.layout === 'under' ? onLayout : undefined}
            style={[props.layout === 'tiles' ? styles.tiles : styles.row, props.layout === 'tiles' && props.fill ? styles.tilesFill : null, props.layout === 'inline' ? styles.inlineRow : null,
                props.layout === 'under' ? styles.underRow : null]}
        >
            {shown.map(metric => (
                <MachineSummaryInstrumentView
                    key={metric}
                    metric={metric}
                    instrument={instruments?.[metric] ?? null}
                    style={props.style}
                    layout={layout}
                    fill={props.fill === true}
                    // One caption names the instruments; labels return only where one or four metrics show (MPG-20).
                    labelled={(props.layout === 'tiles' && props.fill !== true) || ((props.layout === 'under' || props.layout === 'preview') && (shown.length === 1 || shown.length === 4))}
                    color={theme.colors.text.secondary}
                />
            ))}
        </View>
    );
});

/** "CPU 12 % in use, memory 71 GB free, disk 412 GB free": every shown metric, exact (MPG-31). */
export function describeMachineSummary(
    instruments: Readonly<Record<MachineSummaryMetric, MachineSummaryInstrument>> | null,
    metrics: readonly MachineSummaryMetric[],
): string {
    if (!instruments) return metrics.map(metric => t(METRIC_TITLE_KEYS[metric])).join(', ');
    return metrics.map(metric => instruments[metric].exact ?? t('machineSummary.unmeasured', { metric: t(METRIC_TITLE_KEYS[metric]) })).join(', ');
}

const METRIC_TITLE_KEYS = {
    cpu: 'machineSummary.metrics.cpu',
    memory: 'machineSummary.metrics.memory',
    disk: 'machineSummary.metrics.disk',
    network: 'machineSummary.metrics.network',
} as const satisfies Record<MachineSummaryMetric, string>;

export function machineSummaryMetricTitle(metric: MachineSummaryMetric): string {
    return t(METRIC_TITLE_KEYS[metric]);
}

const MachineSummaryInstrumentView = React.memo(function MachineSummaryInstrumentView(props: Readonly<{
    metric: MachineSummaryMetric;
    instrument: MachineSummaryInstrument | null;
    style: MachineSummaryStyle;
    layout: InstrumentLayout;
    fill: boolean;
    labelled: boolean;
    color: string;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { instrument, layout } = props;
    // The rail row's instruments stand without figures or names, so a tone there would be colour with no word (DESIGN-2-1114
    // #17): they stay calm ink and the row says the trouble in its own word beside them.
    const tone = layout === 'inline' ? 'calm' : instrument?.tone ?? 'calm';
    const toneColor = resolveMachineResourceToneColor(tone, theme.colors);
    // A filling line is the Metric chart's own ink: the signature accent while calm, the tone otherwise.
    const inkColor = tone === 'calm' ? (layout === 'tiles' && props.fill ? usageSignatureAccent(theme) : props.color) : toneColor;
    const showFigure = (layout !== 'inline' || props.style === 'numbers') && (props.style !== 'rings' || layout === 'tiles' || layout === 'cells');
    const figure = instrument?.figure ?? null;
    if (layout === 'tiles' && props.style === 'rings' && props.metric !== 'network') {
        const ring = (
            <View style={styles.ringFigure}>
                <CapacityRing ratio={instrument?.used ?? 0} color={inkColor} trackColor={theme.colors.border.default}
                    size={RING_FIGURE_SIZE} strokeWidth={RING_FIGURE_STROKE} />
                <MachineSummaryRingValue metric={props.metric} figure={figure} color={toneColor} />
                <Text numberOfLines={1} style={styles.label}>{machineSummaryMetricTitle(props.metric)}</Text>
            </View>
        );
        // The tooltip's host takes the ring's column, so the rings spread over the card (loading and loaded alike).
        return instrument?.exact ? <Tooltip label={instrument.exact} style={styles.ringTile}>{ring}</Tooltip> : ring;
    }
    const drawn = renderInstrument({ ...props, inkColor, trackColor: theme.colors.border.subtle });
    const filling = layout === 'tiles' && props.fill;
    const body = (
        <View style={layout === 'tiles' ? [styles.tile, filling ? styles.tileFill : null] : styles.instrument}>
            {props.labelled ? <Text numberOfLines={1} style={styles.label}>{machineSummaryMetricTitle(props.metric)}</Text> : null}
            {layout === 'tiles' ? (
                <>
                    <Text numberOfLines={1} style={[filling ? styles.tileFigureLarge : styles.tileFigure, { color: toneColor }]}>{figure ?? ' '}</Text>
                    {/* The frame names the metric, so the line says what the figure is: "memory free", "download", the window. */}
                    {filling ? <Text numberOfLines={1} style={styles.tileCaption}>{fillCaption(props.metric, props.style, instrument)}</Text> : null}
                    <View style={filling ? styles.tileInstrumentFill : styles.tileInstrument}>{drawn}</View>
                </>
            ) : (
                <>
                    {drawn}
                    {showFigure ? (
                        <Text numberOfLines={1} style={[styles.figure, layout === 'under' || layout === 'preview' ? styles.figureSlot : null, { color: toneColor }]}>
                            {figure ?? ' '}
                        </Text>
                    ) : null}
                </>
            )}
        </View>
    );
    // The exact reading on hover and keyboard focus (R9); the strip's own name already says it to screen readers.
    // A tile's tooltip host takes the tile's share of the strip, so the tiles spread over their card.
    // The host is the same element whether or not this sample carries an exact reading (an empty label shows no
    // tooltip): swapping it in and out around the body would remount the line on every sample that drops one.
    return layout !== 'preview' ? <Tooltip label={instrument?.exact ?? ''} style={layout === 'tiles' ? styles.ringTile : undefined}>{body}</Tooltip> : body;
});

/**
 * "71 GB free" under a ring: the number at the figure's weight, its unit quieter beside it. A percentage stands
 * alone; an unmeasured value keeps its line, empty.
 */
function MachineSummaryRingValue(props: Readonly<{ metric: MachineSummaryMetric; figure: string | null; color: string }>) {
    const styles = stylesheet;
    const match = props.figure ? /^([\d.,]+)\s+(\S+)$/u.exec(props.figure) : null;
    const free = props.metric === 'memory' || props.metric === 'disk';
    return (
        <View style={styles.ringValue}>
            <Text numberOfLines={1} style={[styles.ringNumber, { color: props.color }]}>{match ? match[1] : props.figure ?? ' '}</Text>
            {match ? (
                <Text numberOfLines={1} style={styles.ringUnit}>
                    {free ? t('machines.widgets.body.vitals.unitFree', { unit: match[2]! }) : match[2]}
                </Text>
            ) : null}
        </View>
    );
}

function renderInstrument(props: Readonly<{
    metric: MachineSummaryMetric;
    instrument: MachineSummaryInstrument | null;
    style: MachineSummaryStyle;
    layout: InstrumentLayout;
    fill: boolean;
    inkColor: string;
    trackColor: string;
}>): React.ReactNode {
    const { instrument, layout, metric } = props;
    if (props.style === 'numbers') return null;
    if (props.style === 'rings' && metric !== 'network') {
        return <CapacityRing ratio={instrument?.used ?? 0} color={props.inkColor} trackColor={props.trackColor}
            size={RING_SIZE[layout]} strokeWidth={layout === 'tiles' ? 3 : 2} />;
    }
    const linear = props.style === 'bars' || metric === 'disk';
    if (linear && metric !== 'network') {
        return <MachineSummaryMeter used={instrument?.used ?? null} color={props.inkColor} trackColor={props.trackColor}
            width={layout === 'inline' ? 16 : layout === 'tiles' ? undefined : LINE_WIDTH[layout] / (props.style === 'bars' ? 1 : 2)} />;
    }
    if (layout === 'tiles' && props.fill) return <MachineSummaryFillLine line={instrument?.line ?? []} color={props.inkColor} />;
    if (layout === 'tiles') return <MachineSummaryTileLine line={instrument?.line ?? []} color={props.inkColor} />;
    return <MachineSummaryLine line={instrument?.line ?? []} color={props.inkColor}
        width={LINE_WIDTH[layout]} height={LINE_HEIGHT[layout]} />;
}

/** A level meter through the shared capacity owner: fills by used, coloured by tone. */
function MachineSummaryMeter(props: Readonly<{ used: number | null; color: string; trackColor: string; width: number | undefined; height?: number }>) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    return (
        <View style={props.width === undefined ? stylesheet.meterFill : { width: props.width }}>
            <CapacityBar theme={pluginTheme} label="" value={props.used} capacity={1} color={props.color}
                trackColor={props.trackColor} size="inline" height={props.height ?? ROW_METER_HEIGHT} showCaption={false} />
        </View>
    );
}

/** A 5-minute line through the shared chart owner, already scaled by the model (no min–max fit). */
function MachineSummaryLine(props: Readonly<{ line: readonly (number | null)[]; color: string; width: number; height: number }>) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const series = React.useMemo(() => [{ id: 'line', label: '', color: props.color,
        points: (props.line.length > 0 ? props.line : [0, 0]).map((y, index) => ({ id: String(index), x: index, y })) }], [props.color, props.line]);
    // No sample yet is not a reading of zero: the line keeps its room and draws nothing (never a flat 0 baseline).
    if (!props.line.some((y) => typeof y === 'number')) return <View style={{ width: props.width, height: props.height }} />;
    return (
        <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: props.width, height: props.height }}>
            <StackedSeriesChart theme={pluginTheme} label="" series={series} variant="line" size="inline"
                width={props.width} viewportHeight={props.height} minimumMaximum={1} strokeWidth={1.25}
                showAxis={false} showLegend={false} showGrid={false} showReadout={false} decorative />
        </View>
    );
}

/**
 * The caption's own words under a filling figure: CPU leaves its name to the frame and says its load and cores (lab `rw` M),
 * or only the window when the machine reports neither.
 */
function fillCaption(metric: MachineSummaryMetric, style: MachineSummaryStyle, instrument: MachineSummaryInstrument | null): string | null {
    return metric === 'cpu' ? instrument?.detail ?? t('machineSummary.caption.window') : describeMachineSummaryCaption([metric], style);
}

/**
 * A tile's line at its design width, narrowed to the tile it stands in: two tiles in a card split its width, and a
 * line wider than its tile ran past the card's edge.
 */
function MachineSummaryTileLine(props: Readonly<{ line: readonly (number | null)[]; color: string }>) {
    const [width, setWidth] = React.useState<number | null>(null);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const visibleWidth = readHappierVisibleLayoutWidth(event.nativeEvent.layout.width);
        if (visibleWidth === null) return;
        const next = Math.min(LINE_WIDTH.tiles, Math.floor(visibleWidth));
        setWidth(current => (current === next ? current : next));
    }, []);
    return (
        <View onLayout={onLayout} style={stylesheet.tileLine}>
            {width === null ? null : <MachineSummaryLine line={props.line} color={props.color} width={width} height={LINE_HEIGHT.tiles} />}
        </View>
    );
}

/**
 * The same line through the same chart owner, drawn at the box its tile leaves it (a measured width and height). The
 * box holds no content of its own and the ink sits over it, so the line never grows its own room. A history that has
 * not arrived leaves a gap, never a drawn zero.
 */
function MachineSummaryFillLine(props: Readonly<{ line: readonly (number | null)[]; color: string }>) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const [box, setBox] = React.useState<Readonly<{ width: number; height: number }> | null>(null);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const { width, height } = event.nativeEvent.layout;
        const visibleWidth = readHappierVisibleLayoutWidth(width);
        if (visibleWidth === null || !(height > 0)) return;
        setBox(current => (current?.width === visibleWidth && current.height === height ? current : { width: visibleWidth, height }));
    }, []);
    const series = React.useMemo(() => [{ id: 'line', label: '', color: props.color, fillOpacity: vitalsAreaWash(theme.dark),
        points: props.line.map((y, index) => ({ id: String(index), x: index, y })) }], [props.color, props.line, theme.dark]);
    const drawn = box !== null && props.line.some((y) => typeof y === 'number');
    return (
        <View onLayout={onLayout} style={stylesheet.fillLine}>
            {drawn ? (
                <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[stylesheet.fillInk, { width: box.width, height: box.height }]}>
                    <StackedSeriesChart theme={pluginTheme} label="" series={series} variant="area" size="inline"
                        width={box.width} viewportHeight={box.height} minimumMaximum={1} strokeWidth={1.25}
                        showAxis={false} showLegend={false} showGrid={false} showReadout={false} decorative />
                </View>
            ) : null}
        </View>
    );
}

/** The figure a column or reading shows: CPU as it is, memory and disk as the share in use ("62% used"). */
function usedFigure(metric: MachineSummaryMetric, instrument: MachineSummaryInstrument | null, withWord: boolean): string | null {
    if (!instrument) return null;
    if (metric === 'cpu' || metric === 'network' || instrument.used === null) return instrument.figure;
    const percent = Math.round(instrument.used * 100);
    return withWord ? t('machineSummary.percentUsed', { percent }) : `${percent}%`;
}

/** What a reading says under its meter: CPU its cores; memory its swap while under pressure, else what is free; disk what is free. */
function readingDetail(metric: MachineSummaryMetric, summary: MachineResourceSummaryV1 | null, attention: MachineResourceAttentionV1 | null | undefined): string | null {
    if (metric === 'memory') {
        const pressure = attention?.reasons.find(reason => reason.kind === 'memory_pressure');
        if (pressure?.kind === 'memory_pressure' && pressure.swapUsedBytes !== undefined && pressure.swapTotalBytes !== undefined && pressure.swapTotalBytes > 0) {
            // The unit is said once when both amounts share it ("swap 2.6 of 4 GiB"), so the line fits under its meter.
            const used = formatAppDataBytesParts(pressure.swapUsedBytes, { kind: 'memory' });
            const total = formatAppDataBytesParts(pressure.swapTotalBytes, { kind: 'memory' });
            return t('machineSummary.swapOf', { used: used.unit === total.unit ? used.value : formatAppDataBytes(pressure.swapUsedBytes, { kind: 'memory' }),
                total: formatAppDataBytes(pressure.swapTotalBytes, { kind: 'memory' }) });
        }
    }
    if (!summary) return null;
    if (metric === 'cpu') {
        const host = summary.cpu.logicalCores === undefined ? null : { logicalCores: summary.cpu.logicalCores,
            ...(summary.cpu.effectiveCores !== undefined ? { effectiveCores: summary.cpu.effectiveCores } : {}) };
        const count = host ? resolveMachineCoreCount(host) : null;
        return count === null ? null : t('machineVitals.cpu.cores', { count });
    }
    const available = metric === 'memory' ? summary.memory.availableBytes : metric === 'disk' ? summary.disk.availableBytes : null;
    return available === null ? null
        : t('machineSummary.memoryFreeFact', { free: formatAppDataBytes(available, { kind: metric === 'disk' ? 'storage' : 'memory' }) });
}

/**
 * The aligned columns of a popover row, or the named readings of a machine that needs you: one cell per metric, its
 * figure over its meter. A metric in trouble takes the attention tone (memory under pressure says its level word in a
 * reading); calm is ink. An unmeasured metric keeps its cell, empty, so every row's columns stay aligned.
 */
const MachineSummaryColumns = React.memo(function MachineSummaryColumns(props: Readonly<{
    instruments: Readonly<Record<MachineSummaryMetric, MachineSummaryInstrument>> | null;
    metrics: readonly MachineSummaryMetric[];
    summary: MachineResourceSummaryV1 | null;
    labelled: boolean;
    readings: boolean;
    style: MachineSummaryStyle;
    readingFacts?: MachineSummaryStripProps['readingFacts'];
    shape?: MachineSummaryColumnsShape;
    testID?: string;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const columnMetrics = props.readings ? props.metrics.filter(metric => metric !== 'network') : props.metrics;
    const shown = props.labelled ? selectMeasuredMachineSummaryMetrics(columnMetrics, props.instruments) : columnMetrics;
    if (props.labelled && shown.length === 0) return null;
    const sized = props.shape?.cells === 'size';
    const diskFree = props.shape?.disk === 'free';
    const thresholds = props.readingFacts?.thresholds;
    return (
        <View testID={props.testID} accessible accessibilityLabel={describeMachineSummary(props.instruments, shown)}
            style={[props.readings ? styles.readings : styles.columns,
                sized && !props.readings ? styles.sizeColumns : null, props.labelled ? styles.labelledColumns : null]}>
            {columnMetrics.map(metric => {
                if (props.labelled && !shown.includes(metric)) return <View key={metric} style={styles.labelledColumn} />;
                const instrument = props.instruments?.[metric] ?? null;
                const tone = instrument?.tone ?? 'calm';
                const toneColor = resolveMachineResourceToneColor(tone, theme.colors);
                const meterColor = tone === 'calm' ? theme.colors.text.secondary : toneColor;
                const pressureWord = metric === 'memory' && tone !== 'calm' && props.summary
                    ? props.summary.memory.pressure === 'critical' ? t('machineVitals.memory.levels.critical')
                        : props.summary.memory.pressure === 'elevated' ? t('machineVitals.memory.levels.elevated') : null
                    : null;
                const figure = props.readings ? pressureWord ?? usedFigure(metric, instrument, metric !== 'cpu') : metric === 'disk' && diskFree ? instrument?.figure ?? null : usedFigure(metric, instrument, false);
                const meter = <MachineSummaryMeter used={instrument?.used ?? null} color={meterColor} trackColor={theme.colors.border.subtle}
                    width={props.readings ? undefined : sized ? SIZE_COLUMN_WIDTH : COLUMN_METER_WIDTH} height={props.readings ? READING_METER_HEIGHT : ROW_METER_HEIGHT} />;
                if (!props.readings) {
                    const wide = usesWideSummaryColumn(metric, props.shape);
                    const chart = metric === 'network' && props.style !== 'numbers'
                        ? <MachineSummaryLine line={instrument?.line ?? []} color={meterColor} width={SIZE_COLUMN_WIDTH} height={LINE_HEIGHT.under} />
                        : null;
                    return (
                        <Tooltip key={metric} label={instrument?.exact ?? ''} style={props.labelled ? styles.labelledColumn : undefined}>
                            <View style={[styles.column, props.labelled ? styles.labelledColumnContent : wide ? styles.sizeColumn : null]}>
                                {props.labelled ? <Text style={[styles.label, styles.labelledCaption]}>{machineSummaryMetricTitle(metric)}</Text> : null}
                                <Text numberOfLines={1} style={[styles.columnFigure, { color: toneColor }]}>{figure ?? ' '}</Text>
                                {chart ?? (instrument?.used == null ? <View style={[styles.columnMeterSlot, wide ? styles.sizeColumn : null]} /> : meter)}
                            </View>
                        </Tooltip>
                    );
                }
                const detail = readingDetail(metric, props.summary, props.readingFacts?.attention);
                const mark = metric === 'cpu' || metric === 'disk' ? thresholds?.[metric] : undefined;
                return (
                    <View key={metric} style={styles.reading}>
                        <Text numberOfLines={1} style={styles.readingName}>{machineSummaryMetricTitle(metric)}</Text>
                        <Text numberOfLines={1} style={[styles.readingFigure, { color: toneColor }]}>{figure ?? ' '}</Text>
                        <View style={styles.readingMeter}>
                            {meter}
                            {/* Where this metric's alert fires, as a share used. */}
                            {mark !== undefined ? <View testID={`${props.testID ?? 'machine-summary'}.${metric}.threshold`} pointerEvents="none"
                                style={[styles.readingThreshold, { left: `${Math.round(mark * 1000) / 10}%`, backgroundColor: theme.colors.text.tertiary }]} /> : null}
                        </View>
                        <Text numberOfLines={1} style={styles.readingDetail}>{detail ?? ' '}</Text>
                    </View>
                );
            })}
        </View>
    );
});

/** The column names over the rows' `columns` ("CPU · Memory · Disk"), in the same cells, so each name stands on its column. */
export const MachineSummaryColumnCaptions = React.memo(function MachineSummaryColumnCaptions(props: Readonly<{
    metrics: readonly MachineSummaryMetric[];
    shape?: MachineSummaryColumnsShape;
}>) {
    const styles = stylesheet;
    const sized = props.shape?.cells === 'size';
    if (props.metrics.length === 0) return null;
    return (
        <View style={[styles.columns, sized ? styles.sizeColumns : null]} testID="machines.summary.column-captions">
            {props.metrics.map(metric => (
                <View key={metric} style={[styles.columnCaptionCell,
                    usesWideSummaryColumn(metric, props.shape) ? styles.sizeCaptionCell : null]}>
                    <Text numberOfLines={1} style={styles.columnCaption}>
                        {metric === 'disk' && props.shape?.disk === 'free' ? t('machineSummary.diskFree') : machineSummaryMetricTitle(metric)}
                    </Text>
                </View>
            ))}
        </View>
    );
});

/** A group of live columns has captions once one of its rows can show a selected reading. */
export const MachineReportingColumnCaptions = React.memo(function MachineReportingColumnCaptions(props: Readonly<{
    machines: readonly MachineResourceKey[];
    metrics: readonly MachineSummaryMetric[];
}>) {
    const { machines, metrics } = props;
    const matches = React.useCallback((summary: MachineResourceSummaryV1) => hasMachineSummaryColumnReading(summary, metrics), [metrics]);
    const hasReadings = useAnyMachineResourceSummary(machines, matches);
    return hasReadings ? <MachineSummaryColumnCaptions metrics={metrics} /> : null;
});

/**
 * "19 GB free" in meta ink (MPG-35), or the disk's "118 GB free" (a phone picker row's one fact). Memory pressure
 * reads as a sentence, never a bare level word: tight memory stays quiet ink, and only memory that is short speaks, in
 * the attention tone (healthy is quiet; amber needs you). A disk past its threshold keeps its figure, in its tone.
 */
const MachineMemoryFact = React.memo(function MachineMemoryFact(props: Readonly<{
    instruments: Readonly<Record<MachineSummaryMetric, MachineSummaryInstrument>> | null;
    metric: 'memory' | 'disk';
    testID?: string;
}>) {
    const { theme } = useUnistyles();
    const memory = props.instruments?.[props.metric] ?? null;
    if (!memory?.figure) return null;
    const label = memory.tone === 'calm' || props.metric === 'disk' ? t('machineSummary.memoryFreeFact', { free: memory.figure })
        : memory.tone === 'crit' ? t('machineAttention.words.memoryCritical') : t('machineAttention.words.memoryElevated');
    const color = props.metric === 'disk' ? resolveMachineResourceToneColor(memory.tone, theme.colors)
        : memory.tone === 'crit' ? theme.colors.state.attention.textForeground : theme.colors.text.secondary;
    const body = (
        <Text testID={props.testID} numberOfLines={1} accessible accessibilityLabel={memory.exact ?? undefined}
            style={[stylesheet.fact, { color }]}>
            {label}
        </Text>
    );
    return memory.exact ? <Tooltip label={memory.exact}>{body}</Tooltip> : body;
});

const SIZE_GLYPHS = { cpu: 'cpu', memory: 'memory', disk: 'hard-drives' } as const;

/** One size cell's figure: "8 vCPU", "32 GB", or null when the machine never said. */
function sizeFigure(metric: 'cpu' | 'memory' | 'disk', size: MachineSizeFacts | null): string | null {
    if (metric === 'cpu') return size?.cpuCores ? t('machineSummary.sizeCpu', { count: Math.round(size.cpuCores) }) : null;
    const bytes = metric === 'memory' ? size?.memoryBytes : size?.diskBytes;
    return bytes ? formatAppDataBytes(bytes, { kind: metric === 'disk' ? 'storage' : 'memory' }) : null;
}

/**
 * The same columns as a reporting row's, for a machine that is not reporting (asleep, offline) or a preset: what it
 * has, each figure after its glyph, in the list's `size` cells (machine-pick-1204 p-cols). An unknown size says "—",
 * never a guess; a preset, whose provider may not declare it, leaves it out and keeps the column. Disk is the whole disk here (what a machine that wakes up has), never a stale free reading.
 */
export const MachineSizeColumns = React.memo(function MachineSizeColumns(props: Readonly<{
    size: MachineSizeFacts | null;
    metrics: readonly MachineSummaryMetric[];
    omitUnknown?: boolean;
    testID?: string;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const shown = props.metrics.filter((metric): metric is 'cpu' | 'memory' | 'disk' => metric !== 'network');
    const figures = shown.map(metric => [metric, sizeFigure(metric, props.size)] as const);
    const told = props.omitUnknown ? figures.filter(([, figure]) => figure !== null) : figures;
    const label = told.map(([metric, figure]) => `${machineSummaryMetricTitle(metric)} ${figure ?? t('machineSummary.sizeUnknown')}`).join(', ');
    return (
        <View testID={props.testID} accessible={told.length > 0} accessibilityLabel={label || undefined} style={[styles.columns, styles.sizeColumns]}>
            {figures.map(([metric, figure]) => props.omitUnknown && figure === null
                ? <View key={metric} style={[styles.sizeCell, styles.sizeColumn]} /> : (
                <View key={metric} style={[styles.sizeCell, styles.sizeColumn]}>
                    <Icon name={SIZE_GLYPHS[metric]} size={SIZE_GLYPH} color={theme.colors.text.tertiary} />
                    <Text numberOfLines={1} style={[styles.sizeFigure, figure === null ? styles.sizeUnknown : null]}>{figure ?? '—'}</Text>
                </View>
            ))}
        </View>
    );
});

/** A phone row's one fact for a machine that is not reporting, or a preset: "8 vCPU · 32 GB" (machine-pick-1204, 390). */
export const MachineSizeFact = React.memo(function MachineSizeFact(props: Readonly<{ size: MachineSizeFacts | null; testID?: string }>) {
    const facts = [sizeFigure('cpu', props.size), sizeFigure('memory', props.size)].filter((fact): fact is string => fact !== null);
    if (facts.length === 0) return null;
    return <Text testID={props.testID} numberOfLines={1} style={[stylesheet.fact, stylesheet.sizeFact]}>{facts.join(' · ')}</Text>;
});

const stylesheet = StyleSheet.create((theme) => ({
    sizeColumns: {
        gap: theme.space.s10,
    },
    sizeColumn: {
        width: SIZE_COLUMN_WIDTH,
    },
    sizeCaptionCell: {
        width: SIZE_COLUMN_WIDTH + theme.space.s4,
    },
    sizeCell: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: theme.space.s4,
    },
    sizeFigure: {
        ...Typography.variant('meta'),
        ...Typography.tabular(),
        color: theme.colors.text.secondary,
        // A long size ("53.7 GB") takes a little of the gap on its left rather than an ellipsis.
        flexShrink: 0,
    },
    sizeFact: {
        ...Typography.tabular(),
        color: theme.colors.text.tertiary,
    },
    sizeUnknown: {
        color: theme.colors.text.tertiary,
    },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s12,
        minHeight: 16,
    },
    inlineRow: {
        gap: theme.space.s6,
    },
    // Fills the block under the name, so its own measured width is the room the instruments have.
    underRow: {
        alignSelf: 'stretch',
        minWidth: 0,
    },
    // Tiles share their host card's body width: the first figure starts on the card's text edge, and the tiles keep
    // their spacing between each other rather than an inset of their own on both sides.
    tiles: {
        flexDirection: 'row',
        alignItems: 'stretch',
        alignSelf: 'stretch',
        gap: theme.space.s16,
    },
    tilesFill: {
        flexGrow: 1,
    },
    // The columns keep their width beside a long name: the name shortens first.
    columns: {
        flexDirection: 'row',
        alignItems: 'center',
        flexShrink: 0,
        gap: theme.space.s8,
    },
    column: {
        width: COLUMN_WIDTH,
        alignItems: 'flex-end',
        gap: theme.space.s4,
    },
    labelledColumns: {
        alignSelf: 'stretch',
        alignItems: 'stretch',
    },
    labelledColumn: {
        flex: 1,
        minWidth: 0,
        justifyContent: 'flex-end',
    },
    labelledColumnContent: {
        width: '100%',
    },
    labelledCaption: {
        alignSelf: 'stretch',
        textAlign: 'right',
    },
    columnFigure: {
        ...Typography.variant('meta'),
        ...Typography.tabular(),
        textAlign: 'right',
    },
    columnMeterSlot: {
        width: COLUMN_METER_WIDTH,
        height: ROW_METER_HEIGHT,
    },
    // A caption cell borrows a few pixels of the gap on its left, so a name a hair wider than its column ("Memory")
    // still ends on the column's right edge, never clipped.
    columnCaptionCell: {
        width: COLUMN_WIDTH + theme.space.s4,
        marginLeft: -theme.space.s4,
        alignItems: 'flex-end',
    },
    columnCaption: {
        ...Typography.variant('meta'),
        flexShrink: 0,
        color: theme.colors.text.tertiary,
        textAlign: 'right',
    },
    readings: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s14,
    },
    reading: {
        flex: 1,
        minWidth: 0,
        gap: theme.space.s4,
    },
    readingMeter: {
        position: 'relative',
    },
    // A hair taller than the meter, so the line reads as a mark across it.
    readingThreshold: {
        position: 'absolute',
        top: -theme.space.s2,
        bottom: -theme.space.s2,
        width: StyleSheet.hairlineWidth,
    },
    readingName: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    readingFigure: {
        ...Typography.variant('label'),
        ...Typography.tabular(),
    },
    readingDetail: {
        ...Typography.variant('meta'),
        ...Typography.tabular(),
        color: theme.colors.text.tertiary,
    },
    instrument: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
    },
    tile: {
        flex: 1,
        minWidth: 0,
        gap: theme.space.s4,
        paddingVertical: theme.space.s12,
    },
    tileInstrument: {
        height: 24,
        justifyContent: 'center',
    },
    tileFill: {
        paddingHorizontal: 0,
        paddingVertical: 0,
    },
    tileInstrumentFill: {
        flexGrow: 1,
        minHeight: 32,
        marginTop: theme.space.s8,
    },
    tileLine: {
        alignSelf: 'stretch',
        height: LINE_HEIGHT.tiles,
        justifyContent: 'center',
    },
    fillLine: {
        flexGrow: 1,
        minHeight: 32,
        alignSelf: 'stretch',
    },
    fillInk: {
        position: 'absolute',
        top: 0,
        left: 0,
    },
    ringTile: {
        flex: 1,
        minWidth: 0,
    },
    ringFigure: {
        flex: 1,
        minWidth: 0,
        alignItems: 'center',
        // Neighbouring columns never touch: "46.6 GB free" ends before the next ring's "770 GB free" starts.
        paddingHorizontal: theme.space.s4,
        paddingVertical: theme.space.s4,
    },
    ringValue: {
        flexDirection: 'row',
        // A column too narrow for "27.5 GB free" puts the unit under its number rather than into the next ring's.
        flexWrap: 'wrap',
        justifyContent: 'center',
        alignItems: 'baseline',
        columnGap: theme.space.s4,
        marginTop: theme.space.s8,
        maxWidth: '100%',
    },
    ringNumber: {
        ...Typography.variant('label', 'semiBold'),
        ...Typography.default('semiBold'),
        ...Typography.tabular(),
    },
    ringUnit: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        flexShrink: 1,
    },
    meterFill: {
        alignSelf: 'stretch',
    },
    label: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    figure: {
        ...Typography.variant('meta'),
        ...Typography.tabular(),
    },
    figureSlot: {
        minWidth: 44,
    },
    tileFigure: {
        ...Typography.variant('label', 'semiBold'),
        ...Typography.tabular(),
    },
    tileFigureLarge: {
        ...Typography.variant('title', 'semiBold'),
        ...Typography.tabular(),
    },
    tileCaption: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
    },
    fact: {
        ...Typography.variant('meta'),
    },
}));
