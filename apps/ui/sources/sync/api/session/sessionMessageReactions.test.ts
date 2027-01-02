import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import type { MessageReactionV1, ReactionFactV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import { buildSessionReactionWakeMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionReactionWakeV1';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { captureServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';

import {
    clearSessionMessageReactions,
    mutateSessionMessageReaction,
    publishSessionMessagePageReactions,
    readSessionMessageReactions,
} from './sessionMessageReactions';

describe('sessionMessageReactions (E-R-02)', () => {
    const scope = { serverId: 'session-reaction-test-home', accountId: 'acct-1' };
    // Every case starts with a fresh sign-in; the one before it ended with its case.
    let accountLifetime: ReturnType<typeof captureServerCredentialAccountScopeLifetime>;
    beforeEach(() => { accountLifetime = captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope }); });
    afterEach(() => {
        clearSessionMessageReactions();
    });

    it('seals a plain reaction with wake payload, PUTs /v1/sessions/:sessionId/messages/:messageId/reactions, opens facts, and updates the per-message store', async () => {
        const reaction: MessageReactionV1 = { kind: 'unicode', emoji: '👍' };
        const expectedToken = deriveMessageReactionEqualityTokenV1(
            { targetKind: 'session_message', targetId: 'msg-1', actorId: 'acct-1' },
            reaction,
            null,
        );
        const settledFact: ReactionFactV1 = {
            targetKind: 'session_message',
            targetId: 'msg-1',
            actorId: 'acct-1',
            equalityToken: expectedToken,
            encryptedPayload: { t: 'plain', v: reaction },
        };
        const request = vi.fn(async (_path: string, _init?: RequestInit) =>
            new Response(JSON.stringify({ facts: [settledFact], wakeStatus: 'queued' }), { status: 200 }),
        );

        const result = await mutateSessionMessageReaction({
            sessionId: 'sess-1',
            messageId: 'msg-1',
            actorId: 'acct-1',
            accountLifetime,
            encryptionMode: 'plain',
            encryption: null,
            request,
            change: { operation: 'add', reaction },
            quote: 'Continue?',
        });

        expect(result).toEqual({
            kind: 'succeeded',
            wakeStatus: 'queued',
            value: [{ actorId: 'acct-1', equalityToken: expectedToken, reaction }],
        });
        expect(request).toHaveBeenCalledTimes(1);
        const [path, init] = request.mock.calls[0]!;
        expect(path).toBe('/v1/sessions/sess-1/messages/msg-1/reactions');
        expect(init?.method).toBe('PUT');
        expect(JSON.parse(String(init?.body))).toEqual({
            operation: 'add',
            equalityToken: expectedToken,
            encryptedPayload: { t: 'plain', v: reaction },
            wake: {
                t: 'plain',
                v: buildSessionReactionWakeMessageV1({ emoji: '👍', quote: 'Continue?',
                    target: { messageId: 'msg-1', equalityToken: expectedToken } }),
            },
        });
        expect(readSessionMessageReactions(scope, 'sess-1', 'msg-1')).toEqual([
            { actorId: 'acct-1', equalityToken: expectedToken, reaction },
        ]);
    });

    it('seals an E2EE reaction with an encrypted wake envelope and includes changedFrom on replace', async () => {
        const previousReaction: MessageReactionV1 = { kind: 'unicode', emoji: '👍' };
        const nextReaction: MessageReactionV1 = { kind: 'unicode', emoji: '👎' };
        const prevToken = deriveMessageReactionEqualityTokenV1(
            { targetKind: 'session_message', targetId: 'msg-e2ee', actorId: 'acct-1' },
            previousReaction,
            null,
        );
        const nextToken = deriveMessageReactionEqualityTokenV1(
            { targetKind: 'session_message', targetId: 'msg-e2ee', actorId: 'acct-1' },
            nextReaction,
            null,
        );
        const encryptRaw = vi.fn(async (data: unknown) => `enc:${JSON.stringify(data)}`);
        const encryption = {
            sealMessageReaction: vi.fn(async () => ({
                equalityToken: nextToken,
                encryptedPayload: { t: 'encrypted' as const, c: 'sealed-reaction-ciphertext' },
            })),
            openMessageReaction: vi.fn(async () => nextReaction),
            encryptRaw,
        };
        // Seed prior reaction so replace derives changedFrom from the store.
        await publishSessionMessagePageReactions(accountLifetime, 'sess-e2ee', [{
            id: 'msg-e2ee',
            reactions: [{
                targetKind: 'session_message',
                targetId: 'msg-e2ee',
                actorId: 'acct-1',
                equalityToken: prevToken,
                encryptedPayload: { t: 'encrypted', c: 'prev-ciphertext' },
            }],
        }], {
            ...encryption,
            openMessageReaction: async () => previousReaction,
        });

        const request = vi.fn(async (_path: string, _init?: RequestInit) =>
            new Response(JSON.stringify({
                facts: [{
                    targetKind: 'session_message',
                    targetId: 'msg-e2ee',
                    actorId: 'acct-1',
                    equalityToken: nextToken,
                    encryptedPayload: { t: 'encrypted', c: 'sealed-reaction-ciphertext' },
                }],
                wakeStatus: 'queued',
            }), { status: 200 }),
        );

        const result = await mutateSessionMessageReaction({
            sessionId: 'sess-e2ee',
            messageId: 'msg-e2ee',
            actorId: 'acct-1',
            accountLifetime,
            encryptionMode: 'e2ee',
            encryption,
            request,
            change: { operation: 'replace', reaction: nextReaction, replacesEqualityToken: prevToken },
            quote: 'Deploy now?',
        });

        expect(result.kind).toBe('succeeded');
        const expectedWake = buildSessionReactionWakeMessageV1({
            emoji: '👎',
            changedFrom: '👍',
            quote: 'Deploy now?',
            target: { messageId: 'msg-e2ee', equalityToken: nextToken },
        });
        expect(encryptRaw).toHaveBeenCalledWith(expectedWake);
        const [, init] = request.mock.calls[0]!;
        expect(JSON.parse(String(init?.body))).toEqual({
            operation: 'add',
            equalityToken: nextToken,
            encryptedPayload: { t: 'encrypted', c: 'sealed-reaction-ciphertext' },
            replacesEqualityToken: prevToken,
            wake: { t: 'encrypted', c: `enc:${JSON.stringify(expectedWake)}` },
        });
    });

    it('preserves typed server refusal codes and fails closed when E2EE session encryption is unavailable', async () => {
        const reaction: MessageReactionV1 = { kind: 'unicode', emoji: '🚀' };
        const unavailable = await mutateSessionMessageReaction({
            sessionId: 'sess-e2ee',
            messageId: 'msg-2',
            actorId: 'acct-1',
            accountLifetime,
            encryptionMode: 'e2ee',
            encryption: null,
            request: vi.fn(),
            change: { operation: 'add', reaction },
        });
        expect(unavailable).toEqual({ kind: 'failed', errorCode: 'session_content_unavailable' });

        const forbidden = await mutateSessionMessageReaction({
            sessionId: 'sess-1',
            messageId: 'msg-1',
            actorId: 'acct-1',
            accountLifetime,
            encryptionMode: 'plain',
            encryption: null,
            request: async () => new Response(JSON.stringify({ error: 'session_reaction_forbidden' }), { status: 403 }),
            change: { operation: 'add', reaction },
        });
        expect(forbidden).toEqual({ kind: 'failed', errorCode: 'session_reaction_forbidden' });
    });

    it.each([true, false])('keeps both reactions when a mutation and newer Session read overlap (committed before read: %s)', async committedBeforeRead => {
        const sessionId = 'sess-overlap';
        const messageId = 'msg-overlap';
        const reaction: MessageReactionV1 = { kind: 'unicode', emoji: '👍' };
        const fact = (actorId: string): ReactionFactV1 => {
            const target = { targetKind: 'session_message', targetId: messageId, actorId } as const;
            return { ...target, equalityToken: deriveMessageReactionEqualityTokenV1(target, reaction, null),
                encryptedPayload: { t: 'plain', v: reaction } };
        };
        const a = fact(scope.accountId);
        const b = fact('acct-2');
        const both = [a, b];
        const sent = createDeferred<void>();
        const held = createDeferred<Response>();
        const accepted = mutateSessionMessageReaction({
            sessionId, messageId, actorId: scope.accountId, accountLifetime, encryptionMode: 'plain', encryption: null,
            change: { operation: 'add', reaction },
            request: async (path, init) => {
                if (init?.method === 'PUT') {
                    sent.resolve();
                    return held.promise;
                }
                expect(path).toBe(`/v1/sessions/${sessionId}/messages?scope=all&messageId=${messageId}`);
                return Response.json({ messages: [{ id: messageId, seq: 1, createdAt: 1, content: {
                    t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Ready?' } },
                }, reactions: both }], hasMore: false, nextBeforeSeq: null });
            },
        });
        await sent.promise;
        await publishSessionMessagePageReactions(accountLifetime, sessionId, [
            { id: messageId, reactions: committedBeforeRead ? both : [b] },
        ], null);
        const actors = () => readSessionMessageReactions(scope, sessionId, messageId).map(row => row.actorId);
        expect(actors()).toEqual((committedBeforeRead ? both : [b]).map(row => row.actorId));
        held.resolve(Response.json({ facts: committedBeforeRead ? [a] : both }));
        expect((await accepted).kind).toBe('succeeded');
        await vi.waitFor(() => expect(actors()).toEqual(both.map(row => row.actorId)));
    });

    it.each(['add', 'remove'] as const)('shows a confirmed %s when an overlapping page is old and the exact read cannot repair it', async operation => {
        const sessionId = 'sess-overlap';
        const messageId = 'msg-overlap';
        const reaction: MessageReactionV1 = { kind: 'unicode', emoji: '👍' };
        const fact = (actorId: string): ReactionFactV1 => {
            const target = { targetKind: 'session_message', targetId: messageId, actorId } as const;
            return { ...target, equalityToken: deriveMessageReactionEqualityTokenV1(target, reaction, null),
                encryptedPayload: { t: 'plain', v: reaction } };
        };
        const own = fact(scope.accountId);
        const peer = fact('acct-2');
        const sent = createDeferred<void>();
        const held = createDeferred<Response>();
        const accepted = mutateSessionMessageReaction({
            sessionId, messageId, actorId: scope.accountId, accountLifetime, encryptionMode: 'plain', encryption: null,
            change: operation === 'add' ? { operation, reaction } : { operation, equalityToken: own.equalityToken },
            request: async (_path, init) => {
                if (init?.method === 'GET') return operation === 'add'
                    ? new Response(null, { status: 503 })
                    : Response.json({ messages: [], hasMore: false, nextBeforeSeq: null });
                sent.resolve();
                return held.promise;
            },
        });
        await sent.promise;
        const publishPage = (reactions: ReactionFactV1[]) =>
            publishSessionMessagePageReactions(accountLifetime, sessionId, [{ id: messageId, reactions }], null);
        await publishPage(operation === 'add' ? [peer] : [own, peer]);
        held.resolve(Response.json({ facts: operation === 'add' ? [own] : [] }));
        expect((await accepted).kind).toBe('succeeded');
        const actors = () => readSessionMessageReactions(scope, sessionId, messageId).map(row => row.actorId).sort();
        expect.soft(actors()).toEqual(operation === 'add' ? [scope.accountId, peer.actorId] : [peer.actorId]);
        const laterPeer = fact('acct-3');
        await publishPage([laterPeer]);
        expect(actors()).toEqual([laterPeer.actorId]);
    });

    it('publishes server-projected reactions and clears the last removed chip when refresh omits or empties reactions', async () => {
        const reaction: MessageReactionV1 = { kind: 'unicode', emoji: '🎉' };
        const token = deriveMessageReactionEqualityTokenV1(
            { targetKind: 'session_message', targetId: 'msg-9', actorId: 'acct-2' },
            reaction,
            null,
        );
        await publishSessionMessagePageReactions(accountLifetime, 'sess-9', [
            {
                id: 'msg-9',
                reactions: [{
                    targetKind: 'session_message',
                    targetId: 'msg-9',
                    actorId: 'acct-2',
                    equalityToken: token,
                    encryptedPayload: { t: 'plain', v: reaction },
                }],
            },
        ], null);
        expect(readSessionMessageReactions(scope, 'sess-9', 'msg-9')).toEqual([
            { actorId: 'acct-2', equalityToken: token, reaction },
        ]);

        // Refresh with empty reactions array clears the stale chip.
        await publishSessionMessagePageReactions(accountLifetime, 'sess-9', [
            { id: 'msg-9', reactions: [] },
        ], null);
        expect(readSessionMessageReactions(scope, 'sess-9', 'msg-9')).toEqual([]);

        // Re-populate then refresh with absent reactions field also clears the stale chip.
        await publishSessionMessagePageReactions(accountLifetime, 'sess-9', [
            {
                id: 'msg-9',
                reactions: [{
                    targetKind: 'session_message',
                    targetId: 'msg-9',
                    actorId: 'acct-2',
                    equalityToken: token,
                    encryptedPayload: { t: 'plain', v: reaction },
                }],
            },
        ], null);
        expect(readSessionMessageReactions(scope, 'sess-9', 'msg-9')).toHaveLength(1);
        await publishSessionMessagePageReactions(accountLifetime, 'sess-9', [
            { id: 'msg-9' },
        ], null);
        expect(readSessionMessageReactions(scope, 'sess-9', 'msg-9')).toEqual([]);
    });
});
