import type { Prisma } from "@prisma/client";

import { inSessionWriteTx } from "@/app/session/inSessionWriteTx";
import { type SessionParticipantCursor } from "@/app/session/changeTracking/markSessionParticipantsChanged";
import { markPendingStateChangedParticipants } from "@/app/session/pending/markPendingStateChangedParticipants";
import { applyPendingSessionStateChange } from "@/app/session/pending/applyPendingSessionStateChange";
import { markPendingDeliveryRowBlocked } from "@/app/session/pending/markPendingDeliveryRowBlocked";
import { lockPendingWriteTargetsInTx } from "@/app/session/pending/lockPendingWriteTargetsInTx";
import {
    afterTx,
    isTransactionAcquisitionUnavailableError,
    isTransactionDeadlineExceededError,
    PostgresWriteReplayRequiredError,
    type Tx,
} from "@/storage/inTx";
import { readEncryptionFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import {
    decideRuntimeIdleAdmission,
    isStoredContentKindAllowedForSessionByStoragePolicy,
    pendingDeliveryStatusV1ToPersistedFields,
    PendingProviderActionSchema,
    PendingRequestedActionV1Schema,
    resolvePendingPriorityInvocation,
    type PendingForegroundState,
    readPendingLocalId,
    type PendingProviderAction,
    type PendingRequestedActionV1,
    type SessionMessageRole,
    type SessionPendingQueueDeliveryTiming,
    type SessionStoredContentKind,
} from "@happier-dev/protocol";
import { didSessionActivityBadgeContributionChange } from "@/app/activity/accountActivityBadge";
import { resolveSessionMessageRole } from "@/app/session/messageRole/resolveSessionMessageRole";
import { resolvePendingTranscriptCompatibility } from "@/app/session/pending/pendingMessageTranscriptCommit";
import { logger } from "@/utils/logging/log";
import { readStoredSessionRuntimeActivityProjectionResult } from "@/app/session/runtimeActivity/projection";
import {
    acquireTrustedPendingPublisherAuthority,
    readTrustedPublisherSession,
    type TrustedPendingPublisherFence,
} from "@/app/presence/publisherWriteAuthority";
import { reconcilePendingActivationAuthorizationForRemovedRequestInTx } from "@/app/session/pending/pendingActivationAuthorization";

type ParticipantCursor = SessionParticipantCursor;
class PublisherAuthorityLostError extends Error {}

export type PendingMaterializationDeliveryState = Readonly<{
    mode: "provider";
    unresolved: boolean;
}>;

export type PendingMaterializationDeliveryStateMode = PendingMaterializationDeliveryState["mode"];

const pendingMessageEligibleForMaterializationWhere = {
    status: "queued" as const,
    deliveryState: null,
};
const PENDING_CLAIM_ORDER = [{ position: "asc" }, { createdAt: "asc" }, { localId: "asc" }] satisfies Prisma.SessionPendingMessageOrderByWithRelationInput[];
const pendingClaimCandidateSelect = {
    localId: true, requestedAction: true, deliveryState: true, updatedAt: true,
} satisfies Prisma.SessionPendingMessageSelect;

type RuntimeActivityPendingDeferredReason =
    | "waiting_for_runtime_activity"
    | "runtime_activity_unknown";

export type { PendingForegroundState } from "@happier-dev/protocol";
export type { TrustedPendingPublisherFence } from "@/app/presence/publisherWriteAuthority";

export type MaterializeNextPendingMessageResult =
    | {
        ok: true;
        didMaterialize: false;
        pendingCount: number;
        pendingBlockedCount: number;
        pendingVersion: number;
        pendingStateChanged?: boolean;
        participantCursorsPending?: ParticipantCursor[];
        badgeAttentionChanged?: boolean;
        deliveryState?: PendingMaterializationDeliveryState;
        deferredReason?: RuntimeActivityPendingDeferredReason | "waiting_for_foreground_turn" | "pending_version_mismatch" | "waiting_for_predecessor";
        retryAfterMs?: number;
      }
    | {
        ok: true;
        didMaterialize: true;
        didWriteMessage: false;
        message: { id: string | null; seq: number | null; localId: string; messageRole: SessionMessageRole | null; content: PrismaJson.SessionMessageContent; requestedAction: PendingRequestedActionV1; providerAction: PendingProviderAction; createdAt: Date; updatedAt: Date };
        participantCursorsPending: ParticipantCursor[];
        pendingCount: number;
        pendingBlockedCount: number;
        pendingVersion: number;
        badgeAttentionChanged: boolean;
        deliveryState?: PendingMaterializationDeliveryState;
      }
    | { ok: false; error: "transaction-unavailable"; retryAfterMs: number }
    | { ok: false; error: "session-not-found" | "forbidden" | "invalid-params" | "requested-action-conflict" | "internal" };

function toSessionMessageContentFromPending(content: PrismaJson.SessionPendingMessageContent): PrismaJson.SessionMessageContent {
    return content;
}

async function tryRejoinProviderClaimInTx(params: Readonly<{
    tx: Tx;
    sessionId: string;
    publisherSessionWhere: Prisma.SessionWhereInput;
    unresolvedClaimWhere: Prisma.SessionPendingMessageWhereInput;
}>): Promise<MaterializeNextPendingMessageResult | null> {
        const tx = params.tx;
            const claimed = await tx.sessionPendingMessage.findFirst({
                where: params.unresolvedClaimWhere,
                orderBy: PENDING_CLAIM_ORDER,
                select: {
                    localId: true,
                    messageRole: true,
                    content: true,
                    requestedAction: true,
                    providerAction: true,
                    createdAt: true,
                    updatedAt: true,
                },
            });
            if (!claimed) return null;
            if (readPendingLocalId(claimed.localId) === null) {
                return { ok: false, error: "invalid-params" };
            }
            if (claimed.providerAction === null) {
                await lockPendingWriteTargetsInTx(tx, params.sessionId, { observed: claimed });
                const blocked = pendingDeliveryStatusV1ToPersistedFields({
                    status: "blocked",
                    reason: "delivery_outcome_uncertain",
                });
                await tx.sessionPendingMessage.update({
                    where: {
                        sessionId_localId: {
                            sessionId: params.sessionId,
                            localId: claimed.localId,
                        },
                    },
                    data: {
                        deliveryState: blocked.deliveryState,
                        deliveryBlockedReason: blocked.deliveryBlockedReason,
                    },
                });
                const pendingBlockedCount = await tx.sessionPendingMessage.count({
                    where: {
                        sessionId: params.sessionId,
                        status: "queued",
                        deliveryState: "blocked",
                    },
                });
                const publisherFence = await tx.session.updateMany({
                    where: params.publisherSessionWhere,
                    data: { pendingBlockedCount, pendingVersion: { increment: 1 } },
                });
                if (publisherFence.count !== 1) throw new PublisherAuthorityLostError();
                const updated = await tx.session.findUniqueOrThrow({
                    where: { id: params.sessionId },
                    select: { pendingCount: true, pendingBlockedCount: true, pendingVersion: true },
                });
                const participantCursorsPending = await markPendingStateChangedParticipants({
                    tx,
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
                    participantCursorsPending: [...participantCursorsPending],
                    badgeAttentionChanged: false,
                    deliveryState: { mode: "provider", unresolved: false },
                };
            }
            const requestedAction = PendingRequestedActionV1Schema.safeParse(claimed.requestedAction);
            const providerAction = claimed.providerAction;
            if (
                !requestedAction.success
                || (providerAction !== "send" && providerAction !== "steer" && providerAction !== "interrupt_and_send")
            ) return { ok: false, error: "invalid-params" };
            const session = await tx.session.findUniqueOrThrow({
                where: { id: params.sessionId },
                select: { pendingCount: true, pendingBlockedCount: true, pendingVersion: true },
            });
            const content = toSessionMessageContentFromPending(
                claimed.content as PrismaJson.SessionPendingMessageContent,
            );
            const messageRole = resolveSessionMessageRole({
                content,
                suppliedRole: claimed.messageRole,
                telemetry: {
                    sessionId: params.sessionId,
                    storageMode: content.t === "plain" ? "plain" : "e2ee",
                    source: "pending-materialization",
                },
            }).messageRole;
            return {
                ok: true,
                didMaterialize: true,
                didWriteMessage: false,
                message: {
                    id: null,
                    seq: null,
                    localId: claimed.localId,
                    messageRole,
                    content,
                    requestedAction: requestedAction.data,
                    providerAction,
                    createdAt: claimed.createdAt,
                    updatedAt: claimed.updatedAt,
                },
                participantCursorsPending: [],
                pendingCount: session.pendingCount,
                pendingBlockedCount: session.pendingBlockedCount,
                pendingVersion: session.pendingVersion,
                deliveryState: { mode: "provider", unresolved: true },
                badgeAttentionChanged: false,
            };
}

export async function materializeNextPendingMessageForCurrentPublisher(params: Readonly<{
    actorUserId: string;
    sessionId: string;
    trustedPublisherFence: TrustedPendingPublisherFence;
    expectedPendingVersion?: number;
    deliveryTiming: SessionPendingQueueDeliveryTiming;
    foregroundState: PendingForegroundState;
    expectedRuntimeActivityRevision?: number;
    deadlineAtMs?: number;
}>): Promise<MaterializeNextPendingMessageResult> {
    try {
        return await inSessionWriteTx(
            params.sessionId,
            async (tx) => await materializeNextPendingMessageForCurrentPublisherInTx({ ...params, tx }),
            { deadlineAtMs: params.deadlineAtMs, postgresIsolationLevel: "ReadCommitted", publisherMachine: params.trustedPublisherFence },
        );
    } catch (error) {
        return mapPendingMaterializationError(error);
    }
}

export async function materializeNextPendingMessageForCurrentPublisherInTx(params: Readonly<{
    tx: Tx;
    actorUserId: string;
    sessionId: string;
    trustedPublisherFence: TrustedPendingPublisherFence;
    expectedPendingVersion?: number;
    deliveryTiming: SessionPendingQueueDeliveryTiming;
    foregroundState: PendingForegroundState;
    expectedRuntimeActivityRevision?: number;
    acceptedCustodyLocalIds?: readonly string[];
}>): Promise<MaterializeNextPendingMessageResult> {
    return await materializeNextPendingMessageInTx(params);
}

type MaterializeNextPendingMessageCommonParams = Readonly<{
    actorUserId: string;
    sessionId: string;
    expectedPendingVersion?: number;
    deliveryTiming?: SessionPendingQueueDeliveryTiming;
    foregroundState?: PendingForegroundState;
    expectedRuntimeActivityRevision?: number;
    acceptedCustodyLocalIds?: readonly string[];
}>;

type MaterializeNextPendingMessageParams =
    MaterializeNextPendingMessageCommonParams
    & Readonly<{ trustedPublisherFence: TrustedPendingPublisherFence }>;

export async function materializeNextPendingMessage(
    params: MaterializeNextPendingMessageParams,
): Promise<MaterializeNextPendingMessageResult> {
    return await materializeNextPendingMessageForCurrentPublisher({
        ...params,
        deliveryTiming: params.deliveryTiming ?? "after_foreground_ready",
        foregroundState: params.foregroundState ?? "ready",
    });
}

export function mapPendingMaterializationError(error: unknown): MaterializeNextPendingMessageResult {
    if (error instanceof PublisherAuthorityLostError) return { ok: false, error: "forbidden" };
    if (isTransactionDeadlineExceededError(error) || isTransactionAcquisitionUnavailableError(error)
        || error instanceof PostgresWriteReplayRequiredError) {
        return { ok: false, error: "transaction-unavailable", retryAfterMs: 1_000 };
    }
    return { ok: false, error: "internal" };
}

async function materializeNextPendingMessageInTx(
    params: MaterializeNextPendingMessageParams & Readonly<{ tx: Tx }>,
): Promise<MaterializeNextPendingMessageResult> {
    const tx = params.tx;
    const actorUserId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const materializedDeliveryState = {
        mode: "provider",
        unresolved: true,
    } satisfies PendingMaterializationDeliveryState;
    const noopDeliveryState = {
        mode: "provider",
        unresolved: false,
    } satisfies PendingMaterializationDeliveryState;
    const pendingMessageMaterializationWhere = pendingMessageEligibleForMaterializationWhere;
    const foregroundState = params.foregroundState ?? "ready";

    if (!params.trustedPublisherFence) {
        return { ok: false, error: "forbidden" };
    }
    const publisherSession = await readTrustedPublisherSession({
        tx, actorUserId, sessionId, fence: params.trustedPublisherFence,
    });
    if (!publisherSession) return { ok: false, error: "forbidden" };
    // Only a known delivering claim can be excused by the current publisher's native acceptance.
    // Queued or blocked rows, and inherited claims without a known provider action, retain their rules.
    const deliveringClaimWhere: Prisma.SessionPendingMessageWhereInput = {
        sessionId,
        status: "queued",
        deliveryState: "delivering",
    };
    const acceptedCustodyLocalIds = params.acceptedCustodyLocalIds ?? [];
    const providerActions = PendingProviderActionSchema.options;
    const unresolvedClaimWhere: Prisma.SessionPendingMessageWhereInput = {
        ...deliveringClaimWhere,
        ...(acceptedCustodyLocalIds.length ? {
            OR: [
                { localId: { notIn: [...acceptedCustodyLocalIds] } },
                { providerAction: null },
                { providerAction: { notIn: [...providerActions] } },
            ],
        } : {}),
    };
    const rejoinUnresolvedClaim = () => tryRejoinProviderClaimInTx({
        tx,
        sessionId,
        publisherSessionWhere: publisherSession.where,
        unresolvedClaimWhere,
    });
    // An unresolved claim is normally rejoined before any new claim, so delivery stays one
    // provider invocation at a time. Steers are the exception: the provider queues them natively
    // and injects every queued steer together at its next input boundary, each with its own
    // acceptance evidence. While every unresolved claim is a steer and the turn is still
    // steerable, a further steer may be claimed; any other selection rejoins first (below).
    const firstUnresolved = await tx.sessionPendingMessage.findFirst({
        where: unresolvedClaimWhere,
        orderBy: PENDING_CLAIM_ORDER,
        select: { providerAction: true },
    });
    const steerPipelineOpen = foregroundState === "active_steerable" && firstUnresolved?.providerAction === "steer"
        && !await tx.sessionPendingMessage.findFirst({
            where: { ...unresolvedClaimWhere, AND: [{ OR: [{ providerAction: null }, { providerAction: { not: "steer" } }] }] },
            select: { localId: true },
        });
    if (firstUnresolved && !steerPipelineOpen) {
        const rejoined = await rejoinUnresolvedClaim();
        if (rejoined !== null) return rejoined;
    }
    if (
        foregroundState !== "ready"
        && foregroundState !== "active_steerable"
        && foregroundState !== "active_unsteerable"
    ) {
        return { ok: false, error: "invalid-params" };
    }

    if (
        !actorUserId
        || !sessionId
        || (
            params.expectedPendingVersion !== undefined
            && (!Number.isSafeInteger(params.expectedPendingVersion) || params.expectedPendingVersion < 0)
        )
    ) return { ok: false, error: "invalid-params" };

    // Released claim writers omitted this field and historically meant foreground-ready.
    // Current writers resolve the canonical account preference and send it explicitly.
    const deliveryTiming = params.deliveryTiming ?? "after_foreground_ready";

    const sessionRow = await tx.session.findUnique({
        where: { id: sessionId },
        select: {
            encryptionMode: true,
            seq: true,
            pendingCount: true,
            pendingBlockedCount: true,
            pendingVersion: true,
            lastViewedSessionSeq: true,
            pendingPermissionRequestCount: true,
            pendingUserActionRequestCount: true,
            active: true,
            archivedAt: true,
            runtimeActivityState: true,
            runtimeActivityActiveCount: true,
            runtimeActivityObservedAt: true,
            runtimeActivityRevision: true,
        },
    });
    if (!sessionRow) return { ok: false, error: "session-not-found" };
    const sessionEncryptionMode: "e2ee" | "plain" = sessionRow.encryptionMode === "plain" ? "plain" : "e2ee";
    const policy = readEncryptionFeatureEnv(process.env);

        const result = await (async () => {
            const sessionBefore = sessionRow;

            if (
                params.expectedPendingVersion !== undefined
                && sessionBefore.pendingVersion !== params.expectedPendingVersion
            ) {
                return {
                    ok: true,
                    didMaterialize: false,
                    pendingCount: sessionBefore.pendingCount ?? 0,
                    pendingBlockedCount: sessionBefore.pendingBlockedCount ?? 0,
                    pendingVersion: sessionBefore.pendingVersion ?? 0,
                    deferredReason: "pending_version_mismatch",
                    ...(noopDeliveryState ? { deliveryState: noopDeliveryState } : {}),
                } as const;
            }

            const queueHead = await tx.sessionPendingMessage.findFirst({
                where: { sessionId, status: "queued" },
                orderBy: PENDING_CLAIM_ORDER,
                select: pendingClaimCandidateSelect,
            });

            if (!queueHead) {
                const pendingCount = 0;
                const blockedCount = 0;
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
                        ...(noopDeliveryState ? { deliveryState: noopDeliveryState } : {}),
                    } as const;
                }

                return {
                    ok: true,
                    didMaterialize: false,
                    pendingCount: sessionBefore.pendingCount ?? 0,
                    pendingBlockedCount: sessionBefore.pendingBlockedCount ?? 0,
                    pendingVersion: sessionBefore.pendingVersion ?? 0,
                    ...(noopDeliveryState ? { deliveryState: noopDeliveryState } : {}),
                } as const;
            }
            if (readPendingLocalId(queueHead.localId) === null) {
                return { ok: false, error: "invalid-params" } as const;
            }

            // Acceptance lets an explicit action advance. Automatic delivery still
            // waits for settlement, except for the existing native steer pipeline.
            const explicitActionsOnly = acceptedCustodyLocalIds.length > 0 && await tx.sessionPendingMessage.findFirst({
                where: {
                    ...deliveringClaimWhere,
                    localId: { in: [...acceptedCustodyLocalIds] },
                    providerAction: {
                        in: [...providerActions],
                        ...(foregroundState === "active_steerable" ? { not: "steer" } : {}),
                    },
                },
                select: { localId: true },
            }) !== null;
            const priorityKinds: readonly PendingRequestedActionV1["kind"][] = explicitActionsOnly
                ? ["send_now", "steer_now"] : ["send_now", "steer_now", "steer_if_active"];
            const resolvePriorityActions = (ordinaryDeliveryWaitsForRuntimeIdle: boolean) => new Map(
                priorityKinds.flatMap((kind): [PendingRequestedActionV1["kind"], PendingProviderAction][] => {
                    const action = resolvePendingPriorityInvocation(kind, foregroundState, ordinaryDeliveryWaitsForRuntimeIdle);
                    return action === null ? [] : [[kind, action]];
                }),
            );
            const headAction = PendingRequestedActionV1Schema.safeParse(queueHead.requestedAction);
            // All writers store the strict, canonical { v, kind } projection. Query that projection
            // and keep both the FIFO and explicit-action lookups to one row of headers apiece.
            const findPriorityCandidate = async (actions: ReturnType<typeof resolvePriorityActions>) =>
                queueHead.deliveryState === null && headAction.success && actions.has(headAction.data.kind)
                    ? queueHead : await tx.sessionPendingMessage.findFirst({
                        where: {
                            sessionId, ...pendingMessageMaterializationWhere,
                            OR: Array.from(actions.keys(), kind => ({ requestedAction: { equals: { v: 1, kind } } })),
                        },
                        orderBy: PENDING_CLAIM_ORDER,
                        select: pendingClaimCandidateSelect,
                    });
            let exactActions = resolvePriorityActions(false);
            let exactActionCandidate = await findPriorityCandidate(exactActions);
            let runtimeIdleAdmission: ReturnType<typeof decideRuntimeIdleAdmission> | { decision: "defer"; reason: "unknown" } | null = null;
            let claimsDuringRuntimeActivity = false;
            if (!exactActionCandidate && foregroundState === "ready" && deliveryTiming === "after_runtime_idle") {
                const activityRead = readStoredSessionRuntimeActivityProjectionResult(sessionBefore);
                runtimeIdleAdmission = activityRead.status === "valid"
                    ? decideRuntimeIdleAdmission(activityRead.projection)
                    : { decision: "defer", reason: "unknown" };
                // Steering can start a foreground turn while ordinary queued input waits for idle.
                if (runtimeIdleAdmission.decision === "defer" && runtimeIdleAdmission.reason === "active") {
                    exactActions = resolvePriorityActions(true);
                    exactActionCandidate = await findPriorityCandidate(exactActions);
                    claimsDuringRuntimeActivity = exactActionCandidate !== null;
                }
            }
            if (!exactActionCandidate && (explicitActionsOnly || queueHead.deliveryState !== null)) {
                return {
                    ok: true,
                    didMaterialize: false,
                    pendingCount: sessionBefore.pendingCount ?? 0,
                    pendingBlockedCount: sessionBefore.pendingBlockedCount ?? 0,
                    pendingVersion: sessionBefore.pendingVersion ?? 0,
                    deferredReason: "waiting_for_predecessor",
                    ...(materializedDeliveryState ? { deliveryState: materializedDeliveryState } : {}),
                } as const;
            }

            const selected = exactActionCandidate ?? queueHead;
            const selectedAction = selected === queueHead ? headAction : PendingRequestedActionV1Schema.safeParse(selected.requestedAction);
            if (!selectedAction.success || readPendingLocalId(selected.localId) === null) {
                return { ok: false, error: "invalid-params" } as const;
            }
            // Automatic delivery remains FIFO. An explicit action is different: the selected
            // localId is authoritative and may bypass ordinary or blocked predecessors while they
            // remain queued. An unresolved delivering claim is rejoined before this transaction.
            if (!exactActionCandidate && foregroundState !== "ready") {
                return {
                    ok: true,
                    didMaterialize: false,
                    pendingCount: sessionBefore.pendingCount ?? 0,
                    pendingBlockedCount: sessionBefore.pendingBlockedCount ?? 0,
                    pendingVersion: sessionBefore.pendingVersion ?? 0,
                    deferredReason: "waiting_for_foreground_turn",
                    ...(noopDeliveryState ? { deliveryState: noopDeliveryState } : {}),
                } as const;
            }

            const requestedAction = selectedAction.data;
            const providerAction = exactActions.get(requestedAction.kind) ?? "send";
            if (steerPipelineOpen && providerAction !== "steer") {
                const rejoined = await rejoinUnresolvedClaim();
                if (rejoined !== null) return rejoined;
            }
            const activityDecision = exactActionCandidate ? null : runtimeIdleAdmission;
            if (activityDecision) {
                if (activityDecision.decision === "defer") {
                    return {
                        ok: true,
                        didMaterialize: false,
                        pendingCount: sessionBefore.pendingCount ?? 0,
                        pendingBlockedCount: sessionBefore.pendingBlockedCount ?? 0,
                        pendingVersion: sessionBefore.pendingVersion ?? 0,
                        deferredReason: activityDecision.reason === "active"
                            ? "waiting_for_runtime_activity"
                            : "runtime_activity_unknown",
                        ...(noopDeliveryState ? { deliveryState: noopDeliveryState } : {}),
                    } as const;
                }
                if (
                    !Number.isSafeInteger(params.expectedRuntimeActivityRevision)
                    || params.expectedRuntimeActivityRevision !== activityDecision.revision
                ) {
                    return {
                        ok: true,
                        didMaterialize: false,
                        pendingCount: sessionBefore.pendingCount ?? 0,
                        pendingBlockedCount: sessionBefore.pendingBlockedCount ?? 0,
                        pendingVersion: sessionBefore.pendingVersion ?? 0,
                        deferredReason: "runtime_activity_unknown",
                        ...(noopDeliveryState ? { deliveryState: noopDeliveryState } : {}),
                    } as const;
                }
            }

            const localId = selected.localId;
            await lockPendingWriteTargetsInTx(tx, sessionId, { observed: selected });
            const nextPending = await tx.sessionPendingMessage.findUniqueOrThrow({
                where: { sessionId_localId: { sessionId, localId } },
                select: {
                    localId: true, messageRole: true, content: true, providerAction: true, status: true,
                    deliveryState: true, createdAt: true, updatedAt: true,
                },
            });
            const content = toSessionMessageContentFromPending(nextPending.content as PrismaJson.SessionPendingMessageContent);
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

            {
                const existingTranscriptMessage = await tx.sessionMessage.findFirst({
                    where: { sessionId, localId },
                    select: { content: true, messageRole: true },
                });
                if (existingTranscriptMessage) {
                    const compatibility = resolvePendingTranscriptCompatibility({
                        existing: existingTranscriptMessage,
                        pending: { content, messageRole },
                    });
                    if (!compatibility.ok) {
                        if (!await acquireTrustedPendingPublisherAuthority({
                            tx, actorUserId, sessionId, fence: params.trustedPublisherFence,
                        })) return { ok: false, error: "forbidden" } as const;

                        // A conflicting transcript row cannot establish what previously reached the provider.
                        const pendingBlockedCountDelta = await markPendingDeliveryRowBlocked(tx, {
                            sessionId, row: nextPending, reason: "unknown",
                        });
                        if (pendingBlockedCountDelta === null) {
                            const current = await tx.session.findUniqueOrThrow({
                                where: { id: sessionId },
                                select: { pendingCount: true, pendingBlockedCount: true, pendingVersion: true },
                            });
                            return { ok: true, didMaterialize: false, ...current, deliveryState: noopDeliveryState } as const;
                        }
                        const { participantCursors, ...state } = await applyPendingSessionStateChange({
                            tx, sessionId, pendingBlockedCountDelta,
                        });
                        afterTx(tx, () => logger.warn({ sessionId, localId, conflict: compatibility.conflict },
                            "Pending materialization blocked by a transcript conflict"));
                        return {
                            ok: true,
                            didMaterialize: false,
                            ...state,
                            pendingStateChanged: true,
                            participantCursorsPending: participantCursors,
                            deliveryState: noopDeliveryState,
                        } as const;
                    }
                }

                const delivering = pendingDeliveryStatusV1ToPersistedFields({ status: "delivering" });
                const claimed = await tx.sessionPendingMessage.updateMany({
                    where: {
                        sessionId,
                        localId,
                        ...pendingMessageMaterializationWhere,
                        providerAction: null,
                    },
                    data: {
                        deliveryState: delivering.deliveryState,
                        deliveryBlockedReason: delivering.deliveryBlockedReason,
                        providerAction,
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
                        ...(noopDeliveryState ? { deliveryState: noopDeliveryState } : {}),
                    } as const;
                }

                const activationTarget = await reconcilePendingActivationAuthorizationForRemovedRequestInTx({
                    tx,
                    sessionId,
                    requestId: localId,
                });

                const pendingCount = await tx.sessionPendingMessage.count({
                    where: { sessionId, status: "queued" },
                });
                const pendingBlockedCount = await tx.sessionPendingMessage.count({
                    where: { sessionId, status: "queued", deliveryState: "blocked" },
                });
                const sessionSelect = {
                    seq: true,
                    pendingCount: true,
                    pendingBlockedCount: true,
                    pendingVersion: true,
                    lastViewedSessionSeq: true,
                    pendingPermissionRequestCount: true,
                    pendingUserActionRequestCount: true,
                    active: true,
                    archivedAt: true,
                } as const;
                const sessionFence = await tx.session.updateMany({
                    where: {
                        ...publisherSession.where,
                        ...(activityDecision || claimsDuringRuntimeActivity
                            ? { runtimeActivityRevision: sessionBefore.runtimeActivityRevision }
                            : {}),
                    },
                    data: { pendingCount, pendingBlockedCount, pendingVersion: { increment: 1 } },
                });
                if (sessionFence.count !== 1) throw new PublisherAuthorityLostError();
                const session = await tx.session.findUniqueOrThrow({
                    where: { id: sessionId },
                    select: sessionSelect,
                });

                const participantCursorsPending = await markPendingStateChangedParticipants({
                    tx,
                    sessionId,
                    pendingVersion: session.pendingVersion,
                    pendingCount: session.pendingCount,
                    pendingBlockedCount: session.pendingBlockedCount,
                    activationTarget,
                });

                return {
                    ok: true,
                    didMaterialize: true,
                    didWriteMessage: false,
                    message: {
                        id: null,
                        seq: null,
                        localId,
                        messageRole,
                        content,
                        requestedAction,
                        providerAction,
                        createdAt: nextPending.createdAt,
                        updatedAt: nextPending.updatedAt,
                    },
                    participantCursorsPending,
                    pendingCount: session.pendingCount,
                    pendingBlockedCount: session.pendingBlockedCount,
                    pendingVersion: session.pendingVersion,
                    ...(activationTarget ? { activationTarget } : {}),
                    deliveryState: materializedDeliveryState,
                    badgeAttentionChanged: didSessionActivityBadgeContributionChange(
                        sessionBefore,
                        {
                            seq: session.seq,
                            pendingCount: session.pendingCount,
                            pendingBlockedCount: session.pendingBlockedCount,
                            lastViewedSessionSeq: session.lastViewedSessionSeq,
                            pendingPermissionRequestCount: session.pendingPermissionRequestCount,
                            pendingUserActionRequestCount: session.pendingUserActionRequestCount,
                            active: session.active,
                            archivedAt: session.archivedAt,
                        },
                    ),
                } as const;
            }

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
