import { readUsageStreak } from '@happier-dev/protocol/usage/usageActivitySummary';
import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { UsagePeriodSummaryBody, type UsageSummaryMetric } from '@happier-dev/plugin-ui/presentation';
import { useWidgetFrameBodyCaption } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { formatTokenCount, formatUsageCost } from '@/utils/format/usageNumbers';
import { t } from '@/text';
import {
  UsageCoverageLine,
  useUsageAnalyticsView,
  useUsageComparisonCost,
  useUsagePluginTheme,
  type UsageBodyProps,
  UsageBodyNoUsage,
  UsageBodyNothingYet,
  joinUsageCaption, useUsageCardCaptionFacts,
  useUsageCostBasisChipRepeatsPage,
  usageKnownStats,
  type UsageStatCandidate,
} from './usageBodyKit';
import { usageCostKindPhrase, usagePageCostCaption } from '../usageCostPresentation';
import { formatUsageDurationCompact } from './usageHowYouWorkPresentation';
import { usageActiveDayBasis } from './usageChartHost';
import { usageComparison } from '../usageComparisonPresentation';
import { resolveUsageMeasuredTokens } from '@/sync/api/account/usageMeasuredTokens';
import { isMonetaryUsageFact } from '@happier-dev/protocol/usage/usageCostFacts';
import { readUsageCoverageTotalBound, type UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { readUsageAppCallsEnvironmentIds } from '@/sync/domains/usage/usageAppCallsSource';
import { UsageCostBasisChip } from './UsageModelPrices';
import { usagePeriodSummaryColumns, usagePeriodSummaryStyles } from './usageBodyReadingRoom';
import { useUsageWidgetPageHasCoverageDetail } from './usageWidgetPageContext';


/**
 * "Your month": the one multi-number widget. The hero is the shown metric with its exact preceding
 * range; below it only facts this query actually produced (paid, merged work, agent time).
 */
export function UsagePeriodSummaryWidget(props: UsageBodyProps) {
  const { theme } = useUnistyles();
  const chartTheme = useUsagePluginTheme();
  const view = useUsageAnalyticsView(props.slice, props.query);
  const accounting = props.slice.accounting;
  const previousAccounting = props.slice.comparison?.accounting;
  const unknown = isUnwitnessedPeriod(accounting);
  const previousUnknown = isUnwitnessedPeriod(previousAccounting);
  const previousCost = useUsageComparisonCost(props.slice, props.query.costBasis,
    props.query.metric === 'cost' ? view?.pageCost.selection : null);
  const { period } = useUsageCardCaptionFacts(props.query);
  // The caption names what counts as an active day only when the card shows a day figure; the Agent time variant
  // already says its measure in its own fact.
  const basis = view && !props.query.includeSessionEvidence
    && (view.insights.activeDays !== null || view.hero.longestStreakDays !== null) ? usageActiveDayBasis('usage') : null;
  useWidgetFrameBodyCaption(joinUsageCaption(period, basis));
  const appCalls = readUsageAppCallsEnvironmentIds(props.query.sources) !== null;
  // The page's basis selector may already say this basis in the chip's word (API-equivalent): then neither repeats it.
  const basisOnPage = useUsageCostBasisChipRepeatsPage(view?.pageCost.unavailableReason === null ? view.pageCost.selection?.kind ?? null : null, appCalls);
  const pageHasDetail = useUsageWidgetPageHasCoverageDetail();
  if (!view)
    return <UsageBodyNoUsage slice={props.slice} testID={props.testID} readingShape={{ kind: 'summary', query: props.query }} onRetry={props.model.refresh} />;
  // A period nothing witnessed has no figure: no headline slot and no stat row are kept for it (a headline-size dash
  // read as a redaction, C93-3). The card is its caption and one line: why, where the host has no Sources detail (Home,
  // a Board); the quiet "Nothing yet" where the page header already says what was not read.
  if (unknown)
    return pageHasDetail ? <UsageBodyNothingYet testID={props.testID} />
      : <UsageCoverageLine slice={props.slice} sources={['accounting', 'comparison']} onRetry={props.model.refresh}
        testID={`${props.testID}.coverage`} />;
  const cost = props.query.metric === 'cost';
  const selectedCost = view.pageCost;
  const currency = selectedCost.selection?.currency ?? view.costPresentation.currency;
  const costCaption = usagePageCostCaption(selectedCost, props.query.sources);
  // A total over coverage that can only be missing usage is a lower bound: "at least". One that may be off either way
  // keeps the partial word in its caption (design clarity 1203 §3.3).
  const coverage = accounting?.coverage;
  const qualifier = (measure: 'tokens' | 'cost') =>
    readUsageCoverageTotalBound(coverage, measure) === 'at_least' ? t('usage.board.page.atLeast') : undefined;
  const formatCost = (value: number) => formatUsageCost(value, currency);
  // The money's basis is a chip beside it rather than a caption; a cost the owner could not total keeps its reason.
  const amount = selectedCost.amountUsd;
  const costBasisChip = !basisOnPage && selectedCost.unavailableReason === null && selectedCost.selection && amount !== null
    ? <UsageCostBasisChip slice={props.slice} kind={selectedCost.selection.kind}
      appCalls={appCalls}
      figure={[qualifier('cost'), formatCost(amount)].filter(Boolean).join(' ')}
      testID={`${props.testID}.cost.basis`} /> : null;
  const costFigureCaption = costBasisChip || basisOnPage ? undefined : costCaption;
  // The measured token figure is the analytics owner's (`resolveUsageMeasuredTokens`): the reported total, or else
  // the sum of the parts agents reported. "At least" qualifies it; how it was added up is the header Details' (80B M2).
  const tokens = view.hero.totalTokens;
  const current = cost ? amount : tokens;
  // A measured floor in either period cannot establish an exact change.
  const previousTokens = previousAccounting ? resolveUsageMeasuredTokens(previousAccounting.totals.tokens) : null;
  const previous = previousAccounting && !previousUnknown
    ? cost
      ? previousCost
      : view.hero.totalTokensFromParts || previousTokens?.fromParts ? null : previousAccounting.totals.tokens.total
    : null;
  const comparison = usageComparison(current, previous);
  // The value line says API-priced money only: a zero-token tariff is no API price, so with only that the line is quiet,
  // as the Cost fact's "Without an API price" says (lab fidelity D15).
  const apiEquivalent = props.slice.costFactTotals?.find(fact => fact.kind === 'api_equivalent' && fact.currency === currency
    && isMonetaryUsageFact(fact));
  const invoice = props.slice.costFactTotals?.find(fact => fact.kind === 'invoice' && fact.currency === currency);
  const merged = props.slice.workSummary?.mergedPrCount ?? null;
  const measuredIntervals = props.slice.howYouWork?.intervals;
  const intervals = measuredIntervals?.coverage === 'complete_for_supplied_facts' ? measuredIntervals : null;
  const subline = [
    comparison !== null ? t('usage.board.page.vsPrevious') : null,
    t('usage.board.page.sessionsCount', { count: view.hero.sessions.toLocaleString() }),
    // Only beside what you paid: when the Cost column shows the same API-priced amount, the line would say it twice
    // (design clarity 1203 #10).
    !cost && invoice?.amountUsd != null && apiEquivalent?.amountUsd != null
      ? t('usage.board.page.atApiPrices', {
          amount: formatUsageCost(apiEquivalent.amountUsd, currency),
        })
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
  // A figure this query did not produce gets no slot (`usageKnownStats`, 82B B2); the page header says what was not read.
  const streak = readUsageStreak(view.hero.longestStreakDays, props.slice.accounting?.coverage);
  const stats: UsageStatCandidate<UsageSummaryMetric>[] = [];
  // The column carries the metric the hero does not: in Cost mode the hero already says the cost and why it may be
  // unavailable, so the column shows the tokens and the one cost message is said once (R135 N2).
  // The columns are the query's (one decision with the first read's room); each takes this query's own figure.
  for (const column of usagePeriodSummaryColumns(props.query)) {
    if (column === 'tokens')
      stats.push({ id: 'tokens', label: t('usage.tokens'), value: tokens, valueFormatter: formatTokenCount,
        ...(tokens !== null && qualifier('tokens') ? { qualifier: qualifier('tokens') } : {}) });
    else if (column === 'money')
      stats.push(invoice?.amountUsd != null
        ? { id: 'paid', label: t('usage.board.page.youPaid'), value: invoice.amountUsd,
          valueFormatter: (value) => formatUsageCost(value, currency), caption: usageCostKindPhrase('invoice') }
        : { id: 'cost', label: t('usage.cost'), value: amount,
          valueFormatter: formatCost, caption: costFigureCaption, basis: costBasisChip,
          ...(amount !== null && qualifier('cost') ? { qualifier: qualifier('cost') } : {}) });
    else if (column === 'merged')
      stats.push({ id: 'merged', label: t('usage.board.page.mergedPrs'), value: merged,
        // A measured figure, a zero included, says what counted it.
        caption: merged !== null && merged > 0 ? t('usage.board.page.linkedByEvidence') : t('usage.board.page.noneLinkedByEvidence') });
    else if (column === 'agent') {
      // The query chooses the statistic; asynchronous arrivals only replace its value. An unanswered duration never
      // temporarily becomes Active days.
      const agentTime = intervals ? formatUsageDurationCompact(intervals.agentTimeMs) : null;
      const elapsedTime = intervals ? formatUsageDurationCompact(intervals.elapsedBusyMs) : null;
      // When the two formatted readings agree, the caption would repeat the headline.
      const caption = elapsedTime === null || elapsedTime === agentTime ? undefined : t('usage.board.page.elapsedTime', { time: elapsedTime });
      stats.push({ id: 'agent', label: t('usage.board.page.agentTime'), value: agentTime, caption });
    } else
      stats.push({ id: 'active', label: t('usage.board.page.activeDays'), value: view.insights.activeDays,
        caption: streak && streak.days > 0 ? [streak.bound === 'at_least' ? t('usage.board.page.atLeast') : null,
          t('usage.board.page.longestStreak', { count: streak.days })].filter(Boolean).join(' ') : undefined });
  }
  return (
    <UsagePeriodSummaryBody theme={chartTheme} testID={props.testID} stats={usageKnownStats<UsageSummaryMetric>(stats)}
      spacing={{ body: theme.space.s20, statColumns: theme.space.s24, statRows: theme.space.s16 }}
      subline={subline} sublineStyle={usagePeriodSummaryStyles.subline} hero={{
          id: 'total',
          label: cost ? t('usage.cost') : t('usage.tokens'),
          value: current ?? UNKNOWN_VALUE,
          caption: cost ? costFigureCaption : current === null ? t('common.unavailable') : undefined,
          ...(cost && costBasisChip ? { basis: costBasisChip } : {}),
          ...(current !== null && qualifier(cost ? 'cost' : 'tokens') ? { qualifier: qualifier(cost ? 'cost' : 'tokens') } : {}),
          // A total the read could not establish is the quiet dash alone: "— tokens" would read as a measured figure.
          unit: cost || current === null ? undefined : t('usage.board.page.tokensUnit'),
          valueFormatter:
            cost
              ? formatCost
              : formatTokenCount,
          ...(comparison !== null
            ? {
                comparison: {
                  value: comparison.value,
                  label: subline,
                  meaning: 'neutral' as const,
                },
              }
            : {})
      }} coverage={<UsageCoverageLine
        slice={props.slice}
        sources={['accounting', 'comparison']}
        onRetry={props.model.refresh}
        testID={`${props.testID}.coverage`}
      />} />
  );
}


const UNKNOWN_VALUE = '—';

/** The empty aggregate's additive zero cannot establish a total when coverage is unknown. */
function isUnwitnessedPeriod(accounting: UsageAnalyticsQueryResponse | undefined): boolean {
  return accounting?.totals.eventCount === 0 && accounting.coverage?.status === 'unknown';
}
