import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import { UsageAnalyticsQueryBatchRequestSchema, UsageAnalyticsQueryRequestSchema, UsageEventIngestRequestSchema,
    type UsageAnalyticsQueryRequest } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { collectUsageAnalyticsBatchDelivery, projectUsageAnalyticsBatchDelivery } from '@happier-dev/protocol/usage/usageAnalyticsBatchDelivery';
import { resolveUsageMeasuredTokens } from '@happier-dev/protocol/usage/usageAggregation';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { recordLegacyUsageReport, recordUsageEvent, deleteNativeUsageHistory } from '../usageWriteService';
import { TEAM_CREDENTIAL_ONLY_USAGE_SOURCES } from '../usageSourceClassifier';
import { readUsageModelPriceCatalog, USAGE_MODEL_PRICE_CACHE_KEY } from '../usageModelPriceCatalog';
import { createUsageEventRetentionRule } from '@/app/retention/rules/usageEventRetentionRule';
import { readRetentionPolicyFromEnv } from '@/app/retention/config/readRetentionPolicyFromEnv';
import { captureUsageAnalyticsBatchInTx, projectUsageAnalyticsBatch } from './readUsageAnalyticsBatch';
const day = 86_400_000;
const startMs = Date.UTC(2026, 0, 1);
const compactQuery = (range: { startMs?: number; endMs?: number } = { startMs, endMs: startMs + 7 * day }) =>
    UsageAnalyticsQueryRequestSchema.parse({ dateRange: range, granularity: 'day', includeActivity: true,
        activityResolution: 'both', includeSeries: false, includeInsights: false, includeLeaders: false,
        includeMessageStats: false, includeModelTimeline: false, breakdowns: [] });

async function deliver(capture: Awaited<ReturnType<typeof captureUsageAnalyticsBatchInTx>>, query: UsageAnalyticsQueryRequest) {
    const input = UsageAnalyticsQueryBatchRequestSchema.parse({ queries: [query], includeContributions: false,
        contributionQueries: [], sessionQueries: [query] });
    const batch = await projectUsageAnalyticsBatch(capture, [query], true, true, undefined, input);
    for (const result of batch.results) if ('value' in result) {
        expect(result.value.contributions).toBeUndefined();
    }
    const delivery = collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery(batch, input, false));
    return { delivery, serialized: JSON.stringify(delivery) };
}

async function read(accountId: string, query: UsageAnalyticsQueryRequest) {
    return deliver(await inReadSnapshot(tx => captureUsageAnalyticsBatchInTx(tx, accountId, [query])), query);
}

function expectSameWire(actual: string, expected: string) {
    // Delivery includes private identities and a large catalog; failures must not print either body.
    const firstDifference = (left: unknown, right: unknown, path = '$'): string | undefined => {
        if (Object.is(left, right)) return undefined;
        if (Array.isArray(left) && Array.isArray(right)) {
            if (left.length !== right.length) return `${path}.length`;
            for (let index = 0; index < left.length; index++) {
                const difference = firstDifference(left[index], right[index], `${path}[${index}]`);
                if (difference) return difference;
            }
        } else if (left && right && typeof left === 'object' && typeof right === 'object') {
            const leftRecord = left as Record<string, unknown>;
            const rightRecord = right as Record<string, unknown>;
            if (JSON.stringify(Object.keys(leftRecord)) !== JSON.stringify(Object.keys(rightRecord))) return `${path} (property order)`;
            for (const key of Object.keys(leftRecord)) {
                const difference = firstDifference(leftRecord[key], rightRecord[key], `${path}.${key}`);
                if (difference) return difference;
            }
        } else return path;
        return undefined;
    };
    const difference = actual === expected ? undefined : firstDifference(JSON.parse(actual), JSON.parse(expected));
    expect(actual === expected, `Delivered JSON must be byte-identical to the canonical uncached delivery; first difference: ${difference ?? 'none'}`)
        .toBe(true);
}

function total(result: Awaited<ReturnType<typeof read>>) {
    const first = result.delivery.results[0];
    if (!first || !('value' in first)) throw new Error('Expected successful compact activity result');
    return first.value.totals.tokens.total;
}

async function writeRuntime(accountId: string, sessionId: string, at: number, total: number) {
    const request = UsageEventIngestRequestSchema.parse({ sessionId, externalKey: randomUUID(), observedAt: at,
        agentId: 'codex', source: 'runtime', scope: 'turn_delta', isCumulative: false,
        tokens: { input: total, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total },
        cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
        metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } } });
    const result = await recordUsageEvent(accountId, request);
    expect(result).toMatchObject({ ok: true });
    return result;
}

async function seed() {
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const sessions = await Promise.all([0, 1].map(() => db.session.create({ data: {
        accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
    } })));
    const add = (sessionId: string, at: number, total: number) => db.usageEvent.create({ data: {
        accountId: account.id, sessionId, externalKey: randomUUID(), observedAt: new Date(at),
        agentId: 'codex', source: 'runtime', scope: 'turn_delta', isCumulative: false,
        inputTokens: total, totalTokens: total, reportedCostUsd: 0, estimatedCostUsd: 0,
        metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } },
    } });
    await add(sessions[0]!.id, startMs + day, 3);
    await add(sessions[0]!.id, startMs + 2 * day, 5);
    await add(sessions[1]!.id, startMs + 3 * day, 7);
    return { account, sessions, add };
}

describe('compact Usage activity delivery', () => {
    let harness: Pick<LightSqliteHarness, 'resetEnv' | 'resetDbTables' | 'close'>;
    beforeAll(async () => {
        if (process.env.HAPPIER_DB_PROVIDER === 'postgres'
            && process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            && process.env.DATABASE_URL === process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            // The caller supplies an isolated disposable PostgreSQL database, never the development stack.
            initDbPostgres();
            await db.$connect();
            harness = { resetEnv: () => process.env, resetDbTables: async operations => {
                for (const operation of operations) await operation();
            }, close: shutdownDbClient };
            return;
        }
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-activity-summary-', initAuth: false });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });
    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.simpleCache.deleteMany({ where: { key: USAGE_MODEL_PRICE_CACHE_KEY } }),
            () => db.usageEvent.deleteMany(), () => db.usageReport.deleteMany(),
            () => db.session.deleteMany(), () => db.machine.deleteMany(), () => db.account.deleteMany(),
        ]);
    });

    it('conserves mixed reported totals and parts-only floors through repeated reads', async () => {
        const { account, sessions } = await seed();
        await db.usageEvent.create({ data: { accountId: account.id, sessionId: sessions[0]!.id,
            externalKey: randomUUID(), observedAt: new Date(startMs + 4 * day), agentId: 'codex',
            source: 'runtime', scope: 'turn_delta', isCumulative: false, inputTokens: 100, outputTokens: 50,
            metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } } } });
        const query = compactQuery();
        const cold = await read(account.id, query);
        const warm = await read(account.id, query);
        expectSameWire(warm.serialized, cold.serialized);
        const result = warm.delivery.results[0];
        if (!result || !('value' in result)) throw new Error('Expected accounting response');
        expect(result.value.totals.tokens.total).toBe(15);
        expect(resolveUsageMeasuredTokens(result.value.totals.tokens)).toEqual({ total: 165, fromParts: true });
        expect(result.value.summary?.execution).toMatchObject({ totalTokens: 165, tokensFromParts: true });
        expect(result.value.sessionIds).toEqual(sessions.map(session => session.id));
        expect(result.value.summary?.accountingCalendar?.value.periodSummary.totals)
            .toMatchObject({ tokens: 165, tokensFromParts: true });
    });

    it('preserves unknown-only and mixed measurement totals across repeated compact reads', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const query = compactQuery();
        const unknown = UsageEventIngestRequestSchema.parse({ sessionId: session.id, externalKey: 'unknown', observedAt: startMs + 1,
            agentId: 'codex', source: 'runtime', scope: 'turn_delta', isCumulative: false,
            tokens: { input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null, total: null },
            cost: { reportedUsd: null, estimatedUsd: null, invoiceUsd: null, currency: 'USD' },
            metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } } });
        expect(await recordUsageEvent(account.id, unknown)).toMatchObject({ ok: true });
        const cold = await read(account.id, query);
        expect(total(cold)).toBeNull();
        const warm = await read(account.id, query);
        expectSameWire(warm.serialized, cold.serialized);
        await writeRuntime(account.id, session.id, startMs + 2, 10);
        const mixed = await read(account.id, query);
        expect(total(mixed)).toBe(10);
        const result = mixed.delivery.results[0];
        if (!result || !('value' in result)) throw new Error('Expected mixed compact usage');
        expect(result.value.coverage?.status).toBe('partial');
        expectSameWire((await read(account.id, query)).serialized, mixed.serialized);
    });

    it('preserves complete subject history as the exact end shrinks and expands again', async () => {
        const { account, sessions, add } = await seed();
        await add(sessions[0]!.id, startMs + 2 * day + 1, 11);
        const wide = compactQuery();
        const expected = await read(account.id, wide);
        expect(total(expected)).toBe(26);
        const narrow = compactQuery({ startMs, endMs: startMs + 2 * day + 1 });
        const narrowed = await read(account.id, narrow);
        expect(total(narrowed)).toBe(8);
        const expanded = await read(account.id, wide);
        expectSameWire(expanded.serialized, expected.serialized);
    });

    it('preserves totals after event retention after Session SET NULL', async () => {
        const { account, sessions } = await seed();
        const query = compactQuery();
        await read(account.id, query);
        await db.usageEvent.deleteMany({ where: { accountId: account.id, sessionId: sessions[0]!.id,
            observedAt: { gte: new Date(startMs + 2 * day) } } });
        const removed = await read(account.id, query);
        expect(total(removed)).toBe(10);
        const policy = readRetentionPolicyFromEnv({});
        const retained = await createUsageEventRetentionRule().run({ policy: { ...policy, enabled: true,
            domains: { ...policy.domains, usageEvents: { mode: 'delete_older_than', days: 1 } } },
            batchSize: 10, maxDeletesPerRulePerRun: 10, dryRun: false, now: new Date(startMs + 4 * day) });
        expect(retained.deleted).toBe(1);
        expect(total(await read(account.id, query))).toBe(7);
        await db.session.delete({ where: { id: sessions[1]!.id } });
        expect(await db.usageEvent.count({ where: { accountId: account.id, sessionId: null } })).toBe(1);
        const detached = await read(account.id, query);
        expect(total(detached)).toBe(7);
        const result = detached.delivery.results[0];
        if (!result || !('value' in result)) throw new Error('Expected detached Usage result');
        expect(result.value.sessionIds).toEqual([]);
        await db.usageEvent.deleteMany({ where: { accountId: account.id } });
        await db.session.deleteMany({ where: { accountId: account.id } });
        await db.account.delete({ where: { id: account.id } });
    });

    it('reconciles native competition, settlement and scoped native-history deletion through the existing writers', async () => {
        const { account, sessions } = await seed();
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}' } });
        const subject = { kind: 'native', machineId: machine.id,
            agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, sourceRootKey: 'root', nativeSessionKey: 'native' };
        const observation = { observedAt: startMs + 4 * day, agentId: 'codex', modelId: 'unpriced',
            scope: 'turn_delta', isCumulative: false,
            tokens: { input: 11, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 11 },
            cost: { reportedUsd: 0, estimatedUsd: 0.11, currency: 'USD' } };
        expect(await recordUsageEvent(account.id, UsageEventIngestRequestSchema.parse({ ...observation,
            sessionId: sessions[0]!.id, externalKey: 'runtime-inference', source: 'runtime',
            metadata: { accountingSubject: subject, usageAccounting: { inferenceId: 'shared', path: 'runtime',
                status: 'available', historyComplete: true } } }))).toMatchObject({ ok: true });
        const native = UsageEventIngestRequestSchema.parse({ ...observation, subject, externalKey: 'native-inference',
            source: 'codex-native', accounting: { status: 'partial', historyComplete: false, inferenceKey: 'shared' } });
        const first = await recordUsageEvent(account.id, native);
        expect(first).toMatchObject({ ok: true });
        const query = compactQuery();
        expect(total(await read(account.id, query))).toBe(26);
        expect(await recordUsageEvent(account.id, { ...native, tokens: { ...native.tokens, input: 19, total: 19 },
            cost: { ...native.cost, reportedUsd: 0.5 }, accounting: { ...native.accounting!, status: 'available' } })).toEqual(first);
        expect(await deleteNativeUsageHistory(account.id, { machineId: machine.id, sourceRootKey: subject.sourceRootKey }))
            .toEqual({ ok: true, deletedEventCount: 1 });
        expect(total(await read(account.id, query))).toBe(26);
    });

    it('preserves pre-range cumulative baselines and retained-report bridge transitions', async () => {
        const { account } = await seed();
        const baseline = await db.session.create({ data: { accountId: account.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}' } });
        await db.usageEvent.createMany({ data: [100, 120].map((amount, index) => ({
            accountId: account.id, sessionId: baseline.id, observedAt: new Date(startMs + (index ? 1 : -1) * day),
            agentId: 'codex', modelId: index ? 'new-model' : 'old-model', source: 'runtime',
            scope: 'session_cumulative', isCumulative: true, inputTokens: amount, totalTokens: amount,
            metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } },
        })) });
        const query = compactQuery({ startMs, endMs: Date.now() + day });
        expect(total(await read(account.id, query))).toBe(35);
        const legacy = await db.session.create({ data: { accountId: account.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}' } });
        await db.usageReport.create({ data: { accountId: account.id, sessionId: legacy.id, key: 'retained-counter',
            data: { tokens: { total: 100, input: 100 }, cost: { total: 1 } },
            createdAt: new Date(startMs + day), updatedAt: new Date(startMs + 2 * day) } });
        expect(total(await read(account.id, query))).toBe(135);
        expect(await recordLegacyUsageReport({ accountId: account.id, sessionId: legacy.id, key: 'retained-counter',
            tokens: { total: 120, input: 120 }, cost: { total: 1.2 } })).toMatchObject({ ok: true, changed: true });
        expect(total(await read(account.id, query))).toBe(155);
        await writeRuntime(account.id, legacy.id, startMs + 3 * day, 23);
        expect(total(await read(account.id, query))).toBe(155);
    });

    it('moves delayed duplicates to the earliest matching runtime order across a day boundary', async () => {
        const { account, sessions } = await seed();
        const externalKey = randomUUID();
        const request = (sequence: number, observedAt: number) => UsageEventIngestRequestSchema.parse({
            sessionId: sessions[0]!.id, externalKey, turnId: 'runtime-order-turn', observedAt,
            agentId: 'codex', source: 'codex-app-server-response-usage', scope: 'turn_delta', isCumulative: false,
            tokens: { input: 3, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 3 },
            cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
            metadata: { usageAccounting: { path: 'runtime', status: 'partial', asOfMs: observedAt,
                runtimeEventOrder: { runtimeIncarnationId: 'runtime-A', sequence } } },
        });
        const first = await recordUsageEvent(account.id, request(4, startMs + 4 * day + 1));
        expect(first).toMatchObject({ ok: true });
        const query = compactQuery();
        const before = await read(account.id, query);
        expect(total(before)).toBe(18);
        expect(await recordUsageEvent(account.id, request(2, startMs + 4 * day - 1))).toEqual(first);
        const corrected = await read(account.id, query);
        expect(corrected.serialized === before.serialized).toBe(false);
        expect(total(corrected)).toBe(18);
    });

    it('ignores Team-only admission changes and admits a source only when it becomes personal usage', async () => {
        const { account, sessions } = await seed();
        const query = compactQuery();
        const original = await read(account.id, query);
        const excluded = await Promise.all(TEAM_CREDENTIAL_ONLY_USAGE_SOURCES.map((source, index) =>
            db.usageEvent.create({ data: { accountId: account.id, sessionId: sessions[0]!.id,
                observedAt: new Date(startMs + (4 + index) * day), agentId: 'codex', source, scope: 'turn_delta',
                requestCount: 1, inputTokens: 900, totalTokens: 900 } })));
        const ignored = await read(account.id, query);
        expectSameWire(ignored.serialized, original.serialized);
        await db.usageEvent.updateMany({ where: { accountId: account.id, id: { in: excluded.map(row => row.id) } },
            data: { inputTokens: 1000, totalTokens: 1000, requestCount: 2 } });
        const changedAdmission = await read(account.id, query);
        expectSameWire(changedAdmission.serialized, original.serialized);
        await db.usageEvent.update({ where: { id: excluded[0]!.id }, data: { source: 'runtime' } });
        const personal = await read(account.id, query);
        expect(total(personal)).toBe(1015);
        await db.usageEvent.update({ where: { id: excluded[0]!.id }, data: { source: TEAM_CREDENTIAL_ONLY_USAGE_SOURCES[0] } });
        const excludedAgain = await read(account.id, query);
        expectSameWire(excludedAgain.serialized, original.serialized);
    });

    it('replays a native cumulative subject when settlement corrects only its counter epoch', async () => {
        const { account } = await seed();
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}' } });
        const subject = { kind: 'native', machineId: machine.id,
            agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, sourceRootKey: 'epoch-root', nativeSessionKey: 'epoch-native' };
        const request = (index: number, amount: number, counterEpoch: string) => UsageEventIngestRequestSchema.parse({
            subject, externalKey: `epoch-${index}`, observedAt: startMs + (4 + index) * day,
            agentId: 'codex', source: 'codex-native', scope: 'session_cumulative', isCumulative: true,
            tokens: { input: amount, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: amount },
            cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
            accounting: { status: 'available', historyComplete: true, counterEpoch },
        });
        expect(await recordUsageEvent(account.id, request(0, 100, 'epoch-A'))).toMatchObject({ ok: true });
        const second = await recordUsageEvent(account.id, request(1, 120, 'epoch-A'));
        expect(second).toMatchObject({ ok: true });
        const query = compactQuery();
        expect(total(await read(account.id, query))).toBe(135);
        expect(await recordUsageEvent(account.id, request(1, 120, 'epoch-B'))).toEqual(second);
        const corrected = await read(account.id, query);
        expect(total(corrected)).toBe(235);
    });

    it('captures one catalog for mixed demands and decodes equal stored bytes once', async () => {
        const { account } = await seed();
        const storedCatalog = (inputUsdPerMillion: number) => JSON.stringify({ v: 1,
            models: { 'captured-model': { inputUsdPerMillion, outputUsdPerMillion: 4 } },
            provenance: { source: 'litellm', origin: 'fetched', asOfMs: 1, revision: 'capture', fetchStatus: 'ready' } });
        const stored = storedCatalog(2);
        await db.simpleCache.create({ data: { key: USAGE_MODEL_PRICE_CACHE_KEY, value: stored } });
        const summary = compactQuery();
        const sibling = UsageAnalyticsQueryRequestSchema.parse({ ...summary, includeActivity: false,
            dateRange: { startMs: startMs + day, endMs: startMs + 2 * day } });
        const queries = [summary, sibling];
        let catalogReads = 0;
        const captureMixedBatch = () => inReadSnapshot(tx => captureUsageAnalyticsBatchInTx(new Proxy(tx, {
            get(target, property, receiver) {
                if (property !== 'simpleCache') return Reflect.get(target, property, receiver);
                return new Proxy(target.simpleCache, { get(cache, method, cacheReceiver) {
                    if (method !== 'findFirst') return Reflect.get(cache, method, cacheReceiver);
                    return (args: Prisma.SimpleCacheFindFirstArgs) => {
                        if (args.where?.key === USAGE_MODEL_PRICE_CACHE_KEY) catalogReads++;
                        return cache.findFirst(args);
                    };
                } });
            },
        }), account.id, queries));
        const captured = await captureMixedBatch();
        expect(captured.snapshots.size).toBe(2);
        const parse = vi.spyOn(JSON, 'parse');
        try {
            const batch = await projectUsageAnalyticsBatch(captured, queries, true, true);
            expect(batch.results).toHaveLength(2);
            const first = await readUsageModelPriceCatalog();
            expect(first.models['captured-model']?.inputUsdPerMillion).toBe(2);
            await db.simpleCache.update({ where: { key: USAGE_MODEL_PRICE_CACHE_KEY }, data: { value: storedCatalog(3) } });
            expect((await readUsageModelPriceCatalog()).models['captured-model']?.inputUsdPerMillion).toBe(3);
            expect({ catalogReads, sameInputDecodes: parse.mock.calls.filter(([value]) => value === stored).length })
                .toEqual({ catalogReads: 1, sameInputDecodes: 1 });
            vi.stubEnv('HAPPIER_USAGE_MODEL_PRICE_FETCH_ENABLED', 'false');
            catalogReads = 0;
            const disabled = await captureMixedBatch();
            expect(disabled.priceCatalog).toEqual({ fetchEnabled: false, stored: null });
            expect(catalogReads, 'disabled pricing must not query SimpleCache').toBe(0);
        } finally {
            vi.unstubAllEnvs();
            parse.mockRestore();
        }
    });

    it('uses the refreshed model price catalog for an unchanged activity request', async () => {
        const { account, sessions } = await seed();
        process.env.HAPPIER_USAGE_MODEL_PRICE_FETCH_ENABLED = 'true';
        await db.usageEvent.create({ data: { accountId: account.id, sessionId: sessions[0]!.id,
            observedAt: new Date(startMs + 4 * day), agentId: 'codex', modelId: 'summary-priced-model',
            source: 'runtime', scope: 'turn_delta', inputTokens: 1_000_000, outputTokens: 0, reasoningTokens: 0,
            cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 1_000_000,
            reportedCostUsd: 9, estimatedCostUsd: 7, costSource: 'provider_reported' } });
        const catalog = (inputUsdPerMillion: number) => JSON.stringify({ v: 1,
            models: { 'summary-priced-model': { inputUsdPerMillion, outputUsdPerMillion: 4 } },
            provenance: { source: 'litellm', origin: 'fetched', asOfMs: 1000,
                revision: 'summary-catalog', fetchStatus: 'ready' } });
        await db.simpleCache.create({ data: { key: USAGE_MODEL_PRICE_CACHE_KEY, value: catalog(2) } });
        const query = UsageAnalyticsQueryRequestSchema.parse({ ...compactQuery(), costMode: 'api_equivalent' });
        const before = await read(account.id, query);
        await db.simpleCache.update({ where: { key: USAGE_MODEL_PRICE_CACHE_KEY }, data: { value: catalog(3) } });
        const repriced = await read(account.id, query);
        expect(repriced.serialized === before.serialized).toBe(false);
        const result = repriced.delivery.results[0];
        if (!result || !('value' in result)) throw new Error('Expected repriced compact activity result');
        expect(result.value.totals.cost).toMatchObject({ reportedUsd: 9, estimatedUsd: 7 });
    });
});
