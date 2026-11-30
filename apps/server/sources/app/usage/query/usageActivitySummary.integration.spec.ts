import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import { UsageAnalyticsQueryBatchRequestSchema, UsageAnalyticsQueryRequestSchema, UsageEventIngestRequestSchema,
    UsageAnalyticsQueryBatchResponseSchema, getUsageAnalyticsQueryRequestKey,
    type UsageAnalyticsQueryRequest, type UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { collectUsageAnalyticsBatchDelivery, projectUsageAnalyticsBatchDelivery } from '@happier-dev/protocol/usage/usageAnalyticsBatchDelivery';
import { projectUsagePageCost } from '@happier-dev/protocol/usage/usageCost';
import { resolveUsageMeasuredTokens } from '@happier-dev/protocol/usage/usageAggregation';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { readUsageActivityProjectionOperand, type UsageActivityProjectionDayFacts,
    type UsageActivityProjectionOperand } from '@happier-dev/protocol/usage/usageActivityProjectionFacts';

import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { recordLegacyUsageReport, recordUsageEvent, deleteNativeUsageHistory } from '../usageWriteService';
import { TEAM_CREDENTIAL_ONLY_USAGE_SOURCES } from '../usageSourceClassifier';
import { readUsageModelPriceCatalog, USAGE_MODEL_PRICE_CACHE_KEY } from '../usageModelPriceCatalog';
import { createUsageEventRetentionRule } from '@/app/retention/rules/usageEventRetentionRule';
import { readRetentionPolicyFromEnv } from '@/app/retention/config/readRetentionPolicyFromEnv';
import { captureUsageAnalyticsBatchInTx, projectUsageAnalyticsBatch } from './readUsageAnalyticsBatch';
import { usageAccountingProjectionKey } from './usageAccountingProjectionKey';
import { readUsageActivitySummaryChunks, readUsageActivitySummaryHead } from './usageActivitySummaryStore';
import { UsageQueryTiming } from './usageQueryTiming';
import type { ScopedUsageReplayFact } from './resolveScopedUsageContributions';
import { usageActivityRoutingKey, usageActivitySubjectKey, usageActivityProjectionDayKey,
    type UsageActivityRoutingHead } from './usageActivitySummaryRouting';

const day = 86_400_000;
const startMs = Date.UTC(2026, 0, 1);
const compactQuery = (range: { startMs?: number; endMs?: number } = { startMs, endMs: startMs + 7 * day }) =>
    UsageAnalyticsQueryRequestSchema.parse({ dateRange: range, granularity: 'day', includeActivity: true,
        activityResolution: 'both', includeSeries: false, includeInsights: false, includeLeaders: false,
        includeMessageStats: false, includeModelTimeline: false, breakdowns: [] });

async function deliver(capture: Awaited<ReturnType<typeof captureUsageAnalyticsBatchInTx>>, query: UsageAnalyticsQueryRequest, timing?: UsageQueryTiming) {
    const input = UsageAnalyticsQueryBatchRequestSchema.parse({ queries: [query], includeContributions: false,
        contributionQueries: [], sessionQueries: [query] });
    const batch = await projectUsageAnalyticsBatch(capture, [query], true, true, timing, input);
    const delivery = collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery(batch, input, false));
    return { capture, delivery, serialized: JSON.stringify(delivery) };
}

async function capture(accountId: string, query: UsageAnalyticsQueryRequest, summary = true) {
    return inReadSnapshot(tx => summary
        ? captureUsageAnalyticsBatchInTx(tx, accountId, [query], undefined,
            { contributionQueries: [], sessionQueries: [query] })
        : captureUsageAnalyticsBatchInTx(tx, accountId, [query]));
}

async function read(accountId: string, query: UsageAnalyticsQueryRequest, summary = true, timing?: UsageQueryTiming) {
    return deliver(await capture(accountId, query, summary), query, timing);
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

async function readWithChunkReads(accountId: string, query: UsageAnalyticsQueryRequest) {
    const chunkReads = { rows: 0, bytes: 0 };
    let linkedHistoryReads = 0;
    const captured = await inReadSnapshot(tx => {
        const projection = tx.usageAccountingProjection;
        // Observe the real persistent boundary; every query executes unchanged against the disposable database.
        const observedProjection = new Proxy(projection, { get(target, key) {
            if (key !== 'findMany') return Reflect.get(target, key);
            return async (args: Prisma.UsageAccountingProjectionFindManyArgs) => {
                const rows = await target.findMany(args);
                chunkReads.rows += rows.length;
                chunkReads.bytes += rows.reduce((sum, row) => sum + Buffer.byteLength(row.payload, 'utf8'), 0);
                return rows;
            };
        } });
        const observedEvents = new Proxy(tx.usageEvent, { get(target, key) {
            if (key !== 'findMany') return Reflect.get(target, key);
            return async (args: Prisma.UsageEventFindManyArgs) => {
                if (args.where?.source && (args.where.sessionId || args.where.OR?.some(branch => typeof branch.sessionId === 'string'))) {
                    linkedHistoryReads++;
                }
                return target.findMany(args);
            };
        } });
        const observedTx = new Proxy(tx, { get(target, key) {
            if (key === 'usageAccountingProjection') return observedProjection;
            if (key === 'usageEvent') return observedEvents;
            return Reflect.get(target, key);
        } });
        return captureUsageAnalyticsBatchInTx(observedTx, accountId, [query], undefined,
            { contributionQueries: [], sessionQueries: [query] });
    });
    return { ...await deliver(captured, query), chunkReads, linkedHistoryReads };
}

async function expectControl(accountId: string, query: UsageAnalyticsQueryRequest) {
    const control = await read(accountId, query, false);
    const actual = await read(accountId, query);
    expectSameWire(actual.serialized, control.serialized);
    return actual;
}

async function readSummaryChunks(accountId: string) {
    return inReadSnapshot(async tx => {
        const rawHead = await readUsageActivitySummaryHead(tx, accountId);
        if (rawHead === null) throw new Error('Expected retained Usage activity manifest');
        const head = JSON.parse(rawHead.payload) as UsageActivityRoutingHead & { format: string };
        expect(head.format).toBe('selective-day-facts');
        const keys = [...head.sourceDays.map(usageActivityRoutingKey), ...head.subjectKeys.map(usageActivitySubjectKey),
            ...head.sessionKeys.map(key => `session:${JSON.stringify(key)}`), ...head.projectionDays.map(usageActivityProjectionDayKey)];
        const chunks = await readUsageActivitySummaryChunks(tx, accountId, keys);
        expect(chunks.size).toBe(keys.length);
        return chunks;
    });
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

describe('compact Usage activity summary read cache', () => {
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

    it('conserves mixed reported totals and parts-only floors through cold and retained warm reads', async () => {
        const { account, sessions } = await seed();
        await db.usageEvent.create({ data: { accountId: account.id, sessionId: sessions[0]!.id,
            externalKey: randomUUID(), observedAt: new Date(startMs + 4 * day), agentId: 'codex',
            source: 'runtime', scope: 'turn_delta', isCumulative: false, inputTokens: 100, outputTokens: 50,
            metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } } } });
        const query = compactQuery();
        const cold = await expectControl(account.id, query);
        const warm = await read(account.id, query);
        expectSameWire(warm.serialized, cold.serialized);
        const result = warm.delivery.results[0];
        if (!result || !('value' in result)) throw new Error('Expected accounting response');
        expect(result.value.totals.tokens.total).toBe(15);
        expect(resolveUsageMeasuredTokens(result.value.totals.tokens)).toEqual({ total: 165, fromParts: true });
        expect(result.value.summary?.execution).toMatchObject({ totalTokens: 165, tokensFromParts: true });
        expect(result.value.summary?.accountingCalendar?.value.periodSummary.totals)
            .toMatchObject({ tokens: 165, tokensFromParts: true });
    });

    it('rebuilds prior-version token measurements instead of reusing a stale warm summary', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const query = compactQuery();
        const control = await read(account.id, query, false);
        const result = control.delivery.results[0];
        if (!result || !('value' in result) || !result.value.coverage) throw new Error('Expected empty accounting coverage');
        // Version 8 predates additive parts-only token totals; retained aggregates must be rebuilt.
        const legacy = { version: 8, format: 'selective-day-facts', queryKey: getUsageAnalyticsQueryRequestKey(query), query,
            subjectCount: 0, sourceDigest: '', response: { ...result.value,
                totals: { ...result.value.totals,
                    tokens: { input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null, total: null },
                    cost: { ...result.value.totals.cost, reportedUsd: null, estimatedUsd: null, invoiceUsd: null, effectiveUsd: undefined } },
                costPresentation: undefined },
            sourceDays: [], subjectKeys: [], sessionKeys: [], sourceCoverage: [], reportSources: [],
            legacyReports: [], projectionDays: [], days: [] };
        const recordKey = createHash('sha256').update(JSON.stringify([
            'usage-activity-summary-v8', account.id, 'actSummary8', 0,
        ])).digest('hex');
        await db.usageAccountingProjection.create({ data: { accountId: account.id, recordKey, kind: 'actSummary8',
            observedAtMs: 0n, validFromMs: 0n, payload: JSON.stringify(legacy) } });
        const actual = await read(account.id, query);
        const projected = actual.delivery.results[0];
        if (!projected || !('value' in projected)) throw new Error('Expected rebuilt empty accounting');
        expect(projected.value.coverage).toMatchObject({ status: 'unknown', reasons: [], sources: [] });
        expect(total(actual)).toBe(0);
        expect(projectUsagePageCost(projected.value, 'auto').amountUsd).toBe(0);
        expectSameWire(actual.serialized, control.serialized);
        const warm = await read(account.id, query);
        expectSameWire(warm.serialized, control.serialized);
        expect(warm.capture.activitySummary?.stats.eventsRead).toBe(0);
    });

    it.each([false, true])('rebuilds interim v14 activity facts (later day changed: %s)', async laterDayChanged => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}' } });
        const earlierDay = startMs + day;
        const laterDay = startMs + 3 * day;
        await writeRuntime(account.id, session.id, earlierDay, 3);
        await writeRuntime(account.id, session.id, laterDay, 5);
        const query = compactQuery();
        await read(account.id, query);

        const raw = await inReadSnapshot(tx => readUsageActivitySummaryHead(tx, account.id));
        if (raw === null) throw new Error('Expected a stored activity head');
        const head: { version: number; response: UsageAnalyticsQueryResponse;
            days: Array<[number, { facts: UsageActivityProjectionDayFacts }]> } = JSON.parse(raw.payload);
        const interimVersion = 14;
        const key = (version: number, kind: string, item: number | string) =>
            usageAccountingProjectionKey([`usage-activity-summary-v${version}`, account.id, kind, item]);
        const headKind = `actSummary${head.version}`;
        const chunkKind = `actChunk${head.version}`;
        const chunkItems = new Map([...await readSummaryChunks(account.id)].map(([item]) => [key(head.version, chunkKind, item), item]));
        const priced = head.response.summary?.pricing?.totals?.groups[0];
        const earlierPriced = head.days.find(([time]) => time === earlierDay)?.[1].facts.pricing.groups[0];
        if (!priced || !earlierPriced) throw new Error('Expected both retained and delivered pricing groups');
        Object.assign(head.response, { agentCostBasis: [{ agentId: 'codex', kinds: ['reported'] }] });
        Object.assign(priced, { agentIds: ['codex'] });
        Object.assign(earlierPriced, { agentIds: ['codex'] });

        // Retain the old head, chunks and witnesses under the same keys the interim writer used.
        const rows = await db.usageAccountingProjection.findMany({ where: { accountId: account.id } });
        await db.usageAccountingProjection.deleteMany({ where: { accountId: account.id } });
        await db.usageAccountingProjection.createMany({ data: rows.map(row => {
            const kind = row.kind.replace(/\d+$/, String(interimVersion));
            const item = row.kind === chunkKind ? chunkItems.get(row.recordKey) : Number(row.observedAtMs);
            if (item === undefined) throw new Error('Expected a key for every retained chunk');
            return { ...row, kind, recordKey: key(interimVersion, kind, item), payload: row.kind === headKind
                ? JSON.stringify({ ...head, version: interimVersion }) : row.payload };
        }) });
        if (laterDayChanged) await db.usageEvent.updateMany({ where: { accountId: account.id, observedAt: new Date(laterDay) },
            data: { inputTokens: 7, totalTokens: 7 } });

        const rebuilt = await readWithChunkReads(account.id, query);
        UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(rebuilt.serialized));
        expect(total(rebuilt)).toBe(laterDayChanged ? 10 : 8);
        expectSameWire(rebuilt.serialized, (await read(account.id, query, false)).serialized);
        expect(rebuilt.capture.activitySummary?.expectedRevision).toBeNull();
        expect(rebuilt.capture.activitySummary?.stats).toMatchObject({ replayedEvents: 2, projectedRows: 2, published: true });
        expect(rebuilt.chunkReads.rows).toBe(0);

        const warm = await readWithChunkReads(account.id, query);
        expectSameWire(warm.serialized, rebuilt.serialized);
        expect(warm.capture.activitySummary?.stats).toMatchObject({ eventsRead: 0, replayedSubjects: 0, replayedEvents: 0, projectedRows: 0 });
        expect(warm.chunkReads.rows).toBe(0);
    });

    it('rebuilds a version 9 legacy Session chunk and only reloads the changed released history', async () => {
        const { account, sessions } = await seed();
        const [legacy, regular] = sessions;
        const query = compactQuery();
        const cutoff = new Date(startMs + 4 * day);
        await db.usageReport.create({ data: { accountId: account.id, sessionId: legacy!.id, key: 'released',
            data: { tokens: { total: 120, input: 120 }, cost: { total: 3 } }, createdAt: cutoff, updatedAt: cutoff } });
        const oldSession = JSON.stringify({ eligibility: { nonLegacyCount: 2, legacyFacts: [] }, bridges: [] });
        const version9Key = (kind: string, item: string | number) =>
            createHash('sha256').update(JSON.stringify(['usage-activity-summary-v9', account.id, kind, item])).digest('hex');
        await db.usageAccountingProjection.createMany({ data: [
            { accountId: account.id, recordKey: version9Key('actSummary9', 0), kind: 'actSummary9',
                observedAtMs: 0n, validFromMs: 0n, payload: JSON.stringify({ version: 9, format: 'selective-day-facts',
                    sessionKeys: [legacy!.id], response: { totals: { tokens: { total: 15 } } } }) },
            { accountId: account.id, recordKey: version9Key('actChunk9', `session:${JSON.stringify(legacy!.id)}`),
                kind: 'actChunk9', observedAtMs: 0n, validFromMs: 0n, payload: oldSession },
        ] });
        const rebuilt = await readWithChunkReads(account.id, query);
        expect(total(rebuilt)).toBe(127);
        expect(rebuilt.capture.activitySummary?.stats).toMatchObject({ published: true });
        expect(rebuilt.linkedHistoryReads).toBe(0);
        const sessionChunks = [...await readSummaryChunks(account.id)].filter(([key]) => key.startsWith('session:'));
        expect(sessionChunks).toHaveLength(1);
        expect(sessionChunks[0]?.[1]).toContain('"modernSubjects"');

        const warm = await readWithChunkReads(account.id, query);
        expect(warm.linkedHistoryReads).toBe(0);
        expect(warm.capture.activitySummary?.stats.replayedSubjects).toBe(0);
        await writeRuntime(account.id, regular!.id, startMs + 2 * day, 13);
        const regularChange = await readWithChunkReads(account.id, query);
        expect(total(regularChange)).toBe(140);
        expect(regularChange.linkedHistoryReads).toBe(0);
        expect(regularChange.capture.activitySummary?.stats.replayedSubjects).toBe(1);

        await writeRuntime(account.id, legacy!.id, startMs + 2 * day, 23);
        const legacyChange = await readWithChunkReads(account.id, query);
        expect(total(legacyChange)).toBe(140);
        expect(legacyChange.linkedHistoryReads).toBe(1);
        expect(legacyChange.capture.activitySummary?.stats.replayedSubjects).toBe(2);
        expectSameWire(legacyChange.serialized, (await read(account.id, query, false)).serialized);
        const warmAgain = await readWithChunkReads(account.id, query);
        expect(warmAgain.linkedHistoryReads).toBe(0);
        expect(warmAgain.capture.activitySummary?.stats.replayedSubjects).toBe(0);
    });

    it('reloads released history for two dirty Sessions in one read', async () => {
        const { account, sessions } = await seed();
        const query = compactQuery();
        const cutoff = new Date(startMs + 4 * day);
        await db.usageReport.createMany({ data: sessions.slice(0, 2).map(session => ({
            accountId: account.id, sessionId: session.id, key: 'released',
            data: { tokens: { total: 120, input: 120 }, cost: { total: 3 } }, createdAt: cutoff, updatedAt: cutoff,
        })) });
        await read(account.id, query);
        for (const session of sessions.slice(0, 2)) await writeRuntime(account.id, session.id, startMs + 2 * day, 23);
        const changed = await readWithChunkReads(account.id, query);
        expectSameWire(changed.serialized, (await read(account.id, query, false)).serialized);
        expect(changed.linkedHistoryReads).toBe(1);
        expect((await readWithChunkReads(account.id, query)).linkedHistoryReads).toBe(0);
    });

    it('preserves unknown-only and mixed measurement totals across cold and warm compact reads', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const query = compactQuery();
        const unknown = UsageEventIngestRequestSchema.parse({ sessionId: session.id, externalKey: 'unknown', observedAt: startMs + 1,
            agentId: 'codex', source: 'runtime', scope: 'turn_delta', isCumulative: false,
            tokens: { input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null, total: null },
            cost: { reportedUsd: null, estimatedUsd: null, invoiceUsd: null, currency: 'USD' },
            metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } } });
        expect(await recordUsageEvent(account.id, unknown)).toMatchObject({ ok: true });
        const cold = await expectControl(account.id, query);
        expect(total(cold)).toBeNull();
        const warm = await read(account.id, query);
        expectSameWire(warm.serialized, cold.serialized);
        expect(warm.capture.activitySummary?.stats.eventsRead).toBe(0);
        await writeRuntime(account.id, session.id, startMs + 2, 10);
        const mixed = await expectControl(account.id, query);
        expect(total(mixed)).toBe(10);
        const result = mixed.delivery.results[0];
        if (!result || !('value' in result)) throw new Error('Expected mixed compact usage');
        expect(result.value.coverage?.status).toBe('partial');
        expectSameWire((await read(account.id, query)).serialized, mixed.serialized);
    });

    it('drops empty Session, subject, routing and day dependencies after their last source is deleted', async () => {
        const { account } = await seed();
        const query = compactQuery();
        await expectControl(account.id, query);
        await db.usageEvent.deleteMany({ where: { accountId: account.id } });
        const empty = await expectControl(account.id, query);
        expect(total(empty)).toBe(0);
        expect((await readSummaryChunks(account.id)).size).toBe(0);
        const head = await inReadSnapshot(tx => readUsageActivitySummaryHead(tx, account.id));
        expect(JSON.parse(head!.payload).sessionKeys).toEqual([]);
        expect(await db.usageAccountingProjection.count({ where: { accountId: account.id,
            kind: { startsWith: 'actChunk' } } })).toBe(0);
    });

    it('characterizes event, chunk and replay counts through an unchanged A to B to A range switch', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        // The observed heavy Account has 5,233 accounting subjects across 33 source days.
        const sessions = Array.from({ length: 5_233 }, () => ({ id: randomUUID(), accountId: account.id,
            tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' }));
        await db.session.createMany({ data: sessions });
        for (let index = 0; index < sessions.length; index += 100) {
            await db.usageEvent.createMany({ data: sessions.slice(index, index + 100).flatMap((session, offset) =>
                [0, 1, 2].map(part => ({ accountId: account.id, sessionId: session.id,
                    observedAt: new Date(startMs + ((index + offset + part * 11) % 33) * day + 1),
                    agentId: 'codex', source: 'runtime', scope: 'turn_delta', totalTokens: 1, inputTokens: 1,
                    metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } } }))) });
        }
        const wide = compactQuery({ startMs: startMs - 57 * day, endMs: startMs + 33 * day });
        const narrow = compactQuery({ startMs: startMs + 26 * day, endMs: startMs + 33 * day });
        const initial = await readWithChunkReads(account.id, wide);
        const switched = await readWithChunkReads(account.id, narrow);
        const returned = await readWithChunkReads(account.id, wide);
        expectSameWire(switched.serialized, (await read(account.id, narrow, false)).serialized);
        expectSameWire(returned.serialized, initial.serialized);
        console.info(JSON.stringify({ boundary: 'activity-range-switch', provider: process.env.HAPPIER_DB_PROVIDER,
            reads: [initial, switched, returned].map(result => ({ stats: result.capture.activitySummary?.stats,
                chunks: result.chunkReads })) }));
        // O2 is characterization only in this wave (Usage orchestrator, 2026-11-09).
        // Canonical output remains the contract; counts inform the combined O2/O4 loaded measurement.
        expect([initial, switched, returned].map(result => ({
            eventsRead: result.capture.activitySummary?.stats.eventsRead,
            replayedSubjects: result.capture.activitySummary?.stats.replayedSubjects,
            replayedEvents: result.capture.activitySummary?.stats.replayedEvents,
            chunksRead: result.chunkReads.rows,
        }))).toEqual([
            { eventsRead: 15_699, replayedSubjects: 5_233, replayedEvents: 15_699, chunksRead: 0 },
            { eventsRead: 15_699, replayedSubjects: 3_329, replayedEvents: 9_987, chunksRead: 0 },
            { eventsRead: 15_699, replayedSubjects: 5_233, replayedEvents: 15_699, chunksRead: 0 },
        ]);
    });

    it('delivers identical cold and warm JSON while unchanged subjects read and replay zero events', async () => {
        const { account } = await seed();
        const query = compactQuery();
        const control = await read(account.id, query, false);
        expect(await db.usageAccountingProjection.count({ where: { accountId: account.id } })).toBe(0);
        const cold = await read(account.id, query);
        expectSameWire(cold.serialized, control.serialized);
        expect(cold.capture.activitySummary?.stats).toMatchObject({ eventsRead: 3, discoveryEventsRead: 3,
            historyEventsRead: 0, subjectCount: 2, replayedSubjects: 2 });
        const warmTiming = new UsageQueryTiming();
        const warm = await read(account.id, query, true, warmTiming);
        expectSameWire(warm.serialized, control.serialized);
        expect(warmTiming.durations.price).toBe(0);
        expect(warm.capture.activitySummary?.stats).toMatchObject({ eventsRead: 0, discoveryEventsRead: 0,
            historyEventsRead: 0, subjectCount: 2,
            replayedSubjects: 0, replayedEvents: 0, tariffCalculations: 0, tariffReuses: 0,
            calendarTargetCalculations: 0, calendarTargetReuses: 0 });
        expect(await db.usageAccountingProjection.count({ where: { accountId: account.id } })).toBeGreaterThan(0);
        const privateCache = await db.usageAccountingProjection.findMany({ where: { accountId: account.id },
            orderBy: { recordKey: 'asc' } });
        const publicQuery = UsageAnalyticsQueryRequestSchema.parse({ ...query, population: 'public_eligible_personal' });
        const publicResult = await expectControl(account.id, publicQuery);
        expect(publicResult.capture.activitySummary).toBeUndefined();
        expect(isDeepStrictEqual(await db.usageAccountingProjection.findMany({ where: { accountId: account.id },
            orderBy: { recordKey: 'asc' } }), privateCache)).toBe(true);
    });

    it('keeps writes raw until the first read and replays only the changed subject for tail and late arrivals', async () => {
        const { account, sessions } = await seed();
        await writeRuntime(account.id, sessions[0]!.id, startMs + 4 * day, 11);
        expect(await db.usageAccountingProjection.count({ where: { accountId: account.id } })).toBe(0);
        const query = compactQuery();
        const captured = await capture(account.id, query);
        expect(await db.usageAccountingProjection.count({ where: { accountId: account.id } })).toBe(0);
        expect(total(await deliver(captured, query))).toBe(26);
        const beforeWrite = await db.usageAccountingProjection.findMany({ where: { accountId: account.id },
            orderBy: { recordKey: 'asc' } });
        await writeRuntime(account.id, sessions[0]!.id, startMs + 5 * day, 13);
        const afterWrite = await db.usageAccountingProjection.findMany({ where: { accountId: account.id },
            orderBy: { recordKey: 'asc' } });
        expect(isDeepStrictEqual(afterWrite, beforeWrite)).toBe(true);
        const tail = await expectControl(account.id, query);
        expect(total(tail)).toBe(39);
        expect(tail.capture.activitySummary?.stats).toMatchObject({ eventsRead: 4, discoveryEventsRead: 1,
            historyEventsRead: 3, replayedSubjects: 1, replayedEvents: 4 });
        await writeRuntime(account.id, sessions[0]!.id, startMs + day / 2, 17);
        const late = await expectControl(account.id, query);
        expect(total(late)).toBe(56);
        expect(late.capture.activitySummary?.stats).toMatchObject({ eventsRead: 5, discoveryEventsRead: 1,
            historyEventsRead: 4, replayedSubjects: 1, replayedEvents: 5 });
        const warm = await expectControl(account.id, query);
        expect(warm.capture.activitySummary?.stats).toMatchObject({ eventsRead: 0, replayedSubjects: 0 });
    });

    it('keeps changed-summary chunk reads and projection work proportional to six changed subjects as unrelated history grows', async () => {
        const changedSubjects = 6;
        const projectedEvents = changedSubjects * 12;
        const results = [];
        for (const { subjectCount, unrelatedDays } of [
            { subjectCount: 120, unrelatedDays: 10 },
            { subjectCount: 5_233, unrelatedDays: 120 },
        ]) {
            const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const sessionIds = Array.from({ length: subjectCount }, () => randomUUID());
            await db.session.createMany({ data: sessionIds.map(id => ({ id, accountId: account.id,
                tag: id, encryptionMode: 'plain', metadata: '{}' })) });
            await db.usageEvent.createMany({ data: sessionIds.flatMap((sessionId, index) =>
                Array.from({ length: index < changedSubjects ? 11 : 1 }, (_, event) => ({
                    accountId: account.id, sessionId, externalKey: randomUUID(),
                    observedAt: new Date(startMs + (index < changedSubjects ? 1 : 3 + index % unrelatedDays) * day + event),
                    agentId: 'codex', source: 'runtime', scope: 'turn_delta', isCumulative: false,
                    inputTokens: 1, totalTokens: 1, reportedCostUsd: 0, estimatedCostUsd: 0,
                    metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } },
                }))) });
            const query = compactQuery({ startMs, endMs: startMs + 125 * day });
            const coldControl = await read(account.id, query, false);
            const cold = await readWithChunkReads(account.id, query);
            expectSameWire(cold.serialized, coldControl.serialized);
            expect(total(cold)).toBe(subjectCount + changedSubjects * 10);
            expect(cold.capture.activitySummary?.stats).toMatchObject({ subjectCount, replayedSubjects: subjectCount });
            const warm = await readWithChunkReads(account.id, query);
            expectSameWire(warm.serialized, coldControl.serialized);
            expect(warm.chunkReads).toEqual({ rows: 0, bytes: 0 });
            expect(warm.capture.activitySummary?.stats).toMatchObject({ replayedSubjects: 0, replayedEvents: 0, projectedRows: 0 });

            const beforeWrite = await db.usageAccountingProjection.findMany({ where: { accountId: account.id },
                orderBy: { recordKey: 'asc' } });
            for (const sessionId of sessionIds.slice(0, changedSubjects)) {
                await writeRuntime(account.id, sessionId, startMs + 2 * day, 1);
            }
            expect(isDeepStrictEqual(await db.usageAccountingProjection.findMany({ where: { accountId: account.id },
                orderBy: { recordKey: 'asc' } }), beforeWrite)).toBe(true);
            const changedControl = await read(account.id, query, false);
            const changed = await readWithChunkReads(account.id, query);
            expectSameWire(changed.serialized, changedControl.serialized);
            expect(total(changed)).toBe(subjectCount + changedSubjects * 11);
            expect(changed.capture.activitySummary?.stats).toMatchObject({ subjectCount,
                eventsRead: projectedEvents, discoveryEventsRead: changedSubjects,
                historyEventsRead: changedSubjects * 11, replayedSubjects: changedSubjects, replayedEvents: projectedEvents });
            const after = await readWithChunkReads(account.id, query);
            expectSameWire(after.serialized, changedControl.serialized);
            expect(after.chunkReads).toEqual({ rows: 0, bytes: 0 });
            expect(after.capture.activitySummary?.stats).toMatchObject({ replayedSubjects: 0, replayedEvents: 0, projectedRows: 0 });
            results.push(changed);
        }
        expect(results[1]!.chunkReads.rows, 'unrelated subjects and days must not add decoded chunks to an active partial read')
            .toBe(results[0]!.chunkReads.rows);
        for (const result of results) {
            expect(result.capture.activitySummary?.stats).toMatchObject({ projectedRows: changedSubjects });
        }
        // Keep the measured cost evidence privacy-safe; never log source rows or delivery bodies.
        console.info('Usage activity changed-read work', JSON.stringify(results.map(result => ({
            subjectCount: result.capture.activitySummary?.stats.subjectCount,
            chunkRowsRead: result.chunkReads.rows, chunkBytesRead: result.chunkReads.bytes,
            projectedRows: result.capture.activitySummary?.stats.projectedRows,
            replayedEvents: result.capture.activitySummary?.stats.replayedEvents,
        }))));
    });

    it('projects only the changed derived day after replaying a subject with unchanged earlier days', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}' } });
        await writeRuntime(account.id, session.id, startMs + day, 3);
        await writeRuntime(account.id, session.id, startMs + 3 * day, 5);
        const query = compactQuery();
        const coldControl = await read(account.id, query, false);
        const cold = await read(account.id, query);
        await db.usageEvent.updateMany({ where: { accountId: account.id,
            observedAt: new Date(startMs + 3 * day) }, data: { inputTokens: 7, totalTokens: 7 } });
        const changedControl = await read(account.id, query, false);
        const changed = await read(account.id, query);
        expect(changed.capture.activitySummary?.stats).toMatchObject({ replayedSubjects: 1,
            replayedEvents: 2, projectedRows: 1 });
        expectSameWire(cold.serialized, coldControl.serialized);
        expectSameWire(changed.serialized, changedControl.serialized);
        const warm = await read(account.id, query);
        expectSameWire(warm.serialized, changedControl.serialized);
        expect(warm.capture.activitySummary?.stats).toMatchObject({ replayedSubjects: 0,
            replayedEvents: 0, projectedRows: 0 });
    });

    it('refreshes a day whose surviving subjects reorder after a source-only peer is removed', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const sessions = await Promise.all([0, 1, 2].map(() => db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
        } })));
        const peerId = randomUUID();
        await db.usageEvent.createMany({ data: [
            { sessionId: sessions[0]!.id, observedAt: startMs + day, createdAt: 1, runtime: 'runtime-X', sequence: 2, inferenceId: 'A' },
            { sessionId: sessions[1]!.id, observedAt: startMs + day, createdAt: 2, runtime: 'runtime-Y', sequence: 1, inferenceId: 'B' },
            { id: peerId, sessionId: sessions[2]!.id, observedAt: startMs + day, createdAt: 3, runtime: 'runtime-X', sequence: 1, inferenceId: 'C' },
            { sessionId: sessions[2]!.id, observedAt: startMs + 2 * day, createdAt: 4, runtime: 'runtime-Z', sequence: 1, inferenceId: 'C' },
        ].map(({ createdAt, observedAt, runtime, sequence, inferenceId, ...identity }) => ({
            ...identity, accountId: account.id, externalKey: randomUUID(),
            observedAt: new Date(observedAt), createdAt: new Date(startMs + createdAt),
            agentId: 'codex', source: 'runtime', scope: 'turn_delta', isCumulative: false,
            inputTokens: 1, totalTokens: 1, reportedCostUsd: 0, estimatedCostUsd: 0,
            metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true,
                inferenceId, runtimeEventOrder: { runtimeIncarnationId: runtime, sequence } } },
        })) });
        const query = compactQuery();
        const coldControl = await read(account.id, query, false);
        const cold = await read(account.id, query);
        await db.usageEvent.delete({ where: { id: peerId } });
        const changedControl = await read(account.id, query, false);
        expect(changedControl.serialized === coldControl.serialized,
            'removing the peer must change the canonical delivery order').toBe(false);
        const changed = await read(account.id, query);
        expect(changed.capture.activitySummary?.stats).toMatchObject({ replayedSubjects: 1, replayedEvents: 1 });
        expectSameWire(cold.serialized, coldControl.serialized);
        expectSameWire(changed.serialized, changedControl.serialized);
        const warm = await read(account.id, query);
        expectSameWire(warm.serialized, changedControl.serialized);
        expect(warm.capture.activitySummary?.stats).toMatchObject({ replayedSubjects: 0, replayedEvents: 0, projectedRows: 0 });
    });

    it('retains compact admitted identity facts and preserves metadata semantics after a partial change', async () => {
        const { account, sessions } = await seed();
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}' } });
        const subject = { kind: 'native', machineId: machine.id,
            agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, sourceRootKey: 'metadata-root',
            nativeSessionKey: 'metadata-native', linkedSessionId: sessions[0]!.id };
        const metadata = {
            usageAccounting: { path: 'runtime', status: 'available', historyComplete: true,
                asOfMs: startMs + 2 * day, nativeSessionId: '  metadata-native  ', counterEpoch: 'epoch-A',
                runtimeEventOrder: { runtimeIncarnationId: 'runtime-A', sequence: 4, diagnostic: true },
                inputIncludesCache: true, outputIncludesReasoning: false, diagnostic: true },
            accountingSubject: { ...subject, diagnostic: true },
            usageAttribution: { v: 1, turnId: 'metadata-turn', source: { kind: 'native', connectedAccount: null,
                accountScope: 'personal' } },
            providerId: 'happier.provider.openrouter/openrouter', providerConnectionId: 'retained-connection', legacyKey: 'retained-key',
            captureOrigin: { retained: true },
        };
        // Historical metadata can be a JSON string; admission owns its normalization.
        await db.usageEvent.updateMany({ where: { accountId: account.id, sessionId: sessions[0]!.id },
            data: { metadata: JSON.stringify(metadata), turnId: metadata.usageAttribution.turnId, modelId: 'metadata-model' } });
        const query = compactQuery();
        const cold = await expectControl(account.id, query);
        expect(total(cold)).toBe(15);
        expect(cold.capture.activitySummary?.stats).toMatchObject({ subjectCount: 2, replayedSubjects: 2, replayedEvents: 3 });
        const warm = await expectControl(account.id, query);
        expect(warm.capture.activitySummary?.stats).toMatchObject({ eventsRead: 0, replayedSubjects: 0 });

        await db.usageEvent.updateMany({ where: { accountId: account.id, sessionId: sessions[1]!.id },
            data: { metadata: { usageAccounting: { path: 'runtime', status: 'unrecognized' },
                accountingSubject: { kind: 'unrecognized' }, captureOrigin: 'metadata-correction' } } });
        const changed = await expectControl(account.id, query);
        expect(changed.serialized === cold.serialized).toBe(false);
        expect(total(changed)).toBe(15);
        expect(changed.capture.activitySummary?.stats).toMatchObject({ eventsRead: 1, discoveryEventsRead: 1,
            historyEventsRead: 0, subjectCount: 2,
            replayedSubjects: 1, replayedEvents: 1 });
        const after = await expectControl(account.id, query);
        expect(after.capture.activitySummary?.stats).toMatchObject({ eventsRead: 0, replayedSubjects: 0 });
        await db.usageEvent.updateMany({ where: { accountId: account.id, sessionId: sessions[1]!.id },
            data: { metadata: { usageAccounting: { path: 'runtime', status: 'unrecognized' },
                accountingSubject: { kind: 'unrecognized' }, captureOrigin: 'diagnostic-only-correction' } } });
        const diagnostic = await expectControl(account.id, query);
        expectSameWire(diagnostic.serialized, after.serialized);
        expect(diagnostic.capture.activitySummary?.stats).toMatchObject({ eventsRead: 1, discoveryEventsRead: 1,
            historyEventsRead: 0, replayedSubjects: 1, replayedEvents: 1 });

        const chunks = await readSummaryChunks(account.id);
        const facts = [...chunks].filter(([key]) => key.startsWith('routing:')).flatMap(([, payload]) =>
            JSON.parse(payload) as Array<{ fact: ScopedUsageReplayFact; fingerprint: string }>);
        expect(facts).toHaveLength(3);
        const retained = facts.filter(row => row.fact.sessionId === sessions[0]!.id);
        expect(retained).toHaveLength(2);
        expect(new Set(retained.map(row => row.fact.subjectKey)).size).toBe(1);
        for (const row of retained) {
            expect(row.fact.runtimeEventOrder).toEqual({ runtimeIncarnationId: 'runtime-A', sequence: 4 });
            expect(row.fingerprint.length).toBeGreaterThan(0);
        }
        // Source bodies are hydrated only for changed subjects; retained indices contain no bodies.
        expect(facts.every(({ fact }) => !Object.hasOwn(fact, 'metadata') && !Object.hasOwn(fact, 'accountingEvidence')
            && !Object.hasOwn(fact, 'tokens') && !Object.hasOwn(fact, 'cost'))).toBe(true);
        expect([...chunks.values()].every(payload => !payload.includes('"captureOrigin"')
            && !payload.includes('"usageAccounting"') && !payload.includes('"accountingEvidence"'))).toBe(true);
        const retainedContributions = [...chunks].filter(([key]) => key.startsWith('day:')).flatMap(([, payload]) =>
            (JSON.parse(payload) as Array<{ operand: UsageActivityProjectionOperand }>)
                .map(row => readUsageActivityProjectionOperand(row.operand)))
            .filter(row => row.sessionId === sessions[0]!.id);
        expect(retainedContributions).toHaveLength(2);
        expect(retainedContributions.every(row => row.providerId === null && row.providerConnectionId === null
            && row.providerAttribution === 'known' && row.providerSource === 'native' && row.connectedAccount === null
            && row.turnId === metadata.usageAttribution.turnId && row.modelId === 'metadata-model')).toBe(true);
    });

    it('omits large arbitrary source metadata from retained facts while preserving cold, warm and partial reads', async () => {
        const { account, sessions } = await seed();
        const diagnosticAttachment = 'preserved diagnostic metadata '.repeat(8192);
        const metadata = { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true },
            diagnosticAttachment };
        await db.usageEvent.updateMany({ where: { accountId: account.id, sessionId: sessions[0]!.id },
            data: { metadata } });
        const query = compactQuery();
        const cold = await expectControl(account.id, query);
        expect(total(cold)).toBe(15);
        const warm = await expectControl(account.id, query);
        expect(warm.capture.activitySummary?.stats).toMatchObject({ eventsRead: 0, replayedSubjects: 0 });
        await db.usageEvent.updateMany({ where: { accountId: account.id, sessionId: sessions[1]!.id },
            data: { metadata: { usageAccounting: { path: 'runtime', status: 'partial', historyComplete: false } } } });
        const changed = await expectControl(account.id, query);
        expect(changed.serialized === cold.serialized).toBe(false);
        expect(changed.capture.activitySummary?.stats).toMatchObject({ eventsRead: 1, replayedSubjects: 1, replayedEvents: 1 });
        const after = await expectControl(account.id, query);
        expect(after.capture.activitySummary?.stats).toMatchObject({ eventsRead: 0, replayedSubjects: 0 });
        const chunks = await readSummaryChunks(account.id);
        expect([...chunks.values()].every(payload => !payload.includes('"diagnosticAttachment"')
            && !payload.includes(diagnosticAttachment))).toBe(true);
    });

    it('rebases an advancing end within its terminal hour without source reads, replay or cache publication', async () => {
        const { account, sessions, add } = await seed();
        const endMs = startMs + 6 * day + 17 * 60_000;
        await add(sessions[0]!.id, endMs - 10_000, 11);
        const query = compactQuery({ startMs, endMs });
        expect(total(await expectControl(account.id, query))).toBe(26);
        const storedBefore = await db.usageAccountingProjection.findMany({ where: { accountId: account.id },
            orderBy: { recordKey: 'asc' } });
        const advanced = await expectControl(account.id, compactQuery({ startMs, endMs: endMs + 60_000 }));
        expect(advanced.capture.activitySummary?.compact).toBeDefined();
        expect(advanced.capture.activitySummary?.stats).toMatchObject({ eventsRead: 0, replayedSubjects: 0, replayedEvents: 0 });
        const storedAfter = await db.usageAccountingProjection.findMany({ where: { accountId: account.id },
            orderBy: { recordKey: 'asc' } });
        expect(isDeepStrictEqual(storedAfter, storedBefore)).toBe(true);

        const crossedHour = await expectControl(account.id, compactQuery({ startMs, endMs: endMs + 60 * 60_000 }));
        expect(crossedHour.capture.activitySummary?.compact).toBeUndefined();
        expect(total(crossedHour)).toBe(26);
    });

    it('preserves complete subject history as the exact end shrinks and expands again', async () => {
        const { account, sessions, add } = await seed();
        await add(sessions[0]!.id, startMs + 2 * day + 1, 11);
        const wide = compactQuery();
        const expected = await expectControl(account.id, wide);
        expect(total(expected)).toBe(26);
        const narrow = compactQuery({ startMs, endMs: startMs + 2 * day + 1 });
        const narrowed = await expectControl(account.id, narrow);
        expect(total(narrowed)).toBe(8);
        const expanded = await expectControl(account.id, wide);
        expectSameWire(expanded.serialized, expected.serialized);
        const warm = await expectControl(account.id, wide);
        expect(warm.capture.activitySummary?.stats).toMatchObject({ eventsRead: 0, replayedSubjects: 0 });
    });

    it('rebuilds deleted and retained subjects and preserves totals after Session SET NULL', async () => {
        const { account, sessions } = await seed();
        const query = compactQuery();
        await expectControl(account.id, query);
        await db.usageEvent.deleteMany({ where: { accountId: account.id, sessionId: sessions[0]!.id,
            observedAt: { gte: new Date(startMs + 2 * day) } } });
        const removed = await expectControl(account.id, query);
        expect(total(removed)).toBe(10);
        expect(removed.capture.activitySummary?.stats).toMatchObject({ replayedSubjects: 1 });
        const policy = readRetentionPolicyFromEnv({});
        const retained = await createUsageEventRetentionRule().run({ policy: { ...policy, enabled: true,
            domains: { ...policy.domains, usageEvents: { mode: 'delete_older_than', days: 1 } } },
            batchSize: 10, maxDeletesPerRulePerRun: 10, dryRun: false, now: new Date(startMs + 4 * day) });
        expect(retained.deleted).toBe(1);
        expect(total(await expectControl(account.id, query))).toBe(7);
        await db.session.delete({ where: { id: sessions[1]!.id } });
        expect(await db.usageEvent.count({ where: { accountId: account.id, sessionId: null } })).toBe(1);
        const detached = await expectControl(account.id, query);
        expect(total(detached)).toBe(7);
        const result = detached.delivery.results[0];
        if (!result || !('value' in result)) throw new Error('Expected detached Usage result');
        expect(result.value.sessionIds).toEqual([]);
        expect(await db.usageAccountingProjection.count({ where: { accountId: account.id } })).toBeGreaterThan(0);
        // These established Account children require explicit deletion; the read cache cascades itself.
        await db.usageEvent.deleteMany({ where: { accountId: account.id } });
        await db.session.deleteMany({ where: { accountId: account.id } });
        await db.account.delete({ where: { id: account.id } });
        expect(await db.usageAccountingProjection.count({ where: { accountId: account.id } })).toBe(0);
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
        expect(total(await expectControl(account.id, query))).toBe(26);
        expect(await recordUsageEvent(account.id, { ...native, tokens: { ...native.tokens, input: 19, total: 19 },
            cost: { ...native.cost, reportedUsd: 0.5 }, accounting: { ...native.accounting!, status: 'available' } })).toEqual(first);
        const settled = await expectControl(account.id, query);
        expect(settled.capture.activitySummary?.stats).toMatchObject({ eventsRead: 2, discoveryEventsRead: 2,
            historyEventsRead: 0, replayedSubjects: 1, replayedEvents: 2 });
        expect(await deleteNativeUsageHistory(account.id, { machineId: machine.id, sourceRootKey: subject.sourceRootKey }))
            .toEqual({ ok: true, deletedEventCount: 1 });
        expect(total(await expectControl(account.id, query))).toBe(26);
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
        expect(total(await expectControl(account.id, query))).toBe(35);
        const legacy = await db.session.create({ data: { accountId: account.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}' } });
        await db.usageReport.create({ data: { accountId: account.id, sessionId: legacy.id, key: 'retained-counter',
            data: { tokens: { total: 100, input: 100 }, cost: { total: 1 } },
            createdAt: new Date(startMs + day), updatedAt: new Date(startMs + 2 * day) } });
        expect(total(await expectControl(account.id, query))).toBe(135);
        expect(await recordLegacyUsageReport({ accountId: account.id, sessionId: legacy.id, key: 'retained-counter',
            tokens: { total: 120, input: 120 }, cost: { total: 1.2 } })).toMatchObject({ ok: true, changed: true });
        expect(total(await expectControl(account.id, query))).toBe(155);
        await writeRuntime(account.id, legacy.id, startMs + 3 * day, 23);
        expect(total(await expectControl(account.id, query))).toBe(155);
        const warm = await expectControl(account.id, query);
        expect(warm.capture.activitySummary?.stats).toMatchObject({ eventsRead: 0, replayedSubjects: 0 });
    });

    it('keeps each captured response coherent when a newer reader persists before an older reader', async () => {
        const { account, sessions } = await seed();
        const query = compactQuery();
        const oldControl = await read(account.id, query, false);
        const older = await capture(account.id, query);
        await writeRuntime(account.id, sessions[0]!.id, startMs + 4 * day, 11);
        const newControl = await read(account.id, query, false);
        const newer = await capture(account.id, query);
        expectSameWire((await deliver(newer, query)).serialized, newControl.serialized);
        expectSameWire((await deliver(older, query)).serialized, oldControl.serialized);
        const warm = await read(account.id, query);
        expectSameWire(warm.serialized, newControl.serialized);
        expect(warm.capture.activitySummary?.stats).toMatchObject({ eventsRead: 0, replayedSubjects: 0 });
    });

    it('uses canonical capture for a rich sibling demand and preserves provider details after an unrelated change', async () => {
        const { account, sessions } = await seed();
        const turnId = 'mixed-demand-turn';
        const connectedAccount = { service: { pluginId: 'acme.accounts', localId: 'native' }, accountId: 'account-A' };
        await db.usageEvent.updateMany({ where: { accountId: account.id, sessionId: sessions[0]!.id },
            data: { turnId, metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true },
                usageAttribution: { v: 1, turnId, source: { kind: 'native', connectedAccount, accountScope: 'personal' } },
                providerId: 'happier.provider.openrouter/openrouter', providerConnectionId: 'legacy-connection',
                captureOrigin: { retained: true } } } });
        const query = compactQuery();
        await expectControl(account.id, query);
        expect((await expectControl(account.id, query)).capture.activitySummary?.stats)
            .toMatchObject({ eventsRead: 0, replayedSubjects: 0 });
        const sibling = UsageAnalyticsQueryRequestSchema.parse({ ...query, includeInsights: true });
        const queries = [sibling, query];
        const input = UsageAnalyticsQueryBatchRequestSchema.parse({ queries, includeContributions: false,
            contributionQueries: [sibling], sessionQueries: [query] });
        const batchRead = async (summary: boolean) => {
            const captured = await inReadSnapshot(tx => captureUsageAnalyticsBatchInTx(tx, account.id, queries,
                undefined, summary ? input : undefined));
            const projected = await projectUsageAnalyticsBatch(captured, queries, true, true, undefined, input);
            const delivery = collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery(projected, input, false));
            return { captured, delivery, serialized: JSON.stringify(delivery) };
        };
        const coldControl = await batchRead(false);
        const cold = await batchRead(true);
        expectSameWire(cold.serialized, coldControl.serialized);
        expect(cold.captured.activitySummary).toBeUndefined();
        const known = cold.delivery.contributionPages?.flatMap(page => page.rows)
            .filter(row => row.sessionId === sessions[0]!.id);
        expect(known?.length).toBeGreaterThan(0);
        expect(known?.every(row => row.providerId === null && row.providerConnectionId === null),
            'captured native attribution replaces fallback Provider dimensions').toBe(true);
        expect(known?.every(row => row.providerAttribution === 'known' && row.providerSource === 'native'),
            'matching captured attribution stays known').toBe(true);
        expect(known?.every(row => row.connectedAccount && sameQualifiedConnectedAccountRef(row.connectedAccount, connectedAccount)),
            'captured Connected Account identity survives delivery').toBe(true);
        await writeRuntime(account.id, sessions[1]!.id, startMs + 4 * day, 11);
        const changedControl = await batchRead(false);
        const changed = await batchRead(true);
        expectSameWire(changed.serialized, changedControl.serialized);
        expect(changed.captured.activitySummary).toBeUndefined();
        expect(isDeepStrictEqual(changed.delivery.contributionPages?.flatMap(page => page.rows)
            .filter(row => row.sessionId === sessions[0]!.id), known)).toBe(true);
    });

    it('moves delayed duplicates to the earliest matching runtime order across a cached day boundary', async () => {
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
        const before = await expectControl(account.id, query);
        expect(total(before)).toBe(18);
        expect(await recordUsageEvent(account.id, request(2, startMs + 4 * day - 1))).toEqual(first);
        const corrected = await expectControl(account.id, query);
        expect(corrected.serialized === before.serialized).toBe(false);
        expect(total(corrected)).toBe(18);
        expect(corrected.capture.activitySummary?.stats).toMatchObject({ eventsRead: 4, discoveryEventsRead: 2,
            historyEventsRead: 2, replayedSubjects: 1, replayedEvents: 3 });
        const warm = await expectControl(account.id, query);
        expect(warm.capture.activitySummary?.stats).toMatchObject({ eventsRead: 0, replayedSubjects: 0 });
    });

    it('ignores Team-only admission changes and admits a source only when it becomes personal usage', async () => {
        const { account, sessions } = await seed();
        const query = compactQuery();
        const original = await expectControl(account.id, query);
        const excluded = await Promise.all(TEAM_CREDENTIAL_ONLY_USAGE_SOURCES.map((source, index) =>
            db.usageEvent.create({ data: { accountId: account.id, sessionId: sessions[0]!.id,
                observedAt: new Date(startMs + (4 + index) * day), agentId: 'codex', source, scope: 'turn_delta',
                requestCount: 1, inputTokens: 900, totalTokens: 900 } })));
        const ignored = await expectControl(account.id, query);
        expectSameWire(ignored.serialized, original.serialized);
        expect(ignored.capture.activitySummary?.stats).toMatchObject({ eventsRead: 0, replayedSubjects: 0 });
        await db.usageEvent.updateMany({ where: { accountId: account.id, id: { in: excluded.map(row => row.id) } },
            data: { inputTokens: 1000, totalTokens: 1000, requestCount: 2 } });
        const changedAdmission = await expectControl(account.id, query);
        expectSameWire(changedAdmission.serialized, original.serialized);
        expect(changedAdmission.capture.activitySummary?.stats).toMatchObject({ eventsRead: 0, replayedSubjects: 0 });
        await db.usageEvent.update({ where: { id: excluded[0]!.id }, data: { source: 'runtime' } });
        const personal = await expectControl(account.id, query);
        expect(total(personal)).toBe(1015);
        expect(personal.capture.activitySummary?.stats).toMatchObject({ eventsRead: 3, discoveryEventsRead: 1,
            historyEventsRead: 2, replayedSubjects: 1, replayedEvents: 3 });
        await db.usageEvent.update({ where: { id: excluded[0]!.id }, data: { source: TEAM_CREDENTIAL_ONLY_USAGE_SOURCES[0] } });
        const excludedAgain = await expectControl(account.id, query);
        expectSameWire(excludedAgain.serialized, original.serialized);
        expect(excludedAgain.capture.activitySummary?.stats).toMatchObject({ eventsRead: 2, discoveryEventsRead: 0,
            historyEventsRead: 2, replayedSubjects: 1, replayedEvents: 2 });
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
        expect(total(await expectControl(account.id, query))).toBe(135);
        expect(await recordUsageEvent(account.id, request(1, 120, 'epoch-B'))).toEqual(second);
        const corrected = await expectControl(account.id, query);
        expect(total(corrected)).toBe(235);
        expect(corrected.capture.activitySummary?.stats).toMatchObject({ eventsRead: 2, discoveryEventsRead: 1,
            historyEventsRead: 1, replayedSubjects: 1, replayedEvents: 2 });
        const warm = await expectControl(account.id, query);
        expect(warm.capture.activitySummary?.stats).toMatchObject({ eventsRead: 0, replayedSubjects: 0 });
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
        }), account.id, queries, undefined, { contributionQueries: [], sessionQueries: [summary] }));
        const captured = await captureMixedBatch();
        expect(captured.activitySummary).toBeDefined();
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

    it('uses the refreshed model price catalog on a warm activity cache without replaying subjects', async () => {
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
        const before = await expectControl(account.id, query);
        await db.simpleCache.update({ where: { key: USAGE_MODEL_PRICE_CACHE_KEY }, data: { value: catalog(3) } });
        const repriced = await expectControl(account.id, query);
        expect(repriced.serialized === before.serialized).toBe(false);
        expect(repriced.capture.activitySummary?.stats).toMatchObject({ eventsRead: 0, replayedSubjects: 0, replayedEvents: 0 });
        const result = repriced.delivery.results[0];
        if (!result || !('value' in result)) throw new Error('Expected repriced compact activity result');
        expect(result.value.totals.cost).toMatchObject({ reportedUsd: 9, estimatedUsd: 7 });
    });

    it('persists repriced checkpoints after mode and same-revision tariff changes, then prices zero on identical reads', async () => {
        const { account, sessions } = await seed();
        process.env.HAPPIER_USAGE_MODEL_PRICE_FETCH_ENABLED = 'true';
        await db.usageEvent.create({ data: { accountId: account.id, sessionId: sessions[0]!.id,
            observedAt: new Date(startMs + 4 * day), agentId: 'codex', modelId: 'summary-reuse-model',
            source: 'runtime', scope: 'turn_delta', inputTokens: 1_000_000, outputTokens: 0, reasoningTokens: 0,
            cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 1_000_000,
            reportedCostUsd: 9, estimatedCostUsd: 7, costSource: 'provider_reported' } });
        const catalog = (inputUsdPerMillion: number) => JSON.stringify({ v: 1,
            models: { 'summary-reuse-model': { inputUsdPerMillion, outputUsdPerMillion: 4 } },
            provenance: { source: 'litellm', origin: 'fetched', asOfMs: 1000,
                revision: 'unchanged-revision', fetchStatus: 'ready' } });
        await db.simpleCache.create({ data: { key: USAGE_MODEL_PRICE_CACHE_KEY, value: catalog(2) } });
        const query = compactQuery({ startMs, endMs: startMs + 7 * day + 1000 });
        await expectControl(account.id, query);
        // Existing v5 heads predate this optional private pricing checkpoint.
        const saved = await inReadSnapshot(tx => readUsageActivitySummaryHead(tx, account.id));
        if (!saved) throw new Error('Expected persisted activity summary');
        const legacyHead: Record<string, unknown> = JSON.parse(saved.payload);
        delete legacyHead.pricingReuse;
        await db.usageAccountingProjection.updateMany({ where: { accountId: account.id, payload: saved.payload },
            data: { payload: JSON.stringify(legacyHead) } });
        const upgradedTiming = new UsageQueryTiming();
        const upgraded = await read(account.id, query, true, upgradedTiming);
        expectSameWire(upgraded.serialized, (await read(account.id, query, false)).serialized);
        expect(upgradedTiming.durations.price).toBeGreaterThan(0);
        expect(upgraded.capture.activitySummary?.stats).toMatchObject({ eventsRead: 0, replayedSubjects: 0, published: true });
        const assertWarm = async (selected: UsageAnalyticsQueryRequest) => {
            const timing = new UsageQueryTiming();
            const result = await read(account.id, selected, true, timing);
            expectSameWire(result.serialized, (await read(account.id, selected, false)).serialized);
            expect(timing.durations.price).toBe(0);
            expect(result.capture.activitySummary?.stats).toMatchObject({ eventsRead: 0, replayedSubjects: 0 });
        };
        await assertWarm(query);
        const api = UsageAnalyticsQueryRequestSchema.parse({ ...query, costMode: 'api_equivalent' });
        const modeTiming = new UsageQueryTiming();
        const modeChanged = await read(account.id, api, true, modeTiming);
        expectSameWire(modeChanged.serialized, (await read(account.id, api, false)).serialized);
        expect(modeTiming.durations.price).toBeGreaterThan(0);
        await assertWarm(api);
        await db.simpleCache.update({ where: { key: USAGE_MODEL_PRICE_CACHE_KEY }, data: { value: catalog(3) } });
        const priceTiming = new UsageQueryTiming();
        const priceChanged = await read(account.id, api, true, priceTiming);
        expectSameWire(priceChanged.serialized, (await read(account.id, api, false)).serialized);
        expect(priceChanged.serialized === modeChanged.serialized).toBe(false);
        expect(priceTiming.durations.price).toBeGreaterThan(0);
        await assertWarm(api);
        const moved = UsageAnalyticsQueryRequestSchema.parse({ ...api,
            dateRange: { ...api.dateRange, endMs: api.dateRange!.endMs! + 1000 } });
        await assertWarm(moved);
    });

    it('calculates tariffs only for changed exact operands and reuses unaffected priced groups', async () => {
        const { account, sessions } = await seed();
        process.env.HAPPIER_USAGE_MODEL_PRICE_FETCH_ENABLED = 'true';
        await db.simpleCache.create({ data: { key: USAGE_MODEL_PRICE_CACHE_KEY, value: JSON.stringify({ v: 1,
            models: { 'selective-price-model': { inputUsdPerMillion: 0.123456789, outputUsdPerMillion: 4 } },
            provenance: { source: 'litellm', origin: 'fetched', asOfMs: 1000,
                revision: 'selective-prices', fetchStatus: 'ready' } }) } });
        for (let index = 0; index < 12; index++) {
            await db.usageEvent.create({ data: { accountId: account.id, sessionId: sessions[index % 2]!.id,
                observedAt: new Date(startMs + index * day + 12 * 3_600_000), agentId: 'codex',
                modelId: 'selective-price-model', source: 'runtime', scope: 'turn_delta',
                inputTokens: (index + 1) * 1_000_000, outputTokens: 0, reasoningTokens: 0,
                cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: (index + 1) * 1_000_000 } });
        }
        const query = UsageAnalyticsQueryRequestSchema.parse({ ...compactQuery({ startMs, endMs: startMs + 14 * day }),
            costMode: 'api_equivalent' });
        const cold = await expectControl(account.id, query);
        const coldCalculations = cold.capture.activitySummary!.stats.tariffCalculations;
        const coldTargetCalculations = cold.capture.activitySummary!.stats.calendarTargetCalculations;
        expect(coldCalculations).toBeGreaterThan(0);
        expect(coldTargetCalculations).toBeGreaterThan(0);
        await db.usageEvent.create({ data: { accountId: account.id, sessionId: sessions[1]!.id,
            observedAt: new Date(startMs + 11 * day + 12 * 3_600_000 + 1000), agentId: 'codex',
            modelId: 'selective-price-model', source: 'runtime', scope: 'turn_delta',
            inputTokens: 500_000, outputTokens: 0, reasoningTokens: 0,
            cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 500_000 } });
        const changed = await expectControl(account.id, query);
        const stats = changed.capture.activitySummary!.stats;
        expect(stats.tariffCalculations).toBeGreaterThan(0);
        expect(stats.tariffCalculations).toBeLessThan(coldCalculations);
        expect(stats.tariffReuses).toBeGreaterThan(0);
        expect(stats.calendarTargetCalculations).toBeGreaterThan(0);
        expect(stats.calendarTargetCalculations).toBeLessThan(coldTargetCalculations);
        expect(stats.calendarTargetReuses).toBeGreaterThan(0);
        const timing = new UsageQueryTiming();
        const warm = await read(account.id, query, true, timing);
        expectSameWire(warm.serialized, changed.serialized);
        expect(warm.capture.activitySummary?.stats.tariffCalculations).toBe(0);
        expect(warm.capture.activitySummary?.stats.calendarTargetCalculations).toBe(0);
        expect(timing.durations.price).toBe(0);
    });

    it.each([{ sessionQueries: undefined }, { sessionQueries: [] }])(
        'keeps the incumbent delivery shape when Session membership is not requested (%j)', async ({ sessionQueries }) => {
        const { account } = await seed();
        const query = compactQuery();
        const input = UsageAnalyticsQueryBatchRequestSchema.parse({ queries: [query], includeContributions: false,
            contributionQueries: [], sessionQueries });
        const batchRead = async (withDemand: boolean) => {
            const captured = await inReadSnapshot(tx => captureUsageAnalyticsBatchInTx(tx, account.id, [query],
                undefined, withDemand ? input : undefined));
            const projected = await projectUsageAnalyticsBatch(captured, [query], true, true, undefined, input);
            return { captured, serialized: JSON.stringify(collectUsageAnalyticsBatchDelivery(
                projectUsageAnalyticsBatchDelivery(projected, input, false))) };
        };
        const control = await batchRead(false);
        for (let index = 0; index < 2; index++) {
            const actual = await batchRead(true);
            expectSameWire(actual.serialized, control.serialized);
            expect(actual.captured.activitySummary).toBeUndefined();
        }
        expect(await db.usageAccountingProjection.count({ where: { accountId: account.id } })).toBe(0);
    });
});
