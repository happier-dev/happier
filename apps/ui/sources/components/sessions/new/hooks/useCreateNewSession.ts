import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { SessionDirectoryIntentV1 } from '@happier-dev/protocol/sessions/creation/sessionDirectoryIntentV1';
import type { PrepareManagedMachinePresetForFirstStart } from './newSessionScreenModelTypes';
import { readWorkspacePathSpellingV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm/operationError';
import { projectSessionDefaultsSelectionForHome } from '@/hooks/projects/useProjectSessionDefaults';
import { isActionApprovalDeclinedErrorCode, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveMachineRetentionNativeIntentV1, resolveManagedMachineRuntimeV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import { useOpenExecutionRunLauncherDraft } from '@/components/sessions/runs/launcher/useOpenExecutionRunLauncherDraft';
import { sessionModelPickerValueFromRef, sessionModelSelectionKey } from '@/components/sessions/modelPicker/sessionModelSelectionKey';
import { canCreateSessionWithInitialAccess, useSessionCollaborationAvailability } from '@/hooks/session/useSessionCollaborationAvailability';
import * as React from 'react';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { SESSION_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import { getTranslationValue, t } from '@/text';
import { getErrorMessage } from '@/utils/errors/getErrorMessage';
import { Modal } from '@/modal';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { inspectWorkSuggestionForStart, openLinkedWorkSuggestion, settleStartedWorkSuggestion } from '@/sync/ops/actions/workSuggestionStart';
import { formatWorktreeIncludeSummary } from '@/components/workspaces/scm/worktrees/worktreeIncludePresentation';
import { createPluginActionCallerContext } from '@/components/plugins/surfaces/pluginActionCallerContext';
import { readSessionStartCopyPlacementAttachmentV1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import { getMachineSentenceName, readDisplayedMachineName } from '@/utils/sessions/machineDisplayNames';
import type { SessionSpawnLaunchErrorV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnLaunchErrorV1';
import { resolveAgentCatalogProjection } from '@/agents/backendCatalog/agentCatalogProjection';
import { isMachineAgentStartRefusalCode, presentMachineAgentStartRefusal, presentMachineAgentUpdateNotice, readMachineAgentInstallFailureCode, type MachineAgentStartRefusalCode } from '@/components/machines/agents/presentMachineAgentStartRefusal';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { isOwnMachine } from '@/sync/store/domains/machines/ownMachines';
import { confirmAgentInstallChange } from '@/components/settings/agents/install/agentInstallChangeConfirm';
import { readMachineAgentsForScope, type MachineAgentsSnapshot } from '@/agents/machineAgents/useMachineAgents';
import { resolveMachineAgentAcquireIntentV1 } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import { sync } from '@/sync/sync';
import { actionOperationPresentationCoordinator } from '@/components/inbox/actionOperations/actionOperationPresentationRuntime';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { readAccountSettingsForScope } from '@/sync/domains/state/accountSettingsPersistence';
import { useAccountSettingsScope, useApplyAuthoringMemoryDelta } from '@/sync/store/settingsWriters';
import { rememberLastUsedBackendSelection } from '@/sync/domains/state/newSessionTargetUiState';
import { storage, useSetting, useStorage } from '@/sync/domains/state/storage';
import { resolveTerminalSpawnOptions, TERMINAL_HOST_DISPLAY_NAMES } from '@/sync/domains/settings/terminalSettings';
import { areServerProfileIdentifiersEquivalent, getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { resolveNewSessionServerTarget } from '@/sync/domains/server/selection/serverSelectionResolver';
import { getMissingRequiredConfigEnvVarNames } from '@/utils/profiles/profileConfigRequirements';
import type { SecretChoiceByProfileIdByEnvVarName } from '@/utils/secrets/secretRequirementApply';
import { getBuiltInProfile } from '@/sync/domains/profiles/profileUtils';
import { isProfileCompatibleWithBackendTarget, type AIBackendProfile } from '@/sync/domains/profiles/profileCompatibility';
import type { SavedSecretReferenceResolution } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { captureServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { captureActiveServerAccountScopeLifetime, getActiveServerAccountScope, selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import type { UiActionSentRequest } from '@/sync/api/externalActionAccountTransport';
import { getPromptLibraryCatalogValue } from '@/sync/store/settings/promptLibraryCatalogSnapshot';
import { readCurrentPromptLibraryCatalogValue } from '@/sync/engine/settings/promptLibraryCatalogEngine';
import { resolveEffectiveWindowsRemoteSessionLaunchMode } from '@/sync/domains/session/spawn/windowsRemoteSessionLaunchMode';
import { resolveSessionRecordAssociationKey } from '@/sync/domains/session/listing/recordHistory';
import type { SessionRecordRefV1 } from '@happier-dev/protocol/sessions/listing/recordHistory';
import { getAgentCore, isBundledAgentId, type AgentId } from '@/agents/catalog/catalog';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { buildLastUsedBackendTargetSettings } from '@/agents/backendCatalog/buildLastUsedBackendTargetSettings';
import { buildSpawnEnvironmentVariablesFromUiState, buildSpawnSessionExtrasFromUiState, getAgentResumeExperimentsFromSettings, getNewSessionPreflightIssues } from '@/agents/catalog/catalog';
import {
    areAgentPluginSettingsPending,
    type AgentPluginSettingsReadiness,
    type AgentPluginSettingsSnapshot,
} from '@/agents/registry/registryUiBehavior';
import { resolveNewSessionBehaviorAgentId } from '@/components/sessions/new/modules/newSessionBehaviorAgent';
import { resolveStrictV2ProfileSecretReadiness } from '@/components/sessions/new/modules/resolveStrictV2ProfileSecretReadiness';
import { isLaunchProfileReviewCurrent } from '@/components/sessions/new/modules/profileHelpers';
import type { UseMachineEnvPresenceResult } from '@/hooks/machine/useMachineEnvPresence';
import { getMachineCapabilitiesSnapshot } from '@/hooks/server/useMachineCapabilitiesCache';
import type { PermissionMode, ModelMode } from '@/sync/domains/permissions/permissionTypes';
import { getModelOptionsForAgentType, type PreflightModelList } from '@/sync/domains/models/modelOptions';
import type { PreflightSessionModeList } from '@/sync/domains/sessionModes/sessionModeOptions';
import {
    type BackendTargetRefV2,
    type BackendTargetRefV2Input,
    type PersistedBackendTargetRefV2} from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import {
    type ProviderErrorV1} from '@happier-dev/protocol/providers/errors';
import {
    type SecretReferenceOverlayV1} from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import {
    type WindowsRemoteSessionLaunchMode,
} from '@happier-dev/protocol/sessions/metadata/windowsRemoteSessionLaunchMode';
import type { AcpConfigOptionOverridesV1} from '@happier-dev/protocol/sessions/metadata/overrides';
import { readFirstMessageTitle } from '@happier-dev/protocol/sessions/metadata/sessionTitle';
import { deriveSessionCreationTagV1, PRESENT_USER_SESSION_CREATION_NAMESPACE } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { buildSessionSpawnInitialInputLocalIdV1 } from '@happier-dev/protocol/sessions/messages/spawnedFirstTurn';
import type { ComposerSnapshotV1} from '@happier-dev/protocol/plugins/ui/composer';
import { RawIngressStructuredInputV1Schema, type RawIngressStructuredInputV1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import type { SessionSpawnNewHomeActionInputV2, SessionSpawnNewInitialInputV1, SessionSpawnNewInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SESSION_CONTENT_ROOT_UPGRADE_COMMAND, SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { projectSessionSpawnNewRefusalFailureV1, type SessionAgentUpdateNoticeV1, type SessionSpawnNewInitialInputDispositionV1, type SessionSpawnNewResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { awaitManualSessionSpawnOperation, readManualSessionSpawnOperation } from '@/sync/domains/session/spawn/manualSessionSpawnOperation';
import type { SessionManagedCreationV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import type { AttachmentDraft } from '@/components/sessions/attachments/attachmentDraftModel';
import type { ReviewCommentDraft } from '@/sync/domains/input/reviewComments/reviewCommentTypes';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { areSameAgentRoutingIdentity, parsePermissionIntentAlias } from '@happier-dev/agents';
import { nowServerMs } from '@/sync/runtime/time';
import { syncReliabilityTelemetry } from '@/sync/runtime/syncReliabilityTelemetry';
import { resolveSessionPlanModeId, type AgentSessionModeDescriptor } from '@happier-dev/agents/sessionModes';
import { canInvokePromptTemplate, readPlanFirstComposerToken, resolveSessionComposerSend, type SessionComposerSendResolution } from '@/sync/domains/input/slashCommands/resolveSessionComposerSend';
import { executeSessionComposerResolution } from '@/sync/domains/input/slashCommands/executeSessionComposerResolution';
import { expandPromptTemplateInvocation } from '@/sync/domains/input/slashCommands/expandPromptTemplateInvocation';
import { resolvePromptInvocationComposerSendAction } from '@/sync/domains/input/slashCommands/promptInvocationBehavior';
import { createLazyDefaultActionExecutor } from '@/sync/ops/actions/lazyDefaultActionExecutor';
import { executeSessionLifecycleAction } from '@/components/sessions/actions/sessionActionExecution';
import { bindPluginUiNewSessionPostCreateActionV1, bindPluginUiNewSessionStartRefusalV1, rearmPluginUiNewSessionStartPrerequisiteV1 } from '@happier-dev/protocol/plugins/ui';
import {
    describeTriageSourceFailureV1, readTaskTakeRefusalCopyV1, readTriageEntryComposerAttachmentRefV1, TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1,
    TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, TriageEntryRefV1Schema,
} from '@happier-dev/triage-protocol/v1';
import { internalTaskAddressFromRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { prepareComposerTaskStartV1 } from '../prepareComposerTaskStart';
import { MAX_COMPOSER_ATTACHMENT_LABEL_CODE_POINTS_V1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { InternalTaskReadInputSchema, internalTaskBaseUnavailableV1, type InternalTaskStartAdmissionV1, type InternalTaskStartChoiceV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import { createActionExecuteFailureError, isActionOutcomeUnknownErrorCodeV1, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isSessionInputClearlyRefusedV1 } from '@happier-dev/protocol/sessions/creation/sessionInputRefusalV1';
import { isRpcMachineAdmissionUnavailable, readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { isDeferredApprovalResult, normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import type { BotDraftStartModel } from '@/components/sessions/bots/draft/botTemplateDraftModel';
import { alertActionFailure, formatActionFailureDetails, readableActionFailure, readSafeFailureDetails, showActionFailureDetails } from '@/utils/errors/alertActionFailure';
import { DEMO_UNAVAILABLE } from '@/sync/runtime/demoUnavailable';
import type { AgentSessionStartBlockLine } from '@/components/machines/agents/agentSessionStartBlockLine';
import { resolveAgentCliOverrideEnvKey } from '@happier-dev/agents/cli/runtime';
import { randomUUID } from '@/platform/randomUUID';
import { startManagedMachinePrewarm } from '../modules/managedMachinePrewarm';
import {
    classifyLaunchRetryFailure,
    promptDaemonUnavailableRetry,
    showDaemonUnavailableAlert,
} from '@/utils/errors/daemonUnavailableAlert';
import { captureExceptionIfEnabled } from '@/utils/system/sentry';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { moveSessionApprovalConsentsOnContinue } from '@/sync/ops/actions/moveSessionApprovalConsentsOnContinue';
import { takeOutWaitingMessages } from '@/components/sessions/new/sourceContext/takeOutWaitingMessages';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { readRefusedStartSetting, type RefusedStartSetting } from '@/components/settings/levels/leveledSettingStartWords';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import { presentManagedCreationRun } from '@/components/settings/machines/managed/managedCreationProgressPresentation';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { useNewSessionEmbeddedHost, useNewSessionHostCreationProfile, useNewSessionHostParams, useNewSessionHostSpawnExecutor } from '@/components/sessions/new/navigation/newSessionHost';
import { isHostBoundNewSessionMachine } from '@/components/sessions/new/modules/canCreateNewSession';
import { createNewSessionActionOperationOrigin } from '@/components/sessions/new/navigation/newSessionActionOperationOrigin';
import { getSessionInputFailureLabelKey } from '@/components/sessions/pending/sessionInputFailureLabel';
import { createSubmittedDraftLaunchPublication } from '@/components/sessions/new/modules/newSessionLaunchPublication';
import { resolveNewSessionAfterSend } from '@/components/sessions/new/modules/newSessionAfterSend';
import { newSessionBackgroundLaunches } from '@/components/sessions/new/modules/newSessionBackgroundLaunches';
import type { NewSessionAfterSendMode } from '@/sync/domains/settings/registry/account/accountSessionCreationSettingDefinitions';
import { createPresentedFirstTurnSettlement } from '@/components/sessions/new/modules/presentedFirstTurnSettlement';
import { ConnectedServiceBindingsV2IngressSchema, type ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import {
    clearLaunchingNewSessionFirstTurn,
    confirmNewSessionFirstTurn,
    getFirstTurnRefusalLabelKey,
    hasManualNewSessionFirstTurnArrived,
    buildCreatedNewSessionHref,
    presentCreatedNewSession,
    projectLaunchingNewSessionFirstTurn,
    projectSettledNewSessionFirstTurn,
    settleNewSessionFirstTurnLaunch,
} from '@/components/sessions/new/navigation/presentCreatedNewSession';
import { resendNewSessionFirstTurn } from '@/components/sessions/pending/resendNewSessionFirstTurn';
import { getHomeSessionPictureFailureLabelKey } from '@/components/sessions/pending/sessionInputFailureLabel';
import {
    CreatedNewSessionCompletionError,
    createCreatedNewSessionCompletion,
} from '@/components/sessions/new/navigation/completeCreatedNewSession';
import type { SessionCapabilitySelectionV1 } from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';
import type { SessionSpawnSourceContextV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnSourceContextV1';
import type { NewSessionCheckoutCreationDraft } from '@/sync/domains/state/newSessionCheckoutDraft';
import { resolveNewSessionOperationalBackendTarget } from '@/components/sessions/new/modules/newSessionCapabilityProbeContext';
import {
    buildNewSessionLaunchScopeKey,
    normalizeLaunchScopePart,
} from '@/components/sessions/new/modules/newSessionLaunchScope';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { followUpSpawnedSessionWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/followUpSpawnedSession';
import { resolveServerIdForSessionIdFromLocalCache } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerIdForSessionIdFromLocalCache';
import { runWithHomeCredentialRequestSignal } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';
import {
    buildNewSessionAuthoringDraftFromResolvedInputs,
    buildNewSessionTempDataFromAuthoringDraft,
    buildSessionServerStartSpawnDraftV1FromAuthoringDraft,
    buildSessionSpawnNewInputV2FromAuthoringDraft,
    buildManagedAcquireAgentStartV1FromAuthoringDraft,
    buildHomeCloudSessionSpawnFromAuthoringDraft,
    selectsHomeCloudSession,
} from '@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';
import { buildNewSessionConfigurationDraft } from '@/components/sessions/authoring/draft/sessionConfigurationSeed';
import type { SessionProjectFilesV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';
import { bindManagedAgentStartV1, type ManagedAcquireAgentStartV1 } from '@happier-dev/protocol/machines/managed/agentStartV1';
import { seedAndOpenNewSession } from '@/components/sessions/new/newSessionSeedComposer';
import { buildNewSessionLaunchRouteParams } from '@/components/sessions/new/navigation/newSessionRouteParams';
import type { NewSessionConnectedServicesResult } from '../modules/useNewSessionConnectedServices';
import { readSessionModelSelectionProviderConnectionId } from '@happier-dev/protocol/providers/selection/projection';
import { enableFirstSessionProviderOnNewMachine, firstSessionProviderNeedsMachineGrant } from './enableFirstSessionProviderOnNewMachine';
import type { SessionAuthoringDraft } from '@/components/sessions/authoring/draft/sessionAuthoringDraft';
import { hasElapsedOnceSchedule } from '@/components/workflows/triggers/triggerSchedule';
import {
    adoptNewSessionLaunchAttemptCustody,
    createNewSessionLaunchAttempt,
    isNewSessionLaunchAttemptInScope,
    markNewSessionLaunchAttemptComplete,
    markNewSessionLaunchAttemptCreated,
    markNewSessionLaunchAttemptFailed,
    markNewSessionLaunchAttemptSpawning,
    readNewSessionLaunchAttemptDestination,
    shouldSpawnForNewSessionLaunchAttempt,
    type NewSessionLaunchAttempt,
} from '@/components/sessions/new/modules/newSessionLaunchAttempt';
import { resolveAgentExecutionTargetForBackendTarget } from '@/agents/backendCatalog/resolveAgentExecutionTargetForBackendTarget';
import type { DaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import type { NewSessionPromptStore } from '@/components/sessions/new/hooks/screenModel/newSessionPromptStore';
import {
    buildSessionModelsSeedRequest,
    buildSessionModesSeedRequest,
    publishSessionModelsSeedToMetadata,
} from '@/sync/domains/models/sessionModelsSeed';
import {
    buildManualSessionCreationKey,
    captureManualSessionLaunchLifetime,
    completeManualSessionSpawnNewActionCustody,
    executeManualSessionSpawnNewAction,
    executeSessionSpawnNewAction,
    findManualSessionCreation,
    projectManualSessionSpawnOperationResult,
    resolveSessionSpawnNewActionFailureMessage,
    resolveSessionSpawnNewResultFailureMessage,
    resolveSessionSpawnNewInitialInputFailureMessage,
    type ManualSessionSpawnNewActionCustody,
    type SessionSpawnNewActionExecutor,
    type StrictSessionSpawnNewInput,
    type SessionSpawnNewActionResult,
    type SessionSpawnNewCommittedReceipt,
} from '@/sync/ops/actions/sessionSpawnNewAction';
import { isSessionSpawnGuestReconnectFailure, presentSessionCredentialReconnectFailure,
    presentSessionSpawnNewAgentIsolationFailure, readSessionSpawnFailureTechnicalDetails, readSessionSpawnMultiProviderPoolFailure, readSessionSpawnNewFailure } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import {
    captureNewSessionDraftLaunchCurrentness,
    hasNewSessionComposerEditsSinceSubmission,
    captureNewSessionDraftWorkflowCurrentness,
    clearCapturedNewSessionDraftAfterLaunch,
    preserveCreatedSessionDraftAfterUnacceptedFirstTurn,
    preserveCreatedSessionPictureDrafts,
    preserveCreatedSessionSuccessorDraft,
    preserveRecoveredNewSessionFirstTurnDraft,
    readCapturedNewSessionFirstTurnText,
    readNewSessionDraftLaunchConfigurationUpdatedAtMs,
    releaseNewSessionDraftLaunchAttempt,
} from '@/components/sessions/new/modules/newSessionDraftLifecycle';
import { actionOperationSelectors } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { readRecoverableAttachmentDrafts } from '@/components/sessions/attachments/recoverableAttachmentDrafts';
import { prepareIssueReviewerTriggers, type IssueReviewerControls } from '../starters/issueReviewers';
import type { IssuedUploadedAttachment } from '@/components/sessions/attachments/uploadAttachmentDraftsToSession';
import type { ExactSessionMachineTargetIdentity } from '@/sync/ops/sessionMachineTarget';
import type { NewSessionDraft } from '@/sync/domains/state/persistence';
import { persistCreatedSessionAuthoringOrigin } from '@/components/sessions/new/modules/newSessionAuthoringOrigin';
import { supportsMachineOperationProtocolCapabilityV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { readSessionStartOwnAccountRecoveryV1 } from '@happier-dev/protocol/sessions/creation/sessionStartConnectedServicesV1';
import type { QualifiedConnectedAccountPurposeV1 } from '@happier-dev/protocol/connect/connectedAccountPurposes';
import { readSpawnAttemptCustodyState } from '@/sync/domains/session/spawn/spawnAttemptNonceStore';
import type { ManagedMachineSelectionDraft, ManagedMachineAcquisitionDraft } from '@/sync/domains/state/newSessionManagedMachineDraft';
import { isDeferredManagedMachineAuthorPresetDraft, readManagedMachineSelectionReceipt, readManagedMachineSelectionName, managedMachineCreationIntent } from '@/sync/domains/state/newSessionManagedMachineDraft';
import { addTaskTakeToFirstTurn, readTaskFirstTurnArrival, type TaskTakeFirstTurnReceipt } from '@/sync/ops/sessionDrafts/retainedTaskFirstTurn';
import { flushSessionDraftLocally, getSessionComposerDraftSnapshot, getSessionDraftSnapshot, readSessionDraftLaunchCurrentness, retainSessionDraftHomePictureStart } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import type { NewSessionPreparedInstructions } from '../modules/newSessionLaunchIntent';
import { isManagedMachineGone } from '@/components/settings/machines/managed/managedMachineDeleteReview';
import { managedCreationThrownFailure, matchesManagedCreationRequest, readManagedHomeCreationProgress, runManagedMachineCreation, settleEarlierManagedCreation, usesManagedHomeCreationRow, type ManagedMachineCreationProgress } from '@/components/settings/machines/managed/managedMachineCreation';
import { isPresetControllerForeign, readStartsWithoutAccountKey } from '@/components/settings/machines/managed/cloudMachineDefaultAccess';
import { confirmManagedMachineDeleteReview, presentDeletedManagedMachine } from '@/components/settings/machines/managed/managedMachineDeleteReview';
import { prepareNewSessionSpaceMembership } from '../organization/prepareNewSessionSpaceMembership';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { useManagedMachineOperationRead } from '@/components/settings/machines/managed/useManagedMachineOperationRead';
import { MANAGED_BOUND_SETUP_REPORT_ACTION_IDS_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { currentManagedCreationOperation, isManagedCreationInterrupted, readManagedInstallationPrompt } from '@/components/settings/machines/managed/managedCreationPresentation';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { bindNewManagedMachineCreationScope } from '@/sync/ops/actions/managedCreationScopeBinding';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { awaitActionApprovalResult, createActionApprovalContinuation, type ActionApprovalContinuation } from '@/components/approvals/actionApprovalContinuation';
import { createFrontDoorActionExecute, readActionApprovalRequestCreatedError } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { HomeSessionPictureSubmission } from '@/sync/api/homeSessionInputPictures';
import { sameStrictJsonValue, StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { sessionInstructionsActions } from '@/sync/ops/promptLibrary/sessionInstructions';
import type { SessionInstructionsAuthoringDraft } from '@/sync/domains/state/sessionInstructionsDraft';
import { NewSessionInstructionsPreparationError } from '@/components/sessions/new/modules/newSessionInstructionsPreparation';
import { SessionPromptStackV1Schema, writeSessionContextIntentV1ToMetadata, type SessionPromptStackV1 } from '@happier-dev/protocol/sessions/context/sessionContextV1';
import { buildSessionInstructionsContextIntentV1 } from '@happier-dev/protocol/actions/sessionStateFieldActions';
import { readNewSessionDraftFromRepository, replaceNewSessionDraftPostCreateAction, takeNewSessionDraftPostCreateAction, writeNewSessionInstructionsToRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { readNewSessionFolderLeadFollowUp } from '../newSessionFolderLeadFollowUp';
import { machinePageHref } from '@/components/settings/machines/collection/machineCollectionModel';
export type CreatedSessionFollowUpContext = Readonly<{
    sessionId: string;
    sessionTarget: ExactSessionMachineTargetIdentity;
    /** Accepted creation follow-up borrows Account custody beyond route presentation. */
    signal?: AbortSignal;
    effectiveSpawnServerId: string | null;
    launchAttempt: NewSessionLaunchAttempt;
    /** Local ID already bound by a seeded Action for the callback's first message. */
    firstMessageLocalId?: string;
    /** Already resolved by this Start before its mode was seeded. */
    planFirstText?: string;
    taskTakeReceipt?: TaskTakeFirstTurnReceipt;
    /**
     * Runner creation has already uploaded and digest-verified its immutable
     * staged bytes. The incumbent post-create owner consumes this projection
     * instead of opening the mutable attachment drafts a second time.
     */
    preuploadedAttachments?: readonly IssuedUploadedAttachment[];
    onFirstTurnAccepted?: () => void;
}>;

export type NewSessionAfterCreatedSettlement = (
    | Readonly<{ status: 'accepted'; sessionId: string | null }>
    /** `personTold`: a window has said why already, so whoever asked for the Session adds none. */
    | Readonly<{ status: 'rejected'; sessionId?: string; errorCode?: string; failure?: ActionExecuteFailure; personTold?: true; transferredPictureDrafts?: true; transferredFirstMessageDrafts?: true }>
) & Readonly<{
    /** A replay settles its original launch capture and only these original picture drafts. */
    settledReplayPictureDraftIds?: readonly string[];
}>;

export type TemporaryComputerCreatorSettlement = Readonly<{
    attachmentMessageLocalId: string;
    firstTurnLocalId: string;
    /** Presents the already-materialized ordinary Session before transfer work. */
    present: (sessionId: string) => Promise<void>;
    /** Completes digest-gated prompt admission and captured-draft settlement. */
    complete: (sessionId: string, uploaded: readonly IssuedUploadedAttachment[]) => Promise<void>;
    /** Called when the activation is definitively abandoned or closed. */
    reject: () => void;
}>;

export type HandleCreateSessionOptions = Readonly<{
    taskBase?: Extract<InternalTaskStartChoiceV1, { kind: 'default' }>;
    useOwnAccountForPurpose?: QualifiedConnectedAccountPurposeV1;
    /** Create the reviewed Machine and keep this composer draft without starting a Session. */
    managedMachineOnly?: boolean;
    /** What follows this Send, overriding the "After sending" setting. */
    afterSend?: NewSessionAfterSendMode;
    managedMachineSetupRecovery?: 'retry' | 'skip' | 'delete';
    initialMessage?: 'send' | 'skip';
    /** First-turn text before the composer adds file notes or review context. */
    firstTurnComposerInput?: Readonly<{ text: string; prepareText: (text: string) => string }>;
    botTemplateLeaveNeedsOpen?: true;
    botTemplatePreparedFirstInput?: true;
    inputTextOverride?: string;
    initialInputStructuredInput?: RawIngressStructuredInputV1;
    /** Attachments submitted in a first message that follows Session creation. Only used for reviewer admission. */
    deferredIssueReviewerAttachments?: RawIngressStructuredInputV1['composerAttachments'];
    initialInputReviewComments?: SessionSpawnNewInitialInputV1['reviewComments'];
    homePictureDrafts?: HomeSessionPictureSubmission['drafts'];
    /** Every picture this draft still holds, for the replay of a Start whose picture the text no longer shows. */
    heldHomePictureDrafts?: HomeSessionPictureSubmission['drafts'];
    submittedComposerCurrentness?: import('@/sync/ops/sessionDrafts/sessionDraftRepository').SessionDraftCurrentness;
    deferredTemplateFirstMessage?: Pick<Parameters<typeof preserveCreatedSessionDraftAfterUnacceptedFirstTurn>[0],
        'mentions' | 'attachments' | 'reviewComments'> & Readonly<{ text: string; drafts: readonly AttachmentDraft[] }>;
    /** A first-line TITLE directive the caller read before wrapping or deferring the first turn. */
    initialTitle?: string;
    afterCreated?: (context: CreatedSessionFollowUpContext) => void | Promise<void>;
    /**
     * Optional projection of this call's incumbent post-create follow-up terminal result.
     * It never changes create, retry, navigation, or persistence behavior.
     */
    onAfterCreatedSettled?: (settlement: NewSessionAfterCreatedSettlement) => void;
    /**
     * A mounted composer document owns the visible draft and clears its accepted
     * snapshot itself; launch settlement must not switch off that document's
     * persistence, so edits made after Send stay persistable. Settlement still
     * retires the sent draft once its Session exists.
     */
    deferAcceptedDraftClearToDocument?: boolean;
    /**
     * D2: relaunch under the newly-selected connected-service account WITHOUT resume continuity, after
     * the "switch unavailable" dialog offered "start fresh". Drops the vendor resume reference so the
     * new account begins a clean conversation instead of fail-closing again on an unreachable resume.
     */
    startFreshUnderNewAccount?: boolean;
    temporaryComputerSubmission?: Readonly<{
        composer: ComposerSnapshotV1;
        startModeId?: string;
        /**
         * Review comments frozen at Send. The mounted composer owner is the only
         * place they can still be read, and a Temporary-computer launch settles
         * after that owner may have unmounted, so the exact included set travels
         * with the prepared submission instead of being reread later.
         */
        reviewComments: Readonly<{
            workspace: WorkspaceScopeBase;
            comments: readonly ReviewCommentDraft[];
        }> | null;
        attachmentDrafts: readonly AttachmentDraft[];
        attachmentDestination: Readonly<{
            uploadLocation: 'workspace' | 'os_temp';
            workspaceRelativeDir: string;
            vcsIgnoreStrategy: 'git_info_exclude' | 'gitignore' | 'none';
            vcsIgnoreWritesEnabled: boolean;
        }>;
        maxFileBytes: number;
    }>;
}>;

type LaunchErrorScopeParams = Readonly<{
    draftId?: string | null;
    draftScope?: ServerAccountScope | null;
    botDraftConfigurationKey?: string;
    selectedMachineId: string | null;
    selectedPath: string;
    checkoutCreationDraft?: NewSessionCheckoutCreationDraft | null;
    targetServerId?: string | null;
    allowedTargetServerIds?: ReadonlyArray<string>;
    agentType: string;
    backendTarget?: PersistedBackendTargetRefV2;
    spawnBackendTarget?: BackendTargetRefV2Input;
    selectedProfileId: string | null;
    authoringDraft?: SessionAuthoringDraft | null;
    modelMode: ModelMode;
}>;

type AgentLaunchRefusal = Readonly<{
    code: MachineAgentStartRefusalCode;
    agentId: string;
    failureCause?: SessionSpawnLaunchErrorV1['failureCause'];
    installFailureCode?: string;
}>;

type ProfileLaunchFailure = Readonly<{
    profileId: string;
    message: string;
    missingProgram?: Readonly<{
        envKey: string;
        details: NonNullable<AgentSessionStartBlockLine['action']>;
    }>;
}>;

type NewSessionActionFailureLine = AgentSessionStartBlockLine & Readonly<{ refusalSource: 'pool' | 'start' | 'worktreeName' | 'model' | 'task' | 'taskBase' }>;

type NewSessionLaunchFailure = Readonly<{ scopeKey: string }> & (
    | Readonly<{ kind: 'preparation'; cause: 'target_changed' }>
    | Readonly<{ kind: 'connectedAccount'; purpose: QualifiedConnectedAccountPurposeV1; intent: string }>
    | Readonly<{ kind: 'provider'; error: ProviderErrorV1 }>
    | Readonly<{ kind: 'agent'; refusal: AgentLaunchRefusal }>
    | Readonly<{ kind: 'botStart'; failure: Parameters<typeof alertActionFailure>[0]; retryable: boolean; intent: string; setting: RefusedStartSetting | null }>
    | Readonly<{ kind: 'start'; failure: Parameters<typeof alertActionFailure>[0]; retryable: boolean; setting: RefusedStartSetting | null;
        poolRecovery?: Pick<AgentSessionStartBlockLine, 'action' | 'secondaryAction'> }>
    | (ProfileLaunchFailure & Readonly<{ kind: 'profile'; profile: AIBackendProfile | null }>)
);

/**
 * Only an ordinary Machine launch may outlive its screen. A Temporary computer keeps its visible, stoppable
 * acquisition on the draft that started it, and an embed's host-owned creation ends with its host.
 */
/** Names what failed. A start nobody could confirm keeps the title for that. */
/** The existing Take action links the Task chip for a text-only Home start. */
function projectHomeTaskFirstTurnInput(
    input: RawIngressStructuredInputV1 | undefined,
    takeEntry: unknown,
    accountId: string,
): RawIngressStructuredInputV1 | undefined {
    if (!input || input.composerAttachments?.length !== 1) return input;
    const { composerAttachments: [attachment], v: _version, ...remainingInput } = input;
    if (!attachment || Object.values(remainingInput).some(value => value !== undefined)) return input;
    const takeRef = TriageEntryRefV1Schema.safeParse(takeEntry);
    if (!takeRef.success) return input;
    const chipRef = readTriageEntryComposerAttachmentRefV1(attachment, accountId);
    if (!chipRef) return input;
    const task = internalTaskAddressFromRefV1(takeRef.data, accountId);
    const chipTask = internalTaskAddressFromRefV1(chipRef, accountId);
    return task && sameStrictJsonValue(task, chipTask) ? undefined : input;
}

function startFailureTitle(code: string): Readonly<{ title?: string }> {
    return isActionOutcomeUnknownErrorCodeV1(code) ? {} : { title: t('session.startFailure.title') };
}

function resolvePostCreateFollowUpMessage(error: unknown, triageCode?: string): string {
    const fallback = t('inbox.actionOperations.followUpNeedsAttention');
    if (triageCode === undefined) {
        return resolveActionExecutionErrorMessage(error, fallback, { closedCodesOnly: true, outcomeUnknownMessage: fallback });
    }
    const task = readTaskTakeRefusalCopyV1(triageCode);
    if (task !== undefined) return readPostCreateReasonTranslation(task.labelKey, task.label);
    const reason = describeTriageSourceFailureV1({ code: triageCode }, '', readPostCreateReasonTranslation)
        || resolveActionExecutionErrorMessage(error, '', { closedCodesOnly: true, outcomeUnknownMessage: '' });
    return reason ? `${fallback}\n${reason}` : fallback;
}

function readPostCreateReasonTranslation(key: string, fallback = ''): string {
    const translation = getTranslationValue(key);
    return typeof translation === 'string' ? translation : fallback;
}

/** A refusal carries only its code as message: the person reads the code owner's words. */
function describePostSpawnFollowUpError(error: unknown): string {
    const label = getSessionInputFailureLabelKey(error);
    if (label) return t(label);
    if (!(error instanceof Error)) return t('common.error');
    return 'errorCode' in error && error.message === error.errorCode
        ? resolvePostCreateFollowUpMessage(error) : error.message;
}

function isNewSessionLaunchBackgroundable(
    params: Readonly<{
        authoringOrigin?: unknown;
        managedMachineSelection?: unknown;
        authoringDraft?: SessionAuthoringDraft | null;
    }>,
    embeddedHost: ReturnType<typeof useNewSessionEmbeddedHost>,
    hostSpawnExecutor: unknown,
): boolean {
    return !hostSpawnExecutor
        && !params.authoringOrigin
        && !params.managedMachineSelection
        && params.authoringDraft?.automation?.enabled !== true
        && params.authoringDraft?.executionTarget?.kind !== 'temporary_computer'
        && (embeddedHost?.kind === 'docked' || embeddedHost?.createdSessionPresentation !== 'inPlace');
}

function resolveStaticAgentId(params: Readonly<{
    agentType: string;
    staticAgentId?: AgentId | null;
}>): AgentId | null {
    if (isBundledAgentId(params.staticAgentId)) {
        return params.staticAgentId;
    }
    return isBundledAgentId(params.agentType) ? params.agentType : null;
}

async function prepareHomeSessionInitialTriggers(
    initialTriggers: NonNullable<SessionAuthoringDraft['initialTriggers']>,
    preparedFinalSessionId: string,
    scope: ServerAccountScope,
    signal: AbortSignal,
) {
    const { createUiWorkflowAction } = await import('@/sync/ops/actions/workflowActionDeps');
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    try {
        const definitions = await createUiWorkflowAction({ account }).prepareSessionInitialTriggers({
            preparedFinalSessionId, initialTriggers,
        }, signal);
        account.assertCurrent();
        return { preparedFinalSessionId, definitions };
    } finally {
        account.dispose();
    }
}

function readLaunchIntent(params: Readonly<{
    launchIntentSignature: string;
    readLaunchIntentSignature?: (preparedInstructions?: NewSessionPreparedInstructions) => string;
}>, preparedInstructions?: NewSessionPreparedInstructions): string {
    return params.readLaunchIntentSignature?.(preparedInstructions) ?? params.launchIntentSignature;
}

function resolveNewSessionLaunchTargetServerId(params: Readonly<{
    targetServerId?: string | null;
    allowedTargetServerIds?: ReadonlyArray<string>;
}>): string | null {
    if (params.targetServerId === null) return null;
    const requestedServerId = typeof params.targetServerId === 'string' ? params.targetServerId.trim() : '';
    const snapshot = getActiveServerSnapshot();
    const allowedServerIds = Array.isArray(params.allowedTargetServerIds)
        ? params.allowedTargetServerIds
        : [snapshot.serverId];
    const targetResolution = resolveNewSessionServerTarget({
        requestedServerId,
        activeServerId: snapshot.serverId,
        allowedServerIds,
    });
    return targetResolution.targetServerId;
}

async function archiveEmptySessionAfterTaskRefusal(
    scope: ServerAccountScope,
    sessionId: string,
    signal: AbortSignal,
): Promise<void> {
    if (signal.aborted) return;
    let code: string | undefined;
    try {
        const result = await executeSessionLifecycleAction('session.archive', sessionId, {
            serverId: scope.serverId, expectedAccountId: scope.accountId, signal,
        });
        if (result.success) return;
        code = result.code;
    } catch (error) {
        code = normalizeActionExecutorThrownError(error).errorCode;
    }
    publishPresentationNotice({
        key: `task-start-archive:${scope.serverId}:${sessionId}`,
        severity: 'warning',
        message: t('sessionInfo.failedToArchiveSession'),
        code,
    });
}

function buildLaunchErrorScopeKey(
    params: LaunchErrorScopeParams,
    resolvedTargetServerId?: string,
    kind: NewSessionLaunchFailure['kind'] = 'provider',
): string {
    const modelRef = params.authoringDraft?.modelSelection?.ref ?? null;
    const checkout = params.checkoutCreationDraft === undefined
        ? params.authoringDraft?.checkoutCreationDraft : params.checkoutCreationDraft;
    const backendTarget = params.backendTarget
        ?? params.spawnBackendTarget
        ?? { kind: 'backend' as const, backendId: params.agentType };
    return JSON.stringify([
        normalizeLaunchScopePart(params.selectedMachineId),
        resolvedTargetServerId ?? resolveNewSessionLaunchTargetServerId(params) ?? 'no-target',
        params.agentType,
        resolveBackendTargetKeyV2(backendTarget),
        normalizeLaunchScopePart(params.selectedProfileId),
        ...(kind === 'preparation' || kind === 'agent' || kind === 'start' || kind === 'connectedAccount' || kind === 'botStart' ? [params.draftScope?.serverId, params.draftScope?.accountId, params.draftId] : []),
        ...(kind === 'botStart' ? [params.botDraftConfigurationKey] : []),
        // A start refusal belongs to this folder and checkout choice. A generated name can also carry a chosen branch.
        ...(kind === 'start' ? [params.selectedPath, checkout?.baseRef, checkout?.branchMode,
            checkout?.automatic ? null : checkout?.displayName] : []),
        // Nor does one refused for the model, or for having none, about the one chosen since.
        ...(kind === 'start' && modelRef ? [sessionModelSelectionKey(sessionModelPickerValueFromRef(modelRef))] : []),
        ...(kind === 'provider' ? [modelRef
            ? sessionModelSelectionKey(sessionModelPickerValueFromRef(modelRef)) : params.modelMode] : []),
    ]);
}

function readCurrentLaunchFailure(failure: NewSessionLaunchFailure | null,
    params: LaunchErrorScopeParams & Parameters<typeof readLaunchIntent>[0] & Readonly<{ profileMap: ReadonlyMap<string, AIBackendProfile> }>): NewSessionLaunchFailure | null {
    if (!failure || failure.scopeKey !== buildLaunchErrorScopeKey(params, undefined, failure.kind)) return null;
    if (failure.kind === 'botStart' && failure.intent !== readLaunchIntent(params)) return null;
    if (failure.kind !== 'profile') return failure;
    const profile = params.selectedProfileId
        ? params.profileMap.get(params.selectedProfileId) ?? getBuiltInProfile(params.selectedProfileId) ?? null : null;
    return failure.profile === profile || isLaunchProfileReviewCurrent(failure.profile, profile) ? failure : null;
}

/** A start profile, Role or Crew fills in what the composer leaves out when the Start is admitted. */
function startInheritsDefaults(start: Readonly<{
    selectedProfileId: string | null; authoringDraft?: SessionAuthoringDraft | null;
}>): boolean {
    const choice = start.authoringDraft?.authoredAgentChoice?.kind;
    return Boolean(start.selectedProfileId) || choice === 'role' || choice === 'crew';
}

function startDefaultsSupplyAgent(start: Parameters<typeof startInheritsDefaults>[0] & Readonly<{
    startDefaultsLeaveOpen?: Readonly<{ agent: boolean }>;
}>): boolean {
    return startInheritsDefaults(start) && !start.startDefaultsLeaveOpen?.agent;
}

export function useCreateNewSession(params: Readonly<{
    router: { push: (options: any) => void; replace: (path: any, options?: any) => void };

    selectedMachineId: string | null;
    botDraftConfigurationKey?: string;
    recordAssociation?: SessionRecordRefV1;
    reviewHandover?: StrictSessionSpawnNewInput['reviewHandover'];
    executeBotTemplateStart?: (leaveRequiredNeedsOpen?: true, personWillSendFirstInput?: true,
        preparedFirstInput?: SessionSpawnNewInitialInputV1) => SessionSpawnNewActionExecutor;
    /** The authored folder; with `directoryKind: 'managed'` it is only remembered, never launched in. */
    selectedPath: string;
    /** `managed`: no folder; the target machine keeps a private one for the session. */
    directoryKind?: SessionDirectoryIntentV1['kind'];
    inheritsPresetDirectory?: boolean;
    permissionModeExplicit?: boolean;
    modelSelectionForPersistence?: SessionAuthoringDraft['modelSelection'];
    /** The mode and options on screen came with the Preset or Crew row; the start owner supplies them. */
    engineOptionsInherited?: boolean;
    /** What the start profile, Role or Crew doesn't choose: the last used one on screen starts instead. */
    startDefaultsLeaveOpen?: Readonly<{ agent: boolean; model: boolean }>;
    transcriptStorageExplicit?: boolean;
    getRequestedPath?: () => string;
    selectedMachine: any;
    managedMachineSelection?: ManagedMachineSelectionDraft | null;
    prepareManagedMachinePresetForFirstStart?: PrepareManagedMachinePresetForFirstStart;
    managedMachineAcquisition?: ManagedMachineAcquisitionDraft | null;
    managedMachinePrewarm?: Readonly<{ draft: ManagedMachineSelectionDraft; accountId: string }> | null;
    onManagedMachineAcquisitionChange?: (value: ManagedMachineAcquisitionDraft | null) => void;
    /** Session continuation waits for the enrolled Agent; Machine-only creation just adopts the target. */
    /** `asleep`: its Agents can't be read before the start wakes it, so only the selection is waited for. */
    onManagedMachineEnrolled?: (machineId: string, signal: AbortSignal, options?: Readonly<{ waitForAgent?: boolean; asleep?: boolean; joinedEarlier?: boolean }>) => Promise<'away' | void>;
    onManagedMachineDeleteRequested?: () => void;

    setIsCreating: (v: boolean) => void;
    setIsResumeSupportChecking: (v: boolean) => void;

    /** `null` starts in the folder itself; `undefined` leaves it to the Preset or Crew this start names. */
    checkoutCreationDraft?: NewSessionCheckoutCreationDraft | null;
    selectedProfileId: string | null;
    selectedProfileInheritsProjectDefault?: boolean;
    profileMap: Map<string, AIBackendProfile>;


    /** Runtime/catalog identity. This can be a projected external Agent id. */
    agentType: string;
    /** Explicit bundled behavior backing; absent for unbacked external Agents. */
    staticAgentId?: AgentId | null;
    /**
     * The OPERATIONAL Agent identity of the current selection — the Agent that
     * owns the backend at runtime, bundled or installed. It is the same identity
     * the composer renders this Agent's declared options under, so the spawn
     * envelope is built from the declaration the user actually saw.
     */
    runtimeCarrierAgentId?: string | null;
    /** Exact scoped Settings values for the selected operational Agent. */
    pluginSettings?: AgentPluginSettingsSnapshot | null;
    /** Readiness of that exact scoped Settings record; defaults are not launch-safe. */
    pluginSettingsReadiness?: AgentPluginSettingsReadiness | null;
    backendTarget?: PersistedBackendTargetRefV2;
    configuredTargetBlocksStart?: boolean;
    configuredAgentTitle?: string;
    spawnBackendTarget?: BackendTargetRefV2Input;
    transcriptStorage?: 'persisted' | 'direct';
    executionRunsEnabled?: boolean;
    permissionMode: PermissionMode;
    modelMode: ModelMode;
    /**
     * Optional: seed ACP "agent mode" (e.g. OpenCode plan/build) at session start.
     * Applied before the first message is sent.
     */
    acpSessionModeId?: string | null;
    sessionModeDescriptor?: AgentSessionModeDescriptor | null;
    preflightAgentCommands?: readonly Readonly<{ command: string }>[];
    sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1 | null;
    preflightModels?: PreflightModelList | null;
    preflightModelsTargetKey?: string | null;
    preflightSessionModes?: PreflightSessionModeList | null;
    presentConnectedAccountPoolFailure?: NewSessionConnectedServicesResult['presentConnectedAccountPoolFailure'];
    /** Services whose account the person picked; `agentNewSessionOptions` also carries their defaults. */
    authoredConnectedServices?: ConnectedServiceBindingsV2 | null;
    poolLaunchSelection?: Readonly<{
        hasExplicitBindings: boolean;
        suppliesLaunchRoute: boolean;
        // With a configured Agent, send the matching Pool or explicitly skip its unrelated Account default.
        configuredAgentPoolId?: string | null;
        defaultPoolId?: string | null;
        clear(): void;
        manage?(poolId?: string | null): void;
    }>;

    promptStore: NewSessionPromptStore;
    /** Leaf-local title edits are captured at Send, before any asynchronous placement. */
    getSessionName?: () => string;
    getInstructionsDraft?: () => SessionInstructionsAuthoringDraft | null;
    getInstructionsPromptStack?: () => SessionPromptStackV1 | undefined;
    /** Flushes the mounted input into its canonical draft before an asynchronous handoff. */
    flushComposerInput?: () => void;
    issueReviewers?: IssueReviewerControls;
    /** Commits the submitted selections before capturing revision-safe launch custody. */
    flushAuthoringDraft?: () => void;
    setSessionPrompt?: (prompt: string) => void;
    resumeSessionId: string;
    agentNewSessionOptions?: Record<string, unknown> | null;
    onHomeCloudAccountRequired?: () => void;
    /** `isHeldDraft` says whether the draft shown is still the one this Start submitted. */
    onHomeCloudConsentRequired?: (scope: ServerAccountScope, reason: string, isHeldDraft: () => boolean) => boolean;
    authoringDraft?: SessionAuthoringDraft | null;
    /** Where the shown values came from. The values themselves are sent unchanged. */
    sessionStartComposerSources?: ActionExecutorContext['sessionStartComposerSources'];
    /** Canonical creation context already read by the mounted authoring owner. */
    managedDefaultsContext?: NonNullable<ActionExecutorContext['sessionCreationDefaults']>['context'];
    mountedAgentAccountSettings?: import('@/agents/registry/agentScopedPluginSettingsDeclarations').MountedAgentAccountSettingsSource;
    managedDefaultsUnavailable?: NonNullable<ActionExecutorContext['sessionCreationDefaults']>['unavailableDefaults'];
    /** Original authored choices, before automatic placement and Agent defaults. */
    managedDefaultsAuthoredChoices?: NonNullable<ActionExecutorContext['sessionCreationDefaults']>['authoredChoices'];
    /** Public source names already read by the mounted recipient catalog. Never executable input. */
    teamCredentialPresentation?: ActionExecutorContext['teamCredentialPresentation'];
    /** The shared connection of the chosen Team model, for a refusal that has to name it. */
    sharedModelConnection?: import('@/providers/connection/unreadableKey').SharedConnectionName | null;
    spaceMembership?: import('@happier-dev/protocol/actions').SessionSpaceMembershipTargetV1 | null;
    /** Fresh admission of inherited Connected Account purpose defaults; explicit choices bypass in their owner. */
    requireConnectedAccountDefaultsReady?: () => void;
    teamCredentialModelReady?: boolean;
    capabilitySelection?: SessionCapabilitySelectionV1 | null;
    windowsRemoteSessionLaunchModeOverride?: WindowsRemoteSessionLaunchMode | null;

    machineEnvPresence: UseMachineEnvPresenceResult;
    secretBindingsByProfileId: Record<string, Record<string, string>>;
    selectedSecretIdByProfileIdByEnvVarName: SecretChoiceByProfileIdByEnvVarName;
    resolveSavedSecretReference: (ref: string) => SavedSecretReferenceResolution;
    sessionOnlySecretValueByProfileIdByEnvVarName: SecretChoiceByProfileIdByEnvVarName;

    selectedMachineCapabilities: any;
    targetServerId?: string | null;
    allowedTargetServerIds?: ReadonlyArray<string>;
    /**
     * Authoritative-only projection inputs for spawn-target qualification. The
     * New Session screen model passes null unless the selected machine's
     * projection phase is `ready`, so a generation that is loading, errored,
     * retired, or not yet fetched can never qualify a non-bundled target here
     * and the spawn fails closed instead of launching a stale qualified Agent.
     * Callers that hand the machine's retained inputs straight through re-open
     * that bypass.
     */
    daemonMergedProjectionInputs?: Pick<
        DaemonMergedProjectionInputs,
        'mergedBackendProjectionById' | 'mergedProviderProjectionById'
    > | null;
    draftScope?: ServerAccountScope | null;
    authoringOrigin?: NewSessionDraft['authoringOrigin'];
    /** Qualified target Account captured by the creator, including cross-Home launches. */
    targetAccountScope?: ServerAccountScope | null;
    /** Qualified target authority for Temporary-computer activation and Session presentation. */
    temporaryComputerTargetScope?: ServerAccountScope | null;
    /** Commits the exact draft into the target Account before activation custody can begin. */
    prepareTemporaryComputerLaunchDraft?: (input: Readonly<{
        sourceScope: ServerAccountScope;
        targetScope: ServerAccountScope;
        draftId: string;
    }>) => Promise<void>;
    draftId?: string;
    disableDraftPersistence?: () => void;
    onLaunchAttemptChange?: (attempt: NewSessionLaunchAttempt | null) => void;
    /** Opens a fresh draft in this surface; the launch handed to the background keeps running. */
    onStartAnother?: () => void;
    launchIntentSignature: string;
    /** The same authored identity, read from live composer input at Send. */
    readLaunchIntentSignature?: (preparedInstructions?: NewSessionPreparedInstructions) => string;
    launchUserAttemptId?: string | null;
    onLaunchUserAttemptIdChange?: (userAttemptId: string | null) => void;
    /** Retains the original creation completion while the exact approval is pending. */
    onLaunchApprovalPending?: (approval: ActionApprovalContinuation) => void;
    /**
     * Continuation recipe when this draft was seeded from another Session. It is
     * required semantics: the target daemon resolves the source transcript
     * before creating the child, and the authoring draft/chip survives failure.
     * The UI never retries without it.
     */
    sourceContext?: SessionSpawnSourceContextV1 | null;
    /** Canonical Temporary-computer activation owner. Automation never reaches this callback. */
    temporaryComputerLaunch?: (
        submission: NonNullable<HandleCreateSessionOptions['temporaryComputerSubmission']>,
        settlement: TemporaryComputerCreatorSettlement,
    ) => Promise<void>;
}>): Readonly<{
    handleCreateSession: (opts?: HandleCreateSessionOptions) => Promise<void>;
    /** What Send does once a backgroundable launch starts; undefined when this launch cannot outlive its screen. */
    newSessionAfterSendMode: NewSessionAfterSendMode | undefined;
    /** Lets the in-flight launch outlive this screen (Send and start another). */
    handOffLaunchToBackground: () => void;
    launchPreparationFailure: 'target_changed' | null;
    providerLaunchError: ProviderErrorV1 | null;
    agentLaunchRefusal: AgentLaunchRefusal | null;
    botStartRefusal: BotDraftStartModel['refusal'];
    /** Why the last start from this composer failed, for the line above it. */
    startFailureLine: NewSessionActionFailureLine | null;
    profileLaunchFailure: ProfileLaunchFailure | null;
    /** The fixed setting the last start was refused for. The list of this start's options shows it, with the same retry. */
    refusedStartSetting: Readonly<{ setting: RefusedStartSetting; retry: () => Promise<void> }> | null;
    retryProviderLaunch: () => Promise<void>;
    useOwnAccountForThisStart: (() => void) | undefined;
    managedMachineCreationProgress: ManagedMachineCreationProgress;
    preparingManagedPreset: boolean;
    /** The draft's retained resource row while no operation reports for it: its stages and "Setup interrupted" (58d U5). */
    retainedManagedMachine: Readonly<{ machine: ManagedMachineV1; serverId: string }> | null;
    /** Retry of a failed creation is an ordinary Send: what an earlier try left decides what it still does. */
    retryManagedMachineCreation: 'send';
    retryManagedMachineSetup: () => void;
    continueWithoutManagedMachineSetup: () => void;
    /**
     * Applies a replacement machine selection. After a failed or interrupted creation that allocated a machine, it first
     * releases that machine through the same reviewed Delete Cancel uses, and applies once the Delete is requested; a
     * declined review keeps the failed draft (owner ruling 2026-12-05: changing the machine leaves no orphan).
     */
    releaseFailedCreationThen: (apply: () => void) => Promise<void>;
    /**
     * Running, failed or interrupted: stops the work where it runs, asks whether the computer it made stays, and only
     * then lets the draft go. A Session it already started is opened instead.
     */
    cancelManagedMachineCreation: () => void;
}> {
    const openExecutionRunDraft = useOpenExecutionRunLauncherDraft();
    // Final Session creation with initial grants is an action admission and intentionally fails closed while unresolved.
    const collaborationAvailability = useSessionCollaborationAvailability(params.targetServerId ?? '');
    // The embedding host's creation executor (the embed's new chat), read at Send through the ref.
    const hostSpawnExecutor = useNewSessionHostSpawnExecutor();
    const embeddedHost = useNewSessionEmbeddedHost();
    const draftAfterSend = useNewSessionHostParams().draftAfterSend === 'open' ? 'open' : undefined;
    const presentsInPlaceRef = React.useRef(false);
    presentsInPlaceRef.current = embeddedHost?.createdSessionPresentation === 'inPlace';
    const hostSpawnExecutorRef = React.useRef(hostSpawnExecutor);
    hostSpawnExecutorRef.current = hostSpawnExecutor;
    const hostCreationProfile = useNewSessionHostCreationProfile();
    const hostCreationProfileRef = React.useRef(hostCreationProfile);
    hostCreationProfileRef.current = hostCreationProfile;
    const collaborationAvailabilityRef = React.useRef(collaborationAvailability);
    collaborationAvailabilityRef.current = collaborationAvailability;
    const mountedRef = useMountedRef();
    const expectedSettingsScope = useAccountSettingsScope();
    const applyAuthoringMemory = useApplyAuthoringMemoryDelta();
    const [launchFailure, setLaunchFailure] = React.useState<NewSessionLaunchFailure | null>(null);
    const latestParamsRef = React.useRef(params);
    const lastCreateOptionsRef = React.useRef<HandleCreateSessionOptions | undefined>(undefined);
    const launchAttemptRef = React.useRef<NewSessionLaunchAttempt | null>(null);
    const launchIntentSignature = params.launchIntentSignature;
    const launchIntentSignatureRef = React.useRef(launchIntentSignature);
    const invalidatedLaunchUserAttemptIdRef = React.useRef<string | null>(null);
    if (launchIntentSignatureRef.current !== launchIntentSignature) {
        launchIntentSignatureRef.current = launchIntentSignature;
        launchAttemptRef.current = null;
        invalidatedLaunchUserAttemptIdRef.current = typeof params.launchUserAttemptId === 'string'
            ? params.launchUserAttemptId.trim() || null
            : null;
    }
    const normalizedLaunchUserAttemptId = typeof params.launchUserAttemptId === 'string'
        ? params.launchUserAttemptId.trim() || null
        : null;
    if (
        invalidatedLaunchUserAttemptIdRef.current !== null
        && normalizedLaunchUserAttemptId !== invalidatedLaunchUserAttemptIdRef.current
    ) {
        invalidatedLaunchUserAttemptIdRef.current = null;
    }
    const launchUserAttemptIdForCurrentIntent = normalizedLaunchUserAttemptId === invalidatedLaunchUserAttemptIdRef.current
        ? null
        : normalizedLaunchUserAttemptId;
    const launchUserAttemptIdForCurrentIntentRef = React.useRef(launchUserAttemptIdForCurrentIntent);
    launchUserAttemptIdForCurrentIntentRef.current = launchUserAttemptIdForCurrentIntent;
    const createInFlightRef = React.useRef(false);
    const launchAbortRef = React.useRef<AbortController | null>(null);
    const launchAbortIntentRef = React.useRef<{ signature: string } | null>(null);
    /** The person's Cancel of the creation in flight. */
    const managedCancelRef = React.useRef<AbortController | null>(null);
    /** A Cancel found the Session already started: the ordinary Send opens it. */
    const opensStartedSessionRef = React.useRef(false);
    // An ordinary launch that may outlive its screen is in flight, and whether it was handed off. Without a
    // hand-off, leaving the screen retires the launch; with one, it runs on and only stops presenting here.
    const backgroundableLaunchInFlightRef = React.useRef(false);
    const launchOutlivesSurfaceRef = React.useRef(false);
    const handOffLaunchToBackground = React.useCallback(() => {
        if (!backgroundableLaunchInFlightRef.current || launchOutlivesSurfaceRef.current) return;
        launchOutlivesSurfaceRef.current = true;
        newSessionBackgroundLaunches.begin();
        const destination = readNewSessionLaunchAttemptDestination(launchAttemptRef.current);
        if (destination) newSessionBackgroundLaunches.presented(destination.href);
    }, []);
    const managedAcquisitionRef = React.useRef(params.managedMachineAcquisition ?? null);
    /** The replacement selection waiting on its release (`releaseFailedCreationThen`). */
    const replacementAfterDeleteRef = React.useRef<(() => void) | null>(null);
    const managedProgressRef = React.useRef<ManagedMachineCreationProgress>({ kind: 'idle' });
    /** The Start sent with an acquisition, in memory only. Asking for it again needs the exact same one. */
    const sentAgentStartRef = React.useRef<Readonly<{ requestId: string; signature: string; agentStart: ManagedAcquireAgentStartV1;
        sentRequest: UiActionSentRequest }> | null>(null);
    const sentStartRetirementRef = React.useRef<Readonly<{ dispose(): void }> | null>(null);
    /** The kept Start ends with the sign-in that sent it. */
    const keepSentAgentStart = React.useCallback((sent: NonNullable<typeof sentAgentStartRef.current> | null, signIn?: ServerAccountScopeLifetime) => {
        sentStartRetirementRef.current?.dispose();
        sentAgentStartRef.current = sent;
        sentStartRetirementRef.current = signIn?.onRetire(() => { sentAgentStartRef.current = null; }) ?? null;
    }, []);
    const sentStartScope = params.targetAccountScope ?? params.draftScope;
    React.useEffect(() => () => keepSentAgentStart(null), [keepSentAgentStart, sentStartScope?.serverId, sentStartScope?.accountId]);
    const managedAcquisitionPropRef = React.useRef(params.managedMachineAcquisition);
    if (managedAcquisitionPropRef.current !== params.managedMachineAcquisition) {
        managedAcquisitionPropRef.current = params.managedMachineAcquisition;
        managedAcquisitionRef.current = params.managedMachineAcquisition ?? null;
    }
    const [preparingManagedPreset, setPreparingManagedPreset] = React.useState(false);
    const [managedProgress, setManagedProgress] = React.useState<Readonly<{ signature: string; value: ManagedMachineCreationProgress }>>({
        signature: launchIntentSignature, value: { kind: 'idle' },
    });
    const sessionOperationAddress = managedProgress.signature === launchIntentSignature && managedProgress.value.kind === 'session_starting'
        ? managedProgress.value.operationAddress : undefined;
    const managedOperationId = sessionOperationAddress?.operationId ?? params.managedMachineAcquisition?.operation?.operationId;
    const managedOperationServerId = params.targetAccountScope?.serverId ?? params.draftScope?.serverId ?? params.targetServerId ?? null;
    const managedOperationAccountId = (params.targetAccountScope ?? params.draftScope)?.accountId;
    const managedOperationControllerId = readManagedMachineSelectionReceipt(params.managedMachineSelection)?.controller?.machineId;
    const managedAcquisitionMatchesSelection = Boolean(params.managedMachineSelection && params.managedMachineAcquisition
        && sameStrictJsonValue(params.managedMachineSelection.selection, params.managedMachineAcquisition.selection));
    const readManagedOperation = React.useCallback(() => {
        if (!managedOperationId || !sessionOperationAddress && !managedAcquisitionMatchesSelection) return null;
        const operation = actionOperationSelectors.selectById(actionOperationStore.getSnapshot(), {
            serverId: sessionOperationAddress?.serverId ?? managedOperationServerId, operationId: managedOperationId,
        });
        // A preset chosen as it stands names no managing computer; the operation is this draft's own by its id.
        const managingMachineId = sessionOperationAddress?.machineId ?? managedOperationControllerId;
        return operation && operation.snapshot.scope.accountId === managedOperationAccountId
            && (managingMachineId === undefined || operation.snapshot.scope.machineId === managingMachineId) ? operation : null;
    }, [managedOperationId, managedOperationServerId, managedOperationAccountId, managedOperationControllerId, managedAcquisitionMatchesSelection, sessionOperationAddress]);
    const namedManagedOperation = React.useSyncExternalStore(actionOperationStore.subscribe, readManagedOperation, readManagedOperation);
    const onManagedApprovalExecuted = React.useCallback(() => {}, []);
    const managedApproval = useActionApprovalContinuation({
        scopeKey: `new-session-managed:${params.targetAccountScope?.accountId ?? params.draftScope?.accountId ?? ''}:${launchIntentSignature}`,
        serverId: params.targetAccountScope?.serverId ?? params.targetServerId ?? params.draftScope?.serverId ?? '',
        onExecuted: onManagedApprovalExecuted,
    });
    const prewarmRef = React.useRef<ReturnType<typeof startManagedMachinePrewarm>>(null);
    const prewarmSelection = params.managedMachinePrewarm;
    const startedPrewarmSelection = React.useRef<typeof prewarmSelection>(null);
    const prewarmScope = params.targetAccountScope ?? params.draftScope;
    const prewarmEligible = prewarmSelection != null && prewarmScope?.accountId === prewarmSelection.accountId
        && !params.managedMachineAcquisition
        && sameStrictJsonValue(managedMachineCreationIntent(prewarmSelection.draft), managedMachineCreationIntent(params.managedMachineSelection));
    const requestManagedApproval = React.useRef(managedApproval.requestApproval);
    requestManagedApproval.current = managedApproval.requestApproval;
    React.useLayoutEffect(() => {
        if (!prewarmEligible || !prewarmSelection || !prewarmScope || startedPrewarmSelection.current === prewarmSelection) return;
        const prewarm = startManagedMachinePrewarm({
            enabled: true, draft: prewarmSelection.draft, scope: prewarmScope,
            teamCredentialPresentation: latestParamsRef.current.teamCredentialPresentation,
            onApprovalPending: value => requestManagedApproval.current(value),
            onProgress: value => {
                startedPrewarmSelection.current = prewarmSelection;
                setManagedProgress({ signature: readLaunchIntent(latestParamsRef.current), value });
            },
        });
        prewarmRef.current = prewarm;
        return () => {
            if (prewarmRef.current !== prewarm) return;
            prewarmRef.current = null;
            void prewarm?.abandon();
        };
    }, [prewarmEligible, prewarmSelection, prewarmScope?.serverId, prewarmScope?.accountId, params.draftId]);
    // Compare against what Send read synchronously, rather than aborting from
    // the previous render's cleanup when the first Starting render catches up.
    React.useEffect(() => {
        if (launchAbortIntentRef.current !== null && launchAbortIntentRef.current.signature !== launchIntentSignature) {
            launchAbortRef.current?.abort();
        }
    }, [launchIntentSignature]);
    // Admission can publish the target binding for the draft's same Account
    // while its host-owned Send is in flight. Cancel on authority changes,
    // not when that existing authority becomes explicitly projected.
    // A handed-off launch survives the unmount; its captured Account still retires it, and a change of
    // authority while this hook stays mounted still cancels it. (`mountedRef` clears first: declared earlier.)
    // A creation the person cancelled goes on too: another composer can take this one's place while it asks or deletes.
    React.useEffect(() => () => {
        if (mountedRef.current || !(launchOutlivesSurfaceRef.current || managedCancelRef.current?.signal.aborted)) launchAbortRef.current?.abort();
    }, [
        params.draftId, params.draftScope?.serverId, params.draftScope?.accountId,
        params.targetAccountScope?.serverId ?? params.draftScope?.serverId,
        params.targetAccountScope?.accountId ?? params.draftScope?.accountId,
    ]);
    // Keep the latest params available synchronously so event handlers can't observe
    // a stale snapshot in the window between rerender and effect flush.
    latestParamsRef.current = params;

    const openingSettingsCommit = React.useRef<((committed: boolean) => void) | null>(null);
    const settingsReceived = useStorage(state => state.accountSettingsSyncStatus.lastSyncedAt != null,
        { accountSettingsSyncStatus: ['lastSyncedAt'] });
    // The Settings response can settle before React commits the composer that reads it, and the Agent's own settings
    // can still be on their way then: the start waits for both.
    const agentSettingsPending = areAgentPluginSettingsPending(params.pluginSettingsReadiness);
    React.useLayoutEffect(() => {
        if (!settingsReceived || agentSettingsPending || !openingSettingsCommit.current) return;
        // The start that follows is a launch of its own: it opens on the draft these settings completed.
        latestParamsRef.current.setIsCreating(false);
        openingSettingsCommit.current(true);
    }, [agentSettingsPending, settingsReceived]);
    React.useLayoutEffect(() => () => openingSettingsCommit.current?.(false), [
        params.draftId, params.draftScope?.serverId, params.draftScope?.accountId,
        params.targetServerId,
        params.targetAccountScope?.serverId ?? params.draftScope?.serverId,
        params.targetAccountScope?.accountId ?? params.draftScope?.accountId,
    ]);

    const publishLaunchAttempt = React.useCallback((attempt: NewSessionLaunchAttempt | null) => {
        launchAttemptRef.current = attempt;
        if (mountedRef.current) {
            latestParamsRef.current.onLaunchAttemptChange?.(attempt);
        }
    }, [mountedRef]);

    const handleCreateSession = React.useCallback(async (opts?: HandleCreateSessionOptions): Promise<void> => {
        const startedAtMs = Date.now();
        let afterCreatedSettlementReported = false;
        let releaseManagedAccountOnRejection: (() => void) | undefined;
        let personTold = false;
        const tell: typeof Modal.alert = (...words) => { personTold = true; Modal.alert(...words); };
        const reportAfterCreatedSettlement = (settlement: NewSessionAfterCreatedSettlement): void => {
            if (afterCreatedSettlementReported) {
                return;
            }
            afterCreatedSettlementReported = true;
            if (settlement.status === 'rejected') releaseManagedAccountOnRejection?.();
            try {
                opts?.onAfterCreatedSettled?.(personTold && settlement.status === 'rejected' ? { ...settlement, personTold } : settlement);
            } catch {
                // This optional observer must not alter the incumbent creation path.
            }
        };

        if (createInFlightRef.current) {
            reportAfterCreatedSettlement({ status: 'rejected' });
            return;
        }
        if (readCurrentLaunchFailure(launchFailure, latestParamsRef.current)?.kind === 'profile') {
            reportAfterCreatedSettlement({ status: 'rejected' });
            return;
        }
        let current = latestParamsRef.current;
        const createsMachineOnly = opts?.managedMachineOnly === true && !!current.managedMachineSelection;
        const deletesManagedMachine = opts?.managedMachineSetupRecovery === 'delete' && !!current.managedMachineSelection;
        const launchesSession = !createsMachineOnly && !deletesManagedMachine;
        const openingScope = storage.getState().settingsScope;
        const requestedScope = current.targetAccountScope ?? current.draftScope;
        const openingSettings = launchesSession && !hostSpawnExecutorRef.current && openingScope
            && (!requestedScope || requestedScope.accountId === openingScope.accountId)
            && areServerProfileIdentifiersEquivalent(openingScope.serverId, resolveNewSessionLaunchTargetServerId(current))
            ? sync?.waitForOpeningAccountSettings(openingScope) : undefined;
        if (openingSettings) {
            const originalDraft = current;
            createInFlightRef.current = true;
            setLaunchFailure(null);
            current.setIsCreating(true);
            const committed = new Promise<boolean>(resolve => { openingSettingsCommit.current = resolve; });
            try {
                let ready = await Promise.race([committed, openingSettings.then(
                    () => storage.getState().accountSettingsSyncStatus.lastSyncedAt == null ? false : committed,
                    () => false,
                )]);
                // The loaded settings can choose another Agent, whose own settings are then read.
                while (ready && areAgentPluginSettingsPending(latestParamsRef.current.pluginSettingsReadiness)) {
                    latestParamsRef.current.setIsCreating(true);
                    ready = await new Promise<boolean>(resolve => { openingSettingsCommit.current = resolve; });
                }
                current = latestParamsRef.current;
                if (!mountedRef.current || current.draftId !== originalDraft.draftId
                    || !areServerAccountScopesEqual(current.draftScope ?? openingScope, originalDraft.draftScope ?? openingScope)
                    || !areServerAccountScopesEqual(openingScope, storage.getState().settingsScope)
                    || current.targetServerId !== originalDraft.targetServerId
                    || !areServerAccountScopesEqual(
                        current.targetAccountScope ?? current.draftScope ?? openingScope,
                        originalDraft.targetAccountScope ?? originalDraft.draftScope ?? openingScope,
                    )) {
                    reportAfterCreatedSettlement({ status: 'rejected' });
                    return;
                }
                if (!ready) {
                    const code = 'account_settings_unavailable';
                    const reason = resolveSessionSpawnNewActionFailureMessage({ ok: false, errorCode: code, error: code, effectAttempted: false });
                    lastCreateOptionsRef.current = opts;
                    setLaunchFailure({ kind: 'start', failure: readableActionFailure({ code, reason }), retryable: true, setting: null,
                        scopeKey: buildLaunchErrorScopeKey(current, undefined, 'start') });
                    reportAfterCreatedSettlement({ status: 'rejected', errorCode: code });
                    return;
                }
            } finally {
                openingSettingsCommit.current = null;
                createInFlightRef.current = false;
                if (mountedRef.current) latestParamsRef.current.setIsCreating(false);
            }
        }
        if (launchesSession && current.reviewHandover && current.managedMachineSelection) {
            reportAfterCreatedSettlement({ status: 'rejected' });
            Modal.alert(t('common.error'), resolveSessionSpawnNewActionFailureMessage({
                ok: false, errorCode: 'unsupported_operation', error: 'unsupported_operation', effectAttempted: false,
            }));
            return;
        }
        if (launchesSession && current.configuredTargetBlocksStart) {
            reportAfterCreatedSettlement({ status: 'rejected' });
            return;
        }
        if (launchesSession && current.authoringDraft?.initialTriggers?.length) {
            const now = Date.now();
            if (current.authoringDraft.initialTriggers.some(({ trigger }) => trigger.enabled && hasElapsedOnceSchedule(trigger, now))) {
                tell(t('common.error'), t('sessionsList.reminders.futureTimeRequired'));
                reportAfterCreatedSettlement({ status: 'rejected' });
                return;
            }
        }
        if (launchesSession && current.onHomeCloudAccountRequired) {
            current.onHomeCloudAccountRequired();
            reportAfterCreatedSettlement({ status: 'rejected' });
            return;
        }
        if (launchesSession && current.teamCredentialModelReady === false) {
            reportAfterCreatedSettlement({ status: 'rejected' });
            return;
        }
        const workSuggestion = launchesSession && current.draftScope && current.draftId
            ? readNewSessionDraftFromRepository({ scope: current.draftScope, draftId: current.draftId })?.workSuggestion
            : undefined;
        if (workSuggestion) {
            const originalDraft = current;
            createInFlightRef.current = true;
            try {
                const state = await inspectWorkSuggestionForStart(workSuggestion);
                current = latestParamsRef.current;
                if (!mountedRef.current || current.draftId !== originalDraft.draftId
                    || !areServerAccountScopesEqual(current.draftScope, originalDraft.draftScope)) {
                    reportAfterCreatedSettlement({ status: 'rejected' });
                    return;
                }
                if (state.kind !== 'current') {
                    const outcome = state.kind === 'linked' ? await openLinkedWorkSuggestion(workSuggestion, state.work) : state;
                    if (outcome.kind === 'refused') alertActionFailure({ code: outcome.errorCode, reason: t('common.requestFailed') });
                    reportAfterCreatedSettlement({ status: 'rejected', ...(outcome.kind === 'refused' ? { errorCode: outcome.errorCode } : {}) });
                    return;
                }
            } finally {
                createInFlightRef.current = false;
            }
        }
        let suggestionLinkStarted = false;
        const linkAcceptedSuggestion = workSuggestion && ((serverId: string, sessionId: string) => {
            if (suggestionLinkStarted) return;
            suggestionLinkStarted = true;
            void settleStartedWorkSuggestion(workSuggestion, { serverId, sessionId });
        });
        const submittedComposerText = opts?.inputTextOverride ?? current.promptStore.getPrompt();
        const planCandidate = launchesSession
            ? opts?.firstTurnComposerInput?.text ?? (opts?.initialMessage !== 'skip' ? submittedComposerText : '')
            : '';
        const resolveInitialComposerText = (
            input: string,
            catalog: ReturnType<typeof getPromptLibraryCatalogValue<'invocations'>>,
        ) => resolveSessionComposerSend({
            input,
            sessionId: null,
            executionRunsEnabled: current.executionRunsEnabled === true,
            // A new Session has no callable goal controls until its Agent is attached.
            goalControlsAvailable: false,
            promptInvocationsV1: catalog.status === 'ready' && !catalog.stale ? catalog.value : null,
            agentId: resolveNewSessionBehaviorAgentId(current),
            allowPlanFirst: !current.sourceContext?.continuation,
            agentCommands: current.preflightAgentCommands,
        });
        let earlyComposerResolution: SessionComposerSendResolution | undefined;
        let planFirstText: string | undefined;
        let planFirstModeId: string | undefined;
        if (!current.sourceContext?.continuation && readPlanFirstComposerToken(planCandidate)) {
            const target = resolveNewSessionLaunchTargetServerId(current);
            const readInvocationScope = (start: typeof current) => start.draftScope
                ?? (target ? selectActiveServerAccountScopeForServer(getActiveServerAccountScope(), target) : null);
            const scope = readInvocationScope(current);
            const intent = readLaunchIntent(current);
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (scope) {
                createInFlightRef.current = true;
                try {
                    await readCurrentPromptLibraryCatalogValue(scope, 'invocations');
                } finally {
                    createInFlightRef.current = false;
                }
            }
            const latest = latestParamsRef.current;
            if (!mountedRef.current || lifetime?.isCurrent() === false
                || latest.draftId !== current.draftId || readLaunchIntent(latest) !== intent
                || (scope ? !areServerAccountScopesEqual(scope, readInvocationScope(latest)) : readInvocationScope(latest) !== null)) {
                reportAfterCreatedSettlement({ status: 'rejected' });
                return;
            }
            current = latest;
            earlyComposerResolution = resolveInitialComposerText(planCandidate, getPromptLibraryCatalogValue(scope, 'invocations'));
            if (earlyComposerResolution.kind === 'noop') {
                reportAfterCreatedSettlement({ status: 'rejected' });
                return;
            }
            if (earlyComposerResolution.kind === 'planFirst') {
                const agentId = resolveNewSessionBehaviorAgentId(current);
                const modeId = agentId ? resolveSessionPlanModeId(agentId, current.sessionModeDescriptor) : null;
                if (!modeId) {
                    tell(t('agentInput.mode.plan'), t('agentInput.mode.planFirstUnavailable'));
                    reportAfterCreatedSettlement({ status: 'rejected' });
                    return;
                }
                planFirstText = opts?.firstTurnComposerInput?.prepareText(earlyComposerResolution.text) ?? earlyComposerResolution.text;
                planFirstModeId = modeId;
                current = {
                    ...current,
                    acpSessionModeId: modeId,
                    ...(current.authoringDraft ? { authoringDraft: { ...current.authoringDraft, acpSessionModeId: modeId } } : {}),
                };
                earlyComposerResolution = { kind: 'send', text: planFirstText };
            } else if (earlyComposerResolution.kind === 'send' && planCandidate !== submittedComposerText) {
                earlyComposerResolution = { kind: 'send', text: submittedComposerText };
            }
        }
        if (launchesSession && current.authoringDraft?.initialTriggers?.length) {
            const reviewers = prepareIssueReviewerTriggers(
                current.authoringDraft.initialTriggers,
                opts?.deferredIssueReviewerAttachments ?? opts?.initialInputStructuredInput?.composerAttachments ?? [],
                opts?.inputTextOverride ?? opts?.firstTurnComposerInput?.text ?? submittedComposerText,
            );
            if (reviewers.status === 'issue_unavailable') {
                const issue = current.issueReviewers?.missingIssue();
                if (issue) {
                    tell(t('newSession.issueReviewers.missingTitle'), t('newSession.issueReviewers.missing', { issue: issue.presentation.label }), [
                        { text: t('newSession.issueReviewers.addIssue'), onPress: () => latestParamsRef.current.issueReviewers?.addIssueAgain() },
                        { text: t('newSession.issueReviewers.remove'), onPress: () => latestParamsRef.current.issueReviewers?.remove() },
                        { text: t('common.cancel'), style: 'cancel' },
                    ]);
                } else tell(t('common.error'), t('session.runtimeFailure.composerAttachmentUnreadable'));
                reportAfterCreatedSettlement({ status: 'rejected', errorCode: 'composer_attachment_resolution_failed' });
                return;
            }
            current = { ...current, authoringDraft: { ...current.authoringDraft, initialTriggers: reviewers.triggers } };
        }
        const prepareManagedPreset = (draft: ManagedMachineSelectionDraft, signal: AbortSignal) =>
            current.prepareManagedMachinePresetForFirstStart?.(draft, signal,
                { startsSession: launchesSession }, () => { void handleCreateSession(opts); });
        // An admitted acquire (including a prewarm or replay) keeps its exact selection and carrier.
        if (current.managedMachineSelection?.selection.kind === 'preset' && !managedAcquisitionRef.current
            && !prewarmRef.current && !opts?.managedMachineSetupRecovery) {
            const cancellation = new AbortController();
            const preparation = prepareManagedPreset(current.managedMachineSelection, cancellation.signal);
            if (preparation) {
                launchAbortRef.current = cancellation;
                createInFlightRef.current = true;
                current.setIsCreating(true);
                setPreparingManagedPreset(true);
                const finish = await preparation.finally(() => {
                    if (launchAbortRef.current === cancellation) launchAbortRef.current = null;
                    createInFlightRef.current = false;
                    if (mountedRef.current) {
                        setPreparingManagedPreset(false);
                        latestParamsRef.current.setIsCreating(false);
                    }
                });
                if (!mountedRef.current || cancellation.signal.aborted || !finish()) reportAfterCreatedSettlement({ status: 'rejected' });
                return;
            }
        }
        // Launch progress is published only onto the draft this Send submitted (never a renewed host draft).
        const submittedLaunch = createSubmittedDraftLaunchPublication<NewSessionLaunchAttempt>({
            submittedDraftId: current.draftId ?? null,
            readShownDraftId: () => latestParamsRef.current.draftId ?? null,
            publishAttempt: publishLaunchAttempt,
            publishAttemptId: (userAttemptId) => current.onLaunchUserAttemptIdChange?.(userAttemptId),
        });
        // A terminal launch or a confirmed give-back lets the next Send mint a new attempt.
        const endLaunchAttempt = (attemptId: string): void => {
            submittedLaunch.attempt(null);
            invalidatedLaunchUserAttemptIdRef.current = attemptId;
            if (launchUserAttemptIdForCurrentIntentRef.current === attemptId) {
                launchUserAttemptIdForCurrentIntentRef.current = null;
            }
            if (current.draftScope && current.draftId) releaseNewSessionDraftLaunchAttempt({
                scope: current.draftScope, draftId: current.draftId, launchUserAttemptId: attemptId,
            });
            submittedLaunch.attemptId(null);
        };
        const admitLaunchIntent = () => {
            const signature = readLaunchIntent(current);
            if (launchIntentSignatureRef.current !== signature) {
                launchAttemptRef.current = null;
                invalidatedLaunchUserAttemptIdRef.current = typeof current.launchUserAttemptId === 'string'
                    ? current.launchUserAttemptId.trim() || null : null;
                launchUserAttemptIdForCurrentIntentRef.current = null;
            }
            launchIntentSignatureRef.current = signature;
            const admitted = { signature };
            // Delete belongs to the retained resource, so unrelated Session authoring may continue.
            launchAbortIntentRef.current = deletesManagedMachine ? null : admitted;
            return admitted;
        };
        const { settings, settingsScope } = storage.getState();
        const poolSuppliesLaunchRoute = current.poolLaunchSelection?.suppliesLaunchRoute === true;
        const configuredAgentPoolId = current.poolLaunchSelection?.configuredAgentPoolId;
        const keepsConfiguredAgent = configuredAgentPoolId !== undefined;
        const launchPoolId = keepsConfiguredAgent ? configuredAgentPoolId : current.authoringDraft?.multiProviderPoolId;
        const poolSuppliesAgent = poolSuppliesLaunchRoute && !keepsConfiguredAgent && !current.authoringDraft?.agentTarget;
        let managedCreation: SessionManagedCreationV1 | undefined;
        let foregroundCreationSetup: import('@/sync/api/externalActionAccountTransport').ForegroundManagedCreationSetup | undefined;
        let managedProjectFiles: SessionProjectFilesV1 | undefined;
        let managedChildSessionId: string | undefined;
        /** The first request's id, where its start may have reached the computer: this start is that same one. */
        let managedStartAttemptId: string | null = null;
        /** The Start asked for again is older than the draft: the edits since stay with the person. */
        let keepsEditedDraft = false;
        let recoveredManagedStart: Readonly<{ scope: ServerAccountScope; draftId: string; requestId: string }> | null = null;
        let reopensManagedSession = false;
        let managedAgentUpdate: SessionAgentUpdateNoticeV1 | undefined;
        let agentInstallConsent: SessionSpawnNewInputV2['agentInstallConsent'];
        const readVendorRecipeAgent = () => {
            if (poolSuppliesAgent) return null;
            const target = current.backendTarget ?? current.spawnBackendTarget ?? { kind: 'backend', backendId: current.agentType };
            const agent = resolveAgentCatalogProjection(resolveBackendTargetKeyV2(target), {
                enabledAgentIds: [], ...current.daemonMergedProjectionInputs,
            });
            if (agent.cli?.install.manual.kind !== 'vendor_recipe') return null;
            return { agent, definitionId: typeof target !== 'string' && 'definitionId' in target ? target.definitionId : undefined };
        };
        const collectAgentInstallConsent = async (machine: Readonly<{ name: string; inventory?: MachineAgentsSnapshot }>): Promise<boolean> => {
            if (agentInstallConsent?.vendorRecipe) return true;
            const installed = readVendorRecipeAgent();
            if (!installed) return true;
            const { agent, definitionId } = installed;
            const knownAgent = machine.inventory?.status === 'ready' ? machine.inventory.agents.find(row =>
                areSameAgentRoutingIdentity(row.agentId, agent.agentId) && row.definitionId === definitionId) : undefined;
            // Unknown inventory cannot authorize an install prompt. The Start Action owns
            // native readiness and can start the installed CLI or present its typed refusal.
            if (knownAgent?.state !== 'notInstalled' || knownAgent.stale || !knownAgent.install.requiresVendorConsent
                || resolveMachineAgentAcquireIntentV1(knownAgent) !== 'install') return true;
            if (!await confirmAgentInstallChange({ name: agent.title, nowMachines: [], firstUseMachines: [machine.name], vendorRecipe: true })) return false;
            agentInstallConsent = { vendorRecipe: true };
            return true;
        };
        // A name the person typed wins over a TITLE directive, as in Session admission.
        const typedSessionName = current.getSessionName?.() ?? current.authoringDraft?.sessionName;
        const submittedSessionName = typedSessionName || (opts?.initialTitle ?? typedSessionName);
        const submittedPrompt = opts?.inputTextOverride ?? current.promptStore.getPrompt();
        // The draft holds what it takes out of the Session it continues, so its latest words are saved first.
        const waitingMessagesLeftSource = async (): Promise<boolean> => {
            const { draftScope: scope, draftId } = current;
            if (!scope || !draftId || !submittedPrompt.trim()) return true;
            current.flushComposerInput?.();
            current.flushAuthoringDraft?.();
            return takeOutWaitingMessages({ scope, draftId });
        };
        const submittedInstructionsDraft = current.getInstructionsDraft
            ? current.getInstructionsDraft() : current.authoringDraft?.instructionsDraft;
        let submittedPromptStack = current.getInstructionsPromptStack
            ? current.getInstructionsPromptStack() : current.authoringDraft?.promptStack;
        let submittedInstructionsPrepared = false;
        const submittedDraftScope = current.draftScope;
        const submittedDraftId = current.draftId;
        const folderLeadFollowUp = submittedDraftScope && submittedDraftId
            ? readNewSessionFolderLeadFollowUp(submittedDraftId, submittedDraftScope) : undefined;
        if (folderLeadFollowUp) {
            const originalFollowUp = opts?.afterCreated;
            opts = { ...opts, afterCreated: async created => {
                await originalFollowUp?.(created);
                await folderLeadFollowUp(created);
            } };
        }
        const submittedRecord = current.recordAssociation;
        const resolveRecordAssociationKey = embeddedHost?.resolveRecordAssociationKey
            ?? (submittedRecord ? (scope: ServerAccountScope, signal: AbortSignal) =>
                resolveSessionRecordAssociationKey({ scope, record: submittedRecord, signal }) : undefined);
        const submittedPostCreateAction = submittedDraftScope && submittedDraftId
            ? readNewSessionDraftFromRepository({ scope: submittedDraftScope, draftId: submittedDraftId })?.postCreateAction
            : undefined;
        let admittedTaskStartForLaunch: InternalTaskStartAdmissionV1 | undefined;
        let composerTaskStartRefusal: Readonly<{ error: unknown; message: string }> | undefined;
        let admittedTaskStartProvenance: import('@happier-dev/protocol/actions').ActionExecutorContext['sessionStartBaseProvenance'];
        const beforeFirstMessage = submittedPostCreateAction && 'intent' in submittedPostCreateAction
            && submittedPostCreateAction.intent.beforeFirstMessage === true;
        const followUpOwnsFirstMessage = opts?.initialMessage === 'skip' && Boolean(opts.afterCreated);
        const canArchiveRefusedTaskSession = beforeFirstMessage
            && submittedPostCreateAction?.pluginId === TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1
            && !opts?.deferredTemplateFirstMessage;
        const submittedComposer = beforeFirstMessage && submittedDraftScope && submittedDraftId
            ? getSessionComposerDraftSnapshot(submittedDraftScope, { kind: 'newSession', draftId: submittedDraftId })?.composer
            : undefined;
        type RetainedTaskFirstTurn = NonNullable<Parameters<typeof preserveCreatedSessionDraftAfterUnacceptedFirstTurn>[0]['taskFirstTurn']>;
        let unconfirmedTaskTake: RetainedTaskFirstTurn['take'];
        const retainUnconfirmedTaskFirstTurn = async (input: Readonly<{
            scope: ServerAccountScope;
            sessionId: string;
            localId: string;
            text: string | null;
            structuredInput: RawIngressStructuredInputV1 | undefined;
        }>, showRetryRow = false): Promise<boolean> => {
            if (!canArchiveRefusedTaskSession || !(mountedRef.current || launchOutlivesSurfaceRef.current) || !input.text
                || opts?.initialInputReviewComments) return false;
            const structuredInput = RawIngressStructuredInputV1Schema.safeParse(input.structuredInput);
            if (!preserveCreatedSessionDraftAfterUnacceptedFirstTurn({
                scope: input.scope, sessionId: input.sessionId, draftText: input.text,
                composer: submittedComposer, messageLocalId: input.localId,
                taskFirstTurn: {
                    ...(structuredInput.success ? { structuredInput: structuredInput.data } : {}),
                    ...(unconfirmedTaskTake ? { take: unconfirmedTaskTake } : {}),
                },
            })) return false;
            await flushSessionDraftLocally({ scope: input.scope, address: { kind: 'session', sessionId: input.sessionId } });
            if (showRetryRow) {
                const text = input.text.trim();
                projectSettledNewSessionFirstTurn({
                    authorScope: input.scope, sessionId: input.sessionId, localId: input.localId, text,
                    fallbackAgentId: current.agentType,
                    fallbackPermissionMode: current.permissionMode,
                    fallbackModelMode: current.modelMode,
                }, null, { text, structuredInput: structuredInput.success ? structuredInput.data : undefined });
            } else {
                clearLaunchingNewSessionFirstTurn({ sessionId: input.sessionId, localId: input.localId });
            }
            return true;
        };
        const giveBackAfterRefusal = async (error: unknown, onRefusal?: () => Promise<boolean>) => {
            if (onRefusal && isSessionInputClearlyRefusedV1(parseActionExecuteFailure(error))) await onRefusal();
        };
        const deliverDeferredFirstMessage = async (input: Readonly<{
            sessionId: string;
            serverId: string;
            text: string | null;
            localId: string;
            structuredInput: RawIngressStructuredInputV1 | undefined;
            onFirstTurnAccepted?: () => void;
        }>, onRefusal?: () => Promise<boolean>, replay?: Readonly<{
            scope: ServerAccountScope;
            signal: AbortSignal;
            isCurrent: () => boolean;
        }>) => {
            const review = opts?.initialInputReviewComments;
            const { structuredInput } = input;
            if (!input.text && !review && !structuredInput) return;
            const taskText = canArchiveRefusedTaskSession && !review ? input.text?.trim() : undefined;
            const unconfirmed = () => createActionExecuteFailureError({
                ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown',
            });
            if (taskText && replay) {
                const arrival = await readTaskFirstTurnArrival({
                    ...replay, sessionId: input.sessionId, localId: input.localId, message: taskText,
                });
                replay.signal.throwIfAborted();
                if (!replay.isCurrent() || arrival === 'unknown') throw unconfirmed();
                if (arrival === 'arrived') {
                    input.onFirstTurnAccepted?.();
                    return;
                }
            }
            let accepted = false;
            await followUpSpawnedSessionWithServerScope({
                sessionId: input.sessionId,
                targetServerId: input.serverId,
                initialMessageText: input.text,
                displayText: review?.displayText,
                profileId: current.selectedProfileId,
                messageLocalId: input.localId,
                onFirstTurnAccepted: () => {
                    accepted = true;
                    input.onFirstTurnAccepted?.();
                },
                metaOverrides: {
                    ...(structuredInput ? { [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: structuredInput } : {}),
                    ...(review ? { happier: { kind: 'review_comments.v1', payload: { sessionId: input.sessionId, comments: review.comments } } } : {}),
                },
            }).catch(async (error: unknown) => {
                await giveBackAfterRefusal(error, onRefusal);
                throw error;
            });
            if (taskText && !accepted) throw unconfirmed();
        };
        let createdSessionPrerequisiteRefusal: Readonly<{
            session: ServerAccountScope & { sessionId: string };
            failure: ReturnType<typeof createActionExecuteFailureError>;
            reason: string;
        }> | undefined;
        type StartPrerequisite = Readonly<{
            releaseStartPrerequisite?: () => Promise<boolean>;
            receipt?: TaskTakeFirstTurnReceipt;
        }>;
        const runSeededPostCreateAction = async (input: Readonly<{
            scope: ServerAccountScope;
            sessionId: string;
            firstInputId: string;
            machineId?: string;
            sessionAlreadyCreated?: true;
            requestId: string;
            signal: AbortSignal;
            alert: typeof Modal.alert;
        }>, draftScope = submittedDraftScope): Promise<StartPrerequisite | undefined> => {
            if (input.signal.aborted) {
                if (beforeFirstMessage) input.signal.throwIfAborted();
                return;
            }
            if (!draftScope || !submittedDraftId) return;
            // A prerequisite uses the admitted intent again if its reply was lost.
            const seededAction = beforeFirstMessage ? submittedPostCreateAction
                : takeNewSessionDraftPostCreateAction({ scope: draftScope, draftId: submittedDraftId });
            if (!seededAction) return;
            let failureCode: string | null;
            let failureMessage: string | undefined;
            let actionRequestId: string | undefined;
            let actionFailure: ActionExecuteFailure | undefined;
            let prerequisite: StartPrerequisite | undefined;
            if (seededAction.authoringScope.accountId !== input.scope.accountId
                || !areServerProfileIdentifiersEquivalent(seededAction.authoringScope.serverId, input.scope.serverId)) {
                failureCode = 'action_account_scope_changed';
            } else if ('browserTab' in seededAction) {
                const { executeBrowserTabAttach } = await import('@/sync/ops/actions/browserTabHandoff');
                const failure = await executeBrowserTabAttach({
                    scope: input.scope, sessionId: input.sessionId, browserTab: seededAction.browserTab,
                    sessionLabel: submittedSessionName ?? undefined, signal: input.signal,
                });
                failureCode = failure?.errorCode ?? null;
                failureMessage = failure?.message;
                actionRequestId = failure?.requestId;
            } else {
                actionRequestId = beforeFirstMessage ? `${input.requestId}:postCreate` : randomUUID();
                const invoke = (binding: ReturnType<typeof bindPluginUiNewSessionPostCreateActionV1>, requestId: string) =>
                    createLazyDefaultActionExecutor().execute('action.invoke', binding,
                    // Send is the person's press for a plugin's own Action, so it runs as theirs: asked only what a press of
                    // that Action asks, with later questions going to them. Another plugin's Action keeps the plugin as its caller.
                    { ...(seededAction.intent.action.pluginId === seededAction.pluginId
                        ? { authority: 'present_user' as const, actionCaller: { kind: 'host' as const } }
                        : createPluginActionCallerContext({
                            pluginId: seededAction.pluginId,
                            ...(seededAction.contributionLocalId === undefined ? {} : { contributionLocalId: seededAction.contributionLocalId }),
                        })),
                        surface: 'ui', serverId: input.scope.serverId, expectedAccountId: input.scope.accountId,
                        defaultSessionId: input.sessionId, defaultSessionMachineId: input.machineId,
                        actionRequestId: requestId, signal: input.signal,
                        ...(admittedTaskStartForLaunch === undefined ? {} : { admittedTaskStart: admittedTaskStartForLaunch }),
                        ...(admittedTaskStartProvenance === undefined ? {} : { sessionStartBaseProvenance: admittedTaskStartProvenance }),
                    },
                    ).catch((error: unknown): ActionExecuteFailure => ({
                        ...normalizeActionExecutorThrownError(error),
                        ok: false,
                    }));
                const binding = bindPluginUiNewSessionPostCreateActionV1(
                    seededAction.intent, input.sessionId, submittedPrompt, input.firstInputId,
                );
                const result = await invoke(binding, actionRequestId);
                if (beforeFirstMessage) {
                    unconfirmedTaskTake = !result.ok && canArchiveRefusedTaskSession
                        && seededAction.intent.action.pluginId === seededAction.pluginId
                        && isActionOutcomeUnknownErrorCodeV1(result.failureCause?.errorCode ?? result.errorCode)
                        ? { binding, requestId: actionRequestId, machineId: input.machineId, admittedTaskStart: admittedTaskStartForLaunch }
                        : undefined;
                }
                if (beforeFirstMessage && result.ok && !isDeferredApprovalResult(result)) {
                    const release = bindPluginUiNewSessionStartRefusalV1(seededAction.intent, result.result, input.sessionId);
                    const receipt = seededAction.intent.action.pluginId === seededAction.pluginId
                        ? { action: seededAction.intent.action, result: result.result } : undefined;
                    prerequisite = { receipt, ...(release ? { releaseStartPrerequisite: async () => {
                        try {
                            const released = await invoke(release, `${input.requestId}:releasePostCreate`);
                            if (!released.ok) throw createActionExecuteFailureError(released);
                            const next = rearmPluginUiNewSessionStartPrerequisiteV1(seededAction.intent, released.result);
                            if (!next) throw new Error('Task release receipt unavailable');
                            replaceNewSessionDraftPostCreateAction({
                                scope: draftScope, draftId: submittedDraftId, previous: seededAction,
                                next: { ...seededAction, intent: next },
                            });
                            return true;
                        } catch (error) {
                            const failure = normalizeActionExecutorThrownError(error);
                            const message = resolvePostCreateFollowUpMessage(failure);
                            actionOperationStore.markFollowUpNeedsAttention({ ...input.scope, requestId: input.requestId, message });
                            input.alert(t('common.error'), [message,
                                formatActionFailureDetails({ code: failure.errorCode, context: { requestId: failure.requestId ?? null } }),
                            ].join('\n'));
                            return false;
                        }
                    } } : {}) };
                }
                failureCode = result.ok
                    ? beforeFirstMessage && isDeferredApprovalResult(result) ? 'approval_required' : null
                    : result.failureCause?.errorCode ?? result.errorCode;
                if (!result.ok) {
                    actionFailure = result;
                    actionRequestId = result.requestId ?? actionRequestId;
                }
            }
            if (beforeFirstMessage) input.signal.throwIfAborted();
            if (!failureCode || input.signal.aborted) return prerequisite;
            const isTriageTake = beforeFirstMessage && 'intent' in seededAction
                && seededAction.intent.action.pluginId === TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1
                && seededAction.intent.action.localId === TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1
                && seededAction.intent.input.take !== undefined;
            const reason = resolvePostCreateFollowUpMessage(
                (isTriageTake ? actionFailure : undefined) ?? { errorCode: failureCode }, isTriageTake ? failureCode : undefined,
            );
            const message = [
                reason,
                failureMessage,
                formatActionFailureDetails({ code: failureCode, context: { requestId: actionRequestId ?? null } }),
            ].filter(Boolean).join('\n');
            actionOperationStore.markFollowUpNeedsAttention({ ...input.scope, requestId: input.requestId, message: isTriageTake ? reason : message });
            if (beforeFirstMessage) {
                const failure = createActionExecuteFailureError({ ...actionFailure, ok: false, errorCode: failureCode,
                    error: message }, actionRequestId);
                if (input.sessionAlreadyCreated && !isActionOutcomeUnknownErrorCodeV1(failureCode)) {
                    createdSessionPrerequisiteRefusal = { session: { ...input.scope, sessionId: input.sessionId }, failure, reason };
                    preserveCreatedSessionDraftAfterUnacceptedFirstTurn({
                        scope: input.scope, sessionId: input.sessionId, draftText: submittedPrompt, composer: submittedComposer,
                    });
                }
                throw failure;
            }
            input.alert(t('common.error'), message);
        };
        const readTaskBaseMissingFailure = (errorCode: string | undefined) => {
            const base = admittedTaskStartForLaunch?.base;
            if (errorCode !== 'ref_unavailable' || base?.source !== 'predecessor') return;
            const refusal = internalTaskBaseUnavailableV1(base.predecessor);
            return createActionExecuteFailureError({
                ok: false, errorCode: refusal.reason, error: refusal.reason, details: refusal,
            });
        };
        const prepareComposerTaskStart = async (checkoutCreation: NonNullable<SessionSpawnNewInputV2['checkoutCreationDraft']>,
            executionScope: ServerAccountScope, signal: AbortSignal) => {
            if (!beforeFirstMessage || !submittedPostCreateAction || !('intent' in submittedPostCreateAction)
                || submittedPostCreateAction.intent.action.pluginId !== TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1
                || submittedPostCreateAction.intent.action.localId !== TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1) return undefined;
            const intentInput = submittedPostCreateAction.intent.input as Readonly<{ entryRef?: unknown; take?: unknown }>;
            if (intentInput.take === undefined) return undefined;
            const prepared = await prepareComposerTaskStartV1({
                entryRef: intentInput.entryRef,
                accountId: executionScope.accountId,
                take: intentInput.take,
                base: opts?.taskBase,
                checkoutCreation,
                execute: (actionId, input) => createLazyDefaultActionExecutor().execute(actionId, input, {
                    authority: 'present_user', actionCaller: { kind: 'host' }, surface: 'ui',
                    serverId: executionScope.serverId, expectedAccountId: executionScope.accountId,
                    actionRequestId: launchAttemptRef.current?.attemptId, signal,
                }),
            });
            if (!prepared) return undefined;
            if (!prepared.ok) {
                const { refusal } = prepared;
                const currentTask = 'currentTask' in refusal ? refusal.currentTask : undefined;
                if (currentTask && submittedDraftScope && submittedDraftId && !signal.aborted
                    && areServerAccountScopesEqual(submittedDraftScope, executionScope)) {
                    const take = InternalTaskReadInputSchema.shape.start.safeParse(intentInput.take);
                    const entry = TriageEntryRefV1Schema.safeParse(intentInput.entryRef);
                    const task = entry.success ? internalTaskAddressFromRefV1(entry.data, executionScope.accountId) : null;
                    if (task && take.success && take.data?.expectedVersion !== undefined) {
                        const { intent } = submittedPostCreateAction;
                        const label = Array.from(currentTask.title).slice(0, MAX_COMPOSER_ATTACHMENT_LABEL_CODE_POINTS_V1).join('').trimEnd();
                        replaceNewSessionDraftPostCreateAction({
                            scope: submittedDraftScope, draftId: submittedDraftId, previous: submittedPostCreateAction,
                            next: { ...submittedPostCreateAction, intent: { ...intent,
                                input: { ...intent.input, take: { ...take.data, expectedVersion: currentTask.version } } } },
                            refreshAttachment: attachment => {
                                const ref = readTriageEntryComposerAttachmentRefV1(attachment, executionScope.accountId);
                                const address = ref && internalTaskAddressFromRefV1(ref, executionScope.accountId);
                                return !label || !sameStrictJsonValue(task, address) || !attachment.presentation
                                    || attachment.presentation.label === label
                                    ? attachment : { ...attachment, presentation: { ...attachment.presentation, label } };
                            },
                        });
                    }
                }
                const code = 'reason' in prepared.refusal ? prepared.refusal.reason : 'task_read_unavailable';
                const words = prepared.refusal.status === 'refused' ? readTaskTakeRefusalCopyV1(code) : undefined;
                const error = createActionExecuteFailureError({
                    ok: false, errorCode: code, error: code, details: prepared.refusal,
                    ...(prepared.refusal.status === 'refused' ? { effectAttempted: false } : {}),
                });
                if (words !== undefined) {
                    composerTaskStartRefusal = { error, message: readPostCreateReasonTranslation(words.labelKey, words.label) };
                }
                throw error;
            }
            admittedTaskStartForLaunch = prepared.admission;
            admittedTaskStartProvenance = prepared.provenance.base;
            return prepared;
        };
        const prepareSubmittedInstructions = async (): Promise<void> => {
            if (!submittedInstructionsDraft || submittedInstructionsPrepared) return;
            if (!submittedDraftScope || !submittedDraftId) throw new NewSessionInstructionsPreparationError('instructions_draft_unavailable');
            const created = await sessionInstructionsActions.create(submittedDraftScope.serverId, submittedInstructionsDraft,
                undefined, submittedDraftScope.accountId);
            if (!created.createdRef) throw new NewSessionInstructionsPreparationError(created.result.ok
                ? 'instructions_creation_pending' : created.result.errorCode);
            const metadata = writeSessionContextIntentV1ToMetadata({ work: { promptStack: submittedPromptStack ?? [] } },
                buildSessionInstructionsContextIntentV1(created.createdRef));
            submittedPromptStack = SessionPromptStackV1Schema.parse(metadata.work.promptStack);
            const retained = readNewSessionDraftFromRepository({ scope: submittedDraftScope, draftId: submittedDraftId });
            if (retained) {
                const live = retained.instructionsDraft;
                if (launchAbortIntentRef.current !== null && readLaunchIntent(latestParamsRef.current) !== launchAbortIntentRef.current.signature) {
                    launchAbortRef.current?.abort();
                    throw new Error('instructions_draft_retired');
                }
                const preparedInstructions = {
                    promptStack: submittedPromptStack,
                    instructionsDraft: live?.title === submittedInstructionsDraft.title && live.markdown === submittedInstructionsDraft.markdown
                        ? null : live ?? null,
                };
                // Advance the same admitted identity before publishing our own
                // body-to-reference normalization. A real intervening edit was
                // checked above and cannot be adopted as part of this launch.
                const preparedSignature = readLaunchIntent(latestParamsRef.current, preparedInstructions);
                if (launchAbortIntentRef.current) launchAbortIntentRef.current.signature = preparedSignature;
                launchIntentSignatureRef.current = preparedSignature;
                writeNewSessionInstructionsToRepository({ scope: submittedDraftScope, draftId: submittedDraftId,
                    ...preparedInstructions });
            }
            const latest = latestParamsRef.current;
            if (!retained || !(mountedRef.current || launchOutlivesSurfaceRef.current) || latest.draftId !== submittedDraftId
                || !areServerAccountScopesEqual(latest.draftScope, submittedDraftScope)) {
                throw new Error('instructions_draft_retired');
            }
            submittedInstructionsPrepared = true;
        };
        try {
            if (launchesSession && !current.poolLaunchSelection?.suppliesLaunchRoute) current.requireConnectedAccountDefaultsReady?.();
        } catch (error) {
            const failure = normalizeActionExecutorThrownError(error);
            tell(t('common.error'), t('errors.errorWithCode', { message: getErrorMessage(error instanceof Error ? error : failure.error), code: failure.errorCode }));
            reportAfterCreatedSettlement({ status: 'rejected', errorCode: failure.errorCode, failure: { ok: false, ...failure } });
            return;
        }
        if (launchesSession && !canCreateSessionWithInitialAccess(current.authoringDraft?.access, collaborationAvailabilityRef.current)) {
            tell(t('common.error'), t('session.collaboration.accessUnavailableReason'));
            reportAfterCreatedSettlement({ status: 'rejected' });
            return;
        }
        if (current.managedMachineSelection) {
            const submitted = current;
            const onManagedMachineEnrolled = submitted.onManagedMachineEnrolled;
            const managedDraft = current.managedMachineSelection;
            const admittedIntent = admitLaunchIntent();
            const scope = current.targetAccountScope ?? current.draftScope;
            const cancellation = new AbortController();
            launchAbortRef.current?.abort();
            launchAbortRef.current = cancellation;
            let account: LazyActionAccountContext | null = null;
            let accountRetirement: Readonly<{ dispose(): void }> | null = null;
            let accountRetainedForBinding = false;
            let accountReleased = false;
            const releaseAccount = () => {
                if (accountReleased) return;
                accountReleased = true;
                accountRetirement?.dispose();
                account?.dispose();
                cancellation.signal.removeEventListener('abort', releaseAccount);
                if (launchAbortRef.current === cancellation) launchAbortRef.current = null;
            };
            cancellation.signal.addEventListener('abort', releaseAccount, { once: true });
            const cancelled = new AbortController();
            if (deletesManagedMachine) cancelled.abort();
            releaseManagedAccountOnRejection = releaseAccount;
            const isCurrent = () => (mountedRef.current || cancelled.signal.aborted) && !cancellation.signal.aborted
                // What is left belongs to the computer, so unrelated Session authoring may continue.
                && (cancelled.signal.aborted || readLaunchIntent(latestParamsRef.current) === admittedIntent.signature)
                && sameStrictJsonValue(managedMachineCreationIntent(latestParamsRef.current.managedMachineSelection), managedMachineCreationIntent(managedDraft))
                && areServerAccountScopesEqual(latestParamsRef.current.targetAccountScope ?? latestParamsRef.current.draftScope, scope)
                && (account === null || account.accountLifetime.isCurrent());
            // Saving Instructions can advance this launch and change the approval scope while its work is active.
            const onApprovalPending: typeof managedApproval.requestApproval = registration => {
                if (isCurrent()) requestManagedApproval.current(registration);
            };
            const progress = (value: ManagedMachineCreationProgress) => {
                if (!mountedRef.current) {
                    // The card went with its composer, so a Delete that failed says so by itself.
                    if (!isCurrent() || value.kind !== 'failed' || value.stoppedByPerson) return;
                    const run = presentManagedCreationRun(readManagedMachineSelectionName(managedDraft) ?? t('managedMachines.picker.newMachine'), value);
                    if (run?.failure) Modal.alert(run.title, [run.failure.stoppedAtStep, run.failure.cause].filter(Boolean).join(' '));
                    return;
                }
                if (isCurrent()) setManagedProgress({ signature: cancelled.signal.aborted ? readLaunchIntent(latestParamsRef.current) : admittedIntent.signature,
                    value: keepsEditedDraft && (value.kind === 'acquiring' || value.kind === 'failed') ? { ...value, keepsEdits: true } : value });
            };
            if (!isDeferredManagedMachineAuthorPresetDraft(managedDraft) && managedDraft.archiveEffect !== 'keep'
                && resolveMachineRetentionNativeIntentV1(managedDraft.archiveEffect, managedDraft.receipt.retentionCapabilities.supportedIntents) === null) {
                progress({ kind: 'failed', code: 'native_intent_unsupported' });
                reportAfterCreatedSettlement({ status: 'rejected' });
                return;
            }
            if (!scope || !current.onManagedMachineAcquisitionChange || !onManagedMachineEnrolled) {
                progress({ kind: 'failed', code: 'managed_continuation_unavailable' });
                reportAfterCreatedSettlement({ status: 'rejected' });
                return;
            }
            opts = { ...opts, inputTextOverride: submittedComposerText };
            lastCreateOptionsRef.current = opts;
            createInFlightRef.current = true;
            managedCancelRef.current = cancelled;
            current.setIsCreating(true);
            // A new try takes what the last one left off the card before it prepares or asks anything.
            if (deletesManagedMachine || !opts.managedMachineSetupRecovery && (managedProgressRef.current.kind === 'failed'
                || managedProgressRef.current.kind === 'idle' && managedAcquisitionRef.current?.managedId)) {
                const managedId = managedAcquisitionRef.current?.managedId;
                progress({ kind: 'acquiring', ...(deletesManagedMachine ? { stopping: true as const } : {}), ...(managedId ? { managedId } : {}) });
            }
            let finishPresetPreparation: (() => boolean) | undefined;
            try {
                account = await captureLazyActionAccountContext(scope.serverId, cancellation.signal);
                if (accountReleased) { account.dispose(); throw new Error('continuation_retired'); }
                if (!isCurrent() || account.accountId !== scope.accountId || account.serverIdentityId !== managedDraft.selection.homeId) {
                    progress({ kind: 'failed', code: 'managed_target_scope_changed' });
                    reportAfterCreatedSettlement({ status: 'rejected' });
                    return;
                }
                accountRetirement = account.accountLifetime.onRetire(() => cancellation.abort());
                if (!createsMachineOnly && !cancelled.signal.aborted && !await waitingMessagesLeftSource()) {
                    progress({ kind: 'idle' });
                    reportAfterCreatedSettlement({ status: 'rejected' });
                    return;
                }
                const prewarm = prewarmRef.current;
                const prewarmResult = prewarm ? await prewarm.resumeForSend() : null;
                if (!isCurrent()) return;
                if (prewarm && prewarmRef.current !== prewarm) return;
                if (prewarmResult && prewarmResult.kind !== 'unresolved') prewarmRef.current = null;
                if (prewarmResult?.kind === 'declined' && !prewarmResult.beforeSend) {
                    reportAfterCreatedSettlement({ status: 'rejected' });
                    return;
                }
                const warmed = prewarmResult?.kind === 'declined' ? null : prewarmResult;
                if (warmed && (warmed.kind !== 'settled' || !warmed.acquisition)) {
                    reportAfterCreatedSettlement({ status: 'rejected' });
                    return;
                }
                let retained = warmed?.acquisition ?? managedAcquisitionRef.current;
                if (retained && !sameStrictJsonValue(retained.selection, managedDraft.selection)) {
                    progress({ kind: 'failed', code: 'request_conflict' });
                    reportAfterCreatedSettlement({ status: 'rejected' });
                    return;
                }
                const retireAttempt = (requestId: string) => {
                    managedAcquisitionRef.current = null;
                    submitted.onManagedMachineAcquisitionChange?.(null);
                    invalidatedLaunchUserAttemptIdRef.current = requestId;
                    launchUserAttemptIdForCurrentIntentRef.current = null;
                    if (submitted.draftScope && submitted.draftId) releaseNewSessionDraftLaunchAttempt({
                        scope: submitted.draftScope, draftId: submitted.draftId, launchUserAttemptId: requestId,
                    });
                    submitted.onLaunchUserAttemptIdChange?.(null);
                };
                // Home takes one request per id, exactly as it was sent: a changed Start is a new Start only when Home
                // holds none. A Setup recovery or Cancel names the retained computer itself.
                const lastSent = sentAgentStartRef.current;
                let replacesSent = false;
                let installsAgain = false;
                let startsOnly: Readonly<{ refused: boolean }> | null = null;
                if (retained && !opts.managedMachineSetupRecovery && !cancelled.signal.aborted) {
                    const earlier = await settleEarlierManagedCreation(createFrontDoorActionExecute(), retained,
                        { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId,
                            teamCredentialPresentation: current.teamCredentialPresentation, signal: cancellation.signal });
                    if (!isCurrent()) return;
                    if (earlier.kind === 'leftover') {
                        // It holds nothing of the person yet. It goes first, so a new try never leaves two.
                        const removed = await runManagedMachineCreation({ draft: managedDraft, scope, signal: cancellation.signal, isCurrent,
                            acquisition: { ...retained, managedId: earlier.managedId, operation: undefined },
                            teamCredentialPresentation: current.teamCredentialPresentation, setupRecovery: 'delete',
                            // Asking for a new try is the answer, and the card keeps showing that one try.
                            reviewDelete: async () => true, onAcquisitionChange: () => {}, onApprovalPending,
                            onProgress: value => { if (value.kind === 'failed') progress(value); } });
                        if (!isCurrent()) return;
                        if (removed.kind !== 'delete_requested') {
                            reportAfterCreatedSettlement({ status: 'rejected' });
                            return;
                        }
                    }
                    if (earlier.kind === 'ended' || earlier.kind === 'leftover') {
                        retireAttempt(retained.requestId);
                        retained = null;
                        const preparation = managedDraft.selection.kind === 'preset'
                            ? prepareManagedPreset(managedDraft, cancellation.signal) : undefined;
                        if (preparation) {
                            launchAbortIntentRef.current = null;
                            managedCancelRef.current = cancellation;
                            progress({ kind: 'idle' });
                            setPreparingManagedPreset(true);
                            finishPresetPreparation = await preparation;
                            return;
                        }
                    } else if (earlier.kind === 'none') {
                        replacesSent = !createsMachineOnly && lastSent?.requestId === retained.requestId && lastSent.signature !== admittedIntent.signature;
                    } else {
                        // Without its answer nobody knows whether the first request still works, so it is asked for again.
                        installsAgain = earlier.kind === 'installation'
                            && (retained.managedId !== undefined || lastSent?.requestId !== retained.requestId);
                        startsOnly = earlier.kind === 'start'
                            && (retained.managedId !== undefined || lastSent?.requestId !== retained.requestId) ? earlier : null;
                        // A reopened draft no longer holds what was sent, so it goes on with the computer itself.
                        if (lastSent?.requestId !== retained.requestId) retained = { ...retained, managedId: earlier.managedId };
                    }
                }
                let acquisition: ManagedMachineAcquisitionDraft = retained && !replacesSent ? retained : {
                    requestId: launchUserAttemptIdForCurrentIntentRef.current ?? createNewSessionLaunchAttempt({
                        prompt: opts.inputTextOverride ?? '', displayText: opts.inputTextOverride ?? '',
                        scopeKey: admittedIntent.signature, configurationUpdatedAtMs: nowServerMs(),
                    }).attemptId,
                    selection: managedDraft.selection,
                };
                managedAcquisitionRef.current = acquisition;
                current.onManagedMachineAcquisitionChange(acquisition);
                // The computer keeps a start it refused under its key, so the next one there is a new attempt. The draft
                // lets go of an attempt that ended without a Session, also one the computer refused after it was ready.
                const letGo = acquisition === retained && retained.managedId !== undefined && !warmed
                    && current.launchUserAttemptId?.trim() !== retained.requestId;
                if (startsOnly?.refused || letGo) {
                    if (launchUserAttemptIdForCurrentIntentRef.current === acquisition.requestId) {
                        invalidatedLaunchUserAttemptIdRef.current = acquisition.requestId;
                        launchUserAttemptIdForCurrentIntentRef.current = null;
                        current.onLaunchUserAttemptIdChange?.(null);
                    }
                } else {
                    if (invalidatedLaunchUserAttemptIdRef.current !== acquisition.requestId) managedStartAttemptId = acquisition.requestId;
                    current.onLaunchUserAttemptIdChange?.(acquisition.requestId);
                }
                const cancels = cancelled.signal.aborted;
                if (!cancels && !createsMachineOnly && !acquisition.managedId && !submitted.authoringDraft) {
                    progress({ kind: 'failed', code: 'managed_continuation_unavailable' });
                    reportAfterCreatedSettlement({ status: 'rejected' });
                    return;
                }
                const asksAgain = !createsMachineOnly && !acquisition.managedId && lastSent?.requestId === acquisition.requestId;
                // The person makes this computer for this Agent, so making it is the yes to installing it there.
                if (!createsMachineOnly && readVendorRecipeAgent()) agentInstallConsent = { vendorRecipe: true };
                const canPrepareStart = !cancels && !createsMachineOnly && !acquisition.managedId && !asksAgain;
                const modelSelection = submitted.authoringDraft?.modelSelection;
                const providerConnectionId = modelSelection && readSessionModelSelectionProviderConnectionId(modelSelection);
                // The App can set the person's ordinary Machine switch after enrollment and before sending Start.
                const presetOrigin = managedDraft.presetOrigin;
                const ownPresetProvider = presetOrigin && providerConnectionId && !presetOrigin.teamAcquireDelegated
                    && !isPresetControllerForeign(scope, presetOrigin) ? providerConnectionId : null;
                const usesJustWarmedMachine = acquisition === warmed?.acquisition;
                const providerNeedsMachineGrant = !opts.managedMachineSetupRecovery && (canPrepareStart
                    || usesJustWarmedMachine && !cancels && !createsMachineOnly) && ownPresetProvider !== null
                    && await firstSessionProviderNeedsMachineGrant(account, ownPresetProvider, cancellation.signal);
                if (!isCurrent()) return;
                const appStartsAfterEnrollment = canPrepareStart && (beforeFirstMessage || (presetOrigin !== undefined
                    && (providerNeedsMachineGrant || presetOrigin.homeFunding !== undefined
                        || await readStartsWithoutAccountKey(scope, presetOrigin, cancellation.signal))));
                if ((appStartsAfterEnrollment || usesJustWarmedMachine) && providerNeedsMachineGrant && ownPresetProvider
                    && !acquisition.firstSessionProvider) {
                    acquisition = { ...acquisition, firstSessionProvider: { connectionId: ownPresetProvider, machineSwitchDecided: false } };
                    managedAcquisitionRef.current = acquisition;
                    current.onManagedMachineAcquisitionChange(acquisition);
                }
                const preparesStart = canPrepareStart && !appStartsAfterEnrollment;
                const preparedOrganizationPlacement = preparesStart ? await prepareNewSessionSpaceMembership({
                    spaceMembership: submitted.spaceMembership,
                    organizationPlacement: submitted.authoringDraft?.organizationPlacement ?? { folderId: null, tagIds: [] },
                    scope, signal: cancellation.signal,
                }) : submitted.authoringDraft?.organizationPlacement ?? { folderId: null, tagIds: [] };
                if (!isCurrent()) return;
                if (canPrepareStart && submittedInstructionsDraft && !cancelled.signal.aborted) {
                    await prepareSubmittedInstructions();
                    if (!isCurrent()) return;
                }
                const configurationUpdatedAtMs = submitted.authoringDraft?.permissionModeUpdatedAt ?? nowServerMs();
                if (preparesStart && !cancelled.signal.aborted && submitted.authoringDraft) {
                    keepSentAgentStart({ requestId: acquisition.requestId, signature: admittedIntent.signature, sentRequest: {},
                        agentStart: buildManagedAcquireAgentStartV1FromAuthoringDraft({
                            draft: { ...submitted.authoringDraft, organizationPlacement: preparedOrganizationPlacement,
                                // The new computer has no memory of the Agent shown here, so the Start names it.
                                agentTarget: submitted.authoringDraft.agentTarget
                                    ?? (poolSuppliesAgent || (!keepsConfiguredAgent && startDefaultsSupplyAgent(submitted)) ? null
                                        : resolveAgentExecutionTargetForBackendTarget({
                                            backendTarget: submitted.spawnBackendTarget ?? resolveNewSessionOperationalBackendTarget({
                                                backendTarget: submitted.backendTarget ?? { kind: 'backend', backendId: submitted.agentType },
                                                runtimeCarrierAgentId: submitted.runtimeCarrierAgentId,
                                            }),
                                            daemonMergedProjectionInputs: submitted.daemonMergedProjectionInputs,
                                            forNewMachine: true,
                                        })),
                                multiProviderPoolId: launchPoolId,
                                sessionName: submittedSessionName,
                                promptStack: submittedPromptStack, prompt: opts.inputTextOverride ?? '',
                                displayText: opts.inputTextOverride ?? '' },
                            creationKey: buildManualSessionCreationKey(acquisition.requestId),
                            ...(resolveRecordAssociationKey ? {
                                recordAssociationKey: await resolveRecordAssociationKey(scope, cancellation.signal),
                            } : {}),
                            permissionMode: parsePermissionIntentAlias(submitted.permissionMode) ?? 'default',
                            configurationUpdatedAtMs,
                            initialMessage: opts.initialMessage === 'skip' ? null : planFirstText ?? opts.inputTextOverride,
                            initialStructuredInput: opts.initialInputStructuredInput,
                            initialReviewComments: opts.initialInputReviewComments,
                            sourceContext: submitted.sourceContext ?? null,
                            agentInstallConsent,
                            authoringOrigin: submitted.authoringOrigin ?? undefined,
                            sideChatUiRouteV1: embeddedHost?.sideChatUiRouteV1,
                        }) }, captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope: account.accountLifetime.scope,
                        credentialKey: resolveAuthCredentialsScopeKey(account.credentials) }));
                    if (!isCurrent()) return;
                }
                const sentAgentStart = sentAgentStartRef.current;
                // Once its computer exists, the request that made it is never sent again.
                const agentStart = !acquisition.managedId && sentAgentStart?.requestId === acquisition.requestId
                    ? sentAgentStart.agentStart : undefined;
                if (asksAgain && agentStart) {
                    submittedPromptStack = agentStart.promptStack;
                    submittedInstructionsPrepared = true;
                }
                keepsEditedDraft = agentStart !== undefined && sentAgentStart?.signature !== admittedIntent.signature;
                // Creation can outlive the App. Save the draft and acquisition before sending the request.
                if ((agentStart || appStartsAfterEnrollment || usesJustWarmedMachine && acquisition.firstSessionProvider) && !keepsEditedDraft && submitted.draftScope && submitted.draftId) {
                    submitted.flushComposerInput?.();
                    submitted.flushAuthoringDraft?.();
                    if (agentStart) {
                        // A Start built now under a kept id sends what the draft holds now.
                        if (preparesStart) releaseNewSessionDraftLaunchAttempt({ scope: submitted.draftScope, draftId: submitted.draftId,
                            launchUserAttemptId: acquisition.requestId });
                        captureNewSessionDraftLaunchCurrentness({ scope: submitted.draftScope, draftId: submitted.draftId,
                            launchUserAttemptId: acquisition.requestId, configurationUpdatedAtMs });
                    }
                    // Await local custody before admitting work that can outlive this page.
                    // The repository reports a failed save on the draft. The requested start still proceeds.
                    await flushSessionDraftLocally({ scope: submitted.draftScope,
                        address: { kind: 'newSession', draftId: submitted.draftId } }).catch(() => {});
                    if (!isCurrent()) return;
                }
                const result = await runManagedMachineCreation({
                    draft: managedDraft, scope, signal: cancellation.signal, isCurrent, cancelRequested: cancelled.signal,
                    // A creation that is over has nothing left to wait for.
                    acquisition: startsOnly ? { ...acquisition, operation: undefined } : acquisition,
                    teamCredentialPresentation: current.teamCredentialPresentation,
                    ...(agentStart ? { agentStart, sentRequest: sentAgentStart!.sentRequest } : {}),
                    retryInstallation: installsAgain,
                    setupRecovery: opts.managedMachineSetupRecovery,
                    reviewDelete: (census, machine) => confirmManagedMachineDeleteReview(managedDraft, scope, census, machine),
                    onAcquisitionChange: value => {
                        managedAcquisitionRef.current = value;
                        if (mountedRef.current && isCurrent()) submitted.onManagedMachineAcquisitionChange?.(value);
                    }, onProgress: progress, onApprovalPending,
                });
                managedCancelRef.current = null;
                if (isCurrent() && result.kind === 'delete_requested') {
                    presentDeletedManagedMachine(managedDraft, result.managedId);
                    // The composer now shown holds the draft; it reads from the row that the computer goes.
                    if (!mountedRef.current) { reportAfterCreatedSettlement({ status: 'rejected' }); return; }
                    // Ordinary Delete owns the resource; retire only this composer's existing continuation.
                    retireAttempt(acquisition.requestId);
                    submitted.onManagedMachineDeleteRequested?.();
                    const replacement = replacementAfterDeleteRef.current;
                    replacementAfterDeleteRef.current = null;
                    replacement?.();
                    reportAfterCreatedSettlement({ status: 'rejected' });
                    return;
                }
                if (!isCurrent() || result.kind !== 'enrolled') {
                    if (mountedRef.current && isCurrent() && result.kind === 'failed' && result.agentStartFailure) {
                        const { machineId, agentId } = result.agentStartFailure;
                        const machine = resolveServerScopedMachine(storage.getState(), scope.serverId, machineId);
                        presentMachineAgentStartRefusal({
                            code: result.code,
                            installFailureCode: readMachineAgentInstallFailureCode(result.agentStartFailure.failure),
                            agentTitle: resolveAgentCatalogProjection(agentId, { enabledAgentIds: [] }).title,
                            machineName: machine ? getMachineSentenceName(machine) : readManagedMachineSelectionName(managedDraft) ?? t('managedMachines.picker.newMachine'),
                            setupOwnerName: !machine ? null
                                : machine.access?.role === 'use' ? machine.access.custodian.displayName?.trim() || null : undefined,
                            setupTarget: hostSpawnExecutorRef.current ? null : { machineId, serverId: scope.serverId },
                            openSetup: href => submitted.router.push(href as never),
                        });
                    }
                    reportAfterCreatedSettlement({ status: 'rejected' });
                    return;
                }
                if (cancelled.signal.aborted) {
                    Modal.alert(t('managedMachines.creation.startedTooLateTitle'), t('managedMachines.creation.startedTooLateBody'));
                    if (deletesManagedMachine || !mountedRef.current) {
                        opensStartedSessionRef.current = mountedRef.current;
                        reportAfterCreatedSettlement({ status: 'rejected' });
                        return;
                    }
                }
                managedCreation = { homeId: result.machine.homeId, managedId: result.machine.id,
                    controller: result.machine.controller };
                foregroundCreationSetup = result.foregroundCreationSetup;
                managedProjectFiles = result.projectFiles;
                managedAgentUpdate = result.agentUpdate;
                managedChildSessionId = result.childSessionId;
                // A computer prepared before Send was never asked for a Session.
                if (startsOnly && !startsOnly.refused && !usesJustWarmedMachine && !managedChildSessionId && !createsMachineOnly) {
                    managedChildSessionId = await findManualSessionCreation(account, acquisition.requestId) ?? undefined;
                    if (!isCurrent()) return;
                }
                if (managedChildSessionId && !agentStart) {
                    reopensManagedSession = true;
                    const { draftScope, draftId } = submitted;
                    const requestId = acquisition.requestId;
                    if (draftScope && draftId && readSessionDraftLaunchCurrentness({
                        scope: draftScope, address: { kind: 'newSession', draftId }, userAttemptId: requestId,
                    })) {
                        // Settle the first Send against the revisions stored before it left this device.
                        recoveredManagedStart = { scope: draftScope, draftId, requestId };
                        managedStartAttemptId = requestId;
                    } else if (lastSent?.signature !== admittedIntent.signature) {
                        // That Session got what was sent then. This draft may hold more, so it stays, ready for a new start.
                        keepsEditedDraft = true;
                        managedAcquisitionRef.current = null;
                        current.onManagedMachineAcquisitionChange?.(null);
                    }
                }
                if (createsMachineOnly) {
                    await onManagedMachineEnrolled(result.machine.enrolledMachineId, cancellation.signal, { waitForAgent: false });
                    return;
                }
                // Its Session exists already, so nothing has to be read from the computer first.
                const hasSession = managedChildSessionId !== undefined;
                const asleep = hasSession || resolveManagedMachineRuntimeV1(result.machine, result.machine.enrolledMachineId).state !== null;
                const away = await onManagedMachineEnrolled(result.machine.enrolledMachineId, cancellation.signal,
                    { asleep, joinedEarlier: startsOnly !== null }) === 'away';
                const enrolled = latestParamsRef.current;
                if (!isCurrent() || enrolled.selectedMachineId !== result.machine.enrolledMachineId
                    || enrolled.selectedMachine?.id !== result.machine.enrolledMachineId || !asleep && !away && !enrolled.daemonMergedProjectionInputs) {
                    progress({ kind: 'failed', code: 'enrolled_target_not_ready' });
                    reportAfterCreatedSettlement({ status: 'rejected' });
                    return;
                }
                const firstSessionProvider = acquisition.firstSessionProvider;
                if (!opts.managedMachineSetupRecovery && !hasSession && firstSessionProvider
                    && firstSessionProvider.connectionId === ownPresetProvider && !firstSessionProvider.machineSwitchDecided) {
                    const decided = await enableFirstSessionProviderOnNewMachine({
                        account, approval: { scope, signal: cancellation.signal, onApprovalPending },
                        connectionId: firstSessionProvider.connectionId, freshCreationRequestId: acquisition.requestId, machine: result.machine,
                    });
                    if (!isCurrent()) return;
                    const accepted = managedAcquisitionRef.current;
                    if (decided && accepted?.requestId === acquisition.requestId) {
                        const next = { ...accepted, firstSessionProvider: { ...firstSessionProvider, machineSwitchDecided: true } };
                        managedAcquisitionRef.current = next;
                        submitted.onManagedMachineAcquisitionChange?.(next);
                        if (submitted.draftScope && submitted.draftId) await flushSessionDraftLocally({ scope: submitted.draftScope,
                            address: { kind: 'newSession', draftId: submitted.draftId } }).catch(() => {});
                        if (!isCurrent()) return;
                    }
                }
                // Not ready: the Home looks at it and wakes it for this start, or says why it can't.
                if (!hasSession && (asleep || away)) progress({ kind: 'idle' });
                // The submitted authoring values stay in ordinary custody; only
                // the actual enrolled Machine's runtime observations are refreshed.
                current = { ...submitted,
                    selectedMachineId: enrolled.selectedMachineId, selectedMachine: enrolled.selectedMachine,
                    // The Agent was chosen from what the submission read; a sleeping computer adds nothing to it.
                    daemonMergedProjectionInputs: enrolled.daemonMergedProjectionInputs ?? submitted.daemonMergedProjectionInputs,
                    machineEnvPresence: enrolled.machineEnvPresence, selectedMachineCapabilities: enrolled.selectedMachineCapabilities,
                    pluginSettings: enrolled.pluginSettings, pluginSettingsReadiness: enrolled.pluginSettingsReadiness,
                    ...(submitted.authoringDraft && enrolled.authoringDraft ? { authoringDraft: {
                        ...submitted.authoringDraft, executionTarget: enrolled.authoringDraft.executionTarget,
                    } } : {}),
                };
                const afterCreated = reopensManagedSession && opts.deferAcceptedDraftClearToDocument ? undefined : opts.afterCreated;
                let bindingSettled = false;
                accountRetainedForBinding = true;
                opts = { ...opts, afterCreated: async created => {
                    if (bindingSettled) { await afterCreated?.(created); return; }
                    const selected = latestParamsRef.current.managedMachineSelection;
                    if (!selected || !isCurrent()) throw new Error('continuation_retired');
                    const binding = await bindNewManagedMachineCreationScope({ draft: selected, machine: result.machine,
                        source: { kind: 'session', sessionId: created.sessionId }, scope,
                        signal: cancellation.signal, isCurrent, onApprovalPending });
                    if (binding.kind === 'incomplete') {
                        progress({ kind: 'failed', code: binding.code, managedId: result.machine.id });
                        throw Object.assign(new Error(binding.code), { code: binding.code });
                    }
                    // Owner-only archive automation is an unavailable choice:
                    // the accepted Session/resource still succeeds with Keep.
                    // Only genuine failed/unknown FIN writes fail the follow-up.
                    bindingSettled = true;
                    releaseAccount();
                    await afterCreated?.(created);
                } };
            } catch (error) {
                if (error instanceof NewSessionInstructionsPreparationError) {
                    if (isCurrent() && !cancelled.signal.aborted) alertActionFailure({
                        ...startFailureTitle(error.code), reason: t('bots.create.documentFailed'), code: error.code,
                    });
                } else {
                    progress(managedCreationThrownFailure(error));
                }
                reportAfterCreatedSettlement({ status: 'rejected' });
                return;
            } finally {
                const wasPreparingPreset = managedCancelRef.current === cancellation;
                if (managedCancelRef.current === cancelled || wasPreparingPreset) managedCancelRef.current = null;
                if (!accountRetainedForBinding) releaseAccount();
                createInFlightRef.current = false;
                submitted.setIsCreating(false);
                if (wasPreparingPreset && mountedRef.current) setPreparingManagedPreset(false);
                if (finishPresetPreparation && (!mountedRef.current || cancellation.signal.aborted || !finishPresetPreparation())) {
                    reportAfterCreatedSettlement({ status: 'rejected' });
                }
            }
        }
        const authoringOriginLifetime = current.authoringOrigin ? captureActiveServerAccountScopeLifetime() : null;
        if (current.authoringOrigin && (
            !authoringOriginLifetime?.isCurrent()
            || !current.draftScope
            || !areServerAccountScopesEqual(authoringOriginLifetime.scope, current.draftScope)
        )) {
            tell(t('common.error'), t('errors.errorWithCode', { message: t('newSession.draftScopeChanged'), code: 'action_account_scope_changed' }));
            reportAfterCreatedSettlement({ status: 'rejected' });
            return;
        }
        if (!canCreateSessionWithInitialAccess(current.authoringDraft?.access, collaborationAvailabilityRef.current)) {
            tell(t('common.error'), t('session.collaboration.accessUnavailableReason'));
            reportAfterCreatedSettlement({ status: 'rejected' });
            return;
        }
        const staticAgentId = resolveStaticAgentId(current);
        const spawnBehaviorAgentId = poolSuppliesAgent ? null : resolveNewSessionBehaviorAgentId(current);
        const selectedMachineId = current.selectedMachineId;
        if (current.authoringDraft?.executionTarget?.kind === 'temporary_computer') {
            if (
                current.authoringDraft.automation != null
                || !current.temporaryComputerLaunch
                || !opts?.temporaryComputerSubmission
                || !opts.afterCreated
            ) {
                tell(t('common.error'), t('errors.errorWithCode', { message: t('newSession.temporaryComputerNotReady'), code: 'runner_creator_submission_unavailable' }));
                reportAfterCreatedSettlement({ status: 'rejected' });
                return;
            }
            createInFlightRef.current = true;
            current.setIsCreating(true);
            try {
                const resolvedTargetServerId = resolveNewSessionLaunchTargetServerId(current);
                if (!resolvedTargetServerId) throw new Error('runner_creator_server_unavailable');
                const sourceDraftScope = current.draftScope;
                const capturedTargetScope = current.temporaryComputerTargetScope;
                if (!sourceDraftScope || !capturedTargetScope
                    || !areServerProfileIdentifiersEquivalent(capturedTargetScope.serverId, resolvedTargetServerId)) {
                    throw new Error('runner_creator_target_scope_unavailable');
                }
                const capturedDraftId = current.draftId;
                if (!capturedDraftId) throw new Error('runner_creator_draft_unavailable');
                if (!await waitingMessagesLeftSource()) {
                    reportAfterCreatedSettlement({ status: 'rejected' });
                    return;
                }
                await prepareSubmittedInstructions();
                if (!current.prepareTemporaryComputerLaunchDraft) {
                    if (!areServerAccountScopesEqual(sourceDraftScope, capturedTargetScope)) {
                        throw new Error('runner_creator_draft_move_unavailable');
                    }
                } else {
                    await current.prepareTemporaryComputerLaunchDraft({
                        sourceScope: sourceDraftScope,
                        targetScope: capturedTargetScope,
                        draftId: capturedDraftId,
                    });
                }
                const capturedDraftScope = capturedTargetScope;
                const presentationAccountLifetime = captureActiveServerAccountScopeLifetime();
                const submittedDraftCurrentness = captureNewSessionDraftWorkflowCurrentness({
                    scope: capturedDraftScope,
                    draftId: capturedDraftId,
                });
                let launchAttempt = createNewSessionLaunchAttempt({
                    prompt: opts.temporaryComputerSubmission.composer.text,
                    displayText: opts.temporaryComputerSubmission.composer.text,
                    scopeKey: `temporary-computer:${capturedTargetScope.serverId}:${capturedTargetScope.accountId}:${current.draftId ?? 'unsaved'}`,
                    attemptId: launchUserAttemptIdForCurrentIntentRef.current,
                    configurationUpdatedAtMs: nowServerMs(),
                    meta: null,
                });
                let createdSessionCompletion: ReturnType<typeof createCreatedNewSessionCompletion> | null = null;
                let createdSessionId: string | null = null;
                let verifiedUploadedAttachments: readonly IssuedUploadedAttachment[] | null = null;
                const ensureCreatedSessionCompletion = (sessionId: string) => {
                    if (createdSessionId !== null && createdSessionId !== sessionId) {
                        throw new Error('runner_creator_materialized_session_changed');
                    }
                    if (createdSessionId === null) {
                        createdSessionId = sessionId;
                        launchAttempt = markNewSessionLaunchAttemptCreated(launchAttempt, { createdSessionId: sessionId });
                        submittedLaunch.attempt(launchAttempt);
                    }
                    createdSessionCompletion ??= createCreatedNewSessionCompletion({
                        ...(current.authoringOrigin || opts.afterCreated
                            ? { followUp: async (): Promise<void> => {
                                if (verifiedUploadedAttachments === null) {
                                    throw new Error('runner_creator_attachments_not_verified');
                                }
                                const preuploadedAttachments = verifiedUploadedAttachments;
                                if (current.authoringOrigin) {
                                    await persistCreatedSessionAuthoringOrigin({
                                        sessionId,
                                        serverId: capturedTargetScope.serverId,
                                        origin: current.authoringOrigin,
                                        // Runner activation does not carry the ordinary Machine spawn input.
                                        originPersistence: 'legacy-checkpoint',
                                        shouldContinue: () => authoringOriginLifetime?.isCurrent() === true,
                                        updateSessionMetadataWithRetry: sync.patchSessionMetadataWithRetry,
                                    });
                                }
                                await runWithHomeCredentialRequestSignal(capturedTargetScope.serverId, async signal => {
                                    const settleSeededAction = () => runSeededPostCreateAction({
                                        scope: capturedTargetScope, sessionId, requestId: launchAttempt.attemptId,
                                        firstInputId: launchAttempt.firstTurnLocalId, signal, alert: Modal.alert,
                                    }, capturedDraftScope);
                                    const prerequisite = beforeFirstMessage ? await settleSeededAction() : undefined;
                                    await opts.afterCreated?.({
                                        taskTakeReceipt: prerequisite?.receipt,
                                        planFirstText,
                                        sessionId,
                                        sessionTarget: { ...capturedTargetScope, sessionId },
                                        effectiveSpawnServerId: resolvedTargetServerId,
                                        launchAttempt,
                                        preuploadedAttachments,
                                        signal,
                                        ...(linkAcceptedSuggestion ? { onFirstTurnAccepted: () => linkAcceptedSuggestion(capturedTargetScope.serverId, sessionId) } : {}),
                                    });
                                    if (!beforeFirstMessage) await settleSeededAction();
                                });
                            } }
                            : {}),
                        present: () => presentCreatedNewSession({
                            sessionId,
                            serverId: capturedTargetScope.serverId,
                            accountId: capturedTargetScope.accountId,
                            requestId: launchAttempt.attemptId,
                            router: current.router,
                            isStillActive: () => mountedRef.current
                                && presentationAccountLifetime?.isCurrent() === true
                                && launchAttemptRef.current?.attemptId === launchAttempt.attemptId,
                        }),
                        ...(capturedDraftScope && capturedDraftId
                            ? { clearCapturedDraft: async () => {
                                if (mountedRef.current && !opts.deferAcceptedDraftClearToDocument) current.disableDraftPersistence?.();
                                await clearCapturedNewSessionDraftAfterLaunch({
                                    scope: capturedDraftScope,
                                    draftId: capturedDraftId,
                                    launchUserAttemptId: launchAttempt.attemptId,
                                });
                            } }
                            : {}),
                    });
                    return createdSessionCompletion;
                };
                captureNewSessionDraftLaunchCurrentness({
                    scope: capturedDraftScope,
                    draftId: capturedDraftId,
                    launchUserAttemptId: launchAttempt.attemptId,
                    currentness: submittedDraftCurrentness,
                });
                submittedLaunch.attempt(launchAttempt);
                current.requireConnectedAccountDefaultsReady?.();
                const temporarySubmission = opts.temporaryComputerSubmission;
                await current.temporaryComputerLaunch(planFirstModeId && planFirstText !== undefined ? {
                    ...temporarySubmission,
                    startModeId: planFirstModeId,
                    composer: { ...temporarySubmission.composer, text: planFirstText },
                } : temporarySubmission, {
                    attachmentMessageLocalId: launchAttempt.attachmentMessageLocalId,
                    firstTurnLocalId: launchAttempt.firstTurnLocalId,
                    present: async (sessionId) => {
                        await ensureCreatedSessionCompletion(sessionId).present();
                    },
                    complete: async (sessionId, uploaded) => {
                        try {
                            const completion = ensureCreatedSessionCompletion(sessionId);
                            verifiedUploadedAttachments = uploaded;
                            // Presentation may already have completed before a slow transfer;
                            // an idempotent retry never opens the Session twice.
                            await completion.present();
                            await completion.complete();
                            launchAttempt = markNewSessionLaunchAttemptComplete(launchAttempt);
                            submittedLaunch.attempt(null);
                            reportAfterCreatedSettlement({ status: 'accepted', sessionId });
                        } catch (error) {
                            launchAttempt = markNewSessionLaunchAttemptFailed(launchAttempt, {
                                phase: error instanceof CreatedNewSessionCompletionError && error.stage === 'follow_up'
                                    ? 'uploading_attachments'
                                    : 'created',
                                error,
                                retryable: true,
                            });
                            submittedLaunch.attempt(launchAttempt);
                            throw error;
                        }
                    },
                    reject: () => reportAfterCreatedSettlement({ status: 'rejected' }),
                });
                // The canonical draft remains visible until materialization; there is no
                // Session to settle or clear yet.
            } catch (error) {
                const failure = normalizeActionExecutorThrownError(error);
                tell(t('common.error'), t('errors.errorWithCode', { message: getErrorMessage(error instanceof Error ? error : failure.error), code: failure.errorCode }));
                reportAfterCreatedSettlement({ status: 'rejected', errorCode: failure.errorCode, failure: { ok: false, ...failure } });
            } finally {
                createInFlightRef.current = false;
                current.setIsCreating(false);
            }
            return;
        }
        const homeCloudDraft = !hostSpawnExecutorRef.current && selectsHomeCloudSession({
            draft: current.authoringDraft,
            selectedMachineId,
            managedMachineSelection: current.managedMachineSelection,
            hostBoundMachineId: hostCreationProfileRef.current?.machineId,
        }) ? current.authoringDraft : null;
        if (current.reviewHandover && (hostSpawnExecutorRef.current || current.executeBotTemplateStart
            || beforeFirstMessage || (homeCloudDraft && opts?.homePictureDrafts?.length))) {
            reportAfterCreatedSettlement({ status: 'rejected' });
            Modal.alert(t('common.error'), resolveSessionSpawnNewActionFailureMessage({
                ok: false, errorCode: 'unsupported_operation', error: 'unsupported_operation', effectAttempted: false,
            }));
            return;
        }
        if (opts?.homePictureDrafts?.length && !homeCloudDraft) {
            reportAfterCreatedSettlement({ status: 'rejected' });
            Modal.alert(t('common.error'), t('files.transfers.uploadUnavailable'));
            return;
        }
        const launchesWithoutFolder = Boolean(homeCloudDraft) || (current.directoryKind ?? 'path') !== 'path';
        const requestedPath = typeof current.getRequestedPath === 'function' && !launchesWithoutFolder
            ? current.getRequestedPath()
            : current.selectedPath;
        const effectiveSelectedPath = readWorkspacePathSpellingV1(
            typeof requestedPath === 'string' ? requestedPath : current.selectedPath,
        ) ?? '';
        const usesHostBoundMachine = Boolean(hostSpawnExecutorRef.current) && isHostBoundNewSessionMachine({
            selectedMachineId,
            directoryKind: current.directoryKind,
            hostBoundMachineId: hostCreationProfileRef.current?.machineId,
        });
        if (!homeCloudDraft && (!selectedMachineId
            || (!usesHostBoundMachine && current.selectedMachine?.id !== selectedMachineId))) {
            tell(t('common.error'), t('newSession.noMachineSelected'));
            reportAfterCreatedSettlement({ status: 'rejected' });
            return;
        }
        if (!launchesWithoutFolder && effectiveSelectedPath.length === 0) {
            tell(t('common.error'), t('newSession.noPathSelected'));
            reportAfterCreatedSettlement({ status: 'rejected' });
            return;
        }

        lastCreateOptionsRef.current = opts;
        setLaunchFailure(null);
        createInFlightRef.current = true;
        current.setIsCreating(true);
        // Capture the submitted launch before preparation; automatic handoff waits for acceptance.
        backgroundableLaunchInFlightRef.current = isNewSessionLaunchBackgroundable(current, embeddedHost, hostSpawnExecutorRef.current);
        const afterSend = resolveNewSessionAfterSend({
            configured: storage.getState().settings.newSessionAfterSendV1,
            requested: opts?.afterSend ?? draftAfterSend,
            docked: embeddedHost?.kind === 'docked',
            continuation: current.sourceContext?.continuation,
            backgroundable: backgroundableLaunchInFlightRef.current,
        });
        const opensDestination = embeddedHost?.kind === 'docked' && backgroundableLaunchInFlightRef.current && afterSend === 'open';
        const handOffAdmittedLaunch = () => {
            if (afterSend !== 'startAnother' || launchOutlivesSurfaceRef.current) return;
            handOffLaunchToBackground();
            current.onStartAnother?.();
        };
        let backgroundLaunchSettled = false;
        // Set once this launch opened its committed Session: from then on the Session itself (its
        // start-failure banner and first message) says why it did not start, so no dialog repeats it.
        let presentedSessionHref: string | null = null;
        const botStartIntent = current.authoringDraft?.initialSessionFacts?.bot ? readLaunchIntent(current) : null;
        const showBotStartRefusal = (failure: Parameters<typeof alertActionFailure>[0], retryable: boolean): boolean => {
            if (botStartIntent === null || launchOutlivesSurfaceRef.current || presentedSessionHref || !mountedRef.current) return false;
            const scopeKey = buildLaunchErrorScopeKey(current, undefined, 'botStart');
            const latest = latestParamsRef.current;
            if (scopeKey === buildLaunchErrorScopeKey(latest, undefined, 'botStart') && botStartIntent === readLaunchIntent(latest)) {
                setLaunchFailure({ kind: 'botStart', failure: readableActionFailure(failure), retryable, intent: botStartIntent, scopeKey,
                    setting: readRefusedStartSetting(launchRefusal?.failure) });
            }
            return true;
        };
        // While the launch has a surface it speaks there; once handed off it reports to the composer's line
        // and never interrupts the next prompt. The draft keeps the text either way.
        const reportBackgroundFailure = (title: string, message?: string) => newSessionBackgroundLaunches.failed(
            message ?? title, current.draftId ?? null, presentedSessionHref, undefined,
            message === undefined || title === t('common.error') ? undefined : title);
        const launchDialogs = {
            alert: ((title: string, message?: string, buttons?: Parameters<typeof Modal.alert>[2]) => {
                if (!launchOutlivesSurfaceRef.current) { if (!presentedSessionHref) tell(title, message, buttons); return; }
                backgroundLaunchSettled = true;
                reportBackgroundFailure(title, message);
            }) as typeof Modal.alert,
            confirm: ((title: string, message?: string, options?: Parameters<typeof Modal.confirm>[2]) => {
                if (!launchOutlivesSurfaceRef.current) {
                    if (presentedSessionHref) return Promise.resolve(false);
                    return Modal.confirm(title, message, options).then(confirmed => { if (!confirmed) personTold = true; return confirmed; });
                }
                backgroundLaunchSettled = true;
                reportBackgroundFailure(title, message);
                return Promise.resolve(false);
            }) as typeof Modal.confirm,
        };
        // A failed start says why above the composer that still holds the text; a dialog only where that composer has moved on.
        const showStartFailure = (failure: Parameters<typeof alertActionFailure>[0], retryable: boolean,
            poolRecovery?: Pick<AgentSessionStartBlockLine, 'action' | 'secondaryAction'>) => {
            const scopeKey = buildLaunchErrorScopeKey(current, undefined, 'start');
            if (launchOutlivesSurfaceRef.current || presentedSessionHref || !mountedRef.current || failure.code === DEMO_UNAVAILABLE
                || scopeKey !== buildLaunchErrorScopeKey(latestParamsRef.current, undefined, 'start')) {
                alertActionFailure(failure, launchDialogs.alert);
                return;
            }
            setLaunchFailure({ kind: 'start', failure: readableActionFailure(failure), retryable, scopeKey, poolRecovery,
                setting: readRefusedStartSetting(launchRefusal?.failure) });
        };
        const showCreatedSessionPrerequisiteRefusal = (error: unknown): boolean => {
            if (!createdSessionPrerequisiteRefusal || createdSessionPrerequisiteRefusal.failure !== error) return false;
            const { session: { sessionId, serverId, accountId }, failure, reason } = createdSessionPrerequisiteRefusal;
            const recovery = {
                label: t('runs.openSession'),
                onPress: () => {
                    const executor = createLazyDefaultActionExecutor({
                        openSession: (id, options) => {
                            const href = buildScopedSessionRouteHref({
                                sessionId: id, serverId: options?.serverId, query: options?.query,
                            });
                            if (embeddedHost?.onOpenStartedSession) embeddedHost.onOpenStartedSession(href);
                            else current.router.push(href);
                        },
                    });
                    void executor.execute(SESSION_OPEN_ACTION_ID_V1, { sessionId, serverId }, {
                        surface: 'ui', authority: 'present_user', serverId, expectedAccountId: accountId,
                    }).catch(error => ({ ok: false as const, ...normalizeActionExecutorThrownError(error) })).then(result => {
                        if (!result.ok) alertActionFailure({
                            reason: resolveActionExecutionErrorMessage(result, t('common.requestFailed'), { spawnCodePlacement: 'details' }),
                            code: result.errorCode, requestId: result.requestId, failureCause: result.failureCause,
                            context: readSafeFailureDetails(result.details),
                        });
                    });
                },
            };
            if (launchOutlivesSurfaceRef.current) {
                backgroundLaunchSettled = true;
                newSessionBackgroundLaunches.failed(failure.error, current.draftId ?? null, null, recovery);
                return true;
            }
            showStartFailure({
                reason,
                code: failure.errorCode, requestId: failure.requestId, failureCause: failure.failureCause,
                context: readSafeFailureDetails(failure.details),
                recovery,
            }, false);
            return true;
        };
        const launchRouter = {
            replace: (path: unknown, options?: Record<string, unknown>) => {
                if (launchOutlivesSurfaceRef.current) {
                    backgroundLaunchSettled = true;
                    newSessionBackgroundLaunches.started(String(path));
                    return;
                }
                current.router.replace(path as never, { ...options, ...(opensDestination ? { opensDestination: true } : {}) } as never);
            },
        };
        let settlementOwnedByCanonicalOperation = false;
        let launchRefusal: Extract<NewSessionAfterCreatedSettlement, { status: 'rejected' }> | undefined;
        let disposeOrdinaryDraftLifetime: (() => void) | undefined;
        // Settles a first message this launch presented at commit, on every exit (the `finally` below).
        let settlePresentedFirstTurnOnExit: (() => void) | undefined;
        let capturedOrdinarySourceAccount: LazyActionAccountContext | undefined;
        let capturedOrdinaryTargetAccount: LazyActionAccountContext | undefined;
        let sourceDraftLifetime: ServerAccountScopeLifetime | undefined;
        let targetLaunchLifetime: ServerAccountScopeLifetime | undefined;
        let submittedDraftCurrentness: ReturnType<typeof captureNewSessionDraftWorkflowCurrentness> | null = null;
        const clearCompletedDraft = async (launchUserAttemptId?: string): Promise<void> => {
            if (!current.draftScope || !current.draftId) return;
            if (opts?.submittedComposerCurrentness && launchUserAttemptId && hasNewSessionComposerEditsSinceSubmission({
                scope: current.draftScope, draftId: current.draftId, submitted: opts.submittedComposerCurrentness,
            })) {
                releaseNewSessionDraftLaunchAttempt({ scope: current.draftScope, draftId: current.draftId, launchUserAttemptId });
                return;
            }
            if (keepsEditedDraft && launchUserAttemptId) releaseNewSessionDraftLaunchAttempt({
                scope: current.draftScope, draftId: current.draftId, launchUserAttemptId });
            await clearCapturedNewSessionDraftAfterLaunch({
                scope: current.draftScope,
                draftId: current.draftId,
                currentness: submittedDraftCurrentness,
                launchUserAttemptId,
            });
        };

        try {
            // Autosave may still hold a debounced selection snapshot. Commit
            // exactly what Send admitted before any asynchronous handoff or
            // capture, so reopening and clearing refer to that same authoring.
            if (!await waitingMessagesLeftSource()) {
                reportAfterCreatedSettlement({ status: 'rejected' });
                current.setIsCreating(false);
                return;
            }
            current.flushComposerInput?.();
            current.flushAuthoringDraft?.();
            const submittedIntent = admitLaunchIntent();
            const sourceDraft = current.draftScope && current.draftId
                ? getSessionDraftSnapshot(current.draftScope, { kind: 'newSession', draftId: current.draftId })
                : null;
            const sourceDraftExisted = sourceDraft !== null;
            const seededDraft = current.draftScope && current.draftId
                ? readNewSessionDraftFromRepository({ scope: current.draftScope, draftId: current.draftId })
                : undefined;
            const sessionCreationReview = seededDraft?.creationReview;
            const postCreateAction = seededDraft?.postCreateAction;
            const createdDestination = postCreateAction && 'intent' in postCreateAction ? postCreateAction.intent.destination : undefined;
            const hasSeededPostCreateAction = sourceDraft?.localSupplement.newSessionLocalState?.postCreateAction !== undefined;
            // Files need this page to upload them: keep the composer and its Retry until they and the first turn are through.
            const waitsForComposerFollowUp = hasSeededPostCreateAction
                || Boolean(opts?.afterCreated && opts.temporaryComputerSubmission?.attachmentDrafts.length);
            const handOffBeforeFollowUp = waitsForComposerFollowUp ? undefined : handOffAdmittedLaunch;
            submittedDraftCurrentness = current.draftScope && current.draftId && !keepsEditedDraft && !recoveredManagedStart
                ? captureNewSessionDraftWorkflowCurrentness({
                    scope: current.draftScope,
                    draftId: current.draftId,
                    submittedComposerCurrentness: opts?.submittedComposerCurrentness,
                })
                : null;
            const resolvedTargetServerId = resolveNewSessionLaunchTargetServerId(current);
            if (!resolvedTargetServerId) {
                launchDialogs.alert(t('common.error'), t('errors.errorWithCode', { message: t('newSession.targetHomeUnavailable'), code: 'session_target_home_unavailable' }));
                current.setIsCreating(false);
                return;
            }
            const sourceDraftCancellation = new AbortController();
            launchAbortRef.current = sourceDraftCancellation;
            if (current.draftScope && !hostSpawnExecutorRef.current) {
                const captured = await captureManualSessionLaunchLifetime(current.draftScope.serverId, sourceDraftCancellation.signal);
                capturedOrdinarySourceAccount = captured.account;
                sourceDraftLifetime = captured.lifetime;
                if (sourceDraftLifetime.scope.accountId !== current.draftScope.accountId) {
                    throw new Error('action_account_scope_changed');
                }
                const sourceDraftRetirement = sourceDraftLifetime.onRetire(() => sourceDraftCancellation.abort());
                disposeOrdinaryDraftLifetime = () => sourceDraftRetirement.dispose();
            }
            // A pre-Session creation host owns its admitted frame credential and
            // grant lifecycle; no UI Account login or Session context exists yet.
            let resolvedExecutionAccountScope = current.targetAccountScope
                && areServerProfileIdentifiersEquivalent(current.targetAccountScope.serverId, resolvedTargetServerId)
                ? current.targetAccountScope
                : current.draftScope && areServerProfileIdentifiersEquivalent(current.draftScope.serverId, resolvedTargetServerId)
                    ? current.draftScope : null;
            if (!resolvedExecutionAccountScope) {
                const captured = await captureManualSessionLaunchLifetime(resolvedTargetServerId, sourceDraftCancellation.signal);
                capturedOrdinaryTargetAccount = captured.account;
                targetLaunchLifetime = captured.lifetime;
                resolvedExecutionAccountScope = targetLaunchLifetime.scope;
            }
            const executionAccountScope = resolvedExecutionAccountScope;
            if (current.reviewHandover && (!current.draftScope || !areServerAccountScopesEqual(current.draftScope, executionAccountScope))) {
                reportAfterCreatedSettlement({ status: 'rejected' });
                Modal.alert(t('common.error'), resolveSessionSpawnNewActionFailureMessage({
                    ok: false, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch', effectAttempted: false,
                }));
                return;
            }
            const launchScopeKey = buildNewSessionLaunchScopeKey({
                machineId: selectedMachineId,
                serverId: resolvedTargetServerId,
                selectedPath: effectiveSelectedPath,
                directoryKind: current.directoryKind,
                selectedMachineMetadata: current.selectedMachine?.metadata,
                selectedProfileId: current.selectedProfileId,
            });
            const resolveCurrentLaunchScopeKey = (): string => {
                const latest = latestParamsRef.current;
                const latestRequestedPath = typeof latest.getRequestedPath === 'function'
                    ? latest.getRequestedPath()
                    : latest.selectedPath;
                const latestEffectiveSelectedPath = readWorkspacePathSpellingV1(
                    typeof latestRequestedPath === 'string' ? latestRequestedPath : latest.selectedPath,
                ) ?? '';
                const latestResolvedTargetServerId = resolveNewSessionLaunchTargetServerId(latest);
                if (!latestResolvedTargetServerId) return 'no-target';
                return buildNewSessionLaunchScopeKey({
                    machineId: latest.selectedMachineId,
                    serverId: latestResolvedTargetServerId,
                    selectedPath: latestEffectiveSelectedPath,
                    directoryKind: latest.directoryKind,
                    // "~" stays the same choice when the computer reports its home folder anew.
                    selectedMachineMetadata: current.selectedMachine?.metadata,
                    selectedProfileId: latest.selectedProfileId,
                });
            };
            // Clearing this launch's own draft empties the form it was read from; nobody chose something else.
            let launchedDraftCleared = false;
            const isLaunchScopeStillCurrent = (): boolean => (
                launchedDraftCleared || resolveCurrentLaunchScopeKey() === launchScopeKey
            );
            const isLaunchScopeStillActive = (): boolean => (
                (mountedRef.current || launchOutlivesSurfaceRef.current) && isLaunchScopeStillCurrent()
            );
            const showHandoverFailure = (attempt: NewSessionLaunchAttempt, reason: string, code: string, retryable: boolean, sessionId?: string) => {
                if (retryable) submittedLaunch.attempt(markNewSessionLaunchAttemptFailed(attempt, { phase: 'spawning', error: reason, retryable: true }));
                else endLaunchAttempt(attempt.attemptId);
                showStartFailure({ reason, code, startsSession: true, ...(sessionId ? { recovery: {
                    label: t('runs.openSession'),
                    onPress: () => {
                        if (isLaunchScopeStillActive()) current.router.push(buildScopedSessionRouteHref({
                            sessionId, serverId: resolvedTargetServerId,
                        }));
                    },
                } } : {}) }, retryable);
            };
            const settleStalePreparation = (): void => {
                if (!mountedRef.current) return;
                const latest = latestParamsRef.current;
                latest.setIsCreating(false);
                if (submittedLaunch.isSubmittedDraftShown()
                    && areServerAccountScopesEqual(current.draftScope, latest.draftScope)) {
                    setLaunchFailure({
                        kind: 'preparation',
                        cause: 'target_changed',
                        scopeKey: buildLaunchErrorScopeKey(latest, undefined, 'preparation'),
                    });
                }
            };
            const sessionPrompt = submittedComposerText;
            const shouldSendInitialMessage = (opts?.initialMessage ?? 'send') !== 'skip';
            const shouldPrepareInitialMessage = shouldSendInitialMessage && sessionPrompt.trim();
            const invocationScope = current.draftScope ?? selectActiveServerAccountScopeForServer(getActiveServerAccountScope(), resolvedTargetServerId);
            // Only a `/token` prompt reads the catalog, so any other launch never waits on it.
            if (!earlyComposerResolution && shouldPrepareInitialMessage && invocationScope && canInvokePromptTemplate(sessionPrompt)) {
                await readCurrentPromptLibraryCatalogValue(invocationScope, 'invocations');
            }
            if (!isLaunchScopeStillActive() || (invocationScope && !areServerAccountScopesEqual(invocationScope,
                latestParamsRef.current.draftScope ?? selectActiveServerAccountScopeForServer(getActiveServerAccountScope(), resolvedTargetServerId)))) {
                settleStalePreparation();
                return;
            }
            const readInitialMessage = () => shouldPrepareInitialMessage
                ? earlyComposerResolution ?? resolveInitialComposerText(sessionPrompt, getPromptLibraryCatalogValue(invocationScope, 'invocations'))
                : null;
            if (homeCloudDraft) {
                const resolvedInitialMessage = readInitialMessage();
                try {
                    const pendingStart = sourceDraft?.localSupplement.launchCurrentnessCapture;
                    const retainedStart = pendingStart?.homePictureStart
                        && areServerAccountScopesEqual(pendingStart.homePictureStart.scope, executionAccountScope) ? pendingStart : undefined;
                    const retainedPictures = retainedStart?.homePictureStart;
                    const selectedPictures = opts?.homePictureDrafts ?? [];
                    const pictureDrafts = retainedPictures
                        ? retainedPictures.sourceIds.flatMap(id => (opts?.heldHomePictureDrafts ?? selectedPictures).filter(draft => draft.id === id))
                        : selectedPictures;
                    const hasInitialPictures = (retainedPictures?.sourceIds.length ?? pictureDrafts.length) > 0;
                    const priorPreparedStart = beforeFirstMessage ? retainedPictures?.privateStart : undefined;
                    const initialMessage = retainedPictures && !retainedPictures.input.deferInitialInput
                        ? retainedPictures.input.initialInput?.text ?? (hasInitialPictures ? '' : null)
                        : resolvedInitialMessage?.kind === 'send' ? resolvedInitialMessage.text : hasInitialPictures ? '' : null;
                    const homeStructuredInput = canArchiveRefusedTaskSession && initialMessage?.trim()
                        && submittedPostCreateAction && 'intent' in submittedPostCreateAction
                        && submittedPostCreateAction.intent.action.pluginId === TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1
                        && submittedPostCreateAction.intent.action.localId === TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1
                        ? projectHomeTaskFirstTurnInput(
                            opts?.initialInputStructuredInput, submittedPostCreateAction.intent.input.entryRef, executionAccountScope.accountId,
                        )
                        : opts?.initialInputStructuredInput;
                    const outsideTask = beforeFirstMessage && submittedPostCreateAction && 'intent' in submittedPostCreateAction
                        && submittedPostCreateAction.intent.action.pluginId === TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1
                        && submittedPostCreateAction.intent.action.localId === TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1
                        && submittedPostCreateAction.intent.input.take !== null
                        && typeof submittedPostCreateAction.intent.input.take === 'object'
                        && 'kind' in submittedPostCreateAction.intent.input.take
                        && submittedPostCreateAction.intent.input.take.kind === 'outside';
                    const currentAttempt = launchAttemptRef.current;
                    let attempt = isNewSessionLaunchAttemptInScope(currentAttempt, launchScopeKey)
                        && (!retainedStart || retainedStart.userAttemptId === currentAttempt.attemptId)
                        ? currentAttempt
                        : createNewSessionLaunchAttempt({
                            prompt: initialMessage ?? '',
                            displayText: initialMessage ?? '',
                            scopeKey: launchScopeKey,
                            attemptId: retainedStart?.userAttemptId ?? launchUserAttemptIdForCurrentIntentRef.current,
                            configurationUpdatedAtMs: retainedStart?.configurationUpdatedAtMs
                                ?? homeCloudDraft.permissionModeUpdatedAt ?? nowServerMs(),
                        });
                    const creationKey = buildManualSessionCreationKey(attempt.attemptId);
                    const plannedFirstTurnLocalId = buildSessionSpawnInitialInputLocalIdV1({ sessionCreationTag: deriveSessionCreationTagV1({
                        callerCreationNamespace: PRESENT_USER_SESSION_CREATION_NAMESPACE, creationKey,
                    }) });
                    const startTask: { taken?: Awaited<ReturnType<typeof runSeededPostCreateAction>>; took: boolean; released?: true } = { took: false };
                    if (retainedPictures?.taskStart) {
                        admittedTaskStartForLaunch = retainedPictures.taskStart.admission;
                        admittedTaskStartProvenance = retainedPictures.taskStart.provenance;
                    }
                    let sessionId = beforeFirstMessage && !priorPreparedStart ? attempt.createdSessionId : null;
                    let createdForThisSend = false;
                    let initialInput: SessionSpawnNewInitialInputDispositionV1 = { status: 'notRequested' };
                    let authoredFirstTurn: NonNullable<ReturnType<typeof buildHomeCloudSessionSpawnFromAuthoringDraft>>['initialInput'];
                    if (!sessionId) {
                        const replayInput = retainedPictures?.input ?? attempt.submittedHomeStart;
                        const authoredStart = !replayInput && (resolvedInitialMessage === null || resolvedInitialMessage.kind === 'send')
                            && !current.authoringOrigin && !current.sourceContext?.continuation && !embeddedHost?.sideChatUiRouteV1
                            ? buildHomeCloudSessionSpawnFromAuthoringDraft({
                                draft: { ...homeCloudDraft, sessionName: submittedSessionName
                                    ?? (beforeFirstMessage && initialMessage ? readFirstMessageTitle(initialMessage)?.title : undefined) },
                                permissionMode: current.permissionMode,
                                configurationUpdatedAtMs: attempt.configurationUpdatedAtMs,
                                creationKey,
                                initialMessage,
                                hasInitialPictures,
                                initialStructuredInput: beforeFirstMessage ? undefined : opts?.initialInputStructuredInput,
                                initialReviewComments: beforeFirstMessage ? undefined : opts?.initialInputReviewComments,
                            })
                            : null;
                        let input = replayInput;
                        if (authoredStart) {
                            const { initialTriggers, ...start } = authoredStart;
                            const firstTriggers = initialTriggers?.length
                                ? await prepareHomeSessionInitialTriggers(initialTriggers, attempt.attemptId, executionAccountScope, sourceDraftCancellation.signal)
                                : undefined;
                            input = { ...start, ...(firstTriggers ? { initialTriggers: firstTriggers } : {}) };
                        }
                        if (!input) {
                            launchDialogs.alert(t('common.error'), t('errors.errorWithCode', {
                                message: t('common.requestFailed'), code: 'invalid_parameters',
                            }));
                            return;
                        }
                        const recordAssociationKey = !replayInput && resolveRecordAssociationKey
                            ? await resolveRecordAssociationKey(executionAccountScope, sourceDraftCancellation.signal) : undefined;
                        const startInput: SessionSpawnNewHomeActionInputV2 & Pick<StrictSessionSpawnNewInput, 'reviewHandover'> = replayInput ?? {
                            ...input,
                            ...(current.reviewHandover ? { reviewHandover: current.reviewHandover } : {}),
                            ...(recordAssociationKey === undefined ? {} : { recordAssociationKey }),
                        };
                        if (!retainedPictures?.taskStart) {
                            const prepared = await prepareComposerTaskStart(
                                { kind: 'git_worktree', displayName: 'session', baseRef: null, automatic: true },
                                executionAccountScope, sourceDraftCancellation.signal,
                            );
                            const base = prepared?.base;
                            // Home's Cloud start has an Agent-owned environment and no Machine checkout.
                            if (base && 'ref' in base) {
                                const refusal = base.predecessor && internalTaskBaseUnavailableV1(base.predecessor);
                                const code = refusal?.reason ?? 'unsupported_operation';
                                throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code, details: refusal });
                            }
                        }
                        authoredFirstTurn = startInput.initialInput;
                        let expectedPictureIds = retainedPictures?.input.homePictureUploadIds;
                        const retainStart = async (replayInput: typeof startInput, privateStart?: 'preparing' | 'submitted') => {
                            if ((!privateStart && retainedPictures) || !current.draftScope || !current.draftId) return;
                            const address = { kind: 'newSession', draftId: current.draftId } as const;
                            if (!retainSessionDraftHomePictureStart({
                                scope: current.draftScope, address, userAttemptId: attempt.attemptId,
                                start: { scope: executionAccountScope, sourceIds: retainedPictures?.sourceIds ?? pictureDrafts.map(draft => draft.id),
                                    input: replayInput, ...(privateStart ? { privateStart } : {}),
                                    ...(admittedTaskStartForLaunch === undefined ? {} : { taskStart: {
                                        admission: admittedTaskStartForLaunch, provenance: admittedTaskStartProvenance,
                                    } }) },
                            })) throw new Error('Session draft changed before Home Start');
                            await flushSessionDraftLocally({ scope: current.draftScope, address });
                        };
                        const homeStartPictureSubmission: HomeSessionPictureSubmission | undefined = hasInitialPictures ? {
                            drafts: pictureDrafts,
                            uploadIds: expectedPictureIds,
                            onUploadIdsChanged: async uploadIds => {
                                if (!uploadIds) return;
                                expectedPictureIds = [...uploadIds];
                                if (!beforeFirstMessage) await retainStart({ ...startInput, homePictureUploadIds: [...uploadIds] });
                            },
                        } : undefined;
                        if (sourceDraftCancellation.signal.aborted
                            || readLaunchIntent(latestParamsRef.current) !== submittedIntent.signature
                            || (sourceDraftExisted && current.draftScope && current.draftId
                                && !getSessionDraftSnapshot(current.draftScope, { kind: 'newSession', draftId: current.draftId }))) return;
                        if (current.draftScope && current.draftId && submittedDraftCurrentness) {
                            captureNewSessionDraftLaunchCurrentness({
                                scope: current.draftScope,
                                draftId: current.draftId,
                                launchUserAttemptId: attempt.attemptId,
                                currentness: submittedDraftCurrentness,
                                configurationUpdatedAtMs: attempt.configurationUpdatedAtMs,
                            });
                            if ((!hasInitialPictures && sourceDraftExisted) || (admittedTaskStartForLaunch !== undefined && !retainedPictures?.taskStart)) {
                                await retainStart(startInput);
                            }
                        }
                        attempt = { ...attempt, submittedHomeStart: startInput };
                        submittedLaunch.attemptId(attempt.attemptId);
                        submittedLaunch.attempt(markNewSessionLaunchAttemptSpawning(attempt));
                        const result = await executeSessionSpawnNewAction(startInput, {
                            surface: 'ui',
                            serverId: resolvedTargetServerId,
                            expectedAccountId: executionAccountScope.accountId,
                            actionRequestId: attempt.attemptId,
                            signal: sourceDraftCancellation.signal,
                            ...(admittedTaskStartForLaunch === undefined ? {} : { admittedTaskStart: admittedTaskStartForLaunch }),
                            ...(admittedTaskStartProvenance === undefined ? {} : { sessionStartBaseProvenance: admittedTaskStartProvenance }),
                        }, homeStartPictureSubmission || beforeFirstMessage ? {
                            execute: createFrontDoorActionExecute(undefined, {
                                homeStartPictureSubmission,
                                homeCloudStartPrerequisite: beforeFirstMessage ? {
                                    priorStart: priorPreparedStart,
                                    authoredInput: homeStructuredInput || outsideTask ? 'structured'
                                        : opts?.initialInputReviewComments ? 'review' : undefined,
                                    retain: retainStart,
                                    releaseAfterRefusal: async () => {
                                        if (await startTask.taken?.releaseStartPrerequisite?.()) startTask.released = true;
                                    },
                                    take: async target => {
                                        startTask.taken = await runSeededPostCreateAction({
                                            scope: executionAccountScope, sessionId: target, requestId: attempt.attemptId,
                                            firstInputId: plannedFirstTurnLocalId, signal: sourceDraftCancellation.signal, alert: launchDialogs.alert,
                                        }, current.draftScope);
                                        startTask.took = true;
                                    },
                                } : undefined,
                            }),
                        } : undefined);
                        if (!isLaunchScopeStillActive() || sourceDraftCancellation.signal.aborted) return;
                        if (!result.ok) {
                            if (startInput.reviewHandover) {
                                const details = readRecord(result.details);
                                showHandoverFailure(attempt, resolveSessionSpawnNewActionFailureMessage(result), result.errorCode,
                                    details.retryReviewHandover !== false && (attempt.status === 'failed_retryable' || result.effectAttempted !== false),
                                    typeof details?.reviewHandoverSessionId === 'string' ? details.reviewHandoverSessionId : undefined);
                                return;
                            }
                            const keepAttempt = isActionOutcomeUnknownErrorCodeV1(result.errorCode)
                                || ((priorPreparedStart || startTask.took) && !startTask.released);
                            if (keepAttempt) {
                                submittedLaunch.attempt(markNewSessionLaunchAttemptFailed(attempt, {
                                    phase: 'spawning', error: result.error, retryable: true,
                                }));
                            } else {
                                endLaunchAttempt(attempt.attemptId);
                            }
                            const baseFailure = readTaskBaseMissingFailure(result.failureCause?.errorCode ?? result.errorCode);
                            if (baseFailure) throw baseFailure;
                            const pictureLabel = homeStartPictureSubmission ? getHomeSessionPictureFailureLabelKey(result.errorCode) : null;
                            const reason = pictureLabel ? t(pictureLabel) : resolveSessionSpawnNewActionFailureMessage(result);
                            const isHeldDraft = () => submittedLaunch.isSubmittedDraftShown()
                                && readLaunchIntent(latestParamsRef.current) === submittedIntent.signature;
                            if (result.errorCode === 'cloud_credential_missing' && isHeldDraft()
                                && current.onHomeCloudConsentRequired?.(executionAccountScope, reason, isHeldDraft)) return;
                            launchDialogs.alert(t('common.error'), reason);
                            return;
                        }
                        sessionId = result.result.sessionId;
                        createdForThisSend = result.result.disposition === 'created' && priorPreparedStart !== 'submitted';
                        initialInput = await confirmNewSessionFirstTurn({ sessionId, authorScope: executionAccountScope,
                            text: startInput.initialInput?.text,
                            expectedHomePictureUploadIds: expectedPictureIds,
                        }, result.result.initialInput);
                        if (startInput.reviewHandover && (initialInput.status === 'rejected' || initialInput.status === 'outcomeUnknown')) {
                            showHandoverFailure(attempt, resolveSessionSpawnNewInitialInputFailureMessage(initialInput,
                                t('newSession.initialInputNotConfirmed')), initialInput.code, true, sessionId);
                            return;
                        }
                    }
                    const acceptedFirstTurn = initialInput.status === 'accepted' || initialInput.status === 'alreadyAccepted'
                        ? initialInput : null;
                    if (acceptedFirstTurn) linkAcceptedSuggestion?.(executionAccountScope.serverId, sessionId);
                    const deferredTaskInput = beforeFirstMessage && initialInput.status === 'notRequested';
                    let retainedTaskFirstMessage = !hasInitialPictures && initialInput.status === 'outcomeUnknown'
                        && await retainUnconfirmedTaskFirstTurn({
                            scope: executionAccountScope, sessionId, localId: initialInput.localId,
                            structuredInput: homeStructuredInput,
                            text: initialMessage === null ? null : readFirstMessageTitle(initialMessage)?.body ?? initialMessage,
                        });
                    if (!retainedTaskFirstMessage && !deferredTaskInput && startTask.took && initialMessage !== null && !acceptedFirstTurn) {
                        const message = t(getFirstTurnRefusalLabelKey(initialInput) ?? 'newSession.initialInputNotConfirmed');
                        const returnedToDraft = isSessionInputClearlyRefusedV1(initialInput)
                            && await startTask.taken?.releaseStartPrerequisite?.();
                        if (returnedToDraft) {
                            endLaunchAttempt(attempt.attemptId);
                        } else {
                            submittedLaunch.attempt(markNewSessionLaunchAttemptFailed(attempt, {
                                phase: 'spawning', error: message, retryable: true,
                            }));
                        }
                        launchDialogs.alert(t('newSession.initialInputNotConfirmedTitle'),
                            initialInput.status === 'rejected' || initialInput.status === 'outcomeUnknown'
                                ? resolveSessionSpawnNewInitialInputFailureMessage(initialInput, message) : message);
                        if (returnedToDraft && canArchiveRefusedTaskSession && createdForThisSend) {
                            await archiveEmptySessionAfterTaskRefusal(executionAccountScope, sessionId, sourceDraftCancellation.signal);
                        }
                        return;
                    }
                    const firstTurnLocalId = acceptedFirstTurn && startTask.took ? acceptedFirstTurn.localId : plannedFirstTurnLocalId;
                    const createdAttempt = markNewSessionLaunchAttemptCreated(attempt, { createdSessionId: sessionId });
                    submittedLaunch.attempt(createdAttempt);
                    let transferredPictureDrafts = false;
                    let deferredPicturesAccepted = false;
                    let firstMessageReturned = false;
                    if (!retainedTaskFirstMessage && !deferredTaskInput && initialMessage !== null && !acceptedFirstTurn) {
                        preserveCreatedSessionDraftAfterUnacceptedFirstTurn({
                            sessionId, draftText: initialMessage, scope: executionAccountScope,
                        });
                        if (pictureDrafts?.length) {
                            try {
                                await preserveCreatedSessionPictureDrafts({
                                    sessionId, scope: executionAccountScope, drafts: pictureDrafts,
                                });
                                transferredPictureDrafts = true;
                            } catch (error) {
                                captureExceptionIfEnabled(error, { tags: { area: 'new_session', action: 'preserve_first_turn_pictures' } });
                                launchDialogs.alert(t('common.error'), t('attachments.alerts.recoveryFailedBody'));
                            }
                        }
                        const pictureLabel = hasInitialPictures && initialInput.status === 'rejected'
                            ? getHomeSessionPictureFailureLabelKey(initialInput.code) : null;
                        const rejectionLabel = pictureLabel ?? getFirstTurnRefusalLabelKey(initialInput);
                        const message = t(rejectionLabel ?? 'newSession.initialInputNotConfirmed');
                        launchDialogs.alert(t(rejectionLabel
                            ? 'newSession.initialInputRejectedTitle' : 'newSession.initialInputNotConfirmedTitle'),
                        initialInput.status === 'rejected' || initialInput.status === 'outcomeUnknown'
                            ? resolveSessionSpawnNewInitialInputFailureMessage(initialInput, message) : message);
                    }
                    handOffBeforeFollowUp?.();
                    const completion = createCreatedNewSessionCompletion({
                        followUp: async () => {
                            const settleSeededAction = () => runSeededPostCreateAction({
                                scope: executionAccountScope, sessionId, sessionAlreadyCreated: true, requestId: attempt.attemptId,
                                firstInputId: firstTurnLocalId, signal: sourceDraftCancellation.signal, alert: launchDialogs.alert,
                            }, current.draftScope);
                            const taskFirstTurn = {
                                scope: executionAccountScope, sessionId, localId: firstTurnLocalId,
                                structuredInput: homeStructuredInput,
                                text: initialMessage === null ? null : readFirstMessageTitle(initialMessage)?.body ?? initialMessage,
                            };
                            let prerequisite: Awaited<ReturnType<typeof settleSeededAction>>;
                            try {
                                prerequisite = deferredTaskInput
                                    ? startTask.took ? startTask.taken : await settleSeededAction()
                                    : undefined;
                            } catch (error) {
                                if (!hasInitialPictures && unconfirmedTaskTake && !sourceDraftCancellation.signal.aborted
                                    && isLaunchScopeStillActive()) {
                                    retainedTaskFirstMessage = await retainUnconfirmedTaskFirstTurn(taskFirstTurn);
                                    if (retainedTaskFirstMessage) return;
                                }
                                throw error;
                            }
                            const firstTurn = {
                                ...taskFirstTurn,
                                structuredInput: addTaskTakeToFirstTurn(taskFirstTurn.structuredInput, taskFirstTurn.localId, prerequisite?.receipt),
                            };
                            const release = prerequisite?.releaseStartPrerequisite;
                            const releaseRefusedInput = release && (async () => {
                                if (!await release()) return false;
                                endLaunchAttempt(attempt.attemptId);
                                firstMessageReturned = true;
                                return true;
                            });
                            try {
                                await opts?.afterCreated?.({
                                    planFirstText,
                                    sessionId, sessionTarget: { ...executionAccountScope, sessionId },
                                    effectiveSpawnServerId: resolvedTargetServerId, launchAttempt: createdAttempt,
                                    signal: sourceDraftCancellation.signal,
                                    ...(linkAcceptedSuggestion ? { onFirstTurnAccepted: () => linkAcceptedSuggestion(executionAccountScope.serverId, sessionId) } : {}),
                                });
                            } catch (error) {
                                await giveBackAfterRefusal(error, releaseRefusedInput);
                                throw error;
                            }
                            if (deferredTaskInput) {
                                const { text } = taskFirstTurn;
                                if (!pictureDrafts.length) {
                                    try {
                                        await deliverDeferredFirstMessage({
                                            ...firstTurn, serverId: resolvedTargetServerId,
                                            onFirstTurnAccepted: linkAcceptedSuggestion && (() => linkAcceptedSuggestion(executionAccountScope.serverId, sessionId)),
                                        }, releaseRefusedInput, createdForThisSend ? undefined : {
                                            scope: executionAccountScope, signal: sourceDraftCancellation.signal, isCurrent: isLaunchScopeStillActive,
                                        });
                                    } catch (error) {
                                        if (!sourceDraftCancellation.signal.aborted && isLaunchScopeStillActive()
                                            && !isSessionInputClearlyRefusedV1(parseActionExecuteFailure(error))) {
                                            retainedTaskFirstMessage = await retainUnconfirmedTaskFirstTurn(firstTurn, true);
                                            if (retainedTaskFirstMessage) return;
                                        }
                                        throw error;
                                    }
                                    return;
                                }
                                sourceDraftCancellation.signal.throwIfAborted();
                                await preserveCreatedSessionPictureDrafts({ sessionId, scope: executionAccountScope, drafts: pictureDrafts });
                                transferredPictureDrafts = true;
                                const caption = text?.trimEnd() ?? '';
                                preserveCreatedSessionDraftAfterUnacceptedFirstTurn({
                                    sessionId, scope: executionAccountScope, draftText: caption,
                                });
                                projectSettledNewSessionFirstTurn({
                                    authorScope: executionAccountScope, sessionId, localId: firstTurnLocalId,
                                    text: caption, homePictures: { draftIds: pictureDrafts.map(draft => draft.id) },
                                    fallbackAgentId: current.agentType,
                                    fallbackPermissionMode: current.permissionMode,
                                    fallbackModelMode: current.modelMode,
                                }, null, {
                                    text: caption,
                                    structuredInput: firstTurn.structuredInput,
                                    reviewComments: opts?.initialInputReviewComments,
                                });
                                deferredPicturesAccepted = await resendNewSessionFirstTurn({
                                    sessionId, scope: executionAccountScope, localId: firstTurnLocalId,
                                    executor: { execute: createFrontDoorActionExecute() }, signal: sourceDraftCancellation.signal,
                                    onFirstTurnAccepted: linkAcceptedSuggestion && (() => linkAcceptedSuggestion(executionAccountScope.serverId, sessionId)),
                                    onRefusal: releaseRefusedInput && (async () => {
                                        if (!await releaseRefusedInput()) return false;
                                        transferredPictureDrafts = false;
                                        return true;
                                    }),
                                });
                            } else if (!startTask.took) await settleSeededAction();
                        },
                        present: () => presentCreatedNewSession({
                            sessionId, serverId: resolvedTargetServerId, accountId: executionAccountScope.accountId,
                            requestId: attempt.attemptId, router: launchRouter, isStillActive: isLaunchScopeStillActive,
                            destination: createdDestination,
                            prepareDestination: !deferredTaskInput && initialMessage !== null ? () => {
                                if (retainedTaskFirstMessage) return;
                                const text = readFirstMessageTitle(initialMessage)?.body ?? initialMessage;
                                projectSettledNewSessionFirstTurn({
                                    authorScope: executionAccountScope, sessionId, localId: firstTurnLocalId,
                                    text,
                                    homePictures: hasInitialPictures ? {
                                        draftIds: retainedPictures?.sourceIds ?? pictureDrafts.map(draft => draft.id),
                                    } : undefined,
                                    fallbackAgentId: current.agentType,
                                    fallbackPermissionMode: current.permissionMode,
                                    fallbackModelMode: current.modelMode,
                                }, initialInput, authoredFirstTurn);
                            } : undefined,
                        }),
                        clearCapturedDraft: async () => {
                            if (!acceptedFirstTurn && hasInitialPictures && !transferredPictureDrafts) return;
                            if (!opts?.deferAcceptedDraftClearToDocument) current.disableDraftPersistence?.();
                            await clearCompletedDraft(attempt.attemptId);
                        },
                    });
                    try {
                        if (deferredTaskInput && hasInitialPictures) {
                            await completion.followUp();
                            if (!transferredPictureDrafts) return;
                        }
                        await completion.complete();
                    } catch (error) {
                        if (beforeFirstMessage && error instanceof CreatedNewSessionCompletionError && error.stage === 'follow_up') {
                            throw error.originalError;
                        }
                        throw error;
                    } finally {
                        if (firstMessageReturned && canArchiveRefusedTaskSession && createdForThisSend) {
                            await archiveEmptySessionAfterTaskRefusal(executionAccountScope, sessionId, sourceDraftCancellation.signal);
                        }
                    }
                    submittedLaunch.attempt(null);
                    const replaySettlement = retainedPictures && (retainedPictures.sourceIds.length || retainedPictures.taskStart || retainedPictures.privateStart) ? {
                        settledReplayPictureDraftIds: acceptedFirstTurn || transferredPictureDrafts ? retainedPictures.sourceIds : [],
                    } : {};
                    const firstTurnRejected = retainedTaskFirstMessage || (deferredTaskInput ? hasInitialPictures && !deferredPicturesAccepted
                        : initialMessage !== null && !acceptedFirstTurn);
                    reportAfterCreatedSettlement(firstTurnRejected
                        ? { ...replaySettlement, status: 'rejected', sessionId,
                            ...(!deferredTaskInput && (initialInput.status === 'rejected' || initialInput.status === 'outcomeUnknown')
                                ? { errorCode: initialInput.code } : {}),
                            ...(transferredPictureDrafts ? { transferredPictureDrafts: true } : {}),
                            ...(retainedTaskFirstMessage ? { transferredFirstMessageDrafts: true } : {}) }
                        : { ...replaySettlement, status: 'accepted', sessionId });
                } finally {
                    if (submittedLaunch.isSubmittedDraftShown()) current.setIsCreating(false);
                }
                return;
            }
            if (!selectedMachineId) return;

            const inventoryLifetime = targetLaunchLifetime ?? sourceDraftLifetime ?? captureActiveServerAccountScopeLifetime();
            const knownAgents = inventoryLifetime && areServerAccountScopesEqual(inventoryLifetime.scope, executionAccountScope)
                ? readMachineAgentsForScope(inventoryLifetime, selectedMachineId) : undefined;
            if (!await collectAgentInstallConsent({
                name: current.selectedMachine ? getMachineSentenceName(current.selectedMachine) : selectedMachineId,
                inventory: knownAgents,
            })
                || !isLaunchScopeStillActive() || sourceDraftCancellation.signal.aborted
                || readLaunchIntent(latestParamsRef.current) !== submittedIntent.signature) {
                reportAfterCreatedSettlement({ status: 'rejected' });
                current.setIsCreating(false);
                return;
            }
            const resolvedInitialMessage = readInitialMessage();
            const insertsPromptTemplate = resolvedInitialMessage?.kind === 'template'
                && resolvePromptInvocationComposerSendAction(resolvedInitialMessage.behavior) === 'insert';
            const environmentVariables = spawnBehaviorAgentId ? buildSpawnEnvironmentVariablesFromUiState({
                agentId: spawnBehaviorAgentId,
                settings,
                pluginSettings: current.pluginSettings,
                machineId: selectedMachineId,
                environmentVariables: undefined,
                newSessionOptions: {
                    ...(current.agentNewSessionOptions ?? {}),
                    targetServerId: resolvedTargetServerId,
                },
            }) : undefined;
            await prepareSubmittedInstructions();
            if (!isLaunchScopeStillActive()) {
                settleStalePreparation();
                return;
            }
            const preparedOrganizationPlacement = await prepareNewSessionSpaceMembership({
                spaceMembership: current.spaceMembership,
                organizationPlacement: current.authoringDraft?.organizationPlacement ?? { folderId: null, tagIds: [] },
                scope: executionAccountScope, signal: sourceDraftCancellation.signal,
            });
            if (!isLaunchScopeStillActive()) {
                settleStalePreparation();
                return;
            }
            if (insertsPromptTemplate) {
                const expanded = await expandPromptTemplateInvocation({
                    targetArtifactId: resolvedInitialMessage.targetArtifactId,
                    argsText: resolvedInitialMessage.rest,
                    serverId: resolvedInitialMessage.targetServerId ?? invocationScope?.serverId,
                });
                current.setSessionPrompt?.(expanded);
                current.setIsCreating(false);
                return;
            }

            if (!selectedMachineId) {
                launchDialogs.alert(t('common.error'), t('newSession.noMachineSelected'));
                reportAfterCreatedSettlement({ status: 'rejected' });
                current.setIsCreating(false);
                return;
            }

            const inheritsStartDefaults = startInheritsDefaults(current);
            const inheritsStartAgent = startDefaultsSupplyAgent(current);
            // This history stores local Machine IDs, so its Account Settings
            // scope must be the Home where those IDs were selected.
            // A private folder is never a recent folder: only a chosen one is remembered. A remote workspace's folder
            // is on its server, so it isn't a folder of the computer that reaches it either.
            const chosenPlacement = current.authoringDraft?.sessionPlacement;
            const filesSource = chosenPlacement?.kind === 'in_place' ? chosenPlacement : chosenPlacement?.projectFilesSource;
            const usesRemoteWorkspaceFolder = Boolean(filesSource && 'workspace' in filesSource);
            if (!launchesWithoutFolder && !usesRemoteWorkspaceFolder && areServerProfileIdentifiersEquivalent(
                storage.getState().settingsScope?.serverId,
                resolvedTargetServerId,
            )) {
                fireAndForget(applyAuthoringMemory({
                    recentMachinePath: { machineId: selectedMachineId, path: effectiveSelectedPath },
                }), { tag: 'useCreateNewSession.recentPaths' });
            }
            if (current.backendTarget) {
                rememberLastUsedBackendSelection(expectedSettingsScope, buildLastUsedBackendTargetSettings({
                    backendTarget: current.backendTarget,
                    selectedBuiltInAgentId: staticAgentId,
                }));
            }

            const selectedBackendTarget: PersistedBackendTargetRefV2 = current.backendTarget ?? {
                kind: 'backend',
                backendId: staticAgentId ?? current.agentType,
            };
            const backendTarget: BackendTargetRefV2 = resolveNewSessionOperationalBackendTarget({
                backendTarget: selectedBackendTarget,
                runtimeCarrierAgentId: current.runtimeCarrierAgentId,
            });
            let secretReferenceOverlay: SecretReferenceOverlayV1 | undefined;
            const selectedProfile = current.selectedProfileId
                ? current.profileMap.get(current.selectedProfileId) ?? getBuiltInProfile(current.selectedProfileId) ?? null : null;
            if (current.selectedProfileId) {
                if (selectedProfile) {
                    if (!isProfileCompatibleWithBackendTarget(selectedProfile, selectedBackendTarget)) {
                        launchDialogs.alert(t('common.error'), t('newSession.aiBackendNotCompatibleWithSelectedProfile'));
                        current.setIsCreating(false);
                        return;
                    }

                    const selectedSecretIdByEnvVarName = current.selectedSecretIdByProfileIdByEnvVarName[current.selectedProfileId] ?? {};
                    const sessionOnlySecretValueByEnvVarName = current.sessionOnlySecretValueByProfileIdByEnvVarName[current.selectedProfileId] ?? {};
                    const machineEnvReadyByName = Object.fromEntries(
                        Object.entries(current.machineEnvPresence.meta ?? {}).map(([k, v]) => [k, Boolean(v?.isSet)]),
                    );

                    if (current.machineEnvPresence.isPreviewEnvSupported && !current.machineEnvPresence.isLoading) {
                        const missingConfig = getMissingRequiredConfigEnvVarNames(selectedProfile, machineEnvReadyByName);
                        if (missingConfig.length > 0) {
                            launchDialogs.alert(
                                t('common.error'),
                                t('profiles.requirements.missingConfigForProfile', { env: missingConfig.join(', ') })
                            );
                            current.setIsCreating(false);
                            return;
                        }
                    }

                    const profileSecretReadiness = resolveStrictV2ProfileSecretReadiness({
                        profile: selectedProfile,
                        defaultBindings: current.secretBindingsByProfileId[current.selectedProfileId] ?? null,
                        selectedSecretIds: selectedSecretIdByEnvVarName,
                        sessionOnlyValues: sessionOnlySecretValueByEnvVarName,
                        machineEnvReadyByName,
                        resolveSavedSecretReference: current.resolveSavedSecretReference,
                    });
                    if (!profileSecretReadiness.ok) {
                        launchDialogs.alert(t('common.error'), t('profiles.requirements.modalBody'));
                        current.setIsCreating(false);
                        return;
                    }
                    secretReferenceOverlay = profileSecretReadiness.secretReferenceOverlay;
                }
            }

            const connectedServices = (current.agentNewSessionOptions as any)?.connectedServices;

            const terminal = resolveTerminalSpawnOptions({
                settings,
                machineId: selectedMachineId,
                machineMetadata: current.selectedMachine?.metadata,
            });

            const machineCapsSnapshot = getMachineCapabilitiesSnapshot(selectedMachineId, resolvedTargetServerId);
            const machineCapsResults = machineCapsSnapshot?.response.results as any;
            const preflightIssues = spawnBehaviorAgentId
                ? getNewSessionPreflightIssues({
                    agentId: spawnBehaviorAgentId,
                    experiments: getAgentResumeExperimentsFromSettings(spawnBehaviorAgentId, settings, selectedMachineId, current.pluginSettings),
                    resumeSessionId: current.resumeSessionId,
                    results: machineCapsResults,
                    machineId: selectedMachineId,
                    pluginSettings: current.pluginSettings,
                    pluginSettingsReadiness: current.pluginSettingsReadiness,
                })
                : [];
            const blockingIssue = preflightIssues[0] ?? null;
            if (blockingIssue) {
                if (presentsInPlaceRef.current) {
                    launchDialogs.alert(t(blockingIssue.titleKey), t(blockingIssue.messageKey));
                    current.setIsCreating(false);
                    return;
                }
                const openMachine = await launchDialogs.confirm(
                    t(blockingIssue.titleKey),
                    t(blockingIssue.messageKey),
                    { confirmText: t(blockingIssue.confirmTextKey) }
                );
                if (openMachine && blockingIssue.action === 'openMachine') {
                    current.router.push(machinePageHref({ door: 'rail', target: { machineId: selectedMachineId } }) as never);
                }
                current.setIsCreating(false);
                return;
            }

            // D2: when "start fresh under the new account" was chosen, drop the resume reference so the
            // relaunch creates a clean session bound to the now-active connected-service account.
            const startFreshUnderNewAccount = opts?.startFreshUnderNewAccount === true;
            // Presence only: a resume id is an opaque Agent-issued session identity
            // whose one rule owner is Protocol's `NonBlankOpaqueIdentifierSchema`.
            // Carrying a trimmed value here would corrupt the Agent's own bytes.
            const resumeId = !startFreshUnderNewAccount && current.resumeSessionId.trim().length > 0
                ? current.resumeSessionId
                : undefined;
            const spawnPermissionMode = parsePermissionIntentAlias(current.permissionMode) ?? 'default';
            const retryableLaunchAttempt = launchAttemptRef.current?.status === 'failed_retryable'
                && isNewSessionLaunchAttemptInScope(launchAttemptRef.current, launchScopeKey)
                ? launchAttemptRef.current
                : null;
            // An attempt id is the daemon's Action request identity, which rejects a
            // reused id carrying different input. Every submission of one attempt,
            // including after a reload, replays the timestamp captured when it began.
            const reusedLaunchUserAttemptId = retryableLaunchAttempt?.attemptId
                ?? launchUserAttemptIdForCurrentIntentRef.current;
            const spawnPermissionModeUpdatedAt = (
                reusedLaunchUserAttemptId !== null
                && launchAttemptRef.current?.attemptId === reusedLaunchUserAttemptId
                    ? launchAttemptRef.current.configurationUpdatedAtMs
                    : null
            ) ?? (
                reusedLaunchUserAttemptId !== null && current.draftScope && current.draftId
                    ? readNewSessionDraftLaunchConfigurationUpdatedAtMs({
                        scope: current.draftScope,
                        draftId: current.draftId,
                        launchUserAttemptId: reusedLaunchUserAttemptId,
                    })
                    : null
            ) ?? nowServerMs();
            const normalizedAcpModeId = typeof current.acpSessionModeId === 'string' ? current.acpSessionModeId.trim() : '';
            const spawnModelId =
                staticAgentId !== null &&
                getAgentCore(staticAgentId)?.model?.supportsSelection !== false &&
                typeof current.modelMode === 'string' &&
                current.modelMode.trim().length > 0 &&
                current.modelMode !== 'default'
                    ? current.modelMode
                    : undefined;
            const canonicalSpawnBackendTarget = current.spawnBackendTarget ?? backendTarget;
            const agentTarget = resolveAgentExecutionTargetForBackendTarget({
                backendTarget: canonicalSpawnBackendTarget,
                daemonMergedProjectionInputs: current.daemonMergedProjectionInputs,
            });
            const spawnModelUpdatedAt = spawnModelId ? spawnPermissionModeUpdatedAt : undefined;
            const hasCanonicalModelSelection = current.authoringDraft != null
                && Object.prototype.hasOwnProperty.call(current.authoringDraft, 'modelSelection');
            const spawnModelSelection = hasCanonicalModelSelection
                ? current.authoringDraft?.modelSelection ?? null
                : spawnModelId
                    ? {
                        v: 1 as const,
                        updatedAt: spawnModelUpdatedAt ?? spawnPermissionModeUpdatedAt,
                        ref: {
                            agentTargetKey: agentTarget
                                ? resolveBackendTargetKeyV2(agentTarget)
                                : resolveBackendTargetKeyV2(canonicalSpawnBackendTarget),
                            providerConnectionId: null,
                            modelId: spawnModelId,
                        },
                    }
                    : null;
            const windowsRemoteSessionLaunchMode = resolveEffectiveWindowsRemoteSessionLaunchMode({
                machineMetadata: current.selectedMachine?.metadata,
                settings,
                sessionOverride: current.windowsRemoteSessionLaunchModeOverride ?? undefined,
            }).mode;
            // The launch mode is set only for a Windows computer; no other one has a terminal window to name.
            const windowsTerminalWindowName = windowsRemoteSessionLaunchMode && typeof settings.sessionWindowsTerminalWindowName === 'string'
                ? settings.sessionWindowsTerminalWindowName.trim()
                : '';
            const normalizedSessionPrompt = sessionPrompt.trim();
            const spawnSessionExtras: ReturnType<typeof buildSpawnSessionExtrasFromUiState> = spawnBehaviorAgentId
                ? buildSpawnSessionExtrasFromUiState({
                    agentId: spawnBehaviorAgentId,
                    settings: readAccountSettingsForScope({
                        scope: executionAccountScope,
                        focusedScope: settingsScope,
                        focusedSettings: settings,
                    }),
                    pluginSettings: current.pluginSettings,
                    machineId: selectedMachineId,
                    resumeSessionId: current.resumeSessionId,
                    newSessionOptions: {
                        ...(current.agentNewSessionOptions ?? {}),
                        targetServerId: resolvedTargetServerId,
                    },
                    sessionConfigOptionOverrides: current.sessionConfigOptionOverrides,
                    updatedAt: spawnPermissionModeUpdatedAt,
                })
                : {};
            const retainedSelectionOrigin = current.authoringDraft?.executionTarget?.kind === 'machine'
                && current.authoringDraft.executionTarget.target.serverId === resolvedTargetServerId
                && current.authoringDraft.executionTarget.target.machineId === selectedMachineId
                ? current.authoringDraft.executionTarget.selectionOrigin
                : undefined;
            const authoringDraft = buildNewSessionAuthoringDraftFromResolvedInputs({
                sessionName: submittedSessionName,
                initialSessionFacts: current.authoringDraft?.initialSessionFacts,
                memoryEnabled: current.authoringDraft?.memoryEnabled,
                startSettings: current.authoringDraft?.startSettings,
                isolationOverride: current.authoringDraft?.isolationOverride,
                sessionPlacement: current.authoringDraft?.sessionPlacement,
                providerEnvironment: current.authoringDraft?.providerEnvironment,
                providerSessionResume: current.authoringDraft?.providerSessionResume,
                ...(submittedPromptStack !== undefined ? { promptStack: submittedPromptStack } : {}),
                executionTarget: selectedMachineId ? {
                    kind: 'machine',
                    target: { serverId: resolvedTargetServerId, machineId: selectedMachineId },
                    ...(retainedSelectionOrigin ? { selectionOrigin: retainedSelectionOrigin } : {}),
                } : null,
                directory: effectiveSelectedPath,
                directoryKind: current.directoryKind,
                checkoutCreationDraft: current.checkoutCreationDraft,
                organizationPlacement: preparedOrganizationPlacement,
                access: current.authoringDraft?.access,
                primaryTeamId: current.authoringDraft?.primaryTeamId,
                projectContext: projectSessionDefaultsSelectionForHome(current.authoringDraft?.projectContext, resolvedTargetServerId),
                teamCredentialBindings: current.authoringDraft?.teamCredentialBindings,
                initialTriggers: current.authoringDraft?.initialTriggers,
                prompt: normalizedSessionPrompt,
                displayText: normalizedSessionPrompt,
                agentTarget: keepsConfiguredAgent ? agentTarget : poolSuppliesLaunchRoute || inheritsStartAgent
                    ? current.authoringDraft?.agentTarget ?? null : agentTarget,
                transcriptStorage: current.transcriptStorage ?? null,
                profileId: current.selectedProfileInheritsProjectDefault ? '' : current.selectedProfileId ?? '',
                authoredAgentChoice: current.authoringDraft?.authoredAgentChoice,
                keepRunningAsBot: current.authoringDraft?.keepRunningAsBot,
                approvalProfileId: current.authoringDraft?.approvalProfileId,
                multiProviderPoolId: launchPoolId,
                environmentVariables: environmentVariables ?? null,
                resumeSessionId: resumeId ?? null,
                permissionMode: spawnPermissionMode,
                permissionModeUpdatedAt: spawnPermissionModeUpdatedAt,
                modelSelection: spawnModelSelection,
                capabilitySelection: current.capabilitySelection ?? null,
                connectedServices: poolSuppliesLaunchRoute && !current.poolLaunchSelection?.hasExplicitBindings
                    ? null : connectedServices ?? null,
                terminal: terminal ?? null,
                windowsRemoteSessionLaunchMode: windowsRemoteSessionLaunchMode ?? null,
                windowsRemoteSessionConsole: null,
                windowsTerminalWindowName: windowsTerminalWindowName || null,
                acpSessionModeId: normalizedAcpModeId || null,
                sessionConfigOptionOverrides:
                    spawnSessionExtras.sessionConfigOptionOverrides
                    ?? current.sessionConfigOptionOverrides
                    ?? null,
                automation: current.authoringDraft?.automation ?? null,
            });
            const strictV2ConfigurationOptionKeys = new Set(
                Object.keys(spawnSessionExtras.sessionConfigOptionOverrides?.overrides ?? {}),
            );
            const legacyOnlySpawnExtras = Object.keys(spawnSessionExtras).filter(
                (key) => key !== 'runtimeDescriptorV1'
                    && key !== 'sessionConfigOptionOverrides'
                    && !strictV2ConfigurationOptionKeys.has(key),
            );
            const hasLegacyOnlyEnvironment = Object.keys(environmentVariables ?? {}).length > 0;
            if (
                hasLegacyOnlyEnvironment
                || legacyOnlySpawnExtras.length > 0
            ) {
                // Environment overrides and noncanonical Agent-specific extras
                // have no strict-V2 owner. The canonical runtime descriptor and
                // config-option overrides above do, and continue through the
                // host-owned Session Action path.
                launchDialogs.alert(t('common.error'), t('errors.errorWithCode', { message: t('newSession.legacyEnvironmentUnsupported'), code: 'session_legacy_environment_unsupported' }));
                current.setIsCreating(false);
                return;
            }

            let launchAttempt = retryableLaunchAttempt ?? createNewSessionLaunchAttempt({
                prompt: normalizedSessionPrompt,
                displayText: normalizedSessionPrompt,
                scopeKey: launchScopeKey,
                attemptId: managedStartAttemptId ?? launchUserAttemptIdForCurrentIntentRef.current,
                configurationUpdatedAtMs: spawnPermissionModeUpdatedAt,
                meta: null,
            });
            if (managedChildSessionId) {
                launchAttempt = markNewSessionLaunchAttemptCreated(launchAttempt, { createdSessionId: managedChildSessionId });
            }
            if (!retryableLaunchAttempt && launchUserAttemptIdForCurrentIntentRef.current !== launchAttempt.attemptId) {
                current.onLaunchUserAttemptIdChange?.(launchAttempt.attemptId);
            }
            if (current.draftScope && current.draftId && submittedDraftCurrentness) {
                captureNewSessionDraftLaunchCurrentness({
                    scope: current.draftScope,
                    draftId: current.draftId,
                    launchUserAttemptId: launchAttempt.attemptId,
                    currentness: submittedDraftCurrentness,
                    configurationUpdatedAtMs: launchAttempt.configurationUpdatedAtMs,
                });
            }
            submittedLaunch.attempt(launchAttempt);
            let createdSessionId = current.reviewHandover ? null : launchAttempt.createdSessionId;
            let createdForThisSend = false;
            let manualActionCustody: ManualSessionSpawnNewActionCustody | null = null;
            let initialInputLocalId: string | null = null;
            let initialMessageText = '';
            let initialInputWasNotAccepted = false;
            let initialInputResult: SessionSpawnNewInitialInputDispositionV1 | null = null;
            let authoredFirstInput: SessionSpawnNewInitialInputV1 | undefined;
            // Set once the committed Session was presented at its commit receipt (before the launch settled).
            const presentedFirstTurn = createPresentedFirstTurnSettlement({
                draftId: current.draftId ?? null,
                sharedConnection: current.sharedModelConnection,
                startupAgentId: staticAgentId ?? current.agentType,
                configuredAgentTitle: current.configuredAgentTitle,
                readCanonicalOperation: () => readManualSessionSpawnOperation(executionAccountScope, launchAttempt.attemptId),
                write: (presented, settlement) => {
                    if (presented.firstTurnLocalId) settleNewSessionFirstTurnLaunch({
                        sessionId: presented.sessionId, localId: presented.firstTurnLocalId, settlement });
                },
            });
            settlePresentedFirstTurnOnExit = () => presentedFirstTurn.settle({ final: true, acceptedLocalId: initialInputLocalId });

            const adoptCanonicalActionOperationSettlement = (): boolean => {
                const executionAccountId = executionAccountScope.accountId.trim();
                const canonicalOperation = executionAccountId
                    ? readManualSessionSpawnOperation(
                        executionAccountScope,
                        launchAttempt.attemptId,
                    )
                    : null;
                if (
                    canonicalOperation?.actionId !== 'session.spawn_new'
                    || (
                        canonicalOperation.state !== 'accepted'
                        && canonicalOperation.state !== 'running'
                        && canonicalOperation.state !== 'succeeded'
                        && canonicalOperation.state !== 'failed'
                        && canonicalOperation.state !== 'cancelled'
                    )
                ) {
                    return false;
                }
                settlementOwnedByCanonicalOperation = canonicalOperation.state === 'accepted'
                    || canonicalOperation.state === 'running'
                    || canonicalOperation.state === 'succeeded';
                return true;
            };

            if (resolvedInitialMessage?.kind === 'template') {
                initialMessageText = await expandPromptTemplateInvocation({
                    targetArtifactId: resolvedInitialMessage.targetArtifactId,
                    argsText: resolvedInitialMessage.rest,
                    serverId: resolvedInitialMessage.targetServerId ?? invocationScope?.serverId,
                });
            } else if (resolvedInitialMessage?.kind === 'send') {
                initialMessageText = resolvedInitialMessage.text.trimEnd();
            }
            const displayedInitialInput = opts?.initialInputReviewComments?.displayText ?? initialMessageText;
            const titleDirective = readFirstMessageTitle(initialMessageText);
            const firstTurnPresentationText = titleDirective
                ? (readFirstMessageTitle(displayedInitialInput)?.body ?? displayedInitialInput) || titleDirective.body
                : displayedInitialInput;

            if (shouldSpawnForNewSessionLaunchAttempt(launchAttempt)) {
                if (!agentTarget && !poolSuppliesLaunchRoute && !inheritsStartAgent) {
                    const errorCode = 'agent_unavailable';
                    const reason = t('newSession.agentUnavailable');
                    launchRefusal = { status: 'rejected', errorCode };
                    launchAttempt = markNewSessionLaunchAttemptFailed(launchAttempt, {
                        phase: 'spawning',
                        error: Object.assign(new Error(reason), { code: errorCode }),
                        retryable: false,
                    });
                    endLaunchAttempt(launchAttempt.attemptId);
                    showStartFailure({ ...startFailureTitle(errorCode), reason, code: errorCode }, false);
                    current.setIsCreating(false);
                    return;
                }

                if (!poolSuppliesLaunchRoute) current.requireConnectedAccountDefaultsReady?.();
                // Retry sends what this attempt sent, unless the person chose something else with it.
                const submittedStart = opts?.useOwnAccountForPurpose || opts?.managedMachineSetupRecovery || startFreshUnderNewAccount
                    ? undefined : retryableLaunchAttempt?.submittedStart;
                let initialStructuredInput = opts?.initialInputStructuredInput;
                if (!submittedStart && !beforeFirstMessage && !hostSpawnExecutorRef.current
                    && initialStructuredInput?.composerAttachments?.length) {
                    const { prepareRequesterComposerAttachments } = await import('@/sync/ops/prepareRequesterComposerAttachments');
                    const attachments = await prepareRequesterComposerAttachments({
                        attachments: initialStructuredInput.composerAttachments,
                        scope: executionAccountScope,
                        machineId: selectedMachineId,
                        signal: sourceDraftCancellation.signal,
                    });
                    if (!isLaunchScopeStillActive()) {
                        settleStalePreparation();
                        return;
                    }
                    if (attachments !== initialStructuredInput.composerAttachments) {
                        initialStructuredInput = { ...initialStructuredInput, composerAttachments: [...attachments] };
                    }
                }
                const authoredSpawnInput = buildSessionSpawnNewInputV2FromAuthoringDraft({
                        draft: authoringDraft,
                        ...(inheritsStartDefaults ? { authoredFields: {
                            directory: current.inheritsPresetDirectory !== true,
                            permission: current.permissionModeExplicit === true,
                            // Direct on the screen is what starts, also when it only comes from the Account's own default.
                            transcriptStorage: current.transcriptStorageExplicit === true || current.transcriptStorage === 'direct',
                            engineOptions: current.engineOptionsInherited === undefined ? undefined : !current.engineOptionsInherited,
                            modelSelection: current.modelSelectionForPersistence === undefined
                                && current.startDefaultsLeaveOpen?.model && !poolSuppliesLaunchRoute
                                ? spawnModelSelection ?? undefined : current.modelSelectionForPersistence,
                        } } : { modelSelectionForPersistence: current.modelSelectionForPersistence }),
                        authoredConnectedServices: current.authoredConnectedServices,
                        selectedDirectoryPath: effectiveSelectedPath,
                        creationKey: buildManualSessionCreationKey(launchAttempt.attemptId),
                        ...(resolveRecordAssociationKey ? {
                            recordAssociationKey: await resolveRecordAssociationKey(executionAccountScope, sourceDraftCancellation.signal),
                        } : {}),
                        permissionMode: spawnPermissionMode,
                        configurationUpdatedAtMs: spawnPermissionModeUpdatedAt,
                        initialMessage: initialMessageText || null,
                        initialStructuredInput,
                        initialReviewComments: opts?.initialInputReviewComments,
                        sourceContext: current.sourceContext ?? null,
                        agentInstallConsent,
                        secretReferenceOverlay,
                        managedCreation,
                        sideChatUiRouteV1: embeddedHost?.sideChatUiRouteV1,
                    });
                const birthOrigin = current.authoringOrigin && supportsMachineOperationProtocolCapabilityV1(
                    current.selectedMachine?.operationProtocolCapabilities, 'sessionSpawnAuthoringOrigin',
                ) ? current.authoringOrigin : undefined;
                // Bind the ordinary Start to the managed computer that enrolled.
                const boundSpawnInput = managedCreation ? { ...authoredSpawnInput, ...bindManagedAgentStartV1(authoredSpawnInput, {
                    executionTarget: authoredSpawnInput.executionTarget, managedCreation, projectFiles: managedProjectFiles,
                }) } : authoredSpawnInput;
                const { initialInput, ...emptyStart } = boundSpawnInput;
                let spawnInput = submittedStart ?? {
                    ...emptyStart,
                    ...(!beforeFirstMessage && initialInput ? { initialInput } : {}),
                    ...(birthOrigin ? { authoringOrigin: birthOrigin } : {}),
                    ...(current.reviewHandover ? { reviewHandover: current.reviewHandover } : {}),
                    ...(opts?.useOwnAccountForPurpose ? { useOwnAccountForPurpose: opts.useOwnAccountForPurpose } : {}) };
                if (submittedStart) {
                    admittedTaskStartForLaunch = retryableLaunchAttempt?.submittedTaskStart?.admission;
                    admittedTaskStartProvenance = retryableLaunchAttempt?.submittedTaskStart?.provenance;
                } else {
                    const prepared = await prepareComposerTaskStart(
                        spawnInput.checkoutCreationDraft ?? { kind: 'git_worktree', displayName: 'session', baseRef: null, automatic: true },
                        executionAccountScope, sourceDraftCancellation.signal,
                    );
                    if (prepared && (spawnInput.checkoutCreationDraft || (prepared.base && prepared.base.source !== 'project'))) {
                        spawnInput = { ...spawnInput, checkoutCreationDraft: prepared.checkoutCreation };
                    }
                }
                authoredFirstInput = spawnInput.initialInput;
                // Readiness and strict input construction may refuse before dispatch.
                // Publish spawning only after those synchronous admissions succeed.
                launchAttempt = markNewSessionLaunchAttemptSpawning(launchAttempt, spawnInput,
                    admittedTaskStartForLaunch === undefined ? undefined
                        : { admission: admittedTaskStartForLaunch, provenance: admittedTaskStartProvenance });
                submittedLaunch.attempt(launchAttempt);
                const releaseUserRequestLease = sync.acquireUserRequestLease();
                for (const requestId of [launchAttempt.attemptId, spawnInput.creationKey]) {
                    actionOperationPresentationCoordinator.register({
                        serverId: resolvedTargetServerId,
                        accountId: executionAccountScope.accountId,
                        requestId,
                        onStart: 'current',
                        ...(current.draftScope && current.draftId
                            ? { origin: createNewSessionActionOperationOrigin(current.draftScope, current.draftId) }
                            : {}),
                    });
                }
                // A committed Session can open with a pending first turn when no launcher follow-up
                // is needed. A docked or background "Session started" receipt waits for terminal success.
                const presentsAtCommit = !opts?.botTemplatePreparedFirstInput && !hostSpawnExecutorRef.current
                    && !opts?.afterCreated && !current.authoringOrigin && !managedCreation
                    && !hasSeededPostCreateAction && resolvedInitialMessage?.kind !== 'action' && !spawnInput.reviewHandover;
                const canOpenCommittedSession = () => isLaunchScopeStillActive()
                    && !sourceDraftCancellation.signal.aborted
                    && !launchOutlivesSurfaceRef.current
                    && (!presentsInPlaceRef.current || opensDestination);
                const presentCommittedSession = async (receipt: SessionSpawnNewCommittedReceipt): Promise<void> => {
                    if (!canOpenCommittedSession()) {
                        // The composer's line leads to it if the start stops to ask its person something.
                        if (launchOutlivesSurfaceRef.current && isLaunchScopeStillActive()) newSessionBackgroundLaunches.presented(
                            buildScopedSessionRouteHref({ sessionId: receipt.sessionId, serverId: resolvedTargetServerId }));
                        return;
                    }
                    if (opensDestination) {
                        launchAttempt = markNewSessionLaunchAttemptCreated(launchAttempt, { createdSessionId: receipt.sessionId });
                        submittedLaunch.attempt(launchAttempt);
                    }
                    // Creation now belongs to the committed Session. Route unmount
                    // retires the launcher, while its Account still owns settlement.
                    launchAbortRef.current = null;
                    const firstTurnText = spawnInput.initialInput ? firstTurnPresentationText : '';
                    const firstTurnLocalId = firstTurnText ? receipt.firstTurnLocalId ?? null : null;
                    const href = buildScopedSessionRouteHref({ sessionId: receipt.sessionId, serverId: resolvedTargetServerId });
                    const presentation = await presentCreatedNewSession({
                        sessionId: receipt.sessionId,
                        serverId: resolvedTargetServerId,
                        accountId: executionAccountScope.accountId,
                        requestId: readManualSessionSpawnOperation(executionAccountScope, launchAttempt.attemptId)?.requestId
                            ?? launchAttempt.attemptId,
                        router: launchRouter,
                        href,
                        isStillActive: canOpenCommittedSession,
                        // The launch still owns the first input: unconfirmed, and no optimistic thinking.
                        prepareDestination: firstTurnLocalId ? () => projectLaunchingNewSessionFirstTurn({
                            sessionId: receipt.sessionId,
                            localId: firstTurnLocalId,
                            text: firstTurnText,
                            authorScope: executionAccountScope,
                            fallbackAgentId: current.agentType,
                            fallbackPermissionMode: current.permissionMode,
                            fallbackModelMode: current.modelMode,
                        }) : undefined,
                    });
                    if (presentation === 'opened') {
                        presentedFirstTurn.present({ sessionId: receipt.sessionId, firstTurnLocalId });
                        presentedSessionHref = href;
                    }
                };
                const execution = await (async () => {
                    try {
                        if (!current.draftScope) {
                            throw new Error('Manual Session launch custody requires an active Account scope');
                        }
                        const execution = await executeManualSessionSpawnNewAction(spawnInput, {
                            surface: 'ui',
                            mountedAgentAccountSettings: current.mountedAgentAccountSettings,
                            ...(foregroundCreationSetup ? { foregroundCreationSetup } : {}),
                            ...(sessionCreationReview === undefined ? {} : { sessionCreationReview }),
                            ...(!inheritsStartDefaults && resolvedInitialMessage?.kind === 'send' && current.sessionStartComposerSources
                                ? { sessionStartComposerSources: current.sessionStartComposerSources } : {}),
                            ...(current.managedDefaultsContext ? { sessionCreationDefaults: {
                                context: current.managedDefaultsContext,
                                ...(current.managedDefaultsUnavailable ? { unavailableDefaults: current.managedDefaultsUnavailable } : {}),
                                authoredChoices: current.managedDefaultsAuthoredChoices ?? {},
                            } } : {}),
                            teamCredentialPresentation: current.teamCredentialPresentation,
                            actionRequestId: launchAttempt.attemptId,
                            signal: sourceDraftCancellation.signal,
                        }, {
                            scope: executionAccountScope,
                            ...(sourceDraftLifetime ? { sourceAccountLifetime: { isCurrent: () => {
                                // A draft may disappear or live input may change without a
                                // React commit before custody completes. Retire the same
                                // invocation signal used by approvals and Account capture.
                                if (readLaunchIntent(latestParamsRef.current) !== submittedIntent.signature
                                    || (sourceDraftExisted && current.draftScope && current.draftId
                                        && !getSessionDraftSnapshot(current.draftScope, { kind: 'newSession', draftId: current.draftId }))) {
                                    sourceDraftCancellation.abort();
                                }
                                return sourceDraftLifetime?.isCurrent() === true;
                            } } } : {}),
                            machineHomeDir: typeof current.selectedMachine?.metadata?.homeDir === 'string'
                                ? current.selectedMachine.metadata.homeDir
                                : '',
                            userAttemptId: launchAttempt.attemptId,
                            preparedBotFirstInput: opts?.botTemplatePreparedFirstInput,
                            seedNonce: launchAttempt.spawnNonce,
                            ...(current.authoringOrigin ? { authoringOriginPersistence: spawnInput.authoringOrigin
                                ? 'daemon-birth' as const : 'legacy-checkpoint' as const } : {}),
                            observation: {
                                onAccepted: receipt => {
                                    if (!isLaunchScopeStillActive() || sourceDraftCancellation.signal.aborted) return;
                                    if (receipt.operation) {
                                        syncReliabilityTelemetry.record('ui.sessionLaunch.accepted', {
                                            operationId: receipt.operation.operationId,
                                            startedAtMs,
                                        });
                                        setManagedProgress({ signature: submittedIntent.signature,
                                            value: { kind: 'session_starting', operationAddress: receipt.operation } });
                                    }
                                    handOffBeforeFollowUp?.();
                                },
                                ...(presentsAtCommit ? {
                                    operationProtocolCapabilities: current.selectedMachine?.operationProtocolCapabilities,
                                    onCommitted: presentCommittedSession,
                                } : {}),
                            },
                            executeAction: async (input, context, observation) => {
                                try {
                                    const preparedFirstInput = opts?.botTemplatePreparedFirstInput ? input.initialInput : undefined;
                                    if (opts?.botTemplatePreparedFirstInput && !preparedFirstInput) {
                                        return { ok: false, error: 'invalid_input', errorCode: 'invalid_input', effectAttempted: false };
                                    }
                                    const templateStart = current.executeBotTemplateStart?.(
                                        opts?.botTemplateLeaveNeedsOpen,
                                        opts?.deferredTemplateFirstMessage || preparedFirstInput ? true : undefined,
                                        preparedFirstInput,
                                    );
                                    if (templateStart) return await templateStart(input, context, observation);
                                    const hostSpawnExecutor = hostSpawnExecutorRef.current;
                                    const launchContext = {
                                        ...context,
                                        ...(admittedTaskStartForLaunch === undefined ? {} : { admittedTaskStart: admittedTaskStartForLaunch }),
                                        ...(admittedTaskStartProvenance === undefined ? {} : { sessionStartBaseProvenance: admittedTaskStartProvenance }),
                                    };
                                    return hostSpawnExecutor
                                        ? await hostSpawnExecutor(input, launchContext)
                                        : await executeSessionSpawnNewAction(input, launchContext, undefined, observation);
                                } catch (error) {
                                    const deferred = readActionApprovalRequestCreatedError(error);
                                    const onApprovalPending = latestParamsRef.current.onLaunchApprovalPending;
                                    if (!deferred || !onApprovalPending) throw error;
                                    // The approved receipt resumes this same custody and completion
                                    // closure, including attachments and first-turn admission.
                                    releaseUserRequestLease();
                                    const result = await awaitActionApprovalResult<SessionSpawnNewResultV1, SessionSpawnNewActionResult>({
                                        signal: sourceDraftCancellation.signal,
                                        execute: async callbacks => {
                                            onApprovalPending(createActionApprovalContinuation({
                                                artifactId: deferred.artifactId,
                                                actionId: 'session.spawn_new',
                                                scope: executionAccountScope,
                                                expectedRequestId: launchAttempt.attemptId,
                                                expectedInput: input,
                                                refreshAfterExecution: false,
                                                signal: sourceDraftCancellation.signal,
                                                onSucceeded: callbacks.onApprovalSucceeded,
                                                onFailed: callbacks.onApprovalFailed,
                                            }));
                                            return { approvalPending: true };
                                        },
                                        succeeded: value => ({ ok: true, result: value }),
                                        failed: (code, failure) => failure ?? { ok: false, errorCode: code, error: code },
                                        aborted: () => ({ ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' }),
                                    });
                                    return result;
                                }
                            },
                        });
                        if (execution.status === 'custody_unavailable') {
                            throw new Error(
                                execution.reason === 'corrupt'
                                    ? 'Saved launch recovery state is corrupt. No Session was started.'
                                    : 'This client cannot safely coordinate Session launch recovery. No Session was started.',
                            );
                        }
                        launchAttempt = adoptNewSessionLaunchAttemptCustody(launchAttempt, {
                            userAttemptId: execution.custody.userAttemptId,
                            spawnNonce: execution.custody.nonce,
                            createdSessionId: execution.custody.createdSessionId,
                            firstTurnLocalId: execution.custody.firstTurnLocalId,
                            attachmentMessageLocalId: execution.custody.attachmentMessageLocalId,
                        });
                        submittedLaunch.attempt(launchAttempt);
                        return execution;
                    } catch (error) {
                        if (!spawnInput.reviewHandover && adoptCanonicalActionOperationSettlement()) {
                            if (mountedRef.current) {
                                current.setIsCreating(false);
                            }
                            return null;
                        }
                        throw error;
                    } finally {
                        releaseUserRequestLease();
                    }
                })();
                if (execution === null) return;
                manualActionCustody = execution.custody;
                let actionResult = execution.action;
                // After presentation at commit, the launch settles on the destination the person now sees.
                presentedFirstTurn.observe(actionResult);
                const lateLaunchFailure = presentedFirstTurn.presented() !== null && isLaunchScopeStillCurrent()
                    && !(actionResult.ok && actionResult.result.type === 'success');
                // A route presentation unmounted the launcher, so the destination row carries the outcome.
                // An in-place host stays on screen: its alerts still speak, and Retry only while the
                // submitted draft is the one shown (a renewed draft must not re-run this launch).
                const launcherLeftForDestination = lateLaunchFailure && !presentsInPlaceRef.current;
                const launcherCanRetry = !lateLaunchFailure
                    || (presentsInPlaceRef.current && submittedLaunch.isSubmittedDraftShown());
                // A received creation fact transfers completion to the original
                // Account, even when route presentation has already unmounted.
                const canCompleteReceivedCreation = actionResult.ok && actionResult.result.type === 'success'
                    && presentedFirstTurn.ownsCompletion(isLaunchScopeStillCurrent())
                    && (capturedOrdinarySourceAccount != null || capturedOrdinaryTargetAccount != null)
                    && capturedOrdinarySourceAccount?.accountOnlyLifetime.isCurrent() !== false
                    && capturedOrdinaryTargetAccount?.accountOnlyLifetime.isCurrent() !== false;
                if ((!isLaunchScopeStillActive() || sourceDraftCancellation.signal.aborted) && !canCompleteReceivedCreation && !lateLaunchFailure) {
                    // Retiring the local observer cannot reject an attempt the
                    // canonical daemon operation already owns.
                    const canonicalSettlementAdopted = !spawnInput.reviewHandover && adoptCanonicalActionOperationSettlement();
                    if (!canonicalSettlementAdopted && mountedRef.current
                        && !actionResult.ok && actionResult.errorCode === 'action_account_scope_changed') {
                        // The custody owner refused dispatch, so there is no
                        // canonical operation to settle this mounted composer.
                        endLaunchAttempt(launchAttempt.attemptId);
                        alertActionFailure({ ...startFailureTitle(actionResult.errorCode), reason: resolveSessionSpawnNewActionFailureMessage(actionResult, 'details'),
                            code: actionResult.errorCode, requestId: actionResult.requestId,
                            failureCause: actionResult.failureCause, context: readSafeFailureDetails(actionResult.details),
                        }, launchDialogs.alert);
                    }
                    if (!canonicalSettlementAdopted && isLaunchScopeStillActive()
                        && actionResult.ok && actionResult.result.type === 'success') {
                        // A direct receipt still proves creation. Retire its local
                        // follow-up without borrowing replacement Account authority.
                        launchAttempt = markNewSessionLaunchAttemptCreated(launchAttempt, {
                            createdSessionId: actionResult.result.sessionId,
                        });
                        launchAttempt = markNewSessionLaunchAttemptFailed(launchAttempt, {
                            phase: 'uploading_attachments',
                            error: new Error('continuation_retired'),
                            retryable: false,
                        });
                        submittedLaunch.attempt(launchAttempt);
                    }
                    if (!canonicalSettlementAdopted && isLaunchScopeStillActive()
                        && actionResult.ok && actionResult.result.type === 'pending' && actionResult.result.outcome === 'unknown') {
                        // Retiring the Account aborted the request, so no receipt will arrive. The admitted
                        // spawn finishes on its own side; keep the attempt (and its creation key) so the next
                        // Start reconciles it, and leave `spawning` instead of waiting for a result.
                        launchAttempt = markNewSessionLaunchAttemptFailed(launchAttempt, {
                            phase: 'spawning',
                            error: new Error('continuation_retired'),
                            retryable: false,
                        });
                        submittedLaunch.attempt(launchAttempt);
                    }
                    if (mountedRef.current) {
                        current.setIsCreating(false);
                    }
                    return;
                }
                let observedCanonicalSettlement = false;
                if (!spawnInput.reviewHandover && actionResult.ok && actionResult.result.type === 'pending' && actionResult.result.outcome === 'accepted') {
                    const operation = await awaitManualSessionSpawnOperation(
                        executionAccountScope, launchAttempt.attemptId, sourceDraftCancellation.signal, spawnInput.executionTarget.machineId,
                    );
                    if (!operation || (!lateLaunchFailure && (!isLaunchScopeStillActive() || sourceDraftCancellation.signal.aborted))) {
                        adoptCanonicalActionOperationSettlement();
                        if (mountedRef.current) {
                            current.setIsCreating(false);
                        }
                        return;
                    }
                    observedCanonicalSettlement = true;
                    actionResult = 'type' in operation ? { ok: true, result: operation }
                        : projectManualSessionSpawnOperationResult(operation, spawnInput.executionTarget);
                }
                presentedFirstTurn.observe(actionResult);
                presentedFirstTurn.settle({ final: false });
                const spawnFailure = actionResult.ok
                    ? actionResult.result.type === 'error' ? actionResult.result : null
                    : readSessionSpawnNewFailure(actionResult);
                const refusalLaunchError = spawnFailure && 'launchError' in spawnFailure
                    ? spawnFailure.launchError
                    : undefined;
                const launchFailureCause = refusalLaunchError?.failureCause;
                const spawnFailureContext = {
                    ...readSafeFailureDetails(actionResult.ok ? spawnFailure : actionResult.details),
                    ...readSessionSpawnFailureTechnicalDetails(spawnFailure),
                    ...(launchFailureCause ? { causePhase: launchFailureCause.phase, reason: launchFailureCause.failureReason } : {}),
                };
                const refusedSessionId = createdSessionId ?? (spawnFailure && 'sessionId' in spawnFailure ? spawnFailure.sessionId : undefined);
                const hasCommittedSession = Boolean(refusedSessionId);
                const projectedFailure = spawnFailure ? projectSessionSpawnNewRefusalFailureV1(spawnFailure) : undefined;
                let terminalFailure = actionResult.ok ? projectedFailure : actionResult;
                if (terminalFailure && !terminalFailure.failureCause && projectedFailure?.failureCause) {
                    terminalFailure = { ...terminalFailure, failureCause: projectedFailure.failureCause };
                }
                if (terminalFailure) {
                    const baseFailure = hasCommittedSession ? undefined
                        : readTaskBaseMissingFailure(terminalFailure.failureCause?.errorCode ?? terminalFailure.errorCode);
                    if (baseFailure) {
                        endLaunchAttempt(launchAttempt.attemptId);
                        if (manualActionCustody?.terminalResult) {
                            try {
                                await completeManualSessionSpawnNewActionCustody(manualActionCustody);
                            } catch (error) {
                                captureExceptionIfEnabled(error, { tags: { area: 'new_session', action: 'complete_manual_spawn_custody' } });
                            }
                        }
                        throw baseFailure;
                    }
                    launchRefusal = { status: 'rejected', errorCode: terminalFailure.errorCode, failure: terminalFailure,
                        ...(refusedSessionId ? { sessionId: refusedSessionId } : {}) };
                }
                const poolFailure = spawnFailure && readSessionSpawnMultiProviderPoolFailure(spawnFailure);
                if (spawnFailure && poolFailure) {
                    endLaunchAttempt(launchAttempt.attemptId);
                    if (manualActionCustody?.terminalResult) await completeManualSessionSpawnNewActionCustody(manualActionCustody);
                    const selection = current.poolLaunchSelection;
                    const canEditSubmittedDraft = () => isLaunchScopeStillActive()
                        && mountedRef.current && submittedLaunch.isSubmittedDraftShown()
                        && (!current.draftScope || areServerAccountScopesEqual(current.draftScope, latestParamsRef.current.draftScope))
                        && readLaunchIntent(latestParamsRef.current) === submittedIntent.signature;
                    if (!launcherLeftForDestination) {
                        const failure = projectSessionSpawnNewRefusalFailureV1(spawnFailure);
                        showStartFailure({ ...startFailureTitle(failure.errorCode), code: failure.errorCode,
                            failureCause: failure.failureCause, context: spawnFailureContext,
                            reason: resolveSessionSpawnNewResultFailureMessage(spawnFailure),
                            requestId: !actionResult.ok ? actionResult.requestId : undefined,
                        }, false, {
                            ...(selection ? { action: { label: t('multiProviderPools.startWithoutPool'), onPress: () => {
                                if (!canEditSubmittedDraft()) return;
                                selection.clear();
                                setLaunchFailure(null);
                            } } } : {}),
                            ...(selection?.manage ? { secondaryAction: { label: t('multiProviderPools.manage'), onPress: () => {
                                if (canEditSubmittedDraft()) selection.manage?.(authoringDraft.multiProviderPoolId ?? selection.defaultPoolId);
                            } } } : {}),
                        });
                    }
                    current.setIsCreating(false);
                    return;
                }
                const refusalCause = spawnFailure && 'failureCause' in spawnFailure
                    ? spawnFailure.failureCause
                    : undefined;
                const contentRootPending = refusalCause?.errorCode === SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE
                    || refusalLaunchError?.code === SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE;
                if (spawnFailure && (contentRootPending || isSessionSpawnGuestReconnectFailure(spawnFailure))) {
                    launchAttempt = markNewSessionLaunchAttemptFailed(launchAttempt, {
                        phase: 'spawning', error: new Error('spawn_failed'), retryable: true,
                    });
                    submittedLaunch.attempt(launchAttempt);
                    const message = contentRootPending ? t('machineRequester.ownMachineKeyPending', {
                        machine: current.selectedMachine?.metadata?.displayName || current.selectedMachine?.metadata?.host
                            || t('machine.thisMachineInSentence'),
                        command: SESSION_CONTENT_ROOT_UPGRADE_COMMAND,
                    }) : resolveSessionSpawnNewResultFailureMessage(spawnFailure,
                        (!actionResult.ok ? actionResult.requestId : undefined)
                        ?? readManualSessionSpawnOperation(executionAccountScope, launchAttempt.attemptId)?.requestId
                        ?? launchAttempt.attemptId);
                    if (!launcherLeftForDestination) {
                        launchDialogs.alert(t('common.error'), message, [
                            ...(launcherCanRetry ? [{ text: t('common.retry'), onPress: () => {
                                if (isLaunchScopeStillActive()
                                    && readLaunchIntent(latestParamsRef.current) === submittedIntent.signature
                                    && areServerAccountScopesEqual(current.draftScope, latestParamsRef.current.draftScope)) {
                                    void handleCreateSession(opts);
                                }
                            } }] : []),
                            ...(contentRootPending ? [{ text: t('sessionInfo.viewMachine'), onPress: () => {
                                if (!isLaunchScopeStillActive()) return;
                                current.router.push(machinePageHref({ door: 'rail', target: {
                                    serverId: spawnInput.executionTarget.serverId, machineId: spawnInput.executionTarget.machineId,
                                } }) as never);
                            } }] : []),
                            { text: t('common.cancel'), style: 'cancel' },
                        ]);
                    }
                    current.setIsCreating(false);
                    return;
                }
                const startMachine = current.selectedMachine?.id === spawnInput.executionTarget.machineId
                    ? current.selectedMachine : undefined;
                const startsOnOwnMachine = Boolean(startMachine && isOwnMachine(executionAccountScope, startMachine));
                const describeSpawnFailure = (refusal: NonNullable<typeof spawnFailure>, requestId: string) => {
                    const { errorCode: code, failureCause } = projectSessionSpawnNewRefusalFailureV1(refusal);
                    return { ...startFailureTitle(code), code, failureCause, context: spawnFailureContext, requestId,
                        reason: resolveSessionSpawnNewResultFailureMessage(
                            refusal, undefined, 'details', current.sharedModelConnection, staticAgentId ?? current.agentType, current.configuredAgentTitle,
                            startsOnOwnMachine,
                        ),
                    };
                };
                if (spawnFailure?.code === 'machine_offline') {
                    launchAttempt = markNewSessionLaunchAttemptFailed(launchAttempt, {
                        phase: 'spawning', error: new Error(spawnFailure.code), retryable: spawnFailure.retryable,
                    });
                    if (spawnFailure.retryable) {
                        submittedLaunch.attempt(launchAttempt);
                    } else {
                        endLaunchAttempt(launchAttempt.attemptId);
                        if (manualActionCustody?.terminalResult) {
                            await completeManualSessionSpawnNewActionCustody(manualActionCustody);
                        }
                    }
                    if (!launcherLeftForDestination) {
                        const requestId = (!actionResult.ok ? actionResult.requestId : undefined)
                            ?? readManualSessionSpawnOperation(executionAccountScope, launchAttempt.attemptId)?.requestId
                            ?? launchAttempt.attemptId;
                        if (!hasCommittedSession && showBotStartRefusal(describeSpawnFailure(spawnFailure, requestId), spawnFailure.retryable && launcherCanRetry)) {
                            current.setIsCreating(false);
                            return;
                        }
                        showDaemonUnavailableAlert({
                            titleKey: 'errors.daemonUnavailableTitle',
                            bodyKey: 'newSession.daemonRpcUnavailableBody',
                            machine: current.selectedMachine,
                            onRetry: spawnFailure.retryable && launcherCanRetry ? () => { void handleCreateSession(opts); } : null,
                            shouldContinue: () => (
                                isLaunchScopeStillActive()
                                && readLaunchIntent(latestParamsRef.current) === submittedIntent.signature
                                && areServerAccountScopesEqual(current.draftScope, latestParamsRef.current.draftScope)
                            ),
                        });
                    }
                    current.setIsCreating(false);
                    return;
                }
                if (spawnFailure) {
                    const requestId = (!actionResult.ok ? actionResult.requestId : undefined)
                        ?? readManualSessionSpawnOperation(executionAccountScope, launchAttempt.attemptId)?.requestId
                        ?? launchAttempt.attemptId;
                    launchAttempt = markNewSessionLaunchAttemptFailed(launchAttempt, {
                        phase: 'spawning',
                        error: new Error(spawnFailure.code),
                        retryable: spawnFailure.retryable,
                    });
                    if (spawnFailure.retryable) {
                        submittedLaunch.attempt(launchAttempt);
                    } else {
                        endLaunchAttempt(launchAttempt.attemptId);
                        if (manualActionCustody?.terminalResult) {
                            await completeManualSessionSpawnNewActionCustody(manualActionCustody);
                        }
                    }
                    if ('terminalHostError' in spawnFailure && spawnFailure.terminalHostError?.kind === 'terminal_host_unavailable') {
                        launchDialogs.alert(
                            t('newSession.terminalHostUnavailableTitle'),
                            t('newSession.terminalHostUnavailableBody', {
                                host: TERMINAL_HOST_DISPLAY_NAMES[spawnFailure.terminalHostError.host],
                            }),
                        );
                        current.setIsCreating(false);
                        return;
                    }
                    const recoveryLifetime = captureActiveServerAccountScopeLifetime();
                    if (!launchOutlivesSurfaceRef.current && current.presentConnectedAccountPoolFailure?.(spawnFailure, (serviceId, binding) => {
                        if (mountedRef.current && submittedLaunch.isSubmittedDraftShown()) return false;
                        // A committed Session can retire/renew the launcher before its Pool refusal arrives.
                        // Recover through the ordinary draft owner instead of writing the retired screen's state.
                        seedAndOpenNewSession({
                            seed: { placement: { kind: 'exactTarget', serverId: resolvedTargetServerId,
                                    machineId: spawnInput.executionTarget.machineId } },
                            configurationDraft: buildNewSessionConfigurationDraft(buildNewSessionTempDataFromAuthoringDraft({
                                draft: { ...authoringDraft, connectedServices: { v: 2, bindingsByServiceId: {
                                    // The authored payload is JSON at this seam; the canonical ingress parser types it.
                                    ...ConnectedServiceBindingsV2IngressSchema.safeParse(authoringDraft.connectedServices).data?.bindingsByServiceId,
                                    [serviceId]: binding,
                                } } },
                                machineId: spawnInput.executionTarget.machineId,
                            })),
                            scope: current.draftScope ?? executionAccountScope,
                            isCurrent: () => recoveryLifetime?.isCurrent() === true
                                && areServerAccountScopesEqual(recoveryLifetime.scope, current.draftScope ?? executionAccountScope),
                            navigateToNewSession: ({ draftId }) => current.router.push({ pathname: '/new',
                                params: buildNewSessionLaunchRouteParams({ draftId, targetServerId: resolvedTargetServerId }) }),
                        });
                        return true;
                    })) {
                        current.setIsCreating(false);
                        return;
                    }
                    if (spawnFailure.code === 'spawn_failed' && spawnFailure.launchError?.profileRefusal) {
                        const failureScopeKey = buildLaunchErrorScopeKey(current, resolvedTargetServerId, 'profile');
                        if (isLaunchScopeStillActive()
                            && failureScopeKey === buildLaunchErrorScopeKey(latestParamsRef.current, undefined, 'profile')) {
                            const { code, profileRefusal } = spawnFailure.launchError;
                            const missingProgram = profileRefusal.reason === 'profile_program_path_missing' ? {
                                envKey: resolveAgentCliOverrideEnvKey(current.runtimeCarrierAgentId ?? staticAgentId ?? current.agentType),
                                details: { label: t('approvals.technicalDetails'), testID: 'new-session-start-failure-details',
                                    onPress: () => showActionFailureDetails({ code, failureCause: launchFailureCause?.actionCause,
                                        context: { ...spawnFailureContext, reason: profileRefusal.reason, requestId } }) },
                            } : undefined;
                            const message = missingProgram
                                ? readableActionFailure({ code, reason: selectedProfile?.id === profileRefusal.profileId
                                    ? t('newSession.startPresetProgramMissing', { presetName: selectedProfile.name })
                                    : t('newSession.startPresetUnavailable') }).reason ?? t('common.requestFailed')
                                : resolveSessionSpawnNewResultFailureMessage(spawnFailure, requestId);
                            setLaunchFailure({ kind: 'profile', scopeKey: failureScopeKey, profileId: profileRefusal.profileId,
                                message, profile: selectedProfile, missingProgram });
                        }
                        current.setIsCreating(false);
                        return;
                    }
                    if (spawnFailure.code === 'spawn_failed' && spawnFailure.providerError) {
                        const failureScopeKey = buildLaunchErrorScopeKey(current, resolvedTargetServerId);
                        if (
                            isLaunchScopeStillActive()
                            && failureScopeKey === buildLaunchErrorScopeKey(latestParamsRef.current)
                        ) {
                            setLaunchFailure({
                                kind: 'provider',
                                error: spawnFailure.providerError,
                                scopeKey: failureScopeKey,
                            });
                        }
                        current.setIsCreating(false);
                        return;
                    }
                    if (presentSessionCredentialReconnectFailure({
                        errorCode: spawnFailure.code === 'spawn_failed' ? spawnFailure.launchError?.code : undefined,
                        teamCredential: spawnFailure.code === 'spawn_failed' ? spawnFailure.launchError?.teamCredential : undefined,
                        message: resolveSessionSpawnNewResultFailureMessage(spawnFailure),
                    }, () => current.router.push('/(app)/settings/connected-services'), launchDialogs.alert)) {
                        current.setIsCreating(false);
                        return;
                    }
                    const agentRefusalCode = isMachineAgentStartRefusalCode(spawnFailure.code) ? spawnFailure.code
                        : isMachineAgentStartRefusalCode(refusalLaunchError?.code) ? refusalLaunchError.code : null;
                    const refusedAgentId = 'agentId' in spawnFailure ? spawnFailure.agentId
                        : agentRefusalCode ? staticAgentId ?? current.agentType : null;
                    const installFailureCode = readMachineAgentInstallFailureCode(spawnFailure);
                    if (embeddedHost?.kind === 'sideChat' && refusedAgentId && selectedMachineId && agentRefusalCode) {
                        const scopeKey = buildLaunchErrorScopeKey(current, resolvedTargetServerId, 'agent');
                        if (isLaunchScopeStillActive()
                            && scopeKey === buildLaunchErrorScopeKey(latestParamsRef.current, undefined, 'agent')) {
                            setLaunchFailure({ kind: 'agent', refusal: {
                                code: agentRefusalCode, agentId: refusedAgentId, failureCause: launchFailureCause, installFailureCode,
                            }, scopeKey });
                        }
                        current.setIsCreating(false);
                        return;
                    }
                    if (
                        refusedAgentId
                        && selectedMachineId
                        && presentMachineAgentStartRefusal({
                            code: agentRefusalCode,
                            failureCause: launchFailureCause,
                            installFailureCode,
                            agentId: refusedAgentId,
                            agentTitle: resolveAgentCatalogProjection(refusedAgentId, { enabledAgentIds: [] }).title,
                            machineName: current.selectedMachine ? getMachineSentenceName(current.selectedMachine) : selectedMachineId,
                            setupOwnerName: current.selectedMachine?.access?.role === 'use'
                                ? current.selectedMachine.access.custodian.displayName?.trim() || null : undefined,
                            setupTarget: hostSpawnExecutorRef.current ? null : { machineId: selectedMachineId, serverId: resolvedTargetServerId },
                            openSetup: (href) => current.router.push(href as never),
                        })
                    ) {
                        current.setIsCreating(false);
                        return;
                    }
                    // Whoever cancels the start knows why nothing started; their text is still in the composer.
                    if (spawnFailure.code !== 'cancelled' && !launcherLeftForDestination && !presentSessionSpawnNewAgentIsolationFailure(spawnFailure,
                        href => current.router.push(href), launchDialogs.alert,
                        requestId)) {
                        const failure = describeSpawnFailure(spawnFailure, requestId);
                        const isTargetRefusal = agentRefusalCode !== null || Boolean(refusalLaunchError?.spawnFailure || refusalLaunchError?.childExit)
                            || isRpcMachineAdmissionUnavailable(failure.code, failure.failureCause);
                        if (!isTargetRefusal || hasCommittedSession
                            || !showBotStartRefusal(failure, spawnFailure.retryable && launcherCanRetry)) {
                            showStartFailure(failure, spawnFailure.retryable);
                        }
                    }
                    current.setIsCreating(false);
                    return;
                }

                if (!actionResult.ok) {
                    if (spawnInput.reviewHandover) {
                        const details = readRecord(actionResult.details);
                        showHandoverFailure(launchAttempt, resolveSessionSpawnNewActionFailureMessage(actionResult, 'details'), actionResult.errorCode,
                            details.retryReviewHandover !== false && (retryableLaunchAttempt !== null || actionResult.effectAttempted !== false),
                            typeof details?.reviewHandoverSessionId === 'string' ? details.reviewHandoverSessionId : undefined);
                        current.setIsCreating(false);
                        return;
                    }
                    if (isActionApprovalDeclinedErrorCode(actionResult.errorCode)
                        || (observedCanonicalSettlement && actionResult.errorCode === 'action_cancelled')) {
                        endLaunchAttempt(launchAttempt.attemptId);
                        if (manualActionCustody) await completeManualSessionSpawnNewActionCustody(manualActionCustody);
                        manualActionCustody = null;
                        current.setIsCreating(false);
                        return;
                    }
                    if (!observedCanonicalSettlement && actionResult.errorCode === 'action_operation_result_unavailable'
                        && adoptCanonicalActionOperationSettlement()) {
                        if (mountedRef.current) {
                            current.setIsCreating(false);
                        }
                        return;
                    }
                    launchAttempt = markNewSessionLaunchAttemptFailed(launchAttempt, {
                        phase: 'spawning',
                        error: new Error(actionResult.error),
                        retryable: false,
                    });
                    endLaunchAttempt(launchAttempt.attemptId);
                    // An older CLI returning method-unavailable remains a typed
                    // Action failure; ordinary UI creation never falls back. A
                    // presented Session already says it on its first message.
                    if (!launcherLeftForDestination) {
                        const purpose = readSessionStartOwnAccountRecoveryV1(actionResult.details);
                        const offersOwnAccount = purpose && submittedLaunch.isSubmittedDraftShown()
                            && readLaunchIntent(latestParamsRef.current) === submittedIntent.signature;
                        if (offersOwnAccount) {
                            setLaunchFailure({ kind: 'connectedAccount', purpose, intent: submittedIntent.signature,
                                scopeKey: buildLaunchErrorScopeKey(current, resolvedTargetServerId, 'connectedAccount') });
                        }
                        const files = readSessionStartCopyPlacementAttachmentV1(spawnInput.sessionPlacement);
                        const failure = { ...startFailureTitle(actionResult.errorCode), reason: resolveSessionSpawnNewActionFailureMessage(actionResult, 'details', {
                            ...(startMachine ? { accessClass: startMachine.accessClass, displayName: readDisplayedMachineName(startMachine) } : {}),
                            ownMachine: startsOnOwnMachine,
                            ...(files ? { filesMachine: { machineId: files.machineId, displayName: readDisplayedMachineName(
                                resolveServerScopedMachine(storage.getState(), files.serverId, files.machineId)) } } : {}),
                        }),
                            code: actionResult.errorCode, requestId: actionResult.requestId, startsSession: true as const,
                            failureCause: actionResult.failureCause, context: spawnFailureContext,
                        };
                        if (offersOwnAccount) alertActionFailure(failure, launchDialogs.alert);
                        else showStartFailure(failure, true);
                    }
                    current.setIsCreating(false);
                    return;
                }
                if (actionResult.result.type === 'pending') {
                    launchAttempt = markNewSessionLaunchAttemptFailed(launchAttempt, {
                        phase: 'spawning',
                        error: new Error('Session creation is pending.'),
                        retryable: true,
                    });
                    submittedLaunch.attempt(launchAttempt);
                    if (!launcherLeftForDestination) {
                        showStartFailure({ title: t('newSession.launchStillPendingTitle'),
                            reason: resolveSessionSpawnNewResultFailureMessage(actionResult.result, undefined, 'details'),
                            code: 'pending', requestId: readManualSessionSpawnOperation(executionAccountScope, launchAttempt.attemptId)?.requestId
                                ?? launchAttempt.attemptId,
                        }, true);
                    }
                    current.setIsCreating(false);
                    return;
                }

                if (actionResult.result.type === 'success') {
                    if (opts?.botTemplatePreparedFirstInput && (actionResult.preparedFirstResendRequired || actionResult.result.waiting
                        || actionResult.result.initialInput.status === 'outcomeUnknown'
                        || actionResult.result.initialInput.status === 'rejected')) {
                        // The source draft keeps the text and creation key so the Home can return it on withdrawal.
                        if (actionResult.result.waiting && current.draftId && current.draftScope && canOpenCommittedSession()) {
                            const sessionId = actionResult.result.sessionId;
                            current.flushComposerInput?.();
                            await presentCreatedNewSession({
                                sessionId,
                                serverId: resolvedTargetServerId,
                                accountId: executionAccountScope.accountId,
                                requestId: readManualSessionSpawnOperation(executionAccountScope, launchAttempt.attemptId)?.requestId
                                    ?? launchAttempt.attemptId,
                                router: launchRouter,
                                href: buildScopedSessionRouteHref({
                                    sessionId,
                                    serverId: resolvedTargetServerId,
                                    query: {
                                        preparedBotDraftId: current.draftId,
                                        ...(current.draftScope.serverId !== resolvedTargetServerId ? {
                                            preparedBotDraftServerId: current.draftScope.serverId,
                                            preparedBotDraftAccountId: current.draftScope.accountId,
                                        } : {}),
                                    },
                                }),
                                isStillActive: canOpenCommittedSession,
                                keepSourceIfUnavailable: true,
                            });
                        }
                        current.setIsCreating(false);
                        return;
                    }
                    createdSessionId = actionResult.result.sessionId;
                    createdForThisSend = actionResult.result.disposition === 'created' && !execution.replayed && !current.sourceContext?.continuation;
                    const includeSummary = formatWorktreeIncludeSummary(actionResult.result.worktreeInclude);
                    if (includeSummary && isLaunchScopeStillCurrent()) {
                        publishPresentationNotice({
                            key: `worktree-include:${createdSessionId}`,
                            severity: actionResult.result.worktreeInclude?.refusedPaths.length ? 'warning' : 'info',
                            message: includeSummary,
                        });
                    }
                    // Continue after a failed resume: to the person it is the same Session.
                    if (current.sourceContext?.continuation) {
                        fireAndForget(moveSessionApprovalConsentsOnContinue({ scope: executionAccountScope,
                            fromSessionId: current.sourceContext.sourceSessionId, toSessionId: createdSessionId }),
                            { tag: 'newSession.continuation.sessionApprovalConsents' });
                    }
                    const agentUpdate = actionResult.result.agentUpdate ?? managedAgentUpdate;
                    if (agentUpdate) {
                        presentMachineAgentUpdateNotice({
                            status: agentUpdate.status,
                            requestId: agentUpdate.requestId
                                ?? readManualSessionSpawnOperation(executionAccountScope, launchAttempt.attemptId)?.requestId
                                ?? launchAttempt.attemptId,
                            agentTitle: resolveAgentCatalogProjection(agentUpdate.agentId, { enabledAgentIds: [] }).title,
                            machineName: current.selectedMachine ? getMachineSentenceName(current.selectedMachine) : selectedMachineId,
                        });
                    }
                    initialInputResult = await confirmNewSessionFirstTurn({ sessionId: createdSessionId, authorScope: executionAccountScope,
                        text: spawnInput.initialInput?.text }, actionResult.result.initialInput);
                    if (spawnInput.reviewHandover && (initialInputResult.status === 'rejected' || initialInputResult.status === 'outcomeUnknown')) {
                        showHandoverFailure(launchAttempt, resolveSessionSpawnNewInitialInputFailureMessage(initialInputResult,
                            t('newSession.initialInputNotConfirmed')), initialInputResult.code, true, createdSessionId);
                        current.setIsCreating(false);
                        return;
                    }
                    initialInputLocalId = initialInputResult.status === 'accepted' || initialInputResult.status === 'alreadyAccepted'
                        ? initialInputResult.localId
                        : null;
                    if (initialInputLocalId !== null) linkAcceptedSuggestion?.(executionAccountScope.serverId, createdSessionId);
                    initialInputWasNotAccepted = Boolean(spawnInput.initialInput) && initialInputLocalId === null;
                    if (launchAttempt.createdSessionId !== createdSessionId) {
                        launchAttempt = markNewSessionLaunchAttemptCreated(launchAttempt, { createdSessionId });
                        submittedLaunch.attempt(launchAttempt);
                    }
                }
            }

            if (createdSessionId) {
                if (!presentedFirstTurn.ownsCompletion(isLaunchScopeStillCurrent())) {
                    submittedLaunch.attempt(null);
                    current.setIsCreating(false);
                    return;
                }
                // Hosts and recovered custody may return success without a live acceptance observer.
                handOffBeforeFollowUp?.();
                if (initialInputWasNotAccepted) {
                    const initialInputFailure = initialInputResult?.status === 'rejected' || initialInputResult?.status === 'outcomeUnknown'
                        ? initialInputResult : null;
                    // Preserve the draft and distinguish a proven rejection from
                    // uncertain admission before navigation unmounts the launcher.
                    preserveCreatedSessionDraftAfterUnacceptedFirstTurn({
                        sessionId: createdSessionId,
                        draftText: initialMessageText || sessionPrompt,
                        scope: executionAccountScope,
                    });
                    const rejectionLabel = getFirstTurnRefusalLabelKey(initialInputFailure);
                    const message = t(rejectionLabel ?? 'newSession.initialInputNotConfirmed');
                    // The Session exists and the draft is kept, so the title names what happened to the
                    // first message, never a bare "Error" (DESIGN.md error copy; lab `convo-ST`).
                    launchDialogs.alert(
                        t(rejectionLabel ? 'newSession.initialInputRejectedTitle' : 'newSession.initialInputNotConfirmedTitle'),
                        initialInputFailure ? resolveSessionSpawnNewInitialInputFailureMessage(initialInputFailure, message) : message,
                    );
                }
                fireAndForget(applyAuthoringMemory({ lastUsedProfile: current.selectedProfileId }), { tag: 'useCreateNewSession.lastUsedProfile' });
                const spawnedBackendTargetKey = resolveBackendTargetKeyV2(selectedBackendTarget);
                const modelPolicyAgentId = current.staticAgentId ?? current.agentType;
                const modelsSeed = buildSessionModelsSeedRequest({
                    agentId: modelPolicyAgentId,
                    currentTargetKey: spawnedBackendTargetKey,
                    preflightTargetKey: current.preflightModelsTargetKey ?? null,
                    preflightModels: current.preflightModels,
                    currentModelId: spawnModelSelection?.ref.modelId ?? 'default',
                    hasCuratedStaticModels: getModelOptionsForAgentType(modelPolicyAgentId)
                        .some((option) => option.value !== 'default'),
                    updatedAt: spawnPermissionModeUpdatedAt,
                });
                const modesSeed = buildSessionModesSeedRequest({
                    agentId: modelPolicyAgentId,
                    preflightModes: current.preflightSessionModes,
                    updatedAt: spawnPermissionModeUpdatedAt,
                });
                if (modelsSeed || modesSeed) {
                    fireAndForget(publishSessionModelsSeedToMetadata({
                        sessionId: createdSessionId,
                        serverId: resolvedTargetServerId,
                        seed: modelsSeed,
                        modes: modesSeed,
                        updateSessionMetadataWithRetry: (sessionId, updater, options) => (
                            sync.patchSessionMetadataWithRetry(sessionId, updater, options)
                        ),
                    }), {
                        tag: 'new-session-model-list-seed',
                        onError: captureExceptionIfEnabled,
                    });
                }
                let postSpawnFollowUpError: unknown = null;
                // Set once the Task went back with its refused first message: this start is over and the next Send begins a new one.
                let firstMessageReturned = false;
                let deferredTemplateDeliveryFailed = false;
                let deferredTaskTakeReceipt: TaskTakeFirstTurnReceipt | undefined;
                let retainedTaskFirstMessage = false;
                const postSpawnFollowUpRetryRef: { current: (() => Promise<void>) | null } = { current: null };
                let suppressPostSpawnFollowUpAlert = false;
                let postSpawnFailurePhase: 'created' | 'uploading_attachments' = 'created';
                let postSpawnSessionRouteSuffix = '';
                let postSpawnReplacementHref: string | null = null;
                const presentedAtCommit = presentedFirstTurn.presented()?.sessionId === createdSessionId
                    ? presentedFirstTurn.presented() : null;
                let createdSessionRouteOpened = presentedAtCommit !== null;

                const buildCreatedSessionRoute = () => buildCreatedNewSessionHref({
                    sessionId: createdSessionId,
                    serverId: resolvedTargetServerId,
                    suffix: postSpawnSessionRouteSuffix,
                    destination: createdDestination,
                });

                const settledFirstTurnLocalId = initialInputResult?.status === 'outcomeUnknown'
                    ? initialInputResult.localId : initialInputLocalId ?? launchAttempt.firstTurnLocalId;
                const projectCreatedSessionFirstTurnForRoute = (): void => {
                    if (!firstTurnPresentationText || (!initialInputLocalId && !initialInputWasNotAccepted)) {
                        return;
                    }
                    projectSettledNewSessionFirstTurn({
                        authorScope: executionAccountScope,
                        sessionId: createdSessionId,
                        localId: settledFirstTurnLocalId,
                        text: initialInputWasNotAccepted ? titleDirective?.body ?? initialMessageText : firstTurnPresentationText,
                        displayText: firstTurnPresentationText,
                        fallbackAgentId: current.agentType,
                        fallbackPermissionMode: current.permissionMode,
                        fallbackModelMode: current.modelMode,
                    }, initialInputResult, authoredFirstInput);
                };

                const presentCreatedSessionRoute = async (options?: Readonly<{ projectFirstTurn?: boolean }>) => {
                    const presentation = await presentCreatedNewSession({
                        sessionId: createdSessionId,
                        serverId: resolvedTargetServerId,
                        accountId: executionAccountScope.accountId,
                        requestId: readManualSessionSpawnOperation(executionAccountScope, launchAttempt.attemptId)?.requestId
                            ?? launchAttempt.attemptId,
                        router: launchRouter,
                        href: postSpawnReplacementHref ?? buildCreatedSessionRoute(),
                        isStillActive: isLaunchScopeStillActive,
                        prepareDestination: options?.projectFirstTurn === true || initialInputLocalId !== null || initialInputWasNotAccepted
                            ? projectCreatedSessionFirstTurnForRoute
                            : undefined,
                    });
                    createdSessionRouteOpened = presentation === 'opened';
                    return presentation;
                };

                if (presentedAtCommit) {
                    // Settle the launch-owned row in place if the committed Session is already open.
                    if (presentedAtCommit.firstTurnLocalId && presentedAtCommit.firstTurnLocalId !== settledFirstTurnLocalId) {
                        clearLaunchingNewSessionFirstTurn({ sessionId: createdSessionId, localId: presentedAtCommit.firstTurnLocalId });
                    }
                    projectCreatedSessionFirstTurnForRoute();
                    presentedFirstTurn.markSettled();
                }

                const runAfterCreatedFollowUp = async (): Promise<void> => {
                    const cancellation = new AbortController();
                    const accounts = [capturedOrdinarySourceAccount, capturedOrdinaryTargetAccount].filter(
                        (account): account is LazyActionAccountContext => account != null,
                    );
                    const retirements = accounts.map(account => account.accountOnlyLifetime.onRetire(() => cancellation.abort()));
                    // Pre-Session embedded creation has host-owned authority in
                    // place of UI Account custody and remains bound to that host.
                    const abortFromHost = () => cancellation.abort();
                    if (accounts.length === 0) {
                        sourceDraftCancellation.signal.addEventListener('abort', abortFromHost, { once: true });
                        if (sourceDraftCancellation.signal.aborted) cancellation.abort();
                    }
                    // A replay of this follow-up may follow a Send whose outcome was unknown.
                    const replay = !createdForThisSend;
                    const archiveOnFirstRefusal = canArchiveRefusedTaskSession && createdForThisSend && initialInputResult?.status === 'notRequested';
                    createdForThisSend = false;
                    try {
                        cancellation.signal.throwIfAborted();
                        // This is the incumbent post-create setup checkpoint. A
                        // retained retry must not replay a completed built-in action.
                        postSpawnFailurePhase = 'uploading_attachments';
                        if (current.authoringOrigin) {
                            const custodyState = manualActionCustody ? null : readSpawnAttemptCustodyState(executionAccountScope);
                            const retained = custodyState?.status === 'valid' ? Object.values(custodyState.attempts).filter(
                                attempt => attempt.userAttemptId === launchAttempt.attemptId && attempt.machineId === selectedMachineId,
                            ) : [];
                            await persistCreatedSessionAuthoringOrigin({
                                sessionId: createdSessionId,
                                serverId: resolvedTargetServerId,
                                origin: current.authoringOrigin,
                                originPersistence: manualActionCustody?.authoringOriginPersistence
                                    ?? (retained.length === 1 ? retained[0]?.authoringOriginPersistence : undefined) ?? 'unknown',
                                shouldContinue: () => authoringOriginLifetime?.isCurrent() === true && isLaunchScopeStillActive(),
                                updateSessionMetadataWithRetry: sync.patchSessionMetadataWithRetry,
                            });
                        }
                        const settleSeededAction = () => runSeededPostCreateAction({
                            scope: executionAccountScope,
                            sessionId: createdSessionId,
                            firstInputId: launchAttempt.firstTurnLocalId,
                            // The admitted start already knows the Machine, even before the Session projects locally.
                            machineId: launchAttempt.submittedStart?.executionTarget.machineId,
                            sessionAlreadyCreated: true,
                            requestId: readManualSessionSpawnOperation(executionAccountScope, launchAttempt.attemptId)?.requestId
                                ?? launchAttempt.attemptId,
                            signal: cancellation.signal,
                            alert: launchDialogs.alert,
                        });
                        const taskFirstTurn = {
                            scope: executionAccountScope, sessionId: createdSessionId, localId: launchAttempt.firstTurnLocalId,
                            structuredInput: opts?.initialInputStructuredInput,
                            text: titleDirective?.body ?? initialMessageText,
                        };
                        let prerequisite: Awaited<ReturnType<typeof settleSeededAction>>;
                        try {
                            prerequisite = beforeFirstMessage ? await settleSeededAction() : undefined;
                        } catch (error) {
                            if (unconfirmedTaskTake && !cancellation.signal.aborted && isLaunchScopeStillActive()) {
                                retainedTaskFirstMessage = await retainUnconfirmedTaskFirstTurn(taskFirstTurn);
                                if (retainedTaskFirstMessage) return;
                            }
                            throw error;
                        }
                        deferredTaskTakeReceipt = followUpOwnsFirstMessage ? prerequisite?.receipt : undefined;
                        const firstTurn = {
                            ...taskFirstTurn,
                            structuredInput: addTaskTakeToFirstTurn(taskFirstTurn.structuredInput, taskFirstTurn.localId, prerequisite?.receipt),
                        };
                        const release = prerequisite?.releaseStartPrerequisite;
                        const releaseRefusedInput = release && (async () => {
                            if (!await release()) return false;
                            endLaunchAttempt(launchAttempt.attemptId);
                            firstMessageReturned = true;
                            return true;
                        });
                        if (beforeFirstMessage) await runBuiltInPostSpawnFollowUp();
                        try {
                            await opts?.afterCreated?.({
                                planFirstText,
                                taskTakeReceipt: deferredTaskTakeReceipt,
                                ...(followUpOwnsFirstMessage && submittedPostCreateAction && 'intent' in submittedPostCreateAction
                                    && submittedPostCreateAction.intent.firstInputIdPath !== undefined
                                    ? { firstMessageLocalId: firstTurn.localId } : {}),
                                sessionId: createdSessionId,
                                sessionTarget: { ...executionAccountScope, sessionId: createdSessionId },
                                signal: cancellation.signal,
                                effectiveSpawnServerId: resolvedTargetServerId,
                                launchAttempt,
                                ...(linkAcceptedSuggestion ? { onFirstTurnAccepted: () => linkAcceptedSuggestion(executionAccountScope.serverId, createdSessionId) } : {}),
                            });
                        } catch (error) {
                            deferredTemplateDeliveryFailed = Boolean(opts?.deferredTemplateFirstMessage) && !cancellation.signal.aborted;
                            // A template keeps its first message in the new Session, so the work stays there too.
                            if (!opts?.deferredTemplateFirstMessage) await giveBackAfterRefusal(error, releaseRefusedInput);
                            throw error;
                        }
                        if (beforeFirstMessage && !followUpOwnsFirstMessage) {
                            try {
                                await deliverDeferredFirstMessage({
                                    ...firstTurn, serverId: resolvedTargetServerId,
                                    onFirstTurnAccepted: linkAcceptedSuggestion && (() => linkAcceptedSuggestion(executionAccountScope.serverId, createdSessionId)),
                                }, releaseRefusedInput, replay ? {
                                    scope: executionAccountScope, signal: cancellation.signal, isCurrent: isLaunchScopeStillActive,
                                } : undefined);
                            } catch (error) {
                                if (!cancellation.signal.aborted && isLaunchScopeStillActive()
                                    && !isSessionInputClearlyRefusedV1(parseActionExecuteFailure(error))) {
                                    retainedTaskFirstMessage = await retainUnconfirmedTaskFirstTurn(firstTurn, true);
                                    if (retainedTaskFirstMessage) return;
                                }
                                throw error;
                            }
                        } else if (!beforeFirstMessage && hasSeededPostCreateAction) await settleSeededAction();
                    } catch (error) {
                        postSpawnFollowUpError = error;
                        postSpawnFollowUpRetryRef.current = firstMessageReturned
                            ? null : runAfterCreatedFollowUp;
                        if (firstMessageReturned && archiveOnFirstRefusal) {
                            await archiveEmptySessionAfterTaskRefusal(executionAccountScope, createdSessionId, cancellation.signal);
                        }
                        throw error;
                    } finally {
                        for (const retirement of retirements) retirement.dispose();
                        sourceDraftCancellation.signal.removeEventListener('abort', abortFromHost);
                    }
                };
                const hasPostCreateFollowUp = current.authoringOrigin || opts?.afterCreated || hasSeededPostCreateAction;
                const createdSessionCompletion = createCreatedNewSessionCompletion({
                    ...(hasPostCreateFollowUp ? { followUp: runAfterCreatedFollowUp } : {}),
                    present: () => presentCreatedSessionRoute(),
                });

                const runBuiltInPostSpawnFollowUp = async (): Promise<void> => {
                    if (resolvedInitialMessage?.kind === 'action') {
                        const actionExecutor = createLazyDefaultActionExecutor({
                            resolveServerIdForSessionId: (sessionId) => {
                                if (sessionId === createdSessionId && resolvedTargetServerId) {
                                    return resolvedTargetServerId;
                                }
                                return resolveServerIdForSessionIdFromLocalCache(sessionId);
                            },
                            openSession: (sessionId, options) => {
                                postSpawnReplacementHref = buildScopedSessionRouteHref({
                                    sessionId,
                                    query: options?.query,
                                    serverId: options?.serverId
                                        ?? (sessionId === createdSessionId
                                            ? resolvedTargetServerId
                                            : resolveServerIdForSessionIdFromLocalCache(sessionId)),
                                });
                            },
                            openRoute: (route) => {
                                postSpawnReplacementHref = route;
                            },
                        });

                        await executeSessionComposerResolution({
                            resolved: resolvedInitialMessage,
                            sessionId: createdSessionId,
                            accountScope: executionAccountScope,
                            openExecutionRunDraft,
                            agentId: current.agentType,
                            backendTarget,
                            permissionMode: current.permissionMode,
                            actionExecutor,
                            previousMessage: sessionPrompt,
                            setMessage: () => {},
                            clearDraft: () => {},
                            trackMessageSent: () => {},
                            navigateToRuns: () => {
                                postSpawnSessionRouteSuffix = '/runs';
                            },
                            throwOnActionRefusal: true,
                            modalAlert: (title, message) => launchDialogs.alert(title, message),
                        });
                    }
                };

                const shouldRunBuiltInPostSpawnFollowUp = !beforeFirstMessage && !retryableLaunchAttempt?.phaseErrors.uploading_attachments;
                if (shouldRunBuiltInPostSpawnFollowUp) {
                    try {
                        await runBuiltInPostSpawnFollowUp();
                    } catch (error) {
                        postSpawnFailurePhase = 'created';
                        postSpawnFollowUpError = error;
                        postSpawnFollowUpRetryRef.current = async () => {
                            await runBuiltInPostSpawnFollowUp();
                            await runAfterCreatedFollowUp();
                        };
                    }
                }

                storage.getState().updateSessionPermissionMode(createdSessionId, current.permissionMode);
                if (staticAgentId && getAgentCore(staticAgentId)?.model?.supportsSelection !== false && current.modelMode && current.modelMode !== 'default') {
                    storage.getState().updateSessionModelMode(createdSessionId, current.modelMode);
                }

                if (!postSpawnFollowUpError && hasPostCreateFollowUp) {
                    try {
                        await createdSessionCompletion.followUp();
                    } catch (error) {
                        postSpawnFollowUpError = error;
                    }
                }

                const classifyCurrentPostSpawnFailure = (failure: unknown) => classifyLaunchRetryFailure({
                    phase: postSpawnFailurePhase === 'uploading_attachments' ? 'upload' : 'send',
                    failure,
                });

                while (
                    postSpawnFollowUpError
                    && !launchOutlivesSurfaceRef.current
                    && !deferredTemplateDeliveryFailed
                    && postSpawnFollowUpRetryRef.current
                ) {
                    const retryFailureClassification = classifyCurrentPostSpawnFailure(postSpawnFollowUpError);
                    if (retryFailureClassification.kind !== 'retryable') {
                        break;
                    }
                    // Recovery must not consume the draft while this launch still owns the first turn.
                    const retryResolution = await promptDaemonUnavailableRetry({
                        titleKey: retryFailureClassification.titleKey,
                        bodyKey: retryFailureClassification.bodyKey,
                        machine: current.selectedMachine,
                    });
                    suppressPostSpawnFollowUpAlert = true;

                    if (retryResolution !== 'retry' || !mountedRef.current) {
                        break;
                    }

                    if (!isLaunchScopeStillActive()) {
                        postSpawnFollowUpError = null;
                        postSpawnFollowUpRetryRef.current = null;
                        suppressPostSpawnFollowUpAlert = true;
                        break;
                    }

                    const retryFollowUp = postSpawnFollowUpRetryRef.current;
                    try {
                        await retryFollowUp();
                        postSpawnFollowUpError = null;
                        postSpawnFollowUpRetryRef.current = null;
                    } catch (error) {
                        suppressPostSpawnFollowUpAlert = false;
                        if (!postSpawnFollowUpError) {
                            postSpawnFollowUpError = error;
                        }
                    }
                }

                if (!presentedFirstTurn.ownsCompletion(isLaunchScopeStillCurrent())) {
                    submittedLaunch.attempt(null);
                    current.setIsCreating(false);
                    return;
                }

                const deferredFirstMessage = opts?.deferredTemplateFirstMessage;
                const deferredFirstMessageDrafts = deferredTemplateDeliveryFailed
                    ? readRecoverableAttachmentDrafts(postSpawnFollowUpError) ?? deferredFirstMessage?.drafts ?? []
                    : [];
                const deferredTaskAttachment = addTaskTakeToFirstTurn(undefined, launchAttempt.firstTurnLocalId, deferredTaskTakeReceipt)
                    ?.composerAttachments?.[0];
                const deferredFirstMessageRetained = deferredTemplateDeliveryFailed && deferredFirstMessage && isLaunchScopeStillActive()
                    && preserveCreatedSessionDraftAfterUnacceptedFirstTurn({
                        scope: executionAccountScope, sessionId: createdSessionId, draftText: planFirstText ?? deferredFirstMessage.text,
                        messageLocalId: launchAttempt.firstTurnLocalId, attachmentDrafts: deferredFirstMessageDrafts,
                        mentions: deferredFirstMessage.mentions,
                        attachments: deferredTaskAttachment
                            ? [...(deferredFirstMessage.attachments ?? []), StrictJsonValueSchema.parse(deferredTaskAttachment)]
                            : deferredFirstMessage.attachments,
                        reviewComments: deferredFirstMessage.reviewComments,
                    });
                if (retainedTaskFirstMessage) {
                    if ((!opts?.deferAcceptedDraftClearToDocument) && mountedRef.current && submittedLaunch.isSubmittedDraftShown()) {
                        current.disableDraftPersistence?.();
                    }
                    launchedDraftCleared = isLaunchScopeStillCurrent();
                    await clearCompletedDraft(launchAttempt.attemptId);
                    reportAfterCreatedSettlement({ status: 'rejected', sessionId: createdSessionId, transferredFirstMessageDrafts: true });
                    launchAttempt = markNewSessionLaunchAttemptComplete(launchAttempt);
                    if (waitsForComposerFollowUp && !unconfirmedTaskTake) handOffAdmittedLaunch();
                } else if (deferredFirstMessageRetained && deferredFirstMessage) {
                    const address = { kind: 'session' as const, sessionId: createdSessionId };
                    if (deferredFirstMessageDrafts.length > 0) {
                        await preserveCreatedSessionPictureDrafts({ scope: executionAccountScope, sessionId: createdSessionId,
                            drafts: deferredFirstMessageDrafts });
                    }
                    if (!isLaunchScopeStillActive()) return;
                    await flushSessionDraftLocally({ scope: executionAccountScope, address });
                    if (!isLaunchScopeStillActive()) return;
                    if (!opts?.submittedComposerCurrentness && mountedRef.current && submittedLaunch.isSubmittedDraftShown()) {
                        current.disableDraftPersistence?.();
                    }
                    launchedDraftCleared = isLaunchScopeStillCurrent();
                    await clearCompletedDraft(launchAttempt.attemptId);
                    reportAfterCreatedSettlement({ status: 'rejected', transferredFirstMessageDrafts: true });
                    launchAttempt = markNewSessionLaunchAttemptComplete(launchAttempt);
                } else if (postSpawnFollowUpError) {
                    const draftScope = current.draftScope;
                    if (draftScope) {
                        actionOperationStore.markFollowUpNeedsAttention({
                            serverId: executionAccountScope.serverId,
                            accountId: executionAccountScope.accountId,
                            requestId: readManualSessionSpawnOperation(executionAccountScope, launchAttempt.attemptId)?.requestId
                                ?? launchAttempt.attemptId,
                            message: createdSessionPrerequisiteRefusal?.failure === postSpawnFollowUpError
                                ? createdSessionPrerequisiteRefusal.reason : resolvePostCreateFollowUpMessage(postSpawnFollowUpError),
                        });
                    }
                    const retryFailureClassification = classifyCurrentPostSpawnFailure(postSpawnFollowUpError);
                    const homeUnavailable = readRpcErrorCode(postSpawnFollowUpError) === 'target_unavailable';
                    if (!firstMessageReturned) {
                        launchAttempt = markNewSessionLaunchAttemptFailed(launchAttempt, {
                            phase: postSpawnFailurePhase,
                            error: postSpawnFollowUpError,
                            retryable: homeUnavailable || retryFailureClassification.kind === 'retryable',
                        });
                        submittedLaunch.attempt(launchAttempt);
                    }
                    if (!suppressPostSpawnFollowUpAlert && !showCreatedSessionPrerequisiteRefusal(postSpawnFollowUpError)) {
                        if (homeUnavailable) {
                            const failure = normalizeActionExecutorThrownError(postSpawnFollowUpError);
                            showStartFailure({
                                reason: t('inbox.actionOperations.followUpNeedsAttention'),
                                code: failure.errorCode, requestId: failure.requestId, failureCause: failure.failureCause,
                                context: readSafeFailureDetails(failure.details),
                            }, true);
                        } else {
                            launchDialogs.alert(
                                t(firstMessageReturned
                                    ? 'newSession.initialInputRejectedTitle' : 'common.error'),
                                describePostSpawnFollowUpError(postSpawnFollowUpError),
                            );
                        }
                    }
                    if (mountedRef.current) {
                        current.setIsCreating(false);
                    }
                    return;
                } else {
                    if (recoveredManagedStart) {
                        const original = recoveredManagedStart;
                        const text = readCapturedNewSessionFirstTurnText({
                            scope: original.scope, draftId: original.draftId, launchUserAttemptId: original.requestId,
                        });
                        if (text) {
                            const arrived = await hasManualNewSessionFirstTurnArrived({
                                sessionId: createdSessionId, authorScope: executionAccountScope, requestId: original.requestId,
                            });
                            if (!isLaunchScopeStillActive()) return;
                            if (arrived) linkAcceptedSuggestion?.(executionAccountScope.serverId, createdSessionId);
                            else await preserveRecoveredNewSessionFirstTurnDraft({
                                sourceScope: original.scope, draftId: original.draftId, destinationScope: executionAccountScope,
                                sessionId: createdSessionId, text,
                            });
                        }
                        if (!isLaunchScopeStillActive()) return;
                    }
                    if (hostSpawnExecutorRef.current && current.draftScope && current.draftId && isLaunchScopeStillActive()) {
                        current.flushComposerInput?.();
                        preserveCreatedSessionSuccessorDraft({
                            scope: current.draftScope,
                            draftId: current.draftId,
                            launchUserAttemptId: launchAttempt.attemptId,
                            sessionId: createdSessionId,
                        });
                    }
                    launchAttempt = markNewSessionLaunchAttemptComplete(launchAttempt);
                    // Draft consumption belongs to successful launch settlement. Destination hydration
                    // and opening are independent, and later edits still belong to the draft.
                    if ((!opts?.deferAcceptedDraftClearToDocument || recoveredManagedStart) && mountedRef.current && submittedLaunch.isSubmittedDraftShown()) {
                        current.disableDraftPersistence?.();
                    }
                    launchedDraftCleared = isLaunchScopeStillCurrent();
                    await clearCompletedDraft(launchAttempt.attemptId);
                    if (waitsForComposerFollowUp) handOffAdmittedLaunch();
                    if (opts?.onAfterCreatedSettled && isLaunchScopeStillActive()) {
                        reportAfterCreatedSettlement(initialInputWasNotAccepted
                            ? { status: 'rejected', sessionId: createdSessionId,
                                ...(initialInputResult?.status === 'rejected' || initialInputResult?.status === 'outcomeUnknown'
                                    ? { errorCode: initialInputResult.code } : {}) }
                            : reopensManagedSession && opts.deferAcceptedDraftClearToDocument
                                ? { status: 'rejected' }
                                : { status: 'accepted', sessionId: createdSessionId });
                    }
                }

                if (!createdSessionRouteOpened && isLaunchScopeStillActive()) {
                    try {
                        await createdSessionCompletion.present();
                    } catch (error) {
                        if (!isLaunchScopeStillActive()) {
                            submittedLaunch.attempt(null);
                            current.setIsCreating(false);
                            return;
                        }
                        throw error;
                    }
                }
                if (manualActionCustody) {
                    await completeManualSessionSpawnNewActionCustody(manualActionCustody);
                    manualActionCustody = null;
                }
                submittedLaunch.attempt(null);
            } else {
                throw new Error('Created session ID is required to complete launch.');
            }
        } catch (error) {
            captureExceptionIfEnabled(error, {
                tags: {
                    area: 'new_session',
                    action: 'create_session',
                },
                extra: {
                    phase: 'create_session',
                },
            });
            if (!mountedRef.current && !launchOutlivesSurfaceRef.current) return;
            if (showCreatedSessionPrerequisiteRefusal(error)) {
                latestParamsRef.current.setIsCreating(false);
                return;
            }
            // Instructions that could not be prepared keep the draft and say so (60s2/61s1).
            // A thrown launch failure reads as its typed refusal's copy, or else the start-failure sentence;
            // exception text ("Failed to fetch") and codes stay behind Technical details, never in the body.
            const failure = normalizeActionExecutorThrownError(error);
            launchRefusal ??= { status: 'rejected', errorCode: failure.errorCode, failure: { ok: false, ...failure } };
            const taskRefusalMessage = composerTaskStartRefusal?.error === error ? composerTaskStartRefusal?.message : undefined;
            showStartFailure({
                ...(taskRefusalMessage === undefined ? startFailureTitle(failure.errorCode) : {}),
                reason: taskRefusalMessage ?? (error instanceof NewSessionInstructionsPreparationError ? t('bots.create.documentFailed')
                    : resolveActionExecutionErrorMessage(error,
                        resolveSessionSpawnNewActionFailureMessage({ ok: false, ...failure }, 'details'),
                        { spawnCodePlacement: 'details' })),
                code: failure.errorCode, requestId: failure.requestId,
                failureCause: failure.failureCause, context: {
                    ...readSafeFailureDetails(failure.details),
                    ...readSessionSpawnFailureTechnicalDetails({ ok: false, ...failure }),
                },
            }, true);
            latestParamsRef.current.setIsCreating(false);
        } finally {
            try {
                settlePresentedFirstTurnOnExit?.();
            } catch (error) {
                captureExceptionIfEnabled(error, { tags: { area: 'new_session', action: 'settle_presented_first_turn' } });
            }
            disposeOrdinaryDraftLifetime?.();
            capturedOrdinarySourceAccount?.dispose();
            capturedOrdinaryTargetAccount?.dispose();
            if (!settlementOwnedByCanonicalOperation) {
                reportAfterCreatedSettlement(launchRefusal ?? { status: 'rejected' });
            }
            if (launchOutlivesSurfaceRef.current && !backgroundLaunchSettled) newSessionBackgroundLaunches.ended();
            backgroundableLaunchInFlightRef.current = false;
            createInFlightRef.current = false;
            launchAbortIntentRef.current = null;
        }
    }, [embeddedHost, draftAfterSend, handOffLaunchToBackground, applyAuthoringMemory, expectedSettingsScope, mountedRef, publishLaunchAttempt, managedApproval.requestApproval, openExecutionRunDraft, launchFailure]);

    const visibleLaunchFailure = readCurrentLaunchFailure(launchFailure, params);
    React.useEffect(() => {
        if (launchFailure && !visibleLaunchFailure) {
            setLaunchFailure(current => current === launchFailure ? null : current);
        }
    }, [launchFailure, visibleLaunchFailure]);
    const launchPreparationFailure = visibleLaunchFailure?.kind === 'preparation' ? visibleLaunchFailure.cause : null;
    const providerLaunchError = visibleLaunchFailure?.kind === 'provider' ? visibleLaunchFailure.error : null;
    const agentLaunchRefusal = visibleLaunchFailure?.kind === 'agent' ? visibleLaunchFailure.refusal : null;
    const profileLaunchFailure = React.useMemo(() => visibleLaunchFailure?.kind === 'profile'
        ? { profileId: visibleLaunchFailure.profileId, message: visibleLaunchFailure.message, missingProgram: visibleLaunchFailure.missingProgram }
        : null, [visibleLaunchFailure]);
    const retryProviderLaunch = React.useCallback(async () => {
        const kind = readCurrentLaunchFailure(launchFailure, latestParamsRef.current)?.kind;
        if (kind !== 'provider' && kind !== 'start' && kind !== 'botStart') return;
        await handleCreateSession(lastCreateOptionsRef.current);
    }, [handleCreateSession, launchFailure]);
    const retryFromProjectBranch = React.useCallback(async () => {
        const failure = readCurrentLaunchFailure(launchFailure, latestParamsRef.current);
        if (failure?.kind !== 'start' || failure.failure.code !== 'task_base_unavailable') return;
        await handleCreateSession({ ...lastCreateOptionsRef.current, taskBase: { kind: 'default' } });
    }, [handleCreateSession, launchFailure]);
    const refusedSetting = visibleLaunchFailure?.kind === 'start' || visibleLaunchFailure?.kind === 'botStart' ? visibleLaunchFailure.setting : null;
    const refusedStartSetting = React.useMemo(() => refusedSetting && { setting: refusedSetting, retry: retryProviderLaunch }, [refusedSetting, retryProviderLaunch]);
    const showStartFailureDetails = React.useMemo(() => {
        if (visibleLaunchFailure?.kind !== 'start' && visibleLaunchFailure?.kind !== 'botStart') return undefined;
        const { code, context, failureCause, requestId } = visibleLaunchFailure.failure;
        return code ? () => showActionFailureDetails({ code, failureCause,
            context: { ...context, ...(requestId ? { requestId } : {}) } }) : undefined;
    }, [visibleLaunchFailure]);
    const botStartRefusal = React.useMemo((): BotDraftStartModel['refusal'] => {
        if (visibleLaunchFailure?.kind !== 'botStart') return undefined;
        return {
            reason: visibleLaunchFailure.failure.reason ?? t('newSession.failedToStart'),
            showDetails: showStartFailureDetails,
            retry: visibleLaunchFailure.retryable ? retryProviderLaunch : undefined,
        };
    }, [retryProviderLaunch, showStartFailureDetails, visibleLaunchFailure]);
    const startFailureLine = React.useMemo((): NewSessionActionFailureLine | null => {
        if (visibleLaunchFailure?.kind !== 'start') return null;
        const { failure, retryable, poolRecovery } = visibleLaunchFailure;
        const { code } = failure;
        const details = showStartFailureDetails ? { label: t('approvals.technicalDetails'), testID: 'new-session-start-failure-details',
            onPress: showStartFailureDetails } : undefined;
        if (code === 'task_base_unavailable') {
            return {
                refusalSource: 'taskBase',
                text: failure.reason ?? t('newSession.failedToStart'),
                wrapText: true,
                action: { label: t('plugins.triage.tasks.give.base.useProject'),
                    testID: 'new-session-start-failure-use-project-branch', onPress: retryFromProjectBranch },
                detailsAction: details,
            };
        }
        const uncertain = code !== null && isActionOutcomeUnknownErrorCodeV1(code);
        const causeCode = failure.failureCause && 'errorCode' in failure.failureCause ? failure.failureCause.errorCode : null;
        // The same start asks the same question again: only a model answers it, and the screen leads there.
        const needsModel = [code, causeCode].includes('team_credential_model_selection_required');
        const retry = retryable && !uncertain && !needsModel
            ? { label: t('common.retry'), testID: 'new-session-start-failure-retry', onPress: retryProviderLaunch } : undefined;
        const recovery = failure.recovery ? { ...failure.recovery, testID: 'new-session-start-failure-open-session' } : undefined;
        const action = poolRecovery?.action ?? recovery ?? retry;
        const nameTaken = causeCode === SCM_OPERATION_ERROR_CODES.CONFLICTING_WORKTREE;
        return { refusalSource: poolRecovery ? 'pool' : nameTaken ? 'worktreeName' : needsModel ? 'model'
            : code !== null && readTaskTakeRefusalCopyV1(code) !== undefined ? 'task' : 'start',
            text: uncertain ? t('toolView.pending.unknownDescription') : failure.reason ?? t('newSession.failedToStart'), wrapText: true,
            action: action ?? details,
            secondaryAction: poolRecovery?.secondaryAction ?? (action ? details : undefined) };
    }, [retryFromProjectBranch, retryProviderLaunch, showStartFailureDetails, visibleLaunchFailure]);

    const retryWithOwnAccount = React.useCallback(() => {
        const current = latestParamsRef.current;
        const failure = readCurrentLaunchFailure(launchFailure, current);
        if (failure?.kind !== 'connectedAccount' || failure.intent !== readLaunchIntent(current)) return;
        void handleCreateSession({ ...lastCreateOptionsRef.current, useOwnAccountForPurpose: failure.purpose });
    }, [handleCreateSession, launchFailure]);
    const useOwnAccountForThisStart = visibleLaunchFailure?.kind === 'connectedAccount'
        && visibleLaunchFailure.intent === launchIntentSignature ? retryWithOwnAccount : undefined;

    const retryManagedMachineSetup = React.useCallback(() => {
        if (!managedAcquisitionRef.current?.managedId || !latestParamsRef.current.managedMachineSelection) return;
        void handleCreateSession({ ...lastCreateOptionsRef.current, managedMachineSetupRecovery: 'retry' });
    }, [handleCreateSession]);
    const continueWithoutManagedMachineSetup = React.useCallback(() => {
        if (!managedAcquisitionRef.current?.managedId || !latestParamsRef.current.managedMachineSelection) return;
        void handleCreateSession({ ...lastCreateOptionsRef.current, managedMachineSetupRecovery: 'skip' });
    }, [handleCreateSession]);
    const releaseFailedCreationThen = React.useCallback(async (apply: () => void) => {
        const progress = managedProgressRef.current.kind;
        if (!managedAcquisitionRef.current?.managedId || !latestParamsRef.current.managedMachineSelection
            || (progress !== 'failed' && progress !== 'idle')) {
            apply();
            return;
        }
        replacementAfterDeleteRef.current = apply;
        try {
            await handleCreateSession({ ...lastCreateOptionsRef.current, managedMachineSetupRecovery: 'delete' });
        } finally {
            // A declined review, or a Delete that did not go through, leaves the failed draft as it was.
            if (replacementAfterDeleteRef.current === apply) replacementAfterDeleteRef.current = null;
        }
    }, [handleCreateSession]);
    const cancelManagedMachineCreation = React.useCallback(() => {
        if (managedCancelRef.current) {
            launchAbortIntentRef.current = null;
            managedCancelRef.current.abort();
            return;
        }
        if (!createInFlightRef.current && managedAcquisitionRef.current && latestParamsRef.current.managedMachineSelection) {
            replacementAfterDeleteRef.current = null;
            const ordinary = { ...lastCreateOptionsRef.current, managedMachineSetupRecovery: undefined };
            void handleCreateSession({ ...ordinary, managedMachineSetupRecovery: 'delete' }).then(() => {
                if (!opensStartedSessionRef.current) return;
                opensStartedSessionRef.current = false;
                return handleCreateSession(ordinary);
            });
            return;
        }
        // Nothing was sent, so only the draft lets go.
        launchAbortRef.current?.abort();
        const prewarm = prewarmRef.current;
        prewarmRef.current = null;
        void prewarm?.abandon();
        setManagedProgress({ signature: '', value: { kind: 'idle' } });
        latestParamsRef.current.setIsCreating(false);
        latestParamsRef.current.onManagedMachineDeleteRequested?.();
    }, [handleCreateSession]);
    const retainedManagedId = params.managedMachineAcquisition?.managedId;
    // A ready computer stays ready when the sent text leaves the draft before its Session opens, and writing on after a stop leaves it stopped.
    const visibleManagedProgress: ManagedMachineCreationProgress = managedProgress.signature === launchIntentSignature
        || (managedProgress.value.kind === 'ready' || managedProgress.value.kind === 'failed' && managedProgress.value.stoppedByPerson)
            && managedProgress.value.managedId === retainedManagedId
        ? managedProgress.value : { kind: 'idle' };
    // The retained row's recorded facts, where no operation says them: the stages of a creation nothing reports for
    // (the Account recipe this device runs, or one whose app was closed; 58B-U1), whether it was interrupted, and
    // whether a failed one left a computer.
    // A creation this page no longer runs, as after a reload, keeps its row: its work is read from there.
    const readsRetainedRow = visibleManagedProgress.kind === 'idle' || visibleManagedProgress.kind === 'failed'
        || visibleManagedProgress.kind === 'acquiring' && !namedManagedOperation;
    const retainedRowId = readsRetainedRow && managedAcquisitionMatchesSelection
        ? (visibleManagedProgress.kind === 'acquiring' || visibleManagedProgress.kind === 'failed' ? visibleManagedProgress.managedId : undefined) ?? retainedManagedId
        : undefined;
    const acquisitionForRow = readsRetainedRow && managedAcquisitionMatchesSelection ? params.managedMachineAcquisition : null;
    const followsHome = !retainedRowId && usesManagedHomeCreationRow(acquisitionForRow);
    const retainedInventory = useManagedMachineInventory((followsHome || retainedRowId) && managedOperationServerId ? [managedOperationServerId] : [], retainedRowId);
    const retainedInventoryServerId = managedOperationServerId ? resolveServerProfileScopeIdForIdentifier(managedOperationServerId) || managedOperationServerId : '';
    const retainedEntry = retainedInventory.entries[retainedInventoryServerId];
    const retainedRow = retainedEntry?.accountId === managedOperationAccountId
        ? retainedEntry?.machines.find(machine => followsHome ? matchesManagedCreationRequest(machine, acquisitionForRow) : machine.id === retainedRowId)
        : undefined;
    // A draft that knows only its computer finds the work on it there, as the reader below does.
    const readRowOperation = () => {
        if (namedManagedOperation || params.managedMachineAcquisition?.operation || visibleManagedProgress.kind !== 'idle' || !retainedRow?.controller) return null;
        const operation = currentManagedCreationOperation(retainedRow, actionOperationSelectors.selectForManagedMachine(actionOperationStore.getSnapshot(), {
            serverId: retainedInventoryServerId, accountId: managedOperationAccountId ?? null, machineId: retainedRow.controller.machineId, homeId: retainedRow.homeId,
            managedId: retainedRow.id, enrolledMachineId: retainedRow.enrolledMachineId, managedMachine: retainedRow }));
        return operation && MANAGED_BOUND_SETUP_REPORT_ACTION_IDS_V1.some(id => id === operation.snapshot.actionId) ? operation : null;
    };
    const rowOperation = React.useSyncExternalStore(actionOperationStore.subscribe, readRowOperation, readRowOperation);
    const managedOperation = namedManagedOperation ?? rowOperation;
    const recoveredManagedProgress: ManagedMachineCreationProgress = visibleManagedProgress.kind === 'idle' && retainedManagedId && managedOperation && managedOperation.snapshot.state !== 'succeeded'
        ? managedOperation.snapshot.state === 'failed' || managedOperation.snapshot.state === 'cancelled'
            ? { kind: 'failed', managedId: retainedManagedId, operation: managedOperation.snapshot,
                operationObservation: managedOperation.observation,
                code: managedOperation.snapshot.error?.errorCode ?? (managedOperation.snapshot.state === 'cancelled' ? 'creation_canceled' : 'installation_failed') }
            : { kind: 'acquiring', managedId: retainedManagedId, operation: managedOperation.snapshot, operationObservation: managedOperation.observation }
        : visibleManagedProgress.kind === 'idle' ? readManagedHomeCreationProgress(retainedRow) ?? visibleManagedProgress : visibleManagedProgress;
    // While a new try prepares, the retained operation is still the last try's; this try reports its own failure.
    const endedBeforeThisTry = recoveredManagedProgress.kind === 'acquiring'
        && (managedOperation?.snapshot.state === 'failed' || managedOperation?.snapshot.state === 'cancelled');
    const observedManagedProgress: ManagedMachineCreationProgress = (recoveredManagedProgress.kind === 'acquiring' || recoveredManagedProgress.kind === 'session_starting') && managedOperation && !endedBeforeThisTry
        ? { ...recoveredManagedProgress, operation: managedOperation.snapshot, operationObservation: managedOperation.observation } : recoveredManagedProgress;
    const retainedManagedMachine = React.useMemo(() => retainedRow && managedOperationServerId
        ? { machine: retainedRow, serverId: managedOperationServerId } : null, [retainedRow, managedOperationServerId]);
    const retainedBinding = retainedInventory.bindings.get(retainedInventoryServerId);
    const retainedWork = useManagedMachineOperationRead({
        machine: visibleManagedProgress.kind === 'idle' ? retainedRow : undefined,
        serverId: retainedInventoryServerId, binding: retainedBinding,
        current: retainedInventory.entries[retainedInventoryServerId]?.status === 'ready', controllerAvailable: true,
        executeAction: retainedInventory.executeAction,
        respond: answer => retainedInventory.executeAction('machines.managed.bootstrap.respond', answer, { surface: 'ui',
            authority: 'present_user', serverId: retainedInventoryServerId, expectedAccountId: retainedBinding?.accountId }),
    });
    const signInOpen = retainedWork.kind === 'answered' && retainedWork.signInOpen && observedManagedProgress.kind === 'acquiring'
        && readManagedInstallationPrompt(managedOperation)?.kind === 'auth.approveRemoteProvisioning' ? retainedWork.signInOpen : undefined;
    // Another computer does this one's work, so only its answer says that nothing works on it anymore.
    const settledManagedProgress: ManagedMachineCreationProgress = signInOpen && observedManagedProgress.kind === 'acquiring'
        ? { ...observedManagedProgress, signInOpen } : observedManagedProgress.kind !== 'idle' || managedOperation
        || !retainedRow?.controller || retainedWork.kind === 'answered' || !isManagedCreationInterrupted(retainedRow) ? observedManagedProgress
        : retainedWork.kind === 'unavailable' ? { kind: 'failed', managedId: retainedRow.id, code: retainedWork.code, stateUnread: true }
            : { kind: 'acquiring', managedId: retainedRow.id };
    managedProgressRef.current = observedManagedProgress;
    // A draft opened again after its creation succeeded: the row says whether its computer is still there.
    const managedMachineCreationProgress: ManagedMachineCreationProgress = settledManagedProgress.kind === 'idle' && managedOperation
        && retainedRow?.enrolledMachineId && retainedRow.desired !== 'delete' && !isManagedMachineGone(retainedRow)
        ? { kind: 'ready', managedId: retainedRow.id, machineId: retainedRow.enrolledMachineId } : settledManagedProgress;
    const configuredNewSessionAfterSend = useSetting('newSessionAfterSendV1');
    const newSessionAfterSendBackgroundable = isNewSessionLaunchBackgroundable(params, embeddedHost, hostSpawnExecutor);
    const newSessionAfterSendMode = newSessionAfterSendBackgroundable ? resolveNewSessionAfterSend({
        configured: configuredNewSessionAfterSend,
        requested: draftAfterSend,
        docked: embeddedHost?.kind === 'docked',
        continuation: params.sourceContext?.continuation,
        backgroundable: true,
    }) : undefined;

    return { handleCreateSession, newSessionAfterSendMode, handOffLaunchToBackground, launchPreparationFailure, providerLaunchError, agentLaunchRefusal, botStartRefusal, startFailureLine, refusedStartSetting, profileLaunchFailure, retryProviderLaunch, useOwnAccountForThisStart, managedMachineCreationProgress, preparingManagedPreset, retainedManagedMachine,
        retryManagedMachineCreation: 'send', retryManagedMachineSetup, continueWithoutManagedMachineSetup,
        releaseFailedCreationThen, cancelManagedMachineCreation };
}
