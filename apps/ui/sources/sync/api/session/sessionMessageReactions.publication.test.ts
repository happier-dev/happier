import { afterEach, expect, it } from 'vitest';
import type { MessageReactionV1, ReactionFactV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createRenderCommitCounter, useRenderCommitCounter } from '@/dev/testkit/performance/counts';
import { captureServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { clearSessionMessageReactions, mutateSessionMessageReaction, publishSessionMessagePageReactions, readSessionMessageReactions, useSessionMessageReactions } from './sessionMessageReactions';

afterEach(() => { standardCleanup(); clearSessionMessageReactions(); });

it('keeps unchanged page reactions stable while publishing a changed actor and clearing a removed chip only to its message', async () => {
    const scope = { serverId: 'reaction-publication-home', accountId: 'reader' };
    const lifetime = captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope });
    const fact = (targetId: string, actorId: string, emoji: string): ReactionFactV1 => {
        const reaction: MessageReactionV1 = { kind: 'unicode', emoji };
        return { targetKind: 'session_message', targetId, actorId,
            equalityToken: deriveMessageReactionEqualityTokenV1({ targetKind: 'session_message', targetId, actorId }, reaction, null),
            encryptedPayload: { t: 'plain', v: reaction } };
    };
    const page = (emoji: string) => [
        { id: 'target', reactions: [fact('target', 'alice', emoji), fact('target', 'bob', '🎉')] },
        { id: 'sibling', reactions: [fact('sibling', 'carol', '💚')] },
    ];
    await publishSessionMessagePageReactions(lifetime, 'session', page('👍'), null);
    const first = readSessionMessageReactions(scope, 'session', 'target');
    const siblingFirst = readSessionMessageReactions(scope, 'session', 'sibling');
    const targetCount = createRenderCommitCounter();
    const siblingCount = createRenderCommitCounter();
    const target = await renderHook(() => { useRenderCommitCounter(targetCount); return useSessionMessageReactions(scope, 'session', 'target').reactions; });
    const sibling = await renderHook(() => { useRenderCommitCounter(siblingCount); return useSessionMessageReactions(scope, 'session', 'sibling').reactions; });
    targetCount.reset(); siblingCount.reset();
    try {
        await act(async () => { await publishSessionMessagePageReactions(lifetime, 'session', page('👍'), null); });
        expect(target.getCurrent()).toBe(first);
        expect(sibling.getCurrent()).toBe(siblingFirst);
        expect(targetCount.read().commits).toBe(0);
        expect(siblingCount.read().commits).toBe(0);

        await act(async () => { await publishSessionMessagePageReactions(lifetime, 'session', page('👎'), null); });
        expect(target.getCurrent()).not.toBe(first);
        expect(target.getCurrent()[0]?.reaction).toEqual({ kind: 'unicode', emoji: '👎' });
        expect(target.getCurrent()[1]).toBe(first[1]);
        expect(sibling.getCurrent()).toBe(siblingFirst);
        expect(targetCount.read().commits).toBe(1);
        expect(siblingCount.read().commits).toBe(0);

        await act(async () => {
            const older = publishSessionMessagePageReactions(lifetime, 'session', [
                { id: 'target', reactions: [fact('target', 'alice', '👍')] },
            ], null);
            const removal = publishSessionMessagePageReactions(lifetime, 'session', [{ id: 'target' }], null);
            await Promise.all([older, removal]);
        });
        expect(target.getCurrent()).toEqual([]);
        expect(targetCount.read().commits).toBe(2);
        expect(siblingCount.read().commits).toBe(0);
    } finally { await target.unmount(); await sibling.unmount(); }
});

it('keeps a successful removal when a previously received page finishes opening later', async () => {
    const scope = { serverId: 'reaction-publication-home', accountId: 'reader' };
    const lifetime = captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope });
    const target = { targetKind: 'session_message', targetId: 'target', actorId: scope.accountId } as const;
    const reaction = { kind: 'unicode', emoji: '👍' } as const;
    const equalityToken = deriveMessageReactionEqualityTokenV1(target, reaction, null);
    const fact: ReactionFactV1 = { ...target, equalityToken, encryptedPayload: { t: 'plain', v: reaction } };
    const messages = [{ id: target.targetId, reactions: [fact] }];
    await publishSessionMessagePageReactions(lifetime, 'session', messages, null);
    expect(readSessionMessageReactions(scope, 'session', target.targetId)).toHaveLength(1);

    // Hold the opening at the encryption boundary while the real mutation owner receives the removal.
    const decoded = createDeferred<MessageReactionV1>();
    const older = publishSessionMessagePageReactions(lifetime, 'session', messages, {
        sealMessageReaction: async () => null,
        openMessageReaction: () => decoded.promise,
    });
    try {
        expect(await mutateSessionMessageReaction({
            sessionId: 'session', messageId: target.targetId, actorId: scope.accountId, accountLifetime: lifetime,
            encryptionMode: 'plain', encryption: null, change: { operation: 'remove', equalityToken },
            request: async () => Response.json({ facts: [] }),
        })).toEqual({ kind: 'succeeded', value: [] });
    } finally {
        decoded.resolve(reaction);
        await older;
    }
    expect(readSessionMessageReactions(scope, 'session', target.targetId)).toEqual([]);
});
