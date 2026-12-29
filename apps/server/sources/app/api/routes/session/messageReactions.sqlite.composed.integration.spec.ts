import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { ChangesResponseSchema, CurrentCursorResponseSchema, readSessionRetainedTranscriptRevisionTargetV1, readSessionUpdatedMessageChangeHintV1 } from '@happier-dev/protocol/changes';
import { DISCUSSION_MESSAGE_REACTIONS_ACCEPT_V1 } from '@happier-dev/protocol/discussions/api';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import { MessageReactionMutationResponseV1Schema, type MessageReactionV1, type ReactionTargetKindV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import { buildSessionReactionWakeMessageV1, readSessionReactionWakeMetaV1 } from '@happier-dev/protocol/sessions/messages/sessionReactionWakeV1';
import { SessionReadBatchResponseV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';

import { changesRoutes } from '@/app/api/routes/changes/changesRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerDiscussionRoutes } from '@/app/api/routes/discussions/registerDiscussionRoutes';
import { createDiscussion } from '@/app/discussions/mutations';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { discardPendingMessage, materializeNextPendingMessage, resolveAcceptedPendingDelivery } from '@/app/session/pending/pendingMessageService';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { decodeBase64, decrypt, encodeBase64, encrypt } from '../../../../../../cli/src/api/encryption';
import { registerSessionMessageRoutes } from './registerSessionMessageRoutes';
import { sessionPendingRoutes } from './pendingRoutes';
import { readSessionMessagePages } from './readSessionMessagePages';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { portableQueryMaxChunkSize } from '@/storage/portableQueryChunks';
import { registerSessionReadBatchRoute } from './registerSessionReadBatchRoute';
import { SESSION_BATCH_MESSAGE_ROLES } from './sessionMessagePageProjection';

const authentication = createPresentUserSessionAccessAuthentication();
const thumbsUp = { kind: 'unicode', emoji: '👍' } as const;
const thumbsDown = { kind: 'unicode', emoji: '👎' } as const;
const celebrate = { kind: 'unicode', emoji: '🎉' } as const;
const seal = (key: Uint8Array, value: unknown) => ({ t: 'encrypted' as const, c: encodeBase64(encrypt(key, 'dataKey', value)) });
function addReaction(targetKind: ReactionTargetKindV1, targetId: string, actorId: string, reaction: MessageReactionV1, key: Uint8Array | null = null) {
    return {
        operation: 'add' as const,
        equalityToken: deriveMessageReactionEqualityTokenV1({ targetKind, targetId, actorId }, reaction, key),
        encryptedPayload: key ? seal(key, reaction) : { t: 'plain' as const, v: reaction },
    };
}

const accountHeaders = (accountId: string) => ({ 'x-test-user-id': accountId });

describe('Message reactions through Discussion and Session HTTP owners', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-message-reactions-',
            env: {
                HAPPIER_FEATURE_SESSIONS__ENABLED: '1',
                HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1',
                HAPPIER_FEATURE_SESSIONS_REACTIONS__ENABLED: '1',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_SERVER_IDENTITY_ID: 'srv_01234567890123456789012345678901',
            },
        });
    }, 120_000);

    afterAll(async () => { await harness?.close(); });

    it('projects idempotent Discussion facts attributed to the authenticated actor', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const reactor = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        await makeShareEligibleForTest(owner.id, [reactor.id, outsider.id]);
        const created = await createDiscussion({ authentication, actorAccountId: owner.id, request: {
            creationLocalId: crypto.randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Reactions' } },
            participants: [{ kind: 'account', accountId: reactor.id }],
            firstMessage: { localId: crypto.randomUUID(), content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Review' }] } },
                mentionedAccountIds: [] },
        } });
        if (!created.ok || !created.value.firstMessage) throw new Error('Expected the committed Discussion fixture');
        const { discussion, firstMessage } = created.value;
        const messagesUrl = `/v1/discussions/${discussion.id}/messages`;
        const reactionUrl = `${messagesUrl}/${firstMessage.id}/reactions`;
        await withAuthenticatedTestApp(registerDiscussionRoutes, async app => {
            const page = (accountId: string, includeReactions = true) => app.inject({
                url: messagesUrl,
                headers: { ...accountHeaders(accountId), ...(includeReactions ? { accept: DISCUSSION_MESSAGE_REACTIONS_ACCEPT_V1 } : {}) },
            });
            const add = addReaction('discussion_message', firstMessage.id, reactor.id, thumbsUp);
            const { equalityToken } = add;
            const react = (accountId: string, payload: Record<string, unknown> = add) => app.inject({
                method: 'PUT', url: reactionUrl, headers: accountHeaders(accountId), payload,
            });
            const baseline = await page(reactor.id);
            expect(baseline.statusCode, baseline.body).toBe(200);
            expect(baseline.json().messages.map((message: { id: string }) => message.id)).toEqual([firstMessage.id]);

            const response = await react(reactor.id);
            expect(response.statusCode, response.body).toBe(200);
            const fact = { targetKind: 'discussion_message', targetId: firstMessage.id, actorId: reactor.id,
                equalityToken, encryptedPayload: add.encryptedPayload };
            expect(response.json()).toStrictEqual({ facts: [fact] });
            const changes = () => db.accountChange.findMany({ where: { entityId: discussion.id }, orderBy: { accountId: 'asc' } });
            const afterFirst = await changes();
            expect(afterFirst.find(change => change.accountId === owner.id)?.hint).toMatchObject({ messageChanges: { latestSeq: firstMessage.seq } });
            expect((await react(reactor.id)).json()).toStrictEqual({ facts: [fact] });
            expect(await changes()).toStrictEqual(afterFirst);
            expect((await react(reactor.id, { ...add, actorId: owner.id })).statusCode).toBe(400);
            expect((await react(outsider.id)).statusCode).toBe(404);
            expect((await page(owner.id)).json().messages[0].reactions).toStrictEqual([fact]);
            expect((await page(owner.id, false)).json().messages[0]).not.toHaveProperty('reactions');
            expect((await react(reactor.id, { operation: 'remove', equalityToken })).json()).toStrictEqual({ facts: [] });
            expect((await react(reactor.id, { operation: 'remove', equalityToken })).json()).toStrictEqual({ facts: [] });
            expect((await page(owner.id)).json().messages[0].reactions ?? []).toStrictEqual([]);
        });
    });

    it('admits a read-only Session collaborator and never publishes reactions above the transcript ceiling', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const reactor = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        await makeShareEligibleForTest(owner.id, [reactor.id, outsider.id]);
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain', seq: 2,
            currentStorageState: 'snapshot_complete', acceptedThroughServerSeq: 2,
            materializationPublicationId: 'published-reaction-target', materializedThroughSourceAt: BigInt(Date.now()),
            publishedThroughServerSeq: 1,
        } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id, createdByAccountId: owner.id,
            accountId: reactor.id, accessLevel: 'view' } });
        const [visible, hidden] = await Promise.all([1, 2].map(seq => db.sessionMessage.create({ data: {
            sessionId: session.id, seq, messageRole: 'agent', content: { t: 'plain', v: { text: `message ${seq}` } },
        } })));
        const messagesUrl = `/v1/sessions/${session.id}/messages`;
        await withAuthenticatedTestApp(app => {
            registerSessionMessageRoutes(app);
            sessionPendingRoutes(app);
        }, async app => {
            const page = (accountId: string) => app.inject({ url: messagesUrl, headers: accountHeaders(accountId) });
            const react = (accountId: string, messageId: string) => app.inject({
                method: 'PUT', url: `${messagesUrl}/${messageId}/reactions`, headers: accountHeaders(accountId),
                payload: addReaction('session_message', messageId, accountId, thumbsUp),
            });
            const baseline = await page(reactor.id);
            expect(baseline.statusCode, baseline.body).toBe(200);
            expect(baseline.json().messages.map((message: { id: string }) => message.id)).toStrictEqual([visible!.id]);

            const result = await react(reactor.id, visible!.id);
            expect(result.statusCode, result.body).toBe(200);
            const add = addReaction('session_message', visible!.id, reactor.id, thumbsUp);
            expect(result.json()).toStrictEqual({ facts: [{ actorId: reactor.id, targetKind: 'session_message',
                targetId: visible!.id, equalityToken: add.equalityToken, encryptedPayload: add.encryptedPayload }], wakeStatus: 'fact_only' });
            const change = () => db.accountChange.findFirst({ where: { accountId: reactor.id, kind: 'session', entityId: session.id } });
            const afterFirst = await change();
            expect(afterFirst?.hint).toMatchObject({ updatedMessageId: visible!.id, updatedMessageSeq: 1 });
            expect((await react(reactor.id, visible!.id)).json()).toStrictEqual(result.json());
            expect((await react(reactor.id, hidden!.id)).statusCode).toBe(404);
            expect((await react(outsider.id, visible!.id)).statusCode).toBe(404);
            expect(await change()).toStrictEqual(afterFirst);
            expect((await page(reactor.id)).json().messages).toMatchObject([{ id: visible!.id, reactions: result.json().facts }]);
            // The batched first page (Session open's initial transcript) carries the same facts as the scalar page.
            const batched = await readSessionMessagePages({ userId: reactor.id, sessionIds: [session.id], authentication, scope: 'main' });
            const batchedPage = batched.get(session.id);
            expect(batchedPage?.status === 'fulfilled' && batchedPage.value.status === 200 ? batchedPage.value.body.messages : null)
                .toMatchObject([{ id: visible!.id, reactions: result.json().facts }]);
            // A list preview (latest message only) carries no reactions and reads none.
            let previewReactionReads = 0;
            const stop = observeSqliteRequests({ before: (request: { model?: string; action: string }) => {
                if (request.model === 'MessageReaction') previewReactionReads += 1;
            } });
            try {
                await readSessionMessagePages({ userId: reactor.id, sessionIds: [session.id], authentication, latestMessageOnly: true });
            } finally { stop(); }
            expect(previewReactionReads).toBe(0);
            expect(await db.sessionPendingMessage.count({ where: { sessionId: session.id } })).toBe(0);

            const ownerReaction = addReaction('session_message', visible!.id, owner.id, thumbsUp);
            const ownerReactionUrl = `${messagesUrl}/${visible!.id}/reactions`;
            const ownerReact = (payload: Record<string, unknown>) => app.inject({
                method: 'PUT', url: ownerReactionUrl, headers: accountHeaders(owner.id), payload,
            });
            // Plain clients may still send the older wake envelope without an Undo target.
            const added = await ownerReact({ ...ownerReaction,
                wake: { t: 'plain', v: buildSessionReactionWakeMessageV1({ emoji: thumbsUp.emoji }) } });
            expect(added.statusCode, added.body).toBe(200);
            expect(added.json().wakeStatus).toBe('queued');
            const queued = await db.sessionPendingMessage.findMany({ where: { sessionId: session.id, status: 'queued' } });
            expect(queued).toHaveLength(1);
            const content = queued[0]?.content;
            const body = content?.t === 'plain' ? content.v : null;
            const target = readSessionReactionWakeMetaV1(body && typeof body === 'object' && 'meta' in body ? body.meta : null)?.target;
            expect(target).toEqual({ messageId: visible!.id, equalityToken: ownerReaction.equalityToken, createdAt: visible!.createdAt.getTime(), seq: visible!.seq });
            const removed = await ownerReact({ operation: 'remove', equalityToken: target?.equalityToken });
            expect(removed.statusCode, removed.body).toBe(200);
            expect(removed.json()).toStrictEqual({ facts: result.json().facts, wakeStatus: 'removed' });
            expect(await db.sessionPendingMessage.count({ where: { sessionId: session.id, status: 'queued' } })).toBe(0);

            const pendingUrl = `/v2/sessions/${session.id}/pending`;
            const wake = buildSessionReactionWakeMessageV1({ emoji: thumbsUp.emoji, quote: 'An earlier message' });
            const ordinary = await app.inject({
                method: 'POST', url: pendingUrl, headers: accountHeaders(owner.id), payload: {
                    localId: 'ordinary-with-reaction-meta', messageRole: 'user',
                    content: { t: 'plain', v: {
                        role: 'user', content: { type: 'text', text: 'Keep my note' },
                        meta: { sessionReactionV1: wake.meta.sessionReactionV1 },
                    } },
                },
            });
            expect(ordinary.statusCode, ordinary.body).toBe(200);
            expect((await ownerReact({ ...ownerReaction, wake: { t: 'plain', v: wake } })).json().wakeStatus).toBe('queued');

            const pending = await app.inject({ url: pendingUrl, headers: accountHeaders(owner.id) });
            expect(pending.statusCode, pending.body).toBe(200);
            const rows = pending.json().pending;
            expect(rows).toHaveLength(2);
            const ordinaryRow = rows.find((row: { localId: string }) => row.localId === 'ordinary-with-reaction-meta');
            expect(ordinaryRow.content.v.content.text).toBe('Keep my note');
            expect(readSessionReactionWakeMetaV1(ordinaryRow.content.v.meta)).toEqual(wake.meta.sessionReactionV1);
            expect(ordinaryRow).not.toHaveProperty('reactionWakeAdmitted');
            const wakeRow = rows.find((row: { localId: string }) => row.localId !== ordinaryRow.localId);
            expect(wakeRow.reactionWakeAdmitted).toBe(true);
            expect(wakeRow).not.toHaveProperty('inputAdmissionReceipt');
            expect(wakeRow.localId).not.toBe(queued[0]?.localId);

            const undo = async (wakeLocalId: string) => {
                const response = await ownerReact({ operation: 'remove', equalityToken: ownerReaction.equalityToken, wakeLocalId });
                expect(response.statusCode, response.body).toBe(200);
                return MessageReactionMutationResponseV1Schema.parse(response.json());
            };
            const staleUndo = await undo(queued[0]!.localId);
            expect(staleUndo.facts).toEqual(expect.arrayContaining([
                expect.objectContaining({ actorId: owner.id, equalityToken: ownerReaction.equalityToken }),
            ]));
            const refreshedPending = await app.inject({ url: pendingUrl, headers: accountHeaders(owner.id) });
            expect(refreshedPending.statusCode, refreshedPending.body).toBe(200);
            expect(refreshedPending.json().pending).toEqual(rows);

            expect(await undo(wakeRow.localId)).toEqual({ facts: result.json().facts, wakeStatus: 'removed' });
            const settledPending = await app.inject({ url: pendingUrl, headers: accountHeaders(owner.id) });
            expect(settledPending.statusCode, settledPending.body).toBe(200);
            expect(settledPending.json().pending).toEqual([ordinaryRow]);
        });
    });

    it('reads reactions once and preserves both ends of a sparse multi-chunk Session message batch', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const pageQueryChunkSize = portableQueryMaxChunkSize({ bindingsPerValue: SESSION_BATCH_MESSAGE_ROLES.length + 3 });
        const sessionIds = Array.from({ length: pageQueryChunkSize + 1 }, () => crypto.randomUUID());
        await db.session.createMany({ data: sessionIds.map(id => ({
            id, accountId: owner.id, tag: id, metadata: '{}', encryptionMode: 'plain',
        })) });
        const endpoints = [sessionIds[0]!, sessionIds.at(-1)!];
        const facts = [];
        for (const sessionId of endpoints) {
            const message = await db.sessionMessage.create({ data: {
                sessionId, seq: 1, messageRole: 'agent', content: { t: 'plain', v: { text: sessionId } },
            } });
            const { equalityToken, encryptedPayload } = addReaction('session_message', message.id, owner.id, thumbsUp);
            facts.push({ targetKind: 'session_message' as const, targetId: message.id, actorId: owner.id, equalityToken, encryptedPayload });
        }
        await db.messageReaction.createMany({ data: facts });

        await withAuthenticatedTestApp(registerSessionReadBatchRoute, async app => {
            let reactionReads = 0;
            const stop = observeSqliteRequests({ before: request => {
                if (request.model === 'MessageReaction' && request.action === 'findMany') reactionReads += 1;
            } });
            const response = await app.inject({
                method: 'POST', url: '/v2/sessions/read-batch',
                headers: { ...accountHeaders(owner.id), 'x-happier-account-stored-content-protocol': '4' },
                payload: { sessionIds, includeSnapshot: false, includeMessages: true },
            }).finally(stop);
            expect(response.statusCode, response.body).toBe(200);
            const { results } = SessionReadBatchResponseV1Schema.parse(response.json());
            expect(results.map(result => result.messages?.status)).toEqual(sessionIds.map(() => 200));
            const projectedFacts = results.flatMap(result =>
                result.messages?.status === 200 ? result.messages.body.messages.flatMap(message => message.reactions ?? []) : []);
            expect({ reactionReads, projectedFacts }).toEqual({ reactionReads: 1, projectedFacts: facts });
        });
    });

    it('claims a sealed reaction on an old message, re-adds it after claim, and removes it after provider acceptance', async () => {
        const owner = await db.account.create({ data: createSignedAccountContentBinding(), select: { id: true } });
        const setup = async () => {
            const key = new Uint8Array(randomBytes(32));
            const session = await db.session.create({ data: {
                accountId: owner.id, tag: crypto.randomUUID(), metadata: 'ciphertext', encryptionMode: 'e2ee', seq: 1,
            } });
            const message = await db.sessionMessage.create({ data: {
                sessionId: session.id, seq: 1, messageRole: 'agent', content: seal(key, { text: 'Continue?' }),
            } });
            return { key, session, message };
        };
        const first = await setup();
        const next = await setup();
        const collaborator = await db.account.create({ data: createSignedAccountContentBinding(), select: { id: true } });
        await makeShareEligibleForTest(owner.id, [collaborator.id]);
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: next.session.id, createdByAccountId: owner.id,
            accountId: collaborator.id, accessLevel: 'edit' } });
        const requestFor = (target: typeof first, reaction: MessageReactionV1) =>
            addReaction('session_message', target.message.id, owner.id, reaction, target.key);
        const enqueue = (target: typeof first, reaction: typeof thumbsUp | typeof thumbsDown | typeof celebrate, changedFrom?: string) =>
            seal(target.key, buildSessionReactionWakeMessageV1({ emoji: reaction.emoji, quote: 'Continue?', changedFrom }));
        await withAuthenticatedTestApp(app => {
            registerSessionMessageRoutes(app);
            changesRoutes(app);
        }, async app => {
            const path = (target: typeof first) => `/v1/sessions/${target.session.id}/messages`;
            const react = (target: typeof first, payload: Record<string, unknown>) => app.inject({
                method: 'PUT', url: `${path(target)}/${target.message.id}/reactions`, headers: accountHeaders(owner.id), payload,
            });
            const firstAdd = requestFor(first, thumbsUp);
            const nextAdd = requestFor(next, thumbsUp);
            expect(firstAdd.equalityToken).not.toEqual(nextAdd.equalityToken);
            expect(firstAdd.equalityToken).not.toEqual(addReaction('session_message', first.message.id, owner.id, thumbsUp).equalityToken);
            expect((await react(first, addReaction('session_message', first.message.id, owner.id, thumbsUp))).statusCode).toBe(409);
            expect((await react(first, firstAdd)).statusCode).toBe(400);

            const firstWake = enqueue(first, thumbsUp);
            const initial = await react(first, { ...firstAdd, wake: firstWake });
            expect(initial.statusCode, initial.body).toBe(200);
            expect(initial.json().wakeStatus).toBe('queued');
            const stored = () => db.sessionPendingMessage.findMany({ where: { sessionId: first.session.id, status: 'queued' } });
            const firstQueued = await stored();
            expect(firstQueued).toHaveLength(1);
            expect(firstQueued[0]).toMatchObject({ content: firstWake, authorAccountId: owner.id });
            expect((await react(first, { ...firstAdd, wake: enqueue(first, thumbsUp) })).json()).toStrictEqual(initial.json());
            expect(await stored()).toStrictEqual(firstQueued);

            const trackReader = async (accountId: string) => {
                const headers = accountHeaders(accountId);
                const checkpoint = await app.inject({ url: '/v2/cursor', headers });
                expect(checkpoint.statusCode, checkpoint.body).toBe(200);
                const { cursor } = CurrentCursorResponseSchema.parse(checkpoint.json());
                return async () => {
                    const response = await app.inject({ url: `/v2/changes?after=${cursor}`, headers });
                    expect(response.statusCode, response.body).toBe(200);
                    const change = ChangesResponseSchema.parse(response.json()).changes.find(row =>
                        row.kind === 'session' && row.entityId === next.session.id);
                    return change && (readSessionUpdatedMessageChangeHintV1(change)
                        ?? readSessionRetainedTranscriptRevisionTargetV1(change, cursor));
                };
            };
            const sameAccount = await trackReader(owner.id);
            const otherAccount = await trackReader(collaborator.id);
            const target = { messageId: next.message.id, seq: next.message.seq };
            expect((await react(next, { ...nextAdd, wake: enqueue(next, thumbsUp) })).statusCode).toBe(200);
            expect({ sameAccount: await sameAccount(), otherAccount: await otherAccount() })
                .toEqual({ sameAccount: target, otherAccount: target });
            const additive = requestFor(first, celebrate);
            expect((await react(first, { ...additive, wake: enqueue(first, celebrate) })).json().facts).toHaveLength(2);
            const replacement = requestFor(first, thumbsDown);
            const changedFrom = enqueue(first, thumbsDown, thumbsUp.emoji);
            const changed = await react(first, { ...replacement, replacesEqualityToken: firstAdd.equalityToken, wake: changedFrom });
            expect(changed.statusCode, changed.body).toBe(200);
            expect(new Set(changed.json().facts.map((fact: { equalityToken: string }) => fact.equalityToken)))
                .toStrictEqual(new Set([additive.equalityToken, replacement.equalityToken]));
            const queued = await stored();
            expect(queued).toHaveLength(2);
            expect(queued.map(row => row.localId)).not.toContain(firstQueued[0]!.localId);
            expect(queued).toContainEqual(expect.objectContaining({ authorAccountId: owner.id, content: changedFrom }));

            const exact = await app.inject({ url: `${path(first)}?messageId=${first.message.id}`, headers: accountHeaders(owner.id) });
            expect(exact.statusCode, exact.body).toBe(200);
            expect(exact.json().messages[0].reactions).toEqual(expect.arrayContaining(changed.json().facts));
            expect(exact.body).not.toContain(thumbsDown.emoji);
            expect(await db.messageReaction.findMany({ where: { targetId: next.message.id }, select: { equalityToken: true, encryptedPayload: true } }))
                .toStrictEqual([{ equalityToken: nextAdd.equalityToken, encryptedPayload: nextAdd.encryptedPayload }]);
            expect((await react(first, { operation: 'remove', equalityToken: replacement.equalityToken })).json().wakeStatus).toBe('removed');
            expect(await stored()).toHaveLength(1);

            const sessionId = next.session.id;
            const { id: machineId } = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, metadata: '{}' } });
            await db.accessKey.create({ data: { accountId: owner.id, machineId, sessionId, data: 'session-machine-binding' } });
            const presence = createSessionPublisherPresence();
            const socket = {};
            const registered = await presence.registerPublisher({ socket, binding: { accountId: owner.id, machineId, sessionId },
                completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
            if (registered.status !== 'registered') throw new Error(`Publisher registration failed: ${registered.status}`);
            const claim = () => presence.runAsCurrentPublisher({ socket, operation: publisherAuthority => materializeNextPendingMessage({
                actorUserId: owner.id, sessionId, publisherAuthority, deliveryState: 'provider',
                foregroundState: 'ready', deliveryTiming: 'after_foreground_ready',
            }) });
            const thumbRequest = { ...nextAdd, wake: enqueue(next, thumbsUp) };
            const remove = async () => {
                const response = await react(next, { operation: 'remove', equalityToken: nextAdd.equalityToken });
                expect(response.statusCode, response.body).toBe(200);
                return MessageReactionMutationResponseV1Schema.parse(response.json());
            };
            const accept = (localId: string) => presence.runAsCurrentPublisher({ socket, operation: publisherAuthority =>
                resolveAcceptedPendingDelivery({ actorUserId: owner.id, sessionId, localId, publisherAuthority }),
            });
            const original = await claim();
            if (!original?.ok || !original.didMaterialize) throw new Error(`Expected the first reaction claim: ${JSON.stringify(original)}`);
            expect(original.message).toMatchObject({ providerAction: 'send', inputAdmissionReceipt: { actorAccountId: owner.id, eventKind: 'reaction' } });
            expect({ sameAccount: await sameAccount(), otherAccount: await otherAccount() })
                .toEqual({ sameAccount: target, otherAccount: target });
            const reactionRead = await app.inject({ url: `${path(next)}?messageId=${target.messageId}`, headers: accountHeaders(owner.id) });
            expect(reactionRead.statusCode, reactionRead.body).toBe(200);
            expect(reactionRead.json().messages).toEqual([expect.objectContaining({
                id: target.messageId,
                reactions: [expect.objectContaining({ actorId: owner.id, equalityToken: nextAdd.equalityToken })],
            })]);
            const claimedContent = original.message.content;
            if (claimedContent.t !== 'encrypted') throw new Error('Expected the Session wake to remain encrypted');
            expect(decrypt(next.key, 'dataKey', decodeBase64(claimedContent.c))).toMatchObject({
                content: { type: 'text', text: expect.stringContaining('<happier_reaction emoji="👍">\n> Continue?') },
            });
            expect(await remove()).toEqual({ facts: [], wakeStatus: 'delivery_unknown' });
            const readded = await react(next, thumbRequest);
            expect(readded.statusCode, readded.body).toBe(200);
            expect(MessageReactionMutationResponseV1Schema.parse(readded.json())).toMatchObject({ wakeStatus: 'queued' });
            // Finish the in-flight provider delivery. The same reaction fact can now have a new input occurrence.
            const firstAccepted = await accept(original.message.localId);
            if (!firstAccepted?.ok || !firstAccepted.didResolve || !firstAccepted.message) {
                throw new Error(`Expected the original reaction to commit: ${JSON.stringify(firstAccepted)}`);
            }
            const rejoined = await claim();
            if (!rejoined?.ok || !rejoined.didMaterialize) throw new Error(`Expected the re-added reaction claim: ${JSON.stringify(rejoined)}`);
            expect(rejoined.message.localId).not.toBe(original.message.localId);
            const secondAccepted = await accept(rejoined.message.localId);
            if (!secondAccepted?.ok || !secondAccepted.didResolve || !secondAccepted.message) {
                throw new Error(`Expected the re-added reaction to commit: ${JSON.stringify(secondAccepted)}`);
            }
            expect(await remove()).toEqual({ facts: [], wakeStatus: 'already_delivered' });
            const readOccurrence = async (id: string) => {
                const exact = await app.inject({ url: `${path(next)}?messageId=${id}`, headers: accountHeaders(owner.id) });
                expect(exact.statusCode, exact.body).toBe(200);
                return exact.json().messages[0];
            };
            expect(await readOccurrence(secondAccepted.message.id)).toMatchObject({ reactionWithdrawn: true });
            expect(await readOccurrence(firstAccepted.message.id)).not.toHaveProperty('reactionWithdrawn');
            expect(await claim()).toMatchObject({ ok: true, didMaterialize: false });

            // The Agent refused this wake: its row is discarded, but the transcript already shows it.
            expect((await react(next, thumbRequest)).statusCode).toBe(200);
            const refused = await claim();
            if (!refused?.ok || !refused.didMaterialize) throw new Error(`Expected the refused reaction claim: ${JSON.stringify(refused)}`);
            const { localId } = refused.message;
            const { seq } = await db.session.update({ where: { id: sessionId }, data: { seq: { increment: 1 } }, select: { seq: true } });
            const shown = await db.sessionMessage.create({ data: { sessionId, seq, localId, messageRole: 'user', content: claimedContent } });
            await discardPendingMessage({ actorUserId: owner.id, sessionId, localId, authentication, reason: 'refused' });
            expect(await remove()).toEqual({ facts: [], wakeStatus: 'removed' });
            expect(await readOccurrence(shown.id)).toMatchObject({ reactionWithdrawn: true });
        });
    });
});
