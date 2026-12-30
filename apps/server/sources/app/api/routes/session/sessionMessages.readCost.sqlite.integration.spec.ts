import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import { getResolvedLazyDefinitionValue } from '@happier-dev/protocol/lazyZodSchema';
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

    it('returns the first user row addressed to a Run in the admitted Session', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const makeSession = () => db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', seq: 10 },
        });
        const [session, neighbor] = await Promise.all([makeSession(), makeSession()]);
        const row = (seq: number, localId: string, targetExecutionRunId: string, messageRole: 'user' | 'agent' = 'user',
            sessionId = session.id) => ({
            sessionId, seq, localId, targetExecutionRunId, messageRole,
            sidechainId: 'side-' + targetExecutionRunId, content: { t: 'plain' as const, v: { text: localId } },
        });
        await db.sessionMessage.createMany({ data: [
            row(1, 'neighbor', 'run-custom', 'user', neighbor.id),
            row(2, 'other-role', 'run-custom', 'agent'),
            row(3, 'execution-run-initial:run-default', 'run-default'),
            row(5, 'application-generated-initial-input', 'run-custom'),
            row(8, 'later-turn', 'run-custom'),
        ] });
        const headers = async (accountId: string) => ({
            authorization: 'Bearer ' + await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user' }),
            'x-happier-account-stored-content-protocol': '4',
        });
        const [ownerHeaders, outsiderHeaders] = await Promise.all([headers(owner.id), headers(outsider.id)]);
        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            const read = (runId: string, authHeaders = ownerHeaders) => app.inject({
                method: 'GET', headers: authHeaders,
                url: `/v1/sessions/${session.id}/messages?scope=all&role=user&afterSeq=0&limit=1&targetExecutionRunId=${runId}`,
            });
            for (const [runId, localId, seq, hasMore] of [
                ['run-custom', 'application-generated-initial-input', 5, true],
                ['run-default', 'execution-run-initial:run-default', 3, false],
            ] as const) {
                const response = await read(runId);
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({
                    messages: [{ localId, seq, sidechainId: 'side-' + runId }], hasMore,
                });
            }
            const absent = await read('run-absent');
            expect(absent.statusCode).toBe(200);
            expect(absent.json()).toMatchObject({ messages: [], hasMore: false });
            expect((await read('run-custom', outsiderHeaders)).statusCode).toBe(404);
        }, { authentication: 'real' });
    });

    it('reads Session once, batches reactions and authors, and avoids per-message Zod parses', async () => {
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

            const readPage = async (size: number, afterSeq?: number) => {
                const cursor = afterSeq === undefined ? '' : `&afterSeq=${afterSeq}`;
                const { result, summary } = await captureSqlTelemetry(() => app.inject({
                    method: 'GET',
                    url: `/v1/sessions/${session.id}/messages?scope=main&limit=50${cursor}`,
                    headers,
                }));
                expect(result.statusCode, result.body).toBe(200);
                const body = result.json();
                expect(body.messages).toHaveLength(size);
                expect(summary).toBeDefined();
                const selects = (table: string) => (summary!.sqlFingerprints ?? [])
                    .filter(fp => fp.verb === 'SELECT' && fp.table === table)
                    .reduce((total, fp) => total + fp.count, 0);
                const diag = `sql=${summary!.sqlCount} orm=${summary!.ormCount} tx=${summary!.txCount} fp=${JSON.stringify(summary!.sqlFingerprints)}`;
                expect(selects('Session'), diag).toBe(1);
                expect(selects('MessageReaction'), diag).toBe(size === 0 ? 0 : 1);
                return { body, accounts: selects('Account'), sql: summary!.sqlCount, orm: summary!.ormCount, diag };
            };
            const empty = await readPage(0, 50);
            const agent = await readPage(1, 49);
            const mixed = await readPage(50);
            const costs = `agent sql=${agent.sql} orm=${agent.orm}, mixed sql=${mixed.sql} orm=${mixed.orm}`;
            expect(agent.sql, costs).toBeLessThanOrEqual(11);
            expect(agent.orm, costs).toBeLessThanOrEqual(6);
            expect(agent.accounts, costs).toBe(empty.accounts);
            // The sole extra query for 25 authenticated messages loads their shared author.
            expect(mixed.accounts, costs).toBe(agent.accounts + 1);
            expect(mixed.sql, costs).toBe(agent.sql + 1);
            expect(mixed.orm, costs).toBe(agent.orm + 1);
            expect(agent.body.messages[0].reactions).toBeUndefined();
            const identity = { targetKind: 'session_message' as const, targetId: agent.body.messages[0].id, actorId: owner.id };
            const reaction = { kind: 'unicode' as const, emoji: '👍' };
            const fact = { ...identity, equalityToken: deriveMessageReactionEqualityTokenV1(identity, reaction, null),
                encryptedPayload: { t: 'plain' as const, v: reaction } };
            await db.messageReaction.create({ data: fact });

            const refSpy = vi.spyOn(MessageActionReferenceV1Schema, 'safeParse');
            const provSpy = vi.spyOn(SessionTranscriptObservationProvenanceV1Schema, 'safeParse');
            const actorSpy = vi.spyOn(getResolvedLazyDefinitionValue(SessionMessageAccountActorV1Schema), 'parse');
            try {
                const { body, accounts, sql, orm, diag } = await readPage(50);
                expect(body.messages).toContainEqual(expect.objectContaining({ id: identity.targetId, reactions: [fact] }));
                const withReaction = `${costs}, with reaction ${diag}`;
                expect(accounts, withReaction).toBe(mixed.accounts);
                expect(sql, withReaction).toBe(mixed.sql);
                expect(orm, withReaction).toBe(mixed.orm);
                expect(body.messages[0].messageActionReference).toMatchObject({
                    v: 1,
                    sessionId: session.id,
                });
                const userMessages = body.messages.filter((m: { messageRole?: string }) => m.messageRole === 'user');
                expect(userMessages).toHaveLength(25);
                expect(userMessages[0].accountActor).toMatchObject({ v: 1, accountId: owner.id });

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
