import { MACHINE_REMOVE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';
import { API_TOKEN_PRESENT_USER_REFUSAL } from '@happier-dev/protocol/auth/accountApiTokenCredentialV1';
import { isSessionWithoutRequesterSignInCauseV1, SESSION_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import {
  projectActionExecuteFailure,
  projectActionFailureForAgentV1,
  type ActionExecuteResult,
  type ActionFailureCauseV1,
} from '@happier-dev/protocol/actions/actionExecutionResult';
import { readDeploymentInstallationReplacementRefusalV1, readDeploymentRefusalRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { isRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { MACHINE_MANAGE_REQUIRED, MACHINE_MANAGE_REQUIRED_MESSAGE } from '@happier-dev/protocol/machines/machineAccessV1';
import { describeAccountRoleSettingsStartRefusalV1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { ProviderErrorV1Schema } from '@happier-dev/protocol/providers/errors';
import { describeKeyHandoffRefusal } from '@/cli/actions/teamArtifactCustodyText';
import { presentProviderCliRefusal } from '@/providers/lifecycle/presentProviderCliRefusal';
import type { SessionGoalControlFailureV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';

export type CliActionFailure = Readonly<{
  errorCode: string;
  errorMessage?: string;
  requestId?: string;
  candidates?: readonly string[];
  details?: unknown;
  failureCause?: ActionFailureCauseV1;
  effectAttempted?: boolean;
  goalControlFailure?: SessionGoalControlFailureV1;
  automationNotices?: ActionExecuteResult['automationNotices'];
}>;

export type CliActionFailurePresentationOptions = Readonly<{ actionId?: string; reviewStart?: boolean; modelId?: string }>;

/** A Provider refusal carries its cause as a code; say it in the Provider owner's words, with the model that was asked for. */
function describeProviderRefusal(message: string | undefined, errorCode: string | undefined, details: unknown,
  modelId: string | undefined): string | undefined {
  const refusal = isRecord(details) ? ProviderErrorV1Schema.safeParse(details.providerError).data : undefined;
  if (!refusal || (message && message !== errorCode && message !== refusal.code)) return undefined;
  const [summary, recovery] = presentProviderCliRefusal(refusal);
  const asked = modelId && (refusal.action === 'review_compatibility' || refusal.action === 'choose_model')
    ? ` You asked for the model “${modelId}”.` : '';
  return `${summary}${asked} ${recovery}`;
}

/** The Agent itself refused the model once it had started; name the one that was asked for. */
function describeUnofferedModel(details: unknown, modelId: string | undefined): string | undefined {
  const cause = isRecord(details) && isRecord(details.launchError) ? details.launchError.failureCause : undefined;
  return modelId && isRecord(cause) && cause.code === 'native_model_not_selectable'
    ? `The Agent does not offer the model “${modelId}”. Choose another model, then try again.` : undefined;
}

export function resolveActionFailureMessage(
  message: string | undefined,
  failureCause?: ActionFailureCauseV1,
  errorCode?: string,
  details?: unknown,
  options?: CliActionFailurePresentationOptions,
): string | undefined {
  const settings = describeAccountRoleSettingsStartRefusalV1({ errorCode, details, failureCause, reviewStart: options?.reviewStart });
  if (settings) return settings.message;
  if (errorCode === 'session_crew_unavailable') return 'Could not change this Session’s Crew.';
  if (errorCode === 'role_target_unavailable' && (!message || message === errorCode)) {
    return 'The selected Role is no longer available. Choose another Role before starting.';
  }
  if (errorCode === 'role_runs_as_mismatch' && (!message || message === errorCode)) {
    return 'This Role runs as a Session, so it can’t take a background task. Start a Session with it, or choose another Role.';
  }
  if (errorCode === 'workspace_unavailable' && options?.reviewStart && (!message || message === errorCode)) {
    return 'A Review reads changes from a Git repository, and none was found in this Session’s folder.';
  }
  if (errorCode === 'target_unavailable' && isRecord(details) && details.reason === 'profile_unavailable'
    && typeof details.presetId === 'string' && typeof details.presetName === 'string') {
    return `The Preset “${details.presetName}” is unavailable. Choose another setup for this Crew member.`;
  }
  if (errorCode === 'present_user_required' && message !== API_TOKEN_PRESENT_USER_REFUSAL) {
    // Account deletion names the app's own screen: the Home refused it, so there is no request to approve.
    if (isRecord(details) && isRecord(details.home) && typeof details.remedy === 'string') return details.remedy;
    if (options?.actionId === MACHINE_REMOVE_ACTION_ID_V1) {
      return 'Open Machines → Details → Remove machine in the signed-in Happier app.';
    }
    return 'Review and approve this Action in the Happier app.';
  }
  if (errorCode === 'recipient_key_unavailable' && isRecord(details) && details.reason === 'encryption_setup_required') {
    return 'Finish encryption setup on a signed-in device, or use your recovery key with `happier auth recovery-key login`.';
  }
  if (isSessionWithoutRequesterSignInCauseV1(failureCause)) return SESSION_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1;
  if (failureCause?.errorCode === MACHINE_MANAGE_REQUIRED) return MACHINE_MANAGE_REQUIRED_MESSAGE;
  if ((!message || message === errorCode) && errorCode === 'approval_execution_outcome_unknown'
    && isRecord(details) && details.reasonCode === 'credential_scope_denied') {
    return 'Approve this request in the Happier app. A terminal credential cannot approve its own request.';
  }
  // Only an open app can do this Action; its owner says which one the person has to open.
  if (isRecord(details) && details.reason === 'client_unavailable' && isRecord(details.recovery)
    && details.recovery.kind === 'connect_client' && typeof details.recovery.instruction === 'string') {
    return details.recovery.instruction;
  }
  const provider = describeProviderRefusal(message, errorCode, details, options?.modelId);
  if (provider) return provider;
  const model = describeUnofferedModel(details, options?.modelId);
  if (model) return model;
  const handoff = !message || message === errorCode ? describeKeyHandoffRefusal(errorCode, details) : undefined;
  if (handoff) return handoff;
  if (errorCode === 'artifact_encryption_material_unavailable' && (!message || message === errorCode)) {
    return readDeploymentRefusalRecoveryV1(errorCode, details)?.remedy ?? message;
  }
  const replacement = readDeploymentInstallationReplacementRefusalV1(errorCode, details);
  return replacement && (!message || message === errorCode) ? replacement.remedy : message;
}

export function projectCliActionFailure(failure: CliActionFailure, requestId?: string,
  options?: CliActionFailurePresentationOptions): Omit<CliActionFailure, 'errorCode' | 'errorMessage'> & Readonly<{ code: string; message?: string }> {
  const errorMessage = resolveActionFailureMessage(failure.errorMessage, failure.failureCause, failure.errorCode, failure.details, options);
  const projected = projectActionFailureForAgentV1(projectActionExecuteFailure({ ok: false, ...failure,
    error: errorMessage ?? failure.errorCode }, requestId));
  return {
    code: failure.errorCode,
    ...(projected.requestId === undefined ? {} : { requestId: projected.requestId }),
    ...(errorMessage || projected.error !== failure.errorCode ? { message: projected.error } : {}),
    ...(failure.candidates ? { candidates: failure.candidates } : {}),
    ...(projected.details !== undefined ? { details: projected.details } : {}),
    ...(projected.failureCause ? { failureCause: projected.failureCause } : {}),
    ...(projected.effectAttempted !== undefined ? { effectAttempted: projected.effectAttempted } : {}),
    ...(failure.goalControlFailure ? { goalControlFailure: failure.goalControlFailure } : {}),
  };
}
