import { sessionRuntimeScheduledWakesEqual } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';
import type { Session } from '../../domains/state/storageTypes';
import { readSessionManagerSessionIdV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { readSessionMetadataLayoutVersion } from '@/sync/engine/sessions/parsePlainSessionPayload';
import { SESSION_OWNER_METADATA_PROJECTION } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { SESSION_LIST_DOCUMENT_ADMISSION, areSessionListDocumentAdmissionsEqual } from '@/sync/domains/session/sessionDocumentAdmission';

function arePlainObjectValuesEqual(
    previous: Record<string, unknown>,
    next: Record<string, unknown>,
): boolean {
    const previousKeys = Object.keys(previous);
    const nextKeys = Object.keys(next);
    if (previousKeys.length !== nextKeys.length) return false;

    for (const key of previousKeys) {
        if (!(key in next)) return false;
        if (!areSessionValueEqual(previous[key], next[key])) return false;
    }

    return true;
}

/**
 * Deep value equality over session-shaped plain data (objects/arrays/
 * primitives). Exported so store writers can guard value-identical writes
 * (e.g. `latestUsage`/`todos` copies from the mutable reducer state) without
 * duplicating the compare.
 */
export function areSessionValuesDeepEqual(previous: unknown, next: unknown): boolean {
    return areSessionValueEqual(previous, next);
}

function areSessionValueEqual(previous: unknown, next: unknown): boolean {
    if (previous === next) return true;
    if (previous == null || next == null) return previous === next;

    if (Array.isArray(previous) || Array.isArray(next)) {
        if (!Array.isArray(previous) || !Array.isArray(next)) return false;
        if (previous.length !== next.length) return false;
        for (let index = 0; index < previous.length; index += 1) {
            if (!areSessionValueEqual(previous[index], next[index])) return false;
        }
        return true;
    }

    if (typeof previous === 'object' || typeof next === 'object') {
        if (typeof previous !== 'object' || typeof next !== 'object') return false;
        const previousPrototype = Object.getPrototypeOf(previous);
        const nextPrototype = Object.getPrototypeOf(next);
        if ((previousPrototype !== Object.prototype && previousPrototype !== null)
            || (nextPrototype !== Object.prototype && nextPrototype !== null)) return false;
        return arePlainObjectValuesEqual(
            previous as Record<string, unknown>,
            next as Record<string, unknown>,
        );
    }

    return false;
}

export function areStoredSessionsEqual(
    previous: Session | undefined,
    next: Session,
): boolean {
    if (!previous) return false;
    if (!areSessionListDocumentAdmissionsEqual(previous[SESSION_LIST_DOCUMENT_ADMISSION], next[SESSION_LIST_DOCUMENT_ADMISSION])) return false;
    if (previous[SESSION_LIST_DOCUMENT_ADMISSION]?.openedMetadataVersion !== next[SESSION_LIST_DOCUMENT_ADMISSION]?.openedMetadataVersion) return false;
    if (previous[SESSION_LIST_DOCUMENT_ADMISSION]?.openedAgentStateVersion !== next[SESSION_LIST_DOCUMENT_ADMISSION]?.openedAgentStateVersion) return false;
    if (previous[SESSION_LIST_DOCUMENT_ADMISSION]?.observedMetadataVersion !== next[SESSION_LIST_DOCUMENT_ADMISSION]?.observedMetadataVersion) return false;
    if (previous[SESSION_LIST_DOCUMENT_ADMISSION]?.observedMetadataLayoutVersion !== next[SESSION_LIST_DOCUMENT_ADMISSION]?.observedMetadataLayoutVersion) return false;
    if (previous[SESSION_LIST_DOCUMENT_ADMISSION]?.observedAgentStateVersion !== next[SESSION_LIST_DOCUMENT_ADMISSION]?.observedAgentStateVersion) return false;
    if ((previous[SESSION_OWNER_METADATA_PROJECTION] ?? null) !== (next[SESSION_OWNER_METADATA_PROJECTION] ?? null)) return false;

    return previous.id === next.id
        && (previous.serverId ?? null) === (next.serverId ?? null)
        && previous.seq === next.seq
        && (previous.encryptionMode ?? null) === (next.encryptionMode ?? null)
        && (previous.encryptedContentAvailability ?? null) === (next.encryptedContentAvailability ?? null)
        && previous.createdAt === next.createdAt
        && previous.updatedAt === next.updatedAt
        && (previous.meaningfulActivityAt ?? null) === (next.meaningfulActivityAt ?? null)
        && previous.active === next.active
        && previous.activeAt === next.activeAt
        && (previous.archivedAt ?? null) === (next.archivedAt ?? null)
        && previous.currentStorageState === next.currentStorageState
        && previous.cloudCopyLeftAt === next.cloudCopyLeftAt
        // Compared without a null coalesce: an unsupported projection and an
        // explicit "nobody is responsible" are different states.
        && previous.responsibleAccountId === next.responsibleAccountId
        && areSessionValueEqual(previous.responsibleAccount ?? null, next.responsibleAccount ?? null)
        && (previous.pendingVersion ?? null) === (next.pendingVersion ?? null)
        && (previous.pendingCount ?? null) === (next.pendingCount ?? null)
        && areSessionValueEqual(previous.pendingActivationAuthorization ?? null, next.pendingActivationAuthorization ?? null)
        && areSessionValueEqual(previous.pendingActivationFailureDetails ?? null, next.pendingActivationFailureDetails ?? null)
        && (previous.pendingBlockedCount ?? null) === (next.pendingBlockedCount ?? null)
        && previous.pendingDeliveringInputAt === next.pendingDeliveringInputAt
        && previous.pendingFromOthersCount === next.pendingFromOthersCount
        && (previous.lastViewedSessionSeq ?? null) === (next.lastViewedSessionSeq ?? null)
        && (previous.unreadSince ?? null) === (next.unreadSince ?? null)
        && areSessionValueEqual(previous.viewer, next.viewer)
        && (previous.pendingPermissionRequestCount ?? null) === (next.pendingPermissionRequestCount ?? null)
        && (previous.pendingUserActionRequestCount ?? null) === (next.pendingUserActionRequestCount ?? null)
        && readSessionManagerSessionIdV1(previous) === readSessionManagerSessionIdV1(next)
        && previous.origin?.kind === next.origin?.kind
        && previous.origin?.runId === next.origin?.runId
        && previous.workDepth === next.workDepth
        && previous.ownerAccountId === next.ownerAccountId
        && previous.receivedRuleCount === next.receivedRuleCount
        && areSessionValueEqual(previous.managedSessions ?? null, next.managedSessions ?? null)
        && (previous.latestTurnStatus ?? null) === (next.latestTurnStatus ?? null)
        && (previous.latestTurnStatusObservedAt ?? null) === (next.latestTurnStatusObservedAt ?? null)
        && (previous.runtimeActivityState ?? null) === (next.runtimeActivityState ?? null)
        && (previous.runtimeActivityActiveCount ?? null) === (next.runtimeActivityActiveCount ?? null)
        && sessionRuntimeScheduledWakesEqual(previous.runtimeActivityScheduledWake, next.runtimeActivityScheduledWake)
        && (previous.runtimeActivityObservedAt ?? null) === (next.runtimeActivityObservedAt ?? null)
        && (previous.runtimeActivityRevision ?? null) === (next.runtimeActivityRevision ?? null)
        && areSessionValueEqual(previous.rollbackEligibleTurnStarts ?? null, next.rollbackEligibleTurnStarts ?? null)
        && areSessionValueEqual(previous.sessionTurns ?? null, next.sessionTurns ?? null)
        && (previous.latestReadyEventSeq ?? null) === (next.latestReadyEventSeq ?? null)
        && (previous.latestReadyEventAt ?? null) === (next.latestReadyEventAt ?? null)
        && areSessionValueEqual(previous.lastRuntimeIssue ?? null, next.lastRuntimeIssue ?? null)
        && readSessionMetadataLayoutVersion(previous.metadataLayoutVersion)
            === readSessionMetadataLayoutVersion(next.metadataLayoutVersion)
        && previous.metadataVersion === next.metadataVersion
        && (previous.lockedDisplayTitle ?? null) === (next.lockedDisplayTitle ?? null)
        && previous.agentStateVersion === next.agentStateVersion
        && previous.thinking === next.thinking
        && previous.thinkingAt === next.thinkingAt
        && previous.presence === next.presence
        && (previous.optimisticThinkingAt ?? null) === (next.optimisticThinkingAt ?? null)
        && (previous.optimisticThinkingLocalId ?? null) === (next.optimisticThinkingLocalId ?? null)
        && (previous.resumingAt ?? null) === (next.resumingAt ?? null)
        && (previous.lastTurnCompletedAt ?? null) === (next.lastTurnCompletedAt ?? null)
        && (previous.draft ?? null) === (next.draft ?? null)
        && (previous.permissionMode ?? null) === (next.permissionMode ?? null)
        && (previous.permissionModeUpdatedAt ?? null) === (next.permissionModeUpdatedAt ?? null)
        && (previous.modelMode ?? null) === (next.modelMode ?? null)
        && (previous.modelModeUpdatedAt ?? null) === (next.modelModeUpdatedAt ?? null)
        && (previous.owner ?? null) === (next.owner ?? null)
        && (previous.accessLevel ?? null) === (next.accessLevel ?? null)
        && (previous.canApprovePermissions ?? null) === (next.canApprovePermissions ?? null)
        && areSessionValueEqual(previous.access ?? null, next.access ?? null)
        && areSessionValueEqual(previous.metadata, next.metadata)
        && areSessionValueEqual(previous.ownerMetadataView ?? null, next.ownerMetadataView ?? null)
        && areSessionValueEqual(previous.agentState, next.agentState)
        && areSessionValueEqual(previous.latestUsage ?? null, next.latestUsage ?? null);
}
