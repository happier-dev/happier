import { isPendingDeliveryProviderEffectPossibleV1, normalizePendingDeliveryStatusV1, PendingDeliveryFailureV1Schema, type PendingDeliveryFailureV1, type PendingDeliveryRecoveryV1, type PendingDeliveryStatusV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { SessionMessageReplyProgressV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { parseSessionMessageRole } from "@/app/session/messageRole/resolveSessionMessageRole";
import { PendingRequestedActionV1Schema, PendingRequestedActionV1StoredSchema, type PendingRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { type SessionMessageAccountActorV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';
import { readStoredSessionInputAdmissionReceipt } from '@/app/session/messages/sessionInputAdmission';
import type { SessionFollowInputV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';

export type PendingMessageRow = {
    failure?: PendingDeliveryFailureV1;
    localId: string;
    /** Public original only; private rule/permission witnesses stay in admission custody. */
    hostFollowInput?: SessionFollowInputV1;
    autonomousExchangeRoot?: import('@happier-dev/protocol/sessions/messages/autonomousExchangeV1').AutonomousExchangeRootV1;
    activationHoldReason?: import('@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1').PendingActivationHoldReasonV1;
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

/** Shared with Send as new admission. A terminal standalone reply stays on the original. */
export function projectPendingDeliveryRecovery(status: PendingDeliveryStatusV1, replyProgress: unknown): PendingDeliveryRecoveryV1 {
    if (status.status !== 'blocked' || !isPendingDeliveryProviderEffectPossibleV1(status)) return { canSendAsNew: false };
    if (replyProgress === null) return { canSendAsNew: true };
    if (status.reason !== 'team_access_removed') return { canSendAsNew: false };
    const progress = SessionMessageReplyProgressV1Schema.safeParse(replyProgress).data;
    return { canSendAsNew: progress?.mode === 'wait' && progress.outcome?.kind === 'failed'
        && !progress.acceptedTurnId && !progress.workflow && !progress.sourceSession && !progress.discussion };
}

export function mapPendingMessageRow(row: PendingMessageRowRaw, accountActor: SessionMessageAccountActorV1 | null = null): PendingMessageRow {
    const parsedRequestedAction = row.requestedAction == null
        ? PendingRequestedActionV1Schema.safeParse({ v: 1, kind: "enqueue" })
        : PendingRequestedActionV1StoredSchema.safeParse(row.requestedAction);
    const requestedActionMalformed = !parsedRequestedAction.success;
    const deliveryState = typeof row.deliveryState === "string" && row.deliveryState.length > 0 ? row.deliveryState : null;
    const deliveryBlockedReason =
        typeof row.deliveryBlockedReason === "string" && row.deliveryBlockedReason.length > 0 ? row.deliveryBlockedReason : null;
    const deliveryStatus = normalizePendingDeliveryStatusV1(row);
    const receipt = readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt);
    // A stored cause that is not the closed typed cause still reads as a failed input, without its detail.
    const failure: PendingDeliveryFailureV1 | undefined = row.status === 'discarded' && row.discardedReason === 'resume_failed'
        ? (PendingDeliveryFailureV1Schema.safeParse(row.deliveryFailure).data ?? { code: 'resume_failed' }) : undefined;
    return {
        localId: row.localId,
        ...(failure ? { failure } : {}),
        ...(receipt?.admittedTarget && receipt.followDeliveryV1 ? { hostFollowInput: receipt.followDeliveryV1 } : {}),
        ...(row.targetExecutionRunId == null ? {} : {
            recipient: { kind: "execution_run" as const, runId: row.targetExecutionRunId },
        }),
        messageRole: parseSessionMessageRole(row.messageRole),
        content: row.content,
        ...(parsedRequestedAction.success ? { requestedAction: parsedRequestedAction.data } : {}),
        ...(requestedActionMalformed ? { requestedActionMalformed: true as const } : {}),
        status: row.status,
        deliveryState,
        deliveryBlockedReason,
        recovery: projectPendingDeliveryRecovery(deliveryStatus, row.replyProgress),
        deliveryStatus: requestedActionMalformed && row.status !== "discarded"
            ? { status: "blocked", reason: "unsupported_action" }
            : deliveryStatus,
        position: row.position,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        discardedAt: row.discardedAt,
        discardedReason: row.discardedReason,
        authorAccountId: row.authorAccountId,
        accountActor,
    };
}
