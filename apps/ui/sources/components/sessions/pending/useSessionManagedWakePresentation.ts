import * as React from 'react';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { deriveManagedWakeProjection, readManagedWakeAuthorization } from '@/sync/domains/pending/managedWakeProjection';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useStorage, useMachineListStatusForServer } from '@/sync/domains/state/storage';
import type { PendingMessage, Session } from '@/sync/domains/state/storageTypes';
import { useManagedPendingWakeObservation } from './useManagedPendingWakeObservation';
import { resolveSessionDeliveryFailure } from './pendingMessageVisualState';

const EMPTY_STORAGE_SCOPE = Object.freeze({});
const SOCKET_LAST_CONNECTED_SCOPE = Object.freeze({ socketLastConnectedAt: true as const });

/** Acquired once by the presented Session; header and composer consume the same observed wake. */
export function useSessionManagedWakePresentation(input: Readonly<{
    session: (Pick<Session, 'id' | 'activeAt' | 'pendingActivationAuthorization' | 'pendingActivationFailureDetails'>
        & Partial<Pick<Session, 'active' | 'lastRuntimeIssue'>>) | null;
    accountLifetime: ServerAccountScopeLifetime | null;
    machineReachable: boolean | null;
    pendingMessages: readonly PendingMessage[];
    pendingLoaded: boolean;
    pendingReadState?: 'loading' | 'error';
    /** The presenting surface's presentation by subscription; a hidden surface keeps its last observed wake. */
    active?: Readonly<{ get: () => boolean; subscribe: (listener: () => void) => () => void }>;
}>) {
    // The stages of a computer's start belong to its owner; an Embed's visitor sees only their own waiting message.
    const authorization = input.session && !isEmbedWindowContext() ? readManagedWakeAuthorization(input.session) : null;
    const reconnectSignal = useStorage(
        state => authorization ? state.socketLastConnectedAt : null,
        authorization ? SOCKET_LAST_CONNECTED_SCOPE : EMPTY_STORAGE_SCOPE,
    );
    const observation = useManagedPendingWakeObservation({
        sessionId: input.session?.id ?? '', authorization, accountLifetime: input.accountLifetime,
        reconnectSignal,
        ...(input.active ? { active: input.active } : {}),
    });
    const inventoryStatus = useMachineListStatusForServer(authorization ? input.accountLifetime?.scope.serverId ?? '' : '');
    const resumingSessionId = authorization ? input.session?.id ?? '' : '';
    const resumingScope = React.useMemo(
        () => (resumingSessionId ? { sessions: [resumingSessionId] as const } : EMPTY_STORAGE_SCOPE),
        [resumingSessionId],
    );
    const resumingAt = useStorage(
        state => resumingSessionId ? state.sessions[resumingSessionId]?.resumingAt ?? null : null,
        resumingScope,
    );
    const machineInventoryState = inventoryStatus === 'loading' ? 'loading' as const : 'read' as const;
    const deliveryFailure = React.useMemo(() => resolveSessionDeliveryFailure(input.pendingMessages, input.session, false),
        [input.pendingMessages, input.session?.active, input.session?.activeAt, input.session?.pendingActivationAuthorization,
            input.session?.pendingActivationFailureDetails, input.session?.lastRuntimeIssue]);
    const projection = React.useMemo(() => authorization && deliveryFailure?.recovery !== 'new_session' ? deriveManagedWakeProjection({
        managed: observation.machine, activation: authorization, machineReachable: input.machineReachable,
        pending: input.pendingMessages.find(message => message.localId === authorization.requestId) ?? null,
        runtimeResuming: resumingAt != null, pendingLoaded: input.pendingLoaded,
        pendingReadState: input.pendingReadState, managedReadState: observation.kind, machineInventoryState,
    }) : null, [authorization, deliveryFailure?.recovery, input.machineReachable, input.pendingLoaded, input.pendingMessages,
        input.pendingReadState, observation.machine, observation.kind, machineInventoryState, resumingAt]);
    const stableObservation = React.useMemo(() => observation, [observation.kind, observation.machine]);
    return React.useMemo(() => ({ authorization, observation: stableObservation, projection }),
        [authorization, stableObservation, projection]);
}

export type SessionManagedWakePresentation = ReturnType<typeof useSessionManagedWakePresentation>;
