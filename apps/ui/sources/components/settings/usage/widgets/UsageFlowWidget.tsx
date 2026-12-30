import * as React from 'react';
import { useUsageFlowPlotPx } from './usageWidgetFirstRead';
import { useUsageAgentRecordingBuckets, usesUsageModelFlow } from './usageWidgetBatch';
import { UsageAccountingMetricSchema } from '@happier-dev/protocol/inputs/usageQuery';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import {
  HAPPIER_DATA_METRICS,
  HappierSeriesTrailingReadingContext,
  StackedSeriesChart,
  type HappierSeries,
} from '@happier-dev/plugin-ui/presentation';
import { useWidgetFrameBodyCaption } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { agentIdFromEngineKey, USAGE_MODEL_MIX_OTHER_KEY } from '@/sync/api/account/usageAnalytics';
import { t } from '@/text';
import { useUsageAgentColor, usageOtherColor, usageSeriesColor } from '../usageAccent';
import { formatUsageCalendarDate, resolveUsageShownCalendarRange } from '@/sync/domains/usage/usageCalendarPresentation';
import { usagePageCostCaption, usagePageCostTrend } from '../usageCostPresentation';
import { useUsageDrill } from '../usageDrill';
import { useUsageChartDetails } from './usageMountedControls';
import {
  usageMixSeries,
  usageVolumeSeries,
  usageSeriesValueFormatters,
  fillUsageTrendCalendar,
  usageSourceTimelineSeries,
  fillUsageMixCalendar,
  useUsageSeriesAreaInk,
  useUsageSeriesLens,
  usageSeriesGapLabel,
  type UsageSeriesChoice,
} from '../usageSeriesPresentation';
import {
  UsageAgentMark,
  UsageBodyInsufficient,
  UsageBodyNoUsage,
  UsageBodyReadFailed,
  isUsageReadFailed,
  UsageCoverageLine,
  usageAgentTitle,
  usageDimensionLabel,
  useUsageAnalyticsView,
  useUsagePluginTheme,
  type UsageBodyProps,
  isUsageReadOutstanding,
  UsageBodyReading,
  joinUsageCaption, useUsageCardCaptionFacts,
} from './usageBodyKit';
import { UsageRiverStyleBody } from './UsageChartStyleBodies';
import { projectUsageFlowModel } from './usageChartModels';


export type UsageFlowWidgetProps = UsageBodyProps & Readonly<{
  /** Each Agent's share of the period, said beside its name in the legend (the Recap report, lab urecap-M). */
  legendShares?: ReadonlyMap<string, string>;
}>;

export function UsageFlowWidget(props: UsageFlowWidgetProps) {
  const style = props.presentation?.style;
  if (style === 'agentRiver') return <UsageRiverStyleBody {...props} />;
  return <UsageFlowWidgetOriginal {...props} />;
}

/**
 * "Tokens over time": the period's flow stacked by Agent, or by model when the widget's own
 * breakdown asks for models. Money uses the same selected kind as the period and daily bars.
 */
function UsageFlowWidgetOriginal(props: UsageFlowWidgetProps) {
  const metric = UsageAccountingMetricSchema.parse(props.query.metric);
  const { theme } = useUnistyles();
  const agentColor = useUsageAgentColor();
  const chartTheme = useUsagePluginTheme();
  const view = useUsageAnalyticsView(props.slice, props.query);
  const areaInk = useUsageSeriesAreaInk();
  const byModel = usesUsageModelFlow(props.query.breakdown);
  const cost = metric === 'cost';
  const { valueFormatter: format, formattedReadings } = usageSeriesValueFormatters(metric, view?.pageCost.selection?.currency ?? 'USD');
  const accounting = cost ? view?.pageCost.accounting : props.slice.accounting;
  const range = React.useMemo(() => resolveUsageShownCalendarRange(props.query, props.slice.accounting?.coverage, props.slice.accounting, props.slice.accountingObservationRange),
    [props.query, props.slice.accounting, props.slice.accountingObservationRange]);
  const recordedBucketStarts = useUsageAgentRecordingBuckets(props.query);
  const { series: sourceSeries } = React.useMemo(() => usageSourceTimelineSeries({
    timeline: byModel ? accounting?.modelTimeline : accounting?.engineTimeline,
    range, coverage: props.slice.accounting?.coverage, recordedBucketStarts,
    metric, costSelection: view?.pageCost.selection ?? null,
    dimensionKey: byModel ? key => key : agentIdFromEngineKey,
    label: byModel ? (key, fallback) => usageDimensionLabel('model', key, fallback) : usageAgentTitle,
    color: (index, key) => key === USAGE_MODEL_MIX_OTHER_KEY ? usageOtherColor(theme)
      : byModel ? usageSeriesColor(theme, index) : agentColor(key),
    bucketLabel: startMs => formatUsageCalendarDate(startMs, props.query.timeZoneOffsetMinutes, { month: 'short', day: 'numeric' }),
  }), [byModel, accounting, range, recordedBucketStarts, props.slice.accounting?.coverage, view?.pageCost.selection, props.query, theme, agentColor]);
  const agentForSeries = React.useCallback((id: string) => sourceSeries.find(entry => entry.id === id)?.dimensionKey ?? id, [sourceSeries]);
  const mix = React.useMemo(() => {
    if (!view) return null;
    const source = byModel ? view.modelMix : view.agentMix;
    return range ? fillUsageMixCalendar(source, range, props.slice.accounting?.coverage, recordedBucketStarts) : source;
  }, [view, byModel, range, recordedBucketStarts, props.slice.accounting?.coverage]);
  // The period's own buckets decide whether there is a flow to draw; the drawing then leaves the unread ends off.
  const periodSeries = React.useMemo(
    () => {
      if (sourceSeries.length > 0) return sourceSeries;
      if (cost && view) {
        const trend = usagePageCostTrend(view.pageCost);
        return usageVolumeSeries(range ? fillUsageTrendCalendar(trend, range, props.slice.accounting?.coverage, recordedBucketStarts) : trend,
          'cost', t('usage.cost'), usageSeriesColor(theme, 0), props.query.timeZoneOffsetMinutes);
      }
      return mix ? usageMixSeries(mix, {
        label: (key, fallback) => key === USAGE_MODEL_MIX_OTHER_KEY ? t('usage.modelMix.other')
          : byModel ? usageDimensionLabel('model', key, fallback) : usageAgentTitle(key, fallback),
        color: (index, key) => key === USAGE_MODEL_MIX_OTHER_KEY ? usageOtherColor(theme)
          : byModel ? usageSeriesColor(theme, index) : agentColor(key),
        bucketLabel: startMs => formatUsageCalendarDate(startMs, props.query.timeZoneOffsetMinutes, { month: 'short', day: 'numeric' }),
      }) : [];
    },
    [mix, sourceSeries, cost, view, range, theme, agentColor, byModel, props.query, props.slice.accounting?.coverage, recordedBucketStarts],
  );
  // Volume buckets use seconds; the Agent/model sources and mix use milliseconds.
  const timeUnitMs = sourceSeries.length === 0 && cost ? 1_000 : 1;
  const flowPeriod = props.query.period;
  const { series, trailingReading, drawsPartial } = React.useMemo(() => {
    const flow = projectUsageFlowModel(periodSeries, range, Date.now(), timeUnitMs, flowPeriod);
    const label = t('session.transcriptNavigation.soFar');
    const labelPartial = (entries: typeof flow.drawn) => entries.map(entry => ({
      ...entry, points: entry.points.map(point => point.partial ? { ...point, annotation: label } : point),
    }));
    const drawsPartial = flow.drawn.some(entry => entry.points.at(-1)?.partial === true);
    const series = drawsPartial ? labelPartial(flow.drawn) : flow.drawn;
    const trailingReading = flow.trailingReading ? labelPartial(flow.trailingReading) : drawsPartial ? series : null;
    return { series, trailingReading, drawsPartial };
  }, [periodSeries, range, timeUnitMs, flowPeriod]);
  const { legendShares } = props;
  const keyedSeries = React.useMemo(() => legendShares ? series.map(entry => {
    const share = legendShares.get(agentForSeries(entry.id));
    return share === undefined ? entry : { ...entry, detail: share };
  }) : series, [legendShares, series, agentForSeries]);
  const hasChart = series.length > 0 && (cost || sourceSeries.length > 0 || mix?.hasData === true);
  // A running bucket draws with the buckets before it; alone it is one dot on an empty plot (VISUAL-344 D12), so the
  // running figure then stands with the "needs more history" line.
  // Recorded zeros are readings but no flow: fewer than two buckets with usage say the sentence (USAGE 346 D16).
  const plotsUsage = hasChart && usageFlowUsedBuckets(periodSeries) >= 2
    && (drawsPartial && usageFlowLongestRun(periodSeries) >= 2 || usageFlowHasShape(periodSeries));
  // A running figure stands beside the sentence only when it says some usage; "0 so far" says nothing.
  const runningTotal = !plotsUsage && trailingReading
    ? trailingReading.reduce((total, entry) => total + (entry.points.at(-1)?.y ?? 0), 0)
    : null;
  const sparseReading = runningTotal !== null && runningTotal > 0 ? runningTotal : null;
  const { period, basisSaid } = useUsageCardCaptionFacts(props.query);
  useWidgetFrameBodyCaption(joinUsageCaption(byModel ? t('usage.board.page.byModel') : t('usage.board.page.byAgent'), period,
    drawsPartial || sparseReading !== null ? t('session.transcriptNavigation.soFar') : null));
  // Choosing an Agent in the lens or the legend narrows the page's one filter row to it.
  const drill = useUsageDrill(props.query);
  const byAgent = !byModel && (!cost || sourceSeries.length > 0);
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
  const costCaption = cost && view ? usagePageCostCaption(view.pageCost, props.query.sources, basisSaid) : undefined;
  const gapLabel = usageSeriesGapLabel('tokens');
  const lens = useUsageSeriesLens({
    gapLabel,
    series,
    format,
    ...(costCaption ? { footer: costCaption } : {}),
    accentColor: theme.colors.text.primary,
    ...(drillable ? { choice, agentFilterGranularity: range?.granularity ?? props.query.granularity } : {}),
    testID: `${props.testID}.lens`,
  });
  const details = useUsageChartDetails(t(`usage.widgets.${props.id}`), hasChart);
  // The plot takes what the frame declares after its chrome, decided before the first paint (sweep 1110 #9).
  const height = useUsageFlowPlotPx();
  if ((series.length === 0 || (!cost && !sourceSeries.length && !mix?.hasData)) && isUsageReadOutstanding(props.slice, ['accounting']))
    return <UsageBodyReading testID={`${props.testID}.loading`} shape={{ kind: 'chart', plotPx: height }}
      waitingOn={{ slice: props.slice, sources: ['accounting'] }} />;
  if ((series.length === 0 || (!cost && !sourceSeries.length && !mix?.hasData)) && isUsageReadFailed(props.slice, ['accounting']))
    return <UsageBodyReadFailed slice={props.slice} sources={['accounting']} testID={props.testID} onRetry={props.model.refresh} />;
  // A period that recorded nothing says so, like the daily bars beside it; "needs more history" is for real but thin usage.
  if (props.slice.accounting?.totals.eventCount === 0)
    return <UsageBodyNoUsage slice={props.slice} testID={props.testID} onRetry={props.model.refresh} />;
  // Two or three recorded buckets among unread ones have no shape to follow: drawn, they are one stray stroke beside the
  // daily bars that already show them. The flow waits for a stretch of recorded usage (USAGE-ACCEPT 1118 #13).
  const needsMoreHistory = !plotsUsage ? (
    <UsageBodyInsufficient
      testID={`${props.testID}.empty`}
      title={t('usage.board.page.flowEmptyTitle')}
      reason={t('usage.board.page.flowEmptyReason')}
    />
  ) : null;
  if (needsMoreHistory && sparseReading === null) return needsMoreHistory;
  const chart = (
    <StackedSeriesChart
      {...details}
      testID={`${props.testID}.chart`}
      theme={chartTheme}
      label={cost ? t('usage.cost') : t('usage.tokens')}
      series={keyedSeries}
      coordinateFormatter={(x) => formatUsageCalendarDate(x * timeUnitMs, props.query.timeZoneOffsetMinutes,
        range?.granularity === 'hour' ? { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' } : undefined)}
      variant="area"
      size="full"
      viewportHeight={height}
      {...areaInk}
      plotInset={2}
      scaleGutter={HAPPIER_DATA_METRICS.scaleGutterPx}
      showGrid={plotsUsage}
      showScaleValues={plotsUsage}
      showLegend={plotsUsage}
      {...(sparseReading !== null ? {
        renderFrame: () => needsMoreHistory,
        summary: `${format(sparseReading)} · ${t('session.transcriptNavigation.soFar')}`,
      } : {})}
      {...(!byAgent
        ? {}
        : {
            leads: Object.fromEntries(
              series
                .filter((entry) => entry.id !== USAGE_MODEL_MIX_OTHER_KEY)
                .map((entry): [string, React.ReactNode] => [
                  entry.id,
                  <UsageAgentMark key={entry.id} agentId={agentForSeries(entry.id)} serverId={props.serverId} size={12} />,
                ]),
            ),
          })}
      valueFormatter={format}
      formattedReadings={formattedReadings}
      unknownLabel={'—'}
      // The breaks at unrecorded days carry the daily bars' hatch and the same key entry (78 N10).
      gapLabel={gapLabel}
      showReadout={false}
      valuesLabel={t('usage.showAll')}
      valuesCollapseLabel={t('usage.showLess')}
      {...lens}
      {...(drillable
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
        : {})}
    />
  );
  return (
    <View style={{ gap: theme.space.s10 }} testID={`${props.testID}.flow`}>
      <HappierSeriesTrailingReadingContext.Provider value={trailingReading}>{chart}</HappierSeriesTrailingReadingContext.Provider>
      <UsageCoverageLine
        slice={props.slice}
        sources={['accounting']}
        onRetry={props.model.refresh}
        testID={`${props.testID}.coverage`}
      />
    </View>
  );
}

/** The fewest recorded buckets in a row that draw as a flow; the chart draws shorter runs as a lone line. */
const USAGE_FLOW_MIN_RUN = 4;

/** The longest stretch of consecutive buckets that carry a recorded value. */
function usageFlowLongestRun(series: readonly Readonly<{ points: readonly Readonly<{ y: number | null }>[] }>[]): number {
  const length = Math.max(0, ...series.map(entry => entry.points.length));
  let longest = 0;
  let run = 0;
  for (let index = 0; index < length; index += 1) {
    run = series.some(entry => entry.points[index]?.y != null) ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  return longest;
}

/** How many buckets carry usage (a value above zero) in any series. */
function usageFlowUsedBuckets(series: readonly Readonly<{ points: readonly Readonly<{ y: number | null }>[] }>[]): number {
  const length = Math.max(0, ...series.map(entry => entry.points.length));
  let used = 0;
  for (let index = 0; index < length; index += 1) if (series.some(entry => (entry.points[index]?.y ?? 0) > 0)) used += 1;
  return used;
}

/** A flow has a shape once some stretch of consecutive buckets carries a recorded value (all of them when the period is shorter). */
function usageFlowHasShape(series: readonly Readonly<{ points: readonly Readonly<{ y: number | null }>[] }>[]): boolean {
  const length = Math.max(0, ...series.map(entry => entry.points.length));
  // Fewer than two buckets never make a line, whatever the period's length.
  return usageFlowLongestRun(series) >= Math.max(2, Math.min(USAGE_FLOW_MIN_RUN, length));
}
