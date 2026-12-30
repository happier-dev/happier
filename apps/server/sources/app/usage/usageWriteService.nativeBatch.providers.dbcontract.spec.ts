import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { USAGE_SESSION_EVIDENCE_PATH } from '@happier-dev/protocol/usage/usageSessionEvidence';
import { UsageNativeEventIngestBatchResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { registerAccountUsageRoutes } from '@/app/api/routes/account/registerAccountUsageRoutes';
import { registerNativeUsageCoverageRouteTests } from '@/app/api/routes/account/nativeUsageCoverageRoute.testkit';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { SESSION_ACCESS_SESSION_BATCH_SIZE } from '@/app/session/access/sessionAccess';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db, initDbMysql, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { storageSql } from '@/storage/storageSql';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { createUsageEventRetentionRule } from '@/app/retention/rules/usageEventRetentionRule';
import { readRetentionPolicyFromEnv } from '@/app/retention/config/readRetentionPolicyFromEnv';
import { eventRouter } from '@/app/events/eventRouter';
import { readRunnerUsageThreads } from './readNativeUsageBatchRows';
import { registerNativeUsageSumTests } from './nativeUsageSums.testkit';
import { settleUsageCount } from './counted/usageCount';
import { deleteNativeUsageHistory, recordNativeUsageEventBatch } from './usageWriteService';

const provider = process.env.HAPPIER_DB_PROVIDER;
const isMysql = provider === 'mysql';

describe.skipIf(provider !== 'postgres' && !isMysql)('native Usage batch write on network databases', () => {
    beforeAll(async () => {
        const disposableUrl = isMysql ? process.env.HAPPIER_TEST_MYSQL_DATABASE_URL : process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
        if (!process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID || !disposableUrl || process.env.DATABASE_URL !== disposableUrl) {
            throw new Error('Requires the disposable DB-contract container');
        }
        if (isMysql) await initDbMysql();
        else initDbPostgres();
        await db.$connect();
    });

    afterAll(async () => {
        await shutdownDbClient();
    });

    registerNativeUsageCoverageRouteTests();
    registerNativeUsageSumTests();

    it('reads only exact Runner thread keys, including case and trailing spaces', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const observedAt = new Date(500);
        const exact = 'abcdef';
        const uppercase = exact.toUpperCase();
        const padded = exact + ' ';
        try {
            await db.usageEvent.createMany({ data: [exact, uppercase, padded, 'unrelated'].map(nativeSessionKey => ({
                accountId: account.id, observedAt, agentId: 'codex', source: 'runtime', scope: 'turn_delta',
                metadata: { usageAccounting: { path: 'runtime', nativeSessionKey } },
            })) });
            const returnedRows: number[] = [];
            const stop = observePrismaRequests(db, { after({ rawSql }, result) {
                if (rawSql?.includes('nativeSessionKey') && Array.isArray(result)) returnedRows.push(result.length);
            } });
            try {
                for (const requested of [[exact], [padded], [uppercase], [exact, padded, uppercase]]) {
                    const threads = await db.$transaction(tx =>
                        readRunnerUsageThreads(tx, account.id, new Set(requested), observedAt.getTime(), observedAt.getTime()));
                    expect(threads).toEqual(new Set(requested));
                }
                expect(returnedRows).toEqual([1, 1, 1, 3]);
            } finally { stop(); }
        } finally {
            await db.usageEvent.deleteMany({ where: { accountId: account.id } });
            await db.account.delete({ where: { id: account.id } });
        }
    });

    it('updates native retention boundaries in one statement per Account while preserving earlier coverage loss', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const accountId = account.id;
        const machineId = randomUUID();
        const source = randomUUID();
        const event = (stream: string, observedAtMs: number) => ({
            id: randomUUID(), accountId, machineId, observedAt: new Date(observedAtMs),
            agentId: 'codex', scope: 'session_cumulative', isCumulative: true, source: 'codex-native',
            requestCount: 1, totalTokens: 10, externalKey: randomUUID(), contextUsedTokens: 5,
            metadata: { captureOrigin: 'native', diagnostic: 'discard expired detail',
                accountingSubject: { kind: 'native', machineId, sourceRootKey: source, nativeSessionKey: stream,
                    agent: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                usageAccounting: { path: 'native', status: 'available', historyComplete: true } },
        });
        await db.machine.create({ data: { id: machineId, accountId, metadata: '{}' } });
        const policy = readRetentionPolicyFromEnv({});
        const sweep = () => createUsageEventRetentionRule().run({ policy: { ...policy, enabled: true,
            domains: { ...policy.domains, usageEvents: { mode: 'delete_older_than', days: 1 } } },
            now: new Date(86_400_000 + 50), batchSize: 10, maxDeletesPerRulePerRun: 10, dryRun: false });
        const retained = event('prior', 10);
        const older = event('prior', 5);
        const promoted = [event('new-first', 10), event('new-second', 10)];
        try {
            await db.usageEvent.create({ data: retained });
            await sweep();
            await db.usageEvent.createMany({ data: [older, ...promoted] });
            let updates = 0;
            const stop = observePrismaRequests(db, { after(request) {
                if (request.action === 'updateOne' && request.model === 'UsageEvent'
                    || request.action === 'executeRaw' && /\bUPDATE\b[^;]+\bUsageEvent\b/.test(JSON.stringify(request.args))) updates++;
            } });
            try {
                await expect(sweep()).resolves.toMatchObject({ deleted: 1 });
                expect(updates, 'USAGE boundary update statements').toBe(1);
            } finally { stop(); }
            const rows = await db.usageEvent.findMany({ where: { accountId, machineId } });
            expect(rows).toHaveLength(3);
            for (const row of rows) {
                expect(row).toMatchObject({ scope: 'retention_boundary', requestCount: 0, externalKey: null,
                    contextUsedTokens: null, totalTokens: 10,
                    metadata: { retentionAffectedSinceMs: row.id === retained.id ? older.observedAt.getTime() : row.observedAt.getTime() } });
                expect(row.metadata).not.toHaveProperty('diagnostic');
            }
            await settleUsageCount(accountId);
            expect(await db.usageCounted.findMany({ where: { accountId }, select: { retentionBoundary: true, events: true } }))
                .toEqual(Array.from({ length: 3 }, () => ({ retentionBoundary: true, events: 0 })));
        } finally {
            await db.usageEvent.deleteMany({ where: { accountId, machineId } });
            await db.machine.delete({ where: { id: machineId } });
            await db.account.delete({ where: { id: accountId } });
        }
    });

    it.each(['Machine', 'Session', 'AccessKey', 'UsageEvent'] as const)(
        'holds the read %s row until native batch settlement',
        async table => {
            const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const other = table === 'AccessKey'
                ? await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } })
                : account;
            const machine = await db.machine.create({
                data: { id: randomUUID(), accountId: other.id, metadata: '{}' },
            });
            try {
                const session = table === 'Session' || table === 'AccessKey'
                    ? await db.session.create({
                        data: { accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
                    })
                    : null;
                const binding = table === 'AccessKey' && session
                    ? await db.accessKey.create({
                        data: { accountId: account.id, machineId: machine.id, sessionId: session.id, data: 'fixture' },
                    })
                    : null;
                const event = {
                    subject: { kind: 'native', machineId: machine.id, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                        sourceRootKey: 'fixture-root', nativeSessionKey: 'fixture-session' },
                    sessionId: session?.id, observedAt: 10, agentId: 'codex', source: 'codex-native',
                    scope: 'turn_delta', externalKey: 'f2-lock', isCumulative: false,
                    tokens: { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
                    cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
                    accounting: { status: 'available', asOfMs: 10 },
                } satisfies Parameters<typeof recordNativeUsageEventBatch>[1][number];
                const events = table === 'Machine'
                    ? [event, ...Array.from({ length: 66 }, (_, i) => ({ ...event, externalKey: `f2-lock-${i}` }))]
                    : [event];
                const newer = { ...event, tokens: { ...event.tokens, input: 2, total: 2 },
                    accounting: { ...event.accounting, asOfMs: 20 } };
                const seed = table === 'UsageEvent'
                    ? await recordNativeUsageEventBatch(account.id, [newer], () => false, 1)
                    : null;
                if (seed) expect(seed).toMatchObject({ acknowledgedCount: 1 });
                const replay = seed ? await db.usageEvent.findFirstOrThrow({ where: { accountId: account.id } }) : null;
                const targetId = { Machine: machine.id, Session: session?.id, AccessKey: binding?.id, UsageEvent: replay?.id }[table];
                if (!targetId) throw new Error('Missing fixture row');

                const { identifier, sql } = storageSql();
                const target = identifier(table);
                const id = identifier('id');
                const readers = new Map<string, number>();
                let writerTx: string | undefined;
                let crossedReadBoundary = false;
                const stop = observePrismaRequests(db, { async after(request) {
                    if (!request.transactionId) return;
                    const raw = request.action === 'queryRaw' ? JSON.stringify(request.args) : '';
                    // Report lookup enqueues related conversations; these are the authority locks.
                    const readTable = request.action === 'findMany' && request.model !== 'UsageReport' ? request.model
                        : /\b(?:FOR KEY SHARE|LOCK IN SHARE MODE)\b/.test(raw)
                            ? /\b(?:Machine|Session|AccessKey|UsageEvent)\b/.exec(raw)?.[0]
                            : undefined;
                    if (!readTable) return;
                    writerTx ??= request.transactionId;
                    if (writerTx !== request.transactionId) return;
                    readers.set(readTable, (readers.get(readTable) ?? 0) + 1);
                    if (readTable !== 'UsageEvent' || crossedReadBoundary) return;
                    crossedReadBoundary = true;
                    // The writer is still open, after its last set read and before
                    // the first savepoint. A nested call on the root client takes
                    // a separate connection. SKIP LOCKED avoids timing guesses.
                    const deleted = await db.$transaction(async contender => {
                        const available = await contender.$queryRaw<{ id: string }[]>(
                            sql.sql`SELECT ${id} FROM ${target} WHERE ${id} = ${targetId} FOR UPDATE SKIP LOCKED`,
                        );
                        if (!available.length) return 0;
                        return contender.$executeRaw(sql.sql`DELETE FROM ${target} WHERE ${id} = ${targetId}`);
                    });
                    // On RED the disposable deletion has committed. Fail here so
                    // the outer writer rolls back before settling anything.
                    expect(deleted).toBe(0);
                } });
                try {
                    expect(await recordNativeUsageEventBatch(account.id, events, () => false, events.length))
                        .toMatchObject({ acknowledgedCount: events.length });
                    expect(crossedReadBoundary).toBe(true);
                    expect(Object.fromEntries(readers)).toEqual({
                        Machine: 1, UsageEvent: 1,
                        ...(session ? { Session: 1 } : {}),
                        ...(binding ? { AccessKey: 1 } : {}),
                    });
                } finally {
                    stop();
                }

                expect(await db.usageEvent.findFirst({ where: { accountId: account.id, externalKey: event.externalKey } }))
                    .toMatchObject({ observedAt: new Date(10), totalTokens: seed ? 2 : 1 });
                if (seed) {
                    expect(await deleteNativeUsageHistory(account.id, {
                        machineId: machine.id, sourceRootKey: event.subject.sourceRootKey,
                    })).toEqual({ ok: true, deletedEventCount: 1 });
                    expect(await db.usageEvent.count({ where: { accountId: account.id } })).toBe(0);
                } else {
                    expect(await db.$executeRaw(sql.sql`DELETE FROM ${target} WHERE ${id} = ${targetId}`)).toBe(1);
                }
            } finally {
                await db.accessKey.deleteMany({ where: { accountId: account.id } });
                await db.session.deleteMany({ where: { accountId: account.id } });
                await db.machine.deleteMany({ where: { id: machine.id } });
                await db.account.deleteMany({ where: { id: { in: [account.id, other.id] } } });
            }
        },
    );

    it('reads one state and one message evidence statement per chunk without transaction framing', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const sessions = Array.from({ length: SESSION_ACCESS_SESSION_BATCH_SIZE + 1 }, () => ({
            id: randomUUID(), accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
        }));
        try {
            await db.session.createMany({ data: sessions });
            const evidenceReads: Array<{ kind: string; framed: boolean }> = [];
            const stop = observePrismaRequests(db, { before(request) {
                if (request.action !== 'queryRaw') return;
                const sql = JSON.stringify(request.args);
                const kind = sql.includes('usage_state') ? 'state' : sql.includes('envelopeType') ? 'messages' : null;
                if (kind) evidenceReads.push({ kind, framed: request.transactionId !== undefined });
            } });
            try {
                await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
                    const response = await app.inject({
                        method: 'POST', url: USAGE_SESSION_EVIDENCE_PATH,
                        headers: { 'x-test-user-id': owner.id, ...currentAccountStoredContentCompatibilityHeaders },
                        payload: { nowMs: Date.now(), requests: [{ sessionIds: sessions.map(row => row.id), query: normalizeUsageQuery({
                            period: { relative: '90days' }, includeTranscriptEvidence: true, includeWorkEvidence: false,
                        }) }] },
                    });
                    expect(response.statusCode).toBe(200);
                    const body = response.json();
                    expect(body.results).toHaveLength(sessions.length);
                    expect(body.results.every((row: { messagesComplete?: boolean }) => row.messagesComplete)).toBe(true);
                });
                for (const kind of ['state', 'messages']) {
                    expect(evidenceReads.filter(read => read.kind === kind)).toEqual([
                        { kind, framed: false }, { kind, framed: false },
                    ]);
                }
            } finally { stop(); }
        } finally {
            await db.session.deleteMany({ where: { accountId: owner.id } });
            await db.account.delete({ where: { id: owner.id } });
        }
    });

    it.each(['unlinked', 'linked'] as const)(
        'uses one bulk savepoint for new %s events, one per changed update, and none for acknowledged replays',
        async (link) => {
            const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const machineId = randomUUID();
            try {
                await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: '{}' } });
                const session = link === 'linked' ? await db.session.create({
                    data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
                }) : null;
                const subject = { kind: 'native' as const, machineId, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                    sourceRootKey: 'fixture-root', nativeSessionKey: 'fixture-session', linkedSessionId: session?.id };
                if (session) await db.usageEvent.create({
                    data: { accountId: account.id, sessionId: session.id, machineId, observedAt: new Date(1),
                        agentId: 'codex', source: 'runtime', scope: 'turn_delta',
                        metadata: { captureOrigin: 'runtime', accountingSubject: subject } },
                });
                const events = Array.from({ length: 5 }, (_, i) => ({
                    subject,
                    observedAt: 10, agentId: 'codex', source: 'codex-native', scope: 'turn_delta',
                    externalKey: `cost-${i}`, isCumulative: false,
                    tokens: { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
                    cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
                } satisfies Parameters<typeof recordNativeUsageEventBatch>[1][number]));
                const changed = { ...events[0], observedAt: 11, tokens: { ...events[0].tokens, input: 2, total: 2 } };
                const mixed = [changed, ...events.slice(1)];
                await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
                    const submit = async (rows: typeof events) => {
                        const response = await app.inject({
                            method: 'POST', url: '/v2/usage-events/batch', headers: { 'x-test-user-id': account.id },
                            payload: { events: rows },
                        });
                        expect(response.statusCode).toBe(200);
                        expect(UsageNativeEventIngestBatchResponseSchema.parse(response.json())).toEqual({ acknowledgedCount: rows.length });
                    };
                    expect(await countSavepoints(() => submit(events))).toBe(1);
                    expect(await countSavepoints(() => submit(mixed))).toBe(1);
                    expect(await countSavepoints(() => submit(mixed))).toBe(0);
                });
                expect(await db.usageEvent.findMany({
                    where: { accountId: account.id, source: 'codex-native' }, orderBy: { externalKey: 'asc' }, select: { totalTokens: true },
                })).toEqual([{ totalTokens: 2 }, ...events.slice(1).map(() => ({ totalTokens: 1 }))]);
                await settleUsageCount(account.id);
                expect(await db.usageCounted.aggregate({ where: { accountId: account.id, description: { source: 'codex-native' } },
                    _sum: { totalTokens: true, events: true } })).toMatchObject({ _sum: { totalTokens: 6, events: 5 } });
            } finally {
                await db.session.deleteMany({ where: { accountId: account.id } });
                await db.machine.deleteMany({ where: { accountId: account.id } });
                await db.account.delete({ where: { id: account.id } });
            }
        },
    );

    it.each(['row', 'transaction'] as const)('settles a native batch after a %s storage failure', async (failureKind) => {
        const account = await db.account.create({ data: { id: randomUUID(), publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machineId = randomUUID();
        try {
            await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: '{}' } });
            const event = (externalKey: string) => ({
                subject: { kind: 'native', machineId, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                    sourceRootKey: 'fixture-root', nativeSessionKey: 'fixture-session' },
                observedAt: 10, agentId: 'codex', source: 'codex-native', externalKey,
                scope: 'turn_delta', isCumulative: false,
                tokens: { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
                cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
            });
            const rowRejected = failureKind === 'row';
            const table = rowRejected ? 'UsageEvent' : 'UsageCountedConversation';
            const quote = (identifier: string) => isMysql ? '`' + identifier + '`' : '"' + identifier + '"';
            const acceptsRow = rowRejected ? `${quote('externalKey')} <> 'f2-rejected'`
                : `${quote('subject')} NOT LIKE '%fixture-session%'`;
            await db.$executeRawUnsafe(
                `ALTER TABLE ${quote(table)} ADD CONSTRAINT usage_f2_fixture CHECK (${acceptsRow})`,
            );
            try {
                await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
                    const rejected = event('f2-rejected');
                    const response = await app.inject({
                        method: 'POST', url: '/v2/usage-events/batch', headers: { 'x-test-user-id': account.id },
                        payload: { events: [event('f2-prefix'), rejected, event('f2-tail')] },
                    });
                    expect(response.statusCode).toBe(200);
                    expect(await db.usageEvent.findMany({ where: { accountId: account.id }, select: { externalKey: true } }))
                        .toEqual(rowRejected ? [{ externalKey: 'f2-prefix' }] : []);
                    expect(UsageNativeEventIngestBatchResponseSchema.parse(response.json()))
                        .toEqual(rowRejected
                            ? { acknowledgedCount: 1, failure: { status: 400, error: 'Usage event could not be stored' } }
                            : { acknowledgedCount: 0, failure: { status: 500, error: 'Failed to save usage event' } });
                });
            } finally {
                const dropKind = isMysql ? 'CHECK' : 'CONSTRAINT';
                await db.$executeRawUnsafe(`ALTER TABLE ${quote(table)} DROP ${dropKind} usage_f2_fixture`);
            }
        } finally {
            await db.machine.deleteMany({ where: { accountId: account.id } });
            await db.account.delete({ where: { id: account.id } });
        }
    });

    it('stores and replays a running total past the 32-bit range', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machineId = randomUUID();
        const total = 2 ** 31 + 1;
        try {
            await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: '{}' } });
            const event = {
                subject: { kind: 'native', machineId, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                    sourceRootKey: 'fixture-root', nativeSessionKey: 'fixture-session' },
                observedAt: 10, agentId: 'codex', source: 'codex-native', externalKey: 'running-total',
                scope: 'session_cumulative', isCumulative: true,
                tokens: { input: total, output: 0, reasoning: 0, cacheRead: total, cacheWrite: 0, total },
                cost: { reportedUsd: null, estimatedUsd: null, currency: 'USD' },
            };
            await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
                const headers = { 'x-test-user-id': account.id };
                const post = async () => (await app.inject({ method: 'POST', url: '/v2/usage-events/batch', headers, payload: { events: [event] } })).json();
                expect(await post()).toEqual({ acknowledgedCount: 1 });
                expect(await post()).toEqual({ acknowledgedCount: 1 });
                await settleUsageCount(account.id);
                const response = await app.inject({ method: 'POST', url: '/v2/usage/query', headers, payload: { includeSeries: false } });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json().totals.tokens).toMatchObject({ total, cacheRead: total });
            });
        } finally {
            await db.machine.deleteMany({ where: { accountId: account.id } });
            await db.account.delete({ where: { id: account.id } });
        }
    });

    it('batches linked native witnesses, counter refreshes, and coalesces ephemeral wakes per batch', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machineId = randomUUID();
        const sessions = Array.from({ length: 3 }, () => ({
            id: randomUUID(), accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
        }));
        try {
            await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: '{}' } });
            await db.session.createMany({ data: sessions });
            const subjects = sessions.map((session, i) => ({
                kind: 'native' as const, machineId, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                sourceRootKey: 'fixture-root', nativeSessionKey: `batch-session-${i}`, linkedSessionId: session.id,
            }));
            await db.usageEvent.createMany({
                data: subjects.map(subject => ({
                    accountId: account.id, sessionId: subject.linkedSessionId, machineId, observedAt: new Date(1),
                    agentId: 'codex', source: 'runtime', scope: 'turn_delta',
                    metadata: { captureOrigin: 'runtime', accountingSubject: subject },
                })),
            });
            const events = Array.from({ length: 6 }, (_, i) => ({
                subject: subjects[i % subjects.length]!,
                observedAt: 10 + i, agentId: 'codex', source: 'codex-native', scope: 'turn_delta',
                externalKey: `linked-batch-${i}`, isCumulative: false,
                tokens: { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
                cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
            } satisfies Parameters<typeof recordNativeUsageEventBatch>[1][number]));

            let groupByCount = 0;
            let witnessSelectCount = 0;
            const emitSpy = vi.spyOn(eventRouter, 'emitEphemeral').mockImplementation(() => {});
            const stop = observePrismaRequests(db, { before(request) {
                if (request.model === 'UsageEvent' && request.action === 'groupBy') groupByCount++;
                if (request.model === 'UsageEvent' && request.action === 'findFirst') witnessSelectCount++;
            } });
            try {
                const result = await recordNativeUsageEventBatch(account.id, events, () => false, events.length);
                expect(result).toMatchObject({ acknowledgedCount: events.length });
            } finally {
                stop();
            }
            const usageWakes = emitSpy.mock.calls.filter(([delivery]) => delivery.payload.type === 'usage');
            emitSpy.mockRestore();
            expect(groupByCount).toBeLessThanOrEqual(1);
            if (!isMysql) expect(witnessSelectCount).toBe(0);
            expect(usageWakes).toHaveLength(1);
        } finally {
            await db.session.deleteMany({ where: { accountId: account.id } });
            await db.machine.deleteMany({ where: { accountId: account.id } });
            await db.account.delete({ where: { id: account.id } });
        }
    });
});

/** Inspect the real savepoint statements at the network database boundary. */
async function countSavepoints(run: () => Promise<void>): Promise<number> {
    if (isMysql) {
        // This contract already verifies it owns the disposable root-connected server.
        await db.$executeRaw`SET GLOBAL log_output = 'TABLE'`;
        await db.$executeRaw`SET GLOBAL general_log = 'ON'`;
        try {
            const [{ since }] = await db.$queryRaw<{ since: string }[]>`SELECT CAST(NOW(6) AS CHAR) AS since`;
            await run();
            const [{ count }] = await db.$queryRaw<{ count: bigint }[]>`
                SELECT COUNT(*) AS count FROM mysql.general_log
                WHERE event_time >= ${since} AND command_type IN ('Query', 'Execute')
                    AND UPPER(argument) LIKE 'SAVEPOINT %'`;
            return Number(count);
        } finally {
            await db.$executeRaw`SET GLOBAL general_log = 'OFF'`;
        }
    }
    let count = 0;
    const original = pg.Client.prototype.query;
    const spy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(new Proxy(original, {
        apply(target, receiver, args) {
            const input: unknown = args[0];
            const sql = typeof input === 'string' ? input : input && typeof input === 'object' && 'text' in input ? input.text : '';
            if (typeof sql === 'string' && /^SAVEPOINT\s/i.test(sql.trimStart())) count++;
            return Reflect.apply(target, receiver, args);
        },
    }));
    try {
        await run();
        return count;
    } finally { spy.mockRestore(); }
}
