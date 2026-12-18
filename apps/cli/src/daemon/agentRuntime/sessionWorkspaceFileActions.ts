import { supportsAgentControllerWorkspace } from '@happier-dev/protocol/plugins/contributions/agentSessionCapabilities';

import { readAgentSessionCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/composition/executableTypes';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { FILESYSTEM_ACTION_SPECS } from '@happier-dev/protocol/actions/specs/filesystem';
import { WORKSPACE_FILE_ACTION_SPECS } from '@happier-dev/protocol/actions/specs/workspaceFiles';

export const SESSION_WORKSPACE_FILE_ACTIONS = new Set<ActionId>([
  'daemon.filesystem.readFile', 'daemon.filesystem.writeFile', 'daemon.filesystem.listFiles',
  'workspace.files.search', 'workspace.files.replace.preview', 'workspace.files.replace', 'workspace.files.exec',
]);

/** Expose only Action tools whose destination is bound to the Session's accepted workspace. */
export function readControllerWorkspaceActionToolNames(): readonly string[] {
  const toolNameById = new Map<string, string>();
  for (const spec of [...FILESYSTEM_ACTION_SPECS, ...WORKSPACE_FILE_ACTION_SPECS]) {
    if ('bindings' in spec && spec.bindings && 'mcpToolName' in spec.bindings && typeof spec.bindings.mcpToolName === 'string') {
      toolNameById.set(spec.id, spec.bindings.mcpToolName);
    }
  }
  return [...SESSION_WORKSPACE_FILE_ACTIONS].flatMap(actionId => {
    const name = toolNameById.get(actionId);
    return name ? [name] : [];
  });
}

/** Use the Agent definition and the executable catalog held by this operation. */
export async function resolveControllerWorkspaceToolPolicy(
  registry: ResolvedExecutablePluginRuntimeRegistry,
  agentId: string | null | undefined,
) {
  if (!agentId || !supportsAgentControllerWorkspace(readAgentSessionCapabilities(
    registry.contributes.agentDefinitionsById.get(agentId)?.richDefinition?.definition,
  ))) return undefined;

  const agent = await registry.acquireAgentCatalogEntry?.(agentId);
  return agent?.resolveControllerWorkspaceToolPolicy?.(readControllerWorkspaceActionToolNames());
}
