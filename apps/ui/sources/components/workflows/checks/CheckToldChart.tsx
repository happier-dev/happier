import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { WorkflowMetricNoticeCurveV1 } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { HappierPressable, StackedSeriesChart, type HappierSeries, type StackedSeriesChartProps } from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { CHECK_PLOT_HEIGHT_PHONE_PX, CHECK_PLOT_HEIGHT_PX } from './CheckLimitChart';
import { formatCheckNumber, formatCheckPeriod } from './checkFormat';
import { checkDomain } from './viewCheck';

type Plot = Parameters<NonNullable<StackedSeriesChartProps['renderPlotOverlay']>>[0];

const DAY_MS = 86_400_000;
const SCALE_CHARACTER_PX = 7;
const DOT_PX = 12;
const VALUE_CHARACTER_PX = 9;
const VALUE_HEIGHT_PX = 20;
const VALUE_GAP_PX = 6;

/** False for a notice that the number is back within its limit; one without a limit told of something unusual. */
export function isToldPastLimit({ limit, pointIndex, points }: WorkflowMetricNoticeCurveV1): boolean {
    const told = points[pointIndex]!.value;
    return !limit || (limit.side === 'above' ? told > limit.value : told < limit.value);
}

/**
 * What a check told about, as its notice keeps it: the numbers read then, the limit as it was then with the side it
 * tells about in a light wash, and the number it told about with the one before it. Nothing is set or read here.
 */
export const CheckToldChart = React.memo(function CheckToldChart(props: Readonly<{
    testID: string;
    name: string;
    curve: WorkflowMetricNoticeCurveV1;
    phone: boolean;
    /** The picture is one press, not a stop per number: whoever shows it says the number beside it. */
    onPress: () => void;
}>) {
    const { theme } = useUnistyles();
    const chartTheme = usePluginUiTheme(theme);
    const { curve, name, phone, testID } = props;
    const { limit, points } = curve;
    const daily = points.every(({ periodStart, periodEnd }) => periodEnd - periodStart >= DAY_MS);
    const domain = React.useMemo(() => checkDomain(points.map(({ periodStart, periodEnd, value }) =>
        ({ period: { from: periodStart, to: periodEnd }, value })), limit?.value ?? null), [limit, points]);
    const series = React.useMemo<readonly HappierSeries[]>(() => [{ id: 'value', label: name, fillOpacity: 0.06, color: theme.colors.text.primary,
        points: points.map(({ periodStart, value }) => ({ id: String(periodStart), x: periodStart, y: value })) }], [name, points, theme.colors.text.primary]);
    const axisTicks = React.useMemo(() => {
        const count = Math.min(phone ? 3 : 4, points.length);
        return Array.from({ length: count }, (_, index) => {
            const bucket = count === 1 ? 0 : Math.round(index * (points.length - 1) / (count - 1));
            return { bucket, label: formatCheckPeriod(points[bucket]!.periodStart, daily, 'tick') };
        });
    }, [daily, phone, points]);
    const scaleTicks = React.useMemo(() => domain.ticks.map(value => ({ value, label: formatCheckNumber(value) })), [domain]);
    const renderOverlay = React.useCallback((plot: Plot) => <ToldOverlay testID={testID} plot={plot} curve={curve} />, [curve, testID]);
    const label = limit ? t('viewChecks.chart', { name, side: limit.side, limit: formatCheckNumber(limit.value) }) : name;
    return <HappierPressable testID={testID} accessibilityLabel={label} onPress={props.onPress}><StackedSeriesChart decorative theme={chartTheme} variant="area" size="full"
        label={label}
        series={series} domain={domain} scaleTicks={scaleTicks} axisTicks={axisTicks}
        viewportHeight={phone ? CHECK_PLOT_HEIGHT_PHONE_PX : CHECK_PLOT_HEIGHT_PX}
        showLegend={false} showReadout={false} valuesLabel="" showGrid scaleSide="leading"
        scaleGutter={12 + SCALE_CHARACTER_PX * Math.max(...scaleTicks.map(({ label }) => label.length))}
        valueFormatter={formatCheckNumber} formattedReadings coordinateFormatter={at => formatCheckPeriod(at, daily, 'day')}
        renderPlotOverlay={renderOverlay} /></HappierPressable>;
});

function ToldOverlay(props: Readonly<{ testID: string; plot: Plot; curve: WorkflowMetricNoticeCurveV1 }>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { plot, curve } = props;
    const { limit, pointIndex, points } = curve;
    const { min, max, yAt } = plot.scale;
    const ink = theme.colors.state.warning.textForeground;
    const told = points[pointIndex]!.value;
    const before = points[pointIndex - 1]?.value;
    // A notice that it is back within its limit marks its number too, only not as a warning.
    const past = limit !== undefined && isToldPastLimit(curve);
    // It fell or rose to the number it told about, so that one is written on the far side and the one before it on the near one.
    const fell = before === undefined ? limit?.side === 'below' : told < before;
    const words = [{ index: pointIndex, value: told, under: fell }, ...(before === undefined ? [] : [{ index: pointIndex - 1, value: before, under: !fell }])];
    const limitY = limit ? yAt(limit.value) : 0;
    return <View pointerEvents="none" style={styles.fill}>
        {limit ? <>
            <View style={[styles.wash, { width: plot.width, backgroundColor: theme.colors.state.warning.background },
                limit.side === 'below' ? { top: limitY, height: Math.max(0, yAt(min) - limitY) } : { top: yAt(max), height: Math.max(0, limitY - yAt(max)) }]} />
            <View style={[styles.line, { width: plot.width, top: limitY - 1, borderTopColor: ink }]} />
        </> : null}
        {words.map(({ index, value, under }) => {
            const x = plot.centers[index];
            if (x === undefined) return null;
            const word = formatCheckNumber(value);
            const width = VALUE_CHARACTER_PX * word.length;
            const at = yAt(value);
            const room = VALUE_GAP_PX + VALUE_HEIGHT_PX;
            const below = under ? at + room <= yAt(min) : at - room < yAt(max);
            return <React.Fragment key={index}>
                {index === pointIndex ? <View testID={`${props.testID}.told`} style={[styles.dot, { left: x - DOT_PX / 2, top: at - DOT_PX / 2,
                    backgroundColor: past ? ink : theme.colors.text.primary }]} /> : null}
                <Text variant="meta" emphasis="semiBold" numberOfLines={1} style={[styles.value, {
                    width, left: Math.min(Math.max(0, x - width / 2), plot.width - width), top: below ? at + VALUE_GAP_PX : at - room }]}>{word}</Text>
            </React.Fragment>;
        })}
    </View>;
}

const stylesheet = StyleSheet.create(theme => ({
    fill: { ...StyleSheet.absoluteFillObject },
    wash: { position: 'absolute', left: 0 },
    line: { position: 'absolute', left: 0, borderTopWidth: 2, borderStyle: 'dashed' },
    dot: { position: 'absolute', width: DOT_PX, height: DOT_PX, borderRadius: DOT_PX / 2 },
    value: { position: 'absolute', height: VALUE_HEIGHT_PX, textAlign: 'center', lineHeight: VALUE_HEIGHT_PX, color: theme.colors.text.primary,
        fontVariant: ['tabular-nums'] },
}));
