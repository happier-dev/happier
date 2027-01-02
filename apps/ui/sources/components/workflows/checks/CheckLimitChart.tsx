import * as React from 'react';
import { View, type AccessibilityActionEvent, type GestureResponderEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { WorkflowMetricNoticeCurveV1 } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { isHappierFocusVisible, StackedSeriesChart, type HappierSeries, type StackedSeriesChartProps } from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { webSliderInput } from '@/components/ui/forms/webSliderInput';
import { stepSliderValue } from '@/components/ui/forms/sliderValues';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { formatCheckNumber, formatCheckPeriod, readCheckPeriodMoment } from './checkFormat';
import { checkDomain, checkLimitStep, isSecondLimitFurther, roundToStep, type CheckDays, type CheckPreview, type CheckSide } from './viewCheck';

type Plot = Parameters<NonNullable<StackedSeriesChartProps['renderPlotOverlay']>>[0];

/** The window's chart (agents-at-work lab, story 9); the plot itself is 8 px lower. */
export const CHECK_PLOT_HEIGHT_PX = 123;
export const CHECK_PLOT_HEIGHT_PHONE_PX = 132;
/** The limit's line and its wash run on after the last period, to where its tag stands. */
const TAG_ROOM_PX = 58;
const GUTTER_CHARACTER_PX = 7;
const TAG_HEIGHT_PX = 24;
/** One that told; one that is past the limit but not enough yet; one with too little behind it. */
const RING_PX = { told: 12, waiting: 8, uncounted: 7 } as const;

/**
 * The number with its limit: a line that can be pulled up and down, the side it tells about in a light wash, a ring at
 * every period it would have told about and a small one where it would still wait. A second limit has a line of its own.
 */
export const CheckLimitChart = React.memo(function CheckLimitChart(props: Readonly<{
    testID: string;
    name: string;
    preview: CheckPreview;
    side: CheckSide;
    limit: number | null;
    secondLimit: number | null;
    days: CheckDays;
    daily: boolean;
    phone: boolean;
    onLimitChange: (limit: number) => void;
    onSecondLimitChange: (limit: number) => void;
}>) {
    const { theme } = useUnistyles();
    const chartTheme = usePluginUiTheme(theme);
    const { name, preview, side, limit, secondLimit, days, daily, onLimitChange, onSecondLimitChange } = props;
    const shown = React.useMemo(() => {
        const { series, previewRange: { from } } = preview;
        const all = [...series.periods.map(({ period, value }) => ({ period, value: value as number | null })),
            // A period the View has no number for is a gap in the line, never a zero.
            ...(series.missingPeriods ?? []).map(period => ({ period, value: null }))]
            .filter(({ period }) => period.to > from).sort((a, b) => a.period.from - b.period.from);
        // It begins where the numbers do: a View younger than the look back would otherwise open on empty room.
        const points = all.slice(Math.max(0, all.findIndex(({ value }) => value !== null)));
        return { points, ats: points.map(({ period }) => readCheckPeriodMoment(period, daily)),
            periods: series.periods.filter(({ period }) => period.to > from) };
    }, [preview, daily]);
    // While the line is pulled the scale holds still under it, also where the pull brings a far limit back into the numbers.
    const [held, setHeld] = React.useState<ReturnType<typeof checkDomain> | null>(null);
    const fitted = React.useMemo(() => checkDomain(shown.periods, limit, secondLimit), [shown.periods, limit, secondLimit]);
    const domain = held ?? fitted;
    const step = checkLimitStep(domain.min, domain.max);
    const series = React.useMemo<readonly HappierSeries[]>(() => [{ id: 'value', label: name, fillOpacity: 0.06, color: theme.colors.text.primary,
        points: shown.points.map(({ period, value }, index) => ({ id: String(period.from), x: shown.ats[index]!, y: value })) }], [shown, name, theme.colors.text.primary]);
    const axisTicks = React.useMemo(() => {
        const spanDays = shown.ats.length === 0 ? 0 : Math.floor((shown.ats.at(-1)! - shown.ats[0]!) / 86_400_000);
        // Hours within a day are told apart by their time, longer ones by their day, each day named once.
        const kind = daily || spanDays > 0 ? 'tick' : 'hourTick';
        const count = Math.min(props.phone ? 3 : 4, shown.ats.length, kind === 'tick' && !daily ? spanDays + 1 : Infinity);
        return Array.from({ length: count }, (_, index) => {
            const bucket = count === 1 ? 0 : Math.round(index * (shown.ats.length - 1) / (count - 1));
            return { bucket, label: formatCheckPeriod(shown.ats[bucket]!, daily, kind) };
        });
    }, [shown.ats, props.phone, daily]);
    const height = props.phone ? CHECK_PLOT_HEIGHT_PHONE_PX : CHECK_PLOT_HEIGHT_PX;
    const scaleTicks = React.useMemo(() => domain.ticks.map(value => ({ value, label: formatCheckNumber(value) })), [domain]);
    const gutter = 12 + GUTTER_CHARACTER_PX * Math.max(...scaleTicks.map(({ label }) => label.length));
    const rings = React.useMemo(() => new Map((['uncounted', 'waiting', 'told'] as const)
        .flatMap(kind => days[kind].map(({ period, value }) => [String(period.from), { kind, value }] as const))), [days]);
    const renderOverlay = React.useCallback((plot: Plot) => limit === null ? null : <LimitOverlay
        testID={props.testID} plot={plot} side={side} limit={limit} secondLimit={secondLimit} step={step} rings={rings}
        onPull={pulling => setHeld(pulling ? domain : null)} onLimitChange={onLimitChange} onSecondLimitChange={onSecondLimitChange} />,
    [props.testID, limit, secondLimit, side, step, rings, domain, onLimitChange, onSecondLimitChange]);

    return <StackedSeriesChart theme={chartTheme} variant="area" size="full" testID={`${props.testID}.chart`}
        label={limit === null ? name : t('viewChecks.chart', { name, side, limit: formatCheckNumber(limit) })}
        series={series} domain={domain} scaleTicks={scaleTicks} axisTicks={axisTicks}
        viewportHeight={height}
        showLegend={false} showReadout={false} showGrid scaleSide="leading" scaleGutter={gutter} plotEndRoom={TAG_ROOM_PX}
        valueFormatter={formatCheckNumber} formattedReadings
        coordinateFormatter={at => formatCheckPeriod(at, daily, 'day')}
        renderPlotOverlay={renderOverlay} />;
});

/** How many periods lead up to the one a notice tells about. */
const MESSAGE_PERIODS = 12;
const MESSAGE_PLOT_HEIGHT_PX = 52;
const MESSAGE_POINT_PX = 9;
const NO_TICKS: NonNullable<StackedSeriesChartProps['scaleTicks']> = [];

/** The small line of a notice: the numbers up to the one it tells about, its limit, and that number marked. */
export const CheckMessageCurve = React.memo(function CheckMessageCurve(props: Readonly<{ testID: string; name: string }> & (
    | Readonly<{ preview: CheckPreview; limit: number; at: number; curve?: never }>
    | Readonly<{ curve: WorkflowMetricNoticeCurveV1; preview?: never; limit?: never; at?: never }>
)) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const chartTheme = usePluginUiTheme(theme);
    const { testID, name, preview, at, curve } = props;
    const limit = props.limit ?? curve?.limit?.value ?? null;
    const periods = React.useMemo(() => {
        if (curve) return curve.points.slice(0, curve.pointIndex + 1)
            .map(({ periodStart, periodEnd, value }) => ({ period: { from: periodStart, to: periodEnd }, value }));
        return preview.series.periods.filter(({ period }) => period.from <= at)
            .sort((a, b) => a.period.from - b.period.from).slice(-MESSAGE_PERIODS);
    }, [preview, at, curve]);
    const domain = React.useMemo(() => checkDomain(periods, limit), [periods, limit]);
    const series = React.useMemo<readonly HappierSeries[]>(() => [{ id: 'value', label: name, color: theme.colors.text.primary,
        points: periods.map(({ period, value }) => ({ id: String(period.from), x: period.from, y: value })) }], [periods, name, theme.colors.text.primary]);
    const last = periods.at(-1);
    if (periods.length < 2 || !last) return null;
    const ink = theme.colors.state.warning.textForeground;
    return <StackedSeriesChart theme={chartTheme} variant="line" size="tile" decorative label={name} testID={testID} series={series} domain={domain}
        viewportHeight={MESSAGE_PLOT_HEIGHT_PX} plotInset={MESSAGE_POINT_PX / 2 + 1} showAxis={false} showLegend={false} showReadout={false}
        showGrid scaleTicks={NO_TICKS} scaleGutter={0}
        renderPlotOverlay={plot => <View pointerEvents="none" style={styles.fill}>
            {limit === null ? null : <View style={[styles.line, { width: plot.width, top: plot.scale.yAt(limit) - 1, borderTopColor: ink }]} />}
            <View testID={`${testID}.point`} style={[styles.ring, { width: MESSAGE_POINT_PX, height: MESSAGE_POINT_PX, borderRadius: MESSAGE_POINT_PX / 2,
                left: plot.centers.at(-1)! - MESSAGE_POINT_PX / 2, top: plot.scale.yAt(last.value) - MESSAGE_POINT_PX / 2, borderColor: ink, backgroundColor: ink }]} />
        </View>} />;
});

type Ring = Readonly<{ kind: keyof typeof RING_PX; value: number }>;

function LimitOverlay(props: Readonly<{
    testID: string;
    plot: Plot;
    side: CheckSide;
    limit: number;
    secondLimit: number | null;
    step: number;
    rings: ReadonlyMap<string, Ring>;
    onPull: (pulling: boolean) => void;
    onLimitChange: (limit: number) => void;
    onSecondLimitChange: (limit: number) => void;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { plot, side, limit, secondLimit, step, onPull } = props;
    const { min, max, yAt } = plot.scale;
    const y = yAt(limit);
    const top = yAt(max);
    const bottom = yAt(min);
    const width = plot.width + TAG_ROOM_PX;
    const ink = theme.colors.state.warning.textForeground;
    const tag = { plot, step, width, onPull };
    return <View pointerEvents="box-none" style={styles.fill}>
        <View pointerEvents="none" style={[styles.wash, { width, backgroundColor: theme.colors.state.warning.background },
            side === 'below' ? { top: y, height: Math.max(0, bottom - y) } : { top, height: Math.max(0, y - top) }]} />
        <View pointerEvents="none" style={[styles.line, { width, top: y - 1, borderTopColor: ink }]} />
        {secondLimit === null ? null : <View pointerEvents="none" style={[styles.line, styles.secondLine, { width, top: yAt(secondLimit) - 1, borderTopColor: ink }]} />}
        {plot.buckets.map((bucket, index) => {
            const ring = props.rings.get(bucket.id);
            if (!ring) return null;
            const size = RING_PX[ring.kind];
            return <View key={bucket.id} pointerEvents="none" testID={`${props.testID}.${ring.kind}-${bucket.id}`}
                style={[styles.ring, { width: size, height: size, borderRadius: size / 2, left: plot.centers[index]! - size / 2, top: yAt(ring.value) - size / 2,
                    borderColor: ring.kind === 'uncounted' ? theme.colors.text.tertiary : ink, backgroundColor: theme.colors.surface.base },
                    ring.kind === 'told' ? null : styles.quietRing]} />;
        })}
        <LimitTag {...tag} testID={`${props.testID}.limit`} label={t('viewChecks.limit')} value={limit} onChange={props.onLimitChange} />
        {secondLimit === null ? null : <LimitTag {...tag} second testID={`${props.testID}.second-limit`} label={t('viewChecks.alsoWorse')} value={secondLimit}
            onChange={next => { if (isSecondLimitFurther(side, limit, next)) props.onSecondLimitChange(next); }} />}
    </View>;
}

/** The end of a limit's line, which can be pulled up and down or stepped with the arrow keys. */
function LimitTag(props: Readonly<{
    testID: string;
    label: string;
    value: number;
    second?: boolean;
    plot: Plot;
    step: number;
    width: number;
    onPull: (pulling: boolean) => void;
    onChange: (value: number) => void;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { plot, value, second, step, onPull } = props;
    const { min, max, yAt } = plot.scale;
    const [focused, setFocused] = React.useState(false);
    const start = React.useRef<Readonly<{ pageY: number; value: number }> | null>(null);
    const set = (to: number) => {
        const next = Math.min(max, Math.max(min, roundToStep(to, step)));
        if (next !== value) props.onChange(next);
    };
    const pull = (event: GestureResponderEvent) => {
        const room = yAt(min) - yAt(max);
        if (!start.current || room <= 0) return;
        set(start.current.value - (event.nativeEvent.pageY - start.current.pageY) * (max - min) / room);
    };
    const end = () => { start.current = null; onPull(false); };
    const text = formatCheckNumber(value);
    const ink = theme.colors.state.warning.textForeground;
    const words = second ? theme.colors.text.primary : theme.colors.surface.base;
    return <View testID={props.testID} accessible accessibilityRole="adjustable" accessibilityLabel={props.label}
        accessibilityValue={{ min, max, now: value, text }} aria-valuenow={value} aria-valuetext={text} aria-orientation="vertical"
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(event: AccessibilityActionEvent) => {
            const { actionName } = event.nativeEvent;
            if (actionName === 'increment' || actionName === 'decrement') set(stepSliderValue(value, min, max, step, actionName === 'increment' ? 1 : -1));
        }}
        {...webSliderInput({ min, max, step, getValue: () => value, onChange: set })}
        onFocus={event => setFocused(isHappierFocusVisible(event?.target))} onBlur={() => setFocused(false)}
        onStartShouldSetResponder={() => true} onMoveShouldSetResponder={() => true} onResponderTerminationRequest={() => false}
        onResponderGrant={event => { start.current = { pageY: event.nativeEvent.pageY, value }; onPull(true); }}
        onResponderMove={pull} onResponderRelease={end} onResponderTerminate={end}
        hitSlop={{ top: 8, bottom: 8, left: 16, right: 8 }}
        style={[styles.tag, { right: plot.width - props.width, top: yAt(value) - TAG_HEIGHT_PX / 2, backgroundColor: second ? theme.colors.surface.base : ink,
            boxShadow: `0 0 0 2.5px ${theme.colors.surface.base}, ${theme.colors.shadowLevels[2].boxShadow}` },
            second ? { borderWidth: 1.5, borderColor: ink } : null,
            focusRingStyle({ focused, color: theme.colors.border.focus })]}>
        <Text variant="meta" emphasis="semiBold" numberOfLines={1} style={[styles.tagText, { color: words }]}>{text}</Text>
        <View style={styles.grip}>{[0, 1, 2].map(line => <View key={line} style={[styles.gripLine, { backgroundColor: words }]} />)}</View>
    </View>;
}

const stylesheet = StyleSheet.create(theme => ({
    fill: { ...StyleSheet.absoluteFillObject },
    wash: { position: 'absolute', left: 0 },
    line: { position: 'absolute', left: 0, borderTopWidth: 2, borderStyle: 'dashed' },
    secondLine: { opacity: 0.75 },
    ring: { position: 'absolute', borderWidth: 2 },
    quietRing: { borderWidth: 1.5, opacity: 0.75 },
    tag: { position: 'absolute', height: TAG_HEIGHT_PX, paddingHorizontal: theme.space.s8, borderRadius: 7, flexDirection: 'row',
        alignItems: 'center', justifyContent: 'center', gap: theme.space.s4, cursor: 'ns-resize', touchAction: 'none', userSelect: 'none' } as object,
    tagText: { fontVariant: ['tabular-nums'] },
    grip: { width: 5, gap: 2, opacity: 0.6 },
    gripLine: { height: 1.5 },
}));
