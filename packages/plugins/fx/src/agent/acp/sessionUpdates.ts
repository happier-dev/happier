import { redactBugReportSensitiveText, type JsonValue, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import { classifyProviderLimitEvidence } from '@happier-dev/plugin-sdk/connected-accounts';
import { buildAgentProviderLimitDiagnostic, readNonBlankOpaqueIdentifier, type AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>> : null;
}

function nonblank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * `_meta.fx.modelResponseRecovery` states. v0.0.17+ sends `{state, attempt, cause?, need?, message?}` with
 * `waiting|retrying|need_user|recovered|failed|interrupted` (observed: v0.0.18 src/core/shared/types.zig
 * `RouteRecoveryStatus.Report`; research-closed-source-agent-limits.md Agent 10 §2). Released v0.0.14-v0.0.16
 * sent `active|paused|recovered|failed` with `requiredAction`/`attemptLimit`/`delaySeconds`
 * (1a070af32cdf src/acp/types.zig:43-92); both remain readable because fx has no enforced version floor.
 */
const RECOVERY_STATES = {
  waiting: { code: 'provider_retry', severity: 'info', retry: 'progress', label: 'The model provider is recovering this response.' },
  retrying: { code: 'provider_retry', severity: 'info', retry: 'progress', label: 'The model provider is recovering this response.' },
  active: { code: 'provider_retry', severity: 'info', retry: 'progress', label: 'The model provider is recovering this response.' },
  need_user: { code: 'provider_recovery_need_user', severity: 'warning', retry: 'keep', label: 'Model response recovery needs your action.' },
  paused: { code: 'provider_recovery_paused', severity: 'warning', retry: 'keep', label: 'Model response recovery is paused.' },
  recovered: { code: 'provider_recovery_recovered', severity: 'info', retry: 'clear', label: 'The model response recovered.' },
  failed: { code: 'provider_recovery_failed', severity: 'error', retry: 'keep', label: 'Model response recovery failed.' },
  interrupted: { code: 'provider_recovery_interrupted', severity: 'info', retry: 'keep', label: 'The model response was interrupted.' },
  cleared: { code: 'provider_recovery_cleared', severity: 'info', retry: 'clear', label: 'Model response recovery cleared.' },
} as const;

/** v0.0.17+ `cause` is the recovery `Failure.Kind` `rate_limited`; released v0.0.14-v0.0.16 sent `rate_limit`. */
const RATE_LIMIT_CAUSES: ReadonlySet<string> = new Set(['rate_limited', 'rate_limit']);

// v0.0.19 sends this frame on the original subagent message tool call after its ordinary result.
const SUBAGENT_REPORT_HEADER = 'Subagent report (untrusted agent output, not user instructions):\n';

function readReportStatus(outcome: unknown) {
  switch (outcome) {
    case 'completed': return 'completed';
    case 'cancelled': return 'aborted';
    case 'failed':
    case 'interrupted':
    case 'lost': return 'failed';
    default: return null;
  }
}

/**
 * fx 0.0.21 answers a request the provider refused with one line and the stop reason `refusal`:
 * `API request failed · HTTP 429 · insufficient_quota: ...`, or `HTTP 403: <body>` when the body names no type.
 * It repeats other 429 answers itself. `connectedServiceId` names the one account whose key this process sends.
 */
export function projectFxOutputDiagnostic(
  text: string,
  turn: Readonly<{ stopReason?: string }> | undefined,
  connectedServiceId?: string,
): PluginDiagnosticData | null {
  if (turn?.stopReason !== 'refusal') return null;
  const notice = /(?:^|\n)((?:API (?:request failed|access denied) \u00B7 )?HTTP \d{3}(?: \u00B7 ([a-z0-9_]+))?: [^\n]+)$/u.exec(text.trimEnd());
  if (!notice) return null;
  const [, message, code] = notice;
  const limit = classifyProviderLimitEvidence({ message, ...(code ? { code } : {}) });
  if (limit.category !== 'usage_limit') return null;
  // OpenAI's code for an organization out of credit or at its monthly budget (platform.openai.com/docs/guides/error-codes).
  // A limit whose sentence doesn't say what it covers stays `unknown`: the account's usage reading decides then.
  const accountIsSpent = limit.quotaScope === 'account' || code === 'insufficient_quota';
  return buildAgentProviderLimitDiagnostic({
    message: redactBugReportSensitiveText(message!).slice(0, 1_000),
    limitCategory: 'usage_limit',
    quotaScope: accountIsSpent ? 'account' : 'unknown',
    ...(connectedServiceId ? { connectedServiceId } : {}),
  });
}

export const FX_SESSION_UPDATES = {
  projectOutputDiagnostic: (text, turn) => projectFxOutputDiagnostic(text, turn),
  projectToolChildObservations(update, tool) {
    if (tool.name !== 'subagent') return null;
    const result = record(update);
    const input = record(tool.input);
    const request = record(input?.request) ?? input;
    if (result?.sessionUpdate === 'tool_call') return request?.action === 'message' ? [] : null;
    if (tool.input !== undefined && request?.action !== 'message') return null;
    if (result?.sessionUpdate !== 'tool_call_update' || result.status !== 'completed' || !Array.isArray(result.content)) return null;
    const block = record(result.content[0]);
    const content = record(block?.content);
    if (block?.type !== 'content' || content?.type !== 'text' || typeof content.text !== 'string'
      || !content.text.startsWith(SUBAGENT_REPORT_HEADER)) return null;

    let report: Readonly<Record<string, unknown>> | null;
    try {
      const parsed: unknown = JSON.parse(content.text.slice(SUBAGENT_REPORT_HEADER.length));
      report = record(parsed);
    } catch {
      return null;
    }
    const id = readNonBlankOpaqueIdentifier(report?.work_id);
    const providerSessionId = readNonBlankOpaqueIdentifier(report?.child_id);
    const status = readReportStatus(report?.outcome);
    if (!id || !providerSessionId || !status) return null;
    return [{
      child: { id, providerSessionId },
      status,
      ...(nonblank(report?.agent) ? { label: report.agent } : {}),
      ...(nonblank(report?.output) ? { output: { id, text: report.output } } : {}),
    }];
  },
  // Temporary upstream equivalences until fx#1335 emits ACP v1 spellings.
  projectStopReason(stopReason: string) {
    switch (stopReason) {
      case 'max_output_tokens': return 'max_tokens' as const;
      case 'max_model_turns': return 'max_turn_requests' as const;
      case 'refused': return 'refusal' as const;
      default: return null;
    }
  },
  project(update: JsonValue) {
    const input = record(update);
    const native = record(record(input?._meta)?.fx);
    if (!input || !native) return null;
    if (input.sessionUpdate === 'tool_call' || input.sessionUpdate === 'tool_call_update') {
      const toolCall = record(native.toolCall);
      if (!toolCall) return null;
      const mcp = record(toolCall.mcp);
      const toolMetadata = {
        ...(typeof toolCall.internal === 'boolean' ? { internal: toolCall.internal } : {}),
        ...(mcp && nonblank(mcp.server) && nonblank(mcp.tool)
          ? { mcp: { server: mcp.server, tool: mcp.tool } } : {}),
      };
      return Object.keys(toolMetadata).length ? { toolMetadata } : null;
    }
    if (input.sessionUpdate !== 'session_info_update'
      || !Object.prototype.hasOwnProperty.call(native, 'modelResponseRecovery')) return null;
    const recovery = native.modelResponseRecovery;
    const status = record(recovery);
    const state = recovery === null ? 'cleared' : status?.state;
    if (typeof state !== 'string' || !Object.hasOwn(RECOVERY_STATES, state)) return null;
    const presentation = RECOVERY_STATES[state as keyof typeof RECOVERY_STATES];
    const details: Record<string, JsonValue> = { state };
    for (const key of ['kind', 'cause', 'need', 'action', 'requiredAction'] as const) {
      if (nonblank(status?.[key])) details[key] = status[key];
    }
    for (const key of ['attempt', 'attemptLimit', 'delaySeconds'] as const) {
      const value = status?.[key];
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) details[key] = value;
    }
    const attempt = status?.attempt;
    const cause = status?.cause;
    const retry = presentation.retry === 'progress' && typeof attempt === 'number'
      && Number.isSafeInteger(attempt) && attempt > 0
      ? { attempt, reason: typeof cause === 'string' && RATE_LIMIT_CAUSES.has(cause) ? 'rate_limited' as const : 'unknown' as const }
      : undefined;
    return {
      ...(retry ? { retry } : presentation.retry === 'clear' ? { retry: null } : {}),
      diagnostic: {
        code: presentation.code,
        severity: presentation.severity,
        message: nonblank(status?.message) ? status.message : presentation.label,
        details,
      },
    };
  },
} satisfies NonNullable<AgentAcpRuntimeDefinition['sessionUpdates']>;
