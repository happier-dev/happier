import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createSessionMetadataListRepresentabilityWhere } from '@/app/session/metadata/sessionMetadataRecipientProjection';
import {
    findV2SessionListRows,
    V2_SESSION_LIST_ORDER_BY,
} from '@/app/session/listing/page';
import { conjoinSessionListWhereInputs } from '@/app/session/listing/query';
import { listSessionsForAccount } from '@/app/session/listing/service';
import { createV2SessionListServerTiming } from '@/app/session/listing/timing';
import {
    createAccountSignInInTx,
    readSignedAccountSignIn,
    revokeAccountSignInInTx,
} from '@/app/auth/accountSignIns';
import {
    acquireSessionAccountCursorLocksInTx,
    fenceSessionAccountCursorAudienceInTx,
} from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { acquireAccountSessionOwnerMetadataFenceInTx } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { markAccountChanged } from '@/app/changes/markAccountChanged';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')(
    'W18-A server PG17 hotspot contracts (UNION ALL default listing, AccountSignIn direct SQL, combined Account+Session lock)',
    () => {
        beforeAll(async () => {
            if (
                !process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
                || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            ) {
                throw new Error('Run with the disposable PostgreSQL DB-contract harness');
            }
            vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
            vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
            initDbPostgres();
            await db.$connect();
        });

        afterAll(async () => {
            await shutdownDbClient();
            vi.unstubAllEnvs();
        });

        it('Item 1: activates PG17 UNION ALL on default legacy GET /v2/sessions ({ metadataLayoutVersion: { not: 1 } }) across active, cursor, and archived pages', async () => {
            const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const baseMs = 1_710_000_000_000;
            const sLayout0Hosted = await db.session.create({
                data: {
                    accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
                    metadataLayoutVersion: 0, currentStorageState: 'hosted',
                    meaningfulActivityAt: new Date(baseMs + 5000), createdAt: new Date(baseMs + 100),
                },
            });
            const sLayout1Excluded = await db.session.create({
                data: {
                    accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
                    metadataLayoutVersion: 1, currentStorageState: 'hosted',
                    meaningfulActivityAt: new Date(baseMs + 4500), createdAt: new Date(baseMs + 150),
                },
            });
            const sLayout0Snapshot = await db.session.create({
                data: {
                    accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
                    metadataLayoutVersion: 0, currentStorageState: 'snapshot_complete',
                    materializationPublicationId: 'pub-w18a',
                    materializedThroughSourceAt: BigInt(baseMs + 4000), publishedThroughServerSeq: 2, seq: 2,
                    createdAt: new Date(baseMs + 200),
                },
            });
            const sLayout0HostedNoAct = await db.session.create({
                data: {
                    accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
                    metadataLayoutVersion: 0, currentStorageState: 'hosted',
                    meaningfulActivityAt: null, createdAt: new Date(baseMs + 3000),
                },
            });
            const sLayout0Partial = await db.session.create({
                data: {
                    accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
                    metadataLayoutVersion: 0, currentStorageState: 'server_partial',
                    createdAt: new Date(baseMs + 2000),
                },
            });
            const sLayout0Archived = await db.session.create({
                data: {
                    accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
                    metadataLayoutVersion: 0, currentStorageState: 'hosted',
                    meaningfulActivityAt: new Date(baseMs + 9000), archivedAt: new Date(baseMs + 9500),
                },
            });

            try {
                const legacyRepresentabilityWhere = createSessionMetadataListRepresentabilityWhere({
                    supportsCurrentProtocol: false,
                });
                expect(legacyRepresentabilityWhere).toEqual({ metadataLayoutVersion: { not: 1 } });

                // Page 1 (cursor-less) with default legacy representability predicate must hit 1 UNION ALL + 1 compact row load = 2 ORM ops!
                const { result: page1, summary: page1Sql } = await captureSqlTelemetry(() =>
                    db.$transaction(tx => findV2SessionListRows({
                        userId: owner.id,
                        orderBy: V2_SESSION_LIST_ORDER_BY,
                        where: conjoinSessionListWhereInputs({ archivedAt: null }, legacyRepresentabilityWhere),
                        take: 2,
                        source: {
                            kind: 'effective',
                            reader: tx,
                            baseWhere: { accountId: owner.id },
                            baseWhereBranches: [{ accountId: owner.id }],
                            accessMode: 'legacy_owner_or_direct',
                        },
                    }), { isolationLevel: 'RepeatableRead' }),
                );
                expect(page1.map(r => r.id)).toEqual([sLayout0Hosted.id, sLayout0Snapshot.id]);
                expect(page1Sql?.ormCount).toBeLessThanOrEqual(2);

                // Page 2 (cursor continuation) must also hit 1 UNION ALL + 1 compact row load = 2 ORM ops!
                const { result: page2, summary: page2Sql } = await captureSqlTelemetry(() =>
                    db.$transaction(tx => findV2SessionListRows({
                        userId: owner.id,
                        orderBy: V2_SESSION_LIST_ORDER_BY,
                        where: conjoinSessionListWhereInputs({ archivedAt: null }, legacyRepresentabilityWhere),
                        cursor: { sessionId: sLayout0Snapshot.id, meaningfulActivityAt: baseMs + 4000 },
                        take: 3,
                        source: {
                            kind: 'effective',
                            reader: tx,
                            baseWhere: { accountId: owner.id },
                            baseWhereBranches: [{ accountId: owner.id }],
                            accessMode: 'legacy_owner_or_direct',
                        },
                    }), { isolationLevel: 'RepeatableRead' }),
                );
                expect(page2.map(r => r.id)).toEqual([sLayout0HostedNoAct.id, sLayout0Partial.id]);
                expect(page2Sql?.ormCount).toBeLessThanOrEqual(2);

                // Archived page with legacy representability predicate
                const { result: archived, summary: archivedSql } = await captureSqlTelemetry(() =>
                    db.$transaction(tx => findV2SessionListRows({
                        userId: owner.id,
                        orderBy: V2_SESSION_LIST_ORDER_BY,
                        where: conjoinSessionListWhereInputs({ archivedAt: { not: null } }, legacyRepresentabilityWhere),
                        take: 5,
                        source: {
                            kind: 'effective',
                            reader: tx,
                            baseWhere: { accountId: owner.id },
                            baseWhereBranches: [{ accountId: owner.id }],
                            accessMode: 'legacy_owner_or_direct',
                        },
                    }), { isolationLevel: 'RepeatableRead' }),
                );
                expect(archived.map(r => r.id)).toEqual([sLayout0Archived.id]);
                expect(archivedSql?.ormCount).toBeLessThanOrEqual(2);

                // End-to-end listSessionsForAccount (default GET /v2/sessions path)
                const listed = await listSessionsForAccount({
                    userId: owner.id,
                    authentication: createPresentUserSessionAccessAuthentication(),
                    source: { kind: 'legacy', storage: 'active', limit: 10 },
                    rowRepresentabilityWhere: legacyRepresentabilityWhere,
                    timing: createV2SessionListServerTiming({ headers: {} }),
                });
                expect(listed?.sessions.map(s => s.id)).toEqual([
                    sLayout0Hosted.id,
                    sLayout0Snapshot.id,
                    sLayout0HostedNoAct.id,
                    sLayout0Partial.id,
                ]);
                expect(listed?.sessions.map(s => s.id)).not.toContain(sLayout1Excluded.id);
            } finally {
                await db.session.deleteMany({ where: { accountId: owner.id } });
                await db.account.delete({ where: { id: owner.id } });
            }
        });

        it('Item 3: readSignedAccountSignIn uses 1 direct PG17 SQL statement with instant revocation visibility', async () => {
            const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const signInId = await inTx(tx => createAccountSignInInTx(tx, {
                accountId: account.id,
                kind: 'account',
                method: 'key_challenge',
            }));
            const seenAt = new Date('2026-12-07T01:00:00.000Z');
            await db.accountSignIn.update({
                where: { id: signInId },
                data: { label: 'Chrome on Linux', lastSeenAt: seenAt },
            });

            try {
                const { result, summary } = await captureSqlTelemetry(() =>
                    readSignedAccountSignIn(db, account.id, signInId),
                );
                expect(summary?.sqlCount).toBe(1);
                expect(result).toEqual({
                    signIn: { id: signInId, label: 'Chrome on Linux', lastSeenAt: seenAt, machineId: null },
                    account: { tokenEpoch: 0, status: 'active', encryptionMode: 'plain', settingsVersion: 0 },
                });
                expect(result?.signIn.lastSeenAt).toBeInstanceOf(Date);

                // Instant revocation checks
                await db.account.update({ where: { id: account.id }, data: { tokenEpoch: { increment: 1 } } });
                expect((await readSignedAccountSignIn(db, account.id, signInId))?.account.tokenEpoch).toBe(1);

                await db.account.update({ where: { id: account.id }, data: { status: 'suspended' } });
                expect((await readSignedAccountSignIn(db, account.id, signInId))?.account.status).toBe('suspended');

                expect(await inTx(tx => revokeAccountSignInInTx(tx, account.id, signInId))).toBe(true);
                expect(await readSignedAccountSignIn(db, account.id, signInId)).toBeNull();
            } finally {
                await db.accountSignIn.deleteMany({ where: { accountId: account.id } });
                await db.account.delete({ where: { id: account.id } });
            }
        });

        it('Item 4: fenceSessionAccountCursorAudienceInTx collapses Account + Session locks into 1 PG17 statement while strictly preserving Accounts-before-Sessions lock order', async () => {
            const accountA = await db.account.create({ data: { id: `w18a-lock-a-${randomUUID()}`, publicKey: randomUUID(), encryptionMode: 'plain' } });
            const accountB = await db.account.create({ data: { id: `w18a-lock-b-${randomUUID()}`, publicKey: randomUUID(), encryptionMode: 'plain' } });
            const session = await db.session.create({
                data: { accountId: accountA.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            });

            try {
                // 1. Statement-count contract: Account + Session fence must run as 1 single $queryRawUnsafe lock query!
                const lockQueries: string[] = [];
                await inTx(async tx => {
                    const observed = new Proxy(tx, {
                        get(target, property, receiver) {
                            const value = Reflect.get(target, property, receiver);
                            if (property === '$queryRawUnsafe' && typeof value === 'function') {
                                return (...args: unknown[]) => {
                                    if (typeof args[0] === 'string') lockQueries.push(args[0]);
                                    return Reflect.apply(value, target, args);
                                };
                            }
                            return value;
                        },
                    });
                    await fenceSessionAccountCursorAudienceInTx(
                        observed,
                        { projectionSessionIds: [session.id], accountIds: [accountA.id, accountB.id] },
                        [session.id],
                        [accountB.id],
                        { intent: 'content' },
                    );
                    // Verify actual row locks held on PG17:
                    // Accounts hold FOR KEY SHARE (blocks FOR UPDATE NOWAIT, allows FOR NO KEY UPDATE NOWAIT)
                    for (const accountId of [accountA.id, accountB.id]) {
                        await expect(db.$queryRaw`
                            SELECT id FROM "Account" WHERE id = ${accountId} FOR UPDATE NOWAIT
                        `).rejects.toMatchObject({ code: 'P2010', meta: { driverAdapterError: { cause: { originalCode: '55P03' } } } });
                        await expect(db.$queryRaw`
                            SELECT id FROM "Account" WHERE id = ${accountId} FOR NO KEY UPDATE NOWAIT
                        `).resolves.toEqual([{ id: accountId }]);
                    }
                    // Session holds FOR NO KEY UPDATE (blocks FOR NO KEY UPDATE NOWAIT)
                    await expect(db.$queryRaw`
                        SELECT id FROM "Session" WHERE id = ${session.id} FOR NO KEY UPDATE NOWAIT
                    `).rejects.toMatchObject({ code: 'P2010', meta: { driverAdapterError: { cause: { originalCode: '55P03' } } } });

                    await markAccountChanged(tx, { accountId: accountA.id, kind: 'session', entityId: session.id });
                }, { isolationLevel: 'ReadCommitted' });

                expect(lockQueries).toHaveLength(1);

                // 2. Live lock-order proof: while holder holds Account A FOR UPDATE,
                // a concurrent waiter in acquireSessionAccountCursorLocksInTx must block on Account A
                // WITHOUT locking Session (verified via Session FOR NO KEY UPDATE NOWAIT succeeding!).
                let releaseHolder!: () => void;
                const holderMayFinish = new Promise<void>(resolve => { releaseHolder = resolve; });
                let holderReady!: (pid: number) => void;
                const holderLocked = new Promise<number>(resolve => { holderReady = resolve; });

                const holder = inTx(async tx => {
                    await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountA.id, 'exclusive');
                    const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
                    holderReady(pid);
                    await holderMayFinish;
                }, { isolationLevel: 'ReadCommitted' });
                const holderOutcome = Promise.allSettled([holder]);
                let waiterOutcome: Promise<PromiseSettledResult<unknown>[]> | undefined;
                try {
                    const holderPid = await holderLocked;
                    let waiterSettled = false;
                    const waiter = inTx(async tx => {
                        await acquireSessionAccountCursorLocksInTx(tx, [session.id], [accountB.id]);
                        await markAccountChanged(tx, { accountId: accountA.id, kind: 'session', entityId: session.id });
                    }, { isolationLevel: 'ReadCommitted' }).finally(() => { waiterSettled = true; });
                    waiterOutcome = Promise.allSettled([waiter]);

                    let blockedOnHolder = false;
                    while (!waiterSettled && !blockedOnHolder) {
                        const [{ waiting }] = await db.$queryRaw<Array<{ waiting: boolean }>>`
                            SELECT EXISTS (
                                SELECT 1 FROM pg_stat_activity
                                WHERE datname = current_database()
                                  AND ${holderPid}::int = ANY(pg_blocking_pids(pid))
                            ) AS waiting
                        `;
                        if (waiting) blockedOnHolder = true;
                    }
                    expect(blockedOnHolder).toBe(true);
                    expect(waiterSettled).toBe(false);

                    // Critical deadlock-freedom invariant: Session MUST NOT be locked while waiting on Account!
                    await expect(inTx(tx => tx.$queryRawUnsafe<Array<{ id: string }>>(
                        'SELECT "id" FROM "Session" WHERE "id" = $1 FOR NO KEY UPDATE NOWAIT',
                        session.id,
                    ), { isolationLevel: 'ReadCommitted' })).resolves.toEqual([{ id: session.id }]);
                } finally {
                    releaseHolder();
                }

                for (const outcome of [...await holderOutcome, ...(await waiterOutcome ?? [])]) {
                    if (outcome.status === 'rejected') throw outcome.reason;
                }
            } finally {
                await db.session.deleteMany({ where: { id: session.id } });
                await db.account.deleteMany({ where: { id: { in: [accountA.id, accountB.id] } } });
            }
        });
    },
);
