import { afterEach, describe, expect, it, vi } from 'vitest';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import type { MessageReactionV1, ReactionFactV1 } from '@happier-dev/protocol/expressions/reactionsV1';

import {
    clearSessionMessageReactions,
    mutateSessionMessageReaction,
    publishSessionMessagePageReactions,
    readSessionMessageReactions,
} from './sessionMessageReactions';

describe('sessionMessageReactions (E-R-02)', () => {
    afterEach(() => {
        clearSessionMessageReactions();
    });

    it('seals a plain reaction, PUTs /v1/sessions/:sessionId/messages/:messageId/reactions, opens facts, and updates the per-message store', async () => {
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
            encryptionMode: 'plain',
            encryption: null,
            request,
            change: { operation: 'add', reaction },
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
        });
        expect(readSessionMessageReactions('sess-1', 'msg-1')).toEqual([
            { actorId: 'acct-1', equalityToken: expectedToken, reaction },
        ]);
    });

    it('preserves typed server refusal codes and fails closed when E2EE session encryption is unavailable', async () => {
        const reaction: MessageReactionV1 = { kind: 'unicode', emoji: '🚀' };
        const unavailable = await mutateSessionMessageReaction({
            sessionId: 'sess-e2ee',
            messageId: 'msg-2',
            actorId: 'acct-1',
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
            encryptionMode: 'plain',
            encryption: null,
            request: async () => new Response(JSON.stringify({ error: 'session_reaction_forbidden' }), { status: 403 }),
            change: { operation: 'add', reaction },
        });
        expect(forbidden).toEqual({ kind: 'failed', errorCode: 'session_reaction_forbidden' });
    });

    it('publishes server-projected reactions from a SessionMessagesPageV1 into the per-message store', async () => {
        const reaction: MessageReactionV1 = { kind: 'unicode', emoji: '🎉' };
        const token = deriveMessageReactionEqualityTokenV1(
            { targetKind: 'session_message', targetId: 'msg-9', actorId: 'acct-2' },
            reaction,
            null,
        );
        await publishSessionMessagePageReactions('sess-9', [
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
        expect(readSessionMessageReactions('sess-9', 'msg-9')).toEqual([
            { actorId: 'acct-2', equalityToken: token, reaction },
        ]);
    });
});
