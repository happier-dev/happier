import { type RoleWorkspaceWritesV1 } from '../../prompts/roles/roleWorkspaceWritesV1.js';
import type { WorkStartPreferencesV1 } from '../../sessions/workStartPreferencesV1.js';
import type { SideChatCurrentUiRouteV1 } from '../../plugins/ui/currentUiContextRoute.js';
import type {
  AccountSignInsListInputSchema, AccountSignInsListOutputSchema,
  AccountSignInsRevokeInputSchema, AccountSignInsRevokeOutputSchema, RevokeLegacyAccountSignInsInputSchema,
} from '../../auth/accountSignIns.js';
import type { ReviewRecordPortV1 } from '../../reviews/reviewArtifactV1.js';
import type { ReviewFindingCheckedVersionV1 } from '../../reviews/comments/v1.js';
import type { ReviewVerificationScopeV1 } from '../../reviews/reviewRoundBindingV1.js';
import type { SessionSpaceMembershipSetInputV1 } from '../sessionSpaceMembership.js';
import type { SessionAgentReadinessActionIdV1 } from '../../machines/managed/actionIdsV1.js';
import type { SessionRunnerRuntimeRefreshActionInputV1 } from '../../sessions/control/sessionRunnerRestartV2.js';
import type { QualifiedPluginActionId } from '../../plugins/actions/qualifiedActionId.js';
import type { BrowserRequestRulesV1 } from '../../browser/requestRules/v1.js';
import type { BrowserProfileLoginsImportV1, BrowserProfileLoginsImportResultV1 } from '../../browser/profile/loginsV1.js';
import type { MediaAnnotationActionRequestV1 } from '../mediaAnnotationAction.js';
import type { AgentStartContextRefusalV1 } from './actionStartDiagnostics.js';
import type { SessionActivityViewV1 } from '../../sessions/awareness/action.js';
import type { DeploymentTransportActionIdV1, DeploymentActionInputV1, DeploymentActionOutputV1,
  DeploymentPrepareInputV1, DeploymentPrepareResultV1,
  DeploymentTemplateInstantiateInputV1, DeploymentTemplateInstantiateResultV1,
  DeploymentDeployInputV1, DeploymentDeployActionInputV1, DeploymentRollbackInputV1, DeploymentRollbackActionInputV1, DeploymentPromoteInputV1, DeploymentPromoteActionInputV1 } from '../../deployments/deploymentActionsV1.js';
import type { SessionFollowActionIdV1 } from '../../sessions/follow/actions.js';
import type { ApprovalQueueListResultV1, ApprovalRequestPublicRead } from '../../approvals/approvalRequestPublicRead.js';
import type { ApprovalRequestDecideInputSchema } from '../specs/approvals.js';
import type { SessionPendingSendNowInputSchema } from '../specs/session/control.js';
import type { SessionPendingNextOutput } from '../specs/session/pendingNext.js';
import type { SubagentControlInput, SubagentReadOperand } from '../specs/session/subagents.js';
import type { DaemonLocalServiceLauncherStartRequestV1, LocalServiceStartApprovalReviewV1 } from '../../local/services/launcher/v1.js';
import type { DaemonLspApplyRequest, DaemonLspApplyResponse, DaemonLspQueryRequest, DaemonLspQueryResponse, DaemonLspRestartRequest, DaemonLspRestartResponse } from '../../machines/languageIntelligence.js';
import type { WorkspaceFilesReplacePreviewActionInput, WorkspaceFilesReplaceActionInput, WorkspaceFilesReplaceActionOutput } from '../actionSpecs.js';
import type { DaemonWorkspaceFileReplacePreviewResponse } from '../../machines/workspaceFiles.js';
import type { ReviewCommentCreateBatchExecutorV1 } from '../../reviews/comments/transport.js';
import type { PetChooseInputV1 } from '../../pets/selection.js';
import type { PetImportInputV1, PetImportPreviewV1 } from '../../pets/importActionV1.js';
import type { AccountPetDeleteRequestV1 } from '../../pets/accountLibrary.js';
import type { PET_IMPORT_ACTION_ID_V1, PET_DELETE_ACTION_ID_V1 } from '../actionIdsPetsV1.js';
import type { UiPromptPickerOpenInputSchema, UiPromptPickerSelectInputSchema, UiPromptPickerApplyInputSchema, UiPromptHistoryInputSchema } from '../promptPickerActionSpecs.js';
import type { SessionMessagePinsInputSchema } from '../sessionMessagePinActionSpecs.js';
import type { QualifiedConnectedAccountPurposeV1 } from '../../connect/connectedAccountPurposeIdentity.js';
import type { QualifiedConnectedAccountPurposeTeamResourceSelectionV1 } from '../../connect/connectedAccountPurposeBindings.js';
import type { SessionMessageSendAuthoredInput } from '../actionSpecs.js';
import type { ReportApprovalOriginStale } from '../../approvals/approvalExecutionFailure.js';
import type { NpmRegistryProfileActionIdV1 } from '../npmRegistryProfileActionFamily.js';
import type { PluginAccountAdministrationActionId } from '../pluginAccountAdministrationActionFamily.js';
import type { TargetActionApprovalRequestV1 } from '../../approvals/targetActionApprovalRequestV1.js';
import type { ParsedApprovalArtifactBodyV1 } from '../../approvals/approvalArtifactHeaderV1.js';
import type { SessionCapabilitiesActionPortV1 } from './sessionCapabilities.js';
import type { SessionCapabilitiesGetInputV1, SpawnCapabilitiesPreviewInputV1 } from '../specs/sessionCapabilities.js';
import type { TeamMembershipHistoryActionIdV1, TeamMembershipHistoryInputV1 } from '../../teams/membershipHistoryPreparationV1.js';
import type { SessionConnectedServiceAuthSwitchRpcParams } from '../../connect/sessionConnectedServiceAuthSwitch.js';
import type { LocalDaemonServiceActionId } from '../specs/localDaemonService.js';
import type { MemoryWindowRequestV1 } from '../../memory/memoryWindow.js';
import type { SessionModelMutationExpectedV1 } from '../../sessions/control/modelTransitionV1.js';
import type { SessionGoalSetRequestV1 } from '../../sessions/work/state/sessionWorkStateRpc.js';
import type { SessionTasksSetInputV1 } from '../../sessions/work/state/sessionWorkStateV1.js';
import type { SessionPlanOfferInputV1 } from '../../messages/structured/sessionPlanOfferV1.js';
import type { SessionNeedsYouRaiseInputV1 } from '../../sessions/permissions/questionV1.js';
import type { SessionMessageExplicitReplyV1, SessionMessageReplyAccountMutationV1 } from '../../sessions/messages/sessionMessageReplyV1.js';
import type { DiscussionReplyReturnV1 } from '../../workflows/workflowDiscussionPublicationV1.js';
import type { AutonomousExchangeControlRequestV1 } from '../../sessions/messages/autonomousExchangeV1.js';
import type { SessionResumeRequestV1 } from '../../sessions/control/sessionResumeRequestV1.js';
import type { SessionStopIntent } from '../../sessions/metadata/sessionExplicitStopV1.js';
import type { AcpCatalogSnapshotV1, AcpCatalogRowMutationV1 } from '../../acp/catalog/catalogRowsV1.js';
import type { AcpCatalogCleanupV1 } from '../../acp/catalog/catalogMutationsV1.js';
import type { RequesterWorkAttributionV1 } from '../../machines/requesterWorkAttributionV1.js';
import type { ActionActorV1, ActionRequestAttributionV1 } from '../actionRequestAttributionV1.js';
import type { UsageSourceActionPort } from './usageSourceActions.js';
import type { CapabilitiesDetectRequest, CapabilitiesInvokeRequest } from '../../capabilities/index.js';
export type { MemorySessionSnapshotV1, MemoryAccountContextV1, MemoryInheritedContextV1, MemoryScopeContextV1, MemoryLibraryActionPortV1 } from './memoryDocumentActions.js';
export type { MemoryScopeTargetV1 } from '../../prompts/library/memoryActionsV1.js';
import type { SetSessionPinRequest } from '../../sessions/organization/mutations.js';
import type { SetSessionAttentionStandingRequest } from '../../sessions/organization/standings.js';
import type { ScmWalkthroughQuestionMetaV1 } from '../../sessions/messages/sessionMessageMeta.js';
import type { ProfileActionRequestV1 } from '../../profiles/profileActionsV1.js';
import type { PromptDocCreateActionInputV1 } from '../../prompts/library/promptDocV2.js';
import type { PromptBundleCreateActionInputV1, PromptBundleUpdateActionInputV1 } from '../../prompts/library/promptBundleSchemas.js';
import type { SkillReadInputV1 } from '../../prompts/library/skills/skillReadV1.js';
import type { McpServerActionRequestV1 } from '../../mcp/servers/serverActionsV1.js';
import type { ProviderActionRequestV1 } from '../../providers/providerActionsV1.js';
import type { RemoteHostActionRequestV1 } from '../../remoteHosts/remoteHostActionsV1.js';
import type { HomeRuntimeActionRequestV1 } from '../../home/runtime/actionsV1.js';
import type { AccountLifecycleActionId, AccountLifecycleActionInput } from '../accountLifecycleActionFamily.js';
import type { FilesystemActionId } from '../filesystemActionFamily.js';
import type { SessionStateFieldActionWrite, SessionStateFieldApprovalBasisV1 } from '../sessionStateFieldActions.js';
import type { ProjectContextUpdateInputV1, ProjectContextUpdateOutputV1 } from '../../projects/projectContextV1.js';
import type { ProjectPagesListInputV1, ProjectPagesListOutputV1 } from '../projectActionFamily.js';
import type { SessionUpdatePostInputV1 } from '../../sessions/relations/workerUpdateV1.js';
import type { WorkflowAuthoringActionId } from '../workflowAuthoringActionIds.js';
import type { ManagedMachineActionIdV1, ManagedMachineActionInputV1 } from '../../machines/managed/actionsV1.js';
import type { MachineReferenceCensusV1 } from '../../machines/machineReferenceCensusV1.js';
import type { MachinePresetHttpActionIdV1, MachinePresetActionInputV1 } from '../../machines/managed/machinePresetActionsV1.js';
import type { AgentStartContextV1, AgentStartSessionCallerV1, StampedStartV1 } from '../../account/settings/admitAgentStartV1.js';
import type { AdmittedRestrictedSessionRunStartV1, BoundSessionHelperAdmissionV1 } from '../../sessions/creation/restrictedSessionStartValuesV1.js';
export type { AdmittedRestrictedSessionRunStartV1 } from '../../sessions/creation/restrictedSessionStartValuesV1.js';
import type { HomeHubLayoutActionId } from '../specs/homeHub.js';
import type { HomeHubArtifactPortV1 } from '../../home/homeHubArtifactV1.js';
import type { WidgetActionSurfacePortV1, WidgetActionInputResolverV1, WidgetCatalogSourceEntryV1, WidgetInstanceActionIdV1, WidgetSurfaceReadV1 } from '../../widgets/actionsV1.js';
import type { WidgetInstanceRefV1, WidgetSurfaceRefV1 } from '../../widgets/widgetInstanceV1.js';
import type { WidgetDefinitionActionDepsV1 } from '../../widgets/definitionActionsV1.js';
import type { WidgetLayoutFragmentActionDepsV1 } from '../../widgets/fragmentActionsV1.js';
import type { MachinesAgentsSignInStartInput, MachinesAgentsSignInStatusInput, MachinesAgentsSignInStartOutput, AgentSignInStatusResponse, MachinesAgentsSignInCancelInput, MachinesAgentsSignInRestartInput, MachinesAgentsSignInCancelOutput } from '../../daemon/agentSignIn.js';
import type { z } from '../../zodRuntimePolicy.js';
import type { ProjectsListInputSchema } from '../specs/projects.js';
import type { AccountHomeContinuationInputV1 } from '../accountHomeContinuationV1.js';
import type {
  ProjectSourcesListInputV1, ProjectSourcesReadInputV1, ProjectSourcesCreateInputV1,
  ProjectSourcesCreateActionInputV1, ProjectSourceCheckoutLinkV1, ProjectSourceV1,
  ProjectSourcesUpdateInputV1, ProjectSourcesDeleteInputV1,
  ProjectSourcesMoveToTeamInputV1, ProjectSourcesMoveToTeamOutputV1,
  ProjectSourcesListOutputV1, ProjectSourcesReadOutputV1, ProjectSourcesCreateOutputV1,
  ProjectSourcesUpdateOutputV1, ProjectSourcesDeleteOutputV1,
} from '../../projects/sources/projectSourceV1.js';
import type { SessionAuthoringOpenV1, SessionAuthoringOpenResultV1 } from '../../plugins/ui/hostApiRequests.js';
import type { MachineAddSshActionId, MachinePageActionId, MachinePageActionInput } from '../specs/machineConnection.js';
import type { MachineAccessHttpActionId } from '../specs/machine/access.js';
import type { MachineVitalsActionId, MachineVitalsActionInput } from '../specs/machineVitals.js';
import type { MachineTerminalActionId, MachineTerminalActionInput } from '../specs/machineTerminal.js';
import type { PersonalHomeCreateInputSchema, PersonalHomeCreateOutputSchema } from '../specs/machineConnection.js';
import type { HomeConnectInputSchema, HomeConnectOutputSchema, HomeReconnectInputSchema, HomeReconnectOutputSchema, MachineAddCommandInputSchema, MachineAddCommandOutputSchema, MachinePairingCancelInputSchema, MachinePairingCancelOutputSchema, MachinePairingCreateInputSchema, MachinePairingCreateOutputSchema, MachineTerminalOpenInputSchema, MachineTerminalListInputSchema } from '../specs/machineConnection.js';
import type { HomeClientSelectionRequest, HomeConnectAndFocusOutputSchema } from '../specs/machineConnection.js';
import type {
  DaemonAgentInstallStartRequest, DaemonAgentInstallStartResponse,
  DaemonAgentInstallReadRequest, DaemonAgentInstallReadResponse,
  DaemonAgentInstallListResponse,
  DaemonAgentInstallCancelRequest, DaemonAgentInstallCancelResponse,
} from '../../daemon/agentInstallJobs.js';
import type { ResolvedRoleV1 } from '../../prompts/roles/rolesV1.js';
import type { RoleActionIdV1 } from '../../prompts/roles/roleActionIdsV1.js';
import type { ProjectActionIdV1 } from '../projectActionIdsV1.js';
import type { ProjectPlacementActionExecutorV1 } from './projectActionPlacement.js';
import type { ProjectDefinitionActionId } from '../projectDefinitionActionFamily.js';
import type { WorkBoardArtifactPortV1 } from '../../boards/workBoardArtifactV1.js';
import type { TodoAcceptanceActorV1, TodoClaimAttemptBindingV1, TodoSessionLinkOutputV1 } from '../../todos/todoSessionLinkV1.js';
import type { TodoLinkedEvidenceReaderV1 } from '../../todos/todoLinkedTaskV1.js';
import type { InternalTaskActionId, InternalTaskActionOutput } from '../internalTaskActions.js';
import type { ArtifactAccessActionIdV1 } from '../../artifacts/artifactAccessV1.js';
import type { ArtifactHostActionInvocationV1, LockedArtifactDocumentV1 } from '../../artifacts/artifactCollaborationActionsV1.js';
import type { SessionRoleConfigurationV1, SessionRolesV1, StartedCrewRowV1 } from '../../prompts/roles/sessionRolesSnapshot.js';
import type { ExecutionRunSendRequest, ExecutionRunCancelTurnRequest } from '../../execution/runs/index.js';
import type { ExecutionRunGetResponse } from '../../execution/runs/responseSchemas.js';
import type { ExecutionRunHostLaunchOrigin, ExecutionRunStartRequest } from '../../execution/runs/startRequest.js';
import type { ActionsSettingsV1 } from '../actionSettings.js';
import type { ScopeActionId } from '../scopeActionFamily.js';
import type { DiagnosticsActionId } from '../diagnosticsActionFamily.js';
import type {
  NotificationsNotifyMeInputV1,
  NotificationsNotifyMeResultV1,
} from '../../account/notifications/notifyMeV1.js';
import type { ReportsBoardDigestInputV1, ReportsBoardDigestPreparedV1, ReportsBoardDigestEstimateResultV1, ReportsBoardDigestSourceEstimatesV1 } from '../../reports/reportDigestActionV1.js';
import type { ActionApprovalRequestCreatedResult, ActionExecuteFailure, ActionExecuteResult, ActionOperationAcceptedResult } from '../actionExecutionResult.js';
import type { PrivateSecretContinuationV1 } from '../../approvals/privateSecretContinuationV1.js';
import type { SecretFillSettlementV1 } from '../../computer/v1.js';
import type { WorkflowWebhookInputV1Schema, WorkflowWebhookOutputV1Schema,
  WorkflowMachineCommandInputV1Schema } from '../../workflows/stepActionsV1.js';
import type { WorkflowMachineCommandRunnerOutputV1 } from '../../workflows/commandOutputV1.js';
import type { ApiTokenGrantV1, CallerInputConstraintsV1 } from '../../auth/apiTokenGrant.js';
import type { SessionAnswerConsentOutcomeV1 } from '../../sessions/permissions/questionV1.js';
import type { SessionPermissionRespondActionDecisionV1, SessionPermissionRespondRpcParamsV1, SessionQuestionHandoverChangeV1 } from '../../sessions/permissions/respondRpcParamsV1.js';
import type { AgentsBackendsListOutput } from '../agentBackendInventory.js';
import type { MachineAcpInventoryDefinition, MachineAgentExecutionStateV1, MachinesAgentsListInput, MachinesAgentsListOutput } from '../../capabilities/machineAgentInventory.js';
import type { WorkflowEventsListInputV1, WorkflowEventsListOutputV1 } from '../specs/workflowEvents.js';
import type { OrganizationPolicyLoadResult } from '../../organizationPolicy/organizationPolicyV1.js';
import type { DaemonWorkspaceFileSearchResponse } from '../../machines/workspaceFiles.js';
import type {
  ActionId,
  PluginDevLoopActionIdV1,
  RuntimeActionIdV1,
  SessionAccessActionId,
} from '../actionIds.js';
import type {
  ActionRequiredAuthority,
  ActionSurfaces,
  PublicActionInputById,
  AgentInventoryProbeInput,
  ExecutionRunPermissionRespondActionInput,
  PUBLIC_ACTION_INPUT_SCHEMAS,
  SessionTranscriptGetResult,
} from '../actionSpecs.js';
import type { AccountErasureConsentV1, OpenedAccountErasureReviewV1 } from '../../auth/accountErasureReviewBindingV1.js';
import type { HomeDomainActionIdV1 } from '../homeDomainActionFamily.js';
import type { AdmittedActionInputById } from '../actionSpecs.js';
import type { WorkspaceActionId } from '../workspaceActionFamily.js';
import type { OpenProjectInputV1, OpenProjectResultV1 } from '../../projects/openProjectV1.js';
import type { SessionTerminalActionId } from '../sessionTerminalActionFamily.js';
import type { SessionAgentTransitionRequestV1 } from '../../sessions/agentTransition.js';
import type { ConnectedServiceConfigurationActionIdV1, CONNECTED_SERVICE_CONFIGURATION_ACTION_INPUT_SCHEMAS_V1 } from '../../connect/configurationActionsV1.js';
import type { SettingsDeclarationActionIdV1 } from '../settingsDeclarationActionFamily.js';
import type { ActionPolicyActionId } from '../actionPolicyActionFamily.js';
import type { SettingsOwnerActionExecuteV1 } from '../settings/settingsOwnerActions.js';
import type { VoiceConversationActionId } from '../voiceConversationActionFamily.js';
import type { AppShellActionId } from '../appShellActionFamily.js';
import type { ScreenCaptureActionId } from '../screenCaptureActionIds.js';
import type { NotificationConfigurationActionId } from '../notificationConfigurationActionFamily.js';
import type { AppUpdateActionId } from '../appUpdateActionFamily.js';
import type { ThemeActionRequest, ThemeActionOutput } from '../themeActionFamily.js';
import type { BugReportSubmitInput, BugReportSubmitOutput } from '../specs/bugReport.js';
import type { UpdatesActionId } from '../updatesActionFamily.js';
import type { ClipboardWriteInput, ClipboardWriteResultSchema } from '../clipboardActionFamily.js';
import type { ActionUiPlacement } from '../actionUiPlacements.js';
import type { ActionDefinitionSummaryV1 } from '../actionDefinitionV1.js';
import type { ExternalActionTargetV1, ExternalActionExecutionAuthorizationV1 } from '../externalActionApi.js';
import type { MemorySearchQueryV1, MemorySearchResultV1 } from '../../memory/memorySearch.js';
import type { MemoryWindowV1 } from '../../memory/memoryWindow.js';
import type { MemorySettingsV1, MemorySettingsWriteRequestV1 } from '../../memory/memorySettings.js';
import type { MemoryStatusV1 } from '../../memory/memoryStatus.js';
import type { SearchConversationsInputV1 } from '../actionSpecs.js';
import type {
  ApprovalExecutionOriginV1,
  ApprovalRequest,
  CurrentApprovalRequest,
  ApprovalRequestV2,
  ApprovalRequestOriginV1,
  StoredApprovalRequestV2,
} from '../../approvals/approvalRequestV1.js';
import type { PluginSourceCustodyV1 } from '../../plugins/runtime/sourceCustody.js';
import type { DaemonPluginMountedInvocationV1, DaemonPluginStructuredMessageActionMountedBinding } from '../../plugins/actions/daemonInvocationV1.js';
import type {
} from '../../prompts/library/promptAssetsV1.js';
import type { ProviderConnectionId } from '../../providers/ids.js';
import type { SessionBoardActionIdV1 } from '../../sessions/board/actionIds.js';
import type { SessionBoardActionPortResultV1 } from '../../sessions/board/actions.js';
import type { SessionReadStateActionIdV1 } from '../../sessions/readState/actionIds.js';
import type { CurrentSessionPresentationActionInputV1 } from '../../sessions/presentation/currentSessionPresentationV1.js';
import type { DiscussionActionIdV1 } from '../../discussions/actionIds.js';
import type { SessionRollbackMode, SessionRollbackTarget } from '../../sessions/rollback.js';
import type { SessionListQueryV1 } from '../../sessions/listing/query.js';
import type { SessionManagerSetActionInputV1, SessionManagerSetResultV1 } from '../../sessions/follow/sessionManagerV1.js';
import type { SessionListViewV1 } from '../../sessions/awareness/action.js';
import type { WaitActionInputV1, WaitOwnerResultV1 } from '../specs/wait.js';
import type { PlanClientActionId, SessionExportInput } from '../specs/plans.js';
import type { WaitOwnerOptionsV1 } from './waitAction.js';
import type { ReviewCommentActionIdV1 } from '../../reviews/comments/actions.js';
import type { ReviewCommentPrincipalHeaderV1 } from '../../reviews/comments/actions.js';
import type {
  SubagentLifecycleDetailV1,
  SubagentRefInputV1,
  SubagentStatusV1,
} from '../../sessions/subagents/subagentRefV1.js';
import type {
  SessionHandoffAbortRequest,
  SessionHandoffCommitRequest,
  SessionHandoffPrepareTargetRequest,
  SessionHandoffPrepareTargetResumeRequest,
  SessionHandoffPrepareTargetResultGetRequest,
  SessionHandoffStatusGetRequest,
} from '../../sessions/control/handoff/handoffSchemas.js';
import type { HandoffWorkspaceActionV1 } from '../../sessions/control/handoff/workspaceSyncSchemas.js';
import type {
  WorkspaceSyncConflictResolveActionInputV1,
  WorkspaceSyncConflictsListActionInputV1,
  WorkspaceSyncConflictInspectActionInputV1,
  WorkspaceSyncConflictInspectActionOutputV1,
  WorkspaceSyncConflictPageV1,
  WorkspaceSyncRelationshipsListActionInputV1,
  WorkspaceSyncRelationshipsListActionOutputV1,
  WorkspaceSyncRelationshipWriteActionInputV1,
  WorkspaceSyncRelationshipCreateResultV1,
  WorkspaceSyncRelationshipDisableActionInputV1,
  WorkspaceSyncRelationshipDisableActionOutputV1,
  WorkspaceSyncRelationshipEnableActionInputV1,
  WorkspaceSyncRelationshipEnableActionOutputV1,
  WorkspaceSyncRelationshipFlushActionInputV1,
  WorkspaceSyncRelationshipFlushActionOutputV1,
  WorkspaceSyncRelationshipTerminateActionInputV1,
  WorkspaceSyncRelationshipTerminateActionOutputV1,
  WorkspaceSyncConflictResolutionResultV1,
} from '../../sessions/control/handoff/workspaceSyncSchemas.js';
import type { HandoffTargetReplacementApprovalV1 } from '../../sessions/control/handoff/handoffTargetReplacementApprovalV1.js';
import type { SessionContinueWithReplayRpcParams } from '../../sessions/continueWithReplay.js';
import type { SessionForkRpcParams } from '../../sessions/fork.js';
import type {
  PluginSessionInputAttachmentV1,
  PluginSessionInputSourceV1,
  SessionInputAdmissionResultV1,
  SessionInputCausalPermissionAuthorityV1,
  SessionInputWorkflowV2,
} from '../../sessions/messages/sessionInputAdmission.js';
import type { PendingMessageRequestedActionV1 } from '../../sessions/pending/pendingRequestedActionV1.js';
import type { ParticipantRecipientRoutingIdentityV1 } from '../../messages/structured/participantMessageV1.js';
import type {
  CheckpointCodeRollbackRequest,
  CheckpointCodeRollbackResult,
} from '../../sessions/control/rollback/checkpointCodeRollback.js';
import type {
  PluginPermissionGrantDismissRequestActionInputV1,
  PluginPermissionGrantGrantActionInputV1,
  PluginPermissionGrantListActionInputV1,
  PluginPermissionGrantRequestActionInputV1,
  PluginPermissionGrantRevokeActionInputV1,
} from '../../plugins/permissions/grants.js';
import type {
  PluginWebhookActionIdV1,
  PluginWebhookDeliveryMovePendingInputV1,
  PluginWebhookEndpointCheckCorrespondenceInputV1,
  PluginWebhookEndpointCredentialConfigureInputV1,
  PluginWebhookEndpointCredentialFinishRotationInputV1,
  PluginWebhookEndpointRoutingPolicyUpdateInputV1,
  PluginWebhookEndpointCredentialRotateInputV1,
  PluginWebhookEndpointDiscordRequestInputV1,
  PluginWebhookEndpointEnsureInputV1,
  PluginWebhookEndpointReadInputV1,
  PluginWebhookEndpointRetargetInputV1,
  PluginWebhookEndpointRevokeInputV1,
} from '../../plugins/webhooks/endpointV1.js';
import type {
  PluginWebhookDeliveryDiscardInputV1,
  PluginWebhookDeliveryReplayInputV1,
} from '../../plugins/webhooks/statusV1.js';
import type {
  AutomationConversationActionIdV1,
  AutomationConversationAdmitInputV1,
  AutomationConversationTargetVerifyInputV1,
  AutomationConversationTargetsListInputV1,
  AutomationEventActionIdV1,
  AutomationEventAdmitInputV1Schema,
  AutomationEventSourceStatusReportV1,
  AutomationEventSourcesListInputV1,
} from '../../automations/automationEventV1.js';
import type {
  PluginSessionHookInstallActionInputV1,
  PluginSessionHookInstallationMutationActionInputV1,
  PluginSessionHookStatusActionInputV1,
} from '../../sessions/external/hookManagementV1.js';
import type {
  SessionPermissionRemoteGrantRevokeInputV1,
  SessionPermissionRemoteGrantsListInputV1,
  SessionPermissionRemotePendingListInputV1,
  SessionPermissionRemoteRespondInputV1,
  SessionUserActionRemoteAnswerInputV1,
} from '../../sessions/permissions/v1.js';
import type {
  SessionSpawnNewInputV2,
} from '../../sessions/creation/sessionSpawnNewInputV2.js';
import type { SessionCreateOriginFieldsV1 } from '../../sessions/creation/sessionCreateOriginV1.js';
import type {
  SessionCreationDirectoryApprovalV1,
} from '../../sessions/creation/sessionCreationTargetPreparationV1.js';
import type {
  SessionSpawnNewResultV1,
} from '../../sessions/creation/sessionSpawnNewResultV1.js';
import type { AgentExecutionTargetV1 } from '../../agents/executionTargetV1.js';
import type {
  SessionCreationTagV1,
} from '../../sessions/creation/sessionCreationIdentityV1.js';
import type {
  PluginAccountDataEraseActionInputV1,
  PluginAccountDataEraseActionOutputV1,
} from '../../plugins/data/accountEraseV1.js';
import type {
  AccountSessionsSignOutEverywhereActionInputV1,
  AccountSessionsSignOutEverywhereActionOutputV1,
} from '../../auth/accountSessions.js';
import type {
  AccountApiTokensCreateActionInputV1,
  AccountApiTokenApprovalProfileActionInputV1,
  AccountApiTokensUpdateActionInputV1,
  AccountApiTokensUpdateActionOutputV1,
  AccountApiTokensCreateActionOutputV1,
  AccountApiTokensListActionInputV1,
  AccountApiTokensListActionOutputV1,
  AccountApiTokensRevokeActionInputV1,
  AccountApiTokensRevokeActionOutputV1,
  AccountApiTokensRevokeAllActionInputV1,
  AccountApiTokensRevokeAllActionOutputV1,
} from '../../auth/accountApiTokens.js';
import type {
  AccountEmailChangeRequestV1,
  AccountEmailChangeRequestResponseV1,
  AccountPasswordChangeRequestV1,
  AccountPasswordEnrollRequestV1,
  AccountPasswordMutationResponseV1,
  AccountPasswordRemoveRequestV1,
  AccountSecurityGetResponseV1,
} from '../../auth/accountSecurity.js';
import type { AutomationV3HostedEscrowSetting } from '../../automations/automationApiV3.js';
import type { AccountHistoricalEncryptionKeyForgetResultV1, AccountEncryptionAutomationTemplatesRecoverResultV1 } from '../../auth/accountSecurity.js';
import type { PluginMachineMaterializationRefV1 } from '../../plugins/availability/materializationRefV1.js';
import type { PluginSettingsAdministrationActionIdV1 } from '../../plugins/settingsAdministration.js';
import type { PluginExecutionOriginActionId } from '../pluginExecutionOriginActionFamily.js';
import type { AutomationRunCause } from '../../automations/automationRunCause.js';
import type { MachinePoolActionIdV1, MachinePoolWireInputV1 } from '../../machines/pools/actionsV1.js';
import type { ProjectWorkerActionIdV1, ProjectWorkerActionInputV1, ProjectWorkerActionOutputV1 } from '../specs/projectWorkers.js';
import type { ActionOperationActionIdV1, ActionOperationActionInputV1 } from '../specs/actionOperations.js';
import type { ActionOperationDomainRefV1, ActionOperationObservationV1, ActionOperationProgressStepV1 } from '../operations/v1.js';
import type { EphemeralRunnerActionIdV1 } from '../../ephemeralRunner/actionIdsV1.js';
import type {
  WorkflowActionInputSchemasV1,
  WorkflowActionOutputSchemasV1,
} from '../../workflows/actionsV1.js';
import type { WorkflowAcceptedAuthorizationV1, WorkflowApprovedOperationV1, WorkflowRunStartedByV1 } from '../../workflows/workflowDefinitionV1.js';
import type { WorkflowActionFailureV1 } from '../../workflows/workflowProgressV1.js';
import type { WorkflowActionIdV1, WORKFLOW_DEFINITION_DELETE_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '../actionIds.js';
import type { ArtifactRevisionV1 } from '../../artifacts/artifactRevisionV1.js';

export type {
  ActionExecuteFailure,
  ActionExecuteResult,
} from '../actionExecutionResult.js';

export type ActionPreparedInvocation = Readonly<{
  run: () => Promise<ActionExecuteResult>;
}>;

export type ActionPrepareOptions = Readonly<{
  /** Inspect the normalized review before creating approval custody. Running still admits ordinary review. */
  reviewOnly?: true;
  /** Retain birth data during the Session issuer’s pre-sign pass with reviewOnly so the signed start can check the folder. */
  retainSessionBirth?: true;
  /** Resolve workflow approval during prepare when the caller already recorded its invocation and will not dispatch the prepared effect. */
  resolveWorkflowApproval?: true;
}>;

/** Host-local operation presentation; normalizedInput is never a provider/tool-result projection. */
export type ActionPreparedOperation = Readonly<{
  actionId: ActionId;
  normalizedInput: unknown;
  inputDigest: string;
  summary: string;
  /** The repository a Git operation is about, read before it is confirmed. */
  scmRepository?: import('../specs/scmApproval.js').ScmApprovalRepository;
  safety?: import('../safetyVocabulary.js').ActionSafety;
  irreversible: boolean;
  canConfirmInFlow: boolean;
  sessionTargetsV1?: import('../sessionTargetV1.js').ActionResolvedSessionTargetsV1;
  /** Agent-start admission decided during this preparation; a signing host carries it in the Session origin. */
  agentStartAdmission?: NonNullable<import('../../rpc/socket.js').SessionActionRpcOriginV1['agentStartAdmission']>;
  admittedSessionBirth?: Pick<ActionExecutorContext, 'admittedSessionRolesV1' | 'admittedPresetSecretBindingsV1' | 'sessionCreationDefaults' | 'approvedLaunchProfile'>;
}>;

/**
 * Exact host-local routing identity for a Session Action dependency.
 *
 * This is not Action input or a Home-local wire identity: the host resolves a
 * natural reference against its authoritative selected corpus, then carries
 * the resulting tuple to the mutation/navigation owner without re-inferring a
 * Home from focus.
 */
export type ActionSessionAddress = Readonly<{
  serverId: string;
  sessionId: string;
}>;

/** What tells one Session a natural reference could mean from another, as far as its reader knows it. */
export type ActionSessionReferenceCandidate = ActionSessionAddress & Readonly<{
  title?: string;
  locationLabel?: string;
  serverName?: string;
  updatedAt?: number;
}>;

export type ActionSessionReferenceResolution =
  | Readonly<{ kind: 'unique'; address: ActionSessionAddress }>
  | Readonly<{ kind: 'ambiguous'; candidates: readonly ActionSessionReferenceCandidate[] }>
  | Readonly<{ kind: 'mismatch' }>
  | Readonly<{ kind: 'none'; sessions?: ReadonlyArray<Readonly<{ title: string }>> }>
  | Readonly<{ kind: 'incomplete' }>;

export type ActionPrepareResult =
  | Readonly<{ kind: 'ready'; invocation: ActionPreparedInvocation; operation?: ActionPreparedOperation }>
  | Readonly<{ kind: 'settled'; result: ActionExecuteResult }>;

export type RuntimeActionExecutionFamily =
  | 'computer'
  | 'browser'
  | 'localServices'
  | 'peerMediation'
  | 'devices.simulator';

export type RuntimeActionDisabledReason = 'runtime_family_unimplemented';

export type ScmActionId = Extract<ActionId, `scm.${string}`>;

export type ScmActionExecute = (args: Readonly<{
  actionId: ScmActionId;
  input: unknown;
  context: ActionExecutorContext;
  /** Host-private finite provider child; the issuer retains this admitted root and requester. */
  executeHostingProviderAction?: (
    action: Readonly<{ pluginId: string; localId: string }>,
    input: import('../../json/strictJsonValue.js').JsonValue,
    purposeBindingSelection?: Pick<import('../../connect/connectedAccountInvocationPurposeBinding.js').ConnectedAccountInvocationPurposeBinding, 'purposes' | 'purposeBindings'>,
  ) => Promise<ActionExecuteResult>;
  /**
   * Re-enter the exact current Action boundary for SCM's source reads and run
   * admission. This carries the original host-stamped context; it is not a
   * second dispatcher, Session adapter, or execution-run service.
   */
  executeCanonicalAction: (
    actionId: Extract<ActionId, 'execution.run.start' | 'execution.run.get' | 'execution.run.send' | 'execution.run.ensure' | 'session.message.send' | 'action.invoke' | 'action.operations.get' | 'scm.pullRequest.openCompose'>,
    input: unknown,
    options?: Readonly<{
      requiredContributedActionDangerLevel?: 'safe';
      /** A saved generation receipt owns the nested Start after the caller disconnects. */
      startOwnedBySavedResult?: true;
      /** Host-composed question shown instead of its evidence-bearing Agent prompt. */
      sessionMessageDisplayText?: string;
      /** Saved-scope proof stamped by the admitted SCM host, never public Action input. */
      scmRefineInputAuthorization?: ExternalActionExecutionAuthorizationV1;
      /** The saved walkthrough stops that host-composed question is about; stamped on the Session message. */
      sessionMessageScmWalkthroughQuestion?: ScmWalkthroughQuestionMetaV1;
    }>,
  ) => Promise<ActionExecuteResult>;
}>) => Promise<unknown>;

/**
 * Host-stamped provenance for a plugin caller of a canonical Action.
 *
 * `contributionLocalId` is optional exclusively for pre-provenance in-process
 * callers. It is never accepted from Action input and must not be invented by
 * downstream consumers when absent.
 */
export type ActionPluginCaller = Readonly<{
  kind: 'plugin';
  pluginId: string;
  contributionLocalId?: string;
  /** Original SDK descriptor, descriptive only; never authorization or durable origin data. */
  contributionQualifiedId?: string;
  /** Host-stamped originating surface; the immediate Action surface owns authorization, and Session placement reads `background` as Bots & channels work. */
  originSurface?: Exclude<keyof ActionSurfaces, 'plugin' | 'rpc'> | 'background';
  /** Exact host-stamped process-local plugin occurrence. */
  occurrenceId?: string;
  /** Transport family stamped by the host alongside live occurrence provenance. */
  mountedInvocationKind?: DaemonPluginMountedInvocationV1['kind'];
  /** Durable source custody for owners that freeze replay provenance. */
  sourceCustody?: PluginSourceCustodyV1;
  /** Live Account declaration correspondence; durable approvals project their own closed caller shape. */
  pluginVersion?: DaemonPluginStructuredMessageActionMountedBinding['pluginVersion'];
  /** Exact materialization stamped at the live plugin Action edge. Grant approvals retain it separately. */
  materialization?: PluginMachineMaterializationRefV1;
  /** Descriptive host-stamped initiating provenance; never plugin authorization or Action input. */
  initiatingCaller?: ActionCaller;
  /** Bounded admitting starter frozen for durable approval replay; never authorization. */
  startedBy?: WorkflowRunStartedByV1;
}>;

/**
 * Closed host-stamped provenance for one Automation Run. It is never Action
 * input: only the Automation/Session transport owner can attach it to an
 * existing Action execution context.
 */
export type ActionAutomationRunCaller = Readonly<{
  kind: 'automationRun';
  runId: string;
  automationId: string;
  /** Exact immutable provenance frozen by canonical Run admission. */
  cause: AutomationRunCause;
}>;

/**
 * Closed host-stamped provenance for an admitted Workflow Run. The binding is
 * private Run content and can only be attached by the daemon after opening the
 * exact accepted envelope; neither Workflow nor nested Action input carries it.
 */
export type ActionWorkflowRunCaller = Readonly<{
  kind: 'workflowRun';
  runId: string;
  /** Automation identity and occurrence cause from the accepted Run, when it has Automation provenance. */
  automation?: Readonly<Pick<ActionAutomationRunCaller, 'automationId' | 'cause'>>;
  /** Admitted Run audience from the host. Null is Account-private; absent means the audience was not carried. */
  visibleTeamId?: string | null;
  /** Saved definition identity frozen by Run admission; absent for unsaved sources. */
  workflowId?: string;
  authorization: WorkflowAcceptedAuthorizationV1;
  /** Exact source accepted for a root Improve continuation. */
  reviewImproveSource?: NonNullable<import('../../workflows/workflowDefinitionV1.js').WorkflowAcceptedOriginV1['reviewImproveSource']>;
  /** Exact person retained in the accepted origin; never a Session or an authority grant. */
  authenticatedStarterV1?: NonNullable<import('../../workflows/workflowDefinitionV1.js').WorkflowAcceptedOriginV1['authenticatedStarterV1']>;
  /** The admitted person's Session Action policy, without present-person authority. */
  authenticatedStarterPolicySurface?: Extract<keyof ActionSurfaces, 'cli' | 'ui'>;
  /** This step stands in a version that the Run's owner or their own Agent saved. Live only, never stored. */
  stepSavedByOwner?: true;
  /** The Run's owner said yes to its start: an Agent asked them, or they started it through a plugin's Action. Live only, never stored. */
  startApprovedByOwner?: true;
  /** The Run's owner pressed Run now on its trigger. Weighs as much as a trigger they switched on. Live only, never stored. */
  invokedByOwner?: true;
  /** Host-owned contained invitation; the Workflow retains ordinary Session startup. */
  discussionModelReservation?: Readonly<{ discussionId: string; participantSlotId: string; policySurface?: keyof ActionSurfaces }>;
}>;

export type ActionCaller =
  | Readonly<{ kind: 'host' }>
  /** Host-stamped authenticated Session agent; never supplied as Action input. */
  | AgentStartSessionCallerV1
  | ActionPluginCaller
  | ActionAutomationRunCaller
  | ActionWorkflowRunCaller;

/**
 * Narrow host adapter seam for the existing committed-runtime contributed
 * Action invoker. Selection/currentness/cancellation remain with that owner;
 * the canonical ActionExecutor only validates and admits `action.invoke`.
 */
export type InvokeContributedAction = (request: Readonly<{
  action: import('../../plugins/contributionIdentity.js').PluginContributionIdentityV1;
  input: unknown;
  /** Exact answering client, separate from contributed business input. */
  clientId?: string;
  context: ActionExecutorContext;
  /** Opaque committed Message identity, never caller-authored disclosure text. */
  messageActionReference?: import('../../sessions/messages/messageActionReferenceV1.js').MessageActionReferenceV1;
  approvalExecutionOrigin?: ApprovalExecutionOriginV1;
  /** Host-only source-read constraint, enforced against the leased manifest. */
  requiredDangerLevel?: 'safe';
  /** Existing credentialed host reader; never contributed business input. */
  resolveEnvironmentApprovalScope?: ActionExecutorDeps['resolveEnvironmentApprovalScope'];
  signal?: AbortSignal;


}>) => Promise<ActionExecuteResult>;

/**
 * One canonical host-authenticated webhook endpoint operation. The Action
 * executor validates the exact input schema for `actionId` before this crosses
 * into the webhook endpoint owner.
 */
export type PluginWebhookActionArgs = Readonly<{
  actionId: PluginWebhookActionIdV1;
  input:
    | PluginWebhookEndpointEnsureInputV1
    | PluginWebhookEndpointReadInputV1
    | PluginWebhookEndpointRevokeInputV1
    | PluginWebhookEndpointRetargetInputV1
    | PluginWebhookEndpointCheckCorrespondenceInputV1
    | PluginWebhookEndpointDiscordRequestInputV1
    | PluginWebhookDeliveryMovePendingInputV1
    | PluginWebhookDeliveryReplayInputV1
    | PluginWebhookDeliveryDiscardInputV1
    | PluginWebhookEndpointCredentialConfigureInputV1
    | PluginWebhookEndpointCredentialRotateInputV1
    | PluginWebhookEndpointCredentialFinishRotationInputV1
    | PluginWebhookEndpointRoutingPolicyUpdateInputV1;
  caller: NonNullable<ActionExecutorContext['actionCaller']>;
  /** Sent with a person-only operation that no present person started, so the Home can refuse it. */
  authorityCeiling?: 'account_automation';
  signal?: AbortSignal;
}>;

export type AutomationEventActionArgs = Readonly<{
  actionId: AutomationEventActionIdV1;
  input:
    | AutomationEventSourcesListInputV1
    // Admission parses the payload itself, so a caller may hand over any JSON it holds.
    | Readonly<Omit<z.input<typeof AutomationEventAdmitInputV1Schema>, 'payload'> & { payload: import('../../json/strictJsonValue.js').JsonValue }>
    | AutomationEventSourceStatusReportV1;
  caller: ActionPluginCaller;
  /** Original admitted requester when entered through the Action executor. */
  context?: ActionExecutorContext;
  signal?: AbortSignal;
}>;

/**
 * Canonical Automation conversation boundary. The host stamps the plugin
 * caller; the Action declaration selects the permitted plugin caller and the
 * Automation owner verifies current materialization for target reads and
 * occurrence admission.
 */
export type AutomationConversationActionArgs = Readonly<{
  actionId: AutomationConversationActionIdV1;
  input:
    | AutomationConversationTargetsListInputV1
    | AutomationConversationTargetVerifyInputV1
    | AutomationConversationAdmitInputV1;
  caller: ActionPluginCaller;
  /** Invocation routing/request identity for hosts that delegate to the canonical daemon owner. */
  context?: ActionExecutorContext;
  signal?: AbortSignal;
}>;

export type SessionPermissionRemoteActionId =
  | 'session.permission.remote.pending.list'
  | 'session.permission.remote.respond'
  | 'session.user_action.remote.answer'
  | 'session.permission.remote.grants.list'
  | 'session.permission.remote.grants.revoke';

export type SessionPermissionRemoteActionArgs =
  | Readonly<{
      actionId: 'session.permission.remote.pending.list';
      input: SessionPermissionRemotePendingListInputV1;
      caller: ActionCaller;
      context?: ActionExecutorContext;
      serverId?: string | null;
      signal?: AbortSignal;
    }>
  | Readonly<{
      actionId: 'session.permission.remote.respond';
      input: SessionPermissionRemoteRespondInputV1;
      caller: ActionCaller;
      context?: ActionExecutorContext;
      serverId?: string | null;
      signal?: AbortSignal;
    }>
  | Readonly<{
      actionId: 'session.user_action.remote.answer';
      input: SessionUserActionRemoteAnswerInputV1;
      caller: ActionCaller;
      context?: ActionExecutorContext;
      serverId?: string | null;
      signal?: AbortSignal;
    }>
  | Readonly<{
      actionId: 'session.permission.remote.grants.list';
      input: SessionPermissionRemoteGrantsListInputV1;
      caller: ActionCaller;
      context?: ActionExecutorContext;
      serverId?: string | null;
      signal?: AbortSignal;
    }>
  | Readonly<{
      actionId: 'session.permission.remote.grants.revoke';
      input: SessionPermissionRemoteGrantRevokeInputV1;
      caller: ActionCaller;
      context?: ActionExecutorContext;
      serverId?: string | null;
      signal?: AbortSignal;
    }>;

/** Caller facts retained after client Action admission, never inferred by its transport. */
export type AdmittedClientActionContext = ActionExecutorContext & Readonly<{
  surface: keyof ActionSurfaces;
  authority: ActionRequiredAuthority;
}>;

type WorkflowPreparedBrowserFailure = Readonly<{
  reason: 'browser_request_unanswered' | 'browser_request_rules_unsupported';
  reasonMessage: string;
}>;

export type RetainWorkflowBrowserRules = (
  finish: () => Promise<WorkflowPreparedBrowserFailure | undefined>,
  read: () => WorkflowPreparedBrowserFailure | undefined,
  browserSessionId: string,
  inherit: (childBrowserSessionId: string, expected: BrowserRequestRulesV1, retain: RetainWorkflowBrowserRules, owner: object) => boolean,
) => void;

export type ActionExecutorContext = Readonly<{
  /** Sender-owned transcript custody. Only the Session runner can describe its tool input. */
  sessionAllowedActionHistory?: Readonly<{
    sessionId: string;
    describeToolInput?: true;
    commit: (invocationId: string, event: import('./coreInvocation.js').SessionAllowedActionEvent) => Promise<void>;
  }>;
  /** Host-local proof from the requester installation's opened private answer. */
  verifiedRunSecretAnswer?: true;
  /** Host-local signal from the source Session's explicit Stop for this send. */
  sessionReplyStopSignal?: AbortSignal;
  /** Workspace prepared by the receiving daemon for this execution. */
  admittedArtifactWorkspace?: Readonly<{ sessionId: string; machineId: string; directory: string; requiresManagedTarget: boolean }>;
  /** Base source already chosen by the hosted Start before native Session placement. */
  sessionStartBaseProvenance?: import('../../sessions/creation/sessionStartProvenanceV1.js').SessionStartProvenanceV1['base'];
  /** Task owner's start already admitted for this host invocation, never an Action argument. */
  admittedTaskStart?: import('../internalTaskActions.js').InternalTaskStartAdmissionV1;
  /** The executed preparation an approved Browser effect must still find alive. */
  preparedBrowserRules?: BrowserRequestRulesV1;
  /** The originating App card must deliver its marked question through the active Session. */
  liveQuestionAnswer?: true;
  /** Host-local Browser ownership ends at the owning Workflow invocation settlement boundary. */
  browserRequestRulesRun?: Readonly<{
    observeOutsideServiceOrigin?: (origin: string) => void;
    suiteRules?: Readonly<{ browserSessionId: string; rules: BrowserRequestRulesV1 }>;
    /** Root-owned, host-local outside service recording. */
    answerRecording?: Readonly<{
      retain(recording: Readonly<{
        finish(signal?: AbortSignal): Promise<import('../../workflows/workflowProgressV1.js').WorkflowAnswerRecordingV1
          | import('../../workflows/workflowProgressV1.js').WorkflowSuiteAnswerRecordingResultV1>;
        dispose(): void;
        count(): number;
      }>): Promise<boolean>;
      browserClosed(count: number): Promise<void>;
    }>;
    automaticBrowser?: {
      pendingOpens: Set<Promise<unknown>>;
      film?: {
        requesterAccountId: string;
        noteUnavailable?(reasonCode: string): void;
        retainFinish(handle: Readonly<{
          finish(onSourceStopped: () => void): Promise<
            | Readonly<{ kind: 'unavailable'; reason: import('../../browser/recording/v1.js').BrowserRecordingOutcomeReasonV1 }>
            | Readonly<{ kind: 'captured'; recordingId: string; mime: string; path: string; originMs: number;
              chapters: readonly import('../../browser/recording/v1.js').BrowserWorkflowFilmActionChapterV1[];
              discard(): Promise<void> }>
          >;
          discard(): Promise<void>;
        }>): void;
        started?: true;
      };
      finish?: () => Promise<void>;
    };
    workspace: Readonly<{ directory: string; machineId: string }>;
    retain: RetainWorkflowBrowserRules;
  }>;
  /** Mapped values from a Workflow check's admitted crossing. Never Action/RPC input. */
  workflowRunNowInputs?: import('../../workflows/workflowReferenceV1.js').WorkflowResolvedInputsV1;
  /** Exact Document operand from a Review-owned accepted Workflow. Never Action/RPC input. */
  workflowReviewDocument?: import('../../workflows/builtins/reviewAndConverge.js').ReviewWorkflowDocumentV1;
  /** Passive Review reads shared by sibling leaves within one live parallel admission. */
  reviewEngineAdmissionReads?: import('./review/engineAdmission.js').ReviewEngineAdmissionReadsV1;
  /** Host-local declaration read for Workflow materialization. Grants no execution authority. */
  workflowActionContractRead?: true;
  /** Host-only handoff from an admitted Board source to the signed Workflow Usage writer. */
  retainBoardDigestSourceUsage?: (usage: Promise<import('../../workflows/workflowProgressV1.js').WorkflowPaidWorkSourceV1 | undefined>) => void;
  /** Host-local tool adaptation. The placement owner supplies its current declaration. */
  prepareContributedToolInput?: (definition: Pick<import('../actionDefinitionV1.js').ActionDefinitionV1,
    'id' | 'surfaces' | 'contextualDefaults'>) => Readonly<{ ok: true; input: unknown }> | ActionExecuteFailure;
  /** Presets carried by this held Workflow Run's requester. Never Action/RPC input. */
  readHeldWorkflowRunStartPreset?: (id: string) => import('../../profiles/read.js').AiLaunchProfile | null;
  /** The computer this executor runs on, set by its host. Never Action/RPC input. */
  runtimeActionMachineId?: string;
  /** Host-admitted transcript mode of the originating Session, never supplied in Action input. */
  sourceSessionEncryptionMode?: 'plain' | 'e2ee' | 'unknown';
  /** Local projection of effects already dispatched by the requester-side Setup batch. */
  onTeamSetupBatchProgress?: (progress: import('../../teams/setupBatchV1.js').TeamSetupBatchProgressV1) => void;
  /** App blocks from the accepted Setup Run, private to the signed native invocation. */
  machineSetupAppBlockIds?: readonly string[];
  /** Per-selection native launch projection decided by Agent admission; never Action/RPC input. */
  reviewReviewerLaunchInputs?: Readonly<Record<number, Readonly<Record<string, unknown>> & Readonly<{ intent?: import('../../execution/runs/runPrimitives.js').ExecutionRunIntent; workspaceWrites?: RoleWorkspaceWritesV1 }>>>;
  /** The sending client opens the previous Run's reviewer choice locally, before issuing the native request. */
  reviewNewRoundChoicesReceipt?: string;
  /** Host-local continuation of Improve's source Session read. Never included in Session status output. */
  captureReviewSessionStartSettings?: (setting: import('../../sessions/creation/sessionStartProvenanceV1.js').SessionStartSettingsV1[string] | undefined) => void;
  /** Host-local read of the Session repair allowance; the ordinary one when somebody else owns the Session. Never Action/RPC input or output. */
  captureSessionAutomaticFixRounds?: (rounds: number | null) => void;
  /** Host-local: automatic work reads a Run it then acts on only under a key the Account made. Never Action/RPC input. */
  accountMadeRunContentOnly?: true;
  /** Host-local retained Workflow read used by deployment target role admission. */
  readWorkflowInvocation?: Parameters<NonNullable<ActionExecutorDeps['prepareDeploymentTeardown']>>[0]['readWorkflowInvocation'];
  /** Opened requester Start operand; never part of public Action input. */
  serviceDatabaseFinding?: import('../../automations/serviceDatabaseFindingEvidenceV1.js').ServiceDatabaseFindingStartV1;
  /** Opened requester registry-read operand; never part of public Action input. */
  registryThemeContent?: import('../externalActionApi.js').ExternalActionRequestEnvelopeV1['registryThemeContent'];
  /** Host-private admission shared by direct dispatch, prepared invocation and approved continuation. */
  actionAutomationAdmission?: import('./actionSettlement.js').ActionAutomationInvocationV1;
  /** A pending status may publish only when the ordinary Action policy does not need an Ask. */
  omitWorkflowPendingStatusIfApprovalRequired?: true;
  /** Admitted Run cause carried privately to its child Actions. */
  workflowAutomationCause?: import('../../automations/automationRunCause.js').AutomationRunCause;
  /** Saved destination Environment owner carried by the admitted deployment leaf. */
  automaticDeploymentOwner?: Readonly<{ environmentId: string; owner: import('../../artifacts/artifactOwnerV1.js').ArtifactOwnerV1 }>;
  /** Saved source Environment owner carried by the admitted promotion leaf. */
  automaticDeploymentSourceOwner?: ActionExecutorContext['automaticDeploymentOwner'];
  /** Host-bound source Session project identity for scoped sessionAttention approval bounds. */
  sessionAttentionProjectId?: string | null;
  /** Host-only profile of the linked answer step, when it differs from the status step's profile. */
  triggeringQuestionApprovalProfileId?: string | null;
  /** Host-only decision from the status Action that produced this Run's triggering question. */
  triggeringQuestionDecision?: import('../approvalProfiles.js').ApprovalProfileSessionAttentionDecisionV1;
  /** Existing invocation's host transport, retained across contributed dispatch; never wire authority. */
  actionAutomationPort?: import('./actionAutomationAdmission.js').ActionAutomationPortV1;
  /** One lazy exact-Session origin projection shared by matching and any subsequent Ask. */
  prepareAdmittedExecutionOrigin?: () => ReturnType<NonNullable<ActionExecutorDeps['prepareApprovalExecutionOriginContext']>>;
  /** Exact host-local Preset selection for initial Pool binding; never Action/RPC input or admission authority. */
  managedPresetOrigin?: import('../../machines/managed/managedMachinePresetV1.js').ManagedMachinePresetAcquireOriginV1;
  /** Host-local acquisition for a pressed Workflow Start. Never Action or RPC input. */
  workflowComputerStart?: true;
  /** The editor's admitted Source revision, used only to select publication attachments. Never Action/RPC input. */
  openedProjectSourceForUpdate?: Readonly<{ serverId: string; accountId: string;
    source: import('../../projects/sources/projectSourceV1.js').ProjectSourceV1 }>;
  /** Mounted recipient-catalog facts, scoped to their Home. Host-only presentation; never Action/RPC input. */
  teamCredentialPresentation?: Readonly<{ serverId: string;
    sources: readonly import('../specs/teamCredentialApproval.js').TeamCredentialApprovalSource[] }>;
  /** Host-local ordinary child ingress retained by a mounted command. Never Action/RPC input or an admission bypass. */
  executeOrdinaryChildAction?: (actionId: ActionId, input: unknown,
    options?: Pick<ActionExecutorContext, 'signal' | 'externalActionTarget' | 'serverId' | 'expectedAccountId' | 'actionRequestId'> & Readonly<{
      /** The outer Action owns the Session Allow history for this invocation chain. Host-only. */
      omitSessionAllowedActionHistory?: true;
      /** Keep a mounted engine's private delivery ports; the parent executor still derives ordinary child admission. */
      execute?: (actionId: ActionId, input: unknown, context: ActionExecutorContext) => Promise<ActionExecuteResult>;
      /** The child's immediate Account plugin caller, carried in its envelope for Home to bind at issuance. */
      pluginInvocation?: Extract<import('../../plugins/actions/daemonInvocationV1.js').DaemonPluginMountedInvocationV1,
        { kind: 'clientPluginAction' }>;
    }>) => Promise<ActionExecuteResult>;
  /** Re-enters the owning executor from an already issued reviewed child. Host-only; never Action/RPC input. */
  executeHostReviewedChildAction?: (actionId: ActionId, input: unknown,
    context: ActionExecutorContext) => Promise<ActionExecuteResult>;
  /** Whether this Voice execution surface has a mounted client to answer current-UI Actions. */
  voiceActionTransport?: import('../actionSpecs.js').VoiceActionTransport;
  /** App-captured attempt for this mounted Voice invocation. Never supplied by a tool caller. */
  voiceCallAttemptId?: string;
  /** Stamped by the App's Voice share on a step in exactly the Browser tab the person shares with "See and use", so an
   * Action with `shareConsent` isn't asked again. Not Action/RPC input. */
  shareConsentGranted?: true;
  /** Host-stamped native Realtime input: ordinary Actions only, never approval decisions. Not Action/RPC input. */
  nativeRealtimeInput?: true;
  /** Host-stamped when a document an agent wrote chose this Action and its input, even if a person clicked inside it.
   * It only refuses approval decisions and never grants anything. Not Action/RPC input. */
  agentAuthoredContent?: true;
  /** Host-stamped with the request of a plugin page's own button, whose Action and input the page chose. Not Action/RPC input. */
  presentedActionControlRequestId?: string;
  /** Host-stamped with `agentAuthoredContent` on the owner's press in a document that another person wrote. What their
   * Agent would be asked for, or refused, takes the owner's answer first. Not Action/RPC input. */
  contentFromAnotherPerson?: true;
  /** Exact dependency census retained from this host's reviewed Delete click; never Action input or execution authority. */
  reviewedMachineReferences?: import('../../machines/machineReferenceCensusV1.js').MachineReferenceCensusV1;
  /** Host-private custody restored only from a validated, human-approved native review. */
  nativeServiceStartApproval?: LocalServiceStartApprovalReviewV1;
  /** Host-only, exact-invocation observer of actual credential admission. Never parsed from input. */
  recordOperationCredentialUse?: (use: import('../actionExecutionResult.js').ActionOperationCredentialUseV1) => void;
  /** Host-prepared target snapshot, retained by the existing approval origin. Never caller input. */
  sessionTargetsV1?: import('../sessionTargetV1.js').ActionResolvedSessionTargetsV1;
  /** Host-only exact routing constraint derived from validated execution options, never raw Action context/input. */
  expectedSessionAddress?: import('../sessionTargetV1.js').ActionSessionAddressV1;
  /** Host-only placement fact read from the admitted Session for target routing. */
  expectedSessionMachineId?: string;
  /** Exact Session selected for original CLI Account Pending before managed wake preparation. */
  accountPendingSessionId?: string;
  /** Host-only read admission for Coach mutations; ordinary usage.query remains progressive. Never wire input. */
  usageQueryReadiness?: 'coach_evidence' | 'public_profile';
  /** The mounted Sources controller receives its own admitted inventory before agent delivery is summarized. */
  captureUsageSourceDiscovery?: (inventory: import('../../usage/usageSources.js').UsageSourcesActionListV1) => void;
  /** Exact prepared public disclosure, retained only by the live host invocation. Never wire input. */
  publicProfilePreparedAction?: import('./publicProfileActions.js').PreparedPublicProfileAction;
  /** Cadence for the native daemon's refresh invocation. Never Action input. */
  publicProfileRefreshIntervalMs?: number;
  /** Host-local handoff of the canonical preview computation; never Action/RPC input. */
  capturePublicProfilePreview?: (preview: import('./publicProfileActions.js').PublicProfilePreviewAdmission) => void;
  /** The same mounted Editor's pending or completed preview, retained for its Publish. */
  publicProfilePreviewAdmission?: Promise<import('./publicProfileActions.js').PublicProfilePreviewAdmission | null>;
  /** Host-local disclosure review of this exact effect before approval; never Action input or execution authority. */
  reviewPublicProfilePreparedAction?: (effect: import('./publicProfileActions.js').PreparedPublicProfileAction) => Promise<boolean>;
  /** The present person's review of a prepared native Agent sign-in before it launches; never Action input. */
  reviewNativeSignInLaunch?: (review: import('../../daemon/startAgentSignIn.js').AgentSignInNativeLaunchReview) => Promise<boolean>;
  /** Prepared local public preview, under the same exact live invocation custody. */
  publicProfilePreviewResult?: ActionExecuteResult;
  /** Content-free observer installed by the host; never parsed from Action/RPC input. */
  recordActionStartDiagnostic?: (event: import('./actionStartDiagnostics.js').ActionStartDiagnosticV1) => void;
  /** Host-only observation of this invocation entering preparation or dispatch. */
  reportActionEffectDispatch?: (dispatched: boolean) => void;
  /** Deferred Team preset acquire and creator lifecycle use the installed controller's own record. */
  admitOpenedManagedPresetShare?: (
    originatingPresetId: string | undefined,
    preset: Pick<import('../../machines/managed/managedMachinePresetV1.js').ManagedMachinePresetV1, 'id' | 'owner'> | null,
    readOwnerRecord: () => Promise<import('../../teams/itemShareRecordV1.js').ItemSharesV1 | null>,
  ) => Promise<void>;
  /** Host-captured Account identity for this invocation; never Action input or RPC authority. */
  expectedAccountId?: string;
  /** Host-stamped when the calling page's code came from another person's Machine (null: nobody knows which). It only
   * refuses (`foreignPageRefusal.ts`) and never grants anything. Not Action/RPC input. */
  foreignPage?: Readonly<{ machineId: string | null; readSessionMachineId(sessionId: string): string | null | undefined }>;
  /** Host Resource custody only; never accepted from Action or RPC input. */
  machineServiceLogsResource?: Readonly<{
    expectedGeneration: string;
    /** Absent only for the first generation-constrained, approved native page. */
    sourceRevision?: string;
    observation?: Readonly<{
      signal: AbortSignal;
      emit(result: import('../../local/services/nativeLogsV1.js').ManagedServiceNativeLogResultV1,
        delivery?: 'pages'): void | Promise<void>;
      invalidate?(digest: string): void;
      retire(error?: import('../../plugins/errors.js').PluginErrorContract): void;
      accept(subscription: Readonly<{ dispose(): void | Promise<void> }>): void;
    }>;
  }>;
  /** Host-only dependency of the SAME admitted list Action; no serialized caller authority. */
  machineServicesListResource?: Readonly<{
    /** The signed Home continuation owns withdrawal for this foreign list. */
    homeOwnsEnvironmentWatch?: true;
    /** Resource reads project retained facts; only a watch additionally establishes observation. */
    observation?: Readonly<{
      signal: AbortSignal;
      invalidate(digest: string): void;
      emit?(result: import('../specs/machine/services.js').MachineServicesListResultV1, delivery?: 'pages'): void | Promise<void>;
      retire(): void;
      accept(subscription: Readonly<{ dispose(): void | Promise<void> }>): void;
    }>;
  }>;
  /** Host-only presentation constraint for this invocation; never grants authority or waives policy. */
  interactivePresentation?: 'unavailable';
  /** Acquiring Account's own readable creation preference at origination only; never Action input or RPC authority. */
  managedMachineCreationEnabled?: boolean;
  /** Host-validated readable page context; supplies no execution or storage authority. Never decoded from Action input. */
  widgetAreaContext?: Readonly<{ surface: WidgetSurfaceRefV1; values: Readonly<Record<string, readonly import('../../json/strictJsonValue.js').JsonValue[]>> }>;
  /** Effective host-stamped role policy; never accepted from Action input. */
  workspaceWrites?: RoleWorkspaceWritesV1;
  /** An SDK child of a verified, read-only contributed PAT root, stamped by the target handler. */
  admittedReadOnlyContributedAction?: true;
  /** Host-only nested source-read constraint; never accepted from Action input. */
  requiredContributedActionDangerLevel?: 'safe';
  /** Host-only current occurrence from contributed Action transport admission. */
  expectedContributedActionOccurrenceId?: string;
  /** In-process routing preference for an Account Action's exact daemon child. */
  contributedActionMachineTarget?: Readonly<{ machineId: string; availability?: 'current' }>;
  /** Verified private mounted selection for this one contributed invocation. */
  mountedSelectedActionInput?: Readonly<{
    carrier: import('../../plugins/ui/selectedActionInput.js').PluginUiSelectedActionInputCarrierV1;
    isMountedCallerCurrent(): boolean | Promise<boolean>;
    /** Open the selected change observer once the read's own admission has succeeded. */
    prepareResourceWatch?(): Promise<void>;
  }>;
  /** Host-only observation/preconditions for the SDK's ordinary ref invocation; never Action input or authority. */
  contributedActionExecutionOrigin?: Readonly<{
    expectedExecutionOrigin?: import('../../machines/administration/pluginMachineExecutionOriginV1.js').PluginMachineExecutionOriginV1;
    expectedExecutionRouting?: import('../../machines/administration/pluginMachineExecutionOriginV1.js').PluginMachineExecutionRoutingV1;
    onExecuted(origin: import('../../machines/administration/pluginMachineExecutionOriginV1.js').PluginMachineExecutionOriginV1): void;
  }>;
  /**
   * Host-only Session corpus admission. For autonomous callers,
   * `current_session` also bounds Actions that declare a current-Session
   * contextual `sessionId`. `mounted_ui` admits the Account list for a current
   * mounted plugin UI, without granting present-user execution authority.
   * Never accepted from Action input.
   */
  sessionListAccess?: 'current_session' | 'led_subtree' | 'unavailable' | 'mounted_ui';

  /**
   * Stable cryptographic Home identity observed by the host for this exact
   * connection. `serverId` remains the device-local profile/routing key; this
   * identity is the portable binding used by V2 approval artifacts.
   */
  serverIdentityId?: string;

  /** Caller cancellation for execution and interception. */
  signal?: AbortSignal;

  /**
   * Host-only hint for `workflow.run.get`: consume server-provided `usageSummary` when
   * present without launching client multi-page invocation usage walks on omission.
   */
  workflowRunUsageMode?: 'summary_only';

  /** Original receiving Machine custody, retained in-process through approval; never accepted from Action input. */
  machineAdmission?: import('../../rpc/socket.js').SocketRpcMachineAdmissionContextV1;

  /** Original host Workflow Machine custody, retained privately across consent; never an Action input or Session authority. */
  admittedHostWorkflowRequester?: Readonly<Pick<import('../../rpc/socket.js').SocketRpcMachineAdmissionContextV1,
    'actorAccountId' | 'custodianAccountId' | 'machineId' | 'installationId' | 'role'>>;

  /** Authenticated private-root identity retained in-process; never an Action/RPC DTO or persisted approval origin. */
  authenticatedLocalRootCustody?: Readonly<{
    serverIdentityId: string;
    accountId: string;
    machineId: string;
    installationId: string;
  }>;

  /** One scheduled contributed Health Action's adopted source and local observer, for handler context only. */
  admittedSavedHealthCheck?: Readonly<{
    sourceInstanceId: string;
    source: import('../../activity/usageNoticeArtifactV1.js').HealthCheckSourceConfigV1;
    environment?: Pick<import('../../deployments/deploymentActionsV1.js').DeploymentEnvironmentHeaderV1,
      'id' | 'serverId' | 'telemetryMachineId'>;
    accountId: string;
    observer: Readonly<{ machineId: string; installationId: string }>;
  }>;

  /** Invocation-local follow-up of the exact native Domain Add, retained through the parent operation. */
  deploymentDomainHealthEnrollment?: (
    domain: import('../../deployments/deploymentDomainV1.js').DeploymentDomainHeaderV1,
    context: ActionExecutorContext,
  ) => Promise<import('../../deployments/deploymentActionsV1.js').DeploymentDomainHealthCoverageV1>;

  /** Host-private current admission of the deciding human; never accepted from Action input. */
  verifyMachineAdmissionCurrent?: () => Promise<boolean>;

  /** Native acquired-file publisher of the admitting host; never JSON, RPC or delegated authority. */
  prepareFileDownload?: (input: import('../filesystemActionFamily.js').AcquiredFileDownloadInput, options: Readonly<{
      retirementSignal: AbortSignal; signal?: AbortSignal; isOccurrenceCurrent: () => boolean;
      operationAcceptance?: ActionExecutorContext['operationAcceptance'];
      operationOwnerUpdate?: ActionExecutorContext['operationOwnerUpdate'];
    }>) => Promise<import('../filesystemActionFamily.js').FileDownloadResultV1>;

  /** Finite file import owned by this admitted mounted Action. Never serialized as caller authority. */
  receiveFileUpload?: (source: import('../filesystemActionFamily.js').FileUploadSourceV1, options: Readonly<{
    signal: AbortSignal;
    retirementSignal: AbortSignal;
    operationAcceptance: NonNullable<ActionExecutorContext['operationAcceptance']>;
  }>) => Promise<Uint8Array>;

  /** Incumbent UI field/target intent, retained only in-process across its approval wait. Never Action input or RPC authority. */
  isPluginSettingsIntentCurrent?: () => boolean;

  /**
   * In-process acceptance from an admitted domain operation. The runner keeps
   * owning progress and terminal settlement after the caller receives this
   * result. Never serialized as Action input or forwarded over RPC.
   */
  operationAcceptance?: Readonly<{
    operationId: string;
    /** Actual host operation owner identity; never supplied by Action or RPC input. */
    actionId?: string;
    /** Accepted private provenance; null suppresses an unknown approver's initiating actor. */
    actor?: ActionActorV1 | null;
    /** Accepted Workflow cause retained by the operation owner, never authored Action input. */
    originRunId?: string;
    /** Same-input failed creation receipt retained by the host; never transported or accepted from Action input. */
    previousSessionCreationFailure?: Extract<SessionSpawnNewResultV1, Readonly<{ type: 'error' }>>;
    /** Provider outcome retained by this exact held restore; never Action input or RPC authority. */
    previousRestoreSnapshot?: import('../../plugins/contributions/machineProvisioners.js').MachineProvisionerSnapshotResultV1;
    /** Host-private passive birth observation, retained after an uncertain creation returns. Never transported.
     * With a time, it waits that long at most for the launch to end; without, it reads what is known now. */
    observeSessionBirth?(observe: (launchEndTimeoutMs?: number) => Promise<SessionSpawnNewResultV1 | null>): void;
    accept(result: unknown): void;
    /** Publish the admitted Session-Allow effect only after the operation settles. */
    onSessionAllowedActionSettled?(publish: (settlement: import('./coreInvocation.js').SessionAllowedActionSettlement) => Promise<void>): void;
    /** Project and release the reply once, for the original caller only. */
    acceptInitialResult?(project: () => unknown): void;
  }>;
  /** Receiving host's in-process runner port. Never serialized or accepted from Action input. */
  runActionOperation?: ActionExecutorDeps['runActionOperation'];
  /** Executor-only fan-out completions; hosts deliver these through their existing result surface. */
  onSessionTargetResult?: (event: Readonly<{
    actionId: ActionId;
    position: number;
    target: ActionSessionAddress;
    result: ActionExecuteResult;
  }>) => void;
  /** In-process notification of the request assigned to a selected Session. */
  onSessionTargetStart?: (event: Readonly<{
    actionId: ActionId;
    target: ActionSessionAddress;
    requestId: string;
    accountId?: string;
  }>) => void;
  /** Reports the accepted decision of a live Action approval to its in-process observer. */
  onActionApprovalAccepted?(artifactId: string): void;
  /** Existing operation-owner sinks, strictly in-process and never Action input. */
  operationProgress?: Readonly<{
    /** The invocation is waiting on the shared Action automation index seed. */
    automationIndexPending?(pending: boolean): void;
    update(progress: Readonly<{ label?: string; phase?: string; queueAhead?: number; current?: number; total?: number;
      approval?: ActionApprovalRequestCreatedResult; steps?: readonly ActionOperationProgressStepV1[] }>): void;
  }>;
  operationOwnerUpdate?: Readonly<{
    update(update: Readonly<{
      actor?: ActionActorV1 | null;
      state?: 'running';
      /** Actual native owner capability, not inferred from an Action's AbortSignal. */
      cancellation?: 'supported' | 'unsupported';
      /** Native effect evidence; the runner still waits for the entire handler. Never plugin JSON. */
      outcome?: ActionExecuteResult;
      progress?: Readonly<{ label?: string; phase?: string; queueAhead?: number; current?: number; total?: number;
        approval?: ActionApprovalRequestCreatedResult; steps?: readonly ActionOperationProgressStepV1[] }>;
      domainRef?: ActionOperationDomainRefV1;
      /** Display name known to the admitted Action owner, used in the existing operation title. */
      subjectLabel?: string;
      /** Null clears a previous unconfirmed outcome after actual owner evidence. */
      observation?: ActionOperationObservationV1 | null;
    }>): void;
  }>;
  /** Every supported Stop request reaches the retained owner, including retry after unconfirmed stop. */
  operationCancellation?: Readonly<{ onRequest(listener: () => void): () => void }>;

  /** Host-only passive observation sink, never serialized as Action input. */
  onWaitSnapshot?: (snapshot: unknown) => void | Promise<void>;
  /** Host-only issuance witness for callers retaining uncertain mutation custody. */
  onTransportIssued?: () => void;
  /** Host-only display projection for this Session message; never Action input. */
  sessionMessageDisplayText?: string;
  /** Associates a mounted Apply selection with its device Pending input. Never serialized as Action input. */
  reviewApplyRetrySelection?: string;
  /** Keep a Review Session input in device Pending when the Computer may have accepted it. */
  retainReviewSessionMessageForRetry?: true;
  /** Stable delivery identity of a Review's authored correction. Host only. */
  reviewCorrectionMessageIdempotencyKey?: string;
  /** Host-only walkthrough stop context for this Session message; never Action input. */
  sessionMessageScmWalkthroughQuestion?: ScmWalkthroughQuestionMetaV1;
  /** In-process observation for the caller's existing retry intent; never serialized or execution authority. */
  onSessionTargetsResolved?: (resolution: Readonly<{
    actionId: ActionId;
    input: unknown;
    targets: import('../sessionTargetV1.js').ActionResolvedSessionTargetsV1;
  }>) => void;

  /** Host-stamped caller identity. Never accepted from plugin action input. */
  actionCaller?: ActionCaller;

  /** Host-private fresh admitted Session witness for question raise/answer only. Never accepted from plugin input. */
  readSessionActionRpcOrigin?: () => import('../../rpc/socket.js').SessionActionRpcOriginV1 | null;

  /**
   * Host-stamped admission authority. Public ingress must set this explicitly;
   * it is never Action input and never inferred from a client-provided surface.
   */
  authority?: ActionRequiredAuthority;
  /** Host-stamped: the person typed this command, and their terminal sign-in carried it here. It raises no authority. */
  typedTerminalCommand?: true;
  /** Exact Session of a host-admitted person press spent by the built-in plugin Send. */
  presentUserSessionSend?: string;
  /** Host-stamped scope for an Account Action declaration's presentUserUi default. */
  mountedHostedUiAction?: true;
  /** Private approval default for direct host effects of an admitted own-Account hosted UI Action. */
  mountedHostedUiEffect?: true;
  /** A direct built-in Artifact update from an admitted host UI press. Used only for write attribution. */
  presentUserArtifactUpdate?: true;
  /** The Account surface selected its local executor before Session read admission. */
  localAccountSessionReadSet?: true;
  /** Host-stamped review required for an admitted requester App relay or a sign-in stored on another person's Machine. */
  requesterReviewRequired?: true;
  /** Private guest-Session admission. The App alone can execute this exact target. */
  requesterAppSessionAccess?: true;
  /** Host-only Session origin for a requester-sealed start on a shared Machine. */
  scopedRequesterSessionStart?: Readonly<{
    sourceMachineId: string;
    origin: import('../../rpc/socketWorkspaceSyncRoutingV1.js').SessionActionRpcOriginV1;
  }>;
  /** Host-stamped optional safe-read disposition: refuse with `approval_required` instead of creating a deferred approval Artifact. */
  refuseOnApprovalRequired?: true;

  /**
   * Exact dangerous Action whose direct-surface present-user confirmation has
   * already completed in the invoking host. This is host context, never
   * Action input, and only suppresses the default duplicate confirmation for
   * the same Action id. Persisted explicit approval requirements still win.
   */
  presentUserConfirmation?: Readonly<{
    actionId: ActionId;
    /** The admitted self-erasure review showed store cancellation links before this confirmation. */
    accountErasureStoreCancellationReviewed?: true;
    /** Host confirmation binds normalized input; Plugin Account action.invoke binds
     * the exact wrapper once when the approval is consumed. */
    inputDigest?: string;
    /** The receiving executor's reviewed consequences this confirmation answered; admitted only while they still match. */
    reviewDigest?: string;
    /** Prepared rollout operands carried beside the original compact intent. */
    reviewedDeploymentInput?: import('../../json/strictJsonValue.js').JsonValue;
    requestId?: string;
    accountId?: string;
    /** Canonical Home identity when available; local profile identity otherwise. */
    serverId?: string;
    target?: ExternalActionTargetV1 | null;
    /** The requester disclosure this confirmation answered on another person's Machine, from the confirmed review itself. */
    requesterDisclosure?: NonNullable<import('../externalActionApi.js').ExternalActionExecutionAuthorizationRequestV1['workflowRequesterConfirmation']>['requesterDisclosure'];
    /** The Workflow files the person agreed to in that review, by path. Their device sends these digests with the start. */
    agreedWorkflowFiles?: Readonly<Record<string, string>>;
  }>;

  /**
   * Verified public-API credential provenance, stamped only after bearer
   * authentication. It is never accepted from Action input or persisted as an
   * Action-owned identity.
   */
  externalActionCredential?: Readonly<{
    accountId: string;
    principalId: string;
    credentialId: string;
    parentTokenId?: string | null;
    grant: ApiTokenGrantV1;
  }>;
  /** Home-issued authorization, usable only with the exact Machine's request signature. */
  externalActionExecutionAuthorization?: ExternalActionExecutionAuthorizationV1;
  /** Host-only provenance for this invocation's verified RPC or in-process continuation. Never Action input. */
  externalActionContinuation?: true;
  /** Exact admitted public envelope retained locally for closed Project SOURCE routing. */
  originalActionEnvelope?: import('../externalActionApi.js').ExternalActionRequestEnvelope;
  /** The files an admitted start may copy, read from its signed input by the receiving daemon. Never Action input. */
  sessionCopyScope?: import('../../sessions/creation/sessionProjectFilesOpenV1.js').SessionStartCopySourceV1;
  /** Host-private proof of the opened Account root, retained only when a child asks. */
  prepareNestedApprovalKeyEvidence?: (authorization: ExternalActionExecutionAuthorizationV1) =>
    import('../externalActionApi.js').ExternalActionRequestEnvelopeV2 | undefined;
  /** Host-private Account proof for a prepared Save whose original transport contained the draft. */
  prepareDeploymentSaveApprovalKeyEvidence?: (preparedInput: unknown) =>
    import('../externalActionApi.js').ExternalActionRequestEnvelopeV2 | undefined;
  /** Encrypted App continuation of this admitted recap handoff. */
  continueHandoffRecap?: (frame: import('../../sessions/control/handoff/workspaceSyncSchemas.js').SessionHandoffRecapFrameV1)
    => Promise<import('../../sessions/control/handoff/workspaceSyncSchemas.js').SessionHandoffRecapReplyV1>;
  /** Host-only decoded setup root, retained only for this invocation's finite child purposes. */
  projectSetupSetRootInput?: import('../../projects/projectSetupSetV1.js').ProjectSetupSetInputV1;
  /** A host child projecting protected content reads without publishing or preparing recipient keys. */
  artifactReadOnly?: true;
  /** One History read's decoded prose head, delivered in-process alongside the retained revisions. */
  deliverArtifactRevisionHead?: (artifactId: string, head: Readonly<{ bodyVersion: number; body: string }>) => void;
  /** One local Action effect. Function-only custody stays outside RPC, durable approval, and Action input. */
  artifactBinaryTransfer?: Readonly<{
    expectedHomeServerId?: string;
    readOpenedWorkspaceFile?: () => Uint8Array;
    opened?: (artifactId: string, bytes: Uint8Array,
      edition?: import('../../artifacts/artifactBinaryV1.js').ArtifactBodyEditionFactsV1) => void;
    retained?: Readonly<{ bodyVersion: number; opened: (artifactId: string, bytes: Uint8Array) => void }>;
    consume?: (destination: Readonly<{ artifactId: string; expectedRevision?: import('../../artifacts/artifactRevisionV1.js').ArtifactRevisionV1;
      uploadHandle: string }>) => Readonly<{ bytes: Uint8Array; mime: string;
        committed?: (edition: Readonly<{
          revision: import('../../artifacts/artifactRevisionV1.js').ArtifactRevisionV1;
          reference: import('../../artifacts/artifactBinaryV1.js').ArtifactBlobReferenceV1;
        }>) => void;
      } & import('../../artifacts/artifactBinaryV1.js').ArtifactBodyEditionFactsV1> | undefined;
    /** In-process scheduled-media custody; only the sealed result reaches the plugin. */
    scheduledMediaHandoff?: Readonly<{
      request: Readonly<{ requesterAccountId: string; teamId: string | null; scheduledPostId: string; scheduledAt: number;
        provider: string; artifactId: string;
        revision: Readonly<{ headerVersion: number; bodyVersion: number }> }>;
      prepared: (handoff: import('../../automations/automationApiV3.js').AutomationCloudGrowthMediaHandoff) => void;
    }>;
  }>;
  /** Private in-process Social post body; Action input and result carry metadata only. */
  cloudSocialPost?: Readonly<{
    pressSchedule?: () => Promise<import('../../broker/brokerJobV1.js').SignedBrokerPressV1>;
    prepareSchedule?: (slot: Readonly<{
      automationId: string; triggerId: string; triggerRevision: number; scheduledAt: number;
    }>) => Promise<void>;
    value?: import('../../json/strictJsonValue.js').JsonValue;
    opened?: (row: Readonly<{ value: import('../../json/strictJsonValue.js').JsonValue; revision: number }> | null) => void;
    openedPage?: (page: Readonly<{ rows: readonly Readonly<{
      value: import('../../json/strictJsonValue.js').JsonValue; revision: number;
    }>[]; nextAfterId?: string }>) => void;
  }>;
  /** Host-captured authenticated Workflow operand; never accepted from public Action context. */
  workflowPreparation?: import('../externalActionApi.js').ExternalActionWorkflowPreparationV1;
  /** Process-local Machine signer; capture signs only the canonical stored approval input. */
  signExternalActionApprovalInput?: (input: Readonly<{
    actionId: ActionId; input: unknown; target: ExternalActionTargetV1; authorization: ExternalActionExecutionAuthorizationV1;
    requesterConfirmation?: import('../../approvals/approvalRequestV1.js').ApprovalRequesterConfirmationV1;
    sessionTargetsV1?: import('../sessionTargetV1.js').ActionResolvedSessionTargetsV1;
  }>) => string;

  /** Host-stamped runtime Account principal for durable approval origin capture. */
  runtimeAccountId?: string;
  /** Server-minted present person, distinct from the Bot's execution Account. Never Action input. */
  requesterApprovalDecision?: Readonly<{
    sessionId: string;
    actor: import('../../sessions/permissions/v1.js').SessionPermissionAccountUserDecisionActorV1;
    /** Host-derived display attribution lifted only after authenticated requester admission. Not authority. */
    decisionSource?: 'voice';
    /** Reuses the authenticated Session admission owner before decision/claim/effect. */
    isCurrent: () => Promise<boolean>;
  }>;
  /** Separately verified Session authority from the canonical RPC ingress; never Action input. */
  rpcSessionAuthorization?: Readonly<{ kind: 'session.write'; sessionId: string;
    /** Server-proven: Home admitted this owner-classified operation only for the Session owner. */
    authority?: 'sessionOwner' }>;
  /** Exact current runtime occurrence, when the admitted Action is Run-bound. */
  runtimeRunId?: string;
  /** In-process Run observation for the admitted caller of session.list around. */
  sessionAroundRunOptions?: import('../../sessions/awareness/aroundV1.js').SessionAroundOptionsV1;
  /** This local Run host will deliver the child Session's result to the Run. */
  sessionStartRunNamespace?: import('../../sessions/creation/sessionCreationIdentityV1.js').SessionCreationTagV1;
  runtimeRunOccurrenceId?: string;

  /**
   * Resolved public-API routing target. This stays transport metadata rather
   * than becoming Action input or a second placement decision maker.
   */
  externalActionTarget?: ExternalActionTargetV1;

  /** Host-resolved placement for an internal Workflow start or an enrolled Run's own step; the signed Action target remains unchanged. */
  workflowStartProject?: import('../../workflows/workflowWorkspaceV1.js').WorkflowProjectTargetV1;
  /** Root correction leaves supplied by the Review host for its exact Workflow child. */
  workflowReviewCorrectionStepIds?: readonly string[];
  /** Enrolled host preparation for a new managed Run, consumed only after checking for an accepted start. */
  prepareManagedWorkflowStartProject?: () => Promise<Readonly<{
    project: import('../../workflows/workflowWorkspaceV1.js').WorkflowProjectTargetV1;
    /** The person named no folder; the directory is a fresh one of this host. */
    withoutFolder?: boolean;
  }>>;
  /** Host port for the signed Pool checkout, consumed only during this start's workspace admission. */
  prepareWorkflowStartRepository?: () => Promise<string>;
  /** Already-resolved parent invocation scope, consumed only by its child Workflow start. */
  workflowStartSessionScope?: import('../../workflows/workflowSessionScopeV1.js').WorkflowSessionScopeV1;

  /**
   * Disables interception for the one action execution nested directly inside
   * a hook handler. This advisory depth-one bypass is host-owned.
   */
  bypassActionInterception?: boolean;

  /** Host-owned: the start an admitted Workflow step makes from its frozen selection. A step's own Action call never has it. */
  admittedWorkflowStepStart?: 'session.spawn_new' | 'execution.run.start';
  /** In-process only. The accepted kept Workflow's decision for its detached Agent step. */
  workflowUsageLimitRecoveryPreference?: import('../../teams/managedDefaults.js').UsageLimitRecoveryAdmissionV1;
  /** Preset provenance captured by admission for this Workflow Session start. */
  admittedWorkflowSessionPreset?: Readonly<{ profileId: string;
    revision: import('../../profiles/launchProfileRevisionV1.js').LaunchProfileRevisionV1 }>;
  /** In-process only. References from the admitted Role for a fresh detached Workflow step. */
  workflowRoleReferences?: readonly import('../../prompts/library/promptStacksV1.js').PromptStackEntryV1[];
  /**
   * Host-owned: this one plugin Action is a step whose Saved Secrets the Workflow itself names. `savedByAccountId` is
   * who saved that Workflow; a Project file has none, because its content needed the owner's approval to start.
   */
  admittedWorkflowStepSecrets?: Readonly<{ actionId: string; savedByAccountId: string | null }>;

  /** Host-owned: this step's computer came with its Run, so whoever started the Run chose it and not the Workflow. */
  workflowStepComputerFromRun?: true;

  /**
   * Used when ActionSpec input permits an optional sessionId and the caller
   * wants to default to a current/active session.
   */
  defaultSessionId?: string | null;

  /** Exact machine associated with the current session for declared contextual Action inputs. */
  defaultSessionMachineId?: string | null;

  /** The managed Machine whose folder the current Session works in, while its Agent runs on `defaultSessionMachineId`. */
  defaultSessionManagedId?: string;

  /** What the current Session's Project is named by: its key and its checkout, as the Session's host holds them. */
  defaultSessionProjectIds?: readonly string[];

  /** In-process only: the repository at a hosting service that this Session's folder is a checkout of, read on its Machine. */
  readSessionRepository?: () => Promise<import('../../scm/hostingRepositoryIdentity.js').ScmHostingRepositoryIdentityV1 | null>;

  /** Invocation-private original placement from admitted host preparation; never requester or wire authority. */
  admittedMachineTarget?: ActionPreparedMachineTargetV1;

  /**
   * Host-internal finite Project placement explicitly admitted by the outer
   * actionExecutor for this exact (actionId, machineId) invocation. Never
   * accepted from wire input or inferred from ambient executionRunTargetMachineId.
   */
  admittedProjectActionPlacement?: Readonly<{
    actionId: keyof typeof import('../projectActionIdsV1.js').PROJECT_FINITE_ACTION_RPC_METHODS_V1;
    machineId: string;
  }>;

  /** This invocation's Machine from its spec placement and admitted operand (`readActionOperandExecutionMachineV1`); Automation evidence only, never routing or wire authority. */
  admittedOperandMachineId?: string;

  /** Host-local presentation of this invocation's prepared choice; never Action/RPC input or authority. */
  onSessionCreationPrepared?: (selection: Readonly<Pick<SessionSpawnNewInputV2, 'agentTarget' | 'executionTarget'>>) => void;

  /** Host-local sources of the values already chosen in New Session. Only settled provenance crosses the wire. */
  sessionStartComposerSources?: import('../../sessions/creation/sessionStartProvenanceV1.js').SessionStartComposerSourcesV1;

  /** Requirements and Saved Secret references selected from the admitted Preset, without values. */
  admittedPresetSecretBindingsV1?: import('../../profiles/secretReferenceOverlayV1.js').AdmittedPresetSecretBindingsV1;

  /** Existing birth metadata after the requester admits the Crew and its start row. */
  admittedSessionRolesV1?: SessionRolesV1;
  /** A person's local lead-memory reader for their scoped Crew start. */
  readCrewLeadMemory?: (signal?: AbortSignal) => Promise<import('../../sessions/context/sessionContextV1.js').SessionBirthMemoryV1>;

  /** Private work settings from this Session start's durable admission. */
  admittedSessionBirthSettings?: import('../../sessions/creation/sessionStartProvenanceV1.js').AdmittedSessionBirthSettingsV1;

  /** One creation-owner context load, retained within this invocation only. */
  sessionCreationDefaults?: Readonly<{
    context: import('../../teams/managedDefaults.js').ManagedSessionDefaultsContext;
    quietReport?: import('../../teams/managedDefaults.js').LeveledSettingDecisionV1<
      import('../../teams/leveledSettingsV1.js').LeveledSettingValueV1<'coordinationHelperQuietReport'>>;
    /** Null records a start previously admitted without a Collect decision. */
    sessionMessageCollect?: import('../../teams/managedDefaults.js').SessionMessageCollectDecisionV1 | null;
    defaultPermissionMode?: SessionSpawnNewInputV2['permissionMode'];
    startSettingsApplied?: import('../../sessions/creation/sessionStartProvenanceV1.js').SessionStartSettingsV1;
    startProvenance?: import('../../sessions/creation/sessionStartProvenanceV1.js').SessionStartProvenanceV1;
    agentAccountSettingsByAgentTargetKey?: Readonly<Record<string, import('../../sessions/creation/sessionStartProvenanceV1.js').AdmittedAgentAccountSettingsV1>>;
    nearerSettings?: readonly import('../../teams/managedDefaults.js').LeveledSettingNearerLayerV1[];
    multiProviderPool?: import('../../connect/multiProviderPoolV1.js').MultiProviderPoolV1 | null;
    unavailableDefaults?: readonly ActionExecuteFailure[];
    managedPresetAcquisition?: import('../../machines/managed/actionsV1.js').ManagedAcquireInputV1;
    managedPresetControllerAccess?: import('../../machines/managed/managedMachineV1.js').ManagedControllerAccessV1;
    authoredChoices: Readonly<{
      executionTarget?: SessionSpawnNewInputV2['executionTarget'];
      agentTarget?: SessionSpawnNewInputV2['agentTarget'];
      sessionPlacement?: import('../../sessions/creation/sessionPlacementSelectionV1.js').SessionSpawnPlacementV1;
    }>;
  }>;

  /**
   * Exact machine admitted by a mounted host for an execution run.
   * This is host context rather than Action input, so an Action caller cannot
   * retarget an admitted invocation. The execution-run V2 preflight owns the
   * final exact machine selection used for V2 dispatch; attached starts retain
   * the mounted target for the transport's current-Session target check.
   */
  executionRunTargetMachineId?: string | null;
  /** Mounted host notification after the Run identity is admitted, before any composed wait. */
  onExecutionRunStarted?: (runId: string) => void;
  /** Mounted host launch provenance/correlation; never caller-supplied Action input. */
  executionRunLaunchOrigin?: ExecutionRunHostLaunchOrigin;

  /** The evaluated choices for the exact attached Session, supplied by its daemon authority. */
  sessionHelperAdmissionV1?: BoundSessionHelperAdmissionV1;
  admittedRestrictedSessionRunStart?: AdmittedRestrictedSessionRunStartV1;

  /** Host-resolved caller, baseline and roles; never accepted from Action input. */
  agentStartContext?: AgentStartContextV1;
  /** The bound Session's retained requester sign-in may start its Crew rows as local Runs. */
  retainedSessionCrewRowsAsRuns?: true;
  readRetainedCrewRunStarts?: (signal?: AbortSignal) => Promise<
    import('../../sessions/crews/crewRowStartAvailabilityV1.js').RetainedCrewRunStartsV1 | undefined>;
  /** Workflow trigger admission's caller and work policy before the recipe needs any launch facts. */
  workflowAgentStartScope?: AgentStartContextV1;
  /** Live lead Session configuration stamped by its host, never Action input. */
  sessionRoleConfiguration?: SessionRoleConfigurationV1;
  /** Admission output retained only within this executor invocation/replay. */
  /** Available places reserved by the initiating Session host. */
  agentStartWorkCapacityV1?: AgentStartContextV1['workCapacityV1'];
  /** The asking Session's loan carried by an App-approved Workflow start. */
  workflowRunWorkCapacityShareV1?: StampedStartV1['workCapacityShareV1'];
  agentStartWorkDepth?: number;
  /** Native fields filled only to validate a Workflow start before its setup opens. */
  workflowAgentDefault?: Readonly<{ actionId: string; fields: readonly string[] }>;
  /** Workflow default Session Preset projected into this background start. */
  workflowDefaultSessionPresetId?: string;
  agentStartWorkCapacityShareV1?: StampedStartV1['workCapacityShareV1'];
  /** Current-Session Crew assignment opened by the Action owner, outside authored Run input. */
  startedCrewRunRow?: StartedCrewRowV1;
  /** Role already opened with the row, including when its Run resumes after approval. */
  startedCrewRunRole?: ResolvedRoleV1;
  /** Canonical selected child role ceiling, not an Action request field. */
  agentStartWorkspaceWrites?: RoleWorkspaceWritesV1;

  /**
   * Opaque host-private permission-store binding for an in-process detached
   * Run launch. It is never Action input, serialized, or transported over RPC;
   * the owning host validates the concrete store interface before use.
   */
  executionRunPermissionRequestStore?: unknown;
  /** Initial input that owns this Workflow Action's detached Run interaction. */
  executionRunInitialLocalInputId?: string;

  /**
   * Opaque host-private exact Workflow observation sink for an in-process
   * detached Run invocation. It is never Action input or RPC wire content.
   */
  executionRunWorkflowObservationSink?: unknown;
  /** Host-private admitted Workflow identity, not caller Action input. */
  executionRunWorkflowRunId?: string;
  workflowPlanSave?: Readonly<{
    origin: import('../../todos/todoSessionLinkV1.js').TodoWorkflowPlanOriginV1;
    requesterAccountId: string;
  }>;
  /** Host-stamped accepted invocation used by protected Workflow Session input. */
  workflowSessionInput?: SessionInputWorkflowV2;
  /** Host-private accepted scope paired with the current Workflow Action invocation. */
  executionRunWorkflowScope?: NonNullable<ReviewCommentPrincipalHeaderV1['workflowScope']>;
  reviewVerification?: ReviewVerificationScopeV1;
  /** Reads private results in the accepted visitor round. This callback stays on the Machine. */
  readWorkflowVisitorVersionChoices?: (
    input: Parameters<typeof import('../../workflows/workflowVisitorReleaseV1.js').readWorkflowVisitorVersionChoicesV1>[0],
  ) => Promise<ReturnType<typeof import('../../workflows/workflowVisitorReleaseV1.js').readWorkflowVisitorVersionChoicesV1>>;
  /** Accepted host-private work observation; never Action input or execution authority. */
  requesterWorkAttributionV1?: RequesterWorkAttributionV1;
  /** Host-stamped exact input/turn cause, distinct from process ownership and never authority. */
  actionRequestAttributionV1?: ActionRequestAttributionV1;
  /** Job choices captured by the host from the accepted input of this turn. */
  workStartPreferencesV1?: WorkStartPreferencesV1;
  /** Exact renderer captured at Session admission, private to the current-UI continuation. */
  sideChatUiRouteV1?: SideChatCurrentUiRouteV1;

  /**
   * Optional explicit server routing hint. When omitted, deps may resolve serverId
   * from local caches given a sessionId.
   */
  serverId?: string | null;

  /**
   * Invocation surface (UI / voice / MCP / CLI). Used for fail-closed per-surface gating.
   */
  surface?: keyof ActionSurfaces | null;
  /** Host-private caller classification from the current Session access projection, never Action input. */
  callerSurface?: import('../actionSettings.js').ActionCallerSurfaceV1;

  /**
   * Host-stamped authority for the currently active admitted Session turn.
   * This is Action execution context only: public Action/RPC input must never
   * carry it. `null` represents an agent invocation with no current causal
   * turn and is non-authorizing.
   */
  causalPermissionAuthority?: unknown;

  /**
   * Host-stamped source Session/turn for an Agent-originated Session input.
   * This is execution context only and is never accepted from Action input.
   */
  sessionInputSource?: unknown;

  /**
   * UI placement hint (session header, command palette, etc). Used for fail-closed
   * placement gating when desired.
   */
  placement?: ActionUiPlacement | null;

  /**
   * Internal escape hatch used when executing an action *because it has already been approved*.
   *
   * When true, the executor will still enforce surface/placement enablement, but it will not
   * route the underlying action through the approvals queue again. This prevents nested
   * approvals (and recursion) when `approval.request.decide` executes an approved action
   * on the same surface that originally required approvals.
   */
  bypassApprovals?: boolean;

  /** Host-derived review author identity for canonical review-comment dispatch. */
  reviewCommentPrincipal?: ReviewCommentPrincipalHeaderV1 | null;

  /**
   * Optional provenance for approvals created from an in-transcript tool call.
   *
   * The executor validates and session-scopes this before persisting it so
   * unrelated surfaces cannot attach misleading transcript links.
   */
  approvalOrigin?: ApprovalRequestOriginV1 | null;

  /** Record named by a host's delivery of an approved Action to its Session or its new computer. It grants nothing until admission matches the record. */
  deliveredApprovalArtifactId?: string;
  /**
   * Exact present-user consent recorded by the common review owner after an
   * authenticated decision or the designed in-flow Confirm. Never accepted from Action
   * input or inferred from a persisted decision alone; requester identity stays intact.
   */
  presentUserApproval?: Readonly<{
    artifactId?: string;
    actionId: ActionId;
    requestId: string;
    inputDigest: string;
    /** A receiving executor's carried review this confirmation answered; that executor admits it only while it holds. */
    reviewDigest?: string;
    /** Verified proposal consumer; may retain stricter disclosure policy than the deciding UI. */
    requestSurface?: keyof ActionSurfaces;
    decidingAccountId?: string;
    /** Time of the canonical witnessed decision, not replay execution time. */
    decidedAtMs?: number;
  }>;

  /** Host-only: moves the person's own Team shares of a connection to what they just saved, from its former to its new fingerprint. */
  carryOwnTeamShares?: (moved: Readonly<{ connectionId: string; fingerprints: ReadonlyMap<string, string> }>) => Promise<void>;

  /** Reviewed effects of this exact Account deletion. Carries no execution authority. */
  accountErasureConsent?: AccountErasureConsentV1;

  /** The daemon's policy owner requires the receiving App to ask. Wire-only host fact. */
  approvalRequired?: true;

  /** This App child publishes through the exact original Session and executing approval. */
  approvedDiscussionSessionPublication?: Readonly<{ sessionId: string; artifactId: string }>;

  /** Host-only approved proposal reference. Original caller facts supply defaults, never execution authority or policy. */
  approvedActionReplay?: Readonly<{ artifactId?: string;
    /** The exact approved Second Opinion whose reviewers need the person's App to start. */
    requesterAppStartsReviewers?: true;
    /** Digest and disk basis from the mounted editor that prepared this Ask. */
    fileEditorReview?: import('../scopeActionFamily.js').FileEditorApprovalReview;
    /** Approved replay in the requester's App with the saved grant. */
    hostedCheckNow?: true;
    workflowRunUpdateRevision?: import('../../workflows/workflowRunStorageV1.js').WorkflowRunRevisionRecordV1;
    /** A validated App-owned approval to start this Session without the requester's sign-in. */
    scopedRequesterSessionStart?: true;
    /** Exact daemon candidate accepted by the native or Artifact review owner. */
    pluginInstallReview?: import('../actionApprovalPresentation.js').PluginInstallApprovalPendingReview;
    /** Private repository Workflow bytes retained by the ordinary person-review Artifact. */
    repositoryWorkflowReview?: import('../../json/strictJsonValue.js').JsonValue;
    /** Run capacity held by the original agent start while this approval was pending. */
    workflowRunWorkCapacityShareV1?: StampedStartV1['workCapacityShareV1'];
    /** Original signed Run inputs for a person's admitted proposal edit. */
    workflowProposalInputs?: Readonly<{ original: unknown }>;
    /** Same-requester approval decision's signed port, consumed only by the repository Start trust grant. */
    repositoryWorkflowDecisionAuthorization?: ExternalActionExecutionAuthorizationV1;
    /** Validated stored review facts; comparison evidence, never effect authority. */
    deploymentReview?: import('../../json/strictJsonValue.js').JsonValue;
    /** Original compact operands for operation matching. The prepared actionArgs still drive execution. */
    deploymentRolloutIdentity?: Readonly<{ actionId: ActionId; input: unknown }>;
    /** The Coach remedy this approval named; comparison evidence, never effect authority. */
    usageCoachRemedy?: unknown;
    /** Admitted Environment selection from the immutable approval subject. */
    environmentApproval?: Readonly<{ actionId: ActionId;
      scope: import('../actionApprovalPolicy.js').ActionEnvironmentApprovalScopeAdmissionV1['scope'] }>;
    /** Registered metadata field basis captured by the original proposal. */
    sessionStateFieldBasis?: Readonly<{ actionId: ActionId; basis: SessionStateFieldApprovalBasisV1 }>;
    /** Exact Machine selection retained from the immutable approval subject. */
    machineApproval?: Readonly<{ actionId: ActionId;
      scope: Extract<import('../actionSettings.js').ActionApprovalScopeV1, { kind: 'machine' }> }>;
    /** Exact demanded children recovered from this parent's approved preview. */
    hostReviewedChildren?: HostReviewedChildrenPlanV1;
    /** A person said yes to this Action. Its reviewed steps inherit that yes. */
    personDecision?: true;
    /** The address change the connection's own owner read and approved in this question. */
    approvedProviderAddress?: import('../../providers/connections/endpointPolicyReviewV1.js').ShownProviderAddressChangeV1;
    /** The gateway's own owner approved in this question where it runs. */
    approvedGatewayMove?: true;
    /** The validated grant approval retains its original publisher custody. */
    pluginPermissionGrantCallerMaterializationV1?: PluginMachineMaterializationRefV1;
    origin?: Pick<ApprovalExecutionOriginV1, 'authority' | 'surface' | 'caller' | 'sessionId' | 'runId' | 'accountId' | 'sessionInputSource' | 'agentStartWorkDepth'> }>;

  /** Host-only: the Profile version captured by the Session start or by the parent that prepares it. */
  approvedLaunchProfile?: import('../../profiles/launchProfileRevisionV1.js').ApprovedLaunchProfileV1;
  /** Home's original model slot identity for the host's nested Session start. */
  reservedDiscussionParticipantLaunch?: import('../../discussions/modelParticipantLaunch.js').DiscussionReservedParticipantLaunchV1
    | import('../../discussions/modelParticipantLaunch.js').DiscussionParticipantLaunchReservationV1;
  /** Host-only: the Session that already has this place in the Discussion. */
  discussionParticipantSessionId?: string;

  /** Authored first input supplied by the mounted Bot composer and sealed by the prepared birth owner. */
  botTemplatePreparedFirstInput?: import('../../sessions/creation/sessionSpawnNewInputV2.js').SessionSpawnNewInitialInputV1;
  /** Invocation-local executor port; never decoded from Action input or transport. */
  hostReviewedChild?: HostReviewedChildPortV1;
  /** Closed sending-host facts, consumed only by the authenticated admitted client continuation. */
  admittedHostReviewedChildren?: import('./hostReviewedChildrenV1.js').AdmittedHostReviewedChildrenV1;
  /** Admitted host child services; never Action input, result, approval content or RPC. */
  invocationServices?: HostReviewedChildInvocationServicesV1;

  /** Host-bound original Discussion obligation, including failures before any turn was accepted. */
  discussionReplyReturn?: DiscussionReplyReturnV1;
  /** Invocation-local Home fact carried by the host that publishes the completed native answer. */
  verifiedPersonDiscussionAnswer?: true;

  /**
   * Exact target-path evidence recovered only from an approved
   * `session.spawn_new` artifact. Public Action input never carries it.
   */
  sessionCreationDirectoryApproval?: SessionCreationDirectoryApprovalV1 | null;

  /** Target-owner preparation retained only within this spawn execution; never approval/RPC input. */
  sessionCreationPreparedTarget?: Extract<import('../../sessions/creation/sessionCreationTargetPreparationV1.js').SessionCreationTargetPreparationResultV1, { ok: true }>;
  /** Qualified receiving-host preset placement, held only for this Action. */
  sessionCreationPresetPlacement?: Readonly<{
    /** Absent when the Home makes the computer: nothing here creates it. */
    provisioner?: import('../../plugins/contributions/machineProvisioners.js').MachineProvisionerContributionV1;
    placement: NonNullable<import('../../plugins/contributions/machineProvisioners.js').MachineProvisionerContributionV1['sessionPlacement']>;
  }>;
  /** The original Session's tag on an admitted installation-sealed continuation. */
  managedContinuationSessionCreationTag?: import('../../sessions/creation/sessionCreationIdentityV1.js').SessionCreationTagV1;

  /** Exact host-only non-empty handoff target proof recovered from approval. */
  handoffTargetReplacementApproval?: HandoffTargetReplacementApprovalV1 | null;

  /** Durable approval artifact identity; distinct from the original Action request identity. */
  handoffTargetReplacementApprovalReceiptId?: string | null;

  /**
   * Current caller permission mode/intent. Used only for agent-surface
   * non-escalation; missing values fail closed to the default ordinal.
   */
  callerPermissionMode?: string | null;

  /** Host-private constraints recovered from authenticated invocation custody, never authored Action input. */
  callerInputConstraints?: CallerInputConstraintsV1;

  /**
   * Account-scoped policy for agent-surface child-session creation. Kept opaque
   * here so protocol does not own account-settings lookup.
   */
  sessionAgentSpawnPolicyV1?: unknown;
  /** Home projection for an early refusal. */
  machineDriveReach?: import('../../account/settings/sessionAgentSpawnPolicyV1.js').MachineReachV1;
  /** Original starter Machine when evaluating carried `own_machine` reach across hops. */
  machineDriveReachCallerMachineId?: string;

  /**
   * Live action settings for this invocation. Passing the concrete settings lets
   * execute-time availability report the same disabled reason as spec discovery.
   */
  /** Local projection of the requester's policy from an admitted installation box. */
  externalRequesterPolicy?: Readonly<{ actionId: ActionId; requestId: string; approvalRequired: boolean;
    /** This person's own Action settings, sent along because the receiving computer can't open their Account. */
    actionChoices?: Readonly<{ settings: ActionsSettingsV1; settingsVersion: number }>;
    providerDescribe?: import('../../providers/connections/describeProjectionV1.js').ProviderDescribeProjectionV1;
    /** The calling Session's approval facts, sealed by the host that can read that Session. */
    sessionApproval?: Readonly<{
      approvalProfileId: string | null;
      approvalProfileTeamOrGroupDerived: boolean;
      approvalProfile: import('../approvalProfiles.js').BoundApprovalProfileV1 | null;
      sessionApprovalConsents: import('../sessionApprovalConsentsV1.js').BoundSessionApprovalConsentsV1;
    }>;
    /** The Ask this decide call approves, or that this start already carries: the requester's own Settings still allow its Action. */
    approvedAsk?: Readonly<{ artifactId: string; actionId: ActionId }>;
    /** Set by the wire ingress after Home authenticated the source Session's completed admission. */
    admittedSessionCollector?: true;
  }>;
  actionsSettings?: ActionsSettingsV1 | null;
  pressedWorkflowApprovalProfiles?: readonly import('../approvalProfileActionRowV1.js').SessionApprovalProfilePolicyV1[];
  pressedWorkflowEnvelope?: import('../externalActionApi.js').ExternalActionRequestEnvelopeV1;
  /** Host-bound reference from the invoking Session/Run/step; resolved once at Action admission. */
  approvalProfileId?: string | null;
  /** Opened once by the host catalog, shared by admission and its consumers. */
  approvalProfile?: import('../approvalProfiles.js').BoundApprovalProfileV1 | null;
  /** A Workflow step's Session birth uses managed defaults while its startup Action keeps the Run policy. */
  workflowSessionUsesManagedApprovalDefaults?: true;
  /** Exact locally opened folder for a signed fresh Workflow leaf. */
  workflowSessionStartDirectory?: string;
  /** Only the receiving daemon's native effect uses these locally opened values. */
  workflowSessionStartRuntime?: Readonly<{
    environmentVariables?: import('../../sessions/creation/sessionSpawnNewInputV2.js').SessionSpawnNewActionInputV2['environmentVariables'];
    /** Portable definitions retain explicit native authentication as null. */
    connectedServices?: null;
  }>;
  /** Accepted Run checkout used when a fresh Workflow Session has no authored Project selection. */
  workflowSessionProjectWorkspace?: Pick<import('../../workflows/workflowWorkspaceV1.js').WorkflowWorkspaceDescriptorV1,
    'machineId' | 'checkoutRootPath' | 'workspaceRefId'>;
  /** Host-private Ask choice of the accepted trigger, independent of the leaf's selected profile. */
  workflowTriggerAsk?: true;
  /** Source of the explicit profile frozen on a Workflow leaf. */
  workflowApprovalProfileSource?: import('../approvalProfileIdV1.js').WorkflowApprovalProfileSourceV1;
  /** Creation provenance of the inherited profile; private host context, never authored Action input. */
  approvalProfileTeamOrGroupDerived?: boolean;
  /** Wording from the calling Session metadata for the sent answer receipt. */
  /**
   * The calling Session's own "allow for this Session" rows, bound once by the executor at
   * admission from `readSessionApprovalConsents`. Any caller-supplied value is replaced.
   */
  sessionApprovalConsents?: import('../sessionApprovalConsentsV1.js').BoundSessionApprovalConsentsV1 | null;
  /** Host-derived change to the selected profile established at Action admission. */
  approvalProfileChange?: boolean;
  /** The owner reviewed and approved this inline Workflow leaf's exact profile at start. */
  workflowStartReviewedApprovalProfile?: true;
  /** Change to a Project's saved permission defaults or Start as preset, established at admission. */
  projectSessionDefaultsPermissionChange?: boolean;
  /** Incumbent row opened by the trigger mutation owner at this invocation's admission. */
  workflowTriggerMutationAdmission?: Readonly<{ actionId: 'workflow.trigger.add'; changesProfile: boolean }>
    | Readonly<{ actionId: 'workflow.trigger.update' | 'workflow.trigger.remove';
      changesProfile: boolean;
      /** The trigger owner matched this Run's retained firing origin before approval routing. */
      exactFiringCleanup?: Readonly<{ automationId: string; triggerId: string; lifetimeSessionId: string }>;
      /** Content opened by the trigger owner for a person's mounted request to remove one Account schedule. */
      preparedScheduleRemoval?: Readonly<{
        trigger: Extract<import('../../automations/automationTriggerProjectionV1.js').AutomationTriggerDetail, { kind: 'schedule' }>;
        openedForBroker: Readonly<{
          target: import('../../workflows/triggers/triggerTargetV1.js').TriggerTargetV1;
          context: import('../../automations/automationWorkflowRecipeSchemaV2.js').WorkflowTriggerContextV1;
          storedContext?: unknown;
        }> | null;
      }>;
      row: import('../../automations/automationApiV3.js').AutomationDefinitionDetail }>;

  /** Host-only diagnostic correlation, separate from retry and approval identity. Never wire input. */
  operationRequestId?: string;
  /** Trusted creator's requirement for an approval created by this invocation. Never wire input. */
  approvalDeciderRequirement?: ApprovalRequestV2['deciderRequirement'];

  /** Stable identity for one externally retryable action invocation. */
  actionRequestId?: string | null;

  /** Resolve the existing action attempt without repeating its outward write. */
  resumeActionRequest?: boolean;
}>;

export type RuntimeActionInputById = Readonly<{
  [K in RuntimeActionIdV1]: unknown;
}>;

export type RuntimeActionResultById = Readonly<{
  [K in RuntimeActionIdV1]: unknown;
}>;

// NOTE: `RuntimeActionInputById`/`RuntimeActionResultById` map every id to `unknown`,
// so they add no static narrowing (id→input/result typing is tracked as follow-up debt).
// We therefore type `input` as plain `unknown` and keep `RuntimeActionExecuteArgs`
// NON-distributed. A distributed mapped union broke assignability at every family
// executor call site (a generic `TActionId` produced an indexed-access type that no
// longer matched the union). Keeping `TActionId` on `actionId` preserves the id union
// for call sites that narrow it at runtime.
export type RuntimeActionExecuteArgsFor<TActionId extends RuntimeActionIdV1 = RuntimeActionIdV1> =
  Readonly<{
    actionId: TActionId;
    input: unknown;
    context: ActionExecutorContext;
    /** A selection read owned by an admitted Computer Action on this executor. */
    hostInternal?: true;
    /** Host-private canonical child effects for admitted compound runtime Actions. */
    executeCanonicalAction?: (actionId:
      | 'machines.pools.get'
      | 'projects.service.placement.set'
      | 'projects.worker.status'
      | 'projects.inspect'
      | 'localServices.launcher.snapshot'
      | 'localServices.actions.stopManaged'
      | 'localServices.launcher.start', input: unknown) => Promise<ActionExecuteResult>;
  }>;

export type RuntimeActionExecuteArgs = RuntimeActionExecuteArgsFor<RuntimeActionIdV1>;

export type RuntimeActionExecute = (args: RuntimeActionExecuteArgs) => Promise<unknown>;

/**
 * Plugin-provenance External Session Action family. The low-level ephemeral
 * viewer-lease ids (`sessions.external.follow`/`unfollow`) are excluded from
 * the plugin projection by the canonical owner
 * (`PLUGIN_SURFACE_EXCLUSION_REASONS`) and therefore stay off this union;
 * `HostExternalSessionActionId` below retains their host route.
 */
export type PluginExternalSessionActionId =
  | 'sessions.external.materialize.start'
  | 'sessions.external.status.get'
  | 'sessions.external.operation.status.get'
  | 'sessions.external.operation.cancel'
  | 'sessions.external.operation.resume'
  | 'sessions.external.operation.retry'
  | 'sessions.external.operation.discard'
  | 'sessions.external.backgroundFollow.set';

/**
 * User-facing External Session operations owned by the daemon's fenced host
 * adapter. This intentionally extends, but does not replace, the narrower
 * plugin-provenance Action family: API callers never manufacture a plugin
 * identity merely to reach discovery, linking, transcript, or takeover Start.
 * The ephemeral viewer-lease ids are listed here explicitly so the released
 * host RPC/API route survives their plugin-projection exclusion.
 */
export type HostExternalSessionActionId =
  | PluginExternalSessionActionId
  | 'sessions.external.follow'
  | 'sessions.external.unfollow'
  | 'sessions.external.candidates.list'
  | 'sessions.external.candidate.delete'
  | 'sessions.external.link.ensure'
  | 'sessions.external.transcript.page'
  | 'sessions.external.transcript.readAfter'
  | 'sessions.external.takeover.start';

export type RuntimeActionDispatchArgs<TActionId extends RuntimeActionIdV1 = RuntimeActionIdV1> =
  RuntimeActionExecuteArgsFor<TActionId> & Readonly<{
    runtimeActionExecute: RuntimeActionExecute;
  }>;

export type { ApprovalQueueListItemV1, ApprovalQueueQueryPlanV1, ApprovalQueueListResultV1 } from '../../approvals/approvalRequestPublicRead.js';

type ExecutionRunActionOptions = Readonly<{
  approvalProfileId?: string | null;
  approvalProfileTeamOrGroupDerived?: boolean;
  /** The executor wrote the inherited profile into this request; the caller named none. */
  approvalProfileInherited?: true;
  serverId?: string | null;
  surface?: ActionExecutorContext['surface'];
  callerInputConstraints?: ActionExecutorContext['callerInputConstraints'];
  /** Host-only issuance witness; never serialized into the Run request. */
  onTransportIssued?: () => void;
  /** The Machine that accepted a successful Start, kept on the host. */
  onStartMachine?: (machineId: string) => void;
  /** Immutable caller facts already admitted by the outer Action executor. */
  authority?: ActionRequiredAuthority;
  actionCaller?: ActionCaller;
  runtimeAccountId?: string;
  actionRequestId?: string;
  /** Original admitted caller for the host's installed-Account custody decision; never serialized. */
  runtimeAccountContext?: ActionExecutorContext;
  externalActionCredential?: ActionExecutorContext['externalActionCredential'];
  externalActionExecutionAuthorization?: ActionExecutorContext['externalActionExecutionAuthorization'];
  /** Exact issuer context retained only across an in-process execution-run handoff. */
  reviewedChildActionContext?: ActionExecutorContext;
  /** Existing host Workflow admission, retained for native requester placement. */
  admittedHostWorkflowRequester?: ActionExecutorContext['admittedHostWorkflowRequester'];
  reviewVerification?: ReviewVerificationScopeV1;
  signExternalActionApprovalInput?: ActionExecutorContext['signExternalActionApprovalInput'];
  externalActionTarget?: ActionExecutorContext['externalActionTarget'];
  defaultSessionMachineId?: string;
  /**
   * Host-only admitted-turn authority carried to the incumbent execution-run
   * manager after the Action executor validates host context. It never enters
   * Action input or a public RPC payload.
   */
  causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
  /**
   * Permission mode after the Action owner clamps the current mutable Session
   * mode to the admitted-turn ceiling. Existing-run nested Actions and child
   * Runs must use this value instead of the historical Run mode.
   */
  effectiveCallerPermissionMode?: string;
  /**
   * The contextual Session that selected the exact daemon when the requested
   * execution-run scope is detached. This is transport context, never Action
   * input, so callers cannot retarget a run by mutating the request.
   */
  originSessionId?: string | null;
  /**
   * Host-stamped target for attached scope, or candidate before V2 capability preflight
   * returns the exact machine id. Never accepted from Action input.
   */
  targetMachineId?: string | null;
  /** Exact machine selected by the detached capability preflight. */
  exactMachineId?: string | null;
  /** Host-private in-process binding; never part of an RPC payload. */
  permissionRequestStore?: unknown;
  /** Host-private in-process Workflow observation sink; never RPC payload. */
  workflowObservationSink?: unknown;
  /** Real admitted Workflow identity, host-only even without an observation sink. */
  workflowRunId?: string;
  /** Accepted invocation Session authority, host-private alongside the Run identity. */
  workflowScope?: NonNullable<ReviewCommentPrincipalHeaderV1['workflowScope']>;
  /** In-process accepted attribution; never serialized into a Run request. */
  requesterWorkAttributionV1?: RequesterWorkAttributionV1;
  /** Absolute host-admitted delegation depth, never public Run input. */
  workDepth?: number;
  workCapacityShareV1?: StampedStartV1['workCapacityShareV1'];
  admittedRestrictedSessionRunStart?: AdmittedRestrictedSessionRunStartV1;
  startedCrewRow?: StartedCrewRowV1;
  startedCrewRole?: ResolvedRoleV1;
  /** The admitted starter of this Run, never part of the public Run request. */
  executionRunLaunchOrigin?: ExecutionRunHostLaunchOrigin;
  agentStartContext?: AgentStartContextV1;
  workspaceWrites?: RoleWorkspaceWritesV1;
  workflowTriggerAsk?: true;
  sessionAgentSpawnPolicyV1?: unknown;
  signal?: AbortSignal;
}>;

type ExecutionRunWaitActionRequest = Omit<
  z.output<(typeof PUBLIC_ACTION_INPUT_SCHEMAS)['execution.run.wait']>,
  'sessionId'
>;

type Assert<T extends true> = T;
type IsExact<Left, Right> = (
  (<Value>() => Value extends Left ? 1 : 2) extends
  (<Value>() => Value extends Right ? 1 : 2)
    ? ((<Value>() => Value extends Right ? 1 : 2) extends
      (<Value>() => Value extends Left ? 1 : 2)
        ? true
        : false)
    : false
);

// Context ingress remains unknown until Action execution validates it. This
// host-only option is that validated projection, not a second authority shape.
type _ExecutionRunActionOptionsAuthorityIsCanonical = Assert<IsExact<
  ExecutionRunActionOptions['causalPermissionAuthority'],
  SessionInputCausalPermissionAuthorityV1 | undefined
>>;

export type ExecutionRunProtocolV2Requirement = Readonly<{
  detachedScope: boolean;
  startAndWait: boolean;
  exactInputResults: boolean;
  runScopedAgentBindings: boolean;
  secretReferenceOverlay: boolean;
}>;

export type ExecutionRunProtocolV2ReadEvidence =
  | Readonly<{ ok: true; exactMachineId?: string }>
  | Readonly<{ ok: false; errorCode: string; error: string; details?: unknown }>;

export type ReviewEngineInventoryQuery = Readonly<{
  sessionId: string | null;
  machineId?: string;
  includeDisabled?: boolean;
  engineIds?: readonly string[];
  includeNarrationCapabilities?: boolean;
  scope?: import('../../reviews/reviewEngines.js').ReviewEngineScope;
  profileSelections?: readonly import('../../reviews/reviewEngines.js').ReviewEngineProfileSelection[];
  includeExecutionRunProfiles?: boolean;
  requireNativeStartReadiness?: boolean;
}>;

type WorkflowActionExecuteArgsV1 = {
  [TActionId in WorkflowActionIdV1]: Readonly<{
    actionId: TActionId;
    input: ReturnType<(typeof WorkflowActionInputSchemasV1)[TActionId]['parse']>;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  } & (TActionId extends 'workflow.definition.capture' ? {
    /** Host-private composition of authorized source reads after family admission; never serialized. */
    captureDefinition?: (context: ActionExecutorContext) => Promise<unknown>;
  } : TActionId extends typeof WORKFLOW_RUN_START_ACTION_ID_V1 ? {
    /** Host-private Artifact read using the replay admission's requester. */
    readReviewRecord?: (reviewId: string, context: ActionExecutorContext) => ReturnType<ReviewRecordPortV1['read']>;
    readReviewDocumentEdition?: (subject: import('../../reviews/reviewKindsV1.js').ReviewDocumentEditionRequestV1, context: ActionExecutorContext)
      => ReturnType<typeof import('./review/rounds.js').readReviewDocumentEditionV1>;
  } : TActionId extends typeof WORKFLOW_DEFINITION_DELETE_ACTION_ID_V1 ? {
    /** Expected revision from the already-admitted generic Artifact delete. */
    admittedArtifactDeleteRevision?: ArtifactRevisionV1;
    /** The admitted item when this device can't open it, so the delete reads no content. */
    lockedArtifact?: LockedArtifactDocumentV1;
  } : TActionId extends 'workflow.trigger.list' ? {
    /** Host-private: list Session trigger sets without pull request links, optionally limited to Goal continuation. */
    triggerSetsOnly?: true | 'keepGoing';
  } : TActionId extends typeof import('../workflowTriggerActionIds.js').WORKFLOW_TRIGGER_REMOVE_ACTION_ID ? {
    /** A Goal completion checks its admitted firing trigger without removing it. */
    checkFiringTriggerForSessionId?: string;
  } : {})>
}[WorkflowActionIdV1];

export type WorkflowActionExecuteArgs<TWorkflowActionId extends WorkflowActionIdV1 = WorkflowActionIdV1> =
  Extract<WorkflowActionExecuteArgsV1, { actionId: TWorkflowActionId }>;

/** One host port for the complete canonical Workflow Action family. */
export type WorkflowActionExecute = ((args: WorkflowActionExecuteArgs) => Promise<
  | { [TActionId in WorkflowActionIdV1]: ReturnType<(typeof WorkflowActionOutputSchemasV1)[TActionId]['parse']> }[WorkflowActionIdV1]
  | ActionExecuteFailure
>) & Readonly<{
  prepareTriggerMutation?: (args: WorkflowActionExecuteArgs<import('../workflowTriggerActionIds.js').WorkflowTriggerMutationActionId>)
    => Promise<Pick<ActionExecutorContext, 'workflowTriggerMutationAdmission'> | WorkflowActionFailureV1 | null>;
  prepareRunUpdateApproval?: (args: WorkflowActionExecuteArgs<'workflow.run.update'>) => Promise<
    | { revisionRecord: import('../../workflows/workflowRunStorageV1.js').WorkflowRunRevisionRecordV1 }
    | import('../../workflows/actionsV1.js').WorkflowRunUpdateResultV1
    | WorkflowActionFailureV1
  >;
  checkRetryApproval?: (args: WorkflowActionExecuteArgs<'workflow.run.invocations.retry'>) => Promise<WorkflowActionFailureV1 | undefined>;
  readStoredDefinition?: (args: Readonly<{
    definitionId: string;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<ReturnType<(typeof WorkflowActionOutputSchemasV1)['workflow.definition.get']['parse']> | WorkflowActionFailureV1>;
}>;

export type PluginSettingsAdministrationActionRequest = Readonly<{
  actionId: PluginSettingsAdministrationActionIdV1;
  input: unknown;
  context: ActionExecutorContext;
}>;

/** Private, finite invocation custody. Never serialized as an Action operand. */
export type ManagedBootstrapCredentialInvocationBinding = Readonly<{
  role: import('../../plugins/contributions/machineProvisioners.js').MachineProvisionerRoleV1;
  readBootstrapCredential?(registerRawForRedaction?: (value: string) => void): Promise<Uint8Array>;
  readGuestHostCredential?(): Promise<Uint8Array>;
  isCurrent(): boolean | Promise<boolean>;
}>;

/** In-process host binding supplied after the parent's ordinary Domain admission. */
export type HostReviewedChildInvocationServicesV1 = Readonly<{
  /** Parent-owned sink for already-masked child Exec output; never an Action operand. */
  deploymentBuildOutput?: (output: Readonly<{ stream: 'stdout' | 'stderr'; data: Uint8Array }>) => void;
  /** Home Stop cancels the build process while the admitted deployment can still report its result. */
  deploymentBuildSignal?: AbortSignal;
  /** Source acquisition and build boundaries observed by the upload host. */
  deploymentUploadPhase?: (phase: 'source' | 'build') => Promise<void>;
  /** Exact planned Domain fact captured by the admitted preview parent. */
  deploymentPreviewDomain?: import('../../deployments/deploymentPreviewTemplateV1.js').DeploymentPreviewDomainFactV1;
  deploymentDomainUrlFacts?: import('../../deployments/deploymentDomainContentV1.js').DeploymentDomainUrlFactsV1;
  /** Exact native Domain saved by the parent. Its reviewed setup already carries the requester's alert choices. */
  deploymentDomainHealthSetup?: Readonly<{ environmentId: string; domainId: string; targetLinkId: string }>;
  /** The accepted receipt whose executor invokes this reviewed child; the child spends it, never re-admits it. */
  deploymentAcceptedReceipt?: Readonly<{ deploymentId: string; environmentId: string; targetLinkId: string; operationId: string }>;
  /** Trusted composition callback retained by the reviewed parent; never a public spawn operand. */
  sessionCreation?: SessionCreationHostContinuationV1;
  /** The newly committed Session whose reserved Instructions entry the Copy is initializing. */
  templateInstructionsSessionId?: string;
  /** Explicit recipient inclusion for a template's new skill; never an Everywhere default. */
  templateSkillSessionId?: string;
  /** A Copy makes this item before its Session exists: it stands alone, and repeating the Copy answers with the same item. */
  templateCopySource?: string;
  /** Same host-admitted purpose seed; carried beside, never inside, child operands. */
  connectedAccountPurposeBinding?: import('../../connect/connectedAccountInvocationPurposeBinding.js').ConnectedAccountInvocationPurposeBinding;
  /** SCM-owned selected purposes; the committed target fills its own finite admission facts. */
  connectedAccountPurposeBindingSelection?: Pick<import('../../connect/connectedAccountInvocationPurposeBinding.js').ConnectedAccountInvocationPurposeBinding, 'purposes' | 'purposeBindings'>;
  /** Exact retained descriptor returned by Home admission; never a child business operand. */
  managedMachine?: import('../../machines/managed/managedMachineV1.js').ManagedMachineV1;
  managedBootstrapCredential?: ManagedBootstrapCredentialInvocationBinding;
  /** Original host operation owns the prompt and trust identity, never the native plugin. */
  managedSshHostTrust?: (carrier: Readonly<Omit<Extract<import('../../machines/managed/providerFactsV1.js').ManagedBootstrapCarrierV1,
    { kind: 'ssh' }>, 'credentialRef'>>) => Promise<void>;
  /** Retained Home creation identity, forwarded only to its existing authorization request. */
  managedContinuation?: import('../externalActionApi.js').ExternalActionExecutionAuthorizationRequestV1['managedContinuation'];
  machineConnectorSecrets?: Readonly<{
    write(input: Readonly<{
      token: Uint8Array;
      subject: Readonly<{
        provider: import('../../plugins/contributions/accessProviders.js').AccessProviderRefV1;
        connectorId: string;
      }>;
    }>): Promise<Readonly<{ grants: readonly Readonly<{
      machineId: string; installationId: string; grantRef: string;
    }>[] }>>;
  }>;
}>;

export type SessionCreationHostContinuationV1 = Readonly<{
  beforeLaunch(birth: Readonly<{
    sessionId: string; disposition: 'created' | 'rejoined'; metadataRevision?: number;
    /** Local to the preparing host, and identical to the Pending message identity. */
    preparedFirstInputLocalId?: string;
  }>): Promise<void>;
  /** Local to the preparing host until its Pending envelope is sealed. */
  preparedFirstInput?: import('../../sessions/creation/sessionSpawnNewInputV2.js').SessionSpawnNewInitialInputV1;
  hostOnboarding?: Readonly<{ botName?: string; templateName: string; templateVersion: string; authorDisplayName?: string; firstTask?: string }>;
  machineSetup?: import('../../machines/managed/machineSetupV1.js').MachineSetupV1;
  /** Exact admitted setup request; recovery consumes the signed input without recomposition. */
  machineSetupPlanInput?: import('../../machines/managed/actionsV1.js').MachineSetupPlanInputV1;
}>;

export type HostReviewedChildInvocationV1 = Readonly<{
  action: ActionId | Readonly<{ pluginId: string; localId: string }>;
  role: string;
  input: import('../../json/strictJsonValue.js').JsonValue;
  /** The existing issuer carries this separately from public child operands. */
  invocationServices?: HostReviewedChildInvocationServicesV1;
}>;

/** Domain-produced demanded effects; the executor folds their policy into the parent. */
export type HostReviewedChildrenPlanV1 = Readonly<{
  /** Omitted input means the domain supplies its concrete operand only after reservation. */
  children: readonly (Pick<import('./deploymentRoleChild.js').HostReviewedChildV1, 'action' | 'role'> & Readonly<{
    input?: import('../../json/strictJsonValue.js').JsonValue;
    /** Known operands for scope admission; the issuer binds them to the later concrete input. */
    scopeInput?: Readonly<Record<string, import('../../json/strictJsonValue.js').JsonValue>>;
  }>)[];
}>;

export type HostReviewedChildPortV1 = Readonly<{
  /** Host-only projection of the admitted reviewed parent; data alone grants no authority. */
  parent?: import('./deploymentRoleChild.js').HostReviewedParentV1;
  /** Concrete preparation facts only; invoking still requires this port's exact admitted plan. */
  preparedChildren?: readonly HostReviewedChildInvocationV1[];
  invoke(request: HostReviewedChildInvocationV1): Promise<ActionExecuteResult>;
}>;

/** An explicit original operation needs this exact target's runtime; never transported or authority. */
export type ActionMachineRuntimeDemandV1 = Readonly<{
  target: Extract<ExternalActionTargetV1, { kind: 'machine' | 'session' }>
    | (Readonly<{ kind: 'managed-machine' }> & import('../../machines/managed/managedMachineV1.js').ManagedMachineRefV1);
  serverId?: string;
  /** The Home wakes the target once it has taken this in, so the caller neither prepares nor asks for a wake; other finite work activates before its original effect. */
  activation?: 'accepted-input';
}>;

/** The original effect consumes this prepared placement through its existing exact-target owner. */
export type ActionPreparedMachineTargetV1 = Readonly<{ machineId: string; serverId?: string }>;

/** Host-local continuation after original review, with its bound reviewed-child port. */
export type ActionAdmittedExecutionV1 = Readonly<{
  actionId: ActionId;
  input: unknown;
  context: ActionExecutorContext;
  execute(context: ActionExecutorContext, target?: ActionPreparedMachineTargetV1): Promise<ActionExecuteResult>;
}>;

/** Review facts and bound operands enter the existing Artifact; execution closures stay invocation-local. */
export type HostReviewedChildrenPreparationV1 = HostReviewedChildrenPlanV1 & Readonly<{
  /** Host-only person-review floor for this exact prepared original; never a public operand or stored policy. */
  requiredByPolicy?: true;
  /** This work makes a new computer first, under this child role. Whether that is asked is decided where the children are. */
  newComputerRole?: string;
  /** This preparation requires the existing durable person decision. */
  deciderRequirement?: 'person';
  /** The person's own device keeps the answer and sends it with the start, so no other confirmation of the start answers this review. */
  answeredByRequesterDevice?: true;
  /** Host-resolved operands retained in the existing approval input for replay. */
  input?: unknown;
  /** Admitted domain content disclosed with the parent review, never an effect operand. */
  approvalPreview?: import('../../json/strictJsonValue.js').JsonValue;
  /** Display name already opened by admission for native confirmation. Never persisted or transported. */
  nativeConfirmationSubject?: Readonly<{ reference: Readonly<{ kind: 'machinePreset'; id: string; homeId: string }>; name: string }>;
  /** Enrich the admitted requester before the host binds its reviewed-child port. Never transported. */
  prepareExecutionContext?: (context: ActionExecutorContext) => Promise<ActionExecutorContext>;
  executeAdmittedAction?: (request: ActionAdmittedExecutionV1) => Promise<ActionExecuteResult>;
}>;
/** A domain's own reviewed-child preparation: a plan, its admission refusal, or nothing demanded. */
export type HostReviewedChildrenDomainPreparationV1 = HostReviewedChildrenPreparationV1 | ActionExecuteFailure | null;

/** Invocation-local ordinary child execution during domain preparation. Never transported. */
export type HostReviewedChildrenPreparationRequestV1 = Readonly<{
  input: unknown;
  context: ActionExecutorContext;
  invokeChild?: HostReviewedChildPortV1['invoke'];
}>;

/** Fresh domain-owner evidence plus its invocation-scoped continuation; never stored or transported. */
export type ActionApprovedOperationAdmissionV1 = WorkflowApprovedOperationV1 & Readonly<{
  invokeReviewedChild?: <T>(execute: (context: ActionExecutorContext) => Promise<T>) => Promise<T | ActionExecuteFailure>;
}>;

type PlanClientActionDeps = {
  [Id in PlanClientActionId | import('../actionIds.js').SupporterHomeActionIdV1]: (args: Readonly<{
    input: AdmittedActionInputById[Id];
    context: ActionExecutorContext;
  }>) => Promise<unknown>;
};

export type MachineSetupApplyPlacement = Readonly<{ machineId: string }>;

type OpenApprovalDecisionAdmission = Readonly<{ kind: 'local' | 'origin' }> | ActionExecuteFailure | null;

export type ActionExecutorDeps = Readonly<{
  readReviewManagedDefaults?: (
    selection: import('../../projects/projectSessionDefaultsSelectionV1.js').ProjectSessionDefaultsAdmissionV1,
    context: ActionExecutorContext,
  ) => Promise<import('../../teams/managedDefaults.js').ManagedSessionDefaultsContext>;
  /** Open the private input already sealed for this installation and admitted Review start. */
  readRestrictedReviewDocumentEdition?: (authorization: ExternalActionExecutionAuthorizationV1) =>
    import('../../reviews/reviewKindsV1.js').ReviewDocumentEditionV1 | undefined;
  /** Whether the message this person's turn ran for brought a name for commits. */
  hasRequesterGitIdentity?: (turn: Readonly<{ sessionId: string; accountId: string; messageId: string }>, signal?: AbortSignal) => Promise<boolean>;
  /** Captured Account host prepares one audience of private labels before the declared HTTP effect. */
  privateLabelPrepare?: (request: Readonly<{
    actionId: ActionId;
    owner: import('../../crypto/privateLabelRecipientCensusV1.js').PrivateLabelRecipientCensusOwnerV1;
    labels: readonly Readonly<{ binding: import('../../crypto/privateLabelV1.js').PrivateLabelBindingV1; value: string }>[];
    signal?: AbortSignal;
  }>, context: ActionExecutorContext) => Promise<readonly import('../../crypto/privateLabelV1.js').PrivateLabelStoredV1[]>;
  /** The Account's own record of shared accounts; absent on hosts that cannot hold it. */
  teamCredentialShareRecord?: (request: Readonly<{ actionId: ActionId }>, context: ActionExecutorContext) =>
    Promise<import('./teamCredentialShare.js').TeamCredentialShareRecordHost>;
  /** The Account's own record of whom it shares one kind of item with; absent on hosts that cannot hold it. */
  itemShareRecord?: (request: Readonly<{ actionId: ActionId; itemKind: import('../../teams/itemShareRecordV1.js').ItemShareKindV1 }>,
    context: ActionExecutorContext) => Promise<import('./itemShares.js').ItemShareRecordHost>;
  /** The keyholding host sends envelopes after the saved audience has been recorded. */
  prepareSavedSecretGrantRecipients?: (receipt: Readonly<{ resourceId: string; revision: number }>,
    context: ActionExecutorContext) => Promise<Readonly<{ preparation?: Readonly<{ status: 'pending' }> }>>;
  /** Captured keyholding host opens recipient-projected content for semantic display consumers. */
  privateLabelOpen?: (request: Readonly<{
    binding: import('../../crypto/privateLabelV1.js').PrivateLabelBindingV1;
    label: import('../../crypto/privateLabelV1.js').PrivateLabelReadV1 | null;
    readPolicy: import('../../crypto/privateLabelV1.js').PrivateLabelReadPolicyV1;
    signal?: AbortSignal;
  }>, context: ActionExecutorContext) => Promise<string | null>;
  /** Calling Session metadata reference, captured once before Action admission. */
  readActionApprovalProfileId?: (context: ActionExecutorContext) => Promise<undefined | Readonly<{
    approvalProfileId: string | null;
    approvalProfileTeamOrGroupDerived: boolean;
  }> | ActionExecuteFailure>;
  /**
   * The caller Session's consent rows: only for a host-stamped Session caller that is this host's
   * bound Session, from the same Account. Null applies none (the normal Ask).
   */
  readSessionApprovalConsents?: (context: ActionExecutorContext) => Promise<import('../sessionApprovalConsentsV1.js').BoundSessionApprovalConsentsV1 | null>;
  /** Catalog owner may hydrate on cold demand; warm admission performs one held lookup. */
  readApprovalProfile?: (id: string, context: ActionExecutorContext) => import('../approvalProfiles.js').BoundApprovalProfileV1
    | Promise<import('../approvalProfiles.js').BoundApprovalProfileV1>;
  /**
   * Host domain preparation only: no effects; null for parents with no demanded roles.
   * A result envelope settles the parent without children (an admission refusal the
   * domain reports as its own result), exactly as the bot-template preparations do.
   */
  prepareHostReviewedChildren?: (request: Readonly<{ actionId: ActionId; input: unknown;
    context: ActionExecutorContext; machineRuntimeDemand?: ActionMachineRuntimeDemandV1;
    invokeChild?: HostReviewedChildPortV1['invoke'];
    /** Existing approval owner verified this exact persisted input. */
    approvalReplay?: true;
  }>) => Promise<HostReviewedChildrenPreparationV1 | ActionExecuteResult | null>;
  prepareBotTemplateInstantiation?: (request: HostReviewedChildrenPreparationRequestV1) =>
    Promise<HostReviewedChildrenPreparationV1 | ActionExecuteResult>;
  prepareBotTemplateRelease?: (request: Readonly<{ input: unknown; context: ActionExecutorContext }>) =>
    Promise<HostReviewedChildrenPreparationV1 | ActionExecuteFailure>;
  prepareBotTemplateUpdate?: (request: HostReviewedChildrenPreparationRequestV1) =>
    Promise<HostReviewedChildrenPreparationV1 | ActionExecuteResult>;
  /** Host-private placement port. Null means this process already owns the Machine effect. */
  routeHostChildAction?: (args: Readonly<{
    actionId: ActionId;
    input: unknown;
    context: ActionExecutorContext;
    /** The original terminal already admitted this credential-free Machine effect. */
    admittedTerminalMachineEffect?: true;
  }>) => Promise<ActionExecuteResult | null>;
  /** The addressed controller discloses the exact saved alert destination without sending. */
  prepareNotificationTestApproval?: (args: Readonly<{
    input: import('../notificationConfigurationActionFamily.js').SavedHealthAlertTestApprovalReview['request'];
    context: ActionExecutorContext;
  }>) => Promise<import('../notificationConfigurationActionFamily.js').SavedHealthAlertTestApprovalReview | ActionExecuteFailure>;
  /** The receiving native Service owner reviews without copying, setup or Start. */
  prepareLocalServiceStartApproval?: (args: Readonly<{
    input: DaemonLocalServiceLauncherStartRequestV1;
    context: ActionExecutorContext;
    executeCanonicalAction?: RuntimeActionExecuteArgs['executeCanonicalAction'];
  }>) => Promise<LocalServiceStartApprovalReviewV1 | ActionExecuteFailure>;
  /** The authorized exact-Session reader returns portable evidence, never opened raw launch state. */
  readSessionWorkflowCaptureSources?: (args: Readonly<{ session: ActionSessionAddress; context: ActionExecutorContext }>) => Promise<unknown>;
  /** Existing host profile bindings; unresolved identifiers never authorize another Home. */
  resolveServerProfileScopeId?: import('../../features/payload/capabilities/serverIdentityCapabilities.js').ServerProfileScopeResolver;
  /** Authenticated source ownership, independent of the Machine executing a persisted read. */
  resolveApiTokenGrantSessionMachineId?: (args: Readonly<{
    actionId: ActionId;
    sessionId: string;
    context: ActionExecutorContext;
  }>) => Promise<string | null>;
  /** Captured Account Artifact authority; memory content and approval decisions remain canonical. */
  memoryLibrary?: import('./memoryDocumentActions.js').MemoryLibraryActionPortV1;
  usageActions?: import('./usageActions.js').UsageActionPorts;
  publicProfileActions?: import('./publicProfileActions.js').PublicProfileActionPorts;
  sharedArtifactFolderAction?: (args: Readonly<{
    actionId: import('../../prompts/library/artifactFolderActionIdsV1.js').SharedArtifactFolderActionIdV1;
    input: unknown;
    context: ActionExecutorContext;
    /** Whom this share names, for the keys it delivers. */
    shares?: import('../../teams/itemShareRecordV1.js').ItemSharesV1;
  }>) => Promise<unknown>;
  artifactFolders?: import('../../prompts/library/promptFolderActionsV1.js').ArtifactFolderActionPortV1;
  promptStacks?: import('../../prompts/library/promptLibraryCatalogV1.js').PromptLibraryStackActionPortV1;
  skillRules?: import('../../prompts/library/skillRulesActionsV1.js').SkillRulesActionPortV1;
  skillActionExecute?: (args: Readonly<{ actionId: import('../../prompts/library/skills/skillActionSchemasV1.js').SkillLibraryActionIdV1;
    input: unknown; context: ActionExecutorContext }>) => Promise<unknown>;
  skillMachineActionExecute?: (args: Readonly<{ actionId: import('../../prompts/library/skills/skillActionSchemasV1.js').SkillMachineActionIdV1;
    input: unknown; context: ActionExecutorContext }>) => Promise<unknown>;
  /** Host platform UUID randomness. */
  randomUUID?: () => string;
  resolveConnectedStoreUseDestination?: (
    source: import('../../registries/registrySourcesV1.js').RegistrySourceDescriptorV1,
    context: ActionExecutorContext,
  ) => Promise<import('../communityIndexPublisher.js').CommunityIndexPublisherDestinationV1 | undefined>;
  registryActionExecute?: (args: Readonly<{actionId:import('../../registries/registryActionsV1.js').RegistryActionIdV1;
    input:unknown;context:ActionExecutorContext;
    onReadSources?: (
      sources: readonly import('../../registries/registrySourcesV1.js').RegistrySourceDescriptorV1[],
      home: import('../../registries/registrySourcesV1.js').RegistryRemoteSourceDescriptorV1 | null,
    ) => void}>) => Promise<unknown>;
  /**
   * Admitted target descriptors projected through the same catalog used by Where it runs, each with the connected
   * service its declaration needs; the catalog Action sets availability from the Account's connected accounts.
   */
  deploymentSuggestionTargets?: (context: ActionExecutorContext) => Promise<Readonly<{
    targets: readonly import('../../deployments/suggestions/deploySuggestionsV1.js').DeploySuggestionTargetPortRowV1[];
    stores: import('../../deployments/suggestions/deploySuggestionsV1.js').DeploySuggestionCatalogV1['stores'];
  }>>;
  /** Publish-capable forges from the admitted SCM hosting-provider registry. */
  deploymentSuggestionForges?: (context: ActionExecutorContext) => Promise<
    import('../../deployments/suggestions/deploySuggestionsV1.js').DeploySuggestionCatalogV1['forges']>;
  personalSavedSecretActionExecute?: (args: Readonly<{ actionId: import('../../account/settings/personalSavedSecretActionsV1.js').PersonalSavedSecretActionIdV1;
    input: unknown; context: ActionExecutorContext }>) => Promise<unknown>;
  /** A client relays admitted contributed-type Resource discovery to the daemon's same options owner. */
  readAdmittedInputTypeOptions?: (request: Readonly<{ input: Readonly<Record<string, unknown>>;
    context: ActionExecutorContext }>) => Promise<unknown>;
  /** Admitted current plugin descriptor and incumbent Resource transport, bound by the host. */
  resolveInputType?: (identity: import('../../plugins/contributionIdentity.js').PluginContributionIdentityV1,
    context: ActionExecutorContext) => Promise<import('../../inputs/inputTypeRuntime.js').ResolvedInputTypeV1 | null>;
  readInputTypeResource?: (request: Readonly<{
    type: import('../../inputs/inputTypeRuntime.js').ResolvedInputTypeV1;
    query?: import('../../inputs/inputTypeRuntime.js').InputTypeOptionsQueryV1;
    resource: import('../../plugins/contributionIdentity.js').PluginContributionIdentityV1;
    context: ActionExecutorContext;
    sessionId?: string;
  }>) => Promise<unknown>;
  /** Mode-aware Account Artifact authority for Home layout and configured instances. */
  homeHubArtifacts?: HomeHubArtifactPortV1;
  /** Captured authenticated Home/Account authority; never taken from widget input. */
  widgetAccountScope?: () => import('../../widgets/widgetActionScopeV1.js').WidgetActionAccountScopeV1 | null;
  widgetSurfaceActions?: Partial<Readonly<Record<WidgetSurfaceRefV1['owner']['kind'], WidgetActionSurfacePortV1>>>;
  widgetAreaLayouts?: import('../../widgets/actionsV1.js').WidgetAreaLayoutActionPortV1;
  /** Answering mounted area owner; a successful selection changes only its device-local presentation. */
  widgetAreaLayoutSelect?: (surface: WidgetSurfaceRefV1, context: ActionExecutorContext, signal?: AbortSignal) => Promise<ActionExecuteResult>;
  widgetInputs?: WidgetActionInputResolverV1;
  widgetCatalog?: Readonly<{
    /** Admitted page/area display metadata. Never participates in target selection or access. */
    describeSurface?(surface: WidgetSurfaceRefV1, context: ActionExecutorContext, signal?: AbortSignal): Promise<Readonly<{ pageName?: string; areaName?: string }> | null>;
    list(surface: WidgetSurfaceRefV1, context: ActionExecutorContext, signal?: AbortSignal, boundSession?: Readonly<{ serverId: string; sessionId: string }>,
      admittedSurfaceRead?: WidgetSurfaceReadV1): Promise<readonly WidgetCatalogSourceEntryV1[] | ActionExecuteFailure>;
    /** The admitted catalogue calls this Account reader only for an offer that needs saved-Check presence. */
    readSavedCheckPresence?(context: ActionExecutorContext, signal?: AbortSignal): Promise<import('../../deployments/savedCheckPresenceV1.js').SavedCheckPresenceV1>;
    /** Exact declaration metadata, without saved placements or Account definition inventory reads. */
    readInstalledDescriptor?(args: Readonly<{
      surface: WidgetSurfaceRefV1;
      definition: Extract<WidgetCatalogSourceEntryV1['definition'], { kind: 'installed' }>;
      context: ActionExecutorContext;
      signal?: AbortSignal;
      boundSession?: Readonly<{ serverId: string; sessionId: string }>;
    }>): Promise<(import('../../widgets/widgetInputAdmissionV1.js').WidgetInputDescriptorV1 & Readonly<{
      title?: string;
      /** Declared finite document Resource for unattended machine capture. */
      documentSource?: import('../../plugins/contributions/ui/v2.js').PluginDeclarativeDocumentSourceV1;
      /** Retained metadata alone never admits input options or execution. */
      availability: WidgetCatalogSourceEntryV1['availability'];
    }>) | ActionExecuteFailure | null>;
  }>;
  /** Host-captured viewer Account inventory for an already-admitted widget field. */
  widgetConnectedAccountOptions?: (args: Readonly<{ consumer: Extract<import('../../inputs/inputOptionsConsumer.js').InputOptionsConsumerV1, { kind: 'widget' }>;
    fieldPath: string; context: ActionExecutorContext }>) => Promise<readonly import('../../inputs/inputFields.js').InputOption[] | ActionExecuteFailure>;
  widgetRefresh?: (args: Readonly<{ ref: WidgetInstanceRefV1; context: ActionExecutorContext; signal?: AbortSignal }>) => Promise<ActionExecuteResult>;
  widgetDefinitionArtifacts?: WidgetDefinitionActionDepsV1['widgetDefinitionArtifacts'];
  widgetLayoutFragmentArtifacts?: WidgetLayoutFragmentActionDepsV1['widgetLayoutFragmentArtifacts'];
  readSessionWidgetDefinitionSource?: WidgetDefinitionActionDepsV1['readSessionWidgetDefinitionSource'];
  describeWidgetDefinitionPlacements?: WidgetDefinitionActionDepsV1['describeWidgetDefinitionPlacements'];
  /** Current client inventory and captured Account settings; the Home layout owner decides mutations. */
  homeHubLayoutAction?: (args: Readonly<{
    actionId: HomeHubLayoutActionId;
    input: unknown;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;
  /**
   * Reads client-local contributed Actions at the discovery boundary. The
   * caller owns currentness; ActionExecutor only composes these definitions
   * with the static host catalog. Listings carry no schemas. An exact selection
   * reads only that admitted declaration; omitted selection requests discovery.
   */
  listContributedActionDefinitions?: ((selection?: Readonly<{ id: QualifiedPluginActionId }>) => readonly ActionDefinitionSummaryV1[]) & Readonly<{
    /** Exact private resolution can diagnose withdrawal without disclosing a declaration. */
    resolveExact?: (id: QualifiedPluginActionId) =>
      | Readonly<{ status: 'available'; definition: ActionDefinitionSummaryV1 }>
      | Readonly<{ status: 'unavailable'; errorCode: 'plugin_disabled' }>
      | Readonly<{ status: 'unknown' }>;
  }>;

  /**
   * Reads one listed contributed Action's declared schemas on demand for
   * `action.spec.get`; `null` when the Action is no longer current.
   */
  readContributedActionSchemas?: (id: string, signal?: AbortSignal) => Promise<Readonly<{
    inputSchema: Readonly<Record<string, unknown>>;
    outputSchema?: Readonly<Record<string, unknown>>;
  }> | null>;

  /** Existing committed-runtime invoker consumed by the `action.invoke` host Action. */
  invokeContributedAction?: InvokeContributedAction;

  interceptActionExecution?: (request: Readonly<{
    actionId: ActionId;
    input: unknown;
    context: ActionExecutorContext;
    caller: NonNullable<ActionExecutorContext['actionCaller']>;
    signal?: AbortSignal;
  }>) => Promise<Readonly<
    /** The trusted host did not pass the admitted input to an interceptor. */
    | { status: 'unchanged' }
    | { status: 'continue'; input: unknown }
    | { status: 'rejected'; code?: string; message?: string }
    | { status: 'failed'; code: string }
  >>;

  observeActionExecution?: (observation: Readonly<{
    actionId: ActionId;
    input: unknown;
    context: ActionExecutorContext;
    caller: NonNullable<ActionExecutorContext['actionCaller']>;
    result: ActionExecuteResult;
  }>) => Promise<void> | void;

  /** Account-lifetime structural index and ordinary occurrence admission, independent of plugins. */
  actionAutomations?: import('./actionAutomationAdmission.js').ActionAutomationPortV1;

  /** Host-private execution custody after admission/approval, never a plugin hook or wire field. */
  runActionOperation?: (request: Readonly<{
    actionId: ActionId;
    input: unknown;
    /** Authored operands before deployment preparation, for host-local request comparison. */
    semanticInput?: unknown;
    context: ActionExecutorContext;
    execute: (context: ActionExecutorContext) => Promise<ActionExecuteResult>;
    /** Probe this host's retained admitted invocation before preparing a new one. */
    resumeRetained?: true;
    /** Reacquire the original signed requester's private ports after settlement. */
    resume?: (context: ActionExecutorContext) => Promise<ActionExecuteResult>;
  }>) => Promise<ActionExecuteResult>;

  // Execution runs share one scope owner: an exact Session id or detached (`null`).
  refuseAttachedAgentRunModel?: (
    sessionId: string,
    modelId: string,
    context: ActionExecutorContext,
  ) => Promise<ActionExecuteFailure | null>;
  /**
   * Exact-target capability proof for V2-only execution-run fields. Client
   * transports provide this before dispatch. V2-only requests fail closed
   * when it is unavailable; ordinary Session-scoped immediate calls do not
   * require it.
   */
  executionRunCheckProtocolV2?: (
    sessionId: string | null,
    requirement: ExecutionRunProtocolV2Requirement,
    opts?: ExecutionRunActionOptions,
  ) => Promise<ExecutionRunProtocolV2ReadEvidence>;
  executionRunStart?: (sessionId: string | null, request: any, opts?: ExecutionRunActionOptions) => Promise<unknown>;
  readSideQuestionLaunchPreferences?: (sessionId: string, context: ActionExecutorContext) => Promise<
    Readonly<{
      machineId: string;
      /** The Session belongs to another person: the question runs outside it, on a computer the asker may use. */
      detached?: true;
      runner: import('../../account/settings/accountSettings.js').AccountSettings['sideQuestionRunnerV1'];
      replay: import('../../execution/runs/startRequest.js').ExecutionRunStartRequest['replay'];
    }> | ActionExecuteFailure>;
  executionRunList?: (sessionId: string | null, request: any, opts?: ExecutionRunActionOptions) => Promise<unknown>;
  executionRunGet?: (sessionId: string | null, request: any, opts?: ExecutionRunActionOptions) => Promise<unknown>;
  detachedExecutionRunSend?: (sessionId: string | null, request: ExecutionRunSendRequest, opts?: ExecutionRunActionOptions) => Promise<unknown>;
  executionRunEnsure?: (sessionId: string | null, request: any, opts?: ExecutionRunActionOptions) => Promise<unknown>;
  executionRunEnsureOrStart?: (sessionId: string | null, request: any, opts?: ExecutionRunActionOptions) => Promise<unknown>;
  executionRunStreamStart?: (sessionId: string | null, request: any, opts?: ExecutionRunActionOptions) => Promise<unknown>;
  executionRunStreamRead?: (sessionId: string | null, request: any, opts?: ExecutionRunActionOptions) => Promise<unknown>;
  executionRunStreamCancel?: (sessionId: string | null, request: any, opts?: ExecutionRunActionOptions) => Promise<unknown>;
  executionRunStop?: (sessionId: string | null, request: any, opts?: ExecutionRunActionOptions) => Promise<unknown>;
  executionRunCancelTurn?: (sessionId: string | null, request: ExecutionRunCancelTurnRequest & Readonly<{ sideQuestion?: true }>, opts?: ExecutionRunActionOptions) => Promise<unknown>;
  executionRunAction?: (sessionId: string | null, request: any, opts?: ExecutionRunActionOptions) => Promise<unknown>;
  executionRunPermissionRespond?: (
    request: ExecutionRunPermissionRespondActionInput,
    context: ActionExecutorContext,
  ) => Promise<unknown>;
  executionRunWait?: (
    sessionId: string | null,
    request: ExecutionRunWaitActionRequest,
    opts?: ExecutionRunActionOptions & Readonly<{
      onSnapshot?: (snapshot: ExecutionRunGetResponse) => void | Promise<void>;
    }>,
  ) => Promise<unknown>;
  reviewRecords?: (context: ActionExecutorContext) => ReviewRecordPortV1;
  /** Repeat the settlement of an already admitted round when its Home was interrupted. */
  exchangeReviewSettlementAfterHomeReconnect?: (settle: () => Promise<unknown>) => Promise<unknown>;
  readReviewFixSessionWorkspaceWrites?: (target: Readonly<{ sessionId: string; serverId: string | null }>,
    context: ActionExecutorContext) => Promise<ActionExecuteFailure | Readonly<{ ok: true; result: RoleWorkspaceWritesV1 | undefined }>>;
  reviewCommentAction?: ((args: Readonly<{
    actionId: ReviewCommentActionIdV1;
    input: unknown;
    serverId?: string | null;
    reviewCommentPrincipal?: ReviewCommentPrincipalHeaderV1 | null;
    checkedFinding?: ReviewFindingCheckedVersionV1;
    checkedRoundOrdinal?: number;
    /** Present for an API token or a connected assistant: its own signed authority makes the calls. */
    context?: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>) & { createBatch?: ReviewCommentCreateBatchExecutorV1 };
  pluginSessionHookManagementAction?: (args: Readonly<
    | {
      actionId: 'plugins.sessionHooks.status.get';
      input: PluginSessionHookStatusActionInputV1;
      context?: ActionExecutorContext;
      serverId?: string | null;
      signal?: AbortSignal;
    }
    | {
      actionId: 'plugins.sessionHooks.install';
      input: PluginSessionHookInstallActionInputV1;
      context?: ActionExecutorContext;
      serverId?: string | null;
      signal?: AbortSignal;
    }
    | {
      actionId:
        | 'plugins.sessionHooks.disable'
        | 'plugins.sessionHooks.enable'
        | 'plugins.sessionHooks.uninstall';
      input: PluginSessionHookInstallationMutationActionInputV1;
      context?: ActionExecutorContext;
      serverId?: string | null;
      signal?: AbortSignal;
    }
  >) => Promise<unknown>;
  externalSessionAction?: (args: Readonly<{
    actionId: PluginExternalSessionActionId;
    input: unknown;
    pluginId: string;
    context?: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<ActionExecuteResult>;
  /**
   * Host-owned adapter for user-facing External Session controls. This is
   * deliberately separate from the plugin-provenance adapter above: public
   * ingress never supplies a plugin identity to select a contributor.
   */
  hostExternalSessionAction?: (args: Readonly<{
    actionId: HostExternalSessionActionId;
    input: unknown;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<ActionExecuteResult>;
  runtimeActionExecute?: RuntimeActionExecute;
  /** A known Browser route refusal settles before the navigation approval is prepared. */
  readBrowserNavigationRefusal?: (args: RuntimeActionExecuteArgs) => ActionExecuteFailure | undefined;
  /** Admitted private host exchange; public operands and results contain selection metadata only. */
  browserProfileLoginsImport?: (args: Readonly<{ input: BrowserProfileLoginsImportV1;
    context: ActionExecutorContext }>) => Promise<BrowserProfileLoginsImportResultV1>;
  /** Selected private operands exist only around the admitted consuming effect. */
  confidentialActionInputs?: (args: Readonly<{
    continuation: import('../../approvals/privateSecretContinuationV1.js').PrivateActionInputContinuationV1;
    context: ActionExecutorContext;
    execute(input: Readonly<Record<string, unknown>>): Promise<ActionExecuteResult>;
  }>) => Promise<ActionExecuteResult>;
  /** Private, exact live Session custody for a confidential Action request. */
  resolveSessionSecretRequestTarget?: (input: Readonly<{
    sessionId: string;
    accountId: string;
  }>) => Readonly<{
    machineId: string;
    instanceKey: string;
    /** The Agent runs as the computer's own user for somebody else, so other people there can read the file. */
    sharedComputerUser?: true;
    /** The exact Session lifetime retires the admitted Ask even while it awaits an answer. */
    onUnavailable(approval: Readonly<{ artifactId: string; request: StoredApprovalRequestV2 }>, notify: () => Promise<void>): Promise<boolean>;
    deliver(input: Readonly<{ variable: string; value: string; signal?: AbortSignal }>): Promise<ActionExecuteResult>;
  }> | null;
  /** Read the computer's current credential target before storing a Try it question. */
  readBrowserCredentialTarget?: (view: Readonly<{ machineId: string; browserSessionId: string; viewId: string }>, locator: string) =>
    Promise<import('../../browser/automation/v1.js').BrowserFocusedCredentialTargetV1 | undefined>;
  /** Private live custody; never dispatched through Action arguments or observers. */
  confidentialSecretFill?: (args: Readonly<{
    actionId: PrivateSecretContinuationV1['actionId'];
    request: PrivateSecretContinuationV1['request'];
    choice: PrivateSecretContinuationV1['choice'];
    submit: boolean;
    accountEncryptionMode: PrivateSecretContinuationV1['accountEncryptionMode'];
    context: ActionExecutorContext;
    isCurrent(): Promise<boolean>;
  }>) => Promise<SecretFillSettlementV1>;
  /** Client placement continuation, called only after canonical policy/approval admission. */
  clientActionExecute?: (args: Readonly<{
    actionId: ActionId;
    input: unknown;
    context: AdmittedClientActionContext;
    /** Sender's admitted child facts; caller context cannot supply this continuation. */
    admittedHostReviewedChildren?: import('./hostReviewedChildrenV1.js').AdmittedHostReviewedChildrenV1;
    /** Continue this admitted effect locally when no presenter forward is needed. */
    execute: () => Promise<ActionExecuteResult>;
    /**
     * Ordinary admission of a child the presenter returns while this delivery is
     * pending: the parent's caller, without its bypass, confirmation or request id.
     * The executor always supplies it; a host delivering directly has none.
     */
    executeChild?: (actionId: ActionId, input: unknown, targetMachineId?: string) => Promise<ActionExecuteResult>;
  }>) => Promise<ActionExecuteResult>;
  uiCommandPaletteAction?: (args: Readonly<{
    actionId: 'ui.command_palette.list' | 'ui.command_palette.invoke';
    input: unknown;
    context: ActionExecutorContext;
  }>) => Promise<ActionExecuteResult>;
  /** The answering client's pet catalog and Account/device selection owner. */
  uiPetChooseAction?: (args: Readonly<{
    input: PetChooseInputV1;
    context: ActionExecutorContext;
  }>) => Promise<ActionExecuteResult>;
  petAction?: (args: Readonly<{
    actionId: typeof PET_IMPORT_ACTION_ID_V1; input: PetImportInputV1; context: ActionExecutorContext;
  }> | Readonly<{
    actionId: typeof PET_DELETE_ACTION_ID_V1; input: AccountPetDeleteRequestV1; context: ActionExecutorContext;
  }>) => Promise<ActionExecuteResult>;
  preparePetImport?: (args: Readonly<{ input: PetImportInputV1; context: ActionExecutorContext }>) => Promise<
    Readonly<{ input: PetImportInputV1; preview: PetImportPreviewV1 }> | ActionExecuteFailure>;
  /** Answering client's ordinary draft owner; never starts or sends a Session. */
  sessionSpaceMembershipSet?: (args: Readonly<{ input: SessionSpaceMembershipSetInputV1; context: ActionExecutorContext }>) => Promise<ActionExecuteResult>;
  sessionAuthoringOpen?: (args: Readonly<{
    input: SessionAuthoringOpenV1;
    context: ActionExecutorContext;
  }>) => Promise<SessionAuthoringOpenResultV1>;
  /** The answering client's mounted ordinary composer; headless hosts omit it. */
  sessionInputHandoffPrepareMedia?: (args: Readonly<{
    source: NonNullable<import('../../sessions/messages/sessionInputHandoffV1.js').SessionInputHandoffContentV1['mediaSource']>;
    context: ActionExecutorContext;
  }>) => Promise<import('../../sessions/messages/runSessionInputHandoffV1.js').SessionInputHandoffMediaPreparationV1>;
  sessionInputHandoffAuthor?: (args: Readonly<{
    input: Readonly<{ seed: import('../../sessions/messages/sessionInputHandoffV1.js').SessionInputHandoffNewDestinationV1['seed'] }>;
    context: ActionExecutorContext;
    media: import('../../sessions/messages/runSessionInputHandoffV1.js').SessionInputHandoffStagedMediaV1;
  }>) => Promise<SessionAuthoringOpenResultV1 | ActionExecuteFailure>;
  sessionInputHandoffCompose?: (args: Readonly<{
    session: import('../sessionAddressV1.js').ActionSessionAddressV1;
    input: import('../../sessions/messages/sessionInputHandoffV1.js').SessionInputHandoffContentV1;
    context: ActionExecutorContext;
    media?: import('../../sessions/messages/runSessionInputHandoffV1.js').SessionInputHandoffStagedMediaV1;
  }>) => Promise<'composed' | 'composerUnavailable' | ActionExecuteFailure>;
  /** Routes ordinary children with distinct placement. Null keeps the child in this executor. */
  executeOrdinaryChildAction?: (args: Readonly<{
    actionId: ActionId;
    input: unknown;
    context: ActionExecutorContext;
  }>) => Promise<ActionExecuteResult | null>;
  /** The answering client's existing current-context owner; absent on headless hosts. */
  uiCurrentContextAction?: (args: Readonly<{
    actionId: import('../actionIds.js').CurrentUiContextActionId;
    input: unknown;
    context: ActionExecutorContext;
  }>) => Promise<ActionExecuteResult>;
  /** Borrows the answering Account's exact mounted continuation; no enrollment state is copied. */
  accountHomeContinuationAction?: (args: Readonly<{
    actionId: 'account.home_continuation.invoke';
    input: AccountHomeContinuationInputV1;
    context: ActionExecutorContext;
  }>) => Promise<ActionExecuteResult>;
  uiFindAction?: (args: Readonly<{
    actionId: 'ui.find';
    input: unknown;
    context: ActionExecutorContext;
  }>) => Promise<ActionExecuteResult>;
  uiPromptPickerOpen?: (args: Readonly<{
    actionId: 'ui.prompts.picker.open';
    input: z.infer<typeof UiPromptPickerOpenInputSchema>;
    context: ActionExecutorContext;
  }>) => Promise<ActionExecuteResult>;
  uiPromptPickerAction?: (args: Readonly<({
    actionId: 'ui.prompts.picker.select';
    input: z.infer<typeof UiPromptPickerSelectInputSchema>;
  } | {
    actionId: 'ui.prompts.picker.apply';
    input: z.infer<typeof UiPromptPickerApplyInputSchema>;
  }) & {
    context: ActionExecutorContext;
  }>) => Promise<ActionExecuteResult>;
  uiPromptHistory?: (args: Readonly<{
    actionId: 'ui.prompts.history';
    input: z.infer<typeof UiPromptHistoryInputSchema>;
    context: ActionExecutorContext;
  }>) => Promise<ActionExecuteResult>;
  sessionMessagePinsAction?: (args: Readonly<{
    actionId: 'session.messages.pins';
    input: z.infer<typeof SessionMessagePinsInputSchema>;
    context: ActionExecutorContext;
  }>) => Promise<ActionExecuteResult>;
  /** The mounted client's pending-navigation owner; absent on headless hosts. */
  nextPendingSession?: (context: ActionExecutorContext) => Promise<SessionPendingNextOutput>;
  launchProfilePublish?: (input: Readonly<{ profileId: string }>, options?: Readonly<{ signal?: AbortSignal; context?: ActionExecutorContext }>) => Promise<Readonly<{ artifactId: string }>>;
  profileActionExecute?: (request: ProfileActionRequestV1, context: ActionExecutorContext) => Promise<ActionExecuteResult>;
  mcpServerAction?: (request: McpServerActionRequestV1) => Promise<ActionExecuteResult>;
  /** Qualifies an explicitly selected Account Saved Secret before approval captures the input. */
  prepareProviderActionInput?: (request: ProviderActionRequestV1, context: ActionExecutorContext) => Promise<
    Readonly<{ savedSecretRef: string }> | ActionExecuteFailure | null>;
  providerActionExecute?: (request: ProviderActionRequestV1, context: ActionExecutorContext) => Promise<ActionExecuteResult>;
  /**
   * The exact Machine's admitted plugin projection with the `agentsById` and Provider-family sections
   * (Agent Provider requirements + Provider declarations); `null` when it cannot be read.
   */
  machinePluginProjectionRead?: (args: Readonly<{ machineId: string; serverId?: string; signal?: AbortSignal }>,
    context: ActionExecutorContext) => Promise<import('../../daemon/contributionRegistryProjection.js').PluginProjectionV2 | null>;
  remoteHostActionExecute?: (request: RemoteHostActionRequestV1, context: ActionExecutorContext) => Promise<ActionExecuteResult>;
  /** Client runtime controls delegate to the answering client's native SystemTask owner. */
  homeRuntimeActionExecute?: (request: HomeRuntimeActionRequestV1, context: ActionExecutorContext) => Promise<ActionExecuteResult>;
  /** The answering client's existing Auth and self-erasure lifecycle owners. */
  accountLifecycleAction?: (args: Readonly<{ actionId: AccountLifecycleActionId; input: AccountLifecycleActionInput;
    context: ActionExecutorContext }>) => Promise<ActionExecuteResult>;
  roleActionExecute?: (args: Readonly<{
    actionId: RoleActionIdV1;
    input: unknown;
    context: ActionExecutorContext;
    /** Start admission requires the person's current overrides for a Role lookup. */
    requireOverrides?: true;
  }>) => Promise<unknown>;
  /** Authenticated Project domain transport; human setup consent stays at its producer. */
  projectAction?: (args: Readonly<{
    actionId: Exclude<ProjectActionIdV1, 'projects.pages.list' | typeof import('../projectActionIdsV1.js').TEST_INBOX_ADDRESS_CREATE_ACTION_ID_V1>; input: unknown; context: ActionExecutorContext;
    /** Reuse the current Action boundary for demanded placement and operation reads, never a second dispatcher or admission proof. */
    executeCanonicalAction?: (actionId: Parameters<ProjectPlacementActionExecutorV1>[0] | 'action.operations.get', input: unknown) => Promise<ActionExecuteResult>;
  }>) => Promise<unknown>;
  scmActionExecute?: ScmActionExecute;
  /** The admitted filesystem/transfer owner on the explicitly selected Machine. */
  filesystemActionExecute?: (args: Readonly<{
    actionId: FilesystemActionId;
    input: unknown;
    context: ActionExecutorContext;
  }>) => Promise<unknown>;

  // Session navigation/spawn (client-side)
  /** The current mounted client workspace; absent on headless hosts. */
  workspaceAction?: (args: Readonly<{ actionId: WorkspaceActionId; input: unknown; context: AdmittedClientActionContext; signal?: AbortSignal }>) => Promise<unknown>;
  /** Passive project facts and the one guarded repository-file writer. */
  projectDefinitionAction?: (args: Readonly<{ actionId: ProjectDefinitionActionId; input: unknown; context: ActionExecutorContext }>) => Promise<unknown>;
  /** Authenticated Machine materialization; result publication belongs to the Project row owner. */
  projectsOpen?: (input: OpenProjectInputV1, context: ActionExecutorContext) => Promise<OpenProjectResultV1 | ActionApprovalRequestCreatedResult | ActionExecuteFailure>;
  workflowAuthoringAction?: (args: Readonly<{ actionId: WorkflowAuthoringActionId; input: unknown; context: ActionExecutorContext; signal?: AbortSignal }>) => Promise<unknown>;
  sessionOrganizationMove?: (args: Readonly<{ input: unknown; signal?: AbortSignal }>) => Promise<unknown>;
  sessionOrganizationAppearanceSet?: (args: Readonly<{
    input: import('../sessionOrganizationMoveAction.js').SessionOrganizationAppearanceActionInput;
    signal?: AbortSignal;
  }>) => Promise<Readonly<{ status: 'applied' }> | ActionExecuteFailure>;
  /** Authenticated Account HTTP mutation; rail admission uses current Session metadata in the host. */
  /** One batch write for the named Sessions of one Home; returns the batch response. */
  sessionOrganizationPinSet?: (args: Readonly<{
    context: ActionExecutorContext;
    sessionIds: readonly string[];
    request: SetSessionPinRequest;
    serverId?: string | null;
    signal?: AbortSignal;
  }>) => Promise<unknown>;
  composerIngress?: (args: Readonly<{ actionId: 'composer.transaction.apply' | 'composer.attachments.pick' | 'repository.upload.pick'; input: unknown; context: ActionExecutorContext; signal?: AbortSignal }>) => Promise<unknown>;
  mediaAnnotation?: (args: MediaAnnotationActionRequestV1 & Readonly<{ context: ActionExecutorContext; signal?: AbortSignal }>) => Promise<unknown>;
  listReorder?: (args: Readonly<{ actionId: 'session.pending.reorder' | 'tasks.internal.reorder'; input: unknown; context: ActionExecutorContext; signal?: AbortSignal }>) => Promise<unknown>;
  internalTaskAction?: (args: Readonly<{
    actionId: InternalTaskActionId; input: unknown; context: ActionExecutorContext; claimant?: TodoClaimAttemptBindingV1;
    acceptanceAuthor?: TodoAcceptanceActorV1; linkedEvidence?: TodoLinkedEvidenceReaderV1;
    workflowTakeRunId?: string;
    readOutsideBlockers?: import('../../todos/todoReadinessGraphV1.js').TodoOutsideBlockerReaderV1;
    shares?: import('../../teams/itemShareRecordV1.js').ItemSharesV1; signal?: AbortSignal;
  }>) => Promise<InternalTaskActionOutput>;
  todoSessionLink?: (args: Readonly<{ input: unknown; context: ActionExecutorContext; signal?: AbortSignal }>) => Promise<TodoSessionLinkOutputV1>;
  sessionTerminalAction?: (args: Readonly<{ actionId: SessionTerminalActionId; input: unknown; context: ActionExecutorContext; signal?: AbortSignal }>) => Promise<unknown>;
  /** Canonical host resolver for non-qualified Session ids/titles. */
  resolveSessionReference?: (args: Readonly<{
    context: ActionExecutorContext;
    actionId?: ActionId;
    sessionId?: string;
    sessionTitle?: string;
    /** Only this very id may match, never a tag or the beginning of another id. */
    exact?: true;
    signal?: AbortSignal;
  }>) => Promise<ActionSessionReferenceResolution>;
  /** Thin authorized read of the canonical manager relation; absence and unavailable stay distinct. */
  readSessionManager?: (args: Readonly<{
    address: ActionSessionAddress;
    context: ActionExecutorContext;
    actionId: ActionId;
    signal?: AbortSignal;
  }>) => Promise<Readonly<{ kind: 'manager'; address: ActionSessionAddress | null }> | Readonly<{ kind: 'unavailable' }>>;
  sessionOpen?: (args: ActionSessionAddress & Readonly<{
    presentation?: PublicActionInputById['session.open']['presentation'];
    tabId?: string;
    destination?: PublicActionInputById['session.open']['destination'];
    actionRequestId?: string | null;
    approvedNewDirectoryCreation?: boolean;
    intent?: PublicActionInputById['session.open']['intent'];
    resumeRequest?: SessionResumeRequestV1;
    signal?: AbortSignal;
  }>, context: ActionExecutorContext) => Promise<unknown>;
  sessionFork?: (args: Readonly<
    Omit<SessionForkRpcParams, 'v' | 'parentSessionId'> & {
      sessionId: string;
      serverId?: string | null;
      signal?: AbortSignal;
    }
  >, context?: ActionExecutorContext) => Promise<unknown>;
  sessionContinueWithReplay?: (args: SessionContinueWithReplayRpcParams & Readonly<{ signal?: AbortSignal }>) => Promise<unknown>;
  sessionRollback?: (args: Readonly<{ sessionId: string; serverId?: string | null; target?: SessionRollbackTarget; mode?: SessionRollbackMode; signal?: AbortSignal }>, context?: ActionExecutorContext) => Promise<unknown>;
  checkpointCodeRollback?: (args: Readonly<{
    request: CheckpointCodeRollbackRequest;
    serverId?: string | null;
    signal?: AbortSignal;
  }>) => Promise<CheckpointCodeRollbackResult | unknown>;
  sessionWorkspaceReturn?: (args: Readonly<{
    actionId: import('../specs/session/projectFilesReturn.js').SessionWorkspaceReturnActionIdV1;
    input: import('../specs/session/projectFilesReturn.js').SessionWorkspaceReturnInputV1;
    context: ActionExecutorContext;
  }>) => Promise<unknown>;
  sessionHandoffStart?: (args: Readonly<{
    sessionId: string;
    targetMachineId: string;
    targetPath?: string;
    targetSessionStorageMode?: 'direct' | 'persisted';
    stateTransfer?: 'transfer' | 'existing';
    workspaceAction?: HandoffWorkspaceActionV1;
    serverId?: string | null;
    actionRequestId?: string | null;
    handoffTargetReplacementApproval?: HandoffTargetReplacementApprovalV1 | null;
    handoffTargetReplacementApprovalReceiptId?: string | null;
    handoffTargetReplacementApprovalActionInput?: unknown;
    signal?: AbortSignal;
  }>, context?: ActionExecutorContext) => Promise<unknown>;
  /**
   * Target-daemon inspection before an operation can replace a destination's
   * contents or activate exact mirroring on it. One owner serves both
   * destination-choosing Action families: `session.handoff` supplies its
   * admitted Session, while direct Project linking has no Session and supplies
   * its destination intent instead.
   */
  sessionHandoffTargetReplacementApprovalPreflight?: (args: Readonly<{
    sessionId?: string;
    targetMachineId: string;
    targetPath?: string;
    workspaceAction?: HandoffWorkspaceActionV1;
    /** Explicit for callers that do not express their mode as a handoff workspace action. */
    activatesExactMirror?: boolean;
    destinationIntent?: 'use_existing' | 'materialize_from_source_workspace';
    replaceRelationshipId?: string;
    serverId?: string | null;
    operationId: string;
    effectActionId: 'session.handoff' | 'workspace.sync.relationship.create' | 'workspace.sync.relationship.replace';
    /** Admitted root custody for the exact Machine-targeted preflight. */
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<
    | Readonly<{ type: 'not_required' }>
    | Readonly<{ type: 'approval_required'; approval: HandoffTargetReplacementApprovalV1 }>
    | Readonly<{ type: 'error'; result: ActionExecuteResult }>
  >;
  sessionHandoffPrepareTarget?: (args: SessionHandoffPrepareTargetRequest) => Promise<unknown>;
  sessionHandoffPrepareTargetResume?: (args: SessionHandoffPrepareTargetResumeRequest, context: ActionExecutorContext) => Promise<unknown>;
  sessionHandoffPrepareTargetResultGet?: (args: SessionHandoffPrepareTargetResultGetRequest) => Promise<unknown>;
  sessionHandoffCommit?: (args: SessionHandoffCommitRequest) => Promise<unknown>;
  sessionHandoffAbort?: (args: SessionHandoffAbortRequest) => Promise<unknown>;
  sessionHandoffStatusGet?: (args: SessionHandoffStatusGetRequest, context: ActionExecutorContext) => Promise<unknown>;
  workspaceSyncConflictResolve?: (args: Readonly<{
    actionReceiptId: string;
    input: WorkspaceSyncConflictResolveActionInputV1;
    context?: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<WorkspaceSyncConflictResolutionResultV1 | ActionApprovalRequestCreatedResult | ActionOperationAcceptedResult>;
  /**
   * Direct Project linking. The executor supplies the admitted operation
   * identity and any approved destination proof; the source controller daemon
   * owns relationship identity, endpoint materialization and bootstrap.
   */
  workspaceSyncRelationshipCreate?: (args: Readonly<{
    input: WorkspaceSyncRelationshipWriteActionInputV1;
    operationId: string;
    /** Stable Home identity for Account-scoped WorkspaceRef resolution. */
    serverIdentityId?: string | null;
    /** Device-local profile/routing key for transport selection. */
    serverId?: string | null;
    targetReplacementApproval?: HandoffTargetReplacementApprovalV1 | null;
    targetReplacementApprovalReceiptId?: string | null;
    /** Admitted root custody for the source controller Machine effect. */
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<WorkspaceSyncRelationshipCreateResultV1 | unknown>;
  /** Read-only recovery of the original admitted link; this port cannot create it. */
  workspaceSyncRelationshipObserveCreation?: (args: Readonly<{
    input: import('../../sessions/control/handoff/workspaceSyncSchemas.js').WorkspaceSyncRelationshipWriteActionInputV1;
    operationId: string;
    serverId: string;
    signal?: AbortSignal;
  }>) => Promise<import('../../sessions/control/handoff/workspaceSyncSchemas.js').WorkspaceSyncRelationshipCreationObservationV1>;
  workspaceSyncRelationshipTerminate?: (args: Readonly<{
    input: WorkspaceSyncRelationshipTerminateActionInputV1;
    serverId?: string | null;
    context?: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<WorkspaceSyncRelationshipTerminateActionOutputV1 | unknown>;
  workspaceSyncRelationshipDisable?: (args: Readonly<{
    input: WorkspaceSyncRelationshipDisableActionInputV1; serverId?: string | null; context?: ActionExecutorContext; signal?: AbortSignal;
  }>) => Promise<WorkspaceSyncRelationshipDisableActionOutputV1 | unknown>;
  workspaceSyncRelationshipEnable?: (args: Readonly<{
    input: WorkspaceSyncRelationshipEnableActionInputV1; serverId?: string | null; context?: ActionExecutorContext; signal?: AbortSignal;
  }>) => Promise<WorkspaceSyncRelationshipEnableActionOutputV1 | unknown>;
  workspaceSyncRelationshipFlush?: (args: Readonly<{
    input: WorkspaceSyncRelationshipFlushActionInputV1; serverId?: string | null; context?: ActionExecutorContext; signal?: AbortSignal;
  }>) => Promise<WorkspaceSyncRelationshipFlushActionOutputV1 | unknown>;
  workspaceSyncRelationshipsList?: (args: Readonly<{
    input: WorkspaceSyncRelationshipsListActionInputV1;
    context?: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<WorkspaceSyncRelationshipsListActionOutputV1>;
  workspaceSyncConflictsList?: (args: Readonly<{
    input: WorkspaceSyncConflictsListActionInputV1;
    context?: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<WorkspaceSyncConflictPageV1>;
  workspaceSyncConflictInspect?: (args: Readonly<{
    input: WorkspaceSyncConflictInspectActionInputV1;
    context?: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<WorkspaceSyncConflictInspectActionOutputV1>;
  /** Catalog facts for local Action hosts without a native preparation adapter. */
  readSessionStartAgentRouting?: import('../../sessions/creation/projectSessionSpawnStartV1.js').ReadSessionStartRoutingV1;
  /** Read the addressed Session owner's roster and placement for a person starting one of its rows. */
  readPersonSessionCrewStart?: (sessionId: string, context: ActionExecutorContext) => Promise<Readonly<{
    roles: import('../../prompts/roles/sessionRolesSnapshot.js').SessionRolesV1;
    parent?: import('../../sessions/creation/projectSessionSpawnStartV1.js').SessionStartDocumentsV1['parent'];
    readCrewLeadMemory?: ActionExecutorContext['readCrewLeadMemory'];
  }> | ActionExecuteFailure | undefined>;
  /** Project a person's resolved Crew Run onto the built-in start fields before dispatch. */
  projectPersonCrewRunStart?: (input: Readonly<Record<string, unknown>>, context: ActionExecutorContext) =>
    Promise<Readonly<Record<string, unknown>>>;
  /** Read private Setup choices for an opened Crew under the original Action requester. */
  readCrewRecipientChoices?: (crewId: string, context: ActionExecutorContext) =>
    Promise<import('../../account/settings/accountSettings.js').CrewRecipientChoicesV1 | undefined>;
  /** Open a Crew Run’s saved Setup purposes under the Action requester. */
  readCrewRunSetupConnectedServiceFacts?: (input: Readonly<{
    choices: import('../../sessions/creation/sessionStartConnectedServicesV1.js').SessionStartConnectedAccountLayersV1;
    agentTarget: import('../../agents/executionTargetV1.js').AgentExecutionTargetV1;
    machineId: string;
    context: ActionExecutorContext;
  }>) => Promise<import('../../sessions/creation/sessionStartConnectedServicesV1.js').SessionStartConnectedServiceFactsV1>;
  /** Resolves authoring omissions before concrete host and Agent admission. */
  prepareSessionSpawnNewInput?: (input: import('../../sessions/creation/sessionSpawnNewInputV2.js').SessionSpawnNewActionAuthoringInputV2,
    context: ActionExecutorContext, documents?: import('../../sessions/creation/projectSessionSpawnStartV1.js').SessionStartDocumentsV1,
    openProjectStart?: (managed: import('../../teams/managedDefaults.js').ManagedSessionDefaultsContext) => Promise<Readonly<{
      input: import('../../sessions/creation/sessionSpawnNewInputV2.js').SessionSpawnNewActionAuthoringInputV2;
      documents: import('../../sessions/creation/projectSessionSpawnStartV1.js').SessionStartDocumentsV1;
    }> | undefined>,
    openDefaultRoster?: (readList: () => Promise<import('../../sessions/crews/openCrewStartDocumentsV1.js').DefaultSubagentsListV1 | undefined>) => void,
  ) => Promise<Readonly<{
      input: import('../../sessions/creation/sessionSpawnNewInputV2.js').SessionSpawnNewActionAuthoringInputV2
        & Pick<SessionSpawnNewInputV2, 'executionTarget'>;
      defaults: NonNullable<ActionExecutorContext['sessionCreationDefaults']>;
    }>>;
  /** Receiving host's Project Open plan for the exact Session placement, before Action review. */
  prepareSessionSpawnProjectFilesReview?: (input: import('../../sessions/creation/sessionSpawnNewInputV2.js').SessionSpawnNewTargetedAuthoringInputV2,
    context: ActionExecutorContext) =>
    Promise<Pick<HostReviewedChildrenPreparationV1, 'children' | 'prepareExecutionContext'>>;
  sessionSpawnNewHome?: (input: import('../../sessions/creation/sessionSpawnNewInputV2.js').SessionSpawnNewHomeActionInputV2,
    context: ActionExecutorContext) => Promise<ActionExecuteResult>;
  sessionSpawnNew?: (args: SessionSpawnNewInputV2 & SessionCreateOriginFieldsV1 & Readonly<{
    /** Exact admitted public intent for requester transport, before host launch expansion; never a wire field. */
    admittedInput?: SessionSpawnNewInputV2;
    /** The caller owns a first turn that follows terminal Session birth. */
    settleBeforeFirstInput?: true;
    /** Ordinary reviewed Actions, bound to this exact admitted Session and requester. */
    invokeAgentReadinessAction?: (actionId: SessionAgentReadinessActionIdV1, input: unknown) => Promise<ActionExecuteResult>;
    /** Host-only executor for this Session's reviewed local isolation acquisition. */
    executeSessionIsolationAcquire?: (input: import('../../machines/managed/actionsV1.js').ManagedAcquireInputV1,
      context: ActionExecutorContext) => Promise<ActionExecuteResult>;
    /** Host-only invocation binding for post-commit private material preparation; never sent in the spawn payload. */
    context?: ActionExecutorContext;
    /** Complete host-resolved spawn snapshot; memory remains subject to target owner proof. */
    initialSessionRolesV1?: SessionRolesV1;
    creationKey: SessionSpawnNewInputV2['creationKey'];
    creationAuthorization?: import('../../sessions/creation/sessionCreationAuthorizationV1.js').SessionCreationAuthorizationV1;
    callerInputConstraints?: CallerInputConstraintsV1;
    sessionCreationTag: SessionCreationTagV1;
    /**
     * Private compatibility sidecar from a provenance-bounded predecessor
     * approval-artifact replay. It is not part of SessionSpawnNewInputV2 or
     * plugin/SDK/live Action input.
     */
    legacyMetadataLabel?: string;
    /** Host-stamped caller identity; never supplied by Action input. */
    actionCaller: ActionCaller;
    callerSurface?: keyof ActionSurfaces | null;
    sessionAgentSpawnPolicyV1?: unknown;
    workDepth?: number;
    actionRequestId?: string | null;
    resumeActionRequest?: boolean;
    /** Host-only exact directory-creation authorization from approval replay. */
    sessionCreationDirectoryApproval?: SessionCreationDirectoryApprovalV1 | null;
    signal?: AbortSignal;
  }>, continuation?: SessionCreationHostContinuationV1) => Promise<unknown>;
  /**
   * Host-owned admission for an Agent-originated child Session request. It
   * runs before approval creation and compares explicit V2 choices with the
   * live parent Session; approval replay never becomes a policy bypass.
   * Session-scope readers need the same validated caller/baseline but consume
   * no launch Role or Agent selections. Run admission additionally retains
   * Account work policy. An explicit Run choice is forwarded only when no
   * child consumes a Role snapshot. An attached Run can carry a known direct
   * custody refusal to concrete child selection without an applied baseline.
   * A fresh, Role-free Session Start can specify its own Agent and model.
   * A single attached Review can identify the Role its native Run consumes.
   */
  resolveAgentStartContext?: (context: ActionExecutorContext,
    options?: Readonly<{
      purpose?: 'session_scope' | 'workflow_scope' | 'attached_execution_run' | 'retained_session_crew_run';
      readBotPause?: true;
      executionRunChildSelection?: Readonly<Pick<ExecutionRunStartRequest, 'childSelection' | 'modelSelection' | 'modelId'
        | 'teamCredentialModel' | 'connectedServices' | 'connectedServicesDefaultServiceIds'>>;
      freshSessionTarget?: AgentExecutionTargetV1;
      freshSessionHasAuthoredModel?: true;
      attachedReviewRoleId?: string;
    }>) => Promise<(AgentStartContextV1 & Readonly<{
      /** Approval replay only: facts of the accepted Workflow step the Ask doesn't record. */
      acceptedStep?: Pick<ActionExecutorContext, 'actionCaller' | 'approvalProfileTeamOrGroupDerived' | 'reviewVerification' | 'workflowTriggerAsk'>;
    }>) | AgentStartContextRefusalV1 | null>;
  /**
   * What the reviewed Session runs on now, for a person's or a Workflow's Review start with a reviewer that names no
   * setup. Null when none of the named Agents is the Session's, and for another person's start or Session.
   */
  readReviewSessionSetup?: (args: Readonly<{ sessionId: string; serverId?: string | null;
    reviewers: readonly import('../../sessions/agentStartSelectionV1.js').SessionSetupReviewerV1[] }>,
    context: ActionExecutorContext) => Promise<Readonly<{ agentTargetKey: string;
      /** The named Roles that run like the Session; a Role with an engine of its own is not one of them. */
      roleIds: readonly string[];
      selection: import('../../sessions/agentStartSelectionV1.js').SessionAgentStartSelectionV1 }> | null>;
  /** Live Session role owner; checked again after deferred approval/prepared invocation. */
  getCurrentWorkspaceWrites?: () => RoleWorkspaceWritesV1 | undefined;
  /**
   * Probes the exact target before `session.spawn_new` can materialize a raw
   * directory. A returned approval is retained by the existing Action
   * approval artifact and must be replayed back through this same owner.
   */
  sessionSpawnNewDirectoryApprovalPreflight?: (args: Readonly<{
    input: SessionSpawnNewInputV2;
    context?: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<
    | Readonly<{ type: 'not_required'; preparedTarget?: ActionExecutorContext['sessionCreationPreparedTarget'];
        presetPlacement?: ActionExecutorContext['sessionCreationPresetPlacement'] }>
    | Readonly<{
        type: 'approval_required';
        approval: SessionCreationDirectoryApprovalV1;
        preparedTarget?: ActionExecutorContext['sessionCreationPreparedTarget'];
        presetPlacement?: ActionExecutorContext['sessionCreationPresetPlacement'];
      }>
    | Readonly<{
        type: 'error';
        result: Extract<SessionSpawnNewResultV1, Readonly<{ type: 'error' }>>;
      }>
  >;
  /** Rejoin a terminal outcome at its original publisher; null uses this host's input transport. */
  approvalRequestOutcomePublication?: (args: Readonly<{
    artifactId: string;
    recipient?: ParticipantRecipientRoutingIdentityV1;
    request: StoredApprovalRequestV2 | TargetActionApprovalRequestV1 & Readonly<{ executionOriginV1: StoredApprovalRequestV2['executionOriginV1'] }>;
    context: ActionExecutorContext;
  }>) => Promise<ActionExecuteResult | null>;
  /**
   * Host transport for replay that must run on an exact daemon. The canonical
   * executor calls this after a local decision, or with `decision` to route a
   * decision to the original owner before any local Artifact write.
   */
  approvalRequestApprovedReplay?: (args: Readonly<{
    artifactId: string;
    request: ApprovalRequestV2 | TargetActionApprovalRequestV1;
    decision?: 'approve' | 'reject' | 'cancel';
    triggerConsent?: z.infer<typeof ApprovalRequestDecideInputSchema>['triggerConsent'];
    narrowedInput?: z.infer<typeof ApprovalRequestDecideInputSchema>['narrowedInput'];
    /** The current deciding invocation, not the immutable native effect's authority. */
    context: ActionExecutorContext;
    requestId?: string;
    signal?: AbortSignal;
    /** True on entering transport; false only when its failure proves nothing was sent. */
    onReplayDispatched?: (dispatched?: boolean) => void;
  }>) => Promise<ActionExecuteResult | null>;
  /**
   * Before recording consent, the host can confirm local placement (including a live
   * waiter it holds for this Artifact), offer the still open Ask to its origin Machine
   * (the replay port answers null to keep the regular order), or refuse a decision it
   * cannot spend. Null keeps the regular replay handoff.
   */
  admitOpenApprovalDecision?: (args: Readonly<{ artifactId: string; request: StoredApprovalRequestV2; context: ActionExecutorContext }>) =>
    OpenApprovalDecisionAdmission | Promise<OpenApprovalDecisionAdmission>;
  /**
   * Host-owned replay for a contributed Action's durable API approval. It
   * claims only artifacts whose strict target subject its adapter admits; null
   * leaves ordinary ApprovalRequest handling on the existing path.
   */
  targetActionApprovalReplay?: (args: Readonly<{
    /** Deployment creation reader bound by the executor to the re-admitted Run context. */
    readWorkflowInvocation?: (
      reference: Parameters<NonNullable<ActionExecutorContext['readWorkflowInvocation']>>[0],
      context: ActionExecutorContext,
    ) => Promise<unknown>;
    artifactId: string;
    decision: 'approve' | 'reject' | 'cancel';
    narrowedInput?: z.infer<typeof ApprovalRequestDecideInputSchema>['narrowedInput'];
    triggerConsent?: z.infer<typeof ApprovalRequestDecideInputSchema>['triggerConsent'];
    /** Their App answers from this person's settings; it never counts as their own yes. */
    bySettings?: true;
    /** Host-read body for initial family routing only, never Action input or later authority. */
    initialRead?: Readonly<{ request: unknown }>;
    callerGrant?: ApiTokenGrantV1;
    context?: ActionExecutorContext;
    signal?: AbortSignal;
    /** The executor's one publication to the asking Session, given the finished request and its receipt writer. */
    publishResult?: (args: Readonly<{ artifactId: string; request: TargetActionApprovalRequestV1;
      writeDelivery: (delivery: SessionInputAdmissionResultV1) => Promise<unknown> }>) => Promise<SessionInputAdmissionResultV1 | undefined>;
  }>) => Promise<ActionExecuteResult | null>;
  // Local inventory + discovery (voice)
  pathsListRecent?: (args: Readonly<{ machineId?: string; limit?: number }>) => Promise<unknown>;
  projectSourcesList?: (input: ProjectSourcesListInputV1, context: ActionExecutorContext) => Promise<ProjectSourcesListOutputV1 | ActionExecuteFailure>;
  projectSourcesRead?: (input: ProjectSourcesReadInputV1, context: ActionExecutorContext) => Promise<ProjectSourcesReadOutputV1 | ActionExecuteFailure>;
  projectSourcesCreate?: (input: ProjectSourcesCreateInputV1, context: ActionExecutorContext) => Promise<ProjectSourcesCreateOutputV1 | ActionExecuteFailure>;
  linkCreatedProjectSource?: (input: Readonly<{
    checkout: NonNullable<ProjectSourcesCreateActionInputV1['checkout']>;
    source: Pick<ProjectSourceV1, 'id' | 'revision'>;
  }>, context: ActionExecutorContext) => Promise<ProjectSourceCheckoutLinkV1>;
  /** `shares`: whom this change names, for the keys it delivers. */
  projectSourcesUpdate?: (input: ProjectSourcesUpdateInputV1, context: ActionExecutorContext, shares?: import('../../teams/itemShareRecordV1.js').ItemSharesV1) => Promise<ProjectSourcesUpdateOutputV1 | ActionExecuteFailure>;
  projectSourcesDelete?: (input: ProjectSourcesDeleteInputV1, context: ActionExecutorContext) => Promise<ProjectSourcesDeleteOutputV1 | ActionExecuteFailure>;
  projectSourcesMoveToTeam?: (input: ProjectSourcesMoveToTeamInputV1, context: ActionExecutorContext) => Promise<ProjectSourcesMoveToTeamOutputV1 | ActionExecuteFailure>;
  deploymentAction?: (actionId: DeploymentTransportActionIdV1, input: DeploymentActionInputV1,
    context: ActionExecutorContext,
    creationReview?: import('../../deployments/deploymentActionsV1.js').DeploymentEnvironmentCreationReviewV1,
  ) => Promise<DeploymentActionOutputV1 | ActionApprovalRequestCreatedResult | ActionExecuteFailure>;
  deploymentTargetCheck?: (input: import('../../deployments/deploymentActionsV1.js').DeploymentTargetCheckInputV1,
    context: ActionExecutorContext, executeInspect: (action: Readonly<{ pluginId: string; localId: string }>,
      input: unknown, machineId?: string) => Promise<ActionExecuteResult>,
  ) => Promise<import('../../deployments/deploymentActionsV1.js').DeploymentTargetCheckResultV1 | ActionExecuteFailure>;
  deploymentBrokerCredential?: (
    actionId: import('../../deployments/deploymentActionIdsV1.js').DeploymentBrokerCredentialActionIdV1,
    input: import('../../deployments/deploymentActionsV1.js').DeploymentBrokerCredentialActionInputV1,
    context: ActionExecutorContext,
  ) => Promise<import('../../deployments/deploymentActionsV1.js').DeploymentBrokerCredentialActionResultV1 | ActionExecuteFailure>;
  /** Header-only Artifact port under the invoking Account; list presentation never opens bodies. */
  deploymentReadArtifactHeaders?: (artifactIds: readonly string[], context: ActionExecutorContext) =>
    Promise<readonly PromiseSettledResult<import('../../deployments/deploymentArtifactContentReferenceV1.js').OpenedDeploymentArtifactV1 | null>[]>;
  /** P60 hands off on the admitted workspace daemon under the authenticated Home/Account context. */
  deploymentPrepare?: (input: DeploymentPrepareInputV1, context: ActionExecutorContext,
    executeCanonicalAction?: (actionId: 'session.spawn_new' | 'session.message.send', input: unknown) => Promise<ActionExecuteResult>) =>
    Promise<DeploymentPrepareResultV1 | ActionApprovalRequestCreatedResult | ActionExecuteFailure>;
  /** Target-daemon semantic owner; no generic storage or approval bypass. */
  deploymentRestore?: (input: import('../../deployments/deploymentActionsV1.js').DeploymentBackupRestoreInputV1,
    context: ActionExecutorContext) => Promise<import('../../deployments/deploymentActionsV1.js').DeploymentBackupRestoreResultV1
      | ActionApprovalRequestCreatedResult | ActionOperationAcceptedResult | ActionExecuteFailure>;
  prepareDeploymentRestore?: (request: Readonly<{
    input: import('../../deployments/deploymentBackupRestoreV1.js').DeploymentBackupRestoreInputV1; context: ActionExecutorContext;
  }>) => Promise<Readonly<{ input: import('../../deployments/deploymentBackupRestoreV1.js').DeploymentBackupRestoreInputV1;
    preview: import('../../json/strictJsonValue.js').JsonValue }> | ActionExecuteFailure>;
  projectReadinessRead?: (input: import('../../projects/readinessV1.js').ProjectReadinessReadInputV1,
    context: ActionExecutorContext,
    executeCanonicalAction: (actionId: ActionId, input: unknown) => Promise<ActionExecuteResult>) =>
    Promise<import('../../projects/readinessV1.js').ProjectReadinessReadResultV1 | ActionExecuteFailure>;
  /** The installed target host owns configured backup reads/effects and their existing operation receipts. */
  deploymentBackupAction?: <TId extends import('../../deployments/deploymentActionsV1.js').DeploymentBackupActionIdV1>(
    actionId: TId, input: import('../../deployments/deploymentActionsV1.js').DeploymentBackupActionInputV1<TId>,
    context: ActionExecutorContext) => Promise<import('../../deployments/deploymentActionsV1.js').DeploymentBackupActionResultV1<TId>
    | ActionApprovalRequestCreatedResult | ActionOperationAcceptedResult | ActionExecuteFailure>;
  deploymentTemplateInstantiate?: (input: DeploymentTemplateInstantiateInputV1, context: ActionExecutorContext,
    review?: import('../../deployments/deploymentTemplateInstantiationV1.js').DeploymentTemplateInstantiationReviewV1) =>
    Promise<DeploymentTemplateInstantiateResultV1 | ActionApprovalRequestCreatedResult | ActionExecuteFailure>;
  /** The Environment controller composes repository export and the sole definition switch. */
  deploymentTelemetrySet?: (input: import('../../deployments/deploymentTelemetryV1.js').DeploymentEnvironmentTelemetrySetInputV1,
    context: ActionExecutorContext) => Promise<import('../../deployments/deploymentTelemetryV1.js').DeploymentEnvironmentTelemetrySetSuccessV1
      | ActionApprovalRequestCreatedResult | ActionExecuteFailure>;
  deploymentMoveToRepository?: (input: import('../../deployments/deploymentMoveToRepositoryV1.js').DeploymentMoveToRepositoryInputV1,
    context: ActionExecutorContext,
    executeCanonicalAction: (actionId: ActionId, input: unknown) => Promise<ActionExecuteResult>) => Promise<import('../../deployments/deploymentMoveToRepositoryV1.js').DeploymentMoveToRepositoryResultV1
      | ActionApprovalRequestCreatedResult | ActionExecuteFailure>;
  prepareDeploymentTemplateInstantiation?: (request: Readonly<{ input: DeploymentTemplateInstantiateInputV1; context: ActionExecutorContext;
    executeCanonicalAction?: (actionId: ActionId, input: unknown) => Promise<ActionExecuteResult> }>) =>
    Promise<Readonly<{ input: DeploymentTemplateInstantiateInputV1; preview: import('../../json/strictJsonValue.js').JsonValue;
      hostReviewedChildren?: HostReviewedChildrenPreparationV1 }> | ActionExecuteFailure>;
  /** Creation resolves once and retains exact protected Artifact operands through review and execution. */
  prepareDeploymentEnvironmentCreate?: (request: Readonly<{
    input: import('../../deployments/deploymentActionsV1.js').DeploymentEnvironmentCreateIntentInputV1;
    context: ActionExecutorContext;
    creationReview?: import('../../deployments/deploymentActionsV1.js').DeploymentEnvironmentCreationReviewV1;
  }>) => Promise<Readonly<{ input: import('../../deployments/deploymentActionsV1.js').DeploymentEnvironmentCreateInputV1
      | import('../../deployments/deploymentActionsV1.js').DeploymentEnvironmentCreateIntentInputV1;
    preview: import('../../json/strictJsonValue.js').JsonValue; hostReviewedChildren?: HostReviewedChildrenPreparationV1 }> | ActionExecuteFailure>;
  prepareDeploymentVersionSave?: (request: Readonly<{
    input: import('../../deployments/deploymentVersionsV1.js').DeploymentVersionSaveActionInputV1;
    context: ActionExecutorContext;
    forApproval: boolean;
  }>) => Promise<Readonly<{ input: import('../../deployments/deploymentVersionsV1.js').DeploymentVersionSaveInputV1 }> | ActionExecuteFailure>;
  /** Exact current Source/Environment admission; invalid preview provenance never falls back to global policy. */
  resolveEnvironmentApprovalScope?: (args: Readonly<{
    actionId: ActionId | QualifiedPluginActionId;
    input: unknown;
    context: ActionExecutorContext;
    phase: 'prepare' | 'dispatch';
  }>) => Promise<import('../actionApprovalPolicy.js').ActionEnvironmentApprovalScopeAdmissionV1 | ActionExecuteFailure>;
  /** Exact Workflow data-result custody is prepared by the installed teardown owner. */
  prepareDeploymentTeardown?: (request: Readonly<{
    input: import('../../deployments/deploymentActionsV1.js').DeploymentTeardownActionInputV1;
    context: ActionExecutorContext;
    invokePreview?: (child: Pick<HostReviewedChildInvocationV1, 'action' | 'input'>) => Promise<ActionExecuteResult>;
    /** The incumbent authorized Workflow owner opens Account-mode content. */
    readWorkflowInvocation(reference: import('../../deployments/deploymentActionsV1.js').DeploymentDataCreationReferenceV1): Promise<unknown>;
  }>) => Promise<Readonly<{ input: import('../../deployments/deploymentActionsV1.js').DeploymentTeardownPreparedInputV1;
    preview: import('../../json/strictJsonValue.js').JsonValue; hostReviewedChildren?: HostReviewedChildrenPlanV1 }> | ActionExecuteFailure>;
  /** Installed host native review pins candidate provenance before generic approval and admission. */
  prepareDeploymentAction?: (request: Readonly<{
    actionId: 'deployments.deploy' | 'deployments.rollback' | 'deployments.promote';
    input: DeploymentDeployActionInputV1 | DeploymentRollbackActionInputV1 | DeploymentPromoteActionInputV1;
    context: ActionExecutorContext;
  }>) => Promise<Readonly<{ input: DeploymentDeployInputV1 | DeploymentRollbackInputV1 | DeploymentPromoteInputV1;
    preview: import('../../json/strictJsonValue.js').JsonValue;
    /** The native review found no new consequence to ask a person to accept. */
    defaultUiConfirmation?: false;
    /** Actual demanded target roles selected with these same prepared candidate facts. */
    hostReviewedChildren?: HostReviewedChildrenPlanV1 }> | ActionExecuteFailure
    | Readonly<{
      /** Host-private observation of an already accepted pending operation.
       * Not an executable effect, wire value, or authority to skip approval. */
      observePendingOperation(context: ActionExecutorContext): Promise<ActionExecuteResult>;
    }>>;
  /**
   * The Account's persisted project registry, each row carrying the resolved
   * hosting provider and worktrees its SCM working snapshot already holds.
   *
   * It projects private Project Account rows and already-resolved SCM facts;
   * it never discovers repositories or registers unaccepted directories.
   * A host without the authenticated row reader installs no dependency and
   * the Action reports `unsupported_action`, so a caller can tell "this client
   * cannot list projects" from "you have no matching project" — the two need
   * different words in front of a reader.
   */
  projectsList?: (args: Readonly<z.infer<typeof ProjectsListInputSchema>>, context?: ActionExecutorContext) => Promise<unknown>;
  /** Exact answering-client page catalog; no Machine or page-body acquisition. */
  projectsPagesList?: (args: ProjectPagesListInputV1, context?: ActionExecutorContext) => Promise<ProjectPagesListOutputV1 | ActionExecuteFailure>;
  /**
   * The Account's opened checkouts as complete refs, for the typed Checkout input's choices. It reads the same
   * private Project rows and admission as `projectsList`, and answers a failure envelope when they are not admitted.
   */
  projectWorkspaceRefs?: (args: Readonly<{ serverId?: string; includeUsageProjects?: boolean; actionId?: 'review.start' }>, context?: ActionExecutorContext) => Promise<
    Readonly<{ workspaceRefs: readonly unknown[]; usageProjects?: import('../../usage/usageFilterOptions.js').UsageProjectOptionFacts }>
    | Readonly<{ ok: false; errorCode: string; error: string }>>;
  /**
   * The Account's saved Checks named as its Checks list names them, for the Check widget's choices. Only a host that
   * opens the Account's private Check definitions supplies it; the read decides nothing about results.
   */
  savedHealthChecksList?: (args: import('../../inputs/savedHealthCheckOptions.js').SavedHealthChecksListInputV1, context?: ActionExecutorContext) => Promise<
    import('../../inputs/savedHealthCheckOptions.js').SavedHealthChecksListResultV1 | ActionExecuteFailure>;
  /** The answering client's name for the exact Home addressed by an input form. */
  inputHomeLabel?: (serverId: string) => string;
  projectsContextUpdate?: (args: ProjectContextUpdateInputV1, context?: ActionExecutorContext) => Promise<ProjectContextUpdateOutputV1>;
  projectsVisibilitySet?: (args: import('../../projects/projectVisibilityV1.js').ProjectVisibilitySetInputV1, context?: ActionExecutorContext) => Promise<import('../../projects/projectVisibilityV1.js').ProjectVisibilitySetOutputV1>;
  projectsOrganizationUpdate?: (args: import('../../projects/projectOrganizationV1.js').ProjectOrganizationUpdateInputV1, context?: ActionExecutorContext) => Promise<import('../../projects/projectOrganizationV1.js').ProjectOrganizationUpdateOutputV1>;
  readProjectSetupApprovalRow?: (project: import('../../workspaces/workspaceRefV1.js').QualifiedProjectKeyV1,
    context: ActionExecutorContext) => Promise<Readonly<{
      organization: import('../../projects/projectAccountRowsV1.js').ProjectAccountOrganizationV1;
      revision: number;
    }> | ActionExecuteFailure>;
  projectsSetupSet?: (args: Readonly<{ input: import('../../projects/projectSetupSetV1.js').ProjectSetupSetInputV1;
    context: ActionExecutorContext;
    executeCanonicalAction: (actionId: ActionId, input: unknown) => Promise<ActionExecuteResult>;
  }>) => Promise<import('../../projects/projectSetupSetV1.js').ProjectSetupSetOutputV1>;
  projectsSessionDefaultsGet?: (args: import('../../projects/loadManagedSessionDefaultsContextV1.js').ProjectSessionDefaultsGetInputV1, context?: ActionExecutorContext) => Promise<import('../../projects/loadManagedSessionDefaultsContextV1.js').ProjectSessionDefaultsGetOutputV1 | ActionExecuteFailure>;
  projectsWorkspaceUpdate?: (args: import('../../projects/projectWorkspaceActionsV1.js').ProjectWorkspaceUpdateInputV1, context?: ActionExecutorContext) => Promise<import('../../projects/projectWorkspaceActionsV1.js').ProjectWorkspaceUpdateOutputV1>;
  projectsServicesPin?: (args: import('../../projects/projectServicesActionsV1.js').ProjectServicesPinInputV1, context?: ActionExecutorContext) => Promise<import('../../projects/projectServicesActionsV1.js').ProjectServicesPinOutputV1>;
  projectsWorkspaceForget?: (args: import('../../projects/projectWorkspaceActionsV1.js').ProjectWorkspaceForgetInputV1, context?: ActionExecutorContext) => Promise<import('../../projects/projectWorkspaceActionsV1.js').ProjectWorkspaceForgetOutputV1>;
  promptInvocationsList?: (args: Readonly<{ limit?: number; signal?: AbortSignal }>) => Promise<unknown>;
  promptInvocationResolve?: (args: Readonly<{ invocationId: string; argsText?: string; sessionId?: string | null; signal?: AbortSignal }>) => Promise<unknown>;
  machinesList?: (args: Readonly<{ serverId?: string; sharedWithTeamId?: string; limit?: number; refresh?: boolean; purpose?: 'input' }>, context?: ActionExecutorContext) => Promise<unknown>;
  machineDetail?: (input: z.infer<typeof import('../specs/machine/discovery.js').MachineDetailInputSchema>,
    context: ActionExecutorContext) => Promise<z.infer<typeof import('../specs/machine/discovery.js').MachineDetailResultSchema> | ActionExecuteFailure>;
  /** Inert declarations or the exact target's cold recipe family; neither grants installation authority. */
  machineRecipesRead?: (args: Readonly<({ offerings: true; homeId?: never; machineId?: never }
    | { offerings?: never; homeId: string; machineId: string }) & {
    recipeRefs?: readonly import('../../machines/setup/machineRecipeV1.js').MachineRecipeReferenceV1[] }>, context: ActionExecutorContext) => Promise<
    Readonly<{ entries: readonly import('../../daemon/contributionRegistryProjection.js').PluginProjectedMachineRecipeEntryV1[];
      target?: import('../../daemon/contributionRegistryProjection.js').MachineRecipeReadTargetV1 }> | ActionExecuteFailure
  >;
  homeConnect?: (input: z.infer<typeof HomeConnectInputSchema>, context: ActionExecutorContext) => Promise<z.infer<typeof HomeConnectOutputSchema> | ActionExecuteFailure>;
  homeClientCertificateChange?: (operation: 'replace' | 'remove',
    input: z.infer<typeof import('../specs/machineConnection.js').HomeClientCertificateChangeInputSchema>, context: ActionExecutorContext) =>
    Promise<z.infer<typeof import('../specs/machineConnection.js').HomeClientCertificateChangeOutputSchema> | ActionExecuteFailure>;
  homeClientSelection?: (request: HomeClientSelectionRequest, context: ActionExecutorContext) =>
    Promise<z.infer<typeof HomeConnectAndFocusOutputSchema> | ActionExecuteFailure>;
  personalHomeCreate?: (input: z.infer<typeof PersonalHomeCreateInputSchema>, context: ActionExecutorContext) => Promise<z.infer<typeof PersonalHomeCreateOutputSchema> | ActionExecuteFailure>;
  homeReconnect?: (input: z.infer<typeof HomeReconnectInputSchema>, context: ActionExecutorContext) => Promise<z.infer<typeof HomeReconnectOutputSchema> | ActionExecuteFailure>;
  machineAddCommand?: (input: z.infer<typeof MachineAddCommandInputSchema>, context: ActionExecutorContext) => Promise<z.infer<typeof MachineAddCommandOutputSchema> | ActionExecuteFailure>;
  machineAddSshTaskAction?: (actionId: MachineAddSshActionId, input: unknown, context: ActionExecutorContext) => Promise<unknown>;
  /** Answering-client custody for the exact retained managed installation prompt. */
  machineManagedInstallationRespond?: (input: z.infer<typeof import('../specs/machineConnection.js').MachineManagedInstallationRespondInputSchema>, context: ActionExecutorContext) => Promise<unknown>;
  machineAddLocalStart?: (input: z.infer<typeof import('../specs/machineConnection.js').MachineAddLocalStartInputSchema>, context: ActionExecutorContext) => Promise<unknown>;
  machineAddLocalCancel?: (input: z.infer<typeof import('../specs/machineConnection.js').MachineAddSshCancelInputSchema>, context: ActionExecutorContext) => Promise<unknown>;
  localDaemonServiceAction?: (actionId: LocalDaemonServiceActionId, input: unknown, context: ActionExecutorContext) => Promise<unknown>;
  machinePairingCreate?: (input: z.infer<typeof MachinePairingCreateInputSchema>, context: ActionExecutorContext) => Promise<z.infer<typeof MachinePairingCreateOutputSchema> | ActionExecuteFailure>;
  machinePairingCancel?: (input: z.infer<typeof MachinePairingCancelInputSchema>, context: ActionExecutorContext) => Promise<z.infer<typeof MachinePairingCancelOutputSchema> | ActionExecuteFailure>;
  machineActivityList?: (input: z.infer<typeof import('../specs/machineConnection.js').MachineActivityListActionInputV1Schema>,
    context: ActionExecutorContext) => Promise<unknown>;
  machinePageAction?: (request: Readonly<{ actionId: MachinePageActionId; input: MachinePageActionInput; context: ActionExecutorContext }>) => Promise<unknown>;
  machineTerminalAction?: (request: Readonly<{ actionId: MachineTerminalActionId; input: MachineTerminalActionInput; context: ActionExecutorContext; signal?: AbortSignal }>) => Promise<unknown>;
  serversList?: (args: Readonly<{ limit?: number }>) => Promise<unknown>;
  reviewEnginesList?: (args: ReviewEngineInventoryQuery, context?: ActionExecutorContext) => Promise<unknown>;
  /** Caller-owned Account delivery; the host checks visibility of any deep link. */
  notificationsNotifyMe?: (
    input: NotificationsNotifyMeInputV1,
    context: ActionExecutorContext,
    options?: Readonly<{ channelsOnly: true }>,
  ) => Promise<NotificationsNotifyMeResultV1 | ActionExecuteFailure>;
  /** Machine-owned capture/render preparation; delivery stays at notificationsNotifyMe. */
  reportsBoardDigest?: ((input: ReportsBoardDigestInputV1, context: ActionExecutorContext) =>
    Promise<ReportsBoardDigestPreparedV1 | ReportsBoardDigestEstimateResultV1 | ActionExecuteFailure>) & Readonly<{
      quote?: (input: ReportsBoardDigestInputV1, context: ActionExecutorContext, budget: Readonly<{ maximumUsd?: number }>) =>
        Promise<ReportsBoardDigestSourceEstimatesV1 | ActionExecuteFailure>;
    }>;
  webhookCall?: (input: z.infer<typeof WorkflowWebhookInputV1Schema>, context: ActionExecutorContext)
    => Promise<z.infer<typeof WorkflowWebhookOutputV1Schema> | ActionExecuteFailure>;
  machineCommandRun?: (input: z.infer<typeof WorkflowMachineCommandInputV1Schema>, context: ActionExecutorContext)
    => Promise<WorkflowMachineCommandRunnerOutputV1 | ActionExecuteFailure>;
  /** Configured channel ids and labels from the executing Account host. */
  notificationChannelsList?: (context: ActionExecutorContext) => Promise<unknown>;
  /**
   * Resolves the V2 authored Session Agent identity through the current host
   * catalog before a Session-spawn dynamic option source reaches inventory.
   * This is deliberately host-owned: Protocol validates the public target,
   * while the host owns its current contribution catalog and backend key.
   */
  resolveSessionSpawnAgentInventorySelection?: (args: Readonly<{
    agentTarget: AgentExecutionTargetV1;
    machineId?: string;
    serverId?: string;
  }>) => Promise<Readonly<{
    agentId: string;
    backendTargetKey: string;
  }> | null> | Readonly<{
    agentId: string;
    backendTargetKey: string;
  }> | null;
  formatAgentReadinessDescription?: (state: MachineAgentExecutionStateV1) => string;
  /** `catalogOnly`: the Agents there are, without waiting for what the Machine finds out about each. Launch admission checks the chosen one. */
  agentsBackendsList?: (args: Readonly<{ includeDisabled?: boolean; limit?: number; machineId?: string; sessionCreateOnly?: boolean; backgroundRunWorkspaceWrites?: 'deny'; cloudTargetKey?: string; catalogOnly?: true }>, context?: ActionExecutorContext,
    onAcpCatalog?: (catalog: AcpCatalogSnapshotV1 | null) => void) => Promise<AgentsBackendsListOutput>;
  /** Per Agent routing id: the Account's connected-service default satisfies authentication, cannot be read, or is native. */
  agentsConnectedDefaultRoutesRead?: (args: Readonly<{ machineId?: string; agentIds: readonly string[]; signal?: AbortSignal }>, context: ActionExecutorContext) => Promise<Readonly<Record<string, 'connected' | 'unavailable' | 'native'>>>;
  machineAgentSignInStart?: (args: MachinesAgentsSignInStartInput & { serverId?: string; signal?: AbortSignal }, context: ActionExecutorContext) => Promise<MachinesAgentsSignInStartOutput>;
  machineAgentSignInStatus?: (args: MachinesAgentsSignInStatusInput & { serverId?: string; signal?: AbortSignal }, context: ActionExecutorContext) => Promise<AgentSignInStatusResponse>;
  machineAgentSignInCancel?: (args: MachinesAgentsSignInCancelInput & { serverId?: string; signal?: AbortSignal }, context: ActionExecutorContext) => Promise<MachinesAgentsSignInCancelOutput>;
  machineAgentSignInRestart?: (args: MachinesAgentsSignInRestartInput & { serverId?: string; signal?: AbortSignal }, context: ActionExecutorContext) => Promise<MachinesAgentsSignInStartOutput>;
  machinesAgentsList?: (args: MachinesAgentsListInput & Readonly<{ draftDefinitions?: readonly MachineAcpInventoryDefinition[];
    /** The free list has already read its Account catalogue. Null means its custody is withheld. */
    appliedAcpCatalog?: AcpCatalogSnapshotV1 | null }>, context: ActionExecutorContext) => Promise<MachinesAgentsListOutput | ActionExecuteFailure>;
  workflowEventsList?: (args: WorkflowEventsListInputV1, context: ActionExecutorContext) => Promise<WorkflowEventsListOutputV1 | ActionExecuteFailure>;
  organizationPolicy?: OrganizationPolicyLoadResult;
  workspaceFilesSearch?: (args: PublicActionInputById['workspace.files.search'], context: ActionExecutorContext) => Promise<DaemonWorkspaceFileSearchResponse | ActionExecuteFailure>;
  isReadOnlyWorkspaceShellCommand?: Parameters<typeof import('../decisionAuthority.js').isActionWorkspaceWriteV1>[2];
  workspaceFilesExec?: (args: PublicActionInputById['workspace.files.exec'], context: ActionExecutorContext) =>
    Promise<import('../../machines/workspaceFiles.js').DaemonWorkspaceFileExecResult | ActionExecuteFailure>;
  languageIntelligenceQuery?: (args: Readonly<{ machineId: string; actionId: import('../codeIntelligenceActionIdsV1.js').CodeIntelligenceQueryActionId; request: DaemonLspQueryRequest }>, context: ActionExecutorContext) => Promise<DaemonLspQueryResponse | ActionExecuteFailure>;
  languageIntelligenceRestart?: (args: Readonly<{ machineId: string; request: DaemonLspRestartRequest }>, context: ActionExecutorContext) => Promise<DaemonLspRestartResponse | ActionExecuteFailure>;
  languageIntelligenceApply?: (args: Readonly<{ machineId: string; request: DaemonLspApplyRequest; actionId: 'code.rename.apply' | 'code.file.rename.apply' | 'code.codeAction.apply' | 'code.format.apply' | 'code.imports.organize' }>, context: ActionExecutorContext) => Promise<DaemonLspApplyResponse | ActionApprovalRequestCreatedResult | ActionExecuteFailure>;
  workspaceFilesReplacePreview?: (args: WorkspaceFilesReplacePreviewActionInput, context: ActionExecutorContext) => Promise<DaemonWorkspaceFileReplacePreviewResponse | ActionExecuteFailure>;
  workspaceFilesReplace?: (args: WorkspaceFilesReplaceActionInput, context: ActionExecutorContext) => Promise<WorkspaceFilesReplaceActionOutput | ActionApprovalRequestCreatedResult | ActionExecuteFailure>;
  machineAgentInstallStart?: (args: DaemonAgentInstallStartRequest & {
    machineId: string; serverId?: string; signal?: AbortSignal;
    context?: ActionExecutorContext;
    effectActionId?: 'machines.agents.install' | 'machines.agents.uninstall' | 'agents.acp.backends.installFromRegistry';
  }) => Promise<DaemonAgentInstallStartResponse | ActionExecuteFailure>;
  machineAgentInstallRead?: (args: DaemonAgentInstallReadRequest & {
    machineId: string; serverId?: string; signal?: AbortSignal;
    context?: ActionExecutorContext;
    effectActionId?: 'machines.agents.install.status';
  }) => Promise<DaemonAgentInstallReadResponse | ActionExecuteFailure>;
  machineAgentInstallList?: (args: Readonly<{ machineId: string }>, context: ActionExecutorContext) => Promise<DaemonAgentInstallListResponse | ActionExecuteFailure>;
  machineAgentInstallCancel?: (args: DaemonAgentInstallCancelRequest & {
    machineId: string; serverId?: string; signal?: AbortSignal;
    context?: ActionExecutorContext;
    effectActionId?: 'machines.agents.install.cancel';
  }) => Promise<DaemonAgentInstallCancelResponse | ActionExecuteFailure>;
  agentsModelsList?: (args: Readonly<{
    purpose?: 'scm_diff_summary' | 'llm_task_runner';
    task?: import('../../llm/tasks/llmTaskRunnerSelection.js').LlmTaskIdV1;
    choice?: import('../../llm/tasks/llmTaskRunnerConfigV1.js').LlmTaskRunnerChoiceV1;
    sessionAgentTargetKey?: string;
    discoveryTargetKey?: string;
    modelSelector?: import('../../scm/diffSummary.js').ScmDiffSummaryModelSelector;
    agentId?: string;
    machineId?: string;
    serverId?: string;
    limit?: number;
    backendTargetKey?: string;
    probe?: AgentInventoryProbeInput;
    /** Only the admitted Session-spawn model field requests the Provider read projection. */
    includeProviderProjection?: true;
    signal?: AbortSignal;
  }>, context?: ActionExecutorContext) => Promise<unknown>;
  agentsConfigOptionsList?: (args: Readonly<{ agentId?: string; machineId?: string; serverId?: string; limit?: number; backendTargetKey?: string; modelId?: string; probe?: AgentInventoryProbeInput; signal?: AbortSignal }>, context?: ActionExecutorContext) => Promise<unknown>;
  agentsSessionModesList?: (args: Readonly<{ agentId?: string; machineId?: string; serverId?: string; limit?: number; backendTargetKey?: string; probe?: AgentInventoryProbeInput; signal?: AbortSignal }>, context?: ActionExecutorContext) => Promise<unknown>;
  spawnProfilesList?: (args: Readonly<{ agentId?: string; backendTargetKey?: string; limit?: number }>) => Promise<unknown>;
  spawnConnectedServicesList?: (args: Readonly<{ agentId?: string; backendTargetKey?: string; machineId?: string; serverId?: string; includeUnavailable?: boolean; includeDefaults?: boolean }>, context?: ActionExecutorContext) => Promise<unknown>;
  spawnMcpServersPreview?: (args: Readonly<{
    agentId?: string;
    backendTargetKey?: string;
    machineId?: string;
    directory?: string;
    selection?: unknown;
    limit?: number;
  }>, context?: ActionExecutorContext) => Promise<unknown>;
  spawnCapabilitiesPreview?: (args: SpawnCapabilitiesPreviewInputV1, context: ActionExecutorContext) => Promise<unknown>;
  readPortableSpawnCapabilities?: (args: Pick<SpawnCapabilitiesPreviewInputV1, 'agentId'>, context: ActionExecutorContext) =>
    Promise<import('../../mcp/servers/previewV1.js').PortableSpawnCapabilitiesAccountV1 | ActionExecuteFailure | null>;
  sessionCapabilitiesGet?: (args: SessionCapabilitiesGetInputV1, context: ActionExecutorContext) => Promise<unknown>;
  sessionCapabilities?: SessionCapabilitiesActionPortV1;
  sessionToolsSearch?: (args: AdmittedActionInputById['tools.search'], context: ActionExecutorContext) => Promise<unknown>;
  sessionToolsDescribe?: (args: AdmittedActionInputById['tools.describe'], context: ActionExecutorContext) => Promise<unknown>;
  sessionToolsCall?: (args: AdmittedActionInputById['tools.call'], context: ActionExecutorContext) => Promise<unknown>;
  mcpAppResourceRead?: (args: import('../../mcp/apps/mcpAppSessionV1.js').McpAppResourceReadInputV1,
    context: ActionExecutorContext) => Promise<ActionExecuteResult>;
  mcpAppToolCall?: (args: import('../../mcp/apps/mcpAppSessionV1.js').McpAppToolCallInputV1,
    context: ActionExecutorContext) => Promise<ActionExecuteResult>;

  // Session messaging (socket message event, server-scoped)
  sessionContinuationInspect?: (args: Readonly<{
    input: AdmittedActionInputById['session.continuation.inspect'];
    context: ActionExecutorContext;
    serverId?: string | null;
  }>) => Promise<unknown>;
  sessionAgentTransition?: (args: Readonly<{
    request: SessionAgentTransitionRequestV1;
    context: ActionExecutorContext;
    serverId?: string | null;
    sessionInputSource?: NonNullable<Parameters<NonNullable<ActionExecutorDeps['sessionSendMessage']>>[0]['sessionInputSource']>;
  }>) => Promise<unknown>;
  /** In-process authority for exact pictures staged by this caller before Action parsing. */
  ownsStagedSessionPictureUploadIds?: (ids: readonly string[]) => boolean;
  sessionSendMessage?: (args: Readonly<{
    context: ActionExecutorContext;
    /** In-process evidence for a durable publisher before admission errors are projected. */
    onUnconfirmedAdmissionError?: (error: unknown) => void;
    /** A guest's App-approved result requires the asking Session's sealed owner key binding. */
    requireOwnBoundResultKey?: true;
    /** Validated author intent retained for same-Action transport relays. */
    authoredInput?: SessionMessageSendAuthoredInput;
    /** Canonical host producer admission; in-process only, never Action JSON. */
    inputAdmission?: ReturnType<typeof import('../../sessions/messages/sessionInputAdmission.js').buildTrustedHostSessionInputAdmissionV1>;
    callerInputConstraints?: CallerInputConstraintsV1;
    sessionId: string;
    message: string;
    recipient?: ParticipantRecipientRoutingIdentityV1;
    /** Host-authored display text for an exact semantic Session operation. */
    displayText?: string;
    /** Host-authored structured metadata; never accepted from plugin input. */
    messageMeta?: Readonly<Record<string, unknown>>;
    requestedAction: PendingMessageRequestedActionV1;
    actionCaller?: ActionCaller;
    idempotencyKey?: string;
    /** Caller-retained durable input identity; plugin inputs derive their own. */
    localId?: string;
    source?: PluginSessionInputSourceV1;
    /**
     * Declared Composer attachment drafts authored by the plugin caller. The
     * host qualifies their plugin id from `actionCaller` and stamps identity
     * before they reach the Session-input writer.
     */
    attachments?: readonly PluginSessionInputAttachmentV1[];
    permissionModeOverride?: string;
    modelOverride?: string | null;
    providerConnectionId?: ProviderConnectionId | null;
    modelSelection?: import('../../providers/selection/v2.js').SessionModelSelection;
    reply?: 'none' | 'wait' | 'return';
    /** Exact human-selected return destination; the input owner attests the requester. */
    returnToSessionId?: string;
    timeoutSeconds?: number;
    serverId?: string | null;
    callerSurface?: keyof ActionSurfaces | null;
    /** Validated host-only source turn and immutable causal authority. */
    sessionInputSource?: Readonly<{
      sourceSessionId: string;
      sourceTurnId: string;
      sourceInputId?: string;
      via: 'action' | 'mcp';
      causalPermissionAuthority: SessionInputCausalPermissionAuthorityV1;
    }>;
    signal?: AbortSignal;
  }>) => Promise<unknown>;
  /** Stores a note in the transcript only; it is no input for the Agent. */
  sessionNoticeAdd?: (args: Readonly<{ sessionId: string; message: string; from?: string; localId?: string; signal?: AbortSignal }>) => Promise<unknown>;
  sessionMessageReactionMutate?: (args: Readonly<{
    input: import('../actionSpecs.js').AdmittedActionInputById[typeof import('../actionIds.js').SESSION_MESSAGE_REACTION_MUTATE_ACTION_ID_V1];
    signal?: AbortSignal;
  }>) => Promise<unknown>;
  sessionMessageReply?: (args: Readonly<{
    context: ActionExecutorContext;
    sessionId: string;
    requestLocalId: string;
    serverId?: string | null;
    signal?: AbortSignal;
  } & (
    | { reply: SessionMessageExplicitReplyV1; reviewDecision?: never }
    | { reviewDecision: Extract<SessionMessageReplyAccountMutationV1, { kind: 'discussion_review' | 'discussion_publication' }>; reply?: never }
  )>) => Promise<unknown>;
  sessionWakeControl?: (args: Readonly<{
    actionId: import('../actionIds.js').SessionWakeActionIdV1;
    sessionId: string;
    input: import('../actionSpecs.js').AdmittedActionInputById[import('../actionIds.js').SessionWakeActionIdV1];
    requestId?: string;
    /** The scheduling turn's person; the wake belongs to them. */
    actionRequestAttributionV1?: import('../actionRequestAttributionSchemaV1.js').ActionRequestAttributionV1;
    effectivePermissionCeiling?: import('../../runtime/permissionIntentV1.js').AgentPermissionIntentV1;
    signal?: AbortSignal;
  }>) => Promise<unknown>;
  sessionExchangeControl?: (args: Readonly<{
    context: ActionExecutorContext;
    sessionId: string;
    originInputLocalId: string;
    request: AutonomousExchangeControlRequestV1;
    serverId?: string | null;
    signal?: AbortSignal;
  }>) => Promise<unknown>;
  sessionExchangePrepare?: (args: Readonly<{
    context: ActionExecutorContext;
    sessionId: string;
    originInputLocalId: string;
    serverId?: string | null;
    signal?: AbortSignal;
  }>) => Promise<string | null>;
  sessionApprovalReviewerSet?: (args: Readonly<{ context: ActionExecutorContext; sessionId: string; enabled: boolean | null; serverId?: string | null }>) => Promise<unknown>;
  /**
   * `session.attention.set` host port (ORC R-10). It writes the organization batch route for the
   * exact Home and returns that route's per-Session results; it adds no store of its own.
   */
  sessionAttentionSet?: (args: Readonly<{
    context: ActionExecutorContext;
    sessionIds: readonly string[];
    request: SetSessionAttentionStandingRequest;
    serverId?: string | null;
    signal?: AbortSignal;
  }>) => Promise<unknown>;
  prepareSessionStateFieldApproval?: (args: Pick<SessionStateFieldActionWrite, 'actionId' | 'context' | 'fieldId' | 'sessionId'> & Readonly<{
    serverId: string;
    expectedMetadataRevision: number;
  }>) => Promise<SessionStateFieldApprovalBasisV1 | ActionExecuteFailure>;
  sessionStateFieldSet?: (args: SessionStateFieldActionWrite) => Promise<unknown>;
  sessionStop?: (args: Readonly<{ sessionId: string; stopIntent: SessionStopIntent; serverId?: string | null; context?: ActionExecutorContext; signal?: AbortSignal }>) => Promise<unknown>;
  sessionRuntimeRefresh?: (args: SessionRunnerRuntimeRefreshActionInputV1 & Readonly<{ context: ActionExecutorContext; signal?: AbortSignal }>) => Promise<unknown>;
  sessionTurnCancel?: (args: Readonly<{ sessionId: string; serverId?: string | null; context: ActionExecutorContext; signal?: AbortSignal }>) => Promise<unknown>;
  sessionCompact?: (args: Readonly<{ sessionId: string; instructions?: string; serverId?: string | null; context: ActionExecutorContext; signal?: AbortSignal }>) => Promise<unknown>;
  sessionTerminalComposerClear?: (args: Readonly<{
    sessionId: string;
    expectedStateAtMs?: number;
    serverId?: string | null;
  }>) => Promise<unknown>;
  manageSessionHooks?: (
    input: import('../../sessions/external/hookManagementV1.js').ManagedSessionHookActionInputV1,
    context: ActionExecutorContext,
  ) => Promise<unknown>;
  sessionPendingInputInterruptAndRun?: (args: Readonly<{
    sessionId: string;
    localId: string;
    expectedStateAtMs?: number;
    serverId?: string | null;
  }>) => Promise<unknown>;
  sessionPendingWithdraw?: (args: Readonly<{
    sessionId: string; localId: string; serverId?: string; targetExecutionRunId?: string;
    reason?: import('../../sessions/control/pendingWithdrawV1.js').SessionPendingWithdrawReasonV1;
    context: ActionExecutorContext;
  }>) => Promise<unknown>;
  sessionPendingSendNow?: (args: Readonly<z.infer<typeof SessionPendingSendNowInputSchema> & {
    context: ActionExecutorContext;
  }>) => Promise<unknown>;
  sessionPendingRequeue?: (args: Readonly<import('../../sessions/control/pendingDeliveryRecoveryV1.js').SessionPendingDeliveryRecoveryInputV1 & {
    context: ActionExecutorContext;
  }>) => Promise<unknown>;
  sessionPendingActionSet?: (args: Readonly<import('../../sessions/pending/pendingRequestedActionV1.js').SessionPendingActionSetInputV1 & {
    context: ActionExecutorContext;
  }>) => Promise<unknown>;
  sessionPendingRetry?: (args: Readonly<{
    input: import('../specs/session/pendingEdit.js').SessionPendingRetryInputV1;
    context: ActionExecutorContext;
  }>) => Promise<boolean>;
  sessionPendingEdit?: (args: Readonly<{
    input: import('../specs/session/pendingEdit.js').SessionPendingEditInputV1;
    context: ActionExecutorContext;
  }>) => Promise<unknown>;
  sessionPendingMarkHandled?: (args: Readonly<import('../../sessions/control/pendingDeliveryRecoveryV1.js').SessionPendingMarkHandledInputV1 & {
    context: ActionExecutorContext;
  }>) => Promise<unknown>;
  sessionPendingDismiss?: (args: Readonly<import('../../sessions/control/pendingDeliveryRecoveryV1.js').SessionPendingDeliveryRecoveryInputV1 & {
    context: ActionExecutorContext;
  }>) => Promise<unknown>;
  sessionPendingSendAsNew?: (args: Readonly<import('../../sessions/control/pendingDeliveryRecoveryV1.js').SessionPendingDeliveryRecoveryInputV1 & {
    context: ActionExecutorContext;
  }>) => Promise<unknown>;
  sessionPendingResetStartSet?: (args: Readonly<import('../../sessions/pending/pendingRequestedActionV1.js').PendingResetStartSetInputV1 & {
    context: ActionExecutorContext;
  }>) => Promise<unknown>;
  sessionPendingResetStartCancel?: (args: Readonly<{
    sessionId: string; localId: string; serverId?: string; context: ActionExecutorContext;
  }>) => Promise<unknown>;
  sessionPermissionModeSet?: (args: Readonly<{
    sessionId: string;
    context?: ActionExecutorContext;
    callerInputConstraints?: CallerInputConstraintsV1;
    permissionMode: string;
    applyTiming?: 'immediate' | 'next_prompt';
    serverId?: string | null;
  }>) => Promise<unknown>;
  sessionModelSet?: (args: Readonly<{
    sessionId: string;
    applyTiming?: 'immediate' | 'next_prompt';
    context?: ActionExecutorContext;
    callerInputConstraints?: CallerInputConstraintsV1;
    modelId?: string;
    captureBefore?: boolean;
    expected?: SessionModelMutationExpectedV1;
    modelSelection?: import('../../providers/selection/v2.js').ConnectedAccountSessionModelRefV2;
    connectedAccountBinding?: import('../../connect/connectedAccountPurposeBindings.js').QualifiedConnectedAccountPurposeBindingV1;
    providerConnectionId?: string | null;
    teamCredentialModel?: import('../../teams/credentials/resourceV1.js').TeamCredentialProviderModelSelectionV1;
    teamVisibilityGrantConsent?: Readonly<{ teamId: string }>;
    serverId?: string | null;
  }>) => Promise<unknown>;
  sessionArchiveSet?: (args: Readonly<{ sessionId: string; archived: boolean; context?: ActionExecutorContext; serverId?: string | null }>) => Promise<unknown>;
  /**
   * Durable Session-to-Session Follow authoring. The destination is always
   * explicit: Follow is a relation between two Sessions, so neither endpoint is
   * inherited from the ambient current Session.
   */
  sessionFollowAction?: (args: Readonly<{
    context: ActionExecutorContext;
    actionId: SessionFollowActionIdV1;
    input: Readonly<Record<string, unknown>>;
    serverId?: string | null;
    signal?: AbortSignal;
  }>) => Promise<unknown>;
  /** Complete own-Account rule facts; selector matching remains at the shared preview owner. */
  readSessionFollowRules?: (args: Readonly<{
    context: ActionExecutorContext;
    serverId: string;
    signal?: AbortSignal;
  }>) => Promise<Readonly<{ kind: 'complete'; rules: readonly import('../../sessions/follow/actions.js').OpenedSessionFollowRuleV1[] }>
    | Readonly<{ kind: 'unavailable' }>>;
  /** Authorized fact-bearing corpus adapter at the existing Session listing owner. */
  sessionFollowPreview?: (args: Readonly<{
    context: ActionExecutorContext;
    input: import('../../sessions/follow/actions.js').FollowPreviewActionInputV1;
    /** Inverse Follow membership evaluates only this authorized source, never the corpus. */
    sourceSessionId?: string;
    serverId?: string | null;
    signal?: AbortSignal;
  }>) => Promise<unknown>;
  /**
   * The one explicit-human Session read-state port (Lane 09B §5.3, E1).
   * Each executor host implements it once over its own incumbent authenticated
   * transport to the existing `POST /v2/sessions/:sessionId/read-state` domain
   * route: the UI over its exact-Home repository and the CLI over its
   * authenticated Account HTTP adapter. The host performs no second
   * persistence write, evaluation, response interpretation, or server
   * execution; it binds the exact Home SessionAddress and returns the route
   * payload for this executor's canonical Action projection.
   *
   * It is absent until that host's read-state producer exists, and the
   * executor then returns the canonical unsupported result rather than running
   * without a proven authority and policy path.
   */
  sessionReadStateAction?: (args: Readonly<{
    context: ActionExecutorContext;
    actionId: SessionReadStateActionIdV1;
    input: Readonly<Record<string, unknown>>;
    serverId?: string | null;
    signal?: AbortSignal;
  }>) => Promise<unknown>;
  sessionStatusGet?: (args: Readonly<{ sessionId: string; pendingRequest?: import('../../sessions/control/contract.js').SessionStatusPendingRequestLookup; includePendingRequestPresentation?: boolean; live?: boolean; readiness?: boolean; includeAcceptedWorkspace?: boolean; operation?: 'conversation' | 'credential'; credentialPurpose?: QualifiedConnectedAccountPurposeV1; credentialTeamSelection?: QualifiedConnectedAccountPurposeTeamResourceSelectionV1; serverId?: string | null; context?: ActionExecutorContext; signal?: AbortSignal }>) => Promise<unknown>;
  sessionInputResultGet?: (args: Readonly<{ sessionId: string; localId: string; projection?: 'reply'; timeoutSeconds?: number; callerPluginId?: string;
    context: ActionExecutorContext; serverId?: string | null; signal?: AbortSignal }>) => Promise<import('../../sessions/messages/sessionInputResultV1.js').SessionInputResultGetResultV1>;
  sessionHistoryGet?: (args: Readonly<{
    sessionId: string;
    limit?: number;
    format?: 'compact' | 'raw';
    includeStructuredPayload?: boolean;
    serverId?: string | null;
  }>) => Promise<unknown>;
  sessionTranscriptGet?: (args: Readonly<{
    context: ActionExecutorContext;
    sessionId: string;
    messageId?: string;
    localId?: string;
    projection?: 'externalShareableV1';
    callerPluginId?: string;
    limit?: number;
    cursor?: string | null;
    direction?: 'before' | 'after';
    scope?: 'main' | 'sidechain' | 'all';
    sidechainId?: string | null;
    roles?: readonly ('user' | 'assistant')[];
    includeTools?: boolean;
    includeReasoning?: boolean;
    includeEvents?: boolean;
    includeStructuredPayload?: boolean;
    includeRaw?: boolean;
    maxCharsPerMessage?: number | null;
    maxRawPayloadChars?: number | null;
    serverId?: string | null;
    signal?: AbortSignal;
  }>) => Promise<SessionTranscriptGetResult>;
  sessionEventsGet?: (args: Readonly<{
    sessionId: string;
    limit?: number;
    cursor?: string | null;
    direction?: 'before' | 'after';
    scope?: 'main' | 'sidechain' | 'all';
    sidechainId?: string | null;
    roles?: readonly ('user' | 'agent' | 'event' | 'unknown')[];
    kinds?: readonly string[];
    format?: 'compact' | 'raw';
    includeStructuredPayload?: boolean;
    includeRaw?: boolean;
    maxTextChars?: number;
    maxPayloadChars?: number;
    serverId?: string | null;
  }>, invocation: Readonly<{
    actionId: 'session.history.get' | 'session.events.get';
    input: unknown;
    context: ActionExecutorContext;
  }>) => Promise<unknown>;
  sessionWaitIdle?: (args: Readonly<{ sessionId: string; timeoutSeconds?: number; serverId?: string | null; context?: ActionExecutorContext; signal?: AbortSignal }>) => Promise<unknown>;
  sessionAwarenessWait?: (args: Readonly<{
    context: ActionExecutorContext;
    input: WaitActionInputV1;
    options: WaitOwnerOptionsV1;
    readAwareness: () => Promise<unknown>;
  }>) => Promise<WaitOwnerResultV1>;
  sessionWorkStateGet?: (args: Readonly<{ sessionId: string; serverId?: string | null }>) => Promise<unknown>;
  sessionTasksSet?: (input: SessionTasksSetInputV1, options?: Readonly<{ signal?: AbortSignal }>) => Promise<unknown>;
  sessionGoalGet?: (args: Readonly<{ sessionId: string; serverId?: string | null; context?: ActionExecutorContext; signal?: AbortSignal }>) => Promise<unknown>;
  sessionGoalSet?: (args: Readonly<{
    sessionId: string;
    objective?: string;
    status?: SessionGoalSetRequestV1['status'];
    expectedRevision?: SessionGoalSetRequestV1['expectedRevision'];
    conditions?: SessionGoalSetRequestV1['conditions'];
    conditionAnswer?: SessionGoalSetRequestV1['conditionAnswer'];
    conditionChangeReason?: SessionGoalSetRequestV1['conditionChangeReason'];
    tokenBudget?: number | null;
    serverId?: string | null;
    resumeInactiveWithInitialGoal?: boolean;
    context?: ActionExecutorContext;
    signal?: AbortSignal;
    actionRequestId?: string;
  }>) => Promise<unknown>;
  sessionGoalClear?: (args: Readonly<{ sessionId: string; serverId?: string | null; context?: ActionExecutorContext; signal?: AbortSignal }>) => Promise<unknown>;
  sessionUsageLimitWaitResumeEnable?: (args: Readonly<{
    sessionId: string;
    issueFingerprint?: string;
    resumePromptMode?: 'standard' | 'off' | 'custom';
    serverId?: string | null;
    context?: ActionExecutorContext;
  }>) => Promise<unknown>;
  sessionUsageLimitWaitResumeCancel?: (args: Readonly<{
    sessionId: string;
    issueFingerprint?: string | null;
    armedAtMs?: number;
    runtimeAuthRecoveryAttemptId?: string;
    serverId?: string | null;
    context?: ActionExecutorContext;
  }>) => Promise<unknown>;
  sessionUsageLimitCheckNow?: (args: Readonly<{
    sessionId: string;
    agentId?: string;
    resumePromptMode?: 'standard' | 'off' | 'custom';
    serverId?: string | null;
    context?: ActionExecutorContext;
  }>) => Promise<unknown>;
  sessionUsageLimitSwitchAccountNow?: (args: Readonly<{
    sessionId: string;
    agentId?: string;
    resumePromptMode?: 'standard' | 'off' | 'custom';
    serverId?: string | null;
    context?: ActionExecutorContext;
  }>) => Promise<unknown>;
  sessionUsageLimitConsumeResetCredit?: (args: Readonly<{
    sessionId: string;
    agentId?: string;
    issueFingerprint?: string;
    resumePromptMode?: 'standard' | 'off' | 'custom';
    serverId?: string | null;
    context?: ActionExecutorContext;
  }>) => Promise<unknown>;
  sessionVendorPluginCatalogList?: (args: Readonly<{ sessionId: string; cwd?: string; serverId?: string | null }>) => Promise<unknown>;
  sessionSkillCatalogList?: (args: Readonly<{ sessionId: string; cwd?: string; serverId?: string | null }>) => Promise<unknown>;

  // Permission response (session RPC, server-scoped)
  sessionPermissionRespond?: (args: Readonly<{
    sessionId: string;
    context?: ActionExecutorContext;
    decision?: SessionPermissionRespondActionDecisionV1;
    nativeChoice?: SessionPermissionRespondRpcParamsV1['nativeChoice'];
    hasOfferedFollowUp?: true;
    mode?: SessionPermissionRespondRpcParamsV1['mode'];
    reason?: string;
    requestId?: string | null;
    turnId?: string | null;
    requestCreatedAt?: SessionPermissionRespondRpcParamsV1['requestCreatedAt'];
    allowedTools?: readonly string[];
    updatedPermissions?: unknown;
    execPolicyAmendment?: SessionPermissionRespondRpcParamsV1['execPolicyAmendment'];
    serverId?: string | null;
    signal?: AbortSignal;
  }>) => Promise<unknown>;
  sessionPermissionRemoteAction?: (args: SessionPermissionRemoteActionArgs) => Promise<unknown>;
  sessionPlanOffer?: (args: Readonly<{
    sessionId: string;
    input: SessionPlanOfferInputV1;
    context: ActionExecutorContext;
  }>) => Promise<unknown>;
  sessionNeedsYouRaise?: (args: Readonly<{
    sessionId: string;
    input: SessionNeedsYouRaiseInputV1;
    context: ActionExecutorContext;
    serverId?: string | null;
    signal?: AbortSignal;
  }>) => Promise<unknown>;
  sessionUserActionAnswer?: (args: Readonly<{
    sessionId: string;
    context?: ActionExecutorContext;
    /** Exact occurrence and Action input verified by the approved replay. Host only. */
    reviewedAnswer?: true;
    requestId?: string | null;
    turnId?: string;
    requestCreatedAt?: number;
    disposition?: import('../../sessions/permissions/respondRpcParamsV1.js').SessionUserActionDispositionV1;
    answerConsentOutcome?: SessionAnswerConsentOutcomeV1;
    handover?: SessionQuestionHandoverChangeV1;
    handoverLocalId?: string;
    answers: readonly Readonly<{ question: string; values: readonly string[]; freeText?: string; note?: string }>[];
    decision?: 'approve' | 'reject' | 'request_changes';
    reason?: string;
    updatedPermissions?: unknown;
    serverId?: string | null;
    signal?: AbortSignal;
  }>) => Promise<unknown>;
  sessionModeSet?: (args: Readonly<{ sessionId: string; modeId: string; context?: ActionExecutorContext }>) => Promise<unknown>;
  sessionControlSwitch?: (args: Readonly<{
    sessionId: string;
    to: 'remote' | 'local';
    serverId?: string | null;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;
  sessionConfigOptionIntentSet?: (args: Readonly<import('../../sessions/control/sessionConfigOptionV1.js').SessionConfigOptionRequest & { serverId: string | null }>, context: ActionExecutorContext) =>
    Promise<import('../../sessions/control/sessionConfigOptionV1.js').SessionConfigOptionWriteReceipt | ActionExecuteFailure | null>;
  sessionConfigOptionSet?: (args: Readonly<import('../../sessions/control/sessionConfigOptionV1.js').SessionConfigOptionRequest & { machineId: string; serverId: string | null }>, context: ActionExecutorContext) => Promise<unknown>;
  sessionConfigOptionChoices?: (args: Readonly<{ sessionId: string; machineId: string; serverId: string | null }>, context: ActionExecutorContext) => Promise<unknown>;
  sessionConnectedServicesAuthSet?: (args: SessionConnectedServiceAuthSwitchRpcParams & Readonly<{ machineId: string; serverId?: string | null }>, context: ActionExecutorContext) => Promise<unknown>;
  sessionConnectedServicesAuthOptions?: (args: Readonly<{ sessionId: string; machineId: string; serverId?: string | null }>, context: ActionExecutorContext) => Promise<unknown>;
  readSessionComposerMetadata?: (session: Readonly<{ sessionId: string; serverId: string }>,
    context: ActionExecutorContext) => Promise<ActionExecuteFailure | Readonly<{ ok: true; result: unknown }>>;
  sessionModesList?: (args: Readonly<{ sessionId: string }>) => Promise<unknown>;

  // Voice panel targeting + session query tools
  sessionTargetPrimarySet?: (args: ActionSessionAddress | Readonly<{ sessionId: null; serverId?: null }>) => Promise<unknown>;
  sessionTargetTrackedSet?: (args: (
    | Readonly<{ sessionAddresses: readonly ActionSessionAddress[] }>
    | Readonly<{ sessionIds: readonly string[] }>
  ) & Readonly<{
    context: ActionExecutorContext;
    serverId?: string | null;
    signal?: AbortSignal;
  }>
  ) => Promise<
    import('../../sessions/follow/voiceTrackedTargetsCompatibilityV1.js').VoiceTrackedTargetsActionResultV1
  >;
  sessionList?: (args: Readonly<{
    context: ActionExecutorContext;
    project?: import('../../workspaces/workspaceRefV1.js').QualifiedProjectKeyV1 | 'current';
    query?: SessionListQueryV1;
    /** Internal projection of the same admitted Session list rows. */
    aroundRows?: Readonly<{ callerSessionId: string; includeFinished?: boolean }>;
    view?: SessionListViewV1;
    limit?: number;
    cursor?: string | null;
    includeLastMessagePreview?: boolean;
    activeOnly?: boolean;
    archivedOnly?: boolean;
    includeSystem?: boolean;
    resumableOnly?: boolean;
    includeRows?: boolean;
    serverId?: string | null;
    signal?: AbortSignal;
  }>) => Promise<unknown>;
  /** Fresh exact-id read through the Home's canonical managed-subtree read owner. */
  sessionRead?: (args: Readonly<{
    context: ActionExecutorContext;
    sessionIds: readonly string[];
    underSessionId: string;
    serverId?: string | null;
    signal?: AbortSignal;
  }>) => Promise<unknown>;
  sessionManagerSet?: (args: SessionManagerSetActionInputV1 & Readonly<{
    context: ActionExecutorContext;
    serverId?: string | null;
    signal?: AbortSignal;
  }>) => Promise<SessionManagerSetResultV1 | ActionExecuteFailure>;
  sessionUpdatePost?: (args: SessionUpdatePostInputV1 & Readonly<{ context: ActionExecutorContext }>) => Promise<unknown>;
  sessionActivityGet?: (args: Readonly<{ context: ActionExecutorContext; sessionId: string; view?: SessionActivityViewV1; peerWakeVersion?: 1; windowSeconds?: number; serverId?: string; signal?: AbortSignal }>) => Promise<unknown>;

  // Global voice controls
  resetGlobalVoiceAgent?: () => Promise<void> | void;
  teleportVoiceAgentToSessionRoot?: (args: Readonly<{ sessionId: string; serverId?: string }>) => Promise<unknown>;

  // Daemon-local memory (machine-scoped RPC)
  daemonMemorySettingsGet?: (args: Readonly<{ machineId: string; context: ActionExecutorContext; serverId?: string | null; signal?: AbortSignal }>) => Promise<MemorySettingsV1>;
  daemonMemorySettingsSet?: (args: Readonly<{ machineId: string; context: ActionExecutorContext; request: MemorySettingsWriteRequestV1; serverId?: string | null; signal?: AbortSignal }>) => Promise<unknown>;
  daemonMemoryStatus?: (args: Readonly<{ machineId: string; context: ActionExecutorContext; serverId?: string | null; signal?: AbortSignal }>) => Promise<MemoryStatusV1>;
  daemonMemoryClearIndex?: (args: Readonly<{ machineId: string; context: ActionExecutorContext; serverId?: string | null; signal?: AbortSignal }>) => Promise<{ ok: true }>;
  searchConversations?: (args: Readonly<{ input: SearchConversationsInputV1; context: ActionExecutorContext }>) => Promise<unknown>;
  daemonMemorySearch?: (args: Readonly<{
    machineId: string;
    query: MemorySearchQueryV1;
    serverId?: string | null;
    signal?: AbortSignal;
  }>) => Promise<MemorySearchResultV1>;
  daemonMemoryGetWindow?: (args: Readonly<MemoryWindowRequestV1 & {
    machineId: string;
    serverId?: string | null;
    signal?: AbortSignal;
  }>) => Promise<MemoryWindowV1>;
  daemonMemoryEnsureUpToDate?: (args: Readonly<{ machineId: string; sessionId?: string; serverId?: string | null }>) => Promise<unknown>;

  // Approval queue (optional)
  approvalsList?: (args: Readonly<{
    status?: ApprovalRequest['status'] | null;
    actionId?: ActionId | null;
    /** Exact server-visible non-content approval subject selector. */
    subjectKey?: string | null;
    cursor?: string | null;
    limit?: number | null;
    serverId?: string | null;
    /** Exact Session scope for target-bound public approval observation. */
    sessionId?: string | null;
    projectPublicRequest?: (request: ApprovalRequest | TargetActionApprovalRequestV1) => ApprovalRequestPublicRead | undefined;
    /** Host-admitted credential targets constrain both private index demand and body disclosure. */
    targetGrant?: ApiTokenGrantV1 | null;
    resolveSessionMachineId?: (sessionId: string) => Promise<string | null>;
    /** Open caller-originated or result-publication requests for one exact Workflow Run. */
    workflowRunId?: string | null;
  }>) => Promise<ApprovalQueueListResultV1>;
  approvalsCreate?: (args: Readonly<{ request: CurrentApprovalRequest; serverId?: string | null;
    continuationSourceId?: string;
    /** Prepare only an absent approval. An incumbent keeps its admitted checks. */
    prepareNewRequest?: (artifactId: string) => Promise<ApprovalRequestV2>;
    /** Host-only custody for the Artifact write; excluded from the persisted request. */
    context?: ActionExecutorContext;
  }>) => Promise<{ artifactId: string; request?: ApprovalRequest }>;
  approvalsReadContinuation?: (args: Readonly<{
    accountId: string; actionId: ActionId; occurrence: string; context: ActionExecutorContext;
  }>) => Promise<Awaited<ReturnType<typeof import('../../approvals/creation.js').readApprovalRequestContinuationV1>> | null>;
  approvalsGet?: (args: Readonly<{ artifactId: string; serverId?: string | null;
    /** Unattended Machine publication requires proof of creation with the Account's own key. */
    requireAccountApprovalKey?: true;
  }>) => Promise<ParsedApprovalArtifactBodyV1['request'] | null>;
  approvalsUpdate?: (args: Readonly<{ artifactId: string; request: ApprovalRequest; serverId?: string | null; context?: ActionExecutorContext;
    /** Lifecycle basis observed by the settling owner, checked before the existing Artifact revision CAS. */
    expectedStatus?: ApprovalRequest['status'];
  }>) => Promise<{ ok: true } | (ActionExecuteFailure & {
    /** Host-only writer proof; absence preserves uncertainty after acknowledgement loss. */
    writeCommitted?: false;
  })>;
  /** Host-private output diagnostics; never an Action/RPC field. */
  recordActionOutputDiagnostic?: (diagnostic: import('./resultProjection.js').ActionOutputDiagnostic) => void;
  /** Code-only host diagnostic for best-effort retirement after an already-confirmed effect. */
  recordApprovalRetirementWarning?: (warning: Readonly<{ artifactId?: string; code: string }>) => void | Promise<void>;
  /** Host-owned Home and resolved Session placement, demanded only when constructing an approval origin. Never serialized. */
  prepareApprovalExecutionOriginContext?: (args: Readonly<{
    targetSessionId: string | null; signal?: AbortSignal;
    /** Profile subject already decided for this exact Session at admission. Null means it has no readable profile. */
    admittedSessionProfileId?: string | null;
  }>) => Promise<Readonly<Pick<ActionExecutorContext, 'serverIdentityId' | 'defaultSessionMachineId'> & {
    /** Context from the exact admitted Session, never a caller default or inferred path. */
    automationSubjects?: readonly import('../../automations/automationSubjectV1.js').AutomationSubjectContextV1[];
  }>>;
  /** Revalidates the origin against current credential/runtime/target owners before effects. */
  isApprovalExecutionOriginCurrent?: (args: Readonly<{
    origin: ApprovalExecutionOriginV1;
    replayArtifactId?: string;
    request: ApprovalRequest;
    signal?: AbortSignal;
    reportStale?: ReportApprovalOriginStale;
    /** The daemon reports this only when a portable Home passed its own currentness check. */
    onVerifiedDaemonReplayHome?: (homeId: string) => void;
    onVerifiedPreparedBrowserReplay?: (rules: BrowserRequestRulesV1) => void;
    onVerifiedWorkflowTaskStart?: (start: NonNullable<ActionExecutorContext['admittedTaskStart']>) => void;
    onVerifiedWorkflowDeploymentOwners?: (owners: Pick<ActionExecutorContext, 'automaticDeploymentOwner' | 'automaticDeploymentSourceOwner'>) => void;
    /** Verified native Discussion replay retains the same admitted result in host-private context. */
    onVerifiedCanvasDiscussionReplay?: (bind: <T extends ActionExecutorContext>(context: T) => T) => void;
  }>) => Promise<boolean>;
  /** Reacquires host-private requester ports for a verified exact-daemon replay. Never persisted. */
  prepareApprovalExecutionAuthorization?: (args: Readonly<{
    authorization: ExternalActionExecutionAuthorizationV1;
    /** Verified approval operands for Plain roots whose ingress did not retain an envelope. */
    approvedAction?: Readonly<Pick<ApprovalRequest, 'actionId' | 'actionArgs'>>;
    /** Existing signed-bound private ciphertext, reopened by the original receiver. */
    originalActionEnvelope?: ActionExecutorContext['originalActionEnvelope'];
    /** A still-running exact Workflow operation retains its already opened environment. */
    workflowSessionStartRuntime?: ActionExecutorContext['workflowSessionStartRuntime'];
    /** Account proof of the root invocation. Reviewed operands still come from the Ask. */
    proposalKeyEvidence?: import('../externalActionApi.js').ExternalActionRequestEnvelopeV2;
    signal?: AbortSignal;
  }>) => Promise<Readonly<{
    authorization: ExternalActionExecutionAuthorizationV1;
    /** Current Settings from this same reacquired requester holder, never the decider's Account. */
    actionsSettings?: ActionsSettingsV1;
    prepareNestedApprovalKeyEvidence?: ActionExecutorContext['prepareNestedApprovalKeyEvidence'];
    /** Private launch values reopened from the same signed Workflow invocation. */
    workflowSessionStartRuntime?: ActionExecutorContext['workflowSessionStartRuntime'];
    /** Original receiver's signer, rebound to the unchanged verified requester root. */
    signExternalActionApprovalInput?: ActionExecutorContext['signExternalActionApprovalInput'];
    dispose?: () => Promise<void>;
  }> | null>;
  /** Admitted deciding-human custody for a live, exact token approval; never serialized. */
  prepareApprovedApiTokenExecution?: (args: Readonly<{
    artifactId: string;
    request: ApprovalRequest;
  }>) => Promise<import('../blockingApprovalCoordinator.js').BlockingApprovalTokenExecution | null>;
  approvalsResolveBlockingDecision?: (args: Readonly<{
    artifactId: string;
    decision: 'approve' | 'reject';
    /** Host-stamped live ingress authority; never persisted with the request. */
    decisionAuthority: ActionRequiredAuthority;
    requesterApprovalDecision?: ActionExecutorContext['requesterApprovalDecision'];
    tokenExecution?: import('../blockingApprovalCoordinator.js').BlockingApprovalTokenExecution;
    request: ApprovalRequest;
    serverId?: string | null;
  }>) => Promise<{ resolved: boolean }>;
  /**
   * Private host factory port for one actual containing operation or exact
   * CLI/UI invocation holding prompted material in memory, or an exact live
   * plugin report with its source owner's currentness check. It changes
   * approval custody, never policy or consent, and is not an Action input.
   */
  hostActionApprovalLifetime?: Readonly<{ operationId: string; signal: AbortSignal }>
    | Readonly<{ actionId: ActionId; signal: AbortSignal; surface?: 'cli' | 'ui' | 'voice' }>
    | Readonly<{ actionId: ActionId; signal: AbortSignal; surface: 'plugin'; isCurrent(): boolean | Promise<boolean>;
        /** Internal occurrence retirement, distinct from the invoking caller's withdrawal. */
        isRetired?(): boolean;
        /** This exact invocation keeps its signed requester and one-use input reader live through approval. */
        signedInvocation?: true }>;
  /** Notify the mounted observer when an existing waiter now needs a human decision. */
  approvalsNotifyBlockingPending?: (args: Parameters<NonNullable<ActionExecutorDeps['approvalsWaitForDecision']>>[0]) => void;
  approvalsWaitForDecision?: (args: Readonly<{
    artifactId: string;
    request: ApprovalRequest;
    serverId?: string | null;
    signal?: AbortSignal;
  }>) => Promise<
    | { decision: 'approve'; request: ApprovalRequest; decisionAuthority?: ActionRequiredAuthority;
        requesterApprovalDecision?: ActionExecutorContext['requesterApprovalDecision'];
        tokenExecution?: import('../blockingApprovalCoordinator.js').BlockingApprovalTokenExecution }
    | { decision: 'reject'; request: ApprovalRequest; reason?: string }
    | { decision: 'canceled'; request: ApprovalRequest; reason?: string }
  >;

  /** Join the existing durable approval's recorded result for an admitted child. */
  observeDeferredActionResult?: (args: Readonly<{
    result: ActionExecuteResult;
    actionId: ActionId;
    requestId: string;
    signal?: AbortSignal;
  }>) => Promise<ActionExecuteResult>;

  /** Render the canonical admitted UI default confirmation; explicit Ask-first retains Artifact custody. */
  presentUserActionConfirmation?: (args: Readonly<{
    actionId: ActionId;
    input: unknown;
    context: ActionExecutorContext;
    preview?: unknown;
    nativeConfirmationSubject?: HostReviewedChildrenPreparationV1['nativeConfirmationSubject'];
    /** A failed required read can be retried inside the same confirmation. */
    reviewRecovery?: Readonly<{
      failure: ActionExecuteFailure;
      retry: () => Promise<Readonly<{ preview: unknown }> | ActionExecuteFailure>;
    }>;
  }>) => Promise<boolean>;

  /**
   * Host Session permission transport for an exact Session-local Agent operation.
   * Null retains Account-private Artifact custody. The decision resumes the same
   * admitted invocation; it is never an Artifact or an independent execution owner.
   */
  sessionActionConfirmation?: (args: Readonly<{
    actionId: ActionId;
    input: unknown;
    /** Only the Action domain's explicit Session-disclosure projection may be published. */
    preview: unknown;
    context: ActionExecutorContext;
    sessionId: string;
  }>) => Promise<Readonly<{
    decision: 'approve' | 'reject' | 'canceled';
    memberStartResult?: import('../../sessions/permissions/respondRpcParamsV1.js').SessionMemberStartResultV1;
    /** Revalidate the captured runtime/operation binding immediately before effects. */
    isCurrent: () => boolean | Promise<boolean>;
  }> | null>;

  planActions?: Partial<PlanClientActionDeps>;
  sessionExport?: (args: Readonly<{ input: SessionExportInput; context: ActionExecutorContext }>) => Promise<unknown>;

  /**
   * Narrow client-side transcript implementation hook. It runs only after
   * canonical Action parsing, caller policy, interception, and approval
   * routing; `null` leaves the established Protocol dispatch in control.
   */
  sessionTranscriptAction?: (args: Readonly<{
    actionId: ActionId;
    input: unknown;
    context: ActionExecutorContext;
  }>) => Promise<ActionExecuteResult | null>;

  subagentsList?: (args: Readonly<{ parentSessionId: string; beforeSeq?: number }>, context: ActionExecutorContext) => Promise<unknown>;
  subagentsGet?: (operand: SubagentReadOperand, context: ActionExecutorContext) => Promise<unknown>;
  subagentsControl?: (input: SubagentControlInput, context: ActionExecutorContext) => Promise<unknown>;
  subagentsWatch?: (args: Readonly<{ parentSessionId?: string; id?: string }>) => Promise<unknown>; // Returns the initial snapshot from the bounded host watcher path.
  subagentsUpsert?: (args: Readonly<{
    input: SubagentRefInputV1;
    caller: ActionCaller;
  }>) => Promise<unknown>;
  subagentsUpdateStatus?: (args: Readonly<{
    input: Readonly<{
      id: string;
      parentSessionId?: string;
      status: SubagentStatusV1;
      lifecycleDetail?: SubagentLifecycleDetailV1;
      completedAt?: number;
    }>;
    caller: ActionCaller;
  }>) => Promise<unknown>;
  subagentsComplete?: (args: Readonly<{
    input: Readonly<{
      id: string;
      parentSessionId?: string;
      status?: Extract<SubagentStatusV1, 'completed' | 'failed' | 'aborted'>;
      lifecycleDetail?: SubagentLifecycleDetailV1;
      completedAt?: number;
    }>;
    caller: ActionCaller;
  }>) => Promise<unknown>;

  /**
   * Read the captured Account's ACP row snapshot without activating or mutating it.
   */
  readAccountAcpCatalog?: (args: Readonly<{ signal?: AbortSignal }>) => Promise<AcpCatalogSnapshotV1>;
  /**
   * Compare-and-set the Account's ACP row through its canonical host owner. `mutate` receives
   * an ephemeral v2 authoring projection; the host owns encryption and row revisions.
   */
  updateAccountAcpCatalogSettings?: (args: Readonly<{
    mutate: (current: unknown) => unknown;
    signal?: AbortSignal;
    expectedRevision?: AcpCatalogRowMutationV1['expectedRevision'];
    sourceSettingsVersion?: AcpCatalogRowMutationV1['sourceSettingsVersion'];
  }>) => Promise<Readonly<{ ok: true; revision: number; cleanup?: AcpCatalogCleanupV1 }> | Readonly<{ ok: false; errorCode: string; error: string; details?: ActionExecuteFailure['details'] }>>;
  workBoardArtifacts?: Pick<WorkBoardArtifactPortV1, 'read' | 'apply' | 'readBoardAccess'> & Partial<Pick<WorkBoardArtifactPortV1, 'readBoard'>>;
  promptDocGet?: (args: Readonly<{ artifactId: string; signal?: AbortSignal }>, context?: ActionExecutorContext) => Promise<unknown>;
  skillsRead?: (args: SkillReadInputV1 & Readonly<{ signal?: AbortSignal }>, context: ActionExecutorContext) => Promise<unknown>;
  promptDocCreate?: (args: PromptDocCreateActionInputV1 & Readonly<{ signal?: AbortSignal }>, context?: ActionExecutorContext) => Promise<unknown>;
  promptDocFavoriteSet?: (args: Readonly<{ artifactId: string; favorite: boolean; signal?: AbortSignal }>, context?: ActionExecutorContext) => Promise<unknown>;
  modelFavoriteSet?: (input: import('../../providers/modelFavoritesV1.js').ModelFavoriteMutationV1, context: ActionExecutorContext) => Promise<Pick<import('../../account/settings/accountSettingMutationV1.js').AccountSettingsMutationResult, 'status'>>;
  sessionModelUnarm?: (args: Readonly<{ sessionId: string; serverId?: string | null; context: ActionExecutorContext }>) => Promise<unknown>;
  promptsLibraryList?: (args: Readonly<{ query?: string; signal?: AbortSignal }>, context?: ActionExecutorContext) => Promise<unknown>;
  promptDocUpdate?: (args: Readonly<{
    artifactId: string;
    title: string;
    markdown: string;
    expectedRevision?: Readonly<{ headerVersion: number; bodyVersion: number }>;
    folderId?: string | null;
    tags?: readonly string[];
    signal?: AbortSignal;
  }>, context?: ActionExecutorContext) => Promise<unknown>;
  promptBundleUpdate?: (args: PromptBundleUpdateActionInputV1 & Readonly<{ signal?: AbortSignal }>, context?: ActionExecutorContext) => Promise<unknown>;
  promptRegistryInstall?: (args: Readonly<{
    machineId: string;
    sourceId: string;
    itemId: string;
    serverId?: string | null;
    signal?: AbortSignal;
  }>, context: ActionExecutorContext) => Promise<unknown>;
  pluginsDevLoopAction?: (args: Readonly<{
    actionId: PluginDevLoopActionIdV1;
    input: unknown;
    context: ActionExecutorContext;
  }>) => Promise<unknown>;

  npmRegistryProfileAction?: (args: Readonly<{
    actionId: NpmRegistryProfileActionIdV1;
    input: unknown;
    context: ActionExecutorContext;
  }>) => Promise<unknown>;

  pluginAccountAdministrationAction?: (args: Readonly<{
    actionId: PluginAccountAdministrationActionId;
    input: unknown;
    context: ActionExecutorContext;
  }>) => Promise<unknown>;

  /** One host-owned Settings administration dispatch into existing Settings/Secrets owners. */
  pluginExecutionOriginAction?: (args: Readonly<{
    actionId: PluginExecutionOriginActionId;
    input: unknown;
    context: ActionExecutorContext;
  }>) => Promise<unknown>;

  /** One host-owned Settings administration dispatch into existing Settings/Secrets owners. */
  pluginSettingsAdministrationAction?: ((args: PluginSettingsAdministrationActionRequest) => Promise<unknown>) & Readonly<{
    /** Declaration-only admission before Set operands can reach interception or approval custody. */
    admitInput?: (args: PluginSettingsAdministrationActionRequest) => Promise<ActionExecuteFailure | null>;
  }>;

  /**
   * The UI-present host path for erasing only the current Account’s data for
   * one plugin. Account authority is host-stamped by the transport beneath
   * this owner; callers may select only the canonical plugin id.
   */
  accountPluginDataEraseAction?: (args: Readonly<{
    input: PluginAccountDataEraseActionInputV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<PluginAccountDataEraseActionOutputV1>;

  /**
   * The UI-present host path for invalidating the current Account's signed
   * sessions. The transport owns Account derivation and token-epoch mutation.
   */
  accountSessionsSignOutEverywhereAction?: (args: Readonly<{
    input: AccountSessionsSignOutEverywhereActionInputV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<AccountSessionsSignOutEverywhereActionOutputV1>;

  accountSignInsListAction?: (args: Readonly<{
    input: z.infer<typeof AccountSignInsListInputSchema>;
    context: ActionExecutorContext;
    signal?: AbortSignal;
    includeCurrentSignInMachineAccess?: true;
  }>) => Promise<z.infer<typeof AccountSignInsListOutputSchema> | ActionExecuteFailure>;

  accountSignInsRevokeAction?: (args: Readonly<{
    input: z.infer<typeof AccountSignInsRevokeInputSchema>;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<z.infer<typeof AccountSignInsRevokeOutputSchema> | ActionExecuteFailure>;

  accountSignInsRevokeLegacyAction?: (args: Readonly<{
    input: z.infer<typeof RevokeLegacyAccountSignInsInputSchema>;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<z.infer<typeof AccountSignInsRevokeOutputSchema> | ActionExecuteFailure>;

  /** Local effect captured by the device approval screen after the person's press. */
  accountDevicesApproveAction?: () => Promise<boolean>;

  /** Local effect captured by the terminal confirmation after the person's press. */
  accountTerminalsApproveAction?: (signal?: AbortSignal) => Promise<'approved' | 'already_authorized' | 'not_found'>;

  /**
   * Current-Account API-token lifecycle owners. Transport derives the Account
   * from verified provenance; callers can select only token-local input.
   */
  accountApiTokensCreateAction?: (args: Readonly<{
    input: AccountApiTokensCreateActionInputV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<AccountApiTokensCreateActionOutputV1 | ActionExecuteFailure>;
  accountApiTokenApprovalProfileAction?: (args: Readonly<{
    kind: 'bind' | 'retry';
    input: AccountApiTokenApprovalProfileActionInputV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<AccountApiTokensUpdateActionOutputV1 | ActionExecuteFailure>;
  accountApiTokensUpdateAction?: (args: Readonly<{
    input: AccountApiTokensUpdateActionInputV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<AccountApiTokensUpdateActionOutputV1 | ActionExecuteFailure>;
  accountApiTokensListAction?: (args: Readonly<{
    input: AccountApiTokensListActionInputV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<AccountApiTokensListActionOutputV1 | ActionExecuteFailure>;
  accountApiTokensRevokeAction?: (args: Readonly<{
    input: AccountApiTokensRevokeActionInputV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<AccountApiTokensRevokeActionOutputV1 | ActionExecuteFailure>;
  accountApiTokensRevokeAllAction?: (args: Readonly<{
    input: AccountApiTokensRevokeAllActionInputV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<AccountApiTokensRevokeAllActionOutputV1 | ActionExecuteFailure>;

  /**
   * Current-Account security owners. Transport derives the Account from verified
   * provenance and reaches the explicit Lane 02 domain routes; callers select
   * only credential-local input. Human-secret operations stay off agent/MCP/
   * generic API/public plugin surfaces via the registry `surfaces` fact.
   */
  /** Invoking client's scoped credential custodian; headless hosts leave this absent. */
  accountHistoricalEncryptionKeyForgetAction?: (args: Readonly<{
    input: Record<string, never>;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<AccountHistoricalEncryptionKeyForgetResultV1 | ActionExecuteFailure>;
  /** The app's own Account sign-in; the Home refuses any other. */
  accountHostedWorkflowsSetAction?: (args: Readonly<{
    input: AutomationV3HostedEscrowSetting;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<AutomationV3HostedEscrowSetting | ActionExecuteFailure>;
  accountEncryptionAutomationTemplatesRecoverAction?: (args: Readonly<{
    input: Record<string, never>;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<AccountEncryptionAutomationTemplatesRecoverResultV1 | ActionExecuteFailure>;
  /** Local certificate custody and confirmed preview stay with the invoking host. */
  accountIdentityConnectAction?: (args: Readonly<{
    input: AdmittedActionInputById['account.identity.connect'];
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<Readonly<{ connected: true }> | ActionExecuteFailure>;
  accountSecurityGetAction?: (args: Readonly<{
    input: Record<string, never>;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<AccountSecurityGetResponseV1 | ActionExecuteFailure>;
  accountPasswordRequestAction?: (args: Readonly<{
    input: AdmittedActionInputById['account.password.request'];
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<Readonly<{ status: 'updated' | 'removed' | 'enrolled' | 'verification_sent' }> | ActionExecuteFailure>;
  accountPasswordEnrollAction?: (args: Readonly<{
    input: AccountPasswordEnrollRequestV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<AccountPasswordMutationResponseV1 | ActionExecuteFailure>;
  accountPasswordChangeAction?: (args: Readonly<{
    input: AccountPasswordChangeRequestV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<AccountPasswordMutationResponseV1 | ActionExecuteFailure>;
  accountPasswordRemoveAction?: (args: Readonly<{
    input: AccountPasswordRemoveRequestV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<AccountPasswordMutationResponseV1 | ActionExecuteFailure>;
  accountEmailChangeRequestAction?: (args: Readonly<{
    input: AccountEmailChangeRequestV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<AccountEmailChangeRequestResponseV1 | ActionExecuteFailure>;

  pluginPermissionGrantAction?: (args: Readonly<
    & {
      caller: NonNullable<ActionExecutorContext['actionCaller']>;
      signal?: AbortSignal;
    }
    & (
      | { actionId: 'plugins.permissions.grants.list'; input: PluginPermissionGrantListActionInputV1 }
      | { actionId: 'plugins.permissions.grants.request'; input: PluginPermissionGrantRequestActionInputV1;
          approvedCallerMaterialization?: PluginMachineMaterializationRefV1 }
      | { actionId: 'plugins.permissions.grants.grant'; input: PluginPermissionGrantGrantActionInputV1 }
      | { actionId: 'plugins.permissions.grants.revoke'; input: PluginPermissionGrantRevokeActionInputV1 }
      | { actionId: 'plugins.permissions.grants.dismissRequest'; input: PluginPermissionGrantDismissRequestActionInputV1 }
    )
  >) => Promise<unknown>;

  /**
   * Canonical endpoint owner for the closed webhook Action family. HTTP and
   * Account authentication stay below this Action boundary; callers arrive
   * here with host-stamped provenance only.
   */
  pluginWebhookAction?: (args: PluginWebhookActionArgs) => Promise<unknown>;

  /** Exact connected-Machine capability transport; the shared restart owner controls task lifecycle. */
  homeRuntimeTaskRpc?: (args: Readonly<{
    machineId: string;
    context: ActionExecutorContext;
  }> & (
    | Readonly<{ method: 'detect'; request: CapabilitiesDetectRequest }>
    | Readonly<{ method: 'invoke'; request: CapabilitiesInvokeRequest }>
  )) => Promise<unknown>;

  /**
   * The one Home family port: Home governance and Team intents both travel to
   * one exact Home over the host's existing server-Account request authority.
   * The Home's transaction — never this port — decides authority, feature
   * availability and conflict, so a host implements reachability only.
   */
  readAccountErasureReview?: (args: Readonly<{ accountId: string; context: ActionExecutorContext }>) =>
    Promise<OpenedAccountErasureReviewV1 | ActionExecuteFailure | null>;
  homeDomainAction?: (args: Readonly<{
    actionId: HomeDomainActionIdV1;
    input: unknown;
    preparedRequest?: import('../../account/publicProfilePublication.js').PublicProfilePreparedRequestV1;
    /** Internal Review metadata lookup for the comment executor’s turn-scope check. */
    reviewCommentScope?: true;
    /** Section aggregate members re-enter ordinary archive admission. */
    archiveSession?: (sessionId: string) => Promise<ActionExecuteResult>;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;
  /** Logical Collection operations use the realm's existing Account-bound client. */
  pluginCollectionSharingAction?: (args: import('../../plugins/data/collectionSharingActionsV1.js').PluginCollectionSharingActionRequestV1
    & Readonly<{ context: ActionExecutorContext }>) => Promise<unknown>;
  /**
   * The keyholding client builds a credential-usage file from the Home's
   * recipient-only projection. Plain labels never enter the Action input.
   */
  teamCredentialUsageExport?: (args: Readonly<{
    input: import('../../teams/credentials/usageExportV1.js').TeamCredentialUsageExportInputV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;
  /** Exact Machine transport; the retained Run owner authorizes and deletes detached history. */
  detachedSessionDelete?: (args: Readonly<{
    input: Extract<AdmittedActionInputById['session.delete'], { runId: string }>;
    context: ActionExecutorContext;
  }>) => Promise<unknown>;
  /** The original Session delete reaches its native custodian before Home removes the Session.
   * The receiving host calls deleteFromHome under that same operation after its
   * beforeDelete effect. Its admitted metadata selects the reviewed Stop intent. */
  sessionDelete?: (args: Readonly<{
    input: Extract<AdmittedActionInputById['session.delete'], { sessionId: string }>;
    context: ActionExecutorContext;
    deleteFromHome: (beforeDelete?: () => Promise<ActionExecuteResult | void>, sessionMetadata?: Readonly<Record<string, unknown>> | null) => Promise<ActionExecuteResult>;
  }>) => Promise<unknown>;
  /** Mounted person leaf; secret material never crosses the Action result boundary. */
  savedSecretRevealAction?: (args: Readonly<{
    input: import('../../account/settings/savedSecretResourceActionsV1.js').SharedSavedSecretRevealInputV1;
    context: ActionExecutorContext;
  }>) => Promise<unknown>;
  /** The answering app's own value-free Saved Secret reads; the screen consumes the same readers. */
  savedSecretReadAction?: (args: Readonly<{
    actionId: import('../../account/settings/savedSecretResourceActionIdsV1.js').SharedSavedSecretClientReadActionIdV1;
    input: unknown;
    context: ActionExecutorContext;
  }>) => Promise<unknown>;
  /** Client Account encryption custody; public results contain no envelopes or values. */
  savedSecretRepairAction?: (args: Readonly<{
    input: import('../../account/settings/savedSecretResourceActionsV1.js').SharedSavedSecretRepairInputV1;
    context: ActionExecutorContext;
  }>) => Promise<unknown>;
  /** Client encryption custody; no envelope material crosses this public Action boundary. */
  teamMembershipHistoryAction?: (args: Readonly<{
    actionId: TeamMembershipHistoryActionIdV1;
    input: TeamMembershipHistoryInputV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  /** Mounted client view owner. Headless hosts leave this port absent. */
  scopeAction?: (args: Readonly<{
    actionId: ScopeActionId;
    input: unknown;
    context: ActionExecutorContext;
  }>) => Promise<unknown>;

  /** Mounted diagnostic page owner; reads retain their captured Home and Account. */
  diagnosticsAction?: (args: Readonly<{
    actionId: DiagnosticsActionId;
    input: unknown;
    context: ActionExecutorContext;
  }>) => Promise<unknown>;

  connectedServiceAction?: ((args: Readonly<{
    actionId: ConnectedServiceConfigurationActionIdV1;
    input: unknown;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>) & Readonly<{
    /** Current qualified inventory only. Missing or unknown inventory leaves ordinary consent in place. */
    readUnavailableQuotaResetObservation?: (
      input: ReturnType<typeof CONNECTED_SERVICE_CONFIGURATION_ACTION_INPUT_SCHEMAS_V1['connectedServices.quota.reset']['parse']>,
    ) => Promise<number | null>;
    /** Read-only presented-revision binding before the canonical approval owner. */
    prepareInput?: (args: Readonly<{
      actionId: 'connectedServices.accounts.revoke';
      input: unknown;
      context: ActionExecutorContext;
      signal?: AbortSignal;
    }>) => Promise<unknown>;
  }>;

  /** Exact Home/Machine transport; client-local dismissal requires the mounted client owner. */
  usageSourceAction?: UsageSourceActionPort;

  /** Declared preferences through the captured Account owner or the answering device's local owner. */
  settingsDeclarationAction?: (args: Readonly<{
    actionId: SettingsDeclarationActionIdV1 | ActionPolicyActionId;
    input: unknown;
    context: ActionExecutorContext;
    /** Nested domain Actions re-enter this executor's ordinary grant and consent admission. */
    executeOwnerAction: SettingsOwnerActionExecuteV1;
  }>) => Promise<unknown>;

  /** What that owner would refuse this caller's write, without writing. */
  settingsDeclarationWriteRefusal?: (args: Readonly<{
    actionId: 'settings.set' | 'settings.reset';
    input: unknown;
    context: ActionExecutorContext;
  }>) => Promise<ActionExecuteFailure | null>;

  /** The answering client's canonical Voice owner; daemon and headless hosts have no microphone. */
  voiceConversationAction?: (args: Readonly<{
    actionId: VoiceConversationActionId;
    input: unknown;
    context: ActionExecutorContext;
  }>) => Promise<unknown>;

  /** The answering client's existing report validation, diagnostics and submission owner. */
  bugReportSubmit?: (input: BugReportSubmitInput, context: ActionExecutorContext) => Promise<BugReportSubmitOutput | ActionExecuteFailure>;

  /** Compound webhook edits through the captured Account's canonical settings writer. */
  notificationConfigurationAction?: (args: Readonly<{
    actionId: NotificationConfigurationActionId; input: unknown; context: ActionExecutorContext;
  }>) => Promise<unknown>;
  /** The answering app's mounted update owner; no separate installation engine. */
  appUpdateAction?: (args: Readonly<{
    actionId: AppUpdateActionId; input: unknown; context: ActionExecutorContext;
  }>) => Promise<unknown>;
  /** Admitted client operation; persistence, preview and opaque Undo stay with the existing theme owners. */
  themeAction?: (args: ThemeActionRequest) => Promise<ThemeActionOutput | ActionExecuteFailure>;
  /** Current Updates selection; all effects remain with the existing update and batch owners. */
  updatesAction?: (args: Readonly<{
    actionId: UpdatesActionId; input: unknown; context: ActionExecutorContext;
  }>) => Promise<unknown>;
  /** The answering client's platform URL effect; transient URL values never enter observation records. */
  externalUrlOpen?: (args: Readonly<{ url: string; signal?: AbortSignal }>) => Promise<
    Readonly<{ status: 'opened' }> | ActionExecuteFailure
  >;

  /** The answering client's existing file chooser/download boundary; bytes stay invocation-local. */
  saveClientFile?: (args: Readonly<{ bytes: Uint8Array; fileName: string; signal?: AbortSignal }>) => Promise<
    Readonly<{ status: 'saved' | 'canceled' }> | ActionExecuteFailure
  >;

  /** Completed Browser bytes stream through the answering client's existing platform sink. */
  saveClientBrowserDownload?: (args: Readonly<{
    reference: Extract<import('../fileSaveActionFamily.js').FileSaveInput['source'], { kind: 'browserDownload' }>['reference'];
    fileName: string;
    signal?: AbortSignal;
  }>) => Promise<Readonly<{ status: 'saved' | 'canceled' }> | ActionExecuteFailure>;

  /** The answering client's platform clipboard boundary; copied text never enters observation records. */
  clipboardWrite?: (args: Readonly<ClipboardWriteInput & { signal?: AbortSignal }>) => Promise<
    z.infer<typeof ClipboardWriteResultSchema> | ActionExecuteFailure
  >;

  /** The desktop app-window lifecycle owns qualified destination presentation. */
  desktopWindowsOpen?: (args: Readonly<{
    input: import('../desktopWindowsAction.js').DesktopWindowsOpenInput;
    context: ActionExecutorContext;
  }>) => Promise<unknown>;

  /** The native desktop display-choice owner supplies inventory and Automatic resolution. */
  desktopDisplaysList?: (args: Readonly<{ context: ActionExecutorContext }>) => Promise<unknown>;

  /** The route owns presentation; the native position owner owns movement. */
  desktopNotchSet?: (args: Readonly<{
    input: import('../specs/desktopShell.js').DesktopNotchSetInput;
    context: ActionExecutorContext;
  }>) => Promise<unknown>;

  /** The desktop main renderer owns capture-file disclosure and Session draft delivery. */
  screenCaptureAction?: (args: Readonly<{
    actionId: ScreenCaptureActionId;
    input: unknown;
    context: ActionExecutorContext;
  }>) => Promise<unknown>;

  /** App-shell owners, including the CLI's notice-backed partial Inbox source when no app can answer. */
  appShellAction?: (args: Readonly<{
    actionId: AppShellActionId;
    input: unknown;
    context: ActionExecutorContext;
  }>) => Promise<unknown>;

  /**
   * The one Session-access family port.
   *
   * Grants, Team context, responsibility and public links are all decided by the
   * Home that owns the Session, so a host implements reachability to one exact
   * Account scope and nothing else. Authority, availability and staleness stay
   * below this port with the host's transport, and the canonical result schema
   * is validated once at the executor's terminal output boundary.
   */
  sessionAccessAction?: (args: Readonly<{
    actionId: SessionAccessActionId;
    input: unknown;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  /** Canonical owner for caller-scoped Event definition, admission, and source-status Actions. */
  automationEventAction?: (args: AutomationEventActionArgs) => Promise<unknown>;

  /** Exact captured Home transport for ordinary occurrence mutations. */
  automationOccurrenceAction?: (args: Readonly<{
    actionId: import('../../automations/occurrenceActions.js').AutomationOccurrenceActionId;
    input: import('../../automations/occurrenceActions.js').AutomationOccurrenceInput;
    context: ActionExecutorContext;
  }>) => Promise<unknown>;

  /** Canonical owner for plugin-originated Automation conversation admission. */
  automationConversationAction?: (args: AutomationConversationActionArgs) => Promise<unknown>;

  /**
   * The one Session Board family port. Each executor host implements it once
   * over the shared pure Board semantics with its own incumbent record
   * transport and Session encryption context: the UI over its exact-Home
   * repository, the CLI/daemon over the System Records host-V1 routes. It is
   * absent until that host's Board producer exists, and the executor then
   * returns the canonical unsupported result rather than running without a
   * proven authority and policy path.
   */
  sessionBoardAction?: (args: Readonly<{
    actionId: SessionBoardActionIdV1;
    includeWidgetItems?: true;
    input: unknown;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<SessionBoardActionPortResultV1>;

  /** Exact Account owner read; missing wiring cannot pre-approve guest egress. */
  readAgentHtmlNetworkPolicy?: (args: Readonly<{ context: ActionExecutorContext }>) => Promise<unknown>;
  /** Acquire a workspace publication through the same Session adapter before approval custody. */
  sessionBoardPrepareItem?: (args: Readonly<{
    input: unknown;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<import('../../sessions/board/actions.js').SessionBoardItemUpsertInputV1 | ActionExecuteFailure>;

  /**
   * One host-stamped current-Session presentation seam. The host resolves the
   * exact live Session from context and delegates to the incumbent presentation
   * service, which remains the sole binding/currentness/dedupe/ack owner.
   */
  currentSessionPresentationApply?: (args: Readonly<{
    input: CurrentSessionPresentationActionInputV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  /**
   * The one Home Discussion family port. Each executor host implements
   * it once over its own incumbent authenticated transport and resource
   * encryption context: the UI over its exact-Home repository, the CLI/daemon
   * over its authenticated Account HTTP adapter. The host seals and opens
   * discussion content through the Discussion's own key, so the Action layer
   * carries only strict semantic plaintext.
   *
   * It is absent until that host's discussion producer exists, and the executor
   * then returns the canonical unsupported result rather than running without a
   * proven authority and policy path.
   */
  discussionAction?: ((args: Readonly<{
    actionId: DiscussionActionIdV1;
    input: unknown;
    context: ActionExecutorContext;
    signal?: AbortSignal;
    /** Whom this person chose for their Discussions, as the press step hands it over. Without it an invitation delivers no key. */
    shares?: import('../../teams/itemShareRecordV1.js').ItemSharesV1;
  }>) => Promise<unknown>) & Readonly<{
    /** Host-local operand binding; the executor alone reads and retains publication policy. */
    prepareInput?: (args: Readonly<{
      actionId: 'discussion.post' | 'discussion.reply';
      input: unknown;
      context: ActionExecutorContext;
      readAnswerPolicy: () => Promise<import('./coreInvocation.js').DiscussionPublicationPolicy>;
    }>) => Promise<ActionExecuteFailure | Readonly<{
      actionId: 'discussion.post' | 'discussion.reply';
      input: unknown;
      actionRequestId?: string;
      discussionReplyReturn?: ActionExecutorContext['discussionReplyReturn'];
    }>>;
  }>;

  actionOperationAction?: (args: Readonly<{
    actionId: ActionOperationActionIdV1;
    input: ActionOperationActionInputV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  /**
   * One Account-server-owned transport for all personal Machine Pool intents.
   * The executor parses the caller input through `MachinePoolActionInputSchemasV1`
   * and seals authored labels before dispatching, so the port receives a strict
   * wire input and never plaintext or an `unknown` its host has to re-narrow.
   */
  machinePoolAction?: (args: Readonly<{
    actionId: MachinePoolActionIdV1;
    input: MachinePoolWireInputV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  /** Parsed recipe intents use one captured exact-Home server transport. Saving never acquires. */
  machinePresetAction?: (args: Readonly<{
    actionId: MachinePresetHttpActionIdV1;
    input: MachinePresetActionInputV1<MachinePresetHttpActionIdV1>;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  /**
   * The keyholding host opens Home-admitted E2EE preset reads through the requester's Account custody.
   * Absent on hosts without the requester's Account key; readers then see only the sealed carrier.
   */
  machinePresetOpen?: (args: Readonly<{
    presets: readonly (
      import('../../machines/managed/managedMachinePresetV1.js').ManagedMachinePresetV1
      | import('../../machines/managed/actionsV1.js').ManagedOpaquePresetReadV1
    )[];
    expectedTeamId?: string;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<readonly import('../../machines/managed/managedMachinePresetV1.js').ManagedMachinePresetOpenedContentV1[]>;

  /** The installed Machine owns finite preset preparation and its reviewed provider children. */
  machinePresetPrepare?: (args: Readonly<{
    input: import('../../machines/managed/machinePresetActionsV1.js').ManagedMachinePresetPrepareInputV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  /** The admitted Archive owner removes owned prepared artifacts before the ordinary archive mutation. */
  machinePresetArchive?: (args: Readonly<{
    input: MachinePresetActionInputV1<'machines.presets.archive'>;
    withShareWithdrawal: <Result>(preset: Pick<import('../../machines/managed/managedMachinePresetV1.js').ManagedMachinePresetV1, 'id' | 'owner'>,
      archive: () => Promise<Result>) => Promise<Result | ActionExecuteFailure>;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  /** Exact-Home managed-resource and selected-controller provisioner transport. */
  managedMachineReferences?: (args: Readonly<{
    input: ManagedMachineActionInputV1<'machines.managed.references.get'>;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<MachineReferenceCensusV1>;

  /** Admitted Workflow placement continues through the incumbent enrolled creation owner. */
  acquireWorkflowPlacement?: (request: Readonly<{
    start: import('../../workflows/actionsV1.js').WorkflowRunStartRequestV1;
    project: import('../../workflows/workflowWorkspaceV1.js').WorkflowProjectTargetV1;
    context: ActionExecutorContext;
  }>) => Promise<ActionExecuteResult>;

  managedInventoryDelete?: (args: Readonly<{
    input: import('../../machines/managed/actionsV1.js').ManagedInventoryDeleteRequestV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;
  managedMachineAction?: (args: Readonly<{
    actionId: ManagedMachineActionIdV1;
    input: ManagedMachineActionInputV1<ManagedMachineActionIdV1>;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;
  prepareMachineSetupApply?: (request: Readonly<{
    input: import('../../machines/managed/actionsV1.js').MachineSetupApplyInputV1;
    context: ActionExecutorContext;
  }>) => Promise<Readonly<{
    input: import('../../machines/managed/actionsV1.js').MachineSetupApplyInputV1;
    preview: import('../../json/strictJsonValue.js').JsonValue;
    placement?: MachineSetupApplyPlacement;
  }> | ActionExecuteFailure>;
  /** Scalar target reads and combined exact-target preparation share one Action entry. */
  machineSetupPlan?: (args: Readonly<{
    input: import('../../machines/managed/actionsV1.js').MachineSetupPlanInputV1
      | import('../../machines/managed/actionsV1.js').MachineSetupCombinedPlanInputV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  /** Exact enrolled target executes the admitted preset setup through its finite owner. */
  machineSetupApply?: (args: Readonly<{
    input: import('../../machines/managed/actionsV1.js').MachineSetupApplyInputV1;
    context: ActionExecutorContext;
    /** Placement already prepared in this invocation by the combined Setup owner. */
    placement?: MachineSetupApplyPlacement;
    /** What the Run's own review already said yes to for this step, read when the step was admitted. */
    approvedOperation?: ActionApprovedOperationAdmissionV1;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  /** Exact native target; source copies carry review/CAS context, not setup execution. */
  machineSetupRemove?: (args: Readonly<{
    input: import('../../machines/managed/actionsV1.js').MachineSetupRemoveInputV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  /** One reviewed batch is composed by the incumbent Workflow Run owner. */
  machineSetupUpdatesRollout?: (args: Readonly<{
    input: import('../../machines/managed/actionsV1.js').MachineSetupUpdatesRolloutInputV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  /** On-demand exact native package updates reuse the setup operation owner. */
  machineSetupUpdatesApply?: (args: Readonly<{
    input: import('../../machines/managed/actionsV1.js').MachineSetupUpdatesApplyInputV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  /** Parsed settings intents reach the existing workspace row or Machine-content owner. */
  projectWorkerAction?: (args: Readonly<{
    actionId: ProjectWorkerActionIdV1;
    input: ProjectWorkerActionInputV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<ProjectWorkerActionOutputV1 | ActionExecuteFailure | ActionApprovalRequestCreatedResult
    | ActionOperationAcceptedResult>;

  /** Safe Machine-owned inventory projection; never an Account HTTP access operation. */
  machineWorkSummaryGet?: (args: Readonly<{
    input: import('../../machines/machineWorkSummaryV1.js').MachineWorkSummaryGetInputV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  /** Read Machine samples/history and compose Account summaries through the existing scoped transports. */
  machineVitalsAction?: (args: Readonly<{
    actionId: MachineVitalsActionId;
    input: MachineVitalsActionInput;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  /** The same target-daemon loaders serve finite Actions and demanded Resources. */
  machineServiceAction?: (args: Readonly<{
    actionId: import('../specs/machine/services.js').MachineServiceActionId;
    input: import('../specs/machine/services.js').MachineServiceActionInput;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  /** Receiving daemon proves the service's scope before shared Action approval. */
  machineServiceScope?: (args: Readonly<{
    actionId?: 'machines.services.exec' | 'machines.services.control' | 'machines.services.logs.read';
    input: Readonly<{ serverId: string; machineId: string; serviceId: string; expectedGeneration?: string }>;
    context: ActionExecutorContext;
  }>) => Promise<import('../actionSettings.js').ActionApprovalScopeV1 | Extract<ActionExecuteResult, { ok: false }> | null>;
  machineServiceControl?: (args: Readonly<{
    input: import('../specs/machine/services.js').MachineServiceControlInputV1;
    context: ActionExecutorContext;
    approvalScope?: import('../actionSettings.js').ActionApprovalScopeV1;
    signal?: AbortSignal;
  }>) => Promise<unknown>;
  machineServiceExec?: (args: Readonly<{
    input: import('../specs/machine/services.js').MachineServiceExecInputV1;
    context: ActionExecutorContext;
    approvalScope?: import('../actionSettings.js').ActionApprovalScopeV1;
    signal?: AbortSignal;
  }>) => Promise<unknown>;
  machineReboot?: (args: Readonly<{
    input: import('../specs/machine/reboot.js').MachineRebootInputV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;
  /** Requester-owned role disclosure for the existing reboot approval preview. */
  machineRebootReferences?: (args: Readonly<{
    input: import('../specs/machine/reboot.js').MachineRebootInputV1;
    context: ActionExecutorContext;
    cursor?: string;
    signal?: AbortSignal;
  }>) => Promise<import('../../machines/machineReferenceCensusV1.js').MachineDeploymentReferencesPageV1>;
  machineServiceLogsRead?: (args: Readonly<{
    input: import('../specs/machine/services.js').MachineServiceLogsReadInputV1;
    context: ActionExecutorContext;
    approvalScope?: import('../actionSettings.js').ActionApprovalScopeV1;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  machineResourcesPolicyAction?: (args: {
    [Id in import('../specs/machineResources.js').MachineResourcesActionId]: Readonly<{
      actionId: Id;
      input: z.infer<(typeof import('../specs/machineResources.js').MACHINE_RESOURCES_ACTION_INPUT_SCHEMAS)[Id]>;
      context: ActionExecutorContext;
      signal?: AbortSignal;
    }>;
  }[import('../specs/machineResources.js').MachineResourcesActionId]) => Promise<unknown>;

  machineRolesAction?: (args: Readonly<{
    actionId: import('../specs/machineRoles.js').MachineRolesActionId;
    input: import('../specs/machineRoles.js').MachineRolesActionInput;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  machineIsolationAction?: (args: Readonly<{
    actionId: import('../specs/machineIsolation.js').MachineIsolationActionId;
    input: import('../specs/machineIsolation.js').MachineIsolationActionInput;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  machineAgentIsolationAction?: (args: Readonly<{
    actionId: import('../specs/machine/agentIsolation.js').MachineAgentIsolationActionId;
    input: import('../specs/machine/agentIsolation.js').MachineAgentIsolationActionInput;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  machineReachabilityAction?: (args: Readonly<{
    actionId: import('../../machines/reachability/actionIdsV1.js').MachineReachabilityActionIdV1;
    input: import('../../machines/reachability/actionsV1.js').MachineReachabilityActionInputV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  machineAdminAccessAction?: (args: Readonly<{
    actionId: import('../specs/machine/adminAccess.js').MachineAdminAccessActionId;
    input: import('../specs/machine/adminAccess.js').MachineAdminAccessActionInput;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  /** Scoped Machine process reads/effects; the daemon rechecks identity and ownership. */
  machineScheduledAction?: (args: Readonly<{
    actionId: import('../../machines/scheduled/actionIdsV1.js').MachineScheduledActionId;
    input: import('../../machines/scheduled/scheduledV1.js').MachineScheduledInputV1;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  machineProcessesAction?: (args: Readonly<{
    actionId: import('../specs/machineProcesses.js').MachineProcessesActionId;
    input: import('../specs/machineProcesses.js').MachineProcessesActionInput;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  machineGuardAction?: (args: Readonly<{
    actionId: import('../../machines/guard/actionIdsV1.js').MachineGuardActionId;
    input: import('../specs/machineGuard.js').MachineGuardActionInput;
    context: ActionExecutorContext;
    signal?: AbortSignal;
    /** Host-private original restoration selected by the admitted target-local Activity owner. */
    executeCanonicalAction?: (actionId: ActionId, input: unknown) => Promise<ActionExecuteResult>;
  }>) => Promise<unknown>;

  /** Machine-local storage reads and explicit remeasurement through authenticated RPC. */
  machineStorageAction?: (args: Readonly<{
    actionId: import('../specs/storage.js').MachineStorageActionId;
    input: import('../specs/storage.js').MachineStorageActionInput;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  /** Exact-Home Machine access transport and trusted key continuation; inputs stay key-free. */
  machineAccessAction?: (args: Readonly<{
    actionId: MachineAccessHttpActionId;
    input: unknown;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  /**
   * One exact-Home transport for the three Temporary computer activation
   * intents. The creator surface already owns the captured Home scope and the
   * activation client, so the executor keeps admission, the feature decision,
   * approval and result validation and delegates only the request.
   */
  ephemeralRunnerAction?: (args: Readonly<{
    actionId: EphemeralRunnerActionIdV1;
    input: unknown;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  /** Canonical Workflow service adapter; storage/execution remain host-owned. */
  workflowAction?: WorkflowActionExecute;
  /** Document kind validation and key preparation at the authenticated key-holding host. */
  artifactAccessAction?: (args: Readonly<{
    actionId: ArtifactAccessActionIdV1;
    input: unknown;
    context: ActionExecutorContext;
    signal?: AbortSignal;
    /** Whom this share names, for the keys it delivers. */
    shares?: import('../../teams/itemShareRecordV1.js').ItemSharesV1;
  }>) => Promise<unknown>;

  /** Ordinary Account content; authenticated storage and workspace copying remain host-owned. */
  botTemplateAction?: (args: Readonly<{
    actionId: import('../../bots/templates/botTemplateActionsV1.js').BotTemplateActionIdV1;
    input: unknown;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  /** The addressed runner owns both the Crew write and the Session's edit journal. */
  forwardCrewUpdateToSession?: (
    input: Extract<import('../../sessions/crews/crewActionsV1.js').CrewActionRequestV1, { actionId: typeof import('../../sessions/crews/crewActionIdsV1.js').CREW_UPDATE_ACTION_ID_V1 }>['input'],
    context: ActionExecutorContext,
  ) => Promise<ActionExecuteResult | undefined>;

  prepareCrewUpdateAcknowledgement?: (input: Readonly<{ sessionId: string; crewId: string }>, context: ActionExecutorContext) =>
    Promise<Readonly<{ ok: true; acknowledge: (input: Parameters<typeof import('../../prompts/roles/sessionRolesSnapshot.js').acknowledgeSessionCrewUpdateV1>[1]) => Promise<void> }>
      | ActionExecuteFailure>;

  /** Ordinary Account content; authenticated storage and workspace copying remain host-owned. */
  allocateLibraryArtifactId?: (context: ActionExecutorContext, source?: string) => Promise<string>;
  prepareArtifactWorkspacePublication?: (input: z.infer<typeof import('../../artifacts/artifactActionsV1.js').ArtifactPublishFromFileInputV1Schema>,
    context: ActionExecutorContext) => Promise<ActionExecuteFailure | Readonly<{
      input: z.infer<typeof import('../../artifacts/artifactActionsV1.js').ArtifactPublishFromFileInputV1Schema>;
      context: ActionExecutorContext;
    }> | null>;
  artifactAction?: (args: ArtifactHostActionInvocationV1 & Readonly<{
    context: ActionExecutorContext;
    signal?: AbortSignal;
    /** The executor invokes the retained operation only after admitting the opened Artifact. */
    artifactContinuation?: Readonly<{
      actionId: typeof import('../../artifacts/artifactActionIdsV1.js').ARTIFACT_UPDATE_ACTION_ID_V1
        | typeof import('../../artifacts/artifactActionIdsV1.js').ARTIFACT_EXPORT_ACTION_ID_V1;
      retain: (run: (input: unknown) => Promise<unknown>) => void;
    }>;
    /** Internal get/delete handoff: an item the host may see but can't open, with only the kind its Home stores in the header. */
    retainLockedArtifact?: (artifact: LockedArtifactDocumentV1) => void;
  }>) => Promise<unknown>;
  cloudSocialPostAction?: (args: Readonly<{
    actionId: import('../../growth/socialScheduledPostActionsV1.js').SocialScheduledPostActionIdV1;
    input: unknown;
    context: ActionExecutorContext;
    signal?: AbortSignal;
  }>) => Promise<unknown>;

  buildApprovalPreview?: (args: Readonly<{
    actionId: ActionId;
    input: unknown;
    context: ActionExecutorContext;
    machineReferences?: MachineReferenceCensusV1;
    preparedPluginInstallReview?: import('../actionApprovalPresentation.js').PluginInstallApprovalPendingReview;
    defaultPreview: Readonly<{
      actionId: ActionId;
      actionArgs: unknown;
      summary: string;
    }>;
  }>) => Promise<unknown> | unknown;

  // Optional policy hook for fail-closed action disablement.
  isActionEnabled?: (actionId: ActionId, ctx: ActionExecutorContext) => boolean;
  /** Session Memory policy input from the host's captured working target. */
  readSessionMemoryEnabled?: (ctx: ActionExecutorContext) => boolean | undefined;

  /**
   * Host facts for approval. The shared router (`resolveActionApprovalRouting`) decides; hosts never
   * answer "approval required" themselves.
   * - `readActionsSettings`: the host's current Actions settings for this invocation (falls back to the
   *   invocation's stamped `actionsSettings`).
   * - `readApprovalOwner`: `'receiver'` when a receiving signed root owns this invocation's Ask, so the
   *   local host creates none.
   * - `readSettingsDeclarationOperation`: an installed Settings declaration's operation, resolved like
   *   the built-in declarations.
   */
  readActionsSettings?: (ctx: ActionExecutorContext) => import('../actionSettings.js').ActionsSettingsV1 | undefined;
  readApprovalOwner?: (actionId: ActionId, ctx: ActionExecutorContext, input: unknown) => 'receiver' | 'local';
  readSettingsDeclarationOperation?: (anchor: string) => import('../settings/settingsDeclarations.js').SettingsDeclarationOperationV1 | undefined;

  /** Fresh owner read of exact approved effects; missing evidence never grants consent. */
  readApprovedOperation?: (args: Readonly<{
    runId?: string;
    actionId: ActionId;
    input: unknown;
    /** Exact post-hook intent before domain preparation binds stored content. */
    semanticInput?: unknown;
    context: ActionExecutorContext;
    phase: 'prepare' | 'dispatch';
  }>) => Promise<ActionApprovedOperationAdmissionV1 | null>;

  // Server routing resolver (optional)
  resolveServerIdForSessionId?: (sessionId: string) => string | null;
}>;
