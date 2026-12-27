import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';

import { sessionUpdateHandler } from '@/app/api/socket/sessionUpdateHandler';
import { createAuthenticatedFakeSocket, getSocketHandler } from '@/app/api/testkit/socketHarness';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import type { ClientConnection } from '@/app/events/eventRouter';
import { resolveCurrentSessionRecipientAccountIds } from '@/app/session/access/sessionRecipients';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createAccountTokenForTests } from '@/testkit/lightSqliteHarness';

import { sessionPendingRoutes } from './pendingRoutes';
import { registerSessionListingRoutes } from './registerSessionListingRoutes';
import { registerSessionMessageRoutes } from './registerSessionMessageRoutes';
import { registerSessionReadBatchRoute } from './registerSessionReadBatchRoute';

it('queues, updates, appends and reads a Session in the PostgreSQL URL schema', async () => {
    const databaseUrl = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
    if (!process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID || process.env.HAPPIER_DB_PROVIDER !== 'postgres'
        || !databaseUrl || databaseUrl !== process.env.DATABASE_URL) {
        throw new Error('Run with the disposable PostgreSQL DB-contract harness');
    }
    const harness = await createDatabaseIntegrationHarness({
        tempDirPrefix: 'happier-session-custom-schema-',
        initAuth: true,
        env: {
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_SHARING_SESSION__ENABLED: '1',
            HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: '0',
        },
    });
    try {
        // Move the entire migrated schema in this file's disposable database,
        // including migration history and enum types.
        await db.$executeRaw`ALTER SCHEMA public RENAME TO session_contract`;
        await db.$executeRaw`CREATE SCHEMA public`;
        await shutdownDbClient();
        const url = new URL(databaseUrl);
        url.searchParams.set('schema', 'session_contract');
        process.env.DATABASE_URL = url.href;
        initDbPostgres();

        expect(await db.$queryRaw`
            SELECT current_schema() AS schema,
                to_regclass('"Session"') IS NOT NULL AS "hasSession",
                (SELECT count(*)::int FROM pg_tables WHERE schemaname = 'public') AS "publicTables"
        `).toEqual([{ schema: 'session_contract', hasSession: true, publicTables: 0 }]);

        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const viewer = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
        } });

        const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4' };
        const content = (text: string) => ({ t: 'plain', v: { role: 'user', content: { type: 'text', text } } });
        const detailUrl = `/v2/sessions/${session.id}`;
        const pendingUrl = `${detailUrl}/pending`;
        const pendingKey = { sessionId: session.id, localId: 'pending-input' };

        await withAuthenticatedTestApp(app => {
            sessionPendingRoutes(app);
            registerSessionMessageRoutes(app);
            registerSessionListingRoutes(app);
            registerSessionReadBatchRoute(app);
        }, async app => {
            const queued = await app.inject({
                method: 'POST', url: pendingUrl, headers,
                payload: { localId: pendingKey.localId, content: content('queued input') },
            });
            expect(queued.statusCode, queued.body).toBe(200);
            expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: pendingKey } }))
                .toMatchObject({ status: 'queued' });
            expect(await db.session.findUniqueOrThrow({ where: { id: session.id } }))
                .toMatchObject({ pendingCount: 1, pendingVersion: 1 });

            const discarded = await app.inject({
                method: 'POST', url: `${pendingUrl}/${pendingKey.localId}/discard`, headers, payload: {},
            });
            expect(discarded.statusCode, discarded.body).toBe(200);
            expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: pendingKey } }))
                .toMatchObject({ status: 'discarded' });
            expect(await db.session.findUniqueOrThrow({ where: { id: session.id } }))
                .toMatchObject({ pendingCount: 0, pendingVersion: 2 });

            const ownerReadState = { accountId: owner.id, sessionId: session.id };
            await db.accountSessionReadState.create({ data: { ...ownerReadState, lastViewedSessionSeq: 0 } });

            // The owner posting to a private Session gets the folded mutation context.
            const foldedAppend = await app.inject({
                method: 'POST', url: `${detailUrl}/messages`, headers,
                payload: { localId: 'private-input', messageRole: 'user', content: content('private input') },
            });
            expect(foldedAppend.statusCode, foldedAppend.body).toBe(200);
            expect(foldedAppend.json()).toMatchObject({ didWrite: true, message: { localId: 'private-input', seq: 1 } });
            expect(await db.accountSessionReadState.findUniqueOrThrow({ where: { accountId_sessionId: ownerReadState } }))
                .toMatchObject({ lastViewedSessionSeq: 0, unreadSince: expect.any(Date) });

            // A direct grant makes the same message route load the standalone context.
            await db.sessionGrant.create({ data: {
                principalKind: 'account', sessionId: session.id, createdByAccountId: owner.id,
                accountId: viewer.id, accessLevel: 'view',
            } });
            const viewerReadState = { accountId: viewer.id, sessionId: session.id };
            await db.accountSessionReadState.create({ data: { ...viewerReadState, lastViewedSessionSeq: 1 } });
            const standaloneAppend = await app.inject({
                method: 'POST', url: `${detailUrl}/messages`, headers,
                payload: { localId: 'shared-input', messageRole: 'user', content: content('shared input') },
            });
            expect(standaloneAppend.statusCode, standaloneAppend.body).toBe(200);
            expect(standaloneAppend.json()).toMatchObject({ didWrite: true, message: { localId: 'shared-input', seq: 2 } });
            expect(await db.accountSessionReadState.findUniqueOrThrow({ where: { accountId_sessionId: viewerReadState } }))
                .toMatchObject({ lastViewedSessionSeq: 1, unreadSince: expect.any(Date) });

            const socket = createAuthenticatedFakeSocket();
            const connection: ClientConnection = {
                connectionType: 'user-scoped', userId: owner.id,
                socket: socket as unknown as ClientConnection['socket'],
            };
            sessionUpdateHandler(owner.id, connection.socket, connection);
            const acks: unknown[] = [];
            await getSocketHandler(socket, 'message')({
                sid: session.id, localId: 'socket-input', messageRole: 'user', message: content('socket input'),
            }, (ack: unknown) => acks.push(ack));
            expect(acks).toEqual([expect.objectContaining({ ok: true, didWrite: true })]);
            expect(await db.sessionMessage.findMany({
                where: { sessionId: session.id }, orderBy: { seq: 'asc' }, select: { localId: true, seq: true, content: true },
            })).toEqual([
                { localId: 'private-input', seq: 1, content: content('private input') },
                { localId: 'shared-input', seq: 2, content: content('shared input') },
                { localId: 'socket-input', seq: 3, content: content('socket input') },
            ]);

            expect((await resolveCurrentSessionRecipientAccountIds({ sessionId: session.id })).sort())
                .toEqual([owner.id, viewer.id].sort());

            const detail = await app.inject({ method: 'GET', url: detailUrl, headers });
            expect(detail.statusCode, detail.body).toBe(200);
            expect(detail.json()).toMatchObject({ session: { id: session.id, seq: 3, pendingCount: 0 } });

            const batch = await app.inject({
                method: 'POST', url: '/v2/sessions/read-batch', headers,
                payload: { sessionIds: [session.id], accessProjectionVersion: 1, includeSnapshot: true, includeTurns: false },
            });
            expect(batch.statusCode, batch.body).toBe(200);
            expect(batch.json()).toMatchObject({
                results: [{ sessionId: session.id, detail: { status: 200, body: { session: { id: session.id, seq: 3 } } } }],
            });

            const list = await app.inject({ method: 'GET', url: '/v2/sessions', headers });
            expect(list.statusCode, list.body).toBe(200);
            expect(list.json()).toMatchObject({ sessions: [{ id: session.id, seq: 3 }] });
        }, { authentication: 'real' });
    } finally {
        await harness.close();
    }
});
