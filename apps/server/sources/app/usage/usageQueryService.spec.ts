import { buildUsageScopeInventoryQuery, normalizeUsageQuery, usageQueryToAnalyticsRequest } from '@happier-dev/protocol/inputs/usageQuery';
import { addUsageMeasurements } from '@happier-dev/protocol/usage/usageAggregation';
import { describe, expect, it, vi } from 'vitest';
import { getUsageAnalyticsQueryRequestKey, UsageAnalyticsQueryBatchRequestSchema, UsageAnalyticsQueryBatchResponseSchema, UsageAnalyticsQueryRequestSchema, UsageAnalyticsQueryResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { collectUsageAnalyticsBatchDelivery, projectUsageAnalyticsBatchDelivery, projectUsagePageCost, resolveEffectiveUsageCostUsd, resolveUsageCostBasis } from '@happier-dev/protocol/usage/usageCost';
import { projectUsageAnalyticsResponseDemand } from '@happier-dev/protocol/usage/usageLeaderProjection';
import { prepareUsageAnalyticsProjection, prepareUsageAnalyticsProjectionSteps, selectUsageMessageCounts } from './usageQueryService';
import { projectUsageAnalytics, projectUsageAnalyticsPopulation, type UsageAnalyticsSnapshot } from './query/__fixtures__/usageProjectionFixture';
import { completeUsageAnalyticsProjection, projectUsageAnalyticsDemands } from './query/projectUsageAnalyticsDemands';
import { buildUsageResultProjection, projectScopedUsageContribution } from './query/buildUsageResultProjection';
import { projectUsageCoverageEvidence } from './query/projectUsageCoverageEvidence';
import { resolveCapturedUsageModelPriceCatalog } from './usageModelPriceCatalog';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import { Session } from 'node:inspector';
import { Session as InspectorSession } from 'node:inspector/promises';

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

    it('yields between Insight chart rows when each row exhausts its serving slice', () => {
        const request = UsageAnalyticsQueryRequestSchema.parse({ includeInsights: true });
        const snapshot: UsageAnalyticsSnapshot = {
            rows: Array.from({ length: 16 }, (_, index) => row(String(index), 5, null)),
            legacyReports: [], priceCatalog: { fetchEnabled: false, stored: null }, messageCountsBySession: new Map([['session', 7]]),
        };
        const population = projectUsageAnalyticsPopulation(snapshot, request);
        let observedRows = 0;
        const measured = { ...population, chartContributions: population.totalContributions.map(contribution => ({
            ...projectScopedUsageContribution(contribution),
            get eventCount() { observedRows += 1; return 3; },
        })) };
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
            expect(next.value.value.insights).toMatchObject({ activeDays: 1, messagesUsed: 7 });
            expect(Math.max(...readsPerTurn)).toBe(4);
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
        expect(population.evidenceRows).toHaveLength(2);
        expect(tariffReads, 'Historical reconciliation and selection must not price rows').toBe(0);
        const result = projectUsageAnalytics(snapshot, query, catalog, population);
        expect(result.totals.tokens.total).toBe(20);
        expect(result.totals.cost.apiEquivalentUsd).toBeGreaterThan(0);
        expect(tariffReads, 'Price lookup stays bounded by selected contributions').toBeGreaterThan(0);
        expect(tariffReads, 'Price lookup stays bounded by selected contributions').toBeLessThanOrEqual(population.totalContributions.length);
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

});
