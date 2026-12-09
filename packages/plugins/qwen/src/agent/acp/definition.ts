import type { AgentAcpRuntimeOptions } from '@happier-dev/plugin-sdk/agents/runtime';

import { isRecord } from '@happier-dev/plugin-sdk';

import { QWEN_APPROVAL_MODE_BY_PERMISSION_INTENT } from './approvalMode.js';
import { QWEN_ACP_HISTORY } from './history.js';
import { QWEN_ACP_MANAGED_HOOKS } from './managedHooks.js';

// Qwen Code 0.29.7 SubAgentTracker and ToolCallEmitter publish this linkage in ACP _meta.
function readQwenUpdateMetadata(update: unknown): Record<string, unknown> | null {
  return isRecord(update) && isRecord(update._meta) ? update._meta : null;
}

export const QWEN_ACP_RUNTIME_DEFINITION = Object.freeze({
  managedHooks: QWEN_ACP_MANAGED_HOOKS,
  history: {
    ...QWEN_ACP_HISTORY,
    fork: {
      methods: ['qwen/control/session/branch'],
      resumeSource: true,
      fromMessage: false,
      buildParams: ({ sourceProviderSessionId }) => ({ sessionId: sourceProviderSessionId }),
      readProviderSessionId: (response) => isRecord(response) && typeof response.newSessionId === 'string'
        ? response.newSessionId
        : null,
    },
  },
  modelConfigOptionId: 'model',
  permissionModeMapping: QWEN_APPROVAL_MODE_BY_PERMISSION_INTENT,
  permissionModeArgv: {
    flag: '--approval-mode',
    map: QWEN_APPROVAL_MODE_BY_PERMISSION_INTENT,
  },
  mcp: { policy: 'pass_through' },
  sessionUpdates: {
    readMessageLaunchToolCallId(update) {
      const parentToolCallId = readQwenUpdateMetadata(update)?.parentToolCallId;
      return typeof parentToolCallId === 'string' ? parentToolCallId : null;
    },
    project(update) {
      if (!isRecord(update) || (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update')) return null;
      const metadata = readQwenUpdateMetadata(update);
      if (!metadata) return null;
      const { toolName, parentToolCallId } = metadata;
      if (typeof parentToolCallId === 'string') {
        return { toolMetadata: { nativeSubagent: { kind: 'childTool', launchToolCallId: parentToolCallId } } };
      }
      return toolName === 'agent' ? { toolMetadata: { nativeSubagent: { kind: 'launch' } } } : null;
    },
  },
  skills: { sessionDelivery: {
    kind: 'defaults_file_env', envKey: 'QWEN_CODE_SYSTEM_DEFAULTS_PATH',
    directoriesKeyPath: ['skills', 'directories'], disabledKeyPath: ['skills', 'disabled'],
  } },
} satisfies NonNullable<AgentAcpRuntimeOptions['definition']>);
