import { deriveMessageReactionEqualityTokenV1, type ReactionIdentityV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import { MessageReactionV1Schema, type MessageReactionV1, type OpenedDiscussionMessageReactionV1, type DiscussionReactionFactV1, type ReactionFactV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import { openSessionStoredContent, sealSessionStoredContent, type SessionStoredContentContext } from '@happier-dev/sync-client';

import type { ResourceDataKey } from './resourceDataKey';
import { resourceStoredContentContext } from './resourceStoredContent';

export async function sealReactionWithContentContext(
    identity: ReactionIdentityV1,
    reaction: MessageReactionV1,
    content: SessionStoredContentContext,
    contentKey: Uint8Array | null,
): Promise<Pick<ReactionFactV1, 'equalityToken' | 'encryptedPayload'> | null> {
    if (content.mode === 'e2ee' && !contentKey?.length) return null;
    const sealed = await sealSessionStoredContent(content, reaction);
    if (sealed.status !== 'ready') return null;
    return {
        equalityToken: deriveMessageReactionEqualityTokenV1(identity, reaction, contentKey),
        encryptedPayload: sealed.content.t === 'encrypted' ? sealed.content : { t: 'plain', v: reaction },
    };
}

export async function openReactionWithContentContext(
    fact: ReactionFactV1,
    content: SessionStoredContentContext,
    contentKey: Uint8Array | null,
): Promise<MessageReactionV1 | null> {
    if (content.mode === 'e2ee' && !contentKey?.length) return null;
    const opened = await openSessionStoredContent(content, fact.encryptedPayload);
    if (opened.status !== 'ready') return null;
    const reaction = MessageReactionV1Schema.safeParse(opened.value);
    if (!reaction.success || deriveMessageReactionEqualityTokenV1(fact, reaction.data, contentKey) !== fact.equalityToken) return null;
    return reaction.data;
}

export function sealMessageReaction(identity: ReactionIdentityV1, reaction: MessageReactionV1, key: ResourceDataKey | null) {
    const content = resourceStoredContentContext(key);
    return content && key ? sealReactionWithContentContext(identity, reaction, content, key.dataKey) : Promise.resolve(null);
}

export function openMessageReaction(fact: ReactionFactV1, key: ResourceDataKey | null) {
    const content = resourceStoredContentContext(key);
    return content && key ? openReactionWithContentContext(fact, content, key.dataKey) : Promise.resolve(null);
}

export async function openMessageReactions(
    target: Pick<ReactionFactV1, 'targetKind' | 'targetId'>,
    facts: readonly DiscussionReactionFactV1[],
    open: (fact: ReactionFactV1) => Promise<MessageReactionV1 | null>,
): Promise<OpenedDiscussionMessageReactionV1[]> {
    const reactions = await Promise.all(facts.map(async fact => {
        if (fact.targetKind !== target.targetKind || fact.targetId !== target.targetId) return null;
        const reaction = await open(fact);
        return reaction ? { reaction, actorId: fact.actorId, equalityToken: fact.equalityToken,
            ...(fact.guest ? { guest: fact.guest } : {}) } : null;
    }));
    return reactions.filter(reaction => reaction !== null);
}
