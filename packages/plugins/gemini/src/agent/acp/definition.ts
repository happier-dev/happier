import type { PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import {
  buildAgentResumeStateMissingDiagnostic,
  type AgentAcpRuntimeDefinition,
  type AgentAcpTerminalEvidence,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { getSuggestedGeminiModelsForUi } from '../models/suggestedModels.js';
import { GEMINI_TOOL_NAME_INFERENCE } from './toolNames.js';

function projectGeminiMissingSession(evidence: AgentAcpTerminalEvidence): PluginDiagnosticData | null {
  if (evidence.kind !== 'request_error' || evidence.code !== -32603 || !evidence.data || typeof evidence.data !== 'object' || !('details' in evidence.data)) return null;
  const { details } = evidence.data;
  // Gemini CLI 0.64.0's session/load reports a missing journal through SessionSelector.
  if (typeof details !== 'string' || !details.startsWith('Invalid session identifier "')
    || !details.includes('\n  Searched for sessions')) return null;

  return buildAgentResumeStateMissingDiagnostic({ providerErrorCode: evidence.code });
}

export const GEMINI_ACP_RUNTIME_DEFINITION = Object.freeze({
  // Gemini CLI advertises Plan only when enabled. The host still mediates
  // read-only permission requests under the vendor's default approval mode.
  permissionModeMapping: {
    default: 'default',
    'read-only': 'default',
    'safe-yolo': ['auto_edit'],
    yolo: ['yolo'],
    plan: ['plan'],
  },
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
