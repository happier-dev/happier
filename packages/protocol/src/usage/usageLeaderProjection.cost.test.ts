import { expect, it, vi } from 'vitest';
import type { UsageAnalyticsQueryResponse } from './usageAnalyticsContracts.js';
import { buildUsageLeaderList, reprojectUsageLeaders, type UsageAnalyticsPricingPartitions } from './usageLeaderProjection.js';
import { resolveEffectiveUsageCostUsd } from './usageCostFacts.js';
import { buildUsagePricedPartition, buildUsagePricingPopulation, mergeUsagePricingPopulations } from './usagePricingPopulation.js';

it('prices each ranking population once when leaders and breakdowns request the same dimension', () => {
  for (const count of [8, 128]) {
    const tokens = { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 };
    const cost = { reportedUsd: 1, estimatedUsd: 0, currency: 'USD', costSource: 'provider_reported' as const };
    const rows = Array.from({ length: count }, (_, index) => ({ id: String(index), observedAtMs: index,
      sessionId: `session-${index % 2}`, turnId: null, agentId: null, modelId: null, machineId: null,
      projectKey: null, workspaceId: null, source: null, eventCount: 1, tokens, cost }));
    const entry = (key: string, label: string) => ({ key, label, eventCount: count / 2,
      tokens: { ...tokens, input: count / 2, total: count / 2 }, cost });
    const value: UsageAnalyticsQueryResponse = { v: 1,
      totals: { eventCount: count, tokens, cost },
      leaders: { sessions: [entry('session-0', 'Leader zero')] },
      breakdowns: { session: [entry('session-0', 'Breakdown zero'), entry('session-1', 'Breakdown one')] } };
    const build = (subset: readonly (typeof rows)[number][]) => buildUsagePricedPartition(subset, 'auto');
    const partitions: UsageAnalyticsPricingPartitions = { totals: build(rows).population,
      series: new Map(), ranked: new Map(), timelines: new Map() };
    let pricedRows = 0;
    const projected = reprojectUsageLeaders(value, rows, 'auto', (_raw, selected) => build(selected).cost,
      undefined, { partitions, price(selected) { pricedRows += selected.length; return build(selected); } });
    expect(pricedRows, `${count} rows form one session ranking, consumed by two outputs`).toBe(count);
    expect(projected.leaders?.sessions).toMatchObject([{ key: 'session-0', label: 'Leader zero',
      eventCount: count / 2, cost: { effectiveUsd: count / 2 } }]);
    expect(projected.breakdowns?.session).toMatchObject([
      { key: 'session-0', label: 'Breakdown zero', cost: { effectiveUsd: count / 2 } },
      { key: 'session-1', label: 'Breakdown one', cost: { effectiveUsd: count / 2 } },
    ]);
    expect(partitions.ranked.get('session')?.candidates).toHaveLength(2);
  }
});

it('uses a timeline leader’s selected money for an identical source partition', () => {
    const tokens = { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 };
    const cost = { reportedUsd: 1, estimatedUsd: 0, currency: 'USD', costSource: 'provider_reported' as const };
    const rows = Array.from({ length: 10 }, (_, index) => ({ id: String(index), observedAtMs: index,
        sessionId: null, agentId: null, modelId: index < 6 ? 'one-source' : 'two-sources', machineId: null,
        projectKey: null, workspaceId: null, source: index < 8 ? 'codex_app_server' as const : 'claude_sdk' as const,
        eventCount: 1, tokens, cost }));
    const pricedMemberships: string[][] = [];
    let samePopulation = false;
    const ranks = buildUsageLeaderList(rows, 'model', 2, 'auto', undefined, true, {
        price(selected) { pricedMemberships.push(selected.map(row => row.id)); return buildUsagePricedPartition(selected, 'auto'); },
        admit(rank) {
            const one = rank.candidates.find(candidate => candidate.value.key === 'one-source');
            samePopulation = one?.sources?.[0]?.population === one?.population;
        },
    });
    expect(ranks?.map(leader => ({ amount: resolveEffectiveUsageCostUsd(leader.cost, 'auto'),
        sources: leader.sources?.map(source => resolveEffectiveUsageCostUsd(source.cost, 'auto')) })))
        .toEqual([{ amount: 6, sources: [6] }, { amount: 4, sources: [2, 2] }]);
    expect(pricedMemberships).toEqual([
        ['0', '1', '2', '3', '4', '5'], ['6', '7', '8', '9'], ['6', '7'], ['8', '9'],
    ]);
    expect(samePopulation).toBe(true);
});

it('prices the same series and sole model contributor once in each bucket and preserves each chart order', () => {
    const tokens = { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 };
    const cost = { reportedUsd: 0.1, estimatedUsd: 0, currency: 'USD', costSource: 'provider_reported' as const };
    const rows = Array.from({ length: 10 }, (_, index) => ({ id: String(index), observedAtMs: index,
        sessionId: 'session', turnId: null, agentId: null, modelId: 'model', machineId: null,
        projectKey: null, workspaceId: null, source: null, eventCount: 1, tokens, cost }));
    const chart = (bucketStartMs: number, bucketEndMs: number) => ({ bucketStartMs, bucketEndMs, eventCount: 5, tokens, cost });
    const first = chart(0, 5);
    const second = chart(5, 10);
    const leaders = [{ key: 'model', label: 'model', eventCount: 5, tokens, cost }];
    const value: UsageAnalyticsQueryResponse = { v: 1 as const, totals: { eventCount: rows.length, tokens, cost }, series: [second, first],
        modelTimeline: [{ ...first, leaders }, { ...second, leaders }] };
    const build = (subset: readonly (typeof rows)[number][]) => buildUsagePricedPartition(subset, 'auto');
    const partitions: UsageAnalyticsPricingPartitions = { totals: build(rows).population, series: new Map(), ranked: new Map(), timelines: new Map() };
    let pricedRows = 0;
    const price = (subset: readonly (typeof rows)[number][]) => { pricedRows += subset.length; return build(subset); };
    const projected = reprojectUsageLeaders(value, rows, 'auto', (_raw, subset, _range, priced) => (priced ?? price(subset)).cost,
        undefined, { partitions, price });
    expect(pricedRows).toBe(rows.length);
    expect(projected.series?.map(bucket => [bucket.bucketStartMs, bucket.cost.effectiveUsd])).toEqual([[5, 0.5], [0, 0.5]]);
    expect(projected.modelTimeline?.map(bucket => [bucket.bucketStartMs, bucket.leaders[0]?.cost?.effectiveUsd])).toEqual([[0, 0.5], [5, 0.5]]);
});

it('groups exact tariff operands without serializing every row key', () => {
    const tokens = { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 };
    const operands = [
        { modelId: 'a|b', currency: 'c', tokens },
        { modelId: 'a', currency: 'b|c', tokens },
        { modelId: null, currency: 'c', tokens },
        { modelId: '', currency: 'c', tokens },
        { modelId: 'a|b', currency: 'c', tokens: { ...tokens, cacheRead: null } },
        { modelId: 'a|b', currency: 'c', tokens: { ...tokens, cacheRead: 1 } },
    ];
    const rows = Array.from({ length: 128 }, (_, index) => operands.map(({ modelId, currency, tokens }, group) => ({
        id: `${index}-${group}`, modelId, tokens, tokenCategories: tokens, observedAtMs: index, eventCount: 1,
        cost: { reportedUsd: 1, estimatedUsd: 0, currency, costSource: 'provider_reported' as const },
    }))).flat();
    const stringify = vi.spyOn(JSON, 'stringify');
    let serialized: number;
    let population: ReturnType<typeof buildUsagePricingPopulation>;
    try {
        population = buildUsagePricingPopulation(rows);
        serialized = stringify.mock.calls.length;
    } finally {
        stringify.mockRestore();
    }
    expect(population.groups.map(group => [group.modelId, group.cost.currency, group.categories?.cacheRead,
        group.contributionCount, group.cost.reportedUsd])).toEqual(operands.map(operand =>
        // An unmeasured category leaves the whole split unknown, so no tariff applies to it.
        [operand.modelId, operand.currency, operand.tokens.cacheRead === null ? undefined : operand.tokens.cacheRead * 128, 128, 128]));
    expect(mergeUsagePricingPopulations([buildUsagePricingPopulation(rows.slice(0, 384)),
        buildUsagePricingPopulation(rows.slice(384))])).toEqual(population);
    expect(serialized).toBe(0);
});
