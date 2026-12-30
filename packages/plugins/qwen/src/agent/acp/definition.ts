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

type AcpDefinition = NonNullable<AgentAcpRuntimeOptions['definition']>;

export const QWEN_ACP_RUNTIME_DEFINITION: AcpDefinition & {
  readonly permissionModeMapping: typeof QWEN_APPROVAL_MODE_BY_PERMISSION_INTENT;
  readonly sessionUpdates: { readonly projectTerminalEvidence: typeof projectQwenTerminalEvidence };
} = Object.freeze({
  managedHooks: QWEN_ACP_MANAGED_HOOKS,
  history: QWEN_ACP_HISTORY,
  modelConfigOptionId: 'model',
  permissionModeMapping: QWEN_APPROVAL_MODE_BY_PERMISSION_INTENT,
  planModeEntry: { modeId: QWEN_APPROVAL_MODE_BY_PERMISSION_INTENT.plan, restoreFallbackModeId: 'default' },
  mcp: { policy: 'pass_through' },
  sessionUpdates: {
    isInterruptedOutputNotice(_text, update) {
      // Qwen Code 0.33.1 reports the foreground model request's result before any retry output.
      const sample = readQwenUpdateMetadata(update)?.modelChannel;
      return isRecord(sample) && sample.success === false;
    },
    nativeChildStop: {
      // Qwen Code 0.21.0 added the launch tool-use ID to the ACP task snapshot.
      minimumAgentVersion: '0.21.0',
      async request({ sessionId, launchToolCallId, requestExtension, signal }) {
        const response = await requestExtension(['qwen/status/session/tasks'], { sessionId }, signal ? { signal } : undefined);
        if (!isRecord(response) || response.v !== 1 || response.sessionId !== sessionId || !Array.isArray(response.tasks)) {
          return { status: 'unavailable' };
        }
        const matches = response.tasks.filter(task =>
          isRecord(task) && task.kind === 'agent' && task.toolUseId === launchToolCallId);
        if (matches.length === 0) return { status: 'not_running' };
        const [task] = matches;
        if (matches.length !== 1 || !isRecord(task) || typeof task.id !== 'string' || !task.id.trim()) {
          return { status: 'unavailable' };
        }
        signal?.throwIfAborted();
        const reply = await requestExtension(['qwen/control/session/task/cancel'], {
          sessionId, taskId: task.id, taskKind: 'agent',
        }, signal ? { signal } : undefined);
        if (!isRecord(reply)) return { status: 'unavailable' };
        if (reply.cancelled === true) return { status: 'requested' };
        if (reply.cancelled === false && (reply.reason === 'not_found' || reply.reason === 'not_running')) {
          return { status: 'not_running' };
        }
        return { status: 'unavailable' };
      },
    },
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
} satisfies AcpDefinition);
