import { resolveWorkspaceRefV1, type WorkspaceRefResolutionContextV1 } from "@happier-dev/protocol/workspaces/workspaceRefResolutionV1";
import type { WorkspaceRefV1 } from "@happier-dev/protocol/workspaces/workspaceRefV1";

export { materializeWorkspaceRefForMachineRoot, materializeWorkspaceRefForManagedRoot } from "@happier-dev/protocol/workspaces/workspaceRefMaterializationV1";

/** Resolve an Account Project workspace identity only when the qualified address is unique. */
export function resolveWorkspaceRefById(
    workspaceRefs: readonly WorkspaceRefV1[],
    workspaceRefId: string,
    serverId?: string,
    context: WorkspaceRefResolutionContextV1 = {},
): WorkspaceRefV1 | null {
    const result = resolveWorkspaceRefV1(workspaceRefs, { id: workspaceRefId, ...(serverId !== undefined ? { serverId } : {}) }, context);
    return result.kind === 'resolved' ? result.ref : null;
}

export function resolveWorkspaceRefForMachineRoot(
    workspaceRefs: readonly WorkspaceRefV1[],
    scope: Readonly<{ serverId?: string; machineId: string; rootPath: string }>,
    context: WorkspaceRefResolutionContextV1 = {},
): WorkspaceRefV1 | null {
    const result = resolveWorkspaceRefV1(workspaceRefs, { ...scope, serverId: scope.serverId ?? '' }, context);
    return result.kind === 'resolved' ? result.ref : null;
}
