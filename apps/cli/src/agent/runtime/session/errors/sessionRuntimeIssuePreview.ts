import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { summarizeProviderRefusalV1 } from '@happier-dev/protocol/providers/refusalTextV1';
import { readProviderRuntimeRefusalV1 } from '@happier-dev/protocol/providers/refusalTextV1';
import { readCodexSpendLimitCode } from '@happier-dev/protocol/agents/codex/spendLimit';
import {
  AGENT_STOPPED_WITH_ERROR_MESSAGE,
  AGENT_TURN_OUTPUT_LIMIT_PREVIEW,
  readSessionRuntimeIssueNativeAuthAgentId,
  readSessionStartupFailurePreview,
  TEAM_CREDENTIAL_FAILURE_PREVIEW,
  type SessionRuntimeIssueSourceV1,
  type SessionRuntimeIssueV1,
  type SessionRuntimeTeamCredentialDenialDetailsV1,
} from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import { resolveAgentDisplayTitle } from '@/agent/catalog/agentDisplayTitle';
import { describeTeamCredentialRefusal } from '@/cli/commands/session/shared/teamCredentialRefusalText';
import { projectNativeTurnFailureReason } from './nativeStartupFailureDetail';

export function formatCloudTurnDisconnectNotice(agent: string): string {
  return `Happier only disconnected. This turn goes on at ${agent}. Open this Session again to see the answer when it’s available.`;
}

export const SESSION_COMPUTER_OFFLINE_MESSAGE = 'The computer of this Session is offline';

export function presentNativeSessionSignInPreview(issue: Pick<SessionRuntimeIssueV1, 'code' | 'source' | 'agentId'>): string | null {
  const agentId = readSessionRuntimeIssueNativeAuthAgentId(issue);
  if (!agentId) return null;
  const title = resolveAgentDisplayTitle(agentId);
  return title ? `Sign in to ${title} or choose an account for ${title}.` : 'Sign in to the Agent or choose an account.';
}

/** CLI and transcript readers without a model picker still need a recovery step. */
export function presentSessionTeamCredentialRefusalPreview(
  reason: SessionRuntimeTeamCredentialDenialDetailsV1['reasonCode'],
  resetsAtUtc?: string,
): string {
  if (reason === 'team_credential_usage_limit') {
    return `${SESSION_RUNTIME_ISSUE_PREVIEW_BY_SOURCE.usage_limit}.${resetsAtUtc ? ` Resets ${resetsAtUtc}.` : ''}`;
  }
  if (reason === 'share_again_required') {
    return 'The person who shared this account has to share it again. Choose another model.';
  }
  if (reason === 'shared_connection_changed') {
    return summarizeProviderRefusalV1(createProviderErrorV1(reason))[0];
  }
  if (reason === 'disabled' || reason === 'shared_connection_off') {
    return summarizeProviderRefusalV1(createProviderErrorV1('shared_connection_off'))[0];
  }
  if (reason === 'request_constraint_unsupported') {
    return 'This shared connection can’t apply its reasoning limits to the request’s reasoning settings.';
  }
  const bindingReason = reason === 'resource_forbidden' ? 'access_removed' : reason;
  const bindingPreview = bindingReason === 'resource_changed' || bindingReason === 'access_removed'
    || bindingReason === 'connected_service_credential_reconnect_required'
    ? describeTeamCredentialRefusal('session_team_credential_binding_rejected', { reason: bindingReason })
    : undefined;
  const preview = bindingPreview ?? readSessionStartupFailurePreview(reason);
  return preview && preview !== TEAM_CREDENTIAL_FAILURE_PREVIEW
    ? preview
    : `${TEAM_CREDENTIAL_FAILURE_PREVIEW} (${reason}). Choose another model.`;
}

/** Closed source summaries are safe for both private issues and server-readable status. */
export const SESSION_RUNTIME_ISSUE_PREVIEW_BY_SOURCE = {
  agent_status_error: 'Provider reported an error',
  agent_process_exit: AGENT_STOPPED_WITH_ERROR_MESSAGE,
  agent_process_exit_after_switch: 'Provider process exited after connected-service switch',
  agent_session_error: 'Provider session failed',
  usage_limit: 'Usage limit reached',
  team_credential: TEAM_CREDENTIAL_FAILURE_PREVIEW,
  auth_error: 'Authentication failed',
  dependency_failure: AGENT_STOPPED_WITH_ERROR_MESSAGE,
  stream_error: 'Provider stream failed',
  permission_blocked: 'Permission blocked',
  unknown: 'Session runtime failed',
} as const satisfies Record<SessionRuntimeIssueSourceV1, string>;

const ATTACHMENT_UNREADABLE_PREVIEW = 'Couldn’t read the attachment. Check that you can open it, then try again.';
const PREPARATION_FAILED_PREVIEW = 'Happier couldn’t get the Agent ready on the Session’s computer. Try again. If it happens again, update or reinstall Happier there.';

/** What a refused message says when nothing more specific is known. */
export const INPUT_REFUSED_PREVIEW = 'This message was not accepted. Change it, then send again.';
/** The same line with the Agent's own reason, for the sender only. */
export function presentRefusedInput(reason: string): string {
  return `This message was not accepted: ${reason.replace(/[.\s]+$/u, '')}. Change it, then send again.`;
}
/** What a message says when the person stopped the turn before the Agent read it. */
export const INPUT_STOPPED_PREVIEW = 'Not sent: the turn was stopped';

/** The way on after a refused model switch, when the Session's Team account only opens new Sessions. */
export const SESSION_TEAM_ACCOUNT_NOT_RESTORED_PREVIEW =
  'This session can’t go back to its Team model. Choose another model, or start a new session with the Team model.';

const ACP_TERMINAL_PREVIEWS: Readonly<Record<string, string>> = Object.freeze({
  acp_stop_refusal: 'The agent refused to answer.',
  acp_stop_max_tokens: AGENT_TURN_OUTPUT_LIMIT_PREVIEW,
  acp_stop_max_turn_requests: 'The agent stopped at its request limit.',
});

export function readAcpTerminalPreview(code: string | number | undefined): string | undefined {
  return typeof code === 'string' && Object.hasOwn(ACP_TERMINAL_PREVIEWS, code) ? ACP_TERMINAL_PREVIEWS[code] : undefined;
}

/** The spend-cap sentence is private turn content, like other native failure reasons. */
export function readSessionSpendLimitPreview(
  source: SessionRuntimeIssueSourceV1,
  cause: SessionRuntimeIssueV1['failureCause'],
): string | undefined {
  return source === 'usage_limit' && readCodexSpendLimitCode(cause?.providerErrorCode) !== undefined
    ? projectNativeTurnFailureReason(cause) : undefined;
}

/** The closed line for an issue without a more specific one. */
export function presentSessionRuntimeIssueSourcePreview(
  source: SessionRuntimeIssueSourceV1,
  failureCause?: Pick<NonNullable<SessionRuntimeIssueV1['failureCause']>, 'httpStatus' | 'phase' | 'providerErrorCode' | 'failureReason' | 'code' | 'preparationCause'>,
  inputRejected?: true,
  usageLimit?: SessionRuntimeIssueV1['usageLimit'],
): string {
  const refusal = readProviderRuntimeRefusalV1({ source, failureCause, inputRejected, usageLimit });
  if (refusal?.kind === 'capacity') return refusal.text;
  if (source === 'dependency_failure') {
    if (failureCause?.code?.startsWith('composer_attachment_resolution_')) return ATTACHMENT_UNREADABLE_PREVIEW;
    if (failureCause?.preparationCause) return PREPARATION_FAILED_PREVIEW;
  }
  if (source === 'agent_session_error' || source === 'agent_status_error') {
    const terminalPreview = failureCause?.phase === 'turn' && readAcpTerminalPreview(failureCause.providerErrorCode);
    if (terminalPreview) return terminalPreview;
    if (failureCause?.phase === 'turn' && failureCause.providerErrorCode === 'claude_empty_provider_response') {
      return 'Claude finished without returning an answer.';
    }
    if (failureCause?.phase === 'turn' && failureCause.providerErrorCode === 'CyberPolicy') {
      return 'This content was flagged for possible cybersecurity risk.';
    }
  }
  if (refusal) return refusal.text;
  if (source === 'usage_limit' && failureCause?.providerErrorCode === 'billing_error') {
    return 'This account has used up its credit. Add credit, then Resume, or use another account.';
  }
  if (source === 'usage_limit' && failureCause?.providerErrorCode === 'FreeUsageLimitError') {
    return 'The free models have reached their limit. Sign in or add a key for this Agent in Settings → Agents, or choose another model.';
  }
  if (inputRejected && (source === 'agent_session_error' || source === 'agent_status_error' || source === 'unknown')) {
    return INPUT_REFUSED_PREVIEW;
  }
  return SESSION_RUNTIME_ISSUE_PREVIEW_BY_SOURCE[source];
}
