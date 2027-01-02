import { isDeepStrictEqual } from 'node:util';

import { resolveSessionAccessForOperation } from '@/app/session/access/sessionAccess';
import { teamReachAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import type { HomeCloudRequester } from '../cloud/homeCloudRequester';
import { homeCloudPendingRequester, readHomeCloudPendingRequester } from './homeCloudPendingRequester';
import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { getActivePrismaRuntime } from '@/storage/db';
import { decodeStoredSessionMessage } from "@/storage/sessionMessageContent";
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { isTransactionStorageError } from '@/storage/transactionErrors';
import { PENDING_TRANSACTION_RETRY_AFTER_MS } from './pendingTransactionRetry';
import type { SessionRecipientCursor, SessionRecipientPublication } from "@/app/session/changeTracking/markSessionProjectionRecipientsChanged";
import { pendingPublicationResult, type PendingPublicationFields } from "./pendingPublicationResult";
import { activePendingMessageWhere, ordinaryPendingMessageWhere, readPendingCustodyDeliveryStatusesInTx, readPendingQueueCountsInTx } from "./pendingQueueVisibility";
import { parseStoredSessionRuntimeIssue } from '@/app/session/turns/parseSessionTurnState';
import type { PendingClaimCustody, PendingTogetherClaim } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { acquireSessionAccountCursorLocksInTx } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import type { CurrentSessionPublisherAuthority } from "@/app/presence/sessionPublisherPresence";
import {
    fenceExactCurrentPublisherAuthorityInTx,
    type HomeSessionPublisherAuthority,
} from "@/app/session/pending/hasExactCurrentPublisherAuthorityInTx";
import { markPendingStateChangedRecipients } from "@/app/session/pending/markPendingStateChangedRecipients";
import { hasCurrentSessionScopedMachineAccessInTx } from "@/app/api/socket/sessionScopedBinding";
import {
    afterTx,
    inTx,
    type Tx,
    type TransactionResult,
} from "@/storage/inTx";
import { readEncryptionFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { decideRuntimeIdleAdmission, readSessionRuntimeActivityProjectionForPendingDrain } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';
import { isStoredContentKindAllowedForSessionByStoragePolicy, type SessionStoredContentKind } from '@happier-dev/protocol/encryption/storagePolicyDecisions';
import { normalizePendingRequestedActionV1, PendingRequestedActionV1StoredSchema, resolvePendingPriorityInvocation, type PendingRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { PendingProviderActionSchema } from '@happier-dev/protocol/sessions/pending/pendingProviderAction';
import { pendingDeliveryStatusToPersistence } from './pendingDeliveryPersistence';
import { type SessionMessageRole } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import { type SessionInputAdmissionReceiptV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SESSION_TRANSCRIPT_PUBLICATION_SELECT } from "@/app/session/sessionTranscriptPublicationPolicy";
import { resolveSessionMessageRole } from "@/app/session/messageRole/resolveSessionMessageRole";
import { compareSessionMessageContentAndRole } from "@/app/session/sessionTranscriptWrite";
import type { SessionReadyProjectionUpdate } from "@/app/session/sessionWriteService";
import { logger } from "@/utils/logging/log";
import {
    derivePendingSendAsNewLocalId,
    holdsPendingQueuePosition,
    pendingFifoNeedsSuccessors,
    orderedPendingCandidates,
    readBackgroundSteeringInvocation,
    readExactPendingProviderActions,
    readPendingSteerCustody,
    holdsPendingSessionInput,
    RETURNED_CONDITIONAL_STEER_REASON,
    isReleasedCredentialInput,
    isUnavailablePendingProviderPredecessor,
    selectPendingPersonBeforeReports,
    selectPendingProviderInvocation,
    wasRefusedInputSentAgain,
    type PendingClaimForegroundState,
    type PendingProviderAction,
} from "@/app/session/pending/selectPendingProviderInvocation";
import { reconcilePendingActivationAuthorizationForRemovedRequestInTx } from "@/app/session/pending/pendingActivationAuthorization";
import { isSessionFollowReport } from '@/app/session/follow/sessionFollowRuleProgress';
import { readStoredSessionInputAdmissionReceipt, isSessionInputTargetCurrentForPublisherInTx } from '@/app/session/messages/sessionInputAdmission';
import { settleUnacceptedSessionInputReplyInTx } from '@/app/session/messages/sessionMessageReply';
import { type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { projectSessionRuntimeIssueMetadataV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueMetadataV1';
import { readSessionProviderModelTeamCredentialBindingsInTx, validateExistingSessionTeamCredentialResourceInTx } from '@/app/teams/credentials/sessionBinding';
import { deriveDiscussionFollowInputLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import type { PendingClaimRetainedContext } from '@happier-dev/protocol/sessions/pending/retainedPendingContextV1';
import type { PendingClaimCollectionDeferred } from '@happier-dev/protocol/sessions/pending/pendingClaimCollectionV1';
import { isRetainedPendingContextForPublisherInTx, readPendingFollowWakeCoalescingSource, readRetainedPendingCollectionRights } from './retainedPendingContext';
import { readPendingCollectionCandidatesInTx, readPendingTogetherCandidatePredicate, samePendingCollectionRights, type PendingCollectionRights } from './pendingSessionMessageCollection';

type RecipientCursor = SessionRecipientCursor;
class PublisherAuthorityLostError extends Error {}
const pendingMessageEligibleForMaterializationWhere = {
    status: "queued" as const,
    deliveryState: null,
};
const pendingClaimCandidateSelect = {
    localId: true, messageRole: true, requestedAction: true, providerAction: true, inputAdmissionReceipt: true,
    replySourceSessionId: true, replySourceTurnId: true,
    predecessorLocalId: true, autonomousExchangeCause: true, deliveryState: true, deliveryBlockedReason: true, deliveryFailure: true, position: true, createdAt: true, updatedAt: true,
} as const;
export type PendingMaterializationDeliveryStateMode = "provider";
export type PendingMaterializationDeliveryTiming = "after_foreground_ready" | "after_runtime_idle";
export type PendingMaterializationProviderDeliveryState = Readonly<{
    mode: "provider";
    unresolved: boolean;
}>;
export type PendingMaterializationDeliveryState = PendingMaterializationProviderDeliveryState;

export type PendingMaterializationRefusalCause =
    | "socket_session_scope"
    | "provider_delivery_required"
    | "publisher_binding_missing"
    | "publisher_not_registered"
    | "publisher_authority_not_current"
    | "publisher_fence_lost_during_claim"
    | "session_owner_mismatch"
    | "queued_input_target_not_current"
    | "delivering_input_target_not_current"
    | "runtime_activity_revision_mismatch"
    | "home_publisher_cannot_target_run"
    | "home_requester_missing";

type PendingMaterializationRefusal = { ok: false; error: "forbidden" };

type MaterializeNextPendingMessageOutcome =
    | {
        ok: true;
        didMaterialize: false;
        pendingCount: number;
        pendingBlockedCount: number;
        pendingVersion: number;
        localId?: string;
        pendingStateChanged?: boolean;
        recipientCursorsPending?: RecipientCursor[];
        deliveryState?: PendingMaterializationDeliveryState;
      } & ({
          deferredReason?: "waiting_for_foreground_turn" | "waiting_for_runtime_activity" | "runtime_activity_unknown" | "waiting_for_predecessor" | "waiting_for_quota_reset";
      } | PendingClaimCollectionDeferred)
    | {
        ok: true;
        didMaterialize: true;
        didWriteMessage: boolean;
        collectionSuccessorLocalId?: string;
        collectionReleased?: true;
        waitingSendNowLocalIds?: readonly string[];
        message: { id: string | null; seq: number | null; localId: string; messageRole: SessionMessageRole | null; content: PrismaJson.SessionMessageContent; requestedAction: import("@happier-dev/protocol").PendingRequestedActionV1; providerAction: PendingProviderAction; inputAdmissionReceipt: SessionInputAdmissionReceiptV1 | null; sentAgainAfterRefusal?: true; createdAt: Date; updatedAt: Date };
        recipientCursorsMessage: RecipientCursor[];
        recipientCursorsPending: RecipientCursor[];
        pendingCount: number;
        pendingBlockedCount: number;
        pendingVersion: number;
        meaningfulActivityAt?: Date;
        readyProjection?: SessionReadyProjectionUpdate;
        deliveryState?: PendingMaterializationDeliveryState;
      }
    | { ok: false; error: "transaction-unavailable"; retryAfterMs: number }
    | PendingMaterializationRefusal
    | { ok: false; error: "session-not-found" | "invalid-params" | "internal" | "session_input_target_update_required" };

/** A transaction-local proof of a new dispatch claim, never sent on the wire. */
export const freshHomeCloudPendingClaim = Symbol('freshHomeCloudPendingClaim');

export type MaterializeNextPendingMessageResult = MaterializeNextPendingMessageOutcome & {
    [freshHomeCloudPendingClaim]?: true;
    [homeCloudPendingRequester]?: HomeCloudRequester;
    authorAccountId?: string | null;
    sessionPendingStateForPublication?: { pendingCount: number; pendingBlockedCount: number; pendingVersion: number };
    custodyDeliveryStatuses?: Awaited<ReturnType<typeof readPendingCustodyDeliveryStatusesInTx>>;
};

type MaterializeNextPendingMessageInTxResult =
    | Exclude<MaterializeNextPendingMessageResult, PendingMaterializationRefusal>
    | (PendingMaterializationRefusal & { refusalCause: PendingMaterializationRefusalCause });

type PendingMaterializationPublications = PendingPublicationFields<MaterializeNextPendingMessageInTxResult>;

function toSessionMessageContentFromPending(content: PrismaJson.SessionPendingMessageContent): PrismaJson.SessionMessageContent {
    return content;
}

function readPendingInputAdmissionReceipt(value: unknown): SessionInputAdmissionReceiptV1 | null {
    return readStoredSessionInputAdmissionReceipt(value) ?? null;
}

function readMaterializationTranscriptConflict(
    existing: Parameters<typeof compareSessionMessageContentAndRole>[0]["existing"] & { sidechainId: string | null },
    candidate: Parameters<typeof compareSessionMessageContentAndRole>[0]["candidate"],
    targetExecutionRunId: string | null,
    expectedSidechainId: string | null,
): "session_input_target_unavailable" | "unknown" | null {
    if (existing.sidechainId !== expectedSidechainId) {
        return targetExecutionRunId === null ? "unknown" : "session_input_target_unavailable";
    }
    return compareSessionMessageContentAndRole({ existing, candidate }).kind === "match" ? null : "unknown";
}

async function blockPendingClaimInTx(params: {
    tx: Tx;
    committedFence: Date;
    sessionId: string;
    row: Readonly<{ localId: string; updatedAt: Date }>;
    targetExecutionRunId: string | null;
    reason: "session_input_target_unavailable" | "unknown" | "team_access_removed";
    runtimeIssueV1?: SessionRuntimeIssueV1;
    deliveryState: null | "delivering";
    noopDeliveryState: PendingMaterializationDeliveryState;
}): Promise<PendingMaterializationPublications> {
    const blocked = pendingDeliveryStatusToPersistence({
        status: "blocked",
        reason: params.reason,
    });
    const runtimeIssue = params.runtimeIssueV1 && projectSessionRuntimeIssueMetadataV1(params.runtimeIssueV1);
    // The guarded pre-claim write records the one case where Home knows dispatch never began.
    const deliveryFailure = runtimeIssue && params.deliveryState === null
        ? { ...runtimeIssue, disposition: 'rejected_before_effect' } : runtimeIssue;
    const updatedRow = await params.tx.sessionPendingMessage.updateMany({
        where: {
            sessionId: params.sessionId,
            localId: params.row.localId,
            updatedAt: params.row.updatedAt,
            targetExecutionRunId: params.targetExecutionRunId,
            status: "queued",
            deliveryState: params.deliveryState,
            ...(params.deliveryState === null ? { providerAction: null } : {}),
        },
        data: {
            status: blocked.status,
            deliveryState: blocked.deliveryState,
            deliveryBlockedReason: blocked.deliveryBlockedReason,
            discardedReason: blocked.discardedReason,
            ...(deliveryFailure ? { deliveryFailure } : {}),
        },
    });
    if (updatedRow.count !== 1) {
        const current = await params.tx.session.findUniqueOrThrow({
            where: { id: params.sessionId },
            select: { pendingCount: true, pendingBlockedCount: true, pendingVersion: true },
        });
        return {
            ok: true,
            didMaterialize: false,
            ...current,
            deliveryState: params.noopDeliveryState,
        };
    }

    if (params.runtimeIssueV1) {
        await settleUnacceptedSessionInputReplyInTx(params.tx, params.sessionId, params.row.localId, 'failed', params.runtimeIssueV1);
        await reconcilePendingActivationAuthorizationForRemovedRequestInTx({
            tx: params.tx, sessionId: params.sessionId, requestId: params.row.localId,
        });
    }
    const { pendingCount, pendingBlockedCount } = await readPendingQueueCountsInTx(params.tx, {
        sessionId: params.sessionId,
        targetExecutionRunId: null,
    });
    const publisherFence = await params.tx.session.updateMany({
        where: {
            id: params.sessionId,
            active: true,
            archivedAt: null,
            lastActiveAt: params.committedFence,
        },
        data: { pendingCount, pendingBlockedCount, pendingVersion: { increment: 1 } },
    });
    if (publisherFence.count !== 1) throw new PublisherAuthorityLostError();
    const session = await params.tx.session.findUniqueOrThrow({
        where: { id: params.sessionId },
        select: { pendingCount: true, pendingBlockedCount: true, pendingVersion: true },
    });
    const recipientCursorsPending = await markPendingStateChangedRecipients({
        tx: params.tx,
        sessionId: params.sessionId,
        pendingCount: session.pendingCount,
        pendingBlockedCount: session.pendingBlockedCount,
        pendingVersion: session.pendingVersion,
    });
    afterTx(params.tx, () => logger.warn({
        sessionId: params.sessionId,
        localId: params.row.localId,
        targetExecutionRunId: params.targetExecutionRunId,
        reason: params.reason,
    }, "Pending claim blocked"));
    return {
        ok: true,
        didMaterialize: false,
        ...session,
        localId: params.row.localId,
        pendingStateChanged: true,
        recipientCursorsPending,
        deliveryState: params.noopDeliveryState,
    };
}

/**
 * A publisher whose Machine access was withdrawn starts no new turn. Its unclaimed
 * input stays the person's unsent words, held as never dispatched, so the runner
 * has nothing left to admit and the access-loss end can proceed. The App says the
 * withdrawal while access is missing; after a new grant the next publisher releases it.
 */
async function holdWithdrawnPublisherPendingInputInTx(params: {
    tx: Tx;
    authority: CurrentSessionPublisherAuthority;
    sessionId: string;
    targetExecutionRunId: string | null;
    noopDeliveryState: PendingMaterializationDeliveryState;
}): Promise<PendingMaterializationPublications> {
    const where = { sessionId: params.sessionId, targetExecutionRunId: params.targetExecutionRunId,
        status: "queued", deliveryState: null, providerAction: null, AND: ordinaryPendingMessageWhere() } as const;
    const held = await params.tx.sessionPendingMessage.findMany({ where, select: { localId: true } });
    // The main Session's retiring publisher proved these inputs were unclaimed.
    // Its successor settles that pre-dispatch hold when it registers.
    const blocked = pendingDeliveryStatusToPersistence({ status: "blocked", reason: params.targetExecutionRunId === null
        ? "host_retired_before_dispatch" : "session_input_target_unavailable" });
    await params.tx.sessionPendingMessage.updateMany({
        where: { ...where, localId: { in: held.map(row => row.localId) } },
        data: { deliveryState: blocked.deliveryState, deliveryBlockedReason: blocked.deliveryBlockedReason },
    });
    for (const { localId } of held) {
        await reconcilePendingActivationAuthorizationForRemovedRequestInTx({ tx: params.tx, sessionId: params.sessionId, requestId: localId });
    }
    const pendingBlockedCount = await params.tx.sessionPendingMessage.count({
        where: { sessionId: params.sessionId, targetExecutionRunId: null, ...activePendingMessageWhere(), deliveryState: "blocked" },
    });
    const publisherFence = await params.tx.session.updateMany({
        where: { id: params.sessionId, active: true, archivedAt: null, lastActiveAt: params.authority.committedFence },
        data: { pendingBlockedCount, pendingVersion: { increment: 1 } },
    });
    if (publisherFence.count !== 1) throw new PublisherAuthorityLostError();
    const session = await params.tx.session.findUniqueOrThrow({
        where: { id: params.sessionId },
        select: { pendingCount: true, pendingBlockedCount: true, pendingVersion: true },
    });
    const recipientCursorsPending = await markPendingStateChangedRecipients({ tx: params.tx, sessionId: params.sessionId, ...session });
    return { ok: true, didMaterialize: false, ...session, pendingStateChanged: true,
        recipientCursorsPending: [...recipientCursorsPending], deliveryState: params.noopDeliveryState };
}

function isPendingFollowWakeCompanion(row: Readonly<{ requestedAction: unknown; inputAdmissionReceipt: unknown }>,
    providerAction: string | null, retainedSource: string): boolean {
    return providerAction === 'send' && normalizePendingRequestedActionV1(row.requestedAction, 'stored').kind === 'enqueue'
        && readPendingFollowWakeCoalescingSource(row.inputAdmissionReceipt) === retainedSource;
}

async function resolvePendingProviderRejoinInTx(params: {
    tx: Tx;
    /** The caller's read of the fenced Session row in this transaction. */
    session: Readonly<{ encryptionMode: string; seq: number; pendingCount: number; pendingBlockedCount: number; pendingVersion: number;
        pendingPermissionRequestCount: number; pendingUserActionRequestCount: number; active: boolean; archivedAt: Date | null }>;
    authority: CurrentSessionPublisherAuthority | HomeSessionPublisherAuthority;
    committedFence: Date;
    sessionId: string;
    materializedDeliveryState: PendingMaterializationDeliveryState;
    noopDeliveryState: PendingMaterializationDeliveryState;
    targetExecutionRunId: string | null;
    expectedSidechainId: string | null;
    retainedContextLocalIds: readonly string[];
    retainedFollowWakeSource?: string;
}): Promise<PendingMaterializationPublications | null> {
    const session = params.session;
    const row = await params.tx.sessionPendingMessage.findFirst({
        where: { sessionId: params.sessionId, targetExecutionRunId: params.targetExecutionRunId, status: "queued", deliveryState: "delivering", AND: ordinaryPendingMessageWhere(),
            ...(params.retainedContextLocalIds.length ? { localId: { notIn: [...params.retainedContextLocalIds] } } : {}) },
        orderBy: [{ position: "asc" }, { createdAt: "asc" }, { localId: "asc" }],
        select: {
            localId: true,
            messageRole: true,
            content: true,
            requestedAction: true,
            providerAction: true,
            inputAdmissionReceipt: true,
            ...('kind' in params.authority ? { requesterBootstrap: true } : {}),
            createdAt: true,
            updatedAt: true,
        },
    });
    if (!row || (params.retainedFollowWakeSource !== undefined
        && !isPendingFollowWakeCompanion(row, row.providerAction, params.retainedFollowWakeSource))) return null;
    if (!await isSessionInputTargetCurrentForPublisherInTx(params.tx, row.inputAdmissionReceipt, params.authority)) {
        return { ok: false, error: "forbidden", refusalCause: "delivering_input_target_not_current" };
    }
    const requester = 'kind' in params.authority ? readHomeCloudPendingRequester(row.requesterBootstrap) : undefined;
    if ('kind' in params.authority && !requester) return { ok: false, error: "forbidden", refusalCause: "home_requester_missing" };
    if (row.providerAction === null) {
        const blocked = pendingDeliveryStatusToPersistence({
            status: "blocked",
            reason: "delivery_outcome_uncertain",
        });
        await params.tx.sessionPendingMessage.update({
            where: { sessionId_localId: { sessionId: params.sessionId, localId: row.localId }, targetExecutionRunId: params.targetExecutionRunId },
            data: {
                deliveryState: blocked.deliveryState,
                deliveryBlockedReason: blocked.deliveryBlockedReason,
            },
        });
        const pendingBlockedCount = await params.tx.sessionPendingMessage.count({
            where: { sessionId: params.sessionId, targetExecutionRunId: null, ...activePendingMessageWhere(), deliveryState: "blocked" },
        });
        const publisherFence = await params.tx.session.updateMany({
            where: {
                id: params.sessionId,
                active: true,
                archivedAt: null,
                lastActiveAt: params.committedFence,
            },
            data: { pendingBlockedCount, pendingVersion: { increment: 1 } },
        });
        if (publisherFence.count !== 1) throw new PublisherAuthorityLostError();
        const updated = await params.tx.session.findUniqueOrThrow({
            where: { id: params.sessionId },
            select: { pendingCount: true, pendingBlockedCount: true, pendingVersion: true },
        });
        const recipientCursorsPending = await markPendingStateChangedRecipients({
            tx: params.tx,
            sessionId: params.sessionId,
            pendingCount: updated.pendingCount,
            pendingBlockedCount: updated.pendingBlockedCount,
            pendingVersion: updated.pendingVersion,
        });
        return {
            ok: true,
            didMaterialize: false,
            ...updated,
            pendingStateChanged: true,
            recipientCursorsPending: [...recipientCursorsPending],
            deliveryState: params.noopDeliveryState,
        };
    }

    const content = toSessionMessageContentFromPending(row.content as PrismaJson.SessionPendingMessageContent);
    const storageMode = session.encryptionMode === "plain" ? "plain" as const : "e2ee" as const;
    const messageRole = resolveSessionMessageRole({
        content,
        suppliedRole: row.messageRole,
        telemetry: { sessionId: params.sessionId, storageMode, source: "pending-materialization" },
    }).messageRole;
    const existingTranscriptMessage = await params.tx.sessionMessage.findFirst({
        where: { sessionId: params.sessionId, localId: row.localId },
        select: { contentBytes: true, id: true, seq: true, sidechainId: true, content: true, messageRole: true },
    }).then(row => decodeStoredSessionMessage(row));
    const conflict = existingTranscriptMessage && readMaterializationTranscriptConflict(
        existingTranscriptMessage,
        { content, messageRole },
        params.targetExecutionRunId,
        params.expectedSidechainId,
    );
    if (conflict) {
        return await blockPendingClaimInTx({
            tx: params.tx,
            committedFence: params.committedFence,
            sessionId: params.sessionId,
            row,
            targetExecutionRunId: params.targetExecutionRunId,
            reason: conflict,
            deliveryState: "delivering",
            noopDeliveryState: params.noopDeliveryState,
        });
    }
    return {
        ok: true,
        didMaterialize: true,
        didWriteMessage: false,
        ...(requester ? { [homeCloudPendingRequester]: requester } : {}),
        message: {
            id: existingTranscriptMessage?.id ?? null,
            seq: existingTranscriptMessage?.seq ?? null,
            localId: row.localId,
            messageRole,
            content,
            requestedAction: normalizePendingRequestedActionV1(row.requestedAction, 'stored'),
            providerAction: row.providerAction,
            inputAdmissionReceipt: readPendingInputAdmissionReceipt(row.inputAdmissionReceipt),
            ...(wasRefusedInputSentAgain(row.requestedAction) ? { sentAgainAfterRefusal: true as const } : {}),
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
        },
        recipientCursorsMessage: [],
        recipientCursorsPending: [],
        pendingCount: session.pendingCount,
        pendingBlockedCount: session.pendingBlockedCount,
        pendingVersion: session.pendingVersion,
        deliveryState: params.materializedDeliveryState,
    };
}

type MaterializeNextPendingMessageParams = Readonly<{
    actorUserId: string;
    sessionId: string;
    deliveryState: PendingMaterializationDeliveryStateMode;
    deliveryTiming: PendingMaterializationDeliveryTiming;
    foregroundState: PendingClaimForegroundState;
    expectedRuntimeActivityRevision?: number;
    publisherAuthority: CurrentSessionPublisherAuthority | HomeSessionPublisherAuthority;
    deadlineAtMs?: number;
    targetExecutionRunId?: string | null;
    expectedSidechainId?: string | null;
    retainedContext?: PendingClaimRetainedContext;
    collectAfterMinutes?: number | null;
    waitingSendNowLocalIds?: readonly string[];
}> & PendingClaimCustody & PendingTogetherClaim;

export async function materializeNextPendingMessage(
    params: MaterializeNextPendingMessageParams,
): Promise<MaterializeNextPendingMessageResult> {
    const result = await inTx(
        async (tx) => await materializeNextPendingMessageInTx({ ...params, tx }),
        { transactionClass: "pending-materialization", ...(params.deadlineAtMs === undefined ? {} : { deadlineAtMs: params.deadlineAtMs }) },
    ).catch(mapPendingMaterializationError);
    if (!result.ok && result.error === "forbidden") return { ok: false, error: result.error };
    return result;
}

export function mapPendingMaterializationError(error: unknown): MaterializeNextPendingMessageInTxResult {
    if (error instanceof PublisherAuthorityLostError) {
        return { ok: false, error: "forbidden", refusalCause: "publisher_fence_lost_during_claim" };
    }
    if (isTransactionStorageError(error)) {
        return { ok: false, error: "transaction-unavailable", retryAfterMs: PENDING_TRANSACTION_RETRY_AFTER_MS };
    }
    return { ok: false, error: "internal" };
}

export async function materializeNextPendingMessageInTx(
    params: MaterializeNextPendingMessageParams & Readonly<{ tx: Tx }>,
): Promise<TransactionResult<MaterializeNextPendingMessageInTxResult>> {
    return pendingPublicationResult<MaterializeNextPendingMessageInTxResult>(
        async () => {
            const result = await materializeNextPendingMessagePublicationsInTx(params);
            if (!result.ok || !params.custodyLocalIds) return result;
            const custodyDeliveryStatuses = await readPendingCustodyDeliveryStatusesInTx(params.tx, {
                sessionId: params.sessionId,
                localIds: params.custodyLocalIds,
            });
            return { ...result, custodyDeliveryStatuses };
        },
    );
}

async function materializeNextPendingMessagePublicationsInTx(
    params: MaterializeNextPendingMessageParams & Readonly<{ tx: Tx }>,
): Promise<PendingMaterializationPublications> {
    const targetExecutionRunId = params.targetExecutionRunId ?? null;
    const expectedSidechainId = params.expectedSidechainId ?? null;
    if ((targetExecutionRunId === null) !== (expectedSidechainId === null)
        || (targetExecutionRunId !== null && (!targetExecutionRunId.trim() || !expectedSidechainId?.trim()))) {
        return { ok: false, error: "invalid-params" };
    }
    await acquireSessionAccountCursorLocksInTx(params.tx, [params.sessionId]);
    const result = await materializePendingTargetInTx({ ...params, targetExecutionRunId, expectedSidechainId });
    if (!result.ok) return result;
    if (targetExecutionRunId === null) {
        if (!result.didMaterialize || 'kind' in params.publisherAuthority) return result;
        const receipt = result.message.inputAdmissionReceipt;
        if (receipt?.issuer !== 'authenticatedAccount' || receipt.sessionRelationship !== 'sharedEditor'
            || receipt.verifiedPresentUser !== true) return result;

        // Only the native claim projects current steering access. The stored receipt still records who sent it.
        const decision = await resolveSessionAccessForOperation(params.tx, {
            accountId: receipt.actorAccountId,
            sessionId: params.sessionId,
            authentication: teamReachAuthentication(),
            capability: 'submitAgentInput',
        });
        if (decision.status === 'allowed') return result;
        const { verifiedPresentUser: _verifiedPresentUser, ...admissionReceipt } = receipt;
        return { ...result, message: { ...result.message, inputAdmissionReceipt: admissionReceipt } };
    }
    // Session invalidation keeps main counters; only the exact consumer receives Run counts.
    const where = { sessionId: params.sessionId, targetExecutionRunId, status: "queued" as const, AND: ordinaryPendingMessageWhere() };
    const { pendingCount, pendingBlockedCount } = await readPendingQueueCountsInTx(params.tx, {
        sessionId: params.sessionId,
        targetExecutionRunId,
    });
    const author = await params.tx.sessionPendingMessage.findFirst({
        where: { ...where, ...(result.didMaterialize ? { localId: result.message.localId } : result.localId ? { localId: result.localId } : {}) },
        orderBy: [{ position: "asc" }, { createdAt: "asc" }, { localId: "asc" }],
        select: { authorAccountId: true },
    });
    return {
        ...result,
        pendingCount,
        pendingBlockedCount,
        authorAccountId: author?.authorAccountId ?? null,
        sessionPendingStateForPublication: {
            pendingCount: result.pendingCount,
            pendingBlockedCount: result.pendingBlockedCount,
            pendingVersion: result.pendingVersion,
        },
    };
}

async function materializePendingTargetInTx(
    params: MaterializeNextPendingMessageParams & { tx: Tx; targetExecutionRunId: string | null; expectedSidechainId: string | null },
): Promise<PendingMaterializationPublications> {
    const tx = params.tx;
    const actorUserId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const materializedDeliveryState = { mode: "provider", unresolved: true } satisfies PendingMaterializationDeliveryState;
    const noopDeliveryState = { mode: "provider", unresolved: false } satisfies PendingMaterializationDeliveryState;
    const publisherAuthority = params.publisherAuthority;
    const foregroundState = params.foregroundState;
    const deliveryTiming = params.deliveryTiming;
    const pendingMessageCandidateWhere = { targetExecutionRunId: params.targetExecutionRunId, status: "queued" as const };

    if (!actorUserId || !sessionId) return { ok: false, error: "invalid-params" };
    if (params.deliveryState !== "provider" || !publisherAuthority) {
        return { ok: false, error: "forbidden", refusalCause: params.deliveryState !== "provider" ? "provider_delivery_required" : "publisher_binding_missing" };
    }
    if ('kind' in publisherAuthority && params.targetExecutionRunId !== null) {
        return { ok: false, error: "forbidden", refusalCause: "home_publisher_cannot_target_run" };
    }
    if (
        foregroundState !== "ready"
        && foregroundState !== "active_steerable"
        && foregroundState !== "active_unsteerable"
    ) {
        return { ok: false, error: "invalid-params" };
    }
    if (deliveryTiming !== "after_foreground_ready" && deliveryTiming !== "after_runtime_idle") {
        return { ok: false, error: "invalid-params" };
    }

    if (!await fenceExactCurrentPublisherAuthorityInTx(
        tx,
        params.publisherAuthority,
        actorUserId,
        sessionId,
        { admittedWork: true },
    )) return { ok: false, error: "forbidden", refusalCause: "publisher_authority_not_current" };

    // One read of the fenced Session row serves the admission checks, the rejoin and the drain decision:
    // nothing in this transaction writes it before the drain's own counter update.
    const sessionRow = await tx.session.findUnique({
        where: { id: sessionId },
        select: withSessionContentSelect({
            ...SESSION_TRANSCRIPT_PUBLICATION_SELECT,
            primaryTeamId: true,
            encryptionMode: true,
            pendingCount: true,
            pendingBlockedCount: true,
            pendingVersion: true,
            pendingActivationRequestId: true,
            pendingPermissionRequestCount: true,
            pendingUserActionRequestCount: true,
            active: true,
            archivedAt: true,
            lastActiveAt: true,
            runtimeActivityState: true,
            runtimeActivityActiveCount: true,
            runtimeActivityObservedAt: true,
            runtimeActivityRevision: true,
            usageLimitWait: { select: { armed: true, dueAtMs: true } },
            lastRuntimeIssue: true,
        }),
    }).then(decodeSessionStoredContent);
    if (!sessionRow) return { ok: false, error: "session-not-found" };
    if (sessionRow.accountId !== actorUserId) return { ok: false, error: "forbidden", refusalCause: "session_owner_mismatch" };
    const committedFence = sessionRow.lastActiveAt;
    if (params.retainedContext && params.targetExecutionRunId !== null) {
        return { ok: false, error: 'invalid-params' };
    }
    const retainedContextLocalIds = params.retainedContext?.localIds ?? [];
    const collectedLocalIds = new Set(params.retainedContext?.collectedSessionMessageLocalIds);
    const collectionExpectedLocalId = params.retainedContext?.collectionExpectedLocalId;
    const collectionMinutes = params.collectAfterMinutes;
    const collectionEnabled = foregroundState === 'ready' && params.targetExecutionRunId === null
        && !('kind' in publisherAuthority) && typeof collectionMinutes === 'number';
    if (collectedLocalIds.size > 0) {
        if (!collectionEnabled || !collectionExpectedLocalId || [...collectedLocalIds].some(id => !retainedContextLocalIds.includes(id))) {
            return { ok: false, error: 'invalid-params' };
        }
    }
    const waitingForCollectionPredecessor = () => ({
        ok: true, didMaterialize: false, pendingCount: sessionRow.pendingCount, pendingBlockedCount: sessionRow.pendingBlockedCount,
        pendingVersion: sessionRow.pendingVersion, deferredReason: 'waiting_for_predecessor', deliveryState: noopDeliveryState,
    } as const);
    let retainedCollectionRights: PendingCollectionRights | null = null;
    let retainedCollectionReceipt: unknown;
    let retainedFollowWakeSource: string | undefined;
    if (retainedContextLocalIds.length) {
        const retainedRows = await tx.sessionPendingMessage.findMany({
            where: { sessionId, targetExecutionRunId: null, localId: { in: retainedContextLocalIds }, AND: ordinaryPendingMessageWhere() },
            select: { localId: true, status: true, targetExecutionRunId: true, deliveryState: true, deliveryBlockedReason: true, providerAction: true,
                inputAdmissionReceipt: true, autonomousExchangeCause: true },
        });
        if (retainedRows.length !== retainedContextLocalIds.length) return { ok: false, error: 'invalid-params' };
        for (const row of retainedRows) {
            if (collectedLocalIds.has(row.localId)) {
                const rights = readRetainedPendingCollectionRights(row);
                if (!rights || (retainedCollectionRights && !samePendingCollectionRights(retainedCollectionRights, rights))) {
                    return { ok: false, error: 'invalid-params' };
                }
                retainedCollectionRights = rights;
                retainedCollectionReceipt = row.inputAdmissionReceipt;
                continue;
            }
            // The mute was read when the computer admitted the report. It says here how it holds it.
            const quietReport = params.retainedContext?.quietReportLocalIds?.includes(row.localId);
            if (quietReport) {
                const delivery = readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt)?.followDeliveryV1;
                if (!delivery || !isSessionFollowReport(delivery)) return { ok: false, error: 'invalid-params' };
            }
            const source = quietReport ? undefined : readPendingFollowWakeCoalescingSource(row.inputAdmissionReceipt, 'held_wake');
            if (source !== undefined) {
                if (retainedFollowWakeSource !== undefined && retainedFollowWakeSource !== source) {
                    return { ok: false, error: 'invalid-params' };
                }
                retainedFollowWakeSource = source;
            }
            // Local custody can retain quiet context or the already-claimed
            // wake whose source constrains this next boundary claim.
            if (!await isRetainedPendingContextForPublisherInTx(tx, row, params.publisherAuthority, source, quietReport)) {
                return { ok: false, error: 'invalid-params' };
            }
        }
    }
    if (retainedCollectionRights && !await isSessionInputTargetCurrentForPublisherInTx(tx, retainedCollectionReceipt, publisherAuthority)) {
        return { ok: false, error: 'invalid-params' };
    }
    if (params.targetExecutionRunId === null && (sessionRow.pendingCount ?? 0) <= 0) {
        // pendingCount is a denormalized counter; treat it as a fast-path hint, not a source of truth.
        // If the counter is inconsistent (e.g. race/data corruption), fall back to checking the queue.
        const hasEligibleQueued = await tx.sessionPendingMessage.findFirst({
            where: { sessionId, ...pendingMessageCandidateWhere, AND: ordinaryPendingMessageWhere() },
            orderBy: [{ position: "asc" }, { createdAt: "asc" }, { localId: "asc" }],
            select: { localId: true },
        });
        if (!hasEligibleQueued) {
            return {
                ok: true,
                didMaterialize: false,
                pendingCount: sessionRow.pendingCount ?? 0,
                pendingBlockedCount: sessionRow.pendingBlockedCount ?? 0,
                pendingVersion: sessionRow.pendingVersion ?? 0,
                deliveryState: noopDeliveryState,
            };
        }
    }

    const sessionEncryptionMode: "e2ee" | "plain" = sessionRow.encryptionMode === "plain" ? "plain" : "e2ee";
    const policy = readEncryptionFeatureEnv(process.env);

        const result = await (async () => {
            const sessionBefore = sessionRow;

            const candidateScope = {
                sessionId, ...pendingMessageCandidateWhere,
                // The Home cloud dispatch has returned. Keep the uncertain row visible
                // in Pending while selecting later inputs without reading past that row.
                AND: [ordinaryPendingMessageWhere(), ...('kind' in publisherAuthority ? [
                    { OR: [
                        { deliveryState: null },
                        { deliveryState: { not: 'blocked' } },
                        { deliveryBlockedReason: null },
                        { deliveryBlockedReason: { not: 'delivery_outcome_uncertain' } },
                    ] },
                ] : [])],
            };
            const ordinarySessionClaim = params.targetExecutionRunId === null && params.retainedContext === undefined;
            // Retained quiet context leaves the next opener free. A held wake or an exact
            // collection continuation still owns its next claim.
            const allowPersonBeforeReports = params.targetExecutionRunId === null && foregroundState === 'ready'
                && !retainedCollectionRights && retainedFollowWakeSource === undefined;
            const targetCandidates = ordinarySessionClaim && !collectionEnabled ? null : await tx.sessionPendingMessage.findMany({
                where: candidateScope,
                select: pendingClaimCandidateSelect,
            });
            // These inputs already waited when Home handed out the new turn. Their
            // send-now intent cannot interrupt work started by that same drain.
            const readWaitingSendNowInputs = (localId: string | null, providerAction: PendingProviderAction) => {
                if (params.targetExecutionRunId === null || params.waitingSendNowLocalIds === undefined || providerAction === 'steer') return {};
                const waitingSendNowLocalIds = (targetCandidates ?? []).filter(row => row.localId !== localId
                    && row.deliveryState === null
                    && PendingRequestedActionV1StoredSchema.safeParse(row.requestedAction).data?.kind === 'send_now')
                    .map(row => row.localId);
                return waitingSendNowLocalIds.length > 0 ? { waitingSendNowLocalIds } : {};
            };
            const delivering = targetCandidates?.filter(row => row.deliveryState === 'delivering') ?? await tx.sessionPendingMessage.findMany({
                where: { ...candidateScope, deliveryState: 'delivering' },
                select: { localId: true, providerAction: true, deliveryState: true, position: true },
            });

            const acceptedCustody = ordinarySessionClaim
                ? new Set(params.acceptedCustodyLocalIds) : new Set<string>();
            const acceptedDelivering = delivering.filter(row => acceptedCustody.has(row.localId)
                && PendingProviderActionSchema.safeParse(row.providerAction).success);
            const acceptedDeliveringIds = acceptedDelivering.map(row => row.localId);
            // Acceptance lets an explicit action advance. Automatic delivery still
            // waits for settlement, except for the existing native steer pipeline.
            const wait = sessionBefore.usageLimitWait;
            const quotaWait = params.targetExecutionRunId === null
                && holdsPendingSessionInput(wait, wait?.armed && wait.dueAtMs === null
                    ? parseStoredSessionRuntimeIssue(sessionBefore.lastRuntimeIssue) : null);
            const settlingInput = acceptedDelivering.some(row => foregroundState !== 'active_steerable' || row.providerAction !== 'steer');
            const explicitActionsOnly = quotaWait ? 'waiting_for_quota_reset' as const
                : settlingInput ? 'waiting_for_predecessor' as const : undefined;
            const ignoredProviderPredecessors = new Set([...retainedContextLocalIds, ...acceptedDeliveringIds]);
            const unresolved = delivering.filter(row => !ignoredProviderPredecessors.has(row.localId));
            if (retainedCollectionRights && unresolved.length > 0) return waitingForCollectionPredecessor();
            const { steerPipelineOpen, heldSteerLocalIds } = readPendingSteerCustody(
                unresolved, foregroundState, params.custodyLocalIds ?? []);
            // Send as new occupies the original input's place. If that copy is the
            // queue head, a younger old steer may neither rejoin nor start ahead of it.
            const readSendAsNewHead = async (beforePosition: number) => {
                if (!ordinarySessionClaim || foregroundState !== 'ready' || explicitActionsOnly) return null;
                const head = await tx.sessionPendingMessage.findFirst({
                    where: { ...candidateScope, position: { lt: beforePosition } },
                    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { localId: 'asc' }],
                    select: pendingClaimCandidateSelect,
                });
                return head && head.deliveryState === null && head.predecessorLocalId
                    && head.localId === derivePendingSendAsNewLocalId(sessionId, head.predecessorLocalId)
                    ? head : null;
            };
            let sendAsNewHead = unresolved.length > 0 && unresolved.every(row => row.providerAction === 'steer')
                ? await readSendAsNewHead(unresolved.reduce((position, row) => Math.min(position, row.position), Infinity))
                : null;
            // While steerable, the runner already owns any held steers and needs
            // only the unheld claim.
            const rejoin = !steerPipelineOpen && !sendAsNewHead && unresolved.length > 0 ? await resolvePendingProviderRejoinInTx({
                tx,
                session: sessionRow,
                authority: publisherAuthority,
                committedFence,
                sessionId,
                materializedDeliveryState,
                noopDeliveryState,
                targetExecutionRunId: params.targetExecutionRunId,
                expectedSidechainId: params.expectedSidechainId,
                retainedContextLocalIds: [...ignoredProviderPredecessors, ...heldSteerLocalIds],
                retainedFollowWakeSource,
            }) : null;
            if (rejoin) return rejoin.ok && rejoin.didMaterialize
                ? { ...rejoin, ...readWaitingSendNowInputs(rejoin.message.localId, rejoin.message.providerAction) }
                : rejoin;

            if (retainedFollowWakeSource !== undefined && unresolved.length > 0) {
                return { ok: true, didMaterialize: false, pendingCount: sessionBefore.pendingCount,
                    pendingBlockedCount: sessionBefore.pendingBlockedCount, pendingVersion: sessionBefore.pendingVersion,
                    deferredReason: 'waiting_for_predecessor', deliveryState: noopDeliveryState } as const;
            }

            // The computer names the input that opened its steerable turn. Its
            // protected receipt remains the sender and target authority after settlement.
            const openingInput = params.togetherWithLocalId && foregroundState === 'active_steerable'
                && explicitActionsOnly !== 'waiting_for_quota_reset' && !params.retainedContext
                ? await tx.sessionMessage.findFirst({ where: {
                    sessionId, localId: params.togetherWithLocalId, messageRole: 'user', acceptedTurnKind: 'newTurn',
                    targetExecutionRunId: params.targetExecutionRunId, sidechainId: params.expectedSidechainId,
                }, select: { inputAdmissionReceipt: true } })
                    ?? await tx.sessionPendingMessage.findFirst({ where: {
                        sessionId, localId: params.togetherWithLocalId, targetExecutionRunId: params.targetExecutionRunId,
                        OR: [
                            { status: 'discarded', discardedReason: 'provider_accepted' },
                            ...(acceptedCustody.has(params.togetherWithLocalId)
                                ? [{ deliveryState: 'delivering', providerAction: 'send' as const }] : []),
                        ],
                    }, select: { inputAdmissionReceipt: true } })
                : null;
            const canSteerWaitingInput = readPendingTogetherCandidatePredicate(
                openingInput?.inputAdmissionReceipt,
                ordinarySessionClaim ? sessionId : undefined,
                ordinarySessionClaim && params.togetherSessionPeersOnly === true,
            );

            const visibleCandidates = (rows: NonNullable<typeof targetCandidates>) => rows.filter(row => {
                // C7-held Discussion originals already have protected Pending
                // custody. They stay visible there without blocking independent
                // later questions. The provider predecessor policy handles
                // blocked input no person wrote and unclaimed exact Run refusals.
                if (ignoredProviderPredecessors.has(row.localId)) return false;
                if (isUnavailablePendingProviderPredecessor(params.targetExecutionRunId, row)) return false;
                if (row.deliveryState !== 'blocked' || row.deliveryBlockedReason !== 'session_input_target_unavailable') return true;
                const receipt = readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt);
                const address = receipt?.issuer === 'authenticatedMachine' ? receipt.discussionAddressing : undefined;
                return !address || address.participantSessionId !== sessionId
                    || deriveDiscussionFollowInputLocalIdV1(address) !== row.localId;
            });
            let pendingCandidates: NonNullable<typeof targetCandidates>;
            let runtimeActivity: 'idle' | 'active' | 'unknown' | undefined;
            const readRuntimeActivity = (): 'idle' | 'active' | 'unknown' => {
                if (runtimeActivity !== undefined) return runtimeActivity;
                if (params.targetExecutionRunId !== null) return runtimeActivity = foregroundState === 'ready' ? 'idle' : 'active';
                const projection = readSessionRuntimeActivityProjectionForPendingDrain(sessionBefore);
                if (projection === null) return runtimeActivity = 'unknown';
                if (decideRuntimeIdleAdmission(projection).decision === 'allow') return runtimeActivity = 'idle';
                return runtimeActivity = projection.state === 'active' ? 'active' : 'unknown';
            };
            if (targetCandidates) {
                pendingCandidates = visibleCandidates(targetCandidates);
            } else {
                let releasedHead: { position: number; updatedAt: Date } | null = null;
                const makeExactActionWhere = (actions: readonly { action: PendingRequestedActionV1; returnedSteer?: true }[]) => ({
                    ...candidateScope,
                    deliveryState: null,
                    OR: actions.map(({ action, returnedSteer }) => ({
                        ...(returnedSteer ? { deliveryBlockedReason: RETURNED_CONDITIONAL_STEER_REASON } : {}),
                        ...(action.kind === 'send_now' && releasedHead ? { OR: [
                            { position: { lte: releasedHead.position } }, { updatedAt: { gt: releasedHead.updatedAt } },
                        ] } : {}),
                        AND: [
                            { requestedAction: jsonPathEquals(['kind'], action.kind) },
                            { requestedAction: jsonPathEquals(['v'], action.v) },
                        ],
                    })),
                });
                const exactActions = readExactPendingProviderActions(foregroundState, explicitActionsOnly !== undefined);
                let exactActionWhere = makeExactActionWhere(exactActions);
                const readEarliestExact = () => tx.sessionPendingMessage.findFirst({
                    where: exactActionWhere, orderBy: { position: 'asc' }, select: { position: true },
                });
                let earliestExact = await readEarliestExact();
                if (earliestExact && ordinarySessionClaim && foregroundState === 'ready' && !explicitActionsOnly
                    && (sessionBefore.pendingCount ?? 0) > 1) {
                    const head = await tx.sessionPendingMessage.findFirst({
                        where: { ...candidateScope, position: { lt: earliestExact.position }, deliveryState: null },
                        orderBy: [{ position: 'asc' }, { localId: 'asc' }],
                        select: { position: true, updatedAt: true, deliveryFailure: true },
                    });
                    if (head && isReleasedCredentialInput(head)) {
                        releasedHead = head;
                        exactActionWhere = makeExactActionWhere(exactActions);
                        earliestExact = await readEarliestExact();
                    }
                }
                if (!earliestExact && !explicitActionsOnly) {
                    const backgroundSteering = readBackgroundSteeringInvocation(foregroundState, deliveryTiming, readRuntimeActivity);
                    if (backgroundSteering) {
                        exactActionWhere = makeExactActionWhere([backgroundSteering]);
                        earliestExact = await tx.sessionPendingMessage.findFirst({
                            where: exactActionWhere, orderBy: { position: 'asc' }, select: { position: true },
                        });
                    }
                }
                const fifoScope = {
                    ...candidateScope,
                    localId: { notIn: [...ignoredProviderPredecessors, ...(steerPipelineOpen ? heldSteerLocalIds : [])] },
                };
                const readFifoPosition = () => tx.sessionPendingMessage.findFirst({
                    where: fifoScope, orderBy: { position: 'asc' }, select: { position: true },
                });
                const earliest = earliestExact ?? (explicitActionsOnly ? null : await readFifoPosition());
                // Keep the selector's existing tie order independent of the database collation.
                const headCandidates = earliest ? await tx.sessionPendingMessage.findMany({
                    where: { ...(earliestExact ? exactActionWhere : fifoScope), position: earliest.position },
                    select: pendingClaimCandidateSelect,
                }) : [];
                pendingCandidates = visibleCandidates(headCandidates);
                let needsFifoSuccessors = earliest !== null && !earliestExact && pendingFifoNeedsSuccessors(pendingCandidates, allowPersonBeforeReports);
                const blockedPredecessors = earliestExact && !explicitActionsOnly && (sessionBefore.pendingBlockedCount ?? 0) > 0
                    ? visibleCandidates(await tx.sessionPendingMessage.findMany({
                        where: { ...candidateScope, deliveryState: 'blocked', position: { lte: earliestExact.position } },
                        select: pendingClaimCandidateSelect,
                    })).filter(holdsPendingQueuePosition)
                    : [];
                if (earliestExact && blockedPredecessors.length > 0) {
                    pendingCandidates.push(...blockedPredecessors);
                    const fifo = await readFifoPosition();
                    if (fifo && fifo.position <= earliestExact.position) {
                        const seen = new Set(pendingCandidates.map(row => row.localId));
                        const head = visibleCandidates(await tx.sessionPendingMessage.findMany({
                            where: { ...fifoScope, position: fifo.position },
                            select: pendingClaimCandidateSelect,
                        }));
                        needsFifoSuccessors = pendingFifoNeedsSuccessors(head, allowPersonBeforeReports);
                        pendingCandidates.push(...head.filter(row => !seen.has(row.localId)));
                    }
                }
                const hasReturnedSteer = pendingCandidates.some(row => row.deliveryBlockedReason === RETURNED_CONDITIONAL_STEER_REASON);
                if (hasReturnedSteer && earliestExact && !sendAsNewHead) {
                    sendAsNewHead = await readSendAsNewHead(earliestExact.position);
                }
                if (!needsFifoSuccessors && earliestExact && (blockedPredecessors.length > 0 || hasReturnedSteer)) {
                    // Include the next priority action so a returned steer cannot claim ahead of it.
                    const explicitWhere = makeExactActionWhere(hasReturnedSteer && foregroundState === 'ready' && !blockedPredecessors.length
                        ? exactActions.filter(action => !('returnedSteer' in action))
                        : readExactPendingProviderActions(foregroundState, true));
                    const explicit = await tx.sessionPendingMessage.findFirst({
                        where: { ...explicitWhere, position: { gt: earliestExact.position } },
                        orderBy: { position: 'asc' }, select: { position: true },
                    });
                    if (explicit) {
                        pendingCandidates.push(...visibleCandidates(await tx.sessionPendingMessage.findMany({
                            where: { ...explicitWhere, position: explicit.position },
                            select: pendingClaimCandidateSelect,
                        })));
                    }
                }
                if (needsFifoSuccessors) {
                    pendingCandidates = visibleCandidates(await tx.sessionPendingMessage.findMany({
                        where: fifoScope,
                        select: pendingClaimCandidateSelect,
                    }));
                }
                if (canSteerWaitingInput) {
                    // A FIFO head with a non-delivering row already supplies all ties for steering.
                    let tied = headCandidates;
                    if (earliestExact || explicitActionsOnly
                        || (earliest && !headCandidates.some(row => row.deliveryState !== 'delivering'))) {
                        const head = await tx.sessionPendingMessage.findFirst({
                            where: { ...candidateScope, OR: [{ deliveryState: null }, { deliveryState: { not: 'delivering' } }] },
                            orderBy: { position: 'asc' }, select: { position: true },
                        });
                        tied = head ? await tx.sessionPendingMessage.findMany({
                            where: { ...candidateScope, position: head.position }, select: pendingClaimCandidateSelect,
                        }) : [];
                    }
                    const seen = new Set(pendingCandidates.map(row => row.localId));
                    pendingCandidates.push(...tied.filter(row => !seen.has(row.localId)));
                }
            }
            if (sendAsNewHead && !pendingCandidates.some(row => row.localId === sendAsNewHead?.localId)) {
                pendingCandidates.push(sendAsNewHead);
            }
            const selectInvocation = (rows: typeof pendingCandidates) => selectPendingProviderInvocation({
                rows,
                foregroundState,
                deliveryTiming,
                steerPipelineOpen,
                explicitActionsOnly,
                sendAsNewHeadLocalId: sendAsNewHead?.localId,
                allowConditionalSteerPriority: params.targetExecutionRunId !== null,
                allowBackgroundSteering: ordinarySessionClaim,
                allowReleasedCredentialInput: ordinarySessionClaim,
                allowPersonBeforeReports,
                waitingSendNowLocalIds: params.waitingSendNowLocalIds?.length ? new Set(params.waitingSendNowLocalIds) : undefined,
                canSteerWaitingInput,
                readRuntimeActivity,
            });
            let invocationSelection = selectInvocation(pendingCandidates);
            let collectionSuccessorLocalId: string | undefined;
            let collectionDeferred: PendingClaimCollectionDeferred | undefined;
            let collectionReleased = false;
            if (collectionEnabled && 'localId' in invocationSelection && invocationSelection.providerAction === 'send' && !explicitActionsOnly) {
                const nowMs = Date.now();
                const ordered = orderedPendingCandidates(pendingCandidates);
                const candidates = await readPendingCollectionCandidatesInTx(tx, sessionId, ordered, nowMs);
                // Send now releases the wait. Keep compatible originals ahead of a
                // priority opener in queue order at this ready boundary.
                let selectedId = invocationSelection.localId;
                const priorityIndex = ordered.findIndex(row => row.localId === selectedId);
                const priority = candidates.get(selectedId);
                const [head] = ordered;
                // A zero-minute follow-up drains the collection already released by the opening claim.
                const drainReleasedHead = collectionMinutes === 0 && !retainedCollectionRights
                    && head !== undefined && candidates.get(head.localId)?.mayWait;
                if (priorityIndex > 0 && (drainReleasedHead || (priority?.canOpen && priority.releasesWait
                    && ordered.slice(0, priorityIndex).every(row => {
                        const earlier = candidates.get(row.localId);
                        return earlier?.mayWait && samePendingCollectionRights(earlier.rights, priority.rights);
                    }))) && (!allowPersonBeforeReports || selectPendingPersonBeforeReports(ordered)?.localId !== selectedId)) {
                    const fifoSelection = selectInvocation(ordered.slice(0, drainReleasedHead ? 1 : priorityIndex));
                    if ('localId' in fifoSelection && fifoSelection.providerAction === 'send') {
                        invocationSelection = fifoSelection;
                        selectedId = fifoSelection.localId;
                    }
                }
                // On an opening claim, a person or urgent input that cannot join
                // the waiting prefix opens first. A retained claim stays exact.
                if (collectionMinutes > 0 && !retainedCollectionRights && candidates.get(selectedId)?.mayWait) {
                    const prefix: PendingCollectionRights[] = [];
                    for (const row of ordered) {
                        if (holdsPendingQueuePosition(row)) break;
                        const facts = candidates.get(row.localId);
                        if (facts?.mayWait && facts.rights) prefix.push(facts.rights);
                        if (!facts?.releasesWait) continue;
                        if (facts.verifiedPresentUser === true
                            && prefix.some(rights => !samePendingCollectionRights(rights, facts.rights))) {
                            const urgentSelection = selectInvocation([row]);
                            if ('localId' in urgentSelection && urgentSelection.providerAction === 'send') {
                                invocationSelection = urgentSelection;
                                selectedId = urgentSelection.localId;
                            }
                        }
                        // A later urgent input must not overtake this one.
                        break;
                    }
                }
                const index = ordered.findIndex(row => row.localId === selectedId);
                const original = candidates.get(selectedId);
                if (retainedCollectionRights && (selectedId !== collectionExpectedLocalId || !original?.canOpen
                    || !samePendingCollectionRights(retainedCollectionRights, original.rights))) {
                    return waitingForCollectionPredecessor();
                }
                const hasUrgentOriginal = [...candidates.values()].some(candidate => candidate.releasesWait);
                if (!retainedCollectionRights && collectionMinutes > 0 && original?.mayWait && !hasUrgentOriginal) {
                    const earliestSavedAt = ordered.reduce((earliest, row) => candidates.get(row.localId)?.mayWait
                        ? Math.min(earliest, row.createdAt.getTime()) : earliest, ordered[index]!.createdAt.getTime());
                    const deadline = earliestSavedAt + collectionMinutes * 60_000;
                    if (deadline > nowMs) {
                        const collectUntilMs = Math.min(Math.ceil(deadline), Number.MAX_SAFE_INTEGER);
                        collectionDeferred = { deferredReason: 'collecting_session_messages', collectUntilMs,
                            collectionWaitMs: collectUntilMs - nowMs };
                    }
                }
                collectionReleased = collectionDeferred === undefined
                    && (collectionMinutes === 0 || original?.mayWait || hasUrgentOriginal)
                    && ordered.some(row => row.localId !== selectedId && candidates.get(row.localId)?.mayWait);
                let quietContextLocalId: string | undefined;
                if (collectionReleased && !retainedCollectionRights && retainedFollowWakeSource === undefined
                    && original?.mayWait && original.rights && !original.retried) {
                    // Hand quiet notes to the runner's next-turn context before opening the
                    // collection. Only cross a gap with another compatible opener after it.
                    let quietGap: string | undefined;
                    for (let offset = index + 1; offset < ordered.length; offset++) {
                        const row = ordered[offset]!;
                        const facts = candidates.get(row.localId);
                        if (!facts || facts.retried) break;
                        if (facts.quietFollow && facts.rights?.accountId === original.rights.accountId
                            && isDeepStrictEqual(facts.rights.admittedTarget, original.rights.admittedTarget)) {
                            quietGap ??= row.localId;
                            continue;
                        }
                        if (!facts.mayWait || !samePendingCollectionRights(original.rights, facts.rights)) break;
                        if (quietGap !== undefined) {
                            quietContextLocalId = quietGap;
                            break;
                        }
                    }
                }
                if (quietContextLocalId !== undefined) {
                    invocationSelection = { localId: quietContextLocalId, providerAction: 'send' };
                } else {
                    const successor = ordered[index + 1];
                    const successorFacts = successor && candidates.get(successor.localId);
                    if (successor && original?.canTakeAsContext && successorFacts?.canOpen
                        && samePendingCollectionRights(original.rights, successorFacts.rights)) {
                        collectionSuccessorLocalId = successor.localId;
                    }
                }
            } else if (retainedCollectionRights) {
                return waitingForCollectionPredecessor();
            }
            if ("deferredReason" in invocationSelection && invocationSelection.deferredReason !== "no_pending") {
                return {
                    ok: true,
                    didMaterialize: false,
                    pendingCount: sessionBefore.pendingCount,
                    pendingBlockedCount: sessionBefore.pendingBlockedCount,
                    pendingVersion: sessionBefore.pendingVersion,
                    deferredReason: invocationSelection.deferredReason,
                    deliveryState: noopDeliveryState,
                } as const;
            }
            const nextPending = "localId" in invocationSelection
                ? pendingCandidates.find((row) => row.localId === invocationSelection.localId) ?? null
                : null;

            if (!nextPending) {
                const { pendingCount, pendingBlockedCount: blockedCount } = await readPendingQueueCountsInTx(tx, {
                    sessionId,
                    targetExecutionRunId: null,
                });
                if ((sessionBefore.pendingCount ?? 0) !== pendingCount || (sessionBefore.pendingBlockedCount ?? 0) !== blockedCount) {
                    await tx.session.updateMany({
                        where: {
                            id: sessionId,
                            pendingCount: sessionBefore.pendingCount,
                            pendingBlockedCount: sessionBefore.pendingBlockedCount,
                            pendingVersion: sessionBefore.pendingVersion,
                        },
                        data: { pendingCount, pendingBlockedCount: blockedCount, pendingVersion: { increment: 1 } },
                    });
                    const repaired = await tx.session.findUniqueOrThrow({
                        where: { id: sessionId },
                        select: { pendingCount: true, pendingBlockedCount: true, pendingVersion: true },
                    });
                    return {
                        ok: true,
                        didMaterialize: false,
                        pendingCount: repaired.pendingCount,
                        pendingBlockedCount: repaired.pendingBlockedCount,
                        pendingVersion: repaired.pendingVersion,
                        deliveryState: noopDeliveryState,
                    } as const;
                }

                return {
                    ok: true,
                    didMaterialize: false,
                    pendingCount: sessionBefore.pendingCount,
                    pendingBlockedCount: sessionBefore.pendingBlockedCount,
                    pendingVersion: sessionBefore.pendingVersion,
                    deliveryState: noopDeliveryState,
                } as const;
            }

            const localId = nextPending.localId;
            // Starting a turn is a new admission (owner ruling 2026-11-20, RU2 item 1): the turn
            // admitted before a withdrawal finishes, but the publisher's current Machine access
            // decides the next one. A rejoin above settles an already-claimed row and skips this.
            if ('machineId' in publisherAuthority && !await hasCurrentSessionScopedMachineAccessInTx({
                tx, accountId: publisherAuthority.accountId, machineId: publisherAuthority.machineId, sessionId,
            })) {
                return await holdWithdrawnPublisherPendingInputInTx({ tx, authority: publisherAuthority,
                    sessionId, targetExecutionRunId: params.targetExecutionRunId, noopDeliveryState });
            }
            if (!await isSessionInputTargetCurrentForPublisherInTx(tx, nextPending.inputAdmissionReceipt, params.publisherAuthority)) {
                return { ok: false, error: "forbidden", refusalCause: "queued_input_target_not_current" } as const;
            }
            const providerAction = "localId" in invocationSelection
                ? invocationSelection.providerAction
                : "send";
            const requestedAction = normalizePendingRequestedActionV1(nextPending.requestedAction, 'stored');
            if (retainedFollowWakeSource !== undefined
                && !isPendingFollowWakeCompanion(nextPending, providerAction, retainedFollowWakeSource)) {
                return { ok: true, didMaterialize: false, pendingCount: sessionBefore.pendingCount,
                    pendingBlockedCount: sessionBefore.pendingBlockedCount, pendingVersion: sessionBefore.pendingVersion,
                    deferredReason: 'waiting_for_predecessor', deliveryState: noopDeliveryState } as const;
            }
            const isActivityBlindAction = nextPending.deliveryBlockedReason === RETURNED_CONDITIONAL_STEER_REASON
                || (requestedAction.kind !== 'recover_execution_run'
                    && resolvePendingPriorityInvocation(requestedAction.kind, foregroundState, false) !== null);
            const requiresRuntimeActivityRevision = params.targetExecutionRunId === null && deliveryTiming === "after_runtime_idle"
                && !isActivityBlindAction;
            // The fenced Session row supplies the revision used by the idle decision.
            // A runner that sends an explicit revision still gets its precondition checked.
            if (
                requiresRuntimeActivityRevision
                && params.expectedRuntimeActivityRevision !== undefined
                && Number(sessionBefore.runtimeActivityRevision) !== params.expectedRuntimeActivityRevision
            ) return { ok: false, error: "forbidden", refusalCause: "runtime_activity_revision_mismatch" } as const;
            if (collectionDeferred) return {
                ok: true,
                didMaterialize: false,
                pendingCount: sessionBefore.pendingCount,
                pendingBlockedCount: sessionBefore.pendingBlockedCount,
                pendingVersion: sessionBefore.pendingVersion,
                ...collectionDeferred,
                deliveryState: noopDeliveryState,
            } as const;
            const selectedBody = await tx.sessionPendingMessage.findUniqueOrThrow({
                where: { sessionId_localId: { sessionId, localId } },
                select: { content: true, ...('kind' in publisherAuthority ? { requesterBootstrap: true } : {}) },
            });
            const requester = 'kind' in publisherAuthority
                ? readHomeCloudPendingRequester(selectedBody.requesterBootstrap) : undefined;
            if ('kind' in publisherAuthority && !requester) {
                return { ok: false, error: "forbidden", refusalCause: "home_requester_missing" } as const;
            }
            const content = toSessionMessageContentFromPending(selectedBody.content as PrismaJson.SessionPendingMessageContent);
            const messageRole = resolveSessionMessageRole({
                content,
                suppliedRole: nextPending.messageRole,
                telemetry: {
                    sessionId,
                    storageMode: sessionEncryptionMode,
                    source: "pending-materialization",
                },
            }).messageRole;

            const writeKind: SessionStoredContentKind = content.t === "plain" ? "plain" : "encrypted";
            if (!isStoredContentKindAllowedForSessionByStoragePolicy(policy.storagePolicy, sessionEncryptionMode, writeKind)) {
                return { ok: false, error: "invalid-params" } as const;
            }

            const existingTranscriptMessage = await tx.sessionMessage.findFirst({
                    where: { sessionId, localId },
                    select: { contentBytes: true, id: true, seq: true, sidechainId: true, content: true, messageRole: true },
                }).then(row => decodeStoredSessionMessage(row));
                const conflict = existingTranscriptMessage && readMaterializationTranscriptConflict(
                    existingTranscriptMessage,
                    { content, messageRole },
                    params.targetExecutionRunId,
                    params.expectedSidechainId,
                );
                if (conflict) {
                    return await blockPendingClaimInTx({
                        tx,
                        committedFence,
                        sessionId,
                        row: nextPending,
                        targetExecutionRunId: params.targetExecutionRunId,
                        reason: conflict,
                        deliveryState: null,
                        noopDeliveryState,
                    });
                }

                // Detached Runs have their own model selection. A Home publisher uses the admitted requester.
                if (params.targetExecutionRunId === null) {
                    const bindings = await readSessionProviderModelTeamCredentialBindingsInTx(tx, sessionId);
                    if (bindings.length === 1) {
                        const [binding] = bindings;
                        const credential = await validateExistingSessionTeamCredentialResourceInTx(tx, {
                            sessionId,
                            accountId: sessionBefore.accountId,
                            homeRequesterAccountId: requester?.accountId,
                            resourceId: binding.resourceId,
                            deliveryMode: binding.deliveryMode,
                        }, { id: sessionId, accountId: sessionBefore.accountId, primaryTeamId: sessionBefore.primaryTeamId });
                        if (!credential.ok && credential.reason === 'access_removed') {
                            return await blockPendingClaimInTx({
                                tx, committedFence, sessionId, row: nextPending, targetExecutionRunId: params.targetExecutionRunId,
                                reason: 'team_access_removed', deliveryState: null, noopDeliveryState,
                                runtimeIssueV1: {
                                    v: 1, scope: 'primary_session', status: 'failed', source: 'team_credential',
                                    code: 'team_access_removed', occurredAt: Date.now(),
                                    failureCause: { phase: 'turn_start', failureReason: 'permission_denied',
                                        providerErrorCode: credential.reason, retryable: false },
                                },
                            });
                        }
                    }
                }

                const deliveringFields = pendingDeliveryStatusToPersistence({ status: "delivering" });
                const claimUpdatedAt = new Date(Math.max(Date.now(), nextPending.updatedAt.getTime() + 1));
                const claimed = await tx.sessionPendingMessage.updateMany({
                    where: {
                        sessionId,
                        localId,
                        ...pendingMessageEligibleForMaterializationWhere,
                        targetExecutionRunId: params.targetExecutionRunId,
                        providerAction: null,
                    },
                    data: {
                        status: deliveringFields.status,
                        deliveryState: deliveringFields.deliveryState,
                        deliveryBlockedReason: deliveringFields.deliveryBlockedReason,
                        discardedReason: deliveringFields.discardedReason,
                        providerAction,
                        ...(isReleasedCredentialInput(nextPending)
                            ? { deliveryFailure: getActivePrismaRuntime().DbNull } : {}),
                        updatedAt: claimUpdatedAt,
                    },
                });
                if (claimed.count === 0) {
                    const latestSession = await tx.session.findUniqueOrThrow({
                        where: { id: sessionId },
                        select: { pendingCount: true, pendingBlockedCount: true, pendingVersion: true },
                    });
                    return {
                        ok: true,
                        didMaterialize: false,
                        pendingCount: latestSession.pendingCount,
                        pendingBlockedCount: latestSession.pendingBlockedCount,
                        pendingVersion: latestSession.pendingVersion,
                        deliveryState: noopDeliveryState,
                    } as const;
                }

                if (sessionBefore.pendingActivationRequestId === localId) {
                    await reconcilePendingActivationAuthorizationForRemovedRequestInTx({
                        tx,
                        sessionId,
                        requestId: localId,
                    });
                }

                const { pendingCount, pendingBlockedCount } = await readPendingQueueCountsInTx(tx, {
                    sessionId,
                    targetExecutionRunId: null,
                });
                const sessionFence = await tx.session.updateMany({
                    where: {
                        id: sessionId,
                        active: true,
                        archivedAt: null,
                        lastActiveAt: committedFence,
                        ...(requiresRuntimeActivityRevision
                            ? { runtimeActivityRevision: sessionBefore.runtimeActivityRevision }
                            : {}),
                    },
                    data: { pendingCount, pendingBlockedCount, pendingVersion: { increment: 1 } },
                });
                if (sessionFence.count !== 1) throw new PublisherAuthorityLostError();
                const session = await tx.session.findUniqueOrThrow({
                    where: { id: sessionId },
                    select: withSessionContentSelect({
                        ...SESSION_TRANSCRIPT_PUBLICATION_SELECT,
                        pendingCount: true,
                        pendingBlockedCount: true,
                        pendingVersion: true,
                        pendingPermissionRequestCount: true,
                        pendingUserActionRequestCount: true,
                        active: true,
                        archivedAt: true,
                    }),
                }).then(decodeSessionStoredContent);

                const recipientCursorsPending = await markPendingStateChangedRecipients({
                    tx,
                    sessionId,
                    pendingVersion: session.pendingVersion,
                    pendingCount: session.pendingCount,
                    pendingBlockedCount: session.pendingBlockedCount,
                });

                return {
                    ok: true,
                    didMaterialize: true,
                    didWriteMessage: false,
                    ...readWaitingSendNowInputs(localId, providerAction),
                    ...(collectionSuccessorLocalId === undefined ? {} : { collectionSuccessorLocalId }),
                    ...(collectionReleased ? { collectionReleased: true as const } : {}),
                    ...(requester ? { [homeCloudPendingRequester]: requester } : {}),
                    ...('kind' in publisherAuthority ? { [freshHomeCloudPendingClaim]: true as const } : {}),
                    message: {
                        id: existingTranscriptMessage?.id ?? null,
                        seq: existingTranscriptMessage?.seq ?? null,
                        localId,
                        messageRole,
                        content,
                        requestedAction,
                        providerAction,
                        inputAdmissionReceipt: readPendingInputAdmissionReceipt(nextPending.inputAdmissionReceipt),
                        ...(wasRefusedInputSentAgain(nextPending.requestedAction) ? { sentAgainAfterRefusal: true as const } : {}),
                        createdAt: nextPending.createdAt,
                        updatedAt: claimUpdatedAt,
                    },
                    recipientCursorsMessage: [] as SessionRecipientPublication[],
                    recipientCursorsPending,
                    pendingCount: session.pendingCount,
                    pendingBlockedCount: session.pendingBlockedCount,
                    pendingVersion: session.pendingVersion,
                    deliveryState: materializedDeliveryState,
            } as const;
        })();
        if (result.ok && result.didMaterialize) {
            logger.debug({
                sessionId,
                didMaterialize: true,
                localId: result.message.localId,
                messageSeq: result.message.seq,
                messageRole: result.message.messageRole,
                didWriteMessage: result.didWriteMessage,
                pendingCount: result.pendingCount,
                pendingBlockedCount: result.pendingBlockedCount,
                pendingVersion: result.pendingVersion,
            }, "session.pending.materialize");
        }
        return result;
}
