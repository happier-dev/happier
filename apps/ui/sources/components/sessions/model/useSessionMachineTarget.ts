import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { shallow } from 'zustand/shallow';

import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import {
    areServerProfileIdentifiersEquivalent,
    captureServerProfileScopeResolver,
} from '@/sync/domains/server/serverProfiles';
import { resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import {
    resolveMachineControlTargetForSessionFromState,
    resolveMachineControlTargetStateForSessionFromState,
    resolveMachineTargetForSessionFromState,
    resolveMachineTerminalTargetForSessionFromState,
    resolveDisplayIdentityForSessionFromState,
    readSessionMachineTargetActivityInputs,
    type SessionMachineControlTarget,
    type SessionMachineTargetState,
    type SessionMachineTargetIdentity,
    type SessionDisplayIdentity,
    type SessionTargetMetadataLike,
} from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { resolveSessionWorkspaceTargetState } from '@/sync/domains/session/resolveWorkspaceTargetForSessionFromState';
import { getStorage, useStorage } from '@/sync/domains/state/storage';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import type { StorageState } from '@/sync/store/types';
import { useSessionSelector } from '@/sync/store/hooks';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { isSessionAccessRecipient } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { isSessionMachineNotSharedWithViewer, readSharedSessionMachineId, resolveSessionMessageMachineId, resolveSessionPluginMachineIdFromState } from '@/sync/ops/sessionMachineTarget';
import { useMachinePresenceSnapshot } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';

const EMPTY_KEYS: readonly string[] = Object.freeze([]);
const EMPTY_MACHINES: readonly Machine[] = Object.freeze([]);
const EMPTY_TARGET_SCOPE: StorageSubscriptionScope = Object.freeze({
    sessions: EMPTY_KEYS,
    sessionListRowsByServerId: EMPTY_KEYS,
    sessionListIndexByServerId: EMPTY_KEYS,
    machineListByServerId: EMPTY_KEYS,
    machineListStatusByServerId: EMPTY_KEYS,
    machines: EMPTY_KEYS,
});

function extractTargetSessionId(target: SessionMachineTargetIdentity | null): string {
    if (target === null) return '';
    return normalizeSessionId(typeof target === 'string' ? target : target.sessionId);
}

function extractTargetServerId(target: SessionMachineTargetIdentity | null): string {
    if (target === null || typeof target === 'string') return '';
    return target.serverId?.trim() ?? '';
}

function isTargetIdentityEnabled(
    target: SessionMachineTargetIdentity | null,
    sessionId: string,
    serverId: string,
): boolean {
    if (target === null || !sessionId) return false;
    if (typeof target === 'string') return true;
    if (!serverId) return false;
    if ('accountId' in target && !target.accountId.trim()) return false;
    return true;
}

function useSessionMachineTargetStorageScope(
    sessionId: string,
    serverId: string | null | undefined,
    enabled = true,
): StorageSubscriptionScope {
    const normalizedServerId = serverId?.trim() ?? '';
    const hasHomeScope = enabled && Boolean(sessionId) && Boolean(normalizedServerId);
    const profilesGeneration = useServerProfilesGeneration(hasHomeScope);
    const activeServerId = useActiveServerSnapshot(hasHomeScope).serverId;
    return React.useMemo<StorageSubscriptionScope>(() => {
        if (!enabled || !sessionId) return EMPTY_TARGET_SCOPE;
        if (!normalizedServerId) {
            return { sessions: [sessionId] as const };
        }
        const resolveScopeId = captureServerProfileScopeResolver();
        const homeKeys = resolveSessionListHomeSubscriptionKeys(normalizedServerId, resolveScopeId);
        const targetsActiveServer = Boolean(
            activeServerId && areServerProfileIdentifiersEquivalent(normalizedServerId, activeServerId, resolveScopeId),
        );
        return {
            sessions: [sessionId] as const,
            sessionListRowsByServerId: homeKeys,
            sessionListIndexByServerId: homeKeys,
            machineListByServerId: homeKeys,
            machineListStatusByServerId: homeKeys,
            ...(targetsActiveServer ? {} : { machines: EMPTY_KEYS }),
        };
    }, [activeServerId, enabled, normalizedServerId, profilesGeneration, sessionId]);
}

/**
 * Session edits use the store; presence observes only the target owner's candidate rows.
 * The reader subscribes to the candidate machine ids, not their records: a daemon heartbeat
 * (state, version, timestamps) re-renders it only through the presence owner, when the target changes.
 */
function useSessionTargetSnapshot<T>(
    target: SessionMachineTargetIdentity | null,
    read: (state: StorageState) => T,
): T {
    const store = getStorage();
    const targetSessionId = extractTargetSessionId(target);
    const targetServerId = extractTargetServerId(target);
    const targetEnabled = isTargetIdentityEnabled(target, targetSessionId, targetServerId);
    const sessionScope = useSessionMachineTargetStorageScope(targetSessionId, targetServerId, targetEnabled);
    const rooted = useStorage(useShallow(read), sessionScope);
    const machineIds = useStorage(useShallow((state) => !targetEnabled ? EMPTY_KEYS
        : readSessionMachineTargetActivityInputs(state, target!).map(machine => machine.id)), sessionScope);
    // The presence owner reads the current records when its inputs move.
    const readMachines = React.useCallback(() => !targetEnabled ? EMPTY_MACHINES
        : readSessionMachineTargetActivityInputs(store.getState(), target!), [store, target, targetEnabled]);
    // The existing presence owner does not subscribe to Session metadata. A changed
    // rooted result renews its read closure after the Session store publishes it.
    const readSnapshot = React.useCallback(() => read(store.getState()), [read, rooted, store]);
    const targets = React.useMemo(() => [{ serverId: targetServerId || undefined,
        machineIds }], [machineIds, targetServerId]);
    return useMachinePresenceSnapshot(readMachines, readSnapshot, targets, shallow);
}

/** Stable attribution while a machine is offline; this is not permission to issue an RPC. */
export function useSessionMachineDisplayIdentity(sessionId: string, serverId?: string | null, metadata?: SessionTargetMetadataLike): SessionDisplayIdentity {
    const resolvedSessionId = normalizeSessionId(sessionId);
    const sessionScope = useSessionMachineTargetStorageScope(resolvedSessionId, serverId);
    return useStorage(useShallow((state) => resolveDisplayIdentityForSessionFromState({
        state: state as SessionMachineTargetState, sessionId: resolvedSessionId, serverId, metadata,
        preferProvidedMetadata: metadata !== undefined,
    })), sessionScope);
}

/** The canonical Session Machine binding and workspace path, retained while presence is offline. */
export function useSessionMachineDisplayTarget(sessionId: string, serverId?: string | null): { machineId: string; basePath: string } | null {
    const resolvedSessionId = normalizeSessionId(sessionId);
    const sessionScope = useSessionMachineTargetStorageScope(resolvedSessionId, serverId);
    return useStorage(useShallow((state) => resolveMachineTerminalTargetForSessionFromState({
        state: state as SessionMachineTargetState, sessionId: resolvedSessionId, serverId,
    })), sessionScope);
}

/** Plugin projection needs only the Session's Machine, even when Home withholds the folder. */
export function useSessionPluginMachineId(sessionId: string, serverId: string | null): string | null {
    const resolvedSessionId = normalizeSessionId(sessionId);
    const sessionScope = useSessionMachineTargetStorageScope(resolvedSessionId, serverId);
    return useStorage(state => resolveSessionPluginMachineIdFromState(state, { sessionId: resolvedSessionId, serverId }), sessionScope);
}

export function useSessionMachineTarget(target: SessionMachineTargetIdentity | null, serverId?: string | null): { machineId: string; basePath: string } | null {
    const targetSessionId = target === null ? null : normalizeSessionId(typeof target === 'string' ? target : target.sessionId);
    const targetServerId = (typeof target === 'object' ? target?.serverId : serverId)?.trim();
    const exactTarget = typeof target === 'object' && target !== null;
    const accountId = typeof target === 'object' && target !== null && 'accountId' in target ? target.accountId : undefined;
    const resolvedTarget = React.useMemo(() => targetSessionId === null ? null
        : exactTarget || targetServerId ? { serverId: targetServerId ?? '', sessionId: targetSessionId, ...(accountId !== undefined ? { accountId } : {}) }
            : targetSessionId, [accountId, exactTarget, targetServerId, targetSessionId]);

    const read = React.useCallback((state: SessionMachineTargetState) =>
            resolvedTarget === null ? null : resolveMachineTargetForSessionFromState(
                state,
                resolvedTarget,
            ), [resolvedTarget]);
    return useSessionTargetSnapshot(resolvedTarget, read);
}

/** A Session's computer for presentation, including Home's binding for a recipient without folder access. */
export function useSessionMachinePresenceId(sessionId: string, serverId: string | null): string | null {
    const shared = useSessionSelector(sessionId, serverId, readSharedSessionMachineId);
    const reachable = useSessionMachineTarget(sessionId, serverId)?.machineId;
    const display = useSessionMachineDisplayIdentity(sessionId, serverId).machineId;
    return shared ?? reachable ?? (display || null);
}

export function useSessionWorkspacePreviewTarget(sessionId: string | null, serverId?: string | null) {
    const normalizedSessionId = normalizeSessionId(sessionId);
    const target = React.useMemo(() => normalizeSessionAddress(serverId, normalizedSessionId) ?? normalizedSessionId,
        [serverId, normalizedSessionId]);
    const read = React.useCallback((state: StorageState) =>
        target ? resolveSessionWorkspaceTargetState(state, target) : null, [target]);
    return useSessionTargetSnapshot(target || null, read);
}

export function useSessionMachineControlTarget(sessionId: string, serverId?: string | null): SessionMachineControlTarget | null {
    const resolvedSessionId = normalizeSessionId(sessionId);
    const target = React.useMemo(() => serverId?.trim() ? { serverId: serverId.trim(), sessionId: resolvedSessionId } : resolvedSessionId,
        [resolvedSessionId, serverId]);
    const read = React.useCallback((state: SessionMachineTargetState) =>
            resolveMachineControlTargetForSessionFromState(
                state, target,
            ), [target]);
    return useSessionTargetSnapshot(target, read);
}

/** Known before anything is sent: the same answer the message send gives. Unknown until Home was asked which Machine it is. */
export function useSessionMachineNotShared(sessionId: string | null, serverId?: string | null): boolean {
    const target = useSessionMachineControlTargetState(sessionId ?? '', serverId);
    return useSessionSelector(sessionId ?? '', serverId, session => session !== null
        && session.computerMachineBinding === null
        && isSessionMachineNotSharedWithViewer(session, resolveSessionMessageMachineId(session, target.status === 'ready' ? target : null)));
}

/** A guest of the Session who is not told its folder, even where its Machine is shared with them: nothing in it can open. */
export function useSessionWorkspaceNotShared(sessionId: string, serverId?: string | null): boolean {
    const { status } = useSessionMachineControlTargetState(sessionId, serverId);
    return useSessionSelector(sessionId, serverId, session => session !== null && status !== 'ready'
        && isSessionAccessRecipient(session.access, session.accessLevel));
}

export function useSessionMachineControlTargetState(sessionId: string, serverId?: string | null) {
    const resolvedSessionId = normalizeSessionId(sessionId);
    const target = React.useMemo(() => serverId?.trim() ? { serverId: serverId.trim(), sessionId: resolvedSessionId } : resolvedSessionId,
        [resolvedSessionId, serverId]);
    const read = React.useCallback((state: SessionMachineTargetState) => resolveMachineControlTargetStateForSessionFromState(state, target), [target]);
    return useSessionTargetSnapshot(target, read);
}
