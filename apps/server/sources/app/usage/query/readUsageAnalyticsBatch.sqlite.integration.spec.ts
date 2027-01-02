import { assertCountedBreakdownSums } from './countedBreakdown.testkit';
import { discoverFirstUsageCountPage, initializeUsageCount } from '../counted/usageCountProgress';
import { saveNativeUsageSourceCoverage } from '../nativeUsageSourceCoverage';
import { prepareCountedUsageSelection } from '../counted/readCountedUsage';
import { readCountedUsageCoverage } from '../counted/readCountedUsageSupport';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { settleUsageCount } from '../counted/usageCount';
import { noteUsageWritten } from '../counted/noteUsageWritten';
import { usageCountEventIdentitySelect } from '../counted/usageCountedSubject';
import { assertUsageMessageCountReadCost } from './usageReadCost.testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { UsageAnalyticsQueryRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { captureUsageAnalyticsBatchInTx, getCountedUsagePopulationKey, projectUsageAnalyticsBatch } from './readUsageAnalyticsBatch';

describe('SQLite usage accounting batch capture', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-usage-batch-capture-' });
    }, 120_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it('adds distinct cost parts exactly in one row per group', () => assertCountedBreakdownSums());

    it('keeps narrow publication reads scoped per range and preserves broad results', () => assertUsageMessageCountReadCost('sqlite'));

    it('keeps contribution reasons separate from evidence at a partial quarter and later losses', async () => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { id: conversationId } = await db.usageCountedConversation.create({ data: {
            id: accountId, accountId, generation: 'r1', subject: '[]', written: 1, counted: 1, firstCount: false,
        } });
        const { id: sourceId } = await db.usageCountedSource.create({ data: {
            accountId, identity: 'one', path: 'runtime', source: 'runtime', publicEligible: false, amountMask: 0,
        } });
        const startMs = Date.UTC(2026, 8, 1, 0, 5);
        const endMs = startMs + 60_000;
        const row = (ms: number) => ({
            accountId, conversationId, sourceId, contributionId: String(ms), observedAt: new Date(ms),
            createdAt: new Date(ms), lastAt: new Date(ms), events: 1, contributions: 1,
        });
        await db.usageCounted.createMany({ data: [
            { ...row(Date.UTC(2026, 7, 31, 23, 59)), contributionId: null, events: 0, contributions: 0, records: 11 },
            { ...row(startMs - 1), records: 3, evidenceAt: new Date(startMs), coverageReasons: ['unknown_source'] },
            { ...row(startMs), records: 8, evidenceAt: new Date(startMs - 1), coverageReasons: ['missing_baseline'] },
            { ...row(startMs + 1), reportedTotalId: 'linked', coverageReasons: ['counter_discontinuity'] },
            { ...row(endMs), coverageReasons: ['unpriced_tokens'] },
            { ...row(endMs + 86_400_000), retentionBoundary: true, affectedSinceMs: BigInt(endMs - 1) },
        ] });
        const request = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs, endMs } });
        const coverage = await db.$transaction(async tx => readCountedUsageCoverage(tx, accountId, request,
            await prepareCountedUsageSelection(tx, accountId, request), true));
        expect(coverage.coverageReasons).toEqual(['counter_discontinuity', 'missing_baseline']);
        expect(coverage.coverageEvidence.sources).toMatchObject([{ eventCount: 3 }]);
        expect(coverage.coverageEvidence.reasons).toContain('incomplete_history');
    });

    it('does not read Account-wide partial native coverage in a three-Session summary', async () => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { id: machineId } = await db.machine.create({ data: { id: accountId + '-native-root-machine', accountId, metadata: '{}' } });
        const sessions = await db.session.createManyAndReturn({ data: ['parent', 'helper-a', 'helper-b'].map(tag => ({
            accountId, tag, encryptionMode: 'plain', metadata: '{}',
        })) });
        await initializeUsageCount();
        while (await discoverFirstUsageCountPage()) { /* Drain discovery. */ }
        const broad = UsageAnalyticsQueryRequestSchema.parse({ includeSeries: false });
        const narrow = UsageAnalyticsQueryRequestSchema.parse({ ...broad, filters: { sessionIds: sessions.map(session => session.id) } });
        const read = async (query: typeof broad) => {
            const snapshot = await db.$transaction(tx => captureUsageAnalyticsBatchInTx(tx, accountId, [query]));
            const { results: [result] } = await projectUsageAnalyticsBatch(snapshot, [query], false, true);
            if (!result || !('value' in result)) throw new Error('Expected a Usage summary');
            return result.value;
        };
        let partialRows = 0;
        const stop = observeSqliteRequests({ after(request, rows) {
            if (request.model === 'UsageAccountingProjection' && request.action === 'findMany' && Array.isArray(rows)) {
                partialRows += rows.length;
            }
        } });
        try {
            const before = await read(narrow);
            await db.$transaction(tx => saveNativeUsageSourceCoverage(tx, accountId, {
                machineId, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                sourceRootKey: 'unread-root', status: 'partial', sequence: 1,
            }));
            expect(await read(narrow)).toEqual(before);
            expect.soft(partialRows, 'Named Sessions must not load other native roots').toBe(0);
            partialRows = 0;
            expect((await read(broad)).coverage?.reasons).toContain('incomplete_history');
            expect(partialRows).toBe(1);
        } finally {
            stop();
            await db.session.deleteMany({ where: { accountId } });
            await db.machine.delete({ where: { id: machineId } });
            await db.account.delete({ where: { id: accountId } });
        }
    });

    it('keeps the number of captured lines flat when the same 90-day usage is split into ten times as many rows', async () => {
        const observedAt = new Date('2026-09-10T12:06:00Z');
        const dateRange = { startMs: Date.parse('2026-09-01T00:00:00Z'), endMs: Date.parse('2026-11-30T00:00:00Z') };
        const queries = [
            UsageAnalyticsQueryRequestSchema.parse({ dateRange, includeSeries: true }),
            UsageAnalyticsQueryRequestSchema.parse({ dateRange, breakdowns: ['model', 'agent'] }),
        ];
        const read = async (count: number) => {
            const account = await db.account.create({ data: { encryptionMode: 'plain' } });
            try {
                await db.$transaction(async tx => {
                    const rows = await tx.usageEvent.createManyAndReturn({ select: usageCountEventIdentitySelect, data: Array.from({ length: count }, (_, index) => ({
                        accountId: account.id, observedAt, agentId: 'codex', source: 'runtime', scope: 'turn_delta',
                        turnId: `turn-${index}`, modelId: 'gpt-5.2', inputTokens: 100 / count, outputTokens: 0,
                        reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 100 / count,
                    })) });
                    await noteUsageWritten(tx, account.id, rows);
                });
                await settleUsageCount(account.id);
                expect(await db.usageCounted.count({ where: { accountId: account.id, events: { gt: 0 } } })).toBe(count);
                const capture = await db.$transaction(tx => captureUsageAnalyticsBatchInTx(tx, account.id, queries));
                const lines = capture.populations?.get(getCountedUsagePopulationKey(queries[0]!))?.totalContributions.length;
                const { results } = await projectUsageAnalyticsBatch(capture, queries, false);
                expect(results.map(result => 'value' in result ? result.value.totals.tokens.total : result.error)).toEqual([100, 100]);
                return lines;
            } finally {
                await db.account.delete({ where: { id: account.id } });
            }
        };
        const compact = await read(1);
        const split = await read(10);
        expect(compact).toBeGreaterThan(0);
        expect(split).toBe(compact);
    });
    it('adds time buckets and Session ranks without transferring their cross product', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const dayMs = 86_400_000;
        const startMs = Date.parse('2026-09-10T00:00:00Z');
        const dateRange = { startMs, endMs: startMs + 4 * dayMs };
        const series = UsageAnalyticsQueryRequestSchema.parse({ dateRange, includeSeries: true });
        const ranks = UsageAnalyticsQueryRequestSchema.parse({ dateRange, includeSeries: false, breakdowns: ['session'] });
        const mixed = UsageAnalyticsQueryRequestSchema.parse({ ...series, ...ranks, includeSeries: true });
        await db.$transaction(async tx => {
            const sessions = await tx.session.createManyAndReturn({ data: Array.from({ length: 5 }, (_, session) => ({
                accountId: account.id, tag: `rank-${session}`, encryptionMode: 'plain', metadata: '{}',
            })) });
            const rows = await tx.usageEvent.createManyAndReturn({
                select: usageCountEventIdentitySelect,
                data: sessions.flatMap(({ id: sessionId }, session) => Array.from({ length: 4 }, (_, day) => ({
                    accountId: account.id, sessionId, observedAt: new Date(startMs + day * dayMs + 600_000),
                    agentId: 'codex', source: 'runtime', scope: 'turn_delta', turnId: `${session}-${day}`,
                    modelId: 'gpt-5.2', inputTokens: session + day + 1, totalTokens: session + day + 1,
                    outputTokens: 0, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
                }))),
            });
            await noteUsageWritten(tx, account.id, rows);
        });
        await settleUsageCount(account.id);

        const run = async (queries: typeof mixed[]) => {
            const capture = await db.$transaction(tx => captureUsageAnalyticsBatchInTx(tx, account.id, queries));
            const { results } = await projectUsageAnalyticsBatch(capture, queries, false);
            const values = results.map(result => {
                if (!('value' in result)) throw new Error(result.error);
                return result.value;
            });
            return { capture, values };
        };
        const { capture, values: [both] } = await run([mixed]);
        const { values: [timeOnly] } = await run([series]);
        const { values: [rankOnly] } = await run([ranks]);
        expect(both!.totals.tokens.total).toBe(90);
        expect(both!.totals).toEqual(timeOnly!.totals);
        expect(both!.totals).toEqual(rankOnly!.totals);
        expect(both!.series).toEqual(timeOnly!.series);
        expect(both!.breakdowns).toEqual(rankOnly!.breakdowns);
        const population = capture.populations.get(getCountedUsagePopulationKey(mixed));
        expect(population?.totalContributions).toHaveLength(1);
        expect(population?.chartContributions).toHaveLength(4);
        expect(population?.rankedContributions?.get('session')).toHaveLength(5);

        const engine = UsageAnalyticsQueryRequestSchema.parse({ ...series, includeEngineTimeline: true });
        const previous = UsageAnalyticsQueryRequestSchema.parse({
            ...ranks, dateRange: { startMs: startMs - 4 * dayMs, endMs: startMs },
        });
        const { capture: shared, values: [engineSeries, samePeriod, previousPeriod] } = await run([engine, ranks, previous]);
        expect(samePeriod?.totals).toEqual(rankOnly!.totals);
        expect(samePeriod?.breakdowns).toEqual(rankOnly!.breakdowns);
        expect(engineSeries?.series).toEqual(timeOnly!.series);
        expect(previousPeriod?.totals.tokens.total).toBe(0);
        const timeRows = (query: typeof mixed) => shared.populations.get(getCountedUsagePopulationKey(query))?.totalContributions;
        expect(timeRows(ranks)).toBe(timeRows(engine));
        expect(timeRows(previous)).not.toBe(timeRows(engine));
    });
});
