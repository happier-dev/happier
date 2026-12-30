import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { UsageAnalyticsCostFactKind } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { isMonetaryUsageFact, readUsageCostTotalBound, vendorApiEquivalentUsageCostSource } from '@happier-dev/protocol/usage/usageCostFacts';
import { readUsageCoverageTotalBound } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { ChartDatum, formatHappierDataExactValue, HappierDataMetric, RankedRows } from '@happier-dev/plugin-ui/presentation';
import { useWidgetFrameBodyCaption, useWidgetFrameBodyIdentity, useWidgetFrameBodySummary } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { formatTokenCount, formatUsageCost } from '@/utils/format/usageNumbers';
import { t } from '@/text';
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
import { usageOtherColor, usageSeriesColor } from '../usageAccent';
import { usageStyleCardName } from './usageRhythmStyle';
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
  return fact.kind === 'api_equivalent' && !fact.sources.includes(vendorApiEquivalentUsageCostSource)
    ? t('usage.board.page.factApiTokens', { tokens })
    : t('usage.board.page.factCostTokens', { tokens });
}

/** The exact value and the population used to calculate it, shared by both basis disclosures. */
function readCostFactBasis(fact: CostFact, appCalls: boolean, unpricedNote: string | null) {
  const tokens = resolveUsageMeasuredTokens(fact.tokens);
  const exactTokens = formatHappierDataExactValue(tokens.total, getAppFormattingLocale());
  const exactAmount = fact.amountUsd === null ? null : formatHappierDataExactValue(fact.amountUsd, getAppFormattingLocale());
  return {
    label: costFactTitle(fact, appCalls),
    value: exactAmount === null ? `${exactTokens} ${t('usage.board.page.tokensUnit')}` : `${fact.currency} ${exactAmount}`,
    subtitle: [fact.amountUsd === null ? unpricedNote : costFactTokensCaption(fact, exactTokens),
      tokens.fromParts ? t('usage.board.page.tokensFromParts') : null,
      fact.complete ? null : t('usage.board.page.factIncomplete')].filter(Boolean).join(' · '),
  };
}

function costFactTitle(fact: CostFact, appCalls: boolean): string {
  if (fact.sources.includes(vendorApiEquivalentUsageCostSource)) return t('usage.board.page.basisApiEquivalent');
  return fact.kind === 'reported' ? usageCostKindPhrase(fact.kind, appCalls, 'title') : t(KIND_TITLE[fact.kind]);
}

/** The page's facts in their one order: absent kinds stay absent, and a zero-token tariff is no price (lab fidelity D15). */
function readCostFacts(slice: UsageBodyProps['slice']): readonly CostFact[] {
  return KIND_ORDER.flatMap((kind) => (slice.costFactTotals ?? []).filter((fact) => fact.kind === kind &&
      (fact.kind === 'unpriced'
        ? fact.eventCount > 0 || (resolveUsageMeasuredTokens(fact.tokens).total ?? 0) > 0
        : isMonetaryUsageFact(fact) && (fact.eventCount > 0 || fact.amountUsd !== null && fact.amountUsd > 0))
  ));
}

export function UsageCostFactsWidget(props: UsageBodyProps) {
  const style = props.presentation?.style;
  const name = usageStyleCardName('usage_cost_facts', style);
  useWidgetFrameBodyIdentity(React.useMemo(() => name ? { title: t(name) } : null, [name]));
  return style === 'basis' ? <UsageCostBasisBody {...props} /> : <UsageCostFactsBody {...props} />;
}

/**
 * "Cost basis" (lab `d2views` COST): the period's money by what it is. The amounts can count the same work, so each
 * keeps a bar of its own on one scale and they are never stacked into a whole (Usage plan §4.3).
 */
function UsageCostBasisBody(props: UsageBodyProps) {
  const chartTheme = useUsagePluginTheme();
  const { theme } = useUnistyles();
  const { period } = useUsageCardCaptionFacts(props.query);
  useWidgetFrameBodyCaption(joinUsageCaption(period));
  if (!props.slice.accounting)
    return <UsageBodyNoUsage slice={props.slice} testID={props.testID} onRetry={props.model.refresh} />;
  const appCalls = readUsageAppCallsEnvironmentIds(props.query.sources) !== null;
  const facts = readCostFacts(props.slice);
  const money = facts.filter(fact => fact.amountUsd !== null);
  const currencies = [...new Set(money.map(fact => fact.currency))];
  const unpriced = facts.filter(fact => fact.kind === 'unpriced')
    .reduce<number | null>((sum, fact) => { const { total } = resolveUsageMeasuredTokens(fact.tokens); return total === null ? sum : (sum ?? 0) + total; }, null);
  const unpricedText = unpriced === null || unpriced === 0 ? null
    : `${t(KIND_TITLE.unpriced)} · ${formatTokenCount(unpriced)} ${t('usage.board.page.tokensUnit')}`;
  if (money.length === 0)
    return <UsageBodyInsufficient testID={`${props.testID}.noMoney`} title={t('usage.board.page.noCostFactsTitle')}
      reason={unpricedText ?? t(appCalls ? 'usage.board.page.noAppCallCostFactsReason' : 'usage.board.page.noCostFactsReason')} />;
  const tokensOf = (fact: CostFact) => { const { total } = resolveUsageMeasuredTokens(fact.tokens); return total === null ? null : formatTokenCount(total); };
  const colorOf = (fact: CostFact) => fact.kind === 'estimated' ? usageOtherColor(theme) : usageSeriesColor(theme, fact.kind === 'api_equivalent' ? 1 : 0);
  return (
    <View style={styles.body} testID={`${props.testID}.costBasis`}>
      {currencies.map(currency => {
        const rows = money.filter(fact => fact.currency === currency);
        const idOf = (fact: CostFact) => fact.sources.includes(vendorApiEquivalentUsageCostSource) ? vendorApiEquivalentUsageCostSource : fact.kind;
        return <RankedRows key={currency} theme={chartTheme} size="tile" testID={`${props.testID}.basis`}
          label={t('usage.board.page.basisTitle')} valueFormatter={value => formatUsageCost(value, currency)}
          rows={rows.map(fact => ({ id: idOf(fact), label: costFactTitle(fact, appCalls), value: fact.amountUsd, color: colorOf(fact),
            annotation: [costFactTokensCaption(fact, tokensOf(fact)),
              fact.complete ? null : t('usage.board.page.factIncomplete')].filter(Boolean).join(' · ') || undefined }))}
          rowDatums={rows.map(fact => readCostFactBasis(fact, appCalls, null))} />;
      })}
      {unpricedText || money.length > 1 ? <UsageBodyNote testID={`${props.testID}.basisNote`}>
        {[money.length > 1 ? t('usage.board.page.factsOverlap') : null, unpricedText].filter(Boolean).join(' · ')}
      </UsageBodyNote> : null}
      <UsageCoverageLine slice={props.slice} sources={['accounting']} onRetry={props.model.refresh} testID={`${props.testID}.coverage`} />
    </View>
  );
}

/**
 * "What the money means": up to five separate facts — worth at API prices, invoiced, reported,
 * estimated and unpriced tokens. A missing kind is absent, not $0; unpriced is tokens, never money.
 */
function UsageCostFactsBody(props: UsageBodyProps) {
  const chartTheme = useUsagePluginTheme();
  // The one answer leads: the page cost Overview, Agents and the Period summary show, from the same owner decision.
  const pageCost = useUsageAnalyticsView(props.slice, props.query)?.pageCost ?? null;
  // Unknown never leads: without a known amount the facts stand on their own.
  const total = pageCost?.amountUsd != null && pageCost.selection ? { amountUsd: pageCost.amountUsd, selection: pageCost.selection } : null;
  const { period } = useUsageCardCaptionFacts(props.query);
  useWidgetFrameBodyCaption(joinUsageCaption(period));
  const appCalls = readUsageAppCallsEnvironmentIds(props.query.sources) !== null;
  const facts = readCostFacts(props.slice);
  // The lead is the page cost. When exactly one displayed fact is that same money (its kind, its currency and its
  // amount), the lead says it once and carries that fact's token basis; the fact is not said again beneath it (design
  // review D2, Usage ruling 11-26, J-B76). Two figures that only print alike are never the same fact.
  const leadFact = pageCost ? readUsageSelectedCostFact(pageCost, facts) : undefined;
  const leadKind = leadFact?.sources.includes(vendorApiEquivalentUsageCostSource)
    ? vendorApiEquivalentUsageCostSource : total?.selection.kind ?? null;
  const basisOnPage = useUsageCostBasisChipRepeatsPage(leadKind, appCalls);
  const shownFacts = leadFact ? facts.filter((fact) => fact !== leadFact) : facts;
  // One qualifier, said once: when every fact is partial the band says so once, not under each figure (R9).
  const partialOnce = facts.length > 1 && facts.every((fact) => !fact.complete);
  // On a page the header already says "Partial history" once, with its Details.
  const coverageSummarized = useUsageWidgetPageHasCoverageDetail() || props.coveragePresentation === 'summary';
  const showSharedPartial = partialOnce && !coverageSummarized;
  // The cost owner decides whether the lead is exact, a lower bound, or partial.
  const bound = readUsageCostTotalBound(pageCost?.accounting, pageCost?.selection ?? null);
  const qualifier = bound === 'at_least' ? t('usage.board.page.atLeast') : undefined;
  const formatLead = (value: number) => formatUsageCost(value, total!.selection.currency);
  const leadFigureText = total ? [qualifier, formatLead(total.amountUsd)].filter(Boolean).join(' ') : null;
  const invoice = total && leadKind !== 'invoice' ? facts.find(fact =>
    fact.kind === 'invoice' && fact.currency === total.selection.currency && fact.complete) : undefined;
  const leadAbove = useWidgetFrameBodySummary(leadFigureText !== null && leadKind ? {
    figure: leadFigureText,
    unit: t('usage.cost'),
    // The basis chip says what the money is; only a card without one says it here.
    sentence: joinUsageCaption(basisOnPage || props.inlineModelPrices ? usageCostKindPhrase(leadKind, appCalls) : null, bound === 'partial' ? usagePartialHistoryLabel() : null,
      invoice?.amountUsd != null ? `${t('usage.board.page.youPaid')} ${formatUsageCost(invoice.amountUsd, invoice.currency)}` : null) || undefined,
  } : null);
  if (!props.slice.accounting)
    return <UsageBodyNoUsage slice={props.slice} testID={props.testID} onRetry={props.model.refresh} />;
  const { coverage, totals } = props.slice.accounting;
  const tokens = resolveUsageMeasuredTokens(totals.tokens).total;
  const tokenFloor = tokens !== null && readUsageCoverageTotalBound(coverage, 'tokens') === 'at_least'
    ? t('usage.board.recap.tokensValue', { value: `${t('usage.board.page.atLeast')} ${formatTokenCount(tokens)}` }) : null;
  // The basis chip under the lead says what the money is, which prices made it and what they left out: it leads the
  // prices line, in place of its words, beside the editor.
  const basisChip = total && !basisOnPage ? (() => {
    const leadTokens = leadFact ? resolveUsageMeasuredTokens(leadFact.tokens) : null;
    const pricedTokens = leadFact && leadTokens ? [costFactTokensCaption(leadFact, leadTokens.total === null ? null
      : formatHappierDataExactValue(leadTokens.total, getAppFormattingLocale())),
      leadTokens.fromParts ? t('usage.board.page.tokensFromParts') : null].filter(Boolean).join(' · ') : null;
    // The row's caveats are read on demand, under the basis (81 R10, clarity §3): the figures count overlapping
    // populations, unpriced tokens may still carry recorded money, and API money names its prices.
    const notes = shownFacts.map(fact => {
      const { label, value, subtitle } = readCostFactBasis(fact, appCalls, null);
      return [label, value, subtitle].filter(Boolean).join(' · ');
    });
    // A total that may be off either way says so in the chip's disclosure, not as a second line beside the chip (82F).
    if (bound === 'partial') notes.unshift(usagePartialHistoryLabel());
    if (shownFacts.length > 0) notes.push(t('usage.board.page.factsOverlap'));
    if (shownFacts.some(fact => fact.kind === 'unpriced')) notes.push(t('usage.board.page.factUnpricedOverlap'));
    return <UsageCostBasisChip slice={props.slice} kind={leadKind ?? total.selection.kind}
      appCalls={appCalls} figure={leadFigureText!}
      pricedTokens={pricedTokens} pricesBehind={shownFacts.some((fact) => fact.kind === 'api_equivalent'
        && !fact.sources.includes(vendorApiEquivalentUsageCostSource))} notes={notes}
      testID={`${props.testID}.total.basis`} />;
  })() : null;
  // Query-backed widgets offer the editor in their frame menu. Supplied facts offer it beside the basis.
  const prices = !basisChip || props.inlineModelPrices
    ? <UsageModelPricesLine slice={props.slice} serverId={props.serverId} testID={`${props.testID}.prices`} basis={basisChip} />
    : null;
  // Unknown coverage is said by the page header (or this body's coverage line off the page), not under the figure.
  // "At least" already qualifies a lower bound; how the parts were added up stays in the chip's and header's Details (M2).
  const leadCaption = joinUsageCaption(bound === 'partial' && !basisChip ? usagePartialHistoryLabel() : null, tokenFloor) || undefined;
  // Alone at rest, the lead is what the card's title names, so it takes no "Cost" label above it (82F); beside other
  // facts its label tells it from them.
  const leadAlone = basisChip !== null || facts.length === 0;
  // The lead is the first fact of one row (lab d2views-COST "What the money means"), its basis chip right under the number.
  const leadFigure = leadAbove ? <>
    {props.inlineModelPrices ? null : basisChip}
    {tokenFloor ? <UsageBodyNote testID={`${props.testID}.total.tokens`}>{tokenFloor}</UsageBodyNote> : null}
  </> : total ? <HappierDataMetric testID={`${props.testID}.total`} theme={chartTheme} size="stat" showLabel={!leadAlone}
    label={t('usage.cost')} value={total.amountUsd} qualifier={qualifier} caption={leadCaption}
    valueFormatter={formatLead} basis={props.inlineModelPrices ? null : basisChip} /> : null;
  // When the page names the basis, the lead amount still discloses the tokens behind its fact.
  const leadDatum = leadFact && basisOnPage ? readCostFactBasis(leadFact, appCalls, null) : null;
  const lead = leadDatum ? <ChartDatum testID={`${props.testID}.total-datum`} datum={{
    ...leadDatum,
    value: qualifier ? `${qualifier} ${leadDatum.value}` : leadDatum.value,
    subtitle: joinUsageCaption(leadDatum.subtitle, leadCaption) || undefined,
  }}>{leadFigure}</ChartDatum> : leadFigure;
  // One figure at rest (82E "Cost facts"): with a lead and its basis chip, the other facts are read in the chip's
  // disclosure, which already lists each with its value and basis (ddace6b7fd0). Without a chip they stay in view.
  if (lead && leadAlone)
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
          const factId = fact.sources.includes(vendorApiEquivalentUsageCostSource) ? vendorApiEquivalentUsageCostSource : fact.kind;
          const figure = <HappierDataMetric
              testID={`${props.testID}.fact.${factId}`}
              theme={chartTheme}
              size="stat"
              showLabel
              label={costFactTitle(fact, appCalls)}
              value={fact.amountUsd ?? tokens.total ?? '—'}
              {...(fact.amountUsd === null
                ? { unit: t('usage.board.page.tokensUnit') }
                : {})}
              valueFormatter={
                fact.amountUsd === null
                  ? formatTokenCount
                  : (value) => formatUsageCost(value, fact.currency)
              }
              // The page header or summary footer supplies shared coverage when present.
              caption={fact.complete || partialOnce || coverageSummarized ? undefined : t('usage.board.page.factIncomplete')}
            />;
          return <View key={`${factId}:${fact.currency}`} style={styles.cell}>
            {/* Whether recorded money still covers unpriced tokens is the basis chip's caveat when there is one (81 R10). */}
            <ChartDatum testID={`${props.testID}.fact.${factId}.detail`}
              datum={readCostFactBasis(fact, appCalls, basisChip ? null : t('usage.board.page.factUnpricedOverlap'))}>
              {figure}
            </ChartDatum>
          </View>;
        })}
      </View>
      {/* The figures count overlapping populations, so they never present as parts of one sum. */}
      {/* With a lead, "don't add them" is read under its basis chip; the band keeps only a shared "partial history". */}
      {facts.length > 1 && (showSharedPartial || !basisChip) ? (
        <UsageBodyNote testID={`${props.testID}.partial`}>
          {[showSharedPartial ? usagePartialHistoryLabel() : null,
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
