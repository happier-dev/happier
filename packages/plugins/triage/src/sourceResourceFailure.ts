import { PluginError } from '@happier-dev/plugin-sdk';
import { TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1 } from '@happier-dev/plugin-sdk/protocol';
import type { TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';

export const TRIAGE_EXACT_READ_CONTENT_WITHHELD_MESSAGE_V1 = 'Entry content is not available on this computer.';
export function triageExactReadContentWithheldError(reason: typeof TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1): PluginError {
  return new PluginError({ code: reason, message: TRIAGE_EXACT_READ_CONTENT_WITHHELD_MESSAGE_V1, retryable: false, effectAttempted: false });
}

export const TRIAGE_ENTRY_ABSENT_V1 = {
  code: 'entryAbsent', message: 'This entry is no longer at the source.', effectAttempted: false,
} as const;

export function disconnectedSource() {
  return {
    kind: 'unavailable',
    code: 'sourceUnavailable',
    remedy: 'Connect the repository in PRs & Issues, then try the pull request again.',
  } as const;
}

export function disconnectedSourceError(): PluginError {
  const refused = disconnectedSource();
  return new PluginError({
    code: refused.code, message: refused.remedy, effectAttempted: false, details: refused,
  });
}

export function isTriageTrackerAccessRefusedV1(failure: TriageSourceFailureV1 | undefined): boolean {
  return failure?.class === 'authentication' || failure?.class === 'permission';
}

export function classifyTriageReadRefusalV1(
  code: string | undefined,
  failure?: TriageSourceFailureV1,
): 'absent' | 'access' | 'contentWithheld' | undefined {
  switch (code) {
    case TRIAGE_ENTRY_ABSENT_V1.code:
    case 'task_not_found':
    case 'task_deleted':
      return 'absent';
    case TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1:
      return 'contentWithheld';
    case 'task_access_denied':
    case 'task_access_forbidden':
    case 'task_scope_mismatch':
    case 'task_content_unavailable':
    case 'signed_out':
    case 'action_home_signed_out':
    case 'deployment_access_denied':
      return 'access';
    default:
      return isTriageTrackerAccessRefusedV1(failure) ? 'access' : undefined;
  }
}

export function isTriageReadTransportFailureV1(code: string | undefined): boolean {
  return code === 'server_unreachable' || code === 'home_unreachable'
    || code === 'endpoint_offline' || code === 'transport_unavailable';
}

export function isRetryableTriageSourceFailureV1(failure: TriageSourceFailureV1): boolean {
  return failure.class === 'transient' || failure.class === 'rateLimit';
}

export function sourceResourceReadError(failure: TriageSourceFailureV1): PluginError {
  const remedy = failure.class === 'authentication'
    ? 'Reconnect the source account in PRs & Issues, then try the pull request again.' : undefined;
  return new PluginError({
    code: failure.code, effectAttempted: false, details: failure,
    message: [remedy, failure.detail].filter(Boolean).join(' ')
      || 'The pull request could not be read from its connected source.',
  });
}
