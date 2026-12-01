import { randomUUID } from 'node:crypto';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAccountUsageRoutes } from '@/app/api/routes/account/registerAccountUsageRoutes';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Prisma } from '@prisma/client';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import type { Tx } from '@/storage/inTx';
import { deleteNativeUsageHistory, recordUsageEvent } from './usageWriteService';
import { UsageEventIngestRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { createUsageSnapshot } from '@/app/api/routes/connect/providerAccountUsageTestkit';
import { writeProviderAccountUsageRecordWithPolicy } from '@/app/api/routes/connect/providerAccountUsage/routeWritePolicy';
import { createDbMaintenanceClient, onDbClientQuery, type PrismaClientType } from '@/storage/prisma';

describe.skipIf(process.env.HAPPIER_DB_PROVIDER !== 'postgres')('Usage native-history write cost on PostgreSQL', () => {
    const statements: Prisma.QueryEvent[] = [];
    let client: PrismaClientType;
    let originalTransaction: typeof db.$transaction;
    let accountId: string;

    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL)
            throw new Error('Requires the disposable PostgreSQL DB-contract owner');
        initDbPostgres();
        await db.$connect();
        client = await createDbMaintenanceClient('postgres', undefined, { log: [{ emit: 'event', level: 'query' }] });
        onDbClientQuery(client, event => statements.push(event));
        await client.$connect();
        originalTransaction = db.$transaction;
        db.$transaction = new Proxy(originalTransaction, { apply(_target, _receiver, args) {
            return Reflect.apply(client.$transaction, client, args);
        } });
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        accountId = account.id;
    });

    afterAll(async () => {
        if (accountId) {
            await db.usageEvent.deleteMany({ where: { accountId } });
            await db.session.deleteMany({ where: { accountId } });
            await db.machine.deleteMany({ where: { accountId } });
        }
        if (accountId) await db.account.delete({ where: { id: accountId } });
        if (originalTransaction) db.$transaction = originalTransaction;
        await client?.$disconnect();
        await shutdownDbClient();
    });

    it('replays a settled native batch through PostgreSQL and keeps the latest same-key observation', async () => {
        const machineId = randomUUID();
        const externalKey = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId, metadata: '{}' } });
        const original = {
            subject: { kind: 'native', machineId, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                sourceRootKey: randomUUID(), nativeSessionKey: randomUUID() },
            observedAt: 100, agentId: 'codex', source: 'codex-native', scope: 'turn_delta', isCumulative: false, externalKey,
            tokens: { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
            cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
            accounting: { status: 'partial', asOfMs: 100 },
        };
        const settled = { ...original, tokens: { ...original.tokens, input: 9, total: 9 },
            accounting: { status: 'available', asOfMs: 200 } };
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            for (const events of [[original, settled], [original, settled], [original]]) {
                const response = await app.inject({ method: 'POST', url: '/v2/usage-events/batch',
                    headers: { 'x-test-user-id': accountId }, payload: { events } });
                expect(response.statusCode).toBe(200);
                expect(response.json()).toEqual({ acknowledgedCount: events.length });
            }
        });
        expect(await db.usageEvent.findMany({ where: { accountId, machineId, externalKey }, select: { totalTokens: true } }))
            .toEqual([{ totalTokens: 9 }]);
    });

    it('filters the native link witness in SQL and reads only matching ids', async () => {
        const machineId = randomUUID();
        const session = await db.session.create({ data: { accountId, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const subject = { kind: 'native' as const, machineId, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
            sourceRootKey: `target-${randomUUID()}`, nativeSessionKey: `session-${randomUUID()}`, linkedSessionId: session.id };
        await db.machine.create({ data: { id: machineId, accountId, metadata: '{}' } });
        await db.usageEvent.create({ data: { accountId, sessionId: session.id, machineId, observedAt: new Date(100), agentId: 'codex',
            source: 'runtime', scope: 'turn_delta', metadata: { accountingSubject: subject, captureOrigin: 'runtime', diagnostic: 'x'.repeat(128 * 1024) } } });
        statements.length = 0;
        const request = UsageEventIngestRequestSchema.parse({ subject, observedAt: 200, agentId: 'codex', source: 'codex-native',
            scope: 'turn_delta', externalKey: randomUUID(), isCumulative: false,
            tokens: { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
            cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
            accounting: { status: 'partial', historyComplete: false } });
        await expect(recordUsageEvent(accountId, request)).resolves.toMatchObject({ ok: true });
        const usageSelect = statements.find(event => /^SELECT\b/i.test(event.query.trimStart()) && event.query.includes('"UsageEvent"'));
        expect(usageSelect, 'native witness must issue one bounded UsageEvent select').toBeDefined();
        expect(usageSelect?.query.match(/^SELECT ([\s\S]*?) FROM/)?.[1]).not.toContain('"metadata"');
        console.log(JSON.stringify({ boundary: 'postgresql-native-witness', statements: statements.length,
            usageSelectColumns: usageSelect?.query.match(/SELECT ([\s\S]*?) FROM/)?.[1] ?? null,
            candidateRows: 1, bodyBytesRead: 0 }));
    });

    it('deletes a native root above the PostgreSQL bind ceiling and keeps sibling roots', async () => {
        const machineId = randomUUID();
        const sourceRootKey = randomUUID();
        const count = 32_768;
        await db.machine.create({ data: { id: machineId, accountId, metadata: '{}' } });
        const subject = { kind: 'native', machineId, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
            sourceRootKey, nativeSessionKey: randomUUID() };
        await db.$executeRaw`
            INSERT INTO "UsageEvent" ("id", "accountId", "machineId", "observedAt", "updatedAt", "agentId", "source", "scope", "metadata")
            SELECT ${machineId} || '-' || n, ${accountId}, ${machineId}, NOW(), NOW(), 'codex', 'codex-native', 'turn_delta',
                CASE WHEN n <= ${count} THEN CAST(${JSON.stringify({ captureOrigin: 'native', accountingSubject: subject })} AS jsonb)
                    ELSE CAST(${JSON.stringify({ captureOrigin: 'native', accountingSubject: { ...subject, sourceRootKey: 'sibling' } })} AS jsonb) END
            FROM generate_series(1, ${count + 1}::int) AS n
        `;
        statements.length = 0;
        await expect(deleteNativeUsageHistory(accountId, { machineId, sourceRootKey })).resolves.toEqual({ ok: true, deletedEventCount: count });
        const deletes = statements.filter(event => /^DELETE\b/i.test(event.query.trimStart()) && event.query.includes('"UsageEvent"'));
        expect(deletes.length).toBeGreaterThan(1);
        expect(Math.max(...deletes.map(event => event.query.match(/\$\d+/g)?.length ?? 0))).toBeLessThanOrEqual(999);
        expect(await db.usageEvent.count({ where: { accountId, machineId } })).toBe(1);
    }, 120_000);

    it('refreshes only the native history removed by each overlapping delete', async () => {
        const machineId = randomUUID();
        const sourceRootKey = randomUUID();
        const team = await db.team.create({ data: { name: 'Native history overlap' } });
        const broad = { machineId, sourceRootKey };
        const firstObservedAt = 100;
        try {
            await db.machine.create({ data: { id: machineId, accountId, metadata: '{}' } });
            const resources = await Promise.all(['first', 'second'].map(displayName => db.teamCredentialResource.create({ data: {
                teamId: team.id, custodianAccountId: accountId, displayName, sourceBindingJson: '{}',
                disclosureCeiling: 'brokered_only', sessionUsePolicy: 'team_context_required', allMembersDeliveryMode: 'brokered',
            } })));
            await db.usageEvent.createMany({ data: resources.map((resource, index) => ({
                accountId, machineId, observedAt: new Date(firstObservedAt + index), agentId: 'codex',
                source: 'codex-native', scope: 'turn_delta', teamCredentialResourceId: resource.id,
                metadata: { captureOrigin: 'native', accountingSubject: { kind: 'native', machineId, sourceRootKey,
                    agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, nativeSessionKey: randomUUID() } },
            })) });
            const refreshedResources = () => statements
                .filter(event => /^SELECT\b/i.test(event.query.trimStart()) && event.query.includes('"TeamCredentialResource"'))
                .flatMap(event => JSON.parse(event.params) as string[]);
            const transaction = db.$transaction;
            let overlapped = false;
            db.$transaction = new Proxy(transaction, { apply(target, receiver, [run, options]) {
                const observe = (tx: Tx) => run(new Proxy(tx, { get(storage, property, txReceiver) {
                    if (property !== 'usageEvent') return Reflect.get(storage, property, txReceiver);
                    return new Proxy(storage.usageEvent, { get(events, member, delegateReceiver) {
                        if (member !== 'findMany') return Reflect.get(events, member, delegateReceiver);
                        return async (args: Parameters<typeof events.findMany>[0]) => {
                            const rows = await events.findMany(args);
                            if (!overlapped && args?.select?.metadata) {
                                overlapped = true;
                                expect(rows).toHaveLength(2);
                                statements.length = 0;
                                const narrow = { ...broad, dateRange: { startMs: firstObservedAt, endMs: firstObservedAt } };
                                await expect(deleteNativeUsageHistory(accountId, narrow))
                                    .resolves.toEqual({ ok: true, deletedEventCount: 1 });
                                expect(refreshedResources()).toContain(resources[0]!.id);
                                statements.length = 0;
                            }
                            return rows;
                        };
                    } });
                } }));
                return Reflect.apply(target, receiver, [observe, options]);
            } });
            try {
                await expect(deleteNativeUsageHistory(accountId, broad)).resolves.toEqual({ ok: true, deletedEventCount: 1 });
            } finally {
                db.$transaction = transaction;
            }
            expect(overlapped).toBe(true);
            expect(refreshedResources()).toContain(resources[1]!.id);
            expect(refreshedResources(), 'the broader delete must not refresh the narrower delete’s resource')
                .not.toContain(resources[0]!.id);
            expect(await db.usageEvent.count({ where: { accountId, machineId } })).toBe(0);
        } finally {
            await db.usageEvent.deleteMany({ where: { accountId, machineId } });
            await db.teamCredentialResource.deleteMany({ where: { teamId: team.id } });
            await db.team.delete({ where: { id: team.id } });
        }
    });

    it('lets an Account writer commit during a material usage write without serialization retries or a second parent update', async () => {
        const fetchedAt = Date.now() - 2_000;
        const initial = createUsageSnapshot({ fetchedAt, planLabel: 'before' });
        const write = (snapshot: typeof initial, beforeWrite?: () => Promise<void>) => writeProviderAccountUsageRecordWithPolicy({
            accountId, recordId: snapshot.recordId, recordKey: snapshot.recordKey, payloadMode: 'plain_json_v1',
            status: 'ok', fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs, snapshot, beforeWrite,
        });
        expect(await write(initial)).toBe('written');
        const before = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { seq: true, settingsVersion: true } });
        statements.length = 0;
        let accountCommitted = false;
        const changed = createUsageSnapshot({ fetchedAt: fetchedAt + 1, planLabel: 'after' });
        await expect(write(changed, async () => {
            // The Usage transaction has already admitted Account content and read
            // the record. NOWAIT detects an early exclusive Account lock without
            // a timing threshold; both transactions overlap until this commits.
            await client.$transaction(async peer => {
                await peer.$queryRaw`SELECT "id" FROM "Account" WHERE "id" = ${accountId} FOR NO KEY UPDATE NOWAIT`;
                await peer.account.update({ where: { id: accountId }, data: { settingsVersion: { increment: 1 } } });
            });
            accountCommitted = true;
        })).resolves.toBe('written');
        expect(accountCommitted).toBe(true);
        const after = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { seq: true, settingsVersion: true } });
        expect(after.settingsVersion).toBe(before.settingsVersion + 1);
        expect(after.seq).toBeGreaterThan(before.seq); // Usage publication survives the competing writer.
        expect(await db.providerAccountUsageHistory.count({ where: { accountId, recordId: initial.recordId } })).toBe(2);
        expect(statements.filter(event => /^UPDATE\b/i.test(event.query.trimStart())
            && event.query.includes('"ProviderAccountUsageRecord"'))).toHaveLength(1);
        expect(statements.filter(event => /^ROLLBACK\b/i.test(event.query.trimStart()))).toHaveLength(0);
    });
});
