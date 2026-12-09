import { isRecord } from '@happier-dev/plugin-sdk';
import type { AgentAcpRuntimeOptions } from '@happier-dev/plugin-sdk/agents/runtime';

import { KILO_ACP_STDERR_RULES, KILO_ACP_TIMEOUTS, KILO_ACP_TOOL_NAME_INFERENCE } from './transport.js';

export const KILO_ACP_RUNTIME_DEFINITION = Object.freeze({
  modelConfigOptionId: 'model',
  timeouts: KILO_ACP_TIMEOUTS,
  toolNameInference: KILO_ACP_TOOL_NAME_INFERENCE,
  stderrRules: KILO_ACP_STDERR_RULES,
  sessionUpdates: {
    project(update) {
      if (!isRecord(update) || (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update')
        || update.kind !== 'think' || !isRecord(update.rawInput) || typeof update.rawInput.subagent_type !== 'string') return null;
      // Kilo's ACP task mapper uses `think` and keeps the native task arguments in rawInput.
      return { toolMetadata: { nativeSubagent: { kind: 'launch' } } };
    },
  },
  mcp: { policy: 'pass_through' },
} satisfies NonNullable<AgentAcpRuntimeOptions['definition']>);
