import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SessionReadBatchResponseV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';

import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import { registerSessionMessageRoutes } from './registerSessionMessageRoutes';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { registerSessionReadBatchRoute } from './registerSessionReadBatchRoute';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')(
    'PostgreSQL Session read-batch and message-page cost',
    () => {
        beforeAll(async () => {
            if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
                || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
                throw new Error('Run with the disposable PostgreSQL DB-contract harness');
            }
            vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
            vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
            vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
            vi.stubEnv('HAPPIER_FEATURE_SESSIONS__CONVERSATIONS_ENABLED', '1');
            initDbPostgres();
            await db.$connect();
        });

        afterAll(async () => {
            await shutdownDbClient();
            vi.unstubAllEnvs();
        });

        it('serves the returned transcript reactions in the PostgreSQL message-page statement', async () => {
            const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            try {
                const session = await db.session.create({
                    data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', seq: 1 },
                });
                const message = await db.sessionMessage.create({ data: {
                    sessionId: session.id, seq: 1, messageRole: 'user',
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'message' } } },
                } });
                const identity = { targetKind: 'session_message' as const, targetId: message.id, actorId: owner.id };
                const body = { kind: 'unicode' as const, emoji: '👍' };
                const fact = { ...identity, equalityToken: deriveMessageReactionEqualityTokenV1(identity, body, null),
                    encryptedPayload: { t: 'plain' as const, v: body } };
                await db.messageReaction.create({ data: fact });
                await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
                    const { result, summary } = await captureSqlTelemetry(() => app.inject({
                        method: 'GET', url: `/v1/sessions/${session.id}/messages?scope=main`,
                        headers: { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '4' },
                    }));
                    expect(result.statusCode, result.body).toBe(200);
                    expect(result.json().messages).toEqual([expect.objectContaining({ id: message.id, reactions: [fact] })]);
                    expect(summary?.sqlCount).toBe(1);
                    expect(summary?.txCount).toBe(0);
                });
            } finally {
                await db.sessionMessage.deleteMany({ where: { session: { accountId: owner.id } } });
                await db.session.deleteMany({ where: { accountId: owner.id } });
                await db.account.delete({ where: { id: owner.id } });
            }
        });

        it('uses the PostgreSQL detail reader for ordinary snapshots and initial main transcripts', async () => {
            const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            try {
                const session = await db.session.create({
                    data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', seq: 1 },
                });
                const message = await db.sessionMessage.create({ data: {
                    sessionId: session.id, seq: 1, messageRole: 'user',
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'message' } } },
                } });
                await withAuthenticatedTestApp(registerSessionReadBatchRoute, async app => {
                    const headers = { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '4' };
                    const payload = { sessionIds: [session.id] };
                    const { result: ordinary, summary: ordinarySql } = await captureSqlTelemetry(() => app.inject({
                        method: 'POST', url: '/v2/sessions/read-batch', payload, headers,
                    }));
                    expect(ordinary.statusCode, ordinary.body).toBe(200);
                    expect(SessionReadBatchResponseV1Schema.parse(ordinary.json()).results[0]).toMatchObject({
                        detail: { status: 200, body: { session: { id: session.id } } }, turns: { status: 200 },
                    });
                    let sessionFindMany = 0;
                    const stop = observePrismaRequests(db, { before: request => {
                        if (request.model === 'Session' && request.action === 'findMany') sessionFindMany++;
                    } });
                    try {
                        const response = await app.inject({
                            method: 'POST', url: '/v2/sessions/read-batch?initialTranscript=main',
                            payload, headers,
                        });
                        expect(response.statusCode, response.body).toBe(200);
                        const [result] = SessionReadBatchResponseV1Schema.parse(response.json()).results;
                        expect(result).toMatchObject({
                            detail: { status: 200, body: { session: { id: session.id } } },
                            messages: { status: 200, body: { messages: [{ id: message.id }] } },
                        });
                        expect.soft(sessionFindMany).toBe(0);
                    } finally { stop(); }
                    expect.soft(ordinarySql?.txCount).toBe(0);
                    expect(ordinarySql?.sqlCount).toBe(1);
                });
            } finally {
                await db.sessionMessage.deleteMany({ where: { session: { accountId: owner.id } } });
                await db.session.deleteMany({ where: { accountId: owner.id } });
                await db.account.delete({ where: { id: owner.id } });
            }
        });

    },
);
