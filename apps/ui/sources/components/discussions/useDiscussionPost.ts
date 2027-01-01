import * as React from 'react';
import { readDiscussionMentionedParticipantIdsV1, type DiscussionMessageContentV1 } from '@happier-dev/protocol/discussions/content';
import { buildDiscussionNobodyLocalId } from '@happier-dev/protocol/discussions/references';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { canonicalSessionDraftAddressV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';

import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { discussionMutationBlocksComposer, type DiscussionRepository, type DiscussionRepositorySnapshot, type DiscussionRepositoryStatus } from '@/sync/ops/discussions/discussionRepository';
import type { DiscussionAttachmentSendSubmission } from './useDiscussionAttachmentDrafts';
import type { DiscussionDraft, DiscussionDraftAddress } from './useDiscussionDraft';
import type { DiscussionRecipientSelection } from './useDiscussionRecipientSelection';
import { readDiscussionPublicGuest } from './discussionTimelineProjection';

/** The existing-thread post lifecycle, shared by the Discussion and the selected Doc margin card. */
export function useDiscussionPost(input: Readonly<{
    scope: ServerAccountScope;
    discussionId: string | null;
    repository: DiscussionRepository;
    mutations: DiscussionRepositorySnapshot['mutations'];
    messages: readonly DiscussionOpenedMessageV1[];
    draft: DiscussionDraft;
    draftAddress: DiscussionDraftAddress;
    canPost: boolean;
    threadStatus?: DiscussionRepositoryStatus;
    /** A new post has entered the repository's send lifecycle. */
    onPostStarted?: () => void;
    /** The person's post was committed and observed in the thread (its draft has been cleared). */
    onObservedSuccess?: () => void;
    recipientSelection: Pick<DiscussionRecipientSelection, 'prepareContent' | 'waitingDefault'>;
    /** The name a public link's guest reads beside the person's answer. */
    publicReviewName?: string;
    keepComposerOnReconnect?: true;
}>) {
    const { scope, discussionId, repository, mutations, messages, draft, draftAddress, canPost, recipientSelection, publicReviewName, keepComposerOnReconnect, onPostStarted } = input;
    const [localId, setLocalId] = React.useState<string | null>(null);
    const [notice, setNotice] = React.useState<Readonly<{ repository: DiscussionRepository; draftKey: string; localId: string;
        waitingDefault?: Readonly<{ kind: 'awaitingInviter'; participantSlotId: string; memberName: string | null; inviterName: string | null }> }> | null>(null);
    const dismissDefaultResponderNotice = React.useCallback(() => setNotice(null), []);
    // One Discussion can hold several drafts (one per guest comment); a post belongs to the draft it came from.
    const draftKey = canonicalSessionDraftAddressV2(draftAddress);
    const latestSubmission = React.useRef<string | null>(null);
    const waitingAtSubmission = React.useRef<DiscussionRecipientSelection['waitingDefault']>(undefined);
    const onDefaultResponderUnavailable = React.useCallback((id: string, waitingSlotId?: string) => {
        if (latestSubmission.current !== id) return;
        const waiting = waitingAtSubmission.current;
        const matching = waiting?.participantSlotId === waitingSlotId ? waiting : undefined;
        setNotice({ repository, draftKey, localId: id, waitingDefault: waitingSlotId ? {
            kind: 'awaitingInviter', participantSlotId: waitingSlotId,
            memberName: matching?.memberName ?? null, inviterName: matching?.inviterName ?? null,
        } : undefined });
    }, [repository, draftKey]);
    const recoveredPostMutation = Object.values(mutations).find(item => item.kind === 'post' && item.discussionId === discussionId
        && canonicalSessionDraftAddressV2(item.draftSubmission.address) === draftKey) ?? null;
    const restoredPostAttempt = draft.pendingMutationAttempt?.kind === 'post' && draft.pendingMutationAttempt.discussionId === discussionId
        ? draft.pendingMutationAttempt : null;
    const activePostLocalId = recoveredPostMutation?.localId ?? localId;
    const mutation = activePostLocalId ? mutations[activePostLocalId] ?? null : null;
    const composerBlocked = discussionMutationBlocksComposer(mutation);
    const editUnavailable = draft.status === 'error' || draft.status === 'conflict'
        || input.threadStatus === 'locked' || input.threadStatus === 'error' || input.threadStatus === 'revoked';
    const sendDisabled = composerBlocked || editUnavailable;
    React.useEffect(() => {
        if (!restoredPostAttempt || discussionId === null || input.threadStatus === 'revoked' || mutations[restoredPostAttempt.localId]) return;
        if (draft.submitted?.attemptLocalId !== restoredPostAttempt.localId) return;
        const content = draft.submitted.content;
        latestSubmission.current = restoredPostAttempt.localId;
        repository.adoptPendingIntent({ kind: 'post', discussionId, localId: restoredPostAttempt.localId, content, onDefaultResponderUnavailable,
            ...readDiscussionMentionedParticipantIdsV1(content),
            ...(restoredPostAttempt.replyTarget ? { replyTarget: restoredPostAttempt.replyTarget } : {}),
            ...(restoredPostAttempt.reviewedAudience === undefined ? {} : { reviewedAudience: restoredPostAttempt.reviewedAudience }),
            draftSubmission: { scope, address: draftAddress, currentness: restoredPostAttempt.currentness, keepComposerOnReconnect } }, restoredPostAttempt.retryOnReconnect);
        setLocalId(restoredPostAttempt.localId);
    }, [discussionId, draft.submitted, draftAddress, input.threadStatus, keepComposerOnReconnect, mutations, onDefaultResponderUnavailable, repository, restoredPostAttempt, scope]);
    const onObservedSuccessRef = React.useRef(input.onObservedSuccess);
    onObservedSuccessRef.current = input.onObservedSuccess;
    React.useEffect(() => {
        if (!activePostLocalId || mutation?.status !== 'observed_success'
            || !repository.acknowledgeObservedSuccess(activePostLocalId)) return;
        setLocalId(null);
        onObservedSuccessRef.current?.();
    }, [activePostLocalId, mutation?.status, repository]);
    const dismissRefusal = React.useCallback(() => {
        if (mutation?.status !== 'failed') return;
        draft.releaseSubmittedAttempt();
        repository.dismissFailure(mutation.localId);
        setLocalId(null);
    }, [draft, mutation, repository]);
    const readAudience = React.useCallback((signal?: AbortSignal) =>
        discussionId === null ? Promise.resolve(null) : repository.participants(discussionId, signal, true), [discussionId, repository]);
    const retryReviewedAudience = React.useCallback(async (reviewedAudience: string, signal?: AbortSignal) => {
        if (!canPost || editUnavailable || mutation?.status !== 'failed' || mutation.errorCode !== 'discussion_audience_changed') return;
        await repository.retry(mutation.localId, signal, { reviewedAudience });
    }, [canPost, editUnavailable, mutation, repository]);
    const send = React.useCallback(async (textContent: DiscussionMessageContentV1, attachments?: DiscussionAttachmentSendSubmission,
        options?: Readonly<{ askNobody?: boolean; reviewedAudience?: string }>) => {
        const reviewedAudience = options?.reviewedAudience;
        if (discussionId === null || !canPost || sendDisabled || mutation?.errorCode === 'discussion_audience_changed') {
            attachments?.settle('failed', 'canceled');
            return;
        }
        dismissDefaultResponderNotice();
        const replyTarget = draft.replyTarget ?? undefined;
        const answered = replyTarget?.kind === 'message' ? messages.find(item => item.id === replyTarget.messageId) : undefined;
        // An answer to a link's guest goes out through the link under this name; it addresses nobody inside.
        const preparedContent = publicReviewName !== undefined && answered && readDiscussionPublicGuest(answered) && !('kind' in textContent)
            ? { ...textContent, publicReview: { name: publicReviewName } } : recipientSelection.prepareContent(textContent, { replyTarget });
        const deferredCurrentness = preparedContent instanceof Promise ? draft.captureSubmittedCurrentness().currentness : undefined;
        const content = preparedContent instanceof Promise ? await preparedContent : preparedContent;
        if (!content) { attachments?.settle('failed', 'canceled'); return; }
        if (mutation) dismissRefusal();
        const uuid = randomUUID();
        const id = options?.askNobody ? buildDiscussionNobodyLocalId(uuid) : uuid;
        const draftSubmission = draft.captureSubmittedCurrentness({ kind: 'post', discussionId, localId: id,
            ...(reviewedAudience === undefined ? {} : { reviewedAudience }),
            ...(replyTarget ? { replyTarget } : {}) }, { content, composed: textContent, retainedCurrentness: deferredCurrentness });
        latestSubmission.current = id;
        waitingAtSubmission.current = recipientSelection.waitingDefault;
        setLocalId(id);
        const posted = repository.post({ discussionId, localId: id, content, onDefaultResponderUnavailable, ...readDiscussionMentionedParticipantIdsV1(content),
            ...(reviewedAudience === undefined ? {} : { reviewedAudience }),
            ...(replyTarget ? { replyTarget } : {}), draftSubmission: { ...draftSubmission, keepComposerOnReconnect },
            ...(attachments ? { attachmentSources: attachments.sources, settleAttachments: attachments.settle } : {}) });
        onPostStarted?.();
        await posted;
    }, [canPost, sendDisabled, discussionId, dismissDefaultResponderNotice, dismissRefusal, draft, keepComposerOnReconnect, messages, mutation, onDefaultResponderUnavailable, onPostStarted, publicReviewName, recipientSelection, repository]);
    const isSending = mutation?.status === 'sending' || mutation?.status === 'checking';
    const matchingNotice = notice && notice.repository === repository && notice.draftKey === draftKey
        && notice.localId === latestSubmission.current ? notice : null;
    return { mutation, composerBlocked, composerDisabled: editUnavailable, sendDisabled, isSending, dismissRefusal, readAudience, retryReviewedAudience, send,
        defaultResponderUnavailable: matchingNotice !== null, waitingDefaultResponderNotice: matchingNotice?.waitingDefault,
        dismissDefaultResponderNotice };
}
