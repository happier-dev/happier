import type { PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import type { AgentAcpRuntimeDefinition, AgentAcpTerminalEvidence } from '@happier-dev/plugin-sdk/agents/runtime';

import { getSuggestedGeminiModelsForUi } from '../models/suggestedModels.js';
import { GEMINI_TOOL_NAME_INFERENCE } from './toolNames.js';

function projectGeminiMissingSession(evidence: AgentAcpTerminalEvidence): PluginDiagnosticData | null {
  if (evidence.kind !== 'request_error' || evidence.code !== -32603 || !evidence.data || typeof evidence.data !== 'object' || !('details' in evidence.data)) return null;
  const { details } = evidence.data;
  // Gemini CLI 0.64.0's session/load reports a missing journal through SessionSelector.
  if (typeof details !== 'string' || !details.startsWith('Invalid session identifier "')
    || !details.includes('\n  Searched for sessions')) return null;

  const code = 'AGENT_RESUME_PROVIDER_STATE_MISSING';
  return {
    code,
    severity: 'error',
    details: {
      v: 1,
      source: 'agent_session_error',
      failureCause: { code, phase: 'thread_open', failureReason: 'unknown', providerErrorCode: evidence.code, retryable: false },
    },
  };
}

export const GEMINI_ACP_RUNTIME_DEFINITION = Object.freeze({
  timeouts: {
    initMs: 120_000,
    idleMs: 500,
  },
  stderrRules: {
    statusErrors: [
      {
        includes: ['status 404', 'code":404'],
        detail: `Model not found. Suggested models: ${getSuggestedGeminiModelsForUi().join(', ')}`,
      },
    ],
  },
  toolNameInference: GEMINI_TOOL_NAME_INFERENCE,
  sessionUpdates: {
    project: () => null,
    projectTerminalEvidence: projectGeminiMissingSession,
  },
  mcp: {
    policy: 'pass_through',
  },
} satisfies AgentAcpRuntimeDefinition);
