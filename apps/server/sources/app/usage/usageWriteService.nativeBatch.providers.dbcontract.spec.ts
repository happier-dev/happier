import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UsageNativeEventIngestBatchResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { registerAccountUsageRoutes } from '@/app/api/routes/account/registerAccountUsageRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db, initDbMysql, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { storageSql } from '@/storage/storageSql';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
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
                    ? await recordNativeUsageEventBatch(account.id, [newer], () => false)
                    : null;
                if (seed) expect(seed).toEqual({ acknowledgedCount: 1 });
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
                    const readTable = request.action === 'findMany' ? request.model
                        : request.action === 'queryRaw' ? /\b(?:Machine|Session|AccessKey|UsageEvent)\b/.exec(JSON.stringify(request.args))?.[0]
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
                    expect(await recordNativeUsageEventBatch(account.id, events, () => false))
                        .toEqual({ acknowledgedCount: events.length });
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

    it('commits and acknowledges the prefix when the next row is rejected by SQL', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machineId = randomUUID();
        try {
            await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: '{}' } });
            const event = (externalKey: string) => ({
                subject: { kind: 'native', machineId, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                    sourceRootKey: 'fixture-root', nativeSessionKey: 'fixture-session' },
                observedAt: 10, agentId: 'codex', source: 'codex-native', scope: 'turn_delta', externalKey, isCumulative: false,
                tokens: { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
                cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
            });
            if (isMysql) {
                await db.$executeRaw`ALTER TABLE UsageEvent ADD CONSTRAINT usage_f2_fixture CHECK (externalKey <> 'f2-rejected')`;
            } else {
                await db.$executeRaw`ALTER TABLE "UsageEvent" ADD CONSTRAINT usage_f2_fixture CHECK ("externalKey" <> 'f2-rejected')`;
            }
            try {
                await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
                    const response = await app.inject({
                        method: 'POST', url: '/v2/usage-events/batch', headers: { 'x-test-user-id': account.id },
                        payload: { events: [event('f2-prefix'), event('f2-rejected'), event('f2-tail')] },
                    });
                    expect(response.statusCode).toBe(200);
                    expect(UsageNativeEventIngestBatchResponseSchema.parse(response.json()))
                        .toEqual({ acknowledgedCount: 1, failure: { status: 500, error: 'Failed to save usage event' } });
                });
                expect(await db.usageEvent.findMany({ where: { accountId: account.id }, select: { externalKey: true } }))
                    .toEqual([{ externalKey: 'f2-prefix' }]);
            } finally {
                if (isMysql) await db.$executeRaw`ALTER TABLE UsageEvent DROP CHECK usage_f2_fixture`;
                else await db.$executeRaw`ALTER TABLE "UsageEvent" DROP CONSTRAINT usage_f2_fixture`;
            }
        } finally {
            await db.machine.deleteMany({ where: { accountId: account.id } });
            await db.account.delete({ where: { id: account.id } });
        }
    });
});
