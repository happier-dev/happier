import type { AgentAcpRuntimeOptions } from '@happier-dev/plugin-sdk/agents/runtime';

import { isRecord } from '@happier-dev/plugin-sdk';

import { QWEN_APPROVAL_MODE_BY_PERMISSION_INTENT } from './approvalMode.js';

export const QWEN_ACP_RUNTIME_DEFINITION = Object.freeze({
  modelConfigOptionId: 'model',
  permissionModeMapping: QWEN_APPROVAL_MODE_BY_PERMISSION_INTENT,
  permissionModeArgv: {
    flag: '--approval-mode',
    map: QWEN_APPROVAL_MODE_BY_PERMISSION_INTENT,
  },
  mcp: { policy: 'pass_through' },
  sessionUpdates: {
    project(update) {
      // Qwen Code 0.29.7 ToolCallEmitter includes this native lineage in ACP _meta.
      if (!isRecord(update) || (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update')
        || !isRecord(update._meta)) return null;
      const { toolName, parentToolCallId } = update._meta;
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
