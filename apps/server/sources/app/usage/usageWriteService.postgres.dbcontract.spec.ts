import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { on } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAccountUsageRoutes } from '@/app/api/routes/account/registerAccountUsageRoutes';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { deleteNativeUsageHistory, recordNativeUsageEventBatch, recordUsageEvent } from './usageWriteService';
import { UsageEventIngestRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { createUsageSnapshot } from '@/app/api/routes/connect/providerAccountUsageTestkit';
import { writeProviderAccountUsageRecordWithPolicy } from '@/app/api/routes/connect/providerAccountUsage/routeWritePolicy';
import { createDbMaintenanceClient, onDbClientQuery, type PrismaClientType } from '@/storage/prisma';
import { portableQueryMaxChunkSize } from '@/storage/portableQueryChunks';
import { eventRouter } from '@/app/events/eventRouter';
import { nativeUsageCoverageKey } from './nativeUsageSourceCoverage';
import { admitTeamCredentialUsageInTx } from '@/app/teams/credentials/teamCredentialUsageAdmission';

const deleteFixedBindings = 9;
const deletePageSize = portableQueryMaxChunkSize({ bindingsPerValue: 1, fixedBindings: deleteFixedBindings });

function observation(observedAt: number, externalKey: string) {
    return {
        observedAt, externalKey, agentId: 'codex', scope: 'turn_delta', isCumulative: false,
        tokens: { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
        cost: { reportedUsd: 0, estimatedUsd: null, currency: 'USD' },
    } as const;
}

/** Another writer commits between the selection of a page and its deletion. */
function afterCandidateRead(overlap: (rows: readonly { id: string }[]) => Promise<void>): () => void {
    const transaction = db.$transaction;
    db.$transaction = new Proxy(transaction, { apply(target, receiver, [run, options]) {
        const observe = (tx: Tx) => run(new Proxy(tx, { get(storage, property, txReceiver) {
            if (property !== 'usageEvent') return Reflect.get(storage, property, txReceiver);
            return new Proxy(storage.usageEvent, { get(events, member, delegateReceiver) {
                if (member !== 'findMany') return Reflect.get(events, member, delegateReceiver);
                return async (args: Parameters<typeof events.findMany>[0]) => {
                    const rows = await events.findMany(args);
                    if (args?.select?.metadata) await overlap(rows);
                    return rows;
                };
            } });
        } }));
        return Reflect.apply(target, receiver, [observe, options]);
    } });
    return () => { db.$transaction = transaction; };
}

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
        expect(usageSelect?.query.trimStart().match(/^SELECT ([\s\S]*?) FROM/)?.[1]).not.toContain('"metadata"');
        console.log(JSON.stringify({ boundary: 'postgresql-native-witness', statements: statements.length,
            usageSelectColumns: usageSelect?.query.match(/SELECT ([\s\S]*?) FROM/)?.[1] ?? null,
            candidateRows: 1, bodyBytesRead: 0 }));
    });

    it('pages and deletes a large native root in range, keeping runtime overlap and neighboring history', async () => {
        const machineId = randomUUID();
        const sourceRootKey = randomUUID();
        const count = 32_768;
        const observedAt = new Date(1_000);
        await db.machine.create({ data: { id: machineId, accountId, metadata: '{}' } });
        const subject = { kind: 'native' as const, machineId, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
            sourceRootKey, nativeSessionKey: randomUUID() };
        await db.$executeRaw`
            INSERT INTO "UsageEvent" ("id", "accountId", "machineId", "observedAt", "updatedAt", "agentId", "source", "scope", "metadata")
            SELECT ${machineId} || '-' || n, ${accountId}, ${machineId}, ${observedAt}, NOW(), 'codex', 'codex-native', 'turn_delta',
                CAST(${JSON.stringify({ captureOrigin: 'native', accountingSubject: subject })} AS jsonb)
            FROM generate_series(1, ${count}::int) AS n
        `;
        const session = await db.session.create({ data: { accountId, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const runtimeKey = randomUUID();
        await expect(recordUsageEvent(accountId, UsageEventIngestRequestSchema.parse({
            ...observation(1_000, runtimeKey), sessionId: session.id, machineId, source: 'runtime',
            metadata: { accountingSubject: { ...subject, linkedSessionId: session.id } },
        }))).resolves.toMatchObject({ ok: true });
        const [inRange, sibling, earlier, later] = Array.from({ length: 4 }, () => randomUUID()) as [string, string, string, string];
        const native = [
            { ...observation(1_000, inRange), subject: { ...subject, linkedSessionId: session.id } },
            { ...observation(1_000, sibling), subject: { ...subject, sourceRootKey: 'sibling' } },
            { ...observation(999, earlier), subject },
            { ...observation(1_001, later), subject },
        ].map(event => ({ ...event, source: 'codex-native' }));
        await expect(recordNativeUsageEventBatch(accountId, native, () => false, native.length))
            .resolves.toMatchObject({ acknowledgedCount: native.length });
        const wrongSubject = randomUUID();
        await db.usageEvent.create({ data: {
            accountId, machineId, observedAt, agentId: 'codex', source: 'codex-native', scope: 'turn_delta', externalKey: wrongSubject,
            metadata: { captureOrigin: 'native', accountingSubject: { ...subject, machineId: randomUUID() } },
        } });
        const range = { machineId, sourceRootKey, dateRange: { startMs: observedAt.getTime(), endMs: observedAt.getTime() } };
        const coverageKey = nativeUsageCoverageKey(accountId, subject);
        const wake = vi.spyOn(eventRouter, 'emitEphemeral');
        try {
            await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
                const headers = { 'x-test-user-id': accountId };
                const completion = await app.inject({ method: 'POST', url: '/v2/usage-events/batch', headers, payload: {
                    events: [], sourceCoverage: { machineId, sourceRootKey, agent: subject.agent, sequence: 1, status: 'complete' },
                } });
                expect(completion.statusCode).toBe(200);
                await expect(db.usageAccountingProjection.findUnique({ where: { recordKey: coverageKey } }))
                    .resolves.toMatchObject({ payload: 'complete' });
                wake.mockClear();
                statements.length = 0;
                const request = { method: 'POST' as const, url: '/v2/usage-events/delete-native-history', headers, payload: range };
                const response = await app.inject(request);
                expect(response.statusCode).toBe(200);
                expect(response.json()).toEqual({ success: true, deletedEventCount: count + 1 });
                const usageQueries = statements.map(event => event.query.trimStart()).filter(query => query.includes('"UsageEvent"'));
                // Counter refresh also reads UsageEvent. The root deletion advances its candidates by id.
                const reads = usageQueries.filter(query => /^SELECT\b/i.test(query)
                    && /\bORDER BY\s+(?:"[^"]+"\.)*"id"\s+ASC\b/i.test(query));
                const deletes = usageQueries.filter(query => /^DELETE\b/i.test(query));
                expect(reads.every(query => /\bLIMIT\s+\$\d+/i.test(query)), 'candidate reads must have a bound in SQL').toBe(true);
                expect(reads).toHaveLength(Math.ceil((count + 2) / deletePageSize));
                expect(reads.slice(1).every(query => /"id"\s*>\s*\$\d+/i.test(query)), 'later reads must use the last candidate key').toBe(true);
                expect(usageQueries.indexOf(deletes[0]!)).toBeLessThan(usageQueries.indexOf(reads[1]!));
                expect(Math.max(...deletes.map(query => query.match(/\$\d+/g)?.length ?? 0))).toBeLessThanOrEqual(deletePageSize + deleteFixedBindings);
                // Rows outside the range stay, so the source's fact stays too and only loses its completeness.
                await expect(db.usageAccountingProjection.findUnique({ where: { recordKey: coverageKey } }))
                    .resolves.toMatchObject({ payload: 'invalidated' });
                const replay = await app.inject(request);
                expect(replay.statusCode).toBe(200);
                expect(replay.json()).toEqual({ success: true, deletedEventCount: 0 });
            });
            expect(wake.mock.calls.filter(([delivery]) => delivery.userId === accountId && delivery.payload.type === 'usage')).toHaveLength(1);
        } finally {
            wake.mockRestore();
        }
        const remaining = await db.usageEvent.findMany({ where: { accountId, machineId }, select: { externalKey: true } });
        expect(remaining.map(row => row.externalKey).sort()).toEqual([runtimeKey, sibling, earlier, later, wrongSubject].sort());
    }, 120_000);

    it('rolls back earlier pages and refreshes only the native history removed by each overlapping delete', async () => {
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
            const subject = { kind: 'native' as const, machineId, sourceRootKey,
                agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, nativeSessionKey: randomUUID() };
            const preloadTime = new Date(firstObservedAt + 1);
            // Fixture rows fill the first keyset page. The two rows that settle the race come from live writers.
            await db.$executeRaw`
                INSERT INTO "UsageEvent" ("id", "accountId", "machineId", "observedAt", "updatedAt", "agentId", "source", "scope", "metadata")
                SELECT '0-' || ${machineId} || '-' || n, ${accountId}, ${machineId}, ${preloadTime}, NOW(), 'codex', 'codex-native', 'turn_delta',
                    CAST(${JSON.stringify({ captureOrigin: 'native', accountingSubject: subject })} AS jsonb)
                FROM generate_series(1, ${deletePageSize}::int) AS n
            `;
            const runtimeKeys: string[] = [];
            const native = [];
            for (const [index, resource] of resources.entries()) {
                const session = await db.session.create({ data: { accountId, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
                const turnId = randomUUID();
                const observedAt = firstObservedAt + index;
                await expect(inTx(tx => admitTeamCredentialUsageInTx(tx, {
                    storageAccountId: accountId, sessionId: session.id, turnId, observedAt: new Date(observedAt),
                    requestId: randomUUID(), modelId: null, usageRoute: 'agent_runtime_session_turn',
                    authority: { kind: 'teamCredentialAdmission', requestingAccountId: accountId, resourceId: resource.id,
                        externalApiKeyId: null, sourceCredentialId: null, workerMachineId: null,
                        brokerMachineId: 'broker', deliveryMode: 'brokered', executionRunId: null },
                }))).resolves.toMatchObject({ ok: true, created: true });
                const linkedSubject = { ...subject, nativeSessionKey: randomUUID(), linkedSessionId: session.id };
                const runtimeKey = randomUUID();
                runtimeKeys.push(runtimeKey);
                await expect(recordUsageEvent(accountId, UsageEventIngestRequestSchema.parse({
                    ...observation(observedAt, runtimeKey), sessionId: session.id, machineId, source: 'runtime',
                    metadata: { accountingSubject: linkedSubject },
                }))).resolves.toMatchObject({ ok: true });
                native.push({ ...observation(observedAt, randomUUID()), sessionId: session.id, turnId,
                    subject: linkedSubject, source: 'codex-native' });
            }
            await expect(recordNativeUsageEventBatch(accountId, native, () => false, native.length))
                .resolves.toMatchObject({ acknowledgedCount: native.length });
            const [conflicting, surviving] = await Promise.all(native.map(event => db.usageEvent.findFirstOrThrow({
                where: { accountId, machineId, externalKey: event.externalKey },
            })));
            expect(conflicting).toMatchObject({ sessionId: native[0]!.sessionId, teamCredentialResourceId: resources[0]!.id });
            expect(surviving).toMatchObject({ sessionId: native[1]!.sessionId, teamCredentialResourceId: resources[1]!.id });
            const conflictingId = conflicting!.id;
            const refreshedResources = () => statements
                .filter(event => /^SELECT\b/i.test(event.query.trimStart()) && event.query.includes('"TeamCredentialResource"'))
                .flatMap(event => JSON.parse(event.params) as string[]);
            const peerEntry = fileURLToPath(new URL('./nativeUsageDeletePeer.fixture.mjs', import.meta.url));
            const peer = fork(peerEntry, [], {
                cwd: fileURLToPath(new URL('../../..', import.meta.url)),
                execArgv: ['--conditions=happier-source', '--import', createRequire(import.meta.url).resolve('tsx/esm')],
            });
            const exited = new Promise<void>(resolve => peer.once('close', () => resolve()));
            const messages = on(peer, 'message', { close: ['exit'] });
            const receive = async (stage: string): Promise<unknown> => {
                const message = await messages.next();
                if (message.done) throw new Error(`Deletion peer exited before ${stage}`);
                return message.value[0];
            };
            let overlapped = false;
            let deletedBeforeOverlap = false;
            try {
                expect(await receive('connecting')).toEqual({ ready: true });
                statements.length = 0;
                const restore = afterCandidateRead(async rows => {
                    if (overlapped || !rows.some(row => row.id === conflictingId)) return;
                    overlapped = true;
                    deletedBeforeOverlap = statements.some(event => /^DELETE\b/i.test(event.query.trimStart())
                        && event.query.includes('"UsageEvent"'));
                    // Separate Home processes hold independent in-process write locks.
                    peer.send({ accountId, request: { ...broad, dateRange: { startMs: firstObservedAt, endMs: firstObservedAt } } });
                    expect(await receive('deleting')).toEqual({
                        result: { ok: true, deletedEventCount: 1 },
                        refreshedResources: expect.arrayContaining([resources[0]!.id]),
                    });
                    statements.length = 0;
                });
                try {
                    await expect(deleteNativeUsageHistory(accountId, broad))
                        .resolves.toEqual({ ok: true, deletedEventCount: deletePageSize + 1 });
                } finally {
                    restore();
                }
            } finally {
                await messages.return?.();
                if (peer.exitCode === null && peer.signalCode === null && peer.pid) peer.kill();
                await exited;
            }
            expect(overlapped).toBe(true);
            expect(deletedBeforeOverlap, 'overlap must occur after a page already deleted rows').toBe(true);
            expect(refreshedResources()).toContain(resources[1]!.id);
            expect(refreshedResources(), 'the broader delete must not refresh the narrower delete’s resource')
                .not.toContain(resources[0]!.id);
            const remaining = await db.usageEvent.findMany({ where: { accountId, machineId }, select: { externalKey: true } });
            expect(remaining.map(row => row.externalKey).sort()).toEqual(runtimeKeys.sort());
        } finally {
            const resources = await db.teamCredentialResource.findMany({ where: { teamId: team.id }, select: { id: true } });
            await db.usageEvent.deleteMany({ where: { accountId, OR: [
                { machineId }, { teamCredentialResourceId: { in: resources.map(resource => resource.id) } },
            ] } });
            await db.teamCredentialResource.deleteMany({ where: { teamId: team.id } });
            await db.team.delete({ where: { id: team.id } });
        }
    });

    it('keeps a native reply that an upload moves out of the dates while they are being deleted', async () => {
        const machineId = randomUUID();
        const subject = { kind: 'native' as const, machineId, sourceRootKey: randomUUID(),
            agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, nativeSessionKey: randomUUID() };
        await db.machine.create({ data: { id: machineId, accountId, metadata: '{}' } });
        const [stays, moves] = [randomUUID(), randomUUID()];
        const native = [stays, moves].map(externalKey => ({ ...observation(1_000, externalKey), subject, source: 'codex-native' }));
        await expect(recordNativeUsageEventBatch(accountId, native, () => false, native.length))
            .resolves.toMatchObject({ acknowledgedCount: 2 });
        const moved = await db.usageEvent.findFirstOrThrow({ where: { accountId, machineId, externalKey: moves } });
        let reads = 0;
        const restore = afterCandidateRead(async () => {
            if (++reads === 1) await db.usageEvent.update({ where: { id: moved.id }, data: { observedAt: new Date(5_000) } });
        });
        try {
            await expect(deleteNativeUsageHistory(accountId, { machineId, sourceRootKey: subject.sourceRootKey,
                dateRange: { startMs: 1_000, endMs: 2_000 } })).resolves.toEqual({ ok: true, deletedEventCount: 1 });
        } finally {
            restore();
        }
        expect(reads).toBe(2);
        expect(await db.usageEvent.findMany({ where: { accountId, machineId }, select: { externalKey: true, observedAt: true } }))
            .toEqual([{ externalKey: moves, observedAt: new Date(5_000) }]);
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
