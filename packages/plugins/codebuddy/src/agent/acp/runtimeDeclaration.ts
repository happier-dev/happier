import type { AgentAcpRuntimeOptions } from '@happier-dev/plugin-sdk/agents/runtime';
import { CODEBUDDY_ACP_MANAGED_HOOK_FILES } from './managedHookFiles.js';
import { CODEBUDDY_ACP_COMMAND } from './preflight.js';

export const CODEBUDDY_ACP_RUNTIME_DECLARATION = {
  kind: 'acp',
  transport: {
    kind: 'stdio',
    executable: { kind: 'systemTool', id: CODEBUDDY_ACP_COMMAND.toolId },
    args: [...CODEBUDDY_ACP_COMMAND.args],
  },
  definition: {
    modelConfigOptionId: 'model',
    workspaceAskModeId: 'default',
    // CodeBuddy Code 2.162.0 native approval presets. `dontAsk` denies actions
    // that would require approval. A person's own `bypassPermissions` doesn't replace Default.
    permissionModeMapping: {
      default: null,
      'read-only': 'dontAsk',
      'safe-yolo': 'auto',
      yolo: 'bypassPermissions',
      plan: 'plan',
    },
    mcp: { policy: 'pass_through' },
    managedHookFiles: CODEBUDDY_ACP_MANAGED_HOOK_FILES,
    skills: { sessionDelivery: {
      kind: 'env_path_list', envKey: 'CODEBUDDY_PLUGIN_DIRS', separator: 'path_delimiter', value: 'plugin_root',
    } },
  },
} as const satisfies AgentAcpRuntimeOptions & { kind: 'acp' };
