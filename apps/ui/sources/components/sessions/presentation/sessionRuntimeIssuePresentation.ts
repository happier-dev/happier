import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { EncryptionPolicyRejectionCodeSchema } from '@happier-dev/protocol/features/payload/capabilities/encryptionCapabilities';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isUnreadableAccountPluginIntentCauseV1 } from '@happier-dev/protocol/plugins/availability/v1';
import { CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { SESSION_CONNECTED_ACCOUNT_NEW_SESSION_REQUIRED } from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import { formatResetAtTime } from '@/utils/time/formatResetAtTime';
import { readCodexSpendLimitCode } from '@happier-dev/protocol/agents/codex/spendLimit';
import { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED } from '@happier-dev/protocol/account/encryptionMode';
import { DIRECT_SHARED_SIGN_IN_ACCESS_REMOVED_V1, isDirectSharedSignInWaitCodeV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { PAIRING_CONTENT_RELINK_REQUIRED } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { MachineTargetNotCurrentReasonV1Schema } from '@happier-dev/protocol/machines/machineTargetNotCurrentReasonV1';
import { readSpawnSessionRefusalCode, SPAWN_SESSION_ERROR_CODES, type SpawnSessionErrorDetail } from '@happier-dev/protocol/spawnSession';
import {
    ACP_MCP_STARTUP_TIMEOUT,
    CLOUD_MESSAGE_REFUSED,
    COMPOSER_ATTACHMENT_REQUESTER_ACCOUNT_UNAVAILABLE_CODE,
    CONNECTED_SERVICE_BINDING_UNSUPPORTED,
    AGENT_STARTUP_FAILURE_PREVIEWS,
    AGENT_TURN_OUTPUT_LIMIT,
    SESSION_WORKSPACE_FAILURE_PREVIEWS,
    type SessionWorkspaceFailureCodeV1,
    readAgentStartupFailureCode,
    readProviderConnectionLostPreview,
    readRequesterSessionRuntimeRefusalCode,
    readSessionRuntimeIssueNativeAuthAgentId,
    readSessionPreparationFailureCode,
    readSessionStartupConfigurationRefusalPreview,
    isAgentIsolationLaunchMaterialFailureCode,
    isComposerAttachmentResolutionIssue,
    readComposerAttachmentPluginRepairCode,
    type SessionRuntimeIssueV1,
} from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { INPUT_STOPPED_BEFORE_READ } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { SESSION_CLOUD_ANSWER_SAVE_FAILED_TURN_ISSUE_CODE, SESSION_CLOUD_DISCONNECTED_TURN_ISSUE_CODE, SESSION_HOST_LOST_TURN_ISSUE_CODE } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { isCloudRuntimeDescriptor, readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import {
    ProviderBrokerAdmissionFailureCodeV1Schema,
    type ProviderBrokerAdmissionFailureCodeV1,
} from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { REASONING_EFFORT_NOT_ALLOWED } from '@happier-dev/protocol/providers/catalog/reasoningEffort';

import { readVisitorFailureCode, VISITOR_FAILURE_COPY } from './visitorRuntimeIssue';
import { getSessionInputFailureLabelKey, getTerminalInputFailureLabelKey } from '../pending/sessionInputFailureLabel';
import { presentSessionAgentAuthRequired } from './sessionAgentAuthRequiredPresentation';
import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { t } from '@/text';
import type { TranslationKeyNoParams } from '@/text/i18n';
import { KEEP_ENCRYPTION_KEYS_COMMAND } from '@/sync/domains/machines/machineDaemonRpcErrors';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { describeManagedAcquisitionRefusal } from '@/sync/ops/actions/managedAcquisitionFailureCopy';
import { teamCredentialReconnectPresentation, teamCredentialShareRefusalForMember } from '@/components/settings/teams/credentials/sourceHealthPresentation';
import { resourceStateLabel } from '@/components/settings/teams/credentials/readinessPresentation';
import { formatLimitReset } from '@/utils/datetime/formatLimitReset';
import { nowServerMs } from '@/sync/runtime/time';
import { createProviderErrorV1, ProviderErrorCodeV1Schema, type ProviderErrorCodeV1, type ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { isPendingActivationTeamModelFailureReasonV1, type PendingActivationFailureDetailsV1 } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import { isProviderRuntimeCapacityFailureV1, readProviderRuntimeRefusalV1 } from '@happier-dev/protocol/providers/refusalTextV1';
import { presentProviderError, PROVIDER_CREDIT_REQUIRED_DESCRIPTION_KEY } from '@/providers/connection/errorPresentation';
import { describeAgentReadinessCause } from '@/components/sessions/model/sessionReadinessPresentation';
import { readSessionModelTransitionFailureStatus, type SessionModelTransitionFailureStatusV1 } from '@happier-dev/protocol/sessions/control/modelTransitionV1';
import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';
import { EXECUTION_RUN_OWN_AGENT_UNAVAILABLE, EXECUTION_RUN_TOOL_REFUSED, ExecutionRunErrorSchema, type ExecutionRunError, type ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { readHappierActionToolPayload } from '@happier-dev/protocol/actions/happierActionToolResult';
import type { SessionProviderBindingMetadataV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { SessionTeamCredentialBindingMutationRejectionV1Schema, type SessionTeamCredentialBindingRejectionV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingV1';
import { readTeamCredentialRefusalCodeV1, SessionTeamCredentialBindingRejectionV1Schema, teamCredentialRefusalCodeV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { presentProviderConnectionSnapshotSourceLabel } from '@/providers/connection/presentation';
import type { ProviderConnectionReviewRecovery } from '@/providers/connection/recovery';

/** Closed spawn refusals retain the same availability vocabulary as the Machine inventory. */
export function readSessionAgentAvailabilityFailure(code: unknown): 'needsSignIn' | 'notInstalled' | null {
    if (code === SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT) return 'needsSignIn';
    if (code === SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING) return 'notInstalled';
    return null;
}

function resolveSessionConnectedServiceAuthSwitchErrorMessageKey(
    errorCode: string | undefined,
): TranslationKeyNoParams {
    switch (errorCode) {
        case 'provider_state_sharing_required':
            return 'connectedServices.authSwitch.errors.providerStateSharingRequired';
        case 'group_generation_conflict':
            return 'connectedServices.authSwitch.errors.groupGenerationConflict';
        case 'not_group_selection':
            return 'connectedServices.authSwitch.errors.notGroupSelection';
        case 'connected_service_required':
            return 'connectedServices.authSwitch.errors.connectedServiceRequired';
        case 'profile_action_required':
            return 'connectedServices.authSwitch.errors.profileActionRequired';
        case 'provider_state_sharing_unavailable':
            return 'connectedServices.authSwitch.errors.providerStateSharingUnavailable';
        case 'profile_disconnected':
            return 'connectedServices.authSwitch.errors.profileDisconnected';
        case 'profile_missing':
            return 'connectedServices.authSwitch.errors.profileMissing';
        case 'group_missing':
            return 'connectedServices.authSwitch.errors.groupMissing';
        case 'metadata_update_failed':
            return 'connectedServices.authSwitch.errors.metadataUpdateFailed';
        case 'restart_failed':
            return 'connectedServices.authSwitch.errors.restartFailed';
        case 'restart_disallowed_by_execution_policy':
            return 'connectedServices.authSwitch.errors.restartDisallowedByExecutionPolicy';
        case 'hot_apply_failed':
            return 'connectedServices.authSwitch.errors.hotApplyFailed';
        case 'provider_account_adoption_mismatch':
        case 'post_switch_verification_failed':
            return 'connectedServices.authSwitch.switchFailed';
        case 'agent_mismatch':
            return 'connectedServices.authSwitch.errors.agentMismatch';
        case 'session_not_found':
            return 'connectedServices.authSwitch.errors.sessionNotFound';
        case 'unsupported_service':
            return 'connectedServices.authSwitch.errors.unsupportedService';
        default:
            return 'connectedServices.authSwitch.switchFailed';
    }
}

export function presentSessionAuthSwitchFailure(errorCode: string | undefined): string {
    if (isSessionSharedModelAccessRemoved(errorCode)) return presentSessionTeamCredentialBindingRejection('access_removed');
    if (errorCode === CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED) {
        return t('session.startFailure.cause.connected_account_own_machine_required');
    }
    // Says what to do next in full, so no code stands behind it.
    if (errorCode === SESSION_CONNECTED_ACCOUNT_NEW_SESSION_REQUIRED) return t('connectedServices.authSwitch.errors.newSessionRequired');
    const messageKey = resolveSessionConnectedServiceAuthSwitchErrorMessageKey(errorCode);
    const message = messageKey === 'connectedServices.authSwitch.switchFailed'
        ? `${t(messageKey)}\n\n${t('connectedServices.diagnostics.body.default')}`
        : t(messageKey);
    if (messageKey === 'connectedServices.authSwitch.errors.restartDisallowedByExecutionPolicy') return message;
    return errorCode ? t('errors.errorWithCode', { message, code: errorCode }) : message;
}

function isTeamCredentialRefusal(code: string): code is ProviderBrokerAdmissionFailureCodeV1 {
    return ProviderBrokerAdmissionFailureCodeV1Schema.safeParse(code).success;
}

const SHARED_MODEL_ACCESS_REMOVED = teamCredentialRefusalCodeV1('access_removed');

function isBrokerWithdrawalReason(reason: unknown): boolean {
    return reason === 'access_removed' || reason === 'resource_forbidden';
}

/** The closed withdrawal carried by a Session failure, including the code-only projection in shared history. */
export function isSessionSharedModelAccessRemoved(
    code: unknown,
    issue?: Partial<Pick<SessionRuntimeIssueV1, 'source' | 'teamCredential' | 'failureCause'>> | null,
    failureCause = issue?.failureCause,
): boolean {
    const reason = issue?.teamCredential?.reasonCode;
    if (reason) return isBrokerWithdrawalReason(reason);
    return code === SHARED_MODEL_ACCESS_REMOVED || code === DIRECT_SHARED_SIGN_IN_ACCESS_REMOVED_V1
        || failureCause?.code === SHARED_MODEL_ACCESS_REMOVED
        || (issue?.source === 'team_credential' && (isBrokerWithdrawalReason(code) || isBrokerWithdrawalReason(failureCause?.code)))
        || (failureCause?.providerErrorCode === 'access_removed'
            && (readExecutionRunTeamCredentialRejection(code, failureCause.providerErrorCode) !== undefined
                || readExecutionRunTeamCredentialRejection(failureCause.code, failureCause.providerErrorCode) !== undefined));
}

/** The Home's Direct-share wait and this computer's own missing key have different remedies. */
export function presentDirectSharedSignInStartupRefusal(code: unknown): string | null {
    if (isDirectSharedSignInWaitCodeV1(code)) return t('session.startFailure.teamCredentialBinding.sharedSignInWaiting');
    if (code === DIRECT_SHARED_SIGN_IN_ACCESS_REMOVED_V1) return presentSessionTeamCredentialBindingRejection('access_removed');
    if (code === PAIRING_CONTENT_RELINK_REQUIRED) {
        return t('settingsAccount.encryptionMachineKeyUnavailable', { name: t('machine.thisMachineInSentence') });
    }
    return null;
}

/** Manual startup repair shared by Run failures, Session creation, and Session wake/open. */
export function presentSessionStartupFailureRecovery(codes: readonly unknown[]): Readonly<{
    cause: string;
    repairGuidance: string | null;
    message: string;
    recovery: 'machine_runtime_reload' | 'choose_account';
}> | null {
    if (codes.includes('connected_service_auth_group_authority_group_missing')) {
        const cause = t('session.startFailure.cause.connected_service_auth_group_authority_group_missing');
        return { cause, repairGuidance: null, message: cause, recovery: 'choose_account' };
    }
    if (!codes.includes('SOURCE_RUNTIME_RELOAD_REQUIRED')) return null;
    const cause = t('session.startFailure.cause.SOURCE_RUNTIME_RELOAD_REQUIRED');
    const repairGuidance = t('workflows.recovery.reloadSourceRuntime');
    return { cause, repairGuidance, message: `${cause}\n\n${repairGuidance}`, recovery: 'machine_runtime_reload' as const };
}

export function presentProjectRequesterSignInFailure(
    code: unknown,
    cause?: SessionRuntimeIssueV1['failureCause'],
): string | null {
    const unavailable = 'project_requester_credentials_unavailable';
    return code === unavailable || cause?.providerErrorCode === unavailable || cause?.actionCause?.errorCode === unavailable
        ? t('terminalEmbedded.errors.projectRequesterCredentialsUnavailable') : null;
}

export function presentExecutionRunStartupUnavailable(code: unknown): string | null {
    if (code === 'execution_run_target_unavailable' || code === 'execution_run_contribution_snapshot_unavailable'
        || code === 'execution_run_connected_service_generation_refresh_required') {
        return t(`session.startFailure.cause.${code}`);
    }
    return null;
}

/**
 * The localized cause and recovery step for a closed startup-failure code, or null for any other code.
 * Protocol admits the code; the translation keys are named by it, so a code Protocol adds cannot be
 * presented until every locale has its copy. Broker reachability reuses the
 * credential owner's recovery; other broker refusals share the Team message.
 */
export function presentUnreadableAccountPluginIntent(cause: ActionFailureCauseV1 | undefined): string | null {
    return isUnreadableAccountPluginIntentCauseV1(cause) ? t('session.startFailure.cause.unreadableAccountPluginIntent') : null;
}

/** Happier's own note about a program that ended during its start, with what that program printed last. */
const ENDED_PROGRAM_NOTE = /process exit: (?:Exit code|Signal): [^;)]+(?:; recent stderr: (.*?))?(?:; stderr artifact: .*)?\)?$/su;

/** The plain line kept when the program printed nothing: it only repeats the exit code or signal. */
const ENDED_PROGRAM_STATUS = /^[^\n]* process exited during initialization(?: \([^)\n]*\))?$/u;

/** Signals that stop a program from outside. A crash has its own. */
const STOP_SIGNALS: ReadonlySet<unknown> = new Set(['SIGKILL', 'SIGTERM', 'SIGINT', 'SIGHUP']);

/** The Agent's own sentence about its failed start, never Happier's note. A stopped program didn't choose its last words. */
function readAgentStartWords(cause: SessionRuntimeIssueV1['failureCause']): string {
    const words = cause?.providerErrorMessage?.trim() ?? '';
    return STOP_SIGNALS.has(cause?.providerErrorCode) || ENDED_PROGRAM_NOTE.test(words) || ENDED_PROGRAM_STATUS.test(words) ? '' : words;
}

function presentAgentStartTransportFailure(cause: SessionRuntimeIssueV1['failureCause']): string {
    // The Agent never ran: the computer's read of the Home went unanswered.
    if (cause?.actionCause?.phase === 'session.home.read') return t('workflows.readState.storageBody');
    const exitCode = cause?.providerErrorCode;
    const closed = STOP_SIGNALS.has(exitCode) ? t('session.startFailure.agentProcessStopped') : t('session.startFailure.agentClosedWhileStarting', {
        exitCode: typeof exitCode === 'number' && exitCode >= 0 ? exitCode : undefined,
    });
    const printed = ENDED_PROGRAM_NOTE.exec(redactBugReportSensitiveText(cause?.providerErrorMessage ?? '').trim())?.[1]?.trim();
    return printed ? `${closed}\n\n${printed}` : closed;
}

function resolveSessionStartupFailureCause(
    code: unknown,
    issue?: SessionRuntimeIssueV1,
    failureCause = issue?.failureCause,
): string | null {
    if (isSessionSharedModelAccessRemoved(code, issue, failureCause)) return presentSessionTeamCredentialBindingRejection('access_removed');
    const requesterSignIn = presentProjectRequesterSignInFailure(code, failureCause);
    if (requesterSignIn) return requesterSignIn;
    const unavailableConversation = typeof code === 'string' ? presentUnreachableConversation(code) : null;
    if (unavailableConversation) return unavailableConversation.message;
    const sharedSignIn = presentDirectSharedSignInStartupRefusal(code);
    if (sharedSignIn) return sharedSignIn;
    if (code === ACCOUNT_MODE_DOWNGRADE_UNVERIFIED) {
        return `${t('machineDetailPage.recovery.enrollmentRequired')}. ${t('machineDetailPage.recovery.enrollmentOwner', { command: KEEP_ENCRYPTION_KEYS_COMMAND })}`;
    }
    if (typeof code === 'string' && Object.hasOwn(SESSION_WORKSPACE_FAILURE_PREVIEWS, code)) {
        const workspaceCode = code as SessionWorkspaceFailureCodeV1;
        return `${t('session.startFailure.phase.workspace')}: ${t(`session.startFailure.cause.${workspaceCode}`)}`;
    }
    if (code === 'organization_policy_plugin_blocked') return t('organizationPolicy.pluginBlocked');
    if (code === 'plugin_account_census_failed') {
        return presentUnreadableAccountPluginIntent(failureCause?.actionCause)
            ?? `${t('settingsProviders.status.sourceUnavailable')}. ${t('errors.tryAgain')}.`;
    }
    if (code === 'cloud_account_required') return t('session.startFailure.cloudAccountRequired', { connect: t('settings.connectAccount') });
    if (code === 'workflow_startup_owner_absent') return t('workflows.problem.interruptedSessionStartup');
    if (code === 'workflow_startup_discovery_unavailable') return t('workflows.problem.interruptedSessionDiscoveryUnavailable');
    if (code === 'context_source_unavailable') return t('session.startFailure.cause.context_source_unavailable');
    // A Skill, file or other mention that is gone; the message can't be delivered as written.
    if (code === 'mention_reference_unresolved' || code === 'composer_reference_unavailable') return t('session.startFailure.cause.mention_reference_unresolved');
    if (code === 'connected_service_profile_missing') return t('connectedServices.authSwitch.errors.profileMissing');
    // The account a member picked for a start on another person's Machine (the export owner's refusals).
    if (code === 'connected_account_own_machine_required' || code === 'connected_account_not_lendable' || code === 'access_only_expired' || code === 'access_only_expiry_unavailable') {
        return t(`session.startFailure.cause.${code}`);
    }
    if (code === 'github_account_access_required') return t('projects.open.githubAccountNeeded');
    if (code === 'database_transaction_timeout') return t('session.startFailure.cause.database_transaction_timeout');
    // The Home refused the create request itself, so no Agent ran. The code stays for Details.
    if (code === 'home_refused_session_request') return t('session.startFailure.cause.home_refused_session_request');
    const policy = EncryptionPolicyRejectionCodeSchema.safeParse(code);
    if (policy.success && policy.data !== 'session_encryption_mode_mismatch') {
        const key = getSessionInputFailureLabelKey({ code: policy.data });
        if (key) return t(key);
    }
    if (code === 'agent_startup_model_reconciliation_failed'
        && failureCause?.failureReason === 'model_selection_required') return t('session.startFailure.modelSelectionRequired');
    const agentAvailability = readSessionAgentAvailabilityFailure(code);
    if (agentAvailability) return describeAgentReadinessCause({
        title: issue?.agentId ? resolveAgentCatalogTitle(issue.agentId) : undefined, state: agentAvailability,
    });
    // Its program is missing or unusable and Happier could not set it up; it never ran.
    if (code === SPAWN_SESSION_ERROR_CODES.AGENT_CLI_NOT_READY) return t('machineAgents.agentNotReady');
    if (code === 'codex_refresh_free_auth_unsupported') {
        if (issue?.failureCause?.reason === 'refresh_bridge_unavailable') {
            return t('session.startFailure.cause.codex_refresh_bridge_unavailable');
        }
        if (issue?.failureCause?.reason === 'experimental_api_unavailable') {
            return t('session.startFailure.cause.codex_experimental_api_unavailable');
        }
    }
    if ((issue?.teamCredential?.reasonCode ?? failureCause?.code ?? code) === 'team_credential_usage_limit') {
        return t('teams.credentials.limits.reached');
    }
    const reconnect = teamCredentialReconnectPresentation(code);
    // Only a shared account has somebody else to ask; every other one is the person's own.
    if (reconnect) return issue?.source === 'team_credential' || issue?.teamCredential
        || failureCause?.actionCause?.phase?.startsWith('providers.team_credential.')
        ? reconnect.message : t('connectedServices.diagnostics.body.connected_service_credential_reconnect_required');
    const shareRefusal = teamCredentialShareRefusalForMember(
        issue?.teamCredential?.reasonCode ?? code, undefined, failureCause?.actionCause);
    if (shareRefusal) return shareRefusal;
    const teamReason = SessionTeamCredentialBindingRejectionV1Schema.safeParse(issue?.teamCredential?.reasonCode);
    if (teamReason.success) return presentSessionTeamCredentialBindingRejection(teamReason.data);
    const providerCreditRequired = presentSessionProviderCreditRequired(code, failureCause);
    if (providerCreditRequired) return providerCreditRequired;
    if (code === 'update_required') return resourceStateLabel('update_required');
    if (code === 'ACP_CATALOG_UNAVAILABLE') return t('settings.acpCatalogUnavailable');
    // The Mode the person or their Agent chose isn't among those this Agent reported.
    if (code === 'native_agent_session_mode_unavailable') return t('errors.agentModeUnavailable');
    if (code === 'machine_target_not_current') return t('session.startFailure.cause.admission_unavailable');
    // #890: the Agent on the controller needs workspace tools its adapter lacks; the person runs it in the workspace.
    if (code === 'controller_workspace_agent_unavailable') return t('session.startFailure.cause.controller_workspace_agent_unavailable');
    const runStartupUnavailable = presentExecutionRunStartupUnavailable(code);
    if (runStartupUnavailable) return runStartupUnavailable;
    if (code === 'execution_run_protocol_unsupported') return t('session.startFailure.cause.execution_run_protocol_unsupported');
    switch (code) {
        case 'execution_run_host_lost': return t('runs.runDetails.hostLost');
        case 'provider_inactivity_timeout': return t('runs.runDetails.agentInactive');
        case 'execution_run_budget_exceeded': return t('runs.runDetails.budgetExceeded');
        case 'execution_run_output_limit_exceeded': return t('runs.runDetails.outputLimitExceeded');
        case 'execution_run_provider_state_missing': return t('runs.runDetails.savedConversationMissing');
        case 'execution_run_child_default_unavailable': return t('runs.runDetails.defaultModelUnavailable');
        case 'review_work_unavailable': return t('runs.runDetails.savedReviewUnavailable');
        case 'review_import_unsupported': return t('runs.runDetails.reviewImportUnsupported');
        case 'review_import_invalid': return t('runs.runDetails.reviewImportInvalid');
    }
    if (code === 'project_setup_step_failed') return t('projects.scripts.setup.failed');
    // The Agent answered, but the Run couldn't read a result from it; the code stays for Details.
    if (code === 'invalid_output') return t('session.startFailure.cause.invalid_output');
    if (code === EXECUTION_RUN_TOOL_REFUSED) return t('runs.runDetails.toolRefused');
    if (code === EXECUTION_RUN_OWN_AGENT_UNAVAILABLE) return t('runs.runDetails.ownAgentUnavailable', { agent: null });
    const startupRecovery = presentSessionStartupFailureRecovery([code]);
    if (startupRecovery) return startupRecovery.cause;
    // The Machine's own read of the Home went unanswered. With a cause, ECONNREFUSED can be the Agent's own server instead.
    if (code === 'server_unreachable' || (code === 'ECONNREFUSED' && !failureCause)
        || (code === 'preparation_pending' && failureCause?.code !== 'encryption-material-unavailable' && !failureCause?.preparationCause)) {
        return t('workflows.readState.storageBody');
    }
    if (code === SPAWN_SESSION_ERROR_CODES.SESSION_DIRECTORY_MISSING) return t('errors.workspaceFolderMissing');
    if (code === SPAWN_SESSION_ERROR_CODES.BACKEND_DISABLED) return t('session.startFailure.cause.backend_disabled');
    if (code === 'broker_unavailable') {
        // The Home has no address for the Agent's computer yet.
        if (failureCause?.actionCause?.errorCode === 'initiator_endpoint_missing') return t('teams.credentials.errors.brokerInitiatorUnavailable');
        // That computer started without its part for direct connections; it loads the part only when Happier starts.
        if (failureCause?.actionCause?.errorCode === 'native_runtime_absent') return t('teams.credentials.errors.brokerInitiatorNeedsRestart');
        // The Home just reached the broker, so it isn't away; the two computers found no way to each other.
        if (failureCause?.actionCause?.errorCode === 'machines_unreachable') return t('workspaceSync.error.machinesUnreachable');
        if (failureCause?.actionCause?.errorCode === 'machines_unreachable_no_relay') return t('workspaceSync.error.machinesUnreachableNoRelay');
        if (failureCause?.actionCause && 'nativeErrorReason' in failureCause.actionCause
            && failureCause.actionCause.nativeErrorReason === 'incompatible') {
            const presented = presentProviderError('provider_incompatible_with_agent');
            return `${t(presented.titleKey)}\n${t(presented.descriptionKey)}`;
        }
        return [
            t('teams.credentials.errors.brokerUnavailable'),
            t('teams.credentials.recovery.ownerHandoff'),
        ].join(' ');
    }
    if (failureCause?.providerErrorCode) {
        const bindingRejection = SessionTeamCredentialBindingMutationRejectionV1Schema.safeParse({
            code, reason: failureCause.providerErrorCode,
        });
        if (bindingRejection.success) return presentSessionTeamCredentialBindingRejection(bindingRejection.data.reason);
    }
    const teamRefusal = readTeamCredentialRefusalCodeV1(code);
    if (teamRefusal) return presentSessionTeamCredentialBindingRejection(teamRefusal);
    // Also a reason that has no sentence, or that this reader isn't told.
    // Nothing refused here: the start had no usable model, for example because the shared one is no longer the Session's.
    if (code === 'team_credential_provider_binding_unavailable') return t('session.startFailure.cause.teamModelUnavailable');
    if (code === 'team_credential') return t('session.startFailure.cause.teamCredential');
    const provider = ProviderErrorCodeV1Schema.safeParse(code);
    if (provider.success) {
        // The cause first (its title), then what to do: a one-line reader shows the cause.
        return presentProviderFailureCopy(createProviderErrorV1(provider.data,
            failureCause?.actionCause ? { failureCause: failureCause.actionCause } : {}));
    }
    const startup = readAgentStartupFailureCode(code);
    if (startup === 'role_policy_unenforceable') return t('errors.rolePolicyUnenforceable');
    if (startup === 'codex_continuation_unreachable') return t('workflows.problem.conversationUnavailable');
    if (startup === 'agent_startup_transport_failed') return presentAgentStartTransportFailure(failureCause);
    if (startup) return t(`session.startFailure.cause.${startup}`);
    const requester = readRequesterSessionRuntimeRefusalCode(code);
    if (requester) return t(`session.startFailure.cause.${requester}`);
    const managedRefusal = typeof code === 'string' ? describeManagedAcquisitionRefusal(code) : null;
    if (managedRefusal) return managedRefusal;
    // The bare code is shared across producers and does not identify a Team credential refusal.
    if (code === 'invalid_request') return t('pluginRuntime.invalidParameters');
    const preparation = readSessionPreparationFailureCode(code);
    // Native vendor codes retain their producer's typed cause without implying Agent sign-in.
    if (!preparation) return failureCause?.failureReason === 'authentication_required'
        ? t('errors.authenticationFailed') : null;
    if (preparation === 'no_eligible_member' || preparation === 'no_eligible_group_member') {
        return t('connectedServices.diagnostics.body.no_eligible_group_member');
    }
    if (preparation === 'agent_isolation_unavailable' || preparation === 'filesystem_identity_custody_unavailable'
        || isAgentIsolationLaunchMaterialFailureCode(preparation)) {
        return t('errors.agentIsolationUnavailable');
    }
    if (preparation === 'project_account_rows_unavailable') return t('workflows.readState.storageBody');
    if (preparation === REASONING_EFFORT_NOT_ALLOWED) {
        return teamCredentialShareRefusalForMember(preparation, undefined, failureCause?.actionCause);
    }
    return isTeamCredentialRefusal(preparation)
        ? t('session.startFailure.cause.teamCredential')
        : t(`session.startFailure.cause.${preparation}`);
}

/**
 * The one sentence for a refused Team credential binding, read by a refused Session start and a refused Fork. The
 * reasons the startup-cause presenter already says keep its words; every other reason of the closed set names its
 * own key, so a reason Protocol adds fails the type check until it has a sentence.
 */
export function presentSessionTeamCredentialBindingRejection(reason: SessionTeamCredentialBindingRejectionV1): string {
    switch (reason) {
        case 'connected_service_credential_reconnect_required':
            return teamCredentialReconnectPresentation(reason)?.message ?? t('session.startFailure.cause.teamCredential');
        case 'broker_unavailable':
        case 'resource_corrupt':
        case 'update_required':
            return resolveSessionStartupFailureCause(reason) ?? t('session.startFailure.cause.teamCredential');
        default:
            return t(`session.startFailure.teamCredentialBinding.${reason}`);
    }
}

export function hasSessionUsageLimitResetElapsed(resetAtMs: number | null, nowMs: number | null | undefined): boolean {
    return resetAtMs !== null
        && typeof nowMs === 'number'
        && Number.isFinite(nowMs)
        && nowMs >= resetAtMs;
}

function readManagedStartupExit(cause: SessionRuntimeIssueV1['failureCause']) {
    return cause?.phase === 'client_start' && cause.actionCause?.errorCode === 'plugin_managed_server_process_exited'
        ? cause : undefined;
}

export function presentManagedStartupOutput(cause: SessionRuntimeIssueV1['failureCause']): string | undefined {
    const output = readManagedStartupExit(cause)?.providerErrorMessage;
    return output ? redactBugReportSensitiveText(output).trim() || undefined : undefined;
}

export function presentSessionStartupFailureCause(
    code: unknown,
    issue?: SessionRuntimeIssueV1,
    failureCause = issue?.failureCause,
    executionRunMessage?: string,
    startupAgentId?: string,
    configuredAgentTitle?: string,
): string | null {
    return presentSessionStartupFailureCauseFromRedactedText(code, issue,
        failureCause?.providerErrorMessage ? { ...failureCause,
            providerErrorMessage: redactBugReportSensitiveText(failureCause.providerErrorMessage) } : failureCause,
        executionRunMessage === undefined ? undefined : redactBugReportSensitiveText(executionRunMessage), startupAgentId, configuredAgentTitle);
}

/** Spawn presentation redacts its two text carriers once before selecting a refusal branch. */
/** The caller's typed reason for refusing its picked Machine, when that reason has its own remedy. */
function presentMachineTargetNotCurrentReason(reason: string | undefined): string | null {
    const parsed = MachineTargetNotCurrentReasonV1Schema.safeParse(reason?.trim());
    if (!parsed.success) return null;
    switch (parsed.data) {
        case 'machine_revoked_or_replaced':
        case 'installation_mismatch':
        case 'setup_manage_required':
            return t(`session.startFailure.cause.${parsed.data}`);
        default:
            return null;
    }
}

function presentMcpStartupFailure(
    failureCause: SessionRuntimeIssueV1['failureCause'],
    agentId?: string,
): string | null {
    const cause = failureCause?.actionCause;
    if (cause?.phase === 'codex.required_mcp_server_startup') {
        const server = 'nativeErrorReason' in cause ? cause.nativeErrorReason ?? null : null;
        return t('session.startFailure.codexRequiredMcpUnavailable', { server });
    }
    if (failureCause?.providerErrorCode !== ACP_MCP_STARTUP_TIMEOUT) return null;
    const names = failureCause.providerErrorMessage?.trim();
    if (!names) return null;
    return t('session.startFailure.mcpStartupTimeout', {
        agent: agentId ? resolveAgentCatalogTitle(agentId) : t('newSession.wizardSection.agent'),
        names,
    });
}

/** Why an attachment of the message couldn't be read; the plugin that owns it is named only where that plugin failed. */
function presentComposerAttachmentFailure(issue: SessionRuntimeIssueV1 | null | undefined): string | null {
    if (!issue || !isComposerAttachmentResolutionIssue(issue)) return null;
    const cause = issue.failureCause;
    if (cause?.preparationCause?.stage === 'dispatch'
        && cause.preparationCause.code === COMPOSER_ATTACHMENT_REQUESTER_ACCOUNT_UNAVAILABLE_CODE) {
        return t('session.runtimeFailure.composerAttachmentAccountUnavailable');
    }
    return t((issue.attachmentPluginRepairCode ?? readComposerAttachmentPluginRepairCode(cause?.preparationCause?.code))
        || cause?.code === 'composer_attachment_resolution_unavailable'
        || cause?.code === 'composer_attachment_resolution_result_invalid'
        ? 'session.runtimeFailure.composerAttachmentPluginUnavailable'
        : 'session.runtimeFailure.composerAttachmentUnreadable');
}

/** Only whoever the Machine belongs to can pair it. Where that is unknown, the sentence names its owner. */
export function presentSessionTargetMachinePairingRequired(code: unknown, ownMachine = false): string | null {
    return code === RPC_ERROR_CODES.MACHINE_KEY_UNCONFIRMED
        ? t(ownMachine ? 'machineDetailPage.pairAgain.ownMachineMustPair' : 'machineDetailPage.pairAgain.ownerMustPair') : null;
}

export function presentSessionStartupFailureCauseFromRedactedText(
    code: unknown,
    issue?: SessionRuntimeIssueV1,
    failureCause = issue?.failureCause,
    executionRunMessage?: string,
    startupAgentId?: string,
    configuredAgentTitle?: string,
): string | null {
    const pairing = presentSessionTargetMachinePairingRequired(code);
    if (pairing) return pairing;
    if (code === 'project_account_rows_unavailable') return t('workflows.readState.storageBody');
    const setupFailure = presentSetupProcessFailure(failureCause?.finiteCommandFailure);
    if (setupFailure) return setupFailure;
    const mcpStartupFailure = presentMcpStartupFailure(failureCause, startupAgentId ?? issue?.agentId);
    if (mcpStartupFailure) return mcpStartupFailure;
    const configurationRefusal = readSessionStartupConfigurationRefusalPreview(code, failureCause);
    if (configurationRefusal) return configurationRefusal;
    // A refused start carries the typed cause and the launcher already knows the selected Agent.
    const nativeStartupAuth = !issue && code === 'provider_endpoint_auth_required'
        && failureCause?.failureReason === 'authentication_required';
    const nativeAuth = presentSessionAgentAuthRequired(issue ?? (nativeStartupAuth
        ? { code, source: 'auth_error', agentId: startupAgentId } : null), configuredAgentTitle);
    if (nativeAuth) return nativeAuth.message;
    if (failureCause?.code === 'usage_limit') {
        const title = t('session.usageLimitRecovery.banner.title');
        const resetAtMs = failureCause.resetAtMs;
        if (resetAtMs === undefined || Math.floor(resetAtMs / 60_000) <= Math.floor(nowServerMs() / 60_000)) return title;
        return `${title}. ${t('connectedServicesPool.startUnavailableRetryAfter', { time: formatResetAtTime(resetAtMs) })}`;
    }
    if (code === 'agent_cli_update_required') {
        const upgrade = failureCause?.providerErrorMessage?.trim();
        if (upgrade) return upgrade;
    }
    if (code === CONNECTED_SERVICE_BINDING_UNSUPPORTED || failureCause?.code === CONNECTED_SERVICE_BINDING_UNSUPPORTED) {
        const correction = failureCause?.providerErrorMessage ?? executionRunMessage;
        if (correction) return correction.trim() || null;
    }
    const targetRefusal = code === 'machine_target_not_current'
        ? presentMachineTargetNotCurrentReason(executionRunMessage) : null;
    if (targetRefusal) return targetRefusal;
    const message = resolveSessionStartupFailureCause(
        nativeStartupAuth ? SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT : code, issue, failureCause);
    if (executionRunMessage !== undefined) {
        const phaseSentence = message ?? (failureCause ? t(`session.startFailure.phase.${failureCause.phase}`) : null);
        const transportFailed = code === 'agent_startup_transport_failed' || failureCause?.code === 'agent_startup_transport_failed';
        const raw = transportFailed ? readAgentStartWords(failureCause)
            : failureCause?.providerErrorMessage ?? (message ? undefined : executionRunMessage);
        const reason = raw?.trim() ?? '';
        const generic = !reason || reason === code || reason === failureCause?.code
            || reason === 'Session launch failed' || reason === 'Failed to spawn session'
            || reason === 'Agent native Session construction failed'
            || reason === 'Agent runner exited before native Session startup completed'
            || Object.values(AGENT_STARTUP_FAILURE_PREVIEWS).some(preview => preview === reason);
        if (transportFailed) return generic ? message ?? presentAgentStartTransportFailure(failureCause) : reason;
        // Some of these words already end as a sentence.
        return generic ? phaseSentence : phaseSentence ? `${phaseSentence}${/\p{P}$/u.test(phaseSentence) ? '' : ':'} ${reason}` : reason;
    }
    const startupExit = readManagedStartupExit(failureCause);
    if (startupExit) {
        const agentId = startupAgentId ?? issue?.agentId;
        return t('localServices.actions.failure.namedStartFailed', {
            service: agentId ? resolveAgentCatalogTitle(agentId) : t('newSession.wizardSection.agent'),
            exitCode: typeof startupExit.providerErrorCode === 'number' ? startupExit.providerErrorCode : undefined,
        });
    }
    // The refusal is the issue itself, or the cause under the code of the message it refused.
    if ((code === 'agent_startup_rpc_rejected' || failureCause?.code === 'agent_startup_rpc_rejected')
        && (failureCause?.phase === 'thread_open' || (!issue && failureCause?.phase === 'client_start'))) {
        return failureCause.providerErrorMessage?.trim() || message;
    }
    if ((code === 'agent_startup_transport_failed' || failureCause?.code === 'agent_startup_transport_failed')
        && (failureCause?.phase === 'client_start' || failureCause?.phase === 'thread_open')) {
        return readAgentStartWords(failureCause) || (message ?? presentAgentStartTransportFailure(failureCause));
    }
    if (failureCause?.phase === 'client_start'
        && failureCause.actionCause?.phase === 'capabilities.preflight.models'
        && failureCause.actionCause.errorCode === 'plugin_exec_system_tool_unavailable') {
        const reason = failureCause.providerErrorMessage?.trim();
        if (reason) return reason;
    }
    // The computer couldn't get the message or its Agent ready. The code and request id stay in Technical details.
    return issue?.source === 'dependency_failure' && issue.failureCause?.preparationCause
        ? presentComposerAttachmentFailure(issue) ?? message ?? t('settingsProviders.errors.preparationFaultDescription')
        : message;
}

/**
 * The Agent's program broke before it was ready and nobody could name the cause. The text saved with it is what the
 * program printed, not a sentence for the person: it belongs in Technical details. An Agent that stops during its
 * turn still speaks for itself.
 */
export function isUnexplainedProgramStartFailure(issue: SessionRuntimeIssueV1 | undefined): boolean {
    return (issue?.source === 'stream_error' || issue?.source === 'agent_process_exit')
        && issue.failureCause?.phase === 'client_start'
        && issue.failureCause.failureReason === 'unclassified_provider_error';
}

/** Run turn evidence is producer-redacted and separate from the raw RPC error message. */
export function presentExecutionRunTurnFailure(
    cause: SessionRuntimeIssueV1['failureCause'],
): string | null {
    if (cause?.phase !== 'turn' && cause?.phase !== 'turn_start') return null;
    const explanation = cause.providerErrorMessage && redactBugReportSensitiveText(cause.providerErrorMessage).trim();
    return explanation || (cause.httpStatus !== undefined ? t('runs.runDetails.httpStatus', { status: cause.httpStatus }) : null);
}

/** The Agent's own program ended while the Session or Run needed it. A start that failed has its own words. */
function presentAgentProgramEnd(issue: SessionRuntimeIssueV1 | null | undefined): string | null {
    if (issue?.source !== 'agent_process_exit' && issue?.source !== 'agent_process_exit_after_switch') return null;
    const phase = issue.failureCause?.phase;
    if (issue.inputRejected || isUsageLimitedRuntimeIssue(issue) || (phase !== undefined && phase !== 'turn' && phase !== 'turn_start')) return null;
    return t('session.transcriptTurnEnd.programEnded', {
        agent: issue.agentId ? resolveAgentCatalogTitle(issue.agentId) : undefined,
    });
}

/** A published line that names no cause only says that the Agent failed or refused; the Agent's own reason, where it gave one, says why. */
export function readUnexplainedTurnReason(presented: Readonly<{ unexplained: boolean; summary: string | null }>, issue: SessionRuntimeIssueV1): string | null {
    const refused = issue.inputRejected && presented.summary === t('session.runtimeFailure.inputRejected');
    const providerRefused = issue.failureCause?.httpStatus === 403 && presented.summary === t('session.runtimeFailure.providerRefused');
    const programEnded = presented.summary !== null && presented.summary === presentAgentProgramEnd(issue);
    const reason = (presented.unexplained || refused || providerRefused || programEnded) && issue.failureCause?.providerErrorMessage
        ? presentExecutionRunTurnFailure(issue.failureCause) : null;
    return reason && refused ? `${presented.summary} ${reason}` : reason;
}

/** Compatibility for older Run responses that only carry a code and a message. */
export function readLegacyExecutionRunFailureMessage(code: string, error: unknown): string | undefined {
    if (code !== 'acp_turn_failed' && code !== 'usage_limit'
        && code !== 'codex_tool_restriction_unsupported_model') return undefined;
    const message = error instanceof Error ? error.message : undefined;
    if (!message || message === code) return undefined;
    return redactBugReportSensitiveText(message).trim() || undefined;
}

export function readExecutionRunIssueReason(presented: ReturnType<typeof presentSessionRuntimeIssue>, issue: SessionRuntimeIssueV1): string | null {
    if (readSessionRuntimeIssueNativeAuthAgentId(issue)) return null;
    const teamRefusal = readExecutionRunTeamCredentialRejection(issue.code, issue.failureCause?.providerErrorCode);
    if (teamRefusal) return presentRunTeamCredentialRejection(teamRefusal.reason);
    const actionCause = issue.failureCause?.actionCause;
    if (issue.source === 'dependency_failure' && issue.code === SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING
        && actionCause && !('kind' in actionCause) && actionCause.nativeErrorReason === 'profile_program_path_missing') {
        return issue.failureCause?.providerErrorMessage?.trim() || null;
    }
    if (!presented.transcriptSummary && issue.source === 'auth_error' && issue.failureCause?.phase === 'authentication'
        && issue.failureCause.providerErrorMessage) {
        return redactBugReportSensitiveText(issue.failureCause.providerErrorMessage).trim() || null;
    }
    return readUnexplainedTurnReason(presented, issue)
        ?? (issue.code === 'credential_scope_denied' ? t('errors.permissionDenied') : null);
}

type ExecutionRunFailureInput = Readonly<Pick<ExecutionRunError, 'code' | 'message' | 'runtimeIssueV1' | 'details' | 'refusedTool' | 'finiteCommandFailure' | 'poolName' | 'failureCause' | 'providerError'>>;

export function presentSharedPoolSignInRefusal(code: unknown, poolName: unknown): string | null {
    return code === 'connected_account_not_lendable' && typeof poolName === 'string' && poolName.length > 0
        ? t('session.startFailure.sharedPoolNotLendable', { pool: poolName })
        : null;
}

/** Every start says a Pool in which no account can be used in the same words. */
export function presentPoolWithoutAccount(code: unknown, poolName: unknown): string | null {
    return code === 'no_eligible_member' && typeof poolName === 'string' && poolName.length > 0
        ? t('session.startFailure.poolWithoutAccount', { pool: poolName })
        : null;
}

function presentUnavailableToolApproval(error: ExecutionRunFailureInput): string | null {
    const tool = error.refusedTool;
    return tool && tool.reasonCode === 'execution_run_interaction_unavailable'
        ? t('runs.runDetails.toolApprovalUnavailableNamed', { tool: tool.name })
        : null;
}

/** What the Agent wrote when its answer could not be read as a result; the Run's producer has redacted it. */
export function readUnreadableRunAnswer(error: Readonly<Pick<ExecutionRunError, 'code' | 'message'>> | undefined): string | null {
    return error?.code === 'invalid_output' ? error.message || null : null;
}

function presentSetupProcessFailure(outcome: Readonly<{ exitCode: number | null; signal: number | null }> | undefined): string | null {
    if (!outcome) return null;
    const { exitCode, signal } = outcome;
    const reason = signal
        ? `${t('approvals.failureTechnicalLabels.signal')} ${signal}`
        : exitCode === null ? null : t('localServices.actions.failure.exitCode', { code: String(exitCode) });
    return reason ? `${t('projects.scripts.setup.failed')} · ${reason}` : null;
}

export function presentRunTeamCredentialRejection(reason: SessionTeamCredentialBindingRejectionV1): string {
    if (reason === 'team_context_required') return t('session.startFailure.teamCredentialBinding.runTeamContextRequired');
    if (reason === 'team_visibility_required') return t('session.startFailure.teamCredentialBinding.runTeamVisibilityRequired');
    return presentSessionTeamCredentialBindingRejection(reason);
}

export function readExecutionRunTeamCredentialRejection(code: unknown, reason: unknown) {
    return SessionTeamCredentialBindingMutationRejectionV1Schema.safeParse({ code, reason }).data;
}

/** A continued Run's answer and a Workflow's stored step keep the reason in their cause. */
export function readTeamCredentialRefusalCauseReason(
    code: unknown, cause: unknown,
): SessionTeamCredentialBindingRejectionV1 | undefined {
    if (!cause || typeof cause !== 'object') return undefined;
    return readExecutionRunTeamCredentialRejection(code, 'nativeErrorReason' in cause ? cause.nativeErrorReason : undefined)?.reason
        // An open Run names whose share ended there, and that it ended in the code.
        ?? readExecutionRunTeamCredentialRejection(code, 'errorCode' in cause ? cause.errorCode : undefined)?.reason;
}

export function presentProjectLaunchWorkspaceRefusal(code: string | undefined, cause?: ActionFailureCauseV1): string | null {
    if (code === 'outside_root' || (cause?.phase === 'project.launch' && 'nativeErrorReason' in cause && cause.nativeErrorReason === 'outside_root')) {
        return t('session.startFailure.cause.workspace_access_denied');
    }
    return null;
}

export function presentExecutionRunTeamCredentialFailure(error: ExecutionRunFailureInput): string | null {
    if (error.code !== 'session_team_credential_binding_rejected') return null;
    const reason = readExecutionRunTeamCredentialRejection(error.code, error.details?.reason)?.reason
        ?? readExecutionRunTeamCredentialRejection(error.code, error.runtimeIssueV1?.failureCause?.providerErrorCode)?.reason
        ?? readTeamCredentialRefusalCauseReason(error.code, error.failureCause);
    return reason ? presentRunTeamCredentialRejection(reason) : null;
}

/** The Run was refused before its Agent got any input. Its report in the Session has the cause in the runtime issue only. */
export function presentExecutionRunCredentialUnavailable(error: ExecutionRunFailureInput): string | null {
    const cause = error.failureCause ?? error.runtimeIssueV1?.failureCause?.actionCause;
    return cause?.phase === 'dispatch' && 'errorCode' in cause && cause.errorCode === 'credential_scope_denied'
        ? t('session.startFailure.runCredentialUnavailable') : null;
}

/**
 * A failed Run's one sentence: its typed runtime issue when it carries one, else the cause its typed
 * error code names, else a plain "stopped with an error" with that code, unless the code only says it failed.
 * A failed Run never shows nothing. `agent` is the Run's Agent as the caller names it.
 */
export function presentExecutionRunFailure(
    error: ExecutionRunFailureInput | null | undefined, agent?: string | null, ownPoolName?: string,
): Readonly<{
    message: string;
    reset: string | null;
    recovery: string | null;
    modelDetails?: ReturnType<typeof presentSessionRuntimeIssue>['technicalLines'];
    providerKeyError?: ProviderErrorV1;
}> | null {
    if (!error) return null;
    const workspaceRefusal = presentProjectLaunchWorkspaceRefusal(error.code, error.failureCause);
    if (workspaceRefusal) return { message: workspaceRefusal, reset: null, recovery: null };
    const credentialFailure = presentPoolWithoutAccount(error.code, ownPoolName)
        ?? presentSharedPoolSignInRefusal(error.code, error.poolName) ?? presentExecutionRunTeamCredentialFailure(error)
        ?? presentExecutionRunCredentialUnavailable(error);
    if (credentialFailure) return { message: credentialFailure, reset: null, recovery: null };
    const setupFailure = presentSetupProcessFailure(error.finiteCommandFailure);
    if (setupFailure) return { message: setupFailure, reset: null, recovery: null };
    if (error.refusedTool) {
        const unavailableApproval = presentUnavailableToolApproval(error);
        if (unavailableApproval) return { message: unavailableApproval, reset: null, recovery: null };
        const { name, readOnly, reasonCode } = error.refusedTool;
        const summary = t('runs.runDetails.toolRefusedNamed', { tool: name, readOnly });
        const message = reasonCode ? formatSessionFailureLine([summary], reasonCode) ?? summary : summary;
        return { reset: null, recovery: null, message };
    }
    if (agent && error.code === EXECUTION_RUN_OWN_AGENT_UNAVAILABLE) return { reset: null, recovery: null,
        message: t('runs.runDetails.ownAgentUnavailable', { agent }) };
    const exactKeyRefusal = error.providerError && presentProviderKeyRefusal(
        error.providerError.code, error.providerError.connectedAccountTarget?.kind === 'account',
    );
    if (exactKeyRefusal) return { message: exactKeyRefusal.message, providerKeyError: error.providerError, reset: null, recovery: null };
    if (error.runtimeIssueV1) {
        const issue = presentSessionRuntimeIssue(error.runtimeIssueV1, { sessionRestart: 'unavailable' });
        const message = readExecutionRunIssueReason(issue, error.runtimeIssueV1)
            ?? (issue.providerKeyError || issue.unexplained ? issue.summary : issue.message ?? issue.summary);
        if (message) return {
            message, reset: issue.reset, recovery: issue.recovery,
            ...(issue.providerKeyError ? { providerKeyError: issue.providerKeyError } : {}),
            ...(issue.recoveryAction === 'choose_model' ? { modelDetails: issue.technicalLines } : {}),
        };
    }
    const keyRefusal = presentProviderKeyRefusal(error.code, false);
    if (keyRefusal) return { message: keyRefusal.message, providerKeyError: keyRefusal.error, reset: null, recovery: null };
    if (error.code === SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING) {
        const reason = error.message?.trim();
        if (reason && reason !== error.code) return { message: reason, reset: null, recovery: null };
    }
    const unreadableAnswer = readUnreadableRunAnswer(error);
    if (unreadableAnswer) return { message: unreadableAnswer, reset: null, recovery: null };
    return {
        message: presentSessionStartupFailureRecovery([error.code])?.message ?? presentSessionStartupFailureCause(error.code)
            ?? (error.code === 'claude_sdk_stream_error' ? t('errors.agentStoppedWithError')
                : error.code === 'execution_run_failed' ? t('runs.runDetails.failedWithoutCause')
                : t('errors.errorWithCode', { message: t('runs.runDetails.failedWithoutCause'), code: error.code })),
        reset: null,
        recovery: null,
    };
}

/**
 * A failed Run's one line where it is listed (a run row, a failed task card): its runtime issue's summary when it
 * carries one, else the first line of its typed cause; with the limit's reset when it names one.
 */
type ExecutionRunFailureSummary = Readonly<{ summary: string; reset: string | null }>;
export function presentExecutionRunFailureSummary(error: ExecutionRunFailureInput, agent?: string | null, ownPoolName?: string): ExecutionRunFailureSummary;
export function presentExecutionRunFailureSummary(error: ExecutionRunFailureInput | null | undefined, agent?: string | null, ownPoolName?: string): ExecutionRunFailureSummary | null;
export function presentExecutionRunFailureSummary(error: ExecutionRunFailureInput | null | undefined, agent?: string | null, ownPoolName?: string): ExecutionRunFailureSummary | null {
    if (!error) return null;
    if (error.runtimeIssueV1 && !error.finiteCommandFailure && !error.refusedTool) {
        const workspaceRefusal = presentProjectLaunchWorkspaceRefusal(error.code, error.failureCause);
        if (workspaceRefusal) return { summary: workspaceRefusal, reset: null };
        const credentialFailure = presentPoolWithoutAccount(error.code, ownPoolName)
            ?? presentSharedPoolSignInRefusal(error.code, error.poolName) ?? presentExecutionRunTeamCredentialFailure(error)
            ?? presentExecutionRunCredentialUnavailable(error);
        if (credentialFailure) return { summary: credentialFailure, reset: null };
        const issue = presentSessionRuntimeIssue(error.runtimeIssueV1, { sessionRestart: 'unavailable' });
        if (issue.summary && !readExecutionRunIssueReason(issue, error.runtimeIssueV1)) return { summary: issue.summary.split('\n')[0]!, reset: issue.reset };
    }
    const presented = presentExecutionRunFailure(error, agent, ownPoolName);
    return presented ? { summary: presented.message.split('\n')[0]!, reset: presented.reset } : null;
}

type ExecutionRunTurnState = Pick<ExecutionRunPublicState, 'inputTurns'> & Readonly<{ status?: string | null }>;

export function readExecutionRunIdleInputTurn(run: ExecutionRunTurnState) {
    return run.status === 'running' && !run.inputTurns?.current ? run.inputTurns?.last : undefined;
}

function isExecutionRunOutputLimit(code: string | undefined): code is string {
    return code === AGENT_TURN_OUTPUT_LIMIT || code?.endsWith('_output_limit') === true;
}

type ExecutionRunOutcome = ExecutionRunTurnState & Pick<ExecutionRunPublicState, 'error'>;

export function readExecutionRunCompletionError(run: ExecutionRunOutcome, turn = readExecutionRunIdleInputTurn(run)) {
    if (turn?.state === 'completed') return turn.error;
    return run.status === 'succeeded' ? run.error : undefined;
}

export function readExecutionRunLimitedAnswer(run: ExecutionRunOutcome) {
    const turn = readExecutionRunIdleInputTurn(run);
    const error = run.status === 'failed' ? run.error : readExecutionRunCompletionError(run, turn);
    const code = error?.code;
    if (!isExecutionRunOutputLimit(code)) return undefined;
    const result = run.status === 'failed' && run.inputTurns?.last?.error?.code === code
        ? run.inputTurns.last.result
        : turn?.result;
    const text = result?.kind === 'text' ? result.value.trim() : '';
    return text ? { code, text } : { code };
}

/** A succeeded Run can carry the Agent's notice or a transcript publishing issue beside its answer. */
export function presentExecutionRunCompletionNotice(error: ExecutionRunFailureInput | null | undefined): string | null {
    if (!error || error.code === 'execution_run_transcript_custody_unavailable') return null;
    const unavailableApproval = presentUnavailableToolApproval(error);
    if (unavailableApproval) return unavailableApproval;
    if (isExecutionRunOutputLimit(error.code)) {
        return t('session.runtimeFailure.outputLimit');
    }
    if (error.runtimeIssueV1?.source === 'usage_limit') {
        const { summary, reset } = presentSessionRuntimeIssue(error.runtimeIssueV1);
        if (summary) return [summary, reset].filter(Boolean).join(' · ');
    }
    return error.message?.trim().split('\n')[0] || null;
}

/** Read the typed failure recorded by a settled SubAgentRun marker. */
export function readExecutionRunResultFailure(result: unknown) {
    const payload = readHappierActionToolPayload(result);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const record = payload as Record<string, unknown>;
    if (record.status !== 'failed') return null;
    const error = ExecutionRunErrorSchema.safeParse(record.error);
    if (!error.success) return null;
    return { error: error.data, backendId: typeof record.backendId === 'string' ? record.backendId : null };
}

/** The Run marker's failure sentence, with diagnostics kept out of the summary. */
export function presentExecutionRunResultFailure(result: unknown): string | null {
    const failure = readExecutionRunResultFailure(result);
    const presented = failure && presentExecutionRunFailure(failure.error, failure.backendId);
    return presented ? [presented.message, presented.reset].filter(Boolean).join(' · ') : null;
}

/** The one next step for queued input whose Session's Agent account or Provider refused it; all reuse existing recovery owners. */
export type SessionActivationFailureRecovery = 'try_again' | 'sign_in_again' | 'choose_account' | 'new_session' | 'continue_with_history' | 'agent_setup' | 'review_connection' | 'choose_model' | 'restart';

/** Refusals the person answers by turning the connection on, or by picking a model where the connection or model is gone. */
const PROVIDER_REFUSAL_RECOVERIES: Readonly<Partial<Record<string, 'review_connection' | 'choose_model'>>> = {
    provider_connection_disabled: 'review_connection',
    provider_account_grant_stale: 'review_connection',
    provider_not_enabled_on_machine: 'review_connection',
    provider_machine_grant_stale: 'review_connection',
    provider_connection_not_found: 'choose_model',
    provider_model_not_found: 'choose_model',
} satisfies Partial<Record<ProviderErrorCodeV1, 'review_connection' | 'choose_model'>>;

export type SessionActivationFailurePresentation = Readonly<{
    message: string;
    detail?: string;
    recovery: SessionActivationFailureRecovery | null;
}>;

/**
 * The Agent can no longer reopen this Session's native conversation; retrying it cannot recover.
 * The one typed decision read by blocked queued input and by a failed explicit Resume.
 */
export function isSessionNativeConversationUnreachable(cause: string | SpawnSessionErrorDetail | null | undefined): boolean {
    const code = typeof cause === 'string' ? cause
        : cause?.kind === 'launch_error' ? readSpawnSessionRefusalCode(cause)
        : cause?.kind === 'connected_service_resume_unreachable' ? cause.reason
        : cause?.kind === 'connected_service_ux_diagnostic' ? cause.uxDiagnostic.code : undefined;
    return code === 'codex_continuation_unreachable' || code === 'AGENT_RESUME_PROVIDER_STATE_MISSING';
}

function presentUnreachableConversation(cause: string | null | undefined): SessionActivationFailurePresentation | null {
    return isSessionNativeConversationUnreachable(cause)
        ? { message: t('workflows.problem.conversationUnavailable'), recovery: 'new_session' }
        : null;
}

/** Native continuation has settled before acceptance; retrying the same conversation cannot recover it. */
export function presentSessionContinuationFailure(
    issue: SessionRuntimeIssueV1 | null | undefined,
): SessionActivationFailurePresentation | null {
    return presentUnreachableConversation(issue?.code);
}

/** The start named one of the Session's own settings as what it can't run with. */
const START_REFUSED_FOR_SETTINGS: ReadonlySet<string> = new Set([
    SPAWN_SESSION_ERROR_CODES.INVALID_ENVIRONMENT_VARIABLES, SPAWN_SESSION_ERROR_CODES.AUTH_ENV_UNEXPANDED,
    SPAWN_SESSION_ERROR_CODES.PERMISSION_EXCEEDS_CEILING, SPAWN_SESSION_ERROR_CODES.POLICY_DENIED_FIELD,
]);

/**
 * What `runtime_config_blocked` says when no cause has words of its own. An Agent that refuses a message for its
 * settings always sends its issue along; without one, or with a start's own issue, the Session never started.
 */
export function resolveRuntimeConfigBlockedLabelKey(
    details: PendingActivationFailureDetailsV1 | null | undefined,
    runtimeIssue?: SessionRuntimeIssueV1,
): 'session.pendingMessages.deliveryBlockedReasons.runtimeConfigBlocked' | 'session.pendingMessages.deliveryBlockedReasons.sessionNotStarted' {
    const settingsRefused = runtimeIssue
        ? runtimeIssue.failureCause?.phase !== 'client_start'
        : START_REFUSED_FOR_SETTINGS.has(details?.spawnErrorCode ?? '');
    return settingsRefused ? 'session.pendingMessages.deliveryBlockedReasons.runtimeConfigBlocked'
        : 'session.pendingMessages.deliveryBlockedReasons.sessionNotStarted';
}

type SessionRuntimeIssueSession = Parameters<typeof readSessionOwnerMetadataView>[0];

function presentCloudModelUnavailable(code: string | null | undefined, session?: SessionRuntimeIssueSession | null): string | null {
    let agentId: string;
    if (code === 'cursor_cloud_model_unavailable') {
        agentId = 'cursor';
    } else if (code === 'model_unavailable' && session) {
        // An unqualified model refusal needs the actual Cloud Session's Agent name.
        const descriptor = readRuntimeDescriptorV1FromMetadata(readSessionOwnerMetadataView(session));
        if (!descriptor || !isCloudRuntimeDescriptor(descriptor)) return null;
        agentId = descriptor.agentId;
    } else {
        return null;
    }
    return t('session.runtimeFailure.cloudModelUnavailable', { agent: resolveAgentCatalogTitle(agentId) });
}

/**
 * The single message and next action for input blocked because its Session could not start.
 * The composer's status line renders it; the blocked row and the quota meter add nothing.
 * Account recovery requires a credential or pool refusal; other failures retain their cause.
 */
export function presentSessionActivationFailure(
    details: PendingActivationFailureDetailsV1 | null | undefined,
    runtimeIssue?: SessionRuntimeIssueV1,
    session?: SessionRuntimeIssueSession | null,
): SessionActivationFailurePresentation {
    if (details?.runtimeReason === SHARED_MODEL_ACCESS_REMOVED || isSessionSharedModelAccessRemoved(runtimeIssue?.code, runtimeIssue)) {
        return { message: presentSessionTeamCredentialBindingRejection('access_removed'), recovery: 'choose_model' };
    }
    const reason = runtimeIssue?.code ?? details?.runtimeReason;
    const cloudModelUnavailable = presentCloudModelUnavailable(reason, session);
    if (cloudModelUnavailable) return { message: cloudModelUnavailable, recovery: 'choose_model' };
    const startupRecovery = presentSessionStartupFailureRecovery([reason]);
    if (startupRecovery) return {
        message: startupRecovery.cause,
        ...(startupRecovery.repairGuidance ? { detail: startupRecovery.repairGuidance } : {}),
        recovery: startupRecovery.recovery === 'choose_account' ? startupRecovery.recovery : null,
    };
    const unreachableConversation = presentUnreachableConversation(reason);
    if (unreachableConversation) return isSessionNativeConversationUnreachable(details?.runtimeReason)
        ? { ...unreachableConversation, recovery: 'continue_with_history' } : unreachableConversation;
    if (details?.spawnErrorCode === SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING) return {
        message: describeAgentReadinessCause({ state: 'notInstalled', title: undefined }), recovery: 'agent_setup',
    };
    if (reason === 'no_eligible_member') return {
        message: t('connectedServices.diagnostics.title.no_eligible_group_member'),
        detail: t('connectedServices.diagnostics.body.no_eligible_group_member'),
        recovery: 'choose_account',
    };
    const teamReconnect = teamCredentialReconnectPresentation(runtimeIssue?.teamCredential?.reasonCode ?? readTeamCredentialRefusalCodeV1(reason));
    if (teamReconnect) return { message: teamReconnect.message, recovery: 'choose_model' };
    if (reason === 'connected_service_credential_reconnect_required' || reason === 'connected_service_credential_refresh_unavailable') return {
        message: t(`connectedServices.diagnostics.title.${reason}`),
        detail: t(`connectedServices.diagnostics.body.${reason}`),
        recovery: reason === 'connected_service_credential_reconnect_required' ? 'sign_in_again' : 'choose_account',
    };
    if (reason === 'saved_secret_unavailable') return {
        message: t('session.pendingMessages.deliveryBlockedReasons.savedSecretUnavailable'), recovery: 'new_session' };
    // Access was away for a moment, or the computer keeps nothing to start this Session with. Both arrive as this bare
    // refusal, so the message itself is tried again and the sentence names the new Session as the other way on.
    if (!reason && !details?.spawnErrorCode && details?.reason === 'identity-unavailable') return {
        message: t('session.pendingMessages.deliveryBlockedReasons.startNotPossible'), recovery: 'try_again' };
    if (!reason && details?.reason === 'takeover-required') return {
        message: t('session.pendingMessages.admissionRejected.takeoverRequired'), recovery: null };
    const modelTransition = readSessionModelTransitionFailureStatus(reason);
    if (modelTransition) {
        const cause = presentModelChangeFailureCause(modelTransition, runtimeIssue?.failureCause);
        if (cause) return cause;
        return { message: t(`session.modelTransitionFailure.cause.${modelTransition}`),
            recovery: MODEL_TRANSITIONS_SETTLED_BY_RESTART.has(modelTransition) ? 'restart' : null };
    }
    const fallback = t(resolveRuntimeConfigBlockedLabelKey(details, runtimeIssue));
    return {
        message: presentSessionStartupFailureCause(reason ?? details?.spawnErrorCode, runtimeIssue)
            ?? (runtimeIssue ? t('errors.errorWithCode', { message: fallback, code: runtimeIssue.code }) : fallback),
        recovery: isPendingActivationTeamModelFailureReasonV1(reason) ? 'choose_model'
            : (reason ? PROVIDER_REFUSAL_RECOVERIES[reason] : undefined) ?? null,
    };
}

const SENTENCE_END = /[.!?。！？]$/u;

/** What a line still needs to end as a sentence: nothing, or the locale's end. */
export function readMissingSentenceEnd(line: string): string {
    return SENTENCE_END.test(line.trimEnd()) ? '' : t('errors.sentenceEnd');
}

/**
 * The one failure line every transcript failure row draws: what failed, then its cause or next step, joined by
 * " · " on a single line, and ending as a sentence. A cause owner's two-line pair ("Title\nNext step.") reads as
 * "Title · Next step."; every part after " · " starts as a sentence does ("· Resets Wed 01:31 AM"), and a line whose last part is
 * a label or a fact takes the locale's end. `quoted` is the Agent's own words, kept as written for Find and copy.
 */
export function formatSessionFailureLine(parts: readonly (string | null | undefined)[], quoted?: string | null): string | null {
    const segments = parts.flatMap(part => part?.split('\n') ?? []).map(part => part.trim()).filter(Boolean)
        .map((part, index) => index === 0 ? part : `${part.charAt(0).toLocaleUpperCase()}${part.slice(1)}`);
    const words = quoted?.trim();
    if (words) segments.push(words);
    if (segments.length === 0) return null;
    const line = segments.join(' · ');
    return `${line}${readMissingSentenceEnd(line)}`;
}

/** What stopped a turn that Work history says failed. */
export function readSessionTurnHaltCause(issue: Pick<Partial<SessionRuntimeIssueV1>, 'code' | 'source'>): 'computer' | 'limit' | 'failed' {
    if (issue.code === SESSION_HOST_LOST_TURN_ISSUE_CODE) return 'computer';
    return isUsageLimitedRuntimeIssue(issue) ? 'limit' : 'failed';
}

/** Whether a runtime issue is a usage limit: the one rule the failure line and a failed task's route choice share. */
export function isUsageLimitedRuntimeIssue<Issue extends Readonly<{ code?: string | null; source?: string | null }>>(
    issue: Issue | null | undefined,
): issue is Issue & (Readonly<{ source: 'usage_limit' }> | Readonly<{ code: 'usage_limit' }>) {
    return issue?.source === 'usage_limit' || issue?.code === 'usage_limit';
}

/** The Home refused the turn because the Account's Agents working at once are all taken: stopping one frees a place, no reset does. */
export function isAgentsAtOnceLimitIssue(issue: Pick<SessionRuntimeIssueV1, 'failureCause'> | null | undefined): boolean {
    return issue?.failureCause?.code === 'concurrent_interactive_runs_limit';
}

/**
 * A refused model where no Session can be restarted (a reviewer, a Workflow step, a Run): what happened to that
 * work, never the Session's restart or new-Session advice. A model the Agent can't take at all asks for another one,
 * since running it again with the same model fails the same way.
 */
const MODEL_TRANSITION_FAILURE_WITHOUT_RESTART = {
    restart_required: 'session.modelTransitionFailure.withoutRestart.chooseAnotherModel',
    unsupported: 'session.modelTransitionFailure.withoutRestart.chooseAnotherModel',
    superseded: 'session.modelTransitionFailure.cause.superseded',
    apply_failed: 'session.modelTransitionFailure.withoutRestart.notStarted',
    team_account_not_restored: 'session.modelTransitionFailure.withoutRestart.notStarted',
    publication_failed_rolled_back: 'session.modelTransitionFailure.withoutRestart.notStarted',
    reconciliation_required: 'session.modelTransitionFailure.withoutRestart.unconfirmed',
    owner_unavailable: 'session.modelTransitionFailure.withoutRestart.machineUnreachable',
} as const satisfies Record<SessionModelTransitionFailureStatusV1, TranslationKeyNoParams>;

/** The model failures whose own words ask for a restart. */
const MODEL_TRANSITIONS_SETTLED_BY_RESTART: ReadonlySet<SessionModelTransitionFailureStatusV1> =
    new Set(['restart_required', 'reconciliation_required']);

/** The change never reached the Session's machine: the connection was refused before anything was sent. */
function isModelChangeMachineUnreachable(status: SessionModelTransitionFailureStatusV1 | null, failureCause: Parameters<typeof presentModelChangeFailureCause>[1]): boolean {
    return status === 'apply_failed' && failureCause?.code === 'native_agent_privileged_effect_authority_unavailable'
        && failureCause.actionCause?.phase === 'agent_runtime.daemon_connect';
}

export function presentModelChangeFailureCause(
    status: SessionModelTransitionFailureStatusV1 | null,
    failureCause: SessionRuntimeIssueV1['failureCause'],
    modelId?: string,
): SessionActivationFailurePresentation | null {
    const code = failureCause?.code;
    if (isModelChangeMachineUnreachable(status, failureCause)) {
        return { message: t('session.modelTransitionFailure.cause.owner_unavailable'), recovery: null };
    }
    if (status !== null) {
        const recovery = presentSessionStartupFailureRecovery([code]);
        if (recovery?.recovery === 'choose_account') return { message: recovery.message, recovery: 'choose_model' };
    }
    if (status === 'apply_failed' && (code === 'session_team_credential_binding_rejected' || isDirectSharedSignInWaitCodeV1(code))) {
        const message = resolveSessionStartupFailureCause(code, undefined, failureCause);
        return message ? { message, recovery: 'choose_model' } : null;
    }
    if (status === 'apply_failed' && (code === 'provider_model_not_found' || failureCause?.failureReason === 'model_selection_invalid')) {
        return {
            message: modelId ? t('session.startFailure.namedModelUnavailable', { modelId }) : t('session.startFailure.modelUnavailable'),
            recovery: 'choose_model',
        };
    }
    return (status === 'apply_failed' && code === 'agent_own_model_unavailable')
        || (status === 'unsupported' && code === 'agent_conversation_stays_with_provider')
        ? { message: t(`session.startFailure.cause.${code}`), recovery: 'choose_model' } : null;
}

// The daemon retains its diagnostic preview for the CLI and Technical details. Session history
// uses the typed endpoint code to say what happened and what the person can do about it.
const PROVIDER_ENDPOINT_TRANSCRIPT_COPY: Readonly<Partial<Record<ProviderErrorCodeV1, TranslationKeyNoParams>>> = {
    provider_endpoint_rate_limited: 'session.providerEndpointFailure.rateLimited',
    provider_endpoint_unreachable: 'session.providerEndpointFailure.unreachable',
    provider_endpoint_unavailable: 'session.providerEndpointFailure.unavailable',
    provider_endpoint_auth_required: 'session.providerEndpointFailure.authRequired',
};

function presentProviderFailureCopy(error: ProviderErrorV1): string {
    const presented = presentProviderError(error);
    return `${t(presented.titleKey)}\n${t(presented.descriptionKey)}`;
}

function presentProviderKeyRefusal(code: string | undefined, hasConnectedAccount: boolean) {
    if (code !== 'provider_endpoint_unauthorized') return null;
    const error = createProviderErrorV1(code);
    return { error, message: hasConnectedAccount ? t('session.providerEndpointFailure.unauthorized') : presentProviderFailureCopy(error) };
}

export function presentSessionProviderCreditRequired(
    code: unknown,
    cause?: Readonly<{ httpStatus?: number | null; failureReason?: string }>,
): string | null {
    if (code === CLOUD_MESSAGE_REFUSED || cause?.failureReason === 'plan') return null;
    return code === 'claude_billing_error' || code === 'billing_error' || cause?.httpStatus === 402
        ? t(PROVIDER_CREDIT_REQUIRED_DESCRIPTION_KEY) : null;
}

export function isSessionProviderCapacityFailure(issue: SessionRuntimeIssueV1): boolean {
    return isProviderRuntimeCapacityFailureV1(issue);
}

export function isSessionProviderCreditExhausted(issue: SessionRuntimeIssueV1 | null | undefined): boolean {
    return issue?.source === 'usage_limit' && issue.failureCause?.providerErrorCode === 'billing_error';
}

function presentAttachmentRefusalRecovery(
    issue: SessionRuntimeIssueV1 | null | undefined,
    nativeTranscriptFailureText?: string,
): string | null {
    const cause = issue?.failureCause;
    if (issue?.status !== 'failed' || issue.source !== 'agent_session_error'
        || issue.inputRejected || cause?.phase !== 'turn') return null;
    const message = cause.providerErrorMessage?.trim() ?? '';
    // Some programs only preserve the native reason in the private transcript's failure line.
    const pictureUnsupported = /(?:^|:\s*)This model does not support image inputs\.?$/i;
    if (pictureUnsupported.test(message) || pictureUnsupported.test(nativeTranscriptFailureText?.trim() ?? '')) {
        return t('session.rollback.rewind.unsupportedImageRecovery');
    }
    const refusedMedia = /^Invalid (?:image|audio) in your last message\./i.test(message)
        || (cause.httpStatus === 400 && /^messages\.\d+\.content\.\d+\.(?:image|audio)\./i.test(message));
    return refusedMedia ? t('session.rollback.rewind.refusedAttachmentRecovery') : null;
}

/** Localized words for the Protocol owner's closed turn refusals. */
export function presentProviderRuntimeRefusal(issue: SessionRuntimeIssueV1 | null | undefined): string | null {
    if (isSessionProviderCreditExhausted(issue)) return t('session.runtimeFailure.providerCreditExhausted');
    if (issue?.code === 'cloud_credential_missing') return t('session.startFailure.cause.credential_unavailable');
    const cause = issue?.failureCause;
    if ((issue?.source === 'agent_session_error' || issue?.source === 'agent_status_error') && issue.code === CLOUD_MESSAGE_REFUSED) {
        const message = t('session.startFailure.cause.cloud_message_refused');
        return cause?.httpStatus === undefined ? message : `${message} (${t('runs.runDetails.httpStatus', { status: cause.httpStatus })})`;
    }
    if ((issue?.source === 'agent_session_error' || issue?.source === 'agent_status_error')
        && cause?.phase === 'turn' && cause.providerErrorCode === 'CyberPolicy') return t('session.runtimeFailure.contentFlagged');
    const refusal = issue && !readSessionRuntimeIssueNativeAuthAgentId(issue) ? readProviderRuntimeRefusalV1(issue) : undefined;
    if (!refusal) return null;
    switch (refusal.kind) {
        case 'capacity': return t('session.usageLimitRecovery.overloadTitle');
        case 'plan': return t('session.runtimeFailure.providerPlanEnded');
        case 'billing': return t('session.runtimeFailure.providerCreditRequired');
        case 'rateLimited': return t('session.providerEndpointFailure.rateLimited');
        case 'forbidden': return t('session.runtimeFailure.providerRefused');
        case 'credentialRejected': return t('session.providerEndpointFailure.unauthorized');
        case 'unavailable': return t('session.providerEndpointFailure.unavailable');
        // The provider's own reason says more than its status.
        case 'httpStatus': return cause?.httpStatus === undefined || cause.providerErrorMessage ? null
            : t('session.runtimeFailure.providerRefusedStatus', { status: cause.httpStatus });
    }
}

/** Present the typed cause, reported reset and recovery supported by the carried Connected Account context. */
/** The failure of the last turn beside work that goes on: "Last turn failed: Claude isn’t signed in". */
export function describeSessionLastTurnFailure(issue: SessionRuntimeIssueV1 | null | undefined): string {
    const presented = presentSessionRuntimeIssue(issue);
    if ((readVisitorFailureCode(issue?.code) || issue?.code === SESSION_CLOUD_DISCONNECTED_TURN_ISSUE_CODE
        || issue?.code === SESSION_CLOUD_ANSWER_SAVE_FAILED_TURN_ISSUE_CODE) && presented.summary) return presented.summary;
    const reason = presentSessionAgentAuthRequired(issue)?.title
        ?? (presented.unexplained ? presented.transcriptSummary : presented.summary);
    return reason ? t('status.lastTurnFailedBecause', { reason }) : t('status.lastTurnFailed');
}

export function presentSessionRuntimeIssue(issue: SessionRuntimeIssueV1 | null | undefined, context?: Readonly<{
    session?: SessionRuntimeIssueSession | null;
    /** The surface's own failure text that wraps this issue (a worker's result), when it has one. */
    failureText?: string | null;
    /** The runtime-applied owner binding, never a pending selection or catalog guess. */
    appliedProviderBinding?: Pick<SessionProviderBindingMetadataV1, 'connectionId' | 'displaySnapshot'> | null;
    /** The surface has no Session the person can restart: a reviewer, a Workflow step or a Run. */
    sessionRestart?: 'unavailable';
    nativeTranscriptFailureText?: string;
    configuredAgentTitle?: string;
    nowMs?: number;
}>): Readonly<{
    message: string | null;
    /**
     * One plain line: the localized cause, otherwise that the Agent stopped with an error. The Agent's own
     * diagnostics stay in `details`. A bounded spend-cap sentence explains a known limit.
     */
    summary: string | null;
    /** When present, replaces the stored diagnostic preview in Session history. */
    transcriptSummary: string | null;
    retryAttachment?: true;
    /** A localized history line whose native reason belongs in Technical details. */
    transcriptNativeReasonInDetails?: true;
    /** A next step for a failed Session turn that keeps the original diagnosis visible. */
    transcriptRecovery: string | null;
    /** A named-model diagnostic left inline by the original provider refusal. */
    transcriptModelDetail: string | null;
    /** True when no known cause explains the failure, so `summary` is only the plain fallback line. */
    unexplained: boolean;
    cause: string | null;
    details: string | null;
    /** The same raw cause as labelled lines for the one Technical details disclosure. */
    technicalLines: readonly Readonly<{ key: string; label: string; value: string }>[];
    reset: string | null;
    recovery: string | null;
    recoveryAction: 'choose_model' | null;
    providerFailure?: Readonly<{ sourceLabel: string; recovery: ProviderConnectionReviewRecovery }>;
    providerKeyError?: ProviderErrorV1;
}> {
    const providerCode = ProviderErrorCodeV1Schema.safeParse(issue?.code);
    const preparationCause = issue?.failureCause?.preparationCause;
    const attachmentFailure = presentComposerAttachmentFailure(issue);
    const modelTransition = readSessionModelTransitionFailureStatus(issue?.code);
    const directTranscriptCopy = providerCode.success ? PROVIDER_ENDPOINT_TRANSCRIPT_COPY[providerCode.data] : undefined;
    const carriedCauseCode = directTranscriptCopy ? undefined : issue?.failureCause?.code;
    const carriedProviderCode = carriedCauseCode ? ProviderErrorCodeV1Schema.safeParse(carriedCauseCode) : undefined;
    const keyRefusal = modelTransition ? null : presentProviderKeyRefusal(
        providerCode.success ? providerCode.data : carriedCauseCode, Boolean(issue?.usageLimit?.connectedService),
    );
    const cursorBillingCause = issue?.code === 'cursor_payment_method_required'
        ? t('session.runtimeFailure.cursorPaymentMethodRequired') : null;
    const lostProviderConnection = readProviderConnectionLostPreview(issue?.code)
        ? t('session.runtimeFailure.cursorProviderConnectionReset') : null;
    const providerRefusal = presentProviderRuntimeRefusal(issue);
    const credentialRecovery = issue?.source === 'auth_error' ? providerRefusal : null;
    const transcriptCopy = directTranscriptCopy
        ?? (carriedProviderCode?.success ? PROVIDER_ENDPOINT_TRANSCRIPT_COPY[carriedProviderCode.data] : undefined);
    const turnProviderUnavailable = (issue?.failureCause?.phase === 'turn' || issue?.failureCause?.phase === 'turn_start')
        && transcriptCopy === 'session.providerEndpointFailure.unavailable' ? t(transcriptCopy) : null;
    const nestedProviderCode = ProviderErrorCodeV1Schema.safeParse(`provider_${issue?.failureCause?.providerErrorCode}`);
    const providerRecovery = providerCode.success ? createProviderErrorV1(providerCode.data).action
        : nestedProviderCode.success ? createProviderErrorV1(nestedProviderCode.data).action : null;
    const modelReconciliationReason = issue?.code === 'agent_startup_model_reconciliation_failed'
        ? issue.failureCause?.failureReason : null;
    const rejectedTurnModel = issue?.failureCause?.phase === 'turn'
        && issue.failureCause.failureReason === 'model_selection_invalid';
    const accountModelRefusal = issue?.code === 'provider_model_not_found'
        && issue.failureCause?.phase === 'turn'
        && issue.failureCause.providerErrorCode === 'model_not_supported'
        ? t('session.runtimeFailure.cloudModelUnavailable', { agent: resolveAgentCatalogTitle('codex') })
        : null;
    const turnModelUnavailable = presentCloudModelUnavailable(issue?.code, context?.session) ?? accountModelRefusal ?? (rejectedTurnModel
        ? t(issue.failureCause.providerErrorCode === 'provider.no-route'
            ? 'session.runtimeFailure.openCodeRouteUnavailable' : 'session.startFailure.modelUnavailable')
        : null);
    const sharedModelAccessRemoved = isSessionSharedModelAccessRemoved(issue?.code, issue)
        ? presentSessionTeamCredentialBindingRejection('access_removed') : null;
    const recoveryAction = sharedModelAccessRemoved !== null || turnModelUnavailable !== null || providerRecovery === 'choose_model' || providerRecovery === 'review_compatibility'
        || (issue && PROVIDER_REFUSAL_RECOVERIES[issue.code] === 'choose_model')
        || issue?.code === 'team_credential_model_selection_required'
        || (issue?.usageLimit?.limitCategory === 'plan_invalid' && issue.usageLimit.quotaScope === 'model')
        || (issue?.source === 'auth_error' && issue.teamCredential !== undefined)
        || modelReconciliationReason === 'model_selection_required'
        || modelReconciliationReason === 'model_selection_invalid'
        ? 'choose_model' as const : null;
    const resetAtMs = issue?.usageLimit?.resetAtMs ?? null;
    const resetNowMs = resetAtMs === null ? null : context?.nowMs ?? nowServerMs();
    // A refused model change happens in a running Session, so it is never a start failure: its title, then the
    // cause with its next step. The Agent's own words stay in Details.
    const modelChangeCause = presentModelChangeFailureCause(modelTransition, issue?.failureCause)?.message;
    const withoutRestart = modelTransition && context?.sessionRestart === 'unavailable'
        ? isModelChangeMachineUnreachable(modelTransition, issue?.failureCause)
            ? t(MODEL_TRANSITION_FAILURE_WITHOUT_RESTART.owner_unavailable)
            : modelChangeCause ?? t(MODEL_TRANSITION_FAILURE_WITHOUT_RESTART[modelTransition])
        : null;
    const transitionTitle = modelTransition && !withoutRestart ? t('session.modelTransitionFailure.title') : null;
    // OpenCode answers this for its free models, which it uses when it has no key: the way on is a sign-in or a key.
    const freeModelsLimit = issue?.agentId && isUsageLimitedRuntimeIssue(issue) && issue.failureCause?.providerErrorCode === 'FreeUsageLimitError'
        ? t('session.runtimeFailure.freeModelsLimit', { agent: resolveAgentCatalogTitle(issue.agentId) }) : null;
    const visitorFailure = issue?.inputRejected ? null : readVisitorFailureCode(issue?.code);
    const setupFailure = presentSetupProcessFailure(issue?.failureCause?.finiteCommandFailure);
    const outputLimit = issue?.code === AGENT_TURN_OUTPUT_LIMIT ? t('session.runtimeFailure.outputLimit') : null;
    const spendLimitReason = issue?.source === 'usage_limit' && issue.failureCause?.providerErrorMessage
        && readCodexSpendLimitCode(issue.failureCause.providerErrorCode) !== undefined
        ? presentExecutionRunTurnFailure(issue.failureCause) : null;
    const unknownTurnOutcome = issue?.code === 'outcome_unknown' && issue.source === 'agent_session_error'
        ? t('session.transcriptTurnEnd.outcomeUnknown', {
            agent: issue.agentId ? resolveAgentCatalogTitle(issue.agentId) : undefined,
        }) : null;
    const agentName = issue?.agentId ? resolveAgentCatalogTitle(issue.agentId) : undefined;
    const missingTerminalAgent = issue?.code === SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING ? formatSessionFailureLine([
        describeAgentReadinessCause({ title: agentName, state: 'notInstalled' }),
        agentName ? t('settingsAgents.detailPage.installTitle', { agent: agentName }) : null,
    ]) : null;
    const mcpStartupFailure = presentMcpStartupFailure(issue?.failureCause, issue?.agentId);
    const managedStartupExit = readManagedStartupExit(issue?.failureCause);
    const programEnd = presentAgentProgramEnd(issue);
    const localized = sharedModelAccessRemoved ?? attachmentFailure ?? mcpStartupFailure ?? keyRefusal?.message ?? missingTerminalAgent ?? unknownTurnOutcome ?? outputLimit ?? setupFailure ?? spendLimitReason ?? turnModelUnavailable ?? (visitorFailure ? t(VISITOR_FAILURE_COPY[visitorFailure]) : null) ?? cursorBillingCause ?? lostProviderConnection ?? freeModelsLimit ?? withoutRestart ?? modelChangeCause ?? (modelTransition ? t(`session.modelTransitionFailure.cause.${modelTransition}`)
        : issue?.code === SESSION_CLOUD_DISCONNECTED_TURN_ISSUE_CODE ? t('session.transcriptTurnEnd.cloudDisconnected', {
            agent: issue.agentId ? resolveAgentCatalogTitle(issue.agentId) : undefined,
        })
        : issue?.code === SESSION_CLOUD_ANSWER_SAVE_FAILED_TURN_ISSUE_CODE ? t('session.transcriptTurnEnd.cloudAnswerSaveFailed', {
            agent: issue.agentId ? resolveAgentCatalogTitle(issue.agentId) : undefined,
        })
        : issue?.code === SESSION_HOST_LOST_TURN_ISSUE_CODE ? t('session.transcriptTurnEnd.cutOff')
        : presentSessionContinuationFailure(issue)?.message ?? credentialRecovery
            ?? turnProviderUnavailable ?? presentSessionStartupFailureCause(issue?.code, issue ?? undefined,
                undefined, undefined, undefined, context?.configuredAgentTitle) ?? providerRefusal ?? programEnd);
    // The way on names what the Session lost; why the switch was refused stands before it.
    const teamAccountNotRestored = modelTransition === 'team_account_not_restored';
    const refusedBecause = teamAccountNotRestored && !withoutRestart
        ? transcriptCopy ? t(transcriptCopy) : providerRefusal
            ?? (carriedProviderCode?.success ? t(presentProviderError(createProviderErrorV1(carriedProviderCode.data)).titleKey) : null)
        : null;
    const inputFailureKey = issue?.inputRejected ? getTerminalInputFailureLabelKey(issue.code) : null;
    const inputRefusal = issue?.code === INPUT_STOPPED_BEFORE_READ ? t('session.runtimeFailure.inputStopped')
        : inputFailureKey ? t(inputFailureKey)
        : missingTerminalAgent ? missingTerminalAgent
        : issue?.inputRejected && !localized && !transcriptCopy && !isUsageLimitedRuntimeIssue(issue)
        ? t('session.runtimeFailure.inputRejected') : null;
    const message = transitionTitle ? formatSessionFailureLine([transitionTitle, refusedBecause, localized])
        : presentSessionStartupFailureRecovery([issue?.code])?.message ?? localized ?? inputRefusal ?? issue?.sanitizedPreview ?? null;
    const requestId = issue?.failureCause?.requestId ?? preparationCause?.requestId;
    const httpStatus = issue?.failureCause?.httpStatus;
    const carrierFailure = issue?.failureCause?.carrierFailure;
    // A usage limit is said as the limit itself; the provider's advice stays in Details.
    const usageLimited = isUsageLimitedRuntimeIssue(issue);
    const summary = issue ? sharedModelAccessRemoved ?? (recoveryAction === 'choose_model' && issue.source !== 'team_credential'
        && issue.code !== 'agent_startup_model_reconciliation_failed'
        ? turnModelUnavailable ?? t('session.startFailure.modelUnavailable') : null)
        ?? transitionTitle ?? localized ?? inputRefusal ?? (usageLimited ? t('session.usageLimitRecovery.banner.title') : null)
        ?? t('errors.agentStoppedWithError') : null;
    const rawText = context?.failureText
        ?? (rejectedTurnModel || mcpStartupFailure || managedStartupExit ? issue?.failureCause?.providerErrorMessage : undefined)
        ?? issue?.sanitizedPreview;
    const raw = rawText == null ? null : redactBugReportSensitiveText(rawText);
    const binding = context?.appliedProviderBinding;
    const providerFailure = binding && issue && (PROVIDER_REFUSAL_RECOVERIES[issue.code] === 'review_connection'
        || issue.failureCause?.failureReason === 'authentication_required' && !presentSessionAgentAuthRequired(issue))
        ? {
            sourceLabel: presentProviderConnectionSnapshotSourceLabel(binding.displaySnapshot),
            recovery: { action: 'review_connection', connectionId: binding.connectionId } satisfies ProviderConnectionReviewRecovery,
        } : null;
    return {
        recoveryAction,
        ...(providerFailure ? { providerFailure } : {}),
        ...(keyRefusal ? { providerKeyError: keyRefusal.error } : {}),
        summary,
        ...(mcpStartupFailure || managedStartupExit ? { transcriptNativeReasonInDetails: true } : {}),
        ...(attachmentFailure ? { retryAttachment: true as const } : {}),
        transcriptSummary: teamAccountNotRestored ? null : sharedModelAccessRemoved ?? attachmentFailure ?? mcpStartupFailure ?? (managedStartupExit ? localized : null) ?? keyRefusal?.message ?? unknownTurnOutcome ?? outputLimit ?? setupFailure ?? turnModelUnavailable ?? cursorBillingCause ?? lostProviderConnection ?? (transcriptCopy ? t(transcriptCopy) : inputRefusal ?? providerRefusal
            // The stored line carries the bare code; these say which switch or access to look at.
            ?? (issue && (PROVIDER_REFUSAL_RECOVERIES[issue.code] === 'review_connection'
                || (issue.source === 'dependency_failure' && preparationCause)) ? localized : null) ?? (localized === programEnd ? programEnd : null)),
        transcriptRecovery: context?.sessionRestart === 'unavailable'
            ? null : presentAttachmentRefusalRecovery(issue, context?.nativeTranscriptFailureText),
        transcriptModelDetail: !rejectedTurnModel && issue?.code === 'provider_model_not_found'
            ? issue.failureCause?.providerErrorMessage ?? null : null,
        unexplained: summary === t('errors.agentStoppedWithError'),
        cause: message,
        details: issue ? [raw !== summary ? raw : null, issue.code, issue.failureCause?.code, issue.failureCause?.providerErrorCode,
            issue.failureCause?.phase, preparationCause?.code, httpStatus,
            carrierFailure ? `${carrierFailure.closingSide}: ${carrierFailure.closingStage}` : null,
            requestId ? t('session.startFailure.requestId', { id: requestId }) : null].filter(value => value != null).join('\n') : null,
        technicalLines: issue ? [
            raw && raw !== summary ? { key: 'output', label: t('toolView.output'), value: raw } : null,
            { key: 'code', label: t('common.error'), value: issue.code },
            issue.failureCause?.phase ? { key: 'phase', label: t('approvals.failureTechnicalLabels.phase'), value: issue.failureCause.phase } : null,
            issue.failureCause?.code && issue.failureCause.code !== issue.code ? { key: 'cause-code', label: t('approvals.failureTechnicalLabels.causeCode'), value: issue.failureCause.code } : null,
            preparationCause && preparationCause.code !== issue.code && preparationCause.code !== issue.failureCause?.code
                ? { key: 'preparation-cause-code', label: t('approvals.failureTechnicalLabels.causeCode'), value: preparationCause.code } : null,
            issue.failureCause?.providerErrorCode ? { key: 'provider-code', label: t('approvals.failureTechnicalLabels.providerCode'),
                value: String(issue.failureCause.providerErrorCode) } : null,
            httpStatus === undefined ? null : { key: 'http-status', label: t('approvals.failureTechnicalLabels.httpStatus'), value: String(httpStatus) },
            carrierFailure ? { key: 'connection', label: t('approvals.failureTechnicalLabels.connection'),
                value: `${carrierFailure.closingSide}: ${carrierFailure.closingStage}` } : null,
            requestId ? { key: 'request-id', label: t('approvals.failureTechnicalLabels.requestId'), value: requestId } : null,
        ].filter(line => line !== null) : [],
        message: message && requestId ? `${message}\n${t('session.startFailure.requestId', { id: requestId })}` : message,
        recovery: issue?.usageLimit?.connectedService ? t('session.usageLimitRecovery.actions.switchAccountNow') : null,
        reset: resetAtMs !== null && resetNowMs !== null && !hasSessionUsageLimitResetElapsed(resetAtMs, resetNowMs)
            && Number.isFinite(new Date(resetAtMs).getTime())
            ? formatLimitReset(resetAtMs, resetNowMs)
            : null,
    };
}
