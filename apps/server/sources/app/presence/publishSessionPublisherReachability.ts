import { scheduleTrackedSessionBadgeRefresh } from '@/app/activity/refreshAccountActivityBadgePushes';
import {
    buildPendingChangedUpdate, buildSessionActivityEphemeral, buildUpdateSessionUpdate, eventRouter, type ClientConnection,
} from '@/app/events/eventRouter';
import {
    loadSessionTranscriptPublicationRecipientProjection,
    projectSessionTranscriptPublicationPendingProjection,
    projectSessionTranscriptPublicationRealtimeProjection,
} from '@/app/session/sessionTranscriptPublicationPolicy';
import { randomKeyNaked } from '@/utils/keys/randomKeyNaked';

import type { RegisterSessionPublisherResult, TouchSessionPublisherResult } from './sessionPublisherPresence';

type ReachableSessionPublisher = Extract<RegisterSessionPublisherResult | TouchSessionPublisherResult, { status: 'registered' | 'touched' }>;

/** Fan out committed reachability and Pending recovery to the ordinary Session audience. */
export async function publishSessionPublisherReachability(params: Readonly<{
    sessionId: string;
    publisherAccountId: string;
    result: ReachableSessionPublisher;
    skipSenderConnection?: ClientConnection;
}>): Promise<void> {
    const { sessionId, publisherAccountId, result, skipSenderConnection } = params;
    // Active-to-active heartbeat has no recipient work. Only its persisted deadline moves.
    if (result.status === "touched" && result.recipientCursors.length === 0) return;
    // A held reply wait re-reads when this recovery blocked its uncertain input.
    if (result.status === "registered" && result.pendingState) eventRouter.announceSessionInputReplyChange({ sessionId });
    const session = await loadSessionTranscriptPublicationRecipientProjection(sessionId);
    if (session) await Promise.all(
        result.recipientCursors.map(async ({ accountId, cursor }) => {
            const realtimeProjection = projectSessionTranscriptPublicationRealtimeProjection(
                {
                    active: true,
                    activeAt: result.activeAt.getTime(),
                    ...(result.status === "registered" && result.activity.status === "applied"
                        ? result.activity.projection
                        : {}),
                },
                session,
                accountId,
            );
            const pendingProjection = result.status === "registered" && result.pendingState
                ? projectSessionTranscriptPublicationPendingProjection({
                    ...result.pendingState,
                    changedByAccountId: publisherAccountId,
                }, session, accountId)
                : null;
            if (realtimeProjection.kind === "publish") {
                eventRouter.emitUpdate({
                    userId: accountId,
                    payload: buildUpdateSessionUpdate(
                        sessionId,
                        cursor,
                        randomKeyNaked(12),
                        undefined,
                        undefined,
                        realtimeProjection.value,
                    ),
                    recipientFilter: { type: "all-interested-in-session", sessionId },
                    skipSenderConnection: accountId === publisherAccountId ? skipSenderConnection : undefined,
                });
            }
            if (pendingProjection?.kind === "publish") {
                eventRouter.emitUpdate({
                    userId: accountId,
                    payload: buildPendingChangedUpdate(
                        { sessionId, ...pendingProjection.value },
                        cursor,
                        randomKeyNaked(12),
                    ),
                    recipientFilter: { type: "all-interested-in-session", sessionId },
                });
            }
        }),
    );
    if (result.badgeAttentionChanged) {
        scheduleTrackedSessionBadgeRefresh({
            badgeAttentionChanged: true,
            sessionId,
        });
    }
    // As at the close: on another person's Machine the publisher is that Machine's Account.
    publishSessionOnline({ sessionId, accountId: session?.accountId ?? publisherAccountId, activeAt: result.activeAt.getTime() });
}

/** Tell the Session's person that its runtime is there. */
export function publishSessionOnline({ sessionId, accountId, activeAt }: Readonly<{ sessionId: string; accountId: string; activeAt: number }>): void {
    eventRouter.emitEphemeral({
        userId: accountId,
        payload: buildSessionActivityEphemeral(sessionId, true, activeAt, false),
        recipientFilter: { type: 'user-scoped-only' },
    });
}
