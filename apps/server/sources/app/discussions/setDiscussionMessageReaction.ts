import type { MessageReactionMutationV1 } from '@happier-dev/protocol/expressions/reactionsV1';

import { mutateMessageReactionInTx, readPublicShareGuestReactionsForTargetsInTx } from '@/app/expressions/messageReactions';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { inTx } from '@/storage/inTx';
import { prepareDiscussionMutationAccounts } from './access';
import { markDiscussionReadersChangedInTx } from './changes';
import { projectDiscussionReactionFacts, readDiscussionMessageWithContextInTx } from './queries';

/** Record a reaction within the same resource and quoted-content authority as an exact message read. */
export async function setDiscussionMessageReaction(input: Readonly<{
    discussionId: string;
    messageId: string;
    actorAccountId: string;
    authentication: SessionAccessAuthentication;
    request: MessageReactionMutationV1;
}>) {
    if (input.request.operation === 'add' && input.request.wake !== undefined) {
        return { ok: false as const, error: 'discussion_invalid_content' as const };
    }
    return inTx(async tx => {
        const target = await readDiscussionMessageWithContextInTx(tx, { ...input, lockMembershipAuthority: true, includeDiscussionRow: true });
        if (!target.ok) return target;
        const { message, context } = target.value;
        if (!context.keyReadiness) return { ok: false as const, error: 'discussion_content_unavailable' as const };
        const edited = await mutateMessageReactionInTx(tx, {
            identity: { targetKind: 'discussion_message', targetId: message.id, actorId: input.actorAccountId },
            mode: context.storageMode,
            request: input.request,
        });
        if (edited.ok && edited.changed) {
            await markDiscussionReadersChangedInTx({
                tx, discussionId: input.discussionId, messageSeq: message.seq, audienceAccountIds: context.audienceAccountIds,
            });
        }
        if (!edited.ok || context.discussionRow?.publicReviewArtifactId == null) return edited;
        const guestFacts = await readPublicShareGuestReactionsForTargetsInTx(tx, [message.id], {
            ownedArtifactReviewAccountId: input.actorAccountId,
        });
        return { ...edited, value: { facts: projectDiscussionReactionFacts({
            accountFacts: edited.value.facts, guestFacts: guestFacts.get(message.id), contentKind: message.content.t,
        }) ?? [] } };
    }, { prepare: () => prepareDiscussionMutationAccounts(input) });
}
