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
import { COPILOT_NATIVE_HOME } from '../auth/services/copilotAuth.js';
import { resolveCopilotSource, statCopilotSessionFile } from '../externalSessions/source.js';
import { readCopilotForkBoundary } from '../externalSessions/transcript.js';

function readCopilotMessageLaunchToolCallId(update: unknown): string | null {
  const meta = isRecord(update) && isRecord(update._meta) ? update._meta['github.com/copilot'] : undefined;
  return isRecord(meta) && typeof meta.agentId === 'string' ? meta.agentId : null;
}

function isCopilotForkRejection(error: unknown, detail: string): boolean {
  const rejection = readJsonRpcApplicationRejection(error);
  return rejection?.method === 'sessions.fork' && rejection.providerErrorCode === -32603
    && error instanceof Error && error.message.endsWith(detail);
}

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
  // Copilot tags model answers. Native errors arrive as standalone untagged chunks.
  if (hasNativeMessageId) return null;
  const nativeText = text.trim();
  if (!nativeText.startsWith('Error: ')) return null;
  const message = redactBugReportSensitiveText(nativeText).slice(0, 1_000);
  const authentication = /^Error: Authentication failed with provider at https?:\/\/[^ \t\r\n]+ \(HTTP 401\)\.\r?\n  Check your COPILOT_PROVIDER_API_KEY, COPILOT_PROVIDER_API_KEY_COMMAND, or COPILOT_PROVIDER_BEARER_TOKEN\.$/;
  if (authentication.test(nativeText)) {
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
      message,
      limitCategory: 'usage_limit',
      quotaScope: quotaScope === 'project' ? 'workspace' : quotaScope,
      ...(quotaScope === 'unknown' ? { usageLimitEvidence: 'terminal_text' as const } : {}),
      ...(connectedServiceId ? { connectedServiceId } : {}),
    });
  }
  if (retriesExhausted) {
    return buildAgentProviderLimitDiagnostic({
      message,
      limitCategory: 'rate_limit',
      ...(connectedServiceId ? { connectedServiceId } : {}),
    });
  }
  const status = /(?:^Error: | Last error: )([45]\d{2})\b/.exec(nativeText);
  return {
    code: 'acp_turn_failed',
    severity: 'error',
    message,
    details: {
      failureCause: {
        phase: 'turn',
        failureReason: 'unclassified_provider_error',
        ...(status ? { providerErrorCode: Number(status[1]) } : {}),
        providerErrorMessage: message,
      },
    },
  };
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
    readMessageLaunchToolCallId: readCopilotMessageLaunchToolCallId,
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
    isInterruptedOutputNotice: text => text === 'Info: Response was interrupted due to a server error. Retrying...'
      || text === 'Info: Request failed due to a transient API error. Retrying...',
    projectOutputDiagnostic(text, turn) {
      return projectCopilotOutputDiagnostic(text, undefined, turn?.hasNativeMessageId);
    },
    projectOutputFailureNotice(text, chunk): PluginDiagnosticData | null {
      return chunk ? this.projectOutputDiagnostic?.(text, chunk) ?? null : null;
    },
  },
  history: {
    projectAssistantMessageProviderCheckpoint(update) {
      return isRecord(update) && typeof update.messageId === 'string' && update.messageId.trim()
        && readCopilotMessageLaunchToolCallId(update) === null ? update.messageId : null;
    },
    forkCommand: {
      kind: 'contentLengthJsonRpc',
      childSessionMethod: 'load',
      buildArgs: () => ['--headless', '--stdio', '--no-auto-update'],
      method: 'sessions.fork',
      buildParams: sessionId => ({ sessionId }),
      readProviderSessionId: response => isRecord(response) && typeof response.sessionId === 'string'
        ? response.sessionId : null,
      isSourceUnavailable: (error, sourceProviderSessionId) => isCopilotForkRejection(
        error, `Cannot fork session ${sourceProviderSessionId}: no persisted or in-memory events found`,
      ),
      selectedTarget: {
        minimumAgentVersion: '1.0.106',
        launchEnvironmentKeys: [COPILOT_NATIVE_HOME.environmentKey, 'HOME', 'USERPROFILE'],
        async prepare({ sourceProviderSessionId, providerCheckpoint, environment, signal }) {
          signal.throwIfAborted();
          if (typeof providerCheckpoint !== 'string' || !providerCheckpoint.trim()) return null;
          try {
            const { root } = await resolveCopilotSource({ kind: 'copilotHome' }, environment);
            const { file, info } = await statCopilotSessionFile(root, sourceProviderSessionId);
            const toEventId = await readCopilotForkBoundary(file, info.size, sourceProviderSessionId, providerCheckpoint, signal);
            if (!toEventId) return null;
            return {
              params: { sessionId: sourceProviderSessionId, toEventId },
              isUnavailable: error => isCopilotForkRejection(error, `Event ${toEventId} not found in session ${sourceProviderSessionId}`),
            };
          } catch {
            signal.throwIfAborted();
            return null;
          }
        },
      },
    },
  },
  timeouts: COPILOT_ACP_TIMEOUTS,
  toolNameInference: COPILOT_ACP_TOOL_NAME_INFERENCE,
  stderrRules: COPILOT_ACP_STDERR_RULES,
  mcp: { policy: 'drop' },
  skills: { sessionDelivery: {
    kind: 'env_path_list', envKey: 'COPILOT_SKILLS_DIRS', separator: ',', value: 'skills_root',
  } },
} satisfies NonNullable<AgentAcpRuntimeOptions['definition']>);
