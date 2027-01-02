import * as React from 'react';
import { readSessionStopHoldCauseV1, resolveSessionAutoResumeAdmissionV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';

import type { ManagedWakeProjection } from '@/sync/domains/pending/managedWakeProjection';
import { useStorage } from '@/sync/domains/state/storage';
import type { DiscardedPendingMessage, PendingMessage, Session } from '@/sync/domains/state/storageTypes';
import { readReplacedMachinePendingActivation, resolvePendingActivationBanner } from './resolvePendingActivationBanner';
import { findSessionDeliveryFailureMessage, resolveRetainedSharedModelFailure, resolveSessionDeliveryFailure } from './pendingMessageVisualState';

const EMPTY_STORAGE_SCOPE = Object.freeze({});

/**
 * One owner of a Session's pending-activation presentation for every consumer (Session composer,
 * Inbox row): the acquired managed wake projection, the person's explicit-stop hold and the in-flight
 * resume share one recovery decision. Subscribes only to this Session's
 * `resumingAt`; every other input is a fact its caller already holds.
 */
export function useSessionPendingActivationPresentation(input: Readonly<{
    sessionId: string;
    session: Pick<Session, 'active' | 'activeAt' | 'archivedAt' | 'modelModeUpdatedAt' | 'pendingActivationAuthorization' | 'pendingActivationFailureDetails' | 'lastRuntimeIssue' | 'runtimePlacement' | 'replacementContinuation' | 'ownerAccountId'>;
    /** The Session's owner metadata view (explicit stop lives there); null when unreadable. */
    ownerMetadata: unknown;
    /** Canonical Machine reachability; `null` while unknown. */
    machineReachable: boolean | null;
    canWrite: boolean;
    /** Whether the viewer may start this Session (`canStartSession`). */
    canStart: boolean;
    viewerRentsMachine?: boolean;
    pendingMessages: readonly PendingMessage[];
    discardedMessages?: readonly DiscardedPendingMessage[];
    /** Shared acquisition already decided the observed wake and pending custody. */
    managedWakeProjection: ManagedWakeProjection | null;
    /** The composer's own live submission owns the moment; no recovery competes with it. */
    suppressed?: boolean;
    startingInput?: boolean;
    machineAccessRemoved?: boolean;
    openInOlderTerminal?: boolean;
}>) {
    const resumingScope = React.useMemo(
        () => (input.sessionId ? { sessions: [input.sessionId] as const } : EMPTY_STORAGE_SCOPE),
        [input.sessionId],
    );
    const resumingAt = useStorage(state => state.sessions[input.sessionId]?.resumingAt ?? null, resumingScope);
    const { session, ownerMetadata, canWrite, canStart, viewerRentsMachine, pendingMessages, discardedMessages, suppressed } = input;
    // A cloud Session on the Home has no Machine to reach.
    const machineReachable = session.runtimePlacement?.kind === 'home' ? true : input.machineReachable;
    const [deliveryFailure, deliveryFailureMessage] = React.useMemo(() => {
        const queued = resolveSessionDeliveryFailure(pendingMessages, session, input.machineAccessRemoved === true);
        if (queued) return [queued, findSessionDeliveryFailureMessage(pendingMessages, session, input.machineAccessRemoved === true)] as const;
        const retained = resolveRetainedSharedModelFailure(discardedMessages, session);
        return [retained?.failure ?? null, retained?.message ?? null] as const;
    }, [input.machineAccessRemoved, pendingMessages, discardedMessages, session.active, session.activeAt, session.modelModeUpdatedAt,
        session.pendingActivationAuthorization, session.pendingActivationFailureDetails, session.lastRuntimeIssue]);
    const continuesInNewSession = deliveryFailure?.recovery === 'new_session' || deliveryFailure?.recovery === 'continue_with_history';
    const managedWakeProjection = continuesInNewSession ? null : input.managedWakeProjection;
    const autoResumeAdmission = resolveSessionAutoResumeAdmissionV1({ metadata: ownerMetadata, archivedAt: session.archivedAt,
        machineAvailable: machineReachable === true, authorityAvailable: ownerMetadata !== null });
    const holdCause = readSessionStopHoldCauseV1(ownerMetadata);
    const authorization = machineReachable && readReplacedMachinePendingActivation(session)
        ? null : session.pendingActivationAuthorization;
    const presentation = React.useMemo(() => (suppressed && !input.startingInput && authorization?.status !== 'waiting') || continuesInNewSession ? null : resolvePendingActivationBanner({
        authorization, activeAt: session.activeAt, active: session.active, startingInput: input.startingInput,
        ownerAccountId: session.ownerAccountId,
        machineReachable, canWrite, canStart, viewerRentsMachine, resumingAt, pendingMessages, managedWakeProjection, autoResumeAdmission, holdCause,
        openInOlderTerminal: input.openInOlderTerminal,
    }), [autoResumeAdmission, holdCause, canWrite, canStart, viewerRentsMachine, continuesInNewSession, machineReachable, managedWakeProjection, pendingMessages, resumingAt,
        session.active, session.activeAt, session.ownerAccountId, authorization, suppressed, input.startingInput, input.openInOlderTerminal]);
    return { presentation, deliveryFailure, deliveryFailureMessage, managedWakeProjection, autoResumeAdmission, resumingAt };
}
