import { buildUsageScopeInventoryQuery, normalizeUsageQuery, usageQueryToAnalyticsRequest } from '@happier-dev/protocol/inputs/usageQuery';
import { addUsageMeasurements } from '@happier-dev/protocol/usage/usageAggregation';
import { describe, expect, it, vi } from 'vitest';
import { getUsageAnalyticsQueryRequestKey, UsageAnalyticsQueryBatchRequestSchema, UsageAnalyticsQueryBatchResponseSchema, UsageAnalyticsQueryRequestSchema, UsageAnalyticsQueryResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { collectUsageAnalyticsBatchDelivery, projectUsageAnalyticsBatchDelivery, projectUsagePageCost, resolveEffectiveUsageCostUsd, resolveUsageCostBasis } from '@happier-dev/protocol/usage/usageCost';
import { projectUsageAnalyticsResponseDemand } from '@happier-dev/protocol/usage/usageLeaderProjection';
import { prepareUsageAnalyticsProjection, prepareUsageAnalyticsProjectionSteps, projectUsageAnalytics, selectUsageMessageCounts, type UsageAnalyticsSnapshot } from './usageQueryService';
import { projectUsageAnalyticsBatch } from './query/readUsageAnalyticsBatch';
import { projectUsageAnalyticsPopulation, projectUsageAnalyticsPopulationSteps } from './query/projectUsageAnalyticsPopulation';
import { projectUsageAnalyticsSummary } from '@happier-dev/protocol/usage/usageSummary';
import { completeUsageAnalyticsProjection, projectUsageAnalyticsDemands } from './query/projectUsageAnalyticsDemands';
import { buildUsageResultProjection } from './query/buildUsageResultProjection';
import { projectUsageCoverageEvidence } from './query/projectUsageCoverageEvidence';
import { resolveCapturedUsageModelPriceCatalog } from './usageModelPriceCatalog';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import { UsageQueryTiming } from './query/usageQueryTiming';
import { createHash } from 'node:crypto';
import { Session } from 'node:inspector';
import { Session as InspectorSession } from 'node:inspector/promises';
import { setImmediate as nextTurn } from 'node:timers/promises';

it('delivers the catalog only on declared scalar or batch demand, independent of contribution rows', async () => {
    const snapshot: UsageAnalyticsSnapshot = { rows: [], legacyReports: [],
        priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
    const query = UsageAnalyticsQueryRequestSchema.parse({ includeSeries: false });
    const { projectUsageAnalyticsAsync } = await import('./usageQueryService');
    const ordinary = UsageAnalyticsQueryResponseSchema.parse(await projectUsageAnalyticsAsync(snapshot, query));
    expect(ordinary.priceCatalog).toBeUndefined();
    const demanding = UsageAnalyticsQueryRequestSchema.parse({ ...query, includePriceCatalog: true });
    const rich = UsageAnalyticsQueryResponseSchema.parse(await projectUsageAnalyticsAsync(snapshot, demanding));
    expect(rich.priceCatalog?.provenance).toEqual(resolveCapturedUsageModelPriceCatalog(snapshot.priceCatalog).provenance);
    expect(rich.totals).toEqual(ordinary.totals);
    const ordinaryBytes = Buffer.byteLength(JSON.stringify(ordinary));
    const richBytes = Buffer.byteLength(JSON.stringify(rich));
    expect(richBytes - ordinaryBytes).toBe(Buffer.byteLength(JSON.stringify({ priceCatalog: rich.priceCatalog })) - 1);
    expect(richBytes - ordinaryBytes).toBeGreaterThan(500_000);
    for (const detail of [false, true]) {
        for (const request of [query, demanding]) {
            const batch = UsageAnalyticsQueryBatchResponseSchema.parse(await projectUsageAnalyticsBatch({
                priceCatalog: snapshot.priceCatalog,
                snapshots: new Map([[getUsageAnalyticsQueryRequestKey(request), snapshot]]),
            }, [request], detail));
            expect(batch.priceCatalog?.provenance).toEqual(request === demanding ? resolveCapturedUsageModelPriceCatalog(snapshot.priceCatalog).provenance : undefined);
        }
    }
});

type CapturedRow = UsageAnalyticsSnapshot['rows'][number];
const subject = { kind: 'native', machineId: 'machine', agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
    sourceRootKey: 'root', nativeSessionKey: 'native', linkedSessionId: 'session' };

// Exact decimal units are numeric quantities encoded as strings, not identities or labels.
const shape = (value: unknown) => JSON.stringify(value, (key, leaf: unknown) =>
    typeof leaf === 'number' ? 0 : key === 'units' && typeof leaf === 'string' ? '0' : leaf);
const existingFacts = (value: unknown): unknown => JSON.parse(JSON.stringify(value,
    (key, leaf: unknown) => key === 'selectedBasis' ? undefined : leaf));

function row(id: string, total: number, metadata: CapturedRow['metadata'], options: Partial<Pick<CapturedRow, 'sessionId' | 'source'>> = {}): CapturedRow {
    return {
        id, sessionId: 'session', observedAt: new Date(100), createdAt: new Date(100), agentId: 'codex',
        backendMode: null, modelId: null, projectKey: null, workspaceId: null, machineId: 'machine',
        source: 'runtime', scope: 'turn_delta', isCumulative: false, turnId: id, metadata,
        requestCount: 1, teamCredentialResourceId: null, teamCredentialActorAccountId: null,
        teamCredentialExternalApiKeyId: null, teamCredentialSourceCredentialId: null,
        brokerMachineId: null, credentialDeliveryMode: null, inputTokens: total, outputTokens: 0,
        reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: total,
        reportedCostUsd: 0, estimatedCostUsd: 0, invoiceCostUsd: 0, billingContext: null, costSource: null,
        currency: 'USD', costBreakdown: null, contextUsedTokens: null, contextWindowTokens: null, ...options,
    };
}

describe('captured usage query projection', () => {
    it('reports omitted eligible models for direct and selected rankings', () => {
        const request = UsageAnalyticsQueryRequestSchema.parse({ breakdowns: ['model'], includeModelTimeline: true, topLimit: 1 });
        const wide = { ...request, topLimit: 3 };
        const context = { ...row('context', 0, null), contextUsedTokens: 50, contextWindowTokens: 100,
            reportedCostUsd: null, estimatedCostUsd: null, invoiceCostUsd: null };
        const measured = { ...row('measured', 10, null), modelId: 'measured' };
        const other = { ...row('other', 5, null), modelId: 'other' };
        for (const [rows, totalEntries] of [[[measured, context], 1], [[measured, context, other], 2]] as const) {
            const snapshot: UsageAnalyticsSnapshot = { rows: [...rows], legacyReports: [],
                priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
            const prepared = prepareUsageAnalyticsProjection(snapshot, wide, bundledUsageModelPriceCatalog,
                projectUsageAnalyticsPopulation(snapshot, wide));
            for (const demand of [request, { ...request, breakdowns: [] }]) {
                for (const value of [projectUsageAnalytics(snapshot, demand), prepared.select(demand, snapshot)]) {
                    expect(value.modelTimeline?.flatMap(bucket => bucket.leaders.map(entry => entry.key))).toEqual(['measured']);
                    expect(value.coverage?.ranked).toContainEqual({ dimension: 'model', totalEntries, returnedEntries: 1,
                        complete: totalEntries === 1 });
                    expect(value.coverage?.reasons.includes('ranked_truncation')).toBe(totalEntries > 1);
                }
            }
        }
    });

    it('yields within totals and within a series bucket when a row exhausts the serving slice', () => {
        const request = UsageAnalyticsQueryRequestSchema.parse({ includeSeries: true });
        const snapshot: UsageAnalyticsSnapshot = { rows: Array.from({ length: 16 }, (_, index) => row(String(index), 5, null)),
            legacyReports: [], priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const population = projectUsageAnalyticsPopulation(snapshot, request);
        let observedRows = 0;
        const measured = { ...population, totalContributions: population.totalContributions.map(contribution => ({
            ...contribution, eventCount: 3,
            tokens: { ...contribution.tokens, get measured() { observedRows += 1; return undefined; } },
        })) };
        expect(measured.totalContributions).toHaveLength(16);
        const clock = vi.spyOn(performance, 'now').mockImplementation(() => observedRows * 5);
        try {
            const projection = prepareUsageAnalyticsProjectionSteps(snapshot, request, bundledUsageModelPriceCatalog, measured);
            let next = projection.next();
            const readsPerTurn = [observedRows];
            while (!next.done) {
                const before = observedRows;
                next = projection.next();
                readsPerTurn.push(observedRows - before);
            }
            // Totals use four turns. The series also uses multiple turns after its first row.
            const measuredTurns = readsPerTurn.filter(Boolean);
            expect(measuredTurns.slice(0, 4)).toEqual([4, 4, 4, 4]);
            expect(measuredTurns.slice(4, 9).filter(reads => reads === 4).length).toBeGreaterThanOrEqual(3);
            expect(next.value.value.totals.eventCount).toBe(48);
            expect(next.value.value.series?.map(bucket => bucket.eventCount)).toEqual([48]);
        } finally {
            clock.mockRestore();
        }
    });

    it.each([false, true])('subtracts cumulative money only from checkpoints of the same kind and currency (keyed thread %s)', keyed => {
        const checkpoints = [
            [100, 10, 2, 'provider_reported_api_equivalent', 'USD'],
            [200, 20, 3, 'provider_reported', 'USD'],
            [300, 30, 5, 'provider_reported', 'EUR'],
            [400, 40, 4, 'provider_reported', 'USD'],
        ] as const;
        const rows = checkpoints.map(([at, tokens, amount, costSource, currency], index) => {
            const path = keyed && index % 2 === 0 ? 'native' : 'runtime';
            return {
                ...row(`checkpoint-${index}`, tokens, { usageAccounting: { path, status: 'available', historyComplete: true,
                    ...(keyed ? { nativeSessionKey: 'a'.repeat(64) } : {}) } }, { source: path }),
                scope: 'session_cumulative', isCumulative: true, observedAt: new Date(at), reportedCostUsd: amount, costSource, currency,
            };
        });
        const snapshot: UsageAnalyticsSnapshot = { rows, legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const read = (startMs: number, endMs: number) => projectUsageAnalytics(snapshot,
            UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs, endMs }, costMode: 'reported' }));
        expect(read(200, 300).totals).toMatchObject({ tokens: { total: 10 }, cost: { reportedUsd: 3, effectiveUsd: 3, currency: 'USD' } });
        expect(read(300, 400).totals.cost).toMatchObject({ reportedUsd: 5, effectiveUsd: 5, currency: 'EUR' });
        expect(read(400, 500).totals.cost).toMatchObject({ reportedUsd: 1, effectiveUsd: 1, currency: 'USD' });
    });

    it('reuses projected observation times for message statistics and insights', () => {
        const rows = Array.from({ length: 600 }, (_, index) =>
            row(String(index), 100, null, { sessionId: `session-${index % 20}` }));
        const snapshot: UsageAnalyticsSnapshot = { rows, legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        let clockReads = 0;
        for (const row of rows) {
            const timestamp = row.observedAt.getTime();
            row.observedAt.getTime = () => {
                clockReads += 1;
                return timestamp;
            };
        }
        const request = UsageAnalyticsQueryRequestSchema.parse({ includeMessageStats: true, includeInsights: false });
        const project = (selected: typeof request, messageCountsBySession?: ReadonlyMap<string, number>) => projectUsageAnalytics(
            { ...snapshot, messageCountsBySession }, selected,
        );

        const messageCounts = new Map([['session-0', 42]]);
        project({ ...request, includeMessageStats: false });
        const baseClockReads = clockReads;
        const statsOnly = project(request, messageCounts);
        expect(statsOnly.messageStats).toEqual({ sessionCount: 20, messageCount: 42 });
        expect(statsOnly.insights).toBeUndefined();
        expect(clockReads - baseClockReads).toBe(baseClockReads);

        const beforeInsights = clockReads;
        const withInsights = project({ ...request, includeInsights: true }, messageCounts);
        expect(withInsights.insights).toMatchObject({ sessionsUsed: 20, messagesUsed: 42 });
        expect(clockReads - beforeInsights).toBe(baseClockReads);
    });

    function readSessionUsageWithPageAndAction(pageReadMs: number, observedAtMs: readonly number[]) {
        const nowMs = 1000;
        const rows = observedAtMs.map((at, index) => ({
            ...row(String(index), index === 0 ? 5 : 12, null),
            observedAt: new Date(at),
            createdAt: new Date(nowMs - 100),
        }));
        const snapshot: UsageAnalyticsSnapshot = { rows, legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const read = (input: Parameters<typeof normalizeUsageQuery>[0], now: number) =>
            projectUsageAnalytics(snapshot, usageQueryToAnalyticsRequest(normalizeUsageQuery(input), now)).totals.tokens.total;
        return {
            page: read({ session: 'session', period: { relative: 'all' } }, pageReadMs),
            action: read({ session: 'session' }, nowMs),
        };
    }

    it('keeps engine/source and price facts without building unrequested model timeline partitions', async () => {
        const rows = Array.from({ length: 64 }, (_, index) => ({
            ...row(String(index), index + 1, null), modelId: `model-${index % 8}`,
            costSource: 'provider_reported', reportedCostUsd: 0.125,
        }));
        const snapshot: UsageAnalyticsSnapshot = { rows, legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const rich = projectUsageAnalytics(snapshot, UsageAnalyticsQueryRequestSchema.parse({ includeModelTimeline: true }));
        const inspector = new InspectorSession();
        inspector.connect();
        try {
            await inspector.post('Profiler.enable');
            await inspector.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
            const engine = projectUsageAnalytics(snapshot, {
                ...UsageAnalyticsQueryRequestSchema.parse({ includeModelTimeline: false }), includeEngineTimeline: true,
            });
            const profile = await inspector.post('Profiler.takePreciseCoverage');
            const builds = (name: string) => profile.result.filter(script => script.url.includes('buildUsagePremiumSections.'))
                .flatMap(script => script.functions).filter(fn => fn.functionName === name)
                .reduce((sum, fn) => sum + fn.ranges[0]!.count, 0);
            expect(builds('buildUsageEngineTimeline')).toBe(0);
            expect(builds('buildUsageModelTimeline')).toBe(0);
            const rawMoneyFolds = profile.result.filter(script => script.url.includes('/usage/usageAggregation.'))
                .flatMap(script => script.functions).filter(fn => fn.functionName === 'aggregateUsageCosts')
                .reduce((sum, fn) => sum + fn.ranges[0]!.count, 0);
            expect(rawMoneyFolds).toBe(0);
            expect(engine.modelTimeline).toBeUndefined();
            expect(rich.modelTimeline?.[0]?.leaders).toHaveLength(8);
            expect(engine.engineTimeline).toEqual(rich.engineTimeline);
            expect(engine.series).toEqual(rich.series);
            expect(engine.totals).toEqual(rich.totals);
            expect(engine.costFacts).toEqual(rich.costFacts);
            expect(engine.coverage).toEqual({ ...rich.coverage, ranked: [] });

            const limitedModels = projectUsageAnalytics(snapshot, UsageAnalyticsQueryRequestSchema.parse({
                includeModelTimeline: true, includeEngineTimeline: false, topLimit: 1,
            }));
            const limitedEngines = projectUsageAnalytics(snapshot, UsageAnalyticsQueryRequestSchema.parse({
                includeEngineTimeline: true, topLimit: 1,
            }));
            expect(limitedModels.engineTimeline).toBeUndefined();
            expect(limitedModels.coverage?.reasons).toContain('ranked_truncation');
            expect(limitedEngines.coverage?.reasons).not.toContain('ranked_truncation');
            expect(limitedEngines.coverage?.sources).toEqual(limitedModels.coverage?.sources);
        } finally {
            await inspector.post('Profiler.stopPreciseCoverage');
            inspector.disconnect();
        }

        const modelDemand = UsageAnalyticsQueryRequestSchema.parse({ includeModelTimeline: true, includeEngineTimeline: false });
        const engineDemand = UsageAnalyticsQueryRequestSchema.parse({ includeEngineTimeline: true });
        const mixed = await projectUsageAnalyticsBatch({ priceCatalog: snapshot.priceCatalog,
            snapshots: new Map([modelDemand, engineDemand].map(query => [getUsageAnalyticsQueryRequestKey(query), snapshot])),
        }, [modelDemand, engineDemand], false, true, undefined, { contributionQueries: [] });
        const [models, engines] = mixed.results.map(result => {
            if ('error' in result) throw new Error(result.error);
            return result.value;
        });
        expect(models?.modelTimeline).toEqual(rich.modelTimeline);
        expect(models?.engineTimeline).toBeUndefined();
        expect(engines?.engineTimeline).toEqual(rich.engineTimeline);
        expect(engines?.modelTimeline).toBeUndefined();
        const timelinePricingKeys = (value: typeof models) => Object.keys(value?.summary?.rankedPricing ?? {})
            .filter(key => /Timeline:/.test(key));
        expect(timelinePricingKeys(models)).toEqual(['modelTimeline:0']);
        expect(timelinePricingKeys(engines)).toEqual(['engineTimeline:0']);
    });

    it('contracts a truncated model timeline using the admitted frontier without revisiting bucket rows', async () => {
        const rows = Array.from({ length: 64 }, (_, index) => ({
            ...row(String(index), index + 1, null), modelId: 'model-' + (index % 8),
            contextUsedTokens: 96, contextWindowTokens: 1024,
        }));
        const snapshot: UsageAnalyticsSnapshot = { rows, legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const query = UsageAnalyticsQueryRequestSchema.parse({ includeModelTimeline: true, topLimit: 1 });
        const inspector = new InspectorSession();
        inspector.connect();
        try {
            await inspector.post('Profiler.enable');
            await inspector.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
            const batch = await projectUsageAnalyticsBatch({ priceCatalog: snapshot.priceCatalog,
                snapshots: new Map([[getUsageAnalyticsQueryRequestKey(query), snapshot]]) },
            [query], true, true, undefined, { contributionQueries: [] });
            const result = batch.results[0]!;
            if ('error' in result) throw new Error(result.error);
            expect(result.value.summary?.rankedPricing?.['modelTimeline:0']?.[0]?.value)
                .toMatchObject({ context: { usedTokens: 96, windowTokens: 1024 } });
            const profile = await inspector.post('Profiler.takePreciseCoverage');
            const rescans = profile.result.filter(script => script.url.includes('/usage/usageLeaderProjection.'))
                .flatMap(script => script.functions).filter(fn => fn.functionName === 'decorateUsageBreakdownList')
                .reduce((sum, fn) => sum + fn.ranges[0]!.count, 0);
            expect(rescans).toBe(0);
        } finally {
            await inspector.post('Profiler.stopPreciseCoverage');
            inspector.disconnect();
        }
    });

    it('reads each scope and coverage dimension once when projecting scope keys', async () => {
        const rows = Array.from({ length: 64 }, (_, index) => ({
            ...row(String(index), index + 1, null), modelId: 'gpt-5', projectKey: 'project',
        }));
        const snapshot: UsageAnalyticsSnapshot = { rows, legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const query = UsageAnalyticsQueryRequestSchema.parse({ includeSeries: false, includeMessageStats: false,
            scopeKeyDimensions: ['machine', 'project', 'agent'] });
        const inspector = new InspectorSession();
        inspector.connect();
        try {
            await inspector.post('Profiler.enable');
            await inspector.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
            const result = projectUsageAnalytics(snapshot, query);
            expect(result.scopeKeys?.map(entry => entry.dimension)).toEqual(['machine', 'project', 'agent']);
            expect(result.coverage?.missingDimensions).toEqual([]);
            const profile = await inspector.post('Profiler.takePreciseCoverage');
            const resolutions = profile.result.filter(script => script.url.includes('/usage/usageCostFacts.'))
                .flatMap(script => script.functions).filter(fn => fn.functionName === 'resolveUsageContributionDimensionKey')
                .reduce((sum, fn) => sum + fn.ranges[0]!.count, 0);
            expect(resolutions).toBe(rows.length * 4);
        } finally {
            await inspector.post('Profiler.stopPreciseCoverage');
            inspector.disconnect();
        }
    });

    it('matches Session Usage to the no-period Usage Read for events before the page read', () => {
        expect(readSessionUsageWithPageAndAction(1000, [100, 900])).toEqual({ page: 17, action: 17 });
    });

    it('includes an event at the Session Usage cutoff on the next admitted read', () => {
        expect(readSessionUsageWithPageAndAction(1000, [100, 1000])).toEqual({ page: 5, action: 17 });
        expect(readSessionUsageWithPageAndAction(1001, [100, 1000])).toEqual({ page: 17, action: 17 });
    });

    it('conserves decimal source facts and selected totals through rich and compact query projection', () => {
        const rows = [0.1, 0.2, 0.3].map((reportedCostUsd, index) => ({
            ...row(String(index), 10, { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } }),
            reportedCostUsd, estimatedCostUsd: null, invoiceCostUsd: null, costSource: 'provider_reported',
        }));
        const snapshot: UsageAnalyticsSnapshot = { rows, legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const query = UsageAnalyticsQueryRequestSchema.parse({ costMode: 'reported', includeSeries: false });
        for (const grouped of [false, true]) {
            const population = projectUsageAnalyticsPopulation(snapshot, query);
            const preparation = prepareUsageAnalyticsProjectionSteps(snapshot, query,
                resolveCapturedUsageModelPriceCatalog(snapshot.priceCatalog), population, undefined, grouped);
            let next = preparation.next();
            while (!next.done) next = preparation.next();
            const result = next.value.value;
            expect(resolveEffectiveUsageCostUsd(result.totals.cost, 'reported')).toBe(0.6);
            expect(result.costFacts?.find(fact => fact.kind === 'reported')?.amountUsd).toBe(0.6);
        }
    });
    // A record that names no model leaves no reported or billed money out; usage that was not read does.
    it.each([true, false])('calls reported and billed money complete when only a model name is missing (history read %s)', async historyComplete => {
        const rows = [null, 'known-model'].map((modelId, index) => ({
            ...row(String(index), 10, { usageAccounting: { path: 'runtime', status: historyComplete ? 'available' : 'partial', historyComplete } }),
            modelId, reportedCostUsd: 1, estimatedCostUsd: null, invoiceCostUsd: 2, costSource: 'provider_reported',
        }));
        const snapshot: UsageAnalyticsSnapshot = { rows, legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs: 200 }, includeSeries: false });
        const compact = (await projectUsageAnalyticsBatch({ priceCatalog: snapshot.priceCatalog,
            snapshots: new Map([[getUsageAnalyticsQueryRequestKey(query), snapshot]]) }, [query], false, true)).results[0]!;
        if (!('value' in compact)) throw new Error('Expected an admitted accounting answer');
        for (const value of [projectUsageAnalytics(snapshot, query), compact.value]) {
            expect(value.coverage).toMatchObject({ status: 'partial', reasons: expect.arrayContaining(['unattributed_model']) });
            for (const [kind, amountUsd] of [['reported', 2], ['invoice', 4]] as const)
                expect(value.costFacts?.find(fact => fact.kind === kind)).toMatchObject({ amountUsd, complete: historyComplete });
        }
        expect(compact.value.summary?.pricing?.totals?.groups.map(group => group.complete)).toEqual([historyComplete, historyComplete]);
    });
    it.each(['auto', 'reported', 'estimated', 'api_equivalent'] as const)(
        'measures an empty accounting population as zero through JSON and page-cost selection in %s mode', costMode => {
            const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs: 200 }, costMode, includeSeries: false });
            const snapshot: UsageAnalyticsSnapshot = { rows: [], legacyReports: [],
                priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
            const empty = projectUsageAnalytics(snapshot, query);
            const transported = UsageAnalyticsQueryResponseSchema.parse(JSON.parse(JSON.stringify(empty)));
            const input = UsageAnalyticsQueryBatchRequestSchema.parse({ queries: [query],
                contributionQueries: [], sessionQueries: [] });
            const delivery = collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery({ v: 1,
                priceCatalog: resolveCapturedUsageModelPriceCatalog(snapshot.priceCatalog), results: [{ query, value: empty }] }, input, false));
            const compact = UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(JSON.stringify(delivery))).results[0];
            if (!compact || !('value' in compact)) throw new Error('Expected compact empty accounting');
            for (const value of [empty, transported, compact.value]) {
                expect(value.totals).toMatchObject({ eventCount: 0,
                    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
                    cost: { reportedUsd: 0, estimatedUsd: 0, invoiceUsd: 0, costSource: 'none' } });
                expect(resolveEffectiveUsageCostUsd(value.totals.cost, costMode)).toBe(0);
                expect(projectUsagePageCost(value, costMode).amountUsd).toBe(0);
                expect(value.coverage).toMatchObject({ status: 'unknown', reasons: [], sources: [], range: { complete: false } });
            }
        },
    );
    it.each([undefined, 120])('marks an earlier period incomplete when its retained checkpoint falls after the range (affected since %s)', retentionAffectedSinceMs => {
        const runtime = { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } };
        const rows: UsageAnalyticsSnapshot['rows'] = [
            { ...row('survivor', 10, runtime), observedAt: new Date(150) },
            { ...row('aged', 50, { accountingSubject: subject, ...(retentionAffectedSinceMs === undefined ? {} : { retentionAffectedSinceMs }),
                usageAccounting: { path: 'native', status: 'available' } }, { source: 'native' }),
                scope: 'retention_boundary', isCumulative: true, observedAt: new Date(220) },
        ];
        const snapshot: UsageAnalyticsSnapshot = { rows, legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const request = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 140, endMs: 200 },
            filters: { sessionIds: ['session'] } });
        expect(projectUsageAnalytics(snapshot, request)).toMatchObject({ totals: { eventCount: 1, tokens: { total: 10 } },
            coverage: { range: { complete: false }, reasons: expect.arrayContaining(['incomplete_history']) } });
    });

    it('preserves nonempty missing measurements, measured zero and witnessed coverage failures', () => {
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs: 200 }, includeSeries: false });
        const snapshot: UsageAnalyticsSnapshot = { rows: [], legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const unmeasured = { ...row('unmeasured', 0,
            { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } }), modelId: 'known-model',
            inputTokens: null, outputTokens: null, reasoningTokens: null, cacheReadTokens: null,
            cacheWriteTokens: null, totalTokens: null, reportedCostUsd: null, estimatedCostUsd: null, invoiceCostUsd: null };
        const unknown = projectUsageAnalytics({ ...snapshot, rows: [unmeasured] }, query);
        expect(unknown.totals).toMatchObject({ eventCount: 1, tokens: { total: null, input: null, output: null },
            cost: { reportedUsd: null, estimatedUsd: null } });
        expect(projectUsagePageCost(unknown, 'auto').amountUsd).toBeNull();

        const measuredZero = { ...row('measured-zero', 0,
            { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } }), modelId: 'known-model' };
        const known = projectUsageAnalytics({ ...snapshot, rows: [measuredZero] }, query);
        expect(known.totals).toMatchObject({ eventCount: 1, tokens: { total: 0 }, cost: { reportedUsd: 0, estimatedUsd: 0 } });
        expect(known.coverage).toMatchObject({ status: 'complete', reasons: [], range: { complete: true } });
        expect(projectUsagePageCost(known, 'auto').amountUsd).toBe(0);
        const mixed = projectUsageAnalytics({ ...snapshot, rows: [unmeasured, measuredZero] }, query);
        expect(mixed.totals).toMatchObject({ eventCount: 2, tokens: { total: 0 }, cost: { reportedUsd: 0 } });

        const partial = projectUsageAnalytics({ ...snapshot, rows: [{ ...measuredZero,
            metadata: { usageAccounting: { path: 'runtime', status: 'partial', historyComplete: false } } }] }, query);
        expect(partial.coverage).toMatchObject({ status: 'partial', reasons: ['incomplete_history'],
            sources: [expect.objectContaining({ eventCount: 1, historyComplete: false })] });
        const unknownSource = projectUsageAnalytics({ ...snapshot, rows: [{ ...measuredZero, metadata: null }] }, query);
        expect(unknownSource.coverage?.reasons).toContain('unknown_source');
        expect(unknownSource.coverage?.sources).toEqual([expect.objectContaining({ eventCount: 1, status: 'unknown' })]);
    });
    it('delivers complete scope identities independently of ranked topLimit without event detail', async () => {
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs: 200 },
            breakdowns: ['project', 'agent', 'machine', 'source'], topLimit: 1, includeSeries: false });
        const rows = [
            { ...row('named', 100, null), projectKey: 'named' },
            { ...row('unnamed-a', 30, null), projectKey: 'unnamed-a' },
            { ...row('unnamed-b', 20, null), projectKey: 'unnamed-b', agentId: 'claude', machineId: 'other-machine' },
            { ...row('no-project', 10, null, { source: 'native' }), sessionId: 'other-session' },
        ];
        const snapshot: UsageAnalyticsSnapshot = { rows, legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const input = UsageAnalyticsQueryBatchRequestSchema.parse({ queries: [query], includeContributions: false,
            contributionQueries: [], sessionQueries: [] });
        const value = projectUsageAnalytics(snapshot, query);
        const delivered = collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery({ v: 1,
            priceCatalog: resolveCapturedUsageModelPriceCatalog(snapshot.priceCatalog), results: [{ query, value }] }, input, false));
        const result = UsageAnalyticsQueryBatchResponseSchema.parse(delivered).results[0];
        if (!result || !('value' in result)) throw new Error('Expected compact accounting');
        const compact = result.value;
        expect(compact.breakdowns?.project).toHaveLength(1);
        expect(compact.contributions).toBeUndefined();
        expect(Object.fromEntries(compact.scopeKeys?.map(({ dimension, keys }) => [dimension, [...keys].sort()]) ?? [])).toEqual({
            project: ['named', 'unknown', 'unnamed-a', 'unnamed-b'],
            agent: ['claude', 'codex'], machine: ['machine', 'other-machine'], source: ['native', 'runtime'],
        });
        expect(compact.scopeKeys?.find(entry => entry.dimension === 'project')).toMatchObject({
            projectMachines: expect.arrayContaining([
                { key: 'named', machineIds: ['machine'] },
                { key: 'unnamed-a', machineIds: ['machine'] },
                { key: 'unnamed-b', machineIds: ['other-machine'] },
            ]),
        });
        const narrow = UsageAnalyticsQueryRequestSchema.parse({ ...query, breakdowns: ['agent'] });
        expect(prepareUsageAnalyticsProjection(snapshot, query, resolveCapturedUsageModelPriceCatalog(snapshot.priceCatalog),
            projectUsageAnalyticsPopulation(snapshot, query)).select(narrow, snapshot).scopeKeys)
            .toEqual([{ dimension: 'agent', keys: expect.arrayContaining(['claude', 'codex']) }]);
        const publicQuery = UsageAnalyticsQueryRequestSchema.parse({ ...query, population: 'public_eligible_personal' });
        expect(projectUsageAnalytics(snapshot, publicQuery).scopeKeys).toBeUndefined();
    });
    it('carries admitted accounting subject identities through folding and coverage without building them again', () => {
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs: 200 } });
        const rows = Array.from({ length: 74_212 }, (_, index) => row(`subject-${index}`, 1,
            { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } },
            { sessionId: `session-${index % 3_623}` }));
        const snapshot: UsageAnalyticsSnapshot = { rows, legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        // Building a Session identity checks its Session id once for the key separator.
        const scan = vi.spyOn(String.prototype, 'indexOf');
        let population: ReturnType<typeof projectUsageAnalyticsPopulation>;
        let subjectIdentities = 0;
        try {
            population = projectUsageAnalyticsPopulation(snapshot, query);
            subjectIdentities = scan.mock.calls.filter(([part], index) => part === '\0'
                && String(scan.mock.contexts[index]).startsWith('session-')).length;
        } finally { scan.mockRestore(); }
        expect(population.totalContributions).toHaveLength(rows.length);
        expect(population.totalContributions.reduce<number | null>((total, row) => addUsageMeasurements(total, row.tokens.total), null)).toBe(rows.length);
        expect(subjectIdentities, 'one subject identity per admitted event, shared by fold and evidence selection').toBe(rows.length);
    });
    it.each(['activity', 'inventory'] as const)('prices compact %s by rendered populations while preserving requested Session membership', async demand => {
        const query = demand === 'inventory' ? usageQueryToAnalyticsRequest(buildUsageScopeInventoryQuery({
            period: { startMs: 0, endMs: 200 }, topLimit: 1,
        }), 200) : UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs: 200 },
            includeActivity: true, activityResolution: 'both', includeSeries: false, includeInsights: false,
            includeLeaders: false, includeMessageStats: false, includeModelTimeline: false, breakdowns: [] });
        const input = UsageAnalyticsQueryBatchRequestSchema.parse({ queries: [query], includeContributions: false,
            contributionQueries: [], sessionQueries: [query] });
        // Retained Account census for the reproduced switch: 74,212 events / 3,623 Sessions.
        const rows = Array.from({ length: 74_212 }, (_, index) => ({ ...row(`compact-${index}`, index + 1,
            { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } },
            { sessionId: `session-${index % 3_623}` }), modelId: 'claude-haiku-4-5' }));
        const priceCatalog = { fetchEnabled: true, stored: JSON.stringify({ ...bundledUsageModelPriceCatalog,
            models: { 'claude-haiku-4-5': bundledUsageModelPriceCatalog.models['claude-haiku-4-5']! } }) };
        const capture = () => {
            const snapshot: UsageAnalyticsSnapshot = { rows, legacyReports: [],
                priceCatalog, messageCountsBySession: undefined };
            return { priceCatalog: snapshot.priceCatalog,
                snapshots: new Map([[getUsageAnalyticsQueryRequestKey(query), snapshot]]) };
        };
        const expected = collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery(
            await projectUsageAnalyticsBatch(capture(), [query], true, true), input, false));
        const inspector = new Session();
        inspector.connect();
        const post = (method: 'Profiler.enable' | 'Profiler.stopPreciseCoverage' | 'Profiler.disable') =>
            new Promise<void>((resolve, reject) => inspector.post(method, error => error ? reject(error) : resolve()));
        let actual: typeof expected;
        let prices = 0;
        let eventCostFacts = 0;
        let eventCostTotals = 0;
        try {
            await post('Profiler.enable');
            await new Promise<void>((resolve, reject) => inspector.post('Profiler.startPreciseCoverage',
                { callCount: true, detailed: true }, error => error ? reject(error) : resolve()));
            actual = collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery(
                await projectUsageAnalyticsBatch(capture(), [query], true, true, undefined, input), input, false));
            const coverage = await new Promise<import('node:inspector').Profiler.TakePreciseCoverageReturnType>((resolve, reject) =>
                inspector.post('Profiler.takePreciseCoverage', (error, result) => error ? reject(error) : resolve(result)));
            prices = coverage.result.filter(script => script.url.includes('usageCostProjection.'))
                .flatMap(script => script.functions).filter(fn => fn.functionName === 'priceUsageObservation')
                .reduce((count, fn) => count + fn.ranges[0]!.count, 0);
            const calls = (file: string, name: string) => coverage.result.filter(script => script.url.includes(file))
                .flatMap(script => script.functions).filter(fn => fn.functionName === name)
                .reduce((count, fn) => count + fn.ranges[0]!.count, 0);
            eventCostFacts = calls('buildUsageResultProjection.', 'costFactsForRow');
            eventCostTotals = calls('usageAggregation.', 'aggregateUsageContributionCosts');
            await post('Profiler.stopPreciseCoverage');
            await post('Profiler.disable');
        } finally { inspector.disconnect(); }
        expect(JSON.parse(JSON.stringify(actual))).toEqual(JSON.parse(JSON.stringify(expected)));
        const result = actual.results[0];
        if (!result || !('value' in result)) throw new Error('Expected compact accounting');
        expect(result.value.sessionIds).toHaveLength(3_623);
        const summary = result.value.summary!;
        const calendar = summary.accountingCalendar?.value;
        const cells = calendar ? [calendar.periodSummary, ...calendar.days, ...calendar.weeks, ...calendar.hours,
            ...calendar.weekdayHourBuckets, ...calendar.hourOfDayBuckets] : [];
        const groupedPriceUnits = summary.pricing!.totals!.groups.length
            * (1 + cells.reduce((count, cell) => count + 1 + cell.agents.length, 0));
        console.log(JSON.stringify({ boundary: 'usage-tariff-evaluations', demand, events: rows.length, prices, groupedPriceUnits }));
        expect(prices, 'precise V8 coverage must witness actual tariff evaluation').toBeGreaterThan(0);
        expect(prices, 'tariff evaluation follows compact rendered populations rather than historical rows').toBeLessThanOrEqual(groupedPriceUnits);
        expect(eventCostFacts, 'compact money facts are produced from delivered pricing groups, without discarded per-event facts').toBe(0);
        expect(eventCostTotals, 'compact totals use the summary money owner, without a discarded event-money fold').toBe(0);
        if (demand === 'inventory') {
            expect(result.value.breakdowns).toBeUndefined();
            expect(result.value.scopeKeys?.map(({ dimension }) => dimension).sort()).toEqual(['agent', 'machine', 'project', 'source']);
        }
    }, 120_000);
    it('shares selected-money work across rich demands that use the same series population', async () => {
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs: 200 },
            includeSeries: true, includeActivity: false, includeInsights: false, includeLeaders: false });
        const breakdown = UsageAnalyticsQueryRequestSchema.parse({ ...query, breakdowns: ['model'] });
        const timeline = UsageAnalyticsQueryRequestSchema.parse({ ...query, includeEngineTimeline: true });
        const queries = [query, breakdown, timeline];
        const priceCatalog = { fetchEnabled: false, stored: null };
        const rows = Array.from({ length: 256 }, (_, index) => ({
            ...row(String(index), 1, index === 0 ? { accountingSubject: subject,
                usageAccounting: { path: 'native', status: 'available' } } : null), modelId: 'claude-haiku-4-5', reportedCostUsd: 0.125,
            costSource: 'provider_reported',
        }));
        // Each coverage fold looks up its one native source once. V8's call counter can report that single fold twice.
        const completeKeys = new Set<string>();
        const coverageFolds = vi.spyOn(completeKeys, 'has');
        const snapshot: UsageAnalyticsSnapshot = { rows, legacyReports: [], priceCatalog, messageCountsBySession: undefined,
            nativeCoverage: { accountId: 'account', completeKeys, partial: [] } };
        const inspector = new InspectorSession();
        inspector.connect();
        try {
            await inspector.post('Profiler.enable');
            await inspector.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
            const projected = await projectUsageAnalyticsBatch({ priceCatalog,
                snapshots: new Map(queries.map(demand => [getUsageAnalyticsQueryRequestKey(demand), snapshot])),
            }, queries, true, true);
            const coverage = await inspector.post('Profiler.takePreciseCoverage');
            const callCount = (name: string, owner = 'usageAggregation') => coverage.result.filter(script => script.url.includes(owner + '.'))
                .flatMap(script => script.functions).filter(fn => fn.functionName === name)
                .reduce((sum, fn) => sum + fn.ranges[0]!.count, 0);
            for (const result of projected.results) {
                if (!('value' in result)) throw new Error('Expected priced usage');
                expect(result.value.totals.cost.reportedUsd).toBe(32);
                expect(result.value.series?.[0]?.cost.reportedUsd).toBe(32);
            }
            expect(callCount('createUsageCostPartitionAccumulator'), 'the selected-money owner actually ran').toBeGreaterThan(0);
            expect({
                populationFolds: coverageFolds.mock.calls.length,
                bucketPartitions: callCount('groupUsageTimelineContributions', 'usageLeaderProjection'),
            }, 'compact series, ranking, and timeline share the admitted population and priced buckets')
                .toEqual({ populationFolds: 1, bucketPartitions: 1 });
            expect(callCount('aggregateUsageContributionCosts'), 'no selected-money fold before pricing replaces that selection').toBe(0);
        } finally {
            await inspector.post('Profiler.stopPreciseCoverage');
            inspector.disconnect();
        }
    });
    it('preserves compact money and series across cost modes and leaves requested detail and ranked candidates priced', async () => {
        const rows = [
            { ...row('known', 31, null), modelId: 'claude-haiku-4-5' },
            { ...row('reported', 17, null), modelId: 'unknown-model', reportedCostUsd: 0.13,
                estimatedCostUsd: 0.17, invoiceCostUsd: 0.2, costSource: 'provider_reported' },
            { ...row('estimated', 7, null), modelId: 'claude-haiku-4-5', currency: 'EUR',
                estimatedCostUsd: 0.3333333333333333, costSource: 'pricing_estimate' },
        ];
        const priceCatalog = { fetchEnabled: true, stored: JSON.stringify({ ...bundledUsageModelPriceCatalog,
            models: { 'claude-haiku-4-5': bundledUsageModelPriceCatalog.models['claude-haiku-4-5']! } }) };
        for (const costMode of ['auto', 'reported', 'estimated', 'api_equivalent'] as const) {
            const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs: 200 },
                costMode, includeActivity: true, includeSeries: true, includeLeaders: false, breakdowns: [] });
            const ranked = { ...query, includeLeaders: true, breakdowns: ['model'] as const };
            for (const variant of ['compact', 'detail', 'ranked', 'inventory'] as const) {
                const inventory = usageQueryToAnalyticsRequest(buildUsageScopeInventoryQuery({
                    period: { startMs: 0, endMs: 200 }, costBasis: costMode, topLimit: 1,
                }), 200);
                const queries = variant === 'ranked' ? [query, { ...ranked, breakdowns: [...ranked.breakdowns] }]
                    : variant === 'inventory' ? [inventory] : [query];
                const input = UsageAnalyticsQueryBatchRequestSchema.parse({ queries,
                    contributionQueries: variant === 'detail' ? [query] : [], sessionQueries: queries });
                const capture = () => ({ priceCatalog, snapshots: new Map(queries.map(demand =>
                    [getUsageAnalyticsQueryRequestKey(demand), { rows, legacyReports: [],
                        priceCatalog, messageCountsBySession: undefined }])) });
                const deliver = (batch: Awaited<ReturnType<typeof projectUsageAnalyticsBatch>>) =>
                    collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery(batch, input, false));
                const control = deliver(await projectUsageAnalyticsBatch(capture(), queries, true, true));
                const actual = deliver(await projectUsageAnalyticsBatch(capture(), queries, true, true, undefined, input));
                expect(JSON.parse(JSON.stringify(actual)), `${costMode} ${variant}`).toEqual(JSON.parse(JSON.stringify(control)));
                if (variant === 'detail') expect(actual.contributionPages?.[0]?.rows.some(row => row.cost.apiEquivalentUsd !== undefined)).toBe(true);
                if (variant === 'inventory') {
                    const result = actual.results[0];
                    if (!result || !('value' in result)) throw new Error('Expected compact inventory');
                    expect(result.value.totals.tokens.total).toBe(55);
                    expect(result.value.breakdowns).toBeUndefined();
                    expect(result.value.scopeKeys?.map(({ dimension }) => dimension).sort()).toEqual(['agent', 'machine', 'project', 'source']);
                }
            }
        }
    });
    it('services an expired host slice during committed metadata normalization', () => {
        const seen = new Set<number>();
        let elapsedMs = 0;
        let sliceStartedAt = 0;
        const rows = Array.from({ length: 128 }, (_, index) => ({ ...row(String(index), 10, null),
            get metadata() {
                if (!seen.has(index)) { seen.add(index); elapsedMs++; }
                return { usageAccounting: { path: 'runtime', historyComplete: true } };
            },
        }));
        const snapshot: UsageAnalyticsSnapshot = { rows, legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const request = UsageAnalyticsQueryRequestSchema.parse({});
        const steps = projectUsageAnalyticsPopulationSteps(snapshot, request, () => elapsedMs - sliceStartedAt >= 20);
        let next = steps.next();
        expect(next.done).toBe(false);
        expect(seen.size, 'committed normalization must service the host before reading all historical metadata').toBe(20);
        let turns = 0;
        while (!next.done) { turns++; sliceStartedAt = elapsedMs; next = steps.next(); }
        expect(turns).toBe(6);
        expect(JSON.stringify(next.value)).toBe(JSON.stringify(projectUsageAnalyticsPopulation(snapshot, request)));
    });
    it('keeps latest ACP context without billing it or overlapping replayed inference usage', () => {
        const inference = (id: string, time: number, total: number, inferenceId: string): CapturedRow => ({
            ...row(id, total, { usageAccounting: { path: 'runtime', inferenceId } }),
            agentId: 'kimi', source: 'acp-usage-update', observedAt: new Date(time), createdAt: new Date(time),
            estimatedCostUsd: total / 1000,
        });
        const context = (id: string, time: number, used: number): CapturedRow => ({
            ...inference(id, time, 0, id), scope: 'session_cumulative', isCumulative: true,
            turnId: null, requestCount: 0, contextUsedTokens: used, contextWindowTokens: 1000,
        });
        const snapshot: UsageAnalyticsSnapshot = {
            rows: [
                inference('first', 100, 100, 'kimi-step:first'),
                context('first-context', 200, 140),
                inference('second', 300, 50, 'kimi-step:second'),
                context('compacted-context', 400, 25),
                inference('replayed-first', 500, 100, 'kimi-step:first'),
            ],
            legacyReports: [], priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined,
        };
        const result = projectUsageAnalytics(snapshot, UsageAnalyticsQueryRequestSchema.parse({
            granularity: 'day', includeSeries: true, breakdowns: ['session'],
        }));
        expect(result.totals.tokens.total).toBe(150);
        expect(result.totals.cost.estimatedUsd).toBeCloseTo(0.15);
        expect(result.totals.context).toEqual({ usedTokens: 25, windowTokens: 1000 });
        expect(result.series?.reduce<number | null>((sum, bucket) => addUsageMeasurements(sum, bucket.tokens.total), null)).toBe(150);
        expect(result.breakdowns?.session?.[0]?.context).toEqual({ usedTokens: 25, windowTokens: 1000 });
        expect(result.coverage?.reasons).not.toContain('ambiguous_overlap');
        expect(result.coverage?.reasons).not.toContain('counter_discontinuity');
    });

    it('counts only selected Sessions when message evidence is present and suppresses public or execution cohorts', () => {
        const request = UsageAnalyticsQueryRequestSchema.parse({ includeMessageStats: true, includeInsights: true });
        const selected = ['selected', 'missing'];
        const captured = new Map([['selected', 3], ['unselected', 17]]);
        expect(selectUsageMessageCounts(request, selected, undefined)).toBeUndefined();
        expect(selectUsageMessageCounts(request, selected, captured)).toEqual({ messageCount: 3 });
        expect(selectUsageMessageCounts(request, ['missing'], captured)).toEqual({ messageCount: 0 });
        expect(selectUsageMessageCounts({ ...request, population: 'public_eligible_personal' }, selected, captured)).toBeUndefined();
        expect(selectUsageMessageCounts({ ...request, filters: { execution: 'happier' } }, selected, captured)).toBeUndefined();
    });
    it('admits historical metadata once before projecting distinct ranges in one accounting open', async () => {
        let metadataReads = 0;
        const rows = Array.from({ length: 128 }, (_, index) => ({
            ...row(`history-${index}`, 10, undefined),
            observedAt: new Date(index), createdAt: new Date(index),
            // Observe captured database bodies; the real metadata parsers and accounting fold run below.
            get metadata() {
                metadataReads++;
                return { accountingSubject: subject,
                    usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } };
            },
        }));
        const queries = [[100, 128], [0, 100]].map(([startMs, endMs]) => UsageAnalyticsQueryRequestSchema.parse({
            dateRange: { startMs, endMs }, includeSeries: false, breakdowns: [],
        }));
        const captured: UsageAnalyticsSnapshot = { rows, legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const batch = await projectUsageAnalyticsBatch({ priceCatalog: captured.priceCatalog,
            snapshots: new Map(queries.map(query => [getUsageAnalyticsQueryRequestKey(query), captured])) }, queries, true);
        expect(batch.results.map(result => 'value' in result ? result.value.totals.tokens.total : null)).toEqual([280, 1000]);
        expect(batch.results.map(result => 'value' in result ? result.value.coverage?.sources[0]?.eventCount : null)).toEqual([128, 100]);
        expect(metadataReads, 'raw historical metadata admission must scale with captured rows, not requested ranges').toBeLessThanOrEqual(2 * rows.length);
    });

    it('releases normalized historical evidence before pricing the shared batch', async () => {
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 100, endMs: 200 },
            includeSeries: false, includeInsights: false, includeActivity: false, includeLeaders: false,
            includeModelTimeline: false, breakdowns: ['machine'] });
        const rows = Array.from({ length: 128 }, (_, index) => ({ ...row(`history-${index}`, 10,
            { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } }),
            observedAt: new Date(index), createdAt: new Date(index) }));
        const snapshot: UsageAnalyticsSnapshot = { rows, legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const timing = new UsageQueryTiming();
        const measure = timing.measure.bind(timing);
        let historicalEvidence: WeakRef<object> | undefined;
        let evidenceReady: (() => void) | undefined;
        const evidencePrepared = new Promise<void>(resolve => { evidenceReady = resolve; });
        timing.measure = (phase, run) => {
            const value = measure(phase, run);
            if (phase === 'fold' && value && typeof value === 'object') {
                const population: unknown = Reflect.get(value, 'value');
                const evidence: unknown = population && typeof population === 'object'
                    ? Reflect.get(population, 'evidenceRows') : undefined;
                if (Array.isArray(evidence)) {
                    historicalEvidence = new WeakRef(evidence);
                    evidenceReady!();
                }
            }
            return value;
        };
        const pending = projectUsageAnalyticsBatch({ priceCatalog: snapshot.priceCatalog,
            snapshots: new Map([[getUsageAnalyticsQueryRequestKey(query), snapshot]]) }, [query], true, true, timing);
        await Promise.race([evidencePrepared, pending]);
        expect(historicalEvidence).toBeDefined();
        await nextTurn();
        const inspector = new Session();
        inspector.connect();
        try {
            await new Promise<void>((resolve, reject) => inspector.post('HeapProfiler.collectGarbage',
                error => error ? reject(error) : resolve()));
        } finally { inspector.disconnect(); }
        const retained = historicalEvidence?.deref() !== undefined;
        const batch = await pending;
        expect(historicalEvidence).toBeDefined();
        expect(retained, 'the live batch cache retains coverage groups rather than normalized historical rows').toBe(false);
        const result = batch.results[0];
        if (!result || !('value' in result)) throw new Error('Expected an admitted accounting answer');
        expect(result.value.totals.tokens.total).toBe(280);
        expect(result.value.coverage?.sources[0]?.eventCount).toBe(128);
    });
    it('admits raw monetary rows independently of the requested rankings', () => {
        const rows = Array.from({ length: 2733 }, (_, index) => ({ ...row(`priced-${index}`, 10,
            { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } },
            { sessionId: `session-${index}` }), modelId: 'claude-haiku-4-5' }));
        const snapshot: UsageAnalyticsSnapshot = { rows, legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs: 200 },
            includeSeries: false, includeLeaders: true, includeModelTimeline: false,
            breakdowns: ['model', 'session', 'machine'], topLimit: 20 });
        const population = projectUsageAnalyticsPopulation(snapshot, query);
        let rawCostReads = 0;
        for (const contribution of population.totalContributions) {
            const cost = contribution.cost;
            Object.defineProperty(contribution, 'cost', { enumerable: true, get() { rawCostReads++; return cost; } });
        }
        const narrow = { ...query, includeSeries: false, includeLeaders: false, includeModelTimeline: false, breakdowns: [] };
        prepareUsageAnalyticsProjection(snapshot, narrow, bundledUsageModelPriceCatalog, population);
        const admittedReads = rawCostReads;
        rawCostReads = 0;
        const value = prepareUsageAnalyticsProjection(snapshot, query, bundledUsageModelPriceCatalog, population).value;
        expect(value.totals.tokens.total).toBe(27330);
        expect(value.totals.cost.apiEquivalentUsd).toBeGreaterThan(0);
        expect(value.breakdowns?.session).toHaveLength(20);
        expect(value.leaders?.models?.[0]?.cost?.apiEquivalentUsd).toBeGreaterThan(0);
        expect(rawCostReads, 'Output families consume priced rows, without repeating raw monetary admission').toBeLessThanOrEqual(admittedReads);
    });
    it('prices only selected contributions once after historical reconciliation', () => {
        const modelId = 'claude-haiku-4-5';
        let tariffReads = 0;
        const catalog = { ...bundledUsageModelPriceCatalog, models: new Proxy(bundledUsageModelPriceCatalog.models, {
            get(target, key, receiver) {
                if (key === modelId) tariffReads++;
                return Reflect.get(target, key, receiver);
            },
        }) };
        const captured = (id: string, at: number) => ({ ...row(id, 10,
            { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } }),
            observedAt: new Date(at), createdAt: new Date(at), modelId });
        const snapshot: UsageAnalyticsSnapshot = { rows: [captured('historical', 50), captured('selected-a', 150), captured('selected-b', 175)],
            legacyReports: [], priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 100, endMs: 200 },
            includeSeries: false, includeInsights: false, includeActivity: false, includeLeaders: false, includeModelTimeline: false,
            breakdowns: [] });
        const population = projectUsageAnalyticsPopulation(snapshot, query);
        expect(population.totalContributions).toHaveLength(2);
        expect(population.evidenceRows).toHaveLength(3);
        expect(tariffReads, 'Historical reconciliation and selection must not price rows').toBe(0);
        const result = projectUsageAnalytics(snapshot, query, catalog, population);
        expect(result.totals.tokens.total).toBe(20);
        expect(result.totals.cost.apiEquivalentUsd).toBeGreaterThan(0);
        expect(tariffReads, 'Price lookup stays bounded by selected contributions').toBeGreaterThan(0);
        expect(tariffReads, 'Price lookup stays bounded by selected contributions').toBeLessThanOrEqual(population.totalContributions.length);
    });

    it.each(['insights', 'activity-insights', 'breakdowns', 'reordered-breakdowns'] as const)('borrows the exact compact %s subset selected by the server without walking accounting populations', async demand => {
        const base = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs: 1000 },
            ...(demand === 'activity-insights' ? { population: 'public_eligible_personal' } : {}),
            includeSeries: false, includeInsights: false, includeActivity: demand === 'insights' || demand === 'activity-insights',
            activityResolution: demand === 'activity-insights' ? 'calendar' : 'both',
            includeModelTimeline: false, includeLeaders: false, includeMessageStats: false,
            breakdowns: demand === 'insights' || demand === 'activity-insights' ? [] : demand === 'breakdowns' ? ['agent'] : ['project', 'machine'] });
        const richer = UsageAnalyticsQueryRequestSchema.parse({ ...base, ...(demand === 'insights' || demand === 'activity-insights'
            ? { includeInsights: true, activityResolution: 'both' } : { breakdowns: ['agent', 'machine', 'project', 'source'] }) });
        const snapshot: UsageAnalyticsSnapshot = { rows: [{ ...row('covered-demand', 0,
            { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } }), modelId: 'known-model',
            reportedCostUsd: 1 }],
            legacyReports: [], priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: new Map([['session', 3]]) };
        const read = async (query: typeof base) => {
            const captured = { ...snapshot, messageCountsBySession: query.includeInsights || query.includeMessageStats
                ? snapshot.messageCountsBySession : undefined };
            const batch = await projectUsageAnalyticsBatch({ priceCatalog: snapshot.priceCatalog,
                snapshots: new Map([[getUsageAnalyticsQueryRequestKey(query), captured]]) }, [query], false, true);
            const result = batch.results[0]!;
            if (!('value' in result)) throw new Error('Expected an admitted accounting answer');
            return result.value;
        };
        const supplied = await read(richer);
        const expected = await read(base);
        let factReads = 0;
        const total = supplied.totals.tokens.total;
        Object.defineProperty(supplied.totals.tokens, 'total', { enumerable: true, get() { factReads++; return total; } });
        const projected = projectUsageAnalyticsResponseDemand(supplied, richer, base);
        expect(factReads, 'A narrower demand selects headers and references, without re-reading accounting facts').toBe(0);
        expect(projected).toBeDefined();
        expect(JSON.parse(JSON.stringify(projected))).toEqual(JSON.parse(JSON.stringify(expected)));
        expect(JSON.stringify(projected)).toBe(JSON.stringify(expected));
        expect(projected?.totals).toBe(supplied.totals);
        if (demand === 'breakdowns') {
            // Scalar and batch responses retain the canonical post-pricing status;
            // selected dimension evidence remains available independently.
            expect(supplied.coverage).toMatchObject({ status: 'complete', reasons: [], missingDimensions: ['project'] });
            expect(projected?.coverage).toMatchObject({ status: 'complete', reasons: [], missingDimensions: [] });
            expect(supplied.totals.cost.estimatedUsd).toBe(0);
            expect(projected?.totals.cost.estimatedUsd).toBe(0);
            expect(supplied.costFacts?.some(fact => fact.kind !== 'unpriced' && fact.complete)).toBe(true);
            expect(projected?.costFacts).toBe(supplied.costFacts);
            expect(projected?.breakdowns?.agent).toBe(supplied.breakdowns?.agent);
            expect(projected?.summary?.rankedPricing?.['breakdowns:agent']).toBe(supplied.summary?.rankedPricing?.['breakdowns:agent']);
            expect(projected?.summary?.rankedPricing?.['breakdowns:project']).toBeUndefined();
        }
    });

    it('declines subset borrowing when a removed truncated ranking cannot reveal the original coverage reason', async () => {
        const richer = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs: 1000 }, includeSeries: false,
            breakdowns: ['agent', 'machine'], topLimit: 1 });
        const snapshot: UsageAnalyticsSnapshot = { rows: [row('one', 10,
            { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } }), { ...row('two', 5,
                { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } }), machineId: 'second-machine' }],
            legacyReports: [], priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const supplied = projectUsageAnalytics(snapshot, richer);
        expect(supplied.coverage?.ranked).toContainEqual(expect.objectContaining({ dimension: 'machine', complete: false }));
        expect(projectUsageAnalyticsResponseDemand(supplied, richer, { ...richer, breakdowns: ['agent'] })).toBeUndefined();
    });

    it('preserves unknown token frontiers without tying them to measured zero', async () => {
        const query = UsageAnalyticsQueryRequestSchema.parse({ includeSeries: false,
            breakdowns: ['model'], topLimit: 1, costMode: 'reported' });
        const unknown = { ...row('unknown-frontier', 0, null), modelId: 'a-unknown',
            inputTokens: null, outputTokens: null, reasoningTokens: null, cacheReadTokens: null,
            cacheWriteTokens: null, totalTokens: null, reportedCostUsd: 1, costSource: 'provider_reported' };
        const zero = { ...row('zero-frontier', 0, null), modelId: 'z-zero',
            reportedCostUsd: 1, costSource: 'provider_reported' };
        for (const rows of [[unknown], [unknown, zero]]) {
            const snapshot: UsageAnalyticsSnapshot = { rows, legacyReports: [],
                priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
            const population = projectUsageAnalyticsPopulation(snapshot, query);
            const select = await projectUsageAnalyticsDemands(snapshot, [query],
                resolveCapturedUsageModelPriceCatalog(snapshot.priceCatalog), population, true);
            const selected = await select(query, snapshot);
            expect(selected.summary?.rankedPricing?.['breakdowns:model']?.map(candidate => candidate.value.key))
                .toEqual([rows.length === 1 ? 'a-unknown' : 'z-zero']);
        }
    });

    it('retains measured token frontier ties when narrowing a shared ranked-price demand', async () => {
        const query = UsageAnalyticsQueryRequestSchema.parse({ includeSeries: false,
            breakdowns: ['model'], topLimit: 1, costMode: 'reported' });
        const snapshot: UsageAnalyticsSnapshot = { rows: [
            { ...row('parts', 100, null), modelId: 'a-parts', totalTokens: null },
            { ...row('mixed-parts', 90, null), modelId: 'b-mixed', totalTokens: null },
            { ...row('mixed-reported', 10, null), modelId: 'b-mixed' },
            { ...row('lower', 50, null), modelId: 'c-lower' },
        ], legacyReports: [], priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const population = projectUsageAnalyticsPopulation(snapshot, query);
        const select = await projectUsageAnalyticsDemands(snapshot, [query, { ...query, topLimit: 3 }],
            resolveCapturedUsageModelPriceCatalog(snapshot.priceCatalog), population, true);
        const selected = await select(query, snapshot);
        expect(selected.summary?.rankedPricing?.['breakdowns:model']?.map(candidate => candidate.value.key))
            .toEqual(['a-parts', 'b-mixed']);
    });

    it('delivers one accounting calendar for mixed Activity and Daily timeline demand', async () => {
        const dateRange = { startMs: 0, endMs: 86_400_000 };
        const daily = UsageAnalyticsQueryRequestSchema.parse({ dateRange, includeSeries: true,
            includeEngineTimeline: true, includeActivity: false });
        const activity = UsageAnalyticsQueryRequestSchema.parse({ dateRange, includeSeries: false,
            includeActivity: true, activityResolution: 'both' });
        const snapshot: UsageAnalyticsSnapshot = {
            rows: [row('mixed-demand', 17, { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } })],
            legacyReports: [], priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined,
        };
        const queries = [daily, activity];
        const input = UsageAnalyticsQueryBatchRequestSchema.parse({ queries, includeContributions: false,
            contributionQueries: [], sessionQueries: [] });
        const batch = await projectUsageAnalyticsBatch({ priceCatalog: snapshot.priceCatalog,
            snapshots: new Map(queries.map(query => [getUsageAnalyticsQueryRequestKey(query), snapshot])),
        }, queries, false, true, undefined, input);
        const wire = UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(JSON.stringify(
            collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery(batch, input, false)))));
        const results = wire.results.map(result => {
            if ('error' in result) throw new Error(result.error);
            return result.value;
        });
        const dailyRaw = projectUsageAnalytics(snapshot, daily);
        expect(results[0]?.series?.[0]?.tokens.total).toBe(17);
        expect(results[0]?.engineTimeline?.[0]?.leaders[0]?.tokens?.total).toBe(17);
        expect(results[1]?.activity?.calendarDays?.[0]?.eventCount).toBe(1);
        const activityCalendar = results[1]?.summary?.accountingCalendar;
        expect(activityCalendar?.value.days).not.toHaveLength(0);
        const copies = results.flatMap(result => result.summary?.accountingCalendar ? [result.summary.accountingCalendar] : []);
        const bytes = Buffer.byteLength(JSON.stringify(activityCalendar ?? null));
        expect({ copies: copies.length, bytes: copies.reduce((sum, value) => sum + Buffer.byteLength(JSON.stringify(value)), 0) })
            .toEqual({ copies: 1, bytes });
        expect(projectUsageAnalyticsSummary(dailyRaw, daily).summary?.accountingCalendar).toBeUndefined();
    });

    it('services native I/O during lazy Summary selection', async () => {
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs: 1000 },
            includeSeries: true, includeActivity: true, includeLeaders: true, includeModelTimeline: true, breakdowns: ['agent', 'machine'] });
        const snapshot: UsageAnalyticsSnapshot = { rows: [row('summary-fairness', 10,
            { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } })],
            legacyReports: [], priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const catalog = resolveCapturedUsageModelPriceCatalog(snapshot.priceCatalog);
        const population = projectUsageAnalyticsPopulation(snapshot, query);
        const select = await projectUsageAnalyticsDemands(snapshot, [query], catalog, population, true);
        let ioSettled = false;
        let pendingIo: Promise<void> | undefined;
        const observedTurns: boolean[] = [];
        for (const contribution of population.totalContributions) {
            const tokens = contribution.tokens;
            const total = tokens.total;
            Object.defineProperty(tokens, 'total', { enumerable: true, get: () => {
                observedTurns.push(ioSettled);
                pendingIo ??= new Promise<void>(resolve => setImmediate(() => { ioSettled = true; resolve(); }));
                return total;
            } });
        }
        try {
            const selected = await select(query, snapshot);
            expect(observedTurns, 'I/O scheduled inside Summary must settle before later Summary populations are projected').toContain(true);
            expect(observedTurns).toContain(false);
            expect(selected).toMatchObject({ totals: { tokens: { total: 10 } }, summary: { v: 1,
                pricing: { totals: { groups: [{ tokens: { total: 10 } }] } } } });
            expect(selected.summary?.accountingCalendar).toBeDefined();
        } finally { await pendingIo; }
    });

    it('services native I/O during one admitted output preparation', async () => {
        const query = UsageAnalyticsQueryRequestSchema.parse({ includeSeries: true, breakdowns: ['agent', 'machine'] });
        const snapshot: UsageAnalyticsSnapshot = { rows: [row('preparation-fairness', 10,
            { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } })],
            legacyReports: [], priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const catalog = resolveCapturedUsageModelPriceCatalog(snapshot.priceCatalog);
        const population = projectUsageAnalyticsPopulation(snapshot, query);
        let ioSettled = false;
        let pendingIo: Promise<void> | undefined;
        const observedTurns: boolean[] = [];
        for (const contribution of population.totalContributions) {
            const tokens = contribution.tokens;
            const total = tokens.total;
            Object.defineProperty(tokens, 'total', { enumerable: true, get: () => {
                observedTurns.push(ioSettled);
                pendingIo ??= new Promise<void>(resolve => setImmediate(() => { ioSettled = true; resolve(); }));
                return total;
            } });
        }
        try {
            const select = await projectUsageAnalyticsDemands(snapshot, [query], catalog, population, false);
            expect(observedTurns, 'I/O scheduled by an early preparation unit must settle before later units read the same population').toContain(true);
            expect(observedTurns).toContain(false);
            expect(await select(query, snapshot)).toMatchObject({ totals: { tokens: { total: 10 } },
                breakdowns: { agent: [{ key: 'codex' }], machine: [{ key: 'machine' }] }, series: [{ tokens: { total: 10 } }] });
        } finally { await pendingIo; }
    });

    it('services native I/O when committed population folding exhausts its elapsed slice', async () => {
        let ioSettled = false;
        let folding = false;
        let elapsedMs = 0;
        let pendingIo: Promise<void> | undefined;
        const observedTurns: boolean[] = [];
        const observedSubjects = new Map<string, boolean[]>();
        class ObservedInstant extends Date {
            constructor(readonly subjectId: string) { super(100); }
            override getTime() {
                if (folding) {
                    elapsedMs += 21;
                    observedTurns.push(ioSettled);
                    const turns = observedSubjects.get(this.subjectId) ?? [];
                    turns.push(ioSettled);
                    observedSubjects.set(this.subjectId, turns);
                    pendingIo ??= new Promise<void>(resolve => setImmediate(() => { ioSettled = true; resolve(); }));
                }
                return super.getTime();
            }
        }
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs: 1000 }, includeSeries: false });
        const snapshot: UsageAnalyticsSnapshot = { rows: ['first', 'second', 'third'].map(id => ({ ...row(id, 10,
            { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } }, { sessionId: id }),
            observedAt: new ObservedInstant(id) })), legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const expected = projectUsageAnalytics(snapshot, query);
        const timing = new UsageQueryTiming();
        const measure = timing.measure.bind(timing);
        timing.measure = (phase, run) => measure(phase, () => {
            folding = phase === 'fold';
            try { return run(); } finally { folding = false; }
        });
        // The monotonic host clock is a system boundary; internal folding stays real.
        const clock = vi.spyOn(performance, 'now').mockImplementation(() => elapsedMs);
        try {
            const batch = await projectUsageAnalyticsBatch({ priceCatalog: snapshot.priceCatalog,
                snapshots: new Map([[getUsageAnalyticsQueryRequestKey(query), snapshot]]) }, [query], true, false, timing);
            expect(observedTurns, 'expired fold slices must service native callbacks before continuing committed projection').toContain(true);
            expect(observedTurns).toContain(false);
            expect(observedSubjects.get('second')).toContain(true);
            expect(observedSubjects.get('third')).toContain(true);
            const result = batch.results[0];
            if (!result || !('value' in result)) throw new Error('Expected an admitted accounting answer');
            expect(result.value).toEqual((({ priceCatalog: _catalog, ...value }) => value)(expected));
        } finally { clock.mockRestore(); await pendingIo; }
    });

    it('lets pending I/O settle between population admission and output projection', async () => {
        let ioSettled = false;
        const observedTurns: boolean[] = [];
        class ObservedInstant extends Date {
            override getTime() { observedTurns.push(ioSettled); return super.getTime(); }
        }
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs: 1000 }, includeSeries: true });
        const snapshot: UsageAnalyticsSnapshot = { rows: [{ ...row('fairness', 10,
            { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } }), observedAt: new ObservedInstant(100) }],
            legacyReports: [], priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const pendingIo = new Promise<void>(resolve => setImmediate(() => { ioSettled = true; resolve(); }));
        try {
            const batch = await projectUsageAnalyticsBatch({ priceCatalog: snapshot.priceCatalog,
                snapshots: new Map([[getUsageAnalyticsQueryRequestKey(query), snapshot]]) }, [query], true, true);
            expect(observedTurns, 'CPU phases must not starve pending transaction/socket callbacks until the whole batch finishes').toContain(true);
            expect(observedTurns).toContain(false);
            expect(batch.results[0]).toMatchObject({ value: { totals: { tokens: { total: 10 } }, summary: { v: 1 } } });
        } finally { await pendingIo; }
    });

    it('admits captured metadata once across eight output demands while keeping changed populations independent', async () => {
        let metadataReads = 0;
        const rows = Array.from({ length: 2733 }, (_, index) => {
            const captured = row(`batch-${index}`, 10,
                { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } },
                { sessionId: `session-${index}` });
            const metadata = captured.metadata;
            Object.defineProperty(captured, 'metadata', { enumerable: true, get: () => { metadataReads++; return metadata; } });
            return captured;
        });
        const snapshot: UsageAnalyticsSnapshot = { rows, legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: new Map([['session-0', 3]]) };
        const base = { dateRange: { startMs: 0, endMs: 1000 }, includeSeries: false };
        const queries = [{ ...base }, { ...base, includeSeries: true }, { ...base, includeInsights: true },
            { ...base, includeActivity: true }, { ...base, includeLeaders: true }, { ...base, includeModelTimeline: true },
            { ...base, breakdowns: ['agent'] }, { ...base, breakdowns: ['machine'] }].map(query => UsageAnalyticsQueryRequestSchema.parse(query));
        const capture = (selected: typeof queries) => ({ priceCatalog: snapshot.priceCatalog,
            snapshots: new Map(selected.map(query => [getUsageAnalyticsQueryRequestKey(query), snapshot])) });
        await projectUsageAnalyticsBatch(capture([queries[0]!]), [queries[0]!], true);
        const single = metadataReads;
        console.info('[usage-metadata-reads]', JSON.stringify({ rows: rows.length, reads: single }));
        expect(single, 'the batch reads captured metadata once per event before sharing it with readers').toBe(rows.length);
        metadataReads = 0;
        const sharedCapture = capture(queries);
        const batch = await projectUsageAnalyticsBatch(sharedCapture, queries, true);
        expect(metadataReads, 'output flags must not normalize/reconcile the same captured rows again').toBe(single);
        for (let index = 0; index < queries.length; index++) {
            const result = batch.results[index]!;
            expect('value' in result).toBe(true);
            if ('value' in result) {
                const { priceCatalog: _catalog, ...expected } = projectUsageAnalytics(snapshot, queries[index]!);
                expect(JSON.parse(JSON.stringify(result.value))).toEqual(JSON.parse(JSON.stringify(expected)));
            }
        }
        const changed = UsageAnalyticsQueryRequestSchema.parse({ ...base, filters: { agentIds: ['absent-agent'] } });
        const selected = [queries[0]!, changed, queries[1]!];
        const capturedControl = capture(selected);
        const timing = new UsageQueryTiming();
        const measure = timing.measure.bind(timing);
        const retainedSnapshotsAtPrice: number[] = [];
        timing.measure = (phase, run) => {
            if (phase === 'price') retainedSnapshotsAtPrice.push(capturedControl.snapshots.size);
            return measure(phase, run);
        };
        metadataReads = 0;
        const control = await projectUsageAnalyticsBatch(capturedControl, selected, true, false, timing);
        expect(metadataReads, 'distinct population folds consume the same admitted metadata within this batch').toBe(single);
        expect(control.results.map(result => 'value' in result ? result.value.totals.tokens.total : null)).toEqual([27330, 0, 27330]);
        // A pricing phase can resume more than once when its elapsed slice expires.
        const retainedTransitions = retainedSnapshotsAtPrice.filter((count, index, counts) => index === 0 || count !== counts[index - 1]);
        expect(retainedTransitions, 'pricing retains raw capture only for populations that have not folded yet').toEqual([1, 0]);
        expect(sharedCapture.snapshots.size, 'completed batch demands release their raw captured inputs').toBe(0);
        expect(capturedControl.snapshots.size).toBe(0);
    });

    it('orders shared Accounting evidence once per captured historical scope in a batch', async () => {
        const rows = Array.from({ length: 2733 }, (_, index) => ({
            ...row(`batch-order-${index}`, 10, { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } },
                { sessionId: `subject-${index % 43}` }),
            observedAt: new Date(100 + index), createdAt: new Date(100 + index),
        })).reverse();
        const snapshot: UsageAnalyticsSnapshot = { rows, rawEvidenceRows: rows, legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const range = { startMs: 0, endMs: 4000 };
        const base = { dateRange: range, includeSeries: false, includeMessageStats: false };
        const queries = [base, { ...base, includeLeaders: true },
            { ...base, dateRange: { ...range, startMs: 1000 } },
            { ...base, costMode: 'estimated' },
            { ...base, dateRange: { ...range, endMs: 1466 } }].map(query => UsageAnalyticsQueryRequestSchema.parse(query));
        const timing = new UsageQueryTiming();
        const sort = vi.spyOn(Array.prototype, 'sort');
        let orderPasses = 0;
        let orderedEvidence = 0;
        let batch: Awaited<ReturnType<typeof projectUsageAnalyticsBatch>>;
        const startedAt = performance.now();
        let batchMs: number;
        try {
            batch = await projectUsageAnalyticsBatch({ priceCatalog: snapshot.priceCatalog,
                snapshots: new Map(queries.map(query => [getUsageAnalyticsQueryRequestKey(query), { ...snapshot }])) },
            queries, false, false, timing);
            batchMs = performance.now() - startedAt;
            for (const values of sort.mock.contexts) {
                if (!Array.isArray(values)) continue;
                // The replay order sorts one { row, obs, crt } entry per observation.
                const first: unknown = values[0];
                if (first && typeof first === 'object' && 'obs' in first && 'row' in first
                    && String((first.row as { id?: unknown }).id).startsWith('batch-order-')) {
                    orderPasses++;
                    orderedEvidence += values.length;
                }
            }
        } finally { sort.mockRestore(); }

        const bytes = (value: { totals: unknown; coverage?: unknown }) => JSON.stringify([value.totals, value.coverage]);
        const actual = batch.results.map(result => {
            if (!('value' in result)) throw new Error('Expected an admitted Accounting result');
            return bytes(result.value);
        });
        expect(actual).toEqual(queries.map(query => bytes(projectUsageAnalytics(snapshot, query))));
        console.info('[usage-batch-replay-cost]', JSON.stringify({ demands: queries.length, populations: 4,
            orderPasses, orderedEvidence, foldMs: Number(timing.durations.fold.toFixed(3)), batchMs: Number(batchMs.toFixed(3)),
            totalsAndCoverageSha256: createHash('sha256').update(JSON.stringify(actual)).digest('hex') }));
        expect({ orderPasses, orderedEvidence }, 'four distinct populations use two historical prefixes in one batch')
            .toEqual({ orderPasses: 2, orderedEvidence: rows.length + 1366 });
    });

    it.each(['rich', 'compact'] as const)(
        'delivers each %s demand in a shared Accounting batch exactly as it would alone', async delivery => {
            const day = 86_400_000;
            const since = Date.UTC(2026, 0, 1);
            const rows = [0, 1, 2, 3, 4, 5].map(index => {
                const instant = new Date(since + Math.floor(index / 2) * day + 100 + index);
                return {
                    ...row(`wire-${index}`, 10 + index, { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } },
                        { sessionId: `subject-${index % 2}` }),
                    modelId: index % 2 ? 'claude-haiku-4-5' : 'gpt-5',
                    machineId: `machine-${index % 2}`, observedAt: instant, createdAt: instant,
                    estimatedCostUsd: (index + 1) / 100,
                    ...(index % 2 === 0 ? { scope: 'session_cumulative' as const, isCumulative: true, turnId: null } : {}),
                };
            }).reverse();
            const snapshot: UsageAnalyticsSnapshot = { rows, rawEvidenceRows: rows, legacyReports: [],
                priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
            const base = { dateRange: { startMs: since, endMs: since + 3 * day }, granularity: 'day',
                includeSeries: true, includeLeaders: true, includeMessageStats: false, breakdowns: ['session', 'machine'] };
            const demands = [base,
                { ...base, dateRange: { ...base.dateRange, startMs: since + day } },
                { ...base, filters: { modelIds: ['gpt-5'] }, includeLeaders: false, includeSeries: false },
                { ...base, dateRange: { ...base.dateRange, endMs: since + 2 * day }, costMode: 'estimated' }];
            const deliver = async (selected: typeof demands) => {
                const input = UsageAnalyticsQueryBatchRequestSchema.parse({ queries: selected,
                    contributionQueries: delivery === 'compact' ? [selected[0]] : undefined });
                const batch = await projectUsageAnalyticsBatch({ priceCatalog: snapshot.priceCatalog,
                    snapshots: new Map(input.queries.map(query => [getUsageAnalyticsQueryRequestKey(query), { ...snapshot }])) },
                    input.queries, delivery === 'compact', delivery === 'compact', undefined, input);
                return collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery(batch, input, false));
            };
            const shared = await deliver(demands);
            const values = shared.results.map(result => {
                if (!('value' in result)) throw new Error('Expected Accounting result');
                return result.value;
            });
            // Counted by hand from the rows: one running total (10, 12, 14) and three single turns (11, 13, 15).
            expect(values.map(value => [value.totals.tokens.total, value.totals.cost.estimatedUsd]))
                .toEqual([[53, 0.17], [32, 0.14], [14, 0.05], [36, 0.09]]);
            expect(values[0]!.series?.map(bucket => [bucket.tokens.total, bucket.cost.estimatedUsd]))
                .toEqual([[21, 0.03], [15, 0.06], [17, 0.08]]);
            expect(values[0]!.leaders?.models?.length).toBeGreaterThan(0);
            if (delivery === 'compact') expect(shared.contributionPages?.[0]?.rows.length).toBeGreaterThan(0);
            for (const [index, demand] of demands.entries()) {
                const alone = await deliver([demand]);
                expect(JSON.stringify(shared.results[index]), `demand ${index}`).toBe(JSON.stringify(alone.results[0]));
                if (index === 0) expect(JSON.stringify(shared.contributionPages)).toBe(JSON.stringify(alone.contributionPages));
            }
        });

    it('groups admitted coverage without encoding each row or compacting money twice', async () => {
        const day = 86_400_000;
        const endMs = 120 * day;
        const historyCount = 106_868;
        const windowCount = 1_000;
        const accountingEvidence = { accounting: { path: 'runtime', status: 'available', historyComplete: true }, subject: null } as const;
        const history = Array.from({ length: historyCount }, (_, index) => {
            const observedAt = new Date(index < windowCount ? endMs - (index % 30 + 1) * day : index % 90 * day);
            return { ...row(`coverage-${index}`, 1, undefined, { sessionId: `subject-${index % 3_044}` }),
                observedAt, createdAt: observedAt, modelId: index % 2 ? 'claude-haiku-4-5' : 'gpt-5', source: 'runtime',
                machineId: `coverage-machine-${index % 74}`, accountingEvidence };
        });
        const snapshot: UsageAnalyticsSnapshot = { rows: history.slice(0, windowCount), rawEvidenceRows: history,
            legacyReports: [], priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const admittedSessions = new Set(snapshot.rows.map(row => row.sessionId));
        const admittedCount = history.filter(row => admittedSessions.has(row.sessionId)).length;
        const base = { dateRange: { startMs: endMs - 30 * day, endMs }, granularity: 'day', includeSeries: false,
            includeMessageStats: false, topLimit: 10 };
        const overview = [base, { ...base, includeSeries: true }, { ...base, includeActivity: true },
            { ...base, breakdowns: ['machine', 'project', 'agent', 'source'] }];
        const costs = [base, { ...base, includeSeries: true }, { ...base, includeModelTimeline: true },
            { ...base, includeLeaders: true }, { ...base, breakdowns: ['model', 'agent', 'machine'] }];
        const run = async (demands: unknown[], retainForDelivery: boolean, timing?: UsageQueryTiming) => {
            const input = UsageAnalyticsQueryBatchRequestSchema.parse({ queries: demands, contributionQueries: [], sessionQueries: [] });
            const response = await projectUsageAnalyticsBatch({ priceCatalog: snapshot.priceCatalog,
                snapshots: new Map(input.queries.map(query => [getUsageAnalyticsQueryRequestKey(query), { ...snapshot }])) },
                input.queries, retainForDelivery, true, timing, input);
            expect(response.results.every(result => 'value' in result)).toBe(true);
            expect(response.results[0]).toMatchObject({ value: { totals: { tokens: { total: windowCount } } } });
            for (const result of response.results) {
                if (!('value' in result)) throw new Error('Expected admitted Accounting coverage');
                expect(result.value.coverage?.sources.reduce((count, source) => count + source.eventCount, 0)).toBe(admittedCount);
            }
            return collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery(response, input, false));
        };
        const fixtures = [['overview', overview], ['costs', costs]] as const;
        const inspector = new InspectorSession();
        inspector.connect();
        const compactPasses: Array<{ name: string; actual: number; expected: number }> = [];
        try {
            await inspector.post('Profiler.enable');
            await inspector.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
            for (const [name, demands] of fixtures) {
                const timing = new UsageQueryTiming();
                const response = await run(demands, true, timing);
                const digest = createHash('sha256').update(JSON.stringify(response)).digest('hex');
                const coverage = await inspector.post('Profiler.takePreciseCoverage');
                const calls = (file: string, operation: string) => coverage.result.filter(script => script.url.includes(file))
                    .flatMap(script => script.functions).filter(fn => fn.functionName === operation)
                    .reduce((count, fn) => count + fn.ranges[0]!.count, 0);
                const passes = calls('usageSummary.', 'projectSummaryFacts');
                const eventPrices = calls('usageCostProjection.', 'priceUsageObservation');
                compactPasses.push({ name, actual: passes, expected: demands.length });
                console.info('[usage-coverage-batch]', JSON.stringify({ name, historyCount, windowCount, digest,
                    passes, eventPrices, ...timing.durations }));
                expect(eventPrices, `${name} must price fewer operands without changing the delivered calendar`).toBeLessThan(windowCount);
            }
            await inspector.post('Profiler.stopPreciseCoverage');
            await inspector.post('Profiler.disable');
        } finally { inspector.disconnect(); }
        for (const [, demands] of fixtures) await run(demands, false);

        const stringify = vi.spyOn(JSON, 'stringify');
        let coordinates: number;
        try {
            const evidence = projectUsageCoverageEvidence(history);
            expect(evidence.sources).toHaveLength(74);
            expect(evidence.sources.reduce((count, source) => count + source.eventCount, 0)).toBe(historyCount);
            coordinates = stringify.mock.calls.filter(([value]) => Array.isArray(value) && value.length === 4
                && typeof value[3] === 'string' && value[3].startsWith('coverage-machine-')).length;
        } finally { stringify.mockRestore(); }
        expect(coordinates, 'coverage must group admitted rows without JSON-encoding each source coordinate').toBe(0);
        for (const { name, actual, expected } of compactPasses) {
            expect(actual, name + ' must compact money fields once per delivered slice').toBe(expected);
        }
    });

    it('projects admitted rows once for the union of eight output demands before selecting each result', async () => {
        let observedReads = 0;
        class CapturedInstant extends Date {
            override getTime() { observedReads++; return super.getTime(); }
        }
        const rows = Array.from({ length: 128 }, (_, index) => ({ ...row(`demand-${index}`, index % 4 + 1,
            { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } },
            { sessionId: `session-${index}` }), modelId: `model-${index % 8}`,
            observedAt: new CapturedInstant(100 + index % 2 * 86_400_000) }));
        const snapshot: UsageAnalyticsSnapshot = { rows, legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: new Map([['session-0', 3]]) };
        const base = { dateRange: { startMs: 0, endMs: 172_800_000 }, includeSeries: false, topLimit: 2 };
        const queries = [{ ...base }, { ...base, includeSeries: true }, { ...base, includeInsights: true },
            { ...base, includeActivity: true }, { ...base, includeLeaders: true, topLimit: 1 }, { ...base, includeModelTimeline: true, topLimit: 3 },
            { ...base, breakdowns: ['session'], topLimit: 40 }, { ...base, breakdowns: ['machine'] }].map(query => UsageAnalyticsQueryRequestSchema.parse(query));
        const union = UsageAnalyticsQueryRequestSchema.parse({ ...base, includeSeries: true, includeInsights: true,
            includeActivity: true, includeLeaders: true, includeModelTimeline: true, topLimit: 40, breakdowns: ['session', 'machine'] });
        const capture = (selected: typeof queries) => ({ priceCatalog: snapshot.priceCatalog,
            snapshots: new Map(selected.map(query => [getUsageAnalyticsQueryRequestKey(query), snapshot])) });
        await projectUsageAnalyticsBatch(capture([union]), [union], true, true);
        const unionReads = observedReads;
        observedReads = 0;
        const batch = await projectUsageAnalyticsBatch(capture(queries), queries, true, true);
        expect(observedReads, 'rows belong to one demand union, not each output slice').toBeLessThanOrEqual(unionReads);
        let compactRowReads = 0;
        const observedTokens = new Set<object>();
        for (const result of batch.results) if ('value' in result) for (const contribution of result.value.contributions ?? []) {
            const tokens = contribution.tokens;
            if (observedTokens.has(tokens)) continue;
            observedTokens.add(tokens);
            const total = tokens.total;
            Object.defineProperty(tokens, 'total', { enumerable: true, get: () => { compactRowReads++; return total; } });
        }
        const input = UsageAnalyticsQueryBatchRequestSchema.parse({ queries, contributionQueries: [] });
        const compact = collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery(batch, input, false));
        expect(compactRowReads, 'delivery must select prepared grouped facts without rebuilding row populations').toBe(0);
        for (let index = 0; index < queries.length; index++) {
            const result = batch.results[index]!;
            if (!('value' in result)) throw new Error('Expected admitted accounting');
            const { priceCatalog: _catalog, ...expected } = projectUsageAnalytics(snapshot, queries[index]!);
            const { summary: _prepared, ...rich } = result.value;
            expect(JSON.parse(JSON.stringify(rich))).toEqual(JSON.parse(JSON.stringify(expected)));
            const scalar = collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery({ v: 1,
                priceCatalog: batch.priceCatalog, results: [{ query: queries[index]!, value: expected }] }, input, false));
            expect(JSON.parse(JSON.stringify(compact.results[index]))).toEqual(JSON.parse(JSON.stringify(scalar.results[0])));
        }
    });

    it.each([false, true])('preserves readable totals and admitted detail across optional calendar failure (prepared Summary %s)', async prepareSummary => {
        // The ingest contract admits nonnegative integer timestamps without a
        // tighter cap. This valid Date overflows only after the calendar offset.
        const captured = { ...row('calendar-edge', 10, { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } }),
            observedAt: new Date(8_640_000_000_000_000) };
        const snapshot: UsageAnalyticsSnapshot = { rows: [captured], legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const queries = [false, true].map(includeActivity => UsageAnalyticsQueryRequestSchema.parse({
            includeSeries: false, includeActivity, timeZoneOffsetMinutes: 60 }));
        expect(projectUsageAnalytics(snapshot, queries[0]!).totals.tokens.total).toBe(10);
        expect(() => projectUsageAnalytics(snapshot, queries[1]!)).toThrow();
        const batch = await projectUsageAnalyticsBatch({ priceCatalog: snapshot.priceCatalog,
            snapshots: new Map(queries.map(query => [getUsageAnalyticsQueryRequestKey(query), snapshot])) }, queries, true, prepareSummary);
        expect(batch.results[0]).toMatchObject({ value: { totals: { tokens: { total: 10 } },
            contributions: [{ id: 'calendar-edge' }] } });
        expect(batch.results[1]).toMatchObject({ error: 'usage_query_failed' });
    });

    it('isolates an optional compact calendar failure after lazy Summary preparation', async () => {
        const snapshot: UsageAnalyticsSnapshot = { rows: [], legacyReports: [],
            priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined };
        const queries = [false, true].map(includeActivity => UsageAnalyticsQueryRequestSchema.parse({
            dateRange: { startMs: 2, endMs: 1 }, includeSeries: false, includeActivity }));
        const captured = { priceCatalog: snapshot.priceCatalog,
            snapshots: new Map(queries.map(query => [getUsageAnalyticsQueryRequestKey(query), snapshot])) };
        const batch = await projectUsageAnalyticsBatch(captured, queries, true, true);
        expect(batch.results[0]).toMatchObject({ value: { totals: { tokens: { total: 0 } }, summary: { v: 1 } } });
        expect(batch.results[1]).toMatchObject({ error: 'usage_query_failed' });
    });

    it('delivers private membership once per Session/turn, not once per accounting event', () => {
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs: 1000 }, includeSeries: false });
        const input = UsageAnalyticsQueryBatchRequestSchema.parse({ queries: [query], contributionQueries: [], sessionQueries: [query] });
        const deliver = (events: number) => {
            const rows = Array.from({ length: events }, (_, index) => ({ ...row(`private-event-${index}`, 10,
                { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } },
                { sessionId: `session-${index % 2733}` }), turnId: `turn-${index % 2733}` }));
            const rich = projectUsageAnalytics({ rows, legacyReports: [],
                priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined }, query);
            const { priceCatalog, ...value } = rich;
            const response = collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery({ v: 1,
                ...(priceCatalog ? { priceCatalog } : {}), results: [{ query, value }] }, input, false));
            const result = response.results[0]!;
            if (!('value' in result)) throw new Error('Expected admitted accounting');
            // Membership is a set. Captured event order may change which
            // Session/turn is witnessed first without changing its facts.
            result.value.sessionIds?.sort();
            result.value.sessionMembership?.turns.sort((left, right) =>
                left.sessionId.localeCompare(right.sessionId) || left.turnId.localeCompare(right.turnId));
            return { response, value: result.value };
        };
        const small = deliver(2733);
        const large = deliver(32_975);
        expect(large.value.sessionMembership?.turns).toHaveLength(2733);
        expect(large.value.sessionMembership).toEqual(small.value.sessionMembership);
        expect(large.value.sessionIds).toHaveLength(2733);
        expect(large.value.contributions).toBeUndefined();
        const serialized = JSON.stringify(large.response);
        expect(serialized).not.toContain('private-event-');
        expect(shape(large.response)).toEqual(shape(small.response));
        console.info('[usage-private-membership-bytes]', JSON.stringify({ events: 32975, sessions: 2733,
            turns: large.value.sessionMembership?.turns.length, bytes: Buffer.byteLength(serialized),
            smallBytes: Buffer.byteLength(JSON.stringify(small.response)) }));
    });

    it('delivers the same rendered slice shape for 32,975 events across 2,733 Sessions without serializing their identities', () => {
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs: 1000 },
            includeSeries: true, breakdowns: ['agent'], topLimit: 2 });
        const input = UsageAnalyticsQueryBatchRequestSchema.parse({ queries: [query], contributionQueries: [] });
        const deliver = (count: number) => {
            const rows = Array.from({ length: count }, (_, index) => row(`private-event-${index}`, 10,
                { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } },
                { sessionId: `private-session-${index % 2733}` }));
            const rich = projectUsageAnalytics({ rows, legacyReports: [],
                priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined }, query);
            const { priceCatalog, ...value } = rich;
            const result = collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery({ v: 1,
                ...(priceCatalog ? { priceCatalog } : {}), results: [{ query, value }] }, input, false));
            return { rich, result: UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(JSON.stringify(result))) };
        };
        const small = deliver(1);
        const large = deliver(32_975);
        expect(shape(large.result)).toEqual(shape(small.result));
        const serialized = JSON.stringify(large.result);
        expect(serialized).not.toContain('private-event-');
        expect(serialized).not.toContain('private-session-');
        const result = large.result.results[0]!;
        expect('value' in result).toBe(true);
        if ('value' in result) {
            expect(existingFacts(result.value.totals)).toEqual(existingFacts(large.rich.totals));
            expect(existingFacts(result.value.series)).toEqual(existingFacts(large.rich.series));
            expect(existingFacts(result.value.breakdowns)).toEqual(existingFacts(large.rich.breakdowns));
            // The compact-only basis must preserve availability, not merely hide a wire-shape difference.
            const compactPage = projectUsagePageCost(result.value, 'auto');
            const richPage = projectUsagePageCost(large.rich, 'auto');
            expect(compactPage.amountUsd).toBe(richPage.amountUsd);
            expect(compactPage.selection).toEqual(richPage.selection);
            const compactCosts = [result.value.totals.cost, ...result.value.series!.map(bucket => bucket.cost),
                ...result.value.breakdowns!.agent!.map(entry => entry.cost)];
            const richCosts = [large.rich.totals.cost, ...large.rich.series!.map(bucket => bucket.cost),
                ...large.rich.breakdowns!.agent!.map(entry => entry.cost)];
            expect(compactCosts.map(cost => resolveUsageCostBasis(cost, 'auto')))
                .toEqual(richCosts.map(cost => resolveUsageCostBasis(cost, 'auto')));
            expect(result.value.totals.tokens.total).toBe(329_750);
            expect(result.value.totals.eventCount).toBe(32_975);
        }
        console.info('[usage-server-delivery-bytes]', JSON.stringify({ events: 32_975, sessions: 2733,
            richBytes: Buffer.byteLength(JSON.stringify(large.rich)), summaryBytes: Buffer.byteLength(serialized),
            smallSummaryBytes: Buffer.byteLength(JSON.stringify(small.result)) }));
    });

    it('selects witnessed execution after native/runtime reconciliation and keeps mixed-Session message counts unqualified', () => {
        const snapshot: UsageAnalyticsSnapshot = {
            rows: [
                row('runtime', 10, { accountingSubject: subject, usageAccounting: { path: 'runtime', inferenceId: 'same' } }),
                row('duplicate', 10, { accountingSubject: subject, usageAccounting: { path: 'native', inferenceId: 'same' } }, { source: 'native' }),
                row('linked', 20, { accountingSubject: subject, usageAccounting: { path: 'native', inferenceId: 'linked' } }, { source: 'native' }),
                row('outside', 30, { accountingSubject: { kind: 'native', machineId: 'machine', agent: subject.agent,
                    sourceRootKey: 'root', nativeSessionKey: 'outside' },
                    usageAccounting: { path: 'native', inferenceId: 'outside' } }, { source: 'native', sessionId: null }),
                // Source ids alone do not witness execution, even in a Happier Session.
                row('unknown', 40, {}),
            ],
            legacyReports: [], priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: new Map([['session', 99]]),
        };
        const query = { granularity: 'day', includeActivity: true, includeModelTimeline: true, includeInsights: true,
            includeMessageStats: true, breakdowns: ['source'] };
        const whole = projectUsageAnalytics(snapshot, UsageAnalyticsQueryRequestSchema.parse(query));
        expect(whole.totals.tokens.total).toBe(100);
        expect(whole.messageStats?.messageCount).toBe(99);
        for (const [execution, total] of [['happier', 30], ['outside', 30], ['unknown', 40]] as const) {
            const result = projectUsageAnalytics(snapshot, UsageAnalyticsQueryRequestSchema.parse({ ...query, filters: { execution } }));
            expect(result.totals.tokens.total).toBe(total);
            expect(result.contributions?.every(row => row.sourceContext?.execution === execution)).toBe(true);
            expect(result.series?.reduce<number | null>((sum, row) => addUsageMeasurements(sum, row.tokens.total), null)).toBe(total);
            expect(result.engineTimeline?.[0]?.leaders[0]?.sources?.every(row => row.execution === execution)).toBe(true);
            expect(result.coverage?.sources.map(row => row.path).sort()).toEqual(
                execution === 'happier' ? ['native', 'runtime'] : [execution === 'outside' ? 'native' : 'unknown']);
            expect(result.messageStats).toBeUndefined();
            expect(result.insights).toBeUndefined();
        }
        const native = projectUsageAnalytics(snapshot, UsageAnalyticsQueryRequestSchema.parse({ ...query, filters: { sources: ['native'] } }));
        expect(native.totals.tokens.total).toBe(50);
        expect(native.contributions?.map(row => row.sourceContext?.execution).sort()).toEqual(['happier', 'outside']);
    });

    it('keeps a fully reconciled runtime witness in its own window without adding a counted event', () => {
        const start = Date.UTC(2026, 0, 1);
        const nextDay = start + 86_400_000;
        const nativeSessionKey = 'a'.repeat(64);
        const evidence = { nativeSessionKey, inferenceId: 'same', status: 'available', historyComplete: true };
        const snapshot: UsageAnalyticsSnapshot = {
            rows: [
                { ...row('first', 12, { accountingSubject: subject, usageAccounting: { ...evidence, path: 'native' } },
                    { source: 'native' }), observedAt: new Date(start + 1) },
                { ...row('later', 12, { accountingSubject: subject, usageAccounting: { ...evidence, path: 'runtime' } }),
                    observedAt: new Date(nextDay + 1) },
            ],
            legacyReports: [], priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: undefined,
        };
        const read = (startMs: number, endMs: number) => projectUsageAnalytics(snapshot, UsageAnalyticsQueryRequestSchema.parse({
            dateRange: { startMs, endMs }, granularity: 'day', filters: { execution: 'happier' },
        }));
        const first = read(start, nextDay);
        expect(first.totals).toMatchObject({ eventCount: 1, tokens: { total: 12 } });
        expect(first.coverage?.sources.map(source => source.path)).toEqual(['native']);

        const replay = read(nextDay, nextDay + 86_400_000);
        expect(replay.totals.eventCount).toBe(0);
        expect(replay.totals.tokens.total).toBe(0);
        expect(replay.coverage?.sources).toEqual([expect.objectContaining({ path: 'runtime', eventCount: 1 })]);
    });
});
