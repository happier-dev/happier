import { resolveWorkspaceSyncHandoffRoute, type WorkspaceSyncChildMachineFacts } from '@happier-dev/protocol/workspaces/workspaceSyncTopology';
import type { HandoffWorkspaceActionV1, WorkspaceRefV1, WorkspaceSyncRelationshipV1 } from '@happier-dev/protocol';

import { validateWorkspaceSyncRelationship } from '@/workspaces/sync/workspaceSyncSettings';

export type SessionHandoffWorkspaceContext = Readonly<{
  sourceWorkspaceRefId: string;
  targetWorkspaceRefId: string;
  sourceRootPath: string;
  sessionRelativeCwd: string;
  targetRootPath: string;
  controllerMachineId: string;
  contentSelection?: 'git_worktree' | 'all_files';
  relationshipIds: readonly string[];
  contentSelections: readonly ('git_worktree' | 'all_files')[];
}>;

/**
 * Resolves an existing relationship's handoff endpoints. `copy_once` and
 * `create_relationship` materialize their `WorkspaceRef` values inside the
 * daemon relationship owner instead, so no caller-supplied endpoint identity is
 * representable here.
 */
export type ResolveSessionHandoffWorkspaceContextInput = Readonly<{
  serverId: string;
  action: Extract<HandoffWorkspaceActionV1, Readonly<{ kind: 'relationship' | 'linked_workspace' }>>;
  workspaceRefs: readonly WorkspaceRefV1[];
  relationships: readonly WorkspaceSyncRelationshipV1[];
  childMachines?: readonly WorkspaceSyncChildMachineFacts[];
  sourceMachineId: string;
  sourceSessionPath: string;
  targetMachineId: string;
  targetRootPath?: string;
  returnControllerMachineId?: string;
}>;

const contextErrorMessages = {
  workspace_ref_not_ready: 'Workspace sync machine identity is unavailable',
  workspace_root_unsafe: 'Workspace sync root is unsafe',
  workspace_sync_child_unavailable: 'Child workspace Sync endpoint is unavailable',
  relationship_source_mismatch: 'Source workspace is not uniquely identified',
  relationship_target_mismatch: 'Target workspace is not uniquely reachable through the selected links',
};

export function resolveSessionHandoffWorkspaceContext(
  input: ResolveSessionHandoffWorkspaceContextInput,
): SessionHandoffWorkspaceContext {
  const resolved = resolveWorkspaceSyncHandoffRoute({
    ...input,
    relationshipId: input.action.kind === 'relationship' ? input.action.relationshipId : undefined,
    relationships: input.relationships.map(validateWorkspaceSyncRelationship).filter(relationship =>
      !input.returnControllerMachineId || relationship.mode === 'keep_both_in_sync'
        && relationship.controllerMachineId === input.returnControllerMachineId),
  });
  if (resolved.ok && input.returnControllerMachineId
    && (resolved.route.relationships.length !== 1 || resolved.controllerMachineId !== input.returnControllerMachineId)) {
    throw Object.assign(new Error(contextErrorMessages.relationship_target_mismatch), { code: 'relationship_target_mismatch' });
  }
  if (!resolved.ok) {
    throw Object.assign(new Error(contextErrorMessages[resolved.code]), { code: resolved.code });
  }
  const { source, target, route, sessionRelativeCwd, targetRootPath, controllerMachineId } = resolved;
  return {
    sourceWorkspaceRefId: source.id,
    targetWorkspaceRefId: target.id,
    sourceRootPath: source.rootPath,
    sessionRelativeCwd,
    targetRootPath,
    controllerMachineId,
    ...(route.relationships[0] ? { contentSelection: route.relationships[0].contentPolicy.selection } : {}),
    relationshipIds: route.relationships.map(({ relationshipId }) => relationshipId),
    contentSelections: route.relationships.map(({ contentPolicy }) => contentPolicy.selection),
  };
}
