import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { getUsageAnalyticsQueryRequestKey, UsageAnalyticsQueryBatchRequestSchema, UsageAnalyticsQueryRequestSchema, UsageEventIngestRequestSchema,
    type UsageAnalyticsQueryRequest } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { collectUsageAnalyticsBatchDelivery, projectUsageAnalyticsBatchDelivery } from '@happier-dev/protocol/usage/usageAnalyticsBatchDelivery';
import { resolveUsageMeasuredTokens } from '@happier-dev/protocol/usage/usageAggregation';
import { db } from '@/storage/db';
import { deleteOwnedSession } from '@/app/session/delete/deleteOwnedSession';
import { noteUsageWritten } from '@/app/usage/counted/noteUsageWritten';
import { seedCountedUsageEvents, seedCountedUsageReport } from '@/app/usage/counted/usageCount.testkit';
import { settleUsageCount } from '@/app/usage/counted/usageCount';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { recordLegacyUsageReport, recordUsageEvent, deleteNativeUsageHistory } from '../usageWriteService';
import { TEAM_CREDENTIAL_ONLY_USAGE_SOURCES } from '../usageSourceClassifier';
import { usageRetentionBoundaryScope } from '../usageRetentionBoundary';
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
    const sessions = new Set([getUsageAnalyticsQueryRequestKey(query)]);
    const capture = await inReadSnapshot(tx => captureUsageAnalyticsBatchInTx(tx, accountId, [query], undefined, undefined, sessions));
    return deliver(capture, query);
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
    await settleUsageCount(accountId);
    return result;
}

async function seed() {
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const sessions = await Promise.all([0, 1].map(() => db.session.create({ data: {
        accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
    } })));
    const add = async (sessionId: string, at: number, total: number) => {
        await seedCountedUsageEvents({ data: {
            accountId: account.id, sessionId, externalKey: randomUUID(), observedAt: new Date(at),
            agentId: 'codex', source: 'runtime', scope: 'turn_delta', isCumulative: false,
            inputTokens: total, totalTokens: total, reportedCostUsd: 0, estimatedCostUsd: 0,
            metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } },
        } });
        await settleUsageCount(account.id);
    };
    await add(sessions[0]!.id, startMs + day, 3);
    await add(sessions[0]!.id, startMs + 2 * day, 5);
    await add(sessions[1]!.id, startMs + 3 * day, 7);
    return { account, sessions, add };
}

describe('compact Usage activity delivery', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-activity-summary-', initAuth: false });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });
    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.usageEvent.deleteMany(), () => db.usageReport.deleteMany(),
            () => db.session.deleteMany(), () => db.machine.deleteMany(), () => db.account.deleteMany(),
        ]);
    });

    it('conserves mixed reported totals and parts-only floors through repeated reads', async () => {
        const { account, sessions } = await seed();
        await seedCountedUsageEvents({ data: { accountId: account.id, sessionId: sessions[0]!.id,
            externalKey: randomUUID(), observedAt: new Date(startMs + 4 * day), agentId: 'codex',
            source: 'runtime', scope: 'turn_delta', isCumulative: false, inputTokens: 100, outputTokens: 50,
            metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } } } });
        await settleUsageCount(account.id);
        const query = compactQuery();
        const cold = await read(account.id, query);
        const warm = await read(account.id, query);
        expectSameWire(warm.serialized, cold.serialized);
        const result = warm.delivery.results[0];
        if (!result || !('value' in result)) throw new Error('Expected accounting response');
        expect(result.value.totals.tokens.total).toBe(15);
        expect(resolveUsageMeasuredTokens(result.value.totals.tokens)).toEqual({ total: 165, fromParts: true });
        expect(result.value.summary?.execution).toMatchObject({ totalTokens: 165, tokensFromParts: true });
        expect(result.value.sessionIds?.toSorted()).toEqual(sessions.map(session => session.id).sort());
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
        await settleUsageCount(account.id);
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

    it('uses the first instant of the counted quarter when a range edge cuts through it', async () => {
        const { account, sessions, add } = await seed();
        await add(sessions[0]!.id, startMs + 2 * day + 1, 11);
        const wide = compactQuery();
        const expected = await read(account.id, wide);
        expect(total(expected)).toBe(26);
        const narrow = compactQuery({ startMs, endMs: startMs + 2 * day + 1 });
        const narrowed = await read(account.id, narrow);
        // Both day-two observations count at their quarter row's first instant.
        expect(total(narrowed)).toBe(19);
        const expanded = await read(account.id, wide);
        expectSameWire(expanded.serialized, expected.serialized);
    });

    it('preserves retained coverage and totals when a Session is deleted', async () => {
        const { account, sessions } = await seed();
        const query = compactQuery();
        await read(account.id, query);
        await inTx(async tx => {
            const where = { accountId: account.id, sessionId: sessions[0]!.id, observedAt: { gte: new Date(startMs + 2 * day) } };
            const rows = await tx.usageEvent.findMany({ where });
            await tx.usageEvent.deleteMany({ where });
            await noteUsageWritten(tx, account.id, rows);
        });
        await settleUsageCount(account.id);
        const removed = await read(account.id, query);
        expect(total(removed)).toBe(10);
        const policy = readRetentionPolicyFromEnv({});
        const retained = await createUsageEventRetentionRule().run({ policy: { ...policy, enabled: true,
            domains: { ...policy.domains, usageEvents: { mode: 'delete_older_than', days: 1 } } },
            batchSize: 10, maxDeletesPerRulePerRun: 10, dryRun: false, now: new Date(startMs + 4 * day) });
        expect(retained.deleted).toBe(0);
        const remaining = await db.usageEvent.findMany({
            where: { accountId: account.id, sessionId: sessions[0]!.id },
            select: { scope: true },
        });
        expect(remaining).toEqual([{ scope: usageRetentionBoundaryScope }]);
        await settleUsageCount(account.id);
        expect(total(await read(account.id, query))).toBe(7);
        await deleteOwnedSession({ sessionId: sessions[1]!.id, ownerAccountId: account.id, reason: 'user_request' });
        await settleUsageCount(account.id);
        expect(await db.usageEvent.count({ where: { accountId: account.id, sessionId: null } })).toBe(1);
        const detached = await read(account.id, query);
        expect(total(detached)).toBe(7);
        const result = detached.delivery.results[0];
        if (!result || !('value' in result)) throw new Error('Expected detached Usage result');
        expect(result.value.sessionIds).toEqual([sessions[0]!.id]);
        expect(result.value.coverage?.reasons).toContain('incomplete_history');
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
        await settleUsageCount(account.id);
        const query = compactQuery();
        expect(total(await read(account.id, query))).toBe(26);
        expect(await recordUsageEvent(account.id, { ...native, tokens: { ...native.tokens, input: 19, total: 19 },
            cost: { ...native.cost, reportedUsd: 0.5 }, accounting: { ...native.accounting!, status: 'available' } })).toEqual(first);
        expect(await deleteNativeUsageHistory(account.id, { machineId: machine.id, sourceRootKey: subject.sourceRootKey }))
            .toEqual({ ok: true, deletedEventCount: 1 });
        await settleUsageCount(account.id);
        expect(total(await read(account.id, query))).toBe(26);
    });

    it('preserves pre-range cumulative baselines and retained-report bridge transitions', async () => {
        const { account } = await seed();
        const baseline = await db.session.create({ data: { accountId: account.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}' } });
        await seedCountedUsageEvents({ data: [100, 120].map((amount, index) => ({
            accountId: account.id, sessionId: baseline.id, observedAt: new Date(startMs + (index ? 1 : -1) * day),
            agentId: 'codex', modelId: index ? 'new-model' : 'old-model', source: 'runtime',
            scope: 'session_cumulative', isCumulative: true, inputTokens: amount, totalTokens: amount,
            metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } },
        })) });
        await settleUsageCount(account.id);
        const query = compactQuery({ startMs, endMs: Date.now() + day });
        expect(total(await read(account.id, query))).toBe(35);
        const legacy = await db.session.create({ data: { accountId: account.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}' } });
        await seedCountedUsageReport({ data: { accountId: account.id, sessionId: legacy.id, key: 'retained-counter',
            data: { tokens: { total: 100, input: 100 }, cost: { total: 1 } },
            createdAt: new Date(startMs + day), updatedAt: new Date(startMs + 2 * day) } });
        await settleUsageCount(account.id);
        expect(total(await read(account.id, query))).toBe(135);
        expect(await recordLegacyUsageReport({ accountId: account.id, sessionId: legacy.id, key: 'retained-counter',
            tokens: { total: 120, input: 120 }, cost: { total: 1.2 } })).toMatchObject({ ok: true, changed: true });
        await settleUsageCount(account.id);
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
        await settleUsageCount(account.id);
        const query = compactQuery();
        const before = await read(account.id, query);
        expect(total(before)).toBe(18);
        const replay = await recordUsageEvent(account.id, request(2, startMs + 4 * day - 1));
        if (!first.ok || !replay.ok) throw new Error('Expected accepted runtime usage');
        expect(replay.event).toEqual(first.event);
        await settleUsageCount(account.id);
        const corrected = await read(account.id, query);
        expect(corrected.serialized === before.serialized).toBe(false);
        expect(total(corrected)).toBe(18);
    });

    it('ignores Team-only admission changes and admits a source only when it becomes personal usage', async () => {
        const { account, sessions } = await seed();
        const query = compactQuery();
        const original = await read(account.id, query);
        const excluded = await seedCountedUsageEvents({ data: TEAM_CREDENTIAL_ONLY_USAGE_SOURCES.map((source, index) => ({
            accountId: account.id, sessionId: sessions[0]!.id, observedAt: new Date(startMs + (4 + index) * day),
            agentId: 'codex', source, scope: 'turn_delta', requestCount: 1, inputTokens: 900, totalTokens: 900,
        })) });
        await settleUsageCount(account.id);
        const changeSource = async (source: string) => {
            await inTx(async tx => {
                const where = { id: excluded[0]!.id };
                const before = await tx.usageEvent.findUniqueOrThrow({ where });
                const after = await tx.usageEvent.update({ where, data: { source } });
                await noteUsageWritten(tx, account.id, [before, after]);
            });
            await settleUsageCount(account.id);
        };
        const ignored = await read(account.id, query);
        expectSameWire(ignored.serialized, original.serialized);
        await db.usageEvent.updateMany({ where: { accountId: account.id, id: { in: excluded.map(row => row.id) } },
            data: { inputTokens: 1000, totalTokens: 1000, requestCount: 2 } });
        const changedAdmission = await read(account.id, query);
        expectSameWire(changedAdmission.serialized, original.serialized);
        await changeSource('runtime');
        const personal = await read(account.id, query);
        expect(total(personal)).toBe(1015);
        await changeSource(TEAM_CREDENTIAL_ONLY_USAGE_SOURCES[0]);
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
        await settleUsageCount(account.id);
        expect(total(await read(account.id, query))).toBe(135);
        expect(await recordUsageEvent(account.id, request(1, 120, 'epoch-B'))).toEqual(second);
        await settleUsageCount(account.id);
        const corrected = await read(account.id, query);
        expect(total(corrected)).toBe(235);
    });
});
