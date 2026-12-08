import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MessageActionReferenceV1Schema } from '@happier-dev/protocol/sessions/messages/messageActionReferenceV1';
import { SessionMessageAccountActorV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';
import { SessionTranscriptObservationProvenanceV1Schema } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';

import { db } from '@/storage/db';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { registerSessionMessageRoutes } from './registerSessionMessageRoutes';

describe('Session message page read cost contract (SQLite integration)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-message-read-cost-',
            initAuth: true,
            initEncrypt: false,
            initFiles: false,
        });
    }, 180_000);
    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('reads Session once (no duplicate publication read) and avoids O(page) redundant Zod parses', async () => {
        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', name: 'Reader', username: 'reader-cost' },
        });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', seq: 50 },
        });
        const receipt = {
            v: 1,
            issuer: 'authenticatedAccount',
            actorAccountId: owner.id,
            sessionRelationship: 'owner',
        };
        await db.sessionMessage.createMany({
            data: Array.from({ length: 50 }, (_, index) => {
                const isUser = index % 2 === 0;
                return {
                    sessionId: session.id,
                    seq: index + 1,
                    localId: `msg-${index + 1}`,
                    messageRole: isUser ? 'user' : 'agent',
                    content: { t: 'plain', v: { text: `message ${index + 1}` } },
                    ...(isUser ? { inputAdmissionReceipt: receipt, authorAccountId: owner.id } : {}),
                };
            }),
        });

        const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
        const headers = {
            authorization: `Bearer ${token}`,
            'x-happier-account-stored-content-protocol': '4',
        };

        await withAuthenticatedTestApp(registerSessionMessageRoutes, async (app) => {
            // Warm up auth caches so SQL telemetry reflects steady-state route reads.
            const warmup = await app.inject({
                method: 'GET',
                url: `/v1/sessions/${session.id}/messages?scope=main&limit=50`,
                headers,
            });
            expect(warmup.statusCode, warmup.body).toBe(200);

            const refSpy = vi.spyOn(MessageActionReferenceV1Schema, 'safeParse');
            const provSpy = vi.spyOn(SessionTranscriptObservationProvenanceV1Schema, 'safeParse');
            const actorSpy = vi.spyOn(SessionMessageAccountActorV1Schema, 'parse');
            try {
                const { result: response, summary } = await captureSqlTelemetry(() =>
                    app.inject({
                        method: 'GET',
                        url: `/v1/sessions/${session.id}/messages?scope=main&limit=50`,
                        headers,
                    }),
                );
                expect(response.statusCode, response.body).toBe(200);
                const body = response.json();
                expect(body.messages).toHaveLength(50);
                expect(body.messages[0].messageActionReference).toMatchObject({
                    v: 1,
                    sessionId: session.id,
                });
                const userMessages = body.messages.filter((m: { messageRole?: string }) => m.messageRole === 'user');
                expect(userMessages).toHaveLength(25);
                expect(userMessages[0].accountActor).toMatchObject({ v: 1, accountId: owner.id });

                expect(summary).toBeDefined();
                const sessionSelects = (summary!.sqlFingerprints ?? [])
                    .filter(fp => fp.verb === 'SELECT' && fp.table === 'Session')
                    .reduce((total, fp) => total + fp.count, 0);

                const diag = `sql=${summary!.sqlCount} orm=${summary!.ormCount} tx=${summary!.txCount} fp=${JSON.stringify(summary!.sqlFingerprints)}`;
                // Single Session read (no duplicate loadSessionTranscriptPublication SELECT).
                expect(sessionSelects, diag).toBe(1);
                expect(summary!.sqlCount, diag).toBeLessThanOrEqual(11);
                expect(summary!.ormCount, diag).toBeLessThanOrEqual(6);
                // Zero per-row Zod safeParse on locally constructed action references and null provenance.
                expect(refSpy).toHaveBeenCalledTimes(0);
                expect(provSpy).toHaveBeenCalledTimes(0);
                // One actor schema parse for the single unique author across all 25 user messages.
                expect(actorSpy).toHaveBeenCalledTimes(1);
            } finally {
                refSpy.mockRestore();
                provSpy.mockRestore();
                actorSpy.mockRestore();
            }
        }, { authentication: 'real' });
    });
});
