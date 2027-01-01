/**
 * Plugin-local GitLab failure → public source failure.
 *
 * GitLab produces the canonical source failure shape, including issued request
 * identity and provider retry evidence.
 */

import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/plugin-sdk/connected-accounts';
import type { TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';
import type { TriageSourceAccountListingFailureReasonV1 } from '@happier-dev/triage-sources/runtime';

import type { GitlabFailure } from './types.js';

export function projectGitlabAccountListingReconnectFailure(
  reason: TriageSourceAccountListingFailureReasonV1,
  error: unknown,
): GitlabFailure | undefined {
  const code = CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired;
  if (reason !== 'failed' || typeof error !== 'object' || error === null || !('code' in error) || error.code !== code) {
    return undefined;
  }
  return { class: 'authentication', code, detail: 'The configured GitLab account must be reconnected.' };
}

/**
 * `retryNotBeforeMs` survives only when GitLab supplied its own deadline. This
 * mapper never invents one, and no successful result arm can carry it.
 */
export function projectGitlabSourceFailure(failure: GitlabFailure): TriageSourceFailureV1 {
  return failure;
}
