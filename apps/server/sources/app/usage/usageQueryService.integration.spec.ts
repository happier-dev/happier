import { addUsageMeasurements } from '@happier-dev/protocol/usage/usageAggregation';
import { bundledUsageModelPriceCatalog, estimateUsageModelCost, repriceUsageAnalyticsResponse,
    UsageAnalyticsQueryRequestSchema, UsageEventIngestRequestSchema } from "@happier-dev/protocol";
import { getUsageAnalyticsQueryRequestKey, type UsageAnalyticsQueryRequest } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { readUsageOldestAccountingObservation } from '@happier-dev/protocol/usage/projectUsageQueryDelivery';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { deleteOwnedSession } from '@/app/session/delete/deleteOwnedSession';
import { db } from "@/storage/db";
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { createUsageEventRetentionRule } from '@/app/retention/rules/usageEventRetentionRule';
import { readRetentionPolicyFromEnv } from '@/app/retention/config/readRetentionPolicyFromEnv';
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureUsageAnalyticsBatchInTx, projectUsageAnalyticsBatch } from "./query/readUsageAnalyticsBatch";
import { prepareUsageAnalyticsSnapshot } from './query/projectUsageAnalyticsPopulation';
import { captureUsageAnalyticsInTx, projectUsageAnalytics, queryUsageAnalytics } from "./usageQueryService";
import { saveNativeUsageSourceCoverage } from './nativeUsageSourceCoverage';
import { deleteNativeUsageHistory, recordLegacyUsageReport, recordNativeUsageEventBatch, recordUsageEvent } from "./usageWriteService";

async function createUsageOwner(label: string): Promise<{ accountId: string; sessionId: string }> {
    const account = await db.account.create({
        data: { publicKey: `pk-usage-query-${label}` },
        select: { id: true },
    });
    const session = await db.session.create({
        data: {
            accountId: account.id,
            tag: `usage-query-${label}`,
            encryptionMode: "e2ee",
            metadata: "ciphertext",
        },
        select: { id: true },
    });
    return { accountId: account.id, sessionId: session.id };
}

function buildUsageEvent(params: Readonly<{
    accountId: string;
    sessionId: string;
    observedAt: string;
    scope: "turn_delta" | "session_cumulative" | "session_final";
    totalTokens: number;
}>) {
    return {
        accountId: params.accountId,
        sessionId: params.sessionId,
        observedAt: new Date(params.observedAt),
        agentId: "codex",
        modelId: "gpt-5.4-mini",
        source: "codex_app_server",
        scope: params.scope,
        isCumulative: params.scope !== "turn_delta",
        // This fixture measures input-only usage, including zero in the other categories.
        inputTokens: params.totalTokens,
        outputTokens: 0,
        reasoningTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: params.totalTokens,
        estimatedCostUsd: params.totalTokens / 1_000,
        costSource: "pricing_estimate",
    };
}

async function querySession(
    accountId: string,
    sessionId: string,
    overrides: Readonly<Record<string, unknown>> = {},
) {
    return await queryUsageAnalytics(accountId, UsageAnalyticsQueryRequestSchema.parse({
        filters: { sessionIds: [sessionId] },
        granularity: "day",
        includeSeries: true,
        includePriceCatalog: true,
        ...overrides,
    }));
}

describe("usageQueryService scoped aggregation", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-usage-query-", initAuth: false });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    it.each(['single', 'batch'] as const)('attributes only the claimed Claude native Session through %s ingest', async ingest => {
        const { accountId, sessionId } = await createUsageOwner('claude-native-link');
        const machine = await db.machine.create({ data: { id: 'claude-native-link-machine', accountId, metadata: '{}' } });
        const externalIdentityTag = `direct:v1:${'a'.repeat(64)}`;
        await db.session.update({ where: { id: sessionId }, data: { externalIdentityTag } });
        const foreign = await createUsageOwner('foreign-claude-native-link');
        const foreignTag = `direct:v1:${'c'.repeat(64)}`;
        await db.session.update({ where: { id: foreign.sessionId }, data: { externalIdentityTag: foreignTag } });

        const base = {
            observedAt: Date.UTC(2026, 0, 1), agentId: 'claude', source: 'claude-native', scope: 'turn_delta',
            isCumulative: false, tokens: { input: 5, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 5 },
            cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
        } as const;
        const links = [
            { sessionId, externalIdentityTag },
            { sessionId, externalIdentityTag: `direct:v1:${'b'.repeat(64)}` },
            { sessionId: foreign.sessionId, externalIdentityTag: foreignTag },
        ];
        const events = links.map((nativeSessionLink, index) => {
            const subject = { kind: 'native' as const, machineId: machine.id,
                agent: { pluginId: 'happier.agent.claude', localId: 'claude' },
                sourceRootKey: 'fixture-root', nativeSessionKey: `fixture-session-${index}` };
            const event = UsageEventIngestRequestSchema.parse({ ...base, subject,
                nativeSessionLink, externalKey: `fixture-event-${index}` });
            return { ...event, subject };
        });
        const newLinkedUsage = [{ sessionId, observedAt: base.observedAt, turnId: undefined }];
        const receipts = [];
        if (ingest === 'batch') {
            expect(await recordNativeUsageEventBatch(accountId, events, () => false, events.length))
                .toEqual({ acknowledgedCount: events.length, newLinkedUsage });
        } else {
            for (const event of events) receipts.push(await recordUsageEvent(accountId, event));
        }

        const rows = await db.usageEvent.findMany({
            where: { accountId }, orderBy: { externalKey: 'asc' },
            select: { id: true, createdAt: true, externalKey: true, sessionId: true },
        });
        expect(rows.map(({ externalKey, sessionId }) => ({ externalKey, sessionId }))).toEqual([
            { externalKey: 'fixture-event-0', sessionId },
            { externalKey: 'fixture-event-1', sessionId: null },
            { externalKey: 'fixture-event-2', sessionId: null },
        ]);
        if (ingest === 'single') {
            expect(receipts).toEqual(rows.map(({ id, createdAt, sessionId: linkedSessionId }) => ({
                ok: true, event: { id, createdAt }, ...(linkedSessionId === sessionId ? { newLinkedUsage } : {}),
            })));
        }
        expect(await db.usageEvent.count({
            where: { OR: [{ accountId: foreign.accountId }, { sessionId: foreign.sessionId }] },
        })).toBe(0);
    });

    it('refuses an explicit native link to another Account and keeps its usage private', async () => {
        const owner = await createUsageOwner('native-link-owner');
        const requester = await createUsageOwner('native-link-requester');
        const externalIdentityTag = `direct:v1:${'d'.repeat(64)}`;
        await db.session.update({ where: { id: owner.sessionId }, data: { externalIdentityTag } });

        const nativeSessionLink = { sessionId: owner.sessionId, externalIdentityTag };
        const buildLinkedEvent = async (accountId: string, label: string, linkedSessionId?: string) => {
            const machine = await db.machine.create({ data: { id: `native-link-${label}`, accountId, metadata: '{}' } });
            return UsageEventIngestRequestSchema.parse({
                agentId: 'claude', source: 'claude-native', observedAt: Date.UTC(2026, 0, 1),
                scope: 'turn_delta', isCumulative: false, externalKey: `native-link-${label}`,
                subject: { kind: 'native', machineId: machine.id,
                    agent: { pluginId: 'happier.agent.claude', localId: 'claude' },
                    sourceRootKey: 'fixture-root', nativeSessionKey: 'fixture-session', linkedSessionId },
                nativeSessionLink,
                tokens: { input: 5, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 5 },
                cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
            });
        };

        const ownedEvent = await buildLinkedEvent(owner.accountId, 'owner');
        expect(await recordUsageEvent(owner.accountId, ownedEvent)).toMatchObject({ ok: true });
        expect((await querySession(owner.accountId, owner.sessionId)).totals).toMatchObject({
            eventCount: 1, tokens: { total: 5 },
        });

        const foreignEvent = await buildLinkedEvent(requester.accountId, 'requester', owner.sessionId);
        expect(await recordUsageEvent(requester.accountId, foreignEvent)).toEqual({
            ok: false, error: 'native-link-not-found',
        });
        expect((await querySession(requester.accountId, owner.sessionId)).totals).toMatchObject({
            eventCount: 0, tokens: { total: 0 },
        });
        expect(await db.usageEvent.count({ where: { accountId: requester.accountId } })).toBe(0);
        expect((await querySession(owner.accountId, owner.sessionId)).totals).toMatchObject({
            eventCount: 1, tokens: { total: 5 },
        });
    });

    beforeEach(() => {
        harness.resetEnv();
    });

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.simpleCache.deleteMany({ where: { key: 'usage:model-price-catalog:v1' } }),
            () => db.usageEvent.deleteMany(),
            () => db.usageReport.deleteMany(),
            () => db.session.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('keeps measured totals with partial coverage beside unknown events, and preserves unknown-only child usage', async () => {
        const owner = await createUsageOwner('unknown-measurements');
        const child = await db.session.create({ data: { accountId: owner.accountId, tag: 'unknown-child',
            encryptionMode: 'plain', metadata: '{}' } });
        const unknownTokens = { input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null, total: null };
        for (const [index, sessionId] of [owner.sessionId, owner.sessionId, child.id].entries()) {
            const unknown = index !== 0;
            const request = UsageEventIngestRequestSchema.parse({ sessionId, externalKey: `unknown-event-${index}`,
                observedAt: 100 + index, source: 'runtime', scope: 'turn_delta', isCumulative: false,
                agentId: 'codex', modelId: 'unpriced-test-model', turnId: `turn-${index}`,
                tokens: unknown ? unknownTokens : { input: 8, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 10 },
                cost: { reportedUsd: unknown ? null : 0.25, estimatedUsd: null, invoiceUsd: null,
                    costSource: unknown ? 'none' : 'provider_reported', currency: 'USD' },
                metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } } });
            expect(await recordUsageEvent(owner.accountId, request)).toMatchObject({ ok: true });
        }
        const mixed = await querySession(owner.accountId, owner.sessionId);
        expect(mixed.totals.tokens.total).toBe(10);
        expect(mixed.coverage?.status).toBe('partial');
        expect(mixed.coverage?.reasons).toContain('unknown_token_categories');
        const unknown = await querySession(owner.accountId, child.id);
        expect(unknown.totals.tokens).toEqual(unknownTokens);
        expect(unknown.totals.cost.reportedUsd).toBeNull();
        expect(unknown.contributions).toHaveLength(1);
        expect(unknown.contributions?.[0]?.sessionId).toBe(child.id);
        expect(unknown.coverage?.status).toBe('partial');
        const account = await queryUsageAnalytics(owner.accountId, UsageAnalyticsQueryRequestSchema.parse({}));
        expect(account.totals.tokens.total).toBe(10);
        expect(account.contributions).toHaveLength(3);
    });

    it('hydrates admitted subjects and retains legacy bridges across bounded ranges', async () => {
        const owner = await createUsageOwner('thin-history');
        const bridged = await db.session.create({ data: { accountId: owner.accountId, tag: 'thin-history-bridge',
            encryptionMode: 'e2ee', metadata: 'ciphertext' } });
        await db.usageEvent.createMany({ data: [
            ...Array.from({ length: 128 }, (_, index) => ({
                ...buildUsageEvent({ ...owner, observedAt: new Date(50).toISOString(), scope: 'turn_delta', totalTokens: 10 }),
                sessionId: null, source: 'historical-only', machineId: `history-${index}`,
                metadata: { usageAccounting: { path: 'native', status: 'unsupported', historyComplete: false,
                    nativeSessionId: `history-${index}`, asOfMs: 50 } },
            })),
            ...[50, 150].map((at, index) => ({
                ...buildUsageEvent({ ...owner, observedAt: new Date(at).toISOString(), scope: 'session_cumulative', totalTokens: index ? 120 : 100 }),
                source: index ? 'runtime' : 'baseline', modelId: index ? 'new-model' : 'old-model',
                metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } },
            })),
            { ...buildUsageEvent({ accountId: owner.accountId, sessionId: bridged.id, observedAt: new Date(50).toISOString(),
                scope: 'turn_delta', totalTokens: 7 }), source: 'legacy_usage_report', metadata: { legacyKey: 'bridge' } },
        ] });
        await db.usageReport.create({ data: { accountId: owner.accountId, sessionId: bridged.id, key: 'bridge',
            data: { tokens: { total: 99 }, cost: { total: 1 } }, createdAt: new Date(50), updatedAt: new Date(150) } });
        const request = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 100, endMs: 200 },
            includeSeries: true, includeActivity: true, breakdowns: ['source', 'model', 'machine'] });
        const requests = [request,
            UsageAnalyticsQueryRequestSchema.parse({ ...request, filters: { sources: ['runtime'] } }),
            UsageAnalyticsQueryRequestSchema.parse({ ...request, filters: { sources: ['historical-only'] } }),
            UsageAnalyticsQueryRequestSchema.parse({ ...request, filters: { execution: 'happier' } }),
            UsageAnalyticsQueryRequestSchema.parse({ ...request, population: 'public_eligible_personal' }),
            UsageAnalyticsQueryRequestSchema.parse({ ...request, dateRange: { startMs: 300, endMs: 400 } }),
            UsageAnalyticsQueryRequestSchema.parse({ ...request, dateRange: { startMs: 100, endMs: 150 } }),
        ];
        const allHistory = UsageAnalyticsQueryRequestSchema.parse({ ...request, dateRange: { endMs: 400 } });
        const baseline = await inTx(tx => captureUsageAnalyticsInTx(tx, owner.accountId, allHistory), { readOnly: true });
        const scalar = await inTx(tx => captureUsageAnalyticsInTx(tx, owner.accountId, request), { readOnly: true });
        const batch = await inTx(tx => captureUsageAnalyticsBatchInTx(tx, owner.accountId, requests), { readOnly: true });
        for (const query of requests) {
            const full = { ...baseline, rows: baseline.rows.filter(row => row.observedAt.getTime() < query.dateRange!.endMs!) };
            const expected = projectUsageAnalytics(full, query);
            const captured = batch.snapshots.get(getUsageAnalyticsQueryRequestKey(query))!;
            expect(JSON.stringify(projectUsageAnalytics(captured, query))).toBe(JSON.stringify(expected));
        }
        const projected = projectUsageAnalytics(scalar, request);
        expect(projected.totals.tokens.total).toBe(20);
        expect(projected.coverage?.sources.some(source => source.source === 'historical-only')).toBe(false);
        expect(projected.coverage?.sources).toContainEqual(expect.objectContaining({ source: 'baseline', eventCount: 1 }));
        expect(projected.coverage?.reasons).toContain('incomplete_history');
        expect(prepareUsageAnalyticsSnapshot(scalar, request).rows, 'post-commit body normalization scales with selected fold history').toHaveLength(2);
        expect(prepareUsageAnalyticsSnapshot(batch.snapshots.get(getUsageAnalyticsQueryRequestKey(request))!, request).rows).toHaveLength(2);
        const mixed = await inTx(tx => captureUsageAnalyticsBatchInTx(tx, owner.accountId, [request, allHistory]), { readOnly: true });
        expect(mixed.snapshots.get(getUsageAnalyticsQueryRequestKey(allHistory))!.rows).toHaveLength(baseline.rows.length);
        expect(JSON.stringify(projectUsageAnalytics(mixed.snapshots.get(getUsageAnalyticsQueryRequestKey(allHistory))!, allHistory)))
            .toBe(JSON.stringify(projectUsageAnalytics(baseline, allHistory)));
    });

    it('chooses the same equal-time coverage witness after SQLite native compatibility lookup', async () => {
        const owner = await createUsageOwner('coverage-witness-tie');
        const observation = (time: number) => ({
            ...buildUsageEvent({ ...owner, observedAt: new Date(time).toISOString(), scope: 'turn_delta', totalTokens: 1 }),
            createdAt: new Date(time),
        });
        await db.usageEvent.createMany({ data: [
            { ...observation(150), id: `${owner.sessionId}-c`, source: 'other',
                metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true, asOfMs: 155 } } },
            { ...observation(150), id: `${owner.sessionId}-b`, source: 'preferred',
                metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true, asOfMs: 155 } } },
            { ...observation(160), id: `${owner.sessionId}-a`, source: 'other',
                metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true, asOfMs: 155 } } },
            { ...observation(170), id: `${owner.sessionId}-d`, source: 'native',
                metadata: { usageAccounting: { path: 'native', status: 'available', nativeSessionId: 'native-thread', asOfMs: 175 } } },
        ] });
        const result = await queryUsageAnalytics(owner.accountId,
            UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 100, endMs: 200 } }));
        expect(result.coverage?.sources.map(({ source, eventCount }) => ({ source, eventCount }))).toEqual([
            { source: 'preferred', eventCount: 1 }, { source: 'other', eventCount: 2 }, { source: 'native', eventCount: 1 },
        ]);
        expect(readUsageOldestAccountingObservation(result)).toEqual({ source: 'preferred', asOfMs: 155 });
    });

    it('defers full Usage body normalization until its two-phase capture has committed', async () => {
        const owner = await createUsageOwner('fair-thin-history');
        await db.usageEvent.createMany({ data: [150, 160, 170].map((at, index) => ({
            ...buildUsageEvent({ ...owner, observedAt: new Date(at).toISOString(), scope: 'turn_delta', totalTokens: index + 1 }),
            metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } },
        })) });
        const request = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 100, endMs: 200 } });
        const baseline = await inTx(tx => captureUsageAnalyticsInTx(tx, owner.accountId, request), { readOnly: true });
        let captureOpen = false;
        const observed = new Set<unknown>();
        const observedDuringCapture: boolean[] = [];
        const captured = await inTx(async tx => {
            captureOpen = true;
            return captureUsageAnalyticsInTx(new Proxy(tx, {
                get(target, property, receiver) {
                    if (property !== 'usageEvent') return Reflect.get(target, property, receiver);
                    return new Proxy(target.usageEvent, {
                        get(delegate, method, delegateReceiver) {
                            if (method !== 'findMany') return Reflect.get(delegate, method, delegateReceiver);
                            // Option A selects from thin evidence inside the snapshot; body accounting stays after commit.
                            return async (...args: unknown[]) => {
                                const rows: unknown = await Reflect.apply(Reflect.get(delegate, method), delegate, args);
                                if (Array.isArray(rows)) for (const row of rows) {
                                    if (!Object.hasOwn(row, 'totalTokens')) continue;
                                    const totalTokens: unknown = Reflect.get(row, 'totalTokens');
                                    const id: unknown = Reflect.get(row, 'id');
                                    Object.defineProperty(row, 'totalTokens', { enumerable: true, get() {
                                        if (!observed.has(id)) {
                                            observed.add(id);
                                            observedDuringCapture.push(captureOpen);
                                        }
                                        return totalTokens;
                                    } });
                                }
                                return rows;
                            };
                        },
                    });
                },
            }), owner.accountId, request);
        }, { readOnly: true });
        captureOpen = false;
        expect(observedDuringCapture, 'full body normalization waits for commit; subject selection uses thin evidence').toEqual([]);
        expect(JSON.stringify(projectUsageAnalytics(captured, request))).toBe(JSON.stringify(projectUsageAnalytics(baseline, request)));
        expect(observedDuringCapture).toEqual([false, false, false]);
        expect(projectUsageAnalytics(captured, request).totals.tokens.total).toBe(6);
    });

    it('hydrates complete demanded subjects only, preserving native competitors, baselines and historical coverage', async () => {
        const owner = await createUsageOwner('demanded-subjects');
        const subject = { kind: 'native', machineId: 'machine', agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
            sourceRootKey: 'root', nativeSessionKey: 'selected', linkedSessionId: owner.sessionId };
        await db.usageEvent.createMany({ data: [
            ...[50, 150, 160].map((at, index) => ({
                ...buildUsageEvent({ ...owner, observedAt: new Date(at).toISOString(), scope: 'session_cumulative',
                    totalTokens: [100, 120, 125][index]! }),
                id: `demand-selected-${index}`, sessionId: index === 2 ? null : owner.sessionId,
                source: index === 2 ? 'native' : 'runtime', modelId: index === 0 ? 'old-model' : 'new-model',
                metadata: { accountingSubject: subject, usageAccounting: { path: index === 2 ? 'native' : 'runtime',
                    status: 'available', historyComplete: true } },
            })),
            // Live QA's seven-day population has 891 subjects; unrelated activity must not widen body demand.
            ...Array.from({ length: 890 }, (_, index) => ({
                ...buildUsageEvent({ ...owner, observedAt: new Date(150).toISOString(), scope: 'turn_delta', totalTokens: 3 }),
                sessionId: null, source: 'unrelated', modelId: 'unrelated-model',
                metadata: { usageAccounting: { path: 'native', nativeSessionId: `unrelated-${index}`,
                    status: 'unsupported', historyComplete: false } },
            })),
        ] });
        const all = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { endMs: 200 }, includeSeries: true });
        const baseline = await inTx(tx => captureUsageAnalyticsInTx(tx, owner.accountId, all), { readOnly: true });
        const queries = [
            { ...all, dateRange: { startMs: 100, endMs: 200 }, filters: { sessionIds: [owner.sessionId] } },
            { ...all, dateRange: { startMs: 100, endMs: 200 }, filters: { modelIds: ['new-model'] } },
            { ...all, dateRange: { startMs: 100, endMs: 200 }, filters: { modelIds: ['unknown'] } },
            { ...all, filters: { sessionIds: [owner.sessionId] } },
        ].map(query => UsageAnalyticsQueryRequestSchema.parse(query));
        for (const query of queries) {
            const captured = await inTx(tx => captureUsageAnalyticsInTx(tx, owner.accountId, query), { readOnly: true });
            const prepared = prepareUsageAnalyticsSnapshot(captured, query);
            expect(prepared.rows.map(row => row.id).sort(), 'hydrate the whole selected subject after commit, including its outside/native competitor')
                .toEqual(['demand-selected-0', 'demand-selected-1', 'demand-selected-2']);
            const projected = projectUsageAnalytics(captured, query);
            expect(JSON.stringify(projected)).toBe(JSON.stringify(projectUsageAnalytics(baseline, query)));
            const model = query.filters?.modelIds?.[0];
            if (model !== undefined) {
                // Complete cumulative evidence attributes the admitted residual to its witnessed model.
                expect(projected.totals.tokens.total).toBe(model === 'new-model' ? 25 : 0);
            }
            expect(prepared.evidenceRows?.length, 'thin historical coverage remains available').toBe(893);
        }
    });

    it('stops a closed reader before normalizing historical evidence', async () => {
        const owner = await createUsageOwner('closed-thin-history');
        await db.usageEvent.createMany({ data: buildUsageEvent({ ...owner,
            observedAt: new Date(50).toISOString(), scope: 'turn_delta', totalTokens: 10 }) });
        let metadataReads = 0;
        const request = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 100, endMs: 200 } });
        await expect(inTx(tx => captureUsageAnalyticsInTx(new Proxy(tx, {
            get(target, property, receiver) {
                if (property !== 'usageEvent') return Reflect.get(target, property, receiver);
                return new Proxy(target.usageEvent, {
                    get(delegate, method, delegateReceiver) {
                        if (method !== 'findMany') return Reflect.get(delegate, method, delegateReceiver);
                        // Observe real DB results at the storage boundary; normalization remains real.
                        return async (...args: unknown[]) => {
                            const rows: unknown = await Reflect.apply(Reflect.get(delegate, method), delegate, args);
                            if (Array.isArray(rows)) for (const row of rows) {
                                const metadata: unknown = Reflect.get(row, 'metadata');
                                Object.defineProperty(row, 'metadata', { enumerable: true,
                                    get() { metadataReads++; return metadata; } });
                            }
                            return rows;
                        };
                    },
                });
            },
        }), owner.accountId, request, () => true), { readOnly: true })).rejects.toThrow('Usage reader closed');
        expect(metadataReads, 'closed readers release storage results before metadata parsing').toBe(0);
    });

    it('excludes only known Team requests after reconciliation, without admitting mixed-Session evidence', async () => {
        const owner = await createUsageOwner('public-population');
        const rows = [
            { at: 0, tokens: 100, scope: 'session_cumulative', turnId: null, accountScope: undefined, team: false },
            { at: 110, tokens: 10, scope: 'turn_delta', turnId: 'personal', accountScope: 'personal', team: false },
            { at: 120, tokens: 20, scope: 'turn_delta', turnId: 'workspace', accountScope: 'workspace', team: false },
            { at: 130, tokens: 30, scope: 'turn_delta', turnId: 'unknown', accountScope: undefined, team: false },
            { at: 140, tokens: 40, scope: 'turn_delta', turnId: 'team-credential', accountScope: 'personal', team: true },
            { at: 200, tokens: 250, scope: 'session_cumulative', turnId: null, accountScope: undefined, team: false },
        ] as const;
        await db.usageEvent.createMany({ data: rows.map(row => ({
            ...buildUsageEvent({ ...owner, observedAt: new Date(row.at).toISOString(), scope: row.scope, totalTokens: row.tokens }),
            turnId: row.turnId, source: row.turnId ?? 'counter',
            teamCredentialActorAccountId: row.team ? owner.accountId : null,
            metadata: {
                usageAccounting: { path: 'runtime', status: 'available', historyComplete: true },
                ...(row.accountScope ? { usageAttribution: { v: 1, turnId: row.turnId,
                    source: { kind: 'native', connectedAccount: null, accountScope: row.accountScope } } } : {}),
            },
        })) });
        await db.sessionMessage.createMany({ data: [115, 125].map((at, index) => ({
            sessionId: owner.sessionId, seq: index + 1, content: { t: 'encrypted', c: 'ciphertext' }, createdAt: new Date(at),
        })) });
        const clauses = { dateRange: { startMs: 100, endMs: 300 }, breakdowns: ['source'],
            includeActivity: true, includeLeaders: true, includeModelTimeline: true, includeMessageStats: true, includeInsights: true };
        const ordinary = await querySession(owner.accountId, owner.sessionId, clauses);
        expect(ordinary.totals.tokens.total).toBe(150);
        expect(ordinary.messageStats?.messageCount).toBe(2);
        const admitted = await querySession(owner.accountId, owner.sessionId, { ...clauses, population: 'public_eligible_personal' });
        expect(admitted.totals.tokens.total).toBe(90);
        expect(admitted.series?.reduce<number | null>((sum, row) => addUsageMeasurements(sum, row.tokens.total), null)).toBe(90);
        expect(admitted.contributions?.map(row => row.turnId)).toEqual(['personal', 'unknown', null]);
        expect(admitted.breakdowns?.source?.map(row => row.key)).toEqual(['counter', 'unknown', 'personal']);
        expect(admitted.coverage?.sources.map(row => row.source)).toEqual(['personal', 'unknown', 'counter']);
        expect(admitted.coverage?.reasons).not.toContain('incomplete_history');
        expect(admitted.activity?.calendarDays?.[0]?.eventCount).toBe(3);
        // A Session can contain both admitted and excluded requests. Whole-Session
        // message counts cannot establish public exact-request detail membership.
        expect(admitted.messageStats).toBeUndefined();
        expect(admitted.insights).toBeUndefined();
    });

    it("counts real messages only within their Account, publication ceiling and half-open query range", async () => {
        const owner = await createUsageOwner("message-publication");
        const partial = await db.session.create({ data: {
            accountId: owner.accountId, tag: "message-partial", encryptionMode: "e2ee", metadata: "ciphertext",
            currentStorageState: "server_partial", acceptedThroughServerSeq: 4, seq: 5,
        } });
        const foreign = await createUsageOwner("message-foreign");
        await db.session.update({ where: { id: owner.sessionId }, data: { currentStorageState: "hosted" } });
        await db.usageEvent.createMany({ data: [
            owner,
            { accountId: owner.accountId, sessionId: partial.id },
            foreign,
        ].map(subject => buildUsageEvent({ ...subject, observedAt: "1970-01-01T00:00:00.150Z",
            scope: "turn_delta", totalTokens: 1 })) });
        await db.sessionMessage.createMany({ data: [
            { sessionId: owner.sessionId, seq: 1, at: 100 },
            { sessionId: owner.sessionId, seq: 2, at: 200 },
            { sessionId: partial.id, seq: 1, at: 100 },
            { sessionId: partial.id, seq: 2, at: 150 },
            { sessionId: partial.id, seq: 3, at: 90 },
            { sessionId: partial.id, seq: 4, at: 199 },
            { sessionId: partial.id, seq: 5, at: 150 },
            { sessionId: foreign.sessionId, seq: 1, at: 150 },
        ].map(({ at, ...row }) => ({ ...row, content: { t: "encrypted", c: "ciphertext" }, createdAt: new Date(at) })) });
        const request = UsageAnalyticsQueryRequestSchema.parse({ includeMessageStats: true,
            dateRange: { startMs: 100, endMs: 200 },
            filters: { sessionIds: [owner.sessionId, partial.id, foreign.sessionId] },
        });
        const result = await queryUsageAnalytics(owner.accountId, request);
        expect(result.messageStats).toEqual({ sessionCount: 2, messageCount: 4 });
        // Candidate counts are captured before reconciliation/filtering. A
        // filtered-out Session must not contribute messages to the projection.
        await db.usageEvent.updateMany({ where: { sessionId: partial.id }, data: { source: 'native' } });
        const filtered = await queryUsageAnalytics(owner.accountId, UsageAnalyticsQueryRequestSchema.parse({
            ...request, filters: { ...request.filters, sources: ['codex_app_server'] },
        }));
        expect(filtered.messageStats).toEqual({ sessionCount: 1, messageCount: 1 });
        expect(filtered.totals.tokens.total).toBe(1);
        await db.session.update({ where: { id: partial.id }, data: { acceptedThroughServerSeq: 1 } });
        expect((await queryUsageAnalytics(owner.accountId, request)).messageStats).toEqual({ sessionCount: 2, messageCount: 2 });
    });

    it("loads transcript publication only for Sessions with in-range usage candidates in scalar and batch queries", async () => {
        const owner = await createUsageOwner("message-candidate-range");
        const historical = await db.session.create({ data: { accountId: owner.accountId, tag: "historical-only",
            encryptionMode: "e2ee", metadata: "ciphertext", currentStorageState: "hosted" } });
        const retained = await db.session.create({ data: { accountId: owner.accountId, tag: "retained-report",
            encryptionMode: "e2ee", metadata: "ciphertext", currentStorageState: "hosted" } });
        await db.session.update({ where: { id: owner.sessionId }, data: { currentStorageState: "hosted" } });
        await db.usageEvent.createMany({ data: [
            buildUsageEvent({ accountId: owner.accountId, sessionId: historical.id,
                observedAt: "1970-01-01T00:00:00.050Z", scope: "turn_delta", totalTokens: 10 }),
            buildUsageEvent({ ...owner, observedAt: "1970-01-01T00:00:00.150Z", scope: "turn_delta", totalTokens: 20 }),
        ] });
        await db.usageReport.create({ data: { accountId: owner.accountId, sessionId: retained.id, key: "retained",
            data: { tokens: { total: 30 }, cost: { total: 0.3 } },
            createdAt: new Date(140), updatedAt: new Date(140) } });
        await db.sessionMessage.createMany({ data: [owner.sessionId, historical.id, retained.id].map(sessionId => ({
            sessionId, seq: 1, content: { t: "encrypted", c: "ciphertext" }, createdAt: new Date(160),
        })) });
        const request = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 100, endMs: 200 },
            includeInsights: true, includeMessageStats: true });
        const scalar = await inTx(tx => captureUsageAnalyticsInTx(tx, owner.accountId, request), { readOnly: true });
        expect([...scalar.messageCountsBySession!.keys()].sort()).toEqual([owner.sessionId, retained.id].sort());
        const wider = UsageAnalyticsQueryRequestSchema.parse({ ...request, dateRange: { startMs: 0, endMs: 200 } });
        const batch = await inTx(tx => captureUsageAnalyticsBatchInTx(tx, owner.accountId, [request, wider]), { readOnly: true });
        expect([...batch.snapshots.get(getUsageAnalyticsQueryRequestKey(request))!.messageCountsBySession!.keys()].sort())
            .toEqual([owner.sessionId, retained.id].sort());
        expect([...batch.snapshots.get(getUsageAnalyticsQueryRequestKey(wider))!.messageCountsBySession!.keys()].sort())
            .toEqual([owner.sessionId, historical.id, retained.id].sort());
        expect((await queryUsageAnalytics(owner.accountId, request)).messageStats)
            .toEqual({ sessionCount: 2, messageCount: 2 });
        const delivered = await projectUsageAnalyticsBatch(batch, [request], false);
        expect(delivered.results[0]).toMatchObject({ value: { messageStats: { sessionCount: 2, messageCount: 2 } } });
    });

    it("filters both real QA Haiku 4.5 spellings through their one model identity", async () => {
        const owner = await createUsageOwner("haiku-aliases");
        await db.usageEvent.createMany({ data: ["claude-haiku-4-5", "claude-haiku-4-5-20251001", "claude-haiku-5-5"].map((modelId, index) => ({
            ...buildUsageEvent({ ...owner, observedAt: "2026-10-11T12:00:00Z", scope: "turn_delta", totalTokens: (index + 1) * 10 }),
            turnId: `turn-${index}`, modelId,
        })) });
        for (const modelId of ["claude-haiku-4-5", "claude-haiku-4-5-20251001"]) {
            const result = await querySession(owner.accountId, owner.sessionId, {
                filters: { sessionIds: [owner.sessionId], modelIds: [modelId] }, breakdowns: ["model"], includeModelTimeline: true,
            });
            expect(result.totals.tokens.total).toBe(30);
            expect(result.breakdowns?.model?.map(row => row.key)).toEqual(["claude-haiku-4-5"]);
            expect(result.modelTimeline?.[0]?.leaders.map(row => row.key)).toEqual(["claude-haiku-4-5"]);
            expect(result.coverage?.ranked.find(row => row.dimension === 'model')).toMatchObject({ totalEntries: 1, returnedEntries: 1, complete: true });
        }
    });

    it("projects reconciled execution sources through the real accounting query", async () => {
        const owner = await createUsageOwner("execution-sources");
        const subject = { kind: "native", machineId: "machine", agent: { pluginId: "happier.agent.codex", localId: "codex" },
            sourceRootKey: "root", nativeSessionKey: "native", linkedSessionId: owner.sessionId };
        const row = buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:00:00Z", scope: "turn_delta", totalTokens: 10 });
        await db.usageEvent.createMany({ data: [
            { ...row, source: "runtime", metadata: { accountingSubject: subject, usageAccounting: { path: "runtime", inferenceId: "same" } } },
            { ...row, source: "native", metadata: { accountingSubject: subject, usageAccounting: { path: "native", inferenceId: "same" } } },
            { ...row, source: "native", metadata: { accountingSubject: subject, usageAccounting: { path: "native", inferenceId: "linked" } } },
            { ...row, sessionId: null, source: "native", metadata: { accountingSubject: { kind: "native", machineId: "machine", agent: subject.agent, sourceRootKey: "root", nativeSessionKey: "outside" }, usageAccounting: { path: "native", inferenceId: "outside" } } },
            // A producer named runtime is not execution evidence.
            { ...row, source: "runtime", metadata: {} },
        ] });
        const result = await queryUsageAnalytics(owner.accountId, UsageAnalyticsQueryRequestSchema.parse({ granularity: "day", includeModelTimeline: true }));
        expect(result.totals.tokens.total).toBe(40);
        expect(result.engineTimeline?.[0]?.leaders[0]?.sources).toEqual([
            expect.objectContaining({ source: "native", path: "native", execution: "happier", tokens: expect.objectContaining({ total: 10 }) }),
            expect.objectContaining({ source: "native", path: "native", execution: "outside", tokens: expect.objectContaining({ total: 10 }) }),
            expect.objectContaining({ source: "runtime", path: "runtime", execution: "happier", tokens: expect.objectContaining({ total: 10 }) }),
            expect.objectContaining({ source: "runtime", path: "unknown", execution: "unknown", tokens: expect.objectContaining({ total: 10 }) }),
        ]);
        expect(result.contributions?.map(row => row.sourceContext?.execution).sort()).toEqual(["happier", "happier", "outside", "unknown"]);
        const filtered = await queryUsageAnalytics(owner.accountId, UsageAnalyticsQueryRequestSchema.parse({ filters: { sources: ["native"] }, includeModelTimeline: true }));
        expect(filtered.totals.tokens.total).toBe(20);
        expect(filtered.engineTimeline?.[0]?.leaders[0]?.sources?.map(part => part.execution)).toEqual(["happier", "outside"]);
        for (const [execution, total] of [["happier", 20], ["outside", 10], ["unknown", 10]] as const) {
            const selected = await queryUsageAnalytics(owner.accountId, UsageAnalyticsQueryRequestSchema.parse({
                filters: { execution }, includeActivity: true, includeModelTimeline: true, breakdowns: ["source"],
                includeInsights: true, includeMessageStats: true,
            }));
            expect(selected.totals.tokens.total).toBe(total);
            expect(selected.contributions?.every(row => row.sourceContext?.execution === execution)).toBe(true);
            expect(selected.series?.reduce<number | null>((sum, row) => addUsageMeasurements(sum, row.tokens.total), null)).toBe(total);
            expect(selected.engineTimeline?.[0]?.leaders[0]?.sources?.every(row => row.execution === execution)).toBe(true);
            expect(selected.insights).toBeUndefined();
            expect(selected.messageStats).toBeUndefined();
        }
    });

    it("retains witnessed Provider binding separately from Agent identity without attributing unknown counters", async () => {
        const owner = await createUsageOwner("provider-binding");
        const binding = { providerId: "happier.provider.openrouter/openrouter", providerConnectionId: "connection-work" };
        await db.usageEvent.createMany({ data: [
            { ...buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:00:00Z", scope: "turn_delta", totalTokens: 10 }),
                turnId: "bound", metadata: { ...binding, usageAccounting: { path: "runtime" } } },
            { ...buildUsageEvent({ ...owner, observedAt: "2026-07-02T10:00:00Z", scope: "turn_delta", totalTokens: 20 }),
                turnId: "historical" },
            { ...buildUsageEvent({ ...owner, observedAt: "2026-07-03T10:00:00Z", scope: "turn_delta", totalTokens: 30 }),
                turnId: "native", metadata: { ...binding, usageAccounting: { path: "native" } } },
            { ...buildUsageEvent({ ...owner, observedAt: "2026-07-04T10:00:00Z", scope: "session_cumulative", totalTokens: 70 }),
                metadata: { ...binding, usageAccounting: { path: "runtime" } } },
        ] });
        const result = await querySession(owner.accountId, owner.sessionId);
        expect(result.contributions?.find(row => row.turnId === "bound")).toMatchObject({ agentId: "codex", ...binding });
        expect(result.contributions?.find(row => row.turnId === "bound")).toHaveProperty("providerAttribution", "unknown");
        expect(result.contributions?.filter(row => row.turnId !== "bound").every(row => row.providerAttribution === "unknown")).toBe(true);
        expect(result.contributions?.filter(row => row.turnId !== "bound")).toEqual([
            expect.objectContaining({ providerId: null, providerConnectionId: null }),
            expect.objectContaining({ providerId: null, providerConnectionId: null }),
            expect.objectContaining({ providerId: null, providerConnectionId: null, modelId: null }),
        ]);
        expect(result.totals.tokens.total).toBe(70);
    });

    it("does not infer response attribution from explicit native, absent or malformed current source dimensions", async () => {
        const owner = await createUsageOwner("native-provider-source");
        await db.usageEvent.createMany({ data: [null, undefined, " bad connection id"].map((connection, index) => ({
            ...buildUsageEvent({ ...owner, observedAt: `2026-07-01T10:0${index}:00Z`, scope: "turn_delta", totalTokens: 10 }),
            turnId: `source-${index}`, metadata: { ...(connection === undefined ? {} : { providerConnectionId: connection }),
                usageAccounting: { path: "runtime" } },
        })) });
        const result = await querySession(owner.accountId, owner.sessionId);
        expect(result.contributions?.find(row => row.turnId === "source-0")).toMatchObject({ providerConnectionId: null, providerAttribution: "unknown" });
        expect(result.contributions?.filter(row => row.turnId !== "source-0").every(row => row.providerAttribution === "unknown")).toBe(true);
    });

    it("ranks token-tied leaders using current API-equivalent prices before truncation", async () => {
        const owner = await createUsageOwner('price-ranking');
        await db.usageEvent.createMany({ data: ['a-model', 'z-model'].map((modelId) => ({
            ...buildUsageEvent({ sessionId: owner.sessionId, accountId: owner.accountId,
                observedAt: '2026-07-01T10:00:00.000Z', scope: 'turn_delta', totalTokens: 1_000_000 }), modelId,
        })) });
        await db.simpleCache.create({ data: { key: 'usage:model-price-catalog:v1', value: JSON.stringify({
            v: 1, models: { 'a-model': { inputUsdPerMillion: 1, outputUsdPerMillion: 1 }, 'z-model': { inputUsdPerMillion: 5, outputUsdPerMillion: 5 } },
            provenance: { source: 'litellm', origin: 'fetched', asOfMs: Date.now(), revision: 'ranking', fetchStatus: 'ready' },
        }) } });
        const result = await querySession(owner.accountId, owner.sessionId, { costMode: 'api_equivalent', includeLeaders: true, includeModelTimeline: true, breakdowns: ['model'], topLimit: 1 });
        expect(result.leaders?.models?.[0]?.key).toBe('z-model');
        expect(result.modelTimeline?.[0]?.leaders[0]?.key).toBe('z-model');
        expect(result.breakdowns?.model?.[0]?.key).toBe('z-model');
        const privatelyRepriced = repriceUsageAnalyticsResponse(result, result.priceCatalog!,
            { 'a-model': { kind: 'rates', inputUsdPerMillion: 10, outputUsdPerMillion: 10 } }, 'api_equivalent');
        expect(privatelyRepriced.leaders?.models?.[0]?.key).toBe('a-model');
        expect(privatelyRepriced.modelTimeline?.[0]?.leaders[0]?.key).toBe('a-model');
        expect(privatelyRepriced.breakdowns?.model?.[0]?.key).toBe('a-model');
    });

    it("keeps exact-tie top-N leaders stable through real DB queries and private repricing", async () => {
        const owner = await createUsageOwner('exact-tie-ranking');
        const modelIds = ['z-model', 'c-model', 'b-model', 'a-model'];
        await db.usageEvent.createMany({ data: modelIds.map((modelId) => ({
            ...buildUsageEvent({ ...owner, observedAt: '2026-07-01T10:00:00.000Z', scope: 'turn_delta', totalTokens: 1_000_000 }), modelId,
        })) });
        await db.simpleCache.create({ data: { key: 'usage:model-price-catalog:v1', value: JSON.stringify({
            v: 1, models: Object.fromEntries(modelIds.map(modelId => [modelId, { inputUsdPerMillion: 1, outputUsdPerMillion: 1 }])),
            provenance: { source: 'litellm', origin: 'fetched', asOfMs: Date.now(), revision: 'exact-ties', fetchStatus: 'ready' },
        }) } });
        const query = () => querySession(owner.accountId, owner.sessionId, {
            costMode: 'api_equivalent', includeLeaders: true, includeModelTimeline: true, breakdowns: ['model'], topLimit: 2,
        });
        const result = await query();
        const serverLeaders = ['a-model', 'b-model'];
        expect(result.leaders?.models?.map(row => row.key)).toEqual(serverLeaders);
        expect(result.modelTimeline?.[0]?.leaders.map(row => row.key)).toEqual(serverLeaders);
        expect(result.breakdowns?.model?.map(row => row.key)).toEqual(serverLeaders);

        // All four token-frontier ties must survive server truncation: private
        // prices promote three candidates, with an exact tie across the cutoff.
        const privatePrices = Object.fromEntries(['z-model', 'c-model', 'b-model'].map(modelId => [modelId,
            { kind: 'rates' as const, inputUsdPerMillion: 10, outputUsdPerMillion: 10 }]));
        const privatelyRepriced = repriceUsageAnalyticsResponse(result, result.priceCatalog!, privatePrices, 'api_equivalent');
        const privateLeaders = ['b-model', 'c-model'];
        expect(privatelyRepriced.leaders?.models?.map(row => row.key)).toEqual(privateLeaders);
        expect(privatelyRepriced.modelTimeline?.[0]?.leaders.map(row => row.key)).toEqual(privateLeaders);
        expect(privatelyRepriced.breakdowns?.model?.map(row => row.key)).toEqual(privateLeaders);
        const repeated = await query();
        expect(repeated.leaders?.models?.map(row => row.key)).toEqual(serverLeaders);
        expect(repriceUsageAnalyticsResponse(repeated, repeated.priceCatalog!, privatePrices, 'api_equivalent')).toEqual(privatelyRepriced);
    });

    it("re-prices historical API-equivalent tokens from the effective catalog without rewriting reported or retained estimates", async () => {
        const owner = await createUsageOwner("catalog-repricing");
        await db.usageEvent.createMany({ data: {
            ...buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:00:00Z", scope: "turn_delta", totalTokens: 1_000_000 }),
            reportedCostUsd: 9, estimatedCostUsd: 7, costSource: "provider_reported",
        } });
        const catalog = (inputUsdPerMillion: number) => JSON.stringify({
            v: 1, models: { "gpt-5.4-mini": { inputUsdPerMillion, outputUsdPerMillion: 4 } },
            provenance: { source: "litellm", origin: "fetched", asOfMs: Date.now(), revision: "test-catalog", fetchStatus: "ready" },
        });
        await db.simpleCache.upsert({ where: { key: "usage:model-price-catalog:v1" },
            create: { key: "usage:model-price-catalog:v1", value: catalog(2) }, update: { value: catalog(2) } });
        const first = await querySession(owner.accountId, owner.sessionId);
        expect(first.costFacts).toContainEqual(expect.objectContaining({ kind: "api_equivalent", amountUsd: 2 }));
        expect(first.totals.cost).toMatchObject({ reportedUsd: 9, estimatedUsd: 7 });
        await db.simpleCache.update({ where: { key: "usage:model-price-catalog:v1" }, data: { value: catalog(3) } });
        const repriced = await querySession(owner.accountId, owner.sessionId);
        expect(repriced.costFacts).toContainEqual(expect.objectContaining({ kind: "api_equivalent", amountUsd: 3 }));
        expect(repriced.totals.cost).toMatchObject({ reportedUsd: 9, estimatedUsd: 7 });
        process.env.HAPPIER_USAGE_MODEL_PRICE_FETCH_ENABLED = 'false';
        const disabled = await querySession(owner.accountId, owner.sessionId);
        expect(disabled.priceCatalog?.models).toEqual(bundledUsageModelPriceCatalog.models);
        expect(disabled.priceCatalog?.provenance).toMatchObject({ origin: 'bundled', fetchStatus: 'disabled' });
        expect(disabled.totals.cost).toMatchObject({ reportedUsd: 9, estimatedUsd: 7 });
        expect(await db.usageEvent.findFirst({ where: { accountId: owner.accountId },
            select: { reportedCostUsd: true, estimatedCostUsd: true } })).toEqual({ reportedCostUsd: 9, estimatedCostUsd: 7 });
    });

    it("reports actual per-bucket ranked completeness rather than a global imaginary truncation", async () => {
        const owner = await createUsageOwner("timeline-ranked");
        await db.usageEvent.createMany({ data: ["A", "B", "C"].map((modelId, index) => ({
            ...buildUsageEvent({ ...owner, observedAt: `2026-07-0${index + 1}T10:00:00Z`, scope: "turn_delta", totalTokens: 10 }), modelId,
        })) });
        const result = await querySession(owner.accountId, owner.sessionId, { includeModelTimeline: true, topLimit: 1 });
        expect(result.modelTimeline?.flatMap((bucket) => bucket.leaders.map((leader) => leader.key))).toEqual(["A", "B", "C"]);
        expect(result.coverage?.ranked).toContainEqual({ dimension: "model", totalEntries: 3, returnedEntries: 3, complete: true });
        expect(result.coverage?.reasons).not.toContain("ranked_truncation");
    });

    it("reads retained predecessor reports and preserves their baseline through the first bridge write", async () => {
        const owner = await createUsageOwner("predecessor-report");
        await db.usageReport.create({ data: { ...owner, key: "legacy-counter",
            data: { tokens: { total: 100, input: 100 }, cost: { total: 1 } },
            createdAt: new Date("2026-07-01T10:00:00Z"), updatedAt: new Date("2026-07-01T11:00:00Z"),
        } });
        const retained = await querySession(owner.accountId, owner.sessionId);
        expect(retained.totals.tokens.total).toBe(100);
        expect(retained.coverage?.status).not.toBe("complete");
        await recordLegacyUsageReport({ ...owner, key: "legacy-counter", tokens: { total: 120, input: 120 }, cost: { total: 1.2 } });
        const updated = await querySession(owner.accountId, owner.sessionId);
        expect(updated.totals.tokens.total).toBe(120);
        expect(updated.costFacts).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "reported", amountUsd: 1.2 })]));
        await db.usageEvent.createMany({ data: buildUsageEvent({ ...owner, observedAt: "2026-07-02T10:00:00Z", scope: "turn_delta", totalTokens: 80 }) });
        const mixed = await querySession(owner.accountId, owner.sessionId, { breakdowns: ["source"] });
        expect(mixed.totals.tokens.total).toBe(120);
        expect(mixed.totals.cost.reportedUsd).toBe(1.2);
        expect(mixed.breakdowns?.source).toEqual(expect.arrayContaining([
            expect.objectContaining({ key: "codex_app_server", tokens: expect.objectContaining({ total: 80 }) }),
            expect.objectContaining({ key: "legacy_usage_report", tokens: expect.objectContaining({ total: 40 }) }),
        ]));
    });

    it('excludes unrelated earlier coverage while retaining the admitted Session baseline', async () => {
        const owner = await createUsageOwner('coverage-window');
        const prior = '2026-07-01T10:00:00Z';
        const inside = '2026-07-02T10:00:00Z';
        await db.usageEvent.createMany({ data: [
            { ...buildUsageEvent({ ...owner, observedAt: prior, scope: 'turn_delta', totalTokens: 99 }),
                sessionId: null, source: 'independent' },
            ...[prior, inside].map((observedAt, index) => ({
                ...buildUsageEvent({ ...owner, observedAt, scope: 'session_cumulative', totalTokens: index ? 120 : 100 }),
                metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true, asOfMs: Date.parse(observedAt) } },
            })),
        ] });
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: {
            startMs: Date.parse('2026-07-02'), endMs: Date.parse('2026-07-03'),
        } });
        const result = await queryUsageAnalytics(owner.accountId, query);
        expect(result.totals.tokens.total).toBe(20);
        expect(result.coverage?.sources).toEqual([expect.objectContaining({
            source: 'codex_app_server', eventCount: 2, asOfMs: Date.parse(inside), historyComplete: true,
        })]);
        expect(result.coverage?.range.complete).toBe(true);

        await db.usageEvent.createMany({ data: [106, 110, 115].map((totalTokens, index) => {
            const observedAt = `2026-07-01T1${index + 1}:00:00Z`;
            return { ...buildUsageEvent({ ...owner, observedAt, scope: 'session_cumulative', totalTokens }),
                metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true,
                    asOfMs: Date.parse(observedAt) } } };
        }) });
        const replayed = await queryUsageAnalytics(owner.accountId, query);
        expect(replayed.totals.tokens.total).toBe(5);
        expect(replayed.coverage?.sources).toEqual([expect.objectContaining({
            source: 'codex_app_server', eventCount: 5, asOfMs: Date.parse(inside), historyComplete: true,
        })]);
    });

    it("subtracts the pre-range baseline before totals, model filtering and activity", async () => {
        const owner = await createUsageOwner("period-baseline");
        await db.usageEvent.createMany({ data: [
            { ...buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:00:00.000Z", scope: "session_cumulative", totalTokens: 100 }), modelId: "old-model" },
            { ...buildUsageEvent({ ...owner, observedAt: "2026-07-02T10:00:00.000Z", scope: "session_cumulative", totalTokens: 120 }), modelId: "new-model" },
        ] });
        const result = await querySession(owner.accountId, owner.sessionId, {
            dateRange: { startMs: Date.parse("2026-07-02T00:00:00Z"), endMs: Date.parse("2026-07-03T00:00:00Z") },
            filters: { sessionIds: [owner.sessionId] },
            breakdowns: ["model"],
            includeActivity: true,
        });
        expect(result.totals.tokens.total).toBe(20);
        expect(result.totals.eventCount).toBe(1);
        expect(result.series?.map((bucket) => bucket.tokens.total)).toEqual([20]);
        expect(result.breakdowns?.model?.[0]).toMatchObject({ key: "unknown", tokens: { total: 20 } });
        expect(result.activity?.calendarDays).toEqual([{ date: "2026-07-02", eventCount: 1 }]);
    });

    it.each([
        { scope: 'session_cumulative', nextScope: 'session_cumulative', nextTokens: 120, retainedTotal: 20 },
        { scope: 'turn_delta', nextScope: 'turn_delta', nextTokens: 20, retainedTotal: 20 },
        { scope: 'turn_delta', nextScope: 'session_cumulative', nextTokens: 170, retainedTotal: null },
    ] as const)('keeps a native $scope retention boundary out of period totals for $nextScope', async ({ scope, nextScope, nextTokens, retainedTotal }) => {
        const fixture = `retained-baseline-${scope}-${nextScope}`;
        const owner = await createUsageOwner(fixture);
        await db.account.update({ where: { id: owner.accountId }, data: { encryptionMode: 'plain', publicKey: null } });
        await db.session.update({ where: { id: owner.sessionId }, data: { encryptionMode: 'plain', metadata: '{}' } });
        const machine = await db.machine.create({ data: { id: `${fixture}-machine`, accountId: owner.accountId, metadata: '{}' } });
        const subject = { kind: 'native', machineId: machine.id, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
            sourceRootKey: 'fixture-root', nativeSessionKey: 'fixture-stream', linkedSessionId: owner.sessionId };
        const event = (observedAt: string, totalTokens: number, eventScope: typeof scope | typeof nextScope) => ({
            ...buildUsageEvent({ ...owner, observedAt, scope: eventScope, totalTokens }),
            machineId: machine.id, source: 'native', metadata: { accountingSubject: subject, captureOrigin: 'native',
                privateFixtureDiagnostic: 'strip when aging out', usageAccounting: { path: 'native', status: 'available', historyComplete: true } },
        });
        await db.usageEvent.createMany({ data: [event('2026-06-30T10:00:00Z', 50, scope), event('2026-07-01T10:00:00Z', 100, scope),
            event('2026-07-03T10:00:00Z', nextTokens, nextScope)] });
        await inTx(tx => saveNativeUsageSourceCoverage(tx, owner.accountId, { ...subject, status: 'complete', sequence: 1 }));
        const period = { dateRange: { startMs: Date.parse('2026-07-02'), endMs: Date.parse('2026-07-04') } };
        const olderPeriod = { dateRange: { startMs: Date.parse('2026-06-30'), endMs: Date.parse('2026-07-01') } };
        expect((await querySession(owner.accountId, owner.sessionId, period)).totals.tokens.total).toBe(20);
        expect((await querySession(owner.accountId, owner.sessionId, olderPeriod))).toMatchObject({
            totals: { tokens: { total: 50 } }, coverage: { range: { complete: true } },
        });
        const policy = readRetentionPolicyFromEnv({});
        const sweep = (rule = createUsageEventRetentionRule(), dryRun = false, batchSize = 10) => rule.run({ policy: { ...policy, enabled: true,
            domains: { ...policy.domains, usageEvents: { mode: 'delete_older_than', days: 1 } } },
            now: new Date('2026-07-03T00:00:00Z'), batchSize, maxDeletesPerRulePerRun: 10, dryRun });
        const preview = createUsageEventRetentionRule();
        expect((await sweep(preview, true, 1)).deleted).toBe(0);
        expect((await sweep(preview, true, 1)).deleted).toBe(1);
        expect(await db.usageEvent.count({ where: { accountId: owner.accountId } })).toBe(3);
        expect((await sweep(undefined, false, 1)).deleted).toBe(0);
        expect((await sweep(undefined, false, 1)).deleted).toBe(1);
        expect((await sweep()).deleted).toBe(0);
        const boundary = await db.usageEvent.findFirstOrThrow({ where: { accountId: owner.accountId, observedAt: { lt: new Date('2026-07-02') } } });
        expect(boundary.observedAt).toEqual(new Date('2026-07-01T10:00:00Z'));
        expect(boundary.metadata).not.toHaveProperty('privateFixtureDiagnostic');
        const earlier = await querySession(owner.accountId, owner.sessionId, olderPeriod);
        expect(earlier).toMatchObject({ totals: { eventCount: 0, tokens: { total: 0 } },
            coverage: { range: { complete: false }, reasons: expect.arrayContaining(['incomplete_history']) } });
        if (scope === 'session_cumulative') {
            const throughEarlier = await querySession(owner.accountId, owner.sessionId, { dateRange: { endMs: olderPeriod.dateRange.endMs } });
            expect(throughEarlier).toMatchObject({ totals: earlier.totals,
                coverage: { range: { complete: false }, reasons: expect.arrayContaining(['incomplete_history']) } });
        }
        const beforeLoss = await querySession(owner.accountId, owner.sessionId, {
            dateRange: { startMs: Date.parse('2026-06-29'), endMs: Date.parse('2026-06-30T10:00:00Z') },
        });
        expect(beforeLoss.coverage?.reasons).not.toContain('incomplete_history');
        const retained = await querySession(owner.accountId, owner.sessionId, period);
        expect(retained.totals.tokens.total).toBe(retainedTotal);
        if (retainedTotal === null) expect(retained.coverage?.range.complete).toBe(false);
        const broad = await querySession(owner.accountId, owner.sessionId, {
            dateRange: { ...period.dateRange, startMs: Date.parse('2026-06-30') },
        });
        expect(broad.totals).toMatchObject({ eventCount: retainedTotal === null ? 0 : 1, tokens: { total: retainedTotal } });
        expect(broad.coverage?.range.complete).toBe(false);
        if (scope === 'session_cumulative') {
            expect(await deleteNativeUsageHistory(owner.accountId, { machineId: machine.id, sourceRootKey: subject.sourceRootKey }))
                .toMatchObject({ ok: true, deletedEventCount: 2 });
        } else {
            expect(await deleteAccountForErasure({ accountId: owner.accountId })).toMatchObject({ status: 'deleted' });
        }
        expect(await db.usageEvent.count({ where: { accountId: owner.accountId } })).toBe(0);
    });

    it.each([
        { scope: 'session_cumulative', historyComplete: undefined },
        { scope: 'session_cumulative', historyComplete: true },
        { scope: 'turn_delta', historyComplete: true },
    ] as const)('reports retained runtime $scope with historyComplete=$historyComplete', async ({ scope, historyComplete }) => {
        const owner = await createUsageOwner(`runtime-retention-${scope}-${historyComplete}`);
        await db.account.update({ where: { id: owner.accountId }, data: { encryptionMode: 'plain', publicKey: null } });
        await db.session.update({ where: { id: owner.sessionId }, data: { encryptionMode: 'plain', metadata: '{}' } });
        const publish = async (at: string, total: number) => {
            const result = await recordUsageEvent(owner.accountId, UsageEventIngestRequestSchema.parse({
                sessionId: owner.sessionId, agentId: 'codex', source: 'codex_app_server', scope,
                isCumulative: scope === 'session_cumulative', observedAt: Date.parse(at), externalKey: at,
                modelId: 'gpt-5.4-mini', turnId: at,
                tokens: { input: total, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total },
                cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
                context: { usedTokens: 10, windowTokens: 100 },
                metadata: { diagnostic: 'discard expired detail', usageAccounting: { path: 'runtime', status: 'available', historyComplete } },
            }));
            expect(result).toMatchObject({ ok: true });
        };
        await publish('2026-07-01T10:00:00Z', 50);
        await publish('2026-07-01T11:00:00Z', 100);
        await publish('2026-07-03T10:00:00Z', scope === 'session_cumulative' ? 120 : 20);

        const read = (start: string, end: string) => querySession(owner.accountId, owner.sessionId, {
            dateRange: { startMs: Date.parse(start), endMs: Date.parse(end) },
        });
        expect((await read('2026-07-02', '2026-07-04')).totals.tokens.total).toBe(20);
        const policy = readRetentionPolicyFromEnv({});
        const sweep = () => createUsageEventRetentionRule().run({ policy: { ...policy, enabled: true,
            domains: { ...policy.domains, usageEvents: { mode: 'delete_older_than', days: 1 } } },
            now: new Date('2026-07-03'), batchSize: 1, maxDeletesPerRulePerRun: 1, dryRun: false });
        // The second batch must replace the first checkpoint and carry its loss interval forward.
        await sweep();
        await sweep();

        expect.soft((await read('2026-07-02', '2026-07-04')).totals)
            .toMatchObject({ eventCount: 1, tokens: { total: 20 } });
        for (const end of ['2026-07-01T11:00:00Z', '2026-07-02']) {
            // The first window ends before the checkpoint. Both windows lost every event they covered.
            const earlier = await read('2026-07-01', end);
            expect.soft(earlier).toMatchObject({
                totals: { eventCount: 0 },
                coverage: { range: { complete: false }, reasons: expect.arrayContaining(['incomplete_history']) },
            });
            expect.soft(earlier.totals.tokens.total ?? 0).toBe(0);
        }
        expect((await read('2026-06-30', '2026-07-01')).coverage?.reasons).not.toContain('incomplete_history');

        const aged = await db.usageEvent.findMany({
            where: { accountId: owner.accountId, observedAt: { lt: new Date('2026-07-02') } },
        });
        expect(aged).toMatchObject([{
            sessionId: owner.sessionId, scope: 'retention_boundary', requestCount: 0,
            externalKey: null, turnId: null, contextUsedTokens: null, contextWindowTokens: null,
            observedAt: new Date('2026-07-01T11:00:00Z'),
            metadata: { retentionAffectedSinceMs: Date.parse('2026-07-01T10:00:00Z'), usageAccounting: { path: 'runtime' } },
        }]);
        expect(aged[0]?.metadata).not.toHaveProperty('diagnostic');
        expect(aged[0]?.metadata).not.toHaveProperty('usageAccounting.historyComplete');

        // Usage outlives its Session, and so does the note that older usage is missing.
        expect(await deleteOwnedSession({ reason: 'user_request', ownerAccountId: owner.accountId, sessionId: owner.sessionId }))
            .toEqual({ ok: true });
        await sweep();
        const afterDeletion = await queryUsageAnalytics(owner.accountId, UsageAnalyticsQueryRequestSchema.parse({
            dateRange: { startMs: Date.parse('2026-07-01'), endMs: Date.parse('2026-07-02') },
        }));
        expect(afterDeletion.totals.eventCount).toBe(0);
        expect(afterDeletion.coverage?.reasons).toContain('incomplete_history');
        expect(await deleteAccountForErasure({ accountId: owner.accountId })).toMatchObject({ status: 'deleted' });
        expect(await db.usageEvent.count({ where: { id: aged[0]!.id } })).toBe(0);
    });

    it('counts an allowed source that is not read to its end as missing usage, only where its usage could be', async () => {
        const owner = await createUsageOwner('unread-source');
        const machineId = 'unread-source-machine';
        await db.machine.create({ data: { id: machineId, accountId: owner.accountId, metadata: '{}' } });
        const agent = { pluginId: 'happier.agent.claude', localId: 'claude' };
        const fact = (sourceRootKey: string, sequence: number, status: 'partial' | 'complete' | 'stopped') =>
            recordNativeUsageEventBatch(owner.accountId, [], () => false, 0, { machineId, agent, sourceRootKey, sequence, status });
        const period = { dateRange: { startMs: 100, endMs: 200 } };
        const read = async (filters?: UsageAnalyticsQueryRequest['filters']) => {
            const { totals, coverage } = await queryUsageAnalytics(owner.accountId, UsageAnalyticsQueryRequestSchema.parse({ ...period, ...(filters ? { filters } : {}) }));
            return [totals.tokens.total, coverage?.range.complete, coverage?.reasons.includes('incomplete_history')];
        };
        const [complete, incomplete] = [[7, true, false], [7, false, true]];
        expect(await recordNativeUsageEventBatch(owner.accountId, [{
            subject: { kind: 'native', machineId, agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, sourceRootKey: 'read-root', nativeSessionKey: 'thread' },
            accounting: { status: 'available', historyComplete: true, inferenceKey: '1'.repeat(64), inputIncludesCache: true, outputIncludesReasoning: true },
            observedAt: 140, agentId: 'codex', source: 'codex-native', scope: 'turn_delta', isCumulative: false, externalKey: 'one', modelId: 'gpt-5.4',
            tokens: { input: 7, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 7 }, cost: { reportedUsd: 0, estimatedUsd: null, currency: 'USD' },
        }], () => false, 1, { machineId, agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, sourceRootKey: 'read-root', sequence: 1, status: 'complete' }))
            .toMatchObject({ acknowledgedCount: 1 });
        expect(await read()).toEqual(complete);

        // Read to its end and empty: nothing is missing. Nor is it once a source that was read is stopped.
        await fact('empty-root', 1, 'complete');
        await fact('empty-root', 1, 'stopped');
        expect(await read()).toEqual(complete);

        // Allowed and never read: every total that could hold its usage is incomplete, and no other.
        await fact('unread-root', 5, 'partial');
        expect(await read()).toEqual(incomplete);
        expect(await read({ machineIds: [machineId] })).toEqual(incomplete);
        expect(await read({ agentIds: ['codex'] })).toEqual(complete);
        expect(await read({ machineIds: [machineId], agentIds: ['codex'] })).toEqual(complete);
        expect((await read({ agentIds: ['claude'] }))[2]).toBe(true);
        expect((await read({ machineIds: ['another-machine'] }))[2]).toBe(false);
        expect(await read({ sources: ['codex-native'] })).toEqual(complete);
        expect((await read({ modelIds: ['gpt-5.4'] }))[2]).toBe(true);

        // A late stop from before the source was allowed again changes nothing. The current one ends the warning.
        await fact('unread-root', 4, 'stopped');
        expect(await read()).toEqual(incomplete);
        await fact('unread-root', 5, 'stopped');
        expect(await read()).toEqual(complete);
        // A batch that was still on its way when the person stopped does not bring it back.
        await fact('unread-root', 5, 'partial');
        expect(await read()).toEqual(complete);

        // Its first complete read, deleting its history and removing its Machine each end the warning as well.
        await fact('unread-root', 6, 'partial');
        await fact('unread-root', 6, 'complete');
        expect(await read()).toEqual(complete);
        await fact('deleted-root', 1, 'partial');
        expect(await read()).toEqual(incomplete);
        expect(await deleteNativeUsageHistory(owner.accountId, { machineId, sourceRootKey: 'deleted-root' })).toMatchObject({ ok: true });
        expect(await read()).toEqual(complete);
        await fact('second-unread-root', 1, 'partial');
        expect(await read()).toEqual(incomplete);
        await db.machine.update({ where: { id: machineId }, data: { revokedAt: new Date() } });
        expect(await read()).toEqual(complete);

        await db.machine.update({ where: { id: machineId }, data: { revokedAt: null } });
        // Its age doesn't end it: a computer that is off for longer than usage is kept still misses usage.
        const policy = readRetentionPolicyFromEnv({});
        await createUsageEventRetentionRule().run({ policy: { ...policy, enabled: true,
            domains: { ...policy.domains, usageEvents: { mode: 'delete_older_than', days: 1 } } },
            now: new Date(Date.now() + 3 * 86_400_000), batchSize: 100, maxDeletesPerRulePerRun: 100, dryRun: false });
        expect((await read({ agentIds: ['claude'] }))[2]).toBe(true);
    });

    it('keeps the aged baseline when the native writer replays or advances the same observation', async () => {
        const owner = await createUsageOwner('retention-replay');
        const machine = await db.machine.create({ data: { id: 'retention-replay-machine', accountId: owner.accountId, metadata: '{}' } });
        const subject = { kind: 'native', machineId: machine.id, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
            sourceRootKey: 'fixture-root', nativeSessionKey: 'fixture-stream' };
        const publish = (at: string, total: number) => recordUsageEvent(owner.accountId, UsageEventIngestRequestSchema.parse({
            subject, externalKey: 'opaque-observation-key', agentId: 'codex', source: 'codex-native', scope: 'session_cumulative',
            isCumulative: true, observedAt: Date.parse(at), tokens: { input: total, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total },
            cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
        }));
        expect(await publish('2026-07-01', 100)).toMatchObject({ ok: true });
        const policy = readRetentionPolicyFromEnv({});
        await createUsageEventRetentionRule().run({ policy: { ...policy, enabled: true,
            domains: { ...policy.domains, usageEvents: { mode: 'delete_older_than', days: 1 } } },
            now: new Date('2026-07-03'), batchSize: 10, maxDeletesPerRulePerRun: 10, dryRun: false });
        expect(await publish('2026-07-01', 100)).toMatchObject({ ok: true });
        expect(await publish('2026-07-03', 120)).toMatchObject({ ok: true });
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: Date.parse('2026-06-30'), endMs: Date.parse('2026-07-04') } });
        expect((await queryUsageAnalytics(owner.accountId, query)).totals).toMatchObject({ eventCount: 1, tokens: { total: 20 } });
        const baseline = await db.usageEvent.findFirstOrThrow({ where: { accountId: owner.accountId, observedAt: new Date('2026-07-01') } });
        expect(baseline.externalKey).toBeNull();
    });

    it("retains per-model inference amounts before applying final-summary/model/source filters", async () => {
        const owner = await createUsageOwner("attribution");
        await db.usageEvent.createMany({ data: [
            { ...buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:00:00.000Z", scope: "turn_delta", totalTokens: 30 }), modelId: "A", turnId: "a", source: "runtime" },
            { ...buildUsageEvent({ ...owner, observedAt: "2026-07-02T10:00:00.000Z", scope: "turn_delta", totalTokens: 40 }), modelId: "B", turnId: "b", source: "runtime" },
            { ...buildUsageEvent({ ...owner, observedAt: "2026-07-03T10:00:00.000Z", scope: "session_final", totalTokens: 80 }), modelId: "B", source: "native" },
        ] });
        const result = await querySession(owner.accountId, owner.sessionId, { breakdowns: ["model"] });
        expect(result.totals.tokens.total).toBe(80);
        expect(result.breakdowns?.model?.map((entry) => [entry.key, entry.tokens.total])).toEqual([["B", 40], ["A", 30], ["unknown", 10]]);
        const filtered = await querySession(owner.accountId, owner.sessionId, { filters: { sessionIds: [owner.sessionId], modelIds: ["A"], sources: ["runtime"] } });
        expect(filtered.totals.tokens.total).toBe(30);
    });

    it("reconciles native/runtime inference identity before source filtering and admits machine pivots", async () => {
        const owner = await createUsageOwner("overlap-machine");
        await db.usageEvent.createMany({ data: [
            { ...buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:00:00.000Z", scope: "turn_delta", totalTokens: 30 }), source: "runtime", machineId: "machine-one", metadata: { usageAccounting: { inferenceId: "one", path: "runtime", status: "available" } } },
            { ...buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:00:00.000Z", scope: "turn_delta", totalTokens: 30 }), source: "native", machineId: "machine-one", metadata: { usageAccounting: { inferenceId: "one", path: "native", status: "partial" } } },
            { ...buildUsageEvent({ ...owner, observedAt: "2026-07-02T10:00:00.000Z", scope: "turn_delta", totalTokens: 10 }), source: "runtime", machineId: null },
        ] });
        const result = await querySession(owner.accountId, owner.sessionId, { breakdowns: ["machine"] });
        expect(result.totals.tokens.total).toBe(40);
        expect(result.breakdowns?.machine?.map((entry) => [entry.key, entry.tokens.total])).toEqual([["machine-one", 30], ["unknown", 10]]);
        expect(result.coverage?.status).not.toBe("complete");
        const filtered = await querySession(owner.accountId, owner.sessionId, { filters: { sessionIds: [owner.sessionId], sources: ["runtime"] } });
        expect(filtered.totals.tokens.total).toBe(40);
    });

    it("returns separate cost facts and explicit unpriced/ranked coverage rather than a blended price", async () => {
        const owner = await createUsageOwner("cost-facts");
        await db.usageEvent.createMany({ data: [
            { ...buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:00:00.000Z", scope: "turn_delta", totalTokens: 10 }), modelId: "priced", reportedCostUsd: 0.2, estimatedCostUsd: 0, costSource: "provider_reported_api_equivalent" },
            { ...buildUsageEvent({ ...owner, observedAt: "2026-07-02T10:00:00.000Z", scope: "turn_delta", totalTokens: 20 }), modelId: "unpriced", estimatedCostUsd: 0, costSource: "none" },
        ] });
        const result = await querySession(owner.accountId, owner.sessionId, { breakdowns: ["model"], topLimit: 1 });
        expect(result.costFacts).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: "api_equivalent", source: "provider_reported_api_equivalent", amountUsd: 0.2 }),
            expect.objectContaining({ kind: "unpriced", amountUsd: null, tokens: expect.objectContaining({ total: 30 }) }),
        ]));
        expect(result.coverage?.ranked).toContainEqual({ dimension: "model", totalEntries: 2, returnedEntries: 1, complete: false });
        expect(result.coverage?.reasons).toContain("unpriced_tokens");
    });

    it("does not add turn deltas to a cumulative snapshot in the same usage group", async () => {
        const owner = await createUsageOwner("mixed");
        await db.usageEvent.createMany({
            data: [
                buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:00:00.000Z", scope: "turn_delta", totalTokens: 10 }),
                buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:05:00.000Z", scope: "session_cumulative", totalTokens: 100 }),
            ],
        });

        const result = await querySession(owner.accountId, owner.sessionId);

        expect(result.totals.tokens.total).toBe(100);
    });

    it("returns the latest context values on each session breakdown row", async () => {
        const owner = await createUsageOwner("session-context");
        await db.usageEvent.createMany({
            data: [
                {
                    ...buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:00:00.000Z", scope: "turn_delta", totalTokens: 10 }),
                    contextUsedTokens: 20_000,
                    contextWindowTokens: 272_000,
                },
                {
                    ...buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:05:00.000Z", scope: "turn_delta", totalTokens: 20 }),
                    contextUsedTokens: 42_000,
                    contextWindowTokens: 258_400,
                },
            ],
        });

        const result = await querySession(owner.accountId, owner.sessionId, {
            breakdowns: ["session"],
        });

        expect(result.breakdowns?.session?.[0]).toMatchObject({
            key: owner.sessionId,
            latestContextUsedTokens: 42_000,
            latestContextWindowTokens: 258_400,
        });
    });

    it("does not reuse historical cache savings when current tokens contain no cache reads", async () => {
        const owner = await createUsageOwner("cache-savings");
        await db.usageEvent.createMany({
            data: [
                {
                    ...buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:00:00.000Z", scope: "turn_delta", totalTokens: 10 }),
                    costBreakdown: JSON.stringify({ cacheSavingsUsd: 0.25 }),
                },
                {
                    ...buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:05:00.000Z", scope: "turn_delta", totalTokens: 20 }),
                    costBreakdown: JSON.stringify({ cacheSavingsUsd: 0.75 }),
                },
            ],
        });

        const result = await querySession(owner.accountId, owner.sessionId, { includeInsights: true });

        expect(result.insights?.cacheSavingsUsd).toBe(0);
        const stored = await db.usageEvent.findMany({ where: { sessionId: owner.sessionId }, orderBy: { observedAt: "asc" } });
        expect(stored.map(row => JSON.parse(row.costBreakdown!))).toEqual([{ cacheSavingsUsd: 0.25 }, { cacheSavingsUsd: 0.75 }]);
    });

    it("prefers a session-final snapshot over cumulative snapshots", async () => {
        const owner = await createUsageOwner("final");
        await db.usageEvent.createMany({
            data: [
                buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:00:00.000Z", scope: "session_final", totalTokens: 120 }),
                buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:05:00.000Z", scope: "session_cumulative", totalTokens: 140 }),
            ],
        });

        const result = await querySession(owner.accountId, owner.sessionId);

        expect(result.totals.tokens.total).toBe(120);
    });

    it("keeps pre-final cumulative buildup in the series before the final remainder", async () => {
        const owner = await createUsageOwner("pre-final-series");
        await db.usageEvent.createMany({
            data: [
                buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:00:00.000Z", scope: "session_cumulative", totalTokens: 100 }),
                buildUsageEvent({ ...owner, observedAt: "2026-07-02T10:00:00.000Z", scope: "session_final", totalTokens: 140 }),
            ],
        });

        const result = await querySession(owner.accountId, owner.sessionId);

        expect(result.totals.tokens.total).toBe(140);
        expect(result.series?.map((bucket) => bucket.tokens.total)).toEqual([100, 40]);
        expect(result.series?.reduce<number | null>((sum, bucket) => addUsageMeasurements(sum, bucket.tokens.total), null)).toBe(140);
    });

    it("reconciles the provider final without blending its reported fact into earlier estimated inferences", async () => {
        const owner = await createUsageOwner("cross-source-final");
        await db.usageEvent.createMany({
            data: [
                {
                    ...buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:00:00.000Z", scope: "turn_delta", totalTokens: 20 }),
                    agentId: "claude",
                    source: "claude-assistant-usage",
                    estimatedCostUsd: 0.05,
                },
                {
                    ...buildUsageEvent({ ...owner, observedAt: "2026-07-02T10:00:00.000Z", scope: "session_final", totalTokens: 100 }),
                    agentId: "claude",
                    source: "claude-sdk-result",
                    reportedCostUsd: 0.12,
                    estimatedCostUsd: 0,
                    costSource: "provider_reported",
                },
            ],
        });

        const result = await querySession(owner.accountId, owner.sessionId);

        expect(result.totals.tokens.total).toBe(100);
        // The final reports the whole call, including the earlier inference.
        expect(result.totals.cost.effectiveUsd).toBeCloseTo(0.12, 10);
        expect(result.costPresentation).toMatchObject({ mode: "auto", effectiveUsd: expect.closeTo(0.12, 10) });
        expect(result.totals.cost).toMatchObject({ reportedUsd: 0.12, estimatedUsd: 0.05, costSource: "none" });
        expect(result.costFacts).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: "estimated", amountUsd: 0.05 }),
            expect.objectContaining({ kind: "reported", amountUsd: 0.12 }),
        ]));
        expect(result.series?.reduce<number | null>((sum, bucket) => addUsageMeasurements(sum, bucket.tokens.total), null)).toBe(100);
    });

    it("keeps distinct cost facts when final provenance changes rather than telescoping incomparable bases", async () => {
        const owner = await createUsageOwner("series-cost-provenance");
        await db.usageEvent.createMany({
            data: [
                {
                    ...buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:00:00.000Z", scope: "session_cumulative", totalTokens: 80 }),
                    estimatedCostUsd: 0.1,
                },
                {
                    ...buildUsageEvent({ ...owner, observedAt: "2026-07-02T10:00:00.000Z", scope: "session_final", totalTokens: 100 }),
                    reportedCostUsd: 0.12,
                    estimatedCostUsd: 0,
                    costSource: "provider_reported",
                },
            ],
        });

        const result = await querySession(owner.accountId, owner.sessionId);

        expect(result.totals.cost.effectiveUsd).toBeCloseTo(0.12, 10);
        expect(result.costPresentation).toMatchObject({ mode: "auto", effectiveUsd: expect.closeTo(0.12, 10) });
        expect(result.totals.cost).toMatchObject({ reportedUsd: 0.12, estimatedUsd: 0.1, costSource: "none" });
        expect(result.series?.map((bucket) => bucket.cost.effectiveUsd)).toEqual([
            undefined,
            // The covered estimate remains a raw fact; select the final report once.
            expect.closeTo(0.12, 10),
        ]);
        expect(result.costFacts).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: "estimated", amountUsd: 0.1 }),
            expect.objectContaining({ kind: "reported", amountUsd: 0.12 }),
        ]));
    });

    it("preserves earlier spend and reports discontinuity after a cumulative counter reset", async () => {
        const owner = await createUsageOwner("series-reset");
        await db.usageEvent.createMany({
            data: [
                buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:00:00.000Z", scope: "session_cumulative", totalTokens: 100 }),
                buildUsageEvent({ ...owner, observedAt: "2026-07-02T10:00:00.000Z", scope: "session_cumulative", totalTokens: 40 }),
                buildUsageEvent({ ...owner, observedAt: "2026-07-03T10:00:00.000Z", scope: "session_cumulative", totalTokens: 60 }),
            ],
        });

        const result = await querySession(owner.accountId, owner.sessionId);

        expect(result.totals.tokens.total).toBe(160);
        expect(result.series?.map((bucket) => bucket.tokens.total)).toEqual([100, 40, 20]);
        expect(result.series?.reduce<number | null>((sum, bucket) => addUsageMeasurements(sum, bucket.tokens.total), null)).toBe(160);
        expect(result.coverage?.reasons).toContain("counter_discontinuity");
    });

    it("attributes cumulative differences to the later snapshot bucket", async () => {
        const owner = await createUsageOwner("series-differences");
        await db.usageEvent.createMany({
            data: [
                buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:00:00.000Z", scope: "session_cumulative", totalTokens: 100 }),
                buildUsageEvent({ ...owner, observedAt: "2026-07-02T10:00:00.000Z", scope: "session_cumulative", totalTokens: 140 }),
            ],
        });

        const result = await querySession(owner.accountId, owner.sessionId);

        expect(result.totals.tokens.total).toBe(140);
        expect(result.series?.map((bucket) => bucket.tokens.total)).toEqual([100, 40]);
        expect(result.series?.reduce<number | null>((sum, bucket) => addUsageMeasurements(sum, bucket.tokens.total), null)).toBe(140);
    });

    it("continues summing pure turn-delta groups", async () => {
        const owner = await createUsageOwner("deltas");
        await db.usageEvent.createMany({
            data: [
                buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:00:00.000Z", scope: "turn_delta", totalTokens: 10 }),
                buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:05:00.000Z", scope: "turn_delta", totalTokens: 20 }),
            ],
        });

        const result = await querySession(owner.accountId, owner.sessionId);

        expect(result.totals.tokens.total).toBe(30);
        expect(result.series?.map((bucket) => bucket.tokens.total)).toEqual([30]);
    });

    it("excludes legacy bridge rows when the same in-range session has native usage", async () => {
        const owner = await createUsageOwner("legacy-read-dedup");
        await db.usageEvent.createMany({
            data: [
                buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:00:00.000Z", scope: "turn_delta", totalTokens: 10 }),
                {
                    ...buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:01:00.000Z", scope: "turn_delta", totalTokens: 10 }),
                    agentId: "legacy",
                    source: "legacy_usage_report",
                },
            ],
        });

        const result = await querySession(owner.accountId, owner.sessionId);

        expect(result.totals.tokens.total).toBe(10);
        expect(result.totals.eventCount).toBe(1);
    });

    it("excludes Team-only admission and external-terminal rows from personal analytics", async () => {
        const owner = await createUsageOwner("team-only-sources");
        const observedAt = new Date("2026-07-01T10:00:00.000Z");
        await db.usageEvent.createMany({
            data: [
                buildUsageEvent({ ...owner, observedAt: observedAt.toISOString(), scope: "turn_delta", totalTokens: 10 }),
                {
                    accountId: owner.accountId,
                    sessionId: owner.sessionId,
                    observedAt,
                    agentId: "team_credential_broker",
                    source: "team_credential_admission",
                    scope: "turn_delta",
                    requestCount: 1,
                    teamCredentialResourceId: "resource-personal-exclusion",
                    teamCredentialActorAccountId: owner.accountId,
                },
                {
                    accountId: owner.accountId,
                    sessionId: owner.sessionId,
                    observedAt,
                    agentId: "team_credential_broker",
                    source: "team_credential_external_terminal",
                    scope: "turn_delta",
                    totalTokens: 40,
                    inputTokens: 40,
                    teamCredentialResourceId: "resource-personal-exclusion",
                    teamCredentialActorAccountId: owner.accountId,
                },
            ],
        });

        const result = await querySession(owner.accountId, owner.sessionId);

        expect(result.totals.eventCount).toBe(1);
        expect(result.totals.tokens.total).toBe(10);
    });

    it("keeps series and premium timeline day buckets aligned regardless of server timezone", async () => {
        const owner = await createUsageOwner("timezone-owner");
        await db.usageEvent.createMany({
            data: buildUsageEvent({
                ...owner,
                observedAt: "2026-07-01T23:30:00.000Z",
                scope: "turn_delta",
                totalTokens: 10,
            }),
        });
        const previousTimeZone = process.env.TZ;
        process.env.TZ = "Asia/Tokyo";
        try {
            const result = await querySession(owner.accountId, owner.sessionId, {
                includeModelTimeline: true,
            });

            const bucketStartMs = Date.UTC(2026, 6, 1);
            expect(result.series).toMatchObject([{ bucketStartMs, tokens: { total: 10 } }]);
            expect(result.modelTimeline).toMatchObject([{ bucketStartMs, leaders: [{ tokens: { total: 10 } }] }]);
        } finally {
            process.env.TZ = previousTimeZone;
        }
    });

    it("shifts day boundaries by a client-supplied minutes-east offset", async () => {
        const owner = await createUsageOwner("timezone-offset");
        await db.usageEvent.createMany({
            data: buildUsageEvent({
                ...owner,
                observedAt: "2026-07-01T23:30:00.000Z",
                scope: "turn_delta",
                totalTokens: 10,
            }),
        });

        const result = await querySession(owner.accountId, owner.sessionId, {
            timeZoneOffsetMinutes: 120,
        });

        expect(result.series?.[0]?.bucketStartMs).toBe(Date.UTC(2026, 6, 1, 22, 0, 0));
    });

    it("uses insights sessionsUsed as the messageStats session count", async () => {
        const owner = await createUsageOwner("message-session-count");
        await db.usageEvent.createMany({
            data: buildUsageEvent({
                ...owner,
                observedAt: "2026-07-01T10:00:00.000Z",
                scope: "turn_delta",
                totalTokens: 10,
            }),
        });

        const result = await querySession(owner.accountId, owner.sessionId, {
            includeInsights: true,
            includeMessageStats: true,
        });

        expect(result.insights?.sessionsUsed).toBe(1);
        expect(result.messageStats?.sessionCount).toBe(result.insights?.sessionsUsed);
    });

    it("adds mode-consistent effective cost while preserving raw cost sums", async () => {
        const owner = await createUsageOwner("effective-cost");
        await db.usageEvent.createMany({
            data: [
                {
                    ...buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:00:00.000Z", scope: "turn_delta", totalTokens: 10 }),
                    reportedCostUsd: 0.12,
                    estimatedCostUsd: 0.09,
                },
                {
                    ...buildUsageEvent({ ...owner, observedAt: "2026-07-01T10:05:00.000Z", scope: "turn_delta", totalTokens: 20 }),
                    reportedCostUsd: 0,
                    estimatedCostUsd: 0.2,
                },
            ],
        });

        const result = await querySession(owner.accountId, owner.sessionId, {
            costMode: "estimated",
            breakdowns: ["agent"],
            includeLeaders: true,
            includeModelTimeline: true,
        });

        expect(result.totals.cost.reportedUsd).toBe(0.12);
        expect(result.totals.cost.estimatedUsd).toBeCloseTo(0.29);
        expect(result.totals.cost.effectiveUsd).toBeCloseTo(0.29);
        expect(result.breakdowns?.agent?.[0]?.cost.effectiveUsd).toBeCloseTo(0.29);
        expect(result.leaders?.agents?.[0]?.cost?.effectiveUsd).toBeCloseTo(0.29);
        expect(result.modelTimeline?.[0]?.leaders[0]?.cost?.effectiveUsd).toBeCloseTo(0.29);

        const automatic = await querySession(owner.accountId, owner.sessionId, {
            costMode: "auto",
            breakdowns: ["agent"],
            includeLeaders: true,
            includeModelTimeline: true,
        });

        const priced = estimateUsageModelCost("gpt-5.4-mini", {
            input: 20, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 20,
        }, automatic.priceCatalog);
        expect(priced).not.toBeNull();
        const bestAvailable = 0.12 + priced!.total;
        expect(automatic.totals.cost.effectiveUsd).toBeCloseTo(bestAvailable, 10);
        expect(automatic.breakdowns?.agent?.[0]?.cost.effectiveUsd).toBeCloseTo(bestAvailable, 10);
        expect(automatic.leaders?.agents?.[0]?.cost?.effectiveUsd).toBeCloseTo(bestAvailable, 10);
        expect(automatic.modelTimeline?.[0]?.leaders[0]?.cost?.effectiveUsd).toBeCloseTo(bestAvailable, 10);
        expect(automatic.costPresentation).toMatchObject({ mode: "auto", effectiveUsd: expect.closeTo(bestAvailable, 10),
            currency: "USD", source: "best_available" });
        expect(automatic.totals.cost.reportedUsd).toBe(0.12);
        expect(automatic.totals.cost.estimatedUsd).toBeCloseTo(0.29);
        expect(automatic.costFacts).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: "reported", amountUsd: 0.12 }),
            expect.objectContaining({ kind: "estimated", amountUsd: expect.closeTo(0.29) }),
        ]));
    });
});
