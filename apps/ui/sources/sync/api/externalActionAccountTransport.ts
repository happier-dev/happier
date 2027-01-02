import type { readReviewEngineRunSelectionV1 } from '@happier-dev/protocol/actions/executor/review/engineRunSelection';
import type { projectKeptRunSignInSelectionV1 } from '@happier-dev/protocol/execution/runs/requestedConfiguration';
import { computeMachineInstallationKeyFingerprintsV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { isInstallationKeyPinnedV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import type { RunBrowserSecretFillRequestV1 } from '@happier-dev/protocol/browser/automation/v1';
import { readStartCopySourceV1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import { projectSessionStartCopyAdmissionInputV1, readSessionCopyAdmissionV1 } from '@happier-dev/protocol/workspaces/workspaceSyncAdmissionV1';
import { sealSessionStartCopySourceV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import type { DatabaseWorktreeTargetV1 } from '@happier-dev/protocol/databases/databaseTargetIdentityV1';
import { LocalServiceActionRequestV1Schema, LocalServiceActionResultV1Schema } from '@happier-dev/protocol/local/services/actions/v1';
import { readSessionSpawnConfigurationSource } from '@happier-dev/protocol/actions/executor/sessionSpawn';
import type { MountedAgentAccountSettingsSource } from '@/agents/registry/agentScopedPluginSettingsDeclarations';
import { readMultiProviderPoolAgentIdentitiesV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import { projectBorrowedAgentAccountSettingsContext, retainAgentAccountStartSettingsV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';
import { prepareBorrowedAgentAccountSettings } from '@/sync/ops/actions/prepareBorrowedAgentAccountSettings';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { ACCOUNT_KEY_PROOF_REQUIRED } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { ExecutionRunListResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { t } from '@/text';
import { Modal } from '@/modal';
import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { DaemonLocalServiceLauncherStartRequestV1Schema, DaemonLocalServiceLauncherStartResponseV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { TELEMETRY_COLLECTOR_OWNER_OPEN_REQUIRED_V1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { createUiRunStartContentPorts, createUiStartToolServerReader, prepareUiWorkflowStartContent, readUiStartGitIdentity } from '@/sync/ops/actions/readUiStartContentOmissions';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { RunStartEnvironmentV1, RunTeamModelV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { SecretReferenceOverlayV1Schema } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import type { CopiedSessionStart } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { resolveExecutorActionsSettingsV1 } from '@/sync/domains/settings/actionsSettings';
import { isReviewArtifactHeaderV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { settingsParse } from '@/sync/domains/settings/settings';
import type { RequestOriginDeclaration } from '@happier-dev/protocol/telemetryRequestOrigin';
import { uiRequestOrigin } from '@/sync/http/requestOrigin';
import { dispatchDemoRpc } from '@/sync/runtime/demoDispatchSlots';
import { callSocketRpc, type AccountEncryptionIdentity } from '@happier-dev/sync-client';
import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionHandoffRecapFrameV1Schema, type SessionHandoffRecapFrameV1, type SessionHandoffRecapReplyV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { createEphemeralServerSocketClient } from '@/sync/runtime/orchestration/serverScopedRpc/createEphemeralServerSocketClient';
import { createScopedSocketConnectParams } from '@/sync/runtime/orchestration/serverScopedRpc/createScopedSocketConnectParams';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { isServiceDatabaseFindingStartActionIdV1, LOCAL_SERVICE_RESTART_MANAGED_ACTION_ID_V1 } from '@happier-dev/protocol/local/services/actionIdsV1';
import { LOCAL_SERVICE_START_ACTION_ID_V1, EXECUTION_RUN_LIST_ACTION_ID_V1, AGENT_MODELS_LIST_ACTION_ID_V1, APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, ACTION_INVOKE_ACTION_ID_V1, EXECUTION_RUN_SEND_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1, isKeptRunContinuationActionIdV1, isScopedDetachedRunActionIdV1, REVIEW_ENGINES_LIST_ACTION_ID_V1, REVIEW_NEW_ROUND_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_OPEN_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, SESSION_STOP_ACTION_ID_V1, WORKFLOW_DEFINITION_LIST_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { HomeCloudModelsListSelection } from '@happier-dev/protocol/actions/specs/agentCatalog';
import { readActionOperationTerminalResultV1, type ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { ACTION_OPERATION_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/operations/actionIdsV1';
import { CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { isActionAccountScopeChangedError, isActionEffectResult } from '@/sync/domains/scope/actionAccountScopeError';
import { isRetainedSessionTranscriptActionIdV1, projectRestrictedReviewEngineDiscoveryV1, readForeignRetainedSessionTranscriptTargetV1, readSessionTargetForInstalledControllerCodecV1 } from '@happier-dev/protocol/actions/externalActionBindingAuthority';
import { isOwnSessionReviewCountActionV1 } from '@happier-dev/protocol/actions/contributedActionMachineAdmissionV1';
import { readContributedActionMachineAccess } from '@/sync/domains/machines/readContributedActionMachineAccess';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { isMachineTerminalStreamActionIdV1, isSessionShellTargetV1 } from '@happier-dev/protocol/actions/specs/machineTerminalActionIdsV1';
import { readRequesterProviderMachineActionRoleV1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { projectApiTokenSessionSpawnAdmissionV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { SessionSpawnNewMachineActionInputV2Schema, admitSessionSpawnNewTargetedAuthoringInputV2, projectPresentSessionSpawnFirstInputCreationTagV1, projectSessionSpawnHomeV2, readAuthoredSessionStartSettingsV1, type SessionSpawnNewActionAuthoringInputV2, type SessionSpawnNewHomeActionInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SessionSpawnNewHomeActionSuccessV1Schema, SessionSpawnNewResultV1AnswerSchema, type SessionSpawnNewResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { createHomeSessionPictureUpload, type HomeSessionPictureSubmission } from './homeSessionInputPictures';
import { projectRestrictedSpawnPublicationFailureV1, publishRestrictedSpawnSessionV1,
    projectSessionSentSecretsV1, readRestrictedSpawnConnectedServiceSelectionV1, readRestrictedSpawnSavedSecretSelectionV1, readRequesterRunTeamCredentialSelectionV1, readRestrictedSpawnTeamSelectionV1,
    type RestrictedSpawnSelectedGrantV1, type VerifiedInstallationRecipientV1, checkRestrictedSpawnSessionRecipientV1,
    checkManagedFiniteWakeInstallationRecipientV1, loadInstallationKeysV1, loadInstallationRecipientV1, loadMachineRowRecipientV1, readAuthorizationRecipientV1, readBackgroundStartRecipientV1, checkGuestSessionInstallationRecipientV1, checkActionDeliveryInstallationRecipientV1, projectGuestInstallationRefusalV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { createSessionOwnerMetadataV1, nameSessionInOwnerMetadataV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import type { SessionSentSecretsV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import {
    readAcpConfigOptionOverridesFromMetadata, readAcpSessionModeIntentFromMetadata,
    readModelIntentUpdatedAtFromMetadata, resolveSessionModelSelectionFromMetadata,
} from '@happier-dev/agents/session/state/metadataReaders';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { readDynamicModelProbeCache, isDynamicModelProbeCacheFresh } from '@/sync/domains/models/dynamicModelProbeCache';
import { buildDynamicModelProbeCacheKey } from '@/sync/domains/models/dynamicModelProbeCacheKey';
import { computeOfferedModelOptionControls, getModelOptionsForSession, readSessionOptionValues } from '@/sync/domains/models/modelOptions';
import { AgentSessionSelectionV1Schema, readRetainedProviderSessionIdV1, type AgentSessionSelectionV1 } from '@happier-dev/protocol/runtime';
import { buildScopedSessionBirthMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { readAccountResourceSealRecipient } from './account/readAccountResourceSealRecipient';
import { createResourceDataKey } from '@/sync/encryption/resourceDataKey';
import { prepareSessionDirectTeamModelAuthorizationV1, prepareSessionDirectTeamModelCommitV1 } from '@happier-dev/protocol/sessions/creation/sessionDirectTeamModelGrantV1';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams/credentials/providerModelSelectionV1';
import { SESSION_MODEL_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createSessionDataKeyCipher } from '@/sync/encryption/sessionDataKeyCipher';
import { projectTeamDirectMaterialReconnectDenialV1 } from '@happier-dev/protocol/teams/credentials/directMaterialOpenerV1';
import { teamCredentialRefusalCodeV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { isDelegatedPresetStartV1, isPlainRestrictedReviewNewRoundBindingV1, isRestrictedProjectScriptBindingV1, readDetachedExecutionRunResumeIdV1, readRestrictedProjectScriptWorkspaceV1, readRestrictedRequesterAccountRefusalV1, RESTRICTED_PROJECT_SCRIPT_TARGET_DIRECTORY_V1, refuseActionOnSessionWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { readMachineActionAnswerV1 } from '@happier-dev/protocol/actions/executor/readMachineActionAnswerV1';
import { getActionSpec, isActionAboutSessionV1, readDirectMachineRunOrReviewKindV1, bringsPersonSignInToFullMachineV1, requestsRestrictedAttachedReviewStartV1, projectExternalActionMachineRuntimeDemandV1, projectSessionSpawnNewApiRequest } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { bindHomeDomainHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionIdsV1';
import { SharedHostedCredentialListOutputV1AnswerSchema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { resolveHomeCloudBundledAgentId } from '@happier-dev/agents/runtime/identity/routing';
import { projectConnectedServiceBindingsForChild } from '@happier-dev/protocol/connect/connectedServiceBindings';
import { roleEngineModelFieldsV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import {
    projectSessionMessageCollectBirthV1, resolveSessionBirthSettingsV1,
} from '@happier-dev/protocol/teams/managedDefaults';
import type { WorkflowRunOriginSelectionV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { resolveAgentExecutionTargetFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { deriveSessionCreationTagV1, resolveSessionSpawnCreationKeyV1, SESSION_CREATION_TAG_V1_PREFIX, SessionCreationTagV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { buildSessionSpawnInitialInputLocalIdV1 } from '@happier-dev/protocol/sessions/messages/spawnedFirstTurn';
import type { SessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { PersonalSessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import type { BrokerJobV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { bindUiBrokerAccountCustody } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import { isInstalledBrokerOAuthPin } from '@/sync/runtime/appConfig';
import { prepareInstalledBrokerPress } from '@/sync/ops/actions/actionAccountAutomationArming';
import { readCloudCredential } from '@/agents/registry/agentCloudDeclarationPresentation';
import { BUNDLED_CANONICAL_AGENT_DECLARATIONS } from '@/agents/registry/generatedBundledPluginEntries';
import { resolveAgentUiBehavior } from '@/agents/registry/registryUiBehavior';
import { createHomeDomainActionExecutorForScope } from '@/sync/api/home/homeDomainActions';
import { DeploymentEnvironmentGetInputV1Schema, DeploymentEnvironmentGetResultV1Schema,
    DeploymentEnvironmentListInputV1Schema, DeploymentEnvironmentListResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readSavedHealthWatcherKeyPinV1, readTelemetryCollectorKeyPinsV1, type TelemetryCollectorKeyPinPortsV1 } from '@happier-dev/deployments/telemetry';
import { EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1, ExternalActionAccountAuthenticationV1Schema, ExternalActionHttpErrorSchema, ExternalActionMachineBootstrapV1Schema,
    ExternalActionRequestEnvelopeV1Schema, parseExternalActionResponseEnvelopeV1, readExternalActionResponseExecutionV1, projectExternalActionHttpFailureV1, ExternalActionExecutionAuthorizationAnswerV1Schema,
    ExternalActionExecutionAuthorizationRequestV1Schema, bindExternalActionExecutionAuthorizationHttpPathV1, isExternalActionInstallationRecipientMismatchV1, isRestrictedWorkflowStartBindingV1, isScopedDetachedRunBindingV1, startsEncryptedForeignRunV1,
    isExternalActionSubmittedUnknownHttpResponse, projectExternalActionManagedAdmissionV1, projectExternalActionWorkflowPreparationTargetV1,
    projectExternalSessionCloudActionScopeV1, type ExternalActionExecutionAuthorizationRequestV1, type ExternalActionExecutionAuthorizationV1,
    type ExternalActionRequestEnvelopeV2, type ExternalActionWorkflowPreparationV1, type ReviewedActionChildHttpProofV1, type RequesterRunTeamCredentialSelectionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { isExternalActionAuthorizationBoundToEnvelope, encodeReviewedActionChildHttpProofV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { isDeploymentReadOnlyCarrierAdmissionV1, isRestrictedDeploymentCarrierCodecV1, readRestrictedDeploymentDatabaseWriteRefusalV1, readRestrictedDeploymentTeamPickerV1, sealExternalActionOwnInstallationInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { ReviewRunKeyV1Schema, WorkflowRunReviewKeyV1Schema, attachSavedProviderDescribeV1, readManagedFiniteWakeControllerOwnerAccountIdV1, hasRestrictedProjectCopySourceV1, sealExternalActionRequesterAccountContextV1, sealVerifiedActionDeliveryV1, sealManagedControllerActionCodecV1, isManagedControllerCodecActionV1, isPlainRestrictedBackgroundStartBindingV1, usesManagedControllerExternalActionCodecV1, isTelemetryCollectorKeyPinRequiredV1, readExecutorKeyPinFromMachineContentV1, readTelemetryEnvironmentContentV1, ExternalActionRequesterInvocationV1Schema, projectExternalActionRequesterInvocationV1, savedProviderDescribeTargetV1,
    type InstallationKeyPinV1, type ExternalActionRequesterInvocationV1, type InstallationRecipientV1, type RequestedSecretAnswerV1, type RestrictedSessionBirthV1, type TelemetryCollectorKeyPinV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { computePluginUiSelectedActionInputDigestV1 } from '@happier-dev/protocol/plugins/ui/selectedActionInput';
import { projectPrivateMountedDatabaseReadInputV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { createExternalActionContinuationCipherV2, openExternalActionResponseV2, prepareRecipientSealedExternalActionTransportV2, projectExternalActionAccountMaterialV2, sealExternalActionRequestV2, splitExternalActionInvocationContentV1, type ExternalActionEncryptionBindingV2,
    type ExternalActionEncryptionMaterialV2, type ExternalActionInvocationMaterialV2, type ExternalActionRetainedWorkflowRootV1 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectWorkflowRequesterConfirmationInputV1, readWorkflowFullReplayRequestV1, readWorkflowRunMaterializationSourceV1, readWorkflowStartRunsV1, readWorkflowStartSourceRunIdV1, type WorkflowRunStartRequestV1, WorkflowDefinitionListRequestV1Schema, WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { readWorkflowRunNamedSessionIdsV1, readWorkflowRunSavedSourcesV1 } from '@happier-dev/protocol/workflows/workflowRunSourcesV1';
import { readRequestPluginWorkV1 } from '@happier-dev/protocol/plugins/data/requestPluginWorkV1';
import { readHttpRequestHeaderRevisions, type RequestPluginDataExchange } from '@/sync/api/plugins/data/requestPluginData';
import { readRestrictedWorkflowActionRefusalV1, readRestrictedWorkflowRunStepActionIdsV1, readWorkflowRunApprovalProfileIdsV1, readWorkflowRunSignInNeedsV1, readWorkflowReplaySignInChoicesV1, readWorkflowReplayStartRequestV1, readWorkflowStartLaunchChoicesV1, readWorkflowStartContentProbesV1 } from '@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1';
import { readBackgroundRunAccountsV1, sealWorkflowStartEnvironmentsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { createWorkflowRunBirthKeysV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { deriveAdmittedDetachedReviewIdV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { ReviewNewRoundInputV1Schema } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';
import { readReviewRunRequestV1 } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import { deriveExecutionRunIdFromActionRequestId, isAttachedExecutionRunStartV1, readBackgroundRunAgentTargetV1 } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { readWorkflowRunStartRecipientV1, openRunStartChoicesReceiptV1, prepareBorrowedReviewRoundModelV1, projectRunStartSignInSelectionV1, readRunStartEnvironmentChoiceV1, readReviewRoundStartSelectionV1, sealReviewRunnerChoiceV1, sealRunStartChoicesReceiptV1,
    type RunStartChoiceV1 } from '@happier-dev/protocol/execution/runs/runStartChoicesReceiptV1';
import { projectArmedWorkflowLaunchFactsV1, projectWorkflowMaterializationLaunchFacts } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { readWorkflowStartRunIdV1, requiresWorkflowRunBirthV1 } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { AnyClientUpgradeRequiredV1Schema, CLIENT_UPGRADE_REQUIRED_HTTP_STATUS } from '@happier-dev/protocol/clientCompatibility/upgradeRequiredV1';
import { createActionExecuteFailureError, isActionOutcomeUnknownErrorCodeV1, parseActionExecuteFailure, projectActionFailureCauseV1, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { withActionFailureDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import type { ActionRequiredAuthority } from '@happier-dev/protocol/actions/metadata';
import { deriveApprovalRequestSourceIdFromIdentityV1 } from '@happier-dev/protocol/approvals/creation';
import { deriveAccountScopedArtifactIdV1 } from '@happier-dev/protocol/artifacts/idScope';
import { createGuestReviewBirth } from './createGuestReviewBirth';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { readAuthTokenProvenance } from '@happier-dev/protocol/auth/authToken';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { PROVIDER_MODEL_PROJECTION_ACTION_ID_V1 } from '@happier-dev/protocol/providers/providerActionIdsV1';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { requesterProviderConnectionReaderV1 } from '@happier-dev/protocol/providers/providerActionOwnershipV1';
import { sealSessionModelTransitionProviderV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { openSelectedProviderCredentialsV1, selectProviderConnectionForActionV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import { readProviderCatalogForAction } from '@/sync/engine/settings/providerCatalogEngine';
import { homeDomainFailureCode } from '@/sync/api/home/homeDomainActions';
import { maySendSavedSecretToComputerV1 } from '@happier-dev/protocol/account/settings/savedSecretComputerV1';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { publishGuestSessionSavedSecretGrants, readSessionGuestInstallationTarget } from '@/sync/ops/connectedAccounts/sessionProjectSelection';
import { artifactContentUnavailable, captureLazyActionAccountContext, withActionAccountRequestSignal, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { parseTokenPayload } from '@/utils/auth/parseToken';
import { isLegacyHomeAccountToken } from '@/auth/context/credentialAuthority';
import { waitForAccountEncryptionObservation } from '@happier-dev/sync-client';
import { resolveCodingPromptBehaviorV1 } from '@happier-dev/protocol/prompts/codingPromptBehaviorV1';
import { listRestrictedStartProviderSessionGrantsV1, prepareRestrictedRunStartContentV1, prepareRestrictedSessionStartV1, projectSealedSessionStartSettingsV1, projectRestrictedStartProviderV1, type RestrictedStartLaunchProfileV1, type RestrictedSessionStartValuesV1, type PreparedRestrictedSessionStartV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { deriveScopedStartSessionIdV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { readUiStartProjectKey, readUiStartSkillRules } from '@/sync/ops/actions/readUiStartSkillRules';
import { mergeSessionBirthMemoryV1, readSessionMemoryEnabledV1 } from '@happier-dev/protocol/sessions/context/sessionContextV1';
import { EXECUTION_RUN_ENSURE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { prepareRestrictedStartPromptsV1 } from '@happier-dev/protocol/sessions/creation/restrictedStartPromptsV1';
import { createUiStartPromptPorts, readUiCrewLeadMemory } from '@/sync/ops/actions/readUiStartPrompts';
import { readAccountSessionControlTarget } from '@/sync/ops/sessionMachineTarget';
import { SessionSnapshotReadError } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readAcpCatalogInContext } from '@/sync/api/account/apiAcpCatalog';
import { readSelectedProfileCatalogProfileInContext } from '@/sync/api/account/apiProfileCatalog';
import { prepareRetainedCrewRunStartsV1, type RetainedCrewRunStartsV1 } from '@happier-dev/protocol/sessions/crews/crewRowStartAvailabilityV1';
import type { RunOwnAgentV1 } from '@happier-dev/protocol/sessions/creation/restrictedStartAgentV1';
import { createForeignWorkflowOwnAgentPresetCheck, prepareForeignRunLaunch, readForeignRunLaunchProfile, readForeignWorkflowJobPresetSettings } from '@/sync/api/account/prepareForeignWorkflowLaunch';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { randomUUID } from '@/platform/randomUUID';
import type { CarriedAskV1 } from '@happier-dev/protocol/approvals/carriedAskV1';
import { readProjectRequestRowsScopeV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { applyRepositoryWorkflowCatalogConsentOnDevice, readProjectRequestRowsOnDevice, readStartProjectOnDevice, saveProjectRequestRowsOnDevice } from '@/sync/api/projects/projectRequestDevice';
import { resolveWorkspaceSyncExecutionMachineIdV1 } from '@happier-dev/protocol/workspaces/workspaceSyncTopology';
import { readWorkspaceSyncProjectOpenV1, readsWorkspaceSyncRequestRowsV1, type PreparedWorkspaceSyncRequestV1, type WorkspaceSyncRequestRowsV1 } from '@happier-dev/protocol/workspaces/workspaceSyncRequestRowsV1';
import { executeRequesterActionOperationV1, readRequesterOperationRequestV1 } from '@happier-dev/protocol/actions/operations/requesterReadV1';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { projectStoredAccountLeveledSettingsV1, type SessionMessageCollectBirthV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { projectStoredAccountAutomaticUsageLimitWaitV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { isMachineReportedOfflineV1 } from '@happier-dev/protocol/machines/machineReachabilityV1';
import { MachinePublishedRowV1Schema, type MachinePublishedRowV1 } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import type { ManagedMachinePrivateCreationSetupV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { readManagedCreationSetupSecrets } from '@/sync/api/machines/readManagedCreationSetupSecrets';
import { sealSessionRunStartWorkKeyV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { readMachineActionBootstrap, readMachineRows } from '@/sync/api/machines/machineRowsApi';
import { readOwnMachineExecutorKeyPinV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { holdsReplacedAccountKeys } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { readAccountE2eeCustody } from '@/auth/storage/tokenStorage';
import { getCachedServerFeaturesSnapshot, getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import { createStartPoolReads } from '@/sync/ops/connectedAccounts/prepareForeignStartPools';
import { createSavedSecretComputerInContext, readSavedSecretContentsInContext, readSavedSecretReferenceInContext, readSavedSecretValuesInContext, readSelectedSavedSecretRevisionsInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { projectConnectedServiceBindingsToQualifiedPurposeBindingSnapshot } from '@happier-dev/cli-common/connectedAccounts/sessionPurposeBindingProjection';
import { createUiTeamDirectMaterialClient } from '@/sync/ops/connectedAccounts/teamDirectMaterial';
import { createPickedAccountStartReads } from '@/sync/ops/connectedAccounts/pickedAccountStartReads';
import { MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { MACHINE_MANAGE_REQUIRED, MACHINE_OFFLINE_AVAILABILITY_DIAGNOSTIC, MachineTargetV1Schema, readMachineAvailabilityDiagnosticV1, type MachineAccessRefusalCodeV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { readSessionProjectFilesCopySourceOperandV1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import { WORKFLOW_PROJECT_FILES_COPY_SOURCE_OFFLINE_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { prepareUiManagedWorkflowPlacement } from '@/sync/api/machines/managedPresetAcquireOrigin';
import { resolveFreshMachineAdministrationExecutionTarget } from '@/sync/domains/machines/administration/useTargetSelection';
import { readManualSpawnPublication, retainManualSpawnPublication, type ManualSpawnCommittedSession } from '@/sync/domains/session/spawn/manualSpawnPublication';
import { areServerAccountScopesEqual, readServerAccountScopeOwnerLifetime, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { captureServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { hasSessionMachineAccountEnrollment, readSessionMachineEncryptionRefusal } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1, MACHINE_SETUP_PLAN_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { MachineSetupApplyInputV1Schema, MachineSetupCombinedPlanInputV1Schema, MachineSetupPlanInputV1Schema,
    type MachineSetupOpaquePresetSourceV1, type MachineSetupRequesterPresetV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { readsAccountContentOnMachineV1 } from '@happier-dev/protocol/actions/agentStartActions';
import { prepareRequesterAccountCredentials, resolveAccountProofKeys } from '@/sync/ops/actions/requesterSessionSpawnPreparation';
import { readRequesterReviewerRoleRefusalV1 } from '@happier-dev/protocol/prompts/roles/requesterRolesV1';
import { readUiRequesterRoles } from '@/sync/ops/roles/roleSources';
import { tellRequesterMachineAccountNames, tellRequesterMachineUseOnce } from '@/sync/ops/account/requesterMachineNotice';
import { PROJECT_FINITE_ACTION_RPC_METHODS_V1 } from '@happier-dev/protocol/actions/projectActionFamily';
import { isWorkspaceSyncRelationshipWriteActionId } from '@happier-dev/protocol/actions/actionIds';
import { isProjectWorkspaceSyncOpenActionV1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { WORKSPACE_SYNC_RELATIONSHIP_WRITE_ACTION_INPUT_SCHEMAS_V1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { AccountScopedContentRootRequiredError, admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, type AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { fetchAccountEncryptionIdentity, fetchAccountEncryptionMode, readSettledAccountEncryptionIdentity } from '@/sync/api/account/apiAccountEncryptionMode';
import { resolveAccountScopedCryptoMaterialFromCredentials, resolveCurrentAccountScopedCryptoMaterialSnapshot } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { resolveScopedAccountEncryption } from '@/sync/encryption/scopedAccountEncryption';
import { HappyError } from '@/utils/errors/errors';
import { readMachineName } from '@/utils/sessions/machineDisplayNames';
import { readHomeTransportFailure, ServerFetchWriteTimeoutError, type ServerFetch } from '@/sync/http/client';
import { hasCurrentMachineMetadata, readMachineInventoryRowReadiness } from '@/sync/domains/machines/resolveServerScopedMachines';
import { readServerUnreachableFetchCode, SERVER_UNREACHABLE_ERROR_CODE } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { projectNativeJsonValueForTransport, sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isDeploymentDatabaseStatementWriteAdmissionV1, isDeploymentReadCarrierAdmissionV1, isExactDeploymentBuildLogCarrierAdmissionV1,
    isDeploymentEnvironmentMachineReadAdmissionV1, projectDeploymentReadAdmissionV1, readDeploymentReadAdmissionHomeIdV1,
    type DeploymentEnvironmentMachineReadAdmissionV1, type DeploymentReadAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_REVIEWED_CHILD_HEADER,
} from '@happier-dev/protocol/actions/externalActionApi';

import { DEPLOYMENT_BACKUP_HISTORY_ACTION_ID_V1, isDeploymentRolloutActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { isDeploymentBackupNativeAdmissionV1, projectDeploymentNativeAdmissionV1,
    type DeploymentBackupNativeAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';

type BackupHistoryCarrier = Extract<DeploymentBackupNativeAdmissionV1, { actionId: typeof DEPLOYMENT_BACKUP_HISTORY_ACTION_ID_V1 }>;

type MachineCustody = Readonly<{
    sessionReceiverMachineId?: string;
    scopedAttachedReviewStart?: true;
    operationProtocolCapabilities?: unknown;
    /** The Home's word on how this person starts Sessions here; `scoped` hands over no Account credentials. */
    sessionStart?: import('@happier-dev/protocol/machines/machineAccessV1').AccessibleMachineAccessV1['sessionStart'];
    accessClass?: MachinePublishedRowV1['accessClass'];
    managedMachineRef?: MachinePublishedRowV1['managedMachineRef'];
    role?: import('@happier-dev/protocol/machines/machineAccessV1').AccessibleMachineAccessV1['role'];
    accountMode: 'plain' | 'e2ee'; installationId: string; installationMlDsa65PublicKey?: string;
    custodian: Readonly<{ accountId: string; displayName?: string | null }>;
}>;

type HostResourceFrameReceiver = (value: unknown) => void;

/** One persisted manual Start can read its prior birth using this exact request's Account. */
export type RecoverScopedSessionStart = Readonly<{
    attempt: Parameters<typeof readManualSpawnPublication>[0] & Readonly<{ firstTurnLocalId: string }>;
    beforeDispatch: boolean;
    readCommittedSession(account: LazyActionAccountContext): Promise<ManualSpawnCommittedSession | null>;
}>;
/** The retained authored Setup of this App's Cloud Computer Start. */
export type ForegroundManagedCreationSetup = Readonly<{
    homeId: string;
    managedId: string;
    creationSetup: ManagedMachinePrivateCreationSetupV1;
}>;
type ScopedSessionStartRecovery = Readonly<{ recoverScopedSessionStart?: RecoverScopedSessionStart }>;

/** Retained by one UI press, only if its issued response was lost. */
export type UiActionResponseRecovery = {
    resume?: (ports: Readonly<{
        account: LazyActionAccountContext;
        signal?: AbortSignal;
        readApproval: (artifactId: string, requestId: string) => Promise<ActionExecuteResult | null>;
        readOperation?: (machineId: string, requestId: string, result: ActionExecuteFailure) => Promise<ActionExecuteResult>;
        onDeploymentCandidateAuthorized?: (token: string) => void;
    }>) => Promise<ActionExecuteResult>;
};
/**
 * One start's sealed request, kept in memory by the press that sent it. The Home accepts a Retry only as the exact
 * request it admitted, and sealing again changes its bytes. Never stored or logged.
 */
export type UiActionSentRequest = {
    sent?: Readonly<{
        binding: ExternalActionEncryptionBindingV2;
        input: ReturnType<typeof projectNativeJsonValueForTransport>;
        envelope: ExternalActionRequestEnvelopeV2 | ReturnType<typeof ExternalActionRequestEnvelopeV1Schema.parse>;
        /** Keep the admitted saved choices and pool reads together on a retry of the same start. */
        runStartPools?: Readonly<{
            groups: ReturnType<typeof createStartPoolReads>['groups'];
            defaultsByAgentTargetKey: Record<string, ConnectedServiceBindingsV2> | undefined;
        }>;
        /** The one-request key it was sealed with for another Account's Machine; never this Account's own key. */
        requestKey?: ExternalActionInvocationMaterialV2;
    }>;
};
export type ResendRolloutRequest = (signal: AbortSignal) => Promise<ActionExecuteResult>;

type DeploymentReviewTransport = Readonly<{
    onLostRolloutResponse?: (resend: ResendRolloutRequest) => void;
    responseRecovery?: UiActionResponseRecovery;
    deploymentReview?: ExternalActionExecutionAuthorizationRequestV1['deploymentReview'];
    onDeploymentCandidateAuthorized?: (token: string) => void;
}>;
const failure = (errorCode: string): ActionExecuteFailure => errorCode === 'connected_account_own_machine_required'
    ? { ok: false, errorCode, error: t('session.startFailure.cause.connected_account_own_machine_required'), effectAttempted: false }
    : { ok: false, errorCode, error: errorCode };

function readMintUpgradeRefusal(status: number, body: unknown): ActionExecuteFailure | null {
    if (status !== CLIENT_UPGRADE_REQUIRED_HTTP_STATUS) return null;
    const upgrade = AnyClientUpgradeRequiredV1Schema.safeParse(body);
    if (!upgrade.success) return null;
    return {
        ...failure('client_update_required'),
        effectAttempted: false,
        failureCause: { phase: 'home.authorization.mint', errorClass: 'HttpStatusError', errorCode: upgrade.data.error, httpStatus: status },
    };
}

function projectInvalidExecutionAuthorization(error: Parameters<typeof isExternalActionInstallationRecipientMismatchV1>[0]): ActionExecuteFailure {
    return isExternalActionInstallationRecipientMismatchV1(error)
        ? projectGuestInstallationRefusalV1('machine_key_changed') : failure('admission_unavailable');
}

export function projectSessionSpawnHome(input: SessionSpawnNewActionAuthoringInputV2,
    executionTarget: { serverId: string; machineId: string }) {
    return projectSessionSpawnHomeV2(input, executionTarget,
        serverId => areServerProfileIdentifiersEquivalent(serverId, executionTarget.serverId));
}

export function readOriginalAccountActionAuthentication(token: string) {
    const claims = parseTokenPayload(token);
    const provenance = readAuthTokenProvenance(claims, { allowLegacyHome: false });
    const extras = typeof claims.extras === 'object' && claims.extras !== null && !Array.isArray(claims.extras)
        ? claims.extras as Readonly<Record<string, unknown>> : {};
    const authentication = ExternalActionAccountAuthenticationV1Schema.safeParse({ kind: 'account', tokenEpoch: claims.tokenEpoch ?? extras.tokenEpoch });
    return provenance?.provenance.kind === 'account' && provenance.provenance.authority === 'present_user' && authentication.success
        ? authentication.data : null;
}

export async function admitDirectTeamModelChange(input: Readonly<{
    account: LazyActionAccountContext;
    sessionId: string;
    machineId: string;
    requestId: string;
    selection: TeamCredentialProviderModelSelectionV1;
    context?: ActionExecutorContext;
}>) {
    const { account, context, selection, sessionId } = input;
    const signal = context?.signal;
    const authentication = readOriginalAccountActionAuthentication(account.credentials.token);
    if (!account.serverIdentityId || !authentication) return failure('admission_unavailable');
    const { accountMode } = await account.resolveAccountEncryption(signal);
    const crypto = accountMode === 'e2ee'
        ? await resolveActionAccountOwnerCrypto(account, signal, 'fresh-authority', undefined, { includeContentRoot: true }).catch(error => {
            if (error instanceof AccountScopedContentRootRequiredError) return null;
            throw error;
        }) : null;
    if (accountMode === 'e2ee' && !crypto) return failure('content_unavailable');
    const prepared = prepareSessionDirectTeamModelAuthorizationV1({ ...input,
        serverIdentityId: account.serverIdentityId, accountId: account.accountId, authentication,
        crypto: crypto ? { ...crypto, randomBytes: getRandomBytes } : null,
    });
    const headers = { 'Content-Type': 'application/json',
        ...(context?.authority === 'account_automation' ? { [AUTHORITY_CEILING_HEADER_V1]: context.authority } : {}) };
    account.assertCurrent();
    const response = await account.request(bindExternalActionExecutionAuthorizationHttpPathV1(SESSION_MODEL_SET_ACTION_ID_V1), {
        method: 'POST', headers, body: JSON.stringify(prepared.request), signal,
    }, { includeAuth: true, retry: 'none', requestOrigin: ACTION_MINT_ORIGIN, requestTraceId: input.requestId });
    const body: unknown = await response.json().catch(() => null);
    account.assertCurrent();
    signal?.throwIfAborted();
    if (!response.ok) {
        const upgrade = readMintUpgradeRefusal(response.status, body);
        if (upgrade) return upgrade;
        const refusal = ExternalActionHttpErrorSchema.safeParse(body);
        return refusal.success && (!('requestId' in refusal.data)
            || refusal.data.requestId === undefined || refusal.data.requestId === input.requestId)
            ? projectExternalActionHttpFailureV1(refusal.data) : failure('admission_unavailable');
    }
    const signed = ExternalActionExecutionAuthorizationAnswerV1Schema.safeParse(body);
    if (!signed.success) return projectInvalidExecutionAuthorization(signed.error);
    if (!prepared.matches(signed.data) || signed.data.binding.accountEncryptionMode !== accountMode) {
        return failure('admission_unavailable');
    }
    if (!signed.data.binding.sessionDirectTeamModelNeedsGrant) return { ok: true as const };
    const prepareCommit: UiDirectTeamModelCommit = ({ sessionCipher, teamCredentialBindings, assertCurrent }) =>
        prepareSessionDirectTeamModelCommitV1({
            authorization: signed.data, sessionId, sessionCipher, teamCredentialBindings, randomBytes: getRandomBytes,
            assertCurrent: () => { assertCurrent(); account.assertCurrent(); signal?.throwIfAborted(); },
            async request(path, data, proofHeaders) {
                const result = await account.request(path, { method: 'POST', headers: { ...headers, ...proofHeaders },
                    body: JSON.stringify(data), signal }, { includeAuth: true, retry: 'none' });
                return { status: result.status, body: await result.json().catch(() => null) };
            },
            async open(proofHeaders) {
                const material = createUiTeamDirectMaterialClient({ request: account.request, accountMode, headers: { ...headers, ...proofHeaders },
                    readOwnerMaterial: async () => {
                        if (!crypto) throw new AccountScopedContentRootRequiredError();
                        return crypto.material;
                    },
                });
                return await material.open({ teamId: selection.teamId, resourceId: selection.resourceId,
                    consumer: { kind: 'session', sessionId }, slot: { kind: 'provider_model' }, signal });
            },
        });
    return { ok: true as const, prepareCommit };
}

export type UiDirectTeamModelCommit = (input: Pick<Parameters<typeof prepareSessionDirectTeamModelCommitV1>[0],
    'sessionCipher' | 'teamCredentialBindings' | 'assertCurrent'>) => ReturnType<typeof prepareSessionDirectTeamModelCommitV1>;

export async function executeOriginalAccountRequesterOperation(params: Readonly<{
    account: LazyActionAccountContext;
    actionId: string;
    input: unknown;
    requestId: string;
    authority?: ActionRequiredAuthority;
    context?: ActionExecutorContext;
    signal?: AbortSignal;
}>): Promise<ActionExecuteResult | null> {
    const { account } = params;
    if (!account.serverIdentityId || account.credentialAuthorityKind !== 'account') return null;
    const operation = readRequesterOperationRequestV1(params.actionId, params.input);
    if (!operation) return null;
    const { serverId } = operation.input;
    if (serverId !== account.serverIdentityId && !areServerProfileIdentifiersEquivalent(account.serverId, serverId)) {
        return failure('server_scope_mismatch');
    }
    const authentication = readOriginalAccountActionAuthentication(account.credentials.token);
    if (!authentication) return null;
    const serverIdentityId = account.serverIdentityId;
    // The reader's persisted Account mode decides whether the executor key must be pinned; Home's root only echoes it.
    const { accountMode } = await account.resolveAccountEncryption(params.signal);
    const waitForTerminal = operation.actionId === ACTION_OPERATION_GET_ACTION_ID_V1 && operation.input.waitForTerminal === true;
    const read = (request: ServerFetch, signal?: AbortSignal) => executeRequesterActionOperationV1({
        ...operation, accountId: account.accountId, accountEncryptionMode: accountMode, serverIdentityId, tokenEpoch: authentication.tokenEpoch,
        requestId: params.requestId, context: params.context, randomBytes: getRandomBytes,
        accountProofKeys: resolveAccountProofKeys(account.credentials),
        request: async (path, body, onIssued) => {
            const response = await request(path, { method: 'POST', headers: { 'Content-Type': 'application/json',
                ...(params.authority === 'account_automation' ? { [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' } : {}) },
                body: JSON.stringify(body), ...(signal ? { signal } : {}) }, { includeAuth: true, retry: 'none', onIssued });
            const value: unknown = await response.json().catch(error => {
                if ((onIssued && !(error instanceof SyntaxError)) || (waitForTerminal && readServerUnreachableFetchCode(error))) throw error;
                return undefined;
            });
            signal?.throwIfAborted();
            account.assertCurrent();
            return { status: response.status, value };
        },
        readExecutorKeyPin: async machineId => readOpenedExecutorKeyPin(account, machineId),
    });
    // Resume the admitted operation with a fresh read authorization and codec.
    return waitForTerminal
        ? account.withReconnectableReadRequest(params.signal, read)
        : withActionAccountRequestSignal(account, params.signal, signal => read(account.request, signal));
}

/** Read the installation pin from opened Machine content. Plain content leaves the key Home-vouched. */
export function readOpenedExecutorKeyPin(account: LazyActionAccountContext, machineId: string, requireOpenedContent = false) {
    return readOpenedExecutorKeyPinForScope(account.accountLifetime.scope, machineId, requireOpenedContent);
}

function readOpenedMachineForScope(scope: ServerAccountScope | null, machineId: string) {
    const { profileScope, machines } = storage.getState();
    return areServerAccountScopesEqual(profileScope, scope) ? machines[machineId] : undefined;
}

export function readOpenedExecutorKeyPinForScope(scope: ServerAccountScope | null, machineId: string, requireOpenedContent = false) {
    const machine = readOpenedMachineForScope(scope, machineId);
    if (!machine?.metadata || machine.availability?.kind === 'locked' || !machine.storageMode) {
        return requireOpenedContent ? null : undefined;
    }
    return readExecutorKeyPinFromMachineContentV1({ machineId, contentMode: machine.storageMode,
        installationKeyFingerprint: machine.metadata.installationKeyFingerprint,
        installationXWingKeyFingerprint: machine.metadata.installationXWingKeyFingerprint });
}

/** Join the inventory owner's exact read before handing a required pin to the installation sealer. */
async function readRequiredOpenedExecutorKeyPin(
    account: LazyActionAccountContext, machineId: string, signal?: AbortSignal,
): Promise<ReturnType<typeof readOpenedExecutorKeyPin>> {
    const { scope } = account.accountLifetime;
    const state = storage.getState();
    if (!areServerAccountScopesEqual(state.profileScope, scope)) return null;
    const machine = state.machines[machineId];
    if (!machine || (!hasCurrentMachineMetadata(machine) && readMachineInventoryRowReadiness(machine) === 'pending')) {
        await withActionAccountRequestSignal(account, signal, async ownedSignal => {
            const { sync } = await import('@/sync/sync');
            account.assertCurrent();
            ownedSignal?.throwIfAborted();
            if (!sync || !areServerAccountScopesEqual(storage.getState().profileScope, scope)) return;
            let onAbort: (() => void) | undefined;
            try {
                const read = sync.ensureMachineInventoryTarget({ serverId: account.serverId, machineId });
                // Cancellation leaves the shared inventory read available to the Project and other callers.
                const cancelled = new Promise<never>((_, reject) => {
                    onAbort = () => reject(ownedSignal?.reason);
                    ownedSignal?.addEventListener('abort', onAbort, { once: true });
                });
                await Promise.race([read, cancelled]);
            } catch (error) {
                account.assertCurrent();
                ownedSignal?.throwIfAborted();
                if (parseActionExecuteFailure(error)) throw error;
                const code = readHomeTransportFailure(error) ?? 'machine_inventory_unavailable';
                throw createActionExecuteFailureError({ ...failure(code), effectAttempted: false,
                    failureCause: projectActionFailureCauseV1(error, 'machines.inventory') });
            } finally {
                if (onAbort) ownedSignal?.removeEventListener('abort', onAbort);
            }
            account.assertCurrent();
            ownedSignal?.throwIfAborted();
        });
    }
    return readOpenedExecutorKeyPinForScope(scope, machineId, true);
}

export function readActiveContentRoot(account: LazyActionAccountContext): Uint8Array | undefined {
    return readAccountE2eeCustody(account.credentials) === 'active'
        ? resolveAccountScopedCryptoMaterialFromCredentials(account.credentials, true, true).contentRoot : undefined;
}

/**
 * The key of the person's own computer that may receive their sign-in, confirmed by the binding their Account content
 * root sealed: null when nothing confirms it, undefined when this device holds no root and can't tell.
 */
export function readConfirmedOwnExecutorKeyPin(account: LazyActionAccountContext, machine: MachinePublishedRowV1 | null) {
    const contentRoot = readActiveContentRoot(account);
    if (!contentRoot) return undefined;
    if (!account.serverIdentityId) throw createActionExecuteFailureError({ ok: false, errorCode: 'home_identity_unavailable',
        error: 'home_identity_unavailable', effectAttempted: false });
    return machine && readOwnMachineExecutorKeyPinV1({ homeId: account.serverIdentityId, accountId: account.accountId, contentRoot, machine });
}

function nameOfflineActionMachine(account: LazyActionAccountContext, machineId: string, failure: ActionExecuteFailure): ActionExecuteFailure {
    if (failure.errorCode !== 'target_unavailable') return failure;
    const diagnostic = readMachineAvailabilityDiagnosticV1(failure.details);
    if (diagnostic?.reason !== 'machine_offline' || (diagnostic.machineId && diagnostic.machineId !== machineId)) return failure;
    const machineDisplayName = readMachineName(readOpenedMachineForScope(account.accountLifetime.scope, machineId));
    return machineDisplayName ? { ...failure, details: { ...readRecord(failure.details), diagnostic, machineDisplayName } } : failure;
}

function readOfflineActionMachineFailure(account: LazyActionAccountContext, machine: MachinePublishedRowV1 | null | undefined): ActionExecuteFailure | null {
    if (!machine || !isMachineReportedOfflineV1(machine)) return null;
    return nameOfflineActionMachine(account, machine.id, {
        ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', effectAttempted: false,
        details: MACHINE_OFFLINE_AVAILABILITY_DIAGNOSTIC,
    });
}

/**
 * The pin for a sign-in to the person's own computer. Until the Account is enrolled, a computer paired before 0.3 can't
 * have the binding yet, so the key its content names still counts there. A computer without one that is offline has to
 * come back first, so the person reads that.
 */
async function readOwnSignInExecutorKeyPin(
    account: LazyActionAccountContext, machineId: string, signal?: AbortSignal, admittedMachine?: MachinePublishedRowV1,
    admittedIdentity?: AccountEncryptionIdentity, admittedIdentitySettled?: boolean,
) {
    if (readActiveContentRoot(account)) {
        const machine = admittedMachine?.id === machineId
            ? admittedMachine : (await readPublishedMachineAtHome(account, machineId, signal)) ?? null;
        const confirmed = readConfirmedOwnExecutorKeyPin(account, machine);
        if (confirmed || holdsReplacedAccountKeys(account.credentials)) {
            return confirmed;
        }
        // A settled `true` counts; a settled `false` never opens the older pin.
        // Only when the computer has no confirmed pin and settled pqEnrollmentAvailable is not true,
        // read live first, then decide as today.
        const pqEnrollmentAvailable = admittedIdentity?.pqEnrollmentAvailable === true
            ? true
            : admittedIdentity && !admittedIdentitySettled
                ? admittedIdentity.pqEnrollmentAvailable
                : (await readActionAccountFreshAuthority(account, signal, 'fresh-authority')).identity?.pqEnrollmentAvailable;
        const pin = pqEnrollmentAvailable ? confirmed : readOpenedExecutorKeyPin(account, machineId);
        if (!pin) {
            const offline = readOfflineActionMachineFailure(account, machine);
            if (offline) throw createActionExecuteFailureError(offline);
        }
        return pin;
    }
    return readOpenedExecutorKeyPin(account, machineId);
}

/** Whether this device lists the Session as encrypted. An older one stays encrypted after its Account moved to Plain. */
function isEncryptedSessionHere(account: LazyActionAccountContext, sessionId: string | undefined): boolean {
    if (!sessionId) return false;
    const { sessions, sessionListRowsByServerId } = storage.getState();
    const opened = sessions[sessionId];
    const session = opened && areServerProfileIdentifiersEquivalent(opened.serverId, account.serverId)
        ? opened : readSessionListRowForServerId(sessionListRowsByServerId, account.serverId, sessionId);
    return session !== null && session.encryptionMode !== 'plain';
}

function projectActionMachine(source: (Pick<MachinePublishedRowV1, 'id' | 'kind' | 'active' | 'revokedAt' | 'replacedByMachineId'
    | 'installationId' | 'dataEncryptionKey' | 'runnerContentKeyBinding' | 'access' | 'installationMlDsa65PublicKey'>
    & Partial<Pick<MachinePublishedRowV1, 'managedMachineRef' | 'accessClass' | 'operationProtocolCapabilities'>>) | null | undefined) {
    const projection = ExternalActionMachineBootstrapV1Schema.safeParse(source && {
        id: source.id, kind: source.kind, active: source.active, revokedAt: source.revokedAt,
        managedMachineRef: source.managedMachineRef,
        replacedByMachineId: source.replacedByMachineId, installationId: source.installationId,
        dataEncryptionKey: source.dataEncryptionKey, runnerContentKeyBinding: source.runnerContentKeyBinding,
        ...(source.access ? { access: source.access } : {}),
    });
    return projection.success ? { ...projection.data, accessClass: source?.accessClass,
        operationProtocolCapabilities: source?.operationProtocolCapabilities,
        installationMlDsa65PublicKey: source?.installationMlDsa65PublicKey ?? null } : null;
}

/** The reader's own Home header read and Artifact opener supply Environment collector pins. */
function createTelemetryCollectorKeyPinPorts(account: LazyActionAccountContext, signal?: AbortSignal): TelemetryCollectorKeyPinPortsV1 {
    return {
        listEnvironments: async environmentIds => {
            const transport = getActionSpec('deployments.environments.list').serverTransport;
            if (!transport || !account.serverIdentityId) return [];
            const { path } = bindHomeDomainHttpRequestV1({ transport, inputSchema: DeploymentEnvironmentListInputV1Schema,
                input: { serverId: account.serverIdentityId, environmentIds: [...environmentIds] } });
            const response = await account.request(path, { method: 'GET', ...(signal ? { signal } : {}) },
                { includeAuth: true, retry: 'none' });
            const page = DeploymentEnvironmentListResultV1Schema.safeParse(await response.json().catch(() => undefined));
            account.assertCurrent();
            return response.ok && page.success && page.data.ok ? page.data : [];
        },
        readArtifacts: async artifactIds => (await account.readArtifactContents(artifactIds, { ...(signal ? { signal } : {}) }))
            .map(read => read.status === 'fulfilled' ? read.value : null),
        readSourceGrantArtifact: (artifactId, projectSourceId) =>
            account.workflowArtifacts.read(artifactId, { projectSourceId, signal, prepareRecipientKeys: false }),
        readRuntimeLink: async (environmentId, linkId) => {
            const transport = getActionSpec('deployments.environments.get').serverTransport;
            if (!transport || !account.serverIdentityId) return null;
            const { path } = bindHomeDomainHttpRequestV1({ transport, inputSchema: DeploymentEnvironmentGetInputV1Schema,
                input: { serverId: account.serverIdentityId, environmentId } });
            const response = await account.request(path, { method: 'GET', signal }, { includeAuth: true, retry: 'none' });
            const detail = DeploymentEnvironmentGetResultV1Schema.safeParse(await response.json().catch(() => undefined));
            account.assertCurrent();
            return response.ok && detail.success && detail.data.ok && detail.data.environment.id === environmentId
                && detail.data.environment.runtimeTargetLinkId === linkId
                ? detail.data.targetLinks.find(link => link.id === linkId) ?? null : null;
        },
        readArtifactWithKey: async artifactId => {
            const artifact = await account.readArtifactPublicLinkResource(artifactId, signal, { prepareRecipientKeys: false });
            return artifact?.revision
                ? { ...artifact, body: typeof artifact.body === 'string' ? artifact.body : null, revision: artifact.revision }
                : null;
        },
    };
}

type ScopedAccountReadFlight<T> = {
    promise: Promise<T>;
    controller: AbortController;
    waiters: number;
};
type ScopedAccountReadFlightMap<T> = WeakMap<ServerAccountScopeLifetime, Map<string, ScopedAccountReadFlight<T>>>;
const inFlightTelemetryCollectorKeyPins: ScopedAccountReadFlightMap<readonly TelemetryCollectorKeyPinV1[]> = new WeakMap();
const inFlightSavedHealthWatcherEnvironments: ScopedAccountReadFlightMap<Awaited<ReturnType<TelemetryCollectorKeyPinPortsV1['listEnvironments']>>> = new WeakMap();
const inFlightSavedHealthWatcherArtifacts: ScopedAccountReadFlightMap<Awaited<ReturnType<TelemetryCollectorKeyPinPortsV1['readArtifacts']>>> = new WeakMap();
const inFlightRequesterSettingsSnapshots: ScopedAccountReadFlightMap<Awaited<ReturnType<LazyActionAccountContext['readRawSettingsSnapshot']>>> = new WeakMap();
const inFlightLocalProviderDescribeCatalogs: ScopedAccountReadFlightMap<
    Awaited<ReturnType<typeof import('@happier-dev/protocol/providers/connections/providerConnectionsCatalogV1').loadProviderConnectionsCatalogV1>>
> = new WeakMap();

function resolveAccountReadOwnerLifetime(account: LazyActionAccountContext): Readonly<{
    lifetime: ServerAccountScopeLifetime;
    shared: boolean;
}> {
    // A restricted invocation (embed, api_token, or custom requestAuthorization) owns its exact request proof
    // and lifetime; keep it partitioned on its own accountLifetime.
    if (!account.readTransport || account.readTransport.scope) {
        return { lifetime: readServerAccountScopeOwnerLifetime(account.accountLifetime), shared: false };
    }
    // Neutral Account reads belong to the admitted credential, so concurrent Action invocations for the
    // same Account share one in-flight read without creating a TTL cache.
    return {
        lifetime: captureServerCredentialAccountScopeLifetime({
            kind: 'bound',
            scope: account.accountLifetime.scope,
            credentialKey: resolveAuthCredentialsScopeKey(account.credentials),
        }),
        shared: true,
    };
}

/** Join concurrent identical Account reads for the same Account lifetime; zero TTL cache. */
async function runScopedAccountReadSingleFlight<T>(
    flightsByLifetime: ScopedAccountReadFlightMap<T>,
    account: LazyActionAccountContext,
    key: string,
    signal: AbortSignal | undefined,
    execute: (targetAccount: LazyActionAccountContext, flightSignal: AbortSignal) => Promise<T>,
): Promise<T> {
    signal?.throwIfAborted();
    const { lifetime: ownerLifetime, shared } = resolveAccountReadOwnerLifetime(account);
    let flights = flightsByLifetime.get(ownerLifetime);
    if (!flights) {
        flights = new Map();
        flightsByLifetime.set(ownerLifetime, flights);
    }
    let flight = flights.get(key);
    if (flight?.controller.signal.aborted) {
        flights.delete(key);
        flight = undefined;
    }
    if (!flight) {
        const controller = new AbortController();
        const retirement = ownerLifetime.onRetire(() => controller.abort());
        const runFlight = async () => {
            if (shared && account.invocationSignal) {
                const flightAccount = await captureLazyActionAccountContext(
                    account.serverId,
                    controller.signal,
                    undefined,
                    account.accountLifetime.scope,
                );
                try {
                    return await execute(flightAccount, controller.signal);
                } finally {
                    flightAccount.dispose();
                }
            }
            return await execute(account, controller.signal);
        };
        const sharedPromise = runFlight().finally(() => {
            retirement.dispose();
            if (flights?.get(key)?.promise === sharedPromise) {
                flights.delete(key);
                if (flights.size === 0) flightsByLifetime.delete(ownerLifetime);
            }
        });
        flight = { promise: sharedPromise, controller, waiters: 0 };
        flights.set(key, flight);
    }
    flight.waiters += 1;
    let released = false;
    const releaseWaiter = () => {
        if (released) return;
        released = true;
        flight!.waiters -= 1;
        if (flight!.waiters <= 0) {
            if (flights?.get(key) === flight) {
                flights.delete(key);
                if (flights.size === 0) flightsByLifetime.delete(ownerLifetime);
            }
            flight!.controller.abort();
        }
    };
    const awaitFlight = (): Promise<T> => {
        if (!signal) return flight!.promise;
        return new Promise((resolve, reject) => {
            const onAbort = () => {
                releaseWaiter();
                reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
            };
            if (signal.aborted) {
                onAbort();
                return;
            }
            signal.addEventListener('abort', onAbort, { once: true });
            flight!.promise.then(
                (value) => {
                    signal.removeEventListener('abort', onAbort);
                    resolve(value);
                },
                (error) => {
                    signal.removeEventListener('abort', onAbort);
                    reject(error);
                },
            );
        });
    };
    try {
        const result = await awaitFlight();
        account.assertCurrent();
        signal?.throwIfAborted();
        return result;
    } finally {
        if (!released) {
            released = true;
            flight.waiters -= 1;
        }
    }
}

/** Join concurrent identical collector key-pin reads for the same Account lifetime; no TTL cache. */
export async function readAccountTelemetryCollectorKeyPins(
    account: LazyActionAccountContext,
    environmentIds: readonly string[],
    signal?: AbortSignal,
    admitted?: ReturnType<typeof readTelemetryEnvironmentContentV1>,
): Promise<TelemetryCollectorKeyPinV1[]> {
    const canonicalIds = [...new Set(environmentIds)].sort();
    const key = JSON.stringify([account.serverIdentityId ?? null, canonicalIds, admitted?.environmentContent]);
    const pins = await runScopedAccountReadSingleFlight(
        inFlightTelemetryCollectorKeyPins,
        account,
        key,
        signal,
        (targetAccount, flightSignal) => readTelemetryCollectorKeyPinsV1(
            canonicalIds,
            createTelemetryCollectorKeyPinPorts(targetAccount, flightSignal),
            admitted,
        ),
    );
    if (canonicalIds.length === environmentIds.length && canonicalIds.every((id, index) => id === environmentIds[index])) {
        return [...pins];
    }
    const byId = new Map(pins.map((pin) => [pin.environmentId, pin]));
    return environmentIds.map((id) => byId.get(id)!);
}

/** Join concurrent saved-health watcher key-pin reads for the same Environment and Account lifetime; no TTL cache. */
function readAccountSavedHealthWatcherKeyPin(
    account: LazyActionAccountContext,
    request: Readonly<{ environmentId: string; machineId: string; installationId: string }>,
    signal?: AbortSignal,
) {
    return readSavedHealthWatcherKeyPinV1(request, {
        listEnvironments: (environmentIds) => {
            const canonicalIds = [...new Set(environmentIds)].sort();
            const key = JSON.stringify([account.serverIdentityId ?? null, canonicalIds]);
            return runScopedAccountReadSingleFlight(
                inFlightSavedHealthWatcherEnvironments,
                account,
                key,
                signal,
                (targetAccount, flightSignal) => createTelemetryCollectorKeyPinPorts(targetAccount, flightSignal).listEnvironments(canonicalIds),
            );
        },
        readArtifacts: async (artifactIds) => {
            const canonicalIds = [...new Set(artifactIds)].sort();
            const key = JSON.stringify([account.serverIdentityId ?? null, canonicalIds]);
            const docs = await runScopedAccountReadSingleFlight(
                inFlightSavedHealthWatcherArtifacts,
                account,
                key,
                signal,
                (targetAccount, flightSignal) => createTelemetryCollectorKeyPinPorts(targetAccount, flightSignal).readArtifacts(canonicalIds),
            );
            if (canonicalIds.length === artifactIds.length && canonicalIds.every((id, index) => id === artifactIds[index])) {
                return [...docs];
            }
            const byId = new Map(canonicalIds.map((id, index) => [id, docs[index] ?? null] as const));
            return artifactIds.map((id) => byId.get(id) ?? null);
        },
    });
}

function readExternalActionRequesterSettingsSnapshot(
    account: LazyActionAccountContext,
    signal?: AbortSignal,
) {
    const key = JSON.stringify([account.serverIdentityId ?? null, account.endpointUrl, account.accountId]);
    return runScopedAccountReadSingleFlight(
        inFlightRequesterSettingsSnapshots,
        account,
        key,
        signal,
        (targetAccount) => targetAccount.readRawSettingsSnapshot(),
    );
}

function readLocalProviderDescribeCatalog(
    account: LazyActionAccountContext,
    identity: AccountEncryptionIdentity,
    signal?: AbortSignal,
) {
    const key = JSON.stringify([
        account.serverIdentityId ?? null,
        account.endpointUrl,
        account.accountId,
        identity.mode,
        identity.updatedAt,
        identity.signingKeyFingerprint ?? null,
        identity.contentKeyFingerprint ?? null,
        identity.rotatedContentKeyFingerprint ?? null,
        identity.pqEnrollmentAvailable ?? null,
        identity.accountScopedWriteV2At ?? null,
    ]);
    return runScopedAccountReadSingleFlight(
        inFlightLocalProviderDescribeCatalogs,
        account,
        key,
        signal,
        async (targetAccount, flightSignal) => {
            const [{ resolveAccountScopedStorageContext }, { loadProviderConnectionsCatalogV1 }, { readProviderCatalogRowInContext }] =
                await Promise.all([
                    import('@/sync/encryption/accountStorageContext'),
                    import('@happier-dev/protocol/providers/connections/providerConnectionsCatalogV1'),
                    import('@/sync/api/account/apiProviderCatalog'),
                ]);
            const storage = await resolveAccountScopedStorageContext(targetAccount.credentials, {
                serverId: targetAccount.serverId, serverUrl: targetAccount.endpointUrl, request: targetAccount.request, signal: flightSignal,
                usage: 'identity', readIdentity: async () => identity,
            });
            targetAccount.assertCurrent();
            const catalog = await loadProviderConnectionsCatalogV1({ ...storage, signal: flightSignal,
                readRow: () => readProviderCatalogRowInContext(targetAccount, flightSignal) });
            targetAccount.assertCurrent();
            flightSignal.throwIfAborted();
            return catalog;
        },
    );
}

async function readPublishedMachineAtHome(account: LazyActionAccountContext, machineId: string, signal?: AbortSignal) {
    const readTransport = account.readTransport;
    if (!readTransport) return undefined;
    const machines = await withActionAccountRequestSignal(account, signal, ownedSignal => readMachineRows({
        readTransport, machineIds: [machineId], signal: ownedSignal, projection: MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1,
    }));
    account.assertCurrent();
    return machines.get(machineId);
}

/** Home's exact read; `notFound` is its answer that this Account sees no such Machine. */
export async function readActionMachineAtHome(account: LazyActionAccountContext, machineId: string, signal?: AbortSignal) {
    const machine = await readPublishedMachineAtHome(account, machineId, signal);
    return { row: projectActionMachine(machine), notFound: machine === null, machine };
}

const machineMissingAtHome = Symbol('machineMissingAtHome');
const machineRevokedAtHome = Symbol('machineRevokedAtHome');

/** Only this transport's exact read can report a miss before dispatch. */
export function isActionMachineMissingAtHome(result: unknown): boolean {
    return typeof result === 'object' && result !== null && machineMissingAtHome in result;
}

/** Only an exact Home read can confirm revocation before dispatch. */
export function isActionMachineRevokedAtHome(result: unknown): boolean {
    return typeof result === 'object' && result !== null && machineRevokedAtHome in result;
}

/** Account discovery has content; validate the canonical identity projection. */
export async function readOriginalAccountActionMachine(account: LazyActionAccountContext, machineId: string, signal?: AbortSignal) {
    return (await readActionMachineAtHome(account, machineId, signal)).row;
}

// Settled local own-Machine rows whose live Home check refused (reinstall/revoke/removal);
// weak-keyed to the exact settled Machine object so the next attempt reads live from Home,
// while a refreshed inventory object replaces it automatically with zero memory retention.
const refusedSettledOwnMachines = new WeakSet<object>();

const STALE_SETTLED_OWN_MACHINE_REFUSAL_CODES = new Set([
    'admission_unavailable',
    'access_denied',
    'target_unavailable',
    'machine_unavailable',
    'machine_revoked',
    'content_unavailable',
    'installation_key_unbound',
    'target_not_local',
]);

function isStaleSettledOwnMachineRefusal(result: ActionExecuteResult): boolean {
    return !result.ok && result.effectAttempted !== true && typeof result.errorCode === 'string'
        && STALE_SETTLED_OWN_MACHINE_REFUSAL_CODES.has(result.errorCode);
}

function readCurrentActionMachineEntry(account: LazyActionAccountContext, machineId: string) {
    if (!account.serverIdentityId || !areServerAccountScopesEqual(storage.getState().profileScope, account.accountLifetime.scope)) return null;
    // Reuse Administration's live, settled full-row admission, never a display
    // or warm snapshot. A stopped Machine remains a valid explicit target.
    const target = resolveFreshMachineAdministrationExecutionTarget({ serverIdentityId: account.serverIdentityId, machineId }, {
        intent: 'retry', accountScope: account.accountLifetime.scope,
    });
    const machine = target?.machine;
    if (!machine || refusedSettledOwnMachines.has(machine)) return null;
    const row = projectActionMachine({
        ...machine,
        revokedAt: machine.revokedAt ?? null,
        replacedByMachineId: machine.replacedByMachineId ?? null,
        managedMachineRef: machine.managedMachineRef ?? null,
        installationMlDsa65PublicKey: machine.installationMlDsa65PublicKey ?? undefined,
    });
    return row ? { row, machine } : null;
}

export function readCurrentActionMachine(account: LazyActionAccountContext, machineId: string) {
    return readCurrentActionMachineEntry(account, machineId)?.row ?? null;
}

function readCurrentOwnActionMachineEntry(account: LazyActionAccountContext, machineId: string) {
    const entry = readCurrentActionMachineEntry(account, machineId);
    return entry?.row.access?.custodian.accountId === account.accountId ? entry : null;
}

export function readCurrentOwnActionMachine(account: LazyActionAccountContext, machineId: string) {
    return readCurrentOwnActionMachineEntry(account, machineId)?.row ?? null;
}



async function selectUiStartProviderConnection(account: LazyActionAccountContext, machineId: string, connectionId: string, signal?: AbortSignal) {
    return selectProviderConnectionForActionV1({ connectionId, machineId,
        snapshot: await readProviderCatalogForAction(account.accountLifetime.scope, signal) });
}

export async function prepareUiSessionRunWorkKeyHandoff(input: Readonly<{
    account: LazyActionAccountContext;
    sessionId: string;
    machineId: string;
    request: unknown;
    signal?: AbortSignal;
}>): Promise<ReturnType<typeof sealSessionRunStartWorkKeyV1> | undefined> {
    const { account, sessionId, machineId, request, signal } = input;
    if (account.credentialAuthorityKind !== 'account' || readCurrentOwnActionMachine(account, machineId)) return undefined;
    const { encryption, accountMode } = await account.resolveAccountEncryption(signal);
    if (accountMode !== 'e2ee') return undefined;
    const machine = await readMachineActionBootstrap({ request: account.request, machineId, includeAccessClass: true, signal });
    const custodianAccountId = machine?.access?.custodian.accountId;
    if (!machine || machine.accessClass !== 'full' || !custodianAccountId || custodianAccountId === account.accountId) return undefined;
    const { serverIdentityId: homeId, accountId } = account;
    const { installationId } = machine;
    if (!homeId || !installationId || !encryption || machine.access?.accessState !== 'ready'
        || machine.revokedAt || machine.replacedByMachineId)
        throw createActionExecuteFailureError({ ...failure('requester_account_material_unavailable'), effectAttempted: false });
    const scope = { homeId, accountId, machineId, sessionId, installationId };
    const { placement, refusal } = await readSessionGuestInstallationTarget(account, accountId, sessionId, signal);
    if (!placement) throw createActionExecuteFailureError({ ...(refusal ?? failure('admission_unavailable')), effectAttempted: false });
    if (placement.machineId !== machineId || placement.installationId !== installationId
        || placement.custodianAccountId !== custodianAccountId)
        throw createActionExecuteFailureError(projectGuestInstallationRefusalV1('machine_key_changed'));
    const checked = await checkGuestSessionInstallationRecipientV1({
        binding: { ...scope, serverIdentityId: homeId, custodianAccountId },
        installation: placement.installation,
    });
    if (!checked.ok) throw createActionExecuteFailureError(projectGuestInstallationRefusalV1(checked.reason));
    const recipient = await loadInstallationRecipientV1(checked.verified);
    const keys = await encryption.readScopedWorkProofKeys(scope, signal, false);
    try {
        account.assertCurrent();
        signal?.throwIfAborted();
        const [guestWorkKey] = keys;
        if (!guestWorkKey)
            throw createActionExecuteFailureError({ ...failure('requester_account_material_unavailable'), effectAttempted: false });
        return sealSessionRunStartWorkKeyV1({ ...scope, ...recipient, request, requestId: randomUUID(),
            executorKeyPin: await readRequiredOpenedExecutorKeyPin(account, machineId, signal), randomBytes: getRandomBytes, guestWorkKey });
    } finally {
        for (const key of keys) key.fill(0);
    }
}

export async function prepareUiSessionModelTransitionProvider(input: Readonly<{
    account: LazyActionAccountContext;
    sessionId: string;
    machineId: string;
    connectionId: string;
    modelId: string;
    signal?: AbortSignal;
}>) {
    const { account, sessionId, machineId, connectionId, modelId, signal } = input;
    const homeId = account.serverIdentityId;
    if (!homeId || account.credentialAuthorityKind !== 'account' || readCurrentOwnActionMachine(account, machineId)) {
        return { ok: true as const };
    }
    const machine = await readMachineActionBootstrap({ request: account.request, machineId, includeAccessClass: true, signal });
    const access = machine?.access;
    if (!machine || !access || access.custodian.accountId === account.accountId || access.sessionStart !== 'scoped') return { ok: true as const };
    if ((await account.resolveAccountEncryption(signal)).accountMode !== 'e2ee') return { ok: true as const };
    const unavailable = () => ({ ...failure('provider_machine_unavailable'), effectAttempted: false });
    if (access.accessState !== 'ready' || machine.revokedAt || machine.replacedByMachineId) return unavailable();
    const { placement, refusal } = await readSessionGuestInstallationTarget(account, account.accountId, sessionId, signal);
    if (!placement) return machine.accessClass === 'full' && refusal ? { ...refusal, effectAttempted: false } : unavailable();
    const full = placement.installation.accessClass === 'full';
    if (placement.machineId !== machineId || placement.installationId !== machine.installationId
        || placement.custodianAccountId !== access.custodian.accountId) {
        return full ? projectGuestInstallationRefusalV1('machine_key_changed') : unavailable();
    }
    const { custodianAccountId, installationId, installation } = placement;
    const checked = await checkGuestSessionInstallationRecipientV1({
        binding: { accountId: account.accountId, serverIdentityId: homeId, machineId, installationId, custodianAccountId },
        installation,
    });
    if (!checked.ok) return full && checked.reason !== 'admission_unavailable'
        ? projectGuestInstallationRefusalV1(checked.reason) : unavailable();
    const recipient = await loadInstallationRecipientV1(checked.verified);

    const selected = await selectUiStartProviderConnection(account, machineId, connectionId, signal);
    if (!selected.ok) return {
        ...failure(selected.error.code), details: selected.error, failureCause: selected.error.failureCause, effectAttempted: false,
    };
    const provider = projectRestrictedStartProviderV1(selected.selectedProviderConnection, modelId);
    // Managed Providers use the native account path. A Provider without a Machine grant has no key to disclose.
    const nativeSignIn = provider.catalog.connections[0]?.deployment.kind === 'managedLocal';
    const grants = nativeSignIn ? [] : listRestrictedStartProviderSessionGrantsV1(provider);
    // Whatever the reader's own code is, the person learns which Provider's key it was.
    const secretUnavailable = (code = 'provider_secret_unavailable') => ({
        ...failure(code), details: createProviderErrorV1('provider_secret_unavailable', { connectionId }), effectAttempted: false,
    });
    const references = grants.map(({ ref }) => ref);
    const saved = new Map<string, Readonly<{ resourceId: string; resourceRevision: number; value: string }>>();
    if (references.length) {
        const read = await readSavedSecretContentsInContext(account, references, signal);
        if (!read.ok) {
            return read.failure ? { ...failure(homeDomainFailureCode(read.failure)), effectAttempted: false } : secretUnavailable(read.diagnosticCode);
        }
        for (const ref of references) {
            let resource: ReturnType<typeof parseSavedSecretRefV1>;
            try { resource = parseSavedSecretRefV1(ref); } catch { return secretUnavailable(); }
            if (resource.kind !== 'shared_resource') return secretUnavailable();
            const secret = read.contents.get(ref);
            if (secret?.content.v !== 1 || !await maySendSavedSecretToComputerV1(secret.entry, undefined)) return secretUnavailable();
            saved.set(ref, { resourceId: resource.resourceId, resourceRevision: secret.revision, value: secret.content.value });
        }
    }
    const opened = await openSelectedProviderCredentialsV1({ selectedProviderConnection: provider },
        async ref => saved.get(ref)?.value ?? null);
    account.assertCurrent();
    signal?.throwIfAborted();
    const requesterProviderConnection = sealSessionModelTransitionProviderV1({
        ...recipient, machineId, installationId, homeId, accountId: account.accountId, sessionId,
        executorKeyPin: readOpenedExecutorKeyPin(account, machineId), randomBytes: getRandomBytes,
        selectedProviderConnection: opened,
    });
    if (!requesterProviderConnection) return unavailable();

    const installationXWingPublicKey = checked.verified.expected.installationXWingPk;
    if (!saved.size) return { ok: true as const, requesterProviderConnection };
    const credentials = [...saved.values()];
    const result = await publishGuestSessionSavedSecretGrants(account, { sessionId, target: placement, installationXWingPublicKey },
        credentials, signal);
    if (!result) return unavailable();
    if (!result.ok) return { ...failure(result.error), details: result, effectAttempted: false };

    const resourceIds = credentials.map(({ resourceId }) => resourceId);
    return {
        ok: true as const,
        requesterProviderConnection,
        projectSentSecrets: (current: SessionSentSecretsV1 | undefined) => {
            if (current?.machineId !== machineId || current.installationId !== installationId
                || current.installationXWingPublicKey !== installationXWingPublicKey) return undefined;
            // An armed transition can still fail. Keep the keys the active Provider can renew.
            const newResourceIds = resourceIds.filter(resourceId => !current.resourceIds.includes(resourceId));
            return newResourceIds.length ? {
                ...current,
                resourceIds: [...current.resourceIds, ...newResourceIds],
                providerOnlyResourceIds: [...(current.providerOnlyResourceIds ?? []), ...newResourceIds],
            } : current;
        },
    };
}

type ApprovedAskForForeignMachine = CarriedAskV1['approvedAsk'];

/** A scoped start that moves this person's own Session and keeps its id and, when encrypted, its key. */
export type HandoffRecapReceiver = (frame: SessionHandoffRecapFrameV1,
    root: ExternalActionExecutionAuthorizationV1) => Promise<SessionHandoffRecapReplyV1>;

export type MovedSessionStart = Readonly<{
    sessionId: string;
    dataKey: Uint8Array | null;
    recap: NonNullable<RestrictedSessionStartValuesV1['recap']>;
    tellLeadWhenQuietAfterMs?: RestrictedSessionStartValuesV1['tellLeadWhenQuietAfterMs'];
    agentAccountSettings?: CopiedSessionStart['agentAccountSettings'];
    /** The source the App will stop when Home confirms it still holds the Session. */
    sourceMachineId: string;
    leave(): Promise<ActionExecuteFailure | number>;
    handoff?: NonNullable<ExternalActionExecutionAuthorizationRequestV1['handoffContinuation']>;
    /** The Saved Secrets this start sends. The Session's own record names them once it runs there. */
    onSecretsSent?(secrets: SessionSentSecretsV1): void;
}>;

export type { CopiedSessionStart } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';

// Placement is published only after the receiving daemon accepts the start.
function acceptedMove(sessionId: string, operation?: Extract<SessionSpawnNewResultV1, { type: 'pending' }>['operation']): ActionExecuteResult {
    return { ok: true, result: { type: 'pending', outcome: 'accepted', retryWithSameCreationKey: true, sessionId,
        ...(operation ? { operation } : {}) } satisfies SessionSpawnNewResultV1 };
}

type OriginalAccountActionTransportParams = DeploymentReviewTransport & ScopedSessionStartRecovery & Readonly<{
    account: LazyActionAccountContext;
    accountMode: 'plain' | 'e2ee';
    freshAccountAuthority?: ActionAccountFreshAuthority;
    binding: ExternalActionEncryptionBindingV2;
    input: unknown;
    authority?: ActionRequiredAuthority;
    workflowPlacement?: Readonly<{
        workflowPreparation: ExternalActionWorkflowPreparationV1;
        retainedRoot?: ExternalActionRetainedWorkflowRootV1;
    }>;
    sentRequest?: UiActionSentRequest;
    handoffAdmission?: ExternalActionRequestEnvelopeV2['handoffAdmission'];
    pluginInvocation?: ExternalActionRequestEnvelopeV2['pluginInvocation'];
    resourceContinuation?: Parameters<typeof sealExternalActionRequestV2>[0]['resourceContinuation'];
    reservedDiscussionParticipantLaunch?: ActionExecutorContext['reservedDiscussionParticipantLaunch'];
    managedContinuation?: ExternalActionExecutionAuthorizationRequestV1['managedContinuation'];
    /** The requester's evaluated Before rules; the Home signs them into an encrypted Restricted start. */
    restrictedSpawnBeforeActionSelection?: ExternalActionExecutionAuthorizationRequestV1['restrictedSpawnBeforeActionSelection'];
    startsWithoutSignIn?: ExternalActionExecutionAuthorizationRequestV1['startsWithoutSignIn'];
    restrictedStartWorkDepth?: number;
    checkMemberStartOpen?: () => Promise<ActionExecuteFailure | undefined>;
    mountedAgentAccountSettings?: MountedAgentAccountSettingsSource;
    agentAccountSettingsNearerLayers?: Parameters<typeof prepareBorrowedAgentAccountSettings>[0]['nearer'];
    movesSession?: MovedSessionStart;
    copiesSession?: CopiedSessionStart;
    machineServiceLogsGeneration?: Parameters<typeof sealExternalActionRequestV2>[0]['machineServiceLogsGeneration'];
    registryThemeContent?: Parameters<typeof sealExternalActionRequestV2>[0]['registryThemeContent'];
    /** The Discussion of the Run a new round continues; its request names only the Run. */
    reviewDiscussionId?: string;
    /** The previous reviewer's choice, opened here with the requester's Account key. */
    reviewNewRoundChoicesReceipt?: string;
    runResumeReceipt?: string;
    attachedReviewChoicesReceipt?: string;
    runResumeModelSelection?: PersonalSessionModelRef;
    /** A guest's retained sign-in selection for a new press on an admitted detached Run. */
    scopedRunContinuationSelection?: Readonly<{
        startChoicesReceipt?: string;
        backendTarget?: ReturnType<typeof projectKeptRunSignInSelectionV1>['backendTarget']
            | NonNullable<ReturnType<typeof readReviewEngineRunSelectionV1>>['backendTarget'];
        modelSelection?: PersonalSessionModelRef | null;
        teamCredentialModel?: TeamCredentialProviderModelSelectionV1;
        connectedServices?: ConnectedServiceBindingsV2 | null;
    }>;
    signal?: AbortSignal;
    /** The invoking Action owns its budget; other Actions retain caller lifetime. */
    timeoutMs?: number;
    invalidResponseCode?: string;
    requestFailureCode?: string;
    /** Fresh captured-Home identity only; inventory hints never select private custody. */
    machineCustody?: MachineCustody;
    executorKeyPin?: InstallationKeyPinV1;
    telemetryCollector?: Readonly<{ scope: DeploymentEnvironmentMachineReadAdmissionV1; accountMode: 'plain' | 'e2ee' }>;
    deploymentReadCarrier?: Readonly<{ scope: DeploymentReadAdmissionV1 | BackupHistoryCarrier; accountMode: 'plain' | 'e2ee'; buildLogInstallationId?: string }>;
    invocation?: ExternalActionRequesterInvocationV1;
    /** The Ask a decide call approves on another person's Machine; this person's Settings decide its Action here. */
    approvedAsk?: ApprovedAskForForeignMachine;
    approvedAction?: CarriedAskV1['approvedAction'];
    /** The secret this person's Agent asked for, beside their signed approval; never part of the input. */
    secretAnswer?: RequestedSecretAnswerV1;
    browserFillAnswer?: Readonly<{
        request: RunBrowserSecretFillRequestV1;
        readValue(custodianAccountId: string): Promise<string | ActionExecuteFailure>;
        artifactId: string;
        requestId: string;
    }>;
    requesterContext?: ActionExecutorContext;
    readCrewLeadMemory?: ActionExecutorContext['readCrewLeadMemory'];
    nativeServiceStartApproval?: ActionExecutorContext['nativeServiceStartApproval'];
    serviceDatabaseFinding?: Parameters<typeof sealExternalActionRequestV2>[0]['serviceDatabaseFinding'];
    reviewedChild?: ReviewedActionChildHttpProofV1;
    /** The requester disclosure the person confirmed for this foreign Workflow start; sent on the mint, never recomputed. */
    workflowRequesterDisclosure?: NonNullable<ExternalActionExecutionAuthorizationRequestV1['workflowRequesterConfirmation']>['requesterDisclosure'];
    /** The Workflow files the person has just agreed to for this start, by path. */
    agreedWorkflowFiles?: Readonly<Record<string, string>>;
    onTransportIssued?: () => void;
    onHostResourceFrame?: HostResourceFrameReceiver;
    onHandoffRecapFrame?: HandoffRecapReceiver;
}>;

/** Reuses the external Action codecs; caller admission and result schemas stay with their owners. */
export async function executeOriginalAccountActionTransport(params: OriginalAccountActionTransportParams): Promise<ActionExecuteResult> {
    return await executeAndSaveOnDevice(params);
}

/** Another person's computer can't write to this person's Account: what the work opened or changed of it is saved here. */
async function executeAndSaveOnDevice(params: OriginalAccountActionTransportParams,
    admitted?: Parameters<typeof executeOriginalAccountActionTransportWithAdmission>[1]): Promise<ActionExecuteResult> {
    const pluginData: RequestPluginDataExchange = { sent: [], changes: [] };
    const workProof = { includedCurrentKey: false, includeHistory: false };
    let attempted = await executeOriginalAccountActionTransportWithAdmission(params, admitted, pluginData, workProof);
    const list = attempted.ok && params.binding.actionId === EXECUTION_RUN_LIST_ACTION_ID_V1
        ? answerReader(ExecutionRunListResponseSchema).safeParse(attempted.result) : null;
    if (workProof.includedCurrentKey && (attempted.ok
        ? list?.success && list.data.runsOmittedForProof !== undefined
        : attempted.errorCode === ACCOUNT_KEY_PROOF_REQUIRED)) {
        workProof.includeHistory = true;
        attempted = await executeOriginalAccountActionTransportWithAdmission({
            ...params, binding: { ...params.binding, requestId: randomUUID() },
        }, admitted, pluginData, workProof);
    }
    const result = await saveOpenedProjects(params, attempted);
    if (!pluginData.changes.length) return result;
    const { saveRequestPluginChanges } = await import('@/sync/api/plugins/data/requestPluginData');
    // The work is done there: this save outlives the screen that asked, never the Account.
    return await saveRequestPluginChanges({ accountLifetime: params.account.accountOnlyLifetime }, pluginData, result);
}

async function saveOpenedProjects({ account, binding, approvedAsk }: Pick<OriginalAccountActionTransportParams, 'account' | 'binding' | 'approvedAsk'>, result: ActionExecuteResult) {
    return result.ok && binding.target.kind === 'machine'
        ? await saveProjectRequestRowsOnDevice(account, binding.target.machineId, approvedAsk?.actionId ?? binding.actionId, result) : result;
}

/** The Account's own material, sealed under its admitted write policy. */
type ActionAccountOwnerCrypto = Readonly<{
    kind: 'account_owner'; material: ExternalActionEncryptionMaterialV2; writePolicy: AdmittedAccountWritePolicy;
}>;
/** A one-request key for another Account's installation. It carries no Account material. */
type ActionRecipientTransportCrypto = Readonly<{
    kind: 'recipient_transport'; material: ExternalActionInvocationMaterialV2; writePolicy: 'invocation';
    identity: Awaited<ReturnType<typeof readActionAccountWriteAuthority>>['identity'];
}>;

type ActionAccountFreshAuthority = Readonly<{
    mode: 'plain' | 'e2ee';
    identity?: AccountEncryptionIdentity;
    settled?: true;
}>;

async function readActionAccountFreshAuthority(
    account: LazyActionAccountContext, signal: AbortSignal | undefined, usage: 'identity' | 'fresh-authority',
): Promise<ActionAccountFreshAuthority> {
    const result = await (async () => {
        try {
            const identity = await fetchAccountEncryptionIdentity(account.credentials, { request: account.request, signal, usage });
            return { mode: identity.mode, identity };
        } catch (error) {
            if (!(error instanceof HappyError && error.status === 404
                && error.code === 'account-encryption-currentness-unavailable')) throw error;
            return await fetchAccountEncryptionMode(account.credentials, { request: account.request, signal, usage: 'fresh-authority' });
        }
    })();
    account.assertCurrent();
    signal?.throwIfAborted();
    return result;
}

async function readActionAccountWriteAuthority(
    account: LazyActionAccountContext, signal: AbortSignal | undefined, usage: 'identity' | 'fresh-authority',
    prefetched?: ActionAccountFreshAuthority,
) {
    const { mode, identity } = prefetched ?? await readActionAccountFreshAuthority(account, signal, usage);
    const writePolicy = admitAccountWritePolicy({ mode, accountScopedWriteV2At: identity?.accountScopedWriteV2At ?? null });
    account.assertCurrent();
    signal?.throwIfAborted();
    if (mode !== 'e2ee') throw new AccountScopedContentRootRequiredError();
    return { identity, writePolicy };
}

/** Request transport: another Account's installation gets a one-request key, every other target the Account's own material. */
async function resolveActionTransportCrypto(
    account: LazyActionAccountContext, signal: AbortSignal | undefined, usage: 'identity' | 'fresh-authority',
    foreignCustodian: boolean | (() => Promise<boolean>),
    prefetchedAuthority?: ActionAccountFreshAuthority,
): Promise<ActionRecipientTransportCrypto | ActionAccountOwnerCrypto> {
    const authority = await readActionAccountWriteAuthority(account, signal, usage, prefetchedAuthority);
    const recipientTransport = prepareRecipientSealedExternalActionTransportV2({
        foreignCustodian: typeof foreignCustodian === 'function' ? await foreignCustodian() : foreignCustodian,
        accountEncryptionMode: 'e2ee',
    }, getRandomBytes);
    if (recipientTransport) return { kind: 'recipient_transport', ...recipientTransport, identity: authority.identity };
    return await resolveActionAccountOwnerCrypto(account, signal, usage, authority);
}

async function resolveActionAccountOwnerCrypto(
    account: LazyActionAccountContext, signal: AbortSignal | undefined, usage: 'identity' | 'fresh-authority',
    authority?: Awaited<ReturnType<typeof readActionAccountWriteAuthority>>,
    options?: Readonly<{ includeContentRoot: true }>,
): Promise<ActionAccountOwnerCrypto> {
    const { identity, writePolicy } = authority ?? await readActionAccountWriteAuthority(account, signal, usage);
    if (identity?.rotatedContentKeyFingerprint) {
        const encryption = await resolveScopedAccountEncryption({ serverId: account.serverId, serverUrl: account.endpointUrl,
            credentials: account.credentials, observedIdentity: identity });
        const contentRoot = await encryption?.borrowAdmittedRotatedContentRoot(identity.rotatedContentKeyFingerprint);
        account.assertCurrent();
        signal?.throwIfAborted();
        if (!contentRoot || writePolicy.writeRule !== 'current') throw new AccountScopedContentRootRequiredError();
        if (usage === 'identity' && 'legacyContentKey' in account.credentials && account.credentials.legacyContentKey) {
            const predecessor = resolveAccountScopedCryptoMaterialFromCredentials(account.credentials);
            if (predecessor.type === 'dataKey' && predecessor.predecessorReadOnly) {
                return { kind: 'account_owner', writePolicy, material: { ...predecessor, contentRoot } };
            }
        }
        return { kind: 'account_owner', writePolicy, material: { type: 'contentRoot', contentRoot } };
    }
    const material = identity ? resolveCurrentAccountScopedCryptoMaterialSnapshot({ credentials: account.credentials,
        accountCurrentness: identity, serverId: account.serverId,
        includeContentRoot: options?.includeContentRoot === true || writePolicy.writeRule === 'current' })?.material
        : resolveAccountScopedCryptoMaterialFromCredentials(account.credentials);
    if (!material || writePolicy.writeRule === 'current' && !material.contentRoot) throw new AccountScopedContentRootRequiredError();
    return { kind: 'account_owner', writePolicy, material: projectExternalActionAccountMaterialV2(material) };
}

export async function readRunStartChoicesContentRoot(account: LazyActionAccountContext, signal: AbortSignal | undefined): Promise<Uint8Array | undefined> {
    try {
        const { material } = await resolveActionAccountOwnerCrypto(account, signal, 'fresh-authority', undefined, { includeContentRoot: true });
        return material.contentRoot;
    } catch (error) {
        if (!(error instanceof AccountScopedContentRootRequiredError)) throw error;
        return undefined;
    }
}

export async function prepareAccountWorkflowReplaySource(account: LazyActionAccountContext,
    request: Pick<WorkflowRunStartRequestV1, 'source' | 'inputs' | 'roleOverrides'> & Readonly<{ runId?: string }>,
    machineId: string, contentRoot: Uint8Array | undefined, signal: AbortSignal | undefined) {
    const prepared = await readAccountWorkflowReplay(account, request, machineId, contentRoot, signal);
    return prepared?.kind === 'source' ? prepared.source : undefined;
}

async function readAccountWorkflowReplay(account: LazyActionAccountContext,
    request: Pick<WorkflowRunStartRequestV1, 'source' | 'inputs' | 'roleOverrides'> & Readonly<{ runId?: string }>,
    machineId: string, contentRoot: Uint8Array | undefined, signal: AbortSignal | undefined, recoverRunId?: string) {
    const replayRunId = readWorkflowStartSourceRunIdV1(request.source);
    if (!replayRunId || replayRunId === request.runId) return undefined;
    const { createWorkflowRunAccountStorage } = await import('./automations/apiWorkflowRunStorage');
    const replay = await import('@happier-dev/protocol/actions/executor/workflowRunActions');
    const ports: Parameters<typeof replay.prepareWorkflowReplaySourceV1>[0] = {
        runId: replayRunId, targetMachineId: machineId, request,
        storage: createWorkflowRunAccountStorage(account),
        readSavedSources: source => readWorkflowRunSavedSourcesV1(source,
            artifactId => account.workflowArtifacts.read(artifactId, { signal, prepareRecipientKeys: false }), account.accountId),
        encryption: contentRoot ? { witness: { mode: 'e2ee' }, material: createAccountScopedCryptoMaterialSnapshotV1({
            accountEncryptionMode: 'e2ee', material: { type: 'contentRoot', contentRoot },
        }) } : { witness: { mode: 'plain' } },
        openOwnerKey: async envelope => (await (await account.resolveAccountEncryption(signal)).encryption
            ?.decryptEncryptionKey(encodeBase64(envelope), {
                dataKeyPurpose: 'workflow-run', workClass: 'interactive', signal,
            })) ?? null,
        signal,
    };
    if (recoverRunId === undefined) return { kind: 'source' as const, source: await replay.prepareWorkflowReplaySourceV1(ports) };
    const prepared = await replay.prepareWorkflowReplayStartV1({ ...ports, destinationRunId: recoverRunId, requesterAccountId: account.accountId });
    if (prepared.kind === 'existing') account.assertCurrent();
    return prepared;
}

const ACTION_REQUEST_ORIGIN = {
    owner: 'external-action', purpose: 'dispatch-action',
    callSite: 'sync/api/externalActionAccountTransport.ts#issue',
} satisfies RequestOriginDeclaration;
const ACTION_MINT_ORIGIN = {
    owner: 'external-action', purpose: 'mint-execution-proof',
    callSite: 'sync/api/externalActionAccountTransport.ts#executeOriginalAccountActionTransportWithAdmission',
} satisfies RequestOriginDeclaration;

function readPlainResponse(payload: unknown, actionId: string, requestId: string | undefined, invalid: string): ActionExecuteResult {
    const parsed = parseExternalActionResponseEnvelopeV1(payload);
    return parsed && parsed.actionId === actionId && parsed.requestId === requestId
        ? readExternalActionResponseExecutionV1(parsed) : failure(invalid);
}

export async function executeAccountHomeCloudModelsList(params: Readonly<{
    scope: ServerAccountScope;
    selection: HomeCloudModelsListSelection;
    signal: AbortSignal;
    account?: LazyActionAccountContext;
}>): Promise<ActionExecuteResult> {
    const { scope, selection, signal } = params;
    const account = params.account ?? await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    const actionId = AGENT_MODELS_LIST_ACTION_ID_V1;
    const requestId = randomUUID();
    try {
        const input = projectNativeJsonValueForTransport({ homeCloud: selection });
        const ref = readHomeCloudCredentialRef(selection);
        const signed = await signHomeCloudPress({ account, actionId, input, ref, signal });
        if (signed.kind === 'unavailable') return { ...failure('broker_signer_unavailable'), effectAttempted: false };
        if (signed.kind === 'signed') {
            const refusal = await readHomeCloudDisclosureRefusal({ account, ref, signal, brokerCredentialRevision: signed.credentialRevision });
            if (refusal) return refusal;
        }
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse({
            v: 1, requestId, input, ...(signed.kind === 'signed' ? { brokerPress: signed.press } : {}),
        });
        const response = await account.request(`${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${actionId}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(envelope), signal,
        }, { includeAuth: true, retry: 'none', recoveryRead: 'unbounded', requestOrigin: ACTION_REQUEST_ORIGIN, requestTraceId: requestId });
        const payload: unknown = await response.json();
        signal.throwIfAborted();
        if (!account.accountLifetime.isCurrent()) return failure('action_account_scope_changed');
        if (response.ok) return readPlainResponse(payload, actionId, requestId, 'invalid_action_output');
        const refusal = ExternalActionHttpErrorSchema.safeParse(payload);
        if (!refusal.success || 'requestId' in refusal.data && refusal.data.requestId !== undefined
            && refusal.data.requestId !== requestId) return failure('invalid_action_output');
        return projectExternalActionHttpFailureV1(refusal.data);
    } finally {
        if (!params.account) account.dispose();
    }
}

type HomeCloudCredentialSelection = Pick<SessionSpawnNewHomeActionInputV2, 'agentTarget' | 'connectedServices'>;

function readHomeCloudCredentialRef({ agentTarget: { identity }, connectedServices }: HomeCloudCredentialSelection) {
    const agentId = resolveHomeCloudBundledAgentId(identity);
    if (!agentId || !connectedServices) return null;
    const purpose = readCloudCredential(resolveAgentUiBehavior(agentId).cloud)?.purpose.purpose;
    const declaration = BUNDLED_CANONICAL_AGENT_DECLARATIONS[agentId]?.connectedAccounts.find(candidate =>
        candidate.purpose === purpose && candidate.materializationKinds?.includes('httpHeaders'));
    if (!declaration) return null;
    const snapshot = projectConnectedServiceBindingsToQualifiedPurposeBindingSnapshot({
        consumer: identity, declarations: [declaration], bindings: connectedServices,
    });
    const target = snapshot.bindings[0]?.target;
    return target?.kind === 'account' && !snapshot.directMaterialOrigins?.length ? target.account : null;
}

export async function executeWithStagedHomeSessionPictures(params: Readonly<{
    request: ServerFetch;
    assertCurrent: () => void;
    sessionId: string;
    input: Readonly<Record<string, unknown>>;
    submission: HomeSessionPictureSubmission;
    brokerStartOperationId?: string;
    context: ActionExecutorContext;
    execute: (input: unknown, context: ActionExecutorContext) => Promise<ActionExecuteResult>;
}>): Promise<ActionExecuteResult> {
    const { request, assertCurrent, context, execute, input, sessionId, submission } = params;
    if (params.brokerStartOperationId) {
        return { ...failure('session_input_picture_target_unavailable'), effectAttempted: false };
    }
    const pictures = createHomeSessionPictureUpload(request, { sessionId }, context.signal);
    const alreadyStaged = submission.uploadIds !== undefined;
    let issued = false;
    let discard = !alreadyStaged;
    try {
        assertCurrent();
        context.signal?.throwIfAborted();
        const uploadIds = submission.uploadIds ?? await pictures.stage(submission.drafts);
        submission.uploadIds = uploadIds;
        if (!alreadyStaged) await submission.onUploadIdsChanged?.(uploadIds);
        assertCurrent();
        const result = await execute({ ...input, homePictureUploadIds: uploadIds }, {
            ...context,
            onTransportIssued: () => { issued = true; context.onTransportIssued?.(); },
        });
        if (result.ok) {
            const settled = SessionMessageSendResultV1Schema.safeParse(result.result);
            // A conflict cannot settle an earlier submission with already-staged pictures.
            discard = settled.success && settled.data.status === 'rejected'
                && (!alreadyStaged || settled.data.code !== 'session_input_idempotency_conflict');
        } else if (issued && result.errorCode === 'invalid_action_output') {
            // An unrecognized response to an issued request cannot settle the Send.
            discard = false;
            return failure('outcome_unknown');
        } else {
            discard = (issued || !alreadyStaged) && !isActionOutcomeUnknownErrorCodeV1(result.errorCode)
                && (!alreadyStaged || result.errorCode !== 'session_input_idempotency_conflict');
        }
        return result;
    } catch (error) {
        if (issued) {
            discard = false;
            return failure('outcome_unknown');
        }
        const refusal = parseActionExecuteFailure(error);
        if (refusal) return { ...refusal, effectAttempted: false };
        const code = readServerUnreachableFetchCode(error);
        if (code) return { ...failure(code), effectAttempted: false };
        throw error;
    } finally {
        if (discard && submission.uploadIds) {
            const uploadIds = submission.uploadIds;
            await pictures.discard(uploadIds);
            submission.uploadIds = undefined;
            if (submission.onUploadIdsChanged) fireAndForget(Promise.resolve().then(() => submission.onUploadIdsChanged?.(undefined)),
                { tag: 'session.send.clearRejectedHomePictures' });
        }
    }
}

export function readRetainedHomeCloudCredentialSelection(metadata: SessionOwnerMetadataV1): HomeCloudCredentialSelection | null {
    if (!metadata.nativeSession) return null;
    const agentTarget = resolveAgentExecutionTargetFromSessionMetadata(metadata.nativeSession);
    return agentTarget ? { agentTarget, connectedServices: metadata.connectedServices?.connectedServices } : null;
}

/** The same hosted catalog identity used by the Session's model picker and Send. */
export function readHomeCloudSessionModelDiscovery(ownerMetadata: SessionOwnerMetadataV1, scope: ServerAccountScope) {
    if (ownerMetadata.nativeSession?.runtimeDescriptorV1?.agent.source !== 'cloud') return undefined;
    const selection = readRetainedHomeCloudCredentialSelection(ownerMetadata);
    if (!selection?.connectedServices) return undefined;
    const agentId = resolveHomeCloudBundledAgentId(selection.agentTarget.identity);
    const ref = readHomeCloudCredentialRef(selection);
    if (!agentId || !ref) return undefined;
    const serviceKey = buildQualifiedPluginContributionKey(ref.service);
    const targetKey = buildBackendTargetKeyV2(selection.agentTarget);
    const connectedAccountId = ref.accountId;
    const cacheKey = buildDynamicModelProbeCacheKey({
        machineId: null, targetKey, serverId: scope.serverId, providerConnectionId: null,
        homeCloud: { accountId: scope.accountId, connectedAccountId, serviceKey },
    });
    if (!cacheKey) return undefined;
    return {
        scope, agentId, targetKey, cacheKey, serviceKey, connectedAccountId,
        selection: { agentTarget: selection.agentTarget, connectedServices: selection.connectedServices },
    };
}

export async function readHomeCloudSendOptions(
    account: LazyActionAccountContext,
    ownerMetadata: SessionOwnerMetadataV1,
    metadata: Readonly<Record<string, unknown>>,
    modelId: string,
    signal?: AbortSignal,
): Promise<AgentSessionSelectionV1['options']> {
    const overrides = readAcpConfigOptionOverridesFromMetadata(metadata)?.overrides;
    if (!overrides || Object.keys(overrides).length === 0) return {};
    const discovery = readHomeCloudSessionModelDiscovery(ownerMetadata, account.accountLifetime.scope);
    if (!discovery) return {};
    const currentSignal = signal ?? new AbortController().signal;
    const cached = readDynamicModelProbeCache(discovery.cacheKey);
    const [{ discoverHomeCloudModels }, { projectComposerOptionsInputV1 }] = await Promise.all([
        import('@/sync/ops/modelDiscovery'),
        import('@happier-dev/protocol/embed'),
    ]);
    const catalog = isDynamicModelProbeCacheFresh(cached) && cached?.kind === 'success'
        ? cached : await discoverHomeCloudModels({ ...discovery, account, signal: currentSignal });
    account.assertCurrent();
    currentSignal.throwIfAborted();
    if (catalog?.kind !== 'success' || catalog.errorUpdatedAt !== undefined || catalog.value.unavailable) {
        const cause = catalog?.failureCause;
        throw createActionExecuteFailureError({
            ...failure(catalog?.errorCode ?? cause?.code ?? 'target_unavailable'),
            effectAttempted: false,
            ...(cause?.actionCause ? { failureCause: cause.actionCause } : {}),
        });
    }
    // The Home can write Session metadata. Use it for values and timestamps only.
    const modelOptions = getModelOptionsForSession(discovery.agentId, null, {
        preflight: catalog.value, preflightTargetKey: discovery.targetKey, currentTargetKey: discovery.targetKey,
        connectedAccountSelected: true, selectedModelId: modelId,
    });
    const controls = computeOfferedModelOptionControls({
        providerId: discovery.agentId, modelOptions, modelId, optionValues: readSessionOptionValues(projectComposerOptionsInputV1(metadata)),
    });
    return Object.fromEntries((controls ?? []).flatMap(({ option, disabled, requestedValue }) => {
        const saved = overrides[option.id];
        return !disabled && requestedValue !== undefined && saved
            ? [[option.id, { value: requestedValue, updatedAtMs: saved.updatedAt }]] : [];
    }));
}

const HOME_CLOUD_START_SESSION_ID_PREFIX = 'cloud-start-';

/** Previously created Sessions have no retained launch authoring. Their conventional address names the birth tag. */
export function isLegacyHomeCloudStartFirstInput(sessionId: string, localId: string): boolean {
    if (!sessionId.startsWith(HOME_CLOUD_START_SESSION_ID_PREFIX)) return false;
    const tag = SessionCreationTagV1Schema.safeParse(
        SESSION_CREATION_TAG_V1_PREFIX + sessionId.slice(HOME_CLOUD_START_SESSION_ID_PREFIX.length),
    );
    return tag.success && buildSessionSpawnInitialInputLocalIdV1({ sessionCreationTag: tag.data }) === localId;
}

async function readHomeCloudPressSigner(params: Readonly<{
    account: LazyActionAccountContext;
    actionId: typeof AGENT_MODELS_LIST_ACTION_ID_V1 | typeof SESSION_SPAWN_NEW_ACTION_ID_V1 | typeof SESSION_MESSAGE_SEND_ACTION_ID_V1;
    ref: QualifiedConnectedAccountRef | null;
    signal?: AbortSignal;
    sessionId?: string;
    requiresBroker?: boolean;
}>) {
    const { account, actionId, ref, signal, sessionId, requiresBroker } = params;
    const fallback = { kind: requiresBroker ? 'unavailable' : 'local' } as const;
    if (!ref) return fallback;
    const bound = bindUiBrokerAccountCustody(account, signal);
    if (!bound) return fallback;
    const selected = await bound.persistence.readBrokerCredentialSnapshot(ref);
    if (!selected) return fallback;
    const { pin } = bound;
    if (!selected.credentialRevision || !isInstalledBrokerOAuthPin(pin)) return { kind: 'unavailable' } as const;
    const entry = await bound.persistence.openBrokerCredential(selected);
    const authority = await bound.authority();
    const credentialRevision = selected.credentialRevision;
    const { brokerId, proofLifetimeMs } = pin;
    return {
        kind: 'broker' as const,
        credentialRevision,
        async sign(input: ReturnType<typeof projectNativeJsonValueForTransport>) {
            const job = await prepareInstalledBrokerPress(authority, {
                actionId, brokerId, proofLifetimeMs, entries: [entry], input, sessionId,
            });
            return job
                ? { kind: 'signed', press: job.press, credentialRevision } as const
                : { kind: 'unavailable' } as const;
        },
    };
}

async function signHomeCloudPress(params: Parameters<typeof readHomeCloudPressSigner>[0] & Readonly<{
    input: ReturnType<typeof projectNativeJsonValueForTransport>;
}>) {
    const signer = await readHomeCloudPressSigner(params);
    return signer.kind === 'broker' ? signer.sign(params.input) : signer;
}

export async function readHomeCloudDisclosureRefusal(params: Readonly<{
    account: LazyActionAccountContext;
    ref: QualifiedConnectedAccountRef | null;
    brokerCredentialRevision?: string;
    context?: ActionExecutorContext;
    signal?: AbortSignal;
}>): Promise<ActionExecuteFailure | null> {
    const { account, ref, brokerCredentialRevision, context, signal } = params;
    const missingConsent = { ...failure('cloud_credential_missing'), effectAttempted: false };
    if (!ref) return missingConsent;
    const read = createHomeDomainActionExecutorForScope(account.accountLifetime.scope, undefined, undefined, account);
    const consent = await read({ actionId: SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1,
        input: { purpose: 'cloud_session', ref, brokerCredentialRevision }, context: context ?? {}, signal });
    const refusal = parseActionExecuteFailure(consent);
    if (refusal) return { ...refusal, effectAttempted: false };
    return SharedHostedCredentialListOutputV1AnswerSchema.parse(consent).cloudSelection === 'ready' ? null : missingConsent;
}

/** Sign the exact Send input and confirm current Allow before sending it to the Home. */
export async function prepareHomeCloudSendPress(params: Readonly<{
    account: LazyActionAccountContext;
    input: ReturnType<typeof projectNativeJsonValueForTransport>;
    sessionId: string;
    ownerMetadata?: SessionOwnerMetadataV1;
    sessionMetadata?: Readonly<Record<string, unknown>> | null;
    personAuthoredInApp?: boolean;
    context?: ActionExecutorContext;
    signal?: AbortSignal;
}>): Promise<ActionExecuteFailure | { ok: true; press?: BrokerJobV1['press']; signedInput?: typeof params.input; sessionSelection?: AgentSessionSelectionV1 }> {
    const { account, input, sessionId, ownerMetadata, personAuthoredInApp, context, signal } = params;
    if (!ownerMetadata?.runtime?.cloudBrokerStartOperationId) return { ok: true };
    const signerUnavailable = { ...failure('broker_signer_unavailable'), effectAttempted: false };
    if (!personAuthoredInApp || account.credentialAuthorityKind !== 'account') return signerUnavailable;
    const selection = readRetainedHomeCloudCredentialSelection(ownerMetadata);
    const ref = selection ? readHomeCloudCredentialRef(selection) : null;
    const metadata = params.sessionMetadata;
    let sessionSelection: AgentSessionSelectionV1 | undefined;
    if (selection && metadata) {
        const mode = readAcpSessionModeIntentFromMetadata(metadata);
        const model = resolveSessionModelSelectionFromMetadata(metadata, buildBackendTargetKeyV2(selection.agentTarget));
        const options = model ? await readHomeCloudSendOptions(account, ownerMetadata, metadata, model.ref.modelId, signal) : {};
        const modelUpdatedAt = model?.updatedAt ?? readModelIntentUpdatedAtFromMetadata(metadata);
        if (mode || model || modelUpdatedAt > 0) {
            sessionSelection = AgentSessionSelectionV1Schema.parse({
                mode: { value: mode?.modeId ?? null, updatedAtMs: mode?.updatedAt ?? 0 },
                model: model ? { value: model.ref.modelId, updatedAtMs: model.updatedAt, selectionSource: 'explicit' }
                    : { value: null, updatedAtMs: modelUpdatedAt },
                options,
            });
        }
    }
    const signedInput = sessionSelection ? projectNativeJsonValueForTransport({ ...readRecord(input), sessionSelection }) : input;
    const signed = await signHomeCloudPress({
        account, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, input: signedInput, ref, signal, sessionId, requiresBroker: true,
    });
    if (signed.kind !== 'signed') return signerUnavailable;
    const refusal = await readHomeCloudDisclosureRefusal({
        account, ref, context, signal, brokerCredentialRevision: signed.credentialRevision,
    });
    return refusal ?? { ok: true, press: signed.press, signedInput, sessionSelection };
}

export type HomeCloudStartPrerequisite = Readonly<{
    take: (sessionId: string) => Promise<void>;
    /** The Task's first turn can require fields that Home Start or Send cannot carry. */
    authoredInput?: 'structured' | 'review';
    /** Hold the prepared address after Take, and the complete input before issuing Start. */
    retain: (input: SessionSpawnNewHomeActionInputV2, phase: 'preparing' | 'submitted') => Promise<void>;
    priorStart?: 'preparing' | 'submitted';
    releaseAfterRefusal?: () => Promise<void>;
}>;

type AccountHomeCloudAction = Readonly<{
    account: LazyActionAccountContext;
    requestId: string;
    context?: ActionExecutorContext;
    signal?: AbortSignal;
    pictureSubmission?: HomeSessionPictureSubmission;
}> & (
    | { actionId: typeof SESSION_SPAWN_NEW_ACTION_ID_V1;
        input: SessionSpawnNewHomeActionInputV2; startPrerequisite?: HomeCloudStartPrerequisite }
    | { actionId: typeof SESSION_MESSAGE_SEND_ACTION_ID_V1 | typeof SESSION_OPEN_ACTION_ID_V1 | typeof SESSION_STOP_ACTION_ID_V1;
        input: Readonly<{ sessionId: string }>; sessionEncryptionMode: 'plain' | 'e2ee' | undefined;
        ownerMetadata?: SessionOwnerMetadataV1; sessionMetadata?: Readonly<Record<string, unknown>> | null; personAuthoredInApp?: boolean }
);

/** A person sends a Cloud Action to the addressed Home with the original Account authority. */
export async function executeAccountHomeCloudAction(params: AccountHomeCloudAction): Promise<ActionExecuteResult> {
    const prerequisite = params.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 ? params.startPrerequisite : undefined;
    const replayingSubmittedStart = prerequisite?.priorStart === 'submitted';
    let startPrerequisiteTaken = false;
    const settleStartRefusal = async (result: ActionExecuteResult): Promise<ActionExecuteResult> => {
        if (!result.ok && result.effectAttempted === false && startPrerequisiteTaken && !replayingSubmittedStart) {
            await prerequisite?.releaseAfterRefusal?.();
        }
        return result;
    };
    const { account, actionId, context, requestId, signal, pictureSubmission } = params;
    account.assertCurrent();
    signal?.throwIfAborted();
    const target = context?.externalActionTarget;
    const targetSessionId = params.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
        ? params.input.brokerRetryOf?.sessionId
        : params.input.sessionId;
    if (account.credentialAuthorityKind !== 'account' || context?.authority === 'account_automation'
        || context?.actionCaller && context.actionCaller.kind !== 'host'
        || context?.externalActionExecutionAuthorization || context?.actionRequestAttributionV1
        || context?.admittedMachineTarget || target && (target.kind !== 'session'
            || target.sessionId !== targetSessionId)) {
        return { ...failure('admission_unavailable'), effectAttempted: false };
    }
    let issued = false;
    let discardPictures: (() => Promise<void>) | undefined;
    try {
        // Use the exact same JSON value for signing and for broker transport.
        let input = projectNativeJsonValueForTransport(params.input);
        let brokerPress: BrokerJobV1['press'] | undefined;
        if (params.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1) {
            const startSettings = readAuthoredSessionStartSettingsV1(params.input.startSettings);
            const startInput = { ...params.input, startSettings };
            input = projectNativeJsonValueForTransport(startInput);
            const creationKey = resolveSessionSpawnCreationKeyV1(params.input.creationKey, requestId);
            const creationTag = creationKey && deriveSessionCreationTagV1({
                callerCreationNamespace: JSON.stringify(['cloud-session', account.serverIdentityId, account.accountId]), creationKey,
            });
            const retry = params.input.brokerRetryOf;
            const preparedSessionId = params.input.initialTriggers?.preparedFinalSessionId;
            const sessionId = retry?.sessionId ?? preparedSessionId
                ?? (creationTag ? HOME_CLOUD_START_SESSION_ID_PREFIX + creationTag.slice(SESSION_CREATION_TAG_V1_PREFIX.length) : undefined);
            const ref = readHomeCloudCredentialRef(params.input);
            const signer = await readHomeCloudPressSigner({ account, actionId: params.actionId, ref, sessionId, signal,
                requiresBroker: retry !== undefined });
            const replayingDeferredStart = prerequisite?.priorStart !== undefined && params.input.deferInitialInput === true;
            const replayRouteChanged = prerequisite?.priorStart !== undefined
                && (signer.kind === 'local') !== replayingDeferredStart;
            if (signer.kind === 'unavailable' || replayRouteChanged) {
                if (prerequisite?.priorStart === 'preparing' && sessionId) {
                    await prerequisite.take(sessionId);
                    startPrerequisiteTaken = true;
                }
                return await settleStartRefusal({ ...failure('broker_signer_unavailable'), effectAttempted: false });
            }
            const accountMode = await account.resolveAccountMode(signal);
            let plannedStart = startInput;
            if (!retry && !prerequisite?.priorStart) {
                const { sessionMessageCollect: _callerChoice, startSettingsApplied: _callerRecord, ...freshStart } = plannedStart;
                const captured = context?.sessionCreationDefaults;
                const raw = accountMode === 'e2ee'
                    ? (await readExternalActionRequesterSettingsSnapshot(account, signal)).raw : undefined;
                const request = [{ source: 'request' as const, settings: freshStart.startSettings }];
                // Home layers the encrypted Account's Collect choice with the governance it owns.
                const collect = raw && resolveSessionBirthSettingsV1({
                    memberDefaults: { settings: projectStoredAccountLeveledSettingsV1(raw) }, nearer: request,
                }).sessionMessageCollect;
                const canApplyCapacity = readRetainedProviderSessionIdV1(freshStart.configuration?.providerSessionResume) === undefined;
                const capacity = canApplyCapacity && (captured || raw) ? resolveSessionBirthSettingsV1({
                    ...captured?.context,
                    rawAccountSettings: captured?.context.memberDefaults?.settings ? undefined : raw,
                    nearer: request,
                }, { sessionMessageCollect: null }, { record: { admitted: captured?.startSettingsApplied } })
                    .startSettingsApplied?.coordinationWorkAtOnce : undefined;
                plannedStart = { ...freshStart,
                    ...(collect?.status === 'available' && (collect.source === 'request' || collect.source === 'member')
                        ? { sessionMessageCollect: collect.value } : {}),
                    ...(capacity ? { startSettingsApplied: { coordinationWorkAtOnce: capacity } } : {}),
                };
            }
            if (prerequisite) {
                if (signer.kind === 'broker' && (!sessionId || params.input.deferInitialInput || prerequisite.authoredInput)) {
                    return { ...failure('invalid_parameters'), effectAttempted: false };
                }
                if (signer.kind === 'local') {
                    if (prerequisite.authoredInput === 'structured') {
                        return { ...failure('unsupported_operation'), effectAttempted: false };
                    }
                    const { initialInput: _initialInput, homePictureUploadIds: _pictures, ...empty } = plannedStart;
                    plannedStart = { ...empty, deferInitialInput: true };
                }
                // A broker requester or authored triggers already fix the Session address at Home.
                const takeForSessionId = signer.kind === 'broker' ? sessionId : preparedSessionId;
                if (takeForSessionId) {
                    await prerequisite.take(takeForSessionId);
                    startPrerequisiteTaken = true;
                    if (!prerequisite.priorStart) await prerequisite.retain(plannedStart, 'preparing');
                }
            }
            if (accountMode === 'e2ee') {
                const refusal = await readHomeCloudDisclosureRefusal({ account, ref, context, signal,
                    brokerCredentialRevision: signer.kind === 'broker' ? signer.credentialRevision : undefined });
                if (refusal) return await settleStartRefusal(refusal);
            }
            if (pictureSubmission && (!prerequisite || signer.kind === 'broker')) {
                const pictureTarget = params.input.creationKey ? { creationKey: params.input.creationKey } : undefined;
                if (!pictureTarget) return { ...failure('invalid_parameters'), effectAttempted: false };
                const pictures = createHomeSessionPictureUpload(account.request, pictureTarget, signal);
                const uploadIds = pictureSubmission.uploadIds ?? await pictures.stage(pictureSubmission.drafts);
                pictureSubmission.uploadIds = uploadIds;
                discardPictures = async () => {
                    await pictures.discard(uploadIds);
                    pictureSubmission.uploadIds = undefined;
                };
                await pictureSubmission.onUploadIdsChanged?.(uploadIds);
                plannedStart = { ...plannedStart, homePictureUploadIds: [...uploadIds] };
            }
            input = projectNativeJsonValueForTransport(plannedStart);
            if (signer.kind === 'broker') {
                const signed = await signer.sign(input);
                if (signed.kind === 'unavailable') {
                    if (!replayingSubmittedStart) await discardPictures?.();
                    return await settleStartRefusal({ ...failure('broker_signer_unavailable'), effectAttempted: false });
                }
                brokerPress = signed.press;
            }
            if (startPrerequisiteTaken && !replayingSubmittedStart) {
                await prerequisite?.retain(plannedStart, 'submitted');
            }
        } else if (params.sessionEncryptionMode !== 'plain') {
            // Existing Sessions use the mode of the addressed Session record.
            return { ...failure('encryption_material_unavailable'), effectAttempted: false };
        } else if (params.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1) {
            const prepared = await prepareHomeCloudSendPress({
                account, input, sessionId: params.input.sessionId, ownerMetadata: params.ownerMetadata,
                sessionMetadata: params.sessionMetadata, personAuthoredInApp: params.personAuthoredInApp, context, signal,
            });
            if (!prepared.ok) return prepared;
            brokerPress = prepared.press;
            if (prepared.signedInput !== undefined) input = prepared.signedInput;
        }
        account.assertCurrent();
        signal?.throwIfAborted();
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId, input, ...(brokerPress ? { brokerPress } : {}) });
        const result = await account.requestEffectReceipt(`${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${actionId}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(envelope), signal,
        }, { includeAuth: true, retry: 'none', requestOrigin: ACTION_REQUEST_ORIGIN, requestTraceId: requestId,
            onIssued: () => { issued = true; context?.onTransportIssued?.(); },
        }, async response => {
            const payload: unknown = await response.json();
            if (response.ok) return readPlainResponse(payload, actionId, requestId, 'outcome_unknown');
            const refusal = ExternalActionHttpErrorSchema.safeParse(payload);
            if (!refusal.success || 'requestId' in refusal.data && refusal.data.requestId !== undefined
                && refusal.data.requestId !== requestId) return failure('outcome_unknown');
            const result = projectExternalActionHttpFailureV1(refusal.data);
            return isActionOutcomeUnknownErrorCodeV1(result.errorCode) ? result : { ...result, effectAttempted: false };
        });
        if (discardPictures) {
            if (!result.ok) {
                if (!isActionOutcomeUnknownErrorCodeV1(result.errorCode)
                    && !replayingSubmittedStart) {
                    await discardPictures();
                }
            } else if (actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && !params.startPrerequisite) {
                const settled = SessionSpawnNewHomeActionSuccessV1Schema.safeParse(result.result);
                if (settled.success && settled.data.initialInput.status === 'rejected') await discardPictures();
            }
        }
        return await settleStartRefusal(result);
    } catch (error) {
        if (issued) return failure('outcome_unknown');
        if (!replayingSubmittedStart) {
            await discardPictures?.();
        }
        const refusal = parseActionExecuteFailure(error);
        if (refusal) return await settleStartRefusal({ ...refusal, effectAttempted: false });
        signal?.throwIfAborted();
        const code = readServerUnreachableFetchCode(error);
        if (code) return { ...failure(code), effectAttempted: false };
        throw error;
    }
}

async function readWorkflowOriginSelection(account: LazyActionAccountContext, sessionId: string, machineId: string,
    signal?: AbortSignal): Promise<WorkflowRunOriginSelectionV1 | undefined> {
    return withActionAccountRequestSignal(account, signal, async ownedSignal => {
        const { credentials, serverId, endpointUrl, accountId, readTransport } = account;
        const { encryption } = await account.resolveAccountEncryption(ownedSignal);
        if (!encryption) return undefined;
        const { resolveScopedSessionCryptoContext } = await import('@/sync/runtime/orchestration/serverScopedRpc/resolveScopedSessionDataKey');
        const session = await resolveScopedSessionCryptoContext({
            sessionId, serverId, serverUrl: endpointUrl, token: credentials.token, credentials, encryption, readTransport,
            signal: ownedSignal, requireOwnBoundKey: true,
            decryptEncryptionKey: (value, scope) => encryption.decryptEncryptionKey(value, { ...scope, serverId, accountId, signal: ownedSignal }),
        });
        session.sessionDataKey?.fill(0);
        ownedSignal?.throwIfAborted();
        account.assertCurrent();
        const owner = session.encryptionMode === 'e2ee' ? session.boundOwnerMetadata : undefined;
        if (!owner || owner.workspace?.machineId !== machineId) return undefined;
        const agent = resolveAgentExecutionTargetFromSessionMetadata(owner.nativeSession);
        if (owner.nativeSession && !agent) return undefined;
        // A scoped Session records its Agent on the chosen model without a native runtime descriptor.
        const agentTargetKey = agent ? buildBackendTargetKeyV2(agent)
            : owner.runtime?.modelSelectionIntentV2?.ref.agentTargetKey ?? owner.runtime?.modelSelectionIntentV1?.selection?.agentTargetKey;
        if (!agentTargetKey) return undefined;
        const model = resolveSessionModelSelectionFromMetadata(owner.runtime, agentTargetKey);
        const accounts = owner.connectedServices?.connectedServices;
        const bindingsByServiceId = accounts && Object.fromEntries(Object.entries(
            projectConnectedServiceBindingsForChild(accounts).bindingsByServiceId).filter(([, binding]) => binding.source === 'connected'));
        const roles = owner.work?.sessionRolesV1;
        return { agentTargetKey, ...roleEngineModelFieldsV1(model?.v === 2 && model.ref.source === 'team_resource' ? null : model?.ref),
            ...(owner.workspace.profileId ? { profileId: owner.workspace.profileId } : {}),
            ...(bindingsByServiceId && Object.keys(bindingsByServiceId).length
                ? { connectedServices: { v: 2 as const, bindingsByServiceId } } : {}),
            memoryEnabled: readSessionMemoryEnabledV1(owner),
            roleIds: [...new Set([...(roles?.roleId ? [roles.roleId] : []), ...Object.keys(roles?.overrides ?? {})])] };
    });
}

async function readRetainedSessionTranscriptKey(account: LazyActionAccountContext, sessionId: string, signal?: AbortSignal) {
    return await withActionAccountRequestSignal(account, signal, async ownedSignal => {
        const { encryption } = await account.resolveAccountEncryption(ownedSignal);
        if (!encryption) return null;
        const { resolveScopedSessionCryptoContext } = await import('@/sync/runtime/orchestration/serverScopedRpc/resolveScopedSessionDataKey');
        const { sessionDataKeyAgreesWithServedOwnerMetadata } = await import('@/sync/api/session/refreshOwnSessionDataKey');
        const { credentials, serverId, endpointUrl, accountId } = account;
        const context = await resolveScopedSessionCryptoContext({
            sessionId, serverId, serverUrl: endpointUrl, token: credentials.token, credentials, encryption,
            readTransport: account.readTransport, signal: ownedSignal,
            decryptEncryptionKey: (value, scope) => encryption.decryptEncryptionKey(value, { ...scope, serverId, accountId, signal: ownedSignal }),
        });
        if (context.encryptionMode !== 'e2ee' || context.viewerRole !== 'owner' || context.authoredBy !== 'account') {
            context.sessionDataKey?.fill(0);
            return null;
        }
        const { sessionDataKey } = context;
        let admitted = false;
        try {
            const agrees = await sessionDataKeyAgreesWithServedOwnerMetadata({
                ...context, envelope: context.ownerMetadata, sessionId, dataKey: sessionDataKey,
                credentials, encryption, signal: ownedSignal,
            });
            account.assertCurrent();
            ownedSignal?.throwIfAborted();
            admitted = agrees;
            return admitted ? sessionDataKey : null;
        } finally {
            if (!admitted) sessionDataKey.fill(0);
        }
    });
}

async function executeOriginalAccountActionTransportWithAdmission(params: OriginalAccountActionTransportParams,
    admitted: Readonly<{ spawnInput?: SessionSpawnNewActionAuthoringInputV2; machine?: MachinePublishedRowV1;
        foregroundCreationSetup?: ManagedMachinePrivateCreationSetupV1 }> | undefined,
    pluginData: RequestPluginDataExchange, workProof: { includedCurrentKey: boolean; includeHistory: boolean }): Promise<ActionExecuteResult> {
    const { account, binding } = params;
    if (params.onHostResourceFrame && binding.target.kind === 'machine') {
        const local = dispatchDemoRpc<ActionExecuteResult>({ target: { kind: 'machine', id: binding.target.machineId },
            method: RPC_METHODS.DAEMON_PLUGIN_UI_HOST_RESOURCE_FOLLOW, payload: params.input, signal: params.signal });
        if (local) return local;
    }
    const headers = { 'Content-Type': 'application/json',
        ...(params.reviewedChild ? { [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: binding.actionId,
            [EXTERNAL_ACTION_REVIEWED_CHILD_HEADER]: encodeReviewedActionChildHttpProofV1(params.reviewedChild) } : {}),
        ...(params.authority === 'account_automation' ? { [AUTHORITY_CEILING_HEADER_V1]: params.authority } : {}) };
    account.assertCurrent();
    let candidateAuthorization: string | undefined;
    let preparedSync: PreparedWorkspaceSyncRequestV1 | undefined;
    const settleSync = async (result: ActionExecuteResult) => preparedSync ? await preparedSync.settle(result) : result;
    /** The other computer opens none of this person's rows, so this device brings the ones of this link. */
    const prepareSyncRows = async (needsRows: boolean, restrictedCopy = false): Promise<Readonly<{ workspaceSyncRows?: WorkspaceSyncRequestRowsV1 }>> => {
        if (!needsRows || !restrictedCopy && custody?.accountMode !== 'e2ee'
            || !(readsWorkspaceSyncRequestRowsV1(binding.actionId) || projectOpen)) return {};
        const { prepareWorkspaceSyncRequestOnDevice, readWorkspaceSyncTargetEndpointOnDevice } =
            await import('@/sync/api/projects/workspaceSyncRequestDevice');
        const relationship = foreignGuest && params.accountMode === 'e2ee' && params.authority === 'present_user'
            && isWorkspaceSyncRelationshipWriteActionId(binding.actionId)
            ? WORKSPACE_SYNC_RELATIONSHIP_WRITE_ACTION_INPUT_SCHEMAS_V1[binding.actionId].safeParse(params.input) : undefined;
        const targetMachineId = relationship?.success ? relationship.data.targetMachineId : undefined;
        const targetEndpointId = targetMachineId && targetMachineId !== receivingMachineId
            ? await readWorkspaceSyncTargetEndpointOnDevice(account, targetMachineId, params.signal) : undefined;
        preparedSync = await prepareWorkspaceSyncRequestOnDevice({ account, actionId: binding.actionId,
            actionInput: params.input, requestId: binding.requestId, signal: params.signal });
        return { workspaceSyncRows: targetEndpointId ? { ...preparedSync.rows, targetEndpointId } : preparedSync.rows };
    };
    let spawnAuthorization: ExternalActionExecutionAuthorizationV1 | undefined;
    let restrictedSessionDataKey: Uint8Array | undefined;
    let restrictedSessionBirth: RestrictedSessionBirthV1 | undefined;
    const lentConnectedServices: RestrictedSpawnSelectedGrantV1[] = [];
    type HelperLoans = Awaited<ReturnType<typeof import('@/sync/ops/connectedAccounts/prepareSessionHelperLoans').prepareSessionHelperLoans>>;
    let preparedHelperLoans: Promise<HelperLoans> | undefined;
    let helperSettingsSnapshot: ReturnType<typeof readExternalActionRequesterSettingsSnapshot> | undefined;
    let helperLoans: HelperLoans;
    // Names the lent accounts once per computer. Without that notice nothing is lent.
    const readNamedHelperLoans = async (homeId: string, machineId: string): Promise<HelperLoans> => {
        const loans = await preparedHelperLoans;
        return loans && (!loans.accountNames.length || await tellRequesterMachineAccountNames(
            account, homeId, machineId, loans.accountNames, params.signal,
        ).catch(() => false)) ? loans : undefined;
    };
    const teamPicks: NonNullable<ReturnType<typeof readRestrictedSpawnTeamSelectionV1>> = [];
    const invalid = params.invalidResponseCode ?? 'invalid_action_output';
    const custody = params.machineCustody;
    const receivingMachineId = binding.target.kind === 'machine' ? binding.target.machineId : custody?.sessionReceiverMachineId;
    if (binding.actionId === 'session.agent.transition' && !params.invocation) return failure('admission_unavailable');
    if (!admitted && params.invocation && (account.credentialAuthorityKind !== 'account'
        || !ExternalActionRequesterInvocationV1Schema.safeParse(params.invocation).success)) return failure('admission_unavailable');
    const finite = Object.hasOwn(PROJECT_FINITE_ACTION_RPC_METHODS_V1, binding.actionId);
    const retainedResource = params.resourceContinuation !== undefined || params.machineServiceLogsGeneration !== undefined
        || params.managedContinuation !== undefined;
    const foreignGuest = custody !== undefined && custody.custodian.accountId !== account.accountId;
    const kept = params.sentRequest?.sent;
    const matchingRequest = kept && sameStrictJsonValue(kept.binding, binding) ? kept : undefined;
    const retainedRunStart = foreignGuest && matchingRequest?.runStartPools ? matchingRequest : undefined;
    const requestedInput = retainedRunStart ? retainedRunStart.input : params.input;
    const retainedTranscriptSessionId = foreignGuest && binding.target.kind === 'session'
        && !projectExternalSessionCloudActionScopeV1(binding.actionId, params.input)
        && isRetainedSessionTranscriptActionIdV1(binding.actionId) ? binding.target.sessionId : undefined;
    const retainedSessionTranscript = retainedTranscriptSessionId !== undefined;
    if (retainedSessionTranscript && (params.invocation || params.authority !== 'present_user')) return failure('present_user_required');
    const restrictedWorkflowCandidate = binding.actionId === WORKFLOW_RUN_START_ACTION_ID_V1
        && custody?.accessClass === 'restricted' && custody.sessionStart === 'scoped';
    const projectOpen = binding.actionId === 'projects.open' ? readWorkspaceSyncProjectOpenV1(params.input) : null;
    if (params.executorKeyPin && (!foreignGuest || custody.accountMode !== 'e2ee')) return failure('present_user_required');
    // A plain move uses a Session-scoped start on the destination. Home signs its existing Session ID.
    const plainRecapMove = foreignGuest && custody.accountMode === 'plain' && params.movesSession?.dataKey === null;
    const foreignSessionSpawn = custody !== undefined && (custody.sessionStart === 'scoped' || plainRecapMove)
        && binding.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1;
    const encryptedRestrictedSpawn = foreignSessionSpawn && custody.accountMode === 'e2ee';
    const placeLaunch = params.reservedDiscussionParticipantLaunch;
    const sealedParticipantLaunch = placeLaunch && 'reserved' in placeLaunch ? placeLaunch : undefined;
    const readableParticipantLaunch = placeLaunch && !('reserved' in placeLaunch) ? placeLaunch : undefined;
    const spawnDefaults = params.invocation?.sessionCreationDefaults;
    if (params.movesSession && (!foreignSessionSpawn || (params.movesSession.dataKey !== null) !== encryptedRestrictedSpawn)) {
        const modeMismatch = foreignGuest && (params.movesSession.dataKey !== null) !== (custody.accountMode === 'e2ee');
        return failure(modeMismatch ? 'account_encryption_mode_mismatch' : 'target_unavailable');
    }
    if (params.copiesSession && !encryptedRestrictedSpawn) return failure('target_unavailable');
    const scopedStartRecovery = encryptedRestrictedSpawn ? params.recoverScopedSessionStart : undefined;
    if (scopedStartRecovery) {
        const resume = readManualSpawnPublication(scopedStartRecovery.attempt);
        if (resume || scopedStartRecovery.beforeDispatch) {
            let session: ManualSpawnCommittedSession | null;
            try {
                session = await scopedStartRecovery.readCommittedSession(account);
            } catch {
                return failure('outcome_unknown');
            }
            if (resume) return resume(account, session, params.signal);
            if (session) return acceptedScopedStart(session.id);
        }
    }

    function acceptedScopedStart(sessionId: string): ActionExecuteResult {
        return { ok: true, result: { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted', sessionId } };
    }
    // Home inventory selects framing. Its execution authorization and verified installation control handover.
    const scopedDetachedCandidate = custody?.sessionStart === 'scoped'
        && (!foreignGuest || custody.accessClass !== 'full' || params.startsWithoutSignIn === true)
        && binding.target.kind === 'machine' && binding.target.machineId === receivingMachineId
        && readDirectMachineRunOrReviewKindV1({ actionId: binding.actionId, input: requestedInput, target: binding.target,
            caller: params.invocation?.caller, surface: params.invocation?.surface ?? 'ui' }) !== undefined;
    const plainRestrictedNewRound = scopedDetachedCandidate && binding.actionId === REVIEW_NEW_ROUND_ACTION_ID_V1
        && custody.accountMode === 'plain' && params.scopedRunContinuationSelection !== undefined;
    if (plainRestrictedNewRound && !params.reviewDiscussionId) return failure('review_record_unavailable');
    const scopedDetachedRunCandidate = scopedDetachedCandidate && (isScopedDetachedRunActionIdV1(binding.actionId) || plainRestrictedNewRound);
    const scopedReviewCandidate = custody?.scopedAttachedReviewStart === true || scopedDetachedCandidate
        && (binding.actionId === REVIEW_START_ACTION_ID_V1 || binding.actionId === REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1);
    const plainScopedReview = scopedReviewCandidate && custody?.accountMode === 'plain';
    const plainGuestBackgroundStart = foreignGuest && custody.accountMode === 'plain'
        && (restrictedWorkflowCandidate || scopedReviewCandidate
            || scopedDetachedRunCandidate && binding.actionId === EXECUTION_RUN_START_ACTION_ID_V1);
    const encryptedReviewStart = custody?.accountMode === 'e2ee' && binding.actionId === REVIEW_START_ACTION_ID_V1
        && (foreignGuest || scopedReviewCandidate);
    const attachedReviewTurn = params.attachedReviewChoicesReceipt !== undefined && foreignGuest
        && custody.accountMode === 'e2ee' && custody.accessClass === 'restricted' && binding.target.kind === 'session'
        ? readReviewRunRequestV1(binding.actionId, requestedInput) : null;
    if (params.attachedReviewChoicesReceipt && (!attachedReviewTurn || attachedReviewTurn.kind === 'start'
        || !attachedReviewTurn.runId || !params.reviewDiscussionId)) return failure('review_record_unavailable');
    const encryptedScopedRunCandidate = scopedDetachedRunCandidate && custody.accountMode === 'e2ee';
    const telemetryRead = params.telemetryCollector?.scope;
    const deploymentReadCarrier = params.deploymentReadCarrier?.scope;
    const backupHistoryCarrier = deploymentReadCarrier?.actionId === DEPLOYMENT_BACKUP_HISTORY_ACTION_ID_V1 ? deploymentReadCarrier : undefined;
    const deploymentReadScope = deploymentReadCarrier?.actionId !== DEPLOYMENT_BACKUP_HISTORY_ACTION_ID_V1 ? deploymentReadCarrier : undefined;
    const buildLogInstallationId = params.deploymentReadCarrier?.buildLogInstallationId;
    if (telemetryRead && (readDeploymentReadAdmissionHomeIdV1(telemetryRead, params.input) !== binding.serverIdentityId
        || params.pluginInvocation || account.credentialAuthorityKind !== 'account')) return failure('admission_unavailable');
    if (deploymentReadCarrier && (account.credentialAuthorityKind !== 'account' || binding.target.kind !== 'machine')) {
        return failure('admission_unavailable');
    }
    const prepareSessionShellCodec = foreignGuest && custody.accessClass === 'restricted'
        && isSessionShellTargetV1(binding.actionId, binding.target);
    const prepareReviewCountCodec = foreignGuest && binding.target.kind === 'session'
        && isReviewCountInvocation(binding.actionId, params.input);
    const prepareReviewDiscoveryCodec = foreignGuest && custody.accessClass === 'restricted'
        && binding.actionId === REVIEW_ENGINES_LIST_ACTION_ID_V1;
    const restrictedScriptWorkspace = foreignGuest && custody?.accessClass === 'restricted'
        && account.credentialAuthorityKind === 'account' && binding.target.kind === 'machine' && !binding.target.project?.sessionPlacement
        && (params.invocation?.authority ?? params.authority ?? 'present_user') === 'present_user'
        && !params.pluginInvocation && !params.reviewedChild && !params.managedContinuation && !params.workflowPlacement
        && (!params.invocation || params.invocation.caller.kind === 'host' && params.invocation.surface === 'ui' && !params.invocation.reviewedParent)
        ? readRestrictedProjectScriptWorkspaceV1(binding.actionId, requestedInput) : undefined;
    const scopedScriptWorkspace = restrictedScriptWorkspace?.machineId === receivingMachineId ? restrictedScriptWorkspace : undefined;
    const invocationBinding = scopedScriptWorkspace ? { ...binding, target: { kind: 'machine' as const,
        machineId: scopedScriptWorkspace.machineId, project: { machineId: scopedScriptWorkspace.machineId, directory: RESTRICTED_PROJECT_SCRIPT_TARGET_DIRECTORY_V1,
            workspaceRefId: scopedScriptWorkspace.workspaceId } } } : binding;
    const prepareManagedControllerCodec = Boolean(scopedScriptWorkspace) || prepareSessionShellCodec || prepareReviewCountCodec || prepareReviewDiscoveryCodec || encryptedRestrictedSpawn || encryptedReviewStart || attachedReviewTurn !== null || encryptedScopedRunCandidate
        || restrictedWorkflowCandidate && custody.accountMode === 'e2ee' || Boolean(telemetryRead) || foreignGuest && isManagedControllerCodecActionV1({ actionId: binding.actionId,
        managedAdmission: projectExternalActionManagedAdmissionV1(binding.actionId, params.input) })
        && !(scopedDetachedRunCandidate && custody.accountMode === 'plain');
    if ((finite || params.invocation || retainedResource) && !custody && !telemetryRead && !deploymentReadCarrier) return failure('admission_unavailable');
    if (custody) {
        if (account.credentialAuthorityKind !== 'account' || !receivingMachineId || !('authentication' in binding)
            || binding.serverIdentityId !== account.serverIdentityId || binding.accountId !== account.accountId) return failure('admission_unavailable');
    }
    if (!retainedSessionTranscript && !foreignSessionSpawn && !restrictedWorkflowCandidate && !scopedDetachedCandidate
        && (foreignGuest || params.invocation) && custody) {
        if (!custody.installationMlDsa65PublicKey) return failure('content_unavailable');
    }
    // App producers carry native optional object members. Project them once
    // before either strict envelope codec; non-JSON values still fail closed.
    let input: ReturnType<typeof projectNativeJsonValueForTransport>;
    try { input = retainedRunStart ? retainedRunStart.input : projectNativeJsonValueForTransport(requestedInput); }
    catch { return failure('invalid_parameters'); }
    const foreignRunStart = foreignGuest && receivingMachineId && binding.actionId === EXECUTION_RUN_START_ACTION_ID_V1
        && !isAttachedExecutionRunStartV1(binding.actionId, input);
    const fullAttachedReview = foreignGuest && binding.actionId === REVIEW_START_ACTION_ID_V1
        && !params.startsWithoutSignIn && !params.pluginInvocation && !params.invocation?.reviewedParent
        && !params.reviewedChild && !params.managedContinuation && !params.workflowPlacement
        && bringsPersonSignInToFullMachineV1({ actionId: binding.actionId, input, accessClass: custody.accessClass,
            credential: account.credentialAuthorityKind, authority: params.requesterContext?.authority ?? params.authority ?? params.invocation?.authority,
            caller: params.requesterContext?.actionCaller ?? params.invocation?.caller,
            surface: params.requesterContext?.surface ?? params.invocation?.surface ?? 'ui' });
    const foreignReviewStart = foreignGuest && receivingMachineId && (encryptedReviewStart || plainScopedReview || fullAttachedReview);
    const startPools = createStartPoolReads(account, params.signal, { authority: params.authority,
        surface: params.invocation?.surface, actionCaller: params.invocation?.caller }, retainedRunStart?.runStartPools?.groups);
    let preparedRunDefaults = retainedRunStart?.runStartPools?.defaultsByAgentTargetKey;
    if (foreignRunStart && !retainedRunStart) {
        try {
            const savedPoolSignIn = custody.accountMode === 'plain' && !scopedDetachedRunCandidate
                && custody.accessClass !== 'full' ? 'defer' : undefined;
            const picked = await startPools.selectBorrowedModel(input, receivingMachineId, savedPoolSignIn);
            preparedRunDefaults = picked.defaultsByAgentTargetKey;
            if (picked.input) input = projectNativeJsonValueForTransport(picked.input);
        } catch (error) {
            if (params.signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
            return parseActionExecuteFailure(error) ?? failure('requester_account_material_unavailable');
        }
    }
    let borrowedReviewModel = Boolean(foreignReviewStart && retainedRunStart);
    if (foreignReviewStart && !retainedRunStart) {
        try {
            const { prepareBorrowedInitialReviewModelV1 } = await import('@happier-dev/protocol/actions/executor/review/engineRunSelection');
            const picked = await prepareBorrowedInitialReviewModelV1(input, {
                allowAttached: custody.accessClass === 'restricted' || fullAttachedReview,
                selectBorrowedModel: async selection => {
                    const model = readRecord(selection.modelSelection);
                    if (fullAttachedReview && (selection.teamCredentialModel || model.providerConnectionId || model.source === 'team_resource')) {
                        return { defaultsByAgentTargetKey: {} };
                    }
                    return startPools.selectBorrowedModel(selection, receivingMachineId);
                },
            });
            preparedRunDefaults = picked.defaultsByAgentTargetKey;
            if (picked.input) {
                input = projectNativeJsonValueForTransport(picked.input);
                borrowedReviewModel = true;
            }
        } catch (error) {
            if (params.signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
            return parseActionExecuteFailure(error) ?? failure('requester_account_material_unavailable');
        }
    }
    const restrictedWorkflowRequest = restrictedWorkflowCandidate ? WorkflowRunStartRequestV1Schema.safeParse(input) : undefined;
    if (restrictedWorkflowRequest && !restrictedWorkflowRequest.success) return failure('invalid_parameters');
    let restrictedWorkflowSources = restrictedWorkflowRequest?.success
        ? await readWorkflowRunSavedSourcesV1(restrictedWorkflowRequest.data.source,
            artifactId => account.workflowArtifacts.read(artifactId, { signal: params.signal, prepareRecipientKeys: false }), account.accountId)
        : undefined;
    let restrictedWorkflowStepActionIds: readonly string[] | undefined;
    let restrictedReplay: Awaited<ReturnType<typeof prepareAccountWorkflowReplaySource>>;
    let restrictedReplayContentRoot: Uint8Array | undefined;
    let lentTeamModels: import('@happier-dev/protocol/sessions/creation/enrolledWorkflowRunStepV1').WorkflowTeamModelSelectionV1[] = [];
    let plainWorkflowSignIns: import('@happier-dev/protocol/workflows/workflowRunSignInsV1').WorkflowRunSignInsV1 | undefined;
    let plainWorkflowMaterial: Pick<ReturnType<typeof ExternalActionRequestEnvelopeV1Schema.parse>,
        'workflowRunActionChoices' | 'workflowRunApprovalProfiles' | 'workflowRunProviderSignIns'> | undefined;
    if (restrictedWorkflowRequest?.success && receivingMachineId) {
        let choices = { request: restrictedWorkflowRequest.data, savedSources: restrictedWorkflowSources ?? [] };
        const refusal = readRestrictedWorkflowActionRefusalV1({ ...choices, machineId: receivingMachineId, machineRole: custody?.role });
        if (refusal) return refusal;
        const replay = readWorkflowFullReplayRequestV1(choices.request.source);
        if (replay || custody?.accountMode === 'e2ee' && readWorkflowStartSourceRunIdV1(choices.request.source)) {
            try {
                const contentRoot = custody?.accountMode === 'e2ee' ? await readRunStartChoicesContentRoot(account, params.signal) : undefined;
                if (custody?.accountMode === 'e2ee' && !contentRoot) return failure('requester_account_material_unavailable');
                restrictedReplayContentRoot = contentRoot;
                const prepared = await readAccountWorkflowReplay(account, choices.request, receivingMachineId, contentRoot, params.signal, choices.request.runId);
                if (prepared?.kind === 'existing') return { ok: true, result: prepared.existing };
                restrictedReplay = prepared?.source;
                if (restrictedReplay?.selectedRepeat) {
                    restrictedWorkflowSources = [...restrictedReplay.repeatSavedSources];
                    choices = { ...choices, savedSources: restrictedWorkflowSources };
                    const selectedRefusal = readRestrictedWorkflowActionRefusalV1({
                        request: readWorkflowReplayStartRequestV1(choices.request, restrictedReplay), savedSources: restrictedWorkflowSources,
                        machineId: receivingMachineId, machineRole: custody?.role });
                    if (selectedRefusal) return selectedRefusal;
                }
            } catch (error) {
                if (params.signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
                return parseActionExecuteFailure(error) ?? failure('content_unavailable');
            }
        }
        restrictedWorkflowStepActionIds = replay ? restrictedReplay?.stepActionIds : readRestrictedWorkflowRunStepActionIdsV1(choices);
        if (!restrictedWorkflowStepActionIds) return failure('content_unavailable');
        if (custody?.accountMode === 'plain') {
            try {
                const { readWorkflowRunSignInsInContext } = await import('@/sync/ops/connectedAccounts/lendConnectedAccounts');
                const { readGuestWorkflowDirectModelsV1, readWorkflowLentBrokeredModelsV1 } = await import('@happier-dev/protocol/workflows/workflowRunSignInsV1');
                const { selectedLaunches, jobPresetId } = readWorkflowStartLaunchChoicesV1({ ...choices, replay: restrictedReplay, restricted: true });
                const startEnvironments: RunStartEnvironmentV1[] = [];
                const cache = new Map<string, ReturnType<typeof readForeignRunLaunchProfile>>();
                for (const { selector: { profileId } } of selectedLaunches) {
                    if (profileId && !cache.has(profileId)) cache.set(profileId, readForeignRunLaunchProfile(account, profileId, params.signal));
                }
                const launchProfiles = (await Promise.all(cache.values())).flatMap(({ profile }) => profile.ok ? [profile.launchProfile] : []);
                const { readOwnSessionStartRulesInContext } = await import('@/sync/ops/actions/actionAutomations');
                const sessionStartRules = plainGuestBackgroundStart ? await readOwnSessionStartRulesInContext(account, params.signal) : [];
                const signInChoices = { ...readWorkflowReplaySignInChoicesV1(choices, restrictedReplay), launchProfiles };
                const { roleIds } = readWorkflowRunSignInNeedsV1(signInChoices);
                const roles = roleIds.size ? await readUiRequesterRoles(account, params.signal, roleIds) : undefined;
                const { readWorkflowStartApprovalProfiles } = await import('@/sync/ops/actions/readWorkflowStartApprovalProfiles');
                const [snapshot, profiles] = await Promise.all([
                    readExternalActionRequesterSettingsSnapshot(account, params.signal),
                    readWorkflowStartApprovalProfiles(account, readWorkflowRunApprovalProfileIdsV1({
                        ...choices, request: readWorkflowReplayStartRequestV1(choices.request, restrictedReplay),
                    }), params.signal),
                ]);
                const settings = settingsParse(snapshot.raw);
                const needs = readWorkflowRunSignInNeedsV1({ ...signInChoices, roles });
                const directModels = foreignGuest ? readGuestWorkflowDirectModelsV1(needs.poolModelChoices) : [];
                const checkPresetBindings = plainGuestBackgroundStart && account.accountId !== custody.custodian.accountId
                    ? createForeignWorkflowOwnAgentPresetCheck(needs.restrictedOwnAgentStarts, cache) : undefined;
                const signIns = await readWorkflowRunSignInsInContext(account, needs,
                    { machineId: receivingMachineId, custodianAccountId: custody.custodian.accountId }, params.signal,
                    plainGuestBackgroundStart ? 'plain-restricted' : 'plain-own-restricted',
                    account.accountId !== custody.custodian.accountId ? settings.sessionDefaultPermissionModeByTargetKey : undefined,
                    checkPresetBindings);
                if (plainGuestBackgroundStart) {
                    for (const { selector, sources, allowMissingProfile } of selectedLaunches) {
                        const launch = await prepareForeignRunLaunch(account, selector, params.signal, cache, sources,
                            undefined, undefined, allowMissingProfile);
                        if (!launch.ok) return launch;
                        const { launchProfile, selection, values } = launch;
                        if (launchProfile || Object.keys(values).length) {
                            startEnvironments.push({ selection, values, ...(launchProfile ? { launchProfile } : {}) });
                        }
                    }
                }
                lentTeamModels = [...readWorkflowLentBrokeredModelsV1(needs.poolModelChoices, signIns?.pools), ...directModels];
                const jobPreset = plainGuestBackgroundStart && jobPresetId && !cache.has(jobPresetId)
                    ? await readForeignWorkflowJobPresetSettings(account, jobPresetId, params.signal) : undefined;
                plainWorkflowSignIns = { defaultsByAgentTargetKey: {}, accounts: [], ...signIns,
                    ...(plainGuestBackgroundStart ? { codingPromptBehaviorV1: settings.codingPromptBehaviorV1 } : {}),
                    ...(plainGuestBackgroundStart && roles ? { workflowRoles: roles } : {}),
                    ...(jobPreset?.jobPresetWorkSettings ? { jobPresetWorkSettings: jobPreset.jobPresetWorkSettings } : {}),
                    ...(startEnvironments.length ? { startEnvironments } : {}),
                    ...(sessionStartRules.length ? { sessionStartRules } : {}) };
                plainWorkflowMaterial = { workflowRunActionChoices: settings.actionsSettingsV1,
                    ...(profiles.length ? { workflowRunApprovalProfiles: profiles } : {}),
                    ...(signIns?.providers?.length ? { workflowRunProviderSignIns: {
                        providers: signIns.providers,
                        ...(plainGuestBackgroundStart ? {} : { providerKeys: signIns.providerKeys }),
                    } } : {}) };
            } catch (error) {
                if (params.signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
                return parseActionExecuteFailure(error) ?? failure('requester_account_material_unavailable');
            }
        }
    }
    let plainDetachedNeedsRecipient = false;
    let plainDetachedProviderSignIns: ReturnType<typeof ExternalActionRequestEnvelopeV1Schema.parse>['workflowRunProviderSignIns'];
    if (custody?.accountMode === 'plain' && receivingMachineId
        && (scopedReviewCandidate || scopedDetachedRunCandidate && binding.actionId === EXECUTION_RUN_START_ACTION_ID_V1)) {
        try {
            const { readPlainDetachedStartProviderSignInsInContext } = await import('@/sync/ops/connectedAccounts/lendConnectedAccounts');
            const { readDirectStartSignInSelectionV1 } = await import('@happier-dev/protocol/actions/executor/review/engineRunSelection');
            const selected = readDirectStartSignInSelectionV1(binding.actionId, input, {
                allowAttached: custody.scopedAttachedReviewStart,
            });
            plainDetachedNeedsRecipient = plainGuestBackgroundStart && selected.needsConnectedAccount;
            if (!plainDetachedNeedsRecipient) {
                plainDetachedProviderSignIns = await readPlainDetachedStartProviderSignInsInContext(account, selected,
                    { machineId: receivingMachineId, custodianAccountId: custody.custodian.accountId }, params.signal);
            }
        } catch (error) {
            if (params.signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
            return parseActionExecuteFailure(error) ?? failure('requester_account_material_unavailable');
        }
    }
    const requestedParent = readRecord(input).sessionId;
    const runTeamSelection = foreignGuest && binding.actionId === EXECUTION_RUN_START_ACTION_ID_V1
        ? readRequesterRunTeamCredentialSelectionV1(input, binding.target.kind === 'session'
            ? binding.target.sessionId : typeof requestedParent === 'string' ? requestedParent : undefined)
        : null;
    if (runTeamSelection && (!custody?.installationMlDsa65PublicKey || params.authority !== 'present_user' || params.pluginInvocation
        || params.invocation?.caller.kind !== 'host' || params.invocation.surface !== 'ui'
        || params.invocation.authority !== 'present_user' || account.credentialAuthorityKind !== 'account')) return failure('admission_unavailable');
    const resent = retainedRunStart ?? (matchingRequest && !matchingRequest.runStartPools
        && sameStrictJsonValue(matchingRequest.input, input) ? matchingRequest : undefined);
    if (params.sentRequest && !resent) params.sentRequest.sent = undefined;
    // This invocation key is independent of every Account key and credential.
    const codecMaterial = prepareManagedControllerCodec
        ? resent?.requestKey ?? { type: 'dataKey' as const, machineKey: getRandomBytes(32) } : undefined;
    // The other computer writes this Review into the person's Discussion, so its key goes along, and no Account key.
    const reviewRequest = foreignGuest && custody.accountMode === 'e2ee' ? readReviewRunRequestV1(binding.actionId, input) : null;
    const reviewRun = reviewRequest?.kind === 'follow_up' && !params.reviewDiscussionId ? null : reviewRequest;
    const reviewDiscussionId = reviewRun?.kind === 'start' ? reviewRun.discussionId : params.reviewDiscussionId;
    if (reviewRun && !reviewDiscussionId) return failure('review_record_unavailable');
    if (attachedReviewTurn) input = { ...readRecord(input), discussionId: params.reviewDiscussionId! };
    const round = reviewRun?.kind === 'new_round' && binding.actionId === REVIEW_NEW_ROUND_ACTION_ID_V1
        ? ReviewNewRoundInputV1Schema.safeParse(input) : undefined;
    const detachedReviewRound = round?.success && 'target' in round.data && round.data.target.kind === 'detached' ? round.data : undefined;
    let roundStart: { contentRoot: Uint8Array; selection: NonNullable<ReturnType<typeof readReviewRoundStartSelectionV1>> } | undefined;
    if (detachedReviewRound && receivingMachineId && custody?.accessClass === 'full' && binding.target.kind === 'machine'
        && params.authority === 'present_user' && !params.pluginInvocation && !params.invocation?.reviewedParent
        && !params.reviewedChild && !params.managedContinuation && !params.workflowPlacement) {
        try {
            const contentRoot = await readRunStartChoicesContentRoot(account, params.signal);
            if (!contentRoot) return failure('requester_account_material_unavailable');
            const selection = readReviewRoundStartSelectionV1(contentRoot,
                { ...binding, installationId: custody.installationId, runId: detachedReviewRound.runId },
                params.reviewNewRoundChoicesReceipt, detachedReviewRound.reviewer);
            if (!selection) return { ...failure('requester_agent_credential_isolation_unavailable'),
                error: t('reviewWalkthrough.start.chooseOwnAgentSignIn'), effectAttempted: false };
            if (retainedRunStart) {
                roundStart = { contentRoot, selection };
            } else {
                const prepared = await prepareBorrowedReviewRoundModelV1(selection,
                    start => startPools.selectBorrowedModel(start, receivingMachineId));
                if (prepared.requestReviewer) {
                    input = projectNativeJsonValueForTransport({ ...readRecord(input), reviewer: prepared.requestReviewer });
                }
                preparedRunDefaults = prepared.defaultsByAgentTargetKey;
                roundStart = { contentRoot, selection: prepared.selection };
            }
        } catch (error) {
            if (params.signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
            return parseActionExecuteFailure(error) ?? failure('requester_account_material_unavailable');
        }
    }
    // Nor does the other computer read what somebody lent this person, so the shared model they chose goes along, opened here.
    const runTeamModel = foreignGuest && custody.accountMode === 'e2ee' && custody.accessClass === 'full'
        && binding.target.kind === 'machine' && binding.target.machineId === receivingMachineId && !params.startsWithoutSignIn
        && params.authority === 'present_user' && account.credentialAuthorityKind === 'account' && !params.pluginInvocation
        && !params.invocation?.reviewedParent && !params.reviewedChild && !params.managedContinuation && !params.workflowPlacement
        && !isAttachedExecutionRunStartV1(binding.actionId, input)
        ? (await import('@happier-dev/protocol/actions/executor/review/engineRunSelection'))
            .readDetachedStartDirectTeamModelV1(binding.actionId, input, roundStart?.selection.input)
        : undefined;
    const selection = params.invocation?.selectedActionInput;
    if (selection) {
        const projected = projectPrivateMountedDatabaseReadInputV1(input);
        if (!projected || (!custody && !deploymentReadCarrier) || !params.pluginInvocation || binding.actionId !== ACTION_INVOKE_ACTION_ID_V1) {
            return failure('plugin_selected_action_input_unavailable');
        }
        input = projected;
    }
    const operands = {
        ...(selection ? { selectedActionInputDigest: computePluginUiSelectedActionInputDigestV1(selection) } : {}),
        ...(params.workflowPlacement ? { workflowPreparation: params.workflowPlacement.workflowPreparation } : {}),
        ...(params.registryThemeContent ? { registryThemeContent: params.registryThemeContent } : {}),
        ...(params.resourceContinuation ? { resourceContinuation: params.resourceContinuation } : {}),
        ...(params.machineServiceLogsGeneration ? { machineServiceLogsGeneration: params.machineServiceLogsGeneration } : {}),
    };
    let spawnInput = binding.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && binding.target.kind === 'machine'
        ? admitSessionSpawnNewTargetedAuthoringInputV2(admitted?.spawnInput ?? projectSessionSpawnHome(SessionSpawnNewMachineActionInputV2Schema.parse(input),
            { serverId: binding.serverIdentityId, machineId: binding.target.machineId })) : null;
    const chosenBirthLead = foreignSessionSpawn && custody.sessionStart === 'scoped' && foreignGuest && account.credentialAuthorityKind === 'account'
        && params.authority === 'present_user' && !params.pluginInvocation ? spawnInput?.manager : undefined;
    let restrictedStartValues: RestrictedSessionStartValuesV1 | undefined;
    let scopedSessionMessageCollect: SessionMessageCollectBirthV1 | undefined;
    let requesterRawSettings: Awaited<ReturnType<typeof readExternalActionRequesterSettingsSnapshot>>['raw'] | undefined;
    const readRequesterCodingPromptBehavior = async () => resolveCodingPromptBehaviorV1(
        requesterRawSettings ??= (await readExternalActionRequesterSettingsSnapshot(account, params.signal)).raw,
    );
    let crewBirthMemory: ReturnType<typeof mergeSessionBirthMemoryV1> | undefined;
    let startSecrets: Readonly<Record<string, string>> | undefined;
    let crewStarts: RetainedCrewRunStartsV1 | undefined;
    let runOwnAgents: RunOwnAgentV1[] | undefined;
    let startSkills: PreparedRestrictedSessionStartV1['startSkills'];
    let startProject: PreparedRestrictedSessionStartV1['startProject'];
    const computer = foreignSessionSpawn ? createSavedSecretComputerInContext(account, custody.custodian.accountId, params.signal) : undefined;
    let openedAcpCatalog: ReturnType<typeof readAcpCatalogInContext> | undefined;
    const startAgentReads = {
        readAgentDefinition: async (definitionId: string) => {
            const { catalog } = await (openedAcpCatalog ??= readAcpCatalogInContext(account, params.signal));
            return catalog.status === 'ready' ? catalog.record.definitions.find(definition => definition.id === definitionId) ?? null : null;
        },
        readSavedSecretValues: (refs: readonly string[]) => readSavedSecretValuesInContext(account, refs, computer, params.signal),
    };
    if (foreignSessionSpawn && computer && spawnInput && binding.target.kind === 'machine') {
        const spawnMachineId = binding.target.machineId;
        type StartDefaultsReader = ReturnType<typeof import('@/sync/ops/connectedAccounts/lendConnectedAccounts').createSessionStartAgentDefaultsReaderInContext>;
        let defaultsReader: Promise<StartDefaultsReader> | undefined;
        const readStartDefaults: StartDefaultsReader = async (targets, source) => {
            defaultsReader ??= import('@/sync/ops/connectedAccounts/lendConnectedAccounts').then(({ createSessionStartAgentDefaultsReaderInContext }) =>
                createSessionStartAgentDefaultsReaderInContext(account, spawnMachineId, params.signal));
            return (await defaultsReader)(targets, source);
        };
        let boundApprovalProfile: ReturnType<typeof import('@/sync/engine/settings/approvalProfileCatalog').readBoundApprovalProfile> | undefined;
        const readStartApprovalProfile = (id: string) => boundApprovalProfile ??=
            import('@/sync/engine/settings/approvalProfileCatalog').then(({ readBoundApprovalProfile }) =>
                readBoundApprovalProfile(account, id, params.signal));
        const invocation = params.invocation;
        const { directory, agentTarget: leader } = spawnInput;
        if ((encryptedRestrictedSpawn || custody.accessClass === 'restricted') && foreignGuest && account.credentialAuthorityKind === 'account'
            && !params.movesSession && !params.copiesSession
            && invocation?.surface === 'ui' && invocation.authority === 'present_user' && invocation.caller.kind === 'host'
            && directory?.kind === 'path' && leader) {
            const path = directory.path;
            const permissionMode = spawnInput.permissionMode ?? 'default';
            const { approvalProfileId } = spawnInput;
            const home = getCachedServerFeaturesSnapshot({ serverId: account.serverId });
            // Optional reads use the time already spent preparing and admitting the ordinary start.
            preparedHelperLoans = import('@/sync/ops/connectedAccounts/prepareSessionHelperLoans').then(({ prepareSessionHelperLoans }) =>
                prepareSessionHelperLoans({
                    account, homeFeatures: home?.status === 'ready' ? home.features : undefined,
                    machineCapabilities: custody.operationProtocolCapabilities,
                    machineId: spawnMachineId, custodianAccountId: custody.custodian.accountId,
                    sessionId: deriveScopedStartSessionIdV1({ homeId: binding.serverIdentityId, accountId: binding.accountId,
                        machineId: spawnMachineId, requestId: binding.requestId }),
                    directory: path, leader, permissionMode, starterDepth: params.restrictedStartWorkDepth ?? 0,
                    readSettings: async () => {
                        helperSettingsSnapshot ??= readExternalActionRequesterSettingsSnapshot(account, params.signal).catch(error => {
                            helperSettingsSnapshot = undefined;
                            throw error;
                        });
                        return settingsParse((await helperSettingsSnapshot).raw);
                    },
                    approvalProfileId, readApprovalProfile: readStartApprovalProfile,
                    readDefaults: readStartDefaults, signal: params.signal,
                }),
            ).catch(() => undefined);
        }
        if (foreignGuest && params.readCrewLeadMemory) {
            const inherited = await params.readCrewLeadMemory(params.signal);
            crewBirthMemory = mergeSessionBirthMemoryV1(inherited, spawnInput);
        } else if (chosenBirthLead) {
            // The person's device can read their lead even when the receiving computer can't.
            const opened = await readAccountSessionControlTarget(account, chosenBirthLead.sessionId, params.signal).catch(error => {
                if (!(error instanceof SessionSnapshotReadError)) throw error;
                if (error.httpStatus === 403 || error.httpStatus === 404) return failure('credential_scope_denied');
                return parseActionExecuteFailure(error) ?? failure(error.errorCode);
            });
            if ('ok' in opened) return opened;
            const { session } = opened;
            if (!isSessionAccessOwner(session.access, session.accessLevel)) return failure('credential_scope_denied');
            const metadata = readSessionOwnerMetadataView(session);
            if (!metadata) return failure('context_source_unavailable');
            crewBirthMemory = mergeSessionBirthMemoryV1(await readUiCrewLeadMemory(account, metadata, params.signal), spawnInput);
        }
        const prepared = await prepareRestrictedSessionStartV1({ spawnInput: { ...spawnInput, ...crewBirthMemory },
            admittedPreset: params.invocation?.admittedPresetSecretBindingsV1,
            // The Session gets the person's sign-in there, and with it their tool servers can start.
            toolServers: createUiStartToolServerReader(account, spawnMachineId,
                encryptedRestrictedSpawn && foreignGuest && !params.startsWithoutSignIn && custody.accessClass === 'full', params.signal)(spawnInput.agentTarget),
            ...startAgentReads,
            readLaunchProfile: profileId => readSelectedProfileCatalogProfileInContext(account, profileId, { signal: params.signal }),
            readApprovalProfile: async id => (await readStartApprovalProfile(id)).profile,
            selectProviderConnection: connectionId => selectUiStartProviderConnection(account, spawnMachineId, connectionId, params.signal),
            readAgentSignInDefault: async (agentTarget, sessionSource) =>
                Object.values(await readStartDefaults([agentTarget], sessionSource))[0] ?? null,
            ...createPickedAccountStartReads(account, spawnMachineId, params.signal),
            readSavedSecretRevisions: resourceIds => readSelectedSavedSecretRevisionsInContext(account, resourceIds, params.signal),
            readSkillArtifact: (skillId) => account.workflowArtifacts.read(skillId, { signal: params.signal, prepareRecipientKeys: false }),
            readSkillRules: () => readUiStartSkillRules(account, spawnMachineId, params.signal),
            ...createUiStartPromptPorts(account, params.signal),
            readGitIdentity: async () => (await account.readSettings()).scmGitIdentity,
            readStartProject: directory => readStartProjectOnDevice(account, { machineId: spawnMachineId, computer }, directory, params.signal),
            readPoolMember: startPools.readPoolMember,
            resolvePoolTeamModel: async (teamCredential, target, modelId) => {
                const { kind: _kind, ...ref } = await startPools.selectBorrowedPoolModel(teamCredential, {
                    agentTargetKey: buildBackendTargetKeyV2(target), machineId: spawnMachineId, modelId, allowDirect: true,
                });
                return { v: 2, updatedAt: 0, ref: { source: 'team_resource', ...ref } };
            },
        }).catch(error => {
            if (params.signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
            const refused = parseActionExecuteFailure(error);
            if (refused) return refused;
            throw error;
        });
        account.assertCurrent();
        params.signal?.throwIfAborted();
        if (!prepared.ok) return prepared;
        const recap = encryptedRestrictedSpawn ? (params.movesSession ?? params.copiesSession)?.recap : undefined;
        const movedQuietInterval = encryptedRestrictedSpawn
            ? params.movesSession?.tellLeadWhenQuietAfterMs : undefined;
        restrictedStartValues = recap || crewBirthMemory || movedQuietInterval !== undefined ? { ...prepared.startValues,
            ...(recap ? { recap } : {}), ...(crewBirthMemory ? { crewLeadMemoryEnabled: crewBirthMemory.memoryEnabled } : {}),
            ...(movedQuietInterval === undefined ? {} : { tellLeadWhenQuietAfterMs: movedQuietInterval }),
        } : prepared.startValues;
        if (!params.movesSession) {
            const captured = params.copiesSession ? undefined : spawnDefaults;
            const admitsCapacity = !params.copiesSession && !spawnInput.sourceContext && !spawnInput.manager
              && readRetainedProviderSessionIdV1(spawnInput.configuration?.providerSessionResume) === undefined;
            const admitted = params.copiesSession ? undefined : params.invocation?.admittedSessionBirthSettings ?? captured;
            if (admitted?.sessionMessageCollect === undefined || admitted?.quietReport === undefined) {
                requesterRawSettings = (await readExternalActionRequesterSettingsSnapshot(account, params.signal)).raw;
            }
            const preset = prepared.startValues?.launchProfile;
            const decisions = resolveSessionBirthSettingsV1({
                ...captured?.context,
                ...(requesterRawSettings && { memberDefaults: { settings: projectStoredAccountLeveledSettingsV1(requesterRawSettings) } }),
                nearer: [
                    { source: 'preset', settings: !params.copiesSession && preset && 'settings' in preset ? preset.settings : undefined },
                    { source: 'request', settings: spawnInput.startSettings },
                ],
            }, { ...admitted, ...(admitsCapacity ? {} : { workCapacity: null }) }, { record: { admitted: admitted?.startSettingsApplied } });
            scopedSessionMessageCollect = projectSessionMessageCollectBirthV1(decisions.sessionMessageCollect);
            restrictedStartValues = { ...restrictedStartValues,
                ...(!encryptedRestrictedSpawn ? { sessionMessageCollect: scopedSessionMessageCollect } : {}),
                sessionStartSettings: { quietReport: decisions.quietReport, sessionMessageCollect: decisions.sessionMessageCollect, startSettingsApplied: decisions.startSettingsApplied ?? {} },
            };
        }
        if (encryptedRestrictedSpawn && params.restrictedStartWorkDepth !== undefined) {
            restrictedStartValues = { ...restrictedStartValues, agentStartWorkDepth: params.restrictedStartWorkDepth };
        }
        if (encryptedRestrictedSpawn && sealedParticipantLaunch && spawnInput.discussionParticipant) {
            // The Session answers in this one Discussion. Its computer gets that Discussion's key and no other.
            const { discussionId } = spawnInput.discussionParticipant;
            const { readDiscussionKeyForSessionInAccountContext } = await import('./discussions/discussionActions');
            const dataKey = await readDiscussionKeyForSessionInAccountContext(account, discussionId, params.signal);
            params.signal?.throwIfAborted();
            if (!dataKey) return { ...failure('discussion_participant_launch_unavailable'),
                error: t('session.collaboration.discussion.participantNeedsNewDiscussion'), effectAttempted: false };
            restrictedStartValues = { ...restrictedStartValues, discussion: { discussionId, dataKey } };
        }
        if (!encryptedRestrictedSpawn && readableParticipantLaunch && spawnInput.discussionParticipant) {
            restrictedStartValues = { ...restrictedStartValues, discussionParticipantLaunch: readableParticipantLaunch };
        }
        startSecrets = prepared.secretEnvironment;
        startSkills = prepared.startSkills;
        startProject = prepared.startProject;
        // That Machine can't open this Account. An encrypted start seals its Roles further below.
        if (!encryptedRestrictedSpawn && spawnInput.roleId) {
            restrictedStartValues = { ...restrictedStartValues, roles: await readUiRequesterRoles(account, params.signal, spawnInput.roleId) };
        }
        // The Session's key and grants are published on the Machine's accepted receipt, so this start always asks for it.
        const memorySetting = spawnInput.identity?.bot?.kind === 'bot' ? 'memoryUseInNewBots' : 'memoryUseInNewSessions';
        const plainMemoryDefault = !encryptedRestrictedSpawn && !crewBirthMemory && spawnInput.memoryEnabled === undefined
            ? (requesterRawSettings ? settingsParse(requesterRawSettings) : await account.readSettings())[memorySetting] : undefined;
        const published = { observeSessionCommit: true as const,
            ...(!encryptedRestrictedSpawn && crewBirthMemory?.promptStack !== undefined ? { promptStack: crewBirthMemory.promptStack } : {}),
            ...(plainMemoryDefault === undefined ? {} : { memoryEnabled: plainMemoryDefault }),
            ...(prepared.secretReferenceOverlay ? { secretReferenceOverlay: prepared.secretReferenceOverlay } : {}),
            ...(prepared.connectedServices ? { connectedServices: prepared.connectedServices } : {}),
            ...(prepared.modelSelection ? { modelSelection: prepared.modelSelection } : {}) };
        spawnInput = { ...spawnInput, ...published };
        input = projectNativeJsonValueForTransport({ ...readRecord(input), ...published });
    }
    const presetAcquisition = spawnInput?.sessionPlacement?.kind === 'preset'
        ? params.invocation?.sessionCreationDefaults?.managedPresetAcquisition : undefined;
    // The Home matches a new computer's first Session with its creation without opening the request.
    const sessionSpawnAdmission = spawnInput && (spawnInput.machineSetupPlanInput !== undefined || presetAcquisition || params.managedContinuation)
        ? projectApiTokenSessionSpawnAdmissionV1(spawnInput, { managedPresetAcquisition: presetAcquisition }) : undefined;
    const retainedRoot = params.workflowPlacement?.retainedRoot;
    const savedProviderDescribe = savedProviderDescribeTargetV1({ actionId: binding.actionId, target: binding.target, input });
    const readLocalProviderDescribe = savedProviderDescribe && !params.invocation?.requesterPolicy;
    const sourceConnectionId = foreignGuest ? requesterProviderConnectionReaderV1(binding.actionId)?.(input) : undefined;
    // Without a source the computer would list its owner's models. Other Actions need no connection for what stays with the owner.
    if ((foreignGuest || custody?.accessClass === 'restricted') && !sourceConnectionId && binding.actionId === PROVIDER_MODEL_PROJECTION_ACTION_ID_V1
        && readRecord(input).connectedAccountTarget === undefined && readRecord(input).connectedServices === undefined) {
        const mode = readRecord(input).mode;
        if (readRecord(input).teamCredentialResources === undefined && (custody.accessClass === 'restricted'
            || (custody.accessClass === 'full' && params.accountMode === 'e2ee' && (mode === undefined || mode === 'picker')))) {
            return refuseActionOnSessionWithoutRequesterSignInV1();
        }
        return failure('provider_authorization_changed');
    }
    if (sourceConnectionId && !receivingMachineId) return failure('provider_catalog_unavailable');
    const needsRequesterPolicy = 'authentication' in binding && !params.invocation?.requesterPolicy;
    const settleRead = <T>(promise: Promise<T>): Promise<Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; error: unknown }>> =>
        promise.then((value) => ({ ok: true as const, value }), (error) => ({ ok: false as const, error }));
    const restrictedReadCandidate = custody?.accessClass === 'restricted'
        && (backupHistoryCarrier !== undefined || isDeploymentReadOnlyCarrierAdmissionV1(deploymentReadScope)
            || foreignGuest && deploymentReadScope !== undefined && 'teamPicker' in deploymentReadScope);
    const cryptoPromise = !retainedSessionTranscript && !codecMaterial && params.accountMode === 'e2ee'
        ? settleRead((() => {
            // An exact build-log link can skip inventory for predecessor requests.
            // The installation's custodian and access class still determine the request key.
            const foreignCustodian = !retainedRoot && (buildLogInstallationId && receivingMachineId && !custody
                ? async () => {
                    const { row } = await readActionMachineAtHome(account, receivingMachineId, params.signal);
                    return row?.accessClass === 'restricted' || row?.access?.custodian.accountId !== account.accountId;
                }
                : foreignGuest || restrictedWorkflowCandidate || restrictedReadCandidate || Boolean(deploymentReadCarrier && !custody));
            return resolveActionTransportCrypto(account, params.signal, retainedRoot ? 'identity' : 'fresh-authority',
                foreignCustodian, params.freshAccountAuthority);
        })())
        : undefined;
    const providerCatalogPromise = sourceConnectionId && receivingMachineId
        ? settleRead(readProviderCatalogForAction(account.accountLifetime.scope, params.signal))
        : undefined;
    // Overlap independent Account settings reads with encryption currentness and
    // provider catalog reads whenever requester policy is already known to be required.
    const eagerSettingsPromise = needsRequesterPolicy
        && ((Boolean(savedProviderDescribe) && !codecMaterial && params.accountMode === 'e2ee' && foreignGuest)
            || Boolean(sourceConnectionId && receivingMachineId))
        ? settleRead(readExternalActionRequesterSettingsSnapshot(account, params.signal))
        : undefined;
    let accountCrypto: ActionRecipientTransportCrypto | ActionAccountOwnerCrypto | undefined;
    if (cryptoPromise) {
        const cryptoOutcome = await cryptoPromise;
        if (!cryptoOutcome.ok) {
            const error = cryptoOutcome.error;
            if (params.signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
            const refusal = parseActionExecuteFailure(error);
            if (refusal) return refusal;
            const unreachable = readServerUnreachableFetchCode(error);
            if (unreachable) return { ...failure(unreachable), effectAttempted: false };
            return failure(error instanceof AccountScopedContentRootRequiredError ? error.code : 'content_unavailable');
        }
        accountCrypto = cryptoOutcome.value.kind === 'recipient_transport' && resent?.requestKey
            ? { ...cryptoOutcome.value, material: resent.requestKey } : cryptoOutcome.value;
    }
    const recipientTransport = accountCrypto?.kind === 'recipient_transport' ? accountCrypto : undefined;
    const plainDeploymentScope = params.accountMode === 'plain' && (foreignGuest || !custody)
        ? deploymentReadScope ?? projectDeploymentReadAdmissionV1(binding.actionId, input) : undefined;
    const plainDeploymentRead = params.accountMode === 'plain' && (restrictedReadCandidate || backupHistoryCarrier !== undefined
        || isDeploymentReadOnlyCarrierAdmissionV1(plainDeploymentScope) || isDeploymentDatabaseStatementWriteAdmissionV1(plainDeploymentScope));
    const transportMaterial = recipientTransport?.material ?? (plainDeploymentRead
        ? resent?.requestKey ?? { type: 'dataKey' as const, machineKey: getRandomBytes(32) } : undefined);
    let selectedProviderConnection: Extract<ReturnType<typeof selectProviderConnectionForActionV1>, { ok: true }>['selectedProviderConnection'] | undefined;
    let requesterSettings: ReturnType<typeof settingsParse> | undefined;
    const readRequesterGitIdentity = async () => {
        const raw = requesterRawSettings ?? (await readExternalActionRequesterSettingsSnapshot(account, params.signal)).raw;
        return readUiStartGitIdentity(raw);
    };
    if (providerCatalogPromise) {
        const catalogOutcome = await providerCatalogPromise;
        if (!catalogOutcome.ok) throw catalogOutcome.error;
        const providerSelection = selectProviderConnectionForActionV1({
            connectionId: sourceConnectionId!, machineId: receivingMachineId!, snapshot: catalogOutcome.value, input,
        });
        if (!providerSelection.ok) return { ...failure(providerSelection.error.code), failureCause: providerSelection.error.failureCause };
        selectedProviderConnection = await openSelectedProviderCredentialsV1(providerSelection, async ref => {
            const material = await readSavedSecretReferenceInContext(account, ref, params.signal);
            return material.ok ? material.value : null;
        });
    }
    const runs = params.approvedAction ?? { actionId: binding.actionId, input };
    const pluginWork = pluginData && foreignGuest && binding.target.kind === 'machine'
        && (recipientTransport || params.accountMode === 'plain')
        ? readRequestPluginWorkV1({ ...runs, resource: params.resourceContinuation?.params.resource }) : null;
    let answerCollectionQuery: ((operation: unknown, signal?: AbortSignal) => Promise<unknown>) | undefined;
    const httpHeaderRevisions = readHttpRequestHeaderRevisions(pluginWork);
    if (params.accountMode === 'plain' && pluginWork && !httpHeaderRevisions) {
        const { prepareRequestPluginCollectionWriters } = await import('@/sync/api/plugins/data/requestPluginData');
        await prepareRequestPluginCollectionWriters({ accountLifetime: account.accountOnlyLifetime }, pluginWork, params.signal);
    }

    // Captures this person's own Action settings for the receiving Machine to decide by.
    const attachRequesterPolicy = async (settingsWithheld = recipientTransport !== undefined, requireChoices = false): Promise<ActionExecuteResult | null> => {
        const decided = params.invocation?.requesterPolicy;
        if (!('authentication' in binding) || decided && (!requireChoices || decided.actionChoices) && !pluginWork && !scopedScriptWorkspace) return null;
        try {
            // The receiver takes this decision as sent, so read the Settings from the Home:
            // held Settings can be older, or carry a change the Home has not saved.
            const snapshotOutcome = eagerSettingsPromise
                ? await eagerSettingsPromise
                : await settleRead(helperSettingsSnapshot ?? readExternalActionRequesterSettingsSnapshot(account, params.signal));
            if (!snapshotOutcome.ok) throw snapshotOutcome.error;
            const snapshot = snapshotOutcome.value;
            requesterRawSettings = snapshot.raw;
            requesterSettings = settingsParse(snapshot.raw);
            const settings = resolveExecutorActionsSettingsV1(requesterSettings);
            const context: ActionExecutorContext = params.requesterContext ?? {
                actionCaller: params.invocation?.caller ?? { kind: 'host' },
                surface: params.invocation?.surface ?? 'ui',
                authority: params.invocation?.authority ?? params.authority ?? 'present_user',
            };
            const target = binding.target;
            const projectRowsScope = scopedScriptWorkspace
                ? { kind: 'checkouts' as const, workspaceIds: [scopedScriptWorkspace.workspaceId] }
                : recipientTransport && foreignGuest && target.kind === 'machine'
                    ? readProjectRequestRowsScopeV1(runs.actionId, runs.input, target.machineId) : undefined;
            const projectRows = projectRowsScope && target.kind === 'machine'
                ? await readProjectRequestRowsOnDevice(account, target.machineId, { ...runs, workspaceRefId: target.project?.workspaceRefId,
                    agreedWorkflowFiles: params.agreedWorkflowFiles }, params.signal,
                    projectRowsScope.kind === 'checkouts' ? projectRowsScope.workspaceIds : undefined) : undefined;
            const suppliedConfirmation = context.presentUserConfirmation ?? params.invocation?.presentUserConfirmation;
            const scopedConfirmation = scopedScriptWorkspace && suppliedConfirmation?.actionId === binding.actionId
                && suppliedConfirmation.requestId === binding.requestId && sameStrictJsonValue(suppliedConfirmation.target, binding.target)
                ? { ...suppliedConfirmation, target: invocationBinding.target } : undefined;
            const presentUserConfirmation = scopedConfirmation ?? suppliedConfirmation;
            const confirmedHttpRequestHeaders = httpHeaderRevisions && (params.approvedAction || (presentUserConfirmation
                && (await import('@happier-dev/protocol/actions/executor/approvalReview')).hasMatchingPresentUserActionConfirmationV1(
                    ACTION_INVOKE_ACTION_ID_V1, runs.input, { ...context, actionRequestId: binding.requestId,
                        runtimeAccountId: account.accountId, serverIdentityId: account.serverIdentityId,
                        externalActionTarget: binding.target, presentUserConfirmation })))
                ? httpHeaderRevisions : undefined;
            if (pluginData && pluginWork && custody && binding.target.kind === 'machine'
                && (httpHeaderRevisions ? confirmedHttpRequestHeaders : recipientTransport || params.accountMode === 'plain')) {
                const { readRequestPluginData } = await import('@/sync/api/plugins/data/requestPluginData');
                const data = await readRequestPluginData({ accountLifetime: account.accountOnlyLifetime }, pluginWork,
                    { computer: { machineId: binding.target.machineId, installationId: custody.installationId, serverIdentityId: account.serverIdentityId },
                        projectRows, signal: params.signal,
                        ...(params.approvedAction ? { approvedAsk: true, approvedByPerson: readRecord(input).bySettings !== true } : {}),
                        caller: { ...context, ...params.approvedAction?.askedBy, actionsSettings: settings, signal: params.signal,
                            presentUserConfirmation },
                        confirmedHttpRequestHeaders,
                        admitCollectionQuery(answer) { answerCollectionQuery = answer; },
                        nativeAccountData: params.accountMode === 'plain',
                        readSavedSecrets: (refs, revisions) => readSavedSecretValuesInContext(account, refs,
                            createSavedSecretComputerInContext(account, custody.custodian.accountId, params.signal), params.signal, revisions) });
                if ('ok' in data) return data;
                pluginData.sent = data;
            }
            account.assertCurrent();
            const invocation = projectExternalActionRequesterInvocationV1({ actionId: binding.actionId, account, target: invocationBinding.target,
                authentication: binding.authentication, context: scopedConfirmation ? { ...context, presentUserConfirmation } : context,
                requesterPolicy: { requestId: binding.requestId, input, settings, settingsVersion: snapshot.version,
                    settingsWithheld,
                    ...(projectRows ? { projectRows } : {}), ...(pluginData?.sent.length ? { pluginData: pluginData.sent } : {}),
                    invocation: scopedConfirmation && params.invocation?.presentUserConfirmation
                        && sameStrictJsonValue(params.invocation.presentUserConfirmation, suppliedConfirmation)
                        ? { ...params.invocation, presentUserConfirmation: { ...params.invocation.presentUserConfirmation,
                            target: invocationBinding.target } } : params.invocation,
                    ...(params.approvedAsk ? { approvedAsk: params.approvedAsk } : {}) },
            });
            if (!invocation) return failure('admission_unavailable');
            if ('ok' in invocation) return invocation;
            params = { ...params, invocation: decided && invocation.requesterPolicy
                ? { ...invocation, requesterPolicy: { ...decided, actionChoices: decided.actionChoices ?? invocation.requesterPolicy.actionChoices,
                    ...(scopedScriptWorkspace && projectRows ? { projectRows } : {}),
                    ...(pluginData?.sent.length ? { pluginData: [...pluginData.sent] } : {}) } } : invocation };
        } catch (error) {
            if (params.signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
            return parseActionExecuteFailure(error) ?? failure('requester_account_material_unavailable');
        }
        return null;
    };
    // The Agent of a start on somebody else's computer follows this person's Off and Ask choices, so they go along.
    // Choices that can't be read don't stop the start.
    const startBringsChoices = encryptedRestrictedSpawn && foreignGuest;
    if (!retainedSessionTranscript && !httpHeaderRevisions && (recipientTransport || selectedProviderConnection || encryptedReviewStart || startBringsChoices || (params.accountMode === 'plain' && pluginWork))) {
        // Also what this device could answer without that computer.
        const settled = await attachRequesterPolicy(recipientTransport !== undefined || startBringsChoices);
        if (settled && (settled.ok || !startBringsChoices || settled.errorCode !== 'requester_account_material_unavailable')) return settled;
    }

    const newBorrowedSession = startBringsChoices && !params.movesSession && !params.copiesSession
        && spawnInput && readSessionSpawnConfigurationSource(spawnInput) !== 'retained';
    if (startBringsChoices && spawnDefaults && params.invocation) {
        const poolAgents = newBorrowedSession && spawnDefaults.multiProviderPool
            ? readMultiProviderPoolAgentIdentitiesV1(spawnDefaults.multiProviderPool)
            : (newBorrowedSession && spawnInput?.agentTarget?.identity ? [spawnInput.agentTarget.identity] : []);
        const retainedSettings = params.movesSession?.agentAccountSettings ?? params.copiesSession?.agentAccountSettings;
        const preparedByAgentTargetKey = retainedSettings
            ? { [buildQualifiedPluginContributionKey(retainedSettings.agent)]: retainedSettings }
            : Object.fromEntries((await Promise.all(poolAgents.map(async agent => [
            buildQualifiedPluginContributionKey(agent),
            await prepareBorrowedAgentAccountSettings({
                scope: account.accountLifetime.scope, agent, defaults: spawnDefaults,
                nearer: params.agentAccountSettingsNearerLayers, mounted: params.mountedAgentAccountSettings,
            }),
        ] as const))).filter((entry): entry is readonly [string, NonNullable<typeof entry[1]>] => entry[1] !== undefined));
        const { nearerSettings: _requesterNearerSettings, ...transportDefaults } = spawnDefaults;
        account.assertCurrent();
        params.signal?.throwIfAborted();
        params = { ...params, invocation: { ...params.invocation, sessionCreationDefaults: {
            ...transportDefaults, context: projectBorrowedAgentAccountSettingsContext(spawnDefaults.context),
            ...(newBorrowedSession || retainedSettings ? { agentAccountSettingsByAgentTargetKey: preparedByAgentTargetKey } : {}),
        } } };
    }

    if (selectedProviderConnection) {
        account.assertCurrent();
        params.signal?.throwIfAborted();
        if (!params.invocation?.requesterPolicy) return failure('admission_unavailable');
        params = { ...params, invocation: { ...params.invocation, selectedProviderConnection } };
    }

    const readsEncryptedTranscript = retainedTranscriptSessionId !== undefined && params.accountMode === 'e2ee';
    const retainedSessionKey = readsEncryptedTranscript
        ? await readRetainedSessionTranscriptKey(account, retainedTranscriptSessionId, params.signal) : null;
    if (readsEncryptedTranscript && !retainedSessionKey) return failure('content_unavailable');
    const material = retainedSessionKey ? { type: 'dataKey' as const, machineKey: retainedSessionKey }
        : codecMaterial ?? transportMaterial ?? accountCrypto?.material;
    try {
    if (sealedParticipantLaunch && !material) return failure('discussion_participant_launch_unavailable');
    if (custody && !codecMaterial && !plainDeploymentRead && (custody.accountMode === 'e2ee') !== Boolean(material)) return failure('content_unavailable');
    const presentWorkflowCopy = binding.actionId === WORKFLOW_RUN_START_ACTION_ID_V1 && custody?.accessClass === 'full'
        && account.credentialAuthorityKind === 'account' && !params.workflowPlacement && !params.startsWithoutSignIn
        && (params.requesterContext?.authority ?? params.authority ?? params.invocation?.authority) === 'present_user'
        && (params.requesterContext?.actionCaller ?? params.invocation?.caller)?.kind === 'host'
        && (params.requesterContext?.surface ?? params.invocation?.surface) === 'ui'
        && !params.requesterContext?.externalActionExecutionAuthorization && !params.requesterContext?.externalActionCredential
        && !params.requesterContext?.rpcSessionAuthorization && !params.invocation?.reviewedParent
        && !params.invocation?.actionRequestAttributionV1;
    const copyScope = (binding.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && foreignGuest && custody?.accessClass !== undefined
        || presentWorkflowCopy)
        && params.authority !== 'account_automation' && !params.movesSession && !params.copiesSession
        && !params.reviewedChild && !params.managedContinuation && !params.pluginInvocation
        ? readStartCopySourceV1(binding.actionId, input, binding.requestId, binding.target) : null;
    const sourceMachineId = copyScope && (!presentWorkflowCopy || copyScope.target.serverId === binding.serverIdentityId)
        && resolveWorkspaceSyncExecutionMachineIdV1(copyScope.source);
    const copySource = sourceMachineId ? await readPublishedMachineAtHome(account, sourceMachineId, params.signal) : undefined;
    const copyTarget = copySource && receivingMachineId && custody?.accessClass === 'full'
        ? await readPublishedMachineAtHome(account, receivingMachineId, params.signal) : undefined;
    // 0.2 publishes no operation capabilities and cannot carry or open the sealed copy. A Restricted computer is never 0.2.
    const sessionStartCopy = copyScope && (custody?.accessClass === 'restricted' || copyTarget?.operationProtocolCapabilities)
        && copySource?.operationProtocolCapabilities && !copySource.managedMachineRef
        && copySource.access?.role === 'manage' && copySource.access.custodian.accountId === account.accountId
        ? copyScope : undefined;
    const publicOperands = { ...operands, ...(sessionSpawnAdmission ? { sessionSpawnAdmission } : {}),
        ...(params.pluginInvocation ? { pluginInvocation: params.pluginInvocation } : {}) };
    const sessionSpawnFirstInputCreationTag = spawnInput && account.credentialAuthorityKind === 'account'
        && params.authority !== 'account_automation' && !params.pluginInvocation && !params.managedContinuation && !presetAcquisition
        ? projectPresentSessionSpawnFirstInputCreationTagV1(input, binding.requestId) : undefined;
    // Under the Account key only: a guest's or a controller's one-request key keeps the content in its own box.
    const invocationContent = params.invocation && !scopedScriptWorkspace && !codecMaterial && !transportMaterial
        ? splitExternalActionInvocationContentV1(params.invocation).content : undefined;
    let runManagedDefaults: Awaited<ReturnType<typeof import('@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1').loadScopedRunManagedDefaultsV1>> | undefined;
    if (scopedDetachedRunCandidate && binding.actionId === EXECUTION_RUN_START_ACTION_ID_V1) {
        const { loadScopedRunManagedDefaultsV1, SCOPED_RUN_DEFAULTS_UNAVAILABLE } =
            await import('@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1');
        try {
            const [{ createUiManagedSessionDefaultsContextLoader }, { projectAccountManagedSessionDefaults }] = await Promise.all([
                import('@/sync/api/projects/projectSessionDefaultsActions'), import('@/sync/ops/teams/managedSessionDefaults'),
            ]);
            const { raw } = await readExternalActionRequesterSettingsSnapshot(account, params.signal);
            const settings = settingsParse(raw);
            const home = createHomeDomainActionExecutorForScope(account.accountLifetime.scope, undefined, undefined, account);
            runManagedDefaults = await loadScopedRunManagedDefaultsV1({
                projectContext: readRecord(requestedInput).projectContext, memberDefaults: projectAccountManagedSessionDefaults(settings, raw),
                creationMachineApprovalProfileId: receivingMachineId ? settings.actionsSettingsV1?.machineApprovalProfiles?.[receivingMachineId] : undefined,
            }, createUiManagedSessionDefaultsContextLoader(account, home, { signal: params.signal }));
            account.assertCurrent();
        } catch (error) {
            if (params.signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
            return parseActionExecuteFailure(error) ?? SCOPED_RUN_DEFAULTS_UNAVAILABLE;
        }
    }
    let sealed: ExternalActionRequestEnvelopeV2 | ReturnType<typeof ExternalActionRequestEnvelopeV1Schema.parse>;
    if (startBringsChoices || (foreignSessionSpawn && foreignGuest && restrictedStartValues)) {
        requesterRawSettings ??= await (helperSettingsSnapshot ?? readExternalActionRequesterSettingsSnapshot(account, params.signal))
            .then(({ raw }) => raw).catch(() => undefined);
        if (restrictedStartValues) restrictedStartValues = { ...restrictedStartValues,
            automaticUsageLimitWait: projectStoredAccountAutomaticUsageLimitWaitV1(requesterRawSettings),
        };
        if ((startBringsChoices || custody?.accountMode === 'plain') && requesterRawSettings) restrictedStartValues = { ...restrictedStartValues,
            codingPromptBehaviorV1: resolveCodingPromptBehaviorV1(requesterRawSettings),
        };
    }
    // A plain start carries the helper answer in its request, so it is settled before that request is signed.
    if (foreignSessionSpawn && !encryptedRestrictedSpawn && binding.target.kind === 'machine') {
        helperLoans = await readNamedHelperLoans(binding.serverIdentityId, binding.target.machineId);
    }
    let databaseFindingAlertsInactive = false;
    if (retainedRoot && !retainedSessionKey) sealed = retainedRoot.envelope;
    else if (resent && !retainedSessionKey
        && (resent.envelope.v === 2 ? material : !material && (retainedRunStart || binding.actionId === REVIEW_START_ACTION_ID_V1))) {
        sealed = resent.envelope;
    }
    else if (retainedRunStart) return failure('admission_unavailable');
    else if (material) {
        try {
            let serviceDatabaseFinding = params.serviceDatabaseFinding;
            if (isServiceDatabaseFindingStartActionIdV1(runs.actionId) && params.accountMode === 'e2ee' && foreignGuest
                && recipientTransport && custody) {
                try {
                    const direct = runs.actionId === LOCAL_SERVICE_START_ACTION_ID_V1 && !params.approvedAction
                        ? DaemonLocalServiceLauncherStartRequestV1Schema.safeParse(runs.input) : undefined;
                    const request = direct?.success ? direct.data : undefined;
                    const candidate = request?.declaration && request.machineId === receivingMachineId
                        ? request : undefined;
                    const launcher = await import('@/sync/ops/actions/readLocalServiceStartApproval');
                    const nativeReview = params.nativeServiceStartApproval ?? (candidate?.sessionId
                        ? await launcher.readLocalServiceStartApproval(account, candidate, params.invocation?.surface ?? 'ui', params.signal)
                        : undefined);
                    let source;
                    if (nativeReview && !('ok' in nativeReview) && nativeReview.request.declaration
                        && nativeReview.target.machineId === receivingMachineId) {
                        source = { workspace: nativeReview.target, projectKey: nativeReview.setup.project.projectId,
                            members: nativeReview.databaseMembers ?? [], targetId: nativeReview.request.targetId };
                    } else if (!nativeReview && candidate?.workspace && !candidate.sessionId) {
                        const workspace = candidate.workspace;
                        const folder = params.invocation?.requesterPolicy?.projectRows?.workspaceRefs.find(ref =>
                            ref.id === workspace.workspaceId && ref.machineId === receivingMachineId
                            && ref.serverId === binding.serverIdentityId);
                        const members = folder && await launcher.readLocalServiceDatabaseFindingMembers(account, candidate, params.signal);
                        if (folder && members) source = { workspace, projectKey: projectWorkspaceRefV1(folder).projectKey, members, targetId: candidate.targetId };
                    }
                    if (candidate && !source) databaseFindingAlertsInactive = true;
                    let targets: DatabaseWorktreeTargetV1[] = [];
                    if (source) {
                        const { workspace, projectKey, members, targetId } = source;
                        targets = members.map(variable => ({ kind: 'worktree', accountId: account.accountId,
                            installationId: custody.installationId, projectKey, workspace: { ...workspace, serverId: binding.serverIdentityId },
                            source: { kind: 'service', serviceId: targetId, variable },
                        }));
                    } else if (!nativeReview && runs.actionId === LOCAL_SERVICE_RESTART_MANAGED_ACTION_ID_V1) {
                        const restart = LocalServiceActionRequestV1Schema.parse(runs.input).target;
                        if (restart.kind === 'managed_service' && restart.machineId === receivingMachineId) {
                            const { createUiProjectAccountRowsClient } = await import('./projects/projectAccountRowsClient');
                            const { readRunningServiceDatabaseFinding } = await import('./automations/readRunningServiceDatabaseFinding');
                            const rows = await createUiProjectAccountRowsClient(account).read(params.signal);
                            const ref = rows.workspaceRefs.find(ref => ref.id === (restart.workspaceId ?? restart.declaration?.workspaceRefId)
                                && ref.machineId === receivingMachineId && ref.serverId === account.serverIdentityId);
                            const running = ref && await readRunningServiceDatabaseFinding(account, ref, custody.installationId, params.signal);
                            const service = running?.find(entry => entry.managedServiceId === restart.managedServiceId);
                            if (service) targets = service.members;
                            else databaseFindingAlertsInactive = true;
                        }
                    }
                    if (targets.length) {
                        serviceDatabaseFinding = await (await import('./automations/readServiceDatabaseFindingStart'))
                            .readServiceDatabaseFindingStart(account, targets, params.signal);
                    }
                } catch (error) {
                    account.assertCurrent();
                    params.signal?.throwIfAborted();
                    if (isActionAccountScopeChangedError(error)) throw error;
                    databaseFindingAlertsInactive = true;
                }
            }
            sealed = sealExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                binding: invocationBinding, material, ...(sessionStartCopy ? { sessionStartCopy: true as const } : {}), writePolicy: accountCrypto?.writePolicy ?? 'invocation', randomBytes: getRandomBytes, input,
                ...publicOperands, ...(sessionSpawnFirstInputCreationTag ? { sessionSpawnFirstInputCreationTag } : {}),
                ...(invocationContent ? { invocationContent } : {}),
                ...(sealedParticipantLaunch ? { reservedDiscussionParticipantLaunch: sealedParticipantLaunch } : {}),
                ...(serviceDatabaseFinding ? { serviceDatabaseFinding } : {}) });
        } catch (error) {
            if (error instanceof AccountScopedContentRootRequiredError) return failure(error.code);
            throw error;
        }
    } else sealed = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: binding.requestId, target: binding.target, input, ...publicOperands,
        ...(restrictedWorkflowCandidate && custody?.accountMode === 'plain' && params.invocation?.defaultSessionId
            ? { workflowRunOriginSessionId: params.invocation.defaultSessionId } : {}),
        ...(sessionStartCopy ? { workspaceSyncAdmission: projectSessionStartCopyAdmissionInputV1(binding.actionId, input, binding.requestId, binding.target)! } : {}),
        ...(!encryptedRestrictedSpawn && (restrictedStartValues || helperLoans) ? { startValues: { ...restrictedStartValues,
            ...(helperLoans ? { ...helperLoans.startValues, accountMode: 'plain' as const } : {}) } } : {}),
        ...(custody?.accountMode === 'plain' && (runManagedDefaults ?? plainWorkflowSignIns?.managedDefaults)
            ? { runManagedDefaults: runManagedDefaults ?? plainWorkflowSignIns?.managedDefaults } : {}),
        ...plainWorkflowMaterial,
        ...(plainDetachedProviderSignIns ? { workflowRunProviderSignIns: plainGuestBackgroundStart
            ? { providers: plainDetachedProviderSignIns.providers } : plainDetachedProviderSignIns } : {}),
        ...(restrictedWorkflowSources?.length ? { workflowRunSources: restrictedWorkflowSources } : {}) });
    const keepStartPools = foreignRunStart || borrowedReviewModel || Boolean(roundStart);
    if (params.sentRequest && !retainedRoot && !resent
        && (sealed.v === 2 || keepStartPools || binding.actionId === REVIEW_START_ACTION_ID_V1)) {
        const requestKey = codecMaterial ?? transportMaterial;
        params.sentRequest.sent = { binding, input, envelope: sealed, ...(requestKey ? { requestKey } : {}),
            ...(keepStartPools ? { runStartPools: { groups: startPools.groups, defaultsByAgentTargetKey: preparedRunDefaults } } : {}) };
    }
    const rootHandoff = params.movesSession?.handoff?.authorization.binding.handoffAdmission;
    const handoffAdmission = rootHandoff?.recap
        ? { recap: true as const, sessionId: rootHandoff.sessionId, sourceMachineId: rootHandoff.sourceMachineId,
            targetMachineId: rootHandoff.targetMachineId }
        : params.handoffAdmission;
    const envelope = { ...sealed, ...(handoffAdmission ? { handoffAdmission } : {}),
        ...(telemetryRead && sealed.v === 2 ? { telemetryCollectorCodec: true as const } : {}) };
    let request: unknown = envelope;
    let recapAuthorization: ExternalActionExecutionAuthorizationV1 | undefined;
    if (custody || telemetryRead || deploymentReadCarrier) {
        if (!receivingMachineId || !('authentication' in binding)) return failure('admission_unavailable');
        // The confirmed disclosure binds the exact Run relayed here (GUARDS 16:09); the Home checks it against admission.
        const workflowRequesterDisclosure = params.workflowRequesterDisclosure ?? (restrictedWorkflowCandidate
            ? { custodianAccountId: custody!.custodian.accountId, effectiveAccessClass: 'restricted' as const }
            : undefined);
        const confirmedRun = workflowRequesterDisclosure && binding.actionId === WORKFLOW_RUN_START_ACTION_ID_V1
            ? WorkflowRunStartRequestV1Schema.safeParse(input) : undefined;
        if (confirmedRun && !confirmedRun.success) return failure('invalid_parameters');
        const invocation = params.invocation;
        const confirmation = invocation?.presentUserConfirmation;
        const combinedRun = foreignGuest && custody.accountMode === 'e2ee' && custody.accessClass === 'full'
            && invocation?.surface === 'ui' && invocation.authority === 'present_user' && invocation.caller.kind === 'host'
            && !invocation.reviewedParent && !params.reviewedChild && !params.managedContinuation
            && confirmation?.actionId === binding.actionId && confirmation.requestId === binding.requestId
            && confirmation.accountId === binding.accountId && confirmation.serverId === binding.serverIdentityId
            ? readWorkflowStartRunIdV1(binding) : undefined;
        const confirmedInput = confirmedRun?.success || combinedRun
            ? projectWorkflowRequesterConfirmationInputV1(binding, input) : undefined;
        const requesterDisclosure = confirmedRun?.success ? workflowRequesterDisclosure
            : combinedRun && confirmedInput?.inputDigest === confirmation?.inputDigest
                ? { custodianAccountId: custody!.custodian.accountId, effectiveAccessClass: 'full' as const }
                : undefined;
        const confirmedWorkflow = confirmedRun?.success ? confirmedRun.data
            : requesterDisclosure && combinedRun && binding.actionId === WORKFLOW_RUN_START_ACTION_ID_V1
                ? WorkflowRunStartRequestV1Schema.safeParse(input).data : undefined;
        const runDiscussionId = restrictedWorkflowCandidate && foreignGuest && confirmedRun?.success
            ? confirmedRun.data.origin?.discussion.discussionId ?? restrictedReplay?.discussionId : undefined;
        const startRuns = restrictedWorkflowCandidate && foreignGuest && custody?.accountMode === 'e2ee' && confirmedRun?.success
            ? readWorkflowStartRunsV1(confirmedRun.data) : undefined;
        const continuesReview = restrictedWorkflowCandidate && confirmedRun?.success
            && readWorkflowFullReplayRequestV1(confirmedRun.data.source)?.intent === 'another_round';
        const startReviewId = startRuns?.reviewId ?? (continuesReview ? reviewDiscussionId : undefined);
        const readWorkflowStartLaunchSetup = async (
            sources: { request: WorkflowRunStartRequestV1; savedSources: NonNullable<typeof restrictedWorkflowSources> },
            replaySource: typeof restrictedReplay,
            machineId: string, installationId: string | undefined, contentRoot: Uint8Array | undefined, restricted: boolean,
        ) => {
            const replay = readWorkflowFullReplayRequestV1(sources.request.source);
            const replacement = replaySource?.replacementReview;
            const originalChoices = replay && !replacement && replaySource?.startChoicesReceipt && contentRoot && installationId
                ? openRunStartChoicesReceiptV1(contentRoot, { ...binding, installationId, runId: replay.runId }, replaySource.startChoicesReceipt)
                : null;
            const { selectedLaunches, reuseOriginalChoices, originalReview, jobPresetId } = readWorkflowStartLaunchChoicesV1({
                ...sources, replay: replaySource, originalChoices, reviewId: reviewDiscussionId ?? undefined, restricted,
            });
            const sessionId = params.invocation?.defaultSessionId;
            const originSelection = (!replay || replay.steps) && sessionId
                ? await readWorkflowOriginSelection(account, sessionId, machineId, params.signal) : undefined;
            const inheritedLaunches = originSelection?.profileId && !selectedLaunches.some(({ selector }) => selector.profileId === originSelection.profileId)
                ? [{ selector: { profileId: originSelection.profileId }, sources: undefined, allowMissingProfile: false }] : [];
            return { originSelection, selectedLaunches, inheritedLaunches, reuseOriginalChoices, originalReview, jobPresetId };
        };
        const readWorkflowStartSignInNeeds = async (
            sources: Parameters<typeof readWorkflowReplaySignInChoicesV1>[0],
            replaySource: typeof restrictedReplay,
            selectedProfiles: readonly RestrictedStartLaunchProfileV1[],
            originSelection: Awaited<ReturnType<typeof readWorkflowOriginSelection>>,
        ) => {
            const choices = { ...readWorkflowReplaySignInChoicesV1(sources, replaySource), launchProfiles: selectedProfiles, originSelection };
            const { roleIds } = readWorkflowRunSignInNeedsV1(choices);
            const roles = await readUiRequesterRoles(account, params.signal,
                reviewDiscussionId ? new Set([...roleIds, 'reviewer']) : roleIds);
            // Unchanged built-ins normally have no row. Name only the ones the asking Session chose.
            if (roles.changes.status === 'ready') for (const id of originSelection?.roleIds ?? []) {
                if (Object.hasOwn(BUILT_IN_ROLES_V1, id) && !roles.leftOut.some(entry => entry.roleId === id)) {
                    roles.changes.overrides[id] ??= { roleId: id };
                }
            }
            const needs = readWorkflowRunSignInNeedsV1({ ...choices, roles });
            return { roles, needs };
        };
        let restrictedLaunchSetup: Awaited<ReturnType<typeof readWorkflowStartLaunchSetup>> | undefined;
        let restrictedSignInInput: Awaited<ReturnType<typeof readWorkflowStartSignInNeeds>> | undefined;
        let restrictedLaunchCache: Map<string, ReturnType<typeof readForeignRunLaunchProfile>> | undefined;
        if (restrictedWorkflowRequest?.success && custody?.accountMode === 'e2ee') {
            try {
                const sources = { request: restrictedWorkflowRequest.data, savedSources: restrictedWorkflowSources ?? [] };
                restrictedLaunchSetup = await readWorkflowStartLaunchSetup(sources, restrictedReplay,
                    receivingMachineId, custody.installationId, restrictedReplayContentRoot, true);
                const { selectedLaunches, inheritedLaunches, originSelection } = restrictedLaunchSetup;
                restrictedLaunchCache = new Map();
                for (const { selector } of [...selectedLaunches, ...inheritedLaunches]) {
                    if (selector.profileId && !restrictedLaunchCache.has(selector.profileId)) {
                        restrictedLaunchCache.set(selector.profileId, readForeignRunLaunchProfile(account, selector.profileId, params.signal));
                    }
                }
                const profiles = (await Promise.all(restrictedLaunchCache.values())).flatMap(({ profile }) =>
                    profile.ok && profile.launchProfile ? [profile.launchProfile] : []);
                restrictedSignInInput = await readWorkflowStartSignInNeeds(sources, restrictedReplay, profiles, originSelection);
                const { needs } = restrictedSignInInput;
                const { readGuestWorkflowDirectModelsV1, readWorkflowLentBrokeredModelsV1 } = await import('@happier-dev/protocol/workflows/workflowRunSignInsV1');
                const directModels = foreignGuest ? readGuestWorkflowDirectModelsV1(needs.poolModelChoices) : [];
                lentTeamModels = [...readWorkflowLentBrokeredModelsV1(needs.poolModelChoices), ...directModels];
            } catch (error) {
                if (params.signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
                return parseActionExecuteFailure(error) ?? failure('requester_account_material_unavailable');
            }
        }
        const mintRequest = ExternalActionExecutionAuthorizationRequestV1Schema.parse({ v: 1,
            machineId: receivingMachineId, envelope,
            ...(attachedReviewTurn?.kind === 'new_round' || plainRestrictedNewRound || binding.actionId === REVIEW_NEW_ROUND_ACTION_ID_V1 && reviewRun?.kind === 'new_round'
                && custody?.accessClass === 'full' && reviewDiscussionId && readRecord(readRecord(input).target).kind === 'detached'
                ? { reviewNewRoundId: reviewDiscussionId } : {}),
            ...(confirmedInput && requesterDisclosure ? { workflowRequesterConfirmation: {
                ...confirmedInput, requesterDisclosure,
                ...(restrictedWorkflowStepActionIds ? { stepActionIds: [...restrictedWorkflowStepActionIds] } : {}),
                ...(runDiscussionId !== undefined ? { discussionId: runDiscussionId } : {}),
                ...(startRuns?.sourceRunId !== undefined ? { sourceRunId: startRuns.sourceRunId } : {}),
                ...(startReviewId !== undefined ? { reviewId: startReviewId } : {}),
                ...(lentTeamModels.length ? { lentTeamModels } : {}),
            } } : {}),
            ...(params.deploymentReview ? { deploymentReview: params.deploymentReview } : {}),
            ...(runTeamSelection ? { requesterRunTeamCredential: runTeamSelection } : {}),
            ...(runTeamModel ? { requesterRunTeamModel: runTeamModel } : {}),
            ...(encryptedRestrictedSpawn ? { restrictedSpawnBeforeActionSelection: params.restrictedSpawnBeforeActionSelection } : {}),
            ...(chosenBirthLead ? { requesterSessionBirthLead: { sessionId: chosenBirthLead.sessionId,
                ...(params.restrictedStartWorkDepth === undefined ? {} : { workDepth: params.restrictedStartWorkDepth }),
            } } : {}),
            ...(params.movesSession ? { movesSessionId: params.movesSession.sessionId } : {}),
            ...(params.movesSession?.handoff ? { handoffContinuation: params.movesSession.handoff } : {}),
            ...(params.startsWithoutSignIn || plainRecapMove || plainScopedReview ? { startsWithoutSignIn: true as const } : {}),
            ...(params.managedContinuation ? { managedContinuation: params.managedContinuation } : {}) });
        // Runs beside the Home's admission, so an own computer waits for no extra round trip.
        // For session.message.send, verify installationKeySelfBindingV1 from the authorization
        // answer first and fall back once to read-batch if missing or mismatched.
        const deferOwnSignInPinToAuthorization = binding.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1
            && admitted?.machine === undefined
            && (readActiveContentRoot(account) !== undefined
                || (accountCrypto?.kind === 'account_owner' && accountCrypto.material.contentRoot !== undefined));
        const ownSignInPin = custody && !foreignGuest && !restrictedWorkflowCandidate && params.invocation && custody.accountMode === 'e2ee' && !codecMaterial && !deploymentReadCarrier && !deferOwnSignInPinToAuthorization
            ? settleRead(readOwnSignInExecutorKeyPin(account, receivingMachineId, params.signal, admitted?.machine, params.freshAccountAuthority?.identity, params.freshAccountAuthority?.settled)) : undefined;
        const signStart = () => account.request(bindExternalActionExecutionAuthorizationHttpPathV1(binding.actionId), {
            method: 'POST', headers, body: JSON.stringify(mintRequest),
            ...(params.signal ? { signal: params.signal } : {}),
        }, { includeAuth: true, retry: 'none', requestOrigin: ACTION_MINT_ORIGIN, requestTraceId: binding.requestId });
        const mint = await signStart();
        let minted: unknown;
        try { minted = await mint.json(); } catch { return failure('admission_unavailable'); }
        account.assertCurrent();
        if (!mint.ok) {
            const upgrade = readMintUpgradeRefusal(mint.status, minted);
            if (upgrade) return upgrade;
            const refusal = ExternalActionHttpErrorSchema.safeParse(minted);
            if (!refusal.success || 'requestId' in refusal.data && refusal.data.requestId !== undefined
                && refusal.data.requestId !== envelope.requestId) return failure('admission_unavailable');
            const projected = projectExternalActionHttpFailureV1(refusal.data);
            if (mint.status === 403 && projected.errorCode === 'credential_scope_denied'
                && (!projected.failureCause || projected.failureCause.errorCode === MACHINE_MANAGE_REQUIRED)
                && binding.actionId === ACTION_INVOKE_ACTION_ID_V1
                && binding.target.kind === 'machine' && binding.target.machineId === receivingMachineId) {
                const action = ActionInvokeInputSchema.safeParse(input);
                const machineAccess = action.success && readContributedActionMachineAccess(action.data.action, admitted?.machine, account.accountId);
                if (typeof machineAccess === 'object') {
                    return { ...projected, errorCode: machineAccess.code, error: machineAccess.message, effectAttempted: false,
                        failureCause: machineAccess.failureCause && { ...machineAccess.failureCause, httpStatus: mint.status } };
                }
            }
            if (params.deploymentReview && projected.errorCode === 'credential_scope_denied'
                && readRecord(projected.details).deploymentReview === 'stale') {
                return { ...failure('approval_stale'), effectAttempted: false };
            }
            // The Home already refused the receiving computer. Name it as the Copy once source
            // only when the reviewed placement names that exact same computer on this Home.
            if (params.workflowPlacement && projected.requestId === envelope.requestId
                && refusal.data.error === 'invalid_request' && 'diagnostic' in refusal.data
                && refusal.data.diagnostic?.reason === 'machine_offline') {
                const source = readSessionProjectFilesCopySourceOperandV1({
                    placement: params.workflowPlacement.workflowPreparation.project.sessionPlacement,
                })?.input;
                if (source?.serverId === binding.serverIdentityId && source.machineId === receivingMachineId) {
                    return { ...projected, effectAttempted: false, details: {
                        code: 'target_unavailable', reason: 'workspace_unavailable', errorCode: WORKFLOW_PROJECT_FILES_COPY_SOURCE_OFFLINE_V1,
                    } };
                }
            }
            return nameOfflineActionMachine(account, receivingMachineId, { ...projected, effectAttempted: false });
        }
        let authorization = ExternalActionExecutionAuthorizationAnswerV1Schema.safeParse(minted);
        if (!authorization.success) return projectInvalidExecutionAuthorization(authorization.error);
        let root = authorization.data.binding;
        const signedForeign = root.custodianAccountId !== root.accountId;
        const restrictedWorkflow = isRestrictedWorkflowStartBindingV1(root);
        if (restrictedWorkflow !== restrictedWorkflowCandidate || restrictedWorkflow && root.accountEncryptionMode === 'plain'
            && !sameStrictJsonValue(root.workflowRequesterConfirmation, mintRequest.workflowRequesterConfirmation)) {
            return failure('admission_unavailable');
        }
        const encryptedRestrictedWorkflow = restrictedWorkflow && root.accountEncryptionMode === 'e2ee';
        const sharedCopySource = custody?.accountMode === 'e2ee' && projectOpen?.kind === 'copy_once'
            && root.workspaceSyncAdmission && root.workspaceSyncAdmission.source.custodianAccountId !== root.accountId;
        if (root.accountId !== account.accountId || root.serverIdentityId !== account.serverIdentityId
            || (deploymentReadCarrier && !retainedRoot && accountCrypto?.kind === 'account_owner'
                && accountCrypto.writePolicy.writeRule === 'current' && signedForeign)
            || root.machineId !== receivingMachineId
            || (buildLogInstallationId !== undefined && root.installationId !== buildLogInstallationId)
            || (telemetryRead ? !root.telemetryCollectorCodec || ('telemetryCollector' in telemetryRead && !root.deploymentTelemetryRead)
                || !sameStrictJsonValue(root.deploymentReadAdmission, telemetryRead)
                : backupHistoryCarrier ? root.deploymentBackupHistoryAudience === undefined
                    || !sameStrictJsonValue(root.deploymentNativeAdmission, backupHistoryCarrier)
                : deploymentReadScope ? !sameStrictJsonValue(root.deploymentReadAdmission, deploymentReadScope)
                : !custody || root.installationId !== custody.installationId || root.custodianAccountId !== custody.custodian.accountId)
            || root.accountEncryptionMode !== (params.telemetryCollector?.accountMode ?? params.deploymentReadCarrier?.accountMode ?? custody?.accountMode)
            || !('authentication' in root)
            || root.authentication.tokenEpoch !== binding.authentication.tokenEpoch
            || !isExternalActionAuthorizationBoundToEnvelope(root, { actionId: binding.actionId,
                machineId: mintRequest.machineId, envelope: mintRequest.envelope })) return failure('admission_unavailable');
        const scopedDetachedRun = isScopedDetachedRunBindingV1(root);
        if (scopedDetachedRun !== scopedDetachedRunCandidate
            || plainRestrictedNewRound && root.reviewNewRound?.reviewId !== reviewDiscussionId) return failure('admission_unavailable');
        const encryptedScopedRun = scopedDetachedRun && root.accountEncryptionMode === 'e2ee';
        const encryptedComparisonWorkflow = foreignGuest && root.accountEncryptionMode === 'e2ee'
            && requiresWorkflowRunBirthV1(root)
            && root.actionId === REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1;
        if (transportMaterial && !plainDeploymentRead && !signedForeign && !encryptedRestrictedWorkflow
            && !isRestrictedDeploymentCarrierCodecV1(root)) {
            const credentialRefusal = backupHistoryCarrier && readRestrictedRequesterAccountRefusalV1(root, 'account_credentials');
            return credentialRefusal || failure('admission_unavailable');
        }
        const runInput = readRecord(requestedInput);
        const scopedResumeId = root.restrictedRunResume === true ? readDetachedExecutionRunResumeIdV1(binding.actionId, runInput) : undefined;
        const scopedRunResume = scopedResumeId !== undefined;
        if (params.scopedRunContinuationSelection && binding.actionId === EXECUTION_RUN_ENSURE_ACTION_ID_V1
            && !scopedRunResume) return failure('admission_unavailable');
        if (scopedRunResume && !params.scopedRunContinuationSelection) return failure('requester_account_material_unavailable');
        const resumeRunId = binding.actionId === EXECUTION_RUN_SEND_ACTION_ID_V1 && runInput.resume === true
            && typeof runInput.runId === 'string' ? runInput.runId : undefined;
        const resumeReceipt = scopedResumeId ? params.scopedRunContinuationSelection?.startChoicesReceipt
            : resumeRunId ? params.runResumeReceipt : undefined;
        const writeRefusal = readRestrictedDeploymentDatabaseWriteRefusalV1(root);
        if (writeRefusal) return { ...writeRefusal, effectAttempted: false };
        if (Boolean(root.restrictedSessionSpawnCodec) !== encryptedRestrictedSpawn
            || root.movesSession?.sessionId !== params.movesSession?.sessionId
            || root.movesSession?.recapHandoff !== params.movesSession?.handoff?.authorization.binding.requestEnvelopeDigest
            || params.movesSession?.handoff && root.sealsRequesterSignIn
            || (plainRecapMove || plainScopedReview) && root.restrictedTarget !== true
            || Boolean(root.restrictedReviewStartCodec) !== (encryptedReviewStart || attachedReviewTurn !== null)
            || (reviewRun !== null && reviewRun.kind !== 'follow_up' && !encryptedComparisonWorkflow && !attachedReviewTurn || !scopedDetachedRun && (resumeReceipt
                || foreignGuest && custody.accountMode === 'e2ee' && isAttachedExecutionRunStartV1(binding.actionId, input)))
                && !startsEncryptedForeignRunV1(root)
            || encryptedRestrictedSpawn && !sameStrictJsonValue(root.restrictedSpawnBeforeActionSelection, params.restrictedSpawnBeforeActionSelection)) {
            return failure('admission_unavailable');
        }
        if (!sameStrictJsonValue(root.requesterRunTeamCredential?.selection ?? null, runTeamSelection)
            || !sameStrictJsonValue(root.requesterRunTeamModel?.selection, runTeamModel)) return failure('admission_unavailable');
        const move = root.movesSession;
        const priorMove = move?.fromMachineId === root.machineId ? move : undefined;
        if (move && !priorMove && params.movesSession) {
            if (move.fromMachineId !== params.movesSession.sourceMachineId) {
                return { ...failure('target_unavailable'), effectAttempted: false };
            }
            const leftAtSeq = await params.movesSession.leave();
            if (typeof leftAtSeq !== 'number') return leftAtSeq;
            if (leftAtSeq > move.atSeq) {
                if (params.movesSession.handoff) return { ...failure('admission_unavailable'), effectAttempted: false };
                // An answer written during Stop belongs to the source's recap, before this Machine starts.
                const signedAfterStop = await signStart();
                const body: unknown = await signedAfterStop.json().catch(() => null);
                account.assertCurrent();
                if (!signedAfterStop.ok) {
                    const upgrade = readMintUpgradeRefusal(signedAfterStop.status, body);
                    if (upgrade) return upgrade;
                    const refusal = ExternalActionHttpErrorSchema.safeParse(body);
                    return refusal.success ? { ...projectExternalActionHttpFailureV1(refusal.data), effectAttempted: false }
                        : failure('admission_unavailable');
                }
                const refreshed = ExternalActionExecutionAuthorizationAnswerV1Schema.safeParse(body);
                if (!refreshed.success) return projectInvalidExecutionAuthorization(refreshed.error);
                const from = refreshed.data.binding.movesSession;
                if (!from || from.atSeq < leftAtSeq
                    || !sameStrictJsonValue({ ...refreshed.data.binding, movesSession: { ...from, atSeq: move.atSeq } }, root)
                    || !sameStrictJsonValue(refreshed.data.installationRecipient, authorization.data.installationRecipient)) {
                    return failure('admission_unavailable');
                }
                authorization = refreshed;
                root = refreshed.data.binding;
            }
        }
        const { installationRecipient, ...signedAuthorization } = authorization.data;
        let restrictedReviewBirth: Parameters<typeof sealManagedControllerActionCodecV1>[0]['restrictedReviewBirth'];
        let reviewRunner: Pick<Parameters<typeof sealManagedControllerActionCodecV1>[0], 'reviewRoles' | 'runSignIns'> | undefined;
        let roundRoles: Parameters<typeof sealExternalActionRequesterAccountContextV1>[0]['reviewRoles'];
        const readReviewerRoles = async () => {
            const roles = await readUiRequesterRoles(account, params.signal, 'reviewer');
            const refusal = readRequesterReviewerRoleRefusalV1(roles);
            if (refusal) throw createActionExecuteFailureError(refusal);
            return roles;
        };
        let workflowRunBirth: Parameters<typeof sealExternalActionRequesterAccountContextV1>[0]['workflowRunBirth'];
        let restrictedWorkflowBirth: Parameters<typeof sealManagedControllerActionCodecV1>[0]['restrictedWorkflowBirth'];
        let workflowReplaySourceKey: Parameters<typeof sealExternalActionRequesterAccountContextV1>[0]['workflowReplaySourceKey'];
        let reviewRunKey: Parameters<typeof sealExternalActionRequesterAccountContextV1>[0]['reviewRunKey'];
        let workflowRunSources: Awaited<ReturnType<typeof readWorkflowRunSavedSourcesV1>> | undefined;
        let runSignIns: Parameters<typeof sealExternalActionRequesterAccountContextV1>[0]['runSignIns'];
        let openedRunModel: RunTeamModelV1 | undefined;
        const openedWorkflowModels: RunTeamModelV1[] = [];
        const workflowDirectModels = lentTeamModels.filter(model => model.deliveryMode === 'direct');
        if (runTeamSelection || runTeamModel || workflowDirectModels.length) {
            if (root.restrictedTarget && !restrictedWorkflow || signedAuthorization.managedFiniteWake) return failure('admission_unavailable');
            const teamMaterial = createUiTeamDirectMaterialClient({ request: account.request, accountMode: root.accountEncryptionMode,
                readOwnerMaterial: async () => (await resolveActionAccountOwnerCrypto(
                    account, params.signal, 'fresh-authority', undefined, { includeContentRoot: true })).material });
            const openForRun = async (teamId: string | null, use: RequesterRunTeamCredentialSelectionV1['use']
                | { resourceId: string; slot: { kind: 'provider_model' } }) => {
                const opened = await teamMaterial.open({ teamId, ...use,
                    consumer: { kind: 'execution_run', executionRunId: deriveExecutionRunIdFromActionRequestId(root.requestId),
                        workerMachineId: root.machineId },
                    requesterRunStart: { token: signedAuthorization.token, installationId: root.installationId },
                    ...(params.signal ? { signal: params.signal } : {}) });
                account.assertCurrent();
                if (opened.ok) return opened;
                if (!('operationError' in opened)) return failure(teamCredentialRefusalCodeV1(opened.reason));
                const refusal = failure(opened.operationError.error);
                const teamCredential = projectTeamDirectMaterialReconnectDenialV1(use.resourceId, opened.operationError);
                return teamCredential ? { ...refusal, details: { teamCredential } } : refusal;
            };
            if (runTeamSelection) {
                const opened = await openForRun(runTeamSelection.teamId, runTeamSelection.use);
                if (!opened.ok) return opened;
                runSignIns = { defaultsByAgentTargetKey: {}, accounts: [], teamConnectedAccount: { selection: runTeamSelection, payload: opened.payload } };
            }
            if (runTeamModel) {
                const opened = await openForRun(runTeamModel.teamId, { resourceId: runTeamModel.resourceId, slot: { kind: 'provider_model' } });
                if (!opened.ok) return opened;
                const directAdmission = opened.admittedResource?.directAdmission;
                openedRunModel = { selection: runTeamModel, payload: opened.payload, ...(directAdmission ? { directAdmission } : {}) };
            }
            for (const selection of workflowDirectModels) {
                // Several models of one shared sign-in use the same key.
                let payload = openedWorkflowModels.find(opened => opened.selection.teamId === selection.teamId
                    && opened.selection.resourceId === selection.resourceId
                    && opened.selection.expectedResourceRevision === selection.expectedResourceRevision)?.payload;
                if (!payload) {
                    const opened = await openForRun(selection.teamId, { resourceId: selection.resourceId, slot: { kind: 'provider_model' } });
                    if (!opened.ok) return opened;
                    payload = opened.payload;
                }
                openedWorkflowModels.push({ selection, payload });
            }
            if (plainWorkflowSignIns && openedWorkflowModels.length) plainWorkflowSignIns = { ...plainWorkflowSignIns, teamModels: openedWorkflowModels };
        }
        let startRecipient: VerifiedInstallationRecipientV1 | undefined;
        const openReviewKey = async (id: string) => {
            // Only a comparison may carry the key of somebody else's Review that this person can edit.
            const discussion = encryptedComparisonWorkflow
                ? await account.openArtifactForCarriedAsk(id, params.signal, { allowSharedReview: true })
                : await account.openArtifactForCarriedAsk(id, params.signal);
            if (!discussion || !isReviewArtifactHeaderV1(discussion.artifact.rawHeader, id)) return null;
            const schema = encryptedComparisonWorkflow ? WorkflowRunReviewKeyV1Schema : ReviewRunKeyV1Schema;
            const key = schema.safeParse({ discussionId: id, reviewDataKey: encodeBase64(discussion.dataKey),
                dataEncryptionKey: discussion.dataEncryptionKey });
            if (!key.success || !encryptedComparisonWorkflow && !await (await account.resolveAccountEncryption(params.signal)).encryption?.decryptEncryptionKey(
                key.data.dataEncryptionKey, { dataKeyPurpose: 'review', workClass: 'interactive' })) return null;
            account.assertCurrent();
            return key.data;
        };
        // This device read its own Account mode; the signed start was already refused if the Home named another one.
        const encryptedForeignRun = foreignGuest && custody.accountMode === 'e2ee' && startsEncryptedForeignRunV1(root);
        const encryptedForeignWorkflow = foreignGuest && custody.accountMode === 'e2ee' && requiresWorkflowRunBirthV1(root);
        if (attachedReviewTurn || encryptedReviewStart || encryptedForeignWorkflow || encryptedRestrictedWorkflow || encryptedForeignRun || encryptedScopedRun) {
            if (params.executorKeyPin) return failure('admission_unavailable');
            if (!installationRecipient || (encryptedReviewStart || reviewRun) && signedAuthorization.managedFiniteWake) {
                return failure('admission_unavailable');
            }
            const checked = await checkRestrictedSpawnSessionRecipientV1({ binding: root, installation: installationRecipient });
            if (!checked.ok) return foreignGuest && installationRecipient.accessClass === 'full'
                ? projectGuestInstallationRefusalV1(checked.reason) : failure('admission_unavailable');
            startRecipient = await loadInstallationRecipientV1(checked.verified);
            const scopedRunStart = encryptedScopedRun && binding.actionId === EXECUTION_RUN_START_ACTION_ID_V1;
            if (scopedRunStart) {
                const settled = await attachRequesterPolicy(true);
                if (settled) return settled;
            }
            if (attachedReviewTurn && attachedReviewTurn.kind !== 'start') {
                if (!attachedReviewTurn.runId || !reviewDiscussionId || (attachedReviewTurn.kind === 'new_round'
                    ? root.reviewNewRound?.reviewId !== reviewDiscussionId : root.reviewNewRound !== undefined)) {
                    return failure('admission_unavailable');
                }
                try {
                    const contentRoot = await readRunStartChoicesContentRoot(account, params.signal);
                    const choice = contentRoot && readReviewRoundStartSelectionV1(contentRoot,
                        { ...root, runId: attachedReviewTurn.runId }, params.attachedReviewChoicesReceipt, undefined, reviewDiscussionId);
                    if (!choice) return failure('review_record_unavailable');
                    const key = await openReviewKey(reviewDiscussionId);
                    if (!key) return failure('review_record_unavailable');
                    reviewRunKey = key;
                    const { readBackgroundRunSignInsInContext } = await import('@/sync/ops/connectedAccounts/lendConnectedAccounts');
                    const signIns = await readBackgroundRunSignInsInContext(account, choice.input, root, params.signal, startPools.readPoolMember, {});
                    roundRoles = await readReviewerRoles();
                    runSignIns = { defaultsByAgentTargetKey: {}, accounts: [], ...signIns,
                        codingPromptBehaviorV1: await readRequesterCodingPromptBehavior(),
                        ...(attachedReviewTurn.kind === 'new_round' && contentRoot
                            ? { reviewChoicesReceipt: sealReviewRunnerChoiceV1(contentRoot, root, choice.reviewer, getRandomBytes, choice.start, reviewDiscussionId) }
                            : {}) };
                } catch (error) {
                    if (params.signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
                    return parseActionExecuteFailure(error) ?? failure('requester_account_material_unavailable');
                }
            } else if (encryptedForeignRun || scopedRunStart || scopedRunResume) {
                try {
                    const receiptRunId = scopedResumeId ?? resumeRunId;
                    const resumedChoice = receiptRunId && resumeReceipt
                        ? await readRunStartChoicesContentRoot(account, params.signal).then(contentRoot =>
                            contentRoot ? readRunStartEnvironmentChoiceV1(contentRoot, { ...root, runId: receiptRunId }, resumeReceipt) : undefined)
                        : undefined;
                    if (scopedResumeId && resumeReceipt && !resumedChoice) {
                        return { ...failure('requester_account_material_unavailable'), effectAttempted: false };
                    }
                    if (reviewRun && reviewDiscussionId) {
                        const key = await openReviewKey(reviewDiscussionId);
                        if (!key) return failure('review_record_unavailable');
                        reviewRunKey = key;
                    }
                    // The other computer opens none of this person's accounts, so the one this Run uses goes with the start.
                    if (detachedReviewRound && installationRecipient.accessClass === 'full'
                        && !root.sessionActionOrigin && !root.sessionActionSource && !root.workflowActionOrigin) {
                        if (!roundStart) return failure('requester_account_material_unavailable');
                        const { contentRoot, selection: { reviewer, start, input: startInput } } = roundStart;
                        const { readReviewRunSignIns } = await import('@/sync/ops/connectedAccounts/lendConnectedAccounts');
                        runSignIns = await readReviewRunSignIns(account, startInput,
                            { machineId: root.machineId, custodianAccountId: root.custodianAccountId }, params.signal,
                            startPools.readPoolMember, preparedRunDefaults);
                        roundRoles = await readReviewerRoles();
                        const { content, omissions } = await prepareRestrictedRunStartContentV1(startInput, root.machineId,
                            createUiRunStartContentPorts(account, root, params.signal, readRequesterGitIdentity));
                        runSignIns = { ...runSignIns,
                            codingPromptBehaviorV1: await readRequesterCodingPromptBehavior(),
                            ...(content ? { startContent: { kind: 'direct', content } } : {}),
                            ...(omissions ? { startContentOmissions: omissions } : {}),
                            reviewChoicesReceipt: sealReviewRunnerChoiceV1(contentRoot, root, reviewer, getRandomBytes, start) };
                    } else if (!runTeamSelection) {
                        const { readBackgroundRunSignInsInContext } = await import('@/sync/ops/connectedAccounts/lendConnectedAccounts');
                        const resumeModelSelection = encryptedForeignRun && isKeptRunContinuationActionIdV1(binding.actionId)
                            && runInput.resume === true && runInput.sessionId === null
                            ? params.runResumeModelSelection : undefined;
                        runSignIns = await readBackgroundRunSignInsInContext(account,
                            scopedRunResume ? resumedChoice?.signInSelection ?? { connectedServices: null } : resumeModelSelection
                                ? { modelSelection: resumeModelSelection } : foreignRunStart ? input : params.input,
                            { machineId: root.machineId, custodianAccountId: root.custodianAccountId }, params.signal, startPools.readPoolMember, preparedRunDefaults);
                    }
                    if (openedRunModel) runSignIns = { defaultsByAgentTargetKey: {}, accounts: [], ...runSignIns, teamModel: openedRunModel };
                    if (binding.actionId === EXECUTION_RUN_START_ACTION_ID_V1 && runInput.sessionId == null && !root.workflowActionOrigin) {
                        const { content, omissions } = await prepareRestrictedRunStartContentV1(runInput, root.machineId,
                            createUiRunStartContentPorts(account, root, params.signal, readRequesterGitIdentity));
                        if (signedForeign || content || omissions) runSignIns = { defaultsByAgentTargetKey: {}, accounts: [], ...runSignIns,
                            ...(signedForeign ? { codingPromptBehaviorV1: await readRequesterCodingPromptBehavior() } : {}),
                            ...(content ? { startContent: { kind: 'direct', content } } : {}),
                            ...(omissions ? { startContentOmissions: omissions } : {}) };
                    }
                    const carriesVoicePrompts = encryptedForeignRun && params.invocation?.surface === 'voice'
                        && params.invocation.caller.kind === 'host'
                        && (binding.actionId === EXECUTION_RUN_START_ACTION_ID_V1 && runInput.intent === 'voice_agent' && typeof runInput.sessionId === 'string'
                            || binding.actionId === EXECUTION_RUN_ENSURE_ACTION_ID_V1 && runInput.resume === true);
                    if (carriesVoicePrompts) {
                        const prompts = await prepareRestrictedStartPromptsV1({ ...createUiStartPromptPorts(account, params.signal, 'voice'),
                            surface: 'voice' }).catch(() => ({ inheritedBlocks: [], sessionBlocks: [], incomplete: true as const }));
                        params.signal?.throwIfAborted();
                        account.assertCurrent();
                        if (prompts) runSignIns = { defaultsByAgentTargetKey: {}, accounts: [], ...runSignIns,
                            startContent: { kind: 'direct', content: { prompts } },
                            ...(prompts.incomplete ? { startContentOmissions: ['prompt_library'] } : {}) };
                    }
                    const profileId = typeof runInput.launchProfileId === 'string' ? runInput.launchProfileId : undefined;
                    const secretReferenceOverlay = SecretReferenceOverlayV1Schema.safeParse(runInput.secretReferenceOverlay).data;
                    if (receiptRunId && resumeReceipt) {
                        if (resumedChoice && (!scopedRunResume || resumedChoice.selector.profileId || resumedChoice.selector.secretReferenceOverlay)) {
                            const launch = await prepareForeignRunLaunch(account, resumedChoice.selector, params.signal, undefined, resumedChoice.sources);
                            if (!launch.ok) return launch;
                            runSignIns = { defaultsByAgentTargetKey: {}, accounts: [], ...runSignIns,
                                startEnvironments: [{ selection: launch.selection, values: launch.values, receipt: resumeReceipt,
                                    ...(launch.launchProfile ? { launchProfile: launch.launchProfile } : {}) }] };
                        }
                    } else if (binding.actionId === EXECUTION_RUN_START_ACTION_ID_V1) {
                        const keepsSignInChoice = scopedRunStart && foreignGuest && runInput.sessionId == null && !root.workflowActionOrigin;
                        if (keepsSignInChoice || profileId || secretReferenceOverlay) {
                            const launch = profileId || secretReferenceOverlay
                                ? await prepareForeignRunLaunch(account, { profileId, secretReferenceOverlay }, params.signal)
                                : { ok: true as const, selection: {}, values: {}, sources: {}, launchProfile: undefined };
                            if (!launch.ok) return launch;
                            const contentRoot = await readRunStartChoicesContentRoot(account, params.signal);
                            if (keepsSignInChoice && !contentRoot) return failure('requester_account_material_unavailable');
                            const receipt = contentRoot ? sealRunStartChoicesReceiptV1(contentRoot,
                                { ...root, runId: deriveExecutionRunIdFromActionRequestId(root.requestId) },
                                [{ selector: launch.selection, sources: launch.sources,
                                    ...(keepsSignInChoice ? { signInSelection: projectRunStartSignInSelectionV1(input, runSignIns) } : {}) }],
                                getRandomBytes) : undefined;
                            runSignIns = { defaultsByAgentTargetKey: {}, accounts: [], ...runSignIns,
                                startEnvironments: [{ selection: launch.selection, values: launch.values, ...(receipt ? { receipt } : {}),
                                    ...(launch.launchProfile ? { launchProfile: launch.launchProfile } : {}) }] };
                        }
                    }
                    if (scopedRunResume) runSignIns ??= { defaultsByAgentTargetKey: {}, accounts: [] };
                    if (scopedRunStart && runManagedDefaults) {
                        runSignIns = { defaultsByAgentTargetKey: {}, accounts: [], ...runSignIns, managedDefaults: runManagedDefaults };
                    }
                    account.assertCurrent();
                } catch (error) {
                    if (params.signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
                    return parseActionExecuteFailure(error) ?? failure('requester_account_material_unavailable');
                }
            } else if (!encryptedScopedRun) try {
                const { material: { contentRoot } } = await resolveActionAccountOwnerCrypto(
                    account, params.signal, 'fresh-authority', undefined, { includeContentRoot: true },
                );
                if (!contentRoot) return failure('requester_account_material_unavailable');
                const dataKey = restrictedSessionDataKey ?? getRandomBytes(32);
                if (encryptedComparisonWorkflow) {
                    requesterRawSettings ??= (await readExternalActionRequesterSettingsSnapshot(account, params.signal)).raw;
                    requesterSettings ??= settingsParse(requesterRawSettings);
                    const reviewKey = reviewDiscussionId ? await openReviewKey(reviewDiscussionId) : undefined;
                    if (!reviewKey) return { ...failure('review_record_unavailable'), effectAttempted: false };
                    const runId = readWorkflowStartRunIdV1(root);
                    if (!runId) return { ...failure('admission_unavailable'), effectAttempted: false };
                    workflowRunBirth = {
                        ...createWorkflowRunBirthKeysV1({ contentRoot, dataKey, homeId: root.serverIdentityId, runId, randomBytes: getRandomBytes }),
                        runId,
                        launchFacts: projectWorkflowMaterializationLaunchFacts(requesterSettings),
                        codingPromptBehaviorV1: requesterSettings.codingPromptBehaviorV1,
                        reviewKey,
                    };
                } else if (encryptedReviewStart) {
                    const birth = {
                        ...await createGuestReviewBirth({
                            contentRoot, dataKey, randomBytes: getRandomBytes, request: account.request,
                            homeId: root.serverIdentityId, accountId: root.accountId, signal: params.signal, assertCurrent: account.assertCurrent,
                        }),
                        codingPromptBehaviorV1: await readRequesterCodingPromptBehavior(),
                    };
                    const subject = root.reviewDocumentSubject;
                    if (subject) {
                        let artifact;
                        try {
                            artifact = await account.readArtifact(subject.artifactId, {
                                revision: { bodyVersion: subject.bodyVersion }, prepareRecipientKeys: false, signal: params.signal,
                            });
                            if (artifact?.isDecrypted === false) throw artifactContentUnavailable(artifact);
                        } catch (error) {
                            account.assertCurrent();
                            params.signal?.throwIfAborted();
                            const refused = parseActionExecuteFailure(error);
                            if (refused) return refused;
                            const code = readActionErrorCodeV1(error);
                            if (!code) throw error;
                            return readActionFailureEnvelope({ ...readRecord(error),
                                ok: false, errorCode: code, error: code, effectAttempted: false }) ?? failure(code);
                        }
                        const { materializeReviewDocumentEditionV1 } = await import('@happier-dev/protocol/reviews/reviewKindsV1');
                        const edition = await materializeReviewDocumentEditionV1(subject,
                            artifact?.isDecrypted && artifact.bodyVersion !== undefined ? {
                                id: artifact.id, header: artifact.rawHeader ?? null, body: artifact.body ?? null,
                                revision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion },
                            } : null, { serverId: root.serverIdentityId, signal: params.signal });
                        if (!edition.ok) return edition;
                        restrictedReviewBirth = { ...birth, documentEdition: edition.edition };
                    } else {
                        restrictedReviewBirth = birth;
                    }
                    if (!root.sessionActionOrigin && !root.sessionActionSource && !root.workflowActionOrigin) {
                        const { readInitialReviewRunSignInsInContext } = await import('@/sync/ops/connectedAccounts/lendConnectedAccounts');
                        const reviewSignIns = await readInitialReviewRunSignInsInContext(account, input,
                            { machineId: root.machineId, custodianAccountId: root.custodianAccountId }, params.signal, root.restrictedTarget === true,
                            startPools.readPoolMember, preparedRunDefaults);
                        if (reviewSignIns) {
                            const { content, omissions } = await prepareRestrictedRunStartContentV1(reviewSignIns.selection, root.machineId,
                                createUiRunStartContentPorts(account, root, params.signal, readRequesterGitIdentity));
                            const attachedReviewId = root.restrictedTarget && typeof readRecord(input).sessionId === 'string'
                                ? deriveAdmittedDetachedReviewIdV1(root) : undefined;
                            const target = attachedReviewId ? readBackgroundRunAgentTargetV1(reviewSignIns.selection) : null;
                            const receiptReviewer = target ? {
                                ...reviewSignIns.reviewer,
                                connectedServices: readBackgroundRunAccountsV1({
                                    agentTargetKey: target.key,
                                    connectedServices: reviewSignIns.selection.connectedServices,
                                    connectedServicesDefaultServiceIds: reviewSignIns.selection.connectedServicesDefaultServiceIds,
                                }, reviewSignIns.signIns) ?? null,
                            } : reviewSignIns.reviewer;
                            reviewRunner = { runSignIns: { ...reviewSignIns.signIns,
                                ...(openedRunModel ? { teamModel: openedRunModel } : {}),
                                ...(content ? { startContent: { kind: 'direct', content } } : {}),
                                ...(omissions ? { startContentOmissions: omissions } : {}),
                                reviewChoicesReceipt: sealReviewRunnerChoiceV1(contentRoot, root, receiptReviewer, getRandomBytes,
                                    reviewSignIns.selection, attachedReviewId) },
                                reviewRoles: await readReviewerRoles() };
                        }
                    }
                } else {
                    const sentConfirmation = mintRequest.workflowRequesterConfirmation;
                    if (!confirmedInput || !sentConfirmation) return failure('invalid_parameters');
                    // This device named the Run; the Home's answer can't choose another one for its keys.
                    if (!sameStrictJsonValue(root.workflowRequesterConfirmation, sentConfirmation)) return failure('admission_unavailable');
                    requesterRawSettings ??= (await readExternalActionRequesterSettingsSnapshot(account, params.signal)).raw;
                    requesterSettings ??= settingsParse(requesterRawSettings);
                    const birth = {
                        ...createWorkflowRunBirthKeysV1({ contentRoot, dataKey, homeId: root.serverIdentityId,
                            runId: confirmedInput.runId, randomBytes: getRandomBytes }),
                        launchFacts: encryptedRestrictedWorkflow ? projectArmedWorkflowLaunchFactsV1(requesterSettings)
                            : projectWorkflowMaterializationLaunchFacts(requesterSettings),
                        codingPromptBehaviorV1: requesterSettings.codingPromptBehaviorV1,
                    };
                    workflowRunBirth = birth;
                    // A direct Workflow also brings the person's saved sources and selected launch facts.
                    if (confirmedWorkflow) {
                        const replay = readWorkflowFullReplayRequestV1(confirmedWorkflow.source);
                        const prepared = restrictedReplay ? undefined
                            : await readAccountWorkflowReplay(account, confirmedWorkflow, root.machineId, contentRoot, params.signal, confirmedWorkflow.runId);
                        if (prepared?.kind === 'existing') return { ok: true, result: prepared.existing };
                        const replaySource = restrictedReplay ?? prepared?.source;
                        workflowReplaySourceKey = replaySource?.key;
                        const reviewKey = reviewDiscussionId ? await openReviewKey(reviewDiscussionId) : undefined;
                        if (reviewDiscussionId && !reviewKey) return { ...failure('review_record_unavailable'), effectAttempted: false };
                        const materializationSource = readWorkflowRunMaterializationSourceV1(confirmedWorkflow.source);
                        workflowRunSources = replaySource?.selectedRepeat ? [...replaySource.repeatSavedSources]
                            : replay ? [] : restrictedWorkflowSources ?? await readWorkflowRunSavedSourcesV1(materializationSource,
                            artifactId => account.workflowArtifacts.read(artifactId, { signal: params.signal, prepareRecipientKeys: false }), account.accountId);
                        const sources = { request: confirmedWorkflow, savedSources: workflowRunSources };
                        const launchProfiles = new Map<string, RestrictedStartLaunchProfileV1>();
                        const startEnvironments: RunStartEnvironmentV1[] = [];
                        const cache = restrictedLaunchCache ?? new Map<string, ReturnType<typeof readForeignRunLaunchProfile>>();
                        const replacement = replaySource?.replacementReview;
                        const startRequest = readWorkflowReplayStartRequestV1(sources.request, replaySource);
                        const { readWorkflowStartApprovalProfiles } = await import('@/sync/ops/actions/readWorkflowStartApprovalProfiles');
                        const approvalProfiles = await readWorkflowStartApprovalProfiles(account, replay && !replay.steps && !replacement
                            ? replaySource?.approvalProfileIds ?? []
                            : readWorkflowRunApprovalProfileIdsV1({ ...sources, request: startRequest }), params.signal);
                        const { selectedLaunches, inheritedLaunches, originSelection, reuseOriginalChoices, originalReview, jobPresetId } =
                            restrictedLaunchSetup ?? await readWorkflowStartLaunchSetup(sources, replaySource, root.machineId,
                                root.installationId, contentRoot, encryptedRestrictedWorkflow);
                        const { readWorkflowRunSignInsInContext } = await import('@/sync/ops/connectedAccounts/lendConnectedAccounts');
                        const readLentSignIns = (needs: Awaited<ReturnType<typeof readWorkflowStartSignInNeeds>>['needs']) => !replay || replaySource
                            ? readWorkflowRunSignInsInContext(account, needs,
                                { machineId: root.machineId, custodianAccountId: root.custodianAccountId }, params.signal,
                                encryptedRestrictedWorkflow ? 'restricted' : 'full',
                                encryptedRestrictedWorkflow && account.accountId !== root.custodianAccountId ? requesterSettings?.sessionDefaultPermissionModeByTargetKey : undefined,
                                encryptedRestrictedWorkflow && account.accountId !== root.custodianAccountId
                                    ? createForeignWorkflowOwnAgentPresetCheck(needs.restrictedOwnAgentStarts, cache) : undefined)
                            : undefined;
                        const restrictedSignIns = restrictedSignInInput && await readLentSignIns(restrictedSignInInput.needs);
                        const launchChoices: RunStartChoiceV1[] = [];
                        for (const { selector, sources: expectedSources, allowMissingProfile } of [...selectedLaunches, ...inheritedLaunches]) {
                            const launch = await prepareForeignRunLaunch(account, selector, params.signal, cache, expectedSources,
                                undefined, undefined, allowMissingProfile);
                            if (!launch.ok) return launch;
                            launchChoices.push({ selector: launch.selection, sources: launch.sources });
                            if (launch.launchProfile) {
                                launchProfiles.set(launch.launchProfile.id, launch.launchProfile);
                            }
                            if (Object.keys(launch.values).length) startEnvironments.push({ selection: launch.selection, values: launch.values });
                        }
                        const jobPreset = encryptedRestrictedWorkflow && jobPresetId && !cache.has(jobPresetId)
                            ? await readForeignWorkflowJobPresetSettings(account, jobPresetId, params.signal) : undefined;
                        const selectedProfiles = [...launchProfiles.values()];
                        const { roles, needs } = restrictedSignInInput
                            ?? await readWorkflowStartSignInNeeds(sources, replaySource, selectedProfiles, originSelection);
                        const lentSignIns = restrictedSignInInput ? restrictedSignIns : await readLentSignIns(needs);
                        const signIns = startEnvironments.length
                            ? { defaultsByAgentTargetKey: {}, accounts: [], ...lentSignIns,
                                startEnvironments: await sealWorkflowStartEnvironmentsV1({ environments: startEnvironments,
                                    scope: { homeId: root.serverIdentityId, accountId: account.accountId, runId: confirmedWorkflow.runId,
                                        installationId: root.installationId },
                                    recipientXWingPublicKey: startRecipient.installationXWing.publicKey, randomBytes: getRandomBytes }) }
                            : lentSignIns;
                        // Their conditions are sealed for this person's devices, and the rules run before every step's Session.
                        const { readOwnSessionStartRulesInContext } = await import('@/sync/ops/actions/actionAutomations');
                        const sessionStartRules = await readOwnSessionStartRulesInContext(account, params.signal, encryptedRestrictedWorkflow);
                        // That computer already holds these Sessions; without their key this Run could not write to them.
                        const namedSessionIds = replay ? replaySource?.namedSessionIds ?? [] : readWorkflowRunNamedSessionIdsV1(sources);
                        const { readOwnSessionKeysOnMachine } = await import('./session/sessionDataKeyEnvelopesApi');
                        const namedSessions = namedSessionIds.length === 0 ? [] : await runWithServerRequestAuthorityForServerAccountScope({
                            scope: account.accountLifetime.scope, activeRequest: account.request,
                        }, authority => readOwnSessionKeysOnMachine({ authority, sessionIds: namedSessionIds, machineId: root.machineId,
                            signal: params.signal, assertCurrent: account.assertCurrent }));
                        const project = params.workflowPlacement?.workflowPreparation.project;
                        const startContent = await prepareUiWorkflowStartContent(account, root,
                            readWorkflowStartContentProbesV1({ ...sources, agentTargets: needs.startAgentTargets.values(),
                                cwd: project?.machineId === root.machineId ? project.directory : undefined }), params.signal, readRequesterGitIdentity);
                        const birthSignIns = startContent.startContent || startContent.startContentOmissions || openedWorkflowModels.length
                            ? { defaultsByAgentTargetKey: {}, accounts: [], ...signIns, ...startContent,
                                ...(openedWorkflowModels.length ? { teamModels: openedWorkflowModels } : {}) } : signIns;
                        params.signal?.throwIfAborted();
                        const reviewChoices = reviewDiscussionId && (!reuseOriginalChoices || originalReview) ? [{ reviewId: reviewDiscussionId }] : [];
                        const hasFillStep = (replay ? replaySource?.stepActionIds : readRestrictedWorkflowRunStepActionIdsV1(sources))
                            ?.includes(BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1);
                        const startFillRecipient = hasFillStep && installationRecipient.installationBinding && installationRecipient.custodianRecipient
                            ? { custodianAccountId: root.custodianAccountId,
                                pin: { machineId: root.machineId, ...computeMachineInstallationKeyFingerprintsV1({
                                    installationMlDsa65PublicKey: startRecipient.installationMlDsa65PublicKey,
                                    installationXWingPublicKey: startRecipient.installationXWing.publicKey,
                                }) } } : undefined;
                        const startChoicesReceipt = launchChoices.length || reviewChoices.length || startFillRecipient
                            ? sealRunStartChoicesReceiptV1(contentRoot, { ...root, runId: confirmedWorkflow.runId },
                                [...launchChoices, ...reviewChoices], getRandomBytes, startFillRecipient)
                            : undefined;
                        workflowRunBirth = { ...birth, approvalProfiles, ...(originSelection ? { originSelection } : {}),
                            ...(startChoicesReceipt ? { startChoicesReceipt } : {}),
                            roles, ...(birthSignIns ? { signIns: birthSignIns } : {}),
                            ...(selectedProfiles.length ? { launchProfiles: selectedProfiles } : {}),
                            ...(jobPreset?.jobPresetWorkSettings ? { jobPresetWorkSettings: jobPreset.jobPresetWorkSettings } : {}),
                            ...(reviewKey ? { reviewKey } : {}),
                            ...(sessionStartRules.length > 0 ? { sessionStartRules } : {}),
                            ...(namedSessions.length > 0 ? { namedSessions: namedSessions.map(named => ({ sessionId: named.sessionId,
                                dataKey: encodeBase64(named.dataKey) })) } : {}) };
                    }
                    if (encryptedRestrictedWorkflow) {
                        const [{ withInstalledAccountRecoverySigningSeed }, { deriveAccountMlDsa65PublicKey }] = await Promise.all([
                            import('@/sync/ops/actions/actionAccountAutomationArming'), import('@happier-dev/protocol/crypto/accountMlDsa65'),
                        ]);
                        const stepApprovalAccountMlDsa65Pk = await withInstalledAccountRecoverySigningSeed({
                            homeId: root.serverIdentityId, accountId: account.accountId, credentials: account.credentials,
                            isCurrent: () => account.accountLifetime.isCurrent() && !params.signal?.aborted,
                        }, async seed => encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url'));
                        const { recipient } = await readAccountResourceSealRecipient({
                            accountId: account.accountId, homeId: root.serverIdentityId, request: account.request,
                            assertCurrent: account.assertCurrent, signal: params.signal,
                            readLocalXWingPublicKey: async () => (await account.resolveAccountEncryption(params.signal)).encryption?.readOwnAccountXWingPublicKey(),
                        });
                        restrictedWorkflowBirth = {
                            birth: workflowRunBirth,
                            accountXWingPublicKey: encodeBase64(recipient.publicKey),
                            accountXWingPublicKeyFingerprint: recipient.bindingFingerprint,
                            ...(stepApprovalAccountMlDsa65Pk ? { stepApprovalAccountMlDsa65Pk } : {}),
                            ...(workflowRunSources ? { sources: workflowRunSources } : {}),
                            ...(workflowReplaySourceKey ? { replaySourceKey: workflowReplaySourceKey } : {}),
                        };
                    }
                    account.assertCurrent();
                }
            } catch (error) {
                if (params.signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
                return parseActionExecuteFailure(error) ?? {
                    ...failure(readActionErrorCodeV1(error) ?? 'requester_account_material_unavailable'),
                    effectAttempted: false,
                };
            }
        }
        if (foreignSessionSpawn) {
            if (!installationRecipient || installationRecipient.installationId !== root.installationId
                || signedAuthorization.managedFiniteWake) return failure('admission_unavailable');
            spawnAuthorization = authorization.data;
            if (encryptedRestrictedSpawn) {
                const checked = await checkRestrictedSpawnSessionRecipientV1({ binding: root, installation: installationRecipient });
                if (!checked.ok) return installationRecipient.accessClass === 'full'
                    ? projectGuestInstallationRefusalV1(checked.reason) : failure('admission_unavailable');
                if (!spawnInput?.directory) return failure('admission_unavailable');
                const setup = admitted?.foregroundCreationSetup;
                if (setup && (root.restrictedTarget !== true || root.sealsRequesterSignIn)) return failure('admission_unavailable');
                const verified = checked.verified;
                startRecipient = await loadInstallationRecipientV1(verified);
                try {
                    if (setup) {
                        const secrets = await readManagedCreationSetupSecrets(account, setup.setup, params.signal);
                        account.assertCurrent();
                        params.signal?.throwIfAborted();
                        if (!secrets.ok) return secrets;
                        restrictedStartValues = { ...restrictedStartValues,
                            creationSetup: { ...setup, ...(secrets.savedSecrets ? { savedSecrets: secrets.savedSecrets } : {}) } };
                    }
                    // The Account write policy selects the metadata format independently of the Session key wrap.
                    const { material: ownerMaterial, writePolicy } = await resolveActionAccountOwnerCrypto(
                        account, params.signal, 'fresh-authority', undefined, { includeContentRoot: true });
                    const contentRoot = ownerMaterial.contentRoot;
                    if (!contentRoot) return failure('requester_account_material_unavailable');
                    if (spawnInput.identity?.bot?.kind === 'bot' && spawnInput.memoryEnabled === undefined
                        && !params.movesSession && !params.copiesSession) {
                        requesterSettings ??= await account.readSettings();
                    }
                    const birthMetadata = buildScopedSessionBirthMetadata(root.machineId, {
                        ...spawnInput, ...crewBirthMemory, directory: spawnInput.directory, initialSessionRolesV1: params.invocation?.admittedSessionRolesV1,
                        configuredAgent: restrictedStartValues?.agent,
                        sessionStartProjectContext: spawnInput.projectContext,
                        sessionMessageCollect: scopedSessionMessageCollect,
                        initialWorkCapacityLimit: params.copiesSession?.workCapacityLimit,
                        ...(requesterSettings ? { accountSettings: requesterSettings } : {}),
                        startSettingsApplied: projectSealedSessionStartSettingsV1(
                            restrictedStartValues?.sessionStartSettings?.startSettingsApplied, spawnInput.startSettings,
                        ),
                    });
                    const creationDefaults = params.invocation?.sessionCreationDefaults;
                    const agentAccountSettings = params.copiesSession?.agentAccountSettings
                        ?? (newBorrowedSession ? Object.values(creationDefaults?.agentAccountSettingsByAgentTargetKey ?? {}) : undefined);
                    const startSettings = retainAgentAccountStartSettingsV1(birthMetadata.work.sessionStartSettingsV1, agentAccountSettings);
                    const projection = createSessionOwnerMetadataV1({ metadata: { ...birthMetadata,
                        ...(startSettings ? { work: { ...birthMetadata.work, sessionStartSettingsV1: startSettings } } : {}),
                        // Every pool is one account by now. The person's own devices read here which accounts to lend again.
                        ...(spawnInput.connectedServices ? { connectedServices: spawnInput.connectedServices } : {}),
                        ...params.copiesSession?.ownerMetadata } });
                    if (!projection.ok) return failure('invalid_parameters');
                    const sealOwnKey = async (dataKey: Uint8Array) =>
                        sealOwnResourceDataKeyEnvelopeV1({ purpose: 'session', contentRoot, dataKey, randomBytes: getRandomBytes });
                    const moved = params.movesSession;
                    const movedDataKey = moved?.dataKey;
                    const [key, namedLoans] = await Promise.all([
                        moved ? movedDataKey && sealOwnKey(movedDataKey).then(wrapped => ({
                            mode: 'e2ee' as const, dataKey: movedDataKey, dataEncryptionKey: encodeBase64(wrapped),
                        })) : createResourceDataKey({ mode: 'e2ee', encryptDataEncryptionKey: sealOwnKey }),
                        signedForeign ? readNamedHelperLoans(root.serverIdentityId, root.machineId) : undefined,
                    ]);
                    if (key?.mode !== 'e2ee') return failure('requester_account_material_unavailable');
                    restrictedSessionDataKey = key.dataKey;
                    const sessionId = moved?.sessionId ?? deriveScopedStartSessionIdV1({ homeId: root.serverIdentityId,
                        accountId: root.accountId, machineId: root.machineId, requestId: root.requestId });
                    if (namedLoans) {
                        helperLoans = namedLoans;
                        restrictedStartValues = { ...restrictedStartValues, ...helperLoans.startValues };
                    }
                    account.assertCurrent();
                    params.signal?.throwIfAborted();
                    const sent = projectSessionSentSecretsV1({ machineId: root.machineId, installationId: installationRecipient.installationId,
                        installationXWingPublicKey: verified.expected.installationXWingPk },
                        spawnInput.secretReferenceOverlay, listRestrictedStartProviderSessionGrantsV1(restrictedStartValues?.provider));
                    const sentSecrets = sent && helperLoans ? { ...sent, connectedAccounts: helperLoans.accounts } : sent;
                    if (sentSecrets) moved?.onSecretsSent?.(sentSecrets);
                    if (priorMove) return acceptedMove(priorMove.sessionId);
                    const scopedInstallation = !moved
                        ? { machineId: verified.expected.machineId, ...computeMachineInstallationKeyFingerprintsV1({
                            installationMlDsa65PublicKey: startRecipient.installationMlDsa65PublicKey, installationXWingPublicKey: startRecipient.installationXWing.publicKey }) }
                        : undefined;
                    restrictedSessionBirth = {
                        sessionId, sessionDataKey: encodeBase64(key.dataKey), dataEncryptionKey: key.dataEncryptionKey,
                        ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ material: ownerMaterial, writePolicy,
                            ownerMetadata: { ...projection.ownerMetadata, ...nameSessionInOwnerMetadataV1(sessionId, key.dataKey), ...(sentSecrets ? { sentSecrets } : {}),
                                ...(scopedInstallation ? { scopedInstallation } : {}) }, randomBytes: getRandomBytes }),
                        // With Full access the Session acts at the Home as this person, so the sign-in made for that Machine lies in the same box as its key.
                        ...(root.sealsRequesterSignIn ? { credentials: await prepareRequesterAccountCredentials(account,
                            { machineId: root.machineId, ownMachine: false }, params.signal) } : {}),
                    };
                    // That Machine can't open this Account, so its Agent can use only the Roles this start brings:
                    // all of them beside the sign-in, else the one this Session starts with.
                    if (root.sealsRequesterSignIn || spawnInput.roleId) restrictedStartValues = { ...restrictedStartValues,
                        roles: await readUiRequesterRoles(account, params.signal, root.sealsRequesterSignIn ? undefined : spawnInput.roleId) };
                    if (root.sealsRequesterSignIn && params.invocation?.admittedSessionRolesV1?.crew) {
                        const ports = createUiRunStartContentPorts(account, root, params.signal);
                        const cwd = spawnInput.directory.kind === 'path' ? spawnInput.directory.path : undefined;
                        ({ crewStarts, runOwnAgents } = await prepareRetainedCrewRunStartsV1(params.invocation.admittedSessionRolesV1,
                            restrictedStartValues?.roles, spawnInput.agentTarget, startAgentReads, async ({ presetId, roleId, selectTarget }) => {
                                const launch = await prepareForeignRunLaunch(account, { profileId: presetId },
                                    params.signal, undefined, undefined, undefined, { roleId });
                                if (!launch.ok) return launch;
                                if (!launch.launchProfile) return null;
                                const target = selectTarget(launch.launchProfile);
                                if (!target) return null;
                                const { backendTarget, agentTargetKey } = target;
                                const { content, omissions } = await prepareRestrictedRunStartContentV1({
                                    backendTarget, cwd,
                                    capabilitySelection: launch.launchProfile.capabilitySelection,
                                }, root.machineId, ports, launch.crewContent);
                                return { agentTargetKey, environment: { selection: launch.selection, values: launch.values,
                                    launchProfile: launch.launchProfile }, content, omissions };
                            }));
                        if (crewStarts || runOwnAgents) restrictedStartValues = { ...restrictedStartValues,
                            ...(crewStarts ? { bringsCrewStarts: true } : {}), ...(runOwnAgents ? { bringsRunOwnAgents: true } : {}),
                        };
                    }
                } catch (error) {
                    if (params.signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
                    return parseActionExecuteFailure(error) ?? failure('requester_account_material_unavailable');
                }
            }
            if (priorMove) return acceptedMove(priorMove.sessionId);
            if (!spawnInput) return failure('admission_unavailable');
            // Each account picked for this start, read once as this person and cut to what its mode may lend,
            // before anything starts on the other Machine.
            const picked = readRestrictedSpawnConnectedServiceSelectionV1({ connectedServices: spawnInput.connectedServices });
            if (!picked) return failure('invalid_parameters');
            let direct = picked.map(({ credential: { service, accountId } }) => ({ service, accountId }));
            const rental = custody?.managedMachineRef;
            if (direct.length && restrictedSessionBirth && startRecipient && rental?.homeId === root.serverIdentityId) {
                try {
                    const { readUiRentedSessionSignIns } = await import('@/sync/ops/connectedAccounts/connectedAccountBroker');
                    const caller = params.invocation?.caller;
                    const kept = await readUiRentedSessionSignIns(account, direct, {
                        kind: 'rental-session-sign-in', managedId: rental.managedId, machineId: root.machineId,
                        installationId: root.installationId, sessionId: restrictedSessionBirth.sessionId,
                        installationMlDsa65Pk: encodeBase64(startRecipient.installationMlDsa65PublicKey, 'base64url'),
                        installationXWingPk: encodeBase64(startRecipient.installationXWing.publicKey, 'base64url'),
                    }, caller?.kind === 'session' ? caller.sessionId : undefined, params.signal);
                    for (const { account: { service, accountId }, authenticationModeId, credentialRevision, packet } of kept.brokerSignIns) {
                        lentConnectedServices.push({ credential: { kind: 'connectedService', service, accountId },
                            open: async () => ({ kind: 'brokerConnectedService', authenticationModeId, credentialRevision, packet }) });
                    }
                    direct = kept.direct;
                } catch (error) {
                    if (params.signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
                    return parseActionExecuteFailure(error) ?? failure('requester_account_material_unavailable');
                }
            }
            const { lendConnectedAccountsInContext } = await import('@/sync/ops/connectedAccounts/lendConnectedAccounts');
            for (const { account: { service, accountId }, content } of await lendConnectedAccountsInContext(account,
                direct, root.custodianAccountId, params.signal)) {
                if ('refusal' in content) return { ...failure(content.refusal), details: { accountName: content.label } };
                lentConnectedServices.push({ credential: { kind: 'connectedService', service, accountId }, open: async () => content });
            }
            const pickedTeam = readRestrictedSpawnTeamSelectionV1({ connectedServices: spawnInput.connectedServices,
                teamCredentialBindings: spawnInput.teamCredentialBindings, modelSelection: spawnInput.modelSelection });
            if (!pickedTeam) return failure('invalid_parameters');
            teamPicks.push(...pickedTeam);
        }
        let executionAuthorization = signedAuthorization;
        if (root.deploymentCandidatePublication && !root.deploymentCandidatePublication.reviewed) {
            candidateAuthorization = executionAuthorization.token;
            params.onDeploymentCandidateAuthorized?.(candidateAuthorization);
        }
        const readSignInPin = async (machineId: string, own: boolean) => {
            if (!own || root.accountEncryptionMode !== 'e2ee') return readOpenedExecutorKeyPin(account, machineId);
            if (machineId === receivingMachineId && installationRecipient
                && installationRecipient.installationId === root.installationId
                && installationRecipient.installationKeySelfBindingV1 !== undefined) {
                const contentRoot = readActiveContentRoot(account)
                    ?? (accountCrypto?.kind === 'account_owner' ? accountCrypto.material.contentRoot : undefined);
                if (contentRoot) {
                    if (!account.serverIdentityId) throw createActionExecuteFailureError({ ok: false, errorCode: 'home_identity_unavailable',
                        error: 'home_identity_unavailable', effectAttempted: false });
                    const verifiedFromAuthorization = readOwnMachineExecutorKeyPinV1({
                        homeId: account.serverIdentityId,
                        accountId: account.accountId,
                        contentRoot,
                        machine: { id: machineId, ...installationRecipient },
                    });
                    if (verifiedFromAuthorization) return verifiedFromAuthorization;
                }
            }
            const read = machineId === receivingMachineId ? await ownSignInPin : undefined;
            if (read && !read.ok) throw read.error;
            return read ? read.value : await readOwnSignInExecutorKeyPin(account, machineId, params.signal, admitted?.machine,
                params.freshAccountAuthority?.identity, params.freshAccountAuthority?.settled);
        };
        const wake = executionAuthorization.managedFiniteWake;
        const readRecipient = async () => startRecipient ?? await readAuthorizationRecipientV1(authorization.data);
        if (wake && !wake.target.controller) return failure('admission_unavailable');
        const wakeDelivery = wake?.accessClass === 'full'
            ? await checkManagedFiniteWakeInstallationRecipientV1(executionAuthorization) : undefined;
        if (wakeDelivery && !wakeDelivery.ok) return projectGuestInstallationRefusalV1(wakeDelivery.reason);
        const wakeDisclosure = wake?.requesterCredentialDisclosure;
        const workflowDisclosure = params.workflowPlacement && foreignGuest ? custody?.custodian : undefined;
        const restrictedDeploymentCarrier = isRestrictedDeploymentCarrierCodecV1(root);
        const deploymentReadDisclosure = deploymentReadCarrier && signedForeign && !restrictedDeploymentCarrier;
        // Account automation has no person's sign-in to carry to another person's Machine.
        if ((wakeDisclosure || workflowDisclosure || deploymentReadDisclosure) && (params.authority === 'account_automation'
            || (workflowDisclosure || deploymentReadDisclosure) && params.invocation?.authority === 'account_automation')) {
            return failure('requester_account_material_unavailable');
        }
        // A Team Preset's start on such a controller sends no sign-in: its invocation carries this person's Action
        // settings, captured Session defaults and references to secrets. Only the signed admission names one.
        const controllerCodecMaterial = codecMaterial
            ?? (restrictedDeploymentCarrier || encryptedRestrictedWorkflow ? transportMaterial
                : isDelegatedPresetStartV1(root) ? { type: 'dataKey' as const, machineKey: getRandomBytes(32) } : undefined);
        const installedControllerSession = readSessionTargetForInstalledControllerCodecV1(root) !== undefined;
        const managedControllerCodec = usesManagedControllerExternalActionCodecV1(root);
        const scopedRunWork = signedForeign && root.accountEncryptionMode === 'e2ee' && root.target.kind === 'machine'
            && root.target.machineId === root.machineId
            && (readDirectMachineRunOrReviewKindV1({ actionId: root.actionId, input: requestedInput, target: root.target,
                caller: invocation?.caller, surface: invocation?.surface ?? 'ui' }) !== undefined
                || isAttachedExecutionRunStartV1(root.actionId, requestedInput));
        if (managedControllerCodec !== Boolean(controllerCodecMaterial)) return failure('admission_unavailable');
        const plainScopedBackgroundStart = custody?.accountMode === 'plain' && isPlainRestrictedBackgroundStartBindingV1(root);
        const sendsDetachedPromptChoice = scopedDetachedRun && signedForeign && root.actionId === EXECUTION_RUN_START_ACTION_ID_V1
            && !root.workflowActionOrigin;
        const needsRecipient = custody?.accountMode === 'plain' && Boolean(params.scopedRunContinuationSelection)
            || plainDetachedNeedsRecipient || Boolean(plainWorkflowSignIns?.accounts.length || plainWorkflowSignIns?.ownAgents?.length
            || plainWorkflowSignIns?.teamModels?.length || plainWorkflowSignIns?.pools?.some(pool => 'models' in pool)
            || plainWorkflowSignIns?.startEnvironments || plainWorkflowSignIns?.sessionStartRules?.length || plainWorkflowSignIns?.workflowRoles);
        if (needsRecipient && !plainScopedBackgroundStart) return { ...failure('recipient_key_unavailable'), effectAttempted: false };
        if (plainScopedBackgroundStart) {
            if (wake) return failure('admission_unavailable');
            const named = await readBackgroundStartRecipientV1(authorization.data);
            if ('ok' in named) return named;
            if (named.kind === 'invalid') return failure('admission_unavailable');
            if (needsRecipient && named.kind === 'missing') return { ...failure('recipient_key_unavailable'), effectAttempted: false };
            if (named.kind === 'available') {
                if (restrictedWorkflowRequest?.success) {
                    const sources = {
                        request: restrictedReplay?.selectedRepeat
                            ? readWorkflowReplayStartRequestV1(restrictedWorkflowRequest.data, restrictedReplay) : restrictedWorkflowRequest.data,
                        savedSources: restrictedWorkflowSources ?? [],
                    };
                    const project = params.workflowPlacement?.workflowPreparation.project;
                    const needs = readWorkflowRunSignInNeedsV1(restrictedReplay?.signInChoices ?? sources);
                    const startContent = await prepareUiWorkflowStartContent(account, root,
                        readWorkflowStartContentProbesV1({ ...sources, agentTargets: needs.startAgentTargets.values(),
                            cwd: project?.machineId === root.machineId ? project.directory : undefined }), params.signal, readRequesterGitIdentity);
                    runSignIns = { defaultsByAgentTargetKey: {}, accounts: [], ...plainWorkflowSignIns, ...startContent };
                } else {
                    const continuation = scopedRunResume || root.plainRestrictedReviewFollowUp || isPlainRestrictedReviewNewRoundBindingV1(root)
                        ? params.scopedRunContinuationSelection : undefined;
                    const { readInitialReviewEngineRunSelectionV1 } = await import('@happier-dev/protocol/actions/executor/review/engineRunSelection');
                    const start = plainScopedReview
                        ? readInitialReviewEngineRunSelectionV1(input, { allowAttached: custody?.scopedAttachedReviewStart })?.selection
                        : runInput;
                    let signIns = plainDetachedProviderSignIns;
                    if (continuation || start && plainDetachedNeedsRecipient) {
                        const { readBackgroundRunSignInsInContext } = await import('@/sync/ops/connectedAccounts/lendConnectedAccounts');
                        try {
                            signIns = await readBackgroundRunSignInsInContext(account, continuation ?? start, root, params.signal);
                        } catch (error) {
                            if (params.signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
                            return parseActionExecuteFailure(error) ?? failure('requester_account_material_unavailable');
                        }
                    }
                    const prepared = continuation || !start ? undefined : await prepareRestrictedRunStartContentV1(start, root.machineId,
                        createUiRunStartContentPorts(account, root, params.signal, readRequesterGitIdentity));
                    runSignIns = { defaultsByAgentTargetKey: {}, accounts: [], ...signIns,
                        ...(sendsDetachedPromptChoice || plainScopedReview
                            || root.plainRestrictedReviewFollowUp || isPlainRestrictedReviewNewRoundBindingV1(root)
                            ? { codingPromptBehaviorV1: await readRequesterCodingPromptBehavior() } : {}),
                        ...(mintRequest.envelope.v === 1 && mintRequest.envelope.runManagedDefaults
                            ? { managedDefaults: mintRequest.envelope.runManagedDefaults } : {}),
                        ...(prepared?.content ? { startContent: { kind: 'direct', content: prepared.content } } : {}),
                        ...(prepared?.omissions ? { startContentOmissions: prepared.omissions } : {}) };
                }
                account.assertCurrent();
                const machineKey = getRandomBytes(32);
                try {
                    executionAuthorization = sealManagedControllerActionCodecV1({ authorization: executionAuthorization,
                        ...named.recipient, material: { type: 'dataKey', machineKey }, backgroundStartMode: 'plain',
                        runSignIns, randomBytes: getRandomBytes,
                        ...(params.invocation?.requesterPolicy?.approvedAsk?.actionId === WORKFLOW_RUN_START_ACTION_ID_V1
                            ? { invocation: params.invocation } : {}) });
                } finally {
                    machineKey.fill(0);
                }
            }
        } else if (managedControllerCodec && controllerCodecMaterial) {
            if (!wake && !startRecipient && !installationRecipient) {
                return { ...failure('daemon_upgrade_required'), effectAttempted: false };
            }
            const recipient = await readRecipient();
            if (!recipient || wake) return failure('admission_unavailable');
            const scopedScript = scopedScriptWorkspace && isRestrictedProjectScriptBindingV1(root);
            if (scopedScriptWorkspace && !scopedScript) return failure('admission_unavailable');
            if (scopedScript || isDelegatedPresetStartV1(root) || restrictedDeploymentCarrier && binding.actionId === ACTION_INVOKE_ACTION_ID_V1) {
                const refused = await attachRequesterPolicy(true, Boolean(scopedScript || restrictedDeploymentCarrier));
                if (refused) return refused;
            }
            const startsScopedWork = scopedRunWork && root.actionId === EXECUTION_RUN_START_ACTION_ID_V1
                || encryptedReviewStart
                || restrictedWorkflowBirth !== undefined
                || encryptedRestrictedSpawn && signedForeign && account.credentialAuthorityKind === 'account'
                    && invocation?.authority === 'present_user' && invocation.caller.kind === 'host';
            let scopedWorkKeys: Uint8Array[] = [];
            try {
                if ((startsScopedWork || scopedRunWork)
                    && root.accountEncryptionMode === 'e2ee' && signedForeign && root.target.kind === 'machine') {
                    const { encryption } = await account.resolveAccountEncryption(params.signal);
                    scopedWorkKeys = await encryption?.readScopedWorkProofKeys({ homeId: root.serverIdentityId,
                        accountId: root.accountId, installationId: root.installationId }, params.signal, !startsScopedWork && workProof.includeHistory) ?? [];
                    if (!startsScopedWork) workProof.includedCurrentKey = scopedWorkKeys.length > 0;
                }
                // The sealing owner compares the admitted installation to the reader’s private Environment or Link pin.
                const requiresPin = telemetryRead && isTelemetryCollectorKeyPinRequiredV1(root);
                const collectorKeyPins = requiresPin && 'telemetryCollector' in telemetryRead
                    ? await readAccountTelemetryCollectorKeyPins(account, telemetryRead.telemetryCollector.environmentIds, params.signal,
                        readTelemetryEnvironmentContentV1(root)) : undefined;
                const savedHealthWatcherPin = requiresPin && 'savedHealthWatcher' in telemetryRead
                    ? await readAccountSavedHealthWatcherKeyPin(account, { environmentId: telemetryRead.savedHealthWatcher.environmentId,
                        machineId: root.machineId, installationId: root.installationId }, params.signal)
                    : undefined;
                account.assertCurrent();
                executionAuthorization = sealManagedControllerActionCodecV1({ authorization: executionAuthorization,
                    material: controllerCodecMaterial, ...recipient, randomBytes: getRandomBytes,
                    ...(startsScopedWork ? { guestWorkKey: scopedWorkKeys[0] } : { guestWorkProofKeys: scopedWorkKeys }),
                    ...(!scopedScript && !installedControllerSession && !readRestrictedDeploymentTeamPickerV1(root)
                        ? { accountProofKeys: resolveAccountProofKeys(account.credentials) } : {}),
                    ...await prepareSyncRows(signedForeign),
                    executorKeyPin: restrictedDeploymentCarrier && !signedForeign
                        ? await readSignInPin(root.machineId, true)
                        : root.accountEncryptionMode === 'e2ee' && (scopedScript
                            || encryptedReviewStart && !root.restrictedTarget && installationRecipient?.accessClass === 'full')
                            ? await readRequiredOpenedExecutorKeyPin(account, root.machineId, params.signal)
                            : readOpenedExecutorKeyPin(account, root.machineId),
                    ...(collectorKeyPins ? { collectorKeyPins } : {}),
                    ...(savedHealthWatcherPin ? { savedHealthWatcherPin } : {}),
                    ...(restrictedSessionBirth ? { restrictedSessionBirth } : {}),
                    ...(restrictedReviewBirth ? { restrictedReviewBirth, ...reviewRunner } : {}),
                    ...(attachedReviewTurn && reviewRunKey ? { reviewRunKey, reviewRoles: roundRoles } : {}),
                    ...((attachedReviewTurn || encryptedScopedRun) && runSignIns ? { runSignIns } : {}),
                    ...(restrictedWorkflowBirth ? { restrictedWorkflowBirth } : {}),
                    ...(restrictedStartValues ? { startValues: restrictedStartValues } : {}),
                    ...(params.invocation ? { invocation: params.invocation } : {}) });
            } catch (error) {
                await settleSync({ ...failure('cancelled'), effectAttempted: false });
                const refused = parseActionExecuteFailure(error);
                if (refused?.errorCode === TELEMETRY_COLLECTOR_OWNER_OPEN_REQUIRED_V1) {
                    return { ...refused, error: t('deploymentTelemetry.exceptionSummary.ownerOpenEnvironment') };
                }
                if (refused) return refused;
                throw error;
            } finally {
                for (const key of scopedWorkKeys) key.fill(0);
            }
        } else if (retainedSessionTranscript) {
            if (!readForeignRetainedSessionTranscriptTargetV1(root)) return failure('admission_unavailable');
        } else if (plainDeploymentRead && transportMaterial && !signedForeign && !params.invocation) {
            const recipient = await readRecipient();
            if (!recipient) return failure('admission_unavailable');
            executionAuthorization = sealExternalActionOwnInstallationInvocationV1({ authorization: executionAuthorization,
                invocationSecret: transportMaterial.machineKey, randomBytes: getRandomBytes, ...recipient });
        } else if ((deploymentReadCarrier || plainDeploymentRead)
            && (buildLogInstallationId === undefined || params.invocation || signedForeign)) {
            const credentialRefusal = readRestrictedRequesterAccountRefusalV1(root, 'account_credentials');
            if (credentialRefusal) return credentialRefusal;
            if (plainDeploymentRead && signedForeign && binding.actionId === ACTION_INVOKE_ACTION_ID_V1) {
                const refused = await attachRequesterPolicy(true, true);
                if (refused) return refused;
            }
            const delivery = await checkActionDeliveryInstallationRecipientV1(authorization.data);
            if (!delivery.ok) return projectGuestInstallationRefusalV1(delivery.reason);
            const recipient = await loadInstallationRecipientV1(delivery.verified);
            try {
                const credentials = await prepareRequesterAccountCredentials(account, { machineId: executionAuthorization.binding.machineId,
                    ownMachine: root.custodianAccountId === account.accountId }, params.signal);
                params.signal?.throwIfAborted();
                executionAuthorization = sealVerifiedActionDeliveryV1({ authorization: executionAuthorization,
                    credentials, purpose: { kind: 'external_action' }, ...(transportMaterial ? { transportMaterial } : {}),
                    ...recipient, randomBytes: getRandomBytes,
                    ...(root.custodianAccountId === account.accountId ? { accountProofKeys: resolveAccountProofKeys(account.credentials) } : {}),
                    executorKeyPin: await readSignInPin(executionAuthorization.binding.machineId, root.custodianAccountId === account.accountId),
                    ...(params.invocation ? { invocation: params.invocation } : {}) });
            } catch (error) {
                if (params.signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
                const refused = parseActionExecuteFailure(error);
                if (refused) return refused;
                throw error;
            }
            if (root.custodianAccountId !== account.accountId) {
                tellRequesterMachineUseOnce(account, binding.serverIdentityId, receivingMachineId);
            }
        } else if (savedProviderDescribe && recipientTransport && custody) {
            const refusal = readRestrictedRequesterAccountRefusalV1(root, 'account_credentials');
            if (refusal) return refusal;
            let invocation = params.invocation;
            if (!invocation?.requesterPolicy) return failure('requester_account_material_unavailable');
            const recipient = await readRecipient();
            if (!recipient) return failure('content_unavailable');
            try {
                params.signal?.throwIfAborted();
                if (readLocalProviderDescribe) {
                    const { identity } = recipientTransport;
                    if (!identity) return failure('requester_account_material_unavailable');
                    const catalog = await readLocalProviderDescribeCatalog(account, identity, params.signal);
                    if (catalog.status !== 'ready') return { ...failure('provider_catalog_unavailable'),
                        details: { status: catalog.status, ...(catalog.status === 'unavailable' ? { reason: catalog.reason } : {}) } };
                    invocation = attachSavedProviderDescribeV1(invocation, catalog.catalog, savedProviderDescribe);
                }
            } catch (error) {
                if (params.signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
                return parseActionExecuteFailure(error) ?? failure('requester_account_material_unavailable');
            }
            try {
                executionAuthorization = sealManagedControllerActionCodecV1({ authorization: executionAuthorization,
                    material: recipientTransport.material, invocation, ...recipient,
                    accountProofKeys: resolveAccountProofKeys(account.credentials),
                    executorKeyPin: readOpenedExecutorKeyPin(account, executionAuthorization.binding.machineId),
                    randomBytes: getRandomBytes });
            } catch (error) {
                const refused = parseActionExecuteFailure(error);
                if (refused) return refused;
                throw error;
            }
        } else if (projectOpen?.kind === 'copy_once' && !projectOpen.targetManaged && projectOpen.checkout.kind !== 'managed'
            && hasRestrictedProjectCopySourceV1(root)) {
            const sourceRoute = root.workspaceSyncAdmission!.source;
            try {
                const delivery = await checkActionDeliveryInstallationRecipientV1(authorization.data);
                if (!delivery.ok) return projectGuestInstallationRefusalV1(delivery.reason);
                const receiver = await loadInstallationRecipientV1(delivery.verified);
                const sourceRow = await readPublishedMachineAtHome(account, sourceRoute.machineId, params.signal);
                const source = sourceRow && await loadMachineRowRecipientV1(sourceRow);
                if (!source || source.installationId !== sourceRoute.installationId) return failure('admission_unavailable');
                const encrypted = root.accountEncryptionMode === 'e2ee';
                const sourcePin = encrypted && sourceRow
                    ? await readOwnSignInExecutorKeyPin(account, sourceRoute.machineId, params.signal, sourceRow) : undefined;
                if (encrypted && !sourcePin) return failure('requester_account_material_unavailable');
                const { workspaceSyncRows: rows } = await prepareSyncRows(true, true);
                if (!rows) return failure('requester_account_material_unavailable');
                params.signal?.throwIfAborted();
                executionAuthorization = sealVerifiedActionDeliveryV1({ authorization: executionAuthorization,
                    purpose: { kind: 'external_action' }, ...receiver, randomBytes: getRandomBytes,
                    executorKeyPin: readOpenedExecutorKeyPin(account, root.machineId),
                    ...(transportMaterial ? { transportMaterial } : {}),
                    ...(encrypted ? { accountProofKeys: resolveAccountProofKeys(account.credentials) } : {}),
                    restrictedProjectCopy: { request: params.input, rows,
                        receivingInstallation: { machineId: root.machineId, installationId: root.installationId,
                            installationMlDsa65PublicKey: encodeBase64(receiver.installationMlDsa65PublicKey, 'base64url'),
                            installationXWingPublicKey: encodeBase64(receiver.installationXWing.publicKey, 'base64url') },
                        source: { ...source, ...sourceRoute, executorKeyPin: sourcePin } },
                });
            } catch (error) {
                if (params.signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
                return parseActionExecuteFailure(error) ?? failure('requester_account_material_unavailable');
            }
        } else if (!restrictedWorkflow && !foreignSessionSpawn && !scopedDetachedRun && !plainScopedReview
            && custody && (foreignGuest || wake || params.invocation || sharedCopySource)) {
            // The Home admitted it, but this work needs Account content there and no Account key leaves this device.
            if (foreignGuest && custody.accountMode === 'e2ee' && readsAccountContentOnMachineV1(binding.actionId)) {
                const identity = recipientTransport ? recipientTransport.identity
                    : (await readActionAccountWriteAuthority(account, params.signal, 'identity')).identity;
                const refusal = readSessionMachineEncryptionRefusal({ actorAccountId: account.accountId,
                    custodianAccountId: custody.custodian.accountId, accountEncryptionMode: custody.accountMode,
                    enrolled: hasSessionMachineAccountEnrollment(identity), scopedStart: workflowRunBirth !== undefined || encryptedForeignRun });
                if (refusal) return refusal;
            }
            const followUpDelivery = reviewRun?.kind === 'follow_up' && reviewDiscussionId;
            // The ordinary carrier sometimes arrives here with existing Account transport instead of the explicit read carrier.
            // Only reuse its recipient rule when this branch was already going to prepare a sign-in.
            const ordinaryDeploymentDelivery = signedForeign
                && isDeploymentReadOnlyCarrierAdmissionV1(projectDeploymentReadAdmissionV1(binding.actionId, input));
            const receivesSignIn = foreignGuest || params.invocation || sharedCopySource;
            const delivery = authorization.data.installationRecipient?.accessClass === 'full'
                && (followUpDelivery || receivesSignIn && (ordinaryDeploymentDelivery || !signedForeign))
                ? await checkActionDeliveryInstallationRecipientV1(authorization.data) : undefined;
            if (delivery && !delivery.ok) return projectGuestInstallationRefusalV1(delivery.reason);
            const verifiedRecipient = delivery?.ok ? await loadInstallationRecipientV1(delivery.verified) : startRecipient;
            const recipient = verifiedRecipient ?? (receivesSignIn ? await readRecipient() : undefined);
            if (recipient === null) return failure('content_unavailable');
            try {
                let fillPin: Awaited<ReturnType<typeof readSignInPin>>;
                if (params.browserFillAnswer) {
                    const { request } = params.browserFillAnswer;
                    if (wake || !recipient || root.actionId !== APPROVAL_REQUEST_DECIDE_ACTION_ID_V1
                        || request.machineId !== root.machineId || root.accountId !== account.accountId
                        || account.credentialAuthorityKind !== 'account') return failure('installation_key_unbound');
                    if (root.accountEncryptionMode === 'e2ee') {
                        if (signedForeign) {
                            const proof = request.startRecipientProof;
                            if (!proof) return failure('run_start_recipient_unavailable');
                            if (proof.installationId !== root.installationId) return failure('installation_key_mismatch');
                            const { material } = await resolveActionAccountOwnerCrypto(account, params.signal, 'fresh-authority',
                                undefined, { includeContentRoot: true });
                            const admitted = material.contentRoot && readWorkflowRunStartRecipientV1(material.contentRoot,
                                { ...root, runId: request.executionOrigin.runId }, proof.receipt);
                            if (!admitted || admitted.custodianAccountId !== root.custodianAccountId) return failure('installation_key_mismatch');
                            fillPin = admitted.pin;
                        } else {
                            fillPin = await readSignInPin(root.machineId, true);
                            if (!fillPin) return failure('installation_key_unbound');
                        }
                        if (!isInstallationKeyPinnedV1(fillPin, root.machineId, recipient)) return failure('installation_key_mismatch');
                    }
                    account.assertCurrent();
                    params.signal?.throwIfAborted();
                }
                if (reviewRun?.kind === 'follow_up' && reviewDiscussionId) {
                    if (!recipient || root.restrictedTarget || wake) return failure('admission_unavailable');
                    reviewRunKey = await openReviewKey(reviewDiscussionId) ?? undefined;
                    if (!reviewRunKey) return failure('review_record_unavailable');
                }
                // The installation sealer refuses a Home-delivered key that this Account's opened Machine content does not pin.
                if (recipient) {
                    if (httpHeaderRevisions || params.browserFillAnswer) {
                        const settled = await attachRequesterPolicy();
                        if (settled) return settled;
                    }
                    // Where nothing takes the sign-in, the Home makes none and the person's device list names none.
                    const refusal = readRestrictedRequesterAccountRefusalV1(root, 'account_credentials');
                    if (refusal) return refusal;
                    const credentials = await prepareRequesterAccountCredentials(account,
                        { machineId: executionAuthorization.binding.machineId, ownMachine: !foreignGuest }, params.signal, params.freshAccountAuthority?.identity);
                    params.signal?.throwIfAborted();
                    const machineSetupPreset = signedForeign && custody.accountMode === 'e2ee' && !root.restrictedTarget
                        ? await readMachineSetupRequesterPreset(account, binding.actionId, params.input, params.signal) : undefined;
                    if (machineSetupPreset && 'ok' in machineSetupPreset) return machineSetupPreset;
                    const syncRows = await prepareSyncRows(signedForeign || Boolean(sharedCopySource));
                    const startsScopedWork = scopedRunWork && root.actionId === EXECUTION_RUN_START_ACTION_ID_V1
                        || workflowRunBirth !== undefined;
                    const scopedWorkEncryption = (startsScopedWork || scopedRunWork) && signedForeign
                        ? (await account.resolveAccountEncryption(params.signal)).encryption : null;
                    const scopedWorkKeys = await scopedWorkEncryption?.readScopedWorkProofKeys({ homeId: root.serverIdentityId,
                        accountId: root.accountId, installationId: root.installationId }, params.signal, !startsScopedWork && workProof.includeHistory) ?? [];
                    if (!startsScopedWork) workProof.includedCurrentKey = scopedWorkKeys.length > 0;
                    let browserAnswer: Extract<RequestedSecretAnswerV1, { kind: 'browser_fill' }> | undefined;
                    try {
                        if (params.browserFillAnswer) {
                            const { request, artifactId, requestId, readValue } = params.browserFillAnswer;
                            const opened = await readValue(root.custodianAccountId);
                            if (typeof opened !== 'string') return opened;
                            browserAnswer = { kind: 'browser_fill', value: opened, request, artifactId, requestId };
                        }
                        const sealInput = { authorization: executionAuthorization,
                        ...(startsScopedWork ? { guestWorkKey: scopedWorkKeys[0] } : { guestWorkProofKeys: scopedWorkKeys }),
                        credentials, purpose: { kind: 'external_action' as const }, ...(transportMaterial ? { transportMaterial } : {}),
                        ...syncRows,
                        ...(machineSetupPreset ? { machineSetupPreset } : {}),
                        ...(syncRows.workspaceSyncRows ? { workspaceSyncOpenInput: params.input } : {}),
                        ...(workflowRunBirth ? { workflowRunBirth } : {}), ...(workflowRunSources ? { workflowRunSources } : {}), ...(runSignIns ? { runSignIns } : {}),
                        ...(workflowReplaySourceKey ? { workflowReplaySourceKey } : {}),
                        ...(reviewRunKey ? { reviewRunKey } : {}), ...(roundRoles ? { reviewRoles: roundRoles } : {}),
                        ...(browserAnswer ? { secretAnswer: browserAnswer } : params.secretAnswer ? { secretAnswer: params.secretAnswer } : {}),
                        ...recipient, randomBytes: getRandomBytes,
                        executorKeyPin: fillPin ?? params.executorKeyPin ?? await readSignInPin(executionAuthorization.binding.machineId, !foreignGuest),
                        ...(foreignGuest && (params.browserFillAnswer || !syncRows.workspaceSyncRows) ? {} : { accountProofKeys: resolveAccountProofKeys(account.credentials,
                            (custody.accountMode === 'plain' && isEncryptedSessionHere(account, spawnInput?.sourceContext?.sourceSessionId))
                            || (custody.accountMode === 'e2ee' && accountCrypto?.kind === 'account_owner' && readAccountE2eeCustody(account.credentials) === 'historical')
                                ? 'historical' : 'active') }),
                        ...(params.invocation ? { invocation: params.invocation } : {}) };
                        executionAuthorization = verifiedRecipient
                            ? sealVerifiedActionDeliveryV1({ ...sealInput, ...verifiedRecipient })
                            : sealExternalActionRequesterAccountContextV1(sealInput);
                    } finally {
                        if (browserAnswer) browserAnswer.value = '';
                        for (const key of scopedWorkKeys) key.fill(0);
                    }
                }
                if (wake?.target.controller && !(wake.accessClass === 'full' && wake.controllerUsesInstalledSignIn)) {
                    const controllerMachineId = wake.target.controller.machineId;
                    const ownController = readManagedFiniteWakeControllerOwnerAccountIdV1(executionAuthorization) === account.accountId;
                    const credentials = await prepareRequesterAccountCredentials(account,
                        { machineId: controllerMachineId, ownMachine: ownController }, params.signal, params.freshAccountAuthority?.identity);
                    params.signal?.throwIfAborted();
                    const wakeSealInput = { authorization: executionAuthorization,
                        credentials, purpose: { kind: 'managed_finite_wake' as const, target: wake.target }, randomBytes: getRandomBytes,
                        ...(wakeDisclosure ? {} : { accountProofKeys: resolveAccountProofKeys(account.credentials) }),
                        executorKeyPin: await readSignInPin(controllerMachineId, ownController),
                        ...(params.invocation ? { invocation: params.invocation } : {}) };
                    executionAuthorization = wakeDelivery?.ok
                        ? sealVerifiedActionDeliveryV1({ ...wakeSealInput, ...await loadInstallationRecipientV1(wakeDelivery.verified) })
                        : sealExternalActionRequesterAccountContextV1({ ...wakeSealInput, ...await loadInstallationKeysV1(wake) });
                }
            } catch (error) {
                // Nothing left this device, so a link it already wrote down is taken back.
                await settleSync({ ...failure('cancelled'), effectAttempted: false });
                if (params.signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
                const refused = parseActionExecuteFailure(error);
                if (refused) return refused;
                throw error;
            }
            if (foreignGuest) tellRequesterMachineUseOnce(
                account, binding.serverIdentityId, receivingMachineId,
            );
            if (wakeDisclosure && wake?.target.controller) {
                tellRequesterMachineUseOnce(account, binding.serverIdentityId, wake.target.controller.machineId);
            }
        }
        if (sessionStartCopy && copySource) {
            const admitted = readSessionCopyAdmissionV1(root);
            if (!admitted || admitted.source.machineId !== sourceMachineId
                || presentWorkflowCopy && (!sameStrictJsonValue(root.target, binding.target)
                    || root.machineId !== sessionStartCopy.target.machineId)) return failure('admission_unavailable');
            try {
                const receiver = await readRecipient();
                const source = await loadMachineRowRecipientV1(copySource);
                if (!receiver || !source || source.installationId !== admitted.source.installationId) return failure('admission_unavailable');
                const encrypted = root.accountEncryptionMode === 'e2ee';
                const sourcePin = encrypted ? await readOwnSignInExecutorKeyPin(account, admitted.source.machineId, params.signal, copySource) : undefined;
                const receiverPin = !encrypted ? undefined : presentWorkflowCopy && root.accountId === root.custodianAccountId
                    ? await readSignInPin(root.machineId, true)
                    : readOpenedExecutorKeyPin(account, root.machineId);
                const seal = sealSessionStartCopySourceV1({ authorization: executionAuthorization, scope: sessionStartCopy,
                    receivingInstallation: { machineId: root.machineId, installationId: root.installationId,
                        installationMlDsa65PublicKey: encodeBase64(receiver.installationMlDsa65PublicKey, 'base64url'),
                        installationXWingPublicKey: encodeBase64(receiver.installationXWing.publicKey, 'base64url') },
                    receiver: { ...receiver, executorKeyPin: receiverPin },
                    source: { ...source, ...admitted.source, executorKeyPin: sourcePin },
                    ...(encrypted ? { accountProofKeys: resolveAccountProofKeys(account.credentials) } : {}), randomBytes: getRandomBytes });
                executionAuthorization = { ...executionAuthorization, sessionProjectFilesSource: seal };
            } catch (error) {
                if (params.signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
                return parseActionExecuteFailure(error) ?? failure('requester_account_material_unavailable');
            }
        }
        // Relay only the admitted envelope and authorization. Mint-only operands have already
        // served their request and would be rejected if carried into the relay.
        if (params.onHandoffRecapFrame) {
            if (!executionAuthorization.binding.handoffAdmission?.recap) return failure('admission_unavailable');
            recapAuthorization = signedAuthorization;
        }
        request = { v: 1, machineId: mintRequest.machineId, envelope: mintRequest.envelope, executionAuthorization } satisfies ExternalActionExecutionAuthorizationRequestV1;
        account.assertCurrent();
        params.signal?.throwIfAborted();
    }
    if (params.onHandoffRecapFrame && !recapAuthorization) return failure('admission_unavailable');
    const recapReceiver = recapAuthorization && params.onHandoffRecapFrame
        ? { authorization: recapAuthorization, receive: params.onHandoffRecapFrame } : undefined;
    const collectionReceiver = answerCollectionQuery && (envelope.v === 1 || transportMaterial)
        ? { answer: answerCollectionQuery, content: envelope.v === 2 && transportMaterial
            ? { mode: 'e2ee' as const, cipher: createExternalActionContinuationCipherV2(envelope, transportMaterial, getRandomBytes) }
            : { mode: 'plain' as const } } : undefined;
    if ((params.onHostResourceFrame || recapReceiver || collectionReceiver) && binding.target.kind === 'machine') {
        const receive = params.onHostResourceFrame;
        const machineId = binding.target.machineId;
        return await withActionAccountRequestSignal(account, params.signal, signal =>
            runWithServerRequestAuthorityForServerAccountScope<ActionExecuteResult>({ scope: account.accountLifetime.scope,
                activeRequest: account.request, ...(signal ? { signal } : {}) }, async authority => {
                const socket = await createEphemeralServerSocketClient({
                    ...createScopedSocketConnectParams(authority.context, authority.transferCarrierCustody), ...(signal ? { signal } : {}),
                });
                try {
                    account.assertCurrent();
                    const final = await callSocketRpc<unknown>({ origin: uiRequestOrigin(ACTION_REQUEST_ORIGIN, binding.requestId), socket, randomBytes: getRandomBytes,
                        target: { kind: 'machine', id: machineId },
                        method: recapReceiver || collectionReceiver ? EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1 : RPC_METHODS.DAEMON_PLUGIN_UI_HOST_RESOURCE_FOLLOW,
                        params: request, content: { mode: 'plain' }, timeoutMs: null, signal,
                        ...(collectionReceiver ? { continuationContent: collectionReceiver.content, onIssued: params.onTransportIssued } : {}),
                        onContinuation: async raw => {
                            account.assertCurrent();
                            signal?.throwIfAborted();
                            if (collectionReceiver) return await collectionReceiver.answer(raw, signal);
                            const result = readSuccessfulResponse(raw);
                            if (!result.ok) throw new Error(result.errorCode);
                            if (recapReceiver) return await recapReceiver.receive(
                                SessionHandoffRecapFrameV1Schema.parse(result.result), recapReceiver.authorization);
                            receive?.(result.result);
                            return null;
                        } });
                    return await settleSync(readSuccessfulResponse(final));
                } catch (error) {
                    signal?.throwIfAborted();
                    return failure(readRpcErrorCode(error) ?? 'target_unavailable');
                } finally { socket.disconnect(); }
            }));
    }
    const retainsEffectReceipt = isActionEffectResult(getActionSpec(ActionIdSchema.parse(binding.actionId)).sideEffectClass);
    const path = `/v1/actions/${binding.actionId}`;
    const body = JSON.stringify(request);
    const ownerWrap = restrictedSessionBirth?.dataEncryptionKey;
    if (params.checkMemberStartOpen) {
        const withdrawal = await params.checkMemberStartOpen();
        if (withdrawal) return withdrawal;
        account.assertCurrent();
    }
    // The issuing credential owns recovery even if its reply arrives after retirement.
    const scopedStartLifetime = scopedStartRecovery && ownerWrap ? captureServerCredentialAccountScopeLifetime({
        kind: 'bound',
        scope: account.accountLifetime.scope,
        credentialKey: resolveAuthCredentialsScopeKey(account.credentials),
    }) : undefined;
    let receipt = await issue(account, params.signal, params.onTransportIssued);
    if (binding.actionId === REVIEW_START_ACTION_ID_V1 && !receipt.ok && receipt.effectAttempted !== false
        && isActionOutcomeUnknownErrorCodeV1(receipt.errorCode)
        && !params.signal?.aborted && account.accountLifetime.isCurrent()) {
        // Ask for the same admitted Review with the exact envelope the Home already received.
        const recovered = await issue(account, params.signal).catch((error: unknown) => {
            if (params.signal?.aborted) return receipt;
            throw error;
        });
        if (recovered.ok || recovered.effectAttempted !== false && recovered.errorCode !== invalid
            && !isActionOutcomeUnknownErrorCodeV1(recovered.errorCode)) receipt = recovered;
    }
    const initial = await settleSync(receipt);
    if (params.onLostRolloutResponse && isDeploymentRolloutActionIdV1(binding.actionId)
        && !initial.ok && initial.effectAttempted !== false && isActionOutcomeUnknownErrorCodeV1(initial.errorCode)) {
        // Reuse the issued envelope, including its confirmation when this was the confirmed press.
        params.onLostRolloutResponse(async signal => {
            account.assertCurrent();
            signal.throwIfAborted();
            return settleSync(await issue(account, signal));
        });
    }
    if (scopedStartRecovery && scopedStartLifetime && !initial.ok && initial.effectAttempted !== false
        && isActionOutcomeUnknownErrorCodeV1(initial.errorCode)) {
        if (!scopedStartLifetime.isCurrent()) return initial;
        let publishing: Promise<ActionExecuteResult> | undefined;
        const resume = (current: LazyActionAccountContext, session: ManualSpawnCommittedSession | null, signal?: AbortSignal): Promise<ActionExecuteResult> => {
            // After a confirmed miss, resend the original sealed request and look up any accepted birth.
            publishing ??= (session
                ? publishAcceptedSpawn(acceptedScopedStart(session.id), current, signal, async () => session)
                : issue(current, signal, undefined, scopedStartRecovery.readCommittedSession))
                .then(result => {
                    if (!signal?.aborted && (result.ok || !isActionOutcomeUnknownErrorCodeV1(result.errorCode))) release();
                    return result;
                }).finally(() => { publishing = undefined; });
            return publishing;
        };
        const release = retainManualSpawnPublication(scopedStartRecovery.attempt, scopedStartLifetime, resume);
        let session: ManualSpawnCommittedSession | null;
        try {
            session = await scopedStartRecovery.readCommittedSession(account);
        } catch {
            return initial;
        }
        // Publish our accepted birth before the startup operation is joined.
        if (session && readManualSpawnPublication(scopedStartRecovery.attempt) === resume) {
            return resume(account, session, params.signal);
        }
    }
    if (databaseFindingAlertsInactive && initial.ok
        && (DaemonLocalServiceLauncherStartResponseV1Schema.safeParse(initial.result).data?.status === 'succeeded'
            || LocalServiceActionResultV1Schema.safeParse(initial.result).data?.status === 'succeeded'
            || ActionApprovalRequestCreatedResultAnswerSchema.safeParse(initial.result).success)) {
        account.assertCurrent();
        params.signal?.throwIfAborted();
        Modal.alert(t('workflows.problem.databaseFindingAlertsInactive'));
    }
    const recovery = params.responseRecovery;
    if (recovery && !retainedSessionKey && !initial.ok && isActionOutcomeUnknownErrorCodeV1(initial.errorCode)) {
        const artifactId = deriveAccountScopedArtifactIdV1(binding.accountId, deriveApprovalRequestSourceIdFromIdentityV1({
            homeId: binding.serverIdentityId, accountId: binding.accountId, requesterId: binding.accountId,
            requestId: binding.requestId, actionId: binding.actionId, target: binding.target,
        }));
        recovery.resume = async ports => {
            const current = ports.account;
            current.assertCurrent();
            ports.signal?.throwIfAborted();
            if (current.accountId !== binding.accountId || current.serverIdentityId !== binding.serverIdentityId
                || current.credentialAuthorityKind !== 'account') return failure('action_account_scope_changed');
            // A lost response is no evidence that Home missed the press. Recover
            // the exact admitted Ask or native result before rejoining its request.
            const admitted = await ports.readApproval(artifactId, binding.requestId);
            if (admitted) return settleSync(await publishAcceptedSpawn(admitted, current, ports.signal));
            if (binding.target.kind === 'machine' && ports.readOperation) {
                const recorded = await ports.readOperation(binding.target.machineId, binding.requestId, initial);
                if (recorded !== initial) return settleSync(await publishAcceptedSpawn(recorded, current, ports.signal));
            }
            current.assertCurrent();
            ports.signal?.throwIfAborted();
            if (candidateAuthorization) ports.onDeploymentCandidateAuthorized?.(candidateAuthorization);
            return settleSync(await issue(current, ports.signal));
        };
    }
    return initial;

    async function recoverMoveAcceptance(
        current: LazyActionAccountContext, machineId: string, sessionId: string, missing: ActionExecuteFailure, signal?: AbortSignal,
    ): Promise<ActionExecuteResult> {
        // The daemon records the destination before it waits for the App's grants.
        // Recover that receipt from the original start, even while it is still running.
        const { observeActionOperationByRequestId } = await import('@/sync/domains/actionOperations/observeActionOperationByRequestId');
        const matchesMove = (operation: ActionOperationSnapshotV1) =>
            operation.domainRef?.kind === 'spawnAttempt' && operation.domainRef.destinationSessionId === sessionId;
        const operation = await withActionAccountRequestSignal(current, signal, ownedSignal => observeActionOperationByRequestId({
            serverId: current.serverId, accountId: current.accountId, machineId, signal: ownedSignal,
            requestIdentity: { actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, requestId: binding.requestId },
            requesterScopedLookup: true, waitForPublication: false, stopAt: matchesMove,
        }));
        current.assertCurrent();
        signal?.throwIfAborted();
        if (!operation) return missing;
        const terminal = readActionOperationTerminalResultV1(operation);
        if (terminal && (!terminal.ok || matchesMove(operation))) return terminal;
        if (terminal || !matchesMove(operation)) return missing;
        return acceptedMove(sessionId, { serverId: current.serverId, machineId, operationId: operation.operationId });
    }

    async function publishAcceptedSpawn(
        result: ActionExecuteResult,
        current: LazyActionAccountContext,
        signal?: AbortSignal,
        readCommittedSession?: RecoverScopedSessionStart['readCommittedSession'],
    ): Promise<ActionExecuteResult> {
        const authorization = spawnAuthorization;
        const installation = authorization?.installationRecipient;
        if (!authorization || !installation || !result.ok) return result;
        const receipt = SessionSpawnNewResultV1AnswerSchema.safeParse(result.result);
        if (!receipt.success || receipt.data.type !== 'pending' || receipt.data.outcome !== 'accepted' || !receipt.data.sessionId) return result;
        const { sessionId } = receipt.data;
        if (readCommittedSession) {
            let session: ManualSpawnCommittedSession | null;
            try {
                session = await readCommittedSession(current);
            } catch {
                return failure('outcome_unknown');
            }
            if (session?.id !== sessionId) return failure('outcome_unknown');
            // Another window committed this Session with its own key. Join its Start.
            if (session.dataEncryptionKey !== ownerWrap) return result;
        }
        try {
            await withActionAccountRequestSignal(current, signal, async publishSignal => {
                current.assertCurrent();
                publishSignal?.throwIfAborted();
                const overlay = spawnInput?.secretReferenceOverlay;
                const selection = overlay ? readRestrictedSpawnSavedSecretSelectionV1(overlay) : [];
                if (!selection) throw new Error('Expected revision-pinned Saved Secrets for the installed Session');
                const values = startSecrets;
                const skills = startSkills;
                const project = startProject;
                await publishRestrictedSpawnSessionV1({
                    authorization, installation, sessionId,
                    dataKey: restrictedSessionDataKey, createSessionCipher: createSessionDataKeyCipher, randomBytes: getRandomBytes,
                    checkCurrent: () => { current.assertCurrent(); publishSignal?.throwIfAborted(); },
                    teamCredentialBindings: teamPicks.map(({ pick }) => pick),
                    selected: [...selection.map(({ ref, credential }) => ({ credential, open: async () => {
                        const revision = credential.resourceRevision;
                        const material = await readSavedSecretReferenceInContext(current, ref, publishSignal,
                            { expectedRevision: revision, requireManage: false });
                        // Without an answer the secret may still be usable, so this start stays unconfirmed.
                        if (!material.ok && material.failure?.retryable) throw new Error('Saved Secret read got no answer');
                        return material.ok && material.revision === revision ? { kind: 'savedSecret' as const, value: material.value } : null;
                    } })), ...(values || crewStarts || runOwnAgents ? [{ credential: { kind: 'startEnvironment' as const },
                        open: async () => ({ kind: 'startEnvironment' as const, values: values ?? {}, crewStarts, runOwnAgents }) }] : []),
                    ...(skills ? [{ credential: { kind: 'startSkills' as const },
                        open: async () => ({ kind: 'startSkills' as const, skills: [...skills] }) }] : []),
                    ...(project ? [{ credential: { kind: 'startProject' as const },
                        open: async () => ({ kind: 'startProject' as const, project }) }] : []),
                    ...lentConnectedServices, ...(helperLoans?.grants ?? []), ...teamPicks.flatMap(({ direct }) => direct ? [direct] : []).map(({ credential, use }) => ({ credential, open: async () => {
                        const teamMaterial = createUiTeamDirectMaterialClient({ request: current.request, accountMode: authorization.binding.accountEncryptionMode,
                            readOwnerMaterial: async () =>
                            // The Team seals to this Account's newest key even while one of its older computers still keeps it on the older writing format.
                            (await resolveActionAccountOwnerCrypto(current, publishSignal, 'fresh-authority', undefined, { includeContentRoot: true })).material });
                        const opened = await teamMaterial.open({ teamId: credential.teamId, resourceId: credential.resourceId,
                            consumer: { kind: 'session' as const, sessionId }, ...use,
                            ...(publishSignal ? { signal: publishSignal } : {}) });
                        if (opened.ok) return { kind: 'teamCredential' as const, payload: opened.payload };
                        const teamCredential = 'operationError' in opened
                            ? projectTeamDirectMaterialReconnectDenialV1(credential.resourceId, opened.operationError) : undefined;
                        throw new PluginError({ code: 'operationError' in opened ? opened.operationError.error : teamCredentialRefusalCodeV1(opened.reason),
                            message: 'Shared credential material is unavailable', ...(teamCredential ? { details: { teamCredential } } : {}) });
                    } }))],
                    request: async (method, path, body, publicationHeaders) => {
                        const response = await current.request(path, { method, headers: { ...headers, ...publicationHeaders },
                            body: JSON.stringify(body), signal: publishSignal }, { includeAuth: true, retry: 'none' });
                        const responseBody: unknown = await response.json();
                        return { status: response.status, ok: response.ok, body: responseBody };
                    },
                });
            });
            return result;
        } catch (error) {
            if (isActionAccountScopeChangedError(error)) return failure('action_account_scope_changed');
            signal?.throwIfAborted();
            const publicationFailure = projectRestrictedSpawnPublicationFailureV1(error, sessionId);
            if (!isActionOutcomeUnknownErrorCodeV1(publicationFailure.errorCode)) return publicationFailure;
            return withActionFailureDiagnostic(publicationFailure,
                { phase: 'external_action.session_birth.publish', causeKind: 'incomplete', error });
        }
    }

    async function issue(
        current: LazyActionAccountContext,
        signal?: AbortSignal,
        onIssued?: () => void,
        readCommittedSession?: RecoverScopedSessionStart['readCommittedSession'],
    ): Promise<ActionExecuteResult> {
        const init = { method: 'POST', headers, body, signal };
        let issued = false;
        // After the approved reset is sent, Cancel Wait detaches only the waiting screen.
        // The captured Account still owns the request and its eventual receipt.
        const waitSignal = binding.actionId === CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1
            && params.invocation?.surface === 'ui' && params.invocation.presentUserConfirmation ? signal : undefined;
        let stopWaiting: (() => void) | undefined;
        const stopped = waitSignal ? new Promise<ActionExecuteResult>(resolve => {
            stopWaiting = () => resolve(failure('outcome_unknown'));
        }) : undefined;
        const options = { includeAuth: true, retry: 'none' as const,
            requestOrigin: ACTION_REQUEST_ORIGIN, requestTraceId: binding.requestId,
            ...(params.timeoutMs === undefined ? {} : { timeoutMs: params.timeoutMs }),
            onIssued: () => {
                issued = true;
                if (stopWaiting && waitSignal) {
                    if (waitSignal.aborted) stopWaiting();
                    else waitSignal.addEventListener('abort', stopWaiting, { once: true });
                }
                onIssued?.();
            },
        };
        let result: ActionExecuteResult;
        try {
            const receipt = retainsEffectReceipt
                ? current.requestEffectReceipt(path, init, options, readResponse)
                : withActionAccountRequestSignal(current, signal, ownedSignal =>
                    current.request(path, { ...init, signal: ownedSignal }, options).then(readResponse));
            result = await (stopped ? Promise.race([receipt, stopped]) : receipt);
        } catch (error) {
            if (retainsEffectReceipt && !issued) {
                const refused = parseActionExecuteFailure(error);
                if (refused) return { ...refused, effectAttempted: false };
            }
            // The HTTP owner can confirm whether it dispatched the effect. Only a dispatched write needs reconciliation.
            const code = retainsEffectReceipt && issued ? 'outcome_unknown' : readServerUnreachableFetchCode(error);
            if (code) {
                result = withActionFailureDiagnostic({ ...failure(code),
                    ...(retainsEffectReceipt && !issued ? { effectAttempted: false } : {}),
                    failureCause: projectActionFailureCauseV1(error, 'external_action.http.execute'),
                }, { phase: 'external_action.http.execute', causeKind: 'incomplete', error });
            } else if (error instanceof ServerFetchWriteTimeoutError) {
                return { ...failure('admission_unavailable'), ...(retainsEffectReceipt ? { effectAttempted: false } : {}) };
            } else {
                throw error;
            }
        } finally {
            if (stopWaiting) waitSignal?.removeEventListener('abort', stopWaiting);
        }
        if (foreignGuest && params.accountMode === 'e2ee' && binding.actionId === WORKFLOW_DEFINITION_LIST_ACTION_ID_V1
            && binding.target.kind === 'machine' && WorkflowDefinitionListRequestV1Schema.safeParse(input).data?.repositoryOnly) {
            const workspaceRefId = binding.target.project?.workspaceRefId;
            const folder = params.invocation?.requesterPolicy?.projectRows?.workspaceRefs.find(ref => ref.id === workspaceRefId);
            if (folder) return applyRepositoryWorkflowCatalogConsentOnDevice(current, folder, result, signal);
        }
        const move = spawnAuthorization?.binding.movesSession;
        if (issued && move && spawnAuthorization?.installationRecipient && !result.ok && result.effectAttempted !== false
            && isActionOutcomeUnknownErrorCodeV1(result.errorCode)) {
            result = await recoverMoveAcceptance(current, spawnAuthorization.binding.machineId, move.sessionId, result, signal);
        }
        return publishAcceptedSpawn(result, current, signal, readCommittedSession);
    }

    async function readResponse(response: Response): Promise<ActionExecuteResult> {
        let payload: unknown;
        // The effect receipt is the complete body. Losing it after headers leaves issuance uncertain.
        const receiptBody = retainsEffectReceipt ? await response.text() : undefined;
        try {
            if (response.status === 502 || receiptBody !== undefined) {
                // The Home deliberately sends no envelope after losing the daemon's acknowledgement.
                const body = receiptBody ?? await response.text();
                if (isExternalActionSubmittedUnknownHttpResponse(response.status, body)) return failure('outcome_unknown');
                payload = JSON.parse(body);
            } else {
                payload = await response.json();
            }
        } catch (error) {
            const cause = projectActionFailureCauseV1(error, 'external_action.http.response');
            if (!response.ok) {
                // An intermediary can answer after Home dispatched the effect.
                const code = retainsEffectReceipt ? 'outcome_unknown' : SERVER_UNREACHABLE_ERROR_CODE;
                return { ...failure(code), failureCause: { ...cause, httpStatus: response.status } };
            }
            return withActionFailureDiagnostic({ ...failure(invalid), failureCause: cause },
                { phase: 'external_action.http.response', causeKind: 'incomplete', error });
        }
        if (!response.ok) {
            const refusal = ExternalActionHttpErrorSchema.safeParse(payload);
            // Only the authenticated pre-open error contract proves that no Action
            // ran. An invalid or differently bound reply cannot settle an issued request.
            if (!refusal.success || 'requestId' in refusal.data && refusal.data.requestId !== undefined
                && refusal.data.requestId !== envelope.requestId) return failure(invalid);
            const result = projectExternalActionHttpFailureV1(refusal.data);
            const classified = isActionOutcomeUnknownErrorCodeV1(result.errorCode) ? result : { ...result, effectAttempted: false };
            // Protected requests adopt diagnostic/managed receipts only when their
            // existing outer correlation binds them to this invocation.
            if (envelope.v === 2 && !('requestId' in refusal.data && refusal.data.requestId === envelope.requestId)
                && ('diagnostic' in refusal.data || 'managedAdmission' in refusal.data)) {
                const { details: _details, ...uncorrelated } = classified;
                return uncorrelated;
            }
            return classified;
        }
        return readSuccessfulResponse(payload);
    }

    function readSuccessfulResponse(payload: unknown): ActionExecuteResult {
        const execution = envelope.v === 2 && material
            ? openExternalActionResponseV2({ envelope: payload, binding: invocationBinding, material, request: envelope,
                onPluginChanges: changes => { if (pluginData) pluginData.changes = changes; } }) ?? failure(invalid)
            : readPlainResponse(payload, binding.actionId, envelope.requestId, invalid);
        return params.resourceContinuation ? execution : readMachineActionAnswerV1(binding.actionId, execution, envelope.requestId);
    }
    } finally {
        retainedSessionKey?.fill(0);
    }
}

function isReviewCountInvocation(actionId: string, input: unknown): boolean {
    if (actionId !== ACTION_INVOKE_ACTION_ID_V1) return false;
    const parsed = ActionInvokeInputSchema.safeParse(input);
    return parsed.success && isOwnSessionReviewCountActionV1(parsed.data.action);
}

type OriginalAccountMachineActionParams = DeploymentReviewTransport & ScopedSessionStartRecovery & Readonly<{
    foregroundCreationSetup?: ForegroundManagedCreationSetup;
    sentRequest?: UiActionSentRequest;
    acquiredWorkflowComputer?: true;
    account: LazyActionAccountContext;
    actionId: ExternalActionEncryptionBindingV2['actionId'];
    requestId: string;
    machineId: string;
    machineTarget?: Extract<ExternalActionEncryptionBindingV2['target'], { kind: 'machine' }>;
    sessionTarget?: Extract<ExternalActionEncryptionBindingV2['target'], { kind: 'session' }>;
    restrictedShellSessionId?: string;
    activeSessionId?: string;
    reviewCountSessionId?: string;
    reviewEngineDiscoverySessionId?: string;
    input: unknown;
    authority?: ActionRequiredAuthority;
    handoffAdmission?: ExternalActionRequestEnvelopeV2['handoffAdmission'];
    actionCaller?: ActionExecutorContext['actionCaller'];
    /**
     * The full input when only another person's Machine needs more than `input`: asked for once custody is
     * known to be foreign, so that extra travels only in the box sealed to that Machine's installation.
     */
    foreignCustodyInput?: (signal: AbortSignal | undefined, custodianAccountId: string) => Promise<Readonly<{ input: unknown;
        approvedAsk?: ApprovedAskForForeignMachine; approvedAction?: CarriedAskV1['approvedAction']; secretAnswer?: RequestedSecretAnswerV1 }> | ActionExecuteFailure | null>;
    browserFillAnswer?: OriginalAccountActionTransportParams['browserFillAnswer'];
    answerOnOwnRestrictedMachine?: () => Promise<ActionExecuteResult>;
    executorKeyPin?: InstallationKeyPinV1;
    /** The current mounted host retained this binding on the contributed dispatch. */
    pluginInvocation?: ExternalActionRequestEnvelopeV2['pluginInvocation'];
    signal?: AbortSignal;
    timeoutMs?: number;
    invocation?: ExternalActionRequesterInvocationV1;
    requesterContext?: ActionExecutorContext;
    readCrewLeadMemory?: ActionExecutorContext['readCrewLeadMemory'];
    nativeServiceStartApproval?: ActionExecutorContext['nativeServiceStartApproval'];
    reviewedChild?: ReviewedActionChildHttpProofV1;
    resourceContinuation?: Parameters<typeof sealExternalActionRequestV2>[0]['resourceContinuation'];
    reservedDiscussionParticipantLaunch?: ActionExecutorContext['reservedDiscussionParticipantLaunch'];
    managedContinuation?: ExternalActionExecutionAuthorizationRequestV1['managedContinuation'];
    /** The Discussion of the Run a new round continues; its request names only the Run. */
    reviewDiscussionId?: string;
    /** The previous reviewer's choice, opened here with the requester's Account key. */
    reviewNewRoundChoicesReceipt?: string;
    runResumeReceipt?: string;
    attachedReviewChoicesReceipt?: string;
    runResumeModelSelection?: PersonalSessionModelRef;
    /** The retained Run choice, read only after Home custody selects the scoped loan. */
    readScopedRunContinuationSelection?: (mode: 'plain' | 'e2ee') => Promise<
        NonNullable<OriginalAccountActionTransportParams['scopedRunContinuationSelection']> | ActionExecuteFailure>;
    /** The requester's evaluated Before rules; the Home signs them into an encrypted Restricted start. */
    restrictedSpawnBeforeActionSelection?: ExternalActionExecutionAuthorizationRequestV1['restrictedSpawnBeforeActionSelection'];
    startsWithoutSignIn?: ExternalActionExecutionAuthorizationRequestV1['startsWithoutSignIn'];
    restrictedStartWorkDepth?: number;
    checkMemberStartOpen?: () => Promise<ActionExecuteFailure | undefined>;
    mountedAgentAccountSettings?: MountedAgentAccountSettingsSource;
    agentAccountSettingsNearerLayers?: Parameters<typeof prepareBorrowedAgentAccountSettings>[0]['nearer'];
    movesSession?: MovedSessionStart;
    copiesSession?: CopiedSessionStart;
    machineServiceLogsGeneration?: Parameters<typeof sealExternalActionRequestV2>[0]['machineServiceLogsGeneration'];
    registryThemeContent?: Parameters<typeof sealExternalActionRequestV2>[0]['registryThemeContent'];
    serviceDatabaseFinding?: Parameters<typeof sealExternalActionRequestV2>[0]['serviceDatabaseFinding'];
    /** The requester disclosure the person confirmed for this foreign Workflow start; sent on the mint, never recomputed. */
    workflowRequesterDisclosure?: NonNullable<ExternalActionExecutionAuthorizationRequestV1['workflowRequesterConfirmation']>['requesterDisclosure'];
    /** The Workflow files the person has just agreed to for this start, by path. */
    agreedWorkflowFiles?: Readonly<Record<string, string>>;
    onTransportIssued?: () => void;
    /** Marks a successful signed Machine reply under this Account's own custody. */
    onOwnMachineAcknowledged?: () => void;
    onHostResourceFrame?: HostResourceFrameReceiver;
    onHandoffRecapFrame?: HandoffRecapReceiver;
}>;

/** Every original Account Machine ingress carries the same mounted plugin provenance. */
export function resolveOriginalAccountPluginInvocation(caller: ActionExecutorContext['actionCaller']):
    Readonly<{ ok: true; pluginInvocation?: ExternalActionRequestEnvelopeV2['pluginInvocation'] }> | ActionExecuteFailure {
    if (caller?.kind !== 'plugin') return { ok: true };
    if (!caller.contributionLocalId || !caller.occurrenceId || !caller.sourceCustody) {
        return failure('plugin_mounted_caller_unavailable');
    }
    const binding = {
        pluginId: caller.pluginId, contributionLocalId: caller.contributionLocalId, occurrenceId: caller.occurrenceId,
        sourceCustody: caller.sourceCustody,
        ...(caller.pluginVersion === undefined ? {} : { pluginVersion: caller.pluginVersion }),
        ...(caller.materialization ? { materializationRef: caller.materialization } : {}),
    };
    return { ok: true, pluginInvocation: caller.mountedInvocationKind === 'clientPluginAction'
        ? { kind: 'clientPluginAction', clientActionBinding: binding }
        : { kind: 'mountedPluginSurface', mountedBinding: binding } };
}

/** Project a UI-local profile alias in an Action input to this Home's portable identity before wire sealing. */
export function projectPortableActionHomeInput(
    input: unknown,
    account: Readonly<{ serverId: string; serverIdentityId?: string }>,
): unknown {
    const { serverId, serverIdentityId } = account;
    if (!serverIdentityId || !input || typeof input !== 'object' || Array.isArray(input)) return input;
    const record = input as Readonly<Record<string, unknown>>;
    const needsPortableHome = (value: unknown) => typeof value === 'string' && value !== serverIdentityId
        && areServerProfileIdentifiersEquivalent(value, serverId);
    const rootHome = needsPortableHome(record.serverId);
    const machineTarget = record.machine === undefined ? undefined : MachineTargetV1Schema.safeParse(record.machine);
    const machine = machineTarget?.success && needsPortableHome(machineTarget.data.serverId)
        ? { ...machineTarget.data, serverId: serverIdentityId } : undefined;
    // Project Open names the Home again in the source checkout it selects; the protocol requires both to agree.
    const sourceRecord = record.source && typeof record.source === 'object' && !Array.isArray(record.source)
        ? record.source as Readonly<Record<string, unknown>> : undefined;
    const checkout = sourceRecord?.checkout && typeof sourceRecord.checkout === 'object' && !Array.isArray(sourceRecord.checkout)
        ? sourceRecord.checkout as Readonly<Record<string, unknown>> : undefined;
    const source = sourceRecord?.kind === 'environment' && needsPortableHome(sourceRecord.serverId)
        ? { ...sourceRecord, serverId: serverIdentityId }
        : sourceRecord && checkout && needsPortableHome(checkout.serverId)
            ? { ...sourceRecord, checkout: { ...checkout, serverId: serverIdentityId } } : undefined;
    return rootHome || machine || source
        ? { ...record, ...(rootHome ? { serverId: serverIdentityId } : {}), ...(machine ? { machine } : {}), ...(source ? { source } : {}) }
        : input;
}

export function executeOriginalAccountMachineAction(params: OriginalAccountMachineActionParams & Readonly<{ foreignTargetOnly: true }>): Promise<ActionExecuteResult | null>;
export function executeOriginalAccountMachineAction(params: OriginalAccountMachineActionParams): Promise<ActionExecuteResult>;
/** A stopped Machine is valid; foreign custody uses the incumbent private requester carrier. */
export async function executeOriginalAccountMachineAction(params: OriginalAccountMachineActionParams & Readonly<{ foreignTargetOnly?: boolean }>): Promise<ActionExecuteResult | null> {
    return await executeOriginalAccountMachineActionWithAuthority(params, false);
}

async function executeOriginalAccountMachineActionWithAuthority(
    params: OriginalAccountMachineActionParams & Readonly<{ foreignTargetOnly?: boolean }>,
    forceLiveAccountAuthority: boolean,
): Promise<ActionExecuteResult | null> {
    const { account } = params;
    const invocation = resolveOriginalAccountPluginInvocation(params.actionCaller);
    if (!invocation.ok) return invocation;
    const pluginInvocation = params.pluginInvocation ?? invocation.pluginInvocation;
    account.assertCurrent();
    params.signal?.throwIfAborted();
    if (params.machineTarget && params.machineTarget.machineId !== params.machineId) return failure('target_not_local');
    if (params.actionId === 'session.agent.transition' && !params.invocation) return failure('admission_unavailable');
    if (params.invocation) {
        if (account.credentialAuthorityKind !== 'account') return failure('admission_unavailable');
        const requesterInvocation = ExternalActionRequesterInvocationV1Schema.safeParse(params.invocation);
        if (!requesterInvocation.success) return failure('admission_unavailable');
        params = { ...params, invocation: requesterInvocation.data };
    }
    let authentication = readOriginalAccountActionAuthentication(account.credentials.token);
    let workflowPlacement: Extract<Awaited<ReturnType<typeof prepareUiManagedWorkflowPlacement>>, { kind: 'bound' }> | undefined;
    let workflowMode: 'plain' | 'e2ee' | undefined;
    const project = params.machineTarget?.project;
    if (params.actionId === WORKFLOW_RUN_START_ACTION_ID_V1 && project?.sessionPlacement?.kind === 'preset') {
        const start = WorkflowRunStartRequestV1Schema.parse(params.input);
        if (!start.managedCreation) {
            if (!authentication || !account.serverIdentityId) return failure('admission_unavailable');
            if (project.sessionPlacement.homeId !== account.serverIdentityId) return failure('server_target_mismatch');
            const mode = await account.resolveAccountMode(params.signal);
            workflowMode = mode;
            const material = mode === 'e2ee'
                ? (await resolveActionAccountOwnerCrypto(account, params.signal, 'identity')).material : undefined;
            const prepared = await prepareUiManagedWorkflowPlacement({ account, start, project,
                accountId: account.accountId, authentication, accountEncryptionMode: mode,
                ...(material ? { material } : {}),
                ...(params.signal ? { signal: params.signal } : {}) });
            if (!prepared) return failure('managed_response_invalid');
            if (prepared.kind === 'refused') return failure(prepared.code);
            const target = prepared.retainedRoot?.binding.target
                ?? projectExternalActionWorkflowPreparationTargetV1(prepared.workflowPreparation);
            if (target?.kind !== 'machine') return failure('managed_response_invalid');
            workflowPlacement = prepared;
            const requestId = prepared.retainedRoot?.binding.requestId ?? params.requestId;
            const confirmation = params.invocation?.presentUserConfirmation;
            const originalInvocation = params.invocation;
            // The review names the authored Project. Bind that same review to
            // the controller selected for this exact preset and Run.
            const routedInvocation = originalInvocation && confirmation?.actionId === params.actionId
                && confirmation.requestId === params.requestId && sameStrictJsonValue(confirmation.target, params.machineTarget)
                ? { ...originalInvocation, presentUserConfirmation: { ...confirmation, requestId, target } } : originalInvocation;
            params = { ...params, requestId, machineId: target.machineId, machineTarget: target,
                ...(routedInvocation ? { invocation: routedInvocation } : {}) };
        }
    }
    const rawDeploymentReadAdmission = params.machineTarget?.project ? undefined : (() => {
        try { return projectDeploymentReadAdmissionV1(params.actionId, params.input); }
        catch { return undefined; }
    })();
    const telemetryRead = isDeploymentEnvironmentMachineReadAdmissionV1(rawDeploymentReadAdmission) ? rawDeploymentReadAdmission : undefined;
    const deploymentReadScope = !telemetryRead && isDeploymentReadCarrierAdmissionV1(rawDeploymentReadAdmission)
        ? rawDeploymentReadAdmission : undefined;
    const backupHistoryCarrier = params.actionId === DEPLOYMENT_BACKUP_HISTORY_ACTION_ID_V1 && !params.machineTarget?.project ? (() => {
        try {
            const scope = projectDeploymentNativeAdmissionV1(params.actionId, params.input);
            return isDeploymentBackupNativeAdmissionV1(scope) && scope.actionId === DEPLOYMENT_BACKUP_HISTORY_ACTION_ID_V1 ? scope : undefined;
        } catch { return undefined; }
    })() : undefined;
    const teamPickerRead = rawDeploymentReadAdmission && 'teamPicker' in rawDeploymentReadAdmission
        && account.credentialAuthorityKind === 'account' ? rawDeploymentReadAdmission : undefined;
    const deploymentReadCarrier = backupHistoryCarrier ?? deploymentReadScope ?? teamPickerRead;
    // The stage reference names the exact installation. Its signed Home mint
    // selects the current sealing key, which can rotate under that same ID.
    const buildLogInstallationId = account.credentialAuthorityKind === 'account' && params.authority === 'present_user'
        && !pluginInvocation && isExactDeploymentBuildLogCarrierAdmissionV1(deploymentReadScope, params.machineId)
        ? deploymentReadScope.installationId : undefined;
    const finite = Object.hasOwn(PROJECT_FINITE_ACTION_RPC_METHODS_V1, params.actionId);
    const requestedShellTarget = params.restrictedShellSessionId
        ? { kind: 'session' as const, sessionId: params.restrictedShellSessionId } : undefined;
    let target: ExternalActionEncryptionBindingV2['target'] = params.sessionTarget ?? params.machineTarget ?? { kind: 'machine', machineId: params.machineId };
    // Pool placement can carry an App-local profile identifier. Make both addresses portable before signing the start.
    const copyProject = target.kind === 'machine' ? target.project : undefined;
    const placement = copyProject?.sessionPlacement;
    const projectSource = placement?.kind === 'machine' ? placement.projectFilesSource : undefined;
    if (params.actionId === WORKFLOW_RUN_START_ACTION_ID_V1 && !workflowPlacement && target.kind === 'machine'
        && copyProject && placement?.kind === 'machine' && placement.projectFiles?.kind === 'copy_once'
        && projectSource && 'target' in projectSource) {
        const executionTarget = MachineTargetV1Schema.parse(projectPortableActionHomeInput(placement.target, account));
        const sourceTarget = MachineTargetV1Schema.parse(projectPortableActionHomeInput(projectSource.target, account));
        const portableTarget = { ...target, project: { ...copyProject, sessionPlacement: { ...placement, target: executionTarget,
            projectFilesSource: { ...projectSource, target: sourceTarget } } } };
        const run = WorkflowRunStartRequestV1Schema.safeParse(params.input);
        // The App retains the Run id across an uncertain reply. Keep the Project Open receipt on that same press.
        const requestId = run.success && account.credentialAuthorityKind === 'account' && !pluginInvocation
            && params.invocation?.authority === 'present_user' && params.invocation.surface === 'ui'
            && params.invocation.caller.kind === 'host' && !params.invocation.reviewedParent
            && !params.invocation.actionRequestAttributionV1 && !params.startsWithoutSignIn
            && readStartCopySourceV1(params.actionId, params.input, run.data.runId, portableTarget)
            ? run.data.runId : params.requestId;
        const confirmation = params.invocation?.presentUserConfirmation;
        const routedInvocation = params.invocation && confirmation?.actionId === params.actionId
            && confirmation.requestId === params.requestId && sameStrictJsonValue(confirmation.target, target)
            ? { ...params.invocation, presentUserConfirmation: { ...confirmation, requestId, target: portableTarget } }
            : params.invocation;
        params = { ...params, requestId, ...(routedInvocation ? { invocation: routedInvocation } : {}) };
        target = portableTarget;
    }
    const runtimeDemand = projectExternalActionMachineRuntimeDemandV1(params.actionId, params.input, target) === 'required';
    const retainedResource = params.resourceContinuation !== undefined || params.machineServiceLogsGeneration !== undefined
        || params.managedContinuation !== undefined;
    // This incumbent own-Machine transport carries no private requester box.
    // Runtime demand, finite placement and requester invocations still prove
    // their exact Home identity freshly before selecting private custody.
    const sessionInput = params.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
        ? params.invocation?.surface === 'ui' ? SessionSpawnNewMachineActionInputV2Schema.parse(params.input)
            : projectSessionSpawnNewApiRequest(params.input).input
        : null;
    const preset = sessionInput?.sessionPlacement?.kind === 'preset' ? params.invocation?.sessionCreationDefaults : undefined;
    const presetAcquisition = preset?.managedPresetAcquisition;
    const controller = workflowPlacement?.workflowPreparation.acquisition.controller
        ?? (presetAcquisition && 'controller' in presetAcquisition ? presetAcquisition.controller : undefined);
    const controllerAccess = workflowPlacement?.controllerAccess ?? preset?.managedPresetControllerAccess;
    const scopedController = controller && controllerAccess ? { controller, access: controllerAccess } : null;
    if (scopedController && scopedController.controller.machineId !== params.machineId) return failure('target_not_local');
    // Stream I/O on an admitted PTY carries no review; Home re-admits each own-Machine RPC.
    // Open/restart/close/list keep their requester invocation's Home custody.
    // Settled own-Machine targets reuse `readCurrentOwnActionMachine` (one owner for that read)
    // when complete ready custody is already present; live `/execution-authorization` remains
    // Home's authority and foreign/unknown/incomplete targets still read fresh from Home.
    const ownTargetIncumbent = params.foreignTargetOnly === true
        && isMachineTerminalStreamActionIdV1(params.actionId);
    const reviewedInvocation = params.invocation !== undefined && !ownTargetIncumbent;
    const settledMachineEntry = !telemetryRead && !buildLogInstallationId && !scopedController && !finite
        && (!runtimeDemand || params.actionId === APPROVAL_REQUEST_DECIDE_ACTION_ID_V1
            || params.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1)
        ? readCurrentActionMachineEntry(account, params.machineId) : null;
    const settledOwnEntry = settledMachineEntry?.row.access?.custodian.accountId === account.accountId ? settledMachineEntry : null;
    const settledKnownForeign = settledMachineEntry !== null
        && settledMachineEntry.row.access !== undefined
        && settledMachineEntry.row.access.custodian.accountId !== account.accountId;
    const settledOwnRow = settledOwnEntry?.row ?? null;
    // An answer may have to start the computer, but one of the person's own that nobody manages has nothing to start.
    const currentOwnRow = settledOwnRow && !(runtimeDemand && settledOwnRow.managedMachineRef) && (!(reviewedInvocation || retainedResource) || (
        settledOwnRow.kind === 'persistent'
        && settledOwnRow.revokedAt === null
        && settledOwnRow.replacedByMachineId === null
        && settledOwnRow.access?.accessState === 'ready'
        && Boolean(settledOwnRow.installationId)
        && settledOwnRow.installationMlDsa65PublicKey !== null
    )) ? settledOwnRow : null;
    const settledOwnMachine = currentOwnRow ? settledOwnEntry?.machine : undefined;
    const settleRead = <T>(promise: Promise<T>): Promise<Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; error: unknown }>> =>
        promise.then((value) => ({ ok: true as const, value }), (error) => ({ ok: false as const, error }));
    const eagerFreshAuthority = params.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 && !workflowPlacement?.retainedRoot;
    const settledSendIdentity = eagerFreshAuthority && !forceLiveAccountAuthority
        ? readSettledAccountEncryptionIdentity(account.credentials, { request: account.request })
        : null;
    const needsHomeRead = !(telemetryRead || buildLogInstallationId || scopedController || currentOwnRow);
    const [homeReadOutcome, freshAuthorityOutcome] = needsHomeRead
        ? await Promise.all([
            settleRead(readActionMachineAtHome(account, params.machineId, params.signal)),
            eagerFreshAuthority && (!settledSendIdentity || settledKnownForeign)
                ? settleRead(readActionAccountFreshAuthority(account, params.signal, 'fresh-authority'))
                : Promise.resolve(undefined),
        ])
        : [undefined, undefined];
    if (homeReadOutcome && !homeReadOutcome.ok) throw homeReadOutcome.error;
    let homeRead = homeReadOutcome ? homeReadOutcome.value : null;
    const directSpawn = params.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && !scopedController;
    // Whether a Machine runs the person's Sessions without their sign-in is known only with its access class.
    const caller = params.requesterContext?.actionCaller ?? params.invocation?.caller ?? params.actionCaller;
    const surface = params.requesterContext?.surface ?? params.invocation?.surface ?? 'ui';
    const actsOnSession = !scopedController && isActionAboutSessionV1({ actionId: params.actionId, input: params.input, target, caller, surface })
        && !isManagedControllerCodecActionV1({ actionId: params.actionId,
            managedAdmission: projectExternalActionManagedAdmissionV1(params.actionId, params.input) });
    const pressedWorkflow = params.actionId === WORKFLOW_RUN_START_ACTION_ID_V1 && !workflowPlacement?.retainedRoot;
    const reviewedWorkflow = pressedWorkflow ? params.workflowRequesterDisclosure : undefined;
    const directMachineRunOrReview = !scopedController && target.kind === 'machine' && target.machineId === params.machineId
        && readDirectMachineRunOrReviewKindV1({ actionId: params.actionId, input: params.input, target, caller, surface }) !== undefined;
    const projectScript = target.kind === 'machine' && target.machineId === params.machineId
        && readRestrictedProjectScriptWorkspaceV1(params.actionId, params.input)?.machineId === params.machineId;
    const needsAccessClass = directSpawn || actsOnSession || pressedWorkflow || teamPickerRead !== undefined || projectScript
        || (requestedShellTarget !== undefined && isSessionShellTargetV1(params.actionId, requestedShellTarget));
    const isDeploymentCarrierRead = backupHistoryCarrier !== undefined || isDeploymentReadOnlyCarrierAdmissionV1(deploymentReadScope);
    let row = currentOwnRow ?? homeRead?.row ?? null;
    const machineAccess = row?.access;
    if (machineAccess && row?.accessClass === undefined
        && (directMachineRunOrReview || (machineAccess.custodian.accountId === account.accountId ? isDeploymentCarrierRead || pressedWorkflow || params.answerOnOwnRestrictedMachine !== undefined
            : needsAccessClass || params.actionId === REVIEW_ENGINES_LIST_ACTION_ID_V1))
        && getCachedServerFeaturesSnapshot({ serverId: account.serverId })?.status !== 'ready') {
        const features = await withActionAccountRequestSignal(account, params.signal, signal =>
            getServerFeaturesSnapshot({ serverId: account.serverId, signal }));
        account.assertCurrent();
        if (features.status === 'ready' && readServerEnabledBit(features.features, 'machines.accessClassRead') === true) {
            homeRead = await readActionMachineAtHome(account, params.machineId, params.signal);
            row = homeRead.row;
        }
    }
    const access = row?.access;
    const custody = scopedController ? {
        installationId: scopedController.controller.installationId,
        installationMlDsa65PublicKey: scopedController.access.installationMlDsa65PublicKey,
        custodian: scopedController.access.custodian, resourceMode: undefined, managed: true, accessClass: undefined, sessionStart: undefined, role: undefined,
    } : row?.kind === 'persistent' && row.revokedAt === null && row.replacedByMachineId === null
        && (access?.accessState === 'ready' || reviewedWorkflow && access?.accessState === 'key_pending'
            && row.accessClass === 'restricted' && access.sessionStart === 'scoped' && access.custodian.accountId !== account.accountId) ? {
            installationId: row.installationId, installationMlDsa65PublicKey: row.installationMlDsa65PublicKey,
            custodian: access.custodian, resourceMode: access.resourceMode, managed: Boolean(row.managedMachineRef), accessClass: row.accessClass,
            sessionStart: access.sessionStart, role: access.role,
        } : null;
    // The publication only selects framing. Home's signed binding selects the codec.
    const deploymentCarrierDispatch = Boolean(buildLogInstallationId || homeRead?.notFound && (backupHistoryCarrier || deploymentReadScope)
        || custody?.accessClass === 'restricted' && (isDeploymentCarrierRead || custody.custodian.accountId !== account.accountId && teamPickerRead));
    // Home shows this Account no such Machine: access was withdrawn or never existed, and the
    // answer cannot tell which. It is access loss, never an admission to retry.
    if (homeRead?.notFound && !deploymentCarrierDispatch) {
        const refusal = { ...failure('access_denied' satisfies MachineAccessRefusalCodeV1), effectAttempted: false,
            // The Machine refused, not the resource the Action names: a surface can say which one to ask for.
            failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error' as const,
                errorCode: 'access_denied' satisfies MachineAccessRefusalCodeV1, httpStatus: 403 },
            [machineMissingAtHome]: true };
        return refusal;
    }
    if (!custody && !telemetryRead && !deploymentCarrierDispatch) {
        if (isProjectWorkspaceSyncOpenActionV1(params.actionId)
            && row?.kind === 'persistent' && row.revokedAt === null && row.replacedByMachineId === null
            && access?.accessState === 'key_pending' && access.reason === 'recipient_key_pending') {
            return { ...failure(access.reason), effectAttempted: false, details: { machineId: row.id },
                failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error' as const,
                    errorCode: access.reason, httpStatus: null } };
        }
        const waitingForKey = reviewedWorkflow && access?.accessState === 'key_pending';
        const refusal: ActionExecuteFailure = waitingForKey
            ? { ok: false, errorCode: 'session_data_key_unavailable', error: t('errors.machineKeyPending'), effectAttempted: false }
            : { ...failure('admission_unavailable'), effectAttempted: false };
        if (homeRead?.row && homeRead.row.revokedAt !== null) {
            const revoked = { ...refusal, [machineRevokedAtHome]: true };
            return revoked;
        }
        return refusal;
    }
    const foreignCustody = custody !== null && custody.custodian.accountId !== account.accountId;
    if (params.answerOnOwnRestrictedMachine && custody?.accessClass === 'restricted' && !foreignCustody) {
        params.signal?.throwIfAborted();
        account.assertCurrent();
        return params.answerOnOwnRestrictedMachine();
    }
    if (reviewedWorkflow && custody?.custodian.accountId !== reviewedWorkflow.custodianAccountId) {
        return { ...failure('target_unavailable'), effectAttempted: false };
    }
    const reviewCountSession = foreignCustody && params.reviewCountSessionId && isReviewCountInvocation(params.actionId, params.input)
        ? { kind: 'session' as const, sessionId: params.reviewCountSessionId } : undefined;
    if (reviewCountSession) target = reviewCountSession;
    const reviewDiscovery = projectRestrictedReviewEngineDiscoveryV1({ actionId: params.actionId, input: params.input, target,
        sessionId: params.reviewEngineDiscoverySessionId, foreign: foreignCustody, accessClass: custody?.accessClass });
    if (reviewDiscovery) {
        target = reviewDiscovery.target;
        params = { ...params, input: reviewDiscovery.input };
    }
    const acquiredWorkflowComputer = pressedWorkflow && params.acquiredWorkflowComputer;
    if (acquiredWorkflowComputer && foreignCustody) workflowMode ??= await account.resolveAccountMode(params.signal);
    if (needsAccessClass && foreignCustody && custody.accessClass === undefined
        && !(acquiredWorkflowComputer && workflowMode === 'e2ee')) {
        const errorCode = 'requester_account_material_unavailable';
        return { ...failure(errorCode), effectAttempted: false, failureCause: {
            phase: 'execution_authorization', errorClass: 'Error', errorCode, httpStatus: null,
            nativeErrorReason: 'effective_machine_access_class_unavailable',
        } };
    }
    const shellTarget = requestedShellTarget && foreignCustody && custody.accessClass === 'restricted'
        && isSessionShellTargetV1(params.actionId, requestedShellTarget) ? requestedShellTarget : undefined;
    // Home can recognize a person's Send on another computer only when the root names the exact Session.
    const sendSessionTarget = foreignCustody && custody.sessionStart !== 'scoped' && target.kind === 'machine'
        && params.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 && params.activeSessionId
        && params.activeSessionId === readRecord(params.input).sessionId && !pluginInvocation && !retainedResource
        && params.invocation?.surface === 'ui' && params.invocation.authority === 'present_user'
        && params.invocation.caller.kind === 'host' && !params.invocation.reviewedParent
        && !params.invocation.actionRequestAttributionV1
        ? { kind: 'session' as const, sessionId: params.activeSessionId } : undefined;
    const requestedReviewTurnSessionId = readRecord(params.input).sessionId;
    const reviewTurnTarget = params.attachedReviewChoicesReceipt && typeof requestedReviewTurnSessionId === 'string'
        && foreignCustody && custody.accessClass === 'restricted' && custody.sessionStart === 'scoped'
        && await account.resolveAccountMode(params.signal) === 'e2ee'
        && target.kind === 'machine' && params.reviewDiscussionId && !pluginInvocation
        && params.invocation?.surface === 'ui' && params.invocation.authority === 'present_user'
        && params.invocation.caller.kind === 'host' && !params.invocation.reviewedParent
        && !params.invocation.actionRequestAttributionV1
        ? { kind: 'session' as const, sessionId: requestedReviewTurnSessionId } : undefined;
    if (params.attachedReviewChoicesReceipt && !reviewTurnTarget) return failure('admission_unavailable');
    const sessionTarget = shellTarget ?? sendSessionTarget ?? reviewTurnTarget;
    if (sessionTarget) {
        const confirmation = params.invocation?.presentUserConfirmation;
        if (params.invocation && confirmation?.actionId === params.actionId && confirmation.requestId === params.requestId
            && sameStrictJsonValue(confirmation.target, target)) {
            params = { ...params, invocation: { ...params.invocation, presentUserConfirmation: { ...confirmation, target: sessionTarget } } };
        }
        target = sessionTarget;
    }
    const requestedRestrictedAttachedReview = actsOnSession && foreignCustody && custody.sessionStart === 'scoped'
        && custody.accessClass === 'restricted' && params.actionId === REVIEW_START_ACTION_ID_V1
        && target.kind === 'machine' && !pluginInvocation && !params.invocation?.reviewedParent
        && requestsRestrictedAttachedReviewStartV1({ actionId: params.actionId, input: params.input, accessClass: custody.accessClass,
            accountEncryptionMode: (workflowMode ??= await account.resolveAccountMode(params.signal)),
            credential: account.credentialAuthorityKind, authority: params.authority ?? params.invocation?.authority, caller, surface });
    const restrictedRunOrReview = reviewTurnTarget !== undefined || requestedRestrictedAttachedReview || directMachineRunOrReview && custody?.sessionStart === 'scoped'
        && (!foreignCustody || custody.accessClass !== 'full' || params.startsWithoutSignIn === true);
    // This Action would carry the person's sign-in, and that Machine runs their Sessions without it.
    if (actsOnSession && !reviewCountSession && !restrictedRunOrReview && foreignCustody && custody.sessionStart === 'scoped'
        && !(target.kind === 'session' && isRetainedSessionTranscriptActionIdV1(params.actionId)
            && !projectExternalSessionCloudActionScopeV1(params.actionId, params.input))
        && !(custody.accessClass === 'restricted' && isSessionShellTargetV1(params.actionId, target))
        && !bringsPersonSignInToFullMachineV1({ actionId: params.actionId, input: params.input, accessClass: custody.accessClass,
            accountEncryptionMode: isAttachedExecutionRunStartV1(params.actionId, params.input)
                ? (workflowMode ??= await account.resolveAccountMode(params.signal)) : undefined,
            credential: account.credentialAuthorityKind, authority: params.authority ?? params.invocation?.authority, caller, surface })) {
        return refuseActionOnSessionWithoutRequesterSignInV1();
    }
    const restrictedSpawn = params.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
        && (custody?.sessionStart === 'scoped' || params.startsWithoutSignIn === true);
    const restrictedWorkflow = pressedWorkflow && custody?.accessClass === 'restricted' && custody.sessionStart === 'scoped';
    // Another person's Machine receives a Session only through the handoff Home signed, also from one of this person's own.
    const handoffTargetId = foreignCustody ? undefined : params.handoffAdmission?.targetMachineId;
    const handoffTargetOwnerId = handoffTargetId && !readCurrentOwnActionMachine(account, handoffTargetId)
        ? (await readActionMachineAtHome(account, handoffTargetId, params.signal)).row?.access?.custodian.accountId : undefined;
    const foreignHandoffTarget = handoffTargetOwnerId !== undefined && handoffTargetOwnerId !== account.accountId;
    const projectOpen = params.actionId === 'projects.open' && readWorkspaceSyncProjectOpenV1(params.input);
    const sourceMachineId = !foreignCustody && custody?.resourceMode === 'e2ee' && projectOpen && projectOpen.kind === 'copy_once'
        ? resolveWorkspaceSyncExecutionMachineIdV1(projectOpen.checkout) : undefined;
    const sourceOwner = sourceMachineId && !readCurrentOwnActionMachine(account, sourceMachineId)
        ? (await readActionMachineAtHome(account, sourceMachineId, params.signal)).row?.access?.custodian.accountId
        : undefined;
    const sharedCopySource = sourceOwner !== undefined && sourceOwner !== account.accountId;
    const needsCustody = Boolean(telemetryRead || deploymentCarrierDispatch || workflowPlacement) || foreignCustody || foreignHandoffTarget
        || sharedCopySource || params.onHandoffRecapFrame || restrictedSpawn || restrictedWorkflow || restrictedRunOrReview || finite
        || custody?.accessClass === 'restricted' && params.actionId === PROVIDER_MODEL_PROJECTION_ACTION_ID_V1
        || custody?.managed && (runtimeDemand || readRequesterProviderMachineActionRoleV1(params.actionId))
        || reviewedInvocation || retainedResource || target.kind === 'session';
    // Ordinary own targets retain their incumbent transport. Managed runtime
    // demand and finite placement need Home custody even for an own guest.
    if (params.foreignTargetOnly && !needsCustody) return null;
    if (!authentication && isLegacyHomeAccountToken(account.credentials.token)) {
        // Right after an upgrade the App is still exchanging the 0.2 sign-in: this Action goes out with the new one.
        const { exchangeOpenHomeLegacyCredentialOnce } = await import('@/auth/flows/legacyHomeCredentialExchange');
        // Cancel and sign-out end this wait; the shared exchange keeps running.
        const exchange = exchangeOpenHomeLegacyCredentialOnce(account.credentials);
        await withActionAccountRequestSignal(account, params.signal, signal =>
            signal ? waitForAccountEncryptionObservation(exchange, signal) : exchange);
        account.assertCurrent();
        params.signal?.throwIfAborted();
        authentication = readOriginalAccountActionAuthentication(account.credentials.token);
    }
    if (!authentication || !account.serverIdentityId) return failure('admission_unavailable');
    let freshAccountAuthority: ActionAccountFreshAuthority | undefined;
    let accountMode: 'plain' | 'e2ee';
    if (eagerFreshAuthority) {
        if (!foreignCustody && settledSendIdentity) {
            freshAccountAuthority = { mode: settledSendIdentity.mode, identity: settledSendIdentity, settled: true };
        } else if (freshAuthorityOutcome) {
            if (!freshAuthorityOutcome.ok) throw freshAuthorityOutcome.error;
            freshAccountAuthority = freshAuthorityOutcome.value;
        } else {
            freshAccountAuthority = await readActionAccountFreshAuthority(account, params.signal, 'fresh-authority');
        }
        accountMode = freshAccountAuthority.mode;
    } else {
        accountMode = workflowMode ?? await account.resolveAccountMode(params.signal);
    }
    if (custody && !scopedController && !foreignCustody && custody.resourceMode !== accountMode && freshAccountAuthority?.settled === true) {
        freshAccountAuthority = await readActionAccountFreshAuthority(account, params.signal, 'fresh-authority');
        accountMode = freshAccountAuthority.mode;
    }
    const foreground = params.foregroundCreationSetup;
    if (foreground && (accountMode !== 'e2ee' || account.credentialAuthorityKind !== 'account'
        || (params.invocation?.authority ?? params.authority) !== 'present_user'
        || params.invocation && (params.invocation.caller.kind !== 'host' || params.invocation.surface !== 'ui')
        || pluginInvocation || params.movesSession || params.copiesSession || !restrictedSpawn
        || custody?.accessClass !== 'restricted' || custody.sessionStart !== 'scoped'
        || custody.custodian.accountId !== account.accountId || foreground.homeId !== account.serverIdentityId
        || row?.managedMachineRef?.homeId !== foreground.homeId || row.managedMachineRef.managedId !== foreground.managedId
        || sessionInput?.managedCreation?.homeId !== foreground.homeId || sessionInput.managedCreation.managedId !== foreground.managedId)) {
        return failure('admission_unavailable');
    }
    if (acquiredWorkflowComputer && accountMode === 'e2ee'
        && custody?.custodian.accountId !== account.accountId) return failure('admission_unavailable');
    if (custody && !scopedController && !foreignCustody && custody.resourceMode !== accountMode) {
        if (settledOwnMachine) refusedSettledOwnMachines.add(settledOwnMachine);
        return failure('admission_unavailable');
    }
    const missingInstallation = needsCustody && !custody?.installationId;
    const missingInstallationKey = !restrictedSpawn && !restrictedWorkflow && !restrictedRunOrReview
        && (foreignCustody || params.invocation) && !custody?.installationMlDsa65PublicKey;
    if (!telemetryRead && !deploymentCarrierDispatch && (missingInstallation || missingInstallationKey)) {
        const offline = custody?.managed === false ? readOfflineActionMachineFailure(account, homeRead?.machine) : null;
        return offline ?? failure('content_unavailable');
    }
    const scopedRunContinuationSelection = foreignCustody && custody.accessClass === 'restricted'
        && custody.sessionStart === 'scoped' && (accountMode === 'plain' || params.actionId === EXECUTION_RUN_ENSURE_ACTION_ID_V1)
        && params.readScopedRunContinuationSelection
        ? await params.readScopedRunContinuationSelection(accountMode) : undefined;
    if (scopedRunContinuationSelection && 'ok' in scopedRunContinuationSelection) return scopedRunContinuationSelection;
    const foreignInput = foreignCustody && params.foreignCustodyInput ? await params.foreignCustodyInput(params.signal, custody.custodian.accountId) : null;
    if (foreignInput && 'ok' in foreignInput) return foreignInput;
    const preparedSpawnInput = sessionInput
        ? projectSessionSpawnHome(sessionInput, { serverId: account.serverIdentityId, machineId: params.machineId }) : undefined;
    const transport: OriginalAccountActionTransportParams = {
        account, accountMode, ...(freshAccountAuthority ? { freshAccountAuthority } : {}), ...(params.nativeServiceStartApproval ? { nativeServiceStartApproval: params.nativeServiceStartApproval } : {}), ...(params.executorKeyPin ? { executorKeyPin: params.executorKeyPin } : {}),
        ...(params.serviceDatabaseFinding ? { serviceDatabaseFinding: params.serviceDatabaseFinding } : {}),
        input: preparedSpawnInput ?? projectPortableActionHomeInput(foreignInput ? foreignInput.input : params.input, account), authority: params.authority,
        ...(workflowPlacement ? { workflowPlacement } : {}),
        ...(params.deploymentReview ? { deploymentReview: params.deploymentReview } : {}),
        ...(params.onLostRolloutResponse ? { onLostRolloutResponse: params.onLostRolloutResponse } : {}),
        ...(params.responseRecovery ? { responseRecovery: params.responseRecovery } : {}),
        ...(params.sentRequest ? { sentRequest: params.sentRequest } : {}),
        ...(params.recoverScopedSessionStart ? { recoverScopedSessionStart: params.recoverScopedSessionStart } : {}),
        ...(params.onDeploymentCandidateAuthorized ? { onDeploymentCandidateAuthorized: params.onDeploymentCandidateAuthorized } : {}),
        ...(params.onTransportIssued ? { onTransportIssued: params.onTransportIssued } : {}),
        ...(params.onHostResourceFrame ? { onHostResourceFrame: params.onHostResourceFrame } : {}),
        ...(params.onHandoffRecapFrame ? { onHandoffRecapFrame: params.onHandoffRecapFrame } : {}),
        ...(params.timeoutMs === undefined ? {} : { timeoutMs: params.timeoutMs }),
        ...(pluginInvocation ? { pluginInvocation } : {}),
        ...(params.invocation ? { invocation: params.invocation } : {}),
        ...(params.mountedAgentAccountSettings ? { mountedAgentAccountSettings: params.mountedAgentAccountSettings } : {}),
        ...(params.agentAccountSettingsNearerLayers ? { agentAccountSettingsNearerLayers: params.agentAccountSettingsNearerLayers } : {}),
        ...(foreignInput?.approvedAsk ? { approvedAsk: foreignInput.approvedAsk } : {}),
        ...(foreignInput?.approvedAction ? { approvedAction: foreignInput.approvedAction } : {}),
        ...(foreignInput?.secretAnswer ? { secretAnswer: foreignInput.secretAnswer } : {}),
        ...(params.browserFillAnswer ? { browserFillAnswer: params.browserFillAnswer } : {}),
        ...(params.requesterContext ? { requesterContext: params.requesterContext } : {}),
        ...(params.readCrewLeadMemory ? { readCrewLeadMemory: params.readCrewLeadMemory } : {}),
        ...(params.reviewedChild ? { reviewedChild: params.reviewedChild } : {}),
        ...(params.workflowRequesterDisclosure ? { workflowRequesterDisclosure: params.workflowRequesterDisclosure } : {}),
        ...(params.agreedWorkflowFiles ? { agreedWorkflowFiles: params.agreedWorkflowFiles } : {}),
        ...(params.reviewDiscussionId ? { reviewDiscussionId: params.reviewDiscussionId } : {}),
        ...(params.reviewNewRoundChoicesReceipt ? { reviewNewRoundChoicesReceipt: params.reviewNewRoundChoicesReceipt } : {}),
        ...(params.runResumeReceipt ? { runResumeReceipt: params.runResumeReceipt } : {}),
        ...(reviewTurnTarget ? { attachedReviewChoicesReceipt: params.attachedReviewChoicesReceipt } : {}),
        ...(params.runResumeModelSelection ? { runResumeModelSelection: params.runResumeModelSelection } : {}),
        ...(scopedRunContinuationSelection ? { scopedRunContinuationSelection } : {}),
        ...(params.resourceContinuation ? { resourceContinuation: params.resourceContinuation } : {}),
        ...(params.reservedDiscussionParticipantLaunch ? { reservedDiscussionParticipantLaunch: params.reservedDiscussionParticipantLaunch } : {}),
        ...(params.managedContinuation ? { managedContinuation: params.managedContinuation } : {}),
        ...(params.restrictedSpawnBeforeActionSelection ? { restrictedSpawnBeforeActionSelection: params.restrictedSpawnBeforeActionSelection } : {}),
        ...(params.startsWithoutSignIn ? { startsWithoutSignIn: params.startsWithoutSignIn } : {}),
        ...(params.restrictedStartWorkDepth === undefined ? {} : { restrictedStartWorkDepth: params.restrictedStartWorkDepth }),
        ...(params.checkMemberStartOpen ? { checkMemberStartOpen: params.checkMemberStartOpen } : {}),
        ...(params.movesSession ? { movesSession: params.movesSession } : {}),
        ...(params.copiesSession ? { copiesSession: params.copiesSession } : {}),
        ...(params.machineServiceLogsGeneration ? { machineServiceLogsGeneration: params.machineServiceLogsGeneration } : {}),
        ...(params.registryThemeContent ? { registryThemeContent: params.registryThemeContent } : {}),
        // Open owns checkout effects; an untrusted post-dispatch response cannot
        // authorize a fresh materialization. Read Actions keep their output errors.
        ...(params.actionId === 'projects.open' ? { invalidResponseCode: 'outcome_unknown' } : {}),
        ...(params.handoffAdmission ? { handoffAdmission: params.handoffAdmission } : {}),
        binding: { serverIdentityId: account.serverIdentityId, accountId: account.accountId, authentication,
            actionId: params.actionId, requestId: params.requestId, target },
        ...(telemetryRead ? { telemetryCollector: { scope: telemetryRead, accountMode } } : {}),
        ...(deploymentCarrierDispatch && deploymentReadCarrier ? { deploymentReadCarrier: { scope: deploymentReadCarrier,
            accountMode, ...(buildLogInstallationId ? { buildLogInstallationId } : {}) } } : {}),
        ...(needsCustody && custody?.installationId ? { machineCustody: {
            ...(target.kind === 'session' ? { sessionReceiverMachineId: params.machineId } : {}),
            accountMode, installationId: custody.installationId, ...(custody.installationMlDsa65PublicKey ? { installationMlDsa65PublicKey: custody.installationMlDsa65PublicKey } : {}),
            operationProtocolCapabilities: homeRead?.machine?.operationProtocolCapabilities,
            custodian: custody.custodian,
            ...(row?.managedMachineRef ? { managedMachineRef: row.managedMachineRef } : {}),
            ...(restrictedSpawn || restrictedWorkflow || restrictedRunOrReview ? { sessionStart: 'scoped' as const } : {}),
            ...(requestedRestrictedAttachedReview ? { scopedAttachedReviewStart: true as const } : {}),
            ...(custody.accessClass ? { accessClass: custody.accessClass } : {}),
            ...(restrictedWorkflow && custody.role ? { role: custody.role } : {}),
        } } : {}),
        ...(params.signal ? { signal: params.signal } : {}),
    };
    // Managed placement can change the invocation's target and request identity.
    const result = await executeAndSaveOnDevice(transport, workflowPlacement ? undefined
        : { spawnInput: params.invocation?.surface === 'ui' ? preparedSpawnInput : undefined, machine: homeRead?.machine ?? undefined,
            ...(foreground ? { foregroundCreationSetup: foreground.creationSetup } : {}) });
    if (settledOwnMachine && isStaleSettledOwnMachineRefusal(result)) {
        refusedSettledOwnMachines.add(settledOwnMachine);
    }
    if (freshAccountAuthority?.settled === true
        && !forceLiveAccountAuthority
        && !result.ok
        && result.effectAttempted !== true
        && (result.errorCode === 'invalid_envelope' || result.errorCode === 'invalid_encrypted_envelope')) {
        if (settledOwnMachine) refusedSettledOwnMachines.add(settledOwnMachine);
        return await executeOriginalAccountMachineActionWithAuthority(params, true);
    }
    if (result.ok && transport.machineCustody && !foreignCustody) params.onOwnMachineAcknowledged?.();
    return result;
}


async function readMachineSetupRequesterPreset(account: LazyActionAccountContext, actionId: string, input: unknown,
    signal?: AbortSignal): Promise<MachineSetupRequesterPresetV1 | ReturnType<typeof failure> | undefined> {
    if (actionId !== MACHINE_SETUP_PLAN_ACTION_ID_V1 && actionId !== MACHINE_SETUP_APPLY_ACTION_ID_V1) return;
    const parsed = (actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1 ? MachineSetupApplyInputV1Schema
        : MachineSetupCombinedPlanInputV1Schema).safeParse(input);
    const single = parsed.success ? undefined : MachineSetupPlanInputV1Schema.safeParse(input);
    const targets = parsed.success ? parsed.data.targets : single?.success ? [single.data] : [];
    const selected = targets.flatMap<{ homeId: string; id: string; revision: number; source?: MachineSetupOpaquePresetSourceV1 }>(target => {
        const preset = target.preset;
        if (!preset) return [];
        const source = target.sources?.find(item => item.kind === 'accountPresetOpaque'
            && item.presetId === preset.id && item.presetRevision === preset.revision);
        const selection = { homeId: target.homeId, id: preset.id, revision: preset.revision };
        if (source?.kind === 'accountPresetOpaque' && source.contentEncryptionMode === 'e2ee') return [{ ...selection, source }];
        // A pressed preset update carries a candidate instead of a source list. Script recovery
        // has no fresh selection and reads the computer's existing desired Setup.
        return !target.sources && target.candidatePreset?.presetId === preset.id
            && target.candidatePreset.presetRevision === preset.revision ? [selection] : [];
    });
    const first = selected[0];
    if (!first) return;
    if (selected.some(entry => entry.homeId !== first.homeId || entry.id !== first.id || entry.revision !== first.revision
        || !sameStrictJsonValue(entry.source?.presetContentOverride ?? null, first.source?.presetContentOverride ?? null))) {
        return failure('plan_changed');
    }
    const { source, homeId, id, revision } = first;
    const { createMachinePresetCollectionClient } = await import('@/sync/ops/machines/machinePresetCollectionClient');
    const result = await createMachinePresetCollectionClient({ serverId: account.serverId, accountId: account.accountId }, homeId)
        .readOwnSetupPreset(id, revision, signal);
    if (result.kind === 'failed') return failure(result.code);
    if (result.value.kind !== 'found') return failure(result.value.code === 'request_conflict' ? 'plan_changed' : result.value.code);
    const presetContent = result.value.preset.recipientProjection;
    if (!presetContent || presetContent.content.t !== 'encrypted') return failure('content_unavailable');
    const { content } = presetContent;
    let setup = result.value.preset.setup ?? {};
    if (source?.presetContentOverride) {
        const { openManagedMachineSetupPlanSourcesV1 } = await import('@/sync/ops/machines/managedMachinePresetCustody');
        const [opened] = await openManagedMachineSetupPlanSourcesV1({
            serverId: account.serverId, accountId: account.accountId, signal,
            plan: { sources: [source], resolvedSources: [{ ...source, presetContent }] },
        });
        if (opened?.kind !== 'opened') return failure('content_unavailable');
        setup = opened.source.setup;
    }
    return { presetId: id, presetRevision: revision, content, setup,
        ...(source?.presetContentOverride ? { presetContentOverride: source.presetContentOverride } : {}) };
}
