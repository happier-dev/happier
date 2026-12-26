import { afterEach, expect, it } from 'vitest';
import type { MessageReactionV1, ReactionFactV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createRenderCommitCounter, useRenderCommitCounter } from '@/dev/testkit/performance/counts';
import { captureServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { clearSessionMessageReactions, publishSessionMessagePageReactions, readSessionMessageReactions, useSessionMessageReactions } from './sessionMessageReactions';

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

        await act(async () => { await publishSessionMessagePageReactions(lifetime, 'session', [{ id: 'target' }], null); });
        expect(target.getCurrent()).toEqual([]);
        expect(targetCount.read().commits).toBe(2);
        expect(siblingCount.read().commits).toBe(0);
    } finally { await target.unmount(); await sibling.unmount(); }
});
