import {
  buildAgentProviderLimitDiagnostic,
  type AgentAcpRuntimeOptions,
  type AgentAcpTerminalEvidence,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { isRecord } from '@happier-dev/plugin-sdk';
import { parseProviderResetAt } from '@happier-dev/plugin-sdk/connected-accounts';

import { QWEN_APPROVAL_MODE_BY_PERMISSION_INTENT } from './approvalMode.js';
import { QWEN_ACP_HISTORY } from './history.js';
import { QWEN_ACP_MANAGED_HOOKS } from './managedHooks.js';

/**
 * Qwen subscription credits: `RequestError(-32603, msg, { details, subscriptionQuota: { type:
 * 'subscription_quota', memberType?, resetAt? (epoch seconds) } })`, the user's own weekly credits.
 * observed: upstream
 * packages/cli/src/acp-integration/session/Session.ts:9658-9663, core/src/utils/subscription-quota.ts:20-35.
 */
function projectQwenTerminalEvidence(evidence: AgentAcpTerminalEvidence) {
  if (evidence.kind !== 'request_error' || !isRecord(evidence.data)) return null;
  const quota = evidence.data.subscriptionQuota;
  if (!isRecord(quota) || quota.type !== 'subscription_quota') return null;
  const timing = parseProviderResetAt({ nowMs: Date.now(), body: { resetAt: quota.resetAt } });
  return buildAgentProviderLimitDiagnostic({
    message: evidence.message,
    limitCategory: 'usage_limit',
    quotaScope: 'account',
    resetAtMs: timing.resetAtMs,
    retryAfterMs: timing.retryAfterMs,
  });
}

// Qwen Code 0.29.7 SubAgentTracker and ToolCallEmitter publish this linkage in ACP _meta.
function readQwenUpdateMetadata(update: unknown): Record<string, unknown> | null {
  return isRecord(update) && isRecord(update._meta) ? update._meta : null;
}

export const QWEN_ACP_RUNTIME_DEFINITION = Object.freeze({
  managedHooks: QWEN_ACP_MANAGED_HOOKS,
  history: {
    ...QWEN_ACP_HISTORY,
    fork: {
      methods: ['qwen/control/session/branch'],
      resumeSource: true,
      fromMessage: false,
      buildParams: ({ sourceProviderSessionId }) => ({ sessionId: sourceProviderSessionId }),
      readProviderSessionId: (response) => isRecord(response) && typeof response.newSessionId === 'string'
        ? response.newSessionId
        : null,
    },
  },
  modelConfigOptionId: 'model',
  permissionModeMapping: QWEN_APPROVAL_MODE_BY_PERMISSION_INTENT,
  permissionModeArgv: {
    flag: '--approval-mode',
    map: QWEN_APPROVAL_MODE_BY_PERMISSION_INTENT,
  },
  mcp: { policy: 'pass_through' },
  sessionUpdates: {
    readMessageLaunchToolCallId(update) {
      const parentToolCallId = readQwenUpdateMetadata(update)?.parentToolCallId;
      return typeof parentToolCallId === 'string' ? parentToolCallId : null;
    },
    project(update) {
      if (!isRecord(update) || (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update')) return null;
      const metadata = readQwenUpdateMetadata(update);
      if (!metadata) return null;
      const { toolName, parentToolCallId } = metadata;
      if (typeof parentToolCallId === 'string') {
        return { toolMetadata: { nativeSubagent: { kind: 'childTool', launchToolCallId: parentToolCallId } } };
      }
      return toolName === 'agent' ? { toolMetadata: { nativeSubagent: { kind: 'launch' } } } : null;
    },
    projectTerminalEvidence: projectQwenTerminalEvidence,
  },
  skills: { sessionDelivery: {
    kind: 'defaults_file_env', envKey: 'QWEN_CODE_SYSTEM_DEFAULTS_PATH',
    directoriesKeyPath: ['skills', 'directories'], disabledKeyPath: ['skills', 'disabled'],
  } },
} satisfies NonNullable<AgentAcpRuntimeOptions['definition']>);
