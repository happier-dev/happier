import * as React from 'react';

import { useManagedWorkspacePowerState } from '@/components/settings/machines/managed/useManagedWorkspaceStart';
import { useSessionMachineDisplayTarget } from '@/components/sessions/model/useSessionMachineTarget';
import { useSessionServerId } from '@/sync/domains/state/storage';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';

type PowerState = ReturnType<typeof useManagedWorkspacePowerState>;
const Context = React.createContext<Readonly<{ key: string; power: PowerState }> | null>(null);
const EMPTY_SCOPE = { serverId: '', machineId: '', rootPath: '' };

function powerScopeKey(scope: WorkspaceScopeBase) {
    return JSON.stringify([scope.serverId, scope.machineId, scope.workspace?.managedId,
        scope.workspace?.controller.installationId]);
}

export function useWorkspaceStartPresentation(scope?: WorkspaceScopeBase) {
    const current = React.useContext(Context);
    return current && (!scope || current.key === powerScopeKey(scope)) ? current.power : null;
}

/** Retains the manual Start attempt across the press and the pane it opens. */
export function ManagedWorkspaceStartScope({ scope, children }: React.PropsWithChildren<{ scope: WorkspaceScopeBase | null }>) {
    const inherited = React.useContext(Context);
    const key = scope ? powerScopeKey(scope) : null;
    const sharesAttempt = key !== null && inherited?.key === key;
    const power = useManagedWorkspacePowerState(sharesAttempt ? EMPTY_SCOPE : scope ?? EMPTY_SCOPE);
    const value = React.useMemo(() => key === null ? null : { key, power }, [key, power]);
    return <Context.Provider value={sharesAttempt ? inherited : value}>{children}</Context.Provider>;
}

export function useSessionWorkspaceStartScope(sessionId: string, serverId?: string | null): WorkspaceScopeBase | null {
    const inferredServerId = useSessionServerId(sessionId, !serverId);
    const resolvedServerId = serverId ?? inferredServerId;
    const target = useSessionMachineDisplayTarget(sessionId, resolvedServerId);
    const machineId = target?.machineId;
    const rootPath = target?.basePath;
    return React.useMemo(() => resolvedServerId && machineId !== undefined && rootPath !== undefined
        ? { serverId: resolvedServerId, machineId, rootPath } : null, [resolvedServerId, machineId, rootPath]);
}

export function SessionWorkspaceStartScope({ sessionId, serverId, children }: React.PropsWithChildren<{
    sessionId: string;
    serverId?: string | null;
}>) {
    const scope = useSessionWorkspaceStartScope(sessionId, serverId);
    return <ManagedWorkspaceStartScope scope={scope}>{children}</ManagedWorkspaceStartScope>;
}
