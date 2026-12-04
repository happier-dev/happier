import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { UsageAnalyticsCostFactKind } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { isMonetaryUsageFact } from '@happier-dev/protocol/usage/usageCostFacts';
import { readUsageCoverageTotalBound } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { ChartDatum, formatHappierDataValue, HappierDataMetric } from '@happier-dev/plugin-ui/presentation';
import { useWidgetFrameBodyCaption } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { formatTokenCount, formatUsageCost } from '@/utils/format/usageNumbers';
import { getPreferredLanguage, t } from '@/text';
import {
  UsageBodyInsufficient,
  UsageCoverageLine,
  useUsagePluginTheme,
  type UsageBodyProps,
  UsageBodyNoUsage,
  usagePartialHistoryLabel,
  useUsageAnalyticsView,
  UsageBodyNote,
  joinUsageCaption, useUsageCardCaptionFacts,
  useUsageCostBasisChipRepeatsPage,
} from './usageBodyKit';
import { useUsageWidgetPageHasCoverageDetail } from './usageWidgetBatch';
import { UsageCostBasisChip, UsageModelPricesLine } from './UsageModelPrices';
import { usageCostKindPhrase } from '../usageCostPresentation';
import { readUsageSelectedCostFact } from '@/sync/api/account/usageAnalytics';
import { resolveUsageMeasuredTokens } from '@/sync/api/account/usageMeasuredTokens';
import { readUsageAppCallsEnvironmentIds } from '@/sync/domains/usage/usageAppCallsSource';

/** Each kind of money is its own fact; they are never summed into one figure. */
const KIND_ORDER: readonly UsageAnalyticsCostFactKind[] = [
  'api_equivalent',
  'invoice',
  'reported',
  'estimated',
  'unpriced',
];

const KIND_TITLE: Readonly<
  Record<
    Exclude<UsageAnalyticsCostFactKind, 'reported'>,
    | 'usage.board.page.factApiEquivalent'
    | 'usage.board.page.factInvoice'
    | 'usage.board.page.factEstimated'
    | 'usage.board.page.factUnpriced'
  >
> = {
  api_equivalent: 'usage.board.page.factApiEquivalent',
  invoice: 'usage.board.page.factInvoice',
  estimated: 'usage.board.page.factEstimated',
  unpriced: 'usage.board.page.factUnpriced',
};

/** A fact's name: App calls have no agents, so what the provider reported says who reported it. */
type CostFact = NonNullable<UsageBodyProps['slice']['costFactTotals']>[number];

/** The tokens a money fact was counted on, as its caption says them; null for money with no counted tokens. */
function costFactTokensCaption(fact: CostFact, tokens: string | null): string | null {
  if (fact.amountUsd === null || tokens === null) return null;
  // The tokens on the rows that carried this money, not every token of the Agents that reported it.
  return fact.kind === 'api_equivalent'
    ? t('usage.board.page.factApiTokens', { tokens })
    : t('usage.board.page.factCostTokens', { tokens });
}

/**
 * A fact's figure with its exact values a press or hover away when the ink rounds them (4.2M tokens, $0.0028): one rule
 * for the facts and for the lead that says one of them.
 */
function withExactBasis(figure: React.ReactElement, fact: CostFact, appCalls: boolean, testID: string): React.ReactElement {
  const tokens = resolveUsageMeasuredTokens(fact.tokens);
  const exactTokens = formatHappierDataValue(tokens.total, getPreferredLanguage());
  const exactAmount = fact.amountUsd === null ? null : formatHappierDataValue(fact.amountUsd, getPreferredLanguage());
  const hiddenPrecision = !formatTokenCount(tokens.total).includes(exactTokens)
    || exactAmount !== null && !formatUsageCost(fact.amountUsd!, fact.currency).includes(exactAmount);
  if (!hiddenPrecision) return figure;
  return <ChartDatum testID={testID}
    datum={{ label: costFactTitle(fact.kind, appCalls),
      value: exactAmount === null ? `${exactTokens} ${t('usage.board.page.tokensUnit')}` : `${fact.currency} ${exactAmount}`,
      subtitle: [costFactTokensCaption(fact, exactTokens),
        tokens.fromParts ? t('usage.board.page.tokensFromParts') : null,
        fact.complete ? null : t('usage.board.page.factIncomplete')].filter(Boolean).join(' · ') }}>
    {figure}
  </ChartDatum>;
}

function costFactTitle(kind: UsageAnalyticsCostFactKind, appCalls: boolean): string {
  return kind === 'reported' ? usageCostKindPhrase(kind, appCalls, 'title') : t(KIND_TITLE[kind]);
}

/**
 * "What the money means": up to five separate facts — worth at API prices, invoiced, reported,
 * estimated and unpriced tokens. A missing kind is absent, not $0; unpriced is tokens, never money.
 */
export function UsageCostFactsWidget(props: UsageBodyProps) {
  const chartTheme = useUsagePluginTheme();
  // The one answer leads: the page cost Overview, Agents and the Period summary show, from the same owner decision.
  const pageCost = useUsageAnalyticsView(props.slice, props.query)?.pageCost ?? null;
  // Unknown never leads: without a known amount the facts stand on their own.
  const total = pageCost?.amountUsd != null && pageCost.selection ? { amountUsd: pageCost.amountUsd, selection: pageCost.selection } : null;
  const { period } = useUsageCardCaptionFacts(props.query);
  useWidgetFrameBodyCaption(joinUsageCaption(period));
  const appCalls = readUsageAppCallsEnvironmentIds(props.query.sources) !== null;
  // The page's basis selector may already say the lead's basis in the chip's word (API-equivalent): no chip repeats it.
  const basisOnPage = useUsageCostBasisChipRepeatsPage(total?.selection.kind ?? null, appCalls);
  const facts = KIND_ORDER.flatMap((kind) => (props.slice.costFactTotals ?? []).filter((fact) => fact.kind === kind &&
      (fact.kind === 'unpriced'
        ? fact.eventCount > 0 || (resolveUsageMeasuredTokens(fact.tokens).total ?? 0) > 0
        // A zero-token tariff is no price: it never reads as API money (lab fidelity D15).
        : isMonetaryUsageFact(fact) && (fact.eventCount > 0 || fact.amountUsd !== null && fact.amountUsd > 0))
  ));
  // The lead is the page cost. When exactly one displayed fact is that same money (its kind, its currency and its
  // amount), the lead says it once and carries that fact's token basis; the fact is not said again beneath it (design
  // review D2, Usage ruling 11-26, J-B76). Two figures that only print alike are never the same fact.
  const leadFact = pageCost ? readUsageSelectedCostFact(pageCost, facts) : undefined;
  const shownFacts = leadFact ? facts.filter((fact) => fact !== leadFact) : facts;
  // One qualifier, said once: when every fact is partial the band says so once, not under each figure (R9).
  const partialOnce = facts.length > 1 && facts.every((fact) => !fact.complete);
  // On a page the header already says "Partial history" once, with its Details.
  const pageHasDetail = useUsageWidgetPageHasCoverageDetail();
  if (!props.slice.accounting)
    return <UsageBodyNoUsage slice={props.slice} testID={props.testID} onRetry={props.model.refresh} />;
  // How far the lead can be claimed, from the accounting coverage owner: a lower bound says "at least", a total that may
  // be off either way keeps "Partial history" and makes no exact claim (design clarity 1203 §3.3).
  const { coverage, totals } = props.slice.accounting;
  const bound = readUsageCoverageTotalBound(coverage, 'cost');
  const tokens = resolveUsageMeasuredTokens(totals.tokens).total;
  const tokenFloor = tokens !== null && readUsageCoverageTotalBound(coverage, 'tokens') === 'at_least'
    ? t('usage.board.recap.tokensValue', { value: `${t('usage.board.page.atLeast')} ${formatTokenCount(tokens)}` }) : null;
  const qualifier = bound === 'at_least' ? t('usage.board.page.atLeast') : undefined;
  const formatLead = (value: number) => formatUsageCost(value, total!.selection.currency);
  // The basis chip under the lead says what the money is, which prices made it and what they left out: it leads the
  // prices line, in place of its words, beside the editor.
  const basisChip = total && !basisOnPage ? (() => {
    const leadTokens = leadFact ? resolveUsageMeasuredTokens(leadFact.tokens) : null;
    const pricedTokens = leadFact && leadTokens ? [costFactTokensCaption(leadFact, leadTokens.total === null ? null
      : formatHappierDataValue(leadTokens.total, getPreferredLanguage())),
      leadTokens.fromParts ? t('usage.board.page.tokensFromParts') : null].filter(Boolean).join(' · ') : null;
    // The row's caveats are read on demand, under the basis (81 R10, clarity §3): the figures count overlapping
    // populations, unpriced tokens may still carry recorded money, and API money names its prices.
    const notes = [shownFacts.length > 0 ? t('usage.board.page.factsOverlap') : null,
      shownFacts.some((fact) => fact.kind === 'unpriced') ? t('usage.board.page.factUnpricedOverlap') : null]
      .filter((note): note is string => note !== null);
    return <UsageCostBasisChip slice={props.slice} kind={total.selection.kind} appCalls={appCalls} figure={[qualifier, formatLead(total.amountUsd)].filter(Boolean).join(' ')}
      pricedTokens={pricedTokens} pricesBehind={shownFacts.some((fact) => fact.kind === 'api_equivalent')} notes={notes}
      testID={`${props.testID}.total.basis`} />;
  })() : null;
  // The prices behind API-equivalent money live with the money they make (U10); unpriced models
  // are exactly the case where there are no money facts yet.
  // With a lead, its chip says the prices' date and what they left out, and the ⋯ menu opens the editor: no line repeats it.
  const prices = basisChip ? null : <UsageModelPricesLine slice={props.slice} serverId={props.serverId} testID={`${props.testID}.prices`} />;
  // Unknown coverage is said by the page header (or this body's coverage line off the page), not under the figure.
  // "At least" already qualifies a lower bound; how the parts were added up stays in the chip's and header's Details (M2).
  const leadCaption = joinUsageCaption(bound === 'partial' ? usagePartialHistoryLabel() : null, tokenFloor) || undefined;
  // The lead is the first fact of one row (lab d2views-COST "What the money means"), its basis chip right under the number.
  const lead = total ? <HappierDataMetric testID={`${props.testID}.total`} theme={chartTheme} size="stat" showLabel
    label={t('usage.cost')} value={total.amountUsd} qualifier={qualifier} caption={leadCaption}
    valueFormatter={formatLead} basis={basisChip} /> : null;
  if (facts.length === 0 && lead)
    return (
      <View style={styles.body} testID={`${props.testID}.costFacts`}>
        <View style={styles.grid}><View style={styles.cell}>{lead}</View></View>
        {prices}
        <UsageCoverageLine slice={props.slice} sources={['accounting']} onRetry={props.model.refresh} testID={`${props.testID}.coverage`} />
      </View>
    );
  if (facts.length === 0)
    return (
      <View style={styles.body}>
        <UsageBodyInsufficient
          testID={`${props.testID}.noMoney`}
          replacesContent={false}
          title={t('usage.board.page.noCostFactsTitle')}
          reason={t(appCalls ? 'usage.board.page.noAppCallCostFactsReason' : 'usage.board.page.noCostFactsReason')}
        />
        {prices}
      </View>
    );
  return (
    <View style={styles.body} testID={`${props.testID}.costFacts`}>
      <View style={styles.grid}>
        {lead ? <View style={styles.cell}>{lead}</View> : null}
        {shownFacts.map((fact) => {
          const tokens = resolveUsageMeasuredTokens(fact.tokens);
          const figure = <HappierDataMetric
              testID={`${props.testID}.fact.${fact.kind}`}
              theme={chartTheme}
              size="stat"
              showLabel
              label={costFactTitle(fact.kind, appCalls)}
              value={fact.amountUsd ?? tokens.total ?? '—'}
              {...(fact.amountUsd === null
                ? { unit: t('usage.board.page.tokensUnit') }
                : {})}
              valueFormatter={
                fact.amountUsd === null
                  ? formatTokenCount
                  : (value) => formatUsageCost(value, fact.currency)
              }
              // The qualifier leads, so the two-line caption never cuts it off (J-B77).
              caption={[
                fact.complete || partialOnce ? null : t('usage.board.page.factIncomplete'),
                fact.amountUsd === null
                  // Whether recorded money still covers these tokens is the basis chip's caveat (81 R10).
                  ? (basisChip ? null : t('usage.board.page.factUnpricedOverlap'))
                  // Money with no counted tokens (an Agent that reports cost only) has no token line, never "— tokens".
                  : costFactTokensCaption(fact, tokens.total === null ? null : formatTokenCount(tokens.total)),
              ]
                .filter(Boolean)
                .join(' · ')}
            />;
          return <View key={`${fact.kind}:${fact.currency}`} style={styles.cell}>
            {withExactBasis(figure, fact, appCalls, `${props.testID}.fact.${fact.kind}.detail`)}
          </View>;
        })}
      </View>
      {/* The figures count overlapping populations, so they never present as parts of one sum. */}
      {/* With a lead, "don't add them" is read under its basis chip; the band keeps only a shared "partial history". */}
      {facts.length > 1 && (partialOnce && props.coveragePresentation !== 'summary' && !pageHasDetail || !basisChip) ? (
        <UsageBodyNote testID={`${props.testID}.partial`}>
          {[partialOnce && props.coveragePresentation !== 'summary' && !pageHasDetail ? usagePartialHistoryLabel() : null,
            basisChip ? null : t('usage.board.page.factsOverlap')].filter(Boolean).join(' · ')}
        </UsageBodyNote>
      ) : null}
      {prices}
      <UsageCoverageLine
        slice={props.slice}
        sources={['accounting']}
        onRetry={props.model.refresh}
        testID={`${props.testID}.coverage`}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: 16 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 24, rowGap: 18 },
  // One row of facts (lab d2views-COST); two share a phone row (lab d2views P, 2×2): two bases and the gap fit a 390 px column.
  cell: { flexGrow: 1, flexBasis: 128, minWidth: 0 },
}));
