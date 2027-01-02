import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { isNextTurnHostInput, isPendingToldElsewhere } from '@/sync/domains/session/input/hostAuthoredInput';
import { useProjectSessionDefaults, useProjectSessionDefaultsSelection } from '@/hooks/projects/useProjectSessionDefaults';
import { useSessionAcceptedWorkspaceRef } from '@/sync/store/hooks';
import { createTeamAddress } from '@/sync/domains/teams/teamAddress';
import { observeHomeSessionDefaults } from '@/sync/engine/home/governance/homeSessionDefaultsEngine';
import { observeTeam } from '@/sync/engine/teams/teamsDirectoryEngine';
import { readSessionManagedDefaultsTeamSelection } from '@/sync/ops/teams/managedSessionDefaults';
import { SCM_SESSION_REFRESH_INTERVAL_MS } from '@/scm/scmStatusSync';
import { buildTeamCredentialModelPickerSections, retainedTeamModelUnavailableReason } from "@/components/sessions/modelPicker/buildTeamCredentialModelPickerSections";
import { MachineRowMark } from '@/components/sessions/new/components/machineSelection/MachineSelectionRowAccessory';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { buildExistingSessionModeActionInput, buildExistingSessionConfigOptionActionInput, buildExistingSessionModelActionInput } from '@happier-dev/protocol/sessions/authoring/existingSessionActionInputs';
import { isSessionModelRefSourceBound, projectSessionModelSelectionV2ToV1, type PersonalSessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import type { QualifiedConnectedAccountPurposeBindingV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import type { SessionRunnerRuntimeRefreshActionInputV1 } from '@happier-dev/protocol/sessions/control/sessionRunnerRestartV2';
import { readProjectedConnectedAccountRoute } from '@/providers/session/resolveSessionRoutePresentation';
import { qualifiedPurposeKey } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import { readSessionConnectedAccountRouteBindings } from '@/providers/session/readSessionConnectedAccountRouteBindings';
import { followSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { SessionSurfacePresenceSignal } from '@/components/sessions/shell/sessionSurfacePresence';
import { resolveSessionContinuationDaemonGeneration } from '@/components/sessions/agentPicker/resolveSessionAgentContinuationEligibility';
import { providerDeclarationContext, readAccountProviderDeclaration } from '@/providers/catalog/accountProviderDeclarations';
import { openExternalUrlWithFeedback } from '@/hooks/ui/useOpenExternalUrl';
import type { PromptPickerOpenRequest } from '@/components/sessions/agentInput/commandMenu/promptPickerActionPort';
import type { CliAuthStatusData } from "@/sync/api/capabilities/capabilitiesProtocol";
import { createStoredReadSchema } from "@happier-dev/protocol/json/storedReadSchema";
import { resolveEffectiveApiTokenPermissionModeV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { createScmDiffSummaryResultOperations } from "@/sync/ops/scmDiffSummary/results";
import { applySavedScmDiffSummaryResult, getScmDiffSummaryState } from "@/sync/ops/scmDiffSummary/generate";
import { isEmbedWindowContext } from "@/embed/isEmbedWindowContext";
import { SessionModelDiscoveryDetail, type SessionModelDiscoveryContext } from "@/components/sessions/modelPicker/SessionModelDiscoveryDetail";
import { getActiveServerAccountScope, selectActiveServerAccountScopeForServer } from "@/sync/domains/scope/activeServerAccountScope";
import { createWorkflowInvocationRoute, createWorkflowRunRoute } from "@/sync/domains/workflows/workflowRunRoute";
import { readCurrentPromptLibraryCatalogValue } from "@/sync/engine/settings/promptLibraryCatalogEngine";
import { usePromptLibraryCatalogSelection } from "@/sync/store/usePromptLibraryCatalog";
import { areServerAccountScopesEqual } from "@/sync/domains/scope/serverAccountScope";
import { isPendingOutboxProjectionVisible } from '@/sync/engine/pending/pendingOutboxProjectionIdentity';
import { mergeOptionPickerProbes } from "@/components/sessions/pickers/mergeOptionPickerProbes";
import { buildSessionModelDiscoveryContext } from "@/sync/ops/sessionModelDiscovery";
import type { SessionModelOptionsContext } from "@/sync/domains/models/modelOptions";
import { PendingNavigationPill } from "@/components/sessions/pendingNavigation/PendingNavigationPill";
import { PendingNavigationSettledNotice } from "@/components/sessions/pendingNavigation/PendingNavigationSettledNotice";
import { normalizeSessionAddress, type SessionAddress } from "@/sync/domains/session/sessionAddress";
import { resolveWorkspaceTargetForSession } from "@/sync/domains/session/resolveWorkspaceTargetForSession";
import type { AgentInputSendOptions } from "@/components/sessions/agentInput";
import type { ExpressionAttachmentHandler } from "@/components/expressions/ExpressionComposerControl";
import { buildSessionPermissionChoiceActionAnswer, getSessionPermissionChoiceKind, resolveSessionPermissionChoices, selectSessionPermissionChoiceForDecision } from '@/sync/ops/sessionPermissionChoices';
import { normalizeToolNameForView } from '@/components/tools/normalization/policy/normalizeToolNameForView';
import { pendingRequestOccurrenceFacts } from '@happier-dev/session-core/pending';
import { buildOfferedPlanRevisionAnswer, selectOfferedPlanDecline, selectWaitingPlanRequest } from '@/components/sessions/plans/offeredPlanAnswer';
import { resolveSessionPermissionBehavior } from '@/sync/ops/sessionPermissionAnswers';
import { isPermissionAnswerUnconfirmed, markPermissionAnswerUnconfirmed, permissionAnswerRequestKey, readPermissionActionDisposition } from '@/components/tools/shell/permissions/permissionActionFailure';
import { formatPermissionRequestDisplayHeadline, resolveRequestToolLabel } from '@/components/tools/shell/permissions/presentation/permissionRequestDisplaySummary';
import { wasLastSessionPendingAnswer } from '@/activity/source/pendingNavigationRuntime';
import { markTranscriptPromptAnswered } from '@/components/tools/shell/permissions/usePendingPromptPrimaryFocus';
import { NO_PERMISSION_COMPOSER, NO_PERMISSION_REDIRECT_TARGETS, type PermissionComposerPlacement, type PermissionRedirectTarget } from './sessionPermissionComposer';
import { resolveSessionComposerSendActions } from '@/sync/domains/session/control/submitMode';
import { resendNewSessionFirstTurn } from '@/components/sessions/pending/resendNewSessionFirstTurn';
import { isRetainedContinuationRefusal, readWaitingMessagesForNewSession } from '@/components/sessions/pending/waitingMessagesForNewSession';
import { canDeliverHeldInputByResume, canUseDirectPendingDeliveryActions, findUneditedFirstTurn, isLaunchOwnedPendingMessage, isReadablePendingMessage, isRetryableNewSessionFirstTurn, isPendingMessageBlockedUntilRestart, isUnacknowledgedLocalPendingMessage, offersPendingDeliverAndResume, pendingDeliveryWaitsForOwnerInEmbed, pendingMessagesStateStartFailure, readQueuedInputDeliverable, resolvePendingMessageContentPresentation, resolvePendingMessageEditMode } from '@/components/sessions/pending/pendingMessageVisualState';
import { isPendingMessageInDelivery } from '@/sync/domains/pending/pendingTranscriptProjection';
import { sendPendingMessageWithIntent } from '@/components/sessions/pending/pendingMessageSendActions';
import { useComposerTextStore, type ComposerTextSource } from "@/components/sessions/agentInput/composerTextStore";
import { SessionComposerAgentInput } from "@/components/sessions/composer/SessionComposerAgentInput";
import { SessionReadAlongFooter } from "@/components/sessions/composer/SessionReadAlongFooter";
import { useSessionReadAlong } from "@/components/sessions/composer/useSessionReadAlong";
import { useSessionBotWorkFace } from '@/components/sessions/bots/face/useSessionBotWorkFace';
import { useOpenSessionAgents } from '@/components/sessions/agents/navigation/useOpenSessionAgents';
import { hasSessionAgentInputAccess, isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { canStartSession, nextMessageStartsSession } from '@/sync/domains/session/control/sessionStartAccess';
import { useProjectDashboardOwner } from '@/components/projects/overview/useProjectDashboardOwner';
import { sessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';
import { SessionInstrumentStrip, type SessionInstrumentStripQuota } from "@/components/sessions/agentInput/instrumentStrip";
import type { AgentInputExtraActionChip, AgentInputStatusBadge, AgentInputStatusBadgeLabelSegment } from "@/components/sessions/agentInput/agentInputContracts";
import { projectAgentInputAttachmentRowItems } from "@/components/sessions/agentInput/agentInputContracts";
import { AttachmentFilePicker } from "@/components/sessions/attachments/AttachmentFilePicker";
import { readSessionImageInputAvailability } from '@/sync/domains/session/media/sessionImageInputAvailability';
import { readAttachmentDraftSourceId, selectComposerAttachmentDrafts, type AttachmentDraft } from "@/components/sessions/attachments/attachmentDraftModel";
import { openAttachmentFilePickerFiles, openAttachmentFilePickerImages, takeAttachmentPhoto } from "@/components/sessions/attachments/attachmentFilePickerActions";
import { usePhoneAskSheet } from '@/components/sessions/composer/phoneAsk/phoneAskSheetState';
import { usePhoneComposerDock } from '@/components/sessions/composer/phoneAsk/phoneComposerDock';
import { useSessionReplayForkLauncher } from '@/components/sessions/model/useSessionReplayForkLauncher';
import { useSessionAgentInputExtraActionChips } from "@/components/sessions/agentInput/sessionActions/useSessionAgentInputExtraActionChips";
import { useSessionWorkflowRunChip } from "@/components/sessions/agents/launch/useSessionWorkflowRunChip";
import { useSessionAccessComposerChip } from "@/components/sessions/access/useSessionAccessComposerChip";
import { openPluginContributedAction, openPluginContributedActionSessionReference } from "@/components/plugins/actions/openPluginContributedAction";
import { describeSessionLastTurnFailure } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { isSessionAwarenessContentReadableV1 } from '@happier-dev/protocol/sessions/awareness/availability';
import { type PluginContributedActionController, type PluginContributedActionDescriptor, type PluginContributedActionOpenOutcome } from "@/components/plugins/actions/pluginContributedActionController";
import { useSessionConnectedServicesAuthSwitch, type SessionAuthBindingApplyResult } from "@/components/sessions/agentInput/hooks/useSessionConnectedServicesAuthSwitch";
import { useExistingSessionCapabilitiesChip } from "@/components/sessions/capabilities/useSessionCapabilitiesChip";
import { SESSION_CAPABILITIES_CHIP_KEY } from "@/components/sessions/capabilities/capabilitiesActionChipPlacement";
import { useSessionCapabilitiesOpenRequest } from "@/components/sessions/capabilities/sessionCapabilitiesRoute";
import { executeSessionLifecycleAction } from "@/components/sessions/actions/sessionActionExecution";
import { createSessionActionTarget, readSessionCanStop } from '@/components/sessions/actions/sessionActionContext';
import { listVisibleSessionActionIds } from '@/components/sessions/actions/sessionActionAvailability';
import { SESSION_ACTION_STOP_ID } from '@/components/sessions/actions/sessionActionIds';
import { stopSessionAndRunAction, type SessionStopRetryPresentation } from '@/components/sessions/sessionStopArchiveFlow';
import type { CurrentUiContextCommandInvocation } from "@/components/appShell/currentUiContext/CurrentUiContextCommands";
import { SESSION_CONNECTED_ACCOUNT_NEW_SESSION_REQUIRED } from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import { reopenSessionForStartFailureRecovery } from "@/sync/ops/sessionArchive";
import { preparePickedSessionConnectedAccount } from "@/sync/ops/connectedAccounts/renewLentConnectedAccounts";
import { readSessionConnectedServiceAuthSwitchActionResult, settleGuestSessionConnectedServiceAuthSwitch } from "@/sync/ops/connectedServices/sessionAuthSwitch";
import { ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_TURN_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec, type PublicActionInputById, type PublicActionResultById } from '@happier-dev/protocol/actions/actionSpecs';
import { resolveActionSurfaceAvailability } from '@happier-dev/protocol/actions/actionSurfaceAvailability';
import { CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { readSessionQuotaResetOffer, type SessionQuotaResetOffer } from '@/sync/domains/connectedServices/connectedServiceQuotaResetOffers';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import { SessionConnectedServiceAuthSwitchRoutingSchema } from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import { resolveResumeFailurePresentation, resumeFailureNeedsOwner } from "@/sync/domains/session/resume/resolveResumeFailurePresentation";
import { presentTeamSignInRequired } from '@/components/teams/entry/teamSignInRequirement';
import { presentSessionCredentialReconnectFailure } from "@/sync/ops/actions/sessionSpawnFailurePresentation";
import { buildPluginDetailRoute, storeMachineRouteParams } from "@/components/settings/plugins/model/pluginsSurfaceRoutes";
import { dispatchProviderRecoveryAction, resolveSessionProviderRecoveryTarget } from "@/providers/connection/recovery";
import { readMachineAdministrationTargetRouteParams } from "@/sync/domains/machines/administration/targetSelection";
import { resolvePortableServerIdentityForRoutingId } from "@/sync/domains/server/resolvePortableServerIdentityForRoutingId";
import { alertActionFailure, showActionFailureDetails } from "@/utils/errors/alertActionFailure";
import { readSessionAutoResumeRefusalV1 } from "@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1";
import {
    alertComposerActionResultFailure,
    alertComposerError,
    isComposerHomeUnreachable,
    alertComposerRunnerRestartFailure,
    alertComposerRuntimeStatusUnavailable,
    alertComposerTurnStopFailure,
    tryAlertComposerTurnStopTransportFailure,
    type ComposerSessionMachine,
} from "./alertComposerFailure";
import { readRpcErrorCode, RPC_ERROR_CODES } from "@happier-dev/protocol/rpcErrors";
import { isAbortError } from "@/sync/http/abortError";
import { deriveSessionIntentionalRestartSignals, type SessionIntentionalRestartSignal } from "@/components/sessions/agentInput/hooks/sessionIntentionalRestartSignal";
import { useSessionIntentionalRestartSourceEvents } from "@/components/sessions/transcript/source/appSessionTranscriptSource";
import { SESSION_COMPOSER_SUGGESTION_KINDS, type ComposerReferenceSearchHost } from "@/components/autocomplete/composerSuggestionKinds";
import { useSessionComposerSuggestions } from "@/components/sessions/agentInput/useSessionComposerSuggestions";
import { resolveReviewCommentDraftAnchorsForPrompt } from "@/components/sessions/reviews/comments/resolveReviewCommentDraftAnchorsForPrompt";
import { CurrentSessionPresentationSurface } from "@/components/sessions/presentation/CurrentSessionPresentationSurface";
import { useComposerScopePluginPresentation } from "@/components/sessions/presentation/useComposerScopePluginPresentation";
import { mergeAbortSignals } from "@/utils/runtime/abortSignals";
import { useComposerPresentationInputEffects } from "@/components/sessions/presentation/useComposerPresentationInputEffects";
import { presentSessionTeamCredentialDenial } from "@/components/sessions/presentation/sessionTeamCredentialDenialPresentation";
import { SESSION_MODEL_PICKER_CHIP_KEY } from "@/components/sessions/presentation/useSessionModelPickerEntry";
import { applyComposerPresentationTransaction, flushPendingRegisteredSessionComposerActionChip, flushPendingRegisteredSessionComposerFocus, notifyComposerPresentationTargetChanged, notifySessionComposerModelFavoritesChanged, notifySessionComposerPresentationTargetChanged, readComposerPresentationSnapshot, readReleasedComposerStagedMediaHandles, readSessionComposerPresentationTargetAtAddress, readSessionPresentationAdapterAtAddress, registerClosedSessionComposer, registerComposerPresentationTarget, registerSessionComposerPresentationTarget, releaseComposerStagedMedia, useStableComposerPresentationTarget, type ComposerPresentationDocumentMutation, type SessionComposerModelFavorite } from "@/components/sessions/presentation/sessionComposerPresentationTargets";
import { COMPOSER_SOURCE_REF_PRIVATE_META_FIELD_V1, composerRefV1Key } from "@happier-dev/protocol/plugins/ui/composerRef";
import { PluginContextualResourceStoreProvider } from "@/components/plugins/surfaces/PluginContextualResourceStoreProvider";
import { projectComposerAttachmentRowItems } from "@/components/sessions/composer/composerAttachmentProjection";
import { createExistingSessionComposerDocumentOwner } from "@/components/sessions/composer/existingSessionComposerDocumentOwner";
import { insertComposerAttachmentReferences, removeMountedComposerAttachmentReferences } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { appendMessageToComposer, createPendingMessageComposerDocumentOwner, withdrawPendingMessageToComposerWithActionApproval } from "@/components/sessions/composer/pendingMessageComposerDocumentOwner";
import { executePendingMessageEditWithActionApproval } from "@/components/sessions/composer/pendingMessageEditAction";
import { useActionApprovalContinuation } from "@/components/approvals/useActionApprovalContinuation";
import type { ComposerDraftFieldCurrentness, MutableComposerDocumentOwner } from "@/components/sessions/composer/composerDocumentOwner";
import { createEphemeralComposerDocumentOwner, sameComposerAttachmentViews } from "@/components/sessions/composer/composerDocumentOwner";
import { buildFileReferenceOperation } from '@/components/sessions/composer/composerEntityDrop';
import { projectComposerDocumentSnapshot } from "@/components/sessions/composer/composerSnapshotProjection";
import { composerAttachmentDraftToView, composerAttachmentViewToDraft, composerReferencesFromStructuredMentions, composerStructuredMentionsFromReferences, resolveCurrentComposerAttachmentCatalogEntry } from "@/components/sessions/composer/composerScopeAdapters";
import { prepareComposerSubmissionSnapshot, readMissingComposerAttachmentReferenceIds, submitComposerSnapshot, type ComposerSubmissionAdmissionHandoff, type ComposerSubmissionAdmissionOutcome, type ComposerSubmissionResult, type ComposerSubmissionSnapshot } from "@/components/sessions/composer/composerSubmissionCoordinator";
import { presentComposerSubmissionBlockedAlert } from "@/components/sessions/composer/presentComposerSubmissionBlockedAlert";
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import type { PendingMessageEditRequest } from "@/components/sessions/pending/PendingMessagesTranscriptBlock";
import { useDraft } from "@/hooks/session/useDraft";
import { SessionDraftConflictResolution, useSessionDraftConflictComposerBanner } from "@/components/sessions/drafts/SessionDraftConflictResolution";
import { PromptLinkComposerBanner, SessionPromptLinkOfferContext, usePromptLinkComposerBanner } from '@/components/sessions/composerBanners/PromptLinkComposerBanner';
import { buildSessionDraftSyncStatusBadge, selectSessionDraftSyncBadgeStatus } from "@/components/sessions/drafts/sessionDraftStatusPresentation";
import { captureComposerTransientInputStateForOutboundHandoff, clearComposerAfterOutboundHandoff, restoreComposerAfterFailedOutboundHandoff } from "@/hooks/session/sessionComposerSendCoordinator";
import { useSessionAgentInputComposerPersistence } from "@/hooks/session/useSessionAgentInputComposerPersistence";
import { useSessionGuardDraftActivity } from "@/hooks/session/useSessionGuardDraftActivity";
import { useFeatureEnabled } from "@/hooks/server/useFeatureEnabled";
import { useHomeTeamCredentialModelCatalog } from "@/hooks/teams/useHomeTeamCredentialModelCatalog";
import { credentialShareRecoveryPath } from "@/components/settings/teams/credentials/credentialShareRecoveryPath";
import { resourceSharerLabel } from "@/sync/domains/teams/teamCredentialSharerPresentation";
import type { TeamCredentialProviderModelSelectionV1 } from "@happier-dev/protocol/teams";
import { useFeatureDecision } from "@/hooks/server/useFeatureDecision";
import { useMaterializedTemporaryComputerSessionRecovery } from "@/components/sessions/shell/useMaterializedTemporaryComputerSessionRecovery";
import { readMachineAgentsForScope, refreshMachineAgents, useMachineAgent } from "@/agents/machineAgents/useMachineAgents";
import { showAgentSetupSheet } from "@/components/machines/agents/AgentSetupSheet";
import { findMachineAgentInventoryItemForTargetV1 } from "@happier-dev/protocol/capabilities/machineAgentInventory";
import { V2SessionRecordSchema, type V2SessionRecord } from "@happier-dev/protocol/sessions/control/contract";
import { SPAWN_SESSION_ERROR_CODES } from "@happier-dev/protocol/spawnSession";
import { useEventCallback } from "@/hooks/ui/useEventCallback";
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { readSessionTurnStartedAtMs } from '@/sync/domains/session/awareness/useSessionAwareness';
import { createDeferredOnce } from '@/modal/async/createDeferredOnce';
import { Modal } from "@/modal";
import { openMachinePairingHelp } from "@/components/machines/add/openMachinePairingHelp";
import { useSessionModelUnarm } from "@/providers/session/useSessionModelUnarm";
import { isActionRefusedWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { presentActionExecutionFailure, resolveActionExecutionErrorMessage, resolveActionExecutionFailureMessage } from "@/sync/ops/actions/resolveActionExecutionFailureMessage";
import { admitTeamCredentialSelection } from "@/components/sessions/teamCredentials/teamCredentialSelection";
import { findCurrentTeamCredentialProviderModel, resourceHasAvailableTeamCredentialProviderModel } from "@/components/sessions/teamCredentials/teamCredentialProviderModelCurrentness";
import { useScmSessionAutoRefresh } from "@/scm/refresh/useScmSessionAutoRefresh";
import { storage, useStorage, useLocalSetting, useMachine, useServerScopedMachine, useSetting, useSocketStatus, useWorkspaceReviewCommentsDrafts } from "@/sync/domains/state/storage";
import { useAccountSettingsScope, useScopedAccountSetting, useSettingsValues } from "@/sync/store/settingsReadHooks";
import { getConnectedAccountFavoriteModels } from "@/sync/domains/models/favoriteModelSelections";
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from "@happier-dev/protocol/providers/catalog/reasoningEffort";
import { readServerAccountScopeOwnerLifetime, serverAccountScopeKeySuffix } from "@/sync/domains/scope/serverAccountScope";
import type { SubmitSessionUserMessageResult } from '@/sync/domains/session/input/types';
import { readMessageDisplayText } from "@happier-dev/session-core/messages";
import { alertUntilSentMessageAtHome, clearAcceptedSessionMessageDraftAttempt, observeSentMessageAtHome, returnUnarrivedSend, selectCanonicalOutboundHandoffForLocalId, settleSentMessageRow, showSentMessage, useAbandonedSends, type SentMessageAddress } from "@/components/sessions/composer/sentMessageCustody";
import { useWorkspaceScopeForSession } from "@/sync/domains/session/resolveWorkspaceScopeForSession";
import { resolveSessionResumeEligibility } from "@/agents/runtime/resumeCapabilities";
import { resolveConnectedServiceProfileActionRoute } from "@/sync/domains/connectedServices/resolveConnectedServiceProfileActionRoute";
import { getConnectedServiceRegistrySnapshot } from "@/sync/domains/connectedServices/connectedServiceRegistry";
import { getAgentCore, isBundledAgentId, resolveAgentIdFromFlavor } from "@/agents/catalog/catalog";
import { formatAgentLikeIdForDisplay } from "@/agents/catalog/formatAgentLikeIdForDisplay";
import { getResolvedBackendCatalogEntries, readConfiguredAgentCatalogTitle } from "@/agents/backendCatalog/getResolvedBackendCatalogEntries";
import { isConfiguredAcpStartSignInFailure } from "@/components/sessions/presentation/ConfiguredSessionAgentTitle";
import { useAcpCatalogForServer } from "@/sync/store/useAcpCatalog";
import { readBackendTargetKeyV2, resolveBackendTargetKeyV2 } from "@/agents/backendCatalog/backendTargetKeyV2";
import { buildRolesRailPickerOption } from "@/components/roles/rail/buildRolesRailPickerOption";
import { useSessionRolesRailParams } from "@/components/roles/session/sessionRole";
import { useDaemonMergedProjectionInputs } from "@/agents/backendCatalog/useDaemonMergedProjectionInputs";
import { resolveAgentProjectionPluginId, sessionComposerProjectionSections } from '@/sync/domains/plugins/ui/projectionSections';
import { readAgentSessionCompactionAvailability, readAgentSessionUsageLimitRecoveryOperations, readCurrentProjectedAgentCapabilities, supportsAgentLifecycleCapability } from "@/agents/backendCatalog/currentAgentCapabilities";
import { deriveLinkFromHostedMetadata, parsePermissionIntentAlias, readExternalSessionOperationState, resolveAgentIdFromSessionMetadata } from "@happier-dev/agents";
import { useInSessionAgentPickerControls } from "@/components/sessions/agentPicker/useInSessionAgentPickerControls";
import { isAskHappierStatusOfferState } from "@/components/sessions/bots/askHappierEntry";
import { useAskHappierOpener } from "@/components/sessions/bots/useAskHappierOffer";
import { useResumeCapabilityOptions } from "@/agents/hooks/useResumeCapabilityOptions";
import { Session } from "@/sync/domains/state/storageTypes";
import { announceAccessibilityMessage } from "@/components/ui/accessibility/announceAccessibilityMessage";
import { type Metadata } from "@happier-dev/session-core/state";
import { sessionUsesCloudRuntime } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import { readSessionDirectoryKind } from '@happier-dev/protocol/sessions/metadata/directory';
import { resolveWorkspacePathBasenameV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { readHomeCloudSessionModelDiscovery } from '@/sync/api/externalActionAccountTransport';
import { readSessionOwnerMetadataView, SESSION_OWNER_METADATA_PROJECTION } from "@/sync/domains/session/readSessionOwnerMetadataView";
import { registerSessionPendingMessageEdit } from "@/sync/domains/session/humanPresence/sessionHumanPresenceRuntime";
import { usePendingMessageEditDrainHold } from "./usePendingMessageEditDrainHold";
import { getSessionStorageKind } from "@/sync/domains/session/sessionStorageKind";
import { readSessionPresentationAgentId } from "@/sync/domains/session/presentation/readSessionPresentationAgentId";
import { sync } from "@/sync/sync";
import { filterReviewCommentDraftsIncludedInPrompt } from "@/sync/domains/input/reviewComments/reviewCommentPrompt";
import { buildReviewCommentsOutboundMessage } from "@/sync/domains/input/reviewComments/buildReviewCommentsOutboundMessage";
import { buildReviewCommentsV1MetaPayload } from "@happier-dev/protocol/messages/structured/reviewCommentsInput";
import { parseReviewCommentsV1 } from "@/sync/domains/input/reviewComments/reviewCommentMeta";
import { useOpenExecutionRunLauncherDraft } from '@/components/sessions/runs/launcher/useOpenExecutionRunLauncherDraft';
import { resolveSessionPlanModeId } from '@happier-dev/agents/sessionModes';
import { readAdvertisedAgentCommands } from '@/sync/domains/input/suggestionCommands';
import { canInvokePromptTemplate, readPlanFirstComposerToken, resolveSessionComposerSend, sendsSessionComposerMessage } from "@/sync/domains/input/slashCommands/resolveSessionComposerSend";
import { expandPromptTemplateInvocation } from "@/sync/domains/input/slashCommands/expandPromptTemplateInvocation";
import type { SessionArmedAgentContinuationSubmission, SessionDraftValueFieldId } from "@/sync/domains/input/draftValues/sessionDraftValueTypes";
import { SESSION_DRAFT_VALUE_SCHEMAS } from "@/sync/domains/input/draftValues/sessionDraftValueTypes";
import { readExecutionRunRequestedAction } from "@/sync/domains/input/participants/executionRunRequestedAction";
import { UndeliveredFirstMessageNotice } from '@/components/sessions/bots/draft/BotDraftNeedsStrip';
import { areSessionDraftCurrentnessCapturesEqual, captureSessionDraftCurrentness, clearUndeliveredFirstMessage, getOrCreateSessionMessagingDraftMutationAttempt, readSessionMessagingDraftMutationAttempt, clearSessionMessagingDraftMutationAttempt, retainSessionMessagingDraftHomePictures, saveSessionDraftsForSend, clearSessionDraftCurrentnessLocal, flushSessionDraft, flushSessionDraftLocally, getSessionDraftSnapshot, editFirstTurnReviewComment, readFirstTurnReviewComments, readSessionDiscussionSelectionSourceFromDraft, readSessionNextPromptPermissionModeFromDraft, subscribeSessionDraft, writeExistingSessionDraft, type SessionDraftCurrentness } from "@/sync/ops/sessionDrafts/sessionDraftRepository";
import { useSessionApprovalInvolvement } from "./useSessionApprovalInvolvement";
import { applyOrderedComposerSelection, applyPermissionModeSelection, waitForPendingComposerSelection } from "@/sync/domains/permissions/permissionModeApply";
import { t, tLoose } from "@/text";
import { translateUsageLimitRecoveryPresentationKey } from "@/components/sessions/usageLimitRecovery/translateUsageLimitRecoveryPresentationKey";
import { isSessionMachineMissing, useSessionMachineAccessRemoved, useSessionMachineListing } from "@/components/sessions/access/sessionMachineAccessRemoved";
import { readSessionResumeCapabilityOptions } from '@/sync/domains/session/input/readSessionResumeCapabilityOptions';
import { isMachineStartedByWaitingInput } from '@/sync/domains/session/input/pendingActivationWakeDecision';
import { trackMessageSent } from "@/track";
import { randomUUID } from "@/platform/randomUUID";
import { shouldShowAbortButtonForSessionState, useSessionStatus } from "@/utils/sessions/sessionUtils";
import { useSessionTranscriptSource } from "@/components/sessions/transcript/source/SessionTranscriptSourceContext";
import { useUnansweredRequests } from "@/components/sessions/transcript/source/waitingAnswers";
import { isContextCompactionRunning } from "@/components/sessions/transcript/events/contextCompactionLifecycleProjection";
import { listComposerTrayQuestions } from '@/components/tools/renderers/workflow/askUserQuestionCardState';
import { fireAndForget } from "@/utils/system/fireAndForget";
import type { ModelMode, PermissionMode } from "@/sync/domains/permissions/permissionTypes";
import { getPermissionModeOverrideForSpawn } from "@/sync/domains/permissions/permissionModeOverride";
import { useSessionRecipientState } from "@/components/sessions/agentInput/routing/useSessionRecipientState";
import { useUnreachableRecipientRefusal } from "@/components/sessions/agentInput/routing/useUnreachableRecipientRefusal";
import { resolveParticipantRoutedSend } from "@/sync/domains/input/participants/resolveParticipantRoutedSend";
import { useSessionAgentInputRoutingControls } from "@/components/sessions/agentInput/routing/useSessionAgentInputRoutingControls";
import { selectBrowserContextComposerAttachments, type BrowserContextState } from "@/sync/domains/browser/context";
import { hasBrowserContextComposerAttachments, mergeBrowserContextMessageMetaOverrides } from "@/sync/domains/session/input/browserContext";
import { type SessionBrowserContextRuntime } from "@/components/sessions/browser/sessionBrowserContextRuntime";
import { tryBuildWorkspaceCacheKey } from "@/sync/domains/workspaces/workspaceScope";
import { nowServerMs } from "@/sync/runtime/time";
import { decidePendingMessageComposerRotation, derivePendingMessageComposerSuccessorEditState, hasContentOutsideComposer, hydratePendingMessageComposerAttachmentDrafts, readPendingMessageComposerSemanticDraftFieldsToRestore, type PendingMessageComposerEditState, type PendingMessageComposerExposedSuccessor, type PendingMessageComposerSemanticDraftSnapshot as ComposerSemanticDraftSnapshot } from "@/components/sessions/shell/pendingMessageComposerEditSnapshot";
import { resolveHappierReplayConfig } from "@/sync/domains/session/resume/happierReplayPrompt";
import { openNewSessionSourceContextNavigation } from "@/components/sessions/new/navigation/newSessionSourceContextNavigation";
import { buildLiveSessionAuthoringContext } from "@/components/sessions/authoring/context/buildLiveSessionAuthoringContext";
import { resolveSessionComposerStateFromAuthoringContext } from "@/components/sessions/authoring/context/resolveSessionComposerStateFromAuthoringContext";
import { buildArmedAgentContinuationTransitionInput, continueSessionWithArmedAgent, prepareArmedAgentContinuation, reconcileArmedAgentContinuationDisposition, type ArmedAgentContinuationCanonicalFacts, type ArmedAgentContinuationInputCustody, type ArmedAgentContinuationLabels, type ArmedAgentContinuationNotice } from "@/sync/domains/session/input/continueSessionWithArmedAgent";
import { resolveSessionComposerSendDestination, type SessionComposerSendDestination, type SessionComposerSendRoute } from "@/sync/domains/session/input/resolveSessionComposerSendDestination";
import { submitAppSessionComposerMessage } from "@/components/sessions/transcript/source/appSessionTranscriptActions";
import { isWaitingForPersonRefusal } from "@/sync/ops/actions/submitSessionMessage";
import { requireActionSuccess } from "@/sync/ops/actions/frontDoorRuntimeActionExecutor";
import { HappyError } from "@/utils/errors/errors";
import type { HomeSessionPictureSubmission } from "@/sync/api/homeSessionInputPictures";
import { getErrorMessage } from "@/utils/errors/getErrorMessage";
import { readGoalOperationResult } from "@/sync/ops/sessionGoalOperationResult";
import { resolveNonSteerableSendPlan, resolveNonSteerableSendPlanSync, type NonSteerableSendPlan } from "@/components/sessions/agentInput/nonSteerableSendPreflight";
import { createSyncBackedSubmitPort } from "@/sync/domains/session/input/syncBackedSubmitPort";
import { projectStoredAccountUsageLimitRecoveryPreferenceV1, USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { chooseUsageLimitRecoveryWaitPreference } from '@happier-dev/protocol/teams/managedDefaults';
import { readRetainedAccountSettingsRaw, subscribeRawAccountSettingsKeys, subscribeRawAccountSettingsReadiness } from '@/sync/engine/settings/accountSettingsRawSnapshot';
import { normalizeUsageLimitRecoverySettings } from "@/sync/domains/settings/usageLimitRecoverySettings";
import { SESSION_PROVIDER_LIMITS_SETTINGS } from "@/components/settings/session/sessionProviderLimitsSettings";
import { useMountedActionExecution } from "@/components/approvals/useMountedActionExecution";
import { isSessionLocallyAttached } from "@/sync/domains/session/control/sessionLocalControl";
import { resolveSessionNativeGoalOwner } from "@/sync/domains/session/control/sessionGoalExecutionCapabilities";
import { computeOfferedModelOptionControls, computeSessionModelConfigOptionControls, findModelOptionForEffectiveModelId, getModelOptionsForSession, isModelSelectableForSession, readSessionOptionValues, resolveCanonicalNativeModelSelectionRef, resolveSessionModelLabel } from "@/sync/domains/models/modelOptions";
import { isArmedModelOnlySessionChange } from "@/providers/session/resolveSessionRoutePresentation";
import { readArmedRouteContinuationLabel } from "@/components/sessions/agentInput/components/agentContinuationSubmitPresentation";
import { resolveSessionModelSelectionDisposition } from "@/sync/domains/models/resolveSessionModelSelectionDisposition";
import { useDestinationRouter } from "@/components/appShell/workspace/DestinationInstanceHost";
import { admitInternalRouteHref } from "@/utils/path/routeUtils";
import * as React from "react";
import { SessionBotFace } from "@/components/sessions/bots/face/SessionBotFace";
import { useSessionFilePaneNavigation } from "@/components/sessions/panes/useSessionFileDetailsOpener";
import { Platform, View } from "react-native";
import { SessionSupporterAsk, touchSessionSupporterAsk } from "@/components/sessions/shell/view/SessionSupporterAsk";
import { StoppedSessionStartIntent } from "@/components/sessions/composer/StoppedSessionStartIntent";
import { SessionComposerCardStack, SessionComposerColumn } from "@/components/sessions/composer/SessionComposerColumn";
import { useUnistyles } from "react-native-unistyles";
import { shouldRequestRemoteControlAfterPendingEnqueue } from "@/sync/domains/session/control/localControlSwitch";
import { readControlSwitchUiTimeoutMsFromEnv } from "@/sync/domains/session/control/controlSwitchUiTimeout";
import { getActiveServerSnapshot } from "@/sync/domains/server/serverRuntime";
import { resolveVoiceSessionComposerRouting } from "@/voice/binding/voiceSessionComposerRouting";
import { submitVoiceComposerText } from "@/voice/binding/submitVoiceComposerText";
import { createDefaultActionExecutor } from "@/sync/ops/actions/defaultActionExecutor";
import { openSessionAuthoringAction } from '@/sync/ops/actions/sessionAuthoringActions';
import { createFrontDoorActionExecute } from "@/sync/ops/actions/frontDoorRuntimeActionExecutor";
import { isActionOutcomeUnknownErrorCodeV1 } from "@happier-dev/protocol/actions/actionExecutionResult";
import { PendingResetStartSetResultV1Schema } from "@happier-dev/protocol/sessions/pending/pendingRequestedActionV1";
import { usageResetStartFailureMessage } from "@/components/settings/usage/widgets/plans/usageResetStartFailure";
import { executeSessionComposerResolution } from "@/sync/domains/input/slashCommands/executeSessionComposerResolution";
import { SessionWorkAgentsLine } from "@/components/sessions/work/SessionWorkAgentsLine";
import { useSessionWorkOpeners } from "@/components/sessions/work/useSessionWorkOpeners";
import { SessionCrewStopAll } from "@/components/sessions/work/SessionCrewStopAll";
import { describeWorkAgents } from "@/components/sessions/work/workAgentsLine";
import { WorkStandstillNote } from "@/components/sessions/work/WorkStandstillNote";
import { useWorkStandstill } from "@/components/sessions/work/workStops";
import { useSessionSelector } from "@/sync/store/hooks";
import { SESSION_WORK_STATE_STATUS_BADGE_KEY } from "@/components/sessions/workState/sessionWorkStatePresentation";
import { resolveSessionActivityStatusBadgePresentation, shouldRetainSessionActivityStatusBadge, summarizeSessionManagedWorkflowRuns } from "@/components/sessions/workState/sessionActivityPresentation";
import { SessionWorkerQuestion } from "@/components/sessions/work/SessionWorkerQuestion";
import { useSessionManagedWorkflowRuns } from "@/components/workflows/run/useContextManagedWorkflowRuns";
import { EMPTY_SESSION_WORKFLOW_ACTIVITY, useSessionWorkSources } from "@/components/sessions/work/sessionWorkSources";
import { groupWorkByState, type WorkItem } from "@/components/sessions/work/workProjection";
import type { SessionCrewTreeRow } from "@/components/sessions/work/projectSessionCrewTree";

const NO_SUBAGENTS: Parameters<typeof useSessionWorkOpeners>[0]['subagents'] = Object.freeze([]);
const NO_CREW_ROWS: readonly SessionCrewTreeRow[] = Object.freeze([]);
const NO_WORK_WORKERS: Readonly<{ needsYou: readonly WorkItem[]; running: readonly WorkItem[] }> = Object.freeze({
    needsYou: Object.freeze([]) as readonly WorkItem[],
    running: Object.freeze([]) as readonly WorkItem[],
});

import { describeWorkPaneLine } from "@/components/sessions/work/workPaneLine";
import { joinHappierFacts } from "@happier-dev/plugin-ui/presentation";
import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import { STALE_SESSION_RUNNER_STATUS_BADGE_KEY, buildStaleSessionRunnerNoticePresentation, type StaleSessionRunnerOperationStatus } from "@/components/sessions/sessionRunner/staleSessionRunnerNoticePresentation";
import { readStaleSessionRunnerRuntimeState } from "@/sync/domains/sessionRunnerRuntime/sessionRunnerRuntimeStatus";
import type { SessionRunnerRuntimeStatusSnapshot } from "@/sync/domains/sessionRunnerRuntime/sessionRunnerRuntimeStatusRetention";
import { RestartSessionRunnerResultV1Schema } from '@happier-dev/protocol/sessions/control/sessionRunnerRestartV1';
import { readSessionModelCatalogV1 } from '@happier-dev/protocol/sessions/metadata/sessionModelCatalogV1';
import { readSessionWorkStateFromMetadata } from "@/sync/domains/session/workState/readSessionWorkState";
import { useBotPause } from "@/components/sessions/work/useBotPause";
import { SessionWorkStatePopover } from "@/components/sessions/workState/SessionWorkStatePopover";
import type { SessionWorkStateGoalSetRequest, SessionWorkStateOperationResult } from "@/components/sessions/workState/SessionWorkStateContent";
import { useSessionGoalEditing } from "@/components/sessions/workState/sessionGoalEditingAvailability";
import { createGoalActionChip } from "@/components/sessions/agentInput/definitions/createGoalActionChip";
import { resolveSessionActionDefaultBackend, resolveSessionActionDefaultTarget, resolveSessionActionDefaultTargetKey, resolveSessionModelActionTarget } from "@/sync/domains/session/resolveSessionActionDefaultBackend";
import { resolveSessionActionDefaultBackendTitle } from "@/sync/domains/session/resolveSessionActionDefaultBackendTitle";
import type { OpenApprovalAttentionArtifactForSession } from "@/sync/domains/artifacts/approvalArtifacts";
import { resolveServerIdForSessionIdFromLocalCache } from "@/sync/runtime/orchestration/serverScopedRpc/resolveServerIdForSessionIdFromLocalCache";
import { narrowSessionModelPickerToAllowedModels, readEffectiveAllowedModelRef, narrowEmbeddedComposerInputLock, resolveEmbeddedComposerControls, resolveEmbeddedComposerInputPresentation, type SessionViewEmbeddedPresentation } from "@/components/sessions/shell/embedded/embeddedSessionPresentation";
import { areServerProfileIdentifiersEquivalent, getServerProfileById } from "@/sync/domains/server/serverProfiles";
import { useAttachmentsUploadConfig } from "@/components/sessions/attachments/useAttachmentsUploadConfig";
import { useAttachmentDraftManager } from "@/components/sessions/attachments/useAttachmentDraftManager";
import { SessionDraftAdmissionContext } from "@/components/sessions/drafts/sessionDraftAdmission";
import { clearSessionAttachmentDrafts, readSessionAttachmentDrafts, resolveSessionAttachmentDraftScope, sessionAttachmentDraftKey, type SessionAttachmentDraftScope, writeSessionAttachmentDrafts } from "@/components/sessions/attachments/sessionAttachmentDraftStore";
import { buildAttachmentUploadWaitingBadge } from '@/components/sessions/attachments/attachmentUploadWaitingBadge';
import {
    AttachmentUploadCancelled,
    buildSessionAttachmentIngressMeta,
    recoverRejectedAttachmentDrafts,
    uploadAttachmentDraftsToSession,
    type IssuedUploadedAttachment,
} from "@/components/sessions/attachments/uploadAttachmentDraftsToSession";
import { describeSessionUploadFailure } from '@/components/transfers/describeSessionUploadFailure';
import { classifyTransferFailure } from '@/sync/domains/transfers/runtime/transferRuntime';
import { MACHINE_RPC_TIMEOUT_ERROR_CODE } from '@/sync/runtime/orchestration/serverScopedRpc/machineRpcTimeoutError';
import { createSessionDraftMessageExecute, submitSessionDraft } from './submitSessionDraft';
import { readSessionComposerMessageAdmission } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { describeAttachmentUploadSource } from "@/components/sessions/attachments/uploadAttachmentDraftsToSession";
import { formatAttachmentSelectionSummary, readSessionAttachmentDescriptorsV1 } from "@happier-dev/protocol/messages/structured/sessionAttachmentsInputV1";
import { buildScopedSessionRouteHref } from "@/hooks/session/sessionRouteServerScope";
import { useSessionResumeRequestListener } from "@/components/sessions/model/sessionResumeRequests";
import { useExternalSessionTakeover } from "@/components/sessions/model/useExternalSessionTakeover";
import { suggestExternalSessionTakeoverDirectory } from "@/components/sessions/external/takeover/suggestExternalSessionTakeoverDirectory";
import { useExternalSessionRuntime } from "@/components/sessions/model/useExternalSessionRuntime";
import { useEnabledAgentIds } from "@/agents/hooks/useEnabledAgentIds";
import { resolveAgentUiBehavior, resolveSessionGoalActionCapabilityProfile } from "@/agents/registry/registryUiBehavior";
import { createAgentSettingsRoute } from '@/agents/catalog/agentSettingsRoutes';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { buildConnectedAccountSettingsRoute } from '@/sync/domains/connectedServices/connectedAccountSettingsRoute';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';
import { readCloudCredential, readSessionAgentCloudPresentation } from '@/agents/registry/agentCloudDeclarationPresentation';
import { HomeCloudConsentNotice } from '@/components/sessions/new/components/HomeCloudConsentNotice';
import { useHomeCloudConsent } from '@/components/settings/connectedServices/account/useHomeCloudConsent';
import { useQualifiedConnectedAccountTargetPresentations } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountTargetPresentations';
import type { SessionParticipantTarget } from "@/sync/domains/session/participants/participantTargets";
import type { SessionAgentActivityState } from "@/hooks/session/useSessionAgentActivity";
import type { DiscardedPendingMessage, PendingMessage } from "@/sync/domains/state/storageTypes";
import { findProviderRefusedMessage } from "@/components/sessions/pending/pendingMessageVisualState";
import { useManagedWakeRecovery } from "@/components/sessions/pending/useManagedWakeRecovery";
import type { SessionManagedRunPresentation } from "@/components/sessions/pending/ManagedRunTranscriptSurface";
import type { SessionDeliveryFailureLine } from "@/components/sessions/pending/sessionDeliveryFailureContext";
import { useSessionManagedCreation } from '@/components/settings/machines/managed/useSessionManagedCreation';
import { useActionOperationStopControl } from '@/components/inbox/actionOperations/useActionOperationStopControl';
import { formatActiveStepElapsed } from '@/components/projects/deployments/DeploymentStepStrip';
import { submitPendingActivationRequest } from "@/components/sessions/pending/pendingActivationRequest";
import { useSessionPendingActivationPresentation } from "@/components/sessions/pending/useSessionPendingActivationPresentation";
import { useSessionPeerWake } from "@/components/sessions/peerWake/useSessionPeerWake";
import { readSessionPeerState } from '@/sync/api/session/sessionPeerWakeApi';
import { pendingActivationLineCopy } from "@/components/sessions/pending/pendingActivationLineCopy";
import { usePlainSessionWaitsForResume } from "@/components/sessions/pending/usePlainSessionWaitsForResume";
import { SessionExchangeCheckInBanner, useSessionExchangeCheckInRoot } from "@/components/sessions/pending/ExchangeCheckInBanner";
import type { SessionManagedWakePresentation } from "@/components/sessions/pending/useSessionManagedWakePresentation";
import { ManagedWakePopover, describeManagedWakeLabel } from "@/components/sessions/pending/ManagedWakePopover";
import { getMachineSentenceName, keepHyphenatedNameTogether } from "@/utils/sessions/machineDisplayNames";
import { describeMachinePresenceLine } from "@/utils/sessions/machinePresenceLine";
import { resolveHomeDisplayLabel } from "@/components/settings/server/homeDisplayName";
import { machineCollectionHref } from "@/components/settings/machines/collection/machineCollectionModel";
import { useWaitingMachine } from "@/components/settings/machines/managed/useWaitingMachine";
import { presentMachineAgentStartRefusal } from "@/components/machines/agents/presentMachineAgentStartRefusal";
import { machinePageHref } from "@/components/machines/page/machinePageHref";
import { resumeActionExecutionResult } from "@/components/approvals/actionApprovalContinuation";
import { buildApprovalHref } from "@/components/approvals/approvalNavigation";
import { useOpenManagedMachineStartApprovalId } from "@/hooks/inbox/useOpenManagedMachineStartApprovalId";
import type { ComposerStructuredInputMention } from "@/sync/domains/input/draftValues/sessionDraftValueTypes";
import type { StorageState } from "@/sync/store/types";
import type { StorageSubscriptionScope } from "@/sync/domains/state/storageSubscriptions";
import { readSessionWorkStatePrimaryItemV1 } from "@happier-dev/protocol/sessions/work/state/sessionWorkStatePrimary";
import { ConnectedServiceIdSchema, type ConnectedAccountServiceKey } from "@happier-dev/protocol/connect/connected-service-bindings";
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from "@happier-dev/protocol/plugins/contribution-identity";
import { NON_BYPASSING_SESSION_PERMISSION_MODES } from "@happier-dev/protocol/runtime/permissionIntentV1";
import { RawIngressStructuredInputV1Schema, hasRawStructuredInputSemanticContentV1 } from "@happier-dev/protocol/runtime/input/structuredInputV1";
import { SessionUpdatePostOutputV1Schema } from "@happier-dev/protocol/sessions/relations/workerUpdateV1";
import { captureSessionComposerMessageAttachments, readSessionComposerMessageIntent, readSessionComposerMessagingOutcome, sessionComposerMessageAttachmentDelivery, submitSessionComposerMessagingAction } from "@/components/sessions/composer/sessionComposerMessaging";
import { observeComposerSubmissionCleanup } from '@/sync/domains/transfers/ops/observeComposerSubmissionCleanup';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1 } from "@happier-dev/protocol/runtime/input/structuredInputV1";
import { sanitizeSessionUserMessageSendMeta } from "@happier-dev/protocol/sessions/userMessageRpc";
import type { ComposerAttachmentDraftV1, ComposerAttachmentInputV1 } from "@happier-dev/protocol/runtime/input/composerAttachmentV1";
import type { ComposerRefV1 } from "@happier-dev/protocol/plugins/ui/composerRef";
import type { ComposerSnapshotV1, ComposerTransactionResultV1 } from "@happier-dev/protocol/plugins/ui/composer";
import { SESSION_RUNNER_RUNTIME_METADATA_KEY } from "@happier-dev/protocol/sessions/control/sessionRunnerRuntimeV1";
import { isHiddenSystemSession } from '@happier-dev/protocol/sessions/metadata/systemSessionV1';
import { readSessionProviderBindingMetadataV1 } from "@happier-dev/protocol/providers/sessions/bindingMetadataV1";
import { SESSION_MODEL_CHOICE_BY_OWNER_V1, SessionModelTransitionResultV1Schema, type SessionModelTransitionResultV1 } from "@happier-dev/protocol/sessions/control/modelTransitionV1";
import { sameStrictJsonValue, StrictJsonValueSchema } from "@happier-dev/protocol/json/strictJsonValue";
import { SESSION_MESSAGE_MODEL_SELECTION_V1_META_KEY, withSessionMessageModelSelectionV1, type ProviderBoundModelRef } from "@happier-dev/protocol/providers/model-selection";
import { useProviderSettings } from "@/providers/hooks/useProviderSettings";
import { useProviderBindingStatus } from "@/providers/hooks/useProviderBindingStatus";
import { presentSessionProviderBinding } from "@/providers/session/presentation";
import { EMPTY_PICKER_CONNECTED_SERVICES, useProviderModelProjection } from "@/providers/hooks/useProviderModelProjection";
import { ExistingSessionModelPicker } from "@/components/sessions/modelPicker/ExistingSessionModelPicker";
import { SessionModelRoutingHint } from '@/components/sessions/modelPicker/SessionModelRoutingHint';
import { readSessionConnectedServiceBindings } from '@/sync/domains/connectedServices/readSessionConnectedServiceBindings';
import { ConnectedServiceBindingsV2IngressSchema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { SessionModelNativeSourceLabelContext } from "@/components/sessions/modelPicker/SessionModelSourceBrowseHandoff";
import { hiddenModelVisibilityKeys, type SessionModelProjectionGroup } from "@/components/sessions/modelPicker/buildSessionModelPickerSections";
import { isTeamCredentialProviderModelPickerValue, sessionModelPickerValueFromRef, sessionModelSelectionKey, type SessionModelPickerOptionValue } from "@/components/sessions/modelPicker/sessionModelSelectionKey";
import { favoriteModelPickerKey, projectFavoriteModelEntries } from "@/components/sessions/modelPicker/favoriteModelEntries";
import { readFavoriteModelPresentations } from '@/sync/domains/state/favoriteModelPresentationUiState';
import { hapticsLight } from "@/components/ui/theme/haptics";
import { useSessionViewBootstrap } from "@/components/sessions/shell/view/useSessionViewBootstrap";
import { type SessionPresentationIntentApplier } from "@/components/sessions/companion/presentation/SessionCompanionPresentationBridge";
import { ComposerAuxiliaryFrame } from "@/components/sessions/shell/view/ComposerAuxiliaryFrame";
import { COMPOSER_CONTENT_HORIZONTAL_INSET } from "@/components/sessions/agentInput/composerContentInset";
import { WarningActionBanner } from "@/components/sessions/shell/view/WarningActionBanner";
import { isSessionOpenInOlderTerminal, resolveSessionCliVersionNotice } from "@/components/sessions/sessionRunner/sessionCliVersionNotice";
import { RowStatusLine } from '@/components/ui/status/RowStatusLine';
import { useComposerBannerCollapse } from "@/components/sessions/composerBanners/ComposerBannerCollapseProvider";
import { useClipboardWrite } from "@/hooks/ui/useClipboardWrite";
import { buildCollapsedComposerBannerBadge, buildComposerBannerHideAction } from "@/components/sessions/composerBanners/composerBannerCollapse";
import { readExternalSessionLink } from "@/sync/domains/session/external/readExternalSessionLink";
import { createExternalSessionTranscriptLiveSourceKeyFromLink, readExternalSessionTranscriptStorageState, resolveExternalSessionTranscriptAuthorityState } from "@/sync/runtime/external/externalSessionTranscriptAuthority";
import { formatShortRelativeTimeAt } from "@/utils/time/formatShortRelativeTime";
import { combineSessionViewExtraActionChips } from "@/components/sessions/shell/view/combineSessionViewExtraActionChips";
import { resolveSessionViewModeOptionIds } from "@/components/sessions/shell/view/resolveSessionViewModeOptionIds";
import { readSessionModelSelectionForComposer, readSessionModesState } from "@/sync/domains/sessionControl/readSessionControlMetadata";
import { useRunningAgentControlCatalog } from '@/sync/domains/sessionControl/useRunningAgentControlCatalog';
import { computeSessionModePickerControl } from "@/sync/domains/sessionControl/sessionModeControl";
import { useSessionListRuntimeNowMs } from "@/hooks/session/sessionListRuntimeClock";
import { type ServerCredentialAccountScopeBinding } from "@/sync/domains/scope/useServerCredentialAccountScopes";
import { presentExternalSessionOperationShell } from "@/components/sessions/shell/../external/progress/externalSessionOperationShellPresentation";
import { readExternalSessionOperationPresentationFromMetadata } from "@/components/sessions/shell/../transcript/items/externalSessionOperationMetadata";
import { useSessionHomeUnusableNotice } from "@/components/navigation/connectionStatus/HomeReachabilityGate";
import { resolveSessionViewRuntimeDisplayState } from "@/components/sessions/shell/view/resolveSessionViewRuntimeDisplayState";
import { useSessionViewExternalControlFooter } from "@/components/sessions/shell/view/useSessionViewExternalControlFooter";
import type { resolveExternalSessionRuntimePresentation } from "@/components/sessions/presentation/externalSessionRuntimePresentation";
import type { resolveExternalSessionIdentityPresentation } from "@/components/sessions/presentation/externalSessionIdentityPresentation";
import { formatSessionFailureLine, presentModelChangeFailureCause } from "@/components/sessions/presentation/sessionRuntimeIssuePresentation";
import { resolvePermissionRequestWait, resolveSessionComposerNotice, resolveSessionViewConnectionStatus, type SessionViewPendingQueueAction, type SessionViewPendingQueueLine, type SessionViewProviderBindingLine } from "@/components/sessions/shell/view/resolveSessionViewConnectionStatus";
import { isPendingMessageForRecipient } from "@/sync/domains/pending/pendingMessageRecipient";
import { releaseHomeCloudCredentialBlockedPending } from "@/sync/domains/session/input/releaseHomeCloudCredentialBlockedPending";
import { isPendingTerminalTeamRefusal } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { resolveSessionGuardComposerState } from "@/components/sessions/shell/view/resolveSessionGuardComposerState";
import { readSessionListGuardState } from "@/sync/domains/session/listing/sessionListRenderable";
import { readSessionStopTranscriptRecordV1 } from '@happier-dev/protocol/machines/guard/sessionGuardStateV1';
import { resolveSessionStopMarkerRecord } from '@/components/sessions/transcript/events/sessionStopMarker';
import { useSessionStopRecord } from '@/components/sessions/transcript/events/useSessionStopRecord';
import { keepMachineGuardWorkRunningViaAction } from "@/sync/domains/machines/guard/machineGuardRpc";
import { useSessionReachableMachineTarget } from "@/components/sessions/shell/../model/useSessionMachineReachability";
import { useSessionMachineControlTarget } from "@/components/sessions/shell/../model/useSessionMachineTarget";
import { buildStructuredInputMetaOverrides, mergeMessageMetaOverrides } from "@/components/sessions/agentInput/structuredInputMentions";
import { type SessionAuthSurfaceState } from "@/components/sessions/shell/sessionAuthSurfaceState";
import { selectSessionViewShellSessionForRouteState } from "@/components/sessions/shell/sessionViewStableSession";
import { useSessionRuntimeStatusSource } from "@/components/sessions/shell/useSessionRuntimeStatusSource";
import { SESSION_USAGE_LIMIT_RECOVERY_BADGE_KEY, buildSessionUsageLimitRecoveryPresentation, resolveSessionUsageLimitRecoveryOperationStatus, isSessionUsageLimitRecoveryCheckNowAction, isSessionUsageLimitRecoveryCheckingOperationAction, readSessionUsageLimitRecoveryFromMetadata, type SessionUsageLimitRecoveryActionKind, type UsageLimitRecoveryOperationStatus, type UsageLimitRecoverySettings } from "@/components/sessions/usageLimitRecovery/sessionUsageLimitRecoveryPresentation";
import { readHandOverHelpers } from "@/components/sessions/stayInCharge/handOverFacts";
import { readSavedTaskHandoverSelections } from "@/components/sessions/work/sessionWorkTaskItems";
import { openHandOver as openHandOverPage, useHandOverOpen } from "@/components/sessions/stayInCharge/handOverPageState";
import { AgentPickerHelpersNote } from "@/components/sessions/agentPicker/AgentPickerHelpersNote";
import { UsageLimitAccountFlow } from "@/components/sessions/usageLimitRecovery/UsageLimitAccountFlow";
import { UsageLimitHelpersNote } from "@/components/sessions/usageLimitRecovery/UsageLimitHelpersNote";
import { isUsageLimitedWorkItem } from "@/components/sessions/usageLimitRecovery/usageLimitHelpers";
import { SessionUsageLimitRecoveryCard } from "@/components/sessions/usageLimitRecovery/SessionUsageLimitRecoveryBanner";
import { buildMultiProviderPoolSettingsRoute } from "@/components/settings/connectedServices/collection/connectedServicesCollectionRoutes";
import { readConversationGoneIssue, resolveSessionStartFailureNotice } from "@/components/sessions/startFailure/sessionStartFailureNotice";
import { buildSessionNearLimitPresentation, dismissSessionNearLimit, readDismissedSessionNearLimitKeys } from "@/components/sessions/usageLimitRecovery/sessionNearLimitPresentation";
import { formatResetAtTime } from "@/utils/time/formatResetAtTime";
import { formatUsageLimitRecoveryOperationError } from "@/components/sessions/usageLimitRecovery/formatUsageLimitRecoveryOperationError";
import { buildSessionUsageLimitRecoveryOperationFailureAlert, isResetCreditNotUsed, readSessionUsageLimitRecoveryLifecycleFailure, type SessionUsageLimitRecoveryOperationFailureResult } from "@/components/sessions/usageLimitRecovery/sessionUsageLimitRecoveryOperationFailureAlert";
import { handleReadyUsageLimitRecoveryResult } from "@/components/sessions/usageLimitRecovery/sessionUsageLimitRecoveryReadyResult";
import { normalizeSessionUsageLimitRecoveryOperationResultV1, SessionUsageLimitRecoveryOperationResultV1Schema, type SessionUsageLimitRecoveryOperationResultV1 as SessionUsageLimitRecoveryOperationResult } from "@happier-dev/protocol/sessions/control/sessionUsageLimitRecoveryOperationResultV1";
import { presentConnectedServiceQuotaFreshness } from '@/sync/domains/connectedServices/presentConnectedServiceQuotaFreshness';
import { buildUsageLimitIssueFingerprint, isPendingUsageLimitRecoveryStatus, isSessionUsageLimitRecoveryForIssue, readSessionUsageLimitWaitFromMetadata, readUsageLimitIssueFailureIdentity } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { readSharedSessionMachineId } from '@/sync/ops/sessionMachineTarget';
import { AccountUsageResetStatus, AccountUsageResetWait } from "@/components/settings/connectedServices/usage/AccountUsageResetStatus";
import { quietQuotaGaugeForSessionFailure } from "@/sync/domains/connectedServices/connectedServiceQuotaGauge";
import {
    getConnectedServiceQuotaRecoveryCreditCheckInput,
    hasNewRecoveryCreditObservation,
    readFreshRecoveryCreditObservationTime,
    readConnectedServiceQuotaRecoveryCreditActionPresentation,
    resolveConnectedServiceQuotaRecoveryCreditReceiptNoticeKey,
    type UnconfirmedAccountUsageReset,
} from "@/sync/domains/connectedServices/connectedServiceQuotaRecoveryCreditReceiptPresentation";
import { useSessionProviderUsage } from "@/components/sessions/usage/useSessionProviderUsage";
import type { ComposerAgentContinuationIntentV1, SessionAgentTransitionResultV1 } from "@happier-dev/protocol/sessions/agentTransition";
import { Icon, type IconName } from "@/components/ui/icons/Icon";
import { useNewSessionDockBlocksComposerFocus } from '@/components/sessions/new/navigation/newSessionEntry';
import type { SessionComposerModel } from "./sessionComposerModel";
import { buildSideQuestionEntryBadge, buildSideQuestionStatusBadge, SIDE_QUESTION_STATUS_BADGE_KEY, useSessionSideQuestion } from "@/components/sessions/sideQuestion/useSessionSideQuestion";
import { openSessionSideQuestionFromComposer } from '@/sync/domains/session/subagents/sideQuestions/sessionSideQuestionActions';
import type { SessionSideQuestionPresentation } from '@/sync/domains/session/subagents/sideQuestions/sessionSideQuestionUiState';

// The open side question mounts the Run's transcript list; a composer without one never loads it.
const SideQuestionSurface = React.lazy(() => import("@/components/sessions/sideQuestion/SideQuestionSurface")
    .then((module) => ({ default: module.SideQuestionSurface })));


const MAX_USAGE_LIMIT_RECOVERY_READY_TIMER_MS = 2_147_483_647;
const EMPTY_SESSION_MODEL_PROJECTION_GROUPS: readonly SessionModelProjectionGroup[] = [];
const EMPTY_TEAM_CREDENTIAL_RESOURCES: readonly never[] = [];
const EMPTY_SESSION_ROUTE_HIDDEN_SOURCES: readonly never[] = [];

const EMPTY_OUTBOUND_HANDOFF_SCOPE: StorageSubscriptionScope = Object.freeze({});

/**
 * The same reader sampled once, for the imperative callers that ask at a single
 * instant (a failed outbound handoff deciding whether restoring the composer is
 * safe). A subscriber must use the selector above instead: this answer is stale
 * the moment the pending row or the transcript row lands.
 */
/** A failed Resume says that it is the Resume that failed; an unconfirmed one keeps its own title. */
function resumeFailureTitle(reason: string, code: string | null): Readonly<{ title?: string }> {
    if (code === RPC_ERROR_CODES.OUTCOME_UNKNOWN) return { title: t('session.resumeOutcomeUnknown') };
    return isActionOutcomeUnknownErrorCodeV1(code) || reason === t('session.resumeFailed') ? {} : { title: t('session.resumeFailed') };
}

function readCanonicalOutboundHandoffForLocalId(
    sessionId: string,
    localId: string | null,
): ArmedAgentContinuationInputCustody {
    return selectCanonicalOutboundHandoffForLocalId(storage.getState(), sessionId, localId);
}

/** The admission half of the reader above, for callers that only ask that. */
function hasCanonicalOutboundHandoffForLocalId(sessionId: string, localId: string | null): boolean {
    return readCanonicalOutboundHandoffForLocalId(sessionId, localId) !== 'absent';
}

/** One press of the model picker: `taken` says whether the Session holds that model once its computer has answered. */
type ModelChoice = Readonly<{ taken: Promise<boolean>; settle: (taken: boolean) => void }> & {
    carried: boolean;
};

function createModelChoice(): ModelChoice {
    const { promise: taken, resolve: settle } = createDeferredOnce<boolean>();
    return { taken, settle, carried: false };
}

type ComposerSemanticDraftCurrentnessSnapshot = Readonly<{
    values: ComposerSemanticDraftSnapshot;
    repositoryCurrentness: SessionDraftCurrentness;
    composerCurrentness: ComposerDraftFieldCurrentness;
}>;

/** The routing and next-prompt choices a sent message takes with it, beside its text, references and attachments. */
const SENT_DRAFT_CHOICE_FIELD_IDS = [
    'target.routing.recipient',
    'target.routing.agentContinuation',
    'target.routing.executionRunDelivery',
    'extensions.happier.sessionDiscussionSelectionSourceV1',
    'extensions.happier.nextPromptPermissionModeV1',
] as const;

type ComposerSemanticDraftClearResult = Readonly<{
    clearedFieldIds: readonly SessionDraftValueFieldId[];
    textCleared: boolean;
}>;

function readObjectRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}

type ResumeReplacementContinuation = Extract<NonNullable<V2SessionRecord['replacementContinuation']>, { status: 'resume' }>;

function readResumeReplacementContinuation(details: unknown): ResumeReplacementContinuation | null {
    const parsed = V2SessionRecordSchema.shape.replacementContinuation.safeParse(
        readObjectRecord(details)?.replacementContinuation,
    );
    return parsed.success && parsed.data?.status === 'resume' ? parsed.data : null;
}

const EMPTY_AGENT_INPUT_STATUS_BADGES: readonly AgentInputStatusBadge[] = Object.freeze([]);

/** The running answer's rights, where the Agent keeps them to the end although the person has chosen tighter ones. */
function readRunningAnswerEarlierRights(session: Session | null) {
    const fact = session?.agentState?.activeTurnPermissionV1;
    return fact && session.latestTurnStatus === 'in_progress' && session.latestTurnId === fact.turnId ? fact : null;
}

function isUsageLimitRecoverySwitchAction(kind: SessionUsageLimitRecoveryActionKind): boolean {
    return kind === 'switch_fallback_now'
        || kind === 'switch_account_now';
}

function readUsageLimitRecoveryDiagnosticProfileActionRoute(
    result: SessionUsageLimitRecoveryOperationFailureResult,
): ReturnType<typeof resolveConnectedServiceProfileActionRoute> {
    const rawServiceId = typeof result.uxDiagnostic?.serviceId === 'string'
        ? result.uxDiagnostic.serviceId.trim()
        : '';
    const rawProfileId = typeof result.uxDiagnostic?.profileId === 'string'
        ? result.uxDiagnostic.profileId.trim()
        : '';
    return resolveConnectedServiceProfileActionRoute(
        {
            serviceId: rawServiceId,
            ...(rawProfileId ? { profileId: rawProfileId } : {}),
        },
        getConnectedServiceRegistrySnapshot().entries,
    );
}

/**
 * A signed-out Account where no composer shows (the composer's status line says it otherwise). It says
 * what happened in the person's words, never the transport's "Authentication required".
 */
export function SessionAuthRecoveryBanner() {
    const router = useDestinationRouter();

    return (
        <WarningActionBanner
            testID="session-auth-sync-error"
            actionTestID="session-auth-sync-error-restore"
            title={t('session.accountSignedOut.status')}
            body={t('session.accountSignedOut.detail')}
            actionLabel={t('session.accountSignedOut.action')}
            onActionPress={() => router.push('/restore')}
        />
    );
}

/**
 * The Session composer input with its live text. Typing re-renders this leaf, never the loaded
 * Session view: the view reads the text when it acts (send, actions, persistence) and follows
 * only what the text means to it. A pending-message edit shows that edit's own text instead.
 */

export type SessionComposerControllerOptions = Readonly<{
    embedded: SessionViewEmbeddedPresentation | null;
    authSurfaceState: SessionAuthSurfaceState | null;
    sessionId: string;
    routeServerId?: string | null;
    accountBinding: ServerCredentialAccountScopeBinding | null;
    session: Session;
    pane: ReturnType<typeof useSessionViewBootstrap>['pane'];
    isMachineReachable: boolean;
    machineReachability: ReturnType<typeof useSessionViewBootstrap>['machineReachability'];
    /** The word the header uses for a created machine that is asleep, starting or stopping. */
    machinePower?: ReturnType<typeof useSessionViewBootstrap>['machinePower'];
    /** This surface's focus and presentation, read when acting and followed by subscription (never a render input). */
    presence: SessionSurfacePresenceSignal;
    /** This presentation owns the Session's composer seat (the elected one of the route and the panes showing it). */
    ownsComposerSeat: boolean;
    /** The seat's election read when acting, never a render input. */
    readComposerSeatCurrent: () => boolean;
    isEncryptedSessionLocked: boolean;
    executionRunsEnabled: boolean;
    participantTargets: readonly SessionParticipantTarget[];
    endedRecipients?: SessionAgentActivityState['endedRecipients'];
    approvalRequests: ReadonlyArray<OpenApprovalAttentionArtifactForSession>;
    initialAttachmentDrafts: readonly AttachmentDraft[] | null;
    attachmentsUploadsEnabled: boolean;
    attachmentsUploadsAvailable: boolean;
    homePictureMaxFileBytes: number | undefined;
    browserContextStateForComposer: BrowserContextState | null;
    browserContextComposerContext: SessionBrowserContextRuntime['composerContext'] | null;
    pendingMessages: readonly PendingMessage[];
    discardedMessages?: readonly DiscardedPendingMessage[];
    pendingMessagesLoaded?: boolean;
    pendingReadState?: 'loading' | 'error';
    showAutomations?: boolean;
    managedWakePresentation: SessionManagedWakePresentation;
    externalSessionRuntime: ReturnType<typeof useExternalSessionRuntime>;
    externalSessionRuntimePresentation: ReturnType<typeof resolveExternalSessionRuntimePresentation> | null;
    externalSessionIdentityPresentation: ReturnType<typeof resolveExternalSessionIdentityPresentation>;
    sessionRunnerRuntimeStatus: SessionRunnerRuntimeStatusSnapshot | null;
    sessionRunnerRuntimeStatusMachineId: string | null;
    onSessionRunnerRuntimeStatusInvalidated: () => void;
    // The focused surface owns the one collaboration availability/target derivation; the loaded
    // view consumes it so the composer access chip cannot resolve a second answer.
    collaborationTarget: SessionAddress | null;
    collaborationAvailable: boolean;
    foldCollaborationHeaderEntry: boolean;
    openSessionAccess: () => void;
    openWorkStateRequestKey: number | null;
}>;

// The card already waits: choosing to wait changes nothing.
const KEEP_WAITING = () => undefined;

/** One mounted owner for the Session composer; hosts consume its existing subtree and handlers. */
export function useSessionComposerController({
    authSurfaceState,
    sessionId,
    routeServerId,
    accountBinding,
    session,
    pane,
    isMachineReachable,
    machineReachability,
    machinePower,
    presence,
    ownsComposerSeat,
    readComposerSeatCurrent,
    isEncryptedSessionLocked,
    executionRunsEnabled,
    participantTargets,
    endedRecipients,
    approvalRequests,
    initialAttachmentDrafts,
    attachmentsUploadsEnabled: machineAttachmentsUploadsEnabled,
    attachmentsUploadsAvailable: machineAttachmentsUploadsAvailable,
    homePictureMaxFileBytes,
    browserContextStateForComposer,
    browserContextComposerContext,
    pendingMessages,
    discardedMessages,
    pendingMessagesLoaded,
    pendingReadState,
    showAutomations,
    managedWakePresentation,
    externalSessionRuntime,
    externalSessionRuntimePresentation,
    externalSessionIdentityPresentation,
    sessionRunnerRuntimeStatus,
    sessionRunnerRuntimeStatusMachineId,
    onSessionRunnerRuntimeStatusInvalidated,
    collaborationTarget,
    collaborationAvailable,
    foldCollaborationHeaderEntry,
    openSessionAccess,
    openWorkStateRequestKey,
    embedded,
}: SessionComposerControllerOptions) {
    const embeddedComposerControls = React.useMemo(() => resolveEmbeddedComposerControls(embedded), [embedded]);
    const sessionAccountLifetime = accountBinding && (isEmbedWindowContext() || accountBinding.isCurrent())
        ? accountBinding
        : null;
    const sessionAccountScope = sessionAccountLifetime?.scope ?? null;
    const phoneAskSheet = usePhoneAskSheet();
    const phoneComposerDocked = usePhoneComposerDock();
    const sessionManagedCreation = useSessionManagedCreation({ serverId: sessionAccountScope?.serverId ?? routeServerId ?? null,
        accountId: sessionAccountScope?.accountId ?? null, sessionId }, session);
    const managedCreationStop = useActionOperationStopControl(sessionManagedCreation?.operation);
    const acceptedSessionAccountLifetime = sessionAccountLifetime ? readServerAccountScopeOwnerLifetime(sessionAccountLifetime) : null;
    // Set by the status line's Home fact below.
    const reportHomeUnansweredRef = React.useRef<(unanswered: boolean) => boolean>(() => false);
    const presentSessionActionOutcome = React.useCallback((error: unknown, lifetime: typeof sessionAccountLifetime, stopRetry?: SessionStopRetryPresentation,
        machine?: ComposerSessionMachine, homePicture = false) => {
        if (!lifetime?.isCurrent() || !composerPresentationMountedRef.current) return;
        const pendingApproval = error instanceof HappyError
            && error.code === 'approval_request_created'
            && ActionApprovalRequestCreatedResultAnswerSchema.safeParse(error.details).success;
        if (pendingApproval) Modal.alert(t('approvals.title'), getErrorMessage(error) || t('errors.failedToSendMessage'));
        else if (isComposerHomeUnreachable(error) && reportHomeUnansweredRef.current(true)) return;
        else alertComposerError(error, stopRetry, machine, homePicture);
    }, []);
    const sessionAccountScopeKey = sessionAccountScope
        ? serverAccountScopeKeySuffix(sessionAccountScope)
        : 'local';
    const companionAddress = React.useMemo(
        () => normalizeSessionAddress(routeServerId ?? null, sessionId),
        [routeServerId, sessionId],
    );
    const [pendingMessageEdit, setPendingMessageEdit] = React.useState<PendingMessageComposerEditState | null>(null);
    const pendingMessageEditRef = React.useRef(pendingMessageEdit);
    const activeComposerRef = React.useMemo<ComposerRefV1>(() => pendingMessageEdit
        ? { kind: 'pendingMessage', sessionId, localId: pendingMessageEdit.localId }
        : { kind: 'session', sessionId }, [pendingMessageEdit?.localId, sessionId]);
    const activeComposerRefRef = React.useRef<ComposerRefV1>(activeComposerRef);
    activeComposerRefRef.current = activeComposerRef;
    const composerPresentationMountedRef = React.useRef(true);
    const sessionPresentationApplierRef = React.useRef<SessionPresentationIntentApplier | null>(null);
    const composerInputFocusedRef = React.useRef(false);
    const composerActionBarLayoutRef = React.useRef<ComposerSnapshotV1['layout']>('wrap');
    const composerFocusRequestRef = React.useRef<(() => void) | null>(null);
    const promptPickerOpenRequestRef = React.useRef<PromptPickerOpenRequest | null>(null);
    const composerPresentationAccountLifetime = sessionAccountLifetime;
    // Focus and presentation only gate what this composer does when it acts, and start or stop its work:
    // they are read at that moment and followed by subscription, so a tab switch renders nothing here.
    const readSurfaceFocused = React.useCallback(() => {
        const current = presence.get();
        return current.visible && current.focused;
    }, [presence]);
    const readSurfacePresented = React.useCallback(() => presence.get().presented, [presence]);
    const surfaceFocusSignal = React.useMemo(() => ({ get: readSurfaceFocused, subscribe: presence.subscribe }),
        [presence, readSurfaceFocused]);
    const surfacePresentationSignal = React.useMemo(() => ({ get: readSurfacePresented, subscribe: presence.subscribe }),
        [presence, readSurfacePresented]);
    const isBoardPresentationUndoCurrent = React.useCallback(() => composerPresentationMountedRef.current
        && readSurfaceFocused()
        && composerPresentationAccountLifetime !== null
        && composerPresentationAccountLifetime.isCurrent(), [composerPresentationAccountLifetime, readSurfaceFocused]);
    const isActiveComposerPresentationCurrent = React.useCallback(() => (
        composerPresentationMountedRef.current
        && composerRefV1Key(activeComposerRefRef.current)
            === composerRefV1Key(activeComposerRef)
        && composerPresentationAccountLifetime !== null
        && composerPresentationAccountLifetime.isCurrent()
    ), [activeComposerRef, composerPresentationAccountLifetime]);
    const ownedComposerInputEffects = useComposerPresentationInputEffects({
        ref: activeComposerRef,
    });
    const reconnectingInputReason = t('connectionStatus.summary.reconnecting');
    const embeddedPresentationRef = React.useRef(embedded);
    embeddedPresentationRef.current = embedded;
    const readComposerInputLock = React.useCallback(() => narrowEmbeddedComposerInputLock(
        ownedComposerInputEffects.readComposerInputLock(), embeddedPresentationRef.current, reconnectingInputReason,
    ), [ownedComposerInputEffects.readComposerInputLock, reconnectingInputReason]);
    const composerInputEffects = {
        ...ownedComposerInputEffects,
        composerInputLock: narrowEmbeddedComposerInputLock(ownedComposerInputEffects.composerInputLock, embedded, reconnectingInputReason),
        readComposerInputLock,
    };
    React.useEffect(() => {
        notifyComposerPresentationTargetChanged(activeComposerRef);
    }, [activeComposerRef, embedded?.composerInputLocked]);
    // The phone cockpit freezes retained Chat without unmounting its Composer.
    // Mount custody follows passive lifetime, not Suspense's layout disconnection.
    React.useEffect(() => {
        composerPresentationMountedRef.current = true;
        return () => {
            composerPresentationMountedRef.current = false;
        };
    }, []);
    React.useEffect(() => {
        const retirement = composerPresentationAccountLifetime?.onRetire(() => {
            composerInputEffects.retire();
        });
        return () => retirement?.dispose();
    }, [composerInputEffects.retire, composerPresentationAccountLifetime]);
    const openExecutionRunDraft = useOpenExecutionRunLauncherDraft();
    const onComposerFocusChange = React.useCallback((focused: boolean) => {
        if (!composerPresentationMountedRef.current) return;
        if (composerInputFocusedRef.current === focused) return;
        composerInputFocusedRef.current = focused;
        notifyComposerPresentationTargetChanged(activeComposerRef);
    }, [activeComposerRef]);
    const onComposerActionBarLayoutChange = React.useCallback((layout: ComposerSnapshotV1['layout']) => {
        if (!composerPresentationMountedRef.current) return;
        if (composerActionBarLayoutRef.current === layout) return;
        composerActionBarLayoutRef.current = layout;
        notifyComposerPresentationTargetChanged(activeComposerRef);
    }, [activeComposerRef]);
    const { theme } = useUnistyles();
    const ownerMetadata = readSessionOwnerMetadataView(session);
    const cloudSession = sessionUsesCloudRuntime(ownerMetadata);
    const homeCloudSession = cloudSession && session.runtimePlacement?.kind === 'home';
    const homePicturesAvailable = homePictureMaxFileBytes !== undefined;
    const attachmentsUploadsEnabled = machineAttachmentsUploadsEnabled || homePicturesAvailable;
    const attachmentsUploadsAvailable = machineAttachmentsUploadsAvailable || homePicturesAvailable;
    const retainedComposerOptions = session.composerOptionsInput === undefined ? ownerMetadata : session.composerOptionsInput;
    const externalSessionOperationPresentation = React.useMemo(
        () => readExternalSessionOperationPresentationFromMetadata(
            session.metadata,
        ),
        [session.metadata],
    );
    const externalSessionOperationShell = React.useMemo(
        () => presentExternalSessionOperationShell(
            externalSessionOperationPresentation,
        ),
        [externalSessionOperationPresentation],
    );
    const externalTranscriptAuthorityState = React.useMemo(() => {
        const link = readExternalSessionLink(ownerMetadata);
        return resolveExternalSessionTranscriptAuthorityState({
            linked: link !== null,
            agentReachable: link === null
                ? false
                : machineReachability === 'unknown'
                    ? null
                    : machineReachability === 'reachable',
            liveSourceKey: link
                ? createExternalSessionTranscriptLiveSourceKeyFromLink(link)
                : null,
            currentStorageState: readExternalSessionTranscriptStorageState(session.currentStorageState, link !== null),
            acceptedThroughServerSeq: session.acceptedThroughServerSeq ?? null,
            publishedThroughServerSeq: session.publishedThroughServerSeq ?? null,
            materializedThroughSourceAt: session.materializedThroughSourceAt ?? null,
            transcriptShareable: session.transcriptShareable ?? null,
            operationPresentation: externalSessionOperationPresentation,
            operationProgress:
                readExternalSessionOperationState(ownerMetadata ?? {}).value?.progress
                ?? null,
        });
    }, [externalSessionOperationPresentation, machineReachability, ownerMetadata, session]);
    const externalTranscriptAuthority = externalTranscriptAuthorityState.authority;
    const externalTranscriptPresentationNowMs = useSessionListRuntimeNowMs(
        externalTranscriptAuthority.kind === 'server_snapshot',
    );
    const router = useDestinationRouter();
    const draftsAdmitted = React.useContext(SessionDraftAdmissionContext);
    const composerTextStore = useComposerTextStore(() => {
        if (!sessionAccountScope) return '';
        const draft = getSessionDraftSnapshot(sessionAccountScope, { kind: 'session', sessionId })?.document;
        const text = draft && 'composer' in draft ? draft.composer.text.value : undefined;
        return typeof text === 'string' ? text : '';
    });
    const rawUiFontScale = useLocalSetting('uiFontScale');
    const uiFontScale = typeof rawUiFontScale === 'number' ? rawUiFontScale : undefined;
    const inputComposerPersistence = useSessionAgentInputComposerPersistence({
        sessionId,
        accountLifetime: sessionAccountLifetime,
        textStore: composerTextStore,
        fontScale: uiFontScale,
    });
    const isInputExpanded = inputComposerPersistence.expanded;
    const setInputExpanded = inputComposerPersistence.setExpanded;
    const inputExpansionState = React.useMemo(
        () => ({ expanded: isInputExpanded, setExpanded: setInputExpanded }),
        [isInputExpanded, setInputExpanded],
    );
    const [isComposerSending, setIsComposerSending] = React.useState(false);
    const [permissionRedirectFailure, setPermissionRedirectFailure] = React.useState<Readonly<{
        sessionId: string;
        scopeKey: string;
        declined: readonly PermissionRedirectTarget[];
        retry: readonly PermissionRedirectTarget[];
        withholdRecovery: boolean;
        result: Extract<ActionExecuteResult, { ok: false }>;
    }> | null>(null);
    const [modelAskFailure, setModelAskFailure] = React.useState<Readonly<{
        sessionId: string; scopeKey: string; intentSignature: string; message: string;
    }> | null>(null);
    React.useEffect(() => {
        if (!modelAskFailure) return;
        return composerTextStore.subscribe(() => setModelAskFailure(null));
    }, [composerTextStore, modelAskFailure]);
    const sessionComposerAdmissionReservationsRef = React.useRef(new Set<string>());
    const lastHeldAgentSend = React.useRef<Readonly<{
        scopeKey: string;
        sessionId: string;
        settled: Promise<void>;
    }> | null>(null);
    const runWithSessionComposerAdmissionReservation = React.useCallback(<T,>(
        submit: (release: () => void) => Promise<T>,
    ): Promise<T | undefined> => {
        const reservations = sessionComposerAdmissionReservationsRef.current;
        if (reservations.has(sessionId)) return Promise.resolve(undefined);

        reservations.add(sessionId);
        let held = true;
        let inSameTick = true;
        let releaseRequestedInSameTick = false;
        const releaseNow = () => {
            if (!held) return;
            held = false;
            reservations.delete(sessionId);
        };
        const release = () => {
            if (!held) return;
            // Keep the reservation held for the entire synchronous tick even when the
            // fast plain-send path hands off the draft before its first await, so a
            // same-tick double Enter or double tap can never admit a second send.
            if (inSameTick) {
                releaseRequestedInSameTick = true;
                return;
            }
            releaseNow();
        };
        try {
            const promise = submit(release);
            inSameTick = false;
            if (releaseRequestedInSameTick) {
                queueMicrotask(releaseNow);
            }
            return promise.finally(releaseNow);
        } catch (error) {
            inSameTick = false;
            releaseNow();
            throw error;
        }
    }, [sessionId]);
    const transcriptSource = useSessionTranscriptSource();
    const transcriptInteraction = transcriptSource.useInteraction();
    const pendingRequestLists = transcriptSource.usePendingRequests();
    const homeRequestCount = transcriptSource.useRemainingNativeRequestCount?.('all');
    const pendingPermissionRequests = pendingRequestLists.permissionRequests;
    const pendingQuestionRequests = React.useMemo(() => listComposerTrayQuestions(pendingRequestLists.userActionRequests, transcriptInteraction),
        [pendingRequestLists.userActionRequests, transcriptInteraction]);
    // What the composer's own text can still answer or decline: not what the Home already keeps an answer for.
    const unansweredPermissionRequests = useUnansweredRequests(transcriptSource, pendingPermissionRequests);
    const unansweredUserActionRequests = useUnansweredRequests(transcriptSource, pendingRequestLists.userActionRequests);
    // The composer's text answers nothing either while the cards hold their answers.
    const answersHeld = transcriptSource.useAnswersHeld?.(unansweredPermissionRequests.length + unansweredUserActionRequests.length > 0) === true;
    const unansweredQuestionRequests = React.useMemo(() => listComposerTrayQuestions(unansweredUserActionRequests, transcriptInteraction),
        [transcriptInteraction, unansweredUserActionRequests]);
    const unansweredTrayRequests = React.useMemo(() => [...unansweredPermissionRequests, ...unansweredQuestionRequests],
        [unansweredPermissionRequests, unansweredQuestionRequests]);
    const intentionalRestartSourceEvents = useSessionIntentionalRestartSourceEvents();
    // One derivation of this Session's Home, used for routing and for every
    // capability/feature scope below. `routeServerId` is already the outer view's
    // resolved `currentSessionRouteServerId` (explicit route > local cache >
    // active Home); the fallbacks here only cover a caller that renders this
    // component without one. A second, shorter derivation beside this one could
    // only disagree about which Home a Session belongs to.
    const sessionRouteServerId = (routeServerId ?? '').trim()
        || resolveServerIdForSessionIdFromLocalCache(sessionId)
        || getActiveServerSnapshot().serverId;
    const reachableMachineTarget = useSessionReachableMachineTarget(sessionId, sessionRouteServerId);
    const controlMachineTarget = useSessionMachineControlTarget(sessionId, sessionRouteServerId);
    const machineId = reachableMachineTarget?.machineId ?? ownerMetadata?.machineId;
    const sessionAgentId = readSessionPresentationAgentId(session);
    // Session metadata is read once per Session record, not on every composer render.
    const liveAuthoringContext = React.useMemo(() => buildLiveSessionAuthoringContext({
        session,
    }), [session]);
    const liveComposerState = React.useMemo(() => resolveSessionComposerStateFromAuthoringContext(liveAuthoringContext, {
        fallbackAgentId: sessionAgentId,
    }), [liveAuthoringContext, sessionAgentId]);
    const agentId = liveComposerState.agentId ?? sessionAgentId;
    // A dynamic Agent's lifecycle identity is persisted with its runtime, not
    // inferred from the presentation/catalog projection used for labels.
    const metadataLifecycleAgentId = React.useMemo(() => resolveAgentIdFromSessionMetadata(ownerMetadata), [ownerMetadata]);
    const lifecycleAgentId = metadataLifecycleAgentId
        ?? (agentId && isBundledAgentId(agentId) ? agentId : null);
    const agentCore = agentId ? getAgentCore(agentId) : null;
    const sessionMachineRecord = useServerScopedMachine(sessionRouteServerId, typeof machineId === 'string' ? machineId : '');
    const ownsSession = isSessionAccessOwner(session.access, session.accessLevel);
    const sessionRuntimeStatusSource = useSessionRuntimeStatusSource(session, sessionAccountScope);
    const turnInputId = useSessionSelector(sessionId, sessionRouteServerId, current => current?.latestTurnAuthorityInput?.localId);
    const { composerOptionsInput, presentationMetadata, readOnlyConfigOptions, refreshOnControlOpen } = useRunningAgentControlCatalog({
        scope: ownsSession && !embedded && !isEmbedWindowContext() && isMachineStartedByWaitingInput(sessionMachineRecord)
            ? sessionAccountScope : null,
        sessionId,
        active: sessionRuntimeStatusSource.active === true,
        turnStatus: sessionRuntimeStatusSource.latestTurnStatus,
        turnStatusObservedAt: sessionRuntimeStatusSource.latestTurnStatusObservedAt,
        turnInputId,
        ownerMetadata,
        composerOptionsInput: retainedComposerOptions,
    });
    const sessionModeOptionIds = agentId
        ? resolveSessionViewModeOptionIds(
            agentId,
            readSessionModesState(presentationMetadata),
            agentCore?.sessionModes,
        )
        : [];
    const sessionModePickerControl = agentId
        ? computeSessionModePickerControl({ agentId, metadata: presentationMetadata })
        : null;
    const enabledAgentIds = useEnabledAgentIds();
    const sessionActionDefaultBackend = React.useMemo(() => resolveSessionActionDefaultBackend({
        session: {
            metadata: session.metadata,
            metadataLayoutVersion: session.metadataLayoutVersion,
            ownerMetadataView: session.ownerMetadataView,
        },
        enabledAgentIds,
        fallbackAgentId: liveComposerState.agentId && isBundledAgentId(liveComposerState.agentId)
            ? liveComposerState.agentId
            : null,
    }), [session.metadata, session.metadataLayoutVersion, session.ownerMetadataView, enabledAgentIds, liveComposerState.agentId]);
    const agentInputAgentType = agentId ?? sessionActionDefaultBackend?.displayAgentType ?? null;
    const agentInputCore = agentInputAgentType ? getAgentCore(agentInputAgentType) : null;
    const isHiddenSystemSessionSession = isHiddenSystemSession({ metadata: ownerMetadata });
    const isLocallyAttached = !isHiddenSystemSessionSession && isSessionLocallyAttached(session);
    const modelMode = liveComposerState.modelMode;
    const sessionStatus = useSessionStatus(sessionRuntimeStatusSource, {
        subscribeToSession: false,
        subscribeToTranscript: false,
    });
    // A compaction between turns has no turn to show as work, but Stop ends it all the same.
    const contextCompactionRunning = useStorage(
        React.useCallback((state: StorageState) => {
            const messages = state.sessionMessages[sessionId];
            return messages !== undefined && isContextCompactionRunning(messages.messageIdsOldestFirst, messages.messagesById);
        }, [sessionId]),
        React.useMemo<StorageSubscriptionScope>(() => ({ sessionMessages: [sessionId] }), [sessionId]),
    );
    const sessionComposerAddress = React.useMemo(() => ({
        serverId: sessionRouteServerId,
        sessionId,
    }), [sessionId, sessionRouteServerId]);
    const onComposerFocusRequestChange = React.useCallback((request: (() => void) | null) => {
        composerFocusRequestRef.current = request;
        if (request) flushPendingRegisteredSessionComposerFocus(sessionComposerAddress);
    }, [sessionComposerAddress]);
    const onPromptPickerOpenRequestChange = React.useCallback((request: PromptPickerOpenRequest | null) => {
        promptPickerOpenRequestRef.current = request;
    }, []);
    const providersFeatureEnabled = useFeatureEnabled('providers', { scopeKind: 'spawn', serverId: sessionRouteServerId });
    const teamCredentialResourcesEnabled = useFeatureEnabled('teams.credentialResources', {
        scopeKind: 'spawn',
        serverId: sessionRouteServerId,
    });
    const providerAgentTargetKey = resolveSessionActionDefaultTargetKey(sessionActionDefaultBackend);
    // Shared Session presentation can name a bundled Agent while its private execution
    // target is withheld (for example a frame). Its catalog still owns model display;
    // this key is picker-only and never supplies execution/discovery authority.
    const modelPickerAgentTargetKey = providerAgentTargetKey
        ?? (agentId && isBundledAgentId(agentId)
            ? readBackendTargetKeyV2({ kind: 'backend', backendId: agentId })
            : null);
    const [providerModelPickerDemanded, setProviderModelPickerDemanded] = React.useState(false);
    const boundConnectedServices = React.useMemo(() => agentId
        ? readSessionConnectedServiceBindings({ metadata: ownerMetadata, agentId })
        : null, [agentId, ownerMetadata]);
    const providerLaunchBinding = React.useMemo(
        () => readSessionProviderBindingMetadataV1(ownerMetadata),
        [ownerMetadata],
    );
    const providerModelSelectionIntent = composerOptionsInput?.modelSelectionIntentV1 ?? null;
    const currentModelSelection = React.useMemo(() => readSessionModelSelectionForComposer(ownerMetadata, session.composerOptionsInput),
        [ownerMetadata, session.composerOptionsInput]);
    const providerModelSelection = React.useMemo(() => currentModelSelection
        ? projectSessionModelSelectionV2ToV1(currentModelSelection)
        : providerModelSelectionIntent?.selection
        ? { v: 1 as const, updatedAt: providerModelSelectionIntent.updatedAt, ref: providerModelSelectionIntent.selection }
        : null, [currentModelSelection, providerModelSelectionIntent]);
    const sessionAgentPluginId = React.useMemo(
        () => resolveAgentProjectionPluginId(agentInputAgentType),
        [agentInputAgentType],
    );
    const needsProviderDeclarations = providerModelPickerDemanded
        || providerLaunchBinding !== null
        || Boolean(providerModelSelection?.ref.providerConnectionId)
        || Boolean(providerModelSelectionIntent?.selection?.providerConnectionId)
        || Boolean(currentModelSelection && 'source' in currentModelSelection.ref && currentModelSelection.ref.source !== 'native')
        || Boolean(boundConnectedServices && Object.keys(boundConnectedServices).length > 0);
    const storedSessionDraft = sessionAccountScope
        ? getSessionDraftSnapshot(sessionAccountScope, { kind: 'session', sessionId })?.document
        : null;
    const hasArmedAgentContinuation = storedSessionDraft?.target.kind === 'session'
        && storedSessionDraft.target.routing.agentContinuation.value !== null
        && storedSessionDraft.target.routing.agentContinuation.value !== undefined;
    const composerProjectionSections = sessionComposerProjectionSections(sessionAgentPluginId, {
        includeProviders: needsProviderDeclarations,
        includeAllAgents: providerModelPickerDemanded || hasArmedAgentContinuation,
    });
    const daemonMergedProjection = useDaemonMergedProjectionInputs({
        // Visible Composer chips/regions need the Session's owning Agent slice,
        // Session Actions, and Composer controls; all 25 Agents and Providers load
        // only when a provider binding is active or the model/agent picker opens.
        sections: composerProjectionSections,
        machineId,
        serverId: sessionRouteServerId,
        enabled: Boolean(machineId),
    });
    const declarationProjection = daemonMergedProjection.phase === 'ready'
        ? daemonMergedProjection.inputs?.pluginProjectionV2 ?? null : null;
    // Team discovery uses already-held Machine declarations while the composer
    // is idle; full Machine provider declarations load when needed or picked.
    const teamCredentialCatalog = useHomeTeamCredentialModelCatalog({
        serverId: sessionRouteServerId,
        machineId,
        agentTargetKey: providerAgentTargetKey,
        enabled: teamCredentialResourcesEnabled,
        loadMachineDeclarations: needsProviderDeclarations,
    });
    const declarationContext = React.useMemo(
        () => teamCredentialResourcesEnabled && providerAgentTargetKey && !embedded
            ? teamCredentialCatalog.declarationContext
            : providerDeclarationContext(machineId, declarationProjection),
        [declarationProjection, embedded, machineId, providerAgentTargetKey, teamCredentialCatalog.declarationContext, teamCredentialResourcesEnabled],
    );
    const teamCredentialSelectionCatalogRef = React.useRef(teamCredentialCatalog);
    teamCredentialSelectionCatalogRef.current = teamCredentialCatalog;
    const teamCredentialConnectedServiceResources = React.useMemo(() => (
        teamCredentialCatalog.resources.filter((resource) => resource.connectedServiceSelections.length > 0)
    ), [teamCredentialCatalog.resources]);
    const providerBindingStatus = useProviderBindingStatus({
        enabled: providersFeatureEnabled,
        // A visible pane that is not focused keeps the status it last showed (P03 ORCH 2026-11-16).
        active: surfaceFocusSignal,
        machineId: typeof machineId === 'string' ? machineId : null,
        serverId: sessionRouteServerId,
        selection: providerModelSelection,
        selectionIntentPresent: currentModelSelection !== undefined || providerModelSelectionIntent !== null,
        launchBinding: providerLaunchBinding,
        declarationContext,
        completedTurnObservedAt: sessionRuntimeStatusSource.latestTurnStatus === 'completed' ? sessionRuntimeStatusSource.latestTurnStatusObservedAt : null,
        bindingRefusalObservedAt: session.lastRuntimeIssue?.code === 'provider_binding_changed' ? session.lastRuntimeIssue.occurredAt : null,
        // A created computer is connected before it has finished starting; the binding is read again once it is ready.
        machineReachable: machineReachability === 'unknown' ? null : machineReachability === 'reachable' && !machinePower,
    });
    const favoriteSettingsScope = useAccountSettingsScope(providerModelPickerDemanded);
    const pickerFavorites = useScopedAccountSetting(
        providerModelPickerDemanded && providersFeatureEnabled && !embedded
            && areServerAccountScopesEqual(favoriteSettingsScope, sessionAccountScope) ? favoriteSettingsScope : null,
        'currentFavoriteModelSelectionsV1',
    );
    const connectedFavoriteModels = React.useMemo(() => getConnectedAccountFavoriteModels(pickerFavorites, providerAgentTargetKey),
        [pickerFavorites, providerAgentTargetKey]);
    const providerModelProjection = useProviderModelProjection({
        enabled: providersFeatureEnabled && providerAgentTargetKey !== null,
        // Demand is the open picker; a hidden surface's picker closes, so focus adds nothing here.
        open: providerModelPickerDemanded,
        machineId: typeof machineId === 'string' ? machineId : null,
        serverId: sessionRouteServerId,
        agentTargetKey: providerAgentTargetKey,
        ...(boundConnectedServices && !embedded?.allowedModels ? {
            connectedServices: boundConnectedServices,
            includeSavedConnections: true as const,
        } : {}),
        ...(providerModelSelection ? { currentSelection: providerModelSelection.ref } : {}),
        favoriteConnectedAccountModels: connectedFavoriteModels,
    });
    const selectedProviderProjectionGroup = providersFeatureEnabled && providerModelSelection?.ref.providerConnectionId
        ? providerModelProjection.data?.groups.find(
            (group) => group.connectionId === providerModelSelection.ref.providerConnectionId,
        ) ?? null
        : null;
    const providerBindingPresentation = React.useMemo(() => providerLaunchBinding
        ? presentSessionProviderBinding({
            binding: providerLaunchBinding,
            status: providerBindingStatus.status,
            error: providerBindingStatus.error,
            ...(selectedProviderProjectionGroup ? {
                proposedDisplay: {
                    providerName: selectedProviderProjectionGroup.providerName,
                    connectionName: selectedProviderProjectionGroup.connectionName,
                },
            } : {}),
        })
        : null, [providerBindingStatus.error, providerBindingStatus.status, providerLaunchBinding, selectedProviderProjectionGroup]);
    const providerBindingLaunchLabel = React.useMemo(() => {
        const snapshot = providerLaunchBinding?.displaySnapshot;
        if (!snapshot) return null;
        return snapshot.connectionRole === 'default' && snapshot.connectionDisplayNameMode === 'automatic'
            ? t('session.providerBinding.launchDefaultLabel', { provider: snapshot.providerName })
            : t('session.providerBinding.launchNamedLabel', {
                provider: snapshot.providerName,
                connection: snapshot.connectionName,
            });
    }, [providerLaunchBinding]);
    const [sessionModelPickerRequestKey, setSessionModelPickerRequestKey] = React.useState<string | null>(null);
    const openSessionModelPicker = React.useCallback(() => {
        setSessionModelPickerRequestKey((current) => String((Number.parseInt(current ?? '0', 10) || 0) + 1));
    }, []);
    // Another surface asking this composer to open one of its action chips (the Work tab opening the
    // Goal control through the presentation-target registry). The keys are this render's chips.
    const [composerActionChipOpenRequest, setComposerActionChipOpenRequest] = React.useState<Readonly<{ chipKey: string; key: string; anchorRef?: React.RefObject<View | null> }> | null>(null);
    const composerActionChipKeysRef = React.useRef<ReadonlySet<string>>(new Set());
    /**
     * The one place a selection the Home accepted but the running runner has not
     * adopted is remembered, for personal Provider selections and Team
     * credential selections alike. Both reach the same explicit restart
     * affordance: a committed selection is never silently applied by restarting
     * somebody's running session behind their back, and a runner that cannot be
     * restarted right now is still reported as "restart to use it" rather than
     * as a failed selection.
     */
    const [modelTransitionActionRequired, setModelTransitionActionRequired] = React.useState<Readonly<{
        status: 'armed' | 'restart_required' | 'reconciliation_required';
        /** The computer has not answered this choice, so the next message has to carry it. */
        unanswered?: true;
        requestedSelection: NonNullable<SessionModelPickerOptionValue>;
        connectedAccountBinding?: QualifiedConnectedAccountPurposeBindingV1;
        intentBaselineUpdatedAt: number;
        exactRestart?: Readonly<{
            scopeKey: string;
            sessionId: string;
            model: NonNullable<SessionRunnerRuntimeRefreshActionInputV1['connectedAccountModel']>;
        }>;
        failureCause?: Extract<SessionModelTransitionResultV1, { status: 'reconciliation_required' }>['failureCause'];
        activeSelection?: ProviderBoundModelRef | null;
    }> | null>(null);
    // The newest press, and whether a message already left with it. Only its own answer settles it.
    const modelChoiceRef = React.useRef<ModelChoice | null>(null);
    const replaceModelChoice = React.useCallback((next: ModelChoice | null) => {
        modelChoiceRef.current?.settle(false);
        modelChoiceRef.current = next;
    }, []);
    // A message that waits for that answer: no message can carry the choice, and the old model must not answer it.
    const [modelChoiceHoldsSend, setModelChoiceHoldsSend] = React.useState(false);
    const [modelTransitionFailure, setModelTransitionFailure] = React.useState<Readonly<{
        sessionId: string;
        scopeKey: string;
        status: 'owner_unavailable';
        details: unknown;
    }> | null>(null);
    const presentUnavailableModelTransition = React.useCallback((result: Readonly<{
        errorCode?: unknown;
        details?: unknown;
    }>): boolean => {
        if (result.errorCode !== 'owner_unavailable') return false;
        if (sessionAccountLifetime?.isCurrent() && composerPresentationMountedRef.current) {
            // Keep the typed refusal and its diagnostic reason. Presentation never
            // turns an unavailable runtime owner into a metadata write or a send.
            setModelTransitionFailure({ sessionId, scopeKey: sessionAccountScopeKey,
                status: result.errorCode, details: result.details });
        }
        return true;
    }, [sessionAccountLifetime, sessionAccountScopeKey, sessionId]);
    const activeModelTransitionFailure = modelTransitionFailure?.sessionId === sessionId
        && modelTransitionFailure.scopeKey === sessionAccountScopeKey
        ? modelTransitionFailure : null;
    // The refusal with the owner's own cause. The open picker and the status line both say it.
    const modelTransitionFailureText = React.useMemo(() => activeModelTransitionFailure
        ? formatSessionFailureLine([
            t('session.providerBinding.modelChangeUnavailableTitle'),
            resolveActionExecutionFailureMessage({
                ok: false,
                errorCode: activeModelTransitionFailure.status,
                error: activeModelTransitionFailure.status,
                details: activeModelTransitionFailure.details,
            }, t('session.providerBinding.modelChangeUnavailableBody')),
        ]) : null, [activeModelTransitionFailure]);
    React.useEffect(() => {
        setModelTransitionFailure(null);
    }, [sessionAccountScopeKey, sessionId]);
    const currentSessionRunnerRuntimeStatus = React.useMemo(() => {
        const targetMachineId = typeof sessionRunnerRuntimeStatusMachineId === 'string'
            ? sessionRunnerRuntimeStatusMachineId.trim()
            : '';
        return sessionRunnerRuntimeStatus
            && sessionRunnerRuntimeStatus.serverId === sessionRouteServerId
            && sessionRunnerRuntimeStatus.sessionId === sessionId
            && sessionRunnerRuntimeStatus.machineId === targetMachineId
            ? sessionRunnerRuntimeStatus
            : null;
    }, [
        sessionId,
        sessionRouteServerId,
        sessionRunnerRuntimeStatus,
        sessionRunnerRuntimeStatusMachineId,
    ]);
    const currentRunnerProcessIdentity = currentSessionRunnerRuntimeStatus?.runnerProcessIdentity ?? null;
    const modelSelectionDisposition = React.useMemo(() => (
        agentId && providerAgentTargetKey
            ? resolveSessionModelSelectionDisposition({
                agentId,
                agentTargetKey: providerAgentTargetKey,
                metadata: ownerMetadata,
                sessionActive: session.active === true,
                currentRunnerProcessIdentity,
            })
            : null
    ), [
        agentId,
        currentRunnerProcessIdentity,
        ownerMetadata,
        providerAgentTargetKey,
        session.active,
    ]);
    const selectedTeamCredentialModel = modelSelectionDisposition?.selectedTeamCredentialModel ?? null;
    // The requester-scoped status can name the launch binding before the runner reports its applied model.
    const confirmedProviderRoute = providerBindingStatus.status?.status === 'current' ? providerModelSelection?.ref : null;
    const appliedConnectedAccountBindings = React.useMemo(() => providerLaunchBinding?.managedPurposeBindings?.bindings
        ?? readSessionConnectedAccountRouteBindings({
            selection: modelSelectionDisposition?.activeRouteSelection ?? modelSelectionDisposition?.lastAppliedRouteSelection
                ?? confirmedProviderRoute ?? modelSelectionDisposition?.contextRouteSelection,
            metadata: ownerMetadata, agentId, projection: declarationProjection,
        }), [agentId, confirmedProviderRoute, declarationProjection, modelSelectionDisposition, ownerMetadata, providerLaunchBinding]);
    const durableModelSelectionIntentUpdatedAt = Math.max(
        modelSelectionDisposition?.proposedIntent?.updatedAt ?? 0,
        modelSelectionDisposition?.proposedSelectionV2?.updatedAt ?? 0,
    );
    const persistedModelTransitionActionRequired = React.useMemo(() => {
        const durableRef = modelSelectionDisposition?.proposedSelectionV2?.ref;
        const requestedSelection = selectedTeamCredentialModel
            ?? (durableRef?.source === 'connected_account' ? durableRef : null)
            ?? providerModelSelectionIntent?.selection
            ?? null;
        if (session.active !== true || !requestedSelection) return null;
        if (
            !isTeamCredentialProviderModelPickerValue(requestedSelection)
            && isSessionModelRefSourceBound(requestedSelection)
            && !providersFeatureEnabled
        ) {
            return null;
        }
        if (!modelSelectionDisposition?.selectionTransitionPending) return null;
        return {
            status: 'restart_required' as const,
            requestedSelection,
        };
    }, [
        modelSelectionDisposition,
        providerModelSelectionIntent?.selection,
        providersFeatureEnabled,
        selectedTeamCredentialModel,
        session.active,
    ]);
    // A Team credential selection carries no Provider connection of its own, so
    // the Providers feature never decides whether its pending restart is shown.
    const pendingTransitionSelection = modelTransitionActionRequired?.requestedSelection ?? null;
    const pendingTransitionNeedsProvidersFeature = pendingTransitionSelection === null
        || isTeamCredentialProviderModelPickerValue(pendingTransitionSelection)
        ? false
        : isSessionModelRefSourceBound(pendingTransitionSelection);
    const localExactRestart = modelTransitionActionRequired?.exactRestart;
    const visibleLocalModelTransitionActionRequired =
        (localExactRestart && (localExactRestart.scopeKey !== sessionAccountScopeKey || localExactRestart.sessionId !== sessionId))
            || (pendingTransitionNeedsProvidersFeature && !providersFeatureEnabled)
            ? null
            : modelTransitionActionRequired;
    const effectiveModelTransitionActionRequired =
        visibleLocalModelTransitionActionRequired
        ?? persistedModelTransitionActionRequired;
    const exactRestart = visibleLocalModelTransitionActionRequired?.exactRestart;
    const exactConnectedAccountRestart = exactRestart?.model;
    const exactRestartChoice = exactRestart ? modelChoiceRef.current : null;
    const modelPublicationRequiresRestart = visibleLocalModelTransitionActionRequired?.status === 'reconciliation_required'
        && visibleLocalModelTransitionActionRequired.failureCause?.retryable === false;
    const observedSelectionAfterPublicationRefusal = modelPublicationRequiresRestart && session.active === true
        ? visibleLocalModelTransitionActionRequired.activeSelection
        : null;
    React.useEffect(() => {
        replaceModelChoice(null);
        setModelTransitionActionRequired(null);
    }, [replaceModelChoice, sessionAccountScopeKey, sessionId]);
    React.useEffect(() => {
        if (!modelTransitionActionRequired || modelTransitionActionRequired.exactRestart) return;
        if (
            durableModelSelectionIntentUpdatedAt
                <= modelTransitionActionRequired.intentBaselineUpdatedAt
        ) {
            return;
        }
        // A durable intent echo cannot settle the active-model publication refusal.
        if (modelPublicationRequiresRestart && modelSelectionDisposition?.selectionTransitionPending) return;
        // Connected Account intents retain only the purpose. While that intent
        // remains, keep its exact target until the runtime publishes the binding.
        if (modelTransitionActionRequired.connectedAccountBinding
            && sessionModelSelectionKey(sessionModelPickerValueFromRef(
                modelSelectionDisposition?.proposedSelectionV2?.ref ?? modelSelectionDisposition?.proposedSelection))
                === sessionModelSelectionKey(modelTransitionActionRequired.requestedSelection) && (
            sessionModelSelectionKey(sessionModelPickerValueFromRef(modelSelectionDisposition?.activeRouteSelection))
                !== sessionModelSelectionKey(modelTransitionActionRequired.requestedSelection)
            || !appliedConnectedAccountBindings.some(binding =>
                sameStrictJsonValue(binding, modelTransitionActionRequired.connectedAccountBinding))
        )) return;
        // Once the durable echo arrives, the disposition owns whether the
        // requested personal or Team route still needs a transition.
        setModelTransitionActionRequired(null);
    }, [durableModelSelectionIntentUpdatedAt, modelPublicationRequiresRestart, modelSelectionDisposition?.selectionTransitionPending,
        modelSelectionDisposition?.activeRouteSelection, modelSelectionDisposition?.proposedSelectionV2,
        modelSelectionDisposition?.proposedSelection, modelTransitionActionRequired, appliedConnectedAccountBindings]);
    // Full Agent Settings belong to deferred details; the retained Session reads its visible policy inputs.
    const settings = useSettingsValues([
        'backendEnabledByTargetKey',
        'favoriteBackendTargetKeysV1',
        'usageLimitRecoverySettingsV1',
        USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID,
        'sessionPermissionModeApplyTiming',
        'connectedServicesDefaultProfileByServiceId',
        'connectedServicesProviderStateSharingSettingsV1',
    ]);
    const currentLifecycleAgentCapabilities = React.useMemo(() => (
        daemonMergedProjection.phase === 'ready'
            ? readCurrentProjectedAgentCapabilities({
                projection: daemonMergedProjection.inputs?.pluginProjectionV2,
                agentId: lifecycleAgentId,
            })
            : null
    ), [
        daemonMergedProjection.inputs?.pluginProjectionV2,
        daemonMergedProjection.phase,
        lifecycleAgentId,
    ]);
    const pendingComposerDocumentOwnerRef = React.useRef<MutableComposerDocumentOwner | null>(null);
    const pendingComposerDocumentOwner = pendingMessageEdit ? pendingComposerDocumentOwnerRef.current : null;
    const pendingComposerTextSource = React.useMemo<ComposerTextSource | null>(() => pendingComposerDocumentOwner ? {
        getPrompt: () => pendingComposerDocumentOwner.read().document.text,
        subscribe: pendingComposerDocumentOwner.observe,
    } : null, [pendingComposerDocumentOwner]);
    const sessionComposerRef = React.useMemo<Extract<ComposerRefV1, { kind: 'session' }>>(
        () => ({ kind: 'session', sessionId }),
        [sessionId],
    );
    const existingSessionComposerOwner = React.useMemo(() => sessionAccountScope && sessionAccountLifetime
        ? createExistingSessionComposerDocumentOwner({
            scope: sessionAccountScope,
            scopeLifetime: sessionAccountLifetime,
            ref: sessionComposerRef,
            isCurrent: sessionAccountLifetime.isCurrent,
        })
        : createEphemeralComposerDocumentOwner({
            ref: sessionComposerRef,
            capabilities: { text: true, references: true, attachments: true, submit: true },
            initialDocument: {
                text: composerTextStore.getPrompt(),
                structuredInputMentions: [],
                composerAttachments: [],
            },
        }), [composerTextStore, sessionAccountLifetime, sessionAccountScope, sessionComposerRef]);
    const readActiveComposerPresentationRevision = React.useCallback(() => {
        const ref = activeComposerRefRef.current;
        const pendingEdit = pendingMessageEditRef.current;
        if (
            ref.kind === 'pendingMessage'
            && ref.sessionId === sessionId
            && pendingEdit?.localId === ref.localId
        ) {
            return pendingComposerDocumentOwnerRef.current?.read().revision
                ?? pendingEdit.document.revision;
        }
        return existingSessionComposerOwner.read().revision;
    }, [existingSessionComposerOwner, sessionId]);
    const actionExecutorOptions = React.useMemo<NonNullable<Parameters<typeof createDefaultActionExecutor>[0]>>(() => ({
        currentAgentCapabilities: currentLifecycleAgentCapabilities,
        readSelectedTeamModelOptions: (targetSessionId, scope, selection) => {
            const catalog = teamCredentialSelectionCatalogRef.current;
            if (targetSessionId !== sessionId || !catalog.scope || !areServerAccountScopesEqual(catalog.scope, scope)
                || catalog.resourceStatusByKey.get(`${selection.teamId}:${selection.resourceId}`)?.kind !== 'current') return undefined;
            for (const resource of catalog.resources) {
                const model = findCurrentTeamCredentialProviderModel(resource, selection);
                if (model?.availability === 'available') return model.descriptor.modelOptions ?? null;
            }
            return undefined;
        },
        ...(sessionAccountScope ? { currentSessionPresentationApply: {
            ...sessionAccountScope,
            sessionId,
            isCurrent: () => composerPresentationMountedRef.current
                && readSurfacePresented()
                && sessionAccountLifetime?.isCurrent() === true,
            apply: async ({ input, signal }) => {
                signal?.throwIfAborted();
                const adapter = companionAddress ? readSessionPresentationAdapterAtAddress(companionAddress) : null;
                const outcome = adapter?.apply(input.intent);
                if (outcome?.status === 'applied' || outcome?.status === 'unchanged') {
                    return { status: outcome.status, revision: String(readActiveComposerPresentationRevision()) };
                }
                const errorCode = outcome?.status === 'invalidTarget' ? 'current_session_presentation_invalid_target'
                    : outcome?.status === 'notCurrent' ? 'current_session_presentation_not_current'
                    : 'target_unavailable';
                return { ok: false, errorCode, error: errorCode };
            },
        } } : {}),
        resolveServerIdForSessionId: resolveServerIdForSessionIdFromLocalCache,
        openSession: (sid, options) => {
            router.push(buildScopedSessionRouteHref({
                sessionId: sid,
                serverId: options?.serverId
                    ?? (sid === sessionId ? sessionRouteServerId : resolveServerIdForSessionIdFromLocalCache(sid))
                    ?? sessionRouteServerId,
                query: options?.query,
            }) as any);
        },
    }), [
        companionAddress,
        currentLifecycleAgentCapabilities,
        readActiveComposerPresentationRevision,
        readSurfacePresented,
        router,
        sessionAccountScope,
        sessionAccountLifetime,
        sessionId,
        sessionRouteServerId,
    ]);
    const actionExecutor = React.useMemo(() => createDefaultActionExecutor(actionExecutorOptions), [actionExecutorOptions]);
    // This device's side question (`/btw`): its chip stands beside the Session's status and opens its surface.
    // Another person's Session is answered on a computer of the asker, so its own computer says nothing here.
    const answersOnSessionMachine = isSessionAccessOwner(session.access, session.accessLevel);
    const editedSideQuestionAsk = React.useRef<SessionSideQuestionPresentation | null>(null);
    const sideQuestion = useSessionSideQuestion({
        sessionId, accountLifetime: sessionAccountLifetime, actionExecutor, editedAsk: editedSideQuestionAsk,
        machineOffline: answersOnSessionMachine && machineReachability === 'unreachable',
    });
    const sideQuestionRefusalMachineId = sideQuestion?.kind === 'refused' && answersOnSessionMachine
        ? (controlMachineTarget?.machineId ?? machineId ?? null)
        : null;
    const canWriteSideQuestionAnswer = hasSessionAgentInputAccess(session);
    const sideQuestionEntryScope = !canWriteSideQuestionAnswer && embedded === null && executionRunsEnabled
        ? sessionAccountScope : null;
    const sideQuestionBadge = React.useMemo(() => sideQuestion ? buildSideQuestionStatusBadge(sideQuestion, ({ anchorRef, rowRef, onRequestClose }) => (
        <React.Suspense fallback={null}>
            <SideQuestionSurface
                sideQuestion={sideQuestion}
                sessionId={sessionId}
                serverId={sessionRouteServerId}
                refusalMachineId={sideQuestionRefusalMachineId}
                canWrite={canWriteSideQuestionAnswer}
                anchorRef={rowRef ?? anchorRef}
                chipRef={anchorRef}
                onRequestClose={onRequestClose}
            />
        </React.Suspense>
    )) : sideQuestionEntryScope
        // Without a message field there is no place to type `/btw`, so a reader gets the question itself.
        ? buildSideQuestionEntryBadge(() => openSessionSideQuestionFromComposer({ scope: sideQuestionEntryScope, sessionId }))
        : null, [canWriteSideQuestionAnswer, sideQuestionEntryScope, sessionId, sessionRouteServerId,
        sideQuestion, sideQuestionRefusalMachineId]);
    const resumeActions = useMountedActionExecution(sessionAccountScope ?? sessionRouteServerId, { executorOptions: actionExecutorOptions });
    // Reference search has no Account data, but it is still daemon work scoped to
    // the active Account. Borrow the incumbent lifetime as a currentness fence.
    const composerReferenceAccountLifetime = sessionAccountLifetime;
    // The picker consumes raw lifecycle records only while this mounted composer
    // owns a ready projection. Its query AbortSignal cancels daemon work; this
    // identity fence rejects a result that arrives between projection/focus change
    // and the effect cleanup that supersedes the active query.
    const composerReferenceHostRef = React.useRef<ComposerReferenceSearchHost | null>(null);
    const composerReferenceHost = React.useMemo<ComposerReferenceSearchHost | null>(() => {
        const projection = daemonMergedProjection.inputs?.pluginProjectionV2;
        if (
            daemonMergedProjection.phase !== 'ready'
            || !projection
            || !machineId
        ) {
            return null;
        }
        let host!: ComposerReferenceSearchHost;
        host = {
            machineId,
            serverId: sessionRouteServerId,
            projection,
            pluginUiProjection: daemonMergedProjection.inputs!.pluginUiProjection,
            // Focus is checked when a result arrives: an unfocused surface's results are dropped.
            isCurrent: () => (
                composerReferenceHostRef.current === host
                && readSurfaceFocused()
                && composerReferenceAccountLifetime?.isCurrent() !== false
            ),
        };
        return host;
    }, [
        sessionRouteServerId,
        composerReferenceAccountLifetime,
        daemonMergedProjection.inputs?.pluginProjectionV2,
        daemonMergedProjection.inputs?.pluginUiProjection,
        daemonMergedProjection.phase,
        machineId,
        readSurfaceFocused,
        sessionId,
    ]);
    composerReferenceHostRef.current = composerReferenceHost;
    const composerDropReferenceHostRef = React.useRef<ComposerReferenceSearchHost | null>(null);
    const composerDropReferenceHost = React.useMemo<ComposerReferenceSearchHost | null>(() => {
        const projection = daemonMergedProjection.inputs?.pluginProjectionV2;
        if (daemonMergedProjection.phase !== 'ready' || !projection || !machineId) return null;
        const host: ComposerReferenceSearchHost = {
            machineId, serverId: sessionRouteServerId, projection, pluginUiProjection: daemonMergedProjection.inputs!.pluginUiProjection,
            isCurrent: () => composerDropReferenceHostRef.current === host
                && isActiveComposerPresentationCurrent() && readSurfacePresented(),
        };
        return host;
    }, [daemonMergedProjection.inputs?.pluginProjectionV2, daemonMergedProjection.inputs?.pluginUiProjection, daemonMergedProjection.phase,
        isActiveComposerPresentationCurrent, machineId, readSurfacePresented, sessionRouteServerId]);
    composerDropReferenceHostRef.current = composerDropReferenceHost;
    // Pieces stay drawn and sendable while another pane, such as the file beside the chat, is the active one.
    const isSessionComposerPluginScopeCurrent = React.useCallback(() => (
        composerPresentationMountedRef.current
        && composerRefV1Key(activeComposerRefRef.current)
            === composerRefV1Key(activeComposerRef)
        && readSurfacePresented()
        && (composerPresentationAccountLifetime === null || composerPresentationAccountLifetime.isCurrent())
    ), [activeComposerRef, composerPresentationAccountLifetime, readSurfacePresented]);
    const openSessionComposerControlAction = React.useCallback((input: Readonly<{
        controller: PluginContributedActionController;
        action: PluginContributionIdentityV1;
        input?: unknown;
        signal: AbortSignal;
    }>) => {
        fireAndForget(runWithSessionComposerAdmissionReservation(() => (
            openPluginContributedActionSessionReference({
                controller: input.controller,
                action: input.action,
                ...(input.input === undefined ? {} : { input: input.input }),
                signal: input.signal,
            })
        )), { tag: 'SessionView.openComposerControlAction' });
    }, [runWithSessionComposerAdmissionReservation]);
    const openSessionComposerContributedAction = React.useCallback(async (input: Readonly<{
        anchor?: import('@/components/ui/popover').PopoverAnchor;
        controller: PluginContributedActionController;
        action: PluginContributedActionDescriptor;
        signal: AbortSignal;
    }>): Promise<PluginContributedActionOpenOutcome> => {
        const outcome = await runWithSessionComposerAdmissionReservation(() => (
            openPluginContributedAction({
                controller: input.controller,
                action: input.action,
                signal: input.signal,
                anchor: input.anchor,
            })
        ));
        return outcome ?? { kind: 'unavailable', reason: 'submission_in_flight' };
    }, [runWithSessionComposerAdmissionReservation]);
    const composerPluginPresentation = useComposerScopePluginPresentation({
        composer: activeComposerRef,
        physicalTarget: sessionComposerRef,
        resourceContext: sessionComposerRef,
        machineId: machineId ?? null,
        serverId: sessionRouteServerId,
        projectionPhase: daemonMergedProjection.phase,
        projectionInputs: daemonMergedProjection.inputs,
        accountLifetime: composerPresentationAccountLifetime,
        isScopeCurrent: isSessionComposerPluginScopeCurrent,
        attachmentsEnabled: true,
        includeSessionActions: true,
        onOpenControlAction: openSessionComposerControlAction,
        onOpenContributedAction: openSessionComposerContributedAction,
    });
    const composerPluginActionController = composerPluginPresentation.actionController;
    const composerPluginActionScopeSignal = composerPluginPresentation.scopeSignal;
    // Pending drafts retain semantic values only; availability remains projected
    // by the shared current Composer scope.
    const composerAttachmentAvailabilityEntriesById = composerPluginPresentation.attachmentEntriesById;
    const { snapshot: acpCatalog } = useAcpCatalogForServer(sessionRouteServerId);
    const sessionAgentCatalogEntries = React.useMemo(() => {
        return getResolvedBackendCatalogEntries({
            enabledAgentIds,
            acpCatalogSnapshot: acpCatalog?.catalog,
            backendEnabledByTargetKey: settings.backendEnabledByTargetKey,
            discoveredBackendIds: daemonMergedProjection.inputs?.discoveredBackendIds ?? undefined,
            mergedProviderProjectionById: daemonMergedProjection.inputs?.mergedProviderProjectionById ?? null,
            mergedBackendProjectionById: daemonMergedProjection.inputs?.mergedBackendProjectionById ?? null,
        });
    }, [
        daemonMergedProjection.inputs?.discoveredBackendIds,
        daemonMergedProjection.inputs?.mergedBackendProjectionById,
        daemonMergedProjection.inputs?.mergedProviderProjectionById,
        enabledAgentIds,
        acpCatalog,
        settings.backendEnabledByTargetKey,
    ]);
    const currentSessionAgentCatalogEntry = React.useMemo(() => (
        agentId === null
            ? null
            : sessionAgentCatalogEntries.find((entry) => (
                entry.agentId === agentId
                || entry.agentCatalogEntry.qualifiedId === agentId
            ))?.agentCatalogEntry ?? null
    ), [agentId, sessionAgentCatalogEntries]);
    const sessionActionDefaultBackendEntry = React.useMemo(() => {
        const target = resolveSessionActionDefaultTarget(sessionActionDefaultBackend);
        if (!target) return null;
        const selectedTargetKey = resolveBackendTargetKeyV2(target);
        return sessionAgentCatalogEntries.find((entry) => entry.backendTargetKey === selectedTargetKey) ?? null;
    }, [sessionActionDefaultBackend, sessionAgentCatalogEntries]);
    // The embedded arm never mounts a voice surface or affordance, whatever the account enables.
    const reviewCommentsEnabled = useFeatureEnabled('files.reviewComments');
    const usageLimitRecoveryFeatureEnabled = useFeatureEnabled('sessions.usageLimitRecovery', { scopeKind: 'spawn', serverId: sessionRouteServerId });
    const sessionWorkStateSnapshot = React.useMemo(
        () => readSessionWorkStateFromMetadata(ownerMetadata),
        [ownerMetadata],
    );
    const primaryWorkStateItem = React.useMemo(
        () => readSessionWorkStatePrimaryItemV1(sessionWorkStateSnapshot?.items ?? [], sessionWorkStateSnapshot?.primaryItemId),
        [sessionWorkStateSnapshot],
    );
    const [activeStatusBadgeKey, setActiveStatusBadgeKey] = React.useState<string | null>(null);
    // The side question's open/collapsed state is its own device state, not this local popover key: the strip
    // shows it open by key, and pressing its chip or outside it (or opening another badge) collapses it.
    const sideQuestionRef = React.useRef(sideQuestion);
    sideQuestionRef.current = sideQuestion;
    const changeActiveStatusBadgeKey = React.useCallback((key: string | null) => {
        const current = sideQuestionRef.current;
        if (key === SIDE_QUESTION_STATUS_BADGE_KEY) {
            current?.setOpen(true);
            setActiveStatusBadgeKey(null);
            return;
        }
        if (current?.open) current.setOpen(false);
        setActiveStatusBadgeKey(key);
    }, []);
    const appliedWorkStateRequestKeyRef = React.useRef<number | null>(null);
    React.useEffect(() => {
        if (
            openWorkStateRequestKey === null
            || appliedWorkStateRequestKeyRef.current === openWorkStateRequestKey
        ) return;
        appliedWorkStateRequestKeyRef.current = openWorkStateRequestKey;
        setActiveStatusBadgeKey(SESSION_WORK_STATE_STATUS_BADGE_KEY);
    }, [openWorkStateRequestKey]);
    // Composer banner collapse is owned by ComposerBannerCollapseProvider (mounted above this
    // component) so a banner and the badge that toggles it agree even across subtrees, and so the
    // account-level "remember" preference decides between session-scoped and device-persisted state.
    const usageLimitRecoveryBanner = useComposerBannerCollapse('usageLimitRecovery');
    const staleSessionRunnerBanner = useComposerBannerCollapse('staleSessionRunner');
    const externalTranscriptSnapshotBanner = useComposerBannerCollapse('externalTranscriptSnapshot');
    const agentTransitionOutcomeBanner = useComposerBannerCollapse('agentTransitionOutcome');
    // The last armed-switch outcome that still has something to say.
    //
    // This screen holds the FACT; `continueSessionWithArmedAgent` owns what it
    // MEANS — which recovery is factually safe, whether the draft and the armed
    // row survive, and whether the composer may submit again. A refusal never
    // reaches the daemon at all, so it carries its own already-resolved sentence
    // rather than pretending to be a transition result.
    const [armedContinuationOutcome, setArmedContinuationOutcome] = React.useState<
        | Readonly<{ kind: 'refusal'; message: string; scopeKey: string }>
        | Readonly<{
            kind: 'outcome';
            /**
             * The Session this outcome belongs to. A restored one carries its
             * own, so a screen reused across a route change can never mirror one
             * Session's unsettled switch onto another's composer.
             */
            sessionId: string;
            /** The account/server scope that owned the arm at dispatch time. */
            scopeKey: string;
            result: SessionAgentTransitionResultV1;
            /**
             * The switch that was submitted. Nothing presentational is stored:
             * the labels the banner reads are derived from this and from the
             * Session's current Agent, so a restored outcome cannot come back
             * naming an Agent by a word from an older locale.
             */
            intent: ComposerAgentContinuationIntentV1;
            localId: string;
            /** Canonical Session/message facts have been read since the call returned. */
            reconciled: boolean;
        }>
        | null
    >(null);
    const [resolvedStaleSessionRunnerFingerprint, setResolvedStaleSessionRunnerFingerprint] = React.useState<string | null>(null);
    const [staleSessionRunnerOperationStatus, setStaleSessionRunnerOperationStatus] = React.useState<Readonly<{
        fingerprint: string;
        status: StaleSessionRunnerOperationStatus;
    }> | null>(null);
    const hasWriteAccess = hasSessionAgentInputAccess(session);
    // Changing the model is its own capability: text submission, or an embed credential that grants
    // `session.model.set` on its own (Change model without Send). The server rechecks the exact Action.
    const hasGrantedEmbedModelPicker = embedded?.modelSelectionGranted === true && embedded.modelPicker === true;
    const modelChoiceByOwner = React.useMemo(() => resolveSessionModelActionTarget({
        metadata: session.metadata,
        metadataLayoutVersion: session.metadataLayoutVersion,
        ownerMetadataView: session.ownerMetadataView,
        access: session.access,
        accessLevel: session.accessLevel,
    }, hasGrantedEmbedModelPicker) === SESSION_MODEL_CHOICE_BY_OWNER_V1,
    [session.metadata, session.metadataLayoutVersion, session.ownerMetadataView, session.access, session.accessLevel, hasGrantedEmbedModelPicker]);
    const canSelectModel = !modelChoiceByOwner && (hasWriteAccess
        || (!session.historicalContentReadOnly && hasGrantedEmbedModelPicker));
    // Send keeps its composer, but Resume is offered only to a person who may start this Session; an embed
    // window spends its own grant.
    const canOpenSession = isEmbedWindowContext()
        ? hasWriteAccess && sync.canExecuteEmbedSessionAction(sessionId, 'session.open')
        : canStartSession(session);
    // A visitor's own message starts the chat or waits with Home. A bare Resume fails after the owner stopped the
    // chat, which the frame can't see, so an embed window offers none.
    const offersResume = canOpenSession && !isEmbedWindowContext();
    const machineAgent = useMachineAgent({
        machineId,
        agentId: agentId ?? '',
        enabled: Boolean(agentId),
        load: isLocallyAttached,
        serverId: sessionRouteServerId,
    });
    const creationManagedRef = sessionManagedCreation && !sessionManagedCreation.ready ? sessionMachineRecord?.managedMachineRef : null;
    const creationMarkHomes = React.useMemo(() => creationManagedRef && sessionRouteServerId ? [sessionRouteServerId] : [],
        [creationManagedRef, sessionRouteServerId]);
    const creationMarkInventory = useManagedMachineInventory(creationMarkHomes, creationManagedRef?.managedId);
    const creationManagedMachine = sessionRouteServerId && creationManagedRef
        ? creationMarkInventory.machinesByServerId[sessionRouteServerId]?.find(row => row.id === creationManagedRef.managedId) : undefined;
    const sessionMachineAccessRemoved = useSessionMachineAccessRemoved(session, sessionRouteServerId);
    const sessionMachineListing = useSessionMachineListing(session, sessionRouteServerId);
    // Reconnect and the existing exact Home AccountChange edge reread native
    // observations; this does not submit Start or introduce a consumer timer.
    const socketConnectionGeneration = useSocketStatus().lastConnectedAt;
    const managedWakeAuthorization = managedWakePresentation.authorization;
    const managedPendingMachine = managedWakePresentation.observation.machine;
    const managedWakeController = useServerScopedMachine(sessionAccountScope?.serverId ?? '',
        managedPendingMachine?.controller?.machineId ?? managedWakeAuthorization?.managedWakeTargetV1?.controller?.machineId ?? '');
    // "Start waiting for you": a stopped Session on a created machine whose Start Ask is open (a Send or Resume filed
    // it). The approval owner decides it; the line names it with Review, and Resume opens it instead of asking again.
    const sessionStartApprovalId = useOpenManagedMachineStartApprovalId(session.active === true ? null
        : managedWakeAuthorization?.managedWakeTargetV1 ?? sessionMachineRecord?.managedMachineRef ?? null);
    const openSessionStartApproval = React.useCallback(() => {
        if (sessionStartApprovalId && sessionRouteServerId) router.push(buildApprovalHref(sessionStartApprovalId, sessionRouteServerId));
    }, [router, sessionRouteServerId, sessionStartApprovalId]);
    const sessionMachineRecordId = sessionMachineRecord?.id ?? null;
    const openSessionMachine = React.useCallback(() => {
        if (sessionMachineRecordId && sessionRouteServerId) router.push(admitInternalRouteHref(
            machineCollectionHref({ serverId: sessionRouteServerId, machineId: sessionMachineRecordId })));
    }, [router, sessionMachineRecordId, sessionRouteServerId]);
    // One owner for the managed wake projection, the explicit-stop hold and an in-flight resume: the Inbox's
    // wake row reads the same presentation. A live composer submission owns the moment (`suppressed`).
    const { presentation: pendingActivationPresentation, deliveryFailure: sessionDeliveryFailure, deliveryFailureMessage, autoResumeAdmission } = useSessionPendingActivationPresentation({
        sessionId, session, ownerMetadata,
        machineReachable: machineReachability === 'unknown' ? null : isMachineReachable,
        canWrite: hasWriteAccess, canStart: canOpenSession, pendingMessages, discardedMessages,
        viewerRentsMachine: Boolean(sessionMachineRecord?.rentalWakeOwnerAccountId)
            && sessionMachineRecord?.rentalWakeOwnerAccountId === sessionAccountScope?.accountId,
        managedWakeProjection: managedWakePresentation.projection,
        suppressed: isComposerSending,
        startingInput: sessionStatus.awareness.startingInput,
        machineAccessRemoved: sessionMachineAccessRemoved,
        openInOlderTerminal: isSessionOpenInOlderTerminal(ownerMetadata, sessionMachineRecord?.metadata?.happyCliVersion),
    });
    const waitsForResume = usePlainSessionWaitsForResume(sessionId,
        pendingActivationPresentation?.kind === 'queued' && pendingActivationPresentation.primaryAction === 'resume'
            && !pendingActivationPresentation.holdReason && pendingActivationPresentation.row?.pendingDeliveryStatus === 'server_queued'
            ? sessionAccountScope : null);
    const waitingForOwner = useProjectDashboardOwner(sessionRouteServerId ?? '',
        pendingActivationPresentation?.kind === 'waiting_for_owner' && !pendingActivationPresentation.holdReason ? session.ownerAccountId ?? null : null);
    const waitingForOwnerName = waitingForOwner?.named ? waitingForOwner.displayName : null;
    // What a message to a colleague's Session will do, on the composer's status line.
    const peerWake = useSessionPeerWake(
        hasWriteAccess && !isEmbedWindowContext() ? sessionAccountScope : null,
        readSessionPeerState(session) === 'none' ? null : sessionId,
    );
    const [pendingActivationActionBusy, setPendingActivationActionBusy] = React.useState(false);
    const goalControlMachineId = controlMachineTarget?.machineId ?? machineId;
    const goalControlMachineRecord = useMachine(typeof goalControlMachineId === 'string' ? goalControlMachineId : '');
    const daemonGoalControlsSupported = goalControlMachineRecord?.metadata?.daemonSessionGoalControlsSupported === true;
    // Each successful connect stamps a new value, which is exactly the lifetime a
    // continuation inspection may be trusted for.
    const temporaryComputerRecovery = useMaterializedTemporaryComputerSessionRecovery({
        sessionId,
        serverId: sessionRouteServerId,
        sessionPresent: true,
        retrySignal: socketConnectionGeneration,
    });
    // Readable metadata that names no Machine is a settled fact about this Session;
    // unreadable metadata is still resolving and keeps the rows asking.
    const sessionNamesNoMachine = ownerMetadata !== null && !(typeof machineId === 'string' && machineId.length > 0);
    const agentContinuationSource = React.useMemo(() => ({
        currentBackendTargetKey: providerAgentTargetKey,
        // Whether THIS Session's transcript is Happier's or its Agent's own, from
        // the canonical Session-scoped owner. The Agent-level `sessionStorage.direct`
        // capability is a different question — Claude Code and Codex both declare it
        // — so reading it here would block every ordinary Session.
        storageKind: getSessionStorageKind(session),
        canEditSession: hasWriteAccess,
        machinePresence: machineReachability === 'unknown' ? 'unknown' as const
            : machineReachability === 'reachable' ? 'online' as const : 'offline' as const,
        namesNoMachine: sessionNamesNoMachine,
        // The Session's transcript sequence, which only a written transcript
        // record advances. Zero is therefore the one state in which a switch
        // provably carries nothing — and it is read from the Session row the
        // screen already holds rather than from a transcript page that may not
        // be loaded.
        hasConversationToCarry: session.seq > 0,
    }), [hasWriteAccess, machineReachability, providerAgentTargetKey, session, sessionNamesNoMachine]);
    // Reconnects and daemon replacement invalidate continuation answers;
    // unrelated daemon publications and presence heartbeats do not.
    const continuationDaemonGeneration = resolveSessionContinuationDaemonGeneration(sessionMachineRecord);
    const agentContinuationMachine = React.useMemo(() => ({
        machineId: typeof machineId === 'string' && machineId.length > 0 ? machineId : null,
        serverId: sessionRouteServerId,
        connectionGeneration: socketConnectionGeneration,
        daemonGeneration: continuationDaemonGeneration,
    }), [machineId, continuationDaemonGeneration, sessionRouteServerId, socketConnectionGeneration]);
    // What a target Agent's own model/mode/config detail resolves against. Same
    // machine, server and folder as this Session, so the models offered for the
    // target are the models it would actually run with here.
    const agentContinuationTargetDetail = React.useMemo(() => ({
        // The picker's detail contract names this `capabilityServerId`; this
        // Session's Home is the value it takes.
        capabilityServerId: sessionRouteServerId,
        machineId: typeof machineId === 'string' && machineId.length > 0 ? machineId : null,
        cwd: ownerMetadata?.path ?? null,
    }), [sessionRouteServerId, machineId, ownerMetadata?.path]);
    const currentAgentLabel = resolveSessionActionDefaultBackendTitle({
        session,
        fallbackTitle: formatAgentLikeIdForDisplay(agentInputCore?.id ?? agentInputAgentType),
    });
    const managedWakeNames = React.useMemo(() => ({
        controllerName: managedWakeController ? getMachineSentenceName(managedWakeController) : t('common.machine'),
        machineName: managedPendingMachine?.launch?.name ?? (sessionMachineRecord ? getMachineSentenceName(sessionMachineRecord) : t('common.machine')),
        homeName: resolveHomeDisplayLabel(getServerProfileById(sessionAccountScope?.serverId ?? ''), sessionAccountScope?.serverId ?? ''),
        agentName: currentAgentLabel,
    }), [managedWakeController, managedPendingMachine?.launch?.name, sessionMachineRecord, sessionAccountScope?.serverId, currentAgentLabel]);
    // `sessions.agentSwitching` is server-represented and fails closed. The
    // canonical decision runtime reads the server bit as
    // `readServerEnabledBit(...) === true` and applies the catalog's dependency
    // closure, so this is the gate — not a second interpretation beside it. It is
    // read once, here, and handed to the one owner that can arm a switch.
    // Scoped to THIS Session's server, not the sidebar's selection. The switch
    // runs on the Session's machine against its own server; the daemon and
    // server enforce the current decision again before effects. An aggregate
    // over other selected servers would let an
    // unrelated server's setting decide whether this Session may switch Agent.
    const agentSwitchingDecision = useFeatureDecision('sessions.agentSwitching', {
        scopeKind: 'spawn',
        serverId: sessionRouteServerId,
    });
    // Read here rather than beside the composer's other draft work because the
    // armed Agent is a Session draft value like the rest, and the picker below is
    // the one owner that writes it.
    const inSessionAgentPicker = useInSessionAgentPickerControls({
        sessionId,
        accountScope: sessionAccountScope,
        accountScopeRevision: sessionAccountLifetime?.revision ?? null,
        accountScopeIsCurrent: sessionAccountLifetime?.isCurrent ?? null,
        currentAgentId: agentInputAgentType,
        currentAgentLabel,
        currentAgentSessionActive: session.active,
        entries: sessionAgentCatalogEntries,
        favoriteBackendTargetKeys: settings.favoriteBackendTargetKeysV1,
        featureDecision: agentSwitchingDecision,
        source: agentContinuationSource,
        machine: agentContinuationMachine,
        projectionCurrent: daemonMergedProjection.phase === 'ready',
        detail: agentContinuationTargetDetail,
    });
    const onAgentPickerVisibilityChange = React.useCallback((visible: boolean) => {
        inSessionAgentPicker.onAgentPickerVisibilityChange(visible);
        setProviderModelPickerDemanded(visible);
    }, [inSessionAgentPicker.onAgentPickerVisibilityChange]);
    // The Roles rail leads the engine popover: the session's role is a controlled value, and the
    // running Agent decides which roles "Start a new session" (S-5).
    const sessionRolesRail = useSessionRolesRailParams({ sessionId, serverId: sessionRouteServerId, currentAgentTargetKey: providerAgentTargetKey });
    const { composeAgentPickerOptions: composeInSessionAgentPickerOptions } = inSessionAgentPicker;
    const composeAgentPickerOptionsWithRoles = React.useCallback((
        currentAgentOptions: Parameters<typeof composeInSessionAgentPickerOptions>[0],
    ) => [
        buildRolesRailPickerOption(sessionRolesRail),
        ...composeInSessionAgentPickerOptions(currentAgentOptions),
    ], [composeInSessionAgentPickerOptions, sessionRolesRail]);
    const restoredArmedContinuationOutcomeKeyRef = React.useRef<string | null>(null);
    // The sending state paints in a transition, so the live dispatch is named here at the instant it takes custody.
    const liveArmedContinuationLocalIdRef = React.useRef<string | null>(null);
    React.useLayoutEffect(() => {
        const intent = inSessionAgentPicker.armedContinuation
            ?? inSessionAgentPicker.armedContinuationSubmissionIntent;
        const submission = inSessionAgentPicker.armedContinuationSubmission;
        const localId = inSessionAgentPicker.armedContinuationLocalId ?? submission?.localId ?? null;
        if (intent === null || !submission || localId !== submission.localId) {
            restoredArmedContinuationOutcomeKeyRef.current = null;
            return;
        }
        // The live same-mount submission writes its durable snapshot before the
        // transition RPC starts. That ordering protects a remount, but it is not
        // evidence that this mount lost the RPC outcome. While the composer owns
        // the live promise, its spinner is the truthful state; only a later mount
        // with no live submission reconstructs outcome_unknown from the snapshot.
        if (isComposerSending || liveArmedContinuationLocalIdRef.current === submission.localId) return;
        // A nested submission proves a transition left this mount, but carries no
        // daemon result to replay. Establish the same mount-local unknown outcome
        // the RPC path records before this composer can accept input, so the
        // existing disposition/reconciliation owner holds sends until canonical
        // custody has been read.
        const key = `${sessionAccountScopeKey}\u0000${sessionId}\u0000${submission.localId}`;
        const outcome = armedContinuationOutcome;
        const outcomeIsCurrent = outcome !== null
            && outcome.scopeKey === sessionAccountScopeKey
            && (outcome.kind === 'refusal' || outcome.sessionId === sessionId);
        if (outcomeIsCurrent || restoredArmedContinuationOutcomeKeyRef.current === key) return;
        restoredArmedContinuationOutcomeKeyRef.current = key;
        setArmedContinuationOutcome({
            kind: 'outcome',
            sessionId,
            scopeKey: sessionAccountScopeKey,
            result: { type: 'outcome_unknown', localId: submission.localId },
            intent,
            localId: submission.localId,
            reconciled: false,
        });
    }, [
        sessionAccountScopeKey,
        armedContinuationOutcome,
        inSessionAgentPicker.armedContinuation,
        inSessionAgentPicker.armedContinuationLocalId,
        inSessionAgentPicker.armedContinuationSubmission,
        inSessionAgentPicker.armedContinuationSubmissionIntent,
        isComposerSending,
        sessionId,
    ]);
    // The armed target, resolved once against the same catalog the rail offered
    // it from. The send control names it and the send path carries it, so both
    // read one value rather than each deriving its own label.
    const armedContinuationTarget = React.useMemo(() => {
        const intent = inSessionAgentPicker.armedContinuation;
        if (intent === null) return null;
        const entry = sessionAgentCatalogEntries.find((catalogEntry) => (
            catalogEntry.backendTargetKey === inSessionAgentPicker.agentPickerSelectedOptionId
            && catalogEntry.agentId === intent.selection.agentId
        ));
        const agentCatalogEntry = entry?.agentCatalogEntry;
        const identity = agentCatalogEntry?.identity ?? (agentCatalogEntry ? parseQualifiedPluginContributionKey(agentCatalogEntry.qualifiedId) : null);
        const label = entry?.title ?? intent.selection.agentId;
        return {
            agentId: intent.selection.agentId,
            authoringTarget: agentCatalogEntry && identity ? {
                agentId: agentCatalogEntry.agentId,
                agentTitle: label,
                agentIdentity: identity,
                connectedAccounts: agentCatalogEntry.connectedAccounts,
            } : null,
            backendTargetKey: inSessionAgentPicker.agentPickerSelectedOptionId ?? undefined,
            label,
            agentCatalogEntry: entry?.agentCatalogEntry ?? null,
            sessionModeDescriptor: agentCatalogEntry?.sessionModeDescriptor ?? null,
            agentIdentity: entry?.agentCatalogEntry?.identity ?? null,
            connectedAccounts: entry?.agentCatalogEntry?.connectedAccounts ?? [],
            // The picker's own words for the chosen model, so the composer's engine
            // chip names it exactly as the row the reader just tapped did.
            modelLabel: inSessionAgentPicker.armedContinuationModelLabel,
        };
    }, [
        inSessionAgentPicker.armedContinuation,
        inSessionAgentPicker.armedContinuationModelLabel,
        inSessionAgentPicker.agentPickerSelectedOptionId,
        sessionAgentCatalogEntries,
    ]);
    const { providerSupportsEditableSessionGoals, canEditSessionGoals } = useSessionGoalEditing({
        session, agentId, daemonGoalControlsSupported,
        blocksNewOperation: externalSessionOperationShell.blocksNewOperation,
    });
    // Provider goal-action capability profile for the "Set goal" form (no goal item yet). Lets a
    // provider (e.g. Claude) restrict the control surface to edit/clear, hiding the Codex-only budget
    // editor before any native goal exists (QA-CHIP-2). The registry has already intersected
    // provider semantics with runtime reachability.
    const sessionGoalActionCapabilityProfile = React.useMemo(
        () => (agentId
            ? resolveSessionGoalActionCapabilityProfile({ agentId, session, daemonGoalControlsSupported })
            : null),
        [agentId, daemonGoalControlsSupported, session],
    );
    // The Goal control's continuation owner (FIN 04 §5.5): this session, the machine whose daemon owns
    // its triggers, and whether its opened runtime keeps going on its own.
    const sessionNativeGoalOwner = resolveSessionNativeGoalOwner(session);
    const sessionGoalAgentLabel = agentCore ? formatAgentLikeIdForDisplay(agentCore.id) : (agentId ? formatAgentLikeIdForDisplay(agentId) : '');
    const sessionGoalContinuation = React.useMemo(() => ({
        sessionId,
        machineId: typeof goalControlMachineId === 'string' ? goalControlMachineId : null,
        accountLifetime: sessionAccountLifetime,
        nativeGoalOwner: sessionNativeGoalOwner,
        agentLabel: sessionGoalAgentLabel,
    }), [goalControlMachineId, sessionAccountLifetime, sessionGoalAgentLabel, sessionId, sessionNativeGoalOwner]);
    // Retained workspace destinations stay mounted while hidden. Their observers retire with presentation,
    // independently of keyboard focus. The caller keeps its identity across a hide and show: hiding aborts
    // its current signal and showing starts a fresh one, so a switch renders nothing here. An operation
    // keeps the signal it started with (`callerSignal`), so a later show never revives it.
    const sessionViewCaller = React.useMemo(() => {
        let controller = new AbortController();
        let retired = false;
        if (!presence.get().presented) controller.abort();
        return {
            get signal(): AbortSignal { return controller.signal; },
            abort: () => { retired = true; controller.abort(); },
            present: (presented: boolean) => {
                if (retired) return;
                if (!presented) controller.abort();
                else if (controller.signal.aborted) controller = new AbortController();
            },
        };
    }, [presence, sessionAccountLifetime, sessionId]);
    React.useEffect(() => {
        const retirement = sessionAccountLifetime?.onRetire(() => sessionViewCaller.abort());
        const unfollow = followSignal(surfacePresentationSignal, sessionViewCaller.present);
        return () => {
            unfollow();
            retirement?.dispose();
            sessionViewCaller.abort();
        };
    }, [sessionAccountLifetime, sessionViewCaller, surfacePresentationSignal]);
    const setSessionGoalForView = React.useCallback(
        async (request: SessionWorkStateGoalSetRequest, signal?: AbortSignal): Promise<SessionWorkStateOperationResult> => {
            if (!sessionAccountScope || !sessionAccountLifetime?.isCurrent()) {
                return {
                    ok: false as const,
                    error: 'Session Account authority is unavailable',
                };
            }
            const cancellation = mergeAbortSignals([sessionViewCaller.signal, signal]);
            try {
                const result = await actionExecutor.execute('session.goal.set', { sessionId, ...request }, {
                    surface: 'ui',
                    defaultSessionId: sessionId,
                    serverId: sessionAccountScope.serverId,
                    signal: cancellation.signal,
                });
                return readGoalOperationResult(result.ok ? result.result : result);
            } finally {
                cancellation.dispose();
            }
        },
        [actionExecutor, sessionAccountLifetime, sessionAccountScope, sessionViewCaller, sessionId],
    );
    const clearSessionGoalForView = React.useCallback(
        async (): Promise<SessionWorkStateOperationResult> => {
            if (!sessionAccountScope || !sessionAccountLifetime?.isCurrent()) {
                return {
                    ok: false as const,
                    error: 'Session Account authority is unavailable',
                };
            }
            // Native Goal removal can retire the editor before this compound
            // Action detaches Keep going. Presentation must not cancel it;
            // the Action owns Account lifetime and the complete mutation.
            const result = await actionExecutor.execute('session.goal.clear', { sessionId }, {
                surface: 'ui',
                defaultSessionId: sessionId,
                serverId: sessionAccountScope.serverId,
            });
            return readGoalOperationResult(result.ok ? result.result : result);
        },
        [actionExecutor, sessionAccountLifetime, sessionAccountScope, sessionId],
    );
    // The composer badge and popover share the transcript's origin window. Work has its own delivery relation.
    const sessionWorkSources = useSessionWorkSources();
    const sessionWorkflowActivity = sessionWorkSources?.workflowActivity ?? EMPTY_SESSION_WORKFLOW_ACTIVITY;
    const sessionManagedWorkflowRuns = useSessionManagedWorkflowRuns({
        sessionId, serverId: sessionRouteServerId, enabled: sessionWorkSources?.sessionId === sessionId,
    });
    // The badge's managed half. Observed activity has a headline and managed
    // Runs do not, so a managed-only Session had no badge — and therefore no
    // reachable popover — until this signal existed. The two lifecycles stay
    // two counts; neither owner interprets the other's.
    const sessionManagedWorkflowSignal = React.useMemo(
        () => summarizeSessionManagedWorkflowRuns(sessionManagedWorkflowRuns),
        [sessionManagedWorkflowRuns],
    );
    const openManagedWorkflowRun = React.useCallback((runId: string, invocationId?: string) => {
        if (invocationId !== undefined && sessionAccountLifetime?.isCurrent() !== true) return;
        router.push((invocationId === undefined
            ? createWorkflowRunRoute(runId, sessionRouteServerId)
            : createWorkflowInvocationRoute(runId, invocationId, sessionRouteServerId)) as never);
    }, [router, sessionAccountLifetime, sessionRouteServerId]);
    const botWorkFace = useSessionBotWorkFace(session, sessionRouteServerId);
    const openSessionWork = useOpenSessionAgents({ target: { sessionId, serverId: sessionRouteServerId },
        pane: embedded ? undefined : pane ?? undefined });
    const workProjection = sessionWorkSources?.projection;
    const standstill = useWorkStandstill();
    const everyoneStopped = standstill !== null;
    // A turn's status moves several times per turn, so it is read live here and not from the retained Session.
    const turnStopped = useSessionSelector(sessionId, sessionRouteServerId, current => current?.latestTurnStatus === 'cancelled');
    // A guest's Session carries no agent state, and says nothing here.
    const heldResults = session.agentState?.heldContextCount ?? 0;
    const workAgentsLine = React.useMemo(() => workProjection && !embedded ? describeWorkAgents({
        projection: workProjection, leadStatus: sessionWorkSources?.leadStatus,
        silentKeys: new Set(standstill?.silent.map(agent => agent.key)), stopped: standstill !== null,
        turnStopped, heldResults,
    }) : null, [embedded, heldResults, sessionWorkSources?.leadStatus, standstill, turnStopped, workProjection]);
    const { openItem, canOpenItem } = useSessionWorkOpeners({ sessionId, serverId: sessionRouteServerId, scopeId: pane?.scopeId ?? '',
        subagents: sessionWorkSources?.agentActivity.subagents ?? NO_SUBAGENTS, agentActivity: sessionWorkSources?.agentActivity });
    const openHelper = useEventCallback((item: WorkItem) => canOpenItem(item) ? openItem(item) : openSessionWork());
    const standstillNote = React.useMemo(() => everyoneStopped ? <WorkStandstillNote /> : undefined, [everyoneStopped]);
    const workSummary = workProjection?.summary;
    // Helpers are Sessions of their own, so another Agent taking this chat leaves them where they are.
    const helperSessionCount = workProjection?.sessions.length ?? 0;
    const canHandOver = sessionAccountLifetime !== null && session.owner === undefined && (readHandOverHelpers(workProjection).length > 0 || readSavedTaskHandoverSelections(sessionWorkSources?.taskItems).length > 0);
    // Its page tells who works and what stands still itself, and needs the room above the message field.
    const handingOver = useHandOverOpen({ sessionId, serverId: sessionAccountLifetime?.scope.serverId ?? '' });
    const openHandOver = useEventCallback(() => {
        if (sessionAccountLifetime) openHandOverPage({ sessionId, serverId: sessionAccountLifetime.scope.serverId });
    });
    const agentPickerFooter = React.useMemo(
        () => !embedded && agentSwitchingDecision?.state === 'enabled' && helperSessionCount > 0
            ? (closePicker: () => void) => <AgentPickerHelpersNote count={helperSessionCount}
                onHandOver={canHandOver ? () => { closePicker(); openHandOver(); } : undefined} /> : undefined,
        [agentSwitchingDecision, canHandOver, embedded, helperSessionCount, openHandOver]);
    // The popover names the workers as Work groups them.
    const workGroups = React.useMemo(() => workProjection ? groupWorkByState(workProjection) : null, [workProjection]);
    const helpersStopAll = React.useMemo(() => workAgentsLine?.goesOnAfterStop && workGroups ? <SessionCrewStopAll place="line" leadsCrew
        sessionId={sessionId} serverId={sessionRouteServerId} title={sessionDisplayTitle(session, sessionRouteServerId)}
        inner={NO_CREW_ROWS} groups={workGroups} leadStatus={sessionWorkSources?.leadStatus} /> : undefined,
    [session, sessionId, sessionRouteServerId, sessionWorkSources?.leadStatus, workAgentsLine?.goesOnAfterStop, workGroups]);
    const workWorkers = React.useMemo(() => workGroups ? { needsYou: workGroups.needsYou, running: workGroups.working } : NO_WORK_WORKERS, [workGroups]);
    const workScheduleAddress = React.useMemo(
        () => showAutomations ? normalizeSessionAddress(sessionRouteServerId, sessionId) ?? undefined : undefined,
        [sessionId, sessionRouteServerId, showAutomations],
    );
    const workOverview = React.useMemo(() => ({
        needsYou: workWorkers.needsYou,
        running: workWorkers.running,
        onOpenWork: openSessionWork,
        scheduleAddress: workScheduleAddress,
    }), [openSessionWork, workScheduleAddress, workWorkers]);
    const canPauseBot = botWorkFace !== null && isSessionAccessOwner(session.access, session.accessLevel);
    const botPaused = botWorkFace?.monochrome === true;
    const { pending: botPausePending, change: changeBotPause } = useBotPause({ sessionId, serverId: sessionRouteServerId,
        name: botWorkFace ? sessionDisplayTitle(session, sessionRouteServerId) : '', accountLifetime: sessionAccountLifetime });
    const toggleBotPause = React.useCallback(() => {
        fireAndForget(changeBotPause(!botPaused), { tag: 'SessionView.botPause' });
    }, [botPaused, changeBotPause]);
    const botWorkHeader = React.useMemo(() => {
        if (!botWorkFace) return undefined;
        const name = sessionDisplayTitle(session, sessionRouteServerId);
        const summary = ownerMetadata?.summary?.text?.trim();
        return { name, face: botWorkFace, paused: botPaused, onOpenWork: openSessionWork,
            ...(summary && summary !== name ? { purpose: summary } : {}),
            ...(canPauseBot ? { onTogglePause: toggleBotPause, pausePending: botPausePending } : {}) };
    }, [botPausePending, botPaused, botWorkFace, canPauseBot, openSessionWork, ownerMetadata?.summary?.text, session, sessionRouteServerId, toggleBotPause]);
    const hasWorkOverview = botWorkHeader !== undefined || (workSummary?.outstanding ?? 0) > 0;
    // UIW2: the SINGLE compact above-AgentInput badge seam. Goal/task/todo priority is delegated to
    // the protocol resolver inside `resolveSessionActivityStatusBadgePresentation`; workflow headline
    // composition is layered on top. There is no second badge path that recomputes priority.
    const sessionWorkStateBadges = React.useMemo<ReadonlyArray<AgentInputStatusBadge>>(() => {
        const presentation = resolveSessionActivityStatusBadgePresentation({
            workStateSnapshot: sessionWorkStateSnapshot,
            workflowHeadline: sessionWorkflowActivity.headline,
            loadedWorkflowRunsById: sessionWorkflowActivity.loadedRunsById,
            managedWorkflowRuns: sessionManagedWorkflowSignal,
            activeStatusBadgeKey,
            editableGoal: canEditSessionGoals,
            translateWorkState: t,
            translateWorkflow: {
                goalActive: () => t('session.workState.workflow.goalActive'),
                goalLabel: (params) => t('session.workState.workflow.goalLabel', params),
                workflowAgentsFallback: (params) => t('session.workState.workflow.agentsFallback', params),
                workflowBare: () => t('session.workState.workflow.bare'),
                workflowPhaseLabel: (params) => t('session.workState.workflow.phaseLabel', params),
                workflowsPlural: (params) => t('session.workState.workflow.plural', params),
                workflowsPluralWithAgents: (params) => t('session.workState.workflow.pluralWithAgents', params),
                join: (params) => t('session.workState.workflow.join', params),
                // The canonical Workflow attention word, reused verbatim rather
                // than a second phrasing for the same fact.
                managedNeedsYou: () => t('workflows.run.needsYou'),
            },
        });
        // Its line above the message field already says how the agents stand.
        if (!presentation && (!hasWorkOverview || (workAgentsLine && !botWorkHeader))) return [];
        // Work's own line (lab S2 "2 need you · 2 still working"): the fact that needs the person keeps its attention ink.
        const workSegments = !workAgentsLine && workSummary && workSummary.outstanding > 0
            ? describeWorkPaneLine(workSummary).map((segment): AgentInputStatusBadgeLabelSegment => typeof segment === 'string'
                ? segment : 'attention' in segment ? { text: segment.text, attention: true } : segment.text)
            : undefined;
        const workLabel = workSegments
            ? joinHappierFacts(...workSegments.map((segment) => typeof segment === 'string' ? segment : segment.text))
            : undefined;
        const iconName: IconName = presentation?.iconKind === 'goal'
            ? 'crosshair'
            : presentation?.iconKind === 'workflow'
                ? 'graph'
                : presentation?.iconKind === 'permission'
                    ? 'warning-circle'
                    : 'list';
        return [{
            key: SESSION_WORK_STATE_STATUS_BADGE_KEY,
            // A work item stands beside the status on the left, as in 0.2 (owner 2026-11-11).
            placement: 'withStatus',
            label: joinHappierFacts(presentation?.label, workLabel) || t('sessionWork.title'),
            ...(workSegments ? { labelSegments: [...(presentation?.label ? [presentation.label] : []), ...workSegments] } : {}),
            testID: 'session-work-state-status-badge',
            accessibilityLabel: t('session.workState.accessibilityLabel'),
            tone: presentation?.tone,
            // Work's line alone reads as quiet text whose one attention fact speaks (lab S2); a goal or workflow keeps its own emphasis.
            emphasis: presentation?.emphasis ?? (workSegments ? 'quiet' : undefined),
            // A Bot's work line leads with its face (lab session-orchestration S2); other Sessions keep the glyph.
            icon: botWorkHeader
                ? () => <SessionBotFace facts={botWorkHeader.face} size={16} motion={false} />
                : (tint) => <Icon name={iconName} size={14} color={tint} />,
            // Work alone opens Work. A goal, a workflow or a Bot has controls of its own, which its popover holds.
            ...(!presentation && !botWorkHeader ? { onPress: openSessionWork } : { renderPopover: ({ open, anchorRef, onRequestClose }) => (
                <SessionWorkStatePopover
                    open={open}
                    anchorRef={anchorRef}
                    session={{ sessionId, serverId: sessionRouteServerId }}
                    snapshot={sessionWorkStateSnapshot}
                    workflowActivity={sessionWorkflowActivity}
                    managedWorkflowRuns={sessionManagedWorkflowRuns}
                    onOpenManagedWorkflowRun={openManagedWorkflowRun}
                    editableGoal={canEditSessionGoals}
                    anchorNamesGoalStatus={presentation?.namesGoalStatus === true}
                    bot={botWorkHeader}
                    work={workOverview}
                    goalActionCapabilityProfile={sessionGoalActionCapabilityProfile}
                    continuation={sessionGoalContinuation}
                    onRequestClose={onRequestClose}
                    onSetGoal={canEditSessionGoals ? setSessionGoalForView : undefined}
                    onClearGoal={canEditSessionGoals ? clearSessionGoalForView : undefined}
                />
            ) }),
        }];
    }, [activeStatusBadgeKey, botWorkHeader, canEditSessionGoals, clearSessionGoalForView, hasWorkOverview, openManagedWorkflowRun, openSessionWork, sessionGoalActionCapabilityProfile, sessionGoalContinuation, sessionId, sessionManagedWorkflowRuns, sessionManagedWorkflowSignal, sessionRouteServerId, sessionWorkStateSnapshot, sessionWorkflowActivity, setSessionGoalForView, workAgentsLine, workOverview, workSummary]);
    const subscribeUsageLimitPreference = React.useCallback((listener: () => void) => {
        if (!sessionAccountScope) return () => {};
        const stopKeys = subscribeRawAccountSettingsKeys(sessionAccountScope,
            [USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID, 'usageLimitRecoverySettingsV1'], listener);
        const stopReady = subscribeRawAccountSettingsReadiness(sessionAccountScope, listener);
        return () => { stopKeys(); stopReady(); };
    }, [sessionAccountScope]);
    const readUsageLimitPreference = React.useCallback(() => {
        const raw = sessionAccountScope ? readRetainedAccountSettingsRaw(sessionAccountScope) : undefined;
        return raw ? projectStoredAccountUsageLimitRecoveryPreferenceV1(raw) : settings.usageLimitRecoveryPreference;
    }, [sessionAccountScope, settings.usageLimitRecoveryPreference]);
    const usageLimitPreference = React.useSyncExternalStore(subscribeUsageLimitPreference, readUsageLimitPreference, readUsageLimitPreference);
    const usageLimitRecoverySettings: UsageLimitRecoverySettings = React.useMemo(() => ({
        ...normalizeUsageLimitRecoverySettings(settings.usageLimitRecoverySettingsV1),
        preference: usageLimitPreference,
    }), [settings.usageLimitRecoverySettingsV1, usageLimitPreference]);
    // The owner's metadata stays with the owner; a guest reads the wait the Session shares with them.
    const guestWithoutOwnerMetadata = !ownsSession && ownerMetadata == null;
    const scopedUsageLimitRecovery = !guestWithoutOwnerMetadata && isMachineStartedByWaitingInput(sessionMachineRecord);
    // A scoped runner publishes the wait in the Session's shared metadata.
    const readsSharedUsageLimitWait = guestWithoutOwnerMetadata || scopedUsageLimitRecovery;
    const usageLimitRecoveryMetadata = readsSharedUsageLimitWait ? session.metadata : ownerMetadata;
    const usageLimitRecoveryState = React.useMemo(
        () => readsSharedUsageLimitWait ? readSessionUsageLimitWaitFromMetadata(usageLimitRecoveryMetadata)
            : readSessionUsageLimitRecoveryFromMetadata(usageLimitRecoveryMetadata),
        [readsSharedUsageLimitWait, usageLimitRecoveryMetadata],
    );
    const guestMayUseSessionComputer = hasWriteAccess && readSharedSessionMachineId(session) !== null;
    const usageLimitRecoveryGuest = React.useMemo(() => guestWithoutOwnerMetadata
        ? { maySteer: hasWriteAccess, mayUseComputer: guestMayUseSessionComputer, sessionActive: session.active === true } : undefined,
    [guestMayUseSessionComputer, guestWithoutOwnerMetadata, hasWriteAccess, session.active]);
    const staleSessionRunnerMachineId = sessionRunnerRuntimeStatusMachineId;
    const staleSessionRunnerMetadata = React.useMemo(() => {
        const targetMachineId = typeof staleSessionRunnerMachineId === 'string'
            ? staleSessionRunnerMachineId.trim()
            : '';
        const fetchedState = sessionRunnerRuntimeStatus
            && sessionRunnerRuntimeStatus.serverId === sessionRouteServerId
            && sessionRunnerRuntimeStatus.sessionId === sessionId
            && sessionRunnerRuntimeStatus.machineId === targetMachineId
            ? sessionRunnerRuntimeStatus.state
            : null;
        if (!fetchedState) return ownerMetadata;
        return {
            ...(ownerMetadata ?? {}),
            [SESSION_RUNNER_RUNTIME_METADATA_KEY]: fetchedState,
        };
    }, [
        ownerMetadata,
        sessionId,
        sessionRouteServerId,
        sessionRunnerRuntimeStatus,
        staleSessionRunnerMachineId,
    ]);
    const staleSessionRunnerRuntimeState = React.useMemo(
        () => readStaleSessionRunnerRuntimeState({
            metadata: staleSessionRunnerMetadata,
            sessionActive: session.active,
            sessionId,
            machineId: staleSessionRunnerMachineId,
        }),
        [session.active, sessionId, staleSessionRunnerMachineId, staleSessionRunnerMetadata],
    );
    const [usageLimitRecoveryNowMs, setUsageLimitRecoveryNowMs] = React.useState(() => nowServerMs());
    const [usageLimitRecoveryOperationStatus, setUsageLimitRecoveryOperationStatus] = React.useState<Readonly<{
        issueFingerprint: string;
        status: UsageLimitRecoveryOperationStatus;
    }> | null>(null);
    const [usageLimitRecoveryPendingAction, setUsageLimitRecoveryPendingAction] = React.useState<SessionUsageLimitRecoveryActionKind | null>(null);
    const usageLimitRecoveryPendingActionRef = React.useRef(false);
    const usageLimitRecoveryActionsDisabled = usageLimitRecoveryPendingAction !== null;
    const handleUsageLimitRecoveryResumeNowRef = React.useRef<((opts?: { silent?: boolean }) => Promise<boolean>) | null>(null);
    const usageLimitRecoveryOperations = React.useMemo(() => readAgentSessionUsageLimitRecoveryOperations({
        agentId: resolveAgentIdFromFlavor(session.lastRuntimeIssue?.agentId) ?? lifecycleAgentId,
        metadata: usageLimitRecoveryMetadata,
        sessionActive: session.active === true,
        limitedAccount: session.lastRuntimeIssue?.usageLimit?.connectedService,
        currentAgentCapabilities: currentLifecycleAgentCapabilities,
    }), [currentLifecycleAgentCapabilities, lifecycleAgentId, session.active, session.lastRuntimeIssue?.agentId,
        session.lastRuntimeIssue?.usageLimit?.connectedService, usageLimitRecoveryMetadata]);
    const nativeRecoveryIssue = sessionRuntimeStatusSource.lastRuntimeIssue;
    const canCheckUsageLimitNow = scopedUsageLimitRecovery
        ? session.active === true && nativeRecoveryIssue != null
            && Boolean(usageLimitRecoveryState?.runtimeAuthRecoveryAttemptId
                && isPendingUsageLimitRecoveryStatus(usageLimitRecoveryState.status)
                && isSessionUsageLimitRecoveryForIssue(nativeRecoveryIssue, usageLimitRecoveryState))
        : usageLimitRecoveryOperations.includes('checkNow');
    const nativeResetCreditOperationSupported = usageLimitRecoveryOperations.includes('consumeResetCredit');
    const resetCreditMachineCustodianId = useServerScopedMachine(
        sessionRouteServerId,
        hasWriteAccess && ownsSession && nativeResetCreditOperationSupported
            ? controlMachineTarget?.machineId : null,
        machine => machine?.access?.custodian.accountId,
    );
    const hasInterruptedWorkToResume = session.active !== true;
    // The Session's provider usage (quota source, recovery credits, gauge) has one owner,
    // shared with the Session Companion; the composer consumes its result.
    const sessionProviderUsage = useSessionProviderUsage({
        session,
        accountLifetime: sessionAccountLifetime,
        serverId: sessionRouteServerId,
        agentId,
        activeModelId: providerModelSelection?.ref.modelId ?? modelMode,
    });
    const {
        quotaProfileIdentity: connectedServiceQuotaProfileIdentity,
        quotaProfileKey: connectedServiceQuotaProfileKey,
        quotaSnapshot: connectedServiceQuotaSnapshot,
        recoveryCredits: usageLimitRecoveryCredits,
        applyRecoveryCreditSnapshot,
    } = sessionProviderUsage;
    const quotaResetActionsSettings = useSetting('actionsSettingsV1');
    const quotaResetActionAvailable = resolveActionSurfaceAvailability({
        actionId: CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1, surface: 'ui', settings: quotaResetActionsSettings,
    }).available;
    const quotaResetMachineId = quotaResetActionAvailable && hasWriteAccess
        && connectedServiceQuotaProfileIdentity && connectedServiceQuotaProfileKey && usageLimitRecoveryCredits
        ? controlMachineTarget?.machineId : undefined;
    const quotaResetMachineIsShared = useServerScopedMachine(
        sessionRouteServerId, quotaResetMachineId, machine => machine?.isShared,
    );
    const connectedQuotaResetOffer = React.useMemo(() => quotaResetMachineId && usageLimitRecoveryCredits
        ? readSessionQuotaResetOffer(usageLimitRecoveryCredits, usageLimitRecoveryNowMs, {
            machineId: quotaResetMachineId, sessionId, isShared: quotaResetMachineIsShared,
        })
        : null, [quotaResetMachineId, quotaResetMachineIsShared, sessionId,
        usageLimitRecoveryCredits, usageLimitRecoveryNowMs]);
    const currentIssueAuth = resetCreditMachineCustodianId && nativeRecoveryIssue && usageLimitRecoveryState
        && isSessionUsageLimitRecoveryForIssue(nativeRecoveryIssue, usageLimitRecoveryState)
        && 'selectedAuth' in usageLimitRecoveryState ? usageLimitRecoveryState.selectedAuth.kind : null;
    const nativeResetCreditAuth = currentIssueAuth === null || currentIssueAuth === 'native';
    const nativeSessionBinding = sessionProviderUsage.usageAccount.status === 'not_connected'
        // Retained native Sessions may lack a binding. Only use recovery evidence for this exact issue.
        || (sessionProviderUsage.usageAccount.status === 'unknown'
            && ownerMetadata?.connectedServices == null && currentIssueAuth === 'native');
    const canConsumeRuntimeResetCredit = resetCreditMachineCustodianId !== undefined
        && resetCreditMachineCustodianId === sessionAccountScope?.accountId
        && nativeResetCreditAuth && nativeSessionBinding;
    const [presentedAccountUsageReset, setPresentedAccountUsageReset] = React.useState<Readonly<{
        caller: typeof sessionViewCaller;
        profileKey: string;
        machineId: string;
        previousObservationAtMs: number | null;
        outcome: UnconfirmedAccountUsageReset;
    }> | null>(null);
    const lastConnectedQuotaObservationAtMs = connectedServiceQuotaSnapshot?.fetchedAt ?? null;
    const newestConnectedQuotaObservationAtMs = React.useRef(lastConnectedQuotaObservationAtMs);
    React.useLayoutEffect(() => { newestConnectedQuotaObservationAtMs.current = lastConnectedQuotaObservationAtMs; }, [lastConnectedQuotaObservationAtMs]);
    const currentAccountUsageReset = presentedAccountUsageReset?.caller === sessionViewCaller
        && presentedAccountUsageReset.profileKey === connectedServiceQuotaProfileKey ? presentedAccountUsageReset : null;
    const accountUsageResetQuotaUpdated = currentAccountUsageReset !== null && hasNewRecoveryCreditObservation(
        readFreshRecoveryCreditObservationTime({
            ...presentConnectedServiceQuotaFreshness(connectedServiceQuotaSnapshot, Date.now()),
            recoveryCredits: connectedServiceQuotaSnapshot?.recoveryCredits,
        }),
        currentAccountUsageReset.previousObservationAtMs,
    );
    const accountUsageResetOutcome = accountUsageResetQuotaUpdated ? null : currentAccountUsageReset?.outcome ?? null;
    const accountUsageResetUnconfirmed = accountUsageResetOutcome !== null;
    React.useEffect(() => {
        if (accountUsageResetQuotaUpdated) setPresentedAccountUsageReset(null);
    }, [accountUsageResetQuotaUpdated]);
    const [accountUsageResetWait, setAccountUsageResetWait] = React.useState<Readonly<{
        caller: typeof sessionViewCaller;
        controller: AbortController;
    }> | null>(null);
    const activeAccountUsageResetWait = accountUsageResetWait?.caller === sessionViewCaller ? accountUsageResetWait : null;
    const accountUsageResetWaiting = activeAccountUsageResetWait !== null;
    const canConsumeSessionResetCredit = !accountUsageResetUnconfirmed
        && (canConsumeRuntimeResetCredit || connectedQuotaResetOffer !== null);
    // Runtime facts come from the live runtime source: the shell Session keeps its identity across a turn's activity.
    const baseUsageLimitRecoveryPresentation = React.useMemo(() => buildSessionUsageLimitRecoveryPresentation({
        machineReachable: isMachineReachable,
        featureEnabled: usageLimitRecoveryFeatureEnabled,
        lastRuntimeIssue: sessionRuntimeStatusSource.lastRuntimeIssue ?? null,
        latestTurnStatus: sessionRuntimeStatusSource.latestTurnStatus ?? null,
        recoveryState: usageLimitRecoveryState,
        operationStatus: null,
        checkNowSupported: canCheckUsageLimitNow,
        canConsumeResetCredit: canConsumeSessionResetCredit,
        guest: usageLimitRecoveryGuest,
        keepsNoWait: scopedUsageLimitRecovery,
        recoveryCredits: usageLimitRecoveryCredits,
        runtimeWorking: sessionStatus.state === 'thinking',
        hasActivityAfterRuntimeIssue: sessionRuntimeStatusSource.hasActivityAfterRuntimeIssue,
        intentionalRestartSourceEvents,
        hasInterruptedWorkToResume,
        nowMs: usageLimitRecoveryNowMs,
        settings: usageLimitRecoverySettings,
        translate: translateUsageLimitRecoveryPresentationKey,
    }), [
        isMachineReachable,
        sessionRuntimeStatusSource.lastRuntimeIssue,
        sessionRuntimeStatusSource.latestTurnStatus,
        sessionRuntimeStatusSource.latestTurnStatusObservedAt,
        sessionRuntimeStatusSource.hasActivityAfterRuntimeIssue,
        intentionalRestartSourceEvents,
        sessionStatus.state,
        hasInterruptedWorkToResume,
        canCheckUsageLimitNow,
        canConsumeSessionResetCredit,
        usageLimitRecoveryFeatureEnabled,
        usageLimitRecoveryNowMs,
        usageLimitRecoveryCredits,
        usageLimitRecoverySettings,
        usageLimitRecoveryGuest,
        scopedUsageLimitRecovery,
        usageLimitRecoveryState,
    ]);
    const activeUsageLimitRecoveryOperationStatus = usageLimitRecoveryOperationStatus
        && baseUsageLimitRecoveryPresentation?.issueFingerprint === usageLimitRecoveryOperationStatus.issueFingerprint
        ? usageLimitRecoveryOperationStatus.status
        : null;
    const usageLimitRecoveryPresentation = React.useMemo(() => buildSessionUsageLimitRecoveryPresentation({
        machineReachable: isMachineReachable,
        featureEnabled: usageLimitRecoveryFeatureEnabled,
        lastRuntimeIssue: sessionRuntimeStatusSource.lastRuntimeIssue ?? null,
        latestTurnStatus: sessionRuntimeStatusSource.latestTurnStatus ?? null,
        recoveryState: usageLimitRecoveryState,
        operationStatus: activeUsageLimitRecoveryOperationStatus,
        checkNowSupported: canCheckUsageLimitNow,
        canConsumeResetCredit: canConsumeSessionResetCredit,
        guest: usageLimitRecoveryGuest,
        keepsNoWait: scopedUsageLimitRecovery,
        recoveryCredits: usageLimitRecoveryCredits,
        runtimeWorking: sessionStatus.state === 'thinking',
        hasActivityAfterRuntimeIssue: sessionRuntimeStatusSource.hasActivityAfterRuntimeIssue,
        intentionalRestartSourceEvents,
        hasInterruptedWorkToResume,
        nowMs: usageLimitRecoveryNowMs,
        settings: usageLimitRecoverySettings,
        translate: translateUsageLimitRecoveryPresentationKey,
    }), [
        isMachineReachable,
        activeUsageLimitRecoveryOperationStatus,
        sessionRuntimeStatusSource.lastRuntimeIssue,
        sessionRuntimeStatusSource.latestTurnStatus,
        sessionRuntimeStatusSource.latestTurnStatusObservedAt,
        sessionRuntimeStatusSource.hasActivityAfterRuntimeIssue,
        intentionalRestartSourceEvents,
        sessionStatus.state,
        hasInterruptedWorkToResume,
        canCheckUsageLimitNow,
        canConsumeSessionResetCredit,
        usageLimitRecoveryFeatureEnabled,
        usageLimitRecoveryNowMs,
        usageLimitRecoveryCredits,
        usageLimitRecoverySettings,
        usageLimitRecoveryGuest,
        scopedUsageLimitRecovery,
        usageLimitRecoveryState,
    ]);
    const usageLimitRecoveryResetAtMs = usageLimitRecoveryPresentation?.banner.resetAtMs ?? null;
    React.useEffect(() => {
        const refreshNow = () => setUsageLimitRecoveryNowMs(nowServerMs());
        refreshNow();

        if (usageLimitRecoveryResetAtMs === null) return;
        const delayMs = usageLimitRecoveryResetAtMs - nowServerMs();
        if (delayMs <= 0 || delayMs > MAX_USAGE_LIMIT_RECOVERY_READY_TIMER_MS) return;

        const timer = setTimeout(refreshNow, delayMs);
        return () => {
            clearTimeout(timer);
        };
    }, [sessionId, usageLimitRecoveryResetAtMs]);
    // The lead's own limit card names its helpers; without one they are named on the message field, also after a reload.
    const [usageLimitResultShown, setUsageLimitResultShown] = React.useState(false);
    const helpersAtLimitNote = React.useMemo(() => {
        if (usageLimitRecoveryPresentation !== null || usageLimitResultShown || handingOver || !sessionRouteServerId) return undefined;
        const helpers = workProjection?.sessions.filter(isUsageLimitedWorkItem) ?? [];
        return helpers.length > 0 ? <UsageLimitHelpersNote helpers={helpers} serverId={sessionRouteServerId} /> : undefined;
    }, [handingOver, sessionRouteServerId, usageLimitRecoveryPresentation, usageLimitResultShown, workProjection?.sessions]);
    const visibleUsageLimitRecoveryPresentation = usageLimitRecoveryBanner.collapsed || handingOver || usageLimitResultShown
        ? null
        : usageLimitRecoveryPresentation;
    const nativeResetCreditOffered = canConsumeRuntimeResetCredit
        && usageLimitRecoveryPresentation?.banner.secondaryActions.some(action => action.kind === 'consume_reset_credit') === true;
    const canManageSessionMachine = canManageMachine(sessionMachineRecord);
    const staleSessionRunnerBasePresentation = React.useMemo(() => (
        staleSessionRunnerRuntimeState
            ? buildStaleSessionRunnerNoticePresentation({
                runtimeState: staleSessionRunnerRuntimeState,
                operationStatus: null,
                translate: tLoose,
                canManageMachine: canManageSessionMachine,
            })
            : null
    ), [canManageSessionMachine, staleSessionRunnerRuntimeState]);
    const staleSessionRunnerFingerprint = staleSessionRunnerBasePresentation?.fingerprint ?? null;
    const staleSessionRunnerNoticeResolved = Boolean(
        resolvedStaleSessionRunnerFingerprint
        && resolvedStaleSessionRunnerFingerprint === staleSessionRunnerFingerprint
    );
    React.useEffect(() => {
        if (!resolvedStaleSessionRunnerFingerprint) return;
        if (resolvedStaleSessionRunnerFingerprint === staleSessionRunnerFingerprint) return;
        setResolvedStaleSessionRunnerFingerprint(null);
    }, [resolvedStaleSessionRunnerFingerprint, staleSessionRunnerFingerprint]);
    const activeStaleSessionRunnerOperationStatus = staleSessionRunnerOperationStatus
        && staleSessionRunnerOperationStatus.fingerprint === staleSessionRunnerFingerprint
        ? staleSessionRunnerOperationStatus.status
        : null;
    const staleSessionRunnerPresentation = React.useMemo(() => (
        staleSessionRunnerRuntimeState && !staleSessionRunnerNoticeResolved
            ? buildStaleSessionRunnerNoticePresentation({
                runtimeState: staleSessionRunnerRuntimeState,
                operationStatus: activeStaleSessionRunnerOperationStatus,
                translate: tLoose,
                canManageMachine: canManageSessionMachine,
            })
            : null
    ), [
        activeStaleSessionRunnerOperationStatus,
        canManageSessionMachine,
        staleSessionRunnerNoticeResolved,
        staleSessionRunnerRuntimeState,
    ]);
    // The notice speaks while its Restart can be pressed, and for the person's own press until that settles.
    // Session Info says the rest.
    const offeredStaleSessionRunnerPresentation = staleSessionRunnerPresentation !== null
        && (activeStaleSessionRunnerOperationStatus !== null
            || (hasWriteAccess && !staleSessionRunnerPresentation.banner.disabled))
        ? staleSessionRunnerPresentation
        : null;
    const visibleStaleSessionRunnerPresentation = staleSessionRunnerBanner.collapsed
        ? null
        : offeredStaleSessionRunnerPresentation;
    const staleSessionRunnerBadges = React.useMemo<ReadonlyArray<AgentInputStatusBadge>>(() => {
        if (!offeredStaleSessionRunnerPresentation) return [];
        const badge = buildCollapsedComposerBannerBadge({
            collapsed: staleSessionRunnerBanner.collapsed,
            statusLabel: offeredStaleSessionRunnerPresentation.statusBadge.label,
            expandHint: t('session.staleRunner.actions.showBanner'),
            badge: {
                ...offeredStaleSessionRunnerPresentation.statusBadge,
                icon: (tint) => <Icon name="arrow-clockwise" size={14} color={tint} />,
                onPress: staleSessionRunnerBanner.toggle,
            },
        });
        return badge ? [badge] : [];
    }, [
        staleSessionRunnerBanner.collapsed,
        staleSessionRunnerBanner.toggle,
        offeredStaleSessionRunnerPresentation,
        t,
    ]);
    const machineCliVersion = sessionMachineRecord?.metadata?.happyCliVersion;
    const sessionCliVersion = staleSessionRunnerPresentation === null ? ownerMetadata?.version : undefined;
    const cliVersionMachineLabel = sessionMachineRecord ? getMachineSentenceName(sessionMachineRecord) : ownerMetadata?.host;
    const cliVersionNotice = React.useMemo(() => resolveSessionCliVersionNotice({
        version: sessionCliVersion,
        machineVersion: machineCliVersion,
        machineLabel: cliVersionMachineLabel,
    }), [cliVersionMachineLabel, machineCliVersion, sessionCliVersion]);
    const cliVersionBanner = useComposerBannerCollapse('cliVersionOutdated');
    const writeCliUpdateCommand = useClipboardWrite(sessionRouteServerId || null, { enabled: cliVersionNotice !== null && !cliVersionBanner.collapsed });
    const cliVersionBadges = React.useMemo<ReadonlyArray<AgentInputStatusBadge>>(() => (cliVersionNotice ? [{
        key: 'cli-version-outdated',
        testID: 'session-cliVersion-status-badge',
        label: cliVersionNotice.title,
        accessibilityState: { expanded: !cliVersionBanner.collapsed },
        tone: 'warning',
        icon: (tint) => <Icon name="arrow-clockwise" size={14} color={tint} />,
        onPress: cliVersionBanner.toggle,
    }] : []), [cliVersionBanner.collapsed, cliVersionBanner.toggle, cliVersionNotice]);
    const usageLimitRecoveryBadges = React.useMemo<ReadonlyArray<AgentInputStatusBadge>>(() => {
        if (!usageLimitRecoveryPresentation) return [];
        const badge = buildCollapsedComposerBannerBadge({
            collapsed: usageLimitRecoveryBanner.collapsed,
            statusLabel: usageLimitRecoveryPresentation.statusBadge.label,
            expandHint: t('session.usageLimitRecovery.actions.showBanner'),
            badge: {
                ...usageLimitRecoveryPresentation.statusBadge,
                icon: (tint) => <Icon name="clock" size={14} color={tint} />,
                onPress: usageLimitRecoveryBanner.toggle,
            },
        });
        return badge ? [badge] : [];
    }, [
        t,
        usageLimitRecoveryBanner.collapsed,
        usageLimitRecoveryBanner.toggle,
        usageLimitRecoveryPresentation,
    ]);
    const {
        gauge: providerUsageGauge,
        quotaReadFailed: providerUsageQuotaReadFailed,
        retryQuotaRead: providerUsageRetryQuotaRead,
        gaugeQuotaSnapshot: providerUsageConnectedServiceQuotaSnapshot,
        gaugeQuotaProfileIdentity: providerUsageConnectedServiceQuotaProfileRef,
    } = sessionProviderUsage;
    React.useEffect(() => {
        if (shouldRetainSessionActivityStatusBadge({
            activeStatusBadgeKey,
            hasPrimaryWorkStateItem: Boolean(primaryWorkStateItem),
            canShowEmptyGoalControls: canEditSessionGoals,
            hasActiveWorkflowRuns: sessionWorkflowActivity.activeRuns.length > 0,
            // Without this the popover the person just opened on a managed-only
            // Session closed under them on the next render.
            hasManagedWorkflowRuns: sessionManagedWorkflowSignal.activeCount > 0
                || sessionManagedWorkflowSignal.attentionCount > 0,
            hasWorkOverview,
        })) return;
        if (usageLimitRecoveryPresentation && activeStatusBadgeKey === SESSION_USAGE_LIMIT_RECOVERY_BADGE_KEY) return;
        if (staleSessionRunnerPresentation && activeStatusBadgeKey === STALE_SESSION_RUNNER_STATUS_BADGE_KEY) return;
        setActiveStatusBadgeKey(null);
    }, [
        activeStatusBadgeKey,
        canEditSessionGoals,
        hasWorkOverview,
        primaryWorkStateItem,
        sessionManagedWorkflowSignal,
        sessionWorkflowActivity.activeRuns.length,
        staleSessionRunnerPresentation,
        usageLimitRecoveryPresentation,
    ]);
    const openResumeReplacementAgentSetup = useEventCallback((replacement: ResumeReplacementContinuation, fallbackHref: string,
        accountLifetime: NonNullable<typeof sessionAccountLifetime>) => {
        const target = resolveSessionActionDefaultTarget(sessionActionDefaultBackend);
        if (!accountLifetime?.isCurrent()
            || accountLifetime.scope.serverId !== sessionRouteServerId) return;
        if (!target) {
            router.push(admitInternalRouteHref(fallbackHref));
            return;
        }
        fireAndForget((async () => {
            try {
                await refreshMachineAgents({
                    serverId: accountLifetime.scope.serverId,
                    machineId: replacement.machineId,
                    accountLifetime,
                    target,
                    force: true,
                    signal: sessionViewCaller.signal,
                });
            } catch {
                if (accountLifetime.isCurrent() && composerPresentationMountedRef.current) {
                    router.push(admitInternalRouteHref(fallbackHref));
                }
                return;
            }
            if (!accountLifetime.isCurrent() || !composerPresentationMountedRef.current) return;
            const agent = findMachineAgentInventoryItemForTargetV1(
                readMachineAgentsForScope(accountLifetime, replacement.machineId).agents,
                target,
            );
            if (!agent) {
                router.push(admitInternalRouteHref(fallbackHref));
                return;
            }
            const replacementMachine = storage.getState().machineListByServerId[accountLifetime.scope.serverId]
                ?.find(machine => machine.id === replacement.machineId) ?? null;
            showAgentSetupSheet({
                agent,
                serverId: accountLifetime.scope.serverId,
                machineId: replacement.machineId,
                machineName: getMachineSentenceName(replacementMachine),
            });
        })(), { tag: 'SessionComposer.openReplacementAgentSetup' });
    });
    const presentResumeReplacementAgentRefusal = useEventCallback((replacement: ResumeReplacementContinuation, code: unknown,
        agentTitle: string = currentAgentLabel,
        failureCause?: Parameters<typeof presentMachineAgentStartRefusal>[0]['failureCause']): boolean => {
        const accountLifetime = sessionAccountLifetime;
        if (!accountLifetime?.isCurrent()
            || accountLifetime.scope.serverId !== sessionRouteServerId || embedded?.navigation === 'none') return false;
        const replacementMachine = sessionRouteServerId
            ? storage.getState().machineListByServerId[sessionRouteServerId]?.find(machine => machine.id === replacement.machineId) ?? null
            : null;
        return presentMachineAgentStartRefusal({
            code,
            failureCause,
            agentId: sessionActionDefaultBackend?.displayAgentType,
            agentTitle,
            machineName: getMachineSentenceName(replacementMachine),
            setupTarget: { machineId: replacement.machineId, serverId: sessionRouteServerId },
            openSetup: (href) => code === SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING
                ? openResumeReplacementAgentSetup(replacement, href, accountLifetime)
                : router.push(admitInternalRouteHref(href)),
        });
    });
    const presentMachineAgentRefusal = useEventCallback((code: unknown, targetMachineId: string | null,
        agentTitle: string = currentAgentLabel,
        failureCause?: Parameters<typeof presentMachineAgentStartRefusal>[0]['failureCause']): boolean => presentMachineAgentStartRefusal({
        code,
        failureCause,
        agentId: resolveSessionActionDefaultBackend({ session })?.displayAgentType,
        agentTitle,
        machineName: getMachineSentenceName(sessionMachineRecord),
        // A Machine this person cannot open, or a frame without app routes, has nowhere to lead.
        setupTarget: targetMachineId && sessionMachineRecord && embedded?.navigation !== 'none'
            ? { machineId: targetMachineId, serverId: sessionRouteServerId }
            : null,
        openSetup: (href) => router.push(admitInternalRouteHref(href)),
    }));
    const handleStaleSessionRunnerRestart = React.useCallback(async () => {
        // This operation keeps the presentation it started under: a later show must not revive it.
        const callerSignal = sessionViewCaller.signal;
        if (callerSignal.aborted) return;
        if (!hasWriteAccess) {
            Modal.alert(t('common.error'), t('session.sharing.noEditPermission'));
            return;
        }
        if (!staleSessionRunnerRuntimeState || !staleSessionRunnerPresentation) return;
        setStaleSessionRunnerOperationStatus({
            fingerprint: staleSessionRunnerPresentation.fingerprint,
            status: { kind: 'pending' },
        });
        let actionResult: ActionExecuteResult;
        try {
            actionResult = await actionExecutor.execute('session.runtime.refresh', {
                sessionId, machineId: staleSessionRunnerRuntimeState.machineId ?? '',
            }, { surface: 'ui', defaultSessionId: sessionId, serverId: sessionRouteServerId,
                signal: callerSignal });
        } catch (error) {
            if (callerSignal.aborted) return;
            throw error;
        }
        if (callerSignal.aborted) return;
        if (!actionResult.ok) {
            setStaleSessionRunnerOperationStatus(null);
            if (actionResult.errorCode !== 'cancelled') alertComposerActionResultFailure(actionResult);
            return;
        }
        const result = RestartSessionRunnerResultV1Schema.parse(actionResult.result);
        if (result.status === 'restarted' || result.status === 'already_current') {
            // Resolving the issue removes the banner on its own. Collapse is a remembered user
            // preference per banner kind, so a successful restart must not silently re-expand it.
            setResolvedStaleSessionRunnerFingerprint(staleSessionRunnerPresentation.fingerprint);
            setStaleSessionRunnerOperationStatus(null);
            onSessionRunnerRuntimeStatusInvalidated();
            return;
        }
        if (presentMachineAgentRefusal(result.diagnostics?.errorCode, staleSessionRunnerRuntimeState.machineId ?? null)) {
            setStaleSessionRunnerOperationStatus(null);
            return;
        }
        setStaleSessionRunnerOperationStatus({
            fingerprint: staleSessionRunnerPresentation.fingerprint,
            status: { kind: 'result', result },
        });
    }, [
        actionExecutor,
        hasWriteAccess,
        onSessionRunnerRuntimeStatusInvalidated,
        presentMachineAgentRefusal,
        sessionRouteServerId,
        sessionViewCaller,
        sessionId,
        staleSessionRunnerPresentation,
        staleSessionRunnerRuntimeState,
    ]);
    const markCurrentUsageLimitRecoveryOperationStatus = React.useCallback((status: UsageLimitRecoveryOperationStatus) => {
        if (!usageLimitRecoveryPresentation) return;
        setUsageLimitRecoveryOperationStatus({
            issueFingerprint: usageLimitRecoveryPresentation.issueFingerprint,
            status,
        });
    }, [usageLimitRecoveryPresentation]);
    const applyUsageLimitRecoveryOperationStatus = React.useCallback((result: SessionUsageLimitRecoveryOperationResult): boolean => {
        const status = resolveSessionUsageLimitRecoveryOperationStatus(result.status);
        if (!status) return false;
        markCurrentUsageLimitRecoveryOperationStatus(status);
        return true;
    }, [markCurrentUsageLimitRecoveryOperationStatus]);
    const executeRecoveryAction = resumeActions.execute;
    const executeUsageLimitRecoveryAction = React.useCallback(async (
        actionId: 'session.usageLimit.checkNow' | 'session.usageLimit.waitResume.enable'
            | 'session.usageLimit.waitResume.cancel' | 'session.usageLimit.consumeResetCredit',
        input: unknown,
    ): Promise<SessionUsageLimitRecoveryOperationResult> => {
        const execution = await executeRecoveryAction(actionId, input, { defaultSessionId: sessionId, signal: sessionViewCaller.signal });
        const failure = !execution.ok ? SessionUsageLimitRecoveryOperationResultV1Schema.safeParse(execution.details) : null;
        return normalizeSessionUsageLimitRecoveryOperationResultV1(execution.ok ? execution.result
            : failure?.success ? failure.data : execution, { sessionId });
    }, [executeRecoveryAction, sessionId, sessionViewCaller]);
    const consumeConnectedServiceRecoveryCreditForProfile = React.useCallback(async (params: Readonly<{
        profileRef: Readonly<{ serviceId: string; profileId: string }>;
        profileKey: string;
        offer: SessionQuotaResetOffer;
        snapshotFetchedAtMs: number | null;
    }>): Promise<boolean> => {
        if (accountUsageResetUnconfirmed || accountUsageResetWaiting) return false;
        // This operation keeps the presentation it started under: a later show must not revive it.
        const callerSignal = sessionViewCaller.signal;
        const serviceId = ConnectedServiceIdSchema.safeParse(params.profileRef.serviceId);
        if (!serviceId.success) {
            await Modal.alert(t('common.error'), t('errors.operationFailed'));
            return false;
        }

        const waiter = new AbortController();
        const cancellation = mergeAbortSignals([callerSignal, waiter.signal]);
        setAccountUsageResetWait({ caller: sessionViewCaller, controller: waiter });
        const execution = await executeRecoveryAction(CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1, {
            ...params.offer,
            serviceId: serviceId.data,
            profileId: params.profileRef.profileId,
            sourceSnapshotFetchedAtMs: params.snapshotFetchedAtMs,
        }, { defaultSessionId: sessionId, signal: cancellation.signal }).finally(() => {
            cancellation.dispose();
            setAccountUsageResetWait(current => current?.controller === waiter ? null : current);
        });
        if (callerSignal.aborted) return false;
        const { outcome, failure, result } = readConnectedServiceQuotaRecoveryCreditActionPresentation(execution);
        setPresentedAccountUsageReset(outcome?.kind === 'unknown' ? {
            caller: sessionViewCaller, profileKey: params.profileKey, machineId: params.offer.machineId,
            previousObservationAtMs: newestConnectedQuotaObservationAtMs.current, outcome,
        } : null);
        if (outcome?.kind === 'unknown') return false;
        if (outcome?.kind === 'used') {
            applyRecoveryCreditSnapshot(params.profileKey, result?.ok ? result.snapshot ?? null : null);
            return true;
        }
        if (failure) {
            if (waiter.signal.aborted && (failure.effectAttempted === false || failure.errorCode === 'cancelled'
                || failure.errorCode === 'action_account_scope_changed')) return false;
            await Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(failure, t('errors.operationFailed')));
            return false;
        }
        if (!result?.ok) {
            await Modal.alert(t('common.error'), t('errors.operationFailed'));
            return false;
        }
        const noticeKey = resolveConnectedServiceQuotaRecoveryCreditReceiptNoticeKey(result.receipt.status);
        if (noticeKey) await Modal.alert(t('common.info'), t(noticeKey));
        applyRecoveryCreditSnapshot(params.profileKey, result.snapshot ?? null);
        return true;
    }, [
        accountUsageResetUnconfirmed,
        accountUsageResetWaiting,
        applyRecoveryCreditSnapshot,
        sessionId,
        sessionViewCaller,
        executeRecoveryAction,
        t,
    ]);
    const handleUsageLimitRecoveryAction = React.useCallback(async (kind: SessionUsageLimitRecoveryActionKind) => {
        // This operation keeps the presentation it started under: a later show must not revive it.
        const callerSignal = sessionViewCaller.signal;
        if (!usageLimitRecoveryPresentation) return;
        if (usageLimitRecoveryPendingActionRef.current) return;
        if (kind === 'consume_reset_credit' && connectedQuotaResetOffer === null
            && !nativeResetCreditOffered) return;
        const showUsageLimitRecoveryOperationFailure = async (
            result: SessionUsageLimitRecoveryOperationFailureResult,
        ): Promise<void> => {
            if (callerSignal.aborted) return;
            const profileActionRoute = readUsageLimitRecoveryDiagnosticProfileActionRoute(
                result,
            );
            const alert = buildSessionUsageLimitRecoveryOperationFailureAlert({
                result,
                fallbackMessage: formatUsageLimitRecoveryOperationError(result, kind),
                translate: t,
                onManagePool: sessionAccountScope && areServerAccountScopesEqual(sessionAccountScope, getActiveServerAccountScope()) ? poolId => {
                    if (sessionAccountLifetime?.isCurrent() && areServerAccountScopesEqual(sessionAccountScope, getActiveServerAccountScope())) {
                        router.push(buildMultiProviderPoolSettingsRoute(poolId) as never);
                    }
                } : undefined,
                actions: {
                    retry: () => {
                        void handleUsageLimitRecoveryAction(kind);
                    },
                    openConnectedAccounts: () => {
                        router.push(admitInternalRouteHref('/settings/connected-services'));
                    },
                    reconnectProfile: () => {
                        if (profileActionRoute) {
                            router.push(admitInternalRouteHref(profileActionRoute));
                            return;
                        }
                        router.push(admitInternalRouteHref('/settings/connected-services'));
                    },
                    enableStateSharing: () => {
                        router.push(admitInternalRouteHref('/settings/connected-services/provider-state-sharing'));
                    },
                    dismiss: () => {},
                },
            });
            await Modal.alert(alert.title, alert.body, alert.buttons);
        };
        // How the Session resumes is its owner's choice: a guest's check leaves the wait's own.
        const ownResumePromptMode = usageLimitRecoveryGuest ? {}
            : { resumePromptMode: usageLimitRecoverySettings.resumePromptMode ?? 'standard' };
        const saveAutomaticWait = (wait: boolean) => {
            const anchor = SESSION_PROVIDER_LIMITS_SETTINGS.settings.usageLimitRecoveryPreference.anchor;
            const value = chooseUsageLimitRecoveryWaitPreference(usageLimitRecoverySettings.preference, wait);
            const operation = { defaultSessionId: sessionId, signal: callerSignal };
            return value === undefined
                ? executeRecoveryAction('settings.reset', { anchor }, operation)
                : executeRecoveryAction('settings.set', { anchor, value }, operation);
        };
        usageLimitRecoveryPendingActionRef.current = true;
        setUsageLimitRecoveryPendingAction(kind);
        try {
            if (isSessionUsageLimitRecoveryCheckingOperationAction(kind)) {
                markCurrentUsageLimitRecoveryOperationStatus('checking');
            }
            if (kind === 'resume_now') {
                if (canCheckUsageLimitNow) {
                    const result = await executeUsageLimitRecoveryAction('session.usageLimit.checkNow', {
                        sessionId,
                        ...(session.lastRuntimeIssue?.agentId ? { agentId: session.lastRuntimeIssue.agentId } : {}),
                        ...ownResumePromptMode,
                    });
                    if (!result.ok) {
                        setUsageLimitRecoveryOperationStatus(null);
                        if (!applyUsageLimitRecoveryOperationStatus(result)) await showUsageLimitRecoveryOperationFailure(result);
                        return;
                    }
                    if (resolveSessionUsageLimitRecoveryOperationStatus(result.status) === 'ready') {
                        await handleReadyUsageLimitRecoveryResult({
                            sessionActive: session.active === true,
                            resumeInactiveSession: async () => (
                                await handleUsageLimitRecoveryResumeNowRef.current?.({ silent: true }) === true
                            ),
                            markReady: () => markCurrentUsageLimitRecoveryOperationStatus('ready'),
                        });
                        return;
                    }
                    if (!applyUsageLimitRecoveryOperationStatus(result)) setUsageLimitRecoveryOperationStatus(null);
                    return;
                }

                const resumed = await handleUsageLimitRecoveryResumeNowRef.current?.({ silent: false });
                if (resumed) {
                    markCurrentUsageLimitRecoveryOperationStatus('waiting');
                } else {
                    setUsageLimitRecoveryOperationStatus(null);
                }
                return;
            }
            if (kind === 'remember') {
                const result = await executeUsageLimitRecoveryAction('session.usageLimit.waitResume.enable', {
                    sessionId,
                    issueFingerprint: usageLimitRecoveryPresentation.issueFingerprint,
                    resumePromptMode: usageLimitRecoverySettings.resumePromptMode ?? 'standard',
                });
                if (!result.ok) {
                    setUsageLimitRecoveryOperationStatus(null);
                    if (!applyUsageLimitRecoveryOperationStatus(result)) await showUsageLimitRecoveryOperationFailure(result);
                } else {
                    const saved = await saveAutomaticWait(true);
                    if (!saved.ok) await showUsageLimitRecoveryOperationFailure(saved);
                    if (!applyUsageLimitRecoveryOperationStatus(result)) setUsageLimitRecoveryOperationStatus(null);
                }
                return;
            }
            if (kind === 'forget') {
                const result = await executeUsageLimitRecoveryAction('session.usageLimit.waitResume.cancel', {
                    sessionId,
                    issueFingerprint: usageLimitRecoveryPresentation.issueFingerprint,
                    armedAtMs: usageLimitRecoveryPresentation.armedAtMs,
                    ...(usageLimitRecoveryPresentation.runtimeAuthRecoveryAttemptId
                        ? { runtimeAuthRecoveryAttemptId: usageLimitRecoveryPresentation.runtimeAuthRecoveryAttemptId }
                        : {}),
                });
                if (!result.ok) {
                    setUsageLimitRecoveryOperationStatus(null);
                    if (!applyUsageLimitRecoveryOperationStatus(result)) await showUsageLimitRecoveryOperationFailure(result);
                    return;
                }
                const saved = await saveAutomaticWait(false);
                if (!saved.ok) {
                    setUsageLimitRecoveryOperationStatus(null);
                    await showUsageLimitRecoveryOperationFailure(saved);
                    return;
                }
                if (!applyUsageLimitRecoveryOperationStatus(result)) setUsageLimitRecoveryOperationStatus(null);
                return;
            }

            if (kind === 'consume_reset_credit' && connectedQuotaResetOffer && connectedServiceQuotaProfileIdentity && connectedServiceQuotaProfileKey) {
                await consumeConnectedServiceRecoveryCreditForProfile({
                    profileRef: connectedServiceQuotaProfileIdentity,
                    profileKey: connectedServiceQuotaProfileKey,
                    offer: connectedQuotaResetOffer,
                    snapshotFetchedAtMs: connectedServiceQuotaSnapshot?.fetchedAt ?? null,
                });
                return;
            }

            const result = kind === 'cancel'
                ? await executeUsageLimitRecoveryAction('session.usageLimit.waitResume.cancel', {
                    sessionId,
                    issueFingerprint: usageLimitRecoveryPresentation.issueFingerprint,
                    armedAtMs: usageLimitRecoveryPresentation.armedAtMs,
                    ...(usageLimitRecoveryPresentation.runtimeAuthRecoveryAttemptId
                        ? { runtimeAuthRecoveryAttemptId: usageLimitRecoveryPresentation.runtimeAuthRecoveryAttemptId }
                        : {}),
                })
                : kind === 'consume_reset_credit'
                    ? await executeUsageLimitRecoveryAction('session.usageLimit.consumeResetCredit', {
                        sessionId,
                        ...(nativeRecoveryIssue?.agentId ? { agentId: nativeRecoveryIssue.agentId } : {}),
                        issueFingerprint: usageLimitRecoveryPresentation.issueFingerprint,
                    })
                    : isUsageLimitRecoverySwitchAction(kind)
                        ? await executeUsageLimitRecoveryAction('session.usageLimit.checkNow', {
                            sessionId, operation: 'switch_account_now',
                            ...(session.lastRuntimeIssue?.agentId ? { agentId: session.lastRuntimeIssue.agentId } : {}),
                        })
                        : isSessionUsageLimitRecoveryCheckNowAction(kind)
                            ? await executeUsageLimitRecoveryAction('session.usageLimit.checkNow', {
                                sessionId,
                                ...(session.lastRuntimeIssue?.agentId ? { agentId: session.lastRuntimeIssue.agentId } : {}),
                                ...ownResumePromptMode,
                            })
                            : await executeUsageLimitRecoveryAction('session.usageLimit.waitResume.enable', {
                                sessionId,
                                issueFingerprint: usageLimitRecoveryPresentation.issueFingerprint,
                                resumePromptMode: usageLimitRecoverySettings.resumePromptMode ?? 'standard',
                            });
            if (!result.ok) {
                setUsageLimitRecoveryOperationStatus(null);
                if (!applyUsageLimitRecoveryOperationStatus(result) || result.multiProviderPoolRecoveryV1) {
                    await showUsageLimitRecoveryOperationFailure(result);
                }
                return;
            }
            if (usageLimitRecoveryPresentation.banner.temporaryThrottle) {
                // Dispatch/cancellation acknowledgements do not prove provider recovery.
                setUsageLimitRecoveryOperationStatus(null);
            } else if (!applyUsageLimitRecoveryOperationStatus(result)) setUsageLimitRecoveryOperationStatus(null);
            const lifecycleFailure = readSessionUsageLimitRecoveryLifecycleFailure(result);
            if (lifecycleFailure) await showUsageLimitRecoveryOperationFailure(lifecycleFailure);
            else if (kind === 'consume_reset_credit' && isResetCreditNotUsed(result)) {
                await Modal.alert(t('session.usageLimitRecovery.actions.consumeResetCredit'), t('session.usageLimitRecovery.resetCreditNotUsed'));
            }
        } finally {
            setUsageLimitRecoveryOperationStatus((current) => current?.status === 'checking' ? null : current);
            usageLimitRecoveryPendingActionRef.current = false;
            setUsageLimitRecoveryPendingAction(null);
        }
    }, [
        markCurrentUsageLimitRecoveryOperationStatus,
        applyUsageLimitRecoveryOperationStatus,
        connectedQuotaResetOffer,
        connectedServiceQuotaProfileKey,
        connectedServiceQuotaProfileIdentity,
        connectedServiceQuotaSnapshot?.fetchedAt,
        consumeConnectedServiceRecoveryCreditForProfile,
        nativeRecoveryIssue?.agentId,
        nativeResetCreditOffered,
        session.active,
        session.lastRuntimeIssue?.agentId,
        sessionId,
        executeRecoveryAction,
        executeUsageLimitRecoveryAction,
        router,
        sessionAccountLifetime,
        sessionAccountScope,
        sessionViewCaller,
        usageLimitRecoveryCredits,
        canCheckUsageLimitNow,
        usageLimitRecoveryGuest,
        usageLimitRecoveryPresentation,
        usageLimitRecoverySettings.preference,
        usageLimitRecoverySettings.resumePromptMode,
        usageLimitRecoverySettings.customResumePrompt,
    ]);
    const [providerUsageRecoveryCreditPending, setProviderUsageRecoveryCreditPending] = React.useState(false);
    const checkAccountUsageReset = React.useCallback(async () => {
        if (!accountUsageResetUnconfirmed || !currentAccountUsageReset || providerUsageRecoveryCreditPending || !connectedServiceQuotaProfileIdentity) return;
        const signal = sessionViewCaller.signal;
        if (signal.aborted) return;
        const legacyServiceId = ConnectedServiceIdSchema.safeParse(connectedServiceQuotaProfileIdentity.serviceId);
        if (!legacyServiceId.success) return;
        const input = getConnectedServiceQuotaRecoveryCreditCheckInput(
            legacyServiceId.data, connectedServiceQuotaProfileIdentity.profileId, currentAccountUsageReset.machineId,
        );
        if (!input) return;
        setProviderUsageRecoveryCreditPending(true);
        try {
            const result = await executeRecoveryAction('connectedServices.quota.refresh', input, { defaultSessionId: sessionId, signal });
            if (!result.ok && !signal.aborted) {
                await Modal.alert(t('common.error'), presentActionExecutionFailure(result).reason);
            }
        } finally {
            setProviderUsageRecoveryCreditPending(false);
        }
    }, [
        accountUsageResetUnconfirmed, connectedServiceQuotaProfileIdentity, currentAccountUsageReset, executeRecoveryAction,
        providerUsageRecoveryCreditPending, sessionId, sessionViewCaller,
    ]);
    const handleProviderUsageRecoveryCreditPress = React.useCallback(async () => {
        if (!providerUsageGauge?.recoveryCreditSummary) return;
        if (providerUsageRecoveryCreditPending) return;

        const connectedProfileRef = providerUsageConnectedServiceQuotaProfileRef;
        if (connectedQuotaResetOffer && connectedProfileRef && connectedServiceQuotaProfileKey) {
            setProviderUsageRecoveryCreditPending(true);
            try {
                await consumeConnectedServiceRecoveryCreditForProfile({
                    profileRef: connectedProfileRef,
                    profileKey: connectedServiceQuotaProfileKey,
                    offer: connectedQuotaResetOffer,
                    snapshotFetchedAtMs: providerUsageConnectedServiceQuotaSnapshot?.fetchedAt ?? null,
                });
            } finally {
                setProviderUsageRecoveryCreditPending(false);
            }
            return;
        }

        if (nativeResetCreditOffered) {
            await handleUsageLimitRecoveryAction('consume_reset_credit');
        }
    }, [
        connectedQuotaResetOffer,
        connectedServiceQuotaProfileKey,
        consumeConnectedServiceRecoveryCreditForProfile,
        handleUsageLimitRecoveryAction,
        nativeResetCreditOffered,
        providerUsageConnectedServiceQuotaProfileRef,
        providerUsageConnectedServiceQuotaSnapshot?.fetchedAt,
        providerUsageGauge?.recoveryCreditSummary,
        providerUsageRecoveryCreditPending,
    ]);
    const providerUsageRecoveryCreditAction = !accountUsageResetUnconfirmed && providerUsageGauge?.recoveryCreditSummary
        && ((connectedQuotaResetOffer && providerUsageConnectedServiceQuotaProfileRef) || nativeResetCreditOffered)
        ? handleProviderUsageRecoveryCreditPress
        : undefined;
    const providerUsageRecoveryCreditActionPending =
        providerUsageRecoveryCreditPending
        || usageLimitRecoveryPendingAction === 'consume_reset_credit';
    // Near-limit banner (lab csvc G1): at danger, with a known usage reset to apply, once per window.
    const [nearLimitDismissedKeys, setNearLimitDismissedKeys] = React.useState(readDismissedSessionNearLimitKeys);
    const nearLimitPresentation = buildSessionNearLimitPresentation({
        accountKey: connectedServiceQuotaProfileKey ?? null,
        accountLabel: providerUsageGauge?.activeAccountDisplayLabel ?? null,
        remainingPct: providerUsageGauge?.remainingPct ?? null,
        meter: providerUsageGauge
            ? {
                meterId: providerUsageGauge.effectiveMeter.meterId,
                label: providerUsageGauge.effectiveMeter.label,
                resetsAt: providerUsageGauge.effectiveMeter.resetsAt ?? null,
            }
            : null,
        resetAvailable: Boolean(providerUsageRecoveryCreditAction && providerUsageGauge?.recoveryCreditSummary),
        limitReached: Boolean(usageLimitRecoveryPresentation),
        dismissedKeys: nearLimitDismissedKeys,
    });
    // Quota bundle handed to the session instrument strip. System-B data path is
    // untouched (SessionView still owns the view model + recovery orchestration);
    // the strip restyles the trigger only.
    const instrumentQuota = React.useMemo<SessionInstrumentStripQuota | null>(() => (
        providerUsageGauge
            ? {
                // The usage alarm speaks only for a usage failure: each failure's owner classifies it.
                viewModel: quietQuotaGaugeForSessionFailure(providerUsageGauge,
                    usageLimitRecoveryPresentation ? 'usage' : sessionDeliveryFailure ? 'other' : null),
                onRecoveryCreditPress: providerUsageRecoveryCreditAction,
                recoveryCreditPending: providerUsageRecoveryCreditActionPending,
            }
            // A failed first read is the usage owner's decision, the same one the Session Companion shows.
            : providerUsageQuotaReadFailed ? { readFailed: true, onRetry: providerUsageRetryQuotaRead } : null
    ), [providerUsageGauge, providerUsageQuotaReadFailed, providerUsageRetryQuotaRead, providerUsageRecoveryCreditAction, providerUsageRecoveryCreditActionPending, sessionDeliveryFailure, usageLimitRecoveryPresentation]);
    const reviewScope = useWorkspaceScopeForSession(sessionId, sessionRouteServerId);
    const workspaceReviewComments = useWorkspaceReviewCommentsDrafts(reviewScope);
    const sessionDraftAddress = React.useMemo(() => ({
        kind: 'session' as const,
        sessionId,
    }), [sessionId]);
    const subscribeCurrentSessionDraft = React.useCallback((listener: () => void) => (
        sessionAccountScope && sessionAccountLifetime?.isCurrent()
            ? subscribeSessionDraft(sessionAccountScope, sessionDraftAddress, listener)
            : () => undefined
    ), [sessionAccountLifetime, sessionAccountScope, sessionDraftAddress]);
    const getCurrentSessionDraftSnapshot = React.useCallback(() => (
        sessionAccountScope && sessionAccountLifetime?.isCurrent()
            ? getSessionDraftSnapshot(sessionAccountScope, sessionDraftAddress)
            : null
    ), [sessionAccountLifetime, sessionAccountScope, sessionDraftAddress]);
    const readReviewDraft = React.useCallback(() => readFirstTurnReviewComments(getCurrentSessionDraftSnapshot()?.document),
        [getCurrentSessionDraftSnapshot]);
    const retainedReviewComments = React.useSyncExternalStore(subscribeCurrentSessionDraft, readReviewDraft, readReviewDraft);
    const editRetainedReviewComment = React.useCallback((id: string, edit: Parameters<typeof editFirstTurnReviewComment>[0]['edit']) =>
        Boolean(sessionAccountScope && sessionAccountLifetime?.isCurrent()
            && editFirstTurnReviewComment({ scope: sessionAccountScope, sessionId, id, edit })), [sessionAccountScope, sessionAccountLifetime, sessionId]);
    const reviewCommentDrafts = React.useMemo(() => {
        if (!retainedReviewComments.length) return workspaceReviewComments;
        const retainedIds = new Set(retainedReviewComments.map(comment => comment.id));
        return [...retainedReviewComments, ...workspaceReviewComments.filter(comment => !retainedIds.has(comment.id))];
    }, [retainedReviewComments, workspaceReviewComments]);
    const includedReviewCommentDrafts = React.useMemo(
        () => filterReviewCommentDraftsIncludedInPrompt(reviewCommentDrafts),
        [reviewCommentDrafts],
    );
    const hasIncludedReviewCommentDrafts = reviewCommentsEnabled && includedReviewCommentDrafts.length > 0;
    const reviewWorkspaceCacheKey = React.useMemo(() => (
        reviewScope ? tryBuildWorkspaceCacheKey(reviewScope) : null
    ), [reviewScope]);
    const clearSentReviewCommentDrafts = React.useCallback(() => {
        const store = storage.getState();
        for (const draft of includedReviewCommentDrafts) {
            if (reviewWorkspaceCacheKey) {
                store.deleteWorkspaceReviewCommentDraft(reviewWorkspaceCacheKey, draft.id, draft);
            } else {
                store.deleteSessionReviewCommentDraft(sessionId, draft.id, draft);
            }
        }
    }, [includedReviewCommentDrafts, reviewWorkspaceCacheKey, sessionId]);

    const attachmentsUploadConfig = useAttachmentsUploadConfig();
    const mainAttachmentDraftAccountId = sessionAccountScope
        && areServerProfileIdentifiersEquivalent(sessionAccountScope.serverId, sessionRouteServerId)
        ? sessionAccountScope.accountId
        : null;
    const mainAttachmentDraftScope = React.useMemo<SessionAttachmentDraftScope | null>(() => (
        mainAttachmentDraftAccountId
            ? resolveSessionAttachmentDraftScope({
                serverId: sessionRouteServerId,
                accountId: mainAttachmentDraftAccountId,
                sessionId,
            })
            : null
    ), [mainAttachmentDraftAccountId, sessionId, sessionRouteServerId]);
    const readMainAttachmentDrafts = React.useCallback(() => (
        mainAttachmentDraftScope && sessionAccountLifetime?.isCurrent()
            ? readSessionAttachmentDrafts(mainAttachmentDraftScope)
            : []
    ), [mainAttachmentDraftScope, sessionAccountLifetime]);
    const writeMainAttachmentDrafts = React.useCallback((drafts: readonly AttachmentDraft[]) => {
        if (mainAttachmentDraftScope && sessionAccountLifetime?.isCurrent()) {
            writeSessionAttachmentDrafts(mainAttachmentDraftScope, drafts);
        }
    }, [mainAttachmentDraftScope, sessionAccountLifetime]);
    const clearMainAttachmentDrafts = React.useCallback(() => {
        if (mainAttachmentDraftScope && sessionAccountLifetime?.isCurrent()) {
            clearSessionAttachmentDrafts(mainAttachmentDraftScope);
        }
    }, [mainAttachmentDraftScope, sessionAccountLifetime]);
    const initialSessionAttachmentDrafts = React.useMemo(() => {
        if (initialAttachmentDrafts && initialAttachmentDrafts.length > 0) {
            return initialAttachmentDrafts;
        }
        return readMainAttachmentDrafts();
    }, [initialAttachmentDrafts, readMainAttachmentDrafts]);

    const readAttachmentReferences = React.useCallback(() => existingSessionComposerOwner.read().document.structuredInputMentions,
        [existingSessionComposerOwner]);
    const attachmentReferences = React.useSyncExternalStore(existingSessionComposerOwner.observe, readAttachmentReferences, readAttachmentReferences);
    const [submittedAttachmentSourceIds, setSubmittedAttachmentSourceIds] = React.useState<ReadonlySet<string> | null>(null);
    const isUploadingAttachments = submittedAttachmentSourceIds !== null;
    const attachmentDraftManager = useAttachmentDraftManager({
        submittedSourceIds: submittedAttachmentSourceIds,
        references: attachmentReferences,
        pictureEditAddress: () => sessionAccountLifetime?.isCurrent()
            ? { scope: sessionAccountLifetime.scope, ref: activeComposerRefRef.current } : null,
        enabled: attachmentsUploadsAvailable,
        maxFileBytes: homePictureMaxFileBytes ?? attachmentsUploadConfig.maxFileBytes,
        imagesOnly: homePicturesAvailable,
        initialDrafts: initialSessionAttachmentDrafts,
        memoryKey: mainAttachmentDraftScope && sessionAccountLifetime?.isCurrent() ? sessionAttachmentDraftKey(mainAttachmentDraftScope) : null,
        isCurrent: () => sessionAccountLifetime?.isCurrent() === true,
        eagerUpload: sessionAccountLifetime && !homePicturesAvailable ? { sessionId, config: attachmentsUploadConfig,
            sessionTarget: { ...sessionAccountLifetime.scope, sessionId } } : undefined,
        onPickedDrafts: (drafts) => {
            if (!sessionAccountLifetime?.isCurrent()) return;
            return insertComposerAttachmentReferences({ ref: activeComposerRefRef.current,
                scope: sessionAccountLifetime.scope, items: drafts.map(draft => ({ draft })) }).status === 'applied';
        },
        onRemoveDraft: (attachmentId) => {
            if (!sessionAccountLifetime?.isCurrent()) return;
            const ref = activeComposerRefRef.current;
            removeMountedComposerAttachmentReferences({ ref, scope: sessionAccountLifetime.scope, attachmentId });
            if (ref.kind === 'session') {
                clearUndeliveredFirstMessage({ scope: sessionAccountLifetime.scope, sessionId, emptied: {
                    text: readLatestDraftValue(),
                    hasFiles: selectComposerAttachmentDrafts(readMainAttachmentDrafts(), readAttachmentReferences())
                        .some(draft => draft.id !== attachmentId),
                } });
            }
        },
    });
    const filePickerRef = attachmentDraftManager.filePickerRef;
    const attachmentDrafts = attachmentDraftManager.sendableDrafts;
    const getAttachmentDraftsSnapshot = attachmentDraftManager.getDraftsSnapshot;
    const agentInputAttachments = attachmentDraftManager.agentInputAttachments;
    const addAttachments = attachmentDraftManager.addWebFiles;
    const addPickedAttachments = attachmentDraftManager.addPickedAttachments;
    const patchAttachmentDraft = attachmentDraftManager.applyDraftPatch;
    // Stable callback: feeds the transcript onEditPendingMessage chain, whose identity
    // gates ChatList/view-holder re-renders.
    const replaceAttachmentManagerDrafts = attachmentDraftManager.replaceDrafts;
    const applyAttachmentDraftPatch = patchAttachmentDraft;
    const pasteAttachmentImage = attachmentDraftManager.pasteClipboardImage;
    const recipientState = useSessionRecipientState({
        targets: participantTargets,
        endedRecipients,
        autoRecipient: null,
        accountLifetime: sessionAccountLifetime,
        draftPersistence: {
            sessionId,
            surface: 'mainComposer',
        },
    });
    const unreachableRecipientRefusal = useUnreachableRecipientRefusal({
        recipient: recipientState.recipient, unreachable: recipientState.recipientUnreachable, ended: recipientState.recipientEnded });

    useScmSessionAutoRefresh({ sessionId, serverId: sessionRouteServerId, intervalMs: SCM_SESSION_REFRESH_INTERVAL_MS });

    // This view already holds its own Session's exact Home-qualified identity.
    // Only a different, genuinely unqualified target consults the fail-closed
    // bare resolver, which stays ambiguity-safe by returning null.
    const resolveNavigationServerIdForSessionId = React.useCallback((sid: string) => (
        sid === sessionId
            ? sessionRouteServerId
            : resolveServerIdForSessionIdFromLocalCache(sid) ?? sessionRouteServerId
    ), [sessionId, sessionRouteServerId]);
    const buildSessionHref = React.useCallback((sid: string, suffix = '') => {
        return buildScopedSessionRouteHref({
            sessionId: sid,
            serverId: resolveNavigationServerIdForSessionId(sid),
            suffix,
        });
    }, [resolveNavigationServerIdForSessionId]);
    const buildCurrentSessionHref = React.useCallback((suffix = '') => {
        return buildSessionHref(sessionId, suffix);
    }, [buildSessionHref, sessionId]);

    // Inactive session resume state
    // Use `session.active` as the source of truth for whether the provider process is running.
    // `presence` is derived from server snapshots and can drift if a partial update lands.
    const isSessionActive = session.active === true;
    const activeForResumeWarning = React.useRef(isSessionActive);
    const resumeWarning = React.useRef<AbortController | null>(null);
    React.useLayoutEffect(() => {
        activeForResumeWarning.current = isSessionActive;
        if (isSessionActive) {
            resumeWarning.current?.abort();
            resumeWarning.current = null;
        }
    }, [isSessionActive]);
    React.useLayoutEffect(() => () => {
        resumeWarning.current?.abort();
        resumeWarning.current = null;
    }, [sessionAccountScopeKey, sessionId]);

    // --- Armed-switch outcome: automatic reconciliation from canonical facts ---
    //
    // An `outcome_unknown` is the only arm the daemon could not establish, and it
    // is the only one worth re-deciding here. Reconciliation reads canonical
    // Session and message truth through the owners that already publish it — no
    // status operation of its own, no polling, and no Check-status control handed
    // to the reader — then feeds those facts back through the SAME disposition
    // owner that decided the daemon's answer.
    // The words the banner uses, derived rather than stored.
    //
    // The source is whatever Agent this Session runs now, which is the truthful
    // subject of every depth that names one: `rejected` and `source_stopped`
    // both leave the Session on the source, and the depths that do not leave it
    // there name only the target. The target is resolved from the submitted
    // intent against the same catalog the rail offered it from, so it survives
    // the arm being spent — and so a restored outcome names it in the reader's
    // CURRENT language instead of a word frozen into storage.
    // Outcomes are mount-local presentation, but they still belong to the same
    // Account/server scope as the arm that produced them. Gate reads during an
    // Account switch so neither a notice nor its custody key can leak across
    // the scope boundary before the cleanup effect below runs.
    const activeArmedContinuationOutcome = armedContinuationOutcome?.scopeKey === sessionAccountScopeKey
        ? armedContinuationOutcome
        : null;
    const armedContinuationOutcomeTargetAgentId = activeArmedContinuationOutcome?.kind === 'outcome'
        ? activeArmedContinuationOutcome.intent.selection.agentId
        : null;
    const armedContinuationOutcomeLabels = React.useMemo<ArmedAgentContinuationLabels>(() => ({
        sourceAgentLabel: currentAgentLabel,
        targetAgentLabel: armedContinuationOutcomeTargetAgentId === null
            ? ''
            : sessionAgentCatalogEntries.find((entry) => (
                entry.agentId === armedContinuationOutcomeTargetAgentId
            ))?.title ?? formatAgentLikeIdForDisplay(armedContinuationOutcomeTargetAgentId),
    }), [armedContinuationOutcomeTargetAgentId, currentAgentLabel, sessionAgentCatalogEntries]);

    // A transition outcome is live presentation state, not a second persisted
    // submission owner. Route reuse must therefore drop an old Session's notice
    // instead of projecting it onto the next composer.
    React.useEffect(() => {
        setArmedContinuationOutcome((current) => {
            if (current === null || current.scopeKey !== sessionAccountScopeKey) return null;
            return current.kind === 'outcome' && current.sessionId !== sessionId ? null : current;
        });
    }, [sessionAccountScopeKey, sessionId]);
    const armedContinuationAwaitingReconcile = activeArmedContinuationOutcome?.kind === 'outcome'
        && activeArmedContinuationOutcome.result.type === 'outcome_unknown'
        && !activeArmedContinuationOutcome.reconciled;
    React.useEffect(() => {
        if (!armedContinuationAwaitingReconcile) return;
        let cancelled = false;
        // A refused refresh settles the window too. The composer is held only for
        // the length of the attempt: staying blocked forever on a fact that may
        // never arrive would be a worse failure than the notice this leaves up.
        void Promise.allSettled([
            sync.ensureSessionVisibleForMessageRoute(sessionId, {
                forceRefresh: true,
                ...(sessionRouteServerId ? { serverId: sessionRouteServerId } : {}),
            }),
            sync.refreshSessionMessages(sessionId),
        ]).then(() => {
            if (cancelled) return;
            setArmedContinuationOutcome((current) => (
                current?.kind === 'outcome'
                    && current.scopeKey === sessionAccountScopeKey
                    && current.sessionId === sessionId
                    && !current.reconciled
                    ? { ...current, reconciled: true }
                    : current
            ));
        });
        return () => { cancelled = true; };
    }, [sessionAccountScopeKey, armedContinuationAwaitingReconcile, sessionId, sessionRouteServerId]);

    // Canonical facts are read at the moment reconciliation reports them settled,
    // which is exactly when they can have changed. Reading canonical admission
    // imperatively keeps this off a transcript-wide subscription that would
    // re-derive on every streamed row for a banner that changes about twice.
    // Canonical custody of the submitted localId is SUBSCRIBED here rather than
    // sampled inside the memo below. Both facts it reads — the pending row and
    // the transcript row — land AFTER the transition call returns, so a
    // disposition memoized on the outcome and the liveness flag alone is decided
    // while custody is still `absent` and is never re-decided when it arrives.
    // That is how the one arm that ends with the reader's message queued behind
    // no runtime reached a real Session and said nothing at all.
    //
    // Selected down to the tri-state so the store's own equality check keeps a
    // per-row transcript update off this render path, and short-circuited to
    // `absent` while neither a live outcome nor a persisted pre-RPC submission
    // exists, so an ordinary Session pays nothing for it.
    const armedContinuationInputLocalId = activeArmedContinuationOutcome?.kind === 'outcome'
        ? activeArmedContinuationOutcome.localId
        : inSessionAgentPicker.armedContinuationSubmission?.localId ?? null;
    const armedContinuationInputCustodyScope = React.useMemo<StorageSubscriptionScope>(
        () => (armedContinuationInputLocalId
            ? { sessionMessages: [sessionId], sessionPending: [sessionId] }
            : EMPTY_OUTBOUND_HANDOFF_SCOPE),
        [armedContinuationInputLocalId, sessionId],
    );
    const armedContinuationInputCustody = useStorage(
        React.useCallback(
            (state: StorageState) => selectCanonicalOutboundHandoffForLocalId(
                state,
                sessionId,
                armedContinuationInputLocalId,
            ),
            [armedContinuationInputLocalId, sessionId],
        ),
        armedContinuationInputCustodyScope,
    );
    const armedContinuationDisposition = React.useMemo(() => {
        if (activeArmedContinuationOutcome === null) return null;
        if (activeArmedContinuationOutcome.kind === 'refusal') return null;
        // A definite arm is the daemon's own account of what it just did, so the
        // Session view beside it is trustworthy. An indeterminate one usually
        // means the transport failed, which is exactly when the local view is
        // suspect — so those facts are withheld until reconciliation refreshed
        // them.
        const factsAreReadable = activeArmedContinuationOutcome.result.type !== 'outcome_unknown'
            || activeArmedContinuationOutcome.reconciled;
        const facts: ArmedAgentContinuationCanonicalFacts | null = factsAreReadable
            ? {
                currentAgentId: agentInputAgentType ?? null,
                sessionActive: isSessionActive,
                input: armedContinuationInputCustody,
            }
            : null;
        return reconcileArmedAgentContinuationDisposition({
            result: activeArmedContinuationOutcome.result,
            labels: armedContinuationOutcomeLabels,
            targetAgentId: activeArmedContinuationOutcome.intent.selection.agentId,
            facts,
        });
    }, [
        agentInputAgentType,
        armedContinuationInputCustody,
        activeArmedContinuationOutcome,
        armedContinuationOutcomeLabels,
        isSessionActive,
    ]);
    // Memoized because it feeds the composer badge list: a fresh object every
    // render would invalidate that memo on every turn commit for a banner that
    // changes about twice in a Session's life.
    const armedContinuationNotice = React.useMemo<ArmedAgentContinuationNotice | null>(() => (
        activeArmedContinuationOutcome?.kind === 'refusal'
            ? { tone: 'warning', message: activeArmedContinuationOutcome.message, recovery: 'none' }
            : armedContinuationDisposition?.notice ?? null
    ), [activeArmedContinuationOutcome, armedContinuationDisposition]);
    // The composer's own gate, owned by the send-destination resolver.
    const pendingTransitionOutcome = armedContinuationDisposition?.send === 'block'
        ? 'unreconciled'
        : 'settled';
    const supportsLocalControl = !isHiddenSystemSessionSession
        && supportsAgentLifecycleCapability({
            agentId: lifecycleAgentId,
            capability: 'surface.terminal',
            metadata: ownerMetadata,
            currentAgentCapabilities: currentLifecycleAgentCapabilities,
        });
    const { resumeCapabilityOptions } = useResumeCapabilityOptions({
        agentId: lifecycleAgentId,
        machineId: typeof machineId === 'string' ? machineId : null,
        serverId: sessionRouteServerId,
        settings,
        enabled: !isSessionActive || supportsLocalControl,
    });

    const resumeEligibility = React.useMemo(
        () => resolveSessionResumeEligibility(ownerMetadata, resumeCapabilityOptions, sessionMachineRecord),
        [ownerMetadata, resumeCapabilityOptions, sessionMachineRecord],
    );
    // A scoped recipient cannot read native identity. Send keeps its composer;
    // the canonical resume Action still admits or refuses the actual resume.
    const isResumable = resumeEligibility === 'eligible' || (resumeEligibility === 'unknown'
        && hasWriteAccess
        && (isEmbedWindowContext() ? sync.canExecuteEmbedSessionAction(sessionId, 'session.message.send')
            : !isSessionAccessOwner(session.access, session.accessLevel)));
    const isResuming = sessionStatus.state === 'resuming';
    const sessionSubmitPort = React.useMemo(() => createSyncBackedSubmitPort(sync), []);
    const readLatestSessionForSubmit = React.useCallback(() => {
        const state = storage.getState();
        return selectSessionViewShellSessionForRouteState({
            sessions: state.sessions,
            sessionListIndexByServerId: state.sessionListIndexByServerId,
            sessionListRowsByServerId: state.sessionListRowsByServerId,
        }, sessionId, routeServerId) ?? session;
    }, [routeServerId, session, sessionId]);
    const isVoiceComposer = resolveVoiceSessionComposerRouting({
        conversationSessionId: sessionId,
        sessionMetadata: ownerMetadata,
    })?.kind === 'adapter_text';

    const pendingComposerEditExposedSuccessorRef = React.useRef<PendingMessageComposerExposedSuccessor | null>(null);
    const {
        clearDraft,
        clearDraftForSessionIfCurrentValueMatches,
        readLatestDraftValue,
        restoreDraftForSessionIfCurrentValueMatches,
        setDraftValue,
        restoreDraft,
        restoreComposerSnapshot,
    } = useDraft(sessionId, composerTextStore, {
        accountLifetime: sessionAccountLifetime,
        retainProjectionOnAccountRetirement: isEmbedWindowContext(),
        session,
        // Custody (adopting, seeding initial prompts) waits for this Session's own draft read.
        active: draftsAdmitted,
        presented: surfacePresentationSignal,
    });
    // The view shows the draft's sync status and conflict, not its text: select those, so the
    // repository write behind every keystroke does not re-render the whole view.
    const readUndeliveredFirstMessage = React.useCallback(
        () => getCurrentSessionDraftSnapshot()?.localSupplement.undeliveredFirstMessage ?? null,
        [getCurrentSessionDraftSnapshot],
    );
    const undeliveredFirstMessage = React.useSyncExternalStore(
        subscribeCurrentSessionDraft, readUndeliveredFirstMessage, readUndeliveredFirstMessage,
    );
    const hasUndeliveredFirstMessage = undeliveredFirstMessage !== null;
    const retainedTaskLocalId = undeliveredFirstMessage?.taskFirstTurn ? undeliveredFirstMessage.localId : null;
    const taskRetryRowVisible = useStorage(
        React.useCallback((state: StorageState) => {
            if (!retainedTaskLocalId || !sessionAccountScope) return false;
            const messages = state.sessionPending[sessionId]?.messages ?? [];
            return messages.some(message => message.localId === retainedTaskLocalId && isRetryableNewSessionFirstTurn(message)
                && isReadablePendingMessage(message, messages, sessionAccountScope));
        }, [retainedTaskLocalId, sessionAccountScope, sessionId]),
        React.useMemo<StorageSubscriptionScope>(() => retainedTaskLocalId
            ? { sessionPending: [sessionId] } : EMPTY_OUTBOUND_HANDOFF_SCOPE, [retainedTaskLocalId, sessionId]),
    );
    const readCurrentSessionDraftConflict = React.useCallback(
        () => getCurrentSessionDraftSnapshot()?.conflict ?? null,
        [getCurrentSessionDraftSnapshot],
    );
    const readCurrentSessionDraftStatus = React.useCallback(
        () => selectSessionDraftSyncBadgeStatus(getCurrentSessionDraftSnapshot()),
        [getCurrentSessionDraftSnapshot],
    );
    const currentSessionDraftConflict = React.useSyncExternalStore(
        subscribeCurrentSessionDraft,
        readCurrentSessionDraftConflict,
        readCurrentSessionDraftConflict,
    );
    const currentSessionDraftStatus = React.useSyncExternalStore(
        subscribeCurrentSessionDraft,
        readCurrentSessionDraftStatus,
        readCurrentSessionDraftStatus,
    );
    const readNextPromptPermissionMode = React.useCallback(() => readSessionNextPromptPermissionModeFromDraft(
        getCurrentSessionDraftSnapshot()?.document,
    ), [getCurrentSessionDraftSnapshot]);
    const nextPromptPermissionMode = React.useSyncExternalStore(
        subscribeCurrentSessionDraft, readNextPromptPermissionMode, readNextPromptPermissionMode,
    );
    const selectedPermissionMode = nextPromptPermissionMode ?? liveComposerState.permissionMode;
    const permissionMode = embedded?.permissionModePicker
        ? resolveEffectiveApiTokenPermissionModeV1({ permissionModes: [...embedded.permissionModePicker] }, selectedPermissionMode)
            ?? selectedPermissionMode
        : selectedPermissionMode;
    const draftConflictBanner = useSessionDraftConflictComposerBanner(currentSessionDraftConflict);
    const routedPromptLink = React.useContext(SessionPromptLinkOfferContext);
    const promptLinkBanner = usePromptLinkComposerBanner(routedPromptLink?.address.sessionId === sessionId
        && routedPromptLink.address.serverId === sessionAccountScope?.serverId ? routedPromptLink.offer : null);
    const draftSyncStatusBadge = React.useMemo(
        () => buildSessionDraftSyncStatusBadge(currentSessionDraftStatus),
        [currentSessionDraftStatus],
    );
    const setComposerDraftValue = React.useCallback((nextValueOrUpdater: React.SetStateAction<string>) => {
        setDraftValue((currentValue) => {
            const nextValue = typeof nextValueOrUpdater === 'function'
                ? (nextValueOrUpdater as (value: string) => string)(currentValue)
                : nextValueOrUpdater;
            if (!sessionAccountScope || !sessionAccountLifetime?.isCurrent()) {
                const snapshot = existingSessionComposerOwner.read();
                existingSessionComposerOwner.apply(snapshot.revision, {
                    text: nextValue,
                    references: composerReferencesFromStructuredMentions({
                        text: nextValue,
                        mentions: snapshot.document.structuredInputMentions,
                    }),
                    attachments: snapshot.document.composerAttachments.map((attachment) => (
                        composerAttachmentDraftToView(attachment, {
                            entriesById: composerAttachmentAvailabilityEntriesById,
                        })
                    )),
                });
            }
            return nextValue;
        });
    }, [
        sessionAccountLifetime,
        sessionAccountScope,
        composerAttachmentAvailabilityEntriesById,
        existingSessionComposerOwner,
        setDraftValue,
    ]);
    const updatePendingMessageComposerDocument = React.useCallback((
        updater: (document: PendingMessageComposerEditState['document']) => PendingMessageComposerEditState['document'],
    ): PendingMessageComposerEditState | null => {
        const current = pendingMessageEditRef.current;
        if (!current) return null;
        const candidate = updater(current.document);
        if (candidate === current.document) return current;
        const owner = pendingComposerDocumentOwnerRef.current;
        const revision = owner?.replaceDocument({
            text: candidate.text,
            structuredInputMentions: candidate.mentions,
            composerAttachments: candidate.attachments,
        }) ?? candidate.revision;
        const document = { ...candidate, revision };
        const next = { ...current, document };
        pendingMessageEditRef.current = next;
        // Text is published by the document owner. The controller presents only
        // the edit lifecycle and its structured fields.
        if (document.mentions !== current.document.mentions || document.attachments !== current.document.attachments) {
            setPendingMessageEdit(next);
        }
        notifyComposerPresentationTargetChanged({
            kind: 'pendingMessage',
            sessionId,
            localId: next.localId,
        });
        return next;
    }, [sessionId]);
    const stoppedStartIntentEdit = React.useRef<((text: string) => void) | null>(null);
    const [voiceSendRefusal, setVoiceSendRefusal] = React.useState<{
        address: typeof sessionComposerAddress; scopeKey: string; message: string;
    } | null>(null);
    const setVisibleComposerDraftValue = React.useCallback((nextValueOrUpdater: React.SetStateAction<string>) => {
        setVoiceSendRefusal(null);
        const pendingEdit = pendingMessageEditRef.current;
        if (!pendingEdit) {
            setComposerDraftValue(nextValueOrUpdater);
            return;
        }
        updatePendingMessageComposerDocument((document) => {
            const text = typeof nextValueOrUpdater === 'function'
                ? (nextValueOrUpdater as (value: string) => string)(document.text)
                : nextValueOrUpdater;
            if (text === document.text) return document;
            return { ...document, text, revision: document.revision + 1 };
        });
    }, [setComposerDraftValue, updatePendingMessageComposerDocument]);
    const subscribeSessionComposerAttachments = React.useCallback((listener: () => void) =>
        existingSessionComposerOwner.observe(() => {
            listener();
            notifyComposerPresentationTargetChanged({ kind: 'session', sessionId });
        }), [existingSessionComposerOwner, sessionId]);
    const readSessionComposerAttachments = React.useCallback(
        () => existingSessionComposerOwner.read().document.composerAttachments,
        [existingSessionComposerOwner],
    );
    const sessionComposerAttachments = React.useSyncExternalStore(
        subscribeSessionComposerAttachments, readSessionComposerAttachments, readSessionComposerAttachments,
    );
    const { publish: publishPendingMessageEditDrainHold, clear: clearPendingMessageEditDrainHold }
        = usePendingMessageEditDrainHold(sessionId, routeServerId);
    const captureComposerSemanticDraftSnapshot = React.useCallback((): ComposerSemanticDraftSnapshot => {
        const snapshot = {} as {
            [FieldId in SessionDraftValueFieldId]: ComposerSemanticDraftSnapshot[FieldId];
        };
        const document = existingSessionComposerOwner.read().document;
        snapshot['structuredInput.mentions'] = document.structuredInputMentions;
        snapshot['structuredInput.composerAttachments'] = document.composerAttachments;
        if (sessionAccountScope && sessionAccountLifetime?.isCurrent()) {
            const stored = getSessionDraftSnapshot(
                sessionAccountScope,
                { kind: 'session', sessionId },
            );
            if (stored?.document.target.kind === 'session') {
                const routing = stored.document.target.routing;
                const recipientValue = routing.recipient.value;
                const recipient = recipientValue && typeof recipientValue === 'object' && !Array.isArray(recipientValue)
                    && 'mode' in recipientValue && recipientValue.mode === 'manual'
                    ? createStoredReadSchema(SESSION_DRAFT_VALUE_SCHEMAS['routing.recipient']).safeParse(recipientValue.recipient)
                    : null;
                if (recipient?.success) snapshot['routing.recipient'] = recipient.data;
                const continuation = createStoredReadSchema(SESSION_DRAFT_VALUE_SCHEMAS['routing.agentContinuation'])
                    .safeParse(routing.agentContinuation.value);
                if (continuation.success) snapshot['routing.agentContinuation'] = continuation.data;
                snapshot['routing.executionRunRequestedAction'] = readExecutionRunRequestedAction(
                    routing.executionRunDelivery.value,
                );
                const selectionSource = readSessionDiscussionSelectionSourceFromDraft(stored.document);
                if (selectionSource && areServerProfileIdentifiersEquivalent(selectionSource.serverId, sessionAccountScope.serverId)) {
                    snapshot['structuredInput.sessionDiscussionSelectionSourceV1'] = selectionSource;
                }
            }
        }
        return snapshot;
    }, [existingSessionComposerOwner, sessionAccountLifetime, sessionAccountScope, sessionId]);
    const captureComposerSemanticDraftCurrentnessSnapshot = React.useCallback((): ComposerSemanticDraftCurrentnessSnapshot => ({
        values: captureComposerSemanticDraftSnapshot(),
        repositoryCurrentness: sessionAccountScope && sessionAccountLifetime?.isCurrent()
            ? captureSessionDraftCurrentness({
                scope: sessionAccountScope,
                address: { kind: 'session', sessionId },
            })
            : { address: { kind: 'session', sessionId }, mutationIds: {} },
        composerCurrentness: existingSessionComposerOwner.captureCurrentness(),
    }), [captureComposerSemanticDraftSnapshot, existingSessionComposerOwner, sessionAccountLifetime, sessionAccountScope, sessionId]);
    const clearSemanticDraftValuesAfterOutboundHandoff = React.useCallback((
        snapshot: ComposerSemanticDraftCurrentnessSnapshot,
        options?: Readonly<{ repositoryFieldIds: readonly string[] }>,
    ): ComposerSemanticDraftClearResult => {
        const composerClear = existingSessionComposerOwner.clearAccepted(snapshot.composerCurrentness);
        const fieldIds = options?.repositoryFieldIds ?? SENT_DRAFT_CHOICE_FIELD_IDS;
        const changed = sessionAccountScope && acceptedSessionAccountLifetime?.isCurrent()
            ? clearSessionDraftCurrentnessLocal({
                scope: sessionAccountScope,
                address: { kind: 'session', sessionId },
                currentness: snapshot.repositoryCurrentness,
                // A submitted transition belongs to the exact input until its
                // reconciliation settles, even if a different draft was sent.
                fieldIds: snapshot.values['routing.agentContinuation']?.submission
                    ? fieldIds.filter((fieldId) => fieldId !== 'target.routing.agentContinuation')
                    : fieldIds,
            })
            : false;
        if (changed && sessionAccountScope && acceptedSessionAccountLifetime?.isCurrent()) {
            fireAndForget(flushSessionDraft({
                scope: sessionAccountScope,
                address: { kind: 'session', sessionId },
            }), { tag: 'composer.clearAcceptedSemanticDraft' });
        }
        const afterValues = captureComposerSemanticDraftSnapshot();
        const cleared: SessionDraftValueFieldId[] = [];
        if (composerClear.changes.structuredInputMentions) cleared.push('structuredInput.mentions');
        if (composerClear.changes.composerAttachments) cleared.push('structuredInput.composerAttachments');
        if (changed) {
            for (const fieldId of [
                'routing.recipient',
                'routing.agentContinuation',
                'routing.executionRunRequestedAction',
                'structuredInput.sessionDiscussionSelectionSourceV1',
            ] as const) {
                if (!sameStrictJsonValue(
                    snapshot.values[fieldId] ?? null,
                    afterValues[fieldId] ?? null,
                )) {
                    cleared.push(fieldId);
                }
            }
        }
        return { clearedFieldIds: cleared, textCleared: composerClear.changes.text };
    }, [acceptedSessionAccountLifetime, captureComposerSemanticDraftSnapshot, existingSessionComposerOwner, sessionAccountScope, sessionId]);
    const restoreSemanticDraftValuesFromSnapshot = React.useCallback((input: Readonly<{
        snapshot: ComposerSemanticDraftCurrentnessSnapshot;
        clearedSnapshot: ComposerSemanticDraftCurrentnessSnapshot;
        clearedFieldIds: readonly SessionDraftValueFieldId[];
    }>): readonly SessionDraftValueFieldId[] => {
        const candidateFields = readPendingMessageComposerSemanticDraftFieldsToRestore(
            input.snapshot.values,
            captureComposerSemanticDraftSnapshot(),
            input.clearedFieldIds,
            input.clearedSnapshot.values,
        );
        if (!sessionAccountScope || !sessionAccountLifetime?.isCurrent()) return [];
        const currentness = captureSessionDraftCurrentness({
            scope: sessionAccountScope,
            address: { kind: 'session', sessionId },
        });
        const pathByField: Readonly<Record<SessionDraftValueFieldId, string>> = {
            'structuredInput.mentions': 'composer.mentions',
            'structuredInput.composerAttachments': 'composer.attachments',
            'routing.recipient': 'target.routing.recipient',
            'routing.agentContinuation': 'target.routing.agentContinuation',
            'routing.executionRunRequestedAction': 'target.routing.executionRunDelivery',
            'structuredInput.sessionDiscussionSelectionSourceV1': 'extensions.happier.sessionDiscussionSelectionSourceV1',
        };
        const fieldsToRestore = candidateFields.filter((fieldId) => {
            const path = pathByField[fieldId];
            return currentness.mutationIds[path] === input.clearedSnapshot.repositoryCurrentness.mutationIds[path];
        });
        const values = input.snapshot.values;
        const restoreMentions = fieldsToRestore.includes('structuredInput.mentions');
        const restoreAttachments = fieldsToRestore.includes('structuredInput.composerAttachments');
        if (restoreMentions || restoreAttachments) {
            const currentOwner = existingSessionComposerOwner.read();
            existingSessionComposerOwner.apply(currentOwner.revision, {
                text: currentOwner.document.text,
                references: restoreMentions
                    ? [...composerReferencesFromStructuredMentions({
                        text: currentOwner.document.text,
                        mentions: (values['structuredInput.mentions'] ?? []) as ComposerStructuredInputMention[],
                    })]
                    : [...composerReferencesFromStructuredMentions({
                        text: currentOwner.document.text,
                        mentions: currentOwner.document.structuredInputMentions,
                    })],
                attachments: (restoreAttachments
                    ? (values['structuredInput.composerAttachments'] ?? [])
                    : currentOwner.document.composerAttachments)
                    .map((attachment) => composerAttachmentDraftToView(attachment as ComposerAttachmentDraftV1, {
                        entriesById: composerAttachmentAvailabilityEntriesById,
                    })),
            });
        }
        writeExistingSessionDraft({
            scope: sessionAccountScope,
            sessionId,
            patch: {
                ...(fieldsToRestore.includes('structuredInput.sessionDiscussionSelectionSourceV1')
                    ? {
                        sessionDiscussionSelectionSourceV1:
                            values['structuredInput.sessionDiscussionSelectionSourceV1'] ?? null,
                    }
                    : {}),
                routing: {
                    ...(fieldsToRestore.includes('routing.recipient')
                        ? {
                            recipient: StrictJsonValueSchema.parse({
                                mode: 'manual',
                                recipient: values['routing.recipient'] ?? null,
                            }),
                        }
                        : {}),
                    ...(fieldsToRestore.includes('routing.agentContinuation')
                        ? {
                            agentContinuation: StrictJsonValueSchema.parse(
                                values['routing.agentContinuation'] ?? null,
                            ),
                        }
                        : {}),
                    ...(fieldsToRestore.includes('routing.executionRunRequestedAction')
                        ? {
                            executionRunRequestedAction: StrictJsonValueSchema.parse(
                                values['routing.executionRunRequestedAction'] ?? null,
                            ),
                        }
                        : {}),
                },
            },
        });
        return fieldsToRestore;
    }, [
        sessionAccountLifetime,
        sessionAccountScope,
        captureComposerSemanticDraftSnapshot,
        sessionId,
    ]);
    const clearSemanticDraftValuesAfterAcceptedComposerClear = React.useCallback(() => {
        // `composerClear` consumes the whole composer decision. The catalog
        // clears the persisted draft; the picker owns the mounted counterpart.
        if (inSessionAgentPicker.armedContinuation !== null) {
            inSessionAgentPicker.clearArmedContinuation();
        }
        existingSessionComposerOwner.clear('discarded');
    }, [
        existingSessionComposerOwner,
        inSessionAgentPicker.armedContinuation,
        inSessionAgentPicker.clearArmedContinuation,
        sessionId,
    ]);
    // A transition input can cross a remount before its canonical custody is
    // visible. This is the one compare-clear path for both a live outcome and
    // the nested pre-RPC snapshot restored by the arm: each composer-facing
    // value is removed only while it still equals what that exact request used.
    const {
        armedContinuationSubmission: liveArmedContinuationSubmission,
        clearArmedContinuationSubmissionIfCurrent: clearPersistedArmedContinuationSubmissionIfCurrent,
    } = inSessionAgentPicker;
    const { clearTransientInputState } = inputComposerPersistence;
    const clearArmedContinuationSubmissionIfCurrent = React.useCallback((
        submission: SessionArmedAgentContinuationSubmission,
    ): boolean => {
        if (!sessionAccountLifetime?.isCurrent()) return false;
        const currentness = submission.currentness;
        const didClearComposer = clearComposerAfterOutboundHandoff({
            snapshot: {
                sessionId,
                // Older retained arms did not carry the raw composer text. Their
                // expanded wire input is a conservative fallback; new arms always
                // use `currentness.text`.
                text: currentness?.text ?? submission.input.text,
            },
            clearDraftForSessionIfCurrentValueMatches,
            clearTransientInputState,
            ...(currentness
                ? {
                    clearSemanticDraftValuesMatchingSnapshot: () => {
                        const ownerSnapshot = existingSessionComposerOwner.read();
                        const clearMentions = sameStrictJsonValue(
                            ownerSnapshot.document.structuredInputMentions,
                            currentness.mentions,
                        );
                        const clearAttachments = sameStrictJsonValue(
                            ownerSnapshot.document.composerAttachments,
                            currentness.composerAttachments,
                        );
                        const didClear = clearMentions || clearAttachments;
                        if (didClear) {
                            existingSessionComposerOwner.apply(ownerSnapshot.revision, {
                                text: ownerSnapshot.document.text,
                                references: [...composerReferencesFromStructuredMentions({
                                    text: ownerSnapshot.document.text,
                                    mentions: clearMentions ? [] : ownerSnapshot.document.structuredInputMentions,
                                })],
                                attachments: (clearAttachments ? [] : ownerSnapshot.document.composerAttachments)
                                    .map((attachment) => composerAttachmentDraftToView(attachment, {
                                        entriesById: composerAttachmentAvailabilityEntriesById,
                                    })),
                            });
                        }
                        return didClear;
                    },
                }
                : {}),
        });

        const modeMutationId = currentness?.nextPromptPermissionModeMutationId;
        const didClearNextPromptPermissionMode = modeMutationId !== undefined && sessionAccountScope !== null
            ? clearSessionDraftCurrentnessLocal({
                scope: sessionAccountScope,
                address: { kind: 'session', sessionId },
                currentness: {
                    address: { kind: 'session', sessionId },
                    mutationIds: { 'extensions.happier.nextPromptPermissionModeV1': modeMutationId },
                },
                fieldIds: ['extensions.happier.nextPromptPermissionModeV1'],
            })
            : false;
        if (didClearNextPromptPermissionMode && sessionAccountScope) {
            fireAndForget(flushSessionDraft({ scope: sessionAccountScope, address: { kind: 'session', sessionId } }), { tag: 'composer.clearAcceptedPermissionDraft' });
        }

        let didClearAttachmentDrafts = false;
        if (currentness && currentness.attachmentDraftIds.length > 0) {
            const submittedAttachmentDraftIds = new Set(currentness.attachmentDraftIds);
            const currentAttachmentDrafts = getAttachmentDraftsSnapshot();
            const nextAttachmentDrafts = currentAttachmentDrafts.filter((draft) => (
                !submittedAttachmentDraftIds.has(draft.id)
            ));
            if (nextAttachmentDrafts.length !== currentAttachmentDrafts.length) {
                if (nextAttachmentDrafts.length === 0) {
                    clearMainAttachmentDrafts();
                } else {
                    writeMainAttachmentDrafts(nextAttachmentDrafts);
                }
                replaceAttachmentManagerDrafts(nextAttachmentDrafts);
                didClearAttachmentDrafts = true;
            }
        }

        let didClearReviewComments = false;
        const happierEnvelope = readObjectRecord(submission.input.meta.happier);
        const submittedReviewComments = happierEnvelope?.kind === 'review_comments.v1'
            ? parseReviewCommentsV1(happierEnvelope.payload)
            : null;
        if (submittedReviewComments !== null) {
            const currentReviewComments = buildReviewCommentsV1MetaPayload({
                sessionId,
                drafts: includedReviewCommentDrafts,
            });
            if (JSON.stringify(currentReviewComments) === JSON.stringify(submittedReviewComments)) {
                clearSentReviewCommentDrafts();
                didClearReviewComments = true;
            }
        }

        return didClearComposer || didClearNextPromptPermissionMode || didClearAttachmentDrafts || didClearReviewComments;
    }, [
        sessionAccountLifetime,
        sessionAccountScope,
        composerAttachmentAvailabilityEntriesById,
        existingSessionComposerOwner,
        clearDraftForSessionIfCurrentValueMatches,
        clearMainAttachmentDrafts,
        clearSentReviewCommentDrafts,
        clearTransientInputState,
        getAttachmentDraftsSnapshot,
        includedReviewCommentDrafts,
        replaceAttachmentManagerDrafts,
        sessionId,
        writeMainAttachmentDrafts,
    ]);
    const appliedArmedContinuationDraftClearRef = React.useRef<string | null>(null);
    const liveArmedContinuationSubmissionLocalId = liveArmedContinuationSubmission?.localId ?? null;
    const armedContinuationSubmissionCustodyScope = React.useMemo<StorageSubscriptionScope>(
        () => (liveArmedContinuationSubmissionLocalId
            ? { sessionMessages: [sessionId], sessionPending: [sessionId] }
            : EMPTY_OUTBOUND_HANDOFF_SCOPE),
        [liveArmedContinuationSubmissionLocalId, sessionId],
    );
    const armedContinuationSubmissionCustody = useStorage(
        React.useCallback(
            (state: StorageState) => selectCanonicalOutboundHandoffForLocalId(
                state,
                sessionId,
                liveArmedContinuationSubmissionLocalId,
            ),
            [liveArmedContinuationSubmissionLocalId, sessionId],
        ),
        armedContinuationSubmissionCustodyScope,
    );
    React.useEffect(() => {
        // Immediate admission and delayed/remounted custody consume the same
        // exact snapshot. Draft currentness controls which composer values can
        // be removed; the picker spends its matching live and persisted arm.
        const submission = liveArmedContinuationSubmission;
        if (!submission) return;
        const outcome = activeArmedContinuationOutcome;
        const admitted = outcome?.kind === 'outcome'
            && outcome.sessionId === sessionId
            && outcome.localId === submission.localId
            && armedContinuationDisposition?.draft === 'clear';
        if (!admitted && armedContinuationSubmissionCustody === 'absent') return;
        const clearKey = `${sessionAccountScopeKey}\u0000${submission.localId}`;
        if (appliedArmedContinuationDraftClearRef.current === clearKey) return;
        appliedArmedContinuationDraftClearRef.current = clearKey;
        clearArmedContinuationSubmissionIfCurrent(submission);
        clearPersistedArmedContinuationSubmissionIfCurrent(submission);
    }, [
        activeArmedContinuationOutcome,
        sessionAccountScopeKey,
        armedContinuationDisposition,
        armedContinuationSubmissionCustody,
        clearPersistedArmedContinuationSubmissionIfCurrent,
        clearArmedContinuationSubmissionIfCurrent,
        liveArmedContinuationSubmission,
        sessionId,
    ]);
    // A Send's answer can come long after its message stands at the Home (a stopping Session answers once it is awake
    // again), or never reach a page that was closed. The message standing there under the draft's retained Send
    // identity is what empties the box, whichever comes first. Text typed since keeps its own newer revision.
    const readSentDraftAttempt = React.useCallback(() => {
        const attempt = sessionAccountScope && sessionAccountLifetime?.isCurrent()
            ? readSessionMessagingDraftMutationAttempt({ scope: sessionAccountScope, sessionId }) : null;
        return attempt?.intent.kind === 'send' && attempt.intent.target === sessionId ? attempt : null;
    }, [sessionAccountLifetime, sessionAccountScope, sessionId]);
    const sentDraftAttempt = React.useSyncExternalStore(subscribeCurrentSessionDraft, readSentDraftAttempt, readSentDraftAttempt);
    const sentDraftLocalId = sentDraftAttempt?.localId ?? null;
    const sentDraftLocalIdAtHome = useStorage(
        React.useCallback((state: StorageState) => {
            if (sentDraftLocalId && selectCanonicalOutboundHandoffForLocalId(
                state, sessionId, sentDraftLocalId,
                sentDraftLocalId === retainedTaskLocalId ? sessionAccountScope ?? undefined : undefined,
            ) !== 'absent') return sentDraftLocalId;
            return retainedTaskLocalId && retainedTaskLocalId !== sentDraftLocalId && selectCanonicalOutboundHandoffForLocalId(
                state, sessionId, retainedTaskLocalId, sessionAccountScope ?? undefined,
            ) !== 'absent' ? retainedTaskLocalId : null;
        }, [retainedTaskLocalId, sentDraftLocalId, sessionAccountScope, sessionId]),
        React.useMemo<StorageSubscriptionScope>(() => (sentDraftLocalId || retainedTaskLocalId
            ? { sessionMessages: [sessionId], sessionPending: [sessionId] }
            : EMPTY_OUTBOUND_HANDOFF_SCOPE), [retainedTaskLocalId, sentDraftLocalId, sessionId]),
    );
    React.useEffect(() => {
        if (!sentDraftLocalIdAtHome || !sessionAccountScope || !sessionAccountLifetime?.isCurrent()) return;
        const address = { kind: 'session', sessionId } as const;
        const cleared = sentDraftAttempt?.localId === sentDraftLocalIdAtHome
            && clearSessionDraftCurrentnessLocal({ scope: sessionAccountScope, address,
                currentness: sentDraftAttempt.currentness, clearComposerReferencesWithCurrentText: true,
                fieldIds: ['composer.text', 'composer.mentions', 'composer.attachments', ...SENT_DRAFT_CHOICE_FIELD_IDS] });
        fireAndForget(clearAcceptedSessionMessageDraftAttempt({
            lifetime: sessionAccountLifetime, sessionId, localId: sentDraftLocalIdAtHome,
        }), { tag: 'composer.clearAcceptedHomePictures' });
        if ((cleared || sentDraftLocalIdAtHome === retainedTaskLocalId)
            && existingSessionComposerOwner.read().document.text === '') clearTransientInputState();
        if (cleared) fireAndForget(flushSessionDraft({ scope: sessionAccountScope, address }), { tag: 'composer.clearSentDraft' });
    }, [clearTransientInputState, existingSessionComposerOwner, retainedTaskLocalId, sentDraftAttempt, sentDraftLocalIdAtHome,
        sessionAccountLifetime, sessionAccountScope, sessionId]);
    useAbandonedSends(sessionAccountLifetime, sessionDraftAddress);
    const isPendingMessageEditAccountCurrent = React.useCallback((edit: PendingMessageComposerEditState): boolean => {
        if (edit.accountLifetime) return edit.accountLifetime.isCurrent();
        return edit.accountScope === null && sessionAccountScope === null;
    }, [sessionAccountScope]);
    const readSessionComposerSnapshot = React.useCallback((): ComposerSnapshotV1 => {
        return projectComposerDocumentSnapshot({
            owner: existingSessionComposerOwner,
            attachmentCatalog: { entriesById: composerAttachmentAvailabilityEntriesById },
            presentation: {
                layout: composerActionBarLayoutRef.current,
                focused: false,
                editable: true,
                submittable: true,
                submitting: false,
                running: false,
            },
        });
    }, [composerAttachmentAvailabilityEntriesById, existingSessionComposerOwner]);
    const readSessionComposerSubmissionSnapshot = React.useCallback((text: string): ComposerSnapshotV1 => {
        const snapshot = readSessionComposerSnapshot();
        if (snapshot.text === text) return snapshot;
        const mentions = existingSessionComposerOwner.read().document.structuredInputMentions;
        return {
            ...snapshot,
            text,
            references: [...composerReferencesFromStructuredMentions({ text, mentions })],
        };
    }, [existingSessionComposerOwner, readSessionComposerSnapshot]);
    const readPendingMessageComposerSnapshot = React.useCallback((
        edit: PendingMessageComposerEditState,
    ): ComposerSnapshotV1 => {
        const snapshot = readSessionComposerSnapshot();
        return {
            ...snapshot,
            revision: edit.document.revision,
            ref: { kind: 'pendingMessage', sessionId, localId: edit.localId },
            text: edit.document.text,
            references: [...composerReferencesFromStructuredMentions({
                text: edit.document.text,
                mentions: edit.document.mentions,
            })],
            attachments: edit.document.attachments.map((attachment) => composerAttachmentDraftToView(attachment, {
                entriesById: composerAttachmentAvailabilityEntriesById,
            })),
        };
    }, [composerAttachmentAvailabilityEntriesById, readSessionComposerSnapshot, sessionId]);
    const isPendingMessageComposerSubmissionSnapshotCurrent = React.useCallback((
        edit: PendingMessageComposerEditState,
        snapshot: ComposerSubmissionSnapshot,
    ): boolean => {
        if (
            snapshot.ref.kind !== 'pendingMessage'
            || snapshot.ref.sessionId !== sessionId
            || snapshot.ref.localId !== edit.localId
        ) {
            return false;
        }
        const current = readPendingMessageComposerSnapshot(edit);
        return current.revision === snapshot.revision
            && current.ref.kind === snapshot.ref.kind
            && current.ref.sessionId === snapshot.ref.sessionId
            && current.ref.localId === snapshot.ref.localId
            && current.text === snapshot.text
            && sameStrictJsonValue(current.references, snapshot.references)
            && sameComposerAttachmentViews(current.attachments, snapshot.attachments);
    }, [readPendingMessageComposerSnapshot, sessionId]);
    const commitSessionComposerDocument = React.useCallback((
        input: Readonly<{
            expectedRevision: number;
            mutation: ComposerPresentationDocumentMutation;
        }>,
        targetRef: ComposerRefV1 = activeComposerRefRef.current,
    ): ComposerTransactionResultV1 => {
        if (targetRef.kind === 'pendingMessage') {
            const edit = pendingMessageEditRef.current;
            if (
                !edit
                || edit.localId !== targetRef.localId
                || targetRef.sessionId !== sessionId
            ) {
                return { status: 'conflict', currentRevision: 0 };
            }
            const owner = pendingComposerDocumentOwnerRef.current;
            if (!owner) return { status: 'composerUnavailable' };
            const result = owner.apply(input.expectedRevision, input.mutation);
            if (result.status !== 'applied') return result;
            const next = owner.read().document;
            const nextDocument = {
                text: next.text,
                mentions: next.structuredInputMentions,
                attachments: next.composerAttachments,
                revision: result.revision,
            } satisfies PendingMessageComposerEditState['document'];
            updatePendingMessageComposerDocument(() => nextDocument);
            return result;
        }

        const previous = existingSessionComposerOwner.read().document;
        const result = existingSessionComposerOwner.apply(input.expectedRevision, input.mutation);
        if (result.status !== 'applied') return result;
        const next = existingSessionComposerOwner.read().document;
        if (previous.text !== next.text) {
            composerTextStore.setPrompt(next.text);
        }
        if (!sameStrictJsonValue(previous.structuredInputMentions, next.structuredInputMentions)) {
            inputComposerPersistence.structuredInputPersistence.onMentionsChange(next.structuredInputMentions);
        }
        return result;
    }, [
        composerTextStore,
        existingSessionComposerOwner,
        inputComposerPersistence.structuredInputPersistence,
        sessionId,
        updatePendingMessageComposerDocument,
    ]);
    /** The words in the message box: an open pending-message edit, else the draft. An ended Session's Continue takes them along. */
    const readVisibleComposerText = React.useCallback(
        () => pendingMessageEditRef.current?.document.text ?? composerTextStore.getPrompt(), [composerTextStore]);
    const cancelPendingMessageEdit = React.useCallback(() => {
        const edit = pendingMessageEditRef.current;
        if (!edit) return;
        pendingMessageEditRef.current = null;
        pendingComposerDocumentOwnerRef.current = null;
        setPendingMessageEdit(null);
        clearPendingMessageEditDrainHold(edit);
    }, [clearPendingMessageEditDrainHold]);
    const pendingWithdrawalControllersRef = React.useRef(new Set<AbortController>());
    React.useEffect(() => () => {
        for (const controller of pendingWithdrawalControllersRef.current) controller.abort();
        pendingWithdrawalControllersRef.current.clear();
    }, [activeComposerRef, sessionAccountLifetime, sessionId]);
    const pendingRecoveryApproval = useActionApprovalContinuation({
        scopeKey: `${sessionAccountScopeKey}:${sessionId}`,
        serverId: sessionAccountScope?.serverId ?? sessionRouteServerId ?? '',
        onExecuted: () => {},
    });
    const handleEditPendingMessage = React.useCallback(async (request: PendingMessageEditRequest) => {
        if (externalSessionOperationShell.blocksNewOperation) return;
        // Removing is a withdrawal whose text comes back only with Undo. Where it can't, nothing happens here and the row asks.
        const removes = request.mode === 'remove';
        const requestedMode = request.mode === 'remove' ? 'withdraw' : request.mode;
        const mode = resolvePendingMessageEditMode(request.message, sessionAccountLifetime?.scope ?? null, session, requestedMode);
        if (mode === null || mode !== (requestedMode ?? 'edit')) return;
        // A row its Session reader hasn't opened holds a placeholder; the composer never takes it as text.
        if (request.message.pendingDecryption?.kind === 'loading') return;
        // The composer reopens what the reader SAW. A queued turn that expanded
        // review comments, attachments or a template into its transport text
        // kept the typed sentence in `displayText`, and editing the expansion is
        // editing something the user never wrote. The mention admission below
        // reads the same text, so a chip can never outlive its token.
        let editText = readMessageDisplayText(request);
        const messageMeta = readObjectRecord(request.message.rawRecord)?.meta;
        const attachmentHydration = hydratePendingMessageComposerAttachmentDrafts(messageMeta, editText, {
            preserveQueuedImages: mode === 'edit',
        });
        // An edit in place keeps the message's uploaded files and review comments; the composer can't take them back.
        const losesContent = mode === 'withdraw' && hasContentOutsideComposer(messageMeta);
        if (attachmentHydration.status !== 'ready' || losesContent) {
            if (removes) return;
            Modal.alert(
                t('common.error'),
                tLoose('session.pendingMessages.errors.editStructuredInputUnsupported'),
            );
            return;
        }
        editText = attachmentHydration.text ?? editText;

        const accountLifetime = sessionAccountLifetime;
        const hydratedComposerMentions = composerStructuredMentionsFromReferences({
            references: attachmentHydration.mentions ?? [],
            existing: [],
        });
        if (mode === 'withdraw') {
            if (!accountLifetime || !accountLifetime.isCurrent()) return;
            const cancellation = new AbortController();
            // A removal the person pressed goes on after they leave the Session; its Undo follows them.
            if (!removes) pendingWithdrawalControllersRef.current.add(cancellation);
            const retirement = accountLifetime.onRetire(() => cancellation.abort());
            let recovery;
            try { recovery = await withdrawPendingMessageToComposerWithActionApproval({
                composer: existingSessionComposerOwner,
                document: {
                    text: editText,
                    structuredInputMentions: hydratedComposerMentions,
                    composerAttachments: attachmentHydration.attachments,
                },
                isCurrent: removes ? () => accountLifetime.isCurrent() : isActiveComposerPresentationCurrent,
                ...(removes ? { offerRestore: (restore: () => boolean) => {
                    const key = `pending-message-removed:${request.message.localId ?? request.id}`;
                    publishPresentationNotice({ key, severity: 'info', message: t('session.pendingMessages.removed'), undo: {
                        label: t('common.undo'), run: () => {
                            if (!restore()) {
                                publishPresentationNotice({ key, severity: 'error', message: t('session.pendingMessages.errors.restoreFailed') });
                                return;
                            }
                            if (pendingMessageEditRef.current || !isActiveComposerPresentationCurrent()) return;
                            notifyComposerPresentationTargetChanged({ kind: 'session', sessionId });
                            composerFocusRequestRef.current?.();
                        },
                    } });
                } } : {}),
                actionExecutor: request.withdrawalConfirmed ? { execute: actionExecutor.executeConfirmed } : actionExecutor,
                scope: accountLifetime.scope,
                signal: cancellation.signal,
                registerApproval: pendingRecoveryApproval.requestApproval,
                withdrawInput: {
                        sessionId,
                        localId: request.message.localId ?? request.id,
                        ...(sessionRouteServerId ? { serverId: sessionRouteServerId } : {}),
                        ...(request.message.recipient ? { targetExecutionRunId: request.message.recipient.runId } : {}),
                },
                context: {
                        surface: 'ui', defaultSessionId: sessionId, serverId: sessionRouteServerId,
                        ...(sessionAccountScope ? { expectedAccountId: sessionAccountScope.accountId } : {}),
                },
            }); } finally {
                retirement.dispose();
                pendingWithdrawalControllersRef.current.delete(cancellation);
            }
            if (recovery.status === 'restored') {
                cancelPendingMessageEdit();
                if (!sessionAccountScope) composerTextStore.setPrompt(existingSessionComposerOwner.read().document.text);
                notifyComposerPresentationTargetChanged({ kind: 'session', sessionId });
                composerFocusRequestRef.current?.();
            }
            return recovery;
        }
        const previousEdit = pendingMessageEditRef.current;
        if (!accountLifetime || !accountLifetime.isCurrent()) return;
        const holdId = previousEdit?.pendingId === request.id ? previousEdit.holdId : randomUUID();
        let releasePresence: () => void;
        try {
            releasePresence = previousEdit?.pendingId === request.id ? previousEdit.releasePresence
                : await registerSessionPendingMessageEdit({ serverId: accountLifetime.scope.serverId, sessionId }, holdId, accountLifetime);
        } catch {
            Modal.alert(t('common.error'), t('session.pendingMessages.errors.updateFailed'));
            return;
        }
        if (!accountLifetime.isCurrent() || pendingMessageEditRef.current !== previousEdit) {
            releasePresence();
            return;
        }
        if (previousEdit && previousEdit.pendingId !== request.id) {
            clearPendingMessageEditDrainHold(previousEdit);
        }
        if (previousEdit?.pendingId !== request.id) {
            // A successor identity belongs to the row that exposed it.
            pendingComposerEditExposedSuccessorRef.current = null;
        }
        const localId = request.message.localId ?? request.id;
        const pendingRef = { kind: 'pendingMessage' as const, sessionId, localId };
        const pendingOwner = createPendingMessageComposerDocumentOwner({
            ref: pendingRef,
            initialDocument: {
                text: editText,
                structuredInputMentions: hydratedComposerMentions,
                composerAttachments: attachmentHydration.attachments,
            },
            isCurrent: () => {
                const current = pendingMessageEditRef.current;
                return current?.localId === localId
                    && (accountLifetime === null || accountLifetime.isCurrent());
            },
        });
        const document = {
            text: editText,
            mentions: hydratedComposerMentions,
            attachments: attachmentHydration.attachments,
            revision: pendingOwner.read().revision,
        } satisfies PendingMessageComposerEditState['document'];
        const nextEdit: PendingMessageComposerEditState = {
            pendingId: request.id,
            localId,
            holdId,
            releasePresence,
            accountScope: accountLifetime?.scope ?? null,
            accountLifetime,
            document,
            admittedDocument: document,
            admittedActionKind: request.message.pendingRequestedAction?.kind,
        };
        pendingComposerDocumentOwnerRef.current = pendingOwner;
        pendingMessageEditRef.current = nextEdit;
        setPendingMessageEdit(nextEdit);
        notifyComposerPresentationTargetChanged({
            kind: 'pendingMessage',
            sessionId,
            localId: nextEdit.localId,
        });
    }, [
        actionExecutor,
        cancelPendingMessageEdit,
        composerTextStore,
        existingSessionComposerOwner,
        isActiveComposerPresentationCurrent,
        pendingRecoveryApproval.requestApproval,
        sessionAccountLifetime,
        sessionAccountScope,
        sessionRouteServerId,
        clearPendingMessageEditDrainHold,
        externalSessionOperationShell.blocksNewOperation,
        session,
        sessionId,
    ]);
    React.useEffect(() => {
        const edit = pendingMessageEditRef.current;
        // A Save under way settles first: an accepted one clears the editor itself.
        if (!edit || isComposerSending) return;
        const queued = pendingMessages.find((pending) =>
            pending.id === edit.pendingId || pending.localId === edit.pendingId
        );
        const actionKind = queued?.pendingRequestedAction?.kind;
        // Send now goes ahead of an open edit, whose hold would keep the message waiting.
        const sentDuringEdit = actionKind !== edit.admittedActionKind && (actionKind === 'send_now' || actionKind === 'steer_now');
        if (queued && !sentDuringEdit) return;

        const editedRef = pendingComposerDocumentOwnerRef.current?.ref;
        pendingMessageEditRef.current = null;
        pendingComposerDocumentOwnerRef.current = null;
        pendingComposerEditExposedSuccessorRef.current = null;
        setPendingMessageEdit(null);
        clearPendingMessageEditDrainHold(edit);
        // The message was removed or sent: changes typed here stay as the Session's draft.
        const { document, admittedDocument, accountLifetime } = edit;
        if (editedRef?.kind !== 'pendingMessage' || editedRef.sessionId !== sessionId
            || accountLifetime?.isCurrent() !== true || (document.text === admittedDocument.text
            && sameStrictJsonValue(document.attachments, admittedDocument.attachments))) return;
        if (appendMessageToComposer(existingSessionComposerOwner, { text: document.text,
            structuredInputMentions: document.mentions, composerAttachments: document.attachments }).status !== 'applied') return;
        Modal.alert(t('session.pendingMessages.errors.editedMessageGoneTitle'), t('session.pendingMessages.errors.editedMessageGoneBody'));
    }, [clearPendingMessageEditDrainHold, existingSessionComposerOwner, isComposerSending, pendingMessages, sessionId]);
    React.useEffect(() => {
        if (!pendingMessageEdit) return;
        publishPendingMessageEditDrainHold(pendingMessageEdit);
    }, [pendingMessageEdit?.holdId, pendingMessageEdit?.pendingId, publishPendingMessageEditDrainHold]);
    React.useEffect(() => () => {
        const edit = pendingMessageEditRef.current;
        if (!edit) return;
        clearPendingMessageEditDrainHold(edit);
    }, [clearPendingMessageEditDrainHold]);
    const preparePendingComposerAdmissionCandidate = React.useCallback((
        edit: PendingMessageComposerEditState,
        snapshot: ComposerSubmissionSnapshot,
    ): Readonly<{
        attachments: readonly ComposerAttachmentDraftV1[];
        localId: string;
        replacementLocalId?: string;
    }> => {
        const attachments = snapshot.attachments.map(composerAttachmentViewToDraft);
        const admittedByInstanceId = new Map(
            edit.admittedDocument.attachments.map((attachment) => [attachment.instanceId, attachment]),
        );
        const requiresPreparation = attachments.some((attachment) => {
            const admitted = admittedByInstanceId.get(attachment.instanceId);
            if (sameStrictJsonValue(admitted, attachment)) return false;
            const entry = resolveCurrentComposerAttachmentCatalogEntry(
                attachment,
                composerAttachmentAvailabilityEntriesById,
            );
            return entry?.definition.runtime?.prepareForSend === true;
        });
        const fingerprint = StrictJsonValueSchema.parse({
            text: snapshot.text,
            references: snapshot.references,
            attachments,
        });
        // One owner decides rotation. Preparation exposes the Message local id to
        // the contributor, so every later differing payload — text-only included —
        // must rotate rather than reuse an identity a plugin already saw.
        const rotation = decidePendingMessageComposerRotation({
            pendingId: edit.pendingId,
            fingerprint,
            requiresPreparation,
            exposed: pendingComposerEditExposedSuccessorRef.current,
            allocateLocalId: () => randomUUID(),
        });
        // Record the identity before any daemon callback; retried identical
        // snapshots keep it, while a changed payload gets a new candidate rather
        // than reusing a potentially admitted one.
        pendingComposerEditExposedSuccessorRef.current = rotation.exposed;
        return {
            localId: rotation.replacementLocalId ?? edit.pendingId,
            ...(rotation.replacementLocalId ? { replacementLocalId: rotation.replacementLocalId } : {}),
            attachments,
        };
    }, [
        composerAttachmentAvailabilityEntriesById,
    ]);

    const cloudAccount = React.useMemo(() => {
        if (!cloudSession || !agentId) return null;
        const purpose = readCloudCredential(resolveAgentUiBehavior(agentId).cloud)?.purpose.purpose;
        const service = currentSessionAgentCatalogEntry?.connectedAccounts?.find(account => account.purpose === purpose)?.service;
        return service ? { service, binding: boundConnectedServices?.bindingsByServiceId[buildQualifiedPluginContributionKey(service)] } : null;
    }, [agentId, boundConnectedServices, cloudSession, currentSessionAgentCatalogEntry]);
    const homeCloudAccount = React.useMemo(() => {
        // A provider's consent is the owner's to give, never offered to an Embed's visitor.
        if (isEmbedWindowContext() || !ownsSession || session.runtimePlacement?.kind !== 'home'
            || cloudAccount?.binding?.source !== 'connected' || cloudAccount.binding.selection !== 'profile') return null;
        return { service: cloudAccount.service, accountId: cloudAccount.binding.profileId };
    }, [cloudAccount, ownsSession, session.runtimePlacement?.kind]);
    const cloudConsentSessionKey = `${sessionAccountScopeKey}\u0000${sessionId}`;
    const [cloudConsentPrompt, setCloudConsentPrompt] = React.useState<{
        sessionKey: string; reason?: string; dismissedThrough?: number;
    } | null>(null);
    const currentCloudConsentPrompt = cloudConsentPrompt?.sessionKey === cloudConsentSessionKey ? cloudConsentPrompt : null;
    const latestCloudRefusal = homeCloudAccount ? pendingMessages.reduce<number | undefined>((latest, row) => {
        const issue = row.pendingDeliveryRuntimeIssue;
        return issue?.code === 'cloud_credential_missing' && (latest === undefined || issue.occurredAt > latest)
            ? issue.occurredAt : latest;
    }, undefined) : undefined;
    const showCloudConsent = React.useCallback((code: string | null | undefined, reason?: string | null) => {
        if (code !== 'cloud_credential_missing' || !homeCloudAccount || !sessionAccountLifetime?.isCurrent()) return false;
        setCloudConsentPrompt(previous => ({
            ...(previous?.sessionKey === cloudConsentSessionKey ? previous : null),
            sessionKey: cloudConsentSessionKey, reason: reason ?? t('common.requestFailed'),
        }));
        return true;
    }, [cloudConsentSessionKey, homeCloudAccount, sessionAccountLifetime, t]);
    const requestedCloudConsent = currentCloudConsentPrompt?.reason !== undefined
        || (latestCloudRefusal !== undefined
            && (currentCloudConsentPrompt?.dismissedThrough === undefined || latestCloudRefusal > currentCloudConsentPrompt.dismissedThrough));
    const homeCloudConsent = useHomeCloudConsent(sessionAccountScope, requestedCloudConsent ? homeCloudAccount : null, 'start');
    const homeCloudConsentTargets = React.useMemo(() => requestedCloudConsent && homeCloudAccount
        ? [{ key: 'cloud', target: { kind: 'account' as const, account: homeCloudAccount }, serviceTitle: currentAgentLabel }]
        : [], [currentAgentLabel, homeCloudAccount, requestedCloudConsent]);
    const { presentationsByKey: homeCloudConsentLabels } = useQualifiedConnectedAccountTargetPresentations({
        binding: homeCloudConsent.execution.binding, targets: homeCloudConsentTargets,
    });
    const dismissCloudConsent = () => setCloudConsentPrompt({ sessionKey: cloudConsentSessionKey,
        dismissedThrough: latestCloudRefusal });
    // Only the owner can save the Session's mode; anybody else's choice goes with their next message.
    const mayChooseEveryPermissionMode = ownsSession || session.access?.capabilities.approveRuntimePermissions === true;
    // Function to update permission mode
    const updatePermissionMode = React.useCallback((mode: PermissionMode) => {
        fireAndForget(applyPermissionModeSelection({
            sessionId,
            serverId: sessionRouteServerId,
            mode,
            applyTiming: !ownsSession || settings.sessionPermissionModeApplyTiming === 'next_prompt' ? 'next_prompt' : 'immediate',
            executeAction: actionExecutor.execute,
        }).catch((error: unknown) => presentSessionActionOutcome(error, sessionAccountLifetime)), { tag: 'SessionView.updatePermissionMode' });
    }, [actionExecutor, ownsSession, presentSessionActionOutcome, sessionAccountLifetime, sessionId, sessionRouteServerId, settings.sessionPermissionModeApplyTiming]);

    const approvalInvolvement = useSessionApprovalInvolvement({
        offered: ownsSession && !embedded,
        session,
        serverId: sessionRouteServerId,
        metadata: ownerMetadata,
        permissionMode,
        execute: actionExecutor.execute,
        onFailure: error => presentSessionActionOutcome(error, sessionAccountLifetime),
    });

    const applyAcpSessionModeOverride = React.useCallback((modeId: string, context?: { signal: AbortSignal; expectedAccountId: string }) =>
        applyOrderedComposerSelection(sessionId, sessionRouteServerId, async () => {
            context?.signal.throwIfAborted();
            requireActionSuccess(await actionExecutor.execute('session.mode.set', buildExistingSessionModeActionInput({
                sessionId,
                modeId,
                availableModeIds: sessionModeOptionIds,
            }), {
                surface: 'ui',
                defaultSessionId: sessionId,
                serverId: sessionRouteServerId,
                ...context,
            }));
        }), [actionExecutor, sessionId, sessionModeOptionIds, sessionRouteServerId]);
    const updateAcpSessionModeOverride = React.useCallback((modeId: string) => {
        fireAndForget(applyAcpSessionModeOverride(modeId)
            .catch((error: unknown) => presentSessionActionOutcome(error, sessionAccountLifetime)), { tag: 'SessionView.updateAcpSessionModeOverride' });
    }, [applyAcpSessionModeOverride, presentSessionActionOutcome, sessionAccountLifetime]);

    const publishAcpConfigOptionOverride = React.useCallback(async (configId: string, valueId: string) => {
        try {
            await applyOrderedComposerSelection(sessionId, sessionRouteServerId, () =>
                actionExecutor.execute(SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, buildExistingSessionConfigOptionActionInput({
                    sessionId,
                    configId,
                    valueId,
                }), {
                    surface: 'ui',
                    defaultSessionId: sessionId,
                    serverId: sessionRouteServerId,
                }).then(requireActionSuccess)
            );
            return true;
        } catch (error) {
            presentSessionActionOutcome(error, sessionAccountLifetime);
            return false;
        }
    }, [actionExecutor, presentSessionActionOutcome, sessionAccountLifetime, sessionId, sessionRouteServerId]);
    const updateAcpConfigOptionOverride = React.useCallback((configId: string, valueId: string) => {
        fireAndForget(publishAcpConfigOptionOverride(configId, valueId), { tag: 'SessionView.updateAcpConfigOptionOverride' });
    }, [publishAcpConfigOptionOverride]);

    const readSelectableModelActionInput = React.useCallback((
        ref: PersonalSessionModelRef | null,
        modelOptionsContext?: SessionModelOptionsContext,
        binding?: QualifiedConnectedAccountPurposeBindingV1,
    ) => {
        if (!agentId || !canSelectModel) return null;
        const mode = ref?.modelId ?? 'default';
        if (ref && !('source' in ref) && ref.providerConnectionId === null
            && !isModelSelectableForSession(agentId, composerOptionsInput, mode, modelOptionsContext ?? (cloudSession ? { hostedCatalog: true } : undefined))) return null;
        return buildExistingSessionModelActionInput({
            sessionId,
            ...(ref && 'source' in ref ? { modelSelection: ref, ...(binding ? { connectedAccountBinding: binding } : {}) }
                : { modelId: mode, providerConnectionId: ref?.providerConnectionId ?? null }),
            applyTiming: session.active === true ? 'next_prompt' : 'immediate',
        });
    }, [agentId, canSelectModel, cloudSession, composerOptionsInput, sessionId, session.active]);

    const requestModelSelection = React.useCallback(async (
        choice: ModelChoice,
        ref: PersonalSessionModelRef | null,
        modelOptionsContext?: SessionModelOptionsContext,
        binding?: QualifiedConnectedAccountPurposeBindingV1,
        effort?: string,
    ): Promise<boolean | 'exact_restart_required'> => {
        if (!agentId || !canSelectModel) return false;
        setModelTransitionFailure(null);
        const failureFallback = t(ref && isSessionModelRefSourceBound(ref)
            ? 'settingsProviders.models.connectionUnavailable'
            : 'common.requestFailed');
        const intentBaselineUpdatedAt = durableModelSelectionIntentUpdatedAt;
        const input = readSelectableModelActionInput(ref, modelOptionsContext, binding);
        if (!input) return false;
        replaceModelChoice(choice);
        const requested = ref ?? (providerAgentTargetKey
            ? { agentTargetKey: providerAgentTargetKey, providerConnectionId: null, modelId: 'default' } : null);
        const saved = sessionModelPickerValueFromRef(modelSelectionDisposition?.proposedSelectionV2?.ref
            ?? modelSelectionDisposition?.proposedSelection ?? modelSelectionDisposition?.activeRouteSelection);
        const armsChoice = session.active === true && requested !== null
            && sessionModelSelectionKey(saved) !== sessionModelSelectionKey(requested);
        if (session.active === true && requested) {
            // A computer that is away answers late or never, while Home still shows the Session as
            // running. The choice counts from the press.
            setModelTransitionActionRequired(armsChoice ? {
                status: 'armed', unanswered: true, requestedSelection: requested, intentBaselineUpdatedAt,
                ...(binding ? { connectedAccountBinding: binding } : {}),
            } : null);
        }
        try {
            const result = await actionExecutor.execute('session.model.set', input, {
                surface: 'ui',
                defaultSessionId: sessionId,
                serverId: sessionRouteServerId,
            });
            if (modelChoiceRef.current !== choice) return false;
            if (result.ok) {
                const value = result.result && typeof result.result === 'object' && !Array.isArray(result.result)
                    ? result.result : null;
                const transition = SessionModelTransitionResultV1Schema.safeParse(value && 'status' in value && value.status === 'armed'
                    ? { ok: true, status: value.status,
                        activeSelection: 'activeSelection' in value ? value.activeSelection : null,
                        requestedSelection: 'requestedSelection' in value ? value.requestedSelection : null }
                    : null);
                if (transition.success && transition.data.status === 'armed') {
                    setModelTransitionActionRequired({ status: 'armed',
                        requestedSelection: ref && 'source' in ref ? ref : transition.data.requestedSelection, intentBaselineUpdatedAt,
                        ...(binding ? { connectedAccountBinding: binding } : {}) });
                    return true;
                }
                setModelTransitionActionRequired(null);
                return true;
            }
            const transition = SessionModelTransitionResultV1Schema.safeParse({
                ok: false,
                ...(result.details && typeof result.details === 'object'
                    ? result.details
                    : {}),
            });
            if (
                transition.success
                && (
                    transition.data.status === 'restart_required'
                    || transition.data.status === 'reconciliation_required'
                )
            ) {
                const exactRestart = transition.data.status === 'restart_required' && ref && 'source' in ref && binding
                    ? { scopeKey: sessionAccountScopeKey, sessionId, model: {
                        modelRef: ref, binding, ...(effort === undefined ? {} : { reasoningEffort: effort }),
                    } }
                    : undefined;
                setModelTransitionActionRequired({
                    status: transition.data.status,
                    requestedSelection: ref && 'source' in ref ? ref : transition.data.requestedSelection,
                    intentBaselineUpdatedAt,
                    ...(binding ? { connectedAccountBinding: binding } : {}),
                    ...(exactRestart ? { exactRestart } : {}),
                    ...(transition.data.status === 'reconciliation_required' ? {
                        failureCause: transition.data.failureCause,
                        activeSelection: transition.data.activeSelection,
                    } : {}),
                });
                return exactRestart ? 'exact_restart_required' : true;
            }
            // A message can carry the choice while the computer is away.
            if (choice.carried && result.errorCode === 'owner_unavailable') return true;
            if (armsChoice && requested && !('source' in requested)
                && (result.errorCode === 'server_unreachable'
                    || (result.errorCode === 'owner_unavailable' && machineReachability === 'unreachable'))) return true;
            setModelTransitionActionRequired(null);
            if (presentUnavailableModelTransition(result)) return false;
            const recovery = transition.success && !transition.data.ok
                ? presentModelChangeFailureCause(transition.data.status, transition.data.failureCause, transition.data.requestedSelection?.modelId)
                : null;
            if (recovery?.recovery === 'choose_model') {
                Modal.alert(t('common.error'), recovery.message, [
                    { text: t('common.cancel'), style: 'cancel' },
                    { text: t('session.providerBinding.chooseModelAction'), onPress: openSessionModelPicker },
                ]);
                return false;
            }
            Modal.alert(t('common.error'), resolveActionExecutionFailureMessage(result, failureFallback) ?? failureFallback);
            return false;
        } catch (error) {
            if (modelChoiceRef.current !== choice) return false;
            setModelTransitionActionRequired(null);
            Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(error, failureFallback));
            return false;
        }
    }, [
        actionExecutor,
        agentId,
        canSelectModel,
        openSessionModelPicker,
        presentUnavailableModelTransition,
        durableModelSelectionIntentUpdatedAt,
        machineReachability,
        modelSelectionDisposition,
        providerAgentTargetKey,
        session.active,
        sessionAccountScopeKey,
        sessionId,
        sessionRouteServerId,
        readSelectableModelActionInput,
        replaceModelChoice,
    ]);
    const publishModelSelection = React.useCallback(async (
        ref: PersonalSessionModelRef | null,
        modelOptionsContext?: SessionModelOptionsContext,
        binding?: QualifiedConnectedAccountPurposeBindingV1,
        effort?: string,
    ): Promise<boolean> => {
        const choice = createModelChoice();
        try {
            const outcome = await requestModelSelection(choice, ref, modelOptionsContext, binding, effort);
            choice.settle(outcome !== false);
            if (outcome !== true || effort === undefined) return outcome !== false;
            return await publishAcpConfigOptionOverride(PROVIDER_REASONING_EFFORT_OPTION_ID, effort);
        } finally { choice.settle(false); }
    }, [publishAcpConfigOptionOverride, requestModelSelection]);
    const publishTeamCredentialModelSelection = React.useCallback(async (
        teamCredentialModel: TeamCredentialProviderModelSelectionV1,
    ): Promise<boolean> => {
        setModelTransitionFailure(null);
        const intentBaselineUpdatedAt = durableModelSelectionIntentUpdatedAt;
        const resourceKey = `${teamCredentialModel.teamId}:${teamCredentialModel.resourceId}`;
        const selectedResource = teamCredentialCatalog.resources.find((resource) => (
            resource.id === teamCredentialModel.resourceId
            && resource.teamId === teamCredentialModel.teamId
            && resource.resourceRevision === teamCredentialModel.expectedResourceRevision
        ));
        if (teamCredentialResourcesEnabled && (!selectedResource
            || !(teamCredentialCatalog.resourceStatusByKey.get(resourceKey)?.kind === 'current')
            || !resourceHasAvailableTeamCredentialProviderModel(selectedResource, teamCredentialModel))) {
            Modal.alert(t('common.error'), t('settingsProviders.models.connectionUnavailable'));
            return false;
        }
        const admitted = selectedResource
            ? admitTeamCredentialSelection({
                resource: selectedResource,
                deliveryMode: teamCredentialModel.deliveryMode,
                selection: teamCredentialModel,
                isCurrent: () => !teamCredentialResourcesEnabled || ((teamCredentialSelectionCatalogRef.current.resourceStatusByKey.get(resourceKey)?.kind === 'current')
                    && teamCredentialSelectionCatalogRef.current.resources.some((resource) => (
                        resource.id === teamCredentialModel.resourceId
                        && resource.teamId === teamCredentialModel.teamId
                        && resourceHasAvailableTeamCredentialProviderModel(resource, teamCredentialModel)
                    ))),
            })
            : undefined;
        if (admitted === null) return false;
        // This press replaces a choice that is still waiting for its answer.
        replaceModelChoice(null);
        try {
            const result = await actionExecutor.execute('session.model.set', buildExistingSessionModelActionInput({
                sessionId,
                teamCredentialModel,
                ...(teamCredentialModel.teamId !== null && admitted?.consequence.visibilityRequirement === 'team_visibility_required'
                    ? { teamVisibilityGrantConsent: { teamId: teamCredentialModel.teamId } }
                    : {}),
            }), {
                surface: 'ui',
                defaultSessionId: sessionId,
                serverId: sessionRouteServerId,
            });
            if (result.ok) {
                setModelTransitionActionRequired(null);
                return true;
            }
            const details = result.details && typeof result.details === 'object'
                ? result.details as Record<string, unknown>
                : null;
            if (details?.status === 'restart_required') {
                // The Home committed this Team selection; only the process that
                // is already running has not adopted it. That is the same fact
                // a personal Provider transition reports, so it reaches the same
                // explicit restart affordance instead of silently restarting
                // somebody's running session or being reported as a failure.
                setModelTransitionActionRequired({
                    status: 'restart_required',
                    requestedSelection: teamCredentialModel,
                    intentBaselineUpdatedAt,
                });
                return true;
            }
            setModelTransitionActionRequired(null);
            if (details?.status === 'team_resource_active_transition_unsupported') {
                // Nothing was saved: the session started running between the
                // read and the write. Saying the connection is unavailable would
                // describe a different, unrecoverable problem.
                Modal.alert(t('common.error'), t('teams.credentials.selection.activeTransitionUnsupported'));
                return false;
            }
            const fallback = t('settingsProviders.models.connectionUnavailable');
            Modal.alert(t('common.error'), resolveActionExecutionFailureMessage(result, fallback, { closedCodesOnly: true }) ?? fallback);
        } catch {
            setModelTransitionActionRequired(null);
            Modal.alert(t('common.error'), t('settingsProviders.models.connectionUnavailable'));
        }
        return false;
    }, [actionExecutor, canSelectModel, durableModelSelectionIntentUpdatedAt, sessionId, sessionRouteServerId, teamCredentialCatalog, teamCredentialResourcesEnabled]);

    // Function to update a native model mode (only for agents that expose model selection in the UI).
    const updateModelMode = React.useCallback((mode: ModelMode) => {
        if (!providerAgentTargetKey) return;
        void publishModelSelection(mode === 'default'
            ? null
            : { agentTargetKey: providerAgentTargetKey, providerConnectionId: null, modelId: mode });
    }, [providerAgentTargetKey, publishModelSelection]);
    const existingSessionNativeModels = React.useMemo(() => (
        agentId ? getModelOptionsForSession(agentId, composerOptionsInput) : []
    ), [agentId, composerOptionsInput]);
    // The runner has accepted this intent for the next prompt. Use its receipt
    // until the existing transition bridge yields to the durable metadata echo.
    const armedPickerSelection = visibleLocalModelTransitionActionRequired?.status === 'armed'
        ? visibleLocalModelTransitionActionRequired.requestedSelection
        : null;
    const armedModelRef = armedPickerSelection && !isTeamCredentialProviderModelPickerValue(armedPickerSelection)
        ? armedPickerSelection
        : null;
    const pickerTeamCredentialModel = armedModelRef ? null : selectedTeamCredentialModel;
    const armedConnectedAccountRef = armedModelRef && 'source' in armedModelRef ? armedModelRef : null;
    const appliedRoute = modelSelectionDisposition?.activeRouteSelection ?? modelSelectionDisposition?.lastAppliedRouteSelection;
    const proposedRoute = modelSelectionDisposition?.proposedSelectionV2?.ref;
    const pickerRoute = proposedRoute ?? appliedRoute;
    const selectedConnectedAccount = armedModelRef ? armedConnectedAccountRef
        : !pickerTeamCredentialModel && pickerRoute && 'source' in pickerRoute && pickerRoute.source === 'connected_account'
            ? pickerRoute : null;
    const selectedConnectedAccountBinding = React.useMemo(() => {
        if (!selectedConnectedAccount) return undefined;
        if (armedConnectedAccountRef) {
            const binding = visibleLocalModelTransitionActionRequired?.connectedAccountBinding;
            if (binding) return binding;
        }
        const bindings = proposedRoute === selectedConnectedAccount && modelSelectionDisposition?.selectionTransitionPending
            ? readSessionConnectedAccountRouteBindings({ selection: selectedConnectedAccount, metadata: ownerMetadata,
                agentId, projection: declarationProjection })
            : appliedConnectedAccountBindings;
        return bindings.find(binding => qualifiedPurposeKey(binding.purpose) === qualifiedPurposeKey(selectedConnectedAccount.purpose));
    }, [agentId, appliedConnectedAccountBindings, armedConnectedAccountRef, declarationProjection,
        modelSelectionDisposition?.selectionTransitionPending, ownerMetadata, proposedRoute, selectedConnectedAccount,
        visibleLocalModelTransitionActionRequired?.connectedAccountBinding]);
    const armedLegacyModelRef = armedModelRef && 'providerConnectionId' in armedModelRef ? armedModelRef : null;
    const existingSessionSelectedModelRef = React.useMemo<ProviderBoundModelRef | null>(() => (
        armedLegacyModelRef
        ?? providerModelSelection?.ref
        ?? (providerAgentTargetKey && modelMode !== 'default'
            ? { agentTargetKey: providerAgentTargetKey, providerConnectionId: null, modelId: modelMode }
            : null)
    ), [armedLegacyModelRef, modelMode, providerAgentTargetKey, providerModelSelection?.ref]);
    const boundProviderModel = modelSelectionDisposition?.boundProviderModel;
    const existingSessionReportedModel = React.useMemo(() => {
        if (observedSelectionAfterPublicationRefusal) {
            return { ref: observedSelectionAfterPublicationRefusal, status: 'running' as const };
        }
        const reportedSelection = modelSelectionDisposition?.reportedSelection ?? null;
        const reportedStatus = modelSelectionDisposition?.reportedSelectionStatus ?? null;
        if (!reportedStatus) return null;
        const reportedRoute = modelSelectionDisposition?.lastAppliedRouteSelection;
        if (reportedRoute && 'source' in reportedRoute && reportedRoute.source === 'connected_account') {
            return {
                ref: reportedRoute,
                status: reportedStatus,
                connectedAccountBinding: appliedConnectedAccountBindings.find(binding =>
                    qualifiedPurposeKey(binding.purpose) === qualifiedPurposeKey(reportedRoute.purpose)),
            };
        }
        if (!reportedSelection) return null;
        const canonicalReportedSelection = modelSelectionDisposition?.reportedTeamCredentialModel ?? resolveCanonicalNativeModelSelectionRef(
            existingSessionNativeModels,
            reportedSelection,
        );
        return {
            ref: canonicalReportedSelection,
            ...(boundProviderModel && sessionModelSelectionKey(boundProviderModel.ref) === sessionModelSelectionKey(reportedSelection)
                ? { label: boundProviderModel.label }
                : {}),
            status: reportedStatus,
        };
    }, [
        appliedConnectedAccountBindings,
        existingSessionNativeModels,
        modelSelectionDisposition,
        boundProviderModel,
        observedSelectionAfterPublicationRefusal,
    ]);
    const providerSettings = useProviderSettings(sessionAccountScope);
    const existingSessionHiddenNativeModelKeys = React.useMemo(() => hiddenModelVisibilityKeys(
        providerSettings,
        { providersFeatureEnabled },
    ), [providersFeatureEnabled, providerSettings]);
    const modelPickerPresentation = React.useMemo(() => (
        providersFeatureEnabled && providerAgentTargetKey && existingSessionSelectedModelRef?.providerConnectionId
            ? {
                agentTargetKey: providerAgentTargetKey,
                declarationContext,
                nativeModels: existingSessionNativeModels,
                providerGroups: providerModelProjection.shownData?.groups ?? EMPTY_SESSION_MODEL_PROJECTION_GROUPS,
                hiddenNativeModelKeys: existingSessionHiddenNativeModelKeys,
                providerProjectionAuthoritative: providerModelProjection.status === 'success',
                providerProjectionFailed: providerModelProjection.status === 'error',
                providerProjectionOnDemand: true,
                selected: existingSessionSelectedModelRef,
                boundProviderModel,
                currentSelectionRecovery: providerModelProjection.data?.currentSelectionRecovery,
                fallbackLabel: t('agentInput.model.unavailable'),
                fieldLabel: t('newSession.selectModelTitle'),
            }
            : undefined
    ), [boundProviderModel, declarationContext, existingSessionHiddenNativeModelKeys, existingSessionNativeModels, existingSessionSelectedModelRef,
        providerAgentTargetKey, providerModelProjection.data, providerModelProjection.shownData, providerModelProjection.status, providersFeatureEnabled]);
    const cloudOwnerMetadata = session[SESSION_OWNER_METADATA_PROJECTION]?.ownerMetadata;
    const cloudModelDiscovery = React.useMemo(() => homeCloudSession && cloudOwnerMetadata && sessionAccountScope
        ? readHomeCloudSessionModelDiscovery(cloudOwnerMetadata, sessionAccountScope) : undefined,
    [cloudOwnerMetadata, homeCloudSession, sessionAccountScope]);
    const resolveSessionModelDiscoveryContext = React.useCallback((settings: Readonly<Record<string, unknown>>): SessionModelDiscoveryContext => {
        const target = resolveSessionActionDefaultTarget(sessionActionDefaultBackend);
        const selectedMachineId = homeCloudSession ? null : controlMachineTarget?.machineId ?? machineId ?? null;
        return {
            ...buildSessionModelDiscoveryContext({
                target, agentId, machineId: selectedMachineId, serverId: sessionRouteServerId,
                directory: liveAuthoringContext.snapshot.directory,
                profileId: liveComposerState.profileId,
                metadata: ownerMetadata, settings, accountScope: sessionAccountScope,
                enabled: canSelectModel,
            }),
            selectedMachineOffline: selectedMachineId !== null && selectedMachineId === machineId && machineReachability === 'unreachable',
            retainedCloudSession: cloudSession,
            ...(cloudModelDiscovery ? { homeCloudModels: cloudModelDiscovery, backendTargetKey: cloudModelDiscovery.targetKey } : {}),
        };
    }, [sessionActionDefaultBackend, agentId, controlMachineTarget?.machineId, machineId, machineReachability, sessionRouteServerId, cloudModelDiscovery, cloudSession, homeCloudSession,
        liveAuthoringContext.snapshot.directory, liveComposerState.profileId, canSelectModel, ownerMetadata, sessionAccountScope]);
    const existingSessionModelOptionOverrides = React.useMemo(() => readSessionOptionValues(composerOptionsInput), [composerOptionsInput]);
    const existingSessionSourceBrowse = React.useMemo(() => ({
        machineId: typeof machineId === 'string' ? machineId : null,
        serverId: sessionRouteServerId,
    }), [machineId, sessionRouteServerId]);
    const publishFavoriteModelSelection = React.useCallback(async (
        ref: PersonalSessionModelRef | null,
        effort?: string,
        modelOptionsContext?: SessionModelOptionsContext,
        binding?: QualifiedConnectedAccountPurposeBindingV1,
    ) => {
        hapticsLight();
        return publishModelSelection(ref, modelOptionsContext, binding, effort);
    }, [publishModelSelection]);
    const existingSessionModelPicker = React.useMemo(() => {
        if (modelChoiceByOwner) return undefined;
        if (!agentId || !modelPickerAgentTargetKey) return embedded?.allowedModels ? null : undefined;
        const pickerConnectedServices = boundConnectedServices ?? (connectedFavoriteModels.length > 0 ? EMPTY_PICKER_CONNECTED_SERVICES : null);
        const includeProviderConnectedAccounts = providersFeatureEnabled && !embedded?.allowedModels && pickerConnectedServices !== null;
        return <SessionModelDiscoveryDetail
            agentId={agentId}
            machineId={controlMachineTarget?.machineId ?? machineId ?? null}
            accountScope={sessionAccountScope}
            composerOptionsInput={composerOptionsInput}
            discovery={resolveSessionModelDiscoveryContext}
            selectedModelId={pickerTeamCredentialModel || selectedConnectedAccount || existingSessionSelectedModelRef?.providerConnectionId
                ? null : existingSessionSelectedModelRef?.modelId ?? 'default'}
            renderDetail={({ modelOptions: existingSessionNativeModels, modelOptionsContext, canEnterCustomModel, probe, connectedServices }) => {
                const existingSessionSelectedModelOptionControls = (() => {
                    if (!agentId) return null;
                    if (selectedConnectedAccount || existingSessionSelectedModelRef?.providerConnectionId) return null;
                    if (modelOptionsContext.hostedCatalog) {
                        return computeOfferedModelOptionControls({
                            providerId: agentId,
                            modelId: existingSessionSelectedModelRef?.modelId ?? 'default',
                            modelOptions: existingSessionNativeModels,
                            optionValues: existingSessionModelOptionOverrides,
                        });
                    }
                    return computeSessionModelConfigOptionControls({
                        agentId,
                        metadata: composerOptionsInput,
                        modelId: existingSessionSelectedModelRef?.modelId ?? 'default',
                        modelOptions: existingSessionNativeModels,
                    });
                })();
                const savedProjection = providerModelProjection.data?.combinedProjection?.savedConnections;
                const projectedProviderGroups = providersFeatureEnabled
                    ? providerModelProjection.shownData?.groups ?? EMPTY_SESSION_MODEL_PROJECTION_GROUPS
                    : EMPTY_SESSION_MODEL_PROJECTION_GROUPS;
                // The embedded arm's `allowedModels` narrows the picker through the same model hide
                // keys the picker already applies; it never adds a model.
                const embeddedModelNarrowing = narrowSessionModelPickerToAllowedModels({
                    allowedModels: embedded?.allowedModels,
                    agentTargetKey: modelPickerAgentTargetKey,
                    nativeModels: existingSessionNativeModels,
                    providerGroups: projectedProviderGroups,
                    hiddenNativeModelKeys: existingSessionHiddenNativeModelKeys,
                });
                const providerGroups = embeddedModelNarrowing?.providerGroups ?? projectedProviderGroups;
                const selectedRef = resolveCanonicalNativeModelSelectionRef(
                    existingSessionNativeModels,
                    existingSessionSelectedModelRef,
                );
                const selectModel = (ref: PersonalSessionModelRef | null, effort?: string, binding?: QualifiedConnectedAccountPurposeBindingV1) => (
                    publishFavoriteModelSelection(
                        resolveCanonicalNativeModelSelectionRef(existingSessionNativeModels, ref),
                        effort,
                        modelOptionsContext,
                        binding,
                    )
                );
                return (
                    <ExistingSessionModelPicker
                        notes={modelTransitionFailureText ? [modelTransitionFailureText] : undefined}
                        backend={sessionActionDefaultBackendEntry}
                        sessionAccountScope={sessionAccountScope}
                        canEditFavorites={hasWriteAccess && !embedded}
                        fillAvailableSpace
                        multiColumn
                        agentTargetKey={modelPickerAgentTargetKey}
                        connectedServices={includeProviderConnectedAccounts ? pickerConnectedServices : connectedServices}
                        includeProviderConnectedAccounts={includeProviderConnectedAccounts}
                        declarationContext={declarationContext}
                        nativeModels={existingSessionNativeModels}
                        providerGroups={providerGroups}
                        teamCredentialResources={embeddedModelNarrowing ? EMPTY_TEAM_CREDENTIAL_RESOURCES : teamCredentialCatalog.resources}
                        teamCredentialDisplayNames={teamCredentialCatalog.displayNames}
                        teamNameById={teamCredentialCatalog.teamNameById}
                        homeNameByTeamId={teamCredentialCatalog.homeNameByTeamId}
                        teamCredentialResourceStatusByKey={teamCredentialCatalog.resourceStatusByKey}
                        teamCredentialCatalogCondition={teamCredentialCatalog.condition}
                        providerProjectionAuthoritative={providerModelProjection.status === 'success'}
                        providerProjectionResolving={providerModelProjection.status === 'pending'}
                        projectionError={providersFeatureEnabled ? providerModelProjection.error : null}
                        projectionFailures={providersFeatureEnabled ? providerModelProjection.refreshFailures : []}
                        pendingAccountSources={providersFeatureEnabled ? providerModelProjection.shownData?.pendingAccountSources : undefined}
                        retryProjection={providersFeatureEnabled ? providerModelProjection.refresh : null}
                        projectionApproval={providersFeatureEnabled ? providerModelProjection.pendingApproval : null}
                        combinedProjection={providersFeatureEnabled
                            ? providerModelProjection.shownData?.combinedProjection
                            : undefined}
                        combinedProjectionRequested={providersFeatureEnabled
                            ? providerModelProjection.combinedProjectionRequested
                            : false}
                        currentSelectionRecovery={providersFeatureEnabled
                            ? savedProjection
                                ? (savedProjection.status === 'success'
                                    ? providerModelProjection.data?.currentSelectionRecovery ?? null
                                    : null)
                                : providerModelProjection.data?.currentSelectionRecovery ?? null
                            : null}
                        hiddenNativeModelKeys={embeddedModelNarrowing?.hiddenNativeModelKeys ?? existingSessionHiddenNativeModelKeys}
                        // A model-restricted embed offers only its allowed models, so it names no other source.
                        hiddenSources={providersFeatureEnabled && !embeddedModelNarrowing
                            ? providerModelProjection.shownData?.hiddenSources
                            : undefined}
                        sourceBrowse={providersFeatureEnabled && !embeddedModelNarrowing
                            ? existingSessionSourceBrowse
                            : undefined}
                        // A model-restricted embed refuses the automatic choice, so it is not offered, and an
                        // automatic selection shows the first allowed model (plan 04 §4.6).
                        allowAutomatic={embeddedModelNarrowing?.allowAutomatic ?? true}
                        canEnterCustomValue={embeddedModelNarrowing?.canEnterCustomValue}
                        selected={embeddedModelNarrowing && embedded?.allowedModels
                            // The model the next message runs on: the Session's own when allowed, else the
                            // first allowed one (the outgoing record applies the same protocol rule).
                            ? readEffectiveAllowedModelRef(embedded.allowedModels, selectedRef, modelPickerAgentTargetKey)
                            : selectedConnectedAccount ?? selectedRef ?? null}
                        selectedConnectedAccountBinding={selectedConnectedAccountBinding}
                        selectedTeamCredentialModel={pickerTeamCredentialModel}
                        reportedModel={modelOptionsContext.hostedCatalog && existingSessionReportedModel
                            && !('source' in existingSessionReportedModel.ref)
                            && !findModelOptionForEffectiveModelId(existingSessionNativeModels, existingSessionReportedModel.ref.modelId)
                            ? null : existingSessionReportedModel}
                        canEnterCustomNativeValue={canEnterCustomModel}
                        onSelectFavoriteModel={canSelectModel ? selectModel : undefined}
                        // Model options (Thinking, effort) are Session settings, not the model grant.
                        selectedOptionControls={hasWriteAccess ? existingSessionSelectedModelOptionControls ?? undefined : undefined}
                        onSelectOptionControlValue={updateAcpConfigOptionOverride}
                        // The Session's option intent lets the selected card show the values it runs with.
                        // Writing it needs write access, the same as the selected card's live controls.
                        modelOptionOverrides={hasWriteAccess ? existingSessionModelOptionOverrides : undefined}
                        probe={mergeOptionPickerProbes([probe, teamCredentialCatalog.probe, providersFeatureEnabled
                            ? providerModelProjection.loading
                                ? { phase: 'loading' }
                                : { phase: 'idle', onRefresh: () => { void providerModelProjection.refresh(); } }
                            : undefined])}
                        onSelect={(ref, binding) => {
                            if (ref && 'source' in ref) {
                                return binding ? publishModelSelection(ref, modelOptionsContext, binding) : false;
                            }
                            return selectModel(ref);
                        }}
                        onSelectTeamCredentialModel={(selection) => {
                            hapticsLight();
                            return publishTeamCredentialModelSelection(selection);
                        }}
                        onRecoverTeamCredentialResource={(resource) => {
                            router.push(admitInternalRouteHref(credentialShareRecoveryPath({
                                serverId: sessionRouteServerId,
                                teamId: resource.teamId,
                            }, resource.id, resource.sourcePresentation?.kind)));
                        }}
                    />
                );
            }}
        />;
    }, [
        agentId,
        boundConnectedServices,
        connectedFavoriteModels.length,
        declarationContext,
        resolveSessionModelDiscoveryContext,
        existingSessionHiddenNativeModelKeys,
        existingSessionNativeModels,
        existingSessionReportedModel,
        existingSessionSelectedModelRef,
        existingSessionSourceBrowse,
        selectedConnectedAccount,
        pickerTeamCredentialModel,
        modelMode,
        modelPickerAgentTargetKey,
        providerAgentTargetKey,
        providerModelProjection.data,
        providerModelProjection.shownData,
        providerModelProjection.error,
        providerModelProjection.loading,
        providerModelProjection.pendingApproval,
        providerModelProjection.refresh,
        providerModelProjection.refreshFailures,
        providerModelProjection.status,
        providerModelProjection.combinedProjectionRequested,
        providerModelSelection?.ref,
        providersFeatureEnabled,
        router,
        sessionRouteServerId,
        publishTeamCredentialModelSelection,
        teamCredentialCatalog.probe, teamCredentialCatalog.resourceStatusByKey,
        teamCredentialCatalog.homeNameByTeamId,
        teamCredentialCatalog.displayNames, teamCredentialCatalog.resources,
        teamCredentialCatalog.teamNameById,
        updateAcpConfigOptionOverride,
        ownerMetadata,
        embedded,
        composerOptionsInput,
        hasWriteAccess,
        existingSessionModelOptionOverrides,
        modelChoiceByOwner,
        canSelectModel,
        publishFavoriteModelSelection,
        selectedConnectedAccountBinding,
        publishModelSelection,
        sessionActionDefaultBackendEntry,
        modelTransitionFailureText,
    ]);

    const [directoryRecovery, setDirectoryRecovery] = React.useState<Readonly<{
        scopeKey: string;
        busy: boolean;
        failure: Extract<ReturnType<typeof resolveResumeFailurePresentation>, { kind: 'directory_missing' }>;
        targetHome: ReturnType<typeof resolvePortableServerIdentityForRoutingId>;
        invocation?: CurrentUiContextCommandInvocation;
    }> | null>(null);
    const currentDirectoryRecovery = directoryRecovery?.scopeKey === sessionAccountScopeKey ? directoryRecovery : null;

    // Both explicit Resume and the queue control consume the banner owner's
    // current decision and rearm the same admitted input through its normal owner.
    const handlePendingActivationRequest = React.useCallback(async (action: 'process_when_online' | 'keep_queued',
        invocation?: CurrentUiContextCommandInvocation): Promise<boolean> => {
        const lifetime = sessionAccountLifetime;
        const presentation = pendingActivationPresentation;
        const row = presentation?.row;
        if (!lifetime?.isCurrent() || !presentation || !row?.localId || pendingActivationActionBusy
            || (action === 'process_when_online' ? presentation.primaryAction !== action : presentation.secondaryAction !== action)) return false;
        setPendingActivationActionBusy(true);
        const cancellation = new AbortController();
        const retirement = lifetime.onRetire(() => cancellation.abort());
        try {
            const executor = invocation ? { execute: (actionId: Parameters<typeof actionExecutor.execute>[0], input: unknown) =>
                invocation.execute(resumeActions, actionId, input) } : actionExecutor;
            return await submitPendingActivationRequest({ actionExecutor: executor, lifetime, sessionId, row: { ...row, localId: row.localId },
                action, signal: cancellation.signal, onApprovalPending: pendingRecoveryApproval.requestApproval });
        } catch (error) {
            if (lifetime.isCurrent()) Modal.alert(t('common.error'), error instanceof Error ? error.message
                : t(action === 'keep_queued' ? 'session.pendingMessages.errors.updateFailed' : 'session.pendingMessages.errors.sendFailed'));
            return false;
        } finally {
            retirement.dispose();
            if (lifetime.isCurrent()) setPendingActivationActionBusy(false);
        }
    }, [actionExecutor, pendingActivationActionBusy, pendingActivationPresentation, pendingRecoveryApproval.requestApproval,
        resumeActions.execute, resumeActions.executeForCaller, resumeActions.binding, sessionAccountLifetime, sessionId]);

    // Continue from the transcript: the one replay continuation a stopped Session offers when
    // its native conversation cannot be resumed. The child keeps this Session's approval rows.
    const continueFromTranscript = React.useCallback(async (restoredDraftText?: string): Promise<boolean> => {
        const outcome = await openNewSessionSourceContextNavigation({
            sourceSessionId: sessionId,
            forkPoint: { type: 'latest' },
            serverId: sessionRouteServerId ?? null,
            accountLifetime: sessionAccountLifetime,
            continuation: true,
            restoredDraftText,
            waitingMessages: readWaitingMessagesForNewSession(storage.getState().sessionPending[sessionId], sessionAccountScope, session.ownerAccountId),
            navigateToNewSession: route => router.push(route),
        });
        return outcome.kind === 'opened';
    }, [router, session.ownerAccountId, sessionAccountLifetime, sessionAccountScope, sessionId, sessionRouteServerId]);
    // The one tap that continues with history: a failed Resume's alert and a start failure whose
    // conversation is gone both open this same continuation, so its approval rows always move.
    const openHistoryContinuation = React.useCallback((restoredDraftText?: string) => {
        fireAndForget(continueFromTranscript(restoredDraftText).catch((error: unknown) => {
            Modal.alert(t('common.error'), error instanceof Error ? error.message : t('session.resumeFailed'));
            return false;
        }), { tag: 'SessionComposer.continueWithHistory' });
    }, [continueFromTranscript]);
    const continueWithHistory = React.useCallback(() => openHistoryContinuation(), [openHistoryContinuation]);

    // Explicit Resume and accepted input wake failures share the same recovery projection.
    const presentResumeFailureRecovery = useEventCallback((presentation: ReturnType<typeof resolveResumeFailurePresentation>,
        silent = false, targetHome: string | null = resolvePortableServerIdentityForRoutingId(sessionRouteServerId),
        agentTitle: string = currentAgentLabel, invocation?: CurrentUiContextCommandInvocation,
        diagnostic?: Pick<Parameters<typeof alertActionFailure>[0], 'failureCause' | 'requestId'>,
        replacement?: ResumeReplacementContinuation | null, restoredDraftText?: string): boolean => {
        if (presentation.kind === 'directory_missing') {
            setDirectoryRecovery({ scopeKey: sessionAccountScopeKey, busy: false, failure: presentation, targetHome,
                ...(invocation ? { invocation } : {}) });
            return true;
        }
        if (presentation.kind === 'agent_setup') {
            if (!silent && !(replacement && presentResumeReplacementAgentRefusal(
                replacement, presentation.errorCode, agentTitle, presentation.failureCause,
            ))) {
                presentMachineAgentRefusal(presentation.errorCode,
                    reachableMachineTarget?.machineId ?? ownerMetadata?.machineId ?? null, agentTitle, presentation.failureCause);
            }
            return true;
        }
        if (presentation.kind !== 'alert' || !presentation.recovery) return false;
        // Continue is offered under the person's replay-resume preference, as a stopped Session's Resume offers it.
        const canContinue = presentation.recovery === 'continue_from_transcript'
            && resolveHappierReplayConfig(storage.getState().settings).enabled;
        // Home names the Team, or the Session is shared through only one; otherwise the sentence stands without a step.
        const sharingTeamIds = new Set(session.access?.sources?.flatMap(source => 'teamId' in source ? [source.teamId] : []));
        const signInTeamId = presentation.recovery !== 'team_sign_in' ? null
            : presentation.signInTeamId ?? (sharingTeamIds.size === 1 ? [...sharingTeamIds][0]! : null);
        if (!silent) alertActionFailure({ ...diagnostic, reason: presentation.message, code: presentation.errorCode ?? null,
            ...resumeFailureTitle(presentation.message, presentation.errorCode ?? null),
            context: { phase: 'session.open', targetHome, reasonCode: presentation.reasonCode ?? null },
            ...(presentation.recovery === 'connected_accounts' ? {
                recovery: { label: t('connectedServices.title'), onPress: () => router.push('/(app)/settings/connected-services') },
            } : presentation.recovery === 'choose_account' && !isReadOnly && connectedServicesAuthRecoveryChip ? {
                recovery: { label: t('session.pendingActivation.actions.chooseAccount'), onPress: openSessionAccountChooser },
            } : presentation.recovery === 'choose_model' && canSelectModel ? {
                recovery: { label: t('session.providerBinding.chooseModelAction'), onPress: openSessionModelPicker },
            } : canContinue ? {
                recovery: { label: t('session.startFailure.continueWithHistory'), onPress: () => openHistoryContinuation(restoredDraftText) },
            } : signInTeamId && sessionRouteServerId ? {
                recovery: presentTeamSignInRequired({ code: 'team_authentication_required', teamId: signInTeamId,
                    serverId: sessionRouteServerId, accepted: [], navigate: href => router.push(href) }).action,
            } : {}),
        });
        return true;
    });

    const failedFolderActivation = offersResume && pendingActivationPresentation?.kind === 'failed'
        && session.pendingActivationFailureDetails?.reason === 'session-directory-missing'
        ? session.pendingActivationAuthorization?.requestedAt : undefined;
    React.useEffect(() => {
        if (failedFolderActivation === undefined) return;
        presentResumeFailureRecovery(resolveResumeFailurePresentation(
            { errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_DIRECTORY_MISSING }, t('session.resumeFailed'),
        ));
    }, [failedFolderActivation, presentResumeFailureRecovery, sessionAccountScopeKey]);

    // A send that could not resume a stopped Session keeps the row queued behind
    // "Stopped by you"; the banner cannot say why, so the true reason is presented here.
    const presentSubmitWakeFailure = React.useCallback((result: Readonly<{
        errorCode?: string; errorMessage?: string; errorDetail?: unknown; details?: unknown; stopHoldResumeFailed?: true;
        failureCause?: SubmitSessionUserMessageResult['failureCause'];
    }>) => {
        if (showCloudConsent(result.errorCode, result.errorMessage)) return;
        const presentation = resolveResumeFailurePresentation(result, t('session.resumeFailed'));
        if (isEmbedWindowContext()) {
            // Home holds the message whatever the reason was.
            if (resumeFailureNeedsOwner(presentation) || result.stopHoldResumeFailed) Modal.alert(t('session.embedded.nobodyCanAnswer'));
            return;
        }
        const replacement = readResumeReplacementContinuation(result.details);
        const diagnostic = { failureCause: result.failureCause };
        if (presentResumeFailureRecovery(presentation, false, undefined, undefined, undefined, diagnostic, replacement)
            || (!result.stopHoldResumeFailed && !replacement)
            || presentation.kind !== 'alert' || readSessionAutoResumeRefusalV1(result.errorDetail) === 'held_by_person') return;
        const code = replacement ? presentation.errorCode ?? null : null;
        alertActionFailure({ ...diagnostic, ...resumeFailureTitle(presentation.message, code), reason: presentation.message, code });
    }, [presentResumeFailureRecovery, showCloudConsent]);

    // Handle resuming an inactive session
    const handleResumeSession = React.useCallback(async (opts?: { silent?: boolean; approvedNewDirectoryCreation?: boolean;
        invocation?: CurrentUiContextCommandInvocation; heldOriginalLocalId?: string; retryFailedStart?: boolean;
        /** An Embed's visitor may not start the stopped computer: a Send lets Home keep the message instead. */
        onWaitsForPerson?: () => void }): Promise<boolean> => {
        const silent = opts?.silent === true;
        const resumeMachineId = reachableMachineTarget?.machineId ?? ownerMetadata?.machineId ?? null;
        const resumeDirectory = reachableMachineTarget?.basePath ?? ownerMetadata?.path ?? null;
        // Capture the attempted Home before asynchronous admission can change the selected profile.
        const targetHome = resolvePortableServerIdentityForRoutingId(sessionRouteServerId);

        const maybeAlert = (message: string, code: string | null = null,
            diagnostic?: Pick<Parameters<typeof alertActionFailure>[0], 'failureCause' | 'requestId'>) => {
            if (silent) return;
            const failure = { ...diagnostic, ...resumeFailureTitle(message, code), reason: message, code,
                context: { phase: 'session.open', targetHome } };
            if (code !== RPC_ERROR_CODES.OUTCOME_UNKNOWN) {
                alertActionFailure(failure);
                return;
            }
            if (activeForResumeWarning.current) return;
            resumeWarning.current?.abort();
            const controller = new AbortController();
            resumeWarning.current = controller;
            alertActionFailure(failure, (title, body, buttons) => {
                void Modal.alertAsync(title, body, buttons, { signal: controller.signal });
            });
        };

        if (sessionMachineAccessRemoved || session.historicalContentReadOnly) return false;
        // Its machine's Start already waits for the person: Resume opens that decision rather than leaving it behind.
        if (sessionStartApprovalId && !silent) {
            openSessionStartApproval();
            return false;
        }

        // A cloud Session on the Home has no computer or folder to check; the Home answers for it.
        const needsMachine = resumeEligibility !== 'unknown' && session.runtimePlacement?.kind !== 'home';
        if (needsMachine && (!resumeMachineId || !agentId
            || !resumeDirectory && !isMachineStartedByWaitingInput(sessionMachineRecord))) {
            maybeAlert(t('session.resumeFailed'));
            return false;
        }

        if (!isResumable) {
            if (silent) return false;

            const replayCfg = resolveHappierReplayConfig(storage.getState().settings);
            if (replayCfg.enabled && resumeMachineId) {
                if (!isMachineReachable) {
                    maybeAlert(t(machineReachability === 'unknown' ? 'newSession.machineUnavailableStatus' : 'session.machineOfflineCannotResume'));
                    return false;
                }

                // Continuation is authored through the canonical New Session
                // screen with this Session attached as source context, so the
                // one Replay-seeded creation owner (`session.spawn_new`)
                // creates the child. The legacy `session.continueWithReplay`
                // RPC stays a compatibility ingress with no UI product use.
                // That page says what comes along, and nothing starts before its Send.
                // Opening it does not resume this Session, so the answer stays
                // false and an armed continuation keeps its banner and queued row.
                try {
                    await continueFromTranscript();
                } catch (e) {
                    maybeAlert(e instanceof Error ? e.message : t('session.resumeFailed'));
                }
                return false;
            }

            maybeAlert(t('session.resumeFailed'));
            return false;
        }

        if (needsMachine && !isMachineReachable) {
            if (!opts?.retryFailedStart && pendingActivationPresentation?.primaryAction === 'process_when_online') {
                return await handlePendingActivationRequest('process_when_online', opts?.invocation);
            }
            const reachabilityKey = machineReachability === 'unknown' ? 'newSession.machineUnavailableStatus' : 'session.machineOfflineCannotResume';
            maybeAlert(t(opts?.retryFailedStart ? reachabilityKey : pendingActivationPresentation?.titleKey ?? reachabilityKey));
            return false;
        }

        // The Session says "Resuming…" from the press on: the request may first have to load code and read the Session.
        const canPresentResumeResult = () => composerPresentationMountedRef.current && sessionAccountLifetime?.isCurrent();
        const endResuming = () => {
            if (acceptedSessionAccountLifetime?.isCurrent()) storage.getState().clearSessionResuming(sessionId);
        };
        let opened = false;
        try {
            if (!sessionAccountLifetime?.isCurrent() || !sessionRouteServerId) return false;
            storage.getState().markSessionResuming(sessionId);
            const input = {
                sessionId,
                // The child transport already binds the exact Home and Session.
                ...(!isEmbedWindowContext() ? { serverId: sessionRouteServerId } : {}),
                intent: 'resume' as const,
                ...(opts?.approvedNewDirectoryCreation === true ? {
                    approvedNewDirectoryCreation: true,
                } : {}),
            };
            // A held Pending original's resume is that input's own request: its id is the resume's request id,
            // which the resume owner carries as the user-request execution authorization.
            const result = await (opts?.invocation ? opts.invocation.execute(resumeActions, 'session.open', input, { retainEffectResult: true })
                : resumeActions.execute('session.open', input, {
                    retainEffectResult: true,
                    ...(opts?.heldOriginalLocalId ? { actionRequestId: opts.heldOriginalLocalId } : {}),
                    onApprovalPending: endResuming,
                }));

            if (!result.ok) {
                if (result.errorCode === 'cancelled' || !canPresentResumeResult()) return false;
                // The queued input already carries the recovery shown when Resuming clears.
                if (result.effectAttempted === true && isActionRefusedWithoutRequesterSignInV1(result)) return false;
                if (isEmbedWindowContext() && result.errorCode === 'held_by_person') {
                    if (!silent) Modal.alert(t('session.embedded.stoppedByPerson'));
                    return false;
                }
                const presentation = resolveResumeFailurePresentation({ errorCode: result.errorCode, errorMessage: result.error, details: result.details,
                    failureCause: result.failureCause },
                    t('session.resumeFailed'), resolveSessionActionDefaultTarget(sessionActionDefaultBackend), session);
                // Only the owner can go on: Home keeps the visitor's message until then, and the visitor learns no reason.
                if (isEmbedWindowContext() && (isWaitingForPersonRefusal(result) || resumeFailureNeedsOwner(presentation))) {
                    if (opts?.onWaitsForPerson) opts.onWaitsForPerson();
                    else if (!silent) Modal.alert(t('session.embedded.nobodyCanAnswer'));
                    return false;
                }
                if (showCloudConsent(result.errorCode, result.error)) return false;
                const diagnostic = { failureCause: result.failureCause, requestId: result.requestId };
                if (presentResumeFailureRecovery(presentation, silent, targetHome, undefined, opts?.invocation, diagnostic)) return false;
                if (presentation.kind === 'plugin_disabled' && presentation.pluginId) {
                    const pluginId = presentation.pluginId;
                    if (!silent) alertActionFailure({ ...diagnostic, ...resumeFailureTitle(presentation.message, presentation.errorCode ?? null),
                        reason: presentation.message, code: presentation.errorCode,
                        context: { phase: 'session.open', targetHome },
                        recovery: { label: t('settingsPlugins.managePlugin'),
                            onPress: () => {
                                const route = buildPluginDetailRoute('settings', pluginId);
                                router.push({ ...route, params: { ...route.params, ...storeMachineRouteParams(
                                    resumeMachineId ? { serverId: sessionRouteServerId, machineId: resumeMachineId } : null,
                                ) } });
                            } },
                    });
                } else if (presentation.kind !== 'directory_missing' && presentation.kind !== 'agent_setup') {
                    if (!silent && !presentSessionCredentialReconnectFailure(presentation,
                        () => router.push('/(app)/settings/connected-services'), Modal.alert)) {
                        maybeAlert(presentation.message, presentation.errorCode ?? null, diagnostic);
                    }
                }
                return false;
            }
            if (typeof result.result !== 'object' || result.result === null
                || !('status' in result.result) || result.result.status !== 'opened') return false;
            if (canPresentResumeResult()) setDirectoryRecovery((current) => current?.scopeKey === sessionAccountScopeKey ? null : current);
            // On success, the session will become active and UI will update automatically
            opened = true;
            if (acceptedSessionAccountLifetime?.isCurrent()) storage.getState().armSessionResumingFallback(sessionId);
            return true;
        } catch (error) {
            if (!isAbortError(error) && canPresentResumeResult()) maybeAlert(t('session.resumeFailed'), readRpcErrorCode(error));
            return false;
        } finally {
            if (!opened) endResuming();
        }
    }, [resumeActions.execute, resumeActions.executeForCaller, resumeActions.binding, acceptedSessionAccountLifetime, agentId, continueFromTranscript, handlePendingActivationRequest, pendingActivationPresentation, presentResumeFailureRecovery, sessionAccountLifetime, sessionAccountScopeKey, sessionRouteServerId, executionRunsEnabled, isMachineReachable, machineReachability, isResumable, resumeEligibility, reachableMachineTarget, router, session, sessionActionDefaultBackend, sessionId, sessionMachineAccessRemoved, sessionStartApprovalId, openSessionStartApproval, showCloudConsent]);
    handleUsageLimitRecoveryResumeNowRef.current = handleResumeSession;

    const withdrawManagedWakeInput = React.useCallback(async (row: PendingMessage) => {
        await handleEditPendingMessage({ id: row.id, text: row.text,
            displayText: row.displayText, message: row, mode: 'withdraw' });
    }, [handleEditPendingMessage]);
    const handleManagedWakeRecovery = useManagedWakeRecovery({
        accountLifetime: sessionAccountLifetime, authorization: managedWakeAuthorization,
        presentation: pendingActivationPresentation, actionExecutor,
        busy: pendingActivationActionBusy, setBusy: setPendingActivationActionBusy,
        requestApproval: pendingRecoveryApproval.requestApproval,
        onResume: handleResumeSession, onWithdraw: withdrawManagedWakeInput,
    });

    const handleContinueInFreshFolder = React.useCallback(async () => {
        setDirectoryRecovery(current => current?.scopeKey === sessionAccountScopeKey ? { ...current, busy: true } : current);
        try {
            await handleResumeSession({ approvedNewDirectoryCreation: true, invocation: currentDirectoryRecovery?.invocation });
        } finally {
            setDirectoryRecovery((current) => current?.scopeKey === sessionAccountScopeKey ? { ...current, busy: false } : current);
        }
    }, [currentDirectoryRecovery?.invocation, handleResumeSession, sessionAccountScopeKey]);

    // The committed-but-inactive recovery. The banner offers it only once
    // canonical facts say the Session has no live runtime, and it does nothing
    // itself: starting a Session belongs to `handleResumeSession`, which every
    // other inactive-session affordance already uses. A successful start makes
    // the notice untrue, so it goes.
    const handleArmedContinuationResume = React.useCallback(async () => {
        const resumed = await handleResumeSession({ silent: false });
        if (!resumed) return;
        setArmedContinuationOutcome((current) => (
            current?.scopeKey === sessionAccountScopeKey ? null : current
        ));
    }, [sessionAccountScopeKey, handleResumeSession]);

    useSessionResumeRequestListener(
        sessionId,
        React.useCallback((invocation, target) => handleResumeSession({ invocation, heldOriginalLocalId: target?.heldOriginalLocalId }),
            [handleResumeSession]),
        sessionRouteServerId,
    );

    const providerName = sessionActionDefaultBackendEntry?.title
        ?? resolveSessionActionDefaultBackendTitle({
            session,
            sessionActionDefaultBackendEntryTitle: sessionActionDefaultBackendEntry?.title ?? null,
            fallbackTitle: agentCore
                ? t(agentCore.uiConnectedService.labelKey)
                : formatAgentLikeIdForDisplay(agentId),
        })
        ?? t('status.unknown');
    // Once access is withdrawn the Machine record is gone; the Session keeps the host it ran on, which the header
    // names too, so the notices never fall back to "this machine" while the header says which one.
    const retainedSessionHost = typeof ownerMetadata?.host === 'string' ? ownerMetadata.host.trim() : '';
    const machineName = !sessionMachineRecord && retainedSessionHost
        ? keepHyphenatedNameTogether(retainedSessionHost) : getMachineSentenceName(sessionMachineRecord);

    const targetMachinePlatform = typeof ownerMetadata?.platform === 'string'
        ? ownerMetadata.platform
        : null;
    const takeoverSourceSessionTitle = externalSessionRuntime.externalSessionLink
        ? sessionDisplayTitle(session, sessionRouteServerId) : null;
    const takeoverSourceAgentLabel = externalSessionIdentityPresentation.agentLabel;
    const takeoverSourceCheckout = typeof ownerMetadata?.path === 'string' ? ownerMetadata.path : null;
    const takeoverMachineId = externalSessionRuntime.externalSessionLink?.machineId ?? '';
    const takeoverMachineRecord = useServerScopedMachine(sessionRouteServerId, takeoverMachineId);
    const takeoverDirectorySuggestion = React.useMemo(() => suggestExternalSessionTakeoverDirectory({
        metadata: ownerMetadata, targetMachineId: takeoverMachineId, targetMachine: takeoverMachineRecord,
    }), [ownerMetadata, takeoverMachineId, takeoverMachineRecord]);
    // Only a run of ours records where the Agent keeps the conversation.
    const takeoverIsOwnRun = React.useMemo(() => Boolean(
        externalSessionRuntime.externalSessionLink && ownerMetadata
            && deriveLinkFromHostedMetadata(ownerMetadata, { requireExactSource: true }),
    ), [externalSessionRuntime.externalSessionLink, ownerMetadata]);
    const takeoverSourceIdentity = React.useMemo(() => ({
        sessionTitle: takeoverSourceSessionTitle,
        agentLabel: takeoverSourceAgentLabel,
        machineLabel: machineName,
        checkout: takeoverSourceCheckout,
    }), [machineName, takeoverSourceAgentLabel, takeoverSourceCheckout, takeoverSourceSessionTitle]);
    const externalSessionTakeover = useExternalSessionTakeover({
        sessionId,
        accountLifetime: sessionAccountLifetime,
        hasWriteAccess,
        externalSessionRuntime,
        sourceIdentity: takeoverSourceIdentity,
        directorySuggestion: takeoverDirectorySuggestion,
        isOwnRun: takeoverIsOwnRun,
        targetMachinePlatform,
    });
    const externalControlFooter = useSessionViewExternalControlFooter({
        readContinuationDraftText: composerTextStore.getPrompt,
        sessionId,
        session,
        hasWriteAccess,
        externalSessionRuntime,
        externalSessionRuntimePresentation,
        externalSessionIdentityPresentation,
        materializeNeeded: externalTranscriptAuthorityState.sharing.kind === 'requires_persisted_import',
        importPublished: externalTranscriptAuthorityState.sharing.kind === 'published_snapshot',
        externalSessionOperationPresentation,
        externalSessionOperationShell,
        externalSessionTakeover,
        takeoverSourceIdentity,
        isHiddenSystemSessionSession,
        sessionRouteServerId,
        machineId,
        sessionAccountLifetime,
        executionRunsEnabled,
        router,
    });

    const externalSendUnavailableReason = externalControlFooter?.continueInNewSession
        ? t('externalSessions.operationContinueInNewSessionToSend')
        : undefined;

    const localLaunchStarting = React.useMemo(
        () => pendingMessages.some((message) => isLaunchOwnedPendingMessage(message) && message.pendingLaunch?.state === 'starting'),
        [pendingMessages],
    );
    const runtimeDisplayState = resolveSessionViewRuntimeDisplayState({
        session,
        localLaunchStarting,
        isSessionActive,
        isResumable: resumeEligibility === 'unknown' ? null : isResumable,
        isMachineReachable,
        machineReachability,
        allowInputWhileInactive: isVoiceComposer
            || (resumeEligibility === 'unknown' && (isResumable || (hasWriteAccess && ownerMetadata !== null))),
        embeddedReadOnlyNotice: embedded?.readOnlyNotice,
        externalOperationBlocksNewOperation: externalSessionOperationShell.blocksNewOperation,
        externalControlFooter,
        providerName,
        machineName,
        machineAccessRemoved: sessionMachineAccessRemoved,
        machineListing: sessionMachineListing,
        machine: sessionMachineRecord,
    });
    const inactiveUi = runtimeDisplayState.inactiveUi;
    const bottomNotice = runtimeDisplayState.bottomNotice;

    const isReadOnly = session.access?.capabilities.submitAgentInput !== true;
    const readAlong = useSessionReadAlong({ session, scope: sessionAccountScope });
    const embeddedComposerInputPresentation = resolveEmbeddedComposerInputPresentation(embedded, { canSend: !isReadOnly, canSelectModel });
    const embeddedComposerControlsOnly = embeddedComposerInputPresentation === 'controlsOnly';
    const shouldShowInput = ownsComposerSeat && inactiveUi.shouldShowInput
        && !sessionMachineAccessRemoved
        && !isEncryptedSessionLocked
        // Register only the input presentation that the render branch actually mounts.
        && (embedded === null || (embedded.composer !== 'none' && (!isReadOnly || embeddedComposerControlsOnly)));
    // A message that comes back into view is drawn again, so its pieces return without a press or a key.
    const readInputPresented = () => shouldShowInput && readSurfacePresented();
    const inputPresented = React.useSyncExternalStore(presence.subscribe, readInputPresented, readInputPresented);
    const workStartDefaultsDemanded = inputPresented && !isReadOnly && !embedded;
    const workStartWorkspace = useSessionAcceptedWorkspaceRef(workStartDefaultsDemanded ? sessionId : null, sessionAccountScope);
    const workStartProjectSelection = useProjectSessionDefaultsSelection(workStartWorkspace,
        sessionAccountScope?.serverId, session.projectKey);
    const { primaryTeamId, sharedTeamIds, teamId: workStartTeamId } = React.useMemo(
        () => readSessionManagedDefaultsTeamSelection(session.access), [session.access]);
    const workStartProjectSelected = workStartProjectSelection !== undefined;
    React.useEffect(() => {
        if (!workStartDefaultsDemanded || workStartProjectSelected || session.projectKey || !sessionAccountScope) return;
        if (!workStartTeamId) return observeHomeSessionDefaults(sessionAccountScope);
        const address = createTeamAddress(sessionAccountScope.serverId, workStartTeamId);
        if (address) return observeTeam(sessionAccountScope, address);
    }, [workStartDefaultsDemanded, workStartProjectSelected, session.projectKey, sessionAccountScope, workStartTeamId]);
    useProjectSessionDefaults({
        ...workStartProjectSelection,
        primaryTeamId,
        sharedTeamIds,
        demanded: workStartDefaultsDemanded && workStartProjectSelected,
    });
    const dockBlocksComposerFocus = useNewSessionDockBlocksComposerFocus();
    const composerFocusAvailable = shouldShowInput && !dockBlocksComposerFocus;
    React.useLayoutEffect(() => {
        if (!composerFocusAvailable) composerInputFocusedRef.current = false;
    }, [composerFocusAvailable]);
    /**
     * The one Composer mutability rule for this Session screen. Both public
     * snapshots and the host attachment row's mutation affordances read it, so
     * a read-only Session, a blocked external operation, or an `editAndSubmit`
     * lock cannot leave an enabled control whose transaction the owner refuses.
     */
    const isComposerMutationEditable = React.useCallback(
        (inputLock: Readonly<{ mode?: string }> | null): boolean => (
            !isReadOnly
            && !externalSessionOperationShell.blocksNewOperation
            && inputLock?.mode !== 'editAndSubmit'
        ),
        [externalSessionOperationShell.blocksNewOperation, isReadOnly],
    );
    // PEP owns the current-UI command transport; Lane 08 only publishes this
    // mounted Session's local Board/Companion port through the incumbent target.
    const applySessionPresentationIntentFromCommand = React.useCallback(
        (intent: Parameters<SessionPresentationIntentApplier>[0], onCompanionMutation?: Parameters<SessionPresentationIntentApplier>[1]) => (
            sessionPresentationApplierRef.current?.(intent, onCompanionMutation) ?? { status: 'unavailable' as const }
        ),
        [],
    );
    // Opens a chip only on the composer the person is looking at; otherwise the registry keeps the
    // request until this surface is focused and presented again.
    const hasComposerActionChip = (chipKey: string): boolean => chipKey === SESSION_MODEL_PICKER_CHIP_KEY
        ? canSelectModel : composerActionChipKeysRef.current.has(chipKey);
    const readFavoriteModelKey = () => {
        const requested = pickerTeamCredentialModel ?? selectedConnectedAccount
            ?? resolveCanonicalNativeModelSelectionRef(existingSessionNativeModels, existingSessionSelectedModelRef);
        const applied = sessionModelPickerValueFromRef(appliedRoute);
        const sourceBound = [applied, requested].some(ref => isTeamCredentialProviderModelPickerValue(ref)
            || (ref !== null && isSessionModelRefSourceBound(ref)));
        const currentModel = session.active === true && sourceBound
            ? sessionModelPickerValueFromRef(modelSelectionDisposition?.activeRouteSelection)
            : requested;
        return favoriteModelPickerKey(currentModel);
    };
    const readTeamFavoriteRows = () => {
        const input = {
            agentTargetKey: modelPickerAgentTargetKey ?? '',
            declarationContext,
            teamCredentialResources: teamCredentialCatalog.resources,
            teamCredentialDisplayNames: teamCredentialCatalog.displayNames,
            teamCredentialResourceStatusByKey: teamCredentialCatalog.resourceStatusByKey,
            teamCredentialCatalogCondition: teamCredentialCatalog.condition,
            teamNameById: teamCredentialCatalog.teamNameById,
            homeNameByTeamId: teamCredentialCatalog.homeNameByTeamId,
        };
        const rows = new Map(buildTeamCredentialModelPickerSections(input)
            .flatMap(section => section.options.map(row => [favoriteModelPickerKey(row.value), row] as const)));
        return (key: string, ref: Parameters<typeof retainedTeamModelUnavailableReason>[0]) => {
            const row = rows.get(key);
            const selection = row?.value ?? null;
            const sourceLabel = row?.source?.label ?? t('teams.credentials.title');
            if (isTeamCredentialProviderModelPickerValue(selection) && row?.availability === 'available') {
                return { sourceLabel, selection, reason: undefined, consequence: row.consequence };
            }
            return { sourceLabel, selection: null, consequence: undefined, reason: row?.unavailableReason ?? retainedTeamModelUnavailableReason(ref, input) };
        };
    };

    // A Search row may outlive a catalog refresh or a runner change. Activation
    // reads the same choice from the mounted composer before using it.
    const readLiveTeamFavorite = useEventCallback((
        address: typeof sessionComposerAddress,
        accountLifetime: typeof sessionAccountLifetime,
        key: string,
        ref: Parameters<typeof retainedTeamModelUnavailableReason>[0],
    ) => {
        if (!composerPresentationMountedRef.current || address !== sessionComposerAddress
            || accountLifetime !== sessionAccountLifetime
            || !accountLifetime?.isCurrent() || !canSelectModel) return null;
        const choice = readTeamFavoriteRows()(key, ref);
        return {
            ...choice,
            alreadyActive: session.active === true && key === readFavoriteModelKey()
                && !effectiveModelTransitionActionRequired && !modelSelectionDisposition?.selectionTransitionPending,
            apply: publishTeamCredentialModelSelection,
        };
    });

    // Search reads the Account favorites for this Session's Agent as it opens.
    const readModelFavorites = (): readonly SessionComposerModelFavorite[] => {
        if (!canSelectModel || !modelPickerAgentTargetKey) return [];
        const { settings, settingsScope } = storage.getState();
        if (!areServerAccountScopesEqual(settingsScope, sessionAccountScope)) return [];
        const applied = sessionModelPickerValueFromRef(appliedRoute);
        const selectedKey = readFavoriteModelKey();
        const entries = projectFavoriteModelEntries(settings.currentFavoriteModelSelectionsV1 ?? [],
            { backendTargetKey: modelPickerAgentTargetKey },
            readFavoriteModelPresentations(settingsScope));
        let readTeamFavorite: ReturnType<typeof readTeamFavoriteRows> | undefined;
        return entries.map((entry): SessionComposerModelFavorite => {
            const savedRef = entry.ref;
            if ('source' in savedRef && savedRef.source === 'team_resource') {
                readTeamFavorite ??= readTeamFavoriteRows();
                const choice = readTeamFavorite(entry.key, savedRef);
                const current = entry.key === selectedKey;
                const readLive = () => readLiveTeamFavorite(sessionComposerAddress, sessionAccountLifetime, entry.key, savedRef);
                return {
                    key: entry.key,
                    label: entry.label,
                    sourceLabel: choice.sourceLabel,
                    current,
                    requiresRestart: session.active === true && !current && Boolean(choice.selection),
                    unavailableReason: choice.reason,
                    ...(choice.consequence && !current ? { consequence: choice.consequence } : {}),
                    apply: async () => {
                        const live = readLive();
                        if (!live?.selection) {
                            Modal.alert(t('common.unavailable'), live?.reason ?? t('common.unavailable'));
                            return false;
                        }
                        if (live.alreadyActive) {
                            Modal.alert(entry.label, t('commandPalette.commands.favoriteModelCurrent'));
                            return true;
                        }
                        // The row said something else when Search opened.
                        if (live.consequence !== choice.consequence) {
                            Modal.alert(t('common.error'), t('teams.credentials.edit.conflict'));
                            return false;
                        }
                        return live.apply(live.selection);
                    },
                    invokeAction: async ({ executeOrdinaryChildAction, serverId }) => {
                        if (!executeOrdinaryChildAction || (serverId && serverId !== sessionRouteServerId)) {
                            return { ok: false, errorCode: 'unsupported_action', error: 'command_palette_entry_unavailable' };
                        }
                        const live = readLive();
                        if (!live?.selection) return { ok: false, errorCode: 'target_unavailable', error: live?.reason ?? 'model_selection_unavailable' };
                        if (live.alreadyActive) return { ok: true, result: { status: 'already_active' } };
                        return executeOrdinaryChildAction('session.model.set', buildExistingSessionModelActionInput({
                            sessionId, teamCredentialModel: live.selection,
                        }));
                    },
                };
            }
            const ref = resolveCanonicalNativeModelSelectionRef(existingSessionNativeModels, savedRef);
            const { reasoningEffort: effort, connectedAccountBinding } = entry;
            const current = sessionModelSelectionKey(ref) === selectedKey
                && (!connectedAccountBinding || sameStrictJsonValue(connectedAccountBinding, selectedConnectedAccountBinding));
            const requiresRestart = session.active === true && !current && (isTeamCredentialProviderModelPickerValue(applied) || (applied !== null && 'source' in applied) || 'source' in ref);
            return {
                key: entry.key,
                label: entry.label,
                ...(effort ? { reasoningEffort: effort } : {}),
                sourceLabel: entry.sourceLabel ?? (requiresRestart && !isSessionModelRefSourceBound(ref)
                    ? t('settingsProviders.models.builtIn') : null),
                current,
                requiresRestart,
                apply: () => publishFavoriteModelSelection(ref, effort, undefined, connectedAccountBinding),
                invokeAction: async ({ executeOrdinaryChildAction, serverId }) => {
                    if (!executeOrdinaryChildAction || (serverId && serverId !== sessionRouteServerId)) {
                        return { ok: false, errorCode: 'unsupported_action', error: 'command_palette_entry_unavailable' };
                    }
                    const input = readSelectableModelActionInput(ref, undefined, connectedAccountBinding);
                    if (!input) return { ok: false, errorCode: 'target_unavailable', error: 'model_selection_unavailable' };
                    const outcome = await executeOrdinaryChildAction('session.model.set', input);
                    if (!outcome.ok || effort === undefined || ActionApprovalRequestCreatedResultAnswerSchema.safeParse(outcome.result).success) {
                        return outcome;
                    }
                    return executeOrdinaryChildAction(SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, buildExistingSessionConfigOptionActionInput({
                        sessionId,
                        configId: PROVIDER_REASONING_EFFORT_OPTION_ID,
                        valueId: effort,
                    }));
                },
            };
        });
    };
    const requestComposerActionChipOpen = (chipKey: string, anchorRef?: React.RefObject<View | null>): boolean => {
        if (!readSurfaceFocused() || !readSurfacePresented() || !hasComposerActionChip(chipKey)) return false;
        // The model picker is the status line's own picker; its entry is the one the banner's "Choose another" takes.
        if (chipKey === SESSION_MODEL_PICKER_CHIP_KEY) {
            openSessionModelPicker();
            return true;
        }
        setComposerActionChipOpenRequest((current) => ({
            chipKey,
            ...(anchorRef ? { anchorRef } : {}),
            key: String((Number.parseInt(current?.key ?? '0', 10) || 0) + 1),
        }));
        return true;
    };
    const activeComposerPresentationTarget = useStableComposerPresentationTarget(activeComposerRef, {
        submitDraft: options => activeComposerRefRef.current.kind === 'session' ? agentInputSendRef.current(options)
            : Promise.resolve({ ok: false, errorCode: 'session_input_target_unavailable', error: 'session_input_target_unavailable' }),
        readPickedAttachments: () => attachmentDraftManager,
        readScope: () => composerPresentationAccountLifetime?.scope ?? null,
        readReferenceWorkspace: () => companionAddress ? resolveWorkspaceTargetForSession(companionAddress) : null,
        readAttachmentComposition: () => !composerPluginActionScopeSignal.aborted && composerAttachmentAvailabilityEntriesById
            ? { composerAttachmentsById: composerAttachmentAvailabilityEntriesById, localize: composerPluginPresentation.localizePluginText } : null,
        isAttachmentCompositionLoading: () => daemonMergedProjection.phase === 'loading',
        readRevision: readActiveComposerPresentationRevision,
        replace: (text, expectedRevision) => {
            const currentRevision = readActiveComposerPresentationRevision();
            if (currentRevision !== expectedRevision) {
                return currentRevision;
            }
            setVisibleComposerDraftValue(text);
            return readActiveComposerPresentationRevision();
        },
        readSnapshot: () => {
            const edit = pendingMessageEditRef.current;
            const snapshot = activeComposerRef.kind === 'pendingMessage' && edit?.localId === activeComposerRef.localId
                ? readPendingMessageComposerSnapshot(edit)
                : readSessionComposerSnapshot();
            const inputLock = composerInputEffects.readComposerInputLock();
            return {
                ...snapshot,
                state: {
                    focused: composerFocusAvailable && readSurfaceFocused() && composerInputFocusedRef.current,
                    editable: isComposerMutationEditable(inputLock),
                    submittable: !isReadOnly && !externalSessionOperationShell.blocksNewOperation && !isComposerSending && inputLock === null,
                    submitting: isComposerSending,
                    running: isSessionActive,
                    ...(inputLock ? { inputLock } : {}),
                },
            };
        },
        commitDocument: (input) => commitSessionComposerDocument(input, activeComposerRef),
        applySessionPresentationIntent: applySessionPresentationIntentFromCommand,
        applyDraftAgentIntent: inSessionAgentPicker.applyDraftAgentIntent,
        applyDraftModelIntent: inSessionAgentPicker.applyDraftModelIntent,
        commitDocumentEmitsChange: true,
        createAttachmentInstanceId: randomUUID,
        setComposerDecorations: composerInputEffects.setComposerDecorations,
        acquireComposerInputLock: composerInputEffects.acquireComposerInputLock,
        isCurrent: () => shouldShowInput && readComposerSeatCurrent() && isActiveComposerPresentationCurrent(),
        // A retained hidden surface stays registered but yields command targeting to a presented one.
        isPresented: () => composerFocusAvailable && readSurfacePresented(),
        focusComposer: () => {
            if (
                !composerFocusAvailable
                || !readSurfaceFocused()
                || !composerPresentationMountedRef.current
                || composerRefV1Key(activeComposerRefRef.current)
                    !== composerRefV1Key(activeComposerRef)
                || (composerPresentationAccountLifetime !== null && !composerPresentationAccountLifetime.isCurrent())
            ) {
                return false;
            }
            const focus = composerFocusRequestRef.current;
            if (!focus) return false;
            focus();
            return true;
        },
        openActionChip: requestComposerActionChipOpen,
        openPromptPicker: () => promptPickerOpenRequestRef.current?.() ?? false,
        readPromptPicker: () => promptPickerOpenRequestRef.current?.read() ?? null,
        openAttachmentPicker: () => {
            if (!attachmentsUploadsAvailable || isUploadingAttachments || activeComposerRefRef.current.kind !== 'session' || !filePickerRef.current) return false;
            (homePicturesAvailable ? openAttachmentFilePickerImages : openAttachmentFilePickerFiles)(filePickerRef.current);
            return true;
        },
        hasActionChip: hasComposerActionChip,
        readModelFavorites,
    });
    const sessionComposerPresentationTarget = useStableComposerPresentationTarget(sessionComposerRef, {
        submitDraft: options => activeComposerRefRef.current.kind === 'session' ? agentInputSendRef.current(options)
            : Promise.resolve({ ok: false, errorCode: 'session_input_target_unavailable', error: 'session_input_target_unavailable' }),
        readPickedAttachments: () => attachmentDraftManager,
        readScope: () => composerPresentationAccountLifetime?.scope ?? null,
        readReferenceWorkspace: () => companionAddress ? resolveWorkspaceTargetForSession(companionAddress) : null,
        readAttachmentComposition: () => !composerPluginActionScopeSignal.aborted && composerAttachmentAvailabilityEntriesById
            ? { composerAttachmentsById: composerAttachmentAvailabilityEntriesById, localize: composerPluginPresentation.localizePluginText } : null,
        isAttachmentCompositionLoading: () => daemonMergedProjection.phase === 'loading',
        readRevision: () => existingSessionComposerOwner.read().revision,
        replace: (text, expectedRevision) => {
            const snapshot = readSessionComposerSnapshot();
            if (snapshot.revision !== expectedRevision) return snapshot.revision;
            const result = commitSessionComposerDocument({
                expectedRevision,
                mutation: {
                    text,
                    references: snapshot.references,
                    attachments: snapshot.attachments,
                },
            }, sessionComposerRef);
            return result.status === 'applied'
                ? result.revision
                : existingSessionComposerOwner?.read().revision ?? snapshot.revision;
        },
        readSnapshot: () => {
            const inputLock = composerInputEffects.readComposerInputLock();
            return {
                ...readSessionComposerSnapshot(),
                state: {
                    focused: composerFocusAvailable && readSurfaceFocused()
                        && activeComposerRefRef.current.kind === 'session'
                        && composerInputFocusedRef.current,
                    editable: isComposerMutationEditable(inputLock),
                    submittable: !isReadOnly && !externalSessionOperationShell.blocksNewOperation && !isComposerSending && inputLock === null,
                    submitting: isComposerSending,
                    running: isSessionActive,
                    ...(inputLock ? { inputLock } : {}),
                },
            };
        },
        commitDocument: (input) => commitSessionComposerDocument(input, sessionComposerRef),
        applySessionPresentationIntent: applySessionPresentationIntentFromCommand,
        applyDraftAgentIntent: inSessionAgentPicker.applyDraftAgentIntent,
        applyDraftModelIntent: inSessionAgentPicker.applyDraftModelIntent,
        commitDocumentEmitsChange: true,
        createAttachmentInstanceId: randomUUID,
        setComposerDecorations: composerInputEffects.setComposerDecorations,
        acquireComposerInputLock: composerInputEffects.acquireComposerInputLock,
        isCurrent: () => (
            composerPresentationMountedRef.current
            && shouldShowInput
            && readComposerSeatCurrent()
            && composerPresentationAccountLifetime !== null
            && composerPresentationAccountLifetime.isCurrent()
        ),
        // The ordinary draft remains writable by its background owner, but it
        // is not the presented input while a queued message is being edited.
        isPresented: () => composerFocusAvailable && readSurfacePresented() && activeComposerRefRef.current.kind === 'session',
        focusComposer: () => {
            if (!composerFocusAvailable || !readSurfaceFocused() || activeComposerRefRef.current.kind !== 'session') return false;
            const focus = composerFocusRequestRef.current;
            if (!focus) return false;
            focus();
            return true;
        },
        openActionChip: requestComposerActionChipOpen,
        openPromptPicker: () => activeComposerRefRef.current.kind === 'session'
            && (promptPickerOpenRequestRef.current?.() ?? false),
        readPromptPicker: () => activeComposerRefRef.current.kind === 'session'
            ? promptPickerOpenRequestRef.current?.read() ?? null : null,
        openAttachmentPicker: () => {
            if (!attachmentsUploadsAvailable || isUploadingAttachments || activeComposerRefRef.current.kind !== 'session' || !filePickerRef.current) return false;
            (homePicturesAvailable ? openAttachmentFilePickerImages : openAttachmentFilePickerFiles)(filePickerRef.current);
            return true;
        },
        hasActionChip: hasComposerActionChip,
        readModelFavorites,
    });
    React.useEffect(() => !shouldShowInput ? undefined : activeComposerRef.kind === 'session'
        ? registerSessionComposerPresentationTarget(sessionComposerAddress, activeComposerPresentationTarget)
        : registerComposerPresentationTarget(activeComposerRef, activeComposerPresentationTarget), [
        activeComposerPresentationTarget,
        activeComposerRef,
        sessionComposerAddress,
        shouldShowInput,
    ]);
    const showsNoticeInsteadOfInput = ownsComposerSeat && !shouldShowInput && (bottomNotice !== null || sessionMachineAccessRemoved);
    React.useEffect(() => showsNoticeInsteadOfInput ? registerClosedSessionComposer(sessionComposerAddress) : undefined,
        [sessionComposerAddress, showsNoticeInsteadOfInput]);
    React.useEffect(() => {
        if (!shouldShowInput || activeComposerRef.kind === 'session') return;
        return registerSessionComposerPresentationTarget(sessionComposerAddress, sessionComposerPresentationTarget);
    }, [activeComposerRef.kind, sessionComposerAddress, sessionComposerPresentationTarget, shouldShowInput]);
    React.useEffect(() => {
        if (shouldShowInput) notifySessionComposerModelFavoritesChanged(sessionComposerAddress);
    }, [canSelectModel, declarationContext, modelPickerAgentTargetKey, sessionComposerAddress, shouldShowInput,
        teamCredentialCatalog.condition, teamCredentialCatalog.displayNames, teamCredentialCatalog.homeNameByTeamId,
        teamCredentialCatalog.resources, teamCredentialCatalog.resourceStatusByKey, teamCredentialCatalog.teamNameById]);
    // Catalog replacement and surface-focus transitions change the derived
    // view without changing the persisted document revision. Notify
    // presentation readers so an external composer transaction cannot observe
    // a stale ready view, and so an observer sees this Composer stop being
    // focused when its mounted surface is no longer the focused one.
    // Focus and presentation transitions reach this by subscription, not as render inputs.
    React.useEffect(() => followSignal(presence, (current) => {
        const focused = current.visible && current.focused;
        notifyComposerPresentationTargetChanged(activeComposerRef);
        if (activeComposerRef.kind === 'pendingMessage') {
            notifyComposerPresentationTargetChanged(sessionComposerRef);
        }
        if (composerFocusAvailable && focused) flushPendingRegisteredSessionComposerFocus(sessionComposerAddress);
        if (composerFocusAvailable && focused && current.presented) flushPendingRegisteredSessionComposerActionChip(sessionComposerAddress);
    }), [activeComposerRef, composerAttachmentAvailabilityEntriesById, composerFocusAvailable, daemonMergedProjection.phase, presence, sessionComposerAddress, sessionComposerRef]);

    const cliAuthState: CliAuthStatusData['state'] | null = machineAgent?.signIn.status === 'signedIn' ? 'logged_in'
        : machineAgent?.signIn.status === 'signedOut' ? 'logged_out'
            : machineAgent ? 'unknown' : null;
    const [controlSwitchTo, setControlSwitchTo] = React.useState<'remote' | null>(null);
    const controlSwitchAttemptIdRef = React.useRef(0);
    const controlSwitchCallerRef = React.useRef<AbortController | null>(null);
    React.useEffect(() => {
        if (controlSwitchTo === 'remote' && !isLocallyAttached) {
            setControlSwitchTo(null);
        }
    }, [controlSwitchTo, isLocallyAttached]);

    React.useEffect(() => {
        if (!controlSwitchTo) return;
        const attemptId = controlSwitchAttemptIdRef.current;
        const timeoutMs = readControlSwitchUiTimeoutMsFromEnv();
        if (timeoutMs <= 0) return;
        const timeoutId = setTimeout(() => {
            if (controlSwitchAttemptIdRef.current !== attemptId) return;
            controlSwitchCallerRef.current?.abort();
            setControlSwitchTo(null);
            controlSwitchAttemptIdRef.current = 0;
            Modal.alert(t('common.error'), t('errors.failedToSwitchControl'));
        }, timeoutMs);
        return () => clearTimeout(timeoutId);
    }, [controlSwitchTo]);

    const [followBottomIntentSeq, setFollowBottomIntentSeq] = React.useState(0);
    const requestMountedTranscriptFollow = React.useCallback(() => {
        // Ordinary sends establish durable tail intent at the sync boundary before optimistic
        // projection. This key also delivers the takeover command to the mounted transcript.
        if (!composerPresentationMountedRef.current) return;
        setFollowBottomIntentSeq((current) => current + 1);
    }, []);

    // Determine the status text to show for inactive sessions
    const inactiveStatusText = inactiveUi.inactiveStatusTextKey ? t(inactiveUi.inactiveStatusTextKey) : null;

        const pendingComposerDocument = pendingMessageEdit?.document ?? null;
        const sessionAccessChip = useSessionAccessComposerChip({
            target: collaborationTarget,
            // Compact summary input only; the roster is loaded by the mounted editor.
            access: session.access ?? null,
            // Anchoring the compact editor to the chip needs pointer geometry the
            // narrow and native hosts do not have, so those hand off to the
            // Collaboration surface instead. A Home whose Collaboration destination
            // is not admitted keeps the anchored editor, which explains why.
            onOpen: collaborationAvailable && (Platform.OS !== 'web' || foldCollaborationHeaderEntry)
                ? openSessionAccess
                : null,
            // The anchored compact editor keeps its own way out to the full
            // Collaboration surface with Access focused.
            onOpenFullSurface: collaborationAvailable ? openSessionAccess : null,
        });
        // Run… (C4): the shared Workflow picker and start composer, started from this Session.
        const sessionWorkflowRunChip = useSessionWorkflowRunChip({
            sessionId,
            serverId: sessionRouteServerId || null,
            disabled: isReadOnly,
        });
        const sessionWorkflowRunChips = React.useMemo(() => [sessionWorkflowRunChip], [sessionWorkflowRunChip]);
        const pickComposerAttachmentFile = React.useCallback(() => {
            openAttachmentFilePickerFiles(filePickerRef.current);
        }, [filePickerRef]);
        const pickComposerAttachmentImage = React.useCallback(() => {
            openAttachmentFilePickerImages(filePickerRef.current);
        }, [filePickerRef]);
        const takeComposerAttachmentPhoto = React.useCallback(() => {
            takeAttachmentPhoto(filePickerRef.current);
        }, [filePickerRef]);
        const appendComposerLinkedPath = React.useCallback((path: string) => {
            const ref = activeComposerRef;
            const target = ref.kind === 'session' && sessionRouteServerId
                ? readSessionComposerPresentationTargetAtAddress({ serverId: sessionRouteServerId, sessionId: ref.sessionId })
                : null;
            const snapshot = ref.kind === 'session' ? target?.readSnapshot?.() : readComposerPresentationSnapshot(ref);
            if (!snapshot) return;
            const transaction = {
                expectedRevision: snapshot.revision,
                operations: buildFileReferenceOperation(path, snapshot, { kind: 'offset', offset: snapshot.text.length }),
            };
            if (target) target.applyTransaction(transaction);
            else applyComposerPresentationTransaction({ ref, transaction });
        }, [activeComposerRef, sessionRouteServerId]);
        const openComposerFork = useSessionReplayForkLauncher({
            sessionId,
            session,
            serverId: companionAddress?.serverId ?? null,
            machineId: machineId ?? null,
            enabled: companionAddress !== null,
            currentAgentCapabilities: currentLifecycleAgentCapabilities,
            executionRunsEnabled,
            readDraftText: readVisibleComposerText,
            draftAccountLifetime: sessionAccountLifetime,
            router,
        });
        const openComposerSideQuestion = useEventCallback(() => {
            if (sessionAccountLifetime?.isCurrent()) openSessionSideQuestionFromComposer({
                scope: sessionAccountLifetime.scope, sessionId,
            }, { isCurrent: sessionAccountLifetime.isCurrent, editedAsk: editedSideQuestionAsk });
        });
        const imageInputAvailability = readSessionImageInputAvailability(armedContinuationTarget ? null : session);
        const sessionExtraActionPresentation = useSessionAgentInputExtraActionChips({
            sessionId,
            sessionAddress: companionAddress,
            accountScope: sessionAccountScope,
            accountScopeIsCurrent: sessionAccountLifetime?.isCurrent ?? null,
            // Collaboration is a primary-presentation entry; an embedded composer has none.
            sessionAccess: embedded ? null : sessionAccessChip,
            attachmentsUploadsEnabled,
            attachmentsUploadsAvailable,
            imageInputDisabledReason: homePicturesAvailable || imageInputAvailability.available
                ? undefined : t('common.imageInputUnsupported', { agent: currentAgentLabel }),
            isReadOnly,
            isUploadingAttachments,
            onPickAttachmentFile: homePicturesAvailable ? undefined : pickComposerAttachmentFile,
            onPickAttachmentImage: pickComposerAttachmentImage,
            onTakeAttachmentPhoto: takeComposerAttachmentPhoto,
            onAttachmentsPicked: addPickedAttachments,
            onPasteAttachmentImage: pasteAttachmentImage,
            onAppendLinkedPath: appendComposerLinkedPath,
            reviewCommentsEnabled,
            reviewScope,
            reviewCommentDrafts,
            editRetainedReviewComment,
            defaultBackendTarget: resolveSessionActionDefaultTarget(sessionActionDefaultBackend),
            defaultBackendId: sessionActionDefaultBackend?.defaultBackendId ?? null,
            readInstructionsText: readVisibleComposerText,
            openFork: openComposerFork,
            openSideQuestion: executionRunsEnabled ? openComposerSideQuestion : undefined,
            browserContext: browserContextComposerContext,
        });
        const removeComposerAttachment = React.useCallback((instanceId: string) => {
            const ref = activeComposerRef;
            if (ref.kind !== 'session') {
                const snapshot = readComposerPresentationSnapshot(ref);
                if (!snapshot) return;
                applyComposerPresentationTransaction({
                    ref,
                    transaction: {
                        expectedRevision: snapshot.revision,
                        operations: [{ kind: 'attachment.remove', instanceId }],
                    },
                });
                return;
            }
            const exactTarget = sessionRouteServerId
                ? readSessionComposerPresentationTargetAtAddress({
                    serverId: sessionRouteServerId,
                    sessionId: ref.sessionId,
                })
                : null;
            if (!exactTarget) return;
            const snapshot = exactTarget?.readSnapshot?.();
            if (!snapshot) return;
            exactTarget.applyTransaction({
                expectedRevision: snapshot.revision,
                operations: [{ kind: 'attachment.remove', instanceId }],
            });
        }, [activeComposerRef, sessionRouteServerId]);
        const composerAttachmentDrafts = pendingComposerDocument?.attachments ?? sessionComposerAttachments;
        const composerAttachmentViews = React.useMemo(
            () => composerAttachmentDrafts.map((attachment) => composerAttachmentDraftToView(attachment, {
                entriesById: composerAttachmentAvailabilityEntriesById,
            })),
            [composerAttachmentAvailabilityEntriesById, composerAttachmentDrafts],
        );
        const composerAttachmentRowItems = React.useMemo(() => {
            return projectComposerAttachmentRowItems({
                attachments: composerAttachmentViews,
                // Removal is a Composer mutation; a read-only or locked scope
                // gets preview and picker access without a control the
                // transaction owner would refuse.
                ...(isComposerMutationEditable(composerInputEffects.composerInputLock)
                    ? { onRemove: removeComposerAttachment }
                    : {}),
                entriesById: composerAttachmentAvailabilityEntriesById ?? undefined,
                renderSurface: composerPluginPresentation.renderAttachmentSurface,
                resolveInteraction: composerPluginPresentation.resolveAttachmentInteraction,
            });
        }, [
            composerAttachmentViews,
            composerAttachmentAvailabilityEntriesById,
            composerInputEffects.composerInputLock,
            composerPluginPresentation.renderAttachmentSurface,
            composerPluginPresentation.resolveAttachmentInteraction,
            isComposerMutationEditable,
            removeComposerAttachment,
        ]);
        const openComposerPluginAction = React.useCallback((action: PluginContributedActionDescriptor) => {
            return openSessionComposerContributedAction({
                controller: composerPluginActionController,
                action,
                signal: composerPluginActionScopeSignal,
            });
        }, [composerPluginActionController, composerPluginActionScopeSignal, openSessionComposerContributedAction]);
        const composerPluginActionChips = composerPluginPresentation.extraActionChips;
        const agentInputSendRef = React.useRef<(options?: AgentInputSendOptions, pendingLocalId?: string) => Promise<ActionExecuteResult>>(async () => ({
            ok: false, errorCode: 'session_input_target_unavailable', error: 'session_input_target_unavailable',
        }));
        const handleAgentInputSend = React.useCallback(
            (options?: AgentInputSendOptions) => {
                if (!sessionAccountLifetime) return;
                const submission = activeComposerRefRef.current.kind === 'session' && !options?.permissionRedirect && !options?.preserveDraft
                    ? submitSessionDraft({ sessionTarget: { ...sessionAccountLifetime.scope, sessionId }, sendOptions: options })
                    : agentInputSendRef.current(options);
                fireAndForget(submission.then(result => {
                    // This failure precedes mounted Send, which presents its own later failures.
                    if (!options?.permissionRedirect && !result.ok && result.errorCode === 'attachment_persistence_failed') {
                        alertComposerActionResultFailure(result);
                    }
                }), { tag: 'SessionView.composer.dispatch' });
            },
            [sessionAccountLifetime, sessionId],
        );
        const mountedPendingLocalId = activeComposerRef.kind === 'pendingMessage' ? activeComposerRef.localId : undefined;
        const handlePendingEditorSend = React.useCallback((options?: AgentInputSendOptions) => {
            if (!mountedPendingLocalId) return;
            fireAndForget(agentInputSendRef.current(options, mountedPendingLocalId), { tag: 'SessionView.composer.dispatch' });
        }, [mountedPendingLocalId]);
        const expressionMediaDelivery = sessionComposerMessageAttachmentDelivery(recipientState.sessionMessage);
        const canAttachExpression = !isReadOnly
            && expressionMediaDelivery !== null
            && !recipientState.scmDiffSummaryDiscussion
            && !externalSessionOperationShell.blocksNewOperation
            && composerInputEffects.composerInputLock?.mode !== 'editAndSubmit'
            && isComposerMutationEditable(composerInputEffects.composerInputLock);
        const handleExpressionAttachment = React.useCallback<ExpressionAttachmentHandler>(
            (attachment, delivery) => {
                if (!canAttachExpression || !sessionAccountLifetime?.isCurrent()) return;
                const ref = activeComposerRefRef.current;
                if (delivery === 'send' && ref.kind === 'session') {
                    handleAgentInputSend({
                        inputTextOverride: '',
                        preserveDraft: true,
                        composerAttachmentsOverride: [attachment],
                    });
                    return;
                }
                const owner = ref.kind === 'pendingMessage'
                    ? pendingComposerDocumentOwnerRef.current
                    : existingSessionComposerOwner;
                if (!owner) return;
                const snapshot = owner.read();
                const nextAttachments = [...snapshot.document.composerAttachments, attachment].map((item) =>
                    composerAttachmentDraftToView(item, {
                        entriesById: composerAttachmentAvailabilityEntriesById,
                    }),
                );
                commitSessionComposerDocument({
                    expectedRevision: snapshot.revision,
                    mutation: {
                        text: snapshot.document.text,
                        references: composerReferencesFromStructuredMentions({
                            text: snapshot.document.text,
                            mentions: snapshot.document.structuredInputMentions,
                        }),
                        attachments: nextAttachments,
                    },
                }, ref);
            },
            [
                canAttachExpression,
                commitSessionComposerDocument,
                composerAttachmentAvailabilityEntriesById,
                existingSessionComposerOwner,
                handleAgentInputSend,
                sessionAccountLifetime,
            ],
        );
        const currentModelAskFailure = modelAskFailure && modelAskFailure.sessionId === sessionId
            && modelAskFailure.scopeKey === sessionAccountScopeKey
            && modelAskFailure.intentSignature === JSON.stringify(recipientState.sessionMessage) ? modelAskFailure : null;
        const sessionTalk = React.useMemo(() => ({
            sessionId, serverId: sessionRouteServerId ?? null,
            intent: recipientState.sessionMessage, onIntentChange: recipientState.setSessionMessage,
            ...(currentModelAskFailure ? { failure: { busy: isComposerSending, onRetry: handleAgentInputSend } } : {}),
        }), [sessionId, sessionRouteServerId, recipientState.sessionMessage, recipientState.setSessionMessage,
            currentModelAskFailure, isComposerSending, handleAgentInputSend]);
        const routingControls = useSessionAgentInputRoutingControls({
            isReadOnly,
            participantTargets,
            recipientState,
            sessionTalk,
            sessionId,
            serverId: sessionRouteServerId,
        });
        const walkthroughRecipient = routingControls.walkthroughEngine !== undefined;
        const walkthroughEngine = routingControls.walkthroughEngine ?? null;
        const sessionAttachmentRowItems = React.useMemo(() => (
            projectAgentInputAttachmentRowItems({
                items: [
                    ...(pendingComposerDocument ? [] : routingControls.attachmentRowItems),
                    ...(pendingComposerDocument ? [] : sessionExtraActionPresentation.attachmentRowItems),
                    ...composerAttachmentRowItems,
                ],
                transferAttachments: !pendingComposerDocument ? agentInputAttachments : undefined,
            })
        ), [
            agentInputAttachments,
            composerAttachmentRowItems,
            pendingComposerDocument,
            routingControls.attachmentRowItems,
            sessionExtraActionPresentation.attachmentRowItems,
        ]);
        // The attention label also covers blocked input. Only the awareness
        // owner's concurrent work/request facts prevent a route recovery restart.
        const isRuntimeFreshActiveTurn = sessionStatus.awareness.operational.reasons.some(
            reason => reason === 'working' || reason === 'permission_required' || reason === 'action_required',
        );
        // "This session gets" (P8 U8.3): the capabilities chip and its one apply line share one P2 owner.
        const sessionCapabilitiesTarget = React.useMemo(() => ({
            kind: 'session' as const, sessionId, serverId: sessionRouteServerId ?? null, readOnly: isReadOnly,
        }), [sessionId, sessionRouteServerId, isReadOnly]);
        const stopSessionForCapabilities = React.useCallback(async () => (
            await executeSessionLifecycleAction('session.stop', sessionId, { serverId: sessionRouteServerId, stopIntent: 'lifecycle_control' })
        ).success, [sessionId, sessionRouteServerId]);
        const resumeSessionForCapabilities = React.useCallback(() => handleResumeSession({ silent: true }), [handleResumeSession]);
        const sessionCapabilities = useExistingSessionCapabilitiesChip({
            target: sessionCapabilitiesTarget,
            machineName: sessionMachineRecord ? getMachineSentenceName(sessionMachineRecord) : t('common.machine'),
            machineOnline: machineReachability === 'unknown' ? null : isMachineReachable,
            turnSettled: !isRuntimeFreshActiveTurn,
            stop: stopSessionForCapabilities,
            resume: resumeSessionForCapabilities,
        });
        const sessionCapabilitiesChip = agentId ? sessionCapabilities.chip : null;
        const sessionComposerSkillSource = sessionCapabilities.skillSource;
        const intentionalRestartSignals = React.useMemo<ReadonlyArray<SessionIntentionalRestartSignal>>(() => (
            deriveSessionIntentionalRestartSignals({
                runtimeIssue: sessionRuntimeStatusSource.lastRuntimeIssue ?? null,
                events: intentionalRestartSourceEvents,
            })
        ), [
            intentionalRestartSourceEvents,
            sessionRuntimeStatusSource.lastRuntimeIssue,
        ]);
        // The "Runs through" popover names this Agent's Gateways and Providers from the picker's own
        // projection; a model-restricted embed names no other source.
        const sessionRouteSources = React.useMemo(() => providersFeatureEnabled && !embedded?.allowedModels && providerAgentTargetKey ? {
            ...existingSessionSourceBrowse,
            agentTargetKey: providerAgentTargetKey,
            shownSources: providerModelProjection.shownData?.groups ?? EMPTY_SESSION_MODEL_PROJECTION_GROUPS,
            hiddenSources: providerModelProjection.shownData?.hiddenSources ?? EMPTY_SESSION_ROUTE_HIDDEN_SOURCES,
        } : undefined, [embedded?.allowedModels, existingSessionSourceBrowse, providerAgentTargetKey, providerModelProjection.shownData, providersFeatureEnabled]);
        const isOwnSessionOnSharedMachine = ownsSession && sessionMachineRecord?.isShared === true && !isEmbedWindowContext();
        const sessionStart = session[SESSION_OWNER_METADATA_PROJECTION];
        const sessionEncryptionMode = session.encryptionMode;
        const applySessionConnectedServicesAuthBinding = React.useCallback(async (
            input: PublicActionInputById[typeof SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1],
        ): Promise<SessionAuthBindingApplyResult> => {
            const bindings = ConnectedServiceBindingsV2IngressSchema.parse(input.routing.bindings);
            if (isOwnSessionOnSharedMachine) {
                if (!sessionAccountScope || !sessionAccountLifetime?.isCurrent()) return { ok: false, errorCode: 'session_not_found' };
                const { selectedServiceId } = input.routing;
                const service = selectedServiceId && parseQualifiedPluginContributionKey(selectedServiceId);
                const selection = selectedServiceId ? bindings.bindingsByServiceId[selectedServiceId] : undefined;
                if (!service || !selection) return { ok: false, errorCode: 'connected_service_required' };
                const refusal = await preparePickedSessionConnectedAccount({
                    scope: sessionAccountScope, sessionId, encryptionMode: sessionEncryptionMode, start: sessionStart,
                    pick: selection.source === 'connected' && selection.selection === 'profile'
                        ? { machineId: input.machineId, ref: { service, accountId: selection.profileId } }
                        : undefined,
                });
                if (refusal) {
                    const { errorCode } = refusal;
                    if (errorCode === 'target_unavailable') return { ok: false, errorCode };
                    return { ok: false, errorCode: errorCode === 'connected_account_own_machine_required'
                        || errorCode === SESSION_CONNECTED_ACCOUNT_NEW_SESSION_REQUIRED ? errorCode : 'profile_action_required' };
                }
            }
            const initial = await actionExecutor.execute(SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, input, {
                surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                defaultSessionId: sessionId, serverId: sessionRouteServerId,
            });
            if (!sessionAccountScope || !sessionAccountLifetime?.isCurrent()) {
                throw new Error('action_account_scope_changed');
            }
            const settled = await resumeActionExecutionResult({
                result: initial,
                actionId: SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1,
                actionInput: input,
                scope: sessionAccountScope,
                onApprovalPending: pendingRecoveryApproval.requestApproval,
            });
            if (isOwnSessionOnSharedMachine) {
                return await settleGuestSessionConnectedServiceAuthSwitch(settled, {
                    bindings,
                    writeOwnerMetadata: update => sync.patchSessionMetadataWithRetry(sessionId, update, {
                        accountLifetime: sessionAccountLifetime, serverId: sessionRouteServerId,
                    }),
                });
            }
            return readSessionConnectedServiceAuthSwitchActionResult(settled);
        }, [actionExecutor, isOwnSessionOnSharedMachine, pendingRecoveryApproval.requestApproval, sessionAccountLifetime,
            sessionAccountScope, sessionEncryptionMode, sessionId, sessionRouteServerId, sessionStart]);
        const readSessionConnectedServicesAuthOptions = React.useCallback(async () => {
            const result = await callWorkflowAction({
                actionId: ACTION_OPTIONS_RESOLVE_ACTION_ID_V1,
                input: {
                    actionId: SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, fieldPath: 'routing',
                    draftInput: { sessionId, machineId: controlMachineTarget?.machineId },
                },
                context: { surface: 'ui', authority: 'present_user', defaultSessionId: sessionId, serverId: sessionRouteServerId },
                execute: createFrontDoorActionExecute(actionExecutor),
                accountLifetime: sessionAccountLifetime,
                parseResult: value => getActionSpec(ACTION_OPTIONS_RESOLVE_ACTION_ID_V1).outputSchema!
                    .parse(value) as PublicActionResultById[typeof ACTION_OPTIONS_RESOLVE_ACTION_ID_V1],
            });
            return result.options.flatMap(option => {
                const routing = SessionConnectedServiceAuthSwitchRoutingSchema.safeParse(option.value);
                return routing.success ? [routing.data] : [];
            });
        }, [actionExecutor, controlMachineTarget?.machineId, sessionAccountLifetime, sessionId, sessionRouteServerId]);
        const requestedRouteSelection = React.useMemo(() => {
            const requested = effectiveModelTransitionActionRequired?.requestedSelection;
            if (!requested) return null;
            if (!isTeamCredentialProviderModelPickerValue(requested)) return requested;
            const { kind: _kind, ...ref } = requested;
            return { source: 'team_resource' as const, ...ref };
        }, [effectiveModelTransitionActionRequired?.requestedSelection]);
        const poolSuppliedSelection = modelSelectionDisposition?.poolSuppliedNativeSelection ?? null;
        const sessionAuthRoute = React.useMemo<Parameters<typeof useSessionConnectedServicesAuthSwitch>[0]['route']>(() => ({
                phase: session.active === true || (!modelSelectionDisposition?.proposedSelectionV2 && !modelSelectionDisposition?.contextSelection)
                    ? 'running' : 'draft',
                selection: requestedRouteSelection ?? modelSelectionDisposition?.proposedSelectionV2?.ref ?? modelSelectionDisposition?.contextRouteSelection ?? null,
                appliedSelection: (modelSelectionDisposition?.activeRouteSelection && poolSuppliedSelection)
                    ?? modelSelectionDisposition?.activeRouteSelection ?? null,
                // Without applied evidence (before the first answer, or after the vendor changed the model)
                // the published model still says the source; not for a Team or connected choice, which it cannot name.
                reportedSelection: poolSuppliedSelection ?? modelSelectionDisposition?.lastAppliedRouteSelection ?? confirmedProviderRoute
                    ?? (modelSelectionDisposition?.proposedSelectionV2 && !modelSelectionDisposition.proposedSelection
                        ? null : modelSelectionDisposition?.reportedSelection ?? null),
                appliedProviderSource: providerLaunchBinding ? {
                    connectionId: providerLaunchBinding.connectionId, ...providerLaunchBinding.displaySnapshot,
                } : null,
                appliedConnectedAccountBindings,
                selectedConnectedAccountBinding: visibleLocalModelTransitionActionRequired?.connectedAccountBinding,
                transitionPending: Boolean(requestedRouteSelection) || (modelSelectionDisposition?.selectionTransitionPending ?? false),
                sources: providerModelProjection.shownData?.groups,
                teamSources: teamCredentialCatalog.resources.map(resource => ({
                    teamId: resource.teamId, resourceId: resource.id, displayName: teamCredentialCatalog.displayNames[resource.id] ?? t('common.unavailable'),
                    sharerLabel: resource.teamId === null ? resourceSharerLabel(resource) : null,
                })),
        }), [session.active, modelSelectionDisposition, poolSuppliedSelection, requestedRouteSelection, providerLaunchBinding, appliedConnectedAccountBindings, confirmedProviderRoute,
            visibleLocalModelTransitionActionRequired?.connectedAccountBinding,
            providerModelProjection.shownData?.groups, teamCredentialCatalog.displayNames, teamCredentialCatalog.resources]);
        const activePoolPin = session[SESSION_OWNER_METADATA_PROJECTION]?.ownerMetadata.connectedServices?.multiProviderPoolPinV1;
        const sessionConnectedServicesAuthSwitch = useSessionConnectedServicesAuthSwitch({
            pinnedPool: activePoolPin && sessionAccountLifetime ? { pin: activePoolPin, lifetime: sessionAccountLifetime } : undefined,
            sessionConfiguration: session,
            guestAccountPicker: isOwnSessionOnSharedMachine,
            routeSources: sessionRouteSources,
            nativeAgentTargetKey: providerAgentTargetKey,
            readRoutingOptions: readSessionConnectedServicesAuthOptions,
            route: sessionAuthRoute,
            sessionId,
            agentId,
            agentTitle: currentAgentLabel,
            machineId: controlMachineTarget?.machineId ?? null,
            serverId: sessionRouteServerId,
            connectedAccounts: currentSessionAgentCatalogEntry?.connectedAccounts ?? [],
            connectedToNativeSwitchUnsupported: currentLifecycleAgentCapabilities?.capabilities.connectedToNativeSwitchUnsupported,
            armedAuthoringTarget: armedContinuationTarget ? armedContinuationTarget.authoringTarget : undefined,
            armedBindings: inSessionAgentPicker.armedContinuation?.selection.connectedServices,
            setArmedBinding: inSessionAgentPicker.armedContinuationSubmission ? undefined : inSessionAgentPicker.setArmedBinding,
            agentIdentity: currentSessionAgentCatalogEntry
                ? parseQualifiedPluginContributionKey(currentSessionAgentCatalogEntry.qualifiedId)
                : null,
            teamCredentialResources: teamCredentialConnectedServiceResources,
            teamCredentialDisplayNames: teamCredentialCatalog.displayNames,
            teamCredentialResourceStatusByKey: teamCredentialCatalog.resourceStatusByKey,
            teamNameById: teamCredentialCatalog.teamNameById,
            sessionMetadata: ownerMetadata,
            settings: {
                connectedServicesDefaultProfileByServiceId: settings.connectedServicesDefaultProfileByServiceId,
                connectedServicesProviderStateSharingSettingsV1: settings.connectedServicesProviderStateSharingSettingsV1,
            },
            switchingDisabledReason: isReadOnly ? 'read_only' : null,
            sessionActive: session.active === true,
            intentionalRestartSignals,
            intentionalRestartSourceEvents,
            applyBinding: applySessionConnectedServicesAuthBinding,
        });
        const connectedServicesRestartState = sessionConnectedServicesAuthSwitch.restartState;
        const connectedServicesAuthRecoveryChip = sessionConnectedServicesAuthSwitch.connectedServicesAuthChip;
        const sessionStatusResuming = sessionStatus.state === 'resuming';
        const providerBindingBanner = React.useMemo(() => {
            if (modelTransitionFailureText) {
                return {
                    kind: 'unavailable' as const,
                    action: 'choose-model' as const,
                    title: modelTransitionFailureText,
                    body: null,
                    wrapText: true,
                    actionLabel: t('session.providerBinding.chooseModelAction'),
                };
            }
            const requestedTransitionSelection = effectiveModelTransitionActionRequired?.requestedSelection ?? null;
            // A Team resource is named by the Team's own resource, never by the
            // personal Provider connection this session happens to be launched
            // with: naming that connection here would attribute the pending
            // change to a credential nobody chose.
            const requestedTeamSelection = requestedTransitionSelection !== null
                && isTeamCredentialProviderModelPickerValue(requestedTransitionSelection)
                ? requestedTransitionSelection
                : null;
            const requestedProviderSelection = requestedTransitionSelection !== null
                && 'providerConnectionId' in requestedTransitionSelection
                ? requestedTransitionSelection
                : null;
            const requestedProviderGroup = requestedProviderSelection?.providerConnectionId
                ? providerModelProjection.data?.groups.find(
                    (group) => group.connectionId === requestedProviderSelection.providerConnectionId,
                ) ?? null
                : null;
            const requestedTeamResourceName = requestedTeamSelection
                ? teamCredentialCatalog.displayNames[requestedTeamSelection.resourceId] ?? null
                : null;
            const exactRestartSource = exactConnectedAccountRestart
                ? readProjectedConnectedAccountRoute(exactConnectedAccountRestart.modelRef,
                    providerModelProjection.data?.groups, exactConnectedAccountRestart.binding)?.source
                : null;
            const transitionBanner = requestedTransitionSelection && (session.active !== true || modelPublicationRequiresRestart || exactConnectedAccountRestart)
                ? {
                    kind: 'changed' as const,
                    action: 'restart' as const,
                    providerName: requestedTeamSelection
                        ? requestedTeamResourceName ?? requestedTeamSelection.agentTargetKey
                        : exactConnectedAccountRestart
                            ? exactRestartSource?.providerName ?? agentId ?? requestedTransitionSelection.agentTargetKey
                            : requestedProviderGroup?.providerName ?? providerLaunchBinding?.displaySnapshot.providerName
                                ?? agentId ?? requestedTransitionSelection.agentTargetKey,
                    connectionName: requestedTeamSelection
                        ? requestedTeamSelection.modelId
                        : exactConnectedAccountRestart
                            ? exactRestartSource?.connectionName ?? requestedTransitionSelection.modelId
                            : requestedProviderGroup?.connectionName ?? providerLaunchBinding?.displaySnapshot.connectionName
                                ?? requestedTransitionSelection.modelId,
                }
                : null;
            // A shared Team credential that refused this request is the most
            // specific current fact about the binding, so it outranks the
            // binding's own static states — but never a change the person just
            // asked for, which is still waiting on them.
            // Staleness is the usage-limit owner's rule, reused rather than
            // re-decided: once the runtime has done meaningful work after the
            // refusal, the refusal is history and its banner must go.
            if (transitionBanner === null && !sessionRuntimeStatusSource.hasActivityAfterRuntimeIssue) {
                const teamCredentialDenial = presentSessionTeamCredentialDenial({
                    issue: sessionRuntimeStatusSource.lastRuntimeIssue ?? null,
                    resolveResourceDisplayName: (resourceId) => teamCredentialCatalog.displayNames[resourceId] ?? null,
                    resolveSourceOwnerName: (resourceId) => teamCredentialCatalog.resources.find((resource) => resource.id === resourceId)?.sourceOwnerDisplayName ?? null,
                });
                if (teamCredentialDenial) return teamCredentialDenial;
            }
            const bindingBanner = providerBindingPresentation?.banner ?? null;
            const banner = transitionBanner
                // Only a running Session is still on the old connection; a stopped one starts on the changed one.
                // A created computer that sleeps, starts or stops can't answer: that is its own line, not a Provider problem.
                ?? (bindingBanner?.kind === 'changed' && session.active !== true
                    || bindingBanner?.kind === 'status-error' && (machinePower
                        || sessionMachineRecord?.managedMachineRef && providerBindingStatus.unansweredReturn) ? null : bindingBanner);
            if (!banner) return null;
            const params = { provider: banner.providerName, connection: banner.connectionName };
            switch (banner.kind) {
                case 'changed':
                    return {
                        ...banner,
                        title: t('session.providerBinding.changedTitle'),
                        body: t('session.providerBinding.changedBody', params),
                        actionLabel: t('settingsProviders.errors.actions.reviewAndRestart'),
                    };
                case 'unavailable':
                    return {
                        ...banner,
                        title: t('session.providerBinding.unavailableTitle'),
                        body: t('session.providerBinding.unavailableBody', params),
                        actionLabel: t('session.providerBinding.chooseModelAction'),
                    };
                case 'disabled':
                    return {
                        ...banner,
                        title: t('session.providerBinding.disabledTitle'),
                        body: t('session.providerBinding.disabledBody', params),
                        actionLabel: t('settingsProviders.errors.actions.reviewConnection'),
                    };
                case 'incompatible':
                    return {
                        ...banner,
                        title: t('session.providerBinding.incompatibleTitle'),
                        body: t('session.providerBinding.incompatibleBody', params),
                        actionLabel: t('session.providerBinding.chooseModelAction'),
                    };
                case 'status-error':
                    return {
                        ...banner,
                        title: t(banner.errorPresentation.titleKey),
                        body: t(banner.errorPresentation.descriptionKey),
                        actionLabel: t('settingsProviders.errors.actions.retry'),
                    };
            }
        }, [
            modelTransitionFailureText,
            agentId,
            effectiveModelTransitionActionRequired,
            exactConnectedAccountRestart,
            machinePower,
            sessionMachineRecord?.managedMachineRef,
            providerBindingStatus.unansweredReturn,
            modelPublicationRequiresRestart,
            providerBindingPresentation?.banner,
            providerLaunchBinding?.displaySnapshot.connectionName,
            providerLaunchBinding?.displaySnapshot.providerName,
            providerModelProjection.data?.groups,
            session.active,
            sessionRuntimeStatusSource.lastRuntimeIssue,
            sessionRuntimeStatusSource.latestTurnStatus,
            sessionRuntimeStatusSource.latestTurnStatusObservedAt,
            sessionRuntimeStatusSource.hasActivityAfterRuntimeIssue,
            teamCredentialCatalog.displayNames, teamCredentialCatalog.resources,
        ]);
        // The binding family speaks on the composer's one status line, never as a card: its short state,
        // its one recovery when the viewer can take it, and its body as the line's detail.
        const providerRefusedMessageId = React.useMemo(() => providerLaunchBinding && discardedMessages
            ? findProviderRefusedMessage(discardedMessages, providerLaunchBinding.connectionId)?.id : undefined, [discardedMessages, providerLaunchBinding]);
        const providerBindingLine = React.useMemo<SessionViewProviderBindingLine | null>(() => providerBindingBanner
            ? {
                // A refusal says its reason in the line itself: a phone has no tooltip to read it in.
                ...(providerBindingBanner.kind === 'team-credential-denied'
                    ? { text: providerBindingBanner.line, wrapText: true, wrapAction: true, statesFailure: true }
                    : { text: providerBindingBanner.title, ...(providerBindingBanner.body ? { detail: providerBindingBanner.body } : {}) }),
                ...('wrapText' in providerBindingBanner ? { wrapText: true } : {}),
                // Only the connection's own settled state is why a message was refused; a change or an unanswered check isn't.
                ...(providerRefusedMessageId && (providerBindingBanner.kind === 'disabled' || providerBindingBanner.kind === 'unavailable'
                    || providerBindingBanner.kind === 'incompatible') ? { rowId: providerRefusedMessageId } : {}),
                action: providerBindingBanner.action === 'restart' && (!hasWriteAccess || isRuntimeFreshActiveTurn)
                    ? null
                    : providerBindingBanner.action,
                color: theme.colors.state.attention.textForeground,
            }
            : null, [hasWriteAccess, isRuntimeFreshActiveTurn, providerBindingBanner, providerRefusedMessageId, theme.colors.state.attention.textForeground]);
        // Queued input waiting on this Session to start speaks on the same line, never as a card: the
        // producer (`resolvePendingActivationBanner`) keeps the fact; the line states it with one recovery.
        // A managed wake keeps its own badge and popover, which own its observed stages.
        const pendingQueueMachineName = getMachineSentenceName(sessionMachineRecord);
        const machinePairingRequired = sessionMachineRecord?.pairingRequired === true && !isEmbedWindowContext();
        // The main transcript's queue size, said once on the line instead of a header over the queue.
        // Count acknowledged input that is still in the queue. A launch owns its first message
        // and a message already being delivered has a committed transcript slot.
        const mainQueuedMessages = React.useMemo(
            () => pendingMessages.filter((message) => isPendingMessageForRecipient(message, undefined)
                // An answer the Home keeps stands on its request's own row.
                && !message.pendingNativeAnswer
                && !isPendingToldElsewhere(message, session.ownerAccountId)
                && !isUnacknowledgedLocalPendingMessage(message)
                && !isPendingTerminalTeamRefusal(message.pendingDeliveryStatus, message.pendingDeliveryBlockedReason)
                && !isLaunchOwnedPendingMessage(message) && !isPendingMessageInDelivery(message)),
            [pendingMessages, session.ownerAccountId],
        );
        const mainPendingCount = mainQueuedMessages.length;
        const pendingAgentSetupHref = sessionDeliveryFailure?.recovery === 'agent_setup' && sessionMachineRecord
            && hasWriteAccess && embedded?.navigation !== 'none'
            ? machinePageHref({ door: 'rail', page: 'agents', target: { machineId: sessionMachineRecord.id, serverId: sessionRouteServerId },
                agentId: sessionActionDefaultBackend?.displayAgentType ?? undefined }) : null;
        const pendingQueueLine = React.useMemo<SessionViewPendingQueueLine | null>(() => {
            if (failedFolderActivation !== undefined && currentDirectoryRecovery) return null;
            if (mainQueuedMessages.some(message =>
                message.pendingDeliveryStatus === 'blocked' && pendingDeliveryWaitsForOwnerInEmbed(message))) {
                return {
                    text: t('session.pendingMessages.indicator', { count: mainPendingCount }),
                    action: null,
                    color: theme.colors.text.tertiary,
                };
            }
            if (pendingActivationPresentation?.holdReason === 'waits_for_person') {
                return { text: t('session.embedded.messageWaits'), wrapText: true, action: null, color: sessionStatus.statusColor };
            }
            // A visitor can't repair a failed start. The message's own row says it when it carries the refusal.
            if (isEmbedWindowContext() && pendingActivationPresentation?.kind === 'failed') {
                return pendingMessages.some(message => message.pendingDeliveryStatus === 'blocked') ? null
                    : { text: t('session.embedded.messageWaits'), wrapText: true, action: null, color: sessionStatus.statusColor };
            }
            // A queued message blocked by the Session's account is the one cause: the presenter's words,
            // with the account chooser as its next action, instead of the activation's own failure title.
            if (sessionDeliveryFailure && !pendingActivationPresentation?.managedWakeProjection) {
                return {
                    text: sessionDeliveryFailure.message,
                    // A message in this transcript says it itself; a helper Run's message is on that Run's page.
                    ...(deliveryFailureMessage && !deliveryFailureMessage.recipient ? { rowId: deliveryFailureMessage.id } : {}),
                    // It says why nothing was sent and what to do next, so it is never cut.
                    wrapText: true,
                    wrapAction: true,
                    ...(sessionDeliveryFailure.detail ? { detail: sessionDeliveryFailure.detail } : {}),
                    action: !hasWriteAccess ? null
                        // A running turn is never cut for this; a closed Session opens again with the message it held.
                        : sessionDeliveryFailure.recovery === 'restart'
                            ? session.active === true ? isRuntimeFreshActiveTurn ? null : 'restart'
                                : canOpenSession && (isMachineReachable || isMachineStartedByWaitingInput(sessionMachineRecord)) ? 'deliver_and_resume' : null
                        : sessionDeliveryFailure.recovery === 'new_session' || sessionDeliveryFailure.recovery === 'sign_in_again'
                            || sessionDeliveryFailure.recovery === 'continue_with_history'
                            || sessionDeliveryFailure.recovery === 'agent_setup' && pendingAgentSetupHref
                            || sessionDeliveryFailure.recovery === 'review_connection' && providerLaunchBinding
                            || sessionDeliveryFailure.recovery === 'choose_model' || sessionDeliveryFailure.recovery === 'choose_account' ? sessionDeliveryFailure.recovery : null,
                    color: theme.colors.state.attention.textForeground,
                };
            }
            // The machine's Start waits for the person: that is the one cause, with Review opening that exact approval.
            if (sessionStartApprovalId) {
                return { text: t('managedWake.startWaitingForYou'), action: 'review_start',
                    color: theme.colors.state.attention.textForeground };
            }
            const presentation = pendingActivationPresentation;
            if (!presentation || presentation.managedWakeProjection && presentation.kind !== 'waking') return null;
            if (machinePairingRequired && (presentation.kind === 'queued_offline'
                || presentation.kind === 'held_offline' || presentation.kind === 'waiting_offline')) {
                return { text: t('machineDetailPage.pairAgain.signedOut'), wrapText: true,
                    action: null, machineAction: 'pair_again', color: theme.colors.state.attention.textForeground };
            }
            const action: SessionViewPendingQueueAction | null = presentation.primaryAction && presentation.row
                ? presentation.primaryAction
                : presentation.secondaryAction && presentation.row?.localId ? 'keep_queued' : null;
            if (waitsForResume) {
                return { text: t('session.pendingActivation.messageWaitingForResume'), wrapText: true,
                    action, color: sessionStatus.statusColor };
            }
            // Offline kinds name the Machine the message waits for.
            const copy = pendingActivationLineCopy(presentation.kind, pendingQueueMachineName, presentation.holdCause, waitingForOwnerName);
            return {
                text: presentation.titleKey ? t(presentation.titleKey) : copy.text,
                // It says why nothing was sent, so it is never cut.
                ...(presentation.detailKey || presentation.kind === 'open_in_older_terminal' ? { wrapText: true } : {}),
                detail: presentation.detailKey ? t(presentation.detailKey) : copy.detail,
                action,
                ...(presentation.titleKey === 'managedWake.ownRentalWakeRequired' && !isEmbedWindowContext()
                    ? { machineAction: 'open' as const } : {}),
                color: presentation.kind === 'failed' || presentation.detailKey
                    ? theme.colors.state.attention.textForeground : sessionStatus.statusColor,
            };
        }, [canOpenSession, currentDirectoryRecovery, deliveryFailureMessage, failedFolderActivation, hasWriteAccess, isMachineReachable, isRuntimeFreshActiveTurn, machinePairingRequired, mainPendingCount, mainQueuedMessages, pendingActivationPresentation, pendingAgentSetupHref, pendingMessages, pendingQueueMachineName, providerLaunchBinding, session.active, sessionDeliveryFailure, sessionMachineRecord, sessionStartApprovalId, sessionStatus.statusColor, theme.colors.state.attention.textForeground, theme.colors.text.tertiary, waitingForOwnerName, waitsForResume]);
        // An agent exchange paused for the person (lab T1), here or in one of this Session's Runs: the held input carries its exact original root.
        const exchangeCheckInRoot = useSessionExchangeCheckInRoot(sessionId, sessionAccountScope);
        // Its first message states the launch outcome (a Bot's quiet first-run seed does not).
        const launchOutcomeShown = React.useMemo(
            () => pendingMessages.some((message) => isLaunchOwnedPendingMessage(message)
                && !resolvePendingMessageContentPresentation(message, session.ownerAccountId).hostOnboarding),
            [pendingMessages, session.ownerAccountId],
        );
        // Only host updates in the queue (a worker's finish, told quietly): they wait for the next turn, not for a send.
        const queuedAreNextTurnUpdates = React.useMemo(
            () => mainQueuedMessages.length > 0 && mainQueuedMessages.every(message => isNextTurnHostInput(message, session.ownerAccountId)),
            [mainQueuedMessages, session.ownerAccountId],
        );
        // The account chooser the usage-limit card also opens ("Runs through"), not a second picker.
        const openSessionAccountChooser = useEventCallback(() => {
            if (connectedServicesAuthRecoveryChip) requestComposerActionChipOpen(connectedServicesAuthRecoveryChip.key);
            else router.push('/(app)/settings/connected-services');
        });
        const continueStartFailureRecovery = useEventCallback((next: () => void) => {
            if (session.archivedAt == null) {
                next();
                return;
            }
            const lifetime = sessionAccountLifetime;
            if (!lifetime?.isCurrent()) return;
            const canContinue = () => lifetime.isCurrent() && composerPresentationMountedRef.current;
            const fallback = t('sessionInfo.failedToUnarchiveSession');
            fireAndForget((async () => {
                try {
                    const refusal = await reopenSessionForStartFailureRecovery(session, lifetime);
                    if (!canContinue()) return;
                    if (refusal) {
                        Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(refusal, fallback));
                        return;
                    }
                    next();
                } catch (error) {
                    if (canContinue()) Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(error, fallback));
                }
            })(), { tag: 'SessionView.startFailure.reopen' });
        });
        const mayKeepSessionStopped = React.useMemo(() => !!sessionAccountLifetime && !embedded
            && isSessionAccessOwner(session.access, session.accessLevel)
            && readSessionCanStop(session),
        [embedded, session, sessionAccountLifetime]);
        const keepSessionStopped = useEventCallback(async () => {
            const lifetime = sessionAccountLifetime;
            if (!lifetime) return;
            const shouldContinue = () => lifetime.isCurrent() && composerPresentationMountedRef.current;
            const stop = async (): Promise<void> => {
                if (!shouldContinue()) return;
                try {
                    await stopSessionAndRunAction({
                        stopSession: () => executeSessionLifecycleAction('session.stop', sessionId, {
                            serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId,
                            stopIntent: 'explicit_stop',
                        }),
                        stopErrorMessage: t('sessionInfo.failedToStopSession'),
                    });
                } catch (error) {
                    presentSessionActionOutcome(error, lifetime, { onRetry: () => { void stop(); }, shouldContinue });
                }
            };
            await stop();
        });
        /** Where the connection this Session runs through is turned on, for the computer it runs on. */
        const openSessionProviderConnection = React.useCallback(async () => {
            if (!providerLaunchBinding) return;
            await dispatchProviderRecoveryAction({ router, recovery: { action: 'review_connection', connectionId: providerLaunchBinding.connectionId,
                machine: resolveSessionProviderRecoveryTarget({ serverId: session.serverId,
                    replacementContinuation: session.replacementContinuation }, ownerMetadata?.machineId) } });
        }, [ownerMetadata?.machineId, providerLaunchBinding, router, session.replacementContinuation, session.serverId]);
        const keyCapRecovery = visibleUsageLimitRecoveryPresentation?.needsPerson
            && sessionRuntimeStatusSource.lastRuntimeIssue?.usageLimit?.recoveryDecision === 'manual_intervention'
            && ownsSession && providerLaunchBinding && sessionAccountLifetime?.isCurrent()
            && sessionAccountScope && areServerAccountScopesEqual(sessionAccountScope, getActiveServerAccountScope())
            ? (() => {
                const keyUrl = providerLaunchBinding.contributionKey
                    ? readAccountProviderDeclaration(providerLaunchBinding.contributionKey, declarationContext)?.definition.credential?.keyUrl
                    : undefined;
                return {
                    label: t(keyUrl ? 'settingsProvidersCollection.usage.manageKey' : 'settingsProvidersCollection.replace'),
                    onPress: () => {
                        if (!sessionAccountLifetime.isCurrent()) return;
                        if (keyUrl) void openExternalUrlWithFeedback(keyUrl);
                        else void openSessionProviderConnection();
                    },
                };
            })() : null;
        const handlePendingQueueAction = React.useCallback(async (action: Exclude<SessionViewPendingQueueAction, 'restart' | 'deliver_and_resume'>) => {
            if (action === 'review_start') openSessionStartApproval();
            else if (action === 'resume' || action === 'retry') await handleResumeSession();
            else if (action === 'new_session') {
                if (!sessionAccountLifetime?.isCurrent() || !sessionAccountScope) return;
                // The authoring owner shows a refusal or a waiting approval.
                await openSessionAuthoringAction({ sourceSession: { sessionId, serverId: sessionAccountScope.serverId } },
                    sessionAccountLifetime, { executeAction: (_actionId, input, invocation) => actionExecutor.execute('session.authoring.open', input, {
                        serverId: sessionAccountScope.serverId, expectedAccountId: sessionAccountScope.accountId, surface: 'ui',
                        ...(invocation?.signal ? { signal: invocation.signal } : {}) }) });
            }
            else if (action === 'continue_with_history') continueWithHistory();
            else if (action === 'agent_setup') {
                if (pendingAgentSetupHref) router.push(admitInternalRouteHref(pendingAgentSetupHref));
            }
            else if (action === 'choose_account') openSessionAccountChooser();
            else if (action === 'review_connection') await openSessionProviderConnection();
            else if (action === 'choose_model') openSessionModelPicker();
            // Signing a refused account in again is the existing Connected services recovery.
            else if (action === 'sign_in_again') router.push('/(app)/settings/connected-services');
            else {
                // A computer that answers may have the start under way, and a started Agent takes every queued message.
                const startMayBeRunning = action === 'keep_queued' && isMachineReachable
                    && (pendingActivationPresentation?.kind === 'waiting' || pendingActivationPresentation?.kind === 'waking');
                if (await handlePendingActivationRequest(action) && startMayBeRunning && mayKeepSessionStopped) await keepSessionStopped();
            }
        }, [actionExecutor, continueWithHistory, handlePendingActivationRequest, handleResumeSession, isMachineReachable, keepSessionStopped, mayKeepSessionStopped,
            openSessionAccountChooser, openSessionModelPicker, openSessionProviderConnection, openSessionStartApproval, pendingActivationPresentation,
            pendingAgentSetupHref, router,
            sessionAccountLifetime, sessionAccountScope, sessionId]);
        // The machine's guard is about to stop this Session, stopped it, or the next message is waking it.
        const guardPresentationKey = JSON.stringify(ownerMetadata?.sessionGuardStateV1 ?? null);
        // The composer's line is the one place that says the Machine is deleted or its access withdrawn.
        const endedReasonText = inactiveUi.inactiveStatusTextKey === 'session.accessWithdrawn' || inactiveUi.inactiveStatusTextKey === 'session.machineDeleted'
            ? t(inactiveUi.inactiveStatusTextKey) : null;
        // Where a message only waits or is refused, no line may promise that it starts the Session.
        const messageStartsSession = nextMessageStartsSession(session, useSetting('sessionInactiveResumePolicy'), canOpenSession, sessionMachineRecord)
            && endedReasonText === null;
        const guardState = React.useMemo(() => autoResumeAdmission === 'held_by_person' ? null
            : readSessionListGuardState(JSON.parse(guardPresentationKey)), [autoResumeAdmission, guardPresentationKey]);
        const guardComposerState = React.useMemo(() => resolveSessionGuardComposerState({
            guard: guardState,
            messageStartsSession,
            sessionActive: session.active === true,
            resuming: sessionStatusResuming,
            nowMs: Date.now(),
        }), [guardState, messageStartsSession, session.active, sessionStatusResuming]);
        const idleStopAt = guardComposerState?.kind === 'stopped' && guardState?.kind === 'stopped'
            && guardState.rule === 'idle_sessions' && transcriptSource.kind === 'app' && !isEmbedWindowContext()
            ? guardState.at : null;
        const tailStopMarker = useStorage((state) => {
            if (idleStopAt === null) return null;
            const transcript = state.sessionMessages[sessionId];
            if (!transcript?.isLoaded) return null;
            const tailId = transcript.messageIdsOldestFirst.at(-1);
            const tail = tailId === undefined ? undefined : transcript.messagesById[tailId];
            return tail?.kind === 'agent-event' ? tail : null;
        }, { sessionMessages: idleStopAt === null ? [] : [sessionId] });
        const tailStop = tailStopMarker ? readSessionStopTranscriptRecordV1(tailStopMarker.event) : null;
        const requestedTailStop = tailStop?.at === idleStopAt && tailStop.rule === 'idle_sessions' ? tailStop : null;
        const tailStopRecord = useSessionStopRecord({
            serverId: transcriptSource.serverId,
            sessionId: requestedTailStop ? sessionId : null,
            at: requestedTailStop?.at ?? 0,
        });
        const idleStopShownInTranscript = requestedTailStop !== null
            && resolveSessionStopMarkerRecord(requestedTailStop, tailStopRecord).status === 'stopped';
        const guardMachineId = controlMachineTarget?.machineId ?? null;
        const keepGuardedSessionRunning = React.useCallback(() => {
            if (!guardMachineId || !sessionAccountLifetime?.isCurrent()) return;
            fireAndForget((async () => {
                const kept = await keepMachineGuardWorkRunningViaAction({ machineId: guardMachineId, serverId: sessionRouteServerId || null,
                    expectedAccountId: sessionAccountLifetime.scope.accountId, sessionId });
                if (!kept.ok) Modal.alert(t('machineGuard.session.keepRunning'), t('machineGuard.session.keepRunningFailed'));
            })(), { tag: 'SessionView.guardKeepRunning' });
        }, [guardMachineId, sessionId, sessionRouteServerId, sessionAccountLifetime]);
        const keepGuardOnUserTextEdit = useSessionGuardDraftActivity({ keepRunning: keepGuardedSessionRunning,
            active: surfaceFocusSignal,
            warningKey: hasWriteAccess && guardMachineId && guardComposerState?.kind === 'warning'
                ? JSON.stringify([sessionAccountScopeKey, sessionId, guardMachineId, guardComposerState.countdownTo]) : null });
        const onUserTextEdit = React.useCallback((text: string) => {
            stoppedStartIntentEdit.current?.(text);
            keepGuardOnUserTextEdit();
            if (activeComposerRefRef.current.kind === 'session' && sessionAccountLifetime?.isCurrent()
                && !attachmentDraftManager.draftsLoading && !text.trim()) {
                clearUndeliveredFirstMessage({ scope: sessionAccountLifetime.scope, sessionId, emptied: {
                    text, hasFiles: selectComposerAttachmentDrafts(getAttachmentDraftsSnapshot(), readAttachmentReferences()).length > 0,
                } });
            }
        }, [attachmentDraftManager.draftsLoading, getAttachmentDraftsSnapshot, keepGuardOnUserTextEdit, readAttachmentReferences, sessionAccountLifetime, sessionId]);
        // The approval cards' own source: an open ask there is said by its card, never as "Ready".
        const approvalAskWaiting = approvalRequests.some(request => request.approval.status === 'open');
        const startFailureCandidate = React.useMemo(() => {
            // Wait for the queue to settle so the notice points to the appropriate way to retry.
            const queuedInputDeliverable = readQueuedInputDeliverable(pendingMessages, session,
                pendingMessagesLoaded === true || pendingReadState === 'error');
            const notice = queuedInputDeliverable === null ? null : resolveSessionStartFailureNotice({
                issue: session.lastRuntimeIssue,
                sessionActive: session.active === true,
                session,
                appliedProviderBinding: providerLaunchBinding,
                configuredAgentTitle: isConfiguredAcpStartSignInFailure(session.lastRuntimeIssue)
                    ? readConfiguredAgentCatalogTitle(sessionAgentCatalogEntries, providerAgentTargetKey) : undefined,
                queuedInputDeliverable,
                permissionModeUpdatedAt: session.permissionModeUpdatedAt,
                modelModeUpdatedAt: session.modelModeUpdatedAt,
                conversationGoneIssue: pendingMessages.reduce<ReturnType<typeof readConversationGoneIssue>>((found, message) =>
                    found ?? readConversationGoneIssue(message.pendingDeliveryRuntimeIssue), null),
            });
            return notice && pendingMessagesStateStartFailure(pendingMessages, notice.message,
                { session, machineAccessRemoved: sessionMachineAccessRemoved }) ? { ...notice, causeStatedByMessage: true as const } : notice;
            // The catalog can bring the name of the person who shares the Session's model.
        }, [pendingMessages, pendingMessagesLoaded, pendingReadState, providerAgentTargetKey, providerLaunchBinding, session, sessionAgentCatalogEntries, sessionMachineAccessRemoved, teamCredentialCatalog.resources]);
        const continuationIssueAt = startFailureCandidate?.continuesWithHistory === true
            && transcriptSource.kind === 'app' && pendingMessagesLoaded === true && !pendingReadState && pendingMessages.length === 0
            ? startFailureCandidate.issue.occurredAt : null;
        const refusalWasContinued = useStorage((state) => {
            if (continuationIssueAt === null) return false;
            if (state.sessionPending[sessionId]?.discarded.some(message =>
                isPendingMessageForRecipient(message, undefined) && isRetainedContinuationRefusal(message)
                && isPendingOutboxProjectionVisible(message, sessionAccountScope))) return false;
            return Object.values(state.sessionListRowsByServerId[sessionRouteServerId] ?? {}).some(row =>
                row.forkV1?.continuation === true && row.forkV1.parentSessionId === sessionId && row.createdAt > continuationIssueAt);
        }, continuationIssueAt === null ? {} : { sessionListRowsByServerId: [sessionRouteServerId], sessionPending: [sessionId] });
        const startFailureNotice = refusalWasContinued ? null : startFailureCandidate;
        // The account the person chose after the refusal; the Session's own sign-in has no name here.
        const startFailureChosenAccount = startFailureNotice
            && typeof ownerMetadata?.connectedServicesUpdatedAt === 'number'
            && ownerMetadata.connectedServicesUpdatedAt > startFailureNotice.issue.occurredAt
            ? sessionConnectedServicesAuthSwitch.nativeSourceLabel : null;
        const lastTurnFailureText = sessionStatus.awareness.operational.reasons.includes('failed')
            ? describeSessionLastTurnFailure(sessionRuntimeStatusSource.lastRuntimeIssue) : null;
        const readerTurnFailureText = isReadOnly
            && sessionRuntimeStatusSource.viewer?.follow.follows === false
            && isSessionAwarenessContentReadableV1(sessionStatus.awareness.encryption)
            && (sessionStatus.state !== 'failed' || !shouldShowInput || !draftsAdmitted)
            ? lastTurnFailureText : null;
        // An announced stop and its Keep running outrank the footer's terminal and external Agent lines, which
        // return once the stop is withdrawn. Without a composer there is no status line to say it, so they stay.
        const footerYieldsToGuardStop = shouldShowInput && draftsAdmitted && guardComposerState?.kind === 'warning';
        const composerNotice = resolveSessionComposerNotice({
            blockingQuestionTrayShown: unansweredQuestionRequests.length > 0,
            startFailureNoticeShown: startFailureNotice !== null,
            // On a Session of ours the row only offers Import: it says nothing about the work, so the status line still does.
            footerNoticeShown: !footerYieldsToGuardStop
                && ((externalControlFooter !== null && externalSessionRuntime.takeoverRequired) || isLocallyAttached),
        });
        // A question of this Session's own is one of those Work counts: its line stays beside it.
        const workStateBadgesShown = composerNotice === null || (composerNotice === 'blocking_question' && hasWorkOverview);
        const sessionStatusBadges = React.useMemo<ReadonlyArray<AgentInputStatusBadge>>(() => {
            const badges = [...usageLimitRecoveryBadges, ...staleSessionRunnerBadges, ...cliVersionBadges,
                ...(workStateBadgesShown ? sessionWorkStateBadges : [])];
            return badges.length > 0 ? badges : EMPTY_AGENT_INPUT_STATUS_BADGES;
        }, [cliVersionBadges, sessionWorkStateBadges, staleSessionRunnerBadges, usageLimitRecoveryBadges, workStateBadgesShown]);
        React.useEffect(() => {
            if (!workStateBadgesShown && activeStatusBadgeKey === SESSION_WORK_STATE_STATUS_BADGE_KEY) setActiveStatusBadgeKey(null);
        }, [activeStatusBadgeKey, workStateBadgesShown]);
        const { notice: homeNotice, reportUnanswered: reportHomeUnanswered } = useSessionHomeUnusableNotice(sessionRouteServerId);
        reportHomeUnansweredRef.current = reportHomeUnanswered;
        const homeNoticeText = homeNotice?.line ?? null;
        const homeNoticeDetail = homeNotice?.certificate?.body;
        const homeNoticeActionLabel = homeNotice?.action.label ?? null;
        const recoverHome = useEventCallback(() => homeNotice?.action.onPress());
        const homeNoticeRetryLabel = homeNotice?.secondaryAction?.label;
        const retryHome = useEventCallback(() => homeNotice?.secondaryAction?.onPress());
        const permissionRequestsHeldByAwayMachine = transcriptInteraction.machineOffline && transcriptInteraction.canApprovePermissions
            ? unansweredPermissionRequests.length : 0;
        const requestsAnswered = pendingPermissionRequests.length + pendingRequestLists.userActionRequests.length > 0
            && unansweredPermissionRequests.length + unansweredUserActionRequests.length === 0
            && sessionStatus.actionRequiredReason !== 'blocked_input';
        // The Start the Session's Work pane offers for the same sleeping computer.
        const machineToStart = useWaitingMachine(sessionRouteServerId || null,
            machinePower && permissionRequestsHeldByAwayMachine > 0 ? sessionMachineRecord?.id ?? null : null);
        const machineStartLabel = machineToStart?.action?.label ?? null;
        const machineStartReason = machineToStart?.reason ?? null;
        // Just pressed: the computer says so before its own state does.
        const machinePowerText = machineToStart && !machineToStart.action ? machineToStart.title : machinePower?.word;
        const startSleepingMachine = useEventCallback(() => machineToStart?.action?.onPress());
        const cloudSignInAction = React.useMemo(() => {
            if (sessionStatus.turnRetry?.reason !== 'authentication_required' || !ownsSession || embedded) return undefined;
            const entry = currentSessionAgentCatalogEntry;
            const label = t('connectionStatus.summary.signInAgain');
            if (session.runtimePlacement?.kind === 'home' || cloudAccount?.binding?.source === 'connected'
                || entry?.authPlugin?.support !== 'login_terminal') {
                if (!cloudAccount || !sessionAccountScope
                    || !areServerAccountScopesEqual(sessionAccountScope, getActiveServerAccountScope())) return undefined;
                const route = homeCloudAccount && buildConnectedAccountSettingsRoute(homeCloudAccount.service, {
                    kind: 'account', accountId: homeCloudAccount.accountId,
                });
                if (route) {
                    return {
                        label: t('connectedServicesSettings.homeCloudReplyOpenAccount'),
                        detail: t('connectedServicesSettings.homeCloudReplyRecovery', {
                            allow: t('connectedServicesSettings.homeCloudConsentAllow'),
                            cloudSessions: t('connectedServicesSettings.homeCloudConsentTitle'),
                        }),
                        onPress: () => router.push(admitInternalRouteHref(route)),
                    };
                }
                return { label, onPress: () => router.push(admitInternalRouteHref(SETTINGS_ROUTES.connectedServices)) };
            }
            const machine = readMachineAdministrationTargetRouteParams({ machineId: ownerMetadata?.machineId,
                serverIdentityId: resolvePortableServerIdentityForRoutingId(session.serverId) ?? undefined });
            if (!machine) return undefined;
            const route = createAgentSettingsRoute({ agentId: entry.agentId, identity: entry.identity, machine });
            return { label, onPress: () => router.push(admitInternalRouteHref(route)) };
        }, [cloudAccount, currentSessionAgentCatalogEntry, embedded, homeCloudAccount, ownerMetadata?.machineId, ownsSession, router,
            session.runtimePlacement?.kind, session.serverId, sessionAccountScope, sessionStatus.turnRetry?.reason, t]);
        // The turn is the Session's running one, or the fact is left over from an answer that has ended.
        const earlierRights = useSessionSelector(sessionId, sessionRouteServerId, readRunningAnswerEarlierRights);
        const earlierRightsText = earlierRights ? t('agentInput.permissionMode.earlierRights', { agent: currentAgentLabel }) : null;
        const announcedEarlierRightsTurnRef = React.useRef<string | null>(null);
        const earlierRightsTurnId = earlierRights?.turnId ?? null;
        React.useEffect(() => {
            if (announcedEarlierRightsTurnRef.current === earlierRightsTurnId) return;
            announcedEarlierRightsTurnRef.current = earlierRightsTurnId;
            // Only where the person sees the line: a Session kept open behind another one stays silent.
            if (earlierRightsText && shouldShowInput && readSurfacePresented()) announceAccessibilityMessage(earlierRightsText);
        }, [earlierRightsText, earlierRightsTurnId, readSurfacePresented, shouldShowInput]);
        const supportsStop = session.agentState?.capabilities?.explicitTurnCancellationSupported ?? !cloudSession;
        const connectionStatus = React.useMemo(() => resolveSessionViewConnectionStatus({
            // The composer's status line is the one place a signed-out Account is said in the composer.
            accountSignedOut: authSurfaceState ? {
                text: t('session.accountSignedOut.status'),
                detail: t('session.accountSignedOut.detail'),
                color: theme.colors.state.attention.textForeground,
            } : null,
            homeUnavailable: homeNoticeText === null ? null
                : { text: homeNoticeText, detail: homeNoticeDetail, color: theme.colors.state.attention.textForeground },
            connectedServicesRestartState,
            restartingText: t('connectedServices.authSwitch.status.restarting'),
            switchFailedText: t('connectedServices.authSwitch.switchFailed'),
            inactiveStatusText,
            endedReasonText,
            inactiveResumeAvailable: !inactiveUi.resumeBlockedWhileStarting && !isSessionActive && isResumable && isMachineReachable
                && offersResume && !sessionMachineAccessRemoved,
            inactiveStop: messageStartsSession && inactiveUi.inactiveStatusTextKey === 'session.inactiveResumable' ? {
                session,
                wakeOnMessageText: t('sessionInfo.inactiveNextMessageCanRestart'),
                canStop: mayKeepSessionStopped,
            } : undefined,
            // The inactive cause's explanation rides the line while the composer shows it.
            inactiveDetail: shouldShowInput ? bottomNotice?.body ?? null : null,
            sessionStatusResuming,
            sessionStatusState: sessionStatus.state,
            sessionStatusText: sessionStatus.statusText,
            turnStartedAtMs: readSessionTurnStartedAtMs(session),
            earlierRights: earlierRightsText === null ? null : { text: earlierRightsText, canStop: !isReadOnly && supportsStop },
            nextRetryAtMs: sessionStatus.nextRetryAtMs,
            cloudSignInAction,
            waitingForRunSetupAnswer: sessionStatus.waitingForRunSetupAnswer,
            lastTurnFailureText: readerTurnFailureText ? null : lastTurnFailureText,
            sessionStatusColor: sessionStatus.statusColor,
            sessionStatusDotColor: sessionStatus.statusDotColor,
            sessionStatusPulsing: sessionStatus.isPulsing === true,
            guard: { state: guardComposerState, idleStopShownInTranscript,
                attentionColor: theme.colors.state.attention.textForeground, quietColor: theme.colors.text.tertiary },
            sessionUnservable: isAskHappierStatusOfferState(sessionStatus.state),
            machinePairingText: machinePairingRequired ? t('machineDetailPage.pairAgain.signedOut') : null,
            machineOfflineText: machineReachability === 'unreachable'
                ? machinePower ? `${pendingQueueMachineName} · ${machinePower.word}` : t('session.pendingActivation.queued_offline.title', { machine: pendingQueueMachineName })
                // A created computer that was started is on before anything there answers.
                : providerBindingStatus.awaitingReturn && sessionMachineRecord?.managedMachineRef
                    ? t('managedWake.starting', { machine: pendingQueueMachineName }) : null,
            stoppedByPersonText: !isSessionActive && autoResumeAdmission === 'held_by_person' ? t('sessionWork.states.stopped') : null,
            providerBinding: providerBindingLine,
            peerWake,
            pendingQueue: {
                line: pendingQueueLine,
                countText: mainPendingCount > 0
                    ? t(queuedAreNextTurnUpdates ? 'session.pendingMessages.updatesWaiting' : 'session.pendingMessages.indicator', { count: mainPendingCount }) : null,
            },
            usageLimitRecoveryCardShown: visibleUsageLimitRecoveryPresentation !== null,
            // One decision for the approval card and this line (an unknown reachability never claims "offline").
            permissionRequest: resolvePermissionRequestWait({
                statusSaysPermission: sessionStatus.state === 'permission_required' && homeRequestCount !== 0,
                waitsForOwner: sessionStatus.awareness.waitsForOwner,
                presentedRequestCount: unansweredPermissionRequests.length,
                requestsAnswered,
                openRequestCount: permissionRequestsHeldByAwayMachine,
                machineReachable: machineReachability === 'unknown' || isMachineReachable,
            }),
            permissionUnreachableLine: {
                // The request's own card says what happens to an answer; the line offers the start of a computer that sleeps.
                ...(machinePower ? {
                    text: [`${t('status.permissionRequired')} · ${machinePowerText}`, machineStartReason].filter(Boolean).join('. '), wrapText: true,
                    ...(machineStartLabel ? { machineAction: 'start' as const } : {}),
                } : { text: t('session.permissionUnreachable.status') }),
            },
            approvalAskWaiting,
            composerNotice,
            launchOutcomeShown,
        }), [
            authSurfaceState,
            homeNoticeText,
            homeNoticeDetail,
            composerNotice,
            visibleUsageLimitRecoveryPresentation,
            unansweredPermissionRequests.length,
            requestsAnswered,
            permissionRequestsHeldByAwayMachine,
            machinePowerText,
            machineStartLabel,
            machineStartReason,
            approvalAskWaiting,
            providerBindingLine,
            peerWake,
            pendingQueueLine,
            pendingQueueMachineName,
            machinePairingRequired,
            machinePower,
            providerBindingStatus.awaitingReturn,
            sessionMachineRecord?.managedMachineRef,
            mainPendingCount,
            queuedAreNextTurnUpdates,
            guardComposerState,
            idleStopShownInTranscript,
            messageStartsSession,
            theme.colors.state.attention.textForeground,
            theme.colors.text.tertiary,
            connectedServicesRestartState,
            inactiveStatusText,
            endedReasonText,
            inactiveUi.inactiveStatusTextKey,
            session,
            earlierRightsText,
            isReadOnly,
            supportsStop,
            sessionAccountLifetime,
            sessionRouteServerId,
            embedded,
            inactiveUi.resumeBlockedWhileStarting,
            launchOutcomeShown,
            isSessionActive,
            isResumable,
            isMachineReachable,
            machineReachability,
            autoResumeAdmission,
            hasWriteAccess,
            offersResume,
            sessionMachineAccessRemoved,
            shouldShowInput,
            bottomNotice?.body,
            sessionStatus.isPulsing,
            sessionStatus.statusColor,
            sessionStatus.statusDotColor,
            sessionStatusResuming,
            sessionStatus.state,
            sessionStatus.statusText,
            sessionStatus.nextRetryAtMs,
            cloudSignInAction,
            sessionStatus.waitingForRunSetupAnswer,
            lastTurnFailureText,
            readerTurnFailureText,
        ]);
        // A Session in trouble offers one contextual Ask Happier beside its status (D33); the
        // visible screen travels as safe context, and nothing starts before Send.
        const openAskHappier = useAskHappierOpener();
        // It is the status line's own recovery, so it ends that sentence (lab `b-ask E`).
        const askHappierStatusAction = React.useMemo(() => (
            // A closed Session only its owner may start is not in trouble: there is nothing to ask about.
            !embedded && (isSessionActive || canOpenSession) && isAskHappierStatusOfferState(sessionStatus.state)
                ? { label: t('bots.guide.offer'), onPress: () => { openAskHappier(); } }
                : null
        ), [canOpenSession, embedded, isSessionActive, openAskHappier, sessionStatus.state]);
        const askHappierConnectionStatus = React.useMemo(() => (
            connectionStatus && askHappierStatusAction ? { ...connectionStatus, action: askHappierStatusAction } : null
        ), [askHappierStatusAction, connectionStatus]);
        // Applies through the transition owner for the binding banner's explicit Restart.
        // True only once the requested selection is ready; failures are presented.
        // `reopenOnly`: the running Session refuses every model until it opens again, so it isn't asked for one.
        const restartSessionRunnerOnRequestedRoute = React.useCallback(async (opts?: Readonly<{ reopenOnly?: boolean }>): Promise<boolean> => {
            // This operation keeps the presentation it started under: a later show must not revive it.
            const callerSignal = sessionViewCaller.signal;
            if (callerSignal.aborted) return false;
            setModelTransitionFailure(null);
            try {
                // Ask the same transition owner to apply at Send. Live model changes
                // settle here; a restart refusal or a still-armed result needs runner restart.
                const requested = effectiveModelTransitionActionRequired?.requestedSelection;
                if (!opts?.reopenOnly && !exactConnectedAccountRestart && !modelPublicationRequiresRestart && requested && !isTeamCredentialProviderModelPickerValue(requested)) {
                    const result = await actionExecutor.execute('session.model.set', buildExistingSessionModelActionInput({
                        sessionId,
                        ...('source' in requested ? { modelSelection: requested }
                            : { modelId: requested.modelId, providerConnectionId: requested.providerConnectionId }),
                        applyTiming: 'immediate',
                    }), { surface: 'ui', defaultSessionId: sessionId, serverId: sessionRouteServerId, signal: callerSignal });
                    if (callerSignal.aborted) return false;
                    if (result.ok) {
                        // An arm is pending application, so empty Continue still needs the restart.
                        if (!(typeof result.result === 'object' && result.result !== null
                            && 'status' in result.result && result.result.status === 'armed')) {
                            setModelTransitionActionRequired(null);
                            return true;
                        }
                    } else {
                        const transition = SessionModelTransitionResultV1Schema.safeParse({ ok: false,
                            ...(result.details && typeof result.details === 'object' ? result.details : {}) });
                        if (!transition.success || transition.data.status !== 'restart_required') {
                            if (presentUnavailableModelTransition(result)) return false;
                            alertComposerActionResultFailure(result);
                            return false;
                        }
                    }
                }
                const restartMachineId = typeof staleSessionRunnerMachineId === 'string'
                    ? staleSessionRunnerMachineId.trim()
                    : '';
                if (!restartMachineId) {
                    if (opts?.reopenOnly || effectiveModelTransitionActionRequired) {
                        alertComposerRuntimeStatusUnavailable();
                    } else {
                        openSessionModelPicker();
                    }
                    return false;
                }
                const restartingChoice = exactRestartChoice;
                if (exactRestart && (!restartingChoice || modelChoiceRef.current !== restartingChoice)) return false;
                const actionResult = await actionExecutor.execute('session.runtime.refresh', {
                    sessionId, machineId: restartMachineId, mode: 'force_current_cli',
                    ...(exactConnectedAccountRestart ? { connectedAccountModel: exactConnectedAccountRestart } : {}),
                }, { surface: 'ui', defaultSessionId: sessionId, serverId: sessionRouteServerId,
                    signal: callerSignal });
                if (callerSignal.aborted) return false;
                if (!actionResult.ok) {
                    if (actionResult.errorCode !== 'cancelled') alertComposerActionResultFailure(actionResult);
                    return false;
                }
                const result = RestartSessionRunnerResultV1Schema.parse(actionResult.result);
                if (result.status === 'restarted') {
                    if (!exactRestart) {
                        setModelTransitionActionRequired(null);
                        return true;
                    }
                    if (modelChoiceRef.current !== restartingChoice) return false;
                    replaceModelChoice(null);
                    setModelTransitionActionRequired(null);
                    return true;
                }
                if (!presentMachineAgentRefusal(result.diagnostics?.errorCode, restartMachineId)) alertComposerRunnerRestartFailure(result);
                return false;
            } catch (error) {
                if (callerSignal.aborted) return false;
                throw error;
            }
        }, [
            actionExecutor,
            effectiveModelTransitionActionRequired,
            exactConnectedAccountRestart,
            exactRestart,
            exactRestartChoice,
            modelPublicationRequiresRestart,
            openSessionModelPicker,
            presentMachineAgentRefusal,
            presentUnavailableModelTransition,
            replaceModelChoice,
            sessionRouteServerId,
            sessionViewCaller,
            sessionId,
            staleSessionRunnerMachineId,
        ]);
        /** Sends held messages as their row's own action would, once the Session can take them. */
        const deliverBlockedMessages = React.useCallback(async (messages: readonly PendingMessage[],
            deliveryIntent: Parameters<typeof sendPendingMessageWithIntent>[0]['deliveryIntent']) => {
            if (!sessionAccountLifetime?.isCurrent()) return;
            for (const message of messages) {
                await sendPendingMessageWithIntent({ sessionId, serverId: sessionRouteServerId ?? undefined,
                    session: storage.getState().sessions[sessionId] ?? session, message,
                    executor: actionExecutor, expectedAccountId: sessionAccountLifetime.scope.accountId,
                    deliveryIntent, isCurrent: () => sessionAccountLifetime.isCurrent() });
            }
        }, [actionExecutor, session, sessionAccountLifetime, sessionId, sessionRouteServerId]);
        /** The message waits for its Session to open again: restart a running one, or start a closed one with it. */
        const reopenForBlockedMessage = React.useCallback(async (action: 'restart' | 'deliver_and_resume') => {
            const blocked = pendingMessages.filter(isPendingMessageBlockedUntilRestart);
            if (action === 'restart') {
                if (await restartSessionRunnerOnRequestedRoute({ reopenOnly: true })) await deliverBlockedMessages(blocked, 'steer_now');
                return;
            }
            await deliverBlockedMessages(blocked.slice(0, 1), canDeliverHeldInputByResume(session) ? 'deliver_and_resume' : 'interrupt_and_send');
        }, [deliverBlockedMessages, pendingMessages, restartSessionRunnerOnRequestedRoute, session]);
        const handleProviderBindingAction = React.useCallback(async () => {
            if (!providerBindingBanner) return;
            if (providerBindingBanner.action === 'retry') {
                await providerBindingStatus.refresh();
                return;
            }
            if (providerBindingBanner.action === 'choose-model') {
                openSessionModelPicker();
                return;
            }
            if (providerBindingBanner.action === 'review-connection') {
                await openSessionProviderConnection();
                return;
            }
            if (!hasWriteAccess) {
                Modal.alert(t('common.error'), t('session.sharing.noEditPermission'));
                return;
            }
            if (!await restartSessionRunnerOnRequestedRoute()) return;
            // The restart answers this refusal, so the message it held goes out as its row's Send now would send it.
            await deliverBlockedMessages(pendingMessages.filter(message => message.pendingDeliveryStatus === 'blocked'
                && message.pendingDeliveryRuntimeIssue?.code === 'provider_binding_changed'), 'steer_now');
        }, [
            deliverBlockedMessages,
            hasWriteAccess,
            openSessionModelPicker,
            openSessionProviderConnection,
            pendingMessages,
            providerBindingBanner,
            providerBindingStatus.refresh,
            restartSessionRunnerOnRequestedRoute,
        ]);
        const dismissExactRestart = React.useCallback(() => {
            replaceModelChoice(null);
            setModelTransitionActionRequired(null);
        }, [replaceModelChoice]);
        // One object per set of facts: the composer chrome is memoized, so a fresh line with a fresh
        // action closure on every host render would re-render all of it.
        const resolvedConnectionStatus = React.useMemo(() => (
            connectionStatus
                ? connectionStatus.accountAction === 'sign_in'
                    ? { ...connectionStatus, action: { label: t('session.accountSignedOut.action'), onPress: () => router.push('/restore') } }
                : connectionStatus.homeAction === 'recover' && homeNoticeActionLabel !== null
                    ? { ...connectionStatus, action: { label: homeNoticeActionLabel, onPress: () => { void recoverHome(); } },
                        secondaryAction: homeNoticeRetryLabel ? { label: homeNoticeRetryLabel, onPress: () => { void retryHome(); } } : undefined }
                : connectionStatus.turnAction === 'stop'
                    ? { ...connectionStatus, action: { label: t('agentInput.permissionMode.earlierRightsStop'),
                        onPress: () => { void handleAgentInputAbort(); } } }
                : connectionStatus.machineAction === 'pair_again'
                    ? { ...connectionStatus, action: { label: t('machineDetailPage.pairAgain.action'), onPress: openMachinePairingHelp } }
                : connectionStatus.machineAction === 'open'
                    ? { ...connectionStatus, action: { label: t('runs.openMachine'), onPress: openSessionMachine } }
                : connectionStatus.machineAction === 'start' && machineStartLabel !== null
                    ? { ...connectionStatus, action: { label: machineStartLabel, onPress: () => { startSleepingMachine(); } } }
                : connectionStatus.guardAction === 'keep_running' && guardMachineId
                    ? { ...connectionStatus, action: { label: t('machineGuard.session.keepRunning'), onPress: keepGuardedSessionRunning } }
                    : connectionStatus.providerBindingAction && providerBindingBanner
                        ? { ...connectionStatus, action: { label: providerBindingBanner.actionLabel, onPress: handleProviderBindingAction },
                            ...(exactRestart && providerBindingBanner.action === 'restart' ? {
                                secondaryAction: { label: t('common.cancel'), onPress: dismissExactRestart },
                            } : {}) }
                        : connectionStatus.pendingQueueAction
                            ? { ...connectionStatus, action: {
                                label: connectionStatus.pendingQueueAction === 'review_start' ? t('approvals.review')
                                    : connectionStatus.pendingQueueAction === 'sign_in_again' ? t('connectionStatus.summary.signInAgain')
                                    : connectionStatus.pendingQueueAction === 'new_session' ? t('sessionInfo.newSessionSameSetup')
                                    : connectionStatus.pendingQueueAction === 'continue_with_history' ? t('session.startFailure.continueWithHistory')
                                    : connectionStatus.pendingQueueAction === 'agent_setup' ? t('machineAgents.setUp')
                                    : connectionStatus.pendingQueueAction === 'review_connection' ? t('settingsProviders.errors.actions.reviewConnection')
                                    : connectionStatus.pendingQueueAction === 'choose_model' ? t('session.providerBinding.chooseModelAction')
                                    : connectionStatus.pendingQueueAction === 'restart' ? t('session.providerBinding.restartAction')
                                    : connectionStatus.pendingQueueAction === 'deliver_and_resume' ? t('session.pendingMessages.actions.deliverAndResume')
                                    : connectionStatus.pendingQueueAction === 'choose_account'
                                        ? connectedServicesAuthRecoveryChip ? t('session.pendingActivation.actions.chooseAccount') : t('connectedServices.title')
                                        : t(`session.pendingActivation.actions.${connectionStatus.pendingQueueAction === 'keep_queued' ? 'keepQueued' : connectionStatus.pendingQueueAction}`),
                                onPress: () => fireAndForget(connectionStatus.pendingQueueAction === 'restart' || connectionStatus.pendingQueueAction === 'deliver_and_resume'
                                    ? reopenForBlockedMessage(connectionStatus.pendingQueueAction) : handlePendingQueueAction(connectionStatus.pendingQueueAction!), { tag: 'SessionView.pendingQueueAction' }),
                            } }
                            : connectionStatus.inactiveAction === 'stop'
                                ? { ...connectionStatus, wrapText: true, action: {
                                    label: t('sessionInfo.keepSessionStopped'),
                                    onPress: () => fireAndForget(keepSessionStopped(), { tag: 'SessionView.keepStopped' }),
                                } }
                            : connectionStatus.inactiveAction === 'resume'
                                ? { ...connectionStatus, action: {
                                    label: t('session.pendingActivation.actions.resume'),
                                    onPress: () => fireAndForget(handleResumeSession(), { tag: 'SessionView.resume' }),
                                } }
                                : askHappierConnectionStatus ?? connectionStatus
                : undefined
        ), [askHappierConnectionStatus, connectedServicesAuthRecoveryChip, connectionStatus, dismissExactRestart, exactRestart, guardMachineId, homeNoticeActionLabel, recoverHome, homeNoticeRetryLabel, retryHome, machineStartLabel, startSleepingMachine, openSessionMachine, handlePendingQueueAction, reopenForBlockedMessage, handleProviderBindingAction, handleResumeSession, keepGuardedSessionRunning, keepSessionStopped, providerBindingBanner, router]);
        // The refused message says this line and its step itself, so the composer doesn't say it a second time.
        const deliveryFailureLine = React.useMemo<SessionDeliveryFailureLine | null>(() => resolvedConnectionStatus?.pendingRowId ? {
            rowId: resolvedConnectionStatus.pendingRowId, text: resolvedConnectionStatus.text,
            detail: resolvedConnectionStatus.detail, action: resolvedConnectionStatus.action,
        } : null, [resolvedConnectionStatus]);
        const agentInputConnectionStatus = deliveryFailureLine ? undefined : resolvedConnectionStatus;
        // D15: a route or model picked while the session runs is armed for the next message, exactly
        // like an Agent switch — the send control names it and the send applies it before dispatch.
        // The arm IS the session's pending model selection; its explicit cancel is the un-arm Action below.
        const routeChangeArmed = Boolean(effectiveModelTransitionActionRequired) && session.active === true && !modelPublicationRequiresRestart && !exactConnectedAccountRestart;
        // A model picked from the source the session already runs through changes only the model:
        // the send control names that model, never the unchanged source as if it were switching.
        const armedRequestedSelection = effectiveModelTransitionActionRequired?.requestedSelection ?? null;
        const armedModelOnly = routeChangeArmed
            && sessionConnectedServicesAuthSwitch.routePresentation != null
            && isArmedModelOnlySessionChange(sessionConnectedServicesAuthSwitch.routePresentation);
        const armedModelLabel = React.useMemo(() => {
            if (!routeChangeArmed || !armedRequestedSelection) return null;
            const modelId = armedRequestedSelection.modelId;
            if (isTeamCredentialProviderModelPickerValue(armedRequestedSelection) || 'source' in armedRequestedSelection) return modelId;
            if (armedRequestedSelection.providerConnectionId !== null) {
                return providerModelProjection.shownData?.groups
                    .find(group => group.connectionId === armedRequestedSelection.providerConnectionId)
                    ?.rows.find(row => row.ref.modelId === modelId)?.descriptor.name || modelId;
            }
            return (agentId ? resolveSessionModelLabel(agentId, composerOptionsInput, modelId) : null) ?? modelId;
        }, [agentId, routeChangeArmed, armedRequestedSelection, composerOptionsInput, providerModelProjection.shownData?.groups]);
        const armedRouteSourceLabel = routeChangeArmed && !armedModelOnly
            ? sessionConnectedServicesAuthSwitch.armedRouteSourceLabel
            : null;
        const armedRouteContinuation = React.useMemo(
            () => armedRouteSourceLabel ? { sourceLabel: armedRouteSourceLabel }
                : armedModelLabel ? { modelLabel: armedModelLabel } : null,
            [armedModelLabel, armedRouteSourceLabel],
        );
        const resolveComposerDestination = (
            route: SessionComposerSendRoute,
            hasMessage: boolean,
            committedSubmission?: Parameters<typeof resolveSessionComposerSendDestination>[0]['committedSubmission'],
        ): SessionComposerSendDestination => resolveSessionComposerSendDestination({
            route,
            armedContinuation: inSessionAgentPicker.armedContinuation,
            armedRoute: armedRouteContinuation ? { turnActive: isRuntimeFreshActiveTurn, modelOnly: armedModelOnly } : null,
            hasMessage,
            armedContinuationLocalId: inSessionAgentPicker.armedContinuationLocalId,
            committedSubmission,
            machineId: typeof machineId === 'string' ? machineId : null,
            pendingTransitionOutcome,
        });
        // D15's explicit cancel: the Session's own un-arm Action restores the applied route and model;
        // nothing is sent and the draft stays. A refusal is said, never swallowed.
        const { unarm: unarmSessionModel } = useSessionModelUnarm({ sessionId, serverId: sessionRouteServerId });
        const [unarmRoutePending, setUnarmRoutePending] = React.useState(false);
        const unarmRoute = React.useCallback(() => {
            setModelTransitionFailure(null);
            if (visibleLocalModelTransitionActionRequired?.unanswered) {
                // Nobody has taken this choice yet, so it is gone at the press.
                replaceModelChoice(null);
                setModelTransitionActionRequired(null);
            }
            setUnarmRoutePending(true);
            void unarmSessionModel().then((result) => {
                if (!result.ok) {
                    if (presentUnavailableModelTransition(result)) return;
                    alertComposerActionResultFailure(result);
                }
            }).finally(() => setUnarmRoutePending(false));
        }, [presentUnavailableModelTransition, replaceModelChoice, unarmSessionModel, visibleLocalModelTransitionActionRequired?.unanswered]);
        // A computer or Home that is known to be away gives no answer to wait for.
        const modelChoiceUnreachable = homeNotice !== null || machineReachability === 'unreachable';
        const refuseHeldModelChoice = useEventCallback(() => {
            replaceModelChoice(null);
            setModelTransitionActionRequired(null);
            presentUnavailableModelTransition({ errorCode: 'owner_unavailable' });
        });
        React.useEffect(() => {
            if (modelChoiceHoldsSend && modelChoiceUnreachable) refuseHeldModelChoice();
        }, [modelChoiceHoldsSend, modelChoiceUnreachable, refuseHeldModelChoice]);
        // The picker is built before this hook resolves the Agent's own account, so its heading reads it here.
        const sessionNativeSourceLabel = sessionConnectedServicesAuthSwitch.nativeSourceLabel;
        const existingSessionModelPickerWithNativeSource = React.useMemo(() => existingSessionModelPicker !== undefined ? (
            <SessionModelNativeSourceLabelContext.Provider value={sessionNativeSourceLabel}>
                {existingSessionModelPicker}
            </SessionModelNativeSourceLabelContext.Provider>
        ) : undefined, [existingSessionModelPicker, sessionNativeSourceLabel]);
        const sessionCapabilitiesApplyBadge = sessionCapabilities.applyBadge;
        const managedWakeProjection = pendingActivationPresentation?.managedWakeProjection;
        const managedWakeRow = pendingActivationPresentation?.row ?? null;
        const canWithdrawManagedWakeRow = managedWakeProjection?.canWithdraw === true && managedWakeRow !== null
            && managedWakeRow.pendingDecryption?.kind !== 'loading'
            && resolvePendingMessageEditMode(managedWakeRow, sessionAccountScope, session, 'withdraw') === 'withdraw';
        const managedWakeStatusBadge = React.useMemo<AgentInputStatusBadge | null>(() => {
            // While its Start waits for the person, the line says so with Review; the wake stage would only repeat it.
            if (sessionManagedCreation || !pendingActivationPresentation?.managedWakeProjection || sessionStartApprovalId) return null;
            return {
                key: 'session-managedWake',
                testID: `session.managedWake.${pendingActivationPresentation.managedWakeProjection.kind}.badge`,
                label: describeManagedWakeLabel(pendingActivationPresentation.managedWakeProjection, managedWakeNames),
                labelNumberOfLines: 0,
                accessibilityLabel: describeManagedWakeLabel(pendingActivationPresentation.managedWakeProjection, managedWakeNames),
                tone: ['agentStartFailed', 'resourceAbsent', 'storageLost', 'unavailable', 'deliveryUnknown'].includes(pendingActivationPresentation.managedWakeProjection.kind)
                    ? 'warning' : 'neutral',
                icon: (tint: string) => <Icon name="desktop" size={14} color={tint} />,
                renderPopover: ({ open, anchorRef, onRequestClose }) => <ManagedWakePopover open={open} anchorRef={anchorRef}
                    onRequestClose={onRequestClose} projection={pendingActivationPresentation.managedWakeProjection!}
                    recordedStart={{ target: managedWakeAuthorization?.managedWakeTargetV1, machine: managedPendingMachine }}
                    {...managedWakeNames} busy={pendingActivationActionBusy || pendingRecoveryApproval.approvalPending}
                    controllerPresence={managedWakeController ? describeMachinePresenceLine(managedWakeController, undefined, undefined, sessionAccountScope).label : t('status.unknown')}
                    onOpenMachine={() => { const target = managedWakeAuthorization?.managedWakeTargetV1;
                        if (target && sessionAccountScope) router.push(admitInternalRouteHref(machineCollectionHref({ serverId: sessionAccountScope.serverId,
                            machineId: target.enrolledMachineId }))); }}
                    onOpenController={() => { const controller = managedPendingMachine?.controller ?? managedWakeAuthorization?.managedWakeTargetV1?.controller;
                        if (controller && sessionAccountScope) router.push(admitInternalRouteHref(machineCollectionHref({ serverId: sessionAccountScope.serverId,
                            machineId: controller.machineId }))); }}
                    onCheckNow={() => fireAndForget(handleManagedWakeRecovery('inspect'), { tag: 'SessionView.managedWake.inspect' })}
                    {...(pendingActivationPresentation.primaryAction === 'retry' && pendingActivationPresentation.row
                        ? { onRetry: () => fireAndForget(handleManagedWakeRecovery('retry'), { tag: 'SessionView.managedWake.retry' }) } : {})}
                    {...(pendingActivationPresentation.primaryAction === 'resume' && pendingActivationPresentation.row
                        ? { onResume: () => fireAndForget(handleManagedWakeRecovery('resume'), { tag: 'SessionView.managedWake.resume' }) } : {})}
                    {...(canWithdrawManagedWakeRow
                        ? { onWithdraw: () => fireAndForget(handleManagedWakeRecovery('withdraw'), { tag: 'SessionView.managedWake.withdraw' }) } : {})}
                />,
            };
        }, [sessionManagedCreation, pendingActivationPresentation, managedWakeNames, pendingActivationActionBusy, pendingRecoveryApproval.approvalPending,
            managedWakeController, sessionAccountScope, managedWakeAuthorization, managedPendingMachine,
            router, handleManagedWakeRecovery, canWithdrawManagedWakeRow, sessionStartApprovalId, t]);
        // One-stage work for the queued message (waking an asleep machine) also stands above that message in the
        // transcript (machine-pick-1204 t-wake), from the same projection and recovery as the badge above.
        // The banner and transcript consume the same failed-start recovery. Resume owns retrying the start. It would
        // leave a refused message waiting: once an account was chosen, that message's own Send now is the next step.
        const startFailureRetry = React.useMemo(() => inactiveUi.shouldShowInput
            && (inactiveUi.noticeKind === 'none' || (inactiveUi.noticeKind === 'machine-offline' && !inactiveUi.resumeBlockedWhileStarting))
            && !sessionMachineAccessRemoved && offersResume && !offersPendingDeliverAndResume(pendingMessages, session)
            && !(startFailureChosenAccount && pendingMessages.some(message => canUseDirectPendingDeliveryActions(message, undefined, session)))
            ? { busy: sessionStatus.state === 'resuming',
                run: () => fireAndForget(handleResumeSession({ retryFailedStart: true }), { tag: 'SessionView.startFailure.retry' }) }
            : null, [inactiveUi.shouldShowInput, inactiveUi.noticeKind, inactiveUi.resumeBlockedWhileStarting, sessionMachineAccessRemoved, offersResume,
                pendingMessages, session, startFailureChosenAccount, sessionStatus.state, handleResumeSession]);
        const managedCreationStatusBadge = React.useMemo<AgentInputStatusBadge | null>(() => {
            if (!sessionManagedCreation || sessionManagedCreation.operation.snapshot.state === 'succeeded') return null;
            const presentation = sessionManagedCreation.presentation;
            return { key: 'session-managedCreation', testID: 'session.managedCreation.badge',
                label: presentation.line, accessibilityLabel: presentation.line, labelNumberOfLines: 0,
                tone: presentation.failure ? 'warning' : 'neutral',
                icon: tint => <MachineRowMark machineId={machineId ?? ''}
                    serverId={sessionManagedCreation.operation.serverId} platform={sessionMachineRecord?.metadata?.platform}
                    managedMachine={creationManagedMachine} size={14} color={tint} /> };
        }, [sessionManagedCreation, machineId, sessionMachineRecord?.metadata?.platform, creationManagedMachine]);
        const managedRun = React.useMemo<SessionManagedRunPresentation | null>(() => {
            if (sessionManagedCreation) {
                const { operation, presentation, ready } = sessionManagedCreation;
                const firstTurnLocalId = operation.snapshot.domainRef?.kind === 'spawnAttempt'
                    ? operation.snapshot.domainRef.firstTurnLocalId : undefined;
                const row = pendingMessages.find(message => firstTurnLocalId
                    ? message.localId === firstTurnLocalId : isLaunchOwnedPendingMessage(message));
                if (!row) return null;
                if (ready) return { kind: 'ready', rowId: row.id,
                    text: t('managedMachines.creation.readyIn', { name: ready.machineName,
                        time: formatActiveStepElapsed(ready.durationMs) }) };
                const live = operation.snapshot.state === 'accepted' || operation.snapshot.state === 'running';
                return { kind: 'run', rowId: row.id, ...presentation,
                    mark: <MachineRowMark machineId={machineId ?? ''} serverId={operation.serverId}
                        platform={sessionMachineRecord?.metadata?.platform} managedMachine={creationManagedMachine} size={16} />,
                    busy: managedCreationStop.pending || managedCreationStop.stopRequested,
                    ...(presentation.failure && startFailureRetry ? { onRetry: startFailureRetry.run,
                        busy: startFailureRetry.busy,
                        onChooseAnother: () => fireAndForget(openNewSessionSourceContextNavigation({
                            sourceSessionId: sessionId, forkPoint: { type: 'latest' },
                            serverId: sessionRouteServerId ?? null, accountLifetime: sessionAccountLifetime,
                            restoredDraftText: row.text, openMachinePicker: true,
                            navigateToNewSession: route => router.push(route),
                        }), { tag: 'SessionView.startFailure.chooseMachine' }) } : {}),
                    ...(live && operation.snapshot.cancellation === 'supported'
                        ? { onCancel: managedCreationStop.requestStop } : {}) };
            }
            if (!managedWakeProjection || !managedWakeRow || sessionStartApprovalId) return null;
            if (!['waiting', 'starting', 'connecting', 'resuming'].includes(managedWakeProjection.kind)) return null;
            return {
                kind: 'line',
                rowId: managedWakeRow.id,
                // The line carries its own time, so a start reads "Starting gpu-box · 0:04", without the badge's ellipsis.
                label: managedWakeProjection.kind === 'starting'
                    ? t('managedMachines.creation.starting', { name: managedWakeNames.machineName })
                    : describeManagedWakeLabel(managedWakeProjection, managedWakeNames),
                startedAtMs: managedWakeAuthorization?.requestedAt ?? null,
                busy: pendingActivationActionBusy || pendingRecoveryApproval.approvalPending,
                ...(canWithdrawManagedWakeRow
                    ? { onCancel: () => fireAndForget(handleManagedWakeRecovery('withdraw'), { tag: 'SessionView.managedWake.withdraw' }) } : {}),
            };
        }, [sessionManagedCreation, pendingMessages, managedCreationStop.pending, managedCreationStop.stopRequested,
            managedCreationStop.requestStop, startFailureRetry,
            router, sessionId, sessionRouteServerId, sessionAccountLifetime,
            machineId, sessionMachineRecord?.metadata?.platform, creationManagedMachine,
            managedWakeProjection, managedWakeRow, sessionStartApprovalId, managedWakeNames, managedWakeAuthorization?.requestedAt,
            pendingActivationActionBusy, pendingRecoveryApproval.approvalPending, handleManagedWakeRecovery, canWithdrawManagedWakeRow]);
        const hasConnectedServicesAuthChip = Boolean(sessionConnectedServicesAuthSwitch.connectedServicesAuthChip);
        const agentInputStatusBadges = React.useMemo<ReadonlyArray<AgentInputStatusBadge>>(() => {
            const agentTransitionOutcomeBadge = armedContinuationNotice
                ? buildCollapsedComposerBannerBadge({
                    collapsed: agentTransitionOutcomeBanner.collapsed,
                    // The collapsed badge stands in for the banner, so it carries the
                    // whole sentence to assistive tech.
                    statusLabel: armedContinuationNotice.message,
                    expandHint: t('session.composerBanners.showBannerAction'),
                    badge: {
                        key: 'session-agentTransition-outcome',
                        testID: 'session.agentTransitionOutcome.badge',
                        label: t('session.agentContinuation.transition.badgeLabel'),
                        tone: armedContinuationNotice.tone === 'warning' ? 'warning' : 'neutral',
                        icon: (tint) => (
                            <Icon
                                name={armedContinuationNotice.tone === 'warning' ? 'warning-circle' : 'info'}
                                size={14}
                                color={tint}
                            />
                        ),
                        onPress: agentTransitionOutcomeBanner.toggle,
                    },
                })
                : null;
            const externalTranscriptSnapshotBadge = externalTranscriptAuthority?.kind === 'server_snapshot'
                ? buildCollapsedComposerBannerBadge({
                    collapsed: externalTranscriptSnapshotBanner.collapsed,
                    statusLabel: t('externalSessions.sharingUpdateSharedCopy'),
                    expandHint: t('session.composerBanners.showBannerAction'),
                    badge: {
                        key: 'session-externalTranscript-snapshot',
                        testID: 'session.externalTranscript.snapshot.badge',
                        label: t('externalSessions.sharingUpdateSharedCopy'),
                        tone: 'neutral',
                        emphasis: 'quiet',
                        icon: (tint) => <Icon name="cloud-arrow-down" size={14} color={tint} />,
                        onPress: externalTranscriptSnapshotBanner.toggle,
                    },
                })
                : null;
            const attachmentUploadBadge = isUploadingAttachments ? buildAttachmentUploadWaitingBadge(attachmentDrafts, machineName) : null;
            const badges: AgentInputStatusBadge[] = [
            ...(attachmentUploadBadge ? [attachmentUploadBadge] : []),
            ...(sessionCapabilitiesApplyBadge ? [sessionCapabilitiesApplyBadge] : []),
            ...sessionConnectedServicesAuthSwitch.statusBadges,
            ...(draftSyncStatusBadge ? [draftSyncStatusBadge] : []),
            ...(draftConflictBanner.statusBadge ? [draftConflictBanner.statusBadge] : []),
            ...(promptLinkBanner.statusBadge ? [promptLinkBanner.statusBadge] : []),
            // The "Runs through" chip already names this Provider; the badge names it only where the Agent
            // has no route chip. A binding problem is the status line's cause, never said again here.
            ...(providerLaunchBinding && providerBindingPresentation
                && !hasConnectedServicesAuthChip
                ? [{
                    key: 'provider-binding',
                    label: providerBindingLaunchLabel ?? providerBindingPresentation.launchLabel,
                    accessibilityLabel: providerBindingLaunchLabel ?? providerBindingPresentation.launchLabel,
                    testID: 'session.providerBinding.badge',
                    tone: 'neutral' as const,
                    emphasis: 'quiet' as const,
                    icon: (tint: string) => <Icon name="cube" size={14} color={tint} />,
                    onPress: openSessionModelPicker,
                } satisfies AgentInputStatusBadge]
                : []),
            ...(managedWakeStatusBadge ? [managedWakeStatusBadge] : []),
            ...(managedCreationStatusBadge ? [managedCreationStatusBadge] : []),
            ...(agentTransitionOutcomeBadge ? [agentTransitionOutcomeBadge] : []),
            ...(externalTranscriptSnapshotBadge ? [externalTranscriptSnapshotBadge] : []),
            ...(sideQuestionBadge ? [sideQuestionBadge] : []),
            ...(pendingMessageEdit
                ? [{
                    key: 'pending-message-edit',
                    label: t('session.pendingMessages.actions.edit'),
                    accessibilityLabel: t('common.cancel'),
                    testID: 'session.pendingMessageEdit.badge',
                    tone: 'active',
                    emphasis: 'prominent',
                    icon: (tint: string) => <Icon name="pencil" size={14} color={tint} />,
                    onPress: cancelPendingMessageEdit,
                } satisfies AgentInputStatusBadge]
                : []),
            ];
            return badges.length > 0 ? [...sessionStatusBadges, ...badges] : sessionStatusBadges;
        }, [
            agentTransitionOutcomeBanner.collapsed,
            agentTransitionOutcomeBanner.toggle,
            attachmentDrafts,
            isUploadingAttachments,
            machineName,
            armedContinuationNotice,
            cancelPendingMessageEdit,
            draftConflictBanner.statusBadge,
            promptLinkBanner.statusBadge,
            draftSyncStatusBadge,
            externalTranscriptAuthority?.kind,
            externalTranscriptSnapshotBanner.collapsed,
            externalTranscriptSnapshotBanner.toggle,
            pendingMessageEdit,
            managedWakeStatusBadge,
            managedCreationStatusBadge,
            openSessionModelPicker,
            providerBindingPresentation,
            providerBindingLaunchLabel,
            providerLaunchBinding,
            hasConnectedServicesAuthChip,
            sessionConnectedServicesAuthSwitch.statusBadges,
            sessionStatusBadges,
            sessionCapabilitiesApplyBadge,
            sideQuestionBadge,
            t,
        ]);
        // AgentInput goal chip (D4): the first-goal entry point on a fresh active goal-capable session
        // (present BEFORE any goal item exists — QA-CHIP-1) and an additional entry point alongside the
        // above-input work-state badge. Capability-gated via `canEditSessionGoals` (which already
        // requires write access — G5/D4 — so read-only sessions get no mutation chip). Stable array
        // reference so the chip-combine cache stays referentially stable.
        const sessionGoalActionChips = React.useMemo<ReadonlyArray<AgentInputExtraActionChip> | undefined>(() => {
            if (!canEditSessionGoals) return undefined;
            // A Goal that waits for its Agent, is paused or was refused is still the Goal of this Session.
            const openGoalItem = sessionWorkStateSnapshot?.items.find(
                (item) => item.kind === 'goal' && item.status !== 'complete' && item.status !== 'cancelled',
            ) ?? null;
            return [createGoalActionChip({
                snapshot: sessionWorkStateSnapshot,
                editableGoal: canEditSessionGoals,
                goalActionCapabilityProfile: sessionGoalActionCapabilityProfile,
                currentObjective: openGoalItem?.title ?? null,
                onSetGoal: setSessionGoalForView,
                onClearGoal: clearSessionGoalForView,
                continuation: sessionGoalContinuation,
            })];
        }, [
            canEditSessionGoals,
            clearSessionGoalForView,
            sessionGoalContinuation,
            sessionGoalActionCapabilityProfile,
            sessionWorkStateSnapshot,
            setSessionGoalForView,
        ]);
        // Memoized so the chips prop keeps a stable identity across SessionView
        // re-renders (each combine call allocates a fresh array); an unstable
        // array would defeat AgentInput's memo on every turn-state commit (R1).
        const visibleRoutingActionChips = pendingComposerDocument ? undefined : routingControls.extraActionChips;
        const agentInputExtraActionChips = React.useMemo(
            // Plugin/embed mounts stay minimal; the trusted app peek retains the Session's controls.
            () => embedded && embedded.composerControls !== 'session' ? sessionExtraActionPresentation.actionChips : combineSessionViewExtraActionChips(
                combineSessionViewExtraActionChips(
                    combineSessionViewExtraActionChips(
                        combineSessionViewExtraActionChips(
                            combineSessionViewExtraActionChips(
                                combineSessionViewExtraActionChips(sessionExtraActionPresentation.actionChips, sessionWorkflowRunChips),
                                sessionGoalActionChips,
                            ),
                            composerPluginActionChips,
                        ),
                        !armedContinuationTarget && sessionCapabilitiesChip ? [sessionCapabilitiesChip] : undefined,
                    ),
                    sessionConnectedServicesAuthSwitch.connectedServicesAuthChip
                        ? [sessionConnectedServicesAuthSwitch.connectedServicesAuthChip]
                        : undefined,
                ),
                visibleRoutingActionChips,
            ),
            [
                sessionExtraActionPresentation.actionChips,
                sessionWorkflowRunChips,
                sessionGoalActionChips,
                composerPluginActionChips,
                armedContinuationTarget,
                sessionCapabilitiesChip,
                sessionConnectedServicesAuthSwitch.connectedServicesAuthChip,
                visibleRoutingActionChips,
                embedded,
            ],
        );
        // The chips another surface may ask this composer to open (the Goal control). A change wakes
        // the registry's readers ("+" › Keep going until done…) and delivers a waiting request.
        // Keyed by the chip keys, not the chip objects, which change with every work-state update.
        const composerActionChipKeySignature = (agentInputExtraActionChips ?? []).map((chip) => chip.key).join('\n');
        const composerActionChipKeys = React.useMemo(
            () => new Set(composerActionChipKeySignature ? composerActionChipKeySignature.split('\n') : []),
            [composerActionChipKeySignature],
        );
        composerActionChipKeysRef.current = composerActionChipKeys;
        const openSessionCapabilitiesFromRoute = useSessionCapabilitiesOpenRequest(
            useEventCallback(() => requestComposerActionChipOpen(SESSION_CAPABILITIES_CHIP_KEY)),
        );
        React.useEffect(() => {
            notifySessionComposerPresentationTargetChanged(sessionId);
            return followSignal(presence, (current) => {
                if (current.visible && current.focused && current.presented) {
                    flushPendingRegisteredSessionComposerActionChip(sessionComposerAddress);
                    openSessionCapabilitiesFromRoute();
                }
            });
        }, [canSelectModel, composerActionChipKeys, openSessionCapabilitiesFromRoute, presence, sessionComposerAddress, sessionId]);

    const { openFilesFromComposer: openFileViewer } = useSessionFilePaneNavigation({
        scopeId: pane.scopeId,
        sessionId,
        serverId: sessionRouteServerId,
    });

    const publishedRuntimeCapabilities = ownerMetadata?.agentRuntimeCapabilitiesV1;
    const sessionCompactionAvailability = React.useMemo(() => readAgentSessionCompactionAvailability({
        agentId: lifecycleAgentId,
        metadata: { agentRuntimeCapabilitiesV1: publishedRuntimeCapabilities },
        currentAgentCapabilities: currentLifecycleAgentCapabilities,
    }), [lifecycleAgentId, publishedRuntimeCapabilities, currentLifecycleAgentCapabilities]);
    const getAutocompleteSuggestions = useSessionComposerSuggestions({
        sessionId,
        sessionAddress: companionAddress,
        accountLifetime: sessionAccountLifetime,
        kinds: SESSION_COMPOSER_SUGGESTION_KINDS,
        expressionAttachments: canAttachExpression,
        composerReferenceHost,
        actionController: composerPluginActionController,
        skillSource: sessionComposerSkillSource,
        compactionAvailability: sessionCompactionAvailability,
    });

    // Stable identities for the memoized AgentInput (R1 churn fix). SessionView
    // re-renders on every turn-state commit; inline callback props would defeat
    // AgentInput's React.memo and re-execute the 3k-line composer body each time.
    // The send handler closes over a lot of per-render state, so a ref is pointed
    // at the freshest closure (refreshed in render, just below) and AgentInput is
    // handed a permanently stable wrapper that forwards to it.
    const composerSendMode = useSetting('sessionMessageSendMode');
    const composerBusySteerSendPolicy = useSetting('sessionBusySteerSendPolicy');
    // Steer / queue alternatives follow the live turn state (the shell Session does not move with it).
    const composerSendActions = resolveSessionComposerSendActions({
        configuredMode: composerSendMode, busySteerSendPolicy: composerBusySteerSendPolicy, session: sessionRuntimeStatusSource,
    });
    const canChooseComposerSendActions = !pendingMessageEdit && !pendingComposerDocument
        && !recipientState.recipient && !recipientState.scmDiffSummaryDiscussion
        && !armedContinuationTarget && (!armedRouteContinuation || armedModelOnly)
        && !isVoiceComposer;
    const canAnswerFromComposer = canChooseComposerSendActions && !armedRouteContinuation && !recipientState.sessionMessage
        && !embeddedComposerControlsOnly && !isReadOnly && !isResuming
        && !externalSessionOperationShell.blocksNewOperation && composerInputEffects.composerInputLock === null
        && transcriptInteraction.canApprovePermissions && !answersHeld;
    // Declining an ordinary permission and sending a message requires an available agent.
    const canRedirectPermission = canAnswerFromComposer && transcriptInteraction.machineOffline !== true;
    const waitingPlan = React.useMemo(() => canAnswerFromComposer
        ? selectWaitingPlanRequest(unansweredPermissionRequests) : null, [canAnswerFromComposer, unansweredPermissionRequests]);
    const permissionRedirectTargets = React.useMemo<readonly PermissionRedirectTarget[]>(() => {
        if (!canRedirectPermission || unansweredPermissionRequests.length === 0) return NO_PERMISSION_REDIRECT_TARGETS;
        const targets = unansweredPermissionRequests.flatMap(request => {
            if (normalizeToolNameForView(request.tool) === 'ExitPlanMode') return [];
            const turnId = request.turnId?.trim();
            if (!turnId) return [];
            const choices = resolveSessionPermissionChoices({ toolName: request.tool, toolInput: request.arguments,
                source: request.source, nativeChoices: request.nativeChoices,
                nativeChoiceAvailability: request.nativeChoiceAvailability, suggestions: request.permissionSuggestions,
                permissionBehavior: request.nativeChoices === undefined
                    ? resolveSessionPermissionBehavior({ agentId: sessionAgentId, metadata: ownerMetadata, accountScope: sessionAccountScope })
                    : undefined });
            const choice = selectSessionPermissionChoiceForDecision(choices, 'denied');
            if (!choice || getSessionPermissionChoiceKind(choice) !== 'deny') return [];
            const tool = { toolName: request.tool, toolInput: request.arguments, metadata: ownerMetadata };
            const label = formatPermissionRequestDisplayHeadline(tool) ?? resolveRequestToolLabel(tool) ?? request.tool;
            return [{ requestId: request.id, turnId, label, choice,
                ...(pendingRequestOccurrenceFacts(request).requestCreatedAt === undefined
                    ? {} : { requestCreatedAt: pendingRequestOccurrenceFacts(request).requestCreatedAt }) }];
        });
        return targets.length > 0 ? targets : NO_PERMISSION_REDIRECT_TARGETS;
    }, [canRedirectPermission, ownerMetadata, unansweredPermissionRequests, sessionAccountScope, sessionAgentId]);
    const redirectPermissions = React.useCallback((targets: readonly PermissionRedirectTarget[]) => {
        handleAgentInputSend({ permissionRedirect: targets });
    }, [handleAgentInputSend]);
    const currentPermissionRedirectFailure = permissionRedirectFailure?.sessionId === sessionId
        && permissionRedirectFailure.scopeKey === sessionAccountScopeKey
        ? permissionRedirectFailure : null;
    const hasPermissionRedirectTargets = permissionRedirectTargets.length > 0;
    const hasPermissionRedirectNonTextDraft = hasPermissionRedirectTargets && (attachmentDrafts.length > 0 || hasIncludedReviewCommentDrafts
        || composerAttachmentViews.some(attachment => attachment.availability.status === 'ready'));
    const targetsCurrentAgent = !embedded && !isVoiceComposer && !walkthroughRecipient
        && !recipientState.recipient && !recipientState.sessionMessage && !recipientState.scmDiffSummaryDiscussion
        && !armedContinuationTarget && !armedRouteContinuation;
    const resolveComposerInput = React.useCallback((input: Pick<Parameters<typeof resolveSessionComposerSend>[0],
        'input' | 'emptyInputFallback' | 'promptInvocationsV1' | 'allowPlanFirst'>) => {
        const allowPlanFirst = targetsCurrentAgent && input.allowPlanFirst !== false;
        return resolveSessionComposerSend({
            ...input, sessionId, executionRunsEnabled, goalControlsAvailable: providerSupportsEditableSessionGoals, allowPlanFirst,
            ...(allowPlanFirst && readPlanFirstComposerToken(input.input) ? {
                agentId, agentCommands: readAdvertisedAgentCommands(readSessionOwnerMetadataView(storage.getState().sessions[sessionId])),
            } : {}),
        });
    }, [sessionId, executionRunsEnabled, providerSupportsEditableSessionGoals, agentId, targetsCurrentAgent]);
    const redirectPromptInvocations = usePromptLibraryCatalogSelection('invocations',
        snapshot => snapshot.status === 'ready' && !snapshot.stale ? snapshot.value : null,
        sessionAccountScope, { enabled: hasPermissionRedirectTargets, rowOnly: true });
    const readPermissionRedirectDraftPresent = React.useCallback(() => {
        if (!composerTextStore.getHasText()) return hasPermissionRedirectNonTextDraft;
        const draft = composerTextStore.getPrompt();
        return !draft.trimStart().startsWith('/') || sendsSessionComposerMessage(resolveComposerInput({
            input: prepareComposerSubmissionSnapshot(readSessionComposerSubmissionSnapshot(draft),
                getAttachmentDraftsSnapshot().map(attachment => attachment.id)).text,
            promptInvocationsV1: redirectPromptInvocations,
        }));
    }, [composerTextStore, getAttachmentDraftsSnapshot, hasPermissionRedirectNonTextDraft, readSessionComposerSubmissionSnapshot, redirectPromptInvocations, resolveComposerInput]);
    const uploadingPermissionAttachmentCount = hasPermissionRedirectTargets
        ? attachmentDrafts.filter(draft => draft.status === 'uploading' || (isUploadingAttachments && draft.status === 'pending')).length
        : 0;
    const permissionRedirectAttachmentState = !hasPermissionRedirectTargets ? 'ready'
        : uploadingPermissionAttachmentCount > 0 ? 'uploading'
        : attachmentDrafts.length > 0 && (!attachmentsUploadsAvailable || attachmentDrafts.some(draft => draft.status === 'error')) ? 'unavailable' : 'ready';
    const permissionRedirectRecovering = currentPermissionRedirectFailure?.retry.length === 0;
    const permissionComposer = React.useMemo<PermissionComposerPlacement>(() => shouldShowInput && draftsAdmitted && !embeddedComposerControlsOnly && !isReadOnly
        ? { kind: 'mounted', sessionId, targets: permissionRedirectTargets, textSource: composerTextStore,
            readRedirectDraftPresent: readPermissionRedirectDraftPresent, attachmentState: permissionRedirectAttachmentState,
            uploadingAttachmentCount: uploadingPermissionAttachmentCount,
            recoveringDelivery: permissionRedirectRecovering, redirect: redirectPermissions }
        : NO_PERMISSION_COMPOSER, [shouldShowInput, draftsAdmitted, embeddedComposerControlsOnly, isReadOnly, sessionId, permissionRedirectTargets,
            composerTextStore, readPermissionRedirectDraftPresent, permissionRedirectAttachmentState, uploadingPermissionAttachmentCount,
            permissionRedirectRecovering, redirectPermissions]);
    const handleAgentInputAbort = useEventCallback(async () => {
        const lifetime = sessionAccountLifetime;
        try {
            requireActionSuccess(await actionExecutor.execute(SESSION_TURN_CANCEL_ACTION_ID_V1, { sessionId }, {
                surface: 'ui', defaultSessionId: sessionId, serverId: sessionRouteServerId,
            }));
        } catch (error) {
            if (!lifetime?.isCurrent() || !composerPresentationMountedRef.current) return;
            if (tryAlertComposerTurnStopTransportFailure(error)) return;
            if (error instanceof HappyError && (error.code === 'target_unavailable' || error.code === RPC_ERROR_CODES.FORBIDDEN)) {
                const target = createSessionActionTarget({ session, serverId: lifetime.scope.serverId, isConnected: sessionStatus.isConnected });
                const mayStop = listVisibleSessionActionIds({ target, surface: 'sessionInfo' }).includes(SESSION_ACTION_STOP_ID);
                if (mayStop || error.code === 'target_unavailable') {
                    alertComposerTurnStopFailure(error, mayStop ? () => {
                        if (lifetime.isCurrent() && composerPresentationMountedRef.current) void keepSessionStopped();
                    } : null);
                    return;
                }
            }
            presentSessionActionOutcome(error, lifetime);
        }
    });

    const sessionTypingPresence = React.useMemo(() => ({
        serverId: sessionRouteServerId,
        canSubmitAgentInput: session.access?.capabilities.submitAgentInput === true,
    }), [sessionRouteServerId, session.access?.capabilities.submitAgentInput]);
    const agentCatalogMachineId = controlMachineTarget?.machineId ?? machineId ?? null;
    const agentCatalogCurrent = daemonMergedProjection.phase === 'ready';
    const agentCatalogIdentity = React.useMemo(() => currentSessionAgentCatalogEntry ? {
        entry: currentSessionAgentCatalogEntry,
        machineId: agentCatalogMachineId,
        serverId: sessionRouteServerId,
        current: agentCatalogCurrent,
    } : undefined, [currentSessionAgentCatalogEntry, agentCatalogMachineId, sessionRouteServerId, agentCatalogCurrent]);
    const routingHintModelId = selectedConnectedAccount?.modelId
        ?? (existingSessionSelectedModelRef?.providerConnectionId ? null : existingSessionSelectedModelRef?.modelId);
    const modelRoutingHint = React.useMemo(() => currentSessionAgentCatalogEntry && boundConnectedServices
        ? <SessionModelRoutingHint entry={currentSessionAgentCatalogEntry} connectedServices={boundConnectedServices}
            machineId={agentCatalogMachineId} modelId={routingHintModelId} serverId={sessionRouteServerId ?? undefined} accountScope={sessionAccountScope} />
        : undefined, [currentSessionAgentCatalogEntry, boundConnectedServices, agentCatalogMachineId, routingHintModelId, sessionRouteServerId, sessionAccountScope]);
    const hasComposerInput = shouldShowInput && draftsAdmitted;
    const inactiveFooterNotice = shouldShowInput || (sessionMachineAccessRemoved && inactiveUi.inactiveStatusTextKey === 'session.accessWithdrawn')
        ? null : bottomNotice;
    const chatFooterNotice = readerTurnFailureText
        ? { title: readerTurnFailureText, body: inactiveFooterNotice
            ? [inactiveFooterNotice.title, inactiveFooterNotice.body].filter(Boolean).join('\n') : '' }
        : inactiveFooterNotice;
    const placeSideQuestionInFooter = !hasComposerInput && ownsComposerSeat && !isEncryptedSessionLocked && sideQuestionEntryScope !== null;
    const sideQuestionOpen = sideQuestion?.open === true;
    const footerSideQuestion = React.useMemo(() => placeSideQuestionInFooter && sideQuestionBadge ? (
        <ComposerAuxiliaryFrame>
            <SessionInstrumentStrip
                collapseWhenEmpty
                statusBadges={[sideQuestionBadge]}
                activeStatusBadgeKey={sideQuestionOpen ? SIDE_QUESTION_STATUS_BADGE_KEY : null}
                onActiveStatusBadgeKeyChange={changeActiveStatusBadgeKey}
            />
        </ComposerAuxiliaryFrame>
    ) : null, [placeSideQuestionInFooter, sideQuestionBadge, sideQuestionOpen, changeActiveStatusBadgeKey]);
    const externalTranscriptSnapshotNotice = externalTranscriptAuthority?.kind === 'server_snapshot'
        && (!hasComposerInput || !externalTranscriptSnapshotBanner.collapsed) ? (
        <ComposerAuxiliaryFrame>
            <WarningActionBanner
                testID="session.externalTranscript.snapshot"
                tone="neutral"
                secondaryActions={hasComposerInput ? [buildComposerBannerHideAction({
                    bannerTestID: 'session.externalTranscript.snapshot',
                    accessibilityLabel: t('session.composerBanners.hideBannerAction'),
                    onPress: externalTranscriptSnapshotBanner.toggle,
                })] : undefined}
                title={t('externalSessions.sharingSnapshotFrom', {
                    time: formatShortRelativeTimeAt(
                        externalTranscriptAuthority.materializedThroughSourceAt,
                        externalTranscriptPresentationNowMs,
                        'long',
                    ),
                })}
            />
        </ComposerAuxiliaryFrame>
    ) : null;
    // The editor mounts once this Session's draft is hydrated, so nothing typed can race its first load.
    const stopRelevant = hasComposerInput && !isReadOnly && !transcriptInteraction.processLost && (
        shouldShowAbortButtonForSessionState(sessionStatus.state, sessionStatus.actionRequiredReason, sessionStatus.awareness.operational.reasons)
        || (session.active && contextCompactionRunning)
    );
    const stopUnavailableMessage = stopRelevant && !supportsStop && cloudSession
        ? t('newSession.cloudWhere.stopInProvider', { agent: currentAgentLabel })
        : undefined;
    const stopCloudPresentation = stopUnavailableMessage
        ? readSessionAgentCloudPresentation(ownerMetadata, sessionAccountScope)
        : undefined;
    const stopCloudTaskUrl = stopCloudPresentation?.declaration?.vendorLink?.appendSessionId
        ? stopCloudPresentation.header?.navigation?.url
        : undefined;
    const handleCloudConsentAllowed = () => {
        if (!homeCloudAccount || !sessionAccountLifetime?.isCurrent()) return;
        dismissCloudConsent();
        const held = pendingMessages.filter(message => isPendingMessageForRecipient(message, undefined)
            && message.pendingDeliveryStatus === 'blocked'
            && message.pendingDeliveryRuntimeIssue?.code === 'cloud_credential_missing');
        fireAndForget(releaseHomeCloudCredentialBlockedPending({
            localIds: held.map(message => message.localId ?? message.id),
            isCurrent: () => sessionAccountLifetime.isCurrent(),
            requeue: localId => sync.updatePendingRequestedAction(sessionId, localId, { v: 1, kind: 'enqueue' }, {
                serverId: sessionRouteServerId,
                accountLifetime: sessionAccountLifetime,
            }),
            wake: async () => {
                if (!storage.getState().sessions[sessionId]?.active) await handleResumeSession();
            },
        }).catch((error: unknown) => presentSessionActionOutcome(error, sessionAccountLifetime)), { tag: 'SessionView.homeCloudConsent' });
    };
    const input = hasComposerInput ? (
        <PluginContextualResourceStoreProvider>
            <View onTouchStart={Platform.OS !== 'web' && !embedded && !walkthroughRecipient ? touchSessionSupporterAsk : undefined}>
            {/* The cards above the input and the input share the column's room through one owner (SessionComposerColumn). */}
            <SessionComposerColumn expansion={inputExpansionState}>
            <SessionComposerCardStack testID="session-composer-cards">
            {requestedCloudConsent && homeCloudAccount && !isReadOnly ? (
                <HomeCloudConsentNotice
                    consent={homeCloudConsent}
                    account={homeCloudConsentLabels.cloud?.accessibilityLabel ?? homeCloudAccount.accountId}
                    vendor={currentAgentLabel}
                    refusalReason={currentCloudConsentPrompt?.reason ?? t('common.requestFailed')}
                    promptStore={composerTextStore}
                    isHeldDraft={() => false}
                    onAllowed={handleCloudConsentAllowed}
                    onUseComputer={continueWithHistory}
                    onDismiss={dismissCloudConsent}
                />
            ) : null}
            {currentPermissionRedirectFailure ? (
                <ComposerAuxiliaryFrame>
                    <WarningActionBanner
                        testID="session-permission-redirect-failure"
                        tone="warning"
                        title={currentPermissionRedirectFailure.declined.length > 0
                            ? t('agentInput.permissionRedirect.declinedRequests', {
                                requests: currentPermissionRedirectFailure.declined.map(request => request.label).join(', '),
                            })
                            : t('agentInput.permissionRedirect.failed')}
                        body={resolveActionExecutionFailureMessage(currentPermissionRedirectFailure.result, t('common.requestFailed'),
                            { closedCodesOnly: true }) ?? undefined}
                        actionLabel={currentPermissionRedirectFailure.retry.length > 0 ? t('common.retry') : t('common.send')}
                        actionAccessibilityLabel={currentPermissionRedirectFailure.retry.length > 0 ? t('common.retry') : t('common.send')}
                        actionTestID={currentPermissionRedirectFailure.withholdRecovery ? undefined : 'session-permission-redirect-recover'}
                        actionBusy={isComposerSending}
                        disabled={isComposerSending || isUploadingAttachments}
                        onActionPress={() => currentPermissionRedirectFailure.retry.length > 0
                            ? redirectPermissions(currentPermissionRedirectFailure.retry)
                            : handleAgentInputSend()}
                    />
                </ComposerAuxiliaryFrame>
            ) : null}
            {unreachableRecipientRefusal.notice ? (
                <ComposerAuxiliaryFrame>{unreachableRecipientRefusal.notice}</ComposerAuxiliaryFrame>
            ) : null}
            {currentModelAskFailure ? (
                <ComposerAuxiliaryFrame>
                    <RowStatusLine testID="session-model-ask-failure" tone="bad" text={currentModelAskFailure.message} />
                </ComposerAuxiliaryFrame>
            ) : null}
            {voiceSendRefusal?.address === sessionComposerAddress && voiceSendRefusal.scopeKey === sessionAccountScopeKey ? (
                <ComposerAuxiliaryFrame>
                    <View accessibilityLiveRegion="polite">
                        <RowStatusLine testID="session-voice-send-refusal" tone="bad" text={voiceSendRefusal.message} />
                    </View>
                </ComposerAuxiliaryFrame>
            ) : null}
            {temporaryComputerRecovery.status === 'failed' ? (
                <ComposerAuxiliaryFrame>
                    <WarningActionBanner
                        testID="session-temporaryComputer-initialAttachmentRecovery"
                        tone="warning"
                        title={t('newSession.temporaryComputer.status.failed')}
                        body={t('inbox.actionOperations.followUpNeedsAttention')}
                        actionTestID="session-temporaryComputer-initialAttachmentRecovery-retry"
                        actionLabel={t('common.retry')}
                        actionAccessibilityLabel={t('common.retry')}
                        onActionPress={temporaryComputerRecovery.retry}
                    />
                </ComposerAuxiliaryFrame>
            ) : null}
            {exchangeCheckInRoot && sessionRouteServerId && hasWriteAccess ? (
                <ComposerAuxiliaryFrame>
                    <SessionExchangeCheckInBanner serverId={sessionRouteServerId} root={exchangeCheckInRoot} />
                </ComposerAuxiliaryFrame>
            ) : null}
            {currentDirectoryRecovery ? (
                <ComposerAuxiliaryFrame>
                    <WarningActionBanner
                        testID="session-directory-missing"
                        tone="warning"
                        title={readSessionDirectoryKind(ownerMetadata) === 'managed'
                            ? t('sessionDirectoryRecovery.title', { machine: machineName })
                            : ownerMetadata?.path
                                ? t('sessionDirectoryRecovery.chosenTitle', {
                                    folder: resolveWorkspacePathBasenameV1(ownerMetadata.path) ?? ownerMetadata.path,
                                    machine: machineName,
                                })
                                : t('session.resumeFailed')}
                        body={t('sessionDirectoryRecovery.body')}
                        actionTestID="session-directory-missing-continue"
                        actionLabel={t('sessionDirectoryRecovery.continue')}
                        actionAccessibilityLabel={t('sessionDirectoryRecovery.continue')}
                        onActionPress={handleContinueInFreshFolder}
                        actionBusy={currentDirectoryRecovery.busy}
                        disabled={currentDirectoryRecovery.busy}
                        secondaryActions={[{
                            key: 'not-now', testID: 'session-directory-missing-not-now',
                            label: t('sessionDirectoryRecovery.notNow'), variant: 'quiet',
                            accessibilityLabel: t('sessionDirectoryRecovery.notNow'),
                            disabled: currentDirectoryRecovery.busy,
                            onPress: () => setDirectoryRecovery(null),
                        }, {
                            key: 'technical-details', testID: 'session-directory-missing-details',
                            label: t('approvals.technicalDetails'), variant: 'quiet',
                            accessibilityLabel: t('approvals.technicalDetails'),
                            onPress: () => showActionFailureDetails({ code: currentDirectoryRecovery.failure.errorCode,
                                context: { phase: 'session.open', targetHome: currentDirectoryRecovery.targetHome } }),
                        }]}
                    />
                </ComposerAuxiliaryFrame>
            ) : null}
            {armedContinuationNotice && !agentTransitionOutcomeBanner.collapsed ? (
                <ComposerAuxiliaryFrame>
                    <WarningActionBanner
                        testID="session.agentTransitionOutcome.banner"
                        tone={armedContinuationNotice.tone}
                        title={armedContinuationNotice.message}
                        secondaryActions={[buildComposerBannerHideAction({
                            bannerTestID: 'session.agentTransitionOutcome.banner',
                            accessibilityLabel: t('session.composerBanners.hideBannerAction'),
                            onPress: agentTransitionOutcomeBanner.toggle,
                        })]}
                        {...(armedContinuationNotice.recovery === 'resumeSession' && offersResume
                            ? {
                                actionTestID: 'session.agentTransitionOutcome.resume',
                                actionLabel: t('session.agentContinuation.transition.resumeAction'),
                                actionAccessibilityLabel: t('session.agentContinuation.transition.resumeAction'),
                                actionBusy: isResuming,
                                disabled: isResuming,
                                // Delegated, never re-implemented: this is the same
                                // resume owner every other inactive-session path uses.
                                onActionPress: handleArmedContinuationResume,
                            }
                            : {})}
                    />
                </ComposerAuxiliaryFrame>
            ) : null}
            <UsageLimitAccountFlow
                lead={{ address: { serverId: sessionRouteServerId ?? '', sessionId }, agentId: agentInputAgentType,
                    limited: usageLimitRecoveryPresentation !== null, interruptedAtMs: session.lastRuntimeIssue?.occurredAt ?? null }}
                nowMs={usageLimitRecoveryNowMs}
                resetAtMs={visibleUsageLimitRecoveryPresentation?.banner.resetAtMs
                    ?? visibleUsageLimitRecoveryPresentation?.banner.exhaustedPool?.nextCheckAtMs ?? null}
                onResultShown={setUsageLimitResultShown}
                onChooseOther={connectedServicesAuthRecoveryChip && !usageLimitRecoveryGuest
                    ? () => { requestComposerActionChipOpen(connectedServicesAuthRecoveryChip.key); } : undefined}
                onWait={visibleUsageLimitRecoveryPresentation?.waiting ? KEEP_WAITING : visibleUsageLimitRecoveryPresentation && !visibleUsageLimitRecoveryPresentation.needsPerson && [visibleUsageLimitRecoveryPresentation.banner.mode,
                    ...visibleUsageLimitRecoveryPresentation.banner.secondaryActions.map(action => action.kind)].includes('enable')
                    ? () => { void handleUsageLimitRecoveryAction('enable'); } : undefined}
            >{(onUseAnotherAccount, deciding) => visibleUsageLimitRecoveryPresentation ? (
                    <SessionUsageLimitRecoveryCard
                        serverId={sessionRouteServerId}
                        viewerOwnsSession={ownsSession}
                        leadAgentId={agentInputAgentType}
                        runtimeIssue={session.lastRuntimeIssue}
                        deliveryRecovery={sessionDeliveryFailure?.recovery ?? null}
                        hasPinnedPool={Boolean(activePoolPin)}
                        onManagePool={visibleUsageLimitRecoveryPresentation.banner.multiProviderPoolId && sessionAccountScope
                            && areServerAccountScopesEqual(sessionAccountScope, getActiveServerAccountScope()) ? () => {
                                if (sessionAccountLifetime?.isCurrent() && areServerAccountScopesEqual(sessionAccountScope, getActiveServerAccountScope())) {
                                    router.push(buildMultiProviderPoolSettingsRoute(visibleUsageLimitRecoveryPresentation.banner.multiProviderPoolId) as never);
                                }
                            } : undefined}
                        deciding={deciding}
                        onUseAnotherAccount={onUseAnotherAccount}
                        onSwitchAccountNow={usageLimitRecoveryGuest ? undefined
                            : () => { void handleUsageLimitRecoveryAction('switch_account_now'); }}
                        accountRecoveryIsPrimary={visibleUsageLimitRecoveryPresentation.banner.mode === 'switch_account_now'}
                        waiting={visibleUsageLimitRecoveryPresentation.waiting}
                        temporaryThrottle={visibleUsageLimitRecoveryPresentation.banner.temporaryThrottle}
                        quotaRetryAtMs={visibleUsageLimitRecoveryPresentation.banner.quotaRetryAtMs}
                        resetAtMs={visibleUsageLimitRecoveryPresentation.banner.resetAtMs}
                        exhaustedPool={visibleUsageLimitRecoveryPresentation.banner.exhaustedPool}
                        surfaceFocus={surfaceFocusSignal}
                        testID={visibleUsageLimitRecoveryPresentation.banner.testID}
                        actionTestID={visibleUsageLimitRecoveryPresentation.banner.actionTestID}
                        title={visibleUsageLimitRecoveryPresentation.banner.title}
                        body={visibleUsageLimitRecoveryPresentation.banner.body}
                        actionLabel={visibleUsageLimitRecoveryPresentation.banner.actionLabel}
                        actionAccessibilityLabel={visibleUsageLimitRecoveryPresentation.banner.actionAccessibilityLabel}
                        disabled={usageLimitRecoveryActionsDisabled || !hasWriteAccess || visibleUsageLimitRecoveryPresentation.banner.actionsDisabled}
                        onActionPress={() => visibleUsageLimitRecoveryPresentation.banner.mode
                            ? handleUsageLimitRecoveryAction(visibleUsageLimitRecoveryPresentation.banner.mode) : undefined}
                        secondaryActions={[
                            // The quiet Hide leads, farthest from the primary action, like "Not now".
                            buildComposerBannerHideAction({
                                bannerTestID: visibleUsageLimitRecoveryPresentation.banner.testID,
                                accessibilityLabel: t('session.usageLimitRecovery.actions.hideBanner'),
                                onPress: usageLimitRecoveryBanner.toggle,
                            }),
                            ...(keyCapRecovery ? [{ key: 'manage_key', accessibilityLabel: keyCapRecovery.label, label: keyCapRecovery.label,
                                testID: 'session-usageLimit-recovery-manageKey', disabled: usageLimitRecoveryActionsDisabled || !hasWriteAccess,
                                onPress: keyCapRecovery.onPress }] : []),
                            ...visibleUsageLimitRecoveryPresentation.banner.secondaryActions.map((action) => ({
                                key: action.kind,
                                accessibilityLabel: action.accessibilityLabel,
                                label: action.label,
                                testID: action.testID,
                                disabled: usageLimitRecoveryActionsDisabled || !hasWriteAccess || visibleUsageLimitRecoveryPresentation.banner.actionsDisabled,
                                onPress: () => handleUsageLimitRecoveryAction(action.kind),
                            })),
                        ]}
                    />
            ) : null}</UsageLimitAccountFlow>
            {activeAccountUsageResetWait ? (
                <ComposerAuxiliaryFrame>
                    <AccountUsageResetWait testID="session-account-usage-reset" onCancel={() => activeAccountUsageResetWait.controller.abort()} />
                </ComposerAuxiliaryFrame>
            ) : accountUsageResetOutcome ? (
                <ComposerAuxiliaryFrame>
                    <AccountUsageResetStatus
                        outcome={accountUsageResetOutcome}
                        pending={providerUsageRecoveryCreditPending}
                        onCheck={checkAccountUsageReset}
                        testID="session-account-usage-reset"
                    />
                </ComposerAuxiliaryFrame>
            ) : null}
            {nearLimitPresentation && providerUsageRecoveryCreditAction ? (
                <ComposerAuxiliaryFrame>
                    <WarningActionBanner
                        testID="session-near-limit-banner"
                        actionTestID="session-near-limit-banner:apply-reset"
                        title={nearLimitPresentation.accountLabel
                            ? t('connectedServicesSettings.nearLimitTitle', {
                                account: nearLimitPresentation.accountLabel,
                                percent: nearLimitPresentation.remainingPct,
                                window: nearLimitPresentation.windowLabel,
                            })
                            : t('connectedServicesSettings.nearLimitTitleNoAccount', {
                                percent: nearLimitPresentation.remainingPct,
                                window: nearLimitPresentation.windowLabel,
                            })}
                        body={nearLimitPresentation.resetsAt !== null
                            ? t('connectedServicesSettings.nearLimitBodyWithReset', {
                                time: formatResetAtTime(nearLimitPresentation.resetsAt),
                            })
                            : t('connectedServicesSettings.nearLimitBody')}
                        actionLabel={t('connectedServicesSettings.nearLimitApplyReset')}
                        actionAccessibilityLabel={t('connectedServicesSettings.nearLimitApplyReset')}
                        actionBusy={providerUsageRecoveryCreditActionPending}
                        disabled={!hasWriteAccess || providerUsageRecoveryCreditActionPending}
                        onActionPress={providerUsageRecoveryCreditAction}
                        secondaryActions={[{
                            key: 'dismiss',
                            label: t('connectedServicesSettings.notNow'),
                            accessibilityLabel: t('connectedServicesSettings.notNow'),
                            testID: 'session-near-limit-banner:dismiss',
                            variant: 'quiet',
                            onPress: () => setNearLimitDismissedKeys(dismissSessionNearLimit(nearLimitPresentation.key)),
                        }]}
                    />
                </ComposerAuxiliaryFrame>
            ) : null}
            {visibleStaleSessionRunnerPresentation ? (
                <ComposerAuxiliaryFrame>
                    <WarningActionBanner
                        testID={visibleStaleSessionRunnerPresentation.banner.testID}
                        actionTestID={visibleStaleSessionRunnerPresentation.banner.actionTestID}
                        title={visibleStaleSessionRunnerPresentation.banner.title}
                        body={visibleStaleSessionRunnerPresentation.banner.body}
                        actionLabel={visibleStaleSessionRunnerPresentation.banner.actionLabel}
                        actionAccessibilityLabel={visibleStaleSessionRunnerPresentation.banner.actionAccessibilityLabel}
                        actionBusy={visibleStaleSessionRunnerPresentation.banner.actionBusy}
                        disabled={visibleStaleSessionRunnerPresentation.banner.disabled || !hasWriteAccess}
                        onActionPress={handleStaleSessionRunnerRestart}
                        secondaryActions={[buildComposerBannerHideAction({
                            bannerTestID: visibleStaleSessionRunnerPresentation.banner.testID,
                            accessibilityLabel: t('session.staleRunner.actions.hideBanner'),
                            onPress: staleSessionRunnerBanner.toggle,
                        })]}
                    />
                </ComposerAuxiliaryFrame>
            ) : null}
            {cliVersionNotice && !cliVersionBanner.collapsed ? (
                <ComposerAuxiliaryFrame>
                    <WarningActionBanner
                        testID="session-cliVersion-notice"
                        title={cliVersionNotice.title}
                        body={cliVersionNotice.reason}
                        actionLabel={t('common.copy')}
                        actionTestID="session-cliVersion-notice-copy"
                        onActionPress={() => { void writeCliUpdateCommand(cliVersionNotice.command); }}
                        secondaryActions={[buildComposerBannerHideAction({
                            bannerTestID: 'session-cliVersion-notice',
                            accessibilityLabel: t('session.composerBanners.hideBannerAction'),
                            onPress: cliVersionBanner.toggle,
                        })]}
                    />
                </ComposerAuxiliaryFrame>
            ) : null}
            {externalTranscriptSnapshotNotice}
            <CurrentSessionPresentationSurface
                session={session}
                placement="beforeComposer"
                composerRegions={composerPluginPresentation.composerRegions}
                renderComposerRegion={composerPluginPresentation.renderComposerRegion}
            />
            {sessionAccountScope
                && sessionAccountLifetime?.isCurrent()
                && currentSessionDraftConflict
                && !draftConflictBanner.collapsed ? (
                <ComposerAuxiliaryFrame>
                    <SessionDraftConflictResolution
                        scope={sessionAccountScope}
                        address={sessionDraftAddress}
                        conflict={currentSessionDraftConflict}
                        onHide={draftConflictBanner.hide}
                    />
                </ComposerAuxiliaryFrame>
            ) : null}
            {sessionAccountScope && promptLinkBanner.offer && !isReadOnly && activeComposerRef.kind === 'session' ? (
                <PromptLinkComposerBanner
                    key={promptLinkBanner.entryRevision}
                    scope={sessionAccountScope}
                    composerRef={sessionComposerRef}
                    offer={promptLinkBanner.offer}
                    automaticInsertion={promptLinkBanner.automaticInsertion}
                    blocked={currentSessionDraftConflict !== null}
                    collapsed={promptLinkBanner.collapsed}
                    onHide={promptLinkBanner.toggle}
                    onDismiss={promptLinkBanner.dismiss}
                />
            ) : null}
            <PendingNavigationSettledNotice address={companionAddress} />
            <PendingNavigationPill address={companionAddress} presentation="composer" composerText={composerTextStore}
                openRequests={unansweredTrayRequests} />
            {sessionWorkSources?.sessionId === sessionId && workSummary && workSummary.needsYou > 0 ? (
                <SessionWorkerQuestion scopeId={pane?.scopeId ?? null} sources={sessionWorkSources} needsYou={workWorkers.needsYou}
                    leadAsks={unansweredQuestionRequests.length + unansweredPermissionRequests.length > 0} />
            ) : null}
            {workAgentsLine && !isVoiceComposer && !handingOver ? <SessionWorkAgentsLine line={workAgentsLine} onOpen={openSessionWork} onOpenItem={openHelper}
                stopAll={helpersStopAll} /> : null}
            </SessionComposerCardStack>
            {readAlong ? <SessionReadAlongFooter name={readAlong.ownerName} onWrite={readAlong.write} /> : <SessionComposerAgentInput
                composerRef={activeComposerRef}
                composerReferenceHost={composerDropReferenceHost}
                composerFileScope={companionAddress ? reviewScope : null}
                cardNotice={activeComposerRef.kind === 'session' && hasUndeliveredFirstMessage && !taskRetryRowVisible ? <UndeliveredFirstMessageNotice />
                    : embedded ? undefined : standstillNote ?? helpersAtLimitNote}
                value={pendingComposerTextSource ?? composerTextStore}
                structuredInputPersistence={inputComposerPersistence.structuredInputPersistence}
                mentionedSessionScope={isReadOnly || pendingComposerDocument || recipientState.sessionMessage || isEmbedWindowContext() ? null : sessionAccountScope}
                questionReplyEnabled={activeComposerRef.kind === 'session' && targetsCurrentAgent
                    && !hasIncludedReviewCommentDrafts && guardComposerState?.kind !== 'stopped'
                    && !externalSessionOperationShell.composerPlaceholderKey && !externalSendUnavailableReason}
                placeholder={isReadOnly
                    ? t('session.sharing.viewOnlyMode')
                    : guardComposerState?.kind === 'stopped'
                        ? guardComposerState.placeholder
                    : externalSessionOperationShell.composerPlaceholderKey
                        ? t(externalSessionOperationShell.composerPlaceholderKey)
                        : externalSendUnavailableReason ?? (walkthroughRecipient
                            ? t('agentStart.pane.replyTo', { agent: t('walkthrough.eyebrow') })
                            : embedded?.composerPlaceholder ?? (botWorkHeader
                                ? t('session.collaboration.discussion.controls.writeTo', { name: botWorkHeader.name })
                                : agentInputAgentType
                                ? t('agentStart.pane.replyTo', { agent: currentAgentLabel })
                                : t('session.inputPlaceholder')))}
                submitAccessibilityLabel={externalSendUnavailableReason
                    ?? (canChooseComposerSendActions && composerSendActions.queues ? t('agentInput.sendOptions.queue') : undefined)}
                submitDisabledReason={isReadOnly ? t('session.sharing.viewOnlyMode') : externalSendUnavailableReason}
                onChangeText={setVisibleComposerDraftValue}
                onUserTextEdit={onUserTextEdit}
                onComposerFocusChange={onComposerFocusChange}
                onComposerFocusRequestChange={onComposerFocusRequestChange}
                onPromptPickerOpenRequestChange={onPromptPickerOpenRequestChange}
                onComposerActionBarLayoutChange={onComposerActionBarLayoutChange}
                composerDecorations={composerInputEffects.composerDecorations}
                composerInputLock={composerInputEffects.composerInputLock}
                sessionId={sessionId}
                sessionAddress={companionAddress}
                resetStartEnabled={hasWriteAccess && !pendingComposerDocument
                    && !recipientState.recipient && !recipientState.scmDiffSummaryDiscussion
                    && !isVoiceComposer && resolveComposerDestination('sessionAgent', true).kind === 'sessionAgent'}
                surfacePresentation={surfacePresentationSignal}
                sessionTypingPresence={sessionTypingPresence}
                contentPaddingHorizontal={COMPOSER_CONTENT_HORIZONTAL_INSET}
                agentType={agentInputAgentType ?? undefined}
                agentLabel={agentInputAgentType ? resolveSessionActionDefaultBackendTitle({
                    session,
                    sessionActionDefaultBackendEntryTitle: sessionActionDefaultBackendEntry?.title ?? null,
                }) || undefined : undefined}
                agentCatalogIdentity={agentCatalogIdentity}
                modelRoutingHint={modelRoutingHint}
                armedContinuationTarget={armedContinuationTarget}
                sendMenuModes={!waitingPlan && canChooseComposerSendActions ? composerSendActions.modes : undefined}
                sendMenuSteeringUnsupported={!waitingPlan && canChooseComposerSendActions && composerSendActions.steeringUnsupported}
                alternateSendMode={composerSendActions.alternateMode}
                canSendNextQueued={!waitingPlan && canChooseComposerSendActions}
                armedRouteContinuation={armedRouteContinuation}
                onUnarmRoute={armedRouteContinuation && hasWriteAccess ? unarmRoute : null}
                unarmRoutePending={unarmRoutePending || (isComposerSending && !modelChoiceHoldsSend)}
                composeAgentPickerOptions={embedded ? undefined : composeAgentPickerOptionsWithRoles}
                agentPickerFooter={agentPickerFooter}
                inputPresentation={embeddedComposerInputPresentation}
                {...(embeddedComposerControls ? {
                    voiceAffordance: embeddedComposerControls.voiceAffordance,
                    engineControls: embeddedComposerControls.engineControls,
                    allowPlacementCustomization: embeddedComposerControls.allowPlacementCustomization,
                    hostActionBarLayout: embeddedComposerControls.actionBarLayout,
                    // The library is its owner's; an app host's peek keeps it.
                    ...(isEmbedWindowContext() ? { promptLibrary: 'none' as const } : {}),
                } : {})}
                // A walkthrough question is answered by the Run that wrote it (lab WT3-D1): its model is named, not
                // chosen, and the Session's own engine, permission and mode controls do not apply to it.
                {...(walkthroughRecipient ? {
                    engineControls: 'none' as const,
                    ...(walkthroughEngine ? { engineLabel: walkthroughEngine.label, engineAgentId: walkthroughEngine.agentId } : {}),
                } : {})}
                {...(modelChoiceByOwner && !walkthroughRecipient ? {
                    engineControls: 'none' as const,
                    engineLabel: t('session.modelTransitionFailure.choiceByOwner'),
                } : {})}
                onAgentPickerVisibilityChange={onAgentPickerVisibilityChange}
                onAgentControlPickerOpen={refreshOnControlOpen}
                readOnlyAcpConfigOptions={readOnlyConfigOptions}
                agentPickerSelectedOptionId={inSessionAgentPicker.agentPickerSelectedOptionId}
                onAttachmentsAdded={attachmentsUploadsAvailable && !pendingComposerDocument ? addAttachments : undefined}
                expressionAccountLifetime={sessionAccountLifetime}
                onExpressionAttachment={canAttachExpression ? handleExpressionAttachment : null}
                expressionMediaDelivery={expressionMediaDelivery ?? undefined}
                hasSendableAttachments={
                    (!pendingComposerDocument && hasIncludedReviewCommentDrafts)
                    || (!pendingComposerDocument && attachmentDrafts.length > 0)
                    || composerAttachmentViews.some((attachment) => attachment.availability.status === 'ready')
                }
                permissionRequests={pendingPermissionRequests}
                permissionRedirect={!waitingPlan && permissionComposer.kind === 'mounted' ? permissionComposer : undefined}
                questionRequests={pendingQuestionRequests}
                approvalRequests={approvalRequests}
                canApprovePermissions={transcriptInteraction.canApprovePermissions}
                permissionDisabledReason={transcriptInteraction.permissionDisabledReason}
                permissionMode={permissionMode}
                livePermissionMode={nextPromptPermissionMode === null ? undefined : liveComposerState.permissionMode}
                runningPermissionMode={earlierRights?.permissionMode}
                allowedPermissionModes={embedded?.permissionModePicker ?? (mayChooseEveryPermissionMode ? null : NON_BYPASSING_SESSION_PERMISSION_MODES)}
                // Embedded: the mode stays a label unless the embed allows more than one mode (plan 04 §4.6).
                // A controls-only composer offers only the granted model control.
                onPermissionModeChange={!walkthroughRecipient && !embeddedComposerControlsOnly && (!embedded || (embedded.permissionModePicker?.length ?? 0) > 1) ? updatePermissionMode : undefined}
                approvalInvolvement={walkthroughRecipient ? undefined : approvalInvolvement}
                onAcpSessionModeChange={!walkthroughRecipient && !embedded && sessionModePickerControl ? updateAcpSessionModeOverride : undefined}
                onAcpConfigOptionChange={embeddedComposerControlsOnly ? undefined : updateAcpConfigOptionOverride}
                modelMode={modelMode}
                modelPickerPresentation={modelPickerPresentation}
                sessionActive={isSessionActive}
                agentTargetKey={providerAgentTargetKey}
                currentRunnerProcessIdentity={currentRunnerProcessIdentity}
                onModelModeChange={modelChoiceByOwner ? undefined : updateModelMode}
                modelContentOverride={existingSessionModelPickerWithNativeSource}
                openModelPickerRequestKey={sessionModelPickerRequestKey}
                openActionChipRequest={composerActionChipOpenRequest}
                metadata={presentationMetadata}
                composerOptionsInput={composerOptionsInput}
                profileId={liveComposerState.profileId ?? undefined}
                profileServerId={sessionRouteServerId}
                onProfileClick={!embedded && liveComposerState.profileId !== null ? () => {
                    const profileId = liveComposerState.profileId;
                    const profileInfo = (profileId === null || (typeof profileId === 'string' && profileId.trim() === ''))
                        ? t('profiles.noProfile')
                        : (typeof profileId === 'string' ? profileId : t('status.unknown'));
                    Modal.alert(
                        t('profiles.title'),
                        `${t('profiles.sessionUses', { profile: profileInfo })}\n\n${t('profiles.profilesFixedPerSession')}`,
                    );
                } : undefined}
                connectionStatus={agentInputConnectionStatus}
                // Stable wrapper (handleAgentInputSend) so AgentInput's memo holds;
                // the assignment refreshes the latest-send ref with this render's
                // closure, then the expression evaluates to the stable wrapper (R1).
                onSend={(agentInputSendRef.current = async (sendOptions, pendingLocalId) => {
                    // This operation keeps the presentation it started under: a later show must not revive it.
                    const callerSignal = sessionViewCaller.signal;
                    let submissionResult: ActionExecuteResult = {
                        ok: false, errorCode: 'session_input_target_unavailable', error: 'session_input_target_unavailable',
                    };
                    // A submit from a retired pending editor cannot submit the ordinary Session draft.
                    if (pendingLocalId !== undefined && pendingMessageEditRef.current?.localId !== pendingLocalId) return submissionResult;
                    if (!hasWriteAccess) {
                        Modal.alert(t('common.error'), t('session.sharing.noEditPermission'));
                        return submissionResult;
                    }
                    const outboundAccountLifetime = sessionAccountLifetime;
                    if (!outboundAccountLifetime?.isCurrent()) return submissionResult;
                    const acceptedOutboundAccountLifetime = readServerAccountScopeOwnerLifetime(outboundAccountLifetime);
                    const submittedBrowserContext = sendOptions?.preserveDraft ? null : browserContextStateForComposer;
                    const clearSubmittedBrowserContext = () => {
                        if (!submittedBrowserContext || !browserContextComposerContext
                            || !acceptedOutboundAccountLifetime.isCurrent()) return;
                        for (const { attachmentId } of selectBrowserContextComposerAttachments(submittedBrowserContext)) {
                            browserContextComposerContext.onRemoveAttachment(attachmentId);
                        }
                    };
                    if (externalSessionOperationShell.blocksNewOperation || composerInputEffects.readComposerInputLock() !== null) {
                        // Recovery submits independently of AgentInput's disabled Send control.
                        if (sendOptions?.preserveDraft) alertComposerActionResultFailure(submissionResult);
                        return submissionResult;
                    }
                    const requestedRedirectTargets = sendOptions?.permissionRedirect;
                    let redirectTargets: readonly PermissionRedirectTarget[] | undefined;
                    const redirectActionContext = { expectedAccountId: outboundAccountLifetime.scope.accountId, signal: callerSignal };
                    const declinedRedirectTargets: PermissionRedirectTarget[] = [];
                    let canRetryRedirect = true;
                    let nativeFeedback: Readonly<{
                        target: PermissionRedirectTarget;
                        answer: ReturnType<typeof buildSessionPermissionChoiceActionAnswer>;
                    }> | undefined;
                    let redirectDelivered = false;
                    const readRefusedSessionMachine = (): ComposerSessionMachine => ({
                        sessionMachineMissing: isSessionMachineMissing({ session, serverId: sessionRouteServerId }),
                        sessionMachineDeleted: inactiveUi.inactiveStatusTextKey === 'session.machineDeleted',
                        ...(sessionMachineRecord && !isEmbedWindowContext() ? { openMachine: () => router.push(admitInternalRouteHref(
                            machineCollectionHref({ serverId: outboundAccountLifetime.scope.serverId, machineId: sessionMachineRecord.id }))) } : {}),
                    });
                    const presentDeliveryRefusal = (result: SubmitSessionUserMessageResult, message: SentMessageAddress,
                        submittedDraftText: string, homePicture = false) => {
                        if (!redirectTargets) {
                            if (!isEmbedWindowContext() && !isReadOnly) {
                                const presentation = resolveResumeFailurePresentation(result, t('session.resumeFailed'));
                                if (presentation.kind === 'agent_setup'
                                    || (presentation.kind === 'alert' && presentation.recovery === 'continue_from_transcript')) {
                                    presentResumeFailureRecovery(presentation, false, undefined, undefined, undefined, result,
                                        readResumeReplacementContinuation(result.details),
                                        result.persistence === 'none' && pendingLocalId === undefined ? submittedDraftText : undefined);
                                    return;
                                }
                            }
                            if (showCloudConsent(result.errorCode ?? result.type, result.errorMessage)) return;
                            if (isComposerHomeUnreachable(result) && reportHomeUnanswered(true)) return;
                            alertComposerActionResultFailure(result, {
                                ...readRefusedSessionMachine(),
                                ...(pendingLocalId === undefined ? { retrySend: () => {
                                    if (!callerSignal.aborted && outboundAccountLifetime.isCurrent()
                                        && activeComposerRefRef.current.kind === 'session') handleAgentInputSend(sendOptions);
                                } } : {}),
                            }, isActionOutcomeUnknownErrorCodeV1(result.errorCode)
                                ? (...alert) => alertUntilSentMessageAtHome(message, ...alert) : undefined, homePicture);
                            return;
                        }
                        const errorCode = result.errorCode ?? result.type;
                        submissionResult = { ok: false, errorCode, error: result.errorMessage ?? errorCode,
                            failureCause: result.failureCause, details: result.details, requestId: result.requestId };
                    };
                    const declineRedirectTargets = async (feedback?: typeof nativeFeedback) => {
                        if (!redirectTargets) return true;
                        // Settle the other captured denials before delivering guidance.
                        const targets = feedback && redirectTargets.length > 1
                            ? [...redirectTargets.filter(target => target !== feedback.target), feedback.target]
                            : redirectTargets;
                        for (const target of targets) {
                            if (callerSignal.aborted || !outboundAccountLifetime.isCurrent()) return false;
                            const requestKey = permissionAnswerRequestKey({ originId: `session:${sessionId}`,
                                serverId: transcriptSource.serverId ?? sessionRouteServerId,
                                permissionId: target.requestId, turnId: target.turnId });
                            if (isPermissionAnswerUnconfirmed(requestKey)) {
                                canRetryRedirect = false;
                                return false;
                            }
                            try {
                                const answer = feedback && target === feedback.target
                                    ? feedback.answer : buildSessionPermissionChoiceActionAnswer(target.choice);
                                const result = await actionExecutor.execute('session.permission.respond', {
                                    sessionId, requestId: target.requestId, turnId: target.turnId,
                                    requestCreatedAt: target.requestCreatedAt, ...answer,
                                }, { surface: 'ui', defaultSessionId: sessionId, serverId: sessionRouteServerId, ...redirectActionContext });
                                if (!result.ok && result.errorCode === 'permission_request_not_found') {
                                    // The denial and its feedback were refused together. Keep the text for the message path.
                                    const remainingTargets: readonly PermissionRedirectTarget[] | undefined = redirectTargets?.filter(candidate => candidate !== target);
                                    redirectTargets = remainingTargets?.length ? remainingTargets : undefined;
                                    if (target === nativeFeedback?.target) nativeFeedback = undefined;
                                    continue;
                                }
                                if (!result.ok) submissionResult = result;
                                requireActionSuccess(result);
                                if (target === feedback?.target) submissionResult = result;
                            } catch (error) {
                                if (readPermissionActionDisposition(error) === 'outcomeUnknown') {
                                    markPermissionAnswerUnconfirmed(requestKey, error);
                                    canRetryRedirect = false;
                                } else if (error instanceof HappyError && error.code === 'approval_request_created') {
                                    canRetryRedirect = false;
                                    submissionResult = { ok: false, errorCode: error.code, error: error.message };
                                }
                                return false;
                            }
                            declinedRedirectTargets.push(target);
                            markTranscriptPromptAnswered(transcriptSource, target.requestId, {
                                turnId: target.turnId, requestCreatedAt: target.requestCreatedAt, accountId: outboundAccountLifetime.scope.accountId,
                            });
                        }
                        return nativeFeedback !== undefined || (!callerSignal.aborted && outboundAccountLifetime.isCurrent());
                    };

                    await runWithSessionComposerAdmissionReservation(async (releaseAdmissionReservation) => {
                    const activePendingEdit = pendingMessageEditRef.current;
                    if (sendOptions?.resetStart && activePendingEdit) return;
                    const composerMessage = activePendingEdit?.document.text
                        ?? sendOptions?.inputTextOverride
                        ?? readLatestDraftValue();
                    const shouldPreflightMissingAttachments = !activePendingEdit
                        && !sendOptions?.preserveDraft
                        && !sendOptions?.sendNextQueued
                        && !(sendOptions?.resetStart && !composerMessage.trim());
                    if (shouldPreflightMissingAttachments) {
                        const snapshot = readSessionComposerSubmissionSnapshot(composerMessage);
                        let availableDrafts = getAttachmentDraftsSnapshot();
                        let missingAttachmentReferenceIds = readMissingComposerAttachmentReferenceIds(snapshot.references, [
                            ...snapshot.attachments.map(attachment => attachment.instanceId),
                            ...availableDrafts.map(draft => draft.id),
                        ]);
                        if (missingAttachmentReferenceIds.length > 0 && attachmentDraftManager.draftsLoading) {
                            availableDrafts = await attachmentDraftManager.prepareDraftsForSubmit(snapshot.references);
                            missingAttachmentReferenceIds = readMissingComposerAttachmentReferenceIds(snapshot.references, [
                                ...snapshot.attachments.map(attachment => attachment.instanceId),
                                ...availableDrafts.map(draft => draft.id),
                            ]);
                        }
                        if (missingAttachmentReferenceIds.length > 0) {
                            submissionResult = {
                                ok: false, errorCode: 'attachment_unavailable', error: 'attachment_unavailable', effectAttempted: false,
                            };
                            presentComposerSubmissionBlockedAlert({
                                status: 'blocked', reason: 'attachmentUnavailable', snapshot, missingAttachmentReferenceIds,
                            });
                            return;
                        }
                    }
                    reportHomeUnanswered(false);
                    const releaseAttachmentDrafts = attachmentDraftManager.retainDraftsForSubmit();
                    let pendingModeWrite: Promise<boolean> | undefined;
                    try {
                    if (waitingPlan && !activePendingEdit && !sendOptions?.preserveDraft
                        && !sendOptions?.permissionRedirect && !sendOptions?.sessionMessage && !sendOptions?.resetStart
                        && !sendOptions?.sendNextQueued) {
                        // This draft answers the offered plan. It never falls through to a message or a slash command.
                        const actions = transcriptSource.actions;
                        const draft = readSessionComposerSubmissionSnapshot(composerMessage);
                        const hasAttachments = selectComposerAttachmentDrafts(getAttachmentDraftsSnapshot(), draft.references).length > 0
                            || draft.attachments.length > 0
                            || (sendOptions?.composerAttachmentsOverride?.length ?? 0) > 0 || hasIncludedReviewCommentDrafts
                            || hasBrowserContextComposerAttachments(submittedBrowserContext);
                        const occurrence = pendingRequestOccurrenceFacts(waitingPlan);
                        const choice = waitingPlan.nativeChoices === undefined ? undefined : selectOfferedPlanDecline(
                            resolveSessionPermissionChoices({
                                toolName: waitingPlan.tool, toolInput: waitingPlan.arguments, source: waitingPlan.source,
                                nativeChoices: waitingPlan.nativeChoices, nativeChoiceAvailability: waitingPlan.nativeChoiceAvailability,
                            }).filter(choice => choice.allowsFeedback === true && choice.availability?.allowed !== false),
                        );
                        if (!composerMessage.trim() && !hasAttachments) return;
                        if (!actions || hasAttachments || (waitingPlan.nativeChoices !== undefined && !choice)) {
                            Modal.alert(t('session.planOutput.title'), !actions ? t('tools.exitPlanMode.requestChangesFailed')
                                : hasAttachments ? t('session.planOutput.changeWithoutFiles') : t('session.planOutput.changeNotTaken'));
                            return;
                        }
                        const pendingNavigationAddress = normalizeSessionAddress(transcriptSource.serverId ?? sessionRouteServerId, sessionId);
                        if (callerSignal.aborted || (pendingNavigationAddress && occurrence.turnId
                            && wasLastSessionPendingAnswer(pendingNavigationAddress, waitingPlan.id, occurrence.turnId, occurrence.requestCreatedAt ?? undefined))) return;
                        const semanticDraft = captureComposerSemanticDraftCurrentnessSnapshot();
                        setIsComposerSending(true);
                        try {
                            const result = await actions.respondToPermission({
                                id: waitingPlan.id, turnId: occurrence.turnId, requestCreatedAt: occurrence.requestCreatedAt ?? undefined,
                                ...buildOfferedPlanRevisionAnswer(choice, composerMessage),
                            });
                            submissionResult = { ok: true, result };
                            if (outboundAccountLifetime.isCurrent()) {
                                markTranscriptPromptAnswered(transcriptSource, waitingPlan.id, {
                                    ...occurrence, accountId: outboundAccountLifetime.scope.accountId,
                                });
                                requestMountedTranscriptFollow();
                                if (clearSemanticDraftValuesAfterOutboundHandoff(semanticDraft, { repositoryFieldIds: [] }).textCleared) {
                                    clearTransientInputState();
                                }
                            }
                        } catch (error) {
                            presentSessionActionOutcome(error, outboundAccountLifetime);
                        } finally {
                            if (composerPresentationMountedRef.current) setIsComposerSending(false);
                        }
                        return;
                    }
                    if (sendOptions?.sendNextQueued) {
                        const message = pendingMessages[0];
                        if (waitingPlan || !canChooseComposerSendActions || activePendingEdit || composerMessage.trim()
                            || selectComposerAttachmentDrafts(getAttachmentDraftsSnapshot(), readAttachmentReferences()).length > 0
                            || hasIncludedReviewCommentDrafts || !message || !canUseDirectPendingDeliveryActions(message, undefined, session)
                            || (sendOptions.deliveryIntent !== 'agent_queue' && sendOptions.deliveryIntent !== 'interrupt')) return;
                        setIsComposerSending(true);
                        try {
                            await sendPendingMessageWithIntent({ sessionId, serverId: sessionRouteServerId ?? undefined,
                                // Decided at press time against the live row, not the shell Session.
                                session: storage.getState().sessions[sessionId] ?? session, message,
                                executor: actionExecutor, expectedAccountId: outboundAccountLifetime.scope.accountId,
                                deliveryIntent: sendOptions.deliveryIntent === 'interrupt' ? 'interrupt_and_send' : 'steer_now',
                                isCurrent: () => outboundAccountLifetime.isCurrent(),
                            });
                        } finally { if (outboundAccountLifetime.isCurrent()) setIsComposerSending(false); }
                        return;
                    }
                    if (activePendingEdit) {
                        const pendingAccountLifetime = activePendingEdit.accountLifetime;
                        const pendingComposerSnapshot = readPendingMessageComposerSnapshot(activePendingEdit);
                        const queued = pendingMessages.find(message =>
                            message.id === activePendingEdit.pendingId || message.localId === activePendingEdit.pendingId);
                        const heldAttachmentDraftIds = readSessionAttachmentDescriptorsV1(readObjectRecord(queued?.rawRecord)?.meta)
                            .flatMap(attachment => attachment.id ? [attachment.id] : []);
                        setIsComposerSending(true);
                        try {
                                let acceptedReplacementLocalId: string | null = null;
                                let acceptedPreparedAttachments: readonly ComposerAttachmentInputV1[] | null = null;
                                let postAcceptanceError: unknown = null;
                                let editFailureMessage = t('session.pendingMessages.errors.updateFailed');
                                const result = await submitComposerSnapshot({
                                    snapshot: pendingComposerSnapshot,
                                    heldAttachmentDraftIds,
                                    signal: callerSignal,
                                    route: {
                                        kind: 'pendingMessage',
                                        ref: {
                                            kind: 'pendingMessage',
                                            sessionId,
                                            localId: activePendingEdit.localId,
                                        },
                                        readCurrentExecutionTarget: () => (
                                            callerSignal.aborted
                                                ? null
                                                : { serverId: sessionRouteServerId, machineId }
                                        ),
                                        admit: async (snapshot) => {
                                            const isStructuredInputCurrent = (): boolean => {
                                                if (callerSignal.aborted) return false;
                                                const currentEdit = pendingMessageEditRef.current;
                                                return currentEdit !== null
                                                    && currentEdit.pendingId === activePendingEdit.pendingId
                                                    && currentEdit.localId === activePendingEdit.localId
                                                    && isPendingMessageEditAccountCurrent(activePendingEdit)
                                                    && isPendingMessageComposerSubmissionSnapshotCurrent(currentEdit, pendingComposerSnapshot);
                                            };
                                            if (snapshot.ref.kind !== 'pendingMessage' || !isStructuredInputCurrent()) {
                                                return { status: 'rejected' };
                                            }
                                            const candidate = preparePendingComposerAdmissionCandidate(
                                                activePendingEdit,
                                                snapshot,
                                            );
                                            if (!isStructuredInputCurrent()) {
                                                return { status: 'rejected' };
                                            }
                                            const rawStructuredInput = RawIngressStructuredInputV1Schema.parse({
                                                v: 1,
                                                mentions: snapshot.references,
                                                composerAttachments: candidate.attachments,
                                            });
                                            const edited = await executePendingMessageEditWithActionApproval({
                                                input: {
                                                    sessionId, localId: activePendingEdit.localId,
                                                    text: snapshot.text, structuredInput: rawStructuredInput,
                                                    ...(candidate.replacementLocalId ? { replacementLocalId: candidate.replacementLocalId } : {}),
                                                },
                                                scope: (pendingAccountLifetime ?? outboundAccountLifetime).scope,
                                                context: {
                                                    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                                                    serverId: sessionRouteServerId, defaultSessionId: sessionId,
                                                    expectedAccountId: (pendingAccountLifetime ?? outboundAccountLifetime).scope.accountId,
                                                },
                                                isCurrent: isStructuredInputCurrent,
                                                registerApproval: pendingRecoveryApproval.requestApproval,
                                                signal: callerSignal,
                                            });
                                            if (edited.status !== 'accepted') {
                                                if (edited.failure) {
                                                    editFailureMessage = edited.failure.errorCode === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE
                                                        ? t('projects.checkouts.outOfReach', { machine: machineName })
                                                        : resolveActionExecutionFailureMessage(edited.failure, editFailureMessage) ?? editFailureMessage;
                                                }
                                                return { status: 'rejected' };
                                            }
                                            acceptedReplacementLocalId = edited.localId === activePendingEdit.localId ? null : edited.localId;
                                            acceptedPreparedAttachments = edited.structuredInput.composerAttachments ?? [];
                                            if (edited.settlement === 'failed') postAcceptanceError = new Error(t('session.pendingMessages.errors.updateFailed'));
                                            return { status: 'accepted' };
                                        },
                                    },
                                    clearAcceptedSnapshot: (snapshot) => {
                                        const currentEdit = pendingMessageEditRef.current;
                                        if (!currentEdit || currentEdit.pendingId !== activePendingEdit.pendingId) return false;
                                        if (pendingAccountLifetime && !pendingAccountLifetime.isCurrent()) return false;
                                        if (isPendingMessageComposerSubmissionSnapshotCurrent(currentEdit, snapshot)) {
                                            pendingMessageEditRef.current = null;
                                            pendingComposerDocumentOwnerRef.current = null;
                                            setPendingMessageEdit(null);
                                            clearPendingMessageEditDrainHold(currentEdit);
                                            return true;
                                        }
                                        if (acceptedReplacementLocalId && acceptedPreparedAttachments) {
                                            // The successor row is a new document owner, so the
                                            // edit state publishes ITS canonical snapshot; carrying
                                            // the retired owner's revision across would make the
                                            // presentation revision, the submission currentness
                                            // compare and the owner's own CAS disagree.
                                            const successor = derivePendingMessageComposerSuccessorEditState({
                                                current: currentEdit,
                                                sessionId,
                                                successorLocalId: acceptedReplacementLocalId,
                                                admitted: {
                                                    text: snapshot.text,
                                                    mentions: composerStructuredMentionsFromReferences({
                                                        references: snapshot.references,
                                                        existing: currentEdit.admittedDocument.mentions,
                                                    }),
                                                    attachments: acceptedPreparedAttachments,
                                                },
                                                readMountedEditLocalId: () => pendingMessageEditRef.current?.localId ?? null,
                                            });
                                            const nextEdit = successor.edit;
                                            pendingComposerDocumentOwnerRef.current = successor.owner;
                                            pendingMessageEditRef.current = nextEdit;
                                            setPendingMessageEdit(nextEdit);
                                            notifyComposerPresentationTargetChanged({
                                                kind: 'pendingMessage',
                                                sessionId,
                                                localId: nextEdit.localId,
                                            });
                                        }
                                        return false;
                                    },
                                });
                                if (result.status === 'blocked' && result.missingAttachmentReferenceIds?.length) {
                                    presentComposerSubmissionBlockedAlert(result);
                                } else if (result.status === 'blocked') {
                                    Modal.alert(
                                        t('common.error'),
                                        result.reason === 'mediaContentUnavailable'
                                            ? t('common.unavailable')
                                            : tLoose('session.pendingMessages.errors.editStructuredInputUnsupported'),
                                    );
                                } else if (result.status === 'rejected') {
                                    Modal.alert(t('common.error'), editFailureMessage);
                                } else if (postAcceptanceError) {
                                    Modal.alert(
                                        t('common.error'),
                                        postAcceptanceError instanceof Error
                                            ? postAcceptanceError.message
                                            : t('session.pendingMessages.errors.updateFailed'),
                                    );
                                }
                        } catch (e) {
                            Modal.alert(t('common.error'), e instanceof Error ? e.message : t('session.pendingMessages.errors.updateFailed'));
                        } finally {
                            setIsComposerSending(false);
                        }
                        return;
                    }

                    pendingModeWrite = waitForPendingComposerSelection(sessionId, outboundAccountLifetime.scope.serverId);
                    if (pendingModeWrite) {
                        setIsComposerSending(true);
                        if (!(await pendingModeWrite) || callerSignal.aborted || !outboundAccountLifetime.isCurrent()) return;
                    }

                    const outstanding = sendOptions?.preserveDraft ? null : readSentDraftAttempt();
                    const retainedPictures = outstanding?.homePictures;
                    const retainedSendInput = outstanding?.homePictureSendInput;
                    if (outstanding && retainedPictures && retainedSendInput) {
                        const semanticDraft = captureComposerSemanticDraftCurrentnessSnapshot();
                        const sourceIds = getAttachmentDraftsSnapshot().map(readAttachmentDraftSourceId);
                        const draftUnchanged = areSessionDraftCurrentnessCapturesEqual(outstanding.currentness, semanticDraft.repositoryCurrentness)
                            && retainedPictures.sourceIds.length === sourceIds.length
                            && retainedPictures.sourceIds.every((sourceId, index) => sourceId === sourceIds[index]);
                        const message: SentMessageAddress = { lifetime: acceptedOutboundAccountLifetime, sessionId, localId: outstanding.localId };
                        setIsComposerSending(true);
                        try {
                            const homePictureSubmission: HomeSessionPictureSubmission = {
                                drafts: [], uploadIds: retainedPictures.uploadIds, retainedSendInput,
                            };
                            const execute = createFrontDoorActionExecute(undefined, {
                                sessionMessageAuthoringInput: () => retainedSendInput,
                                sessionMessageComposerSubmission: {
                                    sourceComposerRef: { kind: 'session', sessionId },
                                    isCurrent: outboundAccountLifetime.isCurrent,
                                    homePictureSubmission,
                                },
                            });
                            const result = await execute(SESSION_MESSAGE_SEND_ACTION_ID_V1, retainedSendInput, {
                                surface: 'ui', signal: callerSignal, serverId: outboundAccountLifetime.scope.serverId,
                                expectedAccountId: outboundAccountLifetime.scope.accountId, actionRequestId: outstanding.localId,
                            });
                            if (callerSignal.aborted || !outboundAccountLifetime.isCurrent()) return;
                            const admission = result.ok ? readSessionComposerMessageAdmission(result.result) : null;
                            const accepted = admission?.kind === 'accepted' && admission.receipt.localId === outstanding.localId
                                ? admission.receipt : null;
                            if (accepted || selectCanonicalOutboundHandoffForLocalId(storage.getState(), sessionId, outstanding.localId) !== 'absent') {
                                settleSentMessageRow(message, true);
                                if (draftUnchanged) {
                                    submissionResult = { ok: true, result: accepted ?? { status: 'alreadyAccepted', localId: outstanding.localId } };
                                    if (clearSemanticDraftValuesAfterOutboundHandoff(semanticDraft).textCleared) clearTransientInputState();
                                    trackMessageSent();
                                    requestMountedTranscriptFollow();
                                }
                                await clearAcceptedSessionMessageDraftAttempt(message);
                                if (draftUnchanged || callerSignal.aborted || !outboundAccountLifetime.isCurrent()) return;
                            } else {
                                // Transport releases staged IDs only when it can settle this attempt.
                                const refused = homePictureSubmission.uploadIds === undefined;
                                if (refused && clearSessionMessagingDraftMutationAttempt({ scope: outboundAccountLifetime.scope,
                                    sessionId, localId: outstanding.localId })) {
                                    await flushSessionDraftLocally({ scope: outboundAccountLifetime.scope, address: outstanding.currentness.address });
                                    settleSentMessageRow(message, false);
                                }
                                if (!refused || draftUnchanged) {
                                    const errorCode = !result.ok ? result.errorCode : admission?.kind === 'unaccepted' ? admission.code : 'invalid_action_output';
                                    const errorMessage = !result.ok ? result.error : errorCode;
                                    submissionResult = result.ok ? { ok: false, errorCode, error: errorMessage } : result;
                                    presentDeliveryRefusal({ type: 'send_failed', persistence: 'none', errorCode, errorMessage,
                                        ...(!result.ok ? { failureCause: result.failureCause, details: result.details, requestId: result.requestId }
                                            : { details: admission?.receipt }),
                                        wake: { attempted: false, state: 'not_needed' } }, message, composerMessage, true);
                                    return;
                                }
                            }
                        } catch (error) {
                            presentSessionActionOutcome(error, outboundAccountLifetime);
                            return;
                        } finally {
                            if (composerPresentationMountedRef.current) setIsComposerSending(false);
                        }
                    }

                    // Resolve the cleaned authoring text before combining a main message with a permission decision.
                    const draftForResolution = readSessionComposerSubmissionSnapshot(composerMessage);
                    const attachmentsForResolution = selectComposerAttachmentDrafts(getAttachmentDraftsSnapshot(), draftForResolution.references);
                    const composerForResolution = prepareComposerSubmissionSnapshot(
                        draftForResolution, homePicturesAvailable ? [] : attachmentsForResolution.map(draft => draft.id),
                    );
                    const messageForResolution = composerForResolution.text;
                    const noAttachmentsOrReview = attachmentsForResolution.length === 0
                        && composerForResolution.attachments.length === 0 && !hasIncludedReviewCommentDrafts;
                    const bypassResolution = sendOptions?.resetStart || (sendOptions?.composerAttachmentsOverride?.length ?? 0) > 0
                        || recipientState.scmDiffSummaryDiscussion
                        || (!messageForResolution.trim() && armedContinuationTarget === null && armedRouteContinuation !== null
                            && noAttachmentsOrReview);
                    const invocationScope = bypassResolution ? null
                        : selectActiveServerAccountScopeForServer(getActiveServerAccountScope(), sessionRouteServerId);
                    const invocationCatalog = invocationScope && canInvokePromptTemplate(messageForResolution)
                        ? await readCurrentPromptLibraryCatalogValue(invocationScope, 'invocations') : null;
                    if (callerSignal.aborted || (invocationScope && !areServerAccountScopesEqual(invocationScope, getActiveServerAccountScope()))) return;
                    const resolved = bypassResolution ? null : resolveComposerInput({
                        input: messageForResolution,
                        allowPlanFirst: !readSessionComposerMessageIntent(composerForResolution,
                            sendOptions?.sessionMessage ?? recipientState.sessionMessage ?? undefined),
                        emptyInputFallback: armedContinuationTarget !== null && noAttachmentsOrReview
                            ? t('common.continue') : undefined,
                        promptInvocationsV1: invocationCatalog?.status === 'ready' && !invocationCatalog.stale
                            ? invocationCatalog.value : null,
                    });
                    if (resolved?.kind === 'noop') return;
                    if (resolved && requestedRedirectTargets && sendsSessionComposerMessage(resolved)) {
                        if (!canRedirectPermission || requestedRedirectTargets.length === 0) return;
                        const address = normalizeSessionAddress(transcriptSource.serverId ?? sessionRouteServerId, sessionId);
                        const waitingTargets = address ? requestedRedirectTargets.filter(target =>
                            !wasLastSessionPendingAnswer(address, target.requestId, target.turnId, target.requestCreatedAt)) : requestedRedirectTargets;
                        redirectTargets = waitingTargets.length > 0 ? waitingTargets : undefined;
                    }

                    // The kept, unchanged first message goes out under its original id, exactly as its notice's Send again.
                    const uneditedFirstTurn = redirectTargets || (resolved !== null && resolved.kind !== 'send')
                        || sendOptions?.resetStart || sendOptions?.preserveDraft || recipientState.recipient
                        || recipientState.sessionMessage || recipientState.scmDiffSummaryDiscussion || hasIncludedReviewCommentDrafts
                        || attachmentsForResolution.length > 0 ? null
                        : findUneditedFirstTurn(storage.getState().sessionPending[sessionId]?.messages ?? [],
                            outboundAccountLifetime.scope, composerMessage);
                    if (uneditedFirstTurn) {
                        const { references, attachments } = readSessionComposerSubmissionSnapshot(composerMessage);
                        if (references.length === 0 && attachments.length === 0) {
                            setIsComposerSending(true);
                            try {
                                await resendNewSessionFirstTurn({ sessionId, scope: outboundAccountLifetime.scope,
                                    localId: uneditedFirstTurn.localId, executor: actionExecutor });
                            } finally { if (outboundAccountLifetime.isCurrent()) setIsComposerSending(false); }
                            return;
                        }
                    }
                    const sendComposerText = async (
                        messageToSend: string,
                        composerTextBeforeSend: string,
                        sendIntent?: AgentInputSendOptions,
                    ) => {
                        const resetStart = sendIntent?.resetStart;
                        if (resetStart && (recipientState.recipient || recipientState.scmDiffSummaryDiscussion)) {
                            Modal.alert(t('common.error'), t('usage.board.plans.resetStartFailed'));
                            return;
                        }
                        const configuredMode = storage.getState().settings.sessionMessageSendMode;
                        const busySteerSendPolicy = storage.getState().settings.sessionBusySteerSendPolicy;
                        const sessionInactiveResumePolicy = storage.getState().settings.sessionInactiveResumePolicy;
                        const nonSteerableSendPrompt = storage.getState().settings.sessionNonSteerableSendPrompt;
                        const submittedPermissionMode = sendIntent?.preserveDraft ? null : readSessionNextPromptPermissionModeFromDraft(
                            getCurrentSessionDraftSnapshot()?.document,
                        );
                        const permissionModeApplyTiming = submittedPermissionMode !== null || storage.getState().settings.sessionPermissionModeApplyTiming === 'next_prompt'
                            ? 'next_prompt' as const
                            : 'current_turn' as const;
                        const forceImmediateSend = sendIntent?.forceImmediate === true;
                        const explicitSubmitMode = !forceImmediateSend ? sendIntent?.deliveryIntent : undefined;

                        // Capture all semantic fields before an asynchronous send-choice prompt.
                        // The canonical draft owner later clears only this exact value/revision snapshot.
                        const semanticDraftSnapshot = captureComposerSemanticDraftCurrentnessSnapshot();
                        const clearSubmittedDraft = (options?: Parameters<typeof clearSemanticDraftValuesAfterOutboundHandoff>[1]): ComposerSemanticDraftClearResult =>
                            sendIntent?.preserveDraft ? { clearedFieldIds: [], textCleared: false }
                                : clearSemanticDraftValuesAfterOutboundHandoff(semanticDraftSnapshot, options);
                        const sourceComposerSubmissionSnapshot = readSessionComposerSubmissionSnapshot(composerTextBeforeSend);
                        const submittedAttachmentDrafts = sendIntent?.preserveDraft
                            || (sourceComposerSubmissionSnapshot.references.length === 0
                                && attachmentDraftManager.hasSettledEmptyDrafts())
                            ? []
                            : await attachmentDraftManager.prepareDraftsForSubmit(sourceComposerSubmissionSnapshot.references);
                        if (submittedAttachmentDrafts.length > 0 && !attachmentsUploadsAvailable) {
                            if (!redirectTargets) {
                                Modal.alert(t('common.error'), describeSessionUploadFailure(
                                    classifyTransferFailure({ errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE }),
                                    { serverId: sessionRouteServerId, sessionId },
                                ));
                            }
                            return;
                        }
                        const submittedSnapshot = sendIntent?.preserveDraft
                            ? { ...sourceComposerSubmissionSnapshot, text: messageToSend, references: [], attachments: [] }
                            : sourceComposerSubmissionSnapshot;
                        const hasHomePictureDrafts = homePicturesAvailable && submittedAttachmentDrafts.length > 0;
                        const localAttachmentReferenceIds = hasHomePictureDrafts ? [] : submittedAttachmentDrafts.map(draft => draft.id);
                        const composerSubmissionSnapshot = prepareComposerSubmissionSnapshot(submittedSnapshot, localAttachmentReferenceIds);
                        if (messageToSend === sourceComposerSubmissionSnapshot.text) messageToSend = composerSubmissionSnapshot.text;
                        const additionalMessage = messageToSend;
                        const trimmedText = messageToSend.trim();
                        const overrideComposerAttachments = sendIntent?.composerAttachmentsOverride;
                        const composerAttachmentsForSubmit = overrideComposerAttachments
                            ?? (sendIntent?.preserveDraft ? [] : (semanticDraftSnapshot.values['structuredInput.composerAttachments'] ?? []));
                        const hasComposerAttachments = composerAttachmentsForSubmit.length > 0;
                        const scmDiscussion = recipientState.scmDiffSummaryDiscussion;
                        if (scmDiscussion) {
                            // A pending seeded conversation has no Run recipient yet. Its first
                            // message belongs to saved-result admission and can never fall through
                            // to the parent Agent, including slash-command text.
                            if (!trimmedText) return;
                            if (hasComposerAttachments || composerSubmissionSnapshot.references.length > 0
                                || submittedAttachmentDrafts.length > 0 || hasIncludedReviewCommentDrafts) {
                                Modal.alert(t('common.error'), t('session.participants.unsupportedAttachmentsOrReviewComments'));
                                return;
                            }
                            if (!outboundAccountLifetime.isCurrent()) return;
                            const operations = createScmDiffSummaryResultOperations({
                                sessionId, serverId: sessionRouteServerId,
                                accountId: outboundAccountLifetime.scope.accountId,
                                shouldContinue: outboundAccountLifetime.isCurrent,
                                composerDraft: outboundAccountLifetime,
                            });
                            setIsComposerSending(true);
                            try {
                                const response = await operations.discuss({ ...scmDiscussion, message: messageToSend });
                                if (!response.success) {
                                    if (outboundAccountLifetime.isCurrent()) Modal.alert(t('common.error'), response.error);
                                    return;
                                }
                                if (!acceptedOutboundAccountLifetime.isCurrent()) return;
                                const scopeKey = serverAccountScopeKeySuffix(outboundAccountLifetime.scope);
                                for (const entry of Object.values(getScmDiffSummaryState().entriesByKey)) {
                                    if (entry.scopeKey === scopeKey && entry.sessionId === sessionId
                                        && (entry.latestOutput?.resultId ?? entry.finalSummary?.output.resultId) === response.result.resultId) {
                                        applySavedScmDiffSummaryResult(entry.key, response.result);
                                    }
                                }
                                clearSubmittedDraft();
                                trackMessageSent();
                                requestMountedTranscriptFollow();
                            } finally {
                                if (composerPresentationMountedRef.current) setIsComposerSending(false);
                            }
                            return;
                        }
                        const shouldUseComposerSubmissionCoordinator = !sendIntent?.preserveDraft && !overrideComposerAttachments && (
                            composerSubmissionSnapshot.text.trim().length > 0
                            || composerSubmissionSnapshot.references.length > 0
                            || composerSubmissionSnapshot.attachments.length > 0
                        );
                        const buildDetachedComposerSubmissionMetaOverrides = (
                            snapshot: ComposerSubmissionSnapshot,
                        ): Record<string, unknown> | undefined => {
                            const snapshotMetaOverrides = buildStructuredInputMetaOverrides({
                                mentions: composerStructuredMentionsFromReferences({
                                    references: snapshot.references,
                                    existing: semanticDraftSnapshot.values['structuredInput.mentions'] ?? [],
                                }),
                                text: snapshot.text,
                                ...(snapshot.attachments.length > 0
                                    ? { composerAttachments: snapshot.attachments.map(composerAttachmentViewToDraft) }
                                    : {}),
                                ...(semanticDraftSnapshot.values['structuredInput.sessionDiscussionSelectionSourceV1']
                                    ? {
                                        sessionDiscussionSelectionSourceV1:
                                            semanticDraftSnapshot.values['structuredInput.sessionDiscussionSelectionSourceV1'],
                                    }
                                    : {}),
                            });
                            const {
                                // The exact document snapshot owns generic references and attachments.
                                // Do not retain an AgentInput envelope captured from a newer live edit.
                                happierStructuredInputV1: _liveComposerSemanticMeta,
                                ...preservedSendIntentMetaOverrides
                            } = sendIntent?.structuredInputMetaOverrides ?? {};
                            return mergeMessageMetaOverrides(
                                Object.keys(preservedSendIntentMetaOverrides).length > 0
                                    ? preservedSendIntentMetaOverrides
                                    : undefined,
                                {
                                    ...(Object.keys(snapshotMetaOverrides).length > 0 ? snapshotMetaOverrides : {}),
                                    [COMPOSER_SOURCE_REF_PRIVATE_META_FIELD_V1]: snapshot.ref,
                                },
                            );
                        };
                        const structuredInputMetaOverrides = shouldUseComposerSubmissionCoordinator || hasHomePictureDrafts
                            ? buildDetachedComposerSubmissionMetaOverrides(composerSubmissionSnapshot)
                            : mergeMessageMetaOverrides(
                                sendIntent?.structuredInputMetaOverrides,
                                hasComposerAttachments
                                    ? buildStructuredInputMetaOverrides({ composerAttachments: composerAttachmentsForSubmit })
                                    : undefined,
                            );

                        const shouldSendReviewComments = !sendIntent?.preserveDraft && hasIncludedReviewCommentDrafts;
                        const hasAttachments = submittedAttachmentDrafts.length > 0;
                        const participantRecipient = recipientState.recipient;
                        const sessionMessaging = readSessionComposerMessageIntent(composerSubmissionSnapshot,
                            sendIntent?.sessionMessage ?? recipientState.sessionMessage ?? undefined);
                        if (sessionMessaging) {
                            if (redirectTargets) return;
                            const attachmentDelivery = sessionComposerMessageAttachmentDelivery(sessionMessaging);
                            if (resetStart || (sendIntent?.preserveDraft && attachmentDelivery === 'draft')
                                || (attachmentDelivery === null && (hasAttachments || hasIncludedReviewCommentDrafts))) {
                                Modal.alert(t('common.error'), t('common.unavailable'));
                                return;
                            }
                            const attachmentSelectionSummary = formatAttachmentSelectionSummary(submittedAttachmentDrafts.map(draft => describeAttachmentUploadSource(draft.source)));
                            const browserContextMeta = mergeBrowserContextMessageMetaOverrides({
                                state: submittedBrowserContext, metaOverrides: structuredInputMetaOverrides,
                            });
                            if (!browserContextMeta.ok) {
                                Modal.alert(t('common.error'), t('browserContext.composer.contextUnavailable'));
                                return;
                            }
                            const rawStructuredInput = sanitizeSessionUserMessageSendMeta(browserContextMeta.metaOverrides ?? {}, {
                                text: composerSubmissionSnapshot.text,
                            })[HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1];
                            const baseStructuredInput = rawStructuredInput === undefined ? undefined
                                : RawIngressStructuredInputV1Schema.parse(rawStructuredInput);
                            const resolvedReviewDrafts = shouldSendReviewComments
                                ? await resolveReviewCommentDraftAnchorsForPrompt({ drafts: includedReviewCommentDrafts, reviewScope, signal: callerSignal })
                                : null;
                            const structuredInput = resolvedReviewDrafts || hasAttachments ? {
                                v: 1 as const,
                                ...baseStructuredInput,
                                ...(resolvedReviewDrafts ? { reviewComments: buildReviewCommentsV1MetaPayload({ sessionId, drafts: resolvedReviewDrafts }) } : {}),
                                ...(hasAttachments ? { sessionAttachments: [] } : {}),
                            } : baseStructuredInput;
                            const outboundMessage = resolvedReviewDrafts ? buildReviewCommentsOutboundMessage({
                                sessionId, drafts: resolvedReviewDrafts, additionalMessage: composerSubmissionSnapshot.text,
                            }).text : composerSubmissionSnapshot.text;
                            const reviewedMessage = attachmentSelectionSummary ? [outboundMessage.trim(), attachmentSelectionSummary].filter(Boolean).join('\n\n') : outboundMessage;
                            if (attachmentDelivery === null && structuredInput && hasRawStructuredInputSemanticContentV1({
                                happierStructuredInputV1: structuredInput,
                            })) {
                                Modal.alert(t('common.error'), t('common.unavailable'));
                                return;
                            }
                            const transient = captureComposerTransientInputStateForOutboundHandoff({
                                captureTransientInputState: inputComposerPersistence.captureTransientInputState,
                                clearTransientInputState: inputComposerPersistence.clearTransientInputState,
                                restoreTransientInputState: inputComposerPersistence.restoreTransientInputState,
                            });
                            setIsComposerSending(true);
                            try {
                                const attempt = sessionMessaging.kind === 'post_update' || sendIntent?.preserveDraft
                                    ? null : getOrCreateSessionMessagingDraftMutationAttempt({
                                    scope: outboundAccountLifetime.scope, sessionId,
                                    currentness: semanticDraftSnapshot.repositoryCurrentness, intent: sessionMessaging,
                                });
                                const messageLocalId = sessionMessaging.kind === 'post_update' ? null
                                    : sendIntent?.preserveDraft ? randomUUID() : attempt?.localId;
                                if (sessionMessaging.kind !== 'post_update' && !messageLocalId) return;
                                if (attempt) await saveSessionDraftsForSend({ scope: outboundAccountLifetime.scope });
                                if (!outboundAccountLifetime.isCurrent() || callerSignal.aborted) return;
                                await submitComposerSnapshot({
                                    snapshot: submittedSnapshot,
                                    attachmentDraftIds: submittedAttachmentDrafts.map(draft => draft.id),
                                    // The Session presentation owns Send/Ask across catalog refreshes and picker changes.
                                    signal: callerSignal,
                                    additionalSendableContent: hasAttachments || hasComposerAttachments || shouldSendReviewComments,
                                    route: { kind: 'session', ref: { kind: 'session', sessionId },
                                        readCurrentExecutionTarget: () => callerSignal.aborted
                                            ? null : { serverId: sessionRouteServerId, machineId },
                                        admit: async (snapshot, handoff) => {
                                            if (!outboundAccountLifetime.isCurrent() || callerSignal.aborted) {
                                                return { status: 'rejected' };
                                            }
                                            const captured = messageLocalId ? await captureSessionComposerMessageAttachments({
                                                structuredInput, sourceComposerRef: snapshot.ref, messageLocalId,
                                                signal: callerSignal, isCurrent: outboundAccountLifetime.isCurrent,
                                            }) : null;
                                            if (messageLocalId && !captured) {
                                                submissionResult = {
                                                    ok: false,
                                                    errorCode: 'session_input_target_unavailable',
                                                    error: t('errors.failedToSendMessage'),
                                                };
                                                if (outboundAccountLifetime.isCurrent() && !callerSignal.aborted) {
                                                    if (sessionMessaging.kind === 'ask_new_session') {
                                                        setModelAskFailure({
                                                            sessionId,
                                                            scopeKey: serverAccountScopeKeySuffix(outboundAccountLifetime.scope),
                                                            intentSignature: JSON.stringify(sessionMessaging),
                                                            message: t('errors.failedToSendMessage'),
                                                        });
                                                    } else {
                                                        Modal.alert(t('common.error'), t('errors.failedToSendMessage'));
                                                    }
                                                }
                                                return { status: 'rejected' };
                                            }
                                            try {
                                            const targetedExecute = hasAttachments || captured?.structuredInput?.composerAttachments?.length
                                                ? createSessionDraftMessageExecute({
                                                    sessionTarget: { ...outboundAccountLifetime.scope, sessionId },
                                                    sourceComposerRef: snapshot.ref, isCurrent: outboundAccountLifetime.isCurrent,
                                                    drafts: hasAttachments ? submittedAttachmentDrafts : [], config: attachmentsUploadConfig,
                                                    originalMessage: outboundMessage, signal: callerSignal,
                                                }) : createFrontDoorActionExecute(actionExecutor);
                                            const result = sessionMessaging.kind === 'post_update'
                                                ? await createFrontDoorActionExecute(actionExecutor)('session.update.post', { summary: snapshot.text }, {
                                                    surface: 'ui', defaultSessionId: sessionId, serverId: sessionRouteServerId,
                                                    expectedAccountId: outboundAccountLifetime.scope.accountId, signal: callerSignal,
                                                })
                                                : await submitSessionComposerMessagingAction({ execute: targetedExecute,
                                                    scope: outboundAccountLifetime.scope, sessionId, localId: messageLocalId!,
                                                    preserveDraft: sendIntent?.preserveDraft,
                                                    text: snapshot.text, intent: sessionMessaging,
                                                    isCurrent: () => outboundAccountLifetime.isCurrent() && !callerSignal.aborted,
                                                    isAccountCurrent: acceptedOutboundAccountLifetime.isCurrent,
                                                    actionInput: {
                                                    ...(sessionMessaging.kind !== 'ask_new_session' ? { sessionId: sessionMessaging.target } : {}), message: reviewedMessage,
                                                    localId: messageLocalId,
                                                    requestedAction: { v: 1, kind: 'send_now' },
                                                    ...(submittedPermissionMode ? { permissionModeOverride: submittedPermissionMode } : {}),
                                                    ...(captured?.structuredInput ? { structuredInput: captured.structuredInput } : {}),
                                                    ...(sessionMessaging.kind === 'ask' ? {
                                                        reply: sessionMessaging.reply ?? 'return',
                                                        ...((sessionMessaging.reply ?? 'return') === 'return' ? { returnToSessionId: sessionId } : {}),
                                                        ...(sessionMessaging.timeoutSeconds ? { timeoutSeconds: sessionMessaging.timeoutSeconds } : {}),
                                                    } : { reply: 'none' }),
                                                }, context: { surface: 'ui', defaultSessionId: sessionId, serverId: sessionRouteServerId,
                                                    expectedAccountId: outboundAccountLifetime.scope.accountId, signal: callerSignal } });
                                            submissionResult = result;
                                            const outcome = sessionMessaging.kind === 'post_update' ? null : readSessionComposerMessagingOutcome(result);
                                            const admitted = outcome === null
                                                ? result.ok && SessionUpdatePostOutputV1Schema.safeParse(result.result).success
                                                : outcome.kind === 'accepted';
                                            if (!admitted) {
                                                if (!outboundAccountLifetime.isCurrent() || callerSignal.aborted) return { status: 'rejected' };
                                                // The draft and its retry identity stay; say what actually happened.
                                                if (sessionMessaging.kind === 'ask_new_session' && outcome?.kind !== 'approval_pending') {
                                                    setModelAskFailure({ sessionId, scopeKey: serverAccountScopeKeySuffix(outboundAccountLifetime.scope),
                                                        intentSignature: JSON.stringify(sessionMessaging),
                                                        message: (outcome?.kind === 'unaccepted' ? outcome.error : !result.ok ? result.error : null) ?? t('errors.failedToSendMessage') });
                                                } else if (outcome?.kind === 'partial') {
                                                    alertComposerActionResultFailure(result, undefined, (_title, reason, buttons) => {
                                                        const counts = t('session.participants.talk.partialBody', { accepted: outcome.accepted, total: outcome.total });
                                                        Modal.alert(t('session.participants.talk.partialTitle'), reason ? `${counts}\n${reason}` : counts, buttons);
                                                    });
                                                } else if (outcome?.kind === 'approval_pending') {
                                                    Modal.alert(t('session.participants.talk.approvalTitle'), t('session.participants.talk.approvalBody'));
                                                } else {
                                                    alertComposerActionResultFailure(result);
                                                }
                                                return { status: 'rejected' };
                                            }
                                            if (!acceptedOutboundAccountLifetime.isCurrent()) return { status: 'rejected' };
                                            setModelAskFailure(null);
                                            handoff.accept();
                                            if (attempt) clearSessionMessagingDraftMutationAttempt({ scope: outboundAccountLifetime.scope,
                                                sessionId, localId: attempt.localId });
                                            trackMessageSent();
                                            requestMountedTranscriptFollow();
                                            return { status: 'accepted' };
                                            } finally { await observeComposerSubmissionCleanup(captured?.releaseSnapshots); }
                                        },
                                    },
                                    clearAcceptedSnapshot: (acceptedSnapshot) => {
                                        if (sendIntent?.preserveDraft || !acceptedOutboundAccountLifetime.isCurrent()) return false;
                                        clearSubmittedBrowserContext();
                                        const cleared = clearSubmittedDraft({
                                            repositoryFieldIds: sessionMessaging.kind !== 'post_update' && submittedPermissionMode !== null
                                                ? ['extensions.happier.nextPromptPermissionModeV1'] : [],
                                        });
                                        if (cleared.clearedFieldIds.includes('structuredInput.composerAttachments')) {
                                            for (const released of readReleasedComposerStagedMediaHandles({
                                                composer: acceptedSnapshot.ref,
                                                previous: acceptedSnapshot.attachments,
                                                next: [],
                                            })) {
                                                releaseComposerStagedMedia(released.handle, released.claimant);
                                            }
                                        }
                                        if (composerPresentationMountedRef.current && cleared.textCleared) transient.clearTransientInputState();
                                        if (shouldSendReviewComments) clearSentReviewCommentDrafts();
                                        let clearedLegacyAttachments = false;
                                        if (hasAttachments) {
                                            const before = getAttachmentDraftsSnapshot();
                                            const remaining = attachmentDraftManager.removeSubmittedDrafts(submittedAttachmentDrafts);
                                            clearedLegacyAttachments = remaining.length !== before.length;
                                        }
                                        return clearedLegacyAttachments || cleared.textCleared || cleared.clearedFieldIds.length > 0;
                                    },
                                });
                            } finally { if (composerPresentationMountedRef.current) setIsComposerSending(false); }
                            return;
                        }

                        if (unreachableRecipientRefusal.refuse()) return;

                        const outboundBase = shouldSendReviewComments
                            ? { kind: 'review_comments' as const }
                            : { kind: 'plain' as const };
                        const hasOutboundMessage = trimmedText.length > 0 || hasAttachments
                            || hasComposerAttachments || shouldSendReviewComments;
                        // One destination fact for both the attachment and the plain send path.
                        // Recomputing it per branch is how the attachment branch silently kept
                        // addressing the parent Session's Agent.
                        const executionRunRecipient =
                            participantRecipient?.kind === 'execution_run'
                                ? participantRecipient
                                : null;

                        const voiceComposerRouting =
                            outboundBase.kind === 'plain' && !participantRecipient && !hasComposerAttachments
                                ? resolveVoiceSessionComposerRouting({
                                    conversationSessionId: sessionId,
                                    sessionMetadata: ownerMetadata,
                                })
                                : null;

                        const armedContinuationTargetLabel = armedContinuationTarget?.label
                            ?? (armedRouteContinuation ? readArmedRouteContinuationLabel(armedRouteContinuation) : null)
                            ?? '';
                        const retainedTransition = inSessionAgentPicker.armedContinuationSubmission;
                        const retainedTransitionIntent = inSessionAgentPicker.armedContinuationSubmissionIntent;
                        const committedSubmission = armedContinuationDisposition?.send === 'retryCommittedInput'
                            && retainedTransition && retainedTransitionIntent
                            && activeArmedContinuationOutcome?.kind === 'outcome'
                            && activeArmedContinuationOutcome.localId === retainedTransition.localId
                            ? {
                                intent: retainedTransitionIntent,
                                localId: retainedTransition.localId,
                                sameDraft: composerTextBeforeSend === (retainedTransition.currentness?.text ?? retainedTransition.input.text),
                            }
                            : undefined;
                        const resolveSendDestination = (route: SessionComposerSendRoute) =>
                            resolveComposerDestination(route, hasOutboundMessage, committedSubmission);
                        const outboundDestination = resolveSendDestination(
                            executionRunRecipient ? 'executionRun'
                                : voiceComposerRouting?.kind === 'adapter_text' ? 'voiceAdapter' : 'sessionAgent',
                        );
                        if (resetStart && (outboundDestination.kind !== 'sessionAgent'
                            || voiceComposerRouting?.kind === 'adapter_text')) {
                            Modal.alert(t('common.error'), t('usage.board.plans.resetStartFailed'));
                            return;
                        }

                        const lastSend = lastHeldAgentSend.current;
                        const priorAgentSend = outboundDestination.kind === 'sessionAgent'
                            && lastSend?.scopeKey === sessionAccountScopeKey && lastSend.sessionId === sessionId
                            ? lastSend : null;

                        // A model choice that this page's copy of the Session doesn't show yet. A message that named the
                        // copy's model would switch the Session back to it.
                        const newerModelChoice = visibleLocalModelTransitionActionRequired?.status === 'armed'
                            && (outboundDestination.kind === 'sessionAgent' || outboundDestination.kind === 'armedRouteContinuation')
                            && (visibleLocalModelTransitionActionRequired.unanswered
                                || durableModelSelectionIntentUpdatedAt <= visibleLocalModelTransitionActionRequired.intentBaselineUpdatedAt)
                            ? visibleLocalModelTransitionActionRequired : null;
                        const unansweredModelRef = newerModelChoice?.unanswered ? newerModelChoice.requestedSelection : null;
                        const requestedMessageModel = newerModelChoice?.requestedSelection;
                        const messageModelRef = !requestedMessageModel
                            || isTeamCredentialProviderModelPickerValue(requestedMessageModel) || 'source' in requestedMessageModel
                            ? null : requestedMessageModel.providerConnectionId === null
                                ? { source: 'native' as const, agentTargetKey: requestedMessageModel.agentTargetKey, modelId: requestedMessageModel.modelId }
                                : { source: 'account_provider_connection' as const, ...requestedMessageModel };
                        const carriedModelRef = unansweredModelRef && messageModelRef;
                        const withNewerModelChoice = (meta: Record<string, unknown> | null | undefined) => {
                            if (!newerModelChoice) return meta;
                            if (carriedModelRef && modelChoiceRef.current) modelChoiceRef.current.carried = true;
                            return mergeMessageMetaOverrides(meta, messageModelRef
                                ? withSessionMessageModelSelectionV1(null, { v: 2, updatedAt: nowServerMs(), ref: messageModelRef })
                                : { [SESSION_MESSAGE_MODEL_SELECTION_V1_META_KEY]: null });
                        };

                        // Native permission feedback carries the guidance text. Send payloads that also
                        // contain attachments, context, or a staged permission change as messages.
                        if (redirectTargets && trimmedText.length > 0 && !hasAttachments && !hasComposerAttachments
                            && !shouldSendReviewComments && !submittedPermissionMode
                            && !hasBrowserContextComposerAttachments(submittedBrowserContext)
                            && Object.keys(structuredInputMetaOverrides ?? {}).every(key => key === COMPOSER_SOURCE_REF_PRIVATE_META_FIELD_V1)) {
                            for (const target of redirectTargets) {
                                const answer = buildSessionPermissionChoiceActionAnswer(target.choice, trimmedText);
                                if (answer.nativeChoice?.feedback === undefined) continue;
                                nativeFeedback = { target, answer };
                                break;
                            }
                        }
                        // G4 busy-send honesty: when the payload can't steer the active turn, ask the
                        // user (apply & steer / steer without applying / queue / interrupt) before any
                        // composer state is touched. Explicit intents and the 'off' setting skip this, and so does a
                        // message to a Run, which this Session's turn never delivers.
                        const nonSteerablePreflightOpts = {
                            // The busy-send prompt is decided at press time against the live row.
                            session: storage.getState().sessions[sessionId] ?? session,
                            agentId,
                            text: trimmedText,
                            configuredMode,
                            busySteerSendPolicy,
                            permissionModeApplyTiming,
                            nonSteerableSendPrompt,
                            forceImmediate: forceImmediateSend,
                            explicitPendingIntent: explicitSubmitMode === 'server_pending',
                            explicitMode: explicitSubmitMode,
                            structuredInputMetaOverrides: structuredInputMetaOverrides ?? null,
                            agentTargetKey: providerAgentTargetKey,
                            currentRunnerProcessIdentity,
                        };
                        const nonSteerablePlan: NonSteerableSendPlan = nativeFeedback || resetStart || executionRunRecipient || outboundDestination.kind === 'armedAgentContinuation'
                            || outboundDestination.kind === 'armedRouteContinuation'
                            ? { kind: 'proceed' as const }
                            : (resolveNonSteerableSendPlanSync(nonSteerablePreflightOpts)
                                ?? await resolveNonSteerableSendPlan(nonSteerablePreflightOpts));
                        if (!outboundAccountLifetime.isCurrent()) return;
                        if (nonSteerablePlan.kind === 'cancelled') {
                            return;
                        }
                        const nonSteerableExplicitMode = nonSteerablePlan.explicitMode;
                        const applyConfigAndSteer = nonSteerablePlan.applyConfigAndSteer === true;
                        const steerWithoutConfig = nonSteerablePlan.steerWithoutConfig === true;
                        const steerWithoutConfigMetaOverrides = nonSteerablePlan.steerWithoutConfigMetaOverrides ?? null;
                        // A Session-owned Execution Run is an ordinary target of canonical Session
                        // input admission, so files reach it through the parent Session's own
                        // encrypted media path with the same upload, meta and settlement owners as
                        // main input. The refusal below existed because the removed direct
                        // `execution.run.send` route had no attachment or metadata channel of its
                        // own. Agent-team recipients stay parent-runtime participant metadata rather
                        // than independent runtime targets and keep their existing refusal.
                        const participantAcceptsContext = participantRecipient?.kind === 'execution_run';

                        if (
                            participantRecipient
                            && (shouldSendReviewComments || hasAttachments)
                            && !participantAcceptsContext
                        ) {
                            Modal.alert(t('common.error'), t('session.participants.unsupportedAttachmentsOrReviewComments'));
                            return;
                        }

                        // A run target does not consume the parent Session's Agent, so parent
                        // liveness is not a precondition for it. Only a main-Session attachment
                        // send still needs a resumable or active Session.
                        if (!resetStart && hasAttachments && !executionRunRecipient && !isSessionActive && !isResumable) {
                            Modal.alert(t('common.error'), t('session.inactiveNotResumableNoticeTitle'));
                            return;
                        }
                        // The running Session itself receives files, and under "manual" a Send doesn't start it: text and files stay here.
                        if (!resetStart && hasAttachments && outboundDestination.kind === 'sessionAgent' && !isSessionActive
                            && resumeEligibility !== 'unknown' && sessionInactiveResumePolicy === 'manual') {
                            Modal.alert(t('common.error'), t('session.pendingMessages.deliveryBlockedReasons.hostRetiredBeforeDispatch'));
                            return;
                        }

                        const presentRefusedArmedSend = (
                            refused: Extract<SessionComposerSendDestination, { kind: 'refused' }>,
                        ): ComposerSubmissionAdmissionOutcome => {
                            // A refusal is a rejection before any effect: the draft and
                            // the armed row both survive, and the ordinary send is the
                            // retry once the reader has resolved the conflict. It reaches
                            // the same composer banner as every other outcome instead of
                            // a modal the reader has to dismiss before they can act on it.
                            if (refused.reason !== 'unreconciledTransitionOutcome') {
                                setArmedContinuationOutcome({
                                    kind: 'refusal',
                                    scopeKey: sessionAccountScopeKey,
                                    message: refused.reason === 'conflictingDestination'
                                        ? t('session.agentContinuation.transition.conflictingDestination', {
                                            agent: armedContinuationTargetLabel,
                                        })
                                        : refused.reason === 'sourceNotIdle'
                                            // Applying an armed route restarts the running Agent.
                                            ? t('session.agentContinuation.transition.rejected.sourceNotIdle', {
                                                agent: currentAgentLabel,
                                            })
                                            : t('session.agentContinuation.transition.rejected.targetUnavailable', {
                                                agent: armedContinuationTargetLabel,
                                            }),
                                });
                            }
                            // `unreconciledTransitionOutcome` is the banner already on
                            // screen saying the previous outcome is unestablished.
                            // Overwriting it would replace a live fact with a
                            // restatement — but a refused send has to be visible, so a
                            // collapsed banner is re-expanded through the same collapse
                            // owner rather than given a second announcement channel.
                            if (
                                refused.reason === 'unreconciledTransitionOutcome'
                                && agentTransitionOutcomeBanner.collapsed
                            ) {
                                agentTransitionOutcomeBanner.toggle();
                            }
                            return { status: 'rejected' };
                        };
                        // Keep the route armed until the runner admits its first real input.
                        if (!hasOutboundMessage && armedRouteContinuation && !armedContinuationTarget) {
                            if (outboundDestination.kind === 'refused') presentRefusedArmedSend(outboundDestination);
                            return;
                        }

                        if (
                            outboundBase.kind === 'plain'
                            && trimmedText.length === 0
                            && !hasAttachments
                            && !hasComposerAttachments
                        ) {
                            return;
                        }

                        const mergeBrowserContextMetaForSend = (
                            metaOverrides?: Record<string, unknown>,
                            uploadedAttachments?: Parameters<typeof mergeBrowserContextMessageMetaOverrides>[0]['uploadedAttachments'],
                        ): Record<string, unknown> | undefined | null => {
                            const result = mergeBrowserContextMessageMetaOverrides({
                                state: submittedBrowserContext,
                                uploadedAttachments,
                                metaOverrides: submittedPermissionMode
                                    ? { ...metaOverrides, permissionMode: submittedPermissionMode }
                                    : metaOverrides,
                            });
                            if (result.ok) {
                                return result.metaOverrides;
                            }
                            Modal.alert(t('common.error'), t('browserContext.composer.contextUnavailable'));
                            return null;
                        };
                        if (mergeBrowserContextMetaForSend() === null) {
                            return;
                        }

                        const awaitedModelChoice = unansweredModelRef && !carriedModelRef && !nativeFeedback ? modelChoiceRef.current : null;
                        let homeKeepsMessage = false;
                        const ensureReadyForComposerSend = async () => {
                            if (awaitedModelChoice) {
                                if (!redirectTargets && trimmedText) showSentMessage(sentMessage, { text: trimmedText });
                                setModelChoiceHoldsSend(true);
                                const taken = await awaitedModelChoice.taken;
                                if (composerPresentationMountedRef.current) setModelChoiceHoldsSend(false);
                                if (!taken || !outboundAccountLifetime.isCurrent()) return false;
                            }
                            if (isEmbedWindowContext() && outboundDestination.kind === 'sessionAgent' && !isSessionActive && resumeEligibility === 'unknown') {
                                // The owner's computer starts an encrypted chat from the waiting message, so a visitor's message goes straight to Home's queue.
                                homeKeepsMessage = session.encryptionMode !== 'plain';
                                if (!homeKeepsMessage) {
                                    const resumed = await handleResumeSession({ onWaitsForPerson: () => { homeKeepsMessage = true; } });
                                    if (!resumed && !homeKeepsMessage) return false;
                                }
                            }
                            return await externalSessionTakeover.ensureReadyForSend({
                                signal: sessionViewCaller.signal,
                                readPresentation: () => readExternalSessionOperationPresentationFromMetadata(readLatestSessionForSubmit().metadata),
                            });
                        };

                        let releasedAtDraftHandoff = false;
                        const ensureReadyInSendOrder = async () => {
                            // The view checks readiness. The Account owns a send once its draft is held for delivery.
                            if (!resetStart && !await ensureReadyForComposerSend()) return false;
                            if (priorAgentSend) await priorAgentSend.settled;
                            return (releasedAtDraftHandoff ? acceptedOutboundAccountLifetime : outboundAccountLifetime).isCurrent();
                        };

                        const submittedComposerText = composerTextBeforeSend;
                        const sendSnapshot = { sessionId, text: submittedComposerText };
                        let semanticDraftSnapshotAfterHandoffClear: ComposerSemanticDraftCurrentnessSnapshot | null = null;
                        let semanticDraftFieldsClearedAtHandoff: readonly SessionDraftValueFieldId[] = [];
                        const transientInputStateHandoff = captureComposerTransientInputStateForOutboundHandoff({
                            captureTransientInputState: inputComposerPersistence.captureTransientInputState,
                            clearTransientInputState: inputComposerPersistence.clearTransientInputState,
                            restoreTransientInputState: inputComposerPersistence.restoreTransientInputState,
                        });
                        let didClearAtOutboundHandoff = false;
                        let didClearTextAtOutboundHandoff = false;
                        let outboundHandoffLocalId: string | null = null;
                        let didRecordOutboundAccepted = false;
                        const recordOutboundAccepted = (localId = outboundHandoffLocalId, includesBrowserContext = true) => {
                            if (localId) {
                                submissionResult = { ok: true, result: { status: 'accepted', localId } };
                                if (hasUndeliveredFirstMessage) clearUndeliveredFirstMessage({ scope: outboundAccountLifetime.scope,
                                    sessionId, acceptedLocalId: localId });
                            }
                            if (didRecordOutboundAccepted) return;
                            didRecordOutboundAccepted = true;
                            if (embedded === null && composerPresentationMountedRef.current && phoneAskSheet) {
                                phoneAskSheet.sent(phoneComposerDocked);
                            }
                            if (includesBrowserContext) clearSubmittedBrowserContext();
                            redirectDelivered = Boolean(redirectTargets);
                            if (currentPermissionRedirectFailure) setPermissionRedirectFailure(null);
                            trackMessageSent();
                            requestMountedTranscriptFollow();
                        };
                        // The draft's retained Send identity (the one `submitSessionDraft` already uses): a resend of the
                        // same draft rejoins its input instead of creating a second one when an acknowledgement was lost.
                        const directSendAttempt = sendIntent?.preserveDraft || executionRunRecipient
                            || (hasAttachments && !homePicturesAvailable && !hasUndeliveredFirstMessage)
                            || resetStart || outboundDestination.kind === 'armedAgentContinuation' ? null : getOrCreateSessionMessagingDraftMutationAttempt({
                                scope: outboundAccountLifetime.scope, sessionId,
                                currentness: semanticDraftSnapshot.repositoryCurrentness, intent: { kind: 'send', target: sessionId },
                                hasLocalPictureDrafts: hasHomePictureDrafts,
                                ...(hasUndeliveredFirstMessage ? { attachmentSourceIds: submittedAttachmentDrafts.map(readAttachmentDraftSourceId) } : {}),
                            });
                        const sentMessage: SentMessageAddress = {
                            lifetime: acceptedOutboundAccountLifetime, sessionId,
                            localId: outboundDestination.kind === 'armedAgentContinuation' ? outboundDestination.localId
                                : directSendAttempt?.localId ?? randomUUID(),
                            ...(executionRunRecipient ? { recipient: executionRunRecipient } : {}),
                        };
                        let submissionStarted = false;
                        let finishHeldSend: (() => void) | undefined;
                        const clearAfterOutboundHandoff = () => {
                            if (!acceptedOutboundAccountLifetime.isCurrent()) return false;
                            // Composer admission ends at the durable outbound handoff. Runtime
                            // wake and provider delivery continue through their canonical session/Pending
                            // projections and must not keep the submit button in a local sending state.
                            if (!releasedAtDraftHandoff && composerPresentationMountedRef.current) setIsComposerSending(false);
                            settleSentMessageRow(sentMessage, true);
                            const clearResult = clearSubmittedDraft();
                            semanticDraftFieldsClearedAtHandoff = clearResult.clearedFieldIds;
                            didClearTextAtOutboundHandoff = clearResult.textCleared;
                            if (composerPresentationMountedRef.current && clearResult.textCleared) {
                                transientInputStateHandoff.clearTransientInputState();
                            }
                            const didClear = clearResult.textCleared
                                || clearResult.clearedFieldIds.length > 0;
                            if (composerPresentationMountedRef.current && didClear) {
                                semanticDraftSnapshotAfterHandoffClear = captureComposerSemanticDraftCurrentnessSnapshot();
                            }
                            didClearAtOutboundHandoff = didClearAtOutboundHandoff || didClear;
                            finishHeldSend?.();
                            return didClear;
                        };
                        const admitResetStart = async (
                            outbound: Readonly<{ text: string; displayText?: string; metaOverrides?: Record<string, unknown>; localId?: string }>,
                            onAccepted: () => void,
                        ): Promise<ComposerSubmissionAdmissionOutcome> => {
                            if (!resetStart || !outboundAccountLifetime.isCurrent() || callerSignal.aborted) {
                                return { status: 'rejected' };
                            }
                            const cancellation = new AbortController();
                            // An issued reset-start can settle after this view closes. The
                            // Account owns the receipt and the captured draft it may clear.
                            const retirement = acceptedOutboundAccountLifetime.onRetire(() => cancellation.abort());
                            try {
                                submissionStarted = true;
                                const prepared = await sync.preparePendingResetStartInput(sessionId, outbound.text,
                                    outbound.displayText, outbound.metaOverrides, {
                                        serverId: sessionRouteServerId, accountLifetime: outboundAccountLifetime,
                                        localId: outbound.localId,
                                        allowedModels: embedded?.allowedModels ?? null,
                                        allowedPermissionModes: embedded?.permissionModePicker ?? null,
                                    });
                                if (!outboundAccountLifetime.isCurrent() || callerSignal.aborted
                                    || cancellation.signal.aborted) return { status: 'rejected' };
                                const result = await createFrontDoorActionExecute(actionExecutor)('session.pending.resetStart.set', {
                                    sessionId, localId: prepared.localId, reset: resetStart,
                                    initialInput: prepared.initialInput, serverId: sessionRouteServerId,
                                }, {
                                    surface: 'ui', defaultSessionId: sessionId, serverId: sessionRouteServerId,
                                    expectedAccountId: outboundAccountLifetime.scope.accountId, signal: cancellation.signal,
                                });
                                const applied = result.ok ? PendingResetStartSetResultV1Schema.safeParse(result.result) : null;
                                if (applied?.success && applied.data.requestedAction.kind === 'reset_start'
                                    && sameStrictJsonValue(applied.data.requestedAction.reset, resetStart)) {
                                    if (!acceptedOutboundAccountLifetime.isCurrent()) return { status: 'rejected' };
                                    outboundHandoffLocalId = prepared.localId;
                                    onAccepted();
                                    recordOutboundAccepted();
                                    return { status: 'accepted' };
                                }
                                if (!outboundAccountLifetime.isCurrent() || callerSignal.aborted
                                    || cancellation.signal.aborted) return { status: 'rejected' };
                                if (result.ok && ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success) {
                                    Modal.alert(t('usage.board.plans.resetStartTitle'), t('usage.board.plans.waitingApproval'));
                                    return { status: 'rejected' };
                                }
                                Modal.alert(t('common.error'), result.ok ? t('usage.board.plans.resetStartFailed') : usageResetStartFailureMessage(result));
                                return { status: 'rejected' };
                            } catch (error) {
                                if (outboundAccountLifetime.isCurrent() && !callerSignal.aborted
                                    && !cancellation.signal.aborted) {
                                    Modal.alert(t('common.error'), error instanceof Error ? error.message : t('usage.board.plans.resetStartFailed'));
                                }
                                return { status: 'rejected' };
                            } finally {
                                retirement.dispose();
                            }
                        };
                        const startSessionComposerAdmission = (
                            admit: (
                                snapshot: ComposerSubmissionSnapshot,
                                handoff: ComposerSubmissionAdmissionHandoff,
                            ) => Promise<ComposerSubmissionAdmissionOutcome>,
                        ) => {
                            const directHandoff: ComposerSubmissionAdmissionHandoff = {
                                accept: clearAfterOutboundHandoff,
                            };
                            if (!shouldUseComposerSubmissionCoordinator) {
                                return admit(composerSubmissionSnapshot, directHandoff);
                            }
                            return submitComposerSnapshot({
                                snapshot: sourceComposerSubmissionSnapshot,
                                attachmentDraftIds: localAttachmentReferenceIds,
                                ...(hasHomePictureDrafts ? { heldAttachmentDraftIds: submittedAttachmentDrafts.map(draft => draft.id) } : {}),
                                // The Session presentation owns Send across catalog refreshes.
                                signal: callerSignal,
                                route: {
                                    kind: 'session',
                                    ref: { kind: 'session', sessionId },
                                    readCurrentExecutionTarget: () => (
                                        callerSignal.aborted
                                            ? null
                                            : { serverId: sessionRouteServerId, machineId }
                                    ),
                                    admit,
                                },
                                submitted: {
                                    hold: () => {
                                        if (!existingSessionComposerOwner.holdSubmitted(semanticDraftSnapshot.composerCurrentness, sentMessage.localId)) return;
                                        const canShowImmediatePlainSend = outboundDestination.kind === 'sessionAgent'
                                            && !hasAttachments && !hasComposerAttachments && !shouldSendReviewComments
                                            && !resetStart && !awaitedModelChoice
                                            && !hasBrowserContextComposerAttachments(submittedBrowserContext)
                                            && sourceComposerSubmissionSnapshot.references.length === 0
                                            && !semanticDraftSnapshot.values['structuredInput.sessionDiscussionSelectionSourceV1']
                                            && !sendIntent?.structuredInputMetaOverrides
                                            && !redirectTargets && !externalSessionRuntime.takeoverRequired
                                            && !isEmbedWindowContext() && voiceComposerRouting?.kind !== 'adapter_text'
                                            && !participantRecipient && !executionRunRecipient && !nativeFeedback
                                            && trimmedText.length > 0;
                                        const managedWake = sessionMachineRecord?.managedInputRuntime?.wakeState;
                                        if (outboundDestination.kind === 'sessionAgent'
                                            && (isSessionActive || isRuntimeFreshActiveTurn || priorAgentSend || managedWake === 'asleep' || managedWake === 'starting')
                                            && !hasAttachments && !hasComposerAttachments && !shouldSendReviewComments
                                            && !resetStart && !awaitedModelChoice
                                            && !hasBrowserContextComposerAttachments(submittedBrowserContext)) {
                                            if (priorAgentSend || canShowImmediatePlainSend) showSentMessage(sentMessage, { text: trimmedText });
                                            const requestSettled = new Promise<void>(resolve => { finishHeldSend = resolve; });
                                            // Preserve the order even when this message's preflight ends before the prior send.
                                            const heldSend = {
                                                scopeKey: sessionAccountScopeKey,
                                                sessionId,
                                                settled: priorAgentSend ? priorAgentSend.settled.then(() => requestSettled) : requestSettled,
                                            };
                                            lastHeldAgentSend.current = heldSend;
                                            void heldSend.settled.then(() => {
                                                if (lastHeldAgentSend.current === heldSend) lastHeldAgentSend.current = null;
                                            });
                                            releasedAtDraftHandoff = true;
                                            if (pendingModeWrite) {
                                                pendingModeWrite = undefined;
                                                setIsComposerSending(false);
                                            }
                                            releaseAdmissionReservation();
                                        } else if (canShowImmediatePlainSend) {
                                            showSentMessage(sentMessage, { text: trimmedText });
                                        }
                                        if (sessionAccountScope) {
                                            // Send doesn't wait for this device's storage; a failed save shows in the draft's status.
                                            flushSessionDraftLocally({ scope: sessionAccountScope, address: sessionComposerRef }).catch(() => {});
                                        }
                                    },
                                    restore: (errorCode) => returnUnarrivedSend({
                                        message: sentMessage, started: submissionStarted, errorCode,
                                        clear: clearSubmittedDraft,
                                        restore: () => {
                                            existingSessionComposerOwner.restoreSubmitted(semanticDraftSnapshot.composerCurrentness);
                                        },
                                    }),
                                },
                                clearAcceptedSnapshot: (acceptedSnapshot) => {
                                    if (
                                        acceptedSnapshot.ref.kind !== 'session'
                                        || acceptedSnapshot.ref.sessionId !== sessionId
                                        || acceptedSnapshot.revision !== sourceComposerSubmissionSnapshot.revision
                                        || acceptedSnapshot.text !== sourceComposerSubmissionSnapshot.text
                                        || !sameStrictJsonValue(acceptedSnapshot.references, sourceComposerSubmissionSnapshot.references)
                                        || !sameComposerAttachmentViews(acceptedSnapshot.attachments, sourceComposerSubmissionSnapshot.attachments)
                                    ) {
                                        return false;
                                    }
                                    return clearAfterOutboundHandoff();
                                },
                            }).finally(() => finishHeldSend?.());
                        };
                        const presentBlockedSessionComposerSubmission = (
                            result: ComposerSubmissionAdmissionOutcome | ComposerSubmissionResult,
                        ): void => {
                            if (!redirectTargets && result.status === 'rejected' && result.reason?.errorCode) {
                                submissionResult = { ok: false, errorCode: result.reason.errorCode,
                                    error: result.reason.errorMessage ?? result.reason.errorCode };
                            }
                            if (
                                !redirectTargets && result.status === 'blocked'
                                && (result.reason === 'attachmentUnavailable' || result.reason === 'mediaContentUnavailable')
                            ) {
                                presentComposerSubmissionBlockedAlert(result);
                            }
                        };
                        const restoreAfterFailedOutboundHandoff = (attachmentDraftsForRestore?: readonly AttachmentDraft[]) => {
                            const didRestore = restoreComposerAfterFailedOutboundHandoff({
                                snapshot: sendSnapshot,
                                wasClearedAtHandoff: didClearAtOutboundHandoff,
                                isCanonicalOutboundHandoffPresent: () => hasCanonicalOutboundHandoffForLocalId(
                                    sessionId,
                                    outboundHandoffLocalId,
                                ),
                                restoreDraftForSessionIfCurrentValueMatches,
                                restoreDraftText: didClearTextAtOutboundHandoff,
                                restoreTransientInputState: transientInputStateHandoff.restoreTransientInputState,
                                restoreSemanticDraftValuesMatchingClearedSnapshot: () => {
                                    if (!semanticDraftSnapshotAfterHandoffClear) return false;
                                    return restoreSemanticDraftValuesFromSnapshot({
                                        snapshot: semanticDraftSnapshot,
                                        clearedSnapshot: semanticDraftSnapshotAfterHandoffClear,
                                        clearedFieldIds: semanticDraftFieldsClearedAtHandoff,
                                    }).length > 0;
                                },
                            });
                            if (didRestore && attachmentDraftsForRestore) {
                                const restoredIds = new Set(attachmentDraftsForRestore.map(draft => draft.id));
                                const otherDrafts = getAttachmentDraftsSnapshot().filter(draft => !restoredIds.has(draft.id));
                                attachmentDraftManager.replaceDrafts([...otherDrafts, ...attachmentDraftsForRestore]);
                            }
                            return didRestore;
                        };
                        const acceptCanonicalOutboundHandoff = (
                            localId: string | null | undefined,
                            onAdmitted: () => void,
                        ) => {
                            if (!outboundAccountLifetime.isCurrent()
                                || !hasCanonicalOutboundHandoffForLocalId(sessionId, localId ?? null)) {
                                return false;
                            }
                            outboundHandoffLocalId = localId ?? null;
                            onAdmitted();
                            recordOutboundAccepted();
                            return true;
                        };
                        const clearReviewDraftsAfterSubmit = (result: Awaited<ReturnType<typeof submitAppSessionComposerMessage>>, localId: string | undefined) => {
                            // Custody belongs to the Account's accepted submission, even when the phone Ask host
                            // has hidden/frozen its composer before the receipt arrives. Unaccepted drafts stay put.
                            if (shouldSendReviewComments && (result.persistence !== 'none'
                                || hasCanonicalOutboundHandoffForLocalId(sessionId, localId ?? null))) {
                                clearSentReviewCommentDrafts();
                            }
                        };

                        // Destination selection for a true send (section 3.3).
                        //
                        // An ordinary send reaches `submitSessionUserMessage`, the
                        // canonical message owner, and the Session keeps the Agent it
                        // has. When the in-session picker armed another Agent, the very
                        // same submission goes through `session.agentTransition`
                        // instead, which stops the source runtime, commits the target,
                        // and admits this exact localId through that same message owner
                        // on the far side of the cutover. They are alternatives: an
                        // armed send must never quietly reach the current Agent, which
                        // is precisely the failure this decision exists to remove.
                        //
                        // The decision itself lives in
                        // `resolveSessionComposerSendDestination` rather than inline
                        // here, because inline is exactly where it was missing for the
                        // whole program with no test able to see it. This screen keeps
                        // only the routing facts each existing resolver already owns.
                        //
                        // The armed value is produced only behind the
                        // `sessions.agentSwitching` gate, so this inherits that decision
                        // rather than re-deriving it.
                        const dispatchArmedContinuation = async (
                            destination: Extract<
                                SessionComposerSendDestination,
                                { kind: 'armedAgentContinuation' }
                            >,
                            outboundForTransition: Readonly<{
                                text: string;
                                displayText?: string;
                                metaOverrides?: Record<string, unknown>;
                            }>,
                            onAdmitted: () => void,
                        ): Promise<ComposerSubmissionAdmissionOutcome> => {
                            if (!outboundAccountLifetime.isCurrent()) return { status: 'rejected' };
                            const transitionSubmission = {
                                machineId: destination.machineId,
                                serverId: sessionRouteServerId,
                                sessionId,
                                localId: destination.localId,
                                intent: destination.intent,
                                input: {
                                    text: outboundForTransition.text,
                                    ...(outboundForTransition.displayText !== undefined
                                        ? { displayText: outboundForTransition.displayText }
                                        : {}),
                                    meta: {
                                        ...outboundForTransition.metaOverrides,
                                        permissionMode: parsePermissionIntentAlias(
                                            submittedPermissionMode ?? buildLiveSessionAuthoringContext({
                                                session: readLatestSessionForSubmit(),
                                            }).snapshot.permissionMode,
                                        ) ?? 'default',
                                    },
                                },
                                sourceAgentLabel: currentAgentLabel,
                                targetAgentLabel: armedContinuationTargetLabel,
                            };
                            // The arm owns this input before the RPC is allowed to
                            // leave the process. A remount can therefore retry the
                            // same logical transition under its original localId,
                            // and compare-clear only these exact composer values if
                            // canonical custody appears later.
                            const existingSubmission = inSessionAgentPicker.armedContinuationSubmission;
                            const transitionInput = existingSubmission?.localId === destination.localId
                                ? existingSubmission.input
                                : buildArmedAgentContinuationTransitionInput(transitionSubmission);
                            // A retry uses the retained input, not newly authored
                            // composer values. Preparation must precede first custody.
                            const submissionForDispatch = existingSubmission?.localId === destination.localId
                                ? {
                                    ...transitionSubmission,
                                    input: {
                                        text: existingSubmission.input.text,
                                        meta: existingSubmission.input.meta,
                                    },
                                }
                                : transitionSubmission;
                            const prepared = await prepareArmedAgentContinuation(submissionForDispatch, readSessionOwnerMetadataView(storage.getState().sessions[sessionId]), { signal: callerSignal });
                            if (!outboundAccountLifetime.isCurrent() || callerSignal.aborted) return { status: 'rejected' };
                            if (prepared.status === 'refused') {
                                setArmedContinuationOutcome({
                                    kind: 'refusal',
                                    scopeKey: sessionAccountScopeKey,
                                    message: prepared.notice.message,
                                });
                                return { status: 'rejected' };
                            }
                            // A matching localId is not content protection: the
                            // server may reconcile it onto a later payload. A
                            // retry therefore dispatches the first exact nested
                            // input rather than an edited composer projection.
                            if (!outboundAccountLifetime.isCurrent()) return { status: 'rejected' };
                            const issuedSubmission = existingSubmission?.localId === destination.localId
                                ? existingSubmission
                                : {
                                    localId: destination.localId,
                                    input: transitionInput,
                                    currentness: {
                                        text: submittedComposerText,
                                        mentions: semanticDraftSnapshot.values['structuredInput.mentions'] ?? [],
                                        composerAttachments: semanticDraftSnapshot.values['structuredInput.composerAttachments'] ?? [],
                                        attachmentDraftIds: hasAttachments
                                            ? submittedAttachmentDrafts.map((draft) => draft.id)
                                            : [],
                                        nextPromptPermissionModeMutationId: semanticDraftSnapshot.repositoryCurrentness
                                            .mutationIds['extensions.happier.nextPromptPermissionModeV1'],
                                    },
                                };
                            const { disposition, result } = await continueSessionWithArmedAgent(prepared, {
                                signal: callerSignal,
                                isCurrent: () => outboundAccountLifetime.isCurrent(),
                                onBeforeTransitionDispatch: () => {
                                    liveArmedContinuationLocalIdRef.current = issuedSubmission.localId;
                                    submissionStarted = inSessionAgentPicker.recordArmedContinuationSubmission(issuedSubmission);
                                    return submissionStarted;
                                },
                            }).finally(() => { liveArmedContinuationLocalIdRef.current = null; });
                            if (!outboundAccountLifetime.isCurrent() || callerSignal.aborted) return { status: 'rejected' };
                            if (result === null) {
                                if (disposition.notice) setArmedContinuationOutcome({
                                    kind: 'refusal', scopeKey: sessionAccountScopeKey, message: disposition.notice.message,
                                });
                                return { status: 'rejected' };
                            }
                            if (result.type === 'partially_applied' && result.applied === 'current_view_committed' && result.errorDetail) {
                                presentResumeFailureRecovery(resolveResumeFailurePresentation({ errorDetail: result.errorDetail },
                                    t('session.resumeFailed')), false, undefined, transitionSubmission.targetAgentLabel);
                            }
                            // The armed row is dropped only once it stops being a
                            // truthful promise about the next message.
                            // Where canonical admission also clears the draft, keep
                            // the nested snapshot through the next effect so the one
                            // compare-clear owner can consume it before the arm goes.
                            if (result.type === 'rejected' || (disposition.arm === 'clear' && disposition.draft !== 'clear')) {
                                inSessionAgentPicker.clearArmedContinuationSubmissionIfCurrent(issuedSubmission, disposition.arm);
                            }
                            // The outcome itself is recorded, not its rendering: the
                            // banner re-derives what to say (and what is safe to offer)
                            // through the disposition owner as canonical facts arrive.
                            setArmedContinuationOutcome({
                                kind: 'outcome',
                                sessionId,
                                scopeKey: sessionAccountScopeKey,
                                result,
                                intent: destination.intent,
                                localId: destination.localId,
                                reconciled: false,
                            });
                            // Only canonical admission of this exact localId clears
                            // the draft. Every other outcome leaves the composer as
                            // the reader left it and has already said why.
                            if (disposition.draft !== 'clear') return { status: 'rejected' };
                            outboundHandoffLocalId = destination.localId;
                            onAdmitted();
                            return { status: 'accepted' };
                        };

                        if (hasAttachments) {
                            const admit = async (
                                submittedSnapshot: ComposerSubmissionSnapshot,
                                handoff: ComposerSubmissionAdmissionHandoff,
                            ): Promise<ComposerSubmissionAdmissionOutcome> => {
                                if (!outboundAccountLifetime.isCurrent()) return { status: 'rejected' };
                                setIsComposerSending(true);
                                const admissionStructuredInputMetaOverrides = shouldUseComposerSubmissionCoordinator
                                    ? buildDetachedComposerSubmissionMetaOverrides(submittedSnapshot)
                                    : structuredInputMetaOverrides;
                                const submittedAttachmentDraftIds = new Set(submittedAttachmentDrafts.map((draft) => draft.id));
                                const readSubmittedAttachmentDraftsFromCurrent = () => {
                                    const currentDraftsById = new Map(getAttachmentDraftsSnapshot().map((draft) => [draft.id, draft]));
                                    return submittedAttachmentDrafts.map((draft) => currentDraftsById.get(draft.id) ?? draft);
                                };
                                const canRestoreFailedAttachmentHandoffSnapshot = () => {
                                    const currentDrafts = selectComposerAttachmentDrafts(getAttachmentDraftsSnapshot(), readAttachmentReferences());
                                    return currentDrafts.every(draft => submittedAttachmentDraftIds.has(draft.id));
                                };
                                let attachmentDraftsForRestore: readonly AttachmentDraft[] = readSubmittedAttachmentDraftsFromCurrent();
                                let homePictureSubmission: HomeSessionPictureSubmission | undefined;
                                const clearHomePictureAttempt = () => {
                                    if (!homePictureSubmission || !directSendAttempt) return;
                                    if (clearSessionMessagingDraftMutationAttempt({ scope: outboundAccountLifetime.scope,
                                        sessionId, localId: directSendAttempt.localId })) {
                                        fireAndForget(flushSessionDraftLocally({
                                            scope: outboundAccountLifetime.scope, address: directSendAttempt.currentness.address,
                                        }), { tag: 'composer.clearFailedHomePictureSend' });
                                    }
                                };
                                let uploaded: readonly IssuedUploadedAttachment[] | undefined;
                                let didObserveHomeHandoff = false;
                                let stopObservingHomeHandoff: (() => void) | undefined;
                                const recoverAttachmentDraftsAfterRejection = (failure: unknown) => {
                                    if (!uploaded) return;
                                    const recover = recoverRejectedAttachmentDrafts(failure, submittedAttachmentDrafts, uploaded);
                                    if (!recover) return;
                                    attachmentDraftsForRestore = recover(attachmentDraftsForRestore);
                                    const current = getAttachmentDraftsSnapshot();
                                    const recovered = recover(current);
                                    if (recovered !== current) attachmentDraftManager.replaceDrafts(recovered);
                                };
                                try {
                                    if (!await ensureReadyInSendOrder()) {
                                        return { status: 'rejected' };
                                    }
                                    setSubmittedAttachmentSourceIds(new Set(submittedAttachmentDrafts.map(readAttachmentDraftSourceId)));
                                    if (!redirectTargets && !resetStart && trimmedText) showSentMessage(sentMessage, { text: trimmedText });

                                    // The destination is decided before anything can
                                    // start an Agent. Resuming an inactive Session
                                    // starts the SOURCE Agent — the one the reader
                                    // chose to leave — and that is not undoable: it
                                    // spends provider work, can consume queued input,
                                    // and can make the transition fail non-idle. So the
                                    // one decision owner is consulted first and the
                                    // resume is a consequence of it, not a step that
                                    // runs before it and has to be lived with.
                                    const attachmentSendDestination = resolveSendDestination(
                                        executionRunRecipient ? 'executionRun' : 'sessionAgent',
                                    );
                                    if (attachmentSendDestination.kind === 'refused') {
                                        return presentRefusedArmedSend(attachmentSendDestination);
                                    }
                                    if (homePicturesAvailable && (attachmentSendDestination.kind !== 'sessionAgent' || resetStart
                                        || redirectTargets)) {
                                        Modal.alert(t('common.error'), t('files.transfers.uploadUnavailable'));
                                        return { status: 'rejected' };
                                    }
                                    if (!homePicturesAvailable && !resetStart && attachmentSendDestination.kind === 'sessionAgent'
                                        && !readLatestSessionForSubmit().active && isResumable && resumeEligibility !== 'unknown') {
                                        const resumed = await handleResumeSession();
                                        // Resume already said why it can't start; the text and file stay.
                                        if (!resumed || !outboundAccountLifetime.isCurrent()) return { status: 'rejected' };
                                    }

                                    if (homePicturesAvailable) {
                                        const sourceIds = submittedAttachmentDrafts.map(readAttachmentDraftSourceId);
                                        homePictureSubmission = {
                                            drafts: submittedAttachmentDrafts,
                                            onUploadIdsChanged: (uploadIds) => { if (!uploadIds) clearHomePictureAttempt(); },
                                            onSendPrepared: async (sendInput) => {
                                                if (!directSendAttempt || !outboundAccountLifetime.isCurrent() || !('homePictureUploadIds' in sendInput)
                                                    || !sendInput.homePictureUploadIds || !retainSessionMessagingDraftHomePictures({ scope: outboundAccountLifetime.scope,
                                                        sessionId, localId: directSendAttempt.localId,
                                                        pictures: { sourceIds, uploadIds: sendInput.homePictureUploadIds }, sendInput })) {
                                                    throw new HappyError('admission_unavailable', false, { code: 'admission_unavailable' });
                                                }
                                                await flushSessionDraftLocally({
                                                    scope: outboundAccountLifetime.scope, address: directSendAttempt.currentness.address,
                                                });
                                            },
                                        };
                                    }

                                    // Starting the Session can refresh plugin presentation without closing the composer.
                                    let attachmentMessageLocalId = sentMessage.localId;
                                    if (!homePicturesAvailable) {
                                        const sendUpload = attachmentDraftManager.beginSendUpload(callerSignal);
                                        const attachmentUpload = await uploadAttachmentDraftsToSession({
                                            sessionId,
                                            sessionTarget: { ...outboundAccountLifetime.scope, sessionId },
                                            signal: sendUpload.signal,
                                            drafts: submittedAttachmentDrafts,
                                            messageLocalId: attachmentSendDestination.kind === 'armedAgentContinuation'
                                                ? attachmentSendDestination.localId : sentMessage.localId,
                                            config: attachmentsUploadConfig,
                                            applyDraftPatch: applyAttachmentDraftPatch,
                                        }).finally(sendUpload.finish);
                                        uploaded = attachmentUpload.uploaded;
                                        attachmentMessageLocalId = attachmentUpload.messageLocalId;
                                    }
                                    if (!outboundAccountLifetime.isCurrent()) return { status: 'rejected' };
                                    // Input admission consumes issued handles. The daemon alone
                                    // resolves them into transcript attachment descriptions.
                                    const attachmentsMetaOverrides = uploaded ? buildSessionAttachmentIngressMeta(uploaded) : undefined;

                                    const outbound = shouldSendReviewComments
                                        ? buildReviewCommentsOutboundMessage({
                                            sessionId,
                                            drafts: await resolveReviewCommentDraftAnchorsForPrompt({
                                                drafts: includedReviewCommentDrafts,
                                                reviewScope,
                                                signal: callerSignal,
                                            }),
                                            additionalMessage,
                                            metaOverrides: attachmentsMetaOverrides,
                                        })
                                        : {
                                            text: trimmedText,
                                            displayText: undefined,
                                            metaOverrides: attachmentsMetaOverrides,
                                        };
                                    // The run destination travels as the canonical `recipient` on
                                    // Session input admission, not as authored `happier` metadata:
                                    // this envelope already carries `attachments.v1`, and the
                                    // recipient's own envelope occupies the same single slot. The
                                    // durable target is the one routing fact, exactly as the
                                    // settlement owner derives sidechain provenance from it.
                                    const outboundMetaOverrides = mergeMessageMetaOverrides(
                                        outbound.metaOverrides,
                                        withNewerModelChoice(admissionStructuredInputMetaOverrides),
                                    );
                                    const outboundMetaOverridesWithBrowserContext = mergeBrowserContextMetaForSend(outboundMetaOverrides, uploaded);
                                    if (outboundMetaOverridesWithBrowserContext === null) {
                                        return { status: 'rejected' };
                                    }

                                    attachmentDraftsForRestore = readSubmittedAttachmentDraftsFromCurrent();
                                    let didClearForAttachmentHandoff = false;
                                    const clearAttachmentsAfterProjectionHandoff = () => {
                                        if (!acceptedOutboundAccountLifetime.isCurrent()) return;
                                        if (didClearForAttachmentHandoff) return;
                                        didClearForAttachmentHandoff = true;
                                        if (homePictureSubmission) fireAndForget(clearAcceptedSessionMessageDraftAttempt(sentMessage),
                                            { tag: 'composer.clearAcceptedHomePictures' });
                                        else attachmentDraftManager.removeSubmittedDrafts(submittedAttachmentDrafts);
                                        handoff.accept();
                                    };
                                    if (attachmentSendDestination.kind === 'armedAgentContinuation') {
                                        return await dispatchArmedContinuation(
                                            attachmentSendDestination,
                                            {
                                                text: outbound.text,
                                                ...(outbound.displayText !== undefined
                                                    ? { displayText: outbound.displayText }
                                                    : {}),
                                                ...(outboundMetaOverridesWithBrowserContext
                                                    ? { metaOverrides: outboundMetaOverridesWithBrowserContext }
                                                    : {}),
                                            },
                                            () => {
                                                clearAttachmentsAfterProjectionHandoff();
                                                if (shouldSendReviewComments) {
                                                    clearSentReviewCommentDrafts();
                                                }
                                                recordOutboundAccepted();
                                            },
                                        );
                                    }
                                    if (resetStart) {
                                        return await admitResetStart({ ...outbound, metaOverrides: outboundMetaOverridesWithBrowserContext,
                                            localId: attachmentMessageLocalId }, () => {
                                            clearAttachmentsAfterProjectionHandoff();
                                            if (shouldSendReviewComments) clearSentReviewCommentDrafts();
                                        });
                                    }
                                    const callerSurface = shouldSendReviewComments
                                        ? 'session_attachment_review_comment_composer' as const
                                        : 'session_attachment_composer' as const;
                                    if (redirectTargets && !await declineRedirectTargets()) return { status: 'rejected' };
                                    submissionStarted = true;
                                    const sessionForSubmit = readLatestSessionForSubmit();
                                    stopObservingHomeHandoff = observeSentMessageAtHome(sentMessage, () => {
                                        didObserveHomeHandoff = true;
                                        outboundHandoffLocalId = sentMessage.localId;
                                        clearAttachmentsAfterProjectionHandoff();
                                        if (composerPresentationMountedRef.current) setSubmittedAttachmentSourceIds(null);
                                        if (shouldSendReviewComments) clearSentReviewCommentDrafts();
                                        recordOutboundAccepted();
                                    });
                                    const result = await submitAppSessionComposerMessage(sessionSubmitPort, {
                                        ...(redirectActionContext ? { actionContext: { surface: 'ui', ...redirectActionContext } } : {}),
                                        sessionId,
                                        localId: attachmentMessageLocalId,
                                        session: sessionForSubmit,
                                        ...(homePictureSubmission ? {
                                            homePictureSubmission,
                                            actionContext: { surface: 'ui' as const, signal: callerSignal, actionRequestId: attachmentMessageLocalId },
                                        } : {}),
                                        ...(homeKeepsMessage ? { homeKeepsMessage: true as const } : {}),
                                        // Omitting the recipient keeps the main Session's exact fast
                                        // path; an attached run is the same canonical admission with
                                        // one extra destination fact.
                                        ...(executionRunRecipient
                                            ? {
                                                recipient: executionRunRecipient,
                                                requestedAction: recipientState.executionRunRequestedAction,
                                            }
                                            : {}),
                                        // A model-restricted arm sends on the first allowed model when the Session is on
                                        // Automatic or a refused model (plan 04 §4.6); the outgoing record owns that choice.
                                        allowedModels: embedded?.allowedModels ?? null,
                                        allowedPermissionModes: embedded?.permissionModePicker ?? null,
                                        inheritSessionExecutionOptions: embedded?.inheritSessionExecutionOptions,
                                        text: outbound.text,
                                        displayText: outbound.displayText,
                                        metaOverrides: steerWithoutConfigMetaOverrides
                                            ? { ...outboundMetaOverridesWithBrowserContext, ...steerWithoutConfigMetaOverrides }
                                            : outboundMetaOverridesWithBrowserContext,
                                        configuredMode,
                                        busySteerSendPolicy,
                                        sessionInactiveResumePolicy,
                                        agentTargetKey: providerAgentTargetKey,
                                        currentRunnerProcessIdentity,
                                        nonSteerableSendPrompt,
                                        permissionModeApplyTiming,
                                        ...(applyConfigAndSteer ? { applyConfigAndSteer: true } : {}),
                                        ...(steerWithoutConfig ? { steerWithoutConfig: true } : {}),
                                        explicitMode: nonSteerableExplicitMode ?? explicitSubmitMode,
                                        forceImmediate: forceImmediateSend,
                                        profileId: liveComposerState.profileId ?? null,
                                        resumeCapabilityOptions: readSessionResumeCapabilityOptions(sessionForSubmit, {
                                            serverId: sessionRouteServerId,
                                            accountLifetime: acceptedOutboundAccountLifetime,
                                            machineId: reachableMachineTarget?.machineId,
                                        }),
                                        resumeTargetOverride: reachableMachineTarget
                                            ? {
                                                machineId: reachableMachineTarget.machineId,
                                                directory: reachableMachineTarget.basePath,
                                            }
                                            : null,
                                        permissionOverride: getPermissionModeOverrideForSpawn(sessionForSubmit),
                                        serverId: sessionRouteServerId,
                                        accountLifetime: acceptedOutboundAccountLifetime,
                                        requestRemoteControlAfterPendingEnqueue: shouldRequestRemoteControlAfterPendingEnqueue(sessionForSubmit, cliAuthState),
                                        callerSurface,
                                        onOutboundHandoff: (handoff) => {
                                            outboundHandoffLocalId = handoff.localId ?? outboundHandoffLocalId;
                                            clearAttachmentsAfterProjectionHandoff();
                                            if (handoff.persistence === 'pending') {
                                                recordOutboundAccepted();
                                            }
                                        },
                                    });
                                    if (!outboundAccountLifetime.isCurrent()) return { status: 'rejected' };
                                    // A lost confirmation names no message; the composer still knows which one it sent.
                                    const submittedLocalId = result.localId ?? attachmentMessageLocalId;
                                    clearReviewDraftsAfterSubmit(result, submittedLocalId);
                                    if (!composerPresentationMountedRef.current) return { status: 'rejected' };
                                    if (result.type === 'wake_failed') presentSubmitWakeFailure(result);
                                    if (result.type === 'send_failed' || result.type === 'rejected') {
                                        // An unavailable ACK does not revoke custody already
                                        // published by canonical Pending or the transcript.
                                        if (didObserveHomeHandoff
                                            || acceptCanonicalOutboundHandoff(submittedLocalId, clearAttachmentsAfterProjectionHandoff)) {
                                            if (!isActionOutcomeUnknownErrorCodeV1(result.errorCode) && !isEmbedWindowContext()) {
                                                alertComposerActionResultFailure(result, undefined, undefined, homePictureSubmission !== undefined);
                                            }
                                            return { status: 'accepted' };
                                        }
                                        if (result.persistence === 'none') {
                                            if (homePictureSubmission && !homePictureSubmission.uploadIds) clearHomePictureAttempt();
                                            recoverAttachmentDraftsAfterRejection(result);
                                            if (canRestoreFailedAttachmentHandoffSnapshot()) {
                                                restoreAfterFailedOutboundHandoff(attachmentDraftsForRestore);
                                            }
                                        }
                                        presentDeliveryRefusal(result, { ...sentMessage, localId: submittedLocalId }, submittedComposerText,
                                            homePictureSubmission !== undefined);
                                        return {
                                            status: 'rejected',
                                            reason: {
                                                type: result.type,
                                                ...(result.errorCode !== undefined ? { errorCode: result.errorCode } : {}),
                                                ...(result.errorMessage !== undefined ? { errorMessage: result.errorMessage } : {}),
                                                callerSurface,
                                                destination: attachmentSendDestination.kind,
                                            },
                                        };
                                    }
                                    clearAttachmentsAfterProjectionHandoff();
                                    recordOutboundAccepted(result.localId ?? undefined);
                                    return { status: 'accepted' };
                                } catch (e) {
                                    if (didObserveHomeHandoff) {
                                        if (!(e instanceof AttachmentUploadCancelled)) {
                                            presentSessionActionOutcome(e, outboundAccountLifetime, undefined, readRefusedSessionMachine(),
                                                homePictureSubmission !== undefined);
                                        }
                                        return { status: 'accepted' };
                                    }
                                    if (e instanceof AttachmentUploadCancelled) return { status: 'rejected' };
                                    if (homePictureSubmission && !homePictureSubmission.uploadIds) clearHomePictureAttempt();
                                    if (outboundAccountLifetime.isCurrent()
                                        && !hasCanonicalOutboundHandoffForLocalId(sessionId, outboundHandoffLocalId)) {
                                        recoverAttachmentDraftsAfterRejection(e);
                                    }
                                    if (canRestoreFailedAttachmentHandoffSnapshot()) {
                                        restoreAfterFailedOutboundHandoff(attachmentDraftsForRestore);
                                    }
                                    if (redirectTargets) throw e;
                                    presentSessionActionOutcome(e, outboundAccountLifetime, undefined, readRefusedSessionMachine(),
                                        homePictureSubmission !== undefined);
                                    const code = readRpcErrorCode(e);
                                    if (code) submissionResult = { ok: false, errorCode: code, error: code };
                                    return { status: 'rejected' };
                                } finally {
                                    stopObservingHomeHandoff?.();
                                    if (!didObserveHomeHandoff) {
                                        setSubmittedAttachmentSourceIds(null);
                                        setIsComposerSending(false);
                                    }
                                }
                            };
                            const sessionAdmissionResult = await startSessionComposerAdmission(admit);
                            presentBlockedSessionComposerSubmission(sessionAdmissionResult);
                            return;
                        }

                        const admit = async (
                            submittedSnapshot: ComposerSubmissionSnapshot,
                            admissionHandoff: ComposerSubmissionAdmissionHandoff,
                        ): Promise<ComposerSubmissionAdmissionOutcome> => {
                            if (!outboundAccountLifetime.isCurrent()) return { status: 'rejected' };
                            if (!releasedAtDraftHandoff) React.startTransition(() => setIsComposerSending(true));
                            const admissionStructuredInputMetaOverrides = shouldUseComposerSubmissionCoordinator
                                ? buildDetachedComposerSubmissionMetaOverrides(submittedSnapshot)
                                : structuredInputMetaOverrides;
                            let stopObservingHomeHandoff: (() => void) | undefined;
                            let didAcceptHandoff = false;
                            const acceptHandoff = () => {
                                if (didAcceptHandoff) return;
                                didAcceptHandoff = true;
                                admissionHandoff.accept();
                                if (!redirectTargets && !executionRunRecipient && outboundAccountLifetime.isCurrent()) {
                                    pendingModeWrite = undefined;
                                    releaseAdmissionReservation();
                                }
                            };
                            try {
                                let outbound: {
                                    text: string;
                                    displayText?: string;
                                    metaOverrides?: Record<string, unknown>;
                                } | null = shouldSendReviewComments
                                    ? { ...buildReviewCommentsOutboundMessage({
                                        sessionId,
                                        drafts: await resolveReviewCommentDraftAnchorsForPrompt({
                                            drafts: includedReviewCommentDrafts,
                                            reviewScope,
                                            signal: callerSignal,
                                        }),
                                        additionalMessage,
                                    }) }
                                    : (trimmedText.length > 0 || hasComposerAttachments
                                        ? { text: trimmedText, displayText: undefined, metaOverrides: undefined }
                                        : null);

                                if (!outbound) return { status: 'rejected' };

                                const needsAsyncSendReadiness = Boolean(
                                    awaitedModelChoice
                                    || priorAgentSend
                                    || shouldSendReviewComments
                                    || (!resetStart && (
                                        isEmbedWindowContext()
                                        || externalSessionRuntime.takeoverRequired
                                        || Boolean(externalSessionRuntime.externalSessionLink)
                                    )),
                                );
                                if (needsAsyncSendReadiness) {
                                    if (!await ensureReadyInSendOrder()) {
                                        return { status: 'rejected' };
                                    }
                                } else if (
                                    (!resetStart && (callerSignal.aborted || !composerPresentationMountedRef.current))
                                    || !(releasedAtDraftHandoff ? acceptedOutboundAccountLifetime : outboundAccountLifetime).isCurrent()
                                ) {
                                    return { status: 'rejected' };
                                }

                                if (voiceComposerRouting?.kind === 'adapter_text') {
                                    // An armed switch is a promise about where the next
                                    // message goes. A voice adapter is a different
                                    // destination entirely, so sending here would keep
                                    // the promise unkept and silent.
                                    const voiceDestination = resolveSendDestination('voiceAdapter');
                                    if (voiceDestination.kind === 'refused') {
                                        return presentRefusedArmedSend(voiceDestination);
                                    }
                                    setVoiceSendRefusal(null);
                                    const voiceSend = await submitVoiceComposerText({
                                        conversationSessionId: sessionId,
                                        text: outbound.text,
                                        sessionMetadata: ownerMetadata,
                                        accountScope: outboundAccountLifetime.scope,
                                        isCurrent: () => outboundAccountLifetime.isCurrent(),
                                    });
                                    if (voiceSend.status === 'rejected') {
                                        if (voiceSend.message && composerPresentationMountedRef.current) {
                                            setVoiceSendRefusal({ address: sessionComposerAddress, scopeKey: sessionAccountScopeKey, message: voiceSend.message });
                                        }
                                        if (voiceSend.errorCode) {
                                            submissionResult = { ok: false, errorCode: voiceSend.errorCode, error: voiceSend.errorCode };
                                        }
                                        return { status: 'rejected' };
                                    }
                                    admissionHandoff.accept();
                                    recordOutboundAccepted(outboundHandoffLocalId, false);
                                    if (shouldSendReviewComments) {
                                        clearSentReviewCommentDrafts();
                                    }
                                    return { status: 'accepted' };
                                }

                                // A Session-owned Execution Run is an ordinary target of canonical
                                // Session input admission. It carries the same text, attachments,
                                // browser/source context, delivery selection and permissions as the
                                // main Session; only the destination differs. `executionRunRecipient`
                                // is resolved once for this send so the attachment and plain paths
                                // cannot disagree about the destination.
                                if (participantRecipient) {
                                    const routed = resolveParticipantRoutedSend({
                                        text: outbound.text,
                                        displayText: outbound.displayText,
                                        metaOverrides: outbound.metaOverrides,
                                        recipient: participantRecipient,
                                        ...(executionRunRecipient
                                            ? {
                                                requestedAction: recipientState.executionRunRequestedAction,
                                            }
                                            : {}),
                                    });
                                    outbound.text = routed.text;
                                    outbound.displayText = routed.displayText;
                                    outbound.metaOverrides = routed.metaOverrides;
                                }
                                outbound.metaOverrides = mergeMessageMetaOverrides(
                                    outbound.metaOverrides,
                                    withNewerModelChoice(admissionStructuredInputMetaOverrides),
                                );

                                const outboundMetaOverridesWithBrowserContext = mergeBrowserContextMetaForSend(outbound.metaOverrides);
                                if (outboundMetaOverridesWithBrowserContext === null) {
                                    return { status: 'rejected' };
                                }
                                outbound.metaOverrides = outboundMetaOverridesWithBrowserContext;

                                if (executionRunRecipient) {
                                    // Same reasoning as the voice route above: an
                                    // execution run is not this Session's Agent, so an
                                    // armed switch cannot ride along unremarked.
                                    const executionRunDestination = resolveSendDestination('executionRun');
                                    if (executionRunDestination.kind === 'refused') {
                                        return presentRefusedArmedSend(executionRunDestination);
                                    }
                                }

                                const sendDestination = executionRunRecipient
                                    ? null
                                    : resolveSendDestination('sessionAgent');
                                if (sendDestination?.kind === 'refused') {
                                    return presentRefusedArmedSend(sendDestination);
                                }
                                if (sendDestination?.kind === 'armedAgentContinuation') {
                                    return await dispatchArmedContinuation(
                                        sendDestination,
                                        {
                                            text: outbound.text,
                                            ...(outbound.displayText !== undefined
                                                ? { displayText: outbound.displayText }
                                                : {}),
                                            ...(outbound.metaOverrides ? { metaOverrides: outbound.metaOverrides } : {}),
                                        },
                                        () => {
                                            admissionHandoff.accept();
                                            if (shouldSendReviewComments) {
                                                clearSentReviewCommentDrafts();
                                            }
                                            recordOutboundAccepted();
                                        },
                                    );
                                }

                                if (resetStart) {
                                    return await admitResetStart({ ...outbound, localId: sentMessage.localId }, () => {
                                        admissionHandoff.accept();
                                        if (shouldSendReviewComments) clearSentReviewCommentDrafts();
                                    });
                                }
                                const callerSurface = shouldSendReviewComments
                                    ? 'session_review_comment_composer' as const
                                    : 'session_composer' as const;
                                if (redirectTargets && !await declineRedirectTargets(nativeFeedback)) return { status: 'rejected' };
                                if (nativeFeedback) {
                                    admissionHandoff.accept();
                                    recordOutboundAccepted();
                                    return { status: 'accepted' };
                                }
                                const sessionForSubmit = readLatestSessionForSubmit();
                                if (!redirectTargets) {
                                    showSentMessage(sentMessage, outbound);
                                    if (!executionRunRecipient) {
                                        stopObservingHomeHandoff = observeSentMessageAtHome(sentMessage, () => {
                                            outboundHandoffLocalId = sentMessage.localId;
                                            acceptHandoff();
                                            recordOutboundAccepted();
                                        });
                                    }
                                }
                                submissionStarted = true;
                                const result = await submitAppSessionComposerMessage(sessionSubmitPort, {
                                    // The Account's Action owns held text through dispatch, even if the person has left.
                                    actionContext: { surface: 'ui', ...redirectActionContext, signal: releasedAtDraftHandoff ? undefined : callerSignal },
                                    sessionId,
                                    session: sessionForSubmit,
                                    ...(homeKeepsMessage ? { homeKeepsMessage: true as const } : {}),
                                    localId: sentMessage.localId,
                                    // Omitting the recipient keeps the main Session's exact fast
                                    // path: no target object, target query, or capability check.
                                    ...(executionRunRecipient
                                        ? {
                                            recipient: executionRunRecipient,
                                            requestedAction: recipientState.executionRunRequestedAction,
                                        }
                                        : {}),
                                    // A model-restricted arm sends on the first allowed model when the Session is on
                                    // Automatic or a refused model (plan 04 §4.6); the outgoing record owns that choice.
                                    allowedModels: embedded?.allowedModels ?? null,
                                    allowedPermissionModes: embedded?.permissionModePicker ?? null,
                                    inheritSessionExecutionOptions: embedded?.inheritSessionExecutionOptions,
                                    text: outbound.text,
                                    displayText: outbound.displayText,
                                    metaOverrides: steerWithoutConfigMetaOverrides
                                        ? { ...outbound.metaOverrides, ...steerWithoutConfigMetaOverrides }
                                        : outbound.metaOverrides,
                                    configuredMode,
                                    busySteerSendPolicy,
                                    sessionInactiveResumePolicy,
                                    agentTargetKey: providerAgentTargetKey,
                                    currentRunnerProcessIdentity,
                                    nonSteerableSendPrompt,
                                    permissionModeApplyTiming,
                                    ...(applyConfigAndSteer ? { applyConfigAndSteer: true } : {}),
                                    ...(steerWithoutConfig ? { steerWithoutConfig: true } : {}),
                                    explicitMode: nonSteerableExplicitMode ?? explicitSubmitMode,
                                    forceImmediate: forceImmediateSend,
                                    profileId: liveComposerState.profileId ?? null,
                                    resumeCapabilityOptions: readSessionResumeCapabilityOptions(sessionForSubmit, {
                                        serverId: sessionRouteServerId,
                                        accountLifetime: acceptedOutboundAccountLifetime,
                                        machineId: reachableMachineTarget?.machineId,
                                    }),
                                    resumeTargetOverride: reachableMachineTarget
                                        ? {
                                            machineId: reachableMachineTarget.machineId,
                                            directory: reachableMachineTarget.basePath,
                                        }
                                        : null,
                                    permissionOverride: getPermissionModeOverrideForSpawn(sessionForSubmit),
                                    serverId: sessionRouteServerId,
                                    accountLifetime: acceptedOutboundAccountLifetime,
                                    requestRemoteControlAfterPendingEnqueue: shouldRequestRemoteControlAfterPendingEnqueue(sessionForSubmit, cliAuthState),
                                    callerSurface,
                                    onOutboundHandoff: (handoff) => {
                                        outboundHandoffLocalId = handoff.localId ?? outboundHandoffLocalId;
                                        acceptHandoff();
                                        if (handoff.persistence === 'pending') {
                                            recordOutboundAccepted();
                                        }
                                    },
                                });

                                if (!outboundAccountLifetime.isCurrent()) return { status: 'rejected' };
                                // A lost confirmation names no message; the composer still knows which one it sent.
                                const submittedLocalId = result.localId ?? sentMessage.localId;
                                clearReviewDraftsAfterSubmit(result, submittedLocalId);
                                if (!composerPresentationMountedRef.current) return { status: 'rejected' };

                                if (result.type === 'wake_failed') presentSubmitWakeFailure(result);
                                if (result.type === 'send_failed' || result.type === 'rejected') {
                                    if (didAcceptHandoff || acceptCanonicalOutboundHandoff(submittedLocalId, acceptHandoff)) {
                                        if (directSendAttempt) clearSessionMessagingDraftMutationAttempt({ scope: outboundAccountLifetime.scope,
                                            sessionId, localId: directSendAttempt.localId });
                                        if (!isActionOutcomeUnknownErrorCodeV1(result.errorCode) && !isEmbedWindowContext()) alertComposerActionResultFailure(result);
                                        return { status: 'accepted' };
                                    }
                                    if (result.persistence === 'none') {
                                        restoreAfterFailedOutboundHandoff();
                                    }
                                    presentDeliveryRefusal(result, { ...sentMessage, localId: submittedLocalId }, submittedComposerText);
                                    return {
                                        status: 'rejected',
                                        reason: {
                                            type: result.type,
                                            ...(result.errorCode !== undefined ? { errorCode: result.errorCode } : {}),
                                            ...(result.errorMessage !== undefined ? { errorMessage: result.errorMessage } : {}),
                                            callerSurface,
                                            destination: sendDestination?.kind ?? 'executionRun',
                                        },
                                    };
                                }

                                recordOutboundAccepted(result.localId ?? undefined);
                                if (directSendAttempt) clearSessionMessagingDraftMutationAttempt({ scope: outboundAccountLifetime.scope,
                                    sessionId, localId: directSendAttempt.localId });

                                return { status: 'accepted' };
                            } finally {
                                stopObservingHomeHandoff?.();
                                if (!didAcceptHandoff && !releasedAtDraftHandoff) setIsComposerSending(false);
                            }
                        };
                        const sessionAdmissionResult = await startSessionComposerAdmission(admit);
                        presentBlockedSessionComposerSubmission(sessionAdmissionResult);
                    };

                    if (!resolved) {
                        await sendComposerText(messageForResolution, composerMessage, sendOptions);
                        return;
                    }

                    if (resolved.kind === 'template') {
                        const composerTextBeforeSend = composerMessage;
                        try {
                                const expanded = await expandPromptTemplateInvocation({
                                    targetArtifactId: resolved.targetArtifactId,
                                    argsText: resolved.rest,
                                    serverId: resolved.targetServerId ?? invocationScope?.serverId,
                                });

                                if (!sendsSessionComposerMessage(resolved)) {
                                    setComposerDraftValue(expanded);
                                    return;
                                }

                                await sendComposerText(expanded, composerTextBeforeSend, sendOptions);
                        } catch (e) {
                            presentSessionActionOutcome(e, outboundAccountLifetime);
                        }
                        return;
                    }

                    if (resolved.kind === 'goal' || resolved.kind === 'action') {
                        if (!agentId && resolved.kind === 'action' && resolved.actionId !== 'ui.pet.choose') {
                            Modal.alert(t('common.error'), t('session.resumeFailed'));
                            return;
                        }
                        const previousMessage = composerMessage;
                        await executeSessionComposerResolution({
                            resolved,
                            sessionId,
                            accountLifetime: sessionAccountLifetime,
                            accountScope: sessionAccountScope,
                            openExecutionRunDraft,
                            agentId: agentId ?? '',
                            backendTarget: resolveSessionActionDefaultTarget(sessionActionDefaultBackend),
                            permissionMode,
                            actionExecutor,
                            previousMessage,
                            sideQuestionAskEdit: externalTranscriptAuthority.kind === 'live_agent' ? undefined : editedSideQuestionAsk,
                            isSideQuestionRunning: (runId) => {
                                const current = sideQuestionRef.current;
                                return current?.kind !== 'run' || current.run.runId !== runId || current.status.dismissStops;
                            },
                            setMessage: setComposerDraftValue,
                            clearDraft,
                            clearTransientInputState: inputComposerPersistence.clearTransientInputState,
                            clearSemanticDraftValues: clearSemanticDraftValuesAfterAcceptedComposerClear,
                            restoreDraft,
                            restoreComposerSnapshotIfCurrentValueMatches: restoreDraftForSessionIfCurrentValueMatches,
                            restoreComposerSnapshot,
                            trackMessageSent,
                            navigateToRuns: () => router.push(buildCurrentSessionHref('/runs') as any),
                            openGoalControls: () => setActiveStatusBadgeKey(SESSION_WORK_STATE_STATUS_BADGE_KEY),
                            setSessionGoal: canEditSessionGoals
                                ? (_targetSessionId, request) => setSessionGoalForView(request)
                                : undefined,
                            clearSessionGoal: canEditSessionGoals
                                ? () => clearSessionGoalForView()
                                : undefined,
                            modalAlert: resolved.kind === 'goal'
                                ? Modal.alert
                                : (_title, message) => Modal.alert(t('common.error'), message),
                        });
                        return;
                    }

                    if (resolved.kind === 'planFirst') {
                        const planModeId = agentId
                            ? resolveSessionPlanModeId(agentId, currentSessionAgentCatalogEntry?.sessionModeDescriptor)
                            : null;
                        if (!planModeId) {
                            Modal.alert(t('agentInput.mode.plan'), t('agentInput.mode.planFirstUnavailable'));
                            return;
                        }
                        setIsComposerSending(true);
                        try {
                            await applyAcpSessionModeOverride(planModeId, redirectActionContext);
                        } catch (error) {
                            if (!callerSignal.aborted) {
                                presentSessionActionOutcome(error, outboundAccountLifetime);
                                if (error instanceof HappyError && error.code) {
                                    submissionResult = { ok: false, errorCode: error.code, error: error.message,
                                        failureCause: error.failureCause, details: error.details, requestId: error.requestId,
                                        effectAttempted: error.effectAttempted };
                                }
                            }
                            return;
                        } finally {
                            if (composerPresentationMountedRef.current) setIsComposerSending(false);
                        }
                        if (callerSignal.aborted || !outboundAccountLifetime.isCurrent()) return;
                    } else if (resolved.kind !== 'send') return;
                    await sendComposerText(resolved.text, composerMessage, sendOptions);
                    } catch (error) {
                        if (!redirectTargets) throw error;
                        submissionResult = error instanceof HappyError && error.code ? {
                            ok: false, errorCode: error.code, error: error.message, failureCause: error.failureCause,
                            details: error.details, requestId: error.requestId, effectAttempted: error.effectAttempted,
                        } : { ok: false, errorCode: readRpcErrorCode(error) ?? 'session_input_target_unavailable', error: getErrorMessage(error) };
                    } finally {
                        releaseAttachmentDrafts();
                        if (pendingModeWrite && composerPresentationMountedRef.current) setIsComposerSending(false);
                        if (redirectTargets && !redirectDelivered && !submissionResult.ok && outboundAccountLifetime.isCurrent() && !callerSignal.aborted) {
                            const retry = canRetryRedirect && (nativeFeedback || declinedRedirectTargets.length === 0)
                                ? redirectTargets.filter(target => !declinedRedirectTargets.includes(target)) : [];
                            setPermissionRedirectFailure({ sessionId, scopeKey: sessionAccountScopeKey, declined: declinedRedirectTargets,
                                retry, withholdRecovery: nativeFeedback !== undefined && !canRetryRedirect, result: submissionResult });
                        }
                    }
                    }).catch((error: unknown) => presentSessionActionOutcome(error, outboundAccountLifetime));
                    return submissionResult;
                }, mountedPendingLocalId ? handlePendingEditorSend : handleAgentInputSend)}
                isSendDisabled={
                    !shouldShowInput
                    || isResuming
                    || isReadOnly
                    || isUploadingAttachments
                    || externalSendUnavailableReason !== undefined
                    || externalSessionOperationShell.blocksNewOperation
                    || composerInputEffects.composerInputLock !== null
                }
                onAbort={isReadOnly ? undefined : handleAgentInputAbort}
                showAbortButton={stopRelevant && supportsStop}
                stopUnavailableMessage={stopUnavailableMessage}
                onStopUnavailableLinkPress={stopCloudTaskUrl ? () => {
                    void requestOpenExternalUrl(stopCloudTaskUrl, {
                        serverId: sessionAccountScope?.serverId ?? sessionRouteServerId ?? undefined,
                        expectedAccountId: sessionAccountScope?.accountId,
                    });
                } : undefined}
                onFileViewerPress={openFileViewer}
                // Autocomplete configuration
                autocompleteKinds={SESSION_COMPOSER_SUGGESTION_KINDS}
                autocompleteSuggestions={getAutocompleteSuggestions}
                onContributedActionSuggestionSelect={openComposerPluginAction}
                disabled={
                    isReadOnly
                    || externalSessionOperationShell.blocksNewOperation
                    || composerInputEffects.composerInputLock?.mode === 'editAndSubmit'
                }
                instrumentQuota={instrumentQuota}
                statusBadges={agentInputStatusBadges}
                statusRegions={composerPluginPresentation.statusRegions}
                activeStatusBadgeKey={sideQuestion?.open ? SIDE_QUESTION_STATUS_BADGE_KEY : activeStatusBadgeKey}
                onActiveStatusBadgeKeyChange={changeActiveStatusBadgeKey}
                extraActionChips={agentInputExtraActionChips}
                attachmentRowItems={sessionAttachmentRowItems}
                attachmentDraftIds={pendingComposerDocument ? undefined : attachmentDraftManager.attachmentDraftIds}
                attachmentsLoading={!pendingComposerDocument && attachmentDraftManager.draftsLoading}
                isSending={isComposerSending}
                inputPersistence={inputComposerPersistence.inputPersistence}
                structuredInputMentions={pendingComposerDocument?.mentions}
                onStructuredInputMentionsChange={pendingComposerDocument
                    ? (mentions) => {
                        updatePendingMessageComposerDocument((document) => (
                            sameStrictJsonValue(document.mentions, mentions)
                                ? document
                                : { ...document, mentions, revision: document.revision + 1 }
                        ));
                    }
                    : inputComposerPersistence.structuredInputPersistence.onMentionsChange}
            />}
            <CurrentSessionPresentationSurface
                session={session}
                placement="afterComposer"
                composerRegions={composerPluginPresentation.composerRegions}
                renderComposerRegion={composerPluginPresentation.renderComposerRegion}
            />
            {attachmentsUploadsEnabled ? (
                <AttachmentFilePicker
                    ref={filePickerRef}
                    onAttachmentsPicked={addPickedAttachments}
                    multiple
                />
            ) : null}
            </SessionComposerColumn>
            {hasComposerInput && !isSessionActive && !isReadOnly && !embedded && !pendingComposerDocument
                && !walkthroughRecipient && !recipientState.recipient && !recipientState.scmDiffSummaryDiscussion
                && offersResume && messageStartsSession && isMachineReachable
                && sessionMachineRecord && sessionMachineRecord.managedInputRuntime?.state !== 'asleep'
                && sessionAccountLifetime ? (
                <StoppedSessionStartIntent key={`${sessionAccountScopeKey}:${sessionId}:${sessionMachineRecord.id}`}
                    textStore={composerTextStore} machineId={sessionMachineRecord.id} binding={sessionAccountLifetime}
                    onEdit={stoppedStartIntentEdit} presentation={surfacePresentationSignal} />
            ) : null}
            </View>
        </PluginContextualResourceStoreProvider>
    ) : null;
    const focusComposer = React.useCallback(() => {
        activeComposerPresentationTarget.focusComposer?.();
    }, [activeComposerPresentationTarget]);
    // The Star Ask floats in the transcript column's corner rather than stacking above the input.
    const corner = shouldShowInput && draftsAdmitted && !embedded && !walkthroughRecipient ? (
        <SessionSupporterAsk sessionId={sessionId} serverId={sessionRouteServerId} presence={presence} textStore={composerTextStore} />
    ) : null;
    const composer: SessionComposerModel = {
        content: input,
        corner,
        ref: activeComposerRef,
        address: sessionComposerAddress,
        sending: isComposerSending,
        focus: focusComposer,
        permissionComposer,
        managedRun,
        deliveryFailure: deliveryFailureLine,
    };
    const visibleUsageLimitFailure = hasComposerInput && visibleUsageLimitRecoveryPresentation && sessionRuntimeStatusSource.lastRuntimeIssue
        ? readUsageLimitIssueFailureIdentity(buildUsageLimitIssueFingerprint(sessionRuntimeStatusSource.lastRuntimeIssue))
        : null;
    return { composer, visibleUsageLimitFailure, renderPostedAttachmentSurface: composerPluginPresentation.renderPostedAttachmentSurface, view: {
        companionAddress,
        ownerMetadata,
        machineId,
        sessionRouteServerId,
        sessionAccountLifetime,
        cliAuthState,
        currentSessionAgentCatalogEntry,
        controlSwitchAttemptIdRef,
        controlSwitchTo,
        setControlSwitchTo,
        hasWriteAccess,
        controlSwitchCallerRef,
        sessionViewCaller,
        executeRecoveryAction,
        externalControlFooter,
        footerYieldsToGuardStop,
        footerSideQuestion,
        externalTranscriptSnapshotNotice: hasComposerInput ? null : externalTranscriptSnapshotNotice,
        hasComposerInput,
        startFailureNotice,
        startFailureChosenAccount,
        chooseSessionAccount: hasComposerInput && !isReadOnly && connectedServicesAuthRecoveryChip ? openSessionAccountChooser : undefined,
        continueStartFailureRecovery,
        startFailureRetry,
        continueWithHistory,
        isHiddenSystemSessionSession,
        sessionAccountScope,
        router,
        sessionMachineAccessRemoved,
        machineName,
        inactiveUi,
        isLocallyAttached,
        chatFooterNotice,
        followBottomIntentSeq,
        handleEditPendingMessage,
        readVisibleComposerText,
        isBoardPresentationUndoCurrent,
        actionExecutor,
        presentSessionActionOutcome,
        setActiveStatusBadgeKey,
        sessionPresentationApplierRef,
        sessionStatusState: sessionStatus.state,
        openModelPicker: canSelectModel ? openSessionModelPicker : undefined,
        handleResumeSession: canOpenSession ? handleResumeSession : null
    } };
}
