import { isNextTurnHostInput } from '@/sync/domains/session/input/hostAuthoredInput';
import { isPendingMessageProviderDeliveryInFlight } from '@/components/sessions/pending/pendingMessageVisualState';
import { isPendingTerminalTeamRefusal } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { useSessionArchivePending } from '@/hooks/session/useSessionArchivePending';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useSessionViewerSourceAccountScope } from '@/components/sessions/viewer/SessionViewerSourceAccountScope';
import { isPendingOutboxProjectionVisible } from '@/sync/engine/pending/pendingOutboxProjectionIdentity';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { readLatestLocalOutboundPendingUserMessageAt } from '@/sync/domains/messages/outgoingUserMessageActivity';
import { useSessionOpenApproval, useStorage } from '@/sync/domains/state/storage';
import type { PendingMessage, Session } from '@/sync/domains/state/storageTypes';
import { derivePendingRequestFlagsFromSession } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { hasMeaningfulActivityAfterRuntimeIssue } from '@/components/sessions/usageLimitRecovery/sessionUsageLimitActivityStaleness';

type SessionRuntimeStatusFields = Pick<
    Session,
    | 'active'
    | 'activeAt'
    | 'pendingActivationAuthorization'
    | 'archivedAt'
    | 'viewer'
    | 'presence'
    | 'thinking'
    | 'thinkingAt'
    | 'latestTurnStatus'
    | 'latestTurnStatusObservedAt'
    | 'runtimeActivityState'
    | 'runtimeActivityActiveCount'
    | 'runtimeActivityScheduledWake'
    | 'runtimeActivityObservedAt'
    | 'runtimeActivityRevision'
    | 'lastRuntimeIssue'
    | 'pendingPermissionRequestCount'
    | 'pendingUserActionRequestCount'
    | 'optimisticThinkingAt'
    | 'resumingAt'
> & Readonly<{
    /**
     * The one composer fact the Session's activity time feeds. Every arriving message moves
     * `meaningfulActivityAt`; projecting it raw re-ran the whole composer controller per message.
     */
    hasActivityAfterRuntimeIssue: boolean;
    hasPendingPermissionRequests: boolean;
    hasPendingUserActionRequests: boolean;
    pendingRequestObservedAt: number | null;
    pendingCount: number;
    pendingInputWakeRequestedAt: number | null;
    pendingDeliveringInputAt: number | null;
}>;

function selectSessionRuntimeStatusFields(
    session: Session,
    pendingMessages: ReadonlyArray<PendingMessage>,
): SessionRuntimeStatusFields {
    const pendingFlags = derivePendingRequestFlagsFromSession(session);
    const optimisticPendingUserMessageAt = readLatestLocalOutboundPendingUserMessageAt(pendingMessages);
    let pendingCount = 0;
    let pendingDeliveringInputAt: number | null = null;
    for (const message of pendingMessages) {
        if (message.pendingHostFollowInput && isNextTurnHostInput(message, session.ownerAccountId)) continue;
        if (!isPendingTerminalTeamRefusal(message.pendingDeliveryStatus, message.pendingDeliveryBlockedReason)) pendingCount++;
        if (message.messageRole === 'user' && !message.recipient && isPendingMessageProviderDeliveryInFlight(message)) {
            pendingDeliveringInputAt = Math.max(pendingDeliveringInputAt ?? 0, message.updatedAt);
        }
    }
    const activation = session.pendingActivationAuthorization;
    return {
        active: session.active,
        activeAt: session.activeAt,
        pendingActivationAuthorization: activation,
        pendingInputWakeRequestedAt: activation?.status === 'waiting' ? activation.requestedAt : null,
        pendingDeliveringInputAt: session.pendingDeliveringInputAt === undefined
            ? pendingDeliveringInputAt : session.pendingDeliveringInputAt,
        archivedAt: session.archivedAt,
        viewer: session.viewer,
        presence: session.presence,
        thinking: session.thinking,
        thinkingAt: session.thinkingAt,
        latestTurnStatus: session.latestTurnStatus,
        latestTurnStatusObservedAt: session.latestTurnStatusObservedAt,
        runtimeActivityState: session.runtimeActivityState,
        runtimeActivityActiveCount: session.runtimeActivityActiveCount,
        runtimeActivityScheduledWake: session.runtimeActivityScheduledWake,
        runtimeActivityObservedAt: session.runtimeActivityObservedAt,
        runtimeActivityRevision: session.runtimeActivityRevision,
        lastRuntimeIssue: session.lastRuntimeIssue,
        hasActivityAfterRuntimeIssue: hasMeaningfulActivityAfterRuntimeIssue(session),
        pendingPermissionRequestCount: session.pendingPermissionRequestCount,
        pendingUserActionRequestCount: session.pendingUserActionRequestCount,
        optimisticThinkingAt: session.optimisticThinkingAt ?? optimisticPendingUserMessageAt ?? null,
        resumingAt: session.resumingAt,
        hasPendingPermissionRequests: pendingFlags.hasPendingPermissionRequests,
        hasPendingUserActionRequests: pendingFlags.hasPendingUserActionRequests,
        // The Home's own time of its counts: with a derived one, counts from before the answer look newer than it.
        pendingRequestObservedAt: session.pendingRequestObservedAt ?? null,
        pendingCount,
    };
}

/**
 * The composer's live runtime view of its Session. It carries no `meaningfulActivityAt`: the shell
 * session leaves it out of its facts and this projection replaces it with `hasActivityAfterRuntimeIssue`,
 * so a stale activity time can never be read from here.
 */
export type SessionRuntimeStatusSource = Omit<Session, 'meaningfulActivityAt'> & Readonly<{
    hasActivityAfterRuntimeIssue: boolean;
    pendingInputWakeRequestedAt?: number | null;
    pendingDeliveringInputAt?: number | null;
    openApprovalObservedAt?: number | null;
    waitingForRunSetupAnswer?: true;
}>;

export function useSessionRuntimeStatusSource(session: Session, accountScope?: ServerAccountScope | null): SessionRuntimeStatusSource;
export function useSessionRuntimeStatusSource(session: null, accountScope?: ServerAccountScope | null): null;
export function useSessionRuntimeStatusSource(session: Session | null, accountScope?: ServerAccountScope | null): SessionRuntimeStatusSource | null;
export function useSessionRuntimeStatusSource(session: Session | null, accountScope?: ServerAccountScope | null): SessionRuntimeStatusSource | null {
    const sessionId = session?.id ?? '';
    const activeServerId = useActiveServerSnapshot().serverId;
    const viewerScope = useSessionViewerSourceAccountScope();
    const pendingScope = accountScope === undefined ? viewerScope : accountScope;
    const archiving = useSessionArchivePending(normalizeSessionAddress(session?.serverId ?? activeServerId, sessionId));
    const openApproval = useSessionOpenApproval(session?.serverId ?? activeServerId, sessionId);
    const openApprovalObservedAt = openApproval?.observedAt ?? null;
    const waitingForRunSetupAnswer = openApproval?.waitingForRunSetupAnswer;
    const runtimeFields = useStorage(
        useShallow((state) => {
            const liveSession = sessionId.length > 0
                ? selectHomeQualifiedSession(state, sessionId, pendingScope?.serverId ?? session?.serverId, activeServerId) ?? session
                : null;
            const pendingMessages = sessionId.length > 0
                ? (state.sessionPending[sessionId]?.messages ?? []).filter(message =>
                    isPendingOutboxProjectionVisible(message, pendingScope))
                : [];
            return liveSession ? selectSessionRuntimeStatusFields(liveSession, pendingMessages) : null;
        }),
        { sessions: [sessionId], sessionPending: [sessionId] },
    );

    return React.useMemo(() => {
        if (!session) return session;
        const { meaningfulActivityAt: _shellActivityAt, ...shell } = session;
        const pending = waitingForRunSetupAnswer
            ? runtimeFields ?? derivePendingRequestFlagsFromSession(session) : null;
        return {
            ...shell,
            hasActivityAfterRuntimeIssue: hasMeaningfulActivityAfterRuntimeIssue(session),
            ...runtimeFields,
            archiving,
            openApprovalObservedAt,
            ...(pending && !pending.hasPendingPermissionRequests && !pending.hasPendingUserActionRequests
                ? { waitingForRunSetupAnswer: true as const } : {}),
        };
    }, [archiving, openApprovalObservedAt, runtimeFields, session, waitingForRunSetupAnswer]);
}
