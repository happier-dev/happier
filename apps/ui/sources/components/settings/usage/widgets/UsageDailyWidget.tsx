import * as React from 'react';
import { useUsageAgentRecordingBuckets } from './usageWidgetBatch';
import { dailyShowsPeak, useUsageDailyChartShape, useUsageReadingIdentity } from './usageWidgetFirstRead';
export { useUsageDailyChartShape };
import { View } from 'react-native';
import { UsageAccountingMetricSchema, getUsageQueryKey } from '@happier-dev/protocol/inputs/usageQuery';
import { useUnistyles } from 'react-native-unistyles';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';
import { resolveUsageCalendarInstant } from '@happier-dev/protocol/usage/usageCalendar';
import {
  HAPPIER_FRESHNESS_LINE_METRICS,
  UsageDailyChart,
  type HappierSeries,
} from '@happier-dev/plugin-ui/presentation';
import { useWidgetFrameBodyCaption } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { useWidgetFrameBodySpareRoom } from '@/components/widgets/frame/widgetFrameBody';
import { WidgetSummary, useWidgetSummaryHeightPx } from '@/components/widgets/frame/WidgetSummary';
import { useDeviceType } from '@/utils/platform/responsive';
import { t } from '@/text';
import { agentIdFromEngineKey, USAGE_MODEL_MIX_OTHER_KEY } from '@/sync/api/account/usageAnalytics';
import { useUsageAgentColor, usageOtherColor, usageSignatureAccent } from '../usageAccent';
import { formatUsageCalendarDate, formatUsageWeeklyBucketLabel, resolveUsageShownCalendarRange } from '@/sync/domains/usage/usageCalendarPresentation';
import { isMonetaryUsageFact, resolveUsagePageCostSelectionMode } from '@happier-dev/protocol/usage/usageCostFacts';
import { formatUsageCost } from '@/utils/format/usageNumbers';
import { readUsageAppCallsEnvironmentIds } from '@/sync/domains/usage/usageAppCallsSource';
import { usageCostKindPhrase, usageHasRecordedUnpricedCost, usagePageCostCaption, usagePageCostTrend } from '../usageCostPresentation';
import { useUsageDrill } from '../usageDrill';
import { useUsageWidgetPageHasCoverageDetail } from './usageWidgetPageContext';
import { useUsageChartDetails } from './usageMountedControls';
import { usageSeriesTitle } from './usageChartLabels';
import {
  fillUsageMixCalendar,
  fillUsageTrendCalendar,
  usageAxisTicks,
  usageDailyBarGeometry,
  usageSeriesValueFormatters,
  usageVolumeSeries, usageMixSeries,
  usageSourceTimelineSeries,
  useUsageSeriesLens,
  usageSeriesGapLabel,
  projectUsageBucketCoverageMarks,
  useUsageSeriesMotion,
  type UsageSeriesChoice,
} from '../usageSeriesPresentation';
import {
  UsageAgentMark,
  UsageCoverageLine,
  usageAgentTitle,
  usagePeriodPhrase,
  useUsageAnalyticsView,
  useUsagePluginTheme,
  type UsageBodyProps,
  isUsageCoverageFailure,
  readUsageCoverageGaps,
  usageCoverageLineMode,
  usageCoverageSummary,
  UsageBodyNoUsage,
  UsageBodyNoUsageLine,
  joinUsageCaption, useUsageCardCaptionFacts,
  useUsagePageLayoutId,
} from './usageBodyKit';


/**
 * "Daily usage": the period's buckets stacked by Agent when per-Agent tokens are known, otherwise one
 * accent series. Source partitions use the accounting timeline when the producer supplies them.
 */
export function UsageDailyWidget(props: UsageBodyProps) {
  const { theme } = useUnistyles();
  const agentColor = useUsageAgentColor();
  const chartTheme = useUsagePluginTheme();
  const view = useUsageAnalyticsView(props.slice, props.query);
  const presentation = useWidgetPresentation();
  const layoutId = useUsagePageLayoutId();
  const phone = useDeviceType() === 'phone';
  const metric = UsageAccountingMetricSchema.parse(props.query.metric);
  const currency = view?.pageCost.selection?.currency ?? 'USD';
  const { valueFormatter: format, formattedReadings } = React.useMemo(
    () => usageSeriesValueFormatters(metric, currency),
    [metric, currency],
  );
  // The query's own calendar: a quiet day keeps its place on the axis instead of vanishing.
  const coverage = props.slice.accounting?.coverage;
  const range = React.useMemo(() => resolveUsageShownCalendarRange(props.query, coverage, props.slice.accounting, props.slice.accountingObservationRange),
    [props.query, coverage, props.slice.accounting, props.slice.accountingObservationRange]);
  const bucketLabel = React.useCallback(
    (startMs: number) => range?.granularity === 'week' ? formatUsageWeeklyBucketLabel(startMs, range)
      : formatUsageCalendarDate(
        startMs,
        props.query.timeZoneOffsetMinutes,
        props.query.granularity === 'hour'
          ? { hour: 'numeric' }
          : props.query.granularity === 'month'
            ? { month: 'short', year: '2-digit' }
            : { month: 'short', day: 'numeric' },
      ),
    [range, props.query.granularity, props.query.timeZoneOffsetMinutes],
  );
  const recordedBucketStarts = useUsageAgentRecordingBuckets(props.query);
  const { series: sourceSeries, bucketFacts } = React.useMemo(() => usageSourceTimelineSeries({
    timeline: metric === 'cost' ? view?.pageCost.accounting.engineTimeline : props.slice.accounting?.engineTimeline,
    range, coverage, recordedBucketStarts, metric, costSelection: view?.pageCost.selection ?? null, collectBucketFacts: true,
    dimensionKey: agentIdFromEngineKey, label: usageAgentTitle,
    color: (_index, key) => key === USAGE_MODEL_MIX_OTHER_KEY ? usageOtherColor(theme) : agentColor(key), bucketLabel,
  }), [props.slice.accounting?.engineTimeline, view?.pageCost, range, coverage, recordedBucketStarts, metric, theme, agentColor, bucketLabel]);
  const byAgent = sourceSeries.length > 0 || (metric === 'tokens' && view?.agentMix.hasData === true);
  const agentForSeries = React.useCallback((id: string) => sourceSeries.find(entry => entry.id === id)?.dimensionKey ?? id, [sourceSeries]);
  const pageCost = view?.pageCost;
  const costTrend = React.useMemo(() => metric === 'cost' && pageCost ? usagePageCostTrend(pageCost, true) : null, [metric, pageCost]);
  const series = React.useMemo<readonly HappierSeries[]>(() => {
    if (!view) return [];
    if (sourceSeries.length > 0) {
      if (metric !== 'cost') return sourceSeries;
      // Daily cost says what each Agent's bars add up to beside its name (lab `d2views` COST), as far as the series owner claims it.
      return sourceSeries.map(entry => entry.costTotal ? { ...entry, detail: `${entry.costTotal.bound === 'at_least' ? `${t('usage.board.page.atLeast')} ` : ''}${
        formatUsageCost(entry.costTotal.amount, currency)}` } : entry);
    }
    if (byAgent) {
      const mix = range ? fillUsageMixCalendar(view.agentMix, range, coverage, recordedBucketStarts) : view.agentMix;
      return usageMixSeries(mix, {
        label: (key, fallback) => key === USAGE_MODEL_MIX_OTHER_KEY ? t('usage.modelMix.other') : usageAgentTitle(key, fallback),
        color: (_index, key) => key === USAGE_MODEL_MIX_OTHER_KEY ? usageOtherColor(theme) : agentColor(key),
        bucketLabel,
        detail: key => format(key.totalTokens),
      });
    }
    const trend = costTrend ?? view.trend;
    return usageVolumeSeries(
      range ? fillUsageTrendCalendar(trend, range, coverage, recordedBucketStarts) : trend,
      metric,
      metric === 'cost' ? t('usage.cost') : t('usage.tokens'),
      usageSignatureAccent(theme),
      props.query.timeZoneOffsetMinutes,
    ).map(entry => ({ ...entry, points: entry.points.map(point => ({ ...point, label: bucketLabel(Number(point.x) * 1000) })) }));
  }, [view, byAgent, sourceSeries, metric, theme, agentColor, format, range, coverage, recordedBucketStarts, bucketLabel, props.query.timeZoneOffsetMinutes, currency, costTrend]);
  const leads = React.useMemo(
    () =>
      byAgent
        ? Object.fromEntries(
            series
              .filter((entry) => entry.id !== USAGE_MODEL_MIX_OTHER_KEY)
              .map((entry): [string, React.ReactNode] => [
                entry.id,
                <UsageAgentMark key={entry.id} agentId={agentForSeries(entry.id)} serverId={props.serverId} size={12} />,
              ]),
          )
        : undefined,
    [byAgent, series, agentForSeries, props.serverId],
  );
  const count = series[0]?.points.length ?? 0;
  // A period change morphs: the days that stay keep their bars, the days that join rise in.
  const motion = useUsageSeriesMotion(count, 'bucket', JSON.stringify(['usage_daily', props.serverId, getUsageQueryKey(props.query)]));
  // Choosing an Agent in the lens or the legend narrows the page's one filter row to it.
  const drill = useUsageDrill(props.query);
  const drillable = byAgent && drill.available('agents');
  const choice = React.useCallback(
    (seriesId: string): UsageSeriesChoice | null => {
      if (!drillable || seriesId === USAGE_MODEL_MIX_OTHER_KEY) return null;
      const agentId = agentForSeries(seriesId);
      const selected = drill.selected('agents', agentId);
      const name = usageAgentTitle(agentId);
      return {
        selected,
        pressLabel: selected
          ? t('usage.board.page.drillRemove', { name })
          : t('usage.board.page.drillFilterTo', { name }),
        onPress: (callerContext, invocation) => drill.toggle('agents', agentId, callerContext, invocation),
      };
    },
    [drill, drillable, agentForSeries],
  );
  const { basisSaid } = useUsageCardCaptionFacts(props.query);
  const costCaption = metric === 'cost' && view ? usagePageCostCaption(view.pageCost, props.query.sources, basisSaid) : undefined;
  const excludedCost = React.useMemo(() => {
    const selection = metric === 'cost' ? pageCost?.selection : null;
    if (!selection) return [];
    const mode = resolveUsagePageCostSelectionMode(selection);
    return [...new Set((props.slice.costFactTotals ?? []).flatMap(fact =>
      fact.currency !== selection.currency && fact.amountUsd !== null && isMonetaryUsageFact(fact)
        && (mode === 'auto' || fact.kind === mode) ? [formatUsageCost(fact.amountUsd, fact.currency)] : []))];
  }, [metric, pageCost, props.slice.costFactTotals]);
  const gapLabel = usageSeriesGapLabel(metric);
  // The lab's typical-day box compares today's observed total with the mean of known,
  // completed active days. It is neither a forecast nor a distribution/confidence band.
  const { partialIds, hatchIds, currentBucketId, ...dailyContext } = React.useMemo(() => {
    const empty = { reference: undefined, barRanges: [], bucketShading: [], currentBucketId: null };
    const incompleteTrend = metric === 'cost'
      ? costTrend?.filter(point => point.partialCost)
      : view?.trend.filter(point => point.tokensFromParts);
    const incompleteTrendStarts = new Set(incompleteTrend?.map(point => point.timestamp * 1000));
    // Hatching describes a witnessed absence of price, distinct from a missing selected basis or an unread slot.
    const unpricedStarts = byAgent ? bucketFacts?.unpricedBucketStarts : new Set(costTrend
      ?.filter(point => usageHasRecordedUnpricedCost(point.reportCount, point.costUnavailableReason))
      .map(point => point.timestamp * 1000));
    const buckets = (series[0]?.points ?? []).flatMap((point, index) => {
      if (typeof point.x !== 'number' || !Number.isFinite(point.x)) return [];
      const startMs = byAgent ? point.x : point.x * 1000;
      const values = series.map(entry => entry.points[index]?.y);
      const complete = !bucketFacts?.incompleteBucketStarts.has(startMs) && !incompleteTrendStarts.has(startMs)
        && values.every(value => typeof value === 'number' && Number.isFinite(value));
      const total = complete
        ? values.reduce<number>((sum, value) => sum + (value ?? 0), 0) : null;
      const gap = metric === 'cost' ? unpricedStarts?.has(startMs) === true : values.every(value => value == null);
      const partial = !complete && values.some(value => typeof value === 'number' && Number.isFinite(value));
      return [{ id: point.id, startMs, total, gap, partial }];
    });
    const peak = {
      peakEligibleBucketIds: buckets.filter(bucket => bucket.total !== null).map(bucket => bucket.id),
      gapBucketIds: buckets.filter(bucket => bucket.gap).map(bucket => bucket.id),
      ...projectUsageBucketCoverageMarks(buckets),
    };
    if (props.query.granularity !== 'day') return { ...empty, ...peak };
    const now = Date.now();
    const days = buckets.map(bucket => ({ ...bucket, ...resolveUsageCalendarInstant(bucket.startMs, props.query.timeZoneOffsetMinutes) }));
    const bucketShading = days.filter(bucket => bucket.weekday === 0 || bucket.weekday === 6)
      .map(bucket => ({ bucketId: bucket.id }));
    const completed = days.filter(bucket => bucket.bucketEndMs <= now
      && (!range || ((range.startMs ?? bucket.bucketStartMs) <= bucket.bucketStartMs && range.endMs >= bucket.bucketEndMs))
      && bucket.total !== null && Number.isFinite(bucket.total) && bucket.total > 0);
    const current = days.find(bucket => bucket.bucketStartMs <= now && now < bucket.bucketEndMs);
    const currentBucketId = current?.id ?? null;
    if (completed.length === 0) return { ...empty, ...peak, bucketShading, currentBucketId };
    const value = completed.reduce((sum, bucket) => sum + bucket.total! / completed.length, 0);
    const reference = { value, label: t('usage.board.page.average') };
    const barRanges = current?.total !== null && current?.total !== undefined && current.total < value
      ? [{ bucketId: current.id, lower: current.total, upper: value, label: reference.label }] : [];
    return { reference, barRanges, bucketShading, currentBucketId, ...peak };
  }, [series, byAgent, range, props.query.granularity, props.query.timeZoneOffsetMinutes, metric, bucketFacts, costTrend, view?.trend]);
  const weekly = range?.granularity === 'week';
  const axisTicks = React.useMemo(() => {
    const starts = series[0]?.points.map((point) => typeof point.x === 'number' ? (byAgent ? point.x : point.x * 1000) : null) ?? [];
    // A week's axis tick is the date it starts on (a clipped first week: the period's first day). Its "partial week"
    // reading stays with the bar's exact value; on the axis it would crowd the ticks beside it.
    const labels = series[0]?.points.map((point, index) => weekly && range && starts[index] !== null
      ? formatUsageCalendarDate(Math.max(starts[index]!, range.startMs ?? starts[index]!), props.query.timeZoneOffsetMinutes, { month: 'short', day: 'numeric' })
      : point.label ?? '') ?? [];
    const lastStart = starts[labels.length - 1] ?? null;
    const now = Date.now();
    // The still-running day is named for what it is. A running week keeps its date: "This week" wraps under its bar.
    const running = props.query.granularity === 'day' && lastStart !== null && now >= lastStart && now - lastStart < 24 * 60 * 60 * 1000;
    return usageAxisTicks(labels, running ? t('usage.today') : undefined);
  }, [series, metric, byAgent, props.query.granularity, props.query.timeZoneOffsetMinutes, weekly, range]);
  const measure = `${metric === 'cost' ? t('usage.cost') : t('usage.tokens')} · ${usagePeriodPhrase(props.query)}`;
  // The card is named for the bars it draws ("Weekly usage" for a year, "Hourly usage" for Today, "Daily usage" for
  // days), never a bucket it does not draw (USAGE-ACCEPT 1121 #16, N1, J-B78); before the read the catalog's
  // bucket-neutral name stands. A name the person gave the widget still wins at the frame.
  const seriesTitle = usageSeriesTitle(range?.granularity ?? props.query.granularity, metric);
  useUsageReadingIdentity(seriesTitle);
  // The frame's quiet line and the chart's own label say the same thing (lab d2views "Tokens by agent · last 30 days").
  const caption = byAgent ? `${metric === 'cost' ? t('usage.cost') : t('usage.tokens')} ${t('usage.board.page.byAgent')} · ${usagePeriodPhrase(props.query)}` : measure;
  const details = useUsageChartDetails(t(`usage.widgets.${props.id}`), Boolean(view && count > 0));
  const compact = presentation?.size === 'small' || presentation?.size === 'wide';
  const shape = useUsageDailyChartShape();
  // A period that recorded nothing says so once, rather than drawing its days as unrecorded on a 0-to-0 axis. An empty
  // population is a measured 0 (its totals are zeros and no read reported a gap): beside a partner the card draws its
  // days as the flat week they are, so it holds its plot instead of one line over blank room. A phone keeps the line.
  const accounting = props.slice.accounting;
  const nothingRecorded = accounting?.totals.eventCount === 0;
  const measuredZeroWeek = nothingRecorded && !phone && !compact && count > 0 && accounting?.totals.tokens.total === 0
    && (accounting.coverage?.reasons.length ?? 0) === 0;
  // Its days are flat zeros, so none is marked "not recorded".
  const gapBucketIds = measuredZeroWeek ? NO_GAP_BUCKETS : dailyContext.gapBucketIds;
  // The one verdict on whether this body draws its chart or a state in the chart's place.
  const drawsChart = Boolean(view) && count > 0 && (!nothingRecorded || measuredZeroWeek);
  // Beside a taller card the bars grow to the row instead of leaving a void under the legend (78 N8). The room is
  // drawn below the body's own flow height, so the band stays its partner's and shrinks with it. A state, a phone or a
  // compact chart draws none of it, so it never asks the frame to measure the band.
  const fill = useWidgetFrameBodySpareRoom(drawsChart && !phone && !compact);
  const height = shape.plotPx + fill;
  const lens = useUsageSeriesLens({
    gapLabel,
    gapBucketIds,
    partialBucketIds: partialIds,
    series,
    format,
    accentColor: theme.colors.text.primary,
    ...(costCaption ? { footer: costCaption } : {}),
    ...(drillable ? { choice, agentFilterGranularity: range?.granularity ?? props.query.granularity } : {}),
    testID: `${props.testID}.lens`,
  });
  // The bucket owns the annotation once across the stack. Exact values and the plot
  // can both read it while the peak and average use only complete buckets.
  const drawnSeries = React.useMemo(() => series.map((entry, index) => ({
    ...entry,
    points: entry.points.map(point => ({
      ...point,
      // Keep the timestamp as identity and share the axis's formatted date with exact values.
      x: point.label ?? bucketLabel(byAgent ? Number(point.x) : Number(point.x) * 1000),
      y: measuredZeroWeek ? point.y ?? 0 : point.y,
      ...(index === 0 && partialIds.has(point.id) ? { annotation: t('usage.board.charts.coveragePartialShort') } : {}),
    })),
  })), [series, bucketLabel, byAgent, measuredZeroWeek, partialIds]);
  // Home's Wide 30-day card is the lab's skyline: the running day's total leads beside it, like every Home card's figure.
  const skyline = layoutId !== 'overview' && layoutId !== 'coach'
    && presentation?.size === 'wide' && props.query.granularity === 'day' && count === 30;
  const todayIndex = skyline && currentBucketId !== null ? (series[0]?.points.findIndex(point => point.id === currentBucketId) ?? -1) : -1;
  const today = todayIndex < 0 ? null : series.reduce<number | null>((sum, entry) => {
    const value = entry.points[todayIndex]?.y;
    return typeof value === 'number' && Number.isFinite(value) ? (sum ?? 0) + value : sum;
  }, null);
  // A compact card is a fixed room: its chart, with the lines under its plot, takes what the figure over it (a phone
  // has no room for the two side by side) and the coverage note leave. A phone's card has no line for that note under
  // the figure, so its caption says it; a failed read keeps its own line, with its Retry.
  const figureOverChart = skyline && phone && today !== null;
  // Open there, the exact values take the figure's room too: under it they would show one day at a time.
  const valuesOverFigure = figureOverChart && details.valuesExpanded;
  const figurePx = useWidgetSummaryHeightPx(figureOverChart ? { unit: true, sentence: false, hairline: false } : null);
  const pageHasCoverageDetail = useUsageWidgetPageHasCoverageDetail();
  const coverageGaps = props.coveragePresentation === 'elsewhere' ? [] : readUsageCoverageGaps(props.slice, COVERAGE_SOURCES);
  const saysCoverage = usageCoverageLineMode(coverageGaps, pageHasCoverageDetail) !== 'hidden';
  const coverageInCaption = saysCoverage && figureOverChart && !coverageGaps.some(isUsageCoverageFailure);
  const showsCoverage = saysCoverage && !coverageInCaption;
  const chartCurrency = drawsChart && excludedCost.length > 0 ? pageCost?.selection?.currency : undefined;
  const exclusion = drawsChart && excludedCost.length > 0
    ? t('usage.board.page.chartExcludesAmounts', { amounts: excludedCost.join(' · ') }) : undefined;
  // The skyline's figure says what it counts and its axis how far back it goes, so only an exception is captioned.
  useWidgetFrameBodyCaption(joinUsageCaption(chartCurrency, exclusion, skyline && today !== null ? null : caption,
    coverageInCaption && usageCoverageSummary(props.slice, COVERAGE_SOURCES)));
  const compactRoomPx = compact ? presentation?.geometry?.height : undefined;
  const fitHeight = compactRoomPx === undefined ? undefined
    : Math.max(1, compactRoomPx - (showsCoverage ? theme.space.s10 + HAPPIER_FRESHNESS_LINE_METRICS.minHeightPx : 0) - (figureOverChart && !valuesOverFigure ? figurePx + theme.space.s8 : 0));
  if (!drawsChart)
    // Until the first read answers, the body holds the settled chart's shape (its plot, axis and legend room).
    return <UsageBodyNoUsage slice={props.slice} testID={props.testID} readingShape={shape} onRetry={props.model.refresh}
      {...(presentation && presentation.size !== 'small' ? { scene: 'noNotes' as const } : {})} />;
  const chart = (
    <UsageDailyChart theme={chartTheme} gap={theme.space.s10} testID={props.testID} chart={{
        ...details,
        label: joinUsageCaption(seriesTitle, chartCurrency, exclusion, caption) || seriesTitle,
        series: drawnSeries,
        size: compact ? 'tile' : 'full',
        viewportHeight: height,
        ...(fitHeight === undefined ? {} : { fitHeight }),
        ...usageDailyBarGeometry(count),
        ...(skyline ? { barDotColumns: { currentBucketId } } : {}),
        axisTicks,
        ...(leads ? { leads } : {}),
        // Money scales to the data: a small-data week's $0.002 days stand as bars, never flattened under a cent floor
        // (USAGE-ACCEPT #13). An all-zero week still rests at the chart's own empty baseline.
        ...(metric === 'cost' ? {} : { minimumMaximum: 1 }),
        showScaleValues: !measuredZeroWeek,
        showPeakValue: !measuredZeroWeek && dailyShowsPeak(phone, compact),
        showLegend: !compact && !measuredZeroWeek && (series.length > 1 || dailyContext.gapBucketIds.length > 0 || hatchIds.length > 0),
        gapLabel,
        // Hatch the partial minority; the exact values still explain individual partial days.
        partialBucketIds: hatchIds,
        partialLabel: t('usage.board.charts.coveragePartialShort'),
        // The flat days of a measured empty period say why they are flat, over the plot (VISUAL-344 D10).
        ...(measuredZeroWeek ? { renderFrame: (visual: React.ReactNode) => <View>
          {visual}
          <View pointerEvents="box-none" style={zeroWeekLineStyle}>
            <UsageBodyNoUsageLine slice={props.slice} testID={props.testID} replacesContent={false} />
          </View>
        </View> } : {}),
        ...dailyContext,
        gapBucketIds,
        ...motion,
        unknownLabel: '—',
        showReadout: false,
        valuesLabel: t('usage.showAll'),
        valuesCoordinateLabel: t('usage.board.charts.dayColumn'),
        valuesCollapseLabel: t('usage.showLess'),
        valueFormatter: format,
        formattedReadings,
        ...lens,
        ...(drillable
          ? {
              onSeriesPress: (seriesId: string) => {
                choice(seriesId)?.onPress();
              },
              seriesPressLabel: (entry: HappierSeries) =>
                choice(entry.id)?.pressLabel ?? null,
              selectedSeriesIds: series
                .filter((entry) => drill.selected('agents', agentForSeries(entry.id)))
                .map((entry) => entry.id),
            }
          : {}),
      }} footer={!showsCoverage ? undefined : <UsageCoverageLine
        slice={props.slice}
        sources={COVERAGE_SOURCES}
        onRetry={props.model.refresh}
        testID={`${props.testID}.coverage`}
      />} />
  );
  return (
    <View testID={`${props.testID}.drawn`} style={fill > 0 ? { marginBottom: -fill } : undefined}>
      {skyline && today !== null ? (
        // A phone has no room for the skyline beside its figure: the figure stands over it.
        <View style={phone ? { gap: theme.space.s8 } : { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s24 }}>
          {valuesOverFigure ? null : <View style={phone ? null : { flex: 1, minWidth: 0 }}>
            <WidgetSummary testID={`${props.testID}.summary`} hairline={false} figure={format(today)}
              unit={metric === 'cost' ? joinUsageCaption(t('usage.today'),
                pageCost?.selection && usageCostKindPhrase(pageCost.selection.kind, readUsageAppCallsEnvironmentIds(props.query.sources) !== null),
                currentBucketId !== null && partialIds.has(currentBucketId) && t('usage.board.charts.coveragePartialShort'),
              ) || undefined : t('usage.board.page.tokensToday')} />
          </View>}
          <View style={phone ? null : { flex: 2, minWidth: 0 }}>{chart}</View>
        </View>
      ) : chart}
    </View>
  );
}

const NO_GAP_BUCKETS: readonly string[] = [];
const COVERAGE_SOURCES: readonly string[] = ['accounting'];

/** The empty period's line stands at the top of its flat plot, so the held room does not move. */
const zeroWeekLineStyle = { position: 'absolute', top: 0, left: 0, right: 0 } as const;
