import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { requesterCheckoutUnavailable } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { carriesNonLocalRequesterAuthority, readAdmittedActionRequesterAccountId, withoutSessionOwnerReceipt } from '@/daemon/lifecycle/requesterWorkAttribution';
import { realpath } from 'node:fs/promises';
import { GUEST_WORKFLOW_FILE_SAVE_ERROR_V1, isUnapprovedWorkForAnotherPersonV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { readHostedArtifactPublicationSessionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { resolveConfinedArtifactRunDirectory, type ArtifactWorkspaceCaller, type ResolveWorkspacePublishCaller } from './publishArtifactFromWorkspaceFile';
import type { PrepareSessionSpawnTarget } from '@/session/creation/prepareSessionSpawnTarget';
import { readAcceptedSealedReviewWorkflow } from '@/daemon/sessionEncryption/acceptedWorkflowRunAuthorization';
import { deriveAdmittedDetachedReviewIdV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { readHostReviewedChildRootV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { readRequesterReviewKey } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readActiveMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { createConnectedServiceCredentialApi } from '@/api/client/connectedServiceCredentialApi';
import { refuseDeploymentArtifactRead } from '@/deployments/deploymentFailure';
import { createCliActionAutomationPortV1 } from '@/api/actionAutomations';
import { projectSessionParentApprovalV1, resolveSessionApprovalProfileReferenceV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { readInitiatingActionCallerV1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { readHeldSessionApprovalConsents } from '@/settings/profiles/sessionApprovalConsentsCatalog';
import { loadSessionApprovalConsentsV1 } from '@happier-dev/protocol/actions/sessionApprovalConsentsV1';
import { readSessionActionConsentOnce, readSessionActionProfileOnce } from './approvals/sessionActionConsentRead';
import { createCliPrivateLabelActionOpener } from '@/api/privateLabels';
import { ActionExecuteFailureSchema, createActionExecuteFailureError, createActionRefusalDetailsV1, isActionExecuteFailure, parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { apiTokenEncryptionAccessRequired } from '@/auth/apiTokenDeploymentCustody';
import { EXECUTION_RUN_ENSURE_ACTION_ID_V1, PROJECT_SOURCE_MOVE_TO_TEAM_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readControllerDeploymentWorkflowCaller } from './controllerDeploymentDispatch';
import { readAuthTokenProvenance } from '@happier-dev/protocol/auth/authToken';
import { projectExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { requireExternalActionHeaders, createExternalActionHeaderRefusalError } from '@/api/externalActionHeaderRefusal';
import { projectDeploymentException, projectDeploymentFailure } from '@/deployments/deploymentFailure';
import { openDeploymentReceiptForHost } from '@/deployments/readReceiptForHost';
import { isReadOnlyWorkspaceShellCommand } from '@/agent/permissions/workspaceWritePolicy';
import { createCliWorkspaceSyncActionDeps } from './cliActionDeps/workspaceSync';
import { createDeploymentArtifactHeaderReader } from '@/deployments/readArtifactHeadersForHost';
import { prepareDeploymentTargetEnablementRetention } from '@/deployments/targetEnablementRetention';
import { buildUnavailableSessionInputTargetFailureV1, SessionInputCausalPermissionAuthorityV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { isOwnHomeMcpSessionSendV1, resolveSessionInputTargetMachineId } from '@/session/services/sessionInputAdmissionIdentity';
import { createCliOccurrenceAction } from './cliActionDeps/occurrences';
import { createPrepareDeployment } from '@/workspaces/prepareDeployment';
import { resolveAdmittedRepositoryWorkspace } from '@/workspaces/admittedRepositoryWorkspace';
import { createMachineUpdatesRolloutActionDeps } from '@/machines/setup/composeMachineUpdates';
import { createCombinedMachineSetupActionDeps, createMachineSetupApplyDispatcher } from '@/machines/setup/composeMachineSetup';
import { isProvenLimitedTokenReview, isProvenLimitedWorkflowRunRead, isProvenStartOfSavedWorkflow, readRequesterAccountEncryptionMaterialSnapshot, readRequesterDeploymentArtifactStore, requireSignedRequesterAccountContentCredentials } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } from '@happier-dev/protocol/reports/reportDigestActionV1';
import { SESSION_SPAWN_MACHINE_SETUP_CHILDREN_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { ACTION_INVOKE_ACTION_ID_V1, ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, REVIEW_APPLY_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, isReviewTryItComparisonActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec, resolveActionExecutionPlacementForInput } from '@happier-dev/protocol/actions/actionSpecs';
import { importBrowserProfileCookiesV1 } from '@happier-dev/protocol/browser/profile/v1';
import { importCliSavedSecretPasskeysForOperation } from './cliActionDeps/browserProfileLogins';
import { createCliSessionActionTransport } from '@/session/transport/cliActionTransport';
import { createCliAgentStartContext } from './cliActionDeps/agentStart';
import { createCliSessionStatusActionDeps } from '@/session/services/cliStatusActionDeps';
import { createCliSessionHandoffActionDeps } from '@/session/handoff/cliActionDeps';
import { SESSION_WORKSPACE_RETURN_PREPARE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionWorkspaceReturnActionIdsV1';
import type { SessionWorkspaceReturnInputV1 } from '@happier-dev/protocol/actions/specs/session/projectFilesReturn';
import { readActionPrincipalAccountId } from './actionPrincipalAccount';
import { WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { WorkflowTriggerRunNowRequestV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { readWorkflowOperationProblemCopyV1 } from '@happier-dev/protocol/workflows/workflowCopyV1';
import { readScmAccountScope, runWithScmAccountScope } from '@/scm/accountScope';
import { createCliSessionLifecycleActionDeps } from '@/session/actions/lifecycle/cliActionDeps';
import { createCliAgentCatalogActionDeps } from './cliActionDeps/agentCatalog';
import { createCliSessionModelActionDeps } from '@/session/services/cliModelActionDeps';
import { createCliApprovalActionDeps } from './approvals/cliActionDeps';
import { createCliLaunchProfilesActionDeps } from './cliActionDeps/launchProfiles';
import { createCliMetadataActionDeps } from '@/session/services/cliMetadataActionDeps';
import { createCliTasksActionDeps } from './cliActionDeps/tasks';
import { createCliPendingActionDeps } from '@/session/services/cliPendingActionDeps';
import { createCliLocalServiceActionDeps } from './cliActionDeps/localServices';
import { createCliSimulatorRuntimeActionExecute } from './cliActionDeps/simulator';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { MANAGED_SESSION_HOOKS_ACTION_ID_V1, SESSION_SUBAGENTS_CONTROL_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { ProjectServiceRelocateInputV1Schema } from '@happier-dev/protocol/workspaces/projectServiceRelocationV1';
import { createCliControlActionDeps } from '@/session/services/cliControlActionDeps';
import { createCliPluginAdministrationActionDeps } from './cliActionDeps/pluginAdministration';
import { createCliPluginCollectionSharingActionDeps } from './cliActionDeps/pluginCollectionSharing';
import { createCliManagedMachineReferences, createCliMachineRebootReferenceReader } from './cliActionDeps/machineReferences';
import { createCliSessionCatalogActionDeps } from '@/session/catalogControls/cliActionDeps';
import { createCliPromptsActionDeps } from './cliActionDeps/prompts';
import { createCliUsageLimitRecoveryActionDeps } from '@/session/usageLimitRecoveryControls/cliActionDeps';
import { createCliRolesActionDeps } from './cliActionDeps/roles';
import { RoleActionRefusalV1, type RawRoleSettingsMutationV1 } from '@happier-dev/protocol/prompts/roles/accountRoleActions';
import { createCliAdmittedProjectRowsReader, resolveSignedChildEffectActionId } from './cliActionDeps/projectAdmission';
import { createCliWidgetActionDeps } from './cliActionDeps/widgets';
import { createCliWidgetDefinitionActionDepsV1 } from './widgetDefinitionActionDeps';
import { createCliExecutionRunActionDeps } from './cliActionDeps/executionRuns';
import { createCliMachineResourceActionDeps } from './cliActionDeps/machineResources';
import { createCliProjectActionDeps } from './cliActionDeps/projects';
import { createCliProjectSessionDefaultsActionDeps } from './cliActionDeps/projectSessionDefaults';
import { createCliPermissionActionDeps } from '@/session/services/cliPermissionActionDeps';
import { createCliProjectAdmission } from './cliActionDeps/projectAdmission';
import { createCliMachineActionDeps } from './cliActionDeps/machine';
import { createCliSettingsActionDeps } from './cliActionDeps/settings';
import { createCliMessageActionDeps } from '@/session/services/cliMessageActionDeps';
import { UserMessageSchema } from '@/api/types';
import { APPROVAL_RESULT_LOCAL_ID_PREFIX } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalDecisionResult, buildApprovalSessionResultMessage } from '@happier-dev/protocol/actions/executor/approvalResults';
import { createCliArtifactsActionDeps } from './cliActionDeps/artifacts';
import { createCliCloudSocialPostAction } from './cliActionDeps/cloudSocialPosts';
import { createCliBotTemplateActionDeps } from './cliActionDeps/botTemplates';
import { createCliMachineInventoryActionDeps } from './cliActionDeps/machineInventory';
import { createCliWorkflowRunStorage } from './workflowRunStorage';
import { createCliWorkflowFamily, type CliWorkflowFamily, type CliWorkflowFamilyHost } from './workflowFamily';
import { createCliReviewSessionSetupReader } from './cliActionDeps/reviewSessionSetup';
import { exchangeAfterHomeReconnect } from '@/api/client/retryHomeOperation';
import { createAdmittedWorkRequestHeaders, readRequesterAccountActionContext, readRequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { hasStoredSessionCredentialProvenance } from '@/persistence';
import { createCliAwarenessActionDeps } from './cliActionDeps/awareness';
import { createCliFilesystemActionDeps } from './cliActionDeps/filesystem';
import { createCliTranscriptActionDeps } from './cliActionDeps/transcript';
import { createCliGoalActionDeps } from '@/session/goalControls/cliActionDeps';
import type { CliActionDepsParams, CliActionExactHomeTarget } from './cliActionDeps/types';
export type { ResumeInactiveSessionWhenUsageLimitReady, ScheduleInactiveSessionUsageLimitRecoveryCheck, CancelInactiveSessionUsageLimitRecoveryCheck, ReadInactiveSessionUsageLimitRecovery, CancelConnectedServiceRuntimeAuthRecovery, RetryTemporaryThrottleNow, SessionSpawnDirectTargetTransport, SessionActionRpcTransport, MachineActionDirectTargetTransport, MachineServiceActionDirectTargetInvocation, CliActionExactHomeTarget } from './cliActionDeps/types';
import { createSessionBoundScmAction } from '@/scm/actions/sessionBoundAction';
import { createCliMemoryActionDeps } from './cliActionDeps/memory';
import { createCliMachineActionTransport } from './cliActionDeps/machineTransport';
import { createCliPetImportPrepare } from './cliActionDeps/pets';
import type { isOriginalSessionInputAccountActionCustody } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import type { getServerProfile } from '@/server/serverProfiles';
import type { SessionModelSelectionV1, SessionCreationDirectoryApprovalV1, AgentExecutionTargetV1, SessionInputAdmissionResultV1 } from '@happier-dev/protocol';
import { AcpConfigOptionOverridesV1Schema } from '@happier-dev/protocol/sessions/metadata/overrides';
import { AccountSettingMutationV1Schema } from '@happier-dev/protocol/account/settings/accountSettingMutationV1';
import { RuntimeDescriptorV1Schema } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { SessionModelSelectionResolutionError, resolveSessionModelSelectionInputRefV1 } from '@happier-dev/protocol/providers/model-selection';
import { normalizeSpawnSessionNonceResolution } from '@happier-dev/protocol/sessions/spawnSessionNonce';
import { mergeSpawnConfigOptionAliases } from '@happier-dev/protocol/actions/sessionSpawnConfigOptions';
import { resolveActionBackendTargetSelection } from '@happier-dev/protocol/actions/resolveActionBackendTargetSelection';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import type { AGENT_IDS, DEFAULT_AGENT_ID, resolvePermissionIntentFromSessionMetadata, resolveCanonicalAgentIdFromFlavor, AgentId } from '@happier-dev/agents';
import type { resolveCurrentAccountMachineTarget } from '@/api/machine/resolveCurrentAccountMachineTarget';
import type { fetchSessionsQueryPage } from '@/session/transport/http/sessionsHttp';
import { deriveSettingsSecretsReadKeysForCredentials } from '@/settings/secrets/settingsSecretsKey';
import { createCliNotificationActionDeps } from './cliActionDeps/notifications';
import { createCliReportBoardDigestAction } from '@/daemon/workflows/createReportBoardDigestAction';
import { createCliSubagentActionDeps } from './cliActionDeps/subagents';
export { projectSessionInitialAccessEnvelopeHostErrorResult } from './cliActionDeps/sessionSpawnErrors';

import { setModelFavoriteV1 } from '@happier-dev/protocol/providers/modelFavoritesV1';
import type { updateAccountSettingsV2OnceAgainstLatest } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { MachineDeploymentReferencesPageV1Schema } from '@happier-dev/protocol/machines/machineReferenceCensusV1';


import { ActionOperationAcceptedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { resolveProjectContextSourceV1 } from '@happier-dev/protocol/projects/projectListProjectionV1';

import type { isServerProfileHomeIdentity } from '@/server/serverProfiles';

import { areServerProfileIdentifiersEquivalent } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';
import type { readCliMemoryInheritedContext, readCliMemoryScopeContext } from './readCliMemoryInheritedContext';
import { DeploymentApprovalEnvironmentResultV1Schema, VERSION_DRAFT_SOURCE_PROJECTION_V1 } from '@happier-dev/protocol/deployments/deploymentApprovalScopeV1';
import { createDeploymentEnvironmentContentArtifactIdV1 } from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';
import { nameArtifactProjectSourceV1 } from '@happier-dev/protocol/artifacts/artifactProjectSourceV1';
import { DeploymentVersionDraftV1Schema, type DeploymentVersionDraftV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { DEPLOYMENT_VERSION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import axios from '@/api/client/credentialAxios';
import { DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1, DEPLOYMENT_CANCEL_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1, DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, DeploymentTargetCheckResultV1Schema, DeploymentTargetLinksListResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createCliProjectSourceActionDeps } from './projectSourceActionDeps';
import type { ItemSharesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { createCliDeploymentActionDeps } from '@/deployments/createCliDeploymentActionDeps';
import { hasDeploymentArtifactContentV1, readDeploymentArtifactContentV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import { readDeploymentHealthCurrentPlacementFailure } from '@/deployments/healthChecks/currentHealthPlacement';
import { canRecordDeploymentStopWithoutControllerV1, DeploymentActionInputSchemasV1, DeploymentActionOutputSchemasV1, DeploymentEnvironmentGetResultV1Schema, DeploymentReceiptGetResultV1Schema, isDeploymentEnvironmentPlacementActionV1, resolveDeploymentEnvironmentExecutionMachineIdV1, resolveDeploymentEnvironmentExecutionPlacementV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { requesterDeploymentHomeStop, type RequesterDeploymentPlacementContext } from '@/deployments/resolveRequesterDeploymentMachine';
import { DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1, DEPLOYMENT_HEALTH_CURRENT_ACTION_ID_V1, DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1, isDeploymentObservationReadActionIdV1, isDeploymentTargetLinkActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentEnvironmentTelemetrySetSuccessV1Schema, withDeploymentHostedEventsV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { DeploymentBackupActionResultSchemasV1, type DeploymentBackupActionResultV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { DeploymentBackupRestoreResultV1Schema } from '@happier-dev/protocol/deployments/deploymentBackupRestoreV1';
import { ProjectReadinessReadResultV1Schema } from '@happier-dev/protocol/projects/readinessV1';
import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, type DeploymentBackupActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentEnvironmentCreateIntentInputV1Schema, resolveDeploymentPreviewExecutionMachineIdV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { resolveExternalActionMachineTarget } from '@/daemon/externalActions/reconcileExternalActionTarget';
import type { withCliPromptLibraryArtifactReader } from '@/agent/prompts/library/resolveCliPromptStackSystemAppendBlocks';
import { createHomeHubArtifactPortV1 } from '@happier-dev/protocol/home/homeHubArtifactV1';
import { HomeHubMutationErrorV1, projectHomeHubDefaultUsageBasisV1 } from '@happier-dev/protocol/home/homeHubLayoutV1';
import { createCliConnectedServiceAction } from './connectedServiceActionDeps';
import { createCliSessionCapabilitiesActionDeps } from './cliActionDeps/createCliSessionCapabilitiesActionDeps';
import { createHash, randomBytes, randomUUID } from 'node:crypto';





import type { SessionPullRequestBindingInputV1 } from '@happier-dev/channels-protocol/v1';
import { DeploymentTemplateInstantiateResultV1Schema } from '@happier-dev/protocol/deployments/deploymentTemplateInstantiationV1';
import { resolveDeploymentTemplateExecutionMachineIdV1 } from '@happier-dev/protocol/deployments/deploymentTemplateInstantiationV1';
import { isManagedWorkspaceRefV2, type MachineWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { admitDeploymentRepositoryCaptureWorkspaceV1, DeploymentMoveToRepositoryResultV1Schema, resolveDeploymentMoveToRepositoryExecutionMachineIdV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';




import { createWorkBoardArtifactPortV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { readSessionManagerSessionIdV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import type { SessionFollowSourceKeyPreparationResultV1, SpawnConfigOptionValue, ActionExecutorDeps, ActionExecutorContext, PersistedBackendTargetRefV2 } from '@happier-dev/protocol';





import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';









import type { resolveAgentIdFromSessionMetadata, isBundledAgentId } from '@happier-dev/agents';
import { configuration } from '@/configuration';
import { getOrganizationPolicySessionDefaults } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { loadManagedSessionDefaultsContextV1 } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
import { projectStoredAccountLeveledSettingsV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { canReadPrivateSessionDefaults, createCliManagedSessionDefaultsContextLoader } from '@/session/creation/cliManagedSessionDefaultsContext';
import { normalizeServerHttpBaseUrl, resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';

import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { createAccountArtifactStore, createAcknowledgedAccountArtifactTransport, createCredentialedAccountArtifactStore, projectRequesterReviewArtifactKey,
  type ArtifactRequestAuthorizationHeaders } from '@/api/artifacts/accountArtifactStore';
import { createCliInboxReadAction } from './inboxActions';
import { createRoleSourceReader, type RoleSourceReader } from '@/session/roles/roleSources';
import { readRestrictedDeploymentTeamPickerV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { readAccountIdFromToken, decodeJwtPayload } from '@/cloud/decodeJwtPayload';
import { notEvaluatedActionAutomationPortV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import type { createSessionFollowSourceKeyPreparationAfterSet } from '@/agent/runtime/session/follow/createSessionFollowSourceKeyPreparationAfterSet';
import type { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { createDiscussionActionDeps } from '@/discussions/discussionActionDeps';
import { createSessionListActionDeps } from './sessionListActionDependency';
import type { PublicActionResultById } from '@happier-dev/protocol/actions/actionSpecs';
import { VOICE_CONVERSATION_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/voiceConversationActionIdsV1';
import { requiresManagedSessionWorkspace } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { readCliActionBoundSessionId } from './cliActionBoundSession';
import { createCliBoundSessionMetadataReader, resolveCliActionCallerSession } from './resolveCliActionCallerSession';
import { readSessionLegacyMetadata } from './cliActionDeps/sessionStateReaders';
import { acknowledgeSessionCrewUpdateV1, hasSessionCrewUpdateSourceV1, readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { readSessionWorkspaceWriteRoleSourceIdV1, readSessionWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { enrichCliActionApprovalContext } from './enrichCliActionApprovalContext';
import { dispatchOriginalAccountAction, readAdmittedBotTemplateParentActionIdV1,
  resolveExternalActionServerRequestHeaders } from '@/api/externalActionExecutionAuthorization';

import type { resolveSessionCreationAgentTarget } from '@/session/creation/resolveSessionCreationAgentTarget';


import type { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { openSessionMessageContent, readSessionOwnerLocality } from '@/session/transport/encryption/sessionEncryptionContext';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createReviewRecordPortV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { resolveBackendTargetFromSessionMetadata } from '@/session/backendTargets/resolveBackendTargetFromSessionMetadata';
import { createCliActionInventoryDeps } from './cliActionDeps/createCliActionInventoryDeps';

import { createAutomationConversationActionExecutor } from '@/plugins/runtime/automations/automationConversationActionExecutor';
import { createAutomationEventActionExecutor, type CommittedAutomationEventObservationV1 } from '@/plugins/runtime/automations/automationEventActionExecutor';






import type { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';




import { bindApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { createActionSettingsProvider, readBoundCliApprovalProfile, readInvocationApprovalProfile } from '@/settings/actionsSettingsProvider';
import {
  captureAccountSettingsBootstrapIncumbent,
  getActiveAccountSettingsSnapshotLifetimeToken,
  isActiveAccountSettingsSnapshotLifetimeCurrent,
  isFirstActiveAccountSettingsSnapshotPublication,
  readAccountRoleOverridesFromSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { readPreparedAccountRoleOverrides } from '@/session/roles/sessionRoleContext';
import type { prepareActiveAccountRoleOverrides } from '@/settings/prompts/hydratePromptLibraryCatalog';

import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { CREW_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/sessions/crews/crewActionIdsV1';
import { CrewActionOutputSchemasV1 } from '@happier-dev/protocol/sessions/crews/crewActionsV1';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { ActionOperationListV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import { ACTION_OPERATION_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/operations/actionIdsV1';
import { decodeDeploymentReceiptHistoryPageV1, DeploymentEnvironmentListResultV1Schema, hasDeploymentReceiptContentV1, type DeploymentReceiptHeaderV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentContentRecipientPortsV1, withDeploymentEnvironmentRecipientDeliveryV1 } from '@happier-dev/deployments';
import type { createCliReviewCommentActionExecutorFromCredentials } from '@/agent/reviews/comments/executor';
import type { createCliConnectionsActionDeps } from './cliActionDeps/connections';
import type { createCliSpawnActionDeps } from '@/session/creation/cliActionDeps';
import { readProjectDeploymentDefaultsForHost } from '@/deployments/readProjectDeploymentDefaultsForHost';

/** Private Session adapter receives IDs already resolved by Workflow/SCM admission. */
export type ResolvedSessionPullRequestBindingInputV1 = SessionPullRequestBindingInputV1 & Readonly<{ sessionId: string }>;

function notSupported(): never {
  throw new Error('action_not_supported_in_cli');
}

function normalizeStringValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function executionRunActionFailure(
  code: string,
  message?: string,
  details?: unknown,
): Readonly<{ ok: false; errorCode: string; error: string; details?: unknown }> {
  return {
    ok: false,
    errorCode: code,
    error: message ?? code,
    ...(details !== undefined ? { details } : {}),
  };
}

function readRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function isExecutionRunActionAbort(error: unknown, signal?: AbortSignal): boolean {
  return signal?.aborted === true || readRecord(error).name === 'AbortError';
}

function readStringRecord(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>);
  if (!entries.every(([, entryValue]) => typeof entryValue === 'string')) return undefined;
  return Object.fromEntries(entries) as Record<string, string>;
}

function readConfigOptionsRecord(value: unknown): Record<string, SpawnConfigOptionValue> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>);
  if (!entries.every(([, entryValue]) => (
    typeof entryValue === 'string'
    || typeof entryValue === 'number' && Number.isFinite(entryValue)
    || typeof entryValue === 'boolean'
    || entryValue === null
  ))) {
    return undefined;
  }
  return Object.fromEntries(entries) as Record<string, SpawnConfigOptionValue>;
}

export type CliActionDeps = ActionExecutorDeps & Required<Pick<ActionExecutorDeps, 'sessionSpawnNew' | 'sessionSendMessage' | 'sessionList' | 'daemonMemorySearch' | 'daemonMemoryEnsureUpToDate' | 'executionRunStart' | 'agentsModelsList' | 'sessionActivityGet' | 'executionRunList' | 'detachedExecutionRunSend' | 'executionRunWait' | 'executionRunGet' | 'sessionFork' | 'daemonMemoryGetWindow' | 'sessionOpen' | 'sessionRollback'>> & Readonly<{
  prepareSessionSpawnTarget: PrepareSessionSpawnTarget;
  prepareNativeGoalOwner: (signal?: AbortSignal) => Promise<void>;
  prepareSessionInitialAutomations: CliWorkflowFamily['prepareSessionInitialAutomations'];
  publishReturnedItem: ReturnType<typeof createCliArtifactsActionDeps>['publishReturnedItem'];
  recordArtifactReturn: ReturnType<typeof createCliArtifactsActionDeps>['recordArtifactReturn'];
}>;

export function projectCliAccountCallerContext(context: ActionExecutorContext, homeAccountId: string | null): ActionExecutorContext {
  const binding = context.externalActionExecutionAuthorization?.binding;
  const credential = context.externalActionCredential;
  const admittedPatAccountId = binding && 'credentialId' in binding && credential
    && binding.accountId === credential.accountId && binding.principalId === credential.principalId
    && binding.credentialId === credential.credentialId ? binding.accountId : null;
  const authorization = context.externalActionExecutionAuthorization;
  const admittedAccountId = binding && 'authentication' in binding
    && (authorization?.requesterAccountProjection?.accountId === binding.accountId
      || readRestrictedDeploymentTeamPickerV1(binding)
        && authorization?.requesterHttpProjection?.accountId === binding.accountId)
    ? binding.accountId : null;
  const accountId = admittedPatAccountId ?? admittedAccountId ?? homeAccountId;
  return { ...context, ...(accountId ? { runtimeAccountId: accountId } : {}) };
}

function readDeploymentBackupRelayControl(actionId: keyof typeof DeploymentBackupActionResultSchemasV1 | typeof DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, result: unknown) {
  const ask = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result);
  if (ask.success && ask.data.actionId === actionId) return ask.data;
  const operation = getActionSpec(actionId).operation ? ActionOperationAcceptedResultSchema.safeParse(result) : null;
  return operation?.success ? operation.data : null;
}

const withLazyDeploymentRecipientDelivery: typeof withDeploymentEnvironmentRecipientDeliveryV1 = (route, portsFor) => {
  let action: Promise<ReturnType<typeof withDeploymentEnvironmentRecipientDeliveryV1>> | undefined;
  return async (...args) => (await (action ??= import('@happier-dev/deployments')
    .then(({ withDeploymentEnvironmentRecipientDeliveryV1 }) => withDeploymentEnvironmentRecipientDeliveryV1(route, portsFor))))(...args);
};

export function createCliActionDeps(params: CliActionDepsParams,
  readEffectiveDeps?: () => ActionExecutorDeps,
): CliActionDeps {
  const { reviewSettlementHome } = params;
  const settingsCredentials = params.credentials ?? params.savedSecretOperationContext?.credentials;
  const roleAccountScopeKey = settingsCredentials ? runWithServerHttpBaseUrl(
    params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
    () => resolveAccountSettingsScopeKey(settingsCredentials),
  ) : null;
  const readRoleAccountIncumbent = !params.requesterProviderDescribe && roleAccountScopeKey
    ? captureAccountSettingsBootstrapIncumbent(roleAccountScopeKey) : undefined;
  const initialRoleAccountIncumbent = readRoleAccountIncumbent?.();
  const roleAccountLifetimeToken = initialRoleAccountIncumbent?.lifetimeToken;
  const roleSettingsProvider = params.actionsSettingsProvider ?? createActionSettingsProvider({
    scopeKey: roleAccountScopeKey, credentials: params.credentials });
  const profileSettingsProvider = params.requesterProviderDescribe
    || roleSettingsProvider.getApprovalProfiles || roleSettingsProvider.readApprovalProfile
    ? roleSettingsProvider : createActionSettingsProvider({ scopeKey: roleAccountScopeKey, credentials: params.credentials });
  const workflowApprovalProfiles = params.credentials?.heldWorkflowRun?.birth.approvalProfiles
    ?.map(profile => ({ id: profile.id, profile }));
  const readColdApprovalProfile = !params.requesterProviderDescribe && !profileSettingsProvider.readApprovalProfile && params.credentials
    ? createActionSettingsProvider({ scopeKey: roleAccountScopeKey, credentials: params.credentials }).readApprovalProfile
    : undefined;
  const readAccountRoleOverrides = () => {
    if (params.savedSecretOperationContext) {
      const snapshot = params.savedSecretOperationContext.readSnapshot();
      return snapshot ? readAccountRoleOverridesFromSnapshot(snapshot)
        : { status: 'unavailable' as const, reason: 'scope-retired' as const };
    }
    return roleSettingsProvider.getAccountRoleOverrides?.()
      ?? { status: 'unavailable' as const, reason: 'source-unavailable' };
  };
  const prepareAccountRoleOverrides = async (signal?: AbortSignal): Promise<void> => {
    const sessionRoles = params.getSessionRoleContext?.();
    if (sessionRoles) { await sessionRoles.prepare(signal, true); return; }
    const credentials = params.credentials;
    if (!credentials || !roleAccountScopeKey || roleAccountLifetimeToken === undefined) return;
    const { prepareActiveAccountRoleOverrides } = await import("@/settings/prompts/hydratePromptLibraryCatalog");
    const prepare = () => prepareActiveAccountRoleOverrides({ credentials,
      scopeKey: roleAccountScopeKey, lifetimeToken: roleAccountLifetimeToken, signal,
      operationContext: params.savedSecretOperationContext });
    const prepared = await (params.serverHttpBaseUrl ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, prepare) : prepare());
    if (prepared.status === 'unavailable' && prepared.reason === 'scope-retired') {
      throw Object.assign(new RoleActionRefusalV1('account_role_overrides_unavailable', { reason: 'scope-retired' }), {
        reason: 'scope-retired',
      });
    }
  };
  const readReadyAccountRoleOverrides = (signal?: AbortSignal) => params.getSessionRoleContext?.().readAccountOverrides(signal)
    ?? readPreparedAccountRoleOverrides({ read: readAccountRoleOverrides, prepare: prepareAccountRoleOverrides }, signal);
  // Re-formed once so the proven pair travels to every Home-bound owner
  // together; the two params fields decorrelate as soon as they are spread apart.
  const exactHome: CliActionExactHomeTarget =
    params.serverId !== undefined && params.serverHttpBaseUrl !== undefined
      ? { serverId: params.serverId, serverHttpBaseUrl: params.serverHttpBaseUrl }
      : {};
  // Without its person's sign-in a Session still reads and answers where it takes part, through its own connection.
  const signedSession = params.credentials ? undefined : params.readSignedSession?.();
  const discussionCredentials = params.credentials ?? (signedSession ? { token: signedSession.token, encryption: null } : null);
  const readServerFeaturesSnapshot = async (): Promise<CliServerFeaturesSnapshot | undefined> =>
    await params.resolveServerFeaturesSnapshot?.();
  const projectHomeId = params.serverId ?? configuration.activeServerId;
  const actionHomeId = params.serverIdentityId ?? projectHomeId;
  const localMachineId = params.runtimeActionMachineId ?? params.machineActionDirectTargetTransport?.machineId
    ?? params.sessionSpawnDirectTargetTransport?.machineId;
  const { resolveProjectHomeIdentity, projectHomeAdmission, projectAccountAdmission, admitProjectRows, withProjectHome, projectRowsAuthority, assertProjectRequesterCurrent, assertProjectRequesterCustodyCurrent, readProjectRows, readProjectRequesterArtifact } = createCliProjectAdmission(params, { projectHomeId, actionHomeId, executionRunActionFailure });

  const isSameActionHomeId = (serverId: string) => areServerProfileIdentifiersEquivalent(actionHomeId, serverId, identifier =>
    identifier === projectHomeId || identifier === params.serverIdentityId ? params.serverIdentityId : undefined);
  const resolveServerRequestHeaders = (
    context: ActionExecutorContext | undefined,
    effectActionId: string,
    request: Readonly<{ method: string; path: string; body?: unknown }>,
  ): Readonly<Record<string, string>> => {
    const resolved = resolveExternalActionServerRequestHeaders({
      context,
      effectActionId,
      method: request.method,
      path: request.path,
      ...(request.body === undefined ? {} : { body: request.body }),
      daemonToken: params.token,
      serverIdentityId: params.serverIdentityId,
      ...(params.externalActionMachineRequestPrivateKey
        ? { privateKey: params.externalActionMachineRequestPrivateKey }
        : {}),
      ...(params.externalActionMachineInstallationId
        ? { installationId: params.externalActionMachineInstallationId }
        : {}),
    });
    return requireExternalActionHeaders(resolved);
  };
  const admitAccountStorage = async (serverId: string, context: ActionExecutorContext) => {
    const denied = await projectHomeAdmission(serverId, context);
    if (denied) return denied;
    if (context.externalActionExecutionAuthorization) {
      const http = context.externalActionExecutionAuthorization.requesterHttpProjection;
      if (http && (http.accountId !== context.externalActionExecutionAuthorization.binding.accountId
        || http.serverId !== projectHomeId || http.serverHttpBaseUrl.replace(/\/+$/, '') !== todoHomeBaseUrl.replace(/\/+$/, '')
        || !await http.isCurrent())) return executionRunActionFailure('project_requester_authority_unavailable');
      return null;
    }
    const accountDenied = await projectAccountAdmission(serverId, context);
    if (accountDenied) return accountDenied;
    if (params.token !== params.credentials?.token) return executionRunActionFailure('not_authenticated');
    if (!params.serverId && configuration.activeServerId !== projectHomeId) return executionRunActionFailure('server_scope_mismatch');
    return null;
  };
  const resolveAccountStorageHeaders = async (context: ActionExecutorContext, effectActionId: string,
    request: Readonly<{ method: string; path: string; body?: unknown }>) => {
    const projection = context.externalActionExecutionAuthorization?.requesterHttpProjection;
    if (!projection) return resolveServerRequestHeaders(context, effectActionId, request);
    return projection.createRequestHeaders({ ...request, effectActionId, ...(context.signal ? { signal: context.signal } : {}) });
  };
  const requireAccountStorageHeaders = async (...args: Parameters<typeof resolveAccountStorageHeaders>) => {
    const headers = await resolveAccountStorageHeaders(...args);
    if (headers === null) throw createActionExecuteFailureError(executionRunActionFailure('action_forbidden'));
    return headers;
  };
  const prepareSourceKeyAfterCommit = async (input: Readonly<{
    effectActionId: 'session.manager.set' | 'session.spawn_new';
    sourceSessionId: string;
    destinationSessionId: string;
    context?: ActionExecutorContext;
    signal?: AbortSignal;
  }>): Promise<SessionFollowSourceKeyPreparationResultV1> => {
    if (!params.credentials) return { kind: 'waiting', reason: 'runner_unreachable', cause: 'credentials_unavailable' };
    if (!input.context) return { kind: 'waiting', reason: 'runner_unreachable', cause: 'action_context_unavailable' };
    try {
      const { createSessionFollowSourceKeyPreparationAfterSet } = await import("@/agent/runtime/session/follow/createSessionFollowSourceKeyPreparationAfterSet");
      return await createSessionFollowSourceKeyPreparationAfterSet({
        credentials: params.credentials,
        effectActionId: input.effectActionId,
        ...(params.serverHttpBaseUrl ? { serverHttpBaseUrl: params.serverHttpBaseUrl } : {}),
        ...(params.serverIdentityId ? { serverIdentityId: params.serverIdentityId } : {}),
        ...(params.resolveServerFeaturesSnapshot ? { resolveServerFeaturesSnapshot: params.resolveServerFeaturesSnapshot } : {}),
        ...(params.externalActionMachineRequestPrivateKey ? { externalActionMachineRequestPrivateKey: params.externalActionMachineRequestPrivateKey } : {}),
        ...(params.externalActionMachineInstallationId ? { externalActionMachineInstallationId: params.externalActionMachineInstallationId } : {}),
      })({ sourceSessionId: input.sourceSessionId, destinationSessionId: input.destinationSessionId,
        context: input.context, ...(input.signal ? { signal: input.signal } : {}) });
    } catch {
      return { kind: 'waiting', reason: 'runner_unreachable', cause: 'preparation_exception' };
    }
  };
  const homeCredentials = params.credentials;
  const roleArtifactStore = homeCredentials
    ? createCredentialedAccountArtifactStore(homeCredentials, {
      ...(params.serverIdentityId ? { serverIdentityId: params.serverIdentityId } : {}),
      ...(params.resolveServerFeaturesSnapshot ? { resolveServerFeaturesSnapshot: params.resolveServerFeaturesSnapshot } : {}),
      ...(params.admittedAccountEncryptionMode !== undefined
        ? { getAccountEncryptionMode: async () => params.admittedAccountEncryptionMode! } : {}),
    })
    : undefined;
  const homeAccountId = homeCredentials ? readAccountIdFromToken(homeCredentials.token) : null;
  // Widget surfaces are shared Home addresses, not this device's credential profile.
  const widgetHomeId = params.serverIdentityId ?? params.serverId ?? configuration.activeServerId;
  const accountCallerContext = (context: ActionExecutorContext): ActionExecutorContext =>
    projectCliAccountCallerContext(context, homeAccountId);
  const artifactCallerContext = (context: ActionExecutorContext): ActionExecutorContext => ({ ...accountCallerContext(context),
    ...(!context.defaultSessionId && params.sessionId ? { defaultSessionId: params.sessionId } : {}) });
  const todoHomeServerId = params.serverId ?? configuration.activeServerId;
  const todoHomeBaseUrl = params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
  const homeHubArtifactPort = roleArtifactStore && homeCredentials && homeAccountId ? createHomeHubArtifactPortV1(createAcknowledgedAccountArtifactTransport(roleArtifactStore), {
    accountId: homeAccountId, readWidgets: (signal, layout) => readHomeWidgets(signal, layout),
    readDefaultUsageBasis: async signal => {
      const { fetchAccountProfile } = await import('@/api/accountProfile');
      const { readCliUsageServiceCapabilities } = await import('@/usage/readCliUsageQuota');
      const { countConfirmedUsagePlans } = await import('@happier-dev/protocol/usage/resolveUsagePageAggregation');
      const profile = await fetchAccountProfile({ token: homeCredentials.token, projection: 'connected-accounts', signal });
      if (profile.id !== homeAccountId) throw new HomeHubMutationErrorV1('home_hub_account_mismatch');
      const accounts = profile.connectedAccountsV4;
      return projectHomeHubDefaultUsageBasisV1(countConfirmedUsagePlans(accounts, await readCliUsageServiceCapabilities(accounts)));
    },
  }) : null;
  const createRoleSettingsCustody = (operation: CliActionDepsParams['savedSecretOperationContext']) => {
    const credentials = operation?.credentials ?? params.credentials;
    const serverHttpBaseUrl = operation?.serverHttpBaseUrl ?? params.serverHttpBaseUrl;
    const readRawRoleSettings = credentials ? async (options?: Readonly<{ requireCurrentNetwork: boolean; signal?: AbortSignal }>) => {
      if (operation && !await operation.isCurrent(options?.signal)) {
        throw Object.assign(new Error('scope-retired'), { code: 'scope-retired' });
      }
      if (operation && !options?.requireCurrentNetwork) {
        const captured = operation.readSnapshot();
        if (!captured?.rawSettings || captured.source === 'none') {
          throw Object.assign(new Error('account_settings_content_unavailable'), { code: 'account_settings_content_unavailable' });
        }
        return captured.rawSettings;
      }
      const { bootstrapAccountSettingsContext } = await import("@/settings/accountSettings/bootstrapAccountSettingsContext");
      const load = () => bootstrapAccountSettingsContext({ credentials, mode: 'blocking', signal: options?.signal,
        ...(options?.requireCurrentNetwork ? { refresh: 'force', publication: 'invocation', honorAccountSettingsModeEnv: false } as const : {}) });
      const current = await (options?.requireCurrentNetwork && serverHttpBaseUrl ? runWithServerHttpBaseUrl(serverHttpBaseUrl, load) : load());
      if (!current.rawSettings || (options?.requireCurrentNetwork && current.source !== 'network')) {
        throw Object.assign(new Error('account_settings_content_unavailable'), { code: 'account_settings_content_unavailable' });
      }
      return current.rawSettings;
    } : undefined;
    const mutateRawAccountSettings: RawRoleSettingsMutationV1 | undefined = credentials ? async (mutate, signal) => {
      const shouldSubmit = () => operation
        ? operation.readSnapshot() !== null
        : roleAccountScopeKey !== null && roleAccountLifetimeToken !== undefined
          && isActiveAccountSettingsSnapshotLifetimeCurrent({ scopeKey: roleAccountScopeKey, lifetimeToken: roleAccountLifetimeToken });
      if (!(operation ? await operation.isCurrent(signal) : shouldSubmit())) {
        throw new RoleActionRefusalV1('scope-retired');
      }
      const { updateAccountSettingsV2OnceAgainstLatest } = await import('@/settings/accountSettings/updateAccountSettingsV2WithRetry');
      const update = () => updateAccountSettingsV2OnceAgainstLatest({ credentials, mutate, signal, shouldSubmit });
      const result = await (serverHttpBaseUrl ? runWithServerHttpBaseUrl(serverHttpBaseUrl, update) : update());
      if (result.status === 'applied' || result.status === 'unchanged' || result.status === 'satisfied') return;
      const code = result.status === 'conflict' ? 'currentness_conflict'
        : result.status === 'outcomeUnknown' ? 'outcome_unknown'
        : result.status === 'cancelled' ? 'cancelled'
        : result.status === 'unavailable' ? result.reason ?? 'account_settings_content_unavailable'
        : 'account_settings_content_unavailable';
      throw new RoleActionRefusalV1(code);
    } : undefined;
    return { readRawRoleSettings, mutateRawAccountSettings };
  };
  const roleSettingsCustody = createRoleSettingsCustody(params.savedSecretOperationContext);
  const { readRawRoleSettings, mutateRawAccountSettings } = roleSettingsCustody;
  const machineReferenceServerUrl = params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
  const managedMachineReferences = createCliManagedMachineReferences(params, { machineReferenceServerUrl, projectAccountAdmission, projectHomeId, roleArtifactStore });
  const machineRebootReferences = createCliMachineRebootReferenceReader(params, { machineReferenceServerUrl, projectAccountAdmission, projectHomeId });
  const sourceReader = params.readRoleSources ?? createRoleSourceReader({
    artifactStore: roleArtifactStore, readPluginRoles: params.readPluginRoles,
    accountId: params.credentials ? readAccountIdFromToken(params.credentials.token) ?? undefined : undefined,
    readRawAccountSettings: readRawRoleSettings,
  });
  const readRoleSources: RoleSourceReader = async (signal, options) => {
    const read = () => params.serverHttpBaseUrl
      ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, () => sourceReader(signal, options)) : sourceReader(signal, options);
    const sources = await read();
    signal?.throwIfAborted();
    if (params.savedSecretOperationContext && !await params.savedSecretOperationContext.isCurrent()) {
      throw new RoleActionRefusalV1('scope-retired');
    }
    return sources;
  };
  const callerSessionResolution = (context: ActionExecutorContext, readPause = false): Parameters<typeof resolveCliActionCallerSession>[0] => ({
    context, credentials: params.credentials, boundSessionId: params.sessionId, resolveTransportForSession, callSessionRpcForTransport,
    readHostedSessionMetadata: params.readHostedSessionMetadata,
    readBoundSession: async () => {
      const metadata = await readCurrentSessionMetadata(context.signal);
      const sessionId = params.sessionId;
      let botPausedAt: number | null | undefined;
      if (readPause && sessionId) {
        const { fetchSessionById } = await import('@/session/transport/http/sessionsHttp');
        const record = await (params.readRestrictedSessionDetail?.(context.signal)
          ?? fetchSessionById({ token: params.token, sessionId, reason: 'session-action',
            serverUrl: params.serverHttpBaseUrl, signal: context.signal,
            serverFeaturesSnapshot: await readServerFeaturesSnapshot() }));
        if (!record || record.id !== sessionId) return null;
        botPausedAt = record.botPausedAt;
      }
      const { resolveBackendTargetFromSessionMetadata } = await import("@/session/backendTargets/resolveBackendTargetFromSessionMetadata");
      return { metadata, workDepth: params.getCurrentSessionWorkDepth?.() ?? params.rawSession?.workDepth,
        botPausedAt,
        backendTarget: params.getCurrentSessionBackendTarget?.() ?? resolveBackendTargetFromSessionMetadata(metadata),
        machineId: await resolveCurrentSessionValue('machineId', context.signal), directory: await resolveCurrentSessionValue('path', context.signal) };
    },
  });
  const resolveActionCallerSession = async (context: ActionExecutorContext, readPause?: boolean) => await resolveCliActionCallerSession(callerSessionResolution(context, readPause));
  async function attributeAgentPageEditorDraft(
    draft: NonNullable<import('@happier-dev/protocol/deployments/deploymentVersionsV1').DeploymentVersionSaveActionInputV1['draft']>,
    context: ActionExecutorContext,
  ) {
    const caller = context.actionCaller;
    const source = readRecord(context.sessionInputSource);
    const turnId = normalizeStringValue(source.sourceTurnId);
    if (!draft.pageEditor || caller?.kind !== 'session' || source.sourceSessionId !== caller.sessionId || !turnId) return null;
    const session = await resolveActionCallerSession(context);
    if (!session) return null;
    const { resolveAgentIdFromSessionMetadata } = await import('@happier-dev/agents');
    const agentId = session.backendTarget?.kind === 'backend' && session.backendTarget.sourceKind === 'built_in'
      ? session.backendTarget.backendId : resolveAgentIdFromSessionMetadata(session.metadata);
    if (!agentId) return null;
    const by = { kind: 'agent' as const, sessionId: caller.sessionId, agentId, turnId };
    return { ...draft, pageEditor: { ...draft.pageEditor, versions: draft.pageEditor.versions.map(version => ({
      ...version, entries: version.entries.map(entry => ({ ...entry, by: entry.by ?? by })),
    })) } };
  }
  const resolveAgentStartContext = createCliAgentStartContext(params, { prepareAccountRoleOverrides, readReadyAccountRoleOverrides, readRoleSources, resolveActionCallerSession,
    readWorkflowActionStartContext: context => readWorkflowActionStartContext(context) }, () => readEffectiveDeps?.() ?? actionDeps);
  const approvalsStore = params.decisionApprovalStore ?? (params.credentials ? createCliApprovalsArtifactStore({ credentials: params.credentials,
    serverId: params.serverId ?? configuration.activeServerId, serverHttpBaseUrl: params.serverHttpBaseUrl,
    serverIdentityId: params.serverIdentityId,
    operationContext: params.savedSecretOperationContext,
    resolveServerFeaturesSnapshot: params.resolveServerFeaturesSnapshot,
    ...(params.admittedAccountEncryptionMode !== undefined
      ? { getAccountEncryptionMode: async () => params.admittedAccountEncryptionMode! } : {}) }) : null);
  const artifactAuthorizationForContext = (context: ActionExecutorContext | undefined, effectActionId: string) => {
    const root = context?.externalActionExecutionAuthorization;
    if (!context?.externalActionCredential && (!root || root.binding.accountId === homeAccountId)) return null;
    return async (request: Parameters<ArtifactRequestAuthorizationHeaders>[0]) => {
      const headers = resolveServerRequestHeaders(context, root?.binding.actionId ?? effectActionId, request);
      if (!headers) throw Object.assign(new Error('execution_not_authorized'), { code: 'execution_not_authorized' });
      return { ...headers };
    };
  };
  const promptLibraryStoreForContext = (context: ActionExecutorContext | undefined, effectActionId: string) => {
    if (!approvalsStore) return null;
    const authorization = artifactAuthorizationForContext(context, effectActionId);
    return authorization ? approvalsStore.promptLibraryStoreForAuthorization(authorization) : approvalsStore.promptLibraryStore;
  };
  const skillRulesForContext = (context: ActionExecutorContext, effectActionId: string) => {
    if (!approvalsStore) return null;
    const authorization = artifactAuthorizationForContext(context, effectActionId);
    return authorization ? approvalsStore.skillRulesForAuthorization(authorization) : approvalsStore.skillRules;
  };
  const resolveSessionAgentIdentity = async (metadata: Record<string, unknown> | null | undefined, backendTarget?: PersistedBackendTargetRefV2 | null) => {
    // The admitted Agent target already carries its identity; only routing refs need the catalog.
    if (backendTarget?.kind === 'agent' && backendTarget.definitionId === undefined) return backendTarget.identity;
    const [{ resolveAgentIdFromSessionMetadata, isBundledAgentId }, { readAgentCatalogSnapshot }, { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES }] = await Promise.all([import("@happier-dev/agents"), import("@/agent/catalog/snapshot"), import('@happier-dev/agents/agent-ids')]);
    const builtInAgentId = backendTarget?.kind === 'backend' && backendTarget.sourceKind === 'built_in' ? backendTarget.backendId : null;
    const agentId = builtInAgentId ?? resolveAgentIdFromSessionMetadata(metadata);
    return agentId ? (builtInAgentId && isBundledAgentId(agentId) ? BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[agentId]
      : readAgentCatalogSnapshot().agentDefinitionsById.get(agentId)?.identity) : undefined;
  };
  const invokeSessionPullRequestBinding = async (input: ResolvedSessionPullRequestBindingInputV1, caller?: ActionExecutorContext) => {
    const { SESSION_PULL_REQUEST_BINDING_ACTION_ID_V1, SessionPullRequestBindingResultV1Schema } = await import(
      '@happier-dev/channels-protocol/v1'
    );
    caller?.signal?.throwIfAborted();
    const transport = await resolveTransportForSession(input.sessionId, caller?.signal);
    if (!transport.ok) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable', details: createActionRefusalDetailsV1('target_unavailable', 'session_transport_absent') });
    const metadata = readTransportSessionOwnerMetadata(transport);
    if (!normalizeStringValue(transport.rawSession.machineId) && !normalizeStringValue(metadata?.machineId)) {
      throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable', details: createActionRefusalDetailsV1('target_unavailable', 'session_machine_absent') });
    }
    const action = { pluginId: 'happier.channels', localId: SESSION_PULL_REQUEST_BINDING_ACTION_ID_V1 };
    // The Account collection owns the link. Keep the actual invoking host's
    // caller/target authority; the Session identifies the binding, not a new principal.
    const context: ActionExecutorContext = { ...caller, defaultSessionId: input.sessionId };
    // The standalone CLI composes its placement-aware dispatcher in the final
    // executor. Reuse it here so approval replay takes the ordinary Action route.
    const invokeContributedAction = readEffectiveDeps?.().invokeContributedAction ?? params.invokeContributedAction;
    // Only that route names who asks. A plain Machine call would act for the computer's owner.
    if (!invokeContributedAction) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable', details: createActionRefusalDetailsV1('target_unavailable', 'caller_fallback_unsupported') });
    const result = await invokeContributedAction({ action, input, context, ...(caller?.signal ? { signal: caller.signal } : {}) });
    if (!result.ok) throw createActionExecuteFailureError(result);
    const response = result.result;
    caller?.signal?.throwIfAborted();
    if (isActionExecuteFailure(response)) {
      throw createActionExecuteFailureError(response);
    }
    const parsed = SessionPullRequestBindingResultV1Schema.safeParse(response);
    if (!parsed.success) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable', details: createActionRefusalDetailsV1('target_unavailable', 'channels_result_invalid') });
    if (parsed.data.kind === 'links' && parsed.data.sessionId !== input.sessionId) {
      throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable', details: createActionRefusalDetailsV1('target_unavailable', 'channels_session_mismatch') });
    }
    return parsed.data;
  };
  const { sessionList, sessionRead, sessionFollowPreview } = params.credentials
    ? createSessionListActionDeps({
        happyHomeDir: params.happyHomeDir,
        includeResumeStatus: params.includeSessionListResumeStatus,
        resolveServerFeaturesSnapshot: params.resolveServerFeaturesSnapshot,
        openRequesterSessionHere: params.openRequesterSessionHere,
        ...(params.isCredentialCurrent ? { isCredentialCurrent: params.isCredentialCurrent } : {}),
        readWorkspaceRefs: async input => {
          const denied = await projectAccountAdmission(input.project?.serverId, input.context);
          if (denied) throw createActionExecuteFailureError(denied);
          const rows = await readProjectRows({ kinds: ['workspace-ref'], serverId: await resolveProjectHomeIdentity() },
            input.signal, input.context, input.context.externalActionExecutionAuthorization?.binding.actionId ?? 'session.list');
          await assertProjectRequesterCurrent(input.context);
          return rows.workspaceRefs;
        },
        credentials: params.credentials,
        ...(params.actionsSettingsProvider?.getAccountSettings
          ? { resolveAccountSettings: params.actionsSettingsProvider.getAccountSettings }
          : {}),
        ...(params.savedSecretOperationContext?.settingsWithheld ? { settingsWithheld: true } : {}),
        ...(params.serverId ? { serverId: params.serverId } : {}),
        ...(params.serverIdentityId ? { serverIdentityId: params.serverIdentityId } : {}),
        ...(params.serverHttpBaseUrl ? { serverHttpBaseUrl: params.serverHttpBaseUrl } : {}),
        ...(params.externalActionMachineRequestPrivateKey
          ? { externalActionMachineRequestPrivateKey: params.externalActionMachineRequestPrivateKey }
          : {}),
        ...(params.externalActionMachineInstallationId
          ? { externalActionMachineInstallationId: params.externalActionMachineInstallationId }
          : {}),
      })
    : { sessionList: async () => ({ ok: false as const, errorCode: 'not_authenticated', error: 'not_authenticated' }), sessionRead: undefined,
      sessionFollowPreview: async () => ({ ok: false as const, errorCode: 'not_authenticated', error: 'not_authenticated' }) };
  const automationSession = params.requesterSessionBootstrap;
  const admittedAutomationSession = automationSession && automationSession.credentials.token === params.credentials?.token
    && automationSession.attribution.serverId === (params.serverId ?? configuration.activeServerId)
    && normalizeServerHttpBaseUrl(automationSession.serverHttpBaseUrl) === normalizeServerHttpBaseUrl(todoHomeBaseUrl)
    ? automationSession : undefined;
  const resolveAutomationAccountId = params.resolveAuthenticatedAccountId ?? (
    admittedAutomationSession ? async (signal?: AbortSignal) => {
      if (!await admittedAutomationSession.isCurrent(signal)) throw new Error('requester_account_context_unavailable');
      return admittedAutomationSession.attribution.accountId;
    } : undefined
  );
  const automationConversationAction = params.credentials
    ? createAutomationConversationActionExecutor({
      credentials: params.credentials,
      ...(resolveAutomationAccountId ? { resolveAccountId: resolveAutomationAccountId } : {}),
      resolveHomeId: async () => {
        if (params.serverIdentityId) return params.serverIdentityId;
        const { resolveServerProfileHomeIdentityId } = await import('@/server/serverProfiles');
        return await resolveServerProfileHomeIdentityId(projectHomeId);
      },
      ...(params.revalidatePluginActionCallerMaterialization
        ? { revalidateCallerMaterialization: params.revalidatePluginActionCallerMaterialization }
        : {}),
      ...(params.revalidatePluginActionCallerOccurrence
        ? { revalidateCallerOccurrence: params.revalidatePluginActionCallerOccurrence }
        : {}),
    })
    : null;
  const automationEventAction = params.credentials && params.resolveAutomationEventAdoptedDefinitionSet
    ? createAutomationEventActionExecutor({
      credentials: params.credentials,
      ...(admittedAutomationSession ? { requesterSession: admittedAutomationSession } : {}),
      ...(params.automationEventPublisher ? {
        publisherCredentials: params.automationEventPublisher.credentials,
        requesterOperation: params.automationEventPublisher.requesterOperation,
      } : {}),
      ...(resolveAutomationAccountId ? { resolveAccountId: resolveAutomationAccountId } : {}),
      resolveAdoptedDefinitionSet: params.resolveAutomationEventAdoptedDefinitionSet,
      nativeCompletion: {
        get port() {
          const port = actionDeps.actionAutomations;
          if (!port) throw new Error('automation_action_admission_unavailable');
          return port;
        },
        resolveDeclaration: async eventRef => {
          const lease = await params.acquireAutomationEventObservationRegistry?.();
          if (!lease) throw new Error('automation_event_declaration_unavailable');
          try {
            const entry = lease.registry.contributes.events?.find(entry => entry.pluginId === eventRef.pluginId
              && entry.definition.localId === eventRef.localId);
            return entry?.definition.kind === 'event' ? entry.definition.automation ?? null : null;
          } finally { await lease.release(); }
        },
      },
      onCommittedObservation: async (observation: CommittedAutomationEventObservationV1) => {
        const noticeHomeIdentity = await resolveProjectHomeIdentity();
        const { createConfiguredHealthCheckNotices } = await import('@/deployments/deploymentServiceHealthNotices');
        const { requesterContext } = observation;
        const requester = readRequesterAccountActionContext(requesterContext?.externalActionExecutionAuthorization);
        // An API key's own work has no Account sign-in to write a notice with.
        if (requesterContext && !requester) return;
        const health = await createConfiguredHealthCheckNotices({ credentials: requester?.credentials ?? params.credentials!, serverId: noticeHomeIdentity,
          serverHttpBaseUrl: todoHomeBaseUrl, machineId: observation.caller.machineId,
          readEnvironment: (environmentId, signal) => readOpenedDeploymentEnvironment(environmentId, { ...requesterContext, signal },
            projectHomeId, undefined, requesterContext ? openRequesterDeploymentArtifact : openDeploymentArtifact),
          readService: async (subject, signal) => {
            const { MachineServicesDetailResultV1Schema } = await import('@happier-dev/protocol/actions/specs/machine/services');
            const raw = await machineResourceDeps.machineServiceAction!({
              actionId: 'machines.services.detail', input: { serverId: noticeHomeIdentity, machineId: subject.machineId, serviceId: subject.serviceId },
              context: observation.localObserverContext
                ? { ...observation.localObserverContext, actionCaller: observation.actionCaller, signal }
                : { ...requesterContext, signal },
              signal,
            });
            if (isActionExecuteFailure(raw)) throw createActionExecuteFailureError(raw);
            const result = MachineServicesDetailResultV1Schema.parse(raw);
            return result.kind === 'service' ? result.service : null;
          },
        })(observation);
        if (health.kind === 'consumed' || requesterContext) return;
        if (!params.acquireAutomationEventObservationRegistry) return;
        const { createPlatformFailureNotices } = await import('@/deployments/platformFailureNotices');
        const consume = createPlatformFailureNotices({ credentials: params.credentials!, serverId: noticeHomeIdentity,
          serverHttpBaseUrl: todoHomeBaseUrl, machineId: observation.caller.machineId,
          acquirePluginRuntimeRegistryLease: params.acquireAutomationEventObservationRegistry!,
          readReceipt: async ({ environmentId, deploymentId, context }) => {
            const { DeploymentReceiptGetResultV1Schema } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
            const { readDeploymentReceiptForHost } = await import('@/deployments/readReceiptForHost');
            return readDeploymentReceiptForHost({ environmentId, deploymentId, context }, {
              readMetadata: async request => {
                const result = DeploymentReceiptGetResultV1Schema.parse(await deploymentStorage('deployments.receipts.get', {
                  serverId: projectHomeId, environmentId: request.environmentId, deploymentId: request.deploymentId,
                }, request.context));
                if (!result.ok) throw Object.assign(new Error(result.error), { code: result.error });
                return result;
              },
              open: openDeploymentArtifact, assertCurrent: assertDeploymentReadCurrent,
            });
          },
          readEnvironment: async ({ environmentId, context }) => {
            const detail = await readOpenedDeploymentEnvironment(environmentId, context);
            const { readDeploymentTargetLinkArtifactV1 } = await import('@happier-dev/deployment-protocol');
            const targetLinks = await Promise.all(detail.targetLinks.map(async targetLink => {
              if (targetLink.id !== detail.environment.runtimeTargetLinkId || targetLink.contentArtifactId === null) return { targetLink };
              const opened = readDeploymentTargetLinkArtifactV1(targetLink,
                await openDeploymentArtifact(targetLink.contentArtifactId, context));
              if (!opened.ok) return refuseDeploymentArtifactRead(opened);
              return { targetLink, content: opened.content };
            }));
            return { ...detail, targetLinks };
          },
        });
        await consume(observation);
      },
      ...(params.revalidatePluginActionCallerMaterialization
        ? { revalidateCallerMaterialization: params.revalidatePluginActionCallerMaterialization }
        : {}),
      ...(params.revalidatePluginActionCallerOccurrence
        ? { revalidateCallerOccurrence: params.revalidatePluginActionCallerOccurrence }
        : {}),
    })
    : null;
  const reviewCredentials = params.credentials;
  let reviewCommentAction: Promise<ReturnType<typeof createCliReviewCommentActionExecutorFromCredentials>> | undefined;
  const createReviewCommentAction = async (credentials: NonNullable<typeof reviewCredentials>) => {
    const { createCliReviewCommentActionExecutorFromCredentials } = await import('@/agent/reviews/comments/executor');
    return createCliReviewCommentActionExecutorFromCredentials({ credentials });
  };
  const loadReviewCommentAction = reviewCredentials
    ? () => reviewCommentAction ??= createReviewCommentAction(reviewCredentials) : null;
  const { callMachineAction, dispatchOriginalAccountMachineAction, isMachineActionServerScopeCurrent } = createCliMachineActionTransport(params);
  const inventoryDeps = createCliActionInventoryDeps({ ...params, callMachineAction, dispatchOriginalAccountMachineAction,
    localMachineId,
    readHomeDomainAction: () => (readEffectiveDeps?.() ?? actionDeps).homeDomainAction,
    getReviewReadinessDeps: catalog => ({
      // Readiness must probe the same definitions the Review inventory just projected.
      machinesAgentsList: (args, context) => machineInventoryDeps.machinesAgentsList(args, context, catalog),
      agentsConnectedDefaultRoutesRead: inventoryDeps.agentsConnectedDefaultRoutesRead,
    }),
    authorizeConnectedAccountRequest: (context, request) => resolveServerRequestHeaders(context,
      context?.externalActionExecutionAuthorization?.binding.actionId ?? 'sessions.spawn.connected_services.list', request),
    readCurrentSessionMetadata: () => readCurrentSessionMetadata(),
    resolveTransportForSession: (id, signal) => resolveTransportForSession(id, signal),
  });

  const readCurrentSessionMetadata = createCliBoundSessionMetadataReader({ ...params,
    // Transport resolution is lazy; the owner is constructed later in this composition.
    resolveTransportForSession: (id, signal) => resolveTransportForSession(id, signal),
  });

  const resolveCurrentSessionValue = async (key: 'path' | 'host' | 'machineId', signal?: AbortSignal): Promise<string | null> => {
    const rawValue = params.rawSession?.[key];
    if (typeof rawValue === 'string' && rawValue.trim().length > 0) {
      return rawValue.trim();
    }

    const metadata = await readCurrentSessionMetadata(signal);
    const metadataValue = metadata?.[key];
    return typeof metadataValue === 'string' && metadataValue.trim().length > 0
      ? metadataValue.trim()
      : null;
  };
  const pluginAdministrationDeps = createCliPluginAdministrationActionDeps(params, { approvalsStore, notSupported, readRecord, resolveCurrentSessionValue });

  const { pluginInstallApprovalChangeServices, resolvePluginInstallWorkspaceRoot, resolvePluginInstallRegistry } = pluginAdministrationDeps;
  // The question names the script; without its name it still says that a package script runs.
  const readPackageScriptName = async (input: unknown, context: ActionExecutorContext) => {
    const { cwd, workspace, launch } = readRecord(input);
    const folder = normalizeStringValue(cwd) ?? normalizeStringValue(readRecord(workspace).rootPath);
    const runTargetId = normalizeStringValue(readRecord(launch).runTargetId);
    if (!folder || !runTargetId) return null;
    try {
      const [{ findDeclaredPackageScript }, rows] = await Promise.all([import('@/daemon/local/services/launch/runTargets'),
        readProjectRows({ kinds: ['workspace-ref'], serverId: await resolveProjectHomeIdentity() }, context.signal, context)]);
      const workspaces = rows.workspaceRefs.filter((ref): ref is MachineWorkspaceRefV1 => !isManagedWorkspaceRefV2(ref));
      return findDeclaredPackageScript({ cwd: folder, runTargetId, workspaces })?.source.target ?? null;
    } catch {
      context.signal?.throwIfAborted();
      return null;
    }
  };
  const approvalActionDeps = createCliApprovalActionDeps(params, { approvalsStore, managedMachineReferences, normalizeStringValue, pluginInstallApprovalChangeServices, readPackageScriptName, readRecord, resolvePluginInstallWorkspaceRoot, resolvePluginInstallRegistry });
  const artifactApprovalStore = approvalActionDeps.artifactApprovalStore;
  const { sessionRpcAuthority, readTransportSessionOwnerMetadata, readTransportSessionOwnerMetadataForResume, readCurrentMachineControlIdentity, resolveTransportForSession, readApprovalOriginSessionTransport, resumeInactiveSessionTransport, callSessionRpcForTransport, readSessionActionRpcOrigin, callSessionActionRpc, dispatchSessionLifecycleHookEvent, callResolvedSessionRpc, callLiveSessionActionRpc } = createCliSessionActionTransport(params, { callMachineAction, normalizeStringValue, readCurrentSessionMetadata, readServerFeaturesSnapshot, resolveCurrentSessionValue, resolveServerRequestHeaders, withProjectHome });


  const resolveSessionSpawnAgentInventorySelection: NonNullable<
    ActionExecutorDeps['resolveSessionSpawnAgentInventorySelection']
  > = async ({ agentTarget }) => {
    const { resolveSessionCreationAgentTarget } = await import("@/session/creation/resolveSessionCreationAgentTarget");
    const resolvedTarget = resolveSessionCreationAgentTarget(agentTarget);
    return resolvedTarget
      ? {
          agentId: resolvedTarget.agentId,
          backendTargetKey: buildBackendTargetKeyV2(resolvedTarget.backendTarget),
        }
      : null;
  };

  const requireLocalPromptActionMachine = async (machineId: string): Promise<Readonly<{
    ok: true;
  }> | Readonly<{
    ok: false;
    errorCode: 'machine_not_found';
    error: 'machine_not_found';
  }>> => {
    const current = await readCurrentMachineControlIdentity();
    return current.machineId === machineId
      ? { ok: true }
      : { ok: false, errorCode: 'machine_not_found', error: 'machine_not_found' };
  };
  const goalActionDeps = createCliGoalActionDeps(params, { callMachineAction, callSessionRpcForTransport, callSessionActionRpc, readSessionActionRpcOrigin, normalizeStringValue, readCurrentMachineControlIdentity, readTransportSessionOwnerMetadata, resolveTransportForSession });

  const executeSessionBoundScmAction = createSessionBoundScmAction(params, {
    callMachineAction, isMachineActionServerScopeCurrent, invokeSessionPullRequestBinding,
    normalizeStringValue, readCurrentMachineControlIdentity, readTransportSessionOwnerMetadata,
    resolveServerRequestHeaders, resolveTransportForSession,
  });

  const resolveWorkspacePublishCaller: ResolveWorkspacePublishCaller = async (context, options = {}) => {
    const binding = context.externalActionExecutionAuthorization?.binding;
    const forbidden = () => createActionExecuteFailureError(executionRunActionFailure('artifact_source_forbidden'));
    if (options.hostedPreparation) {
      const sessionId = binding && readHostedArtifactPublicationSessionV1(binding);
      if (!binding || !sessionId || context.actionCaller?.kind !== 'session' || context.actionCaller.sessionId !== sessionId
        || (context.defaultSessionId && context.defaultSessionId !== sessionId)) throw forbidden();
      const { readRequesterSessionPlacement } = await import('@/daemon/sessionRegistry');
      const placement = await readRequesterSessionPlacement(sessionId, binding.accountId);
      if (!placement?.directory) throw forbidden();
      return { sessionId, machineId: binding.machineId, directory: placement.directory,
        requiresManagedTarget: placement.requiresManagedTarget };
    }

    const bindLocalRead = (
      caller: ArtifactWorkspaceCaller, registeredOwner?: string, runRunsAsMember?: true,
    ): ArtifactWorkspaceCaller => {
      if (options.write) return caller;
      const machineGrant = context.machineAdmission?.machineId === caller.machineId ? context.machineAdmission : undefined;
      const hostedGrant = binding?.machineId === caller.machineId ? binding : undefined;
      const credentialScope = params.credentials?.requesterSessionCredentialScope?.requesterSession;
      const credentialGrant = credentialScope?.attribution.machineId === caller.machineId
        ? credentialScope.machineAdmission : undefined;
      const custodian = hostedGrant?.custodianAccountId ?? machineGrant?.custodianAccountId
        ?? credentialGrant?.custodianAccountId ?? registeredOwner;
      const requesterContext = withoutSessionOwnerReceipt(params.sessionId ?? null, context);
      const principal = readAdmittedActionRequesterAccountId(requesterContext)
        ?? (carriesNonLocalRequesterAuthority(requesterContext) ? undefined : credentialScope?.attribution.accountId ?? homeAccountId ?? undefined);
      const unapproved = isUnapprovedWorkForAnotherPersonV1({ ...requesterContext, runtimeAccountId: principal });
      const requester = unapproved ? context.actionRequestAttributionV1?.requester?.accountId : principal;
      if (!unapproved && requester && requester === custodian) return caller;

      return { ...caller, admitLocalRead: async () => {
        context.signal?.throwIfAborted();
        const admit = params.admitRequesterArtifactCheckout;
        if (requester && admit) {
          let runsAsMember = runRunsAsMember;
          if (!runsAsMember && caller.sessionId) {
            const { readSessionMemberPlacement } = await import('@/daemon/sessionRegistry');
            if (await readSessionMemberPlacement(caller.sessionId)) runsAsMember = true;
          }
          const failure = await admit(context, runsAsMember);
          if (!failure) return;
          throw createActionExecuteFailureError({ ok: false, ...failure });
        }
        if (requester && custodian && !runRunsAsMember && caller.sessionId && caller.sessionId === params.sessionId) {
          const { readCurrentRunnerGuestCheckoutPermission } = await import('@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthorityClient');
          const allowed = await readCurrentRunnerGuestCheckoutPermission(caller.sessionId, context.signal)
            .catch(() => { context.signal?.throwIfAborted(); return false; });
          if (allowed) return;
        }
        throw createActionExecuteFailureError({ ok: false, ...requesterCheckoutUnavailable(
          context.actionCaller?.kind === 'workflowRun' && caller.sessionId === undefined
            ? GUEST_WORKFLOW_FILE_SAVE_ERROR_V1
            : undefined,
        ) });
      } };
    };

    if (options.hostedEffect) {
      if (!context.admittedArtifactWorkspace) throw forbidden();
      return bindLocalRead(context.admittedArtifactWorkspace);
    }
    const selected = options.explicitWorkspace;
    if (selected) {
      const current = await readCurrentMachineControlIdentity();
      return selected.machineId === current.machineId ? bindLocalRead(selected, current.custodianAccountId) : null;
    }
    const caller = await resolveCliActionCallerSession({ ...callerSessionResolution(context),
      reviewedWorkspaceSessionId: options.reviewedWorkspaceSessionId });
    if (!caller?.machineId) return null;
    const current = await readCurrentMachineControlIdentity();
    if (caller.machineId !== current.machineId
      && (caller.sessionId !== params.sessionId || caller.machineId !== params.runtimeActionMachineId)) return null;
    const run = params.admittedRunWorkspace;
    const admittedRun = run?.runId === context.runtimeRunId && caller.sessionId === params.sessionId ? run : undefined;
    let directory = admittedRun?.directory ?? caller.directory;
    if (!directory) return null;
    const accountId = context.actionRequestAttributionV1?.requester?.accountId ?? homeAccountId;
    const custody = params.credentials?.requesterSessionCredentialScope?.requesterSession;
    const custodian = custody?.machineAdmission?.custodianAccountId ?? binding?.custodianAccountId;
    let confineRunTo: string | undefined;
    if (admittedRun && (custodian ? custodian !== accountId : custody !== undefined)) {
      if (!caller.directory) throw forbidden();
      confineRunTo = caller.directory;
      if (options.write) directory = await resolveConfinedArtifactRunDirectory(caller.directory, directory, realpath);
    }
    return bindLocalRead({ sessionId: caller.sessionId, machineId: caller.machineId, directory,
      requiresManagedTarget: requiresManagedSessionWorkspace(caller.metadata),
      ...(confineRunTo && !options.write ? { confineRunTo } : {}),
      ...(context.runtimeRunId ? { runId: context.runtimeRunId } : {}) },
    caller.machineId === current.machineId ? current.custodianAccountId : undefined, admittedRun?.ownRunRunsAsMember);
  };
  const sessionContentCredentials = params.credentials ?? params.sessionContentCredentials;
  const connectedServiceAction = params.credentials ? createCliConnectedServiceAction({
    credentials: params.credentials, ...exactHome, serverId: projectHomeId, resolveHeaders: resolveServerRequestHeaders, callMachineAction,
    ...(params.connectedAccountAuthenticationHost ? { authenticationHost: params.connectedAccountAuthenticationHost } : {}),
    ...(params.consumeConnectedServiceRecoveryCredit ? { consumeRecoveryCredit: params.consumeConnectedServiceRecoveryCredit } : {}),
    ...(params.openTeamCredentialQuotaTunnel ? { openTeamCredentialQuotaTunnel: params.openTeamCredentialQuotaTunnel } : {}),
    readHomeDomainAction: () => (readEffectiveDeps?.() ?? actionDeps).homeDomainAction,
    readTeamCredentialShareRecord: () => readEffectiveDeps?.().teamCredentialShareRecord,
    readServerFeaturesSnapshot,
    ...(params.savedSecretOperationContext ? { operationContext: params.savedSecretOperationContext } : {}),
    ...(params.isCredentialCurrent ? { isCredentialCurrent: params.isCredentialCurrent } : {}),
  }) : undefined;
  const deploymentStorageDeps = createCliDeploymentActionDeps({
    serverHttpBaseUrl: todoHomeBaseUrl, admitAccount: admitAccountStorage,
    openLinkArtifact: (artifactId, context, expectedOwner) => openDeploymentArtifact(artifactId, context, expectedOwner),
    ...(homeAccountId && params.credentials ? { localAccount: { accountId: homeAccountId, token: params.credentials.token } } : {}),
    resolveRequestHeaders: resolveAccountStorageHeaders,
    prepareHostedTelemetry: async (environment, enabled, context) => {
      if (!hasDeploymentArtifactContentV1(environment)) return executionRunActionFailure('deployment_content_unavailable');
      const authorization = context.externalActionExecutionAuthorization;
      const requester = readRequesterAccountActionContext(authorization);
      const store = requester ? createCredentialedAccountArtifactStore(requester.credentials, {
        serverIdentityId: requester.authorization.binding.serverIdentityId,
      }) : authorization ? readRequesterDeploymentArtifactStore(authorization) : roleArtifactStore;
      if (!store) return executionRunActionFailure('client_required');
      const handle = await withProjectHome(() => store.readForUpdate(environment.contentArtifactId, { signal: context.signal,
        prepareRecipients: false, includeSharedAudience: false,
        ...(authorization && !requester ? { authorizationHeaders: request =>
          requireAccountStorageHeaders(context, DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1, request),
        } : {}),
      }));
      if (!handle) return executionRunActionFailure('deployment_content_unavailable');
      if (handle.storageMode === 'plain') return {};
      const { readDeploymentEnvironmentArtifactV1 } = await import('@happier-dev/deployments');
      const opened = readDeploymentEnvironmentArtifactV1(environment, handle.artifact);
      if (!opened.ok) return executionRunActionFailure(opened.error);
      const eventsPublicKey = enabled ? `pub_${randomBytes(32).toString('base64url')}` : undefined;
      return { ...(eventsPublicKey ? { eventsPublicKey } : {}), sealedContent: {
        body: handle.sealArtifactJsonBody(JSON.stringify(withDeploymentHostedEventsV1(opened.content, eventsPublicKey))),
        ...(eventsPublicKey ? { eventsPublicKeyHash: createHash('sha256').update(eventsPublicKey).digest('hex') } : {}),
      } };
    },
    prepareEnvironment: async request => {
      if (!params.credentials) return executionRunActionFailure('client_required');
      const { createPrepareEnvironmentContentForHost } = await import('@/deployments/prepareEnvironmentContentForHost');
      return createPrepareEnvironmentContentForHost({ credentials: params.credentials,
        serverHttpBaseUrl: todoHomeBaseUrl, resolveRequestHeaders: resolveAccountStorageHeaders })(request);
    },
    prepareBindings: async request => {
      if (!params.credentials) return executionRunActionFailure('client_required');
      const machineId = request.context.externalActionExecutionAuthorization?.binding.machineId
        ?? params.machineActionDirectTargetTransport?.machineId ?? await readActiveMachineId();
      const { createPrepareDeploymentBindingsForHost } = await import('@/deployments/secrets/prepareDeploymentBindingsForHost');
      return createPrepareDeploymentBindingsForHost({ credentials: params.credentials,
        serverId: request.input.serverId, serverHttpBaseUrl: todoHomeBaseUrl, machineId, resolveRequestHeaders: resolveAccountStorageHeaders,
        ...(params.savedSecretOperationContext ? { savedSecretOperationContext: params.savedSecretOperationContext } : {}),
      })(request);
    },
    dispatchReceipt: async () => executionRunActionFailure('deployment_executor_unavailable'),
  });
  const deploymentStorage = deploymentStorageDeps.deploymentAction!;
  // This host is a keyholder only for its own credentials; signed requester work delivers at its root caller.
  const deploymentContentRecipientPorts = (context: ActionExecutorContext, shares?: ItemSharesV1): DeploymentContentRecipientPortsV1 | null => {
    if (!roleArtifactStore || !params.credentials?.encryption || context.externalActionExecutionAuthorization || context.externalActionCredential) return null;
    return { deploymentAction: deploymentStorage,
      readDefaults: (sourceId, readContext) => readProjectDeploymentDefaultsForHost({ homeId: actionHomeId,
        serverHttpBaseUrl: todoHomeBaseUrl, headers: resolveAccountStorageHeaders }, sourceId, readContext, 'projects.sources.update'),
      prepareArtifactRecipients: (artifactIds, prepareContext) =>
        withProjectHome(() => roleArtifactStore.prepareRecipients(artifactIds, prepareContext.signal, shares)) };
  };
  const transcriptDeps = createCliTranscriptActionDeps(params, {
    resolveServerRequestHeaders, projectHomeAdmission, withProjectHome, resolveProjectHomeIdentity, dispatchOriginalAccountMachineAction,
    resolveCaptureMachineId: async () => localMachineId ?? await readActiveMachineId(),
  });
  const filesystemDeps = createCliFilesystemActionDeps(params, { callMachineAction, isMachineActionServerScopeCurrent, readRecord });
  const awarenessDeps = createCliAwarenessActionDeps(params, { resolveServerRequestHeaders, readServerFeaturesSnapshot, isSameActionHomeId });
  const { actionDeps: executionRunActionDeps, callDetachedExecutionRunRpc, readExecutionRunTransportMachineId, reopenRunForTerminalMessage } = createCliExecutionRunActionDeps(params, {
    sessionRpcAuthority,
    resolveTransportForSession, readCurrentMachineControlIdentity, readTransportSessionOwnerMetadata, resumeInactiveSessionTransport, callMachineAction, isMachineActionServerScopeCurrent, normalizeStringValue, isExecutionRunActionAbort, executionRunActionFailure,
    dispatchOriginalAccountMachineAction,
    readActionAutomationPort: () => actionDeps.actionAutomations,
    readApprovalProfile: (id, context) => actionDeps.readApprovalProfile!(id, context),
    readReviewRecord: async (reviewId, context) => await actionDeps.reviewRecords?.(context)?.read?.(reviewId, context.signal),
  });

  const assertDeploymentCredentialCurrent = async (context: ActionExecutorContext) => {
    context.signal?.throwIfAborted();
    if (params.isCredentialCurrent && !await params.isCredentialCurrent()) {
      throw Object.assign(new Error('action_account_scope_changed'), { code: 'action_account_scope_changed' });
    }
  };
  const assertDeploymentReadCurrent = async (context: ActionExecutorContext) => {
    context.signal?.throwIfAborted();
    const denied = await admitAccountStorage(projectHomeId, context);
    if (denied) throw createActionExecuteFailureError(denied);
    await assertProjectRequesterCurrent(context);
    await assertDeploymentCredentialCurrent(context);
  };
  const readAdmittedDeploymentArtifact = async (artifactId: string, context: ActionExecutorContext, expectedOwner?: ArtifactOwnerV1) => {
    if (context.externalActionExecutionAuthorization) return (await readProjectRequesterArtifact({
      kind: 'doc', serverId: projectHomeId, artifactId,
    }, { signal: context.signal }, context))?.document ?? null;
    if (!roleArtifactStore) throw Object.assign(new Error('not_authenticated'), { code: 'not_authenticated' });
    return withProjectHome(() => roleArtifactStore.read(artifactId, { signal: context.signal,
      prepareRecipients: false, includeSharedAudience: false, expectedOwner }));
  };
  const readAdmittedDeploymentArtifacts = async (artifactIds: readonly string[], context: ActionExecutorContext) => {
    if (artifactIds.length === 0) return [];
    if (context.externalActionExecutionAuthorization) {
      return Promise.allSettled(artifactIds.map(artifactId => readAdmittedDeploymentArtifact(artifactId, context)));
    }
    if (!roleArtifactStore) {
      const reason = Object.assign(new Error('not_authenticated'), { code: 'not_authenticated' });
      return artifactIds.map(() => ({ status: 'rejected' as const, reason }));
    }
    return withProjectHome(() => roleArtifactStore.readArtifactContents(artifactIds, { signal: context.signal }));
  };
  const openDeploymentArtifact = async (artifactId: string, context: ActionExecutorContext, expectedOwner?: ArtifactOwnerV1) => {
    await assertDeploymentReadCurrent(context);
    return readAdmittedDeploymentArtifact(artifactId, context, expectedOwner);
  };
  /** The host's own follow-up of a requester's Action reads with that person's captured store, never the installed one. */
  const openRequesterDeploymentArtifact = async (artifactId: string, context: ActionExecutorContext, expectedOwner?: ArtifactOwnerV1) => {
    await assertDeploymentReadCurrent(context);
    const store = readRequesterDeploymentArtifactStore(context.externalActionExecutionAuthorization);
    return store ? withProjectHome(() => store.read(artifactId, { signal: context.signal,
      prepareRecipients: false, includeSharedAudience: false, expectedOwner })) : null;
  };
  const readOpenedDeploymentEnvironment = async (environmentId: string, context: ActionExecutorContext,
    serverId = projectHomeId, linkCoordinatesForPlugin?: string, open = openDeploymentArtifact) => {
    const { readDeploymentEnvironmentForHost } = await import('@/deployments/readEnvironmentForHost');
    await assertDeploymentReadCurrent(context);
    return readDeploymentEnvironmentForHost({ environmentId, context },
      deploymentEnvironmentReadHost(serverId, linkCoordinatesForPlugin, open));
  };
  const deploymentEnvironmentReadHost = (serverId = projectHomeId, linkCoordinatesForPlugin?: string,
    open = openDeploymentArtifact): Parameters<typeof import('@/deployments/readEnvironmentForHost').readDeploymentEnvironmentForHost>[1] => ({
      readMetadata: async request => {
        const loaded = await deploymentStorage('deployments.environments.get', {
          serverId, environmentId: request.environmentId,
          ...(linkCoordinatesForPlugin === undefined ? {} : { linkCoordinatesForPlugin }),
        }, request.context);
        const parsed = DeploymentEnvironmentGetResultV1Schema.safeParse(loaded);
        if (!parsed.success || !parsed.data.ok) {
          const code = 'errorCode' in loaded ? loaded.errorCode : parsed.success && !parsed.data.ok ? parsed.data.error : 'invalid_action_output';
          throw Object.assign(new Error(code), { code });
        }
        return parsed.data;
      },
      open,
      assertCurrent: assertDeploymentReadCurrent,
  });
  const homeSettingsSecretsReadKeys = initialRoleAccountIncumbent && homeCredentials
    ? deriveSettingsSecretsReadKeysForCredentials(homeCredentials)
    : undefined;
  const nativeAccount = roleAccountScopeKey && readRoleAccountIncumbent && initialRoleAccountIncumbent
    && homeAccountId && hasStoredSessionCredentialProvenance(params.credentials)
    ? { accountId: homeAccountId, serverId: projectHomeId,
      isCurrent: async () => {
        if (!params.isCredentialCurrent || !await params.isCredentialCurrent()) return false;
        const current = readRoleAccountIncumbent();
        return current.lifetimeToken === initialRoleAccountIncumbent.lifetimeToken
          || isFirstActiveAccountSettingsSnapshotPublication({
            activeAtStart: initialRoleAccountIncumbent.snapshot,
            active: current.snapshot,
            activeLifetimeTokenAtStart: initialRoleAccountIncumbent.lifetimeToken,
            activeLifetimeToken: current.lifetimeToken,
            activeLifetimeEpochAtStart: initialRoleAccountIncumbent.lifetimeEpoch,
            activeLifetimeEpoch: current.lifetimeEpoch,
            scopeKey: roleAccountScopeKey,
            settingsSecretsReadKeys: homeSettingsSecretsReadKeys ?? [],
          });
      } }
    : undefined;
  const workflowRunStorageHost = createCliWorkflowRunStorage(params, resolveCurrentSessionValue, resolveServerRequestHeaders, normalizeStringValue);
  const workflowFamilyHost: CliWorkflowFamilyHost = {
    listContributedActionDefinitions: async (selection, caller) => {
      const definitions = (readEffectiveDeps?.() ?? actionDeps).listContributedActionDefinitions?.(selection);
      if (definitions?.length) return definitions;
      // A standalone Account Action has no committed Machine registry. Read
      // the private declaration from the same Account runtime as invocation.
      const { readAccountPluginActionDefinition } = await import('./executeAccountPluginAction');
      const definition = await readAccountPluginActionDefinition(params, selection.id, caller);
      return definition ? [definition] : [];
    },
    readLocalActionSpec: async (actionId, target, complete) => {
      const installedMachineId = localMachineId ?? (await readCurrentMachineControlIdentity()).machineId;
      if (target.machineId !== installedMachineId) return null;
      const deps = readEffectiveDeps?.() ?? actionDeps;
      const contributed = parseQualifiedPluginActionId(actionId);
      const context: ActionExecutorContext = {
        surface: contributed ? 'agent' : 'cli', authority: 'account_automation',
        workflowActionContractRead: true,
        externalActionTarget: { kind: 'machine', machineId: target.machineId,
          project: { machineId: target.machineId, directory: target.directory } },
        ...(target.signal ? { signal: target.signal } : {}),
      };
      if (contributed) {
        const { readAccountPluginActionSpec } = await import('./executeAccountPluginAction');
        const account = await readAccountPluginActionSpec({ host: params, deps, actionId, context }, complete);
        if (account.matched) return account.result;
      }
      const executor = createActionExecutor(deps);
      return { ok: true, result: await complete(input => executor.execute('action.spec.get', input, context)) };
    },
    ...(nativeAccount ? { nativeAccount } : {}), deploymentAction: (...args) => actionDeps.deploymentAction!(...args),
    executeFilesystem: request => (readEffectiveDeps?.().filesystemActionExecute ?? filesystemDeps.filesystemActionExecute)!(request),
    roleArtifactStore, readRoleSources, projectHomeId, actionHomeId, callMachineAction, sessionList, sessionRead, approvalsStore, readCurrentSessionMetadata, resolveAgentStartContext, isSameActionHomeId, resolveServerRequestHeaders, resolveCurrentSessionValue, resolveProjectHomeIdentity, readServerFeaturesSnapshot, resolveActionCallerSession, resolveSessionAgentIdentity, invokeSessionPullRequestBinding, resolveTransportForSession, readTransportSessionOwnerMetadata, callSessionRpcForTransport, callDetachedExecutionRunRpc, accountCallerContext, callerSessionResolution, normalizeStringValue, readExecutionRunTransportMachineId,
  };
  const workflowFamily = createCliWorkflowFamily(params, workflowFamilyHost, workflowRunStorageHost);
  const { workflowTriggers, prepareSessionInitialAutomations, prepareNativeGoalOwner, readWorkflowApprovedOperation, readWorkflowActionStartContext, workflowAction,
    startCombinedWorkflow, waitForCombinedWorkflow, readCombinedWorkflowInvocations } = workflowFamily;
  // The installed Account opens its saved Workflows and answers admitted Workflow Run reads on this computer.
  const workflowFamilyForOwnSignIn = () => {
    const credentials = params.installedCredentials;
    if (!credentials) return workflowFamily;
    return createCliWorkflowFamily({ ...params, credentials, savedSecretOperationContext: undefined },
      { ...workflowFamilyHost, readRoleSources: undefined, sealsWithOwnSignIn: true,
        callMachineAction: createCliMachineActionTransport({ ...params, credentials }).callMachineAction,
        roleArtifactStore: createCredentialedAccountArtifactStore(credentials,
          params.serverIdentityId ? { serverIdentityId: params.serverIdentityId } : {}),
      }, workflowRunStorageHost);
  };
  const selectsOwnReviewWorkflow = (context: ActionExecutorContext, actionId: string, input: unknown) =>
    actionId === WORKFLOW_RUN_START_ACTION_ID_V1
    && isProvenLimitedTokenReview(context.externalActionExecutionAuthorization, REVIEW_START_ACTION_ID_V1)
    && readHostReviewedChildRootV1(context, actionId, input)?.actionId === REVIEW_START_ACTION_ID_V1;
  const workflowActionPort: typeof workflowFamily.workflowActionPort = Object.assign(
    (args: Parameters<typeof workflowFamily.workflowActionPort>[0]) => {
      const { actionId, input, context } = args;
      const authorization = context.externalActionExecutionAuthorization;
      const readsWithOwnSignIn = isProvenLimitedWorkflowRunRead(authorization, actionId);
      const family = readsWithOwnSignIn || selectsOwnReviewWorkflow(context, actionId, input) || isProvenStartOfSavedWorkflow(authorization, actionId, input)
        ? workflowFamilyForOwnSignIn() : workflowFamily;
      const binding = authorization?.binding;
      const { externalActionTarget, ...accountContext } = context;
      // With an Account-wide grant, a computer without a Project is the receiver for the sealed read.
      // Keep the signed target on the authorization that the storage transport uses.
      if (readsWithOwnSignIn && binding && 'credentialId' in binding && binding.grant.targets === null
        && externalActionTarget?.kind === 'machine' && !externalActionTarget.project) {
        return family.workflowActionPort({ ...args, context: accountContext });
      }
      return family.workflowActionPort(args);
    },
    workflowFamily.workflowActionPort);
  const workflowTriggersForRequester = (context?: ActionExecutorContext) => {
    const authorization = context?.externalActionExecutionAuthorization;
    const requester = readRequesterAccountActionContext(authorization);
    if (authorization && !requester) return undefined;
    // The approval's requester can be opened after this executor was constructed.
    // Rebind the family at its Artifact and Automation boundaries for these reads.
    const family = requester && (requester.credentials.token !== params.token
      || requester.serverHttpBaseUrl !== params.serverHttpBaseUrl)
      ? createCliWorkflowFamily({ ...params, credentials: requester.credentials, token: requester.credentials.token,
        serverId: projectHomeId,
        serverHttpBaseUrl: requester.serverHttpBaseUrl,
        serverIdentityId: requester.authorization.binding.serverIdentityId,
        admittedAccountEncryptionMode: requester.accountEncryptionCurrentness.mode,
        savedSecretOperationContext: requester.savedSecretOperationContext,
        isCredentialCurrent: requester.isCurrent, workflowRequesterCustody: undefined, workflowAction: undefined,
      }, { ...workflowFamilyHost, roleArtifactStore: createCredentialedAccountArtifactStore(requester.credentials, { serverIdentityId: requester.authorization.binding.serverIdentityId }),
        nativeAccount: { accountId: requester.authorization.binding.accountId, serverId: projectHomeId,
          isCurrent: requester.isCurrent },
      }, workflowRunStorageHost) : workflowFamily;
    return family.workflowTriggers;
  };
  params.registerWorkflowTriggerList?.(async (input, context) => {
    const triggers = workflowTriggersForRequester(context);
    if (!triggers) throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
    return triggers.list(input, context);
  });
  const previewHostedCheckNow: NonNullable<ActionExecutorDeps['buildApprovalPreview']> = async ({ input, context, defaultPreview }) => {
    const parsed = WorkflowTriggerRunNowRequestV1Schema.safeParse(input);
    if (!parsed.success || parsed.data.checkTriggerId === undefined || context.actionCaller?.kind !== 'session') return defaultPreview;
    const requesterAccountId = readActionPrincipalAccountId(context) ?? context.expectedAccountId;
    const usesOwnAccount = homeAccountId !== null && (requesterAccountId === homeAccountId
      || requesterAccountId === undefined && readCliActionBoundSessionId(params.sessionId) === context.actionCaller.sessionId);
    const requesterTriggers = context.externalActionExecutionAuthorization ? workflowTriggersForRequester(context) : undefined;
    const triggers = requesterTriggers ?? (usesOwnAccount ? workflowTriggers : undefined);
    if (!triggers) return defaultPreview;
    try {
      context.signal?.throwIfAborted();
      const hosted = await triggers.isHostedCheckNow(parsed.data, context);
      context.signal?.throwIfAborted();
      return hosted ? { ...defaultPreview, requesterAppHostedCheckNow: true } : defaultPreview;
    } catch {
      context.signal?.throwIfAborted();
      return defaultPreview;
    }
  };
  const machineInventoryDeps = createCliMachineInventoryActionDeps(params, { callMachineAction, inventoryDeps });
  const readOwnedCrewLead = async (sessionId: string, context: ActionExecutorContext) => {
    const serverId = context.serverId ?? projectHomeId;
    const denied = await admitAccountStorage(serverId, context);
    if (denied) return { ...denied, effectAttempted: false };
    const authorization = context.externalActionExecutionAuthorization;
    const requester = readRequesterAccountActionTransportContext(authorization);
    const serverHttpBaseUrl = requester?.serverHttpBaseUrl ?? todoHomeBaseUrl;
    const credentials = authorization ? requester?.credentials : params.credentials;
    if (!credentials) return { ...executionRunActionFailure('requester_account_context_unavailable'), effectAttempted: false };
    const requesterAccountId = authorization?.binding.accountId ?? homeAccountId;
    const [{ resolveSessionTransportContext }, { tryDecryptSessionOwnerMetadataView }] = await Promise.all([
      import('@/session/services/resolveSessionTransportContext'),
      import('@/session/transport/encryption/sessionEncryptionContext'),
    ]);
    const serverFeaturesSnapshot = await readServerFeaturesSnapshot();
    const transport = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () =>
      resolveSessionTransportContext({ reason: 'session-action', credentials, idOrPrefix: sessionId, exact: true,
        usage: 'read', signal: context.signal, actionRequestId: context.actionRequestId ?? undefined, serverFeaturesSnapshot,
        ...(authorization ? { resolveAuthorizationHeaders: request => resolveServerRequestHeaders(
          context, authorization.binding.actionId, request) } : {}),
      }));
    if (!transport.ok) {
      return transport.code === 'session_not_found' ? undefined
        : { ...executionRunActionFailure(transport.code), effectAttempted: false };
    }
    const raw = transport.rawSession;
    if (raw.effectiveAccess === undefined && raw.share === undefined
      || readSessionAccessProjectionRoleV1(raw) !== 'owner'
      || raw.ownerAccountId !== undefined && raw.ownerAccountId !== requesterAccountId) return undefined;
    const metadata = tryDecryptSessionOwnerMetadataView({
      credentials, accountEncryptionMode: transport.accountEncryptionCurrentness.mode, rawSession: raw,
    });
    if (!metadata) return undefined;
    const readCrewLeadMemory: NonNullable<ActionExecutorContext['readCrewLeadMemory']> = async signal => {
      const { prepareSessionMemoryInheritance } = await import('@/agent/prompting/coding/sessionPromptStack');
      return runWithServerHttpBaseUrl(serverHttpBaseUrl, () => prepareSessionMemoryInheritance({
        metadata, credentials, serverId: credentials.requesterSessionCredentialScope?.serverId ?? projectHomeId, signal,
      }));
    };
    return { raw, metadata, readCrewLeadMemory };
  };
  let spawnActionDeps: Promise<ReturnType<typeof createCliSpawnActionDeps>> | undefined;
  const loadSpawnActionDeps = () => spawnActionDeps ??= import('@/session/creation/cliActionDeps')
    .then(({ createCliSpawnActionDeps }) => createCliSpawnActionDeps(params, { callMachineAction, isSameActionHomeId, machineReferenceServerUrl, normalizeStringValue, prepareAccountRoleOverrides, prepareSourceKeyAfterCommit, projectHomeId, readAccountRoleOverrides, readRecord, readRoleSources, resolveServerRequestHeaders, roleSettingsProvider, spawnConnectedServicesList: inventoryDeps.spawnConnectedServicesList, prepareSessionInitialAutomations,
      readMachineAgentProjection: machineInventoryDeps.readMachineAgentProjection,
      readAdmittedCrewLeadMemory: async context => {
        // Agent starts and approval replays already carry the admitted Crew row. Read only its lead's content.
        const roles = context.admittedSessionRolesV1;
        if (!roles?.startedCrewRow || !roles.inheritedFrom) return undefined;
        const lead = await readOwnedCrewLead(roles.inheritedFrom, context);
        if (!lead || ('ok' in lead && lead.errorCode === 'encryption_material_unavailable')) {
          throw createActionExecuteFailureError({
            ...executionRunActionFailure('context_source_unavailable', 'Lead Context is unavailable'), effectAttempted: false,
          });
        }
        if ('ok' in lead) throw createActionExecuteFailureError(lead);
        return lead.readCrewLeadMemory(context.signal);
      },
    }));
  const artifactsDeps = createCliArtifactsActionDeps(params, { artifactCallerContext, callMachineAction, homeAccountId, roleSettingsCustody,
    createRoleSettingsCustody, resolveServerRequestHeaders, resolveWorkspacePublishCaller, roleArtifactStore,
    readWidgetTitles: (...args) => widgetDeps.readWidgetTitles(...args), widgetAccountScope: () => widgetDeps.widgetAccountScope?.() ?? null,
    isWidgetScopeCurrent: () => widgetDeps.isWidgetScopeCurrent(), projectHomeAdmission });
  const messageActionDeps = createCliMessageActionDeps(params, { assertProjectRequesterCurrent, callSessionActionRpc, callSessionRpcForTransport, dispatchSessionLifecycleHookEvent, projectAccountAdmission, readServerFeaturesSnapshot, reopenRunForTerminalMessage, resolveServerRequestHeaders, resolveTransportForSession, resumeInactiveSessionTransport, withProjectHome });
  const settingsDeps = createCliSettingsActionDeps(params, { callMachineAction,
    readBotSettingsMetadata: async (sessionId, serverId, context) => {
      const session = await resolveTransportForSession(sessionId, context.signal, { actionId: 'settings.get', context }, { sessionId, serverId });
      if (!session.ok) return { ...executionRunActionFailure(session.code), effectAttempted: false };
      if (readSessionAccessProjectionRoleV1(session.rawSession) !== 'owner') {
        const { SESSION_OWNER_METADATA_REFUSAL_V1 } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1');
        return SESSION_OWNER_METADATA_REFUSAL_V1;
      }
      const metadata = readTransportSessionOwnerMetadata(session, context);
      return metadata ? { ok: true, metadata, revision: session.rawSession.metadataVersion }
        : { ...executionRunActionFailure('encryption_material_unavailable'), effectAttempted: false };
    },
    renewKeptWorkflowStarts: async () => (await import('@/daemon/workflows/renewKeptWorkflowAccounts')).renewKeptWorkflowStarts(params),
    tellActionChoicesElsewhere: async choice => {
      const { credentials, serverHttpBaseUrl } = params;
      if (!credentials) return;
      const { tellActionChoicesElsewhere } = await import('@/session/services/tellSessionsElsewhere');
      const tell = () => tellActionChoicesElsewhere({ credentials }, choice);
      await (serverHttpBaseUrl ? runWithServerHttpBaseUrl(serverHttpBaseUrl, tell) : tell());
    } });
  const machineDeps = createCliMachineActionDeps(params, { callMachineAction, isMachineActionServerScopeCurrent, resolveServerRequestHeaders });
  const updatesRolloutDeps = createMachineUpdatesRolloutActionDeps({ orchestrationDirectory: configuration.happyHomeDir,
    startCombined: startCombinedWorkflow, waitForRun: request => waitForCombinedWorkflow(request, request.start.runId) });
  const setupDeps = createCombinedMachineSetupActionDeps({
    readDeps: () => readEffectiveDeps?.() ?? actionDeps,
    targetPlan: request => params.receivingMachineSetupPlan && !('targets' in request.input)
      && request.input.machineId === params.receivingMachineSetupPlan.machineId
      ? params.receivingMachineSetupPlan.plan(request) : machineDeps.machineSetupPlan!(request),
    orchestrationDirectory: configuration.happyHomeDir,
    startCombined: startCombinedWorkflow,
    waitForRun: request => waitForCombinedWorkflow(request, request.start.runId),
    readInvocations: readCombinedWorkflowInvocations,
    readHostFacts: async (context, selectedMachineId, requestedTargetMachineIds) => {
      const authorization = context.externalActionExecutionAuthorization;
      const binding = authorization?.binding;
      // A new combined Run persists Account content. Its ordinary preparation
      // consumes the token owner's material availability before asking for consent.
      // Accepted native leaves already receive their opened Run content.
      if (binding && 'credentialId' in binding && binding.accountEncryptionMode === 'e2ee'
        && binding.actionId !== SESSION_SPAWN_MACHINE_SETUP_CHILDREN_V1.plan.action
        && !binding.workflowActionOrigin && !binding.managedContinuation
        && context.actionCaller?.kind !== 'workflowRun'
        && !readRequesterAccountEncryptionMaterialSnapshot(authorization)) {
        throw createActionExecuteFailureError(apiTokenEncryptionAccessRequired());
      }
      const directMachineId = params.machineActionDirectTargetTransport?.machineId;
      if (directMachineId && selectedMachineId === directMachineId
        && requestedTargetMachineIds?.every(machineId => machineId === directMachineId) !== false) {
        return { machines: [{ machineId: directMachineId, online: true }], offlineMachineIds: [] };
      }
      const [{ listCurrentAccountMachines }, { isMachineReachableV1 }] = await Promise.all([
        import('@/api/machine/resolveCurrentAccountMachineTarget'), import('@happier-dev/protocol/machines/machineReachabilityV1'),
      ]);
      const agentSession = selectedMachineId === undefined && (context.actionCaller?.kind === 'session'
        || context.surface === 'agent' || context.surface === 'mcp') ? await resolveActionCallerSession(context) : null;
      const machines = await listCurrentAccountMachines({ token: params.token, credentials: params.credentials,
        projection: 'hostFacts', ...(selectedMachineId
          ? { machineIds: [...new Set([selectedMachineId, ...(requestedTargetMachineIds ?? [])])] } : {}),
        authorization: context.externalActionExecutionAuthorization,
        effectActionId: context.externalActionExecutionAuthorization?.binding.actionId === 'machines.setup.plan'
          ? 'machines.setup.plan' : 'machines.setup.apply', serverHttpBaseUrl: todoHomeBaseUrl, signal: context.signal });
      return { ...(agentSession?.machineId ? { agentMachineId: agentSession.machineId } : {}),
        // Only admitted current presence classifies a recoverable offline row.
        // Missing, retired or access-denied rows still reach their target owner.
        // The direct target also keeps its transport-owned reachability decision.
        offlineMachineIds: machines.filter(machine => machine.id !== params.machineActionDirectTargetTransport?.machineId
          && machine.revokedAt === null && machine.replacedByMachineId === null
          && (!machine.access || machine.access.accessState === 'ready')
          && !isMachineReachableV1({ machine, nowMs: Date.now() })).map(machine => machine.id),
        machines: machines.filter(machine => !selectedMachineId || machine.id === selectedMachineId).map(machine => ({ machineId: machine.id,
        online: !machine.replacedByMachineId && (!machine.access || machine.access.accessState === 'ready')
          && isMachineReachableV1({ machine, nowMs: Date.now() }) })) };
    },
  });
  const readWorkspaceWriteRoleLayers = async (roleId: string, signal?: AbortSignal) => {
    const [roleSourceInventory, overrides] = await Promise.all([
      readRoleSources(signal, { roleIds: [roleId] }),
      readReadyAccountRoleOverrides(signal),
    ]);
    return overrides.status === 'ready' ? { roleSourceInventory, settingsOverrides: overrides.overrides } : null;
  };
  const { sessionPermissionModeSet, ...permissionActionDeps } = createCliPermissionActionDeps(params, {
    callSessionActionRpc, readSessionActionRpcOrigin, resolveServerRequestHeaders, resolveTransportForSession,
    resumeInactiveSessionTransport, withProjectHome, readWorkspaceWriteRoleLayers,
  });
  const readAdmittedProjectRows = createCliAdmittedProjectRowsReader({ widgetHomeId, admitProjectRows, withProjectHome });
  const readRepositoryWorkspaceMachine = async (
    workspace: Parameters<typeof resolveAdmittedRepositoryWorkspace>[0]['workspace'], context: ActionExecutorContext, actionId: string,
  ): ReturnType<typeof resolveDeploymentTemplateExecutionMachineIdV1> => {
    const selected = await resolveAdmittedRepositoryWorkspace({ workspace, context,
      readWorkspaceRows: readAdmittedProjectRows, fallbackActionId: actionId });
    if (!('kind' in selected)) return selected;
    if (selected.kind !== 'resolved') return executionRunActionFailure(selected.reason);
    if (actionId === DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1)
      return admitDeploymentRepositoryCaptureWorkspaceV1(selected.workspace);
    return isManagedWorkspaceRefV2(selected.workspace) ? executionRunActionFailure('workspace_ref_unavailable')
      : { ok: true, machineId: selected.workspace.machineId };
  };
  // A Workflow step carries its Run's workspace here. The Action's own input names the receiver when it is explicit.
  const readExplicitDeploymentTarget = (context: ActionExecutorContext) =>
    context.actionCaller?.kind === 'workflowRun' ? undefined : context.externalActionTarget;
  const dispatchOriginalDeploymentRoot = async (
    actionId: Parameters<typeof dispatchOriginalAccountAction>[0]['actionId'], input: unknown, context: ActionExecutorContext,
    readMachine: () => ReturnType<typeof resolveDeploymentTemplateExecutionMachineIdV1>,
    machineTarget?: Extract<ActionExecutorContext['externalActionTarget'], { kind: 'machine' }>,
  ) => {
    const workflow = readControllerDeploymentWorkflowCaller(actionId, context);
    if (!params.credentials || !workflow && (context.externalActionCredential || context.externalActionExecutionAuthorization
      || context.rpcSessionAuthorization || context.actionCaller && context.actionCaller.kind !== 'host'))
      return executionRunActionFailure('deployment_executor_unavailable');
    if (!context.actionRequestId || workflow && context.runtimeAccountId && context.runtimeAccountId !== homeAccountId)
      return executionRunActionFailure('admission_unavailable');
    const publisherMachineId = params.machineActionDirectTargetTransport?.machineId;
    const installedWorkflow = workflow && publisherMachineId && params.serverIdentityId
      && params.externalActionMachineRequestPrivateKey && params.externalActionMachineInstallationId
      ? { context, machineId: publisherMachineId, installationId: params.externalActionMachineInstallationId,
          privateKey: params.externalActionMachineRequestPrivateKey } : undefined;
    if (workflow && !installedWorkflow) return executionRunActionFailure('admission_unavailable');
    const selected = await readMachine();
    if (!selected.ok) return selected;
    const target = machineTarget ?? { kind: 'machine' as const, machineId: selected.machineId };
    const invocation = installedWorkflow ? null : homeAccountId ? projectExternalActionRequesterInvocationV1({
      actionId, context: { ...context, actionCaller: { kind: 'host' }, surface: context.surface ?? 'cli',
        authority: context.authority ?? 'account_automation' },
      account: { accountId: homeAccountId, serverId: actionHomeId,
        ...(params.serverIdentityId ? { serverIdentityId: params.serverIdentityId } : {}) }, target,
      authentication: { kind: readAuthTokenProvenance(decodeJwtPayload(params.credentials.token), { allowLegacyHome: true })?.provenance.kind === 'terminal'
        ? 'terminal' : 'account' },
    }) : null;
    if (!installedWorkflow && !invocation) return executionRunActionFailure('admission_unavailable');
    return dispatchOriginalAccountAction({ actionId, input, requestId: context.actionRequestId,
      target, credentials: params.credentials,
      ...(installedWorkflow ? { authority: 'account_automation' as const, installedWorkflow }
        : { authority: context.authority, invocation: invocation! }),
      serverHttpBaseUrl: todoHomeBaseUrl,
      ...(params.serverIdentityId ? { serverIdentityId: params.serverIdentityId } : {}),
      ...(params.isCredentialCurrent ? { isCurrent: params.isCredentialCurrent } : {}),
      ...(context.signal ? { signal: context.signal } : {}) });
  };

  const projectDeps = createCliProjectActionDeps(params, { readAdmittedProjectRows, actionOperationAction: machineDeps.actionOperationAction!, callMachineAction, dispatchOriginalAccountMachineAction, isMachineActionServerScopeCurrent, executionRunActionFailure, isExecutionRunActionAbort, projectHomeAdmission, projectAccountAdmission, projectRowsAuthority, readProjectRows, resolveProjectHomeIdentity, withProjectHome, admitProjectRows, readProjectRequesterArtifact, projectHomeId, homeAccountId, todoHomeBaseUrl, todoHomeServerId, approvalsStore, exactHome });
  const dispatchDeploymentBackupTarget = (
    actionId: DeploymentBackupActionIdV1 | typeof DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1,
    input: Readonly<{ serverId: string; machineId: string }>,
    context: ActionExecutorContext,
  ) => {
    if (!isSameActionHomeId(input.serverId)) return executionRunActionFailure('server_scope_mismatch');
    const target = readExplicitDeploymentTarget(context);
    // The explicit envelope must agree with the backup's installed Machine.
    if (target) {
      const resolved = resolveExternalActionMachineTarget({ actionId, rawInput: input, target, ownerMachineId: input.machineId, context });
      if (resolved.kind === 'rejected') return resolved.execution;
    }
    return dispatchOriginalDeploymentRoot(actionId, input, context, async () => ({ ok: true, machineId: input.machineId }),
      target?.kind === 'machine' ? target : undefined);
  };

  const machineResourceDeps = createCliMachineResourceActionDeps(params, { projectHomeAdmission, callMachineAction, assertProjectRequesterCurrent, assertProjectRequesterCustodyCurrent, projectAccountAdmission, withProjectHome, projectHomeId, machineRebootReferences,
    resolveServerRequestHeaders,
    usageSourceDismissalTransport: async (key, request, context) => {
      const denied = await admitAccountStorage(request.input.serverId, context);
      if (denied) throw createActionExecuteFailureError(denied);
      const authorization = context.externalActionExecutionAuthorization;
      const requesterHttp = authorization?.requesterHttpProjection;
      const signedContent = authorization ? requireSignedRequesterAccountContentCredentials(authorization) : null;
      if (signedContent && !signedContent.ok) throw createActionExecuteFailureError(signedContent);
      const credentials = signedContent ? signedContent.credentials : params.credentials;
      if (!credentials || authorization && !requesterHttp) {
        throw createActionExecuteFailureError(executionRunActionFailure('requester_account_context_unavailable'));
      }
      const { createCliAccountKvJsonTransport } = await import('@/api/client/accountKvJsonTransport');
      return createCliAccountKvJsonTransport({ credentials, key,
        serverBaseUrl: requesterHttp?.serverHttpBaseUrl ?? todoHomeBaseUrl,
        ...(context.signal ? { signal: context.signal } : {}),
        resolveAuthorizationHeaders: http => resolveAccountStorageHeaders(context, request.actionId, http),
      });
    },
    readEnvironmentAccess: deploymentStorageDeps.readEnvironmentAccess,
    observeEnvironmentAccessChanges: deploymentStorageDeps.observeEnvironmentAccessChanges, executionRunActionFailure });
  let connectionsDeps: Promise<ReturnType<typeof createCliConnectionsActionDeps>> | undefined;
  const loadConnectionsDeps = () => connectionsDeps ??= import('./cliActionDeps/connections')
    .then(({ createCliConnectionsActionDeps }) => createCliConnectionsActionDeps({ ...params, serverHttpBaseUrl: todoHomeBaseUrl }, {
      callMachineAction, connectedServiceAction, projectHomeId,
      resolveAuthorizationHeaders: (actionId, context, request) => resolveServerRequestHeaders(context, actionId, request),
      registryActionExecute: request => { if (!actionDeps.registryActionExecute) throw new Error('registry_unavailable'); return actionDeps.registryActionExecute(request); },
    }));

  const widgetDeps = createCliWidgetActionDeps(params, { callMachineAction, exactHome, homeAccountId, isSameActionHomeId, normalizeStringValue, readTransportSessionOwnerMetadata, resolveCurrentSessionValue, resolveProjectHomeIdentity, readAdmittedProjectRows, resolveServerRequestHeaders, resolveTransportForSession, resolveWorkspacePublishCaller, roleArtifactStore, sessionContentCredentials, todoHomeBaseUrl, todoHomeServerId, widgetHomeId },
    () => readEffectiveDeps?.() ?? actionDeps, () => actionDeps);
  const readHomeWidgets = widgetDeps.readHomeWidgets;
  type ReportDigestArtifactStore = NonNullable<typeof roleArtifactStore>;
  const createReportDigestHost = (input: Readonly<{
    accountId: string;
    artifactStore: ReportDigestArtifactStore;
    artifactServerHttpBaseUrl?: string;
    renderServerHttpBaseUrl: string;
    widgetDefinitionArtifacts: NonNullable<typeof widgetDeps.definition.widgetDefinitionArtifacts>;
  }>) => {
    const boardArtifacts = createWorkBoardArtifactPortV1(input.artifactStore);
    const runArtifactOperation = <T>(operation: () => Promise<T>) => input.artifactServerHttpBaseUrl
      ? runWithServerHttpBaseUrl(input.artifactServerHttpBaseUrl, operation) : operation();
    return {
      accountId: input.accountId,
      serverHttpBaseUrl: input.renderServerHttpBaseUrl,
      boardArtifacts: { readBoardAccess: (boardId: string, signal?: AbortSignal) =>
        runArtifactOperation(() => boardArtifacts.readBoardAccess(boardId, signal)) },
      widgetDefinitionArtifacts: input.widgetDefinitionArtifacts,
      readInstalledWidget: async (target: Readonly<{ ref: import('@happier-dev/protocol/widgets/widgetInstanceV1').WidgetInstanceRefV1;
        surface: import('@happier-dev/protocol/plugins/contributionIdentity').PluginContributionIdentityV1 }>, context: ActionExecutorContext) =>
        widgetDeps.widgetCatalog?.readInstalledDescriptor?.({ surface: target.ref.surface,
          definition: { kind: 'installed', surface: target.surface }, context, ...(context.signal ? { signal: context.signal } : {}) }) ?? null,
      artifactStore: { create: (request: Parameters<ReportDigestArtifactStore['create']>[0]) =>
        runArtifactOperation(() => input.artifactStore.create(request)),
      readCreateMode: (options: Parameters<ReportDigestArtifactStore['readCreateMode']>[0]) =>
        runArtifactOperation(() => input.artifactStore.readCreateMode(options)) },
      resolveAuthorizationHeaders: requireAccountStorageHeaders,
    };
  };
  const reportBoardDigest = roleArtifactStore && homeAccountId && widgetDeps.definition.widgetDefinitionArtifacts
    ? createCliReportBoardDigestAction({
      ...createReportDigestHost({ accountId: homeAccountId, artifactStore: roleArtifactStore,
        artifactServerHttpBaseUrl: params.serverHttpBaseUrl, renderServerHttpBaseUrl: todoHomeBaseUrl,
        widgetDefinitionArtifacts: widgetDeps.definition.widgetDefinitionArtifacts }),
      resolveRequesterHost: context => {
        const authorization = context.externalActionExecutionAuthorization;
        if (!authorization) return null;
        const { accountId, serverIdentityId } = authorization.binding;
        const requester = readRequesterAccountActionContext(authorization);
        const serverHttpBaseUrl = requester?.serverHttpBaseUrl ?? authorization.requesterHttpProjection?.serverHttpBaseUrl;
        const accountStore = requester ? createCredentialedAccountArtifactStore(requester.credentials, { serverIdentityId })
          : readRequesterDeploymentArtifactStore(authorization);
        if (!accountStore || !serverHttpBaseUrl) return null;
        const requesterArtifactStore = requester ? accountStore : {
          ...accountStore,
          read: (artifactId: string, options?: Parameters<ReportDigestArtifactStore['read']>[1]) => accountStore.read(artifactId, {
            ...options, prepareRecipients: false, includeSharedAudience: false,
            authorizationHeaders: request => requireAccountStorageHeaders(context, REPORTS_BOARD_DIGEST_ACTION_ID_V1, request),
          }),
        };
        const requesterWidgetDefinitionArtifacts = createCliWidgetDefinitionActionDepsV1({
          transport: requesterArtifactStore, accountId,
          serverHttpBaseUrl, getDeps: () => readEffectiveDeps?.() ?? actionDeps,
          // Installed digest captures use the Widget catalog's admitted descriptor; Artifact reads stay requester-bound.
          readCandidates: async () => [],
        }).widgetDefinitionArtifacts;
        return createReportDigestHost({ accountId,
          artifactStore: requesterArtifactStore, artifactServerHttpBaseUrl: serverHttpBaseUrl,
          renderServerHttpBaseUrl: serverHttpBaseUrl,
          widgetDefinitionArtifacts: requesterWidgetDefinitionArtifacts });
      },
    })
    : undefined;
  const openSessionCrewMetadata = async (sessionId: string, context: ActionExecutorContext) => {
    const credentials = params.credentials;
    const root = context.externalActionExecutionAuthorization;
    if (!credentials || context.externalActionCredential && !root
      || root && (root.binding.target.kind !== 'session' || root.binding.target.sessionId !== sessionId
        || readRequesterAccountActionTransportContext(root)?.credentials.token !== credentials.token)) {
      throw new RoleActionRefusalV1('session_crew_unavailable');
    }
    const resolved = await resolveTransportForSession(sessionId, context.signal);
    if (!resolved.ok || resolved.sessionId !== sessionId || resolved.rawSession.effectiveAccess?.level !== 'owner') {
      throw new RoleActionRefusalV1('session_crew_unavailable');
    }
    return {
      metadata: () => readTransportSessionOwnerMetadata(resolved),
      update: async (updater: Parameters<typeof import('@/session/metadata/updateSessionMetadataWithRetry').updateSessionMetadataWithRetry>[0]['updater']) => {
        const { updateSessionMetadataWithRetry } = await import('@/session/metadata/updateSessionMetadataWithRetry');
        await withProjectHome(() => updateSessionMetadataWithRetry({
          credentials, token: credentials.token, sessionId,
          rawSession: resolved.rawSession, accountEncryptionCurrentness: resolved.accountEncryptionCurrentness,
          updater, currentness: { signal: context.signal, ...(root?.requesterHttpProjection
            ? { verifyCurrent: root.requesterHttpProjection.isCurrent } : {}) },
        }));
      },
    };
  };
  const rolesDeps = createCliRolesActionDeps(params, {
    updateSessionCrewMetadata: async (sessionId, context, update) => (await openSessionCrewMetadata(sessionId, context)).update(update),
    artifactCallerContext, callSessionActionRpc, prepareAccountRoleOverrides, readRawRoleSettings, mutateRawAccountSettings, readReadyAccountRoleOverrides, readRoleSources, resolveActionCallerSession, resolveAgentStartContext, resolveServerRequestHeaders, resolveTransportForSession, roleAccountLifetimeToken, roleAccountScopeKey, roleArtifactStore, sessionList, sessionRead, readAccountRoleOverrides }, () => readEffectiveDeps?.() ?? actionDeps);
  const { sessionUsageLimitWaitResumeEnable, sessionUsageLimitWaitResumeCancel, sessionUsageLimitCheckNow, sessionUsageLimitSwitchAccountNow, sessionUsageLimitConsumeResetCredit } = createCliUsageLimitRecoveryActionDeps(params, { callMachineAction, callSessionRpcForTransport, normalizeStringValue, readTransportSessionOwnerMetadata, resolveTransportForSession, sessionRpcAuthority });
  const promptsDeps = createCliPromptsActionDeps(params, { approvalsStore, callMachineAction, callSessionActionRpc, notSupported, projectHomeId, promptLibraryStoreForContext, skillRulesForContext, readCurrentMachineControlIdentity, requireLocalPromptActionMachine, resolveServerRequestHeaders, resolveTransportForSession,
    readRegistryAppEnvironment: readOpenedDeploymentEnvironment,
  });
  const { sessionVendorPluginCatalogList, sessionSkillCatalogList } = createCliSessionCatalogActionDeps(params, { callSessionRpcForTransport, readCurrentMachineControlIdentity, readTransportSessionOwnerMetadata, resolveTransportForSession });
  const { sessionConfigOptionSet, sessionConfigOptionChoices, sessionExchangePrepare, sessionExchangeControl, sessionTurnCancel, sessionCompact, sessionRuntimeRefresh, sessionStop, sessionControlSwitch, sessionModeSet, sessionConnectedServicesAuthSet, sessionConnectedServicesAuthOptions } = createCliControlActionDeps(params, { callMachineAction, readServerFeaturesSnapshot, resolveServerRequestHeaders, resolveTransportForSession, withProjectHome });
  const { homeRuntimeTaskRpc, prepareLocalServiceStartApproval, runtimeActionExecute } = createCliLocalServiceActionDeps(params, {
    callMachineAction, projectHomeId, projectHomeAdmission, withProjectHome, executionRunActionFailure,
  });
  const { sessionTerminalComposerClear, sessionPendingInputInterruptAndRun, sessionPendingRequeue, sessionPendingActionSet, sessionPendingWithdraw, sessionPendingMarkHandled, sessionPendingDismiss, sessionPendingSendAsNew, sessionPendingResetStartSet, sessionPendingResetStartCancel } = createCliPendingActionDeps(params, { assertProjectRequesterCurrent, callResolvedSessionRpc, executionRunActionFailure, projectHomeAdmission, readServerFeaturesSnapshot, resolveServerRequestHeaders, withProjectHome });
  const tasksDeps = createCliTasksActionDeps(params, { homeAccountId, resolveServerRequestHeaders, todoHomeBaseUrl, todoHomeServerId, actionHomeId,
    readWorkflowActionReplayPolicy: workflowFamily.readWorkflowActionReplayPolicy,
    readDeps: () => readEffectiveDeps?.() ?? actionDeps });
  const { sessionUpdatePost, sessionManagerSet, sessionOrganizationPinSet, sessionAttentionSet, sessionApprovalReviewerSet, prepareSessionStateFieldApproval, sessionStateFieldSet, currentSessionPresentationApply } = createCliMetadataActionDeps(params, { artifactAction: artifactsDeps.artifactAction!, publishReturnedItem: artifactsDeps.publishReturnedItem, recordArtifactReturn: artifactsDeps.recordArtifactReturn, callSessionActionRpc, executionRunActionFailure, isSameActionHomeId, normalizeStringValue, prepareSourceKeyAfterCommit, projectHomeId, readAccountSettings: roleSettingsProvider.getAccountSettings, readServerFeaturesSnapshot, resolveServerRequestHeaders, resolveTransportForSession, withProjectHome });
  const launchProfilesDeps = createCliLaunchProfilesActionDeps(params, { artifactCallerContext, projectAccountAdmission, roleArtifactStore });
  const { sessionModelUnarm, sessionModelSet } = createCliSessionModelActionDeps(params, { projectHomeId, resolveServerRequestHeaders });
  const agentCatalogDeps = createCliAgentCatalogActionDeps(params, { todoHomeBaseUrl });
  const { sessionDelete, sessionOpen, sessionFork, sessionContinueWithReplay, sessionRollback, checkpointCodeRollback, sessionContinuationInspect, sessionAgentTransition, sessionArchiveSet } = createCliSessionLifecycleActionDeps(params, { callMachineAction, callResolvedSessionRpc, callSessionRpcForTransport, sessionRpcAuthority, normalizeStringValue, notSupported, readCurrentMachineControlIdentity, readTransportSessionOwnerMetadata, readTransportSessionOwnerMetadataForResume, resolveServerRequestHeaders, resolveTransportForSession, resumeInactiveSessionTransport,
    sessionStop: input => (readEffectiveDeps?.() ?? actionDeps).sessionStop!(input),
  });
  const { sessionHandoffTargetReplacementApprovalPreflight, sessionHandoffStart, sessionHandoffStatusGet, sessionHandoffPrepareTargetResume, sessionWorkspaceReturn } = createCliSessionHandoffActionDeps(params, { callMachineAction, notSupported, resolveTransportForSession });
  const { sessionStatusGet, sessionWorkStateGet, sessionWaitIdle } = createCliSessionStatusActionDeps(params, { assertProjectRequesterCurrent, callMachineAction, callResolvedSessionRpc, executionRunActionFailure, homeAccountId, isSameActionHomeId, projectAccountAdmission, projectHomeId, projectRowsAuthority, readServerFeaturesSnapshot, resolveProjectHomeIdentity, resolveServerRequestHeaders, withProjectHome, machinesAgentsList: machineInventoryDeps.machinesAgentsList!, readHomeDomainAction: () => (readEffectiveDeps?.() ?? actionDeps).homeDomainAction });
  const workspaceSyncDeps = createCliWorkspaceSyncActionDeps(params, { actionHomeId, callMachineAction, dispatchOriginalAccountMachineAction, normalizeStringValue, notSupported, projectHomeAdmission, projectHomeId, readProjectRows, readRecord, resolveProjectHomeIdentity });































  const openPrivateLabel = createCliPrivateLabelActionOpener(params.credentials?.token === params.token ? params.credentials : null);
  const externalSessionTransportParams = params.credentials ? {
    credentials: params.credentials,
    dispatchOriginalAccountMachineAction,
    serverId: params.serverId ?? configuration.activeServerId,
    serverHttpBaseUrl: params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
    resolveSessionMachineId: async (sessionId: string, signal?: AbortSignal) => {
      const transport = await resolveTransportForSession(sessionId, signal);
      return transport.ok ? normalizeStringValue(readTransportSessionOwnerMetadata(transport)?.machineId) : null;
    },
  } : null;
  // Names the computer's owner and the person's access, which the person's App confirms to the Home with its start.
  const previewRequesterAppStart: NonNullable<ActionExecutorDeps['buildApprovalPreview']> = async ({ context, defaultPreview }) => {
    const target = context.externalActionTarget;
    const { machineAccessAction } = readEffectiveDeps?.() ?? actionDeps;
    if (target?.kind !== 'machine' || !context.runtimeAccountId || !machineAccessAction) return executionRunActionFailure('target_unavailable');
    const [{ MachineAccessGrantsListResultV1Reader }, { projectRequesterSessionCredentialDisclosure }] = await Promise.all([
      import('@happier-dev/protocol/machines/machineAccessV1'),
      import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1')]);
    const access = await machineAccessAction({ actionId: 'machines.access.grants.list', context,
      input: { serverId: projectHomeId, machineId: target.machineId, includeAccessClass: true },
      ...(context.signal ? { signal: context.signal } : {}) });
    const failure = readActionFailureEnvelope(access);
    if (failure) return failure;
    const selected = MachineAccessGrantsListResultV1Reader.safeParse(access);
    if (!selected.success || 'kind' in selected.data || selected.data.machineId !== target.machineId) {
      return executionRunActionFailure('target_unavailable');
    }
    const { custodian, access: { effectiveAccessClass } } = selected.data;
    return { ...defaultPreview, requesterCredentialDisclosure: {
      ...projectRequesterSessionCredentialDisclosure({ disposition: 'ordinary_requester', accountId: context.runtimeAccountId,
        custodian, machineId: target.machineId, effectiveAccessClass }),
      ...(context.scopedRequesterSessionStart ? { fullSignIn: false } : {}),
      effectiveAccessClass } };
  };
  const actionDeps: CliActionDeps = {
    readReviewManagedDefaults: async (selection, context) => {
      const policyDefaults = getOrganizationPolicySessionDefaults(configuration.organizationPolicy);
      const requester = readRequesterAccountActionContext(context.externalActionExecutionAuthorization);
      const credentials = requester?.credentials ?? params.savedSecretOperationContext?.credentials ?? params.credentials;
      if (!credentials) return { policyDefaults };
      const loader = createCliManagedSessionDefaultsContextLoader({
        credentials, serverId: params.serverId ?? configuration.activeServerId, serverIdentityId: params.serverIdentityId,
        serverHttpBaseUrl: requester?.serverHttpBaseUrl ?? params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
        signal: context.signal, context,
        externalActionMachineInstallationId: params.externalActionMachineInstallationId,
        externalActionMachineRequestPrivateKey: params.externalActionMachineRequestPrivateKey,
      });
      const operation = requester?.savedSecretOperationContext ?? params.savedSecretOperationContext;
      const readRaw = canReadPrivateSessionDefaults(credentials, context) && !operation?.settingsWithheld
        ? (requester ? createRoleSettingsCustody(requester.savedSecretOperationContext).readRawRoleSettings : readRawRoleSettings) : undefined;
      const [defaults, member] = await Promise.all([
        loadManagedSessionDefaultsContextV1({ ...selection, policyDefaults }, loader),
        readRaw?.({ requireCurrentNetwork: true, signal: context.signal }).then(
          raw => ({ settings: projectStoredAccountLeveledSettingsV1(raw) }),
          (error: unknown) => ({ failure: parseActionExecuteFailure(error) ?? ({ ok: false, error: 'account_settings_content_unavailable',
            errorCode: 'account_settings_content_unavailable', effectAttempted: false } satisfies ActionExecuteFailure) })),
      ]);
      context.signal?.throwIfAborted();
      return { ...defaults.context,
        ...(member && 'settings' in member ? { memberDefaults: { ...defaults.context.memberDefaults, settings: member.settings } } : {}),
        ...(member && 'failure' in member ? { readFailures: { ...defaults.context.readFailures, member: ActionExecuteFailureSchema.parse(member.failure) } } : {}) };
    },
    actionAutomations: homeCredentials && workflowFamily.actionAutomationChecks
      ? createCliActionAutomationPortV1({ token: homeCredentials.token,
        serverHttpBaseUrl: params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
        isCredentialCurrent: params.isCredentialCurrent,
        resolveServerFeaturesSnapshot: params.resolveServerFeaturesSnapshot,
        checks: workflowFamily.actionAutomationChecks })
      : notEvaluatedActionAutomationPortV1,
    prepareNativeGoalOwner,
    prepareSessionInitialAutomations,
    machinePresetPrepare: params.machinePresetPrepare,
    machinePresetArchive: params.machinePresetArchive,
    privateLabelOpen: async (request, context) => {
      if (context.serverId && !await isSameActionHomeId(context.serverId)) return null;
      if (params.isCredentialCurrent && !await params.isCredentialCurrent()) {
        throw Object.assign(new Error('The Account credential is no longer current.'), { code: 'action_account_scope_changed' });
      }
      return await openPrivateLabel(request, context);
    },
    prepareApprovalExecutionOriginContext: async ({ targetSessionId: requestedSessionId, signal, admittedSessionProfileId }) => {
      // Work outside a Session has no Session to look for.
      const targetSessionId = readCliActionBoundSessionId(requestedSessionId ?? '');
      // Session features can arrive after composition. Capture authenticated
      // Home identity at the existing origin boundary, without changing caller custody.
      const context = await enrichCliActionApprovalContext({
        serverIdentityId: params.serverIdentityId,
        machineId: localMachineId,
        fixedServerId: params.serverId ?? null,
        resolveServerFeaturesSnapshot: readServerFeaturesSnapshot,
      });
      const boundSessionId = readCliActionBoundSessionId(params.sessionId);
      const isBoundSession = Boolean(targetSessionId && targetSessionId === boundSessionId);
      let rawSession: Readonly<{ machineId?: unknown; host?: unknown; path?: unknown; projectKey?: unknown }> = params.rawSession ?? {};
      let metadata: Record<string, unknown> | null = isBoundSession
        ? params.getCurrentSessionMetadata ? params.getCurrentSessionMetadata() : readSessionLegacyMetadata(params)
        : null;
      let projectKey = isBoundSession
        ? normalizeStringValue(params.getCurrentSessionProjectKey?.() ?? params.rawSession?.projectKey) ?? undefined
        : undefined;
      if (!isBoundSession && targetSessionId && params.credentials) {
        const transport = await readApprovalOriginSessionTransport(targetSessionId, signal);
        if (transport.ok && transport.rawSession.id === targetSessionId) {
          rawSession = transport.rawSession;
          metadata = readTransportSessionOwnerMetadata(transport);
          projectKey = normalizeStringValue(transport.rawSession.projectKey) ?? undefined;
        }
      }
      const machineId = metadata ? readSessionOwnerLocality({ metadata, rawSession })?.machineId ?? null : null;
      const approvalProfileId = admittedSessionProfileId === undefined && context.serverIdentityId && metadata
        ? resolveSessionApprovalProfileReferenceV1(metadata) : null;
      let resolvedProfileId = admittedSessionProfileId ?? undefined;
      if (approvalProfileId && context.serverIdentityId) {
        try {
          const readProfile = readEffectiveDeps?.().readApprovalProfile ?? actionDeps.readApprovalProfile;
          const bound = await readProfile?.(approvalProfileId, signal ? { signal } as ActionExecutorContext : {} as ActionExecutorContext);
          if (bound?.resolution.status === 'available') {
            resolvedProfileId = bound.resolution.requestedId;
          }
        } catch {
          // Unavailable/unreadable profiles omit the profile subject without breaking origin preparation.
        }
      }
      return context.serverIdentityId ? { serverIdentityId: context.serverIdentityId,
        ...(machineId ? { defaultSessionMachineId: machineId } : {}),
        ...(machineId || projectKey || resolvedProfileId ? { automationSubjects: [
          ...(machineId ? [{ role: 'context' as const,
            subject: { kind: 'machine' as const, serverId: context.serverIdentityId, machineId } }] : []),
          ...(projectKey ? [{ role: 'context' as const,
            subject: { kind: 'project' as const, serverId: context.serverIdentityId, projectKey } }] : []),
          ...(resolvedProfileId ? [{ role: 'context' as const,
            subject: { kind: 'approvalProfile' as const, serverId: context.serverIdentityId, profileId: resolvedProfileId } }] : []),
        ] } : {}),
      } : {};
    },
    hasRequesterGitIdentity: async (turn, signal) => {
      const credentials = params.credentials;
      if (!credentials) return false;
      const read = async () => (await import('@/scm/requesterGitIdentity')).readRequesterSealedGitIdentity({ credentials, turn, ...(signal ? { signal } : {}) });
      return await (params.serverHttpBaseUrl ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, read) : read()) !== null;
    },
    readActionApprovalProfileId: async actionContext => {
      // Home bound this plugin child to the Session that started it: that Session's profile governs it.
      const context = actionContext.externalActionExecutionAuthorization?.binding.sessionPluginChild
        ? { ...actionContext, actionCaller: readInitiatingActionCallerV1(actionContext.actionCaller) } : actionContext;
      const callerSessionId = context.actionCaller?.kind === 'session'
        ? context.actionCaller.sessionId : context.defaultSessionId;
      const applies = context.actionCaller?.kind === 'session'
        || (typeof callerSessionId === 'string' && callerSessionId === params.sessionId
          && readCliActionBoundSessionId(callerSessionId) !== null);
      if (!applies) return undefined;
      const isDiscussionAnswerHost = context.actionCaller?.kind === 'host' && context.verifiedPersonDiscussionAnswer === true;
      const credentials = params.credentials;
      const readCaller = async () => {
        if (context.actionCaller?.kind === 'workflowRun' && credentials?.heldWorkflowRun
          && context.actionCaller.runId === credentials.heldWorkflowRun.runId && callerSessionId) {
          const { isSessionNamedByHeldWorkflowStart } = await import('@/daemon/workflows/heldWorkflowStepSession');
          if (isSessionNamedByHeldWorkflowStart(credentials, callerSessionId)) {
            const { resolveWorkflowAuthorizedSession } = await import('@/daemon/workflows/authorizedSession');
            return await resolveWorkflowAuthorizedSession({ credentials, sessionId: callerSessionId, signal: context.signal });
          }
        }
        return await resolveActionCallerSession(context);
      };
      const caller = await readCaller().catch(error => {
        if (!isDiscussionAnswerHost) throw error;
        context.signal?.throwIfAborted();
        return null;
      });
      if (!caller?.metadata) {
        if (isDiscussionAnswerHost) return undefined;
        return { ok: false, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' };
      }
      const causalPermissionAuthority = context.causalPermissionAuthority == null ? undefined
        : SessionInputCausalPermissionAuthorityV1Schema.safeParse(context.causalPermissionAuthority).data;
      const approvalProfileId = resolveSessionApprovalProfileReferenceV1(caller.metadata, causalPermissionAuthority);
      return {
        approvalProfileId,
        approvalProfileTeamOrGroupDerived: caller.metadata.approvalProfileTeamOrGroupDerived === true,
      };
    },
    readApprovalProfile: async (id, context) => {
      if (profileSettingsProvider.readAdmittedApprovalProfile) return profileSettingsProvider.readAdmittedApprovalProfile(id);
      if (workflowApprovalProfiles !== undefined) {
        const bound = bindApprovalProfileV1(workflowApprovalProfiles, id);
        if (bound.resolution.status !== 'available') throw createActionExecuteFailureError({
          ok: false, errorCode: 'approval_context_unavailable',
          error: "This Run couldn't read the approval profile chosen for this step.",
        });
        return bound;
      }
      const operation = params.savedSecretOperationContext;
      if (operation) {
        const read = () => readInvocationApprovalProfile(operation, id, context.signal);
        const caller = context.actionCaller;
        if (caller?.kind !== 'session' || context.approvalProfileId !== id) return read();
        return readSessionActionProfileOnce({ token: operation.credentials.token,
          serverHttpBaseUrl: operation.serverHttpBaseUrl, sessionId: caller.sessionId,
          requestId: context.actionRequestId ?? undefined }, id, read);
      }
      const read = () => readBoundCliApprovalProfile(profileSettingsProvider, id, context.signal, readColdApprovalProfile);
      try {
        return await (params.serverHttpBaseUrl ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, read) : read());
      } catch (error) {
        if (context.actionCaller?.kind !== 'host' || context.verifiedPersonDiscussionAnswer !== true) throw error;
        context.signal?.throwIfAborted();
        return bindApprovalProfileV1([], id);
      }
    },
    readSessionApprovalConsents: async context => {
      // F-2: the rows of the Session the host stamped as this call's caller, read with that Session's
      // Account credential. A Session host answers only its own bound Session. An Account host (the
      // daemon executing a Session's forwarded Action) stamps the caller only after matching the
      // turn witness to the Session its runtime capability is bound to. A selector, a default, an
      // origin or an input Session never chooses rows.
      const hostSessionId = readCliActionBoundSessionId(params.sessionId);
      const boundSessionId = context.actionCaller?.kind === 'session' ? context.actionCaller.sessionId : null;
      const credentials = params.credentials;
      if (!credentials || !boundSessionId || hostSessionId !== null && boundSessionId !== hostSessionId) return null;
      const accountId = readAccountIdFromToken(credentials.token);
      if (!accountId || context.runtimeAccountId !== undefined && context.runtimeAccountId !== accountId) return null;
      const store = () => createCredentialedAccountArtifactStore(credentials);
      // A requester's Session on someone else's Machine has no owner change feed here: read at admission.
      const read = async () => params.savedSecretOperationContext
        ? readSessionActionConsentOnce({ token: credentials.token, sessionId: boundSessionId, requestId: context.actionRequestId ?? undefined },
          async () => {
            const record = await loadSessionApprovalConsentsV1(store(), boundSessionId, context.signal);
            return { sessionId: boundSessionId, rows: record?.rows ?? [] };
          })
        : readHeldSessionApprovalConsents({ token: credentials.token, sessionId: boundSessionId, store });
      return await (params.serverHttpBaseUrl ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, read) : read());
    },
    resolveEnvironmentApprovalScope: params.resolveEnvironmentApprovalScope ?? deploymentStorageDeps.resolveEnvironmentApprovalScope,
    prepareDeploymentVersionSave: async ({ input, context, forApproval }) => {
      const denied = await admitAccountStorage(input.serverId, context);
      if (denied) return denied;
      const authorization = context.externalActionExecutionAuthorization;
      const store = authorization ? readRequesterDeploymentArtifactStore(authorization) : roleArtifactStore;
      if (!store) return executionRunActionFailure('deployment_content_unavailable');
      const serverId = authorization?.binding.serverIdentityId ?? projectHomeId;
      const path = `/v1/deployments/environments/${encodeURIComponent(input.environmentId)}?serverId=${encodeURIComponent(serverId)}&projection=approvalScope&versionDraft=${VERSION_DRAFT_SOURCE_PROJECTION_V1}`;
      const headers = (request: Parameters<ArtifactRequestAuthorizationHeaders>[0]) =>
        requireAccountStorageHeaders(context, DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, request);
      try {
        const response = await axios.get<unknown>(`${normalizeServerHttpBaseUrl(todoHomeBaseUrl)}${path}`, {
          headers: await headers({ method: 'GET', path }), signal: context.signal, validateStatus: () => true,
        });
        const scope = DeploymentApprovalEnvironmentResultV1Schema.safeParse(response.data);
        if (!scope.success) return executionRunActionFailure('deployment_access_denied');
        if (!scope.data.ok) return executionRunActionFailure(scope.data.error);
        const { draft: authoredDraft, ...operands } = input;
        let draft;
        if (authoredDraft) {
          const attributed = authoredDraft.pageEditor && (context.actionCaller?.kind === 'session' || context.surface === 'agent')
            ? await attributeAgentPageEditorDraft(authoredDraft, context) : authoredDraft;
          const prepared = DeploymentVersionDraftV1Schema.safeParse(attributed);
          if (!prepared.success) return executionRunActionFailure('deployment_content_unavailable');
          draft = prepared.data;
        } else {
          const visitor = await context.readWorkflowVisitorVersionChoices?.(input);
          if (!visitor) return { input: operands };
          const ref = visitor.content;
          const opened = await withProjectHome(() => store.read(ref.artifactId, {
            signal: context.signal, prepareRecipients: false, includeSharedAudience: false,
          }));
          const current = readDeploymentArtifactContentV1<DeploymentVersionDraftV1>({
            contentArtifactId: ref.artifactId, contentHeaderVersion: ref.headerVersion, contentBodyVersion: ref.bodyVersion,
          }, opened, DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, DeploymentVersionDraftV1Schema);
          if (!current.ok) return { input: operands };
          const existingIds = new Set(current.content.choices.map(({ id }) => id));
          const missing = visitor.choices.filter(({ id }) => !existingIds.has(id));
          if (missing.length === 0) return { input: operands };
          draft = { ...current.content, choices: [...current.content.choices, ...missing] };
        }
        const { environment } = scope.data;
        if (environment.id !== input.environmentId || !environment.projectOwner) return executionRunActionFailure('deployment_access_denied');
        const header = nameArtifactProjectSourceV1(
          { kind: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, environmentId: input.environmentId, title: draft.title ?? '' },
          environment.projectSourceId, environment.projectOwner, authorization?.binding.accountId ?? homeAccountId ?? undefined,
        );
        const written = await withProjectHome(() => store.createUnlessPlain({
          ...(authorization ? { artifactId: createDeploymentEnvironmentContentArtifactIdV1({
            ...authorization.binding, environmentId: input.environmentId,
          }) } : {}),
          header,
          body: JSON.stringify(draft), signal: context.signal, authorizationHeaders: headers,
          versionEnvironmentId: input.environmentId,
        }, forApproval));
        return { input: written ? { ...operands, content: { artifactId: written.artifactId, ...written.revision } }
          : { ...operands, draft } };
      } catch (error) {
        return readActionFailureEnvelope(error) ?? executionRunActionFailure('deployment_content_unavailable');
      }
    },
    deploymentTelemetrySet: params.deploymentTelemetrySet ?? (async (input, context) => {
      const actionId = DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1;
      const explicitTarget = readExplicitDeploymentTarget(context);
      const execution = await dispatchOriginalDeploymentRoot(actionId, input, context, () =>
        resolveDeploymentEnvironmentExecutionMachineIdV1(actionId, input, {
          ...(explicitTarget?.kind === 'machine' ? { explicitMachineId: explicitTarget.machineId } : {}),
          readEnvironmentController: async request => {
            const loaded = await deploymentStorage('deployments.environments.get', request, context);
            if (isActionExecuteFailure(loaded)) return loaded;
            const opened = DeploymentEnvironmentGetResultV1Schema.parse(loaded);
            return opened.ok
              ? { ok: true, machineId: opened.environment.controllerMachineId }
              : executionRunActionFailure(opened.error);
          },
        }));
      if (!execution.ok) return execution;
      const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(execution.result);
      if (approval.success && approval.data.actionId === actionId) return approval.data;
      const output = DeploymentEnvironmentTelemetrySetSuccessV1Schema.safeParse(execution.result);
      return output.success ? output.data : executionRunActionFailure('invalid_action_output');
    }),
    ...(params.prepareDeploymentAction ? { prepareDeploymentAction: params.prepareDeploymentAction } : {}),
    ...(params.prepareDeploymentTeardown ? { prepareDeploymentTeardown: params.prepareDeploymentTeardown } : {}),
    ...(params.prepareDeploymentEnvironmentCreate ? { prepareDeploymentEnvironmentCreate: params.prepareDeploymentEnvironmentCreate } : {}),
    prepareHostReviewedChildren: async request => {
      if (request.actionId === SESSION_WORKSPACE_RETURN_PREPARE_ACTION_ID_V1 && params.readRequesterWorkspaceScope) {
        const [{ prepareEnrolledWorkspaceReturnChildren, prepareEnrolledWorkspaceReturn }, { projectManagedWorkspaceReturnFailure }] = await Promise.all([
          import('@/workspaces/sync/enrolledWorkspaceReturn'), import('@/workspaces/sync/managedWorkspaceReturn'),
        ]);
        const input = request.input as SessionWorkspaceReturnInputV1;
        try {
          const transport = await resolveTransportForSession(input.sessionId, request.context.signal,
            { actionId: request.actionId, context: request.context }, request.context.expectedSessionAddress);
          if (!transport.ok) {
            return projectManagedWorkspaceReturnFailure(executionRunActionFailure(transport.code), 'workspace.return.prepare');
          }
          const prepared = await prepareEnrolledWorkspaceReturnChildren({ sessionId: input.sessionId, machineId: input.machineId,
            metadata: readTransportSessionOwnerMetadata(transport), activeServerDir: configuration.activeServerDir,
            actionRequestId: request.context.actionRequestId ?? undefined, readRequesterWorkspaceScope: params.readRequesterWorkspaceScope });
          if (prepared) return { children: prepared.children, executeAdmittedAction: async ({ context }: Readonly<{ context: ActionExecutorContext }>) => {
            try {
              const accountId = readActionPrincipalAccountId(context) ?? readScmAccountScope();
              const prepare = () => prepareEnrolledWorkspaceReturn({ sessionId: input.sessionId,
                activeServerDir: configuration.activeServerDir, prepared,
                ...(context.hostReviewedChild ? { invokeReviewedChild: context.hostReviewedChild.invoke } : {}),
                ...(context.signal ? { signal: context.signal } : {}) });
              const result = await (accountId ? runWithScmAccountScope(accountId, prepare,
                context.externalActionExecutionAuthorization) : prepare());
              return 'ok' in result ? projectManagedWorkspaceReturnFailure(result, 'workspace.return.prepare')
                : { ok: true as const, result };
            } catch (error) { return projectManagedWorkspaceReturnFailure(error, 'workspace.return.prepare'); }
          } };
        } catch (error) { return projectManagedWorkspaceReturnFailure(error, 'workspace.return.prepare'); }
      }
      const { prepareCliManagedMachinePresetAuthoring } = await import('@/machines/managed/presetAuthoring');
      const presetAuthoring = await prepareCliManagedMachinePresetAuthoring(request, {
        credentials: params.credentials, serverUrl: todoHomeBaseUrl,
      });
      if (presetAuthoring) return presetAuthoring;
      if (request.actionId === PROJECT_SOURCE_MOVE_TO_TEAM_ACTION_ID_V1) {
        const { prepareCliProjectSourceTeamMove } = await import('./projectSourceTeamMove');
        const sourceMove = await prepareCliProjectSourceTeamMove(request, {
          accountId: homeAccountId,
          credentialAuthorityKind: readAuthTokenProvenance(decodeJwtPayload(params.token), { allowLegacyHome: true })?.provenance.kind ?? 'none',
          homeId: actionHomeId, serverHttpBaseUrl: todoHomeBaseUrl,
          readDeps: () => readEffectiveDeps?.() ?? actionDeps,
          isSameHomeId: isSameActionHomeId, assertCurrent: assertDeploymentReadCurrent,
          readArtifactContents: readAdmittedDeploymentArtifacts, headers: resolveAccountStorageHeaders,
        });
        if (sourceMove) return sourceMove;
      }
      const { prepareCliManagedProvisionerAdmission } = await import('@/machines/managed/provisionerAdmission');
      const refusal = await prepareCliManagedProvisionerAdmission(request, {
        credentials: params.credentials, serverUrl: todoHomeBaseUrl,
        managedMachineAction: (readEffectiveDeps?.() ?? actionDeps).managedMachineAction,
        machinePresetAction: (readEffectiveDeps?.() ?? actionDeps).machinePresetAction,
      });
      if (refusal) return refusal;
      const demand = request.machineRuntimeDemand;
      const usesAccountPending = request.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1
        && demand?.target.kind === 'session' && demand.target.sessionId === request.context.accountPendingSessionId;
      const wake = usesAccountPending ? null : await (await import('./cliActionDeps/managedMachineWake')).prepareCliManagedMachineWake(request, {
        localMachineId, reviewManagedExecForRemoteDispatch: params.reviewManagedExecForRemoteDispatch,
        provisionerAccount: { token: params.token, credentials: params.credentials, serverUrl: todoHomeBaseUrl },
        managedMachineAction: (readEffectiveDeps?.() ?? actionDeps).managedMachineAction,
        readSessionMachineId: async (target, context) => {
          // This installation already runs the enrolled step. Home checks the Session's committed placement at Pending admission.
          const enrolledRun = params.credentials?.pressedWorkflowRun;
          if (request.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 && enrolledRun
            && context.workflowSessionInput?.purpose === 'invocation' && context.workflowSessionInput.runId === enrolledRun.runId) return null;
          // The signed receiver has already resolved this exact Session's Machine.
          // Wake preparation consumes placement without opening owner metadata as the requester.
          if (context.externalActionExecutionAuthorization && context.externalActionTarget?.kind === 'session'
            && context.externalActionTarget.sessionId === target.sessionId && context.expectedSessionMachineId) {
            return context.expectedSessionMachineId;
          }
          if (target.sessionId === readCliActionBoundSessionId(params.sessionId)
            && !context.expectedSessionAddress && !context.externalActionExecutionAuthorization) {
            // A guest's Session starts its helper where it runs itself: that computer is awake, and the guest can't read it at the Home.
            if (context.sessionHelperAdmissionV1) return null;
            return await resolveCurrentSessionValue('machineId', context.signal);
          }
          const transport = await resolveTransportForSession(target.sessionId, context.signal,
            { actionId: request.actionId, context }, context.expectedSessionAddress);
          if (!transport.ok) return executionRunActionFailure(transport.code);
          // The Session's Home handles a recipient's wake through Account Pending.
          if (readSessionAccessProjectionRoleV1(transport.rawSession) === 'recipient'
            && (isOwnHomeMcpSessionSendV1(context.externalActionExecutionAuthorization?.binding)
              || (request.actionId === EXECUTION_RUN_ENSURE_ACTION_ID_V1 && readRecord(request.input).resume === true
                && context.surface === 'cli' && !context.externalActionExecutionAuthorization))) return null;
          return resolveSessionInputTargetMachineId({ rawSession: transport.rawSession,
            decryptedMetadata: readTransportSessionOwnerMetadata(transport) });
        },
      });
      if (wake) return wake;
      // The chosen Machine prepares and admits the Workflow. The requester reviews disclosure when required.
      if (request.actionId === WORKFLOW_RUN_START_ACTION_ID_V1
        && (params.requesterWorkflowStart || request.context.requesterReviewRequired)) {
        const capacity = request.context.agentStartWorkCapacityV1;
        const workflowRunWorkCapacityShareV1 = capacity?.requestedPlaces;
        if (capacity?.freePlaces === 0 && workflowRunWorkCapacityShareV1 === undefined) {
          const errorCode = 'work_capacity_exhausted';
          return { ok: false, effectAttempted: false, errorCode, error: readWorkflowOperationProblemCopyV1(errorCode).text,
            details: { code: errorCode, ...(capacity.workflowShares ? { workflowShares: capacity.workflowShares } : {}) } };
        }
        const requester = params.requesterWorkflowStart;
        if (!requester && workflowRunWorkCapacityShareV1 === undefined) return null;
        return {
          children: [],
          ...(requester ? { executeAdmittedAction: requester.execute } : {}),
          ...(workflowRunWorkCapacityShareV1 === undefined ? {} : { approvalPreview: { workflowRunWorkCapacityShareV1 } }),
        };
      }
      const family = selectsOwnReviewWorkflow(request.context, request.actionId, request.input)
        || isProvenStartOfSavedWorkflow(request.context.externalActionExecutionAuthorization, request.actionId, request.input)
        ? workflowFamilyForOwnSignIn() : workflowFamily;
      const workflow = await family.prepareWorkflowRunStartApproval(request, readEffectiveDeps?.() ?? actionDeps);
      if (workflow) return workflow;
      const prepared = request.actionId === 'projects.service.relocate'
        ? await (await import('@/daemon/local/services/actions/projectServiceMoveChildren')).prepareProjectServiceMoveChildren({ request: ProjectServiceRelocateInputV1Schema.parse(request.input),
            context: request.context, credentials: params.credentials, serverBaseUrl: todoHomeBaseUrl,
            inspectSetup: workspace => projectDeps.projectDefinitionAction!({ actionId: 'projects.inspect',
              input: { workspace: { serverId: workspace.serverId, machineId: workspace.machineId,
                workspaceId: workspace.id, rootPath: workspace.rootPath }, read: { kind: 'setup' } }, context: request.context }),
            readRelationshipStatuses: async machineId => {
              const { WorkspaceSyncStatusV1Schema } = await import('@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas');
              const response = await callMachineAction({ machineId, method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_LIST,
                request: {}, context: request.context, effectActionId: request.actionId,
                ...(request.context.signal ? { signal: request.context.signal } : {}) });
              const statuses = readRecord(response).statuses;
              return Array.isArray(statuses) ? statuses.map(value => WorkspaceSyncStatusV1Schema.parse(value)) : [];
            } })
        : await params.prepareHostReviewedChildren?.(request) ?? null;
      if (prepared && 'ok' in prepared) return prepared;
      return prepareDeploymentTargetEnablementRetention(request, { homeId: actionHomeId,
        managedMachineAction: (readEffectiveDeps?.() ?? actionDeps).managedMachineAction }, prepared);
    },
    ...(params.prepareDeploymentTemplateInstantiation ? { prepareDeploymentTemplateInstantiation: params.prepareDeploymentTemplateInstantiation } : {}),
    deploymentMoveToRepository: params.deploymentMoveToRepository ?? (async (input, context) => {
      const actionId = 'deployments.environments.moveToRepository';
      const execution = await dispatchOriginalDeploymentRoot(actionId, input, context,
        () => resolveDeploymentMoveToRepositoryExecutionMachineIdV1(input,
          workspace => readRepositoryWorkspaceMachine(workspace, context, actionId)));
      if (!execution.ok) return execution;
      const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(execution.result);
      if (approval.success && approval.data.actionId === actionId) return approval.data;
      const output = DeploymentMoveToRepositoryResultV1Schema.safeParse(execution.result);
      return output.success ? output.data : executionRunActionFailure('invalid_action_output');
    }),
    deploymentTemplateInstantiate: params.deploymentTemplateInstantiate ?? (async (input, context) => {
      const actionId = 'deployments.templates.instantiate';
      const execution = await dispatchOriginalDeploymentRoot(actionId, input, context, () => resolveDeploymentTemplateExecutionMachineIdV1(input, async request => {
        const loaded = await deploymentStorage('deployments.environments.get', request, context);
        return isActionExecuteFailure(loaded) ? loaded : DeploymentEnvironmentGetResultV1Schema.parse(loaded);
      }, request => readRepositoryWorkspaceMachine(request.workspace, context, actionId)));
      if (!execution.ok) return execution;
      const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(execution.result);
      if (approval.success && approval.data.actionId === actionId) return approval.data;
      const output = DeploymentTemplateInstantiateResultV1Schema.safeParse(execution.result);
      return output.success ? output.data : executionRunActionFailure('invalid_action_output');
    }),
    deploymentPrepare: params.deploymentPrepare ?? createPrepareDeployment({ serverId: projectHomeId,
      serverIdentityId: params.serverIdentityId, serverHttpBaseUrl: todoHomeBaseUrl,
      machineId: localMachineId,
      credentials: params.credentials, isCredentialCurrent: params.isCredentialCurrent,
      readWorkspaceRows: readAdmittedProjectRows,
      readSource: (input, context) => (readEffectiveDeps?.() ?? actionDeps).projectSourcesRead!(input, context) }),
    deploymentTargetCheck: async (input, context, inspect) => {
      if ('brokerInspection' in input) return executionRunActionFailure('broker_signer_unavailable');
      const denied = await admitAccountStorage(input.serverId, context);
      if (denied) return denied;
      const accountId = context.externalActionExecutionAuthorization?.binding.accountId ?? homeAccountId;
      if (!accountId) return executionRunActionFailure('not_authenticated');
      const homeId = await resolveProjectHomeIdentity();
      if ('hostedCredential' in input) {
        const path = DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1;
        const body = { ...input, serverId: homeId };
        const response = await axios.request({ method: 'POST', url: `${normalizeServerHttpBaseUrl(todoHomeBaseUrl)}${path}`,
          data: body, signal: context.signal, validateStatus: () => true,
          headers: await requireAccountStorageHeaders(context, DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1, { method: 'POST', path, body }) });
        await assertDeploymentCredentialCurrent(context);
        if (isActionExecuteFailure(response.data)) return response.data;
        const parsed = DeploymentTargetCheckResultV1Schema.safeParse(response.data);
        return parsed.success ? parsed.data : executionRunActionFailure('deployment_target_role_unavailable');
      }
      const authorization = context.externalActionExecutionAuthorization;
      if (authorization && 'credentialId' in authorization.binding
        && authorization.binding.accountEncryptionMode === 'e2ee'
        && !readRequesterDeploymentArtifactStore(authorization)) {
        return apiTokenEncryptionAccessRequired();
      }
      const { checkDeploymentTargetV1, readDeploymentTargetV1 } = await import('@happier-dev/deployments');
      return checkDeploymentTargetV1(input, {
        accountId, inspect, assertCurrent: () => assertDeploymentCredentialCurrent(context),
        readSource: (sourceId) => actionDeps.projectSourcesRead!({ serverId: input.serverId, sourceId }, context),
        async readEnvironment(environmentId) {
          const result = await deploymentStorage(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, { serverId: input.serverId, environmentId }, context);
          return isActionExecuteFailure(result) ? result : DeploymentEnvironmentGetResultV1Schema.parse(result);
        },
        async readTarget() {
          const { readCurrentContributionRegistry } = await import('@/agent/catalog/snapshot');
          const registry = readCurrentContributionRegistry();
          return { target: readDeploymentTargetV1({ kind: 'plugin', contribution: input.target }, registry.deploymentTargets),
            manifests: registry.activationTargets };
        },
        async list(scope, selection, cursor) {
          const path = '/v1/deployments/targets/list';
          const body = { serverId: homeId, scope, selection, ...(cursor ? { cursor } : {}) };
          const response = await axios.request({ method: 'POST', url: `${normalizeServerHttpBaseUrl(todoHomeBaseUrl)}${path}`,
            data: body, signal: context.signal, validateStatus: () => true,
            headers: await requireAccountStorageHeaders(context, DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1, { method: 'POST', path, body }) });
          return DeploymentTargetLinksListResultV1Schema.parse(response.data);
        },
        artifact: link => readAdmittedDeploymentArtifact(link.contentArtifactId, context),
        artifacts: links => readAdmittedDeploymentArtifacts(links.map(link => link.contentArtifactId), context),
      });
    },
    deploymentBackupAction: async (actionId, input, context) => {
      const execution = await dispatchDeploymentBackupTarget(actionId, input, context);
      if (!execution.ok) return execution;
      const control = readDeploymentBackupRelayControl(actionId, execution.result);
      if (control) return control;
      const output = DeploymentBackupActionResultSchemasV1[actionId].safeParse(execution.result);
      return output.success ? output.data as DeploymentBackupActionResultV1<typeof actionId>
        : executionRunActionFailure('invalid_action_output');
    },
    deploymentRestore: async (input, context) => {
      const execution = await dispatchDeploymentBackupTarget(DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, input, context);
      if (!execution.ok) return execution;
      const control = readDeploymentBackupRelayControl(DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, execution.result);
      if (control) return control;
      const output = DeploymentBackupRestoreResultV1Schema.safeParse(execution.result);
      return output.success ? output.data : executionRunActionFailure('invalid_action_output');
    },
    projectReadinessRead: async (input, context) => {
      const execution = await dispatchOriginalDeploymentRoot('projects.readiness.read', input, context, async () =>
        isSameActionHomeId(input.serverId)
          ? { ok: true, machineId: input.machineId }
          : executionRunActionFailure('server_scope_mismatch'));
      if (!execution.ok) return execution;
      const output = ProjectReadinessReadResultV1Schema.safeParse(execution.result);
      return output.success ? output.data : executionRunActionFailure('invalid_action_output');
    },
    deploymentReadArtifactHeaders: createDeploymentArtifactHeaderReader({ serverHttpBaseUrl: todoHomeBaseUrl, assertCurrent: assertDeploymentReadCurrent,
      ...(roleArtifactStore ? { artifacts: roleArtifactStore } : {}) }),
    // A committed Permissions Save delivers the Environment's content to its Source audience.
    deploymentAction: withLazyDeploymentRecipientDelivery(async (actionId, input, context, hostChild) => {
      if (actionId === DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1 && 'hostedEvents' in input
        && input.hostedEvents !== undefined) return deploymentStorage(actionId, input, context);
      if (actionId === 'deployments.environments.get') {
        const { executeOpenedDeploymentEnvironmentGetForHost } = await import('@/deployments/readEnvironmentForHost');
        const opened = await executeOpenedDeploymentEnvironmentGetForHost(input, context, {
          readMetadata: async request => {
            await assertDeploymentReadCurrent(request.context);
            const loaded = await deploymentStorage('deployments.environments.get', {
              serverId: request.serverId,
              environmentId: request.environmentId,
              ...(request.linkCoordinatesForPlugin === undefined ? {} : { linkCoordinatesForPlugin: request.linkCoordinatesForPlugin }),
            }, request.context);
            const parsed = DeploymentEnvironmentGetResultV1Schema.safeParse(loaded);
            if (!parsed.success || !parsed.data.ok) {
              const code = 'errorCode' in loaded ? loaded.errorCode : parsed.success && !parsed.data.ok ? parsed.data.error : 'invalid_action_output';
              throw Object.assign(new Error(code), { code });
            }
            return parsed.data;
          },
          open: openDeploymentArtifact,
          assertCurrent: assertDeploymentReadCurrent,
        });
        if (opened) return opened;
      }
      if (params.deploymentAction) return params.deploymentAction(actionId, input, context, hostChild);
      if (actionId === DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1) {
        const authored = DeploymentEnvironmentCreateIntentInputV1Schema.safeParse(input);
        if (authored.success && authored.data.preview) {
          const execution = await dispatchOriginalDeploymentRoot(actionId, input, context, async () => {
            const selected = await resolveDeploymentPreviewExecutionMachineIdV1(authored.data, {
              listEnvironments: query => deploymentStorage('deployments.environments.list', query, context),
              async readTemplateController() {
                const loaded = await deploymentStorage('deployments.environments.get', {
                  serverId: authored.data.serverId, environmentId: authored.data.preview!.templateEnvironmentId }, context);
                if (isActionExecuteFailure(loaded)) return loaded;
                const result = DeploymentEnvironmentGetResultV1Schema.parse(loaded);
                return result.ok ? { ok: true, machineId: result.environment.controllerMachineId }
                  : executionRunActionFailure(result.error);
              },
            });
            if (!selected.ok) return selected;
            const target = resolveExternalActionMachineTarget({ actionId, rawInput: input,
              target: readExplicitDeploymentTarget(context), ownerMachineId: selected.machineId, context });
            return target.kind === 'rejected' ? target.execution : selected;
          });
          if (!execution.ok) return execution;
          const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(execution.result);
          if (approval.success && approval.data.actionId === actionId) return approval.data;
          const output = DeploymentActionOutputSchemasV1[actionId].safeParse(execution.result);
          return output.success ? output.data : executionRunActionFailure('invalid_action_output');
        }
        if (authored.success && authored.data.controllerMachineId) {
          const controllerMachineId = authored.data.controllerMachineId;
          const execution = await dispatchOriginalDeploymentRoot(actionId, input, context, async () => {
            const target = resolveExternalActionMachineTarget({ actionId, rawInput: input,
              target: readExplicitDeploymentTarget(context), ownerMachineId: controllerMachineId, context });
            return target.kind === 'rejected' ? target.execution : { ok: true, machineId: controllerMachineId };
          });
          if (!execution.ok) return execution;
          const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(execution.result);
          if (approval.success && approval.data.actionId === actionId) return approval.data;
          const output = DeploymentActionOutputSchemasV1[actionId].safeParse(execution.result);
          return output.success ? output.data : executionRunActionFailure('invalid_action_output');
        }
      }
      const authorization = context.externalActionExecutionAuthorization;
      const contributedMachineChild = context.actionCaller?.kind === 'plugin'
        && authorization?.binding.actionId === ACTION_INVOKE_ACTION_ID_V1
        && authorization.binding.target.kind === 'machine';
      if (authorization?.requesterAccountExecutor && (contributedMachineChild
        || isDeploymentObservationReadActionIdV1(actionId) && isDeploymentTargetLinkActionIdV1(authorization.binding.actionId))) {
        // Machine ingress supplies the private native executor. Its explicit
        // deploymentAction above ends delegation; retain the signed caller and
        // custody instead of re-entering controller placement from the SDK.
        const execution = await authorization.requesterAccountExecutor.execute(actionId, input, context);
        return execution.ok ? DeploymentActionOutputSchemasV1[actionId].parse(execution.result) : execution;
      }
      if (actionId === DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1 && (!('projection' in input) || input.projection === undefined
        || input.projection === 'investigation' || input.projection === 'previewHead' || input.projection === 'previewStatus')) {
        const { projection, ...address } = DeploymentActionInputSchemasV1[actionId].parse(input);
        try {
          const read = await deploymentStorage(actionId, address, context);
          if ('errorCode' in read) return read;
          const receipt = DeploymentReceiptGetResultV1Schema.parse(read);
          if (!receipt.ok) return receipt;
          if (projection === 'previewHead') {
            const { readDeploymentPreviewHeadForHost } = await import('@/deployments/readPreviewStatusForHost');
            return await readDeploymentPreviewHeadForHost(receipt, context, {
              readEnvironment: environmentId => readOpenedDeploymentEnvironment(environmentId, context, address.serverId),
              open: openDeploymentArtifact, assertCurrent: assertDeploymentReadCurrent,
            });
          }
          if (projection === 'previewStatus') {
            const { readDeploymentPreviewStatusForHost } = await import('@/deployments/readPreviewStatusForHost');
            const { readRetainedDeploymentEnvironmentForHost } = await import('@/deployments/readEnvironmentForHost');
            return await readDeploymentPreviewStatusForHost(address, receipt, context, {
              readEnvironment: async environmentId => {
                await assertDeploymentReadCurrent(context);
                return readRetainedDeploymentEnvironmentForHost({ environmentId, context }, deploymentEnvironmentReadHost(address.serverId));
              },
              open: openDeploymentArtifact, assertCurrent: assertDeploymentReadCurrent,
              listDomains: (environmentId, cursor) => deploymentStorage('deployments.domains.list', {
                serverId: address.serverId, environmentId, ...(cursor ? { cursor } : {}),
              }, context),
            });
          }
          const { readDeploymentReceiptActionFactsV1 } = await import('@happier-dev/deployments/contracts/v1');
          return await readDeploymentReceiptActionFactsV1(receipt, { ...address, ...(projection === undefined ? {} : { projection }) }, deployment =>
            openDeploymentReceiptForHost(deployment, context, { open: openDeploymentArtifact, assertCurrent: assertDeploymentReadCurrent }));
        } catch (error) {
          return projectDeploymentException(error, context);
        }
      }
      if (actionId === DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1 && 'mode' in input && input.mode === 'preview'
        && 'defaultsFor' in input && input.defaultsFor === 'alerts' && getActionSpec(actionId).safetyForInput?.(input) === 'safe') {
        if (!params.credentials) return executionRunActionFailure('client_required');
        try {
          const { prepareCliDeploymentAlertDefaults } = await import('./cliActionDeps/deploymentDefaults');
          return await prepareCliDeploymentAlertDefaults(input, context, {
            credentials: params.credentials, serverId: input.serverId, serverHttpBaseUrl: todoHomeBaseUrl,
            ...(params.savedSecretOperationContext ? { savedSecretOperationContext: params.savedSecretOperationContext } : {}),
            readEnvironment: () => deploymentStorage('deployments.environments.get', {
              serverId: input.serverId, environmentId: input.environmentId,
            }, context),
            assertCurrent: assertDeploymentReadCurrent, open: openDeploymentArtifact,
            async headers(readContext, actionId, request) {
              const headers = await resolveAccountStorageHeaders(readContext, actionId, request);
              if (!headers) throw createExternalActionHeaderRefusalError();
              return headers;
            },
          });
        } catch (error) {
          return projectDeploymentFailure(error instanceof Error && 'code' in error && typeof error.code === 'string'
            ? error.code : 'deployment_content_unavailable', error);
        }
      }
      if (actionId === 'deployments.publish.prepare') {
        const selected = DeploymentActionInputSchemasV1[actionId].parse(input);
        // The original-root owner decides which callers may dispatch, including installed Workflow Runs.
        const execution = await dispatchOriginalDeploymentRoot(actionId, selected, context,
          async () => ({ ok: true, machineId: selected.machineId }));
        if (!execution.ok) return execution;
        const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(execution.result);
        if (approval.success && approval.data.actionId === actionId) return approval.data;
        const output = DeploymentActionOutputSchemasV1[actionId].safeParse(execution.result);
        return output.success ? output.data : executionRunActionFailure('invalid_action_output');
      }
      const spec = getActionSpec(actionId);
      const placement = resolveActionExecutionPlacementForInput(spec, input, context.actionCaller, context.surface ?? 'cli');
      if (!isDeploymentEnvironmentPlacementActionV1(actionId, input, placement, { canPrepareAccountBindings: true })) {
        return deploymentStorage(actionId, input, context);
      }
      const requesterPlacement: RequesterDeploymentPlacementContext = context;
      if (actionId === DEPLOYMENT_CANCEL_ACTION_ID_V1 && 'environmentId' in input
        && requesterPlacement[requesterDeploymentHomeStop]?.environmentId === input.environmentId) {
        return deploymentStorage(actionId, input, context);
      }
      let opened: ReturnType<typeof DeploymentEnvironmentGetResultV1Schema.parse> | undefined;
      const explicitTarget = readExplicitDeploymentTarget(context);
      const selected = await resolveDeploymentEnvironmentExecutionPlacementV1(actionId, input, {
        ...(explicitTarget?.kind === 'machine' && actionId !== DEPLOYMENT_HEALTH_CURRENT_ACTION_ID_V1
          ? { explicitMachineId: explicitTarget.machineId } : {}),
        readEnvironmentController: async request => {
          const loaded = await deploymentStorage('deployments.environments.get', request, context);
          if (isActionExecuteFailure(loaded)) return loaded;
          opened = DeploymentEnvironmentGetResultV1Schema.parse(loaded);
          if (!opened.ok) return executionRunActionFailure(opened.error);
          if (actionId === DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1) {
            const { resolveDeploymentBackupConfigurePlacementV1 } = await import('@happier-dev/deployments');
            return resolveDeploymentBackupConfigurePlacementV1(DeploymentActionInputSchemasV1[actionId].parse(input), opened,
              id => openDeploymentArtifact(id, context));
          }
          return { ok: true, machineId: opened.environment.controllerMachineId };
        },
      });
      if (!selected.ok) return selected;
      if (selected.machineId === null) return deploymentStorage(actionId, input, context);
      // The same original-root owner retains requester review for every controller dispatch.
      if (actionId === DEPLOYMENT_HEALTH_CURRENT_ACTION_ID_V1) {
        if (!opened?.ok) return executionRunActionFailure('invalid_action_output');
        const health = DeploymentActionInputSchemasV1[actionId].safeParse(input);
        if (!health.success) return executionRunActionFailure('invalid_parameters');
        // Settle placement before Home is asked to admit a read no Machine can serve.
        const placement = readDeploymentHealthCurrentPlacementFailure(health.data, opened.environment, opened.targetLinks);
        if (placement) return placement;
      }
      const machineId = selected.machineId;
      const execution = await dispatchOriginalDeploymentRoot(actionId, input, context, async () => ({ ok: true, machineId }));
      if (!execution.ok) {
        if (actionId === DEPLOYMENT_CANCEL_ACTION_ID_V1 && canRecordDeploymentStopWithoutControllerV1(execution))
          return deploymentStorage(actionId, input, context);
        return execution;
      }
      const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(execution.result);
      if (approval.success && approval.data.actionId === actionId) return approval.data;
      const output = DeploymentActionOutputSchemasV1[actionId].safeParse(execution.result);
      return output.success ? output.data : executionRunActionFailure('invalid_action_output');
    }, deploymentContentRecipientPorts),
    ...(params.readAdmittedInputTypeOptions ? { readAdmittedInputTypeOptions: params.readAdmittedInputTypeOptions } : {}),
    registryActionExecute: promptsDeps.registryActionExecute,
    randomUUID,
    homeRuntimeTaskRpc,
    ...(approvalsStore?.promptLibraryStore.organization ? { artifactFolders: approvalsStore.promptLibraryStore.organization,
      promptStacks: approvalsStore.promptLibraryStore.organization, skillRules: approvalsStore.skillRules } : {}),
    prepareLocalServiceStartApproval,
    preparePetImport: createCliPetImportPrepare(callMachineAction),
    browserProfileLoginsImport: async ({ input, context }) => {
      const rpc = (call: Readonly<{ machineId: string; method: string; input: unknown }>) => callMachineAction({ machineId: call.machineId,
        method: call.method, request: call.input, context, signal: context.signal, exactMachine: true,
        effectActionId: 'browser.profile.logins.import', timeoutMs: null });
      if (input.kind === 'cookies') return importBrowserProfileCookiesV1(input, rpc, context.signal);
      const activate = () => importCliSavedSecretPasskeysForOperation({ input, rpc, expectedScopeKey: roleAccountScopeKey,
        operationContext: params.savedSecretOperationContext, signal: context.signal });
      return params.serverHttpBaseUrl ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, activate) : activate();
    },
    runtimeActionExecute: createCliSimulatorRuntimeActionExecute({ callMachineAction, dispatchOriginalAccountMachineAction,
      isMachineActionServerScopeCurrent }, runtimeActionExecute),
    ...(approvalsStore ? { memoryLibrary: {
      serverId: actionHomeId,
      isSameServerId: isSameActionHomeId,
      store: approvalsStore.promptLibraryStore,
      storeForContext: context => promptLibraryStoreForContext(context,
        context.externalActionExecutionAuthorization?.binding.actionId ?? 'memory.remember') ?? approvalsStore.promptLibraryStore,
      randomId: randomUUID,
      readExposure: async (artifactId, context) => {
        if (!roleArtifactStore) throw Object.assign(new Error('memory_exposure_unavailable'), { code: 'memory_exposure_unavailable' });
        return withProjectHome(() => roleArtifactStore.readExposure(artifactId, { signal: context.signal,
          authorizationHeaders: async request => {
            const headers = resolveServerRequestHeaders(context, 'artifact.access.grants.list', request);
            if (!headers) throw Object.assign(new Error('execution_not_authorized'), { code: 'execution_not_authorized' });
            return { ...headers };
          } }));
      },
      readSession: async (ref, context) => {
        if (!params.credentials) throw createActionExecuteFailureError({ ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' });
        const templateParentActionId = readAdmittedBotTemplateParentActionIdV1(context);
        const requesterAccountId = templateParentActionId
          && context.externalActionExecutionAuthorization && 'credentialId' in context.externalActionExecutionAuthorization.binding
          ? context.externalActionExecutionAuthorization.binding.accountId : homeAccountId;
        if (!homeAccountId || await (templateParentActionId ? projectHomeAdmission : projectAccountAdmission)(ref.serverId, context)) {
          throw createActionExecuteFailureError({ ok: false, errorCode: 'session_target_unavailable', error: 'session_target_unavailable' });
        }
        const read = async () => {
          const { resolveSessionTransportContext } = await import("@/session/services/resolveSessionTransportContext");
          const target = await resolveSessionTransportContext({ reason: 'session-action', credentials: params.credentials!, idOrPrefix: ref.sessionId,
            serverFeaturesSnapshot: await readServerFeaturesSnapshot(),
            signal: context.signal, resolveAuthorizationHeaders: request => resolveServerRequestHeaders(context,
              context.externalActionExecutionAuthorization?.binding.actionId === 'memory.decision.save' ? 'memory.decision.save' : 'memory.remember', request) });
          if (!target.ok || target.sessionId !== ref.sessionId) throw createActionExecuteFailureError({ ok: false, errorCode: 'session_target_unavailable', error: 'session_target_unavailable' });
          // Legacy metadata is readable by recipients too. Only an explicit
          // canonical owner role can authorize this captured Account's private context.
          const raw = target.rawSession;
          if (raw.effectiveAccess === undefined && raw.share === undefined
            || readSessionAccessProjectionRoleV1(raw) !== 'owner'
            || raw.ownerAccountId !== undefined && raw.ownerAccountId !== requesterAccountId) {
            throw createActionExecuteFailureError({ ok: false, errorCode: 'session_target_unavailable', error: 'session_target_unavailable' });
          }
          const metadata = readTransportSessionOwnerMetadata(target);
          if (!metadata) throw createActionExecuteFailureError({ ok: false, errorCode: 'session_target_unavailable', error: 'session_target_unavailable' });
          const machineId = readSessionOwnerLocality({ metadata, rawSession: target.rawSession })?.machineId;
          return { metadata, revision: target.rawSession.metadataVersion, ...(machineId ? { machineId } : {}) };
        };
        return params.serverHttpBaseUrl ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, read) : read();
      },
      readInheritedContext: async (snapshot, context) => {
        if (!params.credentials) throw Object.assign(new Error('not_authenticated'), { code: 'not_authenticated' });
        const { readCliMemoryInheritedContext } = await import("./readCliMemoryInheritedContext");
        const read = () => readCliMemoryInheritedContext({ credentials: params.credentials!,
          serverId: actionHomeId, snapshot, context });
        return params.serverHttpBaseUrl ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, read) : read();
      },
      readScopeContext: async (target, context) => {
        if (!params.credentials) throw Object.assign(new Error('not_authenticated'), { code: 'not_authenticated' });
        if (target.scope === 'project' && await projectAccountAdmission(target.projectRef.serverId, context)) {
          throw Object.assign(new Error('project_context_access_denied'), { code: 'project_context_access_denied' });
        }
        if (!actionDeps.projectsContextUpdate || !actionDeps.projectSourcesRead || !actionDeps.projectSourcesUpdate) {
          throw Object.assign(new Error('project_context_unavailable'), { code: 'project_context_unavailable' });
        }
        const { readCliMemoryScopeContext } = await import("./readCliMemoryInheritedContext");
        const projectRef = target.scope === 'project'
          ? { ...target.projectRef, serverId: await resolveProjectHomeIdentity() } : null;
        const read = () => readCliMemoryScopeContext({ credentials: params.credentials!,
          serverId: projectRef?.serverId ?? todoHomeServerId, target: projectRef ? { scope: 'project', projectRef } : target, context,
          // The Account branch never invokes the Project-row port.
          readProjectRows: async () => {
            const refs = await readProjectRows({ kinds: ['workspace-ref'], serverId: projectRef!.serverId }, context.signal, context, 'memory.remember');
            const association = resolveProjectContextSourceV1({ projectRef: projectRef!, workspaceRefs: refs.workspaceRefs, organizationPresent: false });
            if (association.kind === 'source') return refs;
            const organization = await readProjectRows({ key: { kind: 'project-organization', ...projectRef! } }, context.signal, context, 'memory.remember');
            return { ...refs, organizations: organization.organizations, rows: [...refs.rows, ...organization.rows] };
          },
          projectsContextUpdate: actionDeps.projectsContextUpdate!, projectSourcesRead: actionDeps.projectSourcesRead!,
          projectSourcesUpdate: actionDeps.projectSourcesUpdate!,
        });
        return runWithServerHttpBaseUrl(todoHomeBaseUrl, read);
      },
      readArtifactHeaders: async (refs, context) => {
        const serverId = params.credentials?.requesterSessionCredentialScope?.serverId
          ?? params.serverId ?? configuration.activeServerId;
        if ((params.credentials?.requesterSessionCredentialScope || context.externalActionCredential
          || context.externalActionExecutionAuthorization)
          && (!isSameActionHomeId(serverId) || refs.some(ref => ref.serverId?.trim() && !isSameActionHomeId(ref.serverId)))) {
          throw Object.assign(new Error('server_target_mismatch'), { code: 'server_target_mismatch' });
        }
        const { withCliPromptLibraryArtifactReader } = await import("@/agent/prompts/library/resolveCliPromptStackSystemAppendBlocks");
        const addressed = refs.map(ref => ref.serverId && isSameActionHomeId(ref.serverId) ? { ...ref, serverId } : ref);
        return withCliPromptLibraryArtifactReader(async reader =>
          (await reader.readArtifactHeaders(addressed)).map(row => row?.header ?? null), {
          credentials: params.credentials, serverId, signal: context.signal,
        });
      },
    } } : {}),
    projectsWorkspaceUpdate: projectDeps.projectsWorkspaceUpdate,
    linkCreatedProjectSource: projectDeps.linkCreatedProjectSource,
    projectsWorkspaceForget: projectDeps.projectsWorkspaceForget,
    projectsServicesPin: projectDeps.projectsServicesPin,
    ...createCliProjectSourceActionDeps({
      serverHttpBaseUrl: todoHomeBaseUrl,
      admitAccount: admitAccountStorage,
      resolveRequestHeaders: resolveAccountStorageHeaders,
      prepareDeploymentRecipients: async ({ shares, ...input }, context) => {
        const ports = deploymentContentRecipientPorts(context, shares);
        if (!ports) return null;
        const { prepareProjectSourceDeploymentRecipientsV1 } = await import('@happier-dev/deployments');
        return prepareProjectSourceDeploymentRecipientsV1(ports, input, context);
      },
      versionMove: context => {
        const homeDomainAction = (readEffectiveDeps?.() ?? actionDeps).homeDomainAction;
        if (!roleArtifactStore || !homeDomainAction || context.externalActionCredential || context.externalActionExecutionAuthorization) return undefined;
        return {
          list: input => homeDomainAction({ actionId: DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, input, context, signal: context.signal }),
          open: (artifactId, options) => withProjectHome(() => roleArtifactStore.read(artifactId, options)),
        };
      },
      prepareTelemetryCollectorGrant: async (input, context, shares) => {
        if (!homeCredentials || !homeAccountId || !roleArtifactStore || context.externalActionCredential || context.externalActionExecutionAuthorization) return undefined;
        return withProjectHome(async () => {
          const mode = params.admittedAccountEncryptionMode ?? await createConnectedServiceCredentialApi(homeCredentials)
            .getAccountEncryptionMode({ usage: 'identity', signal: context.signal, throwOnTransportError: true });
          if (mode !== 'e2ee') return undefined;
          const { prepareSourceTelemetryCollectorGrantV1 } = await import('@happier-dev/deployments/telemetry');
          return prepareSourceTelemetryCollectorGrantV1(input, context, {
            accountId: homeAccountId,
            deploymentAction: deploymentStorage,
            readArtifacts: async ids => (await roleArtifactStore.readArtifactContents(ids, { signal: context.signal }))
              .map(result => result.status === 'fulfilled' ? result.value : null),
            createArtifact: request => roleArtifactStore.create({ ...request, prepareRecipients: false }),
            prepareRecipients: async (artifactId, patch) => !!await roleArtifactStore.read(artifactId,
              { projectSourceId: input.sourceId, projectSourcePatch: patch, ...(shares ? { shares } : {}), signal: context.signal }),
          });
        });
      },
      readArtifact: async (ref, options, context) => {
        if (context.externalActionExecutionAuthorization) return readProjectRequesterArtifact(ref, options, context);
        if (await projectAccountAdmission(projectHomeId, context) || !roleArtifactStore) return null;
        const [{ isServerProfileHomeIdentity }, { withCliPromptLibraryArtifactReader }] = await Promise.all([import("@/server/serverProfiles"), import("@/agent/prompts/library/resolveCliPromptStackSystemAppendBlocks")]);
        if (await isServerProfileHomeIdentity(projectHomeId, ref.serverId)) {
          return runWithServerHttpBaseUrl(todoHomeBaseUrl, () => roleArtifactStore.read(ref.artifactId, options));
        }
        // Signed Source HTTP authority carries no foreign Home Artifact reader;
        // it cannot borrow the custodian's saved-profile credentials.
        const { kind } = ref;
        if (kind !== 'doc' && kind !== 'bundle') return null;
        if (context.externalActionCredential || context.externalActionExecutionAuthorization) return null;
        return withCliPromptLibraryArtifactReader(async reader => {
          const artifact = await reader.readArtifact({ ...ref, kind });
          return artifact ? { artifactId: artifact.id, header: artifact.header } : null;
        }, { serverId: projectHomeId, signal: options?.signal });
      },
    }),
    ...widgetDeps.area,
    ...widgetDeps.definition,
    ...widgetDeps.input,
    widgetAccountScope: widgetDeps.widgetAccountScope,
    widgetCatalog: widgetDeps.widgetCatalog,
    ...(roleArtifactStore && homeAccountId && homeCredentials ? { appShellAction: createCliInboxReadAction({
      store: { list: options => withProjectHome(() => roleArtifactStore.list(options)),
        readBodies: (items, signal) => withProjectHome(() => roleArtifactStore.readBodies(items, signal)),
        read: (artifactId, options) => withProjectHome(() => roleArtifactStore.read(artifactId, options)),
        update: request => withProjectHome(() => roleArtifactStore.update(request)) },
      accountId: homeAccountId, serverId: todoHomeServerId,
      credentials: homeCredentials, serverHttpBaseUrl: todoHomeBaseUrl,
      readAutomationAttention: query => withProjectHome(async () => {
        const { listAutomationAttentionRuns } = await import('@/api/automations');
        return listAutomationAttentionRuns({ ...query, token: homeCredentials.token });
      }),
      isCurrent: async () => !await projectHomeAdmission() && (!params.isCredentialCurrent || await params.isCredentialCurrent()),
    }) } : {}),
    allocateLibraryArtifactId: artifactsDeps.allocateLibraryArtifactId,
    prepareArtifactWorkspacePublication: artifactsDeps.prepareArtifactWorkspacePublication,
    publishReturnedItem: artifactsDeps.publishReturnedItem,
    recordArtifactReturn: artifactsDeps.recordArtifactReturn,
    artifactAction: args => {
      const context = args.context;
      const root = context.externalActionExecutionAuthorization;
      const target = context.rpcSessionAuthorization;
      if (!root || root.binding.actionId !== CREW_UPDATE_ACTION_ID_V1
        || target?.authority !== 'sessionOwner' || target.sessionId !== readCliActionBoundSessionId(params.sessionId)) {
        return artifactsDeps.artifactAction!(args);
      }
      const { binding } = root;
      const requester = readRequesterAccountActionTransportContext(root);
      if (binding.target.kind !== 'session' || binding.target.sessionId !== target.sessionId
        || !homeAccountId || binding.accountId !== homeAccountId || !requester?.credentials.token
        || !('authentication' in binding) || binding.authentication.kind !== 'account' && binding.authentication.kind !== 'terminal') {
        return Promise.resolve({ ok: false, errorCode: 'session_target_unavailable', error: 'session_target_unavailable' });
      }
      // Home admitted the exact owner and opened this Account at the Session RPC.
      // Artifact I/O uses the Session's credentialed store for that same Account.
      const { externalActionExecutionAuthorization: _root, externalActionCredential: _credential, ...artifactContext } = context;
      return artifactsDeps.artifactAction!({ ...args, context: artifactContext });
    },
    ...(params.readServerIdentityId ? { resolveServerProfileScopeId: identifier => {
      const identity = params.readServerIdentityId?.();
      return identity && (identifier === params.serverId || identifier === identity) ? identity : undefined;
    } } : {}),
    forwardCrewUpdateToSession: async (input, context) => {
      const sessionId = input.sessionId;
      // Agent approval replays keep their authenticated Session origin. An ordinary
      // owner invocation writes its saved metadata directly, even when the Agent is asleep.
      if (!sessionId || sessionId === readCliActionBoundSessionId(params.sessionId)
        || context.authority === 'present_user' && !context.externalActionExecutionAuthorization
          && context.actionCaller?.kind !== 'session' && context.actionCaller?.kind !== 'workflowRun') return undefined;
      const actionId = CREW_UPDATE_ACTION_ID_V1;
      const unavailable = (code = 'session_target_unavailable') => (
        { ok: false as const, errorCode: code, error: code, effectAttempted: false });
      const binding = context.externalActionExecutionAuthorization?.binding;
      if (binding && (binding.actionId !== actionId || binding.target.kind !== 'session'
        || binding.target.sessionId !== sessionId
        || readRequesterAccountActionTransportContext(context.externalActionExecutionAuthorization)?.credentials.token !== params.token)) {
        return unavailable();
      }
      const transport = await resolveTransportForSession(sessionId, context.signal, { actionId, context });
      if (!transport.ok) return unavailable(transport.code);
      if (transport.sessionId !== sessionId) return unavailable();
      const result = await withProjectHome(() => binding
        ? callSessionRpcForTransport(transport, actionId, input, context.signal, undefined, sessionRpcAuthority(actionId, context))
        : callSessionActionRpc(transport, actionId, input, context));
      const refusal = readActionFailureEnvelope(result);
      if (refusal) return refusal;
      const output = CrewActionOutputSchemasV1[actionId].safeParse(result);
      return output.success ? { ok: true, result: output.data }
        : { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
    },
    prepareCrewUpdateAcknowledgement: async ({ sessionId, crewId }, context) => {
      const unavailable = { ok: false, errorCode: 'session_crew_unavailable', error: 'session_crew_unavailable', effectAttempted: false } as const;
      const owner = await openSessionCrewMetadata(sessionId, context).catch(error => {
        if (error instanceof RoleActionRefusalV1 && error.code === unavailable.errorCode) return null;
        throw error;
      });
      if (!owner || !hasSessionCrewUpdateSourceV1(owner.metadata(), sessionId, crewId)) return unavailable;
      return { ok: true, acknowledge: saved => owner.update(metadata => acknowledgeSessionCrewUpdateV1(metadata, saved)) };
    },
    cloudSocialPostAction: createCliCloudSocialPostAction({ home: todoHomeBaseUrl,
      admit: context => admitAccountStorage(projectHomeId, context),
      resolveHeaders: resolveAccountStorageHeaders }),
    artifactAccessAction: artifactsDeps.artifactAccessAction,
    sharedArtifactFolderAction: artifactsDeps.sharedArtifactFolderAction,
    ...createCliBotTemplateActionDeps(params, { artifactCallerContext, homeAccountId, actionHomeId, isSameActionHomeId,
      content: promptsDeps,
      itemShareRecord: async (request, context) => await (readEffectiveDeps?.() ?? actionDeps).itemShareRecord?.(request, context) ?? { mode: 'needs_key' },
      registryPort: approvalsStore?.promptLibraryStore.organization,
      roleArtifactStore, resolveServerRequestHeaders, resolveTransportForSession, readTransportSessionOwnerMetadata }),
    connectedServiceAction,
    ...(params.credentials ? {
      profileActionExecute: async (...args) => (await loadConnectionsDeps()).profileActionExecute!(...args),
      mcpServerAction: async (...args) => (await loadConnectionsDeps()).mcpServerAction!(...args),
      prepareProviderActionInput: async (...args) => (await loadConnectionsDeps()).prepareProviderActionInput!(...args),
      providerActionExecute: async (...args) => (await loadConnectionsDeps()).providerActionExecute!(...args),
      remoteHostActionExecute: async (...args) => (await loadConnectionsDeps()).remoteHostActionExecute!(...args),
    } : {}),
    launchProfilePublish: launchProfilesDeps.launchProfilePublish,
    resolveSessionSpawnAgentInventorySelection,

    ...createCliNotificationActionDeps(params, workflowAction),
    ...(reportBoardDigest ? { reportsBoardDigest: reportBoardDigest } : {}),
    machineCommandRun: machineDeps.machineCommandRun,
    getCurrentWorkspaceWrites: rolesDeps.getCurrentWorkspaceWrites,
    roleActionExecute: rolesDeps.roleActionExecute,
    scmActionExecute: executeSessionBoundScmAction,
    ...executionRunActionDeps,
    ...(reviewSettlementHome ? {
      exchangeReviewSettlementAfterHomeReconnect: (settle: () => Promise<unknown>) =>
        exchangeAfterHomeReconnect(reviewSettlementHome.connection, reviewSettlementHome.signal, settle),
    } : {}),
    ...(roleArtifactStore ? { reviewRecords: (context: ActionExecutorContext) => {
      const authorization = context.externalActionExecutionAuthorization;
      const binding = authorization?.binding;
      // A pressed Run holds the key of the person it runs for; its sign-in is the computer's.
      const heldRun = homeCredentials?.heldWorkflowRun;
      const heldAccountId = heldRun?.requesterAccountId ?? homeAccountId;
      const heldReviewKey = heldRun && (!binding || (heldAccountId && binding.accountId === heldAccountId))
        ? projectRequesterReviewArtifactKey(heldRun.birth.reviewKey) : undefined;
      const reviewKey = readRequesterReviewKey(authorization) ?? heldReviewKey;
      // Only the Review records port uses the custodian's keys for the proven sealed start.
      const sealedWorkflow = readAcceptedSealedReviewWorkflow(context);
      const sealedStart = isProvenLimitedTokenReview(authorization, REVIEW_START_ACTION_ID_V1) ? authorization.binding : sealedWorkflow;
      const reviewCredentials = sealedWorkflow ? params.installedCredentials ?? params.credentials : params.installedCredentials;
      const comparison = binding && isReviewTryItComparisonActionIdV1(binding.actionId);
      const requesterStore = comparison && !heldReviewKey && binding.accountId === homeAccountId ? roleArtifactStore : undefined;
      const store = requesterStore ?? (sealedStart && reviewCredentials
        ? createCredentialedAccountArtifactStore(reviewCredentials, {
          serverIdentityId: sealedStart.serverIdentityId, getAccountEncryptionMode: async () => 'e2ee',
        })
        : authorization ? (!reviewKey && readRequesterDeploymentArtifactStore(authorization)) || createAccountArtifactStore({
        ...(reviewKey ? { reviewKey } : {}),
        accountContent: { accountId: authorization.binding.accountId, encryption: null },
        serverIdentityId: authorization.binding.serverIdentityId,
        getAccountEncryptionMode: async () => authorization.binding.accountEncryptionMode ?? 'unknown',
      }) : homeCredentials && heldReviewKey ? createCredentialedAccountArtifactStore(homeCredentials, {
        reviewKey: heldReviewKey,
        ...(params.serverIdentityId ? { serverIdentityId: params.serverIdentityId } : {}),
        ...(params.admittedAccountEncryptionMode === undefined ? {}
          : { getAccountEncryptionMode: async () => params.admittedAccountEncryptionMode! }),
      }) : roleArtifactStore);
      // Contributed Review records use the native effect so the transport can select requester Account custody.
      const effectActionId = binding?.actionId === ACTION_INVOKE_ACTION_ID_V1 && 'authentication' in binding
        ? REVIEW_START_ACTION_ID_V1
        : resolveSignedChildEffectActionId(context, REVIEW_START_ACTION_ID_V1);
      const reviewId = sealedWorkflow && reviewCredentials ? deriveAdmittedDetachedReviewIdV1(sealedWorkflow) : undefined;
      const headers = (artifactId: string | undefined, signal?: AbortSignal) => reviewId !== undefined && artifactId === reviewId ? {}
        : { authorizationHeaders: async (request: Readonly<{ method: string; path: string; body?: unknown }>) => {
          try { return await requireAccountStorageHeaders(context, effectActionId, request); }
          catch (error) {
            // The caller left, but this operation doesn't carry their signal: the same admitted requester finishes it.
            if (signal || !context.signal?.aborted) throw error;
            const headers = authorization && await createAdmittedWorkRequestHeaders(authorization, { ...request, effectActionId });
            if (!headers) throw error;
            return headers;
          }
        } };
      const invoke = <T>(operation: () => Promise<T>) => params.serverHttpBaseUrl
        ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, operation) : operation();
      return createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport({
        withUpdate: (artifactId, operation, options) => invoke(() => store.withUpdate(artifactId, operation,
          { ...options, ...headers(artifactId, options?.signal) })),
        read: (artifactId, options) => invoke(() => store.read(artifactId, { ...options, ...headers(artifactId, options?.signal) })),
        create: input => invoke(async () => {
          const created = await store.create({ ...input, ...headers(input.artifactId, input.signal) });
          const { acknowledgedUpdate } = created;
          return acknowledgedUpdate ? { ...created, acknowledgedUpdate: (operation: Parameters<NonNullable<typeof acknowledgedUpdate>>[0]) =>
            acknowledgedUpdate({ ...operation, ...headers(operation.artifactId, operation.signal) }) } : created;
        }),
        update: input => invoke(() => store.update({ ...input, ...headers(input.artifactId, input.signal) })),
      }));
    } } : {}),
    ...(loadReviewCommentAction ? {
      reviewCommentAction: Object.assign(async ({ actionId, input, reviewCommentPrincipal, checkedFinding, checkedRoundOrdinal, context, signal }: Parameters<NonNullable<ActionExecutorDeps['reviewCommentAction']>>[0]) => {
        const actor = reviewCommentPrincipal?.actor;
        const scope = reviewCommentPrincipal?.workflowScope;
        // The workflow principal already names this step. The held Run supplies the key for its Review.
        const replayCredentials = actor?.kind === 'workflow' && scope
          ? params.readWorkflowApprovalRunCredentials?.({
            executionRunWorkflowRunId: actor.runId, actionRequestId: scope.actionRequestId,
          }) : undefined;
        const execute = await (replayCredentials ? createReviewCommentAction(replayCredentials) : loadReviewCommentAction());
        return execute(actionId, input, {
          ...(reviewCommentPrincipal ? { principal: reviewCommentPrincipal } : {}),
          ...(checkedFinding ? { checkedFinding } : {}),
          ...(checkedRoundOrdinal === undefined ? {} : { checkedRoundOrdinal }),
          ...(context?.externalActionCredential && !replayCredentials ? { authorizationHeaders: (request: Readonly<{ method: string; path: string; body?: unknown }>) =>
            requireAccountStorageHeaders(context, actionId, request) } : {}),
          ...(signal ? { signal } : {}),
        });
      }, {
        createBatch: async (...args: Parameters<NonNullable<Awaited<ReturnType<typeof loadReviewCommentAction>>['createBatch']>>) =>
          (await loadReviewCommentAction()).createBatch!(...args),
      }),
    } : {}),

    ...createCliMemoryActionDeps(params, { callMachineAction, isMachineActionServerScopeCurrent, notSupported }),
    ...(homeHubArtifactPort ? { homeHubArtifacts: {
      read: signal => params.serverHttpBaseUrl
        ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, () => homeHubArtifactPort.read(signal)) : homeHubArtifactPort.read(signal),
      apply: (intent, signal) => params.serverHttpBaseUrl
        ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, () => homeHubArtifactPort.apply(intent, signal)) : homeHubArtifactPort.apply(intent, signal),
      describe: (layout, signal) => params.serverHttpBaseUrl
        ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, () => homeHubArtifactPort.describe(layout, signal)) : homeHubArtifactPort.describe(layout, signal),
      captureWidgetPresentation: (layout, instanceId, signal) => params.serverHttpBaseUrl
        ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, () => homeHubArtifactPort.captureWidgetPresentation(layout, instanceId, signal))
        : homeHubArtifactPort.captureWidgetPresentation(layout, instanceId, signal),
    } } : {}),
    ...(roleArtifactStore ? { workBoardArtifacts: {
      readBoardAccess: (boardId, signal) => params.serverHttpBaseUrl
        ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, () => createWorkBoardArtifactPortV1(roleArtifactStore).readBoardAccess(boardId, signal))
        : createWorkBoardArtifactPortV1(roleArtifactStore).readBoardAccess(boardId, signal),
      readBoard: (boardId, signal) => params.serverHttpBaseUrl
        ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, () => createWorkBoardArtifactPortV1(roleArtifactStore).readBoard(boardId, signal))
        : createWorkBoardArtifactPortV1(roleArtifactStore).readBoard(boardId, signal),
      read: (signal) => params.serverHttpBaseUrl
        ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, () => createWorkBoardArtifactPortV1(roleArtifactStore).read(signal))
        : createWorkBoardArtifactPortV1(roleArtifactStore).read(signal),
      apply: (intent, signal, context) => params.serverHttpBaseUrl
        ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, () => createWorkBoardArtifactPortV1(roleArtifactStore).apply(intent, signal, context ? artifactCallerContext(context) : undefined))
        : createWorkBoardArtifactPortV1(roleArtifactStore).apply(intent, signal, context ? artifactCallerContext(context) : undefined),
    } } : {}),
    internalTaskAction: tasksDeps.internalTaskAction,
    listReorder: tasksDeps.listReorder,
    todoSessionLink: tasksDeps.todoSessionLink,
    updateAccountAcpCatalogSettings: agentCatalogDeps.updateAccountAcpCatalogSettings,
    projectsContextUpdate: projectDeps.projectsContextUpdate,
    projectAction: projectDeps.projectAction,
    promptDocGet: promptsDeps.promptDocGet,
    promptDocCreate: promptsDeps.promptDocCreate,
    promptDocFavoriteSet: promptsDeps.promptDocFavoriteSet,
    promptsLibraryList: promptsDeps.promptsLibraryList,
    promptInvocationsList: promptsDeps.promptInvocationsList,
    promptInvocationResolve: promptsDeps.promptInvocationResolve,
    promptDocUpdate: promptsDeps.promptDocUpdate,
    skillsRead: promptsDeps.skillsRead,
    skillActionExecute: promptsDeps.skillActionExecute,
    skillMachineActionExecute: promptsDeps.skillMachineActionExecute,
    promptBundleUpdate: promptsDeps.promptBundleUpdate,
    promptRegistryInstall: promptsDeps.promptRegistryInstall,
    sessionOpen,
    sessionDelete,
    sessionFork,
    sessionContinueWithReplay,
    sessionRollback,
    checkpointCodeRollback,
    sessionHandoffTargetReplacementApprovalPreflight,
    workspaceSyncRelationshipCreate: workspaceSyncDeps.workspaceSyncRelationshipCreate,
    workspaceSyncRelationshipObserveCreation: workspaceSyncDeps.workspaceSyncRelationshipObserveCreation,
    workspaceSyncRelationshipTerminate: workspaceSyncDeps.workspaceSyncRelationshipTerminate,
    workspaceSyncRelationshipDisable: workspaceSyncDeps.workspaceSyncRelationshipDisable,
    workspaceSyncRelationshipEnable: workspaceSyncDeps.workspaceSyncRelationshipEnable,
    workspaceSyncRelationshipFlush: workspaceSyncDeps.workspaceSyncRelationshipFlush,
    workspaceSyncConflictResolve: workspaceSyncDeps.workspaceSyncConflictResolve,
    workspaceSyncRelationshipsList: workspaceSyncDeps.workspaceSyncRelationshipsList,
    workspaceSyncConflictsList: workspaceSyncDeps.workspaceSyncConflictsList,
    workspaceSyncConflictInspect: workspaceSyncDeps.workspaceSyncConflictInspect,
    sessionHandoffStart,
    sessionWorkspaceReturn,
    sessionHandoffStatusGet,
    sessionHandoffPrepareTargetResume,
    resolveAgentStartContext,
    readReviewSessionSetup: createCliReviewSessionSetupReader(params, { callSessionRpcForTransport,
      readTransportSessionOwnerMetadata, resolveTransportForSession, resumeInactiveSessionTransport, readRoleSources, readReadyAccountRoleOverrides }),
    readPersonSessionCrewStart: async (sessionId, context) => {
      const lead = await readOwnedCrewLead(sessionId, context);
      if (!lead || 'ok' in lead) return lead;
      const { raw, metadata, readCrewLeadMemory } = lead;
      const serverId = context.serverId ?? projectHomeId;
      const roles = readSessionRolesV1(metadata);
      if (!roles?.crew) return undefined;
      const { resolveBackendTargetFromSessionMetadata } = await import('@/session/backendTargets/resolveBackendTargetFromSessionMetadata');
      const { resolveSessionModelSelectionFromMetadata } = await import('@happier-dev/agents/session/state/metadataReaders');
      const agentTarget = resolveBackendTargetFromSessionMetadata(metadata) ?? undefined;
      const machineId = normalizeStringValue(raw.machineId) ?? normalizeStringValue(metadata?.machineId);
      const modelSelection = agentTarget
        && resolveSessionModelSelectionFromMetadata(metadata, buildBackendTargetKeyV2(agentTarget)) || undefined;
      return { roles, readCrewLeadMemory, parent: { agentTarget, modelSelection, ...projectSessionParentApprovalV1(metadata ?? {}),
        ...(serverId && machineId ? { executionTarget: { serverId, machineId } } : {}) } };
    },
    prepareSessionSpawnProjectFilesReview: async (...args) => (await loadSpawnActionDeps()).prepareSessionSpawnProjectFilesReview(...args),
    readCrewRecipientChoices: async (...args) => (await loadSpawnActionDeps()).readCrewRecipientChoices(...args),
    readCrewRunSetupConnectedServiceFacts: async (...args) => (await loadSpawnActionDeps()).readCrewRunSetupConnectedServiceFacts(...args),
    prepareSessionSpawnNewInput: async (...args) => (await loadSpawnActionDeps()).prepareSessionSpawnNewInput!(...args),
    prepareSessionSpawnTarget: async (...args) => (await loadSpawnActionDeps()).prepareSessionSpawnTarget(...args),
    sessionSpawnNewDirectoryApprovalPreflight: async (...args) => (await loadSpawnActionDeps()).sessionSpawnNewDirectoryApprovalPreflight!(...args),
    sessionSpawnNew: async (...args) => (await loadSpawnActionDeps()).sessionSpawnNew(...args),
    ...(artifactApprovalStore ?? {}),
    ...(approvalActionDeps.recordApprovalRetirementWarning ? { recordApprovalRetirementWarning: approvalActionDeps.recordApprovalRetirementWarning } : {}),
    ...inventoryDeps,
    ...(params.credentials && approvalsStore ? createCliSessionCapabilitiesActionDeps({ credentials: params.credentials,
      serverId: params.serverId ?? configuration.activeServerId, serverHttpBaseUrl: params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
      resolveServerFeaturesSnapshot: readServerFeaturesSnapshot,
      operationContext: params.savedSecretOperationContext,
      skillRulesForContext: (context, actionId) => skillRulesForContext(context, actionId) ?? approvalsStore.skillRules,
      callMachineAction,
      resolveAuthorizationHeaders: (actionId, context, request) => resolveServerRequestHeaders(context, actionId, request),
    }) : {}),
    ...createCliProjectSessionDefaultsActionDeps({ projectAccountAdmission, projectHomeAdmission, projectRowsAuthority, withProjectHome, resolveProjectHomeIdentity },
      () => readEffectiveDeps?.() ?? actionDeps),
    readProjectSetupApprovalRow: projectDeps.readProjectSetupApprovalRow,
    projectsSetupSet: projectDeps.projectsSetupSet,
    projectsOrganizationUpdate: projectDeps.projectsOrganizationUpdate,
    projectsVisibilitySet: projectDeps.projectsVisibilitySet,
    projectsList: projectDeps.projectsList,
    projectWorkspaceRefs: projectDeps.projectWorkspaceRefs,
    projectWorkerAction: projectDeps.projectWorkerAction,
    projectDefinitionAction: projectDeps.projectDefinitionAction,
    machineWorkSummaryGet: machineDeps.machineWorkSummaryGet,
    machineStorageAction: machineResourceDeps.machineStorageAction,
    machineScheduledAction: machineResourceDeps.machineScheduledAction,
    machineProcessesAction: machineResourceDeps.machineProcessesAction,
    machineVitalsAction: machineResourceDeps.machineVitalsAction,
    machineAgentIsolationAction: machineResourceDeps.machineAgentIsolationAction,
    machineServiceAction: machineResourceDeps.machineServiceAction,
    machineServiceScope: machineResourceDeps.machineServiceScope,
    machineServiceControl: machineResourceDeps.machineServiceControl,
    machineServiceExec: machineResourceDeps.machineServiceExec,
    machineServiceLogsRead: machineResourceDeps.machineServiceLogsRead,
    machineAdminAccessAction: machineResourceDeps.machineAdminAccessAction,
    machineReachabilityAction: machineResourceDeps.machineReachabilityAction,
    machineReboot: machineResourceDeps.machineReboot,
    machineRebootReferences,
    machineResourcesPolicyAction: machineResourceDeps.machineResourcesPolicyAction,
    machineRolesAction: machineResourceDeps.machineRolesAction,
    machineIsolationAction: machineResourceDeps.machineIsolationAction,
    machineGuardAction: machineResourceDeps.machineGuardAction,
    usageSourceAction: machineResourceDeps.usageSourceAction,
    projectsOpen: projectDeps.projectsOpen,
    filesystemActionExecute: filesystemDeps.filesystemActionExecute,
    workspaceFilesReplacePreview: filesystemDeps.workspaceFilesReplacePreview,
    workspaceFilesReplace: filesystemDeps.workspaceFilesReplace,
    languageIntelligenceQuery: filesystemDeps.languageIntelligenceQuery,
    languageIntelligenceApply: filesystemDeps.languageIntelligenceApply,
    languageIntelligenceRestart: filesystemDeps.languageIntelligenceRestart,
    workspaceFilesSearch: filesystemDeps.workspaceFilesSearch,
    isReadOnlyWorkspaceShellCommand,
    workspaceFilesExec: filesystemDeps.workspaceFilesExec,
    workflowEventsList: machineInventoryDeps.workflowEventsList,
    machinesAgentsList: machineInventoryDeps.machinesAgentsList,
    machinePluginProjectionRead: machineInventoryDeps.machinePluginProjectionRead,
    machineAgentSignInStart: machineInventoryDeps.machineAgentSignInStart,
    machineAgentSignInStatus: machineInventoryDeps.machineAgentSignInStatus,
    machineAgentSignInCancel: machineInventoryDeps.machineAgentSignInCancel,
    machineAgentSignInRestart: machineInventoryDeps.machineAgentSignInRestart,
    actionOperationAction: machineDeps.actionOperationAction,
    machineActivityList: async ({ serverId = projectHomeId, ...query }, context) => {
      const refused = await admitAccountStorage(serverId, context);
      if (refused) return refused;
      const accountId = context.externalActionExecutionAuthorization?.binding.accountId ?? homeAccountId;
      if (!accountId) return executionRunActionFailure('not_authenticated');
      const { readDeploymentActivityPageV1, projectDeploymentReceiptHistoryPageV1 } = await import('@happier-dev/deployments');
      const inventory = query.kind === 'receipt' || query.machineId
        ? undefined : await inventoryDeps.machinesList({ serverId }, context);
      if (inventory?.ok === false) return inventory;
      const machineIds = inventory?.items.map(machine => machine.id) ?? [];
      const failure = (code: string) => createActionExecuteFailureError({ ok: false, errorCode: code, error: code });
      const openReceiptPage = async (page: Readonly<{
        items: readonly DeploymentReceiptHeaderV1[];
        nextCursor: string | null;
      }>) => {
        const artifactIds = [...new Set(page.items.filter(hasDeploymentReceiptContentV1).map(row => row.contentArtifactId))];
        const batch = await readAdmittedDeploymentArtifacts(artifactIds, context);
        const byId = new Map(artifactIds.map((id, index) => [id, batch[index]]));
        context.signal?.throwIfAborted();
        return projectDeploymentReceiptHistoryPageV1(page, page.items.map(row => {
          if (!hasDeploymentReceiptContentV1(row)) return null;
          const read = byId.get(row.contentArtifactId);
          return read?.status === 'fulfilled' ? read.value : null;
        }));
      };
      return readDeploymentActivityPageV1({ scope: { serverId, accountId }, query, machineIds, signal: context.signal, owners: {
        async listEnvironments(cursor) {
          const raw = await deploymentStorage('deployments.environments.list', { serverId, cursor, projectSourceId: query.projectSourceId,
            ...(query.environmentId ? { environmentIds: [query.environmentId] } : {}) }, context);
          if (isActionExecuteFailure(raw)) throw createActionExecuteFailureError(raw);
          const page = DeploymentEnvironmentListResultV1Schema.parse(raw);
          if (!page.ok) throw failure(page.error);
          return page;
        },
        async listReceipts(environmentId, cursor, filters) {
          const raw = await deploymentStorage('deployments.receipts.list', { serverId, environmentId, cursor, ...filters }, context);
          if (isActionExecuteFailure(raw)) throw createActionExecuteFailureError(raw);
          const page = decodeDeploymentReceiptHistoryPageV1(raw, environmentId);
          if (!page.ok) throw failure(page.error);
          return page;
        },
        async readReceiptHeader(environmentId, deploymentId) {
          const raw = await deploymentStorage(DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1, { serverId, environmentId, deploymentId }, context);
          if (isActionExecuteFailure(raw)) {
            if (raw.errorCode === 'deployment_unavailable') return null;
            throw createActionExecuteFailureError(raw);
          }
          const result = DeploymentReceiptGetResultV1Schema.parse(raw);
          if (!result.ok) {
            if (result.error === 'deployment_unavailable') return null;
            throw failure(result.error);
          }
          if (result.deployment.id !== deploymentId || result.deployment.environmentId !== environmentId) throw failure('invalid_response');
          return result.deployment;
        },
        async listReceiptHeadersBatch(environmentIds, filters) {
          const result = await deploymentStorageDeps.readReceiptHeadersBatch({ serverId, environmentIds, ...filters }, context);
          if ('errorCode' in result) throw createActionExecuteFailureError(result);
          if (!result.ok) throw failure(result.error);
          return result.results;
        },
        openReceipts: items => openReceiptPage({ items, nextCursor: null }),
        async listOperations(machineId, cursor, filters) {
          const raw = await machineDeps.actionOperationAction!({ actionId: ACTION_OPERATION_LIST_ACTION_ID_V1,
            input: { serverId, machineId, cursor, ...filters }, context, signal: context.signal });
          const refused = readActionFailureEnvelope(raw);
          if (refused) throw createActionExecuteFailureError(refused);
          return ActionOperationListV1ResponseSchema.parse(raw);
        },
      } });
    },
    machinePageAction: machineDeps.machinePageAction,
    machineTerminalAction: machineDeps.machineTerminalAction,
    machineAgentInstallStart: machineDeps.machineAgentInstallStart,
    machineAgentInstallRead: machineDeps.machineAgentInstallRead,
    machineAgentInstallList: machineDeps.machineAgentInstallList,
    machineAgentInstallCancel: machineDeps.machineAgentInstallCancel,
    sessionContinuationInspect,
    sessionAgentTransition,
    ...messageActionDeps,
    approvalRequestOutcomePublication: async ({ artifactId, request, context, recipient }) => {
      const origin = request.executionOriginV1;
      if (!params.credentials || origin.caller.kind !== 'session') return null;
      const transport = await resolveTransportForSession(origin.caller.sessionId, context.signal,
        { context, actionId: 'session.message.send' }, { serverId: origin.serverId, sessionId: origin.caller.sessionId });
      if (!transport.ok) return { ok: false, errorCode: transport.code, error: transport.code, effectAttempted: false };
      // Pending v2 rejoins Run input by recipient and localId.
      if (recipient?.kind === 'execution_run') return null;
      const { findTranscriptEncryptedMessageByLocalIdV2, isTranscriptSessionUnavailableError } = await import('@/api/session/transcriptMessageLookup');
      const retained = await findTranscriptEncryptedMessageByLocalIdV2({
        token: params.credentials.token, serverUrl: params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
        sessionId: transport.sessionId, localId: `${APPROVAL_RESULT_LOCAL_ID_PREFIX}${artifactId}`,
        ...(context.signal ? { signal: context.signal } : {}),
        resolveAuthorizationHeaders: request => resolveServerRequestHeaders(context, 'session.message.send', request),
      });
      if (retained.type === 'not_found') return null;
      if (retained.type !== 'found') {
        if (isTranscriptSessionUnavailableError(retained.error)) {
          return buildUnavailableSessionInputTargetFailureV1();
        }
        throw retained.error;
      }
      // The canonical retained input already reached the origin Session. Its
      // materialized authority envelope is not the original admission request:
      // re-authoring it can change its retry identity after the runtime stops.
      const stored = UserMessageSchema.safeParse(openSessionMessageContent({
        content: retained.message.content,
        ...(transport.mode === 'plain' ? { mode: 'plain', ctx: null } as const
          : { mode: 'e2ee', ctx: transport.ctx } as const),
      }));
      const observed = buildApprovalDecisionResult(request);
      if (!observed.ok) return observed;
      const message = buildApprovalSessionResultMessage(artifactId, request, readRecord(observed.result));
      if (!stored.success || stored.data.content.type !== 'text' || stored.data.content.text !== message) {
        return { ok: false, errorCode: 'session_input_idempotency_conflict', error: 'session_input_idempotency_conflict' };
      }
      return observed;
    },
    sessionExchangePrepare,
    sessionExchangeControl,
    sessionTurnCancel,
    sessionCompact,
    sessionRuntimeRefresh,
    sessionStop,
    sessionUpdatePost,
    sessionManagerSet,
    sessionOrganizationPinSet,
    sessionAttentionSet,
    sessionApprovalReviewerSet,
    prepareSessionStateFieldApproval,
    sessionStateFieldSet,
    sessionPermissionModeSet,

    modelFavoriteSet: async (input, context) => {
      const credentials = params.credentials;
      if (!credentials) throw Object.assign(new Error('not_authenticated'), { code: 'not_authenticated' });
      const { updateAccountSettingsV2OnceAgainstLatest } = await import("@/settings/accountSettings/updateAccountSettingsV2WithRetry");
      const mutate = () => updateAccountSettingsV2OnceAgainstLatest({ credentials,
        signal: context.signal, mutate: raw => setModelFavoriteV1(raw, input) });
      return params.serverHttpBaseUrl ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, mutate) : mutate();
    },
    sessionModelUnarm,
    sessionModelSet,
    sessionArchiveSet,
    sessionStatusGet,
    sessionWorkStateGet,
    sessionTerminalComposerClear,
    sessionPendingInputInterruptAndRun,
    sessionPendingRequeue,
    sessionPendingActionSet,
    sessionPendingWithdraw,
    sessionPendingMarkHandled,
    sessionPendingDismiss,
    sessionPendingSendAsNew,
    sessionPendingResetStartSet,
    sessionPendingResetStartCancel,
    ...goalActionDeps,
    sessionUsageLimitWaitResumeEnable,
    sessionUsageLimitWaitResumeCancel,
    sessionUsageLimitCheckNow,
    sessionUsageLimitSwitchAccountNow,
    sessionUsageLimitConsumeResetCredit,
    sessionVendorPluginCatalogList,
    sessionSkillCatalogList,
    sessionHistoryGet: transcriptDeps.sessionHistoryGet,
    sessionInputResultGet: transcriptDeps.sessionInputResultGet,
    sessionTranscriptGet: transcriptDeps.sessionTranscriptGet,
    readSessionWorkflowCaptureSources: transcriptDeps.readSessionWorkflowCaptureSources,
    sessionEventsGet: transcriptDeps.sessionEventsGet,
    sessionWaitIdle,
    ...permissionActionDeps,
    sessionControlSwitch,
    sessionModeSet,
    sessionConnectedServicesAuthSet,
    sessionConnectedServicesAuthOptions,
    sessionConfigOptionSet,
    sessionConfigOptionChoices,
    sessionBoardAction: widgetDeps.sessionBoardAction,
    ...(widgetDeps.sessionBoardPrepareItem ? { sessionBoardPrepareItem: widgetDeps.sessionBoardPrepareItem } : {}),
    readAgentHtmlNetworkPolicy: async () => params.actionsSettingsProvider?.getAccountSettings?.()?.agentHtmlNetworkPolicy ?? 'ask',
    currentSessionPresentationApply,

    discussionAction: discussionCredentials
      ? createDiscussionActionDeps({
          credentials: discussionCredentials,
          ...(signedSession ? { signedSession } : {}),
          ...(params.postAgentDiscussionMessage ? { postAgentMessage: params.postAgentDiscussionMessage } : {}),
          ...(params.postWorkflowDiscussionMessage ? { postWorkflowMessage: params.postWorkflowDiscussionMessage } : {}),
          ...(params.resolveServerFeaturesSnapshot
            ? { resolveServerFeaturesSnapshot: params.resolveServerFeaturesSnapshot }
            : {}),
          ...exactHome,
          ...(params.serverIdentityId ? { serverIdentityId: params.serverIdentityId } : {}),
          ...(params.externalActionMachineRequestPrivateKey
            ? { externalActionMachineRequestPrivateKey: params.externalActionMachineRequestPrivateKey }
            : {}),
          ...(params.externalActionMachineInstallationId
            ? { externalActionMachineInstallationId: params.externalActionMachineInstallationId }
            : {}),
        }).discussionAction
      : async () => ({ ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' }),

    sessionList,
    sessionRead,
    readReviewFixSessionWorkspaceWrites: async ({ sessionId, serverId }, context) => {
      const session = await resolveTransportForSession(sessionId, context.signal, { context, actionId: REVIEW_APPLY_ACTION_ID_V1 },
        serverId ? { serverId, sessionId } : undefined);
      if (!session.ok) return { ok: false, errorCode: session.code, error: session.code, effectAttempted: false };
      const metadata = readTransportSessionOwnerMetadata(session, context);
      if (!metadata) return { ok: false, errorCode: 'content_unavailable', error: 'content_unavailable', effectAttempted: false };
      const roleId = readSessionWorkspaceWriteRoleSourceIdV1(metadata);
      const layers = roleId ? await readWorkspaceWriteRoleLayers(roleId, context.signal) : undefined;
      if (layers === null) {
        return { ok: false, errorCode: 'account_role_overrides_unavailable', error: 'account_role_overrides_unavailable', effectAttempted: false };
      }
      return { ok: true, result: readSessionWorkspaceWritesV1(metadata, layers) };
    },
    readSessionComposerMetadata: async (address, context) => {
      const session = await resolveTransportForSession(address.sessionId, context.signal,
        { context, actionId: ACTION_OPTIONS_RESOLVE_ACTION_ID_V1 }, address);
      if (!session.ok) return { ok: false, errorCode: session.code, error: session.code };
      const metadata = readTransportSessionOwnerMetadata(session, context);
      return metadata ? { ok: true, result: metadata }
        : { ok: false, errorCode: 'content_unavailable', error: 'content_unavailable' };
    },
    sessionFollowPreview,
    voiceConversationAction: async ({ actionId, input, context }) => {
      if (actionId !== VOICE_CONVERSATION_LIST_ACTION_ID_V1) {
        const { clientActionUnavailable } = await import('@happier-dev/protocol/actions/clientDispatchV1');
        return clientActionUnavailable(actionId);
      }
      const { VoiceConversationActionInputSchemas } = await import('@happier-dev/protocol/actions/voiceConversationActionFamily');
      const { conversationSessionAddress: address, cursor } = VoiceConversationActionInputSchemas[actionId].parse(input);
      const denied = await admitAccountStorage(address?.serverId ?? projectHomeId, context);
      if (denied) return denied;

      const authorization = context.externalActionExecutionAuthorization;
      const signedContent = authorization ? requireSignedRequesterAccountContentCredentials(authorization) : null;
      if (signedContent && !signedContent.ok) return signedContent;
      const credentials = signedContent ? signedContent.credentials : params.credentials;
      if (!credentials || (authorization && !authorization.requesterHttpProjection)) {
        return executionRunActionFailure('requester_account_context_unavailable');
      }

      const [
        { fetchSessionRecordsBatch, fetchSessionsPage },
        { readAccountEncryptionCurrentnessForRead },
        { withCliReadRecoveryHistory },
        { openSessionForRead },
        { isVoiceConversationHistorySessionMetadata, isVoiceConversationSystemSessionMetadata },
        { readNonAuthoritativeLinkedExternalSessionV1FromMetadata },
      ] = await Promise.all([
        import('@/session/transport/http/sessionsHttp'),
        import('@/api/client/accountEncryptionCurrentnessObservation'),
        import('@/api/client/accountKvJsonTransport'),
        import('@/session/transport/encryption/sessionEncryptionContext'),
        import('@happier-dev/protocol/voice/sessionBinding'),
        import('@happier-dev/protocol/sessions/external/linked-metadata'),
      ]);

      type Conversation = PublicActionResultById[typeof actionId]['conversations'][number];
      const result = await withProjectHome(async (): Promise<PublicActionResultById[typeof actionId]
        | ReturnType<typeof executionRunActionFailure>> => {
        const request = {
          token: credentials.token,
          signal: context.signal,
          resolveAuthorizationHeaders: (http: Parameters<NonNullable<Parameters<typeof fetchSessionsPage>[0]['resolveAuthorizationHeaders']>>[0]) =>
            resolveServerRequestHeaders(context, actionId, http),
        };
        const authorizationHeaders = request.resolveAuthorizationHeaders({ method: 'GET', path: '/v1/account/encryption/currentness' });
        const admittedCurrentness = await readAccountEncryptionCurrentnessForRead({ ...request, credentials, authorizationHeaders });
        return withCliReadRecoveryHistory({
          credentials, admittedCurrentness, allowUnavailableHistory: true, signal: context.signal, authorizationHeaders,
        }, async history => {
          let readable = true;
          let openedMetadata = false;
          const project = async (raw: Awaited<ReturnType<typeof fetchSessionsPage>>['sessions'][number]): Promise<Conversation | null> => {
            if (readSessionAccessProjectionRoleV1(raw) !== 'owner') return null;
            const { ownerMetadata } = await openSessionForRead({
              credentials, accountEncryptionMode: admittedCurrentness.mode,
              recipientEnvelopeReadiness: admittedCurrentness.recipientEnvelopeReadiness, rawSession: raw, history,
            });
            context.signal?.throwIfAborted();
            if (!ownerMetadata) {
              readable = false;
              return null;
            }
            openedMetadata = true;
            if (!isVoiceConversationHistorySessionMetadata(ownerMetadata)) return null;
            return {
              address: { serverId: actionHomeId, sessionId: raw.id },
              title: typeof ownerMetadata.name === 'string' && ownerMetadata.name.trim() ? ownerMetadata.name : 'Untitled conversation',
              lastActivityAt: raw.meaningfulActivityAt ?? raw.createdAt,
              canContinue: isVoiceConversationSystemSessionMetadata(ownerMetadata)
                && !readNonAuthoritativeLinkedExternalSessionV1FromMetadata(ownerMetadata),
              hasBlockedInputs: (raw.pendingBlockedCount ?? 0) > 0,
              pendingInputs: [],
            };
          };

          if (address) {
            const records = await fetchSessionRecordsBatch({ ...request, sessionIds: [address.sessionId] });
            const raw = records.get(address.sessionId);
            const conversation = raw && await project(raw);
            if (!conversation) return executionRunActionFailure(readable ? 'session_unavailable' : 'session_metadata_unavailable');
            const { listPendingQueueV2DeliveryStatusesFromServer } = await import('@/api/session/pendingQueueV2Transport');
            const pending = await listPendingQueueV2DeliveryStatusesFromServer({ ...request, sessionId: address.sessionId });
            const pendingInputs = pending.flatMap(({ localId, deliveryStatus }) => deliveryStatus.status === 'blocked'
              ? [{ localId, reason: deliveryStatus.reason ?? null }] : []);
            return { coverage: 'loaded', coverageComplete: false, conversations: [{
              ...conversation, hasBlockedInputs: conversation.hasBlockedInputs || pendingInputs.length > 0, pendingInputs,
            }] };
          }

          const readPage = (archivedOnly: boolean, after: string | null | undefined) => after === null
            ? null : fetchSessionsPage({ ...request, archivedOnly, includePinned: false, ...(after ? { cursor: after } : {}) });
          const [active, archived] = await Promise.all([readPage(false, cursor?.active), readPage(true, cursor?.archived)]);
          const nextCursor = active?.hasNext || archived?.hasNext ? {
            active: active?.hasNext ? active.nextCursor : null, archived: archived?.hasNext ? archived.nextCursor : null,
          } : null;
          const rows = new Map([...(active?.sessions ?? []), ...(archived?.sessions ?? [])].map(row => [row.id, row]));
          const conversations = (await Promise.all([...rows.values()].map(project))).filter(row => row !== null);
          if (!readable && !openedMetadata) return executionRunActionFailure('session_metadata_unavailable');
          conversations.sort((a, b) => b.lastActivityAt - a.lastActivityAt || a.address.sessionId.localeCompare(b.address.sessionId));
          return { coverage: 'loaded', nextCursor, conversations,
            coverageComplete: nextCursor === null && readable && !active?.metadataUpgradeRequiredCount && !archived?.metadataUpgradeRequiredCount };
        });
      });
      return result;
    },

    resolveSessionReference: async ({ sessionId, context, actionId, exact, signal }) => {
      const operationSignal = signal ?? context.signal;
      operationSignal?.throwIfAborted();
      if (!sessionId || !actionId || await projectHomeAdmission(undefined, context)) return { kind: 'incomplete' };
      // The host binding proves this exact Session, without Account credentials.
      // Restricted descendant references use the shared server-proved subtree reader.
      if (!params.credentials && sessionId === params.sessionId && context.defaultSessionId === params.sessionId
        && context.sessionListAccess === 'current_session') {
        return { kind: 'unique', address: { serverId: actionHomeId, sessionId } };
      }
      try {
        const target = await resolveTransportForSession(sessionId, operationSignal, { context, actionId },
          exact ? { serverId: actionHomeId, sessionId } : undefined);
        operationSignal?.throwIfAborted();
        if (target.ok) return { kind: 'unique', address: { serverId: actionHomeId, sessionId: target.sessionId } };
        if (target.code === 'session_not_found') return { kind: 'none' };
        if (target.code === 'session_id_ambiguous') return { kind: 'ambiguous',
          candidates: (target.candidates ?? []).map(sessionId => ({ serverId: actionHomeId, sessionId })) };
        return { kind: 'incomplete' };
      } catch {
        operationSignal?.throwIfAborted();
        return { kind: 'incomplete' };
      }
    },

    readSessionManager: async ({ address, context, actionId, signal }) => {
      const operationSignal = signal ?? context.signal;
      operationSignal?.throwIfAborted();
      if (await projectHomeAdmission(address.serverId, context)) return { kind: 'unavailable' };
      try {
        const target = await resolveTransportForSession(address.sessionId, operationSignal, { context, actionId });
        operationSignal?.throwIfAborted();
        if (!target.ok || target.sessionId !== address.sessionId) return { kind: 'unavailable' };
        const managerSessionId = readSessionManagerSessionIdV1(target.rawSession);
        return { kind: 'manager', address: managerSessionId ? { serverId: address.serverId, sessionId: managerSessionId } : null };
      } catch {
        operationSignal?.throwIfAborted();
        return { kind: 'unavailable' };
      }
    },
    sessionAwarenessWait: awarenessDeps.sessionAwarenessWait,
    sessionActivityGet: awarenessDeps.sessionActivityGet,

    subagentsControl: ({ sessionId, ...request }, context) =>
      callLiveSessionActionRpc(sessionId, SESSION_RPC_METHODS.SESSION_NATIVE_SUBAGENT_CONTROL, request, context, SESSION_SUBAGENTS_CONTROL_ACTION_ID),
    manageSessionHooks: ({ sessionId, ...request }, context) =>
      callLiveSessionActionRpc(sessionId, SESSION_RPC_METHODS.SESSION_MANAGED_HOOKS, request, context, MANAGED_SESSION_HOOKS_ACTION_ID_V1),

    ...createCliSubagentActionDeps({
      subagentsList: async (...args) => {
        const { createSessionSubagentActivityReads } = await import('@/session/subagents/readSessionSubagentActivity');
        return createSessionSubagentActivityReads({
          credentials: params.credentials, withHome: withProjectHome, isSameActionHomeId, readServerFeaturesSnapshot,
          readTransportSessionOwnerMetadata, resolveServerRequestHeaders,
        }).subagentsList(...args);
      },
      subagentsGet: async (...args) => {
        const { createSessionSubagentActivityReads } = await import('@/session/subagents/readSessionSubagentActivity');
        return createSessionSubagentActivityReads({
          credentials: params.credentials, withHome: withProjectHome, isSameActionHomeId, readServerFeaturesSnapshot,
          readTransportSessionOwnerMetadata, resolveServerRequestHeaders,
        }).subagentsGet(...args);
      },
    }),
    pluginsDevLoopAction: pluginAdministrationDeps.pluginsDevLoopAction,
    pluginSettingsAdministrationAction: pluginAdministrationDeps.pluginSettingsAdministrationAction,
    pluginPermissionGrantAction: pluginAdministrationDeps.pluginPermissionGrantAction,
    pluginWebhookAction: pluginAdministrationDeps.pluginWebhookAction,
    ...createCliPluginCollectionSharingActionDeps(params, { serverId: projectHomeId, serverHttpBaseUrl: todoHomeBaseUrl,
      openShareRecord: async (actionId, context) => await (readEffectiveDeps?.() ?? actionDeps).itemShareRecord?.({ actionId, itemKind: 'collection' }, context)
        ?? { mode: 'needs_key' },
      admitAccount: admitAccountStorage, resolveHeaders: resolveAccountStorageHeaders }),

    ...(automationEventAction ? {
      automationEventAction: async (args) => await automationEventAction(args),
    } : {}),

    ...(readWorkflowApprovedOperation || params.readApprovedOperation ? { readApprovedOperation: async request => {
      if (request.runId && readWorkflowApprovedOperation) return readWorkflowApprovedOperation({ ...request, runId: request.runId });
      return await params.readApprovedOperation?.(request) ?? null;
    } } : {}),
    workflowAction: workflowActionPort,
    automationOccurrenceAction: createCliOccurrenceAction(params, {
      serverId: projectHomeId, serverHttpBaseUrl: todoHomeBaseUrl, accountId: homeAccountId,
    }, resolveServerRequestHeaders),

    automationConversationAction: async (args) => automationConversationAction
      ? await automationConversationAction(args)
      : { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' },
    pluginSessionHookManagementAction: pluginAdministrationDeps.pluginSessionHookManagementAction,

    resolveApiTokenGrantSessionMachineId: async ({ actionId, sessionId, context }) => {
      if (!params.credentials || !context.externalActionCredential) return null;
      const { resolveSessionTransportContext } = await import("@/session/services/resolveSessionTransportContext");
      const transport = await resolveSessionTransportContext({
        reason: 'session-action',
        credentials: params.credentials,
        idOrPrefix: sessionId,
        serverFeaturesSnapshot: await readServerFeaturesSnapshot(),
        resolveAuthorizationHeaders: request => resolveServerRequestHeaders(context, actionId, request),
        ...(context.signal ? { signal: context.signal } : {}),
      });
      if (!transport.ok || transport.sessionId !== sessionId || transport.rawSession.id !== sessionId) return null;
      return readSessionOwnerLocality({ metadata: readTransportSessionOwnerMetadata(transport),
        rawSession: transport.rawSession })?.machineId ?? null;
    },

    hostExternalSessionAction: externalSessionTransportParams ? async input => (
      await import('./externalSessions/hostExternalSessionActionTransport')
    ).createHostExternalSessionActionTransport(externalSessionTransportParams)(input) : undefined,
    externalSessionAction: pluginAdministrationDeps.externalSessionAction,

    managedMachineReferences,
    machineSetupPlan: setupDeps.machineSetupPlan,
    machineSetupRemove: machineDeps.machineSetupRemove,
    machineSetupUpdatesApply: machineDeps.machineSetupUpdatesApply,
    machineSetupUpdatesRollout: updatesRolloutDeps.machineSetupUpdatesRollout,
    prepareMachineSetupApply: setupDeps.prepareMachineSetupApply,
    machineSetupApply: createMachineSetupApplyDispatcher({ readDeps: () => readEffectiveDeps?.() ?? actionDeps,
      ...(localMachineId ? { localMachineId } : {}),
      native: machineDeps.machineSetupApply!, compose: setupDeps.machineSetupApply! }),
    buildApprovalPreview: args => params.requesterWorkflowStart && args.actionId === WORKFLOW_RUN_START_ACTION_ID_V1
      && args.context.requesterReviewRequired
      ? { ...args.defaultPreview, requesterCredentialDisclosure: params.requesterWorkflowStart.disclosure }
      : (args.context.requesterReviewRequired
        && (args.actionId === WORKFLOW_RUN_START_ACTION_ID_V1 || args.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1))
        || (args.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && args.context.scopedRequesterSessionStart)
        ? previewRequesterAppStart(args)
        : args.actionId === WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID
          ? previewHostedCheckNow(args)
          : approvalActionDeps.buildApprovalPreview?.(args),
    settingsDeclarationAction: settingsDeps.settingsDeclarationAction,
    settingsDeclarationWriteRefusal: settingsDeps.settingsDeclarationWriteRefusal,
    resetGlobalVoiceAgent: () => {},
  };
  return actionDeps;
}
