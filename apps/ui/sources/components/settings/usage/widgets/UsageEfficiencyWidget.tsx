import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';
import {
  CompositionStrip,
  ChartDatum,
  formatHappierDataExactShare,
  formatHappierDataExactValue,
  HappierDataMetric,
  UsageChartValues,
} from '@happier-dev/plugin-ui/presentation';
import { ChartTooltip } from '@/components/ui/charts';
import { Text } from '@/components/ui/text/Text';
import { useWidgetFrameBodyCaption } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { useDeviceType } from '@/utils/platform/responsive';
import {
  formatTokenCount,
  formatTokenCountLong,
  formatUsageCost,
} from '@/utils/format/usageNumbers';
import { t } from '@/text';
import { usageSeriesColor } from '../usageAccent';
import { usagePageCostCaption } from '../usageCostPresentation';
import { readUsageCoverageTotalBound } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { usageComparison } from '../usageComparisonPresentation';
import { usageChartValuesLabels } from './usageChartHost';
import {
  usageCompositionSegments,
  usageCompositionShareLabel,
} from '../usageCompositionPresentation';
import {
  isUsageReadOutstanding,
  UsageBodyInsufficient,
  UsageBodyReading,
  UsageCoverageLine,
  useUsageAnalyticsView,
  useUsageComparisonCost,
  useUsagePluginTheme,
  type UsageBodyProps,
  UsageBodyNoUsage,
  UsageBodyNothingYet,
  joinUsageCaption, useUsageCardCaptionFacts,
} from './usageBodyKit';
import { useUsageWidgetPageNothingRecorded } from './usageWidgetBatch';
import { usageEfficiencyStyles } from './usageBodyReadingRoom';

/** A narrow mix's legend: the strip's own key layout (one entry a row), never a page-local legend. */
const MIX_KEY_LEGEND = { legend: 'compact', layout: 'key' } as const;
/** With room, the entries run on in one line, each with its bold share (lab d2views `efficiency`); amounts stay in Exact values. */
const MIX_FLOW_LEGEND = { legend: 'compact', layout: 'flow' } as const;
/** A segment's colour is a height:100% fill, so its tooltip trigger fills the segment or the strip paints only its track. */
const MIX_SEGMENT_TRIGGER_STYLE = { flex: 1 } as const;

/** Below this width the mix's legend is the strip's key, one entry a row. */
const KEY_LEGEND_BELOW_PX = 360;
/** From this width the figures share one row (a full-width band); narrower, they pair up two a row. */
const ALL_ACROSS_FROM_PX = 720;

function selectEfficiencyPerMergedPr({ query, slice }: Pick<UsageBodyProps, 'query' | 'slice'>, costUsd: number | null) {
  const session = query.session;
  if (typeof session === 'string' || session?.length === 1) return null;
  const merged = slice.workSummary?.mergedPrCount ?? null;
  return { merged, costUsd: merged !== null && merged > 0 && costUsd !== null ? costUsd / merged : null };
}

/**
 * "Efficiency": cache hit rate and cost per million tokens beside the token mix they come from.
 * Ratios need their basis; without one the fact is absent rather than a misleading zero.
 */
export function UsageEfficiencyWidget(props: UsageBodyProps) {
  // The legend, table and tooltip keep the word for an unknown cell; an unknown figure gets no slot.
  const unknownValue = t('usage.board.plans.cellUnknown');
  const { theme } = useUnistyles();
  const chartTheme = useUsagePluginTheme();
  const view = useUsageAnalyticsView(props.slice, props.query);
  const previousPerMtok = useUsageComparisonCost(props.slice, props.query.costBasis, view?.pageCost.selection, 'perMtok');
  const presentation = useWidgetPresentation();
  const phone = useDeviceType() === 'phone';
  const pageNothingRecorded = useUsageWidgetPageNothingRecorded();
  const { period, basisSaid } = useUsageCardCaptionFacts(props.query);
  useWidgetFrameBodyCaption(joinUsageCaption(period));
  // The same exact legend either way; only the picture changes with the room there is. A phone draws the bar the desktop
  // draws, its legend one entry a row (82C Costs #3); only a tile, too small for a readable bar, keeps the dot waffle.
  const keyLegend =
    phone ||
    presentation?.footprint.width === 'compact' ||
    (presentation?.geometry?.width ?? Number.POSITIVE_INFINITY) <
      KEY_LEGEND_BELOW_PX;
  const waffle = presentation?.size === 'small';
  const cellStyle = !phone && (presentation?.geometry?.width ?? 0) >= ALL_ACROSS_FROM_PX
    ? usageEfficiencyStyles.cellInRow
    : usageEfficiencyStyles.cell;
  if (!view) {
    // Its ratios beside the mix they come from: the skeleton holds that shape while the read answers.
    if (isUsageReadOutstanding(props.slice, ['accounting'])) return <UsageBodyReading testID={`${props.testID}.loading`} shape={{ kind: 'mix' }} />;
    return <UsageBodyNoUsage slice={props.slice} testID={props.testID} onRetry={props.model.refresh} />;
  }
  const { composition, efficiency } = view;
  const breakdownCaption = composition.total !== null && composition.total !== view.hero.totalTokens
    ? t('usage.board.page.tokensWithBreakdown', { tokens: formatTokenCount(composition.total) }) : null;
  const perMtokComparison = usageComparison(efficiency.costPerMtokUsd, previousPerMtok, {
    // Only priced tokens count in this rate, so a model without a price leaves it exact.
    current: readUsageCoverageTotalBound(props.slice.accounting?.coverage, 'tokens'),
    previous: readUsageCoverageTotalBound(props.slice.comparison?.accounting?.coverage, 'tokens'),
  }, true);
  const costCaption = usagePageCostCaption(view.pageCost, props.query.sources, basisSaid);
  const perMergedPr = selectEfficiencyPerMergedPr(props, view.pageCost.amountUsd);
  const segments = usageCompositionSegments(composition, (index) =>
    usageSeriesColor(theme, index),
  );
  const hasTokenAndCostFacts = view.pageCost.amountUsd !== null && (view.hero.totalTokens ?? 0) > 0;
  const hasEfficiencyFacts = efficiency.cacheHitRatePct !== null || efficiency.costPerMtokUsd !== null
    || hasTokenAndCostFacts || segments.length > 0;
  // Nothing was recorded in the period: the page says so once; this card keeps one quiet line.
  if (!hasEfficiencyFacts && pageNothingRecorded) return <UsageBodyNothingYet testID={props.testID} />;
  if (!hasEfficiencyFacts)
    return (
      <UsageBodyInsufficient
        testID={`${props.testID}.noBasis`}
        title={t('usage.board.page.efficiencyNoBasisTitle')}
        reason={view.pageCost.amountUsd === null && costCaption ? costCaption : t('usage.board.page.efficiencyNoBasisReason')}
      />
    );
  const cacheDetail = efficiency.cacheHitRatePct === null ? t('common.unavailable')
    : view.cacheSavings?.cacheSavingsUsd != null
      ? t('usage.board.page.cacheListPriceDifference', { amount: formatUsageCost(view.cacheSavings.cacheSavingsUsd, 'USD') })
      : t('usage.board.page.cacheReadTokens', { tokens: formatTokenCount(efficiency.cachedReadTokens) });
  const cacheCaption = joinUsageCaption(cacheDetail, efficiency.cacheHitRatePct !== null ? breakdownCaption : null) || undefined;
  const exactCacheRate = efficiency.cacheHitRatePct === null ? null : formatHappierDataExactShare(efficiency.cacheHitRatePct / 100, getAppFormattingLocale());
  const exactCacheBasis = view.cacheSavings?.cacheSavingsUsd != null
    ? `USD ${formatHappierDataExactValue(view.cacheSavings.cacheSavingsUsd, getAppFormattingLocale())}` : `${formatTokenCountLong(efficiency.cachedReadTokens)} ${t('usage.board.page.tokensUnit')}`;
  const figures = [efficiency.cacheHitRatePct, efficiency.costPerMtokUsd, perMergedPr?.costUsd ?? null].filter(value => value !== null).length;
  const cacheFigure = <HappierDataMetric testID={`${props.testID}.cacheHit`} theme={chartTheme} size="stat" showLabel
    label={t('usage.board.page.cacheHit')} value={efficiency.cacheHitRatePct ?? 0}
    valueFormatter={value => `${Math.round(value)}%`} caption={cacheCaption} />;
  const cacheHidden = exactCacheRate !== null && (`${Math.round(efficiency.cacheHitRatePct!)}%` !== exactCacheRate
    || !cacheDetail.includes(formatHappierDataExactValue(view.cacheSavings?.cacheSavingsUsd ?? efficiency.cachedReadTokens!, getAppFormattingLocale())));
  return (
    <View style={usageEfficiencyStyles.body} testID={`${props.testID}.efficiency`}>
      {/* A figure this query did not produce gets no slot (82B B2, as `usageKnownStats` decides for stat lists): the
          card keeps what it measured, and the page header says what was not read. */}
      {figures > 0 ? <View style={usageEfficiencyStyles.grid}>
        {efficiency.cacheHitRatePct !== null ? <View style={cellStyle}>
          {cacheHidden && exactCacheRate ? <ChartDatum testID={`${props.testID}.cacheHit.detail`}
            datum={{ label: t('usage.board.page.cacheHit'), value: exactCacheRate, subtitle: `${exactCacheBasis} · ${cacheCaption}` }}>{cacheFigure}</ChartDatum> : cacheFigure}
        </View> : null}
        {efficiency.costPerMtokUsd !== null ? <View style={cellStyle}>
          <HappierDataMetric
            testID={`${props.testID}.perMtok`}
            theme={chartTheme}
            size="stat"
            showLabel
            label={t('usage.board.page.perMillionTokens')}
            value={efficiency.costPerMtokUsd}
            caption={costCaption}
            valueFormatter={(value) => formatUsageCost(value, efficiency.currency)}
            {...(perMtokComparison !== null
              ? {
                  comparison: {
                    value: perMtokComparison.value,
                    label: t('usage.board.page.vsBefore'),
                    meaning: perMtokComparison.delta <= 0 ? ('good' as const) : ('bad' as const),
                  },
                }
              : isUsageReadOutstanding(props.slice, ['comparison'])
                ? { comparisonRoom: { value: '▼ 100%', label: t('usage.board.page.vsBefore') } }
                : {})}
          />
        </View> : null}
        {perMergedPr?.costUsd != null ? <View style={cellStyle}>
          <HappierDataMetric
            testID={`${props.testID}.perMergedPr`}
            theme={chartTheme}
            size="stat"
            showLabel
            label={t('usage.board.page.perMergedPr')}
            value={perMergedPr.costUsd}
            valueFormatter={(value) => formatUsageCost(value, efficiency.currency)}
            caption={t('usage.board.page.linkedByEvidence')}
          />
        </View> : null}
      </View> : null}
      {segments.length > 0 ? (
        <View style={usageEfficiencyStyles.mixSlot}>
        <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <CompositionStrip
          theme={chartTheme}
          label={t('usage.context.tokenMixTitle')}
          total={composition.total}
          segments={segments}
          basis={t('usage.tokens')}
          size={waffle ? 'tile' : 'full'}
          // On a phone, a narrow frame or a tile the legend is the strip's key: one entry a row, its share in one
          // right-aligned column. Two columns of name, share and amount broke "Cache read" into fragments on a phone
          // (native N1); the exact amounts stay one press away in Exact values.
          appearance={keyLegend || waffle ? MIX_KEY_LEGEND : MIX_FLOW_LEGEND}
          variant={waffle ? 'waffle' : 'strip'}
          minimumVisibleFraction={0.005}
          minimumFillWidth={2}
          segmentGap={2}
          valueFormatter={formatTokenCount}
          shareFormatter={usageCompositionShareLabel}
          unknownLabel={unknownValue}
          testID={`${props.testID}.mix`}
          renderBarSegment={(segment, visual, share) => (
            <ChartTooltip
              keyboard={false}
              triggerTestID="usage-efficiency-mix-trigger"
              title={segment.label}
              subtitle={
                share === null ? undefined : usageCompositionShareLabel(share)
              }
              value={
                segment.value === null
                  ? unknownValue
                  : formatTokenCountLong(segment.value)
              }
              accentColor={segment.color ?? chartTheme.colors.accent}
              triggerStyle={MIX_SEGMENT_TRIGGER_STYLE}
            >
              {visual}
            </ChartTooltip>
          )}
        />
        </View>
        <UsageChartValues theme={chartTheme}
          lead={breakdownCaption && efficiency.cacheHitRatePct === null ? <Text style={usageEfficiencyStyles.mixCaption}>{breakdownCaption}</Text> : null}
          testID={`${props.testID}.mix`}
          label={`${t('usage.context.tokenMixTitle')} · ${composition.total === null ? unknownValue : formatTokenCountLong(composition.total)} ${t('usage.board.page.tokensUnit')}${breakdownCaption ? ` · ${breakdownCaption}` : ''}`}
          labels={usageChartValuesLabels()} hasRows={composition.segments.length > 0} table={() => ({
            columns: [{ label: t('usage.context.tokenMixTitle') }, { label: t('usage.tokens') }, { label: '%' }],
            rows: composition.segments.map(segment => [t(`usage.tokenMix.${segment.key}`), segment.tokens === null ? unknownValue : formatTokenCountLong(segment.tokens),
              composition.total !== null && composition.total > 0 && segment.tokens !== null
                ? formatHappierDataExactShare(segment.tokens / composition.total, getAppFormattingLocale(), 'compact') : unknownValue]),
          })} />
        </View>
      ) : (
        // No token split reported: one quiet line beside the figures, never an empty track that reads as a meter (VISUAL-344 D7).
        <UsageBodyInsufficient testID={`${props.testID}.mixUnavailable`} replacesContent={false}
          title={`${t('usage.context.tokenMixTitle')} · ${t('common.unavailable')}`} />
      )}
      <UsageCoverageLine
        slice={props.slice}
        sources={['accounting', 'comparison']}
        onRetry={props.model.refresh}
        testID={`${props.testID}.coverage`}
      />
    </View>
  );
}
