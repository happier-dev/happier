import { isRecord, redactBugReportSensitiveText, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import { classifyProviderLimitEvidence } from '@happier-dev/plugin-sdk/connected-accounts';
import { buildAgentProviderAuthDiagnostic, buildAgentProviderLimitDiagnostic, readNonBlankOpaqueIdentifier, type AgentAcpRuntimeOptions, type AgentAcpTerminalEvidence } from '@happier-dev/plugin-sdk/agents/runtime';

import { formatToolPolicyRefusal } from '../permissions/formatToolPolicyRefusal.js';
import { isKiloProviderBindingModel } from '../providerBinding/adapter.js';
import { KILO_ACP_STDERR_RULES, KILO_ACP_TIMEOUTS, KILO_ACP_TOOL_NAME_INFERENCE } from './transport.js';

/** `connectedServiceId` names the one account whose key this process sends; without it no pool is moved. */
export function projectKiloTerminalEvidence(evidence: AgentAcpTerminalEvidence, connectedServiceId?: string): PluginDiagnosticData | null {
  if (evidence.kind !== 'request_error') return null;
  // Kilo 7.11 reports each refusal as an internal error with only the refusing side's sentence.
  const signIn = /\bYou need to sign in to use this model\b\.?/u.exec(evidence.message)?.[0];
  if (signIn) return buildAgentProviderAuthDiagnostic(signIn);
  // DeepSeek's wording for HTTP 402 (https://api-docs.deepseek.com/quick_start/error_codes).
  const unfunded = /\bInsufficient Balance\b/u.exec(evidence.message)?.[0];
  if (unfunded) return { code: 'acp_turn_failed', severity: 'error', message: unfunded, details: { v: 1, source: 'agent_session_error',
    failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error', httpStatus: 402, providerErrorMessage: unfunded } } };
  // OpenRouter's sentence when the model's own host failed or refused; its reason and status don't reach ACP.
  const hostFailed = /^(?:Internal error: )?(Provider returned error)$/u.exec(evidence.message)?.[1];
  if (hostFailed) {
    const message = `${hostFailed}. The company running this model gave no reason. Try again shortly, or choose another model.`;
    return { code: 'acp_turn_failed', severity: 'error', message, details: { v: 1, source: 'agent_session_error',
      failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error', providerErrorMessage: message } } };
  }
  const limit = classifyProviderLimitEvidence(evidence.message);
  // A limit whose sentence doesn't say what it covers stays `unknown`: the account's usage reading decides then.
  return limit.category === 'usage_limit' ? buildAgentProviderLimitDiagnostic({
    message: redactBugReportSensitiveText(evidence.message).replace(/^Internal error: /u, '').slice(0, 1_000),
    limitCategory: 'usage_limit',
    quotaScope: limit.quotaScope === 'account' ? 'account' : 'unknown',
    ...(connectedServiceId ? { connectedServiceId } : {}),
  }) : null;
}

function sanitizeToolUpdateContent<T extends { content?: unknown }>(update: T): T {
  const { content, rawOutput, sessionUpdate, status } = update as T & {
    rawOutput?: unknown;
    sessionUpdate?: unknown;
    status?: unknown;
  };
  if (sessionUpdate !== 'tool_call_update' || status !== 'failed'
    || !isRecord(rawOutput) || typeof rawOutput.error !== 'string') return update;

  const error = formatToolPolicyRefusal(rawOutput.error);
  if (error === rawOutput.error) return update;

  return {
    ...update,
    rawOutput: { ...rawOutput, error },
    ...(Array.isArray(content) ? { content: content.map(block => {
      if (!isRecord(block) || block.type !== 'content' || !isRecord(block.content)
        || block.content.type !== 'text' || block.content.text !== rawOutput.error) return block;
      return { ...block, content: { ...block.content, text: error } };
    }) } : {}),
  };
}

export const KILO_ACP_RUNTIME_DEFINITION = Object.freeze({
  modelConfigOptionId: 'model',
  isProviderBindingModel: isKiloProviderBindingModel,
  timeouts: KILO_ACP_TIMEOUTS,
  toolNameInference: KILO_ACP_TOOL_NAME_INFERENCE,
  stderrRules: KILO_ACP_STDERR_RULES,
  sanitizeToolUpdateContent,
  sessionUpdates: {
    readBackgroundReplyId(notification, context) {
      if (!context?.betweenPrompts || !isRecord(notification)) return null;
      const { update } = notification;
      return isRecord(update) && update.sessionUpdate === 'agent_message_chunk'
        ? readNonBlankOpaqueIdentifier(update.messageId) : null;
    },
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
    projectTerminalEvidence: evidence => projectKiloTerminalEvidence(evidence),
  },
  mcp: { policy: 'pass_through' },
} satisfies NonNullable<AgentAcpRuntimeOptions['definition']>);
