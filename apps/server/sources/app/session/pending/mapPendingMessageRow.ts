import { isSessionCredentialRefusal } from "@/app/session/turns/decideSessionTurnMutation";
import { TEAM_CREDENTIAL_SHARED_RECONNECT_CODE_V1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { projectSessionRuntimeIssueForRecipientV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueMetadataV1';
import { isPendingDeliveryProviderEffectPossibleV1, normalizePendingDeliveryStatusV1, PendingDeliveryFailureV1Schema, type PendingDeliveryFailureV1, type PendingDeliveryRecoveryV1, type PendingDeliveryStatusV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { SessionMessageReplyProgressV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { parseSessionMessageRole } from "@/app/session/messageRole/resolveSessionMessageRole";
import { DEFAULT_PENDING_REQUESTED_ACTION_V1, PendingRequestedActionV1StoredSchema, type PendingRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { type SessionMessageAccountActorV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';
import { isSessionReactionWakeAdmissionV1 } from '@happier-dev/protocol/sessions/messages/sessionReactionWakeV1';
import { readSessionInputSentWithLimitedAccess, readStoredSessionInputAdmissionReceipt } from '@/app/session/messages/storedSessionInputAdmissionReceipt';
import type { SessionFollowInputV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { getResolvedLazyDefinitionValue } from '@happier-dev/protocol/lazyZodSchema';

let resolvedStoredRequestedActionSchema: typeof PendingRequestedActionV1StoredSchema | null = null;
function getStoredRequestedActionSchema(): typeof PendingRequestedActionV1StoredSchema {
    if (resolvedStoredRequestedActionSchema === null) {
        void PendingRequestedActionV1StoredSchema._zod;
        resolvedStoredRequestedActionSchema = getResolvedLazyDefinitionValue(
            PendingRequestedActionV1StoredSchema,
        ) as typeof PendingRequestedActionV1StoredSchema;
    }
    return resolvedStoredRequestedActionSchema;
}

let resolvedReplyProgressSchema: typeof SessionMessageReplyProgressV1Schema | null = null;
function getReplyProgressSchema(): typeof SessionMessageReplyProgressV1Schema {
    if (resolvedReplyProgressSchema === null) {
        void SessionMessageReplyProgressV1Schema._zod;
        resolvedReplyProgressSchema = getResolvedLazyDefinitionValue(
            SessionMessageReplyProgressV1Schema,
        ) as typeof SessionMessageReplyProgressV1Schema;
    }
    return resolvedReplyProgressSchema;
}

let resolvedDeliveryFailureSchema: typeof PendingDeliveryFailureV1Schema | null = null;
function getDeliveryFailureSchema(): typeof PendingDeliveryFailureV1Schema {
    if (resolvedDeliveryFailureSchema === null) {
        void PendingDeliveryFailureV1Schema._zod;
        resolvedDeliveryFailureSchema = getResolvedLazyDefinitionValue(
            PendingDeliveryFailureV1Schema,
        ) as typeof PendingDeliveryFailureV1Schema;
    }
    return resolvedDeliveryFailureSchema;
}

export type PendingMessageRow = {
    failure?: PendingDeliveryFailureV1;
    localId: string;
    /** Public original only; private rule/permission witnesses stay in admission custody. */
    hostFollowInput?: SessionFollowInputV1;
    /** Scheduling hint; the authenticated occurrence is delivered by the claim. */
    startedWorkReturnAdmitted?: true;
    reactionWakeAdmitted?: true;
    autonomousExchangeRoot?: import('@happier-dev/protocol/sessions/messages/autonomousExchangeV1').AutonomousExchangeRootV1;
    activationHoldReason?: import('@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1').PendingActivationHoldReasonV1;
    /** The Session's owner asked for the start this guest's message waits for: their computer then ends an older Stop for it. */
    startAskedByOwner?: true;
    /** Acceptance time of a message Home authenticated as coming from the present owner. */
    personMessageAt?: number;
    /** An Embed's visitor or a limited token sent this through the owner's Account, so `accountActor` isn't who wrote it. */
    sentWithLimitedAccess?: true;
    recipient?: { kind: "execution_run"; runId: string };
    messageRole: import("@happier-dev/protocol").SessionMessageRole | null;
    content: PrismaJson.SessionPendingMessageContent;
    requestedAction?: PendingRequestedActionV1;
    requestedActionMalformed?: true;
    status: "queued" | "discarded";
    deliveryState: string | null;
    deliveryBlockedReason: string | null;
    deliveryStatus: PendingDeliveryStatusV1;
    recovery: PendingDeliveryRecoveryV1;
    position: number;
    createdAt: Date;
    updatedAt: Date;
    discardedAt: Date | null;
    discardedReason: string | null;
    authorAccountId: string | null;
    accountActor: SessionMessageAccountActorV1 | null;
};

export type PendingMessageRowRaw = {
    deliveryFailure?: unknown;
    autonomousExchangeRootSessionId?: string | null;
    autonomousExchangeRootLocalId?: string | null;
    inputAdmissionReceipt?: unknown;
    providerAction?: unknown;
    replyProgress: unknown;
    localId: string;
    targetExecutionRunId?: string | null;
    messageRole?: unknown;
    content: PrismaJson.SessionPendingMessageContent;
    requestedAction?: unknown;
    status: "queued" | "discarded";
    deliveryState?: string | null;
    deliveryBlockedReason?: string | null;
    position: number;
    createdAt: Date;
    updatedAt: Date;
    discardedAt: Date | null;
    discardedReason: string | null;
    authorAccountId: string | null;
};

/** A discarded reply can only be restored when the person’s own wait ended before a turn. */
export function isPendingReplyRestoreBlocked(replyProgress: unknown): boolean {
    return replyProgress !== null && readEndedPersonalWait(replyProgress) === null;
}

/** How a person's own wait for the answer ended before an Agent took the input. An Agent's, a Workflow's or a Discussion's stays theirs. */
export function readEndedPersonalWait(replyProgress: unknown): 'failed' | 'cancelled' | null {
    const progress = getReplyProgressSchema().safeParse(replyProgress).data;
    if (progress?.mode !== 'wait' || progress.acceptedTurnId || progress.workflow || progress.sourceSession || progress.discussion) return null;
    const ended = progress.outcome?.kind;
    return ended === 'failed' || ended === 'cancelled' ? ended : null;
}

/** Shared with Send as new admission. A terminal standalone reply stays on the original. */
export function projectPendingDeliveryRecovery(status: PendingDeliveryStatusV1, replyProgress: unknown): PendingDeliveryRecoveryV1 {
    if (status.status === 'discarded') {
        return { canSendAsNew: false, ...(isPendingReplyRestoreBlocked(replyProgress) ? { restoreBlocked: true } : {}) };
    }
    if (status.status !== 'blocked' || !isPendingDeliveryProviderEffectPossibleV1(status)) return { canSendAsNew: false };
    if (replyProgress === null) return { canSendAsNew: true };
    return { canSendAsNew: status.reason === 'team_access_removed' && readEndedPersonalWait(replyProgress) === 'failed' };
}

export function readPendingMessageActionAndDeliveryStatus(
    row: Pick<PendingMessageRowRaw, "status" | "requestedAction" | "deliveryState" | "deliveryBlockedReason" | "deliveryFailure" | "discardedReason">,
) {
    const requestedAction = row.requestedAction == null
        ? DEFAULT_PENDING_REQUESTED_ACTION_V1 : getStoredRequestedActionSchema().safeParse(row.requestedAction).data;
    const normalized = normalizePendingDeliveryStatusV1(row);
    // A released credential refusal remains stored until it is claimed, for queue ordering only.
    const storedDeliveryStatus = normalized.status === "queued" && isSessionCredentialRefusal(normalized.runtimeIssueV1)
        ? { status: "queued" as const }
        : normalized;
    const deliveryStatus: PendingDeliveryStatusV1 = requestedAction === undefined && row.status !== "discarded"
        ? { status: "blocked", reason: "unsupported_action" } : storedDeliveryStatus;
    return { requestedAction, storedDeliveryStatus, deliveryStatus };
}

export function mapPendingMessageRow(
    row: PendingMessageRowRaw, accountActor: SessionMessageAccountActorV1 | null = null, isOwner = false,
    recipientAccountId?: string,
): PendingMessageRow {
    const { requestedAction, storedDeliveryStatus, deliveryStatus } = readPendingMessageActionAndDeliveryStatus(row);
    const requestedActionMalformed = requestedAction === undefined;
    const deliveryState = typeof row.deliveryState === "string" && row.deliveryState.length > 0 ? row.deliveryState : null;
    const deliveryBlockedReason =
        typeof row.deliveryBlockedReason === "string" && row.deliveryBlockedReason.length > 0 ? row.deliveryBlockedReason : null;
    const receipt = row.inputAdmissionReceipt == null
        ? undefined
        : readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt);
    const sentWithLimitedAccess = readSessionInputSentWithLimitedAccess(receipt);
    // A stored cause that is not the closed typed cause still reads as a failed input, without its detail.
    const storedFailure: PendingDeliveryFailureV1 | undefined = row.status === 'discarded' && row.discardedReason === 'resume_failed'
        ? (row.deliveryFailure == null
            ? { code: 'resume_failed' }
            : (getDeliveryFailureSchema().safeParse(row.deliveryFailure).data ?? { code: 'resume_failed' }))
        : undefined;
    const isAuthor = recipientAccountId !== undefined && recipientAccountId === row.authorAccountId;
    const cause = storedFailure?.errorDetail;
    const failure: PendingDeliveryFailureV1 | undefined = !isOwner
        && cause?.kind === 'launch_error' && cause.code === TEAM_CREDENTIAL_SHARED_RECONNECT_CODE_V1
        ? { code: 'resume_failed', ...(isAuthor ? { errorDetail: { kind: cause.kind, code: cause.code } } : {}) }
        : storedFailure;
    const issue = 'runtimeIssueV1' in deliveryStatus ? deliveryStatus.runtimeIssueV1 : undefined;
    const recipientIssue = projectSessionRuntimeIssueForRecipientV1(issue, isOwner, isAuthor);
    return {
        localId: row.localId,
        ...(failure ? { failure } : {}),
        ...(isSessionReactionWakeAdmissionV1(receipt) ? { reactionWakeAdmitted: true as const } : {}),
        ...(receipt?.admittedTarget && receipt.followDeliveryV1 ? { hostFollowInput: receipt.followDeliveryV1 } : {}),
        ...(row.targetExecutionRunId && receipt?.issuer === 'authenticatedMachine'
            && receipt.startedWorkReturn !== undefined ? { startedWorkReturnAdmitted: true as const } : {}),
        ...(receipt?.issuer === 'authenticatedAccount' && receipt.startAskedByOwner ? { startAskedByOwner: true as const } : {}),
        ...(receipt?.verifiedPresentUser && receipt.sessionRelationship === 'owner'
            && !receipt.sentByEmbedVisitor && !receipt.callerInputConstraints ? { personMessageAt: row.createdAt.getTime() } : {}),
        ...(sentWithLimitedAccess ? { sentWithLimitedAccess } : {}),
        ...(row.targetExecutionRunId == null ? {} : {
            recipient: { kind: "execution_run" as const, runId: row.targetExecutionRunId },
        }),
        messageRole: parseSessionMessageRole(row.messageRole),
        content: row.content,
        ...(requestedAction !== undefined ? { requestedAction } : {}),
        ...(requestedActionMalformed ? { requestedActionMalformed: true as const } : {}),
        status: row.status,
        deliveryState,
        deliveryBlockedReason,
        recovery: projectPendingDeliveryRecovery(storedDeliveryStatus, row.replyProgress),
        deliveryStatus: 'runtimeIssueV1' in deliveryStatus && issue !== recipientIssue
            ? { ...deliveryStatus, runtimeIssueV1: recipientIssue ?? undefined } : deliveryStatus,
        position: row.position,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        discardedAt: row.discardedAt,
        discardedReason: row.discardedReason,
        authorAccountId: row.authorAccountId,
        accountActor,
    };
}
