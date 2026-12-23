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
      if (evidence.kind !== 'request_error') return null;
      // Kilo 7.11 reports both refusals as an internal error with only the refusing side's sentence.
      const signIn = /\bYou need to sign in to use this model\b\.?/u.exec(evidence.message)?.[0];
      if (signIn) return buildAgentProviderAuthDiagnostic(signIn);
      // DeepSeek's wording for HTTP 402 (https://api-docs.deepseek.com/quick_start/error_codes).
      const unfunded = /\bInsufficient Balance\b/u.exec(evidence.message)?.[0];
      return unfunded ? { code: 'acp_turn_failed', severity: 'error', message: unfunded, details: { v: 1, source: 'agent_session_error',
        failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error', httpStatus: 402, providerErrorMessage: unfunded } } } : null;
    },
  },
  mcp: { policy: 'pass_through' },
} satisfies NonNullable<AgentAcpRuntimeOptions['definition']>);
