import {
    computeDiscussionGuestPassOnContentVersionV1,
    type DiscussionGuestPassOnSourceV1,
} from '@happier-dev/protocol/discussions/equality';
import { DiscussionReplyTargetV1Schema } from '@happier-dev/protocol/discussions/replyTargets';

import { resolveDiscussionContextInTx } from '@/app/discussions/access';
import { admitDiscussionStoredContent } from '@/app/discussions/projection';
import { discussionFailure, discussionSuccess, type DiscussionFailure, type DiscussionResult } from '@/app/discussions/serviceTypes';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import type { Tx } from '@/storage/inTx';
import { storageSql } from '@/storage/storageSql';

export function reviewCommentAuthor(row: Readonly<{ publicReviewGuestHash: string | null }>): 'guest' | 'owner' {
    return row.publicReviewGuestHash === null ? 'owner' : 'guest';
}

async function readLockedReviewMessageInTx(tx: Tx, discussionId: string, messageId: string) {
    // Guest edits and deletions write this exact row. SQLite's writer
    // transaction already serializes those writes with the private append.
    const { dialect, sql, identifier } = storageSql();
    if (dialect !== 'sqlite') {
        await tx.$queryRaw(sql.sql`SELECT ${identifier('id')} FROM ${identifier('DiscussionMessage')}
            WHERE ${identifier('id')} = ${messageId} AND ${identifier('discussionId')} = ${discussionId} FOR UPDATE`);
    }
    return tx.discussionMessage.findUnique({
        where: { id: messageId, discussionId },
        select: { content: true, replyTargetV1: true, publicReviewGuestHash: true, authorAccountId: true },
    });
}

function admitReviewMessageVersion(content: unknown, storageMode: 'plain' | 'e2ee', contentVersion: string): DiscussionResult<void> {
    const admitted = admitDiscussionStoredContent(content, storageMode, 'message');
    if (!admitted.ok) return admitted;
    if (computeDiscussionGuestPassOnContentVersionV1(admitted.value) !== contentVersion) {
        return discussionFailure('discussion_guest_comment_changed');
    }
    return discussionSuccess(undefined);
}

/** Admit the selected guest comment at the private append boundary. */
export async function admitGuestReviewPassOnSourceInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    authentication: SessionAccessAuthentication;
    source: DiscussionGuestPassOnSourceV1;
}>): Promise<DiscussionResult<void>> {
    const { actorAccountId, authentication } = input;
    const { discussionId, messageId, contentVersion, answered } = input.source;
    const refusals = new Map<string, DiscussionFailure>();
    const context = await resolveDiscussionContextInTx(tx, {
        discussionId, accountId: actorAccountId, authentication, includeDiscussionRow: true, refusals,
    });
    if (context?.discussionRow?.publicReviewArtifactId == null) {
        return refusals.get(discussionId) ?? discussionFailure('discussion_not_found');
    }
    if (!context.keyReadiness) return discussionFailure('discussion_content_unavailable');

    const guest = await readLockedReviewMessageInTx(tx, discussionId, messageId);
    if (!guest) return discussionFailure('discussion_guest_comment_deleted');
    if (reviewCommentAuthor(guest) !== 'guest') return discussionFailure('discussion_not_found');
    const guestVersion = admitReviewMessageVersion(guest.content, context.storageMode, contentVersion);
    if (!guestVersion.ok || !answered) return guestVersion;

    const reply = DiscussionReplyTargetV1Schema.safeParse(guest.replyTargetV1);
    const matchesReply = reply.success && reply.data.kind === 'message' && reply.data.messageId === answered.messageId;
    if (guest.replyTargetV1 !== null && !matchesReply) return discussionFailure('discussion_invalid_reply_target');

    // Review deletion clears child reply targets before removing the parent.
    const question = await readLockedReviewMessageInTx(tx, discussionId, answered.messageId);
    if (!question) return discussionFailure('discussion_guest_comment_deleted');
    if (!matchesReply || question.authorAccountId !== actorAccountId || reviewCommentAuthor(question) !== 'owner') {
        return discussionFailure('discussion_invalid_reply_target');
    }
    return admitReviewMessageVersion(question.content, context.storageMode, answered.contentVersion);
}
