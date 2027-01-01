import type { EncryptionPolicyRejectionCode } from '@happier-dev/protocol/features/payload/capabilities/encryptionCapabilities';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { MODEL_IMAGE_INPUT_UNSUPPORTED_CODE, type SessionInputAdmissionRejectionCodeV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmissionRejectionV1';
import { SESSION_MACHINE_NOT_SHARED_ERROR_CODE_V1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { PRIVATE_BINARY_STORAGE_UNAVAILABLE_CODE_V1 } from '@happier-dev/protocol/storage/binaryBlobV1';
import type { TranslationKeyNoParams } from '@/text';

/** Run-launch failures and unconfirmed submission outcomes surfaced by the draft or Start Action. */
export type ExecutionRunLaunchFailureCode =
    | 'execution_run_target_changed'
    | 'execution_run_secret_reference_overlay_update_required'
    | 'model_structured_output_unsupported'
    | 'RUNNER_AGENT_SESSION_RUNTIME_SOURCE_MISSING'
    | typeof RPC_ERROR_CODES.OUTCOME_UNKNOWN;

export const terminalInputFailureLabelKeys = {
    host_retired_before_dispatch: 'session.pendingMessages.deliveryBlockedReasons.hostRetiredBeforeDispatch',
    invalid_prompt_text: 'session.pendingMessages.deliveryBlockedReasons.invalidPromptText',
    // The Agent can't change its permission mode while the conversation is open.
    execution_run_permission_intent_unsupported: 'session.pendingMessages.deliveryBlockedReasons.runKeepsPermissionMode',
} satisfies Record<string, TranslationKeyNoParams>;

export type SessionInputFailureCode = SessionInputAdmissionRejectionCodeV1 | ExecutionRunLaunchFailureCode | EncryptionPolicyRejectionCode
    | 'session_attachment_upload_checkpoint_stale' | 'permission_request_not_found' | typeof SESSION_MACHINE_NOT_SHARED_ERROR_CODE_V1;

/**
 * The single code → copy owner for target-admission and Run-launch failures. Producers throw errors
 * carrying `code` (`sync/engine/pending/pendingQueueV2.ts`, the Run draft) and the presentation
 * boundary resolves copy here; a raw snake_case code is never user-facing text.
 */
export const sessionInputFailureLabelKeys = {
    session_input_muted: 'settingsCoordination.inputMuted',
    session_input_invalid: 'session.pendingMessages.admissionRejected.invalid',
    model_not_granted: 'session.pendingMessages.admissionRejected.modelNotGranted',
    permission_mode_not_granted: 'session.pendingMessages.admissionRejected.permissionModeNotGranted',
    session_model_transition_apply_failed: 'session.modelTransitionFailure.title',
    team_credential_binding_not_current: 'session.startFailure.cause.team_credential_binding_not_current',
    session_team_credential_binding_rejected: 'session.startFailure.cause.teamCredential',
    // Only a machine's automatic follow-up carries this; a later turn already took its place.
    session_input_recovery_stale: 'session.pendingMessages.discarded.label',
    // Only a computer handing over a Workflow's result asks this; that result waits for its receiver.
    session_input_workflow_return_not_accepted: 'session.pendingMessages.admissionRejected.targetUnavailable',
    session_input_run_handover_not_accepted: 'session.pendingMessages.admissionRejected.targetUnavailable',
    permission_request_not_found: 'workflows.triggers.row.skippedStale',
    attachment_unavailable: 'files.transfers.failureReasons.sourceUnavailable',
    session_attachment_upload_checkpoint_stale: 'attachments.alerts.uploadGoneBody',
    session_input_archived: 'session.pendingMessages.admissionRejected.archived',
    [SESSION_MACHINE_NOT_SHARED_ERROR_CODE_V1]: 'runPage.machineNotShared',
    session_input_unauthorized: 'session.pendingMessages.admissionRejected.unauthorized',
    session_access_forbidden: 'session.pendingMessages.admissionRejected.steerAccessRequired',
    session_input_target_unavailable: 'session.pendingMessages.admissionRejected.targetUnavailable',
    session_input_machine_binding_unavailable: 'session.pendingMessages.admissionRejected.targetUnavailable',
    session_input_storage_unavailable: 'session.pendingMessages.admissionRejected.storageUnavailable',
    session_input_target_update_required: 'session.pendingMessages.admissionRejected.targetUpdateRequired',
    session_input_cancelled: 'session.pendingMessages.admissionRejected.cancelled',
    session_input_untrusted_assertion: 'session.pendingMessages.admissionRejected.untrustedAssertion',
    session_input_idempotency_conflict: 'session.pendingMessages.admissionRejected.idempotencyConflict',
    session_input_source_authority_mismatch: 'session.pendingMessages.admissionRejected.sourceAuthorityMismatch',
    session_input_permission_ceiling_rejected: 'session.pendingMessages.admissionRejected.permissionCeilingRejected',
    session_input_encryption_mode_mismatch: 'session.pendingMessages.admissionRejected.encryptionModeMismatch',
    session_encryption_mode_mismatch: 'session.pendingMessages.admissionRejected.encryptionModeMismatch',
    storage_policy_requires_e2ee: 'settingsAccount.encryptionRequiredByHome',
    storage_policy_requires_plaintext: 'settingsAccount.encryptionPlainOnlyHome',
    execution_run_target_changed: 'sessionDrafts.executionRunStart.targetChanged',
    execution_run_secret_reference_overlay_update_required: 'sessionDrafts.executionRunStart.secretReferenceOverlayUpdateRequired',
    model_structured_output_unsupported: 'walkthrough.generationFailure.modelUnavailable',
    RUNNER_AGENT_SESSION_RUNTIME_SOURCE_MISSING: 'session.staleRunner.banner.body',
    [RPC_ERROR_CODES.OUTCOME_UNKNOWN]: 'sessionDrafts.executionRunStart.submittedUnknown',
} satisfies Record<SessionInputFailureCode, TranslationKeyNoParams>;

function isSessionInputFailureCode(value: unknown): value is SessionInputFailureCode {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(sessionInputFailureLabelKeys, value);
}

export function createSessionInputFailureError(code: SessionInputFailureCode): Error & { code: SessionInputFailureCode } {
    return Object.assign(new Error(code), { code });
}

/** The copy key for a coded failure, or `null` when the error carries no known code. */
export function getSessionInputFailureLabelKey(error: unknown): TranslationKeyNoParams | null {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
    return isSessionInputFailureCode(code) ? sessionInputFailureLabelKeys[code] : null;
}

/** Copy for a refused picture submission to a Cursor Session hosted by Home. */
export function getHomeSessionPictureFailureLabelKey(code: unknown): TranslationKeyNoParams | null {
    switch (code) {
        case 'session_encryption_mode_mismatch':
        case 'storage_policy_requires_plaintext':
            return 'attachments.alerts.homePictureEncryptionMismatch';
        case 'session_input_picture_invalid':
            return 'attachments.alerts.homePictureInvalid';
        case 'session_input_picture_target_unavailable':
            return 'attachments.alerts.homePictureUploadUnavailable';
        case 'storage_policy_requires_e2ee':
            return sessionInputFailureLabelKeys[code];
        case PRIVATE_BINARY_STORAGE_UNAVAILABLE_CODE_V1:
            return 'artifacts.storageUnavailable';
        default:
            return null;
    }
}

/** The legacy attachment rejection also covers unreadable files. Only this cause calls for a model change. */
export function getModelImageInputFailureLabelKey(issue: SessionRuntimeIssueV1 | undefined): TranslationKeyNoParams | null {
    return issue?.failureCause?.code === MODEL_IMAGE_INPUT_UNSUPPORTED_CODE
        ? 'session.pendingMessages.admissionRejected.modelImageInputUnsupported'
        : null;
}

/** Copy shared by the pending row and runtime issue for a message refused before it reached the Agent. */
export function getTerminalInputFailureLabelKey(code: string | undefined): TranslationKeyNoParams | null {
    if (code === 'host_retired_before_dispatch' || code === 'invalid_prompt_text'
        || code === 'execution_run_permission_intent_unsupported') {
        return terminalInputFailureLabelKeys[code];
    }
    return null;
}
