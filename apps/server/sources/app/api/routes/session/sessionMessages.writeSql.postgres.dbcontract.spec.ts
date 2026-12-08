import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { io as connect, type Socket as ClientSocket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { evaluateAccountStoredContentSocketCompatibility, writeAccountStoredContentCompatibilityForSocket } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { eventRouter } from '@/app/events/eventRouter';
import { db, getDbProviderFromEnv } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createAccountTokenForTests } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { registerSessionMessageRoutes } from './registerSessionMessageRoutes';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('POST Session message SQL cost (PostgreSQL)', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    const statements: string[] = [];

    beforeAll(async () => {
        if (!process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID) throw new Error('Run with the disposable PostgreSQL DB-contract harness');
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: 'happier-message-write-sql-',
            initAuth: true,
            env: {
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                // This cost contract ends at HTTP and realtime delivery. Keep
                // the independently scheduled remote-device alert flow off.
                HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: '0',
            },
            onPostgresStatement: ({ query }) => { statements.push(query); },
        });
    });
    afterAll(async () => { await harness?.close(); });

    it.each([
        { shared: false, ready: false, sqlCount: 24 },
        { shared: true, ready: false, sqlCount: 27 },
        { shared: false, ready: true, sqlCount: 43 },
        { shared: true, ready: true, sqlCount: 47 },
    ])('writes and delivers with a fixed SQL cost (shared=$shared, ready=$ready)', async ({ shared, ready, sqlCount }) => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', name: 'Author' } });
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
        } });
        const recipients = [owner.id];
        if (shared) {
            const viewer = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            await db.sessionGrant.create({ data: {
                principalKind: 'account', sessionId: session.id, createdByAccountId: owner.id, accountId: viewer.id, accessLevel: 'view',
            } });
            recipients.push(viewer.id);
        }
        const http = createServer();
        const io = new Server(http);
        const clients: ClientSocket[] = [];
        try {
            io.on('connection', socket => {
                const userId = socket.handshake.auth.userId as string;
                Object.assign(socket.data, { userId, clientType: 'user-scoped', authAuthority: 'present_user', authTokenAuthenticationEvidence: [] });
                writeAccountStoredContentCompatibilityForSocket(socket, evaluateAccountStoredContentSocketCompatibility(socket.handshake.auth));
                void socket.join(`user-scoped:${userId}`);
            });
            http.listen(0, '127.0.0.1');
            await once(http, 'listening');
            const address = http.address();
            if (!address || typeof address === 'string') throw new Error('Missing test address');
            eventRouter.setIo(io);
            for (const userId of recipients) {
                const client = connect(`http://127.0.0.1:${address.port}`, {
                    transports: ['websocket'], reconnection: false,
                    auth: { userId, accountStoredContentCompatibility: { v: 1, protocolVersion: 4 } },
                });
                clients.push(client);
                await new Promise<void>((resolve, reject) => {
                    client.once('connect', resolve);
                    client.once('connect_error', reject);
                });
            }
            const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
            const localId = randomUUID();
            await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
                const deliveries = clients.map(async client => {
                    const updates: Array<{ seq: number; body: { t: string } }> = [];
                    await new Promise<void>(resolve => {
                        client.on('update', update => {
                            if (update.body.t === 'new-message' || (ready && update.body.t === 'update-session')) updates.push(update);
                            if (updates.length === (ready ? 2 : 1)) resolve();
                        });
                    });
                    return updates;
                });
                statements.length = 0;
                const { result, summary } = await captureSqlTelemetry(async () => {
                    const response = await app.inject({
                        method: 'POST', url: `/v2/sessions/${session.id}/messages`,
                        headers: { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4' },
                        payload: {
                            localId,
                            messageRole: 'user',
                            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'line' } } },
                            ...(ready ? { sessionEventType: 'ready' } : {}),
                        },
                    });
                    expect(response.statusCode, response.body).toBe(200);
                    return { body: response.json(), updates: await Promise.all(deliveries) };
                });
                expect(result.body).toEqual({ didWrite: true, message: {
                    id: expect.any(String), seq: 1, localId, createdAt: expect.any(Number),
                } });
                for (const updates of result.updates) {
                    const message = updates.find(update => update.body.t === 'new-message')!;
                    expect(message.body).toMatchObject({
                        message: { id: result.body.message.id, accountActor: { accountId: owner.id, profile: { name: 'Author' } } },
                    });
                    if (ready) {
                        const readyUpdate = updates.find(update => update.body.t === 'update-session')!;
                        expect(readyUpdate.body).toMatchObject({ latestReadyEventSeq: 1, latestReadyEventLocalId: localId });
                        expect(readyUpdate.seq).toBeGreaterThan(message.seq);
                    }
                }
                // The driver includes BEGIN/COMMIT and SET statements that Prisma operation logs omit.
                expect(statements.length).toBe(summary?.sqlCount);
                expect(summary?.sqlCount).toBe(sqlCount);
            }, { authentication: 'real' });
        } finally {
            clients.forEach(client => client.close());
            eventRouter.clearIo();
            await io.close();
        }
    });
});
