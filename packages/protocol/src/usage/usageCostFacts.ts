import { readUsageCoverageTotalBound, type UsageAnalyticsContribution, type UsageAnalyticsCostFactKind, type UsageAnalyticsQueryRequest, type UsageAnalyticsQueryResponse,
  type UsageCoverageTotalBound, type UsageObservationCost } from './usageAnalyticsContracts.js';
import { reprojectUsageLeaders } from './usageLeaderProjection.js';
import { aggregateUsageContributionCosts, resolveUsageContributionCosts, usageCostAggregationBasis, type AggregatedUsageCost, type UsageSelectedCostAccumulator } from './usageAggregation.js';
import { canonicalUsageModelPriceId } from './usageModelPriceSchemas.js';
import type { UsageModelPriceCatalog, UsageModelPriceOverridesV1 } from './usageModelPriceCatalog.js';
import { readUsageMoney, transferUsageMoney, withUsageMoney } from './usageMoney.js';

export { bigQueryBytesForUsdLimit, bigQueryBytesToUsd, readBigQueryOnDemandUsdPerTiB } from './usageBigQueryOnDemandPricing.js';

export type UsageCostMode = NonNullable<UsageAnalyticsQueryRequest['costMode']> | 'auto';
export interface UsageCostBasis {
  kind: Exclude<UsageAnalyticsCostFactKind, 'unpriced'>;
  currency: string;
  amountUsd: number;
  source: string;
}
/** A best-available aggregate labels unlike witnessed kinds rather than calling them reported. */
export type UsageSelectedCostBasis = Omit<UsageCostBasis, 'kind'> & Readonly<{
  kind: UsageCostBasis['kind'] | 'mixed';
  /** The known amount omits a contribution without the selected basis. */
  partial?: true | undefined;
}>;

export type UsageSelectedCostMissing = NonNullable<NonNullable<UsageObservationCost['selectedBasis']>['missing']>;

export const vendorApiEquivalentUsageCostSource = 'provider_reported_api_equivalent';

function readVendorApiEquivalentUsageCost(cost: UsageObservationCost): UsageCostBasis | undefined {
  const amountUsd = cost.reportedUsd;
  if (cost.costSource !== vendorApiEquivalentUsageCostSource || amountUsd === null) return undefined;
  return transferUsageMoney(cost, 'reportedUsd', amountUsd, {
    kind: 'api_equivalent' as const, amountUsd, currency: cost.currency, source: vendorApiEquivalentUsageCostSource,
  }, 'amountUsd');
}

/** Covered fallback facts remain readable, but are not another selected charge or attributed zero. */
export function isUsageCostCoveredByReportedTotal(cost: UsageObservationCost, mode: UsageCostMode): boolean {
  return cost.reportedTotalId !== undefined && (mode === 'auto' || mode === 'reported');
}

/** Reported-total money is selectable only after the population owner resolves its scope. */
export function hasUnresolvedUsageReportedTotalScope(cost: UsageObservationCost, mode: UsageCostMode): boolean {
  return isUsageCostCoveredByReportedTotal(cost, mode)
    || cost.reportedTotalContributionIds !== undefined && (mode === 'auto' || mode === 'reported');
}

export function resolveUsageCostMode(mode: UsageAnalyticsQueryRequest['costMode']): UsageCostMode {
  return mode ?? 'auto';
}

function usageCostFactPriority(mode: UsageCostMode): readonly UsageCostBasis['kind'][] {
  return mode === 'auto' ? ['reported', 'api_equivalent', 'estimated', 'invoice'] : [mode];
}

export function resolveUsageCostFactForMode<Fact extends { kind: UsageAnalyticsCostFactKind }>(facts: readonly Fact[], mode: UsageCostMode): Fact | undefined {
  for (const kind of usageCostFactPriority(mode)) {
    const fact = facts.find(fact => fact.kind === kind);
    if (fact) return fact;
  }
  return undefined;
}

/** Currency stays fixed; best available resolves witnessed kinds independently within each row. */
export type UsagePageCostSelection = Readonly<Pick<UsageSelectedCostBasis, 'kind' | 'currency'> & { mode?: UsageCostMode }>;
export type UsagePageCostProjection = Readonly<{
  selection: UsagePageCostSelection | null;
  amountUsd: number | null;
  unavailableReason: 'unpriced' | 'part_unpriced' | 'basis_unavailable' | null;
  accounting: UsageAnalyticsQueryResponse;
}>;

// In-process provenance of a completed projection, not serialized money or a
// second cache. A copied response with a different population must recompute.
export const usagePageCostProjectionBasis = Symbol('usagePageCostProjectionBasis');
export type UsagePageCostProjectionBasis = {
  readonly response: UsageAnalyticsQueryResponse;
  readonly mode: UsageCostMode;
  readonly catalog: UsageModelPriceCatalog;
  readonly overrides: UsageModelPriceOverridesV1;
  readonly partitions?: import('./usageLeaderProjection.js').UsageAnalyticsPricingPartitions;
  pageInput?: UsageAnalyticsQueryResponse;
  pageProjection?: UsagePageCostProjection;
};

/** Only the validated query transport can witness the server's original prices.
 * A serialized private projection has the same catalog revision, so arbitrary
 * compact values must still replay their grouped operands when overrides clear.
 */
export function admitUsageAnalyticsServerPrices(value: UsageAnalyticsQueryResponse,
  query: UsageAnalyticsQueryRequest): UsageAnalyticsQueryResponse {
  const catalog = value.priceCatalog;
  const mode = query.costMode ?? 'auto';
  if (value.contributions || !value.summary || !catalog || value.summary.costMode !== mode
    || value.summary.catalogRevision !== catalog.provenance.revision) return value;
  // Each delivered shape owns its existing projection witness; sibling detail
  // borrowers can share the source totals without replacing each other's proof.
  const response = { ...value, totals: { ...value.totals, cost: { ...value.totals.cost } } };
  Object.defineProperty(response.totals.cost, usagePageCostProjectionBasis, { value: { response, mode, catalog, overrides: {} } });
  return response;
}

export function readUsagePageCostProjectionBasis(response: UsageAnalyticsQueryResponse): UsagePageCostProjectionBasis | undefined {
  const completed = (response.totals.cost as UsageObservationCost & {
    [usagePageCostProjectionBasis]?: UsagePageCostProjectionBasis;
  })[usagePageCostProjectionBasis];
  if (!completed) return undefined;
  const input = completed.response;
  // The page's authorized source labels decorate coverage without changing
  // any accounting/pricing input. Other changed members invalidate the work.
  const fields = ['contributions', 'totals', 'series', 'breakdowns', 'leaders', 'modelTimeline', 'engineTimeline', 'insights', 'priceCatalog'] as const;
  return fields.every(field => input[field] === response[field])
    && input.coverage?.status === response.coverage?.status
    && input.coverage?.reasons === response.coverage?.reasons
    && input.coverage?.ranked === response.coverage?.ranked ? completed : undefined;
}

export function resolveUsagePageCostSelectionMode(selection: UsagePageCostSelection): UsageCostMode {
  return selection.mode ?? (selection.kind === 'invoice' || selection.kind === 'mixed' ? 'auto' : selection.kind);
}

function readUsageCostBasisForSelection(cost: UsageObservationCost, selection: UsagePageCostSelection | null): UsageSelectedCostBasis | null {
  if (!selection) return null;
  return selection.mode === 'auto' || selection.kind === 'mixed' ? resolveUsageCostBasis(cost, 'auto')
    : selection.kind === 'invoice' ? resolveUsageCostFacts(cost).find(fact => fact.kind === 'invoice') ?? null
    : resolveUsageCostBasis(cost, resolveUsagePageCostSelectionMode(selection));
}

function matchUsageCostBasisToSelection(fact: UsageSelectedCostBasis | null, selection: UsagePageCostSelection | null): UsageSelectedCostBasis | null {
  return fact && selection && fact.currency === selection.currency
    && (selection.mode === 'auto' || selection.kind === 'mixed' || fact.kind === selection.kind) ? fact : null;
}

export function resolveUsageCostBasisForSelection(cost: UsageObservationCost, selection: UsagePageCostSelection | null): UsageSelectedCostBasis | null {
  return matchUsageCostBasisToSelection(readUsageCostBasisForSelection(cost, selection), selection);
}

export function resolveUsageCostForSelection(cost: UsageObservationCost, selection: UsagePageCostSelection | null): number | null {
  return resolveUsageCostBasisForSelection(cost, selection)?.amountUsd ?? null;
}

/** Selection remains named even when an unpriced row makes the total unavailable. */
export function resolveUsagePageCostSelection(costs: readonly UsageObservationCost[], mode: UsageCostMode): UsagePageCostSelection | null {
  const facts = costs.flatMap(cost => { const fact = resolveUsageCostBasis(cost, mode); return fact ? [fact] : []; });
  const first = facts[0];
  return first ? { kind: facts.every(fact => fact.kind === first.kind) ? first.kind : 'mixed', currency: first.currency, mode } : null;
}

/** Whether a fact (or a fact total over several sources) is money a price or charge produced. */
export function isMonetaryUsageFact(fact: { kind: UsageAnalyticsCostFactKind | UsageSelectedCostBasis['kind'] }
  & ({ source: string } | { sources: readonly string[] })): boolean {
  // A zero-token tariff is an aggregation identity, not evidence of a model price.
  if (fact.kind === 'unpriced') return false;
  return 'sources' in fact ? fact.sources.some(source => source !== 'no_tokens') : fact.source !== 'no_tokens';
}

function hasMonetaryUsageCost(cost: UsageObservationCost): boolean {
  if (readVendorApiEquivalentUsageCost(cost)) return true;
  return usageCostFactKinds.some(kind => {
    const fact = readUsageCostFact(cost, kind);
    return fact !== undefined && isMonetaryUsageFact(fact);
  });
}

/** Classify each contribution once, then use the admitted evidence on every folded or compact bucket. */
export function readUsageSelectedCostMissing(cost: UsageObservationCost, mode: UsageCostMode,
  selected: UsageSelectedCostBasis | null): UsageSelectedCostMissing | undefined {
  const aggregation = (cost as AggregatedUsageCost)[usageCostAggregationBasis];
  if (aggregation?.mode === mode) return aggregation.missing ?? (aggregation.available ? undefined : 'basis_unavailable');

  const compact = cost.selectedBasis;
  if (compact?.mode === mode && compact.missing !== undefined) return compact.missing ?? undefined;
  // A legacy compact partial amount does not identify whether the omitted
  // contribution has another price or unresolved report scope.
  if (selected?.partial) return 'basis_unavailable';
  if (selected || compact?.value === null && cost.effectiveUsd === 0) return undefined;
  return compact?.value || hasUnresolvedUsageReportedTotalScope(cost, mode) || hasMonetaryUsageCost(cost)
    ? 'basis_unavailable' : 'unpriced';
}

type UsageCostBucketProjection = Pick<UsagePageCostProjection, 'amountUsd' | 'unavailableReason'>
  & Readonly<{ basis: UsageSelectedCostBasis | null; partial: boolean }>;

/** Admit a partition's selected money and coverage before folding chart rows. */
export function selectUsageCostBucket(cost: UsageObservationCost, selection: UsagePageCostSelection | UsageCostMode | null):
  UsageSelectedCostAccumulator {
  const mode = typeof selection === 'string' ? selection : selection ? resolveUsagePageCostSelectionMode(selection)
    : (cost as AggregatedUsageCost)[usageCostAggregationBasis]?.mode ?? cost.selectedBasis?.mode ?? 'auto';
  const witnessed = typeof selection === 'string' ? resolveUsageCostBasis(cost, mode)
    : readUsageCostBasisForSelection(cost, selection);
  const selected = typeof selection === 'string' ? witnessed : matchUsageCostBasisToSelection(witnessed, selection);
  const missing = readUsageSelectedCostMissing(cost, mode, witnessed)
    ?? (witnessed && !selected && isMonetaryUsageFact(witnessed) ? 'basis_unavailable' : undefined);
  return { available: true, selected, ...(missing ? { missing } : {}) };
}

/** Whether a part of this cost has no amount in the selected kind of money. */
export function isUsageCostPartial(cost: UsageObservationCost, selection: UsagePageCostSelection | UsageCostMode | null): boolean {
  const { selected, missing } = selectUsageCostBucket(cost, selection);
  return missing !== undefined || selected?.partial === true;
}

/** How far a total cost can be claimed: usage that was not read lowers every kind of money, a part without an amount only the kind it lacks. */
export function boundUsageCostTotal(coverage: Parameters<typeof readUsageCoverageTotalBound>[0], partial: boolean): UsageCoverageTotalBound {
  const bound = readUsageCoverageTotalBound(coverage, 'cost');
  return bound === 'exact' && partial ? 'at_least' : bound;
}

export function readUsageCostTotalBound(accounting: Pick<UsageAnalyticsQueryResponse, 'totals' | 'coverage'> | undefined,
  selection: UsagePageCostSelection | UsageCostMode | null): UsageCoverageTotalBound {
  return boundUsageCostTotal(accounting?.coverage, accounting !== undefined && isUsageCostPartial(accounting.totals.cost, selection));
}

/** Zero beside usage without a price says nothing about the cost of both: it is unknown, never "at least $0.00". */
function readUsagePricedAmount(amountUsd: number | null, missing: UsageSelectedCostAccumulator['missing']): number | null {
  return amountUsd === 0 && missing === 'unpriced' ? null : amountUsd;
}

/** Completeness and genuinely unpriced usage are independent chart facts. */
export function projectUsageSelectedCostBucket({ selected: basis, missing }: UsageSelectedCostAccumulator): UsageCostBucketProjection {
  const amountUsd = readUsagePricedAmount(basis?.amountUsd ?? null, missing);
  return { basis, amountUsd, partial: basis?.partial === true,
    unavailableReason: missing === 'unpriced' ? (amountUsd !== null ? 'part_unpriced' : 'unpriced')
      : missing ?? (basis ? null : 'basis_unavailable') };
}

export function projectUsageCostBucket(cost: UsageObservationCost, selection: UsagePageCostSelection | UsageCostMode | null):
  UsageCostBucketProjection {
  return projectUsageSelectedCostBucket(selectUsageCostBucket(cost, selection));
}

const readUsageTotalCostMissing = (total: UsageObservationCost, mode: UsageCostMode) =>
  readUsageSelectedCostMissing(total, mode, resolveUsageCostBasis(total, mode));

function readUsagePageCostUnavailableReason(response: UsageAnalyticsQueryResponse,
  costs: readonly UsageObservationCost[], total: UsageObservationCost, mode: UsageCostMode): NonNullable<UsagePageCostProjection['unavailableReason']> {
  const aggregate = (total as AggregatedUsageCost)[usageCostAggregationBasis];
  const compact = total.selectedBasis;
  if (aggregate?.mode === mode || (compact?.mode === mode && compact.missing !== undefined)) {
    return projectUsageCostBucket(total, mode).unavailableReason ?? 'basis_unavailable';
  }
  // Legacy compact responses may only carry the witnessed price in the page facts.
  const hasMoney = (response.costPresentation !== undefined && response.costPresentation.source !== 'no_tokens')
    || response.costFacts?.some(isMonetaryUsageFact)
    || costs.some(hasMonetaryUsageCost);
  return hasMoney ? 'basis_unavailable' : 'unpriced';
}

/**
 * Best available resolves reported -> API-priced -> estimated for every contribution and keeps
 * a mixed aggregate labelled. Explicit modes and unknown money remain unavailable. Raw facts
 * and query-time tariffs remain unchanged; leaders and buckets use the same aggregation owner.
 */
export function projectUsagePageCost(response: UsageAnalyticsQueryResponse, mode: UsageCostMode,
  selected?: UsagePageCostSelection | null): UsagePageCostProjection {
  const rows = response.contributions;
  const completed = readUsagePageCostProjectionBasis(response);
  const retain = (projection: UsagePageCostProjection) => {
    if (selected === undefined && completed?.mode === mode) {
      completed.pageInput = response;
      completed.pageProjection = projection;
    }
    return projection;
  };
  if (selected === undefined && completed?.mode === mode && completed.pageProjection) {
    const previous = completed.pageProjection;
    if (completed.pageInput === response) return previous;
    const projected = previous.accounting;
    return retain({ ...previous, accounting: { ...response, totals: projected.totals,
      series: projected.series, breakdowns: projected.breakdowns, leaders: projected.leaders,
      modelTimeline: projected.modelTimeline, engineTimeline: projected.engineTimeline,
      coverage: projected.coverage && { ...response.coverage!, status: projected.coverage.status,
        reasons: projected.coverage.reasons, ranked: projected.coverage.ranked },
    } });
  }
  // Raw aggregate facts cannot reconstruct per-row selection after JSON transport.
  // Responses without contribution detail already carry the selected presentation.
  const presentation = response.costPresentation;
  if (!rows && presentation?.mode === mode) {
    const rawBasis = resolveUsageCostBasis(response.totals.cost, mode);
    const kind = mode === 'auto' ? rawBasis?.source === presentation.source ? rawBasis.kind : 'mixed' : mode;
    const selection = selected === undefined ? { kind, currency: presentation.currency, mode } : selected;
    const matches = selection && selection.currency === presentation.currency && resolveUsagePageCostSelectionMode(selection) === mode
      && (selection.mode === 'auto' || selection.kind === 'mixed' || selection.kind === kind);
    const amountUsd = matches ? readUsagePricedAmount(presentation.effectiveUsd, readUsageTotalCostMissing(response.totals.cost, mode)) : null;
    return { selection, amountUsd, unavailableReason: !matches ? 'basis_unavailable'
      : amountUsd === null && presentation.effectiveUsd === 0 ? 'unpriced' : null, accounting: response };
  }
  const costs = (rows ? resolveUsageContributionCosts(rows, mode) : [response.totals.cost])
    .filter(cost => !(cost as AggregatedUsageCost)[usageCostAggregationBasis]?.covered);
  // Compact partial populations have no selectable total. Their witnessed facts
  // still name the currency/mode for independently priced buckets and leaders;
  // they cannot supply an amount for the incomplete whole population.
  const availableFact = !rows ? response.costFacts?.find(fact => fact.kind !== 'unpriced'
    && fact.amountUsd !== null && (mode === 'auto' || fact.kind === mode)) : undefined;
  const selection = selected === undefined ? resolveUsagePageCostSelection(costs, mode)
    ?? (availableFact ? { kind: mode === 'auto' ? 'mixed' as const : mode, currency: availableFact.currency, mode } : null) : selected;
  const selectedMode = selection ? resolveUsagePageCostSelectionMode(selection) : mode;
  const total = rows ? aggregateUsageContributionCosts(rows, selectedMode) : response.totals.cost;
  const amountUsd = readUsagePricedAmount(resolveUsageCostForSelection(total, selection)
    ?? (resolveUsageCostBasis(total, selectedMode) === null && resolveEffectiveUsageCostUsd(total, selectedMode) === 0 ? 0 : null),
    readUsageTotalCostMissing(total, selectedMode));
  const unavailableReason = amountUsd === null
    ? readUsagePageCostUnavailableReason(response, costs, total, selectedMode) : null;
  if (!rows?.length || !selection) return retain({ selection, amountUsd, unavailableReason, accounting: response });
  const ranking = reprojectUsageLeaders(response, rows, selectedMode,
    (_raw, contributions) => aggregateUsageContributionCosts(contributions, selectedMode));
  const projection = { selection, amountUsd, unavailableReason, accounting: { ...response, ...ranking,
    totals: { ...response.totals, cost: total },
  } };
  return retain(projection);
}

/** All observed monetary kinds remain separate, including simultaneous facts. */
function readUsageCostFact(cost: UsageObservationCost, kind: UsageCostBasis['kind']): UsageCostBasis | undefined {
  let amountUsd: number;
  let source: string;
  let field: string;
  if (kind === 'reported') {
    const value = cost.reportedUsd;
    if (value === null || cost.costSource === vendorApiEquivalentUsageCostSource) return undefined;
    amountUsd = value;
    if (!(amountUsd > 0 || cost.costSource === 'provider_reported')) return undefined;
    source = 'provider_reported';
    field = 'reportedUsd';
  } else if (kind === 'estimated') {
    const value = cost.estimatedUsd;
    if (value === null) return undefined;
    amountUsd = value;
    if (!(amountUsd > 0 || cost.costSource === 'pricing_estimate')) return undefined;
    source = 'pricing_estimate'; field = 'estimatedUsd';
  } else if (kind === 'invoice') {
    const value = cost.invoiceUsd;
    if (value == null) return undefined;
    amountUsd = value;
    if (!(amountUsd > 0 || cost.costSource === 'invoice')) return undefined;
    source = 'invoice'; field = 'invoiceUsd';
  } else {
    if (cost.apiEquivalentUsd === undefined) return undefined;
    amountUsd = cost.apiEquivalentUsd; source = cost.pricingSource ?? 'catalog'; field = 'apiEquivalentUsd';
  }
  const fact = { kind, amountUsd, currency: kind === 'api_equivalent' ? 'USD' : cost.currency, source };
  return transferUsageMoney(cost, field, fact.amountUsd, fact, 'amountUsd');
}

const usageCostFactKinds = ['reported', 'estimated', 'invoice', 'api_equivalent'] as const satisfies readonly UsageCostBasis['kind'][];

export function resolveUsageCostFacts(cost: UsageObservationCost): UsageCostBasis[] {
  const vendor = readVendorApiEquivalentUsageCost(cost);
  return usageCostFactKinds.flatMap(kind => {
    const fact = readUsageCostFact(cost, kind);
    if (kind === 'api_equivalent' && vendor) return fact ? [vendor, fact] : [vendor];
    return fact ? [fact] : [];
  });
}

/** A monetary value is available only when its selected basis is witnessed. */
export function resolveUsageCostBasis(cost: UsageObservationCost, mode: UsageCostMode): UsageSelectedCostBasis | null {
  const aggregation = (cost as AggregatedUsageCost)[usageCostAggregationBasis];
  if (aggregation?.mode === mode) {
    return aggregation.available ? aggregation.selected ?? null : null;
  }
  if (cost.selectedBasis?.mode === mode) {
    return cost.selectedBasis.value && cost.effectiveUsd !== undefined
      ? withUsageMoney<UsageSelectedCostBasis>({ ...cost.selectedBasis.value, amountUsd: cost.effectiveUsd },
        { amountUsd: readUsageMoney(cost, 'effectiveUsd', cost.effectiveUsd) }) : null;
  }
  if (hasUnresolvedUsageReportedTotalScope(cost, mode)) return null;
  if (mode === 'api_equivalent') return readUsageCostFact(cost, mode) ?? null;
  if (cost.currency === 'MIXED' || cost.costSource === 'none' && cost.apiEquivalentUsd === undefined) return null;
  for (const kind of usageCostFactPriority(mode)) {
    if (kind === 'api_equivalent') {
      const vendor = readVendorApiEquivalentUsageCost(cost);
      if (vendor) return vendor;
    }
    const fact = readUsageCostFact(cost, kind);
    if (fact) return fact;
  }
  return null;
}

/** Compact delivery retains the resolved selection, not the private report-scope identifiers. */
export function serializeUsageCostBasis(cost: UsageObservationCost, mode: UsageCostMode): UsageObservationCost {
  const selected = resolveUsageCostBasis(cost, mode);
  const missing = readUsageSelectedCostMissing(cost, mode, selected);
  const { effectiveUsd: _effective, selectedBasis: _previous, ...observed } = cost;
  const emptyPopulation = cost.selectedBasis?.value === null && cost.effectiveUsd === 0;
  const selection = { mode, ...(missing || (!selected && !emptyPopulation) ? { missing: missing ?? null } : {}) };
  return selected ? withUsageMoney<UsageObservationCost>({ ...observed, effectiveUsd: selected.amountUsd,
    selectedBasis: { ...selection, value: { kind: selected.kind, currency: selected.currency, source: selected.source,
      ...(selected.partial ? { partial: selected.partial } : {}) } } },
    { effectiveUsd: readUsageMoney(selected, 'amountUsd', selected.amountUsd) })
    : { ...observed, ...(emptyPopulation ? { effectiveUsd: 0 } : {}),
      selectedBasis: { ...selection, value: null } };
}

/** Empty population zero is mode-independent and attributes no report or tariff basis. */
export function resolveEffectiveUsageCostUsd(cost: UsageObservationCost, mode: UsageCostMode): number | null {
  return resolveUsageCostBasis(cost, mode)?.amountUsd
    ?? (cost.selectedBasis?.value === null && cost.effectiveUsd === 0 ? 0 : null);
}

export function resolveUsageCostPresentationSource(cost: UsageObservationCost, mode: UsageCostMode): string {
  return resolveUsageCostBasis(cost, mode)?.source ?? 'none';
}

/** One grouping key is used by both query aggregation and price reprojection. */
export function resolveUsageContributionDimensionKey(row: Pick<UsageAnalyticsContribution,
  'agentId' | 'modelId' | 'sessionId' | 'projectKey' | 'workspaceId' | 'backendMode' | 'source'> & { machineId?: string | null },
  dimension: NonNullable<UsageAnalyticsQueryRequest['breakdowns']>[number] | 'engine'): string | null {
  if (dimension === 'engine') return row.agentId ? row.backendMode ? `${row.agentId}:${row.backendMode}` : row.agentId : null;
  if (dimension === 'model') return canonicalUsageModelPriceId(row.modelId);
  const fields = { agent: 'agentId', model: 'modelId', session: 'sessionId', project: 'projectKey', workspace: 'workspaceId',
    machine: 'machineId', backendMode: 'backendMode', source: 'source' } as const;
  return row[fields[dimension]] ?? null;
}
