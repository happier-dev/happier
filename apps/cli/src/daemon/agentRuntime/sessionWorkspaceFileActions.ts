import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';

export const SESSION_WORKSPACE_FILE_ACTIONS = new Set<ActionId>([
  'daemon.filesystem.readFile', 'daemon.filesystem.writeFile', 'daemon.filesystem.listFiles',
  'workspace.files.search', 'workspace.files.replace.preview', 'workspace.files.replace', 'workspace.files.exec',
]);

/** Expose only Action tools whose destination is bound to the Session's accepted workspace. */
export function readControllerWorkspaceActionToolNames(): readonly string[] {
  return [...SESSION_WORKSPACE_FILE_ACTIONS].flatMap(actionId => {
    const name = getActionSpec(actionId).bindings?.mcpToolName;
    return name ? [name] : [];
  });
}
