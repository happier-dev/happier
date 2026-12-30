import { configuration } from '@/configuration';
import type { PendingClaimForegroundState } from '../../pendingQueueV2Transport';
import {
    applyKnownPendingQueueState,
    countMaterializablePendingRows,
    type KnownPendingQueueState,
    type PendingQueueState,
    UNKNOWN_PENDING_QUEUE_STATE,
} from '../../pendingQueueState';
import {
    isActiveLatestTurnStatus,
    isTerminalSessionTurnMutationAction,
    latestTurnStatusForSessionTurnMutationAction,
    type LatestTurnStatusSnapshot,
} from '../../sessionTurnStatusSnapshot';

type LocalTerminalIdentity = Readonly<{ mutationId: string; turnId?: string }>;

type SessionTurnMutationActionInput = Parameters<typeof latestTurnStatusForSessionTurnMutationAction>[0];

export type SessionClientMaterializationRuntime = Readonly<{
    readonly pendingQueueMaterializedLocalIds: ReadonlySet<string>;
    readonly agentQueueEchoSuppressedLocalIds: ReadonlySet<string>;
    getPendingQueueState: () => PendingQueueState;
    getLatestTurnStatus: () => LatestTurnStatusSnapshot | undefined;
    getLatestTurnStatusObservedAt: () => number | null;
    getLatestTurnSnapshot: () => Readonly<{
        status: Exclude<LatestTurnStatusSnapshot, null>;
        observedAt: number;
    }> | null;
    shouldAttemptPendingMaterialization: () => boolean;
    getPendingClaimForegroundState: (inFlightSteerAvailable: boolean) => PendingClaimForegroundState;
    shouldRefreshTurnStatusBeforePendingMaterialization: () => boolean;
    markTurnStatusRefreshPendingVersion: () => void;
    applyPendingQueueState: (state: KnownPendingQueueState) => boolean;
    rebasePendingQueueState: (state: KnownPendingQueueState) => void;
    applyLatestTurnStatus: (status: LatestTurnStatusSnapshot, observedAt?: number | null) => void;
    observeSessionTurnMutationAction: (
        action: SessionTurnMutationActionInput,
        observedAt?: number,
        identity?: LocalTerminalIdentity,
    ) => Readonly<{ isTerminal: boolean }>;
    observeAppliedLocalTerminal: (mutationId: string, isCurrentReceipt: () => boolean) => void;
    invalidateLocalTerminal: () => void;
    observeHomeTurnStatus: (status: LatestTurnStatusSnapshot, observedAt?: number | null, turnId?: string | null) => void;
    hasCurrentAppliedLocalTerminal: () => boolean;
    hasActiveLocalTurn: () => boolean;
    shouldForceRefreshStaleBlockedTurnStatus: () => boolean;
    hasMaterializedLocalId: (localId: string) => boolean;
    hasAgentQueueEchoSuppressedLocalId: (localId: string) => boolean;
    hasPendingQueueMaterializedLocalId: (localId: string) => boolean;
    /** A claimed steer is queued natively by the provider; it does not hold back the next claim. */
    isPendingQueueMaterializedSteer: (localId: string) => boolean;
    shouldKeepUserSocketConnected: (params: Readonly<{
        hasProviderInputConsumer: boolean;
        hasMetadataWaiters: boolean;
    }>) => boolean;
    markPendingQueueMaterializedLocalId: (localId: string, providerAction?: string | null) => void;
    markAgentQueueEchoSuppressedLocalId: (localId: string) => void;
    clearAgentQueueEchoSuppressedLocalId: (localId: string) => void;
    deleteMaterializedLocalId: (localId: string) => void;
    clearPendingMaterializedState: () => void;
    getPendingQueueMaterializedLocalIdsSize: () => number;
}>;

export function createSessionClientMaterializationRuntime(
    deps: Readonly<{
        onKeepAliveStateMayHaveChanged: () => void;
        initialPendingQueueState?: PendingQueueState | null;
        initialLatestTurnStatus?: LatestTurnStatusSnapshot | undefined;
        initialLatestTurnStatusObservedAt?: number | null;
        isPendingQueueMaterializationBlocked?: () => boolean;
    }>,
): SessionClientMaterializationRuntime {
    const pendingQueueMaterializedLocalIds = new Set<string>();
    const pendingQueueMaterializedSteerLocalIds = new Set<string>();
    const agentQueueEchoSuppressedLocalIds = new Set<string>();
    let pendingQueueState: PendingQueueState = deps.initialPendingQueueState ?? UNKNOWN_PENDING_QUEUE_STATE;
    let latestTurnStatus = deps.initialLatestTurnStatus;
    let latestTurnStatusObservedAt = deps.initialLatestTurnStatusObservedAt ?? null;
    let lastTurnStatusRefreshPendingVersion: number | null = null;
    let hasActiveLocalTurn = false;
    // Provenance of the current projected status, only for the last local mutation.
    let localTerminal: (LocalTerminalIdentity & { isCurrentReceipt?: () => boolean }) | undefined;
    let lastStaleBlockedTurnStatusRefreshAt = 0;

    const hasMaterializedLocalId = (localId: string): boolean =>
        pendingQueueMaterializedLocalIds.has(localId);

    const hasAgentQueueEchoSuppressedLocalId = (localId: string): boolean =>
        agentQueueEchoSuppressedLocalIds.has(localId);

    const hasPendingQueueMaterializedLocalId = (localId: string): boolean =>
        pendingQueueMaterializedLocalIds.has(localId);

    const applyLatestTurnStatusProjection = (
        status: LatestTurnStatusSnapshot,
        observedAt?: number | null,
    ): boolean => {
        const observedAtMs = typeof observedAt === 'number' && Number.isFinite(observedAt) && observedAt >= 0
            ? Math.trunc(observedAt)
            : null;
        if (observedAtMs === null) {
            if (latestTurnStatusObservedAt !== null) return false;
        } else if (
            latestTurnStatusObservedAt !== null
            && observedAtMs < latestTurnStatusObservedAt
        ) {
            return false;
        }

        latestTurnStatus = status;
        latestTurnStatusObservedAt = observedAtMs;
        return true;
    };

    const observeHomeTurnStatus = (
        status: LatestTurnStatusSnapshot,
        observedAt?: number | null,
        turnId?: string | null,
    ): void => {
        if (!localTerminal) return;
        if (observedAt != null && latestTurnStatusObservedAt != null && observedAt < latestTurnStatusObservedAt) return;
        if (observedAt == null || observedAt !== latestTurnStatusObservedAt || status !== latestTurnStatus
            || (turnId !== undefined && turnId !== (localTerminal.turnId ?? null))) {
            localTerminal = undefined;
        }
    };

    return {
        pendingQueueMaterializedLocalIds,
        agentQueueEchoSuppressedLocalIds,

        getPendingQueueState() {
            return pendingQueueState;
        },

        getLatestTurnStatus() {
            return latestTurnStatus;
        },

        getLatestTurnStatusObservedAt() {
            return latestTurnStatusObservedAt;
        },

        getLatestTurnSnapshot() {
            if (
                latestTurnStatus === undefined
                || latestTurnStatus === null
                || latestTurnStatusObservedAt === null
            ) {
                return null;
            }
            return {
                status: latestTurnStatus,
                observedAt: latestTurnStatusObservedAt,
            };
        },

        shouldAttemptPendingMaterialization() {
            if (deps.isPendingQueueMaterializationBlocked?.() === true) {
                return false;
            }
            return countMaterializablePendingRows(pendingQueueState) > 0;
        },

        getPendingClaimForegroundState(inFlightSteerAvailable) {
            if (!hasActiveLocalTurn && !isActiveLatestTurnStatus(latestTurnStatus)) return 'ready';
            return inFlightSteerAvailable ? 'active_steerable' : 'active_unsteerable';
        },

        shouldRefreshTurnStatusBeforePendingMaterialization() {
            if (!pendingQueueState.known || countMaterializablePendingRows(pendingQueueState) <= 0) {
                return false;
            }
            if (deps.isPendingQueueMaterializationBlocked?.() === true) {
                return false;
            }
            if (isActiveLatestTurnStatus(latestTurnStatus)) {
                return false;
            }
            if (latestTurnStatus === undefined) {
                return false;
            }
            return lastTurnStatusRefreshPendingVersion !== pendingQueueState.pendingVersion;
        },

        markTurnStatusRefreshPendingVersion() {
            if (!pendingQueueState.known || latestTurnStatus === undefined) return;
            lastTurnStatusRefreshPendingVersion = pendingQueueState.pendingVersion;
        },

        applyPendingQueueState(state) {
            const result = applyKnownPendingQueueState(pendingQueueState, state);
            pendingQueueState = result.state;
            return result.changed;
        },

        rebasePendingQueueState(state) {
            pendingQueueState = applyKnownPendingQueueState(UNKNOWN_PENDING_QUEUE_STATE, state).state;
            lastTurnStatusRefreshPendingVersion = null;
        },

        applyLatestTurnStatus(status, observedAt) {
            observeHomeTurnStatus(status, observedAt);
            applyLatestTurnStatusProjection(status, observedAt);
        },

        observeSessionTurnMutationAction(action, observedAt, identity) {
            localTerminal = undefined;
            const isTerminal = isTerminalSessionTurnMutationAction(action);
            const mapped = latestTurnStatusForSessionTurnMutationAction(action);
            if (mapped !== undefined && applyLatestTurnStatusProjection(mapped, observedAt) && isTerminal && identity) {
                localTerminal = identity;
            }
            if (action === 'begin') {
                hasActiveLocalTurn = true;
            } else if (isTerminal) {
                hasActiveLocalTurn = false;
            }
            return { isTerminal };
        },

        observeAppliedLocalTerminal(mutationId, isCurrentReceipt) {
            if (localTerminal?.mutationId === mutationId && isCurrentReceipt()) {
                localTerminal = { ...localTerminal, isCurrentReceipt };
            }
        },

        invalidateLocalTerminal() {
            localTerminal = undefined;
        },

        observeHomeTurnStatus,

        hasCurrentAppliedLocalTerminal() {
            return localTerminal?.isCurrentReceipt?.() === true;
        },

        hasActiveLocalTurn() {
            return hasActiveLocalTurn;
        },

        /**
         * Self-heal a stale busy gate: when ONLY a (possibly stale) 'in_progress' snapshot blocks
         * materialization and no canonical turn is active locally (e.g. a respawned runner or a
         * lost turn-end write), allow a throttled force-refresh of the server snapshot so queued
         * messages can never starve forever.
         */
        shouldForceRefreshStaleBlockedTurnStatus() {
            if (countMaterializablePendingRows(pendingQueueState) <= 0) return false;
            if (!isActiveLatestTurnStatus(latestTurnStatus)) return false;
            if (hasActiveLocalTurn) return false;
            const now = Date.now();
            if (
                lastStaleBlockedTurnStatusRefreshAt > 0
                && now - lastStaleBlockedTurnStatusRefreshAt < configuration.pendingQueueStateReconcileThrottleMs
            ) {
                return false;
            }
            lastStaleBlockedTurnStatusRefreshAt = now;
            return true;
        },

        hasMaterializedLocalId,
        hasAgentQueueEchoSuppressedLocalId,
        hasPendingQueueMaterializedLocalId,

        shouldKeepUserSocketConnected({ hasProviderInputConsumer, hasMetadataWaiters }) {
            return hasProviderInputConsumer
                || hasMetadataWaiters
                || pendingQueueMaterializedLocalIds.size > 0;
        },

        isPendingQueueMaterializedSteer(localId) {
            return pendingQueueMaterializedSteerLocalIds.has(localId);
        },

        markPendingQueueMaterializedLocalId(localId, providerAction) {
            if (!localId) return;
            pendingQueueMaterializedLocalIds.add(localId);
            if (providerAction === 'steer') pendingQueueMaterializedSteerLocalIds.add(localId);
            else pendingQueueMaterializedSteerLocalIds.delete(localId);
        },

        markAgentQueueEchoSuppressedLocalId(localId) {
            if (!localId) return;
            agentQueueEchoSuppressedLocalIds.add(localId);
        },

        clearAgentQueueEchoSuppressedLocalId(localId) {
            if (!localId) return;
            agentQueueEchoSuppressedLocalIds.delete(localId);
        },

        deleteMaterializedLocalId(localId) {
            pendingQueueMaterializedLocalIds.delete(localId);
            pendingQueueMaterializedSteerLocalIds.delete(localId);
            deps.onKeepAliveStateMayHaveChanged();
        },

        clearPendingMaterializedState() {
            pendingQueueMaterializedLocalIds.clear();
            pendingQueueMaterializedSteerLocalIds.clear();
            agentQueueEchoSuppressedLocalIds.clear();
        },

        getPendingQueueMaterializedLocalIdsSize() {
            return pendingQueueMaterializedLocalIds.size;
        },
    };
}
