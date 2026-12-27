import { describe, expect, it } from 'vitest';
import { projectAppCallsUsageV1 as project, projectAppCallsUsageSourcesV1 as projectSources, projectAppCallsCostMetricSeriesV1 as toSeries,
} from './appCallsUsage.js';
import type { AppCallsUsageWindowV1 } from './appCallsUsage.js';
import { createDeploymentEnvironmentHeaderV1 } from '../../protocol/src/testing/deploymentHeaderFixturesV1.js';
import { readUsageCoverageTotalBound, UsageAnalyticsQueryRequestSchema, UsageAnalyticsQueryResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { resolveUsageCostBasis } from '@happier-dev/protocol/usage/usageCostFacts';
import type { UsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceSchemas';
import { readAppCallsOperandsV1, readUsageAppCallsAccounting } from './appCallsUsageRead.js';

const catalog: UsageModelPriceCatalog = { v: 1, models: { model: {
    inputUsdPerMillion: 2, outputUsdPerMillion: 4, cacheReadUsdPerMillion: 1, cacheWriteUsdPerMillion: 3,
} }, provenance: { source: 'litellm', origin: 'fetched', asOfMs: 1000, revision: 'fixture-revision', fetchStatus: 'ready' } };
const tokens = { input: 1_000_000, output: 1_000_000, reasoning: 200_000, cacheRead: 250_000, cacheWrite: 250_000, total: 2_000_000 };
const categories = { ...tokens, input: 500_000, output: 800_000 };
const row = { bucketStartMs: 0, provider: 'vendor', modelId: 'model', requestedModel: 'model', operation: 'chat',
    callCount: 2, tokens, tokenCategories: categories, reportedCost: null, firstSeenMs: 1000, lastSeenMs: 2000 };
const raw = { since: 1000, until: 3_600_000, items: [row], coverage: { callCount: 2, tokenCategoryCallCount: 2,
        reportedCostCallCount: 0, lostObservations: 0, reason: null } } satisfies AppCallsUsageWindowV1;

describe('App calls Usage projection', () => {
    it('demands only the selected Environment headers for App calls accounting', async () => {
        const headerSelections: unknown[] = [];
        await expect(readUsageAppCallsAccounting({
            execute: async (action, input) => {
                if (action !== 'deployments.environments.list') throw new Error('No collector was returned.');
                headerSelections.push(input);
                return { ok: true, items: [], nextCursor: null };
            },
            serverId: 'home',
            request: UsageAnalyticsQueryRequestSchema.parse({}),
            environmentIds: ['production', 'staging'],
            readCatalog: async () => { throw new Error('No App calls were returned.'); },
            readOverrides: () => ({}),
        })).rejects.toMatchObject({ code: 'telemetry_collector_unavailable' });
        expect(headerSelections).toEqual([{ serverId: 'home', environmentIds: ['production', 'staging'] }]);
    });

    it('retains the collector failure details when reading App calls operands', async () => {
        const refusal = {
            ok: false, status: 'failed', code: 'telemetry_collector_unavailable', reason: 'installation_missing',
            cause: { source: 'transport', code: 'machine_unavailable', message: 'Machine is offline' },
        };
        await expect(readAppCallsOperandsV1(async () => refusal, 'collector', {
            source: { kind: 'environment', serverId: 'home', environmentId: 'production' }, since: 0, until: 1,
        })).rejects.toMatchObject(refusal);
    });

    it('keeps App calls from an available collector as a lower bound until the other collector recovers', async () => {
        let refusing = true;
        const request = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 1000, endMs: 3_600_000 }, granularity: 'hour' });
        const read = () => readUsageAppCallsAccounting({
            execute: async (action, _input, options) => {
                if (action === 'deployments.environments.list') return { ok: true, nextCursor: null,
                    items: ['production', 'staging'].map(id => createDeploymentEnvironmentHeaderV1({ id, telemetryMachineId: id })) };
                const environmentId = options?.externalActionTarget?.machineId;
                if (environmentId === 'staging' && refusing) return { ok: false, status: 'failed',
                    code: 'telemetry_collector_unavailable', reason: 'installation_missing' };
                return { ok: true, source: { kind: 'environment', serverId: 'home', environmentId }, ...raw };
            },
            serverId: 'home', request, environmentIds: ['production', 'staging'],
            readCatalog: async () => catalog, readOverrides: () => ({}),
        });

        const partial = UsageAnalyticsQueryResponseSchema.parse(await read());
        expect(partial.totals.eventCount).toBe(2);
        expect(partial.coverage).toMatchObject({ status: 'partial', range: { complete: false },
            sources: [{ source: 'app_calls:production', status: 'available' }, { source: 'app_calls:staging', status: 'error' }] });
        expect(readUsageCoverageTotalBound(partial.coverage, 'cost')).toBe('at_least');

        refusing = false;
        const recovered = await read();
        expect(recovered.totals.eventCount).toBe(4);
        expect(readUsageCoverageTotalBound(recovered.coverage, 'cost')).toBe('exact');
    });

    it('exposes viewer-priced cost in the shared Metric interval shape and leaves unpriced values absent', () => {
        expect(toSeries(project(raw, catalog, {}, { granularity: 'hour' }))).toEqual([
            { since: 1000, until: 3_600_000, value: 6, unit: 'USD', count: 2 },
        ]);
        expect(toSeries(project({ ...raw, items: [{ ...row, modelId: 'unlisted' }] }, catalog, {}, { granularity: 'hour' })))
            .toEqual([{ since: 1000, until: 3_600_000, unit: 'USD', count: 2 }]);
        const mixed = { ...raw, items: [row, { ...row, modelId: 'unlisted', callCount: 1 }],
            coverage: { ...raw.coverage, callCount: 3, tokenCategoryCallCount: 3 } };
        expect(toSeries(project(mixed, catalog, {}, { granularity: 'hour' })))
            .toEqual([{ since: 1000, until: 3_600_000, unit: 'USD', count: 3 }]);
        expect(toSeries(project(raw, catalog, { model: { kind: 'rates', inputUsdPerMillion: 0,
            outputUsdPerMillion: 0, cacheReadUsdPerMillion: 0, cacheWriteUsdPerMillion: 0 } }, { granularity: 'hour' })))
            .toEqual([{ since: 1000, until: 3_600_000, value: 0, unit: 'USD', count: 2 }]);
    });
    it('prices the same aggregate with each viewer prices and retains catalog provenance across existing chart data', () => {
        const original = structuredClone(raw);
        const standard = project(raw, catalog, {}, { granularity: 'hour' });
        const personal = project(raw, catalog, { model: { kind: 'rates', inputUsdPerMillion: 10,
            outputUsdPerMillion: 20, cacheReadUsdPerMillion: 2, cacheWriteUsdPerMillion: 4 } }, { granularity: 'hour' });
        expect(standard.subject).toBe('app_calls');
        expect(UsageAnalyticsQueryResponseSchema.safeParse(standard.accounting).success).toBe(true);
        expect(standard.accounting.totals.cost.apiEquivalentUsd).toBe(6);
        expect(personal.accounting.totals.cost.apiEquivalentUsd).toBe(26.5);
        expect(standard.accounting.series?.[0]?.cost.apiEquivalentUsd).toBe(6);
        expect(standard.accounting.breakdowns?.model?.[0]?.cost.apiEquivalentUsd).toBe(6);
        expect(standard.accounting.priceCatalog?.provenance.revision).toBe('fixture-revision');
        expect(standard.accounting.contributions).toEqual([expect.objectContaining({ sessionId: null,
            turnId: null, agentId: null, source: 'app_calls', eventCount: 2 })]);
        expect(raw).toEqual(original);
    });

    it('preserves unpriced calls and lost coverage instead of treating them as zero spend', () => {
        const result = project({ ...raw, items: [row, { ...row, modelId: 'unlisted', callCount: 1 },
            { ...row, tokenCategories: null }],
            coverage: { ...raw.coverage, callCount: 5, tokenCategoryCallCount: 3, lostObservations: 1, reason: 'capture_write_failed' } },
        catalog, {}, { granularity: 'hour' });
        expect(result.accounting.totals.eventCount).toBe(5);
        expect(result.accounting.coverage?.status).toBe('partial');
        expect(result.accounting.coverage?.reasons).toContain('incomplete_history');
        expect(result.accounting.costFacts).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'unpriced', eventCount: 1 })]));
        expect(result.accounting.coverage?.reasons).toContain('unknown_token_categories');
        expect(result.accounting.costFacts).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'unpriced', eventCount: 2 })]));
        expect(result.coverage.lostObservations).toBe(1);
    });

    it('uses the same viewer-priced population for daily and route breakdowns, including unattributed calls', () => {
        const result = project({ ...raw, until: 172_800_000, items: [
            { ...row, route: { method: 'GET', path: '/orders/:id' } },
            { ...row, route: { method: 'GET', path: '/orders/:id' }, bucketStartMs: 86_400_000, firstSeenMs: 86_401_000 },
            { ...row, route: null, modelId: 'unlisted', callCount: 1 },
        ], coverage: { ...raw.coverage, callCount: 5, tokenCategoryCallCount: 5 } }, catalog, {
            model: { kind: 'rates', inputUsdPerMillion: 10, outputUsdPerMillion: 20, cacheReadUsdPerMillion: 2, cacheWriteUsdPerMillion: 4 },
        }, { granularity: 'day' });

        expect(result.accounting.series?.map(bucket => bucket.cost.apiEquivalentUsd)).toEqual([26.5, 26.5]);
        expect(result.routeBreakdown?.map(entry => ({ label: entry.label, calls: entry.eventCount,
            amount: resolveUsageCostBasis(entry.cost, 'api_equivalent')?.amountUsd ?? null }))).toEqual([
            { label: 'GET /orders/:id', calls: 4, amount: 53 },
            { label: undefined, calls: 1, amount: null },
        ]);
        expect(result.accounting.costFacts).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'unpriced', eventCount: 1 })]));
    });

    it('keeps each Environment a distinct named App calls source in one priced population', () => {
        const staging = { ...raw,
            items: [{ ...row, callCount: 1, modelId: 'unlisted' }],
            coverage: { ...raw.coverage, callCount: 1, tokenCategoryCallCount: 1, lostObservations: 2, reason: 'capture_write_failed' } };
        const result = projectSources([{ source: 'app_calls:production', label: 'Production', read: raw },
            { source: 'app_calls:staging', label: 'Staging', read: staging }], catalog, {}, { granularity: 'hour' });
        expect(result.accounting.totals.eventCount).toBe(3);
        expect(result.accounting.totals.cost.apiEquivalentUsd).toBe(6);
        expect(result.accounting.breakdowns?.source).toEqual(expect.arrayContaining([
            expect.objectContaining({ key: 'app_calls:production', label: 'Production', eventCount: 2 }),
            expect.objectContaining({ key: 'app_calls:staging', label: 'Staging', eventCount: 1 }),
        ]));
        expect(result.accounting.costFacts).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'unpriced', eventCount: 1 })]));
        expect(result.coverage).toEqual({ callCount: 3, tokenCategoryCallCount: 3, reportedCostCallCount: 0,
            lostObservations: 2, reason: 'capture_write_failed' });
        expect(result.accounting.coverage?.sources.map(source => source.source)).toEqual(['app_calls:production', 'app_calls:staging']);
    });

    it('retains reported money in its emitted currency beside the distinct API-equivalent estimate', () => {
        const result = project({ ...raw, items: [{ ...row, reportedCost: { amount: 4.25, currency: 'EUR' } }],
            coverage: { ...raw.coverage, reportedCostCallCount: 2 } }, catalog, {}, { granularity: 'hour' });
        expect(result.accounting.costFacts).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: 'reported', amountUsd: 4.25, currency: 'EUR' }),
            expect.objectContaining({ kind: 'api_equivalent', amountUsd: 6, currency: 'USD' }),
        ]));
    });
});
