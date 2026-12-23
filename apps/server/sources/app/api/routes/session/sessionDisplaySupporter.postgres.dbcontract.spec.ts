import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { initEncrypt } from '@/modules/encrypt';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { createAccountTokenForTests } from '@/testkit/lightSqliteHarness';
import { sessionPendingRoutes } from './pendingRoutes';
import { registerSessionMessageRoutes } from './registerSessionMessageRoutes';
import { registerSessionReadBatchRoute } from './registerSessionReadBatchRoute';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('Session Account display profiles (PostgreSQL)', () => {
    beforeAll(async () => {
        const url = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
        if (!url || url !== process.env.DATABASE_URL || !process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID) {
            throw new Error('Run with the disposable PostgreSQL DB-contract runner');
        }
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        vi.stubEnv('HANDY_MASTER_SECRET', 'session-supporter-disposable-postgres-test-secret');
        initDbPostgres();
        await db.$connect();
        await auth.init();
        await initEncrypt();
    });

    afterAll(async () => {
        await shutdownDbClient();
        vi.unstubAllEnvs();
    });

    it('honors the Home Supporter policy in signed Transcript, Pending and assigned-person detail reads', async () => {
        const owner = await db.account.create({ data: {
            publicKey: randomUUID(), encryptionMode: 'plain', name: 'Session owner', supporterRing: true,
        } });
        const session = await db.session.create({ data: {
            accountId: owner.id, responsibleAccountId: owner.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}', seq: 1, pendingCount: 1, pendingVersion: 1,
        } });
        const attribution = {
            authorAccountId: owner.id,
            messageRole: 'user',
            inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: owner.id, sessionRelationship: 'owner' },
        };
        try {
            await db.sessionMessage.create({ data: {
                sessionId: session.id, seq: 1, localId: 'published',
                content: { t: 'plain', v: { text: 'transcript item' } }, ...attribution,
            } });
            await db.sessionPendingMessage.create({ data: {
                sessionId: session.id, localId: 'queued', status: 'queued', position: 0,
                requestedAction: { v: 1, kind: 'enqueue' },
                content: { t: 'plain', v: { text: 'pending item' } }, ...attribution,
            } });
            const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
            const headers = { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4' };
            await withAuthenticatedTestApp(app => {
                registerSessionMessageRoutes(app);
                sessionPendingRoutes(app);
                registerSessionReadBatchRoute(app);
            }, async app => {
                for (const enabled of [false, true]) {
                    vi.stubEnv('HAPPIER_FEATURE_SUPPORTER__ENABLED', enabled ? '1' : '0');
                    const transcript = await app.inject({ method: 'GET', url: `/v1/sessions/${session.id}/messages?scope=main`, headers });
                    const pending = await app.inject({ method: 'GET', url: `/v2/sessions/${session.id}/pending`, headers });
                    const detail = await app.inject({
                        method: 'POST', url: '/v2/sessions/read-batch', headers,
                        payload: { sessionIds: [session.id], accessProjectionVersion: 1, includeTurns: false },
                    });
                    for (const response of [transcript, pending, detail]) expect(response.statusCode).toBe(200);
                    for (const [source, profile] of [
                        ['Transcript', transcript.json().messages[0]?.accountActor?.profile],
                        ['Pending', pending.json().pending[0]?.accountActor?.profile],
                        ['Session detail', detail.json().results[0]?.detail?.body?.session?.responsibleAccount],
                    ] as const) {
                        expect.soft(profile, source).toMatchObject({ name: owner.name });
                        if (enabled) expect.soft(profile, source).toHaveProperty('supporter', true);
                        else expect.soft(profile, source).not.toHaveProperty('supporter');
                    }
                }
            }, { authentication: 'real' });
        } finally {
            await db.sessionMessage.deleteMany({ where: { sessionId: session.id } });
            await db.session.delete({ where: { id: session.id } });
            await db.account.delete({ where: { id: owner.id } });
        }
    });
});
