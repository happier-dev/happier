import * as React from 'react';
import { View, type AccessibilityActionEvent, type GestureResponderEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { isHappierFocusVisible, StackedSeriesChart, type HappierSeries, type StackedSeriesChartProps } from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { webSliderInput } from '@/components/ui/forms/webSliderInput';
import { stepSliderValue } from '@/components/ui/forms/sliderValues';
import { Icon } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { formatCheckNumber, formatCheckPeriod } from './checkFormat';
import { checkDomain, checkLimitStep, roundToStep, type CheckPeriod, type CheckPreview, type CheckSide } from './viewCheck';

type Plot = Parameters<NonNullable<StackedSeriesChartProps['renderPlotOverlay']>>[0];

export const CHECK_PLOT_HEIGHT_PX = 168;
export const CHECK_PLOT_HEIGHT_PHONE_PX = 160;
/** The scale and the limit's tag share the room beside the plot. */
const GUTTER_PX = 60;
const GUTTER_CHARACTER_PX = 7;
const TAG_HEIGHT_PX = 26;
const RING_PX = 11;

/**
 * The number with its limit: a line that can be pulled up and down, the side it tells about in a light wash, and a ring
 * at every period it would have told about.
 */
export const CheckLimitChart = React.memo(function CheckLimitChart(props: Readonly<{
    testID: string;
    name: string;
    preview: CheckPreview;
    side: CheckSide;
    limit: number | null;
    told: readonly CheckPeriod[];
    daily: boolean;
    phone: boolean;
    onLimitChange: (limit: number) => void;
}>) {
    const { theme } = useUnistyles();
    const chartTheme = usePluginUiTheme(theme);
    const { name, preview, side, limit, told, daily, onLimitChange } = props;
    const shown = React.useMemo(() => {
        const { series, previewRange: { from } } = preview;
        const all = [...series.periods.map(({ period, value }) => ({ period, value: value as number | null })),
            // A period the View has no number for is a gap in the line, never a zero.
            ...(series.missingPeriods ?? []).map(period => ({ period, value: null }))]
            .filter(({ period }) => period.to > from).sort((a, b) => a.period.from - b.period.from);
        // It begins where the numbers do: a View younger than the look back would otherwise open on empty room.
        const points = all.slice(Math.max(0, all.findIndex(({ value }) => value !== null)));
        return { points, ats: points.map(({ period }) => period.from),
            periods: series.periods.filter(({ period }) => period.to > from) };
    }, [preview]);
    // While the line is pulled the scale holds still under it, also where the pull brings a far limit back into the numbers.
    const [held, setHeld] = React.useState<ReturnType<typeof checkDomain> | null>(null);
    const fitted = React.useMemo(() => checkDomain(shown.periods, limit), [shown.periods, limit]);
    const domain = held ?? fitted;
    const step = checkLimitStep(domain.min, domain.max);
    const series = React.useMemo<readonly HappierSeries[]>(() => [{ id: 'value', label: name, fillOpacity: 0.06, color: theme.colors.text.primary,
        points: shown.points.map(({ period, value }) => ({ id: String(period.from), x: period.from, y: value })) }], [shown.points, name, theme.colors.text.primary]);
    const axisTicks = React.useMemo(() => {
        const count = Math.min(props.phone ? 3 : 4, shown.ats.length);
        return Array.from({ length: count }, (_, index) => {
            const bucket = count === 1 ? 0 : Math.round(index * (shown.ats.length - 1) / (count - 1));
            return { bucket, label: formatCheckPeriod(shown.ats[bucket]!, daily, 'tick') };
        });
    }, [shown.ats, props.phone, daily]);
    const height = props.phone ? CHECK_PLOT_HEIGHT_PHONE_PX : CHECK_PLOT_HEIGHT_PX;
    // The limit's own tag says the value next to it, so a step it would cover keeps only its line.
    const scaleTicks = React.useMemo(() => domain.ticks.map(value => ({ value, label: limit !== null
        && Math.abs(value - limit) / (domain.max - domain.min) * height < (TAG_HEIGHT_PX + 14) / 2 ? '' : formatCheckNumber(value) })), [domain, limit, height]);
    const gutter = Math.max(GUTTER_PX, 32 + GUTTER_CHARACTER_PX * Math.max(...domain.ticks.map(value => formatCheckNumber(value).length)));
    const toldIds = React.useMemo(() => new Set(told.map(({ period }) => String(period.from))), [told]);
    const values = React.useMemo(() => new Map(told.map(({ period, value }) => [String(period.from), value])), [told]);
    const renderOverlay = React.useCallback((plot: Plot) => limit === null ? null : <LimitOverlay
        testID={props.testID} plot={plot} side={side} limit={limit} step={step} toldIds={toldIds} values={values}
        onPull={pulling => setHeld(pulling ? domain : null)} onLimitChange={onLimitChange} />,
    [props.testID, limit, side, step, toldIds, values, domain, onLimitChange]);

    return <StackedSeriesChart theme={chartTheme} variant="area" size="full" testID={`${props.testID}.chart`}
        label={limit === null ? name : t('viewChecks.chart', { name, side, limit: formatCheckNumber(limit) })}
        series={series} domain={domain} scaleTicks={scaleTicks} axisTicks={axisTicks}
        viewportHeight={height}
        showLegend={false} showReadout={false} showGrid scaleGutter={gutter}
        valueFormatter={formatCheckNumber} formattedReadings
        coordinateFormatter={at => formatCheckPeriod(at, daily, 'day')}
        renderPlotOverlay={renderOverlay} />;
});

function LimitOverlay(props: Readonly<{
    testID: string;
    plot: Plot;
    side: CheckSide;
    limit: number;
    step: number;
    toldIds: ReadonlySet<string>;
    values: ReadonlyMap<string, number>;
    onPull: (pulling: boolean) => void;
    onLimitChange: (limit: number) => void;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { plot, side, limit, step, onPull, onLimitChange } = props;
    const { min, max, yAt } = plot.scale;
    const y = yAt(limit);
    const top = yAt(max);
    const bottom = yAt(min);
    const [focused, setFocused] = React.useState(false);
    const start = React.useRef<Readonly<{ pageY: number; limit: number }> | null>(null);
    const set = (value: number) => {
        const next = Math.min(max, Math.max(min, roundToStep(value, step)));
        if (next !== limit) onLimitChange(next);
    };
    const pull = (event: GestureResponderEvent) => {
        if (!start.current || bottom <= top) return;
        set(start.current.limit - (event.nativeEvent.pageY - start.current.pageY) * (max - min) / (bottom - top));
    };
    const end = () => { start.current = null; onPull(false); };
    const text = formatCheckNumber(limit);
    const ink = theme.colors.state.warning.textForeground;
    return <View pointerEvents="box-none" style={styles.fill}>
        <View pointerEvents="none" style={[styles.wash, { width: plot.width, backgroundColor: theme.colors.state.warning.background },
            side === 'below' ? { top: y, height: Math.max(0, bottom - y) } : { top, height: Math.max(0, y - top) }]} />
        <View pointerEvents="none" style={[styles.line, { width: plot.width, top: y - 0.75, borderTopColor: ink }]} />
        {plot.buckets.map((bucket, index) => props.toldIds.has(bucket.id) ? <View key={bucket.id} pointerEvents="none"
            testID={`${props.testID}.told-${bucket.id}`}
            style={[styles.ring, { left: plot.centers[index]! - RING_PX / 2, top: yAt(props.values.get(bucket.id)!) - RING_PX / 2,
                borderColor: ink, backgroundColor: theme.colors.surface.base }]} /> : null)}
        <View testID={`${props.testID}.limit`} accessible accessibilityRole="adjustable" accessibilityLabel={t('viewChecks.limit')}
            accessibilityValue={{ min, max, now: limit, text }} aria-valuenow={limit} aria-valuetext={text} aria-orientation="vertical"
            accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
            onAccessibilityAction={(event: AccessibilityActionEvent) => {
                const { actionName } = event.nativeEvent;
                if (actionName === 'increment' || actionName === 'decrement') set(stepSliderValue(limit, min, max, step, actionName === 'increment' ? 1 : -1));
            }}
            {...webSliderInput({ min, max, step, getValue: () => limit, onChange: set })}
            onFocus={event => setFocused(isHappierFocusVisible(event?.target))} onBlur={() => setFocused(false)}
            onStartShouldSetResponder={() => true} onMoveShouldSetResponder={() => true} onResponderTerminationRequest={() => false}
            onResponderGrant={event => { start.current = { pageY: event.nativeEvent.pageY, limit }; onPull(true); }}
            onResponderMove={pull} onResponderRelease={end} onResponderTerminate={end}
            hitSlop={{ top: 9, bottom: 9, left: 24, right: 8 }}
            style={[styles.tag, { left: plot.width - 6, top: y - TAG_HEIGHT_PX / 2, backgroundColor: ink },
                focusRingStyle({ focused, color: theme.colors.border.focus })]}>
            <Text variant="meta" emphasis="semiBold" numberOfLines={1} style={[styles.tagText, { color: theme.colors.surface.base }]}>{text}</Text>
            <Icon name="arrows-down-up" size={12} color={theme.colors.surface.base} />
        </View>
    </View>;
}

const stylesheet = StyleSheet.create(theme => ({
    fill: { ...StyleSheet.absoluteFillObject },
    wash: { position: 'absolute', left: 0 },
    line: { position: 'absolute', left: 0, borderTopWidth: 1.5, borderStyle: 'dashed' },
    ring: { position: 'absolute', width: RING_PX, height: RING_PX, borderRadius: RING_PX / 2, borderWidth: 2 },
    tag: { position: 'absolute', height: TAG_HEIGHT_PX, minWidth: 40, paddingHorizontal: theme.space.s6, borderRadius: 7, flexDirection: 'row',
        alignItems: 'center', justifyContent: 'center', gap: theme.space.s4, cursor: 'ns-resize', touchAction: 'none', userSelect: 'none' } as object,
    tagText: { fontVariant: ['tabular-nums'] },
}));
