import { BrowserAutomationSecretFillRequestV1Schema, RunBrowserSecretFillRequestV1Schema } from '../browser/automation/v1.js';
import { matchesAdmittedReviewVerificationAction } from '../reviews/reviewRoundBindingV1.js';
import { SessionInputCausalPermissionAuthorityV1Schema } from '../sessions/messages/sessionInputCausalPermissionAuthorityV1.js';
import { resolveWorkspaceWritesV1, type RoleWorkspaceWritesV1 } from '../prompts/roles/roleWorkspaceWritesV1.js';
import { ActionApprovalRequestCreatedResultAnswerSchema } from './actionApprovalRequestCreatedResultV1.js';
import { LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1, LOCAL_SERVICE_RESTART_MANAGED_ACTION_ID_V1, LOCAL_SERVICE_STOP_MANAGED_ACTION_ID_V1, PROJECT_SERVICE_RESTART_START_ROLE } from '../local/services/actionIdsV1.js';
import { readActionWorkflowOriginRunIdV1 } from './actionRequestAttributionV1.js';
import { ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1 } from '../artifacts/artifactActionIdsV1.js';
import { WORKFLOW_RUN_UPDATE_ACTION_ID_V1, WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1, WORKFLOW_RUN_EDIT_ACTION_ID_V1, WORKFLOW_RUN_HANDOVER_ACTION_ID_V1 } from './actionIds.js';
import { ProjectStarterCreateInputV1Schema } from '../projects/starters/createV1.js';
import { SESSION_COMPOSER_OPTIONS_SOURCE_ID_V1, isSessionComposerOptionsRequestV1, projectComposerOptionsInputV1 } from '../embed/embedSessionOptionsV1.js';
import { PROMPT_DOC_ARTIFACT_KIND_V2 } from '../artifacts/artifactKindV1.js';
import { adoptStoreWorkflow, checkStoreCopyUpdate, readStoreCopyWorkflowVersion, applyStoreCopyWorkflowUpdate, type WorkflowStorePorts } from './executor/workflowStoreActions.js';
import { readShownProviderAddressChangeV1 } from '../providers/connections/endpointPolicyReviewV1.js';
import { hashWave2StoreCopyContentV1 } from '../artifacts/artifactSharingV1.js';
import { captureStoreCommunityUseV1, materializeStoreItemCopyV1, replaceStoreItemCopyV1, StoreAdoptInputV1Schema } from '../registries/registryStoreCopyV1.js';
import { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from '../registries/registryActionsV1.js';
import { REGISTRY_ITEMS_READ_ACTION_ID_V1, REGISTRY_UPDATES_CHECK_ACTION_ID_V1 } from '../registries/registryActionIdsV1.js';
import { readStoreArtifactCopyLineageV1 } from '../registries/registryCopyLineageV1.js';
import { isRegistryVersionUpdateV1 } from '../registries/registryUpstreamV1.js';
import { ACTION_ID_FAMILIES_V1, ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, SCM_CHANGE_DISCARD_ACTION_ID_V1, STORE_ADOPT_ACTION_ID_V1, WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1, WORKFLOW_DEFINITION_DELETE_ACTION_ID_V1, WORKFLOW_DEFINITION_GET_ACTION_ID_V1, WORKFLOW_DEFINITION_UPDATE_ACTION_ID_V1, WORKFLOW_STORE_ACTION_IDS_V1 } from './actionIds.js';
import { EXECUTION_RUN_ENSURE_OR_START_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1, MANAGED_SESSION_HOOKS_ACTION_ID_V1, PLUGIN_SESSION_HOOK_INSTALL_ACTION_ID_V1, SERVERS_LIST_ACTION_ID_V1, isCrewRowRunActionV1, isScopedDetachedRunActionIdV1 } from './actionIds.js';
import { ACCOUNT_DELETE_ACTION_ID_V1 } from './accountLifecycleActionIdsV1.js';
import { USAGE_SOURCE_DISMISS_ACTION_ID, USAGE_SOURCE_DISCOVER_ACTION_ID } from '../usage/usageSourcesActionIdsV1.js';
import { isModelRefGrantedByConstraintsV1 } from '../auth/apiTokenGrant.js';
import { readApiTokenGrantDenialMessageV1 } from '../auth/apiTokenGrantDenialReasonV1.js';
import { ACCOUNT_API_TOKENS_CREATE_ACTION_ID_V1, MCP_APP_RESOURCE_READ_ACTION_ID_V1, MCP_APP_TOOL_CALL_ACTION_ID_V1 } from './actionIds.js';
import { MACHINE_DETAIL_ACTION_ID_V1, SESSION_TOOLS_SEARCH_ACTION_ID_V1, SESSION_TOOLS_DESCRIBE_ACTION_ID_V1, SESSION_TOOLS_CALL_ACTION_ID_V1, SESSION_USER_ACTION_ANSWER_ACTION_ID_V1 } from './actionIds.js';
import type { McpAppResourceReadInputV1, McpAppToolCallInputV1 } from '../mcp/apps/mcpAppSessionV1.js';
import { MachineDetailInputSchema } from './specs/machine/discovery.js';
import { isInstalledPluginUpdate } from './specs/pluginDevelopment.js';
import { createAutomaticApprovalContinuation, createApprovalAutomaticChecksV1, answerApprovalAutomaticConsentV1, restoreApprovalAutomaticContextV1, canAuthorApprovalAutomaticConsentV1, hasApprovalAutomaticConsentPersonAuthorityV1, readApprovalAutomaticActionIdV1 } from './executor/automaticApprovalContinuation.js';
import { ApprovalRequestDecideInputSchema } from './specs/approvals.js';
import type { StoredApprovalRequestV2 } from '../approvals/approvalRequestV1.js';
import { isApprovalRequestExecutionApproved } from '../approvals/approvalAutomaticChecks.js';
import { isMachineManagedInstallationActionIdV1, MACHINE_REMOVE_ACTION_ID_V1 } from './specs/machineConnectionActionIdsV1.js';
import { readWorkflowRunRequesterStartV1 } from '../workflows/workflowDefinitionV1.js';
import { readWorkflowOperationProblemCopyV1 } from '../workflows/workflowCopyV1.js';
import { SessionWorkCapacityLimitV1Schema } from '../sessions/work/workCapacityV1.js';
import { deriveActionActorV1, isFromAnotherPersonV1, isUnapprovedWorkForAnotherPersonV1, materializeActionRequestAttributionV1, readAccountChangeRefusalV1, readOwnerAppRefusalV1 } from './actionRequestAttributionV1.js';
import { readExternalActionBindingAuthority, readRestrictedReviewTurnBindingV1 } from './externalActionBindingAuthority.js';
import { readReviewRunRequestV1 } from '../reviews/reviewRoundBindingV1.js';
import { createActionAutomationInvocationV1 } from './executor/actionSettlement.js';
import { readActionOperandExecutionMachineV1 } from './executor/actionOperandExecutionMachine.js';
import { actionAutomationAdmissionUnavailableV1 } from './executor/actionAutomationAdmission.js';
import { isExecutionRunStartActionPurpose } from './executionRunStartRpcPurpose.js';
import { requiresLiveApprovalInput } from './specs/definition.js';
import { isActionEffectHookableV1, isWorkflowStepActionSpecV1 } from './actionSpecs.js';
import { prepareTeamGroupCreateActionInput, prepareTeamGroupUpdateActionInput, type TeamGroupCreateActionInputV1, type TeamGroupUpdateActionInputV1 } from '../teams/group.js';
import { TEAM_GROUP_CREATE_ACTION_ID_V1, TEAM_GROUP_UPDATE_ACTION_ID_V1 } from '../teams/actionIdsV1.js';
import {
  prepareTeamCredentialCreateActionInput, prepareTeamCredentialUpdateActionInput, prepareTeamCredentialExternalKeyCreateActionInput,
  type TeamCredentialCreateActionInputV1, type TeamCredentialExternalKeyCreateActionInputV1,
} from '../teams/credentials/actionsV1.js';
import {
  TeamCredentialResourceSummaryV1Schema, type TeamCredentialResourceAudienceInputV1, type TeamCredentialResourceDeleteInputV1Schema, type TeamCredentialUpdateActionInputV1,
} from '../teams/credentials/resourceV1.js';
import {
  TEAM_CREDENTIAL_CREATE_ACTION_ID_V1, TEAM_CREDENTIAL_DELETE_ACTION_ID_V1, TEAM_CREDENTIAL_GET_ACTION_ID_V1, TEAM_CREDENTIAL_UPDATE_ACTION_ID_V1,
  TEAM_CREDENTIAL_EXTERNAL_KEY_CREATE_ACTION_ID_V1, TEAM_CREDENTIAL_AUDIENCE_SET_ACTION_ID_V1,
} from '../teams/credentials/actionIdsV1.js';
import { carryOwnTeamSharesV1, executeTeamCredentialShareAction } from './executor/teamCredentialShare.js';
import { executeItemShareActionV1, type ItemShareRecordHost } from './executor/itemShares.js';
import type { ItemShareKindV1 } from '../teams/itemShareRecordV1.js';
import { admitDeploymentHomeInputV1 } from './executor/deploymentHomeAdmission.js';
import { readSessionStopConfirmationFailure } from './executor/session/stopConfirmation.js';
import { createTodoLinkedEvidenceReaderV1, readPullRequestDeploymentEvidenceV1 } from './executor/taskLinkedEvidence.js';
import { readTodoCompletionAcceptanceV1 } from '../todos/todoLinkedTaskV1.js';
import { hasResourceAccessLevelV1 } from '../teams/resourceGrantAccessV1.js';
import { buildApprovalOriginFailure } from '../approvals/approvalStaleReason.js';
import type { StampedStartV1 } from '../account/settings/admitAgentStartV1.js';
import { APPROVAL_RESULT_LOCAL_ID_PREFIX, isApprovalRequestV2InFlightStatus } from '../approvals/approvalRequestV1.js';
import { isPluginActionInvokeConfirmationV1 } from './invocationAuthority.js';
import { ACTION_INVOKE_ACTION_ID_V1, AUTOMATION_EVENT_ADMIT_ACTION_ID_V1, isApprovalRequestObservationActionIdV1, isCurrentUiContextActionId, isSessionMessageApprovalActionV1, isReviewApplySessionMessageEffectV1, isWorkspaceSyncRelationshipWriteActionId, SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_INPUT_HANDOFF_ACTION_ID_V1, WORKFLOW_ACTIVITY_LIST_ACTION_ID_V1, WORKFLOW_RUN_GET_ACTION_ID_V1, WORKFLOW_RUN_INVOCATIONS_RETRY_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1, WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1 } from './actionIds.js';
import { isContributedActionRoot } from '../plugins/actions/qualifiedActionId.js';
import { isProjectSourceActionIdV1, PROJECT_SOURCE_SETUP_REQUIREMENTS_ACTION_ID_V1, PROJECT_SOURCE_UPDATE_ACTION_ID_V1 } from './specs/projectSourcesActionIdsV1.js';
import { FILESYSTEM_BROWSER_ACTION_IDS_V1 } from './filesystemActionIdsV1.js';
import { COMPUTER_RECORDING_ACTION_IDS_V1 } from './recordingActionIds.js';
import { isSessionAgentReadinessRootActionIdV1, readSessionAgentReadinessRoleV1, type SessionAgentReadinessActionIdV1 } from '../machines/managed/actionIdsV1.js';
import { dispatchSessionOrganizationAppearance } from './executor/session/organizationAppearance.js';
import type { SessionSpaceMembershipSetInputV1 } from './sessionSpaceMembership.js';
import { dispatchProjectsDispatch1, dispatchProjectsDispatch2, dispatchProjectsDispatch3, projectStarterChildContext, readProjectOrganizationDefaultsApprovalFacts, readProjectSourceDefaultsApprovalFacts } from './executor/projects/dispatch.js';
import { nameRequesterCommitV1, readActionAccountChangeRefusalV1, readActionAccountReadRefusalV1 } from './executor/accountChangeRefusal.js';
import { readForeignPageRefusalV1 } from './executor/foreignPageRefusal.js';
import { prepareTypedArtifactWriteV1, refuseGenericTypedArtifactWriteV1, restoresTypedArtifactV1 } from './executor/typedArtifactWrite.js';
import { admitDeliveredApprovalV1, admitPresentUserConfirmationV1, bindPresentUserActionConfirmationV1, recordPresentUserApprovalV1 } from './executor/approvalReview.js';
import { withScmRefineInputAuthorizationV1 } from './executor/scmRefineInputPurpose.js';
import { readHostRootInputCredentialActionV1 } from './executor/hostRootInputCredentialAction.js';
import { createHostReviewedChildPortV1, invokeHostReviewedChildV1, isHostAdmittedReviewedChildPolicyV1, readHostAdmittedReviewedChildV1, readHostAdmittedReviewedChildRoleV1, readHostAdmittedReviewedChildPlanV1, readHostAdmittedReviewedParentV1, readHostReviewedChildOperationV1, readHostReviewedChildReceivingAdmissionV1, readHostReviewedChildRootV1, readDeploymentRoleRootInputV1, hasHostReviewedChildCredentialScopeAdmissionV1, retainHostReviewedChildAdmissionV1, retainHostReviewedChildOperationContextV1 } from './executor/deploymentRoleChild.js';
import { prepareHostReviewedChildrenV1, readHostReviewedChildrenPlanV1 } from './executor/deploymentRoleApproval.js';
import { describeTeamSetupBatch, runTeamSetupBatch } from './executor/teamSetup.js';
import { TEAM_SETUP_RUN_ACTION_ID_V1 } from '../teams/actionIdsV1.js';
import type { TeamSetupBatchInputV1 } from '../teams/setupBatchV1.js';
export { readHostReviewedChildOperationV1, invokeHostReviewedChildV1, createHostReviewedChildPortV1,
  readHostReviewedChildReceivingAdmissionV1, readHostReviewedParentV1, readHostAdmittedReviewedParentV1, readHostAdmittedReviewedChildPlanV1,
  readHostReviewedChildOriginalAuthorizationV1,
  readHostAdmittedReviewedChildV1, readHostAdmittedBackupReceiverSetupApplyV1, readHostAdmittedReviewedChildRoleV1, readHostAdmittedReviewedRootV1, isHostAdmittedReviewedChildPolicyV1,
  retainHostReviewedChildAdmissionV1, retainManagedOpaquePresetCustodianAdmissionV1 } from './executor/deploymentRoleChild.js';
export type { HostReviewedChildV1, HostReviewedParentV1, HostReviewedChildPolicyV1,
  ManagedOpaquePresetCustodianAdmissionV1 } from './executor/deploymentRoleChild.js';
export { HostReviewedParentV1Schema } from './approvedOperationV1.js';
export { resolveApprovalSurface } from './actionApprovalSurface.js';
export { readTeamCredentialApprovalSources } from './specs/teamCredentialApproval.js';
import { dispatchMachineControls1, dispatchMachineControls2, dispatchMachineControls3 } from './executor/machine/controls.js';
import { dispatchMachineManaged } from './executor/machine/managed.js';
import { dispatchAgentsSubagents1, dispatchAgentsSubagents2, resolveSubagentConnectedServicesInput } from './executor/agents/subagents.js';
import { dispatchReviewDispatch1, dispatchReviewDispatch2, readOtherPersonReviewRefusal, reviewScopeForInput } from './executor/review/dispatch.js';
import { prepareReviewEngineAdmissionV1 } from './executor/review/engineAdmission.js';
import { readAcceptedReviewReplayScmTargetV1, readReviewDocumentEditionV1, readReviewTaskReturnV1, saveReviewTaskCorrectionV1, takeReviewTaskReturnV1 } from './executor/review/rounds.js';
export { readAcceptedReviewReplayScmTargetV1 };
import { dispatchRunsDispatch1, dispatchRunsDispatch2 } from './executor/runs/dispatch.js';
import { dispatchAgentsAcp, projectAcpUpsertRefusal } from './executor/agents/acp.js';
import { dispatchAgentsCatalog } from './executor/agents/catalog.js';
import { dispatchSessionAwareness } from './executor/session/awareness.js';
import { dispatchSessionWork } from './executor/session/work.js';
import { dispatchSessionHandoff } from './executor/session/handoff.js';
import { executeSessionInputHandoffV1, sessionInputEnqueue } from './executor/session/inputHandoff.js';
import type { SessionInputHandoffInputV1 } from '../sessions/messages/sessionInputHandoffV1.js';
import { dispatchSessionLifecycle1, dispatchSessionLifecycle2 } from './executor/session/lifecycle.js';
import { dispatchSessionMessages } from './executor/session/messages.js';
import { dispatchSessionPendingClientAction, refuseApprovalAnswerChange } from './executor/session/pendingEdit.js';
import { dispatchSessionControls1, dispatchSessionControls2, readOfferedPermissionFollowUp, completeOfferedPermissionChoice } from './executor/session/controls.js';
import { executeSessionDelete } from './executor/session/delete.js';
import { dispatchSessionTranscript } from './executor/session/transcript.js';
import { dispatchAccountSecurity } from './executor/account/security.js';
import { dispatchWorkspaceSync } from './executor/workspace/sync.js';
import { dispatchCode } from './executor/code.js';
import { projectSessionSpawnStartV1, type SessionStartDocumentsV1 } from '../sessions/creation/projectSessionSpawnStartV1.js';
import { openCrewStartDocumentsV1 } from '../sessions/crews/openCrewStartDocumentsV1.js';
import { snapshotSessionRolesAtSpawnV1 } from '../prompts/roles/sessionRolesSnapshot.js';
import { admitSessionAllowedActionHistory, omitChildSessionAllowedActionHistory, publishSettledSessionAllowedAction, type CoreInvocation, type CoreOptions, type PreparedCoreAdmission, type PrivatePrepareResult, type ActionHomeEquivalence, type AdmittedSessionAllowedAction, type DispatchFacts, type DiscussionPublicationPolicy } from './executor/coreInvocation.js';
import { DeploymentTemplateInstantiationReviewV1Schema, areDeploymentTemplateReviewFactsEqualV1, projectDeploymentTemplateInstantiationResultV1 } from '../deployments/deploymentTemplateInstantiationV1.js';
import { deploymentMoveToRepositoryChildRoleV1 } from '../scm/repositoryFilesPullRequestActionIds.js';
import { DeploymentEnvironmentCreationReviewV1Schema, isDeploymentCatalogCreateApplyV1 } from '../deployments/deploymentActionsV1.js';
import { SESSION_TRANSCRIPT_ACTION_ID_SET, delegatesApprovalClassificationToResolvedAction, isPluginExternalSessionActionId, isHostExternalSessionActionId, isSessionPermissionRemoteActionId, isScmActionId, isActionFamilyId } from './executor/actionFamilies.js';
import { SHARED_SESSION_TARGET_REASON_V1, resolveSessionControlTarget, resolveSessionIdFromInput, resolveExecutionRunScope, withoutExecutionRunScope, projectSessionReferenceFailure, resolveServerIdForSession, resolveServerIdForExecutionRunScope } from './executor/sessionScope.js';
import { projectApprovalInvocationResult, projectActionExecutionObservation, projectActionObservationInput, readUnavailableApprovalReplayOrigin, buildApprovalDecisionResult, buildActionExecuteResultFromRecordedApprovalExecution, projectApprovalRequestPluginCaller, buildApprovalOriginSettlement, classifyApprovalExecutionOriginCurrentness, hasDeferredApprovalSessionResult, hasDeferredTargetApprovalSessionResult, buildApprovalSessionResultMessage, type ApprovalSessionResultRequest, projectSettledApprovalExecution, projectApprovalResultDeliveryV1, projectThrownApprovalResultDeliveryV1, withApprovalResultDeliveryV1 } from './executor/approvalResults.js';
import { resolveBoundSessionSecretRequestTarget } from './executor/sessionSecretRequestTarget.js';
import { isApprovalRequestV2TerminalStatus } from '../approvals/approvalRequestStatus.js';
import { parseRetainedApprovalActionInput } from '../approvals/approvalActionInput.js';
export { buildActionExecuteResultFromRecordedApprovalExecution, classifyApprovalExecutionOriginCurrentness } from './executor/approvalResults.js';
import { ACCOUNT_ERASURE_REVIEW_UNAVAILABLE_CODE, AccountErasureReviewV1Schema, readConfirmedAccountErasureConsentV1 } from '../auth/accountErasureReviewBindingV1.js';
import { listPendingScmDiscard, prepareScmApproval } from './specs/scmApproval.js';
import { mapApprovalCreatedBySurface, buildApprovalSummary, buildApprovalPreviewSummary, projectPreparedActionOperation, resolveComputerActionSelection, readDeploymentPreparation, readWorkflowInvocationForDeployment, readDeploymentApprovalSemanticInput, readDeploymentRolloutSemanticInput, prepareApprovalRequest, prepareSessionHookInstallReview, readWorkflowRunUpdateApprovalRevision } from './executor/approvalPreparation.js';
export { buildApprovalPreviewSummary, projectPreparedActionOperation } from './executor/approvalPreparation.js';
import { readTeamArtifactCustodyReview } from './executor/teamArtifactCustodyReview.js';
import { resolveApprovalOriginForRequest, projectActionApprovalOrigin, projectActionObservationContext, resolveApprovalRequestingSessionId, projectApprovalExecutionOriginCaller, resolveApprovalExecutionOriginV1, isApprovalActionId, isApprovalRequestActionReplayAdmitted, isBlockingApprovalRequest } from './executor/approvalOrigins.js';
import { isPresentUserApprovalDecisionForOrigin, resolveMachineServiceLogsApprovalLifetime } from './executor/approvalOrigins.js';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_TEARDOWN_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, DEPLOYMENT_PREPARE_ACTION_ID_V1, DEPLOYMENT_PREPARE_SESSION_CHILD_ROLE_V1, DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1, DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1, isDeploymentRolloutActionIdV1 } from '../deployments/deploymentActionIdsV1.js';
import { projectDeploymentReviewedCandidateV1 } from '../deployments/deploymentCandidatePublicationV1.js';
import { prepareApprovalReplayAuthorization, resolveRetainedLogsReplayContext } from './executor/approvalReplayAuthorization.js';
import { isRefusedApprovalDecision, observeApprovalReplayOutcome, settleApprovalDecisionFailure } from './executor/approvalDecisionFailure.js';
import { createConfidentialApprovalContinuation } from './executor/confidentialContinuation.js';
import { SECRET_REQUEST_ACTION_ID_V1 } from './actionIds.js';
import { REVIEW_IMPORT_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1, isWorkflowReviewSessionScopeAction } from './actionIds.js';
import { SecretRequestInputV1Schema } from './specs/secretRequests.js';
export { projectApprovalExecutionOriginCaller, buildApprovalExecutionOriginV1, bindPreparedApprovalExecutionOriginInputV1 } from './executor/approvalOrigins.js';
import { buildQualifiedPluginContributionKey } from '../plugins/contributionKey.js';
import { materializeSessionCreationActionInput, buildSessionSpawnNewArgs, readCapturedSessionModel, readSessionSpawnConfigurationSource, readSessionSpawnModelChoice, sameSessionCreationDirectoryApproval, selectsNewSessionProject } from './executor/sessionSpawn.js';
import { getBuiltInApprovalProfileV1, resolveProfiledActionsSettingsV1, workflowTriggerRequiresAskV1, type BoundApprovalProfileV1 } from './approvalProfiles.js';
import { CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1 } from '../connect/configurationActionIdsV1.js';
import { parseActionSurfaceKey, isAgentCaller, normalizeActionCallerContext, sessionBirthCallerFailure, createPermissionPolicyResult, causalPermissionAuthorityFailure, resolveAgentEffectivePermission, assertAgentPermission, resolveSessionMessageSendAdmission, resolveAgentExecutionRunPermission, bindAgentExistingExecutionRunAuthority } from './executor/callerContext.js';
import type { SessionMessageSendAdmission } from './executor/callerContext.js';
import { projectReviewNewRoundRunInvocationV1, resolveExecutionRunLaunchOrigin, buildExecutionRunCallOptions, checkDetachedExecutionRunProtocolV2, normalizeExecutionBackendOptionValue, normalizeExecutionBackendTargetValue, resolveFanoutTeamCredentialModel, resolveFanoutConnectedServicesSelections, buildAvailableExecutionBackendOptionKeys, readReviewRunActionPayload, readFanoutStartError, fanoutStarts, readCompleteExecutionRunStartIdentity, hasExecutionRunStartIdentityEvidence, classifyExecutionRunStartFailure, classifyExecutionRunStartPreDispatchFailure, parseExecutionRunWaitResult, isExecutionRunWaitCancellation, hasUnresolvedRunPresetV1, prepareRunStartPresetV1, prepareCrewRunStartV1, startExecutionRunWithSelectionV1 } from './executor/executionRuns.js';
import type { ExecutionRunCallOptions } from './executor/executionRuns.js';
import { normalizeId, readNullableString, readOptionalString } from './executor/inputReading.js';
import { AccountRecipientKeyUnavailableError } from '../teams/resourceRecipientKeyPreparationV1.js';
import { normalizeActionExecutorThrownError, completeActionResult, completeSessionHandoffActionResult, completeExecutionRunServiceActionResult, completeSpawnActionResult, settleActionOutput as projectTerminalActionOutput, invalidActionOutputFailure, isDeferredApprovalResult, carryActionFailureDiagnostic } from './executor/resultProjection.js';
export { settleActionOutput, completeActionResult } from './executor/resultProjection.js';
import { MachineServiceLogsReadInputV1Schema, MachineServiceActionIdSchema,
  MACHINE_SERVICE_ACTION_INPUT_SCHEMAS, MACHINE_SERVICE_ACTION_OUTPUT_SCHEMAS } from './specs/machine/services.js';
import { isWorkflowTriggerMutationActionId } from './workflowTriggerActionIds.js';
import { ManagedServiceNativeLogResultV1Schema } from '../local/services/nativeLogsV1.js';
import { projectBuiltInEnvironmentApprovalScopeV1, readActionApprovalScopeAdmissionV1 } from './executor/approvalScope.js';
import { isDeploymentActionIdV1, isDeploymentBackupActionIdV1, DeploymentActionInputSchemasV1 } from '../deployments/deploymentActionsV1.js';
import { isProjectReadinessActionIdV1 } from './projectReadinessActionIdsV1.js';
import { isMachineSetupPlanOrApplyActionIdV1, MANAGED_ACQUIRE_ACTION_ID_V1 } from '../machines/managed/actionIdsV1.js';
import { continueManagedAgentAcquireApproval } from './executor/managedAgentAcquireApprovalContinuation.js';
import { BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 } from '../bots/templates/botTemplateActionIdsV1.js';
import { applyDiscussionProfileSelectionV1, DISCUSSION_INVITED_SESSION_PERMISSION_MODE_V1, projectDiscussionProfileSelectionV1, readLaunchProfileRevisionV1, readNestedSessionStartKindV1, readSessionStartOperandV1, readStartLaunchProfileIdV1, type ApprovedLaunchProfileV1 } from '../profiles/launchProfileRevisionV1.js';
import { hasPendingDeploymentBindingSelectionV1 } from '../deployments/deploymentBindingSelectionNarrowing.js';
import { withoutClientActionInput } from './clientActionInput.js';
import { isHomeAdmittedPresentUserHostInvocation, isPresentUserHostInvocation, readInitiatingActionCallerV1, resolveHostStampedAuthority, withoutStandingAnswersV1 } from './invocationAuthority.js';
import { isPluginWebhookEndpointSigningSecretActionIdV1, isPluginWebhookPersonOnlyActionIdV1 } from '../plugins/webhooks/endpointActionIdsV1.js';
import { GITHUB_STAR_ACTION_ID_V1, GITHUB_STAR_CONTRIBUTION_IDS_V1, GITHUB_STAR_PLUGIN_ID_V1, GITHUB_STAR_STATUS_ACTION_ID_V1 } from '../plans/githubStarV1.js';
import { ReviewFindingsApplyInputV1Schema } from '../reviews/reviewApplyV1.js';
import type { ReviewCommentV1 } from '../reviews/comments/v1.js';
import { buildAcceptedReviewFindingsForVerifyV1,
  REVIEW_FINDINGS_VERIFY_AND_FIX_INSTRUCTIONS_V1, renderReviewFindingsForVerifyV1 } from '../reviews/reviewFindingsApplyInputV1.js';
import { ReviewCommentGetResponseV1Schema } from '../reviews/comments/actions.js';
import { APPROVAL_NOT_SUPPORTED_REASONS_V1, createActionExecuteFailureError, createApprovalNotSupportedFailureV1, isActionOutcomeUnknownErrorCodeV1, projectApprovalExecutionOutcomeUnknownV1, projectActionExecuteFailure, parseActionExecuteFailure, projectActionFailureCauseV1, withActionAutomationNoticesV1 } from './actionExecutionResult.js';
import { createApprovalReplay, detachApprovedWorkFromDecider, type ApprovalResultPublicationContext } from './executor/approvalReplay.js';
import { createBlockingApprovalDecisionResolver } from './executor/blockingApprovalDecision.js';
import { approvalReadFailure as approvalContextUnavailable } from './executor/approvalRead.js';
import { readApprovalReplayResult } from './executor/approvalResults.js';
import { readOwnSecondOpinionAskingMachineV1, isRequesterAppCliSessionStartV1, isRequesterAppHostedCheckNowV1, isRequesterAppSecondOpinionV1, isRequesterAppSessionAccessV1, isRequesterAppSessionStartV1, resolveApprovalExecutor } from '../approvals/resolveApprovalExecutor.js';
import { readLiveCliApprovalOriginScope } from '../approvals/liveCliOrigin.js';
import { isDeferredSessionBrowserApproval, readPluginPublicationApprovalSubject } from '../approvals/creation.js';
import { ProjectOrganizationUpdateInputV1Schema, ProjectOrganizationUpdateOutputV1Schema } from '../projects/projectOrganizationV1.js';
import { deriveActionChildRequestIdV1, deriveWorkflowDiscussionReplyLocalIdV1, deriveWorkflowReplacementId } from '../workflows/workflowInvocationIdentityV1.js';
import { captureWorkflowDefinitionV1 } from './executor/workflowDefinitionCapture.js';
import { LocalServiceStartApprovalReviewV1Schema } from '../local/services/launcher/v1.js';
import { actionInputIssueFailure, actionInputValidationFailure } from './executor/actionInputValidation.js';
import { bindCallerInput, callerInputSchema } from './executor/callerInput.js';
export { bindCallerInput } from './executor/callerInput.js';
export { readRestrictedSpawnBeforeActionSelectionV1 } from './executor/actionAutomationAdmission.js';
import { CODE_INTELLIGENCE_QUERY_KIND_BY_ACTION_ID, CodeIntelligenceActionInputSchema, CodeIntelligenceFileActionInputSchema, CodeIntelligenceRestartActionInputSchema, CodeIntelligenceRenamePreviewInputSchema, CodeIntelligenceFileRenamePreviewInputSchema, CodeIntelligenceEditApplyInputSchema, CodeIntelligenceCodeActionApplyInputSchema, CodeIntelligenceDiagnosticsInputSchema, CodeIntelligenceWorkspaceSymbolsInputSchema, CodeIntelligenceCallHierarchyInputSchema, CodeIntelligenceFormatInputSchema, CodeIntelligenceOrganizeImportsInputSchema } from './codeIntelligenceActionFamily.js';
import { DaemonLspQueryResponseSchema, DaemonLspRestartResponseSchema, DaemonLspApplyResponseSchema, type DaemonLspApplyRequest, type DaemonLspQueryRequest } from '../machines/languageIntelligence.js';
import { queryCodeIntelligenceFallback } from '../machines/codeIntelligenceFallback.js';
import { ActionInvokeInputSchema } from './actionInvokeInput.js';
import { readActionMachineSelectorIdsV1 } from './externalActionTargetSelectors.js';
import { INTERNAL_TASK_CREATE_ACTION_ID_V1, INTERNAL_TASK_EDIT_ACTION_ID_V1, INTERNAL_TASK_READ_ACTION_ID_V1, INTERNAL_TASK_TRANSITION_ACTION_ID_V1, TRIAGE_TASKS_COPY_JOB_ACTION_REF_V1 } from './internalTaskActionIdsV1.js';
import { InternalTaskActionIdSchema, InternalTaskTransitionInputSchema, type InternalTaskMutationOutput } from './internalTaskActions.js';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '../tasks/entryRefV1.js';
import { DiscussionPostActionInputV1Schema } from '../discussions/actions.js';
import { isDiscussionTaskReturnApproval } from '../approvals/approvalRequestV1.js';
import { buildReturnedTaskEditionPart, deriveDiscussionTaskReturnLocalIdV1, isDiscussionTaskReturnLocalId } from '../discussions/content.js';
import { derivePrivateArtifactSourceIdV1 } from '../artifacts/idScope.js';
import { PetChooseInputV1Schema } from '../pets/selection.js';
import { PetImportInputV1Schema } from '../pets/importActionV1.js';
import { AccountPetDeleteRequestV1Schema } from '../pets/accountLibrary.js';
import { PET_IMPORT_ACTION_ID_V1, PET_DELETE_ACTION_ID_V1 } from './actionIdsPetsV1.js';
import type { UiPromptPickerOpenInputSchema, UiPromptPickerSelectInputSchema, UiPromptPickerApplyInputSchema, UiPromptHistoryInputSchema } from './promptPickerActionSpecs.js';
import type { SessionMessagePinsInputSchema } from './sessionMessagePinActionSpecs.js';
import { QualifiedConnectedAccountPurposeV1Schema } from '../connect/connectedAccountPurposeIdentity.js';
import { QualifiedConnectedAccountPurposeTeamResourceSelectionV1Schema } from '../connect/connectedAccountPurposeBindings.js';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1, RawIngressStructuredInputV1Schema } from '../runtime/input/structuredInputV1.js';
import { SessionSpawnNewHomeActionSuccessV1Schema, SessionSpawnNewMachineActionResultV1Schema, readSessionSpawnNewActionResultV1 } from '../sessions/creation/sessionSpawnNewResultV1.js';
import { SessionArchiveResultSchema, SessionArchiveActionInputV1Schema, SessionArchiveActionResultV1Schema, type SessionArchiveReportOutcomeV1 } from '../sessions/control/contract.js';
import { readSessionManagerSessionIdV1 } from '../sessions/follow/sessionManagerV1.js';
import { SESSION_LIST_PAGE_MAX_LIMIT } from '../sessions/listing/query.js';
import { runActionSessionFanout } from './executor/sessionFanout.js';
import { admitActionSessionReadSet, bindActionSessionTargetOperands, previewActionSessionTargets, projectChildActionSessionTargetsV1, readActionSessionTargetField, readActionSessionTargetOperands, replaceActionSessionTargetField, resolveActionSessionAddress, resolveActionSessionTargets } from './executor/sessionTargets.js';
import { SessionMessageExplicitReplyV1Schema, SessionMessageReplyMutationResultV1Schema,
  classifySessionMessageReplyPublicationFailureV1, deriveSessionMessageReplyReturnLocalIdV1,
  type SessionMessageReplyAccountMutationV1 } from '../sessions/messages/sessionMessageReplyV1.js';
import { AutonomousExchangeControlRequestV1Schema } from '../sessions/messages/autonomousExchangeV1.js';
import { AutonomousExchangeObservedRevisionV1Schema } from '../sessions/messages/autonomousExchangeV1.js';
import { ActionResolvedSessionTargetsV1Schema, isActionSessionReadSetV1, normalizeSessionTargetV1, type ActionSessionTargetDeclarationV1 } from './sessionTargetV1.js';
import { isStoredScmReviewEvidenceAction } from './scmActionIdsV1.js';
import { TargetActionApprovalRequestV1Schema, projectTargetActionApprovalInvocationV1 } from '../approvals/targetActionApprovalRequestV1.js';
import { deriveDeploymentEnvironmentApprovalSubjectKeyV1, deriveManagedDeleteApprovalSubjectKeyV1 } from '../approvals/approvalArtifactHeaderV1.js';
import { executeApprovalObservationAction } from './executor/approvalObservation.js';
import { isApprovalArtifactKindV1 } from '../approvals/approvalArtifactKindV1.js';
import { ScmComparisonChangedPathsOutputSchema, ScmDiffSummaryModelSelectorSchema } from '../scm/diffSummary.js';
import * as z from '../zodRuntimePolicy.js';
import { actionStartTargetUnavailableV1 } from './executor/actionStartDiagnostics.js';
import { ActionOptionsResolveInputSchema, ActionOptionsResolveResultSchema } from './specs/catalog.js';
import { SessionModelSelectionV1Schema, SessionModelSelectionV2Schema } from '../providers/selection/schemas.js';
import { MACHINE_VOLUMES_OPTIONS_SOURCE_ID, matchSpokenSpawnModelOptions, readLimitedTokenOptionsRefusal, resolveInputOptions, resolveTypedInputFieldOptions, normalizeResolvedOptions, tryNormalizeExecutionBackendOptionValue, readReviewNarratorOptions, buildAgentInventorySelectionArgs } from '../inputs/inputOptions.js';
import { ProjectPagesListInputV1Schema } from './projectActionFamily.js';
import { PluginExecutionOriginActionIdSchema, PluginExecutionOriginActionInputSchemas } from './pluginExecutionOriginActionFamily.js';
import { NpmRegistryProfileActionIdV1Schema, NpmRegistryProfileActionInputSchemasV1 } from './npmRegistryProfileActionFamily.js';
import { PluginAccountAdministrationActionIdSchema, PluginAccountAdministrationActionInputSchemas } from './pluginAccountAdministrationActionFamily.js';
import { readWidgetActionAccountScopeAdmissionV1, readWidgetActionHostHomeAdmissionV1 } from '../widgets/widgetActionScopeV1.js';
import { findWidgetLayoutItemV1 } from '../widgets/widgetLayoutItemV1.js';
import { WidgetInstanceV1Schema, type WidgetInputBindingsV1 } from '../widgets/widgetInstanceV1.js';
import { LOCAL_DAEMON_SERVICE_ACTION_IDS, LOCAL_DAEMON_SERVICE_INPUT_SCHEMAS, type LocalDaemonServiceActionId } from './specs/localDaemonService.js';
import { AutomationEventTestInputV1Schema, testAutomationEventV1 } from '../automations/automationEventTestV1.js';
import { getWorkflowStarterExamplesV1, materializeWorkflowStarterExample } from '../workflows/builtins/examples.js';
import { listWorkflowStarterExamplesV1, WorkflowStartersListInputV1Schema, WorkflowStartersResolveInputV1Schema } from '../workflows/builtins/starterActionsV1.js';
import { executeWorkflowAnomalyBacktestV1, WorkflowAnomalyBacktestInputV1Schema } from '../workflows/workflowAnomalyBacktestV1.js';
import { resolveReviewEngineInventoryTarget } from './executor/reviewEngineInventoryTarget.js';
import { MemoryWindowRequestV1Schema } from '../memory/memoryWindow.js';
import { isWorkflowAuthoringActionId, WORKFLOW_AUTHORING_ACTION_ID } from './workflowAuthoringActionIds.js';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID, WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID } from './workflowTriggerActionIds.js';
import { isManagedUpdatesChildActionV1, isMountedTeamCredentialUsageChildActionV1, isPinnedCurrentUiContributedChildActionV1, isWorkflowHostAdmittedChildActionIdV1, isWorkflowObservationSetupChildActionV1 } from './clientDispatchV1.js';
import { PromptDocRevisionV1Schema, PromptDocCreateActionInputV1Schema } from '../prompts/library/promptDocV2.js';
import { PromptBundleUpdateActionInputV1Schema } from '../prompts/library/promptBundleShapeV1.js';
import { SKILL_ACTION_INPUT_SCHEMAS_V1, SKILL_MACHINE_ACTION_INPUT_SCHEMAS_V1 } from '../prompts/library/skills/skillActionSchemasV1.js';
import { SkillReadInputV1Schema } from '../prompts/library/skills/skillReadV1.js';
import { ArtifactFolderMutationResultV1Schema } from '../prompts/library/promptFolderActionSchemasV1.js';
import { updatePromptLibraryStackV1 } from '../prompts/library/promptLibraryCatalogV1.js';
import { createPromptInvocationInLibrary, updatePromptInvocationInLibrary, deletePromptInvocationInLibrary } from '../prompts/library/promptInvocationActionOperations.js';
import { isPromptInvocationActionId, PromptInvocationCreateInputSchema, PromptInvocationUpdateInputSchema, PromptInvocationDeleteInputSchema } from './promptInvocationCreateActionSpecs.js';
import { PromptLibraryStackUpdateInputV1Schema } from '../prompts/library/promptStacksV1.js';
import { mutateSkillRulesV1 } from '../prompts/library/skillRulesActionsV1.js';
import { SkillsRulesSetInputV1Schema } from './specs/capabilityRules.js';
import { SessionCapabilitiesGetInputV1Schema, SessionCapabilitiesGetOutputV1Schema, SessionCapabilitiesSetInputV1Schema,
  SessionCapabilitiesSetOutputV1Schema, SpawnCapabilitiesPreviewInputV1Schema, SpawnCapabilitiesPreviewOutputV1Schema } from './specs/sessionCapabilities.js';
import { setSessionCapabilityV1 } from './executor/sessionCapabilities.js';
import { REGISTRY_ACTION_IDS_V1, type RegistryActionIdV1 } from '../registries/registryActionsV1.js';
import { PERSONAL_SAVED_SECRET_ACTION_IDS_V1, type PersonalSavedSecretActionIdV1 } from '../account/settings/personalSavedSecretActionsV1.js';
import { isSharedSavedSecretClientReadActionIdV1 } from '../account/settings/savedSecretResourceActionIdsV1.js';
import { ProjectContextUpdateInputV1Schema } from '../projects/projectContextV1.js';
import { SessionPendingWithdrawInputV1Schema } from '../sessions/control/pendingWithdrawV1.js';
import { SessionPendingMarkHandledInputV1Schema, SessionPendingDeliveryRecoveryInputV1Schema } from '../sessions/control/pendingDeliveryRecoveryV1.js';
import { SetSessionPinRequestSchema, SetSessionPinResponseSchema } from '../sessions/organization/mutations.js';
import { readSessionOrganizationBatchResponseV1 } from '../sessions/organization/batch.js';
import { isMemoryWriteActionV1, MEMORY_DOCUMENT_ACTION_IDS_V1, MemoryDocReadInputV1Schema, MemoryListInputV1Schema } from '../prompts/library/memoryActionsV1.js';
import { readMemoryDocInLibrary, listMemoryDocsInLibrary, projectLegacySkillRegistryInstallActionResultV1 } from '../prompts/library/promptLibraryActionOperations.js';
import { isArtifactFolderActionIdV1, isSharedArtifactFolderActionIdV1 } from '../prompts/library/artifactFolderActionIdsV1.js';
import { executeArtifactFolderActionV1 } from '../prompts/library/promptFolderActionsV1.js';
import { redactBugReportSensitiveText } from '../bugs/reports/redaction.js';
import { assertMemoryHomeV1, readAccountMemoryRefusalV1, readMemoryWriteAdmissionV1, bindMemoryWriteApprovalInputV1, executeMemoryWriteV1, type MemoryWriteAdmissionV1 } from './executor/memoryDocumentActions.js';

import { InputOptionsConsumerV1Schema, inputOptionsConsumerActionId } from '../inputs/inputOptionsConsumer.js';
import { readRecord, readNonEmptyString, hasOwn } from '../inputs/inputRecords.js';
import { SETTINGS_SET_ACTION_ID_V1, isSettingsDeclarationWriteActionIdV1 } from './settingsDeclarationActionIdsV1.js';
import { isAccountEncryptionDowngradeSettingsInvocationV1, readBuiltInSettingDeclarationV1, resolveSettingsDeclarationOperationApprovalPolicyV1 } from './settings/settingsDeclarations.js';
import { areServerProfileIdentifiersEquivalent } from '../features/payload/capabilities/serverIdentityCapabilities.js';
import { ModelFavoriteMutationV1Schema } from '../providers/modelFavoritesV1.js';
import {
  ProjectSourcesListInputV1Schema, ProjectSourcesReadInputV1Schema, ProjectSourcesCreateInputV1Schema,
  ProjectSourcesUpdateInputV1Schema, ProjectSourcesDeleteInputV1Schema,
} from '../projects/sources/projectSourceV1.js';
import { readSessionStateFieldApprovalBasis, resolveSessionStateFieldActionWrite, SessionStateFieldApprovalBasisV1Schema } from './sessionStateFieldActions.js';
import { SessionCoordinatorEnableInputV1Schema } from '../sessions/follow/sessionCoordinatorActionsV1.js';
import { executeSessionCoordinatorEnableV1, readHandoverSessionOwnerFailure } from './executor/sessionCoordinator.js';
import { withActionFailureCauseDiagnostic } from './executor/actionFailureDiagnostic.js';
import { isProjectDefinitionActionId } from './projectDefinitionActionFamily.js';
import { AccountHomeContinuationInputV1Schema } from './accountHomeContinuationV1.js';
import { bytesToHex, randomBytes } from '@noble/hashes/utils.js';
import { resolveProjectActionMachineV1 } from './executor/projectActionPlacement.js';
import type { AdmittedActionInputById } from './actionSpecs.js';
import type { ApprovalStaleReason, ReportApprovalOriginStale } from '../approvals/approvalExecutionFailure.js';
import type { SessionResumeRequestV1 } from '../sessions/control/sessionResumeRequestV1.js';
import type { SessionGoalSetRequestV1 } from '../sessions/work/state/sessionWorkStateRpc.js';
import { WaitActionInputV1Schema } from './specs/wait.js';
import { ACTION_OPERATION_GET_ACTION_ID_V1 } from './operations/actionIdsV1.js';
import { isPlanClientActionId, type PlanClientActionId, type SessionExportInput } from './specs/plans.js';
import { ActionOperationActionIdV1Schema, ActionOperationActionInputSchemasV1 } from './specs/actionOperations.js';
import { readActionFailureEnvelope, readFailureEnvelopeDetails } from './executor/actionFailureEnvelope.js';
import { SharedSavedSecretGrantsSetInputV1Schema, SharedSavedSecretMutationOutputV1Schema } from '../account/settings/savedSecretResourceActionsV1.js';
import { AccountNoticeArtifactBodyV1Schema, canAcknowledgeAccountNoticeV1, readAccountNoticeArtifactV1, readOwnedNoticeArtifactV1, ACCOUNT_NOTICE_ARTIFACT_KIND_V1, USAGE_NOTICE_ARTIFACT_KIND_V1 } from '../activity/usageNoticeArtifactV1.js';
import { PROJECT_SETUP_ARTIFACT_KIND_V1, ProjectSharedSetupV1Schema } from '../projects/projectSetupV1.js';
import { PROJECT_SETUP_SET_ACTION_ID_V1, PROJECT_SETUP_SET_CHILD_ACTION_IDS_V1 } from './projectActionIdsV1.js';
import { PROJECT_STARTER_CREATE_ACTION_ID_V1 } from './specs/projectStartersActionIdsV1.js';
import { isProjectSetupSetChildInputV1 } from '../projects/projectSetupSetV1.js';
import { ANALYTICS_VIEWS_PLUGIN_ID, ARTIFACT_CREATE_ACTION_ID_V1, ARTIFACT_DELETE_ACTION_ID_V1, ARTIFACT_EXPORT_ACTION_ID_V1, ARTIFACT_GET_ACTION_ID_V1, ARTIFACT_UPDATE_ACTION_ID_V1, isArtifactCurrentReadParentActionIdV1 } from '../artifacts/artifactActionIdsV1.js';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1, WORKFLOW_DEFINITION_ARTIFACT_KIND_V1, isWorkflowPublicationHeaderV1, readArtifactKindFromHintV1 } from '../artifacts/artifactKindV1.js';
import { projectNativeJsonValueForTransport, sameStrictJsonValue, type JsonValue } from '../json/strictJsonValue.js';
import { resolveActionOriginationPreferenceFailureV1 } from './executor/actionOriginationPreferences.js';
import { UsageSourceActionIdSchema, USAGE_SOURCE_ACTION_INPUT_SCHEMAS } from '../usage/usageSources.js';
import type { UsageSourceActionRequest } from './executor/usageSourceActions.js';
import { projectUsageSourcesDelivery } from '../usage/projectUsageSourcesDelivery.js';
import { MANAGED_EXEC_ACTION_ID_V1 } from '../machines/managed/actionIdsV1.js';
import { ManagedDeleteOutputV1Schema, ManagedMachineActionIdV1Schema, ManagedMachineActionInputSchemasV1, ManagedMachineActionOutputSchemasV1 } from '../machines/managed/actionsV1.js';
import { MachineReferenceCensusV1Schema, type MachineReferenceCensusV1 } from '../machines/machineReferenceCensusV1.js';
import { ManagedRefusalCodeV1Schema } from '../machines/managed/providerFactsV1.js';
import { ManagedControllerRequestFailureDetailsV1Schema, ManagedNativeFailureDetailsV1Schema } from './operations/v1.js';
import type { PrivateSecretContinuationV1, PrivateActionInputContinuationV1 } from '../approvals/privateSecretContinuationV1.js';
import { hasWorkflowTriggerArmingInputV1 } from './presentUserApprovalAuthority.js';
import { isNativeSecretFillAction, readConfidentialActionInputAdmission, readConfidentialActionInputPaths, requiresConfidentialActionChoice } from './executor/confidentialInputs.js';
import { isMissingActionSecretInputError, readMissingActionSecretInputPaths } from './actionInputHintsRuntime.js';
import { writeInputPath } from '../inputs/inputFieldRuntime.js';
import { readInputPath } from '../inputs/inputPredicates.js';
import { SecretFillSettlementV1Schema } from '../computer/v1.js';
import { executeWaitActionV1 } from './executor/waitAction.js';
import { isDeploymentEnvironmentContentTelemetryV1 } from '../deployments/deploymentTelemetryV1.js';
import { projectDeploymentTelemetryReadAdmissionV1 } from '../deployments/deploymentReadAdmissionV1.js';
import { DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1,
  DEPLOYMENT_ENVIRONMENT_MAINTENANCE_SET_ACTION_ID_V1, DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1 } from '../deployments/deploymentActionIdsV1.js';
import { executeUsageAction, type UsageActionReadChild } from './executor/usageActions.js';
import { isUsageActionIdV1, USAGE_PUBLIC_RECAP_ACTION_IDS, USAGE_PRIVATE_RECAP_ACTION_IDS, USAGE_HISTORY_ACTION_IDS, USAGE_COACH_APPLY_ACTION_ID, USAGE_COACH_UNDO_ACTION_ID, USAGE_COACH_DISMISS_ACTION_ID, USAGE_COACH_SNOOZE_ACTION_ID, USAGE_QUERY_ACTION_ID_V1, USAGE_EXPORT_ACTION_ID_V1 } from '../usage/usageActionIdsV1.js';
import { isPublicProfilePreparationActionIdV1 } from '../account/publicProfileActionIds.js';
import { preparePublicProfileAction, executePublicProfileAction, PublicProfileRefreshSkippedSchema } from './executor/publicProfileActions.js';
import { executeUsageCoachAction } from './executor/usageCoachActions.js';
import { isWorkspaceActionId } from './workspaceActionFamily.js';
import { isFilesystemActionId } from './filesystemActionFamily.js';
import { DaemonWorkspaceFileListResponseSchema } from '../machines/workspaceFiles.js';
import { isProjectActionIdV1, isProjectFiniteActionIdV1, TEST_INBOX_CODE_READ_ACTION_ID_V1 } from './projectActionIdsV1.js';
import { OpenProjectInputV1Schema, OpenProjectResultV1Schema } from '../projects/openProjectV1.js';
import { isSessionTerminalActionId } from './sessionTerminalActionFamily.js';
import { SESSION_AGENT_TRANSITION_ACTION_INPUT_SCHEMAS } from './sessionAgentTransitionActionFamily.js';
import { SessionAgentTransitionRequestV1Schema } from '../sessions/agentTransition.js';
import { parseWorkflowDefinitionRefV1 } from '../workflows/workflowDefinitionRefV1.js';
import { ComputerSelectedTargetResponseV1Schema, ComputerTargetSelectRequestV1Schema, ComputerTargetsListResponseV1Schema, computerTargetKeyV1 } from '../computer/v1.js';
import { isSessionFollowActionIdV1, SessionFollowActionInputSchemasV1 } from '../sessions/follow/actions.js';
import { evaluateApiTokenGrantV1, hasApiTokenGrantLimitsV1, hasApiTokenUsageAppCallsScopeV1, isApiTokenActionDecidedByEnvironmentV1, isApiTokenActionEffectWithinTargetV1, isApiTokenGrantActionAllowedV1, isApiTokenGrantTargetMemberV1, isApiTokenGrantRestrictedV1, isPermissionModeGrantedV1, readApiTokenActionNamedTargetsV1 } from '../auth/apiTokenGrant.js';
import { isApprovalWithdrawalDecisionV1, resolveCredentialActionAdmissionV1, resolveWorkspaceWriteActionAdmissionV1, requiresPresentUserExecutionAuthorityForActionInputV1, computeActionInputApprovalDigestV1, computeActionReviewDigestV1 } from './decisionAuthority.js';
import { SessionActionRpcOriginV1Schema } from '../rpc/socket.js';
import { SessionNeedsYouRaiseInputV1Schema } from '../sessions/permissions/questionV1.js';
import { followsSavedApprovalDecisionV1, isApprovalRequiredByActionsSettings } from './actionApprovalPolicy.js';
import { SESSION_PERMISSION_MODES } from '../sessions/metadata/sessionPermissionModes.js';
import { SessionPermissionRespondActionDecisionV1Schema, SessionPermissionRespondRpcParamsV1Schema } from '../sessions/permissions/respondRpcParamsV1.js';
import { StructuredQuestionAnswersV1Schema } from '../tools/structuredQuestionAnswersV1.js';
import { SessionUpdatePostInputV1Schema, SessionUpdatePostOutputV1Schema } from '../sessions/relations/workerUpdateV1.js';
import { MachinesAgentsListInputSchema, MachinesAgentsListOutputSchema, MachineAcpInventoryDefinitionSchema } from '../capabilities/machineAgentInventory.js';
import { resolveAcpPlatformFitV1 } from '../acp/catalog/registry/acpPlatformFitV1.js';
import { installAcpRegistryAgentV1 } from '../acp/catalog/registry/installAcpRegistryAgentV1.js';
import { AgentsAcpBackendsInstallFromRegistryInputV1Schema } from '../acp/catalog/registry/registryInstallActionV1.js';
import { WorkflowEventsListInputV1Schema } from './specs/workflowEvents.js';
import { WorkspaceFilesSearchActionInputSchema } from './actionSpecs.js';
import { WorkspaceFilesReplacePreviewActionInputSchema, WorkspaceFilesReplaceActionInputSchema } from './actionSpecs.js';
import { HomeConnectInputSchema, HomeReconnectInputSchema, MachineAddCommandInputSchema, MachinePairingCreateInputSchema, MACHINE_ADD_SSH_ACTION_IDS, MACHINE_ADD_SSH_INPUT_SCHEMAS, MACHINE_PAGE_ACTION_IDS, MACHINE_PAGE_ACTION_INPUT_SCHEMAS, type MachineAddSshActionId, type MachinePageActionId } from './specs/machineConnection.js';
import { isMachineTerminalActionId, MACHINE_TERMINAL_ACTION_INPUT_SCHEMAS } from './specs/machineTerminal.js';
import { MachineAddLocalStartInputSchema } from './specs/machineConnection.js';
import { MachineManagedInstallationRespondInputSchema } from './specs/machineConnection.js';
import { MachineAccessActionIdSchema, machineAccessGrantSetRequiresUiConfirmation } from './specs/machine/access.js';
import { projectRequesterSessionCredentialDisclosure } from '../sessions/creation/sessionRequesterBootstrapV1.js';
import { MachineAccessClassV1Schema, MachineAccessGrantSetInputV1Schema, MachineAccessGrantsListResultV1Reader, readMachineAvailabilityDiagnosticV1 } from '../machines/machineAccessV1.js';
import { MachineWorkSummaryGetInputV1Schema } from '../machines/machineWorkSummaryV1.js';
import { MachineVitalsActionIdSchema, MACHINE_VITALS_ACTION_INPUT_SCHEMAS } from './specs/machineVitals.js';
import { LOCAL_HISTORY_ACTION } from './specs/localHistoryActionIdsV1.js';
import { prepareLocalHistoryChangeInput } from './executor/machine/localHistoryApproval.js';
import { MachineStorageActionIdSchema, MACHINE_STORAGE_ACTION_INPUT_SCHEMAS } from './specs/storage.js';
import { MachineProcessesActionIdSchema, MACHINE_PROCESSES_ACTION_INPUT_SCHEMAS } from './specs/machineProcesses.js';
import { MachineResourcesActionIdSchema, MACHINE_RESOURCES_ACTION_INPUT_SCHEMAS } from './specs/machineResources.js';
import { MachineAgentIsolationActionIdSchema } from './specs/machine/agentIsolation.js';
import { MachineAdminAccessActionIdSchema, MACHINE_ADMIN_ACCESS_ACTION_INPUT_SCHEMAS } from './specs/machine/adminAccess.js';
import { MachineGuardActionIdSchema, MACHINE_GUARD_ACTION_INPUT_SCHEMAS } from './specs/machineGuard.js';
import { NotificationsNotifyMeInputV1Schema } from '../account/notifications/notifyMeV1.js';
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1, ReportsBoardDigestEstimateResultV1Schema, ReportsBoardDigestInputV1Schema, ReportsBoardDigestResultV1Schema } from '../reports/reportDigestActionV1.js';
import { WorkflowWebhookInputV1Schema, WorkflowMachineCommandInputV1Schema } from '../workflows/stepActionsV1.js';
import { MachinesAgentsSignInStartInputSchema, MachinesAgentsSignInStatusInputSchema, MachinesAgentsSignInCancelInputSchema } from '../daemon/agentSignIn.js';
import { CREW_UPDATE_ACTION_ID_V1, isCrewActionIdV1 } from '../sessions/crews/crewActionIdsV1.js';
import type { CrewActionRequestV1 } from '../sessions/crews/crewActionsV1.js';
import { executeCrewActionV1 } from '../sessions/crews/executeCrewActionV1.js';
import { isRoleActionIdV1 } from '../prompts/roles/roleActionIdsV1.js';
import { MachinePresetActionIdV1Schema, MachinePresetActionInputSchemasV1 } from '../machines/managed/machinePresetActionsV1.js';
import { createRoleLeftOutFailureV1 } from '../prompts/roles/roleLeftOutV1.js';
import { projectAccountRoleActionRefusalV1, projectSessionRoleRpcFailureV1 } from '../prompts/roles/accountRoleActions.js';
import { isWorkBoardActionIdV1 } from '../boards/actionIdsV1.js';
import { WorkBoardActionInputSchemasV1 } from '../boards/actionsV1.js';
import { HOME_HUB_LAYOUT_ACTION_IDS, HomeHubLayoutUpdateInputSchema } from './specs/homeHub.js';
import { WidgetInstanceActionIdV1Schema, WidgetInstanceActionInputSchemasV1, WidgetSurfaceReadV1Schema, readWidgetActionSurfaceV1, readWidgetActionDestinationV1, readWidgetCatalogBoundSessionV1 } from '../widgets/actionsV1.js';
import { WIDGET_GROUP_ADD_ACTION_ID_V1, isWidgetAreaLayoutActionIdV1 } from '../widgets/instanceIdsV1.js';
import { WidgetAreaMutationErrorV1, nameWidgetActionViewsV1 } from '../widgets/widgetSurfaceArtifactV1.js';
import { executeWidgetInstanceActionV1, admitWidgetGroupConfigurationV1, admitWidgetInstanceConfigurationV1, admitWidgetInstanceSizeV1, isWidgetAdmissionUndecidableHereV1, readWidgetActionSurfacePortV1 } from '../widgets/executeWidgetInstanceActionV1.js';
import { getWidgetSizeFootprintV1, supportsWidgetGroupsV1, WIDGET_SIZE_ORDER_V1 } from '../widgets/widgetPresentationV1.js';
import { clientActionUnavailable } from './clientDispatchV1.js';
import { readLayoutNetworkSafetyV1, readWidgetNetworkSafetyV1 } from './executor/widgetNetworkApproval.js';
import { projectKnownAccountAuthorityRetirementReceipt, type AccountAuthorityRetirementReceipt } from './accountAuthorityRetirement.js';
import { SessionAuthoringOpenV1Schema } from '../plugins/ui/hostApiRequests.js';
import { WidgetDefinitionActionIdV1Schema } from '../widgets/definitionActionIdsV1.js';
import { readWidgetDefinitionActionAccountV1, readWidgetDefinitionActionSessionV1 } from '../widgets/definitionActionsV1.js';
import { admitWidgetActionSurfaceV1, readWidgetActionSurfaceAdmissionV1 } from '../widgets/widgetActionScopeV1.js';
import { setWidgetInputBindingsV1 } from '../widgets/widgetInstanceV1.js';
import { executeWidgetDefinitionActionV1 } from '../widgets/executeWidgetDefinitionActionV1.js';
import { WidgetLayoutFragmentActionIdV1Schema } from '../widgets/fragmentActionIdsV1.js';
import { readWidgetLayoutFragmentActionAccountV1 } from '../widgets/fragmentActionsV1.js';
import { executeWidgetLayoutFragmentActionV1 } from '../widgets/executeWidgetLayoutFragmentActionV1.js';
import { executeWidgetSnapshotPostV1 } from '../widgets/executeWidgetSnapshotPostV1.js';
import { readWidgetPageChangeV1, savesWidgetPageV1, widgetPageChangeNeedsReviewV1 } from '../widgets/widgetPageChangeV1.js';
import { prepareWidgetDefinitionPublicationV1, prepareWidgetGroupPublicationV1, prepareWidgetLayoutPublicationV1 } from '../widgets/widgetDefinitionPublicationV1.js';
import type { HomeHubLayoutActionId } from './specs/homeHub.js';
import { executeWorkBoardActionV1 } from '../boards/executeWorkBoardActionV1.js';
import { LaunchProfilePublishInputV1Schema } from '../launchProfiles/publishLaunchProfile.js';
import { isProfileActionIdV1, parseProfileActionRequestV1, PROFILE_ACTION_OUTPUT_SCHEMAS_V1, projectPublicLaunchProfileReadV1, savesOtherLaunchProfileApprovalV1 } from '../profiles/profileActionsV1.js';
import { PROFILE_CREATE_ACTION_ID_V1, PROFILE_READ_ACTION_ID_V1 } from '../profiles/profileActionIdsV1.js';
import { isMcpServerActionIdV1 } from '../mcp/servers/serverActionIdsV1.js';
import { isProviderActionIdV1, parseProviderActionRequestV1 } from '../providers/providerActionsV1.js';
import { isRemoteHostActionIdV1, REMOTE_HOST_ACTION_OUTPUT_SCHEMAS_V1, type RemoteHostActionRequestV1 } from '../remoteHosts/remoteHostActionsV1.js';
import { isHomeRuntimeActionIdV1, HOME_RUNTIME_ACTION_OUTPUT_SCHEMAS_V1, type HomeRuntimeActionRequestV1, type HomeRuntimeRestartInputV1 } from '../home/runtime/actionsV1.js';
import { isAccountLifecycleActionId, ACCOUNT_LIFECYCLE_ACTION_INPUT_SCHEMAS, ACCOUNT_LIFECYCLE_ACTION_OUTPUT_SCHEMAS } from './accountLifecycleActionFamily.js';
import { executeHomeRuntimeRestart } from './executor/homeRuntimeRestart.js';
import {
  DaemonAgentInstallStartRequestSchema,
  DaemonAgentInstallReadRequestSchema,
  DaemonAgentInstallCancelRequestSchema,
} from '../daemon/agentInstallJobs.js';
import {
  AgentsAcpBackendsDeleteInputV1Schema,
  AgentsAcpBackendsDeleteOutputV1Schema,
  AgentsAcpBackendsGetInputV1Schema,
  AgentsAcpBackendsGetOutputV1Schema,
  AgentsAcpBackendsUpsertInputV1Schema,
  AgentsAcpBackendsUpsertOutputV1Schema,
  applyAcpBackendDeleteV1,
  applyAcpBackendUpsertV1,
} from '../acp/catalog/catalogMutationsV1.js';
import { SCM_WALKTHROUGH_QUESTION_META_KEY_V1, SESSION_TOOL_ANSWER_DELIVERY_KIND } from '../sessions/messages/sessionMessageMeta.js';
import { isSessionReadStateActionIdV1, SESSION_READ_STATE_ACTION_INPUT_SCHEMAS_V1 } from '../sessions/readState/actions.js';
import {
  resolveSessionAttentionStandingRequest,
  SessionAttentionSetInputV1Schema,
  SessionAttentionSetResultV1Schema,
} from '../sessions/organization/attentionAction.js';
import {
  resolveActionCurrentSessionScopeFailure,
  resolveActionSessionListAccessFailure,
  resolveOtherPersonSessionScopeFailure,
  resolveVoiceConversationListSessionScopeFailure,
} from './executor/sessionListAccess.js';
import { resolveActionWorkflowSessionScopeV1 } from './executor/workflowSessionScope.js';
import { parseSessionFollowActionResponse } from '../sessions/follow/actionTransport.js';
import {
  ActionCatalogUnavailableError,
  findActionInputFieldHint,
  filterResolvedActionOptions,
  getActionSpecForCatalogSurface,
  pageResolvedStringActionOptions,
  projectActionDefinitionForExternalDiscovery,
  readHostActionDiscoveryDefinition,
  resolveActionCatalogSearchPurpose,
  resolveActionCatalogSurfaceProjection,
  searchActionDiscoveryDefinitionsForSurface,
  serializeActionFieldOptions,
} from './actionCatalog.js';
import { isActionOutputSchemaPath, projectActionSpecSchemaSections } from './actionSpecSections.js';
import { parseInputTypeOptionsSourceId } from '../inputs/inputTypes.js';
import { readInputFieldOptionsSourceId } from '../inputs/inputTypeRuntime.js';
import { MACHINE_PRESET_PREPARE_ACTION_ID_V1 } from '../machines/managed/machinePresetActionIdsV1.js';
import { readUnattendedPresetPreparationEvidenceV1 } from './managedPresetPreparationApproval.js';
import { isOwnUiInvocation, isSharedRequesterActionV1, isSignedCliMachineGrantReviewInvocationV1, readActionApprovalDeciderRequirement, readApprovalInputSafetyV1, readReviewAnswerRunUpdateV1, readSideChatUiApprovalRoute, readExternalActionRequesterPolicy, readWorkflowTokenApprovalSurface, resolveActionApprovalRouting, type ActionApprovalPolicyScopeV1, type ActionApprovalRoutingDecision } from './actionApprovalPolicy.js';
import { readActionCallerLedSubtreeSessionIds } from './executor/sessionLedSubtree.js';
import { resolveApprovalRequestApproveAdmission, readPluginInstallApprovalPendingReview, type PluginInstallApprovalPendingReview } from './actionApprovalPresentation.js';
import { resolveRequestedSessionModeId } from './sessionModeIds.js';
import {
  findSpawnConfigOptionAliasConflicts,
  mergeSpawnConfigOptionAliases,
} from './sessionSpawnConfigOptions.js';
import { EXECUTION_RUN_ACTION_PERMISSION_MODES } from './executionRunActionPermissionMode.js';
import { parseAgentPermissionIntentV1Alias } from '../runtime/permissionIntentV1.js';
import type { AcpConfigOptionOverridesV1 } from '../sessions/metadata/metadataOverridesV1.js';
import { normalizeConnectedServiceSelectionInput } from '../connect/normalizeConnectedServiceSelectionInput.js';
import {
  isActionEnabledByActionsSettings,
  projectEffectiveEnvironmentApprovalScopeV1,
  type ActionsSettingsV1,
} from './actionSettings.js';
import type { ActionDefinitionSummaryV1 } from './actionDefinitionV1.js';
import { projectSessionAllowedOutcome } from './executor/sessionAllowedOutcome.js';
import { AgentInventoryProbeInputSchema, DetachedExecutionRunSendInputSchema, ExecutionRunPermissionRespondInputSchema, SessionListActionInputV1Schema, SessionModelSetInputSchema, SessionSendMessageInputSchema, SessionTargetsResolveInputV1Schema, evaluateApiTokenActionDiscoveryV1, findActionSpec, getActionSpec, requiresRequesterAppReview, resolveActionExecutionPlacementForInput, listActionSpecs, isActionSpecSurfacedOn, isPluginActionCallerPolicySatisfied, type ActionRequiredAuthority, type ActionSpec, type PublicActionResultById } from './actionSpecs.js';
import {
  SESSION_LIST_AWARENESS_UNSUPPORTED_ERROR_CODE,
  SESSION_LIST_AWARENESS_VIEW_V1,
  SESSION_LIST_QUERY_UPDATE_REQUIRED_ERROR_CODE,
  SessionListViewV1Schema,
  parseSessionAwarenessListResultV1,
  parseSessionListQueryActionResultV1,
} from '../sessions/awareness/action.js';
import { SessionListQueryV1Schema } from '../sessions/listing/query.js';
import { SessionManagerSetActionInputV1Schema, SessionManagerSetResultV1Schema } from '../sessions/follow/sessionManagerV1.js';
import { SessionAwarenessProjectionV1Schema } from '../sessions/awareness/projectionV1.js';
import {
  resolveActionSurfaceAvailability,
  type ActionSurfaceAvailability,
} from './actionSurfaceAvailability.js';
import { isBuiltInActionId, isComputerVoiceShareActionId, isPluginDevLoopActionIdV1, isRuntimeActionIdV1, isSessionAccessActionId, isSessionListActionId, SESSION_SPAWN_NEW_ACTION_ID_V1, SUBAGENTS_DELEGATE_START_ACTION_ID_V1, SUBAGENTS_PLAN_START_ACTION_ID_V1, ActionIdSchema, type ActionId, WorkflowActionIdV1Schema } from './actionIds.js';
import { WorkflowActionInputSchemasV1, WorkflowActionOutputSchemasV1, WorkflowDefinitionGetResultV1Schema, type WorkflowRunGetResultV1 } from '../workflows/actionsV1.js';
import { executeWorkflowExperimentV1, isWorkflowVisitorPhaseV1, workflowExperimentCandidateBlocks, WorkflowExperimentInputV1Schema } from '../workflows/workflowExperimentV1.js';
import { executeWorkflowVisitorPhaseV1 } from '../workflows/workflowVisitorReleaseV1.js';
import { PULL_REQUEST_REVIEW_TRIAGE_ACTION_IDS, WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1 } from '../workflows/workflowEffectActionIdsV1.js';
import { readActionWorkflowInvocationContextV1 } from './executor/workflowSessionScope.js';
import { readWorkflowInvocationMembersV1 } from '../workflows/workflowInvocationMembersV1.js';
import { executeWorkflowDiscussionRoundProjectV1 } from './executor/workflowDiscussionRound.js';
import { ArtifactAccessActionIdV1Schema, ArtifactAccessActionInputSchemasV1, ArtifactAccessActionOutputSchemasV1, canDeleteArtifactV1 } from '../artifacts/artifactAccessV1.js';
import { readNonPersonAcceptanceActorV1 } from '../todos/todoSessionLinkV1.js';
import { ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1, ArtifactActionIdV1Schema, ArtifactActionInputSchemasV1, ArtifactActionOutputSchemasV1, ArtifactDeleteInputV1Schema } from '../artifacts/artifactActionsV1.js';
import { SocialScheduledPostActionIdV1Schema, SocialScheduledPostActionOutputSchemasV1 } from '../growth/socialScheduledPostActionsV1.js';
import { SOCIAL_SCHEDULED_POST_ACTION_V1 } from '../growth/actionIdsSocialPostsV1.js';
import { BotTemplateActionIdV1Schema, BotTemplateActionOutputSchemasV1,
  BotTemplateInstantiateAgentAuthoringInputV1Schema } from '../bots/templates/botTemplateActionSchemasV1.js';
import { executeDocReadV1, executeDocDiscussionWriteV1, executeDocEditDecisionV1,
  prepareDocEditProposalInputV1 } from './executor/docCollaborationActions.js';
import { getArtifactKindPolicyV1, isAddressedArtifactReadAllowedV1 } from '../artifacts/artifactSharingV1.js';
import { readProjectedExternalActionHttpFailureV1 } from './externalActionHttpError.js';
import { WorkflowActionFailureV1Schema } from '../workflows/workflowProgressV1.js';
import type { ActionUiPlacement } from './actionUiPlacements.js';
import type { MemorySearchQueryV1, MemorySearchResultV1 } from '../memory/memorySearch.js';
import type { MemoryWindowV1 } from '../memory/memoryWindow.js';
import type { SearchSettingsSetInputSchema } from './specs/memory.js';
import { SearchConversationsInputV1Schema } from './actionSpecs.js';
import { resolveSubagentLaunchStructuredSend } from '../messages/structured/subagentLaunchV1.js';
import { resolveSubagentCommandStructuredSend } from '../messages/structured/subagentCommandV1.js';
import { ParticipantRecipientRoutingIdentityV1Schema } from '../messages/structured/participantMessageV1.js';
import { refuseExecutionRunSendV1 } from './actionRefusalDiagnostic.js';
import { APPROVAL_REQUESTER_NOT_ASKABLE_MESSAGE_V1, ApprovalExecutionOriginV1Schema, StoredApprovalRequestSchema, classifySignedProviderSecretBindV1, isHistoricalPublishApprovalRequestV2, isSessionDiscussionApprovalPublicationV1, classifyOwnEncryptedApprovalKeyEvidenceV1, readApprovalRequesterDecisionV1, admitApprovalRequesterDecisionV1, admitApprovalRequesterReplayV1, resolveApprovalRequesterConfirmationV1, type ApprovalRequest, type ApprovalRequestV1, type ApprovalRequestV2 } from '../approvals/approvalRequestV1.js';
import { projectApprovalExecutionFailureV2 } from '../approvals/approvalExecutionFailure.js';
import { canClaimOpenApprovalRequestV2, canReplayApprovalResultDeliveryV1, canSendApprovalResultAgainV1, isApprovalResultRouteRefusalV1, isApprovalResultRouteUnavailableV1, reopenRefusedApprovalRequestV2, resolveApprovalRequestExecutionInput, settleApprovalRequestReplayInputs } from '../approvals/approvalRequestTransition.js';
import { isMachineRequestReachabilityFailureV1 } from '../machines/machineReachabilityV1.js';
import { ProviderConnectionIdSchema } from '../providers/ids.js';
import { BackendTargetKeySchema } from '../backends/targets/backendTargetRef.js';
import { BackendTargetKeyV2Schema, buildBackendTargetKeyV2, parseBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import type { SessionRollbackTarget } from '../sessions/rollback.js';
import { isSealedLimitedTokenReviewBindingV1, requiresReviewWorkflowCompositionV1, ReviewEngineReviewerSelectionV1Schema, type ReviewReviewerSelectionInputV1, type ReviewStartInput } from '../reviews/reviewStart.js';
import { ReviewWalkthroughInputSchema, ReviewWalkthroughRequestSchema, ReviewExplainFindingsInputSchema, ReviewExplainFindingsRequestSchema, ReviewExplainFindingsRefinementSchema } from '../reviews/reviewNarration.js';
import { resolveReviewNarratorPolicy, SAVED_REVIEW_DECODER_INVENTORY_OPTIONS } from '../reviews/reviewEngines.js';
import type { ReviewEnginesListInputSchema } from './specs/reviews.js';
import {
  ReviewCommentActionIdV1Schema,
  ReviewCommentListActionRequestV1Schema,
  ReviewCommentListResponseV1Schema,
  type ReviewCommentListResponseV1,
  type ReviewCommentActionIdV1,
} from '../reviews/comments/actions.js';
import {
  PluginPermissionGrantActionIdV1Schema,
  PluginPermissionGrantActionInputSchemasV1,
} from '../plugins/permissions/actions.js';
import {
  PluginWebhookActionIdV1Schema,
  PluginWebhookActionInputSchemasV1,
} from '../plugins/webhooks/endpointV1.js';
import {
  AutomationConversationActionIdV1Schema,
  AutomationConversationActionInputSchemasV1,
  AutomationEventActionIdV1Schema,
  AutomationEventActionInputSchemasV1,
} from '../automations/automationActionSpecsV1.js';
import { SessionBoardActionIdV1Schema } from '../sessions/board/actionIds.js';
import { DiscussionActionIdV1Schema, isDiscussionActionIdV1, isDiscussionInviteActionIdV1 } from '../discussions/actionIds.js';
import { DISCUSSION_ACTION_INPUT_SCHEMAS_V1, DiscussionInviteInputV1Schema, DiscussionReplyInputV1Schema,
  DiscussionParticipantRemoveInputV1Schema, DiscussionDetailsResultV1Schema } from '../discussions/actions.js';
import { DiscussionInitialParticipantsV1Schema, DiscussionPreparedInviteResponseV1Schema, DiscussionRemoveParticipantResponseV1Schema, DiscussionParticipantsListResponseV1Schema,
  type DiscussionOwnedSessionV1 } from '../discussions/participants.js';
import { isDiscussionCrewParticipantLaunch, matchesDiscussionParticipantLaunchReservationV1, modelParticipantLaunchesEqual,
  projectDiscussionModelParticipantLaunchV1, type DiscussionModelParticipantLaunchV1, type DiscussionCrewParticipantLaunchV1 } from '../discussions/modelParticipantLaunch.js';
import { DISCUSSION_SECOND_OPINION_START_ACTION_ID_V1 } from '../discussions/idsV1.js';
import { executeDiscussionSecondOpinionV1 } from './executor/discussionSecondOpinion.js';
import { DiscussionSecondOpinionStartInputV1Schema, DiscussionSecondOpinionStartResultV1Schema } from '../discussions/secondOpinionActions.js';
import {
  SESSION_BOARD_ACTION_INPUT_SCHEMAS_V1,
  SessionBoardItemUpsertInputV1Schema,
  materializeSessionBoardWidgetCreationFootprintV1,
  sessionBoardActionUsesLayoutV1,
  parseSessionBoardActionPortResultV1,
} from '../sessions/board/actions.js';
import { CurrentSessionPresentationActionInputV1Schema } from '../sessions/presentation/currentSessionPresentationV1.js';
import { readSessionVisualAdmissionV1 } from './executor/sessionVisualAdmission.js';
import {
  MachinePoolActionIdV1Schema,
  MachinePoolActionInputSchemasV1,
} from '../machines/pools/actionsV1.js';
import { ProjectWorkerActionIdV1Schema, ProjectWorkerActionInputSchemasV1, ProjectWorkerCopyInspectResultV1Schema } from './specs/projectWorkers.js';
import { MachinePoolResolveInputV1Schema, MachinePoolViewV1Schema } from '../machines/pools/v1.js';
import { resolveMachinePoolWorkerCandidateV1 } from '../machines/pools/machinePoolWorkerPlacement.js';
import { EphemeralRunnerActionIdV1Schema } from '../ephemeralRunner/actionIdsV1.js';
import { EphemeralRunnerActionInputSchemasV1 } from '../ephemeralRunner/actionsV1.js';
import { isSupporterHomeActionIdV1 } from './actionIds.js';
import { isHomeDomainActionIdV1 } from './homeDomainActionFamily.js';
import { isPluginCollectionSharingActionIdV1 } from '../plugins/data/collectionSharingActionIdsV1.js';
import type { PluginCollectionSharingActionRequestV1 } from '../plugins/data/collectionSharingActionsV1.js';
import { PluginCollectionSharingClientErrorV1 } from '../plugins/data/collectionSharingClientErrorV1.js';
import { isTeamMembershipHistoryActionIdV1, TeamMembershipHistoryInputV1Schema } from '../teams/membershipHistoryPreparationV1.js';
import { ScopeActionIdSchema, readFileEditorApprovalReview } from './scopeActionFamily.js';
import { isFileEditorMutationActionId } from './scopeActionIdsV1.js';
import { DiagnosticsActionIdSchema } from './diagnosticsActionFamily.js';
import { CONNECTED_SERVICE_CONFIGURATION_ACTION_INPUT_SCHEMAS_V1, ConnectedServiceConfigurationActionIdV1Schema } from '../connect/configurationActionsV1.js';
import { isSettingsDeclarationActionIdV1 } from './settingsDeclarationActionFamily.js';
import { isActionPolicyActionId } from './actionPolicyActionFamily.js';
import { isVoiceConversationActionId, isVoiceDictationActionId } from './voiceConversationActionFamily.js';
import { isAppShellActionId, readNoticeInboxAccountIdV1 } from './appShellActionFamily.js';
import { isScreenCaptureActionId } from './screenCaptureActionIds.js';
import { isNotificationConfigurationActionId } from './notificationConfigurationActionFamily.js';
import { BugReportSubmitInputSchema } from './specs/bugReport.js';
import { isAppUpdateActionId } from './appUpdateActionFamily.js';
import { isThemeActionId } from './themeActionIdsV1.js';
import type { ThemeActionRequest } from './themeActionFamily.js';
import { isUpdatesActionId } from './updatesActionFamily.js';
import { ClipboardWriteInputSchema } from './clipboardActionFamily.js';
import { AutomationOccurrenceActionIdSchema, AutomationOccurrenceInputSchemas } from '../automations/occurrenceActions.js';
import { ExternalUrlOpenInputSchema } from './externalLinkActionFamily.js';
import { FileSaveInputSchema } from './fileSaveActionFamily.js';
import { executeFileSave } from './executor/fileSave.js';
import { executeDeploymentAction, executeEnvironmentMaintenance, maintenanceChildRole, maintenanceReviewedChildren, prepareEnvironmentMaintenance } from './executor/deploymentAction.js';
import { readDeploySuggestionCatalogV1 } from './executor/deploySuggestions.js';
import { DEPLOYMENT_SUGGESTIONS_CATALOG_ACTION_ID_V1, DEPLOYMENT_SUGGESTIONS_CHECK_ACTION_ID_V1, DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1, isDeploymentBrokerCredentialActionIdV1 } from '../deployments/deploymentActionIdsV1.js';
import { checkDeploySuggestionV1 } from '../deployments/suggestions/deploySuggestionsV1.js';
import { isInternalActionId, isWorkflowStepOnlyActionIdV1 } from './pluginActionSurface.js';
import {
  ManagedSessionHookActionInputV1Schema,
  PluginSessionHookInstallActionInputV1Schema,
  PluginSessionHookInstallProposalInputV1Schema,
  PluginSessionHookInstallationMutationActionInputV1Schema,
  PluginSessionHookStatusActionInputV1Schema,
} from '../sessions/external/hookManagementV1.js';
import {
  PluginAccountDataEraseActionInputV1Schema,
} from '../plugins/data/accountEraseV1.js';
import {
  AccountSessionsSignOutEverywhereActionInputV1Schema,
} from '../auth/accountSessions.js';
import {
  AccountApiTokensCreateActionInputV1Schema,
  AccountApiTokensListActionInputV1Schema,
  AccountApiTokensRevokeActionInputV1Schema,
  AccountApiTokensUpdateActionInputV1Schema,
  AccountApiTokensRevokeAllActionInputV1Schema,
} from '../auth/accountApiTokens.js';
import {
  AccountEmailChangeRequestV1Schema,
  AccountPasswordChangeRequestV1Schema,
  AccountPasswordEnrollRequestV1Schema,
  AccountPasswordRemoveRequestV1Schema,
  AccountSecurityGetRequestV1Schema,
} from '../auth/accountSecurity.js';
import { PluginSettingsAdministrationActionIdV1Schema, PluginSettingsAdministrationActionInputSchemasV1 } from '../plugins/settingsAdministration.js';
import {
  formatQualifiedPluginActionId,
  parseQualifiedPluginActionId,
  type QualifiedPluginActionId,
} from '../plugins/actions/invocation.js';
import { PluginSessionInputAttachmentsV1Schema, PluginSessionInputSourceV1Schema, PluginSessionUserTextAuthoredFieldSchemasV1, SessionInputSourceSessionV1Schema, SessionInputAdmissionResultV1Schema, type SessionInputAdmissionResultV1, buildTrustedHostSessionInputAdmissionV1, derivePluginSessionInputLocalIdV1, deriveWorkflowSessionInputLocalIdV2 } from '../sessions/messages/sessionInputAdmission.js';
import { DEFAULT_PENDING_REQUESTED_ACTION_V1, PendingRequestedActionV1Schema, SessionPendingActionSetInputV1Schema, PendingResetStartSetInputV1Schema, PendingResetStartCancelInputV1Schema } from '../sessions/pending/pendingRequestedActionV1.js';
import { PendingLocalIdSchema } from '../sessions/pending/pendingLocalId.js';
import {
  SessionPermissionRemoteGrantRevokeInputV1Schema,
  SessionPermissionRemoteGrantsListInputV1Schema,
  SessionPermissionRemotePendingListInputV1Schema,
  SessionPermissionRemotePendingListOutputV1Schema,
  SessionPermissionRemoteRespondInputV1Schema,
  SessionUserActionRemoteAnswerInputV1Schema,
} from '../sessions/permissions/v1.js';
import type {
  SubagentRefInputV1,
  SubagentStatusV1,
  SubagentLifecycleDetailV1,
} from '../sessions/subagents/subagentRefV1.js';
import type {
  SessionHandoffAbortRequest,
  SessionHandoffCommitRequest,
  SessionHandoffPrepareTargetResultGetRequest,
  SessionHandoffPrepareTargetRequest,
  SessionHandoffPrepareTargetResumeRequest,
  SessionHandoffStatusGetRequest,
} from '../sessions/control/handoff/handoffSchemas.js';
import {
  WorkspaceSyncConflictResolveActionInputV1Schema,
  WorkspaceSyncConflictsListActionInputV1Schema,
  WorkspaceSyncConflictInspectActionInputV1Schema,
  WorkspaceSyncRelationshipsListActionInputV1Schema,
  WorkspaceSyncRelationshipCreateActionInputV1Schema,
  WorkspaceSyncRelationshipDisableActionInputV1Schema,
  WorkspaceSyncRelationshipEnableActionInputV1Schema,
  WorkspaceSyncRelationshipFlushActionInputV1Schema,
  WorkspaceSyncRelationshipTerminateActionInputV1Schema,
  type HandoffWorkspaceActionV1,
} from '../sessions/control/handoff/workspaceSyncSchemas.js';
import {
  HandoffTargetReplacementApprovalV1Schema,
  sameHandoffTargetReplacementApproval,
  type HandoffTargetReplacementApprovalV1,
} from '../sessions/control/handoff/handoffTargetReplacementApprovalV1.js';
import type { SessionContinueWithReplayRpcParams } from '../sessions/continueWithReplay.js';
import { SessionForkRpcParamsSchema } from '../sessions/fork.js';
import { readRpcErrorCode } from '../rpc/errors.js';
import {
  admitSessionSpawnNewTargetedAuthoringInputV2,
  SessionSpawnNewInputV2Schema,
  SessionSpawnNewMachineActionInputV2Schema,
  SessionSpawnNewHomeAuthoringInputV2Schema,
  SessionSpawnNewActionAgentAuthoringInputV2Schema,
  admitSessionSpawnNewActionInputV2,
  projectSessionSpawnNewActionInputV2,
  projectSessionSpawnHomeV2,
  type SessionSpawnNewActionAuthoringInputV2,
  type SessionSpawnNewActionInputV2,
  type SessionSpawnNewInputV2,
} from '../sessions/creation/sessionSpawnNewInputV2.js';
import { sessionProjectFilesOpenChildrenV1 } from '../sessions/creation/sessionProjectFilesOpenV1.js';
import {
  admitActionAgentStartV1, isAgentStartActionV1, isAgentStartActionInvocationV1, requiresActionAgentStartDepthV1, resolveActionAgentStartRequestsV1, openPersonSessionStartV1, openSessionStartPresetV1, openStartRoleV1, hasConflictingCrewSessionStartV1, createCrewStartDocumentPortsV1, isCallerEngineV1, captureRowPresetSecretBindingsV1, prepareSessionStartActionInvocationV1, readSessionStartPresetV1,
  resolveWorkflowAgentDefaultV1, resolveActionAgentStartContextV1, resolveRunStartModelAndConfig, stampAgentStartSelectionV1, limitAgentStartToCallerV1, projectAgentStartSelectionV1, readAdmittedAgentStartV1, isTeamPresetStartDecidedByRequesterV1,
  admitActionAgentMachineReachV1, resolveActionAgentMachineReachTargetV1, isSourceAdmittedForwardedRootV1,
} from './executor/agentStartAdmission.js';
import { readActionNamedMachinesV1, readCrewRunRowSelectorV1, readAgentMachineDriveActionV1, startsOrDrivesMachineV1 } from './agentStartActions.js';
import {
  SessionCreationDirectoryApprovalV1Schema,
  type SessionCreationDirectoryApprovalV1,
  projectSessionCreationTargetPreparationRpcFailureV1,
} from '../sessions/creation/sessionCreationTargetPreparationV1.js';
import { ExecutionRunSendRequestSchema } from '../execution/runs/index.js';
import { ExecutionRunCancelTurnRequestSchema } from '../execution/runs/cancelTurn.js';
import { refuseSharedSessionRunStartV1, readExecutionRunStartRunCreation, ExecutionRunStartResponseSchema, ExecutionRunWaitResultSchema, ExecutionRunGetResponseSchema, withExecutionRunStartFailureDetails } from '../execution/runs/responseSchemas.js';
import { ExecutionRunWaitConditionSchema } from '../execution/runs/waitForTerminal.js';
import type {
  CheckpointCodeRollbackRequest,
  CheckpointCodeRollbackActionRequest,
  CheckpointCodeRollbackResult,
} from '../sessions/control/rollback/checkpointCodeRollback.js';
import { resolveActionBackendTargetSelection } from './resolveActionBackendTargetSelection.js';
import { ActionApprovalRequestCreatedResultSchema, ActionOperationAcceptedResultSchema, ActionOperationCredentialUseV1Schema, type ActionOperationCredentialUseV1 } from './actionExecutionResult.js';
import { dispatchRuntimeAction } from './executor/dispatch.js';
import type { LockedArtifactDocumentV1 } from '../artifacts/artifactCollaborationActionsV1.js';
import type { RuntimeActionExecute } from './executor/types.js';
import { BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1, isBrowserNavigationActionId } from './actionIdsBrowser.js';
import type { SessionConnectedServiceAuthSwitchRpcParams } from '../connect/sessionConnectedServiceAuthSwitch.js';

import type { ActionExecuteResult, AdmittedClientActionContext, ActionExecutorContext, ActionExecutorDeps, ActionSessionAddress, ActionPreparedInvocation, ActionPrepareResult, HostReviewedChildrenPlanV1, HostReviewedChildrenPreparationV1 } from './executor/types.js';
export type {
  HostReviewedChildPortV1,
  HostReviewedChildInvocationV1,
  HostReviewedChildrenPlanV1,
  HostReviewedChildrenPreparationV1,
  ActionApprovedOperationAdmissionV1,
  ActionAutomationRunCaller,
  ActionCaller,
  ActionExecuteResult,
  AdmittedClientActionContext,
  ActionExecutorContext,
  ActionExecutorDeps,
  ActionSessionAddress,
  ActionSessionReferenceResolution,
  ActionPreparedInvocation,
  ActionPrepareResult,
  ActionPluginCaller,
  ApprovalQueueListItemV1,
  ApprovalQueueListResultV1,
  ApprovalQueueQueryPlanV1,
  ScmActionExecute,
  ScmActionId,
  WorkflowActionExecute,
  WorkflowActionExecuteArgs,
} from './executor/types.js';

// Symbol-keyed so the daemon's admission stays local to the replay and its reviewed children.
const verifiedDaemonReplayHome = Symbol('verifiedDaemonReplayHome');
const admittedUsageReadChild = Symbol('admittedUsageReadChild');
const secondOpinionChildApproval = Symbol('secondOpinionChildApproval');
type SecondOpinionChildContext = ActionExecutorContext & {
  [secondOpinionChildApproval]?: Readonly<{ actionId: ActionId; sourceId: string }>;
};
function voiceTeamCatalogFailureDetails(teamCatalogFailureCause: import('./actionExecutionResult.js').ActionFailureCauseV1 | undefined) {
  return teamCatalogFailureCause ? { teamCatalogReason: 'unavailable', teamCatalogFailureCause } as const : {};
}
type UsageReadChildContext = ActionExecutorContext & { [admittedUsageReadChild]?: Readonly<{
  actionId: Parameters<UsageActionReadChild>[0]; input: unknown; target: ActionExecutorContext['externalActionTarget'];
}> };
type DaemonReplayContext = ActionExecutorContext & Readonly<{
  [verifiedDaemonReplayHome]?: string;
}>;

export function readVerifiedDaemonReplayHome(context: DaemonReplayContext | undefined): string | undefined {
  return context?.[verifiedDaemonReplayHome];
}

type ActionExecuteFailure = Extract<ActionExecuteResult, Readonly<{ ok: false }>>;

export { projectSpokenSpawnModelChoices } from '../inputs/inputOptions.js';

/** Resolve Voice authoring once, before either spawn transport projects the exact recipe. */
export async function prepareVoiceNamedModelSpawn(
  input: SessionSpawnNewActionAuthoringInputV2,
  spokenModelName: string,
  context: ActionExecutorContext,
  prepare: ((input: SessionSpawnNewActionAuthoringInputV2, context: ActionExecutorContext) => ReturnType<typeof prepareSessionStartActionInvocationV1>) | undefined,
  resolveOptions: (input: z.infer<typeof ActionOptionsResolveInputSchema>, context: ActionExecutorContext) => Promise<ActionExecuteResult>,
): Promise<ActionExecuteFailure | Readonly<{ ok: true; input: SessionSpawnNewActionAuthoringInputV2; context: ActionExecutorContext }>> {
  if (context.surface !== 'voice' || input.modelSelection !== undefined || input.modelSelectionInput !== undefined
    || input.configuration?.model.value != null) {
    return { ok: false, errorCode: 'invalid_parameters', error: 'Pass a spoken model name only in Voice, without another model selection.' };
  }
  const prepared = await prepare?.(input, context);
  if (prepared) context = prepared.context;
  const { spokenModelName: _spokenModelName, ...authoring } = input;
  const spawn = prepared?.input ?? authoring;
  const choice = await resolveOptions({
    actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
    fieldPath: 'modelSelection',
    draftInput: {
      agentTarget: spawn.agentTarget,
      executionTarget: spawn.executionTarget,
      directory: spawn.directory,
      profileId: spawn.profileId,
      connectedServices: spawn.connectedServices,
    },
  }, context);
  if (!choice.ok) return choice;
  const { options: candidates, teamCatalogFailureCause } = ActionOptionsResolveResultSchema.parse(choice.result);
  const matches = matchSpokenSpawnModelOptions(candidates, spokenModelName);
  const [candidate] = matches;
  if (!candidate) {
    return { ok: false, errorCode: 'provider_model_not_found', error: 'The named model could not be resolved.',
      details: { candidates, ...voiceTeamCatalogFailureDetails(teamCatalogFailureCause) } };
  }
  if (matches.length !== 1) {
    return { ok: false, errorCode: 'provider_model_ambiguous', error: 'Choose one model from the matching options.',
      details: { candidates } };
  }
  const value = candidate.value;
  const ref = typeof value === 'string' && spawn.agentTarget
    ? { agentTargetKey: buildBackendTargetKeyV2(spawn.agentTarget), providerConnectionId: null, modelId: value }
    : value;
  const updatedAt = Date.now();
  const structured = SessionModelSelectionV2Schema.safeParse({ v: 2, ref, updatedAt });
  const selection = structured.success ? structured : SessionModelSelectionV1Schema.safeParse({ v: 1, ref, updatedAt });
  if (!selection.success) {
    return { ok: false, errorCode: 'provider_model_not_found', error: 'The matched model cannot be selected.', details: { candidates } };
  }
  return { ok: true, input: { ...spawn, modelSelection: selection.data }, context };
}

function redactMemoryActionInput(actionId: string, input: unknown): unknown {
  const request = readRecord(input);
  return isMemoryWriteActionV1(actionId) && typeof request.text === 'string'
    ? { ...request, text: redactBugReportSensitiveText(request.text),
      ...(actionId === 'memory.decision.save' && typeof request.reason === 'string'
        ? { reason: redactBugReportSensitiveText(request.reason) } : {}) } : input;
}

function resolveBoundActionInputSchema(spec: ActionSpec, boundInputSchema: unknown) {
  // Only install proposals have a bound input that the Machine replaces during approval preparation.
  return spec.id === PLUGIN_SESSION_HOOK_INSTALL_ACTION_ID_V1 && boundInputSchema === PluginSessionHookInstallProposalInputV1Schema
    ? PluginSessionHookInstallProposalInputV1Schema : spec.inputSchema;
}

/** Removing a reference placement preserves its definition; groups have no single instance. */
function widgetRemovalDeletesStoredContent(instance: ReturnType<typeof WidgetInstanceV1Schema.parse> | undefined): boolean {
  return !instance || instance.definition.kind === 'inline';
}

export function readNativeServiceStartApproval(actionId: string, actionArgs: unknown, preview: unknown) {
  const { hostReviewedChildren, hostReviewedContent, serviceStartReview } = readRecord(preview);
  const start = actionId === LOCAL_SERVICE_RESTART_MANAGED_ACTION_ID_V1
    ? readHostReviewedChildrenPlanV1(hostReviewedChildren)?.children.find(child =>
      child.action === LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1 && child.role === PROJECT_SERVICE_RESTART_START_ROLE)
    : undefined;
  const direct = actionId === LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1 && readRecord(actionArgs).declaration !== undefined;
  if (!direct && !start) return null;
  const review = LocalServiceStartApprovalReviewV1Schema.safeParse(start
    ? readRecord(hostReviewedContent).serviceStartReview : serviceStartReview);
  if (!review.success || !sameStrictJsonValue(review.data.request, start ? start.input : actionArgs)) {
    return { ok: false as const, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' };
  }
  return { ok: true as const, review: review.data };
}

function projectPresentUserApprovalDecision(context: ActionExecutorContext, decidingAccountId?: string) {
  if (resolveHostStampedAuthority(context) !== 'present_user') return undefined;
  return {
    authority: 'present_user' as const,
    ...(context.surface === 'voice' && isPresentUserHostInvocation(context) ? { decidedVia: 'voice' as const } : {}),
    ...(decidingAccountId ? { decidingAccountId } : {}),
  };
}

function canDecideRequesterAppSessionApproval(request: StoredApprovalRequestV2, context: ActionExecutorContext): boolean {
  return context.surface === 'ui' && isPresentUserHostInvocation(context)
    && context.runtimeAccountId === request.executionOriginV1.accountId
    && context.serverIdentityId === request.executionOriginV1.serverIdentityId;
}

function projectRequesterApprovalDecision(request: Pick<StoredApprovalRequestV2, 'requesterConfirmation'>, context: ActionExecutorContext) {
  const requester = request.requesterConfirmation && context.requesterApprovalDecision;
  return requester ? { authority: 'present_user' as const, decidingAccountId: requester.actor.accountId,
    ...(requester.decisionSource === 'voice' ? { decidedVia: 'voice' as const } : {}) } : undefined;
}

/** The requester disclosure the person just confirmed travels with the confirmation; nothing downstream recomputes it. */
export function readConfirmedRequesterDisclosureV1(preview: unknown) {
  const disclosure = readRecord(readRecord(preview).requesterCredentialDisclosure);
  const custodianAccountId = readNonEmptyString(readRecord(disclosure.custodian).accountId);
  const effectiveAccessClass = MachineAccessClassV1Schema.safeParse(disclosure.effectiveAccessClass);
  return custodianAccountId && effectiveAccessClass.success
    ? { custodianAccountId, effectiveAccessClass: effectiveAccessClass.data } : undefined;
}

function readWorkflowDiscussionReservation(
  actionId: string,
  caller: ActionExecutorContext['actionCaller'] | ApprovalRequestV2['executionOriginV1']['caller'],
) {
  return isDiscussionInviteActionIdV1(actionId) && caller?.kind === 'workflowRun'
    ? caller.discussionModelReservation : undefined;
}

/** The one Session start a signed Prepare reviewed with its own input. */
function startsReviewedPreparation(ctx: ActionExecutorContext, actionId: ActionId, input: unknown): boolean {
  return ctx.externalActionExecutionAuthorization?.binding.actionId === DEPLOYMENT_PREPARE_ACTION_ID_V1
    && readHostAdmittedReviewedChildRoleV1(ctx, actionId, input) === DEPLOYMENT_PREPARE_SESSION_CHILD_ROLE_V1;
}

function resolveSessionStartPermission(ctx: ActionExecutorContext, requestedMode: unknown) {
  // A Workflow step with no mode uses the default subject to the Run's ceiling.
  const permission = assertAgentPermission(ctx, requestedMode, undefined,
    ctx.sessionCreationDefaults?.defaultPermissionMode ?? (ctx.actionCaller?.kind === 'workflowRun' ? 'default' : undefined));
  if (!permission.ok) return permission;
  if (permission.permissionDecision?.ok === false) {
    return { ok: false as const, error: createPermissionPolicyResult(ctx, permission.permissionDecision) };
  }
  return { ok: true as const, mode: permission.permissionDecision?.normalizedMode };
}

async function readActionBoundApprovalProfile(
  deps: Pick<ActionExecutorDeps, 'readApprovalProfile'>,
  id: string,
  context: ActionExecutorContext,
): Promise<BoundApprovalProfileV1 | ActionExecuteFailure> {
  // A host that cannot read the named profile cannot use wider Account settings.
  const builtInProfile = deps.readApprovalProfile ? null : getBuiltInApprovalProfileV1(id);
  if (!deps.readApprovalProfile && !builtInProfile) {
    return { ok: false, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' };
  }
  try {
    return deps.readApprovalProfile ? await deps.readApprovalProfile(id, context)
      : { profile: builtInProfile, resolution: { status: 'available', requestedId: id } };
  } catch (error) {
    const refusal = !context.signal?.aborted && parseActionExecuteFailure(error);
    if (refusal && refusal.errorCode === 'approval_context_unavailable') return refusal;
    const errorCode = context.signal?.aborted ? 'cancelled' : 'approval_context_unavailable';
    return withActionFailureCauseDiagnostic({ ok: false as const, errorCode, error: errorCode }, error, 'action.approval_profile.read');
  }
}

/** The start with the accounts, model access and secrets its person's device reserved, where it named any. */
function withReservedStartChoices(actual: DiscussionModelParticipantLaunchV1, reserved: DiscussionModelParticipantLaunchV1): DiscussionModelParticipantLaunchV1 {
  const { connectedServices: _connectedServices, modelSelection: _modelSelection, secretReferenceOverlay: _secretReferenceOverlay, ...chosen } = actual;
  const { connectedServices, modelSelection, secretReferenceOverlay } = reserved;
  return { ...chosen, ...(connectedServices === undefined ? {} : { connectedServices }), ...(modelSelection === undefined ? {} : { modelSelection }),
    ...(secretReferenceOverlay === undefined ? {} : { secretReferenceOverlay }) };
}

function matchesReservedCrewChoices(
  input: Pick<z.infer<typeof SessionSpawnNewMachineActionInputV2Schema>,
    'agentTarget' | 'configuration' | 'modelSelection' | 'teamCredentialBindings' | 'modelSelectionInput'>,
  display: DiscussionCrewParticipantLaunchV1['display'],
  prepared = false,
): boolean {
  if (prepared && !input.agentTarget) return false;
  if (input.agentTarget && buildQualifiedPluginContributionKey(input.agentTarget.identity) !== buildQualifiedPluginContributionKey(display.agentIdentity)) {
    return false;
  }
  const choice = readSessionSpawnModelChoice(input, input.agentTarget ?? { kind: 'agent', identity: display.agentIdentity });
  const model = input.modelSelectionInput !== undefined ? input.modelSelectionInput.modelId : choice?.ref.modelId ?? choice;
  return (prepared && display.modelId === undefined) || model === undefined || (model || undefined) === display.modelId;
}

const requesterAppSessionStartInvalidParameters = {
  ok: false,
  errorCode: 'invalid_parameters',
  error: 'Use an exact computer, folder and Agent, with references for credentials.',
  effectAttempted: false,
} as const satisfies ActionExecuteFailure;

export function readRequesterAppSessionStartDraftRefusal(
  input: z.output<typeof SessionSpawnNewMachineActionInputV2Schema>,
): ActionExecuteFailure | null {
  if (!input.agentTarget || !input.directory || input.environmentVariables !== undefined
    || input.agentArgs !== undefined || requiresLiveApprovalInput(getActionSpec(SESSION_SPAWN_NEW_ACTION_ID_V1), input)) {
    return requesterAppSessionStartInvalidParameters;
  }
  return null;
}

export function createActionExecutor(deps: ActionExecutorDeps, hostOptions?: Readonly<{
  /** The ordinary Artifact viewer uses the addressed audience without the Inbox's private notice admission. */
  artifactGetAudience?: 'addressed';
  /** Deployment collection hosts open content themselves after consuming the admitted metadata page. */
  environmentListProjection?: 'metadata';
  /** This host binds its own unsigned approval request IDs; do not fabricate one for unhosted surfaces. */
  requireExplicitApprovalRequestId?: boolean;
  /** The native host knows this clicked Action has a consequence its input alone cannot express. */
  defaultUiConfirmationActionId?: ActionId;
}>): Readonly<{
  prepare: (actionId: ActionId, input: unknown, context?: ActionExecutorContext,
    options?: import('./executor/types.js').ActionPrepareOptions) => Promise<ActionPrepareResult>;
  execute: (actionId: ActionId, input: unknown, context?: ActionExecutorContext) => Promise<ActionExecuteResult>;
  /** A keyless Account CLI proposes this exact start to its own App. */
  requestRequesterAppSessionStart: (input: unknown, context: ActionExecutorContext) =>
    Promise<ActionExecuteResult | Readonly<{ kind: 'own_direct' }>>;
  /** Host-only consent for an effect already admitted by its owning boundary. Never transported. */
  requestApprovalForAdmittedInvocation: (args: Readonly<{
    actionId: ActionId; input: unknown; context: ActionExecutorContext;
    execute: () => Promise<ActionExecuteResult>;
  }>) => Promise<ActionExecuteResult>;
  /** Trusted client transport continuation only: its ingress already admitted this exact request. */
  executeAdmittedClientAction: (actionId: ActionId, input: unknown, context: ActionExecutorContext) => Promise<ActionExecuteResult>;
  /** Receiving plugin host admission for an explicitly read-only Session set. */
  admitContributedSessionReadSet: (declaration: ActionSessionTargetDeclarationV1,
    input: Readonly<Record<string, unknown>>, context: ActionExecutorContext) => ReturnType<typeof admitActionSessionReadSet>;
  /** The computer or Environment whose saved "Ask first" or "Allowed" applies to this call, from the same read execution uses. */
  readApprovalScope: (actionId: ActionId, input: unknown, context: ActionExecutorContext) => ReturnType<typeof readActionApprovalScopeAdmissionV1>;
  continueConfidentialApprovalRequest: (input: unknown, context?: ActionExecutorContext) => Promise<ActionExecuteResult>;
  replayApprovedApprovalRequest: (args: Readonly<{
    artifactId: string;
    signal?: AbortSignal;
    callerAuthority?: ActionRequiredAuthority;
    /** Installed Account feed only. Observe a finished result owing to this Machine's asking Session. */
    publishRecordedResultForMachineId?: string;
    /** In-process feed acknowledgement. True keeps the recorded result owed. */
    onUnconsumedFailure?: (error: unknown) => boolean;
    /** Current credential-bound host facts, never read from the approval or RPC operands.
     * Its Action settings are that same Account's current policy snapshot. */
    currentAccount?: Readonly<{ accountId: string; serverId: string; serverIdentityId: string; actionsSettings?: ActionsSettingsV1 }>;
  }>, machineIngress?: Pick<ActionExecutorContext, 'signal' | 'machineAdmission' | 'verifyMachineAdmissionCurrent'>) => Promise<ActionExecuteResult>;
}> {
  const settleActionOutput: typeof projectTerminalActionOutput = (actionId, result, requestId, schema) =>
    projectTerminalActionOutput(actionId, result, requestId, schema, deps.recordActionOutputDiagnostic);
  const recordCaughtActionCause = (error: unknown, phase: string): void => {
    try {
      deps.recordActionOutputDiagnostic?.({ source: phase, phase, issues: [],
        failureCause: projectActionFailureCauseV1(error, phase, { allowUnknownErrorCode: false }) });
    } catch { /* Diagnostics cannot replace the original Action outcome. */ }
  };
  const observeTerminalAction = async (actionId: ActionId, input: unknown, context: ActionExecutorContext,
    result: ActionExecuteResult, caller: NonNullable<ActionExecutorContext['actionCaller']>): Promise<void> => {
    if (!deps.observeActionExecution || isDeferredApprovalResult(result)) return;
    try {
      await deps.observeActionExecution({ actionId, input: projectActionObservationInput(actionId, input),
        context: projectActionObservationContext(actionId, input, context), caller,
        result: projectActionExecutionObservation(actionId, result, input) });
    } catch {
      // Observers cannot replace an authoritative Action result.
    }
  };

  const openItemShareRecord = async (actionId: ActionId, itemKind: ItemShareKindV1, ctx: ActionExecutorContext): Promise<ItemShareRecordHost> =>
    await deps.itemShareRecord?.({ actionId, itemKind }, ctx) ?? { mode: 'needs_key' };
  const startExecutionRunWithSelection = (
    sessionId: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[0],
    input: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[1],
    opts: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[2],
    context: ActionExecutorContext,
  ) => startExecutionRunWithSelectionV1(deps, sessionId, input, opts, context);
  const retireOpenSubjectApprovals = async (subject: Readonly<
    { kind: 'managedMachine'; homeId: string; managedId: string }
    | { kind: 'deploymentEnvironment'; serverId: string; environmentId: string }>,
    ctx: ActionExecutorContext): Promise<void> => {
    if (!deps.approvalsList || !deps.approvalsGet || !deps.approvalsUpdate) return;
    const warn = async (warning: Readonly<{ artifactId?: string; code: string }>) => {
      try {
        await deps.recordApprovalRetirementWarning?.(warning);
      } catch {
        // Diagnostics cannot change the already-confirmed Delete outcome.
      }
    };
    const failureCode = (error: unknown, fallback: string) => normalizeId(readRecord(error).code) || fallback;
    let cursor: string | null = null;
    do {
      let page: Awaited<ReturnType<NonNullable<ActionExecutorDeps['approvalsList']>>>;
      try {
        page = await deps.approvalsList({ status: 'open',
          ...(subject.kind === 'managedMachine' ? { actionId: 'machines.managed.delete' } : {}),
          subjectKey: subject.kind === 'managedMachine' ? deriveManagedDeleteApprovalSubjectKeyV1(subject)
            : deriveDeploymentEnvironmentApprovalSubjectKeyV1(subject), cursor,
          limit: 100, serverId: normalizeId(ctx.serverId) || null });
      } catch (error) {
        await warn({ code: failureCode(error, 'list_failed') });
        return;
      }
      for (const item of page.items) {
        let stored: Awaited<ReturnType<NonNullable<ActionExecutorDeps['approvalsGet']>>>;
        try {
          stored = await deps.approvalsGet({ artifactId: item.artifactId,
            serverId: normalizeId(ctx.serverId) || null });
        } catch (error) {
          await warn({ artifactId: item.artifactId, code: failureCode(error, 'read_failed') });
          continue;
        }
        const parsed = StoredApprovalRequestSchema.safeParse(stored);
        if (!parsed.success || parsed.data.status !== 'open') continue;
        const actionArgs = readRecord(parsed.data.actionArgs);
        if (subject.kind === 'managedMachine') {
          if (parsed.data.actionId !== 'machines.managed.delete'
            || actionArgs.homeId !== subject.homeId || actionArgs.managedId !== subject.managedId) continue;
        } else if (!isDeploymentActionIdV1(parsed.data.actionId) || actionArgs.environmentId !== subject.environmentId
          || typeof actionArgs.serverId !== 'string' || !isSameHome(actionArgs.serverId, subject.serverId, ctx)) continue;
        const now = Date.now();
        const canceled: ApprovalRequest = { ...settleApprovalRequestReplayInputs(parsed.data), status: 'canceled',
          updatedAtMs: Math.max(now, parsed.data.updatedAtMs) };
        try {
          const updated = await deps.approvalsUpdate({ artifactId: item.artifactId, request: canceled, expectedStatus: 'open',
            serverId: normalizeId(ctx.serverId) || null });
          if (!updated.ok) {
            await warn({ artifactId: item.artifactId, code: updated.errorCode });
          }
        } catch (error) {
          await warn({ artifactId: item.artifactId, code: failureCode(error, 'update_failed') });
        }
      }
      cursor = page.nextCursor ?? null;
    } while (cursor);
  };
  const requesterOriginContexts = new WeakMap<object, Pick<ActionExecutorContext, 'defaultSessionId' | 'defaultSessionMachineId'>>();
  const resolveOriginTargetSessionId = (
    targetDeclaration: ActionSessionTargetDeclarationV1 | undefined,
    admittedInput: unknown,
    context: ActionExecutorContext,
  ): string | null => {
    if (context.sessionTargetsV1) {
      return context.sessionTargetsV1.targets.length === 1 ? context.sessionTargetsV1.targets[0]!.sessionId : null;
    }
    if (targetDeclaration && !targetDeclaration.field.includes('*')) {
      const raw = readActionSessionTargetField(readRecord(admittedInput), targetDeclaration.field);
      if (typeof raw === 'string') return normalizeId(raw) || null;
      if (targetDeclaration.field !== 'sessionId') return null;
    }
    return resolveSessionIdFromInput(admittedInput, context);
  };
  const readApprovalOriginContext = async (
    context: ActionExecutorContext, targetSessionId: string | null, admittedSessionProfileId?: string | null,
  ) => await (context.prepareAdmittedExecutionOrigin?.() ?? deps.prepareApprovalExecutionOriginContext?.({
    targetSessionId, ...(context.signal ? { signal: context.signal } : {}),
    ...(admittedSessionProfileId === undefined ? {} : { admittedSessionProfileId }),
  }));
  const prepareApprovalExecutionOrigin = async (
    params: Parameters<typeof resolveApprovalExecutionOriginV1>[0], admittedSessionProfileId?: string | null,
  ) => {
    if (params.context.signal?.aborted) throw createActionExecuteFailureError({ ok: false, errorCode: 'cancelled', error: 'cancelled' });
    const requesterSessionContext = params.context.prepareAdmittedExecutionOrigin
      ? requesterOriginContexts.get(params.context.prepareAdmittedExecutionOrigin) ?? params.context
      : params.context;
    const prepared = await readApprovalOriginContext(params.context, params.targetSessionId, admittedSessionProfileId);
    if (params.context.signal?.aborted) throw createActionExecuteFailureError({ ok: false, errorCode: 'cancelled', error: 'cancelled' });
    return resolveApprovalExecutionOriginV1({
      ...params,
      context: prepared ? { ...params.context, ...prepared } : params.context,
      ...(prepared?.defaultSessionMachineId !== undefined
        && (!prepared.defaultSessionMachineId || params.targetSessionId !== params.context.defaultSessionId)
        ? { requesterSessionContext: params.context } : {}),
    });
  };
  /** Requester consent for an Ask; an Ask no person caused needs the Home's identity, which origin preparation supplies. */
  const resolveRequesterConfirmation = async (params: Readonly<{
    context: ActionExecutorContext; actionId: ActionId; input: unknown; required: boolean; targetSessionId: string | null;
  }>) => {
    const { context, targetSessionId, ...request } = params;
    const prepared = params.required && !context.serverIdentityId && context.actionRequestAttributionV1?.requester === null
      ? await readApprovalOriginContext(context, targetSessionId) : undefined;
    return resolveApprovalRequesterConfirmationV1({ ...request,
      context: prepared?.serverIdentityId ? { ...context, serverIdentityId: prepared.serverIdentityId } : context });
  };
  const automaticApproval = createAutomaticApprovalContinuation(deps, writeApprovedDecision);
  const automaticContinuationContext = (request: StoredApprovalRequestV2, context: ActionExecutorContext): ActionExecutorContext => {
    return restoreApprovalAutomaticContextV1(request, readApprovalAutomaticActionIdV1(request), context, deps.actionAutomations);
  };
  /**
   * One Approve of an open Ask that carries automatic checks. The decide Action and the
   * private confidential continuation both settle the checks here before any execution claim.
   */
  const approveApprovalAutomaticChecks = async (artifactId: string, existing: StoredApprovalRequestV2,
    ctx: ActionExecutorContext, answer: Readonly<{
      triggerConsent?: Parameters<typeof answerApprovalAutomaticConsentV1>[0]['answer'];
      narrowedInput?: ReturnType<typeof projectNativeJsonValueForTransport>;
      agentDecision?: Readonly<{ decidedVia: 'agent' }>;
    }> = {}): Promise<Readonly<{ request: StoredApprovalRequestV2; refused?: true }> | ActionExecuteFailure> => {
    const checks = existing.automaticChecks;
    if (!checks) return { request: existing };
    const decidingActor = deriveActionActorV1(ctx, 'approval.request.decide');
    const personDecision = projectRequesterApprovalDecision(existing, ctx)
      ?? projectPresentUserApprovalDecision(ctx, decidingActor?.actorKind === 'person' ? decidingActor.accountId : undefined);
    let pending = existing;
    const now = Math.max(Date.now(), existing.updatedAtMs);
    if (checks.phase === 'consent') {
      let nextChecks = checks;
      if (answer.triggerConsent) {
        const answered = await answerApprovalAutomaticConsentV1({ artifactId, checks, answer: answer.triggerConsent,
          context: ctx, executionContext: automaticContinuationContext(pending, ctx), port: deps.actionAutomations });
        if ('ok' in answered) return answered;
        nextChecks = answered;
      } else if (checks.humanApprovalRequired && !checks.humanDecision) {
        nextChecks = { ...checks, humanDecision: { kind: 'approve', decidedAtMs: now,
          ...(answer.agentDecision ?? personDecision),
          ...(answer.narrowedInput !== undefined ? { narrowedInput: answer.narrowedInput } : {}) } };
      } else return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
      const admitted = await automaticApproval.admit(artifactId,
        { ...pending, updatedAtMs: now, automaticChecks: nextChecks },
        automaticContinuationContext({ ...pending, automaticChecks: nextChecks }, ctx));
      if (!('v' in admitted)) return admitted;
      const failure = await automaticApproval.write(artifactId, admitted, ctx);
      if (failure) return failure;
      pending = admitted;
    } else if (checks.phase === 'override') {
      if (answer.triggerConsent) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
      const narrowedInput = answer.narrowedInput ?? checks.humanDecision?.narrowedInput;
      pending = { ...pending, status: 'approved', updatedAtMs: now,
        decision: { kind: 'approve', decidedAtMs: now,
          ...(answer.agentDecision ?? personDecision),
          ...(narrowedInput !== undefined ? { narrowedInput } : {}) },
        automaticChecks: { ...checks, phase: 'passed' } };
      const failure = await automaticApproval.write(artifactId, pending, ctx);
      if (failure) return failure;
    }
    if (pending.automaticChecks?.phase === 'checking' || pending.automaticChecks?.phase === 'refused') {
      const continued = await automaticApproval.resume(artifactId, pending, automaticContinuationContext(pending, ctx));
      if ('ok' in continued) return continued;
      if (continued.kind === 'refused') return { request: continued.request, refused: true };
      pending = continued.request;
    }
    return { request: pending };
  };
  const automaticChecksFor = (context: ActionExecutorContext, humanApprovalRequired: boolean) => {
    const selection = context.actionAutomationAdmission?.selection;
    if (!selection) return undefined;
    return createApprovalAutomaticChecksV1(selection, humanApprovalRequired);
  };
  const retainSessionStartProfileForApproval = async (
    actionId: ActionId, input: unknown, context: ActionExecutorContext,
    caller: NonNullable<ApprovalRequestV2['executionOriginV1']>['caller'],
  ): Promise<ActionExecuteFailure | Readonly<{ ok: true; launchProfile?: ApprovedLaunchProfileV1 }>> => {
    const profileId = readStartLaunchProfileIdV1(actionId, input);
    if (profileId === undefined || readWorkflowDiscussionReservation(actionId, caller)) return { ok: true };
    const captured = context.approvedLaunchProfile;
    const nestedKind = readNestedSessionStartKindV1(actionId);
    if (captured?.profileId === profileId && (!nestedKind || captured.nested?.kind === nestedKind)) {
      return { ok: true, launchProfile: captured };
    }

    // An already prepared scoped root can require recording just its version.
    // A nested carrier needs the prepared selection before it can ask.
    if (nestedKind) {
      return { ok: false, errorCode: 'approval_stale', error: 'approval_stale', details: { reason: 'launch_profile_unrecorded' } };
    }
    const opened = await readSessionStartPresetV1(profileId, deps, context);
    if (!opened.ok) return opened;
    return { ok: true, launchProfile: { profileId, revision: readLaunchProfileRevisionV1(opened.profile) } };
  };

  async function createActionApprovalRequest(args: Readonly<{
    actionId: ActionId; input: unknown; actionArgs: unknown; preview: unknown; context: ActionExecutorContext;
    approval: NonNullable<ApprovalRequestV2['approval']>; sharedRequesterRequest: boolean;
    prepareBrowserReview?: () => Promise<Readonly<{ actionArgs: unknown; preview: unknown }> | ActionExecuteResult | null>;
    approvalProfileSource?: NonNullable<ApprovalRequestV2['executionOriginV1']>['approvalProfileSource'];
    retainedInvocation?: boolean;
    discussionDraftReview?: true;
    humanApprovalRequired?: boolean;
    deciderRequirement?: ApprovalRequestV2['deciderRequirement'];
    sessionCreationDirectoryApproval?: ApprovalRequestV2['sessionCreationDirectoryApproval'];
    handoffTargetReplacementApproval?: ApprovalRequestV2['handoffTargetReplacementApproval'];
    /** The scope admission's result for this invocation; the Session resource rung keys on it. */
    approvalScope?: ActionApprovalPolicyScopeV1;
    globalEnvironmentScope?: true;
    /** Opened inside the private host-child dispatch; replay re-admits it the same way. */
    hostChild?: boolean;
    onEffectDispatch?: () => void;
  }>): Promise<Readonly<{ ok: true; request: StoredApprovalRequestV2; artifactId: string }> | ActionExecuteFailure> {
    const { actionId, input, context } = args;
    const continuation = (context as SecondOpinionChildContext)[secondOpinionChildApproval];
    // Arming requires the person's current authority during the save.
    if (hasWorkflowTriggerArmingInputV1(actionId, input)) {
      return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
    }
    // The parent view Action must receive this write's revision to report the executable change.
    if (args.approval.flow === 'deferred' && actionId === ARTIFACT_UPDATE_ACTION_ID_V1
      && readRecord(readRecord(input).header).kind === ANALYTICS_VIEW_ARTIFACT_KIND_V1) {
      return approvalContextUnavailable();
    }
    if (!deps.approvalsCreate) return createApprovalNotSupportedFailureV1(APPROVAL_NOT_SUPPORTED_REASONS_V1.requestCreationUnavailable);
    // An unsigned native Ask needs an identity even when Automation selection has no rows,
    // unless the calling host explicitly owns request-ID minting for its admitted surfaces.
    const ctx = hostOptions?.requireExplicitApprovalRequestId
      || context.externalActionCredential || context.externalActionExecutionAuthorization
      || normalizeId(readRecord(args.actionArgs).creationKey)
      ? context : withInvocationRequestId(context);
    const pluginCaller = projectApprovalRequestPluginCaller(ctx.actionCaller);
    if (ctx.actionCaller?.kind === 'plugin' && !pluginCaller) {
      return { ok: false, errorCode: 'plugin_action_caller_required', error: 'plugin_action_caller_required' };
    }
    const targetSessionId = resolveOriginTargetSessionId(readActionSessionTargetDeclaration(actionId, input, ctx), input, ctx);
    const requesterAdmission = await resolveRequesterConfirmation({ context: ctx, actionId,
      input: args.actionArgs, required: args.sharedRequesterRequest, targetSessionId });
    if (!requesterAdmission.ok) return requesterAdmission;
    const { requesterConfirmation } = requesterAdmission;
    // Requester confirmation resumes at its persona Session; a daemon-local
    // retained invocation has no recipient on that routed decision path.
    if (args.retainedInvocation && requesterConfirmation) {
      return { ok: false, errorCode: 'approval_requester_unavailable', error: APPROVAL_REQUESTER_NOT_ASKABLE_MESSAGE_V1 };
    }
    const originAdmission = await prepareApprovalExecutionOrigin({ actionId, input: args.actionArgs,
      admittedInput: input, preview: args.preview, context: ctx, targetSessionId, hostChild: args.hostChild === true,
      ...(args.approvalProfileSource ? { approvalProfileSource: args.approvalProfileSource } : {}),
      ...(requesterConfirmation ? { requesterConfirmation } : {}) });
    if (!originAdmission.ok) return originAdmission;
    const { origin: executionOriginV1 } = originAdmission;
    if (actionId === SECRET_REQUEST_ACTION_ID_V1 && (executionOriginV1.sessionId !== ctx.defaultSessionId
      || executionOriginV1.machineId !== ctx.defaultSessionMachineId || executionOriginV1.accountId !== ctx.runtimeAccountId)) {
      return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
    }
    const profileAdmission = await retainSessionStartProfileForApproval(actionId, input, ctx, executionOriginV1.caller);
    if (!profileAdmission.ok) return profileAdmission;
    const { launchProfile } = profileAdmission;
    if (ctx.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
    const now = Date.now();
    const requestedSurface = parseActionSurfaceKey(ctx.surface);
    const requestingSessionId = resolveApprovalRequestingSessionId(ctx.approvalOrigin, ctx, targetSessionId);
    const approvalOrigin = projectActionApprovalOrigin(actionId,
      resolveApprovalOriginForRequest(ctx.approvalOrigin, requestingSessionId), input);
    const automaticChecks = automaticChecksFor(ctx, args.humanApprovalRequired !== false);
    const { deciderRequirement } = args;
    const requestInputDigest = computeActionInputApprovalDigestV1(actionId, input);
    const environmentApprovalScope = projectBuiltInEnvironmentApprovalScopeV1(args);
    const birthSettings = ctx.sessionCreationDefaults;
    const admittedSessionBirthSettings = actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
      ? ctx.admittedSessionBirthSettings
        ?? (birthSettings && (birthSettings.quietReport !== undefined || birthSettings.sessionMessageCollect !== undefined)
          ? { quietReport: birthSettings.quietReport, sessionMessageCollect: birthSettings.sessionMessageCollect,
            startSettingsApplied: birthSettings.startSettingsApplied ?? {} } : undefined)
      : undefined;
    const proposedRequest: ApprovalRequestV2 = {
      v: 2, status: 'open', createdAtMs: now, updatedAtMs: now,
      ...(deciderRequirement ? { deciderRequirement } : {}),
      createdBy: { surface: mapApprovalCreatedBySurface(ctx.surface ?? null), ...(pluginCaller ?? {}),
        ...(requestingSessionId ? { sessionId: requestingSessionId } : {}) },
      ...(requestedSurface ? { requestedSurface } : {}), ...(approvalOrigin ? { origin: approvalOrigin } : {}),
      executionOriginV1, requestInputDigest,
      ...(environmentApprovalScope !== undefined ? { environmentApprovalScope } : {}),
      ...(requesterConfirmation ? { requesterConfirmation } : {}),
      ...(args.discussionDraftReview ? { discussionDraftReview: true as const } : {}),
      ...((actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 || launchProfile) && context.admittedPresetSecretBindingsV1
        ? { admittedPresetSecretBindingsV1: context.admittedPresetSecretBindingsV1 } : {}),
      ...(readSessionStartOperandV1(actionId, args.actionArgs) && context.admittedSessionRolesV1
        ? { admittedSessionRolesV1: context.admittedSessionRolesV1 } : {}),
      ...(isCrewRowRunActionV1(actionId) && context.startedCrewRunRow
        ? { startedCrewRunRow: context.startedCrewRunRow, startedCrewRunRole: context.startedCrewRunRole } : {}),
      ...(args.sessionCreationDirectoryApproval ? { sessionCreationDirectoryApproval: args.sessionCreationDirectoryApproval } : {}),
      ...(launchProfile ? { launchProfile } : {}),
      ...(admittedSessionBirthSettings ? { admittedSessionBirthSettings } : {}),
      ...(args.handoffTargetReplacementApproval ? { handoffTargetReplacementApproval: args.handoffTargetReplacementApproval } : {}),
      // The effective scope the preference reader answers on: an inherited Environment template keys the rung.
      ...(args.approvalScope ? { approvalScope: args.approvalScope.kind === 'environment'
        ? projectEffectiveEnvironmentApprovalScopeV1(args.approvalScope)
        : args.approvalScope } : {}),
      ...(automaticChecks ? { automaticChecks } : {}),
      approval: args.approval, actionId, actionArgs: args.actionArgs,
      summary: buildApprovalSummary(getActionSpec(actionId), input, args.preview), preview: args.preview,
    };
    // Existing approvals own their selection and Run receipts. Prepare a check
    // only after the Artifact owner has ruled out rejoining that approval.
    const admitsAutomaticChecks = automaticChecks && !automaticChecks.humanApprovalRequired;
    const prepareNewRequest = args.prepareBrowserReview || admitsAutomaticChecks
      ? async (artifactId: string) => {
          let next = proposedRequest;
          if (args.prepareBrowserReview) {
            const review = await args.prepareBrowserReview();
            if (!review || 'ok' in review) {
              if (review && !review.ok) throw createActionExecuteFailureError(review);
              throw createActionExecuteFailureError(ctx.signal?.aborted
                ? { ok: false, errorCode: 'cancelled', error: 'cancelled' } : approvalContextUnavailable());
            }
            next = { ...next, ...review, summary: buildApprovalSummary(getActionSpec(actionId), input, review.preview) };
          }
          if (admitsAutomaticChecks) {
            const admitted = await automaticApproval.admit(artifactId, next, ctx);
            if ('ok' in admitted) throw createActionExecuteFailureError(admitted);
            next = admitted;
          }
          args.onEffectDispatch?.();
          return next;
        }
      : undefined;
    if (!prepareNewRequest) args.onEffectDispatch?.();
    let created: Awaited<ReturnType<NonNullable<ActionExecutorDeps['approvalsCreate']>>>;
    try {
      created = await deps.approvalsCreate({ request: proposedRequest, serverId: normalizeId(ctx.serverId) || null, context: ctx,
        ...(prepareNewRequest ? { prepareNewRequest } : {}),
        ...(args.hostChild && continuation?.actionId === actionId && ctx.actionRequestId === continuation.sourceId
          ? { continuationSourceId: continuation.sourceId } : {}) });
    } catch (error) {
      // The approval could not be sealed to its Account, so nothing was written or run. Name that step.
      if (error instanceof AccountRecipientKeyUnavailableError) {
        return { ok: false, ...normalizeActionExecutorThrownError(error, 'approval.artifact_create'), effectAttempted: false };
      }
      const failure = parseActionExecuteFailure(error);
      if (failure) return failure;
      throw error;
    }
    const request = created.request ?? proposedRequest;
    if (request.v !== 2 || isHistoricalPublishApprovalRequestV2(request)) {
      return { ok: false, errorCode: 'approval_request_conflict', error: 'approval_request_conflict' };
    }
    return { ok: true, request, artifactId: normalizeId(created.artifactId) };
  }
  const isSameHome = (targetServerId: unknown, currentServerId: string | null | undefined, ctx: ActionExecutorContext): boolean =>
    typeof targetServerId === 'string' && areServerProfileIdentifiersEquivalent(targetServerId, currentServerId, identifier =>
      identifier === ctx.serverId && ctx.serverIdentityId ? ctx.serverIdentityId
        : identifier === ctx.serverIdentityId ? ctx.serverIdentityId : deps.resolveServerProfileScopeId?.(identifier));
  const actionPolicyContext = (actionId: string, ctx: ActionExecutorContext): ActionExecutorContext => {
    const caller = ctx.actionCaller;
    if (caller?.kind !== 'workflowRun') return ctx;
    const reservation = readWorkflowDiscussionReservation(actionId, caller);
    if (reservation?.policySurface) return { ...ctx, surface: reservation.policySurface };
    const action = ActionIdSchema.safeParse(actionId);
    const surface = caller.authenticatedStarterV1 ? caller.authenticatedStarterPolicySurface : undefined;
    return surface && action.success && getActionSpec(action.data).sessionTarget ? { ...ctx, surface } : ctx;
  };
  const policyAllowsAction = (id: ActionId, ctx: ActionExecutorContext) =>
    deps.isActionEnabled ? deps.isActionEnabled(id, actionPolicyContext(id, ctx)) : true;
  const isActionEnabledByPolicy = (spec: ActionSpec, ctx: ActionExecutorContext) => policyAllowsAction(spec.id, ctx);
  const readHostActionsSettings = (ctx: ActionExecutorContext) => deps.readActionsSettings?.(ctx) ?? ctx.actionsSettings;
  const readAvailabilitySettings = (
    actionId: string, ctx: ActionExecutorContext, readSettings = readHostActionsSettings,
  ): ActionsSettingsV1 | null => {
    const settings = readSettings(ctx);
    if (!settings && !ctx.approvalProfile?.profile) return null;
    return resolveProfiledActionsSettingsV1(settings ?? { v: 1, actions: {} }, ctx.approvalProfileId, {
      actionId,
      boundProfile: ctx.approvalProfile ?? null,
      approvalProfileTeamOrGroupDerived: ctx.approvalProfileTeamOrGroupDerived,
      context: ctx,
    }).settings;
  };
  const isActionEnabledWithoutSurface = (id: ActionId | QualifiedPluginActionId, ctx: ActionExecutorContext,
    readSettings = readHostActionsSettings, definition?: ActionDefinitionSummaryV1) => {
    const settings = readAvailabilitySettings(id, ctx, readSettings);
    return (!settings && !ctx.callerSurface) || isActionEnabledByActionsSettings(id,
      settings ?? { v: 1, actions: {} }, { placement: ctx.placement, callerSurface: ctx.callerSurface, actionDefinition: definition });
  };
  // A missing or unknown caller surface is unavailable, never a wildcard (fail closed).
  const isActionEnabled = (spec: ActionSpec, ctx: ActionExecutorContext) =>
    resolveAvailabilityForContext(spec, ctx)?.available ?? false;
  const isHostInternalActionEnabled = (spec: ActionSpec, ctx: ActionExecutorContext,
    readSettings = readHostActionsSettings) =>
    resolveAvailabilityForContext(spec, ctx, true, undefined, readSettings)?.available
    ?? (isActionEnabledByPolicy(spec, ctx) && isActionEnabledWithoutSurface(spec.id, ctx, readSettings));
  const listContributedActionDefinitions = (
    selection?: Parameters<NonNullable<ActionExecutorDeps['listContributedActionDefinitions']>>[0],
  ): readonly ActionDefinitionSummaryV1[] => {
    try {
      return deps.listContributedActionDefinitions?.(selection) ?? [];
    } catch (error) {
      const phase = 'action.catalog.contributed';
      const diagnostic = carryActionFailureDiagnostic({
        failureCause: projectActionFailureCauseV1(error, phase, { allowUnknownErrorCode: false }),
      }, error);
      throw withActionFailureCauseDiagnostic(new ActionCatalogUnavailableError(), diagnostic, phase);
    }
  };
  const isContributedActionDefinitionEnabled = (
    definition: ActionDefinitionSummaryV1,
    ctx: ActionExecutorContext,
    readSettings = readHostActionsSettings,
  ): boolean => {
    const identity = parseQualifiedPluginActionId(definition.id);
    if (!identity) return false;
    const actionId = formatQualifiedPluginActionId(identity);
    return !credentialScopeFailure(actionId, ctx, undefined, true, undefined, false, false, undefined, definition)
      && (resolveAvailabilityForContext(definition, ctx, false, undefined, readSettings)?.available
        ?? isActionEnabledWithoutSurface(actionId, ctx, readSettings, definition));
  };
  const getContributedActionDefinition = (
    id: string,
    ctx: ActionExecutorContext,
    resolved?: ActionDefinitionSummaryV1 | null,
  ): ActionDefinitionSummaryV1 | null => {
    const identity = parseQualifiedPluginActionId(id);
    if (!identity) return null;
    const definition = resolved === undefined
      ? listContributedActionDefinitions({ id: formatQualifiedPluginActionId(identity) }).find((candidate) => candidate.id === id) ?? null
      : resolved;
    if (!definition) return null;
    // Declaration lookup needs the surface shape. Admission applies the requester's policy separately.
    const surface = parseActionSurfaceKey(actionPolicyContext(definition.id, ctx).surface);
    return surface === null || isActionSpecSurfacedOn(definition, surface) ? definition : null;
  };

  // Discovery owns the current declaration. The dispatch wrapper merely
  // projects its operand path into the same input used by host Actions.
  const readActionSessionTargetDeclaration = (id: string, input: unknown, ctx: ActionExecutorContext):
    (ActionSessionTargetDeclarationV1 & Readonly<{ scopeSideEffectClass?: ActionSpec['sideEffectClass'];
      contributedActionId?: QualifiedPluginActionId; executionPlacement?: ActionSpec['executionPlacement'] }>) | undefined => {
    if (isStoredScmReviewEvidenceAction(id, readRecord(input))) return undefined;
    if (id === ACTION_INVOKE_ACTION_ID_V1) {
      const action = readRecord(readRecord(input).action);
      if (typeof action.pluginId !== 'string' || typeof action.localId !== 'string') return undefined;
      let qualifiedId: QualifiedPluginActionId;
      try { qualifiedId = formatQualifiedPluginActionId({ pluginId: action.pluginId, localId: action.localId }); }
      catch { return undefined; }
      const definition = getContributedActionDefinition(qualifiedId, ctx);
      const declaration = definition?.sessionTarget;
      // The contributed dispatcher uses the same safe classification for its
      // read-only admission. A wrapper cannot supply the handler's effect facts.
      return definition && declaration ? { ...declaration, field: `input.${declaration.field}`,
        contributedActionId: qualifiedId, executionPlacement: definition.executionPlacement,
        scopeSideEffectClass: definition.sideEffectClass ?? (definition.safety === 'safe' ? 'read' : 'external') } : undefined;
    }
    if (!isBuiltInActionId(id)) return getContributedActionDefinition(id, ctx)?.sessionTarget;
    const spec = getActionSpec(id);
    if (id !== WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1) return spec.sessionTarget;
    return readRecord(input).kind === 'session' && spec.sessionTarget
      ? { ...spec.sessionTarget, scopeSideEffectClass: spec.sideEffectClass } : undefined;
  };

  // A press in content someone else can change names the plugin Action it runs: that Action's own "HTML others can
  // change" row decides, as the person saved it. The generic carrier row decides only a press that names no plugin Action.
  const readForeignAudiencePolicyActionId = (id: string, input: unknown, ctx: ActionExecutorContext): QualifiedPluginActionId | undefined => {
    if (id !== ACTION_INVOKE_ACTION_ID_V1 || ctx.callerSurface !== 'foreign_session_html') return undefined;
    const action = readRecord(readRecord(input).action);
    if (typeof action.pluginId !== 'string' || typeof action.localId !== 'string') return undefined;
    try { return formatQualifiedPluginActionId({ pluginId: action.pluginId, localId: action.localId }); }
    catch { return undefined; }
  };

  function resolveAvailabilityForContext(spec: ActionSpec | ActionDefinitionSummaryV1, ctx: ActionExecutorContext,
    hostInternal = false, purpose?: 'catalog_search', readSettings = readHostActionsSettings,
    settingsActionId?: QualifiedPluginActionId, boundRpcCarrier = false): ActionSurfaceAvailability | null {
    ctx = actionPolicyContext(spec.id, ctx);
    const surface = parseActionSurfaceKey(ctx.surface);
    if (!surface) return null;
    return resolveActionSurfaceAvailability({
      actionId: spec.id,
      definition: spec,
      surface,
      settings: readAvailabilitySettings(settingsActionId ?? spec.id, ctx, readSettings),
      callerSurface: ctx.callerSurface,
      ...(settingsActionId ? { settingsActionId } : {}),
      isActionEnabled: (id) => policyAllowsAction(id, ctx),
      // Voice can find the Action, then receive the bound Session's refusal
      // from an exact lookup or invocation and explain it to the person.
      ...(isMemoryWriteActionV1(spec.id) && !(surface === 'voice' && purpose === 'catalog_search')
        ? { sessionMemoryEnabled: deps.readSessionMemoryEnabled?.(ctx) } : {}),
      ...(hostInternal || boundRpcCarrier
        || (ctx.actionCaller?.kind === 'workflowRun' && isWorkflowStepOnlyActionIdV1(spec.id))
        ? { hostInternal: true } : {}),
      ...(hostInternal ? { placement: ctx.placement } : {}),
    });
  }

  function actionDisabled(
    details: ActionSurfaceAvailability | null,
  ): Extract<ActionExecuteResult, Readonly<{ ok: false }>> {
    return {
      ok: false,
      errorCode: 'action_disabled',
      error: 'action_disabled',
      ...(details ? { details } : {}),
      ...(details?.reason === 'disabled_by_settings' ? { failureCause: {
        phase: 'action.policy', errorClass: 'Error', errorCode: 'action_disabled',
        httpStatus: null, nativeErrorReason: details.reason,
      } } : {}),
    };
  }

  const readComputerSelection = async (input: unknown, ctx: ActionExecutorContext): Promise<unknown> => {
    const actionId = 'computer.target.get';
    const spec = getActionSpec(actionId);
    if (!isHostInternalActionEnabled(spec, ctx)) {
      return actionDisabled(resolveAvailabilityForContext(spec, ctx, true));
    }
    if (!deps.runtimeActionExecute) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
    return deps.runtimeActionExecute({ actionId, input, context: ctx, hostInternal: true });
  };

  /** The saved row owns the review consequences of a Project default, Preset or trigger replacement. */
  async function readSavedApprovalChangeFacts(actionId: ActionId, input: unknown, ctx: ActionExecutorContext): Promise<ActionExecuteFailure
    | Pick<ActionExecutorContext, 'approvalProfileChange' | 'projectSessionDefaultsPermissionChange' | 'workflowTriggerMutationAdmission'>> {
    if (actionId === PROJECT_SOURCE_UPDATE_ACTION_ID_V1 || actionId === 'projects.organization.update') {
      return actionId === PROJECT_SOURCE_UPDATE_ACTION_ID_V1
        ? await readProjectSourceDefaultsApprovalFacts(input as AdmittedActionInputById[typeof PROJECT_SOURCE_UPDATE_ACTION_ID_V1], deps.projectSourcesRead, ctx)
        : await readProjectOrganizationDefaultsApprovalFacts(input as AdmittedActionInputById['projects.organization.update'], deps.projectsSessionDefaultsGet, ctx);
    }
    if (actionId === 'launch_profiles.save') {
      return await savesOtherLaunchProfileApprovalV1(input as AdmittedActionInputById['launch_profiles.save'], deps.profileActionExecute, ctx)
        ? { approvalProfileChange: true } : {};
    }
    if (isWorkflowTriggerMutationActionId(actionId) && deps.workflowAction?.prepareTriggerMutation) {
      return await deps.workflowAction.prepareTriggerMutation({ actionId, input, context: ctx } as
        import('./executor/types.js').WorkflowActionExecuteArgs<import('./workflowTriggerActionIds.js').WorkflowTriggerMutationActionId>) ?? {};
    }
    return {};
  }

  /** A client Action this host carries out itself reaches no open App. */
  function hasOwnClientActionPort(actionId: string): boolean {
    return actionId === 'teams.credentials.usage.export' && deps.teamCredentialUsageExport !== undefined
      || isMachineManagedInstallationActionIdV1(actionId) && deps.machineManagedInstallationRespond !== undefined
      || isPluginCollectionSharingActionIdV1(actionId) && deps.pluginCollectionSharingAction !== undefined;
  }

  /** What delivery to the owner's open App would refuse, said before anyone is asked. */
  function ownerAppRefusal(actionId: ActionId, input: unknown, ctx: ActionExecutorContext) {
    const refusal = deps.clientActionExecute && !hasOwnClientActionPort(actionId) ? readOwnerAppRefusalV1(ctx) : null;
    return refusal && resolveActionExecutionPlacementForInput(getActionSpec(actionId), input, ctx.actionCaller, ctx.surface ?? 'ui') === 'client'
      ? refusal : null;
  }

  async function readDiscussionPublicationPolicy(actionId: string, input: unknown, ctx: ActionExecutorContext,
    originalSessionId?: string): Promise<DiscussionPublicationPolicy> {
    const publishes = actionId === 'discussion.post' || actionId === 'discussion.reply';
    // Work another person asked for writes only where their Session takes part, or in the Discussion that asked;
    // the Account's other Discussions are its owner's, also for a document comment, a Workflow step or a filed Ask.
    const otherPersonRefusal = readAccountChangeRefusalV1(ctx);
    // A suggested edit changes no text until a person accepts it in the document.
    const proposes = actionId === 'doc.edit.propose';
    if (!publishes && !proposes && !(otherPersonRefusal && actionId === 'doc.comment.reply')) return null;
    const replay = ctx.approvedActionReplay;
    const review = ctx.presentUserApproval;
    const post = readRecord(input);
    if (actionId === 'discussion.post' && !otherPersonRefusal && replay?.origin?.caller.kind === 'session'
      && review && review.artifactId === replay.artifactId && review.actionId === actionId && review.decidingAccountId
      && review.requestId === post.localId && isDiscussionTaskReturnLocalId(post.localId)
      && typeof post.reviewedAudience === 'string'
      && review.inputDigest === computeActionInputApprovalDigestV1(actionId, input)) {
      // The Home decides the reviewer's current right to post this exact reviewed result.
      return null;
    }
    const returned = ctx.discussionReplyReturn;
    if (returned && 'kind' in returned) {
      const publication = readRecord(input);
      const target = readRecord(publication.replyTarget);
      const exact = actionId === 'discussion.reply' && ctx.actionCaller?.kind === 'workflowRun'
        && ctx.actionCaller.runId === returned.producer.runId
        && Boolean(ctx.runtimeAccountId && ctx.defaultSessionMachineId) && ctx.serverIdentityId === returned.serverId
        && publication.discussionId === returned.origin.discussion.discussionId
        && target.kind === 'message' && target.messageId === returned.origin.messageId
        && publication.localId === deriveWorkflowDiscussionReplyLocalIdV1(returned.producer)
        && ctx.actionRequestId === publication.localId;
      return exact ? { ok: true, discussionId: returned.origin.discussion.discussionId, answerPolicy: 'when_addressed', informationalReturn: true }
        : { ok: false, errorCode: 'discussion_post_denied', error: 'discussion_post_denied' };
    }
    const answeringSessionId = originalSessionId || (ctx.actionCaller?.kind === 'session' ? normalizeId(ctx.actionCaller.sessionId)
      : (ctx.actionCaller?.kind === 'host' || ctx.actionCaller?.kind === 'workflowRun') && ctx.discussionReplyReturn ? normalizeId(ctx.defaultSessionId) : '');
    const starter = ctx.actionCaller?.kind === 'workflowRun' ? ctx.actionCaller.authorization?.principal : undefined;
    const publisherSessionId = answeringSessionId
      || (otherPersonRefusal ? normalizeId(starter?.kind === 'session' ? starter.sessionId : ctx.defaultSessionId) : '');
    if (!publisherSessionId && !otherPersonRefusal) return null;
    // The Session's speaking policy covers what it says itself.
    const speaks = publishes && Boolean(answeringSessionId);
    const proposesItself = proposes && Boolean(answeringSessionId) && !ctx.approvedActionReplay;
    if (proposes && !proposesItself && !otherPersonRefusal) return null;
    if (!deps.discussionAction) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
    const publication = readRecord(input);
    let discussionId = publishes ? publication.discussionId : readRecord(publication.discussionRef
      ?? readRecord(publication.parentMessageRef ?? publication.replyTo).discussion).discussionId;
    let rawRoster: unknown;
    try {
      if (publication.anchorTask !== undefined) {
        const raw = await deps.discussionAction({ actionId: 'discussion.get', input: { anchorTask: publication.anchorTask },
          context: ctx, ...(ctx.signal ? { signal: ctx.signal } : {}) });
        const refusal = readActionFailureEnvelope(raw);
        if (refusal) return actionId === 'discussion.post' && refusal.errorCode === 'discussion_not_found' ? otherPersonRefusal : refusal;
        const opened = DiscussionDetailsResultV1Schema.safeParse(raw);
        if (!opened.success) return invalidActionOutputFailure(opened.error);
        discussionId = opened.data.discussion.id;
      }
      const origin = ctx.actionRequestAttributionV1?.origin;
      if (!speaks && !proposesItself && origin?.kind === 'discussion' && origin.discussion.discussionId === discussionId) return null;
      if (!publisherSessionId) return otherPersonRefusal;
      rawRoster = await deps.discussionAction({ actionId: 'discussion.participants.list',
        input: { discussionId }, context: ctx,
        ...(ctx.signal ? { signal: ctx.signal } : {}) });
    } catch (error) {
      if (proposesItself) return otherPersonRefusal;
      const failure = normalizeActionExecutorThrownError(error);
      return { ok: false, ...failure };
    }
    const failure = readActionFailureEnvelope(rawRoster);
    if (failure) return proposesItself ? otherPersonRefusal : failure;
    const roster = DiscussionParticipantsListResponseV1Schema.safeParse(rawRoster);
    if (!roster.success || roster.data.discussionId !== discussionId) {
      return invalidActionOutputFailure(roster.success ? undefined : roster.error);
    }
    const participant = roster.data.participants.find(entry => entry.participant.kind === 'session'
      ? entry.participant.sessionId === publisherSessionId : 'sessionId' in entry && entry.sessionId === publisherSessionId);
    if (proposesItself && participant && participant.answerPolicy !== 'reads_only' && participant.answerPolicy !== 'drafts_for_approval') {
      return { ok: true, discussionId: roster.data.discussionId, answerPolicy: participant.answerPolicy, informationalReturn: false, reviewedInDocument: true };
    }
    if (proposesItself && !participant) return otherPersonRefusal;
    if (participant && !speaks) return null;
    const exactReturn = matchesDiscussionSessionReturn(actionId, publication, ctx, publisherSessionId, discussionId);
    const informationalReturn = Boolean(exactReturn && returned?.workflow
      && (ctx.actionCaller?.kind === 'host' || ctx.actionCaller?.kind === 'workflowRun' && ctx.actionCaller.runId === returned.workflow.runId)
      && returned.requestLocalId === deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation',
        runId: returned.workflow.runId, invocationRecordId: returned.workflow.invocationRecordId }));
    const exactPersonDiscussionAnswer = exactReturn && ctx.verifiedPersonDiscussionAnswer === true
      && ctx.actionCaller?.kind === 'host' && !returned?.workflow && !ctx.externalActionExecutionAuthorization;
    if (participant) return { ok: true, discussionId: roster.data.discussionId, answerPolicy: participant.answerPolicy, informationalReturn,
      ...(exactPersonDiscussionAnswer ? { exactPersonDiscussionAnswer: true } : {}) };
    if (informationalReturn) return { ok: true, discussionId: roster.data.discussionId, answerPolicy: 'when_addressed', informationalReturn };
    return otherPersonRefusal ?? { ok: false, errorCode: 'discussion_participant_required', error: 'discussion_participant_required' };
  }

  function matchesDiscussionSessionReturn(actionId: string, publication: ReturnType<typeof readRecord>, ctx: ActionExecutorContext,
    publisherSessionId: string, discussionId: unknown): boolean {
    const marker = ctx.discussionReplyReturn;
    if (actionId !== 'discussion.reply' || !marker || 'kind' in marker || !marker.acceptedTurnId) return false;
    const parsedSource = SessionInputSourceSessionV1Schema.safeParse(ctx.sessionInputSource);
    const source = parsedSource.success ? parsedSource.data : undefined;
    const addressing = source?.discussionAddressing;
    const target = readRecord(publication.replyTarget);
    // Eligibility to reach the incumbent trusted publisher only. Its durable
    // execution proof and the Home's original/G checks remain the authority.
    return ctx.serverIdentityId === marker.serverId
      && source?.sourceSessionId === publisherSessionId && source.sourceInputId === marker.requestLocalId
      && source.sourceTurnId === marker.acceptedTurnId && addressing?.participantSessionId === publisherSessionId
      && addressing.discussionId === discussionId && target.kind === 'message' && target.messageId === addressing.messageId
      && publication.localId === deriveSessionMessageReplyReturnLocalIdV1({ sessionId: publisherSessionId,
        localId: marker.requestLocalId, acceptedTurnId: marker.acceptedTurnId });
  }

  async function requireDiscussionDraftReviewAuthority(request: ApprovalRequest, ctx: ActionExecutorContext): Promise<ActionExecuteFailure | null> {
    if (request.v !== 2 || !isSessionDiscussionApprovalPublicationV1(request)) return null;
    if (isDiscussionTaskReturnApproval(request) && resolveHostStampedAuthority(ctx) !== 'present_user') {
      return { ok: false, errorCode: 'present_user_required', error: 'present_user_required', effectAttempted: false };
    }
    if (resolveHostStampedAuthority(ctx) === 'present_user') return null;
    const origin = request.executionOriginV1;
    const policy = await readDiscussionPublicationPolicy(request.actionId, request.actionArgs,
      { ...ctx, serverId: origin.serverId, runtimeAccountId: origin.accountId },
      origin.caller.kind === 'session' ? origin.caller.sessionId : origin.sessionId);
    if (policy && !policy.ok) return policy;
    return policy?.answerPolicy === 'drafts_for_approval'
      ? { ok: false, errorCode: 'present_user_required', error: 'present_user_required' } : null;
  }

  /** Structural transport admission only; the asking Session alone decides manager eligibility. */
  function hasSessionQuestionAnswerOrigin(actionId: string, ctx: ActionExecutorContext): boolean {
    if (actionId !== 'session.user_action.answer' || ctx.signal?.aborted
      || ctx.externalActionCredential || ctx.externalActionExecutionAuthorization) return false;
    if (ctx.actionCaller?.kind === 'plugin') {
      return SessionActionRpcOriginV1Schema.safeParse(ctx.readSessionActionRpcOrigin?.()).success;
    }
    if (ctx.actionCaller?.kind !== 'session') return false;
    const source = ctx.sessionInputSource;
    if (!source || typeof source !== 'object' || !('sourceSessionId' in source)
      || source.sourceSessionId !== ctx.actionCaller.sessionId) return false;
    const permissionMode = ctx.callerPermissionMode ? parseAgentPermissionIntentV1Alias(ctx.callerPermissionMode) : null;
    if (ctx.callerPermissionMode && !permissionMode) return false;
    return SessionActionRpcOriginV1Schema.safeParse({
      v: 1, caller: ctx.actionCaller,
      sourceTurnId: 'sourceTurnId' in source ? source.sourceTurnId : undefined,
      ...('sourceInputId' in source ? { sourceInputId: source.sourceInputId } : {}),
      callerPermissionMode: permissionMode,
      requestId: ctx.actionRequestId,
    }).success;
  }

  function requiredAuthorityFailure(
    spec: ActionSpec,
    ctx: ActionExecutorContext,
    input: unknown,
  ): Extract<ActionExecuteResult, Readonly<{ ok: false }>> | null {
    const caller = ctx.actionCaller?.kind;
    if (isDiscussionActionIdV1(spec.id) && (!isPresentUserHostInvocation(ctx) || ctx.agentAuthoredContent)) {
      const message = readRecord(input);
      if (readRecord(message.content).taskChangeRequest === true
        || readRecord(readRecord(message.firstMessage).content).taskChangeRequest === true) {
        return { ok: false, errorCode: 'present_user_required', error: 'present_user_required', effectAttempted: false };
      }
    }
    // The mounted editor retains its private operands in this Account app. A
    // terminal-authenticated UI cannot act as the person who could resume them.
    if (spec.id === SETTINGS_SET_ACTION_ID_V1
      && readBuiltInSettingDeclarationV1(readRecord(input).anchor)?.storage?.owner === 'voiceSettingsEditBinding'
      && (ctx.surface !== 'ui' || !isPresentUserHostInvocation(ctx))) {
      return { ok: false, errorCode: 'present_user_required', error: 'present_user_required', effectAttempted: false };
    }
    if (spec.id === CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1
      && (ctx.externalActionCredential || caller === 'plugin' || caller === 'workflowRun' || caller === 'automationRun')) {
      return { ok: false, errorCode: 'connected_service_quota_recovery_credit_unavailable',
        error: 'connected_service_quota_recovery_credit_unavailable' };
    }
    const admission = resolveCredentialActionAdmissionV1({
      spec, authority: resolveHostStampedAuthority(ctx), grant: ctx.externalActionCredential?.grant ?? null,
      surface: ctx.surface, hasExternalCredential: ctx.externalActionCredential !== undefined,
      actionInput: input,
      ...(ctx.nativeRealtimeInput ? { nativeRealtimeInput: true } : {}),
      ...(ctx.agentAuthoredContent ? { agentAuthoredContent: true } : {}),
      hasSessionQuestionAnswerOrigin: hasSessionQuestionAnswerOrigin(spec.id, ctx),
      ...(isPresentUserHostInvocation(ctx) ? { presentUserHostInvocation: true } : {}),
    });
    return admission.ok ? null : { ok: false, errorCode: admission.errorCode, error: admission.errorCode };
  }

  function credentialScopeFailure(
    actionId: string,
    ctx: ActionExecutorContext,
    input?: unknown,
    discoveryMode: boolean | { catalogSurface: 'api' | 'cli' | 'mcp' } = false,
    sourceMachineIds?: ReadonlyMap<string, string>,
    hostInternal = false,
    targetOnly = false,
    targetOverride?: null,
    knownDefinition?: ActionDefinitionSummaryV1,
  ): ActionExecuteFailure | null {
    const credential = ctx.externalActionCredential;
    if (!credential) return null;
    const { grant } = credential;
    const discovery = discoveryMode !== false;
    const catalogSurface = typeof discoveryMode === 'object' ? discoveryMode.catalogSurface : undefined;
    const workflowTokenSurface = readWorkflowTokenApprovalSurface(ctx);
    const credentialSurface = workflowTokenSurface ?? ctx.surface ?? undefined;
    const usageChild = (ctx as UsageReadChildContext)[admittedUsageReadChild];
    if (actionId !== ACTION_INVOKE_ACTION_ID_V1 && usageChild?.actionId === actionId
      && sameStrictJsonValue(usageChild.input, input)
      && sameStrictJsonValue(usageChild.target ?? null, ctx.externalActionTarget ?? null)) return null;
    const binding = ctx.externalActionExecutionAuthorization?.binding;
    const caller = ctx.actionCaller;
    if (actionId === 'reviews.comments.claimPublicationDispatch' && binding?.reviewCommentPublicationSelection
      && 'credentialId' in binding && binding.credentialId === credential.credentialId
      && binding.accountId === credential.accountId && caller?.kind === 'plugin'
      && caller.contributionLocalId !== undefined
      && (binding.contributedActionId ?? binding.actionId) === formatQualifiedPluginActionId({
        pluginId: caller.pluginId, localId: caller.contributionLocalId,
      })) {
      // The publisher spends its admitted root. Home decides the exact selection and Review access.
      return null;
    }
    if (actionId === ACTION_INVOKE_ACTION_ID_V1 && binding?.usageCollectorParent
      && sameStrictJsonValue(binding.deploymentReadAdmission, projectDeploymentTelemetryReadAdmissionV1(actionId, input))) return null;
    const inheritedRead = ctx.admittedReadOnlyContributedAction === true && ctx.actionCaller?.kind === 'plugin'
      && binding && 'grant' in binding && binding.contributedActionId !== undefined;
    if (!inheritedRead && hasHostReviewedChildCredentialScopeAdmissionV1(ctx, actionId, input, discovery)) return null;
    // An admitted group leaf or SDK read child inherits the root Action ceiling.
    // The resolved operand still passes the canonical target owner below.
    const evaluateScope: typeof evaluateApiTokenGrantV1 = targetOnly || inheritedRead
      ? ({ grant, target, targetMachineId }) => isApiTokenGrantTargetMemberV1(grant, target, targetMachineId)
        ? { ok: true } : { ok: false, reason: target ? 'target_not_granted' : 'target_required' }
      : evaluateApiTokenGrantV1;
    const reviewedChild = readHostReviewedChildOperationV1(ctx, actionId, input);
    const reviewedParent = readHostReviewedChildRootV1(ctx, actionId, input, discovery);
    // Generic plugin children inherit review, while their own Action still
    // needs ordinary credential admission. Explicit native purposes below
    // keep the grant owner for their declared effect.
    const reviewedRoot = reviewedParent && !isContributedActionRoot(reviewedParent.actionId) ? reviewedParent : null;
    hostInternal ||= reviewedChild !== null;
    const deploymentRoot = readDeploymentRoleRootInputV1(ctx, actionId, input, hostInternal || discovery, discovery);
    if (catalogSurface && !inheritedRead && !reviewedRoot && !deploymentRoot && hasApiTokenGrantLimitsV1(grant)) {
      const admission = evaluateApiTokenActionDiscoveryV1({ grant, actionId, surface: catalogSurface });
      return admission.ok ? null : { ok: false, errorCode: 'credential_scope_denied',
        error: readApiTokenGrantDenialMessageV1(admission.reason, actionId) ?? 'credential_scope_denied',
        details: { reason: admission.reason, actionId } };
    }
    // A child of admitted work spends its root's Environment below; a deploy or an operation read always names its own.
    const environmentScoped = (actionId === 'deployments.deploy' || actionId === 'action.operations.get' || !reviewedRoot && !deploymentRoot)
      && isApiTokenActionDecidedByEnvironmentV1(grant, actionId, readRecord(input).environmentId !== undefined
        || ctx.externalActionExecutionAuthorization?.binding.environmentId !== undefined);
    if (environmentScoped) {
      // Discovery checks the Action ceiling only. Execution consumes the decoded
      // operand and the Home's exact Environment/receiving-host admission.
      if (discovery) return isApiTokenGrantActionAllowedV1(grant, actionId, undefined, undefined, workflowTokenSurface) ? null
        : { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied' };
      const binding = ctx.externalActionExecutionAuthorization?.binding;
      if (!binding || binding.actionId !== actionId || binding.environmentId !== readRecord(input).environmentId
        || binding.environmentId === undefined || binding.target.kind !== 'machine'
        || binding.target.machineId !== binding.machineId || ctx.externalActionTarget?.kind !== 'machine'
        || ctx.externalActionTarget.machineId !== binding.machineId) {
        return { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied',
          details: { reason: 'environment_not_granted' } };
      }
    }
    const rootInputAction = reviewedRoot && isMachineSetupPlanOrApplyActionIdV1(actionId) ? actionId
      : reviewedRoot?.actionId ?? deploymentRoot?.actionId ?? readHostRootInputCredentialActionV1(actionId, input, ctx, hostInternal, discovery);
    const action = readRecord(readRecord(input).action);
    const contributedQualifiedId = actionId === 'action.invoke'
      && typeof action.pluginId === 'string' && typeof action.localId === 'string'
      ? formatQualifiedPluginActionId({ pluginId: action.pluginId, localId: action.localId })
      : parseQualifiedPluginActionId(actionId) !== null ? actionId : undefined;
    const contributedDefinition = grant.approvalProfile && !('profileRevision' in grant.approvalProfile) && contributedQualifiedId
      ? knownDefinition ?? getContributedActionDefinition(contributedQualifiedId, ctx) : undefined;
    // A token limited to some Sessions or computers cannot read the Project list used by Review.
    // On an encrypted Account only the admitted own computer can keep a Review record for a limited token.
    if (actionId === REVIEW_START_ACTION_ID_V1 && isApiTokenGrantActionAllowedV1(grant, actionId)
      && binding?.actionId === actionId && !('authentication' in binding)
      && grant.oauth === undefined && isApiTokenGrantRestrictedV1(grant)
      && (grant.targets !== null || binding.accountEncryptionMode === 'e2ee' && !isSealedLimitedTokenReviewBindingV1(binding))) {
      return { ok: false, errorCode: 'credential_scope_denied', effectAttempted: false,
        error: "A limited API token can't start a Review yet. Start it in Happier, or use a full-access token.",
        details: { reason: 'run_agent_start_not_granted', actionId } };
    }
    if (discovery) {
      if (inheritedRead) return null;
      // Before operand resolution only the Action ceiling is knowable. The
      // concrete operand reaches the full grant owner once, below.
      return isApiTokenGrantActionAllowedV1(grant,
        rootInputAction ?? (contributedQualifiedId && actionId !== 'action.invoke' ? 'action.invoke' : actionId),
        contributedQualifiedId && !reviewedRoot && !deploymentRoot ? contributedQualifiedId : undefined, contributedDefinition, credentialSurface)
        ? null : { ok: false, errorCode: 'credential_scope_denied',
          error: readApiTokenGrantDenialMessageV1('action_not_granted', actionId) ?? 'credential_scope_denied',
          details: { reason: 'action_not_granted', actionId } };
    }
    const widgetSurface = (actionId === 'widgets.snapshot.post' || isActionFamilyId(actionId, WidgetInstanceActionIdV1Schema)) ? readWidgetActionSurfaceV1(input) : null;
    const widgetSessionId = widgetSurface?.owner.kind === 'sessionBoard' || widgetSurface?.owner.kind === 'companion' ? widgetSurface.owner.sessionId : null;
    const definitionAction = isActionFamilyId(actionId, WidgetDefinitionActionIdV1Schema)
      || isActionFamilyId(actionId, WidgetLayoutFragmentActionIdV1Schema);
    const definitionSession = definitionAction ? readWidgetDefinitionActionSessionV1(input) : null;
    const declaration = readActionSessionTargetDeclaration(actionId, input, ctx);
    const sessionId = definitionSession?.sessionId ?? widgetSessionId ?? (input === undefined ? null
      : normalizeId(readRecord(input).sessionId) || (declaration && !declaration.field.includes('*')
        ? normalizeId(readActionSessionTargetField(readRecord(input), declaration.field)) : null));
    // A contributed handler owns what an omitted declared Session operand means
    // (often the whole Account). The routed target is not that operand, so a
    // Session-restricted grant must name a granted Session instead.
    const omittedContributedTarget = contributedQualifiedId !== undefined && input !== undefined
      && declaration !== undefined && !declaration.field.includes('*');
    const target = targetOverride === null ? null : sessionId ? { kind: 'session' as const, sessionId }
      : widgetSurface || definitionAction || omittedContributedTarget ? null : ctx.externalActionTarget
      ?? (ctx.defaultSessionId ? { kind: 'session' as const, sessionId: ctx.defaultSessionId } : null);
    if (inheritedRead) {
      const nativeId = ActionIdSchema.safeParse(actionId);
      const deny = (reason: 'action_not_granted' | 'target_not_granted'): ActionExecuteFailure => ({
        ok: false, errorCode: 'credential_scope_denied',
        error: readApiTokenGrantDenialMessageV1(reason, contributedQualifiedId ?? actionId) ?? 'credential_scope_denied',
        effectAttempted: false,
        details: { reason, actionId: contributedQualifiedId ?? actionId },
      });
      // A full personal token can report its read to an existing trigger. The
      // Event owner binds the observation to the signed caller and saved trigger.
      const reportsObservation = actionId === AUTOMATION_EVENT_ADMIT_ACTION_ID_V1
        && binding.actionId === ACTION_INVOKE_ACTION_ID_V1 && !isApiTokenGrantRestrictedV1(grant);
      // A contributed child still consumes its leased read-only declaration at dispatch.
      if (!contributedQualifiedId && !reportsObservation
        && (!nativeId.success || getActionSpec(nativeId.data).sideEffectClass !== 'read')) {
        return deny('action_not_granted');
      }
      const boundSessionId = binding.target.kind === 'session' ? binding.target.sessionId : undefined;
      if (!sameStrictJsonValue(ctx.externalActionTarget, binding.target)
        || (ctx.contributedActionMachineTarget && ctx.contributedActionMachineTarget.machineId !== binding.machineId)
        || (nativeId.success && readActionMachineSelectorIdsV1(nativeId.data, readRecord(input))
          .some(machineId => machineId !== binding.machineId))
        || (sessionId && sessionId !== boundSessionId)
        || (declaration && readActionSessionTargetOperands(readRecord(input), declaration.field)
          .some(({ value }) => normalizeSessionTargetV1(value) !== boundSessionId))) {
        return deny('target_not_granted');
      }
    }
    const targetMachineId = (rootInputAction ? ctx.externalActionExecutionAuthorization?.binding.machineId : undefined)
      ?? (sessionId ? sourceMachineIds?.get(sessionId) : undefined) ?? (sessionId && sessionId !== ctx.defaultSessionId ? undefined : ctx.defaultSessionMachineId
      ?? (ctx.externalActionTarget?.kind === 'machine' ? ctx.externalActionTarget.machineId : undefined));
    const result = evaluateScope({
      grant: actionId === 'approval.request.decide' ? { ...grant, targets: null } : grant,
      surface: credentialSurface,
      actionId: rootInputAction ?? (contributedQualifiedId && actionId !== 'action.invoke' ? 'action.invoke' : actionId),
      ...(contributedQualifiedId && !reviewedRoot && !deploymentRoot ? { contributedQualifiedId, contributedDefinition } : {}),
      ...((actionId === 'session.spawn_new' || actionId === BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1) && input !== undefined
        ? { spawnInput: input } : {}),
      ...(actionId === 'session.spawn_new' && ctx.surface === 'api'
        ? { contributedActionAdmission: 'pre_open' as const, sessionSpawnInputKind: 'public_api' as const }
        : {}),
      ...(actionId === 'workflow.trigger.run_now' ? { automationId: readRecord(input).automationId } : {}),
      ...(rootInputAction && isApiTokenActionDecidedByEnvironmentV1(grant, rootInputAction, false)
        ? { environmentId: deploymentRoot?.environmentId ?? (binding?.actionId === rootInputAction ? binding.environmentId : undefined) }
        : environmentScoped ? { environmentId: readRecord(input).environmentId } : {}),
      target, targetMachineId,
      // A child spends its root's ceiling, so the root's reach is judged on the root's own target.
      ...(rootInputAction && binding?.actionId === rootInputAction ? { admittedTarget: binding.target } : {}),
    });
    // One setup or its plan can list several computers; the call's own target is only the one that runs it.
    const setupTargets = isMachineSetupPlanOrApplyActionIdV1(actionId) ? readRecord(input).targets : undefined;
    const setupResult: typeof result = result.ok && Array.isArray(setupTargets) && !setupTargets.every(setupTarget =>
      isApiTokenGrantTargetMemberV1(grant, { kind: 'machine', machineId: normalizeId(readRecord(setupTarget).machineId) }))
      ? { ok: false, reason: 'target_not_granted' } : result;
    // The grant was read against the kind of input. This input may be the form for the whole Account.
    const reachesAccount = result.ok && grant.targets !== null && !rootInputAction && !environmentScoped && evaluateScope === evaluateApiTokenGrantV1
      && target?.kind === 'session' && input !== undefined && !isApiTokenActionEffectWithinTargetV1(grant, actionId, target, undefined, input);
    const refusedOperand = reachesAccount ? null : result.ok && grant.targets !== null && !rootInputAction && !environmentScoped
      ? readApiTokenActionNamedTargetsV1(actionId, input).find(named => !isApiTokenGrantTargetMemberV1(grant, named, named?.kind !== 'session' ? undefined
        : sourceMachineIds?.get(named.sessionId) ?? (named.sessionId === sessionId && target?.kind === 'session' ? targetMachineId : undefined))) : undefined;
    if (refusedOperand !== undefined) return {
      ok: false, errorCode: 'credential_scope_denied',
      error: readApiTokenGrantDenialMessageV1('target_not_granted', actionId) ?? 'credential_scope_denied',
      details: { reason: 'target_not_granted', actionId, ...(refusedOperand?.kind === 'session' ? { sourceSessionId: refusedOperand.sessionId } : {}) },
    };
    const boundSession = actionId === 'widgets.catalog.list' ? readWidgetCatalogBoundSessionV1(input) : null;
    const boundResult = setupResult.ok && boundSession ? evaluateScope({ grant, actionId,
      target: { kind: 'session', sessionId: boundSession.sessionId },
      targetMachineId: boundSession.sessionId === ctx.defaultSessionId ? ctx.defaultSessionMachineId : undefined,
    }) : setupResult;
    const destination = actionId === 'widgets.item.move' ? readWidgetActionDestinationV1(input) : null;
    const destinationSession = destination?.owner.kind === 'sessionBoard' || destination?.owner.kind === 'companion' ? destination.owner.sessionId : null;
    const finalResult = boundResult.ok && destination ? evaluateScope({ grant, actionId,
      target: destinationSession ? { kind: 'session', sessionId: destinationSession } : null,
      targetMachineId: destinationSession && destinationSession === ctx.defaultSessionId ? ctx.defaultSessionMachineId : undefined,
    }) : boundResult;
    const copySource = actionId === 'session.board.item.upsert'
      ? readRecord(readRecord(input).copySource) : null;
    const copySessionId = copySource ? normalizeId(copySource.sessionId) : null;
    // A copy reads another Session before destination admission. Frozen approval
    // replay retains that source target even though it no longer re-reads content.
    const copyResult = finalResult.ok && copySessionId && !discovery ? evaluateScope({ grant, actionId,
      target: { kind: 'session', sessionId: copySessionId },
      targetMachineId: sourceMachineIds?.get(copySessionId)
        ?? (copySessionId === ctx.defaultSessionId ? ctx.defaultSessionMachineId : undefined),
    }) : finalResult;
    const managedContinuation = actionId === 'machines.managed.acquire' ? readRecord(readRecord(input).agentStart) : null;
    // A known fresh continuation cannot inherit the controller's target grant:
    // the new Machine has no identity yet. The incumbent grant owner therefore
    // must admit spawn without a substituted target before compute is purchased.
    const continuationResult = copyResult.ok && managedContinuation && Object.keys(managedContinuation).length > 0
      ? evaluateApiTokenGrantV1({ grant, actionId: 'workflowRun' in managedContinuation ? 'workflow.run.start' : 'session.spawn_new' })
      : copyResult.ok && !rootInputAction && readReviewAnswerRunUpdateV1(actionId, input)
      ? { deniedActionId: WORKFLOW_RUN_UPDATE_ACTION_ID_V1,
        ...evaluateScope({ grant, surface: credentialSurface, actionId: WORKFLOW_RUN_UPDATE_ACTION_ID_V1, target, targetMachineId }) } : copyResult;
    if (continuationResult.ok) return null;
    const deniedActionId = continuationResult.deniedActionId ?? (inheritedRead ? contributedQualifiedId : undefined) ?? actionId;
    return {
      ok: false, errorCode: 'credential_scope_denied',
      error: readApiTokenGrantDenialMessageV1(continuationResult.reason, deniedActionId) ?? 'credential_scope_denied',
      details: { reason: continuationResult.reason, actionId: deniedActionId,
        ...(finalResult.ok && copySessionId && !copyResult.ok ? { sourceSessionId: copySessionId } : {}),
      },
    };
  }

  async function admitCredentialScope(
    actionId: ActionId,
    ctx: ActionExecutorContext,
    input?: unknown,
    hostInternal = false,
    targetOnly = false,
  ): Promise<ActionExecuteFailure | null> {
    let failure = credentialScopeFailure(actionId, ctx, input, false, undefined, hostInternal, targetOnly);
    if (!ctx.externalActionCredential?.grant?.targets?.machines.length || !deps.resolveApiTokenGrantSessionMachineId) return failure;
    const sourceMachineIds = new Map<string, string>();
    // Execution placement is not source attribution. Ask the authenticated host
    // boundary, then re-enter the same grant owner; absent proof stays closed.
    while (failure && readRecord(failure.details).reason === 'target_not_granted') {
      const declaration = readActionSessionTargetDeclaration(actionId, input, ctx);
      const sessionId = normalizeId(readRecord(failure.details).sourceSessionId) || normalizeId(readRecord(input).sessionId)
        || (declaration && !declaration.field.includes('*') ? normalizeId(readActionSessionTargetField(readRecord(input), declaration.field)) : null);
      if (!sessionId || sourceMachineIds.has(sessionId)) return failure;
      try {
        const machineId = await deps.resolveApiTokenGrantSessionMachineId({ actionId, sessionId, context: ctx });
        if (!machineId || ctx.signal?.aborted) return failure;
        sourceMachineIds.set(sessionId, machineId);
        failure = credentialScopeFailure(actionId, ctx, input, false, sourceMachineIds, hostInternal, targetOnly);
      } catch { return failure; }
    }
    return failure;
  }

  async function admitContributedSessionReadSet(
    declaration: ActionSessionTargetDeclarationV1,
    input: Readonly<Record<string, unknown>>,
    context: ActionExecutorContext,
    hostInternal = false,
    workflowSessionScope?: CoreOptions['workflowSessionScope'],
  ) {
    const actionId = ACTION_INVOKE_ACTION_ID_V1;
    const invocation = ActionInvokeInputSchema.safeParse(input);
    if (!invocation.success) return { ok: false as const, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
    const contributedActionId = formatQualifiedPluginActionId(invocation.data.action);
    return admitActionSessionReadSet(deps, {
      actionId, contributedActionId, declaration, input, context,
      sameHome: (left, right) => isSameHome(left, right, context),
      admitWithoutTarget: () => credentialScopeFailure(actionId, context, input, false, undefined, hostInternal, true, null),
      scoped: async sessionId => await resolveOtherPersonSessionScopeFailure(actionId, { sessionId }, context, deps)
        ?? await resolveActionCurrentSessionScopeFailure(actionId, { sessionId, serverId: context.serverId }, context,
        { sessionId: 'current_session' }, deps, undefined, 'read', workflowSessionScope)
        ?? await admitCredentialScope(actionId, context, { ...input, sessionId }, hostInternal, true),
    });
  }

  async function admitDiscussionInvitationTargets(actionId: ActionId, input: unknown, ctx: ActionExecutorContext,
    snapshot: ActionExecutorContext['sessionTargetsV1']): Promise<ActionExecuteFailure | null> {
    if (actionId !== 'discussion.create' && actionId !== 'discussion.invite') return null;
    if (snapshot) {
      if (snapshot.targets.some(target => !ctx.serverId || !isSameHome(target.serverId, ctx.serverId, ctx))) {
        return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
      }
      for (const target of snapshot.targets) {
        const failure = await admitCredentialScope(actionId, { ...ctx, serverId: target.serverId }, { sessionId: target.sessionId }, false, true);
        if (failure) return failure;
      }
    }
    if (actionId === 'discussion.create' && readRecord(input).participants !== undefined
      && !DiscussionInitialParticipantsV1Schema.safeParse(readRecord(input).participants).success) {
      return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
    }
    return null;
  }

  function readWorkspaceWriteAdmission(
    spec: ActionSpec,
    input: unknown,
    ctx: ActionExecutorContext,
  ): ActionExecuteFailure | { ok: true; asksForWrite: boolean } {
    let currentWorkspaceWrites: RoleWorkspaceWritesV1 | undefined;
    try { currentWorkspaceWrites = deps.getCurrentWorkspaceWrites?.(); }
    catch (error) {
      return withActionFailureCauseDiagnostic({ ok: false as const, errorCode: 'role_policy_unavailable', error: 'role_policy_unavailable' },
        error, 'action.role_policy.read');
    }
    const admission = resolveWorkspaceWriteActionAdmissionV1({
      spec, actionInput: input, workspaceWrites: ctx.workspaceWrites, currentWorkspaceWrites,
      agentCaller: isAgentCaller(ctx), isReadOnlyWorkspaceShellCommand: deps.isReadOnlyWorkspaceShellCommand,
    });
    return admission.ok ? admission : { ok: false, errorCode: admission.errorCode, error: admission.errorCode };
  }

  function pluginActionCallerPolicyFailure(
    spec: ActionSpec,
    ctx: ActionExecutorContext,
  ): Extract<ActionExecuteResult, Readonly<{ ok: false }>> | null {
    // Incumbent safe Actions without a caller policy retain their released
    // behavior. An explicit policy is authoritative regardless of safety.
    if (ctx.surface !== 'plugin' || (spec.safety === 'safe' && !spec.pluginCallerPolicy)) return null;
    return isPluginActionCallerPolicySatisfied(spec.pluginCallerPolicy, ctx.actionCaller)
      ? null
      : {
          ok: false,
          errorCode: 'plugin_action_caller_forbidden',
          error: 'plugin_action_caller_forbidden',
        };
  }

  async function isApprovalExecutionOriginCurrentForRequest(args: Readonly<{
    request: ApprovalRequest;
    replayArtifactId?: string;
    expectedOriginServerId?: string | null;
    expectedServerIdentityId?: string | null;
    signal?: AbortSignal;
    reportStale?: ReportApprovalOriginStale;
    onVerifiedDaemonReplayHome?: (homeId: string) => void;
    onVerifiedPreparedBrowserReplay?: Parameters<NonNullable<ActionExecutorDeps['isApprovalExecutionOriginCurrent']>>[0]['onVerifiedPreparedBrowserReplay'];
    onVerifiedWorkflowTaskStart?: Parameters<NonNullable<ActionExecutorDeps['isApprovalExecutionOriginCurrent']>>[0]['onVerifiedWorkflowTaskStart'];
    onVerifiedWorkflowDeploymentOwners?: Parameters<NonNullable<ActionExecutorDeps['isApprovalExecutionOriginCurrent']>>[0]['onVerifiedWorkflowDeploymentOwners'];
    onVerifiedCanvasDiscussionReplay?: Parameters<NonNullable<ActionExecutorDeps['isApprovalExecutionOriginCurrent']>>[0]['onVerifiedCanvasDiscussionReplay'];
  }>): Promise<boolean> {
    const stale = (reason: ApprovalStaleReason) => { args.reportStale?.(reason); return false; };
    if (args.request.v !== 2) return stale('origin_version');
    if (!deps.isApprovalExecutionOriginCurrent) return stale('currentness_owner_unavailable');
    const origin = ApprovalExecutionOriginV1Schema.safeParse(args.request.executionOriginV1);
    if (
      !origin.success
      || (origin.data.surface === 'api' && (
        origin.data.externalActionExecutionAuthorization === undefined
        || origin.data.externalActionInputSignature === undefined
      ))
    ) {
      return stale('origin_invalid');
    }
    if (origin.data.actionId !== args.request.actionId) return stale('origin_action_changed');
    if (args.expectedOriginServerId !== undefined && args.expectedOriginServerId !== origin.data.serverId
      && args.expectedOriginServerId !== origin.data.serverIdentityId
      || args.expectedServerIdentityId !== undefined && args.expectedServerIdentityId !== origin.data.serverIdentityId) return stale('home_changed');
    const currentness = await classifyApprovalExecutionOriginCurrentness({
      check: async reportStale => await deps.isApprovalExecutionOriginCurrent!({
        origin: origin.data,
        request: args.request,
        ...(args.replayArtifactId === undefined ? {} : { replayArtifactId: args.replayArtifactId }),
        ...(args.signal ? { signal: args.signal } : {}),
        reportStale,
        onVerifiedDaemonReplayHome: args.onVerifiedDaemonReplayHome,
        onVerifiedPreparedBrowserReplay: args.onVerifiedPreparedBrowserReplay,
        onVerifiedWorkflowTaskStart: args.onVerifiedWorkflowTaskStart,
        onVerifiedWorkflowDeploymentOwners: args.onVerifiedWorkflowDeploymentOwners,
        onVerifiedCanvasDiscussionReplay: args.onVerifiedCanvasDiscussionReplay,
      }),
    });
    if (currentness.status === 'requester_home_unavailable' || currentness.status === 'read_failed') {
      throw currentness.error;
    }
    if (currentness.status === 'stale') {
      if (!currentness.failureCause) return stale(currentness.reason);
      args.reportStale?.(currentness.reason, currentness.failureCause);
      return false;
    }
    // The person approved the exact Action and input. A later Run input
    // occurrence does not withdraw that approval; the requester admission above does.
    return true;
  }

  async function readMatchingApprovalRequestReceipt(args: Readonly<{
    artifactId: string;
    serverId: string | null;
    request: ApprovalRequest;
  }>): Promise<ApprovalRequest | null> {
    try {
      const persisted = StoredApprovalRequestSchema.safeParse(await deps.approvalsGet?.({
        artifactId: args.artifactId, serverId: args.serverId,
      }));
      if (persisted.success && sameStrictJsonValue(persisted.data, JSON.parse(JSON.stringify(args.request)))) {
        return persisted.data;
      }
    } catch { /* An unreadable or different receipt cannot establish a committed write. */ }
    return null;
  }

  /** Continue only after the Home acknowledges this consent or returns the exact committed decision. */
  async function writeApprovedDecision(
    artifactId: string, request: ApprovalRequest, serverId: string | null, context: ActionExecutorContext,
  ): Promise<ActionExecuteFailure | null> {
    if (!deps.approvalsUpdate) return createApprovalNotSupportedFailureV1(APPROVAL_NOT_SUPPORTED_REASONS_V1.continuationUnavailable);
    let updated: unknown;
    try {
      updated = await deps.approvalsUpdate({ artifactId, request, serverId, context });
    } catch (error) {
      updated = { ok: false, ...normalizeActionExecutorThrownError(error) };
    }
    const failure = readActionFailureEnvelope(updated);
    if (!failure) return null;
    const persisted = await readMatchingApprovalRequestReceipt({ artifactId, serverId, request });
    if (persisted && !isHistoricalPublishApprovalRequestV2(persisted)) return null;
    return failure.errorCode === 'action_failed' ? approvalContextUnavailable() : failure;
  }

  function isApprovalResultReceivingContext(origin: ApprovalSessionResultRequest['executionOriginV1'], context: ActionExecutorContext) {
    return Boolean(origin.accountId)
      && context.runtimeAccountId === origin.accountId
      && (context.serverIdentityId ?? context.serverId) === (origin.serverIdentityId ?? origin.serverId);
  }

  /** The one publication of a finished request's result to the Session that asked, for built-in and plugin Actions. */
  async function deliverApprovalSessionResult(artifactId: string, request: ApprovalSessionResultRequest,
    context: ApprovalResultPublicationContext, writeDelivery: (delivery: SessionInputAdmissionResultV1) => Promise<unknown> | undefined,
    afterDelivery?: (delivery: SessionInputAdmissionResultV1,
      send: (result: Readonly<Record<string, unknown>>, inputId: string) => Promise<unknown>) => void,
  ): Promise<ActionExecuteFailure | Readonly<{ delivery: SessionInputAdmissionResultV1 }> | null> {
    const origin = request.executionOriginV1;
    // The destination is the admitted caller, never an Action operand or the
    // deciding person's current Session. Keep the receiving Account/Home.
    if (!isApprovalResultReceivingContext(origin, context)) {
      return { ok: false, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' };
    }
    // A host retries only a result whose own route was away. A present person may also send a refused or unknown one again.
    if (request.delivery
      && !(origin.requesterSessionMachineId && canReplayApprovalResultDeliveryV1(request.delivery))
      && !(context.authority === 'present_user' && canSendApprovalResultAgainV1(request.delivery))) {
      return { delivery: request.delivery };
    }
    const recordDelivery = async (delivery: SessionInputAdmissionResultV1) => {
      // A repeat that could not reach the computer says nothing about the earlier, possibly received copy.
      if (request.delivery?.status === 'outcomeUnknown' && isApprovalResultRouteRefusalV1(delivery)) {
        return { delivery: request.delivery };
      }
      try {
        await writeDelivery(delivery);
      } catch {
        // The transport's receipt still answers this decision if Artifact storage is unavailable.
      }
      return { delivery };
    };
    const localId = `${APPROVAL_RESULT_LOCAL_ID_PREFIX}${artifactId}`;
    const requireOwnBoundResultKey = request.v === 2 && isRequesterAppSessionAccessV1(request);
    const binding = origin.externalActionExecutionAuthorization?.binding;
    const recipient = origin.runId && !requireOwnBoundResultKey
      && !(binding?.custodianAccountId && binding.accountId !== binding.custodianAccountId)
      && !isSharedRequesterActionV1({ actionRequestAttributionV1: origin.actionRequestAttributionV1, runtimeAccountId: origin.accountId })
      ? { kind: 'execution_run' as const, runId: origin.runId }
      : undefined;
    let publication: unknown;
    try {
      publication = await deps.approvalRequestOutcomePublication?.({ artifactId, request, context, recipient });
    } catch (error) {
      if (context.onUnconsumedFailure?.(error)) return null;
      const failure = normalizeActionExecutorThrownError(error, 'approval.result.delivery');
      // The Home can also refuse an offline computer as a whole call, before it forwards anything.
      return await recordDelivery(isApprovalResultRouteUnavailableV1(failure.errorCode) || isMachineRequestReachabilityFailureV1(error)
        ? projectApprovalResultDeliveryV1({ ok: false, ...failure }, localId)
        : projectThrownApprovalResultDeliveryV1(error, localId));
    }
    if (publication != null) {
      const outcome = readApprovalReplayResult(publication);
      // The origin publisher answers with its own decision result and receipt.
      if (!outcome.ok) {
        if (context.onUnconsumedFailure?.(outcome.failureCause ?? outcome)) return null;
        return await recordDelivery(projectApprovalResultDeliveryV1(outcome, localId));
      }
      const delivered = SessionInputAdmissionResultV1Schema.safeParse(readRecord(outcome.result).delivery);
      if (delivered.success) return { delivery: delivered.data };
    }
    if (!deps.sessionSendMessage) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.message.send' };
    const observed = buildApprovalDecisionResult(request);
    if (!observed.ok) return observed;
    const requestedAction = { v: 1, kind: 'enqueue' } as const;
    const { sessionSendMessage } = deps;
    const sessionId = origin.caller.sessionId;
    // The result is owed to the requester: the deciding person leaving does not stop it.
    let destination = recipient;
    let admissionUnconfirmed = false;
    const onUnconfirmedAdmissionError = context.onUnconsumedFailure
      ? (error: unknown) => {
        if (context.onUnconsumedFailure?.(error)) admissionUnconfirmed = true;
      }
      : undefined;
    const send = (result: Readonly<Record<string, unknown>>, inputId: string) => {
      const message = buildApprovalSessionResultMessage(artifactId, request, result);
      return sessionSendMessage({
        ...(requireOwnBoundResultKey ? { requireOwnBoundResultKey: true } : {}),
        ...(onUnconfirmedAdmissionError ? { onUnconfirmedAdmissionError } : {}),
        context: {
          surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' },
          runtimeAccountId: context.runtimeAccountId, serverId: context.serverId,
          serverIdentityId: context.serverIdentityId,
          // Resume the admitted requester's work, not the deciding person's cause.
          ...(origin.actionRequestAttributionV1 ? { actionRequestAttributionV1: origin.actionRequestAttributionV1 } : {}),
          // Keep restricted transports restricted without borrowing the
          // reviewer's permission intent, focus or confirmation.
          externalActionExecutionAuthorization: context.externalActionExecutionAuthorization,
          externalActionCredential: context.externalActionCredential,
          rpcSessionAuthorization: context.rpcSessionAuthorization,
        },
        sessionId,
        message,
        ...(destination ? { recipient: destination } : {}),
        authoredInput: { sessionId, message, localId: inputId,
          ...(destination ? { recipient: destination } : {}), requestedAction, reply: 'none' },
        inputAdmission: buildTrustedHostSessionInputAdmissionV1('mcp', origin.actionRequestAttributionV1),
        // Ordinary host input carries no question/reply correlation or human
        // permission intent. The existing Pending identity joins retries even
        // after this result has materialized.
        localId: inputId, requestedAction,
        actionCaller: { kind: 'host' }, callerSurface: 'mcp', reply: 'none',
        serverId: context.serverId ?? origin.serverId,
      });
    };
    const result = readRecord(observed.result);
    async function sendResult(): Promise<SessionInputAdmissionResultV1> {
      try {
        return projectApprovalResultDeliveryV1(await send(result, localId), localId);
      } catch (error) {
        onUnconfirmedAdmissionError?.(error);
        return projectThrownApprovalResultDeliveryV1(error, localId);
      }
    }

    let delivery = await sendResult();
    // Pending's deterministic local ID can be replayed after lost custody confirmation.
    if (admissionUnconfirmed) return null;
    // Pending's local ID belongs to one target. A proven pre-admission refusal allows the original Session to take it.
    if (destination && delivery.status === 'rejected' && delivery.effectAttempted === false
      && delivery.failureCause?.errorCode === 'execution_run_not_running') {
      destination = undefined;
      delivery = await sendResult();
      if (admissionUnconfirmed) return null;
    }
    const receipt = await recordDelivery(delivery);
    afterDelivery?.(delivery, send);
    return receipt;
  }

  /** A plugin Action's decision owner holds the finished request and its writer; the publication stays this one. */
  const publishTargetApprovalResult = (context: ApprovalResultPublicationContext): NonNullable<Parameters<NonNullable<ActionExecutorDeps['targetActionApprovalReplay']>>[0]['publishResult']> =>
    async ({ artifactId, request, writeDelivery }) => {
      // A signed effect receiver answers the deciding Account, which publishes instead.
      if (context.externalActionExecutionAuthorization || !hasDeferredTargetApprovalSessionResult(request)
        || !isApprovalRequestV2TerminalStatus(request.status)) return undefined;
      const settled = await deliverApprovalSessionResult(artifactId, request, context, writeDelivery);
      return settled && 'delivery' in settled ? settled.delivery : undefined;
    };

  /**
   * Terminal approvals publish through their originating input owner, including receipt replays.
   * A failure means the run itself is not proven; once the run record is terminal, delivery to
   * the asking Session is answered as its own receipt and never replaces that record.
   */
  async function settleApprovalExecutionPublication(artifactId: string, request: ApprovalRequest,
    context: ApprovalResultPublicationContext, replayAcknowledgement?: ActionExecuteResult,
  ): Promise<ActionExecuteFailure | Readonly<{ delivery: SessionInputAdmissionResultV1 }> | null> {
    if (isHistoricalPublishApprovalRequestV2(request)) {
      // A saved withdrawal has no execution outcome to publish for retired Publish.
      if (request.status === 'canceled' || request.status === 'rejected') return null;
      return { ok: false, effectAttempted: false, errorCode: 'approval_stale', error: 'approval_stale' };
    }
    if (hasDeferredApprovalSessionResult(request)) {
      const origin = request.executionOriginV1;
      if (origin.caller.kind === 'session') {
        // A signed effect receiver returns its receipt to the deciding Account;
        // that scoped root cannot authorize an unrelated Session input.
        if (context.externalActionExecutionAuthorization) return null;
        if (request.status === 'open'
          || (request.status === 'approved' && !request.execution && isApprovalRequestExecutionApproved(request))) {
          // Accepted/blocking replays can still be waiting on another approval.
          // Only an execution acknowledgement warrants observing its receipt.
          if (!replayAcknowledgement?.ok) return null;
          const ackRecord = readRecord(replayAcknowledgement.result);
          if (!ackRecord.execution) return null;
          const ackDelivery = SessionInputAdmissionResultV1Schema.safeParse(ackRecord.delivery);
          if (typeof ackRecord.status === 'string'
            && isApprovalRequestV2TerminalStatus(ackRecord.status)
            && ackDelivery.success
            && !(origin.requesterSessionMachineId && canReplayApprovalResultDeliveryV1(ackDelivery.data))) {
            // The destination is the admitted caller, never an Action operand or the
            // deciding person's current Session. Keep the receiving Account/Home.
            if (!isApprovalResultReceivingContext(origin, context)) {
              return { ok: false, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' };
            }
            return { delivery: ackDelivery.data };
          }
          return await observeApprovalReplayOutcome({
            readRequest: async () => deps.approvalsGet
              ? await deps.approvalsGet({ artifactId, serverId: context.serverId ?? null }) : null,
            failure: approvalContextUnavailable(),
            observe: observed => settleApprovalExecutionPublication(artifactId, observed, context),
          });
        }
        if (!isApprovalRequestV2TerminalStatus(request.status)) return null;
        return await deliverApprovalSessionResult(artifactId, request, context, delivery => deps.approvalsUpdate?.({
          artifactId, request: { ...request, delivery }, serverId: context.serverId ?? origin.serverId, expectedStatus: request.status,
        }), (delivery, send) => {
          if (request.actionId !== MANAGED_ACQUIRE_ACTION_ID_V1 || request.status !== 'executed' || !request.execution?.ok
            || (delivery.status !== 'accepted' && delivery.status !== 'alreadyAccepted' && delivery.status !== 'held')) return;
          // The receipt request can finish while the admitted Machine operation is still running.
          void continueManagedAgentAcquireApproval({
            homeId: request.settledReceiptV1?.managedAgentStartHomeId, result: request.execution.result, deps,
            context: { surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' },
              runtimeAccountId: origin.accountId, serverId: context.serverId ?? origin.serverId ?? undefined,
              serverIdentityId: context.serverIdentityId ?? origin.serverIdentityId ?? undefined,
              actionRequestId: origin.requestId ?? artifactId },
            deliver: update => send(update, `${APPROVAL_RESULT_LOCAL_ID_PREFIX}${artifactId}:${update.kind}`),
          }).catch(() => { /* The operation remains readable if its source Session is unreachable. */ });
        });
      }
    }
    if (request.v !== 2 || request.actionId !== 'discussion.reply'
      || (request.status !== 'failed' && request.status !== 'outcome_unknown')
      || request.decision?.kind !== 'approve' || request.execution?.ok !== false) return null;
    const origin = request.executionOriginV1;
    const returned = origin.discussionReplyReturn;
    // Non-Session Workflow results retain their invocation-owned settlement.
    if (!returned || 'kind' in returned || (returned.workflow && request.status === 'outcome_unknown')) return null;
    const classified = classifySessionMessageReplyPublicationFailureV1(
      request.status === 'outcome_unknown' ? 'outcome_unknown' : request.execution.errorCode, 'action_admission');
    if (!classified) return null;
    // A finished approval never posts again. Only a Workflow return keeps its own recovery.
    const failure = returned.workflow ? classified : { ...classified, retryable: false };
    if (resolveHostStampedAuthority(context) !== 'present_user') {
      return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
    }
    const sessionId = origin.sessionId ?? (origin.caller.kind === 'session' ? origin.caller.sessionId : undefined);
    // Settling dropped the approved input; its receipt keeps the answer's address.
    const { discussionId, discussionReply } = request.settledReceiptV1 ?? {};
    if (!sessionId || !discussionId || !discussionReply) {
      return { ok: false, errorCode: 'approval_invalid', error: 'approval_invalid' };
    }
    if (!deps.sessionMessageReply) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.message.reply' };
    const response = await deps.sessionMessageReply({ context, sessionId, requestLocalId: returned.requestLocalId,
      serverId: origin.serverIdentityId ?? origin.serverId, ...(context.signal ? { signal: context.signal } : {}),
      reviewDecision: { kind: 'discussion_publication', discussionId,
        messageId: discussionReply.messageId, ...(returned.acceptedTurnId ? { acceptedTurnId: returned.acceptedTurnId } : {}),
        approvalArtifactId: artifactId, publication: { kind: 'failed', failure } } });
    const transportFailure = readActionFailureEnvelope(response);
    if (transportFailure) return transportFailure;
    const settled = SessionMessageReplyMutationResultV1Schema.safeParse(response);
    if (!settled.success) return invalidActionOutputFailure(settled.error);
    if (!settled.data.ok) {
      // The answer arrived after all, so its question already carries it; the approval keeps its unknown outcome.
      if (request.status === 'outcome_unknown' && settled.data.error !== 'unavailable') return null;
      const errorCode = settled.data.error === 'unavailable' ? 'approval_context_unavailable' : 'approval_stale';
      return { ok: false, errorCode, error: errorCode };
    }
    return null;
  }

  /** The computer ran a forwarded decision and answered; the deciding app then sends the result to the Session that asked. */
  async function settleForwardedApprovalDecision(artifactId: string, request: ApprovalRequest,
    context: ActionExecutorContext, forwarded: ActionExecuteResult): Promise<ActionExecuteResult> {
    if (!forwarded.ok || !hasDeferredApprovalSessionResult(request)) return forwarded;
    const settled = await settleApprovalExecutionPublication(artifactId, request, context, forwarded);
    if (settled && 'ok' in settled) return settled;
    return withApprovalResultDeliveryV1(forwarded, settled?.delivery);
  }

  type BlockingApprovalArgs = Readonly<{
    artifactId: string; request: ApprovalRequest; actionId: ActionId; ctx: ActionExecutorContext;
    recordedExecutionOnly?: true;
    retainHostOperationApproval?: boolean;
    retainedInvocation?: boolean;
    hostApprovalLifetime?: ActionExecutorDeps['hostActionApprovalLifetime'];
    retainedPluginPublication?: boolean;
  }>;
  type BlockingApprovalResult = ActionExecuteResult | Readonly<{ kind: 'approved'; request: ApprovalRequest;
    context: ActionExecutorContext; tokenExecution?: import('./blockingApprovalCoordinator.js').BlockingApprovalTokenExecution }>;

  async function awaitBlockingApproval(args: BlockingApprovalArgs & Readonly<{ recordedExecutionOnly: true }>): Promise<ActionExecuteResult>;
  async function awaitBlockingApproval(args: BlockingApprovalArgs): Promise<BlockingApprovalResult>;
  async function awaitBlockingApproval(args: BlockingApprovalArgs): Promise<BlockingApprovalResult> {
    const { artifactId, request, actionId, ctx, retainHostOperationApproval, hostApprovalLifetime, retainedPluginPublication, retainedInvocation } = args;
    if (!deps.approvalsWaitForDecision || !deps.approvalsUpdate) {
      return createApprovalNotSupportedFailureV1(APPROVAL_NOT_SUPPORTED_REASONS_V1.continuationUnavailable);
    }

    const effectiveServerId = normalizeId(ctx.serverId) || null;
    ctx.operationOwnerUpdate?.update({ progress: { phase: 'waiting_for_approval', label: 'Waiting for approval',
      approval: { kind: 'approval_request_created', artifactId, actionId } } });
    let decision: Awaited<ReturnType<NonNullable<ActionExecutorDeps['approvalsWaitForDecision']>>>;
    try {
      decision = await deps.approvalsWaitForDecision({
        artifactId,
        request,
        serverId: effectiveServerId,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      });
    } catch (error) {
      const refusal = !ctx.signal?.aborted && parseActionExecuteFailure(error);
      if (refusal) return refusal;
      // An ordinary transport observer may leave the durable request for
      // another authenticated surface. A Session-turn Action cannot: once
      // its admitted source lifetime ends, no originating tool invocation
      // remains to receive or execute the decision, so settle that request.
      if (ctx.signal?.aborted && !retainHostOperationApproval) {
        if (ctx.sessionInputSource === undefined && !retainedInvocation) {
          return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
        }
        decision = { decision: 'canceled', request };
      } else {
        // Only an explicitly retained host intent owns withdrawal when it
        // ends. The incumbent transition/CAS below refuses cancellation if
        // a decision or effect claim already won the race.
        if (!retainHostOperationApproval || !hostApprovalLifetime || !('actionId' in hostApprovalLifetime)
            || !ctx.signal?.aborted) throw error;
        if (retainedPluginPublication && hostApprovalLifetime.surface === 'plugin'
          && hostApprovalLifetime.isRetired?.()) {
          // Retirement detaches this waiter. The existing retained
          // obligation may reconstruct and rejoin; it is not a refusal.
          return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
        }
        decision = { decision: 'canceled', request };
      }
    } finally {
      // Consent, rejection, cancellation and failed observation all leave
      // this hold. The retained domain owner supplies its next progress.
      ctx.operationOwnerUpdate?.update({ progress: {} });
    }

    if (decision.decision === 'reject' || decision.decision === 'canceled') {
      const nowRejected = Date.now();
      // Settled approval input custody, the blocking sibling of the
      // deferred settlement writes: a refused request has no replay left,
      // so the durable record keeps only the observation projection.
      const nextRequest: ApprovalRequest = {
        ...settleApprovalRequestReplayInputs(decision.request),
        status: decision.decision === 'reject' ? 'rejected' : 'canceled',
        updatedAtMs: Math.max(nowRejected, decision.request.updatedAtMs),
        ...(decision.decision === 'reject'
          ? { decision: { kind: 'reject' as const, decidedAtMs: nowRejected } }
          : {}),
      };
      if (decision.request.status === 'open') {
        const updated = await deps.approvalsUpdate({ artifactId, request: nextRequest, serverId: effectiveServerId,
          ...(retainedInvocation || args.recordedExecutionOnly ? { expectedStatus: 'open' as const } : {}) });
        const updateFailure = readActionFailureEnvelope(updated);
        if (updateFailure) return updateFailure;
      }
      const errorCode = decision.decision === 'reject' ? 'approval_rejected' : 'approval_canceled';
      return { ok: false, errorCode, error: args.recordedExecutionOnly
        ? decision.decision === 'reject' ? 'The secret was not entered. The person declined the request.'
          : 'The secret was not entered. The request was canceled.'
        : errorCode };
    }

    const recordedExecutionResult = buildActionExecuteResultFromRecordedApprovalExecution(decision.request);
    if (recordedExecutionResult) return recordedExecutionResult;
    if (args.recordedExecutionOnly) {
      return { ok: false, errorCode: 'confidential_choice_required', error: 'confidential_choice_required' };
    }

    const approvedRequest = decision.request.status === 'approved'
      ? decision.request
      : {
          ...decision.request,
          status: 'approved' as const,
          updatedAtMs: Math.max(Date.now(), decision.request.updatedAtMs),
          decision: { kind: 'approve' as const, decidedAtMs: Date.now() },
        };
    if (decision.request.status === 'open') {
      const approved = await deps.approvalsUpdate({ artifactId, request: approvedRequest, serverId: effectiveServerId,
        ...(retainedInvocation ? { expectedStatus: 'open' as const } : {}) });
      const approvalFailure = readActionFailureEnvelope(approved);
      if (approvalFailure) return approvalFailure;
    }

    // Only the exact live decision continuation carries authenticated
    // authority. Artifact notifications and durable reads carry none.
    const continuationContext = decision.decisionAuthority === 'present_user'
      ? { ...ctx, authority: 'present_user' as const,
        ...(decision.requesterApprovalDecision ? { requesterApprovalDecision: decision.requesterApprovalDecision } : {}) }
      : ctx;

    ctx.onActionApprovalAccepted?.(artifactId);
    return { kind: 'approved', request: approvedRequest, context: continuationContext,
      ...(decision.tokenExecution ? { tokenExecution: decision.tokenExecution } : {}) };
  }

  async function executeApprovedActionForRequest(args: Readonly<{
    artifactId: string;
    request: ApprovalRequest;
    artifactServerId: string | null;
    expectedOriginServerId?: string | null;
    expectedServerIdentityId?: string | null;
    ctx: ActionExecutorContext;
    observeExecution?: boolean;
    /** The deciding host already read the CAS basis in this call. */
    skipInitialRead?: boolean;
    /** The open request whose revision the local decision and effect claim share. */
    claimFromOpen?: ApprovalRequest;
    /** A requester proposal records consent after the replay owner admits its key evidence. */
    writeApprovalAfterPreparation?: () => Promise<ActionExecuteFailure | null>;
    /** The deciding person's request. It withdraws only a claim that was never written; `ctx` carries the work's own signal. */
    claimSignal?: AbortSignal;
    preExecutionFailure?: ActionExecuteFailure;
    replayOutcomeUnknown?: ActionExecuteFailure;
    /**
     * Operands retained only by the admitted invocation. Input custody reads
     * them instead of the redacted Artifact; explicit blocking result custody
     * requires the same live continuation before minting a show-once result.
     */
    liveOnlyActionArgs?: unknown;
    tokenExecution?: import('./blockingApprovalCoordinator.js').BlockingApprovalTokenExecution;
    /** Restrictive field currentness retained only by the original blocking UI invocation. */
    retainedPluginSettingsIntent?: () => boolean;
    /** Canonical creation/rejoin matched this native publication's exact subject. */
    // Only canonical-creation call sites may pass this flag.
    retainedPluginPublication?: boolean;
    /** Page values stay with the original blocking invocation, never durable approval replay. */
    retainedWidgetAreaContext?: ActionExecutorContext['widgetAreaContext'];
    retainedSideChatUiRoute?: ActionExecutorContext['sideChatUiRouteV1'];
    retainedPublicProfileAction?: ActionExecutorContext['publicProfilePreparedAction'];
    retainedPublicProfilePreview?: ActionExecutorContext['publicProfilePreviewResult'];
    continuesLiveWorkflow?: true;
    /** Exact host-retained effect: approval resumes it without reopening requester custody. */
    retainedExecution?: () => Promise<ActionExecuteResult>;
    privateSecretContinuation?: PrivateSecretContinuationV1;
    privateActionInputContinuation?: PrivateActionInputContinuationV1;
  }>): Promise<
    | Readonly<{ ok: true; request: ApprovalRequest; exec: ActionExecuteResult; delivery?: SessionInputAdmissionResultV1;
        authorityRetirementReceipt?: AccountAuthorityRetirementReceipt }>
    | ActionExecuteFailure
  > {
    if (isHistoricalPublishApprovalRequestV2(args.request)) {
      return { ok: false, effectAttempted: false, errorCode: 'approval_stale', error: 'approval_stale' };
    }
    // Factory-bound live plugin invocations and original native Workflow
    // operations retain their admitted source. Durable replay keeps ordinary
    // daemon-origin checks; never reconstruct an occurrence from the Artifact.
    const lifetime = deps.hostActionApprovalLifetime;
    const operationOrigin = args.request.v === 2 ? args.request.executionOriginV1 : undefined;
    const readinessRole = readSessionAgentReadinessRoleV1(args.request.actionId);
    const readinessParent = readinessRole
      ? readHostReviewedChildRootV1(args.ctx, args.request.actionId, args.request.actionArgs) : null;
    const originalAuthorization = args.ctx.externalActionExecutionAuthorization;
    const originAuthorization = operationOrigin?.externalActionExecutionAuthorization;
    const retainedReadinessParent = readinessParent && isSessionAgentReadinessRootActionIdV1(readinessParent.actionId)
      && args.ctx.operationAcceptance?.actionId === readinessParent.actionId
      && originalAuthorization?.token === originAuthorization?.token
      && sameStrictJsonValue(originalAuthorization?.binding ?? null, originAuthorization?.binding ?? null)
      ? readinessParent : null;
    // The original native operation already owns admitted work. A Workflow
    // continuation must retain its exact caller and invocation, never borrow a
    // deciding caller's ports or reconstruct authority from editable content.
    const retainsHostOperation = Boolean(lifetime && 'operationId' in lifetime
      && args.ctx.signal === lifetime.signal
      && args.ctx.operationAcceptance?.operationId === lifetime.operationId
      && operationOrigin?.authority === 'account_automation'
      && operationOrigin.requestId === args.ctx.actionRequestId
      && args.request.v === 2 && args.request.approval?.flow === 'blocking'
      && (args.ctx.actionCaller?.kind === 'host' && operationOrigin.caller.kind === 'host'
        || args.ctx.actionCaller?.kind === 'workflowRun' && operationOrigin.caller.kind === 'workflowRun'
          && (args.ctx.operationAcceptance?.actionId === args.request.actionId || retainedReadinessParent !== null)
          && operationOrigin.actionId === args.request.actionId
          && args.ctx.surface === operationOrigin.surface
          && Boolean(args.ctx.serverId && args.ctx.runtimeAccountId)
          && args.ctx.serverId === operationOrigin.serverId
          && args.ctx.serverIdentityId === operationOrigin.serverIdentityId
          && args.ctx.runtimeAccountId === operationOrigin.accountId
          && sameStrictJsonValue(projectApprovalExecutionOriginCaller(args.ctx.actionCaller), operationOrigin.caller)));
    const continuesLiveOperation = Boolean(args.continuesLiveWorkflow
      && args.ctx.operationAcceptance?.actionId === args.request.actionId
      && args.request.v === 2
      && operationOrigin?.actionId === args.request.actionId
      && operationOrigin.requestId === args.ctx.actionRequestId
      && args.ctx.serverId === operationOrigin.serverId
      && args.ctx.runtimeAccountId === operationOrigin.accountId);
    const retainedPluginContext = lifetime && 'actionId' in lifetime && lifetime.surface === 'plugin'
      && args.request.v === 2 && args.request.approval?.flow === 'blocking'
      && lifetime.actionId === args.request.actionId && args.ctx.signal === lifetime.signal
      && args.ctx.surface === 'plugin' && args.ctx.actionCaller?.kind === 'plugin'
      && (args.retainedPluginPublication || args.ctx.actionRequestId === args.request.executionOriginV1.requestId
        && args.ctx.serverId === args.request.executionOriginV1.serverId
        && args.ctx.runtimeAccountId === args.request.executionOriginV1.accountId
        && sameStrictJsonValue(projectApprovalExecutionOriginCaller(args.ctx.actionCaller), args.request.executionOriginV1.caller))
      && !args.ctx.externalActionExecutionAuthorization && !args.ctx.externalActionCredential
      ? { context: args.ctx, lifetime } : null;
    let replayHome: string | undefined;
    let preparedBrowserRules: ActionExecutorContext['preparedBrowserRules'];
    let verifiedWorkflowTaskStart: ActionExecutorContext['admittedTaskStart'];
    let verifiedWorkflowDeploymentOwners: Pick<ActionExecutorContext, 'automaticDeploymentOwner' | 'automaticDeploymentSourceOwner'> | undefined;
    let bindCanvasDiscussionReplay: (<T extends ActionExecutorContext>(context: T) => T) | undefined;
    const isOriginCurrent = async (request: ApprovalRequest, reportStale: ReportApprovalOriginStale) => {
      if (args.retainedExecution) {
        const current = !args.ctx.signal?.aborted;
        if (!current) reportStale('live_invocation_unavailable');
        return current;
      }
      if (retainsHostOperation && args.ctx.actionCaller?.kind === 'workflowRun') {
        const current = args.ctx.signal?.aborted === false;
        if (!current) reportStale('live_invocation_unavailable');
        return current;
      }
      if (!retainedPluginContext) return await isApprovalExecutionOriginCurrentForRequest({ request, reportStale,
        replayArtifactId: args.artifactId,
        expectedOriginServerId: args.expectedOriginServerId ?? args.artifactServerId,
        onVerifiedDaemonReplayHome: homeId => { replayHome = homeId; },
        ...(!args.continuesLiveWorkflow ? { onVerifiedPreparedBrowserReplay: rules => { preparedBrowserRules = rules; } } : {}),
        onVerifiedWorkflowTaskStart: start => { verifiedWorkflowTaskStart = start; },
        onVerifiedWorkflowDeploymentOwners: owners => { verifiedWorkflowDeploymentOwners = owners; },
        onVerifiedCanvasDiscussionReplay: bind => { bindCanvasDiscussionReplay = bind; },
        ...(args.expectedServerIdentityId !== undefined ? { expectedServerIdentityId: args.expectedServerIdentityId } : {}),
        ...(args.ctx.signal ? { signal: args.ctx.signal } : {}),
      });
      const { lifetime } = retainedPluginContext;
      const current = !lifetime.signal.aborted && await lifetime.isCurrent() && !lifetime.signal.aborted;
      if (!current) reportStale('live_invocation_unavailable');
      return current;
    };
    const { approvalsUpdate } = deps;
    if (!approvalsUpdate) {
      return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:approvals' };
    }

    const executionOutcomeUnknown = projectApprovalExecutionOutcomeUnknownV1;
    const finishExecution = async (request: ApprovalRequest, exec: ActionExecuteResult) => {
      try {
        const settled = await settleApprovalExecutionPublication(args.artifactId, request, args.ctx);
        if (settled && 'ok' in settled) return settled;
        return { ok: true as const, request, exec, ...(settled ? { delivery: settled.delivery } : {}) };
      } catch (error) {
        // The terminal Artifact receipt is already durable. Delivery throws are
        // settled as receipts; any other throw here leaves the outcome uncertain
        // without re-entering the generic pre-execution failure path.
        return executionOutcomeUnknown({ ok: false, ...normalizeActionExecutorThrownError(error, 'approval.settlement') });
      }
    };
    if (args.replayOutcomeUnknown) return observeApprovalReplayOutcome({
      readRequest: async () => deps.approvalsGet
        ? await deps.approvalsGet({ artifactId: args.artifactId, serverId: args.artifactServerId }) : null,
      failure: args.replayOutcomeUnknown,
      observe: finishExecution,
    });
    let approvalRecorded = !args.writeApprovalAfterPreparation;
    const persistExecutionFailure = async (
      request: ApprovalRequest,
      failure: ActionExecuteFailure,
      outcomeUnknown = false,
    ): Promise<
      | Readonly<{ ok: true; request: ApprovalRequest; exec: ActionExecuteResult }>
      | ActionExecuteFailure
    > => {
      if (!approvalRecorded) return { ...failure, effectAttempted: false };
      if (!outcomeUnknown && request.status === 'approved' && isRefusedApprovalDecision(failure)) {
        const refusal = { ...failure, effectAttempted: false as const };
        // The combined claim was never written, so the stored Ask is still open.
        if (args.claimFromOpen) return refusal;
        const reopened = reopenRefusedApprovalRequestV2(request);
        if (reopened) {
          try {
            const updateFailure = readActionFailureEnvelope(await approvalsUpdate({ artifactId: args.artifactId,
              request: reopened, serverId: args.artifactServerId, expectedStatus: 'approved' }));
            if (updateFailure) recordCaughtActionCause(updateFailure, 'approval.refusal.reopen');
          } catch (error) {
            recordCaughtActionCause(error, 'approval.refusal.reopen');
          }
          return refusal;
        }
      }
      // If preparation refuses before the combined claim, record the decision
      // through its ordinary owner so consent retains its existing recovery path.
      if (args.claimFromOpen && request.status === 'approved' && !outcomeUnknown) {
        // If the local deciding app left before claiming the effect, the same
        // open Ask remains available. A closed app cannot spend its consent.
        if (args.claimSignal?.aborted) return { ...failure, effectAttempted: false };
        const approvalFailure = await writeApprovedDecision(args.artifactId, request, args.artifactServerId, args.ctx);
        if (approvalFailure) return approvalFailure;
      }
      // Missing execution custody leaves consent available for the origin.
      // A transport-confirmed refusal before delivery can settle it here;
      // the expected-status write still protects a concurrent execution claim.
      if (!outcomeUnknown && request.status !== 'executing' && failure.effectAttempted === undefined) {
        return { ...failure, effectAttempted: false };
      }
      const executedAtMs = Date.now();
      // The claiming executor or a definitive pre-dispatch refusal owns this
      // receipt and the Action's declared settled-input projection.
      const settledRequest = settleApprovalRequestReplayInputs(request);
      const effectAttempted = failure.effectAttempted ?? (outcomeUnknown ? undefined : false);
      const execution = request.v === 2
          ? projectApprovalExecutionFailureV2({ request, failure, executedAtMs, effectAttempted })
          : {
              executedAtMs,
              ok: false,
              errorCode: failure.errorCode,
              error: failure.error,
            };
      const nextFailed: ApprovalRequest = settledRequest.v === 2
        ? { ...settledRequest, status: outcomeUnknown && effectAttempted !== false ? 'outcome_unknown' : 'failed',
            updatedAtMs: Math.max(executedAtMs, request.updatedAtMs), execution }
        : { ...settledRequest, status: 'failed', updatedAtMs: Math.max(executedAtMs, request.updatedAtMs), execution };
      const persistenceFailure = async (fallback: ActionExecuteFailure) => {
        const persisted = await readMatchingApprovalRequestReceipt({
          artifactId: args.artifactId, serverId: args.artifactServerId, request: nextFailed,
        });
        if (persisted) return finishExecution(persisted, failure);
        // A pre-effect check may fail after the execution claim. Losing that
        // settlement acknowledgement cannot advertise an unclaimed retry.
        return effectAttempted || request.v === 2 && request.status === 'executing' || fallback.errorCode === 'invalid_transition'
          ? executionOutcomeUnknown(fallback) : fallback;
      };
      let updated: unknown;
      try {
        updated = await approvalsUpdate({
          artifactId: args.artifactId,
          request: nextFailed,
          serverId: args.artifactServerId,
          expectedStatus: request.status,
        });
      } catch (error) {
        return await persistenceFailure({ ok: false, ...normalizeActionExecutorThrownError(error, 'approval.settlement') });
      }
      const updateFailure = readActionFailureEnvelope(updated);
      return updateFailure ? await persistenceFailure(updateFailure) : finishExecution(nextFailed, failure);
    };

    if (!args.skipInitialRead) {
      let latestRaw: unknown;
      try {
        latestRaw = deps.approvalsGet
          ? await deps.approvalsGet({ artifactId: args.artifactId, serverId: args.artifactServerId })
          : null;
      } catch (error) {
        const failure = { ok: false as const, ...normalizeActionExecutorThrownError(error, 'approval.artifact_read') };
        if (args.request.status !== 'executing') {
          // This executor has issued no claim or dispatch. Preserve consent;
          // a later attempt still observes and respects another executor's CAS.
          return { ...failure, effectAttempted: false };
        }
        // An unreadable receipt cannot rule out another executor's claim.
        // The normal CAS writer either records that uncertainty or reports its
        // own persistence failure; it never publishes a false no-effect fact.
        return await persistExecutionFailure(args.request, executionOutcomeUnknown(failure), true);
      }
      const latestParsed = StoredApprovalRequestSchema.safeParse(latestRaw);
      const latestRequest = latestParsed.success ? latestParsed.data : null;
      if (latestRequest) {
        const forwardedRefusal = args.preExecutionFailure;
        if (latestRequest.status === 'open' && forwardedRefusal && isRefusedApprovalDecision(forwardedRefusal)
          && sameStrictJsonValue(latestRequest, reopenRefusedApprovalRequestV2(args.request))) {
          return { ...forwardedRefusal, effectAttempted: false };
        }
        const recordedExecutionResult = buildActionExecuteResultFromRecordedApprovalExecution(latestRequest);
        if (recordedExecutionResult) {
          return finishExecution(latestRequest, recordedExecutionResult);
        }
        if (latestRequest.v === 2 && latestRequest.status === 'executing') {
          return executionOutcomeUnknown();
        }
      }
    }
    // A Workflow Code tool resumes only in its original daemon invocation.
    // Durable approval replay has neither that broker nor its result recipient.
    if (!args.retainedExecution && args.request.v === 2
      && args.request.actionId === SESSION_TOOLS_CALL_ACTION_ID_V1
      && args.request.approval?.flow === 'blocking'
      && args.request.executionOriginV1.caller.kind === 'workflowRun') {
      return await persistExecutionFailure(args.request, {
        ...buildApprovalOriginFailure('live_invocation_unavailable'), effectAttempted: false,
      });
    }
    if (args.preExecutionFailure) {
      return await persistExecutionFailure(args.request, args.preExecutionFailure);
    }
    if (!isApprovalRequestActionReplayAdmitted(args.request, args.ctx)) {
      return await persistExecutionFailure(args.request, {
        ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters',
      });
    }
    const unavailableOrigin = readUnavailableApprovalReplayOrigin(args.request);
    if (unavailableOrigin && !retainedPluginContext) {
      return await persistExecutionFailure(args.request, unavailableOrigin);
    }
    const confidentialRequestAction = ActionIdSchema.safeParse(args.request.actionId);
    if (!args.privateSecretContinuation && !args.privateActionInputContinuation && confidentialRequestAction.success
      && requiresConfidentialActionChoice(confidentialRequestAction.data, args.request.preview)) {
      return await persistExecutionFailure(args.request, {
        ok: false, errorCode: 'confidential_choice_required', error: 'confidential_choice_required',
      });
    }
    // Private inputs and explicitly retained show-once results require the
    // original live invocation. Durable approval state cannot restore either
    // the private input or the lost result recipient.
    const custodyReplayActionId = ActionIdSchema.safeParse(args.request.actionId);
    const serviceStartReview = readNativeServiceStartApproval(args.request.actionId, args.request.actionArgs, args.request.preview);
    if (serviceStartReview?.ok === false) {
      return await persistExecutionFailure(args.request, serviceStartReview);
    }
    const custodySpec = custodyReplayActionId.success ? getActionSpec(custodyReplayActionId.data) : null;
    const liveApprovalInput = custodySpec !== null && requiresLiveApprovalInput(custodySpec, args.request.actionArgs);
    if (
      (liveApprovalInput
        || custodySpec?.approvalResultCustody === 'live_only' && isBlockingApprovalRequest(args.request))
      && !args.privateActionInputContinuation && (args.liveOnlyActionArgs === undefined
        || liveApprovalInput && args.ctx.signal?.aborted)
    ) {
      return await persistExecutionFailure(args.request, buildApprovalOriginFailure('live_invocation_unavailable'));
    }
    // `approvalsUpdate` has already claimed the open→approved transition at
    // the Artifact owner. A stale/non-transactional read may still project the
    // prior open row, so replay uses that successfully claimed approved value;
    // terminal rows discovered above remain authoritative and idempotent.
    let request = args.request;
    if (request.v === 2) {
      if ((isRequesterAppSessionAccessV1(request) || isRequesterAppCliSessionStartV1(request) || isRequesterAppHostedCheckNowV1(request)
        || isRequesterAppSecondOpinionV1(request))
        && !canDecideRequesterAppSessionApproval(request, args.ctx)) {
        return { ok: false, errorCode: 'present_user_required', error: 'present_user_required', effectAttempted: false };
      }
      // A predecessor request whose start selection was never recorded needs another Ask.
      if (!readWorkflowDiscussionReservation(request.actionId, request.executionOriginV1.caller)
        && readStartLaunchProfileIdV1(request.actionId, request.actionArgs) !== undefined
        && (!request.launchProfile || readNestedSessionStartKindV1(request.actionId) && !request.launchProfile.nested)) {
        return await persistExecutionFailure(request, { ...buildApprovalOriginFailure('launch_profile_unrecorded'), effectAttempted: false });
      }
      const admission = await admitApprovalRequesterReplayV1({ request, context: args.ctx });
      if (!admission.ok) return await persistExecutionFailure(request, admission);
      const approvalOrigin = ApprovalExecutionOriginV1Schema.safeParse(request.executionOriginV1);
      const isSessionActionApproval = approvalOrigin.success && approvalOrigin.data.caller.kind === 'session'
        && !request.requesterConfirmation;
      const isApiApproval = approvalOrigin.success && approvalOrigin.data.surface === 'api' && !request.requesterConfirmation;
      // Checked here against the installation that signed it: a reinstalled computer never signs as that one again.
      const endsWithItsInstallation = approvalOrigin.success && !request.requesterConfirmation
        && approvalOrigin.data.externalActionExecutionAuthorization !== undefined && resolveApprovalExecutor(request).kind === 'app';
      const approvedRequest = request;
      const currentness = await classifyApprovalExecutionOriginCurrentness({
        check: reportStale => isOriginCurrent(approvedRequest, reportStale) });
      if (currentness.status === 'requester_home_unavailable') return currentness.failure;
      if (currentness.status !== 'current') {
        return await persistExecutionFailure(request, buildApprovalOriginSettlement({ currentness,
          hasRequesterConfirmation: request.requesterConfirmation !== undefined,
          // A stopped source or revoked PAT credential settles its own Action here.
          endsWhenStale: reason => isSessionActionApproval && reason === 'session_changed'
            || (isApiApproval || endsWithItsInstallation) && reason === 'credential_changed'
            || args.retainedExecution !== undefined && reason === 'live_invocation_unavailable' }));
      }
    }
    const claimExecution = async (): Promise<
      Readonly<{ ok: true; request: ApprovalRequest; exec: ActionExecuteResult }> | ActionExecuteFailure | undefined
    > => {
      if (request.v !== 2) return;
      const executingRequest: ApprovalRequest = {
        ...request,
        status: 'executing',
        updatedAtMs: Math.max(Date.now(), request.updatedAtMs),
      };
      let claimed: unknown;
      let claimThrew = false;
      const signal = args.claimSignal;
      if (args.claimFromOpen && signal?.aborted) {
        return { ok: false, ...normalizeActionExecutorThrownError(signal.reason, 'approval.claim', 'cancelled'), effectAttempted: false };
      }
      try {
        claimed = await approvalsUpdate({
          artifactId: args.artifactId,
          request: executingRequest,
          serverId: args.artifactServerId,
          ...(args.claimFromOpen ? { expectedStatus: 'open' as const } : {}),
        });
      } catch (error) {
        claimThrew = true;
        claimed = { ok: false, ...normalizeActionExecutorThrownError(error) };
      }
      const claimFailure = readActionFailureEnvelope(claimed);
      if (claimFailure) {
        const writeNotCommitted = claimed !== null && typeof claimed === 'object'
          && 'writeCommitted' in claimed && claimed.writeCommitted === false;
        let persistedRaw: unknown;
        try {
          persistedRaw = deps.approvalsGet
            ? await deps.approvalsGet({ artifactId: args.artifactId, serverId: args.artifactServerId })
            : null;
        } catch {
          // An unreadable claim receipt cannot prove that execution custody
          // stayed unclaimed, including after a lost write acknowledgement.
          return executionOutcomeUnknown();
        }
        const persistedParsed = StoredApprovalRequestSchema.safeParse(persistedRaw);
        const persisted = persistedParsed.success ? persistedParsed.data : null;
        if (persisted) {
          const recordedExecutionResult = buildActionExecuteResultFromRecordedApprovalExecution(persisted);
          if (recordedExecutionResult) {
            return { ok: true, request: persisted, exec: recordedExecutionResult };
          }
          if (persisted.v === 2 && persisted.status === 'executing') {
            if (!writeNotCommitted && sameStrictJsonValue(persisted, JSON.parse(JSON.stringify(executingRequest)))) {
              return await persistExecutionFailure(persisted, executionOutcomeUnknown(claimFailure), true);
            }
            return executionOutcomeUnknown();
          }
          if (args.claimFromOpen && persisted.status === 'open'
            && sameStrictJsonValue(persisted, JSON.parse(JSON.stringify(args.claimFromOpen)))) {
            // The exact original row proves the combined claim never committed.
            // Preserve consent so the existing pre-effect recovery can retry.
            return await persistExecutionFailure(request, claimThrew ? approvalContextUnavailable() : claimFailure);
          }
          if (persisted.status === 'approved' && isApprovalRequestExecutionApproved(persisted) && !persisted.execution
            && sameStrictJsonValue(persisted, JSON.parse(JSON.stringify(request)))) {
            // A returned HTTP failure and a thrown/lost acknowledgement have
            // the same pre-effect recovery only when the exact approved input
            // is still unclaimed. A different receipt cannot invite replay.
            return await persistExecutionFailure(persisted, claimThrew ? approvalContextUnavailable() : claimFailure);
          }
        }
        return claimThrew ? executionOutcomeUnknown() : claimFailure;
      }
      request = executingRequest;
    };
    const replayActionId = ActionIdSchema.safeParse(request.actionId);
    const actionId = replayActionId.success ? replayActionId.data : null;

    const origin = request.v === 2
      ? ApprovalExecutionOriginV1Schema.safeParse(request.executionOriginV1)
      : null;
    let staleFailure: ActionExecuteFailure | undefined;
    // A V2 request's requester and origin were admitted once, before its
    // executing claim; the claim, replay preparation and effect consume that.
    // Other versions have no replayable origin and settle as stale here.
    let originIsCurrent = request.v === 2;
    if (!originIsCurrent) {
      try {
        originIsCurrent = await isOriginCurrent(request, (reason, cause) => { staleFailure = buildApprovalOriginFailure(reason, cause); });
      } catch (error) {
        const failure = normalizeActionExecutorThrownError(error);
        return await persistExecutionFailure(request, {
          ok: false, ...failure, error: redactBugReportSensitiveText(failure.error),
        });
      }
    }
    // Origin verification above uses the original signed arguments, never the
    // person's choice. Only then admit the choice through the Action's owner.
    const admittedReplay = resolveApprovalRequestExecutionInput(request);
    if (!admittedReplay.ok) return await persistExecutionFailure(request, { ...admittedReplay, effectAttempted: false });
    if (isDiscussionTaskReturnApproval(request) && typeof readRecord(admittedReplay.input).reviewedAudience !== 'string') {
      return { ok: false, errorCode: 'discussion_audience_changed', error: 'discussion_audience_changed', effectAttempted: false };
    }
    const replayInput: unknown = actionId !== null
      && liveApprovalInput && !args.privateActionInputContinuation
      ? args.liveOnlyActionArgs
      : admittedReplay.input;
    const requestSurface = origin?.success ? origin.data.surface : null;
    const replayCaller = origin?.success ? origin.data.caller : { kind: 'host' as const };
    const workflowProposalInputs = actionId === WORKFLOW_RUN_START_ACTION_ID_V1
      && request.v === 2 && request.decision?.narrowedInput !== undefined
      && !sameStrictJsonValue(readRecord(request.actionArgs).inputs, readRecord(admittedReplay.input).inputs)
      ? { original: readRecord(request.actionArgs).inputs } : undefined;
    // Only this factory's retained host invocation can resume its in-process
    // operation. Durable replay and the deciding caller carry no such ports.
    const retainedLogsLifetime = resolveMachineServiceLogsApprovalLifetime(actionId, replayInput, args.ctx);
    const retainedHostLifetime = deps.hostActionApprovalLifetime ?? retainedLogsLifetime;
    const retainsHostInvocation = Boolean(retainedHostLifetime
      && 'actionId' in retainedHostLifetime && retainedHostLifetime.actionId === actionId
      && args.ctx.signal === retainedHostLifetime.signal && !retainedHostLifetime.signal.aborted
      // A signed installed invocation authenticated by a token has no Account sign-in,
      // so its admitted origin surface is api while its live lifetime stays the plugin's.
      && (requestSurface === (retainedHostLifetime.surface ?? 'cli')
        || requestSurface === 'api' && 'signedInvocation' in retainedHostLifetime && retainedHostLifetime.signedInvocation === true)
      && request.approval?.flow === 'blocking');
    // UI/CLI normally return durable deferred proposals. A blocking proposal
    // instead retains a private invocation, field or operation. Losing that
    // lifetime must not turn its Artifact into a detached effect executor.
    const approvalExecutor = resolveApprovalExecutor(request);
    const requiresRetainedHostInvocation = approvalExecutor.kind === 'live_invocation'
      && !liveApprovalInput
      && custodySpec?.approvalResultCustody !== 'live_only';
    const retainsUiFieldIntent = actionId !== null
      && getActionSpec(actionId).approvalPolicy?.retainUiFieldIntent === true
      && requestSurface === 'ui' && args.retainedPluginSettingsIntent?.() === true;
    if (requiresRetainedHostInvocation && !args.privateSecretContinuation && !args.privateActionInputContinuation && !retainedPluginContext
      && !retainsHostInvocation && !retainsHostOperation && !retainsUiFieldIntent && !args.retainedSideChatUiRoute) {
      return await persistExecutionFailure(request, { ...buildApprovalOriginFailure('live_invocation_unavailable'), effectAttempted: false });
    }
    const persistedDirectoryApproval = request.actionId === 'session.spawn_new'
      ? SessionCreationDirectoryApprovalV1Schema.safeParse(
        request.sessionCreationDirectoryApproval,
      )
      : null;
    const persistedHandoffTargetApproval = (request.actionId === 'session.handoff'
      || isWorkspaceSyncRelationshipWriteActionId(request.actionId))
      ? HandoffTargetReplacementApprovalV1Schema.safeParse(
        request.handoffTargetReplacementApproval,
      )
      : null;
    // Local profile ids belong to a device, not the Home. Account replay can use
    // the deciding device's profile after verifying the unchanged Home origin;
    // exact-daemon requests retain their original routing custody.
    const replayServerId = origin?.success && originIsCurrent
      && approvalExecutor.kind === 'app'
      && origin.data.serverIdentityId
      && args.ctx.serverIdentityId === origin.data.serverIdentityId
      && normalizeId(args.ctx.serverId)
      ? args.ctx.serverId
      : origin?.success ? origin.data.serverId : undefined;
    // App-owned Account/client replay is a new human invocation of the validated
    // proposal, not an upgrade of its Session/PAT/terminal carrier. Custody is
    // decided by the approval owner; original provenance stays on the Artifact.
    const sessionDiscussionPublication = isSessionDiscussionApprovalPublicationV1(request);
    const appOwnedReplay = actionId !== null && origin?.success && originIsCurrent
      && approvalExecutor.kind === 'app'
      // A decision may come from a surface that cannot invoke the Action
      // itself. In that case retain the validated originating context.
      && isActionSpecSurfacedOn(getActionSpec(actionId), args.ctx.surface === 'cli' ? 'cli' : 'ui')
      && isPresentUserHostInvocation(args.ctx);
    // A signed Account or terminal carrier authenticates proposal authoring. The verified
    // deciding person supplies a fresh invocation; grants and admitted list
    // corpora retain their original execution authority.
    const fileEditorApproval = actionId !== null && isFileEditorMutationActionId(actionId);
    const appOwnedContextReplay = appOwnedReplay && origin?.success
      && (!origin.data.externalActionExecutionAuthorization
        || 'authentication' in origin.data.externalActionExecutionAuthorization.binding)
      && (!isSessionListActionId(actionId)
      || origin.data.sessionListAccess === undefined || origin.data.sessionListAccess === 'mounted_ui');
    const reviewedRequesterDisclosure = appOwnedContextReplay ? readConfirmedRequesterDisclosureV1(request.preview) : undefined;
    const appOwnedSessionStart = appOwnedContextReplay && request.v === 2 && isRequesterAppSessionStartV1(request);
    const appOwnedSessionSend = appOwnedContextReplay && actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1
      && request.v === 2 && isRequesterAppSessionAccessV1(request);
    const scopedRequesterSessionStart = appOwnedSessionStart && reviewedRequesterDisclosure
      && readRecord(readRecord(request.preview).requesterCredentialDisclosure).fullSignIn === false;
    // Home operands authored with the creator's local profile follow this
    // already-verified Account replay Home. Never rewrite the stored/signed
    // proposal, another target, or exact-daemon/external replay custody.
    const replayHomeAlias = appOwnedReplay && origin?.success
      && replayServerId && replayServerId !== origin.data.serverId
      ? { from: origin.data.serverId, to: replayServerId } : undefined;
    const replayTopLevelHome = <T>(input: T): T => replayHomeAlias && readRecord(input).serverId === replayHomeAlias.from
      ? { ...input, serverId: replayHomeAlias.to } : input;
    const replayHomeInput = <T>(replayedActionId: string | null, input: T): T => {
      if (!replayHomeAlias || !replayedActionId) return input;
      const { from: originServerId, to: replayServerId } = replayHomeAlias;
      const operands = readRecord(input);
      const replayAddress = <T extends Readonly<{ serverId: string }>>(address: T) => ({ ...address, serverId: replayServerId });
      if (replayedActionId === SESSION_INPUT_HANDOFF_ACTION_ID_V1) {
        const sessionChoice = readRecord(operands.sessionChoice);
        const session = readRecord(sessionChoice.session);
        if (sessionChoice.kind !== 'existing' || session.selector !== 'sessions' || !Array.isArray(session.addresses)) return input;
        return { ...input, sessionChoice: { ...sessionChoice, session: {
          ...session, addresses: session.addresses.map((address: unknown) => {
            const target = readRecord(address);
            return target.serverId === originServerId ? { ...target, serverId: replayServerId } : address;
          }),
        } } };
      }
      if (appOwnedSessionStart && replayedActionId === SESSION_SPAWN_NEW_ACTION_ID_V1) {
        const start = SessionSpawnNewMachineActionInputV2Schema.safeParse(input);
        const target = start.success ? start.data.executionTarget : undefined;
        if (!start.success || !target || target.serverId !== originServerId) return input;
        return { ...input, ...projectSessionSpawnHomeV2(start.data, replayAddress(target),
          serverId => serverId === originServerId) };
      }
      if (replayedActionId.startsWith('machines.') || replayedActionId === 'deployments.bindings.set'
        || (replayedActionId === DEPLOYMENT_DEPLOY_ACTION_ID_V1 && Object.hasOwn(operands, 'pushApproval'))
        || isProjectSourceActionIdV1(replayedActionId)) {
        return replayTopLevelHome(input);
      }
      if (isActionFamilyId(replayedActionId, WidgetDefinitionActionIdV1Schema)
        || isActionFamilyId(replayedActionId, WidgetLayoutFragmentActionIdV1Schema)) {
        const account = readWidgetDefinitionActionAccountV1(input) ?? readWidgetLayoutFragmentActionAccountV1(input);
        const session = readWidgetDefinitionActionSessionV1(input);
        return {
          ...input,
          ...(account?.serverId === originServerId ? { account: replayAddress(account) } : {}),
          ...(session?.serverId === originServerId ? { session: replayAddress(session) } : {}),
        };
      }
      if (isActionFamilyId(replayedActionId, WidgetInstanceActionIdV1Schema)) {
        // The Home layout is addressed by the Account and a Board by its id. Other
        // surfaces can carry their server label in a persisted layout identity.
        const surface = readWidgetActionSurfaceV1(input);
        const destination = readWidgetActionDestinationV1(input);
        const isAddressedById = (kind?: string) => kind === 'home' || kind === 'workBoard';
        const replaySurface = isAddressedById(surface?.owner.kind) && surface?.serverId === originServerId
          ? replayAddress(surface) : null;
        const replayDestination = isAddressedById(destination?.owner.kind) && destination?.serverId === originServerId
          ? replayAddress(destination) : null;
        if (!replaySurface && !replayDestination) return input;
        return {
          ...input,
          ...(replaySurface ? operands.surface
            ? { surface: replaySurface } : { ref: { ...readRecord(operands.ref), surface: replaySurface } } : {}),
          ...(replayDestination ? { to: { ...readRecord(operands.to), surface: replayDestination } } : {}),
        };
      }
      if (replayedActionId === 'boards.apply') {
        const intent = readRecord(operands.intent);
        const surface = intent.kind === 'widget_add' ? readWidgetActionSurfaceV1(intent) : null;
        return surface?.serverId === originServerId
          ? { ...input, intent: { ...intent, ref: { ...readRecord(intent.ref), surface: replayAddress(surface) } } } : input;
      }
      return input;
    };
    const executionInput = replayHomeInput(actionId, replayInput);
    const reviewedChildren = readHostReviewedChildrenPlanV1(readRecord(request.preview).hostReviewedChildren);
    // Project built-in child routing only when replay moved the parent to the
    // verified local Home profile. The Artifact retains the original review
    // and plugin child operands belong to their plugins.
    const replayReviewedChildren = reviewedChildren && executionInput !== replayInput
      ? { ...reviewedChildren, children: reviewedChildren.children.map(child => typeof child.action !== 'string' ? child : {
          ...child,
          ...(child.input === undefined ? {} : { input: replayTopLevelHome(child.input) }),
          ...(child.scopeInput === undefined ? {} : { scopeInput: replayTopLevelHome(child.scopeInput) }),
        }) }
      : reviewedChildren;
    const reviewedSessionTargets = origin?.success ? origin.data.sessionTargetsV1 : undefined;
    // Reuse the verified Home-profile mapping above without changing the
    // reviewed Session ids or moving targets belonging to a different Home.
    const replaySessionTargets = reviewedSessionTargets && replayHomeAlias
      ? { ...reviewedSessionTargets, targets: reviewedSessionTargets.targets.map(replayTopLevelHome),
        ...(reviewedSessionTargets.operands ? { operands: reviewedSessionTargets.operands.map(operand => ({ ...operand,
          target: replayTopLevelHome(operand.target),
        })) } : {}) }
      : reviewedSessionTargets;
    const retainedLogsContext = resolveRetainedLogsReplayContext({ retainsHostInvocation,
      retainedLogsLifetime: retainedLogsLifetime !== undefined,
      currentOrigin: origin?.success && originIsCurrent ? origin.data : undefined, context: args.ctx });
    // The inline check continuation still owns the admitted Run's private
    // requester context. Durable decision replay has no such live context.
    const liveWorkflowContext = args.continuesLiveWorkflow && origin?.success && originIsCurrent
      && origin.data.caller.kind === 'workflowRun' && args.ctx.actionCaller?.kind === 'workflowRun'
      && args.ctx.actionRequestId === origin.data.requestId && actionId === origin.data.actionId
      && args.ctx.serverId === origin.data.serverId && args.ctx.runtimeAccountId === origin.data.accountId
      && sameStrictJsonValue(projectApprovalExecutionOriginCaller(args.ctx.actionCaller), origin.data.caller)
      ? args.ctx : undefined;
    const approvedPluginInstallReview = request.actionId === 'plugins.install'
      ? readPluginInstallApprovalPendingReview(request.preview) : null;
    const rawSessionFieldBasis = readSessionStateFieldApprovalBasis(actionId, request.preview);
    const sessionFieldBasis = rawSessionFieldBasis === undefined ? undefined
      : SessionStateFieldApprovalBasisV1Schema.safeParse(rawSessionFieldBasis);
    if (sessionFieldBasis && !sessionFieldBasis.success) {
      return await persistExecutionFailure(request, { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters', effectAttempted: false });
    }
    // Only the owner's own reading of the question counts: not another person's yes, and not one given by voice.
    const approvedByOwner = request.v === 2 && !request.requesterConfirmation
      && request.decision?.kind === 'approve' && request.decision.authority === 'present_user' && !request.decision.decidedVia
      && origin?.success === true && Boolean(origin.data.accountId) && request.decision.decidingAccountId === origin.data.accountId;
    const opinionOriginBinding = origin?.success ? origin.data.externalActionExecutionAuthorization?.binding : undefined;
    const opinionDecisionBinding = args.ctx.externalActionExecutionAuthorization?.binding;
    const approvedProviderAddress = approvedByOwner && actionId === 'providers.connections.endpoint.set'
      ? readShownProviderAddressChangeV1(request.preview) : null;
    const approvedGatewayMove = approvedByOwner && actionId === 'providers.connections.update'
      && readRecord(request.actionArgs).gatewayPlacement !== undefined;
    const workflowRunUpdateRevision = readWorkflowRunUpdateApprovalRevision(actionId, request.preview);
    const workflowStartReview = actionId === WORKFLOW_RUN_START_ACTION_ID_V1
      ? readRecord(readRecord(request.preview).hostReviewedContent) : undefined;
    const repositoryWorkflowReview = workflowStartReview?.repositoryWorkflowReview;
    const workflowRunWorkCapacityShareV1 = workflowStartReview && origin?.success && origin.data.surface === 'agent'
      ? SessionWorkCapacityLimitV1Schema.safeParse(workflowStartReview.workflowRunWorkCapacityShareV1).data
      : undefined;
    // The effect retains the original Agent or MCP caller. Only the exact
    // prepared Start's remembered consent spends the person's signed decision.
    const repositoryWorkflowDecisionAuthorization = repositoryWorkflowReview !== undefined
      && request.v === 2 && !request.requesterConfirmation && request.status === 'approved'
      && request.decision?.kind === 'approve' && request.decision.authority === 'present_user'
      && origin?.success && originIsCurrent && origin.data.accountId === args.ctx.runtimeAccountId
      && origin.data.serverIdentityId === args.ctx.serverIdentityId
      && isPresentUserApprovalDecisionForOrigin({ context: args.ctx, artifactId: args.artifactId, origin: origin.data })
      ? args.ctx.externalActionExecutionAuthorization : undefined;
    const deploymentRolloutSemanticInput = actionId === null ? undefined : readDeploymentApprovalSemanticInput(actionId,
      readRecord(request.preview).deploymentRolloutSemanticInput);
    // Live-only input is never stored, so its waiting invocation supplies its own signed envelope.
    const originalActionEnvelope = origin?.success ? origin.data.originalActionEnvelope
      ?? (args.liveOnlyActionArgs === undefined ? undefined : args.ctx.originalActionEnvelope) : undefined;
    let executionContext: DaemonReplayContext = {
      ...(replayHome !== undefined ? { [verifiedDaemonReplayHome]: replayHome } : {}),
      approvalOrigin: request.origin ?? null,
      // App-approved first input and Send each begin a new input in the destination Session.
      // Keep the asking Session's cause on the approval record.
      ...(!appOwnedSessionStart && !appOwnedSessionSend && origin?.success && originIsCurrent && origin.data.actionRequestAttributionV1
        ? { actionRequestAttributionV1: origin.data.actionRequestAttributionV1 } : {}),
      ...(origin?.success && origin.data.callerSurface ? { callerSurface: origin.data.callerSurface } : {}),
      ...(origin?.success && origin.data.approvalProfileId !== undefined ? { approvalProfileId: origin.data.approvalProfileId } : {}),
      ...(liveWorkflowContext?.workflowTriggerAsk || retainedPluginContext?.context.workflowTriggerAsk
        || (origin?.success && origin.data.caller.kind === 'plugin' && origin.data.workflowTriggerAsk)
        || (!liveWorkflowContext && origin?.success && origin.data.caller.kind === 'workflowRun' && workflowTriggerRequiresAskV1(origin.data))
        ? { workflowTriggerAsk: true } : {}),
      ...(origin?.success && origin.data.approvalProfileTeamOrGroupDerived !== undefined
        ? { approvalProfileTeamOrGroupDerived: origin.data.approvalProfileTeamOrGroupDerived } : {}),
      ...(scopedRequesterSessionStart && origin?.success && origin.data.agentStartWorkDepth !== undefined
        ? { agentStartWorkDepth: origin.data.agentStartWorkDepth } : {}),
      ...(origin?.success && origin.data.caller.kind === 'workflowRun' && origin.data.agentStartWorkDepth !== undefined
        && (actionId === null || !isSessionMessageApprovalActionV1(actionId)) ? { agentStartWorkDepth: origin.data.agentStartWorkDepth, executionRunWorkflowRunId: origin.data.caller.runId } : {}),
      ...(origin?.success && originIsCurrent && replayCaller.kind === 'workflowRun' && origin.data.workflowInvocationRecordId !== undefined
        ? { workflowSessionInput: { purpose: 'invocation' as const, runId: replayCaller.runId,
          invocationRecordId: origin.data.workflowInvocationRecordId,
          ...(actionId !== null && isSessionMessageApprovalActionV1(actionId) && origin.data.agentStartWorkDepth !== undefined
            ? { workDepth: origin.data.agentStartWorkDepth } : {}) } } : {}),
      ...(origin?.success && origin.data.callerPermissionMode !== undefined
        ? { callerPermissionMode: origin.data.callerPermissionMode } : {}),
      ...(origin?.success && originIsCurrent && origin.data.workflowSessionStartDirectory !== undefined
        ? { workflowSessionStartDirectory: origin.data.workflowSessionStartDirectory,
          ...(retainsHostOperation && args.ctx.externalActionExecutionAuthorization?.token
            === origin.data.externalActionExecutionAuthorization?.token && args.ctx.workflowSessionStartRuntime
            ? { workflowSessionStartRuntime: args.ctx.workflowSessionStartRuntime } : {}),
        } : {}),
      ...(retainedLogsContext ? { machineServiceLogsResource: retainedLogsContext.machineServiceLogsResource } : {}),
      ...(serviceStartReview?.ok ? { nativeServiceStartApproval: serviceStartReview.review,
        ...(args.ctx.serviceDatabaseFinding ? { serviceDatabaseFinding: args.ctx.serviceDatabaseFinding } : {}),
      } : {}),
      ...(args.ctx.signal ? { signal: args.ctx.signal } : {}),
      ...(retainsHostOperation || continuesLiveOperation ? {
        operationAcceptance: args.ctx.operationAcceptance,
        ...(args.ctx.bypassActionInterception ? { bypassActionInterception: true } : {}),
        ...(args.ctx.operationProgress ? { operationProgress: args.ctx.operationProgress } : {}),
        ...(args.ctx.operationOwnerUpdate ? { operationOwnerUpdate: args.ctx.operationOwnerUpdate } : {}),
        ...(args.ctx.operationCancellation ? { operationCancellation: args.ctx.operationCancellation } : {}),
      } : {}),
      ...(appOwnedContextReplay && origin?.success ? {
        authority: 'present_user' as const, surface: args.ctx.surface === 'cli' ? 'cli' as const : 'ui' as const,
        serverId: replayServerId,
        ...(origin.data.serverIdentityId ? { serverIdentityId: origin.data.serverIdentityId } : {}),
        ...(args.ctx.runtimeAccountId ? { runtimeAccountId: args.ctx.runtimeAccountId } : {}),
        actionRequestId: origin.data.requestId,
        ...(origin.data.caller.kind === 'session'
          ? { defaultSessionId: origin.data.caller.sessionId }
          : origin.data.sessionId ? { defaultSessionId: origin.data.sessionId } : {}),
        // The person approved this start for this computer and Project, with what they read about its owner.
        ...(actionId === WORKFLOW_RUN_START_ACTION_ID_V1 && origin.data.target && reviewedRequesterDisclosure ? {
          externalActionTarget: origin.data.target,
          presentUserConfirmation: { actionId, requesterDisclosure: reviewedRequesterDisclosure } } : {}),
        ...(appOwnedSessionStart && origin.data.target && actionId ? { externalActionTarget: origin.data.target,
          ...(reviewedRequesterDisclosure ? { presentUserConfirmation: { actionId, requesterDisclosure: reviewedRequesterDisclosure } } : {}) } : {}),
      } : origin?.success ? {
        authority: origin.data.authority,
        // The immutable caller owns egress custody even when its transport
        // origin was an API endpoint or a mounted UI.
        surface: replayCaller.kind === 'session' ? 'agent' : origin.data.surface,
        serverId: replayServerId,
        ...(origin.data.serverIdentityId ? { serverIdentityId: origin.data.serverIdentityId } : {}),
        actionRequestId: origin.data.requestId,
        ...(origin.data.accountId ? { runtimeAccountId: origin.data.accountId } : {}),
        // The start of another person's turn only names who answers the Ask: the step stays the Account's own work.
        ...(origin.data.externalActionExecutionAuthorization
          && (origin.data.workflowSessionStartDirectory !== undefined
            || !(replayCaller.kind === 'workflowRun' && readWorkflowRunRequesterStartV1(replayCaller.authorization)))
          ? { externalActionExecutionAuthorization: retainedLogsContext?.externalActionExecutionAuthorization
              ?? origin.data.externalActionExecutionAuthorization }
          : {}),
        ...(approvalExecutor.kind !== 'app' && originalActionEnvelope ? { originalActionEnvelope } : {}),
        ...(origin.data.principalId && origin.data.credentialId && origin.data.accountId
          && origin.data.externalActionExecutionAuthorization
          && 'grant' in origin.data.externalActionExecutionAuthorization.binding
          ? { externalActionCredential: {
              accountId: origin.data.accountId,
              principalId: origin.data.principalId,
              credentialId: origin.data.credentialId,
              ...(origin.data.parentTokenId === undefined ? {} : { parentTokenId: origin.data.parentTokenId }),
              grant: origin.data.externalActionExecutionAuthorization.binding.grant,
            } }
          : {}),
        ...(origin.data.target
          ? { externalActionTarget: origin.data.target }
          : approvalExecutor.kind === 'daemon'
            ? { externalActionTarget: { kind: 'machine' as const, machineId: approvalExecutor.machineId } }
            : {}),
        ...(origin.data.caller.kind === 'session'
          ? { defaultSessionId: origin.data.caller.sessionId }
          : origin.data.sessionId ? { defaultSessionId: origin.data.sessionId } : {}),
        ...(origin.data.sessionListAccess !== undefined ? { sessionListAccess: origin.data.sessionListAccess } : {}),
        ...(origin.data.machineId ? {
          defaultSessionMachineId: origin.data.machineId,
          executionRunTargetMachineId: origin.data.machineId,
        } : {}),
        // Replay keeps the asking Run's context without granting self-access to the approved target.
        ...(origin.data.runId && !(actionId !== null && isScopedDetachedRunActionIdV1(actionId)
          && origin.data.runId === readRecord(request.actionArgs).runId)
          ? { runtimeRunId: origin.data.runId } : {}),
        ...(origin.data.runOccurrenceId ? { runtimeRunOccurrenceId: origin.data.runOccurrenceId } : {}),
        ...(origin.data.sessionAgentSpawnPolicyV1 !== undefined ? { sessionAgentSpawnPolicyV1: origin.data.sessionAgentSpawnPolicyV1 } : {}),
        ...(origin.data.causalPermissionAuthority !== undefined ? { causalPermissionAuthority: origin.data.causalPermissionAuthority } : {}),
        ...(origin.data.sessionInputSource !== undefined ? { sessionInputSource: origin.data.sessionInputSource } : {}),
        ...(origin.data.discussionReplyReturn ? { discussionReplyReturn: origin.data.discussionReplyReturn } : {}),
        ...(origin.data.reviewCommentActor ? { reviewCommentPrincipal: { actor: origin.data.reviewCommentActor } } : {}),
      } : {}),
      workspaceWrites: resolveWorkspaceWritesV1(retainedPluginContext?.context.workspaceWrites, liveWorkflowContext?.workspaceWrites,
        origin?.success ? origin.data.externalActionExecutionAuthorization?.binding.sessionActionOrigin?.workspaceWrites : undefined),
      ...(replaySessionTargets ? { sessionTargetsV1: replaySessionTargets } : {}),
      // Input-dependent placement retains its originating caller so approval
      // cannot change custody. Fixed client Actions replay as the deciding person.
      actionCaller: retainedPluginContext?.context.actionCaller ?? (appOwnedContextReplay
        && !(approvalExecutor.kind === 'app' && approvalExecutor.placement === 'client'
          && actionId !== null && getActionSpec(actionId).executionPlacementForInput) ? { kind: 'host' } : replayCaller),
      // This exact live plugin invocation already holds the receiver's admitted
      // Machine custody. Consent resumes that invocation rather than borrowing
      // the deciding person's filesystem identity.
      ...(args.ctx.machineAdmission ? { machineAdmission: args.ctx.machineAdmission } : {}),
      ...(args.ctx.verifyMachineAdmissionCurrent ? { verifyMachineAdmissionCurrent: args.ctx.verifyMachineAdmissionCurrent } : {}),
      ...(liveWorkflowContext?.requesterWorkAttributionV1
        ? { requesterWorkAttributionV1: liveWorkflowContext.requesterWorkAttributionV1 } : {}),
      ...(liveWorkflowContext?.admittedHostWorkflowRequester
        ? { admittedHostWorkflowRequester: liveWorkflowContext.admittedHostWorkflowRequester } : {}),
      // A step's Session on another person's computer starts on a signature made for it alone, which its question doesn't store.
      ...(liveWorkflowContext?.externalActionExecutionAuthorization && origin?.success && !origin.data.externalActionExecutionAuthorization
        ? { externalActionExecutionAuthorization: liveWorkflowContext.externalActionExecutionAuthorization,
          externalActionTarget: liveWorkflowContext.externalActionTarget,
          originalActionEnvelope: liveWorkflowContext.originalActionEnvelope } : {}),
      // The exact live Artifact write keeps its private one-use upload reader.
      // Approval storage and detached decision callers never carry the bytes.
      ...((actionId === ARTIFACT_CREATE_ACTION_ID_V1 || actionId === ARTIFACT_UPDATE_ACTION_ID_V1)
        && retainedPluginContext?.context.artifactBinaryTransfer?.consume ? {
          artifactBinaryTransfer: {
            expectedHomeServerId: retainedPluginContext.context.artifactBinaryTransfer.expectedHomeServerId,
            consume: retainedPluginContext.context.artifactBinaryTransfer.consume,
          },
        } : {}),
      ...(retainedPluginContext?.context.machineAdmission
        ? { machineAdmission: retainedPluginContext.context.machineAdmission } : {}),
      ...(retainedPluginContext?.context.admittedHostWorkflowRequester
        ? { admittedHostWorkflowRequester: retainedPluginContext.context.admittedHostWorkflowRequester } : {}),
      ...(retainedPluginContext?.context.authenticatedLocalRootCustody
        ? { authenticatedLocalRootCustody: retainedPluginContext.context.authenticatedLocalRootCustody } : {}),
      ...(retainedPluginContext?.context.verifyMachineAdmissionCurrent
        ? { verifyMachineAdmissionCurrent: retainedPluginContext.context.verifyMachineAdmissionCurrent } : {}),
      ...(!appOwnedContextReplay && replayCaller.kind === 'workflowRun'
        ? { executionRunWorkflowRunId: replayCaller.runId } : {}),
      ...(args.retainedPluginSettingsIntent
        ? { isPluginSettingsIntentCurrent: args.retainedPluginSettingsIntent } : {}),
      ...(args.retainedWidgetAreaContext ? { widgetAreaContext: args.retainedWidgetAreaContext } : {}),
      ...(args.retainedSideChatUiRoute ? { sideChatUiRouteV1: args.retainedSideChatUiRoute } : {}),
      ...(args.retainedPublicProfileAction ? { publicProfilePreparedAction: args.retainedPublicProfileAction } : {}),
      ...(args.retainedPublicProfilePreview ? { publicProfilePreviewResult: args.retainedPublicProfilePreview } : {}),
      ...(actionId !== null && (actionId === 'plugins.install'
        || requiresPresentUserExecutionAuthorityForActionInputV1(getActionSpec(actionId), replayInput))
        && !(request.v === 2 && request.requesterConfirmation)
        && resolveHostStampedAuthority(args.ctx) === 'present_user'
        ? { authority: 'present_user' as const,
            ...(request.v === 2 && request.status === 'approved' && request.decision?.kind === 'approve'
              && origin?.success && originIsCurrent ? { presentUserApproval: recordPresentUserApprovalV1({
                artifactId: args.artifactId, actionId, requestId: origin.data.requestId, input: executionInput,
                requestSurface: origin.data.surface,
              }) } : {}),
          } : {}),
      placement: null,
      // Every exact parent preparation consumes the same witnessed approval
      // fact. This annotation grants no execution authority; the validated
      // current origin and deciding person's custody remain the proof owner.
      ...(actionId !== null && request.v === 2
        && !request.requesterConfirmation
        && request.status === 'approved' && request.decision?.kind === 'approve'
        && request.decision.authority === 'present_user' && origin?.success && originIsCurrent
        && resolveHostStampedAuthority(args.ctx) === 'present_user'
        && origin.data.accountId ? { presentUserApproval: recordPresentUserApprovalV1({
          artifactId: args.artifactId, actionId, requestId: origin.data.requestId, input: executionInput,
          requestSurface: origin.data.surface,
          decidingAccountId: origin.data.accountId,
          decidedAtMs: request.decision.decidedAtMs,
          ...(actionId === MANAGED_EXEC_ACTION_ID_V1 && replayReviewedChildren?.children.length
            ? { reviewDigest: computeActionReviewDigestV1(actionId, { actionArgs: request.actionArgs, preview: request.preview }) } : {}),
        }) } : {}),
      ...(request.v === 2 && request.requesterConfirmation && origin?.success
        && request.status === 'approved' && args.ctx.requesterApprovalDecision ? { presentUserApproval: {
          artifactId: args.artifactId, actionId: request.actionId, requestId: origin.data.requestId,
          inputDigest: request.requesterConfirmation.inputDigest,
          requestSurface: origin.data.surface,
          decidingAccountId: args.ctx.requesterApprovalDecision.actor.accountId,
          ...(request.decision ? { decidedAtMs: request.decision.decidedAtMs } : {}),
        } } : {}),
      bypassApprovals: true,
      ...(args.ctx.externalRequesterPolicy?.approvedAsk ? { externalRequesterPolicy: args.ctx.externalRequesterPolicy } : {}),
      ...(request.v === 2 && request.launchProfile ? { approvedLaunchProfile: request.launchProfile } : {}),
      ...(origin?.success && originIsCurrent && request.v === 2
        && request.status === 'approved' && isApprovalRequestExecutionApproved(request)
        ? {
          ...(actionId === ACCOUNT_DELETE_ACTION_ID_V1 ? { accountErasureConsent: readConfirmedAccountErasureConsentV1(request.preview) } : {}),
          approvedActionReplay: { artifactId: args.artifactId,
            ...(appOwnedContextReplay && isRequesterAppSecondOpinionV1(request) ? { requesterAppStartsReviewers: true as const } : {}),
          ...(fileEditorApproval ? { fileEditorReview: readFileEditorApprovalReview(request.preview) } : {}),
          ...(appOwnedContextReplay && isRequesterAppHostedCheckNowV1(request) ? { hostedCheckNow: true as const } : {}),
          ...(workflowRunUpdateRevision ? { workflowRunUpdateRevision } : {}),
          ...(scopedRequesterSessionStart ? { scopedRequesterSessionStart: true as const } : {}),
          ...(workflowProposalInputs ? { workflowProposalInputs } : {}),
          ...(workflowRunWorkCapacityShareV1 === undefined ? {} : { workflowRunWorkCapacityShareV1 }),
          ...(actionId && sessionFieldBasis?.success ? { sessionStateFieldBasis: { actionId, basis: sessionFieldBasis.data } } : {}),
          ...(actionId && request.environmentApprovalScope !== undefined ? {
            environmentApproval: { actionId, scope: request.environmentApprovalScope },
          } : {}),
          ...(actionId && request.approvalScope?.kind === 'machine' ? {
            machineApproval: { actionId, scope: request.approvalScope },
          } : {}),
          ...(approvedPluginInstallReview ? { pluginInstallReview: approvedPluginInstallReview } : {}),
          ...(approvedProviderAddress ? { approvedProviderAddress } : {}),
          ...(approvedGatewayMove ? { approvedGatewayMove: true as const } : {}),
          ...(actionId === USAGE_COACH_APPLY_ACTION_ID ? { usageCoachRemedy: readRecord(request.preview).usageCoachRemedy } : {}),
          ...(origin.data.pluginPermissionGrantCallerMaterializationV1 ? {
            pluginPermissionGrantCallerMaterializationV1: origin.data.pluginPermissionGrantCallerMaterializationV1,
          } : {}),
          ...(repositoryWorkflowReview !== undefined
            ? { repositoryWorkflowReview: projectNativeJsonValueForTransport(repositoryWorkflowReview) }
            : {}), origin: {
            authority: origin.data.authority, surface: origin.data.surface, caller: origin.data.caller,
            ...(origin.data.accountId ? { accountId: origin.data.accountId } : {}),
            ...(origin.data.sessionId ? { sessionId: origin.data.sessionId } : {}),
            ...(origin.data.runId ? { runId: origin.data.runId } : {}),
            ...(origin.data.sessionInputSource !== undefined ? { sessionInputSource: origin.data.sessionInputSource } : {}),
            ...(actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && origin.data.caller.kind === 'session'
              && origin.data.agentStartWorkDepth !== undefined ? { agentStartWorkDepth: origin.data.agentStartWorkDepth } : {}),
          }, ...(actionId === null || deploymentRolloutSemanticInput === undefined ? {} : {
            deploymentRolloutIdentity: { actionId, input: deploymentRolloutSemanticInput },
          }), ...((request.actionId === 'deployments.templates.instantiate' || request.actionId === 'deployments.environments.create'
            || request.actionId === 'deployments.deploy' || request.actionId === 'deployments.rollback'
            || request.actionId === 'deployments.promote' || request.actionId === 'deployments.teardown')
            && readRecord(request.preview).deploymentReview !== undefined ? {
              deploymentReview: projectNativeJsonValueForTransport(readRecord(request.preview).deploymentReview),
            } : {}), ...(replayReviewedChildren
            ? { hostReviewedChildren: replayReviewedChildren } : {}),
          ...(!request.requesterConfirmation && request.decision?.kind === 'approve'
            && request.decision.authority === 'present_user'
            && (actionId !== DISCUSSION_SECOND_OPINION_START_ACTION_ID_V1 || (approvedByOwner
              && origin.data.caller.kind === 'session' && origin.data.accountId === args.ctx.runtimeAccountId
              && !isFromAnotherPersonV1(origin.data.actionRequestAttributionV1, origin.data.accountId)
              && (!opinionOriginBinding || opinionOriginBinding.custodianAccountId === origin.data.accountId)
              && (!opinionDecisionBinding || opinionDecisionBinding.custodianAccountId === origin.data.accountId)
              && origin.data.serverIdentityId && origin.data.serverIdentityId === args.ctx.serverIdentityId
              && isPresentUserApprovalDecisionForOrigin({ context: args.ctx, artifactId: args.artifactId, origin: origin.data })))
            ? { personDecision: true as const } : {}) } }
        : fileEditorApproval ? { approvedActionReplay: { artifactId: args.artifactId } } : {}),
      ...(request.actionId === 'workspace.sync.conflict.resolve'
        ? { actionRequestId: args.artifactId }
        : {}),
      ...(request.admittedPresetSecretBindingsV1
        ? { admittedPresetSecretBindingsV1: request.admittedPresetSecretBindingsV1 } : {}),
      ...(request.v === 2 && readSessionStartOperandV1(request.actionId, request.actionArgs) && request.admittedSessionRolesV1
        ? { admittedSessionRolesV1: request.admittedSessionRolesV1 } : {}),
      ...(request.v === 2 && request.admittedSessionBirthSettings
        ? { admittedSessionBirthSettings: request.admittedSessionBirthSettings } : {}),
      ...(request.v === 2 && request.startedCrewRunRow ? { startedCrewRunRow: request.startedCrewRunRow,
        startedCrewRunRole: request.startedCrewRunRole, agentStartWorkspaceWrites: resolveWorkspaceWritesV1(
          request.startedCrewRunRole?.workspaceWrites, liveWorkflowContext?.agentStartWorkspaceWrites,
          retainedPluginContext?.context.agentStartWorkspaceWrites) } : {}),
      ...(persistedDirectoryApproval?.success
        ? { sessionCreationDirectoryApproval: persistedDirectoryApproval.data }
        : {}),
      ...(persistedHandoffTargetApproval?.success
        ? {
            handoffTargetReplacementApproval: persistedHandoffTargetApproval.data,
            handoffTargetReplacementApprovalReceiptId: args.artifactId,
          }
        : {}),
    };
    if (repositoryWorkflowDecisionAuthorization && executionContext.approvedActionReplay) {
      Object.defineProperty(executionContext.approvedActionReplay, 'repositoryWorkflowDecisionAuthorization', {
        value: repositoryWorkflowDecisionAuthorization,
      });
    }
    if (request.v === 2 && request.automaticChecks) executionContext = { ...executionContext,
      actionAutomationAdmission: automaticContinuationContext(request, { ...executionContext,
        actionAutomationAdmission: args.ctx.actionAutomationAdmission }).actionAutomationAdmission };
    if (retainsHostOperation && retainedReadinessParent && originalAuthorization) {
      // This exact live child keeps its original requester's private carrier;
      // the approval Artifact cannot recreate the issuer's operand proof.
      executionContext = { ...executionContext, externalActionExecutionAuthorization: originalAuthorization };
    }
    if (origin?.success && originIsCurrent && (appOwnedReplay || !origin.data.externalActionExecutionAuthorization)
      && origin.data.accountId && origin.data.accountId === args.ctx.runtimeAccountId
      && origin.data.serverIdentityId && origin.data.serverIdentityId === args.ctx.serverIdentityId
      && args.ctx.actionsSettings) {
      // The accepted same-Account decision supplies its policy snapshot without
      // changing authority. Original signed execution roots reacquire their own below.
      executionContext = { ...executionContext, actionsSettings: args.ctx.actionsSettings };
    }
    if (sessionDiscussionPublication && (actionId === 'discussion.post' || actionId === 'discussion.reply')
      && executionContext.presentUserApproval && origin?.success && originIsCurrent
      && isPresentUserApprovalDecisionForOrigin({ context: args.ctx, artifactId: args.artifactId, origin: origin.data })
      && args.ctx.runtimeAccountId === origin.data.accountId
      && origin.data.serverIdentityId && args.ctx.serverIdentityId === origin.data.serverIdentityId) {
      // The matching local or signed reviewer owns the Account-qualified reads.
      // The retired Agent's signed HTTP carrier cannot perform fresh reads;
      // its immutable provenance stays on the Artifact and Session context.
      // Publication still requires the host to reopen that exact approved body.
      const { externalActionExecutionAuthorization: _originalHttpCarrier, externalActionCredential: _originalToken,
        ...reviewedContext } = executionContext;
      executionContext = reviewedContext;
    }
    // The verified origin binds its creator-local profile to this Home even
    // when that profile does not exist on the deciding device. Keep this
    // comparison evidence private to this replay; never rewrite stored refs,
    // retry identities, or the captured transport's routing context.
    const sameReplayHome: ActionHomeEquivalence | undefined = appOwnedReplay && origin?.success
      && origin.data.serverIdentityId && origin.data.serverIdentityId === args.ctx.serverIdentityId
      ? (left, right) => isSameHome(
          left === origin.data.serverId ? origin.data.serverIdentityId : left,
          right === origin.data.serverId ? origin.data.serverIdentityId : right,
          executionContext,
        ) : undefined;
    // The admitted receiver owns private Account custody and its authenticated
    // Home stamp, which the original Ask may not have captured.
    const confidentialAccountContext = {
      serverIdentityId: args.ctx.serverIdentityId ?? executionContext.serverIdentityId,
      runtimeAccountId: args.ctx.runtimeAccountId,
    };
    const executeConfidential = async (): Promise<ActionExecuteResult> => {
      const continuation = args.privateSecretContinuation;
      if (!continuation || !deps.confidentialSecretFill) {
        return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
      }
      try {
        const settlement = await deps.confidentialSecretFill({
          actionId: continuation.actionId, request: continuation.request, choice: continuation.choice,
          submit: continuation.submit, accountEncryptionMode: continuation.accountEncryptionMode,
          context: { ...executionContext, ...confidentialAccountContext, authority: 'present_user' },
          // Continuation admission already decided policy, origin and the deciding human before
          // the executing claim. Acquisition consumes that admission: only the local cancel
          // signal and the claim's still-active row stop it; access changes apply next continuation.
          async isCurrent() {
            if (args.ctx.signal?.aborted) return false;
            const current = deps.approvalsGet
              ? await deps.approvalsGet({ artifactId: args.artifactId, serverId: args.artifactServerId }) : null;
            const parsed = StoredApprovalRequestSchema.safeParse(current);
            return parsed.success && parsed.data.v === 2 && parsed.data.status === 'executing'
              && parsed.data.decision?.kind === 'approve'
              && parsed.data.decision.authority === 'present_user'
              && parsed.data.actionId === continuation.actionId
              && JSON.stringify(parsed.data.actionArgs) === JSON.stringify(continuation.request)
              && parsed.data.executionOriginV1.requestId === continuation.requestId
              && !args.ctx.signal?.aborted;
          },
        });
        const parsed = SecretFillSettlementV1Schema.safeParse(settlement);
        return { ok: true, result: parsed.success ? parsed.data : { status: 'unknown', code: 'delivery_unknown' } };
      } catch (error) {
        // An issued confidential effect is never replayed and no adapter prose crosses custody:
        // only the closed cause class/code stays on the private diagnostic.
        return withActionFailureCauseDiagnostic({ ok: true as const, result: { status: 'unknown', code: 'delivery_unknown' } },
          error, 'action.secret_fill.delivery');
      }
    };
    if (originIsCurrent && preparedBrowserRules) executionContext = { ...executionContext, preparedBrowserRules };
    if (originIsCurrent && bindCanvasDiscussionReplay) executionContext = bindCanvasDiscussionReplay(executionContext);
    const admittedTaskStart = liveWorkflowContext?.admittedTaskStart ?? verifiedWorkflowTaskStart;
    if (originIsCurrent && admittedTaskStart) {
      executionContext = { ...executionContext, admittedTaskStart };
    }
    if (originIsCurrent && verifiedWorkflowDeploymentOwners) {
      executionContext = { ...executionContext, ...verifiedWorkflowDeploymentOwners };
    }
    const retainedTokenExecution = actionId === 'account.apiTokens.create' ? args.tokenExecution : undefined;
    const staleTokenReplay = actionId === 'account.apiTokens.create' && origin?.success
      && origin.data.externalActionExecutionAuthorization?.binding.sessionActionOrigin;
    const authorization = executionContext.externalActionExecutionAuthorization;
    let prepared: Awaited<ReturnType<NonNullable<ActionExecutorDeps['prepareApprovalExecutionAuthorization']>>> | undefined;
    if (originIsCurrent && actionId && requestSurface && !args.privateSecretContinuation
      && !retainedTokenExecution && !staleTokenReplay && !args.retainedExecution) {
      // Reopen the requester's private ports before taking the execution claim.
      // An unavailable Home can prevent both admission and receipt settlement.
      try {
        prepared = await prepareApprovalReplayAuthorization({ request, context: executionContext,
          // App placement leaves the envelope out of the effect; reopening the requester's custody still needs it.
          originalActionEnvelope: executionContext.originalActionEnvelope ?? originalActionEnvelope,
          retainedLogs: retainedLogsContext !== undefined, prepare: deps.prepareApprovalExecutionAuthorization });
      } catch (error) {
        const failure = normalizeActionExecutorThrownError(error);
        const unavailable = !approvalRecorded && failure.errorCode === 'account_key_proof_required'
          ? buildApprovalOriginFailure('proposal_key_evidence_unavailable')
          : { ok: false as const, ...failure, error: redactBugReportSensitiveText(failure.error) };
        return await persistExecutionFailure(request, unavailable);
      }
    }
    const disposePrepared = async () => {
      try { await prepared?.dispose?.(); }
      catch (error) { recordCaughtActionCause(error, 'approval.replay.dispose'); }
    };
    const preparedMatchesRoot = prepared && authorization && prepared.authorization.token === authorization.token
      && sameStrictJsonValue(prepared.authorization.binding, authorization.binding);
    let effectAttempted = false;
    const claimOutcome = await (async () => {
      if (args.writeApprovalAfterPreparation) {
        if (!preparedMatchesRoot) return { ...buildApprovalOriginFailure('requester_account_unavailable'), effectAttempted: false as const };
        if (args.claimSignal?.aborted) return { ok: false as const, ...normalizeActionExecutorThrownError(args.claimSignal.reason,
          'approval.claim', 'cancelled'), effectAttempted: false as const };
        const failure = await args.writeApprovalAfterPreparation();
        if (failure) return failure;
        approvalRecorded = true;
      }
      return await claimExecution();
    })().finally(async () => {
      if (request.status !== 'executing') await disposePrepared();
    });
    if (claimOutcome) return claimOutcome;
    const exec = await (async (): Promise<ActionExecuteResult> => {
      if (!originIsCurrent) {
        return staleFailure ?? approvalContextUnavailable();
      }
      if (!actionId) {
        return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
      }
      if (args.retainedExecution) {
        // The claim above may have outlived the invocation's occurrence; its owner decides before the effect.
        const retiredLifetime = lifetime && 'actionId' in lifetime && lifetime.surface === 'plugin'
          && lifetime.actionId === actionId && args.ctx.signal === lifetime.signal;
        if (args.ctx.signal?.aborted || retiredLifetime && (await lifetime.isCurrent() === false || args.ctx.signal?.aborted)) {
          return { ...buildApprovalOriginFailure('live_invocation_unavailable'), effectAttempted: false };
        }
        effectAttempted = true;
        return await args.retainedExecution();
      }
      if (args.privateSecretContinuation) { effectAttempted = true; return await executeConfidential(); }
      if (!requestSurface) return { ok: false, errorCode: 'approval_execution_surface_invalid', error: 'approval_execution_surface_invalid' };
      if (retainedTokenExecution) {
        // Retained human credentials select the native effect, while current
        // authority, surface and Action policy still belong to core admission.
        effectAttempted = true;
        return await executeCoreTerminal(actionId, executionInput, executionContext, true, undefined, undefined, true, retainedTokenExecution,
          false, sameReplayHome);
      }
      if (staleTokenReplay) return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
      try {
        if (prepared === null || prepared && !preparedMatchesRoot) {
          return { ok: false, errorCode: 'approval_stale', error: 'approval_stale', details: { reason: 'requester_account_unavailable' } };
        }
        if (prepared) executionContext = { ...executionContext, externalActionExecutionAuthorization: prepared.authorization,
          ...(prepared.prepareNestedApprovalKeyEvidence
            ? { prepareNestedApprovalKeyEvidence: prepared.prepareNestedApprovalKeyEvidence } : {}),
          ...(prepared.signExternalActionApprovalInput ? { signExternalActionApprovalInput: prepared.signExternalActionApprovalInput } : {}),
          ...(prepared.actionsSettings ? { actionsSettings: prepared.actionsSettings } : {}),
          ...(executionContext.workflowSessionStartDirectory !== undefined && prepared.workflowSessionStartRuntime
            ? { workflowSessionStartRuntime: prepared.workflowSessionStartRuntime } : {}) };
        if (args.privateActionInputContinuation) {
          if (!deps.confidentialActionInputs) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
          const secretTarget = actionId === SECRET_REQUEST_ACTION_ID_V1 && origin?.success
            ? resolveBoundSessionSecretRequestTarget(origin.data, request.preview, deps.resolveSessionSecretRequestTarget) : null;
          if (actionId === SECRET_REQUEST_ACTION_ID_V1 && !secretTarget) {
            return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
          }
          return await deps.confidentialActionInputs({ continuation: args.privateActionInputContinuation,
            context: { ...executionContext, ...confidentialAccountContext },
            execute: async privateInput => {
              effectAttempted = true;
              if (secretTarget) {
                const { delivery, value } = SecretRequestInputV1Schema.parse(privateInput);
                const result = await secretTarget.deliver({ variable: delivery.variable, value, signal: executionContext.signal });
                return projectActionExecutionObservation(actionId, result, privateInput);
              }
              const result = await executeCoreTerminal(actionId, privateInput,
                { ...executionContext, bypassActionInterception: true }, true, undefined, undefined, true, undefined,
                false, sameReplayHome);
              return projectActionExecutionObservation(actionId, result, privateInput);
            },
          });
        }
        effectAttempted = true;
        if (retainsHostOperation && retainedReadinessParent && readinessRole) {
          return await invokeHostReviewedChildV1({ parent: retainedReadinessParent, context: executionContext,
            child: { action: actionId, role: readinessRole, input: projectNativeJsonValueForTransport(executionInput) },
            execute: (input, context) => executeCoreTerminal(actionId, input, context, true, undefined, undefined, true,
              undefined, false, sameReplayHome) });
        }
        // A host child's Ask resumes the same private dispatch that opened it;
        // an app-owned replay is a fresh invocation by the deciding person.
        return await executeCoreTerminal(actionId, executionInput, executionContext, true, undefined, undefined, true, undefined,
          false, sameReplayHome, origin?.success === true && origin.data.hostChild === true && !appOwnedContextReplay);
      } finally {
        await disposePrepared();
      }
    })().catch((error): ActionExecuteFailure => {
      const failure = normalizeActionExecutorThrownError(error);
      return effectAttempted && failure.effectAttempted !== false
        ? projectApprovalExecutionOutcomeUnknownV1({ ok: false, ...failure })
        : { ok: false, ...failure, error: redactBugReportSensitiveText(failure.error) };
    });
    const executedAtMs = Date.now();
    const settlement = projectSettledApprovalExecution({ request, actionId, exec,
      dispatchEffectAttempted: effectAttempted, executedAtMs });
    const settledExec = settlement.exec;
    const audienceChanged = !exec.ok && exec.effectAttempted === false && exec.errorCode === 'discussion_audience_changed'
      && isDiscussionTaskReturnApproval(request);
    const reopened = !settledExec.ok && (isRefusedApprovalDecision(settledExec, true) || audienceChanged)
      ? reopenRefusedApprovalRequestV2({ ...request, updatedAtMs: Math.max(executedAtMs, request.updatedAtMs) }) : null;
    const opinion = exec.ok && request.v === 2 && isRequesterAppSecondOpinionV1(request)
      ? DiscussionSecondOpinionStartResultV1Schema.safeParse(exec.result) : null;
    // The Discussion, the reviewer's reserved place and the question keep their
    // IDs, so the person can press Post on this approval again.
    const pending = opinion?.success && opinion.data.status === 'pending' ? opinion.data : null;
    const didNotRun = pending?.failure?.effectAttempted === false;
    const publicationDidNotRun = didNotRun
      && (pending.errorCode === 'session_not_running' || pending.errorCode === 'discussions_unavailable');
    const reviewerComputerIsOff = pending?.errorCode === 'machine_offline'
      || readMachineAvailabilityDiagnosticV1(pending?.failure?.details)?.remedy === 'reconnect_machine';
    const retry = request.v === 2 && pending && (
      (pending.stage === 'create' && publicationDidNotRun)
      || (pending.stage === 'invite' && (reviewerComputerIsOff || pending.errorCode === 'outcome_unknown'))
      || (pending.stage === 'ask' && (publicationDidNotRun
        || pending.errorCode === 'outcome_unknown' || pending.errorCode === 'discussions_unavailable')))
      ? { ...request, status: 'approved' as const, updatedAtMs: Math.max(executedAtMs, request.updatedAtMs) } : null;
    const nextExecuted = retry ?? reopened ?? settlement.request;
    const finishSettlement = (persisted: ApprovalRequest) => retry && !settledExec.ok
      ? didNotRun ? { ...settledExec, effectAttempted: false } : settledExec
      : reopened && !settledExec.ok ? { ...settledExec, effectAttempted: false } : finishExecution(persisted, settledExec);

    // The side effect ran after the durable execution claim. If its terminal
    // projection cannot be committed, the Artifact intentionally remains
    // executing and no caller may infer failure or replay blindly. A thrown
    // transport error is the same post-effect uncertainty as a returned
    // failure envelope: it must never be reclassified by the callers' generic
    // catch as an unreached `server_unreachable` request.
    // Only a declared, validated successful self-retirement keeps its known
    // status-only live receipt when its own authority can no longer write
    // history. The durable execution claim remains non-replayable; unrelated
    // scope loss and ordinary terminal write failures remain outcome-unknown.
    const terminalPersistenceFailure = async (failure: ActionExecuteFailure) => {
      const retirementReceipt = actionId === null ? null
        : projectKnownAccountAuthorityRetirementReceipt(getActionSpec(actionId), exec);
      if (retirementReceipt) {
        const live = projectSettledApprovalExecution({ request, actionId, exec: retirementReceipt,
          dispatchEffectAttempted: effectAttempted, executedAtMs });
        return { ok: true as const, ...live, authorityRetirementReceipt: retirementReceipt };
      }
      // A missing acknowledgement does not prove the terminal write failed.
      // Read the exact receipt once; never replay the effect or infer its
      // outcome from the resource's later state. The private live result stays
      // with this invocation, even when durable history contains its projection.
      const persisted = await readMatchingApprovalRequestReceipt({
        artifactId: args.artifactId, serverId: args.artifactServerId, request: nextExecuted,
      });
      if (persisted) return finishSettlement(persisted);
      if (actionId === MACHINE_REMOVE_ACTION_ID_V1 && !settledExec.ok && settledExec.errorCode === 'revoke_outcome_unknown') {
        return settledExec;
      }
      return executionOutcomeUnknown(failure);
    };
    try {
      let updated: unknown;
      try {
        updated = await approvalsUpdate({ artifactId: args.artifactId, request: nextExecuted, serverId: args.artifactServerId,
          ...(reopened || retry ? { expectedStatus: 'executing' as const } : {}) });
      } catch (error) {
        return await terminalPersistenceFailure({ ok: false, ...normalizeActionExecutorThrownError(error, 'approval.settlement') });
      }
      const updateFailure = readActionFailureEnvelope(updated);
      if (updateFailure) return await terminalPersistenceFailure(updateFailure);
      return await finishSettlement(nextExecuted);
    } finally {
      if (!reopened && !retry && originIsCurrent && actionId !== null && args.observeExecution) {
        void observeTerminalAction(actionId, replayInput, executionContext, exec,
          executionContext.actionCaller ?? replayCaller);
      }
    }
  }

  async function publishApprovalDecisionResult(artifactId: string, request: ApprovalRequest, context: ApprovalResultPublicationContext) {
    const settled = await settleApprovalExecutionPublication(artifactId, request, context);
    if (settled && 'ok' in settled) return settled;
    return withApprovalResultDeliveryV1(buildApprovalDecisionResult(request), settled?.delivery);
  }

  const readWorkflowInvocation = (reference: Parameters<NonNullable<ActionExecutorContext['readWorkflowInvocation']>>[0],
    context: ActionExecutorContext) => readWorkflowInvocationForDeployment(deps, context, reference);
  const replayTargetAction = deps.targetActionApprovalReplay;
  const targetActionApprovalReplay: ActionExecutorDeps['targetActionApprovalReplay'] = replayTargetAction
    && (args => replayTargetAction({ ...args, readWorkflowInvocation }));
  const resolveBlockingDecisionIfClaimed = createBlockingApprovalDecisionResolver(deps);
  /** Exact-daemon replay observes terminal decisions and can only execute an already approved request. */
  const replayApprovedApprovalRequest = createApprovalReplay({
    approvalsGet: deps.approvalsGet, approvalsUpdate: deps.approvalsUpdate,
    requireDiscussionDraftReviewAuthority, publishApprovalDecisionResult,
    resumeAutomaticApproval: async (artifactId, request, context) => {
      if (request.v !== 2 || !request.automaticChecks) return request;
      const continued = await automaticApproval.resume(artifactId, request, automaticContinuationContext(request, context));
      return 'ok' in continued ? continued : continued.request;
    },
    resolveBlockingDecisionIfClaimed, executeApprovedActionForRequest,
    targetActionApprovalReplay: targetActionApprovalReplay, publishTargetApprovalResult,
  });

  const createOneShotInvocation = (runOnce: () => Promise<ActionExecuteResult>): ActionPreparedInvocation => {
    let resultPromise: Promise<ActionExecuteResult> | null = null;
    return Object.freeze({
      run: () => {
        resultPromise ??= Promise.resolve().then(runOnce);
        return resultPromise;
      },
    });
  };

  const projectThrownFailure = (error: unknown, signal?: AbortSignal): ActionExecuteFailure => {
    const normalized = normalizeActionExecutorThrownError(error, undefined, signal?.aborted ? 'cancelled' : 'action_failed');
    return carryActionFailureDiagnostic({
      ok: false,
      errorCode: normalized.errorCode,
      error: normalized.error,
      failureCause: normalized.failureCause,
      ...(normalized.requestId === undefined ? {} : { requestId: normalized.requestId }),
      ...(normalized.details !== undefined ? { details: normalized.details } : {}),
      ...(normalized.effectAttempted === false ? { effectAttempted: false } : {}),
    }, normalized);
  };

  const ready = (
    admission: PreparedCoreAdmission,
    runOnce?: () => Promise<ActionExecuteResult>,
  ): PrivatePrepareResult => ({
    kind: 'ready',
    admission,
    invocation: createOneShotInvocation(async () => {
      const result = runOnce
        // A review runs after admission returned, so what it throws settles through the same failure owner.
        ? settleActionOutput(admission.actionId, await runOnce().catch(error => projectThrownFailure(error, admission.context.signal)))
        : await executeCoreTerminal(
          admission.actionId,
          admission.input,
          admission.context,
          true,
          admission.legacyMetadataLabel,
          admission,
        );
      return admission.context.actionAutomationAdmission?.settle(result, admission.context) ?? result;
    }),
  });

  function settlePrepareResult(
    actionId: ActionId,
    result: ActionExecuteResult | PrivatePrepareResult,
  ): PrivatePrepareResult {
    // Preparation has not entered the input transport. Preserve a definitive
    // authorization refusal as the send result consumed by plugin callers.
    if (!('kind' in result) && actionId === 'session.message.send'
      && !result.ok && result.errorCode === 'not_authenticated') {
      result = { ok: true, result: { status: 'rejected', code: 'session_input_unauthorized' } };
    }
    return 'kind' in result ? result : { kind: 'settled', result: settleActionOutput(actionId,
      result.ok ? result : classifyExecutionRunStartPreDispatchFailure(actionId, result)) };
  }

  // A new ordinary invocation keeps the authenticated caller, never its
  // parent's consent or host-reviewed admission services.
  const ordinaryChildContext = (context: DaemonReplayContext & UsageReadChildContext): ActionExecutorContext => {
    const { [verifiedDaemonReplayHome]: _parentReplayHome, [admittedUsageReadChild]: _parentUsageChild,
      bypassApprovals: _parentBypass, presentUserConfirmation: _parentConfirmation,
      projectSetupSetRootInput: _parentSetupRoot,
      presentUserApproval: _parentApproval, approvedActionReplay: _parentReplay, accountErasureConsent: _parentErasureConsent,
      hostReviewedChild: _parentReviewedChild, admittedHostReviewedChildren: _parentReviewedChildren,
      actionAutomationAdmission: _parentAutomationAdmission,
      prepareAdmittedExecutionOrigin: _parentExecutionOrigin,
      admittedProjectActionPlacement: _parentProjectActionPlacement,
      invocationServices: _parentServices, executeHostReviewedChildAction: _parentHostChildAction,
      workflowAgentStartScope: _parentTriggerStart, admittedSessionRolesV1: _parentSessionRoles,
      admittedSessionBirthSettings: _parentBirthSettings,
      startedCrewRunRow: _parentCrewRunRow, startedCrewRunRole: _parentCrewRunRole, ...caller } = context;
    return caller;
  };

  /** The Task is already saved. Only its creator's working Session may propose the private draft. */
  async function createSettledTaskDiscussionDraft(
    transition: z.infer<typeof InternalTaskTransitionInputSchema>,
    { todo, scope }: Extract<InternalTaskMutationOutput, { status: 'applied' }>,
    context: ActionExecutorContext,
    executeHostChild: (id: ActionId, input: unknown, context: ActionExecutorContext) => Promise<ActionExecuteResult>,
  ): Promise<{ errorCode: string; error: string } | undefined> {
    const { claim, expectedVersion } = transition;
    const origin = context.approvedActionReplay?.origin;
    const caller = origin?.caller ?? context.actionCaller;
    const owner = todo.ownerAccountId ?? scope.accountId;
    if (caller?.kind !== 'session' || !todo.discussion || claim?.kind !== 'result' || !claim.report?.trim()
      || (todo.createdBy ?? owner) !== context.runtimeAccountId || scope.accountId !== context.runtimeAccountId
      || readAccountChangeRefusalV1(context)) return;
    if (expectedVersion === undefined || !isSameHome(todo.discussion.serverId, context.serverId, context)
      || context.externalActionCredential || context.externalActionExecutionAuthorization) {
      return { errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' };
    }
    const localId = deriveDiscussionTaskReturnLocalIdV1({ ownerAccountId: owner, taskId: todo.id, expectedVersion });
    const draftContext: ActionExecutorContext = {
      ...ordinaryChildContext(context), actionCaller: caller, defaultSessionId: caller.sessionId, actionRequestId: localId,
      discussionReplyReturn: undefined, verifiedPersonDiscussionAnswer: undefined,
      // The draft is the Task owner's own, checked above. A turn that names nobody is no other person's request.
      ...(context.actionRequestAttributionV1?.requester ? {} : { actionRequestAttributionV1: undefined }),
    };
    const editions = new Map<string, { artifactId: string; bodyVersion: number; copyId: string; title?: string; kind?: string; mime?: string }>();
    for (const source of todo.results ?? []) {
      const copyId = derivePrivateArtifactSourceIdV1(JSON.stringify([localId, source.artifactId, source.bodyVersion]), null);
      if (editions.has(copyId)) continue;
      const read = await executeHostChild('artifact.get', {
        artifactId: source.artifactId, revision: { bodyVersion: source.bodyVersion },
      }, { ...draftContext, artifactReadOnly: true }).catch(() => null);
      const opened = read?.ok ? ArtifactActionOutputSchemasV1['artifact.get'].safeParse(read.result) : null;
      const header = opened?.success ? opened.data.artifact?.header : null;
      editions.set(copyId, { ...source, copyId, ...(typeof header?.title === 'string' ? { title: header.title } : {}),
        ...(typeof header?.kind === 'string' ? { kind: header.kind } : {}),
        ...(typeof header?.mime === 'string' ? { mime: header.mime } : {}) });
    }
    const captured = [...editions.values()];
    const draft = DiscussionPostActionInputV1Schema.safeParse({
      discussionId: todo.discussion.discussionId, localId, content: { v: 1, parts: [
        { t: 'triage_entry', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(todo.id, owner) } },
        { t: 'text', text: todo.title.normalize('NFC') },
        { t: 'text', text: '\n\n' + claim.report.normalize('NFC') },
        ...captured.map(edition => buildReturnedTaskEditionPart(edition.copyId, edition.title)),
      ] },
    });
    if (!draft.success) return { errorCode: 'invalid_parameters', error: 'invalid_parameters' };
    try {
      const created = await createActionApprovalRequest({ actionId: 'discussion.post', input: draft.data,
        actionArgs: draft.data, preview: captured.length ? { taskReturnEditions: captured.map(({ title: _title, ...edition }) => edition) } : null, context: draftContext, approval: { flow: 'deferred', result: 'required' },
        sharedRequesterRequest: false, humanApprovalRequired: true, discussionDraftReview: true });
      if (!created.ok && created.errorCode !== 'approval_request_conflict') return { errorCode: created.errorCode, error: created.error };
    } catch (error) {
      const failure = normalizeActionExecutorThrownError(error, 'approval.artifact_create');
      // The Task owner already admitted this finish. Its approval identity may
      // belong to the earlier turn that first proposed the same return.
      if (failure.errorCode !== 'approval_request_conflict') return { errorCode: failure.errorCode, error: failure.error };
    }
  }

  // Ordinary starts and explicit Ask prepare the same launch under the original requester.
  const prepareSessionStart = async (
    actionId: ActionId,
    input: unknown,
    context: ActionExecutorContext,
    startOperand: NonNullable<ReturnType<typeof readSessionStartOperandV1>>,
    executeHostChild: (id: ActionId, input: unknown, context: ActionExecutorContext) => Promise<ActionExecuteResult>,
    options?: Readonly<{ hostInternal: boolean; approvalReplay: boolean; retainSessionBirth?: true }>,
  ): Promise<ActionExecuteFailure | Readonly<{ ok: true; input: unknown; context: ActionExecutorContext;
    agentStartContext?: ActionExecutorContext['agentStartContext'];
    freshSessionSelection?: Readonly<{
      freshSessionTarget: NonNullable<SessionSpawnNewActionInputV2['agentTarget']>;
      freshSessionHasAuthoredModel?: true;
    }>;
    callerPermission?: Extract<ReturnType<typeof resolveAgentEffectivePermission>, { ok: true }> }>> => {
    const { approvalReplay = false, hostInternal = false } = options ?? {};
    let preparedInput = input;
    let ctx = context;
    const spokenModelName = actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
      ? readNonEmptyString(readRecord(input).spokenModelName) : undefined;
    let startDocuments: SessionStartDocumentsV1 | undefined;
    const directSessionStart = actionId === SESSION_SPAWN_NEW_ACTION_ID_V1;
    const parsedStart = startOperand.input;
    const authoredSession = directSessionStart ? parsedStart as SessionSpawnNewActionInputV2 : undefined;
    const workflowDefault = ctx.actionCaller?.kind === 'workflowRun' && ctx.workflowAgentDefault?.actionId === actionId
      ? ctx.workflowAgentDefault : undefined;
    const freshSessionSelection = !workflowDefault && authoredSession?.agentTarget && readSessionSpawnConfigurationSource(authoredSession) !== 'retained'
      ? {
          freshSessionTarget: authoredSession.agentTarget,
          ...(readSessionSpawnModelChoice(authoredSession, authoredSession.agentTarget) !== undefined
            ? { freshSessionHasAuthoredModel: true as const } : {}),
        }
      : undefined;
    const profileId = typeof parsedStart.profileId === 'string' ? parsedStart.profileId : undefined;
    const discussionStart = isDiscussionInviteActionIdV1(actionId);
    const reservesWorkflowParticipant = readWorkflowDiscussionReservation(actionId, ctx.actionCaller);
    // A saved choice names no Agent. It is resolved here, before the invitation stores its launch.
    const authoredDiscussionChoice = discussionStart && parsedStart.agentTarget === undefined;
    const includesSessionStart = directSessionStart || !reservesWorkflowParticipant
      && (profileId !== undefined || typeof parsedStart.crewId === 'string' || authoredDiscussionChoice
        || typeof parsedStart.roleId === 'string' && parsedStart.agentTarget === undefined);
    let openedRoleOverride: { roleId: string | undefined } | undefined;
    const readStartInput = () => {
      const selection = discussionStart && !authoredDiscussionChoice
        ? projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse(parsedStart))
        : SessionSpawnNewMachineActionInputV2Schema.parse(parsedStart);
      return openedRoleOverride ? { ...selection, ...openedRoleOverride } : selection;
    };
    const admittedAgentStart = readAdmittedAgentStartV1(actionId, ctx, readRecord(input));
    const carriesWorkflowSessionStart = ctx.actionCaller?.kind === 'workflowRun' && admittedAgentStart && !workflowDefault
      && parsedStart.agentTarget && parsedStart.executionTarget;
    // An admitted Workflow step never opens a Crew row, so it says so instead of starting without the row's setup.
    if (directSessionStart && parsedStart.crewRowId && ctx.actionCaller?.kind === 'workflowRun' && admittedAgentStart) {
      return { ok: false, error: 'crew_row_unavailable', errorCode: 'crew_row_unavailable',
        details: { crewRowId: parsedStart.crewRowId }, effectAttempted: false };
    }
    const scopedStart = directSessionStart && ctx.externalActionExecutionAuthorization?.binding.actionId === actionId
      && ctx.externalActionExecutionAuthorization.binding.restrictedTarget === true;
    const carriesReviewedPresetStart = profileId !== undefined && ctx.approvedLaunchProfile?.profileId === profileId
      && (approvalReplay || directSessionStart && hostInternal);
    const carriesReviewedCrewStart = ctx.admittedSessionRolesV1 !== undefined && (approvalReplay || hostInternal);
    // The person's own host already opened this Crew and wrote its Role into the start: before it signs, or as the signed
    // origin of a row. Target preparation still owns the Machine launch.
    const carriesOpenedCrewStart = directSessionStart && ctx.sessionCreationDefaults !== undefined
      && (ctx.externalActionExecutionAuthorization
        ? ctx.externalActionExecutionAuthorization.binding.actionId === actionId && ctx.admittedSessionRolesV1?.startedCrewRow !== undefined
        : ctx.admittedSessionRolesV1 !== undefined
          && (parsedStart.crewId !== undefined || ctx.admittedSessionRolesV1.startedCrewRow !== undefined));
    const needsSessionStart = includesSessionStart && !approvalReplay && !carriesReviewedPresetStart && !carriesReviewedCrewStart
      && !carriesOpenedCrewStart && !scopedStart && !ctx.admittedPresetSecretBindingsV1 && (!admittedAgentStart || workflowDefault !== undefined);
    const sessionStartCaller = needsSessionStart && isAgentCaller(ctx) ? resolveAgentEffectivePermission(ctx) : undefined;
    if (sessionStartCaller && !sessionStartCaller.ok) return sessionStartCaller.error;
    let preparedSessionStart: ActionExecutorContext['agentStartContext'];
    if (needsSessionStart && !sessionStartCaller) {
      const input = readStartInput();
      const opened = await openPersonSessionStartV1(input, deps, ctx);
      if (!opened.ok) return opened;
      if (opened.documents.preset || opened.documents.role || opened.documents.row || opened.context.admittedSessionRolesV1) {
        startDocuments = opened.documents;
      }
      ctx = opened.context;
    } else if (needsSessionStart && sessionStartCaller) {
      const input = readStartInput();
      const opened = await openSessionStartPresetV1(input, deps, ctx);
      if (!opened.ok) return opened;
      const { preset, roleId, presetCrewId, admittedPresetSecretBindingsV1 } = opened;
      const crewId = input.crewId ?? presetCrewId;
      if (hasConflictingCrewSessionStartV1(input, presetCrewId) || input.keepRunningAsBot && !crewId) {
        return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
      }
      if (admittedPresetSecretBindingsV1) ctx = { ...ctx, admittedPresetSecretBindingsV1 };
      if (roleId || crewId || input.crewRowId || !input.agentTarget || !input.executionTarget || ctx.defaultSessionId) {
        // The parent Action can create the Role that its Session starts with. The Role list read before that is read again.
        const capturedStart = roleId && ctx.actionCaller?.kind === 'session' && !ctx.agentStartContext?.roles[roleId]
          ? undefined : ctx.agentStartContext;
        let start = await resolveActionAgentStartContextV1(deps,
          { ...ctx, agentStartContext: capturedStart, callerPermissionMode: sessionStartCaller.effectiveCallerMode },
          undefined, { readBotPause: true, ...(ctx.requesterReviewRequired && !roleId && !crewId && !input.crewRowId
            ? { purpose: 'workflow_scope' } : !roleId ? freshSessionSelection : undefined) });
        if (start && 'ok' in start) return start;
        if (!start) return actionStartTargetUnavailableV1(ctx, 'agent_start_context', 'agent_start_context_unavailable');
        const parent = start.caller.kind === 'session' ? {
          agentTarget: start.baseline.configuration?.agentTarget,
          executionTarget: ctx.serverId && start.baseline.machineId
            ? { serverId: ctx.serverId, machineId: start.baseline.machineId } : undefined,
          directory: start.baseline.directory && !selectsNewSessionProject(input)
            ? { kind: 'path' as const, path: start.baseline.directory } : undefined,
          approvalProfileId: ctx.approvalProfileId,
          approvalProfileTeamOrGroupDerived: ctx.approvalProfileTeamOrGroupDerived,
          permissionMode: start.callerPermissionCeiling,
        } : undefined;
        const { baseline } = start;
        const parentRoster = start.caller.kind === 'session' && start.crew
          ? { sessionId: start.caller.sessionId, crew: start.crew } : undefined;
        const roles = start.roles;
        const crewStart = parentRoster || crewId || input.crewRowId
          ? await openCrewStartDocumentsV1({ kind: 'session', crewId,
            crewRowId: input.crewRowId, roleId, parent: parentRoster,
            inheritDefaultList: !selectsNewSessionProject(input) }, {
            roles, rolesLeftOut: start.rolesLeftOut, isSessionEngine: engine => isCallerEngineV1(engine, baseline),
            // The caller's Role snapshot can supply its own engine to Roles whose authored Agent is unset.
            ...(input.crewId && input.crewRowId && deps.roleActionExecute ? {
              openRole: async (id: string) => roles[id]?.enabled
                ? openStartRoleV1(id, deps, ctx) : { ok: true as const, role: roles[id] },
            } : {}),
            ...createCrewStartDocumentPortsV1(deps, ctx),
          }) : undefined;
        if (crewStart && !crewStart.ok) return crewStart;
        const role = crewStart?.startedCrewRow ? crewStart.role : roleId ? start.roles[roleId] : undefined;
        if (roleId && !crewStart?.startedCrewRow && !role?.enabled) {
          const roleLeftOut = role ? undefined : start.rolesLeftOut?.find(entry => entry.roleId === roleId);
          if (roleLeftOut) return createRoleLeftOutFailureV1(roleLeftOut);
          return { ok: false, errorCode: 'role_target_unavailable', error: 'role_target_unavailable', details: { roleId } };
        }
        const startsSavedRow = crewStart?.startedCrewRow?.crewName !== undefined;
        if (startsSavedRow && role) start = { ...start, roles: { ...roles, [role.roleId]: role } };
        if (crewStart) {
          const captured = captureRowPresetSecretBindingsV1(preset, crewStart.rowPreset, input.secretReferenceOverlay, ctx, crewStart.row);
          if (!captured.ok) return captured;
          ctx = { ...captured.context, admittedSessionRolesV1: snapshotSessionRolesAtSpawnV1({
            leadSessionId: !startsSavedRow && start.caller.kind === 'session' ? start.caller.sessionId : undefined,
            roles: startsSavedRow ? role ? { [role.roleId]: role } : {} : start.roles, roleId: role?.roleId,
            notes: startsSavedRow ? undefined : ctx.sessionRoleConfiguration?.notes,
            crew: crewStart.crew, startedCrewRow: crewStart.startedCrewRow,
          }) };
        }
        if (crewStart?.startedCrewRow && role?.roleId !== input.roleId) openedRoleOverride = { roleId: role?.roleId };
        if (crewStart?.takesSessionAgent && !preset) start = { ...start, crewRowTakesSessionAgent: true };
        preparedSessionStart = start;
        const retainedParent = startsSavedRow ? undefined : parent;
        startDocuments = { preset, row: crewStart?.row, role, crewId, parent: retainedParent && start.crewRowTakesSessionAgent
          ? { ...retainedParent, modelSelection: readCapturedSessionModel(start) } : retainedParent };
        ctx = { ...ctx, agentStartContext: start };
      } else if (preset) startDocuments = { preset };
    }
    if (startDocuments && startOperand.presetEngineFallback) {
      startDocuments = { ...startDocuments, presetEngineFallback: startOperand.presetEngineFallback };
    }
    // Replay and host children spend the Session selection that their parent admitted.
    let nestedStart: ApprovedLaunchProfileV1['nested'];
    // An accepted step normally reads current defaults for unset choices. A scoped Workflow Session
    // starts from the saved input through its signed birth, which does not read the requester's Settings.
    const retainWorkflowBirth = options?.retainSessionBirth === true && carriesWorkflowSessionStart;
    if (includesSessionStart && !retainWorkflowBirth && (directSessionStart || !carriesWorkflowSessionStart)
      && !carriesReviewedPresetStart && !carriesReviewedCrewStart && !scopedStart) {
      const applyStartInput = (input: SessionSpawnNewActionAuthoringInputV2) => {
        if (discussionStart) {
          if (authoredDiscussionChoice && !input.agentTarget) {
            throw createActionExecuteFailureError(actionStartTargetUnavailableV1(ctx, 'agent_start_context', 'selection_unavailable'));
          }
          // A participant reads in the Discussion's folder, so its Preset's "New worktree" doesn't apply.
          const admitted = admitSessionSpawnNewActionInputV2(input.checkoutCreationDraft?.automatic
            ? { ...input, checkoutCreationDraft: undefined } : input);
          const selection = projectDiscussionProfileSelectionV1(admitted);
          if (profileId !== undefined) nestedStart = { kind: 'discussion', selection };
          // The slot stores the launch its Session is born with, a Preset's choices included: the Home compares the two.
          if (authoredDiscussionChoice || profileId !== undefined) preparedInput = startOperand.withInput(projectDiscussionModelParticipantLaunchV1({
            // People see who they chose, not only the model it runs on.
            ...admitted, ...(authoredDiscussionChoice ? { title: startDocuments?.preset?.name ?? startDocuments?.role?.name } : {}) }));
          else preparedInput = startOperand.withInput(applyDiscussionProfileSelectionV1(
            SessionSpawnNewInputV2Schema.parse(parsedStart), selection));
        } else {
          if (!directSessionStart) nestedStart = { kind: 'copy' };
          preparedInput = startOperand.withInput(input);
        }
      };
      const prepare = ctx.requesterReviewRequired || startsReviewedPreparation(ctx, actionId, input)
        ? undefined : deps.prepareSessionSpawnNewInput;
      try {
        const requested = readStartInput();
        if ('fixCheckout' in requested && requested.fixCheckout && !prepare) {
          return { ok: false as const, effectAttempted: false,
            errorCode: 'session_checkout_choice_unavailable', error: 'session_checkout_choice_unavailable' };
        }
        const input = startDocuments && workflowDefault
          ? resolveWorkflowAgentDefaultV1(requested, workflowDefault, startDocuments) : requested;
        if (!prepare && startDocuments) {
          const routingFor = deps.readSessionStartAgentRouting;
          if (routingFor) {
            const start = projectSessionSpawnStartV1(input, { documents: startDocuments, routingFor, managed: {} });
            if (!start.ok) return { ok: false as const, errorCode: start.refusal.code, error: start.refusal.code, details: start.refusal };
            applyStartInput(start.input);
          } else if (startDocuments.preset || startDocuments.role || startDocuments.row || input.keepRunningAsBot) {
            return actionStartTargetUnavailableV1(ctx, 'agent_start_context', 'selection_unavailable');
          } else if (startDocuments.parent) {
            const { agentTarget, executionTarget } = startDocuments.parent;
            const target = agentTarget && parseBackendTargetKeyV2(buildBackendTargetKeyV2(agentTarget));
            if (!input.agentTarget && target?.kind === 'backend') {
              return actionStartTargetUnavailableV1(ctx, 'agent_start_context', 'selection_unavailable');
            }
            applyStartInput({ ...input,
              agentTarget: input.agentTarget ?? (target?.kind === 'agent' ? target : undefined),
              executionTarget: input.executionTarget ?? executionTarget });
          }
        }
        if (spokenModelName) {
          const named = await prepareVoiceNamedModelSpawn(SessionSpawnNewMachineActionInputV2Schema.parse(preparedInput), spokenModelName,
            ctx, prepare && ((input, context) => prepareSessionStartActionInvocationV1(prepare, input, context, deps, startDocuments)),
            (input, context) => executeHostChild('action.options.resolve', input, context));
          if (!named.ok) return named;
          preparedInput = named.input;
          ctx = named.context;
        } else if (prepare) {
          const prepared = await prepareSessionStartActionInvocationV1(prepare, input, ctx, deps, startDocuments);
          if (!carriesWorkflowSessionStart) applyStartInput(prepared.input);
          else if (ctx.workflowTriggerAsk) {
            const { permissionMode, agentModeId, configuration } = prepared.input;
            applyStartInput({ ...input, permissionMode, agentModeId, configuration });
          }
          ctx = prepared.context;
        }
      } catch (error) {
        const failure = parseActionExecuteFailure(error);
        if (failure) return failure;
        throw error;
      }
    }
    const launchProfileRevision = startDocuments?.preset ? readLaunchProfileRevisionV1(startDocuments.preset) : undefined;
    if (profileId !== undefined && launchProfileRevision) {
      ctx = { ...ctx, approvedLaunchProfile: { profileId, revision: launchProfileRevision, ...(nestedStart ? { nested: nestedStart } : {}) } };
    }
    return { ok: true, input: preparedInput, context: ctx, agentStartContext: preparedSessionStart,
      freshSessionSelection, callerPermission: sessionStartCaller };
  };

  const executeCore = async (
    actionId: ActionId,
    input: unknown,
    context?: ActionExecutorContext,
    inputAlreadyBound = false,
    legacyMetadataLabel?: string,
    options?: CoreOptions,
  ): Promise<ActionExecuteResult | PrivatePrepareResult> => {
    const originalToolInput = options?.sessionAllowedToolInput ?? input;
    let parentOwnsSessionAllowHistory = false;
    const childHistory = (caller: ActionExecutorContext) => parentOwnsSessionAllowHistory
      ? omitChildSessionAllowedActionHistory(caller) : caller;
    // Child positions belong to this parent invocation, including its local
    // and routed branches. Count per Action so a completed grant/read on retry
    // cannot shift another Action's slots. Nested parents extend the same path.
    const childPositions = new Map<ActionId, number>();
    const nextChildRequestId = (childId: ActionId, parentRequestId: string) =>
      deriveActionChildRequestIdV1({ parentRequestId, parentActionId: actionId, childActionId: childId,
        position: childPositions.get(childId) ?? 0 });
    const childSessionContext = (childId: ActionId, childInput: unknown, caller: ActionExecutorContext): ActionExecutorContext => {
      if (!caller.sessionTargetsV1) return caller;
      const sessionTargetsV1 = projectChildActionSessionTargetsV1({ parentActionId: actionId, actionId: childId,
        input: childInput, declaration: readActionSessionTargetDeclaration(childId, childInput, caller), snapshot: caller.sessionTargetsV1,
        sameHome: isSameHome(caller.sessionTargetsV1?.targets[0]?.serverId, caller.serverId, caller) });
      return sessionTargetsV1 === caller.sessionTargetsV1 ? caller : { ...caller, sessionTargetsV1 };
    };
    const rebindDerivedChildFailure = (
      result: ActionExecuteResult,
      parentRequestId: string,
      childRequestId: string | undefined,
    ): ActionExecuteResult => {
      if (result.ok || !parentRequestId || !childRequestId || result.requestId !== childRequestId) return result;
      const failureCause = result.failureCause && !('kind' in result.failureCause)
        ? result.failureCause.requestId === undefined
          ? { ...result.failureCause, requestId: childRequestId }
          : result.failureCause
        : result.failureCause;
      return carryActionFailureDiagnostic({
        ...result,
        requestId: parentRequestId,
        ...(failureCause === undefined ? {} : { failureCause }),
      }, result);
    };
    const executeChild = async (childId: ActionId, childInput: unknown, childContext: ActionExecutorContext, hostInternal: boolean,
      execute?: (actionId: ActionId, input: unknown, context: ActionExecutorContext) => Promise<ActionExecuteResult>,
      continuationSourceId?: string) => {
      const inheritedCaller = hostInternal ? childContext : ordinaryChildContext(childContext);
      // A child is a new authored invocation. Only transport of the same spawn
      // retains its captured creation context.
      const { sessionCreationDefaults: _parentCreationDefaults,
        admittedSessionBirthSettings: _parentBirthSettings,
        sessionCreationPresetPlacement: _parentPresetPlacement,
        managedContinuationSessionCreationTag: _parentContinuationCreationTag,
        actionAutomationAdmission: _parentAutomationAdmission,
        admitOpenedManagedPresetShare: _parentPresetShareAdmission,
        prepareAdmittedExecutionOrigin: _parentExecutionOrigin,
        deliveredApprovalArtifactId: _parentDeliveredApproval,
        admittedProjectActionPlacement: _parentProjectActionPlacement, ...caller } = inheritedCaller;
      const childCaller = childSessionContext(childId, childInput,
        hostInternal ? omitChildSessionAllowedActionHistory(caller) : childHistory(caller));
      const parentRequestId = normalizeId(childCaller.actionRequestId);
      const childRequestId = continuationSourceId ?? (parentRequestId ? nextChildRequestId(childId, parentRequestId) : undefined);
      let derivedContext: SecondOpinionChildContext = { ...childCaller,
        ...(childRequestId ? { actionRequestId: childRequestId } : {}),
        [secondOpinionChildApproval]: continuationSourceId ? { actionId: childId, sourceId: continuationSourceId } : undefined,
      };
      childPositions.set(childId, (childPositions.get(childId) ?? 0) + 1);
      // Accepting the repair confirms the conditional locator write
      // derived by the repair owner. The new invocation uses its usual proof.
      const parentApproval = childContext.presentUserApproval;
      if (!hostInternal && actionId === WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1
        && childId === WORKFLOW_DEFINITION_UPDATE_ACTION_ID_V1 && Array.isArray(readRecord(childInput).locatorEdits)
        && parentApproval?.actionId === actionId && parentApproval.requestId === parentRequestId
        && parentApproval.decidingAccountId === childCaller.runtimeAccountId
        && isPresentUserHostInvocation(derivedContext)) {
        derivedContext = bindPresentUserActionConfirmationV1(childId, childInput, derivedContext);
      }
      if (!hostInternal && execute) {
        return rebindDerivedChildFailure(await execute(childId, childInput, derivedContext), parentRequestId, childRequestId);
      }
      // A private Review continuation remains Review-scoped. It can spend
      // the admitted corpus only for the same caller, Home, Account and target.
      let inheritedScope: CoreOptions['workflowSessionScope'];
      if (hostInternal && workflowSessionScope !== undefined) {
        inheritedScope = sameStrictJsonValue(childCaller.actionCaller, ctx.actionCaller)
          && isSameHome(childCaller.serverId, ctx.serverId, ctx)
          && childCaller.expectedAccountId === ctx.expectedAccountId
          && childCaller.runtimeAccountId === ctx.runtimeAccountId
          && sameStrictJsonValue(childCaller.externalActionTarget ?? null, ctx.externalActionTarget ?? null)
          ? workflowSessionScope : null;
      }
      if (!hostInternal && deps.executeOrdinaryChildAction) {
        const routed = await deps.executeOrdinaryChildAction({ actionId: childId, input: childInput, context: derivedContext });
        if (routed) return rebindDerivedChildFailure(routed, parentRequestId, childRequestId);
      }
      const sameHome = hostInternal && actionId === 'discussion.second_opinion.start' ? options?.sameHome : undefined;
      const result = await executeInvocation(childId, childInput, derivedContext, hostInternal, inheritedScope, sameHome);
      const requestId = derivedContext.actionRequestId;
      if (actionId !== TEAM_SETUP_RUN_ACTION_ID_V1 || !hostInternal || !deps.observeDeferredActionResult
        || !requestId || !result.ok) return rebindDerivedChildFailure(result, parentRequestId, childRequestId);
      const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
      if (!approval.success) return result;
      ctx.onTeamSetupBatchProgress?.({ kind: 'childApproval', artifactId: approval.data.artifactId });
      try {
        return rebindDerivedChildFailure(
          await deps.observeDeferredActionResult({ result, actionId: childId, requestId, signal: derivedContext.signal }),
          parentRequestId,
          childRequestId,
        );
      } finally {
        ctx.onTeamSetupBatchProgress?.({ kind: 'childApproval', artifactId: null });
      }
    };
    const executeHostChild = (childId: ActionId, childInput: unknown, childContext: ActionExecutorContext) =>
      executeChild(childId, childInput, childContext, true);
    const executeSecondOpinionChild = async (childId: ActionId, childInput: unknown,
      childContext: ActionExecutorContext, draftDigest: string): Promise<ActionExecuteResult> => {
      const readContinuation = deps.approvalsReadContinuation;
      const accountId = normalizeId(childContext.runtimeAccountId);
      if (!readContinuation || !accountId) return executeHostChild(childId, childInput, childContext);
      const caller = projectApprovalExecutionOriginCaller(childContext.actionCaller ?? { kind: 'host' });
      if (!caller) return approvalContextUnavailable();
      const binding = childContext.externalActionExecutionAuthorization?.binding;
      const attribution = childContext.actionRequestAttributionV1;
      const occurrence = JSON.stringify(['discussion.second_opinion.start',
        binding?.serverIdentityId ?? childContext.serverIdentityId ?? childContext.serverId,
        accountId, caller, attribution?.requester ?? attribution?.requestRef ?? null,
        childContext.externalActionCredential?.principalId ?? null,
        childContext.externalActionCredential?.credentialId ?? null,
        childContext.authority ?? 'account_automation', draftDigest,
        childId, computeActionInputApprovalDigestV1(childId, childInput)]);
      let continuation: Awaited<ReturnType<typeof readContinuation>>;
      try {
        continuation = await readContinuation({ accountId, actionId: childId, occurrence, context: childContext });
      } catch (error) {
        return { ok: false, ...normalizeActionExecutorThrownError(error, 'approval.artifact_read'), effectAttempted: false };
      }
      if (!continuation) return executeHostChild(childId, childInput, childContext);
      const { sourceId, artifactId, request } = continuation;
      if (request) {
        const recorded = buildActionExecuteResultFromRecordedApprovalExecution(request);
        if (recorded) return recorded;
        if (isApprovalRequestV2InFlightStatus(request.status)) {
          return { ok: true, result: { kind: 'approval_request_created', artifactId, actionId: childId } };
        }
        const errorCode = request.status === 'rejected' ? 'approval_rejected' : request.status === 'canceled' ? 'approval_canceled' : null;
        return errorCode ? { ok: false, errorCode, error: errorCode } : approvalContextUnavailable();
      }
      // The private child request has its own occurrence. The original signed
      // parent binding remains intact for first execution and eventual consent.
      return executeChild(childId, childInput, childContext, true, undefined, sourceId);
    };
    // A locally issued reviewed child already carries the issuer's exact
    // policy and proof. Re-enter through the existing host route rather than
    // the ordinary-child ingress, which intentionally strips those facts.
    const withHostReviewedChildAction = (caller: ActionExecutorContext): ActionExecutorContext => ({ ...caller,
      executeHostReviewedChildAction: (childId, childInput, childContext) => executeHostChild(childId, childInput, childContext),
    });
    const withOrdinaryChildAction = (caller: ActionExecutorContext): ActionExecutorContext => ({ ...caller,
      executeOrdinaryChildAction: (childId, childInput, childOptions) => executeChild(childId, childInput, { ...caller,
        ...(childOptions?.signal ? { signal: childOptions.signal } : {}),
        ...(childOptions?.serverId ? { serverId: childOptions.serverId } : {}),
        ...(childOptions?.expectedAccountId ? { expectedAccountId: childOptions.expectedAccountId } : {}),
        ...(childOptions?.externalActionTarget ? { externalActionTarget: childOptions.externalActionTarget } : {}),
      }, false, childOptions?.execute),
    });
    const stopThenArchiveSession = async (sessionId: string, childContext: ActionExecutorContext): Promise<ActionExecuteResult> => {
      const stopped = await executeHostChild('session.stop', { sessionId, stopIntent: 'lifecycle_control' }, childContext);
      if (!stopped.ok || isDeferredApprovalResult(stopped)) return stopped;
      const stopFailure = readSessionStopConfirmationFailure(sessionId, stopped.result);
      if (stopFailure) return stopFailure;
      return await executeHostChild('session.archive', { sessionId, alsoArchiveReports: false }, childContext);
    };
    const executeUsageReadChild: UsageActionReadChild = (childId, childInput, operation, environmentIds) => {
      const caller = ordinaryChildContext(ctx);
      const sessionChild = ctx.executeOrdinaryChildAction;
      if (environmentIds === undefined && childId === ACTION_INVOKE_ACTION_ID_V1 && sessionChild) {
        return executeChild(childId, childInput, { ...ctx, ...operation }, false,
          (id, input, child) => sessionChild(id, input, { actionRequestId: child.actionRequestId,
            signal: child.signal, externalActionTarget: child.externalActionTarget }));
      }
      const context: UsageReadChildContext = { ...caller, ...operation,
        ...(childId === ACTION_INVOKE_ACTION_ID_V1 ? { requiredContributedActionDangerLevel: 'safe' as const } : {}) };
      if (environmentIds !== undefined) {
        // Supply the projected query selection when the reader has no explicit list operand.
        // Home authorizes the actual child request against the signed grant.
        if (childId === DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1) {
          const list = readRecord(childInput);
          if (list.environmentIds === undefined) childInput = { ...list, environmentIds };
        }
        context[admittedUsageReadChild] = { actionId: childId, input: childInput, target: context.externalActionTarget };
      }
      return executeHostChild(childId, childInput, context);
    };
    const existingAdmission = options?.prepared;
    let workflowSessionScope = existingAdmission ? existingAdmission.workflowSessionScope : options?.workflowSessionScope;
    // Public ingress normalized the caller; replay/continuation contexts are host-owned.
    const { approvalDeciderRequirement, ...invocationContext } = existingAdmission?.context ?? context ?? {};
    const creatorDeciderRequirement = existingAdmission?.creatorDeciderRequirement ?? approvalDeciderRequirement;
    let ctx: ActionExecutorContext = withHostReviewedChildAction(invocationContext);

    if (actionId === SECRET_REQUEST_ACTION_ID_V1 && readRecord(input).value !== undefined) {
      return { ok: false, errorCode: 'confidential_choice_required', error: 'confidential_choice_required' };
    }

    const birthCallerFailure = existingAdmission ? null : sessionBirthCallerFailure(actionId, input, ctx);
    if (birthCallerFailure) return birthCallerFailure;

    const originationPreferenceFailure = resolveActionOriginationPreferenceFailureV1(actionId, ctx);
    if (originationPreferenceFailure) return originationPreferenceFailure;

    const listAccessFailure = resolveActionSessionListAccessFailure(actionId, ctx, input);
    if (listAccessFailure) return listAccessFailure;

    const spec = getActionSpec(actionId);
    // On a shared turn, choosing the Session owner's credential requires their decision.
    const asksCredentialOwner = ctx.actionCaller?.kind === 'session' && classifySignedProviderSecretBindV1({
      authorization: ctx.externalActionExecutionAuthorization, actionId, input, sessionId: ctx.actionCaller.sessionId,
      requestId: ctx.actionRequestId,
    }) === 'own_account_session' && isSharedRequesterActionV1(ctx);
    if (!options?.sessionTargetLeaf && !existingAdmission) {
      // Decided before anything is prepared or anyone is asked, also for an Ask an Agent files itself.
      const asks = actionId === 'approval.request.create';
      const requestedEffect = asks ? ActionIdSchema.safeParse(readRecord(input).actionId).data : actionId;
      // An Action's own steps were decided with that Action.
      const foreignPageRefusal = options?.hostInternal ? null
        : readForeignPageRefusalV1(requestedEffect ?? actionId, asks && requestedEffect ? readRecord(input).actionArgs : input, ctx);
      if (foreignPageRefusal) return foreignPageRefusal;
      const accountChangeRefusal = requestedEffect && !asksCredentialOwner
        ? readActionAccountChangeRefusalV1(requestedEffect, asks ? readRecord(input).actionArgs : input, ctx) : null;
      if (requestedEffect && accountChangeRefusal) {
        const named = await nameRequesterCommitV1(requestedEffect, asks ? readRecord(input).actionArgs : input, ctx, deps.hasRequesterGitIdentity);
        if (!named || !('input' in named)) return named ?? accountChangeRefusal;
        input = asks ? { ...readRecord(input), actionArgs: named.input } : named.input;
      } else if (requestedEffect && readRecord(asks ? readRecord(input).actionArgs : input).gitIdentityOfTurn !== undefined) {
        // Whose message a commit belongs to comes from the admitted turn alone.
        return { ok: false, errorCode: 'invalid_input', error: 'invalid_input' };
      }
      // A read an admitted Action makes itself was decided with that Action.
      const accountReadRefusal = options?.hostInternal ? null
        : readActionAccountReadRefusalV1(requestedEffect ?? actionId, asks && requestedEffect ? readRecord(input).actionArgs : input, ctx);
      if (accountReadRefusal) return accountReadRefusal;
      const otherSessionFailure = await resolveOtherPersonSessionScopeFailure(requestedEffect ?? actionId,
        asks ? readRecord(input).actionArgs : input, ctx, deps);
      if (otherSessionFailure) return otherSessionFailure;
      // The Action itself reads this again below; an Ask would otherwise reach the owner first.
      const askedDiscussion = asks && requestedEffect && readAccountChangeRefusalV1(ctx)
        ? await readDiscussionPublicationPolicy(requestedEffect, readRecord(input).actionArgs, ctx) : null;
      if (askedDiscussion && !askedDiscussion.ok) return askedDiscussion;
      const authorityFailure = requiredAuthorityFailure(spec, ctx, input);
      if (authorityFailure) {
        return actionId === 'execution.run.start'
          ? classifyExecutionRunStartFailure(authorityFailure, 'noRunCreated')
          : authorityFailure;
      }
    }
    const hostInternal = options?.hostInternal === true;
    const actionGrantFailure = options?.sessionTargetLeaf || existingAdmission ? null : credentialScopeFailure(actionId, ctx, actionId === 'action.invoke' || hostInternal ? input : undefined,
      true, undefined, hostInternal);
    if (actionGrantFailure) return actionGrantFailure;
    // A present-user host press has no caller Session binding. Its default
    // Session selects the target and does not supply approval policy.
    const accountOnly = (ctx.surface === 'ui' || ctx.surface === 'cli') && isPresentUserHostInvocation(ctx)
      && ctx.approvalProfileId === undefined && ctx.approvalProfile === undefined;
    const requesterPolicyRoot = hostInternal ? readHostReviewedChildRootV1(ctx, actionId, input) : null;
    const admittedRequesterPolicy = readExternalActionRequesterPolicy(actionId, ctx)
      ?? (requesterPolicyRoot ? readExternalActionRequesterPolicy(requesterPolicyRoot.actionId, ctx) : undefined);
    let accountSettings: { settings: ReturnType<typeof readHostActionsSettings> } | undefined;
    // Workflow and Automation discovery may use a different policy surface than their own read admission.
    const discoverySettings = actionId === 'action.spec.search'
      ? existingAdmission?.discoverySettings
        ?? new Map<ActionExecutorContext['surface'], ReturnType<typeof readHostActionsSettings>>()
      : undefined;
    const readInvocationSettings = (caller: ActionExecutorContext) => {
      // Never this computer's own settings: those are its owner's.
      if (admittedRequesterPolicy) return admittedRequesterPolicy.actionChoices?.settings ?? null;
      if (discoverySettings) {
        if (!discoverySettings.has(caller.surface)) {
          discoverySettings.set(caller.surface, readHostActionsSettings(caller));
        }
        return discoverySettings.get(caller.surface);
      }
      return accountOnly ? (accountSettings ??= { settings: readHostActionsSettings(caller) }).settings
        : readHostActionsSettings(caller);
    };
    // A Machine that cannot open the calling Session consumes the facts its own host sealed. Without them it reads, and refuses.
    const sealedSessionApproval = admittedRequesterPolicy?.sessionApproval;
    const sessionApproval = sealedSessionApproval && ctx.actionCaller?.kind === 'session'
      && ctx.actionCaller.sessionId === sealedSessionApproval.sessionApprovalConsents.sessionId ? sealedSessionApproval : undefined;
    if (!existingAdmission && sessionApproval) ctx = { ...ctx, ...sessionApproval };
    const skipSessionApprovalReads = Boolean(
      sessionApproval
      || admittedRequesterPolicy?.admittedSessionCollector
      || isTeamPresetStartDecidedByRequesterV1(requesterPolicyRoot?.actionId ?? actionId, ctx)
      || (admittedRequesterPolicy && (actionId === REVIEW_START_ACTION_ID_V1 || requesterPolicyRoot?.actionId === REVIEW_START_ACTION_ID_V1)),
    );
    if (!existingAdmission && !skipSessionApprovalReads) {
      const readReference = !accountOnly && ctx.approvalProfileId === undefined ? deps.readActionApprovalProfileId : undefined;
      const readConsents = !accountOnly ? deps.readSessionApprovalConsents : undefined;
      const parallel = ctx.actionCaller?.kind === 'session' && readConsents !== undefined;
      let reference: Awaited<ReturnType<NonNullable<typeof readReference>>> = undefined;
      let sessionApprovalConsents: Awaited<ReturnType<NonNullable<typeof readConsents>>> = null;
      try {
        if (parallel) {
          // Consent custody comes from the stamped caller, independently of the profile reference.
          const profileReference = readReference?.(ctx).then(value => {
            if (value && 'ok' in value) throw createActionExecuteFailureError(value);
            return value;
          });
          // A failed consent lookup applies no Session rows, so the Ask returns (unchanged pre-overlap semantics).
          [reference, sessionApprovalConsents] = await Promise.all([profileReference, readConsents(ctx).catch(() => null)]);
        } else if (readReference) reference = await readReference(ctx);
      } catch (error) {
        if (ctx.signal?.aborted) return { ok: false as const, errorCode: 'cancelled', error: 'cancelled' };
        const refusal = parseActionExecuteFailure(error);
        if (refusal) return refusal;
        const errorCode = 'approval_context_unavailable';
        return withActionFailureCauseDiagnostic({ ok: false as const, errorCode, error: errorCode }, error, 'action.approval_context.read');
      }
      if (ctx.signal?.aborted) return { ok: false as const, errorCode: 'cancelled', error: 'cancelled' };
      if (reference !== undefined) {
        if ('ok' in reference) return reference;
        ctx = { ...ctx, ...reference };
      }
      if (!parallel && readConsents) {
        // No stamped caller: a failed lookup cannot supply any Session rows.
        sessionApprovalConsents = await readConsents(ctx).catch(() => null);
        if (ctx.signal?.aborted) return { ok: false as const, errorCode: 'cancelled', error: 'cancelled' };
      }
      ctx = { ...ctx, sessionApprovalConsents };
    }
    if (!existingAdmission && !skipSessionApprovalReads && ctx.approvalProfileId && ctx.approvalProfile === undefined) {
      const approvalProfile = await readActionBoundApprovalProfile(deps, ctx.approvalProfileId, ctx);
      if ('ok' in approvalProfile) return approvalProfile;
      ctx = { ...ctx, approvalProfile };
    }
    const liveEnvironmentScope = existingAdmission?.approvalScope?.kind === 'environment' || spec.approvalScope === 'environment';
    // Home already admitted this Session write. The carrier supplies exposure
    // while the semantic Review Action still owns settings and policy.
    const boundReviewRunRpc = options?.reviewRunRpcCarrier === true && ctx.surface === 'rpc'
      && ctx.rpcSessionAuthorization?.authority === 'sessionOwner'
      && readRecord(input).sessionId === ctx.rpcSessionAuthorization.sessionId;
    const availability = options?.sessionTargetLeaf || existingAdmission && !liveEnvironmentScope || hostInternal
      ? null : resolveAvailabilityForContext(spec, ctx, false, undefined, readInvocationSettings,
        readForeignAudiencePolicyActionId(actionId, input, ctx), boundReviewRunRpc);
    const isApprovalAction = isApprovalActionId(actionId);
    // A host-selected child is a semantic effect of its admitted parent, not
    // another external ingress. Keep the original context for requester and
    // approval provenance, but do not apply its external exposure to the child.
    const enabled = options?.sessionTargetLeaf || existingAdmission && !liveEnvironmentScope ? true : hostInternal
      ? isHostInternalActionEnabled(spec, ctx, readInvocationSettings)
      : availability ? availability.available : isActionEnabled(spec, ctx);
    if (!existingAdmission && !enabled) {
      const unavailable = { ...actionDisabled(availability), effectAttempted: false };
      return actionId === 'execution.run.start'
        ? classifyExecutionRunStartFailure(unavailable, 'noRunCreated')
        : unavailable;
    }
    const bound = existingAdmission
      ? { ok: true as const, input: existingAdmission.input, inputSchema: spec.inputSchema }
      : inputAlreadyBound
      ? { ok: true as const, input, inputSchema: options?.admittedInputSchema }
      : await bindCallerInput(spec, input, ctx, hostInternal);
    if (!bound.ok) {
      return actionId === 'execution.run.start'
        ? classifyExecutionRunStartFailure(bound, 'noRunCreated')
        : actionId === 'tasks.internal.create' ? { ...bound, effectAttempted: false } : bound;
    }
    // Resolve declared operands before exact domain schemas parse them. The
    // snapshot is also the sole selection used by preparation and replay.
    let admittedInput: unknown = bound.input ?? {};
    if (actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 && sessionInputEnqueue in ctx
      && (ctx[sessionInputEnqueue] === true || ctx[sessionInputEnqueue] === 'handoff')) {
      // The ordinary caller has passed its own binding. Retain the host's queue
      // intent as canonical Send input so approval and dispatch see the same value.
      admittedInput = { ...readRecord(admittedInput), requestedAction: DEFAULT_PENDING_REQUESTED_ACTION_V1 };
      if (ctx[sessionInputEnqueue] === true) {
        const { [sessionInputEnqueue]: _enqueue, ...ordinaryContext } = ctx;
        ctx = ordinaryContext;
      }
    }
    if (actionId === PLUGIN_SESSION_HOOK_INSTALL_ACTION_ID_V1 && inputAlreadyBound && options?.approvalReplay) {
      // The signed approval carries the exact review. The effect consumes its reviewed preview ID.
      const prepared = parseRetainedApprovalActionInput(spec, admittedInput);
      if (prepared.success) admittedInput = prepared.data;
    }
    if (!existingAdmission && (isDeploymentActionIdV1(actionId) || isProjectFiniteActionIdV1(actionId))) {
      const home = admitDeploymentHomeInputV1(admittedInput, ctx, deps.resolveServerProfileScopeId,
        actionId === TEST_INBOX_CODE_READ_ACTION_ID_V1 ? 'projectService' : 'workspace');
      if ('errorCode' in home) return home;
      // Trusted Home normalization maps a local profile serverId to its portable
      // identity; retain an already-admitted reviewed child's private proof.
      if (isHostAdmittedReviewedChildPolicyV1(
        readHostReviewedChildOperationV1(ctx, actionId, admittedInput), actionId, admittedInput)) {
        ctx = retainHostReviewedChildAdmissionV1(ctx, actionId, admittedInput, home.input) ?? ctx;
      }
      admittedInput = home.input;
    }
    const sessionTarget = readActionSessionTargetDeclaration(actionId, admittedInput, ctx);
    const sessionReadSet = actionId === ACTION_INVOKE_ACTION_ID_V1 && sessionTarget && isActionSessionReadSetV1(sessionTarget);
    let sessionReadSetFailures = existingAdmission?.sessionReadSetFailures;
    if (ctx.expectedSessionAddress && !sessionTarget && !hostInternal && !options?.sessionTargetLeaf) {
      return { ok: false, errorCode: 'session_address_unsupported', error: 'session_address_unsupported' };
    }
    if (sessionReadSet && sessionTarget.scopeSideEffectClass !== 'read') {
      return { ok: false, errorCode: 'plugin_action_read_only_required', error: 'plugin_action_read_only_required' };
    }
    const admitsSessionReadSetHere = sessionTarget?.executionPlacement !== 'machine'
      && (sessionTarget?.executionPlacement !== 'account' || ctx.localAccountSessionReadSet === true);
    if (sessionReadSet && !admitsSessionReadSetHere && ctx.expectedSessionAddress && !ctx.sessionTargetsV1) {
      return { ok: false, errorCode: 'action_scope_restricted', error: 'action_scope_restricted' };
    }
    if (sessionReadSet && !existingAdmission && !ctx.sessionTargetsV1 && admitsSessionReadSetHere) {
      const readSet = await admitContributedSessionReadSet(sessionTarget, readRecord(admittedInput), ctx, hostInternal, workflowSessionScope);
      if ('ok' in readSet) return readSet;
      admittedInput = readSet.input;
      sessionReadSetFailures = readSet.failures;
      if (readSet.targets) ctx = { ...ctx, sessionTargetsV1: readSet.targets };
    } else if (sessionTarget && !options?.sessionTargetLeaf && (!sessionReadSet || ctx.sessionTargetsV1)) {
      if (ctx.sessionTargetsV1) {
        const snapshot = ActionResolvedSessionTargetsV1Schema.safeParse(ctx.sessionTargetsV1);
        if (!snapshot.success || snapshot.data.actionId !== actionId || snapshot.data.field !== sessionTarget.field) {
          return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
        }
        if (sessionReadSet && snapshot.data.contributedActionId !== sessionTarget.contributedActionId) {
          return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
        }
      } else {
        if (options?.approvalReplay && (sessionTarget.field.includes('*')
          ? readActionSessionTargetOperands(readRecord(admittedInput), sessionTarget.field).length > 0
          : readActionSessionTargetField(readRecord(admittedInput), sessionTarget.field) !== undefined)) {
          if (sessionTarget.field.includes('*')) return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
          try {
            if (typeof normalizeSessionTargetV1(readActionSessionTargetField(readRecord(admittedInput), sessionTarget.field)) !== 'string') {
              return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
            }
          } catch {
            return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          }
        }
        const targets = await resolveActionSessionTargets(deps, { actionId, declaration: sessionTarget,
          input: readRecord(admittedInput), context: ctx });
        if (targets && 'ok' in targets) return targets;
        const capacity = ctx.agentStartWorkCapacityV1;
        if (actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 && !options?.approvalReplay && targets && capacity?.restingHelpers) {
          const { serverId, sessionIds } = capacity.restingHelpers;
          const resting = new Set(sessionIds);
          const woken = targets.targets.filter(target => resting.has(target.sessionId) && isSameHome(target.serverId, serverId, ctx));
          if (woken.length > capacity.freePlaces) {
            return { ok: false, effectAttempted: false, errorCode: 'work_capacity_exhausted',
              error: readWorkflowOperationProblemCopyV1('work_capacity_exhausted').text };
          }
        }
        if (targets) ctx = { ...ctx, sessionTargetsV1: targets };
      }
      const snapshot = ctx.sessionTargetsV1;
      if (ctx.expectedSessionAddress && (!snapshot || snapshot.targets.length !== 1
        || snapshot.targets[0].sessionId !== ctx.expectedSessionAddress.sessionId
        || !isSameHome(snapshot.targets[0].serverId, ctx.expectedSessionAddress.serverId, ctx))) {
        return { ok: false, errorCode: 'session_address_mismatch', error: 'session_address_mismatch' };
      }
      if (snapshot) {
        const bound = bindActionSessionTargetOperands(readRecord(admittedInput), snapshot, sessionTarget, options?.approvalReplay === true);
        if (!bound) return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
        admittedInput = bound;
      }
    }
    // Only the Agent/MCP binding can propose an install before the Machine
    // supplies its reviewed ID. Direct callers and replay use the exact effect.
    const semanticInputSchema = resolveBoundActionInputSchema(spec, bound.inputSchema);
    const inputParse = existingAdmission || bound.inputSchema === semanticInputSchema && admittedInput === bound.input
      ? { success: true as const, data: admittedInput }
      : semanticInputSchema.safeParse(admittedInput);
    const { paths: secretInputPaths, missingPaths: missingSecretPaths } = readConfidentialActionInputAdmission(
      actionId, admittedInput, deps.listContributedActionDefinitions);
    let parsed = !inputParse.success && isMissingActionSecretInputError(inputParse.error, admittedInput, missingSecretPaths)
      ? { success: true as const, data: admittedInput } : inputParse;
    if (!parsed.success) {
      const invalid = actionInputValidationFailure(parsed.error);
      return actionId === 'execution.run.start'
        ? classifyExecutionRunStartFailure(invalid, 'noRunCreated')
        : actionId === 'tasks.internal.create' ? { ...invalid, effectAttempted: false } : invalid;
    }
    if (actionId === 'tasks.internal.create' && readRecord(parsed.data).claim !== undefined) {
      // Only Triage admits the exact outside source read before the Task owner looks up candidates.
      const caller = ctx.approvedActionReplay?.origin?.caller ?? ctx.actionCaller;
      if (caller?.kind !== 'plugin' || caller.pluginId !== INTERNAL_TASK_SOURCE_V1.pluginId || !caller.contributionLocalId) {
        return { ok: false, errorCode: 'plugin_action_caller_required', error: 'plugin_action_caller_required', effectAttempted: false };
      }
    }
    if (!existingAdmission) {
      const refusal = resolveVoiceConversationListSessionScopeFailure(actionId, parsed.data, ctx);
      if (refusal) return refusal;
    }
    const estimatingBoardDigest = actionId === REPORTS_BOARD_DIGEST_ACTION_ID_V1
      && readRecord(readRecord(parsed.data).pricing).kind === 'estimate';
    if (!existingAdmission) {
      const asked = actionId === 'approval.request.create' ? readRecord(parsed.data) : undefined;
      const askedId = asked ? ActionIdSchema.safeParse(asked.actionId).data : actionId;
      // An Ask with input its Action can't take is refused where Asks are filed.
      const effect = asked && askedId ? getActionSpec(askedId).inputSchema.safeParse(asked.actionArgs ?? {}) : parsed;
      const refusal = askedId && effect.success ? ownerAppRefusal(askedId, effect.data, ctx) : null;
      if (refusal) return refusal;
      // The settings owner says what an API token can't write before anyone is asked to approve it.
      if (ctx.externalActionCredential && askedId && effect.success && isSettingsDeclarationWriteActionIdV1(askedId)
        && resolveActionExecutionPlacementForInput(getActionSpec(askedId), effect.data, ctx.actionCaller, ctx.surface ?? 'ui') !== 'client') {
        const refused = await deps.settingsDeclarationWriteRefusal?.({ actionId: askedId, input: effect.data, context: ctx });
        if (refused) return refused;
      }
    }
    if (missingSecretPaths.length > 0) {
      if (ctx.bypassApprovals) return { ok: false, errorCode: 'confidential_choice_required', error: 'confidential_choice_required' };
      if (ctx.interactivePresentation === 'unavailable') {
        return { ok: false, errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required' };
      }
      const updatePending = deps.approvalsUpdate;
      let sessionSecretTarget: ReturnType<NonNullable<ActionExecutorDeps['resolveSessionSecretRequestTarget']>> = null;
      if (actionId === SECRET_REQUEST_ACTION_ID_V1) {
        const sessionId = ctx.actionCaller?.kind === 'session' ? ctx.actionCaller.sessionId
          : ctx.defaultSessionId ?? (ctx.externalActionTarget?.kind === 'session' ? ctx.externalActionTarget.sessionId : null);
        const accountId = ctx.runtimeAccountId;
        const target = sessionId && accountId ? deps.resolveSessionSecretRequestTarget?.({ sessionId, accountId }) : null;
        if (!target || (ctx.defaultSessionMachineId && ctx.defaultSessionMachineId !== target.machineId)) {
          return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
        }
        if (!updatePending) return createApprovalNotSupportedFailureV1(APPROVAL_NOT_SUPPORTED_REASONS_V1.continuationUnavailable);
        sessionSecretTarget = target;
        ctx = { ...ctx, defaultSessionId: sessionId, defaultSessionMachineId: target.machineId };
      }
      // A deferred request cannot keep any supplied sibling secret either. The
      // person chooses all confidential operands against this value-free input.
      const paths = secretInputPaths;
      let valueFreeInput = readRecord(admittedInput);
      for (const path of paths) {
        if (readInputPath(valueFreeInput, path) !== undefined) valueFreeInput = writeInputPath(valueFreeInput, path, undefined);
      }
      valueFreeInput = readRecord(projectNativeJsonValueForTransport(valueFreeInput));
      const promptContext = ctx.approvalOrigin && 'toolInput' in ctx.approvalOrigin
        ? { ...ctx, approvalOrigin: { ...ctx.approvalOrigin, toolInput: valueFreeInput } } : ctx;
      const created = await createActionApprovalRequest({ actionId, input: valueFreeInput, actionArgs: valueFreeInput,
        preview: { actionId, actionArgs: valueFreeInput, confidentialInputs: { kind: 'action_inputs', paths },
          ...(sessionSecretTarget ? { sessionSecretRequestInstance: sessionSecretTarget.instanceKey } : {}),
          ...(sessionSecretTarget?.sharedComputerUser ? { sharedComputerUser: true } : {}) },
        context: promptContext, approval: { flow: 'deferred', result: 'required' }, hostChild: hostInternal,
        deciderRequirement: readActionApprovalDeciderRequirement(spec, admittedInput, creatorDeciderRequirement),
        onEffectDispatch: options?.onEffectDispatch,
        sharedRequesterRequest: !delegatesApprovalClassificationToResolvedAction(actionId) && isSharedRequesterActionV1(ctx),
      });
      if (!created.ok) return created;
      const { request, artifactId } = created;
      if (sessionSecretTarget && updatePending && request.status === 'open') {
        if (readRecord(request.preview).sessionSecretRequestInstance !== sessionSecretTarget.instanceKey) {
          return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
        }
        const authorization = ctx.externalActionExecutionAuthorization;
        const watching = await sessionSecretTarget.onUnavailable({ artifactId, request }, async () => {
          try {
            const settled = projectSettledApprovalExecution({ request, actionId,
              exec: { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' },
              dispatchEffectAttempted: false, executedAtMs: Date.now() });
            const updated = await updatePending({ artifactId, request: settled.request, expectedStatus: 'open',
              serverId: request.executionOriginV1.serverId,
              ...(authorization ? { context: { externalActionExecutionAuthorization: authorization } } : {}),
            });
            if (!updated.ok && updated.errorCode !== 'invalid_transition') throw createActionExecuteFailureError(updated);
          } catch (error) {
            recordCaughtActionCause(error, 'approval.secret_target_exit');
          }
        });
        if (!watching) return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', effectAttempted: false };
      }
      return { ok: true, result: { kind: 'approval_request_created', artifactId, actionId } };
    }
    if (actionId === 'session.roles.apply_to_reports' && ctx.actionCaller?.kind === 'workflowRun') {
      return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
    }
    if (!existingAdmission && !options?.approvalReplay && isProviderActionIdV1(actionId) && deps.prepareProviderActionInput) {
      const request = { actionId, input: parsed.data } as ReturnType<typeof parseProviderActionRequestV1>;
      const prepared = await deps.prepareProviderActionInput(request, ctx);
      if (prepared && 'ok' in prepared) return prepared;
      if (prepared) parsed = { success: true as const, data: { ...request.input, savedSecretId: prepared.savedSecretRef } };
    }
    const requesterAppReview = !ctx.externalActionExecutionAuthorization
      && requiresRequesterAppReview(spec, parsed.data, ctx.actionCaller, ctx.surface);
    if (spec.clientActionDomainInputSchema && typeof readRecord(parsed.data).clientId === 'string'
      && resolveActionExecutionPlacementForInput(spec, parsed.data, ctx.actionCaller, ctx.surface ?? 'ui') !== 'client') {
      return { ok: false, errorCode: 'client_routing_not_applicable', error: 'This input selects an owner other than a UI client' };
    }
    if (ctx.interactivePresentation === 'unavailable'
        && (actionId === 'approval.request.create' || requesterAppReview
          || resolveActionExecutionPlacementForInput(spec, parsed.data, ctx.actionCaller, ctx.surface ?? 'ui') === 'client')) {
      return { ok: false, errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required' };
    }
    if (isScmActionId(actionId) && sessionTarget?.field === 'sessionId') {
      const explicitSessionId = readNonEmptyString(readRecord(parsed.data).sessionId);
      if (explicitSessionId) {
        const serverId = ctx.sessionTargetsV1?.targets[0]?.serverId ?? ctx.serverId;
        const sameSession = ctx.defaultSessionId === explicitSessionId && ctx.serverId === serverId;
        // The host can bind an opened Review's stored comparison to this exact SCM operand.
        // Otherwise the selected Session decides where its SCM runs.
        const replayComparisonTarget = hostInternal || actionId === 'scm.diffSummary.capture'
          ? readAcceptedReviewReplayScmTargetV1(ctx, explicitSessionId, readRecord(parsed.data).cwd) : undefined;
        ctx = { ...ctx, serverId, defaultSessionId: explicitSessionId,
          defaultSessionMachineId: sameSession ? ctx.defaultSessionMachineId : undefined,
          externalActionTarget: replayComparisonTarget, executionRunTargetMachineId: undefined,
          admittedProjectActionPlacement: undefined };
      }
    }
    const directSessionStart = actionId === SESSION_SPAWN_NEW_ACTION_ID_V1;
    let preparedSessionStart: ActionExecutorContext['agentStartContext'];
    let sessionStartCaller: Extract<ReturnType<typeof resolveAgentEffectivePermission>, { ok: true }> | undefined;
    let freshSessionSelection: Extract<Awaited<ReturnType<typeof prepareSessionStart>>, { ok: true }>['freshSessionSelection'];
    const homeSpawn = directSessionStart ? SessionSpawnNewHomeAuthoringInputV2Schema.safeParse(parsed.data) : undefined;
    const carriedParticipantLaunch = ctx.reservedDiscussionParticipantLaunch;
    const participantReservation = directSessionStart && (hostInternal
      || readHostAdmittedReviewedChildRoleV1(ctx, actionId, parsed.data) !== null
      || carriedParticipantLaunch && 'reserved' in carriedParticipantLaunch)
      ? carriedParticipantLaunch : undefined;
    if (!existingAdmission && participantReservation && 'reserved' in participantReservation) {
      const start = SessionSpawnNewMachineActionInputV2Schema.safeParse(parsed.data);
      if (!start.success || !start.data.discussionParticipant || homeSpawn?.success
        || start.data.spokenModelName !== undefined
        || (!isDiscussionCrewParticipantLaunch(participantReservation.launch) && start.data.modelSelectionInput !== undefined)) {
        return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
      }
      try {
        const crew = isDiscussionCrewParticipantLaunch(participantReservation.launch) ? participantReservation.launch : null;
        const actual = start.data.crewId || start.data.crewRowId
          ? start.data.crewId && start.data.crewRowId && crew && matchesReservedCrewChoices(start.data, crew.display)
            ? { ...crew, crewId: start.data.crewId, crewRowId: start.data.crewRowId }
            : null
          : start.data.executionTarget && start.data.agentTarget && start.data.directory
            ? projectDiscussionModelParticipantLaunchV1(admitSessionSpawnNewActionInputV2(start.data)) : null;
        // A sealed start names the accounts and secrets the person's device read for exactly this launch.
        const invited = ctx.externalActionExecutionAuthorization?.binding.restrictedSessionSpawnCodec !== undefined
          && actual && !isDiscussionCrewParticipantLaunch(actual) && !isDiscussionCrewParticipantLaunch(participantReservation.launch)
          ? withReservedStartChoices(actual, participantReservation.launch) : actual;
        if (!invited || !matchesDiscussionParticipantLaunchReservationV1(participantReservation, invited)) {
          return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
        }
      } catch {
        return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
      }
    }
    const startOperand = !existingAdmission && !homeSpawn?.success ? readSessionStartOperandV1(actionId, parsed.data) : undefined;
    if (startOperand) {
      const prepared = await prepareSessionStart(actionId, parsed.data, ctx, startOperand, executeHostChild,
        { hostInternal, approvalReplay: options?.approvalReplay === true,
          ...(options?.retainSessionBirth ? { retainSessionBirth: true } : {}) });
      if (!prepared.ok) return prepared;
      if (participantReservation && 'reserved' in participantReservation && isDiscussionCrewParticipantLaunch(participantReservation.launch)) {
        const effective = SessionSpawnNewMachineActionInputV2Schema.safeParse(prepared.input);
        if (!effective.success || !matchesReservedCrewChoices(effective.data, participantReservation.launch.display, true)) {
          return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
        }
      }
      // The start takes its Role and Preset choices here. A parent's consent moves to that exact input.
      const reviewedInput = readHostAdmittedReviewedChildRoleV1(prepared.context, actionId, parsed.data)
        ? projectNativeJsonValueForTransport(prepared.input) : undefined;
      ctx = (reviewedInput && retainHostReviewedChildAdmissionV1(prepared.context, actionId, parsed.data, reviewedInput)) || prepared.context;
      parsed = { success: true as const, data: reviewedInput ?? prepared.input };
      preparedSessionStart = prepared.agentStartContext;
      sessionStartCaller = prepared.callerPermission;
      freshSessionSelection = prepared.freshSessionSelection;
    }
    const admittedRunStart = options?.approvalReplay === true || Boolean(readAdmittedAgentStartV1(actionId, ctx, readRecord(parsed.data)));
    const carriesRunPreset = options?.approvalReplay === true || admittedRunStart && ctx.actionCaller?.kind !== 'workflowRun';
    // A Run revision belongs to an admitted start. Loose input schemas also accept older or unknown wire fields.
    if (isCrewRowRunActionV1(actionId) && !existingAdmission && !carriesRunPreset && !ctx.startedCrewRunRow
      && ctx.admittedWorkflowStepStart !== EXECUTION_RUN_START_ACTION_ID_V1) {
      const { launchProfileRevision: _authoredRevision, ...authored } = readRecord(parsed.data);
      if (_authoredRevision !== undefined) parsed = { success: true as const, data: authored };
    }
    // A Crew row's start already took its Preset's choices when the row was opened.
    if (!existingAdmission && !ctx.startedCrewRunRow && hasUnresolvedRunPresetV1(actionId, readRecord(parsed.data), carriesRunPreset)) {
      // A Workflow's start depth admits the Action's placement. First dispatch still opens its authored Preset.
      if (options?.approvalReplay || (admittedRunStart && actionId === EXECUTION_RUN_START_ACTION_ID_V1
        && ctx.actionCaller?.kind !== 'workflowRun')) {
        return classifyExecutionRunStartPreDispatchFailure(actionId, { ok: false, errorCode: 'approval_stale', error: 'approval_stale' });
      }
      const prepared = await prepareRunStartPresetV1(actionId, readRecord(parsed.data), ctx, deps,
        admittedRunStart ? ctx.workflowDefaultSessionPresetId : undefined);
      if (!prepared.ok) return classifyExecutionRunStartPreDispatchFailure(actionId, prepared);
      parsed = { success: true as const, data: prepared.input };
    }
    const discussionParticipantLaunch = existingAdmission?.discussionParticipantLaunch
      ?? (participantReservation && 'reserved' in participantReservation ? participantReservation.reserved : participantReservation)
      ?? (actionId === 'session.spawn_new' && readRecord(parsed.data).discussionParticipant !== undefined
        ? projectDiscussionModelParticipantLaunchV1(admitSessionSpawnNewActionInputV2(parsed.data as z.infer<typeof SessionSpawnNewMachineActionInputV2Schema>)) : undefined);
    admittedInput = redactMemoryActionInput(actionId, parsed.data);
    if (isActionFamilyId(actionId, WidgetInstanceActionIdV1Schema) && !isWidgetAreaLayoutActionIdV1(actionId)) {
      try {
        const named = nameWidgetActionViewsV1(admittedInput);
        if (named !== admittedInput) parsed = { success: true as const, data: admittedInput = named };
      } catch (error) {
        if (!(error instanceof WidgetAreaMutationErrorV1)) throw error;
        return { ok: false, errorCode: error.code,
          error: 'Name the view this page should show it on: set owner.layoutId. widgets.area.layout.list shows the saved views; a page nobody has changed yet has none.' };
      }
    }
    if (actionId === 'doc.edit.propose' && !existingAdmission) {
      const proposal = await prepareDocEditProposalInputV1(admittedInput, ctx, deps,
        options?.sameHome ?? ((left, right) => isSameHome(left, right, ctx)));
      if (!proposal.ok) return proposal;
      admittedInput = proposal.input;
    }
    if (isPublicProfilePreparationActionIdV1(actionId)) {
      if (ctx.publicProfilePreparedAction && ctx.publicProfilePreparedAction.actionId !== actionId) {
        return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
      }
      if (!ctx.publicProfilePreparedAction && !ctx.publicProfilePreviewResult) {
        if (options?.approvalReplay) return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
        let prepared: Awaited<ReturnType<typeof preparePublicProfileAction>>;
        try {
          prepared = await preparePublicProfileAction(actionId, admittedInput, deps.publicProfileActions, ctx, deps);
          if (prepared.kind === 'prepared' && ctx.reviewPublicProfilePreparedAction) {
            const reviewed = await ctx.reviewPublicProfilePreparedAction(prepared.effect);
            if (ctx.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
            if (!reviewed) return { ok: false, errorCode: 'approval_canceled', error: 'approval_canceled' };
            if (ctx.surface === 'ui' && ctx.actionCaller?.kind === 'host') {
              ctx = bindPresentUserActionConfirmationV1(actionId, admittedInput, ctx);
            }
          }
        }
        catch (error) {
          if (ctx.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
          return { ok: false, ...normalizeActionExecutorThrownError(error) };
        }
        if (prepared.kind === 'refresh_skipped') {
          const result = settleActionOutput(actionId, { ok: true, result: prepared },
            ctx.actionRequestId ?? undefined, PublicProfileRefreshSkippedSchema);
          return options?.prepareOnly ? { kind: 'settled', result } : result;
        }
        if (prepared.kind === 'settled') {
          if (!prepared.result.ok) return prepared.result;
          ctx = { ...ctx, publicProfilePreviewResult: prepared.result };
        } else ctx = { ...ctx, publicProfilePreparedAction: prepared.effect };
      }
    }
    const invitationFailure = existingAdmission ? null
      : await admitDiscussionInvitationTargets(actionId, admittedInput, ctx, ctx.sessionTargetsV1);
    if (invitationFailure) return invitationFailure;
    if (!existingAdmission && ctx.sessionTargetsV1 && !options?.sessionTargetLeaf) {
      ctx.onSessionTargetsResolved?.({ actionId, input: admittedInput, targets: ctx.sessionTargetsV1 });
    }
    if (actionId === 'session.exchange.control') {
      const exchangeInput = readRecord(admittedInput);
      if (exchangeInput.observedRevision === undefined) {
        if (existingAdmission || options?.approvalReplay || !deps.sessionExchangePrepare) {
          return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
        }
        const sessionId = resolveSessionIdFromInput(admittedInput, ctx);
        if (!sessionId) return { ok: false, errorCode: 'session_not_selected', error: 'session_not_selected' };
        const serverId = resolveServerIdForSession(deps, ctx, sessionId);
        const observedRevision = await deps.sessionExchangePrepare({ context: ctx, sessionId,
          originInputLocalId: String(exchangeInput.originInputLocalId),
          ...(serverId ? { serverId } : {}), ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        if (!AutonomousExchangeObservedRevisionV1Schema.safeParse(observedRevision).success) {
          return { ok: false, errorCode: 'exchange_unavailable', error: 'exchange_unavailable' };
        }
        admittedInput = spec.inputSchema.parse({ ...exchangeInput, observedRevision });
      }
    }
    if (actionId === 'account.apiTokens.create' && readRecord(admittedInput).encryption !== undefined
      && resolveHostStampedAuthority(ctx) !== 'present_user') {
      // Wrapping material belongs to the trusted device that will disclose the
      // compound credential. An automated request cannot prepare that custody.
      return { ok: false, errorCode: 'api_token_encryption_not_ready', error: 'api_token_encryption_not_ready' };
    }
    if (!existingAdmission && actionId === 'plugins.settings.set') {
      const admitInput = deps.pluginSettingsAdministrationAction?.admitInput;
      if (!admitInput) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
      const admissionFailure = await admitInput({ actionId, input: admittedInput, context: ctx });
      if (admissionFailure) return admissionFailure;
      if (ctx.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
    }
    if (actionId === CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1 && !existingAdmission && !options?.approvalReplay
      && !ctx.bypassApprovals && !ctx.presentUserApproval && deps.connectedServiceAction?.readUnavailableQuotaResetObservation) {
      const reset = CONNECTED_SERVICE_CONFIGURATION_ACTION_INPUT_SCHEMAS_V1[actionId].safeParse(admittedInput);
      if (reset.success) {
        const observedAtMs = await deps.connectedServiceAction.readUnavailableQuotaResetObservation(reset.data);
        if (ctx.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
        if (observedAtMs !== null) {
          const errorCode = 'connected_service_quota_recovery_credit_not_available';
          return { ok: false, errorCode, error: errorCode, effectAttempted: false,
            details: { observedAtMs, recoveryActionId: 'connectedServices.quota.refresh' } };
        }
      }
    }
    if (actionId === 'connectedServices.accounts.revoke'
      && readRecord(admittedInput).emergencyRevoke !== true
      && readRecord(admittedInput).expectedCredentialRevision === undefined) {
      if (existingAdmission || ctx.bypassApprovals === true) return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
      const prepareInput = deps.connectedServiceAction?.prepareInput;
      if (!prepareInput) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
      const prepared = await prepareInput({ actionId, input: admittedInput, context: ctx, ...(ctx.signal ? { signal: ctx.signal } : {}) });
      const preparationFailure = readActionFailureEnvelope(prepared);
      if (preparationFailure) return preparationFailure;
      const preparedInput = spec.inputSchema.safeParse(prepared);
      if (!preparedInput.success || typeof readRecord(preparedInput.data).expectedCredentialRevision !== 'string') {
        return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
      }
      if (ctx.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
      admittedInput = preparedInput.data;
    }
    let memoryAdmission = existingAdmission?.memoryAdmission;
    let memoryDuplicateReview: MemoryWriteAdmissionV1['duplicateReview'];
    if (isMemoryWriteActionV1(actionId)) {
      if (ctx.approvalOrigin?.kind === 'transcript_tool_call') ctx = { ...ctx, approvalOrigin: { ...ctx.approvalOrigin, toolInput: admittedInput } };
      if (!deps.memoryLibrary) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
      try {
        const current = memoryAdmission && existingAdmission?.memoryAdmissionAtExecution
          ? memoryAdmission : await readMemoryWriteAdmissionV1(deps.memoryLibrary, actionId, admittedInput, ctx, options?.approvalReplay,
            existingAdmission !== undefined);
        if (memoryAdmission && memoryAdmission.audienceDigest !== current.audienceDigest) {
          return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
        }
        memoryAdmission = current;
        memoryDuplicateReview = current.duplicateReview;
        admittedInput = bindMemoryWriteApprovalInputV1(actionId, admittedInput, memoryAdmission);
      } catch (error) {
        if (ctx.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
        return { ok: false, ...normalizeActionExecutorThrownError(error) };
      }
    }
    if (isActionFamilyId(actionId, ActionOperationActionIdV1Schema) && ctx.serverId
      && !isSameHome(readRecord(admittedInput).serverId, ctx.serverId, ctx)) {
      return { ok: false, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch' };
    }
    const workspaceAdmission = readWorkspaceWriteAdmission(spec, admittedInput, ctx);
    if (!workspaceAdmission.ok) return workspaceAdmission;
    if (actionId === SCM_CHANGE_DISCARD_ACTION_ID_V1) {
      const listed = await listPendingScmDiscard({ deps, input: admittedInput, context: ctx });
      if (!listed.ok) return listed;
      if (listed.input !== admittedInput) parsed = { success: true as const, data: admittedInput = listed.input };
    }
    if (!existingAdmission && !options?.approvalReplay
      && (actionId === LOCAL_HISTORY_ACTION.setCleanup || actionId === LOCAL_HISTORY_ACTION.setRetention)) {
      const serverId = readRecord(admittedInput).serverId;
      if (ctx.serverId && typeof serverId === 'string' && !isSameHome(serverId, ctx.serverId, ctx)) {
        return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
      }
      const change = await prepareLocalHistoryChangeInput(actionId, admittedInput, ctx, deps.machineStorageAction);
      if (change && !change.ok) return change;
      if (change) admittedInput = change.input;
    }
    // A child retains the parent's carrier, not ownership of its review.
    // Template/source facts keep their incumbent domain matcher; demanded roles
    // join the common reviewed-children plan below.
    const rolloutIdentity = ctx.approvedActionReplay?.deploymentRolloutIdentity;
    const semanticInput = existingAdmission?.semanticInput
      ?? (options?.approvalReplay === true && rolloutIdentity?.actionId === actionId ? rolloutIdentity.input : undefined)
      ?? admittedInput;
    const retainedDeploymentReview = existingAdmission?.deploymentReview
      ?? (actionId === 'deployments.templates.instantiate' || actionId === 'deployments.environments.create' || ctx.presentUserApproval?.actionId === actionId
        ? ctx.approvedActionReplay?.deploymentReview : undefined);
    let deploymentReview: JsonValue | undefined = retainedDeploymentReview;
    let preparedDeployConfirmation = existingAdmission?.defaultDeployUiConfirmation;
    let preparedHostReviewedChildren: HostReviewedChildrenPreparationV1 | undefined;
    let observePendingOperation = existingAdmission?.observePendingOperation;
    let machineSetupPlacement = existingAdmission?.machineSetupPlacement;
    const deploymentAuthorization = ctx.externalActionExecutionAuthorization;
    // Reviewed provider children inherit the signed root. The candidate belongs to that root's admission.
    const authorizedCandidate = deploymentAuthorization?.binding.actionId === actionId
      ? deploymentAuthorization.binding.deploymentCandidatePublication?.reviewed : undefined;
    const confirmation = ctx.presentUserConfirmation?.actionId === actionId ? ctx.presentUserConfirmation : undefined;
    const compactRollout = confirmation?.reviewDigest !== undefined && readDeploymentRolloutSemanticInput(actionId, semanticInput);
    const compactTeardown = confirmation?.reviewDigest !== undefined && actionId === DEPLOYMENT_TEARDOWN_ACTION_ID_V1
      && !('contentArtifactId' in readRecord(semanticInput));
    let deploymentConfirmation: ReturnType<typeof admitPresentUserConfirmationV1> = null;
    const workflowReviewedDeployCandidate = actionId === DEPLOYMENT_DEPLOY_ACTION_ID_V1
      && authorizedCandidate !== undefined
      && confirmation === undefined
      && deploymentAuthorization?.binding.workflowActionOrigin !== undefined;
    if (!existingAdmission && (options?.approvalReplay === true || workflowReviewedDeployCandidate)) {
      // Initial UI confirmation or combined Workflow parent already verified the reviewed candidate;
      // replay/child execution still enforces that operands keep the signed root's pinned candidate.
      if (authorizedCandidate !== undefined && (isSharedRequesterActionV1(ctx)
        || !sameStrictJsonValue(projectDeploymentReviewedCandidateV1(admittedInput) ?? null, authorizedCandidate))) {
        return { ok: false, errorCode: 'approval_stale', error: 'approval_stale', effectAttempted: false };
      }
    } else if (!existingAdmission && (authorizedCandidate !== undefined || confirmation?.reviewedDeploymentInput !== undefined || compactRollout)) {
      const reviewed = spec.inputSchema.safeParse(confirmation?.reviewedDeploymentInput);
      const candidate = reviewed.success ? projectDeploymentReviewedCandidateV1(reviewed.data) : undefined;
      if ((!compactRollout && !compactTeardown) || isSharedRequesterActionV1(ctx)
        || !reviewed.success || (compactRollout && !candidate)
        || (deploymentAuthorization && !sameStrictJsonValue(candidate ?? null, authorizedCandidate ?? null)))
        return { ok: false, errorCode: 'approval_stale', error: 'approval_stale', effectAttempted: false };
      if (readRecord(reviewed.data).environmentId !== readRecord(semanticInput).environmentId
        || readRecord(reviewed.data).serverId !== readRecord(semanticInput).serverId)
        return { ok: false, errorCode: 'approval_stale', error: 'approval_stale', effectAttempted: false };
      deploymentConfirmation = admitPresentUserConfirmationV1(actionId, semanticInput, ctx);
      if (!deploymentConfirmation)
        return { ok: false, errorCode: 'approval_stale', error: 'approval_stale', effectAttempted: false };
      if (compactTeardown) {
        const requestKey = readRecord(reviewed.data).requestKey;
        const originalKey = readRecord(semanticInput).requestKey;
        if (typeof requestKey !== 'string' || (originalKey !== undefined && originalKey !== requestKey))
          return { ok: false, errorCode: 'approval_stale', error: 'approval_stale', effectAttempted: false };
        // Teardown rebuilds its inventory from the original choice. The reviewed
        // request key carries the identity allocated during the first preparation.
        admittedInput = { ...readRecord(semanticInput), requestKey };
      } else admittedInput = reviewed.data;
    }
    if ((!existingAdmission || actionId === 'deployments.templates.instantiate' && !existingAdmission.executeAdmittedAction) && (actionId === 'machines.setup.apply' && deps.prepareMachineSetupApply
      || actionId === 'deployments.templates.instantiate' && deps.prepareDeploymentTemplateInstantiation && readRecord(admittedInput).mode === 'apply'
      || actionId === 'deployments.environments.create' && deps.prepareDeploymentEnvironmentCreate
      || actionId === 'deployments.backups.restore' && deps.prepareDeploymentRestore
      || actionId === 'deployments.teardown' && deps.prepareDeploymentTeardown
      || isDeploymentRolloutActionIdV1(actionId) && deps.prepareDeploymentAction)) {
      const admittedChildBeforePreparation = isHostAdmittedReviewedChildPolicyV1(
        readHostReviewedChildOperationV1(ctx, actionId, admittedInput), actionId, admittedInput);
      const prepared = await readDeploymentPreparation(deps, actionId, admittedInput, ctx, retainedDeploymentReview,
        (id, input, childContext) => childContext ? executeHostChild(id, input, childContext) : executeInvocation(id, input, ctx));
      if (prepared) {
        if ('errorCode' in prepared) return prepared;
        if ('observePendingOperation' in prepared) observePendingOperation = prepared.observePendingOperation;
        else {
        const catalogCreate = actionId === 'deployments.environments.create'
          && readRecord(readRecord(admittedInput).definition).from === 'catalogApp';
        if ((actionId === 'deployments.templates.instantiate' || catalogCreate) && (retainedDeploymentReview === undefined
          ? options?.approvalReplay === true
          : !areDeploymentTemplateReviewFactsEqualV1(catalogCreate ? readRecord(retainedDeploymentReview).template : retainedDeploymentReview,
            catalogCreate ? readRecord(prepared.preview).template : prepared.preview)))
          return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
        // Trusted preparation resolves this already reviewed intent. Retain its
        // private admission before policy routing sees the prepared operand.
        if (admittedChildBeforePreparation)
          ctx = retainHostReviewedChildAdmissionV1(ctx, actionId, admittedInput, prepared.input) ?? ctx;
        admittedInput = prepared.input;
        deploymentReview = prepared.preview;
        if ('defaultUiConfirmation' in prepared) preparedDeployConfirmation = prepared.defaultUiConfirmation;
        machineSetupPlacement = prepared.placement;
        if ('hostReviewedChildren' in prepared) preparedHostReviewedChildren = prepared.hostReviewedChildren;
        }
      }
    }
    if (memoryDuplicateReview) return { ok: true, result: memoryDuplicateReview };
    if (isActionFamilyId(actionId, WidgetDefinitionActionIdV1Schema) || isActionFamilyId(actionId, WidgetLayoutFragmentActionIdV1Schema)) {
      const account = readWidgetDefinitionActionAccountV1(admittedInput) ?? readWidgetLayoutFragmentActionAccountV1(admittedInput);
      if (!account) return { ok: false, errorCode: 'widget_scope_unavailable', error: 'widget_scope_unavailable' };
      const accountFailure = await admitWidgetActionSurfaceV1(deps, { ...account, owner: { kind: 'home' } }, ctx);
      if (accountFailure) return accountFailure;
      const sourceSession = readWidgetDefinitionActionSessionV1(admittedInput);
      if (sourceSession) {
        const sourceHomeFailure = await admitWidgetActionSurfaceV1(deps,
          { serverId: sourceSession.serverId, accountId: account.accountId, owner: { kind: 'home' } }, ctx);
        if (sourceHomeFailure) return sourceHomeFailure;
        const sourceScopeFailure = await resolveActionCurrentSessionScopeFailure(actionId,
          { sessionId: sourceSession.sessionId }, ctx, { sessionId: 'current_session' }, deps);
        if (sourceScopeFailure) return sourceScopeFailure;
      }
    }
    const nativeBoardIntent = actionId === 'boards.apply' ? (admittedInput as z.infer<(typeof WorkBoardActionInputSchemasV1)['boards.apply']>).intent : null;
    const storedNativeBoardWidgetTarget = nativeBoardIntent?.kind.startsWith('widget_') && 'ref' in nativeBoardIntent
      && 'surface' in nativeBoardIntent.ref ? nativeBoardIntent.ref.surface : null;
    // Native edits address stored Board keys; admission still belongs to the caller's captured Home.
    // New adds and generic widget Actions must provide their current routing target themselves.
    const nativeBoardWidgetTarget = storedNativeBoardWidgetTarget && nativeBoardIntent?.kind !== 'widget_add'
      ? { ...storedNativeBoardWidgetTarget, serverId: ctx.serverIdentityId ?? ctx.serverId ?? storedNativeBoardWidgetTarget.serverId }
      : storedNativeBoardWidgetTarget;
    const widgetTarget = (actionId === 'widgets.snapshot.post' || isActionFamilyId(actionId, WidgetInstanceActionIdV1Schema))
      ? readWidgetActionSurfaceV1(admittedInput) : nativeBoardWidgetTarget;
    if (!existingAdmission && actionId === 'widgets.snapshot.post' && widgetTarget) {
      const snapshotScopeFailure = await admitWidgetActionSurfaceV1(deps, widgetTarget, ctx);
      if (snapshotScopeFailure) return snapshotScopeFailure;
    }
    const widgetDestination = actionId === 'widgets.item.move' ? readWidgetActionDestinationV1(admittedInput) : null;
    if (widgetTarget && widgetDestination && widgetTarget.serverId !== widgetDestination.serverId) {
      const sourceScope = readWidgetActionAccountScopeAdmissionV1(deps, widgetTarget, ctx);
      if (!sourceScope.ok) return sourceScope;
      const destinationScope = readWidgetActionAccountScopeAdmissionV1(deps, widgetDestination, ctx);
      if (!destinationScope.ok) return destinationScope;
    }
    if (widgetTarget && widgetDestination && widgetTarget.accountId !== widgetDestination.accountId) return { ok: false, errorCode: 'account_target_mismatch', error: 'account_target_mismatch' };
    if (!existingAdmission && (widgetTarget?.owner.kind === 'sessionBoard' || widgetTarget?.owner.kind === 'companion')) {
      const widgetScopeFailure = await resolveActionCurrentSessionScopeFailure(actionId,
        { sessionId: widgetTarget.owner.sessionId }, ctx, { sessionId: 'current_session' }, deps);
      if (widgetScopeFailure) return widgetScopeFailure;
    }
    if (!existingAdmission && (widgetDestination?.owner.kind === 'sessionBoard' || widgetDestination?.owner.kind === 'companion')) {
      const destinationScopeFailure = await resolveActionCurrentSessionScopeFailure(actionId,
        { sessionId: widgetDestination.owner.sessionId }, ctx, { sessionId: 'current_session' }, deps);
      if (destinationScopeFailure) return destinationScopeFailure;
    }
    if (actionId === 'widgets.item.add' || actionId === 'widgets.group.add') {
      const publication = await (actionId === 'widgets.item.add' ? prepareWidgetDefinitionPublicationV1
        : prepareWidgetGroupPublicationV1)(deps, admittedInput, ctx);
      if (!publication.ok) return publication;
      admittedInput = publication.input;
    }
    // Home and Board layout edits can carry the same placement or network change as a widget Action.
    const homeWidgetScope = actionId === 'home.hub.layout.update' ? deps.widgetAccountScope?.() : null;
    const layoutPageSurface = !widgetPageChangeNeedsReviewV1(actionId, admittedInput) ? null
      : actionId === 'boards.apply' ? nativeBoardWidgetTarget
      : homeWidgetScope ? { serverId: homeWidgetScope.serverId, accountId: homeWidgetScope.accountId, owner: { kind: 'home' as const } } : null;
    if (layoutPageSurface) {
      const publication = await prepareWidgetLayoutPublicationV1(deps,
        admittedInput as z.infer<typeof HomeHubLayoutUpdateInputSchema> | z.infer<(typeof WorkBoardActionInputSchemasV1)['boards.apply']>, layoutPageSurface, ctx);
      if (!publication.ok) return publication;
      admittedInput = publication.input;
    }
    const boundWidgetSession = actionId === 'widgets.catalog.list' ? readWidgetCatalogBoundSessionV1(admittedInput) : null;
    if (!existingAdmission && boundWidgetSession) {
      const boundScopeFailure = await resolveActionCurrentSessionScopeFailure(actionId,
        { sessionId: boundWidgetSession.sessionId }, ctx, { sessionId: 'current_session' }, deps);
      if (boundScopeFailure) return boundScopeFailure;
    }
    // Selector scope is checked on each concrete leaf, before that leaf's
    // approval/effect admission. The intent itself is not a Session identity.
    // A selector Goal mutation uses session_target admission below at both
    // preparation and effect. Exact writes retain the contextual scope guard.
    const selectorGoalMutation = (ctx.sessionTargetsV1 !== undefined || options?.sessionTargetLeaf === true)
      && (actionId === 'session.goal.set' || actionId === 'session.goal.clear');
    if (ctx.actionCaller?.kind === 'workflowRun' && workflowSessionScope === undefined
      && isWorkflowReviewSessionScopeAction(actionId)) {
      try {
        workflowSessionScope = await resolveActionWorkflowSessionScopeV1(actionId, ctx, deps);
      } catch (error) {
        if (ctx.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
        return { ok: false, ...normalizeActionExecutorThrownError(error) };
      }
    }
    // Preparation admitted these exact Session operands; later stamping never
    // moves a sessionId, so its dispatch spends that one decision.
    if (!existingAdmission && !sessionReadSet && !(ctx.sessionTargetsV1 && !ctx.sessionTargetsV1.operands && !options?.sessionTargetLeaf)
      && !selectorGoalMutation && !hasSessionQuestionAnswerOrigin(actionId, ctx)) {
      // A declared operand has the same Session scope regardless of its path
      // within a native input or a dispatch wrapper's input. Selection never
      // upgrades the wrapper's effect authority.
      const delegatedTarget = delegatesApprovalClassificationToResolvedAction(actionId) || actionId === WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1
        ? sessionTarget : undefined;
      const scopeInputs = delegatedTarget
        ? readActionSessionTargetOperands(readRecord(admittedInput), delegatedTarget.field).map(operand => ({ sessionId: operand.value }))
        : [admittedInput];
      for (const scopeInput of scopeInputs) {
        const otherSessionFailure = delegatedTarget ? await resolveOtherPersonSessionScopeFailure(actionId, scopeInput, ctx, deps) : null;
        if (otherSessionFailure) return otherSessionFailure;
        const currentSessionScopeFailure = await resolveActionCurrentSessionScopeFailure(actionId, scopeInput, ctx,
          delegatedTarget ? { sessionId: 'current_session' } : spec.contextualDefaults, deps,
          resolved => { ctx = { ...ctx, agentStartContext: resolved }; }, delegatedTarget?.scopeSideEffectClass, workflowSessionScope);
        if (currentSessionScopeFailure) return classifyExecutionRunStartPreDispatchFailure(actionId, currentSessionScopeFailure);
      }
    }
    if ((actionId === SUBAGENTS_DELEGATE_START_ACTION_ID_V1 || actionId === SUBAGENTS_PLAN_START_ACTION_ID_V1)
      && (readRecord(admittedInput).connectedServices !== undefined || readRecord(admittedInput).connectedServicesByBackendTargetKey !== undefined)) {
      const resolved = await resolveSubagentConnectedServicesInput(readRecord(admittedInput), ctx, deps);
      if (!resolved.ok) return classifyExecutionRunStartPreDispatchFailure(actionId, resolved);
      admittedInput = resolved.input;
    }
    if (!existingAdmission && !options?.approvalReplay && actionId === EXECUTION_RUN_START_ACTION_ID_V1 && deps.refuseAttachedAgentRunModel) {
      const authored = readRecord(input);
      const start = readRecord(admittedInput);
      const modelId = start.intent === 'agent'
        ? readNonEmptyString(readRecord(authored.modelSelection).modelId) ?? readNonEmptyString(authored.modelId) : undefined;
      const sessionId = modelId && resolveExecutionRunScope(start, ctx);
      if (sessionId && modelId) {
        const refusal = await deps.refuseAttachedAgentRunModel(sessionId, modelId, ctx);
        if (refusal) return classifyExecutionRunStartPreDispatchFailure(actionId, refusal);
      }
    }
    // Materialized Workflow writes need the same authenticated facts before
    // approval custody as native starts. Replay resolves current baseline and
    // policy while retaining the original host-admitted caller depth.
    if (isAgentCaller(ctx) && requiresActionAgentStartDepthV1(actionId) && !isAgentStartActionV1(actionId)) {
      const permission = resolveAgentEffectivePermission(ctx);
      if (!permission.ok) return permission.error;
      const ceiling = typeof permission.effectiveCallerMode === 'string'
        ? parseAgentPermissionIntentV1Alias(permission.effectiveCallerMode) : null;
      // Materialization consumes the permission owner's effective fact. Keep
      // the original context intact for its signed origination/approval proof.
      const triggerWrite = isWorkflowTriggerMutationActionId(actionId);
      const resolved = ceiling ? await resolveActionAgentStartContextV1(deps,
        { ...ctx, callerPermissionMode: permission.effectiveCallerMode }, undefined,
        // The person's App picks the Agents of a start it makes itself.
        triggerWrite || ctx.requesterReviewRequired || requesterPolicyRoot?.actionId === REVIEW_START_ACTION_ID_V1
          ? { purpose: 'workflow_scope' } : undefined) : null;
      if (resolved && 'ok' in resolved) return resolved;
      if (!resolved || !ceiling) {
        return actionId.startsWith('workflow.definition.')
          ? { ok: false, errorCode: 'definition_exceeds_authority', error: 'definition_exceeds_authority',
              details: { code: 'definition_exceeds_authority', cause: { code: 'target_unavailable',
                reason: !ceiling ? 'caller_permission_unavailable' : 'agent_start_context_unavailable' } } }
          : actionStartTargetUnavailableV1(ctx, 'agent_start_context', !ceiling
            ? 'caller_permission_unavailable' : 'agent_start_context_unavailable');
      }
      const startContext = { ...resolved, callerPermissionCeiling: ceiling };
      ctx = triggerWrite && !ctx.agentStartContext ? { ...ctx, workflowAgentStartScope: startContext }
        : { ...ctx, agentStartContext: startContext };
    }
    const composedReview = actionId === 'review.start' && requiresReviewWorkflowCompositionV1(admittedInput as ReviewStartInput);
    const agentStartAction = !composedReview && isAgentStartActionInvocationV1(actionId, readRecord(admittedInput));
    const managedAgentStart = actionId === 'machines.managed.acquire' && isAgentStartActionInvocationV1(actionId, readRecord(admittedInput));
    const nestedStartField = actionId === BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 ? 'creation'
      : actionId === EXECUTION_RUN_ENSURE_OR_START_ACTION_ID_V1 ? 'start' : managedAgentStart ? 'agentStart' : undefined;
    const authoredStart = nestedStartField ? readRecord(readRecord(admittedInput)[nestedStartField]) : readRecord(admittedInput);
    const roleTargetAction = isRoleActionIdV1(actionId) && actionId.startsWith('session.');
    const roleSelected = typeof authoredStart.roleId === 'string'
      || actionId === 'review.start' && (admittedInput as ReviewStartInput).reviewers.some(reviewer =>
        reviewer.kind === 'engine' && reviewer.roleId !== undefined || reviewer.kind === 'model' && reviewer.launch.roleId !== undefined);
    const crewRunAction = isCrewRowRunActionV1(actionId);
    const explicitCrewRun = readCrewRunRowSelectorV1(actionId, authoredStart);
    const personCrewRun = crewRunAction && explicitCrewRun && ctx.authority === 'present_user'
      && (!ctx.actionCaller || ctx.actionCaller.kind === 'host');
    const userRoleStart = ctx.authority === 'present_user' && agentStartAction && !personCrewRun
      && (roleSelected && Boolean(ctx.agentStartContext));
    // Account automation resolves the same selected Role, while retaining its
    // authenticated ceiling and ordinary policy/depth admission. It is never
    // promoted to the present-user exemption.
    const automationRoleStart = ctx.authority === 'account_automation' && !isAgentCaller(ctx)
      && (!ctx.actionCaller || ctx.actionCaller.kind === 'host' || ctx.actionCaller.kind === 'plugin') && agentStartAction
      && (roleSelected || explicitCrewRun)
      && Boolean(ctx.agentStartContext);
    // One Agent-start decision per request: an upstream admission (Workflow
    // materialization or the source Session host before Home signed its origin)
    // is consumed here, never re-decided with this host's credentials.
    const admittedStart = readAdmittedAgentStartV1(actionId, ctx, readRecord(admittedInput));
    if (admittedStart) ctx = { ...ctx, agentStartWorkDepth: admittedStart.workDepth,
      agentStartWorkspaceWrites: resolveWorkspaceWritesV1(ctx.agentStartWorkspaceWrites, admittedStart.workspaceWrites),
      ...(actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && admittedStart.sessionStartRunNamespace ? { sessionStartRunNamespace: admittedStart.sessionStartRunNamespace } : {}),
    };
    // An approval records the Start's depth, not its context. Read that back from the accepted Run, whole.
    if (admittedStart && ctx.actionCaller?.kind === 'workflowRun' && ctx.approvedActionReplay && !ctx.agentStartContext
      && ctx.workflowSessionStartDirectory === undefined) {
      const accepted = await resolveActionAgentStartContextV1(deps, ctx);
      if (accepted && 'ok' in accepted) return classifyExecutionRunStartPreDispatchFailure(actionId, accepted);
      if (accepted) {
        const { acceptedStep, ...agentStartContext } = accepted;
        ctx = { ...ctx, ...acceptedStep, agentStartContext };
      }
    }
    if (ctx.workflowTriggerAsk) {
      ctx = { ...ctx, agentStartWorkspaceWrites: resolveWorkspaceWritesV1(ctx.agentStartWorkspaceWrites, 'ask') };
    }
    // A Workflow step's start was admitted with its Run; the limits that Run was started under still hold.
    const stepLimits = admittedStart && ctx.actionCaller?.kind === 'workflowRun'
      ? ctx.workflowSessionStartDirectory === undefined ? ctx.agentStartContext?.callerLimits
        : ctx.actionCaller.authorization.callerLimits
      : undefined;
    if (stepLimits) {
      if (stepLimits.workspaceWrites) ctx = { ...ctx, agentStartWorkspaceWrites: resolveWorkspaceWritesV1(ctx.agentStartWorkspaceWrites, stepLimits.workspaceWrites) };
      if (actionId === 'session.spawn_new') admittedInput = limitAgentStartToCallerV1(readRecord(admittedInput), 'spawn_new', { callerLimits: stepLimits });
    }
    const admittedWorkflowLeafDepth = admittedStart?.workDepth;
    const admittedWorkflowLeafStart = admittedWorkflowLeafDepth !== undefined;
    // Selector groups spend reach at each exact leaf; the declaration owns
    // whether this invocation drives Machine work and how its target resolves.
    // Only an Agent's reach is limited, and only at admission; other callers skip the lookup, which reads the input again.
    const decidesReach = !existingAdmission && isAgentCaller(ctx);
    const machineDrive = decidesReach ? readAgentMachineDriveActionV1(actionId, admittedInput, ctx) : null;
    const sessionTargetGroup = ctx.sessionTargetsV1 && !ctx.sessionTargetsV1.operands && !options?.sessionTargetLeaf;
    // A root forwarded from its source Machine carries that source's single decision.
    if (machineDrive && !sessionTargetGroup && !agentStartAction
      && !isSourceAdmittedForwardedRootV1(actionId, ctx)) {
      const target = machineDrive.target;
      if (target.kind === 'session' || target.kind === 'machine') {
        const reach = await admitActionAgentMachineReachV1(deps, ctx, target.kind === 'session'
          ? { sessionId: target.sessionId } : { machineId: target.machineId });
        if (!reach.ok) return reach;
        if (target.kind === 'session' && reach.machineId) ctx = { ...ctx, expectedSessionMachineId: reach.machineId };
      }
    }
    // The owner's Agents may name other computers in an input as far as its Action allows; another person's turn may not.
    // The computer that signed a start read them already. A Run's admission reads only where its steps' Agents start.
    // What an admitted Action reads or records itself was decided with that Action.
    const decidesNamed = startsOrDrivesMachineV1(actionId) ? decidesReach : !existingAdmission && !options?.hostInternal;
    if (decidesNamed && !sessionTargetGroup && (!admittedStart || ctx.actionCaller?.kind === 'workflowRun') && isUnapprovedWorkForAnotherPersonV1(ctx)
      && !isSourceAdmittedForwardedRootV1(actionId, ctx)) {
      // An Ask for such an Action could only be decided by the person it was made for, and their yes doesn't reach there.
      const asked = actionId === 'approval.request.create' ? readRecord(admittedInput) : undefined;
      for (const named of readActionNamedMachinesV1(readNonEmptyString(asked?.actionId) ?? actionId, asked ? asked.actionArgs : admittedInput, ctx)) {
        const reach = await admitActionAgentMachineReachV1(deps, ctx, named);
        if (!reach.ok) return reach;
      }
    }
    if (actionId === EXECUTION_RUN_START_ACTION_ID_V1 && !existingAdmission
      && ctx.surface === 'cli' && ctx.executionRunTargetMachineId) {
      const sessionId = resolveExecutionRunScope(admittedInput, ctx);
      if (sessionId) {
        const target = await resolveSessionControlTarget(deps, ctx, sessionId);
        if (!target.ok) {
          if (readRecord(target.details).reason !== SHARED_SESSION_TARGET_REASON_V1) {
            return classifyExecutionRunStartPreDispatchFailure(actionId, target);
          }
          // Shared Session access can allow a Run without revealing the computer.
          ctx = { ...ctx, executionRunTargetMachineId: undefined };
        } else {
          if (target.machineId !== ctx.executionRunTargetMachineId) {
            return classifyExecutionRunStartPreDispatchFailure(actionId, {
              ok: false, errorCode: 'target_not_local', error: 'target_not_local', details: { phase: 'target_session_locality' },
            });
          }
          ctx = { ...ctx, expectedSessionMachineId: target.machineId };
        }
      }
    }
    if (personCrewRun && !ctx.startedCrewRunRow) {
      const crew = await prepareCrewRunStartV1(actionId, authoredStart, deps, ctx, null);
      if (crew && !crew.ok) return classifyExecutionRunStartPreDispatchFailure(actionId, crew);
      if (crew?.ok) {
        ctx = { ...ctx, startedCrewRunRow: crew.startedCrewRow, startedCrewRunRole: crew.role,
          executionRunTargetMachineId: crew.machineId, expectedSessionMachineId: crew.machineId,
          agentStartWorkspaceWrites: resolveWorkspaceWritesV1(ctx.agentStartWorkspaceWrites, crew.role?.workspaceWrites) };
        admittedInput = deps.projectPersonCrewRunStart
          ? await deps.projectPersonCrewRunStart(crew.input, ctx)
          : crew.input;
      }
    }
    if ((isAgentCaller(ctx) && (!admittedWorkflowLeafStart || actionId === 'review.start') && (agentStartAction || roleTargetAction || selectorGoalMutation) && !sessionTargetGroup) || userRoleStart || automationRoleStart) {
      const targetSessionId = roleTargetAction || selectorGoalMutation || actionId === 'session.goal.set'
        ? readRecord(admittedInput).sessionId : undefined;
      const caller = userRoleStart ? { ok: true as const, effectiveCallerMode: 'yolo' }
        : automationRoleStart ? { ok: true as const, effectiveCallerMode: ctx.agentStartContext!.callerPermissionCeiling }
          : sessionStartCaller ?? resolveAgentEffectivePermission(ctx);
      if (!caller.ok) return classifyExecutionRunStartPreDispatchFailure(actionId, caller.error);
      const ceiling = typeof caller.effectiveCallerMode === 'string'
        ? parseAgentPermissionIntentV1Alias(caller.effectiveCallerMode) : null;
      if (!ceiling) return classifyExecutionRunStartPreDispatchFailure(actionId, causalPermissionAuthorityFailure());
      let request = readRecord(admittedInput);
      // Forward the authored choice only for native Runs without Role or Crew selection.
      // A Voice Run also launches a commit Agent with its own selection.
      const roleFreeNativeRun = !roleSelected && !explicitCrewRun && agentStartAction
        && (isAgentStartActionV1(actionId) || actionId === EXECUTION_RUN_ENSURE_OR_START_ACTION_ID_V1)
        && actionId !== 'session.spawn_new' && actionId !== 'voice_agent.start' && authoredStart.intent !== 'voice_agent'
        && (actionId !== 'review.start' || (admittedInput as ReviewStartInput).reviewers.every(reviewer => reviewer.kind === 'engine'));
      const explicitRunDefault = roleFreeNativeRun && (actionId === 'review.start'
        ? (admittedInput as ReviewStartInput).reviewers.every(reviewer => reviewer.kind === 'engine'
          && (reviewer.childSelection ?? request.childSelection) === 'agentDefault')
        : authoredStart.childSelection === 'agentDefault');
      const attachedRoleFreeRun = roleFreeNativeRun && !explicitRunDefault && request.sessionId !== null
        && readRecord(authoredStart.target).kind !== 'detached' && authoredStart.resumeHandle === undefined;
      const attachedRunStart = attachedRoleFreeRun
        ? actionId === EXECUTION_RUN_START_ACTION_ID_V1 ? admittedInput as AdmittedActionInputById[typeof actionId]
          : actionId === EXECUTION_RUN_ENSURE_OR_START_ACTION_ID_V1 ? (admittedInput as AdmittedActionInputById[typeof actionId]).start
            : undefined
        : undefined;
      const executionRunChildSelection = explicitRunDefault ? { childSelection: 'agentDefault' as const } : attachedRunStart && {
        childSelection: attachedRunStart.childSelection,
        modelSelection: attachedRunStart.modelSelection,
        modelId: attachedRunStart.modelId,
        teamCredentialModel: attachedRunStart.teamCredentialModel,
        connectedServices: attachedRunStart.connectedServices,
        connectedServicesDefaultServiceIds: attachedRunStart.connectedServicesDefaultServiceIds,
      };
      const review = actionId === REVIEW_START_ACTION_ID_V1 && agentStartAction ? admittedInput as ReviewStartInput : undefined;
      const engineReviewer = review?.reviewers.length === 1 ? review.reviewers[0] : undefined;
      const attachedReviewRoleId = engineReviewer?.kind === 'engine' && review?.target?.kind !== 'detached'
        ? engineReviewer.roleId ?? review?.roleId : undefined;
      const resolved = admittedWorkflowLeafStart ? ctx.agentStartContext : preparedSessionStart ?? await resolveActionAgentStartContextV1(deps,
        { ...ctx, callerPermissionMode: caller.effectiveCallerMode }, typeof targetSessionId === 'string' ? targetSessionId : undefined,
        {
          // A goal change that starts no work needs the caller's Session scope only, not its applied model.
          ...(ctx.retainedSessionCrewRowsAsRuns && explicitCrewRun ? { purpose: 'retained_session_crew_run' }
            : ctx.actionCaller?.kind === 'session' && selectorGoalMutation && !agentStartAction ? { purpose: 'session_scope' }
              : attachedRoleFreeRun ? { purpose: 'attached_execution_run' } : {}),
          ...(executionRunChildSelection ? { executionRunChildSelection } : {}),
          ...(!roleSelected ? freshSessionSelection : undefined),
          ...(attachedReviewRoleId ? { attachedReviewRoleId } : {}),
          ...(agentStartAction && !userRoleStart ? { readBotPause: true } : {}),
        });
      if (resolved && 'ok' in resolved) return classifyExecutionRunStartPreDispatchFailure(actionId, resolved);
      // This fact comes from the authenticated Action caller, never authored input.
      const startContext = resolved ? { ...resolved, callerPermissionCeiling: ceiling,
        initiator: userRoleStart ? 'user' as const : undefined } : null;
      if (roleTargetAction) {
        const admission = admitActionAgentStartV1(ctx, { kind: 'session_target', targetSessionId: String(request.sessionId) }, startContext);
        if (!admission.ok) return admission.error;
        ctx = { ...ctx, agentStartContext: startContext ?? undefined };
      } else {
        const crewRun = crewRunAction && (explicitCrewRun || roleSelected) && !ctx.startedCrewRunRow
          ? await prepareCrewRunStartV1(actionId, request, deps, ctx, startContext) : undefined;
        if (crewRun) {
          if (!crewRun.ok) return classifyExecutionRunStartPreDispatchFailure(actionId, crewRun);
          ctx = { ...ctx, startedCrewRunRow: crewRun.startedCrewRow, startedCrewRunRole: crewRun.role };
          request = crewRun.input;
        }
        // A Role opened with its Crew row is admitted as the row opened it, now and when an approved start resumes.
        const rowRole = ctx.startedCrewRunRole;
        const admissionContext = startContext && rowRole
          ? { ...startContext, roles: { ...startContext.roles, [rowRole.roleId]: rowRole } } : startContext;
        const starts = resolveActionAgentStartRequestsV1({ actionId, input: request, context: ctx,
          baseline: startContext?.baseline ?? { machineId: '', directory: '' } });
        if (!starts.ok) return classifyExecutionRunStartPreDispatchFailure(actionId, {
          ok: false, errorCode: starts.errorCode, error: starts.errorCode,
          ...(starts.details === undefined ? {} : { details: starts.details }),
        });
        let attachedRunMachineId: string | undefined;
        if (!existingAdmission && !admittedWorkflowLeafStart && startContext
          && starts.requests.some(start => start.kind === 'execution_run')) {
          // The declared Machine demand owns attached versus detached placement
          // (a detached Review or plan Run is not attached to its caller Session).
          const declared = spec.machineRuntimeDemandForInput?.(request, ctx);
          const sessionId = declared === undefined ? resolveExecutionRunScope(request, ctx)
            : declared?.target.kind === 'session' ? declared.target.sessionId : null;
          if (sessionId) {
            const target = await resolveActionAgentMachineReachTargetV1(deps, ctx, startContext, { sessionId }, true);
            if (!target.ok) return readRecord(target.details).reason === SHARED_SESSION_TARGET_REASON_V1
              ? refuseSharedSessionRunStartV1() : classifyExecutionRunStartPreDispatchFailure(actionId, target);
            attachedRunMachineId = target.machineId;
            if (attachedRunMachineId) ctx = { ...ctx, executionRunTargetMachineId: attachedRunMachineId,
              expectedSessionMachineId: attachedRunMachineId };
          }
        }
        const reviewRoster: ReviewReviewerSelectionInputV1[] | null = actionId === 'review.start' ? [...(starts.effectiveInput as ReviewStartInput).reviewers] : null;
        const reviewPositions = reviewRoster?.flatMap((reviewer, index) => reviewer.kind === 'person' ? [] : [index]);
        const reviewReviewerLaunchInputs: Record<number, NonNullable<ActionExecutorContext['reviewReviewerLaunchInputs']>[number]> = {};
        if (reviewRoster) admittedInput = starts.effectiveInput;
        for (const [requestIndex, requestStart] of starts.requests.entries()) {
          let start = requestStart.kind === 'execution_run' && attachedRunMachineId
            ? { ...requestStart, facts: { ...requestStart.facts, machineId: attachedRunMachineId } } : requestStart;
          if (start.kind === 'session_target' && !sessionTargetGroup && startContext) {
            // A Review can name several Sessions. Its outer placement witness
            // belongs only to that outer Session, never to the next reviewer.
            const targetContext = start.targetSessionId === resolveSessionIdFromInput(admittedInput, ctx) ? ctx
              : { ...ctx, expectedSessionMachineId: undefined, expectedSessionAddress: undefined };
            const target = await resolveActionAgentMachineReachTargetV1(deps, targetContext, startContext, { sessionId: start.targetSessionId });
            if (!target.ok) return target;
            start = { ...start, targetMachineId: target.machineId };
          }
          const frozenRole = (start.kind === 'execution_run' || start.kind === 'spawn_new') && start.roleId
            ? admissionContext?.roles[start.roleId] : undefined;
          const frozenStamp: StampedStartV1 | undefined = admittedWorkflowLeafDepth === undefined
            || (start.kind !== 'execution_run' && start.kind !== 'spawn_new') ? undefined
            : { workDepth: admittedWorkflowLeafDepth,
                ...(frozenRole ? { roleId: frozenRole.roleId,
                  ...(frozenRole.runsAs.kind === 'background_run' ? { intent: frozenRole.runsAs.intent } : {}) } : {}),
                workspaceWrites: resolveWorkspaceWritesV1(frozenRole?.workspaceWrites, ctx.agentStartWorkspaceWrites, stepLimits?.workspaceWrites),
              };
          const admission = frozenStamp ? { ok: true as const, stamped: frozenStamp }
            : admitActionAgentStartV1(ctx, start, admissionContext, ctx.sessionHelperAdmissionV1 ? {
                restrictedHelperInput: { actionId, input: authoredStart, sessionId: resolveExecutionRunScope(authoredStart, ctx) },
              } : undefined);
          if (!admission.ok) return classifyExecutionRunStartPreDispatchFailure(actionId, admission.error);
          if (start.kind === 'execution_run' || start.kind === 'spawn_new') {
            const reviewerIndex = reviewPositions?.[requestIndex];
            const reviewer = reviewerIndex !== undefined ? reviewRoster?.[reviewerIndex] : undefined;
            const startInput = reviewer?.kind === 'model' ? reviewer.launch
              : reviewer?.kind === 'engine' ? { ...request, ...reviewer }
                : nestedStartField ? readRecord(request[nestedStartField]) : request;
            // Fan-out inherits only after each concrete child target and route
            // are known. Role projection still precedes downstream admission.
            // A reviewed recipe or a saved Crew row already has its launch choices.
            const usesPreparedLaunch = start.kind === 'spawn_new' && (startsReviewedPreparation(ctx, actionId, request)
              || actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && ctx.admittedSessionRolesV1?.startedCrewRow?.crewName !== undefined);
            const selectedInput = usesPreparedLaunch ? startInput
              : start.kind === 'spawn_new' ? stampAgentStartSelectionV1(startInput, admission.stamped, start.kind, startContext!)
              : !ctx.startedCrewRunRow && admission.stamped.roleId && admission.stamped.engine
                ? projectAgentStartSelectionV1(startInput, { ...admission.stamped, engine: admission.stamped.engine }, start.kind,
                    startContext!.caller.kind === 'session' ? startContext!.baseline
                      : { machineId: startContext!.baseline.machineId, directory: startContext!.baseline.directory })
                : startInput;
            // Other Runs are limited where the native start is dispatched.
            const stampedInput = start.kind === 'spawn_new' || nestedStartField
              ? limitAgentStartToCallerV1(selectedInput, start.kind, startContext ?? undefined) : selectedInput;
            // A child that names no Preset takes over its parent's, which is only known now. Its launch needs it opened too.
            if (start.kind === 'spawn_new' && startInput.profileId === undefined && typeof stampedInput.profileId === 'string'
              && !ctx.admittedPresetSecretBindingsV1) {
              const taken = await openSessionStartPresetV1({ profileId: stampedInput.profileId }, deps, ctx);
              if (!taken.ok) return taken;
              ctx = { ...ctx, admittedPresetSecretBindingsV1: taken.admittedPresetSecretBindingsV1 };
            }
            if (reviewRoster && reviewerIndex !== undefined && reviewer) {
              if (reviewer.kind === 'model') reviewRoster[reviewerIndex] = { ...reviewer, launch: { ...reviewer.launch, ...stampedInput } };
              else if (reviewer.kind === 'engine') {
                reviewReviewerLaunchInputs[reviewerIndex] = { ...stampedInput, intent: admission.stamped.intent,
                  workspaceWrites: admission.stamped.workspaceWrites };
                const projected = Object.fromEntries(Object.entries(stampedInput)
                  .filter(([key, value]) => value !== undefined && Object.hasOwn(ReviewEngineReviewerSelectionV1Schema.shape, key)));
                reviewRoster[reviewerIndex] = { ...reviewer, ...projected,
                  ...(admission.stamped.engine ? { engineId: admission.stamped.engine.agentTargetKey } : {}) };
              }
              admittedInput = { ...starts.effectiveInput, reviewers: reviewRoster };
              ctx = { ...ctx, reviewReviewerLaunchInputs };
            } else admittedInput = nestedStartField ? { ...request, [nestedStartField]: stampedInput } : stampedInput;
            if (!ctx.startedCrewRunRow && !reviewRoster && !nestedStartField && actionId !== 'execution.run.start' && actionId !== 'session.spawn_new' && admission.stamped.roleId && admission.stamped.engine) {
              admittedInput = { ...readRecord(admittedInput),
                backendTargetKeys: [admission.stamped.engine.agentTargetKey] };
            }
          }
          ctx = { ...ctx, agentStartContext: startContext ?? undefined, agentStartWorkDepth: admission.stamped.workDepth,
            agentStartWorkspaceWrites: reviewRoster ? ctx.agentStartWorkspaceWrites
              : resolveWorkspaceWritesV1(ctx.agentStartWorkspaceWrites, admission.stamped.workspaceWrites),
            ...('admittedRestrictedSessionRunStart' in admission && admission.admittedRestrictedSessionRunStart
              ? { admittedRestrictedSessionRunStart: admission.admittedRestrictedSessionRunStart } : {}),
            ...(admission.stamped.workCapacityShareV1 === undefined ? {} : { agentStartWorkCapacityShareV1: admission.stamped.workCapacityShareV1 }) };
        }
      }
    }
    if (explicitCrewRun && !ctx.startedCrewRunRow) {
      return classifyExecutionRunStartPreDispatchFailure(actionId, {
        ok: false, error: 'crew_row_unavailable', errorCode: 'crew_row_unavailable',
        details: { crewRowId: authoredStart.crewRowId }, effectAttempted: false,
      });
    }
    // The Action ceiling was checked before target reads. Admit the concrete
    // operand after Role projection, so create grants see its effective Agent.
    // Prepared dispatch spends that admission; group leaves bind only targets.
    const credentialFailure = existingAdmission || sessionReadSet || sessionTarget && ctx.sessionTargetsV1 && !options?.sessionTargetLeaf
      ? null : await admitCredentialScope(actionId, ctx, admittedInput, hostInternal, options?.sessionTargetLeaf === true);
    if (credentialFailure) return credentialFailure;
    if (!existingAdmission && readReviewAnswerRunUpdateV1(actionId, admittedInput)) {
      const edit = resolveAvailabilityForContext(getActionSpec(WORKFLOW_RUN_UPDATE_ACTION_ID_V1), ctx, hostInternal, undefined, readInvocationSettings);
      if (edit?.available === false) return { ...actionDisabled(edit), effectAttempted: false };
    }
    if (!existingAdmission && actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1) {
      const input = parsed.data as AdmittedActionInputById['session.message.send'];
      if ('message' in input && 'modelSelection' in input && input.modelSelection && !isModelRefGrantedByConstraintsV1(
        [ctx.callerInputConstraints, ctx.externalActionCredential?.grant], input.modelSelection.ref,
      )) return { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied' };
    }
    const callerPolicyFailure = existingAdmission
      ? null
      : pluginActionCallerPolicyFailure(spec, ctx);
    if (callerPolicyFailure) {
      return actionId === 'execution.run.start'
        ? classifyExecutionRunStartFailure(callerPolicyFailure, 'noRunCreated')
        : callerPolicyFailure;
    }
    if (!existingAdmission && (managedAgentStart
      || directSessionStart && !homeSpawn?.success && !startsReviewedPreparation(ctx, actionId, parsed.data))) {
      const actionInput = readRecord(discussionParticipantLaunch ? parsed.data : admittedInput);
      const startInput = managedAgentStart ? readRecord(actionInput.agentStart) : actionInput;
      const permission = resolveSessionStartPermission(ctx, startInput.permissionMode);
      if (!permission.ok) return permission.error;
      if (permission.mode !== undefined) {
        const limitedStart = { ...startInput, permissionMode: permission.mode };
        const limited = managedAgentStart ? { ...actionInput, agentStart: limitedStart } : limitedStart;
        // Keep the parent's review bound to this exact operand before applying approval policy.
        const reviewedInput = readHostAdmittedReviewedChildRoleV1(ctx, actionId, parsed.data)
          ? projectNativeJsonValueForTransport(limited) : undefined;
        ctx = (reviewedInput && retainHostReviewedChildAdmissionV1(ctx, actionId, parsed.data, reviewedInput)) || ctx;
        admittedInput = reviewedInput ?? limited;
        if (reviewedInput || discussionParticipantLaunch) parsed = { success: true, data: admittedInput };
      }
    }
    if (!existingAdmission && !hostInternal && !options?.approvalReplay && !ctx.approvedActionReplay
      && !ctx.actionRequestAttributionV1 && actionId === ACTION_INVOKE_ACTION_ID_V1
      && sessionTarget?.cardinality === 'one' && sessionTarget.scopeSideEffectClass !== 'read'
      && ctx.sessionTargetsV1?.targets.length === 1) {
      const binding = ctx.externalActionExecutionAuthorization?.binding;
      const [session] = ctx.sessionTargetsV1.targets;
      const initiator = readInitiatingActionCallerV1(ctx.actionCaller);
      const accountAppInvocation = ctx.surface === 'ui' && (!initiator || initiator.kind === 'host')
        || (ctx.surface === 'plugin' || (ctx.surface === 'ui' && ctx.mountedHostedUiAction))
          && ctx.actionCaller?.kind === 'plugin' && ctx.actionCaller.sourceCustody
          && (initiator === ctx.actionCaller || initiator?.kind === 'host');
      // Bind the original requester's cause to its admitted Session. The caller
      // retains its own authority and any later Workflow Ask applies its policy.
      if (accountAppInvocation && binding && 'authentication' in binding && binding.authentication.kind === 'account'
        && binding.actionId === actionId && binding.requestId === ctx.actionRequestId
        && readExternalActionBindingAuthority(binding) === 'present_user'
        && isSameHome(session.serverId, binding.serverIdentityId, ctx)) {
        ctx = { ...ctx, actionRequestAttributionV1: materializeActionRequestAttributionV1({
          requestRef: binding.requestId,
          requester: { serverId: binding.serverIdentityId, accountId: binding.accountId },
          persona: { serverId: binding.serverIdentityId, sessionId: session.sessionId },
          origin: null,
        }) };
      }
    }
    let visualAdmission = existingAdmission?.visualAdmission;
    if (actionId === 'session.board.item.upsert' && !visualAdmission) {
      try {
        const admission = await readSessionVisualAdmissionV1(deps, admittedInput as Parameters<typeof readSessionVisualAdmissionV1>[1], ctx,
          (left, right) => isSameHome(left, right, ctx), Boolean(existingAdmission) || options?.approvalReplay === true);
        if ('ok' in admission) return admission;
        visualAdmission = admission;
        admittedInput = admission.input;
      } catch {
        const errorCode = ctx.signal?.aborted ? 'cancelled' : 'action_failed';
        return { ok: false, errorCode, error: errorCode };
      }
    }
    let computerSelection: ReturnType<typeof ComputerSelectedTargetResponseV1Schema.parse> | undefined;
    if (actionId === 'computer.target.select' || spec.approvalPolicy?.shareConsent === true && isComputerVoiceShareActionId(actionId)) {
      const selection = await resolveComputerActionSelection(readComputerSelection, admittedInput, ctx);
      if (!selection.ok) return selection;
      computerSelection = selection.selection;
      if (actionId !== 'computer.target.select') {
        const selectionChangedCode = actionId === 'computer.input' && readRecord(readRecord(admittedInput).operation).kind === 'element'
          ? 'computer_element_stale' : 'computer_target_selection_changed';
        const requested = readRecord(admittedInput).target;
        if (requested && computerSelection.selectedTarget && JSON.stringify(requested) !== JSON.stringify(computerSelection.selectedTarget)) {
          return { ok: false, errorCode: selectionChangedCode, error: selectionChangedCode };
        }
        if (ctx.bypassApprovals && !computerSelection.selectedTarget) {
          if (actionId === COMPUTER_RECORDING_ACTION_IDS_V1.start) {
            return { ok: false, errorCode: 'computer_target_not_open', error: 'computer_target_not_open' };
          }
          return { ok: true, result: { status: 'target_selection_required', approvalDisplay: computerSelection.approvalDisplay } };
        }
        const requestedSourceId = readRecord(admittedInput).sourceId;
        if (requestedSourceId && requestedSourceId !== computerSelection.sourceId) {
          return { ok: false, errorCode: selectionChangedCode, error: selectionChangedCode };
        }
        if (computerSelection.selectedTarget) admittedInput = { ...readRecord(admittedInput), target: computerSelection.selectedTarget, sourceId: computerSelection.sourceId,
          ...(computerSelection.provider === undefined ? {} : { provider: computerSelection.provider }) };
        else {
          const { target: _target, sourceId: _sourceId, ...unselected } = readRecord(admittedInput);
          admittedInput = unselected;
        }
      }
    }
    if (!existingAdmission && !options?.approvalReplay && actionId === INTERNAL_TASK_TRANSITION_ACTION_ID_V1
      && !isPresentUserHostInvocation(ctx)) {
      const transition = InternalTaskTransitionInputSchema.parse(admittedInput);
      if (transition.state === 'completed' && transition.claim === undefined && deps.internalTaskAction) {
        const { taskId, ownerAccountId, expectedVersion, scope } = transition;
        const current = await deps.internalTaskAction({ actionId: INTERNAL_TASK_READ_ACTION_ID_V1,
          input: { taskId, ownerAccountId }, context: ctx, signal: ctx.signal });
        if (current.status === 'present_content_withheld') return completeActionResult({ status: 'refused', reason: current.reason });
        if (current.status !== 'applied' || !('todo' in current)) {
          return completeActionResult(current.status === 'refused' || current.status === 'failed' || current.status === 'unavailable'
            ? current : { status: 'unavailable' });
        }
        if (scope && (scope.serverId !== current.scope.serverId || scope.accountId !== current.scope.accountId)) {
          return completeActionResult({ status: 'refused', reason: 'task_scope_mismatch' });
        }
        const { todo } = current;
        if (todo.access && !hasResourceAccessLevelV1(todo.access, 'edit')) {
          return completeActionResult({ status: 'refused', reason: 'task_not_found' });
        }
        if (todo.version === undefined) {
          return { ok: false, errorCode: 'task_version_conflict', error: 'task_version_conflict' };
        }
        // Keep the opened edition across policy evaluation and approval replay. Even
        // ordinary completion cannot silently become acceptance of a later return.
        const claim = readTodoCompletionAcceptanceV1(todo);
        admittedInput = { ...transition, expectedVersion: expectedVersion ?? todo.version, ...(claim && { claim }) };
      }
    }
    let data = readRecord(admittedInput);
    const folderCreateInput = (actionId === 'prompt_doc.create' || actionId === 'prompt_doc.update'
      || actionId === 'prompt_bundle.update') && data.createFolder !== undefined
      ? data.createFolder : null;
    if (folderCreateInput) {
      const childSpec = getActionSpec('artifact.folders.create');
      const childAuthorityFailure = requiredAuthorityFailure(childSpec, ctx, folderCreateInput);
      if (childAuthorityFailure) return childAuthorityFailure;
      const childGrantFailure = credentialScopeFailure(childSpec.id, ctx, folderCreateInput, true);
      if (childGrantFailure) return childGrantFailure;
      if (!isHostInternalActionEnabled(childSpec, ctx)) {
        return actionDisabled(null);
      }
      if (!deps.artifactFolders) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:artifact.folders.create' };
      if (ctx.serverId && !(deps.artifactFolders.matchesServerId?.(ctx.serverId) ?? ctx.serverId === deps.artifactFolders.serverId)) {
        return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
      }
    }
    const sessionMessageSendAdmission: SessionMessageSendAdmission = actionId === 'session.message.send' || actionId === 'session.agent.transition'
      ? resolveSessionMessageSendAdmission(ctx, actionId === 'session.agent.transition'
        ? readRecord(readRecord(data.input).meta).permissionMode : data.permissionModeOverride)
      : { ok: true };
    if (!sessionMessageSendAdmission.ok) return sessionMessageSendAdmission.error;
    if (actionId === 'session.message.send' && data.returnToSessionId !== undefined
      && (isAgentCaller(ctx) || ctx.actionCaller?.kind === 'plugin')) {
      return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
    }
    let requiredDirectoryApproval: SessionCreationDirectoryApprovalV1 | null = null;
    let requiredHandoffTargetApproval: HandoffTargetReplacementApprovalV1 | null = null;
    // The Session issuer or approving App opens the birth before signing. The signed start prepares its directory.
    // A prepared first message resumes its committed Session. The wake validates the chosen folder without creating it.
    if (!existingAdmission && actionId === 'session.spawn_new' && !homeSpawn?.success
      && !options?.retainSessionBirth && !ctx.requesterReviewRequired && deps.sessionSpawnNewDirectoryApprovalPreflight
      && (!ctx.invocationServices?.sessionCreation?.preparedFirstInput || data.checkoutCreationDraft != null)) {
      const spawnInput = admittedInput === parsed.data
        ? { success: true as const, data: parsed.data as z.infer<typeof SessionSpawnNewMachineActionInputV2Schema> }
        : SessionSpawnNewMachineActionInputV2Schema.safeParse(admittedInput);
      if (!spawnInput.success) {
        return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
      }
      let directoryPreflight: Awaited<ReturnType<NonNullable<
        ActionExecutorDeps['sessionSpawnNewDirectoryApprovalPreflight']
      >>>;
      try {
        directoryPreflight = await deps.sessionSpawnNewDirectoryApprovalPreflight({
          input: admitSessionSpawnNewActionInputV2(spawnInput.data),
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
      } catch (error) {
        const preparationFailure = !ctx.signal?.aborted && projectSessionCreationTargetPreparationRpcFailureV1(error);
        if (preparationFailure) return completeSpawnActionResult(preparationFailure);
        const refusal = !ctx.signal?.aborted && parseActionExecuteFailure(error);
        if (refusal) return refusal;
        return completeSpawnActionResult({
          type: 'error',
          code: ctx.signal?.aborted ? 'cancelled' : 'spawn_failed',
          retryable: !ctx.signal?.aborted,
        });
      }
      if (directoryPreflight.type === 'error') {
        return completeSpawnActionResult(directoryPreflight.result);
      }
      // Reuse this invocation's target-owner read for spawn. Deferred approval
      // stores only its proof; replay starts a new execution and prepares again.
      ctx = { ...ctx, sessionCreationPreparedTarget: directoryPreflight.preparedTarget,
        sessionCreationPresetPlacement: directoryPreflight.presetPlacement };
      if (directoryPreflight.type === 'approval_required') {
        const replayedApproval = SessionCreationDirectoryApprovalV1Schema.safeParse(
          ctx.sessionCreationDirectoryApproval,
        );
        if (!replayedApproval.success || !sameSessionCreationDirectoryApproval(
          replayedApproval.data,
          directoryPreflight.approval,
        )) {
          // An approved artifact may only replay its exact target proof. A
          // refreshed target cannot turn that replay into another approval:
          // doing so would settle the original artifact as executed without
          // either its approved proof or the Action effect.
          if (ctx.bypassApprovals) {
            return { ok: false, errorCode: 'approval_stale', error: 'approval_stale',
              details: { reason: replayedApproval.success ? 'directory_changed' : 'directory_approval_missing' } };
          }
          requiredDirectoryApproval = directoryPreflight.approval;
        }
      }
    }
    const handoffWorkspaceAction = actionId === 'session.handoff'
      ? data.workspaceAction as HandoffWorkspaceActionV1 | undefined
      : undefined;
    // Copy with no destination path asks the source daemon to use the private
    // folder transfer for a Session whose directory it owns.
    const handoffMayReplaceTarget = handoffWorkspaceAction?.kind === 'create_relationship'
      || (handoffWorkspaceAction?.kind === 'copy_once' && Boolean(normalizeId(data.targetPath)));
    // Both destination-choosing Action families reach the same target-daemon
    // inspection. Linking has no Session, so it carries its destination intent
    // and mode explicitly instead of a handoff workspace action.
    const choosesWorkspaceDestination = (actionId === 'session.handoff' && handoffMayReplaceTarget)
      || isWorkspaceSyncRelationshipWriteActionId(actionId);
    if (!existingAdmission && choosesWorkspaceDestination
      && !deps.sessionHandoffTargetReplacementApprovalPreflight) {
      return { ok: false, errorCode: 'workspace_sync_unavailable', error: 'workspace_sync_unavailable' };
    }
    if (!existingAdmission && choosesWorkspaceDestination && deps.sessionHandoffTargetReplacementApprovalPreflight) {
      const sessionId = actionId === 'session.handoff'
        ? resolveSessionIdFromInput(admittedInput, ctx)
        : null;
      const targetMachineId = normalizeId(data.targetMachineId);
      // Both Action families address the target daemon by its admitted Home
      // identity; local profile ids remain the fallback for existing callers.
      const targetServerId = normalizeId(ctx.serverIdentityId) || (sessionId
        ? resolveServerIdForSession(deps, ctx, sessionId)
        : normalizeId(ctx.serverId) || null);
      const operationId = normalizeId(ctx.handoffTargetReplacementApproval?.operationId)
        || normalizeId(ctx.actionRequestId);
      if ((actionId === 'session.handoff' && !sessionId) || !targetMachineId || !operationId) {
        return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
      }
      const destinationIntent = isWorkspaceSyncRelationshipWriteActionId(actionId)
        && (data.destinationIntent === 'use_existing' || data.destinationIntent === 'materialize_from_source_workspace')
        ? data.destinationIntent
        : undefined;
      let targetPreflight: Awaited<ReturnType<NonNullable<
        ActionExecutorDeps['sessionHandoffTargetReplacementApprovalPreflight']
      >>>;
      try {
        targetPreflight = await deps.sessionHandoffTargetReplacementApprovalPreflight({
          ...(sessionId ? { sessionId } : {}),
          targetMachineId,
          ...(normalizeId(data.targetPath) ? { targetPath: normalizeId(data.targetPath)! } : {}),
          ...(data.workspaceAction ? { workspaceAction: data.workspaceAction as HandoffWorkspaceActionV1 } : {}),
          ...(destinationIntent ? { destinationIntent } : {}),
          ...(isWorkspaceSyncRelationshipWriteActionId(actionId)
            ? {
              activatesExactMirror: data.mode === 'mirror_exactly',
              ...(normalizeId(data.replaceRelationshipId)
                ? { replaceRelationshipId: normalizeId(data.replaceRelationshipId)! }
                : {}),
            }
            : {}),
          ...(targetServerId ? { serverId: targetServerId } : {}),
          operationId,
          effectActionId: actionId === 'session.handoff' ? actionId : isWorkspaceSyncRelationshipWriteActionId(actionId) ? actionId : 'workspace.sync.relationship.create',
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
      } catch (error) {
        const errorCode = ctx.signal?.aborted ? 'cancelled' : 'machine_offline';
        return withActionFailureCauseDiagnostic({ ok: false as const, errorCode, error: errorCode }, error, 'action.target_preflight');
      }
      if (targetPreflight.type === 'error') return targetPreflight.result;
      if (targetPreflight.type === 'approval_required') {
        const replayedApproval = HandoffTargetReplacementApprovalV1Schema.safeParse(
          ctx.handoffTargetReplacementApproval,
        );
        if (!replayedApproval.success || !sameHandoffTargetReplacementApproval(
          replayedApproval.data,
          targetPreflight.approval,
        )) {
          if (ctx.bypassApprovals) {
            return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
          }
          requiredHandoffTargetApproval = targetPreflight.approval;
        }
      }
    }
    // Home is Account-private; Artifact-backed surfaces supply their admitted
    // audience through the same read that proves edit authority.
    let widgetSourceIsShared: boolean | undefined = widgetTarget?.owner.kind === 'home' ? false : undefined;
    let widgetSourceRead = existingAdmission?.widgetSurfaceRead;
    const widgetAdd = actionId === 'widgets.item.add'
      ? admittedInput as z.infer<(typeof WidgetInstanceActionInputSchemasV1)['widgets.item.add']> : undefined;
    const widgetAddGroupId = widgetAdd?.groupId;
    let widgetAddGroupBindings: WidgetInputBindingsV1 | undefined;
    let widgetDestinationIsShared: boolean | undefined;
    if (widgetAddGroupId && widgetTarget && !supportsWidgetGroupsV1(widgetTarget.owner.kind)) {
      return { ok: false, errorCode: 'widget_placement_unsupported', error: 'widget_placement_unsupported' };
    }
    if (!existingAdmission && spec.safety === 'danger' && widgetTarget) {
      for (const [target, destination] of [[widgetTarget, false], [widgetDestination, true]] as const) {
        const readPlacement = (actionId === 'widgets.item.remove' || actionId === 'widgets.item.network.set' || !!widgetAddGroupId) && !destination;
        if (!target || !readPlacement && target.owner.kind !== 'project' && target.owner.kind !== 'workBoard'
          && target.owner.kind !== 'pluginArea' && target.owner.kind !== 'corePage') continue;
        const admitted = await readWidgetActionSurfaceAdmissionV1(deps, target, ctx, readPlacement ? { readPlacement: true } : undefined);
        if (!admitted.ok) return admitted;
        if (!admitted.read?.canEdit) return { ok: false, errorCode: 'widget_edit_denied', error: 'widget_edit_denied' };
        if (destination) widgetDestinationIsShared = admitted.read.isShared;
        else { widgetSourceIsShared = admitted.read.isShared; widgetSourceRead = admitted.read; }
      }
    }
    if (widgetAddGroupId) {
      const group = findWidgetLayoutItemV1(widgetSourceRead?.items ?? [], widgetAddGroupId);
      if (group?.kind !== 'group') return { ok: false, errorCode: 'widget_group_not_found', error: 'widget_group_not_found' };
      widgetAddGroupBindings = group.context ?? {};
    }
    const widgetMoveWidensAudience = actionId === 'widgets.item.move' && widgetDestination !== null
      && widgetSourceIsShared === false && widgetDestinationIsShared === true;
    const removedWidget = actionId === 'widgets.item.remove' && widgetSourceRead
      ? widgetSourceRead.instances.find(entry => entry.instance.id === readRecord(readRecord(admittedInput).ref).instanceId)?.instance : undefined;
    // Reference placements can be added again, including on shared layouts.
    // A group, an inline definition's sole copy, or a Session source is deletion.
    const widgetRemovalDeletesContent = actionId === 'widgets.item.remove'
      && (widgetTarget?.owner.kind === 'sessionBoard'
        || widgetRemovalDeletesStoredContent(removedWidget));
    // Home layout reads use the host's Account: a signed requester for another Account is refused
    // here, before the removal classification below or the dispatch reads that Home.
    if ((HOME_HUB_LAYOUT_ACTION_IDS as readonly string[]).includes(actionId) && actionId !== 'home.reachNudge.dismiss') {
      const homeRefusal = readWidgetActionHostHomeAdmissionV1(deps, ctx);
      if (homeRefusal) return homeRefusal;
    }
    const homeLayoutInput = actionId === 'home.hub.layout.update'
      ? admittedInput as z.infer<typeof HomeHubLayoutUpdateInputSchema> : null;
    const homeRemoval = homeLayoutInput && (homeLayoutInput.intent.kind === 'remove'
      || homeLayoutInput.intent.kind === 'widget_remove' && !homeLayoutInput.intent.expectedInstance)
      ? homeLayoutInput.intent : null;
    let homeRemovalDeletesContent = false;
    if (!existingAdmission && homeRemoval) {
      homeRemovalDeletesContent = true;
      if (deps.homeHubArtifacts) {
        const description = await deps.homeHubArtifacts.describe(await deps.homeHubArtifacts.read(ctx.signal), ctx.signal);
        const instance = description.sections.flatMap(section => section.kind === 'group' ? section.children : [section])
          .find(section => section.kind === 'widget' && section.id === homeRemoval.instanceId);
        homeRemovalDeletesContent = widgetRemovalDeletesStoredContent(instance?.kind === 'widget' ? instance.instance : undefined);
      }
    }
    // Ordinary reversible edits stay declaration-owned. Proven publication from
    // a private surface strengthens only the shared policy's UI default.
    const widgetNetworkChange = actionId === 'widgets.item.network.set'
      ? admittedInput as z.infer<(typeof WidgetInstanceActionInputSchemasV1)['widgets.item.network.set']> : null;
    const widgetNetworkInstance = widgetNetworkChange && widgetSourceRead?.instances
      .find(entry => entry.instance.id === widgetNetworkChange.ref.instanceId)?.instance;
    // A selected Home must be in scope before its Review decoder inventory is read.
    const importScopeAdmission = !existingAdmission && actionId === REVIEW_IMPORT_ACTION_ID_V1 && readRecord(admittedInput).machine
      ? await readActionApprovalScopeAdmissionV1({ actionId, spec, input: admittedInput, context: ctx, deps,
        phase: options?.approvalReplay ? 'replay' : 'prepare', isSameHome: (left, right) => isSameHome(left, right, ctx) })
      : undefined;
    if (importScopeAdmission && 'ok' in importScopeAdmission) return importScopeAdmission;
    const reviewEnginePreparation = existingAdmission?.reviewEngineAdmission
      ? { ok: true as const, admission: existingAdmission.reviewEngineAdmission }
      : await prepareReviewEngineAdmissionV1(actionId, admittedInput, deps, ctx);
    if (reviewEnginePreparation && !reviewEnginePreparation.ok) return reviewEnginePreparation.result;
    const reviewEngineAdmission = reviewEnginePreparation?.admission;
    let contextualSafety = existingAdmission?.safety ?? (widgetNetworkChange ? await readWidgetNetworkSafetyV1({ network: widgetNetworkChange.network,
      instance: widgetNetworkInstance || undefined, definitions: deps.widgetDefinitionArtifacts, signal: ctx.signal })
      : !existingAdmission && layoutPageSurface && readWidgetPageChangeV1(actionId, admittedInput)?.kind === 'network'
      ? await readLayoutNetworkSafetyV1(deps, layoutPageSurface, admittedInput, ctx)
      : visualAdmission?.expandsVisualAuthority ? 'danger' as const
      : savesWidgetPageV1(actionId, admittedInput) ? 'danger' as const
      : !existingAdmission && memoryAdmission ? memoryAdmission.safety
      : !existingAdmission && actionId === 'session.compact'
      ? isAgentCaller(ctx)
        ? normalizeId(ctx.defaultSessionId) && normalizeId(ctx.defaultSessionId) === resolveSessionIdFromInput(admittedInput, ctx)
          ? 'safe' as const : 'danger' as const
        : ctx.surface === 'mcp' ? 'danger' as const : undefined
      : !existingAdmission && actionId === 'session.manager.set' && !isOwnUiInvocation(actionId, ctx)
      ? isAgentCaller(ctx)
        && (normalizeId(ctx.defaultSessionId) === String(readRecord(admittedInput).sessionId)
          || (await readActionCallerLedSubtreeSessionIds(deps, ctx, undefined, [String(readRecord(admittedInput).sessionId)]))?.has(String(readRecord(admittedInput).sessionId)))
        ? 'safe' as const : 'danger' as const
      : requiredDirectoryApproval ? 'danger' as const
      : undefined);
    if (ctx.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
    const logsApprovalLifetime = resolveMachineServiceLogsApprovalLifetime(actionId, admittedInput, ctx);
    // A signed host continuation cannot become a detached approval: replay
    // would lose its generation constraint and private observation custody.
    const protectedLogsEnvelope = ctx.originalActionEnvelope?.v === 1
      && (ctx.originalActionEnvelope.machineServiceLogsGeneration !== undefined || ctx.originalActionEnvelope.resourceContinuation !== undefined);
    if (actionId === 'machines.services.logs.read' && (ctx.machineServiceLogsResource || protectedLogsEnvelope)
      && ctx.externalActionExecutionAuthorization && !logsApprovalLifetime) return approvalContextUnavailable();
    const hostApprovalLifetime = deps.hostActionApprovalLifetime ?? logsApprovalLifetime;
    // The host factory declares an exact signed invocation it keeps live; the
    // executor reads that fact and holds no Action-specific predicate.
    const retainsSignedInvocation = hostApprovalLifetime !== undefined && 'actionId' in hostApprovalLifetime
      && 'signedInvocation' in hostApprovalLifetime && hostApprovalLifetime.signedInvocation === true;
    const retainHostOperationApproval = Boolean(hostApprovalLifetime
      && ctx.signal === hostApprovalLifetime.signal
      && ('actionId' in hostApprovalLifetime
        // A private factory retains only this exact current invocation;
        // neither caller authority nor policy is substituted to obtain custody.
        ? ctx.surface === (hostApprovalLifetime.surface ?? 'cli') && hostApprovalLifetime.actionId === actionId
          && (!ctx.externalActionCredential && !ctx.externalActionExecutionAuthorization
            || logsApprovalLifetime !== undefined || retainsSignedInvocation)
        : ctx.operationAcceptance?.operationId === hostApprovalLifetime.operationId
          && (ctx.actionCaller?.kind === 'host' || ctx.actionCaller?.kind === 'workflowRun')
          && ctx.authority === 'account_automation'));
    // Dispatch wrappers do not describe the eventual effect. Their resolved
    // Action is the single approval-classification and confirmation owner.
    const sharedRequesterRequest = !asksCredentialOwner && !delegatesApprovalClassificationToResolvedAction(actionId)
      && isSharedRequesterActionV1(ctx);
    const sharedRequesterEffect = spec.sideEffectClass === 'external' && sharedRequesterRequest;
    // Speaking policy is the participant owner's deliberate publication choice,
    // independent of the Settings confirmation policy and its normal bypasses.
    let discussionDraftReviewRequired = false;
    let discussionAnswerNeedsProfileReview = false;
    const discussionPolicy = existingAdmission ? null : options?.discussionPublicationPolicy !== undefined
      ? options.discussionPublicationPolicy : await readDiscussionPublicationPolicy(actionId, admittedInput, ctx);
    if (discussionPolicy) {
      if (!discussionPolicy.ok) return discussionPolicy;
      if (discussionPolicy.answerPolicy === 'reads_only') {
        return { ok: false, errorCode: 'discussion_answer_policy_denied', error: 'discussion_answer_policy_denied' };
      }
      const review = ctx.presentUserApproval;
      const reviewed = Boolean(ctx.approvedActionReplay && review && review.artifactId === ctx.approvedActionReplay.artifactId
        && review.actionId === actionId && review.requestId === ctx.actionRequestId && review.decidingAccountId
        && review.inputDigest === computeActionInputApprovalDigestV1(actionId, admittedInput));
      discussionDraftReviewRequired = discussionPolicy.answerPolicy === 'drafts_for_approval' && !reviewed;
      // A completed answer to its sole original question can use the safe default.
      // So can a suggested edit in a thread the Session takes part in: accepting it is the person's decision.
      // Explicit Settings Require, the receiving Session profile and private draft review still apply.
      const needsNoSecondDecision = discussionPolicy.exactPersonDiscussionAnswer === true || discussionPolicy.reviewedInDocument === true;
      discussionAnswerNeedsProfileReview = needsNoSecondDecision
        && ctx.approvalProfileId !== null && ctx.approvalProfile?.resolution.status !== 'available';
      if (discussionPolicy.informationalReturn || needsNoSecondDecision && !discussionAnswerNeedsProfileReview) {
        contextualSafety = 'safe';
      }
      if (discussionDraftReviewRequired && options?.approvalReplay) {
        return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
      }
    }
    const nativeUiConsequence = hostOptions?.defaultUiConfirmationActionId === actionId
      && context?.surface === 'ui' && context?.authority === 'present_user';
    let contextualUiConfirmation = nativeUiConsequence || visualAdmission?.expandsVisualAuthority || widgetMoveWidensAudience || widgetRemovalDeletesContent || homeRemovalDeletesContent ? true : preparedDeployConfirmation;
    if (!existingAdmission && actionId === 'machines.access.grant.set'
      && (ctx.surface === 'ui' || isSignedCliMachineGrantReviewInvocationV1(actionId, ctx))
      && resolveHostStampedAuthority(ctx) === 'present_user' && deps.machineAccessAction) {
      const change = (admittedInput as z.infer<typeof MachineAccessGrantSetInputV1Schema>);
      if (ctx.serverId && !isSameHome(change.serverId, ctx.serverId, ctx)) {
        return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
      }
      if (change.level === 'view' && change.accessClass === undefined) {
        // Read the committed grant through the same scoped transport as the effect;
        // the sheet cannot supply its own approval classification or stale draft.
        const current = await deps.machineAccessAction({ actionId: 'machines.access.grants.list',
          input: { serverId: change.serverId, machineId: change.machineId }, context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}) });
        const failure = readActionFailureEnvelope(current);
        if (failure) return failure;
        contextualUiConfirmation = machineAccessGrantSetRequiresUiConfirmation(admittedInput, current);
      }
    }
    let preparedPluginInstallReview: PluginInstallApprovalPendingReview | undefined;
    if (!existingAdmission && actionId === 'plugins.install' && isInstalledPluginUpdate(admittedInput)
      && ctx.surface === 'ui' && resolveHostStampedAuthority(ctx) === 'present_user'
      && !ctx.presentUserConfirmation && !ctx.approvedActionReplay && !options?.approvalReplay && deps.buildApprovalPreview) {
      // Only the computer that prepares the update knows whether it adds access. The App's own preview names no change.
      const preview = await deps.buildApprovalPreview({ actionId, input: admittedInput, context: ctx,
        defaultPreview: { actionId, actionArgs: admittedInput, summary: buildApprovalPreviewSummary(spec, admittedInput) } });
      const failure = readActionFailureEnvelope(preview);
      if (failure) return failure;
      preparedPluginInstallReview = readPluginInstallApprovalPendingReview(preview) ?? undefined;
      if (preparedPluginInstallReview) {
        contextualUiConfirmation = preparedPluginInstallReview.reason !== 'authorityExpansion'
          || preparedPluginInstallReview.authorityExpansion.length > 0;
        // Apply exactly the change that was read, never a later one.
        ctx = { ...ctx, approvedActionReplay: { pluginInstallReview: preparedPluginInstallReview } };
      }
    }
    // An installed Settings declaration's operation is classified like the built-ins (specs/settings.ts).
    const declaredAnchor = actionId === 'settings.invoke' && contextualSafety === undefined ? readRecord(admittedInput).anchor : undefined;
    const declaredOperation = typeof declaredAnchor === 'string' ? deps.readSettingsDeclarationOperation?.(declaredAnchor) : undefined;
    if (declaredOperation) {
      const declared = resolveSettingsDeclarationOperationApprovalPolicyV1(declaredOperation, admittedInput);
      contextualSafety = declared.requiresApproval ? 'danger' : 'safe';
      contextualUiConfirmation ??= declared.uiConfirmationRequired;
    }
    if (ctx.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
    if (!existingAdmission) {
      const approvalChange = await readSavedApprovalChangeFacts(actionId, admittedInput, ctx);
      if ('ok' in approvalChange) return approvalChange;
      ctx = { ...ctx, ...approvalChange };
    }
    const scopeAdmission = existingAdmission ? { approvalScope: existingAdmission.approvalScope,
      globalEnvironmentScope: existingAdmission.globalEnvironmentScope,
      approvalSettings: existingAdmission.approvalSettings,
      automationSubjects: existingAdmission.automationSubjects }
      : importScopeAdmission ?? await readActionApprovalScopeAdmissionV1({ actionId, spec, input: admittedInput,
        context: ctx, deps, phase: options?.approvalReplay ? 'replay' : 'prepare',
        dispatchImmediately: options?.dispatchImmediately === true && !hostInternal,
        isSameHome: (left, right) => isSameHome(left, right, ctx) });
    if ('ok' in scopeAdmission) return scopeAdmission;
    const { approvalScope, approvalSettings, globalEnvironmentScope } = scopeAdmission;
    // One admitted operand snapshot serves both phases, including approval continuation.
    // Contributed invocations consume their declaration's input-sensitive effect fact at its owner.
    // The verified host hop continues an effect already admitted before transport.
    // Session RPC also binds a declared nested Start to its exact method; the SDK
    // does not inherit this private marker when admitting a new nested Action.
    const externalBinding = ctx.externalActionExecutionAuthorization?.binding;
    const rootActionId = externalBinding?.actionId;
    const reviewTurn = hostInternal && externalBinding && readRestrictedReviewTurnBindingV1(externalBinding);
    // The local Run child carries the same admitted New round through a different Action id.
    const isAdmittedReviewRoundContinuation = reviewTurn && reviewTurn.kind === 'new_round'
      && readReviewRunRequestV1(actionId, admittedInput)?.kind === 'new_round'
      && resolveExecutionRunScope(admittedInput, ctx) === reviewTurn.target.sessionId;
    const isAdmittedReviewWorkflowContinuation = (rootActionId === REVIEW_START_ACTION_ID_V1
      || rootActionId === REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1)
      && actionId === WORKFLOW_RUN_START_ACTION_ID_V1 && requesterPolicyRoot?.actionId === rootActionId;
    const isSameExternalActionContinuation = ctx.externalActionContinuation === true && rootActionId !== undefined
      && (rootActionId === actionId || isExecutionRunStartActionPurpose(rootActionId, actionId)
        || isAdmittedReviewWorkflowContinuation || isAdmittedReviewRoundContinuation);
    const hookableEffect = !estimatingBoardDigest && isActionEffectHookableV1(spec.sideEffectClass);
    const requiresExternalActionAutomationAdmission = !existingAdmission
      && !isSameExternalActionContinuation
      && !options?.reviewOnly
      && actionId !== 'action.invoke'
      && !isApprovalActionId(actionId)
      && hookableEffect
      && !(sessionTarget && ctx.sessionTargetsV1 && !ctx.sessionTargetsV1.operands && !options?.sessionTargetLeaf)
      && (ctx.externalActionExecutionAuthorization !== undefined || ctx.externalActionCredential !== undefined);
    // An externally admitted effect must settle its before-Action checks before
    // reaching the host. Missing the canonical port is an unavailable target,
    // never an implicit empty selection that can run the effect.
    if (requiresExternalActionAutomationAdmission
      && (!deps.actionAutomations || deps.actionAutomations.capability === 'notEvaluated')) {
      return actionAutomationAdmissionUnavailableV1('owner_unavailable');
    }
    if (deps.actionAutomations) {
      ctx = { ...ctx, actionAutomationPort: deps.actionAutomations };
      if (!isSameExternalActionContinuation && actionId !== 'action.invoke' && !isApprovalActionId(actionId)
        && hookableEffect
        && !(sessionTarget && ctx.sessionTargetsV1 && !ctx.sessionTargetsV1.operands && !options?.sessionTargetLeaf)
        && ctx.actionAutomationAdmission?.actionId !== actionId && !options?.reviewOnly) {
        const originTargetSessionId = ctx.sessionTargetsV1
          ? (ctx.sessionTargetsV1.targets.length === 1 ? ctx.sessionTargetsV1.targets[0]!.sessionId : null)
          : sessionTarget && !sessionReadSet
            ? resolveOriginTargetSessionId(sessionTarget, admittedInput, ctx)
            : null;
        if (!ctx.prepareAdmittedExecutionOrigin && deps.prepareApprovalExecutionOriginContext
          && originTargetSessionId) {
          const prepareOrigin = deps.prepareApprovalExecutionOriginContext;
          const signal = ctx.signal;
          let preparedOrigin: ReturnType<typeof prepareOrigin> | undefined;
          const prepare = () => preparedOrigin ??= prepareOrigin({
            targetSessionId: originTargetSessionId, ...(signal ? { signal } : {}),
          });
          requesterOriginContexts.set(prepare, {
            ...(ctx.defaultSessionId !== undefined ? { defaultSessionId: ctx.defaultSessionId } : {}),
            ...(ctx.defaultSessionMachineId !== undefined ? { defaultSessionMachineId: ctx.defaultSessionMachineId } : {}),
          });
          ctx = { ...ctx, prepareAdmittedExecutionOrigin: prepare };
        }
        // Without a caller Machine, the spec's placement for this admitted operand
        // places Before selection, its Runs and settlement; a parent's never carries over.
        const { admittedOperandMachineId: _parentOperandMachineId, ...invocationContext } = ctx;
        const operandMachineId = readActionOperandExecutionMachineV1({ actionId, input: admittedInput,
          caller: ctx.actionCaller, surface: ctx.surface ?? 'ui' });
        ctx = operandMachineId ? { ...invocationContext, admittedOperandMachineId: operandMachineId } : invocationContext;
        const prepareOrigin = ctx.prepareAdmittedExecutionOrigin;
        let selection: import('./executor/actionAutomationAdmission.js').ActionAutomationSelectionV1;
        try { selection = await deps.actionAutomations.select({ actionId, input: admittedInput, context: ctx,
          ...(prepareOrigin ? { loadSubjectFacts: async () => {
            const { automationSubjects, ...originContext } = await prepareOrigin();
            // The same admitted host facts serve matching, consent and Run placement.
            Object.assign(ctx, originContext);
            return automationSubjects ?? [];
          } } : {}),
          ...(spec.completion ? { includeAfter: 'shared' as const } : {}),
          ...(approvalScope ? { approvalScope } : {}),
          ...('automationSubjects' in scopeAdmission && scopeAdmission.automationSubjects
            ? { subjects: scopeAdmission.automationSubjects } : {}),
          ...(ctx.signal ? { signal: ctx.signal } : {}) }); }
        catch (error) {
          if (ctx.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
          // Its sentence is written for the person. Thrown further, a computer passes on only the code.
          const refusal = parseActionExecuteFailure(error);
          if (refusal) return refusal;
          throw error;
        }
        if (selection.status === 'unavailable' && ctx.authority === 'account_automation'
          && (ctx.externalActionExecutionAuthorization !== undefined || ctx.externalActionCredential !== undefined)) {
          return actionAutomationAdmissionUnavailableV1('selection_unavailable');
        }
        if ((selection.before.length > 0 || selection.after.length > 0)
          && !hostOptions?.requireExplicitApprovalRequestId) {
          ctx = withInvocationRequestId(ctx);
        }
        ctx = { ...ctx, actionAutomationAdmission: createActionAutomationInvocationV1({
          actionId, context: ctx, selection, port: deps.actionAutomations,
        }) };
      }
      options?.onAutomationAdmission?.(ctx);
    }
    if (actionId === TEAM_SETUP_RUN_ACTION_ID_V1 && !requesterAppReview && !existingAdmission && isPresentUserHostInvocation(ctx)) {
      const setup = withoutClientActionInput(parsed.data) as TeamSetupBatchInputV1;
      if (!ctx.serverId || !isSameHome(setup.serverId, ctx.serverId, ctx) || !isSameHome(setup.homeId, ctx.serverId, ctx)) {
        return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
      }
      preparedHostReviewedChildren = { children: describeTeamSetupBatch(setup) };
    }
    if (actionId === DEPLOYMENT_ENVIRONMENT_MAINTENANCE_SET_ACTION_ID_V1 && !existingAdmission) {
      const parentRequestId = normalizeId(ctx.actionRequestId);
      if (!parentRequestId) return { ok: false, errorCode: 'invalid_action_input', error: 'invalid_action_input' };
      const maintenance = await prepareEnvironmentMaintenance(DeploymentActionInputSchemasV1[actionId].parse(admittedInput), ctx, deps);
      if ('errorCode' in maintenance) return maintenance;
      const childId = DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1;
      preparedHostReviewedChildren = { children: maintenanceReviewedChildren(maintenance), executeAdmittedAction: ({ input, context }) =>
        executeEnvironmentMaintenance(maintenance, (replacement, machineId) => {
          const role = maintenanceChildRole(replacement.domainId);
          const externalActionTarget = { kind: 'machine' as const, machineId };
          const childInput = { ...replacement, requestKey: nextChildRequestId(childId, parentRequestId) };
          // One answered question listed every Domain, so its writes ask nothing again.
          if (readHostAdmittedReviewedChildPlanV1(context.hostReviewedChild, { action: childId, role })) return invokeHostReviewedChildV1({
            parent: { actionId, input: projectNativeJsonValueForTransport(input) as Record<string, JsonValue> }, context, reviewAdmitted: true,
            child: { action: childId, role, input: projectNativeJsonValueForTransport(childInput) },
            execute: (reviewedInput, child) => executeHostChild(childId, reviewedInput, { ...child, externalActionTarget }),
          });
          const sessionChild = context.executeOrdinaryChildAction;
          return executeChild(childId, childInput, { ...context, externalActionTarget }, false,
            sessionChild && ((id, ordinaryInput, child) => sessionChild(id, ordinaryInput, {
              actionRequestId: child.actionRequestId, signal: child.signal, serverId: child.serverId,
              expectedAccountId: child.expectedAccountId, externalActionTarget: child.externalActionTarget,
            })));
        }) };
    }
    const declaredHostReviewedChildren = !existingAdmission && spec.hostReviewedChildren
      ? typeof spec.hostReviewedChildren === 'function'
        ? spec.hostReviewedChildren(admittedInput)
        : spec.hostReviewedChildren
      : undefined;
    // Confirm binds the admitted intent. Trusted preparation can add resolved
    // revisions/content without asking the person to approve that same intent again.
    const nativeConfirmation = !existingAdmission && !sharedRequesterRequest
      ? deploymentConfirmation ?? admitPresentUserConfirmationV1(actionId, semanticInput, ctx) : null;
    // A confirmation answering this host's carried review admits only those consequences (checked below).
    const confirmedReviewDigest = nativeConfirmation ? ctx.presentUserConfirmation?.reviewDigest : undefined;
    if (!existingAdmission) admittedInput = materializeSessionCreationActionInput(actionId,
      discussionParticipantLaunch ? parsed.data : admittedInput, ctx);
    const nativeReview = nativeConfirmation
      ? recordPresentUserApprovalV1({ ...nativeConfirmation, input: admittedInput,
        ...(confirmedReviewDigest ? { reviewDigest: confirmedReviewDigest } : {}) }) : null;
    if (actionId === WORKFLOW_RUN_START_ACTION_ID_V1 && readRecord(admittedInput).subject !== undefined) {
      ctx = withOrdinaryChildAction(ctx);
    }
    const childrenPreparation = await prepareHostReviewedChildrenV1({ actionId, input: admittedInput, context: ctx, deps,
      executeChild: (childId, childInput, childContext) => {
        if (getActionSpec(childId).sideEffectClass !== 'read') options?.onEffectDispatch?.();
        return executeHostChild(childId, childInput, childContext);
      },
      admitCredentialScope: (id, context, input) => admitCredentialScope(id, context, input, true),
      reviewAdmitted: nativeReview !== null,
      ...(preparedHostReviewedChildren ? { prepared: preparedHostReviewedChildren } : {}),
      ...(declaredHostReviewedChildren?.length ? { declaredChildren: declaredHostReviewedChildren } : {}),
      approvalScopeAdmission: scopeAdmission,
      ...(existingAdmission ? { existing: existingAdmission } : {}), approvalReplay: options?.approvalReplay === true,
      isSameHome: (left, right) => isSameHome(left, right, ctx) });
    if ('ok' in childrenPreparation) return childrenPreparation;
    if (childrenPreparation.input !== undefined) admittedInput = childrenPreparation.input;
    const { plan: hostReviewedChildren, policies: childPolicies, approvalPreview: childrenApprovalPreview, executeAdmittedAction: executePreparedChildren,
      admittedReviewedChild: preparedChildAdmission, nativeConfirmationSubject } = childrenPreparation;
    const executeAdmittedAction = preparedHostReviewedChildren?.executeAdmittedAction ?? executePreparedChildren;
    const prepareExecutionContext = preparedHostReviewedChildren?.prepareExecutionContext ?? childrenPreparation.prepareExecutionContext;
    let admittedReviewedChild = preparedChildAdmission;
    const reviewAdmitted = existingAdmission ? existingAdmission.reviewAdmitted === true : nativeReview !== null
      || preparedChildAdmission === true
      // The private replay owner already admitted and recorded this decision.
      // Consumers use that fact; they do not validate the witness a second time.
      || options?.approvalReplay === true;
    // The native flow and deferred decision record the same reviewed parent.
    // Child dispatch consumes its existing issuer, never a new confirmation path.
    if (nativeReview) ctx = { ...ctx, presentUserApproval: nativeReview, approvedActionReplay: {
      ...(ctx.approvedActionReplay?.pluginInstallReview ? { pluginInstallReview: ctx.approvedActionReplay.pluginInstallReview } : {}),
      ...(hostReviewedChildren ? { hostReviewedChildren } : {}),
      ...(deploymentReview === undefined ? {} : { deploymentReview }),
    } };
    // A bound confirmation that did not match is not the legacy default-only marker.
    if (ctx.presentUserConfirmation?.inputDigest !== undefined
      && !isPluginActionInvokeConfirmationV1(ctx)) ctx = { ...ctx, presentUserConfirmation: undefined };
    // Internal children consume the same admitted parent review.
    let childReviewRequired = childrenPreparation.reviewRequired;
    const runFillOrigin = isNativeSecretFillAction(actionId)
      ? RunBrowserSecretFillRequestV1Schema.safeParse(admittedInput).data?.executionOrigin : undefined;
    if (runFillOrigin && (ctx.actionCaller?.kind !== 'workflowRun'
      || ctx.workflowSessionInput?.purpose !== 'invocation' || ctx.workflowSessionInput.runId !== runFillOrigin.runId
      || ctx.workflowSessionInput.invocationRecordId !== runFillOrigin.invocationRecordId)) {
      return { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied', effectAttempted: false };
    }
    const inputRequired = isNativeSecretFillAction(actionId)
      || spec.approvalPolicy?.shareConsent === true && computerSelection?.approvalDisplay.requiresTargetSelection === true
      || actionId === 'deployments.bindings.set' && hasPendingDeploymentBindingSelectionV1(admittedInput);
    if (actionId === ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1 && !existingAdmission && deps.prepareArtifactWorkspacePublication) {
      const publication = await deps.prepareArtifactWorkspacePublication(
        ArtifactActionInputSchemasV1[ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1].parse(admittedInput), ctx);
      if (publication) {
        if ('ok' in publication) return publication;
        admittedInput = publication.input;
        ctx = publication.context;
      }
    }
    const typedArtifactWrite = await prepareTypedArtifactWriteV1({ actionId, input: admittedInput, context: ctx,
      artifactAction: deps.artifactAction, roleActionExecute: deps.roleActionExecute, reviewAdmitted: reviewAdmitted || existingAdmission !== undefined });
    if ('ok' in typedArtifactWrite) return typedArtifactWrite;
    const teamArtifactCustody = existingAdmission || options?.approvalReplay === true ? null
      : await readTeamArtifactCustodyReview(deps, actionId, admittedInput, ctx);
    const preparedReviewRequired = discussionDraftReviewRequired || requiredHandoffTargetApproval !== null
      || typedArtifactWrite.personReviewRequired
      // The App runs these on the press; other surfaces already ask and show the same review.
      || teamArtifactCustody !== null && ctx.surface === 'ui'
      || ctx.requesterReviewRequired === true
      || actionId === DEPLOYMENT_TEARDOWN_ACTION_ID_V1 && options?.approvalReplay !== true
        && readRecord(readRecord(deploymentReview).removal).volumeRemoval !== undefined;
    if (ctx.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
    const tokenCreateSignIn = actionId === ACCOUNT_API_TOKENS_CREATE_ACTION_ID_V1
      && !existingAdmission && options?.approvalReplay !== true && !ctx.approvedActionReplay
      && ctx.surface === 'cli' && isPresentUserHostInvocation(ctx)
      ? await deps.accountSignInsListAction?.({
        input: {}, context: ctx, signal: ctx.signal, includeCurrentSignInMachineAccess: true,
      })
      : undefined;
    if (ctx.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
    const tokenCreateMachineAccess = tokenCreateSignIn && !('ok' in tokenCreateSignIn)
      ? tokenCreateSignIn.currentSignInMachineAccess : undefined;
    const secondOpinion = actionId === DISCUSSION_SECOND_OPINION_START_ACTION_ID_V1
      && ctx.actionCaller?.kind === 'session' && (ctx.surface === 'agent' || ctx.surface === 'mcp')
      && !ctx.approvedActionReplay && !ctx.externalActionCredential
      && (!ctx.externalActionExecutionAuthorization || readOwnSecondOpinionAskingMachineV1(
        ctx.externalActionExecutionAuthorization.binding, ctx.runtimeAccountId, ctx.actionCaller.sessionId))
      && !isFromAnotherPersonV1(ctx.actionRequestAttributionV1, ctx.runtimeAccountId)
      ? DiscussionSecondOpinionStartInputV1Schema.safeParse(admittedInput).data : undefined;
    const requesterAppStartsReviewers = secondOpinion?.intent === 'ask'
      && secondOpinion.confirmedPreview?.requesterAppStartsReviewers === true;
    const resolveBaseApprovalRouting = (executionContext: ActionExecutorContext,
      approvedOperation?: Pick<NonNullable<Awaited<ReturnType<NonNullable<ActionExecutorDeps['readApprovedOperation']>>>>, 'parent' | 'steps'> | null,
      savedAnswers?: ActionsSettingsV1) => {
      const context = actionPolicyContext(actionId, childReviewRequired || workspaceAdmission.asksForWrite
        ? { ...executionContext, bypassApprovals: false } : admittedReviewedChild
        ? { ...executionContext, bypassApprovals: true } : executionContext);
      const foreignAudiencePolicyActionId = readForeignAudiencePolicyActionId(actionId, admittedInput, context);
      return resolveActionApprovalRouting({
        actionId,
        ...(foreignAudiencePolicyActionId ? { profileActionId: foreignAudiencePolicyActionId } : {}),
        spec,
        input: admittedInput,
        context,
        approvalReplay: options?.approvalReplay === true || !!ctx.approvedActionReplay?.artifactId,
        deciderRequirement: creatorDeciderRequirement,
        ...(ctx.requesterAppSessionAccess || requesterAppStartsReviewers || asksCredentialOwner || childrenPreparation.deciderRequirement === 'person' || typedArtifactWrite.personReviewRequired
          ? { requiresPreparedPersonDecision: true } : {}),
        settings: savedAnswers ?? approvalSettings ?? readInvocationSettings(context),
        ...(tokenCreateMachineAccess === undefined ? {} : { tokenCreateMachineAccess }),
        ...(admittedRequesterPolicy ? { externalRequesterPolicy: admittedRequesterPolicy } : {}),
        ...(actionId === MACHINE_PRESET_PREPARE_ACTION_ID_V1 ? {
          unattendedPresetPreparation: readUnattendedPresetPreparationEvidenceV1(context.externalActionExecutionAuthorization),
        } : {}),
        // Input-only in-flow consent answers its designed review; a newly discovered
        // mandatory consequence still needs this owner's exact carried review.
        reviewAdmitted: reviewAdmitted && !childReviewRequired
          && (!preparedReviewRequired || existingAdmission?.reviewAdmitted === true || confirmedReviewDigest !== undefined),
        childReviewRequired,
        reviewRequired: preparedReviewRequired,
        ...(childrenPreparation.answeredByRequesterDevice ? { answeredByRequesterDevice: true as const } : {}),
        inputRequired,
        ...(approvalScope ? { approvalScope } : {}),
        ...(approvedOperation ? { approvedOperation } : {}),
        ...(sharedRequesterEffect ? { defaultConfirmation: true } : {}),
        workspaceWriteAsks: workspaceAdmission.asksForWrite,
        ...(retainHostOperationApproval ? { retainHostOperationApproval: true } : {}),
        hasSessionActionConfirmation: !!deps.sessionActionConfirmation,
        shareConsentGranted: computerSelection ? computerSelection.consentGranted : ctx.shareConsentGranted === true,
        ...(contextualSafety === undefined ? {} : { defaultSafety: contextualSafety }),
        ...(widgetNetworkChange ? { defaultUiConfirmation: contextualSafety === 'danger' }
          : contextualUiConfirmation === undefined ? {} : { defaultUiConfirmation: contextualUiConfirmation }),
        // Only executor-proved consequences pass a boolean; settings and host facts reach the router,
        // which applies its centralized default when a host supplies no settings. (F7)
        requiredByPolicy: childReviewRequired ? true : reviewAdmitted ? undefined
          : discussionAnswerNeedsProfileReview ? true : context.bypassApprovals ? false
          : visualAdmission?.networkCreationApprovalRequired === true ? true : undefined,
        ...(deps.readApprovalOwner?.(actionId, context, admittedInput) === 'receiver'
          || requesterAppReview
          ? { approvalOwner: 'receiver' as const } : {}),
      });
    };
    const workflowRunId = ctx.externalActionExecutionAuthorization?.binding.workflowActionOrigin?.runId
      ?? (ctx.actionCaller?.kind === 'workflowRun' && ctx.executionRunWorkflowRunId === ctx.actionCaller.runId
        ? ctx.actionCaller.runId : undefined);
    // Preparation is not perpetual consent, nor is one prepared step reused across
    // steps or replay. Reusing the immutable prepare result for this same step's
    // immediate dispatch preserves once-per-step authorization/revocation without re-reading.
    const canReuseWorkflowStepApprovedOperation = Boolean(workflowRunId && options?.approvalReplay !== true
      && existingAdmission?.workflowApprovedOperationResolved === true);
    const retainedWorkflowApprovedOperation = canReuseWorkflowStepApprovedOperation
      ? existingAdmission?.workflowApprovedOperation ?? null
      : undefined;
    const reviewedBefore = readHostReviewedChildOperationV1(ctx, actionId, admittedInput) ?? retainedWorkflowApprovedOperation;
    const canReuseApprovalRouting = existingAdmission && !workflowRunId && !liveEnvironmentScope
      && (!workspaceAdmission.asksForWrite || existingAdmission.reviewAdmitted || existingAdmission.allowedInSession);
    let baseApprovalRouting: ActionApprovalRoutingDecision = canReuseApprovalRouting || hasSessionQuestionAnswerOrigin(actionId, ctx)
      ? { required: false, flow: 'deferred' as const, result: 'none' as const,
        ...(existingAdmission?.allowedInSession && !options?.approvalReplay && !ctx.approvedActionReplay
          ? { allowedInSession: true as const } : {}),
        ...(existingAdmission?.receiverApprovalRequired ? { receiverApprovalRequired: true as const } : {}) }
      : resolveBaseApprovalRouting(ctx, reviewedBefore);
    // Only where this host would ask: match the approved request its caller is running, or refuse. Never ask twice.
    if (baseApprovalRouting.required && ctx.deliveredApprovalArtifactId) {
      let record: unknown;
      try { record = await deps.approvalsGet?.({ artifactId: ctx.deliveredApprovalArtifactId, serverId: null }); }
      catch (error) { return { ...approvalContextUnavailable(error), effectAttempted: false }; }
      if (!record) return { ...approvalContextUnavailable(), effectAttempted: false };
      // A delivery carries no proof that the person saw a consequence this host needs reviewed, so refuse.
      const deliveredApproval = childReviewRequired || preparedReviewRequired || inputRequired || isFileEditorMutationActionId(actionId) ? null : admitDeliveredApprovalV1(actionId, semanticInput, ctx,
        StoredApprovalRequestSchema.safeParse(record).data ?? null, home => isSameHome(home, ctx.serverIdentityId ?? ctx.serverId, ctx));
      if (!deliveredApproval) return { ok: false, errorCode: 'approval_stale', error: 'approval_stale', effectAttempted: false };
      ctx = { ...ctx, presentUserApproval: deliveredApproval };
      baseApprovalRouting = { required: false, flow: 'deferred', result: 'none' };
    }
    const unattendedPreparation = baseApprovalRouting.unattendedPresetPreparation;
    if (unattendedPreparation && unattendedPreparation.kind !== 'unattended_local_preset_preparation') {
      const code = unattendedPreparation.kind === 'stale_preparation_admission' ? 'approval_stale' : 'action_interactive_review_required';
      return { ok: false, errorCode: code, error: code, effectAttempted: false };
    }
    let invokeReviewedOperationChild: NonNullable<Awaited<ReturnType<NonNullable<ActionExecutorDeps['readApprovedOperation']>>>>['invokeReviewedChild'];
    let workflowApprovedOperationResolved: true | undefined = canReuseWorkflowStepApprovedOperation ? true : undefined;
    let workflowApprovedOperation: Awaited<ReturnType<NonNullable<ActionExecutorDeps['readApprovedOperation']>>> = retainedWorkflowApprovedOperation ?? null;
    // These effects can carry a Workflow's exact consent even when preparing
    // the Action itself requires no review. The Run owner admits the carry.
    const carriesWorkflowConsent = workflowRunId !== undefined
      && (actionId === ACTION_INVOKE_ACTION_ID_V1 || actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID
        // The person's own step or their "Never ask" answers the question, but the host may still run the step only as
        // the child that the Run's review names. Steps that ask nobody by themselves are spared the read.
        || !baseApprovalRouting.required && resolveBaseApprovalRouting(withoutStandingAnswersV1(ctx), reviewedBefore, { v: 1, actions: {} }).required);
    const workflowApprovalReader = !baseApprovalRouting.deciderRequirement && !childrenPreparation.requiredByPolicy
      && !canReuseWorkflowStepApprovedOperation ? deps.readApprovedOperation : undefined;
    if ((baseApprovalRouting.required || carriesWorkflowConsent) && workflowApprovalReader) {
      let approvedOperation: Awaited<ReturnType<NonNullable<ActionExecutorDeps['readApprovedOperation']>>> = null;
      try {
        approvedOperation = await workflowApprovalReader({ ...(workflowRunId ? { runId: workflowRunId } : {}),
          actionId, input: admittedInput, semanticInput, context: ctx,
          phase: existingAdmission ? 'dispatch' : 'prepare' });
        if (!ctx.signal?.aborted) {
          // Preparation can precede the durable admitting row that supplies the
          // exact child input. A null read is not a decision for dispatch.
          workflowApprovedOperationResolved = workflowRunId && approvedOperation ? true : undefined;
          workflowApprovedOperation = workflowRunId ? approvedOperation : null;
        }
      } catch {
        // Missing, revoked, unreadable or mode-inconsistent evidence follows
        // the ordinary approval hold, never a transported bypass.
      }
      if (ctx.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
      if (approvedOperation?.invokeReviewedChild) invokeReviewedOperationChild = approvedOperation.invokeReviewedChild;
      else if (approvedOperation) baseApprovalRouting = resolveBaseApprovalRouting(ctx, approvedOperation);
    }
    const dispatchParsed: CoreInvocation['parsed'] = parsed;
    const dispatchMessageAdmission: Extract<SessionMessageSendAdmission, { ok: true }> = sessionMessageSendAdmission;
    if (invokeReviewedOperationChild) return await invokeReviewedOperationChild(async issuedContext => {
      ctx = issuedContext;
      const reviewedOperation = readHostReviewedChildOperationV1(ctx, actionId, admittedInput);
      // The issuer admitted this exact child after demanded policy was prepared.
      // Saved-trigger consent has no admitted-policy marker and retains Require.
      admittedReviewedChild = isHostAdmittedReviewedChildPolicyV1(reviewedOperation, actionId, admittedInput) ? true : undefined;
      if (admittedReviewedChild) childReviewRequired = false;
      baseApprovalRouting = resolveBaseApprovalRouting(ctx, reviewedOperation);
      return await continueAdmittedAction(dispatchParsed, dispatchMessageAdmission);
    });
    return await continueAdmittedAction(dispatchParsed, dispatchMessageAdmission);

    // Resume after the existing admission read, without repeating domain
    // preparation or granting a stored consent object authority of its own.
    async function continueAdmittedAction(parsed: CoreInvocation['parsed'],
      sessionMessageSendAdmission: Extract<SessionMessageSendAdmission, { ok: true }>,
    ): Promise<ActionExecuteResult | PrivatePrepareResult> {
    async function createReviewedPromptFolder(): Promise<ActionExecuteResult | null> {
      if (!folderCreateInput) return null;
      if (!ctx.hostReviewedChild) return { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied' };
      const child = await ctx.hostReviewedChild.invoke({ action: 'artifact.folders.create', role: 'folder',
        input: projectNativeJsonValueForTransport(folderCreateInput) });
      if (!child.ok) return child;
      const mutation = ArtifactFolderMutationResultV1Schema.parse(child.result);
      if (mutation.status === 'updated') return null;
      const errorCode = mutation.status === 'conflict' ? 'version_mismatch' : 'artifact_organization_unavailable';
      return { ok: false, errorCode, error: errorCode };
    }
    if (inputRequired && isNativeSecretFillAction(actionId) && ctx.bypassApprovals) {
      return { ok: false, errorCode: 'confidential_choice_required', error: 'confidential_choice_required' };
    }
    const liveApprovalInput = requiresLiveApprovalInput(spec, admittedInput);
    let approvalRouting: ActionApprovalRoutingDecision = requiredDirectoryApproval && baseApprovalRouting.required
      ? { ...baseApprovalRouting, result: 'required' as const }
      : baseApprovalRouting;
    if (runFillOrigin && !options?.approvalReplay && !ctx.approvedActionReplay) approvalRouting = { required: true, flow: 'deferred', result: 'required' };
    if (actionId === WORKFLOW_RUN_INVOCATIONS_RETRY_ACTION_ID_V1 && approvalRouting.required
      && options?.approvalReplay !== true && !ctx.approvedActionReplay) {
      if (!deps.workflowAction?.checkRetryApproval) {
        return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
      }
      const failure = await deps.workflowAction.checkRetryApproval({
        actionId, input: WorkflowActionInputSchemasV1[actionId].parse(admittedInput), context: ctx,
      });
      if (failure) return failure;
    }
    // Nothing left to fix, nothing to ask about: the prompt form reads the same selection and sends nothing. Findings
    // nobody has decided keep the question, so a person can still accept them; its replay reads what is accepted then.
    // An unreadable Review keeps the ordinary question, whose replay reports the reason.
    // A generated Fix has no work until a finding is accepted. An explicit Apply can still ask about undecided findings.
    const skipIfNoAcceptedFindings = actionId === 'review.apply' && readRecord(parsed.data).skipIfNoAcceptedFindings === true;
    const unansweredByStart = actionId === 'review.apply' && !skipIfNoAcceptedFindings
      && !approvalRouting.required && ctx.actionCaller?.kind === 'workflowRun'
      ? resolveBaseApprovalRouting({ ...ctx, actionCaller: { ...ctx.actionCaller, stepSavedByOwner: undefined,
        authenticatedStarterPolicySurface: undefined } }) : approvalRouting;
    if (actionId === 'review.apply' && unansweredByStart.required
      && options?.approvalReplay !== true && !ctx.approvedActionReplay && !hasOwn(readRecord(parsed.data), 'text')) {
      const { sessionId: _sessionId, skipIfNoAcceptedFindings: _skipIfNoAcceptedFindings, ...apply } = readRecord(parsed.data);
      if (typeof apply.reviewId === 'string') {
        const input = { ...apply, destination: 'prompt' };
        const prepared = await dispatchReviewDispatch1({ actionId, deps, ctx, parsed: { ...parsed, data: input }, data: input, executeHostChild,
          workflowSessionScope: workflowSessionScope ?? null,
          beforeApplyQuestion: skipIfNoAcceptedFindings ? undefined : true }).catch(() => undefined);
        ctx.signal?.throwIfAborted();
        if (prepared?.ok && readRecord(prepared.result).status === 'unchanged') return prepared;
        if (prepared === null) approvalRouting = unansweredByStart;
      }
    }
    // Approval replay consumes consent already given; dispatch binds its live Browser route.
    if ((approvalRouting.required || approvalRouting.uiConfirmationRequired)
      && !existingAdmission && options?.approvalReplay !== true && isBrowserNavigationActionId(actionId)) {
      const refusal = deps.readBrowserNavigationRefusal?.({ actionId, input: admittedInput, context: ctx });
      if (refusal) return refusal;
    }
    // Continued executions already ran Before checks. In-flow confirmations carry their own review.
    const admitBeforeActionChecks = !approvalRouting.required && !approvalRouting.uiConfirmationRequired && !isApprovalAction
      && !options?.approvalReplay && !ctx.approvedActionReplay?.artifactId
      && !existingAdmission?.admittedExecutionContinued && !existingAdmission?.operationObserved;
    const checks = admitBeforeActionChecks ? automaticChecksFor(ctx, false) : undefined;
    const beforeActions = checks?.selected.filter(row => row.phase === 'before') ?? [];
    const pendingCheckConsent = checks?.consents.some(row => row.decision === 'pending') === true;
    const shouldRunBeforeChecks = beforeActions.length > 0 || pendingCheckConsent;
    const onlyNotifyBeforeAction = !pendingCheckConsent && beforeActions.every(row => row.mode === 'notify');
    if (actionId === DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1 && !existingAdmission
      && options?.approvalReplay !== true && !ctx.approvedActionReplay) {
      const prepared = await readDeploymentPreparation(deps, actionId, admittedInput, ctx, undefined, undefined,
        approvalRouting.required || approvalRouting.uiConfirmationRequired === true || confirmedReviewDigest !== undefined
          || shouldRunBeforeChecks && !onlyNotifyBeforeAction);
      if (ctx.readWorkflowVisitorVersionChoices) ctx = { ...ctx, readWorkflowVisitorVersionChoices: undefined };
      if (prepared) {
        if ('errorCode' in prepared) return prepared;
        if ('input' in prepared) {
          admittedInput = prepared.input;
          if (prepared.preview !== null) {
            deploymentReview = prepared.preview;
            // Keep the Home admission. The daemon signs the prepared approval input;
            // retaining its original envelope would carry the unprepared draft into replay.
            if (ctx.originalActionEnvelope) ctx = { ...ctx, originalActionEnvelope: undefined };
          }
        }
      }
    }
    // The one approval builder: an approval request, the native confirmation, and a review this host carries back.
    const prepareCurrentApproval = (forCarriedReview = false, forLiveConfirmation = false) => prepareApprovalRequest({
      deps,
      actionId,
      input: admittedInput,
      actionArgs: admittedInput,
      semanticInput,
      context: ctx,
      ...(childrenApprovalPreview === undefined ? {} : { hostReviewedContent: childrenApprovalPreview }),
      forCarriedReview,
      forLiveConfirmation,
      ...(forCarriedReview && actionId === ACTION_INVOKE_ACTION_ID_V1 ? { carriedContributedSecretInputPaths: secretInputPaths } : {}),
      ...(deploymentReview === undefined ? {} : { deploymentReview }),
      ...(preparedPluginInstallReview ? { preparedPluginInstallReview } : {}),
      ...(hostReviewedChildren ? { hostReviewedChildren } : {}),
      ...(requiredHandoffTargetApproval ? { handoffTargetReplacementApproval: requiredHandoffTargetApproval } : {}),
      ...(requiredDirectoryApproval ? { sessionCreationDirectoryApproval: requiredDirectoryApproval } : {}),
      teamArtifactCustody,
      executeCanonicalAction: (id, input, childContext) => childContext ? executeHostChild(id, input, childContext) : executeInvocation(id, input, ctx),
      ...(widgetSourceRead ? { widgetSurfaceRead: widgetSourceRead } : {}),
      ...(computerSelection ? { computerApprovalDisplay: computerSelection.approvalDisplay } : {}),
    });
    // A host without a presenter carries its exact review back to the person's initiating device, whose executor
    // presents it and binds the confirmation to it. Nothing is persisted; other callers keep only the refusal.
    const reviewRefusal = (review: Readonly<{ actionArgs: unknown; preview: unknown }> | null): ActionExecuteResult => ({
      ok: false, errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required',
      ...(baseApprovalRouting.profile || review ? { details: {
        ...(baseApprovalRouting.profile ? { approvalProfile: baseApprovalRouting.profile } : {}),
        ...(review ? { review: projectNativeJsonValueForTransport({ actionArgs: review.actionArgs ?? null, preview: review.preview ?? null }),
          reviewDigest: computeActionReviewDigestV1(actionId, review) } : {}),
      } } : {}) });
    const carriesOwnReview = approvalRouting.uiConfirmationRequired === true;
    const noConfirmationPresenter = !deps.presentUserActionConfirmation || ctx.interactivePresentation === 'unavailable';
    // Only carried-review confirmations require this comparison. Existing in-flow confirmations
    // already passed the input-bound consent owner and need no receiving-host review round trip.
    if (confirmedReviewDigest !== undefined) {
      // The person confirmed one exact review; changed consequences ask again with the fresh review.
      const review = await prepareCurrentApproval(true);
      if (!review) return { ok: false, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' };
      if ('ok' in review) return review;
      if (computeActionReviewDigestV1(actionId, review) !== confirmedReviewDigest) return reviewRefusal(review);
      if (actionId === 'machines.pools.delete' || actionId === LOCAL_HISTORY_ACTION.setCleanup) admittedInput = review.actionArgs;
      const serviceStartReview = readNativeServiceStartApproval(actionId, review.actionArgs, review.preview);
      if (serviceStartReview?.ok === false) return serviceStartReview;
      if (serviceStartReview?.ok) ctx = { ...ctx, nativeServiceStartApproval: serviceStartReview.review };
      const pluginInstallReview = actionId === 'plugins.install'
        ? readPluginInstallApprovalPendingReview(review.preview) : null;
      if (pluginInstallReview) ctx = { ...ctx, approvedActionReplay: {
        ...ctx.approvedActionReplay, pluginInstallReview,
      } };
      if (requiredHandoffTargetApproval) ctx = { ...ctx, handoffTargetReplacementApproval: requiredHandoffTargetApproval };
    }
    if ((approvalRouting.required || approvalRouting.uiConfirmationRequired) && !isApprovalAction
      && (!approvalRouting.deciderRequirement && ctx.interactivePresentation === 'unavailable'
        || carriesOwnReview && noConfirmationPresenter)) {
      if (!carriesOwnReview) return reviewRefusal(null);
      const review = await prepareCurrentApproval(true);
      if (review && 'ok' in review) return review;
      return reviewRefusal(review);
    }
    if (requiredDirectoryApproval && !approvalRouting.required) {
      // Target inspection proves which folder may be created; the shared
      // Action policy decides whether that reversible effect needs approval.
      // Carry the exact proof after admission without changing caller authority.
      ctx = { ...ctx, sessionCreationDirectoryApproval: requiredDirectoryApproval };
    }
    // Selection is not approval. Only after the incumbent approval policy has
    // admitted this effect (including a waiver/bypass) can its computer owner retain consent.
    if (computerSelection?.selectedTarget && !approvalRouting.required) ctx = { ...ctx, bypassApprovals: true };
    // From here on the share says that this policy admitted the step by it. A step that asks, or that something else admits, goes on without it.
    if (ctx.shareConsentGranted && (approvalRouting.required || ctx.bypassApprovals || computerSelection
      || spec.approvalPolicy?.shareConsent !== true)) ctx = { ...ctx, shareConsentGranted: undefined };
    const dispatchFacts: DispatchFacts = { dispatchedPluginSessionInputLocalId: null, executionRunStartDispatched: false };
    // The review projection consumes the classification already resolved here,
    // rather than reclassifying contextual effects from their declaration. Voice binds "*" to scope.
    const reviewClassification = options?.reviewOnly
      ? { safety: contextualSafety ?? readApprovalInputSafetyV1(spec, admittedInput, ctx) ?? spec.safety,
        ...(approvalRouting.askStored || (approvalRouting.required && ctx.surface === 'voice'
          && actionId === SCM_CHANGE_DISCARD_ACTION_ID_V1
          && (readRecord(input).file !== undefined || readRecord(input).scope !== undefined))
          ? { askStored: true as const } : {}) } : {};
    const sessionAllowedAction = approvalRouting.allowedInSession && hookableEffect && spec.sessionAllowedOutcome !== false
      ? existingAdmission ? existingAdmission.sessionAllowedAction : admitSessionAllowedActionHistory(ctx, admittedInput, history =>
        history.describeToolInput && ctx.approvalOrigin?.kind === 'transcript_tool_call'
          && ctx.approvalOrigin.sessionId === history.sessionId
          ? buildApprovalPreviewSummary(spec, originalToolInput, { sessionHistory: true }) : spec.title, deps.randomUUID)
      : undefined;
    parentOwnsSessionAllowHistory = sessionAllowedAction !== undefined;
    if (parentOwnsSessionAllowHistory) ctx = omitChildSessionAllowedActionHistory(ctx);
    const admittedSessionAllow = { ...(approvalRouting.allowedInSession ? { allowedInSession: true as const } : {}),
      ...(sessionAllowedAction ? { sessionAllowedAction } : {}),
      ...(approvalRouting.receiverApprovalRequired ? { receiverApprovalRequired: true as const } : {}) };
    const retainPreparedAdmission = (input: unknown, context: ActionExecutorContext): PreparedCoreAdmission => ({
      actionId, input, context,
      ...admittedSessionAllow,
      ...(reviewEngineAdmission ? { reviewEngineAdmission } : {}),
      ...(sessionReadSetFailures ? { sessionReadSetFailures } : {}),
      ...(contextualSafety ? { safety: contextualSafety } : {}),
      ...reviewClassification,
      ...(hostInternal ? { hostInternal: true } : {}),
      ...(options?.sameHome ? { sameHome: options.sameHome } : {}),
      ...(workflowSessionScope === undefined ? {} : { workflowSessionScope }),
      ...(approvalScope ? { approvalScope } : {}),
      ...(globalEnvironmentScope ? { globalEnvironmentScope } : {}),
      ...(creatorDeciderRequirement ? { creatorDeciderRequirement } : {}),
      ...(approvalSettings ? { approvalSettings } : {}),
      ...(!approvalRouting.required && !carriesOwnReview && !reviewAdmitted
        && 'readAdmittedEnvironment' in scopeAdmission && scopeAdmission.readAdmittedEnvironment
        ? { readAdmittedEnvironment: scopeAdmission.readAdmittedEnvironment } : {}),
      ...(discoverySettings && options?.dispatchImmediately ? { discoverySettings } : {}),
      ...('automationSubjects' in scopeAdmission && scopeAdmission.automationSubjects
        ? { automationSubjects: scopeAdmission.automationSubjects } : {}),
      ...(discussionParticipantLaunch ? { discussionParticipantLaunch } : {}),
      ...(memoryAdmission ? { memoryAdmission } : {}),
      ...(visualAdmission ? { visualAdmission } : {}),
      ...(widgetSourceRead ? { widgetSurfaceRead: widgetSourceRead } : {}),
      ...(memoryAdmission && options?.dispatchImmediately ? { memoryAdmissionAtExecution: true as const } : {}),
      ...(deploymentReview === undefined ? {} : { deploymentReview }),
      ...(preparedDeployConfirmation === undefined ? {} : { defaultDeployUiConfirmation: preparedDeployConfirmation }),
      ...(machineSetupPlacement && options?.dispatchImmediately ? { machineSetupPlacement } : {}),
      ...(workflowRunId && options?.approvalReplay !== true && workflowApprovedOperationResolved
        ? { workflowApprovedOperationResolved: true as const, workflowApprovedOperation } : {}),
      ...(hostReviewedChildren ? { hostReviewedChildren } : {}),
      ...(observePendingOperation ? { observePendingOperation } : {}),
      ...(childPolicies ? { hostReviewedChildPolicies: childPolicies } : {}),
      ...(admittedReviewedChild ? { admittedReviewedChild: true as const } : {}),
      ...(executeAdmittedAction ? { executeAdmittedAction } : {}),
      ...(prepareExecutionContext ? { prepareExecutionContext } : {}),
      ...(reviewAdmitted ? { reviewAdmitted: true as const } : {}),
      semanticInput,
      ...(legacyMetadataLabel ? { legacyMetadataLabel } : {}),
    });

    if (options?.prepareOnly && options.reviewOnly && actionId === WIDGET_GROUP_ADD_ACTION_ID_V1) {
      // Gallery reviews the same placement the Action would write. Reviewing never invokes the writer or grants approval.
      const reviewed = await executeWidgetInstanceActionV1(deps, actionId, admittedInput, ctx, widgetSourceRead, true);
      if (!reviewed.ok) return reviewed;
    }

    if (options?.prepareOnly && options.reviewOnly && !isApprovalAction && approvalRouting.required) {
      // This is a review projection, not an admitted effect. Its ordinary run
      // must still enter the incumbent approval owner; it grants no bypass.
      const reviewInput = projectNativeJsonValueForTransport(admittedInput);
      const reviewContext = creatorDeciderRequirement ? { ...ctx, approvalDeciderRequirement: creatorDeciderRequirement } : ctx;
      return ready({ actionId, input: reviewInput, context: reviewContext, ...reviewClassification,
        ...(legacyMetadataLabel ? { legacyMetadataLabel } : {}) },
      () => executeCoreTerminal(actionId, reviewInput, reviewContext, true, legacyMetadataLabel,
        undefined, false, undefined, false, undefined, hostInternal));
    }

    // The coordinator records the admitting invocation between prepare and run.
    // Until then an absent row cannot distinguish missing consent from an exact reviewed step.
    if (options?.prepareOnly && !options.resolveWorkflowApproval && approvalRouting.required && !isApprovalAction
      && workflowRunId && ctx.actionCaller?.kind === 'workflowRun' && ctx.executionRunWorkflowRunId === workflowRunId
      && !workflowApprovedOperationResolved && workflowApprovalReader) {
      return ready(retainPreparedAdmission(admittedInput, ctx));
    }

    try {
      if (admitBeforeActionChecks) {
        if (shouldRunBeforeChecks) {
          if (options?.prepareOnly) return ready(retainPreparedAdmission(admittedInput, ctx),
            () => executeCoreTerminal(actionId, admittedInput, ctx, true, legacyMetadataLabel,
              retainPreparedAdmission(admittedInput, ctx)));
          if (onlyNotifyBeforeAction) {
            const started = await deps.actionAutomations?.start?.({ selected: beforeActions,
              actionId, input: admittedInput, context: ctx });
            if (started?.notices.length && ctx.actionAutomationAdmission && deps.actionAutomations) {
              const continuation = { actionId: ctx.actionAutomationAdmission.actionId,
                context: ctx, selection: ctx.actionAutomationAdmission.selection,
                notices: started.notices };
              ctx = { ...ctx, actionAutomationAdmission: ctx.actionAutomationAdmission.continue(continuation)
                ?? createActionAutomationInvocationV1({ ...continuation, port: deps.actionAutomations }) };
            }
          } else {
            const prepared = await prepareCurrentApproval();
            if (!prepared) return { ok: false, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' };
            if ('ok' in prepared) return prepared;
            const retainsAutomaticInvocation = liveApprovalInput
              || spec.approvalResultCustody === 'live_only' || retainHostOperationApproval || !!baseApprovalRouting.liveSideChatUiRoute;
            const created = await createActionApprovalRequest({ actionId, input: admittedInput,
              actionArgs: prepared.actionArgs, preview: prepared.preview, context: ctx, sharedRequesterRequest, hostChild: hostInternal,
              onEffectDispatch: options?.onEffectDispatch,
              humanApprovalRequired: false, approval: { flow: retainsAutomaticInvocation ? 'blocking' : 'deferred', result: baseApprovalRouting.result },
              approvalScope, globalEnvironmentScope });
            if (!created.ok) return created;
            // Mount the incumbent pending card before a recorded Run can hold
            // this invocation, so Checking and Cancel stay reachable.
            const pendingDecision = retainsAutomaticInvocation && deps.approvalsWaitForDecision
              ? deps.approvalsWaitForDecision({ artifactId: created.artifactId,
                request: created.request, serverId: normalizeId(ctx.serverId) || null,
                ...(ctx.signal ? { signal: ctx.signal } : {}) }) : undefined;
            // The checks can settle without another decision; the observer's
            // rejection is still consumed if that branch no longer awaits it.
            void pendingDecision?.catch(() => undefined);
            const waitingChecks = created.request.status === 'open'
              && created.request.automaticChecks?.phase === 'checking'
              && created.request.automaticChecks.runs.length > 0;
            const tracksOperationApprovalHold = waitingChecks || Boolean(pendingDecision && created.request.status === 'open');
            if (tracksOperationApprovalHold) {
              ctx.operationOwnerUpdate?.update({ progress: { phase: 'waiting_for_approval', label: 'Waiting for approval',
                approval: { kind: 'approval_request_created', artifactId: created.artifactId, actionId } } });
              if (!pendingDecision && waitingChecks && ctx.operationAcceptance?.actionId === actionId) {
                ctx.operationAcceptance.accept({ kind: 'approval_request_created', artifactId: created.artifactId, actionId });
              }
            }
            let automaticRequest: ApprovalRequest;
            let automaticContext = ctx;
            try {
              const continued = await automaticApproval.resume(created.artifactId, created.request, ctx);
              if ('ok' in continued) return continued;
              if (continued.kind === 'refused') return continued.failure;
              automaticRequest = continued.request;
              if (continued.kind === 'pending') {
                if (!pendingDecision) return { ok: true,
                  result: { kind: 'approval_request_created', artifactId: created.artifactId, actionId } };
                if (continued.request.executionOriginV1.surface === 'voice'
                  && continued.request.status === 'open' && continued.request.automaticChecks?.phase === 'override') {
                  deps.approvalsNotifyBlockingPending?.({ artifactId: created.artifactId,
                    request: continued.request, serverId: normalizeId(ctx.serverId) || null,
                    ...(ctx.signal ? { signal: ctx.signal } : {}) });
                }
                const decision = await pendingDecision;
                if (decision.decision !== 'approve') {
                  const errorCode = decision.decision === 'reject' ? 'approval_rejected' : 'approval_canceled';
                  return { ok: false, errorCode, error: errorCode };
                }
                const recorded = buildActionExecuteResultFromRecordedApprovalExecution(decision.request);
                if (recorded) return recorded;
                automaticRequest = decision.request;
                if (decision.decisionAuthority === 'present_user') automaticContext = { ...ctx, authority: 'present_user' };
              }
            } finally {
              if (tracksOperationApprovalHold) ctx.operationOwnerUpdate?.update({ progress: {} });
            }
            if (tracksOperationApprovalHold) ctx.onActionApprovalAccepted?.(created.artifactId);
            const executed = await executeApprovedActionForRequest({ artifactId: created.artifactId,
              request: automaticRequest, artifactServerId: normalizeId(ctx.serverId) || null, ctx: automaticContext,
              continuesLiveWorkflow: true,
              ...(retainsAutomaticInvocation ? { liveOnlyActionArgs: admittedInput } : {}),
              retainedSideChatUiRoute: baseApprovalRouting.liveSideChatUiRoute,
              ...(ctx.widgetAreaContext ? { retainedWidgetAreaContext: ctx.widgetAreaContext } : {}),
              ...(ctx.publicProfilePreparedAction ? { retainedPublicProfileAction: ctx.publicProfilePreparedAction } : {}),
              ...(ctx.publicProfilePreviewResult ? { retainedPublicProfilePreview: ctx.publicProfilePreviewResult } : {}) });
            return executed.ok ? executed.exec : executed;
          }
        }
      }
      if ((approvalRouting.required || approvalRouting.uiConfirmationRequired) && !isApprovalAction) {
        // A person is asked to approve only an add whose inputs this host's input owner already admits.
        if (widgetAdd && !existingAdmission && widgetTarget && deps.widgetInputs) {
          const refusal = await admitWidgetInstanceConfigurationV1(deps,
            { surface: widgetTarget, instanceId: widgetAdd.instance.id }, widgetAdd.instance, ctx,
            widgetAddGroupBindings, undefined, widgetSourceRead);
          if (refusal && !isWidgetAdmissionUndecidableHereV1(refusal)) return refusal;
        }
        // Project runs find their Machine only after this question: the person's one yes also covers those reads.
        if (approvalRouting.uiConfirmationRequired && deps.presentUserActionConfirmation && !isFileEditorMutationActionId(actionId)) {
          const confirmedContext = { ...ctx, presentUserConfirmation: { actionId } };
          const confirm = deps.presentUserActionConfirmation;
          return ready({ actionId, input: admittedInput, context: ctx,
            ...(legacyMetadataLabel ? { legacyMetadataLabel } : {}),
          }, async () => {
            if (ctx.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
            const forLiveConfirmation = ctx.surface === 'ui' && resolveHostStampedAuthority(ctx) === 'present_user';
            const initialReview = await prepareCurrentApproval(false, forLiveConfirmation);
            if (!initialReview) {
              const errorCode = ctx.signal?.aborted ? 'cancelled' : 'approval_context_unavailable';
              return classifyExecutionRunStartPreDispatchFailure(actionId, { ok: false, errorCode, error: errorCode });
            }
            let policyReview = initialReview;
            const recovering = 'ok' in initialReview && !initialReview.ok && initialReview.errorCode === ACCOUNT_ERASURE_REVIEW_UNAVAILABLE_CODE;
            if (recovering) {
              const confirmed = await confirm({
                actionId, input: admittedInput, context: ctx,
                reviewRecovery: {
                  failure: initialReview,
                  retry: async () => {
                    const retried = await prepareCurrentApproval() ?? initialReview;
                    // Deleting an Account always has its question, so a retry never ends as already done.
                    policyReview = 'ok' in retried && retried.ok ? initialReview : retried;
                    return policyReview;
                  },
                },
              });
              if (ctx.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
              if (!confirmed) return { ok: false, errorCode: 'approval_canceled', error: 'approval_canceled' };
            }
            // A host cannot confirm while its required review is still unread.
            if ('ok' in policyReview) return policyReview;
            const confirmationInput = policyReview.actionArgs;
            const serviceStartReview = readNativeServiceStartApproval(actionId, confirmationInput, policyReview.preview);
            if (serviceStartReview?.ok === false) return serviceStartReview;
            const pluginInstallReview = actionId === 'plugins.install'
              ? readPluginInstallApprovalPendingReview(policyReview.preview) : null;
            const confirmed = recovering || await confirm({ actionId, input: confirmationInput, context: ctx, preview: policyReview.preview,
              ...(nativeConfirmationSubject === undefined ? {} : { nativeConfirmationSubject }) });
            if (ctx.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
            if (!confirmed) return { ok: false, errorCode: 'approval_canceled', error: 'approval_canceled' };
            // Review projections omit live-only operands. Keep execution on
            // the admitted invocation, just as blocking approvals do.
            const executionInput = liveApprovalInput || policyReview.liveQuestionAnswer ? admittedInput
              : policyReview.confirmedSetupInput ?? confirmationInput;
            const erasureConsent = actionId === ACCOUNT_DELETE_ACTION_ID_V1
              ? readConfirmedAccountErasureConsentV1(policyReview.preview) : undefined;
            const requesterDisclosure = readConfirmedRequesterDisclosureV1(policyReview.preview);
            const workflowRunUpdateRevision = readWorkflowRunUpdateApprovalRevision(actionId, policyReview.preview);
            const executionContext = { ...confirmedContext,
              presentUserConfirmation: {
                actionId,
                ...(erasureConsent?.accountErasureStoreCancellationReviewed ? { accountErasureStoreCancellationReviewed: true as const } : {}),
                ...(requesterDisclosure ? { requesterDisclosure } : {}),
              },
              ...(erasureConsent ? { accountErasureConsent: erasureConsent } : {}),
              ...(serviceStartReview?.ok ? { nativeServiceStartApproval: serviceStartReview.review } : {}),
              ...(pluginInstallReview ? { approvedActionReplay: { pluginInstallReview } } : {}),
              ...(workflowRunUpdateRevision ? { approvedActionReplay: { workflowRunUpdateRevision } } : {}),
              ...(requiredHandoffTargetApproval ? { handoffTargetReplacementApproval: requiredHandoffTargetApproval } : {}),
              ...(requiredDirectoryApproval ? { sessionCreationDirectoryApproval: requiredDirectoryApproval } : {}),
              ...(ctx.actionRequestId ? {
                presentUserApproval: recordPresentUserApprovalV1({ actionId, input: executionInput,
                  requestId: ctx.actionRequestId, requestSurface: ctx.surface,
                  reviewDigest: computeActionReviewDigestV1(actionId, policyReview),
                  ...(ctx.runtimeAccountId ? { decidingAccountId: ctx.runtimeAccountId } : {}) }),
              } : {}) };
            // Native confirmation and prepared dispatch retain the same admitted facts.
            // Re-entering as fresh caller input would discard resolved consequences and choices.
            const reviewedAdmission = { ...retainPreparedAdmission(executionInput, executionContext), reviewAdmitted: true as const };
            return await executeCoreTerminal(actionId, discussionParticipantLaunch ? parsed.data : executionInput,
              executionContext, true, legacyMetadataLabel, reviewedAdmission);
          });
        }
        // A product review cannot fall through to an agent-approval Artifact
        // when this invocation has no mounted UI presenter.
        if (!approvalRouting.required) return { ok: false,
          errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required' };
        if (approvalRouting.sessionConfirmation) {
          const confirmation = await deps.sessionActionConfirmation?.({
            actionId,
            input: admittedInput,
            context: ctx,
            ...approvalRouting.sessionConfirmation,
          });
          if (confirmation) {
            if (confirmation.decision !== 'approve') {
              const errorCode = confirmation.decision === 'reject' ? 'approval_rejected' : 'approval_canceled';
              return { ok: false, errorCode, error: errorCode };
            }
            const admission: PreparedCoreAdmission = {
              actionId,
              input: discussionParticipantLaunch ? parsed.data : admittedInput,
              context: { ...ctx, bypassApprovals: true },
              ...(legacyMetadataLabel ? { legacyMetadataLabel } : {}),
            };
            const continueConfirmedAction = async (): Promise<ActionExecuteResult> => {
              if (ctx.signal?.aborted || !await confirmation.isCurrent()) {
                return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
              }
              // Re-enter current authority/enablement and domain admission with
              // the original bound subject, rather than using a prepared bypass.
              return await executeCoreTerminal(
                actionId, admission.input, admission.context, true, legacyMetadataLabel,
              );
            };
            return options?.prepareOnly
              ? ready(admission, continueConfirmedAction)
              : await continueConfirmedAction();
          }
        }
        if (ctx.refuseOnApprovalRequired === true && spec.safety === 'safe') {
          return {
            ok: false,
            errorCode: 'approval_required',
            error: 'approval_required',
            effectAttempted: false,
          };
        }
        if (!deps.approvalsCreate) {
          return classifyExecutionRunStartPreDispatchFailure(actionId,
            createApprovalNotSupportedFailureV1(APPROVAL_NOT_SUPPORTED_REASONS_V1.requestCreationUnavailable));
        }
        // Supported unsigned proposals capture the delivery owner's target
        // before durable approval takes custody. Unsupported approval stops
        // before attempting Account-private SOURCE placement reads.
        if (!ctx.externalActionExecutionAuthorization
          && (actionId === 'projects.prepare' || actionId === 'projects.script.run' || actionId === 'projects.compute.exec')) {
          const target = await resolveProjectActionMachineV1({ actionId, input: admittedInput, context: ctx,
            executeCanonicalAction: (id, input) => executeInvocation(id, input, ctx),
            createRequestKey: () => bytesToHex(randomBytes(16)),
            ...(ctx.serverIdentityId ? { homeId: ctx.serverIdentityId } : {}) });
          if (!target.ok) return target;
          ctx = {
            ...ctx,
            executionRunTargetMachineId: target.machineId,
            admittedProjectActionPlacement: { actionId, machineId: target.machineId },
          };
        }
        const secretFillVerification = actionId === BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1
          ? SessionInputCausalPermissionAuthorityV1Schema.safeParse(ctx.causalPermissionAuthority).data?.reviewVerification
          : undefined;
        if (secretFillVerification) {
          const fill = BrowserAutomationSecretFillRequestV1Schema.parse(admittedInput);
          if (!matchesAdmittedReviewVerificationAction(secretFillVerification, actionId, fill)) {
            return { ok: false, errorCode: 'permission_exceeds_ceiling', error: 'permission_exceeds_ceiling' };
          }
          if (!deps.approvalsWaitForDecision || !deps.approvalsUpdate) {
            return createApprovalNotSupportedFailureV1(APPROVAL_NOT_SUPPORTED_REASONS_V1.continuationUnavailable);
          }
          const target = await deps.readBrowserCredentialTarget?.(
            { machineId: fill.machineId, browserSessionId: fill.browserSessionId, viewId: fill.viewId }, fill.field.locator);
          if (!target) return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
          // Only a proven document and field can name a reusable approval.
          if (target.origin !== fill.origin || target.tabId !== fill.tabId || target.frameId !== fill.frameId
            || target.documentId !== fill.documentId || target.navigationGeneration !== fill.navigationGeneration
            || target.field.fieldId !== fill.field.fieldId || target.field.focusId !== fill.field.focusId) {
            return { ok: false, errorCode: 'target_changed', error: 'target_changed' };
          }
        }
        // The Artifact owner rejoins an earlier Browser Ask before taking another page snapshot.
        // Confidential custody requires its value-free preview even in the proposed Artifact.
        const prepareBrowserReview = approvalRouting.flow === 'deferred' && !retainHostOperationApproval
          && actionId !== BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1
          && ctx.actionCaller?.kind === 'session' && resolveHostStampedAuthority(ctx) === 'account_automation'
          && !sharedRequesterRequest && !ctx.externalActionCredential && !ctx.externalActionExecutionAuthorization
          && ACTION_ID_FAMILIES_V1.browser_automation.some(id => id === actionId);
        const preparedApproval = prepareBrowserReview
          ? { actionArgs: admittedInput, preview: null } : await prepareCurrentApproval();
        if (!preparedApproval) {
          const errorCode = ctx.signal?.aborted ? 'cancelled' : 'approval_context_unavailable';
          return classifyExecutionRunStartPreDispatchFailure(actionId, {
            ok: false,
            errorCode,
            error: errorCode,
          });
        }
        if ('ok' in preparedApproval) return preparedApproval;
        const { preview } = preparedApproval;
        const created = await createActionApprovalRequest({ actionId, input: admittedInput,
          actionArgs: preparedApproval.actionArgs, preview: ctx.requesterAppSessionAccess || requesterAppStartsReviewers
            ? { ...readRecord(preview), ...(ctx.requesterAppSessionAccess ? { requesterAppSessionAccess: true } : {}),
              ...(requesterAppStartsReviewers ? { requesterAppStartsReviewers: true } : {}) } : preview,
          context: ctx, hostChild: hostInternal,
          ...(prepareBrowserReview ? { prepareBrowserReview: prepareCurrentApproval } : {}),
          onEffectDispatch: options?.onEffectDispatch,
          deciderRequirement: approvalRouting.deciderRequirement,
          ...(baseApprovalRouting.approvalProfileSource ? { approvalProfileSource: baseApprovalRouting.approvalProfileSource } : {}),
          approval: { flow: approvalRouting.flow, result: approvalRouting.result,
            ...(baseApprovalRouting.profile ? { profile: baseApprovalRouting.profile } : {}) }, sharedRequesterRequest,
          ...(discussionDraftReviewRequired ? { discussionDraftReview: true } : {}),
          ...(requiredDirectoryApproval ? { sessionCreationDirectoryApproval: requiredDirectoryApproval } : {}),
          ...(requiredHandoffTargetApproval ? { handoffTargetReplacementApproval: requiredHandoffTargetApproval } : {}),
          approvalScope, globalEnvironmentScope,
        });
        if (!created.ok) {
          // A verified terminal answer can reach approval while its Session profile is unreadable.
          // Keep the approval context retryable when the participant allows direct answers.
          if (discussionAnswerNeedsProfileReview && discussionPolicy?.ok && discussionPolicy.exactPersonDiscussionAnswer
            && !discussionDraftReviewRequired && created.errorCode === 'approval_requester_unavailable'
            && created.failureCause?.phase === 'approval.origin.requester_confirmation') return approvalContextUnavailable();
          return created;
        }
        const { request, artifactId } = created;
        if (secretFillVerification) {
          // The person applies the private choice. The tester waits for the recorded result.
          return await awaitBlockingApproval({ artifactId, request, actionId, ctx, recordedExecutionOnly: true });
        }
        // Retained native reads keep exact-daemon/deferred replay, but their
        // original host still owns its interest until that recorded result.
        // Creation matched the immutable subject before a successor can wait.
        const retainedPluginPublication = readPluginPublicationApprovalSubject(request) !== null;
        if (approvalRouting.flow === 'blocking' || retainHostOperationApproval) {
          const continued = await awaitBlockingApproval({ artifactId, request, actionId, ctx,
            retainHostOperationApproval, hostApprovalLifetime, retainedPluginPublication });
          if (!('kind' in continued)) return continued;
          const { request: approvedRequest, context: continuationContext, tokenExecution } = continued;
          const effectiveServerId = normalizeId(ctx.serverId) || null;

          // Retain the exact invocation for private input or an explicitly
          // blocking show-once result; detached replay has no result recipient.
          const liveOnlyCustody = liveApprovalInput
            || spec.approvalResultCustody === 'live_only'
            ? { liveOnlyActionArgs: admittedInput }
            : {};
          // The signed invocation resumes as itself: its admitted context, one-use
          // reader and signal continue under the blocking claim and settlement.
          const workflowRunUpdateRevision = readWorkflowRunUpdateApprovalRevision(actionId, approvedRequest.preview);
          const retainedSigned = retainsSignedInvocation && approvalRouting.flow === 'blocking' ? { retainedExecution: () =>
            executeCoreTerminal(actionId, admittedInput, { ...ctx, bypassApprovals: true,
              ...(actionId === WORKFLOW_RUN_UPDATE_ACTION_ID_V1 ? { approvedActionReplay: { artifactId,
                ...(workflowRunUpdateRevision ? { workflowRunUpdateRevision } : {}),
              } } : {}),
            }, true, legacyMetadataLabel, undefined, true) } : {};
          const retainedFieldIntent = spec.approvalPolicy?.retainUiFieldIntent === true && ctx.surface === 'ui'
            && (!ctx.actionCaller || ctx.actionCaller.kind === 'host') && ctx.isPluginSettingsIntentCurrent
            ? { retainedPluginSettingsIntent: ctx.isPluginSettingsIntentCurrent } : {};
          if (options?.prepareOnly) {
            const approvedInput = resolveApprovalRequestExecutionInput(approvedRequest);
            if (!approvedInput.ok) { await tokenExecution?.dispose(); return approvedInput; }
            const approvedAdmission: PreparedCoreAdmission = {
              actionId,
              input: liveApprovalInput
                ? admittedInput
                : approvedInput.input,
              context: {},
            };
            return ready(approvedAdmission, async () => {
              const executed = await executeApprovedActionForRequest({
                artifactId,
                request: approvedRequest,
                artifactServerId: effectiveServerId,
                ctx: continuationContext,
                retainedPluginPublication,
                retainedSideChatUiRoute: approvalRouting.liveSideChatUiRoute,
                ...liveOnlyCustody,
                ...(ctx.widgetAreaContext ? { retainedWidgetAreaContext: ctx.widgetAreaContext } : {}),
                ...(ctx.publicProfilePreparedAction ? { retainedPublicProfileAction: ctx.publicProfilePreparedAction } : {}),
                ...(ctx.publicProfilePreviewResult ? { retainedPublicProfilePreview: ctx.publicProfilePreviewResult } : {}),
                ...(tokenExecution ? { tokenExecution } : {}),
                ...retainedFieldIntent,
                ...retainedSigned,
              }).finally(() => tokenExecution?.dispose());
              return executed.ok ? projectApprovalInvocationResult(actionId, executed.exec, ctx, admittedInput) : executed;
            });
          }

          const executed = await executeApprovedActionForRequest({
            artifactId,
            request: approvedRequest,
            artifactServerId: effectiveServerId,
            ctx: continuationContext,
            retainedPluginPublication,
            retainedSideChatUiRoute: approvalRouting.liveSideChatUiRoute,
            ...liveOnlyCustody,
            ...(ctx.widgetAreaContext ? { retainedWidgetAreaContext: ctx.widgetAreaContext } : {}),
            ...(ctx.publicProfilePreparedAction ? { retainedPublicProfileAction: ctx.publicProfilePreparedAction } : {}),
            ...(ctx.publicProfilePreviewResult ? { retainedPublicProfilePreview: ctx.publicProfilePreviewResult } : {}),
            ...(tokenExecution ? { tokenExecution } : {}),
            ...retainedFieldIntent,
            ...retainedSigned,
          }).finally(() => tokenExecution?.dispose());
          return executed.ok ? projectApprovalInvocationResult(actionId, executed.exec, ctx, admittedInput) : executed;
        }
        if (isDeferredSessionBrowserApproval(request)) {
          const recorded = buildActionExecuteResultFromRecordedApprovalExecution(request);
          if (recorded) return recorded;
          if (request.status === 'rejected') return { ok: false, errorCode: 'approval_rejected', error: 'approval_rejected' };
          if (request.status === 'canceled') return { ok: false, errorCode: 'approval_canceled', error: 'approval_canceled' };
        }
        const accountErasure = AccountErasureReviewV1Schema.safeParse(readRecord(preparedApproval.preview).accountErasure);
        return {
          ok: true,
          result: {
            kind: 'approval_request_created',
            artifactId,
            actionId,
            ...(accountErasure.success ? { accountErasure: accountErasure.data } : {}),
            ...(baseApprovalRouting.profile ? { approvalProfile: baseApprovalRouting.profile } : {}),
          },
        };
      }

      // Pass-up is a manager disposition: without the host-validated Session
      // question origin it is refused, never delegated (identity proof, not a floor).
      // Giving a question away and taking it back are the present person's alone.
      const questionDisposition = actionId === 'session.user_action.answer' ? readRecord(admittedInput).disposition : undefined;
      if (questionDisposition !== undefined
        && (questionDisposition !== 'pass_up' || !hasSessionQuestionAnswerOrigin(actionId, ctx)) && resolveHostStampedAuthority(ctx) !== 'present_user') {
        return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
      }

      // Another Account's consent through a shared persona never runs this
      // Account's person-class Action (rule R2); only its own person or waiver does.
      if (isSharedRequesterActionV1(ctx) && requiresPresentUserExecutionAuthorityForActionInputV1(spec, admittedInput)
        && resolveHostStampedAuthority(ctx) !== 'present_user' && !hasSessionQuestionAnswerOrigin(actionId, ctx)) {
        return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
      }

      // Prepared invocations capture the admitted operand before they re-enter.
      // Keep the private child proof aligned before either ready path captures it.
      ctx = retainHostReviewedChildAdmissionV1(ctx, actionId, parsed.data, admittedInput) ?? ctx;
      if (!sessionReadSet && sessionTarget && ctx.sessionTargetsV1 && !ctx.sessionTargetsV1.operands && !options?.sessionTargetLeaf) {
        const snapshot = ctx.sessionTargetsV1;
        const { actionAutomationAdmission: _groupAutomationAdmission,
          prepareAdmittedExecutionOrigin: _groupExecutionOrigin, onSessionTargetResult: _groupTargetResult,
          onSessionTargetStart: groupTargetStart, ...materialContext } = ctx;
        const runTargets = async (): Promise<ActionExecuteResult> => {
          const parentRequestId = ctx.actionRequestId ?? bytesToHex(randomBytes(16));
          const results = await runActionSessionFanout({ actionId, targets: snapshot.targets, context: snapshot.selector ? ctx : materialContext, deps,
            execute: async (target, position, machineId) => {
              // The group already admitted Account authority, the credential's
              // Action ceiling and enablement. Each new target retains its own
              // credential-target, caller-scope and domain admission.
              if (ctx.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
              const actionRequestId = snapshot.targets.length === 1 ? parentRequestId
                : deriveActionChildRequestIdV1({ parentRequestId, parentActionId: actionId, childActionId: actionId, position });
              if (snapshot.selector) groupTargetStart?.({ actionId, target, requestId: actionRequestId, accountId: ctx.runtimeAccountId });
              const childInput = replaceActionSessionTargetField(readRecord(admittedInput), snapshot.field, target.sessionId);
              const setsConnectedService = actionId === SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1;
              return executeCoreTerminal(actionId,
                setsConnectedService ? { ...childInput, serverId: target.serverId, ...(machineId ? { machineId } : {}) } : childInput,
                { ...materialContext, serverId: target.serverId, actionRequestId,
                  // A reviewed/resolved host leaf remains this exact Session
                  // through fresh transport reads, including durable replay.
                  ...(actionId === 'action.invoke' ? {} : { expectedSessionAddress: target }),
                  ...(machineId ? { expectedSessionMachineId: machineId } : {}),
                  sessionTargetsV1: actionId === 'action.invoke' && sessionTarget.cardinality === 'one'
                    ? snapshot : { ...snapshot, targets: [target], selector: false },
                  // Dispatch wrappers delegate their target's approval policy;
                  // resolving a Session operand does not admit that policy.
                  bypassApprovals: delegatesApprovalClassificationToResolvedAction(actionId)
                    ? materialContext.bypassApprovals : true }, true,
                legacyMetadataLabel, undefined, options?.approvalReplay === true, undefined, true, undefined, hostInternal);
            } });
          return snapshot.selector
            ? { ok: true, result: { kind: 'fanout', results } }
            : results[0].result;
        };
        return options?.prepareOnly
          ? ready({ actionId, input: admittedInput, context: ctx, ...reviewClassification,
            ...(admittedReviewedChild ? { admittedReviewedChild: true as const } : {}) }, runTargets)
          : await runTargets();
      }

      if (options?.prepareOnly) {
        return ready(retainPreparedAdmission(admittedInput, ctx));
      }

      // Preparation may identify an existing invocation, but observing it is
      // dispatched only after the same policy/approval admission as Deploy.
      if (observePendingOperation) {
        return await observePendingOperation(ctx);
      }

      if (prepareExecutionContext) ctx = await prepareExecutionContext(ctx);
      ctx = withHostReviewedChildAction(ctx);
      const projectSetup = actionId === PROJECT_SETUP_SET_ACTION_ID_V1
        ? admittedInput as AdmittedActionInputById[typeof PROJECT_SETUP_SET_ACTION_ID_V1] : undefined;
      if (projectSetup) ctx = { ...ctx, projectSetupSetRootInput: projectSetup };
      if (actionId === PROJECT_SOURCE_SETUP_REQUIREMENTS_ACTION_ID_V1) ctx = { ...ctx, artifactReadOnly: true };
      const retainedChildPort = existingAdmission?.context.hostReviewedChild ?? ctx.hostReviewedChild;
      const retainedChildParent = readHostAdmittedReviewedParentV1(retainedChildPort);
      const starter = actionId === PROJECT_STARTER_CREATE_ACTION_ID_V1
        ? ProjectStarterCreateInputV1Schema.safeParse(admittedInput).data : undefined;
      // Admitted nested children retain their original sibling plan. A new
      // root carries reviewed authority only after its exact person approval.
      // An admitted Start lists its own Project files steps.
      const listsOwnSteps = actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && hostReviewedChildren !== undefined;
      ctx = { ...ctx, hostReviewedChild: retainedChildParent
        && (admittedReviewedChild && !listsOwnSteps || retainedChildParent.actionId === actionId
          && sameStrictJsonValue(retainedChildParent.input, admittedInput)) ? retainedChildPort
        : hostReviewedChildren || reviewAdmitted ? createHostReviewedChildPortV1({ actionId,
          input: admittedInput, context: ctx, ...(hostReviewedChildren ? { plan: hostReviewedChildren } : {}),
          ...(childPolicies ? { policies: childPolicies } : {}),
          ...(reviewAdmitted || admittedReviewedChild ? { reviewAdmitted: true as const } : {}),
          ...(ctx.approvedActionReplay?.personDecision ? { personDecision: true as const } : {}),
          ...(admittedReviewedChild && ctx.hostReviewedChild ? { originalPort: ctx.hostReviewedChild } : {}),
          execute: (childInput, childContext, childActionId) => {
            if (starter) childContext = projectStarterChildContext(starter, childActionId, childInput, childContext);
            if (isReviewApplySessionMessageEffectV1(actionId, childActionId)) {
              childContext = { ...childContext, retainReviewSessionMessageForRetry: true,
                ...(readRecord(admittedInput).roundOrdinal !== undefined
                  ? { reviewCorrectionMessageIdempotencyKey: childContext.actionRequestId ?? undefined } : {}) };
            }
            if (projectSetup && childActionId === PROJECT_SETUP_SET_CHILD_ACTION_IDS_V1.inspect) {
              childContext = { ...childContext, externalActionTarget: { kind: 'machine', machineId: projectSetup.workspace.machineId } };
            }
            return executeHostChild(childActionId, childInput, childContext);
          } })
          : admittedReviewedChild ? ctx.hostReviewedChild : undefined };
      const dispatchAdmission: PreparedCoreAdmission = {
        // Continuations and operations consume every fact already admitted by this owner.
        ...existingAdmission,
        actionId, input: admittedInput, context: ctx,
        allowedInSession: approvalRouting.allowedInSession,
        sessionAllowedAction,
        ...(reviewEngineAdmission ? { reviewEngineAdmission } : {}),
        ...(sessionReadSetFailures ? { sessionReadSetFailures } : {}),
        ...(contextualSafety ? { safety: contextualSafety } : {}),
        ...reviewClassification,
        ...(existingAdmission?.operationObserved ? { operationObserved: true as const } : {}),
        ...(existingAdmission?.admittedExecutionContinued ? { admittedExecutionContinued: true as const } : {}),
        ...(workflowSessionScope === undefined ? {} : { workflowSessionScope }),
        ...(hostInternal ? { hostInternal: true } : {}),
        ...(approvalScope ? { approvalScope } : {}),
        ...(globalEnvironmentScope ? { globalEnvironmentScope } : {}),
        ...(discussionParticipantLaunch ? { discussionParticipantLaunch } : {}),
        ...(memoryAdmission ? { memoryAdmission } : {}),
        ...(visualAdmission ? { visualAdmission } : {}),
        ...(widgetSourceRead ? { widgetSurfaceRead: widgetSourceRead } : {}),
        ...(memoryAdmission ? { memoryAdmissionAtExecution: true as const } : {}),
        ...(deploymentReview === undefined ? {} : { deploymentReview }),
        ...(preparedDeployConfirmation === undefined ? {} : { defaultDeployUiConfirmation: preparedDeployConfirmation }),
        ...(machineSetupPlacement ? { machineSetupPlacement } : {}),
        ...(hostReviewedChildren ? { hostReviewedChildren } : {}),
        ...(childPolicies ? { hostReviewedChildPolicies: childPolicies } : {}),
        ...(executeAdmittedAction ? { executeAdmittedAction } : {}),
        ...(reviewAdmitted ? { reviewAdmitted: true as const } : {}),
        semanticInput,
        ...(legacyMetadataLabel ? { legacyMetadataLabel } : {}),
      };
      const catalogCreateApply = actionId === DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1
        && isDeploymentCatalogCreateApplyV1(admittedInput);
      const startActionOperation = !requesterAppReview && spec.operation && !existingAdmission?.operationObserved
        && (actionId !== DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 || catalogCreateApply)
        && ctx.operationAcceptance?.actionId !== actionId ? ctx.runActionOperation ?? deps.runActionOperation : undefined;
      // The repository template continuation performs the write itself and
      // its checkout lifecycle consumes the containing Action operation.
      const repositoryTemplateApply = actionId === DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1
        && readRecord(admittedInput).mode === 'apply' && readRecord(readRecord(admittedInput).destination).kind === 'repositoryPullRequest';
      // Catalog Create owns its terminal result through first Deploy, including when the requester loses the reply.
      const noteSessionAllowDispatch = (history: AdmittedSessionAllowedAction | undefined) => {
        if (approvalRouting.allowedInSession) options?.onSessionAllowDispatch?.(history);
      };
      if (executeAdmittedAction && !existingAdmission?.admittedExecutionContinued
        && !(startActionOperation && (repositoryTemplateApply || catalogCreateApply))) {
        noteSessionAllowDispatch(sessionAllowedAction);
        return await executeAdmittedAction({ actionId, input: admittedInput, context: ctx,
          execute: (executionContext, target) => {
            // The local continuation owns terminal history when it performs this same Action.
            noteSessionAllowDispatch(undefined);
            const originalContext = target ? { ...executionContext, admittedMachineTarget: {
              machineId: target.machineId, ...(target.serverId === undefined ? {} : { serverId: target.serverId }),
            } } : executionContext;
            return executeCoreTerminal(actionId, admittedInput, originalContext, true, legacyMetadataLabel,
              { ...dispatchAdmission, context: originalContext, admittedExecutionContinued: true },
              options?.approvalReplay === true, undefined, options?.sessionTargetLeaf === true);
          } });
      }
      if (startActionOperation) {
        const retainReviewedChild = retainHostReviewedChildOperationContextV1(ctx, actionId, admittedInput);
        const execute = (ownedContext: ActionExecutorContext) => {
          const operationContext = retainReviewedChild?.(ownedContext) ?? ownedContext;
          return executeCoreTerminal(actionId, admittedInput, operationContext, true, legacyMetadataLabel,
            // Bind the retained child plan to the runner's admitted lifetime.
            // The pre-operation port closes over context without acceptance.
            { ...dispatchAdmission, context: { ...operationContext, hostReviewedChild: undefined }, operationObserved: true },
            options?.approvalReplay === true, undefined, options?.sessionTargetLeaf === true);
        };
        return await startActionOperation({ actionId, input: admittedInput, context: ctx, execute,
          ...(semanticInput !== admittedInput && (deploymentReview !== undefined && isDeploymentActionIdV1(actionId)
            || actionId === PROJECT_STARTER_CREATE_ACTION_ID_V1 && 'resumeOperationId' in readRecord(semanticInput))
            ? { semanticInput } : {}),
          ...(actionId === DEPLOYMENT_TEARDOWN_ACTION_ID_V1 ? { resume: async (operationContext: ActionExecutorContext): Promise<ActionExecuteResult> => {
            const authorization = ctx.externalActionExecutionAuthorization;
            const prepared = authorization && deps.prepareApprovalExecutionAuthorization
              ? await deps.prepareApprovalExecutionAuthorization({ authorization,
                  ...(ctx.originalActionEnvelope ? { originalActionEnvelope: ctx.originalActionEnvelope } : {}),
                  ...(operationContext.signal ? { signal: operationContext.signal } : {}) }) : undefined;
            try {
              if (authorization && (!prepared || prepared.authorization.token !== authorization.token
                || !sameStrictJsonValue(prepared.authorization.binding, authorization.binding))) return {
                ok: false, errorCode: 'approval_stale', error: 'approval_stale', details: { reason: 'requester_account_unavailable' } };
              return await execute({ ...operationContext, resumeActionRequest: true,
                ...(prepared ? { externalActionExecutionAuthorization: prepared.authorization,
                  ...(prepared.signExternalActionApprovalInput ? { signExternalActionApprovalInput: prepared.signExternalActionApprovalInput } : {}) } : {}) });
            } finally { await prepared?.dispose?.(); }
          } } : {}) });
      }
      // The root operation owns provenance. Actual approval can arrive after native admission.
      if (ctx.operationAcceptance?.actionId === actionId && ctx.presentUserApproval) {
        const actor = deriveActionActorV1(ctx, actionId) ?? null;
        ctx.operationOwnerUpdate?.update({ actor });
        ctx = { ...ctx, operationAcceptance: { ...ctx.operationAcceptance, actor } };
      }
      const executionPlacement = requesterAppReview ? 'client'
        : resolveActionExecutionPlacementForInput(spec, admittedInput, ctx.actionCaller, ctx.surface ?? 'ui');
      // The requester has settled saved choices and any Ask. Route its original
      // Action before a native port transforms the admitted input into an RPC payload.
      noteSessionAllowDispatch(sessionAllowedAction);
      if (executionPlacement === 'machine' && ctx.surface === 'cli' && (!ctx.actionCaller || ctx.actionCaller.kind === 'host')
        && !ctx.externalActionExecutionAuthorization
        && spec.originalExecution?.requesterCredentials === 'none') {
        const routed = await deps.routeHostChildAction?.({ actionId, input: semanticInput,
          context: ctx.actionCaller ? ctx : { ...ctx, actionCaller: { kind: 'host' } },
          admittedTerminalMachineEffect: true });
        if (routed) return routed;
      }
      if (actionId === 'inbox.get') {
        const decisions = readRecord(admittedInput).projection === 'decisions';
        const refusal = decisions ? readAccountChangeRefusalV1(ctx) : null;
        if (refusal) return refusal;
        const accountId = readNoticeInboxAccountIdV1(ctx, decisions ? 'decisions' : undefined);
        if (!accountId) return { ok: false, errorCode: 'forbidden', error: 'forbidden' };
        ctx = { ...ctx, expectedAccountId: accountId };
      }
      let admittedClientContext: AdmittedClientActionContext | undefined;
      if (executionPlacement === 'client') {
        // Availability already decided the surface; transport retains that fact,
        // including on a trusted prepared continuation. Missing surfaces stay closed.
        const surface = availability?.surface ?? ctx.surface;
        if (!surface) return actionDisabled(availability);
        admittedClientContext = { ...ctx, surface, authority: resolveHostStampedAuthority(ctx),
          ...(isFileEditorMutationActionId(actionId) && approvalRouting.receiverApprovalRequired
            ? { approvalRequired: true as const } : {}) };
      }
      // A captured keyholder can execute this exact client Action locally.
      // Preserve generic reverse delivery only when that native port is absent.
      const hasNativeClientEffect = hasOwnClientActionPort(actionId)
        || actionId === TEAM_SETUP_RUN_ACTION_ID_V1 && !requesterAppReview && isPresentUserHostInvocation(ctx);
      if (admittedClientContext && deps.clientActionExecute && !existingAdmission?.clientExecutionContinued
        && !hasNativeClientEffect) {
        const context = admittedClientContext;
        // Local client delivery continues the resolved leaf. Dropping it here
        // re-enters target resolution and then client delivery on every read.
        const delivered = await deps.clientActionExecute({ actionId, input: admittedInput, context,
          ...(hostReviewedChildren && childPolicies ? { admittedHostReviewedChildren: {
            parentActionId: actionId, parentInputDigest: computeActionInputApprovalDigestV1(actionId, admittedInput),
            plan: hostReviewedChildren, policies: childPolicies,
            ...(reviewAdmitted ? { reviewAdmitted: true as const } : {}),
          } } : {}),
          execute: () => {
            noteSessionAllowDispatch(undefined);
            return executeCoreTerminal(actionId, admittedInput, context, true, legacyMetadataLabel,
              { ...dispatchAdmission, context, clientExecutionContinued: true },
              options?.approvalReplay === true, undefined, options?.sessionTargetLeaf === true);
          },
          // The child is the caller's own new invocation: ordinary admission and
          // approval policy, never the parent's bypass, consent or request identity.
          executeChild: (childId, childInput, targetMachineId) => {
            const { actionRequestId: parentRequestId, ...caller } = childHistory(ordinaryChildContext(context));
            const setupRead = isWorkflowObservationSetupChildActionV1(actionId, childId);
            const pinnedContributedAction = isPinnedCurrentUiContributedChildActionV1(actionId, childId, context.sideChatUiRouteV1);
            if (targetMachineId !== undefined || pinnedContributedAction) {
              if (!pinnedContributedAction || !targetMachineId || !caller.executeOrdinaryChildAction) {
                return Promise.resolve({ ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' });
              }
              const invocation = ActionInvokeInputSchema.safeParse(childInput);
              if (!invocation.success || !invocation.data.expectedContributorOccurrenceId
                  || invocation.data.clientId || invocation.data.messageActionReference) {
                return Promise.resolve({ ok: false, errorCode: 'invalid_action_input', error: 'invalid_action_input' });
              }
            } else if (childId === ACTION_INVOKE_ACTION_ID_V1) {
              const invocation = ActionInvokeInputSchema.safeParse(childInput);
              const action = invocation.success
                ? getContributedActionDefinition(formatQualifiedPluginActionId(invocation.data.action), caller) : null;
              if (!setupRead || action?.sideEffectClass !== 'read' || action.safety !== 'safe') {
                return Promise.resolve({ ok: false, errorCode: 'permission_denied', error: 'permission_denied' });
              }
            }
            const position = childPositions.get(childId) ?? 0;
            childPositions.set(childId, position + 1);
            const parent = normalizeId(parentRequestId);
            const childRequestId = parent ? deriveWorkflowReplacementId(['action.client_child', parent, actionId, childId, position]) : undefined;
            const workflowOperation = actionId === WORKFLOW_AUTHORING_ACTION_ID.draftSave
              && isWorkflowHostAdmittedChildActionIdV1(childId);
            // A mounted Usage read is its own Home-admitted Action, never an effect of the command's proof.
            const mountedUsageRead = isMountedTeamCredentialUsageChildActionV1(actionId, childId);
            if ((setupRead || workflowOperation || mountedUsageRead || pinnedContributedAction
                || isManagedUpdatesChildActionV1(actionId, childId)) && caller.executeOrdinaryChildAction) {
              return caller.executeOrdinaryChildAction(childId, childInput, {
                actionRequestId: childRequestId, signal: caller.signal,
                ...(targetMachineId ? { externalActionTarget: { kind: 'machine', machineId: targetMachineId } } : {}),
              });
            }
            return executeInvocation(childId, childInput, { ...childSessionContext(childId, childInput, caller),
              ...(setupRead ? { requiredContributedActionDangerLevel: 'safe' } : {}),
              ...(childRequestId ? { actionRequestId: childRequestId } : {}),
            });
          } });
        if (requesterAppReview) return delivered;
        // An exact receiver's result cannot retarget to a headless owner.
        if (typeof data.clientId === 'string') return delivered;
        if (actionId === 'inbox.get' && delivered.ok && readRecord(delivered.result).status === 'unavailable' && deps.appShellAction) {
          return completeActionResult(await deps.appShellAction({ actionId, input: admittedInput, context: ctx }));
        }
        // The recap explicitly serves headless callers with compose data. Only a declared
        // no-client result falls back; denied or uncertain issued requests stay terminal.
        if ((actionId === USAGE_PUBLIC_RECAP_ACTION_IDS.export || actionId === USAGE_PUBLIC_RECAP_ACTION_IDS.deliver
          || actionId === USAGE_PRIVATE_RECAP_ACTION_IDS.export || actionId === USAGE_PRIVATE_RECAP_ACTION_IDS.deliver) && !delivered.ok && delivered.errorCode === 'unavailable'
          && delivered.error === 'noClient' && deps.usageActions) {
          const grant = ctx.externalActionCredential?.grant;
          return await executeUsageAction(actionId, admittedInput, { query: deps.usageActions.query,
            readPublicProfile: deps.usageActions.readPublicProfile }, ctx,
            grant && hasApiTokenUsageAppCallsScopeV1(grant) ? executeUsageReadChild : undefined);
        }
        if (!delivered.ok && delivered.errorCode === 'unavailable' && delivered.error === 'noClient') {
          if (actionId === USAGE_HISTORY_ACTION_IDS.read && deps.usageActions?.history) {
            return await executeUsageAction(actionId, admittedInput, deps.usageActions, ctx);
          }
          if (actionId === 'template.open') return { ok: false, errorCode: 'surface_unavailable', error: 'surface_unavailable' };
          if (actionId === USAGE_COACH_APPLY_ACTION_ID || actionId === USAGE_COACH_UNDO_ACTION_ID
            || actionId === USAGE_COACH_DISMISS_ACTION_ID || actionId === USAGE_COACH_SNOOZE_ACTION_ID) {
            return await executeUsageCoachAction(actionId, admittedInput, (childId, childInput) => executeHostChild(childId, childInput,
              childId === USAGE_QUERY_ACTION_ID_V1 && actionId !== USAGE_COACH_UNDO_ACTION_ID ? { ...ctx, usageQueryReadiness: 'coach_evidence' } : ctx), deps.usageActions?.coachSuppressions?.(ctx),
          ctx.approvedActionReplay ? { remedy: ctx.approvedActionReplay.usageCoachRemedy } : undefined);
          }
          if ((actionId === 'settings.get' || actionId === 'settings.set') && deps.settingsDeclarationAction
            && !('reversal' in readRecord(admittedInput))) {
            return completeActionResult(await deps.settingsDeclarationAction({ actionId, input: admittedInput, context: ctx,
              executeOwnerAction: request => executeInvocation(request.actionId, request.input, { ...childHistory(request.context), bypassApprovals: false }),
            }));
          }
        }
        return delivered;
      }
      if (requesterAppReview) return clientActionUnavailable(actionId);
      if (executionPlacement === 'client' && spec.clientActionDomainInputSchema && Object.hasOwn(data, 'clientId')) {
        const domain = spec.clientActionDomainInputSchema.safeParse(withoutClientActionInput(admittedInput));
        if (!domain.success) return actionInputValidationFailure(domain.error);
        admittedInput = domain.data;
        parsed.data = domain.data;
        data = readRecord(domain.data);
      }
      const dispatchSessionMessagesResult = await dispatchSessionMessages({ actionId, deps, parsed, ctx, sessionMessageSendAdmission, data, dispatchFacts });
      if (dispatchSessionMessagesResult !== null) return dispatchSessionMessagesResult;
      if (executionPlacement === 'client' && actionId !== 'widgets.item.refresh' && actionId !== 'widgets.area.layout.select'
        && isActionFamilyId(actionId, WidgetInstanceActionIdV1Schema)
        && !deps.widgetSurfaceActions?.companion) return clientActionUnavailable(actionId);

      if (actionId === 'session.space_membership.set') {
        if (!deps.sessionSpaceMembershipSet) return clientActionUnavailable(actionId);
        return await deps.sessionSpaceMembershipSet({ input: admittedInput as SessionSpaceMembershipSetInputV1, context: ctx });
      }

      if (actionId === SESSION_INPUT_HANDOFF_ACTION_ID_V1) {
        return executeSessionInputHandoffV1({ input: admittedInput as SessionInputHandoffInputV1, context: ctx, deps,
          sameHome: options?.sameHome ?? ((left, right) => isSameHome(left, right, ctx)),
          executeChild: (childId, childInput, childContext) => executeChild(childId, childInput, childContext, false),
        });
      }

      if (actionId === 'session.authoring.open') {
        if (!deps.sessionAuthoringOpen) return clientActionUnavailable(actionId);
        return completeActionResult(await deps.sessionAuthoringOpen({
          input: (admittedInput as z.infer<typeof SessionAuthoringOpenV1Schema>), context: ctx,
        }));
      }

      if (actionId === 'session.export') {
        if (!deps.sessionExport) return clientActionUnavailable(actionId);
        return completeActionResult(await deps.sessionExport({ input: admittedInput as SessionExportInput, context: ctx }));
      }

      if (isPlanClientActionId(actionId)) {
        const run = deps.planActions?.[actionId] as ((args: Readonly<{
          input: AdmittedActionInputById[PlanClientActionId];
          context: ActionExecutorContext;
        }>) => Promise<unknown>) | undefined;
        if (!run) return clientActionUnavailable(actionId);
        return completeActionResult(await run({ input: admittedInput as AdmittedActionInputById[PlanClientActionId], context: ctx }));
      }

      if (SESSION_TRANSCRIPT_ACTION_ID_SET.has(actionId) && deps.sessionTranscriptAction) {
        const result = await deps.sessionTranscriptAction({
          actionId,
          input: parsed.data,
          context: ctx,
        });
        if (result !== null) {
          return result;
        }
      }

      // Switch by actionId; keep substrate generic.
      if (isUsageActionIdV1(actionId)) {
        return executeUsageAction(actionId, admittedInput, deps.usageActions, ctx, executeUsageReadChild);
      }
      if (actionId === USAGE_COACH_APPLY_ACTION_ID || actionId === USAGE_COACH_UNDO_ACTION_ID
        || actionId === USAGE_COACH_DISMISS_ACTION_ID || actionId === USAGE_COACH_SNOOZE_ACTION_ID) {
        return await executeUsageCoachAction(actionId, admittedInput, (childId, childInput) => executeHostChild(childId, childInput,
          childId === USAGE_QUERY_ACTION_ID_V1 && actionId !== USAGE_COACH_UNDO_ACTION_ID ? { ...ctx, usageQueryReadiness: 'coach_evidence' } : ctx), deps.usageActions?.coachSuppressions?.(ctx),
          ctx.approvedActionReplay ? { remedy: ctx.approvedActionReplay.usageCoachRemedy } : undefined);
      }
      if (MEMORY_DOCUMENT_ACTION_IDS_V1.some(id => id === actionId)) {
        if (!deps.memoryLibrary) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        assertMemoryHomeV1(deps.memoryLibrary, ctx.serverId);
        if (isMemoryWriteActionV1(actionId)) {
          if (!memoryAdmission) return { ok: false, errorCode: 'memory_exposure_unavailable', error: 'memory_exposure_unavailable' };
          const proof = ctx.presentUserApproval;
          const accountId = ctx.expectedAccountId ?? ctx.runtimeAccountId;
          const approvedBy = proof?.actionId === actionId && proof.decidingAccountId && proof.decidedAtMs !== undefined
            && proof.inputDigest === computeActionInputApprovalDigestV1(actionId, admittedInput)
            ? { accountId: proof.decidingAccountId, atMs: proof.decidedAtMs }
            : ctx.bypassApprovals !== true && resolveHostStampedAuthority(ctx) === 'present_user' && accountId
              ? { accountId, atMs: (deps.memoryLibrary.nowMs ?? Date.now)() } : null;
          return { ok: true, result: await executeMemoryWriteV1({ port: deps.memoryLibrary, actionId, input: admittedInput, context: ctx,
            admission: memoryAdmission, approvedBy, sessionStateFieldSet: deps.sessionStateFieldSet }) };
        }
        if (actionId === 'memory.read') {
          const request = (admittedInput as z.infer<typeof MemoryDocReadInputV1Schema>);
          assertMemoryHomeV1(deps.memoryLibrary, request.ref.serverId);
          const accountMemoryRefusal = await readAccountMemoryRefusalV1(deps.memoryLibrary, request.ref.artifactId, ctx);
          if (accountMemoryRefusal) return accountMemoryRefusal;
          return completeActionResult(await readMemoryDocInLibrary({ store: deps.memoryLibrary.storeForContext?.(ctx) ?? deps.memoryLibrary.store, artifactId: request.ref.artifactId,
            ...(request.topic === undefined ? {} : { topic: request.topic }), nowMs: deps.memoryLibrary.nowMs, signal: ctx.signal }));
        }
        const request = (admittedInput as z.infer<typeof MemoryListInputV1Schema>);
        assertMemoryHomeV1(deps.memoryLibrary, request.serverId);
        return completeActionResult(await listMemoryDocsInLibrary({ store: deps.memoryLibrary.storeForContext?.(ctx) ?? deps.memoryLibrary.store, request, signal: ctx.signal }));
      }
      if (isSessionPermissionRemoteActionId(actionId)) {
        if (!deps.sessionPermissionRemoteAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const requiresPluginCaller = actionId === 'session.permission.remote.pending.list'
          || actionId === 'session.permission.remote.respond'
          || actionId === 'session.user_action.remote.answer';
        const pluginCaller = ctx.actionCaller?.kind === 'plugin' ? ctx.actionCaller : null;
        // These mediator requests intentionally omit their source identity.
        // Only a host-stamped plugin caller can select that owner; this is
        // provenance, not a transport/surface policy.
        if (
          requiresPluginCaller
          && (
            !pluginCaller
            || !pluginCaller.contributionLocalId?.trim()
          )
        ) {
          return {
            ok: false,
            errorCode: 'plugin_action_caller_required',
            error: 'plugin_action_caller_required',
          };
        }
        const sessionId = normalizeId(data.sessionId);
        if (!sessionId) {
          return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
        }
        const caller = ctx.actionCaller ?? { kind: 'host' as const };
        const serverId = resolveServerIdForSession(deps, ctx, sessionId);
        const common = {
          caller,
          context: ctx,
          ...(serverId ? { serverId } : {}),
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        };
        let followUp: Parameters<typeof completeOfferedPermissionChoice>[1];
        if (actionId === 'session.permission.remote.respond') {
          const input = parsed.data as z.infer<typeof SessionPermissionRemoteRespondInputV1Schema>;
          if (input.nativeChoice) {
            const pending = completeActionResult(await deps.sessionPermissionRemoteAction({
              actionId: 'session.permission.remote.pending.list', input: { sessionId, sourceRef: input.sourceRef,
                sourceRevisionOrEpoch: input.sourceRevisionOrEpoch,
                occurrence: { requestId: input.requestId, turnId: input.turnId } }, ...common,
            }));
            if (!pending.ok) return pending;
            const page = SessionPermissionRemotePendingListOutputV1Schema.parse(pending.result);
            const occurrence = page.requests.find(request => request.requestId === input.requestId && request.turnId === input.turnId);
            if (occurrence?.kind === 'permission') followUp = readOfferedPermissionFollowUp(occurrence.nativeChoices, input.nativeChoice);
          }
        }
        const result = actionId === 'session.permission.remote.pending.list'
          ? await deps.sessionPermissionRemoteAction({
              actionId,
              input: (parsed.data as z.infer<typeof SessionPermissionRemotePendingListInputV1Schema>),
              ...common,
            })
          : actionId === 'session.permission.remote.respond'
            ? await deps.sessionPermissionRemoteAction({
                actionId,
                input: (parsed.data as z.infer<typeof SessionPermissionRemoteRespondInputV1Schema>),
                ...common,
              })
            : actionId === 'session.user_action.remote.answer'
              ? await deps.sessionPermissionRemoteAction({
                  actionId,
                  input: (parsed.data as z.infer<typeof SessionUserActionRemoteAnswerInputV1Schema>),
                  ...common,
                })
            : actionId === 'session.permission.remote.grants.list'
              ? await deps.sessionPermissionRemoteAction({
                  actionId,
                  input: (parsed.data as z.infer<typeof SessionPermissionRemoteGrantsListInputV1Schema>),
                  ...common,
                })
              : await deps.sessionPermissionRemoteAction({
                  actionId,
                  input: (parsed.data as z.infer<typeof SessionPermissionRemoteGrantRevokeInputV1Schema>),
                  ...common,
                });
        return completeOfferedPermissionChoice(completeActionResult(result), readRecord(result).status === 'applied' ? followUp : undefined,
          (id, input) => executeChild(id, input, ctx, false));
      }

      if (
        isHostExternalSessionActionId(actionId)
        && (
          (ctx.surface === 'api' && ctx.actionCaller?.kind === 'host')
          || (
            (ctx.surface === 'ui' || ctx.surface === 'agent' || ctx.surface === 'mcp' || ctx.surface === 'cli')
            && ctx.actionCaller?.kind !== 'plugin'
          )
        )
      ) {
        if (!deps.hostExternalSessionAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        return await deps.hostExternalSessionAction({
          actionId,
          input: parsed.data,
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
      }

      if (isPluginExternalSessionActionId(actionId)) {
        const pluginCaller = ctx.actionCaller?.kind === 'plugin' ? ctx.actionCaller : null;
        if (!deps.externalSessionAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        // This incumbent adapter selects its external-session contributor from
        // host-stamped plugin provenance. The API path above uses the existing
        // host owner rather than manufacturing plugin identity from transport
        // data.
        if (!pluginCaller) {
          return {
            ok: false,
            errorCode: 'plugin_action_caller_required',
            error: 'plugin_action_caller_required',
          };
        }
        return await deps.externalSessionAction({
          actionId,
          input: parsed.data,
          pluginId: pluginCaller.pluginId,
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
      }

      if (actionId === MANAGED_SESSION_HOOKS_ACTION_ID_V1) {
        if (!deps.manageSessionHooks) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const result = await deps.manageSessionHooks(parsed.data as z.infer<typeof ManagedSessionHookActionInputV1Schema>, ctx);
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }

      if (
        actionId === 'plugins.sessionHooks.status.get'
        || actionId === 'plugins.sessionHooks.install'
        || actionId === 'plugins.sessionHooks.disable'
        || actionId === 'plugins.sessionHooks.enable'
        || actionId === 'plugins.sessionHooks.uninstall'
      ) {
        if (!deps.pluginSessionHookManagementAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const common = {
          ...(normalizeId(ctx.serverId) ? { serverId: normalizeId(ctx.serverId) } : {}),
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        };
        if (actionId === PLUGIN_SESSION_HOOK_INSTALL_ACTION_ID_V1) {
          const direct = PluginSessionHookInstallActionInputV1Schema.safeParse(parsed.data);
          let installInput;
          if (direct.success) {
            installInput = direct.data;
          } else {
            // A saved waiver reaches this path without an Approval Artifact.
            // It still binds the exact Machine preview before touching configuration.
            const review = await prepareSessionHookInstallReview(PluginSessionHookInstallProposalInputV1Schema.parse(parsed.data),
              ctx, deps.pluginSessionHookManagementAction);
            if ('ok' in review) return review;
            installInput = review.actionArgs;
          }
          const result = await deps.pluginSessionHookManagementAction({ actionId, input: installInput, context: ctx, ...common });
          const failure = readActionFailureEnvelope(result);
          return failure ?? { ok: true, result };
        }
        const result = actionId === 'plugins.sessionHooks.status.get'
          ? await deps.pluginSessionHookManagementAction({
              actionId,
              input: (parsed.data as z.infer<typeof PluginSessionHookStatusActionInputV1Schema>),
              ...common,
            })
          : await deps.pluginSessionHookManagementAction({
                actionId,
                input: (parsed.data as z.infer<typeof PluginSessionHookInstallationMutationActionInputV1Schema>),
                context: ctx,
                ...common,
              });
        const failure = readActionFailureEnvelope(result);
        return failure ?? { ok: true, result };
      }

      if (actionId === 'notifications.notify_me') {
        if (!deps.notificationsNotifyMe) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const input = (parsed.data as z.infer<typeof NotificationsNotifyMeInputV1Schema>);
        const caller = ctx.actionCaller;
        const result = await deps.notificationsNotifyMe(
          input.open === undefined && caller?.kind === 'workflowRun'
            ? { ...input, open: { kind: 'workflow_run', runId: caller.runId } }
            : input,
          ctx,
        );
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }

      if ((actionId as string) === REPORTS_BOARD_DIGEST_ACTION_ID_V1) {
        const input = parsed.data as z.infer<typeof ReportsBoardDigestInputV1Schema>;
        if (!deps.reportsBoardDigest || (!estimatingBoardDigest && !deps.notificationsNotifyMe)) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const prepared = await deps.reportsBoardDigest(input, ctx);
        if ('ok' in prepared) return prepared;
        if (estimatingBoardDigest) return { ok: true, result: ReportsBoardDigestEstimateResultV1Schema.parse(prepared) };
        if ('kind' in prepared || !deps.notificationsNotifyMe) return invalidActionOutputFailure();
        const { artifactId, unavailableWidgets } = prepared;
        const report = { artifactId, ...(unavailableWidgets === undefined ? {} : { unavailableWidgets }) };
        if ((prepared.notification.channelDestinations ?? prepared.notification.channels)?.length === 0) {
          return { ok: true, result: ReportsBoardDigestResultV1Schema.parse({
            ...report, attemptedChannels: 0, deliveredChannels: 0,
          }) };
        }
        const caller = ctx.actionCaller;
        const delivery = await deps.notificationsNotifyMe(
          prepared.notification.open === undefined && caller?.kind === 'workflowRun'
            ? { ...prepared.notification, open: { kind: 'workflow_run', runId: caller.runId } }
            : prepared.notification,
          ctx,
          { channelsOnly: true },
        );
        const deliveryFailure = readActionFailureEnvelope(delivery);
        if (deliveryFailure) return deliveryFailure;
        return { ok: true, result: ReportsBoardDigestResultV1Schema.parse({ ...report, ...delivery }) };
      }

      if (actionId === WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1) {
        const input = WorkflowExperimentInputV1Schema.parse(parsed.data);
        if (isWorkflowVisitorPhaseV1(input)) {
          if (ctx.actionCaller?.kind !== 'workflowRun') return approvalContextUnavailable();
          const result = await executeWorkflowVisitorPhaseV1(input, {
            nowMs: Date.now(), runId: ctx.actionCaller.runId,
            readRelease: address => readPullRequestDeploymentEvidenceV1((childId, childInput, sourceSessionId) => {
              const childContext = ordinaryChildContext(ctx);
              return executeHostChild(childId, childInput, sourceSessionId ? {
                ...childContext, defaultSessionId: sourceSessionId, defaultSessionMachineId: undefined,
                externalActionTarget: { kind: 'session', sessionId: sourceSessionId },
              } : childContext);
            }, address),
          });
          return { ok: true, result: projectNativeJsonValueForTransport(result) };
        }
        const evidenceRuns = new Map<string, Promise<WorkflowRunGetResultV1>>();
        const readEvidenceRun = (runId: string) => {
          const existing = evidenceRuns.get(runId);
          if (existing) return existing;
          const opened = executeHostChild(WORKFLOW_RUN_GET_ACTION_ID_V1, { runId, includeUsage: false }, ctx).then(result => {
            if (!result.ok) throw createActionExecuteFailureError(result);
            return WorkflowActionOutputSchemasV1[WORKFLOW_RUN_GET_ACTION_ID_V1].parse(result.result);
          });
          evidenceRuns.set(runId, opened);
          return opened;
        };
        const readBinding = () => readActionWorkflowInvocationContextV1(actionId, ctx, deps);
        const result = await executeWorkflowExperimentV1(input, async address => {
          const opened = await executeHostChild('workflow.run.invocations.get',
            { runId: address.runId, invocationId: address.invocationRecordId }, ctx);
          if (!opened.ok) throw createActionExecuteFailureError(opened);
          const { invocation } = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(opened.result);
          if (invocation.index.runId === address.runId && invocation.index.id === address.invocationRecordId
            && invocation.index.attempt === address.invocationAttempt) {
            return { row: invocation, readRun: () => readEvidenceRun(address.runId) };
          }
        }, async (blockId, kind) => {
          const binding = await readBinding();
          if (!binding) return;
          const { frame, rootConversationOwnerRecordId } = binding.structure;
          const ordinal = frame.blocks.findIndex(block => block.id === blockId && block.kind === kind);
          if (ordinal < 0) return;
          const parent = frame.structuralKey ?? rootConversationOwnerRecordId;
          const slot = String(ordinal);
          const members = await readWorkflowInvocationMembersV1({ parentRecordIds: [parent], memberOrdinal: slot,
            readParent: binding.readInvocation,
            readChildren: parents => Promise.all(parents.map(id => binding.readMembers(id, slot))).then(pages => pages.flat()),
            indexOf: row => row.index,
          });
          const row = members.get(parent)?.find(row => row.progress.blockKind === kind
            && row.progress.invocationPath.blockId === blockId
            && sameStrictJsonValue(row.progress.invocationPath.scope, frame.scope));
          if (row) return { row, readRun: async () => binding.opened };
        }, async (baseOid, headOid, paths) => {
          const project = ctx.externalActionTarget?.kind === 'machine' ? ctx.externalActionTarget.project : undefined;
          const cwd = project?.directory ?? ctx.agentStartContext?.baseline?.directory;
          if (!cwd) throw createActionExecuteFailureError({
            ok: false, errorCode: 'DIFF_UNAVAILABLE', error: 'The experiment workspace is unavailable.',
          });
          const compared = await executeHostChild('scm.diffSummary.capture', { cwd,
            source: { kind: 'revisionRange', baseOid, headOid }, projection: { kind: 'changedPaths', paths } }, ctx);
          if (!compared.ok) throw createActionExecuteFailureError(compared);
          const failure = readActionFailureEnvelope(compared.result, { treatReturnedErrorEnvelopeAsFailure: true });
          if (failure) throw createActionExecuteFailureError(failure);
          return ScmComparisonChangedPathsOutputSchema.parse(compared.result).changedPaths;
        }, async () => {
          const binding = await readBinding();
          const frame = binding?.structure.frame;
          const { loop, firstReading } = workflowExperimentCandidateBlocks;
          if (!binding || !frame || frame.loop?.blockId !== loop || frame.loop.kind !== 'items'
            || frame.loop.execution !== 'parallel' || !frame.structuralKey) return [];
          const ownerKey = frame.loop.ownerKey;
          const slot = frame.blocks.findIndex(block => block.id === firstReading && block.kind === 'action');
          if (slot < 0) return [];
          const members = await readWorkflowInvocationMembersV1({ parentRecordIds: [ownerKey],
            readParent: binding.readInvocation, readChildren: binding.readChildHistory, indexOf: row => row.index });
          const peers = (members.get(ownerKey) ?? []).filter(row => row.index.id !== frame.structuralKey
            && row.progress.frame?.ownerBlockId === loop && row.index.lifecycle !== 'superseded').map(row => row.index.id);
          const ordinal = String(slot);
          const snapshots = await readWorkflowInvocationMembersV1({ parentRecordIds: peers, memberOrdinal: ordinal,
            readParent: binding.readInvocation,
            readChildren: parents => Promise.all(parents.map(id => binding.readMembers(id, ordinal))).then(pages => pages.flat()),
            indexOf: row => row.index });
          return [...snapshots.values()].flat().filter(row => row.index.lifecycle === 'completed'
            && row.progress.invocationPath.blockId === firstReading);
        }, ctx.actionCaller?.kind === 'workflowRun' ? ctx.actionCaller.runId : undefined);
        return { ok: true, result: projectNativeJsonValueForTransport(result) };
      }
      if (actionId === 'workflow.discussion.round.project') return await executeWorkflowDiscussionRoundProjectV1(parsed.data, ctx, deps);
      if (actionId === 'webhooks.call' || actionId === 'machines.command.run') {
        if (actionId === 'machines.command.run'
          && ctx.approvedActionReplay?.artifactId
          && ctx.actionCaller?.kind === 'workflowRun'
          && (parsed.data as z.infer<typeof WorkflowMachineCommandInputV1Schema>).command.startsWith('happier-workflow-code:')) {
          // Deferred approval for a Workflow Code step gates worker launch without
          // executing the synthetic command placeholder on the machine shell.
          return { ok: true, result: { exitCode: 0, stdout: '', stderr: '' } };
        }
        const result = actionId === 'webhooks.call'
          ? await deps.webhookCall?.((parsed.data as z.infer<typeof WorkflowWebhookInputV1Schema>), ctx)
          : await deps.machineCommandRun?.((parsed.data as z.infer<typeof WorkflowMachineCommandInputV1Schema>), ctx);
        if (result === undefined) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }
      const dispatchReviewDispatch1Result = await dispatchReviewDispatch1({ actionId, deps, ctx, parsed, data, executeHostChild,
        workflowSessionScope: workflowSessionScope ?? null });
      if (dispatchReviewDispatch1Result !== null) return dispatchReviewDispatch1Result;

      const permissionGrantActionId = isActionFamilyId(actionId, PluginPermissionGrantActionIdV1Schema) ? actionId : null;
      if (permissionGrantActionId !== null) {
        if (!deps.pluginPermissionGrantAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const caller = ctx.actionCaller ?? { kind: 'host' as const };
        const approvedCaller = ctx.approvedActionReplay?.pluginPermissionGrantCallerMaterializationV1;
        const common = {
          caller,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        };
        const result = permissionGrantActionId === 'plugins.permissions.grants.list'
          ? await deps.pluginPermissionGrantAction({
              actionId: permissionGrantActionId,
              input: (parsed.data as z.infer<(typeof PluginPermissionGrantActionInputSchemasV1)[typeof permissionGrantActionId]>),
              ...common,
            })
          : permissionGrantActionId === 'plugins.permissions.grants.request'
            ? await deps.pluginPermissionGrantAction({
                actionId: permissionGrantActionId,
                input: (parsed.data as z.infer<(typeof PluginPermissionGrantActionInputSchemasV1)[typeof permissionGrantActionId]>),
                ...common,
                ...(approvedCaller ? { approvedCallerMaterialization: approvedCaller } : {}),
              })
            : permissionGrantActionId === 'plugins.permissions.grants.grant'
              ? await deps.pluginPermissionGrantAction({
                  actionId: permissionGrantActionId,
                  input: (parsed.data as z.infer<(typeof PluginPermissionGrantActionInputSchemasV1)[typeof permissionGrantActionId]>),
                  ...common,
                })
              : permissionGrantActionId === 'plugins.permissions.grants.revoke'
                ? await deps.pluginPermissionGrantAction({
                    actionId: permissionGrantActionId,
                    input: (parsed.data as z.infer<(typeof PluginPermissionGrantActionInputSchemasV1)[typeof permissionGrantActionId]>),
                    ...common,
                  })
                : await deps.pluginPermissionGrantAction({
                    actionId: permissionGrantActionId,
                    input: (parsed.data as z.infer<(typeof PluginPermissionGrantActionInputSchemasV1)[typeof permissionGrantActionId]>),
                    ...common,
                  });
        const failure = readActionFailureEnvelope(result);
        return failure ?? { ok: true, result };
      }

      const automationEventActionId = isActionFamilyId(actionId, AutomationEventActionIdV1Schema) ? actionId : null;
      if (automationEventActionId !== null) {
        if (!deps.automationEventAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        if (ctx.actionCaller?.kind !== 'plugin') {
          return {
            ok: false,
            errorCode: 'plugin_action_caller_required',
            error: 'plugin_action_caller_required',
          };
        }
        const result = await deps.automationEventAction({
          actionId: automationEventActionId,
          input: (parsed.data as z.infer<(typeof AutomationEventActionInputSchemasV1)[typeof automationEventActionId]>),
          caller: ctx.actionCaller,
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        const failure = readActionFailureEnvelope(result);
        return failure ?? { ok: true, result };
      }

      if (isWorkBoardActionIdV1(actionId)) {
        if (!deps.workBoardArtifacts) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        if (actionId === 'boards.apply') {
          const { intent } = (parsed.data as z.infer<(typeof WorkBoardActionInputSchemasV1)['boards.apply']>);
          if (intent.kind.startsWith('widget_') && 'ref' in intent && 'surface' in intent.ref && nativeBoardWidgetTarget) {
            const routedRef = { ...intent.ref, surface: nativeBoardWidgetTarget };
            const refusal = await admitWidgetActionSurfaceV1(deps, routedRef.surface, ctx);
            if (refusal) return refusal;
            if (intent.kind === 'widget_add' || intent.kind === 'widget_inputs' || intent.kind === 'widget_size') {
              let instance = intent.kind === 'widget_add' ? intent.instance : undefined;
              if (intent.kind === 'widget_inputs' || intent.kind === 'widget_size') {
                const port = readWidgetActionSurfacePortV1(deps, routedRef.surface);
                const read = port ? await port.read(routedRef.surface, ctx, ctx.signal) : null;
                const failed = readActionFailureEnvelope(read);
                if (failed) return failed;
                const state = WidgetSurfaceReadV1Schema.safeParse(read);
                if (!state.success) return invalidActionOutputFailure(state.error);
                const existing = state.data.instances.find(entry => entry.instance.id === intent.ref.instanceId)?.instance;
                if (!existing) return { ok: false, errorCode: 'widget_instance_not_found', error: 'widget_instance_not_found' };
                instance = intent.kind === 'widget_inputs' ? { ...existing,
                  bindings: setWidgetInputBindingsV1(existing.bindings, intent.bindings, intent.paths) } : existing;
              }
              if (intent.kind === 'widget_add' || intent.kind === 'widget_inputs') {
                const admission = await admitWidgetInstanceConfigurationV1(deps, routedRef, instance!, ctx);
                if (admission) return admission;
              }
              if (intent.kind === 'widget_add' || intent.kind === 'widget_size') {
                const admission = await admitWidgetInstanceSizeV1(deps, routedRef, instance!, intent.size, ctx);
                if ('ok' in admission) return admission;
                return await executeWorkBoardActionV1(deps.workBoardArtifacts, actionId,
                  { intent: { ...intent, ...(admission.size ? { size: admission.size } : {}) } }, ctx.signal, ctx);
              }
            }
          }
        }
        return await executeWorkBoardActionV1(deps.workBoardArtifacts, actionId, parsed.data, ctx.signal, ctx);
      }

      const widgetActionId = isActionFamilyId(actionId, WidgetInstanceActionIdV1Schema) ? actionId : null;
      // This invocation's policy admission already read the placement. Approval
      // continuations enter a new execution and acquire their own admission.
      if (widgetActionId !== null) return await executeWidgetInstanceActionV1(deps, widgetActionId, admittedInput, ctx, widgetSourceRead, undefined, widgetAddGroupBindings);
      const widgetDefinitionActionId = isActionFamilyId(actionId, WidgetDefinitionActionIdV1Schema) ? actionId : null;
      if (widgetDefinitionActionId !== null) return await executeWidgetDefinitionActionV1(deps, widgetDefinitionActionId, parsed.data, ctx);
      const widgetFragmentActionId = isActionFamilyId(actionId, WidgetLayoutFragmentActionIdV1Schema) ? actionId : null;
      if (widgetFragmentActionId !== null) return await executeWidgetLayoutFragmentActionV1(deps, widgetFragmentActionId, admittedInput, ctx);
      if (actionId === 'widgets.snapshot.post') return await executeWidgetSnapshotPostV1(deps, parsed.data, ctx);

      if (isProfileActionIdV1(actionId)) {
        if (!deps.profileActionExecute) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        const request = { actionId, input: parsed.data } as ReturnType<typeof parseProfileActionRequestV1>;
        const result = await deps.profileActionExecute(request, ctx);
        if (actionId === PROFILE_READ_ACTION_ID_V1 && !(ctx.surface === 'ui' && isPresentUserHostInvocation(ctx))) {
          return projectPublicLaunchProfileReadV1(result);
        }
        return result;
      }

      if (actionId === 'skills.rules.set') {
        if (!deps.skillRules) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        if (ctx.serverId && !(deps.skillRules.matchesServerId?.(ctx.serverId) ?? ctx.serverId === deps.skillRules.serverId)) {
          return { ok: false, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch' };
        }
        return { ok: true, result: await mutateSkillRulesV1(deps.skillRules, (parsed.data as z.infer<typeof SkillsRulesSetInputV1Schema>), ctx.signal) };
      }
      if (isMcpServerActionIdV1(actionId) || actionId === 'mcp.rules.set') {
        if (!deps.mcpServerAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        return await deps.mcpServerAction({ actionId, input: parsed.data, context: ctx });
      }
      if (isProviderActionIdV1(actionId)) {
        if (!deps.providerActionExecute) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        const request = { actionId, input: parsed.data } as ReturnType<typeof parseProviderActionRequestV1>;
        if (actionId !== 'providers.connections.endpoint.set' && actionId !== 'providers.connections.update') return await deps.providerActionExecute(request, ctx);
        // The save is the person's yes for their own shares too, so no second question; whatever the Team requires, the Home still asks for.
        const { approvedActionReplay: _answered, presentUserConfirmation: _confirmed, ...shareContext } = ctx;
        return await deps.providerActionExecute(request, { ...ctx, carryOwnTeamShares: async moved => carryOwnTeamSharesV1(moved,
          await deps.teamCredentialShareRecord?.({ actionId: TEAM_CREDENTIAL_UPDATE_ACTION_ID_V1 }, ctx) ?? { mode: 'needs_key' }, async (childId, childInput) => {
            const child = await executeHostChild(childId, childInput, { ...shareContext, bypassApprovals: true });
            if (!child.ok) throw createActionExecuteFailureError(child);
            return child.result;
          }) });
      }

      if (isRemoteHostActionIdV1(actionId)) {
        if (!deps.remoteHostActionExecute) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        // The spec admitted this exact action's schema; recover its erased id/input correlation without reparsing.
        const request = { actionId, input: parsed.data } as RemoteHostActionRequestV1;
        const outcome = await deps.remoteHostActionExecute(request, ctx);
        return outcome.ok ? { ok: true, result: REMOTE_HOST_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse(outcome.result) } : outcome;
      }

      if (isAccountLifecycleActionId(actionId)) {
        if (!deps.accountLifecycleAction) return clientActionUnavailable(actionId);
        const outcome = await deps.accountLifecycleAction({ actionId,
          input: (parsed.data as z.infer<(typeof ACCOUNT_LIFECYCLE_ACTION_INPUT_SCHEMAS)[typeof actionId]>), context: ctx });
        return outcome.ok ? { ok: true, result: ACCOUNT_LIFECYCLE_ACTION_OUTPUT_SCHEMAS[actionId].parse(outcome.result) } : outcome;
      }

      if (isHomeRuntimeActionIdV1(actionId)) {
        if (actionId === 'home.runtime.restart') {
          if (!deps.homeRuntimeTaskRpc) return { ok: true, result: { status: 'unavailable', reason: 'runtime_task_transport_unavailable' } };
          return await executeHomeRuntimeRestart(parsed.data as HomeRuntimeRestartInputV1, ctx, deps.homeRuntimeTaskRpc);
        }
        if (!deps.homeRuntimeActionExecute) return clientActionUnavailable(actionId);
        // The spec admitted this exact action's schema; recover its erased id/input correlation without reparsing.
        const request = { actionId, input: parsed.data } as HomeRuntimeActionRequestV1;
        const outcome = await deps.homeRuntimeActionExecute(request, ctx);
        return outcome.ok ? { ok: true, result: HOME_RUNTIME_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse(outcome.result) } : outcome;
      }

      if (actionId === 'launch_profiles.publish') {
        if (!deps.launchProfilePublish) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        const input = (parsed.data as z.infer<typeof LaunchProfilePublishInputV1Schema>);
        return { ok: true, result: await deps.launchProfilePublish(input, { context: ctx, ...(ctx.signal ? { signal: ctx.signal } : {}) }) };
      }

      if (isCrewActionIdV1(actionId)) {
        if (!deps.artifactAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        const request = { actionId, input: parsed.data } as CrewActionRequestV1;
        if (request.actionId === CREW_UPDATE_ACTION_ID_V1 && request.input.sessionId) {
          const forwarded = await deps.forwardCrewUpdateToSession?.(request.input, ctx);
          if (forwarded) return forwarded;
        }
        return await executeCrewActionV1(request, ctx, deps.artifactAction, deps.prepareCrewUpdateAcknowledgement);
      }

      if (isRoleActionIdV1(actionId)) {
        if (!deps.roleActionExecute) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        let result: unknown;
        try {
          result = await deps.roleActionExecute({ actionId, input: parsed.data, context: ctx });
        } catch (error) {
          const failure = projectAccountRoleActionRefusalV1(error)
            ?? projectSessionRoleRpcFailureV1(actionId, readRpcErrorCode(error));
          if (failure) return failure;
          throw error;
        }
        const failure = readActionFailureEnvelope(result);
        return (failure && projectSessionRoleRpcFailureV1(actionId, failure.errorCode)) ?? failure ?? { ok: true, result };
      }

      if (actionId === 'session.targets.resolve') {
        const input = (parsed.data as z.infer<typeof SessionTargetsResolveInputV1Schema>);
        const declaration = readActionSessionTargetDeclaration(input.actionId, undefined, ctx);
        if (!declaration) {
          return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
        }
        const result = await previewActionSessionTargets(deps, { actionId, operandActionId: input.actionId,
          declaration: { field: 'target', cardinality: declaration.cardinality },
          input: { target: input.target }, context: ctx });
        return { ok: true, result };
      }

      const botTemplateActionId = isActionFamilyId(actionId, BotTemplateActionIdV1Schema) ? actionId : null;
      if (botTemplateActionId !== null) {
        if (!deps.botTemplateAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        const botContext = botTemplateActionId === 'template.updates.diff' ? withOrdinaryChildAction(ctx) : ctx;
        const result = await deps.botTemplateAction({ actionId: botTemplateActionId, input: parsed.data, context: botContext, signal: ctx.signal });
        return readActionFailureEnvelope(result) ?? { ok: true, result: BotTemplateActionOutputSchemasV1[botTemplateActionId].parse(result) };
      }
      const cloudSocialPostActionId = isActionFamilyId(actionId, SocialScheduledPostActionIdV1Schema) ? actionId : null;
      if (cloudSocialPostActionId !== null && (!isHomeDomainActionIdV1(cloudSocialPostActionId)
        || (cloudSocialPostActionId === SOCIAL_SCHEDULED_POST_ACTION_V1.get && ctx.cloudSocialPost?.opened)
        || (cloudSocialPostActionId === SOCIAL_SCHEDULED_POST_ACTION_V1.list && ctx.cloudSocialPost?.openedPage))) {
        if (!deps.cloudSocialPostAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        const result = await deps.cloudSocialPostAction({ actionId: cloudSocialPostActionId, input: parsed.data,
          context: ctx, signal: ctx.signal });
        return readActionFailureEnvelope(result) ?? {
          ok: true, result: SocialScheduledPostActionOutputSchemasV1[cloudSocialPostActionId].parse(result),
        };
      }
      if (isSharedArtifactFolderActionIdV1(actionId)) {
        if (!deps.sharedArtifactFolderAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        const folderAction = deps.sharedArtifactFolderAction;
        return completeActionResult(await executeItemShareActionV1({ actionId, input: parsed.data,
          openRecord: itemKind => openItemShareRecord(actionId, itemKind, ctx),
          callHome: shares => folderAction({ actionId, input: parsed.data, context: ctx, ...(shares ? { shares } : {}) }) }));
      }
      const artifactAccessActionId = isActionFamilyId(actionId, ArtifactAccessActionIdV1Schema) ? actionId : null;
      if (artifactAccessActionId !== null) {
        if (!deps.artifactAccessAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        const accessAction = deps.artifactAccessAction;
        const result = await executeItemShareActionV1({ actionId, input: parsed.data,
          openRecord: itemKind => openItemShareRecord(actionId, itemKind, ctx),
          callHome: shares => accessAction({ actionId: artifactAccessActionId,
            input: (parsed.data as z.infer<(typeof ArtifactAccessActionInputSchemasV1)[typeof artifactAccessActionId]>), context: ctx,
            ...(ctx.signal ? { signal: ctx.signal } : {}), ...(shares ? { shares } : {}) }) });
        return readActionFailureEnvelope(result) ?? { ok: true, result: ArtifactAccessActionOutputSchemasV1[artifactAccessActionId].parse(result) };
      }

      if (actionId === 'doc.read') return await executeDocReadV1(parsed.data, ctx, deps,
        options?.sameHome ?? ((left, right) => isSameHome(left, right, ctx)));
      if (actionId === 'doc.comment.reply' || actionId === 'doc.edit.propose') {
        const { discussionAction } = deps;
        // Somebody named with a comment is the commenter's own choice, recorded like any other Discussion's.
        return await executeDocDiscussionWriteV1(actionId, admittedInput, ctx, discussionAction && (child => executeItemShareActionV1({
          actionId: child.actionId, input: child.input, openRecord: itemKind => openItemShareRecord(child.actionId, itemKind, ctx),
          callHome: shares => discussionAction({ ...child, ...(shares ? { shares } : {}) }) })),
          options?.sameHome ?? ((left, right) => isSameHome(left, right, ctx)));
      }
      if (actionId === 'doc.edit.accept' || actionId === 'doc.edit.decline') {
        return await executeDocEditDecisionV1(actionId, parsed.data, ctx, deps,
          options?.sameHome ?? ((left, right) => isSameHome(left, right, ctx)));
      }

      const artifactActionId = isActionFamilyId(actionId, ArtifactActionIdV1Schema) ? actionId : null;
      if (artifactActionId !== null) {
        if (!deps.artifactAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        const effectInput = artifactActionId === ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1 && ctx.admittedArtifactWorkspace
          ? admittedInput : parsed.data;
        const artifactInput = effectInput as z.infer<(typeof ArtifactActionInputSchemasV1)[typeof artifactActionId]>;
        const internalKindRefusal = { ok: false as const, errorCode: 'artifact_kind_internal', error: 'artifact_kind_internal' };
        // Only this host's finite setup child may author the private copy.
        // A public context field alone cannot establish child authority; routed roots
        // also keep their admitted original Action binding.
        const setupDecisionChild = hostInternal && ctx.projectSetupSetRootInput !== undefined
          && (!ctx.externalActionExecutionAuthorization
            || ctx.externalActionExecutionAuthorization.binding.actionId === PROJECT_SETUP_SET_ACTION_ID_V1)
          && isProjectSetupSetChildInputV1(ctx.projectSetupSetRootInput, artifactActionId, artifactInput, ctx.serverIdentityId ?? undefined);
        const isAcceptedSetupCreate = setupDecisionChild && artifactActionId === ARTIFACT_CREATE_ACTION_ID_V1;
        // Setup publication is an addressed, reviewed document write. Browser
        // visibility does not decide authoring; accepted copies retain their owner.
        const isSharedSetupArtifact = (artifact: Readonly<{ header: { kind?: unknown }; body?: unknown }>): boolean => {
          if (artifact.header.kind !== PROJECT_SETUP_ARTIFACT_KIND_V1 || typeof artifact.body !== 'string') return false;
          try { return ProjectSharedSetupV1Schema.safeParse(JSON.parse(artifact.body)).success; }
          catch { return false; }
        };
        const isSharedSetupCreateInput = artifactActionId === ARTIFACT_CREATE_ACTION_ID_V1
          && 'header' in artifactInput && 'body' in artifactInput && isSharedSetupArtifact({
            header: artifactInput.header, body: artifactInput.body,
          });
        // The incumbent Inbox may read and dismiss its captured Account's private
        // notices. This does not admit ordinary private-document authoring or egress.
        const noticeAccountId = readNoticeInboxAccountIdV1(ctx);
        const noticeReadAccountId = artifactActionId === 'artifact.get' ? readNoticeInboxAccountIdV1(ctx, 'read') : noticeAccountId;
        const isNoticeInboxCaller = noticeAccountId !== null;
        const requestedApprovalKinds = new Set<string>();
        if (artifactActionId === 'artifact.list') {
          if ('kind' in artifactInput && typeof artifactInput.kind === 'string' && isApprovalArtifactKindV1(artifactInput.kind)) {
            requestedApprovalKinds.add(artifactInput.kind);
          }
          if ('kinds' in artifactInput) for (const kind of artifactInput.kinds ?? []) {
            if (isApprovalArtifactKindV1(kind)) requestedApprovalKinds.add(kind);
          }
          // Private Inbox metadata keeps the existing own-Account caller
          // admission. Scoped API/plugin callers use their approval owner.
          if (requestedApprovalKinds.size > 0 && !noticeAccountId) return internalKindRefusal;
        }
        const readOwnedNotice = (artifact: Readonly<{ ownerAccountId?: string; access: string;
          publicAudience?: string; header: unknown; body: unknown }>) => {
          return readOwnedNoticeArtifactV1(artifact, noticeReadAccountId);
        };
        const isNoticeUpdateInput = artifactActionId === 'artifact.update'
          && isNoticeInboxCaller && 'header' in artifactInput
          && (artifactInput.header.kind === USAGE_NOTICE_ARTIFACT_KIND_V1
            || artifactInput.header.kind === ACCOUNT_NOTICE_ARTIFACT_KIND_V1) && 'body' in artifactInput;
        const viewCaller = ctx.actionCaller;
        const isViewDefinitionWrite = 'header' in artifactInput
          && artifactInput.header.kind === ANALYTICS_VIEW_ARTIFACT_KIND_V1 && 'body' in artifactInput
          && viewCaller?.kind === 'plugin' && viewCaller.pluginId === ANALYTICS_VIEWS_PLUGIN_ID;
        // Other hidden documents keep their specialized write policy. A shared setup
        // publication must match its closed body schema; retagging alone cannot admit it.
        if ('header' in artifactInput && !getArtifactKindPolicyV1(artifactInput.header.kind).browserListed
          && !isSharedSetupCreateInput && !isNoticeUpdateInput && !isAcceptedSetupCreate && !isViewDefinitionWrite
          || artifactActionId === 'artifact.publish_from_file' && 'kind' in artifactInput
            && !getArtifactKindPolicyV1(artifactInput.kind).browserListed) return internalKindRefusal;
        let admittedDeleteKind: string | null | undefined;
        let continueOpenedArtifact: ((input: unknown) => Promise<unknown>) | undefined;
        let lockedArtifact: LockedArtifactDocumentV1 | undefined;
        // The local workspace host admits the same row it opens for the write.
        // A signed requester or a client download still crosses the host read boundary here.
        const exportNeedsHostRead = artifactActionId === 'artifact.export'
          && (!('path' in artifactInput) || ctx.externalActionCredential !== undefined || ctx.externalActionExecutionAuthorization !== undefined);
        if (isArtifactCurrentReadParentActionIdV1(artifactActionId)
          && (artifactActionId !== 'artifact.export' || exportNeedsHostRead)
          && (artifactActionId !== 'artifact.revisions.list' || !('projection' in artifactInput) || artifactInput.projection !== 'headers')
          && 'artifactId' in artifactInput) {
          // The keyholding host opens the actual current document and admits its access.
          // The existing expected-revision writer still decides stale/current mutations.
          // It needs no recipient key repair, so it stays one exact detail read.
          const retainOpenedArtifact = artifactActionId === ARTIFACT_UPDATE_ACTION_ID_V1
            || (artifactActionId === ARTIFACT_EXPORT_ACTION_ID_V1 && 'destination' in artifactInput && artifactInput.destination === 'client');
          const exportBodyVersion = artifactActionId === ARTIFACT_EXPORT_ACTION_ID_V1 && 'destination' in artifactInput && 'bodyVersion' in artifactInput
            ? artifactInput.bodyVersion : undefined;
          const opened = await deps.artifactAction({ actionId: 'artifact.get', input: { artifactId: artifactInput.artifactId,
            ...(exportBodyVersion !== undefined ? { revision: { bodyVersion: exportBodyVersion } } : {}) },
            readOnly: true, context: ctx, ...(ctx.signal ? { signal: ctx.signal } : {}),
            ...(retainOpenedArtifact ? { artifactContinuation: {
              actionId: artifactActionId,
              retain: (run: NonNullable<typeof continueOpenedArtifact>) => { continueOpenedArtifact = run; },
            } } : {}),
            // A Delete goes on without the content; the stored kind then feeds the same rules.
            ...(artifactActionId === 'artifact.delete'
              ? { retainLockedArtifact: (artifact: LockedArtifactDocumentV1) => { lockedArtifact = artifact; } } : {}) });
          const refusal = readActionFailureEnvelope(opened);
          const lockedKind = typeof lockedArtifact?.header.kind === 'string' ? readArtifactKindFromHintV1(lockedArtifact.header.kind) : null;
          if (refusal && !lockedKind) return refusal;
          const admitted = ArtifactActionOutputSchemasV1['artifact.get'].safeParse(refusal
            ? { artifact: { ...lockedArtifact, header: { kind: lockedKind } } } : opened);
          if (!admitted.success || admitted.data.artifact && admitted.data.artifact.artifactId !== artifactInput.artifactId)
            return invalidActionOutputFailure(admitted.success ? undefined : admitted.error);
          if (!admitted.data.artifact) return { ok: false, errorCode: 'not_found', error: 'No document with this id was found.' };
          const current = admitted.data.artifact;
          const policy = getArtifactKindPolicyV1(current.header.kind);
          // The write can name another kind than the stored document has.
          const typedRefusal = artifactActionId === 'artifact.update'
            ? refuseGenericTypedArtifactWriteV1(artifactActionId, current.header.kind, ctx) : null;
          if (typedRefusal) return typedRefusal;
          if (!reviewAdmitted && restoresTypedArtifactV1(artifactActionId, current.header.kind, ctx))
            return { ok: false, errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required', effectAttempted: false };
          if (artifactActionId === 'artifact.delete') admittedDeleteKind = typeof current.header.kind === 'string' ? current.header.kind : null;
          const ownerDelete = artifactActionId === 'artifact.delete' && canDeleteArtifactV1(current) && policy.ownerDeleteAllowed;
          if (isViewDefinitionWrite && current.header.kind !== ANALYTICS_VIEW_ARTIFACT_KIND_V1) return internalKindRefusal;
          if ((!policy.browserListed && !ownerDelete && !isViewDefinitionWrite) || isNoticeUpdateInput) {
            const notice = readOwnedNotice(current);
            if (!isNoticeUpdateInput || !notice || notice.status !== 'open'
              || !('body' in artifactInput)
              || !('header' in artifactInput)) return internalKindRefusal;
            const updated = readAccountNoticeArtifactV1({ header: artifactInput.header, body: artifactInput.body });
            const recoveredHealth = notice.kind === ACCOUNT_NOTICE_ARTIFACT_KIND_V1
              && notice.healthPhase === 'recovered' && !notice.resolved;
            const settleRecovery = recoveredHealth && updated?.resolved === true
              && typeof current.body === 'string' && typeof artifactInput.body === 'string'
              && sameStrictJsonValue(JSON.parse(artifactInput.body), {
                ...AccountNoticeArtifactBodyV1Schema.parse(JSON.parse(current.body)), resolved: true });
            if (recoveredHealth && !settleRecovery || !settleRecovery && artifactInput.body !== current.body) return internalKindRefusal;
            const resolved = settleRecovery ? { resolved: true } : {};
            const dismiss = sameStrictJsonValue(artifactInput.header, { ...current.header, ...resolved, status: 'dismissed' });
            const markRead = notice.kind === ACCOUNT_NOTICE_ARTIFACT_KIND_V1 && !notice.resolved
              && canAcknowledgeAccountNoticeV1(notice) && notice.readAt === undefined
              && updated?.readAt !== undefined
              && sameStrictJsonValue(artifactInput.header, { ...current.header, ...resolved, readAt: updated.readAt });
            if (!dismiss && !markRead) return internalKindRefusal;
          }
          ctx.signal?.throwIfAborted();
          if (ownerDelete && current.header.kind === WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 && !isWorkflowPublicationHeaderV1(current.header)) {
            if (!deps.workflowAction) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
            const { artifactId, expectedRevision } = ArtifactDeleteInputV1Schema.parse(artifactInput);
            const deleted = await deps.workflowAction({
              actionId: WORKFLOW_DEFINITION_DELETE_ACTION_ID_V1,
              input: { definitionId: artifactId }, context: ctx, signal: ctx.signal,
              admittedArtifactDeleteRevision: expectedRevision,
              ...(lockedArtifact ? { lockedArtifact } : {}),
            });
            const failure = readActionFailureEnvelope(deleted);
            if (failure) return failure;
            const result = WorkflowActionOutputSchemasV1[WORKFLOW_DEFINITION_DELETE_ACTION_ID_V1].safeParse(deleted);
            if (!result.success || result.data.definitionId !== artifactId)
              return invalidActionOutputFailure(result.success ? undefined : result.error);
            return { ok: true, result: { artifactId, deleted: result.data.deleted } };
          }
        }
        const invocation = { input: artifactInput, context: ctx, ...(ctx.signal ? { signal: ctx.signal } : {}) };
        const result = continueOpenedArtifact
          ? await continueOpenedArtifact(artifactInput)
          : await deps.artifactAction(artifactActionId === ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1 ? {
            ...invocation, actionId: artifactActionId,
            acceptanceActor: readNonPersonAcceptanceActorV1(readInitiatingActionCallerV1(ctx.approvedActionReplay?.origin?.caller ?? ctx.actionCaller)),
          } : {
            ...invocation, actionId: artifactActionId,
            ...(admittedDeleteKind !== undefined ? { admittedDeleteKind } : {}),
            ...(artifactActionId === 'artifact.get' && hostInternal && ctx.artifactReadOnly ? { readOnly: true as const } : {}),
          });
        const refusal = readActionFailureEnvelope(result);
        if (refusal) return refusal;
        const approval = ActionApprovalRequestCreatedResultSchema.safeParse(result);
        if (approval.success) return { ok: true, result: approval.data };
        if (artifactActionId === 'artifact.get') {
          const opened = ArtifactActionOutputSchemasV1['artifact.get'].parse(result);
          if (opened.artifact && !isAddressedArtifactReadAllowedV1(opened.artifact)
            && (hostOptions?.artifactGetAudience === 'addressed' || !readOwnedNotice(opened.artifact))) return internalKindRefusal;
          return { ok: true, result: opened };
        }
        if (artifactActionId === 'artifact.list') {
          const page = ArtifactActionOutputSchemasV1['artifact.list'].parse(result);
          // Hosts select public membership before paging. Only explicit private
          // approval discovery needs the caller's own-Account admission here.
          return { ok: true, result: { ...page, items: page.items.filter(item => !isApprovalArtifactKindV1(item.header.kind)
            || typeof item.header.kind === 'string' && requestedApprovalKinds.has(item.header.kind)
              && item.access === 'owner' && item.ownerAccountId === noticeAccountId) } };
        }
        return { ok: true, result: ArtifactActionOutputSchemasV1[artifactActionId].parse(result) };
      }

      if (actionId === STORE_ADOPT_ACTION_ID_V1) {
        if (!deps.registryActionExecute || !deps.artifactAction || !deps.randomUUID) {
          return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
        }
        const requester = ctx.externalActionExecutionAuthorization?.binding;
        const accountId = requester?.accountId ?? ctx.expectedAccountId ?? ctx.runtimeAccountId;
        const serverId = ctx.serverId ?? requester?.serverIdentityId;
        if (!serverId || !accountId) return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
        const input = parsed.data as z.infer<typeof StoreAdoptInputV1Schema>;
        const { kind, source, replaceArtifactId, discardChanges, expectedRevision } = input;
        // A copy can already steer work (a Role, a Preset, an approval profile), so a person decides when an Agent changes it.
        if (replaceArtifactId && !reviewAdmitted && (isAgentCaller(ctx) || ctx.surface === 'mcp')) {
          return { ok: false, errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required', effectAttempted: false };
        }
        const use = replaceArtifactId ? undefined : captureStoreCommunityUseV1(source, deps, ctx);
        const read = completeActionResult(await deps.registryActionExecute({
          actionId: REGISTRY_ITEMS_READ_ACTION_ID_V1, input: { kind, ...source }, context: ctx,
          onReadSources: use?.onReadSources,
        }));
        if (!read.ok) return read;
        const listing = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[REGISTRY_ITEMS_READ_ACTION_ID_V1].safeParse(read.result);
        if (!listing.success) return invalidActionOutputFailure(listing.error);
        if (replaceArtifactId && kind !== 'asset') {
          const opened = await deps.artifactAction({ actionId: 'artifact.get', input: { artifactId: replaceArtifactId }, context: ctx,
            ...(ctx.signal ? { signal: ctx.signal } : {}) });
          const unreadable = readActionFailureEnvelope(opened);
          if (unreadable) return unreadable;
          const held = ArtifactActionOutputSchemasV1['artifact.get'].safeParse(opened);
          if (!held.success) return invalidActionOutputFailure(held.error);
          if (!held.data.artifact) return { ok: false, errorCode: 'not_found', error: 'not_found' };
          const lineage = readStoreArtifactCopyLineageV1(held.data.artifact.header);
          if (!lineage || lineage.memberKey || lineage.source.sourceId !== source.sourceId || lineage.source.itemId !== source.itemId) {
            return { ok: false, errorCode: 'listing_unavailable', error: 'listing_unavailable' };
          }
          if (source.version === lineage.source.version) {
            return { ok: false, errorCode: 'listing_unavailable', error: 'listing_unavailable', effectAttempted: false };
          }
          const checked = completeActionResult(await deps.registryActionExecute({
            actionId: REGISTRY_UPDATES_CHECK_ACTION_ID_V1, input: { kind, source: lineage.source }, context: ctx,
          }));
          if (!checked.ok) return checked;
          const observation = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[REGISTRY_UPDATES_CHECK_ACTION_ID_V1].safeParse(checked.result);
          if (!observation.success) return invalidActionOutputFailure(observation.error);
          const upstream = observation.data.results[0]?.upstream;
          if (!isRegistryVersionUpdateV1(upstream, source.version)) {
            return { ok: false, errorCode: 'listing_unavailable', error: 'listing_unavailable',
              ...(upstream?.state === 'unchecked' ? { details: { status: upstream.reason } } : {}), effectAttempted: false };
          }
          const next = replaceStoreItemCopyV1({ kind, source, discardChanges, expectedRevision },
            listing.data.item, held.data.artifact, lineage, { serverId, accountId });
          if (!next) return { ok: false, errorCode: 'listing_unavailable', error: 'listing_unavailable' };
          if (next.state === 'changed') return { ok: false, errorCode: 'store_copy_changed', error: 'store_copy_changed',
            details: { revision: next.revision }, effectAttempted: false };
          ctx.signal?.throwIfAborted();
          const updated = await deps.artifactAction({ actionId: ARTIFACT_UPDATE_ACTION_ID_V1, input: next.update, context: ctx,
            ...(ctx.signal ? { signal: ctx.signal } : {}) });
          return readActionFailureEnvelope(updated) ?? { ok: true, result: { artifactId: replaceArtifactId } };
        }
        const registerPreset = kind === 'launchProfile' ? deps.profileActionExecute : undefined;
        const artifactId = kind === 'launchProfile'
          ? await deps.allocateLibraryArtifactId?.(ctx) ?? deps.randomUUID()
          : kind === 'widget' || kind === 'board' ? deps.randomUUID() : undefined;
        const copy = materializeStoreItemCopyV1(input, listing.data.item, artifactId, { serverId, accountId });
        if (!copy) return { ok: false, errorCode: 'listing_unavailable', error: 'listing_unavailable' };
        ctx.signal?.throwIfAborted();
        const created = await deps.artifactAction({ actionId: ARTIFACT_CREATE_ACTION_ID_V1, input: copy, context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}) });
        const refusal = readActionFailureEnvelope(created);
        if (refusal) return refusal;
        const receipt = ArtifactActionOutputSchemasV1[ARTIFACT_CREATE_ACTION_ID_V1].safeParse(created);
        if (!receipt.success || (copy.artifactId !== undefined && receipt.data.artifactId !== copy.artifactId)) {
          return invalidActionOutputFailure(receipt.success ? undefined : receipt.error);
        }
        if (registerPreset) {
          const registered = await registerPreset({ actionId: PROFILE_CREATE_ACTION_ID_V1, artifact: receipt.data }, ctx);
          if (!registered.ok) return { ...registered, effectAttempted: true };
          const saved = PROFILE_ACTION_OUTPUT_SCHEMAS_V1[PROFILE_CREATE_ACTION_ID_V1].safeParse(registered.result);
          if (!saved.success) return { ...invalidActionOutputFailure(saved.error), effectAttempted: true };
          if (saved.data.status !== 'updated') {
            const code = saved.data.status === 'conflict' ? 'version_mismatch' : saved.data.reason;
            return { ok: false, errorCode: code, error: code, details: saved.data, effectAttempted: true };
          }
        }
        await use?.record();
        return { ok: true, result: { artifactId: receipt.data.artifactId } };
      }

      const workflowActionId = isActionFamilyId(actionId, WorkflowActionIdV1Schema) ? actionId : null;
      if (workflowActionId !== null) {
        const workflowAction = deps.workflowAction;
        if (!workflowAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const common = {
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        };
        // Keep the schema lookup correlated with the discriminant at the host
        // port. A dynamic union lookup loses that relationship in TypeScript
        // and would weaken the typed Workflow executor contract.
        const workflowId = workflowActionId;
        const result = await (async () => {
          switch (workflowId) {
            case WORKFLOW_STORE_ACTION_IDS_V1.adopt:
            case WORKFLOW_STORE_ACTION_IDS_V1.check:
            case WORKFLOW_STORE_ACTION_IDS_V1.version:
            case WORKFLOW_STORE_ACTION_IDS_V1.apply: {
              if (!deps.registryActionExecute || !deps.randomUUID) return { ok: false as const, errorCode: 'unsupported_action', error: `unsupported_action:${workflowId}` };
              // Child operations consume this invocation's admitted requester context;
              // the Account Artifact and registry ports retain their own storage/network boundaries.
              const requireResult = (value: unknown) => {
                const failure = readActionFailureEnvelope(value);
                if (failure) throw createActionExecuteFailureError(failure);
                return value;
              };
              const allocateLibraryArtifactId = deps.allocateLibraryArtifactId;
              const ports: WorkflowStorePorts = {
                newId: deps.randomUUID,
                allocateLibraryArtifactId: allocateLibraryArtifactId ? () => allocateLibraryArtifactId(ctx) : undefined,
                getArtifact: async artifactId => {
                  const artifactAction = deps.artifactAction;
                  if (!artifactAction) throw createActionExecuteFailureError({
                    ok: false, errorCode: 'unsupported_action', error: 'unsupported_action', effectAttempted: false,
                  });
                  return ArtifactActionOutputSchemasV1[ARTIFACT_GET_ACTION_ID_V1].parse(requireResult(
                    await artifactAction({ actionId: ARTIFACT_GET_ACTION_ID_V1, input: { artifactId }, ...common, readOnly: true }))).artifact;
                },
                createPrompt: async (prompt, artifactId, source) => {
                  const artifactAction = deps.artifactAction;
                  if (!artifactAction) throw createActionExecuteFailureError({
                    ok: false, errorCode: 'unsupported_action', error: 'unsupported_action', effectAttempted: false,
                  });
                  const now = Date.now();
                  const header = { kind: PROMPT_DOC_ARTIFACT_KIND_V2, v: 1, title: prompt.title, origin: 'imported' };
                  const body = JSON.stringify({ v: 1, markdown: prompt.markdown, createdAtMs: now, updatedAtMs: now });
                  const baseContentHash = hashWave2StoreCopyContentV1('prompt', { artifactId, header, body });
                  if (!baseContentHash) throw new Error('invalid_payload');
                  const input = { artifactId, body,
                    header: { ...header, storeCopy: { lineage: { source, memberKey: prompt.key, baseContentHash } } } };
                  const refusal = readActionAccountChangeRefusalV1(ARTIFACT_CREATE_ACTION_ID_V1, input, ctx);
                  if (refusal) throw createActionExecuteFailureError(refusal);
                  ctx.signal?.throwIfAborted();
                  const receipt = ArtifactActionOutputSchemasV1[ARTIFACT_CREATE_ACTION_ID_V1].parse(requireResult(
                    await artifactAction({ actionId: ARTIFACT_CREATE_ACTION_ID_V1, input, context: ctx, signal: ctx.signal })));
                  if (receipt.artifactId !== artifactId) throw createActionExecuteFailureError(invalidActionOutputFailure());
                  const saved = await ports.getArtifact(artifactId);
                  const lineage = readStoreArtifactCopyLineageV1(saved?.header);
                  if (saved?.header.kind !== PROMPT_DOC_ARTIFACT_KIND_V2 || lineage?.memberKey !== prompt.key
                      || !sameStrictJsonValue(lineage.source, source)) {
                    throw createActionExecuteFailureError({ ok: false, errorCode: 'currentness_conflict', error: 'currentness_conflict' });
                  }
                  return async () => {
                    requireResult(await artifactAction({ actionId: ARTIFACT_DELETE_ACTION_ID_V1, context: ctx,
                      input: { artifactId, expectedRevision: receipt.revision }, admittedDeleteKind: PROMPT_DOC_ARTIFACT_KIND_V2 }));
                  };
                },
                executeRegistry: async (id, input) => completeActionResult(await deps.registryActionExecute!({ actionId: id, input, context: ctx })),
                getWorkflowDefinition: async ({ definitionId, signal }) => WorkflowDefinitionGetResultV1Schema.parse(requireResult(
                  workflowAction.readStoredDefinition
                    ? await workflowAction.readStoredDefinition({ definitionId, context: common.context, ...(signal ?? ctx.signal ? { signal: signal ?? ctx.signal } : {}) })
                    : await workflowAction({ actionId: WORKFLOW_DEFINITION_GET_ACTION_ID_V1, input: { definitionId }, ...common }))),
                createWorkflowDefinition: async ({ signal: _signal, ...input }) => WorkflowActionOutputSchemasV1['workflow.definition.create'].parse(requireResult(
                  readActionAccountChangeRefusalV1('workflow.definition.create', input, ctx) ?? await workflowAction({ actionId: 'workflow.definition.create', input: WorkflowActionInputSchemasV1['workflow.definition.create'].parse(input), ...common }))),
                deleteWorkflowDefinition: async input => {
                  requireResult(await workflowAction({ actionId: 'workflow.definition.delete', input, ...common }));
                },
                updateWorkflowDefinition: async ({ signal: _signal, ...input }) => WorkflowActionOutputSchemasV1['workflow.definition.create'].parse(requireResult(
                  await workflowAction({ actionId: 'workflow.definition.update', input: WorkflowActionInputSchemasV1['workflow.definition.update'].parse(input), ...common }))),
              };
              switch (workflowId) {
                case WORKFLOW_STORE_ACTION_IDS_V1.adopt: {
                  const input = WorkflowActionInputSchemasV1[workflowId].parse(parsed.data);
                  const use = captureStoreCommunityUseV1(input.source, deps, ctx);
                  const receipt = await adoptStoreWorkflow(input.source, {
                    ...ports,
                    executeRegistry: async (id, input) => completeActionResult(await deps.registryActionExecute!({
                      actionId: id, input, context: ctx, onReadSources: use.onReadSources,
                    })),
                  }, input.setup);
                  await use.record();
                  return { definitionId: receipt.definitionId, ...(input.setup ? { receipt } : {}) };
                }
                case WORKFLOW_STORE_ACTION_IDS_V1.check:
                  return checkStoreCopyUpdate({ ...WorkflowActionInputSchemasV1[workflowId].parse(parsed.data), ports, signal: ctx.signal });
                case WORKFLOW_STORE_ACTION_IDS_V1.version:
                  return readStoreCopyWorkflowVersion({ ...WorkflowActionInputSchemasV1[workflowId].parse(parsed.data), ports, signal: ctx.signal });
                case WORKFLOW_STORE_ACTION_IDS_V1.apply:
                  return applyStoreCopyWorkflowUpdate({ ...WorkflowActionInputSchemasV1[workflowId].parse(parsed.data), ports, signal: ctx.signal });
              }
            }

            case WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1:
              return workflowAction({ actionId: workflowId,
                input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common,
                captureDefinition: resolvedContext => captureWorkflowDefinitionV1(parsed.data, resolvedContext, deps,
                  (reviewId, reviewContext) => executeHostChild('review.get', { reviewId }, reviewContext), executeHostChild) });
            case 'workflow.validate':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1:
            case WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1:
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>),
                ...common, context: withOrdinaryChildAction(ctx) });
            case 'workflow.run.start':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common,
                readReviewRecord: deps.reviewRecords
                  ? (reviewId, caller) => deps.reviewRecords!(caller).read(reviewId, caller.signal)
                  : undefined,
                readReviewDocumentEdition: (subject, caller) => readReviewDocumentEditionV1(subject, caller, executeHostChild) });
            case WORKFLOW_ACTIVITY_LIST_ACTION_ID_V1:
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.run.list':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.run.summaries':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.run.get':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.run.read_state.set':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.run.wait':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case WORKFLOW_RUN_EDIT_ACTION_ID_V1:
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.run.pause':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.run.update':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.run.resume':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.run.cancel':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case WORKFLOW_RUN_HANDOVER_ACTION_ID_V1:
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.run.invocations.list':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.run.invocations.get':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.run.invocations.retry':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.run.invocations.publish_draft':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.run.invocations.complete_review':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.run.delete':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.definition.list':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.definition.get':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.definition.create':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.definition.update':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.definition.edit':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.definition.delete':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.definition.import':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.definition.export':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.subjects.list':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.trigger.list':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.trigger.add':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.trigger.update':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.trigger.remove':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            case 'workflow.trigger.run_now':
              return workflowAction({ actionId: workflowId, input: (parsed.data as z.infer<(typeof WorkflowActionInputSchemasV1)[typeof workflowId]>), ...common });
            default:
              workflowId satisfies never;
              throw new Error('unreachable_workflow_action');
          }
        })();
        const failure = readActionFailureEnvelope(result);
        if (!failure) return { ok: true, result };
        // Host review precedes Workflow admission; keep its carried preview for
        // the caller's existing confirmation presenter.
        if (failure.errorCode === 'action_interactive_review_required') return failure;
        // A manual start may refuse a Preset using the requesting Account's catalog.
        if (workflowId === WORKFLOW_RUN_START_ACTION_ID_V1 && failure.errorCode === 'profile_launch_unavailable') return failure;
        if (workflowId === WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1 && readRecord(parsed.data).kind === 'session') return failure;
        const workflowFailure = WorkflowActionFailureV1Schema.safeParse(failure);
        if (workflowFailure.success) return workflowFailure.data;
        // Check now can carry a typed refusal from the Broker responsible for the saved check.
        if (workflowId === WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID) return failure;
        const projectedCode = failure.errorCode === 'invalid_parameters' ? 'invalid_parameters' : 'action_failed';
        return readProjectedExternalActionHttpFailureV1(failure) ?? {
          ok: false, errorCode: projectedCode, error: projectedCode,
          ...(failure.requestId === undefined ? {} : { requestId: failure.requestId }),
          ...(failure.effectAttempted === undefined ? {} : { effectAttempted: failure.effectAttempted }),
          ...(failure.failureCause === undefined ? {} : { failureCause: failure.failureCause }),
        };
      }

      const occurrenceId = isActionFamilyId(actionId, AutomationOccurrenceActionIdSchema) ? actionId : null;
      if (occurrenceId !== null) {
        if (!deps.automationOccurrenceAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        const result = await deps.automationOccurrenceAction({ actionId: occurrenceId,
          input: (parsed.data as z.infer<(typeof AutomationOccurrenceInputSchemas)[typeof occurrenceId]>), context: ctx });
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }

      const automationConversationActionId = isActionFamilyId(actionId, AutomationConversationActionIdV1Schema) ? actionId : null;
      if (automationConversationActionId !== null) {
        if (!deps.automationConversationAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        if (
          ctx.actionCaller?.kind !== 'plugin'
          || typeof ctx.actionCaller.contributionLocalId !== 'string'
          || ctx.actionCaller.contributionLocalId.trim().length === 0
          || !ctx.actionCaller.materialization
          || ctx.actionCaller.materialization.pluginId !== ctx.actionCaller.pluginId
        ) {
          return {
            ok: false,
            errorCode: 'plugin_action_caller_required',
            error: 'plugin_action_caller_required',
          };
        }
        const result = await deps.automationConversationAction({
          actionId: automationConversationActionId,
          input: (parsed.data as z.infer<(typeof AutomationConversationActionInputSchemasV1)[typeof automationConversationActionId]>),
          caller: ctx.actionCaller,
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        const failure = readActionFailureEnvelope(result);
        return failure ?? { ok: true, result };
      }

      // Home customization shares the global policy and terminal output boundary.
      // Account Artifact and semantic owners supply their typed refusal codes.
      if ((HOME_HUB_LAYOUT_ACTION_IDS as readonly string[]).includes(actionId)) {
        if (actionId !== 'home.reachNudge.dismiss') {
          if (!deps.homeHubArtifacts) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          try {
            if (actionId === 'home.hub.layout.update') {
              const { intent } = (parsed.data as z.infer<typeof HomeHubLayoutUpdateInputSchema>);
              if (intent.kind === 'group_inputs' || intent.kind === 'group_add'
                || (intent.kind === 'group_create' && Object.keys(intent.context ?? {}).length > 0)) {
                const scope = deps.widgetAccountScope?.();
                if (!scope) return { ok: false, errorCode: 'widget_scope_unavailable', error: 'widget_scope_unavailable' };
                const surface = { serverId: scope.serverId, accountId: scope.accountId, owner: { kind: 'home' as const } };
                const admitted = await readWidgetActionSurfaceAdmissionV1(deps, surface, ctx, { readPlacement: true });
                if (!admitted.ok) return admitted;
                if (!admitted.read?.canEdit) return { ok: false, errorCode: 'widget_edit_denied', error: 'widget_edit_denied' };
                const refusal = await admitWidgetGroupConfigurationV1(deps, admitted.read, intent, ctx);
                if (refusal) return refusal;
              }
              const widgetIntent = intent.kind === 'add' ? { ...intent, kind: 'widget_add' as const }
                : intent.kind === 'inputs' ? { ...intent, kind: 'widget_inputs' as const }
                : intent.kind === 'size' ? { ...intent, kind: 'widget_size' as const } : intent;
              if (widgetIntent.kind === 'widget_add' || widgetIntent.kind === 'widget_size' || widgetIntent.kind === 'widget_inputs') {
                const scope = deps.widgetAccountScope?.();
                if (!scope) return { ok: false, errorCode: 'widget_scope_unavailable', error: 'widget_scope_unavailable' };
                const surface = { serverId: scope.serverId, accountId: scope.accountId, owner: { kind: 'home' as const } };
                const read = widgetIntent.kind !== 'widget_add'
                  ? WidgetSurfaceReadV1Schema.parse(await readWidgetActionSurfacePortV1(deps, surface)!.read(surface, ctx, ctx.signal)) : undefined;
                const original = widgetIntent.kind === 'widget_add' ? widgetIntent.instance
                  : read?.instances.find(value => value.instance.id === widgetIntent.instanceId)?.instance;
                const instance = widgetIntent.kind === 'widget_inputs' && original ? { ...original,
                  bindings: setWidgetInputBindingsV1(original.bindings, widgetIntent.bindings, widgetIntent.paths) } : original;
                if (!instance) return { ok: false, errorCode: 'widget_instance_not_found', error: 'widget_instance_not_found' };
                const ref = { surface, instanceId: instance.id };
                if (widgetIntent.kind === 'widget_add' || widgetIntent.kind === 'widget_inputs') {
                  const refusal = await admitWidgetInstanceConfigurationV1(deps, ref, instance, ctx);
                  if (refusal) return refusal;
                }
                if (widgetIntent.kind === 'widget_inputs') return { ok: true, result: await deps.homeHubArtifacts.apply(intent, ctx.signal) };
                const admission = await admitWidgetInstanceSizeV1(deps, ref, instance, widgetIntent.size, ctx);
                if ('ok' in admission) return admission;
                return { ok: true, result: await deps.homeHubArtifacts.apply({ ...intent,
                  ...(admission.size ? { size: admission.size } : {}) }, ctx.signal) };
              }
            }
            const result = actionId === 'home.hub.layout.get'
              ? await deps.homeHubArtifacts.describe(await deps.homeHubArtifacts.read(ctx.signal), ctx.signal)
              : await deps.homeHubArtifacts.apply((parsed.data as z.infer<typeof HomeHubLayoutUpdateInputSchema>).intent, ctx.signal);
            return { ok: true, result };
          } catch (error) {
            if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
              return { ok: false, errorCode: error.code, error: error.message };
            }
            throw error;
          }
        }
        if (!deps.homeHubLayoutAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        const result = await deps.homeHubLayoutAction({ actionId: actionId as HomeHubLayoutActionId, input: parsed.data, context: ctx, ...(ctx.signal ? { signal: ctx.signal } : {}) });
        const failure = readActionFailureEnvelope(result);
        return failure ?? { ok: true, result };
      }
      const scopeActionId = isActionFamilyId(actionId, ScopeActionIdSchema) ? actionId : null;
      const diagnosticsActionId = isActionFamilyId(actionId, DiagnosticsActionIdSchema) ? actionId : null;
      if (diagnosticsActionId !== null) {
        return completeActionResult(deps.diagnosticsAction
          ? await deps.diagnosticsAction({ actionId: diagnosticsActionId, input: parsed.data, context: ctx })
          : { status: 'unavailable' });
      }
      if (scopeActionId !== null) {
        if (!deps.scopeAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        return completeActionResult(await deps.scopeAction({ actionId: scopeActionId, input: parsed.data, context: ctx }));
      }
      const sessionBoardActionId = isActionFamilyId(actionId, SessionBoardActionIdV1Schema) ? actionId : null;
      const pendingClientResult = await dispatchSessionPendingClientAction({ actionId, parsed, ctx, deps });
      if (pendingClientResult) return pendingClientResult;
      if (actionId === 'session.pending.next') {
        return completeActionResult(deps.nextPendingSession
          ? await deps.nextPendingSession(ctx)
          : { status: 'unavailable', reason: 'no_navigation_host' });
      }
      if (actionId === 'session.pending.action.set') {
        if (!deps.sessionPendingActionSet) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
        return completeActionResult(await deps.sessionPendingActionSet({
          ...(parsed.data as z.infer<typeof SessionPendingActionSetInputV1Schema>), context: ctx,
        }));
      }
      if (actionId === 'session.pending.withdraw') {
        if (!deps.sessionPendingWithdraw) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
        const answerRefusal = refuseApprovalAnswerChange((parsed.data as z.infer<typeof SessionPendingWithdrawInputV1Schema>).localId);
        if (answerRefusal) return answerRefusal;
        return completeActionResult(await deps.sessionPendingWithdraw({
          ...(parsed.data as z.infer<typeof SessionPendingWithdrawInputV1Schema>), context: ctx,
        }));
      }
      if (actionId === 'session.pending.sendNow') {
        if (!deps.sessionPendingSendNow) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
        return completeActionResult(await deps.sessionPendingSendNow({
          ...(parsed.data as import('./actionSpecs.js').AdmittedActionInputById['session.pending.sendNow']), context: ctx,
        }));
      }
      if (actionId === 'session.pending.requeue') {
        if (!deps.sessionPendingRequeue) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
        return completeActionResult(await deps.sessionPendingRequeue({
          ...(parsed.data as z.infer<typeof SessionPendingDeliveryRecoveryInputV1Schema>), context: ctx,
        }));
      }
      if (actionId === 'session.pending.markHandled') {
        if (!deps.sessionPendingMarkHandled) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
        return completeActionResult(await deps.sessionPendingMarkHandled({
          ...(parsed.data as z.infer<typeof SessionPendingMarkHandledInputV1Schema>), context: ctx,
        }));
      }
      if (actionId === 'session.pending.dismiss' || actionId === 'session.pending.sendAsNew') {
        const recover = actionId === 'session.pending.dismiss' ? deps.sessionPendingDismiss : deps.sessionPendingSendAsNew;
        if (!recover) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
        return completeActionResult(await recover({
          ...(parsed.data as z.infer<typeof SessionPendingDeliveryRecoveryInputV1Schema>), context: ctx,
        }));
      }
      if (actionId === 'session.pending.resetStart.set') {
        if (!deps.sessionPendingResetStartSet) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
        return completeActionResult(await deps.sessionPendingResetStartSet({
          ...(parsed.data as z.infer<typeof PendingResetStartSetInputV1Schema>), context: ctx,
        }));
      }
      if (actionId === 'session.pending.resetStart.cancel') {
        if (!deps.sessionPendingResetStartCancel) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
        return completeActionResult(await deps.sessionPendingResetStartCancel({
          ...(parsed.data as z.infer<typeof PendingResetStartCancelInputV1Schema>), context: ctx,
        }));
      }
      if (actionId === 'ui.command_palette.list' || actionId === 'ui.command_palette.invoke') {
        if (!deps.uiCommandPaletteAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        return await deps.uiCommandPaletteAction({ actionId, input: parsed.data, context: withOrdinaryChildAction(ctx) });
      }
      if (actionId === 'ui.pet.choose') {
        return deps.uiPetChooseAction
          ? await deps.uiPetChooseAction({ input: (parsed.data as z.infer<typeof PetChooseInputV1Schema>), context: ctx })
          : clientActionUnavailable(actionId);
      }
      if (actionId === PET_IMPORT_ACTION_ID_V1) {
        return deps.petAction ? await deps.petAction({ actionId, input: parsed.data as z.infer<typeof PetImportInputV1Schema>, context: ctx })
          : clientActionUnavailable(actionId);
      }
      if (actionId === PET_DELETE_ACTION_ID_V1) {
        return deps.petAction ? await deps.petAction({ actionId, input: parsed.data as z.infer<typeof AccountPetDeleteRequestV1Schema>, context: ctx })
          : clientActionUnavailable(actionId);
      }
      if (actionId === 'account.home_continuation.invoke') {
        return deps.accountHomeContinuationAction
          ? await deps.accountHomeContinuationAction({ actionId, input: (parsed.data as z.infer<typeof AccountHomeContinuationInputV1Schema>), context: ctx })
          : { ok: false, errorCode: 'unsupported_action', error: 'current_account_continuation_not_mounted' };
      }
      if (isCurrentUiContextActionId(actionId)) {
        return deps.uiCurrentContextAction
          ? await deps.uiCurrentContextAction({ actionId, input: parsed.data, context: withOrdinaryChildAction(ctx) })
          : { ok: false, errorCode: 'unsupported_action', error: 'current_ui_context_not_mounted' };
      }
      if (actionId === 'ui.find') {
        return deps.uiFindAction
          ? await deps.uiFindAction({ actionId, input: parsed.data, context: ctx })
          : completeActionResult({ status: 'unavailable', reason: 'noClient' });
      }
      if (actionId === 'ui.prompts.picker.open') {
        return deps.uiPromptPickerOpen
          ? await deps.uiPromptPickerOpen({ actionId, input: parsed.data as z.infer<typeof UiPromptPickerOpenInputSchema>, context: ctx })
          : completeActionResult({ status: 'unavailable', reason: 'noClient' });
      }
      if (actionId === 'ui.prompts.picker.select') {
        return deps.uiPromptPickerAction
          ? await deps.uiPromptPickerAction({ actionId, input: parsed.data as z.infer<typeof UiPromptPickerSelectInputSchema>, context: ctx })
          : clientActionUnavailable(actionId);
      }
      if (actionId === 'ui.prompts.picker.apply') {
        return deps.uiPromptPickerAction
          ? await deps.uiPromptPickerAction({ actionId, input: parsed.data as z.infer<typeof UiPromptPickerApplyInputSchema>, context: ctx })
          : clientActionUnavailable(actionId);
      }
      if (actionId === 'ui.prompts.history') {
        return deps.uiPromptHistory
          ? await deps.uiPromptHistory({ actionId, input: parsed.data as z.infer<typeof UiPromptHistoryInputSchema>, context: ctx })
          : clientActionUnavailable(actionId);
      }
      if (actionId === 'session.messages.pins') {
        return deps.sessionMessagePinsAction
          ? await deps.sessionMessagePinsAction({ actionId, input: parsed.data as z.infer<typeof SessionMessagePinsInputSchema>, context: ctx })
          : clientActionUnavailable(actionId);
      }
      if (sessionBoardActionId !== null) {
        if (!deps.sessionBoardAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        let boardInput = admittedInput as z.infer<(typeof SESSION_BOARD_ACTION_INPUT_SCHEMAS_V1)[typeof sessionBoardActionId]>;
        if (sessionBoardActionId === 'session.board.item.upsert') {
          const upsert = SessionBoardItemUpsertInputV1Schema.parse(visualAdmission
            ? { ...boardInput, item: visualAdmission.effectiveItem } : boardInput);
          if (!('item' in upsert)) return { ok: false, errorCode: 'session_board_invalid', error: 'session_board_invalid' };
          boardInput = upsert;
          // Creation supplies the whole configured widget rectangle. Existing
          // native item edits retain their independent width/height contract.
          if (upsert.expectedItemRevision === null && upsert.item.source.kind === 'widget') {
            const scope = deps.widgetAccountScope?.();
            const sessionId = upsert.sessionId ?? ctx.defaultSessionId;
            if (!scope || !sessionId) return { ok: false, errorCode: 'widget_scope_unavailable', error: 'widget_scope_unavailable' };
            const surface = { serverId: scope.serverId, accountId: scope.accountId, owner: { kind: 'sessionBoard' as const, sessionId } };
            const scopeRefusal = await admitWidgetActionSurfaceV1(deps, surface, ctx);
            if (scopeRefusal) return scopeRefusal;
            const instance = upsert.item.source.instance;
            const ref = { surface, instanceId: instance.id };
            const configurationRefusal = await admitWidgetInstanceConfigurationV1(deps, ref, instance, ctx);
            if (configurationRefusal) return configurationRefusal;
            if (sessionBoardActionUsesLayoutV1(sessionBoardActionId, upsert)) {
              const placement = upsert.placement;
              if (!placement) return { ok: false, errorCode: 'widget_placement_required', error: 'widget_placement_required' };
              const height = upsert.item.height.mode === 'fixed' ? upsert.item.height.size : upsert.item.height.fallback;
              const requested = placement.width === undefined ? undefined : WIDGET_SIZE_ORDER_V1.find(size => {
                const footprint = getWidgetSizeFootprintV1('sessionBoard', size);
                return footprint !== undefined && footprint.width === placement.width && footprint.height === height;
              });
              if (placement.width !== undefined && !requested) return { ok: false, errorCode: 'widget_size_unsupported', error: 'widget_size_unsupported' };
              const admission = await admitWidgetInstanceSizeV1(deps, ref, instance, requested, ctx);
              if ('ok' in admission) return admission;
              const rectangle = admission.size && materializeSessionBoardWidgetCreationFootprintV1(upsert, admission.size);
              if (!rectangle) return { ok: false, errorCode: 'widget_size_unsupported', error: 'widget_size_unsupported' };
              boardInput = rectangle;
            }
          }
        }
        const result = await deps.sessionBoardAction({
          actionId: sessionBoardActionId,
          input: boardInput,
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        const boundSessionId = boardInput.sessionId ?? ctx.defaultSessionId ?? undefined;
        const validated = parseSessionBoardActionPortResultV1(sessionBoardActionId, boardInput, result, {
          ...(boundSessionId ? { expectedSessionId: boundSessionId } : {}),
          ...(ctx.serverId ? { expectedServerId: ctx.serverId } : {}),
        });
        if (!validated.success) {
          return invalidActionOutputFailure(validated.success ? undefined : validated.error);
        }
        if (validated.kind === 'failure') return validated.data as Extract<ActionExecuteResult, Readonly<{ ok: false }>>;
        return { ok: true, result: { ...validated.data,
              // Transport recovery stays bound to the issued local profile. A
              // successful public acknowledgement uses the already-proved Home
              // identity so another device can resolve it without our profile.
              serverId: ctx.serverIdentityId ?? validated.data.serverId,
              ...(visualAdmission?.effectiveNetwork && (visualAdmission.effectiveItem.source.kind === 'hostedHtml'
                || visualAdmission.effectiveItem.source.kind === 'widget') ? { effectiveNetwork: visualAdmission.effectiveNetwork,
                ...(visualAdmission.networkOffNotice ? { notices: [{ code: 'agent_html_network_off' as const }] } : {}) } : {}) } };
      }

      // Presentation is deliberately a single host-stamped current-Session
      // operation. The incumbent Session UI service owns binding, currentness,
      // dedupe and acknowledgement; the Action layer only validates the strict
      // semantic intent and preserves the admitted runtime principal.
      if (actionId === 'session.presentation.apply') {
        if (!deps.currentSessionPresentationApply) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const result = await deps.currentSessionPresentationApply({
          input: (parsed.data as z.infer<typeof CurrentSessionPresentationActionInputV1Schema>),
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        const failure = readActionFailureEnvelope(result);
        return failure ?? { ok: true, result };
      }

      // Passing settles the current runtime's original through C2; it is not a
      // Home resource mutation and must not enter the HTTP Discussion adapter.
      if (actionId === 'discussion.pass') {
        const source = SessionInputSourceSessionV1Schema.safeParse(ctx.sessionInputSource);
        if (!source.success || !source.data.discussionAddressing || !source.data.sourceInputId
          || source.data.discussionAddressing.discussionId !== data.discussionId
          || (ctx.defaultSessionId && ctx.defaultSessionId !== source.data.sourceSessionId)
          || (ctx.actionCaller?.kind === 'session' && ctx.actionCaller.sessionId !== source.data.sourceSessionId)) {
          return { ok: false, errorCode: 'session_reply_source_unavailable', error: 'session_reply_source_unavailable' };
        }
        if (!deps.sessionMessageReply) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        const sessionId = source.data.sourceSessionId;
        const serverId = resolveServerIdForSession(deps, ctx, sessionId);
        return completeActionResult(await deps.sessionMessageReply({ context: ctx, sessionId,
          requestLocalId: source.data.sourceInputId, reply: { kind: 'pass' },
          ...(serverId ? { serverId } : {}), ...(ctx.signal ? { signal: ctx.signal } : {}),
        }));
      }

      // One family branch for Discussion intents. Context, availability,
      // settings, approval, interception and observation already ran above; the
      // host seals/opens content through the Discussion key and the canonical
      // result is validated once at the terminal output boundary.
      const discussionActionId = isActionFamilyId(actionId, DiscussionActionIdV1Schema) ? actionId : null;
      if (discussionActionId !== null) {
        const sameHome: ActionHomeEquivalence = options?.sameHome ?? ((left, right) => isSameHome(left, right, ctx));
        if (discussionActionId === 'discussion.second_opinion.start') {
          return executeDiscussionSecondOpinionV1(parsed.data, deps, ctx, executeHostChild, executeSecondOpinionChild, sameHome);
        }
        if (!deps.discussionAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        if (discussionActionId === 'discussion.create') {
          const create = (parsed.data as z.infer<(typeof DISCUSSION_ACTION_INPUT_SCHEMAS_V1)['discussion.create']>);
          if (create.anchor?.kind === 'doc'
            && (!ctx.serverId || !sameHome(create.anchor.doc.ref.serverId, ctx.serverId))) {
            return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
          }
        }
        if (discussionActionId === 'discussion.invite') {
          const invite = (parsed.data as z.infer<typeof DiscussionInviteInputV1Schema>);
          const reservation = readWorkflowDiscussionReservation(discussionActionId, ctx.actionCaller);
          if (reservation && (invite.participant.kind !== 'model' || invite.discussionId !== reservation.discussionId
            || invite.participant.participantSlotId !== reservation.participantSlotId)) {
            return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          }
          if (invite.participant.kind === 'model'
            && (!ctx.serverId || (!isDiscussionCrewParticipantLaunch(invite.participant.launch)
              && !sameHome(invite.participant.launch.executionTarget.serverId, ctx.serverId)))) {
            return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
          }
        }
        const discussionAction = deps.discussionAction;
        const homeInput = discussionActionId === 'discussion.invite'
          ? stripDiscussionInviteStartChoice(parsed.data as z.infer<typeof DiscussionInviteInputV1Schema>)
          : parsed.data;
        const result = await executeItemShareActionV1({ actionId, input: parsed.data,
          openRecord: itemKind => openItemShareRecord(actionId, itemKind, ctx),
          callHome: shares => discussionAction({
            actionId: discussionActionId,
            input: (homeInput as z.infer<(typeof DISCUSSION_ACTION_INPUT_SCHEMAS_V1)[typeof discussionActionId]>),
            context: ctx,
            ...(ctx.signal ? { signal: ctx.signal } : {}), ...(shares ? { shares } : {}),
          }) });
        const failure = readActionFailureEnvelope(result);
        if (failure) return failure;
        if (readWorkflowDiscussionReservation(discussionActionId, ctx.actionCaller)) {
          // Same invitation policy/approval/replay, narrower effect custody.
          return { ok: true, result };
        }
        if (discussionActionId === 'discussion.invite') {
          const invite = (parsed.data as z.infer<typeof DiscussionInviteInputV1Schema>);
          if (invite.participant.kind === 'model') {
            const reservation = DiscussionPreparedInviteResponseV1Schema.safeParse(result);
            if (!reservation.success) {
              return invalidActionOutputFailure(reservation.success ? undefined : reservation.error);
            }
            const modelParticipant = reservation.data.modelParticipant;
            if (reservation.data.discussionId !== invite.discussionId || !modelParticipant
              || modelParticipant.participant.participantSlotId !== invite.participant.participantSlotId
              || (isDiscussionCrewParticipantLaunch(invite.participant.launch)
                && !modelParticipantLaunchesEqual(modelParticipant.launch, invite.participant.launch))) {
              return invalidActionOutputFailure();
            }
            const discussionParticipant = { discussionId: invite.discussionId,
              participantSlotId: modelParticipant.participant.participantSlotId };
            const { launch, launchReservation, ...publicParticipant } = modelParticipant;
            const publicReservation = { ...reservation.data, modelParticipant: { ...publicParticipant, launch } };
            let startInput: z.infer<typeof SessionSpawnNewMachineActionInputV2Schema>;
            if (isDiscussionCrewParticipantLaunch(launch)) {
              if (!isDiscussionCrewParticipantLaunch(invite.participant.launch)) return invalidActionOutputFailure();
              if (!('startNow' in invite) || invite.startNow !== true || modelParticipant.sessionId !== null) {
                return { ok: true, result: publicReservation };
              }
              startInput = SessionSpawnNewMachineActionInputV2Schema.parse({
                crewId: launch.crewId, crewRowId: launch.crewRowId,
                ...(invite.placementFallback ? { discussionPlacementFallback: { ...invite.placementFallback, serverId: ctx.serverId } } : {}),
                permissionMode: DISCUSSION_INVITED_SESSION_PERMISSION_MODE_V1,
                discussionParticipant, initialTriggers: [],
              });
            } else {
              const nestedProfileStart = ctx.approvedLaunchProfile?.nested;
              const selection = nestedProfileStart?.kind === 'discussion' ? nestedProfileStart.selection : undefined;
              const selectedLaunch = selection
                ? applyDiscussionProfileSelectionV1(launch, selection)
                : launch;
              const placement = selection?.start.sessionPlacement;
              startInput = projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({
                ...selectedLaunch,
                // Materialize the reviewed Machine on this caller's proven Home alias.
                executionTarget: { ...launch.executionTarget, serverId: ctx.serverId },
                ...(placement?.kind === 'machine' ? {
                  sessionPlacement: { ...placement, target: { ...placement.target, serverId: ctx.serverId } },
                } : {}),
                creationKey: modelParticipant.participant.participantSlotId,
                discussionParticipant,
                initialTriggers: [],
              }));
            }
            const started = await executeHostChild('session.spawn_new', startInput,
              { ...ctx, reservedDiscussionParticipantLaunch: launchReservation ?? launch,
                ...(modelParticipant.sessionId ? { discussionParticipantSessionId: modelParticipant.sessionId } : {}) });
            if (!started.ok || isDeferredApprovalResult(started)) return started;
            const sessionStart = SessionSpawnNewMachineActionResultV1Schema.safeParse(started.result);
            // An accepted start on another person's computer already has its Session. It takes part while it still starts.
            const startedSessionId = sessionStart.success && sessionStart.data.type !== 'error' ? sessionStart.data.sessionId : undefined;
            if (!sessionStart.success || (startedSessionId && modelParticipant.sessionId !== null
              && modelParticipant.sessionId !== startedSessionId)) {
              return invalidActionOutputFailure(sessionStart.success ? undefined : sessionStart.error);
            }
            return { ok: true, result: { ...publicReservation,
              modelParticipant: { ...publicReservation.modelParticipant,
                sessionId: startedSessionId ?? modelParticipant.sessionId },
              sessionStart: readSessionSpawnNewActionResultV1(sessionStart.data) } };
          }
        }
        let ownedSessions: readonly DiscussionOwnedSessionV1[] = [];
        let removedParticipant: z.infer<typeof DiscussionRemoveParticipantResponseV1Schema> | undefined;
        if (discussionActionId === 'discussion.participant.remove') {
          const removal = (parsed.data as z.infer<typeof DiscussionParticipantRemoveInputV1Schema>);
          const response = DiscussionRemoveParticipantResponseV1Schema.safeParse(result);
          if (!response.success || response.data.discussionId !== removal.discussionId) {
            return invalidActionOutputFailure(response.success ? undefined : response.error);
          }
          const owned = response.data.ownedSession;
          if (owned && (owned.discussionId !== removal.discussionId
            || (removal.participant.kind === 'model' ? owned.participantSlotId !== removal.participant.participantSlotId
              : removal.participant.kind !== 'session' || owned.sessionId !== removal.participant.sessionId))) {
            return invalidActionOutputFailure();
          }
          removedParticipant = response.data;
          if (owned) ownedSessions = [owned];
        } else if (discussionActionId === 'discussion.archive') {
          const response = DiscussionDetailsResultV1Schema.safeParse(result);
          const discussionId = (parsed.data as z.infer<(typeof DISCUSSION_ACTION_INPUT_SCHEMAS_V1)['discussion.archive']>).discussionId;
          if (!response.success || response.data.discussion.id !== discussionId
            || response.data.ownedSessions?.some(owned => owned.discussionId !== discussionId)) {
            return invalidActionOutputFailure(response.success ? undefined : response.error);
          }
          ownedSessions = response.data.ownedSessions ?? [];
        }
        const reportCleanupFailure = (step: 'stop' | 'archive', failure: ActionExecuteFailure): ActionExecuteResult =>
          removedParticipant === undefined ? failure : { ok: true, result: {
            ...removedParticipant,
            sessionCleanupFailure: { step, failure: projectActionExecuteFailure(failure) },
          } };
        for (const owned of ownedSessions) {
          // Resource membership does not confer Session control. These children
          // retain ordinary authority, approval and lifecycle admission.
          if (!ctx.serverId) return reportCleanupFailure('stop', { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' });
          const exactTarget = [{ serverId: ctx.serverId, sessionId: owned.sessionId }];
          const stopped = await executeHostChild('session.stop', { sessionId: owned.sessionId }, { ...ctx,
            sessionTargetsV1: { actionId: 'session.stop', field: 'sessionId', targets: exactTarget, selector: false } });
          if (!stopped.ok) return reportCleanupFailure('stop', stopped);
          if (isDeferredApprovalResult(stopped)) return stopped;
          const stopFailure = readSessionStopConfirmationFailure(owned.sessionId, stopped.result);
          if (stopFailure) return reportCleanupFailure('stop', stopFailure);
          const archived = await executeHostChild('session.archive', { sessionId: owned.sessionId }, { ...ctx,
            sessionTargetsV1: { actionId: 'session.archive', field: 'sessionId', targets: exactTarget, selector: false } });
          if (!archived.ok) return reportCleanupFailure('archive', archived);
          if (isDeferredApprovalResult(archived)) return archived;
        }
        return { ok: true, result };
      }
      const dispatchMachineManagedResult = await dispatchMachineManaged({ actionId, deps, admittedInput,
        ctx: actionId === MANAGED_ACQUIRE_ACTION_ID_V1 ? withOrdinaryChildAction(ctx) : ctx, isDeferredApprovalResult, workflowApprovedOperation,
        machineSetupPlacement,
        openRecord: itemKind => openItemShareRecord(actionId, itemKind, ctx),
        retireOpenManagedDeleteApprovals: (input, context) => retireOpenSubjectApprovals({ kind: 'managedMachine', ...input }, context) });
      if (dispatchMachineManagedResult !== null) return dispatchMachineManagedResult;

      const machinePoolActionId = isActionFamilyId(actionId, MachinePoolActionIdV1Schema) ? actionId : null;
      const operationActionId = isActionFamilyId(actionId, ActionOperationActionIdV1Schema) ? actionId : null;
      if (operationActionId !== null) {
        if (!deps.actionOperationAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        const result = await deps.actionOperationAction({
          actionId: operationActionId,
          input: (parsed.data as z.infer<(typeof ActionOperationActionInputSchemasV1)[typeof operationActionId]>),
          context: ctx, ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }
      const projectWorkerActionId = isActionFamilyId(actionId, ProjectWorkerActionIdV1Schema) ? actionId : null;
      if (projectWorkerActionId !== null) {
        if (!deps.projectWorkerAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        const result = await deps.projectWorkerAction({
          actionId: projectWorkerActionId,
          input: (parsed.data as z.infer<(typeof ProjectWorkerActionInputSchemasV1)[typeof projectWorkerActionId]>),
          context: ctx, ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        // Not-owned is a strict review fact, not a transport/Action failure envelope.
        if (projectWorkerActionId === 'projects.worker.copy.inspect') {
          const review = ProjectWorkerCopyInspectResultV1Schema.safeParse(result);
          if (review.success) return { ok: true, result: review.data };
        }
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }
      const dispatchMachineControls1Result = await dispatchMachineControls1({ actionId, deps, parsed, ctx, isSameHome, approvalScope, executeHostChild });
      if (dispatchMachineControls1Result !== null) return dispatchMachineControls1Result;
      const usageSourceActionId = isActionFamilyId(actionId, UsageSourceActionIdSchema) ? actionId : null;
      if (usageSourceActionId !== null) {
        const id = usageSourceActionId;
        const input = (parsed.data as z.infer<(typeof USAGE_SOURCE_ACTION_INPUT_SCHEMAS)[typeof id]>);
        if (ctx.serverId && !isSameHome(input.serverId, ctx.serverId, ctx)) return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
        if (!deps.usageSourceAction) return id === USAGE_SOURCE_DISMISS_ACTION_ID
          ? { ok: true, result: { status: 'unavailable' } }
          : { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        const request = { actionId: id, input } as UsageSourceActionRequest;
        const result = await deps.usageSourceAction(request, ctx);
        const refusal = readActionFailureEnvelope(result);
        if (refusal) return refusal;
        if (!('sources' in result)) return { ok: true, result };
        if (id === USAGE_SOURCE_DISCOVER_ACTION_ID) ctx.captureUsageSourceDiscovery?.(result);
        return { ok: true, result: projectUsageSourcesDelivery(result, 'sourceId' in input ? input.sourceId : undefined, ctx.surface) };
      }
      const connectedServiceActionId = isActionFamilyId(actionId, ConnectedServiceConfigurationActionIdV1Schema) ? actionId : null;
      if (connectedServiceActionId !== null) {
        if (!deps.connectedServiceAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        const result = await deps.connectedServiceAction({ actionId: connectedServiceActionId, input: admittedInput, context: ctx, ...(ctx.signal ? { signal: ctx.signal } : {}) });
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }
      const dispatchMachineControls2Result = await dispatchMachineControls2({ machinePoolActionId, deps, actionId, parsed, ctx, isSameHome, executeHostChild });
      if (dispatchMachineControls2Result !== null) return dispatchMachineControls2Result;

      // One family branch for the three Temporary computer activation intents.
      // The declared serverTransport rows name the exact registered creator
      // routes; the bound adapter owns the captured Home scope and substitutes
      // the activation id.
      const ephemeralRunnerActionId = isActionFamilyId(actionId, EphemeralRunnerActionIdV1Schema) ? actionId : null;
      if (ephemeralRunnerActionId !== null) {
        if (!deps.ephemeralRunnerAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const result = await deps.ephemeralRunnerAction({
          actionId: ephemeralRunnerActionId,
          input: (parsed.data as z.infer<(typeof EphemeralRunnerActionInputSchemasV1)[typeof ephemeralRunnerActionId]>),
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        const failure = readActionFailureEnvelope(result);
        return failure ?? { ok: true, result };
      }

      // One branch for the whole Session-access family. Grants, Team context,
      // responsibility and public links are one Home decision, so a per-intent
      // port would give the same concept several hosts to keep in step.
      if (isSessionAccessActionId(actionId)) {
        if (!deps.sessionAccessAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        // `parsed.data` already satisfied this row's strict domain input.
        const result = await deps.sessionAccessAction({
          actionId,
          input: parsed.data,
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        const failure = readActionFailureEnvelope(result);
        return failure ?? carryActionFailureDiagnostic({ ok: true, result }, result);
      }

      // One branch for Home governance and Teams. Both are decided by the same
      // Home transaction, so a second port here would give the same concept two
      // hosts to keep in step.
      if (actionId === 'teams.credentials.usage.export') {
        if (!deps.teamCredentialUsageExport) return clientActionUnavailable(actionId);
        const result = await deps.teamCredentialUsageExport({
          input: parsed.data as import('../teams/credentials/usageExportV1.js').TeamCredentialUsageExportInputV1,
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }
      if (isPublicProfilePreparationActionIdV1(actionId)) {
        if (actionId === 'account.public_profile.preview') {
          return ctx.publicProfilePreviewResult ?? { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
        }
        const effect = ctx.publicProfilePreparedAction;
        if (!effect || !deps.publicProfileActions) return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
        return await executePublicProfileAction(effect, deps.publicProfileActions, ctx);
      }
      if (actionId === 'secrets.shared.repair') {
        if (!deps.savedSecretRepairAction) return clientActionUnavailable(actionId);
        const result = await deps.savedSecretRepairAction({ input: parsed.data as import('../account/settings/savedSecretResourceActionsV1.js').SharedSavedSecretRepairInputV1, context: ctx });
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }
      if (isSharedSavedSecretClientReadActionIdV1(actionId)) {
        if (!deps.savedSecretReadAction) return clientActionUnavailable(actionId);
        const result = await deps.savedSecretReadAction({ actionId, input: parsed.data, context: ctx });
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }
      if (actionId === 'secrets.shared.reveal') {
        if (!deps.savedSecretRevealAction) return clientActionUnavailable(actionId);
        // The registered row already admitted this exact closed input.
        const result = await deps.savedSecretRevealAction({ input: parsed.data as import('../account/settings/savedSecretResourceActionsV1.js').SharedSavedSecretRevealInputV1, context: ctx });
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }
      if (actionId === 'session.delete') {
        return await executeSessionDelete({ input: parsed.data as AdmittedActionInputById['session.delete'],
          context: ctx, deps, isDeferredApprovalResult });
      }

      if (isPluginCollectionSharingActionIdV1(actionId)) {
        if (!deps.pluginCollectionSharingAction) return clientActionUnavailable(actionId);
        try {
          const request = { actionId, input: parsed.data, ...(ctx.signal ? { signal: ctx.signal } : {}) } as PluginCollectionSharingActionRequestV1;
          const result = await deps.pluginCollectionSharingAction({ ...request, context: ctx });
          return readActionFailureEnvelope(result) ?? { ok: true, result };
        } catch (error) {
          if (!(error instanceof PluginCollectionSharingClientErrorV1)) throw error;
          return { ok: false, errorCode: error.code, error: error.code,
            details: { ...error.details, outcome: error.outcome } };
        }
      }

      if ((actionId === 'projects.sources.list' && deps.projectSourcesList)
        || (actionId === 'projects.sources.read' && deps.projectSourcesRead)
        || (actionId === 'projects.sources.create' && (deps.projectSourcesCreate || (typeof parsed.data === 'object' && parsed.data !== null && 'checkout' in parsed.data && parsed.data.checkout !== undefined)))
        || (actionId === 'projects.sources.update' && deps.projectSourcesUpdate)
        || (actionId === 'projects.sources.delete' && deps.projectSourcesDelete)) {
        const dispatchProjectsDispatch3Result = await dispatchProjectsDispatch3({ actionId, deps, data: parsed.data as Record<string, unknown>, ctx });
        if (dispatchProjectsDispatch3Result !== null) return dispatchProjectsDispatch3Result;
      }

      // A host with its own Follow transport keeps it for the Follow preferences.
      if (isHomeDomainActionIdV1(actionId) && !(isSessionFollowActionIdV1(actionId) && deps.sessionFollowAction)) {
        const legacySupporter = isSupporterHomeActionIdV1(actionId) ? deps.planActions?.[actionId] as
          ((args: Readonly<{ input: typeof parsed.data; context: ActionExecutorContext }>) => Promise<unknown>) | undefined : undefined;
        const runLegacySupporter = async (): Promise<ActionExecuteResult> => {
          if (!legacySupporter) return clientActionUnavailable(actionId);
          const answer = await legacySupporter({ input: parsed.data, context: ctx });
          return readActionFailureEnvelope(answer) ?? { ok: true, result: answer };
        };
        if (!deps.homeDomainAction) {
          if (legacySupporter) return runLegacySupporter();
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const homeDomainAction = deps.homeDomainAction;
        const readCredentialResource = async (resourceId: string) => {
          const result = await homeDomainAction({
            actionId: TEAM_CREDENTIAL_GET_ACTION_ID_V1, input: { resourceId }, context: ctx,
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          });
          const failure = readActionFailureEnvelope(result);
          if (failure) throw createActionExecuteFailureError(failure);
          return TeamCredentialResourceSummaryV1Schema.parse(result);
        };
        const readCredentialTeam = async (resourceId: string) => (await readCredentialResource(resourceId)).teamId;
        const callHome = async (homeActionInput: unknown): Promise<unknown> => {
          let homeInput: unknown = homeActionInput;
          switch (actionId) {
            case TEAM_GROUP_CREATE_ACTION_ID_V1:
              homeInput = await prepareTeamGroupCreateActionInput(homeActionInput as TeamGroupCreateActionInputV1, deps.privateLabelPrepare, ctx);
              break;
            case TEAM_GROUP_UPDATE_ACTION_ID_V1:
              homeInput = await prepareTeamGroupUpdateActionInput(homeActionInput as TeamGroupUpdateActionInputV1, deps.privateLabelPrepare, ctx);
              break;
            case TEAM_CREDENTIAL_CREATE_ACTION_ID_V1:
              homeInput = await prepareTeamCredentialCreateActionInput(homeActionInput as TeamCredentialCreateActionInputV1, deps.privateLabelPrepare, ctx);
              break;
            case TEAM_CREDENTIAL_UPDATE_ACTION_ID_V1:
              homeInput = await prepareTeamCredentialUpdateActionInput(homeActionInput as TeamCredentialUpdateActionInputV1, deps.privateLabelPrepare, ctx, readCredentialResource);
              break;
            case TEAM_CREDENTIAL_EXTERNAL_KEY_CREATE_ACTION_ID_V1:
              homeInput = await prepareTeamCredentialExternalKeyCreateActionInput(homeActionInput as TeamCredentialExternalKeyCreateActionInputV1, deps.privateLabelPrepare, ctx, readCredentialTeam);
              break;
          }
          return await homeDomainAction({
            actionId,
            input: homeInput,
            context: ctx,
            ...(actionId === 'session.folders.archive' ? { archiveSession: async (sessionId: string) => {
              const childContext = { ...ctx, bypassApprovals: false, approvedActionReplay: undefined,
                presentUserConfirmation: undefined, sessionTargetsV1: undefined };
              const archived = await executeHostChild('session.archive', { sessionId, alsoArchiveReports: false }, childContext);
              // Membership carries no live status. Let ordinary archive admission
              // decide, then use the same confirmed Stop child as report archive.
              return !archived.ok && archived.errorCode === 'session_active'
                ? await stopThenArchiveSession(sessionId, childContext) : archived;
            } } : {}),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          });
        };
        const share = actionId === TEAM_CREDENTIAL_CREATE_ACTION_ID_V1
          ? { kind: 'create' as const, input: parsed.data as TeamCredentialCreateActionInputV1, callHome }
          : actionId === TEAM_CREDENTIAL_UPDATE_ACTION_ID_V1
            ? { kind: 'update' as const, input: parsed.data as TeamCredentialUpdateActionInputV1, callHome }
            : actionId === TEAM_CREDENTIAL_DELETE_ACTION_ID_V1
              ? { kind: 'delete' as const, input: parsed.data as z.infer<typeof TeamCredentialResourceDeleteInputV1Schema>, callHome }
              : actionId === TEAM_CREDENTIAL_AUDIENCE_SET_ACTION_ID_V1
                ? { kind: 'audience' as const, input: parsed.data as TeamCredentialResourceAudienceInputV1, callHome } : null;
        const itemShare: { mode?: ItemShareRecordHost['mode'] } = {};
        const result = share ? await executeTeamCredentialShareAction({ ...share, readResource: readCredentialResource,
          openRecord: async () => await deps.teamCredentialShareRecord?.({ actionId }, ctx) ?? { mode: 'needs_key' },
        }) : await executeItemShareActionV1({ actionId, input: parsed.data, callHome: () => callHome(parsed.data),
          openRecord: async itemKind => {
            const record = await openItemShareRecord(actionId, itemKind, ctx);
            itemShare.mode = record.mode;
            return record;
          },
        });
        const failure = readActionFailureEnvelope(result)
          ?? (actionId === 'review.get' ? await readOtherPersonReviewRefusal(result, ctx, deps) : null);
        if (!failure && actionId === 'secrets.shared.grants.set' && itemShare.mode === 'e2ee' && deps.prepareSavedSecretGrantRecipients) {
          const grants = SharedSavedSecretGrantsSetInputV1Schema.parse(parsed.data);
          const receipt = SharedSavedSecretMutationOutputV1Schema.safeParse(result).data;
          if (receipt && (grants.accountGrants.length || grants.teamGrants.length || grants.groupGrants.length)) {
            const preparation = await deps.prepareSavedSecretGrantRecipients(receipt, ctx)
              .catch(() => ({ preparation: { status: 'pending' as const } }));
            return { ok: true, result: { ...receipt, ...preparation } };
          }
        }
        if (isSupporterHomeActionIdV1(actionId) && failure?.errorCode === 'supporter_action_route_missing') {
          if (legacySupporter) return runLegacySupporter();
          // Carry the existing admission to the old App only when Home proved
          // this route was absent. The effect never retries an uncertain write.
          const surface = ctx.surface;
          if (surface && deps.clientActionExecute && !existingAdmission?.clientExecutionContinued) return deps.clientActionExecute({
            actionId, input: parsed.data, context: { ...ctx, surface, authority: resolveHostStampedAuthority(ctx) },
            execute: runLegacySupporter,
          });
        }
        return failure ?? { ok: true, result };
      }

      if (isTeamMembershipHistoryActionIdV1(actionId)) {
        if (!deps.teamMembershipHistoryAction) return clientActionUnavailable(actionId);
        const result = await deps.teamMembershipHistoryAction({ actionId,
          input: (admittedInput as z.infer<typeof TeamMembershipHistoryInputV1Schema>), context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}) });
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }

      if (isVoiceConversationActionId(actionId)) {
        if (!deps.voiceConversationAction) {
          return isVoiceDictationActionId(actionId) ? clientActionUnavailable(actionId)
            : { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const result = await deps.voiceConversationAction({ actionId, input: parsed.data, context: ctx });
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }

      if (isSettingsDeclarationActionIdV1(actionId) || isActionPolicyActionId(actionId)) {
        if (!deps.settingsDeclarationAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const target = readRecord(readRecord(parsed.data).target);
        const executeTeamChild = typeof target.teamId === 'string' ? ctx.executeOrdinaryChildAction : undefined;
        const result = await deps.settingsDeclarationAction({ actionId, input: parsed.data, context: withOrdinaryChildAction(ctx),
          executeOwnerAction: request => executeTeamChild
            ? executeChild(request.actionId, request.input, request.context, false, (id, input, child) =>
              executeTeamChild(id, input, { actionRequestId: child.actionRequestId, signal: child.signal }))
            : executeInvocation(request.actionId, request.input, { ...childHistory(request.context), bypassApprovals: false }),
        });
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }

      if (isAppShellActionId(actionId)) {
        if (!deps.appShellAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const result = await deps.appShellAction({ actionId, input: parsed.data, context: ctx });
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }

      if (actionId === 'desktop.notch.set') {
        if (!deps.desktopNotchSet) return clientActionUnavailable(actionId);
        return completeActionResult(await deps.desktopNotchSet({
          input: parsed.data as import('./specs/desktopShell.js').DesktopNotchSetInput, context: ctx,
        }));
      }

      if (actionId === 'desktop.displays.list') {
        if (!deps.desktopDisplaysList) return clientActionUnavailable(actionId);
        return completeActionResult(await deps.desktopDisplaysList({ context: ctx }));
      }

      if (isScreenCaptureActionId(actionId)) {
        if (!deps.screenCaptureAction) return clientActionUnavailable(actionId);
        const result = await deps.screenCaptureAction({ actionId, input: parsed.data, context: ctx });
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }

      if (isNotificationConfigurationActionId(actionId)) {
        if (!deps.notificationConfigurationAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        const result = await deps.notificationConfigurationAction({ actionId, input: parsed.data, context: ctx });
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }
      if (actionId === 'bugreport.submit') {
        if (!deps.bugReportSubmit) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:bugreport.submit' };
        const result = await deps.bugReportSubmit((parsed.data as z.infer<typeof BugReportSubmitInputSchema>), ctx);
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }
      if (isAppUpdateActionId(actionId)) {
        if (!deps.appUpdateAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        const result = await deps.appUpdateAction({ actionId, input: parsed.data, context: ctx });
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }
      if (isThemeActionId(actionId)) {
        if (!deps.themeAction) return clientActionUnavailable(actionId);
        // The canonical spec admitted this correlated id/input pair before dispatch.
        const result = await deps.themeAction({ actionId, input: parsed.data, context: ctx } as ThemeActionRequest);
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }
      if (isUpdatesActionId(actionId)) {
        if (!deps.updatesAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        const result = await deps.updatesAction({ actionId, input: parsed.data, context: withOrdinaryChildAction(ctx) });
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }

      if (actionId === 'links.openExternal') {
        if (!deps.externalUrlOpen) return clientActionUnavailable(actionId);
        ctx.signal?.throwIfAborted();
        const input = (parsed.data as z.infer<typeof ExternalUrlOpenInputSchema>);
        const result = await deps.externalUrlOpen({ url: input.url, ...(ctx.signal ? { signal: ctx.signal } : {}) });
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }

      if (actionId === 'files.save') {
        return executeFileSave(parsed.data as z.infer<typeof FileSaveInputSchema>, ctx, deps);
      }

      if (actionId === 'desktop.windows.open') {
        if (!deps.desktopWindowsOpen) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        ctx.signal?.throwIfAborted();
        return completeActionResult(await deps.desktopWindowsOpen({
          input: parsed.data as import('./desktopWindowsAction.js').DesktopWindowsOpenInput, context: ctx,
        }));
      }

      if (actionId === 'clipboard.write') {
        if (!deps.clipboardWrite) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        ctx.signal?.throwIfAborted();
        const input = (parsed.data as z.infer<typeof ClipboardWriteInputSchema>);
        const result = await deps.clipboardWrite({ ...input, ...(ctx.signal ? { signal: ctx.signal } : {}) });
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }

      const webhookActionId = isActionFamilyId(actionId, PluginWebhookActionIdV1Schema) ? actionId : null;
      if (webhookActionId !== null) {
        if (!deps.pluginWebhookAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const result = await deps.pluginWebhookAction({
          actionId: webhookActionId,
          input: (parsed.data as z.infer<(typeof PluginWebhookActionInputSchemasV1)[typeof webhookActionId]>),
          caller: ctx.actionCaller ?? { kind: 'host' },
          // A press in the App's own mounted page is the person; the page itself stays an automated caller.
          ...(isPluginWebhookPersonOnlyActionIdV1(webhookActionId) && ctx.mountedHostedUiEffect !== true
            && resolveHostStampedAuthority(ctx) !== 'present_user' ? { authorityCeiling: 'account_automation' as const } : {}),
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        const failure = readActionFailureEnvelope(result);
        return failure ?? { ok: true, result };
      }

      if (isPluginDevLoopActionIdV1(actionId)) {
        if (!deps.pluginsDevLoopAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const result = await deps.pluginsDevLoopAction({
          actionId,
          input: parsed.data,
          context: ctx,
        });
        const failure = readActionFailureEnvelope(result);
        return failure ?? { ok: true, result };
      }

      const npmRegistryProfileActionId = isActionFamilyId(actionId, NpmRegistryProfileActionIdV1Schema) ? actionId : null;
      if (npmRegistryProfileActionId !== null) {
        if (!deps.npmRegistryProfileAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        return completeActionResult(await deps.npmRegistryProfileAction({ actionId: npmRegistryProfileActionId,
          input: (parsed.data as z.infer<(typeof NpmRegistryProfileActionInputSchemasV1)[typeof npmRegistryProfileActionId]>), context: ctx }));
      }

      const pluginAccountAdministrationActionId = isActionFamilyId(actionId, PluginAccountAdministrationActionIdSchema) ? actionId : null;
      if (pluginAccountAdministrationActionId !== null) {
        if (!deps.pluginAccountAdministrationAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        return completeActionResult(await deps.pluginAccountAdministrationAction({ actionId: pluginAccountAdministrationActionId,
          input: (parsed.data as z.infer<(typeof PluginAccountAdministrationActionInputSchemas)[typeof pluginAccountAdministrationActionId]>), context: ctx }));
      }

      const pluginSettingsAdministrationActionId =
        isActionFamilyId(actionId, PluginSettingsAdministrationActionIdV1Schema) ? actionId : null;
      const executionOriginActionId = isActionFamilyId(actionId, PluginExecutionOriginActionIdSchema) ? actionId : null;
      if (executionOriginActionId !== null) {
        if (!deps.pluginExecutionOriginAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        return completeActionResult(await deps.pluginExecutionOriginAction({ actionId: executionOriginActionId,
          input: (parsed.data as z.infer<(typeof PluginExecutionOriginActionInputSchemas)[typeof executionOriginActionId]>), context: ctx }));
      }
      if (pluginSettingsAdministrationActionId !== null) {
        if (!deps.pluginSettingsAdministrationAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const settingsActionId = pluginSettingsAdministrationActionId;
        const result = await deps.pluginSettingsAdministrationAction({
          actionId: settingsActionId,
          input: (parsed.data as z.infer<(typeof PluginSettingsAdministrationActionInputSchemasV1)[typeof settingsActionId]>),
          context: ctx,
        });
        return completeActionResult(result);
      }
      const dispatchMachineControls3Result = await dispatchMachineControls3({ actionId, deps, parsed, ctx, isSameHome });
      if (dispatchMachineControls3Result !== null) return dispatchMachineControls3Result;
      const dispatchAccountSecurityResult = await dispatchAccountSecurity({ actionId, deps, parsed, ctx, options });
      if (dispatchAccountSecurityResult !== null) return dispatchAccountSecurityResult;

      if (actionId === 'capture.view') {
        // The mounted viewer consumes this live-only approval result; source
        // currentness and transport admission remain with the capture owner.
        return completeActionResult({ admitted: true, sourceId: data.sourceId, sourceOccurrenceId: data.sourceOccurrenceId });
      }

      if (isRuntimeActionIdV1(actionId)) {
        if (actionId === 'browser.profile.logins.import') {
          if (!deps.browserProfileLoginsImport) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
          try {
            return completeActionResult(await deps.browserProfileLoginsImport({
              input: parsed.data as import('../browser/profile/loginsV1.js').BrowserProfileLoginsImportV1, context: ctx,
            }));
          } catch (error) {
            // Native/source exceptions may contain cookie or key material. Never publish them;
            // only the closed cause class/code stays on the private diagnostic.
            return withActionFailureCauseDiagnostic(completeActionResult({ status: 'unavailable', code: 'import_unknown' }),
              error, 'browser.profile.logins.import');
          }
        }
        const result = await dispatchRuntimeAction({
          actionId,
          input: admittedInput,
          context: actionId === LOCAL_SERVICE_STOP_MANAGED_ACTION_ID_V1 && readActionWorkflowOriginRunIdV1(ctx)
            ? { ...ctx, readWorkflowInvocation: reference => readWorkflowInvocation(reference, ctx) } : ctx,
          runtimeActionExecute: deps.runtimeActionExecute,
          executeCanonicalAction: (nestedActionId, nestedInput) => executeHostChild(nestedActionId, nestedInput, ctx),
        });
        return completeActionResult(result);
      }

      if (isScmActionId(actionId)) {
        if (!deps.scmActionExecute) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const result = await deps.scmActionExecute({
          actionId,
          input: parsed.data,
          context: ctx,
          executeHostingProviderAction: (action, providerInput, purposeBindingSelection) => invokeHostReviewedChildV1({
            parent: { actionId, input: projectNativeJsonValueForTransport(parsed.data) as Record<string, JsonValue> },
            context: ctx,
            child: { action, role: 'scm_hosting_operation', input: providerInput },
            ...(purposeBindingSelection ? { invocationServices: { connectedAccountPurposeBindingSelection: purposeBindingSelection } } : {}),
            admittedReview: { action, role: 'scm_hosting_operation', surface: ctx.surface ?? 'cli' },
            execute: (childInput, childContext, childActionId) => executeHostChild(childActionId, childInput, childContext),
          }),
          executeCanonicalAction: async (nestedActionId, nestedInput, options) => {
            // Only detached Run control is Machine-bound. A retained, separately
            // admitted Session namespace keeps the incumbent Session RPC route.
            const nestedContext = nestedActionId.startsWith('execution.run.')
              && !readNonEmptyString(readRecord(nestedInput).sessionId)
              && ctx.externalActionTarget?.kind === 'machine'
              ? { ...ctx, executionRunTargetMachineId: ctx.externalActionTarget.machineId } : ctx;
            return await executeHostChild(nestedActionId, nestedInput, {
              ...withScmRefineInputAuthorizationV1(nestedContext, options?.scmRefineInputAuthorization),
              ...(nestedActionId === 'execution.run.start' && options?.startOwnedBySavedResult ? { signal: undefined } : {}),
              ...(options?.requiredContributedActionDangerLevel
                ? { requiredContributedActionDangerLevel: options.requiredContributedActionDangerLevel } : {}),
              ...(nestedActionId === 'session.message.send' && options?.sessionMessageDisplayText !== undefined
                ? { sessionMessageDisplayText: options.sessionMessageDisplayText } : {}),
              ...(nestedActionId === 'session.message.send' && options?.sessionMessageScmWalkthroughQuestion !== undefined
                ? { sessionMessageScmWalkthroughQuestion: options.sessionMessageScmWalkthroughQuestion } : {}),
            });
          },
        });
        return completeActionResult(result);
      }

      if (isFilesystemActionId(actionId)) {
        if (!deps.filesystemActionExecute) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const result = await deps.filesystemActionExecute({ actionId, input: parsed.data, context: ctx });
        // Native filename capability failures are declared domain results. Keep
        // them distinct from Action refusals so only the former can fall back.
        // A success already settles as a result and is validated once by settleActionOutput.
        if (actionId === FILESYSTEM_BROWSER_ACTION_IDS_V1.listFiles && readRecord(result).ok === false) {
          const native = DaemonWorkspaceFileListResponseSchema.safeParse(result);
          if (native.success) return { ok: true, result: native.data };
        }
        return completeActionResult(result);
      }
      const dispatchReviewDispatch2Result = await dispatchReviewDispatch2({ actionId, parsed, ctx, executeHostChild, data, deps, startExecutionRunWithSelection,
        reviewEngineAdmission,
        workflowSessionScope: workflowSessionScope ?? null });
      if (dispatchReviewDispatch2Result !== null) return dispatchReviewDispatch2Result;
      const dispatchAgentsSubagents1Result = await dispatchAgentsSubagents1({ actionId, data, parsed, ctx, deps, startExecutionRunWithSelection });
      if (dispatchAgentsSubagents1Result !== null) return dispatchAgentsSubagents1Result;

        const catalogAdmission = ctx.surface === 'api' || ctx.surface === 'cli' || ctx.surface === 'mcp'
          ? { catalogSurface: ctx.surface } as const : true;

        if (actionId === 'action.spec.search') {
          // The read is admitted on its invoking surface. Automation targets
          // include host-internal effects; their external exposure does not
          // restrict which effects may be selected for hooks.
          const purpose = resolveActionCatalogSearchPurpose(ctx.surface, data.purpose);
          const discoveryContext = purpose === 'automation' ? { ...ctx, surface: undefined }
            : purpose === 'workflow_step' ? { ...ctx, surface: 'agent' as const } : ctx;
          return {
            ok: true,
            result: {
              actionSpecs: searchActionDiscoveryDefinitionsForSurface({
                mergeSource: data.mergeSource === true,
                surface: ctx.surface ?? null,
                voiceTransport: ctx.voiceActionTransport ?? 'named_only',
                purpose,
                includeOutputSchema: !purpose && ctx.surface !== 'agent' && ctx.surface !== 'mcp' && ctx.surface !== 'cli' && ctx.surface !== 'voice',
                query: typeof data.query === 'string' ? data.query : '',
                limit: data.limit === null || typeof data.limit === 'number' ? data.limit : undefined,
                isActionEnabled: (id) => !credentialScopeFailure(id, discoveryContext, undefined, purpose ? true : catalogAdmission)
                  && (purpose === 'automation' || (purpose === 'workflow_step' && isWorkflowStepOnlyActionIdV1(id))
                    ? isHostInternalActionEnabled(getActionSpec(id), discoveryContext, readInvocationSettings)
                    : resolveAvailabilityForContext(getActionSpec(id), discoveryContext, false, 'catalog_search', readInvocationSettings)?.available === true),
                additionalDefinitions: listContributedActionDefinitions().filter((definition) => (
                  isContributedActionDefinitionEnabled(definition, discoveryContext, readInvocationSettings)
                )),
              }),
            },
          };
        }

        if (actionId === 'action.spec.get') {
          const requestedId = String(data.id);
          const schemaPath = typeof data.schemaPath === 'string' ? data.schemaPath : undefined;
          const includeOutputSchema = isActionOutputSchemaPath(schemaPath) || (typeof data.includeOutputSchema === 'boolean'
            ? data.includeOutputSchema
            : true);
          const projectDiscovery = (definition: Parameters<typeof projectActionSpecSchemaSections>[0]): ActionExecuteResult => {
            const scope = deps.widgetAccountScope?.();
            const sessionId = ctx.defaultSessionId;
            const invocationContext = sessionId ? { sessionId,
              ...(scope ? { widgetSurface: { serverId: scope.serverId, accountId: scope.accountId,
                owner: { kind: 'sessionBoard' as const, sessionId } } } : {}) } : undefined;
            try {
              return { ok: true, result: {
                ...(schemaPath !== undefined || (ctx.workflowActionContractRead !== true && (ctx.surface === 'agent' || ctx.surface === 'mcp' || ctx.surface === 'voice'))
                  ? projectActionSpecSchemaSections(definition, schemaPath, ctx.surface === 'agent' && ctx.workflowActionContractRead !== true
                      ? { invocationContext } : undefined) : { actionSpec: definition }),
                ...(invocationContext ? { invocationContext } : {}),
              } };
            } catch (error) {
              if (error instanceof Error && error.message === 'invalid_schema_path') {
                return actionInputIssueFailure({ code: 'invalid_schema_path', path: ['schemaPath'] });
              }
              throw error;
            }
          };
          const requestedSpec: ActionSpec | null = findActionSpec(requestedId) ?? null;
          if (requestedSpec) {
            const credentialFailure = credentialScopeFailure(requestedId, ctx, undefined, ctx.workflowActionContractRead ? true : catalogAdmission);
            if (credentialFailure) return credentialFailure;
            // Workflow preparation reads the same published contract through the
            // app relay, including for steps with no direct app dispatch.
            const workflowStepRead = ctx.surface === 'ui' && isWorkflowStepActionSpecV1(requestedSpec)
              || ctx.workflowActionContractRead === true && isWorkflowStepOnlyActionIdV1(requestedId);
            const requestedAvailability = resolveAvailabilityForContext(requestedSpec, ctx, workflowStepRead);
            if ((ctx.surface === 'voice' && !getActionSpecForCatalogSurface({
              id: requestedSpec.id as ActionId, surface: 'voice', voiceTransport: ctx.voiceActionTransport ?? 'named_only',
            })) || (requestedAvailability ? !requestedAvailability.available : !isActionEnabled(requestedSpec, ctx))) {
              return actionDisabled(requestedAvailability);
            }
            return projectDiscovery(readHostActionDiscoveryDefinition(requestedSpec, {
              surface: ctx.surface ?? null,
              includeOutputSchema,
            }));
          } else {
            const identity = parseQualifiedPluginActionId(requestedId);
            const resolution = identity ? deps.listContributedActionDefinitions?.resolveExact?.(formatQualifiedPluginActionId(identity)) : undefined;
            if (resolution?.status === 'unavailable') {
              const credentialFailure = credentialScopeFailure(requestedId, ctx, undefined, true);
              return credentialFailure ?? { ok: false, errorCode: resolution.errorCode, error: resolution.errorCode };
            }
            const candidate = resolution?.status === 'available' ? resolution.definition : null;
            let contributedDefinition = getContributedActionDefinition(requestedId, ctx, resolution ? candidate : undefined);
            // The App lists a plugin once something of it is open. Reading the Action's schemas loads it.
            if (!contributedDefinition && !resolution && await deps.readContributedActionSchemas?.(requestedId, ctx.signal)) {
              contributedDefinition = getContributedActionDefinition(requestedId, ctx);
            }
            if (!contributedDefinition) {
              return actionInputIssueFailure({ code: 'unknown_action', path: ['id'] });
            }
            const credentialFailure = credentialScopeFailure(requestedId, ctx, undefined, true);
            if (credentialFailure) return credentialFailure;
            if (!isContributedActionDefinitionEnabled(contributedDefinition, ctx)) {
              return actionDisabled(null);
            }
            // Contributed listings carry no schemas; read this one on demand.
            const schemas = await deps.readContributedActionSchemas?.(requestedId, ctx.signal) ?? null;
            if (!schemas) {
              return { ok: false, errorCode: 'unavailable', error: 'unavailable' };
            }
            const { outputSchema: _summaryOutputSchema, ...contributedMetadata } = contributedDefinition;
            return projectDiscovery(projectActionDefinitionForExternalDiscovery({
              ...contributedMetadata,
              kindVersion: 1,
              inputSchema: { ...schemas.inputSchema },
              ...(includeOutputSchema && schemas.outputSchema !== undefined ? { outputSchema: { ...schemas.outputSchema } } : {}),
            }));
          }
        }

        if (actionId === 'action.options.resolve') {
          let actionIdRaw = normalizeId(data.actionId);
          let optionsConsumer: ReturnType<typeof InputOptionsConsumerV1Schema.parse> | undefined;
          const fieldPath = normalizeId(data.fieldPath);
          const directOptionsSourceId = normalizeId(data.optionsSourceId);
          const directInputTypeSource = parseInputTypeOptionsSourceId(directOptionsSourceId);
          let optionsSourceId = directOptionsSourceId;
          let admittedInputTypeSource = false;
          // The picked values an admission needs answered; every path below narrows to them.
          const optionValues = Array.isArray(data.values) ? data.values as readonly JsonValue[] : undefined;
          const readAdmittedOptions = async (read: NonNullable<ActionExecutorDeps['readAdmittedInputTypeOptions']>): Promise<ActionExecuteResult> => {
            const result = await read({ input: data, context: ctx });
            const failure = readActionFailureEnvelope(result);
            if (failure) return failure;
            const parsed = getActionSpec('action.options.resolve').outputSchema!.safeParse(result);
            return parsed.success ? { ok: true, result: parsed.data }
              : invalidActionOutputFailure(parsed.error);
          };
          const resolveTypedFieldOptions = async (field: Parameters<typeof resolveTypedInputFieldOptions>[0]['field'], ownerId: string): Promise<ActionExecuteResult | null> => {
            if (!field.inputType) return null;
            if ('hostType' in field.inputType) {
              if (field.options !== undefined || readInputFieldOptionsSourceId(field) || directOptionsSourceId) return null;
              return { ok: true, result: { actionId: ownerId, fieldPath, optionsSourceId: null, options: [] } };
            }
            if (!deps.resolveInputType && deps.readAdmittedInputTypeOptions) {
              return readAdmittedOptions(deps.readAdmittedInputTypeOptions);
            }
            const resolved = await resolveTypedInputFieldOptions({ field, deps, ctx,
              actionId: ownerId as ActionId, input: { ...readRecord(data.draftInput), ...data },
              query: { draftInput: readRecord(data.draftInput), ...(fieldPath ? { fieldPath } : {}),
                ...(typeof data.query === 'string' ? { query: data.query } : {}),
                ...(typeof data.cursor === 'string' ? { cursor: data.cursor } : {}) },
              consumer: optionsConsumer, ...(optionValues ? { values: optionValues } : {}),
              readFailure: readActionFailureEnvelope, resolveSessionId: resolveSessionIdFromInput, reviewScope: reviewScopeForInput });
            return resolved.ok ? { ok: true, result: { actionId: ownerId, fieldPath,
              optionsSourceId: resolved.optionsSourceId === null ? null : readInputFieldOptionsSourceId(field) ?? null,
              options: filterResolvedActionOptions(resolved.result, data),
              ...(resolved.nextCursor === undefined ? {} : { nextCursor: resolved.nextCursor }),
              ...(resolved.emptyAction === undefined || optionValues !== undefined ? {} : { emptyAction: resolved.emptyAction }) } } : resolved;
          };

          const discoveryGrant = ctx.externalActionCredential?.grant;
          const binding = ctx.externalActionExecutionAuthorization?.binding;
          const composerGrant = data.consumer === undefined
            && binding?.actionId === ACTION_OPTIONS_RESOLVE_ACTION_ID_V1 && binding.target.kind === 'session'
            && isSessionComposerOptionsRequestV1({ actionId: actionIdRaw, fieldPath, optionsSourceId: directOptionsSourceId })
            ? discoveryGrant : undefined;
          if (discoveryGrant && !composerGrant && discoveryGrant.actions !== null && directOptionsSourceId
            && directOptionsSourceId !== MACHINE_VOLUMES_OPTIONS_SOURCE_ID
            && (!directInputTypeSource || 'hostType' in directInputTypeSource)) {
            const isVisibleOptionOwner = (candidate: ActionSpec): boolean => (
              isActionEnabled(candidate, ctx)
              && !credentialScopeFailure(candidate.id, ctx, undefined, true)
              && candidate.inputHints?.fields.some((field) => readInputFieldOptionsSourceId(field) === directOptionsSourceId) === true
            );
            const visibleOwner = actionIdRaw
              ? (() => {
                const candidate = findActionSpec(actionIdRaw);
                return candidate ? isVisibleOptionOwner(candidate) : false;
              })()
              : listActionSpecs().some(isVisibleOptionOwner);
            if (!visibleOwner) {
              return { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied', details: { reason: 'action_not_granted' } };
            }
          }

          if (data.consumer !== undefined) {
            const consumer = InputOptionsConsumerV1Schema.parse(data.consumer);
            const consumingActionId = inputOptionsConsumerActionId(consumer);
            if ((actionIdRaw && actionIdRaw !== consumingActionId) || !fieldPath) {
              return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
            }
            actionIdRaw = consumingActionId;
            const grantFailure = credentialScopeFailure(consumingActionId, ctx, undefined, true);
            if (grantFailure) return grantFailure;
            if (!isActionEnabled(getActionSpec(consumingActionId), ctx)) return actionDisabled(null);
            const { resolveInputOptionsConsumerField } = await import('../inputs/inputOptionsConsumerResolver.js');
            const field = await resolveInputOptionsConsumerField({ consumer, fieldPath, deps, context: ctx });
            if (!field) return { ok: false, errorCode: 'input_type_consumer_unavailable', error: 'input_type_consumer_unavailable' };
            if ('ok' in field) return field;
            optionsConsumer = consumer;
            if (field.connectedAccountOptions && consumer.kind === 'widget') {
              const limitRefusal = readLimitedTokenOptionsRefusal(ctx, 'sessions.spawn.connected_services.available');
              if (limitRefusal) return limitRefusal;
              const options = await deps.widgetConnectedAccountOptions?.({ consumer, fieldPath, context: ctx });
              if (!options) return { ok: false, errorCode: 'widget_connected_account_options_unavailable', error: 'widget_connected_account_options_unavailable' };
              if ('ok' in options) return options;
              return { ok: true, result: { actionId: consumingActionId, fieldPath, optionsSourceId: null,
                options: filterResolvedActionOptions([...options], data) } };
            }
            const typedOptions = await resolveTypedFieldOptions(field, consumingActionId);
            if (typedOptions) return typedOptions;
            const staticOptions = serializeActionFieldOptions(field);
            if (field.options !== undefined) return { ok: true, result: { actionId: consumingActionId, fieldPath,
              optionsSourceId: null, options: filterResolvedActionOptions(staticOptions, data) } };
            optionsSourceId = readInputFieldOptionsSourceId(field) ?? '';
            admittedInputTypeSource = field.inputType !== undefined;
          } else if (actionIdRaw && fieldPath) {
            const credentialFailure = credentialScopeFailure(actionIdRaw, ctx, undefined, true);
            if (credentialFailure) return credentialFailure;
            // A UI host need not mount the serving runtime's contributed
            // catalog. That runtime admits the Action, field and Resource.
            if (parseQualifiedPluginActionId(actionIdRaw) && !deps.resolveInputType && deps.readAdmittedInputTypeOptions) {
              return readAdmittedOptions(deps.readAdmittedInputTypeOptions);
            }
            let contributedDefinition: ActionDefinitionSummaryV1 | null = null;
            try {
              getActionSpec(actionIdRaw as ActionId);
            } catch {
              contributedDefinition = getContributedActionDefinition(actionIdRaw, ctx);
              if (!contributedDefinition) {
                return actionInputIssueFailure({ code: 'unknown_action', path: ['actionId'] });
              }
            }
            if (contributedDefinition) {
              if (!isContributedActionDefinitionEnabled(contributedDefinition, ctx)) {
                return actionDisabled(null);
              }
              const field = findActionInputFieldHint(contributedDefinition, fieldPath);
              if (!field) {
                // Contributed JSON Schema does not define the Action options
                // protocol. Only explicit inputHints options are representable.
                return { ok: false, errorCode: 'unavailable', error: 'unavailable' };
              }
              const typedOptions = await resolveTypedFieldOptions(field, contributedDefinition.id);
              if (typedOptions) return typedOptions;
              const staticOptions = serializeActionFieldOptions(field);
              if (field.options !== undefined) {
                return {
                  ok: true,
                  result: {
                    actionId: contributedDefinition.id,
                    fieldPath,
                    optionsSourceId: null,
                    options: filterResolvedActionOptions(staticOptions, data),
                  },
                };
              }
              optionsSourceId = readInputFieldOptionsSourceId(field) ?? '';
              if (!optionsSourceId) return { ok: false, errorCode: 'unavailable', error: 'unavailable' };
              admittedInputTypeSource = field.inputType !== undefined;
            } else {
            const requestedSpec = getActionSpecForCatalogSurface({
              id: actionIdRaw as ActionId,
              surface: ctx.surface ?? null,
              voiceTransport: ctx.voiceActionTransport ?? 'named_only',
              isActionEnabled: (id) => isActionEnabled(getActionSpec(id), ctx),
            });
            if (!requestedSpec) {
              const disabledSpec = getActionSpec(actionIdRaw as ActionId);
              return actionDisabled(resolveAvailabilityForContext(disabledSpec, ctx));
            }
            const field = findActionInputFieldHint(ctx.surface === 'voice'
              ? resolveActionCatalogSurfaceProjection(requestedSpec, 'voice') : requestedSpec, fieldPath);
            if (!field) {
              return actionInputIssueFailure({ code: 'unknown_field', path: ['fieldPath'] });
            }

            if (composerGrant && binding?.target.kind === 'session') {
              if (normalizeId(data.sessionId) !== binding.target.sessionId) {
                return { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied', details: { reason: 'target_not_granted' } };
              }
              const read = await deps.readSessionComposerMetadata?.({ sessionId: binding.target.sessionId, serverId: binding.serverIdentityId }, ctx);
              if (!read) return { ok: false, errorCode: 'unavailable', error: 'unavailable' };
              if (!read.ok) return read;
              return {
                ok: true,
                result: {
                  actionId: requestedSpec.id,
                  fieldPath,
                  optionsSourceId: SESSION_COMPOSER_OPTIONS_SOURCE_ID_V1,
                  options: [],
                  composerOptionsInput: projectComposerOptionsInputV1(read.result, composerGrant),
                },
              };
            }

            const typedOptions = await resolveTypedFieldOptions(field, requestedSpec.id);
            if (typedOptions) return typedOptions;

            const staticOptions = serializeActionFieldOptions(field);

            if (field.options !== undefined) {
              return {
                ok: true,
                result: {
                  actionId: requestedSpec.id,
                  fieldPath,
                  optionsSourceId: null,
                  options: filterResolvedActionOptions(staticOptions, data),
                },
              };
            }

            optionsSourceId = readInputFieldOptionsSourceId(field) ?? directOptionsSourceId;
            admittedInputTypeSource = field.inputType !== undefined;
            }
          }

          const inputTypeSource = optionsSourceId === directOptionsSourceId ? directInputTypeSource : parseInputTypeOptionsSourceId(optionsSourceId);
          if (inputTypeSource && 'pluginId' in inputTypeSource && !admittedInputTypeSource) {
            return { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied' };
          }

          if (!optionsSourceId) {
            return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          }

          const draftInput = readRecord(data.draftInput);
          const dependencyInput: Record<string, unknown> = {
            ...draftInput,
            ...data,
            // Only the reviewed outer hint path selects a field-bound source.
            fieldPath,
          };
          const backendTargetKeys = Array.isArray(dependencyInput.backendTargetKeys)
            ? dependencyInput.backendTargetKeys.filter((value): value is string => typeof value === 'string')
            : [];
          if (!normalizeId(dependencyInput.backendTargetKey) && backendTargetKeys.length === 1) {
            dependencyInput.backendTargetKey = backendTargetKeys[0];
          }
          // A review's Team credential model needs exactly one engine, named as its Agent target.
          const engineIds = actionIdRaw === 'review.start' && Array.isArray(dependencyInput.reviewers)
            ? dependencyInput.reviewers.flatMap(value => {
              const reviewer = readRecord(value);
              return reviewer.kind === 'engine' && typeof reviewer.engineId === 'string' ? [reviewer.engineId] : [];
            }) : [];
          if (!normalizeId(dependencyInput.backendTargetKey) && engineIds.length === 1) {
            const engineTargetKey = tryNormalizeExecutionBackendOptionValue(engineIds[0]!);
            if (engineTargetKey) dependencyInput.backendTargetKey = engineTargetKey;
          }
          const requiresErgonomicRunTarget = (
            actionIdRaw === 'subagents.plan.start'
            || actionIdRaw === 'subagents.delegate.start'
            || actionIdRaw === 'voice_agent.start'
          ) && (
            optionsSourceId === 'agents.models.available'
            || optionsSourceId === 'agents.config_options.available'
            || optionsSourceId === 'sessions.spawn.connected_services.available'
            || optionsSourceId === 'teams.credential_models.available'
          );
          if (requiresErgonomicRunTarget && !normalizeId(dependencyInput.backendTargetKey)) {
            return {
              ok: false,
              errorCode: 'missing_option_dependency',
              error: 'Select one backend target in draftInput before resolving dependent options.',
              details: {
                requiredDraftPath: 'backendTargetKeys',
                example: { draftInput: { backendTargetKeys: ['agent:pi'] } },
              },
            };
          }

          const dynamic = await resolveInputOptions({
            sameHome: (left, right) => isSameHome(left, right, ctx),
            executeOwnerAction: (ownerActionId, ownerInput, ownerContext = ctx) => executeHostChild(ownerActionId, ownerInput, ownerContext),
            readFailure: readActionFailureEnvelope,
            resolveSessionId: resolveSessionIdFromInput,
            reviewScope: reviewScopeForInput,
            deps,
            ctx,
            actionId: actionIdRaw ? actionIdRaw as ActionId : null,
            optionsSourceId,
            input: dependencyInput,
            query: { draftInput, ...(fieldPath ? { fieldPath } : {}),
              ...(typeof data.query === 'string' ? { query: data.query } : {}),
              ...(typeof data.cursor === 'string' ? { cursor: data.cursor } : {}) },
            consumer: optionsConsumer,
            ...(optionValues ? { values: optionValues } : {}),
            includeSpawnModelCatalog: actionIdRaw === SESSION_SPAWN_NEW_ACTION_ID_V1 && fieldPath === 'modelSelection',
          });
          if (!dynamic.ok) return dynamic;
          if (optionsSourceId === 'usage.filters.projects' && (data.limit !== undefined || data.cursor !== undefined)) {
            const queryKey = JSON.stringify([optionsSourceId, ctx.serverId, ctx.runtimeAccountId, draftInput, data.query, optionValues]);
            const page = pageResolvedStringActionOptions(dynamic.result, data, queryKey);
            return page
              ? { ok: true, result: { actionId: actionIdRaw || null, fieldPath: fieldPath || null, optionsSourceId, ...page } }
              : actionInputIssueFailure({ code: 'invalid_cursor', path: ['cursor'] });
          }
          const modelQuery = ctx.surface === 'voice' && actionIdRaw === SESSION_SPAWN_NEW_ACTION_ID_V1 && fieldPath === 'modelSelection'
            && typeof data.query === 'string' ? data.query.trim() : '';
          const modelCandidates = modelQuery ? filterResolvedActionOptions(dynamic.result, { values: optionValues }) : null;
          const options = modelCandidates ? matchSpokenSpawnModelOptions(modelCandidates, modelQuery)
            : filterResolvedActionOptions(dynamic.result, data);
          if (modelCandidates && options.length === 0) {
            return { ok: false, errorCode: 'provider_model_not_found', error: 'provider_model_not_found',
              details: {
                candidates: filterResolvedActionOptions(modelCandidates, { limit: typeof data.limit === 'number' ? data.limit : null }),
                ...voiceTeamCatalogFailureDetails(dynamic.teamCatalogFailureCause),
              } };
          }

          return {
            ok: true,
            result: {
              actionId: actionIdRaw || null,
              fieldPath: fieldPath || null,
              optionsSourceId: dynamic.optionsSourceId === null ? null : optionsSourceId,
              options,
              ...(dynamic.nextCursor === undefined ? {} : { nextCursor: dynamic.nextCursor }),
              ...(dynamic.emptyAction === undefined || optionValues !== undefined ? {} : { emptyAction: dynamic.emptyAction }),
              ...(dynamic.modelCatalog ? { modelCatalog: dynamic.modelCatalog } : {}),
              ...(dynamic.teamCatalogFailureCause ? { teamCatalogFailureCause: dynamic.teamCatalogFailureCause } : {}),
              ...(dynamic.machineRecipeDetails === undefined ? {} : { machineRecipeDetails: dynamic.machineRecipeDetails }),
              ...(dynamic.executionRunDetails === undefined ? {} : { executionRunDetails: dynamic.executionRunDetails }),
              ...(dynamic.executionRunListIncomplete === true ? { executionRunListIncomplete: true } : {}),
            },
          };
        }

        if (actionId === GITHUB_STAR_STATUS_ACTION_ID_V1 || actionId === GITHUB_STAR_ACTION_ID_V1) {
          if (actionId === GITHUB_STAR_ACTION_ID_V1
            && (ctx.surface !== 'ui' || !isHomeAdmittedPresentUserHostInvocation(ctx, actionId))) {
            return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
          }
          if (!deps.invokeContributedAction) return { ok: true, result: { status: 'web' } };
          const expectedLogin = readNonEmptyString(readRecord(parsed.data).expectedLogin);
          const result = await deps.invokeContributedAction({
            action: { pluginId: GITHUB_STAR_PLUGIN_ID_V1, localId: GITHUB_STAR_CONTRIBUTION_IDS_V1[actionId] },
            input: expectedLogin ? { expectedLogin } : {},
            context: childHistory(ctx),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          });
          if (!result.ok && (
            result.errorCode === 'plugin_action_unavailable'
            || result.errorCode === 'contributed_action_unavailable'
            || (actionId === GITHUB_STAR_STATUS_ACTION_ID_V1 && result.errorCode === 'plugin_disabled')
          )) {
            return { ok: true, result: { status: 'web' } };
          }
          return result;
        }

        if (actionId === 'action.invoke') {
          if (!deps.invokeContributedAction) {
            return {
              ok: false,
              errorCode: 'contributed_action_unavailable',
              error: 'contributed_action_unavailable',
            };
          }
          const invocation = data as z.infer<typeof ActionInvokeInputSchema>;
          if (sessionReadSetFailures && !ctx.sessionTargetsV1) {
            return { ok: true, result: { kind: 'sessionReadSet', result: null, failures: sessionReadSetFailures } };
          }
          if (invocation.expectedContributorOccurrenceId !== undefined) {
            if (ctx.expectedContributedActionOccurrenceId !== undefined
              && ctx.expectedContributedActionOccurrenceId !== invocation.expectedContributorOccurrenceId) {
              return { ok: false, errorCode: 'plugin_action_generation_retired', error: 'plugin_action_generation_retired',
                details: { actionHandlerInvocation: 'notStarted' } };
            }
            ctx = { ...ctx, expectedContributedActionOccurrenceId: invocation.expectedContributorOccurrenceId };
          }
          if (invocation.requiredReadOnly) ctx = { ...ctx, admittedReadOnlyContributedAction: true };
          const qualifiedActionId = formatQualifiedPluginActionId(invocation.action);
          // Sign the subject the target Ask records and its replay verifies: the
          // contributed Action and its input. The contributor occurrence and
          // delivery hints admit only this live call. The Ask records only a
          // JSON input; without one it records no Ask (approval_input_unrepresentable).
          const approvalSubject = invocation.input === undefined ? null
            : projectTargetActionApprovalInvocationV1({ qualifiedActionId, input: invocation.input });
          const targetSessionId = normalizeId(ctx.defaultSessionId) || null;
          const admittedSessionProfileId = ctx.actionCaller?.kind === 'session' && ctx.actionCaller.sessionId === targetSessionId
            ? ctx.approvalProfile?.resolution.status === 'available' ? ctx.approvalProfile.resolution.requestedId
              : ctx.approvalProfile !== undefined || ctx.approvalProfileId === null ? null : undefined
            : undefined;
          const approvalExecutionOrigin = await prepareApprovalExecutionOrigin({
            actionId: 'action.invoke',
            input: approvalSubject?.actionArgs ?? data,
            context: ctx,
            targetSessionId,
          }, admittedSessionProfileId);
          const contributedDefinition = getContributedActionDefinition(qualifiedActionId, ctx);
          const runActionOperation = ctx.runActionOperation ?? deps.runActionOperation;
          const invoke = (executionContext: ActionExecutorContext) => deps.invokeContributedAction!({
            action: invocation.action,
            input: invocation.input,
            ...(invocation.clientId === undefined ? {} : { clientId: invocation.clientId }),
            ...(invocation.messageActionReference ? { messageActionReference: invocation.messageActionReference } : {}),
            context: executionContext.actionCaller?.kind === 'workflowRun'
              || executionContext.externalActionExecutionAuthorization?.binding.workflowActionOrigin
              ? { ...executionContext, readWorkflowInvocation: reference => readWorkflowInvocation(reference, executionContext) }
              : executionContext,
            ...(approvalExecutionOrigin.ok ? { approvalExecutionOrigin: approvalExecutionOrigin.origin } : {}),
            ...(ctx.requiredContributedActionDangerLevel ? { requiredDangerLevel: ctx.requiredContributedActionDangerLevel } : {}),
            ...(deps.resolveEnvironmentApprovalScope ? { resolveEnvironmentApprovalScope: deps.resolveEnvironmentApprovalScope } : {}),
            ...(executionContext.signal ? { signal: executionContext.signal } : {}),
          });
          // The wrapper retains host invocation context. The contributed receiver
          // owns operation observation under the registry contribution key.
          const invoked = contributedDefinition?.operation && runActionOperation && !ctx.operationAcceptance
            ? await runActionOperation({ actionId: 'action.invoke', input: data, context: ctx, execute: invoke })
            : await invoke(ctx);
          if (sessionReadSetFailures && invoked.ok) {
            return { ...invoked, result: { kind: 'sessionReadSet', result: invoked.result, failures: sessionReadSetFailures } };
          }
          // Another Action this press reached needs the person's review before any
          // effect. Carry this press's own review back; its digest-bound re-press
          // admits the whole press once (owner 2026-11-15, option A).
          if (!invoked.ok && invoked.errorCode === 'action_interactive_review_required' && !reviewAdmitted
            && readRecord(invoked.details).reviewDigest === undefined && ctx.surface === 'ui'
            && (isPresentUserHostInvocation(ctx) || isHomeAdmittedPresentUserHostInvocation(ctx, 'action.invoke'))) {
            const review = await prepareCurrentApproval(true);
            if (review && !('ok' in review)) return reviewRefusal(review);
          }
          return invoked;
        }
        const dispatchAgentsSubagents2Result = await dispatchAgentsSubagents2({ actionId, deps, data, ctx, parsed });
        if (dispatchAgentsSubagents2Result !== null) return dispatchAgentsSubagents2Result;
        const dispatchRunsDispatch1Result = await dispatchRunsDispatch1({ actionId, parsed, ctx, deps, data, dispatchFacts, startExecutionRunWithSelection,
          executeFollowUp: (id, input, context) => executeChild(id, input, context, false) });
        if (dispatchRunsDispatch1Result !== null) return dispatchRunsDispatch1Result;

        if (actionId === 'wait') {
          const request = (parsed.data as z.infer<typeof WaitActionInputV1Schema>);
          // The target cannot choose credentials: agree with the host's captured Home.
          if (!ctx.serverId || !isSameHome(request.target.serverId, ctx.serverId, ctx)) {
            return { ok: true, result: { target: request.target, condition: request.condition, disposition: 'permission_denied' } };
          }
          const unwrap = (result: ActionExecuteResult) => result.ok ? result.result : result;
          const result = await executeWaitActionV1(request, {
            operation: async (target, options) => {
              const input = {
                serverId: target.serverId, machineId: target.machineId, operationId: target.operationId, waitForTerminal: true,
              };
              const context = { ...ctx, ...(options.signal ? { signal: options.signal } : {}) };
              const sessionChild = ctx.actionCaller?.kind === 'session' ? ctx.executeOrdinaryChildAction : undefined;
              const observed = sessionChild
                ? await executeChild(ACTION_OPERATION_GET_ACTION_ID_V1, input, context, false,
                  (id, childInput, child) => sessionChild(id, childInput, { actionRequestId: child.actionRequestId, signal: child.signal }))
                : await executeHostChild(ACTION_OPERATION_GET_ACTION_ID_V1, input, context);
              if (!observed.ok) return observed;
              const response = observed.result;
              if (response && typeof response === 'object' && 'kind' in response && response.kind === 'found' && 'operation' in response) {
                return { disposition: 'matched', snapshot: response.operation };
              }
              return { disposition: 'target_unavailable' };
            },
            execution: async (target, options) => unwrap(await executeHostChild('execution.run.wait', {
              runId: target.runId,
              condition: options.condition.kind,
              ...(target.sessionId ? { sessionId: target.sessionId } : { target: { kind: 'detached' } }),
              ...(options.timeoutMs === null ? {} : { timeoutSeconds: Math.ceil(options.timeoutMs / 1000) }),
            }, { ...ctx, executionRunTargetMachineId: target.machineId,
              ...(options.onSnapshot ? { onWaitSnapshot: options.onSnapshot } : {}),
              ...(options.signal ? { signal: options.signal } : {}) })),
            workflow: async (target, options) => unwrap(await executeHostChild('workflow.run.wait', {
              runId: target.runId,
              conditions: options.condition.kind === 'terminal' ? ['terminal']
                : options.condition.kind === 'needs_attention' ? ['attention'] : ['terminal', 'attention'],
              ...(options.timeoutMs === null ? {} : { timeoutSeconds: Math.ceil(options.timeoutMs / 1000) }),
            }, { ...ctx, ...(options.onSnapshot ? { onWaitSnapshot: options.onSnapshot } : {}),
              ...(options.signal ? { signal: options.signal } : {}) })),
            ...(deps.invokeContributedAction ? {
              plugin: async (input, options) => {
                if (input.target.kind !== 'plugin_source' || input.condition.kind !== 'plugin') return { disposition: 'unsupported_condition' };
                const invocation = {
                  action: { pluginId: input.target.pluginId, localId: input.condition.actionLocalId },
                  input: { sourceId: input.target.sourceId, condition: input.condition.condition,
                    ...(options.timeoutMs === null ? {} : { timeoutMs: Math.max(0, options.deadlineMs! - Date.now()) }) },
                };
                const denied = await admitCredentialScope('action.invoke', ctx, invocation);
                if (denied) return denied;
                const approvalExecutionOrigin = await prepareApprovalExecutionOrigin({
                  actionId: 'action.invoke', input: invocation, context: ctx,
                  targetSessionId: normalizeId(ctx.defaultSessionId) || null,
                });
                return unwrap(await deps.invokeContributedAction!({
                  ...invocation,
                  context: ctx,
                  ...(approvalExecutionOrigin.ok ? { approvalExecutionOrigin: approvalExecutionOrigin.origin } : {}),
                  ...(deps.resolveEnvironmentApprovalScope ? { resolveEnvironmentApprovalScope: deps.resolveEnvironmentApprovalScope } : {}),
                  ...(options.signal ? { signal: options.signal } : {}),
                }));
              },
            } : {}),
            ...(deps.sessionAwarenessWait ? {
              session: async (input, options) => deps.sessionAwarenessWait!({
                context: ctx, input, options,
                readAwareness: async () => input.target.kind === 'session'
                  ? unwrap(await executeHostChild('session.activity.get', {
                      sessionId: input.target.sessionId, view: 'awareness',
                    }, { ...ctx, ...(options.signal ? { signal: options.signal } : {}) })) : null,
              }),
            } : {}),
          }, { ...(ctx.signal ? { signal: ctx.signal } : {}),
            ...(ctx.onWaitSnapshot ? { onSnapshot: ctx.onWaitSnapshot } : {}) });
          return { ok: true, result };
        }
        const dispatchRunsDispatch2Result = await dispatchRunsDispatch2({ actionId, data, parsed, ctx, deps });
        if (dispatchRunsDispatch2Result !== null) return dispatchRunsDispatch2Result;
        if (actionId === TEAM_SETUP_RUN_ACTION_ID_V1) {
          const setup = withoutClientActionInput(parsed.data) as TeamSetupBatchInputV1;
          return await runTeamSetupBatch(setup, ctx);
        }
        const dispatchProjectsDispatch1Result = await dispatchProjectsDispatch1({ actionId, deps, parsed, ctx, executeHostChild, admittedClientContext });
        if (dispatchProjectsDispatch1Result !== null) return dispatchProjectsDispatch1Result;

        if (actionId === WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1) {
          const input = WorkflowAnomalyBacktestInputV1Schema.parse(parsed.data);
          const result = await executeWorkflowAnomalyBacktestV1(input,
            invocation => executeHostChild(ACTION_INVOKE_ACTION_ID_V1, invocation,
              { ...ctx, requiredContributedActionDangerLevel: 'safe' }));
          return result.ok ? completeActionResult(result.result) : result;
        }

        if (actionId === 'workflow.trigger.test') {
          return completeActionResult(testAutomationEventV1((parsed.data as z.infer<typeof AutomationEventTestInputV1Schema>)));
        }
        if (actionId === 'workflow.starters.list') {
          return completeActionResult(listWorkflowStarterExamplesV1(parsed.data as z.infer<typeof WorkflowStartersListInputV1Schema>));
        }
        if (actionId === 'workflow.starters.resolve') {
          const input = (parsed.data as z.infer<typeof WorkflowStartersResolveInputV1Schema>);
          const example = getWorkflowStarterExamplesV1().find((entry) => entry.key === input.key);
          if (!example) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          return completeActionResult(materializeWorkflowStarterExample(example, input));
        }

        if (actionId === 'workflow.events.list') {
          if (!deps.workflowEventsList) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const input = (parsed.data as z.infer<typeof WorkflowEventsListInputV1Schema>);
          if (input.serverId && ctx.serverId && !isSameHome(input.serverId, ctx.serverId, ctx)) {
            return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
          }
          return completeActionResult(await deps.workflowEventsList({ ...input,
            ...(!input.serverId && ctx.serverId ? { serverId: ctx.serverId } : {}),
          }, ctx));
        }

        if (isWorkflowAuthoringActionId(actionId)) {
          if (!deps.workflowAuthoringAction) return { ok: true, result: { status: 'unavailable' } };
          return completeActionResult(await deps.workflowAuthoringAction({ actionId, input: parsed.data, context: ctx,
            ...(ctx.signal ? { signal: ctx.signal } : {}) }));
        }

        if (actionId === 'session.organization.move') {
          if (!deps.sessionOrganizationMove) return { ok: true, result: { status: 'unavailable' } };
          return completeActionResult(await deps.sessionOrganizationMove({ input: parsed.data,
            ...(ctx.signal ? { signal: ctx.signal } : {}) }));
        }

        const appearanceResult = await dispatchSessionOrganizationAppearance({ actionId, admittedInput, deps, ctx,
          sameHome: (left, right) => isSameHome(left, right, ctx) });
        if (appearanceResult) return appearanceResult;

        if (actionId === 'session.organization.pin.set') {
          if (!deps.sessionOrganizationPinSet) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const input = parsed.data as AdmittedActionInputById['session.organization.pin.set'];
          if (input.serverId && ctx.serverId && !isSameHome(input.serverId, ctx.serverId, ctx)) {
            return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
          }
          // One batch names Sessions of one Home: the first Session selects it when no Home is named.
          const serverId = input.serverId ?? resolveServerIdForSession(deps, ctx, input.sessionIds[0]);
          const request = SetSessionPinRequestSchema.parse({ pinned: input.pinned,
            ...(input.surface ? { surface: input.surface } : {}),
            ...(input.sortKey !== undefined ? { sortKey: input.sortKey } : {}),
          });
          const result = await deps.sessionOrganizationPinSet({ context: ctx, sessionIds: input.sessionIds, request, serverId,
            ...(ctx.signal ? { signal: ctx.signal } : {}) });
          const failure = readActionFailureEnvelope(result);
          if (failure) return failure;
          const output = readSessionOrganizationBatchResponseV1(input.sessionIds, result);
          const membership = (request.surface ?? 'list') === 'rail' ? 'railPinned' : 'listPinned';
          if (!output || output.results.some(entry => {
            if (!entry.ok) return false;
            const acknowledged = SetSessionPinResponseSchema.safeParse(entry.result);
            return !acknowledged.success || (acknowledged.data.pin === null ? request.pinned
              : acknowledged.data.pin.sessionId !== entry.sessionId || acknowledged.data.pin[membership] !== request.pinned);
          })) return invalidActionOutputFailure();
          return completeActionResult(output);
        }

        if (actionId === 'composer.transaction.apply' || actionId === 'composer.attachments.pick' || actionId === 'repository.upload.pick') {
          if (!deps.composerIngress) return { ok: true, result: { status: actionId === 'composer.transaction.apply' ? 'composerUnavailable' : 'unavailable' } };
          return completeActionResult(await deps.composerIngress({ actionId, input: parsed.data, context: ctx,
            ...(ctx.signal ? { signal: ctx.signal } : {}) }));
        }

        if (actionId === 'media.annotation.read' || actionId === 'media.annotation.apply') {
          if (!deps.mediaAnnotation) return completeActionResult({ status: 'unavailable', reason: 'annotation.targetUnavailable' });
          const request = actionId === 'media.annotation.read'
            ? { actionId, input: parsed.data as AdmittedActionInputById['media.annotation.read'] }
            : { actionId, input: parsed.data as AdmittedActionInputById['media.annotation.apply'] };
          return completeActionResult(await deps.mediaAnnotation({ ...request, context: ctx,
            ...(ctx.signal ? { signal: ctx.signal } : {}) }));
        }

        if (isActionFamilyId(actionId, InternalTaskActionIdSchema)) {
          const savesPlan = actionId === INTERNAL_TASK_CREATE_ACTION_ID_V1 && 'plan' in readRecord(admittedInput);
          const savesWorkflowPlan = savesPlan && readRecord(readRecord(admittedInput).plan).kind === 'workflow';
          if (!deps.internalTaskAction) return savesPlan
            ? { ok: false, errorCode: 'task_storage_unavailable', error: 'task_storage_unavailable', effectAttempted: false }
            : { ok: true, result: { status: 'unavailable' } };
          if (actionId === INTERNAL_TASK_EDIT_ACTION_ID_V1) {
            const edit = parsed.data as AdmittedActionInputById[typeof actionId];
            const immediateCaller = ctx.actionCaller;
            if ('trackerCopy' in edit && (immediateCaller?.kind !== 'plugin'
              || immediateCaller.pluginId !== TRIAGE_TASKS_COPY_JOB_ACTION_REF_V1.pluginId
              || immediateCaller.contributionLocalId !== TRIAGE_TASKS_COPY_JOB_ACTION_REF_V1.localId)) {
              return { ok: false, errorCode: 'permission_denied', error: 'permission_denied', effectAttempted: false };
            }
            if ('expectedLeadSessionId' in edit) {
              const sessionId = edit.fields.assignee.sessionId;
              const serverId = resolveServerIdForSession(deps, ctx, sessionId);
              if (!serverId || !deps.sessionStatusGet) {
                return { ok: false, errorCode: 'session_target_unavailable', error: 'session_target_unavailable' };
              }
              const read = await deps.sessionStatusGet({ sessionId, serverId, context: ctx, signal: ctx.signal });
              const refusal = readHandoverSessionOwnerFailure(sessionId, read);
              if (refusal) return refusal;
            }
          }
          // Approval authorizes the effect. The attempt still belongs to the original caller.
          const origin = ctx.approvedActionReplay?.origin;
          const caller = readInitiatingActionCallerV1(origin?.caller ?? ctx.actionCaller);
          const sessionId = caller?.kind === 'session' ? caller.sessionId
            : caller?.kind === 'workflowRun' && actionId !== INTERNAL_TASK_EDIT_ACTION_ID_V1 ? (origin ? origin.sessionId : ctx.defaultSessionId) : undefined;
          const runId = caller?.kind === 'workflowRun' ? caller.runId : (origin ? origin.runId : ctx.runtimeRunId);
          // Use the initiating caller, including a mounted App press, without borrowing an approver's identity.
          const directActor = !caller || caller.kind === 'host' ? deriveActionActorV1(origin ? {
            surface: origin.surface, authority: origin.authority, actionCaller: caller, runtimeAccountId: origin.accountId,
          } : { ...ctx, presentUserApproval: undefined, presentUserConfirmation: undefined }, actionId) : undefined;
          const personPressed = caller?.kind === 'plugin' && caller.startedBy === 'user' && !ctx.foreignPage;
          const requester = runId !== undefined ? undefined
            : personPressed ? (origin ? origin.accountId : ctx.runtimeAccountId)
              : directActor?.actorKind === 'person' ? directActor.accountId : undefined;
          const acceptanceAuthor = readNonPersonAcceptanceActorV1(caller)
            ?? (requester === undefined ? undefined : { kind: 'person' as const, accountId: requester });
          const { internalTaskAction } = deps;
          const taskInput = readRecord(admittedInput);
          const claim = readRecord(taskInput.claim);
          const workflowTakeRunId = claim.kind === 'take' ? readActionWorkflowOriginRunIdV1({ ...ctx, actionCaller: caller }) : undefined;
          const reobserve = parseQualifiedPluginActionId(PULL_REQUEST_REVIEW_TRIAGE_ACTION_IDS.reobserve);
          const result = await executeItemShareActionV1({ actionId, input: admittedInput,
            openRecord: itemKind => openItemShareRecord(actionId, itemKind, ctx),
            callHome: shares => internalTaskAction({ actionId, input: admittedInput, context: ctx, acceptanceAuthor, ...(shares ? { shares } : {}),
              ...(workflowTakeRunId === undefined ? {} : { workflowTakeRunId }),
              ...(sessionId ? { claimant: { sessionId, ...(runId === undefined ? {} : { runId }) } } : {}),
              readOutsideBlockers: async blockers => {
                if (!reobserve) return [];
                const child = { action: reobserve, requiredReadOnly: true, input: { v: 1, blockers } };
                const response = ctx.executeOrdinaryChildAction
                  ? await ctx.executeOrdinaryChildAction(ACTION_INVOKE_ACTION_ID_V1, child)
                  : await executeChild(ACTION_INVOKE_ACTION_ID_V1, child, ctx, false);
                if (!response.ok) return [];
                const result = readRecord(response.result);
                if (result.kind !== 'blocker_states' || !Array.isArray(result.states) || result.states.length !== blockers.length) return [];
                return result.states.map(state => state === 'open' || state === 'closed' ? state : undefined);
              },
              linkedEvidence: createTodoLinkedEvidenceReaderV1((childId, childInput, sourceSessionId) => {
                const childContext = ordinaryChildContext(ctx);
                return executeHostChild(childId, childInput, sourceSessionId ? {
                  ...childContext, defaultSessionId: sourceSessionId, defaultSessionMachineId: undefined,
                  externalActionTarget: { kind: 'session', sessionId: sourceSessionId },
                } : childContext);
              }),
              ...(ctx.signal ? { signal: ctx.signal } : {}) }) });
          if ('ok' in result) return result;
          if (savesWorkflowPlan) {
            if (result.status === 'uncertain') {
              return { ok: false, errorCode: result.reason, error: result.reason };
            }
            if (result.status === 'refused' || result.status === 'unavailable' || result.status === 'failed') {
              const reason = result.status === 'unavailable' ? 'task_storage_unavailable' : result.reason;
              return { ok: false, errorCode: reason, error: reason, ...(result.status === 'failed' ? {} : { effectAttempted: false }) };
            }
          }
          // A rule's refused start ends its step with the Task's own reason.
          const ruleStartsTask = ctx.workflowAutomationCause?.kind === 'trigger'
            && (claim.kind === 'take' || taskInput.start !== undefined);
          // An exact Start or keyed Give Back settles in the Task result union. Review corrections
          // still use Action errors to decide if an already-created Session can resume.
          const settlesTaskTake = (actionId === 'tasks.internal.read' && readRecord(taskInput.start).expectedVersion !== undefined)
            || (actionId === 'tasks.internal.create' && claim.kind === 'take')
            || (actionId === 'tasks.internal.transition' && claim.kind === 'take'
              && (taskInput.start !== undefined || ctx.admittedTaskStart !== undefined
                || (claim.takeKey !== undefined && claim.returnVersion === undefined)));
          if (!savesPlan && result.status === 'refused' && (ruleStartsTask || (!settlesTaskTake
            && (result.reason === 'task_version_conflict' || result.reason === 'task_claim_lost' || result.reason === 'task_not_ready')))) {
            return {
              ok: false, errorCode: result.reason, error: result.reason,
              ...('blockerTitles' in result && result.blockerTitles !== undefined
                ? { details: { blockerTitles: result.blockerTitles } } : {}),
            };
          }
          if (actionId === 'tasks.internal.transition' && result.status === 'applied') {
            const transition = InternalTaskTransitionInputSchema.safeParse(admittedInput);
            if (transition.success) {
              const discussionDraftFailure = await createSettledTaskDiscussionDraft(transition.data,
                result as Extract<InternalTaskMutationOutput, { status: 'applied' }>, ctx, executeHostChild);
              if (discussionDraftFailure) return completeActionResult({ ...result, discussionDraftFailure });
            }
          }
          return completeActionResult(result);
        }

        if (actionId === 'session.pending.reorder' || actionId === 'tasks.internal.reorder') {
          if (!deps.listReorder) return { ok: true, result: { status: 'unavailable' } };
          return completeActionResult(await deps.listReorder({ actionId, input: parsed.data, context: ctx,
            ...(ctx.signal ? { signal: ctx.signal } : {}) }));
        }

        if (actionId === 'tasks.internal.session.link') {
          if (!deps.todoSessionLink) return { ok: true, result: { status: 'unavailable' } };
          return completeActionResult(await deps.todoSessionLink({ input: parsed.data, context: ctx,
            ...(ctx.signal ? { signal: ctx.signal } : {}) }));
        }
        const dispatchSessionLifecycle1Result = await dispatchSessionLifecycle1({ actionId, deps, parsed, ctx, data, isDeferredApprovalResult, stopThenArchiveSession, executeHostChild });
        if (dispatchSessionLifecycle1Result !== null) return dispatchSessionLifecycle1Result;
        const dispatchSessionHandoffResult = await dispatchSessionHandoff({ actionId, parsed, ctx, data, deps });
        if (dispatchSessionHandoffResult !== null) return dispatchSessionHandoffResult;
        const dispatchWorkspaceSyncResult = await dispatchWorkspaceSync({ actionId, deps, ctx, parsed });
        if (dispatchWorkspaceSyncResult !== null) return dispatchWorkspaceSyncResult;

        if (actionId === 'session.spawn_new') {
          const finishReviewHandover = async (spawn: ActionExecuteResult, task: Parameters<typeof takeReviewTaskReturnV1>[0],
            firstTurn: NonNullable<SessionSpawnNewInputV2['initialInput']>, creationKey: string | undefined) => {
            if (!spawn.ok || isDeferredApprovalResult(spawn)) return spawn;
            const birth = readRecord(spawn.result);
            if (birth.type !== 'success' || typeof birth.sessionId !== 'string' || !firstTurn.text) return spawn;
            const sessionId = birth.sessionId;
            const idempotencyKey = creationKey ?? ctx.actionRequestId;
            const handoverContext = { ...ctx, actionRequestId: idempotencyKey };
            const afterBirth = (failure: Extract<ActionExecuteResult, { ok: false }>, retry: boolean) => ({
              ...failure, effectAttempted: true as const,
              details: { ...readRecord(failure.details), reviewHandoverSessionId: sessionId, retryReviewHandover: retry },
            });
            const take = await takeReviewTaskReturnV1(task, sessionId, handoverContext, executeHostChild);
            if (take) return take.ok ? take : afterBirth(take, take.effectAttempted !== false);
            const saved = await saveReviewTaskCorrectionV1(task, firstTurn.text, handoverContext, executeHostChild);
            if (saved) return saved.ok ? saved : afterBirth(saved, true);
            const delivered = await executeHostChild('session.message.send', {
              sessionId, message: firstTurn.text,
              ...(firstTurn.structuredInput ? { structuredInput: firstTurn.structuredInput } : {}),
              ...(firstTurn.workStartPreferencesV1 ? { workStartPreferencesV1: firstTurn.workStartPreferencesV1 } : {}),
              ...(idempotencyKey ? { idempotencyKey } : {}),
            }, { ...handoverContext, retainReviewSessionMessageForRetry: true });
            if (!delivered.ok) return afterBirth(delivered, true);
            if (isDeferredApprovalResult(delivered)) return delivered;
            const delivery = readRecord(delivered.result);
            const initialInput = delivery.status === 'rejected' ? { status: delivery.status, code: delivery.code }
              : delivery.status === 'outcomeUnknown' ? { status: delivery.status, localId: delivery.localId, code: delivery.code }
                : { status: delivery.status, localId: delivery.localId };
            return { ok: true as const, result: { ...birth, initialInput } };
          };
          if (homeSpawn?.success) {
            if (!deps.sessionSpawnNewHome) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
            const { reviewHandover, ...authored } = homeSpawn.data;
            const admitted = admitSessionSpawnNewActionInputV2(authored);
            if (!reviewHandover) return await deps.sessionSpawnNewHome(admitted, ctx);
            const linked = await readReviewTaskReturnV1(reviewHandover, ctx, deps, executeHostChild);
            if (linked?.kind === 'blocked') return linked.outcome;
            if (!linked) return await deps.sessionSpawnNewHome(admitted, ctx);
            const { initialInput, creationKey } = admitted;
            if (!creationKey || !initialInput?.text || initialInput.attachments || initialInput.reviewComments
              || admitted.brokerRetryOf || admitted.homePictureUploadIds) {
              return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters', effectAttempted: false };
            }
            const spawned = await deps.sessionSpawnNewHome({ ...admitted, initialInput: undefined, deferInitialInput: true }, ctx);
            const settled = await finishReviewHandover(spawned, linked.task, initialInput, creationKey);
            if (!settled.ok || isDeferredApprovalResult(settled)) return settled;
            return completeActionResult(SessionSpawnNewHomeActionSuccessV1Schema.parse(settled.result));
          }
          const authoredSpawn = admittedInput as z.infer<typeof SessionSpawnNewMachineActionInputV2Schema>;
          const linked = authoredSpawn.reviewHandover
            ? await readReviewTaskReturnV1(authoredSpawn.reviewHandover, ctx, deps, executeHostChild) : null;
          if (linked?.kind === 'blocked') return linked.outcome;
          const admitted = admitSessionSpawnNewActionInputV2(authoredSpawn);
          const firstTurn = linked?.kind === 'linked' ? admitted.initialInput : undefined;
          // The handover is a text correction. Keep unsupported composer input in its draft.
          if (linked?.kind === 'linked' && (!firstTurn?.text || firstTurn.attachments || firstTurn.reviewComments)) {
            return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters', effectAttempted: false };
          }
          const approvedOrigin = ctx.approvedActionReplay?.origin;
          const approvedManager = ctx.presentUserConfirmation?.requesterDisclosure
            && ctx.actionCaller?.kind === 'host' && ctx.authority === 'present_user'
            && approvedOrigin?.caller.kind === 'session' && approvedOrigin.agentStartWorkDepth !== undefined
            && !admitted.discussionParticipant && !ctx.sessionStartRunNamespace
            && ctx.admittedSessionRolesV1?.startedCrewRow?.crewName === undefined && admitted.manager === undefined
            ? { sessionId: approvedOrigin.caller.sessionId } : undefined;
          const admittedSpawnInput = {
            ...admitted,
            ...(firstTurn ? { initialInput: undefined } : {}),
            ...(approvedManager ? { manager: approvedManager } : {}),
          };
          if (admittedSpawnInput.initialVoiceConversation
            && (ctx.authority !== 'present_user' || isAgentCaller(ctx))) {
            return { ok: false, errorCode: 'permission_denied', error: 'permission_denied' };
          }
          if (!deps.sessionSpawnNew) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          // A signed Prepare binds the recipe; its launch takes the caller's permission limit.
          const preparation = startsReviewedPreparation(ctx, actionId, admittedInput)
            ? resolveSessionStartPermission(ctx, admittedSpawnInput.permissionMode) : undefined;
          if (preparation && !preparation.ok) return preparation.error;
          const preparationMode = preparation?.mode;
          const prepared = buildSessionSpawnNewArgs(
            preparationMode === undefined ? admittedSpawnInput : { ...admittedSpawnInput, permissionMode: preparationMode },
            ctx,
            legacyMetadataLabel,
            discussionParticipantLaunch,
          );
          if (!prepared.ok) return prepared;
          const approvedProfile = ctx.approvedLaunchProfile?.profileId === admittedSpawnInput.profileId
            ? ctx.approvedLaunchProfile : undefined;
          const args = { ...prepared.args, ...(firstTurn ? { settleBeforeFirstInput: true as const } : {}),
            admittedInput: approvedProfile
            ? { ...admittedSpawnInput, profileRevision: approvedProfile.revision } : admittedSpawnInput,
            executeSessionIsolationAcquire: (childInput: import('../machines/managed/actionsV1.js').ManagedAcquireInputV1, childContext: ActionExecutorContext) =>
              executeHostChild(MANAGED_ACQUIRE_ACTION_ID_V1, childInput, childContext),
            invokeAgentReadinessAction: (childId: SessionAgentReadinessActionIdV1, childInput: unknown) => {
              const role = readSessionAgentReadinessRoleV1(childId);
              if (!role) return Promise.resolve<ActionExecuteResult>({ ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' });
              const normalized = getActionSpec(childId).inputSchema.parse(childInput);
              const reviewedParent = readHostAdmittedReviewedChildV1(ctx);
              // A start received from another computer keeps the receiving computer's admission for its readiness.
              const receivingAdmission = readHostReviewedChildReceivingAdmissionV1(ctx);
              return invokeHostReviewedChildV1({
                ...(receivingAdmission ? { receivingAdmission } : {}),
                parent: { actionId, input: projectNativeJsonValueForTransport(
                  reviewedParent?.actionId === actionId ? reviewedParent.input : admittedInput,
                ) as Record<string, JsonValue> },
                context: ctx, reviewAdmitted: reviewAdmitted || Boolean(admittedReviewedChild),
                child: { action: childId, role, input: projectNativeJsonValueForTransport(normalized) },
                execute: (preparedInput, childContext) => executeHostChild(childId, preparedInput, childContext),
              });
            } };
          const continuation = ctx.invocationServices?.sessionCreation;
          const res = continuation
            ? await deps.sessionSpawnNew(args, continuation)
            : await deps.sessionSpawnNew(args);
          const spawned = completeSpawnActionResult(res);
          if (linked?.kind !== 'linked' || !firstTurn) return spawned;
          return finishReviewHandover(spawned, linked.task, firstTurn, authoredSpawn.creationKey);
        }
        const dispatchProjectsDispatch2Result = await dispatchProjectsDispatch2({ actionId, deps, data, ctx });
        if (dispatchProjectsDispatch2Result !== null) return dispatchProjectsDispatch2Result;

        // Domain refusals retain their acknowledged/current Source revision;
        // the outer Action result distinguishes transport/admission failures.
        if (isProjectReadinessActionIdV1(actionId)) {
          if (!ctx.serverId || !ctx.runtimeAccountId) return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
          if (!deps.projectReadinessRead) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:projects.readiness.read' };
          const input = data as import('../projects/readinessV1.js').ProjectReadinessReadInputV1;
          if (!isSameHome(input.serverId, ctx.serverId, ctx)) return { ok: false, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch' };
          const result = await deps.projectReadinessRead(input, ctx,
            (nestedActionId, nestedInput) => executeHostChild(nestedActionId, nestedInput, ctx));
          return 'errorCode' in result ? result : { ok: true, result };
        }
        if (isDeploymentBackupActionIdV1(actionId)) {
          if (!ctx.serverId || !ctx.runtimeAccountId) return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
          if (!deps.deploymentBackupAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const input = data as z.infer<(typeof DeploymentActionInputSchemasV1)[typeof actionId]>;
          const result = await deps.deploymentBackupAction(actionId, input, ctx);
          return 'errorCode' in result ? result : { ok: true, result };
        }
        if (actionId === 'deployments.backups.restore') {
          if (!ctx.serverId || !ctx.runtimeAccountId) return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
          if (!deps.deploymentRestore) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:deployments.backups.restore' };
          const input = data as z.infer<(typeof DeploymentActionInputSchemasV1)[typeof actionId]>;
          const result = await deps.deploymentRestore(input, ctx);
          return 'errorCode' in result ? result : { ok: true, result };
        }
        if (actionId === DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1) {
          if (!ctx.serverId || !ctx.runtimeAccountId) return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
          const input = data as z.infer<(typeof DeploymentActionInputSchemasV1)[typeof actionId]>;
          const result = isDeploymentEnvironmentContentTelemetryV1(input)
            ? await deps.deploymentAction?.(actionId, input, ctx)
            : await deps.deploymentTelemetrySet?.(input, ctx);
          if (!result) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          return completeActionResult(result, { treatReturnedErrorEnvelopeAsFailure: true });
        }
        if (actionId === 'deployments.environments.moveToRepository') {
          if (!ctx.serverId || !ctx.runtimeAccountId) return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
          if (!deps.deploymentMoveToRepository) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:deployments.environments.moveToRepository' };
          const input = data as z.infer<(typeof DeploymentActionInputSchemasV1)[typeof actionId]>;
          const result = await deps.deploymentMoveToRepository(input, ctx, (childId, childInput) => {
            const role = deploymentMoveToRepositoryChildRoleV1(childId);
            if (!role) return Promise.resolve({ ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${childId}` });
            if (!ctx.hostReviewedChild) return Promise.resolve({ ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' });
            return ctx.hostReviewedChild.invoke({ action: childId, role, input: projectNativeJsonValueForTransport(childInput) });
          });
          return 'ok' in result ? result : { ok: true, result };
        }
        if (actionId === 'deployments.templates.instantiate') {
          if (!ctx.serverId || !ctx.runtimeAccountId) return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
          if (!deps.deploymentTemplateInstantiate) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:deployments.templates.instantiate' };
          const input = data as z.infer<(typeof DeploymentActionInputSchemasV1)[typeof actionId]>;
          const review = deploymentReview === undefined ? undefined : DeploymentTemplateInstantiationReviewV1Schema.parse(deploymentReview);
          const result = await deps.deploymentTemplateInstantiate(input, ctx, review);
          return projectDeploymentTemplateInstantiationResultV1(result);
        }
        if (actionId === 'deployments.prepare') {
          if (!ctx.serverId || !ctx.runtimeAccountId) return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
          if (!deps.deploymentPrepare) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:deployments.prepare' };
          const input = data as z.infer<(typeof DeploymentActionInputSchemasV1)[typeof actionId]>;
          const result = await deps.deploymentPrepare(input, ctx,
            (childId, childInput) => invokeHostReviewedChildV1({
              parent: { actionId, input: projectNativeJsonValueForTransport(input) as Record<string, JsonValue> },
              context: ctx, child: { action: childId, role: DEPLOYMENT_PREPARE_SESSION_CHILD_ROLE_V1, input: projectNativeJsonValueForTransport(childInput) },
              admittedReview: { action: childId, role: DEPLOYMENT_PREPARE_SESSION_CHILD_ROLE_V1, surface: ctx.surface ?? 'cli' },
              execute: (preparedInput, childContext) => executeHostChild(childId, preparedInput,
                { ...childContext, serverId: ctx.externalActionExecutionAuthorization?.binding.serverIdentityId ?? childContext.serverId }),
            }));
          return 'errorCode' in result ? result : { ok: true, result };
        }
        if (actionId === DEPLOYMENT_SUGGESTIONS_CATALOG_ACTION_ID_V1) {
          return { ok: true, result: await readDeploySuggestionCatalogV1(ctx, deps,
            (childId, childInput) => executeHostChild(childId, childInput, ctx),
            data as AdmittedActionInputById[typeof DEPLOYMENT_SUGGESTIONS_CATALOG_ACTION_ID_V1]) };
        }
        if (isDeploymentBrokerCredentialActionIdV1(actionId)) {
          if (!deps.deploymentBrokerCredential) return clientActionUnavailable(actionId);
          const result = await deps.deploymentBrokerCredential(actionId, admittedInput as AdmittedActionInputById[typeof actionId], ctx);
          return completeActionResult(result);
        }
        if (actionId === DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1) {
          if (!deps.deploymentTargetCheck) return { ok: false, errorCode: 'client_required', error: 'client_required' };
          const result = await deps.deploymentTargetCheck(data as AdmittedActionInputById[typeof DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1],
            ctx, (action, input, machineId) => executeHostChild('action.invoke', { action, input }, {
              ...ctx, requiredContributedActionDangerLevel: 'safe',
              ...(machineId ? { externalActionTarget: { kind: 'machine', machineId } } : {}),
            }));
          return 'errorCode' in result ? result : { ok: true, result };
        }
        if (actionId === DEPLOYMENT_SUGGESTIONS_CHECK_ACTION_ID_V1) {
          const input = parsed.data as AdmittedActionInputById[typeof DEPLOYMENT_SUGGESTIONS_CHECK_ACTION_ID_V1];
          // The same catalog composition the catalog Action answers with, read at the point of the check.
          const catalog = await readDeploySuggestionCatalogV1(ctx, deps, (childId, childInput) => executeHostChild(childId, childInput, ctx));
          return { ok: true, result: checkDeploySuggestionV1(input.suggestion, catalog) };
        }
        if (actionId === 'deployments.environments.get' && existingAdmission?.readAdmittedEnvironment) {
          const result = await existingAdmission.readAdmittedEnvironment(ctx);
          return result.ok ? { ok: true, result } : result;
        }
        // The maintenance switch already ran from its prepared Domain list.
        if (isDeploymentActionIdV1(actionId) && actionId !== DEPLOYMENT_ENVIRONMENT_MAINTENANCE_SET_ACTION_ID_V1) {
          return executeDeploymentAction(actionId, data as z.infer<(typeof DeploymentActionInputSchemasV1)[typeof actionId]>,
            ctx, deps, actionId === 'deployments.environments.create' && deploymentReview !== undefined
              ? DeploymentEnvironmentCreationReviewV1Schema.parse(deploymentReview) : undefined,
            {
              // The admitted Usage read consumes Home's metadata and has no private Artifact projection.
              environmentListProjection: (ctx as UsageReadChildContext)[admittedUsageReadChild]?.actionId === DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1
                ? 'metadata' : hostOptions?.environmentListProjection,
              retireRemovedEnvironmentApprovals: environmentId => retireOpenSubjectApprovals({ kind: 'deploymentEnvironment',
                serverId: normalizeId(readRecord(data).serverId), environmentId }, ctx),
            });
        }
        const dispatchProjectsDispatch3Result = await dispatchProjectsDispatch3({ actionId, deps, data, ctx });
        if (dispatchProjectsDispatch3Result !== null) return dispatchProjectsDispatch3Result;

        if (isPromptInvocationActionId(actionId)) {
          // The existing stack port is the same admitted catalog/read/write owner, not another store.
          const port = deps.promptStacks;
          if (!port) return completeActionResult({ status: 'unavailable', reason: 'noClient' });
          if (ctx.serverId && !(port.matchesServerId?.(ctx.serverId) ?? ctx.serverId === port.serverId)) {
            return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
          }
          if (actionId === 'prompts.invocation.delete') return completeActionResult(await deletePromptInvocationInLibrary({ port,
            request: (parsed.data as z.infer<typeof PromptInvocationDeleteInputSchema>), ...(ctx.signal ? { signal: ctx.signal } : {}) }));
          const actionTokens = listActionSpecs().filter(spec => spec.surfaces.ui === true).flatMap(spec => spec.slash?.tokens ?? []);
          if (actionId === 'prompts.invocation.update') return completeActionResult(await updatePromptInvocationInLibrary({ port,
            request: (parsed.data as z.infer<typeof PromptInvocationUpdateInputSchema>), actionTokens, ...(ctx.signal ? { signal: ctx.signal } : {}) }));
          return completeActionResult(await createPromptInvocationInLibrary({ port,
            request: (parsed.data as z.infer<typeof PromptInvocationCreateInputSchema>), invocationId: bytesToHex(randomBytes(16)),
            actionTokens,
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          }));
        }

        if (actionId === 'prompts.invocations.list') {
          const promptInvocationsList = deps.promptInvocationsList;
          if (!promptInvocationsList) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:prompts.invocations.list' };
          }
          const res = await promptInvocationsList({
            ...(typeof data.limit === 'number' ? { limit: data.limit } : {}),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          });
          return completeActionResult(res);
        }

        if (actionId === 'prompts.invocation.resolve') {
          const promptInvocationResolve = deps.promptInvocationResolve;
          if (!promptInvocationResolve) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:prompts.invocation.resolve' };
          }
          const invocationId = typeof data.invocationId === 'string' ? data.invocationId.trim() : '';
          if (!invocationId) {
            return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          }
          const res = await promptInvocationResolve({
            invocationId,
            sessionId: ctx.defaultSessionId ?? null,
            ...(typeof data.argsText === 'string' ? { argsText: data.argsText } : {}),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          });
          return completeActionResult(res);
        }

        if (actionId === MACHINE_DETAIL_ACTION_ID_V1) {
          if (!deps.machineDetail) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const input = MachineDetailInputSchema.parse(data);
          if (input.serverId && ctx.serverId && !isSameHome(input.serverId, ctx.serverId, ctx)) {
            return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
          }
          return completeActionResult(await deps.machineDetail(input, ctx), { treatReturnedErrorEnvelopeAsFailure: true });
        }

        if (actionId === 'machines.list') {
          if (!deps.machinesList) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const requestedServerId = normalizeId(data.serverId);
          const currentServerId = normalizeId(ctx.serverId);
          if (requestedServerId && currentServerId && !isSameHome(requestedServerId, currentServerId, ctx)) {
            return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
          }
          const res = await deps.machinesList({
            ...(requestedServerId || currentServerId ? { serverId: requestedServerId || currentServerId } : {}),
            ...(typeof data.sharedWithTeamId === 'string' ? { sharedWithTeamId: data.sharedWithTeamId } : {}),
            ...(typeof data.limit === 'number' ? { limit: data.limit } : {}),
            ...(typeof data.refresh === 'boolean' ? { refresh: data.refresh } : {}),
            ...(data.refresh === true && ctx.surface === 'ui' ? { purpose: 'input' as const } : {}),
          }, ctx);
          return completeActionResult(res);
        }

        if (actionId === SERVERS_LIST_ACTION_ID_V1) {
          if (!deps.serversList) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const res = await deps.serversList({
            ...(typeof data.limit === 'number' ? { limit: data.limit } : {}),
          });
          return completeActionResult(res);
        }

        if (actionId === 'review.engines.list') {
          if (!deps.reviewEnginesList) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const target = resolveReviewEngineInventoryTarget(parsed.data, ctx, resolveSessionIdFromInput);
          if (!target.ok) return target;
          const args = parsed.data as z.infer<typeof ReviewEnginesListInputSchema>;
          const res = await deps.reviewEnginesList({
            ...target.target,
            ...(typeof data.includeDisabled === 'boolean' ? { includeDisabled: data.includeDisabled } : {}),
            ...(args.engineIds ? { engineIds: args.engineIds } : {}),
            ...(args.scope ? { scope: args.scope } : {}),
            ...(args.profileSelections ? { profileSelections: args.profileSelections } : {}),
            ...(args.includeExecutionRunProfiles === true ? { includeExecutionRunProfiles: true } : {}),
            ...(args.includeNarrationCapabilities === undefined ? {} : { includeNarrationCapabilities: args.includeNarrationCapabilities }),
            ...(args.requireNativeStartReadiness === false ? SAVED_REVIEW_DECODER_INVENTORY_OPTIONS : {}),
          }, ctx);
          return completeActionResult(res);
        }

        if (actionId === 'machines.agents.list') {
          if (!deps.machinesAgentsList) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
          const args = (parsed.data as z.infer<typeof MachinesAgentsListInputSchema>);
          const res = await deps.machinesAgentsList({
            ...args,
            ...(!args.serverId && ctx.serverId ? { serverId: ctx.serverId } : {}),
          }, ctx);
          return completeActionResult(res);
        }
        const dispatchCodeResult = await dispatchCode({ actionId, parsed, deps, ctx, data });
        if (dispatchCodeResult !== null) return dispatchCodeResult;

        if (actionId === 'workspace.files.search') {
          if (!deps.workspaceFilesSearch) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
          return completeActionResult(await deps.workspaceFilesSearch((parsed.data as z.infer<typeof WorkspaceFilesSearchActionInputSchema>), ctx));
        }
        if (actionId === 'workspace.files.exec') {
          if (!deps.workspaceFilesExec) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
          return completeActionResult(await deps.workspaceFilesExec(parsed.data as Parameters<NonNullable<ActionExecutorDeps['workspaceFilesExec']>>[0], ctx));
        }

        if (actionId === 'workspace.files.replace.preview') {
          if (!deps.workspaceFilesReplacePreview) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
          return completeActionResult(await deps.workspaceFilesReplacePreview((parsed.data as z.infer<typeof WorkspaceFilesReplacePreviewActionInputSchema>), ctx));
        }
        if (actionId === 'workspace.files.replace') {
          if (!deps.workspaceFilesReplace) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
          return completeActionResult(await deps.workspaceFilesReplace((parsed.data as z.infer<typeof WorkspaceFilesReplaceActionInputSchema>), ctx));
        }
        switch (actionId) {
          case MCP_APP_RESOURCE_READ_ACTION_ID_V1:
            if (deps.mcpAppResourceRead) return await deps.mcpAppResourceRead(parsed.data as McpAppResourceReadInputV1, ctx);
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
          case MCP_APP_TOOL_CALL_ACTION_ID_V1:
            if (deps.mcpAppToolCall) return await deps.mcpAppToolCall(parsed.data as McpAppToolCallInputV1, ctx);
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
          case SESSION_TOOLS_SEARCH_ACTION_ID_V1:
            if (deps.sessionToolsSearch) return { ok: true, result: await deps.sessionToolsSearch(parsed.data as AdmittedActionInputById[typeof actionId], ctx) };
            return { ok: false, errorCode: 'session_requester_unavailable', error: 'session_requester_unavailable' };
          case SESSION_TOOLS_DESCRIBE_ACTION_ID_V1:
            if (deps.sessionToolsDescribe) return { ok: true, result: await deps.sessionToolsDescribe(parsed.data as AdmittedActionInputById[typeof actionId], ctx) };
            return { ok: false, errorCode: 'session_requester_unavailable', error: 'session_requester_unavailable' };
          case SESSION_TOOLS_CALL_ACTION_ID_V1:
            if (deps.sessionToolsCall) return { ok: true, result: await deps.sessionToolsCall(parsed.data as AdmittedActionInputById[typeof actionId], ctx) };
            return { ok: false, errorCode: 'session_requester_unavailable', error: 'session_requester_unavailable' };
        }
        const dispatchAgentsCatalogResult = await dispatchAgentsCatalog({ actionId, deps, data, parsed, ctx });
        if (dispatchAgentsCatalogResult !== null) return dispatchAgentsCatalogResult;

        if (actionId === 'session.coordinator.enable') {
          const request = (parsed.data as z.infer<typeof SessionCoordinatorEnableInputV1Schema>);
          const serverId = resolveServerIdForSession(deps, ctx, request.sessionId);
          if (request.ruleSuggestions.some(suggestion => suggestion.ruleDefinition.filter.homeServerIds.length !== 1
            || !serverId || !isSameHome(suggestion.ruleDefinition.filter.homeServerIds[0]!, serverId, ctx))) {
            return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
          }
          return completeActionResult(await executeSessionCoordinatorEnableV1(request,
            (childId, childInput) => executeHostChild(childId, childInput, ctx), ctx.signal));
        }
        const dispatchSessionControls1Result = await dispatchSessionControls1({ actionId, parsed, ctx, deps, data, isSameHome,
          executeFollowUp: (childId, childInput, childContext) => executeChild(childId, childInput, childContext, false,
            childContext.executeOrdinaryChildAction && ((id, input, admitted) =>
              childContext.executeOrdinaryChildAction!(id, input, { actionRequestId: admitted.actionRequestId, signal: admitted.signal }))) });
        if (dispatchSessionControls1Result !== null) return dispatchSessionControls1Result;
        const dispatchSessionLifecycle2Result = await dispatchSessionLifecycle2({ actionId, deps, parsed, ctx, data, sameHome: (left, right) => isSameHome(left, right, ctx), isDeferredApprovalResult, stopThenArchiveSession, executeHostChild });
        if (dispatchSessionLifecycle2Result !== null) return dispatchSessionLifecycle2Result;
        const dispatchSessionWorkResult = await dispatchSessionWork({ actionId, data, deps, ctx, parsed },
          readActionBoundApprovalProfile,
          (answers) => {
            const answerActionId = SESSION_USER_ACTION_ANSWER_ACTION_ID_V1;
            const answerSpec = getActionSpec(answerActionId);
            // Any approval bypass applied to the status read belongs to that read.
            const context = actionPolicyContext(answerActionId, { ...ctx, bypassApprovals: undefined });
            const externalRequesterPolicy = readExternalActionRequesterPolicy(answerActionId, context);
            const settings = externalRequesterPolicy
              ? externalRequesterPolicy.actionChoices?.settings ?? null
              : readHostActionsSettings(context);
            if (resolveAvailabilityForContext(answerSpec, context, false, undefined, () => settings)?.available !== true) return false;
            return answers.every(input => resolveActionApprovalRouting({
              actionId: answerActionId, spec: answerSpec, input, context, settings, externalRequesterPolicy,
              hasSessionActionConfirmation: !!deps.sessionActionConfirmation,
              ...(deps.readApprovalOwner?.(answerActionId, context, input) === 'receiver' ? { approvalOwner: 'receiver' as const } : {}),
            }).required === false);
          });
        if (dispatchSessionWorkResult !== null) return dispatchSessionWorkResult;
        const dispatchSessionTranscriptResult = await dispatchSessionTranscript({ actionId, data, deps, ctx });
        if (dispatchSessionTranscriptResult !== null) return dispatchSessionTranscriptResult;
        const dispatchSessionControls2Result = await dispatchSessionControls2({ actionId, admittedInput, parsed, ctx, deps, data, isSameHome,
          executeFollowUp: (childId, childInput, childContext) => executeChild(childId, childInput, childContext, false) });
        if (dispatchSessionControls2Result !== null) return dispatchSessionControls2Result;
        const dispatchSessionAwarenessResult = await dispatchSessionAwareness({ actionId, admittedInput, deps, ctx, data, sameHome: (left, right) => isSameHome(left, right, ctx) });
        if (dispatchSessionAwarenessResult !== null) return dispatchSessionAwarenessResult;

        if (actionId === 'search.conversations') {
          if (!deps.searchConversations) return clientActionUnavailable(actionId);
          return completeActionResult(await deps.searchConversations({
            input: (data as z.infer<typeof SearchConversationsInputV1Schema>), context: ctx,
          }));
        }

        if (actionId === 'search.settings.get' || actionId === 'search.settings.set'
          || actionId === 'memory.status' || actionId === 'memory.clear_index') {
          const machineId = normalizeId(data.machineId);
          const args = { machineId, context: ctx, serverId: normalizeId(ctx.serverId) || null, ...(ctx.signal ? { signal: ctx.signal } : {}) };
          if (actionId === 'search.settings.get' && deps.daemonMemorySettingsGet) {
            return completeActionResult(await deps.daemonMemorySettingsGet(args));
          }
          if (actionId === 'search.settings.set' && deps.daemonMemorySettingsSet) {
            const input = data as z.infer<typeof SearchSettingsSetInputSchema>;
            const request = 'patch' in input ? { patch: input.patch } : input.settings;
            return completeActionResult(await deps.daemonMemorySettingsSet({ ...args, request }));
          }
          if (actionId === 'memory.status' && deps.daemonMemoryStatus) {
            return completeActionResult(await deps.daemonMemoryStatus(args));
          }
          if (actionId === 'memory.clear_index' && deps.daemonMemoryClearIndex) {
            return completeActionResult(await deps.daemonMemoryClearIndex(args));
          }
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }

        if (actionId === 'memory.search') {
          if (!deps.daemonMemorySearch) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const machineId = normalizeId(data.machineId);
          if (!machineId) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          const query = data.query as MemorySearchQueryV1;
          const res = await deps.daemonMemorySearch({
            machineId,
            query,
            serverId: normalizeId(ctx.serverId) || null,
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          });
          return completeActionResult(res);
        }

        if (actionId === 'memory.get_window') {
          if (!deps.daemonMemoryGetWindow) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const machineId = normalizeId(data.machineId);
          if (!machineId) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          const { machineId: _machineId, ...request } = data;
          const window = MemoryWindowRequestV1Schema.parse(request);
          const res = await deps.daemonMemoryGetWindow({
            ...window,
            machineId,
            serverId: normalizeId(ctx.serverId) || null,
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          });
          return completeActionResult(res);
        }

        if (actionId === 'memory.ensure_up_to_date') {
          if (!deps.daemonMemoryEnsureUpToDate) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const machineId = normalizeId(data.machineId);
          if (!machineId) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          const sessionId = normalizeId(data.sessionId);
          const res = await deps.daemonMemoryEnsureUpToDate({
            machineId,
            ...(sessionId ? { sessionId } : {}),
            serverId: normalizeId(ctx.serverId) || null,
          });
          return completeActionResult(res);
        }

        if (actionId === 'ui.voice_global.reset') {
          if (!deps.resetGlobalVoiceAgent) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          await deps.resetGlobalVoiceAgent();
          return { ok: true, result: { ok: true } };
        }

        if (actionId === 'ui.voice_agent.teleport') {
          if (!deps.teleportVoiceAgentToSessionRoot) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:ui.voice_agent.teleport' };
          }
          const sessionId = resolveSessionIdFromInput(parsed.data, ctx);
          if (!sessionId) return { ok: false, errorCode: 'session_not_selected', error: 'session_not_selected' };
          const serverId = normalizeId(ctx.serverId);
          const result = await deps.teleportVoiceAgentToSessionRoot({ sessionId, ...(serverId ? { serverId } : {}) });
          const resultRecord = readRecord(result);
          if (resultRecord.ok === false) {
            const errorCode = typeof resultRecord.code === 'string'
              ? resultRecord.code
              : typeof resultRecord.errorCode === 'string'
                ? resultRecord.errorCode
                : 'voice_teleport_failed';
            return { ok: false, errorCode, error: errorCode };
          }
          return { ok: true, result: { ok: true, sessionId } };
        }

        if ((REGISTRY_ACTION_IDS_V1 as readonly string[]).includes(actionId)) {
          if (!deps.registryActionExecute) return {ok:false,errorCode:'unsupported_action',error:`unsupported_action:${actionId}`};
          return completeActionResult(await deps.registryActionExecute({actionId:actionId as RegistryActionIdV1,input:parsed.data,context:ctx}));
        }
        if ((PERSONAL_SAVED_SECRET_ACTION_IDS_V1 as readonly string[]).includes(actionId)) {
          if (!deps.personalSavedSecretActionExecute) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          return completeActionResult(await deps.personalSavedSecretActionExecute({ actionId: actionId as PersonalSavedSecretActionIdV1, input: parsed.data, context: ctx }));
        }
        const dispatchAgentsAcpResult = await dispatchAgentsAcp({ actionId, deps, data, ctx });
        if (dispatchAgentsAcpResult !== null) return dispatchAgentsAcpResult;

        if (actionId === 'agents.acp.backends.upsert' || actionId === 'agents.acp.backends.delete') {
          if (!deps.updateAccountAcpCatalogSettings) {
            return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          }
          // The catalog owner decides; the host only persists what it returns, so this and the
          // Settings editor store identical results.
          const settlement: { refusal?: ActionExecuteFailure;
            result?: Pick<ReturnType<typeof AgentsAcpBackendsUpsertOutputV1Schema.parse>, 'backend'>
              | Pick<ReturnType<typeof AgentsAcpBackendsDeleteOutputV1Schema.parse>, 'backendId' | 'deleted'> } = {};
          const projectPersistenceFailure = (failure: Extract<Awaited<ReturnType<NonNullable<ActionExecutorDeps['updateAccountAcpCatalogSettings']>>>, { ok: false }>): ActionExecuteFailure => ({
            ...failure,
            errorCode: failure.errorCode === 'conflict' ? 'acp_catalog_conflict' : failure.errorCode,
          });
          if (actionId === 'agents.acp.backends.upsert') {
            const request = data as z.infer<typeof AgentsAcpBackendsUpsertInputV1Schema>;
            const nowMs = Date.now();
            const persisted = await deps.updateAccountAcpCatalogSettings({
              mutate: (current) => {
                const outcome = applyAcpBackendUpsertV1({ settings: current, backend: request.backend, nowMs });
                if (!outcome.ok) {
                  settlement.refusal = projectAcpUpsertRefusal(outcome);
                  return current;
                }
                settlement.result = { backend: outcome.backend };
                return outcome.settings;
              },
              ...(ctx.signal ? { signal: ctx.signal } : {}),
              ...(request.expectedRevision !== undefined ? { expectedRevision: request.expectedRevision } : {}),
              ...(request.sourceSettingsVersion !== undefined ? { sourceSettingsVersion: request.sourceSettingsVersion } : {}),
            });
            if (settlement.refusal) return settlement.refusal;
            if (!persisted.ok) return projectPersistenceFailure(persisted);
            return { ok: true, result: AgentsAcpBackendsUpsertOutputV1Schema.parse({
              ...settlement.result,
              revision: persisted.revision,
              ...(persisted.cleanup ? { cleanup: persisted.cleanup } : {}),
            }) };
          }
          const request = data as z.infer<typeof AgentsAcpBackendsDeleteInputV1Schema>;
          const persisted = await deps.updateAccountAcpCatalogSettings({
            mutate: (current) => {
              const outcome = applyAcpBackendDeleteV1({ settings: current, backendId: request.backendId });
              if (!outcome.ok) {
                settlement.refusal = { ok: false, errorCode: outcome.code, error: outcome.code };
                return current;
              }
              settlement.result = { backendId: request.backendId, deleted: true };
              return outcome.settings;
            },
            ...(ctx.signal ? { signal: ctx.signal } : {}),
            ...(request.expectedRevision !== undefined ? { expectedRevision: request.expectedRevision } : {}),
            ...(request.sourceSettingsVersion !== undefined ? { sourceSettingsVersion: request.sourceSettingsVersion } : {}),
          });
          if (settlement.refusal) return settlement.refusal;
          if (!persisted.ok) return projectPersistenceFailure(persisted);
          return { ok: true, result: AgentsAcpBackendsDeleteOutputV1Schema.parse({
            ...settlement.result, ...(persisted.cleanup ? { cleanup: persisted.cleanup } : {}),
          }) };
        }

        if (isArtifactFolderActionIdV1(actionId)) {
          if (!deps.artifactFolders) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          if (ctx.serverId && !(deps.artifactFolders.matchesServerId?.(ctx.serverId) ?? ctx.serverId === deps.artifactFolders.serverId)) {
            return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
          }
          return completeActionResult(await executeArtifactFolderActionV1({ port: deps.artifactFolders, actionId, input: parsed.data, signal: ctx.signal }));
        }

        if (actionId === 'prompts.stack.update') {
          if (!deps.promptStacks) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:prompts.stack.update' };
          if (ctx.serverId && !(deps.promptStacks.matchesServerId?.(ctx.serverId) ?? ctx.serverId === deps.promptStacks.serverId)) {
            return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
          }
          return completeActionResult(await updatePromptLibraryStackV1(deps.promptStacks, (parsed.data as z.infer<typeof PromptLibraryStackUpdateInputV1Schema>), ctx.signal));
        }

        if (actionId === 'prompt_doc.get') {
          if (!deps.promptDocGet) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:prompt_doc.get' };
          return completeActionResult(await deps.promptDocGet({
            artifactId: String(data.artifactId), ...(ctx.signal ? { signal: ctx.signal } : {}),
          }, ctx));
        }

        if (actionId === 'prompt_doc.create') {
          if (!deps.promptDocCreate) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:prompt_doc.create' };
          const childFailure = await createReviewedPromptFolder();
          if (childFailure) return childFailure;
          return completeActionResult(await deps.promptDocCreate({ ...(data as z.infer<typeof PromptDocCreateActionInputV1Schema>),
            ...(ctx.signal ? { signal: ctx.signal } : {}) }, ctx));
        }

        if (actionId === 'models.favorite.set') {
          if (!deps.modelFavoriteSet) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:models.favorite.set' };
          const outcome = await deps.modelFavoriteSet((data as z.infer<typeof ModelFavoriteMutationV1Schema>), ctx);
          if (outcome.status === 'applied' || outcome.status === 'satisfied' || outcome.status === 'unchanged') {
            return completeActionResult({ status: 'updated' });
          }
          const errorCode = outcome.status === 'outcomeUnknown' ? 'account_settings_mutation_outcome_unknown' : `account_settings_mutation_${outcome.status}`;
          return { ok: false, errorCode, error: errorCode };
        }
        if (actionId === 'session.model.unarm') {
          if (!deps.sessionModelUnarm) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.model.unarm' };
          const sessionId = String(data.sessionId);
          const serverId = resolveServerIdForSession(deps, ctx, sessionId);
          return completeActionResult(await deps.sessionModelUnarm({ sessionId, context: ctx, ...(serverId ? { serverId } : {}) }));
        }
        if (actionId === 'prompt_doc.favorite.set') {
          if (!deps.promptDocFavoriteSet) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:prompt_doc.favorite.set' };
          return completeActionResult(await deps.promptDocFavoriteSet({ artifactId: String(data.artifactId), favorite: data.favorite === true,
            ...(ctx.signal ? { signal: ctx.signal } : {}) }, ctx));
        }

        if (actionId === 'prompts.library.list') {
          if (!deps.promptsLibraryList) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:prompts.library.list' };
          return completeActionResult(await deps.promptsLibraryList({ ...(typeof data.query === 'string' ? { query: data.query } : {}),
            ...(ctx.signal ? { signal: ctx.signal } : {}) }, ctx));
        }

        if (actionId === 'skills.read') {
          if (!deps.skillsRead) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:skills.read' };
          return completeActionResult(await deps.skillsRead({ ...(data as z.infer<typeof SkillReadInputV1Schema>),
            ...(ctx.signal ? { signal: ctx.signal } : {}) }, ctx));
        }

        if (actionId === 'prompt_doc.update') {
          if (!deps.promptDocUpdate) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:prompt_doc.update' };
          }
          const artifactId = normalizeId(data.artifactId);
          const title = String(data.title ?? '').trim();
          if (!artifactId || !title) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          const childFailure = await createReviewedPromptFolder();
          if (childFailure) return childFailure;
          const res = await deps.promptDocUpdate({
            artifactId,
            title,
            markdown: String(data.markdown ?? ''),
            ...(data.expectedRevision === undefined ? {} : { expectedRevision: PromptDocRevisionV1Schema.parse(data.expectedRevision) }),
            ...(Object.prototype.hasOwnProperty.call(data, 'folderId')
              ? { folderId: (data.folderId ?? null) as string | null }
              : {}),
            ...(Array.isArray(data.tags)
              ? { tags: (data.tags as unknown[]).filter((entry): entry is string => typeof entry === 'string') }
              : {}),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          }, ctx);
          return completeActionResult(res);
        }

        if (Object.hasOwn(SKILL_MACHINE_ACTION_INPUT_SCHEMAS_V1, actionId)) {
          if (!deps.skillMachineActionExecute) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          return completeActionResult(await deps.skillMachineActionExecute({
            actionId: actionId as keyof typeof SKILL_MACHINE_ACTION_INPUT_SCHEMAS_V1, input: data, context: ctx,
          }));
        }

        if (Object.hasOwn(SKILL_ACTION_INPUT_SCHEMAS_V1, actionId)) {
          if (!deps.skillActionExecute) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const result = await deps.skillActionExecute({ actionId: actionId as keyof typeof SKILL_ACTION_INPUT_SCHEMAS_V1, input: data, context: ctx });
          const returned = readRecord(result);
          if (returned.ok === false && typeof returned.code === 'string') return { ok: false, errorCode: returned.code, error: returned.code,
            ...(returned.current ? { details: { current: returned.current } } : {}) };
          return completeActionResult(result);
        }

        if (actionId === 'prompt_bundle.update') {
          if (!deps.promptBundleUpdate) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:prompt_bundle.update' };
          }
          const childFailure = await createReviewedPromptFolder();
          if (childFailure) return childFailure;
          const res = await deps.promptBundleUpdate({ ...(data as z.infer<typeof PromptBundleUpdateActionInputV1Schema>),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          }, ctx);
          return completeActionResult(res);
        }

        if (actionId === 'prompt_registry.install') {
          if (!deps.promptRegistryInstall) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:prompt_registry.install' };
          }
          const machineId = normalizeId(data.machineId);
          const sourceId = normalizeId(data.sourceId);
          const itemId = normalizeId(data.itemId);
          if (!machineId || !sourceId || !itemId) {
            return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          }
          const res = projectLegacySkillRegistryInstallActionResultV1(await deps.promptRegistryInstall({
            machineId,
            sourceId,
            itemId,
            ...(normalizeId(ctx.serverId) ? { serverId: normalizeId(ctx.serverId) } : {}),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          }, ctx));
          const failure = readActionFailureEnvelope(res);
          if (failure) return failure;
          return completeActionResult(res);
        }

      if (isApprovalRequestObservationActionIdV1(actionId)) {
        return await executeApprovalObservationAction({ actionId, input: data, context: ctx, deps });
      }

      if (actionId === 'approval.request.create') {
        if (!deps.approvalsCreate) {
          return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:approvals' };
        }

        const now = Date.now();
        const targetActionId = data.actionId as ActionId;
        if (isApprovalActionId(targetActionId) || isInternalActionId(targetActionId)) {
          return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
        }

        // Approvals eligibility is policy-driven (settings/surface), not safety-driven.
        // Safety metadata remains useful for UI copy and defaults, but it is not a hard gate here.
        const targetSpec = getActionSpec(targetActionId);
        // Private input and an exact Side Chat renderer require the live invocation.
        // A detached proposal cannot retain that input or renderer.
        const parsedTargetArgs = targetSpec.inputSchema.safeParse(data.actionArgs ?? {});
        if (!parsedTargetArgs.success || requiresLiveApprovalInput(targetSpec, parsedTargetArgs.data)
          || readSideChatUiApprovalRoute(targetActionId, ctx)) {
          return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
        }
        let targetArgs = redactMemoryActionInput(targetActionId, parsedTargetArgs.data);
        if (targetActionId === 'doc.edit.propose') {
          const proposal = await prepareDocEditProposalInputV1(targetArgs, ctx, deps,
            options?.sameHome ?? ((left, right) => isSameHome(left, right, ctx)));
          if (!proposal.ok) return proposal;
          targetArgs = proposal.input;
        }
        if (targetActionId === SCM_CHANGE_DISCARD_ACTION_ID_V1) {
          const listed = await listPendingScmDiscard({ deps, input: targetArgs, context: ctx });
          if (!listed.ok) return listed;
          targetArgs = listed.input;
        }
        const targetDeclaration = readActionSessionTargetDeclaration(targetActionId, targetArgs, ctx);
        if (targetDeclaration) {
          const targets = await resolveActionSessionTargets(deps, { actionId: targetActionId,
            declaration: targetDeclaration, input: readRecord(targetArgs), context: ctx });
          if (targets && 'ok' in targets) return targets;
          if (targets) {
            ctx = { ...ctx, sessionTargetsV1: targets };
            const bound = bindActionSessionTargetOperands(readRecord(targetArgs), targets, targetDeclaration);
            if (!bound) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
            targetArgs = bound;
            const invitationFailure = await admitDiscussionInvitationTargets(targetActionId, targetArgs, ctx, targets);
            if (invitationFailure) return invitationFailure;
            ctx.onSessionTargetsResolved?.({ actionId: targetActionId, input: targetArgs, targets });
          }
        }
        if (isMemoryWriteActionV1(targetActionId)) {
          if (!deps.memoryLibrary) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${targetActionId}` };
          const admission = await readMemoryWriteAdmissionV1(deps.memoryLibrary, targetActionId, targetArgs, ctx);
          targetArgs = bindMemoryWriteApprovalInputV1(targetActionId, targetArgs, admission);
          if (admission.duplicateReview) return { ok: true, result: admission.duplicateReview };
        }
        const approvalPluginCaller = projectApprovalRequestPluginCaller(ctx.actionCaller);
        if (ctx.actionCaller?.kind === 'plugin' && !approvalPluginCaller) {
          return { ok: false, errorCode: 'plugin_action_caller_required', error: 'plugin_action_caller_required' };
        }

        const rawCreatedBy = data.createdBy as ApprovalRequestV1['createdBy'];
        const forcedSurface = mapApprovalCreatedBySurface(ctx.surface ?? null);
        const targetSessionId = resolveOriginTargetSessionId(targetDeclaration, targetArgs, ctx);
        const rawApprovalOrigin = Object.prototype.hasOwnProperty.call(data, 'origin')
          ? data.origin
          : ctx.approvalOrigin;
        const requestSessionId = resolveApprovalRequestingSessionId(rawApprovalOrigin, ctx, targetSessionId);
        const rawResolvedOrigin = resolveApprovalOriginForRequest(rawApprovalOrigin, requestSessionId);
        const approvalOrigin = isMemoryWriteActionV1(targetActionId) && rawResolvedOrigin?.kind === 'transcript_tool_call'
          ? { ...rawResolvedOrigin, toolInput: targetArgs } : rawResolvedOrigin;
        const rawAgentId = normalizeId(rawCreatedBy.agentId) || null;
        const requestedSurface = ctx.actionCaller?.kind === 'plugin'
          ? 'plugin'
          : parseActionSurfaceKey(ctx.surface);
        const createdBy: ApprovalRequestV1['createdBy'] = {
          surface: forcedSurface,
          ...(approvalPluginCaller ?? {}),
          ...(rawAgentId ? { agentId: rawAgentId } : {}),
          ...(requestSessionId ? { sessionId: requestSessionId } : {}),
        };

        // `approval.request.create` remains a public way to request approval for
        // any non-internal, non-approval Action, but its caller does not own the shared
        // approval presentation. A caller-authored summary or preview would be
        // a second, untrusted description of the effect and could also carry
        // secrets omitted by the target Action's observation projection.
        if (!String(data.summary ?? '').trim()) {
          return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
        }
        const startOperand = readSessionStartOperandV1(targetActionId, targetArgs);
        let preparedTargetArgs = targetArgs;
        if (startOperand) {
          const preparedStart = await prepareSessionStart(targetActionId, targetArgs, ctx, startOperand, executeHostChild);
          if (!preparedStart.ok) return preparedStart;
          ctx = preparedStart.context;
          preparedTargetArgs = preparedStart.input;
        }
        if (hasUnresolvedRunPresetV1(targetActionId, readRecord(preparedTargetArgs), false)) {
          const prepared = await prepareRunStartPresetV1(targetActionId, readRecord(preparedTargetArgs), ctx, deps);
          if (!prepared.ok) return classifyExecutionRunStartPreDispatchFailure(targetActionId, prepared);
          preparedTargetArgs = prepared.input;
        }
        const initialApprovalActionArgs = materializeSessionCreationActionInput(targetActionId, preparedTargetArgs, ctx);
        const typedArtifactWrite = await prepareTypedArtifactWriteV1({ actionId: targetActionId, input: initialApprovalActionArgs,
          context: ctx, artifactAction: deps.artifactAction, roleActionExecute: deps.roleActionExecute, reviewAdmitted: false });
        if ('ok' in typedArtifactWrite) return typedArtifactWrite;
        // Explicit requests retain the same native preparation and demanded
        // effects as ordinary admission, so approval replays the reviewed plan.
        const targetScope = await readActionApprovalScopeAdmissionV1({ actionId: targetActionId, spec: targetSpec,
          input: initialApprovalActionArgs, context: ctx, deps, phase: 'prepare', environmentOnly: true,
          isSameHome: (left, right) => isSameHome(left, right, ctx) });
        if ('ok' in targetScope) return targetScope;
        const targetChildren = await prepareHostReviewedChildrenV1({
          actionId: targetActionId, input: initialApprovalActionArgs, context: ctx, deps,
          ...(targetScope.globalEnvironmentScope || targetScope.approvalScope?.kind === 'environment'
            ? { approvalScopeAdmission: targetScope } : {}),
          executeChild: executeHostChild,
          admitCredentialScope: (id, context, input) => admitCredentialScope(id, context, input, true),
          ...(targetSpec.hostReviewedChildren ? { declaredChildren: typeof targetSpec.hostReviewedChildren === 'function'
            ? targetSpec.hostReviewedChildren(initialApprovalActionArgs) : targetSpec.hostReviewedChildren } : {}),
          approvalReplay: false, isSameHome: (left, right) => isSameHome(left, right, ctx),
        });
        if ('ok' in targetChildren) return targetChildren;
        const preparedTargetInput = targetChildren.input ?? initialApprovalActionArgs;
        const preparedApproval = await prepareApprovalRequest({
          deps,
          actionId: targetActionId,
          input: preparedTargetInput,
          actionArgs: preparedTargetInput,
          readComputerSelection,
          context: ctx,
          ...(targetChildren.plan ? { hostReviewedChildren: targetChildren.plan } : {}),
          ...(targetChildren.approvalPreview === undefined ? {} : { hostReviewedContent: targetChildren.approvalPreview }),
          executeCanonicalAction: (id, input, childContext) => childContext ? executeHostChild(id, input, childContext) : executeInvocation(id, input, ctx),
        });
        if (!preparedApproval) {
          const errorCode = ctx.signal?.aborted ? 'cancelled' : 'approval_context_unavailable';
          return { ok: false, errorCode, error: errorCode };
        }
        if ('ok' in preparedApproval) {
          if (preparedApproval.ok && targetActionId === WORKFLOW_RUN_UPDATE_ACTION_ID_V1) {
            return { ok: false, errorCode: 'approval_request_conflict', error: 'approval_request_conflict',
              details: preparedApproval.result };
          }
          return preparedApproval;
        }
        const summary = buildApprovalSummary(targetSpec, targetArgs, preparedApproval.preview);
        const approvalActionArgs = preparedApproval.actionArgs;
        const sharedRequesterRequest = !delegatesApprovalClassificationToResolvedAction(targetActionId)
          && isSharedRequesterActionV1(ctx);
        const requesterAdmission = await resolveRequesterConfirmation({ context: ctx, actionId: targetActionId,
          input: approvalActionArgs, required: sharedRequesterRequest, targetSessionId });
        if (!requesterAdmission.ok) return requesterAdmission;
        const { requesterConfirmation } = requesterAdmission;
        const originAdmission = await prepareApprovalExecutionOrigin({
          actionId: targetActionId,
          input: approvalActionArgs,
          preview: preparedApproval.preview,
          context: ctx,
          targetSessionId,
          ...(requesterConfirmation ? { requesterConfirmation } : {}),
        });
        if (!originAdmission.ok) return originAdmission;
        const { origin: executionOriginV1 } = originAdmission;
        const profileAdmission = await retainSessionStartProfileForApproval(targetActionId, preparedTargetInput, ctx, executionOriginV1.caller);
        if (!profileAdmission.ok) return profileAdmission;
        const { launchProfile } = profileAdmission;
        if (ctx.signal?.aborted) {
          return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
        }
        // Explicit creation returns an Artifact, never a retained invocation.
        // The routing owner defers durable input even when the target result
        // is live-only, so its deciding person can receive the fresh result.
        // A request an Agent files itself needs the same person as its direct call would.
        const approvalChange = await readSavedApprovalChangeFacts(targetActionId, approvalActionArgs, ctx);
        if ('ok' in approvalChange) return approvalChange;
        const approvalRouting = resolveActionApprovalRouting({
          actionId: targetActionId,
          spec: targetSpec,
          input: approvalActionArgs,
          context: { surface: ctx.surface, authority: resolveHostStampedAuthority(ctx), actionCaller: ctx.actionCaller,
            approvalProfileId: ctx.approvalProfileId, approvalProfileTeamOrGroupDerived: ctx.approvalProfileTeamOrGroupDerived, ...approvalChange },
          requiredByPolicy: true,
          explicitApprovalRequest: true,
          deciderRequirement: creatorDeciderRequirement,
          ...(typedArtifactWrite.personReviewRequired || targetChildren.deciderRequirement === 'person'
            ? { requiresPreparedPersonDecision: true } : {}),
        });
        const requestInputDigest = computeActionInputApprovalDigestV1(targetActionId, targetArgs);
        const environmentApprovalScope = projectBuiltInEnvironmentApprovalScopeV1(targetScope);
        const request: ApprovalRequestV2 = {
          v: 2,
          status: 'open',
          createdAtMs: now,
          updatedAtMs: now,
          createdBy,
          ...(requestedSurface ? { requestedSurface } : {}),
          ...(approvalOrigin ? { origin: approvalOrigin } : {}),
          executionOriginV1,
          requestInputDigest,
          ...(environmentApprovalScope !== undefined ? { environmentApprovalScope } : {}),
          ...(approvalRouting.deciderRequirement ? { deciderRequirement: approvalRouting.deciderRequirement } : {}),
          ...(requesterConfirmation ? { requesterConfirmation } : {}),
          ...(launchProfile ? { launchProfile } : {}),
          ...(startOperand && ctx.admittedPresetSecretBindingsV1
            ? { admittedPresetSecretBindingsV1: ctx.admittedPresetSecretBindingsV1 } : {}),
          ...(startOperand && ctx.admittedSessionRolesV1 ? { admittedSessionRolesV1: ctx.admittedSessionRolesV1 } : {}),
          ...(isCrewRowRunActionV1(targetActionId) && ctx.startedCrewRunRow
            ? { startedCrewRunRow: ctx.startedCrewRunRow, startedCrewRunRole: ctx.startedCrewRunRole } : {}),
          approval: { flow: approvalRouting.flow, result: approvalRouting.result },
          actionId: targetActionId,
          actionArgs: approvalActionArgs,
          summary,
          preview: preparedApproval.preview,
        };
        const res = await deps.approvalsCreate({ request, serverId: normalizeId(ctx.serverId) || null, context: ctx });
        return completeActionResult({ artifactId: res.artifactId });
      }

      if (actionId === 'approval.request.decide') {
        // The canonical Action input schema admitted this value before dispatch.
        const triggerConsent = data.triggerConsent as z.infer<typeof ApprovalRequestDecideInputSchema>['triggerConsent'];
        const bySettings = data.bySettings === true;
        // Only the person's own App answers from their settings, and only as they are.
        if (bySettings && (resolveHostStampedAuthority(ctx) !== 'present_user' || ctx.externalActionCredential
          || data.decision !== 'approve' || data.narrowedInput !== undefined || triggerConsent)) {
          return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
        }
        const withdrawal = isApprovalWithdrawalDecisionV1(data.decision);
        const delegatedHostDecision = resolveHostStampedAuthority(ctx) !== 'present_user'
          && followsSavedApprovalDecisionV1(ctx.surface) && !(ctx.surface === 'cli' && withdrawal)
          && !ctx.externalActionCredential;
        if (delegatedHostDecision) {
          // Decisions cannot ask for another approval. They accept explicit Account
          // and Profile preferences, and are ineligible for Session consent rows.
          const decisionSettings = readAvailabilitySettings(actionId, { ...ctx, sessionApprovalConsents: null });
          if (!decisionSettings || isApprovalRequiredByActionsSettings(actionId, decisionSettings, ctx)) {
            return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
          }
        }
        const agentDecision = delegatedHostDecision ? { decidedVia: 'agent' as const } : undefined;
        const artifactId = normalizeId(data.artifactId);
        const decision = data.decision === 'approve' || data.decision === 'reject' || data.decision === 'cancel'
          ? data.decision
          : null;
        if (!artifactId || !decision) {
          return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
        }

        // These parses cover only the first exact read. CAS and replay still validate their own reads.
        let initialBuiltIn: ReturnType<typeof StoredApprovalRequestSchema.safeParse> | undefined;
        let initialTarget: ReturnType<typeof TargetActionApprovalRequestV1Schema.safeParse> | undefined;
        // Consent authoring is a person's Account decision, checked before any replay forwarding.
        let consentGuardRead: unknown;
        if (triggerConsent?.decision === 'allow') {
          if (!deps.approvalsGet || !hasApprovalAutomaticConsentPersonAuthorityV1(ctx)) {
            return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
          }
          try { consentGuardRead = await deps.approvalsGet({ artifactId, serverId: null }); }
          catch (error) { return approvalContextUnavailable(error); }
          initialTarget = TargetActionApprovalRequestV1Schema.safeParse(consentGuardRead);
          if (!initialTarget.success) initialBuiltIn = StoredApprovalRequestSchema.safeParse(consentGuardRead);
          const guarded = initialTarget.success ? initialTarget.data
            : initialBuiltIn?.success && initialBuiltIn.data.v === 2 ? initialBuiltIn.data : null;
          if (!canAuthorApprovalAutomaticConsentV1(guarded, ctx, 'approval.request.decide')) {
            return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
          }
        }

        // A requester recipient has View, not lifecycle-write custody. A
        // Discussion Post must also reach its publication owner before CAS:
        // closing the reviewing client cannot strand browser-recorded consent.
        let requesterPreviewRead: unknown = consentGuardRead;
        let requesterPreviewWasRead = consentGuardRead !== undefined;
        if (!bySettings && !ctx.requesterApprovalDecision && resolveHostStampedAuthority(ctx) === 'present_user'
          && deps.approvalRequestApprovedReplay && deps.approvalsGet) {
          try {
            requesterPreviewRead = requesterPreviewWasRead ? requesterPreviewRead : await deps.approvalsGet({ artifactId, serverId: null });
            requesterPreviewWasRead = true;
          } catch (error) { return approvalContextUnavailable(error); }
          const builtInPreview = initialBuiltIn ??= StoredApprovalRequestSchema.safeParse(requesterPreviewRead);
          const preview = builtInPreview.success && builtInPreview.data.v === 2
            && !isHistoricalPublishApprovalRequestV2(builtInPreview.data) ? builtInPreview.data
            : (initialTarget ??= TargetActionApprovalRequestV1Schema.safeParse(requesterPreviewRead)).data ?? null;
          const requesterDecision = preview ? readApprovalRequesterDecisionV1(preview, decision) : null;
          const discussionPost = decision === 'approve' && builtInPreview.success && builtInPreview.data.v === 2
            && (builtInPreview.data.status === 'open' || builtInPreview.data.status === 'approved')
            && isSessionDiscussionApprovalPublicationV1(builtInPreview.data);
          if (preview && (requesterDecision || discussionPost) && deps.approvalRequestApprovedReplay) {
            if (data.narrowedInput !== undefined && (!discussionPost || !builtInPreview.success
              || !isDiscussionTaskReturnApproval(builtInPreview.data))) {
              return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
            }
            const forwarded = await deps.approvalRequestApprovedReplay({ artifactId, request: preview,
              decision,
              ...(data.narrowedInput === undefined ? {} : { narrowedInput: projectNativeJsonValueForTransport(data.narrowedInput) }),
              ...(triggerConsent ? { triggerConsent: triggerConsent } : {}), context: ctx, ...(ctx.actionRequestId ? { requestId: ctx.actionRequestId } : {}),
              ...(ctx.signal ? { signal: ctx.signal } : {}) });
            // The deciding computer answers with the bare result, so the request's own notices are added here.
            if (forwarded !== null) return !requesterDecision && builtInPreview.success
              ? await settleForwardedApprovalDecision(artifactId, builtInPreview.data, ctx, forwarded)
              : withActionAutomationNoticesV1(forwarded, preview.automaticChecks?.notices);
            // The incumbent daemon keeps ordinary publication decisions in this
            // CAS owner. Only requester-specific decisions require forwarding.
            if (requesterDecision) return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
          }
        }

        // Over RPC, automation may withdraw a request or spend one already approved,
        // never approve an open one. Refuse here, before an owner below forwards it.
        if (decision === 'approve' && ctx.surface === 'rpc' && !ctx.externalActionCredential
          && resolveHostStampedAuthority(ctx) !== 'present_user' && deps.approvalsGet) {
          if (!requesterPreviewWasRead) {
            try { requesterPreviewRead = await deps.approvalsGet({ artifactId, serverId: null }); }
            catch (error) { return approvalContextUnavailable(error); }
            requesterPreviewWasRead = true;
          }
          if (readRecord(requesterPreviewRead).status === 'open') {
            return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
          }
        }

        if (!delegatedHostDecision && targetActionApprovalReplay) {
          const replay = await targetActionApprovalReplay({
            artifactId,
            decision,
            ...(triggerConsent ? { triggerConsent } : {}),
            ...(bySettings ? { bySettings } : {}),
            ...(data.narrowedInput === undefined ? {} : { narrowedInput: projectNativeJsonValueForTransport(data.narrowedInput) }),
            ...(requesterPreviewWasRead ? { initialRead: { request: requesterPreviewRead } } : {}),
            context: ctx, publishResult: publishTargetApprovalResult(ctx),
            ...(ctx.externalActionCredential?.grant ? { callerGrant: ctx.externalActionCredential.grant } : {}),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          });
          if (replay !== null) return replay;
        }
        if (bySettings) return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };

        if (!deps.approvalsGet || !deps.approvalsUpdate) {
          return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:approvals' };
        }

        // Approval Artifacts are Account-scoped. The deciding device's local
        // profile is not the immutable creator profile recorded by the body.
        let existingRaw: unknown;
        try {
          existingRaw = requesterPreviewWasRead ? requesterPreviewRead : await deps.approvalsGet({ artifactId, serverId: null });
        } catch (error) {
          return approvalContextUnavailable(error);
        }
        if (!existingRaw) return { ok: false, errorCode: 'approval_not_found', error: 'approval_not_found' };

        const existingParsed = initialBuiltIn ?? StoredApprovalRequestSchema.safeParse(existingRaw);
        const targetParsed = !existingParsed.success && delegatedHostDecision && data.narrowedInput === undefined
          && targetActionApprovalReplay ? initialTarget ?? TargetActionApprovalRequestV1Schema.safeParse(existingRaw) : null;
        const family = existingParsed.success ? { kind: 'builtin' as const, request: existingParsed.data }
          : targetParsed?.success ? { kind: 'target' as const, request: targetParsed.data } : null;
        if (!family) return { ok: false, errorCode: 'approval_invalid', error: 'approval_invalid' };
        if (delegatedHostDecision) {
          const origin = family.kind === 'target' ? family.request.executionOriginV1
            : family.request.v === 2 ? family.request.executionOriginV1 : null;
          const personHostRequester = origin && isPresentUserHostInvocation({ surface: origin.surface,
            authority: origin.authority, actionCaller: origin.caller });
          const requestingSessionId = origin?.caller.kind === 'session' ? origin.caller.sessionId : origin?.sessionId;
          const decidingSessionId = ctx.actionCaller?.kind === 'session' ? ctx.actionCaller.sessionId : ctx.defaultSessionId;
          // Immutable execution provenance, rather than editable presentation
          // provenance, identifies the requester. A person-host request has no
          // requesting Session; automation still needs independent Session identity.
          if (!origin || !decidingSessionId || (!personHostRequester && (!requestingSessionId || requestingSessionId === decidingSessionId))
            || origin.requestId === ctx.actionRequestId) {
            return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
          }
        }
        if (family.kind === 'target') {
          const replay = await targetActionApprovalReplay?.({ artifactId, decision,
            ...(triggerConsent ? { triggerConsent } : {}), initialRead: { request: family.request }, context: ctx,
            publishResult: publishTargetApprovalResult(ctx),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          });
          return replay ?? { ok: false, errorCode: 'approval_invalid', error: 'approval_invalid' };
        }
        let existing = family.request;
        const admission = await admitApprovalRequesterDecisionV1({ request: existing, context: ctx, decision });
        if (!admission.ok) return admission;
        if (existing.v === 2) {
          if (existing.requesterConfirmation && data.narrowedInput !== undefined) {
            return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          }
        }
        const confidentialAction = ActionIdSchema.safeParse(existing.actionId);
        // A finished request takes no choice; deciding it again only sends its recorded answer.
        if (decision === 'approve' && !isApprovalRequestV2TerminalStatus(existing.status)
          && confidentialAction.success && requiresConfidentialActionChoice(confidentialAction.data, existing.preview)) {
          return { ok: false, errorCode: 'confidential_choice_required', error: 'confidential_choice_required' };
        }
        const narrowsInput = data.narrowedInput !== undefined;
        const requestedActionId = ActionIdSchema.safeParse(existing.actionId);
        const requestedSpec = requestedActionId.success ? getActionSpec(requestedActionId.data) : null;
        const draftReviewFailure = withdrawal ? null : await requireDiscussionDraftReviewAuthority(existing, ctx);
        if (draftReviewFailure) return draftReviewFailure;
        if (decision === 'approve' && existing.status === 'open' && isDiscussionTaskReturnApproval(existing)
          && !narrowsInput) {
          return { ok: false, errorCode: 'discussion_audience_changed', error: 'discussion_audience_changed', effectAttempted: false };
        }
        if (narrowsInput && (decision !== 'approve' || !requestedSpec?.approvalNarrowing || existing.status !== 'open')) {
          return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
        }
        if (narrowsInput && resolveHostStampedAuthority(ctx) !== 'present_user') {
          return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
        }
        let narrowedActionArgs = existing.actionArgs;
        if (narrowsInput && requestedSpec?.approvalNarrowing) {
          const narrowed = requestedSpec.approvalNarrowing.narrow(existing.actionArgs, data.narrowedInput);
          const admitted = narrowed === null ? null : requestedSpec.inputSchema.safeParse(narrowed);
          if (!admitted?.success) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          narrowedActionArgs = admitted.data;
        }
        const personDeciderRequired = existing.v === 2 && existing.deciderRequirement === 'person';
        if (decision === 'approve' && existing.v === 2
          && (isRequesterAppSessionAccessV1(existing) || isRequesterAppCliSessionStartV1(existing) || isRequesterAppHostedCheckNowV1(existing)
            || isRequesterAppSecondOpinionV1(existing))
          && (triggerConsent || narrowsInput || !canDecideRequesterAppSessionApproval(existing, ctx))) {
          return { ok: false, errorCode: 'present_user_required', error: 'present_user_required', effectAttempted: false };
        }
        if ((!withdrawal && readLiveCliApprovalOriginScope(existing) !== null
          && resolveHostStampedAuthority(ctx) !== 'present_user')
          || (decision === 'approve' && ctx.externalActionCredential && requestedSpec
            && requiresPresentUserExecutionAuthorityForActionInputV1(requestedSpec, existing.actionArgs))
          // Only a press in the app shows this review's disclosure. Voice may open the request, not approve it.
          || (decision === 'approve' && ctx.surface !== 'ui'
            && isAccountEncryptionDowngradeSettingsInvocationV1(existing.actionArgs))) {
          return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
        }
        const callerGrant = ctx.externalActionCredential?.grant;
        const origin = existing.v === 2 ? existing.executionOriginV1 : null;
        const originTarget = origin?.target
          ?? (origin?.sessionId ? { kind: 'session' as const, sessionId: origin.sessionId } : null)
          ?? (origin?.machineId ? { kind: 'machine' as const, machineId: origin.machineId } : null);
        if (callerGrant && !isApiTokenGrantTargetMemberV1(callerGrant, originTarget, origin?.machineId)) {
          return { ok: false, errorCode: 'credential_scope_denied',
            error: readApiTokenGrantDenialMessageV1('target_not_granted', actionId) ?? 'credential_scope_denied',
            details: { reason: 'target_not_granted' } };
        }
        // Answering a shared check records its consent before any separate Action approval.
        const spendsApproval = decision === 'approve' && !triggerConsent;
        const approveAdmission = spendsApproval
          ? resolveApprovalRequestApproveAdmission(existing)
          : null;
        // V1 rejection/history still uses the released Account-scoped artifact
        // flow. Approval already returned above because replay cannot safely
        // reconstruct an immutable execution origin from that legacy shape.
        const effectiveServerId = (existing.v === 2
          ? normalizeId(existing.executionOriginV1.serverId)
          : normalizeId(ctx.serverId) || normalizeId(existing.serverId))
          || null;
        if (
          existing.actionId === 'session.spawn_picker'
          || requestedActionId.success && isApprovalActionId(requestedActionId.data)
          || !isApprovalRequestActionReplayAdmitted(existing, ctx)
        ) {
          return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
        }
        if (decision === 'approve' && existing.status === 'open'
          && approveAdmission?.status === 'unavailable' && approveAdmission.reason !== 'legacy_request') {
          return {
            ok: false,
            errorCode: 'approval_context_unavailable',
            error: 'approval_context_unavailable',
            details: approveAdmission.details,
          };
        }
        // The replay host refuses an approve it cannot spend before consent is
        // recorded, so the Ask stays open for a reviewer instead of failing late.
        const admittedDecision = spendsApproval && existing.v === 2 && existing.status === 'open'
          && !existing.requesterConfirmation ? await deps.admitOpenApprovalDecision?.({ artifactId, request: existing, context: ctx }) : null;
        if (admittedDecision && 'ok' in admittedDecision) return admittedDecision;
        // A standalone person decision can claim a local Account effect with
        // its consent. A signed proposal needs explicit local placement and
        // still verifies its signed input before claiming execution.
        const directAccountClaim = decision === 'approve' && existing.v === 2 && canClaimOpenApprovalRequestV2(existing)
          && (!existing.executionOriginV1.externalActionExecutionAuthorization || admittedDecision?.kind === 'local')
          && existing.executionOriginV1.caller.kind === 'host'
          && !triggerConsent && !narrowsInput && approveAdmission?.status === 'available'
          && (!deps.approvalRequestApprovedReplay || admittedDecision?.kind === 'local')
          && (ctx.surface === 'ui' || ctx.surface === 'cli') && isPresentUserHostInvocation(ctx)
          && readLiveCliApprovalOriginScope(existing) === null
          && (() => {
            const executor = resolveApprovalExecutor(existing);
            return executor.kind === 'app' && executor.placement === 'account';
          })();
        // Keep the Ask open until the exact daemon receives the decision.
        // Its live waiter needs the original Artifact, including private origin fields.
        if (decision === 'approve' && existing.v === 2 && existing.status === 'open'
          && !existing.requesterConfirmation && !isHistoricalPublishApprovalRequestV2(existing)
          && !directAccountClaim && (ctx.surface === 'ui' || admittedDecision?.kind === 'origin') && isPresentUserHostInvocation(ctx)) {
          const blockingExecutor = isBlockingApprovalRequest(existing) ? resolveApprovalExecutor(existing) : null;
          // The host that holds the live waiter answers `local` and decides here; only another host forwards.
          const daemonOwnsBlockingDecision = ctx.surface === 'ui' && blockingExecutor?.kind === 'live_invocation'
            && Boolean(blockingExecutor.daemonMachineId) && admittedDecision?.kind !== 'local';
          if (daemonOwnsBlockingDecision || ((admittedDecision?.kind === 'origin' || existing.approval?.flow === 'deferred') && deps.approvalRequestApprovedReplay)) {
            const requestId = normalizeId(ctx.actionRequestId) || existing.executionOriginV1.requestId;
            const forwarded = await deps.approvalRequestApprovedReplay?.({
              artifactId, request: existing, decision, requestId, context: ctx,
              ...(triggerConsent ? { triggerConsent } : {}),
              ...(data.narrowedInput === undefined ? {} : { narrowedInput: projectNativeJsonValueForTransport(data.narrowedInput) }),
              ...(ctx.signal ? { signal: ctx.signal } : {}),
            });
            if (daemonOwnsBlockingDecision) {
              return forwarded ?? { ...buildApprovalOriginFailure('live_invocation_unavailable'), effectAttempted: false };
            }
            if (forwarded) return await settleForwardedApprovalDecision(artifactId, existing, ctx, forwarded);
          }
        }
        // Open decisions forwarded above are admitted by their receiving executor.
        // An already accepted approval is spent using its stored decision.
        if (personDeciderRequired && decision === 'approve' && existing.status === 'open'
          && resolveHostStampedAuthority(ctx) !== 'present_user') {
          return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
        }
        if (narrowsInput && existing.actionId === 'computer.target.select') {
          // Checked before the shared checks record the decision, so a window that closed leaves the request open to choose again.
          const choice = ComputerTargetSelectRequestV1Schema.safeParse(narrowedActionArgs);
          if (!choice.success || !choice.data.target) {
            return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          }
          if (!deps.runtimeActionExecute) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:computer' };
          }
          // The deciding person's list validates identity without executing a
          // selection or transferring human authority to the agent replay.
          const listed = await deps.runtimeActionExecute({
            actionId: 'computer.targets.list',
            input: { machineId: choice.data.machineId, displayId: choice.data.target.displayId },
            context: { ...ctx, authority: 'present_user',
              defaultSessionId: existing.v === 2 ? existing.executionOriginV1.sessionId : ctx.defaultSessionId },
          });
          const listFailure = readActionFailureEnvelope(listed);
          if (listFailure) return listFailure;
          const targets = ComputerTargetsListResponseV1Schema.safeParse(listed);
          if (!targets.success) return invalidActionOutputFailure(targets.error);
          const targetKey = computerTargetKeyV1(choice.data.target);
          if (!targets.data.targets.some(entry => computerTargetKeyV1(entry.target) === targetKey)) {
            return { ok: false, errorCode: 'computer_target_not_available', error: 'computer_target_not_available' };
          }
          narrowedActionArgs = choice.data;
        }
        if (!directAccountClaim && decision === 'approve' && existing.v === 2 && existing.status === 'open' && existing.automaticChecks) {
          const settled = await approveApprovalAutomaticChecks(artifactId, existing, ctx, {
            ...(triggerConsent ? { triggerConsent } : {}),
            ...(agentDecision ? { agentDecision } : {}),
            ...(narrowsInput ? { narrowedInput: projectNativeJsonValueForTransport(narrowedActionArgs) } : {}) });
          if ('ok' in settled) return settled;
          if (settled.refused || settled.request.status === 'open') return publishApprovalDecisionResult(artifactId, settled.request, ctx);
          existing = settled.request;
        }
        if (triggerConsent && (existing.v !== 2 || !existing.automaticChecks)) return { ok: false,
          errorCode: 'invalid_parameters', error: 'invalid_parameters' };
        const isCancelableApproved = decision === 'cancel' && existing.v === 2
          && existing.status === 'approved' && isApprovalRequestExecutionApproved(existing) && !existing.execution;
        const isRecoverableApproved = decision === 'approve'
          && existing.status === 'approved'
          && isApprovalRequestExecutionApproved(existing)
          && !existing.execution;

        let settleDiscussionReview: (() => Promise<ActionExecuteFailure | null>) | undefined;
        if (decision !== 'approve' && existing.v === 2 && existing.actionId === 'discussion.reply'
          && existing.executionOriginV1.discussionReplyReturn
          && !('kind' in existing.executionOriginV1.discussionReplyReturn)) {
          if (resolveHostStampedAuthority(ctx) !== 'present_user') {
            return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
          }
          const executionOrigin = existing.executionOriginV1;
          const returned = executionOrigin.discussionReplyReturn;
          const sessionId = executionOrigin.sessionId
            ?? (executionOrigin.caller.kind === 'session' ? executionOrigin.caller.sessionId : undefined);
          const publication = DiscussionReplyInputV1Schema.safeParse(existing.actionArgs);
          if (!returned || 'kind' in returned || !sessionId || existing.actionId !== 'discussion.reply' || !publication.success
            || publication.data.replyTarget.kind !== 'message') {
            return { ok: false, errorCode: 'approval_invalid', error: 'approval_invalid' };
          }
          // Capture the existing original-input port before CAS. The decision
          // remains recoverable if its response or the later settlement is lost.
          const settleOriginal = deps.sessionMessageReply;
          if (!settleOriginal) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.message.reply' };
          const correlation = { discussionId: publication.data.discussionId, messageId: publication.data.replyTarget.messageId,
            ...(returned.acceptedTurnId ? { acceptedTurnId: returned.acceptedTurnId } : {}) };
          const reviewDecision = (existing.discussionDraftReview === true
            ? { kind: 'discussion_review', ...correlation, decision }
            : { kind: 'discussion_publication', ...correlation, approvalArtifactId: artifactId, publication: { kind: 'failed',
                failure: { code: decision === 'reject' ? 'approval_rejected' : 'approval_canceled',
                  phase: 'action_admission', retryable: false } } }) satisfies Extract<SessionMessageReplyAccountMutationV1,
                    { kind: 'discussion_review' | 'discussion_publication' }>;
          settleDiscussionReview = async () => {
            const response = await settleOriginal({ context: ctx, sessionId, requestLocalId: returned.requestLocalId,
              serverId: executionOrigin.serverIdentityId ?? executionOrigin.serverId, reviewDecision, ...(ctx.signal ? { signal: ctx.signal } : {}) });
            const failure = readActionFailureEnvelope(response);
            if (failure) return failure;
            const settled = SessionMessageReplyMutationResultV1Schema.safeParse(response);
            if (!settled.success) return invalidActionOutputFailure(settled.error);
            if (!settled.data.ok) {
              const errorCode = settled.data.error === 'unavailable' ? 'approval_context_unavailable' : 'approval_stale';
              return { ok: false, errorCode, error: errorCode };
            }
            const progress = settled.data.progress;
            const expectedPublication = reviewDecision.kind === 'discussion_review' ? progress.outcome?.kind === 'declined'
              : progress.outcome !== undefined && progress.outcome.kind !== 'declined'
                && progress.returnPublication?.kind === 'failed'
                && progress.returnPublication.failure.code === reviewDecision.publication.failure.code
                && progress.returnPublication.failure.phase === reviewDecision.publication.failure.phase
                && !progress.returnPublication.failure.retryable;
            if (progress.disposition !== 'released' || !expectedPublication
              || progress.discussion?.discussionId !== reviewDecision.discussionId
              || progress.discussion.messageId !== reviewDecision.messageId || progress.discussion.participantSessionId !== sessionId
              || progress.acceptedTurnId !== returned.acceptedTurnId) {
              return invalidActionOutputFailure();
            }
            return null;
          };
        }

        if (decision === 'approve' && existing.v === 2 && existing.status === 'executing') {
          return { ok: false, errorCode: 'approval_execution_outcome_unknown', error: 'approval_execution_outcome_unknown' };
        }

        if (decision === 'reject' && existing.status === 'rejected' && existing.decision?.kind === 'reject') {
          const settlementFailure = await settleDiscussionReview?.();
          if (settlementFailure) return settlementFailure;
          return publishApprovalDecisionResult(artifactId, existing, ctx);
        }
        if (decision === 'cancel' && (existing.status === 'canceled'
          || existing.status === 'failed' && existing.execution?.errorCode === 'approval_canceled'
            && existing.v === 2 && existing.execution.effectAttempted !== true)) {
          const settlementFailure = await settleDiscussionReview?.();
          return settlementFailure ?? publishApprovalDecisionResult(artifactId, existing, ctx);
        }

        if (decision === 'approve'
          && (existing.status === 'approved' || existing.status === 'executed' || existing.status === 'failed' || existing.status === 'outcome_unknown')
          && (isApprovalRequestExecutionApproved(existing)
            || hasDeferredApprovalSessionResult(existing) && existing.automaticChecks?.phase === 'refused')
          && !isRecoverableApproved) {
          return publishApprovalDecisionResult(artifactId, existing, ctx);
        }

        if (existing.status !== 'open' && !isRecoverableApproved && !isCancelableApproved) {
          return { ok: false, errorCode: 'approval_not_open', error: 'approval_not_open' };
        }

        if (settleDiscussionReview) {
          // Keep the review open until its original's idempotent settlement is
          // confirmed, so either decline path stays recoverable at the card.
          const settlementFailure = await settleDiscussionReview();
          if (settlementFailure) return settlementFailure;
          settleDiscussionReview = undefined;
        }

        const now = Date.now();

        if (decision === 'cancel') {
          if (isCancelableApproved && existing.v === 2) {
            // Consent remains history. Cancellation settles only unclaimed
            // custody; the transition owner and Artifact CAS refuse a raced claim.
            // An App's second opinion may have made its Discussion or started a reviewer before it was interrupted.
            const mayHaveStarted = isRequesterAppSecondOpinionV1(existing);
            const nextFailed: ApprovalRequest = { ...settleApprovalRequestReplayInputs(existing), status: 'failed',
              updatedAtMs: Math.max(now, existing.updatedAtMs),
              execution: projectApprovalExecutionFailureV2({ request: existing, executedAtMs: now,
                ...(mayHaveStarted ? {} : { effectAttempted: false }),
                failure: { ok: false, errorCode: 'approval_canceled', error: 'approval_canceled' } }) };
            const updated = await deps.approvalsUpdate({ artifactId, request: nextFailed, serverId: effectiveServerId, context: ctx,
              ...(mayHaveStarted ? { expectedStatus: 'approved' as const } : {}) });
            const updateFailure = readActionFailureEnvelope(updated);
            if (updateFailure) return updateFailure;
            return publishApprovalDecisionResult(artifactId, nextFailed, ctx);
          }
          const nextCanceled: ApprovalRequest = { ...settleApprovalRequestReplayInputs(existing), status: 'canceled',
            updatedAtMs: Math.max(now, existing.updatedAtMs) };
          const updated = await deps.approvalsUpdate({ artifactId, request: nextCanceled, serverId: effectiveServerId, context: ctx });
          const updateFailure = readActionFailureEnvelope(updated);
          if (updateFailure) return updateFailure;
          if (existing.v === 2 && existing.automaticChecks) await automaticApproval.cancel(existing, ctx);
          // Blocking waiters observe the persisted canceled Artifact through their
          // existing cancellation branch; no approval/rejection authority is minted.
          return publishApprovalDecisionResult(artifactId, nextCanceled, ctx);
        }

        if (decision === 'reject') {
          // Rejection is the other settlement, and a refused request has no
          // replay left either: it keeps the same observation projection the
          // executed/failed transition writes.
          const nextRejected: ApprovalRequest = {
            ...settleApprovalRequestReplayInputs(existing),
            status: 'rejected',
            updatedAtMs: Math.max(now, existing.updatedAtMs),
            decision: { kind: 'reject', decidedAtMs: now,
              ...(existing.v === 2 ? projectPresentUserApprovalDecision(ctx, ctx.expectedAccountId ?? ctx.runtimeAccountId) : undefined),
              ...(existing.v === 2 ? projectRequesterApprovalDecision(existing, ctx) : undefined),
              ...agentDecision },
          };
          const updated = await deps.approvalsUpdate({ artifactId, request: nextRejected, serverId: effectiveServerId, context: ctx });
          const updateFailure = readActionFailureEnvelope(updated);
          if (updateFailure) return updateFailure;
          if (existing.v === 2 && existing.automaticChecks?.phase === 'checking') await automaticApproval.cancel(existing, ctx);
          if (isBlockingApprovalRequest(nextRejected)) {
            await resolveBlockingDecisionIfClaimed({
              artifactId,
              decision: 'reject',
              decisionAuthority: resolveHostStampedAuthority(ctx),
              ...(ctx.requesterApprovalDecision ? { requesterApprovalDecision: ctx.requesterApprovalDecision } : {}),
              request: nextRejected,
              serverId: effectiveServerId,
            });
          }
          return publishApprovalDecisionResult(artifactId, nextRejected, ctx);
        }

        if (isHistoricalPublishApprovalRequestV2(existing)) {
          return { ok: false, effectAttempted: false, errorCode: 'approval_stale', error: 'approval_stale' };
        }
        const replayAuthorization = existing.v === 2 ? existing.executionOriginV1.externalActionExecutionAuthorization : undefined;
        const prepareProposalBeforeDecision = existing.status === 'open' && existing.v === 2
          && existing.requesterConfirmation && ctx.requesterApprovalDecision && replayAuthorization
          && !replayAuthorization.requesterAccountContext
          && classifyOwnEncryptedApprovalKeyEvidenceV1(replayAuthorization, existing.actionId, existing.executionOriginV1.caller.kind) === 'session_proposal';
        let approvedRequest = existing;
        if (existing.status === 'open') {
          const updatedAtMs = Math.max(now, existing.updatedAtMs);
          const approvalDecision = { kind: 'approve' as const, decidedAtMs: now,
            ...(existing.v === 2 ? projectPresentUserApprovalDecision(ctx, existing.requesterConfirmation
              ? undefined : ctx.expectedAccountId ?? ctx.runtimeAccountId ?? existing.executionOriginV1.accountId) : undefined),
            ...(existing.v === 2 ? projectRequesterApprovalDecision(existing, ctx) : undefined),
            ...agentDecision,
            ...(narrowsInput ? { narrowedInput: projectNativeJsonValueForTransport(narrowedActionArgs) } : {}) };
          if (directAccountClaim && existing.v === 2 && existing.automaticChecks) {
            const admitted = await automaticApproval.admit(artifactId, { ...existing, updatedAtMs,
              automaticChecks: { ...existing.automaticChecks, humanDecision: approvalDecision } }, ctx);
            if ('ok' in admitted) return admitted;
            approvedRequest = admitted;
          } else {
            approvedRequest = { ...existing, status: 'approved', updatedAtMs, decision: approvalDecision };
          }

          if (!directAccountClaim && !prepareProposalBeforeDecision) {
            const approvalFailure = await writeApprovedDecision(artifactId, approvedRequest, effectiveServerId, ctx);
            if (approvalFailure) return approvalFailure;
          }
        }

        let approvalEffectMayHaveStarted = false;
        const settleApprovedFailure = async (failure: ActionExecuteFailure, outcomeUnknown = false): Promise<ActionExecuteResult> => {
          const settledFailure = outcomeUnknown && !isActionOutcomeUnknownErrorCodeV1(failure.errorCode)
            ? projectApprovalExecutionOutcomeUnknownV1(failure) : failure;
          const settled = await executeApprovedActionForRequest({ artifactId, request: approvedRequest,
            artifactServerId: effectiveServerId, ctx: detachApprovedWorkFromDecider(ctx), claimSignal: ctx.signal,
            ...(directAccountClaim ? { claimFromOpen: existing, skipInitialRead: true } : {}),
            ...(outcomeUnknown ? { replayOutcomeUnknown: settledFailure } : { preExecutionFailure: settledFailure }) });
          return settled.ok ? withApprovalResultDeliveryV1(buildApprovalDecisionResult(settled.request), settled.delivery) : settled;
        };
        try {
        let preExecutionFailure: ActionExecuteFailure | undefined = readUnavailableApprovalReplayOrigin(approvedRequest) ?? undefined;
        // Checks can release an Action that was already cleared to run without a human approval.
        const executionAdmission = triggerConsent ? resolveApprovalRequestApproveAdmission(approvedRequest) : approveAdmission;
        if (executionAdmission?.status === 'unavailable') {
          preExecutionFailure = executionAdmission.reason === 'legacy_request'
            ? { ok: false, errorCode: 'approval_stale', error: 'approval_stale', details: { reason: 'origin_version' } }
            : {
                ok: false,
                errorCode: 'approval_context_unavailable',
                error: 'approval_context_unavailable',
                details: executionAdmission.details,
              };
          if (triggerConsent) preExecutionFailure = { ...preExecutionFailure, effectAttempted: false };
        }

        if (preExecutionFailure) {
          if (prepareProposalBeforeDecision) return { ...preExecutionFailure, effectAttempted: false };
          return await settleApprovedFailure(preExecutionFailure);
        }

        // Authenticated live delivery has reached the process holding private
        // input. A durable approved label never takes this branch on its own.
        const liveCliOrigin = readLiveCliApprovalOriginScope(approvedRequest) !== null;
        if (liveCliOrigin && resolveHostStampedAuthority(ctx) === 'present_user') {
          const claimed = await resolveBlockingDecisionIfClaimed({ artifactId, decision: 'approve',
            decisionAuthority: 'present_user', request: approvedRequest, serverId: effectiveServerId });
          if (claimed) {
            approvalEffectMayHaveStarted = true;
            return buildApprovalDecisionResult(approvedRequest);
          }
        }

        // The host's replay adapter owns admission to an exact origin. A
        // process-local waiter cannot bypass that admission merely by being
        // alive in the deciding app. App-owned effects return null here and
        // continue through the same incumbent blocking coordinator below.
        if (!directAccountClaim && deps.approvalRequestApprovedReplay && approvedRequest.v === 2 && !approvedRequest.requesterConfirmation) {
          const replayRequestId = normalizeId(ctx.actionRequestId)
            || (approvedRequest.v === 2 ? approvedRequest.executionOriginV1.requestId : '');
          let replayDispatched = false;
          let replay: ActionExecuteResult | null;
          try {
            replay = await deps.approvalRequestApprovedReplay({
              artifactId,
              request: approvedRequest,
              context: ctx,
              ...(liveCliOrigin ? { decision: 'approve' as const } : {}),
              onReplayDispatched: (dispatched = true) => { replayDispatched = dispatched; approvalEffectMayHaveStarted = dispatched; },
              ...(replayRequestId ? { requestId: replayRequestId } : {}),
              ...(ctx.signal ? { signal: ctx.signal } : {}),
            });
          } catch (error) {
            replay = { ok: false, ...normalizeActionExecutorThrownError(error) };
          }
          if (replay !== null) {
            replay = readApprovalReplayResult(replay);
            const replayFailure = replay.ok ? null : replay;
            if (replayFailure) {
              // cli-v0.2.17 / cli-v0.2.17-preview.1 failures omit the producer
              // fact. Missing proof after dispatch remains unknown.
              const outcomeUnknown = isActionOutcomeUnknownErrorCodeV1(replayFailure.errorCode)
                || replayDispatched && replayFailure.effectAttempted !== false && !isRefusedApprovalDecision(replayFailure);
              // Preserve a definitive refusal; an unconfirmed dispatched call
              // instead requires a receipt before claiming any effect outcome.
              return await settleApprovedFailure(replayFailure, outcomeUnknown);
            }
            const settled = await settleApprovalExecutionPublication(artifactId, approvedRequest, ctx, replay);
            if (settled && 'ok' in settled) return settled;
            return withApprovalResultDeliveryV1(replay, settled?.delivery);
          }
        }

        if (liveCliOrigin) {
          return await settleApprovedFailure(buildApprovalOriginFailure('live_invocation_unavailable'));
        }

        if (isBlockingApprovalRequest(approvedRequest)) {
          approvalEffectMayHaveStarted = true;
          const claimed = await resolveBlockingDecisionIfClaimed({
            artifactId,
            decision: 'approve',
            decisionAuthority: resolveHostStampedAuthority(ctx),
            ...(ctx.requesterApprovalDecision ? { requesterApprovalDecision: ctx.requesterApprovalDecision } : {}),
            request: approvedRequest,
            serverId: effectiveServerId,
          });
          if (claimed) return buildApprovalDecisionResult(approvedRequest);
          approvalEffectMayHaveStarted = false;
        }

        approvalEffectMayHaveStarted = !prepareProposalBeforeDecision;
        const executed = await executeApprovedActionForRequest({
          artifactId,
          request: approvedRequest,
          artifactServerId: effectiveServerId,
          ...(normalizeId(data.originServerId)
            ? { expectedOriginServerId: normalizeId(data.originServerId) }
            : {}),
          ...(normalizeId(ctx.serverIdentityId) || normalizeId(data.serverIdentityId)
            ? { expectedServerIdentityId: normalizeId(ctx.serverIdentityId) || normalizeId(data.serverIdentityId) }
            : {}),
          ctx: detachApprovedWorkFromDecider(ctx),
          claimSignal: ctx.signal,
          observeExecution: true,
          skipInitialRead: true,
          ...(directAccountClaim ? { claimFromOpen: existing } : {}),
          ...(prepareProposalBeforeDecision ? { writeApprovalAfterPreparation: async () => {
            const failure = await writeApprovedDecision(artifactId, approvedRequest, effectiveServerId, ctx);
            if (!failure) approvalEffectMayHaveStarted = true;
            return failure;
          } } : {}),
        });
        return executed.ok ? withApprovalResultDeliveryV1(buildApprovalDecisionResult(executed.request, {
          exec: executed.exec, authority: resolveHostStampedAuthority(ctx),
          authorityRetirementReceipt: executed.authorityRetirementReceipt,
        }), executed.delivery) : executed;
        } catch (error) {
          if (prepareProposalBeforeDecision && !approvalEffectMayHaveStarted) {
            const failure = normalizeActionExecutorThrownError(error);
            return { ok: false, ...failure, error: redactBugReportSensitiveText(failure.error), effectAttempted: false };
          }
          return await settleApprovalDecisionFailure({ error,
            effectMayHaveStarted: approvalEffectMayHaveStarted, settle: settleApprovedFailure });
        }
      }

      return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
    } catch (error) {
      if (dispatchFacts.dispatchedPluginSessionInputLocalId !== null) {
        recordCaughtActionCause(error, 'action.plugin_session_input.dispatch');
        return {
          ok: true,
          result: {
            status: 'outcomeUnknown',
            localId: dispatchFacts.dispatchedPluginSessionInputLocalId,
            code: 'session_input_action_execution_failed',
          },
        };
      }
      const failure = projectThrownFailure(error, ctx.signal);
      return actionId === 'execution.run.start'
        ? classifyExecutionRunStartFailure(failure, dispatchFacts.executionRunStartDispatched ? 'outcomeUnknown' : 'noRunCreated', error)
        : failure;
    }
    }
  };

  async function executeCoreTerminal(
    actionId: ActionId,
    input: unknown,
    context?: ActionExecutorContext,
    inputAlreadyBound = false,
    legacyMetadataLabel?: string,
    prepared?: PreparedCoreAdmission,
    approvalReplay = false,
    approvedApiTokenExecution?: import('./blockingApprovalCoordinator.js').BlockingApprovalTokenExecution,
    sessionTargetLeaf = false,
    sameHome?: ActionHomeEquivalence,
    hostInternal = false,
  ): Promise<ActionExecuteResult> {
    const homeEquivalence = sameHome ?? prepared?.sameHome;
    const operationCredentialUses: ActionOperationCredentialUseV1[] = [];
    let settlementContext = context;
    let allowedInSession: true | undefined;
    let sessionAllowedAction: AdmittedSessionAllowedAction | undefined;
    let observing = true;
    const recordOperationCredentialUse = (use: ActionOperationCredentialUseV1) => {
      if (!observing) return;
      const parsed = ActionOperationCredentialUseV1Schema.safeParse(use);
      if (!parsed.success) return;
      if (operationCredentialUses.some(existing => sameStrictJsonValue(existing, parsed.data))) return;
      operationCredentialUses.push(parsed.data);
      context?.recordOperationCredentialUse?.(parsed.data);
    };
    try {
      const result = await executeCore(
        actionId,
        input,
        { ...context, recordOperationCredentialUse },
        inputAlreadyBound,
        legacyMetadataLabel,
        { ...(prepared ? { prepared } : {}), ...(approvalReplay ? { approvalReplay: true } : {}),
          ...(hostInternal || prepared?.hostInternal ? { hostInternal: true } : {}),
          ...(sessionTargetLeaf ? { sessionTargetLeaf: true } : {}),
          ...(approvedApiTokenExecution ? { approvedApiTokenExecution } : {}),
          onAutomationAdmission: admitted => { settlementContext = admitted; },
          onSessionAllowDispatch: admission => { allowedInSession = true; sessionAllowedAction = admission; },
          ...(homeEquivalence ? { sameHome: homeEquivalence } : {}) },
      );
      if ('kind' in result) {
        throw new Error('Prepared Action invocation unexpectedly prepared twice');
      }
      // Only this invocation's host observer may stamp the annotation. An
      // arbitrary dependency/plugin result cannot assert a credential identity.
      const { operationCredentialUses: _untrustedAnnotation, ...unannotated } = result;
      // The mounted Usage receiver gets the document out of band. Wire callers still settle a v1 file result.
      const localExportReceipt = actionId === USAGE_EXPORT_ACTION_ID_V1 && deps.usageActions?.receiveExportDocument
        && result.ok && result.result === null ? z.null() : undefined;
      const output = settleActionOutput(actionId, carryActionFailureDiagnostic(unannotated, result),
        context?.actionRequestId ?? undefined, localExportReceipt);
      const completed = allowedInSession && result.ok && output.ok && !isDeferredApprovalResult(output)
        && !(getActionSpec(actionId).operation && ActionOperationAcceptedResultSchema.safeParse(output.result).success)
        ? { ...output, allowedInSession } : output;
      const settled = await (settlementContext?.actionAutomationAdmission?.settle(completed, settlementContext) ?? completed);
      if (sessionAllowedAction && !isDeferredApprovalResult(settled)) {
        const spec = getActionSpec(actionId);
        const acceptedOperation = settled.ok && spec.operation && ActionOperationAcceptedResultSchema.safeParse(settled.result).success;
        try {
          const outcome = acceptedOperation ? undefined : projectSessionAllowedOutcome(spec, settled, sessionAllowedAction.input);
          if (outcome) await publishSettledSessionAllowedAction(sessionAllowedAction, actionId, outcome, settled.ok,
            context?.operationAcceptance);
        } catch { /* History projection cannot replace the Action's result. */ }
      }
      return operationCredentialUses.length ? { ...settled, operationCredentialUses } : settled;
    } finally {
      observing = false;
    }
  }

  function isReleasedAttachedExecutionRunSend(
    input: unknown,
    context: ActionExecutorContext,
  ): boolean {
    const record = readRecord(input);
    if (record.resume === true) return false;
    if (typeof record.sessionId === 'string') return true;
    if (Object.prototype.hasOwnProperty.call(record, 'sessionId')) return false;
    const defaultSessionId = typeof context.defaultSessionId === 'string'
      ? context.defaultSessionId.trim()
      : '';
    return defaultSessionId.length > 0
      && ExecutionRunSendRequestSchema.safeParse(input).success;
  }

  const withInvocationRequestId = (context: ActionExecutorContext): ActionExecutorContext => ({ ...context,
    actionRequestId: context.actionRequestId || bytesToHex(randomBytes(16)) });

  const prepareInvocationCore = async (
    actionId: ActionId,
    input: unknown,
    context?: ActionExecutorContext,
    hostInternal = false,
    dispatchImmediately = false,
    preparationOptions?: import('./executor/types.js').ActionPrepareOptions,
    inheritedWorkflowSessionScope?: CoreOptions['workflowSessionScope'],
    onEffectDispatch?: CoreOptions['onEffectDispatch'],
    reviewRunRpcCarrier?: true,
    sameHome?: ActionHomeEquivalence,
  ): Promise<PrivatePrepareResult> => {
    const originalToolInput = input;
    const normalizedContext = normalizeActionCallerContext(context ?? {});
    if (!normalizedContext) return settlePrepareResult(actionId, {
      ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters',
    });
    let ctx: ActionExecutorContext = normalizedContext;
    // Native Allow is a reviewed invocation but does not enter hook selection.
    if (actionId === 'approval.request.decide' && readRecord(input).decision === 'approve'
      && readRecord(readRecord(input).triggerConsent).decision === 'allow') ctx = withInvocationRequestId(ctx);
    const discussionPreparation: { policy?: DiscussionPublicationPolicy } = {};
    const originalPublisherSessionId = ctx.actionCaller?.kind === 'session' ? normalizeId(ctx.actionCaller.sessionId)
      : ctx.surface === 'agent' ? normalizeId(ctx.defaultSessionId) : '';
    let discussionPolicyAddress = readRecord(input);
    const sameDiscussionAddress = (other: unknown) => {
      const address = readRecord(other);
      return address.discussionId === discussionPolicyAddress.discussionId
        && sameStrictJsonValue(address.anchorTask ?? null, discussionPolicyAddress.anchorTask ?? null);
    };
    if ((actionId === 'discussion.post' || actionId === 'discussion.reply') && deps.discussionAction?.prepareInput) {
      // Bind before grant/interception admission, just as other semantic operands.
      // The host may normalize post→reply, but cannot supply authority or policy.
      const prepared = await deps.discussionAction.prepareInput({ actionId, input, context: ctx,
        readAnswerPolicy: async () => {
          discussionPreparation.policy = await readDiscussionPublicationPolicy(actionId, input, ctx, originalPublisherSessionId);
          return discussionPreparation.policy;
        } });
      if ('ok' in prepared) return settlePrepareResult(actionId, prepared);
      const preparedAddress = readRecord(prepared.input);
      const normalizedTaskReply = discussionPolicyAddress.anchorTask !== undefined && prepared.actionId === 'discussion.reply'
        && prepared.discussionReplyReturn !== undefined
        && preparedAddress.anchorTask === undefined && discussionPreparation.policy?.ok === true
        && preparedAddress.discussionId === discussionPreparation.policy.discussionId;
      if ((!sameDiscussionAddress(prepared.input) && !normalizedTaskReply)
        || prepared.actionId !== actionId && !(actionId === 'discussion.post' && prepared.actionId === 'discussion.reply')) {
        return settlePrepareResult(actionId, { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' });
      }
      actionId = prepared.actionId;
      input = prepared.input;
      discussionPolicyAddress = preparedAddress;
      ctx = { ...ctx, ...(prepared.actionRequestId ? { actionRequestId: prepared.actionRequestId } : {}),
        ...(prepared.discussionReplyReturn ? { discussionReplyReturn: prepared.discussionReplyReturn } : {}) };
    }
    const spec = getActionSpec(actionId);
    const workspaceAdmission = readWorkspaceWriteAdmission(spec, input, ctx);
    if (!workspaceAdmission.ok) return settlePrepareResult(actionId, workspaceAdmission);
    // Released attached send cannot be approximated by the Session queue's delivery modes.
    if (actionId === 'execution.run.send' && isReleasedAttachedExecutionRunSend(input, ctx)) {
      return settlePrepareResult(actionId, refuseExecutionRunSendV1('not_continuing'));
    }
    if (ctx.surface === 'plugin' && ctx.actionCaller?.kind !== 'plugin') {
      return settlePrepareResult(actionId, classifyExecutionRunStartPreDispatchFailure(actionId, {
        ok: false,
        errorCode: 'plugin_action_caller_required',
        error: 'plugin_action_caller_required',
      }));
    }
    if (actionId === 'session.spawn_new' && isAgentCaller(ctx)) {
      const authoring = SessionSpawnNewActionAgentAuthoringInputV2Schema.safeParse(input ?? {});
      if (!authoring.success) return settlePrepareResult(actionId, actionInputValidationFailure(authoring.error));
      input = authoring.data;
    }
    if (actionId === BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 && isAgentCaller(ctx)) {
      const authoring = BotTemplateInstantiateAgentAuthoringInputV1Schema.safeParse(input ?? {});
      if (!authoring.success) return settlePrepareResult(actionId,
        actionInputValidationFailure(authoring.error));
      const authored = authoring.data.creation;
      if (authored.executionTarget === undefined || authored.agentTarget === undefined) {
        // Both intercepted and direct invocations resolve inherited choices at
        // the authenticated start owner before strict creation-input parsing.
        const permission = resolveAgentEffectivePermission(ctx);
        if (!permission.ok) return settlePrepareResult(actionId, permission.error);
        const admittedStart = readAdmittedAgentStartV1(actionId, ctx, readRecord(input));
        const startContext = await resolveActionAgentStartContextV1(deps,
          { ...ctx, callerPermissionMode: permission.effectiveCallerMode }, undefined,
          admittedStart ? undefined : { readBotPause: true });
        if (startContext && 'ok' in startContext) return settlePrepareResult(actionId, startContext);
        if (!startContext) return settlePrepareResult(actionId,
          actionStartTargetUnavailableV1(ctx, 'agent_start_context', 'agent_start_context_unavailable'));
        ctx = { ...ctx, agentStartContext: startContext };
        // A selected Role may bring its own Agent; admission then falls back to the caller's.
        const inheritedTarget = startContext.caller.kind === 'session' && authored.roleId === undefined
          ? startContext.baseline.configuration?.agentTarget : undefined;
        // Host baselines may carry routing refs; creation takes the canonical
        // contribution target projected by the existing target-key owner.
        const agentTarget = authored.agentTarget === undefined && inheritedTarget
          ? parseBackendTargetKeyV2(buildBackendTargetKeyV2(inheritedTarget)) : undefined;
        const creation = { ...authored,
          ...(authored.executionTarget === undefined && ctx.serverId && startContext.baseline.machineId
            ? { executionTarget: { serverId: ctx.serverId, machineId: startContext.baseline.machineId } } : {}),
          ...(authored.agentTarget === undefined && agentTarget ? { agentTarget } : {}),
        };
        input = { ...authoring.data, creation };
      }
    }
    if (ctx.bypassActionInterception || (!deps.interceptActionExecution && !deps.observeActionExecution)
      || readMissingActionSecretInputPaths(spec, input).length > 0) {
      let settlementContext = ctx;
      const prepared = settlePrepareResult(actionId, await executeCore(
        actionId,
        input,
        ctx,
        false,
        undefined,
        { prepareOnly: true, hostInternal, dispatchImmediately, reviewRunRpcCarrier, workflowSessionScope: inheritedWorkflowSessionScope,
          sessionAllowedToolInput: originalToolInput,
          onAutomationAdmission: admitted => { settlementContext = admitted; }, onEffectDispatch,
          ...preparationOptions,
          sameHome,
          ...(discussionPreparation.policy !== undefined ? { discussionPublicationPolicy: discussionPreparation.policy } : {}) },
      ));
      return prepared.kind === 'settled'
        ? { ...prepared, result: await (settlementContext.actionAutomationAdmission?.settle(prepared.result, settlementContext) ?? prepared.result) }
        : prepared;
    }

    const inputSchema = hostInternal ? spec.inputSchema : callerInputSchema(spec, ctx);
    const parsedInitialInput = inputSchema.safeParse(input ?? {});
    if (!parsedInitialInput.success) {
      return settlePrepareResult(actionId, classifyExecutionRunStartPreDispatchFailure(
        actionId,
        actionInputValidationFailure(parsedInitialInput.error),
      ));
    }
    const initialPluginCallerPolicyFailure = pluginActionCallerPolicyFailure(spec, ctx);
    if (initialPluginCallerPolicyFailure) {
      return settlePrepareResult(actionId, classifyExecutionRunStartPreDispatchFailure(actionId, initialPluginCallerPolicyFailure));
    }

    const caller = ctx.actionCaller ?? { kind: 'host' as const };
    // Hooks receive only declared non-secret fields. Without a hook, core
    // performs this admission once on the final operand before observations.
    if (actionId === 'plugins.settings.set' && deps.interceptActionExecution) {
      const admitInput = deps.pluginSettingsAdministrationAction?.admitInput;
      if (!admitInput) return settlePrepareResult(actionId, { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' });
      const admissionFailure = await admitInput({ actionId, input: parsedInitialInput.data, context: ctx });
      if (admissionFailure) return settlePrepareResult(actionId, admissionFailure);
      if (ctx.signal?.aborted) return settlePrepareResult(actionId, { ok: false, errorCode: 'cancelled', error: 'cancelled' });
    }
    let parsedTransformedInput = parsedInitialInput;
    const carriesProviderSigningSecret = isPluginWebhookEndpointSigningSecretActionIdV1(actionId)
      && readConfidentialActionInputPaths(actionId, parsedInitialInput.data, deps.listContributedActionDefinitions).length > 0;
    if (deps.interceptActionExecution && !carriesProviderSigningSecret) {
      let intercepted;
      try {
        intercepted = await deps.interceptActionExecution({
          actionId,
          input: parsedInitialInput.data,
          context: ctx,
          caller,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
      } catch (error) {
        recordCaughtActionCause(error, 'action.interception');
        return settlePrepareResult(actionId, classifyExecutionRunStartPreDispatchFailure(actionId, {
          ok: false,
          errorCode: 'action_interception_failed',
          error: 'action_interception_failed',
          details: { code: 'plugin_hook_handler_failed' },
        }));
      }

      if (intercepted.status === 'rejected') {
        return settlePrepareResult(actionId, classifyExecutionRunStartPreDispatchFailure(actionId, {
          ok: false,
          errorCode: 'action_interception_rejected',
          error: 'action_interception_rejected',
          ...(intercepted.code || intercepted.message
            ? {
                details: {
                  ...(intercepted.code ? { code: intercepted.code } : {}),
                  ...(intercepted.message ? { message: intercepted.message } : {}),
                },
              }
            : {}),
        }));
      }
      if (intercepted.status === 'failed') {
        return settlePrepareResult(actionId, classifyExecutionRunStartPreDispatchFailure(actionId, {
          ok: false,
          errorCode: 'action_interception_failed',
          error: 'action_interception_failed',
          details: { code: intercepted.code },
        }));
      }
      if (intercepted.status === 'continue') {
        // A hook can mutate its input in place. Validate every hook return,
        // including one with the same object identity as the admitted input.
        const parsed = inputSchema.safeParse(intercepted.input);
        if (!parsed.success) {
          return settlePrepareResult(actionId, classifyExecutionRunStartPreDispatchFailure(
            actionId,
            actionInputValidationFailure(parsed.error),
          ));
        }
        parsedTransformedInput = parsed;
      }
    }

    const bound = await bindCallerInput(spec, parsedTransformedInput.data, ctx, hostInternal, inputSchema);
    if (!bound.ok) return settlePrepareResult(actionId, classifyExecutionRunStartPreDispatchFailure(actionId, bound));
    const semanticInputSchema = resolveBoundActionInputSchema(spec, bound.inputSchema);
    const parsedSemanticInput = bound.inputSchema === semanticInputSchema
      ? { success: true as const, data: bound.input }
      : semanticInputSchema.safeParse(bound.input);
    if (!parsedSemanticInput.success) {
      return settlePrepareResult(actionId, classifyExecutionRunStartPreDispatchFailure(
        actionId,
        actionInputValidationFailure(parsedSemanticInput.error),
      ));
    }

    let settlementContext = ctx;
    const prepared = settlePrepareResult(actionId, await executeCore(
      actionId,
      parsedSemanticInput.data,
      ctx,
      true,
      undefined,
      { prepareOnly: true, hostInternal, dispatchImmediately, reviewRunRpcCarrier, admittedInputSchema: semanticInputSchema,
        sessionAllowedToolInput: originalToolInput,
        workflowSessionScope: inheritedWorkflowSessionScope,
        onAutomationAdmission: admitted => { settlementContext = admitted; }, onEffectDispatch,
        ...preparationOptions,
        sameHome,
        ...(discussionPreparation.policy !== undefined && sameDiscussionAddress(parsedSemanticInput.data)
          && (ctx.actionCaller?.kind === 'session' ? normalizeId(ctx.actionCaller.sessionId)
            : ctx.surface === 'agent' ? normalizeId(ctx.defaultSessionId) : '') === originalPublisherSessionId
          ? { discussionPublicationPolicy: discussionPreparation.policy } : {}),
      },
    ));
    const observeResult = (result: ActionExecuteResult): void => {
      void observeTerminalAction(actionId, parsedSemanticInput.data, ctx, result, caller);
    };
    if (prepared.kind === 'settled') {
      const result = await (settlementContext.actionAutomationAdmission?.settle(prepared.result, settlementContext) ?? prepared.result);
      observeResult(result);
      return { ...prepared, result };
    }

    return {
      kind: 'ready',
      admission: prepared.admission,
      invocation: createOneShotInvocation(async () => {
        const result = await prepared.invocation.run();
        observeResult(result);
        return result;
      }),
    };
  };

  const prepareInvocation = async (
    actionId: ActionId,
    input: unknown,
    context?: ActionExecutorContext,
    hostInternal = false,
    dispatchImmediately = false,
    preparationOptions?: import('./executor/types.js').ActionPrepareOptions,
    inheritedWorkflowSessionScope?: CoreOptions['workflowSessionScope'],
    onEffectDispatch?: CoreOptions['onEffectDispatch'],
    sameHome?: ActionHomeEquivalence,
  ): Promise<PrivatePrepareResult> => {
    try {
      // Public Run aliases share semantic Review admission. The private child
      // still dispatches the retained Run without entering this projection.
      const reviewRun = !hostInternal && projectReviewNewRoundRunInvocationV1(actionId, input, context ?? {});
      const reviewRunRpcCarrier = reviewRun && context?.surface === 'rpc' ? true : undefined;
      const prepared = await prepareInvocationCore(reviewRun ? reviewRun.actionId : actionId,
        reviewRun ? reviewRun.input : input, context, hostInternal, dispatchImmediately, preparationOptions,
        inheritedWorkflowSessionScope, onEffectDispatch, reviewRunRpcCarrier, sameHome);
      if (!reviewRunRpcCarrier) return prepared;

      // The registered RPC still returns the Execution Run Action envelope.
      const projectRpcResult = (result: ActionExecuteResult): ActionExecuteResult =>
        result.ok ? settleActionOutput(actionId, { ...result, result: { ok: true, result: result.result } }) : result;
      return prepared.kind === 'ready'
        ? { ...prepared, invocation: createOneShotInvocation(async () => projectRpcResult(await prepared.invocation.run())) }
        : { ...prepared, result: projectRpcResult(prepared.result) };
    } catch (error) {
      if (error instanceof ActionCatalogUnavailableError) {
        return settlePrepareResult(actionId, { ok: false, ...normalizeActionExecutorThrownError(error) });
      }
      // Preparation never enters the Run transport; only the ready invocation can do so.
      if (actionId !== 'execution.run.start') throw error;
      return settlePrepareResult(actionId, classifyExecutionRunStartFailure(
        { ok: false, ...normalizeActionExecutorThrownError(error) }, 'noRunCreated', error));
    }
  };

  const executeNewInvocation = async (
    actionId: ActionId,
    input: unknown,
    context?: ActionExecutorContext,
    hostInternal = false,
    inheritedWorkflowSessionScope?: CoreOptions['workflowSessionScope'],
    sameHome?: ActionHomeEquivalence,
  ): Promise<ActionExecuteResult> => {
    const reportEffectDispatch = context?.reportActionEffectDispatch;
    if (context && reportEffectDispatch) {
      // Observe this invocation only. Nested execution receives no reporting port.
      const { reportActionEffectDispatch: _report, ...invocationContext } = context;
      context = invocationContext;
      if (!context.operationAcceptance) reportEffectDispatch(false);
    }
    const onEffectDispatch = reportEffectDispatch && (() => reportEffectDispatch(true));
    const reviewedChild = readHostReviewedChildOperationV1(context, actionId, input);
    if (hostInternal && actionId === ACTION_INVOKE_ACTION_ID_V1 && deps.routeHostChildAction) {
      onEffectDispatch?.();
      const routed = await deps.routeHostChildAction({ actionId, input, context: context! });
      if (routed) return settleActionOutput(actionId, routed, context?.actionRequestId ?? undefined);
    }
    if (actionId === ACTION_INVOKE_ACTION_ID_V1 && (context as UsageReadChildContext | undefined)?.[admittedUsageReadChild]) {
      // Scoped Usage collectors must route through Home. The receiving daemon
      // consumes the exact signed collector binding in credentialScopeFailure.
      return settleActionOutput(actionId, { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' }, context?.actionRequestId ?? undefined);
    }
    hostInternal ||= reviewedChild !== null;
    const prepared = await prepareInvocation(actionId, input, context, hostInternal, true, undefined,
      inheritedWorkflowSessionScope, onEffectDispatch, sameHome);
    if (hostInternal && prepared.kind === 'ready' && deps.routeHostChildAction
      && actionId !== ACTION_INVOKE_ACTION_ID_V1) {
      const spec = getActionSpec(actionId);
      const admitted = prepared.admission;
      if (resolveActionExecutionPlacementForInput(spec, admitted.input, admitted.context.actionCaller, admitted.context.surface ?? 'ui') === 'machine') {
        onEffectDispatch?.();
        const routed = await deps.routeHostChildAction({ actionId, input: admitted.input, context: admitted.context });
        if (routed) {
          const output = settleActionOutput(actionId, routed, admitted.context.actionRequestId ?? undefined, 'answer');
          return await admitted.context.actionAutomationAdmission?.settle(output, admitted.context) ?? output;
        }
      }
    }
    if (prepared.kind === 'ready') onEffectDispatch?.();
    const result = prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
    // Admission may cancel before this read-only Action's observation arm runs.
    if (actionId === 'wait' && !result.ok && result.errorCode === 'cancelled') {
      const request = WaitActionInputV1Schema.safeParse(input);
      if (request.success) return settleActionOutput(actionId, { ok: true, result: {
        target: request.data.target, condition: request.data.condition, disposition: 'cancelled',
      } });
    }
    return result.ok ? result : projectActionExecuteFailure(result, context?.actionRequestId ?? undefined);
  };
  const executeInvocation = async (actionId: ActionId, input: unknown, context?: ActionExecutorContext,
    hostInternal = false, inheritedWorkflowSessionScope?: CoreOptions['workflowSessionScope'],
    sameHome?: ActionHomeEquivalence): Promise<ActionExecuteResult> => {
    const runActionOperation = context?.runActionOperation ?? deps.runActionOperation;
    if (actionId === DEPLOYMENT_TEARDOWN_ACTION_ID_V1 && runActionOperation && !context?.operationAcceptance) {
      const { reportActionEffectDispatch, ...operationContext } = context ?? {};
      reportActionEffectDispatch?.(true);
      return runActionOperation({ actionId, input, context: operationContext, resumeRetained: true,
        execute: () => executeNewInvocation(actionId, input, operationContext, hostInternal, inheritedWorkflowSessionScope, sameHome) });
    }
    return executeNewInvocation(actionId, input, context, hostInternal, inheritedWorkflowSessionScope, sameHome);
  };

  const prepare = async (actionId: ActionId, input: unknown, context?: ActionExecutorContext,
    options?: import('./executor/types.js').ActionPrepareOptions): Promise<ActionPrepareResult> => {
    const prepared = await prepareInvocation(actionId, input, context, false, false, options);
    if (prepared.kind !== 'ready' || !options?.reviewOnly) return prepared.kind === 'ready' ? { kind: 'ready', invocation: prepared.invocation } : prepared;
    const { admission } = prepared;
    // The person's own spoken request runs after a read-back, so its target is read now and is exactly what runs.
    const scm = isPresentUserHostInvocation(admission.context)
      ? await prepareScmApproval({ deps, spec: getActionSpec(admission.actionId), input: admission.input, context: admission.context }) : null;
    if (scm && 'ok' in scm) return { kind: 'settled', result: scm };
    return { kind: 'ready', invocation: prepared.invocation, operation: projectPreparedActionOperation(
      admission.actionId, scm ? scm.input : admission.input, admission.context, admission, options.retainSessionBirth, scm?.repository) };
  };
  const execute = (actionId: ActionId, input: unknown, context?: ActionExecutorContext) =>
    executeInvocation(actionId, input, context);

  const executeAdmittedClientAction = (actionId: ActionId, input: unknown, context: ActionExecutorContext): Promise<ActionExecuteResult> => {
    const spec = getActionSpec(actionId);
    const legacySupporter = isSupporterHomeActionIdV1(actionId);
    if (!legacySupporter
      && resolveActionExecutionPlacementForInput(spec, input, context.actionCaller, context.surface ?? 'ui') !== 'client') {
      return Promise.resolve(clientActionUnavailable(actionId));
    }
    const children = context.admittedHostReviewedChildren;
    const domainInput = legacySupporter ? withoutClientActionInput(input) : input;
    return executeCoreTerminal(actionId, domainInput, context, true, undefined,
      { actionId, input: domainInput, context, clientExecutionContinued: true,
        ...(children ? { hostReviewedChildren: children.plan, hostReviewedChildPolicies: children.policies,
          ...(children.reviewAdmitted ? { reviewAdmitted: true as const } : {}) } : {}) });
  };

  const requestRequesterAppSessionStart: ReturnType<typeof createActionExecutor>['requestRequesterAppSessionStart'] =
    async (rawInput, context) => {
      const actionId = SESSION_SPAWN_NEW_ACTION_ID_V1;
      const { runtimeAccountId: accountId, serverIdentityId, signal } = context;
      if (context.surface !== 'cli' || !isPresentUserHostInvocation(context) || !accountId || !serverIdentityId) {
        return { ok: false, errorCode: 'present_user_required', error: 'present_user_required', effectAttempted: false };
      }
      const parsed = SessionSpawnNewMachineActionInputV2Schema.safeParse(rawInput);
      const target = parsed.data?.executionTarget;
      if (!parsed.success || !target || target.serverId !== serverIdentityId || parsed.data.sessionPlacement?.kind !== 'machine') {
        return requesterAppSessionStartInvalidParameters;
      }
      const input = parsed.data;
      const draftRefusal = readRequesterAppSessionStartDraftRefusal(input);
      if (draftRefusal) return draftRefusal;
      if (!context.actionRequestId || !deps.machineAccessAction) {
        return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', effectAttempted: false };
      }
      const proposalContext: ActionExecutorContext = {
        surface: 'cli', authority: 'present_user', runtimeAccountId: accountId, serverId: context.serverId,
        serverIdentityId, actionRequestId: context.actionRequestId, requesterReviewRequired: true, signal,
      };
      const access = await deps.machineAccessAction({ actionId: 'machines.access.grants.list', context: proposalContext,
        input: { ...target, includeAccessClass: true }, signal });
      const failure = readActionFailureEnvelope(access);
      if (failure) return failure;
      const selected = MachineAccessGrantsListResultV1Reader.safeParse(access);
      if (!selected.success || 'kind' in selected.data || selected.data.machineId !== target.machineId
        || selected.data.access.accessState !== 'ready'
        || selected.data.access.custodian.accountId !== selected.data.custodian.accountId) {
        return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', effectAttempted: false };
      }
      const { custodian, access: { effectiveAccessClass, sessionStart } } = selected.data;
      if (sessionStart === undefined && custodian.accountId === accountId && effectiveAccessClass === 'full') {
        return { kind: 'own_direct' };
      }
      if (sessionStart !== 'scoped') {
        return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', effectAttempted: false };
      }
      const requesterCredentialDisclosure = { ...projectRequesterSessionCredentialDisclosure({ disposition: 'ordinary_requester',
        accountId, machineId: target.machineId, custodian, effectiveAccessClass }), fullSignIn: false, effectiveAccessClass };
      const children = sessionProjectFilesOpenChildrenV1(admitSessionSpawnNewTargetedAuthoringInputV2(input));
      const prepared = await prepareApprovalRequest({ deps, actionId, input, actionArgs: input, context: proposalContext,
        ...(children.length ? { hostReviewedChildren: { children } } : {}),
      });
      if (!prepared) return approvalContextUnavailable();
      if ('ok' in prepared) return prepared;
      const created = await createActionApprovalRequest({ actionId, input, actionArgs: prepared.actionArgs,
        preview: { ...readRecord(prepared.preview), requesterCredentialDisclosure }, context: proposalContext,
        approval: { flow: 'deferred', result: 'optional' }, sharedRequesterRequest: false, deciderRequirement: 'person' });
      if (!created.ok) return created;
      const recorded = buildActionExecuteResultFromRecordedApprovalExecution(created.request);
      if (recorded) return recorded;
      if (created.request.status === 'rejected' || created.request.status === 'canceled') {
        const errorCode = created.request.status === 'rejected' ? 'approval_rejected' : 'approval_canceled';
        return { ok: false, errorCode, error: errorCode, effectAttempted: false };
      }
      return { ok: true, result: { kind: 'approval_request_created', artifactId: created.artifactId, actionId } };
    };

  const requestApprovalForAdmittedInvocation: ReturnType<typeof createActionExecutor>['requestApprovalForAdmittedInvocation'] = async args => {
    const { actionId, input, context } = args;
    const created = await createActionApprovalRequest({ actionId, input, actionArgs: input, preview: null,
      context, approval: { flow: 'blocking', result: 'required' }, sharedRequesterRequest: isSharedRequesterActionV1(context),
      retainedInvocation: true });
    if (!created.ok) return created;
    const continued = await awaitBlockingApproval({ artifactId: created.artifactId, request: created.request, actionId, ctx: context, retainedInvocation: true });
    if (!('kind' in continued)) return continued;
    const executed = await executeApprovedActionForRequest({ artifactId: created.artifactId,
      request: continued.request, artifactServerId: normalizeId(context.serverId) || null,
      ctx: continued.context, retainedExecution: args.execute });
    return executed.ok ? executed.exec : executed;
  };

  const continueConfidentialApprovalRequest = createConfidentialApprovalContinuation({
    approvalsGet: deps.approvalsGet,
    approvalsUpdate: deps.approvalsUpdate,
    // As in execute: a requester's decision for this Ask stands in for Settings this computer can't read.
    isActionEnabled: (actionId, context) => resolveAvailabilityForContext(getActionSpec(actionId), context, false, undefined,
      readExternalActionRequesterPolicy(actionId, context) ? () => null : readHostActionsSettings)?.available ?? false,
    declaredInputPaths: (actionId, input) => readConfidentialActionInputPaths(actionId, input, deps.listContributedActionDefinitions, { includeInactive: true }),
    isOriginCurrent: (request, signal, replayArtifactId) => isApprovalExecutionOriginCurrentForRequest({ request, ...(signal ? { signal } : {}), ...(replayArtifactId ? { replayArtifactId } : {}) }),
    approveAutomaticChecks: approveApprovalAutomaticChecks,
    executeApproved: executeApprovedActionForRequest,
  });

  return {
    prepare,
    execute,
    executeAdmittedClientAction,
    requestApprovalForAdmittedInvocation,
    requestRequesterAppSessionStart,
    async admitContributedSessionReadSet(declaration, input, context) {
      const failure = credentialScopeFailure(ACTION_INVOKE_ACTION_ID_V1, context, input, true);
      return failure ?? admitContributedSessionReadSet(declaration, input, context);
    },
    readApprovalScope: (actionId, input, context) => readActionApprovalScopeAdmissionV1({ actionId, spec: getActionSpec(actionId),
      input, context, deps, phase: 'prepare', isSameHome: (left, right) => isSameHome(left, right, context) }),
    continueConfidentialApprovalRequest,
    replayApprovedApprovalRequest,
  };
}

/** Home owns reservation; eager start is an Action-only choice. */
function stripDiscussionInviteStartChoice(input: z.infer<typeof DiscussionInviteInputV1Schema>) {
  if (!('startNow' in input) && !('placementFallback' in input)) return input;
  const { startNow: _startNow, placementFallback: _placementFallback, ...reservation } = input;
  return reservation;
}
