import { STATUS_CODES } from 'node:http';
import { isRecord } from '@happier-dev/plugin-sdk';
import { readJsonRpcApplicationRejection } from '@happier-dev/plugin-sdk/exec/protocol-clients';

import { buildAgentProviderLimitDiagnostic, type AgentAcpRuntimeOptions } from '@happier-dev/plugin-sdk/agents/runtime';

import {
  COPILOT_ACP_STDERR_RULES,
  COPILOT_ACP_TIMEOUTS,
  COPILOT_ACP_TOOL_NAME_INFERENCE,
} from './transport.js';
import { COPILOT_ACP_MODEL_CONTROLS } from './modelControls.js';
import { COPILOT_ACP_MANAGED_HOOK_FILES } from './managedHookFiles.js';

export const COPILOT_ACP_RUNTIME_DEFINITION = Object.freeze({
  modelConfigOptionId: 'model',
  models: COPILOT_ACP_MODEL_CONTROLS,
  delivery: {
    steer: {
      method: '_session/steering',
      isSupported(_capabilities, metadata) {
        return isRecord(metadata) && isRecord(metadata.steering) && metadata.steering.supported === true;
      },
      buildParams({ providerSessionId, content }) {
        return {
          sessionId: providerSessionId,
          prompt: [...content],
          _meta: { steering: { idleBehavior: 'promptRequired' } },
        };
      },
      isAccepted: response => isRecord(response) && response.outcome === 'injected',
      isRejected: response => isRecord(response) && response.outcome === 'promptRequired',
    },
  },
  managedHookFiles: COPILOT_ACP_MANAGED_HOOK_FILES,
  sessionUpdates: {
    requireRegisteredMessageLaunch: true,
    readMessageLaunchToolCallId(update) {
      const meta = isRecord(update) && isRecord(update._meta) ? update._meta['github.com/copilot'] : undefined;
      return isRecord(meta) && typeof meta.agentId === 'string' ? meta.agentId : null;
    },
    readCompletedChildReplay(result) {
      if (!isRecord(result) || typeof result.content !== 'string' || !result.content.trim()) return null;
      // Copilot 1.0.124 streams a separate agent UUID, then returns the answer under the exact Task ID.
      return { text: result.content };
    },
    project(update) {
      if (!isRecord(update) || update.sessionUpdate !== 'tool_call' || !isRecord(update.rawInput)) return null;
      // Copilot task notifications carry agent_type.
      const { name, agent_type: agentType, description, prompt } = update.rawInput;
      if (typeof name !== 'string' || typeof agentType !== 'string'
        || typeof description !== 'string' || typeof prompt !== 'string') return null;
      return { toolMetadata: { nativeSubagent: { kind: 'launch' } } };
    },
    projectOutputDiagnostic(text) {
      // Copilot emits terminal HTTP failures as assistant text and end_turn.
      // Match the complete native diagnostic, never quoted examples or prose.
      const match = /^Error: ([45]\d{2}) ([A-Za-z][A-Za-z ]+)$/.exec(text.trim());
      if (!match) return null;
      const status = Number(match[1]);
      if (STATUS_CODES[status] !== match[2]) return null;
      const providerErrorMessage = `${match[1]} ${match[2]}`;
      return { code: 'acp_turn_failed', severity: 'error', message: text.trim(), details: {
        failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error',
          providerErrorCode: status, providerErrorMessage },
      } };
    },
  },
  history: { forkCommand: {
    kind: 'contentLengthJsonRpc',
      childSessionMethod: 'load',
    buildArgs: () => ['--headless', '--stdio', '--no-auto-update'],
    method: 'sessions.fork',
    buildParams: sessionId => ({ sessionId }),
    readProviderSessionId: response => isRecord(response) && typeof response.sessionId === 'string'
      ? response.sessionId : null,
    isSourceUnavailable: (error, sourceProviderSessionId) => {
      const rejection = readJsonRpcApplicationRejection(error);
      return rejection?.method === 'sessions.fork' && rejection.providerErrorCode === -32603
        && error instanceof Error
        && error.message.endsWith(`Cannot fork session ${sourceProviderSessionId}: no persisted or in-memory events found`);
    },
  } },
  timeouts: COPILOT_ACP_TIMEOUTS,
  toolNameInference: COPILOT_ACP_TOOL_NAME_INFERENCE,
  stderrRules: COPILOT_ACP_STDERR_RULES,
  mcp: { policy: 'drop' },
  skills: { sessionDelivery: {
    kind: 'env_path_list', envKey: 'COPILOT_SKILLS_DIRS', separator: ',', value: 'skills_root',
  } },
} satisfies NonNullable<AgentAcpRuntimeOptions['definition']>);
