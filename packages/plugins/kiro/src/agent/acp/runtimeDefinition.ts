import { isRecord, PluginError, readString, redactBugReportSensitiveText } from '@happier-dev/plugin-sdk';
import { buildAgentProviderLimitDiagnostic, type AgentAcpRuntimeOptions } from '@happier-dev/plugin-sdk/agents/runtime';

import { kiroManagedHookFiles } from './managedHookFiles.js';
import { KIRO_ACP_STDERR_RULES } from './transport.js';

const CHECKPOINT_KIND = 'kiro_user_message_id';
const KIRO_STEER_METHOD = '_session/steer';

// kiro-cli 3.14.0 names its failed requests by type. These two say that the plan's allowance, or the
// paid extra usage, is used up; a throttled request and a busy model have types of their own.
const KIRO_USED_UP_ERRORS: ReadonlySet<unknown> = new Set(['UsageLimitReachedError', 'OverageLimitReachedError']);

function readKiroSubtask(update: unknown) {
  if (!isRecord(update) || !isRecord(update._meta) || !isRecord(update._meta.kiro)) return null;
  const kiro = update._meta.kiro;
  const id = readString(kiro.agentSubtaskId);
  return id === null ? null : { id, isLaunch: kiro.kind === 'agent-subtask' };
}

export const KIRO_ACP_RUNTIME_DEFINITION = Object.freeze({
  managedHookFiles: kiroManagedHookFiles,
  modelConfigOptionId: 'model',
  stderrRules: KIRO_ACP_STDERR_RULES,
  delivery: {
    steer: {
      method: KIRO_STEER_METHOD,
      isSupported(capabilities) {
        if (!isRecord(capabilities) || !isRecord(capabilities._meta)) return false;
        const { kiro } = capabilities._meta;
        return isRecord(kiro) && Array.isArray(kiro.extensionMethods)
          && kiro.extensionMethods.includes(KIRO_STEER_METHOD);
      },
      buildParams({ providerSessionId, inputIds, content }) {
        const [block] = content;
        if (content.length !== 1 || !isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') return null;
        return { sessionId: providerSessionId, message: block.text, messageId: inputIds[0] };
      },
      isAccepted: response => isRecord(response) && response.queued === true,
      isRejected: response => isRecord(response) && response.queued === false,
      projectDeliveryUpdate(request, update) {
        if (!isRecord(request) || typeof request.messageId !== 'string'
          || !isRecord(update) || !isRecord(update._meta) || !isRecord(update._meta.kiro)) return null;
        const messageId = `steer-${request.messageId}`;
        const { kiro } = update._meta;
        if (kiro.kind === 'steering_injected' && kiro.messageId === messageId) return 'accepted';
        if (kiro.kind === 'steering_cleared' && Array.isArray(kiro.messageIds) && kiro.messageIds.includes(messageId)) return 'rejected';
        return null;
      },
    },
  },
  history: {
    projectSessionInfoProviderCheckpoint(input) {
      if (!isRecord(input) || !isRecord(input._meta)) return null;
      const { kiro } = input._meta;
      if (!isRecord(kiro) || kiro.kind !== 'user_message_id_assigned') return null;
      const messageId = readString(kiro.userMessageId);
      return messageId === null ? null : { kind: CHECKPOINT_KIND, messageId };
    },
    fork: {
      methods: ['session/fork'],
      supportsNegotiatedTarget(capabilities) {
        if (!isRecord(capabilities) || !isRecord(capabilities.sessionCapabilities)) return false;
        const { fork } = capabilities.sessionCapabilities;
        if (!isRecord(fork) || !isRecord(fork._meta)) return false;
        return isRecord(fork._meta.kiro) && fork._meta.kiro.messageId === true;
      },
      buildParams({ sourceProviderSessionId, newCwd, providerCheckpoint }) {
        const request = { sessionId: sourceProviderSessionId, cwd: newCwd, mcpServers: [] };
        if (providerCheckpoint === undefined) return request;
        const messageId = isRecord(providerCheckpoint) && providerCheckpoint.kind === CHECKPOINT_KIND
          ? readString(providerCheckpoint.messageId)
          : null;
        if (messageId === null) {
          throw new PluginError({ code: 'agent_session_fork_unavailable', retryable: false,
            message: 'Kiro exact-turn fork requires an attested user message id.' });
        }
        return { ...request, _meta: { kiro: { messageId } } };
      },
      readProviderSessionId: response => isRecord(response) ? readString(response.sessionId) : null,
    },
  },
  sessionUpdates: {
    project: () => null,
    projectTerminalEvidence(evidence) {
      if (evidence.kind !== 'request_error' || !isRecord(evidence.data)) return null;
      const { errorType } = evidence.data;
      if (errorType !== 'InvalidModelError' && !KIRO_USED_UP_ERRORS.has(errorType)) return null;
      const message = redactBugReportSensitiveText(evidence.message).slice(0, 1_000);
      if (errorType === 'InvalidModelError') {
        return {
          code: 'acp_turn_failed',
          severity: 'error',
          message,
          details: {
            v: 1,
            source: 'agent_status_error',
            failureCause: {
              phase: 'turn',
              failureReason: 'model_selection_invalid',
              providerErrorCode: errorType,
              providerErrorMessage: message,
            },
          },
        };
      }
      return buildAgentProviderLimitDiagnostic({
        message,
        limitCategory: 'usage_limit',
        quotaScope: 'account',
      });
    },
  },
  mcp: { policy: 'pass_through' },
} satisfies NonNullable<AgentAcpRuntimeOptions['definition']>);

export function createKiroAcpRuntimeDefinition(): NonNullable<AgentAcpRuntimeOptions['definition']> {
  const launchBySubtask = new Map<string, string>();
  return {
    ...KIRO_ACP_RUNTIME_DEFINITION,
    sessionUpdates: {
      ...KIRO_ACP_RUNTIME_DEFINITION.sessionUpdates,
      requireRegisteredMessageLaunch: true,
      readMessageLaunchToolCallId(update) {
        const subtask = readKiroSubtask(update);
        return subtask ? launchBySubtask.get(subtask.id) ?? subtask.id : null;
      },
      project(update) {
        const subtask = readKiroSubtask(update);
        if (!subtask || !isRecord(update)) return null;
        const toolCallId = readString(update.toolCallId);
        if (toolCallId === null) return null;
        if (subtask.isLaunch) {
          launchBySubtask.set(subtask.id, toolCallId);
          return { toolMetadata: { nativeSubagent: { kind: 'launch' } } };
        }
        const launchToolCallId = launchBySubtask.get(subtask.id);
        return launchToolCallId === undefined ? null
          : { toolMetadata: { nativeSubagent: { kind: 'childTool', launchToolCallId } } };
      },
    },
  };
}
