import { randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { admitCurrentSessionPublication } from '@/app/api/socket/currentSessionPublicationAdmission';
import { registerSessionMessageRoutes } from '@/app/api/routes/session/registerSessionMessageRoutes';
import { readCommittedSessionMessageInTx } from '@/app/session/messages/readCommittedSessionMessage';
import { issueSessionMessageActionReference } from '@/app/session/sessionMessageActionLookup';
import {
    findV2SessionListRows,
    V2_SESSION_LIST_ORDER_BY,
} from '@/app/session/listing/page';
import {
    advanceCaughtUpViewerReadCursorsInTx,
    applyViewerReadCursorOperation,
    stampViewerUnreadEntryInTx,
} from '@/app/session/personal/readState';
import { reconcileSessionPendingQueueStateInTx } from '@/app/session/pending/reconcileSessionPendingQueueState';
import type { ClientConnection } from '@/app/events/eventPayloadTypes';

function createPublisherSocket(userId: string, sessionId: string, machineId: string) {
    const socket = {
        id: `sock-${randomUUID()}`,
        connected: true,
        data: {
            userId,
            clientType: 'session-scoped',
            sessionId,
            machineId,
            sessionScopedBinding: {
                sessionId,
                machineId,
                proof: 'machine-access-key',
            },
        },
        once: vi.fn(),
    } as unknown as Socket;
    const connection: ClientConnection = {
        connectionType: 'session-scoped',
        socket,
        userId,
        sessionId,
    };
    return { socket, connection };
}

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')(
    'W16-F server write paths, socket publication admission, and pool-hold SQL contracts (PG17)',
    () => {
        const authentication = createPresentUserSessionAccessAuthentication();

        beforeAll(async () => {
            if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
                || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
                throw new Error('Run with the disposable PostgreSQL DB-contract harness');
            }
            vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
            vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
            vi.stubEnv('HAPPIER_FEATURE_SHARING__SESSION_ENABLED', '1');
            initDbPostgres();
            await db.$connect();
        });

        afterAll(async () => {
            await shutdownDbClient();
            vi.unstubAllEnvs();
        });

        it('Cut 1: admitCurrentSessionPublication executes in tx=0, sql=1, orm=1 for owned, direct-shared, non-shareable, missing, revoked, and falls back for team grants', async () => {
            const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const directPeer = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const teamMember = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const machineId = `m-${randomUUID()}`;
            const hostedSession = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', currentStorageState: 'hosted', seq: 4 },
            });
            const partialSession = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', currentStorageState: 'server_partial', seq: 4 },
            });
            const directGrant = await db.sessionGrant.create({
                data: {
                    principalKind: 'account',
                    sessionId: hostedSession.id,
                    createdByAccountId: owner.id,
                    accountId: directPeer.id,
                    accessLevel: 'view',
                },
            });
            await db.sessionGrant.create({
                data: {
                    principalKind: 'account',
                    sessionId: partialSession.id,
                    createdByAccountId: owner.id,
                    accountId: directPeer.id,
                    accessLevel: 'view',
                },
            });
            const team = await db.team.create({ data: { name: `w16f-team-${randomUUID().slice(0, 8)}` } });
            await db.teamMembership.create({
                data: { teamId: team.id, accountId: teamMember.id, role: 'member', status: 'active', sessionAccessStartsAt: null },
            });

            try {
                // 1. Hosted + direct-shared: tx=0, sql=1, orm=1
                const hostedPub = createPublisherSocket(owner.id, hostedSession.id, machineId);
                const { result: hostedRes, summary: hostedSql } = await captureSqlTelemetry(() =>
                    admitCurrentSessionPublication({
                        ...hostedPub,
                        sessionId: hostedSession.id,
                        parse: () => ({ segmentId: 'seg-1' }),
                        opensSegment: () => true,
                    }),
                );
                expect(hostedRes?.value).toEqual({ segmentId: 'seg-1' });
                expect(hostedRes?.recipientAccountIds).toEqual([owner.id, directPeer.id].sort());
                expect(hostedRes?.publication).toMatchObject({ currentStorageState: 'hosted', seq: 4 });
                expect(hostedSql?.txCount).toBe(0);
                expect(hostedSql?.sqlCount).toBe(1);
                expect(hostedSql?.ormCount).toBe(1);

                // 2. Non-shareable external session: excludes direct share, keeps owner only, tx=0, sql=1
                const partialPub = createPublisherSocket(owner.id, partialSession.id, machineId);
                const { result: partialRes, summary: partialSql } = await captureSqlTelemetry(() =>
                    admitCurrentSessionPublication({
                        ...partialPub,
                        sessionId: partialSession.id,
                        parse: () => ({ segmentId: 'seg-partial' }),
                        opensSegment: () => true,
                    }),
                );
                expect(partialRes?.recipientAccountIds).toEqual([owner.id]);
                expect(partialSql?.txCount).toBe(0);
                expect(partialSql?.sqlCount).toBe(1);

                // 3. Instant revocation on next segment open: revoked direct peer disappears immediately, tx=0, sql=1
                await db.sessionGrant.delete({ where: { id: directGrant.id } });
                const { result: revokedRes, summary: revokedSql } = await captureSqlTelemetry(() =>
                    admitCurrentSessionPublication({
                        ...hostedPub,
                        sessionId: hostedSession.id,
                        parse: () => ({ segmentId: 'seg-2' }),
                        opensSegment: () => true,
                    }),
                );
                expect(revokedRes?.recipientAccountIds).toEqual([owner.id]);
                expect(revokedSql?.txCount).toBe(0);
                expect(revokedSql?.sqlCount).toBe(1);

                // 4. Missing session fails closed (returns null), tx=0, sql=1
                const missingId = `missing-${randomUUID()}`;
                const missingPub = createPublisherSocket(owner.id, missingId, machineId);
                const { result: missingRes, summary: missingSql } = await captureSqlTelemetry(() =>
                    admitCurrentSessionPublication({
                        ...missingPub,
                        sessionId: missingId,
                        parse: () => ({ segmentId: 'seg-missing' }),
                        opensSegment: () => true,
                    }),
                );
                expect(missingRes).toBeNull();
                expect(missingSql?.txCount).toBe(0);
                expect(missingSql?.sqlCount).toBe(1);

                // 5. Team grant fallback parity: includes active team member
                await db.sessionGrant.create({
                    data: {
                        principalKind: 'team',
                        sessionId: hostedSession.id,
                        createdByAccountId: owner.id,
                        teamId: team.id,
                        accessLevel: 'view',
                        effectiveAt: new Date(),
                    },
                });
                const teamRes = await admitCurrentSessionPublication({
                    ...hostedPub,
                    sessionId: hostedSession.id,
                    parse: () => ({ segmentId: 'seg-team' }),
                    opensSegment: () => true,
                });
                expect(teamRes?.recipientAccountIds).toEqual([owner.id, teamMember.id].sort());
            } finally {
                await db.sessionGrant.deleteMany({ where: { sessionId: { in: [hostedSession.id, partialSession.id] } } });
                await db.session.deleteMany({ where: { id: { in: [hostedSession.id, partialSession.id] } } });
                await db.teamMembership.deleteMany({ where: { teamId: team.id } });
                await db.team.delete({ where: { id: team.id } });
                await db.account.deleteMany({ where: { id: { in: [owner.id, directPeer.id, teamMember.id] } } });
            }
        });

        it('Cut 2: findV2SessionListRows collapses 4/8 activity-branch queries into 1 PG UNION ALL across mixed storage states and cursor pagination', async () => {
            const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const baseMs = 1_700_000_000_000;
            const s1HostedAct = await db.session.create({
                data: {
                    accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
                    currentStorageState: 'hosted', meaningfulActivityAt: new Date(baseMs + 5000), createdAt: new Date(baseMs + 100),
                },
            });
            const s2Snapshot = await db.session.create({
                data: {
                    accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
                    currentStorageState: 'snapshot_complete', materializationPublicationId: 'pub-1',
                    materializedThroughSourceAt: BigInt(baseMs + 4000), publishedThroughServerSeq: 2, seq: 2,
                    createdAt: new Date(baseMs + 200),
                },
            });
            const s3HostedNoAct = await db.session.create({
                data: {
                    accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
                    currentStorageState: 'hosted', meaningfulActivityAt: null, createdAt: new Date(baseMs + 3000),
                },
            });
            const s4Partial = await db.session.create({
                data: {
                    accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
                    currentStorageState: 'server_partial', createdAt: new Date(baseMs + 2000),
                },
            });
            const s5Archived = await db.session.create({
                data: {
                    accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
                    currentStorageState: 'hosted', meaningfulActivityAt: new Date(baseMs + 9000), archivedAt: new Date(baseMs + 9500),
                },
            });

            try {
                // Page 1 (cursor-less, active only): 1 UNION ALL branch query + 1 compact row load = 2 SQL inside tx
                const { result: page1, summary: page1Sql } = await captureSqlTelemetry(() =>
                    db.$transaction(async tx => findV2SessionListRows({
                        userId: owner.id,
                        orderBy: V2_SESSION_LIST_ORDER_BY,
                        where: { archivedAt: null },
                        take: 2,
                        source: {
                            kind: 'effective',
                            reader: tx,
                            baseWhere: { accountId: owner.id },
                            baseWhereBranches: [{ accountId: owner.id }],
                            accessMode: 'effective_access_v1',
                        },
                    }), { isolationLevel: 'RepeatableRead' }),
                );
                expect(page1.map(r => r.id)).toEqual([s1HostedAct.id, s2Snapshot.id]);
                // Before Cut 2: 4 branch SELECTs + 1 full-row SELECT = 5 ORM ops; After: 1 UNION ALL + 1 full-row SELECT = 2
                expect(page1Sql?.ormCount).toBeLessThanOrEqual(2);

                // Page 2 (with cursor): 1 UNION ALL branch query + 1 compact row load = 2 SQL (down from 8+1 = 9!)
                const { result: page2, summary: page2Sql } = await captureSqlTelemetry(() =>
                    db.$transaction(async tx => findV2SessionListRows({
                        userId: owner.id,
                        orderBy: V2_SESSION_LIST_ORDER_BY,
                        where: { archivedAt: null },
                        cursor: { sessionId: s2Snapshot.id, meaningfulActivityAt: baseMs + 4000 },
                        take: 3,
                        source: {
                            kind: 'effective',
                            reader: tx,
                            baseWhere: { accountId: owner.id },
                            baseWhereBranches: [{ accountId: owner.id }],
                            accessMode: 'effective_access_v1',
                        },
                    }), { isolationLevel: 'RepeatableRead' }),
                );
                expect(page2.map(r => r.id)).toEqual([s3HostedNoAct.id, s4Partial.id]);
                expect(page2Sql?.ormCount).toBeLessThanOrEqual(2);

                // Archived filter parity
                const { result: archived, summary: archivedSql } = await captureSqlTelemetry(() =>
                    db.$transaction(async tx => findV2SessionListRows({
                        userId: owner.id,
                        orderBy: V2_SESSION_LIST_ORDER_BY,
                        where: { archivedAt: { not: null } },
                        take: 5,
                        source: {
                            kind: 'effective',
                            reader: tx,
                            baseWhere: { accountId: owner.id },
                            baseWhereBranches: [{ accountId: owner.id }],
                            accessMode: 'effective_access_v1',
                        },
                    }), { isolationLevel: 'RepeatableRead' }),
                );
                expect(archived.map(r => r.id)).toEqual([s5Archived.id]);
                expect(archivedSql?.ormCount).toBeLessThanOrEqual(2);
            } finally {
                await db.session.deleteMany({ where: { accountId: owner.id } });
                await db.account.delete({ where: { id: owner.id } });
            }
        });

        it('Cut 3: readState PG fast paths cut stamp/advance to single UPDATE...FROM and collapse read-cursor admission & mark-unread pre-read', async () => {
            const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const disabledFollower = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', status: 'disabled' } });
            const session = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', seq: 5 },
            });
            await db.accountSessionReadState.createMany({
                data: [
                    { accountId: owner.id, sessionId: session.id, lastViewedSessionSeq: 3, unreadSince: null },
                    { accountId: disabledFollower.id, sessionId: session.id, lastViewedSessionSeq: 3, unreadSince: null },
                ],
            });
            await db.sessionMessage.create({
                data: {
                    sessionId: session.id,
                    seq: 5,
                    localId: `msg-${randomUUID()}`,
                    messageRole: 'agent',
                    content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'hello' } } },
                },
            });

            try {
                // 3a. stampViewerUnreadEntryInTx: active owner stamped, disabled follower untouched, 1 SQL
                const stampAt = new Date('2026-12-07T01:00:00.000Z');
                const { result: stampedCount, summary: stampSql } = await captureSqlTelemetry(() =>
                    inTx(tx => stampViewerUnreadEntryInTx(tx, {
                        sessionId: session.id,
                        visibleSessionSeq: 5,
                        at: stampAt,
                        ownerAccountId: owner.id,
                        activelyFollowingAccountIds: [disabledFollower.id],
                    })),
                );
                expect(stampedCount).toBe(1);
                expect(stampSql?.ormCount).toBe(1);
                const afterStamp = await db.accountSessionReadState.findMany({ where: { sessionId: session.id } });
                expect(afterStamp.find(r => r.accountId === owner.id)?.unreadSince?.toISOString()).toBe(stampAt.toISOString());
                expect(afterStamp.find(r => r.accountId === disabledFollower.id)?.unreadSince).toBeNull();

                // 3b. advanceCaughtUpViewerReadCursorsInTx: advances caught-up active owner only, 1 SQL
                await db.accountSessionReadState.update({
                    where: { accountId_sessionId: { accountId: owner.id, sessionId: session.id } },
                    data: { lastViewedSessionSeq: 5, unreadSince: null },
                });
                const { result: advancedCount, summary: advanceSql } = await captureSqlTelemetry(() =>
                    inTx(tx => advanceCaughtUpViewerReadCursorsInTx(tx, {
                        sessionId: session.id,
                        previousVisibleSeq: 5,
                        nextVisibleSeq: 6,
                        ownerAccountId: owner.id,
                        activelyFollowingAccountIds: [disabledFollower.id],
                    })),
                );
                expect(advancedCount).toBe(1);
                expect(advanceSql?.ormCount).toBe(1);
                const ownerRow = await db.accountSessionReadState.findUnique({
                    where: { accountId_sessionId: { accountId: owner.id, sessionId: session.id } },
                });
                expect(ownerRow?.lastViewedSessionSeq).toBe(6);

                // 3c. applyViewerReadCursorOperation(mark-unread): pre-read runs at tx=0, total txCount === 1 (write TX only!)
                await db.accountSessionReadState.update({
                    where: { accountId_sessionId: { accountId: owner.id, sessionId: session.id } },
                    data: { lastViewedSessionSeq: 5, unreadSince: null },
                });
                const { result: unreadRes, summary: unreadSql } = await captureSqlTelemetry(() =>
                    applyViewerReadCursorOperation({
                        accountId: owner.id,
                        sessionId: session.id,
                        operation: { kind: 'mark-unread' },
                        authentication,
                    }),
                );
                expect(unreadRes.ok).toBe(true);
                if (unreadRes.ok) {
                    expect(unreadRes.readState).toBe('unread');
                    expect(unreadRes.didChange).toBe(true);
                }
                // Before Cut 3: 2 transactions (inReadSnapshot pre-read + inTx write); After: 1 transaction (write TX only)
                expect(unreadSql?.txCount).toBe(1);
            } finally {
                await db.sessionMessage.deleteMany({ where: { sessionId: session.id } });
                await db.accountSessionReadState.deleteMany({ where: { sessionId: session.id } });
                await db.session.delete({ where: { id: session.id } });
                await db.account.deleteMany({ where: { id: { in: [owner.id, disabledFollower.id] } } });
            }
        });

        it('Cut 4: readCommittedSessionMessageInTx avoids duplicate Session read and POST action-reference/resolve runs at tx=0, sql=1, orm=1', async () => {
            const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const session = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', seq: 2 },
            });
            const localId = `loc-${randomUUID()}`;
            const message = await db.sessionMessage.create({
                data: {
                    sessionId: session.id,
                    seq: 2,
                    localId,
                    messageRole: 'agent',
                    content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'hi' } } },
                },
            });
            const reference = issueSessionMessageActionReference({
                sessionId: session.id,
                messageId: message.id,
                updatedAt: message.updatedAt,
            });
            expect(reference).not.toBeNull();

            try {
                // 4a. readCommittedSessionMessageInTx: 1 Session read (no duplicate loadSessionTranscriptPublication)
                const { result: committed, summary: committedSql } = await captureSqlTelemetry(() =>
                    inTx(tx => readCommittedSessionMessageInTx(tx, {
                        accountId: owner.id,
                        sessionId: session.id,
                        localId,
                        authentication,
                    }), { readOnly: true }),
                );
                expect(committed.accessDecision.status).toBe('allowed');
                expect(committed.row?.id).toBe(message.id);
                // Before Cut 4: 3 ORM (Session access + duplicate Session publication + SessionMessage); After: 2 ORM
                expect(committedSql?.ormCount).toBe(2);

                // 4b. POST /v1/sessions/:sessionId/messages/action-reference/resolve: tx=0, sql=1, orm=1
                await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
                    const { result: resAvail, summary: availSql } = await captureSqlTelemetry(() =>
                        app.inject({
                            method: 'POST',
                            url: `/v1/sessions/${session.id}/messages/action-reference/resolve`,
                            headers: { 'x-test-user-id': owner.id },
                            payload: reference!,
                        }),
                    );
                    expect(resAvail.statusCode, resAvail.body).toBe(200);
                    expect(resAvail.json()).toMatchObject({
                        status: 'available',
                        message: { sessionId: session.id, messageId: message.id, seq: 2, messageRole: 'agent' },
                    });
                    expect(availSql?.txCount).toBe(0);
                    expect(availSql?.sqlCount).toBe(1);
                    expect(availSql?.ormCount).toBe(1);

                    // Stale revision
                    const { result: resStale, summary: staleSql } = await captureSqlTelemetry(() =>
                        app.inject({
                            method: 'POST',
                            url: `/v1/sessions/${session.id}/messages/action-reference/resolve`,
                            headers: { 'x-test-user-id': owner.id },
                            payload: { ...reference!, observedRevision: 'message-updated-at:1' },
                        }),
                    );
                    expect(resStale.statusCode).toBe(200);
                    expect(resStale.json()).toEqual({ status: 'stale' });
                    expect(staleSql?.txCount).toBe(0);
                    expect(staleSql?.sqlCount).toBe(1);

                    // Deleted message
                    const { result: resDeleted, summary: deletedSql } = await captureSqlTelemetry(() =>
                        app.inject({
                            method: 'POST',
                            url: `/v1/sessions/${session.id}/messages/action-reference/resolve`,
                            headers: { 'x-test-user-id': owner.id },
                            payload: { ...reference!, messageId: 'missing-msg-id' },
                        }),
                    );
                    expect(resDeleted.statusCode).toBe(200);
                    expect(resDeleted.json()).toEqual({ status: 'deleted' });
                    expect(deletedSql?.txCount).toBe(0);
                    expect(deletedSql?.sqlCount).toBe(1);

                    // Stranger unavailable (never discloses deleted vs available)
                    const { result: resStranger, summary: strangerSql } = await captureSqlTelemetry(() =>
                        app.inject({
                            method: 'POST',
                            url: `/v1/sessions/${session.id}/messages/action-reference/resolve`,
                            headers: { 'x-test-user-id': stranger.id },
                            payload: reference!,
                        }),
                    );
                    expect(resStranger.statusCode).toBe(200);
                    expect(resStranger.json()).toEqual({ status: 'unavailable' });
                    expect(strangerSql?.txCount).toBe(0);
                    expect(strangerSql?.sqlCount).toBe(1);
                });
            } finally {
                await db.sessionMessage.deleteMany({ where: { sessionId: session.id } });
                await db.session.delete({ where: { id: session.id } });
                await db.account.deleteMany({ where: { id: { in: [owner.id, stranger.id] } } });
            }
        });

        it('Cut 5: reconcileSessionPendingQueueStateInTx collapses 5 sequential ORM queries into 1 atomic PG CTE', async () => {
            const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const session = await db.session.create({
                data: {
                    accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
                    pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 4,
                },
            });
            await db.sessionPendingMessage.createMany({
                data: [
                    {
                        sessionId: session.id, localId: `p1-${randomUUID()}`, position: 1, status: 'queued',
                        deliveryState: 'ready', content: { t: 'plain', v: {} }, requestedAction: { v: 1, kind: 'enqueue' },
                    },
                    {
                        sessionId: session.id, localId: `p2-${randomUUID()}`, position: 2, status: 'queued',
                        deliveryState: 'blocked', content: { t: 'plain', v: {} }, requestedAction: { v: 1, kind: 'enqueue' },
                    },
                    {
                        sessionId: session.id, localId: `p3-${randomUUID()}`, position: 3, status: 'queued',
                        deliveryState: 'blocked', deliveryBlockedReason: 'team_access_removed',
                        content: { t: 'plain', v: {} }, requestedAction: { v: 1, kind: 'enqueue' },
                    },
                ],
            });

            try {
                // Drifted state: repairs pendingCount=2, pendingBlockedCount=1, pendingVersion=5, didRepair=true
                const { result: repaired, summary: repairSql } = await captureSqlTelemetry(() =>
                    inTx(tx => reconcileSessionPendingQueueStateInTx(tx, session.id)),
                );
                expect(repaired).toEqual({
                    pendingCount: 2,
                    pendingBlockedCount: 1,
                    pendingVersion: 5,
                    didRepair: true,
                });

                // Already-matching state: didRepair=false, pendingVersion=5
                const { result: steady, summary: steadySql } = await captureSqlTelemetry(() =>
                    inTx(tx => reconcileSessionPendingQueueStateInTx(tx, session.id)),
                );
                expect(steady).toEqual({
                    pendingCount: 2,
                    pendingBlockedCount: 1,
                    pendingVersion: 5,
                    didRepair: false,
                });

                // Before Cut 5: lock queries + 5 ORM queries (2 counts + findUniqueOrThrow + updateMany + findUniqueOrThrow)
                // After Cut 5: lock queries + 1 atomic CTE (repair and steady run the exact same count of ORM ops!)
                expect(repairSql?.ormCount).toBe(steadySql?.ormCount);
                // Lock queries (<= 6) + 1 atomic CTE: repair drops by 4 ORM queries vs before (was >= 10, now <= 7)
                expect((repairSql?.ormCount ?? 99)).toBeLessThanOrEqual(7);
            } finally {
                await db.sessionPendingMessage.deleteMany({ where: { sessionId: session.id } });
                await db.session.delete({ where: { id: session.id } });
                await db.account.delete({ where: { id: owner.id } });
            }
        });
    },
);
