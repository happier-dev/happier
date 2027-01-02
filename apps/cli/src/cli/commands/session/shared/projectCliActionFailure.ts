import { PROFILE_UPGRADE_REQUIRED_V1 } from '@happier-dev/protocol/workflows/workflowTargetUnavailableReasonV1';
import { stripVTControlCharacters } from 'node:util';
import { EXECUTION_RUN_START_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_OPEN_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1, isExecutionRunStartActionIdV1, isIntentRunStartActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import { normalizeSpawnSessionErrorDetail, readSpawnSessionRefusalCode } from '@happier-dev/protocol/spawnSession';
import { MACHINE_REMOVE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';
import { API_TOKEN_PRESENT_USER_REFUSAL } from '@happier-dev/protocol/auth/accountApiTokenCredentialV1';
import { isSessionWithoutRequesterSignInCauseV1, SESSION_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import {
  APPROVAL_NOT_SUPPORTED_REASONS_V1,
  projectActionExecuteFailure,
  projectActionFailureForAgentV1,
  type ActionExecuteResult,
  type ActionFailureCauseV1,
} from '@happier-dev/protocol/actions/actionExecutionResult';
import { HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1 } from '@happier-dev/protocol/home/governance/accounts';
import { HomeMtlsMappingReviewV1Schema } from '@happier-dev/protocol/home/governance/mtlsMappingReviewV1';
import { isDeploymentTelemetryNotSetUpV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { readDeploymentInstallationReplacementRefusalV1, readDeploymentRefusalRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { DEPLOYMENT_VERSION_ORIGIN_UNVERIFIED_REASON_V1 } from '@happier-dev/protocol/deployments/deploymentVersionRefusalsV1';
import { SESSION_MODEL_CHOICE_BY_OWNER_MESSAGE_V1, SESSION_MODEL_CHOICE_BY_OWNER_V1 } from '@happier-dev/protocol/sessions/control/modelTransitionV1';
import { ActionInputIssueSchema } from '@happier-dev/protocol/actions/executor/actionInputValidation';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { isRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { MachineAvailabilityDiagnosticV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { formatOfflineActionMachineMessage } from '@/api/machine/formatOfflineActionMachineMessage';
import { MACHINE_MANAGE_REQUIRED, MACHINE_MANAGE_REQUIRED_MESSAGE } from '@happier-dev/protocol/machines/machineAccessV1';
import { CONCURRENT_COMPUTER_LIMIT_REACHED } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import { managedWakeFailureEnglish, readManagedWakeFailureCopyKind } from '@happier-dev/protocol/machines/managed/managedWakeFailureCopy';
import { SESSION_ROLE_SET_ACTION_ID_V1 } from '@happier-dev/protocol/prompts/roles/roleActionIdsV1';
import { describeAccountRoleSettingsStartRefusalV1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { WORKFLOW_OPERATION_PROBLEM_COPY_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { describeKeyHandoffRefusal } from '@/cli/actions/teamArtifactCustodyText';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { describeUnreachableHome } from '@/session/actions/localSessionControl';
import { describeSessionIdLookupFailure } from '@/session/query/sessionIdPrefixScanBudget';
import { describeHomeCertificateActionFailure } from '@/server/homeClientCertificateFiles';
import { describeProviderRefusalV1, readProviderRefusalV1 } from '@happier-dev/protocol/providers/refusalTextV1';
import { PROVIDER_CONNECTION_ACTION_ID_BY_OPERATION_V1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { readSessionRuntimeFailureCause } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { SessionGoalControlFailureV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import { describeDirectSharedSignInRefusal, describeTeamCredentialRefusal } from './teamCredentialRefusalText';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';
import { formatHomeSignInAgain } from '@/auth/formatHomeSignInAgain';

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

export type CliActionFailurePresentationOptions = Readonly<{
  actionId?: string;
  reviewStart?: boolean;
  modelId?: string;
  serverApiUrl?: string;
  serverId?: string;
}>;

/** The Agent itself refused the model once it had started; name the one that was asked for. */
function describeUnofferedModel(details: unknown, modelId: string | undefined): string | undefined {
  const cause = isRecord(details) && isRecord(details.launchError) ? details.launchError.failureCause : undefined;
  return modelId && isRecord(cause) && cause.code === 'native_model_not_selectable'
    ? `The Agent does not offer the model “${modelId}”. Choose another model, then try again.` : undefined;
}

const CERTIFICATE_REVIEW_REASONS = {
  relink_required: 'must connect their certificate again',
  collision: 'shares this certificate name with another Account',
  last_login: 'has no other way to sign in',
  team_required: 'needs it for a Team',
} as const;

/** Changing how certificates are recognised needs a review first; say who is affected and how to see the rest or go on. */
function describeCertificateMappingReview(details: unknown): string | undefined {
  const review = HomeMtlsMappingReviewV1Schema.safeParse(details).data;
  if (!review) return undefined;
  const { counts, items, nextCursor } = review.impact;
  const displayedItems = items.slice(0, HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1);
  const cursor = displayedItems.length < items.length ? displayedItems.at(-1)?.accountId : nextCursor;
  const name = (value: string) => stripVTControlCharacters(value).replace(/\p{Cc}+/gu, ' ');
  return [
    `Nothing was saved. This changes how certificates are recognised: ${counts.automatic} move along, `
      + `${counts.needsAttention} need attention, ${counts.blocked} blocked.`,
    ...displayedItems.map(item => `  ${name(item.displayName ?? item.accountId)}: ${item.reason ? CERTIFICATE_REVIEW_REASONS[item.reason] : 'moves along'}`),
    ...(review.impact.teamRequiresCertificate ? ['  A Team accepts certificate sign-in only; it blocks this change.'] : []),
    ...(cursor ? [`To see more, repeat the command with --mtls-mapping-cursor ${cursor}`] : []),
    review.confirmation ? `To save it, repeat the command with --mtls-mapping-confirmation ${review.confirmation}`
      : 'Resolve the listed links, then repeat the command.',
  ].join('\n');
}

/** Home refused because no registered computer holds this terminal's sign-in: starting the daemon registers this one. */
export function describeUnregisteredComputerRefusal(details: unknown): string | undefined {
  return isRecord(details) && details.unregisteredComputer === true
    ? `Your Account limits which computers agents can use, and this computer isn’t registered yet. Run \`${readCliToolName()} daemon start\` to register this computer, then try again.`
    : undefined;
}

export const PROVIDER_ENABLE_FROM_OWN_ACCOUNT_MESSAGE =
  'Enable this connection in Settings > Providers in the Happier app or from the CLI on your own computer.';

export function resolveActionFailureMessage(
  message: string | undefined,
  failureCause?: ActionFailureCauseV1,
  errorCode?: string,
  details?: unknown,
  options?: CliActionFailurePresentationOptions,
): string | undefined {
  const spawnDetail = isRecord(details) ? normalizeSpawnSessionErrorDetail(details.errorDetail) : undefined;
  if (spawnDetail?.kind === 'session_creation_team_credential_refused') {
    const teamLaunchRefusal = describeTeamCredentialRefusal(readSpawnSessionRefusalCode(spawnDetail), spawnDetail);
    if (teamLaunchRefusal) return teamLaunchRefusal;
  }
  const launchCode = isRecord(details) && isRecord(details.launchError) ? details.launchError.code : undefined;
  const sharedSignIn = describeDirectSharedSignInRefusal(launchCode)
    ?? describeDirectSharedSignInRefusal(readSpawnSessionRefusalCode(spawnDetail))
    ?? describeDirectSharedSignInRefusal(failureCause?.errorCode)
    ?? describeDirectSharedSignInRefusal(errorCode);
  if (sharedSignIn) return sharedSignIn;
  switch (readManagedWakeFailureCopyKind(failureCause)) {
    case 'startFailed':
      return managedWakeFailureEnglish.startFailed();
    case 'controllerUnavailable':
      return managedWakeFailureEnglish.controllerUnavailable;
  }
  if (failureCause?.phase === 'home.authorization.mint' && failureCause.errorCode === 'client-upgrade-required') {
    return 'This CLI does not understand this Home’s answer. Update the Happier CLI, then try again. If it is already up to date, the Home needs an update.';
  }
  if (failureCause?.httpStatus === 401
    && (errorCode === 'not_authenticated' || (errorCode === 'invalid_token' && failureCause.phase === 'dispatch'))) {
    return formatHomeSignInAgain(readCliToolName());
  }
  const sessionLookup = describeSessionIdLookupFailure(errorCode);
  if (sessionLookup) return sessionLookup;
  const serverId = options?.serverId ?? (
    options?.serverApiUrl === undefined && configuration.activeHomeIsSaved && !configuration.unboundHomeAddress
      ? configuration.activeServerId
      : undefined
  );
  const certificate = describeHomeCertificateActionFailure(failureCause, serverId);
  if (certificate) return certificate;
  if (errorCode === 'server_unreachable' && (!message || message === errorCode
    || /^Home identity probe failed: (?:network|timeout)$/u.test(message))) return describeUnreachableHome(options?.serverApiUrl ?? resolveServerHttpBaseUrl());
  const settings = describeAccountRoleSettingsStartRefusalV1({ errorCode, details, failureCause, reviewStart: options?.reviewStart });
  if (settings) return settings.message;
  const unregisteredComputer = describeUnregisteredComputerRefusal(details);
  if (unregisteredComputer) return unregisteredComputer;
  if (errorCode === 'invalid_parameters' && (!message || message === errorCode)
    && parseQualifiedPluginActionId(options?.actionId) && isRecord(details) && Array.isArray(details.issues)
    && details.issues.some(entry => {
      const issue = ActionInputIssueSchema.safeParse(entry).data;
      return issue?.code === 'unknown_action' && issue.path.length === 1 && issue.path[0] === 'id';
    })) {
    return 'No plugin on that computer offers this Action. Check the Action’s name and where the plugin is installed.';
  }
  if (failureCause && 'nativeErrorReason' in failureCause && failureCause.nativeErrorReason === 'disabled_by_settings'
    && (!message || message === errorCode)) return 'This is turned off under Settings → Actions, so nothing was done.';
  if (errorCode === 'server_unreachable' && (!message || message === errorCode)) return 'Home could not be reached. Try again when Home is available.';
  if (errorCode === 'project_setup_step_failed' && (!message || message === errorCode)) return 'A project Setup step failed.';
  if (errorCode === 'home_sign_in_address_missing') return WORKFLOW_OPERATION_PROBLEM_COPY_V1[errorCode].text;
  if (errorCode === 'home_mtls_mapping_review') return describeCertificateMappingReview(details) ?? message;
  if (errorCode === CONCURRENT_COMPUTER_LIMIT_REACHED) {
    return 'You’ve reached the limit for cloud computers running at the same time. Stop one and try again.';
  }
  if (errorCode === 'session_crew_unavailable') return 'Could not change this Session’s Crew.';
  if (errorCode === SESSION_MODEL_CHOICE_BY_OWNER_V1) return SESSION_MODEL_CHOICE_BY_OWNER_MESSAGE_V1;
  if (errorCode === 'session_model_not_saved') return 'The Session uses this model until it ends, but the choice isn’t saved. Only the owner of the Session can save it.';
  if (errorCode === 'session_role_not_saved') return 'Could not save the Role of this Session. Only its owner can, from the app or their own terminal.';
  if (errorCode === 'role_target_unavailable' && (!message || message === errorCode)) {
    return options?.actionId === SESSION_ROLE_SET_ACTION_ID_V1
      ? 'If you saved this Role after the Session began, start a new Session or choose another Role.'
      : 'The selected Role is no longer available. Choose another Role before starting.';
  }
  if (errorCode === 'role_runs_as_mismatch' && (!message || message === errorCode)) {
    return 'This Role runs as a Session, so it can’t take a background task. Start a Session with it, or choose another Role.';
  }
  if (errorCode === 'workspace_unavailable' && options?.reviewStart && (!message || message === errorCode)) {
    return 'A Review reads changes from a Git repository, and none was found in this Session’s folder.';
  }
  if (options?.actionId === EXECUTION_RUN_START_ACTION_ID_V1
    && errorCode === 'encryption_material_unavailable' && (!message || message === errorCode)) {
    return 'Session encryption material is unavailable';
  }
  if (options?.actionId === EXECUTION_RUN_START_ACTION_ID_V1
    && errorCode === 'target_not_local' && isRecord(details) && details.phase === 'target_session_locality'
    && (!message || message === errorCode)) {
    return 'This Run has to start on the computer of its Session. Start it from the Session in Happier.';
  }
  if (errorCode === 'target_unavailable' && (!message || message === errorCode)
    && MachineAvailabilityDiagnosticV1Schema.safeParse(isRecord(details) ? details.diagnostic ?? details : details).data?.reason === 'machine_offline') {
    return formatOfflineActionMachineMessage();
  }
  if (errorCode === 'target_unavailable' && isRecord(details) && details.reason === 'profile_unavailable'
    && details.errorCode !== PROFILE_UPGRADE_REQUIRED_V1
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
    return `Finish encryption setup on a signed-in device, or use your recovery key with \`${readCliToolName()} auth recovery-key login\`.`;
  }
  if (isSessionWithoutRequesterSignInCauseV1(failureCause)) {
    if (options?.actionId === PROVIDER_CONNECTION_ACTION_ID_BY_OPERATION_V1.setEnabled) return PROVIDER_ENABLE_FROM_OWN_ACCOUNT_MESSAGE;
    return message && message !== errorCode ? message : SESSION_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1;
  }
  if (errorCode === 'approvals_not_supported' && failureCause && 'nativeErrorReason' in failureCause
    && failureCause.nativeErrorReason === APPROVAL_NOT_SUPPORTED_REASONS_V1.requesterSignInRequired) {
    return 'This needs an approval, and that Machine can’t ask you for one. Do it in the Happier app, signed in to your Account.';
  }
  if (failureCause && 'nativeErrorReason' in failureCause && failureCause.nativeErrorReason === 'no_controller') {
    return 'This computer is paused, and only one of your devices can start it. Start it on its page in the Happier app, then try again.';
  }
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
  if (options?.actionId === SESSION_OPEN_ACTION_ID_V1 || options?.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1) {
    const detailCode = readSpawnSessionRefusalCode(spawnDetail);
    const diagnostics = isRecord(details) && isRecord(details.failureCause) ? details.failureCause : null;
    if ([errorCode, failureCause?.errorCode, detailCode, diagnostics?.errorCode].includes('AGENT_RESUME_PROVIDER_STATE_MISSING')) {
      return 'The Agent could not reopen this conversation. Open this Session in the Happier app and choose Continue with history.';
    }
  }
  if (errorCode === 'usage_limit' || errorCode === 'spawn_failed') {
    const cause = readSessionRuntimeFailureCause(errorCode === 'usage_limit' ? { details }
      : isRecord(details) ? details.launchError : undefined);
    if (cause?.code === 'usage_limit' && cause.phase === 'client_start') {
      const reset = new Date(cause.resetAtMs ?? NaN);
      const time = Number.isFinite(reset.getTime())
        ? reset.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : null;
      return time ? `The selected pool has reached its usage limits. Try again after ${time}.`
        : 'The selected pool has reached its usage limits.';
    }
  }
  const provider = readProviderRefusalV1({ error: message, errorCode, details });
  if (provider) return describeProviderRefusalV1(provider, options?.modelId, { cliOwnComputer: true });
  const model = describeUnofferedModel(details, options?.modelId);
  if (model) return model;
  const handoff = !message || message === errorCode ? describeKeyHandoffRefusal(errorCode, details) : undefined;
  if (handoff) return handoff;
  const teamCredential = !message || message === errorCode ? describeTeamCredentialRefusal(errorCode, details) : undefined;
  if (teamCredential) return teamCredential;
  if (errorCode === 'artifact_encryption_material_unavailable' && (!message || message === errorCode)) {
    return readDeploymentRefusalRecoveryV1(errorCode, details)?.remedy ?? message;
  }
  if ((!message || message === errorCode) && errorCode === 'deployment_access_denied'
    && isRecord(details) && details.reason === DEPLOYMENT_VERSION_ORIGIN_UNVERIFIED_REASON_V1) {
    return readDeploymentRefusalRecoveryV1(errorCode, details)?.remedy ?? message;
  }
  if (isDeploymentTelemetryNotSetUpV1(errorCode, details) && (!message || message === errorCode)
    && typeof details === 'object' && details !== null && 'remedy' in details && typeof details.remedy === 'string') return details.remedy;
  const startsRun = options?.actionId !== undefined
    && (isExecutionRunStartActionIdV1(options.actionId) || isIntentRunStartActionIdV1(options.actionId));
  if ((startsRun || options?.actionId === WORKFLOW_RUN_START_ACTION_ID_V1)
    && errorCode === 'requester_account_material_unavailable' && (!message || message === errorCode)) {
    const projected = projectActionFailureForAgentV1({ ok: false, errorCode, error: errorCode, failureCause });
    if (projected.error !== errorCode) return projected.error;
    return startsRun ? "This Run can't start from here. Start it from the Session in the Happier app."
      : WORKFLOW_OPERATION_PROBLEM_COPY_V1[errorCode].text;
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
