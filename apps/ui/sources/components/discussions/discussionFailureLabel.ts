import type { DiscussionOpenedSummaryV1 } from '@happier-dev/protocol/discussions/actions';
import { t } from '@/text';
import type { DiscussionRepositoryMutation } from '@/sync/ops/discussions/discussionRepository';
import { joinList } from '@/utils/text/joinList';
import { DiscussionErrorCodeV1Schema } from '@happier-dev/protocol/discussions/api';
import { readTransientAvailabilityFailure } from '@/utils/errors/transientAvailability';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { storage } from '@/sync/domains/state/storageStore';
import { hasSessionAgentInputAccess } from '@/sync/engine/sessions/normalizeSessionAccessProjection';

/** Whether the person may write in each of these chats, so that each can be sent the Task instead. */
function canWriteInSessions(sessionIds: readonly string[], serverId: string): boolean {
    const state = storage.getState();
    return sessionIds.every(id => {
        // A chat picked from the list that was never opened is known only as its list row.
        const session = selectHomeQualifiedSession(state, id, serverId, serverId)
            ?? readSessionListRowForServerId(state.sessionListRowsByServerId, serverId, id);
        return session !== null && hasSessionAgentInputAccess(session);
    });
}

export function isPlainItemDiscussion(summary: DiscussionOpenedSummaryV1 | null): boolean {
    return summary?.encryptionMode === 'plain' && !summary.publicReviewLinkV1
        && (summary.anchor?.kind === 'doc' || summary.anchor?.kind === 'canvas');
}

/** Use the item recovery copy for a refused, mode-pinned send or a reply to a plain item thread. */
export function itemDiscussionSendRecoveryLabel(
    mutation: Pick<DiscussionRepositoryMutation, 'status' | 'errorCode' | 'failureCause' | 'expectedItemEncryptionMode' | 'mentionedSessionIds'>,
    options?: { plainItemReply?: boolean; taskCommentServerId?: string },
): string | null {
    if (mutation.status !== 'failed') return null;
    if (options?.taskCommentServerId && mutation.errorCode === 'discussion_access_forbidden'
        && mutation.mentionedSessionIds?.length && canWriteInSessions(mutation.mentionedSessionIds, options.taskCommentServerId)) {
        return t('session.collaboration.discussion.controls.taskChatCannotRead');
    }
    if (mutation.errorCode !== 'discussion_encryption_mode_mismatch' || mutation.failureCause?.httpStatus !== 400) return null;
    const { phase } = mutation.failureCause;
    if (phase === 'discussion.create' && mutation.expectedItemEncryptionMode) {
        return t('artifacts.browser.passage.commentModeChanged');
    }
    if ((phase === 'discussion.reply' || phase === 'discussion.post') && options?.plainItemReply) {
        return t('artifacts.browser.passage.replyModeChanged');
    }
    return null;
}

/** Who a refused message names that is not in the Discussion. */
export function missingParticipantsLabel(accountIds: readonly string[], resolveAccountLabel: (accountId: string) => string | null): string {
    return t('session.collaboration.discussion.mentionsMissing', { count: accountIds.length,
        names: joinList(accountIds.map(id => resolveAccountLabel(id) ?? t('session.collaboration.unnamed'))) });
}

/** Who can't open what an encrypted Account would post, so it went to nobody. */
export function readersWithoutKeyLabel(names: readonly (string | null)[]): string {
    return t('session.collaboration.discussion.reviewedAudience.withoutKey', { count: names.length,
        names: joinList(names.map(name => name ?? t('session.collaboration.unnamed'))) });
}

/**
 * One presenter for the typed refusal vocabulary the repository already
 * classifies: the reason a person can act on, not a generic "Failed".
 */
export function discussionFailureLabel(errorCode: string | undefined, inSession = false): string {
    const transient = readTransientAvailabilityFailure(errorCode, { safeToRetry: true });
    if (transient) return transient.message;
    switch (errorCode) {
        case 'outcome_unknown': return t('session.collaboration.discussion.deliveryUnknown');
        // A file the send could not read stays in the tray with its reason, as in a Session.
        case 'attachment_too_large': return t('files.transfers.failureReasons.tooLarge');
        case 'attachment_source_unavailable':
        case 'attachment_source_changed':
        case 'discussion_content_unavailable': return t('common.unavailable');
        case 'endpoint_offline':
        case 'server_unreachable':
        case 'transport_unavailable':
        case 'offline': return t('session.collaboration.discussion.offline');
        case 'locked': return t('session.access.preparing');
        case 'discussion_post_denied': return inSession ? t('session.collaboration.discussion.postDenied') : t('errors.permissionDenied');
        case 'discussion_task_share_required': return t('session.collaboration.discussion.controls.taskShareRequired');
        case 'discussion_access_forbidden':
        case 'discussion_publication_read_only':
        case 'discussion_manage_denied': return t('errors.permissionDenied');
        case 'discussion_invalid_mention': return t('session.collaboration.discussion.invalidMention');
        case 'discussion_participant_launch_unavailable': return t('session.collaboration.discussion.controls.inviteAgentAgain');
        case 'discussion_participant_start_requires_inviter': return t('session.collaboration.discussion.controls.crewInviterFirst');
        case 'discussion_participant_reads_only': return t('session.collaboration.discussion.controls.crewReadsAlong');
        case 'discussion_invalid_content': return t('session.collaboration.discussion.invalidContent');
        case 'public_share_unavailable': return t('session.collaboration.discussion.guestReplyClosed');
        case 'discussion_audience_changed': return t('session.collaboration.discussion.reviewedAudience.changed');
        case 'discussion_archived': return t('session.collaboration.discussion.archivedNotice');
        case 'discussion_encryption_mode_mismatch': return t('session.collaboration.discussion.locked');
        case 'encryption_material_unavailable': return t('machine.lockedReason.missingKey');
        case 'machine_key_changed': return t('homeGovernance.compute.refusedMachineChanged');
        case 'discussion_creation_required': return t('session.collaboration.discussion.participantNeedsNewDiscussion');
        case 'discussion_idempotency_conflict': return t('session.collaboration.discussion.idempotencyConflict');
        case 'discussion_not_found':
        case 'discussions_unavailable': return t('session.collaboration.discussion.unavailable');
        case 'doc_passage_mismatch':
        case 'server_target_mismatch':
        case 'invalid_parameters':
            return t('errors.errorWithCode', { message: t('session.collaboration.discussion.sendFailed'), code: errorCode });
        default: {
            // Only the closed protocol vocabulary is displayable; opaque diagnostics may contain private data.
            const reason = DiscussionErrorCodeV1Schema.safeParse(errorCode);
            return reason.success
                ? t('errors.errorWithCode', { message: t('session.collaboration.discussion.sendFailed'), code: reason.data })
                : t('session.collaboration.discussion.sendFailed');
        }
    }
}
