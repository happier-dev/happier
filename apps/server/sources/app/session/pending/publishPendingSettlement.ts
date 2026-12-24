import { scheduleTrackedSessionBadgeRefresh } from '@/app/activity/refreshAccountActivityBadgePushes';
import { buildPendingResolvedMessageUpdate, eventRouter } from '@/app/events/eventRouter';
import { resolveSessionMessageAccountActor } from '@/app/session/messages/projectSessionMessageAccountActors';
import { publishSessionReadyProjectionUpdate } from '@/app/session/ready/publishSessionReadyProjectionUpdate';
import { randomKeyNaked } from '@/utils/keys/randomKeyNaked';

import type { BlockPendingDeliveryResult, EnqueuePendingMessageResult, ResolveAcceptedPendingDeliveryResult, SettlePendingInputAdmissionResult } from './pendingMessageService';
import type { MaterializeNextPendingMessageResult } from './materializeNextPendingMessage';
import { emitPendingChanged } from './publishPendingMutation';

export async function emitPublicationSafePendingChanged(params: Readonly<{
    data: Omit<Parameters<typeof emitPendingChanged>[0], "recipientCursors">;
    recipientCursors: readonly Readonly<{ accountId: string; cursor: number }>[];
}>): Promise<void> {
    await emitPendingChanged({ ...params.data, recipientCursors: [...params.recipientCursors] });
}

export async function publishPendingMaterializationState(params: Readonly<{
    actorUserId: string;
    sessionId: string;
    executionRunId?: string;
    result: Extract<MaterializeNextPendingMessageResult, { ok: true }>;
}>): Promise<void> {
    const { actorUserId, sessionId, executionRunId, result } = params;
    const state = result.sessionPendingStateForPublication ?? result;
    await emitPublicationSafePendingChanged({
        data: {
            sessionId,
            pendingCount: state.pendingCount,
            pendingBlockedCount: state.pendingBlockedCount,
            pendingVersion: state.pendingVersion,
            changedByAccountId: actorUserId,
            ...(executionRunId ? { recipient: { kind: "execution_run" as const, runId: executionRunId } } : {}),
            ...(result.didMaterialize ? { meaningfulActivityAt: result.meaningfulActivityAt } : {}),
        },
        recipientCursors: result.recipientCursorsPending ?? [],
    });
    scheduleTrackedSessionBadgeRefresh({
        badgeAttentionChanged: result.badgeAttentionChanged ?? false,
        sessionId,
    });
}

export async function publishAcceptedPendingSettlement(params: Readonly<{
    actorUserId: string;
    sessionId: string;
    executionRunId?: string;
    result: ResolveAcceptedPendingDeliveryResult;
}>): Promise<void> {
    const { result, executionRunId } = params;
    if (!result.ok) {
        if (result.error !== "transcript-conflict" || result.pendingStateChanged !== true) return;
        const recipientCursors = result.recipientCursors ?? [];
        await emitPublicationSafePendingChanged({
            data: {
                sessionId: params.sessionId,
                pendingCount: result.pendingCount ?? 0,
                ...(typeof result.pendingBlockedCount === "number" ? { pendingBlockedCount: result.pendingBlockedCount } : {}),
                pendingVersion: result.pendingVersion ?? 0,
                changedByAccountId: params.actorUserId,
                ...(executionRunId ? { recipient: { kind: "execution_run" as const, runId: executionRunId } } : {}),
            },
            recipientCursors,
        });
        scheduleTrackedSessionBadgeRefresh({
            badgeAttentionChanged: result.badgeAttentionChanged ?? false,
            sessionId: params.sessionId,
        });
        return;
    }
    if (result.didResolve !== true) return;

    const recipientCursorsMessage = result.recipientCursorsMessage ?? [];
    const recipientCursorsPending = result.recipientCursorsPending ?? result.recipientCursors;
    const resolvedMessage = result.message ? {
        ...result.message,
        accountActor: await resolveSessionMessageAccountActor(result.message),
    } : null;
    await Promise.all(recipientCursorsMessage.map(async ({ accountId, cursor }) => {
        if (!resolvedMessage) return;
        await eventRouter.emitUpdate({
            userId: accountId,
            payload: buildPendingResolvedMessageUpdate(
                resolvedMessage,
                params.sessionId,
                cursor,
                randomKeyNaked(12),
                result.didUpdate === true && result.didWrite !== true
                    ? "message-updated"
                    : "new-message",
            ),
            recipientFilter: { type: "all-interested-in-session", sessionId: params.sessionId },
        });
    }));
    await publishSessionReadyProjectionUpdate({
        sessionId: params.sessionId,
        readyProjection: result.readyProjection,
    });
    await emitPublicationSafePendingChanged({
        data: {
            sessionId: params.sessionId,
            pendingCount: result.pendingCount,
            pendingBlockedCount: result.pendingBlockedCount,
            pendingVersion: result.pendingVersion,
            changedByAccountId: params.actorUserId,
            ...(executionRunId ? { recipient: { kind: "execution_run" as const, runId: executionRunId } } : {}),
        },
        recipientCursors: recipientCursorsPending,
    });
    scheduleTrackedSessionBadgeRefresh({
        badgeAttentionChanged: result.badgeAttentionChanged,
        sessionId: params.sessionId,
    });
}

export async function publishPendingInputAdmissionSettlement(params: Readonly<{
    actorUserId: string;
    sessionId: string;
    result: SettlePendingInputAdmissionResult;
}>): Promise<void> {
    const { result } = params;
    if (!result.ok) return;
    const settledMessage = result.message
        ? {
            ...result.message,
            accountActor: await resolveSessionMessageAccountActor(result.message),
        }
        : null;
    await Promise.all(result.recipientCursorsMessage.map(async ({ accountId, cursor }) => {
        if (!settledMessage) return;
        await eventRouter.emitUpdate({
            userId: accountId,
            payload: buildPendingResolvedMessageUpdate(
                settledMessage,
                params.sessionId,
                cursor,
                randomKeyNaked(12),
            ),
            recipientFilter: { type: "all-interested-in-session", sessionId: params.sessionId },
        });
    }));
    await publishSessionReadyProjectionUpdate({
        sessionId: params.sessionId,
        readyProjection: result.readyProjection,
    });
    await emitPublicationSafePendingChanged({
        data: {
            sessionId: params.sessionId,
            pendingCount: result.pendingCount,
            pendingBlockedCount: result.pendingBlockedCount,
            pendingVersion: result.pendingVersion,
            changedByAccountId: params.actorUserId,
            ...(result.executionRunId ? { recipient: { kind: "execution_run" as const, runId: result.executionRunId } } : {}),
        },
        recipientCursors: result.recipientCursorsPending,
    });
    scheduleTrackedSessionBadgeRefresh({
        badgeAttentionChanged: result.badgeAttentionChanged,
        sessionId: params.sessionId,
    });
}

export async function publishEnqueuedPendingMessage(params: Readonly<{
    actorUserId: string;
    sessionId: string;
    executionRunId?: string;
    result: EnqueuePendingMessageResult;
}>): Promise<void> {
    const { result: res, sessionId, actorUserId, executionRunId } = params;
    if (!res.ok || res.suppressed === true && !res.activationTarget) return;
    await emitPendingChanged({
        sessionId,
        changedByAccountId: actorUserId,
        pendingCount: res.pendingCount,
        pendingBlockedCount: res.pendingBlockedCount,
        pendingVersion: res.pendingVersion,
        ...(executionRunId ? { recipient: { kind: "execution_run" as const, runId: executionRunId } } : {}),
        meaningfulActivityAt: res.terminal === true || res.suppressed === true ? undefined : res.meaningfulActivityAt,
        recipientCursors: res.recipientCursors,
        ...("activationTarget" in res && res.activationTarget
            ? { activationTarget: res.activationTarget }
            : {}),
        ...("resetStartWakeTarget" in res && res.resetStartWakeTarget ? { resetStartWakeTarget: res.resetStartWakeTarget } : {}),
    });
    scheduleTrackedSessionBadgeRefresh({
        badgeAttentionChanged: res.badgeAttentionChanged,
        sessionId,
    });
}

export async function publishBlockedPendingDelivery(params: Readonly<{
    actorUserId: string;
    sessionId: string;
    executionRunId?: string;
    result: BlockPendingDeliveryResult;
}>): Promise<void> {
    const { result: res, sessionId, actorUserId, executionRunId } = params;
    if (!res.ok) return;
    await emitPendingChanged({
        sessionId,
        changedByAccountId: actorUserId,
        pendingCount: res.pendingCount,
        pendingBlockedCount: res.pendingBlockedCount,
        pendingVersion: res.pendingVersion,
        ...(executionRunId ? { recipient: { kind: "execution_run" as const, runId: executionRunId } } : {}),
        recipientCursors: res.recipientCursors,
    });
    scheduleTrackedSessionBadgeRefresh({
        badgeAttentionChanged: res.badgeAttentionChanged,
        sessionId,
    });
}
