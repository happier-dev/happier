import { readUsageContributionCount } from './usageJoinedContributions.js';
import { COACH_VENDOR_FACTS } from './coach/coachVendorFacts.js';
import type { UsageObservationTokens, UsageAnalyticsContribution, UsageAnalyticsQueryRequest, UsageAnalyticsQueryResponse, UsageObservationCost, UsageTokenCategories } from './usageAnalyticsContracts.js';
import { resolveUsageModelPrice, type ResolvedUsageModelPrice, type UsageModelPriceCatalog, type UsageModelPriceOverridesV1, type UsageModelPriceRates } from './usageModelPriceSchemas.js';
import { hasWholeUsageTokenCategories, hasZeroUsageTokens, readUsagePricingTokenCategories } from './usageTokenCategories.js';
import { createUsageSourceCostFacts } from './usageCostFactTotals.js';
import { reprojectUsageLeadersSteps, usageTimelinePartitionKey, type UsageAnalyticsPricingPartitions, type UsageBreakdownContextRow, type UsageLeaderDimension } from './usageLeaderProjection.js';
import { usageCostAggregationBasis } from './usageAggregation.js';
import { addUsageMoney, createUsageMoneyAccumulator, subtractUsageMoney, multiplyUsageMoney, divideUsageMoneyByMillion, usageMoneyFromNumber,
  usageMoneyToNumber, readUsageMoney, withUsageMoney, type ExactUsageMoney } from './usageMoney.js';

import { resolveUsageCostBasis, resolveUsageCostFacts, readUsagePageCostProjectionBasis, usagePageCostProjectionBasis, type UsageCostMode } from './usageCostFacts.js';
import { hasCompleteUsageCostEvidence, repriceUsageAnalyticsCoverage } from './usageAnalyticsDemandProjection.js';
export { hasCompleteUsageCostEvidence, repriceUsageAnalyticsCoverage } from './usageAnalyticsDemandProjection.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { repriceUsageAnalyticsSummary } from './usageSummary.js';
import { buildUsagePricedProjectionSteps } from './usagePricingPopulation.js';
import { usageModelCostOperandKey, type UsagePricingReuse } from './usagePricingReuse.js';
export { createUsagePricingReuse, retainUsageModelPriceCatalog, type UsagePricingReuse, type UsagePricingReuseCheckpoint } from './usagePricingReuse.js';
export { projectUsageAnalyticsSummary, projectUsageAnalyticsSummarySteps } from './usageSummary.js';
export { collectUsageAnalyticsBatchDelivery, projectUsageAnalyticsBatchDelivery, readUsageContributionProjection,
    encodeUsageAnalyticsBatchDelivery, readUsageContributionEncoding,
    type UsageContributionProjection } from './usageAnalyticsBatchDelivery.js';
export * from './usageCostFacts.js';

/** Standard catalog USD tariff over nonoverlapping token categories, never an invoice. */
export interface UsageModelCostEstimate {
  total: number;
  input: number;
  output: number;
  estimatedUsd: number;
  price: ResolvedUsageModelPrice;
  breakdown?: Readonly<{ cacheSavingsUsd: number }>;
}

export function createUsageCacheSavingsAccumulator() {
  const savings = createUsageMoneyAccumulator(usageMoneyFromNumber(0));
  let complete = true;
  return {
    add(estimate: UsageModelCostEstimate | null, tokens: UsageAnalyticsContribution['tokens']) {
      if (!estimate && tokens.cacheRead !== 0) complete = false;
      if (estimate?.breakdown) savings.add(readUsageMoney(estimate.breakdown, 'cacheSavingsUsd', estimate.breakdown.cacheSavingsUsd));
    },
    get amountUsd() { return usageMoneyToNumber(savings.value()); },
    get complete() { return complete; },
  };
}

/** A deferred live resolver is needed only when pricing changes; an explicit checkpoint admits its operands. */
export type UsagePricingReuseSource = UsagePricingReuse | (() => UsagePricingReuse | undefined);

export function estimateUsageModelCost(modelId: string | null | undefined, categories: UsageTokenCategories | null,
  catalog: UsageModelPriceCatalog, overrides: UsageModelPriceOverridesV1 = {}): UsageModelCostEstimate | null {
  return estimateResolvedUsageModelCost(resolveUsageModelPrice(modelId, catalog, overrides), categories);
}

/** One projection resolves each model and calculates each distinct exact token operand once. */
export function createUsageModelCostEstimator(catalog: UsageModelPriceCatalog, overrides: UsageModelPriceOverridesV1 = {},
  reuse?: UsagePricingReuse) {
  const prices = new Map<string | null | undefined, { price: ResolvedUsageModelPrice | null; operands?: UsageModelCostOperands }>();
  const resolveTariff = (modelId: string | null | undefined) => {
    let resolved = prices.get(modelId);
    if (!resolved) {
      const price = resolveUsageModelPrice(modelId, catalog, overrides);
      resolved = { price, ...(price ? { operands: admitUsageModelCostOperands(price) } : {}) };
      prices.set(modelId, resolved);
    }
    return resolved;
  };
  const estimates = new Map<string, UsageModelCostEstimate | null>();
  const estimate = (modelId: string | null | undefined, categories: UsageTokenCategories | null): UsageModelCostEstimate | null => {
    if (reuse) return reuse.estimate(modelId, categories, () => {
      const { price, operands } = resolveTariff(modelId);
      return estimateResolvedUsageModelCost(price, categories, operands);
    });
    const { price, operands } = resolveTariff(modelId);
    // Without a tariff every token operand has the same unpriced result.
    if (!price) return null;
    const key = usageModelCostOperandKey(modelId, categories);
    if (!estimates.has(key)) estimates.set(key, estimateResolvedUsageModelCost(price, categories, operands));
    return estimates.get(key)!;
  };
  return Object.assign(estimate, { readTariff: (modelId: string | null | undefined) => resolveTariff(modelId).price });
}

function isAnthropicCatalogTariff(rates: UsageModelPriceRates): boolean {
  return 'provider' in rates && rates.provider === 'anthropic';
}

type UsageModelCostOperands = Readonly<Record<'input' | 'output' | 'reasoning' | 'cacheRead' | 'cacheWrite' | 'longCacheWritePremium' | 'cacheSavings', ExactUsageMoney>>;
function admitUsageModelCostOperands({ rates }: ResolvedUsageModelPrice): UsageModelCostOperands {
  const input = usageMoneyFromNumber(rates.inputUsdPerMillion);
  const output = usageMoneyFromNumber(rates.outputUsdPerMillion);
  const cacheWrite = usageMoneyFromNumber(rates.cacheWriteUsdPerMillion ?? 0);
  // The catalog's one write rate is Anthropic's five-minute price. A rate the person entered covers every write.
  const longCacheWritePremium = isAnthropicCatalogTariff(rates)
    ? subtractUsageMoney(usageMoneyFromNumber(rates.inputUsdPerMillion * COACH_VENDOR_FACTS.cache.longWriteMultiplier), cacheWrite)
    : usageMoneyFromNumber(0);
  return { input, output, reasoning: rates.reasoningUsdPerMillion === undefined ? output : usageMoneyFromNumber(rates.reasoningUsdPerMillion),
    cacheRead: usageMoneyFromNumber(rates.cacheReadUsdPerMillion ?? 0), cacheWrite, longCacheWritePremium,
    cacheSavings: subtractUsageMoney(input, rates.cacheReadUsdPerMillion === undefined ? input : usageMoneyFromNumber(rates.cacheReadUsdPerMillion)) };
}

/** One output rate prices a whole output exactly. A different reasoning rate needs the split. */
function needsUsageReasoningSplit(price: ResolvedUsageModelPrice | null, categories: UsageTokenCategories): boolean {
  const reasoningRate = price?.rates.reasoningUsdPerMillion;
  return categories.reasoning === null && reasoningRate !== undefined && reasoningRate !== price!.rates.outputUsdPerMillion;
}

export function readUsageUnpricedSource(price: ResolvedUsageModelPrice | null, categories: UsageTokenCategories | null) {
  return categories === null || needsUsageReasoningSplit(price, categories) ? 'token_categories_unknown' : 'model_price_unknown';
}

function estimateResolvedUsageModelCost(price: ResolvedUsageModelPrice | null, categories: UsageTokenCategories | null,
  admitted?: UsageModelCostOperands): UsageModelCostEstimate | null {
  if (!price || !hasWholeUsageTokenCategories(categories) || needsUsageReasoningSplit(price, categories)) return null;
  const { rates } = price;
  if (categories.cacheRead > 0 && rates.cacheReadUsdPerMillion === undefined
    || categories.cacheWrite > 0 && rates.cacheWriteUsdPerMillion === undefined) return null;
  const operands = admitted ?? admitUsageModelCostOperands(price);
  const component = (field: Exclude<keyof UsageObservationTokens, 'total'>) => {
    const tokens = categories[field];
    return tokens === null ? usageMoneyFromNumber(0) : multiplyUsageMoney(readUsageMoney(categories, field, tokens), operands[field]);
  };
  const inputMoney = divideUsageMoneyByMillion(addUsageMoney(addUsageMoney(component('input'), component('cacheRead')),
    addUsageMoney(component('cacheWrite'), multiplyUsageMoney(usageMoneyFromNumber(categories.longCacheWrite ?? 0), operands.longCacheWritePremium))));
  const outputMoney = divideUsageMoneyByMillion(addUsageMoney(component('output'), component('reasoning')));
  const totalMoney = addUsageMoney(inputMoney, outputMoney);
  const input = usageMoneyToNumber(inputMoney);
  const output = usageMoneyToNumber(outputMoney);
  const total = usageMoneyToNumber(totalMoney);
  if (!Number.isFinite(total)) return null;
  const cacheSavings = divideUsageMoneyByMillion(multiplyUsageMoney(readUsageMoney(categories, 'cacheRead', categories.cacheRead),
    operands.cacheSavings));
  return withUsageMoney({ total, input, output, estimatedUsd: total, price,
    ...(cacheSavings.units > 0n ? { breakdown: withUsageMoney({ cacheSavingsUsd: usageMoneyToNumber(cacheSavings) },
      { cacheSavingsUsd: cacheSavings }) } : {}) },
    { total: totalMoney, input: inputMoney, output: outputMoney, estimatedUsd: totalMoney });
}

/** Query-only price projection. Original reported/invoice/legacy estimate fields are immutable inputs. */
export function repriceUsageObservationCost(rawCost: UsageObservationCost, modelId: string | null | undefined,
  categories: UsageTokenCategories | null, catalog: UsageModelPriceCatalog,
  overrides: UsageModelPriceOverridesV1 = {}, mode: UsageCostMode = 'auto'): UsageObservationCost {
  return priceUsageObservation(rawCost, modelId, categories, catalog, overrides, mode).cost;
}

/** Selected money and cache savings consume the same tariff calculation. */
export function priceUsageObservation(rawCost: UsageObservationCost, modelId: string | null | undefined,
  categories: UsageTokenCategories | null, catalog: UsageModelPriceCatalog,
  overrides: UsageModelPriceOverridesV1, mode: UsageCostMode,
  estimate: UsageModelCostEstimate | null = estimateUsageModelCost(modelId, categories, catalog, overrides),
): { cost: UsageObservationCost; estimate: UsageModelCostEstimate | null } {
  const { apiEquivalentUsd: _old, pricingSource: _source, effectiveUsd: _effective, selectedBasis: _selectedBasis, ...observed } = rawCost;
  // Admit each raw decimal once before the same cost fans out to rankings,
  // calendars and compact pricing groups. Numeric replacements still invalidate
  // provenance through readUsageMoney's existing public-value witness.
  const breakdown = observed.breakdown ? withUsageMoney(observed.breakdown, Object.fromEntries(
    Object.entries(observed.breakdown).map(([field, amount]) => [field, readUsageMoney(observed.breakdown!, field, amount)]))) : undefined;
  const money = Object.fromEntries((['reportedUsd', 'estimatedUsd', 'invoiceUsd'] as const)
    .flatMap(field => { const value = observed[field]; return value == null ? [] : [[field, readUsageMoney(observed, field, value)]]; }));
  const projected: UsageObservationCost = observed;
  if (breakdown) projected.breakdown = breakdown;
  const source = estimate ? estimate.price.source === 'catalog' ? `litellm:${catalog.provenance.revision}`
    : `user:${estimate.price.source}:${modelId}` : undefined;
  // A money-only observation adds no token-tariff population. Its unknown model
  // must not make otherwise fully priced tokens incomplete.
  const apiMoney = estimate ? readUsageMoney(estimate, 'total', estimate.total)
    : hasZeroUsageTokens(categories) ? usageMoneyFromNumber(0) : undefined;
  // This rest object is owned by this call. Build its monetary fields before
  // publishing provenance, rather than copying a JSON-shaped cost per phase.
  if (apiMoney) {
    projected.apiEquivalentUsd = usageMoneyToNumber(apiMoney);
    projected.pricingSource = estimate ? source : 'no_tokens';
    money.apiEquivalentUsd = apiMoney;
  }
  const priced = withUsageMoney(projected, money);
  const selected = resolveUsageCostBasis(priced, mode);
  if (!selected) return { estimate, cost: priced };
  priced.effectiveUsd = selected.amountUsd;
  return { estimate, cost: withUsageMoney(priced,
    { effectiveUsd: readUsageMoney(selected, 'amountUsd', selected.amountUsd) }) };
}

/** Recompute history from the admitted contribution projection, retaining the original money facts. */
export function repriceUsageAnalyticsResponse(value: UsageAnalyticsQueryResponse, catalog: UsageModelPriceCatalog,
  overrides: UsageModelPriceOverridesV1 = {}, mode: UsageCostMode = 'auto',
  rankingDemand?: Pick<UsageAnalyticsQueryRequest, 'breakdowns' | 'includeLeaders' | 'topLimit'>,
  reuse?: UsagePricingReuseSource): UsageAnalyticsQueryResponse {
  const steps = repriceUsageAnalyticsResponseSteps(value, catalog, overrides, mode, rankingDemand, () => false, reuse);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

type UsagePriceGroup = {
  modelId: UsageAnalyticsContribution['modelId'];
  cost: UsageObservationCost;
  keys: readonly (string | symbol)[];
  projection: ReturnType<typeof priceUsageObservation>;
};

function hasSameScalarUsageCost(cost: UsageObservationCost, basis: UsagePriceGroup): boolean {
  const keys = Reflect.ownKeys(cost);
  return keys.length === basis.keys.length && keys.every((key, index) => {
    if (typeof key === 'symbol' || key !== basis.keys[index]) return false;
    const raw: unknown = Reflect.get(cost, key);
    return (raw === null || typeof raw !== 'object') && Object.is(raw, Reflect.get(basis.cost, key));
  });
}

/** The server services I/O between committed pricing operands; synchronous callers drain the same owner. */
export function* repriceUsageAnalyticsResponseSteps(value: UsageAnalyticsQueryResponse, catalog: UsageModelPriceCatalog,
  overrides: UsageModelPriceOverridesV1 = {}, mode: UsageCostMode = 'auto',
  rankingDemand?: Pick<UsageAnalyticsQueryRequest, 'breakdowns' | 'includeLeaders' | 'topLimit'>,
  shouldYield: () => boolean = () => true, reuse?: UsagePricingReuseSource,
  { groupRankedPrices = false, projectedRows, rankedRows, chartRows, contextRows, includeCalendar }: {
    groupRankedPrices?: boolean;
    /** Freshly projected rows whose ownership passes to this reducer. */
    projectedRows?: Iterable<UsageAnalyticsContribution>;
    /** Entity operands admitted in the same snapshot as the time operands. */
    rankedRows?: ReadonlyMap<UsageLeaderDimension, readonly UsageAnalyticsContribution[]>;
    chartRows?: readonly UsageAnalyticsContribution[];
    contextRows?: readonly UsageBreakdownContextRow[];
    includeCalendar?: boolean;
  } = {}): Generator<void, UsageAnalyticsQueryResponse, void> {
  const completed = readUsagePageCostProjectionBasis(value);
  const deferred = typeof reuse === 'function';
  if (!projectedRows && (!reuse || deferred) && !rankingDemand && completed?.mode === mode
    && completed.catalog === catalog && sameStrictJsonValue(completed.overrides, overrides)) return value;
  const pricing = deferred ? reuse() : reuse;
  const rows = projectedRows ?? value.contributions;
  if (value.summary && !rows) return repriceUsageAnalyticsSummary(value, catalog, overrides, mode, pricing);
  if (!rows) return { ...value, priceCatalog: catalog };
  const completeCostEvidence = hasCompleteUsageCostEvidence(value);
  const facts = createUsageSourceCostFacts();
  const cacheSavings = value.insights ? createUsageCacheSavingsAccumulator() : undefined;
  const estimateCost = createUsageModelCostEstimator(catalog, overrides, pricing);
  const contributions: UsageAnalyticsContribution[] = [];
  // Ranked delivery can share a price for equal scalar operands while keeping the
  // admitted sequence. Calendar insertion order and rank ties follow that sequence.
  const groups = groupRankedPrices ? new Map<UsageModelCostEstimate, UsagePriceGroup>() : undefined;
  const priceRow = (row: UsageAnalyticsContribution) => {
    const categories = readUsagePricingTokenCategories(row);
    const estimated = estimateCost(row.modelId, categories);
    const group = estimated ? groups?.get(estimated) : undefined;
    const projection = group && row.modelId === group.modelId && hasSameScalarUsageCost(row.cost, group)
      ? group.projection
      : priceUsageObservation(row.cost, row.modelId, categories, catalog, overrides, mode, estimated);
    if (groups && estimated && !group) groups.set(estimated, { modelId: row.modelId, cost: row.cost, keys: Reflect.ownKeys(row.cost), projection });
    return { ...projection, categories };
  };
  if (value.summary?.pricing && value.contributions && !projectedRows) {
    // Request evidence is a subset of the summary's accounted population.
    // Reprice the rows independently of the totals and chart facts.
    for (const row of value.contributions) {
      contributions.push({ ...row, cost: priceRow(row).cost });
      if (shouldYield()) yield;
    }
    return repriceUsageAnalyticsSummary({ ...value, contributions }, catalog, overrides, mode, pricing);
  }
  for (const row of rows) {
    const { estimate, cost, categories } = priceRow(row);
    cacheSavings?.add(estimate, row.tokens);
    const existing = resolveUsageCostFacts(cost);
    const base = { tokens: row.tokens, eventCount: row.eventCount ?? 1, asOfMs: row.observedAtMs,
      complete: row.eventCount !== undefined && completeCostEvidence };
    const contributionCount = readUsageContributionCount(row);
    for (const fact of existing) facts.add({ ...base, ...fact }, contributionCount);
    if (!estimate && cost.apiEquivalentUsd === undefined) facts.add({ ...base, kind: 'unpriced', currency: 'USD', amountUsd: null,
      source: readUsageUnpricedSource(estimateCost.readTariff(row.modelId), categories), complete: false }, contributionCount);
    if (projectedRows) {
      row.cost = cost;
      contributions.push(row);
    } else contributions.push({ ...row, cost });
    if (shouldYield()) yield;
  }
  const { total: totalPartition, project: buildPartition } = yield* buildUsagePricedProjectionSteps(contributions, mode, shouldYield);
  const totalPopulation = totalPartition.population;
  const partitions: UsageAnalyticsPricingPartitions = { totals: totalPopulation, series: new Map(), ranked: new Map(), timelines: new Map() };
  const pricePartition = function* (rows: readonly UsageAnalyticsContribution[]) {
    return rows.length === contributions.length ? totalPartition
      : yield* buildPartition(rows);
  };
  const totalCost = totalPartition.cost;
  const projectCost = function* (raw: UsageObservationCost, rows: readonly UsageAnalyticsContribution[], range?: { bucketStartMs: number; bucketEndMs: number }, prepared?: typeof totalPartition): Generator<void, UsageObservationCost, void> {
    const part = prepared ?? (yield* pricePartition(rows));
    if (range) partitions.series.set(usageTimelinePartitionKey('series', range), part.population);
    if (rankingDemand || rows.length === 0) return part.cost;
    const { apiEquivalentUsd: _old, pricingSource: _source, effectiveUsd: _effective, selectedBasis: _selected, ...observed } = raw;
    const allPriced = part.hasPrices;
    const exactApi = part.api;
    const updated: UsageObservationCost = allPriced ? withUsageMoney({ ...observed,
      apiEquivalentUsd: usageMoneyToNumber(exactApi),
      pricingSource: rows.length ? part.pricingSource : `litellm:${catalog.provenance.revision}`,
    }, { apiEquivalentUsd: exactApi }) : observed;
    const aggregated = part.cost;
    const selected = resolveUsageCostBasis(aggregated, mode);
    const selectedCost = { ...updated, [usageCostAggregationBasis]: aggregated[usageCostAggregationBasis] };
    return selected ? withUsageMoney({ ...selectedCost, effectiveUsd: selected.amountUsd },
      { effectiveUsd: readUsageMoney(selected, 'amountUsd', selected.amountUsd) }) : selectedCost;
  };
  const rank = rankedRows && function* (dimension: UsageLeaderDimension) {
    const admitted = rankedRows.get(dimension);
    if (!admitted) return undefined;
    return yield* priceRows(admitted);
  };
  function* priceRows(admitted: readonly UsageAnalyticsContribution[]) {
    const rows: UsageAnalyticsContribution[] = [];
    for (const row of admitted) {
      rows.push({ ...row, cost: priceRow(row).cost });
      if (shouldYield()) yield;
    }
    const { total, project } = yield* buildUsagePricedProjectionSteps(rows, mode, shouldYield);
    return { rows, price: function* (subset: readonly UsageAnalyticsContribution[]) {
      return subset.length === rows.length ? total : yield* project(subset);
    } };
  }
  const chart = chartRows && (value.series || value.modelTimeline || value.engineTimeline || includeCalendar)
    ? yield* priceRows(chartRows) : undefined;
  if (chart && includeCalendar) partitions.calendarRows = chart.rows;
  const ranking = yield* reprojectUsageLeadersSteps(value, contributions, mode, projectCost, rankingDemand,
    { partitions, price: pricePartition, rank, chart, contextRows }, shouldYield);
  const totals = { ...value.totals, cost: yield* projectCost(value.totals.cost, contributions) };
  const selected = resolveUsageCostBasis(totalCost, mode);
  const costPresentation = selected ? { mode, effectiveUsd: selected.amountUsd, currency: selected.currency, source: selected.source } : undefined;
  const groupedFacts = facts.values();
  const unknown = groupedFacts.some(fact => fact.kind === 'unpriced');
  const coverage = repriceUsageAnalyticsCoverage(value.coverage, ranking.coverage, unknown);
  let insights = value.insights;
  if (insights) {
    const { cacheSavingsUsd: _oldSavings, ...otherInsights } = insights;
    insights = { ...otherInsights, ...(cacheSavings?.complete ? { cacheSavingsUsd: cacheSavings.amountUsd } : {}) };
  }
  const response = { ...value, totals, contributions, costFacts: groupedFacts, priceCatalog: catalog, costPresentation, coverage, insights,
    series: ranking.series,
    breakdowns: ranking.breakdowns, leaders: ranking.leaders, modelTimeline: ranking.modelTimeline, engineTimeline: ranking.engineTimeline };
  Object.defineProperty(totals.cost, usagePageCostProjectionBasis, { value: { response, mode, catalog, overrides, partitions } });
  return response;
}
