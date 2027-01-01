import { expect, it, vi } from 'vitest';
import { getUsageAnalyticsQueryRequestKey, UsageAnalyticsQueryRequestSchema,
    type UsageAnalyticsContribution } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { createEmptyUsageCost } from '@happier-dev/protocol/usage/usageAggregation';
import { logger } from '@/utils/logging/log';
import { getCountedUsagePopulationKey, projectUsageAnalyticsBatch } from './readUsageAnalyticsBatch';
import { resolveUsageCostMode } from './resolveUsageCostMode';

it('warns once when several shared projections fall back and preserves their readable siblings', async () => {
    const queries = [60, 120].flatMap(timeZoneOffsetMinutes => [false, true].map(includeActivity =>
        UsageAnalyticsQueryRequestSchema.parse({ granularity: 'hour', includeSeries: true,
            timeZoneOffsetMinutes, includeActivity })));
    const chart = { id: 'private-contribution', observedAtMs: 8_640_000_000_000_000,
        sessionId: 'private-session', turnId: null, projectKey: null, workspaceId: null, machineId: null,
        source: null, modelId: null, agentId: null, tokens: { input: 1, output: 1, total: 2,
            reasoning: null, cacheRead: null, cacheWrite: null }, cost: createEmptyUsageCost() } satisfies UsageAnalyticsContribution;
    const population = { totalContributions: [], chartContributions: [chart],
        evidenceRows: [], costMode: resolveUsageCostMode(undefined) };
    const warning = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    try {
        const batch = await projectUsageAnalyticsBatch({
            snapshots: new Map(queries.map(query => [getUsageAnalyticsQueryRequestKey(query), { messageCountsBySession: undefined }])),
            populations: new Map(queries.map(query => [getCountedUsagePopulationKey(query), population])),
            priceCatalog: { fetchEnabled: false, stored: null },
        }, queries, false);
        expect(batch.results.map(result => 'value' in result ? 'readable' : result.error))
            .toEqual(['readable', 'usage_query_failed', 'readable', 'usage_query_failed']);
        expect(warning.mock.calls).toEqual([[{
            module: 'usage-query', event: 'usage-batch-projection-fallback', stage: 'projection',
            errorName: 'RangeError', errorMessage: 'Invalid time value',
        }, 'Shared Usage batch projection fell back to individual queries']]);
    } finally { warning.mockRestore(); }
});
