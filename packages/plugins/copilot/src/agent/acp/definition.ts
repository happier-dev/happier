import { STATUS_CODES } from 'node:http';
import { isRecord, redactBugReportSensitiveText, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import { readJsonRpcApplicationRejection } from '@happier-dev/plugin-sdk/exec/protocol-clients';

import { buildAgentProviderAuthDiagnostic, buildAgentProviderLimitDiagnostic, type AgentAcpRuntimeOptions, type AgentAcpTerminalEvidence, type AgentSessionProviderBinding } from '@happier-dev/plugin-sdk/agents/runtime';
import { classifyProviderLimitEvidence } from '@happier-dev/plugin-sdk/connected-accounts';

import {
  COPILOT_ACP_STDERR_RULES,
  COPILOT_ACP_TIMEOUTS,
  COPILOT_ACP_TOOL_NAME_INFERENCE,
} from './transport.js';
import { COPILOT_ACP_MODEL_CONTROLS } from './modelControls.js';
import { COPILOT_ACP_MANAGED_HOOK_FILES } from './managedHookFiles.js';

export function projectCopilotTerminalEvidence(evidence: AgentAcpTerminalEvidence, connectedServiceId?: string): PluginDiagnosticData | null {
  if (evidence.kind !== 'request_error') return null;
  const limit = classifyProviderLimitEvidence(evidence.data);
  if (limit.confidence !== 'high' || limit.category !== 'usage_limit' || limit.quotaScope !== 'account') return null;
  return buildAgentProviderLimitDiagnostic({
    message: redactBugReportSensitiveText(evidence.message).slice(0, 1_000),
    limitCategory: 'usage_limit',
    quotaScope: limit.quotaScope,
    ...(connectedServiceId ? { connectedServiceId } : {}),
  });
}

export function projectCopilotOutputDiagnostic(
  text: string,
  connectedServiceId?: string,
  hasNativeMessageId?: boolean,
  providerBinding?: AgentSessionProviderBinding,
): PluginDiagnosticData | null {
  // Copilot tags model answers, including answers that quote its exact error text.
  if (hasNativeMessageId) return null;
  const nativeText = text.trim().replace(/^(?:Info: Request failed due to a transient API error\. Retrying\.\.\.[ \t\r\n]*)+/, '');
  const authentication = /^Error: Authentication failed with provider at https?:\/\/[^ \t\r\n]+ \(HTTP 401\)\.\r?\n  Check your COPILOT_PROVIDER_API_KEY, COPILOT_PROVIDER_API_KEY_COMMAND, or COPILOT_PROVIDER_BEARER_TOKEN\.$/;
  if (authentication.test(nativeText)) {
    const message = redactBugReportSensitiveText(nativeText).slice(0, 1_000);
    if (!providerBinding) return buildAgentProviderAuthDiagnostic(message);
    return {
      code: 'provider_endpoint_unauthorized',
      severity: 'error',
      message,
      details: {
        v: 1,
        source: 'agent_status_error',
        failureCause: { phase: 'turn', failureReason: 'authentication_required', httpStatus: 401, providerErrorMessage: message },
      },
    };
  }
  // Copilot CLI 1.0.129 appends the upstream code to its terminal error-as-answer.
  const coded = /^Error: ([45]\d{2}) [^\r\n]+ \(code: ([a-z0-9_]+)\)$/.exec(nativeText);
  // The terminal retry summary drops the upstream code. Its cause distinguishes quota from throttling.
  const retriesExhausted = /^Error: Failed to get response from the AI model; retried \d+ times \(total retry wait time: \d+(?:\.\d+)? seconds\) Last error: 429 ([^\r\n]+)$/.exec(nativeText);
  const spentAllowance = retriesExhausted?.[1] === 'Your inference allowance is depleted.'
    || retriesExhausted?.[1].startsWith('You exceeded your current quota, please check your plan and billing details.');
  const limit = coded ? classifyProviderLimitEvidence({ code: coded[2] }) : null;
  if (spentAllowance || limit?.category === 'usage_limit') {
    const quotaScope = spentAllowance ? 'account' : limit?.quotaScope ?? 'unknown';
    return buildAgentProviderLimitDiagnostic({
      message: redactBugReportSensitiveText(nativeText).slice(0, 1_000),
      limitCategory: 'usage_limit',
      quotaScope: quotaScope === 'project' ? 'workspace' : quotaScope,
      ...(quotaScope === 'unknown' ? { usageLimitEvidence: 'terminal_text' as const } : {}),
      ...(connectedServiceId ? { connectedServiceId } : {}),
    });
  }
  if (retriesExhausted) {
    return buildAgentProviderLimitDiagnostic({
      message: redactBugReportSensitiveText(nativeText).slice(0, 1_000),
      limitCategory: 'rate_limit',
      ...(connectedServiceId ? { connectedServiceId } : {}),
    });
  }
  // Match a complete native diagnostic, never quoted examples or prose.
  const match = /^Error: ([45]\d{2}) ([A-Za-z][A-Za-z ]+)$/.exec(nativeText);
  if (!match) return null;
  const status = Number(match[1]);
  if (STATUS_CODES[status] !== match[2]) return null;
  return { code: 'acp_turn_failed', severity: 'error' as const, message: nativeText, details: {
    failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error',
      providerErrorCode: status, providerErrorMessage: `${match[1]} ${match[2]}` },
  } };
}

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
    // Copilot tags model answers and prints its own progress and warnings as one untagged chunk each.
    isOutputNotice: text => /^(?:Info|Warning): [^ \t\r\n]/.test(text),
    projectOutputDiagnostic(text, turn) {
      return projectCopilotOutputDiagnostic(text, undefined, turn?.hasNativeMessageId);
    },
    projectOutputFailureNotice(text, chunk): PluginDiagnosticData | null {
      return chunk ? this.projectOutputDiagnostic?.(text, chunk) ?? null : null;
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
