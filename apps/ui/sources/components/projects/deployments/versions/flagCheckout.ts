import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import { readCurrentProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { isWorkspaceScopeReachableFromState } from '@/sync/domains/workspaces/workspaceReachability';
import { selectSourceCheckoutWorkspaceRefs } from '@/sync/domains/workspaces/workspaceRefs';
import { workspaceScopeFromProject } from '@/sync/domains/workspaces/workspaceScope';

export function listReachableFlagCheckouts(lifetime: ServerAccountScopeLifetime, projectSourceId: string) {
    if (!lifetime.isCurrent()) return [];
    const state = readRegisteredStorageState();
    if (!state) return [];
    const rows = readCurrentProjectAccountRows(state);
    if (!rows || !areServerAccountScopesEqual(rows.scope, lifetime.scope)) return [];

    const { serverId } = lifetime.scope;
    const activeServerId = getActiveServerSnapshot().serverId ?? '';
    return selectSourceCheckoutWorkspaceRefs(rows.workspaceRefs, projectSourceId, serverId)
        .map(checkout => ({ checkout, scope: { ...workspaceScopeFromProject(checkout, checkout.rootPath), serverId } }))
        .filter(candidate => isWorkspaceScopeReachableFromState(state, candidate.scope, activeServerId, lifetime.scope))
        .sort((a, b) => (b.checkout.lastOpenedAtMs ?? 0) - (a.checkout.lastOpenedAtMs ?? 0));
}
