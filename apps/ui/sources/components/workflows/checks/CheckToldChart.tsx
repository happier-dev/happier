import * as React from 'react';
import { View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { WorkflowMetricNoticeCurveV1 } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { HappierPressable, StackedSeriesChart, type HappierSeries, type StackedSeriesChartProps } from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { formatCheckNumber, formatCheckPeriod, readCheckPeriodMoment } from './checkFormat';
import { placeLimitMark, readCurveBeyondLimit, readCurveMarks, readCurveRange } from './checkCurve';
import { checkDomain } from './viewCheck';

type Plot = Parameters<NonNullable<StackedSeriesChartProps['renderPlotOverlay']>>[0];

const DAY_MS = 86_400_000;
const SCALE_CHARACTER_PX = 7;
const DOT_PX = 12;
const VALUE_CHARACTER_PX = 9;
const VALUE_HEIGHT_PX = 20;
const VALUE_GAP_PX = 6;
/** Clear of its point still: a number near either end of the plot stands this close rather than on the line. */
const VALUE_LEAST_GAP_PX = 2;
/** How far a low number's line box may reach past the bottom of the plot: its digits still end above the dates. */
const VALUE_BELOW_PLOT_PX = 6;
/** What was told is a small picture under its sentence (agents-at-work lab, story 9), with a height of its own. */
const TOLD_HEIGHT_PX = 143;
const TOLD_HEIGHT_PHONE_PX = 116;
const LINE_PX = 2.25;
const HOLLOW_PX = 14;
const LATEST_PX = 10;
const LOOKS_HEIGHT_PX = 210;
const LOOKS_HEIGHT_PHONE_PX = 160;
/** How much of the page's chart is kept for the looks still to come. */
const AHEAD_SHARE = 0.14;
const MARK_CHARACTER_PX = 7;
const MARK_HEIGHT_PX = 18;
// A grid without lines: neither a scale nor a rule beneath the plot.
const NO_TICKS: NonNullable<StackedSeriesChartProps['scaleTicks']> = [];

// A line joins the numbers straight; an area would round what lies between them.
const WASH: NonNullable<StackedSeriesChartProps['bands']> = [{ id: 'wash', lowerSeriesId: 'floor', upperSeriesId: 'value', opacity: 0.06 }];

/** False for a notice that the number is back within its limit; one without a limit told of something unusual. */
export function isToldPastLimit({ limit, pointIndex, points }: WorkflowMetricNoticeCurveV1): boolean {
    const told = points[pointIndex]!.value;
    return !limit || (limit.side === 'above' ? told > limit.value : told < limit.value);
}

/** "12 on Wednesday 30 December at 10:00 · Above 5", for somebody who never set that limit; a number back within it stands alone. */
export function sayToldReading(curve: WorkflowMetricNoticeCurveV1): readonly string[] {
    const point = curve.points[curve.pointIndex]!;
    const { value: told, periodStart, periodEnd } = point;
    const value = formatCheckNumber(told);
    const length = periodEnd - periodStart;
    const daily = length >= DAY_MS;
    return [length >= 7 * DAY_MS ? t('viewChecks.pastWeek', { value, week: formatCheckPeriod(periodStart, true, 'since') })
        : t('viewChecks.pastOn', { value, day: formatCheckPeriod(momentOf(point, daily), daily, 'day') }),
    ...(curve.limit && isToldPastLimit(curve) ? [t('viewChecks.limitMark', { side: curve.limit.side, limit: formatCheckNumber(curve.limit.value) })] : [])];
}

type CurveProps = Readonly<{
    testID: string;
    name: string;
    curve: WorkflowMetricNoticeCurveV1;
    phone: boolean;
    /** The picture is one press, not a stop per number: whoever shows it says the number beside it. */
    onPress: () => void;
}>;

/**
 * What a check told about, as its notice keeps it: the numbers read then, the limit as it was then with the side it
 * tells about in a light wash, and the number it told about with the one before it. Nothing is set or read here.
 */
export const CheckToldChart = React.memo(function CheckToldChart(props: CurveProps) {
    const { curve, name, phone, testID } = props;
    const { limit, points } = curve;
    const daily = isDaily(points);
    const domain = React.useMemo(() => checkDomain(points.map(({ periodStart, periodEnd, value }) =>
        ({ period: { from: periodStart, to: periodEnd }, value })), limit?.value ?? null), [limit, points]);
    const axisTicks = React.useMemo(() => {
        const count = Math.min(phone ? 3 : 4, points.length);
        const kind = tickKind(points, 'tick');
        return Array.from({ length: count }, (_, index) => {
            const bucket = count === 1 ? 0 : Math.round(index * (points.length - 1) / (count - 1));
            return { bucket, label: formatCheckPeriod(momentOf(points[bucket]!, daily), daily, kind) };
        });
    }, [daily, phone, points]);
    const scaleTicks = React.useMemo(() => domain.ticks.map(value => ({ value, label: formatCheckNumber(value) })), [domain]);
    const renderOverlay = React.useCallback((plot: Plot) => <ToldOverlay testID={testID} plot={plot} curve={curve} />, [curve, testID]);
    return <CurveChart testID={testID} name={name} drawn={curve} onPress={props.onPress} ahead={0} variant="line" washFrom={domain.min} domain={domain} scaleTicks={scaleTicks} axisTicks={axisTicks}
        viewportHeight={phone ? TOLD_HEIGHT_PHONE_PX : TOLD_HEIGHT_PX} showGrid
        scaleGutter={12 + SCALE_CHARACTER_PX * Math.max(...scaleTicks.map(({ label }) => label.length))} renderPlotOverlay={renderOverlay} />;
});

/**
 * The same numbers on the check's own page: the line alone with its limit written where it is free, the stretch beyond
 * the limit filled, a hollow point where it told, and a dotted line on to the looks still to come.
 */
export const CheckLooksChart = React.memo(function CheckLooksChart(props: CurveProps & Readonly<{
    /** The start of each period it told about. */
    told: readonly number[];
}>) {
    const { curve, phone, testID, told } = props;
    const { limit, points } = curve;
    const daily = isDaily(points);
    const domain = React.useMemo(() => readCurveRange(points.map(({ value }) => value), limit?.value), [limit, points]);
    const ahead = Math.max(1, Math.round(points.length * AHEAD_SHARE));
    const axisTicks = React.useMemo(() => {
        const kind = tickKind(points, 'since');
        return readCurveMarks(points.map(point => momentOf(point, daily)), daily, Math.ceil((points.length + ahead) * (phone ? 0.34 : 0.13)))
            .map(bucket => ({ bucket, label: formatCheckPeriod(momentOf(points[bucket]!, daily), daily, kind) }));
    }, [ahead, daily, phone, points]);
    const renderOverlay = React.useCallback((plot: Plot) => <LooksOverlay testID={testID} plot={plot} curve={curve} told={told} />, [curve, testID, told]);
    return <CurveChart testID={testID} name={props.name} drawn={curve} onPress={props.onPress} ahead={ahead} variant="line" strokeWidth={LINE_PX} domain={domain} scaleTicks={NO_TICKS} axisTicks={axisTicks}
        viewportHeight={phone ? LOOKS_HEIGHT_PHONE_PX : LOOKS_HEIGHT_PX} showGrid scaleGutter={0} renderPlotOverlay={renderOverlay} />;
});

const momentOf = ({ periodStart, periodEnd }: WorkflowMetricNoticeCurveV1['points'][number], daily: boolean) => readCheckPeriodMoment({ from: periodStart, to: periodEnd }, daily);

const isDaily = (points: WorkflowMetricNoticeCurveV1['points']) => points.every(({ periodStart, periodEnd }) => periodEnd - periodStart >= DAY_MS);

/** Numbers within one day are told apart by their hour. */
const tickKind = <K extends 'tick' | 'since'>(points: WorkflowMetricNoticeCurveV1['points'], days: K) =>
    isDaily(points) || points.at(-1)!.periodStart - points[0]!.periodStart >= DAY_MS ? days : 'hourTick';

function CurveChart({ testID, name, drawn, onPress, ahead, washFrom, ...chart }: Omit<CurveProps, 'curve' | 'phone'> & Readonly<{ drawn: WorkflowMetricNoticeCurveV1; ahead: number;
        /** The bottom of the plot, for a light wash between it and the line. */ washFrom?: number }>
    & Pick<StackedSeriesChartProps, 'variant' | 'strokeWidth' | 'domain' | 'scaleTicks' | 'axisTicks' | 'viewportHeight' | 'showGrid' | 'scaleGutter' | 'renderPlotOverlay'>) {
    const { theme } = useUnistyles();
    const chartTheme = usePluginUiTheme(theme);
    const { limit, points } = drawn;
    const daily = isDaily(points);
    const series = React.useMemo<readonly HappierSeries[]>(() => {
        const last = points.at(-1)!;
        const step = Math.max(1, last.periodStart - (points.at(-2)?.periodStart ?? last.periodStart - DAY_MS));
        // Room for the looks still to come: periods without a number yet.
        const coming = Array.from({ length: ahead }, (_, index) => momentOf(last, daily) + step * (index + 1));
        return [...(washFrom === undefined ? [] : [{ id: 'floor', label: '', color: 'transparent', points: points.map(point => ({ id: String(point.periodStart), x: momentOf(point, daily), y: washFrom })) }]),
            { id: 'value', label: name, color: theme.colors.text.primary, points: [
            ...points.map(point => ({ id: String(point.periodStart), x: momentOf(point, daily), y: point.value })), ...coming.map(at => ({ id: String(at), x: at, y: null }))] }];
    }, [ahead, daily, name, points, theme.colors.text.primary, washFrom]);
    const label = limit ? t('viewChecks.chart', { name, side: limit.side, limit: formatCheckNumber(limit.value) }) : name;
    return <HappierPressable testID={testID} accessibilityLabel={label} onPress={onPress}><StackedSeriesChart {...chart} decorative theme={chartTheme} size="full"
        label={label} series={series} bands={washFrom === undefined ? undefined : WASH} showLegend={false} showReadout={false} valuesLabel="" scaleSide="leading"
        valueFormatter={formatCheckNumber} formattedReadings coordinateFormatter={at => formatCheckPeriod(at, daily, 'day')} /></HappierPressable>;
}

function LooksOverlay(props: Readonly<{ testID: string; plot: Plot; curve: WorkflowMetricNoticeCurveV1; told: readonly number[] }>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { plot, curve: { limit, points }, told } = props;
    const { min, max, yAt } = plot.scale;
    const drawn = points.map(({ value }, index) => ({ x: plot.centers[index] ?? 0, y: yAt(value) }));
    const last = drawn.at(-1)!;
    const ink = theme.colors.state.warning.textForeground;
    const limitY = limit ? yAt(limit.value) : 0;
    const word = limit ? t('viewChecks.limitMark', { side: limit.side, limit: formatCheckNumber(limit.value) }) : '';
    const wordWidth = MARK_CHARACTER_PX * word.length;
    const mark = limit ? placeLimitMark(drawn, { width: plot.width, top: yAt(max), bottom: yAt(min) }, limitY, { width: wordWidth, height: MARK_HEIGHT_PX }, limit.side) : null;
    return <View pointerEvents="none" style={styles.fill}>
        {limit && mark ? <>
            <Svg width={plot.width} height={yAt(min)} style={styles.beyond}>
                {readCurveBeyondLimit(drawn, limitY, limit.side).map(path => <Path key={path} d={path} fill={ink} fillOpacity={0.26} />)}
            </Svg>
            <View style={[styles.quietLine, { width: plot.width, top: limitY - 0.75 }]} />
            <Text testID={`${props.testID}.limit`} variant="meta" numberOfLines={1} style={[styles.mark, mark.right ? { right: 0 } : { left: mark.x }, { top: mark.y }]}>{word}</Text>
        </> : null}
        <View style={[styles.coming, { left: last.x, width: Math.max(0, plot.width - last.x), top: last.y - 1 }]} />
        {drawn.map(({ x, y }, index) => told.includes(points[index]!.periodStart)
            ? <View key={index} testID={`${props.testID}.told`} style={[styles.hollow, { left: x - HOLLOW_PX / 2, top: y - HOLLOW_PX / 2, borderColor: ink }]} />
            : index === drawn.length - 1 ? <View key={index} testID={`${props.testID}.latest`} style={[styles.latest, { left: x - LATEST_PX / 2, top: y - LATEST_PX / 2 }]} /> : null)}
    </View>;
}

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
            const lowest = yAt(min) - VALUE_HEIGHT_PX + VALUE_BELOW_PLOT_PX;
            const below = under && at + VALUE_LEAST_GAP_PX <= lowest;
            // Just under the top of the plot a peak's number reaches past it: beneath its point it would stand on the line.
            const above = at - room < yAt(max) ? at - VALUE_HEIGHT_PX - VALUE_LEAST_GAP_PX : at - room;
            return <React.Fragment key={index}>
                {index === pointIndex ? <View testID={`${props.testID}.told`} style={[styles.dot, { left: x - DOT_PX / 2, top: at - DOT_PX / 2,
                    backgroundColor: past ? ink : theme.colors.text.primary }]} /> : null}
                <Text variant="meta" emphasis="semiBold" numberOfLines={1} style={[styles.value, {
                    width, left: Math.min(Math.max(0, x - width / 2), plot.width - width), top: below ? Math.min(at + VALUE_GAP_PX, lowest) : above }]}>{word}</Text>
            </React.Fragment>;
        })}
    </View>;
}

const stylesheet = StyleSheet.create(theme => ({
    fill: { ...StyleSheet.absoluteFillObject },
    beyond: { position: 'absolute', left: 0, top: 0 },
    quietLine: { position: 'absolute', left: 0, borderTopWidth: 1.5, borderStyle: 'dashed', borderTopColor: theme.colors.text.tertiary },
    coming: { position: 'absolute', borderTopWidth: 2, borderStyle: 'dotted', borderTopColor: theme.colors.text.tertiary, opacity: 0.7 },
    hollow: { position: 'absolute', width: HOLLOW_PX, height: HOLLOW_PX, borderRadius: HOLLOW_PX / 2, borderWidth: 3, backgroundColor: theme.colors.surface.base },
    latest: { position: 'absolute', width: LATEST_PX, height: LATEST_PX, borderRadius: LATEST_PX / 2, backgroundColor: theme.colors.text.primary },
    mark: { position: 'absolute', height: MARK_HEIGHT_PX, lineHeight: MARK_HEIGHT_PX, color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    wash: { position: 'absolute', left: 0 },
    line: { position: 'absolute', left: 0, borderTopWidth: 2, borderStyle: 'dashed' },
    dot: { position: 'absolute', width: DOT_PX, height: DOT_PX, borderRadius: DOT_PX / 2 },
    value: { position: 'absolute', height: VALUE_HEIGHT_PX, textAlign: 'center', lineHeight: VALUE_HEIGHT_PX, color: theme.colors.text.primary,
        fontVariant: ['tabular-nums'] },
}));
