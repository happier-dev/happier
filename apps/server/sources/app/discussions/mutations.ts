import type { DiscussionDraftReviewV1 } from '@happier-dev/protocol/discussions/api';
import { deriveCanvasCommentDiscussionCreationLocalIdV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import type { WorkflowCanvasDiscussionSourceV1 } from '@happier-dev/protocol/workflows/workflowDiscussionPublicationV1';
import { deriveWorkflowCanvasDiscussionLocalIdV1 } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { isDeepStrictEqual } from 'node:util';
import type { Prisma } from '@prisma/client';
import { APPROVAL_ARTIFACT_KINDS_V1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { decodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { DiscussionMessageContentV1Schema, DiscussionProducerV1Schema, DiscussionProducerV1StoredSchema, DiscussionTitleV1Schema, isDiscussionArtifactEditProposalContentV1, isDiscussionCanvasNodeCommentV1, readDiscussionMentionedParticipantIdsV1, readDiscussionAttachmentReferencesV1, readDiscussionReturnedEditions, type DiscussionProducerV1 } from '@happier-dev/protocol/discussions/content';
import type { BinaryBlobReferenceV1 } from '@happier-dev/protocol/storage/binaryBlobV1';
import { DiscussionCreateRequestV1Schema, DiscussionPostRequestV1Schema, type DiscussionCreateRequestV1, type DiscussionCreateResponseV1, type DiscussionDetailsResponseV1, type DiscussionPostRequestV1, type DiscussionPostDefaultResponderResponseV1 } from '@happier-dev/protocol/discussions/api';
import { serializeDiscussionMutationEqualityIntentV1, type DiscussionReturnedEditionV1 } from '@happier-dev/protocol/discussions/equality';
import { discussionAllowsDefaultResponderV1 } from '@happier-dev/protocol/discussions/settings';
import { discussionParticipantCanAnswerReplyV1, discussionParticipantCanAnswerV1 } from '@happier-dev/protocol/discussions/participants';
import { isDiscussionNobodyLocalId } from '@happier-dev/protocol/discussions/references';
import { DiscussionAnchorV1Schema, type DiscussionReplyTargetV1 } from '@happier-dev/protocol/discussions/replyTargets';
import { computeSessionMutationEqualityPlainDigestV1, SessionMutationEqualityEvidenceV1Schema, type SessionMutationEqualityEvidenceV1 } from '@happier-dev/protocol/sessions/mutations/sessionMutationEqualityV1';
import type { PublicShareReviewCommentInputV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { isTranscriptAssistantReply, projectTranscriptBodySemanticContent } from '@happier-dev/protocol/sessions/messages/transcriptBodySemanticProjection';
import { StrictSessionStoredMessageContentEnvelopeSchema, type StrictSessionStoredMessageContentEnvelope } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { backgroundDeliveryAuthentication, teamReachAuthentication, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { allowsReviewedDiscussionAudienceInTx, allowsReviewedFirstTaskDiscussionAudienceInTx } from './reviewedAudience';
import { evaluateCurrentResourceContextForSessionsInTx, type ResourceContextStorageAdapter } from '@/app/session/access/sessionContextInjection';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { getActivePrismaRuntime, getDbProviderFromEnv } from '@/storage/prisma';
import { deleteDiscussionMessageReactionsInTx } from '@/app/expressions/deleteMessageReactions';
import { acquireArtifactPublicationLocksInTx, grantArtifactViewForPublicationInTx, resolveArtifactAudienceInTx, resolveArtifactPublicationAdmissionIntent } from '@/app/artifacts/artifactAccessService';
import { readResourceGrantPrincipalsAudienceInTx } from '@/app/teams/resourceGrantAccess';
import { beforeAccountChangePublication } from '@/app/changes/markAccountChanged';
import { admitGuestReviewPassOnSourceInTx } from '@/app/share/publicArtifactReviewSource';
import { acquireDiscussionMutationAccountsInTx, canDeliverDiscussionContent, prepareDiscussionMutationAccounts, readDiscussionSessionScopeInTx, isDiscussionCredentialCurrentInTx, resolveDiscussionContextInTx, filterAccountsWithCurrentDiscussionReadAccessInTx, discussionContextStorageAdapter, newDiscussionContextStorageAdapter, type DiscussionContext } from './access';
import { fenceSessionAccountCursorAudienceInTx, readSessionAccountCursorAudienceInTx } from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { admitDiscussionDocSourceInTx, discussionArtifactSource, readDiscussionDocSourceAuthorityAccountIdsInTx, resolveDiscussionDocSourcesInTx, resolveDiscussionReplyTargetInTx, validateDiscussionDocContentSource } from './docPassages';
import { admitDiscussionSecondOpinionSourceInTx } from './secondOpinion';
import { validateInitialDiscussionGrantsInTx, applyInitialDiscussionGrantsInTx, bindDiscussionExecutableParticipantInTx, describeDiscussionSessionDisclosureFailureInTx } from './accessService';
import { captureDiscussionReaderPublicationInTx } from './changes';
import { detachDiscussionFollowSourceInTx, attachDiscussionFollowSourceInTx } from '@/app/session/follow/sessionFollowEdgeService';
import { invalidateSessionRelationProjectionsInTx } from '@/app/session/relations/sessionRelationChanges';
import { withdrawDiscussionInputRepliesInTx } from '@/app/session/messages/sessionMessageReply';
import { DISCUSSION_MESSAGE_SELECT, projectDiscussionAccountActorsInTx, projectDiscussionMessageV1, validateDiscussionStoredContent, admitDiscussionStoredMessage, type AdmittedDiscussionMessageRow, type DiscussionMessageRow } from './projection';
import { findAdmittedExternalTaskDiscussionIdsInTx, projectDiscussionForViewerInTx, readDiscussionRowInTx } from './queries';
import { DISCUSSION_SELECT, type DiscussionRow } from './discussionRow';
import { readDiscussionDefaultResponder } from './settings';
import type { StoredDiscussionMessageAddressing } from './discussionMessageAddressingStorage';
import { projectDiscussionMessageDeliveriesInTx } from './deliveryProjection';
import { initializeDiscussionReadBaselinesInTx } from './readState';
import { DiscussionCreationRejectedError, reconcileDiscussionCreationIdentityRace } from './createIdentityReconciliation';
import { discussionFailure, discussionSuccess, type DiscussionFailure, type DiscussionResult } from './serviceTypes';
import { isDiscussionAnswerUndecided, readSessionInputDiscussionReplyReturnInTx, sessionMessageReplyEnd, settleSessionInputDiscussionReplyReturnInTx } from '@/app/session/messages/sessionMessageReply';
import { deriveWorkflowDiscussionReplyLocalIdV1, isDiscussionWorkflowQuestionLocalId } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import type { WorkflowDiscussionOriginV1 } from '@happier-dev/protocol/workflows/workflowDestinationsV1';
import { workflowInvocationObservationRunWhere } from '@/app/workflows/workflowRunAccess';
import { SessionMessageDiscussionReplyReturnV1Schema, type SessionMessageDiscussionReplyReturnV1, type SessionMessageReplyProgressV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { admitDiscussionAttachmentsInTx, bindDiscussionAttachmentsInTx, type PreparedDiscussionAttachmentWrite } from './attachmentService';
import { INTERNAL_TASK_SOURCE_V1, internalTaskAddressFromRefV1, internalTaskLocalRefV1, isInternalTaskReferenceV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/storage/artifactStoredContent';
import * as privacyKit from 'privacy-kit';
import { resolveTaskAnchorInTx, resolveTaskGrantAccessForAccountsInTx, type TaskAnchorAdmission, type TaskAnchorContext } from '@/app/todos/taskGrantStorageAdapter';
import { promoteTaskResourceInTx } from '@/app/todos/taskAccessService';
import { allowsTaskReturnAtVersionInTx, lockTaskMutationInTx } from '@/app/todos/taskResourceService';
import { deriveDiscussionIdV1, personalExternalTaskDiscussionIdV1 } from '@happier-dev/protocol/discussions/sealedIdentityV1';
import { isManagedTaskDiscussionId, readTaskDiscussionIdForAnchorInTx, taskDiscussionId } from './taskDiscussionIdentity';

import { readDiscussionCreationItemInTx } from './docPassages';
type Actor = Readonly<{ actorAccountId: string; authentication: SessionAccessAuthentication }>;
type ExactDiscussion = Actor & Readonly<{ discussionId: string }>;
type StorageMode = DiscussionContext['storageMode'];
type Intent = Readonly<{
    localId: string; content: StrictSessionStoredMessageContentEnvelope; mentionedAccountIds: readonly string[];
    mentionedSessionIds: readonly string[];
    docEditProposal: boolean;
    canvasComment?: boolean;
    plainAttachmentReferences: readonly BinaryBlobReferenceV1[] | null;
    replyTarget?: DiscussionReplyTargetV1; evidence: SessionMutationEqualityEvidenceV1;
}>;
type InvalidIntent = Readonly<{ error: 'discussion_invalid_content' | 'discussion_encryption_mode_mismatch' | 'discussion_invalid_mention' }>;

/** Plain digests and encrypted key-holder tags share the canonical semantic serializer. */
function messageIntent(mode: StorageMode, request: DiscussionPostRequestV1): Intent | InvalidIntent {
    if (request.content.t !== (mode === 'plain' ? 'plain' : 'encrypted')) return { error: 'discussion_encryption_mode_mismatch' };
    const ids = [...new Set(request.mentionedAccountIds)];
    const sessionIds = [...new Set(request.mentionedSessionIds ?? [])].sort();
    const base = { localId: request.localId, content: request.content, mentionedAccountIds: ids,
        mentionedSessionIds: sessionIds,
        ...(request.replyTarget ? { replyTarget: request.replyTarget } : {}) };
    if (request.content.t === 'encrypted') {
        return request.requestEqualityEvidenceV1?.kind === 'e2eeTag'
            ? { ...base, docEditProposal: request.docEditProposal === true, canvasComment: request.canvasComment === true, plainAttachmentReferences: null,
                evidence: request.requestEqualityEvidenceV1 } : { error: 'discussion_invalid_content' };
    }
    const content = DiscussionMessageContentV1Schema.safeParse(request.content.v);
    if (!content.success) return { error: 'discussion_invalid_content' };
    const docEditProposal = isDiscussionArtifactEditProposalContentV1(content.data);
    const canvasComment = isDiscussionCanvasNodeCommentV1(content.data);
    if ((request.docEditProposal && !docEditProposal) || (request.canvasComment && !canvasComment)) {
        return { error: 'discussion_invalid_content' };
    }
    const mentions = readDiscussionMentionedParticipantIdsV1(content.data);
    if (!isDeepStrictEqual(mentions.mentionedSessionIds, sessionIds)) return { error: 'discussion_invalid_mention' };
    return { ...base, docEditProposal, canvasComment, plainAttachmentReferences: readDiscussionAttachmentReferencesV1(content.data),
        mentionedAccountIds: [...new Set([...ids, ...mentions.mentionedAccountIds])], evidence: { kind: 'plainDigest', digest: computeSessionMutationEqualityPlainDigestV1(
        serializeDiscussionMutationEqualityIntentV1({ kind: 'post', content: content.data, mentionedAccountIds: ids, mentionedSessionIds: sessionIds,
            attachments: request.attachments, guestPassOnSource: request.guestPassOnSource, returnedEdition: request.returnedEdition,
            ...(request.replyTarget ? { replyTarget: request.replyTarget } : {}) }),
    ) } };
}

function creationEvidence(mode: StorageMode, request: DiscussionCreateRequestV1): SessionMutationEqualityEvidenceV1 | InvalidIntent {
    if (request.titleContent.t !== (mode === 'plain' ? 'plain' : 'encrypted')) return { error: 'discussion_encryption_mode_mismatch' };
    if (request.titleContent.t === 'encrypted') return request.creationEqualityEvidenceV1?.kind === 'e2eeTag'
        ? request.creationEqualityEvidenceV1 : { error: 'discussion_invalid_content' };
    const title = DiscussionTitleV1Schema.safeParse(request.titleContent.v);
    const content = DiscussionMessageContentV1Schema.safeParse(request.firstMessage.content.t === 'plain' ? request.firstMessage.content.v : undefined);
    if (!title.success || !content.success) return { error: 'discussion_invalid_content' };
    return { kind: 'plainDigest', digest: computeSessionMutationEqualityPlainDigestV1(serializeDiscussionMutationEqualityIntentV1({
        kind: 'create', title: title.data,
        ...(request.anchor ? { anchor: request.anchor } : {}), ...(request.participants ? { participants: request.participants } : {}),
        firstMessage: { localId: request.firstMessage.localId, content: content.data, mentionedAccountIds: request.firstMessage.mentionedAccountIds,
            mentionedSessionIds: request.firstMessage.mentionedSessionIds,
            attachments: request.firstMessage.attachments, returnedEdition: request.firstMessage.returnedEdition,
            ...(request.firstMessage.replyTarget ? { replyTarget: request.firstMessage.replyTarget } : {}) },
    })) };
}

function equalEvidence(stored: unknown, next: SessionMutationEqualityEvidenceV1): boolean {
    const parsed = SessionMutationEqualityEvidenceV1Schema.safeParse(stored);
    if (!parsed.success || parsed.data.kind !== next.kind) return false;
    return next.kind === 'plainDigest' ? parsed.data.kind === 'plainDigest' && parsed.data.digest === next.digest
        : parsed.data.kind === 'e2eeTag' && parsed.data.tag === next.tag;
}

function equalProducer(stored: unknown, next: DiscussionProducerV1 | undefined): boolean {
    if (stored == null) return next === undefined;
    const parsed = DiscussionProducerV1StoredSchema.safeParse(stored);
    if (!parsed.success || next === undefined) return false;
    if (parsed.data.kind === 'agent' && next.kind === 'agent') {
        // The Session can ask again in a new tool call or a later turn. The stored message keeps its original attribution.
        const { toolCallId: _storedToolCallId, sourceSession: _storedTurn, ...storedProducer } = parsed.data;
        const { toolCallId: _nextToolCallId, sourceSession: _nextTurn, ...nextProducer } = next;
        return isDeepStrictEqual(storedProducer, nextProducer);
    }
    return isDeepStrictEqual(parsed.data, next);
}

async function readMessageByLocalIdInTx(tx: Tx, discussionId: string, localId: string) {
    return tx.discussionMessage.findUnique({ where: { discussionId_localId: { discussionId, localId } }, select: { ...DISCUSSION_MESSAGE_SELECT, requestEqualityEvidenceV1: true } });
}

const DISCUSSION_MESSAGE_SCALAR_SELECT = {
    id: true,
    discussionId: true,
    localId: true,
    seq: true,
    authorAccountId: true,
    producerV1: true,
    replyTargetV1: true,
    addressingV1: true,
    docEditProposalDispositionV1: true,
    content: true,
    createdAt: true,
} as const;

async function insertMessageInTx(tx: Tx, input: Readonly<{
    discussionId: string; actorAccountId: string | null; seq: number; intent: Intent; producer?: DiscussionProducerV1; at: Date;
    addressedSessionIds?: readonly string[];
    watcherSessionIds?: readonly string[];
    informationalSessionIds?: readonly string[];
    directlyAddressedByPersonSessionIds?: readonly string[];
    publicReview?: Readonly<{
        publicReviewGuestHash: string | null; publicReviewReplyGuestHash: string | null;
        publicReviewEmail?: PublicShareReviewCommentInputV1['email'];
    }>;
}>): Promise<DiscussionMessageRow> {
    const mentionedAccountIds = [...input.intent.mentionedAccountIds].sort();
    const message = await tx.discussionMessage.create({ data: {
        discussionId: input.discussionId, authorAccountId: input.actorAccountId, seq: input.seq,
        localId: input.intent.localId, requestEqualityEvidenceV1: input.intent.evidence,
        content: input.intent.content, createdAt: input.at, ...input.publicReview,
        ...(input.intent.docEditProposal ? { docEditProposalDispositionV1: { state: 'open' } } : {}),
        ...(input.producer ? { producerV1: input.producer } : {}),
        ...(input.intent.replyTarget ? { replyTargetV1: input.intent.replyTarget } : {}),
        addressingV1: { throughSeq: input.seq, participantSessionIds: [...input.addressedSessionIds ?? []],
            ...(input.watcherSessionIds?.length ? { watcherSessionIds: [...input.watcherSessionIds] } : {}),
            ...(input.informationalSessionIds?.length ? { informationalSessionIds: [...input.informationalSessionIds] } : {}),
            ...(input.directlyAddressedByPersonSessionIds?.length
                ? { directlyAddressedByPersonSessionIds: [...input.directlyAddressedByPersonSessionIds] } : {}),
        } satisfies StoredDiscussionMessageAddressing,
        ...(mentionedAccountIds.length ? { mentions: { create: mentionedAccountIds.map(accountId => ({ accountId })) } } : {}),
    }, select: DISCUSSION_MESSAGE_SCALAR_SELECT });
    return {
        ...message,
        mentions: mentionedAccountIds.map(accountId => ({ accountId })),
        attachments: [],
    };
}

async function publishChangedInTx(
    tx: Tx, discussionId: string, accessChanged = false,
    options?: Readonly<{ audienceAccountIds?: readonly string[]; skipPublicationAudienceRecheck?: boolean; appendedMessageSeq?: number }>,
): Promise<readonly string[]> {
    const { audienceAccountIds } = await captureDiscussionReaderPublicationInTx({ tx, discussionId, accessChanged, ...options });
    return audienceAccountIds;
}

/** The public-share owner binds this append to an admitted link and its exact Discussion. */
export async function appendPublicReviewDiscussionMessageInTx(tx: Tx, input: Readonly<{
    shareId: string; discussionId: string; actorAccountId: string | null;
    guestHash: string | null; replyGuestHash: string | null; comment: PublicShareReviewCommentInputV1;
}>) {
    const { discussionId, comment } = input;
    const evidence = { kind: 'plainDigest' as const, digest: computeSessionMutationEqualityPlainDigestV1(JSON.stringify(comment)) };
    const previous = await tx.discussionMessage.findUnique({
        where: { discussionId_localId: { discussionId, localId: comment.localId } },
        select: { ...DISCUSSION_MESSAGE_SCALAR_SELECT, publicReviewGuestHash: true, publicReviewHidden: true, requestEqualityEvidenceV1: true },
    });
    if (previous) return previous.authorAccountId === input.actorAccountId && previous.publicReviewGuestHash === input.guestHash
        && (input.guestHash === null || !previous.publicReviewHidden)
        && equalEvidence(previous.requestEqualityEvidenceV1, evidence) && isDeepStrictEqual(previous.content, comment.content)
        ? { ok: true as const, value: previous } : { ok: false as const, error: 'discussion_idempotency_conflict' as const };

    const at = new Date();
    const head = await tx.discussion.update({ where: { id: discussionId },
        data: { messageSeq: { increment: 1 }, lastMessageAt: at }, select: { messageSeq: true } });
    const message = await insertMessageInTx(tx, {
        discussionId, actorAccountId: input.actorAccountId, seq: head.messageSeq, at,
        ...(input.guestHash ? { producer: { v: 1, kind: 'public_share_guest', shareId: input.shareId } } : {}),
        intent: { localId: comment.localId, content: comment.content, mentionedAccountIds: [], mentionedSessionIds: [],
            plainAttachmentReferences: null, docEditProposal: false, evidence,
            ...(comment.replyTo ? { replyTarget: { kind: 'message', messageId: comment.replyTo } } : {}) },
        publicReview: { publicReviewGuestHash: input.guestHash, publicReviewReplyGuestHash: input.replyGuestHash,
            ...(comment.email ? { publicReviewEmail: comment.email } : {}) },
    });
    await publishChangedInTx(tx, discussionId);
    return { ok: true as const, value: { ...message, publicReviewGuestHash: input.guestHash } };
}

/** The review owner supplies the exact message predicate admitted for the caller. */
export async function changePublicReviewDiscussionMessageInTx(tx: Tx, input: Readonly<{
    discussionId: string;
    where: Prisma.DiscussionMessageWhereInput;
    change: { kind: 'edit'; content: StrictSessionStoredMessageContentEnvelope } | { kind: 'visibility'; hidden: boolean } | { kind: 'delete' };
}>) {
    const { discussionId, change } = input;
    const where = { AND: [input.where, { discussionId }] };
    if (change.kind === 'delete') {
        const targets = await tx.discussionMessage.findMany({ where, select: { id: true } });
        if (targets.length === 0) return discussionFailure('discussion_not_found');
        const deletedIds = new Set(targets.map(row => row.id));
        const dbNull = getActivePrismaRuntime().DbNull;
        const candidates = await tx.discussionMessage.findMany({
            where: { discussionId, replyTargetV1: { not: dbNull } },
            select: { id: true, replyTargetV1: true },
        });
        const orphanIds = candidates.flatMap(row => {
            const reply = row.replyTargetV1 as { kind?: unknown; messageId?: unknown } | null;
            return reply?.kind === 'message' && typeof reply.messageId === 'string' && deletedIds.has(reply.messageId)
                ? [row.id] : [];
        });
        if (orphanIds.length > 0) {
            await tx.discussionMessage.updateMany({ where: { id: { in: orphanIds } }, data: { replyTargetV1: dbNull } });
        }
        await deleteDiscussionMessageReactionsInTx(tx, { messageIds: [...deletedIds] });
        await tx.discussionMessage.deleteMany({ where: { id: { in: [...deletedIds] } } });
        await publishChangedInTx(tx, discussionId);
        return discussionSuccess({ success: true as const });
    }
    const effect = await tx.discussionMessage.updateMany({
        where,
        data: change.kind === 'edit' ? { content: change.content } : { publicReviewHidden: change.hidden },
    });
    if (!effect.count) return discussionFailure('discussion_not_found');
    await publishChangedInTx(tx, discussionId);
    return discussionSuccess({ success: true as const });
}

type DiscussionCreationInput = Actor & Readonly<{
    request: DiscussionCreateRequestV1; producer?: DiscussionProducerV1;
    /** Verified requester-bound Workflow storage ingress; never public Discussion input. */
    workflowCanvasCreation?: Readonly<{ source: WorkflowCanvasDiscussionSourceV1 }>;
    preparedAttachments?: readonly PreparedDiscussionAttachmentWrite[];
}>;

/** The first message uses the Task's edit admission, custody and storage mode. */
export async function admitTaskDiscussionCreationInTx(
    tx: Tx,
    input: Parameters<typeof resolveTaskAnchorInTx>[1],
    prepared?: TaskAnchorAdmission,
): Promise<DiscussionResult<TaskAnchorContext>> {
    const task = prepared ?? await resolveTaskAnchorInTx(tx, input);
    if (!task.ok) return discussionFailure(task.error === 'team_authentication_required' ? task.error
        : task.error === 'task_content_unavailable' ? 'discussion_content_unavailable' : 'discussion_not_found');
    if (task.value.access.level === 'view') return discussionFailure('discussion_publication_read_only');
    return task;
}

/** One census serves creation's prepared entry and in-transaction recheck. */
async function readDiscussionCreationAdmissionInTx(tx: Tx, input: DiscussionCreationInput) {
    const request = input.request;
    const admissionSessionIds = [input.producer?.kind === 'agent' ? input.producer.sessionId : undefined, input.authentication.sessionRuntimePrincipal?.sessionId,
        ...(request.anchor?.kind === 'session' ? [request.anchor.sessionId] : []),
        ...(request.firstMessage.mentionedSessionIds ?? []),
        ...(request.participants ?? []).flatMap(participant => participant.kind === 'session' ? [participant.sessionId] : []),
    ].filter((id): id is string => typeof id === 'string');
    const source = discussionArtifactSource(request.firstMessage.replyTarget);
    const sourceAudienceAccountIds = await readDiscussionDocSourceAuthorityAccountIdsInTx(tx, source);
    const { returnedEdition } = request.firstMessage;
    const editionAccounts = returnedEdition ? [
        ...await resolveArtifactAudienceInTx(tx, returnedEdition.artifactId),
        ...await readResourceGrantPrincipalsAudienceInTx(tx, { ownerAccountId: input.actorAccountId, principals: returnedEdition.recipients }),
    ] : [];
    const task = request.anchor?.kind === 'task' && isInternalTaskReferenceV1(request.anchor.entry)
        ? await resolveTaskAnchorInTx(tx, { ...input, ref: request.anchor.entry, includeAudience: true, includeKey: true }) : undefined;
    const admissionAccountIds = [input.actorAccountId,
        ...(request.participants ?? []).flatMap(participant => participant.kind === 'account' ? [participant.accountId] : []),
        ...(task?.ok ? task.value.audienceAccountIds ?? [] : []),
        ...sourceAudienceAccountIds, ...editionAccounts];
    const admissionAudience = await readSessionAccountCursorAudienceInTx(tx, admissionSessionIds, admissionAccountIds);
    return { admissionAudience, admissionSessionIds, admissionAccountIds, sourceAudienceAccountIds, task,
        artifactId: source?.ref.artifactId ?? null, returnedEdition, actorAccountId: input.actorAccountId };
}

async function fenceDiscussionCreationAdmissionInTx(tx: Tx,
    { admissionAudience, admissionSessionIds, admissionAccountIds, artifactId, returnedEdition, actorAccountId }: Awaited<ReturnType<typeof readDiscussionCreationAdmissionInTx>>) {
    await fenceSessionAccountCursorAudienceInTx(tx, admissionAudience, admissionSessionIds, admissionAccountIds, {
        intent: artifactId || returnedEdition ? await resolveArtifactPublicationAdmissionIntent(tx) : 'content',
    });
    const artifactIds = [...new Set([...(artifactId ? [artifactId] : []), ...(returnedEdition ? [returnedEdition.artifactId] : [])])].sort();
    for (const id of artifactIds) {
        await acquireArtifactPublicationLocksInTx(tx, id, admissionAudience.accountIds, { intent: 'content',
            ...(id === returnedEdition?.artifactId ? { publicationGrants: { ownerAccountId: actorAccountId, principals: returnedEdition.recipients } } : {}),
        });
    }
}

/** Both transports fence the complete cohort before reading publisher or domain authority. */
export async function prepareDiscussionCreationMutationAccounts(input: DiscussionCreationInput): Promise<(tx: Tx) => Promise<void>> {
    if (getDbProviderFromEnv(process.env, 'postgres') === 'sqlite') return async () => {};
    const parsed = DiscussionCreateRequestV1Schema.safeParse(input.request);
    if (!parsed.success) return async () => {};
    const admission = await inReadSnapshot(tx =>
        readDiscussionCreationAdmissionInTx(tx, { ...input, request: parsed.data }));
    return tx => fenceDiscussionCreationAdmissionInTx(tx, admission);
}

type PreparedDiscussionCreationAdmission = Awaited<ReturnType<typeof readDiscussionCreationAdmissionInTx>>;

/** Sent with the person's own sign-in: no Session, computer, API token or Embed visitor acting for them. */
function isPersonsOwnPost({ authentication, producer }: Actor & { producer?: DiscussionProducerV1 }): boolean {
    return authentication.authority === 'present_user' && !producer && !authentication.signedSession
        && !authentication.sessionRuntimePrincipal && !authentication.sentByEmbedVisitor
        && !authentication.apiTokenGrant && !authentication.admittedApiTokenGrant;
}

function admitsReturnedEditionRequest(input: Actor & { producer?: DiscussionProducerV1 }, request: DiscussionPostRequestV1) {
    if (!request.returnedEdition) return true;
    if (!isPersonsOwnPost(input) || request.reviewedAudience === undefined
        || request.attachments?.length || request.replyTarget) return false;
    if (request.content.t === 'encrypted') return true;
    const content = DiscussionMessageContentV1Schema.safeParse(request.content.v);
    return content.success && readDiscussionReturnedEditions(content.data).some(edition => edition.artifactId === request.returnedEdition?.artifactId);
}

async function grantReturnedEditionInTx(tx: Tx, actor: Actor, edition: DiscussionReturnedEditionV1) {
    const result = await grantArtifactViewForPublicationInTx(tx, { ...actor, ...edition });
    if (result.ok) return null;
    switch (result.error) {
        case 'artifact_subject_not_found': return 'discussion_subject_not_found';
        case 'artifact_subject_ineligible': return 'discussion_subject_ineligible';
        default: return 'discussion_post_denied';
    }
}

/** Creates the resource and first post atomically; retry identity belongs to the creator, not an anchor. */
export async function createDiscussionInTx(
    tx: Tx,
    input: DiscussionCreationInput,
    preparedAdmission?: PreparedDiscussionCreationAdmission,
): Promise<DiscussionResult<DiscussionCreateResponseV1>> {
    const parsed = DiscussionCreateRequestV1Schema.safeParse(input.request);
    if (!parsed.success) return discussionFailure('discussion_invalid_content');
    let request = parsed.data;
    const { reviewedAudience, returnedEdition } = request.firstMessage;
    if (!admitsReturnedEditionRequest(input, request.firstMessage)) return discussionFailure('discussion_post_denied');
    if (reviewedAudience !== undefined && (request.anchor?.kind !== 'task' || !isInternalTaskReferenceV1(request.anchor.entry))) {
        return discussionFailure('discussion_invalid_content');
    }
    const creationAdmission = preparedAdmission ?? await readDiscussionCreationAdmissionInTx(tx, { ...input, request });
    if (!preparedAdmission) await fenceDiscussionCreationAdmissionInTx(tx, creationAdmission);
    if (!await isDiscussionCredentialCurrentInTx(tx, { accountId: input.actorAccountId, authentication: input.authentication })) {
        return discussionFailure('discussion_post_denied');
    }
    // A signed Session without the person's own sign-in answers where it takes part and starts nothing for the Account.
    if (input.authentication.signedSession && await readDiscussionSessionScopeInTx(tx, input.authentication) !== null) {
        return discussionFailure('discussion_publication_context_unavailable');
    }
    const runtime = input.authentication.sessionRuntimePrincipal;
    const rawProducer = input.producer ?? (runtime ? { v: 1 as const, kind: 'agent' as const, sessionId: runtime.sessionId } : undefined);
    let producer: DiscussionProducerV1 | undefined;
    if (rawProducer) {
        const parsedProducer = DiscussionProducerV1Schema.safeParse(rawProducer);
        if (!parsedProducer.success) return discussionFailure('discussion_post_denied');
        if (parsedProducer.data.kind === 'workflow') {
            const custody = input.workflowCanvasCreation;
            const identity = parsedProducer.data;
            if (!custody) return discussionFailure('discussion_workflow_custody_missing');
            const { result } = custody.source;
            if (runtime || request.anchor?.kind !== 'canvas' || request.firstMessage.replyTarget?.kind !== 'canvas_node'
                || identity.outcome !== 'answer' || identity.execution.kind === 'not_started'
                || identity.runId !== result.runId || identity.invocationRecordId !== result.invocationRecordId
                || identity.invocationAttempt !== result.invocationAttempt) {
                return discussionFailure('discussion_workflow_producer_mismatch');
            }
            const row = await tx.workflowRunInvocation.findFirst({ where: {
                id: result.invocationRecordId,
                runId: identity.runId,
                run: { accountId: input.actorAccountId, workflowAcceptedSnapshotEnvelope: { not: null } },
            }, select: { attempt: true, lifecycle: true } });
            if (row?.attempt.toString() !== result.invocationAttempt || row.lifecycle !== 'completed') {
                return discussionFailure('discussion_workflow_producer_mismatch');
            }
            const localId = deriveWorkflowCanvasDiscussionLocalIdV1(custody.source);
            request = {
                ...request,
                creationLocalId: deriveCanvasCommentDiscussionCreationLocalIdV1({ ref: request.anchor.canvas.ref, localId }),
                firstMessage: { ...request.firstMessage, localId },
            };
        } else {
            if (input.workflowCanvasCreation || parsedProducer.data.kind !== 'agent'
                || parsedProducer.data.replyReturn !== undefined || parsedProducer.data.actionRequestAttributionV1 !== undefined
                || (runtime && runtime.sessionId !== parsedProducer.data.sessionId)) return discussionFailure('discussion_post_denied');
            const session = await tx.session.findUnique({ where: { id: parsedProducer.data.sessionId }, select: { accountId: true, archivedAt: true } });
            if (!session || session.accountId !== input.actorAccountId || session.archivedAt) return discussionFailure('discussion_post_denied');
        }
        producer = parsedProducer.data;
    } else if (input.workflowCanvasCreation) return discussionFailure('discussion_workflow_producer_mismatch');
    // Atomic creation has no existing participant roster. The credential's
    // exact runtime was checked above; only this create/rejoin projection uses
    // its owner's Account access. Ordinary reads/posts retain participant admission.
    const { sessionRuntimePrincipal: _runtime, ...creatorAuthentication } = input.authentication;
    const existing = await tx.discussion.findUnique({ where: { createdByAccountId_creationLocalId: {
        createdByAccountId: input.actorAccountId, creationLocalId: request.creationLocalId,
    } }, select: { id: true, createdByAccountId: true, creationEqualityEvidenceV1: true } });
    if (existing) {
        if (request.anchor?.kind === 'task'
            && existing.id !== await readTaskDiscussionIdForAnchorInTx(tx, input.actorAccountId, request.anchor.entry)) {
            return discussionFailure('discussion_idempotency_conflict');
        }
        const refusals = new Map<string, DiscussionFailure>();
        const context = await resolveDiscussionContextInTx(tx, { discussionId: existing.id, accountId: input.actorAccountId,
            authentication: creatorAuthentication, refusals });
        if (!context) return refusals.get(existing.id) ?? discussionFailure('discussion_not_found');
        const intent = messageIntent(context.storageMode, request.firstMessage);
        const evidence = creationEvidence(context.storageMode, request);
        if ('error' in intent) return discussionFailure(intent.error);
        if ('error' in evidence) return discussionFailure(evidence.error);
        const first = await readMessageByLocalIdInTx(tx, existing.id, intent.localId);
        if (!first || existing.createdByAccountId !== input.actorAccountId || first.authorAccountId !== input.actorAccountId
            || !equalEvidence(existing.creationEqualityEvidenceV1, evidence) || !equalEvidence(first.requestEqualityEvidenceV1, intent.evidence)
            || !equalProducer(first.producerV1, producer)
            || (first.docEditProposalDispositionV1 != null) !== intent.docEditProposal) return discussionFailure('discussion_idempotency_conflict');
        if (!await admitDiscussionAttachmentsInTx(tx, { ownerAccountId: context.ownerAccountId, mode: context.storageMode,
            request: request.firstMessage, plainReferences: intent.plainAttachmentReferences,
            existingMessageId: first.id })) return discussionFailure('discussion_idempotency_conflict');
        const messageAdmissions = new Map<string, AdmittedDiscussionMessageRow>();
        const admitted = admitDiscussionStoredMessage(first, context.storageMode, messageAdmissions);
        if (!admitted.ok) return admitted;
        const sources = await resolveDiscussionDocSourcesInTx(tx, { discussionId: existing.id, admittedMessages: [admitted.value] });
        if (!sources.ok) return sources;
        const discussion = await readDiscussionRowInTx(tx, { discussionId: existing.id });
        if (!discussion) return discussionFailure('discussion_not_found');
        const source = await admitDiscussionDocSourceInTx(tx, { ...input, authentication: creatorAuthentication, source: sources.value.get(first.id) ?? null,
            commentedArtifactId: discussion.anchorArtifactId,
            destination: { kind: 'resource', resourceId: existing.id, adapter: discussionContextStorageAdapter } });
        if (!source.ok) return source;
        const sourceQuote = await admitDiscussionSecondOpinionSourceInTx(tx, { ...input, authentication: creatorAuthentication,
            anchor: discussion.anchorV1, destination: { kind: 'resource', resourceId: existing.id, adapter: discussionContextStorageAdapter } });
        if (!sourceQuote.ok) return sourceQuote;
        const projected = await projectDiscussionForViewerInTx(tx, { context, discussion,
            viewerAccountId: input.actorAccountId, authentication: input.authentication, messageAdmissions });
        if (!projected.ok) return projected;
        const actors = await projectDiscussionAccountActorsInTx(tx, [admitted.value]);
        const [firstMessage] = await projectDiscussionMessageDeliveriesInTx(tx, [projectDiscussionMessageV1(admitted.value, input.actorAccountId,
            actors.messages[0]?.accountActor ?? null, actors.messages[0]?.requesterAccountActor ?? null)]);
        return discussionSuccess({ discussion: projected.value, firstMessage: firstMessage! });
    }
    if (request.replayOnly) return discussionFailure('discussion_creation_required');
    let anchor = request.anchor;
    let anchorId: string | undefined;
    let ownerAccountId = input.actorAccountId;
    let task: TaskAnchorContext | undefined;
    if (anchor?.kind === 'task') {
        if (discussionArtifactSource(request.firstMessage.replyTarget)) return discussionFailure('discussion_invalid_reply_target');
        if (isInternalTaskReferenceV1(anchor.entry)) {
            if (request.participants?.some(participant => participant.kind === 'account')) return discussionFailure('discussion_task_share_required');
            const taskInput = { actorAccountId: input.actorAccountId, authentication: creatorAuthentication, ref: anchor.entry,
                includeAudience: true, includeKey: true };
            const admitted = await admitTaskDiscussionCreationInTx(tx, taskInput, creationAdmission.task);
            if (!admitted.ok) return admitted;
            if (!await lockTaskMutationInTx(tx, { ...admitted.value.address, actorAccountId: input.actorAccountId })) return discussionFailure('discussion_not_found');
            const reuseAdmittedTask = getDbProviderFromEnv(process.env, 'postgres') === 'sqlite'
                && input.authentication.sessionRuntimePrincipal === undefined
                && admitted.value.key !== undefined;
            const current = reuseAdmittedTask
                ? admitted
                : await admitTaskDiscussionCreationInTx(tx, taskInput);
            if (!current.ok) return current;
            task = current.value;
            ownerAccountId = task.address.ownerAccountId;
            anchorId = taskDiscussionId(task.row.id);
            anchor = { kind: 'task', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(task.address.taskId, ownerAccountId) } };
        } else {
            if (request.taskKey) return discussionFailure('discussion_invalid_content');
            const existingExternal = await findAdmittedExternalTaskDiscussionIdsInTx(tx, {
                actorAccountId: input.actorAccountId,
                authentication: creatorAuthentication,
                ref: anchor.entry,
            });
            if (existingExternal.length > 0) return discussionFailure('discussion_task_thread_exists');
            anchorId = personalExternalTaskDiscussionIdV1(input.actorAccountId, anchor.entry);
        }
        if (await tx.discussion.findUnique({ where: { id: anchorId }, select: { id: true } })) {
            return discussionFailure('discussion_task_thread_exists');
        }
    }
    if (task && (request.dataEncryptionKey || request.recipientKeyEnvelopes)) return discussionFailure('discussion_invalid_recipient_envelope');
    const commentedItem = await readDiscussionCreationItemInTx(tx, { ...input, authentication: creatorAuthentication, request });
    if (!commentedItem.ok) return commentedItem;
    const { commentedArtifactId } = commentedItem.value;
    const itemMode = task?.access.encryptionMode ?? commentedItem.value.encryptionMode;
    if (itemMode !== undefined && request.titleContent.t !== (itemMode === 'plain' ? 'plain' : 'encrypted')) {
        return discussionFailure(reviewedAudience === undefined ? 'discussion_encryption_mode_mismatch' : 'discussion_audience_changed');
    }
    const initial = task && itemMode ? discussionSuccess({ storageMode: itemMode,
        dataEncryptionKey: itemMode === 'plain' ? privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)
            : new TextEncoder().encode(request.taskKey?.wrappedDiscussionKey ?? ''),
        participantAccountIds: [], grantAccountIds: [], recipientKeyEnvelopes: [],
    }) : await validateInitialDiscussionGrantsInTx(tx, { actorAccountId: input.actorAccountId,
        authentication: creatorAuthentication, request, itemMode, sourceAudienceAccountIds: creationAdmission.sourceAudienceAccountIds,
        commentsOnSource: commentedArtifactId !== null });
    if (!initial.ok) return initial;
    if (request.artifactWrappedKey && commentedArtifactId === null) return discussionFailure('discussion_invalid_content');
    const mode = initial.value.storageMode;
    const intent = messageIntent(mode, request.firstMessage);
    const evidence = creationEvidence(mode, request);
    if ('error' in intent) return discussionFailure(intent.error);
    if ('error' in evidence) return discussionFailure(evidence.error);
    if (!await admitDiscussionAttachmentsInTx(tx, { ownerAccountId, mode,
        request: request.firstMessage, plainReferences: intent.plainAttachmentReferences,
        prepared: input.preparedAttachments })) return discussionFailure('discussion_invalid_content');
    if (intent.replyTarget?.kind === 'message') return discussionFailure('discussion_invalid_reply_target');
    const readers = new Set([input.actorAccountId, ...(task?.audienceAccountIds ?? initial.value.participantAccountIds)]);
    const mentionAdmission = task && intent.mentionedAccountIds.length ? (await resolveTaskGrantAccessForAccountsInTx(tx, {
        resourceIds: [task.row.id], accountIds: intent.mentionedAccountIds, authentication: teamReachAuthentication(),
    })).get(task.row.id) : undefined;
    if (intent.mentionedAccountIds.some(id => task ? mentionAdmission?.get(id)?.ok !== true : !readers.has(id))) return discussionFailure(task
        ? 'discussion_task_share_required' : 'discussion_invalid_mention');
    const source = discussionArtifactSource(intent.replyTarget);
    if (anchor?.kind === 'canvas' && (source?.kind !== 'canvas' || anchor.canvas.ref.artifactId !== source.ref.artifactId
        || anchor.canvas.revision.headerVersion !== source.revision.headerVersion
        || anchor.canvas.revision.bodyVersion !== source.revision.bodyVersion)) {
        return discussionFailure('discussion_invalid_reply_target');
    }
    if (!validateDiscussionDocContentSource({ content: intent.content, source, root: source !== null })) {
        return discussionFailure('discussion_invalid_reply_target');
    }
    const admission = await admitDiscussionDocSourceInTx(tx, { ...input, source, sourceWasAdmitted: commentedItem.value.encryptionMode !== undefined, requireEdit: intent.docEditProposal,
        destination: { kind: 'resource', resourceId: request.creationLocalId,
            adapter: newDiscussionContextStorageAdapter({ resourceId: request.creationLocalId, ownerAccountId,
                encryptionMode: mode, participantAccountIds: [...readers].filter(accountId => accountId !== ownerAccountId) }) } });
    if (!admission.ok) return admission;
    if (source) {
        // Source-only membership writers need not hold the Artifact parent.
        // Their Account publication orders this fresh disclosure decision;
        // a rejection must roll back the resource, first post and all cursors.
        beforeAccountChangePublication(tx, [...readers], async client => {
            const current = await admitDiscussionDocSourceInTx(client, { ...input, source, requireEdit: intent.docEditProposal,
                destination: { kind: 'resource', resourceId: request.creationLocalId,
                    adapter: newDiscussionContextStorageAdapter({ resourceId: request.creationLocalId, ownerAccountId,
                        encryptionMode: mode, participantAccountIds: [...readers].filter(accountId => accountId !== ownerAccountId) }) } });
            if (!current.ok) throw new DiscussionCreationRejectedError(current.error);
        });
    }
    const sourceQuote = await admitDiscussionSecondOpinionSourceInTx(tx, { ...input, anchor,
        destination: { kind: 'resource', resourceId: request.creationLocalId,
            adapter: newDiscussionContextStorageAdapter({ resourceId: request.creationLocalId, ownerAccountId,
                encryptionMode: mode, participantAccountIds: [...readers].filter(accountId => accountId !== ownerAccountId) }) } });
    if (!sourceQuote.ok) return sourceQuote;
    if (returnedEdition && task && !await allowsTaskReturnAtVersionInTx(tx, { ...task.address, actorAccountId: input.actorAccountId },
        mode, returnedEdition.expectedTaskVersion)) return discussionFailure('task_version_conflict');
    let taskPromoted = false;
    if (task && mode === 'e2ee') {
        const key = request.taskKey;
        if (!key || !task.key) return discussionFailure('discussion_content_unavailable');
        if (task.key.kind === 'promotion_required' && key.promotion) {
            const promoted = await promoteTaskResourceInTx(tx, task, key.promotion);
            if (!promoted.ok) throw new DiscussionCreationRejectedError(promoted.error === 'task_version_conflict'
                ? 'discussion_data_key_changed' : 'discussion_content_unavailable');
            taskPromoted = true;
        } else if (task.key.kind !== 'task' || !task.key.encryptedDataKey || key.promotion) {
            return discussionFailure('discussion_data_key_changed');
        }
    }
    const now = new Date();
    // The creator's device derives the same id and sealed it into the title.
    const id = anchorId ?? deriveDiscussionIdV1({ createdByAccountId: input.actorAccountId, creationLocalId: request.creationLocalId }) ?? undefined;
    const row = await tx.discussion.create({ data: {
        id,
        ownerAccountId, createdByAccountId: input.actorAccountId, encryptionMode: mode,
        dataEncryptionKey: initial.value.dataEncryptionKey,
        ...(request.artifactWrappedKey ? { artifactWrappedKey: privacyKit.decodeBase64(request.artifactWrappedKey) } : {}),
        creationLocalId: request.creationLocalId, creationEqualityEvidenceV1: evidence,
        // Initial Follow attachments must start before the first committed
        // occurrence. The resource and seq1 become visible in one transaction.
        titleContent: request.titleContent, messageSeq: 0, lastMessageAt: now,
        openCommentCount: request.anchor?.kind === 'doc' && commentedArtifactId !== null ? 1 : 0,
        ...(anchor ? { anchorV1: anchor,
            ...(anchor.kind === 'session' ? { anchorSessionId: anchor.sessionId } : {}),
            ...(commentedArtifactId === null ? {} : { anchorArtifactId: commentedArtifactId }) } : {}),
    }, select: { id: true } });
    await applyInitialDiscussionGrantsInTx(tx, { actorAccountId: input.actorAccountId, discussionId: row.id, initial: initial.value });
    // For an id without a Task, only the initial Account grants contribute to the
    // Discussion audience. The final publication already includes those readers.
    const deferReaderPublication = anchorId === undefined;
    let publishInitialBindingChanges = false;
    // Bind through the same current control/disclosure/key owner as a later Invite.
    // A typed decline unwinds this entire transaction, including earlier slots.
    const sessionKeyOf = (sessionId: string) => {
        const { sessionId: _of, ...key } = request.sessionKeys?.find(key => key.sessionId === sessionId) ?? {};
        return 'sealedContent' in key ? key : undefined;
    };
    for (const participant of request.participants ?? []) {
        if (participant.kind !== 'session') continue;
        const invited = await bindDiscussionExecutableParticipantInTx(tx, { actorAccountId: input.actorAccountId,
            authentication: creatorAuthentication, discussionId: row.id,
            participant: { kind: 'session', sessionId: participant.sessionId }, answerPolicy: participant.answerPolicy,
            sessionKey: sessionKeyOf(participant.sessionId),
            ...(deferReaderPublication ? { deferReaderPublicationUntilCreation: true } : {}) });
        if (!invited.ok) throw new DiscussionCreationRejectedError(invited.error);
        publishInitialBindingChanges ||= deferReaderPublication && invited.value.changed;
    }
    const createdSourceAdapter = newDiscussionContextStorageAdapter({
        resourceId: row.id, ownerAccountId, encryptionMode: mode,
        participantAccountIds: [...readers].filter(accountId => accountId !== ownerAccountId),
    });
    const addressed = await admitAddressedParticipantsInTx(tx, { ...input, authentication: creatorAuthentication,
        discussionId: row.id, storageMode: mode, mentionedSessionIds: intent.mentionedSessionIds, producer,
        canvasComment: intent.canvasComment, sourceAdapter: createdSourceAdapter });
    if (!addressed.ok) throw new DiscussionCreationRejectedError(addressed.error);
    if (reviewedAudience !== undefined && task && !await allowsReviewedFirstTaskDiscussionAudienceInTx(tx, task,
        input.actorAccountId, reviewedAudience, addressed.value.addressedSessionIds)) {
        throw new DiscussionCreationRejectedError('discussion_audience_changed');
    }
    if (returnedEdition) {
        const refusal = await grantReturnedEditionInTx(tx, input, returnedEdition);
        if (refusal) throw new DiscussionCreationRejectedError(refusal);
    }
    const first = await insertMessageInTx(tx, { discussionId: row.id, actorAccountId: input.actorAccountId, seq: 1,
        intent, producer, at: now, ...addressed.value });
    await bindDiscussionAttachmentsInTx(tx, first.id, input.preparedAttachments);
    await tx.discussion.update({ where: { id: row.id }, data: { messageSeq: 1 } });
    // Initial attachment already queues C1's after-commit source hint; its
    // receiver observes this committed seq1, never the uncommitted empty head.
    await initializeDiscussionReadBaselinesInTx(tx, { discussionId: row.id, accountIds: [...readers], lastReadSeq: 0 });
    const context = await resolveDiscussionContextInTx(tx, {
        discussionId: row.id, accountId: input.actorAccountId, authentication: creatorAuthentication,
        includeDiscussionRow: true,
        ...(task && !taskPromoted ? { taskAdmissions: new Map([[row.id, { ok: true as const, value: task }]]) } : {}),
    });
    const discussion = context?.discussionRow ?? await readDiscussionRowInTx(tx, { discussionId: row.id });
    // An invariant failure after writes must roll back, never commit an
    // incomplete resource under a returned domain failure.
    if (!context || !discussion) throw new Error('Created Discussion failed its own grant admission');
    const messageAdmissions = new Map<string, AdmittedDiscussionMessageRow>();
    const admitted = admitDiscussionStoredMessage(first, context.storageMode, messageAdmissions);
    if (!admitted.ok) throw new Error(`Created Discussion message projection failed: ${admitted.error}`);
    const projected = await projectDiscussionForViewerInTx(tx, { context, discussion,
        viewerAccountId: input.actorAccountId, authentication: input.authentication, messageAdmissions });
    if (!projected.ok) throw new Error(`Created Discussion projection failed: ${projected.error}`);
    await publishChangedInTx(tx, row.id, publishInitialBindingChanges, { audienceAccountIds: [...readers],
        skipPublicationAudienceRecheck: !publishInitialBindingChanges });
    const actors = await projectDiscussionAccountActorsInTx(tx, [admitted.value]);
    const [firstMessage] = await projectDiscussionMessageDeliveriesInTx(tx, [projectDiscussionMessageV1(admitted.value, input.actorAccountId,
        actors.messages[0]?.accountActor ?? null, actors.messages[0]?.requesterAccountActor ?? null)]);
    return discussionSuccess({ discussion: projected.value, firstMessage: firstMessage! });
}

export async function createDiscussion(input: Parameters<typeof createDiscussionInTx>[1]): Promise<DiscussionResult<DiscussionCreateResponseV1>> {
    // Admission fences protect current authority; the unique creation identity
    // and reconciliation below adjudicate concurrent inserts. A Serializable
    // snapshot would also conflict with unrelated Account cursor publication.
    return reconcileDiscussionCreationIdentityRace(() => {
        let preparedAdmission: PreparedDiscussionCreationAdmission | undefined;
        return inTx(tx => createDiscussionInTx(tx, input, preparedAdmission), {
            prepare: async () => {
                preparedAdmission = undefined;
                if (getDbProviderFromEnv(process.env, 'postgres') === 'sqlite') return async () => {};
                const parsed = DiscussionCreateRequestV1Schema.safeParse(input.request);
                if (!parsed.success) return async () => {};
                const admission = await inReadSnapshot(tx =>
                    readDiscussionCreationAdmissionInTx(tx, { ...input, request: parsed.data }));
                return async tx => {
                    await fenceDiscussionCreationAdmissionInTx(tx, admission);
                    preparedAdmission = admission;
                };
            },
        });
    });
}

/** Ordinary runtime provenance requires membership, except in a comment thread on a document or design; a validated Workflow original authorizes its exact execution Session. */
async function admitProducerInTx(tx: Tx, input: ExactDiscussion & Readonly<{
    ownerAccountId: string;
    producer?: DiscussionProducerV1; draftReview?: DiscussionDraftReviewV1;
    requesterApprovalArtifactId?: string;
    /** Its person posts this answer themselves. */
    postedByItsPerson?: boolean;
    anchorArtifactId: string | null;
    workflowReply?: SessionMessageReplyProgressV1;
    workflowReturn?: Readonly<{ machineId: string; origin: WorkflowDiscussionOriginV1; expectedParentRevision?: number }>;
}>): Promise<DiscussionResult<DiscussionProducerV1 | undefined>> {
    const runtime = input.authentication.sessionRuntimePrincipal;
    const producer = input.producer ?? (runtime ? { v: 1 as const, kind: 'agent' as const, sessionId: runtime.sessionId } : undefined);
    // Account automation keeps Account authorship on its own resource. It does
    // not acquire Session provenance or another Account's publishing authority.
    if (!producer) return input.authentication.authority === 'present_user'
        || input.actorAccountId === input.ownerAccountId && input.authentication.contentDisclosureSessionId === undefined
        ? discussionSuccess(undefined) : discussionFailure('discussion_post_denied');
    const parsed = DiscussionProducerV1Schema.safeParse(producer);
    if (!parsed.success) return discussionFailure('discussion_post_denied');
    if (parsed.data.kind === 'workflow') return input.workflowReturn && !runtime
        ? discussionSuccess(parsed.data) : discussionFailure('discussion_post_denied');
    if (parsed.data.kind !== 'agent') return discussionFailure('discussion_post_denied');
    if (parsed.data.replyReturn !== undefined || parsed.data.actionRequestAttributionV1 !== undefined
        || (runtime && runtime.sessionId !== parsed.data.sessionId)) return discussionFailure('discussion_post_denied');
    if (input.draftReview) {
        // Bind the opaque review to its publishing Account and Session. The
        // installed host validates the private decision and exact input/body;
        // its full-input signature includes the Discussion identity.
        const artifact = await tx.artifact.findUnique({ where: { id: input.draftReview.artifactId },
            select: { accountId: true, kind: true, approvalSessionId: true, approvalState: true, deletedAt: true } });
        if (!artifact || artifact.deletedAt || artifact.accountId !== input.actorAccountId
            || (input.requesterApprovalArtifactId && artifact.approvalState !== 'executing')
            || decodeArtifactKindV1(artifact.kind).kindHint !== APPROVAL_ARTIFACT_KINDS_V1.builtIn
            || artifact.approvalSessionId !== parsed.data.sessionId) return discussionFailure('discussion_post_denied');
        // Only the trusted publisher transport can assert the private V2
        // review. Its reviewer remains current even when a protected Workflow
        // original admits an implicit leaf without a participant row.
        const reviewer = await resolveDiscussionContextInTx(tx, { discussionId: input.discussionId,
            accountId: input.draftReview.decidingAccountId, authentication: backgroundDeliveryAuthentication() });
        if (!reviewer?.keyReadiness || reviewer.access.level === 'view') return discussionFailure('discussion_post_denied');
        if (input.draftReview.taskReturn) {
            if (input.draftReview.decidingAccountId !== input.actorAccountId) return discussionFailure('discussion_post_denied');
            return discussionSuccess(parsed.data);
        }
    }
    const participant = await tx.discussionParticipant.findUnique({ where: { discussionId_sessionId: { discussionId: input.discussionId, sessionId: parsed.data.sessionId } }, select: { answerPolicy: true, removedAt: true, session: { select: { accountId: true } } } });
    if (!participant && input.workflowReply?.workflow
        && input.workflowReply.discussion?.participantSessionId === parsed.data.sessionId) return discussionSuccess(parsed.data);
    // An Agent opens threads on a document or design without joining them, and may answer there the same way.
    // A Session limited to its own Discussions never gets this far without taking part.
    if (!participant && input.anchorArtifactId && !input.workflowReply) {
        const session = await tx.session.findUnique({ where: { id: parsed.data.sessionId }, select: { accountId: true, archivedAt: true } });
        return session && session.accountId === input.actorAccountId && !session.archivedAt
            ? discussionSuccess(parsed.data) : discussionFailure('discussion_post_denied');
    }
    if (!participant || participant.removedAt || participant.session?.accountId !== input.actorAccountId) return discussionFailure('discussion_post_denied');
    if (participant.answerPolicy === 'drafts_for_approval' && !input.draftReview?.artifactId && !input.postedByItsPerson) return discussionFailure('discussion_post_denied');
    if (!discussionParticipantCanAnswerV1(participant.answerPolicy)) return discussionFailure('discussion_post_denied');
    return discussionSuccess(parsed.data);
}

/** The original message owns concrete addressing; C1 owns current receiver disclosure/admission. */
async function admitAddressedParticipantsInTx(tx: Tx, input: ExactDiscussion & Readonly<{
    storageMode: StorageMode;
    mentionedSessionIds: readonly string[]; producer?: DiscussionProducerV1; informationalReturn?: boolean;
    parentProducerV1?: unknown;
    workflowQuestion?: boolean;
    canvasComment?: boolean;
    sourceAdapter?: ResourceContextStorageAdapter;
    existingDiscussion?: Pick<DiscussionContext, 'access' | 'ownerAccountId'>;
    post?: Readonly<{
        intent: Pick<Intent, 'localId' | 'mentionedAccountIds' | 'docEditProposal' | 'replyTarget'>;
        discussion: Pick<DiscussionRow, 'anchorV1' | 'anchorArtifactId' | 'publicReviewArtifactId' | 'settingsV1'>;
    }>;
}>): Promise<DiscussionResult<{ addressedSessionIds: string[]; watcherSessionIds: string[];
    informationalSessionIds: string[]; directlyAddressedByPersonSessionIds?: string[]; defaultResponderUnavailable?: true; waitingDefaultResponderSlotId?: string }>> {
    const mentions = new Set(input.mentionedSessionIds);
    const ids = new Set(mentions);
    const humanPost = !input.producer && !input.informationalReturn;
    const askEveryMessage = humanPost && !input.workflowQuestion;
    const post = input.post;
    const defaultResponder = post && humanPost && input.authentication.authority === 'present_user'
        && !input.workflowQuestion && !input.canvasComment && !post.intent.docEditProposal
        && discussionAllowsDefaultResponderV1(post.discussion)
        && mentions.size === 0 && post.intent.mentionedAccountIds.length === 0 && !post.intent.replyTarget
        && !isDiscussionNobodyLocalId(post.intent.localId)
        ? readDiscussionDefaultResponder(post.discussion.settingsV1) : undefined;
    let defaultResponderSessionId = defaultResponder?.kind === 'session' ? defaultResponder.sessionId : undefined;
    if (defaultResponderSessionId !== undefined) ids.add(defaultResponderSessionId);
    const repliedProducer = input.parentProducerV1 == null ? null : DiscussionProducerV1StoredSchema.safeParse(input.parentProducerV1);
    if (repliedProducer && !repliedProducer.success) return discussionFailure('discussion_invalid_content');
    const repliedSessionId = repliedProducer?.data.kind === 'agent' ? repliedProducer.data.sessionId : undefined;
    const producerSessionId = input.producer?.kind === 'agent' ? input.producer.sessionId : undefined;
    if (!input.informationalReturn && repliedSessionId !== undefined && repliedSessionId !== producerSessionId) {
        ids.add(repliedSessionId);
    }
    const participants = await tx.discussionParticipant.findMany({ where: { discussionId: input.discussionId, removedAt: null,
        OR: [{ sessionId: { in: [...ids] } },
            ...(defaultResponder?.kind === 'model' ? [{ participantSlotId: defaultResponder.participantSlotId }] : []),
            ...(!input.workflowQuestion ? [{ answerPolicy: 'watches_and_speaks_up', sessionId: { not: null } }] : []),
            ...(askEveryMessage ? [{ answerPolicy: 'every_message', sessionId: { not: null } }] : [])] },
        select: { participantSlotId: true, sessionId: true, modelLaunch: true, answerPolicy: true, session: { select: { archivedAt: true, encryptionMode: true } } } });
    const defaultSlot = defaultResponder?.kind === 'model' ? participants.find(participant =>
        participant.participantSlotId === defaultResponder.participantSlotId && participant.modelLaunch != null) : undefined;
    if (defaultSlot?.sessionId) {
        defaultResponderSessionId = defaultSlot.sessionId;
        ids.add(defaultResponderSessionId);
    }
    const waitingForDefault = defaultSlot?.sessionId === null && discussionParticipantCanAnswerV1(defaultSlot.answerPolicy);
    if ([...mentions].some(id => !participants.some(participant => participant.sessionId === id))) return discussionFailure('discussion_invalid_mention');
    let eligible: Array<Readonly<{ sessionId: string; watcher: boolean; informational: boolean }>> = [];
    for (const participant of participants) {
        if (!participant.sessionId || !discussionParticipantCanAnswerV1(participant.answerPolicy)) continue;
        if (participant.answerPolicy === 'watches_and_speaks_up') {
            if (participant.sessionId === producerSessionId
                || input.informationalReturn && (!ids.has(participant.sessionId)
                    || participant.sessionId === repliedSessionId)) continue;
        } else {
            const explicitlySelected = mentions.has(participant.sessionId) || participant.sessionId === defaultResponderSessionId
                || (ids.has(participant.sessionId) && discussionParticipantCanAnswerReplyV1(participant.answerPolicy));
            if (!explicitlySelected && !(askEveryMessage && participant.answerPolicy === 'every_message')) continue;
        }
        if (!participant.session || participant.session.archivedAt) {
            if (mentions.has(participant.sessionId)) return discussionFailure('discussion_subject_ineligible');
            continue;
        }
        const informational = humanPost && input.canvasComment === true && !mentions.has(participant.sessionId)
            && (ids.has(participant.sessionId) || participant.answerPolicy === 'every_message');
        if (!canDeliverDiscussionContent(input.storageMode, participant.session.encryptionMode)) {
            const directlyAddressed = mentions.has(participant.sessionId)
                || (participant.sessionId === repliedSessionId && ids.has(participant.sessionId));
            if (directlyAddressed && !informational) return discussionFailure('discussion_participant_launch_unavailable');
            continue;
        }
        eligible.push({
            sessionId: participant.sessionId,
            watcher: informational || (participant.answerPolicy === 'watches_and_speaks_up' && !ids.has(participant.sessionId)),
            informational,
        });
    }
    // Invitation admitted the binding through actual Session control and G.
    // Posting is not a new target-control operation, but must re-admit the
    // current destination audience before committing another disclosure.
    // C1/C2 independently recheck before later observation and dispatch.
    const sourceAdapter = input.sourceAdapter ?? discussionContextStorageAdapter;
    const evaluateDisclosure = () => evaluateCurrentResourceContextForSessionsInTx(tx, {
        source: { kind: 'resource', resourceId: input.discussionId, adapter: sourceAdapter },
        destinationSessionIds: eligible.map(participant => participant.sessionId),
    });
    let disclosure = await evaluateDisclosure();
    if (!disclosure.ok && defaultResponderSessionId !== undefined && eligible.some(({ sessionId }) => sessionId === defaultResponderSessionId)) {
        eligible = eligible.filter(({ sessionId }) => sessionId !== defaultResponderSessionId);
        disclosure = await evaluateDisclosure();
    }
    if (!disclosure.ok) return humanPost && input.existingDiscussion
        ? describeDiscussionSessionDisclosureFailureInTx(tx, { ...input, context: input.existingDiscussion, disclosure })
        : discussionFailure('discussion_access_forbidden');
    // New addressed questions disclose the source quote again. If only the
    // default caused a new disclosure, the post can still commit as chat.
    if (post && eligible.length > 0) {
        const sourceQuote = await admitDiscussionSecondOpinionSourceInTx(tx, { ...input, anchor: post.discussion.anchorV1,
            destination: { kind: 'resource', resourceId: input.discussionId, adapter: discussionContextStorageAdapter } });
        if (!sourceQuote.ok) {
            if (eligible.length !== 1 || eligible[0].sessionId !== defaultResponderSessionId) return sourceQuote;
            eligible = [];
        }
    }
    const addressed = eligible.map(participant => participant.sessionId);
    const watchers = eligible.filter(participant => participant.watcher).map(participant => participant.sessionId);
    const informationalSessionIds = eligible.filter(participant => participant.informational).map(participant => participant.sessionId).sort();
    const directlyAddressedByPersonSessionIds = humanPost && input.authentication.verifiedPresentAccountCredential
        ? eligible.filter(({ sessionId, informational }) => !informational && ids.has(sessionId)).map(({ sessionId }) => sessionId).sort()
        : undefined;
    return discussionSuccess({ addressedSessionIds: addressed.sort(), watcherSessionIds: watchers.sort(), informationalSessionIds,
        directlyAddressedByPersonSessionIds,
        ...(waitingForDefault ? { waitingDefaultResponderSlotId: defaultSlot.participantSlotId } : {}),
        ...(defaultResponder && (defaultResponderSessionId === undefined || !addressed.includes(defaultResponderSessionId))
            ? { defaultResponderUnavailable: true as const } : {}) });
}

/** The Session whose Agent asked hears the published answer as information. It never decides whether the answer may be published. */
async function readReturnedAnswerRecipientInTx(tx: Tx, input: ExactDiscussion & Readonly<{
    storageMode: StorageMode;
    parentProducerV1: unknown; answeringSessionId: string; sourceAdapter?: ResourceContextStorageAdapter;
}>): Promise<string | null> {
    const asked = input.parentProducerV1 == null ? null : DiscussionProducerV1StoredSchema.safeParse(input.parentProducerV1);
    if (!asked?.success || asked.data.kind !== 'agent' || asked.data.sessionId === input.answeringSessionId) return null;
    const askingSessionId = asked.data.sessionId;
    const participant = await tx.discussionParticipant.findFirst({ where: { discussionId: input.discussionId, removedAt: null,
        sessionId: askingSessionId, session: { archivedAt: null } },
        select: { answerPolicy: true, session: { select: { encryptionMode: true } } } });
    if (!participant?.session || !discussionParticipantCanAnswerV1(participant.answerPolicy)
        || !canDeliverDiscussionContent(input.storageMode, participant.session.encryptionMode)) return null;
    const disclosure = await evaluateCurrentResourceContextForSessionsInTx(tx, {
        source: { kind: 'resource', resourceId: input.discussionId, adapter: input.sourceAdapter ?? discussionContextStorageAdapter },
        destinationSessionIds: [askingSessionId],
    });
    return disclosure.ok ? askingSessionId : null;
}

/** The one append writer owns sequence, retry equality, targets, authorship and fanout.
 * Both entry points must consume prepareDiscussionPostMutationAccounts for this
 * exact input on every inTx attempt before invoking this prepared-only writer. */
export async function postPreparedDiscussionMessageInTx(tx: Tx, received: ExactDiscussion & Readonly<{
    request: DiscussionPostRequestV1; producer?: DiscussionProducerV1; replyReturn?: SessionMessageDiscussionReplyReturnV1;
    preparedAttachments?: readonly PreparedDiscussionAttachmentWrite[];
    draftReview?: DiscussionDraftReviewV1;
    terminalReturn?: true;
    /** Verified requester decision carried by the installed Machine. */
    requesterApprovalArtifactId?: string;
    /** Protected installed-Machine custody, never accepted from public authored requests. */
    workflowReturn?: Readonly<{ machineId: string; origin: WorkflowDiscussionOriginV1; expectedParentRevision?: number }>;
}>): Promise<DiscussionResult<DiscussionPostDefaultResponderResponseV1>> {
    const parsed = DiscussionPostRequestV1Schema.safeParse(received.request);
    const sessionAnswer = parsed.success ? parsed.data.sessionAnswer : undefined;
    if (sessionAnswer && (!isPersonsOwnPost(received) || received.authentication.externalActionExecutionAuthorized
        || received.replyReturn || received.draftReview || received.workflowReturn || received.terminalReturn)) return discussionFailure('discussion_post_denied');
    const input: typeof received = sessionAnswer ? { ...received, producer: { v: 1 as const, kind: 'agent' as const, sessionId: sessionAnswer.sessionId },
        replyReturn: { serverId: sessionAnswer.serverId, requestLocalId: sessionAnswer.requestLocalId, acceptedTurnId: sessionAnswer.acceptedTurnId } } : received;
    if (input.draftReview?.taskReturn && (!parsed.success || !('reviewedAudience' in parsed.data)
        || typeof parsed.data.reviewedAudience !== 'string')) return discussionFailure('discussion_post_denied');
    if (!parsed.success) return discussionFailure('discussion_invalid_content');
    if (!admitsReturnedEditionRequest(input, parsed.data)) return discussionFailure('discussion_post_denied');
    const returned = input.replyReturn === undefined ? undefined : SessionMessageDiscussionReplyReturnV1Schema.safeParse(input.replyReturn);
    const runtime = input.authentication.sessionRuntimePrincipal;
    const candidateProducer = input.producer ?? (runtime ? { v: 1 as const, kind: 'agent' as const, sessionId: runtime.sessionId } : undefined);
    if (returned && (!returned.success || !candidateProducer || parsed.data.replyTarget?.kind !== 'message'
        || candidateProducer.kind !== 'agent' || runtime && runtime.sessionId !== candidateProducer.sessionId)) return discussionFailure('discussion_post_denied');
    const returnProgress = returned?.success && candidateProducer?.kind === 'agent' && parsed.data.replyTarget?.kind === 'message'
        ? await readSessionInputDiscussionReplyReturnInTx(tx, { accountId: input.actorAccountId, sessionId: candidateProducer.sessionId,
            ...returned.data, discussionId: input.discussionId, parentMessageId: parsed.data.replyTarget.messageId, localId: parsed.data.localId }) : null;
    if (returned && !returnProgress) return discussionFailure('discussion_post_denied');
    if (input.requesterApprovalArtifactId) {
        const original = returnProgress?.returnPublication;
        const outcome = returnProgress?.outcome;
        const request = parsed.data;
        if (!input.terminalReturn || returnProgress?.workflow || original?.kind !== 'approval_pending'
            || original.artifactId !== input.requesterApprovalArtifactId || input.draftReview?.taskReturn
            || outcome?.kind !== 'answer' || !('result' in outcome) || request.content.t !== 'plain'
            || candidateProducer?.kind !== 'agent' || outcome.result.sessionId !== candidateProducer.sessionId
            || candidateProducer.runId || (candidateProducer.toolCallId && candidateProducer.toolCallId !== request.localId)
            || request.mentionedAccountIds.length || request.mentionedSessionIds?.length || request.attachments?.length
            || request.docEditProposal || request.canvasComment
            || request.reviewedAudience || request.returnedEdition || request.guestPassOnSource) return discussionFailure('discussion_post_denied');
        const row = await tx.sessionMessage.findFirst({
            where: { id: outcome.result.messageId, sessionId: outcome.result.sessionId }, select: { content: true },
        });
        const content = StrictSessionStoredMessageContentEnvelopeSchema.safeParse(row?.content);
        const answer = content.success && content.data.t === 'plain' ? projectTranscriptBodySemanticContent(content.data.v) : null;
        if (!isTranscriptAssistantReply(answer) || !isDeepStrictEqual(request.content.v, {
            v: 1, parts: [{ t: 'text', text: answer.text }],
        })) return discussionFailure('discussion_post_denied');
    }
    if (candidateProducer?.kind === 'workflow') {
        const custody = input.workflowReturn;
        const identity = candidateProducer;
        const invocation = custody ? await tx.workflowRunInvocation.findFirst({ where: { id: identity.invocationRecordId,
            runId: identity.runId, run: { ...(custody.expectedParentRevision !== undefined
                ? workflowInvocationObservationRunWhere({ accountId: input.actorAccountId, runId: identity.runId,
                    machineId: custody.machineId, expectedRevision: custody.expectedParentRevision })
                : { accountId: input.actorAccountId, claimedByMachineId: custody.machineId }),
                workflowAcceptedSnapshotEnvelope: { not: null } } }, select: { attempt: true, lifecycle: true } }) : null;
        const question = custody ? await tx.discussionMessage.findFirst({ where: { id: custody.origin.messageId,
            discussionId: input.discussionId }, select: { seq: true } }) : null;
        const expectedLifecycle = identity.outcome === 'answer' || identity.outcome === 'pass' || identity.outcome === 'terminal_no_result'
            ? 'completed' : identity.outcome === 'failed' ? 'failed' : identity.outcome === 'cancelled' ? 'cancelled' : null;
        if (!custody) return discussionFailure('discussion_workflow_custody_missing');
        if (returned) return discussionFailure('discussion_workflow_return_conflict');
        if (runtime) return discussionFailure('discussion_workflow_runtime_principal_conflict');
        if (!invocation) return discussionFailure('discussion_workflow_invocation_custody_mismatch');
        if (invocation.attempt.toString() !== identity.invocationAttempt) return discussionFailure('discussion_workflow_attempt_mismatch');
        if (invocation.lifecycle !== expectedLifecycle) return discussionFailure('discussion_workflow_lifecycle_mismatch');
        if (custody.origin.discussion.discussionId !== input.discussionId) return discussionFailure('discussion_workflow_discussion_mismatch');
        if (!question) return discussionFailure('discussion_workflow_question_missing');
        if (question.seq !== custody.origin.throughSeq) return discussionFailure('discussion_workflow_frontier_mismatch');
        if (parsed.data.replyTarget?.kind !== 'message' || parsed.data.replyTarget.messageId !== custody.origin.messageId) {
            return discussionFailure('discussion_workflow_reply_target_mismatch');
        }
        if (parsed.data.localId !== deriveWorkflowDiscussionReplyLocalIdV1(identity)) return discussionFailure('discussion_workflow_local_id_mismatch');
    } else if (input.workflowReturn) return discussionFailure('discussion_workflow_producer_mismatch');
    let authentication = input.authentication;
    if (returnProgress?.workflow && (runtime || authentication.signedSession)) {
        if (!await isDiscussionCredentialCurrentInTx(tx, {
            accountId: input.actorAccountId, authentication: input.authentication,
        })) return discussionFailure('discussion_post_denied');
        // This exact protected original grants publication, not general runtime
        // membership or access to another Discussion operation.
        const { sessionRuntimePrincipal: _principal, signedSession: _signedSession, ...accountAuthentication } = authentication;
        authentication = accountAuthentication;
    }
    const refusals = new Map<string, DiscussionFailure>();
    const context = await resolveDiscussionContextInTx(tx, { discussionId: input.discussionId, accountId: input.actorAccountId,
        authentication, lockMembershipAuthority: true, includeActorAudience: true, includeDiscussionRow: true, refusals });
    if (!context) return refusals.get(input.discussionId) ?? discussionFailure('discussion_publication_context_unavailable');
    const discussion = context.discussionRow ?? await readDiscussionRowInTx(tx, input);
    if (!discussion) return discussionFailure('discussion_not_found');
    const admitted = await admitProducerInTx(tx, { ...input, authentication, ownerAccountId: context.ownerAccountId,
        ...(sessionAnswer ? { postedByItsPerson: true } : {}),
        anchorArtifactId: discussion.anchorArtifactId, ...(returnProgress?.workflow ? { workflowReply: returnProgress } : {}) });
    if (!admitted.ok) return admitted;
    let producer = admitted.value;
    const intent = messageIntent(context.storageMode, parsed.data);
    if ('error' in intent) {
        if (parsed.data.reviewedAudience !== undefined
            && parsed.data.content.t !== (context.storageMode === 'plain' ? 'plain' : 'encrypted')
            && !await readMessageByLocalIdInTx(tx, discussion.id, parsed.data.localId)) {
            return discussionFailure('discussion_audience_changed');
        }
        return discussionFailure(intent.error);
    }
    // Decline releases the original return; it is never a public reply outcome.
    const originalOutcome = returnProgress?.outcome;
    if (originalOutcome?.kind === 'declined') return discussionFailure('discussion_post_denied');
    // A committed explicit body answers the original, even when its native
    // final was empty or failed before the person approved publication. Only
    // the verified host final-return path preserves a non-answer outcome.
    const terminalOutcome = input.terminalReturn && originalOutcome && originalOutcome.kind !== 'answer'
        ? originalOutcome.kind
        : undefined;
    if (returned?.success && producer?.kind === 'agent' && returnProgress) producer = { ...producer,
        ...(returnProgress.workflow ? { runId: returnProgress.workflow.runId } : {}),
        ...(returnProgress.actionRequestAttributionV1 ? { actionRequestAttributionV1: returnProgress.actionRequestAttributionV1 } : {}),
        ...(returned.data.acceptedTurnId ? { sourceSession: { sourceSessionId: producer.sessionId,
            sourceTurnId: returned.data.acceptedTurnId, sourceInputId: returned.data.requestLocalId, via: 'action' as const } } : {}),
        replyReturn: { ...returned.data, outcome: terminalOutcome ?? 'answer' },
    };
    const existing = await readMessageByLocalIdInTx(tx, discussion.id, intent.localId);
    const target = await resolveDiscussionReplyTargetInTx(tx, { discussionId: discussion.id, replyTarget: intent.replyTarget,
        includeParentProducer: !existing });
    if (!target.ok) return target;
    const { source, parentProducerV1 } = target.value;
    if (!validateDiscussionDocContentSource({ content: intent.content, source, root: !!discussionArtifactSource(intent.replyTarget) })) {
        return discussionFailure('discussion_invalid_reply_target');
    }
    const sourceAdmission = await admitDiscussionDocSourceInTx(tx, { ...input, authentication, source, requireEdit: intent.docEditProposal,
        commentedArtifactId: discussion.anchorArtifactId,
        destination: { kind: 'resource', resourceId: discussion.id, adapter: discussionContextStorageAdapter } });
    if (!sourceAdmission.ok) return sourceAdmission;
    if (existing) {
        if (existing.authorAccountId !== input.actorAccountId || !equalEvidence(existing.requestEqualityEvidenceV1, intent.evidence)
            || !equalProducer(existing.producerV1, producer)
            || (existing.docEditProposalDispositionV1 != null) !== intent.docEditProposal) return discussionFailure('discussion_idempotency_conflict');
        if (!await admitDiscussionAttachmentsInTx(tx, { ownerAccountId: context.ownerAccountId, mode: context.storageMode,
            request: parsed.data, plainReferences: intent.plainAttachmentReferences,
            existingMessageId: existing.id })) return discussionFailure('discussion_idempotency_conflict');
        const admitted = admitDiscussionStoredMessage(existing, context.storageMode);
        if (!admitted.ok) return admitted;
        // An opaque equality tag cannot make caller-supplied metadata the
        // authority for disclosing the already committed message on retry.
        const storedSources = await resolveDiscussionDocSourcesInTx(tx, { discussionId: discussion.id, admittedMessages: [admitted.value] });
        if (!storedSources.ok) return storedSources;
        const storedAdmission = await admitDiscussionDocSourceInTx(tx, { ...input, authentication, source: storedSources.value.get(existing.id) ?? null,
            commentedArtifactId: discussion.anchorArtifactId,
            destination: { kind: 'resource', resourceId: discussion.id, adapter: discussionContextStorageAdapter } });
        if (!storedAdmission.ok) return storedAdmission;
        const actors = await projectDiscussionAccountActorsInTx(tx, [admitted.value]);
        const [message] = await projectDiscussionMessageDeliveriesInTx(tx, [projectDiscussionMessageV1(admitted.value, input.actorAccountId,
            actors.messages[0]?.accountActor ?? null, actors.messages[0]?.requesterAccountActor ?? null)]);
        // Held addresses still carry an outstanding receiver obligation.
        const pendingReceivers = message!.participantDeliveryV1?.filter(delivery => delivery.disposition !== 'failed')
            .map(delivery => delivery.participantSessionId) ?? [];
        if (pendingReceivers.length) await invalidateSessionRelationProjectionsInTx(tx, pendingReceivers);
        return discussionSuccess({ message: message!, messageSeq: discussion.messageSeq });
    }
    if (sessionAnswer && !(returnProgress && isDiscussionAnswerUndecided(returnProgress))) return discussionFailure('discussion_post_denied');
    if (!context.keyReadiness) return discussionFailure('discussion_content_unavailable');
    if (context.access.level === 'view') return discussionFailure('discussion_publication_read_only');
    if (discussion.archivedAt) return discussionFailure('discussion_archived');
    if (context.plainReplyBlockedByItemMode) return discussionFailure('discussion_encryption_mode_mismatch');
    const { guestPassOnSource, reviewedAudience, returnedEdition } = parsed.data;
    if (guestPassOnSource && (discussion.publicReviewArtifactId !== null || producer || intent.replyTarget
        || intent.mentionedAccountIds.length || intent.mentionedSessionIds.length || intent.docEditProposal || intent.canvasComment)) {
        return discussionFailure('discussion_post_denied');
    }
    if (guestPassOnSource && reviewedAudience === undefined) return discussionFailure('discussion_audience_changed');
    if (!await admitDiscussionAttachmentsInTx(tx, { ownerAccountId: context.ownerAccountId, mode: context.storageMode,
        request: parsed.data, plainReferences: intent.plainAttachmentReferences,
        prepared: input.preparedAttachments })) return discussionFailure('discussion_invalid_content');
    const readable = await filterAccountsWithCurrentDiscussionReadAccessInTx(tx, { discussionId: discussion.id, accountIds: intent.mentionedAccountIds,
        authentication: teamReachAuthentication() });
    const missingAccountIds = intent.mentionedAccountIds.filter(id => !readable.has(id));
    if (missingAccountIds.length > 0) return isManagedTaskDiscussionId(discussion.id) ? discussionFailure('discussion_task_share_required')
        : { ...discussionFailure('discussion_invalid_mention'), missingAccountIds };
    const postSourceAdapter = context.audienceAccountIds ? newDiscussionContextStorageAdapter({
        resourceId: discussion.id, ownerAccountId: context.ownerAccountId, encryptionMode: context.storageMode,
        participantAccountIds: context.audienceAccountIds.filter(accountId => accountId !== context.ownerAccountId),
    }) : undefined;
    const addressed = await admitAddressedParticipantsInTx(tx, { ...input, authentication, producer, parentProducerV1,
        storageMode: context.storageMode, mentionedSessionIds: intent.mentionedSessionIds,
        workflowQuestion: isDiscussionWorkflowQuestionLocalId(intent.localId),
        informationalReturn: guestPassOnSource !== undefined || returnProgress !== null
            || input.workflowReturn !== undefined || input.draftReview?.taskReturn === true,
        canvasComment: intent.canvasComment,
        sourceAdapter: postSourceAdapter, existingDiscussion: context, post: { intent, discussion } });
    if (!addressed.ok) return addressed;
    const returnedTo = returnProgress && !terminalOutcome && producer?.kind === 'agent'
        ? await readReturnedAnswerRecipientInTx(tx, { ...input, storageMode: context.storageMode, parentProducerV1,
            answeringSessionId: producer.sessionId, sourceAdapter: postSourceAdapter }) : null;
    // An explicit mention in the answer stays a new ask.
    if (returnedTo && !addressed.value.addressedSessionIds.includes(returnedTo)) {
        for (const ids of [addressed.value.addressedSessionIds, addressed.value.watcherSessionIds, addressed.value.informationalSessionIds]) {
            ids.push(returnedTo);
            ids.sort();
        }
    }
    if (reviewedAudience !== undefined && !await allowsReviewedDiscussionAudienceInTx(tx, context, discussion,
        input.actorAccountId, reviewedAudience, addressed.value.addressedSessionIds)) {
        return discussionFailure('discussion_audience_changed');
    }
    if (guestPassOnSource) {
        const source = await admitGuestReviewPassOnSourceInTx(tx, {
            actorAccountId: input.actorAccountId, authentication, source: guestPassOnSource,
        });
        if (!source.ok) return source;
    }
    const at = new Date();
    const anchor = DiscussionAnchorV1Schema.safeParse(discussion.anchorV1);
    if (returnedEdition) {
        const address = anchor.success && anchor.data.kind === 'task' && isManagedTaskDiscussionId(discussion.id)
            ? internalTaskAddressFromRefV1(anchor.data.entry, context.ownerAccountId) : null;
        if (!address) return discussionFailure('discussion_post_denied');
        const taskActor = { ...address, actorAccountId: input.actorAccountId };
        if (!await allowsTaskReturnAtVersionInTx(tx, taskActor, context.storageMode, returnedEdition.expectedTaskVersion)) {
            return discussionFailure('task_version_conflict');
        }
        const refusal = await grantReturnedEditionInTx(tx, input, returnedEdition);
        if (refusal) return discussionFailure(refusal);
    }
    const newDocRoot = intent.replyTarget?.kind === 'doc_passage' && anchor.success && anchor.data.kind === 'doc'
        && intent.replyTarget.doc.ref.artifactId === anchor.data.doc.ref.artifactId;
    const allocated = await tx.discussion.update({ where: { id: discussion.id }, data: { messageSeq: { increment: 1 }, lastMessageAt: at,
        ...(newDocRoot ? { openCommentCount: { increment: 1 } } : {}) }, select: { messageSeq: true } });
    if (isManagedTaskDiscussionId(discussion.id) && intent.mentionedAccountIds.length > 0) {
        await initializeDiscussionReadBaselinesInTx(tx, { discussionId: discussion.id, accountIds: intent.mentionedAccountIds,
            lastReadSeq: allocated.messageSeq - 1 });
    } else if (discussion.anchorArtifactId !== null) {
        // People who reached the item after this comment started hear about it from here on.
        await initializeDiscussionReadBaselinesInTx(tx, { discussionId: discussion.id, accountIds: context.audienceAccountIds ?? [],
            lastReadSeq: allocated.messageSeq - 1 });
    }
    const message = await insertMessageInTx(tx, { discussionId: discussion.id, actorAccountId: input.actorAccountId, seq: allocated.messageSeq, intent, producer, at, ...addressed.value });
    await bindDiscussionAttachmentsInTx(tx, message.id, input.preparedAttachments);
    // C3 already admitted the destinations whose executable Follow facts changed,
    // including watchers. Other attachments consume no new fact from this post.
    if (addressed.value.addressedSessionIds.length) await invalidateSessionRelationProjectionsInTx(tx, addressed.value.addressedSessionIds);
    if (returned?.success && producer?.kind === 'agent' && !await settleSessionInputDiscussionReplyReturnInTx(tx, {
        accountId: input.actorAccountId, sessionId: producer.sessionId, requestLocalId: returned.data.requestLocalId,
        acceptedTurnId: returned.data.acceptedTurnId, localId: intent.localId,
        workflow: returned.data.workflow,
        publicationRef: { kind: 'discussion', discussion: { serverId: returned.data.serverId, discussionId: discussion.id }, messageId: message.id },
        outcome: terminalOutcome ? sessionMessageReplyEnd(terminalOutcome) : { kind: 'answer', publicationRef: { kind: 'discussion',
            discussion: { serverId: returned.data.serverId, discussionId: discussion.id }, messageId: message.id } },
    })) throw new Error('Discussion publication lost its original reply custody');
    const audienceAccountIds = await publishChangedInTx(tx, discussion.id, false, {
        // A managed Discussion publishes through the Task grant owner, which
        // also qualifies the owner for disclosure independently of thread access.
        audienceAccountIds: isManagedTaskDiscussionId(discussion.id) ? undefined : context.audienceAccountIds,
        ...(producer === undefined && !newDocRoot ? { appendedMessageSeq: allocated.messageSeq } : {}),
    });
    const admittedMessage = admitDiscussionStoredMessage(message, context.storageMode);
    if (!admittedMessage.ok) throw new Error(`Posted Discussion message projection failed: ${admittedMessage.error}`);
    const actors = await projectDiscussionAccountActorsInTx(tx, [admittedMessage.value], [], new Map([[discussion.id, audienceAccountIds]]));
    const [projectedMessage] = await projectDiscussionMessageDeliveriesInTx(tx, [projectDiscussionMessageV1(admittedMessage.value, input.actorAccountId,
        actors.messages[0]?.accountActor ?? null, actors.messages[0]?.requesterAccountActor ?? null)]);
    return discussionSuccess({ message: projectedMessage!, messageSeq: allocated.messageSeq,
        ...(addressed.value.defaultResponderUnavailable ? { defaultResponderUnavailable: true as const } : {}),
        ...(addressed.value.waitingDefaultResponderSlotId ? { waitingDefaultResponderSlotId: addressed.value.waitingDefaultResponderSlotId } : {}) });
}

function discussionPostMutationAudience(input: Parameters<typeof postPreparedDiscussionMessageInTx>[1]) {
    return { ...input, includeParticipantSessions: true, append: { replyTarget: input.request.replyTarget },
        returnedEdition: input.request.returnedEdition,
        additionalSessionIds: [input.request.sessionAnswer?.sessionId, input.producer?.kind === 'agent' ? input.producer.sessionId : undefined, input.authentication.sessionRuntimePrincipal?.sessionId,
            ...(input.request.mentionedSessionIds ?? [])].filter((id): id is string => typeof id === 'string') };
}

/** Public HTTP and trusted publication refresh the same complete cohort per attempt. */
export function prepareDiscussionPostMutationAccounts(input: Parameters<typeof postPreparedDiscussionMessageInTx>[1]) {
    return prepareDiscussionMutationAccounts(discussionPostMutationAudience(input));
}

export async function postDiscussionMessage(input: Parameters<typeof postPreparedDiscussionMessageInTx>[1]): Promise<DiscussionResult<DiscussionPostDefaultResponderResponseV1>> {
    return inTx(tx => postPreparedDiscussionMessageInTx(tx, input), { prepare: () => prepareDiscussionPostMutationAccounts(input) });
}

/** Management depends on the Discussion grant; the source Session's lifecycle is irrelevant. */
async function manageDiscussion(input: ExactDiscussion & Readonly<{
    intent: 'rename' | 'archive' | 'restore'; titleContent?: StrictSessionStoredMessageContentEnvelope;
}>): Promise<DiscussionResult<DiscussionDetailsResponseV1>> {
    return inTx(async tx => {
        if (input.intent === 'rename') await acquireDiscussionMutationAccountsInTx(tx, input);
        const context = await resolveDiscussionContextInTx(tx, { discussionId: input.discussionId, accountId: input.actorAccountId,
            authentication: input.authentication, includeDiscussionRow: true });
        if (!context) return discussionFailure('discussion_not_found');
        if (context.access.level !== 'owner' && context.access.level !== 'admin') return discussionFailure('discussion_manage_denied');
        const discussion = context.discussionRow;
        if (!discussion) return discussionFailure('discussion_not_found');
        let current = discussion;
        let changed = false;
        if (input.intent === 'rename') {
            if (discussion.archivedAt) return discussionFailure('discussion_archived');
            if (!input.titleContent) return discussionFailure('discussion_invalid_content');
            if (!context.keyReadiness) return discussionFailure('discussion_content_unavailable');
            const failure = validateDiscussionStoredContent(input.titleContent, context.storageMode, 'title');
            if (failure) return discussionFailure(failure);
            if (input.titleContent.t === 'plain' && !DiscussionTitleV1Schema.safeParse(input.titleContent.v).success) return discussionFailure('discussion_invalid_content');
            changed = !isDeepStrictEqual(discussion.titleContent, input.titleContent);
            if (changed) current = await tx.discussion.update({ where: { id: discussion.id },
                data: { titleContent: input.titleContent }, select: DISCUSSION_SELECT });
        } else {
            const archivedAt = input.intent === 'archive' ? discussion.archivedAt ?? new Date() : null;
            changed = archivedAt !== discussion.archivedAt;
            if (changed) {
                if (archivedAt) {
                    // A concurrent archive may have committed after this read.
                    // Keep its accepted timestamp and run lifecycle effects only
                    // for the transaction that actually changes the state.
                    const archived = await tx.discussion.updateMany({ where: { id: discussion.id, archivedAt: null }, data: { archivedAt } });
                    changed = archived.count === 1;
                    if (changed) {
                        current = { ...discussion, archivedAt };
                        await withdrawDiscussionInputRepliesInTx(tx, { discussionId: discussion.id });
                        await detachDiscussionFollowSourceInTx(tx, { discussionId: discussion.id });
                    } else {
                        const archivedByOther = await readDiscussionRowInTx(tx, input);
                        if (!archivedByOther) throw new Error('Managed Discussion disappeared inside its transaction');
                        current = archivedByOther;
                    }
                } else {
                    current = await tx.discussion.update({ where: { id: discussion.id }, data: { archivedAt }, select: DISCUSSION_SELECT });
                    const participants = await tx.discussionParticipant.findMany({ where: { discussionId: discussion.id,
                        removedAt: null, sessionId: { not: null } }, select: { sessionId: true } });
                    for (const participant of participants) if (participant.sessionId) await attachDiscussionFollowSourceInTx(tx, {
                        discussionId: discussion.id, destinationSessionId: participant.sessionId,
                    });
                }
            }
        }
        const projected = await projectDiscussionForViewerInTx(tx, { context, discussion: current,
            viewerAccountId: input.actorAccountId, authentication: input.authentication });
        if (!projected.ok) throw new Error(`Managed Discussion projection failed: ${projected.error}`);
        if (changed) await publishChangedInTx(tx, discussion.id, input.intent !== 'rename');
        if (input.intent === 'archive') {
            // Retained owned rows also cover a lost remove response. Lifecycle
            // effects run through ordinary Session Actions after this commit.
            const rows = await tx.discussionParticipant.findMany({ where: { discussionId: discussion.id },
                select: { participantSlotId: true, sessionId: true, modelLaunch: true }, orderBy: { participantSlotId: 'asc' } });
            const ownedSessions = rows.flatMap(row => row.modelLaunch != null && row.sessionId
                ? [{ discussionId: discussion.id, participantSlotId: row.participantSlotId, sessionId: row.sessionId }] : []);
            return discussionSuccess({ discussion: projected.value, ownedSessions });
        }
        return discussionSuccess({ discussion: projected.value });
    }, input.intent === 'rename' ? {} : {
        prepare: () => prepareDiscussionMutationAccounts({ ...input, includeParticipantSessions: true }),
    });
}

export const renameDiscussion = (input: ExactDiscussion & Readonly<{ titleContent: StrictSessionStoredMessageContentEnvelope }>): Promise<DiscussionResult<DiscussionDetailsResponseV1>> => manageDiscussion({ ...input, intent: 'rename' });
export const archiveDiscussion = (input: ExactDiscussion): Promise<DiscussionResult<DiscussionDetailsResponseV1>> => manageDiscussion({ ...input, intent: 'archive' });
export const restoreDiscussion = (input: ExactDiscussion): Promise<DiscussionResult<DiscussionDetailsResponseV1>> => manageDiscussion({ ...input, intent: 'restore' });
