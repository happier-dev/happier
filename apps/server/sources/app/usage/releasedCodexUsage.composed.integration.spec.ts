import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { estimateUsageModelCost } from '@happier-dev/protocol/usage/usageCost';
import { readUsageAccountingMetadata, UsageAnalyticsQueryRequestSchema, UsageAnalyticsQueryResponseSchema, UsageEventIngestRequestSchema, UsageNativeEventIngestBatchRequestSchema, USAGE_NATIVE_EVENT_INGEST_BATCH_PATH } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { withCodexNativeAttachFixture } from '../../../../../packages/plugins/codex/src/agent/runtime/appServer/runtime.nativeAttach.test-support';
import { createNativeAgentSessionUsageObserver } from '../../../../cli/src/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { readOrCreateDeviceLocalSecretStorage } from '../../../../cli/src/daemon/deviceLocalSecretStorage';
import { buildUsageEventIngestRequest } from '../../../../cli/src/usage/buildUsageEventIngestRequest';
import { accountUsageRoutePaths } from '../api/routes/account/accountUsageRoutePaths';
import { createCodexExternalSessionsContribution } from '../../../../../packages/plugins/codex/src/agent/surfaces/sessions/external/contribution';
import { resolveExternalSessionIdentityTag } from '../../../../cli/src/api/session/external/linking/externalSessionTagLookupCandidates';
import { createNativeUsageCollector } from '../../../../cli/src/usage/collector/nativeUsageCollector';
import { createNativeUsageCaptureStore } from '../../../../cli/src/usage/collector/nativeUsageCaptureState';
import { createUsageObservationPublisher } from '../../../../cli/src/usage/createUsageObservationPublisher';
import { ExecutionBudgetRegistry } from '../../../../cli/src/daemon/executionBudget/ExecutionBudgetRegistry';
import { registerAccountUsageRoutes } from '../api/routes/account/registerAccountUsageRoutes';
import { withAuthenticatedTestApp } from '../api/testkit/sqliteFastify';
import { ingestNativeUsageEvents } from './ingestUsageEvent';
import { applyPostgresMigrations } from '../../../scripts/prismaMigrations';
import { db, initDbPglite, shutdownDbPglite } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { applyEnvValues, restoreEnv, snapshotEnv } from '@/testkit/env';
import { captureUsageAnalyticsInTx, projectUsageAnalytics, queryUsageAnalytics } from './usageQueryService';
import { recordUsageEvent } from './usageWriteService';

const day = 86_400_000;
const today = Math.floor(Date.now() / day) * day;
const start = today - day;
const agent = { pluginId: 'happier.agent.codex', localId: 'codex' };

async function createUpgradeSession(root: string) {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const { id: machineId } = await db.machine.create({ data: { accountId, id: `machine-${accountId}`, metadata: '{}' } });
    const { id: sessionId } = await db.session.create({
        data: { accountId, tag: 'upgrade', encryptionMode: 'plain', metadata: '{}' },
    });
    const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(root, `device-${accountId}.key`) });
    return { accountId, machineId, sessionId, storage };
}

type Session = Awaited<ReturnType<typeof createUpgradeSession>>;

async function writeReleasedReport(session: Session, threadId: string, input: number, output: number, key = `codex-app-server:${threadId}`) {
    // cli-v0.2.28 Codex notification -> server-v0.2.29 recordSessionUsageReport.
    // The released writer upserted this scalar payload, without a UsageEvent.
    const at = new Date(start + day - 1_000);
    const data = { tokens: { input, output, cache_read: Math.floor(input / 2), thought: 0, total: input + output }, cost: { total: 0 } };
    await db.usageReport.upsert({
        where: { accountId_sessionId_key: { accountId: session.accountId, sessionId: session.sessionId, key } },
        create: { accountId: session.accountId, sessionId: session.sessionId, key, data, createdAt: at, updatedAt: at },
        update: { data, updatedAt: at },
    });
}

async function publish(session: Session, threadId: string, total: [number, number], last: [number, number], exact: boolean, afterPublish?: (fixture: { directory: string }, storage: Awaited<ReturnType<typeof readOrCreateDeviceLocalSecretStorage>>) => Promise<void>) {
    await withCodexNativeAttachFixture(async fixture => {
        const native = await fixture.openConfiguredSession(threadId);
        const { storage } = session;
        const writes: ReturnType<typeof recordUsageEvent>[] = [];
        const observe = createNativeAgentSessionUsageObserver({
            provider: 'codex',
            resolveAccountingWitness: async nativeSessionId => ({
                authority: { serverId: 'home', accountId: session.accountId, machineId: session.machineId },
                storage, agent, nativeSessionId,
            }),
            publish(input) {
                const request = UsageEventIngestRequestSchema.parse(buildUsageEventIngestRequest({
                    ...input, sessionId: session.sessionId, machineId: session.machineId,
                }));
                expect(readUsageAccountingMetadata(request.metadata)?.nativeSessionKey).toMatch(/^[a-f0-9]{64}$/);
                expect(JSON.stringify(request)).not.toContain(threadId);
                writes.push(recordUsageEvent(session.accountId, request));
            },
        }, () => true, 'upgrade-incarnation');
        const subscription = native.watch(event => {
            if (event.kind === 'usage-observed') observe(event, event.attribution);
        });
        const breakdown = ([inputTokens, outputTokens]: [number, number]) => ({
            inputTokens, outputTokens, cachedInputTokens: Math.floor(inputTokens / 2), cacheWriteInputTokens: 0,
            reasoningOutputTokens: 0, totalTokens: inputTokens + outputTokens,
        });
        const location = { threadId, turnId: 'provider-turn-1' };
        try {
            expect(await native.send({ inputIds: ['input'], input: { text: 'continue' },
                delivery: { kind: 'newTurn', turnId: 'turn' } })).toMatchObject({ status: 'admitted' });
            if (exact) {
                fixture.emitNotification('rawResponse/completed', { ...location, responseId: 'response', usage: breakdown(last) });
                await expect.poll(() => writes.length).toBe(1);
            }
            fixture.emitNotification('thread/tokenUsage/updated', {
                ...location, tokenUsage: { total: breakdown(total), last: breakdown(last) },
            });
            await expect.poll(() => writes.length).toBe(exact ? 2 : 1);
            expect(await Promise.all(writes)).toEqual(writes.map(() => expect.objectContaining({ ok: true })));
        } finally {
            subscription.dispose();
            await native.dispose();
        }
        await afterPublish?.(fixture, storage);
    }, { initiallyMaterialized: true, threadResumeModel: 'gpt-5' });
}

function usageQuery(session: Session, startMs: number, scoped: boolean) {
    return UsageAnalyticsQueryRequestSchema.parse({
        dateRange: { startMs, endMs: today + day }, granularity: 'day', includeSeries: true,
        ...(scoped ? { filters: { sessionIds: [session.sessionId] } } : {}),
    });
}

async function expectReaders(session: Session, expected: number, { startMs = start, scoped = false, days }: {
    startMs?: number; scoped?: boolean; days?: number[];
} = {}) {
    const request = usageQuery(session, startMs, scoped);
    const page = await queryUsageAnalytics(session.accountId, request, undefined, false);
    const snapshot = await inReadSnapshot(tx => captureUsageAnalyticsInTx(tx, session.accountId, request));
    const captured = projectUsageAnalytics(snapshot, request);
    expect([page.totals.tokens.total, captured.totals.tokens.total]).toEqual([expected, expected]);
    if (days) {
        expect(page.series?.map(bucket => bucket.tokens.total)).toEqual(days);
        expect(captured.series?.map(bucket => bucket.tokens.total)).toEqual(days);
    }
    expect(captured.totals.tokens).toEqual(page.totals.tokens);
    expect(captured.totals.cost).toEqual(page.totals.cost);
    return { page, captured };
}

describe.each(['sqlite', 'pglite'] as const)('released Codex usage on %s', provider => {
    let sqlite: Awaited<ReturnType<typeof createLightSqliteHarness>> | undefined;
    let root: string | undefined;
    const originalEnv = snapshotEnv();
    const createSession = () => createUpgradeSession(root!);

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), 'released-codex-upgrade-'));
        if (provider === 'sqlite') {
            sqlite = await createLightSqliteHarness({ tempDirPrefix: 'released-codex-sqlite-' });
            return;
        }
        const databaseDir = join(root, 'pglite');
        const database = new PGlite(databaseDir);
        try {
            await database.waitReady;
            await applyPostgresMigrations({ db: database, migrationsDir: join(process.cwd(), 'prisma/migrations') });
        } finally {
            await database.close();
        }
        applyEnvValues({ HAPPIER_DB_PROVIDER: 'pglite', HAPPIER_SERVER_LIGHT_DB_DIR: databaseDir });
        await initDbPglite();
        await db.$connect();
    }, 120_000);

    afterAll(async () => {
        try {
            if (provider === 'sqlite') await sqlite?.close();
            else await shutdownDbPglite();
        } finally {
            restoreEnv(originalEnv);
            if (root) await rm(root, { recursive: true, force: true });
        }
    });

    it.each([true, false])('continues a released report with exact reply %s', async exact => {
        const session = await createSession();
        await writeReleasedReport(session, 'old-provider-thread', 80, 20);
        await publish(session, 'old-provider-thread', [100, 30], [20, 10], exact);
        const { page } = await expectReaders(session, 130, { days: [100, 30] });
        expect(page.totals.tokens).toMatchObject({ input: 100, cacheRead: 50, output: 30 });
        expect(page.totals.cost.reportedUsd).toBeNull();
        await expectReaders(session, 130, { scoped: true });
        const late = await expectReaders(session, 30, { startMs: today, scoped: true, days: [30] });
        const continuationPrice = estimateUsageModelCost('gpt-5', {
            input: 10, cacheRead: 10, cacheWrite: 0, output: 10, reasoning: 0, total: 30,
        });
        expect(continuationPrice?.estimatedUsd).toBeGreaterThan(0);
        for (const result of [late.page, late.captured]) {
            expect(result.totals.tokens).toMatchObject({ input: 20, cacheRead: 10, output: 10 });
            expect(result.totals.cost.reportedUsd).toBeNull();
            expect(result.totals.cost.estimatedUsd).toBeCloseTo(continuationPrice!.estimatedUsd, 10);
            expect(result.coverage.reasons).not.toContain('missing_baseline');
        }
    });

    it('keeps the unexplained part of an earlier balance greater than the report', async () => {
        const session = await createSession();
        await writeReleasedReport(session, 'old-provider-thread', 80, 20);
        await publish(session, 'old-provider-thread', [116, 34], [20, 10], false);
        await expectReaders(session, 150, { days: [100, 50] });
        await expectReaders(session, 50, { startMs: today, days: [50] });
    });

    it('uses each of two reports and two continuations once', async () => {
        const session = await createSession();
        await writeReleasedReport(session, 'old-provider-thread', 80, 20);
        await writeReleasedReport(session, 'other-provider-thread', 15, 5);
        await publish(session, 'old-provider-thread', [100, 30], [20, 10], true);
        await publish(session, 'other-provider-thread', [45, 15], [30, 10], false);
        await expectReaders(session, 190, { days: [120, 70] });
    });

    it.each([
        { name: 'new thread with an exact reply', threadId: 'new-provider-thread', total: [90, 20], last: [90, 20], expected: 210, exact: true },
        { name: 'lower restart without exact replies', threadId: 'old-provider-thread', total: [32, 8], last: [16, 4], expected: 140, exact: false },
    ] as const)('keeps the entire $name', async ({ threadId, total, last, expected, exact }) => {
        const session = await createSession();
        await writeReleasedReport(session, 'old-provider-thread', 80, 20);
        await publish(session, threadId, [...total], [...last], exact);
        await expectReaders(session, expected, { days: [100, expected - 100] });
    });

    it('treats the released Codex zero as unknown and keeps another writer’s zero', async () => {
        const session = await createSession();
        await writeReleasedReport(session, 'old-provider-thread', 80, 20);
        expect((await expectReaders(session, 100)).page.totals.cost.reportedUsd).toBeNull();
        await writeReleasedReport(session, 'unused', 7, 3, 'claude-inference:message');
        expect((await expectReaders(session, 110)).page.totals.cost.reportedUsd).toBe(0);
    });

    it('combines the released report with a subsequently consented import of the same history', async () => {
        const session = await createSession();
        const threadId = 'imported-provider-thread';
        await writeReleasedReport(session, threadId, 80, 20);
        await publish(session, threadId, [100, 30], [20, 10], true, async ({ directory }, storage) => {
            const authority = { serverId: 'home', accountId: session.accountId, machineId: session.machineId };
            const contribution = createCodexExternalSessionsContribution({ env: { CODEX_HOME: directory } });
            const source = { kind: 'codexHome', home: 'user', homePath: directory };
            const descriptor = { agent, source, root: directory, sourceKey: directory, supported: true };
            const externalIdentityTag = resolveExternalSessionIdentityTag({ machineId: session.machineId, agentId: 'codex', remoteSessionId: threadId }, descriptor.sourceKey);
            await db.session.update({ where: { id: session.sessionId }, data: { externalIdentityTag } });
            const records = [
                { type: 'session_meta', payload: { id: threadId } },
                { type: 'turn_context', payload: { turn_id: 'old-turn', model: 'gpt-5' } },
                { type: 'token_usage_record', payload: { thread_id: threadId, response_id: 'old-response', turn_id: 'old-turn',
                    usage: { input_tokens: 80, output_tokens: 20, cached_input_tokens: 40, total_tokens: 100 } } },
            ];
            const rollout = join(directory, 'sessions');
            await mkdir(rollout, { recursive: true });
            await writeFile(join(rollout, 'rollout.jsonl'), records.map((record, index) =>
                JSON.stringify({ ...record, timestamp: new Date(start + 1_000 + index).toISOString() }) + '\n').join(''));
            const collector = createNativeUsageCollector({
                authority, storage, store: createNativeUsageCaptureStore({ authority, storage, path: join(directory, 'capture.sealed') }),
                budgetRegistry: new ExecutionBudgetRegistry(),
                discoverSources: async () => [descriptor],
                resolveRoot: async () => descriptor,
                readAccounting: (capture, signal) => contribution.readAccounting!({ source: capture.source, cursor: capture.cursor, signal }),
                subscribeSource: async () => ({ dispose() {} }),
                nativeSessionLinks: {
                    waitForBackfill: async () => true,
                    resolve: async (_source, threads) => ({
                        claims: new Map([...threads.keys()].map(key => [key, { sessionId: session.sessionId, externalIdentityTag }])),
                        failed: false,
                    }),
                },
                publishNativeBatch: createUsageObservationPublisher({ token: 'token', apiServerUrl: 'https://home.test',
                    emitUsageEvent: () => null,
                    async postJson({ path, body }) {
                        expect(path).toBe(USAGE_NATIVE_EVENT_INGEST_BATCH_PATH);
                        const batch = UsageNativeEventIngestBatchRequestSchema.parse(body);
                        return { ok: true, data: await ingestNativeUsageEvents(session.accountId, batch.events, () => false, batch.sourceCoverage) };
                    },
                }).publishNativeBatch,
                deleteHistory: async () => { throw new Error('Unexpected history deletion'); },
            });
            try {
                const [capture] = await collector.discover();
                await collector.setConsent(capture.sourceId, true);
                await collector.flushPending();
                expect(await db.usageEvent.findFirst({ where: { accountId: session.accountId, source: 'codex-native-accounting' } }))
                    .toMatchObject({ sessionId: session.sessionId, totalTokens: 100 });
                await expectReaders(session, 130, { scoped: true, days: [100, 30] });
                await expectReaders(session, 30, { scoped: true, startMs: today });
            } finally {
                await collector.dispose();
            }
        });
    });

    it('reconciles an owner’s Session Usage and preserves Account scope for a grant holder', async () => {
        const session = await createSession();
        const recipient = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.sessionGrant.create({ data: { sessionId: session.sessionId, createdByAccountId: session.accountId,
            accountId: recipient.id, accessLevel: 'view', principalKind: 'account' } });
        await writeReleasedReport(session, 'old-provider-thread', 80, 20);
        await publish(session, 'old-provider-thread', [100, 30], [20, 10], true);
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const query = (accountId: string) => app.inject({ method: 'POST', url: accountUsageRoutePaths.analyticsQuery,
                headers: { 'x-test-user-id': accountId }, payload: usageQuery(session, start, true) });
            const owner = await query(session.accountId);
            const shared = await query(recipient.id);
            expect([owner.statusCode, shared.statusCode]).toEqual([200, 200]);
            const ownerTotal = UsageAnalyticsQueryResponseSchema.parse(owner.json()).totals.tokens.total;
            const sharedTotal = UsageAnalyticsQueryResponseSchema.parse(shared.json()).totals.tokens.total;
            expect([ownerTotal, sharedTotal ?? 0]).toEqual([130, 0]);
            expect((await query(outsider.id)).statusCode).toBe(404);
        });
    });

});
