import { useCallback, useMemo, type ReactNode } from 'react';
import { StyleSheet as RNStyleSheet } from 'react-native';
import { type HappierSeries, type HappierSeriesBucket, type StackedSeriesChartProps } from '@happier-dev/plugin-ui/presentation';

import { resolveUsageBucketBounds } from '@happier-dev/protocol/usage/usageCalendar';
import { addUsageMeasurements, mergeUsageSelectedCosts, type UsageSelectedCostAccumulator } from '@happier-dev/protocol/usage/usageAggregation';
import { projectUsageSelectedCostBucket,
    boundUsageCostTotal, resolveUsagePageCostSelectionMode, selectUsageCostBucket, type UsagePageCostSelection } from '@happier-dev/protocol/usage/usageCostFacts';
import { type UsageAnalyticsCoverage, type UsageAnalyticsQueryResponse, type UsageAnalyticsSourceContext } from '@happier-dev/protocol/usage/usageAnalyticsContracts';

import { ChartTooltip } from '@/components/ui/charts';
import { rankUsageTimelineSeries, resolveUsageMeasuredTokens, USAGE_MODEL_MIX_OTHER_KEY, type UsageHourRhythm, type UsageModelMix } from '@/sync/api/account/usageAnalytics';
import { formatUsageHourLabel } from '@/sync/api/account/formatUsageRhythmLabel';
import { t } from '@/text';
import { readUsageAppCallsEnvironmentIds } from '@/sync/domains/usage/usageAppCallsSource';
import { formatTokenCount, formatUsageCost } from '@/utils/format/usageNumbers';
import { useMotionPreferences } from '@/components/instrument';
import { ChartInkFade } from '@/components/instrument/charts/LineFade';
import { INSTRUMENT_DURATIONS } from '@/components/instrument/motion/motionTokens';
import { useEntranceOnce, useEntrancesEnabled } from './usageEntrance';
import { withUsageAccentAlpha } from './usageAccent';
import { formatUsageEventCount } from './usageGridPresentation';
import { ScrubLens, type ScrubLensContent, type ScrubLensRow } from './UsageScrubLens';
import { formatUsageCalendarDate, usageMissingBucketValue, type UsageCalendarRange } from '@/sync/domains/usage/usageCalendarPresentation';
import { usageSourceTitle } from './widgets/usageBodyKit';
import { usageCostBucketLabel } from './usageCostPresentation';
import { projectUsageTimelineCosts } from './usageTimelineCosts';
export type { UsageCalendarRange } from '@/sync/domains/usage/usageCalendarPresentation';

export type UsageCalendarTrendPoint = Readonly<{ timestamp: number; tokens: number | null; cost: number | null; reportCount: number | null }>;
type UsageCalendarMix = Omit<UsageModelMix, 'buckets'> & Readonly<{ buckets: readonly Readonly<{
    startMs: number; endMs: number; total: number | null; tokens: readonly (number | null)[]; shares: readonly (number | null)[];
}>[] }>;

export function projectUsageBucketCoverageMarks(
  buckets: readonly Readonly<{ id: string; partial: boolean; total: number | null }>[],
) {
  const partialIds = new Set<string>();
  let completeCount = 0;
  for (const bucket of buckets) {
    if (bucket.partial) partialIds.add(bucket.id);
    else if (bucket.total !== null) completeCount++;
  }
  return { partialIds, hatchIds: partialIds.size < completeCount ? [...partialIds] : [] };
}

/**
 * Preserve the incumbent volume grow-in (350ms, 30ms stagger, eight-slot budget) and host spring.
 * `bucket` identity is the period morph (lab `kitstates` morph): the days that stay keep their marks
 * and re-interpolate in place, the days that join rise from the axis. Nothing remounts.
 */
export function useUsageSeriesMotion(pointCount: number, identity: 'bucket' | 'slot' = 'slot', entranceId?: string) {
    const motion = useMotionPreferences();
    const sectionEntrancesEnabled = useEntrancesEnabled();
    const firstData = useEntranceOnce(entranceId, pointCount > 0);
    const entrancesEnabled = sectionEntrancesEnabled && firstData;
    const barMotion = useMemo<StackedSeriesChartProps['barMotion']>(() => ({
        identity,
        ...(motion.entrance.kind === 'travel' && entrancesEnabled ? { entrance: { durationMs: 350,
            delaysMs: Array.from({ length: pointCount }, (_, index) => Math.min(index, 7) * 30) } } : {}),
        ...(motion.level !== 'minimal' ? { change: motion.springs.standard } : {}),
    }), [entrancesEnabled, identity, motion.entrance.kind, motion.level, motion.springs.standard, pointCount]);
    return { barMotion, reducedMotion: motion.level === 'minimal' };
}

export function useUsageSeriesAreaInk() {
    const motion = useMotionPreferences();
    const entrancesEnabled = useEntrancesEnabled();
    const renderInk: NonNullable<StackedSeriesChartProps['renderInk']> = (visual, reducedMotion) =>
        <ChartInkFade animateEntrance={entrancesEnabled && !reducedMotion} durationMs={INSTRUMENT_DURATIONS.entranceEmphasis}>{visual}</ChartInkFade>;
    return { renderInk, reducedMotion: motion.level === 'minimal' };
}

export function createUsageHourRhythmSeries(rhythm: UsageHourRhythm, color: string, emptyColor?: string): readonly HappierSeries[] {
    return [{ id: 'hours', label: t('usage.events'), color, points: rhythm.hours.map((bar) => ({ id: String(bar.hour), x: bar.hour,
        label: formatUsageHourLabel(bar.hour), y: bar.eventCount,
        color: bar.eventCount === 0 ? emptyColor ?? color : bar.hour === rhythm.busiestHour ? color : withUsageAccentAlpha(color, 0.25),
        opacity: bar.eventCount === 0 ? 0.5 : 1,
        ...(bar.hour === rhythm.busiestHour ? { annotation: t('usage.busiestTag') } : {}),
    })) }];
}

function volumeBucketLabel(timestamp: number, pointCount: number, timeZoneOffsetMinutes = 0): string {
    return formatUsageCalendarDate(timestamp * 1000, timeZoneOffsetMinutes,
        pointCount <= 8 ? { month: 'short', day: 'numeric' } : { month: 'short' });
}

export function usageVolumeSeries(points: readonly (UsageCalendarTrendPoint & Readonly<{ requests?: number }>)[], metric: 'tokens' | 'cost' | 'requests', label: string, color: string, timeZoneOffsetMinutes = 0): readonly HappierSeries[] {
    return [{ id: metric, label, color, points: points.map((point) => ({
        id: String(point.timestamp), x: point.timestamp,
        label: volumeBucketLabel(point.timestamp, points.length, timeZoneOffsetMinutes),
        y: metric === 'cost' ? point.cost : metric === 'requests' ? point.requests ?? null : point.tokens,
    })) }];
}

/** Bucket starts from the range's first bucket to its last, or `null` when a recorded start is not one of them. */
function walkUsageCalendar(range: UsageCalendarRange, recorded: readonly number[]): readonly number[] | null {
    const first = range.startMs ?? recorded[0];
    if (first === undefined) return null;
    const lastRecorded = recorded[recorded.length - 1];
    const starts: number[] = [];
    let cursor = Math.min(first, recorded[0] ?? first);
    while (cursor < range.endMs || (lastRecorded !== undefined && cursor <= lastRecorded)) {
        const bounds = resolveUsageBucketBounds(range.granularity, cursor, range.timeZoneOffsetMinutes);
        starts.push(bounds.bucketStartMs);
        cursor = bounds.bucketEndMs;
    }
    const known = new Set(starts);
    return recorded.every((start) => known.has(start)) ? starts : null;
}

/**
 * Every calendar bucket retains its place. Missing history is unavailable; a producer-proven
 * complete interval can establish a quiet zero.
 */
export function fillUsageMixCalendar(mix: UsageModelMix, range: UsageCalendarRange, coverage?: UsageAnalyticsCoverage, recordedBucketStarts?: ReadonlySet<number>): UsageCalendarMix {
    const starts = walkUsageCalendar(range, mix.buckets.map((bucket) => bucket.startMs));
    if (!starts || starts.length === mix.buckets.length) return mix;
    const recorded = new Map(mix.buckets.map((bucket) => [bucket.startMs, bucket]));
    const missing = new Map(starts.filter(startMs => !recorded.has(startMs)).map(startMs =>
        [String(startMs), usageMissingBucketValue(startMs, range, coverage, recordedBucketStarts)]));
    return { ...mix, ...(mix.foldedMembers && missing.size ? {
        foldedMembers: mix.foldedMembers.map(member => ({ ...member, valueByBucket: new Map([...member.valueByBucket, ...missing]) })),
    } : {}), buckets: starts.map((startMs) => {
        const bucket = recorded.get(startMs);
        if (bucket) return bucket;
        const value = missing.get(String(startMs)) ?? null;
        const empty = mix.keys.map(() => value);
        return { startMs, endMs: resolveUsageBucketBounds(range.granularity, startMs, range.timeZoneOffsetMinutes).bucketEndMs,
            total: value, tokens: empty, shares: empty };
    }) };
}

export function fillUsageTrendCalendar(points: readonly UsageCalendarTrendPoint[], range: UsageCalendarRange, coverage?: Pick<UsageAnalyticsCoverage, 'range'>, recordedBucketStarts?: ReadonlySet<number>): readonly UsageCalendarTrendPoint[] {
    const starts = walkUsageCalendar(range, points.map((point) => point.timestamp * 1000));
    if (!starts || starts.length === points.length) return points;
    const recorded = new Map(points.map((point) => [point.timestamp * 1000, point]));
    return starts.map((startMs) => {
        const value = usageMissingBucketValue(startMs, range, coverage, recordedBucketStarts);
        return recorded.get(startMs) ?? { timestamp: startMs / 1000, tokens: value, cost: value, reportCount: value };
    });
}

/** Up to five evenly spaced bucket labels for the axis, each on its own bucket (never closer than two buckets apart, so neighbours
 * keep their room) and ending on the last bucket. */
export function usageAxisTicks(labels: readonly string[], lastLabel?: string): readonly Readonly<{ label: string; bucket: number }>[] {
    if (labels.length === 0) return [];
    const count = Math.min(5, labels.length, Math.max(2, Math.floor((labels.length - 1) / 2) + 1));
    const ticks = Array.from({ length: count }, (_, index) => {
        const bucket = count === 1 ? 0 : Math.round(index * (labels.length - 1) / (count - 1));
        return { label: labels[bucket]!, bucket };
    });
    if (lastLabel) ticks[ticks.length - 1] = { ...ticks[ticks.length - 1]!, label: lastLabel };
    return ticks;
}

export function usageMixSeries(mix: UsageCalendarMix, options: Readonly<{
    label: (key: string, fallback: string) => string;
    color: (index: number, key: string) => string;
    bucketLabel: (startMs: number) => string;
    detail?: (key: UsageModelMix['keys'][number]) => string;
}>): readonly HappierSeries[] {
    return mix.keys.map((key, index) => ({
        id: key.key, label: options.label(key.key, key.label), color: options.color(index, key.key),
        detail: options.detail?.(key) ?? `${formatTokenCount(key.totalTokens)} · ${mix.total === null || key.totalTokens === null ? t('usage.board.plans.cellUnknown') : `${mix.total > 0 ? Math.round(key.totalTokens / mix.total * 100) : 0}%`}`,
        ...(key.key === USAGE_MODEL_MIX_OTHER_KEY && mix.foldedMembers ? {
            foldedMembers: mix.foldedMembers.map(member => ({ id: member.key, label: options.label(member.key, member.label),
                valueByBucket: member.valueByBucket })),
        } : {}),
        points: mix.buckets.map(bucket => ({ id: String(bucket.startMs), x: bucket.startMs,
            label: options.bucketLabel(bucket.startMs), y: bucket.tokens[index] ?? null })),
    }));
}

type UsageSourceDetail = Readonly<{ id: string; label: string; execution: 'happier' | 'outside' | 'unknown'; value: number | null }>;
type UsageSourcePath = UsageAnalyticsSourceContext['path'];
/** How a capture path counted its usage, in the Sources filter's words; an unknown path adds nothing. */
const USAGE_PATH_LABEL = {
    runtime: 'usage.board.page.sourceKindMeasured',
    native: 'usage.board.page.sourceKindFromLogs',
    legacy: undefined,
    unknown: undefined,
} as const satisfies Record<UsageSourcePath, string | undefined>;
export type UsageSourceSeries = HappierSeries & Readonly<{ dimensionKey: string;
    sourceDetails?: Readonly<Record<string, readonly UsageSourceDetail[]>>;
    /** What the series' money adds up to over the period, and whether that is exact or a lower bound; absent when neither can be claimed. */
    costTotal?: Readonly<{ amount: number; bound: 'exact' | 'at_least' }>;
}>;

/** Present the producer's partitions; execution placement is never inferred from a source name. */
export function usageSourceTimelineSeries(input: Readonly<{
    timeline: UsageAnalyticsQueryResponse['engineTimeline'];
    range: UsageCalendarRange | null;
    coverage?: UsageAnalyticsCoverage;
    recordedBucketStarts?: ReadonlySet<number>;
    metric: 'tokens' | 'cost';
    costSelection: UsagePageCostSelection | null;
    collectBucketFacts?: boolean;
    dimensionKey: (key: string) => string;
    label: (key: string, fallback: string | undefined) => string;
    color: (index: number, key: string) => string;
    bucketLabel: (startMs: number) => string;
}>): Readonly<{
    series: readonly UsageSourceSeries[];
    bucketFacts: Readonly<{ incompleteBucketStarts: ReadonlySet<number>; unpricedBucketStarts: ReadonlySet<number> }> | null;
}> {
    const timeline = input.timeline ?? [];
    const bucketFacts = input.collectBucketFacts
        ? { incompleteBucketStarts: new Set<number>(), unpricedBucketStarts: new Set<number>() } : null;
    if (input.metric === 'tokens' && !timeline.some(bucket => bucket.leaders.some(leader => leader.sources?.length))) {
        return { series: [], bucketFacts };
    }
    const costSelection = input.metric === 'cost' ? input.costSelection : null;
    const costMode = costSelection ? resolveUsagePageCostSelectionMode(costSelection) : 'auto';
    type SourceDetail = Pick<UsageSourceDetail, 'id' | 'execution' | 'value'> & {
        source: string;
        path: UsageSourcePath;
        selected: UsageSelectedCostAccumulator | undefined;
    };
    type Series = { key: string; label: string; partialCost?: boolean; values: Map<number, number | null>;
        details: Record<string, Map<string, SourceDetail>> };
    const parts = new Map<string, Series>();
    const appendMeasurement = (entry: Series, startMs: number, value: number | null, partial?: boolean) => {
        if (value === null || partial) bucketFacts?.incompleteBucketStarts.add(startMs);
        entry.values.set(startMs, addUsageMeasurements(entry.values.get(startMs) ?? null, value));
        return value;
    };
    for (const bucket of timeline) {
        const costs = input.metric === 'cost'
            ? projectUsageTimelineCosts(bucket, costSelection, input.dimensionKey, input.collectBucketFacts) : null;
        if (costs?.incomplete) bucketFacts?.incompleteBucketStarts.add(bucket.bucketStartMs);
        if (costs?.unpriced) bucketFacts?.unpricedBucketStarts.add(bucket.bucketStartMs);
        for (const leader of bucket.leaders) {
            const key = input.dimensionKey(leader.key);
            const entry = parts.get(key) ?? { key, label: input.label(key, leader.key === key ? leader.label : undefined),
                values: new Map<number, number | null>(), details: {} };
            // A whole-call report can price the Agent/day without attributing money
            // to its individual capture sources. The query owner selects the leader's
            // money; source partitions are details, never another summation policy.
            if (costs) {
                entry.values.set(bucket.bucketStartMs, costs.amounts.get(key) ?? null);
                if (costs.incompleteKeys.has(key)) entry.partialCost = true;
            } else if (!leader.sources?.length) {
                const tokens = leader.tokens ? resolveUsageMeasuredTokens(leader.tokens) : null;
                appendMeasurement(entry, bucket.bucketStartMs, tokens?.total ?? null, tokens?.fromParts);
            }
            for (const part of leader.sources ?? []) {
                const tokens = input.metric === 'tokens' ? resolveUsageMeasuredTokens(part.tokens) : null;
                const value = tokens ? appendMeasurement(entry, bucket.bucketStartMs, tokens.total, tokens.fromParts) : null;
                const details = entry.details[String(bucket.bucketStartMs)] ?? new Map<string, SourceDetail>();
                // Engine leaders collapse into one dimension: their matching source partitions must
                // collapse too. Raw identity keeps equal translated titles and other Agents distinct.
                const id = JSON.stringify([key, part.source, part.path, part.execution]);
                const previous = details.get(id);
                const selected = costSelection ? selectUsageCostBucket(part.cost, costSelection) : undefined;
                details.set(id, { id, source: part.source, path: part.path, execution: part.execution,
                    value: addUsageMeasurements(previous?.value ?? null, value),
                    selected: previous?.selected && selected ? mergeUsageSelectedCosts(previous.selected, selected, costMode) : selected });
                entry.details[String(bucket.bucketStartMs)] = details;
            }
            parts.set(key, entry);
        }
    }
    const recorded = timeline.map(bucket => bucket.bucketStartMs);
    const starts = input.range ? walkUsageCalendar(input.range, recorded) ?? recorded : recorded;
    const buckets = new Map(timeline.map(bucket => [bucket.bucketStartMs, bucket]));
    const { leaders, other } = rankUsageTimelineSeries([...parts.values()].map(entry => ({ key: entry.key, entry,
        total: [...entry.values.values()].reduce(addUsageMeasurements, null) })));
    const displayed = leaders.map(item => item.entry);
    if (other.length > 0) {
        const tail: Series = { key: USAGE_MODEL_MIX_OTHER_KEY, label: t('usage.modelMix.other'), values: new Map(),
            details: {} };
        for (const { entry } of other) {
            if (entry.partialCost) tail.partialCost = true;
            for (const [startMs, value] of entry.values) {
                tail.values.set(startMs, addUsageMeasurements(tail.values.get(startMs) ?? null, value));
            }
            for (const [bucket, details] of Object.entries(entry.details)) {
                const tailDetails = tail.details[bucket] ?? new Map<string, SourceDetail>();
                for (const [id, detail] of details) tailDetails.set(id, detail);
                tail.details[bucket] = tailDetails;
            }
        }
        displayed.push(tail);
    }
    const bucketDefault = (startMs: number) => {
        if (!input.range) return null;
        const bucket = buckets.get(startMs);
        if (!bucket) return usageMissingBucketValue(startMs, input.range, input.coverage, input.recordedBucketStarts);
        // A recorded partition can establish an absent dimension even when other buckets are missing.
        if (!input.coverage || input.coverage.reasons.includes('ranked_truncation')
            || bucket.leaders.some(leader => leader.sources === undefined)) return null;
        if (bucket.leaders.length > 0) return 0;
        return usageMissingBucketValue(startMs, input.range, input.coverage);
    };
    const emptyValues = starts.map(bucketDefault);
    const valueAt = (entry: Series, startMs: number, index: number) =>
        entry.values.has(startMs) ? entry.values.get(startMs)! : emptyValues[index]!;
    const presentDetail = ({ id, execution, source, selected, value }: SourceDetail) => {
        const executionLabel = execution === 'happier' ? t('usage.board.page.executionHappier')
            : execution === 'outside' ? t('usage.board.page.executionOutside') : t('usage.board.page.executionUnknown');
        const reading = selected ? projectUsageSelectedCostBucket(selected) : null;
        const basisLabel = reading ? usageCostBucketLabel(reading, readUsageAppCallsEnvironmentIds([source]) !== null) : undefined;
        return { id, execution, value: reading ? reading.amountUsd : value,
            parts: [executionLabel, usageSourceTitle(source), basisLabel] };
    };
    // Captures that read alike (a live capture and its log replay are both "usage") say how each was counted, so a
    // bucket's rows can be told apart (lab fidelity D14).
    const presentBucket = (details: Iterable<SourceDetail>): UsageSourceDetail[] => {
        const shown = [...details].map(detail => ({ detail, ...presentDetail(detail) }));
        const labels = shown.map(entry => entry.parts.filter(Boolean).join(' · '));
        return shown.map(({ detail, parts, ...entry }, index) => {
            const path = labels.indexOf(labels[index]!) !== labels.lastIndexOf(labels[index]!) ? USAGE_PATH_LABEL[detail.path] : undefined;
            return { ...entry, label: path ? [parts[0], t(path), ...parts.slice(1)].filter(Boolean).join(' · ') : labels[index]! };
        });
    };
    const costTotal = (entry: Series): UsageSourceSeries['costTotal'] => {
        const amount = [...entry.values.values()].reduce(addUsageMeasurements, null);
        // A ranking that was cut off may have left this one out of a day.
        const bound = boundUsageCostTotal(input.coverage, entry.partialCost === true || input.coverage?.reasons.includes('ranked_truncation') === true);
        return amount === null || (bound !== 'exact' && bound !== 'at_least') ? undefined : { amount, bound };
    };
    const series = displayed.map((entry, index) => ({ id: entry.key, dimensionKey: entry.key, label: entry.label,
        sourceDetails: Object.fromEntries(Object.entries(entry.details).map(([bucket, details]) => [bucket, presentBucket(details.values())])),
        color: input.color(index, entry.key),
        ...(input.metric === 'cost' ? { costTotal: costTotal(entry) } : {}),
        ...(entry.key === USAGE_MODEL_MIX_OTHER_KEY ? { foldedMembers: other.map(({ entry: member }) => ({
            id: member.key, label: member.label, valueByBucket: new Map(starts.map((startMs, index) =>
                [String(startMs), valueAt(member, startMs, index)])),
        })) } : {}),
        points: starts.map((startMs, index) => ({ id: String(startMs), x: startMs,
            label: input.bucketLabel(startMs), y: valueAt(entry, startMs, index) })) }));
    return { series, bucketFacts };
}

/** Host Popover and scrolling stay at their incumbent owner; only inert chart facts cross this adapter. */
export function usageHourRhythmTooltip(accentColor: string, triggerTestID: string, label: string): NonNullable<StackedSeriesChartProps['renderBucket']> {
    return (bucket, visual, _select, renderControl) => {
        const count = bucket.values[0]?.value;
        const value = count == null ? t('common.unavailable') : formatUsageEventCount(count);
        // The tooltip's header is the datum ("12 AM"): its card already names the chart, and the longer header broke
        // after a separator ("Weekday × hour · Monday · / 12 AM", D309-6). A screen reader still hears the chart.
        return <ChartTooltip
            title={bucket.label} placement="top"
            renderTrigger={interaction => renderControl({ interaction, testID: triggerTestID,
                accessibilityLabel: `${label} · ${bucket.label} · ${value}` })}
            value={value}
            accentColor={accentColor} triggerStyle={{ flex: 1 }}>
            {visual}
        </ChartTooltip>;
    };
}

/**
 * A period's daily bars fitted to the chart's width: the gap narrows as the period lengthens, a quiet day
 * stands at the baseline (no stub that reads as a small value), with the grid and its scale gutter. The
 * account Daily widget and a shared credential's usage draw their bars through this one geometry.
 */
export function usageDailyBarGeometry(bucketCount: number) {
    return {
        barGap: bucketCount > 45 ? 2 : bucketCount > 20 ? 4 : 6,
        barMinHeight: 0,
        showGrid: true,
        scaleGutter: 44,
    } as const;
}

/**
 * How a Usage chart says its values: tokens compactly, money in the lab's style, whole amounts without cents ("$12",
 * the round steps of a cost scale) and a fractional amount with them ("$4.80").
 */
export function usageSeriesValueFormatters(metric: 'tokens' | 'cost' | 'requests', currency: string): Readonly<{
    valueFormatter: (value: number | null) => string;
    formattedReadings?: (value: number | null) => string;
}> {
    if (metric !== 'cost') return { valueFormatter: formatTokenCount };
    const formattedReadings = (value: number | null) => formatUsageCost(value, currency);
    const valueFormatter = (value: number | null) => value !== null && Number.isInteger(value)
        ? formattedReadings(value).replace(/[.,]00(?=\D*$)/, '') : formattedReadings(value);
    return { valueFormatter, formattedReadings };
}

/** What choosing one series in the lens or the legend does (a drill), worded by its caller. */
export type UsageSeriesChoice = Readonly<{ onPress: NonNullable<ScrubLensRow['onPress']>; pressLabel: string; selected: boolean }>;

/** The chart's plot as it hands it to a lens: bucket slots, ink, reading and selection. */
export type SeriesLensPlot = Parameters<NonNullable<StackedSeriesChartProps['renderPlotOverlay']>>[0];

export function usageSeriesGapLabel(metric: 'tokens' | 'cost'): string {
    return t(metric === 'cost' ? 'usage.board.page.factUnpriced' : 'usage.board.howYouWork.notRecorded');
}

type SeriesLensOptions = Readonly<{
    gapLabel?: string;
    gapBucketIds?: readonly string[];
    partialBucketIds?: ReadonlySet<string>;
    label?: string;
    /** Source series; only their per-bucket source details and overlay flag are read here. */
    series?: readonly HappierSeries[];
    /** The caller's units; the chart's own reading when absent. */
    format?: (value: number) => string;
    accentColor: string;
    /** What the numbers mean, said once under them (cost basis). */
    footer?: string;
    agentFilterGranularity?: UsageCalendarRange['granularity'];
    choice?: (seriesId: string) => UsageSeriesChoice | null;
    /** A point's title when its caller says it only on demand (unlabelled time points); the bucket's label otherwise. */
    pointTitle?: (bucket: HappierSeriesBucket) => string;
    testID?: string;
}>;

/**
 * The all-series lens over a chart's own plot (lab `kitstates` lens): a crosshair on the bucket and, beside
 * it, the bucket's label over one swatch · name · value row per series in the plot's own ink. The chart hands
 * over its bucket slots, colours, reading and selection; nothing here scales, sums a series or reads data.
 * A bucket's total is shown only when every series in it is complete. Usage, Vitals and agent-made charts share it.
 */
export function SeriesPlotLens(props: SeriesLensOptions & Readonly<{ plot: SeriesLensPlot }>) {
    const { plot, series, accentColor, footer, choice, pointTitle, testID } = props;
    const format = props.format ?? plot.format;
    const resolveContent = (index: number): ScrubLensContent | null => {
        const bucket = plot.buckets[index];
        if (!bucket) return null;
        const complete = !props.partialBucketIds?.has(bucket.id) && bucket.values.every(entry => entry.value !== null);
        const gap = props.gapBucketIds?.includes(bucket.id) ?? bucket.values.every((entry) => entry.value === null);
        const unknownLabel = (gap ? props.gapLabel : undefined) ?? t('common.unavailable');
        const rows = bucket.values.flatMap((entry, seriesIndex): ScrubLensRow[] => {
            const chosen = choice?.(entry.seriesId) ?? null;
            const color = entry.color ?? plot.seriesColors[seriesIndex];
            const parent = { id: entry.seriesId, label: entry.label, ...(color ? { color } : {}),
                value: entry.value === null ? unknownLabel : format(entry.value),
                ...(chosen ? chosen : {}) };
            const details = (series?.find(part => part.id === entry.seriesId) as UsageSourceSeries | undefined)?.sourceDetails?.[bucket.id] ?? [];
            return [parent, ...details.map(part => ({ id: part.id, label: part.label, part: true,
                value: part.value === null ? unknownLabel : format(part.value) }))];
        });
        return { id: bucket.id, title: pointTitle ? pointTitle(bucket) : bucket.label, rows, ...(footer ? { footer } : {}),
            // Comparison overlays are independent observations, never additive parts.
            ...(complete && bucket.values.length > 1 && !series?.some(entry => entry.overlay)
                ? { total: format(bucket.values.reduce((sum, entry) => sum + entry.value!, 0)) } : {}) };
    };
    // The chart's own keyboard selection: the lens shows where the viewer is reading.
    const focusIndex = plot.selectedBucketId === null ? -1 : plot.buckets.findIndex((bucket) => bucket.id === plot.selectedBucketId);
    return <ScrubLens choiceHint={props.agentFilterGranularity === 'day' ? t('usage.board.page.agentFilterHint') : undefined}
        label={props.label} style={RNStyleSheet.absoluteFill} accentColor={accentColor} resolveContent={resolveContent}
        layout={{ centers: plot.centers }}
        focusIndex={focusIndex < 0 ? null : focusIndex} {...(testID ? { testID } : {})} />;
}

export function useUsageSeriesLens(input: SeriesLensOptions): Pick<StackedSeriesChartProps, 'renderPlotOverlay'> {
    const { label, series, format, accentColor, footer, choice, agentFilterGranularity, pointTitle, testID, gapLabel, gapBucketIds, partialBucketIds } = input;
    const renderPlotOverlay = useCallback<NonNullable<StackedSeriesChartProps['renderPlotOverlay']>>((plot) =>
        <SeriesPlotLens label={label} plot={plot} series={series} format={format} accentColor={accentColor} footer={footer}
            choice={choice} agentFilterGranularity={agentFilterGranularity} pointTitle={pointTitle} testID={testID} gapLabel={gapLabel} gapBucketIds={gapBucketIds} partialBucketIds={partialBucketIds} />,
    [label, series, format, accentColor, footer, choice, agentFilterGranularity, pointTitle, testID, gapLabel, gapBucketIds, partialBucketIds]);
    return { renderPlotOverlay };
}
