import { isRecord } from '@happier-dev/plugin-sdk';
import { buildAgentProviderAuthDiagnostic, readNonBlankOpaqueIdentifier, type AgentAcpRuntimeOptions, type AgentAcpTerminalEvidence } from '@happier-dev/plugin-sdk/agents/runtime';

import { KILO_ACP_STDERR_RULES, KILO_ACP_TIMEOUTS, KILO_ACP_TOOL_NAME_INFERENCE } from './transport.js';

export const KILO_ACP_RUNTIME_DEFINITION = Object.freeze({
  modelConfigOptionId: 'model',
  timeouts: KILO_ACP_TIMEOUTS,
  toolNameInference: KILO_ACP_TOOL_NAME_INFERENCE,
  stderrRules: KILO_ACP_STDERR_RULES,
  sessionUpdates: {
    readCompletedChildReplay(result) {
      if (!isRecord(result)) return null;
      const output = typeof result.output === 'string' ? result.output : '';
      // Older Kilo versions appended the child ID to the task result; current versions return metadata.
      const suffix = /(?:^|\r?\n)<task_metadata>\s*session_id:[ \t]*([^\s<]+)\s*<\/task_metadata>\s*$/i;
      const legacy = suffix.exec(output);
      const metadata = isRecord(result.metadata) ? result.metadata : null;
      const providerSessionId = readNonBlankOpaqueIdentifier(metadata?.sessionId) ?? readNonBlankOpaqueIdentifier(legacy?.[1]);
      if (!providerSessionId) return null;
      const text = typeof result.content === 'string' ? result.content : output;
      return { providerSessionId, text: text.replace(suffix, '').trim() };
    },
    project(update) {
      if (!isRecord(update) || (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update')
        || update.kind !== 'think' || !isRecord(update.rawInput) || typeof update.rawInput.subagent_type !== 'string') return null;
      // Kilo's ACP task mapper uses `think` and keeps the native task arguments in rawInput.
      return { toolMetadata: { nativeSubagent: { kind: 'launch' } } };
    },
    projectTerminalEvidence(evidence: AgentAcpTerminalEvidence) {
      // Kilo 7.11 reports a model that needs a Kilo sign-in as an internal error with only this sentence.
      const refusal = evidence.kind === 'request_error'
        ? /\bYou need to sign in to use this model\b\.?/u.exec(evidence.message)?.[0] : undefined;
      return refusal ? buildAgentProviderAuthDiagnostic(refusal) : null;
    },
  },
  mcp: { policy: 'pass_through' },
} satisfies NonNullable<AgentAcpRuntimeOptions['definition']>);
