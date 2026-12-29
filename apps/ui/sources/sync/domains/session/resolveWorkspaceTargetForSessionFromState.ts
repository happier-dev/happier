import { requiresManagedSessionWorkspace } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import type { SessionServerLookupStateLike } from '@/sync/domains/session/listing/sessionListLookupState';
import {
    resolveSessionListLookupSessionServerScopeFromState,
    resolveSessionListPreferredServerIdFromState,
} from '@/sync/domains/session/listing/sessionListLookupState';
import { hasAuthoritativeSessionRouteData } from '@/sync/domains/session/hasAuthoritativeSessionRouteData';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import {
    isSessionMachineInventoryLoading,
    readSessionTargetOwnerMetadataFromState,
    resolveMachineControlTargetForSessionFromState,
    resolveMachineTargetForSessionFromState,
    type SessionMachineTargetIdentity,
    type SessionMachineTargetState,
} from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { normalizeWorkspaceRootPath, tryBuildWorkspaceCacheKey } from '@/sync/domains/workspaces/workspaceScope';

import type { StorageState } from '@/sync/store/types';

export type WorkspaceTargetForSession = WorkspaceScopeBase & Readonly<{
    workspaceCacheKey: string;
    agentRootPath?: string;
    requiresManagedTarget?: true;
}>;

export type WorkspaceTargetForSessionState = SessionMachineTargetState & SessionServerLookupStateLike;

type SessionWorkspaceTargetState =
    | Readonly<{ status: 'ready' } & WorkspaceTargetForSession>
    | Readonly<{ status: 'loading' | 'unavailable' }>;

export function resolveSessionWorkspaceTargetState(
    state: StorageState,
    session: SessionMachineTargetIdentity,
): SessionWorkspaceTargetState {
    const target = resolveWorkspaceTargetForSessionFromState(state, session);
    if (target) return { status: 'ready', ...target };

    const hasRouteData = typeof session === 'string'
        ? hasAuthoritativeSessionRouteData(state.sessions[session])
        : readSessionTargetOwnerMetadataFromState(state, session) != null;
    if (!hasRouteData) return { status: 'loading' };
    const serverId = typeof session === 'string' ? resolveSessionListPreferredServerIdFromState(state, session) : session.serverId;
    if (serverId && isSessionMachineInventoryLoading(state, serverId)) return { status: 'loading' };
    return { status: 'unavailable' };
}

export type ResolveWorkspaceTargetForSessionFromStateOptions = Readonly<{
    fallbackServerId?: string | null;
    includeOffline?: boolean;
}>;

export function resolveWorkspaceTargetForSessionFromState(
    state: WorkspaceTargetForSessionState,
    session: SessionMachineTargetIdentity,
    options?: ResolveWorkspaceTargetForSessionFromStateOptions,
): WorkspaceTargetForSession | null {
    const sessionId = typeof session === 'string' ? session : session.sessionId;
    const exactServerId = typeof session === 'string' ? null : session.serverId;
    const resolveMachineTarget = options?.includeOffline
        ? resolveMachineControlTargetForSessionFromState
        : resolveMachineTargetForSessionFromState;
    const machineTarget = resolveMachineTarget(state, session);
    if (!machineTarget) return null;

    const machineId = String(machineTarget.machineId ?? '').trim();
    const rootPath = normalizeWorkspaceRootPath(machineTarget.basePath) ?? String(machineTarget.basePath ?? '').trim();
    if (!machineId || !rootPath) return null;

    const requiresManagedTarget = requiresManagedSessionWorkspace(readSessionTargetOwnerMetadataFromState(state, session));
    const fallbackServerId = String(exactServerId ?? options?.fallbackServerId ?? getActiveServerSnapshot().serverId ?? '').trim();
    if (exactServerId) {
        const workspaceCacheKey = tryBuildWorkspaceCacheKey({
            serverId: exactServerId,
            machineId,
            rootPath,
        });
        if (!workspaceCacheKey) return null;
        return {
            workspaceCacheKey,
            machineId,
            rootPath,
            serverId: exactServerId,
            ...(requiresManagedTarget ? { requiresManagedTarget: true } : {}),
            ...(machineTarget.agentBasePath ? { agentRootPath: machineTarget.agentBasePath } : {}),
        };
    }
    const cachedScope = resolveSessionListLookupSessionServerScopeFromState(state, sessionId);
    if (!cachedScope?.serverId && !fallbackServerId) {
        return null;
    }

    const serverId = resolveSessionListPreferredServerIdFromState(
        state,
        sessionId,
        fallbackServerId,
    );
    if (!serverId) return null;

    const workspaceCacheKey =
        tryBuildWorkspaceCacheKey({ serverId: String(serverId ?? ''), machineId, rootPath });
    if (!workspaceCacheKey) return null;

    return {
        workspaceCacheKey,
        machineId,
        rootPath,
        serverId,
        ...(requiresManagedTarget ? { requiresManagedTarget: true } : {}),
        ...(machineTarget.agentBasePath ? { agentRootPath: machineTarget.agentBasePath } : {}),
    };
}
