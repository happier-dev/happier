import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { normalizeWorkspaceRootPath, normalizeWorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';

export function resolveNewSessionReviewCommentsScope(params: Readonly<{
    targetServerId?: string | null;
    selectedMachineId?: string | null;
    selectedMachineHomeDir?: string | null;
    selectedPath?: string | null;
}>): WorkspaceScopeBase | null {
    const rootPath = normalizeWorkspaceRootPath(params.selectedPath, params.selectedMachineHomeDir?.trim());
    if (!rootPath) return null;

    return normalizeWorkspaceScopeBase({
        serverId: params.targetServerId ?? '',
        machineId: params.selectedMachineId ?? undefined,
        rootPath,
    });
}
