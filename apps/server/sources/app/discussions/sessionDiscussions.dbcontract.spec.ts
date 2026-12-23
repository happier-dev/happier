import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { DISCUSSION_CHANGE_HINT_V1, type DiscussionCreateRequestV1 } from "@happier-dev/protocol";
import { buildDiscussionMutationRequestBodyV1, DiscussionCreateResponseV1Schema, DISCUSSION_HTTP_PATHS_V1 } from '@happier-dev/protocol/discussions/api';
import { DiscussionInviteResponseV1Schema } from '@happier-dev/protocol/discussions/participants';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import type { Fastify } from '@/app/api/types';
import { registerDiscussionRoutes } from '@/app/api/routes/discussions/registerDiscussionRoutes';
import { inTx, type Tx } from '@/storage/inTx';
import { observeLazyPrismaQuery } from '@/app/changes/accountPublicationContention.testkit';
import { observePendingSessionFollowForDestinationInTx, acknowledgeDiscussionFollowInputInTx } from '@/app/session/follow/sessionFollowEdgeService';
import { deriveDiscussionFollowInputLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { DEFAULT_PENDING_REQUESTED_ACTION_V1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { createSessionInputReplyProgressInTx } from '@/app/session/messages/sessionMessageReply';
import { deleteOwnedSession } from '@/app/session/delete/deleteOwnedSession';
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { db, initDbMysql, initDbPostgres, requireDbProviderFromEnv, shutdownDbClient } from "@/storage/db";
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';

import { createDiscussion, postDiscussionMessage } from "./mutations";
import { observeDiscussionAttentionSql } from './discussionAttentionReadProfile.testkit';

const authentication = createPresentUserSessionAccessAuthentication();

describe("Discussion provider contract", () => {
    let connected = false;
    let sql: ReturnType<typeof observeDiscussionAttentionSql> | undefined;
    const discussionPublications: { accountId: string; discussionId: string }[] = [];
    const discussionViewerReads: string[] = [];

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_FEATURE_SESSIONS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        if (!process.env.DATABASE_URL) throw new Error("The disposable DB-contract DATABASE_URL is required");
        const provider = requireDbProviderFromEnv(process.env, "postgres");
        if (provider === "mysql") await initDbMysql();
        else if (provider === "postgres") {
            sql = observeDiscussionAttentionSql(query => {
                const [accountId, kind, discussionId] = query.args;
                if (kind === 'discussion' && typeof accountId === 'string' && typeof discussionId === 'string'
                    && query.sql.includes('INSERT INTO "AccountChange"')) {
                    discussionPublications.push({ accountId, discussionId });
                }
                if (typeof accountId === 'string' && query.sql.includes('"tokenEpoch"')
                    && /FROM\s+(?:"[^"]+"\.)?"Account"\s/.test(query.sql)) {
                    discussionViewerReads.push(accountId);
                }
            });
            initDbPostgres();
        }
        else throw new Error("This DB-contract lane requires postgres or mysql; SQLite has its own integration suite");
        await db.$connect();
        connected = true;
    });

    afterAll(async () => {
        if (connected) await shutdownDbClient();
        sql?.restore();
        vi.unstubAllEnvs();
    });

    it.skipIf(process.env.HAPPIER_DB_PROVIDER !== 'postgres')('creates atomically while a peer advances the Account cursor before every publication attempt', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const app: Fastify = createAuthenticatedTestApp();
        registerDiscussionRoutes(app);
        await app.ready();
        const request: DiscussionCreateRequestV1 = {
            creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Busy Account' } },
            firstMessage: { localId: randomUUID(), content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'First question' }] } }, mentionedAccountIds: [] },
        };
        const transaction = db.$transaction;
        let peerWrites = 0;
        // Interleave only at the genuine lazy SQL boundary. The peer commits
        // the same non-key Account update as another Session's cursor publisher;
        // all Discussion admission, identity, insertion and publication stay real.
        db.$transaction = new Proxy(transaction, { apply(target, receiver, args: unknown[]) {
            const callback = args[0];
            if (typeof callback !== 'function') return Reflect.apply(target, receiver, args);
            let advanced = false;
            return Reflect.apply(target, receiver, [async (tx: Tx) => callback(new Proxy(tx, {
                get(inner, property, innerReceiver) {
                    if (property !== '$queryRawUnsafe') return Reflect.get(inner, property, innerReceiver);
                    return (query: string, ...values: unknown[]) => {
                        const pending = inner.$queryRawUnsafe(query, ...values);
                        if (!query.includes('FROM "Account"') || !query.includes('FOR NO KEY UPDATE')) return pending;
                        return observeLazyPrismaQuery(pending, () => ({ started() {}, settled() {} }), async () => {
                            if (advanced) return;
                            advanced = true;
                            await db.account.update({ where: { id: owner.id }, data: { seq: { increment: 1 } } });
                            peerWrites++;
                        });
                    };
                },
            })), ...args.slice(1)]);
        } });
        try {
            const response = await app.inject({ method: 'POST', url: DISCUSSION_HTTP_PATHS_V1.collection,
                headers: { 'x-test-user-id': owner.id }, payload: request });
            expect(peerWrites).toBeGreaterThan(0);
            expect(response.statusCode, response.body).toBe(200);
            const created = DiscussionCreateResponseV1Schema.parse(response.json());
            expect(created).toMatchObject({ discussion: { messageSeq: 1 }, firstMessage: { seq: 1, localId: request.firstMessage.localId } });
            expect(await db.discussion.count({ where: { createdByAccountId: owner.id } })).toBe(1);
            expect(await db.discussionMessage.count({ where: { discussionId: created.discussion.id } })).toBe(1);
            expect(await db.accountChange.findUniqueOrThrow({ where: { accountId_kind_entityId: {
                accountId: owner.id, kind: 'discussion', entityId: created.discussion.id,
            } } })).toMatchObject({ cursor: peerWrites + 1 });
            expect((await db.account.findUniqueOrThrow({ where: { id: owner.id } })).seq).toBe(peerWrites + 1);
        } finally {
            db.$transaction = transaction;
            await app.close();
            await db.account.delete({ where: { id: owner.id } });
        }
    });

    it.each([false, true])('reconciles concurrent creation identity without duplicating the first message (changed intent: %s)', async changed => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const request: DiscussionCreateRequestV1 = {
            creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'One identity' } },
            firstMessage: { localId: randomUUID(), content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Original question' }] } }, mentionedAccountIds: [] },
        };
        try {
            const requests = [request, changed ? { ...request,
                titleContent: { t: 'plain' as const, v: { v: 1 as const, title: 'Changed question' } } } : request];
            const results = await Promise.all(requests.map(request => createDiscussion({ authentication, actorAccountId: owner.id, request })));
            const accepted = results.filter(result => result.ok);
            expect(accepted).toHaveLength(changed ? 1 : 2);
            if (changed) expect(results.find(result => !result.ok)).toEqual({ ok: false, error: 'discussion_idempotency_conflict' });
            else expect(results[0]).toEqual(results[1]);
            expect(await db.discussion.count({ where: { createdByAccountId: owner.id } })).toBe(1);
            expect(await db.discussionMessage.count({ where: { discussion: { createdByAccountId: owner.id } } })).toBe(1);
            const cursor = (await db.account.findUniqueOrThrow({ where: { id: owner.id } })).seq;
            const winner = accepted[0];
            if (!winner.ok) throw new Error('Expected a committed Discussion');
            const winningRequest = requests[results.findIndex(result => result.ok)];
            expect(await createDiscussion({ authentication, actorAccountId: owner.id, request: winningRequest })).toEqual(winner);
            expect((await db.account.findUniqueOrThrow({ where: { id: owner.id } })).seq).toBe(cursor);
        } finally { await db.account.delete({ where: { id: owner.id } }); }
    });

    it.skipIf(process.env.HAPPIER_DB_PROVIDER !== 'postgres')('admits each configurer and runtime once per initial invitation, projects authors once, and publishes once per reader', async () => {
        if (!sql) throw new Error('Expected the PostgreSQL statement observer');
        const [owner, reader] = await Promise.all([0, 1].map(() => db.account.create({ data: {
            publicKey: randomUUID(), encryptionMode: 'plain',
        } })));
        const readerIds = [owner.id, reader.id].sort();
        const sessionIds = Array.from({ length: 20 }, () => randomUUID());
        const app = createAuthenticatedTestApp();
        registerDiscussionRoutes(app);
        try {
            await makeShareEligibleForTest(owner.id, [reader.id]);
            await db.session.createMany({ data: sessionIds.map(id => ({
                id, accountId: reader.id, tag: id, encryptionMode: 'plain', metadata: '{}', currentStorageState: 'hosted',
            })) });
            await db.sessionGrant.createMany({ data: sessionIds.map(sessionId => ({
                principalKind: 'account', sessionId, createdByAccountId: reader.id, accountId: owner.id, accessLevel: 'edit',
            })) });
            const costs = [];
            for (const count of [2, 20]) {
                const selected = sessionIds.slice(0, count);
                const request: DiscussionCreateRequestV1 = {
                    creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Initial Session invitations' } },
                    participants: [{ kind: 'account', accountId: reader.id }, ...selected.map(sessionId => ({ kind: 'session' as const, sessionId }))],
                    firstMessage: { localId: randomUUID(), content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Question' }] } }, mentionedAccountIds: [] },
                };
                discussionPublications.length = 0;
                discussionViewerReads.length = 0;
                const measured = await sql.measure(() => app.inject({ method: 'POST', url: DISCUSSION_HTTP_PATHS_V1.collection,
                    headers: { 'x-test-user-id': owner.id }, payload: request }));
                expect(measured.result.statusCode, measured.result.body).toBe(200);
                const created = DiscussionCreateResponseV1Schema.parse(measured.result.json());
                expect(created).toMatchObject({ discussion: { messageSeq: 1 }, firstMessage: { seq: 1, localId: request.firstMessage.localId } });
                const discussionId = created.discussion.id;
                const edges = await db.sessionFollowEdge.findMany({ where: { sourceDiscussionId: created.discussion.id },
                    select: { destinationSessionId: true, deliveredTranscriptSeq: true }, orderBy: { destinationSessionId: 'asc' } });
                expect(edges).toEqual([...selected].sort().map(destinationSessionId => ({ destinationSessionId, deliveredTranscriptSeq: 0 })));
                const published = await db.accountChange.findMany({ where: { kind: 'discussion', entityId: discussionId },
                    select: { accountId: true, cursor: true, hint: true }, orderBy: { accountId: 'asc' } });
                const current = await db.account.findMany({ where: { id: { in: readerIds } },
                    select: { id: true, seq: true }, orderBy: { id: 'asc' } });
                expect(published).toEqual(current.map(({ id, seq }) => ({ accountId: id, cursor: seq, hint: DISCUSSION_CHANGE_HINT_V1 })));
                // Both the roster and final Discussion projection read known authors. Only
                // the final projection is consumed by create, while per-Session writes remain.
                const authorReads = measured.statements.filter(({ sql: statement }) =>
                    /FROM\s+(?:"[^"]+"\.)?"DiscussionMessage"[\s\S]*GROUP BY[^]*"authorAccountId"/i.test(statement)).length;
                const publicationRecipients = discussionPublications.filter(publication => publication.discussionId === discussionId)
                    .map(({ accountId }) => accountId).sort();
                expect([...new Set(publicationRecipients)]).toEqual(readerIds);
                const configurerReads = discussionViewerReads.filter(accountId => accountId === owner.id).length;
                const runtimeReads = discussionViewerReads.filter(accountId => accountId === reader.id).length;
                costs.push({ invitations: count, statements: measured.statements.length, configurerReads, runtimeReads,
                    authorReads, publications: publicationRecipients.length });
            }
            console.info('DISCUSSION_CREATION_PUBLICATION_SQL_COST', JSON.stringify(costs));
            expect(costs.map(({ authorReads }) => authorReads)).toEqual([1, 1]);
            expect(costs.map(({ publications }) => publications)).toEqual([2, 2]);
            expect(costs.map(({ runtimeReads }) => runtimeReads)).toEqual([2, 20]);
            expect(costs[1].configurerReads - costs[0].configurerReads).toBe(18);
        } finally {
            await app.close();
            await db.session.deleteMany({ where: { id: { in: sessionIds } } });
            await db.account.deleteMany({ where: { id: { in: readerIds } } });
        }
    });

    it('rolls back earlier Session invitations when a later destination refuses disclosure', async () => {
        const [owner, outsider] = await Promise.all([0, 1].map(() => db.account.create({ data: {
            publicKey: randomUUID(), encryptionMode: 'plain',
        } })));
        const app = createAuthenticatedTestApp();
        registerDiscussionRoutes(app);
        try {
            const sessions = await Promise.all([owner.id, outsider.id].map(accountId => db.session.create({ data: {
                accountId, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}', currentStorageState: 'hosted',
            } })));
            await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: sessions[1].id,
                createdByAccountId: outsider.id, accountId: owner.id, accessLevel: 'edit' } });
            const request: DiscussionCreateRequestV1 = {
                creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Late refusal' } },
                participants: sessions.map(({ id }) => ({ kind: 'session', sessionId: id })),
                firstMessage: { localId: randomUUID(), content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Question' }] } }, mentionedAccountIds: [] },
            };
            const response = await app.inject({ method: 'POST', url: DISCUSSION_HTTP_PATHS_V1.collection,
                headers: { 'x-test-user-id': owner.id }, payload: request });
            expect(response.statusCode, response.body).toBe(403);
            expect(response.json()).toEqual({ error: 'discussion_access_forbidden' });
            expect(await db.discussion.count({ where: { ownerAccountId: owner.id } })).toBe(0);
            expect(await db.discussionParticipant.count({ where: { sessionId: { in: sessions.map(({ id }) => id) } } })).toBe(0);
            expect(await db.sessionFollowEdge.count({ where: { destinationSessionId: { in: sessions.map(({ id }) => id) } } })).toBe(0);
            expect(await db.accountChange.count({ where: { accountId: { in: [owner.id, outsider.id] } } })).toBe(0);
        } finally {
            await app.close();
            await db.session.deleteMany({ where: { accountId: { in: [owner.id, outsider.id] } } });
            await db.account.deleteMany({ where: { id: { in: [owner.id, outsider.id] } } });
        }
    });

    it.each([false, true])('commits atomic first-message addressing through HTTP and Follow (addressed: %s)', async addressed => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const sessions = await Promise.all([0, 1, 2].map(() => db.session.create({ data: {
            accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
        } })));
        const [selected, unaddressed, uninvited] = sessions;
        const app: Fastify = createAuthenticatedTestApp();
        registerDiscussionRoutes(app);
        await app.ready();
        const content = { v: 1 as const, parts: [...(addressed ? [{ t: 'mention' as const,
            participant: { kind: 'session' as const, sessionId: selected.id } }] : []), { t: 'text' as const, text: 'Initial question' }] };
        const request = buildDiscussionMutationRequestBodyV1({ kind: 'create', creationLocalId: randomUUID(),
            titleContent: { t: 'plain', v: { v: 1, title: 'Atomic first addressing' } },
            participants: [{ kind: 'session', sessionId: selected.id }, { kind: 'session', sessionId: unaddressed.id }],
            firstMessage: { localId: randomUUID(), content: { t: 'plain', v: content }, authoredContent: content,
                mentionedAccountIds: [], mentionedSessionIds: addressed ? [selected.id] : [] } });
        const send = (payload: DiscussionCreateRequestV1) => app.inject({ method: 'POST', url: DISCUSSION_HTTP_PATHS_V1.collection,
            headers: { 'x-test-user-id': owner.id }, payload });
        try {
            const response = await send(request);
            expect(response.statusCode, response.body).toBe(200);
            const created = DiscussionCreateResponseV1Schema.parse(response.json());
            expect(created).toMatchObject({ discussion: { messageSeq: 1 }, firstMessage: { seq: 1,
                addressingV1: { throughSeq: 1, participantSessionIds: addressed ? [selected.id] : [] } } });
            const observe = (destinationSessionId: string) => inTx(tx => observePendingSessionFollowForDestinationInTx(tx, {
                principal: { kind: 'destination_runtime', destinationRuntimeAccountId: owner.id, authentication }, destinationSessionId,
            }));
            const observations = (await observe(selected.id)).observations;
            expect(observations).toEqual(addressed ? [expect.objectContaining({ addressing: { discussionId: created.discussion.id,
                messageId: created.firstMessage.id, throughSeq: 1, participantSessionId: selected.id } })] : []);
            expect((await observe(unaddressed.id)).observations).toEqual([]);
            const cursor = (await db.account.findUniqueOrThrow({ where: { id: owner.id } })).seq;
            const replay = await send(request);
            expect(replay.statusCode, replay.body).toBe(200);
            expect(DiscussionCreateResponseV1Schema.parse(replay.json())).toEqual(created);
            expect((await db.account.findUniqueOrThrow({ where: { id: owner.id } })).seq).toBe(cursor);
            expect((await observe(selected.id)).observations).toEqual(observations);
            if (addressed) {
                const addressing = { discussionId: created.discussion.id, messageId: created.firstMessage.id, throughSeq: 1,
                    participantSessionId: selected.id };
                const localId = deriveDiscussionFollowInputLocalIdV1(addressing);
                await inTx(async tx => {
                    const progress = await createSessionInputReplyProgressInTx(tx, { accountId: owner.id, reply: { mode: 'return', discussion: addressing } });
                    if (!progress) throw new Error('Initial original reply custody unavailable');
                    await tx.sessionPendingMessage.create({ data: { sessionId: selected.id, localId, position: 1,
                        content: { t: 'plain', v: {} }, requestedAction: DEFAULT_PENDING_REQUESTED_ACTION_V1, replyProgress: progress,
                        inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine', discussionAddressing: addressing,
                            admittedTarget: { homeId: 'home', accountId: owner.id, sessionId: selected.id, machineId: 'machine', installationId: 'installation' } } } });
                    await acknowledgeDiscussionFollowInputInTx(tx, { addressing, localInputId: localId });
                });
                expect((await observe(selected.id)).observations).toEqual([]);
                expect((await send(request)).statusCode).toBe(200);
                expect((await observe(selected.id)).observations).toEqual([]);
                expect(await db.sessionFollowEdge.findFirst({ where: { sourceDiscussionId: created.discussion.id,
                    destinationSessionId: selected.id } })).toMatchObject({ deliveredTranscriptSeq: 1 });
            }
            for (const sessionId of [uninvited.id, randomUUID()]) {
                const invalidContent = { v: 1 as const, parts: [{ t: 'mention' as const, participant: { kind: 'session' as const, sessionId } }] };
                const invalid = buildDiscussionMutationRequestBodyV1({ kind: 'create', titleContent: request.titleContent,
                    participants: request.participants, creationLocalId: randomUUID(),
                    firstMessage: { localId: randomUUID(), content: { t: 'plain', v: invalidContent }, authoredContent: invalidContent,
                        mentionedAccountIds: [], mentionedSessionIds: [sessionId] } });
                const rejected = await send(invalid);
                expect(rejected.statusCode, rejected.body).toBe(400);
                expect(rejected.json()).toEqual({ error: 'discussion_invalid_mention' });
                expect((await db.account.findUniqueOrThrow({ where: { id: owner.id } })).seq).toBe(cursor);
            }
            expect(await db.discussion.count({ where: { ownerAccountId: owner.id } })).toBe(1);
            expect(await db.discussionMessage.count({ where: { discussion: { ownerAccountId: owner.id } } })).toBe(1);
            expect(await db.discussionParticipant.count({ where: { discussion: { ownerAccountId: owner.id } } })).toBe(2);
            expect(await db.sessionFollowEdge.count({ where: { sourceDiscussionId: created.discussion.id } })).toBe(2);
            expect(await db.discussionKeyEnvelope.count({ where: { discussion: { ownerAccountId: owner.id } } })).toBe(0);
            expect(await db.discussionReadState.count({ where: { discussion: { ownerAccountId: owner.id } } })).toBe(1);
        } finally {
            await app.close();
            await db.session.deleteMany({ where: { accountId: owner.id } });
            await db.account.delete({ where: { id: owner.id } });
        }
    });

    it.each(['session', 'message'] as const)('invites through HTTP after the source %s is deleted, but never bypasses a live private source', async deleted => {
        const [owner, reader, outsider] = await Promise.all([0, 1, 2].map(() => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } })));
        await makeShareEligibleForTest(owner.id, [reader.id, outsider.id]);
        const source = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const answer = await db.sessionMessage.create({ data: { sessionId: source.id, seq: 1, messageRole: 'agent', content: { t: 'plain', v: { text: 'Private source answer' } } } });
        const reviewer = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const sourceShare = await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: source.id, createdByAccountId: owner.id, accountId: reader.id, accessLevel: 'view' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: reviewer.id, createdByAccountId: owner.id, accountId: reader.id, accessLevel: 'view' } });
        const content = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Private source answer' }] };
        const request = buildDiscussionMutationRequestBodyV1({ kind: 'create', creationLocalId: randomUUID(),
            anchor: { kind: 'session', sessionId: source.id, messageId: answer.id },
            titleContent: { t: 'plain', v: { v: 1, title: 'Retained source' } }, participants: [{ kind: 'account', accountId: reader.id }],
            firstMessage: { localId: randomUUID(), content: { t: 'plain', v: content }, authoredContent: content, mentionedAccountIds: [] } });
        const app: Fastify = createAuthenticatedTestApp();
        registerDiscussionRoutes(app);
        await app.ready();
        try {
            const created = await createDiscussion({ authentication, actorAccountId: owner.id, request });
            if (!created.ok) throw new Error(created.error);
            const discussionId = created.value.discussion.id;
            const invite = (participant: { kind: 'session'; sessionId: string } | { kind: 'account'; accountId: string }) => app.inject({ method: 'POST',
                url: DISCUSSION_HTTP_PATHS_V1.invite.replace(':discussionId', discussionId), headers: { 'x-test-user-id': owner.id }, payload: { participant } });
            const target = { kind: 'session' as const, sessionId: reviewer.id };
            const person = { kind: 'account' as const, accountId: outsider.id };
            await db.sessionGrant.delete({ where: { principalKind: 'account', id: sourceShare.id } });
            for (const participant of [target, person]) {
                const denied = await invite(participant);
                expect(denied.statusCode, denied.body).toBe(403);
                expect(denied.json()).toEqual({ error: 'discussion_access_forbidden' });
            }
            expect(await db.discussionParticipant.count({ where: { discussionId } })).toBe(0);
            expect(await db.sessionFollowEdge.count({ where: { sourceDiscussionId: discussionId } })).toBe(0);
            if (deleted === 'session') expect(await deleteOwnedSession({ sessionId: source.id, ownerAccountId: owner.id, reason: 'user_request' })).toEqual({ ok: true });
            else await db.sessionMessage.delete({ where: { id: answer.id } });
            const accepted = await invite(target);
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect(DiscussionInviteResponseV1Schema.parse(accepted.json())).toMatchObject({ changed: true, discussionId,
                ownerAccountId: owner.id, grants: [{ principal: { kind: 'account', accountId: reader.id }, accessLevel: 'edit' }] });
            expect(accepted.body).not.toContain('Private source answer');
            expect((await invite(target)).json()).toMatchObject({ changed: false });
            expect((await invite(person)).statusCode).toBe(200);
            expect(await db.discussionParticipant.count({ where: { discussionId, sessionId: reviewer.id } })).toBe(1);
            expect(await db.sessionFollowEdge.findFirst({ where: { sourceDiscussionId: discussionId, destinationSessionId: reviewer.id } }))
                .toMatchObject({ sourceSessionId: null, deliveredTranscriptSeq: 1 });
            expect(await db.sessionGrant.count({ where: { principalKind: 'account', sessionId: source.id } })).toBe(0);
            expect(await db.discussionMessage.count({ where: { discussionId } })).toBe(1);
            expect((await db.discussion.findUniqueOrThrow({ where: { id: discussionId } })).messageSeq).toBe(1);
        } finally {
            await app.close();
            await db.session.deleteMany({ where: { accountId: owner.id } });
            await db.account.deleteMany({ where: { id: { in: [owner.id, reader.id, outsider.id] } } });
        }
    });

    it("allocates concurrent sequences, retains erased authors and survives source deletion", async () => {
        const owner = await db.account.create({
            data: { publicKey: `discussion-contract-owner-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const author = await db.account.create({
            data: { publicKey: `discussion-contract-author-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        await makeShareEligibleForTest(owner.id, author.id);
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `discussion-contract-${randomUUID()}`,
                encryptionMode: "plain",
                metadata: "{}",
            },
            select: { id: true },
        });
        await db.sessionGrant.create({
            data: { principalKind: 'account',
                sessionId: session.id,
                createdByAccountId: owner.id,
                accountId: author.id,
                accessLevel: "edit",
            },
        });

        try {
            const createRequest = {
                creationLocalId: `create-${randomUUID()}`,
                anchor: { kind: 'session', sessionId: session.id },
                participants: [{ kind: 'account', accountId: author.id }],
                titleContent: { t: "plain", v: { v: 1, title: "Provider contract" } },
                firstMessage: {
                    localId: `message-${randomUUID()}`,
                    content: { t: "plain", v: { v: 1, parts: [{ t: "text", text: "First" }] } },
                    mentionedAccountIds: [author.id],
                },
            } satisfies DiscussionCreateRequestV1;
            const created = await createDiscussion({
                authentication,
                actorAccountId: owner.id,
                request: createRequest,
            });
            expect(created.ok).toBe(true);
            if (!created.ok) return;

            const posts = await Promise.all(["second", "third"].map(async (text) => postDiscussionMessage({
                authentication,
                actorAccountId: author.id,
                discussionId: created.value.discussion.id,
                request: {
                    localId: `${text}-${randomUUID()}`,
                    content: { t: "plain", v: { v: 1, parts: [{ t: "text", text }] } },
                    mentionedAccountIds: [],
                },
            })));
            expect(posts.every((post) => post.ok)).toBe(true);
            expect((await db.discussionMessage.findMany({
                where: { discussionId: created.value.discussion.id },
                orderBy: { seq: "asc" },
                select: { seq: true },
            })).map((row) => row.seq)).toEqual([1, 2, 3]);
            expect(await db.discussionMessageMention.count({
                where: {
                    accountId: author.id,
                    message: { discussionId: created.value.discussion.id },
                },
            })).toBe(1);

            await db.sessionGrant.deleteMany({ where: { principalKind: 'account', sessionId: session.id, accountId: author.id } });
            await db.account.delete({ where: { id: author.id } });
            expect(await db.discussionMessage.count({
                where: { discussionId: created.value.discussion.id, authorAccountId: null },
            })).toBe(2);
            expect(await db.discussionMessageMention.count({
                where: { message: { discussionId: created.value.discussion.id } },
            })).toBe(0);
            await db.session.delete({ where: { id: session.id } });
            expect(await db.discussion.count({ where: { id: created.value.discussion.id } })).toBe(1);
            expect(await db.discussionMessage.count({
                where: { discussionId: created.value.discussion.id },
            })).toBe(3);
        } finally {
            await db.session.deleteMany({ where: { id: session.id } });
            await db.account.deleteMany({ where: { id: { in: [owner.id, author.id] } } });
        }
    });
});
