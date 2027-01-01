import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_CREATION_HOME_REFUSAL_PHASE, SESSION_MANAGED_TARGET_BUSY_CODE, SPAWN_SESSION_ERROR_DETAIL_KINDS, SessionCreationTerminalSpawnErrorDetailSchema } from '@happier-dev/protocol/spawnSession';
import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import type { SessionCreationTerminalSpawnErrorDetail } from '@happier-dev/protocol';
import { readSessionRuntimeIssueCode } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { SessionManagerRefusalV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';

import { isSessionCreationCorrespondenceConflictError } from './sessionCreationCorrespondenceConflictError';
import {
  SessionInitialAccessEnvelopeHostError,
  SessionInitialAccessServerError,
  SessionInitialAccessUpdateRequiredError,
  SessionTeamCredentialBindingRejectedError,
} from './sessionCreationInitialAccess';
import { isSessionCreationPlacementError } from './sessionCreationPlacementError';
import { SessionCreationInitialTriggerError } from './sessionCreationInitialTriggerError';
import { AccountEncryptionCurrentnessUnavailableError } from '../client/accountEncryptionCurrentness';
import { classifyServerEndpointError } from '../client/classifyServerEndpointError';
import { HttpStatusError } from '../client/httpStatusError';

export class SessionCreationManagerRefusedError extends Error {
  constructor(readonly refusal: SessionManagerRefusalV1) {
    super(refusal.error);
  }
}

/** A refusal observed in the Home's response to the Session creation request. */
export class SessionCreationHomeRefusalError extends HttpStatusError {
  constructor(
    status: number,
    readonly code: string,
    message = `Failed to get or create session: ${code}`,
  ) {
    super(status, message, code);
  }
}

const accountRecipientRefusalMessages: Record<AccountRecipientKeyUnavailableError['reason'], string> = {
  encryption_setup_required: 'Finish setting up Account encryption before starting a Session.',
  encryption_inconsistent: 'This sign-in could not verify the current Account encryption key.',
  plain_account: 'This Account uses plaintext storage and has no encryption recipient key.',
  update_required: 'Update Happier to use the current Account encryption key.',
};

/**
 * The exact no-effect refusal a Session create-or-load failure carries to a
 * daemon spawn waiter, or null for a failure without a recognized refusal.
 */
export function readSessionCreationTerminalSpawnErrorDetail(
  error: unknown,
): SessionCreationTerminalSpawnErrorDetail | null {
  if (error instanceof AccountRecipientKeyUnavailableError) {
    return {
      kind: SPAWN_SESSION_ERROR_DETAIL_KINDS.LAUNCH_ERROR,
      code: error.code,
      message: accountRecipientRefusalMessages[error.reason],
      accountRecipientRefusal: { reason: error.reason },
    };
  }
  if (error instanceof AccountEncryptionCurrentnessUnavailableError) {
    const failure = classifyServerEndpointError(error);
    return {
      kind: 'session_creation_currentness_unavailable', code: 'currentness_unavailable',
      reason: failure.kind === 'timeout' || failure.kind === 'network' ? failure.kind
        : failure.statusCode !== undefined ? 'http_error' : 'invalid_response',
      retryable: failure.retryable,
      ...(failure.statusCode !== undefined ? { statusCode: failure.statusCode } : {}),
    };
  }
  if (isSessionCreationPlacementError(error)) {
    return { kind: 'session_creation_organization_invalid', code: 'organization_invalid' };
  }
  if (isSessionCreationCorrespondenceConflictError(error)) {
    return { kind: 'session_creation_correspondence_conflict', code: 'creation_conflict' };
  }
  if (error instanceof HttpStatusError && 'code' in error) {
    if (error.code === SESSION_MANAGED_TARGET_BUSY_CODE) {
      return { kind: SPAWN_SESSION_ERROR_DETAIL_KINDS.SESSION_CREATION_MANAGED_TARGET_BUSY, code: error.code };
    }
    if (error.response.status === 409 && (error.code === SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE
      || error.code === 'discussion_participant_launch_unavailable')) {
      return { kind: SPAWN_SESSION_ERROR_DETAIL_KINDS.LAUNCH_ERROR, code: error.code, message: error.message };
    }
  }
  if (error instanceof SessionCreationHomeRefusalError) {
    return {
      kind: SPAWN_SESSION_ERROR_DETAIL_KINDS.LAUNCH_ERROR,
      code: error.code,
      message: error.message,
      failureCause: {
        phase: 'client_start',
        failureReason: 'unknown',
        code: readSessionRuntimeIssueCode(error.code) ?? undefined,
        httpStatus: error.response.status,
        retryable: false,
        actionCause: projectActionFailureCauseV1(error, SESSION_CREATION_HOME_REFUSAL_PHASE, { allowUnknownErrorCode: true }),
      },
    };
  }
  if (error instanceof SessionCreationManagerRefusedError) {
    return { kind: SPAWN_SESSION_ERROR_DETAIL_KINDS.SESSION_CREATION_MANAGER_REFUSED, refusal: error.refusal };
  }
  if (error instanceof SessionTeamCredentialBindingRejectedError) {
    return { kind: SPAWN_SESSION_ERROR_DETAIL_KINDS.SESSION_CREATION_TEAM_CREDENTIAL_REFUSED,
      code: error.code, reason: error.reason };
  }
  if (error instanceof SessionInitialAccessServerError) {
    return { kind: 'session_creation_access_refused', code: error.code };
  }
  if (error instanceof SessionInitialAccessEnvelopeHostError && error.code === 'session_access_subject_ineligible') {
    return { kind: 'session_creation_access_refused', code: 'session_access_subject_ineligible' };
  }
  if (error instanceof SessionCreationInitialTriggerError) {
    return { kind: 'session_creation_initial_trigger_refused', code: error.code };
  }
  if (error instanceof SessionInitialAccessUpdateRequiredError) {
    return SessionCreationTerminalSpawnErrorDetailSchema.safeParse(error.details).data ?? null;
  }
  return null;
}
