import { scheduleTrackedSessionBadgeRefresh } from "@/app/activity/refreshAccountActivityBadgePushes";
import {
    buildSessionActivityEphemeral,
    buildUpdateSessionUpdate,
    eventRouter,
    type ClientConnection,
} from "@/app/events/eventRouter";
import type {
    CloseSessionPublisherResult,
} from "@/app/presence/sessionPublisherPresence";
import {
    loadSessionTranscriptPublicationRecipientProjection,
    projectSessionTranscriptPublicationRealtimeProjection,
} from "@/app/session/sessionTranscriptPublicationPolicy";
import { randomKeyNaked } from "@/utils/keys/randomKeyNaked";

type ClosedSessionPublisher = Extract<CloseSessionPublisherResult, { status: "closed" }>;

/** The single post-commit fanout owner for an authoritative publisher close. */
export async function publishSessionPublisherClose(params: Readonly<{
    sessionId: string;
    publisherAccountId: string;
    closed: ClosedSessionPublisher;
    skipSenderConnection?: ClientConnection;
}>): Promise<void> {
    const session = await loadSessionTranscriptPublicationRecipientProjection(params.sessionId);
    const activeAtMs = params.closed.activeAt.getTime();
    if (session) {
        const realtimePayload = {
            active: false,
            activeAt: activeAtMs,
            ...(params.closed.lifecycleStateReason ? { lifecycleStateReason: params.closed.lifecycleStateReason } : {}),
            ...(params.closed.projection ?? {}),
            ...(params.closed.turnProjection ?? {}),
        };
        for (const { accountId, cursor } of params.closed.recipientCursors) {
            const projection = projectSessionTranscriptPublicationRealtimeProjection(
                realtimePayload,
                session,
                accountId,
            );
            if (projection.kind === "suppress") continue;
            eventRouter.emitUpdate({
                userId: accountId,
                payload: buildUpdateSessionUpdate(
                    params.sessionId,
                    cursor,
                    randomKeyNaked(12),
                    undefined,
                    undefined,
                    projection.value,
                ),
                recipientFilter: { type: "all-interested-in-session", sessionId: params.sessionId },
                ...(params.skipSenderConnection && accountId === params.publisherAccountId
                    ? { skipSenderConnection: params.skipSenderConnection }
                    : {}),
            });
        }
    }
    eventRouter.emitEphemeral({
        userId: session?.accountId ?? params.publisherAccountId,
        payload: buildSessionActivityEphemeral(
            params.sessionId,
            false,
            activeAtMs,
            false,
        ),
        recipientFilter: { type: "user-scoped-only" },
    });
    scheduleTrackedSessionBadgeRefresh({
        badgeAttentionChanged: params.closed.badgeAttentionChanged,
        sessionId: params.sessionId,
    });
}
