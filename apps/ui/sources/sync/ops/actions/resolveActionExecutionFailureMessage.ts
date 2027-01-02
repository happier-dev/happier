import { installableFailureReason } from '@/components/machines/installables/installableFailureReason';
import { isProjectCopyDestinationOccupied } from '@/components/projects/activation/projectCopyDestinationOccupied';
import { ARTIFACT_SOURCE_OUTSIDE_FOLDER_ERROR_V1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { ARTIFACT_VIEW_ONLY_V1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { DatabaseAccessRefusalV1Schema, type DatabaseAccessRefusalV1 } from '@happier-dev/protocol/databases/databaseAccessSummaryV1';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm';
import { AgentQuestionAnswerRefusalV1Schema, type AgentQuestionAnswerRefusalV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';
import { readRoleLeftOutV1 } from '@happier-dev/protocol/prompts/roles/roleLeftOutV1';
import { isAccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client';
import { NotificationsNotifyMeResultV1Schema, type NotificationsNotifyMeResultV1 } from '@happier-dev/protocol/account/notifications/notifyMeV1';
import { API_TOKEN_ENCRYPTED_CONTENT_REFUSAL, API_TOKEN_PRESENT_USER_REFUSAL } from '@happier-dev/protocol/auth/accountApiTokenCredentialV1';
import { describeAccountRoleSettingsStartRefusalV1, REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { REASONING_EFFORT_NOT_ALLOWED } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { isMachineDaemonRpcUnsupportedError, KEEP_ENCRYPTION_KEYS_COMMAND } from '@/sync/domains/machines/machineDaemonRpcErrors';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import { isMachineOnline } from '@/sync/domains/machines/reachability/machinePresence';
import { getMachineSentenceName, readMachineName } from '@/utils/sessions/machineDisplayNames';
import { describeMissingMachinePrograms } from '@/sync/domains/machines/agentIsolationUnavailableCopy';
import { describeMachineRestartBlockedFailure } from '@/sync/domains/machines/restartBlockedCopy';
import { resolveSshSignInFailureCopy } from '@/sync/domains/machines/sshSignInFailureCopy';
import { isDemoUnavailable } from '@/sync/runtime/demoUnavailable';
import { VENDOR_HANDOFF_UNSUPPORTED } from '@happier-dev/agents';
import { isManagedPowerOrDeleteActionIdV1, MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1, MANAGED_INSPECT_ACTION_ID_V1, MANAGED_REBUILD_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { MACHINE_PRESET_ARCHIVE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/machinePresetActionIdsV1';
import { MANAGED_LIFECYCLE_PENDING } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import { readManagedWakeFailureCopyKind } from '@happier-dev/protocol/machines/managed/managedWakeFailureCopy';
import { MACHINE_MANAGE_REQUIRED } from '@happier-dev/protocol/machines/machineAccessV1';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isDesignRepositoryMachineAccessRefusal } from '@/sync/domains/machines/readContributedActionMachineAccess';
import { RESTRICTED_MACHINE_REASON } from '@happier-dev/protocol/sessions/creation/requesterCustodyAccessV1';
import type { PendingActivationHoldReasonV1 } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import { INPUT_STOPPED_BEFORE_READ, PROVIDER_REJECTED_BEFORE_ACCEPTANCE } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { SESSION_MODEL_CHOICE_BY_OWNER_V1, SESSION_MODEL_NOT_SAVED_V1, SessionModelTransitionResultV1Schema } from '@happier-dev/protocol/sessions/control/modelTransitionV1';
import { GEMINI_ACP_CREDENTIALS_UNAVAILABLE, SessionRuntimeTeamCredentialDenialDetailsV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { SESSION_ROLE_NOT_SAVED_V1 } from '@happier-dev/protocol/prompts/roles/sessionRoleEditV1';
import { readPluginUiOpenSurfaceFailureReasonV1, type PluginUiActionFailureV1, type PluginUiActionFailurePresentationV1 } from '@happier-dev/protocol/plugins/ui/client';
import { readSafeFailureDetails } from '@/utils/errors/actionFailureDetails';
import { lockedArtifactLine, presentArtifactWaitingForAccess } from '@/components/artifacts/presentLockedArtifact';
import { formatApprovalStatusLabel } from '@/components/approvals/approvalStatusLabel';
import { isPluginError } from '@happier-dev/protocol/plugins/errors';
import { readPluginActionFailureAuthorPayload } from '@happier-dev/protocol/plugins/actions/invocation';
import { PluginDiagnosticRemediationV1Schema } from '@happier-dev/protocol/daemon/pluginContributionIntrospection';
import { isActionOutcomeUnknownErrorCodeV1, isActionTurnedOffErrorCode, readActionApprovalDeclineDisposition, readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DiscussionErrorCodeV1Schema } from '@happier-dev/protocol/discussions/api';
import { MachineElevationFailureV1Schema } from '@happier-dev/protocol/machines/adminAccessV1';
import { MachineReachabilityNativeFailureDetailsV1Schema } from '@happier-dev/protocol/machines/reachability/actionsV1';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { MACHINE_RPC_UNREACHABLE_ERROR_CODE, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { isDeploymentTelemetryNotSetUpV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { deploymentPrivateRepositoryNeedsOwnerV1, readDeploymentInstallationReplacementRefusalV1, readDeploymentMoveStorageFailureDetailsV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { readDeploymentRefusalRecoveryText } from '@/components/projects/deployments/deploymentRecoveryText';
import { PRIVATE_BINARY_STORAGE_UNAVAILABLE_CODE_V1 } from '@happier-dev/protocol/storage/binaryBlobV1';
import { FeatureDecisionSchema } from '@happier-dev/protocol/features/decision';
import { isTeamActiveSubscriptionRequiredV1, isTeamSeatPriceConfirmationRequiredV1, readTeamCreationPolicyRefusalV1 } from '@happier-dev/protocol/teams';
import { PLUGIN_WEBHOOK_HEARTBEAT_DISABLED_V1, PLUGIN_WEBHOOK_HEARTBEAT_ENROLL_FAILURE_PHASE_V1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { teamsCreateRefusalText } from '@/components/settings/teams/collection/teamsCreateGuidanceText';

import { DEFAULT_LANGUAGE, getPreferredLanguage, getTranslationValue, t, tLoose } from '@/text';
import { presentProviderError } from '@/providers/connection/errorPresentation';
import { describeOwnUnreadableKey } from '@/providers/connection/unreadableKey';
import { ProviderErrorCodeV1Schema, ProviderErrorV1Schema } from '@happier-dev/protocol/providers/errors';
import { normalizeSpawnSessionErrorDetail } from '@happier-dev/protocol/spawnSession';
import { readProviderRefusalCodeV1 } from '@happier-dev/protocol/providers/refusalTextV1';
import { connectedServiceUxDiagnosticBodyKey } from '@/components/sessions/connectedServices/diagnostics/connectedServiceUxDiagnostics';
import { describeManagedAcquisitionRefusal } from './managedAcquisitionFailureCopy';
import { describeRequesterAccountMaterialUnavailable } from './describeRequesterAccountMaterialUnavailable';
import { isMachineAgentStartRefusalCode } from '@/components/machines/agents/machineAgentStartRefusalCode';
import { describeLeveledSettingStartRefusal } from '@/components/settings/levels/leveledSettingStartWords';
import { discussionFailureLabel } from '@/components/discussions/discussionFailureLabel';
import { describeUploadFailure } from '@/components/transfers/describeUploadFailure';
import { getSessionInputFailureLabelKey } from '@/components/sessions/pending/pendingMessageVisualState';
import { isDirectSharedSignInWaitCodeV1, readTeamCredentialRefusalCodeV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { presentPoolWithoutAccount, presentExecutionRunStartupUnavailable, presentModelChangeFailureCause, presentRunTeamCredentialRejection, presentSessionStartupFailureCause, presentSessionStartupFailureRecovery, presentSharedPoolSignInRefusal, readExecutionRunTeamCredentialRejection, readTeamCredentialRefusalCauseReason } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { readTransientAvailabilityFailure } from '@/utils/errors/transientAvailability';
import { isFetchTransportFailure } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { presentStartSavedSecretUnavailable, readSessionSpawnNewFailure, resolveSessionSpawnErrorDetailFailureMessage, resolveSessionSpawnNewResultFailureMessage, type SessionSpawnFailureCodePlacement } from './sessionSpawnFailurePresentation';
import { resolveApprovalNotSupportedDescriptionKey, resolveExternalActionEnvelopeRefusalCopy, resolveHomeMintUpgradeRefusalCopy, resolveMachineAvailabilityReasonCopy, resolveRequesterAccountMaterialCauseCopy, describeSavedContentAuthorshipRefusal, resolveMachineCustodyRefusalCopy, resolveMachineTargetUnavailableReasonCopy, resolveMachineUnsupportedOperationReasonCopy, resolvePluginSurfaceStaleReasonMessage, resolveReasonCopy, resolveTeamAuthenticationRefusalCopy, type MachineUnsupportedOperationContext } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { resolveFeatureAvailabilityArm } from '@/hooks/server/resolveFeatureAvailabilityArm';
import { teamCredentialReconnectPresentation } from '@/components/settings/teams/credentials/sourceHealthPresentation';
import { getUiFeatureDefinition } from '@/sync/domains/features/featureRegistry';
import { readSessionInputHeldCauseV1, type SessionInputHeldCauseV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';

function asRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

export function describeWidgetPublicProfileRefusal(code: unknown): string | null {
    return code === 'widget_public_profile_presentation_unavailable' ? t('widgetAdd.refusals.publicPresentationUnavailable') : null;
}

/**
 * Why the Home refused a widget's inputs, from the refusal's own field reasons: the first field that names a
 * cause the person can act on decides, so a locked Session, a choice that is gone and choices that could not
 * load each say so. A refusal with no such reason keeps the general sentence.
 */
function readWidgetInputsInvalidMessage(details: unknown): string {
    const fields = asRecord(details)?.fields;
    for (const field of Array.isArray(fields) ? fields : []) {
        const record = asRecord(field);
        if (!record) continue;
        const publicRefusal = describeWidgetPublicProfileRefusal(record.reasonCode);
        if (publicRefusal) return publicRefusal;
        if (record.status === 'denied') return t('widgetAdd.refusals.inputsAccessDenied');
        if (record.status === 'unavailable') return t('widgetAdd.refusals.inputsChoicesUnavailable');
        if (record.reasonCode === 'input_type_option_invalid' || record.reasonCode === 'widget_input_option_unavailable') return t('widgetAdd.refusals.inputsChoiceGone');
    }
    return t('widgetAdd.refusals.inputsInvalid');
}

/** Widget write refusals whose reason and next step the person can act on; any other code keeps the caller's fallback. */
function readWidgetRefusalMessage(code: unknown, details?: unknown): string | null {
    switch (code) {
        case 'widget_area_layout_default_protected': return t('projects.dashboard.defaultProtected');
        case 'widget_area_layout_owner_required': return t('errors.permissionDenied');
        case 'widget_area_owner_mismatch': return t('widgetAdd.areaScopeRecovery');
        case 'widget_area_layout_owner_ambiguous':
        case 'widget_area_layout_owner_unavailable': return t('widgetAdd.areaScopeRecovery');
        case 'widget_area_not_found': return t('artifacts.notFound');
        case 'widget_layouts_unavailable': return t('widgetAdd.refusals.areaUnavailable');
        case 'artifact_access_unavailable': return t('widgetAdd.refusals.areaUnavailable');
        case 'invalid_widget_area_record': return t('errors.invalidFormat');
        case 'widget_area_unavailable': return t('widgetAdd.refusals.areaUnavailable');
        case 'widget_area_scope_retired':
        case 'widget_scope_unavailable': return t('widgetAdd.areaScopeRecovery');
        case 'widget_inputs_invalid': return readWidgetInputsInvalidMessage(details);
        case 'widget_type_unavailable': return t('widgetAdd.refusals.typeUnavailable');
        case 'widget_size_unsupported': return t('widgetAdd.refusals.sizeUnsupported');
        case 'widget_edit_denied': return t('widgetAdd.refusals.editDenied');
        default:
            // A write whose acknowledgement never came back (`widget_add_unknown`, `widget_write_ack_unknown`, …) may or may
            // not have landed: say the Home did not confirm it, never that it simply failed.
            return describeWidgetPublicProfileRefusal(code) ??
                (typeof code === 'string' && /^widget_[a-z_]+_unknown$/.test(code) ? t('widgetAdd.refusals.writeUnconfirmed') : null);
    }
}

const SESSION_INPUT_HELD_CAUSE_COPY = {
    // A person's Stop holds a Send; it waits in Pending until a person resumes the Session (docs/pending-delivery.md).
    held_by_person: () => t('errors.sessionHeldByPerson'),
    // A managing Session's Stop holds it until that Session runs its own Resume.
    held_by_manager: () => t('errors.sessionHeldByManager'),
} satisfies Record<SessionInputHeldCauseV1, () => string>;

/** Why a Send waits under a Stop hold, in words; null for any code that is not a hold cause. */
export function describeSessionInputHeldCause(code: unknown): string | null {
    const cause = readSessionInputHeldCauseV1(code);
    return cause ? SESSION_INPUT_HELD_CAUSE_COPY[cause]() : null;
}

/**
 * A Machine's native setup refusal, in words. Action results and recorded Workflow failures (a Setup step's
 * reported code) read the same sentence; the raw code stays with the caller's technical detail.
 */
export function describeMachineNativeFailureCode(code: unknown, details?: unknown, failure?: unknown, message?: unknown): string | null {
    if (typeof code === 'string') {
        const archiveFailure = installableFailureReason({ code, message: typeof message === 'string' ? message : '' });
        if (archiveFailure) return archiveFailure;
    }
    const nativeDetails = MachineReachabilityNativeFailureDetailsV1Schema.safeParse(details);
    if (nativeDetails.success) return nativeDetails.data.remedy;
    const restartBlocked = describeMachineRestartBlockedFailure(code, details);
    if (restartBlocked) return restartBlocked;
    const wrapped = asRecord(details);
    const elevation = MachineElevationFailureV1Schema.safeParse(failure
        ?? (wrapped?.kind === 'machineSetup' || wrapped?.kind === 'managedBootstrap' ? wrapped.failure : undefined));
    const missing = elevation.success ? describeMissingMachinePrograms(elevation.data.missingPrograms) : null;
    if (missing) return missing;
    if (elevation.success && elevation.data.remedy) return elevation.data.remedy;
    switch (code) {
        case 'invalid_machine_recipe_inputs': return t('machinePresets.setup.recipeInputsInvalid');
        case 'machine_setup_conflict': return t('machinePresets.setup.sourceConflict');
        case 'native_protocol_invalid': return t('errors.machineNativeProtocolInvalid');
        case 'native_check_unavailable': return t('errors.machineNativeCheckUnavailable');
        case 'native_check_unsupported': return t('errors.machineNativeCheckUnsupported');
        case 'native_effect_failed': return t('errors.machineNativeEffectFailed');
        case 'plugin_daemon_module_load_failed':
        case 'native_adapter_activation_failed': return t('errors.nativePluginStartFailed');
        case 'native_adapter_unavailable': return t('errors.nativePluginUnavailable');
        case 'native_adapter_unsupported': return t('errors.nativePluginUnsupported');
        case 'native_adapter_retired': return t('errors.nativePluginRetired');
        case 'native_adapter_reference_mismatch': return t('errors.nativePluginResponseMismatch');
        default: return null;
    }
}

/**
 * A runtime family's refusal carries its typed reason inside the envelope's error, in the one format Protocol's
 * `createRuntimeActionDisabledResult` writes (`runtime_action_disabled:<family>:<reason>`); a host-side opener may
 * write the bare reason. Closed decode only: anything else is not a reason and reads as nothing.
 */
export function readRuntimeActionDisabledReason(value: unknown): Readonly<{ family: string | null; reason: string }> | null {
    const record = asRecord(value);
    if ((record?.errorCode ?? record?.code) !== 'runtime_action_disabled' || typeof record?.error !== 'string') return null;
    const namespaced = /^runtime_action_disabled:([a-z][A-Za-z0-9_.]*):([a-z][a-z0-9_]*(?::[a-z][a-z0-9_]*)*)$/u.exec(record.error);
    if (namespaced) return { family: namespaced[1], reason: namespaced[2] };
    return /^[a-z][a-z0-9_]*$/u.test(record.error) && record.error !== 'runtime_action_disabled'
        ? { family: null, reason: record.error } : null;
}

export type FailurePresentationOptions = Readonly<{ safeToRetry?: boolean; notAppliedMessage?: string; closedCodesOnly?: boolean;
    outcomeUnknownMessage?: string;
    reviewStart?: boolean;
    boardDigestTest?: boolean;
    retryIntent?: 'send-question-answer';
    /** The caller knows where a request went whose own failure names no target. */
    transportTarget?: 'home';
    discussionInSession?: boolean;
    /** Replaces the generic "selected target is unavailable" sentence when the refusal names no more exact reason. */
    targetUnavailableMessage?: string;
    detailsAudience?: 'recipient';
    /** The plugin whose surface or Action failed: its own texts say its own error codes. */
    pluginId?: string;
    /** Where a typed Session-start refusal puts its code: `details` when the caller shows it behind Technical details. */
    spawnCodePlacement?: SessionSpawnFailureCodePlacement;
    machine?: MachineUnsupportedOperationContext;
    serviceCommand?: Readonly<{ service: string; machine: string }> }>;

/** The Home did not answer, so nothing was sent to it. */
export function isHomeUnreachableFailureCode(code: unknown): boolean {
    return code === 'server_unreachable' || code === 'home_unreachable' || code === 'endpoint_offline'
        || code === 'transport_unavailable';
}

/**
 * The Home never got the action: its connection said so, or the request itself was turned away before one was open.
 * Thrown by the connection, its code arrives as the text of a general failure.
 */
export function isFailureToReachHome(failure: Readonly<{ errorCode: string; error: string; failureCause?: Readonly<{ errorClass?: string | null }> | undefined }> | null | undefined): boolean {
    return failure != null && (isHomeUnreachableFailureCode(failure.errorCode === 'action_failed' ? failure.error : failure.errorCode)
        || isFetchTransportFailure(failure.error, failure.failureCause?.errorClass === 'TypeError'));
}

/** The Home answered that it couldn't do this now (a 5xx): nothing about the request was wrong, so the same can be asked again. */
export function isFailureOfHomeItself(failure: Readonly<{ details?: unknown; failureCause?: Readonly<{ httpStatus?: number | null }> | undefined }>): boolean {
    const status = asRecord(failure.details)?.httpStatus ?? failure.failureCause?.httpStatus;
    return typeof status === 'number' && status >= 500;
}

/** The Machine itself did not answer: its daemon is offline or its socket is gone. */
export function isMachineUnreachableFailureCode(code: unknown): boolean {
    return code === 'machine_unavailable' || code === 'machine_unreachable' || code === 'machine_offline' || code === 'machine_socket_unavailable'
        || code === MACHINE_RPC_UNREACHABLE_ERROR_CODE;
}

/**
 * A code that names no cause: only that the call, its transport or the program ended. The text beside it is an
 * exception's, never a sentence written for a person, so it belongs in Technical details.
 */
export function isUncausedFailureCode(code: string): boolean {
    return code === 'action_failed' || code === 'execution_run_failed' || code === 'agent_execution_run_failed'
        || /^(?:(?:SOCKET_|MACHINE_)?RPC_[A-Z_]+|E[A-Z0-9]+|EAI_[A-Z]+|(?:UND_)?ERR_[A-Z0-9_]+|-?\d+)$/u.test(code);
}

/** Only the sender knows whether the file's place was the reason; the bare code has other causes too. */
export function describeFileOutsideSessionFolder(code: unknown, error: unknown): string | null {
    return code === 'artifact_source_forbidden' && error === ARTIFACT_SOURCE_OUTSIDE_FOLDER_ERROR_V1
        ? t('toolView.actionOutcome.cause.fileOutsideSessionFolder') : null;
}

/** The Home answers alike for a deleted, an archived and an unshared Session, so the words hold for all three. */
function isSessionLookupRefusal(code: unknown, cause: Readonly<{ phase: string; errorCode?: string | null }> | null | undefined): boolean {
    return code === 'session_input_target_unavailable' && cause?.phase === 'session.message.target_lookup' && cause.errorCode === code;
}

/** A sleeping Machine that this command can't start: the Home has no way to, or its owner turned that off. */
export function isMachineStartRequiredFailureCause(cause: unknown): boolean {
    const reason = asRecord(cause)?.nativeErrorReason;
    return reason === 'no_controller' || reason === ('managed_power_required' satisfies PendingActivationHoldReasonV1);
}

/** A refused read needs its prerequisite resolved, rather than another identical attempt. */
export function describeActionExecutionPrerequisite(code: unknown): Readonly<{
    message: string;
    recovery: 'machine_security' | 'machine_console' | 'access';
}> | null {
    if (code === 'not_preauthorized') {
        return { message: t('machineDetailPage.security.reasons.restorePasswordlessSudo'), recovery: 'machine_console' };
    }
    if (code === 'mode_none') {
        return { message: t('machineDetailPage.security.reasons.needsAdminToCheck'), recovery: 'machine_security' };
    }
    if (code === 'action_forbidden' || code === 'credential_scope_denied' || code === 'source_access_denied'
        || code === 'artifact_access_forbidden' || code === 'artifact_kind_internal'
        || code === 'project_account_access_denied' || code === 'session_access_denied' || code === 'deployment_access_denied'
        || code === 'forbidden' || code === 'access_denied'
        || code === 'permission_denied' || code === 'denied'
        || code === RPC_ERROR_CODES.FORBIDDEN) {
        return { message: t('errors.permissionDenied'), recovery: 'access' };
    }
    if (code === MACHINE_MANAGE_REQUIRED) return { message: t('toolView.actionOutcome.cause.machineManageRequired'), recovery: 'access' };
    if (code === 'manager_forbidden') return { message: t('sessionWork.putUnder.errors.forbidden'), recovery: 'access' };
    return null;
}

const MACHINE_CODE_TOKEN = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)+$/;

const accountSettingsRefusalMessageKeys = {
    'review-withheld': 'workflows.problem.encryptedSharedMachineReviewUnavailable',
    'read-failed': 'workflows.problem.accountRolesUnavailable',
} as const;

export function describeActionAccountSettingsRefusal(failure: Parameters<typeof describeAccountRoleSettingsStartRefusalV1>[0]) {
    const refusal = describeAccountRoleSettingsStartRefusalV1(failure);
    return refusal && { ...refusal, messageKey: accountSettingsRefusalMessageKeys[refusal.kind] };
}

/**
 * A plugin says its own error codes in its own language files, one text per code: `plugins.<plugin>.failure.<code>`.
 * The author's sentence is English and can hold more (an address, a name, a number), so it stays for an English
 * reader and becomes a detail beside the text for everyone else.
 */
function readPluginFailureText(code: unknown, authored: string | null, options?: FailurePresentationOptions): string | null {
    if (!options?.pluginId || typeof code !== 'string') return null;
    if (authored && getPreferredLanguage() === DEFAULT_LANGUAGE) return null;
    const text = getTranslationValue(pluginFailureTextKey(options.pluginId, code));
    return typeof text === 'string' ? text : null;
}

function pluginFailureTextKey(pluginId: string, code: string): string {
    return `plugins.${pluginId.replace(/^happier\./, '')}.failure.${code}`;
}

/** What a plugin says about its own error code, for a screen that has its own words for every other code. */
export function resolvePluginOwnFailureText(
    failure: Readonly<{ code: string; message?: string }>,
    pluginId: string,
): Readonly<{ reason: string; original: string | null }> | null {
    const text = readPluginFailureText(failure.code, null, { pluginId });
    if (text === null) return null;
    const authored = failure.message?.trim() || null;
    const reason = readPluginFailureText(failure.code, authored, { pluginId }) ?? authored ?? text;
    return { reason, original: readReplacedAuthorSentence({ ok: false, errorCode: failure.code, ...(authored === null ? {} : { message: authored }) }, { pluginId }) };
}

/** The author's sentence behind a plugin text that replaced it, unless it is that same text in English. */
function readReplacedAuthorSentence(failure: PluginUiActionFailureV1, options?: FailurePresentationOptions): string | null {
    const authored = failure.message?.trim();
    if (!authored || !readPluginFailureText(failure.errorCode, authored, options)) return null;
    return authored === getTranslationValue(pluginFailureTextKey(options!.pluginId!, failure.errorCode), DEFAULT_LANGUAGE) ? null : authored;
}

const databaseAccessRefusalKeys = {
    database_editing_off: 'plugins.database.failure.database_editing_off',
    database_not_an_editor: 'plugins.database.failure.database_not_an_editor',
    database_agent_access_none: 'plugins.database.access.agentsOff',
    database_agent_access_read_only: 'approvals.databaseAgentReadOnly',
    database_statistics_manage_required: 'plugins.database.failure.database_statistics_manage_required',
} as const satisfies Record<DatabaseAccessRefusalV1, string>;

const questionAnswerRefusalKeys = {
    permission_requires_person: 'askSomebody.needsPerson.question',
    question_secret: 'askSomebody.needsPerson.secret',
    question_lasting: 'askSomebody.needsPerson.question',
    question_kind_unknown: 'askSomebody.needsPerson.question',
    question_money: 'askSomebody.needsPerson.money',
    question_customer_message: 'askSomebody.needsPerson.customers',
} as const satisfies Record<AgentQuestionAnswerRefusalV1, string>;

/** Why an Agent or a Workflow step may not answer a question; null for every other code. */
export function describeQuestionAnswerRefusal(code: unknown): string | null {
    const refusal = AgentQuestionAnswerRefusalV1Schema.safeParse(code);
    return refusal.success ? t(questionAnswerRefusalKeys[refusal.data]) : null;
}

/** A digest's destination only takes text. Its window and a scheduled digest's Run say the same. */
export function describeNotificationAttachmentRefusal(code: unknown): string | null {
    return code === 'notification_attachments_unsupported' ? t('boards.digest.pdfUnsupported') : null;
}

/** The connection broke or went silent, so the message may have arrived before its answer was lost. */
const notificationAnswerLostReasons: ReadonlySet<string> = new Set([
    'plugin_notification_outcome_unknown', 'timeout', 'network', 'ETIMEDOUT', 'ECONNABORTED', 'ECONNRESET', 'EPIPE',
]);

/** Whether a destination that confirmed nothing may still have the message. Sending again could then repeat it. */
export function isNotificationDeliveryUnknown(reason: string): boolean {
    return notificationAnswerLostReasons.has(reason) || isActionOutcomeUnknownErrorCodeV1(reason);
}

/** Who got a notification and who didn't, from a delivery's result or from the details of its refusal. */
export function readNotificationDelivery(value: unknown): Pick<NotificationsNotifyMeResultV1, 'reached' | 'notReached'> {
    const { reached, notReached } = NotificationsNotifyMeResultV1Schema.shape;
    const delivery = asRecord(value);
    return { reached: reached.safeParse(delivery?.reached).data, notReached: notReached.safeParse(delivery?.notReached).data };
}

const savedKeyRefusalKeys = {
    plain_broker_signer_on_another_device: 'errors.sharedAccountOtherDevice',
    plain_broker_signer_changed: 'errors.sharedAccountDeviceChanged',
    broker_signer_unavailable: 'errors.keySignerUnavailable',
    broker_operation_unavailable: 'errors.keyServiceUnavailable',
    broker_not_configured: 'identityAdministration.errorKeyServiceNotConnected',
    broker_credential_withdrawn: 'errors.savedKeyReplaced',
    broker_credential_replaced: 'errors.savedKeyReplaced',
    broker_credential_changed: 'errors.savedKeyReplaced',
    broker_permission_not_found: 'errors.savedKeyReplaced',
    broker_permission_unconfirmed: 'standingPermissions.pausedProblem',
    broker_credential_owner_required: 'errors.savedKeyOwnerOnly',
    broker_scope_mismatch: 'errors.savedKeyMismatch',
    broker_enrollment_invalid: 'errors.savedKeyMismatch',
    broker_rental_routing_mismatch: 'errors.savedKeyMismatch',
    broker_rental_entry_active: 'errors.providerStillConnected',
    broker_ssh_custody_unverified: 'alwaysOnLookAfter.repair.refusals.oldRental',
    // A shared credential that runs through a computer of its owner.
    broker_unavailable: 'teams.credentials.errors.brokerUnavailable',
    broker_computer_unavailable: 'teams.credentials.errors.brokerUnavailable',
    broker_presence_unknown: 'teams.credentials.errors.brokerUnavailable',
    broker_selection_missing: 'teams.credentials.errors.brokerUnavailable',
    broker_machine_mismatch: 'teams.credentials.errors.brokerUnavailable',
    broker_binding_changed: 'teams.credentials.errors.brokerUnavailable',
    encryption_material_unavailable: 'errors.encryptionKeyNotOnDevice',
} as const;

function isSavedKeyRefusal(code: unknown): code is keyof typeof savedKeyRefusalKeys {
    return typeof code === 'string' && Object.hasOwn(savedKeyRefusalKeys, code);
}

export function describePresetArchiveShareRecordFailure(code: unknown, details: unknown): string | null {
    return code === 'share_record_unavailable' && asRecord(details)?.actionId === MACHINE_PRESET_ARCHIVE_ACTION_ID_V1
        ? t('machinePresets.archiveShareRecordUnavailable') : null;
}

type FailureMessageOptions = FailurePresentationOptions & Readonly<{ onQuestionHomeUnreachable?: () => void }>;

export function describeConnectedAccountPoolRefusal(value: unknown): string | null {
    const refusal = asRecord(value);
    const pool = asRecord(refusal?.details)?.poolName;
    if (!refusal || typeof pool !== 'string' || pool.length === 0) return null;
    const poolRefusal = presentSharedPoolSignInRefusal(refusal.errorCode, pool) ?? presentPoolWithoutAccount(refusal.errorCode, pool);
    if (poolRefusal) return poolRefusal;
    const reason = readFailureFallbackMessage(refusal) ?? presentSessionStartupFailureCause(refusal.errorCode)
        ?? t('common.requestFailed');
    return `“${pool}” · ${reason}`;
}

export function describeTaskActionRefusal(code: unknown, details?: unknown): string | null {
    if (code === 'task_claimed') return t('inbox.actionOperations.taskAlreadyClaimed');
    if (code === 'task_claim_lost') return t('inbox.actionOperations.taskMovedOn');
    if (code === 'task_choices') return t('plugins.triage.surface.actions.severalTasks');
    if (code === 'on_hold') return t('plugins.triage.tasks.hold.startDisabled');
    if (code === 'task_base_unavailable') {
        const name = asRecord(asRecord(details)?.baseUnavailable)?.title;
        return typeof name === 'string' && name.trim() !== ''
            ? t('inbox.actionOperations.taskBaseUnavailableNamed', { name }) : t('inbox.actionOperations.taskBaseUnavailable');
    }
    switch (code) {
        case 'task_in_backlog': return t('inbox.actionOperations.taskInBacklog');
        case 'blocker_not_terminal': {
            const titles = asRecord(details)?.blockerTitles;
            if (Array.isArray(titles) && titles.every(title => typeof title === 'string')) {
                const [name, ...others] = titles;
                if (typeof name === 'string' && name.trim() !== '') {
                    return t('inbox.actionOperations.taskWaitingForNamedBlockers', { name, others: others.length });
                }
            }
            return t('inbox.actionOperations.taskWaitingForBlocker');
        }
        case 'blocker_unreadable': return t('inbox.actionOperations.taskBlockerUnavailable');
        case 'task_not_ready': return t('inbox.actionOperations.taskNotReady');
        case 'task_group': return t('inbox.actionOperations.taskGroupCannotStart');
        case 'task_terminal': return t('inbox.actionOperations.taskAlreadyClosed');
        case 'task_review_pending': return t('inbox.actionOperations.taskReviewPending');
        case 'task_deleted':
        case 'task_not_found':
        case 'task_unavailable': return t('inbox.actionOperations.taskUnavailable');
        case 'task_access_forbidden': return t('errors.permissionDenied');
        // What the Home wrote could not be read back whole.
        case 'task_receipt_incomplete': return t('errors.scmOutcomeUnknown');
        // Somebody settled what it came back with first.
        case 'task_handoff_mismatch':
        case 'task_conflict':
        case 'task_version_conflict': return t('plugins.triage.tasks.write.versionConflict');
        case 'task_lead_changed':
        case 'task_graph_changed': return t('plugins.triage.tasks.write.graphChanged');
        case 'task_content_invalid':
        case 'task_content_unavailable':
        case 'task_parent_unreadable': return t('plugins.triage.tasks.write.contentUnavailable');
        default: return null;
    }
}

function readFailureMessage(value: unknown, options?: FailureMessageOptions): string | null {
    if (isDemoUnavailable(value)) return t('common.demo.notInDemoReason');
    const record = asRecord(value);
    if (!record) return null;
    const code = record.errorCode ?? record.code ?? record.rpcErrorCode;
    const settingRefusal = options?.detailsAudience === 'recipient' ? null : describeLeveledSettingStartRefusal(code, record.details);
    if (settingRefusal) return settingRefusal;
    const taskRefusal = describeTaskActionRefusal(code, record.details);
    if (taskRefusal !== null) return taskRefusal;
    const archiveShareFailure = describePresetArchiveShareRecordFailure(code, record.details);
    if (archiveShareFailure) return archiveShareFailure;
    const databaseRefusal = DatabaseAccessRefusalV1Schema.safeParse(code);
    if (databaseRefusal.success) return t(databaseAccessRefusalKeys[databaseRefusal.data]);
    if (code === 'database_connection_wrong_machine' && !options?.closedCodesOnly && options?.detailsAudience !== 'recipient') {
        const machineId = asRecord(record.details)?.machineId;
        if (typeof machineId === 'string') {
            const displays = readRegisteredStorageState()?.machineDisplayById;
            const machine = displays && Object.hasOwn(displays, machineId) ? displays[machineId] : undefined;
            const name = machine?.revokedAt ? null : readMachineName(machine);
            const key = name ? 'plugins.database.failure.database_target_unavailable.wrongMachineNamed'
                : 'plugins.database.failure.database_target_unavailable.wrongMachine';
            const sentence = getTranslationValue(key);
            if (typeof sentence === 'string') return name ? sentence.replace('{machine}', () => name) : sentence;
        }
    }
    const authorship = describeSavedContentAuthorshipRefusal(code, record.details ?? record);
    if (authorship) return authorship;
    if (code === 'invalid_skill_name' && options?.detailsAudience !== 'recipient') {
        const name = asRecord(record.details)?.skillTitle;
        if (typeof name === 'string') return t('botTemplates.invalidSkillName', { name });
    }
    if (code === 'attachment_too_large') return describeUploadFailure('tooLarge', '');
    const providerError = ProviderErrorV1Schema.safeParse(record.details);
    const unreadableKey = providerError.success ? describeOwnUnreadableKey(providerError.data) : null;
    if (unreadableKey) return unreadableKey;
    if (code === 'session_reply_source_unavailable') return t('errors.sessionReplySourceUnavailable');
    if (code === 'session_crew_unavailable') return t('crews.sessionEditUnavailable');
    if (code === SESSION_ROLE_NOT_SAVED_V1) return t('crews.roleNotSaved');
    if (code === SESSION_MODEL_NOT_SAVED_V1) return t('session.modelTransitionFailure.notSaved');
    if (code === SESSION_MODEL_CHOICE_BY_OWNER_V1) return t('session.modelTransitionFailure.choiceByOwner');
    if (code === PLUGIN_WEBHOOK_HEARTBEAT_DISABLED_V1.error
        && readActionFailureCauseV1(record.failureCause).phase === PLUGIN_WEBHOOK_HEARTBEAT_ENROLL_FAILURE_PHASE_V1) {
        return t('errors.heartbeatPluginWebhooksDisabled');
    }
    if (options?.boardDigestTest && code === 'requester_account_material_unavailable'
        && asRecord(record.failureCause)?.nativeErrorReason === REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1) {
        return t('boards.digest.testSettingsWithheld');
    }
    const settings = describeActionAccountSettingsRefusal({
        errorCode: code,
        details: options?.detailsAudience === 'recipient' ? undefined : record.details,
        failureCause: record.failureCause,
        reviewStart: options?.reviewStart,
    });
    if (settings) return t(settings.messageKey);
    const roleLeftOut = readRoleLeftOutV1(options?.detailsAudience === 'recipient' ? undefined : record.details);
    if (roleLeftOut) return t(`workflows.problem.roleLeftOut.${roleLeftOut.reason}`, { role: roleLeftOut.name });
    if (options?.detailsAudience !== 'recipient') {
        const accountPool = describeConnectedAccountPoolRefusal(record);
        if (accountPool) return accountPool;
        const details = asRecord(record.details);
        const teamCredential = SessionRuntimeTeamCredentialDenialDetailsV1Schema.safeParse(details?.teamCredential).data;
        if (teamCredential && teamCredential.reasonCode === code) {
            const reconnect = teamCredentialReconnectPresentation(teamCredential.reasonCode);
            if (reconnect) return reconnect.message;
        }
        const detail = normalizeSpawnSessionErrorDetail(details?.errorDetail);
        const spawnFailure = resolveSessionSpawnErrorDetailFailureMessage(detail);
        if (spawnFailure) return spawnFailure;
    }
    if (options?.closedCodesOnly) {
        // This closed reason describes the recipient's own Account and is safe to use in their copy.
        const recipientDetails = code === 'recipient_key_unavailable' && asRecord(record.details)?.reason === 'plain_account'
            ? { reason: 'plain_account' } : undefined;
        return readFailureFallbackMessage({
            errorCode: code,
            // Only the runtime refusal's closed reason is read from it; its text never becomes the sentence here.
            error: record.error,
            details: options.detailsAudience === 'recipient' ? recipientDetails : record.details,
            failureCause: record.failureCause,
            status: record.status,
        }, options);
    }
    if (record.type === 'error') {
        const spawn = readSessionSpawnNewFailure(record);
        return spawn ? resolveSessionSpawnNewResultFailureMessage(spawn, undefined, options?.spawnCodePlacement) : null;
    }
    if (isMachineUnreachableFailureCode(code) && options?.detailsAudience !== 'recipient') {
        const machineId = asRecord(record.details)?.machineId;
        if (typeof machineId === 'string') {
            const displays = readRegisteredStorageState()?.machineDisplayById;
            const machine = displays && Object.hasOwn(displays, machineId) ? displays[machineId] : undefined;
            const name = machine?.revokedAt ? null : readMachineName(machine);
            if (machine && name && isMachineOnline(machine) === false) {
                return resolveMachineAvailabilityReasonCopy('machine_offline', getMachineSentenceName(machine, name));
            }
        }
    }
    const pluginError = isPluginError(value);
    const details = pluginError ? readPluginActionFailureAuthorPayload(value.data).details : record.details;
    if (code === 'plugin_account_storage_unavailable' && asRecord(details)?.reason === 'transport-unavailable') {
        return t('settingsPlugins.targetSelection.unreachableThisHome');
    }
    if (code === 'requester_account_material_unavailable') {
        const cause = readActionFailureCauseV1(record.failureCause);
        if ('nativeErrorReason' in cause && cause.nativeErrorReason === RESTRICTED_MACHINE_REASON) {
            return resolveRequesterAccountMaterialCauseCopy(code, cause);
        }
    }
    // Resource snapshots retain adapter diagnostics in `message`; only an
    // authored failure envelope (or PluginError) supplies user-facing repair.
    const authoredMessage = pluginError ? value.data.message
        : !(value instanceof Error) && isFailedResult(record) ? record.message : undefined;
    const message = typeof authoredMessage === 'string' ? authoredMessage.trim() : '';
    const remediation = pluginError ? readPluginActionFailureAuthorPayload(value.data).remediation
        : PluginDiagnosticRemediationV1Schema.safeParse(record.remediation).data;
    // A bare machine token in the message slot ("outcome_unknown") is a code, not the author's words: the typed code says it.
    // The host writes the general sentence of a failed read itself; its cause can say more.
    const authored = message && message !== code && code !== 'plugin_ui_action_read_failed' && !MACHINE_CODE_TOKEN.test(message) ? message : null;
    if (options?.detailsAudience !== 'recipient' && isDesignRepositoryMachineAccessRefusal(
        readActionFailureCauseV1(pluginError ? value.data.failureCause : record.failureCause),
    )) return authored ?? t('errors.designRepositoryRestricted');
    // The host refused this one, in English and by the setting's ID; the setting that fixes it is offered beside it.
    const secretMissing = code === 'plugin_secret_missing' && remediation?.kind === 'openSettings' ? t('pluginRuntime.secretMissing') : null;
    const reason = readPluginFailureText(code, authored, options) ?? secretMissing ?? authored ?? readFailureFallbackMessage(record, options);
    return reason && remediation?.kind === 'retry' ? `${reason} ${t('errors.tryAgain')}` : reason;
}

/** Volume inventory can wrap the target refusal in action_failed and retain its reason in error. */
export function resolveTeardownPreviewUnavailableMessage(
    code: unknown, reason: unknown, cause: ActionFailureCauseV1 | null | undefined,
): string | null {
    if (cause?.phase !== 'deployment.teardown.preview') return null;
    if (cause.errorCode === 'target_unavailable' || (code === 'action_failed' && reason === 'target_unavailable')) {
        return resolveMachineAvailabilityReasonCopy('machine-unavailable');
    }
    return null;
}

export function describeDeploymentMoveStorageFailure(code: unknown, details: unknown): string | null {
    const refusal = readDeploymentMoveStorageFailureDetailsV1(code, details);
    if (!refusal) return null;
    const { service, mount } = refusal;
    switch (refusal.reason) {
        case 'writable_host_bind': return t('projects.deployments.move.writableHostMount', { service, mount });
        case 'anonymous_volume': return t('projects.deployments.move.anonymousVolume', { service, mount });
        case 'unresolved_mount': return t('projects.deployments.move.unresolvedMount', { service, mount });
    }
}

/** Host code copy is the fallback when the author supplied no reason. */
function readFailureFallbackMessage(record: Record<string, unknown>, options?: FailureMessageOptions): string | null {
    const childSession = readSessionSpawnNewFailure(record);
    if (childSession) {
        return resolveSessionSpawnNewResultFailureMessage(childSession, undefined, options?.spawnCodePlacement);
    }
    // A plugin page hears its host's coarse "denied"; the reason beside it says the person turned the Action off.
    const reason = asRecord(record.details)?.reason;
    const explicitCode = isActionTurnedOffErrorCode(reason) ? reason : record.errorCode ?? record.code ?? record.rpcErrorCode;
    const adapterMessage = record instanceof Error ? record.message : record.errorMessage;
    const code = (explicitCode == null || explicitCode === 'action_failed') && isHomeUnreachableFailureCode(adapterMessage)
        ? adapterMessage
        : explicitCode;
    if (code === 'linked_session_reconciliation_required' || code === 'linked_session_invalid') {
        return t('session.agentContinuation.handedOver.unavailableSource');
    }
    // Surfaces that know the Agent and the Machine word this with their names before they ask here.
    if (code === GEMINI_ACP_CREDENTIALS_UNAVAILABLE) {
        return t('session.startFailure.cause.gemini_acp_credentials_unavailable');
    }
    if (code === 'machine_content_key_unavailable') {
        const machineId = asRecord(record.details)?.machineId;
        const machine = typeof machineId === 'string' ? readRegisteredStorageState()?.machineDisplayById[machineId] : undefined;
        return t('machineRequester.keyPending', { machine: getMachineSentenceName(machine) });
    }
    if (isMachineAgentStartRefusalCode(code)) {
        return t('machineAgents.agentNotReady');
    }
    if (record.error === API_TOKEN_ENCRYPTED_CONTENT_REFUSAL) return t('errors.apiTokenEncryptedContentRefusal');
    if (record.error === API_TOKEN_PRESENT_USER_REFUSAL) return t('errors.apiTokenPresentUserRefusal');
    if (code === 'invalid_access_provider_selection' && record.error === 'missing_upstream_url') {
        return t('settings.relayAccess.missingUpstreamUrl');
    }
    if (code === 'client_update_required') {
        return resolveHomeMintUpgradeRefusalCopy(code, record.failureCause) ?? t('errors.accountKeyProofRequired');
    }
    if (code === 'prompt_doc_wrong_kind') return t('runs.runDetails.documentWrongKind');
    if (code === 'prompt_doc_not_found') return t('runs.runDetails.documentNotFound');
    if (code === 'prompt_doc_invalid_body') return t('runs.runDetails.documentUnreadable');
    if (code === 'artifact_revision_unavailable') return t('runs.runDetails.versionNoLongerKept');
    if (code === 'artifact_kind_not_shareable') return t('shareSheet.documents.errors.unavailable');
    if (code === 'api_token_required') return t('approvalProfileConnections.failure.connectionGone');
    if (code === REASONING_EFFORT_NOT_ALLOWED) return t('teams.credentials.share.reasoningEffortNotAllowed');
    if (code === 'community_index_publication_changed') return t('homeGovernance.communityReports.changedElsewhere');
    if (code === 'session_config_option_choice_not_offered') return t('errors.thinkingLevelNotOffered');
    if (code === 'broker_operation_unavailable' && reason === 'saved_secret_requires_encryption') {
        return t('workflows.triggers.custody.refusals.savedSecretNeedsEncryption');
    }
    const savedSecret = presentStartSavedSecretUnavailable(code, record.details);
    if (savedSecret) return savedSecret;
    if (code === 'content_unavailable' && reason === 'key_not_held') {
        return lockedArtifactLine(presentArtifactWaitingForAccess());
    }
    if (code === 'recipient_key_unavailable' && reason === 'plain_account') {
        return t('artifacts.browser.locked.plainBody');
    }
    if (code === 'recipient_key_unavailable' && asRecord(record.details)?.reason === 'encryption_setup_required') {
        return `${t('errors.clientRequired')} ${t('navigation.restoreWithSecretKey')}.`;
    }
    if (code === 'recipient_key_unavailable' && asRecord(record.details)?.reason === 'update_required') {
        return t('settingsAccount.encryptionUpdateRequired');
    }
    if (isAccountModeDowngradeUnverifiedError({ code })) {
        if (asRecord(record.details)?.resourceKind === 'session') return t('session.access.unavailable');
        // A computer refused the work before it started; without that fact it is this device that asks.
        return record.effectAttempted === false
            ? `${t('machineDetailPage.recovery.enrollmentRequired')}. ${t('machineDetailPage.recovery.enrollmentOwner', { command: KEEP_ENCRYPTION_KEYS_COMMAND })}`
            : t('server.homes.accountModeDowngradeUnverifiedTitle');
    }
    if (code === 'REMOTE_RATE_LIMITED') return t('projects.open.githubRateLimited');
    if (code === VENDOR_HANDOFF_UNSUPPORTED) return t('session.actionMenu.handoffUnavailable.agentUnsupported');
    if (code === 'handoff_guest_unsupported') return t('sessionHandoff.failure.guestAgent');
    const transition = SessionModelTransitionResultV1Schema.safeParse(record.details);
    const modelChangeCause = transition.success && !transition.data.ok && transition.data.status === code
        ? presentModelChangeFailureCause(transition.data.status, transition.data.failureCause, transition.data.requestedSelection?.modelId)
        : null;
    if (modelChangeCause) return modelChangeCause.message;
    if (transition.success && !transition.data.ok && transition.data.status === code
        // An unsupported change with its own reason is a refusal of another kind; its reason is read below.
        && (code !== 'unsupported' || (!transition.data.reason && !transition.data.failureCause))) {
        return t(`session.modelTransitionFailure.cause.${transition.data.status}`);
    }
    // A runtime family's refusal is read by its typed reason, not by the family-wide wrapper code. A bare reason
    // code (a Service flow's own refusal) keeps its caller's named copy.
    if (code === RPC_ERROR_CODES.MACHINE_ROLE_INACTIVE && asRecord(record.details)?.roleId === 'devices') {
        return t('machineDetailPage.roles.devicesOff');
    }
    const runtimeRefusal = readRuntimeActionDisabledReason(record);
    if (runtimeRefusal?.reason === 'browser_view_unavailable') return t('localServices.actions.failure.browserViewUnavailable');
    if (runtimeRefusal?.reason === 'browser_control_unavailable') return t('localServices.actions.failure.browserNotOpenHere');
    if (runtimeRefusal?.family === 'browser' && runtimeRefusal.reason === 'browser_control_route_unavailable') {
        return resolveReasonCopy({ kind: 'browserFrame', reasonCode: 'sidecar_runtime_unavailable' }).body;
    }
    const installationReplacement = readDeploymentInstallationReplacementRefusalV1(code, record.details);
    if (installationReplacement) return installationReplacement.remedy;
    if (code === 'plugin_ui_action_read_failed') {
        // Nothing changed, so a read says why it failed whenever its cause has words.
        const cause = record.failureCause === undefined ? null : readActionFailureCauseV1(record.failureCause);
        const causeMessage = cause && 'errorCode' in cause && cause.errorCode && cause.errorCode !== code && !isActionOutcomeUnknownErrorCodeV1(cause.errorCode)
            ? readFailureFallbackMessage({ code: cause.errorCode, failureCause: cause, details: record.details }, { ...options, safeToRetry: true }) : null;
        return causeMessage ?? t('ui.pluginUi.actionReadFailed');
    }
    if (code === 'telemetry_role_inactive') return t('deploymentTelemetry.sheet.refused.telemetry_role_inactive');
    if (isDeploymentTelemetryNotSetUpV1(code, record.details)) return t('deploymentTelemetry.sheet.refused.collector_required');
    const moveStorage = describeDeploymentMoveStorageFailure(code, record.details);
    if (moveStorage) return moveStorage;
    const stalePluginViewMessage = typeof code === 'string' ? resolvePluginSurfaceStaleReasonMessage(code) : null;
    if (stalePluginViewMessage) return stalePluginViewMessage;
    const teamCredentialReason = readExecutionRunTeamCredentialRejection(code, asRecord(record.details)?.reason)?.reason
        ?? readTeamCredentialRefusalCauseReason(code, record.failureCause)
        ?? readTeamCredentialRefusalCodeV1(code);
    if (teamCredentialReason) return presentRunTeamCredentialRejection(teamCredentialReason);
    if (isDirectSharedSignInWaitCodeV1(code)) return t('session.startFailure.teamCredentialBinding.sharedSignInWaiting');
    const teamCreationRefusal = readTeamCreationPolicyRefusalV1(code, record.details);
    if (teamCreationRefusal) return teamsCreateRefusalText(teamCreationRefusal.reason === 'managed_only'
        ? { kind: 'administered', administratorNames: [] }
        : { kind: 'off' });
    if (code === 'home_policy_widening_unconfirmed') return t('homeGovernance.signInPolicy.errorWideningUnconfirmed');
    const waitingForTeamPlan = readTeamSeatSubscriptionRefusalMessage(code, record.details);
    if (waitingForTeamPlan) return waitingForTeamPlan;
    if (code === 'team_seats_required' || isTeamSeatPriceConfirmationRequiredV1(code, record.details)) return t('teams.billing.neededOnSeats');
    if (code === RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE && options?.transportTarget !== 'home') return t('errors.networkError');
    // Send had yet to run when the schema read failed.
    const schemaRead = asRecord(record.failureCause);
    if (schemaRead?.phase === 'session.message.input_schema') {
        if (isActionOutcomeUnknownErrorCodeV1(schemaRead.errorCode)) return t('errors.tryAgain');
        const availability = readTransientAvailabilityFailure(schemaRead.errorCode, { safeToRetry: true });
        if (availability) return availability.message;
    }
    // Refused before anything ran, for a cause the Machine could not name: the same press can simply be given again.
    if (code === 'action_not_admitted') return `${t('ui.pluginUi.actionFailed')} ${t('errors.tryAgain')}`;
    if (code === INPUT_STOPPED_BEFORE_READ) return t('session.runtimeFailure.inputStopped');
    if (code === 'database_outcome_unknown') return t('plugins.database.failure.database_outcome_unknown');
    const transient = readTransientFailure(record, options);
    if (transient) return !options?.safeToRetry && transient.effectMayHaveApplied ? t('toolView.pending.unknownDescription') : transient.message;
    // An unconfirmed effect keeps its recovery even when its transport cause is known.
    // One neutral sentence for every surface; drag-and-drop keeps its own list wording at its own call sites.
    if (isActionOutcomeUnknownErrorCodeV1(code)) {
        return options?.outcomeUnknownMessage ?? t(options?.safeToRetry ? 'errors.tryAgain' : 'errors.scmOutcomeUnknown');
    }
    // A transport wrapper can say Forbidden while its producer names unavailable
    // infrastructure. Present that validated cause before the wrapper's generic copy.
    const cause = record.failureCause === undefined ? null : readActionFailureCauseV1(record.failureCause);
    if (cause?.phase === 'session.message.attachment_read') return t('session.runtimeFailure.composerAttachmentUnreadable');
    if (code === 'provider_unavailable' && cause
        && (cause.phase === MANAGED_INSPECT_ACTION_ID_V1 || cause.phase === MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1
            || isManagedPowerOrDeleteActionIdV1(cause.phase))) {
        return t('session.providerEndpointFailure.unavailable');
    }
    if (cause && !('kind' in cause) && cause.nativeErrorReason === PROVIDER_REJECTED_BEFORE_ACCEPTANCE) {
        return t('session.runtimeFailure.inputRejected');
    }
    if (cause && 'nativeErrorReason' in cause && cause.nativeErrorReason) {
        if (cause.phase === MANAGED_REBUILD_ACTION_ID_V1) {
            return describeManagedAcquisitionRefusal(cause.nativeErrorReason) ?? t('managedMachines.detail.controllerRequestFailed');
        }
        if (cause.phase === 'machines.managed.wake') {
            if (cause.nativeErrorReason === MANAGED_LIFECYCLE_PENDING) return t('session.pendingActivation.waiting.title');
            if (cause.nativeErrorReason === 'managed_not_found') return t('session.startFailure.cause.managed_not_found');
        }
    }
    switch (readManagedWakeFailureCopyKind(cause)) {
        case 'startFailed':
            return t('managedWake.startFailed', {
                machine: options?.machine?.displayName ?? t('localServices.scope.machine'),
                messageQueued: false,
            });
        case 'controllerUnavailable':
            return t('managedMachines.controller.requiredUnnamed');
    }
    if (code === 'managed_power_required' || isMachineStartRequiredFailureCause(cause)) return t('managedWake.startBeforeSend');
    const openSurfaceReason = readPluginUiOpenSurfaceFailureReasonV1(cause ?? undefined);
    if (openSurfaceReason) return t(`pluginSurfaces.openRefusal.${openSurfaceReason}`);
    if (code === 'recipient_key_unavailable' && cause?.phase === 'approval.artifact_create'
        && asRecord(record.details)?.reason === 'encryption_inconsistent') {
        return t('approvals.artifactEncryptionInconsistent');
    }
    const approvalDescriptionKey = resolveApprovalNotSupportedDescriptionKey(code, cause);
    if (approvalDescriptionKey) return t(approvalDescriptionKey);
    if (cause?.phase.startsWith('plugin.webhook.')) {
        switch (cause.errorCode) {
            case 'idempotency_conflict':
            case 'credentialChanged':
            case 'revisionConflict':
                return t('approvals.conflictFailure');
            case 'targetUnavailable':
                return t('settingsPlugins.webhookAdministration.retargetUnavailable');
            case 'targetMismatch':
                return t('settingsPlugins.webhookAdministration.targetChanged');
            case 'incompatible':
                return t('settingsPlugins.webhookAdministration.targetIncompatible');
            case 'replayLimit':
                return t('settingsPlugins.webhookAdministration.replayLimitReached');
            case 'endpointUnavailable':
                return t('settingsPlugins.webhookAdministration.endpointUnavailable');
            case 'not_found':
                // The Home answers this for its own endpoint routes only while plugin webhooks are off.
                if (cause.phase.startsWith('plugin.webhook.endpoint')) return t('errors.heartbeatPluginWebhooksDisabled');
                break;
            case 'unavailable':
            case 'endpoint_unavailable':
                return cause.phase.startsWith('plugin.webhook.delivery')
                    ? t('settingsPlugins.webhookAdministration.deliveryUnavailable')
                    : t('settingsPlugins.webhookAdministration.endpointUnavailable');
        }
    }
    const envelopeRefusalCopy = resolveExternalActionEnvelopeRefusalCopy(cause);
    if (envelopeRefusalCopy) return envelopeRefusalCopy;
    const requesterMaterialCopy = resolveRequesterAccountMaterialCauseCopy(code, cause, options?.machine?.displayName ?? options?.serviceCommand?.machine);
    if (requesterMaterialCopy) return requesterMaterialCopy;
    const custodyCopy = resolveMachineCustodyRefusalCopy(code, cause);
    if (custodyCopy) return custodyCopy;
    const machineUnsupported = resolveMachineUnsupportedOperationReasonCopy(code, cause, options?.machine);
    if (machineUnsupported) return machineUnsupported;
    if (code === CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED) return presentSessionStartupFailureCause(code);
    if (cause?.phase === 'session.connected_account.renewal'
        && (code === 'broker_credential_withdrawn' || code === 'reconnect_required')) {
        return t('connectedServices.diagnostics.body.connected_service_credential_reconnect_required');
    }
    if (cause?.phase === 'session.message.requester_resume') {
        const startupRefusal = presentSessionStartupFailureCause(cause.errorCode);
        if (startupRefusal) return startupRefusal;
    }
    if (cause && !('kind' in cause) && cause.errorCode !== null && cause.errorCode !== code) {
        const causeMessage = readFailureFallbackMessage({ code: cause.errorCode, failureCause: cause }, options);
        if (causeMessage) return causeMessage;
    }
    if (code === 'provider_account_grant_stale' || code === 'provider_account_scope_required' || code === 'provider_model_not_found') {
        return t(presentProviderError(code).descriptionKey);
    }
    if (code === CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialScopeMissing) {
        return t(connectedServiceUxDiagnosticBodyKey(code));
    }
    if (code === 'plugin_connected_account_binding_out_of_scope') {
        return t('connectedServices.errors.accountAccessUnavailable');
    }
    if (code === 'service_command_no_shell') return t('machineServices.command.reason.stopNoShell');
    if (code === 'service_command_stop_failed') return t('machineServices.command.reason.stopFailed');
    if (options?.serviceCommand) {
        const { service, machine } = options.serviceCommand;
        switch (code) {
            case 'service_admission_unavailable':
            case 'service_operation_unavailable':
            case 'service_selection_invalid':
            case 'compose_service_unavailable':
            case 'unsupported_action': return t('machineServices.command.reason.unavailable', { service, machine });
            case 'secret_redaction_unavailable':
            case 'secret_redaction_redeploy_required': return t('machineServices.command.reason.redeploy', { service });
            case 'action_account_scope_changed': return t('machineServices.command.reason.account');
        }
    }
    // A cloud computer can be on while its Happier never confirmed the start; retrying or waiting is the next step.
    if (isMachineUnreachableFailureCode(code) || code === 'native_boot_unconfirmed') {
        return t('errors.daemonUnavailableBody');
    }
    if (code === 'workspace_target_unavailable') return t('files.pane.workspaceUnavailableReason');
    // A Home answer outside its named refusals (5xx, 408, 429) is the Home's own failure; the code stays in details.
    if (code === 'upstream_error' || code === 'service_unavailable' || code === 'home_unknown') return t('errors.serverError');
    if (code === 'command_failed') return t('workflows.problem.commandFailed');
    const discussionCode = typeof code === 'string' && code.startsWith('discussion')
        ? DiscussionErrorCodeV1Schema.safeParse(code) : null;
    if (discussionCode?.success) return discussionFailureLabel(discussionCode.data, options?.discussionInSession);
    const prerequisite = describeActionExecutionPrerequisite(code);
    if (prerequisite) return record.kind === 'refused' && prerequisite.recovery === 'access'
        ? t('files.transfers.failureReasons.accessRefused') : prerequisite.message;
    if (code === 'account_key_added_in_another_tab') return t('settingsAccount.keyAddedInAnotherTab');
    if (code === 'contributed_action_unavailable') return t('pluginRuntime.actionUnavailable');
    if (code === 'takeover_required') return t('session.pendingMessages.admissionRejected.takeoverRequired');
    if (isSessionLookupRefusal(code, cause)) return t('session.pendingMessages.admissionRejected.targetNotReachable');
    const outsideFolder = describeFileOutsideSessionFolder(code, record.error);
    if (outsideFolder) return outsideFolder;
    if (code === 'session_input_target_unavailable' || code === 'requester_session_not_current') return t('session.pendingMessages.admissionRejected.targetUnavailable');
    if (code === 'question_answer_mismatch') return t('errors.questionAnswerMismatch');
    if (code === 'permission_exceeds_ceiling') return t('organizationPolicy.permissionModeChangeRefused');
    if (code === 'client_required') return t('errors.clientRequired');
    if (code === 'secret_save_client_required') return t('errors.secretSaveClientRequired');
    if (code === 'workspace_sync_client_required') return t('errors.workspaceSyncClientRequired');
    if (code === 'secret_use_client_required') return t('errors.secretUseClientRequired');
    if (code === 'resource_in_use') return t('secrets.catalog.inUseTitle');
    // The Home names neither person, so the sentence holds for whichever of the two has no username.
    if (code === 'username-required') return t('friends.bothNeedUsername');
    if (code === 'friends-disabled') return t('friends.disabled');
    if (code === 'cancelled') return t('voiceSurface.actionCanceled');
    if (code === 'admission_unavailable') return t('session.startFailure.cause.admission_unavailable');
    if (code === 'review_fix_requires_workspace_writes') return t('workflows.problem.reviewFixRequiresWorkspaceWrites');
    if (code === 'role_policy_unenforceable') return t('errors.rolePolicyUnenforceable');
    if (code === 'compose_docker_tool_unavailable') return t('errors.machineComposeDockerToolUnavailable');
    if (code === 'systemd_tool_unavailable') return t('errors.machineSystemdToolUnavailable');
    if (code === 'machine_admin_access_required') return t('errors.machineAdminAccessRequired');
    // One change at a time per Machine: another one runs or still waits for the administrator password.
    if (code === 'effect_in_progress') return t('errors.machineChangeInProgress');
    if (code === 'machine_network_review_required') return t('errors.machineNetworkReviewRequired');
    if (code === 'managed_cli_unavailable') return t('errors.machineManagedCliUnavailable');
    if (code === 'agent_isolation_unavailable') return t('errors.agentIsolationUnavailable');
    // Sync and Service moves to another person's Machine wait for an owner-decided consent step; none exists yet.
    if (code === 'requester_credential_disclosure_required') return t('errors.requesterCredentialDisclosureRequired');
    if (code === 'requester_account_material_unavailable') {
        return describeRequesterAccountMaterialUnavailable(options?.machine?.displayName ?? options?.serviceCommand?.machine);
    }
    const heldCause = describeSessionInputHeldCause(code);
    if (heldCause) return heldCause;
    if (code === 'sandbox_unavailable' || code === 'browser_root_unsupported' || code === 'managed_package_missing' || code === 'browser_runtime_provisioning_failed') {
        return resolveReasonCopy({ kind: 'browserFrame', reasonCode: code }).body;
    }
    if (code === 'reviewed_form_changed') return t('errors.reviewedFormChanged');
    if (code === 'selector_ambiguous') return t('errors.browserSelectorAmbiguous');
    if (code === 'field_value_rejected') return t('errors.browserFieldValueRejected');
    if (code === 'automation_busy') return t('errors.browserPageBusy');
    if (code === SCM_OPERATION_ERROR_CODES.NOT_REPOSITORY) {
        return [t('files.sourceControlOperations.preflightReasons.notRepository'), t('reviewWalkthrough.detail.chooseRepositoryFolder')].join(' ');
    }
    if (code === 'no_changes_in_scope') return t('reviewWalkthrough.detail.noChangesToReview');
    if (code === 'human_interrupted') return t('errors.personHadControl');
    if (code === 'stale_navigation') return t('errors.agentMustLookAgain');
    if (code === 'profile_exists') return t('browserShell.profile.management.profileExists');
    if (code === 'profile_not_found') return t('browserShell.profile.management.profileNotFound');
    if (code === 'profile_unavailable') return t('browserShell.profile.management.profileUnavailable');
    if (code === 'profile_purge_failed') return t('browserShell.profile.management.profilePurgeFailed');
    if (code === 'managed_browser_required') return t('browserShell.profile.management.managedBrowserRequired');
    if (code === 'file_save_failed' || code === 'file_save_unavailable' || code === 'browser_download_unavailable') {
        return t('files.fileWriteFailed');
    }
    if (code === 'navigation_placement_not_applied'
        || code === 'space_reorder_not_applied'
        || code === 'saved_view_reorder_not_applied') return t('entityDragDrop.reasons.generic');
    if (code === 'project_workspace_unavailable') return t('terminalEmbedded.errors.projectWorkspaceUnavailable');
    if (code === 'project_not_part_of_session') return t('errors.projectNotPartOfSession');
    if (code === 'project_session_grant_authentication_failed') return t('errors.projectNotOpenedHere');
    if (code === 'terminal_busy') return t('terminalEmbedded.errors.busy');
    const sshFailure = resolveSshSignInFailureCopy(code, record.error ?? record.message);
    if (sshFailure) return sshFailure;
    const nativeFailure = describeMachineNativeFailureCode(code, record.details, record.failure, record.error ?? record.message);
    if (nativeFailure) return nativeFailure;
    if (code === 'invalid_setting_value' || code === 'account_settings_mutation_invalid'
        || code === 'plugin_settings_invalid_value') return t('settings.writeValueRefused');
    if (code === 'setting_declaration_unavailable') return t('leveledSettings.refused.notOffered');
    if (code === 'setting_target_mismatch') return t('leveledSettings.refused.notHere');
    // The plugin Settings owner's typed refusals: the declaration or target moved before the write. Its storage-unavailable codes keep the caller's save-failed sentence.
    if (code === 'plugin_settings_unknown_key' || code === 'plugin_settings_target_not_current') return t('settings.writeContextChanged');
    if (code === 'account_settings_mutation_outcome_unknown') return t('settingsProviders.errors.mutationOutcomeUnknownDescription');
    // The computer was taking over the Account's new state, for example after encryption was switched, and started nothing.
    if (code === 'requester_account_context_unavailable' && record.effectAttempted === false) return t('errors.tryAgain');
    if (code === 'setting_not_bound' || code === 'action_account_scope_changed'
        || code === 'account_settings_mutation_conflict' || code === 'space_not_found') return t('settings.writeContextChanged');
    if (code === 'settings-conflict') return t('settings.writeConcurrentChange');
    if (code === 'mcp_catalog_conflict' || code === 'acp_catalog_conflict' || code === 'revision_conflict'
        || code === 'registry_revision_conflict'
        || code === 'resource_changed' || code === 'settings_conflict' || code === 'references_conflict'
        || code === 'currentness_conflict' || code === 'coach_remedy_unavailable' || code === 'coach_evidence_not_current') {
        return t('approvals.conflictFailure');
    }
    if (code === 'bot_template_release_version_required') return t('botTemplates.releaseVersionRequired');
    if (code === 'version_mismatch' || code === 'version-mismatch') return t('artifacts.browser.conflict.title');
    if (code === ARTIFACT_VIEW_ONLY_V1) return t('errors.itemViewOnly');
    if (code === 'artifact_not_found' || code === 'not_found') return t('artifacts.notFound');
    // Not found and not shared read alike, unless the Home names the Team whose sign-in opens the Review.
    if (code === 'review_not_found') return typeof asRecord(record.details)?.signInTeamId === 'string'
        ? resolveTeamAuthenticationRefusalCopy('team_authentication_required') : t('artifacts.notFoundReason');
    if (code === 'artifact_content_unavailable') {
        return t((record.status ?? cause?.httpStatus) === 503 ? 'common.unavailable' : 'artifacts.contentUnavailable');
    }
    if (code === PRIVATE_BINARY_STORAGE_UNAVAILABLE_CODE_V1) return t('artifacts.storageUnavailable');
    if (code === 'public_share_not_found') return t('shareSheet.publicLink.gone');
    if (typeof code === 'string' && code.startsWith('project_account_')) return t('widgetAdd.refusals.areaUnavailable');
    // A raw fetch rejection only identifies a Home when the caller supplied that context.
    const fetchMessage = code == null || code === 'action_failed'
        ? record instanceof TypeError ? record.message
            : cause?.errorCode == null && cause?.httpStatus == null
                ? typeof record.error === 'string' ? record.error : record instanceof Error ? record.message : null
                : null
        : null;
    // A failure can arrive without its cause; a browser's "Failed to fetch" is still told by its text.
    const fetchTypeError = record instanceof TypeError || cause?.errorClass === 'TypeError';
    // "network error" is Chrome's text for an answer cut off midway. The request was sent, so only its wording is shared
    // with a failed fetch; the retry owner must not read it as never sent.
    const fetchTransportFailed = fetchMessage !== null && (isFetchTransportFailure(fetchMessage, fetchTypeError)
        || (fetchTypeError && fetchMessage.trim().toLowerCase() === 'network error'));
    if (isHomeUnreachableFailureCode(code)
        || (options?.transportTarget === 'home' && (fetchTransportFailed || code === RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE))) {
        if (options?.retryIntent === 'send-question-answer') {
            options.onQuestionHomeUnreachable?.();
            return t('tools.askUserQuestion.offlineRetry');
        }
        return t('settingsPlugins.targetSelection.unreachableThisHome');
    }
    if (code === 'unreachable' || (code == null && record.kind === 'unreachable')) return t('errors.networkError');
    if (code === 'invalid_encrypted_envelope' || code === 'plugin_action_input_schema_invalid') return t('common.requestFailed');
    if (code === 'plugin_fetch_adapter_unavailable') return t('cloudComputers.providerRequestUnavailableHere');
    if (code === 'plugin_action_unavailable' || code === 'plugin_action_handler_missing') return t('ui.pluginUi.actionUnavailable');
    // The host's own English about a registration never reaches the person; its code says what happened.
    if (code === 'plugin_activation_failed') return t('pluginSurfaces.originReason.activation_refused');
    if (code === 'native_subagent_unavailable' || code === 'native_subagent_rejected') return t('toolView.outcome.nativeHelperStopUnconfirmed');
    if (code === 'PLUGIN_DAEMON_RUNTIME_UNAVAILABLE') return t('settingsProviders.errors.pluginRuntimeUnavailableDescription');
    if (code === 'preset_limit_reached') return t('machinePresets.limitWaits');
    if (code === 'pool_no_available_machine') return t('machinePresets.poolNoMachine');
    if (code === 'approval_required') return options?.notAppliedMessage ?? t('notifications.activity.permissionFallbackBody');
    if (code === 'approval_stale') return t(isProjectCopyDestinationOccupied(record.details)
        ? 'projects.open.copyDestinationOccupied' : 'approvals.staleFailure');
    // The refusal's cause names the question; its wrapper below is also what an API token or a plugin gets.
    const questionAnswerRefusal = describeQuestionAnswerRefusal(code);
    if (questionAnswerRefusal) return questionAnswerRefusal;
    const attachmentRefusal = describeNotificationAttachmentRefusal(code);
    if (attachmentRefusal) return attachmentRefusal;
    if (code === 'notification_delivery_unavailable'
        && readNotificationDelivery(record.details).notReached?.some(entry => isNotificationDeliveryUnknown(entry.reason))) {
        return t('boards.digest.deliveryUnknown');
    }
    if (code === 'present_user_required') return t('askSomebody.needsPerson.action');
    const teamAuthentication = resolveTeamAuthenticationRefusalCopy(code);
    if (teamAuthentication) return teamAuthentication;
    // A person's decline keeps the approval vocabulary the App already uses; a surface's own not-applied message still wins.
    const approvalDisposition = readActionApprovalDeclineDisposition(code);
    if (approvalDisposition) {
        return options?.notAppliedMessage ?? (approvalDisposition === 'canceled' ? t('voiceSurface.actionCanceled') : formatApprovalStatusLabel(approvalDisposition));
    }
    if (isActionTurnedOffErrorCode(code)) {
        // Decode the owner's decision at the public failure boundary; presentation never resolves policy again.
        const decision = FeatureDecisionSchema.safeParse(asRecord(record.details)?.featureDecision).data;
        // Nobody turned it off: the Home did not answer whether it has the feature.
        if (decision?.state === 'unknown' && decision.blockerCode === 'probe_failed') return t('settingsPlugins.targetSelection.unreachableThisHome');
        const titleKey = decision && resolveFeatureAvailabilityArm(decision) === 'policy_disabled' && decision.blockedBy === 'local_policy'
            ? getUiFeatureDefinition(decision.featureId).settingsToggle?.titleKey : undefined;
        return titleKey
            ? t('settingsVoice.pages.conversations.agentFeatureRequired', { feature: tLoose(titleKey) })
            : t('actionConfirmations.turnedOffUnnamedMessage');
    }
    const widgetRefusal = readWidgetRefusalMessage(code, record.details);
    if (widgetRefusal) return widgetRefusal;
    const sessionInputLabel = getSessionInputFailureLabelKey({ code });
    if (sessionInputLabel) return t(sessionInputLabel);
    if (code === 'codex_reset_credit_sign_in_required' || code === 'codex_reset_credit_native_login_required') {
        return t('newSession.codexCloud.signInRequired');
    }
    if (code === 'codex_reset_credit_rejected') return t('errors.operationFailed');
    if (code === 'codex_reset_credit_window_unavailable') return t('session.usageLimitRecovery.resetCreditWindowUnavailable');
    if (code === 'public_origin_unavailable') return t('pageEditor.noPublicAddress');
    if (code === 'feature_policy_disabled') return t('settingsVoice.pages.conversations.agentFeatureRequired', { feature: t('settingsFeatures.expVoiceAgent') });
    if (code === 'account_mode_mismatch' || code === 'recipient_mode_unsupported') return t('secrets.catalog.status.recipient_mode_unsupported');
    if (isSavedKeyRefusal(code)) return t(savedKeyRefusalKeys[code]);
    if (code === 'broker_operation_outcome_uncertain') return options?.outcomeUnknownMessage ?? t('errors.scmOutcomeUnknown');
    const managedRefusal = typeof code === 'string' ? describeManagedAcquisitionRefusal(code, record.details) : null;
    if (managedRefusal) return managedRefusal;
    // The service that keeps keys has more codes than a person can act on; none of them reaches the screen.
    if (typeof code === 'string' && code.startsWith('broker_')) return t('errors.keyServiceUnavailable');
    switch (code) {
        case 'database_connection_refused':
        case 'database_connection_unavailable':
        case 'database_target_unavailable':
        case 'database_connection_not_shared':
            return resolveReasonCopy({ kind: 'pluginRuntime', reasonCode: code }).body;
        case 'read_role_invalid':
        case 'target_mismatch':
        case 'database_read_role_binding_failed':
        case 'database_read_role_database_unavailable':
        case 'database_read_role_mandatory_roles':
        case 'database_read_role_not_read_only':
        case 'database_read_role_plan_changed':
        case 'database_read_role_setup_failed':
        case 'database_read_role_setup_incomplete':
        case 'database_read_role_tls_hostname_required':
        case 'database_cancelled':
            return t(`plugins.database.failure.${code}`);
    }
    // Telemetry setup repairs its own unconfirmed key; the shared sentence is about a computer.
    const deploymentRefusal = code === 'template_domain_required' || code === 'deployment_docker_socket_access_denied' || code === 'artifact_encryption_material_unavailable' || code === 'native_build_failed'
        || (code === deploymentPrivateRepositoryNeedsOwnerV1.errorCode && asRecord(record.details)?.requiredFact === deploymentPrivateRepositoryNeedsOwnerV1.requiredFact)
        || (code === 'installation_key_unbound' && asRecord(record.details)?.recovery !== 'telemetry_setup') ? readDeploymentRefusalRecoveryText(code, record.details) : null;
    if (deploymentRefusal) return deploymentRefusal.remedy;
    if (code === 'installation_key_mismatch' && asRecord(record.details)?.recovery === 'restart_daemon') {
        return readDeploymentRefusalRecoveryText('installation_key_unbound', record.details)?.remedy ?? null;
    }
    // The Home refused the target Machine as offline (its admission's typed availability diagnostic, carried as the
    // HTTP refusal body or as the diagnostic itself): say so instead of a bare "Request failed."
    const targetDetails = code === 'target_unavailable' ? asRecord(record.details) : null;
    const machineDisplayName = options?.detailsAudience !== 'recipient' && typeof targetDetails?.machineDisplayName === 'string'
        ? targetDetails.machineDisplayName : undefined;
    const availabilityCopy = targetDetails && resolveMachineTargetUnavailableReasonCopy(targetDetails, options?.machine?.displayName ?? machineDisplayName);
    if (availabilityCopy) return availabilityCopy;
    if (options?.machine && isMachineDaemonRpcUnsupportedError({ rpcErrorCode: code })) {
        return t('errors.machineOperationUnsupported');
    }
    // A routing refusal alone establishes neither daemon availability nor method support.
    if (code === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE) {
        return options?.targetUnavailableMessage ?? t('errors.actionTargetUnavailable');
    }
    const teardownPreviewCopy = resolveTeardownPreviewUnavailableMessage(code, record.error, cause);
    if (teardownPreviewCopy) return teardownPreviewCopy;
    if (code === 'workspace_unavailable' || targetDetails?.reason === 'workspace_unavailable') return t('errors.workspaceUnavailableOnMachine');
    if (code === 'client_surface_unavailable') return t('errors.actionClientSurfaceUnavailable');
    if (code === 'target_unavailable') return options?.targetUnavailableMessage ?? t('errors.actionTargetUnavailable');
    if (code === 'activity_entry_unavailable') return t('errors.actionTargetUnavailable');
    // The chosen window closed before the choice was saved: the picker's own sentence asks for another one.
    if (code === 'computer_target_not_available') return t('computerUse.picker.closed');
    if (code === 'machine_not_found') return t('machine.notFoundReason');
    if (code === 'machine_metadata_conflict') return t('homeSettings.page.conflictTitle');
    // A read or run that needs a Machine nobody chose (no Session to run in, and no Machine named).
    if (code === 'machine_not_selected') return t('workflows.page.unavailable.machine_not_selected');
    // A read or run that needs a Session nobody chose (a walkthrough's Narrator choices come from its Session).
    if (code === 'session_not_selected') return t('errors.sessionNotSelected');
    // The chosen Role is gone, turned off, or runs as its own Session where background work was asked for.
    if (code === 'role_target_unavailable' || code === 'role_runs_as_mismatch') return t('workflows.problem.roleTargetUnavailable');
    // A typed Session id that opens no Session for this Account (unknown, or not this Account's).
    if (code === 'session_not_found') return t('errors.sessionNotFound');
    if (code === 'workspace_managed_missing') return presentSessionStartupFailureCause(code);
    if (code === 'session_not_running') return t('errors.sessionNotRunning');
    if (code === 'session_runner_unavailable') return t('errors.sessionRunnerUnavailable');
    const runStartupUnavailable = presentExecutionRunStartupUnavailable(code);
    if (runStartupUnavailable) return runStartupUnavailable;
    const startupRecovery = presentSessionStartupFailureRecovery([code]);
    if (startupRecovery) return startupRecovery.message;
    // A Home or Machine answer the reader could not parse; the code alone says nothing to a person.
    if (code === 'invalid_response') return t('errors.unreadableReply');
    // A read of the Home that got no answer: a lost connection, or a Home that is down behind its proxy.
    if (code === 'network_error' || code === 'http_error') return t('server.homes.unavailableDescription');
    // The Action executor wraps a fetch rejection in a generic failure and carries its original error class.
    if (code == null || code === 'action_failed') {
        if (fetchTransportFailed) return t('errors.networkError');
        const httpStatus = cause?.httpStatus ?? record.status;
        if (httpStatus === 502 || httpStatus === 503 || httpStatus === 504) return t('server.homes.unavailableDescription');
        if (cause?.errorClass === 'AbortError') return t('common.requestFailed');
    }
    if (options?.closedCodesOnly) return null;
    // The refusing computer writes a Provider refusal's standard sentence in English; the person reads its translation.
    const refusal = readProviderRefusalCodeV1({ ...record, errorCode: code });
    if (refusal) return t(presentProviderError(refusal).descriptionKey);
    // Error text that only repeats its code leaves the caller's fallback in place.
    // A runtime refusal's error is its reason code, not a sentence.
    const error = typeof record.error === 'string' && !runtimeRefusal ? record.error.trim() : '';
    if (error.length > 0 && error !== code) {
        // An error text can be a bare code itself; it reads as that code, and never as words for a person.
        return /^[a-z0-9]+(_[a-z0-9]+)+$/.test(error) ? readFailureFallbackMessage({ errorCode: error }, options) : error;
    }
    const errorMessage = typeof record.errorMessage === 'string' ? record.errorMessage.trim() : '';
    if (errorMessage.length > 0 && errorMessage !== code) return errorMessage;
    if (code === 'review_record_unavailable') return t('files.reviewComments.durable.contentUnavailable');
    // A provider's typed refusal is true for any Action. Every other cause leaves the caller its own sentence; a failed
    // step's Agent causes belong to `presentWorkflowStepFailure`.
    const provider = ProviderErrorCodeV1Schema.safeParse(code);
    return provider.success ? t(presentProviderError(provider.data).descriptionKey) : null;
}

function readTransientFailure(record: Record<string, unknown> | null, options?: FailurePresentationOptions) {
    return readTransientAvailabilityFailure(record?.errorCode ?? record?.code, options)
        ?? readTransientAvailabilityFailure(asRecord(record?.failureCause)?.errorCode, options);
}

/** Thrown adapters retain the same typed failure copy as Action result envelopes. */
export function resolveActionExecutionErrorMessage(error: unknown, fallbackMessage: string, options?: FailurePresentationOptions): string {
    return readFailureMessage(error, options) ?? fallbackMessage;
}

/** Connection copy for Home-scoped readers that otherwise retain their own failure message. */
export function describeConnectionUnavailableFailure(errorCode: unknown, adapterMessage?: string): string | null {
    const code = errorCode == null || errorCode === 'action_failed' ? adapterMessage : errorCode;
    if (!isHomeUnreachableFailureCode(code) && !isMachineUnreachableFailureCode(code) && code !== RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE) {
        return null;
    }
    return readFailureMessage({ errorCode: code }, { closedCodesOnly: true, transportTarget: 'home' });
}

export type QuestionAnswerFailure = Readonly<{ failure: string; homeUnreachable?: true }>;

/** Preserve the Home refusal for the question presenter that owns the retry interaction. */
export function resolveQuestionAnswerFailure(
    error: unknown,
    fallbackMessage: string,
): QuestionAnswerFailure {
    let homeUnreachable = false;
    const failure = readFailureMessage(error, {
        retryIntent: 'send-question-answer',
        transportTarget: 'home',
        onQuestionHomeUnreachable: () => { homeUnreachable = true; },
    }) ?? fallbackMessage;
    return homeUnreachable ? { failure, homeUnreachable: true } : { failure };
}

export function resolveSideChatFailureMessage(reason?: string): string {
    const unavailable = t('sideChat.unavailable');
    if (reason === 'route_claim_unavailable') return `${unavailable} ${t('errors.tryAgain')}`;
    if (reason === 'side_chat_scope_retired') return t('errors.actionTargetUnavailable');
    if (reason === 'route_claim_refused') return t('sideChat.reclaim');
    if (reason === 'not_found') return unavailable;
    return resolveActionExecutionErrorMessage({ code: reason }, unavailable, { closedCodesOnly: true });
}

/** A failed plugin-setting save: the owner's typed refusal in its Settings copy, any other failure in the generic save sentence. */
export function presentPluginSettingSaveFailure(refusalCode: string | null | undefined): string {
    const generic = t('settingsPlugins.genericSettingsSaveError');
    if (refusalCode === 'whole_number_required') return t('connectedServices.detail.groupActions.invalidPriorityBody');
    if (refusalCode === 'number_required') return t('settingsAgents.invalidNumber');
    if (refusalCode === 'json_required') return t('settingsAgents.invalidJson');
    return refusalCode ? resolveActionExecutionErrorMessage({ code: refusalCode }, generic) : generic;
}

function isFailedResult(value: unknown): boolean {
    const record = asRecord(value);
    return record?.ok === false || record?.type === 'error';
}

/** Both thrown adapters and returned Action envelopes use the cause owner's title. */
export function resolveActionExecutionFailureTitle(value: unknown, fallbackTitle: string): string {
    const failure = readActionExecutionFailureRecord(value) ?? asRecord(value);
    if (isDemoUnavailable(failure)) return t('common.demo.notInDemo');
    return readTransientFailure(failure)?.title ?? fallbackTitle;
}

export function readActionExecutionFailureRecord(value: unknown): Record<string, unknown> | null {
    const topLevel = asRecord(value);
    if (!topLevel || isFailedResult(topLevel)) return topLevel;
    const inner = asRecord(topLevel.result);
    if (isFailedResult(inner)) return inner;
    const results = Array.isArray(inner?.results) ? inner.results : [];
    return asRecord(results.find(isFailedResult));
}

export function readTeamSeatSubscriptionRefusalMessage(code: unknown, details: unknown): string | undefined {
    if (!isTeamActiveSubscriptionRequiredV1(code, details)) return undefined;
    return t('teams.billing.activePlanNeeded');
}

export function resolveActionExecutionFailureMessage(
    result: unknown,
    fallbackMessage: string,
    options?: FailurePresentationOptions,
): string | null {
    if (!asRecord(result)) return fallbackMessage;
    const failure = readActionExecutionFailureRecord(result);
    return failure ? readFailureMessage(failure, options) ?? fallbackMessage : null;
}


/** The existing combined reason/recovery copy, with the disclosure's safe reference fields. */
export function presentActionExecutionFailure(failure: PluginUiActionFailureV1, fallbackMessage = t('common.requestFailed'), options?: FailurePresentationOptions): PluginUiActionFailurePresentationV1 {
    // New document and link recipient disclosures use the Action envelope's reference fields.
    const details = options?.detailsAudience === 'recipient' ? {} : readSafeFailureDetails(failure.details);
    const authorSentence = readReplacedAuthorSentence(failure, options);
    const technicalDetails = [
        ...(authorSentence ? [{ key: 'message', label: t('approvals.failureTechnicalLabels.reason'), value: authorSentence }] : []),
        { key: 'code', label: t('workflows.run.technical.failureCode'), value: failure.errorCode },
        ...(failure.requestId ? [{ key: 'requestId', label: t('browserDiagnostics.host.devtools.fields.requestId'), value: failure.requestId }] : []),
        ...(failure.effectAttempted === undefined ? [] : [{ key: 'effectAttempted', label: t('approvals.failureTechnicalLabels.effectAttempted'), value: String(failure.effectAttempted) }]),
        ...Object.entries(details).map(([key, value]) => ({ key, label: key, value: String(value) })),
        ...(failure.failureCause ? [
            { key: 'causePhase', label: t('approvals.failureTechnicalLabels.causePhase'), value: failure.failureCause.phase },
            ...(failure.failureCause.errorClass === 'AxiosError' ? []
                : [{ key: 'errorClass', label: t('approvals.failureTechnicalLabels.errorClass'), value: failure.failureCause.errorClass }]),
            ...(failure.failureCause.errorCode && failure.failureCause.errorCode !== failure.errorCode
                ? [{ key: 'causeCode', label: t('approvals.failureTechnicalLabels.causeCode'), value: failure.failureCause.errorCode }] : []),
            ...('nativeErrorCode' in failure.failureCause && failure.failureCause.nativeErrorCode
                ? [{ key: 'nativeErrorCode', label: t('approvals.failureTechnicalLabels.causeCode'), value: failure.failureCause.nativeErrorCode }] : []),
            ...('nativeErrorReason' in failure.failureCause && failure.failureCause.nativeErrorReason
                ? [{ key: 'nativeErrorReason', label: t('approvals.failureTechnicalLabels.reason'), value: failure.failureCause.nativeErrorReason }] : []),
            ...(failure.failureCause.httpStatus != null ? [{ key: 'httpStatus', label: t('approvals.failureTechnicalLabels.httpStatus'), value: String(failure.failureCause.httpStatus) }] : []),
        ] : []),
    ];
    return { reason: resolveActionExecutionFailureMessage(failure, fallbackMessage, options) ?? fallbackMessage,
        // The presenter currently owns one combined message; never infer a second instruction from code.
        nextStep: null, technicalDetails };
}
