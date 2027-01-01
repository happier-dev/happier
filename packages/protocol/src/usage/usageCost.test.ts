import { withUsageMoney, readUsageMoney } from './usageMoney.js';
import * as usageMoney from './usageMoney.js';
import { expect, it, vi } from 'vitest';
import { admitUsageAnalyticsServerPrices, projectUsageAnalyticsSummary, projectUsagePageCost, repriceUsageAnalyticsResponse, repriceUsageAnalyticsResponseSteps, repriceUsageObservationCost, resolveUsageCostFacts, resolveUsageCostBasis, resolveEffectiveUsageCostUsd } from './usageCost.js';
import { bundledUsageModelPriceCatalog } from './usageModelPriceCatalog.js';
import { projectUsageCostBucket, readUsageCostTotalBound, serializeUsageCostBasis } from './usageCostFacts.js';
import { UsageAnalyticsQueryRequestSchema, UsageAnalyticsQueryResponseSchema, UsageObservationCostSchema, type UsageAnalyticsQueryResponse, type UsageObservationCost } from './usageAnalyticsContracts.js';
import { addUsageCostForMode, aggregateUsageContributionCosts, aggregateUsageCostPartitions, createEmptyUsageCost, createEmptyUsageTokens, resolveUsageContributionCosts } from './usageAggregation.js';
import { projectUsageAgentAccountingCalendar } from './usageAgentCalendar.js';
import { projectUsageContributionTotals, projectUsageRecordedActivity } from './usageActivityProjectionFacts.js';
import { buildUsagePricedPartition, buildUsagePricedProjectionSteps, buildUsagePricingPopulation, mergeUsagePricingPopulations, priceUsagePricingPopulation,
  resolveUsagePricingPopulationStates, type UsagePricingOperand } from './usagePricingPopulation.js';

import { createUsageModelCostEstimator, estimateUsageModelCost } from './usageCostProjection.js';
import { resolveObservedUsageTokenCategories } from './usageTokenCategories.js';

function finishProjection<T>(steps: Generator<void, T, void>): T {
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

it('retains the reported subtotal alongside a scoped vendor estimate', () => {
  const rows: { id: string; cost: UsageObservationCost }[] = [
    { id: 'vendor-turn', cost: { reportedUsd: null, estimatedUsd: null, currency: 'USD', reportedTotalId: 'vendor-total' } },
    { id: 'vendor-total', cost: { reportedUsd: 2, estimatedUsd: null, currency: 'USD',
      costSource: 'provider_reported_api_equivalent', reportedTotalContributionIds: ['vendor-turn'] } },
    { id: 'provider-turn', cost: { reportedUsd: 1, estimatedUsd: null, currency: 'USD', costSource: 'provider_reported' } },
  ];
  expect(resolveUsageCostBasis(aggregateUsageContributionCosts(rows, 'reported'), 'reported'))
    .toMatchObject({ kind: 'reported', amountUsd: 1, partial: true });
  expect(resolveUsageCostBasis(aggregateUsageContributionCosts(rows, 'auto'), 'auto'))
    .toMatchObject({ kind: 'mixed', amountUsd: 3 });
  const grouped = priceUsagePricingPopulation(buildUsagePricingPopulation(rows.map((row, index) => ({
    ...row, observedAtMs: index + 1, modelId: null, tokens: createEmptyUsageTokens(), tokenCategories: null, eventCount: 1,
  }))), bundledUsageModelPriceCatalog, {}, 'reported');
  expect(grouped.selected).toMatchObject({ kind: 'reported', amountUsd: 1, partial: true });
});

it('skips contribution identity reads when no whole reported total can cover the population', () => {
  let identities = 0;
  const cost = { reportedUsd: 1.25, estimatedUsd: null, currency: 'USD', costSource: 'provider_reported' as const };
  const rows = Array.from({ length: 64 }, (_, index) => ({
    get id() { identities++; return String(index); },
    cost: index === 0 ? { ...cost, reportedTotalId: 'report-outside-this-bucket' } : cost,
  }));
  const result = resolveUsageContributionCosts(rows, 'auto');
  expect(result).toEqual(rows.map(row => row.cost));
  expect(identities).toBe(0);
});

it('admits shared coverage once for all individual price facts', () => {
  const count = 64;
  const tokens = { ...createEmptyUsageTokens(), input: 1, total: 1 };
  const cost = { reportedUsd: 1, estimatedUsd: null, currency: 'USD', costSource: 'provider_reported' as const };
  const coverage: NonNullable<UsageAnalyticsQueryResponse['coverage']> = {
    status: 'partial', reasons: ['unpriced_tokens'], missingDimensions: [], range: { complete: true }, ranked: [], sources: [],
  };
  const baseline = UsageAnalyticsQueryResponseSchema.parse({ v: 1, coverage,
    totals: { eventCount: count, tokens, cost },
    contributions: Array.from({ length: count }, (_, index) => ({
      id: `row-${index}`, observedAtMs: index, eventCount: 1, tokens, cost, modelId: null,
      sessionId: null, turnId: null, agentId: null, machineId: null, projectKey: null, workspaceId: null, source: null,
    })),
  });
  const evidence = vi.spyOn(baseline.coverage!.reasons, 'map');
  const reasons = vi.spyOn(baseline.coverage!.reasons, 'every');
  const result = repriceUsageAnalyticsResponse(baseline, bundledUsageModelPriceCatalog);
  expect(result.costFacts).toContainEqual(expect.objectContaining({ kind: 'reported', complete: true, eventCount: count }));
  expect(evidence).toHaveBeenCalledTimes(1);
  // Only the aggregate coverage reads the reasons again, once, when it projects the result.
  expect(reasons).toHaveBeenCalledTimes(1);
});

it('preserves partial request categories while omitting them from tariff operands and classifying the missing evidence', () => {
  const tokens = { input: 119, output: null, reasoning: null, cacheRead: 45, cacheWrite: 3, total: 174 };
  const cost = createEmptyUsageCost();
  const input = UsageAnalyticsQueryResponseSchema.parse({ v: 1, totals: { eventCount: 1, tokens, cost },
    contributions: [{ id: 'claude-request', observedAtMs: 100, eventCount: 1, tokens, tokenCategories: tokens, cost,
      modelId: 'claude-sonnet-4-5', sessionId: 'session', turnId: 'turn', agentId: 'claude', machineId: null,
      projectKey: null, workspaceId: null, source: 'claude-assistant-usage' }],
  });
  const priced = repriceUsageAnalyticsResponse(input, bundledUsageModelPriceCatalog);
  expect(priced.contributions?.[0]?.tokenCategories).toEqual(tokens);
  expect(priced.costFacts).toContainEqual(expect.objectContaining({ kind: 'unpriced', amountUsd: null,
    source: 'token_categories_unknown', complete: false }));
  expect(priced.totals.cost.apiEquivalentUsd).toBeUndefined();
  expect(buildUsagePricingPopulation(priced.contributions ?? []).groups).toMatchObject([
    { modelId: 'claude-sonnet-4-5', categories: null, tokens },
  ]);
});

it('formats each occupied local day once across local midnight', () => {
  const earlier = Date.parse('2026-12-03T22:59:00Z');
  const later = Date.parse('2026-12-03T23:00:00Z');
  const rows = Array.from({ length: 64 }, (_, index) => ({ observedAtMs: index % 2 ? later : earlier, eventCount: 1 }));
  const iso = vi.spyOn(Date.prototype, 'toISOString');
  let activity: ReturnType<typeof projectUsageRecordedActivity>;
  let conversions: number;
  try {
    activity = projectUsageRecordedActivity(rows, 'both', 60);
    conversions = iso.mock.calls.length;
  } finally { iso.mockRestore(); }
  expect(activity).toEqual({ calendarDays: [{ date: '2026-12-03', eventCount: 32 }, { date: '2026-12-04', eventCount: 32 }],
    weekdayHourBuckets: [{ weekday: 4, hour: 23, eventCount: 32 }, { weekday: 5, hour: 0, eventCount: 32 }] });
  expect(conversions).toBe(2);
});

it('reuses grouped observed money while selecting each priced operand in witnessed order', () => {
  const count = 128;
  let scales = 0;
  const tokens = { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 };
  const rows = Array.from({ length: count }, (_, index) => ({ id: `row-${index}`, eventCount: 1,
    observedAtMs: index, modelId: 'model', tokens, tokenCategories: tokens,
    cost: withUsageMoney({ reportedUsd: 0.1, estimatedUsd: 0, invoiceUsd: null,
      currency: 'USD', billingContext: 'api_usage' as const, costSource: 'provider_reported' as const }, {
      reportedUsd: { units: 100000000000000001n, get scale() { scales++; return 18; } },
    }),
  }));
  scales = 0;
  const result = buildUsagePricedPartition(rows, 'auto');
  expect(scales, 'each exact amount enters the compact raw group and ordered selection, without another raw row fold').toBe(count * 2);
  expect(result.population.groups).toHaveLength(1);
  const selected = resolveUsageCostBasis(result.cost, 'auto');
  expect(result.cost.reportedUsd).toBe(12.8);
  expect(selected?.amountUsd).toBe(12.8);
  const exact = { units: 12800000000000000128n, scale: 18 };
  expect(readUsageMoney(result.cost, 'reportedUsd', 12.8)).toEqual(exact);
  expect(readUsageMoney(selected!, 'amountUsd', 12.8)).toEqual(exact);
});

it('keeps grouped money work interruptible after admitting the input rows', () => {
  const tokens = { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 };
  const rows = Array.from({ length: 128 }, (_, index) => ({ id: `row-${index}`, eventCount: 1,
    observedAtMs: index, modelId: `model-${index}`, tokens, tokenCategories: tokens,
    cost: { reportedUsd: 0.1, estimatedUsd: 0, currency: 'USD', costSource: 'provider_reported' as const },
  }));
  const steps = buildUsagePricedProjectionSteps(rows, 'auto', () => true);
  for (const _row of rows) expect(steps.next().done).toBe(false);
  expect(steps.next().done, 'distinct groups still have money work and must service the caller’s yield request').toBe(false);
  steps.return(undefined as never);
});

it('retains empty population zero when an export selects another cost mode', () => {
  const cost = UsageAnalyticsQueryResponseSchema.parse(JSON.parse(JSON.stringify({ v: 1,
    totals: projectUsageContributionTotals([], aggregateUsageContributionCosts([], 'auto')) }))).totals.cost;
  expect(resolveEffectiveUsageCostUsd(cost, 'estimated')).toBe(0);
  expect(projectUsagePageCost({ v: 1, totals: { eventCount: 0, tokens: createEmptyUsageTokens(), cost } }, 'reported').amountUsd).toBe(0);
});

it.each(['auto', 'reported', 'estimated', 'api_equivalent'] as const)(
  'retains empty population zero through JSON and grouped repricing in %s mode', mode => {
    const totals = projectUsageContributionTotals([], aggregateUsageContributionCosts([], mode));
    expect(resolveEffectiveUsageCostUsd(totals.cost, mode)).toBe(0);
    for (const contributions of [undefined, []]) {
      const value = UsageAnalyticsQueryResponseSchema.parse(JSON.parse(JSON.stringify({ v: 1, totals, contributions })));
      expect(resolveEffectiveUsageCostUsd(value.totals.cost, mode)).toBe(0);
      expect(resolveUsageCostFacts(value.totals.cost)).toEqual([]);
      expect(projectUsagePageCost(value, mode).amountUsd).toBe(0);
      const repriced = repriceUsageAnalyticsResponse(value, bundledUsageModelPriceCatalog, {}, mode);
      expect(resolveEffectiveUsageCostUsd(repriced.totals.cost, mode)).toBe(0);
      expect(projectUsagePageCost(repriced, mode).amountUsd).toBe(0);
    }
    const compact = priceUsagePricingPopulation(buildUsagePricingPopulation([]), bundledUsageModelPriceCatalog, {}, mode);
    expect(compact.cost).toMatchObject({ reportedUsd: 0, estimatedUsd: 0, invoiceUsd: 0, costSource: 'none' });
    expect(compact.selected).toBeNull();
    expect(resolveEffectiveUsageCostUsd(compact.cost, mode)).toBe(0);
    expect(compact.facts).toEqual([]);
    const unknown = createEmptyUsageTokens();
    const rows = [{ id: 'unmeasured', observedAtMs: 1, eventCount: 1, sessionId: null, turnId: null, agentId: null,
      modelId: null, machineId: null, projectKey: null, workspaceId: null, source: null, tokens: unknown, cost: createEmptyUsageCost() }];
    const missing = priceUsagePricingPopulation(buildUsagePricingPopulation(rows), bundledUsageModelPriceCatalog, {}, mode);
    expect(missing.selected).toBeNull();
    expect(missing.cost.reportedUsd).toBeNull();
  });

it.each([
  { modelId: 'priced', apiEquivalentUsd: 2, missing: 'basis_unavailable' },
  { modelId: 'unpriced', apiEquivalentUsd: undefined, missing: 'unpriced' },
])('preserves $missing for an incomplete Reported bucket through compact delivery', ({ modelId, apiEquivalentUsd, missing }) => {
  const noMoney = { reportedUsd: null, estimatedUsd: null, currency: 'USD' };
  const reported = { ...noMoney, reportedUsd: 3, costSource: 'provider_reported' as const };
  const missingReport = apiEquivalentUsd === undefined ? noMoney : { ...noMoney, apiEquivalentUsd, pricingSource: 'catalog' };
  const aggregate = aggregateUsageContributionCosts([{ cost: reported }, { cost: missingReport }], 'reported');
  const tokens = { input: 1_000_000, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1_000_000 };
  const catalog = { ...bundledUsageModelPriceCatalog, models: { priced: { inputUsdPerMillion: 2, outputUsdPerMillion: 0 } } };
  const grouped = priceUsagePricingPopulation(buildUsagePricingPopulation([
    { id: 'reported', observedAtMs: 1, modelId: null, cost: reported, tokens, tokenCategories: tokens, eventCount: 1 },
    { id: 'missing-report', observedAtMs: 2, modelId, cost: noMoney, tokens, tokenCategories: tokens, eventCount: 1 },
  ]), catalog, {}, 'reported');
  for (const input of [serializeUsageCostBasis(aggregate, 'reported'), grouped.cost]) {
    const cost = UsageObservationCostSchema.parse(JSON.parse(JSON.stringify(input)));
    expect(resolveUsageCostBasis(cost, 'reported')).toMatchObject({ amountUsd: 3, partial: true });
    expect(cost.selectedBasis).toMatchObject({ mode: 'reported', missing });
    expect(projectUsageCostBucket(cost, 'reported')).toMatchObject({ amountUsd: 3, partial: true,
      unavailableReason: missing === 'unpriced' ? 'part_unpriced' : 'basis_unavailable' });
    const { missing: _reason, ...legacyBasis } = cost.selectedBasis!;
    const legacy = UsageObservationCostSchema.parse({ ...cost, selectedBasis: legacyBasis });
    expect(projectUsageCostBucket(legacy, 'reported')).toMatchObject({
      amountUsd: 3, partial: true, unavailableReason: 'basis_unavailable',
    });
  }
});

it('keeps unknown token categories unpriced in detailed and compact projections without losing known money', () => {
  const unknown = { input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null, total: null };
  const measured = { input: 1_000_000, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1_000_000 };
  const cost = { reportedUsd: null, estimatedUsd: null, currency: 'USD' };
  const rows = [measured, unknown].map((tokens, index) => ({ id: String(index), eventCount: 1,
    observedAtMs: index, sessionId: null, turnId: null, agentId: null, modelId: 'gpt-4o',
    machineId: null, projectKey: null, workspaceId: null, source: null, tokens, tokenCategories: index === 0 ? tokens : null, cost }));
  const value: UsageAnalyticsQueryResponse = { v: 1, totals: { eventCount: 2, tokens: measured, cost }, contributions: rows };
  const detailed = repriceUsageAnalyticsResponse(value, (value).priceCatalog ?? bundledUsageModelPriceCatalog);
  expect(detailed.contributions![1]!.cost.apiEquivalentUsd).toBeUndefined();
  expect(detailed.costFacts).toContainEqual(expect.objectContaining({ kind: 'unpriced', amountUsd: null, tokens: unknown }));
  const known = detailed.contributions![0]!.cost.apiEquivalentUsd;
  expect(known).toBeGreaterThan(0);
  expect(projectUsagePageCost(detailed, 'auto').amountUsd).toBe(known);
  const compact = priceUsagePricingPopulation(buildUsagePricingPopulation(rows), bundledUsageModelPriceCatalog, {}, 'auto');
  expect(compact.selected?.amountUsd).toBe(known);
  expect(compact.facts).toContainEqual(expect.objectContaining({ kind: 'unpriced', tokens: unknown }));
  expect(resolveUsageCostBasis(repriceUsageObservationCost(cost, 'gpt-4o', unknown, bundledUsageModelPriceCatalog), 'auto')).toBeNull();
});

it.each([
  { reportedTotalId: 'report-outside-window', reason: 'basis_unavailable' },
  { reportedTotalId: undefined, reason: 'unpriced' },
])('uses the bucket’s $reason decision for an unavailable Reported total in rich and compact reads', ({ reportedTotalId, reason }) => {
  const tokens = { input: 5, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 5 };
  const raw = { ...createEmptyUsageCost(), ...(reportedTotalId ? { reportedTotalId } : {}) };
  const contributions = [{ id: 'call', eventCount: 1, observedAtMs: 1, sessionId: null, turnId: null,
    agentId: null, modelId: null, machineId: null, projectKey: null, workspaceId: null, source: null, tokens, cost: raw }];
  const cost = aggregateUsageContributionCosts(contributions, 'reported');
  const rich: UsageAnalyticsQueryResponse = { v: 1, contributions, totals: { eventCount: 1, tokens, cost } };
  const compact = UsageAnalyticsQueryResponseSchema.parse(JSON.parse(JSON.stringify({
    v: 1, totals: { ...rich.totals, cost: serializeUsageCostBasis(cost, 'reported') },
  })));
  let rawAmountReads = 0;
  const { reportedUsd } = compact.totals.cost;
  Object.defineProperty(compact.totals.cost, 'reportedUsd', { get() { rawAmountReads++; return reportedUsd; } });

  for (const response of [rich, compact]) {
    expect(projectUsageCostBucket(response.totals.cost, 'reported').unavailableReason).toBe(reason);
    expect.soft(projectUsagePageCost(response, 'reported')).toMatchObject({ amountUsd: null, unavailableReason: reason });
  }
  expect(rawAmountReads).toBe(0);
});

it('never turns unpriced usage into a free request through a no_tokens fact', () => {
  // PRICED-TURN r174 reset facts: 94,631 unpriced tokens and a separate empty event.
  const measured = { input: 94614, output: 17, reasoning: 7, cacheRead: 113, cacheWrite: 0, total: 94631 };
  const zero = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  const cost = { reportedUsd: null, estimatedUsd: null, invoiceUsd: null, currency: 'USD', costSource: 'none' as const };
  const rows = [measured, zero].map((tokens, index) => ({ id: `reset-${index}`, observedAtMs: index,
    eventCount: 1, sessionId: null, turnId: null, agentId: 'codex', modelId: null, machineId: null,
    projectKey: null, workspaceId: null, source: 'runtime', tokens, tokenCategories: tokens, cost }));
  for (const mode of ['auto', 'api_equivalent'] as const) {
    for (const contributions of [rows, [...rows].reverse()]) {
      const rich = repriceUsageAnalyticsResponse({ v: 1, totals: { eventCount: 2, tokens: measured, cost }, contributions },
        bundledUsageModelPriceCatalog, {}, mode);
      const compact = UsageAnalyticsQueryResponseSchema.parse(JSON.parse(JSON.stringify(projectUsageAnalyticsSummary(rich,
        UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs: 10 }, costMode: mode })))));
      for (const value of [rich, compact, repriceUsageAnalyticsResponse(compact, bundledUsageModelPriceCatalog, {}, mode)]) {
        expect.soft(projectUsagePageCost(value, mode).amountUsd, mode).toBeNull();
        expect.soft(resolveUsageCostBasis(value.totals.cost, mode), mode).toBeNull();
        expect(projectUsageAgentAccountingCalendar({ accounting: value, period: { startMs: 0, endMs: 10 },
          timeZoneOffsetMinutes: 0, costMode: mode }).projection.periodSummary.totals.cost).toBeNull();
        expect(value.costFacts).toContainEqual(expect.objectContaining({ kind: 'unpriced', amountUsd: null,
          source: 'model_price_unknown', tokens: measured }));
        expect(value.costFacts).toContainEqual(expect.objectContaining({ kind: 'api_equivalent', amountUsd: 0, source: 'no_tokens' }));
      }
    }
    const empty = repriceUsageAnalyticsResponse({ v: 1, totals: { eventCount: 1, tokens: zero, cost }, contributions: [rows[1]!] },
      bundledUsageModelPriceCatalog, {}, mode);
    expect(projectUsagePageCost(empty, mode).amountUsd).toBe(0);
    expect(resolveEffectiveUsageCostUsd(aggregateUsageCostPartitions([
      aggregateUsageContributionCosts([], mode), empty.totals.cost], mode), mode)).toBe(0);
  }
});

it('does not turn token-bearing unpriced rows into zero beside a no_tokens row', () => {
  const measured = { input: 1_240, output: 210, reasoning: null, cacheRead: 0, cacheWrite: 0, total: 1_450 };
  const empty = { input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null, total: null };
  const unpriced = { reportedUsd: null, estimatedUsd: null, invoiceUsd: null, currency: 'USD', costSource: 'none' as const };
  const noTokens = { reportedUsd: 0, estimatedUsd: 0, invoiceUsd: null, apiEquivalentUsd: 0, pricingSource: 'no_tokens',
    currency: 'USD', costSource: 'provider_reported_api_equivalent' as const };
  const row = (id: string, modelId: string | null, tokens: typeof measured | typeof empty, cost: typeof unpriced | typeof noTokens) => ({
    id, observedAtMs: 1, eventCount: 1, sessionId: null, turnId: null, agentId: 'claude', modelId,
    machineId: null, projectKey: null, workspaceId: null, source: 'claude-assistant-usage', tokens, tokenCategories: tokens, cost,
  });
  const contributions = [row('turn', 'sonnet', measured, unpriced), row('api-total', null, empty, noTokens)];
  const response: UsageAnalyticsQueryResponse = { v: 1,
    totals: { eventCount: 1, tokens: measured, cost: noTokens }, contributions };

  const projection = projectUsagePageCost(response, 'auto');
  expect(projection.amountUsd).toBeNull();
  expect(projection.unavailableReason).toBe('unpriced');
  expect(projectUsageCostBucket(aggregateUsageContributionCosts(contributions, 'auto'), 'auto'))
    .toMatchObject({ amountUsd: null, unavailableReason: 'unpriced' });
});

it('keeps a zero compact presentation unavailable when its selected basis is unpriced', () => {
  const tokens = { input: 1_240, output: 210, reasoning: null, cacheRead: 0, cacheWrite: 0, total: 1_450 };
  const response: UsageAnalyticsQueryResponse = { v: 1,
    totals: { eventCount: 1, tokens, cost: { reportedUsd: 0, estimatedUsd: 0, invoiceUsd: null,
      currency: 'USD', costSource: 'provider_reported_api_equivalent', effectiveUsd: 0,
      selectedBasis: { mode: 'auto', missing: 'unpriced', value: { kind: 'api_equivalent', currency: 'USD',
        source: 'provider_reported_api_equivalent', partial: true } } } },
    costPresentation: { mode: 'auto', effectiveUsd: 0, currency: 'USD', source: 'provider_reported_api_equivalent' },
    coverage: { status: 'partial', reasons: ['unpriced_tokens'], missingDimensions: [], range: { complete: true }, ranked: [], sources: [] } };
  expect(projectUsagePageCost(response, 'auto')).toMatchObject({ amountUsd: null, unavailableReason: 'unpriced' });
  expect(readUsageCostTotalBound(response, 'auto')).toBe('at_least');
});

it('suspends pricing only when its host checkpoint is due', () => {
  const tokens = { input: 10, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 10 };
  const cost = { reportedUsd: 0, estimatedUsd: 1, currency: 'USD' };
  const value: UsageAnalyticsQueryResponse = { v: 1, totals: { eventCount: 128, tokens, cost },
    contributions: Array.from({ length: 128 }, (_, index) => ({ id: String(index), eventCount: 1,
      observedAtMs: index, sessionId: null, turnId: null, agentId: null, modelId: 'gpt-4o',
      machineId: null, projectKey: null, workspaceId: null, source: null, tokens, tokenCategories: tokens, cost })) };
  const steps = repriceUsageAnalyticsResponseSteps(value, (value).priceCatalog ?? bundledUsageModelPriceCatalog, {}, 'auto', undefined, () => false);
  const first = steps.next();
  expect(first.done, 'an unexpired host slice must not suspend once per row or nested money operand').toBe(true);
  if (!first.done) throw new Error('Expected pricing to finish in the admitted host slice');
  expect(JSON.stringify(first.value)).toBe(JSON.stringify(repriceUsageAnalyticsResponse(value, (value).priceCatalog ?? bundledUsageModelPriceCatalog)));

  // The checkpoint is a host clock boundary. Simulate one millisecond of work
  // per first row admission without mocking any pricing or aggregation logic.
  let elapsedMs = 0;
  let sliceStartedAt = 0;
  const admitted = new Set<number>();
  const measured = { ...value, contributions: value.contributions!.map((row, index) => ({ ...row,
    get cost() { if (!admitted.has(index)) { admitted.add(index); elapsedMs++; } return row.cost; },
  })) };
  const timed = repriceUsageAnalyticsResponseSteps(measured, (measured).priceCatalog ?? bundledUsageModelPriceCatalog, {}, 'auto', undefined,
    () => elapsedMs - sliceStartedAt >= 20);
  let next = timed.next();
  let suspensions = 0;
  while (!next.done) {
    suspensions++;
    expect(admitted.size).toBe(suspensions * 20);
    sliceStartedAt = elapsedMs;
    next = timed.next();
  }
  expect(suspensions).toBe(6);
  expect(JSON.stringify(next.value)).toBe(JSON.stringify(first.value));
});

it('prices a one-shot projection in order across slices, including unpriced rows and a joined reply', () => {
  const tokens = { input: 1_000_000, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1_000_000 };
  const cost = { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' };
  const catalog = { ...bundledUsageModelPriceCatalog, models: { present: { inputUsdPerMillion: 1, outputUsdPerMillion: 0 } } };
  const rows: NonNullable<UsageAnalyticsQueryResponse['contributions']> = ['present', 'absent', 'present'].map((modelId, index) => ({
    id: String(index), observedAtMs: index, eventCount: index === 1 ? 2 : 1,
    sessionId: 'session', turnId: null, agentId: null, modelId, machineId: null, projectKey: null,
    workspaceId: null, source: null, tokens, tokenCategories: tokens, cost,
  }));
  const value: UsageAnalyticsQueryResponse = { v: 1, totals: { eventCount: 4, tokens, cost }, contributions: undefined };
  let pulled = 0;
  function* projectRows() {
    for (const row of rows) {
      pulled++;
      yield { ...row };
    }
  }
  const steps = repriceUsageAnalyticsResponseSteps(value, catalog, {}, 'auto', undefined, () => true, undefined, {
    projectedRows: projectRows(),
  });
  const firstSlice = steps.next();
  expect(firstSlice.done).toBe(false);
  expect(pulled).toBe(1);
  let next = steps.next();
  while (!next.done) next = steps.next();
  const expected = repriceUsageAnalyticsResponse({ ...value, contributions: rows }, catalog);
  expect(JSON.stringify(next.value)).toBe(JSON.stringify(expected));
  expect(next.value.contributions?.map(row => row.id)).toEqual(['0', '1', '2']);
  expect(next.value.costFacts).toContainEqual(expect.objectContaining({ kind: 'unpriced', eventCount: 2 }));
  expect(rows.every(row => row.cost === cost)).toBe(true);
});

it('builds requested rankings directly from the priced population without preliminary money rankings', () => {
  const tokens = { input: 1_000_000, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1_000_000 };
  const cost = { reportedUsd: 0, estimatedUsd: 1, currency: 'USD' };
  const value: UsageAnalyticsQueryResponse = { v: 1, totals: { eventCount: 2, tokens, cost }, contributions: ['a', 'b'].map((modelId, index) => ({
    id: String(index), eventCount: 1, observedAtMs: 100, sessionId: String(index), turnId: null, agentId: 'codex', modelId,
    machineId: null, projectKey: null, workspaceId: null, source: null, tokens, tokenCategories: tokens, cost,
  })) };
  const catalog = { ...bundledUsageModelPriceCatalog, models: {
    a: { inputUsdPerMillion: 3, outputUsdPerMillion: 0 }, b: { inputUsdPerMillion: 7, outputUsdPerMillion: 0 },
  } };
  const demand = UsageAnalyticsQueryRequestSchema.parse({ breakdowns: ['model'], includeLeaders: true, topLimit: 1 });
  const projected = repriceUsageAnalyticsResponse(value, catalog, {}, 'auto', demand);
  expect(projected.breakdowns?.model?.map(entry => [entry.key, entry.cost.apiEquivalentUsd])).toEqual([['b', 7]]);
  expect(projected.leaders?.models?.map(entry => entry.key)).toEqual(['b']);
  expect(projected.contributions).toHaveLength(2);
  const changed = repriceUsageAnalyticsResponse(value, { ...catalog, models: { ...catalog.models, a: { inputUsdPerMillion: 9, outputUsdPerMillion: 0 } } }, {}, 'auto', demand);
  expect(changed.breakdowns?.model?.map(entry => [entry.key, entry.cost.apiEquivalentUsd])).toEqual([['a', 9]]);
});

it('resolves repeated row and compact group tariffs in proportion to distinct models per projection', () => {
  for (const count of [2, 128]) {
    const tokens = { input: 1_000_000, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1_000_000 };
    const cost = { reportedUsd: 0, estimatedUsd: 1, currency: 'USD' };
    const rows = Array.from({ length: count }, (_, index) => ({ id: String(index), observedAtMs: index,
      sessionId: null, turnId: null, agentId: null, modelId: `model-${index % 2}`, machineId: null, projectKey: null,
      workspaceId: null, source: null, eventCount: 1, tokens, tokenCategories: tokens, cost }));
    let lookups = 0;
    let overrideScans = 0;
    const catalog = { ...bundledUsageModelPriceCatalog, models: new Proxy({
      'model-0': { inputUsdPerMillion: 7, outputUsdPerMillion: 0 },
      'model-1': { inputUsdPerMillion: 9, outputUsdPerMillion: 0 },
    }, { get(target, key, receiver) { lookups++; return Reflect.get(target, key, receiver); } }) };
    const overrides = new Proxy({ 'unrelated-alias': { kind: 'map' as const, modelId: 'model-0' } }, {
      ownKeys(target) { overrideScans++; return Reflect.ownKeys(target); },
    });
    const value: UsageAnalyticsQueryResponse = { v: 1, contributions: rows, totals: { eventCount: count, tokens, cost } };
    const rich = repriceUsageAnalyticsResponse(value, catalog, overrides);
    expect(rich.totals.cost.apiEquivalentUsd).toBe(8 * count);
    expect({ lookups, overrideScans }).toEqual({ lookups: 2, overrideScans: 2 });
    // Separate admitted partitions can carry the same model tariff.
    const population = { groups: rows.flatMap(row => buildUsagePricingPopulation([row]).groups) };
    expect(population.groups).toHaveLength(count);
    lookups = overrideScans = 0;
    expect(priceUsagePricingPopulation(population, catalog, overrides, 'auto').apiEquivalentUsd).toBe(8 * count);
    expect({ lookups, overrideScans }).toEqual({ lookups: 2, overrideScans: 2 });
    // A later projection must observe a changed tariff, rather than retain a price by model globally.
    expect(repriceUsageAnalyticsResponse(value, { ...catalog, models: {
      'model-0': { inputUsdPerMillion: 11, outputUsdPerMillion: 0 },
      'model-1': { inputUsdPerMillion: 9, outputUsdPerMillion: 0 },
    } }, overrides).totals.cost.apiEquivalentUsd).toBe(10 * count);
  }
});

it('lets native callbacks settle between pricing contributions and preserves the synchronous bytes', async () => {
  const { setImmediate: nextTurn } = await import('node:timers/promises');
  for (const count of [2, 128]) {
    let settled = false;
    const observed = new Map<number, boolean>();
    let pending: Promise<void> | undefined;
    const tokens = { input: 10, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 10 };
    const value: UsageAnalyticsQueryResponse = { v: 1, totals: { eventCount: count, tokens,
      cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } }, contributions: Array.from({ length: count }, (_, index) => ({
        id: String(index), modelId: 'gpt-4o', observedAtMs: index, eventCount: 1, tokens, tokenCategories: tokens,
        sessionId: null, turnId: null, agentId: null, machineId: null, projectKey: null, workspaceId: null, source: null,
        get cost() {
          if (!observed.has(index)) observed.set(index, settled);
          pending ??= nextTurn().then(() => { settled = true; });
          return { reportedUsd: 0, estimatedUsd: 0.1, currency: 'USD' };
        },
      })) };
    try {
      const steps = repriceUsageAnalyticsResponseSteps(value, (value).priceCatalog ?? bundledUsageModelPriceCatalog);
      let next = steps.next();
      while (!next.done) { await nextTurn(); next = steps.next(); }
      expect(observed.get(0)).toBe(false);
      expect(observed.get(1), 'the next pricing input must service an earlier native callback').toBe(true);
      expect(JSON.stringify(next.value)).toBe(JSON.stringify(repriceUsageAnalyticsResponse(value, (value).priceCatalog ?? bundledUsageModelPriceCatalog)));
    } finally { await pending; }
  }
});

it('admits tariff-independent row metadata once across overlapping priced partitions in one projection', () => {
  for (const count of [2, 128]) {
    let categoryReads = 0;
    const tokens = { input: 10, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 10 };
    const rows = Array.from({ length: count }, (_, index) => ({ id: String(index), modelId: 'model', observedAtMs: index,
      eventCount: 1, tokens, get tokenCategories() { categoryReads++; return tokens; },
      cost: { reportedUsd: 0, estimatedUsd: 0.1, apiEquivalentUsd: 0.2, pricingSource: 'catalog', currency: 'USD' } }));
    const { total: whole, project } = finishProjection(buildUsagePricedProjectionSteps(rows, 'auto'));
    const half = finishProjection(project(rows.slice(0, count / 2)));
    const repeated = finishProjection(project([...rows]));
    expect(whole.cost).toEqual(repeated.cost);
    expect(whole.population.groups[0]!.contributionCount).toBe(count);
    expect(half.population.groups[0]!.contributionCount).toBe(count / 2);
    expect(categoryReads, 'partition membership changes sums, not admission of the same row metadata').toBe(count);
    finishProjection(buildUsagePricedProjectionSteps(rows, 'auto'));
    expect(categoryReads).toBe(count * 2);
  }
});

it('admits each contribution’s resolved money once across ranked and dated partitions', () => {
  const tokens = { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 };
  for (const count of [8, 128]) {
    let admissions = 0;
    class ObservedSelection extends Map<UsagePricingOperand, UsageObservationCost> {
      override get(row: UsagePricingOperand) {
        admissions++;
        return super.get(row);
      }
    }
    const rows = Array.from({ length: count }, (_, index) => ({ id: `covered-${index}`, modelId: 'model', observedAtMs: index,
      eventCount: 1, tokens, tokenCategories: tokens, cost: { reportedUsd: null, estimatedUsd: 0.1,
        apiEquivalentUsd: 0.2, pricingSource: 'catalog', currency: 'USD', reportedTotalId: 'report' } }));
    const report = { id: 'report', modelId: null, observedAtMs: count, eventCount: 1,
      tokens: createEmptyUsageTokens(), tokenCategories: null, cost: { reportedUsd: 30, estimatedUsd: 0,
        apiEquivalentUsd: 0, pricingSource: 'no_tokens', currency: 'USD', costSource: 'provider_reported' as const,
        reportedTotalContributionIds: rows.map(row => row.id) } };
    const population = [...rows, report];
    const states = new Map([...resolveUsagePricingPopulationStates(population)].map(([mode, selected]) => [mode, new ObservedSelection(selected)]));
    const { total, project } = finishProjection(buildUsagePricedProjectionSteps(population, 'auto', undefined, states));
    expect(resolveEffectiveUsageCostUsd(total.cost, 'auto')).toBe(30);
    expect(resolveEffectiveUsageCostUsd(finishProjection(project(rows)).cost, 'auto')).toBeNull();
    expect(resolveEffectiveUsageCostUsd(finishProjection(project([report, ...rows.slice(0, 2)])).cost, 'auto')).toBe(30);
    expect(resolveEffectiveUsageCostUsd(finishProjection(project(rows.slice(count / 2))).cost, 'auto')).toBeNull();
    expect(admissions, 'one observation of each of three report selections per event, independent of output partitions').toBe(3 * population.length);
    // A narrower population cannot select the report without its covered rows.
    expect(resolveEffectiveUsageCostUsd(buildUsagePricedPartition([report], 'auto').cost, 'auto')).toBeNull();
  }
});

it('does not inspect token operands for a model without a tariff', () => {
  let tokenReads = 0;
  const catalog = { ...bundledUsageModelPriceCatalog, models: { present: { inputUsdPerMillion: 7, outputUsdPerMillion: 0 } } };
  const estimate = createUsageModelCostEstimator(catalog);
  for (const input of [1_000_000, 2_000_000, 3_000_000]) {
    const tokens = { get input() { tokenReads++; return input; }, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: input };
    expect(estimate('absent', tokens)).toBeNull();
  }
  expect(tokenReads).toBe(0);
  expect(estimate('present', { input: 1_000_000, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1_000_000 })?.total).toBe(7);
});

it('calculates repeated exact tariff operands once per projection, without conflating hidden precision or later prices', () => {
  for (const count of [2, 128]) {
    let availabilityReads = 0;
    const catalog = { ...bundledUsageModelPriceCatalog, models: { model: {
      inputUsdPerMillion: 7, outputUsdPerMillion: 0,
      get cacheReadUsdPerMillion() { availabilityReads++; return 2; },
    } } };
    const tokens = { input: 1_000_000, output: 0, reasoning: 0, cacheRead: 1_000_000, cacheWrite: 0, total: 2_000_000 };
    const cost = { reportedUsd: 0, estimatedUsd: 1, currency: 'USD' };
    const value: UsageAnalyticsQueryResponse = { v: 1, totals: { eventCount: count, tokens, cost },
      contributions: Array.from({ length: count }, (_, index) => ({ id: String(index), eventCount: 1, observedAtMs: index,
        sessionId: null, turnId: null, agentId: null, modelId: 'model', machineId: null, projectKey: null,
        workspaceId: null, source: null, tokens, tokenCategories: { ...tokens }, cost })) };
    expect(repriceUsageAnalyticsResponse(value, catalog).totals.cost.apiEquivalentUsd).toBe(count * 9);
    // Tariff data is an external catalog boundary. Re-reading availability per
    // equal operand witnesses a repeated estimate, rather than a metadata fold.
    expect(availabilityReads, `${count} equal token operands need one estimate`).toBe(4);
    const changed = { ...catalog, models: { model: { inputUsdPerMillion: 11, outputUsdPerMillion: 0, cacheReadUsdPerMillion: 2 } } };
    expect(repriceUsageAnalyticsResponse(value, changed).totals.cost.apiEquivalentUsd).toBe(count * 13);
    const precise = value.contributions!.slice(0, 2).map((row, index) => ({ ...row,
      tokenCategories: withUsageMoney({ ...tokens, input: 1 }, { input: { units: 10_000_000_000_000_000n + BigInt(index), scale: 16 } }) }));
    const priced = repriceUsageAnalyticsResponse({ ...value, contributions: precise }, catalog).contributions!;
    const exact = priced.map(row => readUsageMoney(row.cost, 'apiEquivalentUsd', row.cost.apiEquivalentUsd!));
    expect(exact[0]).not.toEqual(exact[1]);
  }
});

it('prices each real contribution or compact tariff group once for both selected money and cache savings', () => {
  for (const count of [1, 128]) {
    const tokens = { input: 1_000_000, output: 0, reasoning: 0, cacheRead: 1_000_000, cacheWrite: 0, total: 2_000_000 };
    const cost = { reportedUsd: 0, estimatedUsd: 1, currency: 'USD', costSource: 'pricing_estimate' as const };
    const rows = Array.from({ length: count }, (_, index) => ({ id: String(index), observedAtMs: 500,
      sessionId: null, turnId: null, agentId: null, modelId: `model-${index}`, machineId: null, projectKey: null,
      workspaceId: null, source: null, eventCount: 1, tokens, tokenCategories: tokens, cost }));
    let lookups = 0;
    const models = Object.fromEntries(rows.map(row => [row.modelId,
      { inputUsdPerMillion: 7, outputUsdPerMillion: 0, cacheReadUsdPerMillion: 2 }]));
    const catalog = { ...bundledUsageModelPriceCatalog, models: new Proxy(models, {
      get(target, key, receiver) { lookups++; return Reflect.get(target, key, receiver); },
    }) };
    const rich = repriceUsageAnalyticsResponse({ v: 1, contributions: rows,
      totals: { eventCount: count, tokens, cost }, insights: { activeDays: 1, longestStreakDays: 1,
        sessionsUsed: 0, messagesUsed: 0, modelsTried: count, favoriteModelChangeCount: 0, cacheSavingsUsd: 0 } }, catalog);
    expect(rich.totals.cost.apiEquivalentUsd).toBe(9 * count);
    expect(rich.insights?.cacheSavingsUsd).toBe(5 * count);
    expect(lookups, `${count} contributions need one tariff estimate each`).toBe(count);
    const population = buildUsagePricingPopulation(rows);
    expect(population.groups).toHaveLength(count);
    lookups = 0;
    const compact = priceUsagePricingPopulation(population, catalog, {}, 'auto');
    expect(compact.apiEquivalentUsd).toBe(9 * count);
    expect(compact.cacheSavingsUsd).toBe(5 * count);
    expect(lookups, `${count} compact groups need one tariff estimate each`).toBe(count);
  }
});

it('reads cache-savings operands only for ranked responses with insights', () => {
  const count = 128;
  const tokens = { input: 1_000_000, output: 0, reasoning: 0, cacheRead: 1_000_000, cacheWrite: 0, total: 2_000_000 };
  const cost = { reportedUsd: 1, estimatedUsd: null, currency: 'USD', costSource: 'provider_reported' as const };
  const contributions = Array.from({ length: count }, (_, index) => ({ id: String(index),
    observedAtMs: 500, sessionId: null, turnId: null, agentId: null, modelId: 'model', machineId: null,
    projectKey: null, workspaceId: null, source: null, eventCount: 1, tokens, tokenCategories: tokens, cost }));
  const catalog = { ...bundledUsageModelPriceCatalog,
    models: { model: { inputUsdPerMillion: 7, outputUsdPerMillion: 0, cacheReadUsdPerMillion: 2 } } };
  const value: UsageAnalyticsQueryResponse = { v: 1, contributions,
    totals: { eventCount: count, tokens: createEmptyUsageTokens(), cost }, breakdowns: { model: [] } };
  const request = UsageAnalyticsQueryRequestSchema.parse({ breakdowns: ['model'], topLimit: 1 });
  const readMoney = vi.spyOn(usageMoney, 'readUsageMoney');
  try {
    const ordinary = repriceUsageAnalyticsResponse(value, catalog, {}, 'auto', request);
    const ordinaryReads = readMoney.mock.calls.filter(([, field]) => field === 'cacheSavingsUsd').length;
    readMoney.mockClear();
    const withInsights = repriceUsageAnalyticsResponse({ ...value, insights: {
      activeDays: 1, longestStreakDays: 1, sessionsUsed: 0, messagesUsed: 0, modelsTried: 1,
      favoriteModelChangeCount: 0, cacheSavingsUsd: 0,
    } }, catalog, {}, 'auto', request);
    expect(ordinary.breakdowns?.model).toEqual(withInsights.breakdowns?.model);
    expect(ordinary.contributions).toEqual(withInsights.contributions);
    expect(withInsights.insights?.cacheSavingsUsd).toBe(5 * count);
    expect(readMoney.mock.calls.filter(([, field]) => field === 'cacheSavingsUsd')).toHaveLength(count);
    expect(ordinaryReads).toBe(0);
  } finally { readMoney.mockRestore(); }
});

it('keeps an unknown cache read distinct from zero when repricing compact savings', () => {
  const catalog = { ...bundledUsageModelPriceCatalog, models: {
    priced: { inputUsdPerMillion: 7, outputUsdPerMillion: 0, cacheReadUsdPerMillion: 2 },
  } };
  const hit = { input: 1_000_000, output: 0, reasoning: 0, cacheRead: 1_000_000, cacheWrite: 0, total: 2_000_000 };
  const zero = { ...createEmptyUsageTokens(), cacheRead: 0 };
  const unknown = { ...zero, cacheRead: null };
  const cost = createEmptyUsageCost();
  const request = UsageAnalyticsQueryRequestSchema.parse({ includeInsights: true });

  for (const [tokens, expected] of [[[hit, zero], 5], [[hit, zero, unknown], undefined]] as const) {
    const contributions = tokens.map((tokens, index) => ({
      id: String(index), observedAtMs: 100 + index, eventCount: 1, tokens, cost,
      tokenCategories: index === 0 ? hit : null, modelId: index === 0 ? 'priced' : 'unpriceable',
      sessionId: null, turnId: null, agentId: null, machineId: null, projectKey: null, workspaceId: null, source: null,
    }));
    const rich = repriceUsageAnalyticsResponse({ v: 1, contributions,
      totals: { eventCount: contributions.length, tokens: hit, cost },
      insights: { activeDays: 1, longestStreakDays: 1, sessionsUsed: 0, messagesUsed: 0, modelsTried: 2, favoriteModelChangeCount: 0 },
    }, catalog);
    const summary = UsageAnalyticsQueryResponseSchema.parse(JSON.parse(JSON.stringify(projectUsageAnalyticsSummary(rich, request))));
    const compact = repriceUsageAnalyticsResponse(summary, catalog);
    const merged = priceUsagePricingPopulation(mergeUsagePricingPopulations(
      contributions.map(row => buildUsagePricingPopulation([row]))), catalog, {}, 'auto');

    expect(rich.insights?.cacheSavingsUsd).toBe(expected);
    expect(compact.insights?.cacheSavingsUsd).toBe(expected);
    expect(merged.cacheSavingsComplete ? merged.cacheSavingsUsd : undefined).toBe(expected);
  }
});

it('reads grouped savings only for the Insights total, independent of priced rankings', () => {
  const count = 128;
  const tokens = { input: 1_000_000, output: 0, reasoning: 0, cacheRead: 1_000_000, cacheWrite: 0, total: 2_000_000 };
  const cost = { reportedUsd: 1, estimatedUsd: null, currency: 'USD', costSource: 'provider_reported' as const };
  const contributions = Array.from({ length: count }, (_, index) => ({ id: String(index),
    observedAtMs: 500, sessionId: null, turnId: null, agentId: null, modelId: `model-${index}`, machineId: null,
    projectKey: null, workspaceId: null, source: null, eventCount: 1, tokens, tokenCategories: tokens, cost }));
  const catalog = { ...bundledUsageModelPriceCatalog, models: Object.fromEntries(contributions.map(row =>
    [row.modelId, { inputUsdPerMillion: 7, outputUsdPerMillion: 0, cacheReadUsdPerMillion: 2 }])) };
  const value: UsageAnalyticsQueryResponse = { v: 1, contributions,
    totals: { eventCount: count, tokens: createEmptyUsageTokens(), cost }, breakdowns: { model: [] } };
  const request = UsageAnalyticsQueryRequestSchema.parse({ breakdowns: ['model'], topLimit: 1 });
  const json = (response: UsageAnalyticsQueryResponse) => JSON.parse(JSON.stringify(response));
  const compact = UsageAnalyticsQueryResponseSchema.parse(json(projectUsageAnalyticsSummary(
    repriceUsageAnalyticsResponse(value, catalog, {}, 'auto', request), request)));
  expect(compact.contributions).toBeUndefined();
  expect(compact.summary?.rankedPricing?.['breakdowns:model']).toHaveLength(count);
  const readMoney = vi.spyOn(usageMoney, 'readUsageMoney');
  try {
    const ordinary = repriceUsageAnalyticsResponse(compact, catalog);
    const ordinaryReads = readMoney.mock.calls.filter(([, field]) => field === 'cacheSavingsUsd').length;
    readMoney.mockClear();
    const withInsights = repriceUsageAnalyticsResponse({ ...compact, insights: {
      activeDays: 1, longestStreakDays: 1, sessionsUsed: 0, messagesUsed: 0, modelsTried: count,
      favoriteModelChangeCount: 0, cacheSavingsUsd: 0,
    } }, catalog);
    expect(ordinary.totals).toEqual(withInsights.totals);
    expect(ordinary.breakdowns).toEqual(withInsights.breakdowns);
    expect(withInsights.insights?.cacheSavingsUsd).toBe(5 * count);
    expect([ordinaryReads, readMoney.mock.calls.filter(([, field]) => field === 'cacheSavingsUsd').length])
      .toEqual([0, count]);
  } finally { readMoney.mockRestore(); }
});

it('reuses only network-admitted compact server prices; private, catalog, mode and rich projections remain live', () => {
  const catalog = { ...bundledUsageModelPriceCatalog, models: { model: { inputUsdPerMillion: 7, outputUsdPerMillion: 0 } } };
  const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs: 1000 } });
  for (const count of [1, 128]) {
    const tokens = { input: 1_000_000, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1_000_000 };
    const cost = { reportedUsd: 0, estimatedUsd: 1, currency: 'USD', costSource: 'pricing_estimate' as const };
    const rich = repriceUsageAnalyticsResponse({ v: 1, priceCatalog: catalog,
      totals: { eventCount: count, tokens: { ...tokens, input: count * tokens.input, total: count * tokens.total }, cost },
      contributions: Array.from({ length: count }, (_, index) => ({ id: String(index), observedAtMs: 500,
        sessionId: null, turnId: null, agentId: null, modelId: 'model', machineId: null, projectKey: null,
        workspaceId: null, source: null, eventCount: 1, tokens, tokenCategories: tokens, cost })) }, catalog);
    const compact = UsageAnalyticsQueryResponseSchema.parse(JSON.parse(JSON.stringify(projectUsageAnalyticsSummary(rich, query))));
    const admitted = admitUsageAnalyticsServerPrices(compact, query);
    let lookups = 0;
    const models = admitted.priceCatalog!.models;
    admitted.priceCatalog!.models = new Proxy(models, { get(target, key, receiver) { lookups++; return Reflect.get(target, key, receiver); } });
    expect(repriceUsageAnalyticsResponse(admitted, (admitted).priceCatalog ?? bundledUsageModelPriceCatalog)).toBe(admitted);
    expect(lookups, `${count} rows' grouped facts were already priced by the server`).toBe(0);
    expect(JSON.stringify(admitted)).toBe(JSON.stringify(compact));
    expect(projectUsagePageCost(admitted, 'auto').amountUsd).toBe(count * 7);
    const overrides = { model: { kind: 'rates' as const, inputUsdPerMillion: 9, outputUsdPerMillion: 0 } };
    const privatePrices = repriceUsageAnalyticsResponse(admitted, catalog, overrides);
    expect(privatePrices.totals.cost.apiEquivalentUsd).toBe(count * 9);
    const serializedPrivate = UsageAnalyticsQueryResponseSchema.parse(JSON.parse(JSON.stringify(privatePrices)));
    expect(repriceUsageAnalyticsResponse(serializedPrivate, catalog, {}).totals.cost.apiEquivalentUsd).toBe(count * 7);
    expect(repriceUsageAnalyticsResponse(admitted, catalog, {}, 'estimated').totals.cost.effectiveUsd).toBe(count);
    const updatedCatalog = { ...catalog, models: { model: { inputUsdPerMillion: 11, outputUsdPerMillion: 0 } } };
    expect(repriceUsageAnalyticsResponse({ ...admitted, priceCatalog: updatedCatalog }, updatedCatalog).totals.cost.apiEquivalentUsd).toBe(count * 11);
    // Neither a different producer revision/mode nor raw detail is proof of a
    // completed local exact-money projection.
    const mismatch = { ...compact, summary: { ...compact.summary!, catalogRevision: 'other' } };
    expect(admitUsageAnalyticsServerPrices(mismatch, query)).toBe(mismatch);
    expect(admitUsageAnalyticsServerPrices(compact, { ...query, costMode: 'estimated' })).toBe(compact);
    expect(admitUsageAnalyticsServerPrices(rich, query)).toBe(rich);
  }
});

it('admits raw decimal operands once before pricing partitions fan out and replaces changed numeric operands', () => {
  const priced = repriceUsageObservationCost({ reportedUsd: 0.1, estimatedUsd: 0.2, invoiceUsd: 0.3,
    breakdown: { credit: 0.4 }, currency: 'USD', costSource: 'provider_reported' }, null, null, bundledUsageModelPriceCatalog);
  for (const field of ['reportedUsd', 'estimatedUsd', 'invoiceUsd'] as const) {
    const value = priced[field]!;
    const admitted = readUsageMoney(priced, field, value);
    for (let partition = 0; partition < 8; partition++) expect(readUsageMoney(priced, field, value)).toBe(admitted);
    expect(readUsageMoney({ ...priced, [field]: 0.9 }, field, 0.9)).not.toBe(admitted);
  }
  const admittedBreakdown = readUsageMoney(priced.breakdown!, 'credit', 0.4);
  expect(readUsageMoney(priced.breakdown!, 'credit', 0.4)).toBe(admittedBreakdown);
});

it('selects only the requested monetary fact without repricing discarded kinds in every ranking partition', () => {
  const priced = repriceUsageObservationCost({ reportedUsd: 0.1, estimatedUsd: 0.2, currency: 'USD', costSource: 'provider_reported' }, null, null, bundledUsageModelPriceCatalog);
  let estimatedReads = 0;
  Object.defineProperty(priced, 'estimatedUsd', { enumerable: true, get() { estimatedReads++; return 0.2; } });
  for (let partition = 0; partition < 8; partition++) expect(resolveUsageCostBasis(priced, 'auto')).toMatchObject({ kind: 'reported', amountUsd: 0.1 });
  expect(estimatedReads, 'an available reported fact precedes estimated money').toBe(0);
  expect(resolveUsageCostBasis(priced, 'estimated')).toMatchObject({ kind: 'estimated', amountUsd: 0.2 });
  expect(estimatedReads).toBe(1);
  expect(resolveUsageCostFacts(priced).map(fact => fact.kind)).toEqual(['reported', 'estimated']);
});

it('reuses the completed cost projection across refreshes with unchanged accounting rows', () => {
  const tokens = { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 };
  const cost = { reportedUsd: 1, estimatedUsd: 0, currency: 'USD', costSource: 'provider_reported' as const };
  const raw: UsageAnalyticsQueryResponse = { v: 1, totals: { eventCount: 100, tokens, cost },
    coverage: { status: 'complete', reasons: [], ranked: [], missingDimensions: [], range: { startMs: 0, endMs: 100, complete: true },
      sources: [{ source: 'runtime', path: 'runtime', status: 'available', machineId: 'machine', eventCount: 100 }] },
    contributions: Array.from({ length: 100 }, (_, index) => ({ id: String(index), observedAtMs: index,
      sessionId: null, turnId: null, agentId: 'claude', modelId: null, machineId: null, projectKey: null,
      workspaceId: null, source: 'runtime', eventCount: 1, tokens, cost })) };
  const priced = repriceUsageAnalyticsResponse(raw, (raw).priceCatalog ?? bundledUsageModelPriceCatalog);
  const initial = projectUsagePageCost(priced, 'auto');
  const located = { ...priced, coverage: { ...priced.coverage!, sources: priced.coverage!.sources.map(source => ({ ...source, displayLocation: 'Current machine' })) } };
  let costReads = 0;
  for (const row of priced.contributions!) {
    const cost = row.cost;
    Object.defineProperty(row, 'cost', { enumerable: true, get() { costReads++; return cost; } });
  }
  for (const response of [priced, located]) {
    expect(repriceUsageAnalyticsResponse(response, (response).priceCatalog ?? bundledUsageModelPriceCatalog)).toBe(response);
    expect(costReads, 'a pending refresh must retain the completed tariff projection').toBe(0);
    const page = projectUsagePageCost(response, 'auto');
    expect(page.amountUsd).toBe(100);
    expect(costReads, 'independent refresh facts cannot re-aggregate settled accounting').toBe(0);
    expect(page.accounting.contributions).toBe(initial.accounting.contributions);
    expect(projectUsagePageCost(response, 'auto')).toBe(page);
    if (response === located) expect(page.accounting.coverage!.sources[0]).toHaveProperty('displayLocation', 'Current machine');
  }
  expect(costReads, 'independent refresh facts cannot re-aggregate settled accounting').toBe(0);
  // Replacing the population invalidates its projection even when all other
  // fields were copied from a fully priced response.
  expect(projectUsagePageCost({ ...priced, contributions: priced.contributions!.slice(0, 1) }, 'auto').amountUsd).toBe(1);
  expect(projectUsagePageCost(priced, 'reported').amountUsd).toBe(100);
  for (const cost of [
    { reportedUsd: 0, estimatedUsd: 0, currency: 'USD', costSource: 'none' as const },
    { reportedUsd: 2, estimatedUsd: 0, currency: 'EUR', costSource: 'provider_reported' as const },
  ]) {
    const partial = repriceUsageAnalyticsResponse({ ...raw, contributions: [raw.contributions![0]!,
      { ...raw.contributions![1]!, cost }] }, bundledUsageModelPriceCatalog);
    const native = projectUsagePageCost(partial, 'auto');
    const transported = projectUsagePageCost(UsageAnalyticsQueryResponseSchema.parse(JSON.parse(JSON.stringify(partial))), 'auto');
    expect({ selection: native.selection, amountUsd: native.amountUsd }).toEqual({ selection: transported.selection, amountUsd: transported.amountUsd });
  }
});

it('never reclassifies a mixed aggregate with none provenance as reported money', () => {
  const mixed = { reportedUsd: 4, estimatedUsd: 0, currency: 'USD', costSource: 'none' as const };
  expect(resolveUsageCostBasis(mixed, 'reported')).toBeNull();
  expect(resolveEffectiveUsageCostUsd(mixed, 'reported')).toBeNull();
});

it('recognizes explicit zero pricing while leaving default zero unpriced', () => {
  const zero = { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' };
  expect(resolveUsageCostBasis({ ...zero, costSource: 'none' }, 'auto')).toBeNull();
  expect(resolveUsageCostBasis({ ...zero, costSource: 'pricing_estimate' }, 'auto')).toMatchObject({ kind: 'estimated', amountUsd: 0 });
});

it('retains the known tariff subtotal when a preceding row was unpriced', () => {
  const unpriced = { reportedUsd: 0, estimatedUsd: 0, currency: 'USD', costSource: 'none' as const };
  const priced = { reportedUsd: 0, estimatedUsd: 1, currency: 'USD', costSource: 'pricing_estimate' as const, apiEquivalentUsd: 9 };
  const cost = addUsageCostForMode(addUsageCostForMode(createEmptyUsageCost(), unpriced, 'api_equivalent'), priced, 'api_equivalent');
  expect(cost.apiEquivalentUsd).toBe(9);
  expect(resolveUsageCostBasis(cost, 'api_equivalent')).toMatchObject({ amountUsd: 9 });
});

it('keeps a money-only final from invalidating fully priced token accounting', () => {
  const tokens = { input: 1_000_000, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1_000_000 };
  const zero = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  const cost = { reportedUsd: 0, estimatedUsd: 1, currency: 'USD', costSource: 'pricing_estimate' };
  const response: UsageAnalyticsQueryResponse = { v: 1, totals: { eventCount: 2, tokens,
    cost: { reportedUsd: 7, estimatedUsd: 1, currency: 'USD', costSource: 'none' } },
    contributions: [{ id: 'inference', observedAtMs: 1, sessionId: 'session', turnId: 'turn', agentId: 'claude',
      modelId: 'priced-model', machineId: null, projectKey: null, workspaceId: null, source: 'runtime', tokens, cost },
      { id: 'final', observedAtMs: 2, sessionId: 'session', turnId: null, agentId: 'claude', modelId: null,
        machineId: null, projectKey: null, workspaceId: null, source: 'final', tokens: zero,
        cost: { reportedUsd: 7, estimatedUsd: 0, currency: 'USD', costSource: 'provider_reported' } }],
  };
  const result = repriceUsageAnalyticsResponse(response, { v: 1,
    models: { 'priced-model': { inputUsdPerMillion: 2, outputUsdPerMillion: 3 } },
    provenance: { source: 'litellm', origin: 'bundled', asOfMs: 1, revision: 'fixture', fetchStatus: 'ready' },
  }, {}, 'api_equivalent');
  expect(result.totals.cost.apiEquivalentUsd).toBe(2);
  expect(result.costPresentation).toMatchObject({ mode: 'api_equivalent', effectiveUsd: 2 });
  expect(projectUsagePageCost(result, 'api_equivalent').amountUsd).toBe(2);
  expect(result.costFacts?.some(fact => fact.kind === 'unpriced')).toBe(false);
});

it('keeps vendor API-equivalent reports separate from current tariffs and genuine reported cost', () => {
  const raw = { reportedUsd: 7, estimatedUsd: 0, currency: 'USD', costSource: 'provider_reported_api_equivalent' as const };
  const tokens = { input: 1_000_000, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1_000_000 };
  const unpriced = repriceUsageObservationCost(raw, 'private-model', tokens, bundledUsageModelPriceCatalog);
  expect(resolveUsageCostFacts(unpriced)).toContainEqual(expect.objectContaining({ kind: 'api_equivalent', amountUsd: 7,
    source: 'provider_reported_api_equivalent' }));
  expect(resolveUsageCostBasis(unpriced, 'api_equivalent')).toBeNull();
  expect(resolveUsageCostBasis(unpriced, 'reported')).toBeNull();
  const priced = repriceUsageObservationCost(raw, 'private-model', tokens, bundledUsageModelPriceCatalog,
    { 'private-model': { kind: 'rates', inputUsdPerMillion: 2, outputUsdPerMillion: 3 } }, 'api_equivalent');
  expect(priced).toMatchObject({ ...raw, apiEquivalentUsd: 2, effectiveUsd: 2 });
  expect(resolveUsageCostFacts(priced)).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'api_equivalent', amountUsd: 7, source: 'provider_reported_api_equivalent' }),
    expect.objectContaining({ kind: 'api_equivalent', amountUsd: 2 }),
  ]));
});

it('prefers reported money for best available while keeping invoice and estimates separate', () => {
  const cost = { reportedUsd: 0.12, estimatedUsd: 0.09, invoiceUsd: 0.08, currency: 'USD' };
  expect(resolveUsageCostBasis(cost, 'auto')).toMatchObject({ kind: 'reported', amountUsd: 0.12 });
  expect(resolveUsageCostFacts(cost)).toContainEqual(expect.objectContaining({ kind: 'invoice', amountUsd: 0.08 }));
  expect(resolveUsageCostBasis(cost, 'reported')).toMatchObject({ kind: 'reported', amountUsd: 0.12 });
  expect(resolveUsageCostBasis(cost, 'estimated')).toMatchObject({ kind: 'estimated', amountUsd: 0.09 });
});

it('returns an admitted API-equivalent query mode through the strict response contract', () => {
  const request = UsageAnalyticsQueryRequestSchema.parse({ costMode: 'api_equivalent' });
  const tokens = { input: 1_000_000, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1_000_000 };
  const cost = { reportedUsd: 7, estimatedUsd: 0, currency: 'USD' };
  const response = UsageAnalyticsQueryResponseSchema.parse({ v: 1, totals: { eventCount: 1, tokens, cost },
    contributions: [{ id: 'observed', observedAtMs: 1, sessionId: 'session', turnId: null, agentId: null,
      modelId: 'priced-model', machineId: null, projectKey: null, workspaceId: null, source: 'runtime', tokens, cost }],
  });
  const repriced = repriceUsageAnalyticsResponse(response, {
    v: 1, models: { 'priced-model': { inputUsdPerMillion: 2, outputUsdPerMillion: 3 } },
    provenance: { source: 'litellm', origin: 'bundled', asOfMs: 1, revision: 'fixture', fetchStatus: 'ready' },
  }, {}, request.costMode);
  expect(UsageAnalyticsQueryResponseSchema.parse(repriced).costPresentation)
    .toMatchObject({ mode: 'api_equivalent', effectiveUsd: 2, currency: 'USD' });
  expect(repriced.totals.cost.reportedUsd).toBe(7);
});

it('projects one common page basis without repricing witnessed facts or changing observation auto precedence', () => {
  const tokens = { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 };
  const costs = [
    { reportedUsd: 3, estimatedUsd: 4, invoiceUsd: 2, apiEquivalentUsd: 8, currency: 'USD' },
    { reportedUsd: 5, estimatedUsd: 6, apiEquivalentUsd: 9, currency: 'USD' },
  ];
  const response = UsageAnalyticsQueryResponseSchema.parse({ v: 1,
    totals: { eventCount: 2, tokens: { ...tokens, total: 2 }, cost: { reportedUsd: 8, estimatedUsd: 10, currency: 'USD', costSource: 'none' } },
    contributions: costs.map((cost, index) => ({ id: String(index), observedAtMs: index, eventCount: 1,
      sessionId: 'session', turnId: null, agentId: 'claude', modelId: 'private', machineId: null,
      projectKey: null, workspaceId: null, source: 'runtime', tokens, cost })),
  });
  const page = projectUsagePageCost(response, 'auto');
  expect(page).toMatchObject({ selection: { kind: 'reported', currency: 'USD' }, amountUsd: 8 });
  expect(page.accounting.contributions).toEqual(response.contributions);
  expect(resolveUsageCostBasis(costs[0]!, 'auto')?.kind).toBe('reported');
  expect(projectUsagePageCost(response, 'api_equivalent')).toMatchObject({ amountUsd: 17,
    selection: { kind: 'api_equivalent', currency: 'USD' } });
  expect(projectUsagePageCost(response, 'auto', { kind: 'invoice', currency: 'USD' }).amountUsd).toBe(2);
  expect(projectUsagePageCost(response, 'auto', { kind: 'reported', currency: 'EUR' }).amountUsd).toBeNull();
});

it('sums best available reported and priced rows with a mixed label, keeping unknown and currencies separate', () => {
  const reported = { reportedUsd: 3, estimatedUsd: 4, apiEquivalentUsd: 8, currency: 'USD' };
  const priced = { reportedUsd: 0, estimatedUsd: 6, apiEquivalentUsd: 9, currency: 'USD', costSource: 'pricing_estimate' as const };
  const mixed = addUsageCostForMode(addUsageCostForMode(createEmptyUsageCost(), reported, 'auto'), priced, 'auto');
  expect(resolveUsageCostBasis(mixed, 'auto')).toMatchObject({ kind: 'mixed', amountUsd: 12, currency: 'USD' });
  expect(resolveUsageCostBasis(addUsageCostForMode(mixed, { reportedUsd: 0, estimatedUsd: 0, currency: 'USD', costSource: 'none' }, 'auto'), 'auto')).toMatchObject({ amountUsd: 12 });
  expect(resolveUsageCostBasis(addUsageCostForMode(mixed, { ...reported, currency: 'EUR' }, 'auto'), 'auto')).toBeNull();
  expect(resolveUsageCostBasis(addUsageCostForMode(reported, priced, 'reported'), 'reported')).toMatchObject({ amountUsd: 3 });
  expect(resolveUsageCostFacts(mixed)).toContainEqual(expect.objectContaining({ kind: 'reported', amountUsd: 3 }));
  expect(mixed.costSource).toBe('none');
  expect(addUsageCostForMode(addUsageCostForMode(createEmptyUsageCost(), priced, 'auto'), reported, 'auto').costSource).toBe('none');
});

it('uses the admitted selected presentation after JSON transport when contribution detail is absent', () => {
  const reported = { reportedUsd: 10, estimatedUsd: 0, currency: 'USD', costSource: 'provider_reported' as const };
  const estimated = { reportedUsd: 0, estimatedUsd: 10, currency: 'USD', costSource: 'pricing_estimate' as const };
  const aggregate = addUsageCostForMode(addUsageCostForMode(createEmptyUsageCost(), reported, 'auto'), estimated, 'auto');
  const wire = UsageAnalyticsQueryResponseSchema.parse(JSON.parse(JSON.stringify({ v: 1,
    totals: { eventCount: 2, tokens: { input: 2, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 2 }, cost: aggregate },
    costPresentation: { mode: 'auto', effectiveUsd: 20, currency: 'USD', source: 'best_available' },
  })));
  expect(wire.totals.cost).toMatchObject({ reportedUsd: 10, estimatedUsd: 10, costSource: 'none' });
  expect(projectUsagePageCost(wire, 'auto')).toMatchObject({ selection: { kind: 'mixed', currency: 'USD', mode: 'auto' }, amountUsd: 20 });
  expect(projectUsagePageCost(wire, 'reported').amountUsd).toBeNull();
  expect(projectUsagePageCost(wire, 'auto', { kind: 'reported', currency: 'USD' }).amountUsd).toBeNull();
  expect(projectUsagePageCost(wire, 'auto', { kind: 'mixed', currency: 'EUR', mode: 'auto' }).amountUsd).toBeNull();
});

it('re-prices best-available totals and buckets with the same mixed basis as their leaders', () => {
  const tokens = { input: 1_000_000, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1_000_000 };
  const costs = [
    { reportedUsd: 3, estimatedUsd: 4, currency: 'USD', costSource: 'provider_reported' },
    { reportedUsd: 0, estimatedUsd: 6, currency: 'USD', costSource: 'pricing_estimate' },
  ];
  const total = { eventCount: 2, tokens: { ...tokens, input: 2_000_000, total: 2_000_000 },
    cost: { reportedUsd: 3, estimatedUsd: 10, currency: 'USD', costSource: 'none' } };
  const response = UsageAnalyticsQueryResponseSchema.parse({ v: 1, totals: total,
    series: [{ ...total, bucketStartMs: 0, bucketEndMs: 10 }],
    leaders: { agents: [{ key: 'claude', ...total }] },
    contributions: costs.map((cost, index) => ({ id: String(index), observedAtMs: index, eventCount: 1,
      sessionId: 'session', turnId: null, agentId: 'claude', modelId: 'priced-model', machineId: null,
      projectKey: null, workspaceId: null, source: 'runtime', tokens, cost })),
  });
  const result = UsageAnalyticsQueryResponseSchema.parse(repriceUsageAnalyticsResponse(response, {
    v: 1, models: { 'priced-model': { inputUsdPerMillion: 9, outputUsdPerMillion: 0 } },
    provenance: { source: 'litellm', origin: 'bundled', asOfMs: 1, revision: 'fixture', fetchStatus: 'ready' },
  }));
  expect(result.totals.cost).toMatchObject({ reportedUsd: 3, estimatedUsd: 10, apiEquivalentUsd: 18, effectiveUsd: 12 });
  expect(result.series?.[0]?.cost.effectiveUsd).toBe(12);
  expect(result.leaders?.agents?.[0]?.cost?.effectiveUsd).toBe(12);
  expect(result.costPresentation).toMatchObject({ mode: 'auto', effectiveUsd: 12, currency: 'USD', source: 'best_available' });
  expect(result.totals.cost.costSource).toBe('none');
  expect(projectUsagePageCost(JSON.parse(JSON.stringify(result)), 'auto')).toMatchObject({
    selection: { kind: 'mixed', currency: 'USD' }, amountUsd: 12,
  });
  expect(result.costFacts).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'reported', amountUsd: 3 }),
    expect.objectContaining({ kind: 'estimated', amountUsd: 10 }),
    expect.objectContaining({ kind: 'api_equivalent', amountUsd: 18 }),
  ]));
});

it('distinguishes witnessed zero from absent money in the page projection', () => {
  const response = (costSource: 'none' | 'provider_reported') => UsageAnalyticsQueryResponseSchema.parse({ v: 1,
    totals: { eventCount: 1, tokens: { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
      cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD', costSource } },
  });
  expect(projectUsagePageCost(response('none'), 'auto').amountUsd).toBeNull();
  expect(projectUsagePageCost(response('provider_reported'), 'auto').amountUsd).toBe(0);
});

it('reprojects source money with its leader when older contributions have no witnessed event counts', () => {
  const tokens = { input: 1_000_000, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1_000_000 };
  const cost = { reportedUsd: 0, estimatedUsd: 6, currency: 'USD', costSource: 'pricing_estimate' as const };
  const response = UsageAnalyticsQueryResponseSchema.parse({ v: 1, totals: { eventCount: 1, tokens, cost },
    contributions: [{ id: 'old', observedAtMs: 1, sessionId: 'session', turnId: null, agentId: 'claude',
      modelId: 'priced-model', machineId: null, projectKey: null, workspaceId: null, source: 'runtime',
      sourceContext: { path: 'runtime', execution: 'happier' }, tokens, cost }],
    engineTimeline: [{ bucketStartMs: 0, bucketEndMs: 10, leaders: [{ key: 'claude', eventCount: 1, tokens, cost,
      sources: [{ source: 'runtime', path: 'runtime', execution: 'happier', eventCount: 1, tokens, cost }] }] }],
  });
  const result = repriceUsageAnalyticsResponse(response, { v: 1,
    models: { 'priced-model': { inputUsdPerMillion: 9, outputUsdPerMillion: 0 } },
    provenance: { source: 'litellm', origin: 'bundled', asOfMs: 1, revision: 'fixture', fetchStatus: 'ready' },
  });
  const page = projectUsagePageCost(UsageAnalyticsQueryResponseSchema.parse(result), 'auto');
  const leader = page.accounting.engineTimeline![0]!.leaders[0]!;
  expect(page.amountUsd).toBe(9);
  expect(resolveUsageCostBasis(leader.cost!, 'auto')?.amountUsd).toBe(9);
  expect(resolveUsageCostBasis(leader.sources![0]!.cost, 'auto')?.amountUsd).toBe(9);
  expect(leader.sources![0]!.cost.estimatedUsd).toBe(6);
});

it('projects known API-equivalent money for a partly unpriced bucket', () => {
  const tokens = { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 };
  const cost = { reportedUsd: 3, estimatedUsd: 0, apiEquivalentUsd: 9, currency: 'USD' };
  const response = UsageAnalyticsQueryResponseSchema.parse({ v: 1, totals: { eventCount: 2, tokens, cost },
    series: [{ bucketStartMs: 0, bucketEndMs: 10, eventCount: 2, tokens, cost }],
    contributions: [cost, { reportedUsd: 0, estimatedUsd: 0, currency: 'USD', costSource: 'none' }].map((cost, index) => ({
      id: String(index), observedAtMs: index, eventCount: 1, sessionId: 'session', turnId: null,
      agentId: 'claude', modelId: null, machineId: null, projectKey: null, workspaceId: null, source: 'runtime', tokens, cost,
    })),
  });
  const page = projectUsagePageCost(response, 'api_equivalent');
  expect(page.amountUsd).toBe(9);
  expect(resolveUsageCostBasis(page.accounting.series![0]!.cost, 'api_equivalent')).toMatchObject({ amountUsd: 9 });
});

it('prices a Claude request from its whole output, with or without the thinking split, and never charges thinking twice', () => {
  const day = 86_400_000;
  // Public list price for Claude Sonnet 4.5, USD per million: input 3, output 15, cache read 0.30, cache write 3.75.
  const byHand = 1 * 3 + 0.1 * 15 + 2 * 0.3 + 0.4 * 3.75;
  // An hour-long cache write costs twice the input price: 6.
  const byHandLong = 7.275; // 3 + 1.5 + 0.6 + 0.1 * 3.75 + 0.3 * 6
  const request = (id: string, observedAtMs: number, modelId: string, thinking: number | null, longCacheWriteTokens?: number) => {
    const tokens = { input: 1_000_000, output: 100_000, reasoning: thinking, cacheRead: 2_000_000, cacheWrite: 400_000, total: 3_500_000 };
    const tokenCategories = resolveObservedUsageTokenCategories(tokens, { inputIncludesCache: false, outputIncludesReasoning: true,
      ...(longCacheWriteTokens === undefined ? {} : { longCacheWriteTokens }) });
    if (!tokenCategories) throw new Error('A declared request keeps its categories');
    return { id, observedAtMs, eventCount: 1, tokens, tokenCategories, cost: createEmptyUsageCost(), modelId, sessionId: 'session', turnId: id,
      agentId: 'claude', machineId: null, projectKey: null, workspaceId: null, source: 'claude-assistant-usage' };
  };
  const rows = [request('old', day, 'claude-sonnet-4-5', null), request('new', 2 * day, 'claude-sonnet-4-5', 30_000)];
  const price = (contributions: typeof rows, catalog = bundledUsageModelPriceCatalog) => repriceUsageAnalyticsResponse(
    UsageAnalyticsQueryResponseSchema.parse({ v: 1, contributions,
      totals: { eventCount: contributions.length, tokens: createEmptyUsageTokens(), cost: createEmptyUsageCost() } }), catalog);
  const { contributions, totals, costFacts } = price(rows);
  expect(contributions?.map(row => row.cost.apiEquivalentUsd)).toEqual([byHand, byHand]);
  expect(contributions?.[1]?.tokenCategories).toMatchObject({ output: 70_000, reasoning: 30_000 });
  expect(totals.cost).toMatchObject({ reportedUsd: null, apiEquivalentUsd: 2 * byHand });
  expect(costFacts?.map(fact => fact.kind)).toEqual(['api_equivalent']);

  // Records of both durations share a model and still add up to the hand calculation, alone and as one priced group.
  const mixed = [...rows, request('hour', 2 * day, 'claude-sonnet-4-5', null, 300_000)];
  expect(price(mixed).contributions?.map(row => row.cost.apiEquivalentUsd)).toEqual([byHand, byHand, byHandLong]);
  expect(priceUsagePricingPopulation(buildUsagePricingPopulation(mixed), bundledUsageModelPriceCatalog, {}, 'auto').apiEquivalentUsd)
    .toBe(20.475); // 6.6 + 6.6 + 7.275
  // A write price the person entered covers every write.
  const ownPrice = { kind: 'rates' as const, inputUsdPerMillion: 3, outputUsdPerMillion: 15, cacheReadUsdPerMillion: 0.3, cacheWriteUsdPerMillion: 3.75 };
  expect(estimateUsageModelCost('claude-sonnet-4-5', mixed[2]!.tokenCategories, bundledUsageModelPriceCatalog, { 'claude-sonnet-4-5': ownPrice })?.estimatedUsd)
    .toBe(byHand);

  // A tariff that charges thinking at another rate needs the split.
  const rates = bundledUsageModelPriceCatalog.models['claude-sonnet-4-5'];
  if (!rates) throw new Error('The bundled catalog lists this model');
  const separate = { ...bundledUsageModelPriceCatalog, models: { ...bundledUsageModelPriceCatalog.models,
    'claude-sonnet-4-5': { ...rates, reasoningUsdPerMillion: 20 } } };
  const split = price(rows, separate);
  expect(split.contributions?.map(row => row.cost.apiEquivalentUsd)).toEqual([undefined, byHand + 0.03 * (20 - 15)]);
  const same = { ...separate, models: { ...separate.models, 'claude-sonnet-4-5': { ...rates, reasoningUsdPerMillion: rates.outputUsdPerMillion } } };
  expect(price(rows, same).contributions?.map(row => row.cost.apiEquivalentUsd)).toEqual([byHand, byHand]);
  expect(split.costFacts).toContainEqual(expect.objectContaining({ kind: 'unpriced', source: 'token_categories_unknown' }));
});
