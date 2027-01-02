import { projectKeptRunSignInSelectionV1 } from '@happier-dev/protocol/execution/runs/requestedConfiguration';
import { projectSessionStartCopyAdmissionInputV1 } from '@happier-dev/protocol/workspaces/workspaceSyncAdmissionV1';
import { readRetainedProviderSessionIdV1 } from '@happier-dev/protocol/runtime/agentSessionConfigurationV1';
import { signCliMachineInstallationMessage } from '@/api/encryption/native25519';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { signExternalActionMachineRequestV1, signExternalActionMachineRpcRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { ACCOUNT_KEY_PROOF_REQUIRED } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import { ExecutionRunGetResponseAnswerSchema, ExecutionRunListResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { isWorkflowMachineVitalsReadActionIdV1 } from '@happier-dev/protocol/actions/specs/machineVitalsActionIdsV1';
import { isOriginalSessionInputAccountActionCustody, projectRestrictedReviewEngineDiscoveryV1, readRestrictedReviewTurnBindingV1 } from '@happier-dev/protocol/actions/externalActionBindingAuthority';
import { isReviewArtifactHeaderV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { manifest as klipyManifest } from '@happier-dev/plugins-klipy';
import { readKlipyHomeMediaRequestV1 } from '@happier-dev/protocol/plugins/contributions/media-source';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { projectExecutionRunMachineAdmissionFailure } from '@happier-dev/protocol/execution/runs/protocolSupport';
import { MACHINE_ENDPOINT_PROOF_REQUIRED, MACHINE_ENDPOINT_PROOF_REQUIRED_MESSAGE } from '@happier-dev/protocol/connectivity/iroh/endpointDescriptorV1';
import { BACKUP_RECEIVER_SETUP_CHILDREN_V1, readManagedProvisionerCredentialRootRoleV1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { deliverExternalActionRequest } from './deliverExternalActionRequest';
import { reportDefaultAccountUse, reportRequesterMachineUse } from './machine/requesterMachineNotice';
export { deliverExternalActionRequest } from './deliverExternalActionRequest';
import { EXECUTION_RUN_LIST_ACTION_ID_V1, EXECUTION_RUN_SEND_ACTION_ID_V1, isExecutionRunStartActionIdV1, isProjectCheckoutRemovalActionIdV1, isProjectSessionDefaultsPreparationReadActionIdV1, isReviewAgentRunActionIdV1, isScopedDetachedRunActionIdV1, isWorkflowRunContentReadActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import { SCM_WORKTREE_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/scmActionIdsV1';
import { PROJECT_DEFINITION_ACTION_IDS, isRequesterProjectDefinitionActionIdV1 } from '@happier-dev/protocol/actions/projectDefinitionActionIdsV1';
import { projectActionFailureCauseV1, readActionErrorCodeV1, readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { admitAcceptedWorkflowRunAuthorization, readAcceptedWorkflowRunId } from '@/daemon/sessionEncryption/acceptedWorkflowRunAuthorization';
import { readMachineActionAnswerV1 } from '@happier-dev/protocol/actions/executor/readMachineActionAnswerV1';
import { APPROVED_ASK_REPLAY_VERIFY_HEADER_V1, parseExternalActionResponseEnvelopeV1, readExternalActionResponseExecutionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { type ExternalActionHeaderRefusal, refuseExternalActionHeaders } from './externalActionHeaderRefusal';
import { SESSION_START_IN_APP_MESSAGE, WORKFLOW_START_IN_APP_MESSAGE, type ExternalActionIssuerRefusal } from './externalActionIssuerRefusal';
import { INTERNAL_TASK_LIST_ACTION_ID_V1, INTERNAL_TASK_READ_ACTION_ID_V1, TRIAGE_INTERNAL_TASK_GET_ACTION_LOCAL_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { PULL_REQUEST_REVIEW_TRIAGE_ACTION_IDS } from '@happier-dev/protocol/workflows/workflowEffectActionIdsV1';
import { ACTION_INVOKE_ACTION_ID_V1, APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, EXECUTION_RUN_GET_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1, REVIEW_ENGINES_LIST_ACTION_ID_V1, REVIEW_NEW_ROUND_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, SESSION_RUNTIME_REFRESH_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1, isKeptRunContinuationActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import { WorkflowRunStartRequestV1Schema, projectWorkflowRequesterConfirmationInputV1, readWorkflowFullReplayRequestV1, readWorkflowRunMaterializationSourceV1, readWorkflowStartRunsV1, readWorkflowStartSourceRunIdV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { projectWorkflowJobPresetWorkSettingsV1, readRestrictedWorkflowActionRefusalV1, readRestrictedWorkflowRunStepActionIdsV1, readWorkflowRunApprovalProfileIdsV1, readWorkflowRunLaunchSelectionsV1, readWorkflowRunSignInNeedsV1, readWorkflowReplaySignInChoicesV1, readWorkflowReplayStartRequestV1, readWorkflowStartLaunchChoicesV1 } from '@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1';
import { projectRunStartEnvironmentSelectorV1, readGuestWorkflowDirectModelsV1, sealWorkflowStartEnvironmentsV1, withWorkflowRunPermissionDefaultsV1, type RunStartEnvironmentV1, type RunTeamModelV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { readWorkflowRunNamedSessionIdsV1, readWorkflowRunSavedSourcesV1 } from '@happier-dev/protocol/workflows/workflowRunSourcesV1';
import { projectArmedWorkflowLaunchFactsV1, projectWorkflowMaterializationLaunchFacts } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { projectSessionApprovalProfilePolicyV1 } from '@happier-dev/protocol/actions/approvalProfileActionRowV1';
import { createWorkflowRunBirthKeysV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { requiresWorkflowRunBirthV1 } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { withStoredCredentialRecoveryHistory } from '@/api/client/storedCredentialRecoveryHistory';
import { deriveAccountSigningSeedV2, deriveScopedWorkProofKeyV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { isRestrictedWorkflowStartBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { readWorkflowRunRequesterStartV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { resolveWorkflowProjectTargetMachineV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { ConnectedAccountActionFormSharedSelectionV1Schema } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import { CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED, CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { requesterProviderConnectionReaderV1 } from '@happier-dev/protocol/providers/providerActionOwnershipV1';
import { createWorkflowOwnAgentPresetCheckV1, listRestrictedStartProviderSessionGrantsV1, projectSealedSessionStartSettingsV1, type CopiedSessionStart, type SessionHelperAdmissionV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { deriveScopedStartSessionIdV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { normalizeSessionCreationOrganizationPlacementV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import type { SessionBirthMemoryV1 } from '@happier-dev/protocol/sessions/context/sessionContextV1';
import { buildSessionSpawnInitialInputLocalIdV1 } from '@happier-dev/protocol/sessions/messages/spawnedFirstTurn';
import { completeSpawnActionResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { fetchSessionById, fetchSessionSnapshotsBatch } from '@/session/transport/http/sessionsHttp';
import { createExternalActionAuthorizedRequestHeaders, resolveExternalActionRequesterServerRequestHeaders } from './externalActionRequestHeaders';
import { findTranscriptEncryptedMessageByLocalIdV2 } from '@/api/session/transcriptMessageLookup';
import { openSelectedProviderCredentialsV1, selectProviderConnectionForActionV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { ReviewNewRoundInputV1Schema } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';
import { readReviewRunRequestV1, takeNamedReviewV1 } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import { deriveExecutionRunIdFromActionRequestId, isAttachedExecutionRunStartV1, startsSessionRunOnPersonsAccountV1 } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { openRunStartChoicesReceiptV1, prepareBorrowedReviewRoundModelV1, projectRunStartSignInSelectionV1, readReviewRoundStartSelectionV1, readRunStartEnvironmentChoiceV1, sealReviewRunnerChoiceV1, sealRunStartChoicesReceiptV1, type RunStartChoiceV1 } from '@happier-dev/protocol/execution/runs/runStartChoicesReceiptV1';
import { deriveEd25519KeyPair, ED25519_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/ed25519';
import { isDelegatedPresetStartV1, readDetachedExecutionRunResumeIdV1, readRestrictedRequesterAccountRefusalV1, refuseActionOnSessionWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { doesExternalActionConsumeRequesterAccountContentV1, getActionSpec, isActionAboutSessionV1, readDirectMachineRunOrReviewKindV1, bringsPersonSignInToFullMachineV1, isFullEncryptedGuestAttachedRunStartV1, requestsRestrictedAttachedReviewStartV1, projectExternalActionMachineRuntimeDemandV1, resolveActionExecutionPlacementForInput } from '@happier-dev/protocol/actions/actionSpecs';
import { actionInputValidationFailure } from '@happier-dev/protocol/actions/executor/actionInputValidation';
import { isAgentInitiatedApprovalRequiredByDefault } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { isMachineTerminalOpenOrRestartActionIdV1 } from '@happier-dev/protocol/actions/specs/machineTerminalActionIdsV1';
import { isMachineSetupPlanOrApplyActionIdV1, isManagedStartV1, MACHINE_SETUP_APPLY_ACTION_ID_V1, MACHINE_SETUP_PLAN_ACTION_ID_V1, MANAGED_ACQUIRE_ACTION_ID_V1, MANAGED_EXEC_ACTION_ID_V1, MANAGED_INSPECT_ACTION_ID_V1, isManagedAccountNativeControlInvocationV1, managedAccountNativeReadEffectActionIdV1, isManagedCreationContinuationRootV1, isManagedCreationMutationActionIdV1, SESSION_AGENT_READINESS_CHILDREN_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { readSessionAgentReadinessChildActionV1, resolveMachineRpcExternalActionEffectV1 } from '@happier-dev/protocol/machines/peer/mediation/rpc/routePolicyV1';
import { isBackupReceiverSetupChildOperandV1, isFleetVitalsSummaryChildOperandV1, isRegistryAgentInstallChildMachineV1, isSessionWorkspaceReturnCaptureChildOperandV1, readReviewedMachineRpcChildFamilyV1,
  type ReviewedMachineRpcChildFamilyV1 } from '@happier-dev/protocol/machines/peer/mediation/rpc/reviewedChildFamilyV1';
import { DaemonAgentInstallStartRequestSchema, DaemonAgentInstallReadRequestSchema } from '@happier-dev/protocol/daemon/agentInstallJobs';
import { buildMachineAgentsDetectRequest, MachineAcpInventoryRequestSchema } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import { createSessionDataKeyCipher } from './encryption';
import { mintExternalActionExecutionAuthorization } from './externalActionAuthorizationHttp';
import { usesBrowserActionSessionTarget } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { EXTERNAL_ACTION_ADMISSION_UNAVAILABLE_MESSAGE, projectExternalActionHttpFailureV1 } from '@happier-dev/protocol/actions/externalActionHttpError';
import { projectRelayedHomeAuthorizationFailure, readSignedHomeAuthorizationHttpError, SignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
import { ExternalActionMachineNpmProfileAdmissionResponseV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import type { MachineNpmProfileAdmissionResponseV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { observeManagedChildApprovalExecution } from './managedChildApproval';
import { readDeploymentTargetRetentionMachineIds } from '@/deployments/targetEnablementRetention';
import { machineSetupPlanNeedsHomeSources } from '@/machines/setup/machineSetupPlanHomeSources';
import { DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1,
  DEPLOYMENT_PREPARE_SESSION_CHILD_ROLE_V1, DEPLOYMENT_REFERENCE_READ_CHILD_ROLE_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { readDeploymentReferenceServiceListEnvironmentIdV1 } from '@happier-dev/protocol/actions/specs/deploymentPreparationScope';
import { isProjectReadinessActionIdV1 } from '@happier-dev/protocol/actions/projectReadinessActionIdsV1';
import { PROJECT_SETUP_SET_ACTION_ID_V1, SESSION_CHECKOUT_REMOVAL_ACTION_IDS_V1, readProjectSetupSetChildRpcEffectV1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { ProjectSetupSetInputV1Schema, isProjectSetupSetChildInputV1 } from '@happier-dev/protocol/projects/projectSetupSetV1';
import type { RecordedApprovalExecutionObservationArgs } from '@/session/actions/createCliActionExecutorHarness';
export { mintExternalActionExecutionAuthorization, type ExternalActionAuthorizationHttpResult } from './externalActionAuthorizationHttp';
export const UNAVAILABLE_ON_SOMEONE_ELSES_COMPUTER_MESSAGE = 'Not available on someone else’s computer yet. Nothing was sent.';
import { AxiosHeaders } from 'axios';
import { readRetryLaterReason } from '@happier-dev/connection-supervisor';
import axios from '@/api/client/credentialAxios';
import { MachineAdminAccessSetInputV1Schema } from '@happier-dev/protocol/actions/specs/machine/adminAccess';
import { MachineAgentIsolationPreviewInputV1Schema, MachineAgentIsolationSetInputV1Schema, type MachineAgentIsolationPreviewInputV1, type MachineAgentIsolationSetInputV1 } from '@happier-dev/protocol/machines/agentIsolationV1';
import { type ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { MachineSetupApplyInputV1Schema, ManagedAcceptedV1Schema, managedMachineActionEndpointPathV1, type ManagedAcquireInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { readManagedMachine } from '@/machines/managed/readManagedMachine';
import { ManagedMachineControllerError } from '@/machines/managed/controllerErrors';
import { bindManagedRunStartV1 } from '@happier-dev/protocol/machines/managed/agentStartV1';
import { deriveWorkflowReplacementId } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { configuration } from '@/configuration';
import type { ManagedPresetAcquireOriginV1 } from '@happier-dev/cli-common/machines/managed';
import { prepareOriginalAccountManagedPresetAcquire, prepareOriginalAccountWorkflowPlacement } from './managedPresetOrigination';
import { projectExternalActionManagedAdmissionV1, projectExternalActionManagedAdmissionOperandV1, projectDeploymentPreparationAdmissionV1,
  projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { isDeploymentEnvironmentMachineReadAdmissionV1, isDeploymentDatabaseStatementWriteAdmissionV1, isDeploymentReadCarrierAdmissionV1, isSessionDeploymentTelemetryReadAdmissionV1, isTerminalDeploymentTelemetryReadAdmissionV1, projectDeploymentTelemetryReadAdmissionV1, readDeploymentDatabaseReadAccessBindingChildV1, readDeploymentReadAdmissionHomeIdV1, type DeploymentTelemetryReadAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { type InstallationRecipientV1, sealExternalActionOwnInstallationInvocationV1, isPlainRestrictedBackgroundStartBindingV1, isManagedControllerCodecActionV1, isDeploymentReadOnlyCarrierAdmissionV1, isRestrictedDeploymentCarrierCodecV1, readRestrictedDeploymentDatabaseWriteRefusalV1, isReviewedMachineSetupCodecV1, isTelemetryCollectorKeyPinRequiredV1, readExecutorKeyPinFromMachineContentV1, readTelemetryEnvironmentContentV1, sealManagedControllerActionCodecV1, type InstallationKeyPinV1, type RestrictedSessionBirthV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { MachineContentKeyUnavailableError, resolvePublishedMachineContentCodec } from '@/api/machine/machineDataEncryptionKey';
import { StoredMachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { computeMachineInstallationKeyFingerprintsV1, MachineInstallationMlDsa65PublicKeySchema, MachineInstallationXWingPublicKeySchema } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { readOwnMachineExecutorKeyPinV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import type { TelemetryCollectorKeyPinPortsV1 } from '@happier-dev/deployments/telemetry';
import { bindHomeDomainHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { DeploymentEnvironmentGetInputV1Schema, DeploymentEnvironmentGetResultV1Schema,
    DeploymentEnvironmentListInputV1Schema, DeploymentEnvironmentListResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createActionExecuteFailureError, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { materializeReviewDocumentEditionV1 } from '@happier-dev/protocol/reviews/reviewKindsV1';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { executeRequesterActionOperationV1, readRequesterOperationRequestV1, type RequesterOperationRequestV1 } from '@happier-dev/protocol/actions/operations/requesterReadV1';
import { ACTION_OPERATION_CANCEL_ACTION_ID_V1, ACTION_OPERATION_GET_ACTION_ID_V1, ACTION_OPERATION_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/operations/actionIdsV1';
import { ActionOperationGetV1ResponseSchema, ActionOperationListV1ResponseSchema, readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import { AsyncLocalStorage } from 'node:async_hooks';
import { prepareRetainedCrewRunStartsV1, type RetainedCrewRunStartsV1 } from '@happier-dev/protocol/sessions/crews/crewRowStartAvailabilityV1';
import type { RunOwnAgentV1 } from '@happier-dev/protocol/sessions/creation/restrictedStartAgentV1';
import { randomBytes, randomUUID } from 'node:crypto';

import { ExternalActionActionIdV1Schema, ExternalActionExecutionAuthorizationAnswerV1Schema, ExternalActionExecutionAuthorizationV1Schema, ExternalActionExecutionAuthorizationVerifyResponseV1Schema, ExternalActionRequestEnvelopeSchema, externalActionTargetsEqualV1, projectExternalActionWorkflowPreparationTargetV1, bindExternalActionExecutionAuthorizationHttpPathV1, bindExternalActionExecutionAuthorizationVerifyHttpPathV1, isScopedDetachedRunBindingV1, isScopedReviewStartBindingV1, startsEncryptedForeignRunV1 } from '@happier-dev/protocol/actions/externalActionApi';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  encodeExternalActionResolvedTargetV1,
  createDeploymentChildExecutionProofV1,
  readSessionSpawnNativeCredentialChildV1,
  readExternalActionBindingAuthority,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { isDeploymentReadActionIdV1,
  type ReviewedActionChildHttpProofV1, type RequesterRunTeamCredentialSelectionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { ActionExecutorContext, ExternalActionExecutionAuthorizationV1, ExternalActionMachineRpcExecutionV1, ExternalActionRequestEnvelope, ExternalActionTargetV1 } from '@happier-dev/protocol';
import {
  isHostAdmittedReviewedChildPolicyV1,
  readHostAdmittedReviewedChildHttpProofV1,
  readHostAdmittedReviewedChildV1,
  readHostAdmittedReviewedRootV1,
  readHostReviewedChildOperationV1,
  readHostReviewedParentV1,
} from '@happier-dev/protocol/actions/executor/deploymentRoleChild';

import { deriveDeploymentPrepareSessionSpawnInputV1, DeploymentPrepareInputV1Schema } from '@happier-dev/protocol/deployments/deploymentPreparationV1';
import { isSessionActionChildCreationRootV1, readSessionActionChildCreationRpcEffectV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationActionIdsV1';
import { buildSessionCreationDirectoryPreflightRequestV1, needsSessionCreationDirectoryApprovalPreflightV1,
  SessionCreationTargetPreparationRequestV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';
import { buildSessionActionChildCreationProofPayloadV1, deriveDeploymentPrepareSessionCreationIdentityV1,
  projectRestrictedSpawnPublicationFailureV1, publishRestrictedSpawnSessionV1,
  readRestrictedSpawnConnectedServiceSelectionV1,
  projectSessionSentSecretsV1, readRestrictedSpawnSavedSecretSelectionV1, readRestrictedSpawnTeamSelectionV1, readRequesterRunTeamCredentialSelectionV1,
  type RestrictedSpawnSelectedGrantV1, checkRestrictedSpawnSessionRecipientV1,
} from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { teamCredentialRefusalCodeV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { projectTeamDirectMaterialReconnectDenialV1 } from '@happier-dev/protocol/teams/credentials/directMaterialOpenerV1';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { MACHINE_ACCESS_CLASS_HTTP_HEADER_V1, MACHINE_MANAGE_REQUIRED, MACHINE_MANAGE_REQUIRED_MESSAGE, MachineAccessClassV1Schema, type MachineAccessClassV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import type { ActionRequiredAuthority } from '@happier-dev/protocol/actions/metadata';
import type { SessionInputSourceSessionV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SOCKET_RPC_EVENTS, SessionActionRpcOriginV1Schema, type WorkspaceSyncSourceWriterTargetRoutingV1,
  type WorkspaceSyncSourceExecutionV1 } from '@happier-dev/protocol/socketRpc';
import { isMachineReachableV1 } from '@happier-dev/protocol/machines/machineReachabilityV1';
import { isJsonObject, projectNativeJsonValueForTransport, sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1, ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionHttpErrorSchema, ExternalActionInstallationRecipientV1Schema, readForeignSessionCollectorRelaySourceV1, isExternalActionHomeRelayAccountEligible, projectExternalActionPendingResetStartAdmissionV1, projectExternalActionApprovalDecisionAdmissionV1, projectExternalActionTeamQuotaResourceIdV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { SESSION_HANDOFF_PREPARE_TARGET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { HandoffFiniteCarrierClaimV1Schema, OwnedHandoffFiniteCarrierClaimV1Schema } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { AdmittedFiniteTransferCarrierV1Schema, HandoffFiniteExportPreparedV1Schema } from '@happier-dev/protocol/socketRpc';
import { openExternalActionRequestV2, openExternalActionResponseV2, prepareRecipientSealedExternalActionTransportV2, projectExternalActionAccountMaterialV2, projectExternalActionEncryptionBindingV2, sealExternalActionRequestV2,
  isExternalActionInvocationTransportFrameV2, splitExternalActionInvocationContentV1, type ExternalActionEncryptionBindingV2, type ExternalActionEncryptionMaterialV2, type ExternalActionInvocationMaterialV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { isExternalActionAuthorizationBoundToEnvelope } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ProjectServiceRelocateInputV1Schema, isAdmittedProjectServiceMoveChildInputV1, readProjectServiceMoveChildEffectV1 } from '@happier-dev/protocol/workspaces/projectServiceRelocationV1';
import { TargetedActionRpcRequestV1Schema } from '@happier-dev/protocol/actions/actionRpcTransport';
import { DaemonLocalServiceLauncherStartRequestV1Schema, DaemonLocalServiceLauncherSnapshotRequestV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { projectApiTokenSessionSpawnAdmissionV1, readSessionPresetControllerV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { AccountScopedCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { isSessionProjectFilesSourceOpenChildInputV1, readManagedWorkflowProjectFilesPlacementV1, readSessionProjectFilesSourceOpenChildRpcEffectV1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import { SessionSpawnNewInputV2Schema, SessionSpawnNewTargetedAuthoringInputV2Schema, SessionSpawnNewHomeActionInputV2Schema, SessionSpawnNewMachineActionInputV2Schema, admitSessionSpawnNewActionInputV2, admitSessionSpawnNewTargetedAuthoringInputV2,
  projectSessionSpawnNewActionAuthoringInputV2, projectPresentSessionSpawnFirstInputCreationTagV1, type SessionSpawnNewInputV2,
  type SessionSpawnNewTargetedAuthoringInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { materializeSessionCreationActionInput } from '@happier-dev/protocol/actions/executor/sessionSpawn';
import { readSessionOriginAgentStartAdmissionV1 } from '@happier-dev/protocol/actions/executor/agentStartAdmission';
import type { ActionExecuteResult } from '@happier-dev/protocol';
import { type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ExternalActionExecutionAuthorizationRequestV1, ExternalActionRequesterHttpProjectionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { assertResolvedHomeTargetIdentity, type ResolvedHomeTarget } from '@happier-dev/cli-common/homeTarget';
import { resolveCliHomeTarget } from '@/server/homeTarget';
import { normalizeServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAuthTokenProvenance } from '@happier-dev/protocol/auth/authToken';
import type { AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decodeJwtPayload, readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readAccountEncryptionModeOnce } from '@/api/client/accountEncryptionMode';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { projectSessionMessageCollectBirthV1, projectStoredAccountAutomaticUsageLimitWaitV1, resolveSessionBirthSettingsV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { projectStoredAccountLeveledSettingsV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { type SessionMessageCollectBirthV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { formatOfflineActionMachineMessage } from '@/api/machine/formatOfflineActionMachineMessage';
import { listCurrentAccountMachines, readCurrentAccountMachineHostFactsFromPublication, type CurrentAccountMachineInventoryItem } from '@/api/machine/resolveCurrentAccountMachineTarget';
import { readMachineSessionStartProvenanceProtocolVersionV1, supportsMachineOperationProtocolCapabilityV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { projectBorrowedAgentAccountSettingsContext, projectSessionStartProvenanceForMachineVersionV1, retainAgentAccountStartSettingsV1,
  type AdmittedAgentAccountSettingsV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';
import { buildQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { readMultiProviderPoolAgentIdentitiesV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import { readSessionSpawnConfigurationSource } from '@happier-dev/protocol/actions/executor/sessionSpawn';
import { resolveOriginalAccountMachineTarget } from '@/api/machine/originalAccountTarget';
import { REVIEW_COMMENT_PUBLICATION_CLAIM_PATH_V1 } from '@happier-dev/protocol/reviews/comments/publicationTransport';
import { fetchAccountEncryptionCurrentness, fetchAccountSealEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { resolveSessionEncryptionContext } from '@/api/client/encryptionKey';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { buildScopedSessionBirthMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { createCliAccountScopedCryptoMaterialSnapshot, resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { hasStoredSessionCredentialProvenance, isMachineCliSignIn, type StoredCredentials } from '@/persistence';
import { ExternalActionSignedAuthenticationV1Schema, type ExternalActionSignedAuthenticationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { AUTHORITY_CEILING_HEADER_V1, resolveInvocationAuthority } from '@happier-dev/protocol/actions/invocationAuthority';
import { z } from 'zod/mini';
import { readProjectRequestRowsScopeV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { ExternalActionMachineBootstrapV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openResourceDataKeyEnvelope, requireOwnAccountSelfBirthRoot } from '@/api/encryption/resourceDataKey';
import { projectCarriedAskV1, type CarriedAskV1 } from '@happier-dev/protocol/approvals/carriedAskV1';
import { readWorkspaceSyncProjectOpenV1, readsWorkspaceSyncRequestRowsV1, WORKSPACE_SYNC_CLIENT_REQUIRED_CODE_V1, type PreparedWorkspaceSyncRequestV1, type WorkspaceSyncRequestRowsV1 } from '@happier-dev/protocol/workspaces/workspaceSyncRequestRowsV1';
import { attachSavedProviderDescribeV1, projectExternalActionRequesterInvocationV1, readManagedFiniteWakeControllerOwnerAccountIdV1, projectExternalActionRequesterInvocationContextV1, savedProviderDescribeTargetV1, openExternalActionInvocationTransportKeyV1, readManagedCreationControllerV1, ReviewRunKeyV1Schema, sealRestrictedReviewBirthV1, sealExternalActionRequesterAccountContextV1, sealVerifiedActionDeliveryV1, sealManagedCreationActionCodecV1, type ExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { encodeStoredCredentials, readAccountE2eeCustody } from '@/persistence';
import { prepareRequesterCredentials } from '@/api/accountSignInForOtherComputer';
import { ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { ACCOUNT_KEY_NOT_HERE, hasResourceContentRoot } from '@/api/encryption/resourceDataKey';
import { PQ_ACCOUNT_FOREIGN_MACHINE, PQ_ACCOUNT_FOREIGN_MACHINE_MESSAGE, createPairedTerminalSessionStartFailure, createPqAccountForeignMachineFailure, hasSessionMachineAccountEnrollment, readSessionMachineEncryptionRefusal } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { readsAccountContentOnMachineV1 } from '@happier-dev/protocol/actions/agentStartActions';
import { PROJECT_FINITE_ACTION_RPC_METHODS_V1 } from '@happier-dev/protocol/actions/projectActionFamily';
import { isProjectWorkspaceSyncOpenActionV1, isProjectWorkspaceSyncPreparationActionV1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { isMachineTerminalActionId } from '@happier-dev/protocol/actions/specs/machineTerminal';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import type { ManagedWakeTargetV1 } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import { MachineSetupPlanInputV1Schema, ManagedEnrollmentInstallationV1Schema, readMachineSetupPlanChildInputV1, isMachineSetupPlanRpcChildV1, MANAGED_CONTROL_ACTION_IDS_V1,
  ManagedAcquireInputV1Schema, ProvisionerProbeInputV1Schema, resolveManagedAcquireReviewV1,
  type MachineSetupApplyInputV1, type MachineSetupPlanInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { projectManagedMachineSetupCreationSourcesV1 } from '@happier-dev/cli-common/machines/managed/setupApply';
import { readRequesterAccountActionContext, readRequesterAccountActionTransportContext, rebindRequesterAccountActionContext, requesterAccountEncryptionMode, requesterTelemetryArtifact, type RequesterAccountAuthorizationHeaders, type TelemetryArtifactAuthorization } from "@/daemon/sessionEncryption/requesterAccountActionContext";
import { isExternalActionRequestAbort, refuseExternalActionPhase, traceExternalActionInnerStage, runTracedExternalActionInnerStage, readSessionInputAdmissionDiagnostic } from '@/daemon/externalActions/externalActionPhase';
import { projectExternalActionHandoffAdmissionV1, projectExternalActionRunNowIdempotencyKeyV1, projectExternalSessionCloudActionScopeV1, readExternalActionHandoffControllerV1, readExternalActionHandoffWorkspaceTargetAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { recordRequesterCurrentnessRefusal, rethrowRequesterHomeReadFailure,
  type RequesterCurrentnessRefusalBranch } from "@/daemon/sessionEncryption/requesterCurrentness";
import { exchangeAfterHomeReconnect, type HomeReadConnection } from '@/api/client/retryHomeOperation';
import { createAuthenticationHttpStatusError, createHttpStatusError, readServerRefusalCode } from '@/api/client/httpStatusError';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ACTION_ID_FAMILIES_V1, ActionIdSchema, SESSION_HANDOFF_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_OPEN_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1, requiresOriginalAccountInvocationMachineProofV1, isWorkspaceSyncRelationshipWriteActionId, isWorkspaceSyncRelationshipControlActionId, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { isScmDiffSummaryRunAction } from '@happier-dev/protocol/actions/actionSpecs';
import { readDiscussionSecondOpinionModelChildV1 } from '@happier-dev/protocol/discussions/secondOpinionActions';
import { DiscussionDetailsResponseV1Schema, DiscussionListResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { DiscussionStoredParticipantsListResponseV1Schema } from '@happier-dev/protocol/discussions/participants';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import type { RpcHandlerContext } from '@/api/rpc/types';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { buildDiscussionModelSessionCreationProofPayloadV1, checkManagedFiniteWakeInstallationRecipientV1, loadInstallationKeysV1, loadInstallationRecipientV1, readAuthorizationRecipientV1, readBackgroundStartRecipientV1, checkActionDeliveryInstallationRecipientV1, projectGuestInstallationRefusalV1, type SessionCreationAuthorizationV1, type VerifiedInstallationRecipientV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { DiscussionSealedParticipantLaunchV1Schema, isDiscussionCrewParticipantLaunch, matchesDiscussionParticipantLaunchReservationV1,
  modelParticipantLaunchesEqual, type DiscussionParticipantLaunchReservationV1, type DiscussionStoredParticipantLaunchV1 } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import { isSessionStopChildRootV1, isSessionStopChildV1 } from '@happier-dev/protocol/actions/sessionFolders';
import { isDeploymentActionIdV1, isDeploymentBackupEvidenceActionIdV1, deploymentChildEffectActionIdForRootV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { VERIFY_SAVED_SECRET_SOURCE_ACTION_ID_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionIdsV1';
import { readDeploymentChildRpcV1, type DeploymentChildRpcV1, doesDeploymentChildInputMatchRootV1 } from '@happier-dev/protocol/deployments/deploymentChildRpcV1';
import type { DeploymentChildRoutingV1 } from '@happier-dev/protocol/deployments/deploymentChildRoutingV1';
import { DeploymentDeployActionInputV1Schema } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { isRequestedTeamCredentialProviderModelSelectionV1, type SessionTeamCredentialBindingIntentV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { ActionOperationAddressV1Schema } from '@happier-dev/protocol/actions/specs/actionOperations';
import { DEPLOYMENT_PENDING_OPERATION_CANCEL_HTTP_PATH_V1 } from '@happier-dev/protocol/deployments/deploymentPendingAdmissionV1';
import { BOT_TEMPLATE_ACTION_IDS_V1, BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 } from '@happier-dev/protocol/bots/templates/botTemplateActionIdsV1';
import { BotTemplateInstantiateInputV1Schema } from '@happier-dev/protocol/bots/templates/botTemplateActionSchemasV1';
import { logger } from '@/ui/logger';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { readRetainedVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { readOwnInstallationRecipient, withInstallationXWing } from '@/daemon/externalActions/openInstalledControllerCodec';

export { createExternalActionAuthorizedRequestHeaders, resolveExternalActionRequesterServerRequestHeaders };

export type ExternalActionMachineRequestSigningKey = string | Uint8Array;
export type DeploymentArchiveOriginForHost = NonNullable<NonNullable<ExternalActionMachineRpcExecutionV1['deploymentChildExecution']>['archiveOrigin']>;

type RootOpenFailurePhase = Parameters<NonNullable<Parameters<typeof openExternalActionRequestV2>[0]['onFailure']>>[0]['phase'];
export type DeploymentChildDerivationRefusal = 'child_invalid' | 'child_input_mismatch'
  | 'root_envelope_invalid' | 'root_custody_unavailable' | 'root_cancelled'
  | 'root_binding_mismatch' | 'root_encryption_unavailable' | `root_open_${RootOpenFailurePhase}`;

type ReviewedExternalActionInput = Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1; envelope: unknown; signal?: AbortSignal;
  onRefused?: (reason: DeploymentChildDerivationRefusal) => void;
}>;
type ReviewedExternalActionRecipient = Readonly<{
  machineId: string; installationId: string; serverIdentityId: string; installationPrivateKey: Uint8Array;
  isCurrent(): Promise<boolean>;
}>;

/** A retained root is opened only with its admitted requester or exact installation. */
export function readReviewedExternalActionInput(input: ReviewedExternalActionInput): Promise<unknown>;
export function readReviewedExternalActionInput(input: ReviewedExternalActionInput, recipient: ReviewedExternalActionRecipient): Promise<Readonly<{
  material: ExternalActionEncryptionMaterialV2;
  sessionDataKey?: Uint8Array;
}> | null>;
export async function readReviewedExternalActionInput(input: ReviewedExternalActionInput,
  ingressRecipient?: ReviewedExternalActionRecipient): Promise<unknown> {
  const refuse = (reason: DeploymentChildDerivationRefusal) => { input.onRefused?.(reason); return null; };
  const binding = input.authorization.binding;
  const envelope = ExternalActionRequestEnvelopeSchema.safeParse(input.envelope);
  const requester = readRequesterAccountActionTransportContext(input.authorization);
  if (!envelope.success) return refuse('root_envelope_invalid');
  if (input.signal?.aborted) return refuse('root_cancelled');
  if (!isExternalActionAuthorizationBoundToEnvelope(binding,
    { actionId: binding.actionId, machineId: binding.machineId, envelope: envelope.data })) return refuse('root_binding_mismatch');
  let invocationMaterial: ExternalActionInvocationMaterialV2 | null = null;
  if (ingressRecipient || input.authorization.invocationTransportKey) {
    const tokenSession = 'credentialId' in binding && isOriginalSessionInputAccountActionCustody(binding);
    if (envelope.data.v !== 2 || !isExternalActionInvocationTransportFrameV2(envelope.data.payload.c,
      tokenSession ? 'current' : 'predecessor')) return refuse('root_envelope_invalid');
    const installed = ingressRecipient ? null : readInstallationIdentityIfExistsSync();
    const isCurrent = requester?.isCurrent ?? readRetainedVerifiedExternalActionRequester(input.authorization)?.isCurrent;
    const recipient = ingressRecipient ?? (installed && isCurrent ? {
      machineId: binding.machineId, serverIdentityId: binding.serverIdentityId, installationId: installed.installationId,
      installationPrivateKey: decodeBase64(installed.privateKey, 'base64url'), isCurrent,
    } : undefined);
    if (!recipient || !await recipient.isCurrent()) return refuse('root_custody_unavailable');
    if (input.signal?.aborted) return refuse('root_cancelled');
    if (ingressRecipient) return await withInstallationXWing(recipient, installationXWing => openExternalActionInvocationTransportKeyV1({
      ...recipient, installationXWing, authorization: input.authorization, includeSessionMaterial: true,
    })) ?? refuse('root_encryption_unavailable');
    invocationMaterial = await withInstallationXWing(recipient, installationXWing =>
      openExternalActionInvocationTransportKeyV1({ ...recipient, installationXWing, authorization: input.authorization }));
    if (!invocationMaterial) return refuse('root_encryption_unavailable');
  }
  if (!requester && !invocationMaterial) {
    const root = readRetainedVerifiedExternalActionRequester(input.authorization);
    if (root?.openedCiDeploymentRoot === undefined || !await root.isCurrent()
      || !await input.authorization.requesterAccountProjection?.isCurrent()) return refuse('root_custody_unavailable');
    return input.signal?.aborted ? refuse('root_cancelled') : root.openedCiDeploymentRoot;
  }
  let value: unknown = envelope.data.v === 1 ? envelope.data.input : undefined;
  if (envelope.data.v === 2) {
    const encryption = invocationMaterial ? { serverIdentityId: binding.serverIdentityId, material: invocationMaterial }
      : await requester?.resolveEncryption(input.signal);
    if (!encryption || encryption.serverIdentityId !== binding.serverIdentityId) return refuse('root_encryption_unavailable');
    value = openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: envelope.data, material: encryption.material, binding: {
      serverIdentityId: binding.serverIdentityId, accountId: binding.accountId, actionId: binding.actionId,
      requestId: binding.requestId, target: binding.target,
      ...('authentication' in binding ? { authentication: { kind: binding.authentication.kind,
        tokenEpoch: binding.authentication.tokenEpoch } } : { credentialId: binding.credentialId }),
    }, ...(input.onRefused ? { onFailure: failure => input.onRefused!(`root_open_${failure.phase}`) } : {}) })?.input;
  }
  return !input.signal?.aborted ? value : refuse('root_cancelled');
}

async function readReviewedSessionSpawnInput(
  input: Parameters<typeof readReviewedExternalActionInput>[0],
): Promise<SessionSpawnNewInputV2 | null> {
  const root = await readReviewedExternalActionInput(input);
  if (input.authorization.binding.actionId === 'deployments.prepare') {
    const preparation = DeploymentPrepareInputV1Schema.safeParse(root);
    const spawn = preparation.success ? deriveDeploymentPrepareSessionSpawnInputV1(preparation.data) : null;
    return spawn ? admitSessionSpawnNewActionInputV2(spawn) : null;
  }
  const parsed = SessionSpawnNewMachineActionInputV2Schema.safeParse(root);
  return parsed.success ? admitSessionSpawnNewActionInputV2(parsed.data) : null;
}

/** The receiving checkout opens the unchanged setup decision through requester custody. */
export async function isReviewedProjectSetupSetChild(input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1; envelope: unknown; actionId: string;
  machineId: string; params: unknown; method?: string; signal?: AbortSignal;
}>): Promise<boolean> {
  const binding = input.authorization.binding;
  if (binding.actionId !== PROJECT_SETUP_SET_ACTION_ID_V1 || !input.method
    || readProjectSetupSetChildRpcEffectV1(binding.actionId, input.method) !== input.actionId) return false;
  const root = ProjectSetupSetInputV1Schema.safeParse(await readReviewedExternalActionInput(input));
  return root.success && root.data.workspace.machineId === input.machineId
    && isProjectSetupSetChildInputV1(root.data, input.actionId, input.params, binding.serverIdentityId);
}

export async function isReviewedSessionProjectFilesSourceChild(input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1; envelope: unknown; actionId: string;
  machineId: string; params: unknown; method?: string; signal?: AbortSignal;
  reviewedChild?: ReviewedActionChildHttpProofV1;
}>): Promise<boolean> {
  const binding = input.authorization.binding;
  if (!input.method
    || readSessionProjectFilesSourceOpenChildRpcEffectV1(binding, input.method, input.reviewedChild) !== input.actionId) {
    return false;
  }
  const workflow = readManagedWorkflowProjectFilesPlacementV1(binding);
  if (workflow) {
    const envelope = ExternalActionRequestEnvelopeSchema.safeParse(input.envelope);
    if (input.signal?.aborted || !envelope.success || !isExternalActionAuthorizationBoundToEnvelope(binding,
      { actionId: binding.actionId, machineId: binding.machineId, envelope: envelope.data })) return false;
  }
  const rootInput = workflow ? undefined : await readReviewedExternalActionInput(input);
  return isSessionProjectFilesSourceOpenChildInputV1({
    binding, rootInput, reviewedChild: input.reviewedChild, machineId: input.machineId, params: input.params,
  });
}

/** A finite target Plan retains the unchanged combined root and requester custody. */
export async function isReviewedMachineSetupPlanChild(input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1; envelope: unknown; actionId: string;
  machineId: string; params: unknown; method?: string; signal?: AbortSignal;
}>): Promise<boolean> {
  if (input.actionId !== 'machines.setup.plan'
    || (input.method ?? RPC_METHODS.MACHINE_SETUP_PLAN) !== RPC_METHODS.MACHINE_SETUP_PLAN) return false;
  const rootInput = await readReviewedExternalActionInput(input);
  if (!rootInput || typeof rootInput !== 'object' || !('homeId' in rootInput)
    || rootInput.homeId !== input.authorization.binding.serverIdentityId) return false;
  return readMachineSetupPlanChildInputV1({ rootActionId: input.authorization.binding.actionId,
    rootInput, machineId: input.machineId, input: input.params }) !== null;
}

/** The effect owner opens the unchanged deploy root through existing requester custody. */
export async function readReviewedDeploymentDeployInput(input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1; envelope: unknown; signal?: AbortSignal;
}>) {
  const actionId = input.authorization.binding.actionId;
  if (actionId !== 'deployments.deploy') return null;
  const root = await readReviewedExternalActionInput(input);
  const parsed = DeploymentDeployActionInputV1Schema.safeParse(root);
  return parsed.success ? parsed.data : null;
}

/** Cancellation spends only the operation Address opened from its fresh root. */
export async function readReviewedActionOperationCancelAddress(input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1; envelope: unknown; signal?: AbortSignal;
}>): Promise<z.infer<typeof ActionOperationAddressV1Schema> | null> {
  const binding = input.authorization.binding;
  if (binding.actionId !== 'action.operations.cancel') return null;
  const parsed = ActionOperationAddressV1Schema.safeParse(await readReviewedExternalActionInput(input));
  if (!parsed.success || parsed.data.machineId !== binding.machineId
    || !await isServerProfileHomeIdentity(parsed.data.serverId, binding.serverIdentityId)) return null;
  return !input.signal?.aborted ? parsed.data : null;
}

/** Select the Deploy corridor where another person's computer steers or receives: it can't open the encrypted root. */
export function requiresDeploymentChildSourceProof(input: Readonly<{
  binding: ExternalActionExecutionAuthorizationV1['binding'];
  child: Pick<DeploymentChildRoutingV1, 'machineId' | 'installationId'>;
  receivingCustodianAccountId?: string;
}>): boolean {
  const { binding, child, receivingCustodianAccountId = binding.accountId } = input;
  return binding.deploymentChildRoot === true && 'authentication' in binding
    && binding.accountEncryptionMode === 'e2ee'
    && (binding.accountId !== binding.custodianAccountId || binding.accountId !== receivingCustodianAccountId)
    && !binding.managedAdmission && !binding.managedContinuation && !binding.managedAccountExecutor
    && (child.machineId !== binding.machineId || child.installationId !== binding.installationId);
}

/** Transport admission only; the receiver separately binds private candidate/receipt source before native work. */
export async function readReviewedDeploymentChildRoot(input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1; envelope: unknown; actionId: string;
  machineId: string; params: unknown; method?: string; signal?: AbortSignal;
  reviewedChild?: ReviewedActionChildHttpProofV1;
  onRefused?: (reason: DeploymentChildDerivationRefusal) => void;
}>) {
  const child = readDeploymentChildRpcV1({ deploymentChildRoot: input.authorization.binding.deploymentChildRoot, rootActionId: input.authorization.binding.actionId,
    rootPreparationAdmission: input.authorization.binding.deploymentPreparationAdmission, reviewedChild: input.reviewedChild,
    effectActionId: input.actionId, method: input.method ?? RPC_METHODS.DAEMON_DEPLOYMENT_CHILD, params: input.params });
  if (!child || child.machineId !== input.machineId) { input.onRefused?.('child_invalid'); return null; }
  const rootInput = await readReviewedExternalActionInput(input);
  if (rootInput === null || rootInput === undefined) return null;
  const matches = doesDeploymentChildInputMatchRootV1({ rootActionId: input.authorization.binding.actionId, rootInput, child,
    rootBinding: input.authorization.binding,
    rootRequestId: input.authorization.binding.requestId,
    rootPreparationAdmission: input.authorization.binding.deploymentPreparationAdmission, reviewedChild: input.reviewedChild,
    rootReviewedChildPlan: input.authorization.binding.deploymentReviewedChildPlan });
  if (!matches) { input.onRefused?.('child_input_mismatch'); return null; }
  const parentInput = projectNativeJsonValueForTransport(rootInput);
  const isParentInputRecord = (value: typeof parentInput): value is Readonly<Record<string, typeof parentInput>> =>
    Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  if (!isParentInputRecord(parentInput)) return null;
  return { actionId: input.authorization.binding.actionId, input: parentInput };
}

export async function isReviewedDeploymentChild(input: Parameters<typeof readReviewedDeploymentChildRoot>[0]): Promise<boolean> {
  return await readReviewedDeploymentChildRoot(input) !== null;
}

/** Bind the signed child digest to the Agent selected in the opened Session root. */
export async function isReviewedSessionAgentReadinessChild(input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1; envelope: unknown; actionId: string;
  machineId: string; params: unknown; method?: string; signal?: AbortSignal;
  reviewedChild?: ReviewedActionChildHttpProofV1;
}>): Promise<boolean> {
  const binding = input.authorization.binding;
  const actionId = readSessionAgentReadinessChildActionV1(binding, input.reviewedChild);
  if (!actionId || actionId !== input.actionId || binding.machineId !== input.machineId
    || resolveMachineRpcExternalActionEffectV1(input.method ?? '', binding, undefined, input.reviewedChild) !== actionId) return false;
  const template = binding.actionId === BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1
    ? BotTemplateInstantiateInputV1Schema.safeParse(await readReviewedExternalActionInput(input)) : undefined;
  const root = template
    ? template.success ? admitSessionSpawnNewActionInputV2(template.data.creation) : null
    : await readReviewedSessionSpawnInput(input);
  if (!root || root.executionTarget.machineId !== input.machineId) return false;
  const { resolveSessionCreationAgentTarget } = await import('@/session/creation/resolveSessionCreationAgentTarget');
  const selected = resolveSessionCreationAgentTarget(root.agentTarget);
  if (!selected) return false;
  const agent = { agentId: selected.agentId,
    ...(root.agentTarget.definitionId === undefined ? {} : { definitionId: root.agentTarget.definitionId }) };
  let childInput: unknown;
  if (actionId === SESSION_AGENT_READINESS_CHILDREN_V1.inventory.action) {
    childInput = { machineId: input.machineId, serverId: root.executionTarget.serverId, ...agent, refresh: true };
    if (input.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
      if (!sameStrictJsonValue(input.params, { machineId: input.machineId, selection: 'agents' })) return false;
    } else {
      const requests: unknown = input.params && typeof input.params === 'object' ? Reflect.get(input.params, 'requests') : undefined;
      if (!Array.isArray(requests)) return false;
      const definitionRequest: unknown = requests.find(request => request && typeof request === 'object'
        && Reflect.get(request, 'id') === 'tool.acpAgentInventory');
      const definitions = definitionRequest && typeof definitionRequest === 'object'
        ? MachineAcpInventoryRequestSchema.safeParse(Reflect.get(definitionRequest, 'params')) : null;
      if (definitions && (!definitions.success || !agent.definitionId || definitions.data.definitions.length !== 1
        || definitions.data.definitions[0]?.definitionId !== agent.definitionId)) return false;
      const hasAgentProbe = requests.some(request => request && typeof request === 'object'
        && Reflect.get(request, 'id') === `cli.${agent.agentId}`);
      const expected = buildMachineAgentsDetectRequest({ agents: hasAgentProbe ? [{ agentId: agent.agentId, title: agent.agentId }] : [],
        ...(definitions?.success ? { definitions: definitions.data.definitions } : {}), refresh: true, readinessOnly: true });
      if (!expected.requests?.length || !sameStrictJsonValue(input.params, expected)) return false;
    }
  } else if (actionId === SESSION_AGENT_READINESS_CHILDREN_V1.acquire.action) {
    const request = DaemonAgentInstallStartRequestSchema.safeParse(input.params);
    if (!request.success || (request.data.intent !== 'install' && request.data.intent !== 'update')) return false;
    childInput = { machineId: input.machineId, ...agent, intent: request.data.intent,
      ...(root.agentInstallConsent === undefined ? {} : { consent: root.agentInstallConsent }) };
    if (!sameStrictJsonValue(input.params, { ...agent, intent: request.data.intent,
      consent: readRecord(getActionSpec(actionId).inputSchema.parse(childInput)).consent })) return false;
  } else {
    const request = DaemonAgentInstallReadRequestSchema.safeParse(input.params);
    if (!request.success || request.data.cursor !== 0) return false;
    childInput = { machineId: input.machineId, jobId: request.data.jobId, waitForTerminal: request.data.waitForTerminal };
  }
  const normalized = getActionSpec(actionId).inputSchema.safeParse(childInput);
  return normalized.success && computeActionInputApprovalDigestV1(actionId, normalized.data) === input.reviewedChild?.inputDigest;
}

/** Initial native delivery spends only the Team selection in the approved spawn. */
export async function isReviewedSessionSpawnNativeCredentialChild(input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1; envelope: unknown; actionId: string;
  machineId: string; params: unknown;
  binding: Exclude<SessionTeamCredentialBindingIntentV1, { resourceId: null }>;
  agentTargetKey: string; modelId: string; signal?: AbortSignal;
}>): Promise<boolean> {
  const root = input.authorization.binding;
  const facet = input.binding.nativeDelivery;
  const request = readSessionSpawnNativeCredentialChildV1({ rootActionId: root.actionId,
    effectActionId: input.actionId, method: 'machines.managed.credentials.install',
    managedAdmission: projectExternalActionManagedAdmissionV1(input.actionId, input.params), params: input.params });
  if (!request || !facet || input.binding.slot.kind !== 'provider_model'
    || input.binding.deliveryMode !== 'vendor-native' || !input.binding.teamId
    || root.machineId !== input.machineId || root.installationId !== facet.guestInstallationId
    || request.homeId !== root.serverIdentityId || request.managedId !== facet.managedId
    || request.bindingKey !== facet.bindingKey || request.expectedResourceRevision !== input.binding.expectedResourceRevision
    || request.expectedSourceRevision !== facet.sourceRevision || request.expectedProviderTicket !== facet.providerTicket) return false;
  const reviewed = await readReviewedSessionSpawnInput(input);
  if (!reviewed || reviewed.executionTarget.machineId !== input.machineId
    || buildBackendTargetKeyV2(reviewed.agentTarget) !== input.agentTargetKey) return false;
  const selected = reviewed.teamCredentialBindings?.find(binding => binding.slot.kind === 'provider_model');
  if (!selected || selected.resourceId === null || selected.resourceId !== input.binding.resourceId
    || selected.expectedResourceRevision !== input.binding.expectedResourceRevision
    || selected.teamId !== input.binding.teamId || selected.deliveryMode !== 'vendor-native') return false;
  // The person names the key and the model; this computer resolved the rest for its own start.
  const model = input.binding.providerModelSelection;
  return isRequestedTeamCredentialProviderModelSelectionV1(selected.providerModelSelection, model)
    && !!model?.application && model.agentTargetKey === input.agentTargetKey && model.modelId === input.modelId
    && model.executionMachineId === input.machineId && model.nativeSource?.sourceRevision === facet.sourceRevision
    && model.nativeSource.providerTicket === facet.providerTicket;
}

/** Open the unchanged parent using its admitted requester custody. */
export async function isReviewedSessionStopChild(input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1; envelope: unknown; actionId: string;
  machineId: string; params: unknown; method?: string; target?: unknown; signal?: AbortSignal;
}>): Promise<boolean> {
  if (!isSessionStopChildRootV1(input.authorization.binding.actionId) || input.actionId !== 'session.stop') return false;
  const rootInput = await readReviewedExternalActionInput(input);
  return rootInput != null && isSessionStopChildV1({ rootActionId: input.authorization.binding.actionId,
    effectActionId: input.actionId, method: input.method ?? RPC_METHODS.STOP_SESSION,
    target: input.target, params: input.params, rootInput });
}

/** The unchanged Move envelope is opened only with its admitted requester's material. */
export async function readReviewedServiceMoveInput(input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1; envelope: unknown; signal?: AbortSignal;
}>) {
  if (input.authorization.binding.actionId !== 'projects.service.relocate') return null;
  const parsed = ProjectServiceRelocateInputV1Schema.safeParse(await readReviewedExternalActionInput(input));
  return parsed.success && parsed.data.workspace.serverId === input.authorization.binding.serverIdentityId ? parsed.data : null;
}

export type DiscussionSessionCreationRefusal =
  | 'discussion_child_input'
  | 'discussion_requester'
  | 'discussion_spawn_home'
  | 'discussion_reviewed_home'
  | 'discussion_resource'
  | 'discussion_slot'
  | 'discussion_launch';

/** A source signature alone never authorizes arbitrary Session creation at another installation. */
export async function readReviewedSessionActionCreation(input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1; envelope: unknown; actionId: string;
  machineId: string; params: unknown; method?: string; signal?: AbortSignal; reviewedChild?: ReviewedActionChildHttpProofV1;
  onRefused?: (reason: DeploymentChildDerivationRefusal) => void;
  onDiscussionRefused?: (reason: DiscussionSessionCreationRefusal) => void;
  reservedDiscussionParticipantLaunch?: DiscussionParticipantLaunchReservationV1;
}>) {
  const refuse = (reason: DeploymentChildDerivationRefusal) => { input.onRefused?.(reason); return null; };
  const method = input.method ?? RPC_METHODS.SESSION_SPAWN_NEW;
  const binding = input.authorization.binding;
  if (input.actionId !== readSessionActionChildCreationRpcEffectV1(method, binding,
    { machineId: input.machineId, installationId: binding.installationId }, input.reviewedChild)) return refuse('child_invalid');
  const wrapper = TargetedActionRpcRequestV1Schema.safeParse(input.params);
  const params = wrapper.success ? wrapper.data.input : input.params;
  const admitted = (root: unknown, child: unknown, discussionParticipantLaunch?: DiscussionStoredParticipantLaunchV1,
    reservation?: ActionExecutorContext['reservedDiscussionParticipantLaunch']) => {
    const parentInput = projectNativeJsonValueForTransport(root);
    if (!isJsonObject(parentInput)) return null;
    return { parent: { actionId: binding.actionId, input: parentInput }, child: projectNativeJsonValueForTransport(child),
      discussionParticipantLaunch, reservation };
  };
  if (binding.actionId !== 'discussion.second_opinion.start') {
    const root = DeploymentPrepareInputV1Schema.safeParse(await readReviewedExternalActionInput(input));
    const identity = deriveDeploymentPrepareSessionCreationIdentityV1(binding);
    const recipe = root.success ? deriveDeploymentPrepareSessionSpawnInputV1(root.data) : null;
    if (!root.success || !identity || !recipe || recipe.executionTarget.machineId !== input.machineId) return refuse('child_invalid');
    // Directory preflight precedes Session admission's creation-key materialization.
    // Its private proof still binds the root-derived recipe; birth binds the admitted input.
    const spawn = method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT ? recipe
      : materializeSessionCreationActionInput('session.spawn_new', recipe, { actionRequestId: identity.requestId });
    if (computeActionInputApprovalDigestV1('session.spawn_new', spawn) !== input.reviewedChild?.inputDigest) return refuse('child_input_mismatch');
    if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) {
      const preflight = SessionCreationTargetPreparationRequestV1Schema.safeParse(params);
      return preflight.success && needsSessionCreationDirectoryApprovalPreflightV1(recipe)
        && sameStrictJsonValue(preflight.data, buildSessionCreationDirectoryPreflightRequestV1(recipe.directory))
        ? admitted(root.data, preflight.data) : refuse('child_input_mismatch');
    }
    return sameStrictJsonValue(spawn, params) ? admitted(root.data, spawn) : null;
  }
  const refuseDiscussion = (reason: DiscussionSessionCreationRefusal) => { input.onDiscussionRefused?.(reason); return null; };
  const derived = readDiscussionSecondOpinionModelChildV1(await readReviewedExternalActionInput(input),
    input.machineId, params, input.method);
  if (!derived) return refuseDiscussion('discussion_child_input');
  const requester = readRequesterAccountActionContext(input.authorization);
  const serverId = input.authorization.requesterAccountProjection?.serverId;
  if (!requester || !serverId) return refuseDiscussion('discussion_requester');
  if (derived.spawn && !await isServerProfileHomeIdentity(serverId, derived.spawn.executionTarget.serverId)) {
    return refuseDiscussion('discussion_spawn_home');
  }
  if (!await isServerProfileHomeIdentity(serverId, derived.executionTarget.serverId)) return refuseDiscussion('discussion_reviewed_home');
  const headers = { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
    Authorization: `Bearer ${requester.credentials.token}`, [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' };
  const read = async (path: string) => {
    if (input.signal?.aborted) return null;
    const response = await axios.get<unknown>(`${normalizeServerHttpBaseUrl(requester.serverHttpBaseUrl)}${path}`, {
      headers, ...(input.signal ? { signal: input.signal } : {}), validateStatus: () => true,
    });
    return response.status >= 200 && response.status < 300 && !input.signal?.aborted ? response.data : null;
  };
  try {
    const restored = derived.spawn ? null : DiscussionListResponseV1Schema.safeParse(await read(
      `/v1/discussions?creationLocalId=${encodeURIComponent(derived.root.retry.creationLocalId)}`));
    const discussionId = derived.spawn?.discussionParticipant?.discussionId
      ?? (restored?.success && restored.data.discussions.length === 1 ? restored.data.discussions[0]?.id : undefined);
    if (!discussionId) return refuseDiscussion('discussion_resource');
    const resource = DiscussionDetailsResponseV1Schema.safeParse(await read(`/v1/discussions/${encodeURIComponent(discussionId)}`));
    if (!resource.success || resource.data.discussion.id !== discussionId || resource.data.discussion.archivedAt !== null
      || resource.data.discussion.ownerAccountId !== input.authorization.binding.accountId
      || resource.data.discussion.creationLocalId !== derived.root.retry.creationLocalId) return refuseDiscussion('discussion_resource');
    const roster = DiscussionStoredParticipantsListResponseV1Schema.safeParse(await read(`/v1/discussions/${encodeURIComponent(discussionId)}/participants`));
    if (!roster.success || roster.data.discussionId !== discussionId || roster.data.ownerAccountId !== input.authorization.binding.accountId) return refuseDiscussion('discussion_resource');
    const reservation = input.reservedDiscussionParticipantLaunch
      ?? (wrapper.success ? wrapper.data.reservedDiscussionParticipantLaunch : undefined);
    // Two reviewers can share one computer and folder. A sealed preflight belongs to the place that holds its launch.
    const sealedPlace = !derived.spawn && reservation ? roster.data.participants.find(participant => 'launch' in participant
      && modelParticipantLaunchesEqual(participant.launch, reservation.reserved))?.participant : undefined;
    const reviewed = sealedPlace?.kind === 'model' ? readDiscussionSecondOpinionModelChildV1(derived.root, input.machineId, params,
      input.method, sealedPlace.participantSlotId) : derived;
    if (!reviewed) return refuseDiscussion('discussion_slot');
    const slot = roster.data.participants.find(participant => participant.participant.kind === 'model'
      && participant.participant.participantSlotId === reviewed.reviewer.participantSlotId);
    if (!slot || !('launch' in slot) || slot.answerPolicy !== 'when_addressed') return refuseDiscussion('discussion_slot');
    const sealed = DiscussionSealedParticipantLaunchV1Schema.safeParse(slot.launch);
    const launch = sealed.success ? reservation?.launch : slot.launch;
    if (!launch || isDiscussionCrewParticipantLaunch(launch) || !('executionTarget' in launch)
      || (sealed.success
        ? !reservation || !reviewed.matchesLaunch(sealed.data, reservation.reserved)
          || !reviewed.spawn && !matchesDiscussionParticipantLaunchReservationV1(reservation, launch)
        : reservation !== undefined)) return refuseDiscussion('discussion_launch');
    return reviewed.matchesLaunch({ ...launch, executionTarget: { ...launch.executionTarget,
      serverId: reviewed.executionTarget.serverId } })
      && !input.signal?.aborted ? admitted(reviewed.root, reviewed.spawn ?? params, slot.launch, reservation ?? launch)
      : refuseDiscussion('discussion_launch');
  } catch (error) { rethrowRequesterHomeReadFailure(error); return null; }
}
export async function isReviewedSessionActionCreationChild(input: Parameters<typeof readReviewedSessionActionCreation>[0]): Promise<boolean> {
  return await readReviewedSessionActionCreation(input) !== null;
}

type PrepareSessionCreationRefusalReason =
  | 'root_unavailable'
  | 'operands_invalid'
  | 'child_not_reviewed'
  | 'child_request_id'
  | 'machine_admission_missing'
  | 'machine_admission_installation'
  | 'machine_admission_actor'
  | 'machine_admission_custodian'
  | 'spawn_target'
  | 'spawn_not_derived'
  | 'public_input'
  | 'envelope_missing'
  | 'envelope_unbound'
  | 'execution_unavailable';

type PrepareSessionCreationAuthorizationResult =
  | Readonly<{ ok: true; authorization: SessionCreationAuthorizationV1 }>
  | Readonly<{ ok: false; reason: PrepareSessionCreationRefusalReason }>;

/** The admitted Prepare receiver binds its one canonical Session child to the actual birth body. */
export function createPrepareSessionCreationAuthorization(input: Readonly<{
  context: ActionExecutorContext & Partial<Pick<RpcHandlerContext, 'machineAdmission' | 'verifyMachineAdmissionCurrent'>>;
  publicInput: SessionSpawnNewInputV2;
  installationId: string;
  privateKey: ExternalActionMachineRequestSigningKey;
}>): PrepareSessionCreationAuthorizationResult {
  const { context } = input;
  const authorization = context.externalActionExecutionAuthorization;
  const parent = readHostReviewedParentV1(context);
  const child = readHostAdmittedReviewedChildV1(context);
  const root = DeploymentPrepareInputV1Schema.safeParse(parent?.input);
  const spawn = SessionSpawnNewMachineActionInputV2Schema.safeParse(child?.input);
  const admission = context.machineAdmission;
  const identity = authorization && deriveDeploymentPrepareSessionCreationIdentityV1(authorization.binding);
  // The fixed reason is safe for the Action result and the diagnostic log.
  const refused = (reason: PrepareSessionCreationRefusalReason): PrepareSessionCreationAuthorizationResult => {
    try { logger.warnLocalFile('[SessionCreation] Prepare creation authorization refused', { reason }); } catch { /* Best effort. */ }
    return { ok: false, reason };
  };
  if (!authorization || !identity) return refused('root_unavailable');
  if (!root.success || !spawn.success || root.data.sessionRef) return refused('operands_invalid');
  if (parent?.actionId !== 'deployments.prepare' || child?.actionId !== 'session.spawn_new' || child.role !== DEPLOYMENT_PREPARE_SESSION_CHILD_ROLE_V1) return refused('child_not_reviewed');
  if (context.actionRequestId !== identity.requestId) return refused('child_request_id');
  if (!context.verifyMachineAdmissionCurrent || !admission) return refused('machine_admission_missing');
  if (admission.machineId !== authorization.binding.machineId || admission.installationId !== input.installationId
    || admission.installationId !== authorization.binding.installationId) return refused('machine_admission_installation');
  if (admission.actorAccountId !== authorization.binding.accountId) return refused('machine_admission_actor');
  if (admission.custodianAccountId !== authorization.binding.custodianAccountId) return refused('machine_admission_custodian');
  if (spawn.data.executionTarget?.machineId !== admission.machineId
    || spawn.data.executionTarget.serverId !== root.data.workspace.serverId) return refused('spawn_target');
  if (!sameStrictJsonValue(spawn.data, materializeSessionCreationActionInput('session.spawn_new',
    deriveDeploymentPrepareSessionSpawnInputV1(root.data), context))) return refused('spawn_not_derived');
  if (!sameStrictJsonValue(input.publicInput, admitSessionSpawnNewActionInputV2(spawn.data))) return refused('public_input');
  const envelope = context.originalActionEnvelope;
  if (!envelope) return refused('envelope_missing');
  if (!isExternalActionAuthorizationBoundToEnvelope(authorization.binding, {
    actionId: 'deployments.prepare', machineId: admission.machineId, envelope,
  }) || envelope.v === 1 && !sameStrictJsonValue(envelope.input, root.data)) return refused('envelope_unbound');
  const method = `${admission.machineId}:${RPC_METHODS.SESSION_SPAWN_NEW}`;
  // The native issuer already owns the opened E2EE child. Its signed body proof
  // carries no plaintext preparation brief or checkout path to Home.
  const params = envelope.v === 1 ? child.input : undefined;
  const execution = createExternalActionMachineRpcExecution({ context, effectActionId: 'session.spawn_new',
    installationId: input.installationId, method, requestId: identity.requestId,
    ...(params === undefined ? {} : { params }), privateKey: input.privateKey });
  if (!execution) return refused('execution_unavailable');
  // The proof crosses HTTP: it carries the public authorization, never the host-private custody sidecar.
  const sourceExecution = { requestId: identity.requestId, method, ...(params === undefined ? {} : { params }),
    externalActionExecution: { ...execution, authorization: ExternalActionExecutionAuthorizationV1Schema.parse(execution.authorization) },
    originalActionEnvelope: envelope };
  const prepareRequestProof: NonNullable<SessionCreationAuthorizationV1['prepareRequestProof']> = async body => {
    if (!await context.verifyMachineAdmissionCurrent!() || context.signal?.aborted
      || body.tag !== identity.sessionCreationTag) throw new Error('prepare_session_creation_authorization_unavailable');
    return { v: 1, sourceExecution, machineAdmission: admission,
      proof: signMachineInstallationProof({ privateKey: input.privateKey,
        payload: buildSessionActionChildCreationProofPayloadV1({ sourceExecution, machineAdmission: admission, body }) }, signCliMachineInstallationMessage) };
  };
  return { ok: true, authorization: { token: authorization.token, prepareRequestProof } };
}

/** Only the reached native receiver may bind the reviewed public child to its final HTTP birth body. */
export function createReviewedSecondOpinionSessionCreationAuthorization(input: Readonly<{
  context: ActionExecutorContext & Partial<Pick<RpcHandlerContext, 'workspaceSyncSourceExecution' | 'machineAdmission' | 'verifyMachineAdmissionCurrent'>>;
  publicInput: SessionSpawnNewInputV2;
  installationId: string;
  privateKey: ExternalActionMachineRequestSigningKey;
}>): SessionCreationAuthorizationV1 | null {
  const authorization = input.context.externalActionExecutionAuthorization;
  if (authorization?.binding.actionId !== 'discussion.second_opinion.start') return null;
  const sourceExecution = input.context.workspaceSyncSourceExecution;
  const machineAdmission = input.context.machineAdmission;
  const ref = input.publicInput.discussionParticipant;
  if (!sourceExecution || !machineAdmission || !ref || !input.context.verifyMachineAdmissionCurrent
    || sourceExecution.method !== `${machineAdmission.machineId}:${RPC_METHODS.SESSION_SPAWN_NEW}`
    || machineAdmission.machineId !== input.publicInput.executionTarget.machineId
    || machineAdmission.installationId !== input.installationId
    || sourceExecution.externalActionExecution.authorization.token !== authorization.token
    || !sameStrictJsonValue(sourceExecution.externalActionExecution.authorization.binding, authorization.binding)
    || !sameStrictJsonValue(sourceExecution.originalActionEnvelope, input.context.originalActionEnvelope)) return null;
  return { token: authorization.token, prepareRequestProof: async body => {
    const reservation = input.context.reservedDiscussionParticipantLaunch;
    const admitted = await input.context.verifyMachineAdmissionCurrent!()
      ? await readReviewedSessionActionCreation({ authorization, envelope: input.context.originalActionEnvelope,
        machineId: machineAdmission.machineId, actionId: 'session.spawn_new', params: input.publicInput,
        ...(reservation && 'reserved' in reservation ? { reservedDiscussionParticipantLaunch: reservation } : {}),
        ...(input.context.signal ? { signal: input.context.signal } : {}) }) : null;
    if (!admitted?.discussionParticipantLaunch
      || body.originKind !== 'discussion' || !sameStrictJsonValue(body.discussionParticipant, ref)
      || !body.discussionParticipantLaunch || !admitted.reservation || ('reserved' in admitted.reservation
        ? !sameStrictJsonValue(body.discussionParticipantLaunch, admitted.discussionParticipantLaunch)
        : !modelParticipantLaunchesEqual(body.discussionParticipantLaunch, admitted.reservation))
      || body.tag !== deriveSessionCreationTagV1({ callerCreationNamespace: JSON.stringify(['discussion-participant', ref.discussionId]),
        creationKey: ref.participantSlotId })) throw new Error('discussion_model_creation_authorization_unavailable');
    return { v: 1, sourceExecution, machineAdmission,
      proof: signMachineInstallationProof({ privateKey: input.privateKey,
        payload: buildDiscussionModelSessionCreationProofPayloadV1({ sourceExecution, machineAdmission, body }) }, signCliMachineInstallationMessage) };
  } };
}

/** Exact current Account refs constrain the two child reads/starts that carry a root path. */
export async function isReviewedServiceMoveChild(input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1; envelope: unknown; actionId: string;
  machineId: string; params: unknown; signal?: AbortSignal;
}>): Promise<boolean> {
  const move = await readReviewedServiceMoveInput(input);
  return isReviewedServiceMoveChildForInput(input, move);
}

/** A Backup receiver Setup child is exactly the operand its root's review named; no root envelope is reopened. */
export async function isReviewedBackupReceiverSetupChild(input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1; actionId: string; machineId: string; params: unknown;
  reviewedChild?: ReviewedActionChildHttpProofV1; signal?: AbortSignal;
}>): Promise<boolean> {
  return !input.signal?.aborted && input.reviewedChild?.actionId === input.actionId
    && isBackupReceiverSetupChildOperandV1({ binding: input.authorization.binding, reviewedChild: input.reviewedChild,
      machineId: input.machineId, params: input.params });
}

/**
 * Operand review for the cross-Machine family the one owner
 * (readReviewedMachineRpcChildFamilyV1) named. Sender, receiver and the
 * receiving executor call this instead of selecting a reviewer themselves.
 */
export async function isReviewedMachineRpcChild(family: ReviewedMachineRpcChildFamilyV1, input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1; envelope: unknown; actionId: string;
  machineId: string; params: unknown; method?: string; signal?: AbortSignal; target?: unknown;
  reviewedChild?: ReviewedActionChildHttpProofV1; onRefused?: (reason: DeploymentChildDerivationRefusal) => void;
  reservedDiscussionParticipantLaunch?: DiscussionParticipantLaunchReservationV1;
}>): Promise<boolean> {
  const { target, reviewedChild, onRefused, reservedDiscussionParticipantLaunch, ...base } = input;
  switch (family) {
    case 'readiness': return isReviewedSessionAgentReadinessChild({ ...base, ...(reviewedChild ? { reviewedChild } : {}) });
    case 'creation': return isReviewedSessionActionCreationChild({ ...base,
      ...(reservedDiscussionParticipantLaunch ? { reservedDiscussionParticipantLaunch } : {}),
      ...(reviewedChild ? { reviewedChild } : {}), ...(onRefused ? { onRefused } : {}) });
    case 'deployment': return isReviewedDeploymentChild({ ...base,
      ...(reviewedChild ? { reviewedChild } : {}), ...(onRefused ? { onRefused } : {}) });
    case 'setup_plan': return isReviewedMachineSetupPlanChild(base);
    case 'backup_receiver_setup': return isReviewedBackupReceiverSetupChild({ ...base, ...(reviewedChild ? { reviewedChild } : {}) });
    case 'project_setup_set': return isReviewedProjectSetupSetChild(base);
    case 'session_project_files_source': return isReviewedSessionProjectFilesSourceChild({ ...base, ...(reviewedChild ? { reviewedChild } : {}) });
    case 'session_workspace_return_capture': {
      const rootInput = await readReviewedExternalActionInput(base);
      return rootInput !== null && isSessionWorkspaceReturnCaptureChildOperandV1({ reviewedChild,
        machineId: base.machineId, params: base.params, rootInput });
    }
    case 'stop': return isReviewedSessionStopChild({ ...base, target });
    case 'fleet_vitals': return isFleetVitalsSummaryChildOperandV1({ binding: base.authorization.binding,
      machineId: base.machineId, params: base.params });
    case 'registry_agent_install': return isRegistryAgentInstallChildMachineV1(await readReviewedExternalActionInput(base), base.machineId);
    case 'service_move': {
      const { method: _method, ...move } = base;
      return isReviewedServiceMoveChild(move);
    }
  }
}

async function isReviewedServiceMoveChildForInput(input: Parameters<typeof isReviewedServiceMoveChild>[0],
  move: Awaited<ReturnType<typeof readReviewedServiceMoveInput>>): Promise<boolean> {
  if (!move || input.signal?.aborted || !isAdmittedProjectServiceMoveChildInputV1(move, input.actionId, input.machineId, input.params)) return false;
  if (input.actionId !== 'localServices.launcher.start' && input.actionId !== 'localServices.launcher.snapshot'
    && input.actionId !== 'projects.inspect') return true;
  const requester = readRequesterAccountActionContext(input.authorization);
  if (!requester) return false;
  const { readWorkspaceSyncWorkerRouteSnapshot, resolveWorkspaceSyncWorkerTarget } = await import('@/workspaces/sync/workspaceSyncPreparation');
  const snapshot = await readWorkspaceSyncWorkerRouteSnapshot({ serverId: move.workspace.serverId,
    serverHttpBaseUrl: requester.serverHttpBaseUrl, credentials: requester.credentials, authorization: input.authorization,
    sourceWorkspaceRefId: move.workspace.refId, targetMachineId: input.machineId, signal: input.signal });
  const wrapper = TargetedActionRpcRequestV1Schema.safeParse(input.params);
  const value = wrapper.success ? wrapper.data.input : input.params;
  if (input.actionId === 'projects.inspect') {
    const { ProjectDefinitionInspectInputSchema } = await import('@happier-dev/protocol/actions/projectDefinitionActionFamily');
    const inspection = ProjectDefinitionInspectInputSchema.parse(value);
    const source = snapshot.workspaceRefs.find(ref => ref.id === move.workspace.refId && ref.serverId === move.workspace.serverId);
    if (source?.machineId === input.machineId && inspection.workspace.workspaceId === source.id
      && inspection.workspace.rootPath === source.rootPath) return !input.signal?.aborted;
    if (!inspection.workspace.workspaceId) return false;
    const destination = resolveWorkspaceSyncWorkerTarget({ serverId: move.workspace.serverId, sourceWorkspaceRefId: move.workspace.refId,
      targetMachineId: move.selectedTarget.machineId, targetWorkspaceRefId: inspection.workspace.workspaceId,
      workspaceRefs: snapshot.workspaceRefs, relationships: snapshot.relationships, childMachines: snapshot.childMachines,
      relationshipStatuses: [] });
    return destination.ok && destination.target.machineId === input.machineId
      && inspection.workspace.rootPath === destination.target.rootPath && !input.signal?.aborted;
  }
  if (input.actionId === 'localServices.launcher.snapshot') {
    const request = DaemonLocalServiceLauncherSnapshotRequestV1Schema.parse(value);
    const incumbent = snapshot.workspaceRefs.find(ref => ref.serverId === move.workspace.serverId
      && ref.id === move.currentTarget.workspaceId && ref.machineId === move.currentTarget.machineId);
    return Boolean(incumbent && request.workspaceRoot === incumbent.rootPath && !input.signal?.aborted);
  }
  const request = DaemonLocalServiceLauncherStartRequestV1Schema.parse(value);
  if (!request.workspace?.workspaceId) return false;
  const destination = resolveWorkspaceSyncWorkerTarget({ serverId: move.workspace.serverId, sourceWorkspaceRefId: move.workspace.refId,
    targetMachineId: move.selectedTarget.machineId, targetWorkspaceRefId: request.workspace.workspaceId,
    workspaceRefs: snapshot.workspaceRefs, relationships: snapshot.relationships, childMachines: snapshot.childMachines,
    relationshipStatuses: [] });
  return destination.ok && request.workspace?.workspaceId === destination.target.id
    && request.workspace.rootPath === destination.target.rootPath && !input.signal?.aborted;
}

/** Consume the SOURCE operation's live Start permission after exact child verification. */
export async function claimReviewedServiceMoveStart(input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1; envelope: unknown; signal: AbortSignal;
}>): Promise<import('@happier-dev/protocol/workspaces/projectServiceRelocationV1').ProjectServiceMoveStartClaimResultV1> {
  return claimReviewedServiceMoveStartForInput(input, await readReviewedServiceMoveInput(input));
}

async function claimReviewedServiceMoveStartForInput(input: Parameters<typeof claimReviewedServiceMoveStart>[0],
  move: Awaited<ReturnType<typeof readReviewedServiceMoveInput>>): ReturnType<typeof claimReviewedServiceMoveStart> {
  const unavailable = { kind: 'refused', reasonCode: 'service_move_start_authority_unavailable' } as const;
  const requester = readRequesterAccountActionContext(input.authorization);
  if (!requester || !move || input.signal.aborted) return unavailable;
  const { ProjectServiceMoveStartClaimV1Schema, ProjectServiceMoveStartClaimResultV1Schema } = await import('@happier-dev/protocol/workspaces/projectServiceRelocationV1');
  const { callExactMachineRpc } = await import('@/session/transport/rpc/machineRpc');
  try {
    const result = ProjectServiceMoveStartClaimResultV1Schema.safeParse(await callExactMachineRpc({
      credentials: requester.credentials, serverUrl: requester.serverHttpBaseUrl,
      machineId: input.authorization.binding.machineId, method: RPC_METHODS.DAEMON_SERVICE_MOVE_START_CLAIM,
      request: ProjectServiceMoveStartClaimV1Schema.parse({ requestId: input.authorization.binding.requestId,
        installationId: input.authorization.binding.installationId, input: move }),
      requireCurrentMachine: true, requiredMachineKind: 'persistent', timeoutMs: null, signal: input.signal,
      authorityCeiling: 'account_automation',
    }));
    return result.success && !input.signal.aborted ? result.data : unavailable;
  } catch { return unavailable; }
}

/** One admitted receiving invocation opens SOURCE once; current refs and the
 * operation's Start claim still belong to their existing owners below. */
export async function openReviewedServiceMove(input: Parameters<typeof claimReviewedServiceMoveStart>[0] & Readonly<{
  setupReview?: import('@happier-dev/protocol/workspaces/projectServiceRelocationV1').ProjectServiceRelocateInputV1['setupReview'];
}>) {
  const original = await readReviewedServiceMoveInput(input);
  if (!original) return null;
  // SOURCE prepared this operand after opening the unchanged envelope. The
  // existing exact Start claim must accept it before the receiver executes.
  const move = input.setupReview ? { ...original, setupReview: input.setupReview } : original;
  return {
    input: move,
    isChild: (child: Pick<Parameters<typeof isReviewedServiceMoveChild>[0], 'actionId' | 'machineId' | 'params'>) =>
      isReviewedServiceMoveChildForInput({ ...input, ...child }, move),
    claimStart: () => claimReviewedServiceMoveStartForInput(input, move),
  };
}

export const ExternalActionInstalledMachineUnavailableSchema = z.strictObject({
  machineId: z.string(), status: z.number(),
  reason: z.enum(['http_refused', 'invalid_publication', 'machine_mismatch', 'machine_not_persistent',
    'installation_missing', 'installation_revoked', 'installation_replaced']),
});
type InstalledMachine = z.infer<typeof ExternalActionMachineBootstrapV1Schema>
  & Pick<NonNullable<ExternalActionExecutionAuthorizationV1['installationRecipient']>, 'installationBinding' | 'custodianRecipient'>
  & Readonly<{ installationId: string; installationMlDsa65PublicKey?: string; accessClass?: MachineAccessClassV1;
    installationXWingPublicKey?: string;
    metadata?: unknown; operationProtocolCapabilities?: unknown }>;

/** Fresh authenticated installation publication; offline is not revocation. */
export async function readExternalActionInstalledMachineResult(input: Readonly<{
  serverHttpBaseUrl: string;
  machineId: string;
  headers: Readonly<Record<string, string>>;
  signal?: AbortSignal;
}>): Promise<Readonly<{ ok: true; machine: InstalledMachine }>
  | Readonly<{ ok: false; details: z.infer<typeof ExternalActionInstalledMachineUnavailableSchema> }>> {
  return projectExternalActionInstalledMachineResult(input.machineId, await readExternalActionMachinePublication(input));
}

function readExternalActionMachinePublication(input: Parameters<typeof readExternalActionInstalledMachineResult>[0]) {
  return axios.get<unknown>(`${normalizeServerHttpBaseUrl(input.serverHttpBaseUrl)}/v1/machines/${encodeURIComponent(input.machineId)}`, {
    headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...input.headers },
    ...(input.signal ? { signal: input.signal } : {}), validateStatus: () => true,
  });
}

function projectExternalActionInstalledMachineResult(machineId: string,
  publication: Readonly<{ status: number; data: unknown }>,
): Awaited<ReturnType<typeof readExternalActionInstalledMachineResult>> {
  const raw = publication.data && typeof publication.data === 'object' && 'machine' in publication.data
    ? publication.data.machine : null;
  const installed = z.looseObject({ ...ExternalActionMachineBootstrapV1Schema.shape,
    accessClass: z.optional(MachineAccessClassV1Schema),
    installationMlDsa65PublicKey: z.catch(z.optional(MachineInstallationMlDsa65PublicKeySchema), undefined),
    installationXWingPublicKey: z.catch(z.optional(MachineInstallationXWingPublicKeySchema), undefined),
    installationBinding: ExternalActionInstallationRecipientV1Schema.shape.installationBinding,
    custodianRecipient: ExternalActionInstallationRecipientV1Schema.shape.custodianRecipient,
  }).safeParse(raw);
  if (publication.status < 200 || publication.status >= 300)
    return { ok: false, details: { machineId, status: publication.status, reason: 'http_refused' } };
  if (!installed.success)
    return { ok: false, details: { machineId, status: publication.status, reason: 'invalid_publication' } };
  if (!installed.data.installationId)
    return { ok: false, details: { machineId, status: publication.status, reason: 'installation_missing' } };
  const reason = installed.data.id !== machineId ? 'machine_mismatch'
    : installed.data.kind !== 'persistent' ? 'machine_not_persistent'
      : installed.data.revokedAt !== null ? 'installation_revoked'
        : installed.data.replacedByMachineId !== null ? 'installation_replaced' : null;
  if (reason) return { ok: false, details: { machineId, status: publication.status, reason } };
  return { ok: true, machine: { ...installed.data, installationId: installed.data.installationId } };
}

/**
 * The executor pin for a seal to an own-Account Machine, from the installed publication dispatch already
 * read.
 */
export async function readOwnInstalledExecutorKeyPin(installed: InstalledMachine, credentials: StoredCredentials,
  accountMode: 'plain' | 'e2ee'): Promise<InstallationKeyPinV1 | null | undefined> {
  if (accountMode !== 'e2ee') return undefined;
  const row: Readonly<Record<string, unknown>> = installed;
  if (typeof row.metadata !== 'string') return null;
  const metadata = StoredMachinePublishedMetadataV1Schema.parse((await resolvePublishedMachineContentCodec({ credentials,
    machineId: installed.id, expectedAccountMode: accountMode, access: installed.access,
    publishedDataEncryptionKey: row.dataEncryptionKey, machineKind: installed.kind, installationId: installed.installationId,
    runnerContentKeyBinding: row.runnerContentKeyBinding })).decodeStored(row.metadata));
  return readExecutorKeyPinFromMachineContentV1({ machineId: installed.id, contentMode: 'e2ee',
    installationKeyFingerprint: metadata.installationKeyFingerprint, installationXWingKeyFingerprint: metadata.installationXWingKeyFingerprint });
}

export function readOwnContentRoot(credentials: StoredCredentials): Readonly<{ accountId: string; contentRoot: Uint8Array }> | null {
  const accountId = readAccountIdFromToken(credentials.token);
  const contentRoot = readAccountE2eeCustody(credentials) === 'active'
    ? resolveCliAccountScopedCryptoMaterial(credentials, 'exclude')?.contentRoot : undefined;
  return accountId && contentRoot ? { accountId, contentRoot } : null;
}

async function readDetachedWorkKeys(
  credentials: StoredCredentials,
  binding: ExternalActionExecutionAuthorizationV1['binding'],
  includeHistory: boolean,
): Promise<Uint8Array[]> {
  if (binding.accountEncryptionMode !== 'e2ee' || binding.accountId === binding.custodianAccountId
    || binding.target.kind !== 'machine') return [];
  const own = readOwnContentRoot(credentials);
  if (!own || own.accountId !== binding.accountId) return [];
  const scope = { homeId: binding.serverIdentityId, accountId: binding.accountId, installationId: binding.installationId };
  const keys = [deriveScopedWorkProofKeyV1(own.contentRoot, scope)];
  if (!includeHistory) return keys;
  try {
    return await withStoredCredentialRecoveryHistory(credentials, async history => {
      const recovered = await history?.read();
      for (const root of recovered?.predecessorContentRoots ?? []) keys.push(deriveScopedWorkProofKeyV1(root, scope));
      return keys;
    });
  } catch (error) {
    for (const key of keys) key.fill(0);
    throw createActionExecuteFailureError({
      ok: false, errorCode: readActionErrorCodeV1(error) ?? 'requester_account_material_unavailable',
      error: error instanceof Error ? error.message : 'Account recovery history is unavailable.',
      effectAttempted: false,
    });
  }
}

/**
 * The pin for a sign-in to the person's own computer, confirmed by the binding their Account content root sealed: null
 * when nothing confirms it. Undefined when this device holds no root and can't tell, or while the Account isn't enrolled:
 * a computer paired before 0.3 can't have the binding until then.
 */
export async function readOwnSignInExecutorKeyPin(input: Readonly<{
  credentials: StoredCredentials;
  homeId: string;
  readMachine: () => Promise<Parameters<typeof readOwnMachineExecutorKeyPinV1>[0]['machine'] | null>;
  readCurrentness: () => Promise<Pick<AccountEncryptionCurrentnessResponse, 'pqEnrollmentAvailable'>>;
}>): Promise<InstallationKeyPinV1 | null | undefined> {
  const { credentials, homeId } = input;
  const own = readOwnContentRoot(credentials);
  if (!own) return undefined;
  const machine = await input.readMachine();
  const pin = machine && readOwnMachineExecutorKeyPinV1({ ...own, homeId, machine });
  if (pin || credentials.encryption?.type === 'rotatedContent') return pin;
  const { holdsPairedAccountSigningKey } = await import('@/daemon/machineIdentity/pairedInstallationBinding');
  return await holdsPairedAccountSigningKey({ accountId: own.accountId, homeId })
    || (await input.readCurrentness()).pqEnrollmentAvailable ? null : undefined;
}

export type ReadInstalledMachine = (machineId: string, options?: Readonly<{ signal?: AbortSignal }>) =>
  Promise<import('@/api/types').Machine | null>;

/** The sender's own decode of a Machine's content; a Machine it cannot open stays Home-vouched. */
export async function readOpenedMachineExecutorKeyPin(input: Readonly<{
  credentials: StoredCredentials; machineId: string; serverHttpBaseUrl: string; signal?: AbortSignal;
  readMachine?: ReadInstalledMachine;
}>): Promise<InstallationKeyPinV1 | null | undefined> {
  const { machineId } = input;
  try {
    const options = input.signal ? { signal: input.signal } : undefined;
    const machine = await runWithServerHttpBaseUrl(input.serverHttpBaseUrl, async () => {
      if (input.readMachine) return input.readMachine(machineId, options);
      const { ApiClient } = await import('@/api/api');
      return (await ApiClient.create(input.credentials)).getMachine(machineId, options);
    });
    return machine ? readExecutorKeyPinFromMachineContentV1({ machineId, contentMode: machine.encryptionMode === 'e2ee' ? 'e2ee' : 'plain',
      installationKeyFingerprint: machine.metadata?.installationKeyFingerprint,
      installationXWingKeyFingerprint: machine.metadata?.installationXWingKeyFingerprint }) : undefined;
  } catch (error) {
    if (error instanceof MachineContentKeyUnavailableError) return undefined;
    throw error;
  }
}

/**
 * The pin of a Machine that is about to receive a sign-in or workspace content. A sender with the Account content root
 * takes the key of its own Machine only from the binding that root sealed. For another person's Machine, and for a
 * sender without the root, the opened content stays the source.
 */
export async function readRecipientMachineExecutorKeyPin(input: Parameters<typeof readOpenedMachineExecutorKeyPin>[0] & Readonly<{
  readRow: () => Promise<Parameters<typeof readOwnMachineExecutorKeyPinV1>[0]['machine'] & Readonly<{
    access?: Readonly<{ custodian: Readonly<{ accountId: string }> }> }> | null>;
  readHomeId: () => string | null | undefined | Promise<string | null>;
}>): Promise<InstallationKeyPinV1 | null | undefined> {
  const { credentials } = input;
  const own = readOwnContentRoot(credentials);
  const machine = own && await input.readRow();
  // A row without an access projection is the reader's own.
  if (!own || !machine || machine.access && machine.access.custodian.accountId !== own.accountId) {
    return readOpenedMachineExecutorKeyPin(input);
  }
  const homeId = await input.readHomeId();
  // Not knowing the Home says nothing about the computer, so it must not read as "update that computer".
  if (!homeId) throw createActionExecuteFailureError({ ok: false, errorCode: 'home_identity_unavailable',
    error: 'home_identity_unavailable', effectAttempted: false });
  return readOwnMachineExecutorKeyPinV1({ ...own, homeId, machine });
}

/** Existing callers need only an installed/not-installed answer from the same owner. */
export async function readExternalActionInstalledMachine(
  input: Parameters<typeof readExternalActionInstalledMachineResult>[0],
): Promise<InstalledMachine | null> {
  const read = await readExternalActionInstalledMachineResult(input);
  return read.ok ? read.machine : null;
}

/** Schema-checked provenance projection only; Home still verifies the issued root and current principal. */
export function resolveExternalActionRootInvocationAuthority(
    authorization: ExternalActionExecutionAuthorizationV1,
    ceiling?: ActionRequiredAuthority,
): ActionRequiredAuthority {
    return readExternalActionBindingAuthority(authorization.binding, ceiling);
}

/** A terminal bearer cannot claim the UI approval floor; other admitted surfaces are preserved. */
export function resolveExternalActionAccountInvocationSurface(authenticationKind: 'account' | 'terminal' | undefined,
  surface?: ActionExecutorContext['surface']): NonNullable<ActionExecutorContext['surface']> {
  if (authenticationKind === 'terminal' && surface === 'ui') return 'cli';
  return surface ?? (authenticationKind === 'terminal' ? 'cli' : 'ui');
}

/**
 * The device-local profile id routes a request to one Home, while the observed
 * stable identity binds Home-issued authorization. They are deliberately
 * independent because a profile id is not cryptographic identity evidence.
 */
export type ExternalActionHomeBinding = Readonly<{
  serverId?: string;
  serverIdentityId?: string;
  externalActionMachineRequestPrivateKey?: ExternalActionMachineRequestSigningKey;
  externalActionMachineInstallationId?: string;
}>;

export type ScopedSessionStartSource = Readonly<{
  machineId: string;
  installationId: string;
  privateKey: ExternalActionMachineRequestSigningKey;
  origin: NonNullable<ExternalActionExecutionAuthorizationRequestV1['sessionActionOrigin']>;
  agentStartWorkDepth?: number;
}>;

function signSessionActionSource(
  source: ScopedSessionStartSource,
  accountId: string,
  homeId: string,
  actionId: string,
  envelope: ExternalActionRequestEnvelope,
) {
  const { machineId, installationId, origin } = source;
  return { sessionActionOrigin: origin, sessionActionSource: { machineId, installationId },
    installationProof: signMachineInstallationProof({ privateKey: source.privateKey,
      payload: { version: 1, accountId, machineId, installationId,
        externalActionOrigin: { homeId, actionId, requestId: origin.requestId,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), origin } } }, signCliMachineInstallationMessage) };
}

type OriginalAccountActionInput = Readonly<{
  readCrewLeadMemory?: (signal?: AbortSignal) =>
    Promise<SessionBirthMemoryV1 | undefined>;
  scopedSessionSource?: ScopedSessionStartSource;
  resolvedSessionAgent?: import('@/session/creation/resolveSessionCreationAgentTarget').SessionCreationAgentTools;
  actionId: string;
  input: unknown;
  requestId: string;
  target: ExternalActionTargetV1;
  /** The installed receiver selected from the exact linked Session's owner metadata. */
  sessionMachineId?: string;
  reviewEngineDiscoverySessionId?: string;
  /** Private result retained by the fresh preset origin, never read from Action input. */
  managedPresetOrigin?: Extract<ManagedPresetAcquireOriginV1, { kind: 'bound' }>;
  requireOwnAcquiredWorkflowComputer?: true;
  credentials: StoredCredentials;
  readExecutorMachine?: ReadInstalledMachine;
  serverHttpBaseUrl: string;
  serverIdentityId?: string;
  authority?: ActionExecutorContext['authority'];
  managedContinuation?: ExternalActionExecutionAuthorizationRequestV1['managedContinuation'];
  restrictedSpawnBeforeActionSelection?: ExternalActionExecutionAuthorizationRequestV1['restrictedSpawnBeforeActionSelection'];
  resumeActionRequest?: true;
  /** Somebody other than the person starts this Session, so their sign-in stays here even on a Full Machine. */
  startsWithoutSignIn?: true;
  /** Re-enter the Account executor before mint when original CLI ingress owns the invocation. */
  runRestrictedSpawnWithBeforeActions?: () => Promise<ActionExecuteResult>;
  /** Account CLI continuation for a replay fork refused on a Full scoped receiver. */
  copyGuestReplay?: (machineId: string) => Promise<ActionExecuteResult>;
  /** Private operand of this child start, carried only to the scoped seal. */
  copiesSession?: CopiedSessionStart;
  reservedDiscussionParticipantLaunch?: ActionExecutorContext['reservedDiscussionParticipantLaunch'];
  discussionParticipantSessionId?: string;
  /** Repository file digests from the review on the initiating device. */
  agreedWorkflowFiles?: Readonly<Record<string, string>>;
  /** Host provenance retained inside the existing installation-bound private box. */
  invocation?: ExternalActionRequesterInvocationV1;
  /** Settle from this invocation's held defaults before sealing a fresh foreign start. */
  prepareAgentAccountSettings?: (agent: PluginContributionIdentityV1) => Promise<AdmittedAgentAccountSettingsV1 | undefined>;
  /** The requesting CLI owns any Ask after Home admits this exact guest command. */
  reviewManagedExecOnRequester?: (deliver: (invocation: ExternalActionRequesterInvocationV1, signal?: AbortSignal) =>
    Promise<ActionExecuteResult>) => Promise<ActionExecuteResult>;
  observeManagedWake?: (target: ManagedWakeTargetV1 & Required<Pick<ManagedWakeTargetV1, 'controller'>>,
    deliver: () => Promise<ActionExecuteResult>) => Promise<ActionExecuteResult>;
  /** Host-private requester custody already disclosed to this exact installed target. */
  requesterCustody?: ExternalActionExecutionAuthorizationV1;
  /** Opaque choices from the requester's own retained Run. */
  reviewNewRoundChoicesReceipt?: string;
  runResumeReceipt?: string;
  /** A long observation retains its proof decision across reconnects. */
  detachedWorkObservation?: { includeHistory: boolean };
  /** Scope a host-private continuation to the exact signed Machine delivery. */
  withMachineDelivery?: (authorization: ExternalActionExecutionAuthorizationV1,
    deliver: () => Promise<ActionExecuteResult>) => Promise<ActionExecuteResult>;
  /** Signed Usage child transport uses the original token proof for mint and relay. */
  usageCollectorParent?: ActionExecutorContext;
  /** Host-private installed Run origin. Home reads consent from that Run, never from this caller. */
  installedWorkflow?: Readonly<{
    context: ActionExecutorContext; machineId: string; installationId: string; privateKey: ExternalActionMachineRequestSigningKey;
  }>;
  /** The admitted original spawn authorizes only its exact native install child. */
  nativeCredentialSpawnChild?: Readonly<{
    context: ActionExecutorContext; machineId: string; installationId: string; privateKey: ExternalActionMachineRequestSigningKey;
    binding: Exclude<SessionTeamCredentialBindingIntentV1, { resourceId: null }>;
    agentTargetKey: string; modelId: string;
  }>;
  isCurrent?: () => boolean | Promise<boolean>;
  signal?: AbortSignal;
}> & (Readonly<{ executeOnRequester?: undefined }> | Readonly<{
  target: Extract<ExternalActionTargetV1, { kind: 'machine' }>;
  /** Account placement retains private input on its requester after Home admission. */
  executeOnRequester: Readonly<{ input: unknown; run: () => Promise<ActionExecuteResult> }>;
}>);

/** Workspace Sync keeps original approval on the requester before admitting the native effect. */
export function keepsOriginalWorkspaceSyncApprovalOnRequester(actionId: string): boolean {
  return isWorkspaceSyncRelationshipControlActionId(actionId);
}

type OriginalActionPlacement = ReturnType<typeof resolveActionExecutionPlacementForInput>;

/** Placement can parse authored input before the Action executor is entered. */
export function resolveOriginalAccountActionPlacement(
  spec: Pick<ReturnType<typeof getActionSpec>, 'executionPlacement' | 'executionPlacementForInput'>,
  input: unknown,
  context: Pick<ActionExecutorContext, 'actionCaller' | 'surface'>,
): Readonly<{ ok: true; placement: OriginalActionPlacement }> | ActionExecuteFailure {
  try {
    return { ok: true, placement: resolveActionExecutionPlacementForInput(spec, input, context.actionCaller, context.surface ?? 'cli') };
  } catch (error) {
    if (error instanceof z.core.$ZodError) return actionInputValidationFailure(error);
    throw error;
  }
}

/** Signed-root ingress consumes the placement decision before asking Home for proof. */
export function resolveOriginalAccountMachineActionProof(
  actionId: ActionId,
  input: unknown,
  context: Pick<ActionExecutorContext, 'actionCaller' | 'surface' | 'externalActionTarget'>,
): Readonly<{ ok: true; required: boolean }> | ActionExecuteFailure {
  const placement = resolveOriginalAccountActionPlacement(getActionSpec(actionId), input, context);
  if (!placement.ok) return placement;
  try {
    return { ok: true, required: requiresOriginalAccountMachineActionProof(actionId, input, context, placement.placement) };
  } catch (error) {
    if (error instanceof z.core.$ZodError) return actionInputValidationFailure(error);
    throw error;
  }
}

/** Home-bound managed effects, Sync writes, native Agent inventory, finite work, owned-copy review and terminal access need Machine
 * admission even on an own target. Workflow birth also needs the authenticated
 * requester custody that private root control does not carry. */
export function readExactProviderRestartMachineId(actionId: string, input: unknown): string | undefined {
  if (actionId !== SESSION_RUNTIME_REFRESH_ACTION_ID_V1
    || !doesExternalActionConsumeRequesterAccountContentV1({ actionId, input })) return undefined;
  const machineId = readRecord(input)?.machineId;
  return typeof machineId === 'string' ? machineId.trim() : undefined;
}

export function requiresDetachedRunLaunchRequester(actionId: string, input: unknown): boolean {
  const sessionId = readRecord(input)?.sessionId;
  return (isExecutionRunStartActionIdV1(actionId) || actionId === EXECUTION_RUN_SEND_ACTION_ID_V1)
    && (typeof sessionId !== 'string' || sessionId.trim().length === 0);
}

export function requiresOriginalAccountMachineActionProof(actionId: string, input?: unknown,
  context?: Pick<ActionExecutorContext, 'actionCaller' | 'surface' | 'externalActionTarget'>, placement?: OriginalActionPlacement,
  target = context?.externalActionTarget): boolean {
  // A Machine-hosted Team quota read needs the exact share, requester, and recipient Machine under Home custody.
  // Without a Machine, the existing Account path can still read quota for a Plain lender.
  if (target?.kind === 'machine' && (projectExternalActionTeamQuotaResourceIdV1(actionId, input) !== undefined
    || readExactProviderRestartMachineId(actionId, input) !== undefined)) return true;
  if (readDirectMachineRunOrReviewKindV1({ actionId, input, target, caller: context?.actionCaller, surface: context?.surface })) return true;
  const action = ActionIdSchema.safeParse(actionId);
  const spec = action.success ? getActionSpec(action.data) : null;
  if (actionId === MACHINE_SETUP_PLAN_ACTION_ID_V1) {
    // The installed target uses this Home admission to open the proposed preset.
    const plan = MachineSetupPlanInputV1Schema.safeParse(input);
    if (plan.success && machineSetupPlanNeedsHomeSources(plan.data)) return true;
  }
  const provisionerRole = readManagedProvisionerCredentialRootRoleV1(actionId);
  if (provisionerRole === 'check' || provisionerRole === 'options') {
    // Both Team delivery modes redeem their exact purpose under a Home-admitted root.
    const probe = ProvisionerProbeInputV1Schema.safeParse(input);
    if (probe.success && probe.data.credentials?.some(credential => 'selection' in credential)) return true;
  }
  const isTeamCredentialSelection = (candidate: unknown): boolean =>
    ConnectedAccountActionFormSharedSelectionV1Schema.safeParse(candidate).success;
  const hasTeamCredentialRef = (value: unknown): boolean => {
    const record = readRecord(value);
    if (!record) return false;
    for (const fieldValue of Object.values(record)) {
      if (isTeamCredentialSelection(fieldValue)) return true;
      if (Array.isArray(fieldValue) && fieldValue.some(isTeamCredentialSelection)) return true;
      const nested = readRecord(fieldValue);
      if (nested && Object.values(nested).some(isTeamCredentialSelection)) return true;
    }
    return false;
  };
  if ((actionId === 'deployments.targets.check' && hasTeamCredentialRef(input))
    || (actionId === 'action.options.resolve' && hasTeamCredentialRef(readRecord(input)?.draftInput))
    || (actionId === ACTION_INVOKE_ACTION_ID_V1 && hasTeamCredentialRef(readRecord(input)?.input))) {
    return true;
  }
  // Every Action's declared Machine content/review demand needs the original
  // requester, even when this person's approval policy is waived.
  return action.success && spec !== null
    && (placement ?? resolveActionExecutionPlacementForInput(spec, input, context?.actionCaller, context?.surface ?? 'api')) === 'machine'
    && (doesExternalActionConsumeRequesterAccountContentV1({ actionId, input, target })
      // Declared host roots keep their local review; content still needs Home custody.
      || spec.originalExecution?.terminalRoot !== 'host'
        && (spec.approvalPolicy?.uiConfirmation !== undefined
          || isAgentInitiatedApprovalRequiredByDefault(action.data)))
    || isWorkspaceSyncRelationshipControlActionId(actionId) || Object.hasOwn(PROJECT_FINITE_ACTION_RPC_METHODS_V1, actionId) || isRequesterProjectDefinitionActionIdV1(actionId)
    || isWorkspaceSyncRelationshipWriteActionId(actionId)
    || readDeploymentTargetRetentionMachineIds(actionId, input).length > 0
    || actionId === 'agents.models.list' || actionId === 'agents.config_options.list'
    || actionId === 'deployments.rollback'
    || actionId === 'deployments.teardown'
    || actionId === DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1
    || isDeploymentReadActionIdV1(actionId)
    // A database operation on a deployment target opens a data role only under the Home-minted read admission.
    || actionId === ACTION_INVOKE_ACTION_ID_V1 && projectDeploymentReadAdmissionV1(actionId, input) !== undefined
    || isProjectReadinessActionIdV1(actionId)
    || actionId === DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1
    || actionId === 'deployments.environments.create' && projectDeploymentPreparationAdmissionV1(actionId, input) !== undefined
    || actionId.startsWith('scm.diffSummary.result.') || isScmDiffSummaryRunAction(actionId)
    || ACTION_ID_FAMILIES_V1.machine_processes.some(id => id === actionId)
    || actionId === 'machines.vitals.get' || actionId === 'machines.vitals.history.get'
    || ACTION_ID_FAMILIES_V1.machine_guard.some(id => id === actionId)
    || ACTION_ID_FAMILIES_V1.machine_storage.some(id => id === actionId)
    || ACTION_ID_FAMILIES_V1.machine_reachability.some(id => id === actionId)
    || actionId === 'machines.agentIsolation.status'
    // Session preparation can select this Machine's sandbox policy. Retain
    // its Home-admitted root before local approval or sandbox acquisition.
    || actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
    // Session handoff coordinates cross-Machine target preparation under the
    // Home-admitted root even when invoked from the source Machine's own CLI.
    || actionId === SESSION_HANDOFF_ACTION_ID_V1
    || ACTION_ID_FAMILIES_V1.machine_work_summary.some(id => id === actionId)
    || ACTION_ID_FAMILIES_V1.usage_sources.some(id => id === actionId && id !== 'usage.sources.dismiss')
    || ACTION_ID_FAMILIES_V1.machine_agent_install.some(id => id === actionId)
    || requiresDetachedRunLaunchRequester(actionId, input)
    || isMachineTerminalActionId(actionId)
    || actionId === 'machines.managed.acquire' || actionId === 'machines.managed.inspect'
    || actionId === 'machines.managed.bootstrap.retry'
    || isManagedCreationMutationActionIdV1(actionId)
    || MANAGED_CONTROL_ACTION_IDS_V1.some(id => id === actionId);
}

/** Unbound presets select their saved controller before CLI/MCP placement, without a local daemon or Machine grant. */
export async function prepareOriginalAccountPresetAcquire(
  params: Omit<OriginalAccountActionInput, 'target' | 'managedPresetOrigin' | 'executeOnRequester'> & Readonly<{
    /** This Session host's Machine: only a delegated preset whose controller runs elsewhere takes this route. */
    delegatedFromMachineId?: string;
    /** The person's own computer that asks, if there is one. */
    requestingMachineId?: string;
  }>,
): Promise<(() => Promise<ActionExecuteResult>) | null> {
  const parsed = params.actionId === 'machines.managed.acquire' ? ManagedAcquireInputV1Schema.safeParse(params.input) : null;
  if (!parsed?.success || parsed.data.selection.kind !== 'preset'
    || resolveManagedAcquireReviewV1(parsed.data).controller) return null;
  if (parsed.data.selection.homeId !== params.serverIdentityId)
    return async () => ({ ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' });
  const { delegatedFromMachineId, requestingMachineId, ...original } = params;
  const bound = await prepareOriginalAccountManagedPresetAcquire({ ...original, input: parsed.data,
    ...(delegatedFromMachineId !== undefined ? { delegatedOnly: true as const } : {}) });
  if (!bound) return null;
  if (bound.kind === 'refused') return async () => ({ ok: false, errorCode: bound.code, error: bound.code });
  const controller = resolveManagedAcquireReviewV1(bound.input).controller;
  if (delegatedFromMachineId !== undefined && (!controller || controller.machineId === delegatedFromMachineId)) return null;
  // Without a managing computer, the one that asks carries the request and the Home makes the computer; only the person's own App leaves a Start with the Home.
  if (!controller && bound.input.agentStart) return async () => ({ ok: false, errorCode: 'controller_unavailable',
    error: 'No computer manages this preset; the Home makes its computers. Ask for the computer without agentStart, then start the Session on it with its machine id.' });
  const carrierMachineId = controller?.machineId ?? requestingMachineId;
  if (!carrierMachineId) return async () => ({ ok: false, errorCode: 'controller_unavailable', error: 'controller_unavailable' });
  return () => dispatchOriginalAccountAction({ ...original, input: bound.input, managedPresetOrigin: bound,
    target: { kind: 'machine', machineId: carrierMachineId } });
}

export async function executeOriginalAccountRequesterOperation(params: Readonly<{
  operation: RequesterOperationRequestV1;
  credentials: StoredCredentials;
  readExecutorMachine?: ReadInstalledMachine;
  serverIdentityId: string;
  serverHttpBaseUrl: string;
  requestId: string;
  authority?: ActionExecutorContext['authority'];
  context?: ActionExecutorContext;
  isCurrent?: () => boolean | Promise<boolean>;
  signal?: AbortSignal;
}>): Promise<ActionExecuteResult | null> {
  const claims = decodeJwtPayload(params.credentials.token);
  const provenance = readAuthTokenProvenance(claims, { allowLegacyHome: false });
  const accountId = readAccountIdFromToken(params.credentials.token);
  const extras = claims && typeof claims.extras === 'object' && claims.extras !== null && !Array.isArray(claims.extras)
    ? claims.extras as Readonly<Record<string, unknown>> : {};
  const authentication = ExternalActionSignedAuthenticationV1Schema.safeParse({
    kind: provenance?.provenance.kind, tokenEpoch: claims?.tokenEpoch ?? extras.tokenEpoch,
  });
  if (!accountId || !authentication.success) return Promise.resolve(null);
  const home = normalizeServerHttpBaseUrl(params.serverHttpBaseUrl);
  const headers = { Authorization: `Bearer ${params.credentials.token}`, 'Content-Type': 'application/json',
    ...(params.authority === 'account_automation' ? { [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' } : {}) };
  const assertCurrent = async () => {
    params.signal?.throwIfAborted();
    if (params.isCurrent && !await params.isCurrent()) throw new Error('not_authenticated');
  };
  const operationInput = params.operation.input;
  // The reader's persisted Account mode decides whether the executor key must be pinned; Home's root only echoes it.
  const accountMode = await readAccountEncryptionModeOnce({ credentials: params.credentials,
    request: () => axios.get<unknown>(`${home}/v1/account/encryption`, { headers, validateStatus: () => true,
      ...(params.signal ? { signal: params.signal } : {}) }) });
  if (accountMode.kind !== 'resolved') return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
  return executeRequesterActionOperationV1({ ...params.operation, accountId, accountEncryptionMode: accountMode.mode,
    serverIdentityId: params.serverIdentityId,
    authenticationKind: authentication.data.kind, tokenEpoch: authentication.data.tokenEpoch,
    requestId: params.requestId, context: params.context, randomBytes,
    accountProofKeys: resolveAccountProofKeys(params.credentials),
    request: async (path, body, onIssued) => {
      await assertCurrent();
      onIssued?.();
      const response = await axios.post<unknown>(`${home}${path}`, body, { headers, validateStatus: () => true,
        ...('waitForTerminal' in operationInput && operationInput.waitForTerminal ? { timeout: 0 } : {}),
        ...(params.signal ? { signal: params.signal } : {}) });
      await assertCurrent();
      return { status: response.status, value: response.data };
    },
    readExecutorKeyPin: async machineId => {
      const pin = await readOpenedMachineExecutorKeyPin({ credentials: params.credentials, machineId, serverHttpBaseUrl: home,
        ...(params.readExecutorMachine ? { readMachine: params.readExecutorMachine } : {}), ...(params.signal ? { signal: params.signal } : {}) });
      await assertCurrent();
      return pin;
    },
  });
}

type TelemetryEnvironmentReader = Readonly<{ homeUrl: string; headers: Readonly<Record<string, string>>;
  serverIdentityId: string; signal?: AbortSignal }>;

/** Home lists only the Environments this reader may view. */
async function listTelemetryEnvironments(input: TelemetryEnvironmentReader, environmentIds: readonly string[]) {
  const transport = getActionSpec('deployments.environments.list').serverTransport;
  if (!transport) return null;
  const { path } = bindHomeDomainHttpRequestV1({ transport, inputSchema: DeploymentEnvironmentListInputV1Schema,
    input: { serverId: input.serverIdentityId, environmentIds: [...environmentIds] } });
  const response = await axios.get(`${input.homeUrl}${path}`, { headers: input.headers, maxRedirects: 0,
    validateStatus: () => true, ...(input.signal ? { signal: input.signal } : {}) });
  const page = DeploymentEnvironmentListResultV1Schema.safeParse(response.data);
  return response.status === 200 && page.success && page.data.ok ? page.data : null;
}

/**
 * The collector Machine that answers an Agent Session's Environment telemetry read. Undefined when the Action
 * isn't such a read or Home lists no single collector to this reader; Home then refuses it on the Session's own Machine.
 */
export async function resolveSessionTelemetryCollectorMachineId(input: Readonly<{ actionId: string; input: unknown;
  serverHttpBaseUrl: string; serverIdentityId: string; token: string; signal?: AbortSignal }>): Promise<string | undefined> {
  const read = projectDeploymentTelemetryReadAdmissionV1(input.actionId, input.input);
  if (!isSessionDeploymentTelemetryReadAdmissionV1(read) || read.telemetryCollector.serverId !== input.serverIdentityId) return undefined;
  const page = await listTelemetryEnvironments({ homeUrl: normalizeServerHttpBaseUrl(input.serverHttpBaseUrl),
    headers: { Authorization: `Bearer ${input.token}` }, serverIdentityId: input.serverIdentityId,
    ...(input.signal ? { signal: input.signal } : {}) }, read.telemetryCollector.environmentIds);
  const collectors = new Set(page?.items.map(environment => environment.telemetryMachineId));
  const [collector] = collectors;
  return collectors.size === 1 && collector ? collector : undefined;
}

/** The reader's own Home header read and Artifact opener supply Environment collector pins. */
function createTelemetryCollectorKeyPinPorts(input: TelemetryEnvironmentReader & Readonly<{
  credentials: StoredCredentials }>): TelemetryCollectorKeyPinPortsV1 {
  return {
    listEnvironments: async environmentIds => await listTelemetryEnvironments(input, environmentIds) ?? [],
    readArtifacts: artifactIds => runWithServerHttpBaseUrl(input.homeUrl, () => {
      const artifacts = createCredentialedAccountArtifactStore(input.credentials);
      return Promise.all(artifactIds.map(id => artifacts.read(id, { ...(input.signal ? { signal: input.signal } : {}),
        prepareRecipients: false, includeSharedAudience: false }).catch(() => null)));
    }),
    readSourceGrantArtifact: (artifactId, projectSourceId) => runWithServerHttpBaseUrl(input.homeUrl, () =>
      createCredentialedAccountArtifactStore(input.credentials).read(artifactId,
        { projectSourceId, signal: input.signal, prepareRecipients: false, includeSharedAudience: false })),
    readRuntimeLink: async (environmentId, linkId) => {
      const transport = getActionSpec('deployments.environments.get').serverTransport;
      if (!transport) return null;
      const { path } = bindHomeDomainHttpRequestV1({ transport, inputSchema: DeploymentEnvironmentGetInputV1Schema,
        input: { serverId: input.serverIdentityId, environmentId } });
      const response = await axios.get(`${input.homeUrl}${path}`, { headers: input.headers, maxRedirects: 0,
        validateStatus: () => true, signal: input.signal });
      const detail = DeploymentEnvironmentGetResultV1Schema.safeParse(response.data);
      return response.status === 200 && detail.success && detail.data.ok && detail.data.environment.id === environmentId
        && detail.data.environment.runtimeTargetLinkId === linkId
        ? detail.data.targetLinks.find(link => link.id === linkId) ?? null : null;
    },
    readArtifactWithKey: artifactId => runWithServerHttpBaseUrl(input.homeUrl, () =>
      createCredentialedAccountArtifactStore(input.credentials).readKeyholdingContent(artifactId, { signal: input.signal })),
  };
}

/** An encrypted reader opens the Environment's collector key evidence before sealing. */
async function readTelemetryCollectorKeyPins(authorization: ExternalActionExecutionAuthorizationV1,
  reader: Parameters<typeof createTelemetryCollectorKeyPinPorts>[0]) {
  const admission = authorization.binding.deploymentReadAdmission;
  return admission && 'telemetryCollector' in admission && isTelemetryCollectorKeyPinRequiredV1(authorization.binding)
    ? await (await import('@happier-dev/deployments/telemetry')).readTelemetryCollectorKeyPinsV1(
      admission.telemetryCollector.environmentIds, createTelemetryCollectorKeyPinPorts(reader),
      readTelemetryEnvironmentContentV1(authorization.binding)) : undefined;
}

/** A Session invocation's one-request key stays in this process between its Home mint and delivery. */
const sessionInvocationTransportMaterial = new WeakMap<ExternalActionRequestEnvelope, Readonly<{ type: 'dataKey'; machineKey: Uint8Array }>>();

async function readRestrictedReviewDocumentEdition(
  binding: ExternalActionExecutionAuthorizationV1['binding'],
  credentials: StoredCredentials | undefined,
  homeUrl: string,
  signal?: AbortSignal,
) {
  const subject = binding.reviewDocumentSubject;
  if (!subject) return undefined;
  const opened = credentials && readAccountIdFromToken(credentials.token) === binding.accountId
    ? await runWithServerHttpBaseUrl(homeUrl, () => createCredentialedAccountArtifactStore(credentials)
      .readRevisionContent(subject.artifactId, { bodyVersion: subject.bodyVersion, retainedBodyOnly: true, openBinary: false, signal }))
      .catch(error => { throw createActionExecuteFailureError(projectRequesterSealFailure(error, signal)); })
    : null;
  const edition = await materializeReviewDocumentEditionV1(subject,
    opened ? { ...opened.artifact, id: opened.artifact.artifactId } : null, { serverId: binding.serverIdentityId, signal });
  if (!edition.ok) throw createActionExecuteFailureError(edition);
  return edition.edition;
}

async function createRestrictedReviewBirth(input: Readonly<{
  contentRoot: Uint8Array;
  dataKey?: Uint8Array;
  accountId: string;
  homeId: string;
  token: string;
  serverBaseUrl: string;
  signal?: AbortSignal;
}>) {
  const currentness = await fetchAccountSealEncryptionCurrentness(input);
  const birth = await sealRestrictedReviewBirthV1({ ...input, dataKey: input.dataKey ?? randomBytes(32), currentness, randomBytes });
  input.signal?.throwIfAborted();
  return birth;
}

type OriginalAccountActionPreparation = ActionExecuteResult | Readonly<{
  deliver: () => Promise<ActionExecuteResult>;
}> | null;
type PendingSessionResumePreparation = OriginalAccountActionPreparation | 'pending-activation';

function projectRequesterSealFailure(error: unknown, signal?: AbortSignal): ActionExecuteFailure {
  if (isExternalActionRequestAbort(error, signal)) {
    return { ok: false, errorCode: 'cancelled', error: 'cancelled', effectAttempted: false };
  }
  const refusal = parseActionExecuteFailure(error);
  if (refusal) return refusal;
  const phase = 'dispatch.requester_context_seal';
  const code = readActionErrorCodeV1(error);
  if (!code) refuseExternalActionPhase(phase, undefined, error);
  const errorCode = code ?? 'internal_error';
  return { ok: false, errorCode, error: errorCode, effectAttempted: false, failureCause: projectActionFailureCauseV1(error, phase) };
}

/** Original Account/terminal delivery enters Home before a retained guest can accept it. */
export function dispatchOriginalAccountAction(input: OriginalAccountActionInput & Readonly<{ foreignTargetOnly: true | 'run_content' }>): Promise<ActionExecuteResult | null>;
export function dispatchOriginalAccountAction(input: OriginalAccountActionInput): Promise<ActionExecuteResult>;
export async function dispatchOriginalAccountAction(input: OriginalAccountActionInput & Readonly<{ foreignTargetOnly?: true | 'run_content' }>): Promise<ActionExecuteResult | null> {
  const workProof = { includedCurrentKey: false, includeHistory: input.detachedWorkObservation?.includeHistory ?? false };
  const attempt = async (request: typeof input) => {
    const prepared = await prepareOriginalAccountAction(request, undefined, workProof);
    return prepared && 'deliver' in prepared ? await prepared.deliver() : prepared;
  };
  let result = await attempt(input);
  const list = result?.ok && input.actionId === EXECUTION_RUN_LIST_ACTION_ID_V1
    ? ExecutionRunListResponseSchema.safeParse(result.result) : null;
  if (result && workProof.includedCurrentKey && !workProof.includeHistory && (result.ok
    ? list?.success && list.data.runsOmittedForProof !== undefined
    : result.errorCode === ACCOUNT_KEY_PROOF_REQUIRED)) {
    workProof.includeHistory = true;
    if (input.detachedWorkObservation) input.detachedWorkObservation.includeHistory = true;
    result = await attempt({ ...input, requestId: randomUUID() });
  }
  // The general refusal names only the person's own Machines; a Workflow or Session can also start there from the app.
  if (result && !result.ok && (input.actionId === WORKFLOW_RUN_START_ACTION_ID_V1 || input.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1)
    && result.errorCode === PQ_ACCOUNT_FOREIGN_MACHINE && result.error === PQ_ACCOUNT_FOREIGN_MACHINE_MESSAGE) {
    return { ...result, error: input.actionId === WORKFLOW_RUN_START_ACTION_ID_V1 ? WORKFLOW_START_IN_APP_MESSAGE : SESSION_START_IN_APP_MESSAGE };
  }
  if (!result || result.ok || !requiresDetachedRunLaunchRequester(input.actionId, input.input)) return result;
  return projectExecutionRunMachineAdmissionFailure(result);
}

/**
 * The owner of an existing requester Session can use its admitted installation
 * to resume it, as in the app. The caller releases this request only after the
 * exact Session's Account Pending ingress acknowledges the input and placement.
 */
export async function prepareOriginalAccountPendingSessionResume(input: Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  serverIdentityId?: string;
  machineId: string;
  sessionId: string;
  requestId: string;
  personStopHeld: boolean;
  /** The sender's own authority. */
  authority?: ActionExecutorContext['authority'];
  signal?: AbortSignal;
  isCurrent?: () => boolean | Promise<boolean>;
}>): Promise<PendingSessionResumePreparation> {
  return await prepareOriginalAccountAction({
    actionId: SESSION_OPEN_ACTION_ID_V1,
    input: { serverId: input.serverIdentityId, sessionId: input.sessionId, intent: 'resume' },
    requestId: input.requestId,
    target: { kind: 'machine', machineId: input.machineId },
    credentials: input.credentials,
    serverHttpBaseUrl: input.serverHttpBaseUrl,
    serverIdentityId: input.serverIdentityId,
    foreignTargetOnly: true,
    ...(input.authority ? { authority: input.authority } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.isCurrent ? { isCurrent: input.isCurrent } : {}),
  }, { personStopHeld: input.personStopHeld });
}

async function readCliWorkflowChoices(input: Parameters<typeof readWorkflowRunApprovalProfileIdsV1>[0] & {
  machineId: string; custodianAccountId: string; serverHttpBaseUrl: string; credentials: StoredCredentials;
  accessClass: 'full' | 'restricted'; accountMode: 'plain' | 'e2ee'; plainGuest: boolean; isCurrent(): Promise<boolean>; signal?: AbortSignal;
  carryRequesterLaunchChoices: boolean;
  originalLaunchChoices?: NonNullable<ReturnType<typeof openRunStartChoicesReceiptV1>>;
  replay?: Awaited<ReturnType<typeof import('@happier-dev/protocol/actions/executor/workflowRunActions').prepareWorkflowReplaySourceV1>>;
}) {
  const { machineId, serverHttpBaseUrl, credentials, signal } = input;
  const { createRequesterAgentReads } = await import('@/session/creation/requesterAgentReads');
  const requester = createRequesterAgentReads(input);
  const startEnvironments: RunStartEnvironmentV1[] = [];
  const launchProfiles = new Map<string, NonNullable<RunStartEnvironmentV1['launchProfile']>>();
  const launchChoices: RunStartChoiceV1[] = [];
  const restrictedLaunches = input.carryRequesterLaunchChoices && input.accessClass === 'restricted'
    ? readWorkflowStartLaunchChoicesV1({ ...input, replay: input.replay, originalChoices: input.originalLaunchChoices, restricted: true })
    : undefined;
  const selections = !input.carryRequesterLaunchChoices ? []
    : restrictedLaunches?.selectedLaunches
      ?? input.originalLaunchChoices?.filter(choice => 'selector' in choice).map(choice => ({ ...choice, allowMissingProfile: false }))
      ?? readWorkflowRunLaunchSelectionsV1(input).map(selector => ({ selector, sources: undefined, allowMissingProfile: false }));
  const profilesById = new Map<string, ReturnType<typeof requester.readPreparedRunStartProfile>>();
  const readProfile: typeof requester.readPreparedRunStartProfile = (id, crew, missing) => {
    const read = profilesById.get(id) ?? requester.readPreparedRunStartProfile(id, crew, missing);
    profilesById.set(id, read);
    return read;
  };
  for (const { selector, allowMissingProfile } of selections) {
    if (!selector.profileId) continue;
    const profile = await readProfile(selector.profileId, undefined, allowMissingProfile);
    if (profile?.ok === false) throw createActionExecuteFailureError(profile);
    if (profile) launchProfiles.set(profile.launchProfile.id, profile.launchProfile);
  }
  const jobPresetId = restrictedLaunches?.jobPresetId;
  const jobPreset = jobPresetId && !profilesById.has(jobPresetId) ? await requester.readLaunchProfile(jobPresetId).catch(() => {
    signal?.throwIfAborted();
    return null;
  }) : null;
  const jobPresetWorkSettings = projectWorkflowJobPresetWorkSettingsV1(jobPreset);
  const sources = input.accessClass === 'restricted' ? readWorkflowReplaySignInChoicesV1(input, input.replay) : input;
  const choices = { ...sources, launchProfiles: [...launchProfiles.values()] };
  const { roleIds } = readWorkflowRunSignInNeedsV1(choices);
  const roles = roleIds.size ? await (async () => {
    const { readCliRequesterRoles } = await import('@/session/roles/roleSources');
    const { readOperation } = requester;
    return readCliRequesterRoles({ credentials, serverHttpBaseUrl, readOperation, roleIds, signal });
  })() : undefined;
  const needs = readWorkflowRunSignInNeedsV1({ ...choices, roles });
  const restrictedGuest = input.accessClass === 'restricted' && readAccountIdFromToken(credentials.token) !== input.custodianAccountId;
  const directModels = restrictedGuest ? readGuestWorkflowDirectModelsV1(needs.poolModelChoices) : [];
  const checkPresetBindings = restrictedGuest
    ? createWorkflowOwnAgentPresetCheckV1(needs.restrictedOwnAgentStarts, async id => {
      const profile = await profilesById.get(id);
      return profile?.ok ? profile : undefined;
    }) : undefined;
  const { readFullWorkflowRunSignIns, readRestrictedWorkflowRunSignIns } = await import('@/daemon/connectedServices/sessionGrants/lendConnectedAccounts');
  const lent = input.accessClass === 'restricted'
    ? await readRestrictedWorkflowRunSignIns(input, needs, machineId, input.plainGuest, checkPresetBindings)
    : { signIns: await readFullWorkflowRunSignIns(input, needs, machineId), lentTeamModels: [] };
  for (const { selector, sources, allowMissingProfile } of selections) {
    const prepared = await requester.prepareRunStartEnvironment({
      launchProfileId: selector.profileId, secretReferenceOverlay: selector.secretReferenceOverlay,
      ...('environmentVariables' in selector ? { environmentVariables: selector.environmentVariables } : {}),
    }, sources, undefined, allowMissingProfile, readProfile);
    if (!prepared) continue;
    if (!prepared.ok) throw createActionExecuteFailureError(prepared);
    const { values, launchProfile } = prepared.environment;
    const selection = 'environmentVariableNames' in selector ? selector : projectRunStartEnvironmentSelectorV1(selector);
    launchChoices.push({ selector: selection, sources: prepared.sources });
    const plainProfile = input.accountMode === 'plain' ? launchProfile : undefined;
    if (Object.keys(values).length || plainProfile) startEnvironments.push({ selection, values, ...(plainProfile ? { launchProfile: plainProfile } : {}) });
  }
  const profileIds = readWorkflowRunApprovalProfileIdsV1(input);
  const [{ readCliSavedApprovalProfile }, { bootstrapAccountSettingsContext }] = await Promise.all([
    import('@/settings/actionsSettingsProvider'), import('@/settings/accountSettings/bootstrapAccountSettingsContext'),
  ]);
  const { snapshot, approvalProfiles } = await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => ({
    snapshot: await bootstrapAccountSettingsContext({ credentials, refresh: 'force', publication: 'invocation', mode: 'blocking',
      allowCacheFallback: false, expectedAccountEncryptionMode: input.accountMode, honorAccountSettingsModeEnv: false, signal }),
    approvalProfiles: await Promise.all(profileIds.map(id => readCliSavedApprovalProfile(credentials, id, signal))),
  }));
  if (snapshot.source !== 'network' || !await input.isCurrent()) throw new Error('Requester Workflow settings unavailable');
  const signIns = restrictedGuest
    ? withWorkflowRunPermissionDefaultsV1(lent.signIns, needs.permissionDefaultAgentTargetKeys, snapshot.settings.sessionDefaultPermissionModeByTargetKey)
    : lent.signIns;
  return { ...(roles ? { roles } : {}), ...(signIns ? { signIns } : {}), lentTeamModels: [...lent.lentTeamModels, ...directModels],
    startEnvironments, launchChoices, launchProfiles: [...launchProfiles.values()], jobPresetWorkSettings,
    codingPromptBehaviorV1: snapshot.settings.codingPromptBehaviorV1,
    launchFacts: input.accessClass === 'restricted' ? projectArmedWorkflowLaunchFactsV1(snapshot.settings)
      : projectWorkflowMaterializationLaunchFacts(snapshot.settings),
    approvalProfiles: approvalProfiles.flatMap(row => row ? [projectSessionApprovalProfilePolicyV1(row.profile)] : []) };
}

function prepareOriginalAccountAction(
  input: OriginalAccountActionInput & Readonly<{ foreignTargetOnly?: true | 'run_content' }>,
  pendingSessionResume?: undefined,
  workProof?: { includedCurrentKey: boolean; includeHistory: boolean },
): Promise<OriginalAccountActionPreparation>;
function prepareOriginalAccountAction(
  input: OriginalAccountActionInput & Readonly<{ foreignTargetOnly?: true | 'run_content' }>,
  pendingSessionResume: Readonly<{ personStopHeld: boolean }>,
): Promise<PendingSessionResumePreparation>;
async function prepareOriginalAccountAction(
  input: OriginalAccountActionInput & Readonly<{ foreignTargetOnly?: true | 'run_content' }>,
  pendingSessionResume?: Readonly<{ personStopHeld: boolean }>,
  workProof = { includedCurrentKey: false, includeHistory: false },
): Promise<PendingSessionResumePreparation> {
  // Home holds a terminal to automation by its kind. This computer's own Account sign-in has no such floor, so a call
  // that doesn't say a person typed it (from the daemon, an agent, a plugin or a Workflow) is automation here.
  if (input.authority === undefined && input.invocation?.authority === undefined && isMachineCliSignIn(input.credentials)
    && readAuthTokenProvenance(decodeJwtPayload(input.credentials.token), { allowLegacyHome: false })?.provenance.kind === 'account') {
    input = { ...input, authority: 'account_automation' };
  }
  // Preparation cannot start the effect; delivery owns evidence after submission.
  const fail = (errorCode: string, issuerPhase?: string): ActionExecuteFailure => errorCode === PQ_ACCOUNT_FOREIGN_MACHINE
    ? createPqAccountForeignMachineFailure() : ({
    ok: false, errorCode, error: errorCode === CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED ? CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE : errorCode, effectAttempted: false,
    ...(issuerPhase ? { failureCause: readActionFailureCauseV1({ phase: issuerPhase, errorClass: 'UnknownThrownValue', errorCode: errorCode, httpStatus: null }) } : {}),
  });
  const homeIdentityUnavailable = (phase: 'dispatch.home_identity' | 'dispatch.machine_home_identity'): ActionExecuteFailure => ({
    ...fail('admission_unavailable', phase),
    error: 'Authenticated Home identity is unavailable. Retry once the connection to Home is ready.',
    details: { retryable: true },
  });
  const phase = <T>(name: string, read: () => T | Promise<T>) => runTracedExternalActionInnerStage(`dispatch.${name}`, read);
  input.signal?.throwIfAborted();
  // The Discussion a new round continues picks its key here; the request sent on names only the Run.
  const { input: sentInput, reviewDiscussionId: continuedDiscussionId } = takeNamedReviewV1(input.actionId, input.input);
  input = { ...input, input: sentInput };
  if (input.actionId === WORKFLOW_RUN_START_ACTION_ID_V1 && input.target.kind === 'machine' && input.target.project) {
    const project = resolveWorkflowProjectTargetMachineV1(input.target.project);
    input = { ...input, target: { ...input.target, machineId: project.machineId, project } };
  }
  const workflowPlacementRequested = input.actionId === WORKFLOW_RUN_START_ACTION_ID_V1
    && input.target.kind === 'machine' && input.target.project?.sessionPlacement?.kind === 'preset'
    && !(input.input !== null && typeof input.input === 'object' && 'managedCreation' in input.input);
  const installedCaller = input.installedWorkflow?.context.actionCaller;
  if (installedCaller?.kind === 'workflowRun' && isWorkflowMachineVitalsReadActionIdV1(input.actionId)) {
    const { dispatchInstalledWorkflowMachineVitalsRead } = await import('./installedWorkflowActionAuthorization');
    return await dispatchInstalledWorkflowMachineVitalsRead(input);
  }
  if (input.installedWorkflow && installedCaller?.kind === 'workflowRun'
    && isReviewedMachineSetupCodecV1({ actionId: input.actionId, workflowActionOrigin: {
      runId: installedCaller.runId, requestId: input.requestId, reviewedChild: installedCaller.authorization.reviewedChild } })
    && installedCaller.authorization.externalActionExecutionAuthorization && !readWorkflowRunRequesterStartV1(installedCaller.authorization)) {
    const { dispatchInstalledWorkflowNativeSetupAction } = await import('./installedWorkflowActionAuthorization');
    return await dispatchInstalledWorkflowNativeSetupAction(input);
  }
  const claims = decodeJwtPayload(input.credentials.token);
  const provenance = readAuthTokenProvenance(claims, { allowLegacyHome: input.installedWorkflow !== undefined });
  const kind = provenance?.provenance.kind;
  const invocationAuthority = resolveInvocationAuthority({
    credential: kind === 'account' || kind === 'terminal' || kind === 'api_token' ? kind : 'none', surface: 'rpc' });
  const automationCeiling = invocationAuthority === 'account_automation' || input.authority === 'account_automation'
    || input.invocation?.authority === 'account_automation';
  const publisherAccountId = readAccountIdFromToken(input.credentials.token);
  const homeUrl = normalizeServerHttpBaseUrl(input.serverHttpBaseUrl);
  const readMachineName = async (machineId: string, signal = input.signal) => {
    const [machine] = await listCurrentAccountMachines({
      token: input.credentials.token, credentials: input.credentials, serverHttpBaseUrl: homeUrl, machineIds: [machineId], signal,
    }).catch(() => []);
    return machine?.label && machine.label !== machineId ? machine.label : undefined;
  };
  const describeOfflineReceiver = async (machineId: string, signal = input.signal) =>
    formatOfflineActionMachineMessage(await readMachineName(machineId, signal));
  if (input.target.kind === 'session') {
    const action = ActionIdSchema.safeParse(input.actionId);
    if (!action.success) return fail('target_unavailable', 'dispatch.target_kind');
    const spec = getActionSpec(action.data);
    const placement = resolveOriginalAccountActionPlacement(spec, input.input, {
      actionCaller: input.invocation?.caller, surface: input.invocation?.surface ?? 'cli',
    });
    if (!placement.ok) return placement;
    if (input.sessionMachineId && spec.originalExecution?.sessionReceiver !== 'linked_source_machine'
      && spec.originalExecution?.machineAdmission !== 'requester_own_work') {
      return fail('target_unavailable', 'dispatch.target_kind');
    }
    if (placement.placement !== 'session' && action.data !== SESSION_MESSAGE_SEND_ACTION_ID_V1
      && !usesBrowserActionSessionTarget(action.data)) {
      return fail('target_unavailable', 'dispatch.target_kind');
    }
  } else if (input.sessionMachineId) {
    return fail('target_unavailable', 'dispatch.target_kind');
  }
  const cloudLinkedReceiver = input.sessionMachineId !== undefined
    && projectExternalSessionCloudActionScopeV1(input.actionId, input.input) === true;
  // The Session's host runs the requester's own work. Another person's Machine needs
  // their sealed sign-in; an own Machine keeps the Session envelope below.
  const ownWorkSession = ActionIdSchema.safeParse(input.actionId);
  const ownWorkSessionHost = input.sessionMachineId !== undefined && !cloudLinkedReceiver && ownWorkSession.success
    && getActionSpec(ownWorkSession.data).originalExecution?.sessionReceiver !== 'linked_source_machine';
  const pressedWorkflow = input.actionId === WORKFLOW_RUN_START_ACTION_ID_V1 && !automationCeiling
    && !input.installedWorkflow && !input.executeOnRequester && input.target.kind === 'machine';
  let requiresMachineProof = pressedWorkflow || cloudLinkedReceiver || input.invocation?.caller.kind === 'plugin'
    || kind === 'account' && !automationCeiling && !input.invocation?.reviewedParent
      && input.credentials.credentialProvenance !== 'api_token' && (input.authority ?? input.invocation?.authority) === 'present_user'
      && (!input.invocation || input.invocation.caller.kind === 'host' && input.invocation.surface === 'cli')
      && isAttachedExecutionRunStartV1(input.actionId, input.input)
    || requiresOriginalAccountInvocationMachineProofV1(input.actionId) && input.invocation !== undefined
    // The online Delete continues a reviewed CLI action. The ordinary relay drops that exact review.
    || input.actionId === SESSION_CHECKOUT_REMOVAL_ACTION_IDS_V1[0] && input.invocation?.presentUserConfirmation !== undefined
    || input.managedContinuation !== undefined
    || requiresOriginalAccountMachineActionProof(input.actionId, input.input,
      input.installedWorkflow?.context ?? (input.invocation && {
        actionCaller: input.invocation.caller, surface: input.invocation.surface,
      }), undefined, input.target);
  const workflow = input.installedWorkflow;
  const machineRunOrReviewKind = readDirectMachineRunOrReviewKindV1({
    actionId: input.actionId, input: input.input, target: input.target,
    caller: workflow?.context.actionCaller ?? input.invocation?.caller,
    surface: workflow?.context.surface ?? input.invocation?.surface ?? 'cli',
  });
  const directMachineRunOrReview = !workflow && machineRunOrReviewKind !== undefined;
  const workflowCaller = workflow?.context.actionCaller;
  const workflowAuthorization = workflowCaller?.kind === 'workflowRun' && !readWorkflowRunRequesterStartV1(workflowCaller.authorization)
    ? workflowCaller.authorization.externalActionExecutionAuthorization : undefined;
  const workflowBinding = workflowAuthorization?.binding;
  const accountId = workflowBinding?.accountId ?? publisherAccountId;
  const retainedRequester = input.requesterCustody ? readRequesterAccountActionContext(input.requesterCustody) : null;
  // Match the ordinary-child projection. Consent and Session creation defaults belong to the parent invocation.
  const retainedInvocation = projectChildExternalActionRequesterInvocation({
    retainedInvocation: retainedRequester?.invocation,
  });
  if (input.requesterCustody && (!retainedRequester || input.target.kind !== 'machine'
    || input.requesterCustody.binding.accountId !== accountId
    || input.requesterCustody.binding.serverIdentityId !== input.serverIdentityId
    || input.requesterCustody.binding.machineId !== input.target.machineId
    || normalizeServerHttpBaseUrl(retainedRequester.serverHttpBaseUrl) !== homeUrl
    || !sameStrictJsonValue(encodeStoredCredentials(retainedRequester.credentials), encodeStoredCredentials(input.credentials))
    || retainedInvocation && (!sameStrictJsonValue(retainedInvocation, input.invocation)
      || input.authority !== retainedInvocation.authority))) {
    return fail('admission_unavailable', 'dispatch.retained_requester');
  }
  const spawnChild = input.nativeCredentialSpawnChild;
  const spawnRequester = spawnChild
    ? readRequesterAccountActionContext(spawnChild.context.externalActionExecutionAuthorization) : null;
  if (spawnChild) {
    const authorization = spawnChild.context.externalActionExecutionAuthorization;
    if (!authorization || !spawnRequester || authorization.binding.accountId !== accountId || authorization.binding.serverIdentityId !== input.serverIdentityId
      || spawnChild.installationId !== authorization.binding.installationId
      || !await isReviewedSessionSpawnNativeCredentialChild({ authorization, envelope: spawnChild.context.originalActionEnvelope,
        actionId: input.actionId, machineId: spawnChild.machineId, params: input.input,
        binding: spawnChild.binding, agentTargetKey: spawnChild.agentTargetKey, modelId: spawnChild.modelId,
        ...(input.signal ? { signal: input.signal } : {}) })) return fail('admission_unavailable', 'dispatch.spawn_custody');
  }
  if (workflow && (workflowCaller?.kind !== 'workflowRun'
    || workflow.context.executionRunWorkflowRunId !== workflowCaller.runId
    || workflow.context.actionRequestId !== input.requestId || !input.serverIdentityId
    || input.target.kind !== 'machine')) return fail('admission_unavailable', 'dispatch.workflow_invocation');
  if (workflowCaller?.kind === 'workflowRun' && workflowCaller.authorization.principal.kind === 'api'
    && (!workflowBinding || 'authentication' in workflowBinding || workflowBinding.custodianAccountId !== publisherAccountId
      || workflowBinding.serverIdentityId !== input.serverIdentityId)) return fail('admission_unavailable', 'dispatch.workflow_binding');
  const isCurrent = async () => !input.signal?.aborted
    && (!retainedRequester || await phase('retained_requester_custody', () =>
      (retainedRequester.isCustodyCurrent ?? retainedRequester.isCurrent)()))
    && (!spawnRequester || input.isCurrent === spawnRequester.isCurrent || await phase('spawn_custody', () => spawnRequester.isCurrent()))
    && (!input.isCurrent || await phase('currentness', () => input.isCurrent!()));
  if (!await isCurrent()) return fail('target_unavailable', 'dispatch.currentness');
  const requesterOperation = !workflow && !spawnChild && !input.requesterCustody && !input.executeOnRequester
    && !input.managedContinuation && (!input.invocation || input.invocation.caller.kind === 'host')
    && (provenance?.provenance.kind === 'account' || provenance?.provenance.kind === 'terminal')
    ? readRequesterOperationRequestV1(input.actionId, input.input) : null;
  if (requesterOperation && requesterOperation.actionId !== ACTION_OPERATION_CANCEL_ACTION_ID_V1
    && input.serverIdentityId && input.target.kind === 'machine' && !input.target.project) {
    if (requesterOperation.input.serverId !== input.serverIdentityId) return fail('server_target_mismatch');
    if (requesterOperation.input.machineId !== input.target.machineId) return fail('target_unavailable', 'dispatch.target_kind');
    // The installed operation owner scopes the read to the requester Account.
    const result = await executeOriginalAccountRequesterOperation({
      operation: requesterOperation, requestId: input.requestId,
      readExecutorMachine: input.readExecutorMachine,
      credentials: input.credentials, serverIdentityId: input.serverIdentityId, serverHttpBaseUrl: homeUrl,
      authority: input.authority, isCurrent, ...(input.signal ? { signal: input.signal } : {}) });
    if (result) return result;
  }
  const usageContext = input.usageCollectorParent;
  // Terminal saved checks use the same finite collector carrier as Account reads.
  // Usage instead takes its requester from the signed parent.
  const rawDeploymentReadAdmission = !workflow && !input.executeOnRequester && input.target.kind === 'machine' && !input.target.project
    ? (() => {
      try { return projectDeploymentReadAdmissionV1(input.actionId, input.input); }
      catch { return undefined; }
    })()
    : undefined;
  const collector = isDeploymentEnvironmentMachineReadAdmissionV1(rawDeploymentReadAdmission) ? rawDeploymentReadAdmission : undefined;
  const telemetryRead = provenance?.provenance.kind === 'account'
    || provenance?.provenance.kind === 'terminal' && collector
      && ('savedHealthWatcher' in collector || usageContext || isTerminalDeploymentTelemetryReadAdmissionV1(collector))
    ? collector : undefined;
  const usageParent = usageContext?.externalActionExecutionAuthorization?.binding;
  if (usageContext && (!usageParent || 'authentication' in usageParent || !telemetryRead
    || usageParent.accountId !== accountId || usageParent.serverIdentityId !== input.serverIdentityId)) {
    return fail('admission_unavailable', 'dispatch.usage_collector_parent');
  }
  const usageToken = usageParent && 'credentialId' in usageParent ? usageParent : undefined;
  const signUsageRequest = usageContext ? (path: string, body: unknown) =>
    resolveExternalActionRequesterServerRequestHeaders({ context: usageContext, effectActionId: input.actionId,
      serverHttpBaseUrl: homeUrl, method: 'POST', path, body }) : undefined;
  if (telemetryRead && readDeploymentReadAdmissionHomeIdV1(telemetryRead, input.input) !== input.serverIdentityId)
    return fail('server_target_mismatch');
  const deploymentReadCarrier = !telemetryRead && isDeploymentReadCarrierAdmissionV1(rawDeploymentReadAdmission)
    ? rawDeploymentReadAdmission : undefined;
  let machines: Awaited<ReturnType<typeof listCurrentAccountMachines>> | undefined;
  let managedAdmission = projectExternalActionManagedAdmissionV1(input.actionId, input.input);
  let scopedController: (NonNullable<ManagedMachineV1['controllerAccess']> & ManagedMachineV1['controller']) | undefined;
  // A Home-run Session has no Machine receiver; its own Action port starts it.
  if (input.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
    && SessionSpawnNewHomeActionInputV2Schema.safeParse(input.input).success) return fail('invalid_parameters');
  const sessionInput = input.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
    ? SessionSpawnNewMachineActionInputV2Schema.safeParse(input.input) : undefined;
  const sessionCreationDefaults = sessionInput?.success ? input.invocation?.sessionCreationDefaults : undefined;
  const sessionSpawnAdmission = sessionInput?.success
    ? projectApiTokenSessionSpawnAdmissionV1(admitSessionSpawnNewTargetedAuthoringInputV2(sessionInput.data),
      sessionInput.data.sessionPlacement?.kind === 'preset' && sessionCreationDefaults?.managedPresetAcquisition
        ? { managedPresetAcquisition: sessionCreationDefaults.managedPresetAcquisition } : undefined)
    : undefined;
  const sessionPresetAcquisition = sessionSpawnAdmission?.managedPresetAcquisition;
  const presetController = readSessionPresetControllerV1(sessionPresetAcquisition);
  if (sessionPresetAcquisition && presetController && sessionCreationDefaults?.managedPresetControllerAccess) {
    if (sessionPresetAcquisition.selection.homeId !== input.serverIdentityId) return fail('server_target_mismatch');
    if (input.target.kind !== 'machine' || presetController.machineId !== input.target.machineId)
      return fail('controller_retired');
    // Preset routing supplies only this carrier's key. Home still admits the
    // exact preset-backed Session; this does not create direct Machine access.
    scopedController = { ...presetController, ...sessionCreationDefaults.managedPresetControllerAccess };
  }
  const managedStart = managedAdmission && isManagedStartV1(managedAdmission);
  if (managedAdmission && (managedStart || managedAdmission.actionId !== 'machines.managed.power.set')
    && accountId && input.serverIdentityId && input.target.kind === 'machine' && !workflow) {
    const managed = managedAdmission.input;
    const managedHomeId = 'homeId' in managed ? managed.homeId : managed.selection.homeId;
    if (managedHomeId !== input.serverIdentityId) return fail('server_target_mismatch');
    if ('managedId' in managed) {
      const row = await phase('managed_machine', () => readManagedMachine({ credentials: input.credentials,
        serverHttpBaseUrl: homeUrl, homeId: managed.homeId, managedId: managed.managedId,
        ...(input.signal ? { signal: input.signal } : {}) }));
      if (row.id !== managed.managedId || row.homeId !== managed.homeId
        || (row.controller && row.controller.machineId !== input.target.machineId)) return fail('controller_retired');
      if (!row.controller && managedAdmission.actionId !== MANAGED_INSPECT_ACTION_ID_V1
        && !isManagedAccountNativeControlInvocationV1(input.actionId, input.input)) {
        return fail(managedAdmission.actionId === MANAGED_EXEC_ACTION_ID_V1 ? 'controller_unavailable' : 'controller_retired');
      }
      if ((row.enrollmentAccountId === accountId || managedAdmission.actionId === MANAGED_EXEC_ACTION_ID_V1)
        && row.custodianAccountId !== accountId) {
        if (!row.controller || !row.controllerAccess) return fail('controller_unavailable');
        scopedController = { ...row.controller, ...row.controllerAccess };
      }
      // Whoever may start it needs no access to the computer that manages it.
      if (managedStart && row.custodianAccountId !== accountId && row.controller && row.controllerAccess) {
        scopedController = { ...row.controller, ...row.controllerAccess };
      }
    } else if ('selection' in managed && managed.selection.kind === 'preset') {
      const bound = input.managedPresetOrigin ?? await prepareOriginalAccountManagedPresetAcquire({
        input: ManagedAcquireInputV1Schema.parse(managed), requestId: input.requestId, credentials: input.credentials,
        serverHttpBaseUrl: homeUrl, ...(input.signal ? { signal: input.signal } : {}),
      });
      if (!bound) return fail('managed_response_invalid');
      if (bound.kind === 'refused') return fail(bound.code);
      const controller = resolveManagedAcquireReviewV1(bound.input).controller;
      if (controller && 'controller' in managed && managed.controller && controller.machineId !== input.target.machineId) return fail('controller_retired');
      // Without a managing computer the asking one keeps the request, and the Home makes the computer.
      input = { ...input, input: bound.input, ...(controller ? { target: { kind: 'machine' as const, machineId: controller.machineId } } : {}) };
      managedAdmission = projectExternalActionManagedAdmissionV1(input.actionId, input.input);
      if (controller && bound.controllerAccess) scopedController = { ...controller, ...bound.controllerAccess };
    }
    if (scopedController && (input.target.kind !== 'machine' || scopedController.machineId !== input.target.machineId
      || !await isCurrent())) return fail('controller_retired');
  }
  if (input.foreignTargetOnly && !workflow && !scopedController && !workflowPlacementRequested && !telemetryRead) {
    if (input.target.kind !== 'machine') return fail('target_unavailable', 'dispatch.foreign_target_kind');
    const machineId = input.target.machineId;
    machines = await phase('machine_inventory', () => listCurrentAccountMachines({ token: input.credentials.token,
      credentials: input.credentials, machineIds: [machineId], projection: 'hostFacts', serverHttpBaseUrl: homeUrl,
      ...(input.signal ? { signal: input.signal } : {}) }));
    if (!await isCurrent()) return fail('target_unavailable', 'dispatch.machine_inventory.currentness');
    const own = machines.find(row => row.id === machineId);
    if (input.foreignTargetOnly === 'run_content'
      && (!own?.access || own.access.custodian.accountId === accountId && !directMachineRunOrReview)) return null;
    const ordinary = readAuthTokenProvenance(claims, { allowLegacyHome: true });
    if (pendingSessionResume) {
      if (!own?.access || !accountId) return fail('target_unavailable', 'dispatch.machine_inventory');
      const foreign = own.access.custodian.accountId !== accountId;
      const storedSignIn = hasStoredSessionCredentialProvenance(input.credentials) ? ordinary?.provenance.kind : undefined;
      if (foreign && storedSignIn !== 'account' && storedSignIn !== 'terminal') {
        return fail('target_unavailable', 'dispatch.pending_session_resume');
      }
      // Home's native observation and the installed guest's presence must agree
      // before the immediate Resume. Pending activation retains a parked guest
      // until the existing wake policy or a person's Start makes it runnable.
      if (own.managedMachineRef && !pendingSessionResume.personStopHeld
        && (own.managedInputRuntime?.nativeReady !== true || !isMachineReachableV1({ machine: own }))) {
        return 'pending-activation';
      }
      if (!foreign) {
        if (!own.managedMachineRef || !storedSignIn || pendingSessionResume.personStopHeld) return null;
        // The person's CLI sign-in uses the installed Resume for its own reachable guest too.
        requiresMachineProof = true;
      }
    }
    // Paired CLI approval and Stop already attempted their person-owned
    // effect locally. The installed continuation retains the terminal's
    // automation ceiling for the exact replay or physical Stop.
    const nativeTerminalContinuation = (input.actionId === APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 || input.actionId === 'session.stop')
      && ordinary?.provenance.kind === 'terminal'
      && input.invocation?.caller.kind === 'host' && input.invocation.surface === 'cli'
      && input.invocation.authority === 'present_user';
    if (accountId && own?.access?.custodian.accountId === accountId
      && (nativeTerminalContinuation || !requiresMachineProof && ordinary?.provenance.kind === 'account'
        && ordinary.provenance.authority === 'present_user' && input.authority !== 'account_automation')) return null;
  }
  const extras = claims && typeof claims.extras === 'object' && claims.extras !== null && !Array.isArray(claims.extras)
    ? claims.extras as Readonly<Record<string, unknown>> : {};
  const authentication = ExternalActionSignedAuthenticationV1Schema.safeParse(workflowBinding && 'authentication' in workflowBinding
    ? workflowBinding.authentication : { kind,
      tokenEpoch: claims?.tokenEpoch ?? extras.tokenEpoch ?? (workflow && provenance?.legacy ? 0 : undefined),
      ...(provenance?.provenance && 'evidence' in provenance.provenance ? { evidence: provenance.provenance.evidence } : {}) });
  if (!publisherAccountId || !accountId || !authentication.success
    || !((kind === 'account' && provenance?.provenance.authority === 'present_user')
      || (kind === 'terminal' && provenance?.provenance.authority === 'account_automation'))) return fail('admission_unavailable', 'dispatch.requester_authentication');
  const headers = { Authorization: `Bearer ${input.credentials.token}`, 'Content-Type': 'application/json',
    ...(automationCeiling ? { [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' } : {}) };
  // A person at their own terminal lifts their Stop wherever the Session runs. A Resume without a Stop keeps the automation floor.
  const opensAsPerson = kind === 'terminal' && input.actionId === SESSION_OPEN_ACTION_ID_V1 && !automationCeiling
    && (input.authority ?? input.invocation?.authority) === 'present_user' && pendingSessionResume?.personStopHeld !== false;
  let workflowPlacement: Awaited<ReturnType<typeof prepareOriginalAccountWorkflowPlacement>> = null;
  const unavailableAccountRead = (error: unknown): ActionExecuteFailure | undefined => {
    const { kind } = classifyServerEndpointError(error, { allowMessageHeuristics: false });
    if (kind === 'server_error' || kind === 'network' || kind === 'timeout') return fail('server_unreachable');
    return undefined;
  };
  const readAccountMode = async () => {
    try {
      const read = await readAccountEncryptionModeOnce({ credentials: input.credentials,
        request: () => axios.get<unknown>(`${homeUrl}/v1/account/encryption`, {
          headers, ...(input.signal ? { signal: input.signal } : {}), validateStatus: () => true,
        }) });
      if (read.kind === 'resolved') return read;
      if (read.kind === 'http_error') {
        if (read.status === 401) throw createAuthenticationHttpStatusError(401, 'Home refused this sign-in');
        return unavailableAccountRead(read) ?? fail('content_unavailable');
      }
      return fail('content_unavailable');
    } catch (error) {
      input.signal?.throwIfAborted();
      const unavailable = unavailableAccountRead(error);
      if (unavailable) return unavailable;
      throw error;
    }
  };
  let workflowMode: Awaited<ReturnType<typeof readAccountMode>> | undefined;
  const readAccountStorage = (options?: Readonly<{ includeContentRoot: true }>) => resolveCliAccountContentStorageContext({
    ...options,
    credentials: input.credentials, serverBaseUrl: homeUrl,
    authorizationHeaders: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...headers },
    shouldContinue: () => !input.signal?.aborted,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (workflowPlacementRequested && !workflow && input.target.kind === 'machine' && input.target.project) {
    const { sessionPlacement } = input.target.project;
    if (sessionPlacement?.kind !== 'preset'
      || sessionPlacement.homeId !== input.serverIdentityId) return fail('server_target_mismatch');
    const serverIdentityId = sessionPlacement.homeId;
    workflowMode = await phase('account_mode', readAccountMode);
    if ('ok' in workflowMode) return workflowMode;
    const project = input.target.project;
    const accountEncryptionMode = workflowMode.mode;
    const retainedMaterial = accountEncryptionMode === 'e2ee' ? resolveCliAccountScopedCryptoMaterial(input.credentials, 'read') : null;
    const workflowMaterial = retainedMaterial ? projectExternalActionAccountMaterialV2(retainedMaterial) : undefined;
    workflowPlacement = await phase('workflow_creation', () => prepareOriginalAccountWorkflowPlacement({
      start: WorkflowRunStartRequestV1Schema.parse(input.input), project,
      accountId, authentication: authentication.data, accountEncryptionMode,
      credentials: input.credentials, serverHttpBaseUrl: homeUrl, ...(workflowMaterial ? { material: workflowMaterial } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    }));
    if (!workflowPlacement) return fail('managed_response_invalid');
    if (workflowPlacement.kind === 'refused') return { ...fail(workflowPlacement.code),
      ...('message' in workflowPlacement && workflowPlacement.message ? { error: workflowPlacement.message } : {}) };
    if (!workflowPlacement.retainedRoot && accountEncryptionMode === 'e2ee'
      && workflowPlacement.requestAtTeamPreset && workflowPlacement.controllerAccess
      && workflowPlacement.controllerAccess.custodian.accountId !== accountId) {
      if (!pressedWorkflow || authentication.data.kind !== 'account' || input.invocation?.caller.kind === 'plugin') {
        return fail('admission_unavailable');
      }
      const start = WorkflowRunStartRequestV1Schema.parse(input.input);
      const { project: authored, acquisition } = workflowPlacement.workflowPreparation;
      const { selection, controller } = acquisition;
      const bound = { ...workflowPlacement, input: { ...acquisition, reuse: true as const } };
      const requestId = deriveWorkflowReplacementId(['workflow.run.computer', start.runId,
        JSON.stringify(['preset', serverIdentityId, selection.id])]);
      const origin = input;
      return { deliver: async () => {
        const signal = origin.signal ?? new AbortController().signal;
        const scope = { credentials: origin.credentials, serverHttpBaseUrl: homeUrl, serverIdentityId, signal, isCurrent };
        const target = { kind: 'machine' as const, machineId: controller.machineId };
        const confirmation = origin.invocation?.presentUserConfirmation;
        const reviewed = confirmation?.actionId === origin.actionId && confirmation.requestId === origin.requestId
          && confirmation.accountId === accountId && confirmation.serverId === serverIdentityId
          && confirmation.target && externalActionTargetsEqualV1(confirmation.target, origin.target)
          && confirmation.inputDigest === computeActionInputApprovalDigestV1(origin.actionId, origin.input);
        const acquired = await dispatchOriginalAccountAction({ ...scope, actionId: MANAGED_ACQUIRE_ACTION_ID_V1,
          input: bound.input, managedPresetOrigin: bound, requestId, target, authority: 'present_user',
          readExecutorMachine: origin.readExecutorMachine,
          invocation: { surface: 'cli', authority: 'present_user', caller: { kind: 'host' },
            ...(reviewed ? { presentUserConfirmation: { actionId: MANAGED_ACQUIRE_ACTION_ID_V1, requestId, target,
              accountId, serverId: serverIdentityId, inputDigest: computeActionInputApprovalDigestV1(MANAGED_ACQUIRE_ACTION_ID_V1, bound.input) } } : {}) } });
        if (!acquired?.ok) return acquired ?? fail('admission_unavailable');
        const accepted = ManagedAcceptedV1Schema.safeParse(acquired.result);
        if (!accepted.success) return acquired;
        const { managedId } = accepted.data;
        const read = () => readManagedMachine({ credentials: scope.credentials, serverHttpBaseUrl: homeUrl, signal,
          homeId: serverIdentityId, managedId });
        const readOperation = (operation: RequesterOperationRequestV1) => executeOriginalAccountRequesterOperation({
          ...scope, operation,
          requestId: randomUUID(), authority: 'present_user', readExecutorMachine: origin.readExecutorMachine,
        });
        try {
          let machine = await read();
          if (!machine.enrolledMachineId) {
            const address = { serverId: serverIdentityId, machineId: controller.machineId };
            let operationId = accepted.data.operation?.operationId;
            if (machine.creationRequestId && machine.creationRequestId !== requestId) {
              // The reused computer can still be finishing the earlier acquire.
              const listed = await readOperation({ actionId: ACTION_OPERATION_LIST_ACTION_ID_V1, input: { ...address,
                requestIdentity: { actionId: MANAGED_ACQUIRE_ACTION_ID_V1, requestId: machine.creationRequestId } } });
              if (!listed?.ok) return listed ?? fail('action_operation_result_unavailable');
              const found = ActionOperationListV1ResponseSchema.safeParse(listed.result);
              operationId = found.data?.items.find(operation => operation.domainRef?.kind === 'managedMachine'
                && operation.domainRef.id === managedId && operation.scope.accountId === accountId
                && operation.scope.machineId === controller.machineId)?.operationId;
            }
            if (!operationId) return fail(machine.startRefusal ?? 'action_operation_result_unavailable');
            const { answerAdmittedManagedAcquireSignIn } = await import('@/machines/managed/installationResponse');
            await answerAdmittedManagedAcquireSignIn({ ...scope, serverUrl: homeUrl, serverId: configuration.activeServerId,
              admitted: { homeId: serverIdentityId, managedId, operationId }, readOperation });
            const settled = await readOperation({ actionId: ACTION_OPERATION_GET_ACTION_ID_V1,
              input: { ...address, operationId, waitForTerminal: true } });
            if (!settled?.ok) return settled ?? fail('action_operation_result_unavailable');
            const found = ActionOperationGetV1ResponseSchema.safeParse(settled.result);
            const operation = found.data?.kind === 'found' ? found.data.operation : null;
            if (operation?.operationId !== operationId || operation.scope.accountId !== accountId
              || operation.scope.machineId !== controller.machineId || operation.domainRef?.kind !== 'managedMachine'
              || operation.domainRef.id !== managedId) return fail('operation_scope_mismatch');
            const terminal = readActionOperationTerminalResultV1(operation);
            if (!terminal?.ok) return terminal ?? fail('action_operation_result_unavailable');
            machine = await read();
          }
          if (!machine.enrolledMachineId) return fail(machine.startRefusal ?? 'managed_response_invalid');
          const startOnGuest = bindManagedRunStartV1({ workflowRun: start, directory: authored.directory,
            ...(authored.sessionPlacement?.kind === 'preset' ? {
              projectFiles: authored.sessionPlacement.projectFiles, projectFilesSource: authored.sessionPlacement.projectFilesSource,
            } : {}),
          }, { homeId: serverIdentityId, managedId, machineId: machine.enrolledMachineId });
          const targetOnGuest = { kind: 'machine' as const, machineId: machine.enrolledMachineId, project: startOnGuest.project };
          return await dispatchOriginalAccountAction({ ...origin, target: targetOnGuest, input: startOnGuest.input,
            requireOwnAcquiredWorkflowComputer: true,
            ...(reviewed && origin.invocation ? { invocation: { ...origin.invocation,
              presentUserConfirmation: { ...confirmation, target: targetOnGuest } } } : {}) }) ?? fail('admission_unavailable');
        } catch (error) {
          if (error instanceof ManagedMachineControllerError) return fail(error.code);
          throw error;
        }
      } };
    }
    const controller = workflowPlacement.workflowPreparation.acquisition.controller;
    const target = workflowPlacement.retainedRoot?.binding.target
      ?? projectExternalActionWorkflowPreparationTargetV1(workflowPlacement.workflowPreparation);
    if (target?.kind !== 'machine') return fail('managed_response_invalid');
    input = { ...input, target, ...(workflowPlacement.retainedRoot ? { requestId: workflowPlacement.retainedRoot.binding.requestId } : {}) };
    if (workflowPlacement.controllerAccess) scopedController = { ...controller, ...workflowPlacement.controllerAccess };
  }
  const installedPublicationHeaders = { ...headers, [MACHINE_ACCESS_CLASS_HTTP_HEADER_V1]: '1' };
  const readInstalledPublication = (machineId: string) => phase('installed_machine', () => readExternalActionInstalledMachine({
    serverHttpBaseUrl: homeUrl, machineId, headers: installedPublicationHeaders, ...(input.signal ? { signal: input.signal } : {}),
  }));
  // These passive reads already have the exact target and authenticated requester. Join them
  // before interpreting mode/ownership, minting authority or disclosing material.
  const receiverMachineId = input.target.kind === 'machine' ? input.target.machineId
    : cloudLinkedReceiver || ownWorkSessionHost ? input.sessionMachineId : undefined;
  const needsInventory = receiverMachineId && !input.executeOnRequester && !machines && !workflow && !scopedController && !telemetryRead;
  const needsInstalled = receiverMachineId && requiresMachineProof && input.serverIdentityId && !workflow && !scopedController && !telemetryRead;
  const publicationRead = receiverMachineId && needsInventory && needsInstalled
    ? phase('installed_machine', () => readExternalActionMachinePublication({ serverHttpBaseUrl: homeUrl,
      machineId: receiverMachineId, headers: installedPublicationHeaders, ...(input.signal ? { signal: input.signal } : {}) })) : undefined;
  const [modeRead, inventoryRead, installedRead] = await Promise.allSettled([
    workflowMode ?? (workflowBinding ? (workflowBinding.accountEncryptionMode
      ? { kind: 'resolved' as const, mode: workflowBinding.accountEncryptionMode } : fail('content_unavailable'))
      : phase('account_mode', readAccountMode)),
    receiverMachineId && needsInventory
      ? phase('machine_inventory', () => publicationRead
        ? readCurrentAccountMachineHostFactsFromPublication({ publication: publicationRead, machineId: receiverMachineId, serverHttpBaseUrl: homeUrl,
          ...(input.signal ? { signal: input.signal } : {}) })
        : listCurrentAccountMachines({ token: input.credentials.token,
          credentials: input.credentials, machineIds: [receiverMachineId], projection: 'hostFacts', serverHttpBaseUrl: homeUrl,
          ...(input.signal ? { signal: input.signal } : {}) })) : machines,
    receiverMachineId && needsInstalled
      ? publicationRead ? publicationRead.then(publication => {
        const installed = projectExternalActionInstalledMachineResult(receiverMachineId, publication);
        return installed.ok ? installed.machine : null;
      }) : readInstalledPublication(receiverMachineId) : undefined,
  ]);
  // Preserve mode refusal/error precedence while settling all passive reads.
  if (modeRead.status === 'rejected') throw modeRead.reason;
  const mode = modeRead.value;
  if ('ok' in mode) return mode;
  if (workflowBinding && mode.mode !== workflowBinding.accountEncryptionMode) return fail('content_unavailable');
  if (input.requireOwnAcquiredWorkflowComputer && installedRead.status === 'fulfilled'
    && installedRead.value?.access?.custodian.accountId !== accountId) return fail('admission_unavailable');
  // A Session already committed at Home can be recovered while the computer is still reconnecting.
  if (mode.mode === 'e2ee' && input.resumeActionRequest && sessionInput?.success && input.serverIdentityId && receiverMachineId) {
    const spawn = sessionInput.data;
    const sessionId = deriveScopedStartSessionIdV1({ homeId: input.serverIdentityId, accountId,
      machineId: receiverMachineId, requestId: input.requestId });
    const uncertain: ActionExecuteFailure = { ok: false, errorCode: 'action_outcome_unknown', error: 'action_outcome_unknown' };
    try {
      const session = await phase('scoped_spawn_recovery', () => fetchSessionById({
        token: input.credentials.token, serverUrl: homeUrl, sessionId, reason: 'manual-recovery',
        accessProjectionVersion: 1, signal: input.signal,
      }));
      if (!await isCurrent() || session && (session.id !== sessionId || session.ownerAccountId !== accountId)) {
        return uncertain;
      }
      if (session) {
        const tag = projectPresentSessionSpawnFirstInputCreationTagV1(spawn, input.requestId);
        const localId = tag ? buildSessionSpawnInitialInputLocalIdV1({ sessionCreationTag: tag }) : null;
        const receipt = localId ? await findTranscriptEncryptedMessageByLocalIdV2({
          token: input.credentials.token, serverUrl: homeUrl, sessionId, localId, signal: input.signal,
        }).catch(() => null) : null;
        input.signal?.throwIfAborted();
        if (!await isCurrent()) return uncertain;
        const answer = completeSpawnActionResult({
          type: 'success', disposition: 'rejoined', sessionId,
          executionTarget: { serverId: input.serverIdentityId, machineId: receiverMachineId },
          organizationPlacement: normalizeSessionCreationOrganizationPlacementV1(
            admitSessionSpawnNewTargetedAuthoringInputV2(spawn).organizationPlacement),
          initialInput: localId ? (receipt?.type === 'found' && receipt.message.messageRole === 'user'
            ? { status: 'alreadyAccepted', localId }
            : { status: 'outcomeUnknown', localId, code: 'session_input_admission_outcome_unknown' })
            : { status: 'notRequested' },
        });
        return { deliver: async () => answer };
      }
    } catch (error) {
      input.signal?.throwIfAborted();
      return parseActionExecuteFailure(error) ?? uncertain;
    }
  }
  if (inventoryRead.status === 'rejected') throw inventoryRead.reason;
  machines = inventoryRead.value;
  let machine: CurrentAccountMachineInventoryItem | undefined;
  let foreign = scopedController ? scopedController.custodian.accountId !== accountId : false;
  let linkCarrierDispatch = false;
  if (receiverMachineId && !input.executeOnRequester && !workflow && !scopedController && !telemetryRead) {
    const selected = await resolveOriginalAccountMachineTarget({
      machineId: receiverMachineId, machines, accountId, accountMode: mode.mode,
      authenticationKind: kind, credentialProvenance: input.credentials.credentialProvenance,
      managedAdmission: Boolean(managedAdmission), isCurrent });
    if (selected.kind === 'refused') {
      const targetNotFound = Boolean(machines && !machines.some(row => row.id === receiverMachineId));
      if (deploymentReadCarrier && targetNotFound) {
        linkCarrierDispatch = true;
        foreign = true;
      } else {
        return selected.execution;
      }
    } else {
      machine = selected.machine;
      foreign = selected.foreign;
    }
  }
  const readInstalledMachine = async (observed: CurrentAccountMachineInventoryItem) => {
    const isOriginalTarget = observed.id === receiverMachineId && requiresMachineProof;
    if (isOriginalTarget && installedRead.status === 'rejected') throw installedRead.reason;
    const installed = isOriginalTarget && installedRead.status === 'fulfilled' ? installedRead.value
      : await readInstalledPublication(observed.id);
    if (!installed || installed.access?.accessState !== 'ready'
      || installed.access.custodian.accountId !== observed.access?.custodian.accountId
      || installed.access.resourceMode !== observed.access?.resourceMode || !await isCurrent()) return null;
    return installed;
  };
  // The person's own Restricted computer holds none of their sign-ins either: their start there is a guest's.
  const ownRestricted = !foreign && !scopedController && machine !== undefined && installedRead.status === 'fulfilled'
    && installedRead.value?.access?.sessionStart === 'scoped';
  const restrictedWorkflow = pressedWorkflow && !scopedController && !(workflowPlacement?.kind === 'bound' && workflowPlacement.retainedRoot) && !!machine
    && installedRead.status === 'fulfilled' && installedRead.value?.accessClass === 'restricted'
    && installedRead.value.access?.sessionStart === 'scoped';
  const encryptedRestrictedWorkflow = restrictedWorkflow && mode.mode === 'e2ee';
  const directAccountCli = !automationCeiling && authentication.data.kind === 'account'
    && input.credentials.credentialProvenance !== 'api_token' && input.invocation?.caller.kind === 'host'
    && input.invocation.surface === 'cli' && input.invocation.authority === 'present_user' && !input.invocation.reviewedParent;
  const fullGuestWorkflow = directAccountCli && pressedWorkflow && foreign && mode.mode === 'e2ee' && !scopedController
    && !(workflowPlacement?.kind === 'bound' && workflowPlacement.retainedRoot)
    && installedRead.status === 'fulfilled' && installedRead.value?.accessClass === 'full';
  const scopedWorkflow = restrictedWorkflow || fullGuestWorkflow;
  if (fullGuestWorkflow && !hasResourceContentRoot(input.credentials.encryption)) return ACCOUNT_KEY_NOT_HERE;
  const scopedWorkflowRequest = scopedWorkflow ? WorkflowRunStartRequestV1Schema.safeParse(input.input) : undefined;
  if (scopedWorkflowRequest && !scopedWorkflowRequest.success) return fail('invalid_parameters');
  let scopedWorkflowSources = scopedWorkflowRequest?.success
    ? await phase('workflow_sources', () => runWithServerHttpBaseUrl(homeUrl, () => {
      const artifacts = createCredentialedAccountArtifactStore(input.credentials);
      const { source } = scopedWorkflowRequest.data;
      return readWorkflowRunSavedSourcesV1(fullGuestWorkflow ? readWorkflowRunMaterializationSourceV1(source) : source,
        artifactId => artifacts.read(artifactId, { signal: input.signal }), accountId);
    })) : undefined;
  let selectedRepeatRequest: Parameters<typeof readCliWorkflowChoices>[0]['request'] | undefined;
  let workflowChoices: (Awaited<ReturnType<typeof readCliWorkflowChoices>> & {
    sessionStartRules?: Awaited<ReturnType<typeof import('@/api/actionAutomations').readCliOwnActionRulesV1>>;
  }) | undefined;
  let restrictedWorkflowStepActionIds: readonly string[] | undefined;
  let runDiscussionId: string | undefined;
  let startRuns: ReturnType<typeof readWorkflowStartRunsV1>;
  let namedSessionIds: readonly string[] = [];
  let replaySourceKey: NonNullable<Parameters<typeof sealManagedControllerActionCodecV1>[0]['restrictedWorkflowBirth']>['replaySourceKey'];
  if (scopedWorkflowRequest?.success && machine?.access) {
    let choices = { request: scopedWorkflowRequest.data, savedSources: scopedWorkflowSources ?? [] };
    const refusal = restrictedWorkflow && readRestrictedWorkflowActionRefusalV1({ ...choices, machineId: machine.id, machineRole: machine.access.role });
    if (refusal) return refusal;
    try {
      const { source } = choices.request;
      const fullReplay = readWorkflowFullReplayRequestV1(source);
      if (fullGuestWorkflow || encryptedRestrictedWorkflow) namedSessionIds = readWorkflowRunNamedSessionIdsV1(choices);
      let choiceRequest: Parameters<typeof readCliWorkflowChoices>[0]['request'] = choices.request;
      let originalLaunchChoices: NonNullable<ReturnType<typeof openRunStartChoicesReceiptV1>> | undefined;
      let replay: Parameters<typeof readCliWorkflowChoices>[0]['replay'];
      const replayRunId = readWorkflowStartSourceRunIdV1(source);
      const accountMaterial = mode.mode === 'e2ee' && replayRunId ? createCliAccountScopedCryptoMaterialSnapshot(input.credentials, true) : null;
      if (mode.mode === 'e2ee' && replayRunId && !accountMaterial) return fail('requester_account_material_unavailable');
      if (replayRunId && replayRunId !== choices.request.runId) {
        const { prepareWorkflowReplayStartV1 } = await import('@happier-dev/protocol/actions/executor/workflowRunActions');
        const { createWorkflowRunStorageClient } = await import('@/daemon/workflows/workflowRunStorageClient');
        const prepared = await prepareWorkflowReplayStartV1({ runId: replayRunId, targetMachineId: machine.id, request: choices.request,
          destinationRunId: choices.request.runId, requesterAccountId: accountId,
          storage: createWorkflowRunStorageClient({ token: input.credentials.token, serverHttpBaseUrl: homeUrl }),
          readSavedSources: source => runWithServerHttpBaseUrl(homeUrl, () => {
            const artifacts = createCredentialedAccountArtifactStore(input.credentials);
            return readWorkflowRunSavedSourcesV1(source, artifactId => artifacts.read(artifactId, { signal: input.signal }), accountId);
          }),
          encryption: accountMaterial ? { witness: { mode: 'e2ee' }, material: accountMaterial } : { witness: { mode: 'plain' } },
          signal: input.signal });
        if (prepared.kind === 'existing') return { deliver: async () => await isCurrent()
          ? { ok: true, result: prepared.existing } : fail('target_unavailable', 'dispatch.currentness') };
        replay = prepared.source;
        replaySourceKey = replay?.key;
        if (restrictedWorkflow && fullReplay) {
          restrictedWorkflowStepActionIds = replay?.stepActionIds;
          runDiscussionId = replay?.discussionId;
        }
        if (fullReplay && replay) {
          namedSessionIds = replay.namedSessionIds ?? [];
          if (replay.selectedRepeat) {
            scopedWorkflowSources = [...replay.repeatSavedSources];
            choices = { ...choices, savedSources: scopedWorkflowSources };
            selectedRepeatRequest = choiceRequest = readWorkflowReplayStartRequestV1(choices.request, replay);
            const selectedRefusal = restrictedWorkflow && readRestrictedWorkflowActionRefusalV1({
              request: selectedRepeatRequest, savedSources: scopedWorkflowSources, machineId: machine.id, machineRole: machine.access.role });
            if (selectedRefusal) return selectedRefusal;
          } else if (fullGuestWorkflow && replay.replacementReview) {
            choiceRequest = { ...choiceRequest,
              source: { kind: 'inline', definition: replay.replacementReview.definition }, inputs: replay.replacementReview.inputs };
          } else if (!replay.replacementReview) {
            const contentRoot = accountMaterial?.material.contentRoot;
            const receipt = replay.startChoicesReceipt;
            const installationId = installedRead.status === 'fulfilled' ? installedRead.value?.installationId : undefined;
            originalLaunchChoices = contentRoot && receipt && input.serverIdentityId && installationId
              ? openRunStartChoicesReceiptV1(contentRoot, {
                serverIdentityId: input.serverIdentityId, accountId, installationId, runId: replayRunId,
              }, receipt) ?? []
              : [];
          }
        }
      }
      if (restrictedWorkflow && !fullReplay) restrictedWorkflowStepActionIds = readRestrictedWorkflowRunStepActionIdsV1(choices);
      if (restrictedWorkflow && !restrictedWorkflowStepActionIds) return fail('content_unavailable');
      runDiscussionId = restrictedWorkflow && foreign ? choices.request.origin?.discussion.discussionId ?? runDiscussionId : undefined;
      startRuns = restrictedWorkflow && foreign && mode.mode === 'e2ee' ? readWorkflowStartRunsV1(choices.request) : undefined;
      if (fullGuestWorkflow && namedSessionIds.length) return { ...fail('requester_account_material_unavailable'),
        error: 'Start this Workflow from the App to use its named Sessions on this computer.' };
      const launchRequest = { ...choices, request: choiceRequest };
      const plainGuest = foreign && mode.mode === 'plain';
      const carryRequesterLaunchChoices = mode.mode === 'e2ee' || restrictedWorkflow && plainGuest;
      const sessionStartRules = carryRequesterLaunchChoices ? await (async () => {
        const { readCliOwnActionRulesV1 } = await import('@/api/actionAutomations');
        return readCliOwnActionRulesV1({
          serverHttpBaseUrl: homeUrl, credentials: input.credentials, isCredentialCurrent: isCurrent, scopedWorkflow: restrictedWorkflow,
        }, SESSION_SPAWN_NEW_ACTION_ID_V1, input.signal);
      })() : [];
      if (plainGuest && !restrictedWorkflow) {
        const selections = readWorkflowRunLaunchSelectionsV1(launchRequest);
        const omissions = [
          ...(selections.some(selection => selection.profileId) ? ['saved Presets'] : []),
          ...(selections.some(selection => selection.secretReferenceOverlay) ? ['saved variables'] : []),
        ];
        if (omissions.length) return { ...fail('requester_account_material_unavailable'),
          error: `Start this Workflow on your own computer to use its ${omissions.join(' and ')}.` };
      }
      workflowChoices = { ...await readCliWorkflowChoices({ ...launchRequest, originalLaunchChoices, replay, machineId: machine.id,
        credentials: input.credentials, serverHttpBaseUrl: homeUrl, custodianAccountId: machine.access.custodian.accountId,
        accessClass: restrictedWorkflow ? 'restricted' : 'full', accountMode: mode.mode, plainGuest, carryRequesterLaunchChoices,
        isCurrent, signal: input.signal }),
        ...(sessionStartRules.length ? { sessionStartRules } : {}) };
    } catch (error) {
      input.signal?.throwIfAborted();
      return parseActionExecuteFailure(error) ?? fail('requester_account_material_unavailable', 'dispatch.workflow_choices');
    }
  }
  const startsWithoutKey = foreign || ownRestricted;
  const foreignDirectSpawn = startsWithoutKey && !scopedController && input.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && machine;
  const spawnInstallation = foreignDirectSpawn ? await readInstalledMachine(foreignDirectSpawn) : null;
  if (foreignDirectSpawn && !spawnInstallation?.accessClass) return fail('requester_account_material_unavailable');
  const restrictedSpawn = spawnInstallation?.access?.sessionStart === 'scoped' || spawnInstallation !== null && input.startsWithoutSignIn === true;
  // This place already has its Session, and such a start can't be repeated under its key. The question waits there.
  if (restrictedSpawn && input.discussionParticipantSessionId) return { ok: true, result: { type: 'pending',
    retryWithSameCreationKey: true, outcome: 'accepted', sessionId: input.discussionParticipantSessionId } };
  const encryptedRestrictedSpawn = restrictedSpawn && mode.mode === 'e2ee';
  const placeLaunch = input.reservedDiscussionParticipantLaunch;
  const sealedParticipantLaunch = placeLaunch && 'reserved' in placeLaunch ? placeLaunch : undefined;
  const readableParticipantLaunch = placeLaunch && !('reserved' in placeLaunch) ? placeLaunch : undefined;
  if (input.copiesSession && !encryptedRestrictedSpawn) return fail('target_unavailable');
  // Full grants can bring a sign-in for a Run even when ordinary Session starts are scoped.
  const detachedMachine = installedRead.status === 'fulfilled' ? installedRead.value : undefined;
  const scopedDetachedMachineAction = directMachineRunOrReview && !scopedController && detachedMachine?.access?.sessionStart === 'scoped'
    && (!foreign || detachedMachine.accessClass !== 'full' || input.startsWithoutSignIn === true);
  const scopedDetachedRun = scopedDetachedMachineAction && isScopedDetachedRunActionIdV1(input.actionId);
  const requestedParent = readRecord(input.input).sessionId;
  const directCliReviewRound = input.actionId === REVIEW_NEW_ROUND_ACTION_ID_V1 && typeof requestedParent === 'string'
    && foreign && !workflow && !scopedController && !automationCeiling && !input.scopedSessionSource
    && input.invocation?.surface === 'cli' && input.invocation.authority === 'present_user'
    && input.invocation.caller.kind === 'host' && !input.invocation.reviewedParent;
  // Reuse the installed publication this foreign delivery would read before mint.
  const attachedReview = input.actionId === REVIEW_START_ACTION_ID_V1 && typeof requestedParent === 'string'
    && foreign && !workflow && !scopedController && !input.startsWithoutSignIn && !automationCeiling
    && !input.executeOnRequester && !input.invocation?.reviewedParent && input.credentials.credentialProvenance !== 'api_token';
  const discoveryInstallation = (input.reviewEngineDiscoverySessionId || attachedReview || directCliReviewRound && mode.mode === 'plain'
    || input.actionId === REVIEW_ENGINES_LIST_ACTION_ID_V1 && !workflow)
    && input.serverIdentityId && foreign && machine?.access
    ? await readInstalledMachine(machine) : undefined;
  const requestedRestrictedAttachedReview = foreign && !workflow && !scopedController && input.target.kind === 'machine'
    && discoveryInstallation?.access?.sessionStart === 'scoped'
    && input.credentials.credentialProvenance !== 'api_token' && !input.invocation?.reviewedParent
    && requestsRestrictedAttachedReviewStartV1({ actionId: input.actionId, input: input.input,
      accessClass: discoveryInstallation.accessClass, accountEncryptionMode: mode.mode, credential: authentication.data.kind,
      authority: automationCeiling ? 'account_automation' : input.authority ?? input.invocation?.authority,
      caller: input.invocation?.caller, surface: input.invocation?.surface ?? 'cli' });
  const scopedReview = requestedRestrictedAttachedReview || scopedDetachedMachineAction && input.actionId === REVIEW_START_ACTION_ID_V1;
  const encryptedScopedRun = scopedDetachedRun && mode.mode === 'e2ee';
  const encryptedReview = (foreign || scopedReview) && mode.mode === 'e2ee' && input.actionId === REVIEW_START_ACTION_ID_V1;
  if (input.scopedSessionSource && (!encryptedRestrictedSpawn || !foreign || !input.startsWithoutSignIn
    || input.scopedSessionSource.origin.requestId !== input.requestId)) return fail('target_unavailable');
  const fullAttachedReview = attachedReview && bringsPersonSignInToFullMachineV1({ actionId: input.actionId, input: input.input,
    accessClass: discoveryInstallation?.accessClass, credential: authentication.data.kind,
    authority: input.authority ?? input.invocation?.authority, caller: input.invocation?.caller, surface: input.invocation?.surface ?? 'cli' });
  const pairedAttachedReviewStart = encryptedReview && fullAttachedReview && authentication.data.kind === 'terminal'
    && input.target.kind === 'machine' && input.invocation?.surface === 'cli'
    && input.invocation.caller.kind === 'host' && !input.invocation.reviewedParent && !input.scopedSessionSource;
  const fullGuestReview = directAccountCli && foreign && encryptedReview && !scopedReview && !workflow && !scopedController
    && readRecord(readRecord(input.input).target).kind === 'detached'
    && detachedMachine?.accessClass === 'full';
  // The other computer writes this Review into the person's Discussion, so its key goes along, and no Account key.
  const reviewRequest = foreign && !workflow ? readReviewRunRequestV1(input.actionId, input.input) : null;
  const namedFollowUp = reviewRequest?.kind === 'follow_up' && Boolean(continuedDiscussionId);
  const reviewRun = mode.mode === 'e2ee' && (reviewRequest?.kind !== 'follow_up' || namedFollowUp) ? reviewRequest : null;
  const reviewDiscussionId = reviewRun?.kind === 'start' ? reviewRun.discussionId : continuedDiscussionId;
  const requesterRunTeamCredential = foreign && input.actionId === EXECUTION_RUN_START_ACTION_ID_V1
      && !workflow && !automationCeiling && !input.startsWithoutSignIn
    ? readRequesterRunTeamCredentialSelectionV1(input.input, input.target.kind === 'session'
      ? input.target.sessionId : typeof requestedParent === 'string' ? requestedParent : undefined)
    : null;
  // Nor can it open this person's accounts, so the one a Run inside their Session uses goes along.
  const fullAttachedRun = foreign && !workflow && !scopedController && !input.startsWithoutSignIn
    && !input.invocation?.reviewedParent && input.credentials.credentialProvenance !== 'api_token'
    && isFullEncryptedGuestAttachedRunStartV1({ actionId: input.actionId, input: input.input,
      accountEncryptionMode: mode.mode, accessClass: installedRead.status === 'fulfilled' ? installedRead.value?.accessClass : undefined,
      credential: authentication.data.kind, authority: automationCeiling ? 'account_automation' : input.authority ?? input.invocation?.authority,
      caller: input.invocation?.caller, surface: input.invocation?.surface ?? 'cli' });
  const bringsAccount = fullAttachedRun || foreign && !workflow && mode.mode === 'e2ee' && input.foreignTargetOnly === 'run_content'
    && startsSessionRunOnPersonsAccountV1(input.actionId, input.input);
  const resumesRun = foreign && !workflow && input.foreignTargetOnly === 'run_content'
    && isKeptRunContinuationActionIdV1(input.actionId) && readRecord(input.input).resume === true;
  const provesScopedRunWork = foreign && mode.mode === 'e2ee'
    && (machineRunOrReviewKind !== undefined
      || !workflow && input.target.kind === 'machine' && isAttachedExecutionRunStartV1(input.actionId, input.input))
    && readOwnContentRoot(input.credentials)?.accountId === accountId;
  const plainFullReviewRound = directCliReviewRound && mode.mode === 'plain' && discoveryInstallation?.accessClass === 'full';
  const readsPlainRequester = foreign && directMachineRunOrReview && !scopedController
    && detachedMachine?.accessClass === 'full' && !input.startsWithoutSignIn
    && mode.mode === 'plain' && input.actionId === EXECUTION_RUN_START_ACTION_ID_V1;
  // An attached start can bring its work key once admitted. The key does not select the Machine route.
  const provesDirectMachineRunWork = machineRunOrReviewKind !== undefined && provesScopedRunWork;
  if (input.foreignTargetOnly === 'run_content' && !scopedDetachedMachineAction && !requestedRestrictedAttachedReview && !reviewRun && !namedFollowUp && !bringsAccount
    && !resumesRun && !requesterRunTeamCredential && !provesDirectMachineRunWork && !readsPlainRequester && !pairedAttachedReviewStart && !plainFullReviewRound) return null;
  // Writing into a Review takes this Account's own key; a paired or limited sign-in doesn't hold it.
  if ((encryptedReview || reviewRun || fullAttachedRun) && !hasResourceContentRoot(input.credentials.encryption)) return ACCOUNT_KEY_NOT_HERE;
  if (reviewRun && !reviewDiscussionId) return { ...fail('review_record_unavailable'),
    error: 'Say which Review this round continues (continuedReviewId), so its key can go to the other computer.' };
  if (encryptedRestrictedSpawn && authentication.data.kind === 'terminal'
    && !(input.scopedSessionSource && input.startsWithoutSignIn)) return createPairedTerminalSessionStartFailure();
  // That Machine never reads this person's Before rules or Action settings, so they are applied here first.
  if (restrictedSpawn && input.restrictedSpawnBeforeActionSelection === undefined) {
    if (input.runRestrictedSpawnWithBeforeActions) return { deliver: input.runRestrictedSpawnWithBeforeActions };
    // Only an encrypted start tells the Home which rules were checked.
    if (encryptedRestrictedSpawn) return fail('credential_scope_denied', 'dispatch.restricted_spawn_before_selection');
  }
  const restrictedSpawnBeforeActionSelection = encryptedRestrictedSpawn ? input.restrictedSpawnBeforeActionSelection : undefined;
  let restrictedStart: Extract<Awaited<ReturnType<typeof import('@/session/creation/restrictedSessionStart').prepareRestrictedSessionStart>>, { ok: true }> | undefined;
  let readHelperAdmission: ((sessionId: string, machineId: string) => Promise<SessionHelperAdmissionV1 | undefined>) | undefined;
  let requesterMemoryDefault: boolean | undefined;
  let sessionMessageCollect: SessionMessageCollectBirthV1 | undefined;
  // A Pool goes to the other Machine as the account it uses now; without a pick, the person's default for the Agent goes.
  let startConnectedServices = sessionInput?.success ? sessionInput.data.connectedServices : undefined;
  if (restrictedSpawn && sessionInput?.success) {
    try {
      const readCrewLeadMemory = foreign ? input.readCrewLeadMemory : undefined;
      const { prepareRestrictedSessionStart } = await import('@/session/creation/restrictedSessionStart');
      const prepared = await phase('restricted_session_start', () => prepareRestrictedSessionStart({ credentials: input.credentials,
        serverHttpBaseUrl: homeUrl, serverIdentityId: input.serverIdentityId!, machineId: receiverMachineId,
        custodianAccountId: spawnInstallation?.access?.custodian.accountId, spawnInput: sessionInput.data,
        ...(readCrewLeadMemory ? { readCrewLeadMemory: () => readCrewLeadMemory(input.signal) } : {}),
        admittedPreset: input.invocation?.admittedPresetSecretBindingsV1, isCurrent,
        toolServersServerId: input.serverIdentityId, resolvedSessionAgent: input.resolvedSessionAgent,
        bringsSignIn: encryptedRestrictedSpawn && foreign && spawnInstallation?.accessClass === 'full' && !input.startsWithoutSignIn,
        ...(input.signal ? { signal: input.signal } : {}) }));
      if (!prepared.ok) return prepared;
      const invocation = input.invocation;
      const defaults = invocation?.sessionCreationDefaults;
      if (encryptedRestrictedSpawn && foreign && invocation && defaults) {
        const agent = sessionInput.data.agentTarget?.identity;
        const fresh = !input.copiesSession && readSessionSpawnConfigurationSource(sessionInput.data) === 'defaults';
        const { nearerSettings: _requesterNearerSettings, ...transportDefaults } = defaults;
        const candidates = defaults.multiProviderPool ? readMultiProviderPoolAgentIdentitiesV1(defaults.multiProviderPool) : agent ? [agent] : [];
        const copiedSettings = input.copiesSession?.agentAccountSettings;
        const admitted = copiedSettings ? { [buildQualifiedPluginContributionKey(copiedSettings.agent)]: copiedSettings }
          : fresh ? defaults.agentAccountSettingsByAgentTargetKey
            ?? Object.fromEntries((await Promise.all(candidates.map(async candidate => {
              const decision = await input.prepareAgentAccountSettings?.(candidate);
              return decision ? [[buildQualifiedPluginContributionKey(candidate), decision] satisfies [string, AdmittedAgentAccountSettingsV1]] : [];
            }))).flat()) : undefined;
        input = { ...input, invocation: { ...invocation, sessionCreationDefaults: { ...transportDefaults,
          context: projectBorrowedAgentAccountSettingsContext(defaults.context),
          ...(admitted ? { agentAccountSettingsByAgentTargetKey: admitted } : {}),
        } } };
      }
      restrictedStart = input.copiesSession?.recap
        ? { ...prepared, startValues: { ...prepared.startValues, recap: input.copiesSession.recap } }
        : prepared;
      const { crewBirthMemory } = prepared;
      if (crewBirthMemory) {
        restrictedStart = { ...restrictedStart, startValues: { ...restrictedStart.startValues, crewLeadMemoryEnabled: crewBirthMemory.memoryEnabled } };
      }
      const agentStartWorkDepth = input.scopedSessionSource?.agentStartWorkDepth;
      if (agentStartWorkDepth !== undefined) {
        restrictedStart = { ...restrictedStart, startValues: { ...restrictedStart.startValues, agentStartWorkDepth } };
      }
      const readsMemoryDefault = !crewBirthMemory && sessionInput.data.memoryEnabled === undefined;
      const captured = input.copiesSession ? undefined : sessionCreationDefaults;
      const admitsCapacity = !input.copiesSession && !pendingSessionResume && !sessionInput.data.sourceContext && !sessionInput.data.manager
        && readRetainedProviderSessionIdV1(sessionInput.data.configuration?.providerSessionResume) === undefined;
      const admitted = input.copiesSession ? undefined : input.invocation?.admittedSessionBirthSettings ?? captured;
      const snapshot = readsMemoryDefault || foreign || admitted?.sessionMessageCollect === undefined || admitted?.quietReport === undefined
        ? await prepared.readRequesterAccountSettingsSnapshot() : undefined;
      const { agentTarget: leader, directory, approvalProfileId, permissionMode = 'default' } = sessionInput.data;
      if (encryptedRestrictedSpawn && foreign && snapshot && authentication.data.kind === 'account'
        && invocation?.surface === 'cli' && invocation.authority === 'present_user' && invocation.caller.kind === 'host'
        && !input.copiesSession && !pendingSessionResume && !sessionInput.data.sourceContext
        && readRetainedProviderSessionIdV1(sessionInput.data.configuration?.providerSessionResume) === undefined
        && directory?.kind === 'path' && leader
        && supportsMachineOperationProtocolCapabilityV1(spawnInstallation?.operationProtocolCapabilities, 'sessionHelperAccountLoans')) {
        readHelperAdmission = async (sessionId, machineId) => {
          try {
            const [{ fetchServerFeaturesSnapshot }, { readServerEnabledBit }] = await Promise.all([
              import('@/features/serverFeaturesClient'), import('@happier-dev/protocol/features/serverEnabledBit'),
            ]);
            const features = await fetchServerFeaturesSnapshot({ serverUrl: homeUrl, signal: input.signal });
            if (features.status !== 'ready' || readServerEnabledBit(features.features, 'machines.sessionHelperAccountLoans') !== true) return undefined;
            const { evaluateRestrictedSessionHelpersV1 } = await import('@happier-dev/protocol/sessions/creation/evaluateRestrictedSessionHelpersV1');
            const admitted = await evaluateRestrictedSessionHelpersV1({
              settings: snapshot.settings, machineId, sessionId, directory: directory.path, leader, permissionMode,
              starterDepth: agentStartWorkDepth ?? 0, approvalProfileId,
              readApprovalProfile: async id => {
                const { readInvocationApprovalProfile } = await import('@/settings/actionsSettingsProvider');
                return await readInvocationApprovalProfile(await prepared.requesterAgentReads.readOperation(), id, input.signal);
              },
              readTargets: async () => [leader],
            });
            return admitted?.sessionHelperAdmissionV1;
          } catch {
            input.signal?.throwIfAborted();
            return undefined;
          }
        };
      }
      const preset = prepared.startValues?.launchProfile;
      const decisions = resolveSessionBirthSettingsV1({
        ...captured?.context,
        memberDefaults: snapshot?.rawSettings === undefined ? captured?.context.memberDefaults : {
          settings: projectStoredAccountLeveledSettingsV1(snapshot.rawSettings),
        },
        nearer: [
          { source: 'preset', settings: !input.copiesSession && preset && 'settings' in preset ? preset.settings : undefined },
          { source: 'request', settings: sessionInput.data.startSettings },
        ],
      }, { ...admitted, ...(admitsCapacity ? {} : { workCapacity: null }) }, { record: { admitted: admitted?.startSettingsApplied } });
      sessionMessageCollect = projectSessionMessageCollectBirthV1(decisions.sessionMessageCollect);
      restrictedStart = { ...restrictedStart, startValues: { ...restrictedStart.startValues, sessionStartSettings: {
        quietReport: decisions.quietReport, sessionMessageCollect: decisions.sessionMessageCollect, startSettingsApplied: decisions.startSettingsApplied ?? {},
      } } };
      if (readsMemoryDefault || foreign) {
        const settings = snapshot?.settings;
        if (readsMemoryDefault) {
          const memorySetting = sessionInput.data.identity?.bot?.kind === 'bot' ? 'memoryUseInNewBots' : 'memoryUseInNewSessions';
          requesterMemoryDefault = settings?.[memorySetting];
        }
        if (foreign) {
          restrictedStart = { ...restrictedStart, startValues: { ...restrictedStart.startValues,
            automaticUsageLimitWait: projectStoredAccountAutomaticUsageLimitWaitV1(snapshot?.rawSettings),
            ...((encryptedRestrictedSpawn || mode.mode === 'plain') && settings
              ? { codingPromptBehaviorV1: settings.codingPromptBehaviorV1 } : {}),
          } };
        }
      }
      // That Machine can't open this Account. An encrypted start seals its Roles further below.
      if (!encryptedRestrictedSpawn && sessionInput.data.roleId) {
        restrictedStart = { ...restrictedStart, startValues: { ...restrictedStart.startValues, roles: await prepared.readRequesterRoles(sessionInput.data.roleId) } };
      }
      if (!encryptedRestrictedSpawn && readableParticipantLaunch && sessionInput.data.discussionParticipant) {
        restrictedStart = { ...restrictedStart, startValues: { ...restrictedStart.startValues, discussionParticipantLaunch: readableParticipantLaunch } };
      }
      startConnectedServices = prepared.connectedServices ?? startConnectedServices;
    } catch (error) {
      input.signal?.throwIfAborted();
      return parseActionExecuteFailure(error) ?? fail('requester_account_material_unavailable', 'dispatch.restricted_session_start');
    }
    if (!await isCurrent()) return fail('requester_account_material_unavailable');
  }
  const crewBirthMemory = restrictedStart?.crewBirthMemory;
  const stepReplay = workflow?.context.approvedActionReplay;
  const answeredStepArtifactId = workflowCaller?.kind === 'workflowRun' && stepReplay?.artifactId
    && stepReplay.origin?.surface === 'agent' && stepReplay.origin.accountId === accountId
    && stepReplay.origin.caller.kind === 'workflowRun' && stepReplay.origin.caller.runId === workflowCaller.runId
    ? stepReplay.artifactId : undefined;
  const runActionOrigin = workflow && workflowCaller?.kind === 'workflowRun'
    ? { runId: workflowCaller.runId, requestId: input.requestId,
      ...(isDeploymentBackupEvidenceActionIdV1(input.actionId) && answeredStepArtifactId
        ? { stepApprovalArtifactId: answeredStepArtifactId } : {}),
      ...(workflowCaller.authorization.reviewedChild ? { reviewedChild: workflowCaller.authorization.reviewedChild } : {}) }
    : undefined;
  const actionId = ExternalActionActionIdV1Schema.parse(input.actionId);
  let workflowRecipient: Readonly<{
    installed: NonNullable<Awaited<ReturnType<typeof readInstalledPublication>>>;
    custodianAccountId: string;
  }> | undefined;
  if (workflow && runActionOrigin
    && ((isDeploymentActionIdV1(actionId) || actionId === VERIFY_SAVED_SECRET_SOURCE_ACTION_ID_V1)
      && doesExternalActionConsumeRequesterAccountContentV1({ actionId, input: input.input, target: input.target })
      || actionId === 'machines.setup.apply' && MachineSetupApplyInputV1Schema.safeParse(input.input).success
      // Somebody else's computer runs Plan only with this person's own context sealed for it, as by hand. A token's plain Plan brings none.
      || actionId === MACHINE_SETUP_PLAN_ACTION_ID_V1
        && (mode.mode === 'e2ee' || !workflowBinding || 'authentication' in workflowBinding))) {
    // Leaf delivery needs this exact installation before selecting its envelope framing.
    if (workflowBinding && !('authentication' in workflowBinding)) return fail('admission_unavailable', 'dispatch.workflow_authentication');
    if (publisherAccountId !== accountId) return fail('requester_credential_disclosure_required');
    if (input.target.kind !== 'machine') return fail('admission_unavailable', 'dispatch.workflow_target');
    const installed = await readInstalledPublication(input.target.machineId);
    if (!installed?.installationMlDsa65PublicKey || installed.access?.accessState !== 'ready'
      || !await isCurrent()) return fail('admission_unavailable', 'dispatch.workflow_installation');
    if (actionId !== MACHINE_SETUP_PLAN_ACTION_ID_V1 || installed.access.custodian.accountId !== accountId) {
      workflowRecipient = { installed, custodianAccountId: installed.access.custodian.accountId };
    }
  }
  // Somebody else's computer can't read this person's Run or ask them. Their own computer has decided this exact Apply before
  // it leaves, so the signed request names it as decided. What the person may do there, that computer still checks.
  // The person's yes to this step's own question decides it for their own computer too, which would otherwise ask again.
  const workflowActionOrigin = runActionOrigin && !runActionOrigin.reviewedChild && actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1
    && workflowRecipient && (workflowRecipient.custodianAccountId !== accountId || answeredStepArtifactId)
    ? { ...runActionOrigin, reviewedChild: { actionId, role: actionId,
      inputDigest: computeActionInputApprovalDigestV1(actionId, input.input) } } : runActionOrigin;
  const savedProviderDescribe = savedProviderDescribeTargetV1({ actionId, target: input.target, input: input.input });
  const reviewDiscovery = projectRestrictedReviewEngineDiscoveryV1({ actionId, input: input.input, target: input.target,
    sessionId: input.reviewEngineDiscoverySessionId, foreign, accessClass: discoveryInstallation?.accessClass });
  if (reviewDiscovery) input = { ...input, ...reviewDiscovery, executeOnRequester: undefined };
  const controllerMaterial = (telemetryRead || encryptedRestrictedSpawn || encryptedReview || encryptedScopedRun || reviewDiscovery || foreign
    && !(scopedDetachedRun && mode.mode === 'plain') && isManagedControllerCodecActionV1({ actionId: input.actionId, managedAdmission })
    || workflowActionOrigin && isReviewedMachineSetupCodecV1({ actionId: input.actionId, workflowActionOrigin }))
    ? { type: 'dataKey' as const, machineKey: randomBytes(32) } : undefined;
  let actionCrypto: Readonly<{ material: ExternalActionEncryptionMaterialV2; writePolicy: AdmittedAccountWritePolicy | 'invocation' }> | undefined;
  const restrictedReadCandidate = !foreign && installedRead.status === 'fulfilled'
    && installedRead.value?.accessClass === 'restricted' && isDeploymentReadOnlyCarrierAdmissionV1(deploymentReadCarrier);
  const plainDeploymentRead = mode.mode === 'plain' && (restrictedReadCandidate || foreign
    && (isDeploymentReadOnlyCarrierAdmissionV1(deploymentReadCarrier)
      || isDeploymentDatabaseStatementWriteAdmissionV1(deploymentReadCarrier)));
  let transportMaterial: ExternalActionInvocationMaterialV2 | undefined = plainDeploymentRead
    ? { type: 'dataKey', machineKey: randomBytes(32) } : undefined;
  let material: ExternalActionEncryptionMaterialV2 | undefined = controllerMaterial ?? transportMaterial;
  let requesterStorage: Awaited<ReturnType<typeof readAccountStorage>> | undefined;
  let currentness: AccountEncryptionCurrentnessResponse | undefined;
  // Most calls already read currentness for their seal; the rest read these public Account facts once.
  const readCurrentness = async () => currentness ??= await fetchAccountEncryptionCurrentness({
    token: input.credentials.token, credentials: input.credentials, serverBaseUrl: homeUrl, signal: input.signal,
    authorizationHeaders: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...headers },
  });
  const readOwnSignInPin = async (machineId: string, installed: InstalledMachine | null) => {
    if (mode.mode !== 'e2ee') return undefined;
    const pin = await readOwnSignInExecutorKeyPin({ credentials: input.credentials, homeId: input.serverIdentityId!, readCurrentness,
      readMachine: async () => installed ?? await readInstalledPublication(machineId) });
    return pin === undefined && installed ? await readOwnInstalledExecutorKeyPin(installed, input.credentials, mode.mode) : pin;
  };
  if (material) actionCrypto = { material, writePolicy: 'invocation' };
  if (mode.mode === 'e2ee') {
    if (!input.serverIdentityId) return homeIdentityUnavailable('dispatch.home_identity');
    if (workflowBinding && accountId !== publisherAccountId) return fail('content_unavailable');
    if (!controllerMaterial) {
      try {
        if (workflowPlacement?.kind === 'bound' && workflowPlacement.retainedRoot) {
          const retained = resolveCliAccountScopedCryptoMaterial(input.credentials);
          if (!retained) return fail('content_unavailable');
          material = projectExternalActionAccountMaterialV2(retained);
        } else {
          const account = await phase('account_write_currentness', () => readAccountStorage(
            encryptedRestrictedWorkflow || fullGuestWorkflow ? { includeContentRoot: true } : undefined,
          ));
          currentness = account.currentness;
          if (account.mode !== 'e2ee' || !await isCurrent()) return fail('content_unavailable');
          const recipientTransport = prepareRecipientSealedExternalActionTransportV2({
            foreignCustodian: workflowRecipient ? workflowRecipient.custodianAccountId !== accountId : foreign || restrictedReadCandidate || encryptedRestrictedWorkflow,
            accountEncryptionMode: 'e2ee',
          }, randomBytes);
          transportMaterial = recipientTransport?.material;
          if (recipientTransport) requesterStorage = account;
          material = transportMaterial ?? projectExternalActionAccountMaterialV2(account.material);
          actionCrypto = recipientTransport ?? { material, writePolicy: account.admittedWritePolicy };
        }
      } catch (error) {
        input.signal?.throwIfAborted();
        return parseActionExecuteFailure(error)
          ?? parseActionExecuteFailure(error instanceof Error ? error.cause : undefined)
          ?? unavailableAccountRead(error) ?? fail('content_unavailable');
      }
    }
  }
  const readLocalProviderDescribe = savedProviderDescribe && !input.invocation?.requesterPolicy;
  // Another person's Machine can't open this Account's encrypted Ask: like the App, send that one Ask's key along.
  let approvedAsk: CarriedAskV1['approvedAsk'];
  let approvedAction: CarriedAskV1['approvedAction'];
  if (transportMaterial && foreign && actionId === APPROVAL_REQUEST_DECIDE_ACTION_ID_V1) {
    const decide = readRecord(input.input);
    const { artifactId, decision } = decide ?? {};
    if (typeof artifactId !== 'string' || typeof decision !== 'string') return fail('invalid_parameters');
    try {
      const opened = await phase('carried_ask', () => runWithServerHttpBaseUrl(homeUrl, () =>
        createCredentialedAccountArtifactStore(input.credentials).openCarriedAsk(artifactId, { signal: input.signal })));
      const carried = opened && projectCarriedAskV1({ accountId, artifactId, decision, opened });
      if (carried) {
        input = { ...input, input: { ...decide, openedAsk: carried.openedAsk } };
        approvedAsk = carried.approvedAsk;
        approvedAction = carried.approvedAction;
      }
    } catch (error) {
      input.signal?.throwIfAborted();
      return parseActionExecuteFailure(error) ?? fail('approval_context_unavailable', 'dispatch.carried_ask');
    }
  }
  let requesterSettingsSnapshot: Awaited<ReturnType<typeof import('@/settings/accountSettings/bootstrapAccountSettingsContext').bootstrapAccountSettingsContext>> | undefined;
  const readRequesterSettingsSnapshot = async () => {
    const { bootstrapAccountSettingsContext } = await import('@/settings/accountSettings/bootstrapAccountSettingsContext');
    return requesterSettingsSnapshot ??= await phase('requester_policy', () => runWithServerHttpBaseUrl(homeUrl, () =>
      bootstrapAccountSettingsContext({ credentials: input.credentials, refresh: 'force', publication: 'invocation',
        mode: 'blocking', allowCacheFallback: false, expectedAccountEncryptionMode: mode.mode,
        honorAccountSettingsModeEnv: false, ...(input.signal ? { signal: input.signal } : {}) })));
  };
  // Captures this person's own Action settings for the receiving Machine to decide by.
  const projectRequesterPolicy = async (
    invocation: ExternalActionRequesterInvocationV1 | undefined, sendsChoices = transportMaterial !== undefined,
  ): Promise<ActionExecuteFailure | ExternalActionRequesterInvocationV1> => {
    try {
      const snapshot = await readRequesterSettingsSnapshot();
      if (snapshot.source !== 'network') return fail('requester_account_material_unavailable');
      const runs = approvedAction ?? { actionId, input: input.input };
      const target = input.target;
      const projectRowsScope = transportMaterial && foreign && target.kind === 'machine'
        ? readProjectRequestRowsScopeV1(runs.actionId, runs.input, target.machineId) : undefined;
      const projectRows = projectRowsScope && target.kind === 'machine'
        ? await (await import('@/workspaces/activation/projectRequestDevice')).readProjectRequestRowsOnDevice({ credentials: input.credentials,
          serverId: input.serverIdentityId!, serverHttpBaseUrl: homeUrl, machineId: target.machineId, ...(input.signal ? { signal: input.signal } : {}) },
          { ...runs, workspaceRefId: target.project?.workspaceRefId, agreedWorkflowFiles: input.agreedWorkflowFiles }, projectRowsScope.kind === 'checkouts' ? projectRowsScope.workspaceIds : undefined) : undefined;
      if (!await isCurrent()) return fail('requester_account_material_unavailable');
      const projected = projectExternalActionRequesterInvocationV1({ actionId,
        account: { accountId, serverId: input.serverIdentityId! }, target: input.target, authentication: authentication.data,
        context: input.installedWorkflow?.context ?? {
          actionCaller: invocation?.caller ?? { kind: 'host' },
          surface: invocation?.surface ?? 'cli',
          authority: invocation?.authority ?? (scopedDetachedMachineAction && automationCeiling
            || pendingSessionResume && !opensAsPerson && (kind !== 'account' || input.authority !== 'present_user')
            ? 'account_automation' : 'present_user'),
        },
        requesterPolicy: { requestId: input.requestId, input: input.input,
          settings: snapshot.settings.actionsSettingsV1, settingsVersion: snapshot.settingsVersion,
          settingsWithheld: sendsChoices, ...(projectRows ? { projectRows } : {}), invocation, ...(approvedAsk ? { approvedAsk } : {}) },
      });
      if (!projected) return fail('admission_unavailable', 'dispatch.requester_policy');
      return projected;
    } catch (error) {
      input.signal?.throwIfAborted();
      return parseActionExecuteFailure(error) ?? fail('requester_account_material_unavailable', 'dispatch.requester_policy');
    }
  };
  // The Agent of a start on somebody else's computer follows this person's Off and Ask choices, so they go along.
  const startBringsChoices = encryptedRestrictedSpawn && foreign;
  if ((transportMaterial && !plainDeploymentRead || encryptedReview || encryptedScopedRun || startBringsChoices)
    && !input.invocation?.requesterPolicy) {
    const invocation = await projectRequesterPolicy(input.invocation, transportMaterial !== undefined || scopedDetachedMachineAction || startBringsChoices);
    if ('ok' in invocation) return invocation;
    input = { ...input, invocation };
  }
  const savedDescribeMaterial = transportMaterial;
  const sealSavedDescribe = savedProviderDescribe && savedDescribeMaterial ? async (
    authorization: ExternalActionExecutionAuthorizationV1,
    recipient: InstallationRecipientV1,
    invocation: ExternalActionRequesterInvocationV1 | undefined,
    signal: AbortSignal | undefined,
  ): Promise<ActionExecuteFailure | ExternalActionExecutionAuthorizationV1> => {
    const refusal = readRestrictedRequesterAccountRefusalV1(authorization.binding, 'account_credentials');
    if (refusal) return refusal;
    if (!invocation?.requesterPolicy) return fail('requester_account_material_unavailable');
    if (readLocalProviderDescribe) {
      const storage = requesterStorage;
      if (!storage) return fail('requester_account_material_unavailable');
      try {
        signal?.throwIfAborted();
        const { readCliProviderConnectionsCatalogForInvocation } = await import('@/providers/settings/catalogStore');
        const catalog = await phase('requester_provider_catalog', () => readCliProviderConnectionsCatalogForInvocation({
          credentials: input.credentials, serverHttpBaseUrl: homeUrl, authorizationHeaders: headers, storage, signal,
        }));
        signal?.throwIfAborted();
        if (!await isCurrent()) return fail('requester_account_material_unavailable');
        if (catalog.status !== 'ready') return { ...fail('provider_catalog_unavailable', 'dispatch.requester_provider_catalog'),
          details: { status: catalog.status, ...(catalog.status === 'unavailable' ? { reason: catalog.reason } : {}) } };
        invocation = attachSavedProviderDescribeV1(invocation, catalog.catalog, savedProviderDescribe);
      } catch (error) {
        signal?.throwIfAborted();
        return parseActionExecuteFailure(error) ?? fail('requester_account_material_unavailable', 'dispatch.requester_provider_catalog');
      }
    }
    return sealManagedControllerActionCodecV1({ authorization, material: savedDescribeMaterial, invocation,
      accountProofKeys: resolveAccountProofKeys(input.credentials),
      ...recipient, randomBytes });
  } : undefined;
  const requestId = input.requestId;
  const binding = (mode.mode === 'e2ee' || telemetryRead || plainDeploymentRead || reviewDiscovery) && material ? { serverIdentityId: input.serverIdentityId!, accountId,
    ...(usageToken ? { credentialId: usageToken.credentialId }
      : workflowBinding && !('authentication' in workflowBinding) ? { credentialId: workflowBinding.credentialId }
        : { authentication: { kind: authentication.data.kind, tokenEpoch: authentication.data.tokenEpoch } }),
    actionId, requestId, target: input.target } satisfies ExternalActionEncryptionBindingV2 : undefined;
  const idempotencyKey = projectExternalActionRunNowIdempotencyKeyV1(actionId, input.input);
  const workflowPreparation = workflowPlacement?.kind === 'bound' ? workflowPlacement.workflowPreparation : undefined;
  let runManagedDefaults: Awaited<ReturnType<typeof import('@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1').loadScopedRunManagedDefaultsV1>> | undefined;
  if (scopedDetachedRun && actionId === EXECUTION_RUN_START_ACTION_ID_V1) {
    const { loadScopedRunManagedDefaultsV1, SCOPED_RUN_DEFAULTS_UNAVAILABLE } =
      await import('@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1');
    try {
      const [{ readBackgroundRunAgentTargetV1 }, { createCliManagedSessionDefaultsContextLoader },
        { bootstrapAccountSettingsContext }, { readSessionSpawnMemberDefaults }, { tryNormalizeActionsSettingsV1 },
        { resolveExecutionRunRuntimeBackendId }] = await Promise.all([
        import('@happier-dev/protocol/execution/runs/runPrimitives'), import('@/session/creation/cliManagedSessionDefaultsContext'),
        import('@/settings/accountSettings/bootstrapAccountSettingsContext'), import('@/session/creation/readSessionSpawnMemberDefaults'),
        import('@happier-dev/protocol/actions/actionSettings'), import('@/agent/runtime/bridges/executionRun/backendTargets'),
      ]);
      const agent = readBackgroundRunAgentTargetV1(input.input);
      const machineId = receiverMachineId;
      const serverId = input.serverIdentityId;
      if (!agent || !machineId || !serverId) return SCOPED_RUN_DEFAULTS_UNAVAILABLE;
      const snapshot = await runWithServerHttpBaseUrl(homeUrl, () => bootstrapAccountSettingsContext({
        credentials: input.credentials, refresh: 'force', publication: 'invocation', mode: 'blocking',
        allowCacheFallback: false, expectedAccountEncryptionMode: mode.mode, honorAccountSettingsModeEnv: false, signal: input.signal,
      }));
      if (snapshot.source !== 'network') return SCOPED_RUN_DEFAULTS_UNAVAILABLE;
      const { connectedServicesByAgentTargetKey: _services, ...memberDefaults } = readSessionSpawnMemberDefaults(agent.target, {
        agentId: resolveExecutionRunRuntimeBackendId(agent.target), accountSettings: snapshot.settings, rawAccountSettings: snapshot.rawSettings,
      });
      runManagedDefaults = await loadScopedRunManagedDefaultsV1({
        projectContext: readRecord(input.input).projectContext, memberDefaults,
        creationMachineApprovalProfileId: tryNormalizeActionsSettingsV1(snapshot.settings.actionsSettingsV1)?.machineApprovalProfiles?.[machineId],
      }, createCliManagedSessionDefaultsContextLoader({ credentials: input.credentials, serverId, serverHttpBaseUrl: homeUrl, signal: input.signal }));
      if (!await isCurrent()) return SCOPED_RUN_DEFAULTS_UNAVAILABLE;
    } catch (error) {
      input.signal?.throwIfAborted();
      return parseActionExecuteFailure(error) ?? SCOPED_RUN_DEFAULTS_UNAVAILABLE;
    }
  }
  let borrowedRunModel: Awaited<ReturnType<typeof import('@/daemon/connectedServices/sessionGrants/lendConnectedAccounts').prepareCliBorrowedBackgroundRunModel>> | undefined;
  if ((foreign || scopedDetachedRun) && !workflow && machineRunOrReviewKind === 'detached' && !scopedController
    && !input.executeOnRequester && !requesterRunTeamCredential && !automationCeiling
    && input.credentials.credentialProvenance !== 'api_token' && receiverMachineId && actionId === EXECUTION_RUN_START_ACTION_ID_V1) {
    try {
      const { prepareCliBorrowedBackgroundRunModel } = await import('@/daemon/connectedServices/sessionGrants/lendConnectedAccounts');
      borrowedRunModel = await phase('borrowed_run_model', () => prepareCliBorrowedBackgroundRunModel({ credentials: input.credentials,
        accountMode: mode.mode, serverHttpBaseUrl: homeUrl, isCurrent, signal: input.signal }, input.input, receiverMachineId));
    } catch (error) {
      return projectRequesterSealFailure(error, input.signal);
    }
  }
  let startInput = borrowedRunModel?.input ?? input.input;
  if (plainFullReviewRound && continuedDiscussionId) {
    startInput = { ...readRecord(startInput), continuedReviewId: continuedDiscussionId };
  }
  let borrowedReviewModel: typeof borrowedRunModel;
  if ((fullGuestReview || fullAttachedReview || scopedReview) && receiverMachineId && !input.executeOnRequester && !automationCeiling
    && input.credentials.credentialProvenance !== 'api_token') {
    try {
      const [{ prepareBorrowedInitialReviewModelV1 }, { prepareCliBorrowedBackgroundRunModel }] = await Promise.all([
        import('@happier-dev/protocol/actions/executor/review/engineRunSelection'),
        import('@/daemon/connectedServices/sessionGrants/lendConnectedAccounts'),
      ]);
      const review = await prepareBorrowedInitialReviewModelV1(input.input, {
        allowAttached: fullAttachedReview,
        selectBorrowedModel: async selection => {
          const pickedModel = readRecord(selection.modelSelection);
          if (fullAttachedReview && (selection.teamCredentialModel || pickedModel.providerConnectionId || pickedModel.source === 'team_resource')) {
            return { defaultsByAgentTargetKey: {} };
          }
          borrowedReviewModel = await prepareCliBorrowedBackgroundRunModel({ credentials: input.credentials,
            accountMode: mode.mode, serverHttpBaseUrl: homeUrl, isCurrent, signal: input.signal }, selection, receiverMachineId);
          return borrowedReviewModel;
        },
      });
      startInput = review.input ?? startInput;
    } catch (error) {
      return projectRequesterSealFailure(error, input.signal);
    }
  }
  const round = reviewRun?.kind === 'new_round' ? ReviewNewRoundInputV1Schema.safeParse(input.input) : undefined;
  const detachedReviewRound = round?.success && 'target' in round.data && round.data.target.kind === 'detached' ? round.data : undefined;
  let roundStart: { contentRoot: Uint8Array; selection: NonNullable<ReturnType<typeof readReviewRoundStartSelectionV1>> } | undefined;
  if (detachedReviewRound && !workflow && machineRunOrReviewKind === 'detached' && detachedMachine?.accessClass === 'full'
    && receiverMachineId && input.serverIdentityId && accountId && !scopedController
    && !input.executeOnRequester && !automationCeiling && !input.managedContinuation && !input.scopedSessionSource
    && !input.invocation?.reviewedParent && input.credentials.credentialProvenance !== 'api_token') {
    try {
      const account = await phase('account_write_currentness', () => readAccountStorage({ includeContentRoot: true }));
      if (account.mode !== 'e2ee' || !('contentRoot' in account.material) || !account.material.contentRoot) {
        return fail('requester_account_material_unavailable');
      }
      const contentRoot = account.material.contentRoot;
      const selected = readReviewRoundStartSelectionV1(contentRoot, {
        serverIdentityId: input.serverIdentityId, accountId, installationId: detachedMachine.installationId, runId: detachedReviewRound.runId,
      }, input.reviewNewRoundChoicesReceipt, detachedReviewRound.reviewer);
      if (!selected) return { ...fail('requester_agent_credential_isolation_unavailable'),
        error: 'Choose your own Agent sign-in to start this Review.' };
      const { prepareCliBorrowedBackgroundRunModel } = await import('@/daemon/connectedServices/sessionGrants/lendConnectedAccounts');
      const prepared = await prepareBorrowedReviewRoundModelV1(selected, async selection => {
        borrowedReviewModel = await prepareCliBorrowedBackgroundRunModel({ credentials: input.credentials,
          accountMode: account.mode, serverHttpBaseUrl: homeUrl, isCurrent, signal: input.signal }, selection, receiverMachineId);
        return borrowedReviewModel;
      });
      if (prepared.requestReviewer) startInput = { ...readRecord(startInput), reviewer: prepared.requestReviewer };
      roundStart = { contentRoot, selection: prepared.selection };
    } catch (error) {
      return projectRequesterSealFailure(error, input.signal);
    }
  }
  // Nor does the other computer read what somebody lent this person, so the shared model they chose goes along, opened here.
  const requesterRunTeamModel = foreign && mode.mode === 'e2ee' && !workflow && machineRunOrReviewKind === 'detached'
    && detachedMachine?.accessClass === 'full' && receiverMachineId && !scopedController && !input.executeOnRequester
    && !automationCeiling && !input.startsWithoutSignIn && !input.managedContinuation && !input.scopedSessionSource
    && !input.invocation?.reviewedParent && input.credentials.credentialProvenance !== 'api_token'
    ? (await import('@happier-dev/protocol/actions/executor/review/engineRunSelection'))
      .readDetachedStartDirectTeamModelV1(actionId, startInput, roundStart?.selection.input)
    : undefined;
  let plainDetachedNeedsRecipient = false;
  let plainDetachedProviderSignIns: Awaited<ReturnType<typeof import('@/daemon/connectedServices/sessionGrants/lendConnectedAccounts').readPlainDetachedStartProviderSignIns>>;
  const scopedStartInstallation = requestedRestrictedAttachedReview ? discoveryInstallation : detachedMachine;
  if (mode.mode === 'plain' && receiverMachineId && scopedStartInstallation
    && (scopedReview || scopedDetachedRun && actionId === EXECUTION_RUN_START_ACTION_ID_V1)) {
    try {
      const { readPlainDetachedStartProviderSignIns } = await import('@/daemon/connectedServices/sessionGrants/lendConnectedAccounts');
      const { readDirectStartSignInSelectionV1 } = await import('@happier-dev/protocol/actions/executor/review/engineRunSelection');
      const selected = readDirectStartSignInSelectionV1(actionId, startInput, { allowAttached: requestedRestrictedAttachedReview });
      plainDetachedNeedsRecipient = foreign && selected.needsConnectedAccount;
      if (!plainDetachedNeedsRecipient) {
        plainDetachedProviderSignIns = await readPlainDetachedStartProviderSignIns({ credentials: input.credentials,
          accountMode: mode.mode, serverHttpBaseUrl: homeUrl, custodianAccountId: scopedStartInstallation.access?.custodian.accountId,
          isCurrent, signal: input.signal }, selected, receiverMachineId);
      }
      if (!await isCurrent()) return fail('requester_account_material_unavailable');
    } catch (error) {
      input.signal?.throwIfAborted();
      return parseActionExecuteFailure(error) ?? fail('requester_account_material_unavailable', 'dispatch.requester_provider_catalog');
    }
  }
  const plainGuestBackgroundStart = mode.mode === 'plain' && foreign
    && (restrictedWorkflow || scopedReview || scopedDetachedRun && actionId === EXECUTION_RUN_START_ACTION_ID_V1);
  let originalEnvelope = workflowPlacement?.kind === 'bound' ? workflowPlacement.retainedRoot?.envelope : undefined;
  if (!originalEnvelope) {
    // Requester execution keeps private input locally. Project the admission input
    // to JSON before either envelope codec so native optional fields can be absent.
    const requestedInput = projectNativeJsonValueForTransport(input.executeOnRequester?.input ?? startInput);
    // The Session's key and grants are published on the Machine's accepted receipt, so a scoped start always asks for it.
    const envelopeInput = restrictedStart
      ? projectNativeJsonValueForTransport({ ...readRecord(requestedInput), observeSessionCommit: true,
        ...(!encryptedRestrictedSpawn && crewBirthMemory?.promptStack !== undefined ? { promptStack: crewBirthMemory.promptStack } : {}),
        ...(!encryptedRestrictedSpawn && requesterMemoryDefault !== undefined ? { memoryEnabled: requesterMemoryDefault } : {}),
        ...(restrictedStart.secretReferenceOverlay ? { secretReferenceOverlay: restrictedStart.secretReferenceOverlay } : {}),
        ...(restrictedStart.connectedServices ? { connectedServices: restrictedStart.connectedServices } : {}),
        ...(restrictedStart.modelSelection ? { modelSelection: restrictedStart.modelSelection } : {}) })
      : requestedInput;
    const sessionSpawnFirstInputCreationTag = actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
      && !workflow && !pendingSessionResume && !sessionPresetAcquisition && !automationCeiling
      ? projectPresentSessionSpawnFirstInputCreationTagV1(envelopeInput, requestId) : undefined;
    const invocationContent = input.invocation && actionCrypto && actionCrypto.writePolicy !== 'invocation'
      ? splitExternalActionInvocationContentV1(input.invocation).content : undefined;
    if (sealedParticipantLaunch && (!binding || !actionCrypto || actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1)) {
      return fail('discussion_participant_launch_unavailable');
    }
    originalEnvelope = binding && actionCrypto
      ? sealExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
          binding, ...actionCrypto, input: envelopeInput, randomBytes,
          ...(sessionSpawnFirstInputCreationTag ? { sessionSpawnFirstInputCreationTag } : {}),
          ...(sealedParticipantLaunch ? { reservedDiscussionParticipantLaunch: sealedParticipantLaunch } : {}),
          ...(invocationContent ? { invocationContent } : {}),
          ...(workflowPreparation ? { workflowPreparation } : {}),
          ...(sessionSpawnAdmission && (sessionSpawnAdmission.machineSetupRequested || sessionPresetAcquisition)
            ? { sessionSpawnAdmission } : {}) })
      : ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId, target: input.target, input: envelopeInput,
          ...(!encryptedRestrictedSpawn && restrictedStart?.startValues ? { startValues: restrictedStart.startValues } : {}),
          ...(mode.mode === 'plain' && (runManagedDefaults ?? workflowChoices?.signIns?.managedDefaults)
            ? { runManagedDefaults: runManagedDefaults ?? workflowChoices?.signIns?.managedDefaults } : {}),
          ...(plainDetachedProviderSignIns ? { workflowRunProviderSignIns: plainGuestBackgroundStart
            ? { providers: plainDetachedProviderSignIns.providers } : plainDetachedProviderSignIns } : {}),
          ...(restrictedWorkflow && scopedWorkflowSources?.length ? { workflowRunSources: scopedWorkflowSources } : {}),
          ...(restrictedWorkflow && workflowChoices?.launchFacts.actionChoices ? { workflowRunActionChoices: workflowChoices.launchFacts.actionChoices } : {}),
          ...(restrictedWorkflow && workflowChoices?.approvalProfiles.length ? { workflowRunApprovalProfiles: workflowChoices.approvalProfiles } : {}),
          ...(restrictedWorkflow && workflowChoices?.signIns?.providers?.length ? { workflowRunProviderSignIns: {
            providers: workflowChoices.signIns.providers,
            ...(plainGuestBackgroundStart ? {} : { providerKeys: workflowChoices.signIns.providerKeys }),
          } } : {}),
          ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
          ...(workflowPreparation ? { workflowPreparation } : {}),
          ...(sessionPresetAcquisition ? { sessionSpawnAdmission } : {}) });
    // Home requires the signed requester's Handoff operands outside the sealed
    // input, exactly as the app sends them; it re-reads both Machines itself.
    const handoffAdmission = !workflow && input.target.kind === 'machine' ? projectExternalActionHandoffAdmissionV1({
      actionId: input.actionId, input: input.input, sourceMachineId: input.target.machineId }) : undefined;
    if (handoffAdmission) originalEnvelope = { ...originalEnvelope, handoffAdmission };
  }
  const envelope = telemetryRead && originalEnvelope.v === 2
    ? { ...originalEnvelope, telemetryCollectorCodec: true as const } : originalEnvelope;
  // Home decides whether to attest the original Start/Send, or a person's own Session open, as present.
  const originalSessionInput = !workflow && !pendingSessionResume && !sessionPresetAcquisition
    && !input.managedContinuation && !spawnChild
    && (actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 || actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1);
  const originalInputMintCeiling = automationCeiling ? 'account_automation'
    : originalSessionInput || opensAsPerson || requesterRunTeamCredential || requesterRunTeamModel || restrictedWorkflow || pairedAttachedReviewStart || plainFullReviewRound ? null : undefined;
  if (input.executeOnRequester) {
    const minted = await phase('mint_authorization', () => mintExternalActionExecutionAuthorization({
      actionId, envelope, machineId: input.target.machineId,
      pat: input.credentials.token, serverHttpBaseUrl: homeUrl,
      ...(originalInputMintCeiling === undefined ? {} : { authorityCeiling: originalInputMintCeiling }),
      ...(input.signal ? { signal: input.signal } : {}),
    }));
    if (!minted.ok) return { ...fail(minted.code),
      ...(minted.details === undefined ? {} : { details: minted.details }),
      ...(minted.requestId === undefined ? {} : { requestId: minted.requestId }),
      ...(minted.failureCause ? { failureCause: minted.failureCause } : {}) };
    return input.executeOnRequester.run();
  }
  let body: unknown = envelope;
  let preparedSync: PreparedWorkspaceSyncRequestV1 | undefined;
  const projectOpen = actionId === 'projects.open' ? readWorkspaceSyncProjectOpenV1(input.input) : null;
  /** An encrypted person's Sync on another person's computer: this device opens the link's rows and writes the Account. */
  const prepareSyncRows = async (signal = input.signal): Promise<Readonly<{ workspaceSyncRows?: WorkspaceSyncRequestRowsV1 }>> => {
    if (mode.mode !== 'e2ee' || !(readsWorkspaceSyncRequestRowsV1(actionId) || projectOpen)) return {};
    const { prepareWorkspaceSyncRequestOnDevice } = await import('@/workspaces/sync/workspaceSyncRequestDevice');
    preparedSync = await phase('workspace_sync_rows', () => prepareWorkspaceSyncRequestOnDevice({ credentials: input.credentials,
      serverId: input.serverIdentityId!, serverHttpBaseUrl: homeUrl, actionId, actionInput: input.input, requestId, ...(signal ? { signal } : {}) }));
    return { workspaceSyncRows: preparedSync.rows };
  };
  const settleSync = async (result: ActionExecuteResult) => preparedSync ? await preparedSync.settle(result) : result;
  if (input.sessionMachineId && !cloudLinkedReceiver && !ownWorkSessionHost) {
    body = ExternalActionExecutionAuthorizationRequestV1Schema.parse({ v: 1, machineId: input.sessionMachineId, envelope });
  }
  const access = machine?.access;
  // Both CLI sign-ins carry requester identity without Account encryption keys.
  // API tokens still use the separate scoped transport.
  const foreignSealRefusal = async (custodianAccountId: string, scopedStart = false): Promise<ActionExecuteFailure | null> => {
    if (input.credentials.credentialProvenance === 'api_token') {
      const refusal = fail('requester_account_material_unavailable');
      return projectOpen && mode.mode === 'e2ee' ? { ...refusal, error: 'Start this copy in the Happier app.' } : refusal;
    }
    if (projectOpen && mode.mode === 'e2ee' && readAccountE2eeCustody(input.credentials) !== 'active') {
      return { ...fail(WORKSPACE_SYNC_CLIENT_REQUIRED_CODE_V1), error: 'Start this copy in the Happier app.' };
    }
    if (mode.mode !== 'e2ee' || !readsAccountContentOnMachineV1(input.actionId)) return null;
    return readSessionMachineEncryptionRefusal({ actorAccountId: accountId, custodianAccountId,
      accountEncryptionMode: mode.mode, enrolled: hasSessionMachineAccountEnrollment(await readCurrentness()), scopedStart });
  };
  const nativeCredentialSpawnChild = spawnChild ? (() => {
    if (managedAdmission?.actionId !== 'machines.managed.credentials.install') return null;
    const authorization = spawnChild.context.externalActionExecutionAuthorization!;
    const params = envelope.v === 1 ? envelope.input : envelope.payload.c;
    const method = `${input.target.kind === 'machine' ? input.target.machineId : ''}:machines.managed.credentials.install`;
    const execution = createExternalActionSourceMachineRpcExecution({ authorization,
      target: authorization.binding.target, sourceMachineId: spawnChild.machineId,
      sourceInstallationId: spawnChild.installationId, effectActionId: input.actionId,
      method, requestId, params, managedAdmission, privateKey: spawnChild.privateKey });
    return execution && spawnChild.context.originalActionEnvelope ? { externalActionExecution: execution,
      method, requestId, params, originalActionEnvelope: spawnChild.context.originalActionEnvelope } : null;
  })() : undefined;
  if (spawnChild && !nativeCredentialSpawnChild) return fail('admission_unavailable', 'dispatch.spawn_credential');
  if (workflow && workflowActionOrigin) {
    body = ExternalActionExecutionAuthorizationRequestV1Schema.parse({ v: 1, machineId: workflow.machineId,
      envelope, workflowActionOrigin,
      ...(workflowAuthorization ? { executionAuthorization: workflowAuthorization } : {}),
      installationProof: signMachineInstallationProof({ privateKey: workflow.privateKey,
        payload: { version: 1, accountId: publisherAccountId, machineId: workflow.machineId, installationId: workflow.installationId,
          externalActionOrigin: { homeId: input.serverIdentityId!, actionId, requestId: input.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), origin: workflowActionOrigin } } }, signCliMachineInstallationMessage) });
    if (workflowRecipient && input.target.kind === 'machine') {
      // Install the exact requester box. A Workflow may not borrow the receiver's Account custody.
      const proposal = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      const { installed, custodianAccountId } = workflowRecipient;
      const foreignLeaf = custodianAccountId !== accountId;
      if (foreignLeaf) {
        const refusal = await foreignSealRefusal(custodianAccountId);
        if (refusal) return refusal;
      }
      const minted = await phase('mint_authorization', () => mintExternalActionExecutionAuthorization({
        actionId, envelope, machineId: workflow.machineId, pat: input.credentials.token, serverHttpBaseUrl: homeUrl,
        workflowActionOrigin, installationProof: proposal.installationProof,
        ...(workflowAuthorization ? { executionAuthorization: workflowAuthorization } : {}),
        ...(input.authority === 'account_automation' || input.invocation?.authority === 'account_automation'
        ? { authorityCeiling: 'account_automation' as const } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
      }));
      if (!minted.ok) return { ...fail(minted.code),
        ...(minted.failureCause?.errorCode === MACHINE_MANAGE_REQUIRED ? { error: MACHINE_MANAGE_REQUIRED_MESSAGE } : {}),
        ...(minted.details === undefined ? minted.diagnostic ? { details: minted.diagnostic } : {} : { details: minted.details }),
        ...(minted.requestId === undefined ? {} : { requestId: minted.requestId }),
        ...(minted.failureCause === undefined ? {} : { failureCause: minted.failureCause }) };
      const root = minted.authorization.binding;
      if (!('authentication' in root) || !sameStrictJsonValue(root.authentication, authentication.data)
        || root.accountId !== accountId || root.custodianAccountId !== custodianAccountId
        || root.serverIdentityId !== input.serverIdentityId || root.machineId !== input.target.machineId
        || root.installationId !== installed.installationId || root.accountEncryptionMode !== mode.mode
        || !sameStrictJsonValue(root.workflowActionOrigin, workflowActionOrigin)
        || root.sessionActionOrigin || root.sessionActionSource || root.managedContinuation
        || root.handoffContinuation || root.handoffPreflight
        || !isExternalActionAuthorizationBoundToEnvelope(root, { actionId, machineId: input.target.machineId, envelope })
        || !await isCurrent()) return fail('admission_unavailable', 'dispatch.workflow_authorization');
      try {
        const delivery = await checkActionDeliveryInstallationRecipientV1(minted.authorization);
        if (!delivery.ok) return delivery.reason === 'machine_key_changed'
          ? projectGuestInstallationRefusalV1(delivery.reason) : fail('admission_unavailable', 'dispatch.workflow_installation_key');
        const recipient = await loadInstallationRecipientV1(delivery.verified);
        let authorization: ExternalActionExecutionAuthorizationV1;
        if (sealSavedDescribe) {
          const sealed = await sealSavedDescribe(minted.authorization, recipient, input.invocation, input.signal);
          if ('ok' in sealed) return sealed;
          authorization = sealed;
        } else {
          const credentials = controllerMaterial ? undefined : await prepareRequesterCredentials(input.credentials, {
            machineId: root.machineId, ownMachine: !foreignLeaf, serverHttpBaseUrl: homeUrl, signal: input.signal,
            ...(foreignLeaf
              ? { signOtherComputerSignIn: createOtherComputerSignInSigner({
                authorization: minted.authorization, effectActionId: actionId, target: input.target,
                installationId: workflow.installationId, privateKey: workflow.privateKey,
              }) } : {}),
          });
          const executorKeyPin = foreignLeaf ? undefined : await readOwnSignInPin(root.machineId, installed);
          authorization = credentials
            ? sealVerifiedActionDeliveryV1({ authorization: minted.authorization, executorKeyPin, credentials,
                accountProofKeys: resolveAccountProofKeys(input.credentials),
                ...(foreignLeaf ? { ...await prepareSyncRows(), workspaceSyncOpenInput: input.input,
                  // The receiving computer runs Plan only with this person's own Action rules.
                  ...(actionId === MACHINE_SETUP_PLAN_ACTION_ID_V1 && input.invocation ? { invocation: input.invocation } : {}) } : {}),
                purpose: { kind: 'external_action' }, ...(transportMaterial ? { transportMaterial } : {}), ...recipient, randomBytes })
            : sealManagedControllerActionCodecV1({ authorization: minted.authorization, material: controllerMaterial!, executorKeyPin,
                accountProofKeys: resolveAccountProofKeys(input.credentials),
                ...(foreignLeaf ? await prepareSyncRows() : {}),
                ...(input.invocation ? { invocation: input.invocation } : {}), ...recipient, randomBytes });
        }
        if (!await isCurrent()) return await settleSync(fail('target_unavailable', 'dispatch.workflow_authorization.currentness'));
        body = ExternalActionExecutionAuthorizationRequestV1Schema.parse({ v: 1,
          machineId: root.machineId, envelope, executionAuthorization: authorization });
      } catch (error) { return await settleSync(projectRequesterSealFailure(error, input.signal)); }
    }
  } else if (telemetryRead && input.target.kind === 'machine' || linkCarrierDispatch && input.target.kind === 'machine' || scopedController || machine && access && (foreign || requiresMachineProof)) {
    const serverIdentityId = input.serverIdentityId;
    if (!serverIdentityId) return homeIdentityUnavailable('dispatch.machine_home_identity');
    const installedPublication = discoveryInstallation === undefined
      ? spawnInstallation ?? (scopedController || !machine ? null : await readInstalledMachine(machine)) : discoveryInstallation;
    const installed = scopedController ?? installedPublication;
    if (!installed && !telemetryRead && !linkCarrierDispatch) return fail('admission_unavailable', 'dispatch.machine_installation');
    // This root would carry the requester's sign-in, and this Machine runs their Sessions without it.
    const caller = workflow?.context.actionCaller ?? input.invocation?.caller;
    const surface = workflow?.context.surface ?? input.invocation?.surface ?? 'cli';
    if (startsWithoutKey && !scopedDetachedMachineAction && !requestedRestrictedAttachedReview && (!controllerMaterial || encryptedReview)
      && installedPublication?.access?.sessionStart === 'scoped'
      && isActionAboutSessionV1({ actionId: input.actionId, input: input.input, target: input.target, caller, surface })
      && !fullAttachedRun && !plainFullReviewRound && (workflow || !bringsPersonSignInToFullMachineV1({ actionId: input.actionId, input: input.input,
        accessClass: installedPublication.accessClass, credential: kind,
        authority: automationCeiling ? 'account_automation' : input.authority ?? input.invocation?.authority, caller, surface }))) {
      const copyGuestReplay = input.copyGuestReplay;
      if (copyGuestReplay && foreign && machine && installedPublication.accessClass === 'full') {
        return { deliver: () => copyGuestReplay(machine.id) };
      }
      // Without the person's account the Run asks its Session, which says what to choose there.
      if (bringsAccount && !reviewRun) return null;
      return { ...refuseActionOnSessionWithoutRequesterSignInV1(), error: input.actionId === SESSION_OPEN_ACTION_ID_V1
        ? 'This Session runs without your sign-in on that Machine. Send it a message to start it again.'
        : UNAVAILABLE_ON_SOMEONE_ELSES_COMPUTER_MESSAGE };
    }
    const destinationId = scopedController?.machineId ?? (input.target.kind === 'machine' ? input.target.machineId : machine!.id);
    const custodianAccountId = scopedController?.custodian.accountId ?? access?.custodian.accountId;
    if (input.requesterCustody && (input.requesterCustody.binding.installationId !== installed?.installationId
      || input.requesterCustody.binding.custodianAccountId !== custodianAccountId)) {
      return fail('admission_unavailable', 'dispatch.retained_requester_installation');
    }
    const confirmedWorkflowInput = scopedWorkflow && custodianAccountId
      ? projectWorkflowRequesterConfirmationInputV1({ actionId, target: input.target, requestId }, input.input) : undefined;
    const confirmation = input.invocation?.presentUserConfirmation;
    const confirmedByRequester = confirmation?.actionId === actionId && confirmation.requestId === requestId
      && confirmation.accountId === accountId && confirmation.serverId === serverIdentityId
      && confirmation.target && externalActionTargetsEqualV1(confirmation.target, input.target)
      && confirmation.inputDigest === confirmedWorkflowInput?.inputDigest;
    const workflowRequesterConfirmation = confirmedWorkflowInput && custodianAccountId
      && (restrictedWorkflow ? restrictedWorkflowStepActionIds !== undefined : fullGuestWorkflow && confirmedByRequester) ? {
      ...confirmedWorkflowInput,
      ...(restrictedWorkflowStepActionIds ? { stepActionIds: [...restrictedWorkflowStepActionIds] } : {}),
      ...(runDiscussionId !== undefined ? { discussionId: runDiscussionId } : {}),
      ...(startRuns?.sourceRunId !== undefined ? { sourceRunId: startRuns.sourceRunId } : {}),
      ...(startRuns?.reviewId !== undefined ? { reviewId: startRuns.reviewId } : {}),
      ...(workflowChoices?.lentTeamModels.length ? { lentTeamModels: workflowChoices.lentTeamModels } : {}),
      requesterDisclosure: { custodianAccountId, effectiveAccessClass: restrictedWorkflow ? 'restricted' as const : 'full' as const },
    } : undefined;
    const refuseGuestAdmission = (issuerPhase: string) => ({
      ...fail('admission_unavailable', issuerPhase), error: EXTERNAL_ACTION_ADMISSION_UNAVAILABLE_MESSAGE,
    });
    if (scopedWorkflow && !workflowRequesterConfirmation) {
      return fullGuestWorkflow ? refuseGuestAdmission('dispatch.workflow_confirmation') : fail('admission_unavailable', 'dispatch.workflow_confirmation');
    }
    const minted = await phase('mint_authorization', () => mintExternalActionExecutionAuthorization({ actionId, envelope, machineId: destinationId,
      ...(workflowRequesterConfirmation ? { workflowRequesterConfirmation } : {}),
      ...(signUsageRequest ? { signRequest: signUsageRequest } : { pat: input.credentials.token }), serverHttpBaseUrl: homeUrl,
      ...(nativeCredentialSpawnChild ? { nativeCredentialSpawnChild } : {}),
      ...(restrictedSpawnBeforeActionSelection !== undefined ? { restrictedSpawnBeforeActionSelection } : {}),
      ...(spawnInstallation && input.startsWithoutSignIn || scopedReview && mode.mode === 'plain' ? { startsWithoutSignIn: true } : {}),
      ...(input.managedContinuation ? { managedContinuation: input.managedContinuation } : {}),
      ...(input.scopedSessionSource ? signSessionActionSource(input.scopedSessionSource,
        accountId, serverIdentityId, actionId, envelope) : {}),
      ...(requesterRunTeamCredential ? { requesterRunTeamCredential } : {}),
      ...(requesterRunTeamModel ? { requesterRunTeamModel } : {}),
      ...(pairedAttachedReviewStart ? { pairedAttachedReviewStart: true } : {}),
      ...(originalInputMintCeiling === undefined ? {} : { authorityCeiling: originalInputMintCeiling }),
      ...(input.signal ? { signal: input.signal } : {}) }));
    if (!minted.ok) return { ...fail(minted.code),
      ...(minted.error === undefined ? {} : { error: minted.error }),
      ...(minted.diagnostic?.reason === 'machine_offline' ? { error: await describeOfflineReceiver(destinationId) } : {}),
      ...(minted.details === undefined ? minted.diagnostic ? { details: minted.diagnostic } : {} : { details: minted.details }),
      ...(minted.requestId === undefined ? {} : { requestId: minted.requestId }),
      ...(minted.failureCause === undefined ? {} : { failureCause: minted.failureCause }) };
    const root = minted.authorization.binding;
    // Home's authority is signed alongside the operand; compare the request
    // against the canonical operand projection without re-deciding that fact.
    const managedOperand = projectExternalActionManagedAdmissionOperandV1(root.managedAdmission);
    const matchesRequester = usageToken
      ? !('authentication' in root) && root.credentialId === usageToken.credentialId
        && root.principalId === usageToken.principalId && sameStrictJsonValue(root.grant, usageToken.grant)
        && root.usageCollectorParent?.requestId === usageToken.requestId
        && root.usageCollectorParent.requestEnvelopeDigest === usageToken.requestEnvelopeDigest
      : 'authentication' in root && root.authentication.kind === authentication.data.kind
        && root.authentication.tokenEpoch === authentication.data.tokenEpoch;
    if (!matchesRequester || root.accountId !== accountId
      || !sameStrictJsonValue(root.requesterRunTeamCredential?.selection, requesterRunTeamCredential ?? undefined)
      || !sameStrictJsonValue(root.requesterRunTeamModel?.selection, requesterRunTeamModel)
      || isRestrictedWorkflowStartBindingV1(root) !== restrictedWorkflow
      || scopedWorkflow && !sameStrictJsonValue(root.workflowRequesterConfirmation, workflowRequesterConfirmation)
      || fullGuestWorkflow && !requiresWorkflowRunBirthV1(root)
      || (transportMaterial && !plainDeploymentRead && !encryptedRestrictedWorkflow
        && root.custodianAccountId === root.accountId && !isRestrictedDeploymentCarrierCodecV1(root))
      || root.serverIdentityId !== input.serverIdentityId || root.machineId !== destinationId
      || (telemetryRead ? !root.telemetryCollectorCodec || ('telemetryCollector' in telemetryRead && !root.deploymentTelemetryRead)
        || !sameStrictJsonValue(root.deploymentReadAdmission, telemetryRead)
        : linkCarrierDispatch ? !sameStrictJsonValue(root.deploymentReadAdmission, deploymentReadCarrier)
        : root.custodianAccountId !== custodianAccountId || root.installationId !== installed?.installationId)
      || root.accountEncryptionMode !== mode.mode || root.actionId !== actionId || root.requestId !== input.requestId
      || !isExternalActionAuthorizationBoundToEnvelope(root, { actionId, machineId: destinationId, envelope })
      // Acquire's compute projection is bound by the envelope digest above;
      // signed managedAdmission carries only exact-resource recovery scope.
      || actionId !== 'machines.managed.acquire' && !sameStrictJsonValue(managedOperand, managedAdmission)
      || !sameStrictJsonValue(root.nativeCredentialSpawnChild, spawnChild ? {
        requestId: spawnChild.context.externalActionExecutionAuthorization!.binding.requestId,
        requestEnvelopeDigest: spawnChild.context.externalActionExecutionAuthorization!.binding.requestEnvelopeDigest,
      } : undefined)
      || !sameStrictJsonValue(root.approvalDecisionAdmission, actionId === 'approval.request.decide'
        ? projectExternalActionApprovalDecisionAdmissionV1(input.input) : undefined)
      || !externalActionTargetsEqualV1(root.target, input.target)
      || root.sessionActionOrigin || root.sessionActionSource || root.workflowActionOrigin || root.handoffContinuation
      || (input.managedContinuation ? !root.managedContinuation
        || root.managedContinuation.managedId !== input.managedContinuation.managedId
        || root.managedContinuation.creationRequestId !== input.managedContinuation.creationRequestId
        || root.managedContinuation.expectedIntentRevision !== input.managedContinuation.expectedIntentRevision
        : root.managedContinuation !== undefined)
      || !await isCurrent()) return fullGuestWorkflow || fullGuestReview
        ? refuseGuestAdmission('dispatch.machine_authorization') : fail('admission_unavailable', 'dispatch.machine_authorization');
    const writeRefusal = readRestrictedDeploymentDatabaseWriteRefusalV1(root);
    if (writeRefusal) return { ...writeRefusal, effectAttempted: false };
    const admittedScopedDetachedRun = isScopedDetachedRunBindingV1(root);
    const admittedPlainScopedDetachedRun = root.accountEncryptionMode === 'plain' && admittedScopedDetachedRun;
    if (resumesRun && root.restrictedTarget && !scopedDetachedRun && !admittedPlainScopedDetachedRun) return refuseActionOnSessionWithoutRequesterSignInV1();
    const { installationRecipient, ...signedAuthorization } = minted.authorization;
    const admittedScopedReview = isScopedReviewStartBindingV1(root)
      && (!requestedRestrictedAttachedReview || root.restrictedTarget === true);
    if (requestedRestrictedAttachedReview && !admittedScopedReview) return refuseActionOnSessionWithoutRequesterSignInV1();
    if ((scopedDetachedRun && !admittedScopedDetachedRun) || (scopedReview && !admittedScopedReview)
      || (encryptedScopedRun || scopedReview && encryptedReview) && !installationRecipient
      || (scopedDetachedMachineAction || admittedPlainScopedDetachedRun) && signedAuthorization.managedFiniteWake) {
      return fail('admission_unavailable', 'dispatch.restricted_run_installation');
    }
    if (Boolean(root.restrictedSessionSpawnCodec) !== encryptedRestrictedSpawn
      || Boolean(root.restrictedReviewStartCodec) !== encryptedReview
      || (reviewRun !== null && reviewRun.kind !== 'follow_up' || !scopedDetachedRun && (bringsAccount || resumesRun && mode.mode === 'e2ee'))
        && !startsEncryptedForeignRunV1(root)
      || !sameStrictJsonValue(root.restrictedSpawnBeforeActionSelection, restrictedSpawnBeforeActionSelection)
      || restrictedSpawn && (!installationRecipient || installationRecipient.installationId !== root.installationId
        || signedAuthorization.managedFiniteWake)) return fail('admission_unavailable', 'dispatch.restricted_spawn_installation');
    let restrictedWorkflowBirth: Parameters<typeof sealManagedControllerActionCodecV1>[0]['restrictedWorkflowBirth'];
    let workflowRunBirth: Parameters<typeof sealExternalActionRequesterAccountContextV1>[0]['workflowRunBirth'];
    let restrictedSessionBirth: RestrictedSessionBirthV1 | undefined;
    let restrictedReviewBirth: Parameters<typeof sealManagedControllerActionCodecV1>[0]['restrictedReviewBirth'];
    let reviewRunner: Pick<Parameters<typeof sealManagedControllerActionCodecV1>[0], 'reviewRoles' | 'runSignIns'> | undefined;
    let roundRoles: Parameters<typeof sealExternalActionRequesterAccountContextV1>[0]['reviewRoles'];
    let reviewRunKey: Parameters<typeof sealExternalActionRequesterAccountContextV1>[0]['reviewRunKey'];
    let startRecipient: VerifiedInstallationRecipientV1 | undefined;
    let restrictedSessionDataKey: Uint8Array | undefined;
    const lentConnectedServices: RestrictedSpawnSelectedGrantV1[] = [];
    const teamPicks: NonNullable<ReturnType<typeof readRestrictedSpawnTeamSelectionV1>> = [];
    const encryptedForeignRun = foreign && mode.mode === 'e2ee' && startsEncryptedForeignRunV1(root);
    let runSignIns: Parameters<typeof sealExternalActionRequesterAccountContextV1>[0]['runSignIns'];
    if (encryptedRestrictedWorkflow && !installationRecipient) return fail('admission_unavailable', 'dispatch.restricted_spawn_recipient');
    if ((fullGuestWorkflow || fullGuestReview) && installationRecipient?.accessClass !== 'full') {
      return refuseGuestAdmission('dispatch.restricted_spawn_recipient');
    }
    if ((encryptedRestrictedSpawn || encryptedRestrictedWorkflow || fullGuestWorkflow || encryptedReview || encryptedScopedRun || encryptedForeignRun)
      && installationRecipient) {
      const checked = await checkRestrictedSpawnSessionRecipientV1({ binding: root, installation: installationRecipient });
      if (!checked.ok) {
        if (root.accountId !== root.custodianAccountId && installationRecipient.accessClass === 'full' && checked.reason === 'machine_key_changed') {
          return projectGuestInstallationRefusalV1(checked.reason);
        }
        return fullGuestWorkflow || fullGuestReview
          ? refuseGuestAdmission('dispatch.restricted_spawn_recipient') : fail('admission_unavailable', 'dispatch.restricted_spawn_recipient');
      }
      startRecipient = await loadInstallationRecipientV1(checked.verified);
    }
    const workflowReviewId = encryptedRestrictedWorkflow ? root.workflowStartRuns?.reviewId : undefined;
    const carriedReviewId = workflowReviewId ?? (reviewRun ? reviewDiscussionId : undefined);
    let carriedReviewKey: typeof reviewRunKey;
    if (carriedReviewId) {
      if (reviewRun?.kind === 'follow_up' && !root.restrictedTarget && !signedAuthorization.managedFiniteWake) {
        const delivery = await checkActionDeliveryInstallationRecipientV1(minted.authorization);
        if (!delivery.ok) return delivery.reason === 'machine_key_changed'
          ? projectGuestInstallationRefusalV1(delivery.reason) : fail('admission_unavailable', 'dispatch.review_key_recipient');
        startRecipient = await loadInstallationRecipientV1(delivery.verified);
      }
      if (!startRecipient || signedAuthorization.managedFiniteWake) return fail('admission_unavailable', 'dispatch.review_key_recipient');
      try {
        const discussion = await phase('review_discussion_key', () => runWithServerHttpBaseUrl(homeUrl, () =>
          createCredentialedAccountArtifactStore(input.credentials).readKeyholdingContent(carriedReviewId, { signal: input.signal })));
        // A sealed item can lack its own id, so the Home could serve another one here. Only this Review's key may go.
        if (!discussion?.dataKey || !isReviewArtifactHeaderV1(discussion.header, carriedReviewId)) return fail('review_record_unavailable');
        // Only the copy this Account sealed for itself goes along.
        const key = ReviewRunKeyV1Schema.safeParse({ discussionId: carriedReviewId, reviewDataKey: encodeBase64(discussion.dataKey),
          dataEncryptionKey: discussion.dataEncryptionKey });
        if (!key.success) return fail('review_record_unavailable');
        carriedReviewKey = key.data;
      } catch (error) {
        input.signal?.throwIfAborted();
        return parseActionExecuteFailure(error) ?? fail('requester_account_material_unavailable');
      }
      // The copy that goes along must be made for Reviews.
      if (carriedReviewKey?.dataEncryptionKey && !await openResourceDataKeyEnvelope({ credentials: input.credentials,
        dataEncryptionKey: carriedReviewKey.dataEncryptionKey, purpose: 'review' })) return fail('review_record_unavailable');
      if (!await isCurrent()) return fail('admission_unavailable', 'dispatch.review_key_recipient');
    }
    if (!workflowReviewId) reviewRunKey = carriedReviewKey;
    const openForRun = async (chosen: { teamId: string | null; use: RequesterRunTeamCredentialSelectionV1['use']
      | { resourceId: string; slot: { kind: 'provider_model' } } }) => {
      const { createRequesterTeamCredentialDirectMaterialClient } = await import('@/daemon/connectedServices/directMaterial/teamCredentialDirectMaterialClient');
      const teamMaterial = createRequesterTeamCredentialDirectMaterialClient({ credentials: input.credentials,
        serverHttpBaseUrl: homeUrl, readAccountEncryptionMode: async () => mode.mode });
      const opened = await phase('run_team_connected_account', () => teamMaterial.open({
        teamId: chosen.teamId, ...chosen.use,
        consumer: { kind: 'execution_run', executionRunId: deriveExecutionRunIdFromActionRequestId(root.requestId),
          workerMachineId: root.machineId },
        requesterRunStart: { token: signedAuthorization.token, installationId: root.installationId },
        ...(input.signal ? { signal: input.signal } : {}),
      }));
      if (opened.ok) return opened;
      if (!('operationError' in opened)) return fail(teamCredentialRefusalCodeV1(opened.reason));
      const teamCredential = projectTeamDirectMaterialReconnectDenialV1(chosen.use.resourceId, opened.operationError);
      return { ...fail(opened.operationError.error), ...(teamCredential ? { details: { teamCredential } } : {}) };
    };
    const workflowDirectModels = workflowChoices?.lentTeamModels.filter(model => model.deliveryMode === 'direct') ?? [];
    if (workflowChoices && workflowDirectModels.length) {
      try {
        const teamModels: RunTeamModelV1[] = [];
        for (const selection of workflowDirectModels) {
          // Several models of one shared sign-in use the same key.
          let payload = teamModels.find(opened => opened.selection.teamId === selection.teamId
            && opened.selection.resourceId === selection.resourceId
            && opened.selection.expectedResourceRevision === selection.expectedResourceRevision)?.payload;
          if (!payload) {
            const opened = await openForRun({ teamId: selection.teamId, use: { resourceId: selection.resourceId, slot: { kind: 'provider_model' } } });
            if (!opened.ok) return opened;
            payload = opened.payload;
          }
          teamModels.push({ selection, payload });
        }
        workflowChoices = { ...workflowChoices,
          signIns: { defaultsByAgentTargetKey: {}, accounts: [], ...workflowChoices.signIns, teamModels } };
      } catch (error) { return projectRequesterSealFailure(error, input.signal); }
    }
    if (encryptedRestrictedWorkflow || fullGuestWorkflow) {
      const confirmation = root.workflowRequesterConfirmation;
      const contentRoot = requesterStorage?.mode === 'e2ee' && 'contentRoot' in requesterStorage.material
        ? requesterStorage.material.contentRoot : undefined;
      if (!confirmation || !startRecipient || !workflowChoices) return fullGuestWorkflow
        ? refuseGuestAdmission('dispatch.workflow_birth') : fail('admission_unavailable', 'dispatch.workflow_birth');
      if (!contentRoot) return ACCOUNT_KEY_NOT_HERE;
      const { startEnvironments, launchChoices, launchProfiles, jobPresetWorkSettings, launchFacts, roles, approvalProfiles,
        codingPromptBehaviorV1, sessionStartRules, signIns: lentSignIns } = workflowChoices;
      const scope = { homeId: root.serverIdentityId, accountId: root.accountId, runId: confirmation.runId,
        installationId: root.installationId };
      const signIns = startEnvironments.length ? {
        defaultsByAgentTargetKey: {}, accounts: [], ...lentSignIns,
        startEnvironments: await sealWorkflowStartEnvironmentsV1({ environments: startEnvironments, scope,
          recipientXWingPublicKey: startRecipient.installationXWing.publicKey, randomBytes }),
      } : lentSignIns;
      const materializedBirth = {
        ...createWorkflowRunBirthKeysV1({ contentRoot, dataKey: randomBytes(32),
          homeId: root.serverIdentityId, runId: confirmation.runId, randomBytes }),
        launchFacts, approvalProfiles, ...(codingPromptBehaviorV1 ? { codingPromptBehaviorV1 } : {}), ...(roles ? { roles } : {}), ...(sessionStartRules ? { sessionStartRules } : {}),
        ...(signIns ? { signIns } : {}), ...(launchProfiles.length ? { launchProfiles } : {}),
        ...(jobPresetWorkSettings ? { jobPresetWorkSettings } : {}),
        ...(launchChoices.length ? { startChoicesReceipt: sealRunStartChoicesReceiptV1(contentRoot,
          { ...root, runId: confirmation.runId }, launchChoices, randomBytes) } : {}) };
      if (fullGuestWorkflow) {
        workflowRunBirth = materializedBirth;
      } else try {
        const namedSessions: Array<{ sessionId: string; dataKey: string }> = [];
        if (namedSessionIds.length > 0) await runWithServerHttpBaseUrl(homeUrl, async () => {
          const { openSessionDataEncryptionKeyForReseal } = await import('@/api/client/openSessionDataEncryptionKey');
          const rows = await fetchSessionSnapshotsBatch({ sessionIds: namedSessionIds, token: input.credentials.token,
            serverUrl: homeUrl, signal: input.signal });
          for (const [sessionId, { detail }] of rows) {
            if (detail?.status !== 200 || detail.body.session.encryptionMode !== 'e2ee') continue;
            const opened = await openSessionDataEncryptionKeyForReseal({ credential: input.credentials, session: detail.body.session,
              expectedOwnerMachineId: root.machineId, signal: input.signal });
            if (!opened) continue;
            try { namedSessions.push({ sessionId, dataKey: encodeBase64(opened.dataKey) }); }
            finally { opened.dataKey.fill(0); }
          }
        });
        const { recipient } = await requireOwnAccountSelfBirthRoot({ credentials: input.credentials,
          currentness: await fetchAccountSealEncryptionCurrentness({ authorizationHeaders: headers,
            serverBaseUrl: homeUrl, signal: input.signal }), homeId: root.serverIdentityId });
        const encryption = input.credentials.encryption;
        const stepApprovalAccountMlDsa65Pk = encryption?.type === 'legacy' && encryption.recoveryLocator ? await (async () => {
          const { deriveAccountMlDsa65PublicKey } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
          const seed = deriveAccountSigningSeedV2(encryption.secret);
          try { return encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url'); }
          finally { seed.fill(0); }
        })() : undefined;
        if (!await isCurrent()) return fail('requester_account_material_unavailable');
        restrictedWorkflowBirth = {
          accountXWingPublicKey: encodeBase64(recipient.publicKey),
          accountXWingPublicKeyFingerprint: recipient.bindingFingerprint,
          ...(stepApprovalAccountMlDsa65Pk ? { stepApprovalAccountMlDsa65Pk } : {}),
          birth: { ...materializedBirth, ...(namedSessions.length ? { namedSessions } : {}),
            ...(workflowReviewId && carriedReviewKey ? { reviewKey: carriedReviewKey } : {}) },
          ...(scopedWorkflowSources?.length ? { sources: scopedWorkflowSources } : {}),
          ...(replaySourceKey ? { replaySourceKey } : {}),
        };
      } catch (error) {
        input.signal?.throwIfAborted();
        return parseActionExecuteFailure(error) ?? fail('requester_account_material_unavailable', 'dispatch.workflow_birth');
      }
    }
    if (encryptedReview) {
      if (!startRecipient || signedAuthorization.managedFiniteWake) return fail('admission_unavailable', 'dispatch.restricted_review_recipient');
      try {
        const account = await phase('account_write_currentness', () => readAccountStorage({ includeContentRoot: true }));
        if (account.mode !== 'e2ee' || !('contentRoot' in account.material) || !account.material.contentRoot) {
          return fail('requester_account_material_unavailable', 'dispatch.review_birth');
        }
        const birth = await createRestrictedReviewBirth({ contentRoot: account.material.contentRoot,
          dataKey: restrictedSessionDataKey, accountId: root.accountId, homeId: root.serverIdentityId,
          token: input.credentials.token, serverBaseUrl: homeUrl, signal: input.signal });
        const documentEdition = await readRestrictedReviewDocumentEdition(root, input.credentials, homeUrl, input.signal);
        restrictedReviewBirth = { ...birth,
          codingPromptBehaviorV1: (await readRequesterSettingsSnapshot()).settings.codingPromptBehaviorV1,
          ...(documentEdition ? { documentEdition } : {}) };
        const admittedRestrictedAttachedReview = requestedRestrictedAttachedReview && admittedScopedReview;
        if (fullGuestReview || scopedReview || admittedRestrictedAttachedReview) {
          const { readInitialReviewEngineRunSelectionV1 } = await import('@happier-dev/protocol/actions/executor/review/engineRunSelection');
          const choice = readInitialReviewEngineRunSelectionV1(startInput, { allowAttached: admittedRestrictedAttachedReview });
          if (choice) {
            if (fullGuestReview && !choice.selection.runnerAgentTarget && !choice.selection.teamCredentialModel) return {
              ...fail('requester_agent_credential_isolation_unavailable'), error: 'Choose your own Agent sign-in to start this Review.',
            };
            const lender = { credentials: input.credentials, serverHttpBaseUrl: homeUrl, custodianAccountId: root.custodianAccountId,
              accountMode: account.mode, isCurrent, signal: input.signal };
            const [{ readBackgroundRunSignIns }, { readCliRequesterRoles }, { createRequesterAgentReads },
              { readRequesterReviewerRoleRefusalV1 }] = await Promise.all([
              import('@/daemon/connectedServices/sessionGrants/lendConnectedAccounts'), import('@/session/roles/roleSources'),
              import('@/session/creation/requesterAgentReads'), import('@happier-dev/protocol/prompts/roles/requesterRolesV1'),
            ]);
            const signIns = await readBackgroundRunSignIns(lender, choice.selection, root.machineId, borrowedReviewModel);
            const requesterReads = createRequesterAgentReads(lender);
            const { prepareCliRestrictedRunStartContent } = await import('@/session/creation/restrictedSessionStart');
            const { content, omissions } = await prepareCliRestrictedRunStartContent({ ...lender,
              serverIdentityId: root.serverIdentityId, machineId: root.machineId }, requesterReads, choice.selection);
            const reviewRoles = await readCliRequesterRoles({ ...lender, roleIds: 'reviewer', readOperation: requesterReads.readOperation });
            const refusal = readRequesterReviewerRoleRefusalV1(reviewRoles);
            if (refusal) return refusal;
            reviewRunner = { reviewRoles, runSignIns: { defaultsByAgentTargetKey: {}, accounts: [], ...signIns,
              ...(content ? { startContent: { kind: 'direct', content } } : {}),
              ...(omissions ? { startContentOmissions: omissions } : {}),
              ...(fullGuestReview ? { reviewChoicesReceipt: sealReviewRunnerChoiceV1(account.material.contentRoot, root, choice.reviewer, randomBytes, choice.selection) } : {}),
            } };
          }
        }
        if (!await isCurrent()) return fail('requester_account_material_unavailable', 'dispatch.review_birth');
      } catch (error) {
        input.signal?.throwIfAborted();
        return parseActionExecuteFailure(error) ?? fail('requester_account_material_unavailable', 'dispatch.review_birth');
      }
    }
    const plainRestrictedStart = mode.mode === 'plain' && isPlainRestrictedBackgroundStartBindingV1(root);
    const plainStartRecipient = plainRestrictedStart ? await readBackgroundStartRecipientV1(minted.authorization) : undefined;
    if (plainStartRecipient && 'ok' in plainStartRecipient) return plainStartRecipient;
    if (plainStartRecipient?.kind === 'invalid' || plainRestrictedStart && signedAuthorization.managedFiniteWake) {
      return fail('admission_unavailable', 'dispatch.restricted_run_installation');
    }
    const resumeId = readDetachedExecutionRunResumeIdV1(actionId, input.input);
    const scopedRunResume = resumeId !== undefined && root.restrictedRunResume === true;
    if ((plainRestrictedStart && scopedRunResume || plainDetachedNeedsRecipient || plainGuestBackgroundStart && (workflowChoices?.signIns?.accounts.length || workflowChoices?.signIns?.ownAgents?.length
      || workflowChoices?.signIns?.teamModels?.length || workflowChoices?.signIns?.pools?.some(pool => 'models' in pool))
      || mode.mode === 'plain' && (workflowChoices?.startEnvironments.length || workflowChoices?.sessionStartRules?.length))
      && plainStartRecipient?.kind !== 'available') return fail('recipient_key_unavailable');
    const preparesScopedRunStart = (encryptedScopedRun || plainStartRecipient?.kind === 'available')
      && actionId === EXECUTION_RUN_START_ACTION_ID_V1;
    if (resumeId && foreign && scopedDetachedMachineAction && !scopedRunResume) {
      return refuseActionOnSessionWithoutRequesterSignInV1();
    }
    if (encryptedForeignRun || preparesScopedRunStart || scopedRunResume) {
      if (!plainRestrictedStart && !startRecipient) return fail('admission_unavailable', 'dispatch.background_run_recipient');
      try {
        let resumeReceipt = input.runResumeReceipt;
        let resumedChoice: RunStartChoiceV1 | undefined;
        if (detachedReviewRound && installationRecipient?.accessClass === 'full'
          && !root.sessionActionOrigin && !root.sessionActionSource && !root.workflowActionOrigin) {
          if (!roundStart) return fail('requester_account_material_unavailable');
          const { contentRoot, selection: selected } = roundStart;
          const lender = { credentials: input.credentials, serverHttpBaseUrl: homeUrl, custodianAccountId: root.custodianAccountId,
            accountMode: mode.mode, isCurrent, signal: input.signal };
          const [{ readBackgroundRunSignIns }, { readCliRequesterRoles }, { createRequesterAgentReads },
            { readRequesterReviewerRoleRefusalV1 }, { prepareCliRestrictedRunStartContent }] = await Promise.all([
            import('@/daemon/connectedServices/sessionGrants/lendConnectedAccounts'), import('@/session/roles/roleSources'),
            import('@/session/creation/requesterAgentReads'), import('@happier-dev/protocol/prompts/roles/requesterRolesV1'),
            import('@/session/creation/restrictedSessionStart'),
          ]);
          const requesterReads = createRequesterAgentReads(lender);
          const signIns = await readBackgroundRunSignIns(lender, selected.input, root.machineId, borrowedReviewModel);
          roundRoles = await readCliRequesterRoles({ ...lender, roleIds: 'reviewer', readOperation: requesterReads.readOperation });
          const refusal = readRequesterReviewerRoleRefusalV1(roundRoles);
          if (refusal) return refusal;
          const { content, omissions } = await prepareCliRestrictedRunStartContent({ ...lender,
            serverIdentityId: root.serverIdentityId, machineId: root.machineId }, requesterReads, selected.input);
          runSignIns = { defaultsByAgentTargetKey: {}, accounts: [], ...signIns,
            codingPromptBehaviorV1: (await readRequesterSettingsSnapshot()).settings.codingPromptBehaviorV1,
            ...(content ? { startContent: { kind: 'direct', content } } : {}),
            ...(omissions ? { startContentOmissions: omissions } : {}),
            reviewChoicesReceipt: sealReviewRunnerChoiceV1(contentRoot, root, selected.reviewer, randomBytes, selected.start) };
        } else if ((!resumesRun || scopedRunResume) && !requesterRunTeamCredential) {
          let signInSelection = startInput;
          if (scopedRunResume) {
            const kept = await dispatchOriginalAccountAction({
              actionId: EXECUTION_RUN_GET_ACTION_ID_V1,
              input: { sessionId: null, runId: resumeId, includeLatestToolResult: false },
              target: input.target, requestId: randomUUID(), credentials: input.credentials,
              serverHttpBaseUrl: homeUrl, serverIdentityId: input.serverIdentityId,
              readExecutorMachine: input.readExecutorMachine,
              authority: input.authority ?? input.invocation?.authority, signal: input.signal,
              foreignTargetOnly: 'run_content',
            });
            if (kept && !kept.ok) return kept;
            const read = kept?.ok ? ExecutionRunGetResponseAnswerSchema.safeParse(kept.result).data : undefined;
            if (!read || read.run.runId !== resumeId) return fail('execution_run_not_found');
            if (mode.mode === 'plain') {
              signInSelection = projectKeptRunSignInSelectionV1(read.run);
            } else {
              signInSelection = { connectedServices: null };
              resumeReceipt = read.startEnvironmentReceipt;
              if (resumeReceipt) {
                const account = await phase('account_write_currentness', () => readAccountStorage({ includeContentRoot: true }));
                const contentRoot = account.mode === 'e2ee' && 'contentRoot' in account.material ? account.material.contentRoot : undefined;
                resumedChoice = contentRoot ? readRunStartEnvironmentChoiceV1(contentRoot, { ...root, runId: resumeId }, resumeReceipt) : undefined;
                if (!resumedChoice) return fail('requester_account_material_unavailable');
                signInSelection = resumedChoice.signInSelection ?? signInSelection;
              }
            }
          }
          const { readBackgroundRunSignIns } = await import('@/daemon/connectedServices/sessionGrants/lendConnectedAccounts');
          runSignIns = await phase('lent_connected_accounts', () => readBackgroundRunSignIns({ credentials: input.credentials,
            serverHttpBaseUrl: homeUrl, accountMode: mode.mode, isCurrent, signal: input.signal, custodianAccountId: root.custodianAccountId },
            signInSelection, root.machineId, scopedRunResume ? undefined : borrowedRunModel));
          if (scopedRunResume) runSignIns ??= { defaultsByAgentTargetKey: {}, accounts: [] };
        }
        if (!scopedRunResume && encryptedForeignRun && resumesRun && resumeReceipt) {
          const { runId } = readRecord(input.input);
          const account = await phase('account_write_currentness', () => readAccountStorage({ includeContentRoot: true }));
          const contentRoot = account.mode === 'e2ee' && 'contentRoot' in account.material ? account.material.contentRoot : undefined;
          resumedChoice = contentRoot && typeof runId === 'string'
            ? readRunStartEnvironmentChoiceV1(contentRoot, { ...root, runId }, resumeReceipt) : undefined;
          if (!resumedChoice) return fail('requester_account_material_unavailable');
        }
        if (resumeReceipt && resumedChoice && (!scopedRunResume || resumedChoice.selector.profileId || resumedChoice.selector.secretReferenceOverlay)) {
          const choice = resumedChoice;
          const { createRequesterAgentReads } = await import('@/session/creation/requesterAgentReads');
          const requesterReads = createRequesterAgentReads({ credentials: input.credentials, serverHttpBaseUrl: homeUrl, isCurrent, signal: input.signal });
          const launch = await phase('run_start_environment', () => requesterReads.prepareRunStartEnvironment({
            launchProfileId: choice.selector.profileId, secretReferenceOverlay: choice.selector.secretReferenceOverlay,
          }, choice.sources));
          if (!launch) return fail('requester_account_material_unavailable');
          if (!launch.ok) return launch;
          runSignIns = { defaultsByAgentTargetKey: {}, accounts: [], ...runSignIns,
            startEnvironments: [{ ...launch.environment, receipt: resumeReceipt }] };
        } else if (actionId === EXECUTION_RUN_START_ACTION_ID_V1 && !root.workflowActionOrigin) {
          const { createRequesterAgentReads } = await import('@/session/creation/requesterAgentReads');
          const launchInput = readRecord(startInput);
          const requesterReads = createRequesterAgentReads({ credentials: input.credentials,
            serverHttpBaseUrl: homeUrl, isCurrent, signal: input.signal, custodianAccountId: root.custodianAccountId });
          const launch = await phase('run_start_environment', () => requesterReads.prepareRunStartEnvironment(launchInput));
          if (launch && !launch.ok && !launchInput.sessionId && launchInput.intent !== 'review') return launch;
          if (launchInput.sessionId == null) {
            const { prepareCliRestrictedRunStartContent } = await import('@/session/creation/restrictedSessionStart');
            const { content, omissions } = await prepareCliRestrictedRunStartContent({ credentials: input.credentials,
              serverHttpBaseUrl: homeUrl, serverIdentityId: root.serverIdentityId, machineId: root.machineId, signal: input.signal, isCurrent },
              requesterReads, launchInput);
            if (foreign || content || omissions) runSignIns = { defaultsByAgentTargetKey: {}, accounts: [], ...runSignIns,
              ...(foreign ? { codingPromptBehaviorV1: (await readRequesterSettingsSnapshot()).settings.codingPromptBehaviorV1 } : {}),
              ...(content ? { startContent: { kind: 'direct', content } } : {}),
              ...(omissions ? { startContentOmissions: omissions } : {}) };
          }
          const keepsSignInChoice = preparesScopedRunStart && encryptedScopedRun && foreign && launchInput.sessionId == null;
          if (launch?.ok || keepsSignInChoice) {
            const environment = launch?.ok ? launch.environment : { selection: {}, values: {} };
            let receipt: string | undefined;
            if (encryptedForeignRun || keepsSignInChoice) {
              const account = await phase('account_write_currentness', () => readAccountStorage({ includeContentRoot: true }));
              const contentRoot = account.mode === 'e2ee' && 'contentRoot' in account.material ? account.material.contentRoot : undefined;
              if (keepsSignInChoice && !contentRoot) return fail('requester_account_material_unavailable');
              if (contentRoot) receipt = sealRunStartChoicesReceiptV1(contentRoot,
                { ...root, runId: deriveExecutionRunIdFromActionRequestId(root.requestId) },
                [{ selector: environment.selection, sources: launch?.ok ? launch.sources : {},
                  ...(keepsSignInChoice ? { signInSelection: projectRunStartSignInSelectionV1(startInput, runSignIns) } : {}) }], randomBytes);
            }
            runSignIns = { defaultsByAgentTargetKey: {}, accounts: [], ...runSignIns,
              startEnvironments: [{ ...environment, ...(receipt ? { receipt } : {}) }] };
          }
        }
        if (preparesScopedRunStart && runManagedDefaults) {
          runSignIns = { defaultsByAgentTargetKey: {}, accounts: [], ...runSignIns, managedDefaults: runManagedDefaults };
        }
        if (!await isCurrent()) return fail('admission_unavailable', 'dispatch.lent_connected_accounts');
      } catch (error) { return projectRequesterSealFailure(error, input.signal); }
    }
    if (requesterRunTeamCredential || requesterRunTeamModel) {
      if (root.restrictedTarget || signedAuthorization.managedFiniteWake) return fail('requester_account_material_unavailable');
      try {
        if (requesterRunTeamCredential) {
          const opened = await openForRun(requesterRunTeamCredential);
          if (!opened.ok) return opened;
          runSignIns = { defaultsByAgentTargetKey: {}, accounts: [], ...runSignIns,
            teamConnectedAccount: { selection: requesterRunTeamCredential, payload: opened.payload } };
        }
        if (requesterRunTeamModel) {
          const opened = await openForRun({ teamId: requesterRunTeamModel.teamId,
            use: { resourceId: requesterRunTeamModel.resourceId, slot: { kind: 'provider_model' } } });
          if (!opened.ok) return opened;
          const directAdmission = opened.admittedResource?.directAdmission;
          const teamModel = { selection: requesterRunTeamModel, payload: opened.payload, ...(directAdmission ? { directAdmission } : {}) };
          if (reviewRunner) {
            reviewRunner = { ...reviewRunner, runSignIns: { defaultsByAgentTargetKey: {}, accounts: [], ...reviewRunner.runSignIns, teamModel } };
          } else {
            runSignIns = { defaultsByAgentTargetKey: {}, accounts: [], ...runSignIns, teamModel };
          }
        }
        if (!await isCurrent()) return fail('admission_unavailable', 'dispatch.lent_connected_accounts');
      } catch (error) { return projectRequesterSealFailure(error, input.signal); }
    }
    let crewStarts: RetainedCrewRunStartsV1 | undefined;
    let runOwnAgents: RunOwnAgentV1[] | undefined;
    if (encryptedRestrictedSpawn && installationRecipient) {
      if (!sessionInput?.success || !sessionSpawnAdmission?.directory || !startRecipient) return fail('admission_unavailable', 'dispatch.restricted_spawn_recipient');
      try {
        const account = await phase('account_write_currentness', readAccountStorage);
        if (account.mode !== 'e2ee' || readAccountE2eeCustody(input.credentials) !== 'active' || !await isCurrent()) {
          return fail('requester_account_material_unavailable');
        }
        // The Session key wrap requires the root even when Account metadata still uses the predecessor format.
        const key = await resolveSessionEncryptionContext(input.credentials, { suite: 'self' });
        const sessionId = deriveScopedStartSessionIdV1({ homeId: root.serverIdentityId, accountId: root.accountId,
          machineId: root.machineId, requestId: root.requestId });
        if (restrictedStart && readHelperAdmission && root.restrictedTarget && !root.sealsRequesterSignIn) {
          const sessionHelperAdmissionV1 = await readHelperAdmission(sessionId, root.machineId);
          if (!await isCurrent()) return fail('requester_account_material_unavailable');
          if (sessionHelperAdmissionV1) restrictedStart = { ...restrictedStart,
            startValues: { ...restrictedStart.startValues, sessionHelperAdmissionV1 } };
        }
        const creationDefaults = input.invocation?.sessionCreationDefaults;
        const copiedSettings = input.copiesSession?.agentAccountSettings;
        const agentAccountSettings = copiedSettings ?? (foreign && !input.copiesSession
          && readSessionSpawnConfigurationSource(sessionInput.data) === 'defaults'
          ? Object.values(creationDefaults?.agentAccountSettingsByAgentTargetKey ?? {}) : undefined);
        const { ownerMetadata } = buildSessionMetadataEnvelopeCreateFields({
          credentials: input.credentials, accountEncryptionMode: 'e2ee', storedContentMode: 'e2ee',
          preparedFinalSessionId: sessionId,
          sentSecrets: projectSessionSentSecretsV1({ machineId: root.machineId, installationId: installationRecipient.installationId,
            installationXWingPublicKey: installationRecipient.installationXWingPublicKey },
            restrictedStart?.secretReferenceOverlay, listRestrictedStartProviderSessionGrantsV1(restrictedStart?.startValues?.provider)),
          scopedInstallation: { machineId: root.machineId, ...computeMachineInstallationKeyFingerprintsV1({
            installationMlDsa65PublicKey: startRecipient.installationMlDsa65PublicKey, installationXWingPublicKey: startRecipient.installationXWing.publicKey }) },
          metadata: { ...buildScopedSessionBirthMetadata(root.machineId, { ...sessionInput.data, ...crewBirthMemory,
            ...(restrictedStart?.modelSelection ? { modelSelection: restrictedStart.modelSelection } : {}), directory: sessionSpawnAdmission.directory,
            configuredAgent: restrictedStart?.startValues?.agent,
            sessionStartProjectContext: sessionInput.data.projectContext,
            initialSessionRolesV1: input.invocation?.admittedSessionRolesV1,
            initialWorkCapacityLimit: input.copiesSession?.workCapacityLimit,
            ...(sessionMessageCollect === undefined ? {} : { sessionMessageCollect }),
            startSettingsApplied: retainAgentAccountStartSettingsV1(projectSealedSessionStartSettingsV1(
              restrictedStart?.startValues?.sessionStartSettings?.startSettingsApplied, sessionInput.data.startSettings,
            ), agentAccountSettings),
            ...(requesterMemoryDefault === undefined ? {} : { memoryEnabled: requesterMemoryDefault }) }),
            // The person's own devices read here which accounts to lend again.
            ...(startConnectedServices ? { connectedServices: startConnectedServices } : {}),
            ...input.copiesSession?.ownerMetadata }, agentState: null,
          writePolicy: account.admittedWritePolicy,
          encryptionKey: key.encryptionKey, encryptionVariant: key.encryptionVariant,
        });
        if (ownerMetadata.t !== 'encrypted' || !key.dataEncryptionKey) return fail('requester_account_material_unavailable');
        restrictedSessionDataKey = key.encryptionKey;
        restrictedSessionBirth = { sessionId, ownerMetadata, dataEncryptionKey: encodeBase64(key.dataEncryptionKey),
          sessionDataKey: encodeBase64(key.encryptionKey),
          // With Full access the Session acts at the Home as this person, so the sign-in made for that Machine lies in the same box as its key.
          ...(root.sealsRequesterSignIn ? { credentials: await prepareRequesterCredentials(input.credentials, {
            machineId: root.machineId, ownMachine: false, serverHttpBaseUrl: homeUrl, signal: input.signal }) } : {}) };
        // That Machine can't open this Account, so its Agent can use only the Roles this start brings:
        // all of them beside the sign-in, else the one this Session starts with.
        const { roleId } = sessionInput.data;
        if (restrictedStart && (root.sealsRequesterSignIn || roleId)) restrictedStart = { ...restrictedStart,
          startValues: { ...restrictedStart.startValues, roles: await restrictedStart.readRequesterRoles(root.sealsRequesterSignIn ? undefined : roleId) } };
        if (root.sealsRequesterSignIn && restrictedStart?.startValues && input.invocation?.admittedSessionRolesV1?.crew) {
          const { prepareCliRestrictedRunStartContent } = await import('@/session/creation/restrictedSessionStart');
          const capabilityContext = { credentials: input.credentials, serverHttpBaseUrl: homeUrl, serverIdentityId: root.serverIdentityId,
            machineId: root.machineId, signal: input.signal, isCurrent };
          const reads = restrictedStart.requesterAgentReads;
          const { data: startInput } = sessionInput;
          const directory = sessionSpawnAdmission.directory;
          ({ crewStarts, runOwnAgents } = await prepareRetainedCrewRunStartsV1(input.invocation.admittedSessionRolesV1,
            restrictedStart.startValues.roles, startInput.agentTarget, reads, async ({ presetId, roleId, selectTarget }) => {
            const launch = await reads.prepareRunStartEnvironment({ launchProfileId: presetId }, undefined, { roleId });
            if (!launch || !launch.ok) return launch;
            const { launchProfile } = launch.environment;
            if (!launchProfile) return null;
            const target = selectTarget(launchProfile);
            if (!target) return null;
            const { backendTarget, agentTargetKey } = target;
            const { content, omissions } = await prepareCliRestrictedRunStartContent(capabilityContext, reads, {
              backendTarget, cwd: directory.kind === 'path' ? directory.path : undefined, capabilitySelection: launchProfile.capabilitySelection,
            }, launch.crewContent);
            return { agentTargetKey, environment: { ...launch.environment, launchProfile }, content, omissions };
          }));
          if (crewStarts || runOwnAgents) restrictedStart = { ...restrictedStart, startValues: { ...restrictedStart.startValues,
            ...(crewStarts ? { bringsCrewStarts: true } : {}), ...(runOwnAgents ? { bringsRunOwnAgents: true } : {}),
          } };
        }
      } catch (error) {
        return parseActionExecuteFailure(error) ?? fail('requester_account_material_unavailable');
      }
    }
    if (restrictedSpawn) {
      if (!sessionInput?.success || !restrictedStart) return fail('admission_unavailable', 'dispatch.restricted_spawn_recipient');
      // Each account picked for this start, read once as this person and cut to what its mode may lend,
      // before anything starts on the other Machine.
      const picked = readRestrictedSpawnConnectedServiceSelectionV1({ connectedServices: startConnectedServices });
      if (!picked) return fail('invalid_parameters');
      for (const { credential } of picked) {
        const { lendConnectedAccount } = await import('@/daemon/connectedServices/sessionGrants/lendConnectedAccounts');
        const { content } = await lendConnectedAccount({ credentials: input.credentials, serverHttpBaseUrl: homeUrl,
          accountMode: root.accountEncryptionMode ?? 'unknown', signal: input.signal, reads: restrictedStart.requesterAgentReads },
          credential, root.accountId === root.custodianAccountId);
        if ('refusal' in content) return { ...fail(content.refusal), details: { accountName: content.label } };
        lentConnectedServices.push({ credential, open: async () => content });
      }
      const pickedTeam = readRestrictedSpawnTeamSelectionV1({ connectedServices: startConnectedServices,
        teamCredentialBindings: sessionInput.data.teamCredentialBindings, modelSelection: restrictedStart.modelSelection ?? sessionInput.data.modelSelection });
      if (!pickedTeam) return fail('invalid_parameters');
      teamPicks.push(...pickedTeam);
      if (!await isCurrent()) return fail('admission_unavailable', 'dispatch.lent_connected_accounts');
    }
    const restrictedDeploymentCarrier = isRestrictedDeploymentCarrierCodecV1(root);
    const signedForeign = root.accountId !== root.custodianAccountId;
    const sharedCopySource = mode.mode === 'e2ee' && projectOpen?.kind === 'copy_once'
      && root.workspaceSyncAdmission && root.workspaceSyncAdmission.source.custodianAccountId !== root.accountId;
    const prepareDelivery = async (invocation = input.invocation, signal = input.signal): Promise<Exclude<OriginalAccountActionPreparation, null>> => {
      if (signal?.aborted) return fail('cancelled');
      let authorization = signedAuthorization;
      let admittedBody: ExternalActionExecutionAuthorizationRequestV1;
      try {
        const wake = restrictedSpawn ? undefined : authorization.managedFiniteWake;
        const wakeDelivery = wake?.accessClass === 'full'
          ? await checkManagedFiniteWakeInstallationRecipientV1(authorization) : undefined;
        if (wakeDelivery && !wakeDelivery.ok) return projectGuestInstallationRefusalV1(wakeDelivery.reason);
        // A Team Preset's start on such a controller sends no sign-in: its invocation carries this person's Action
        // settings, captured Session defaults and references to secrets. Only the signed admission names one.
        if ((isDelegatedPresetStartV1(root) || (restrictedDeploymentCarrier || plainDeploymentRead && signedForeign)
          && actionId === ACTION_INVOKE_ACTION_ID_V1)
          && !invocation?.requesterPolicy?.actionChoices) {
          const decided = invocation?.requesterPolicy;
          // A controller without the person's sign-in applies their carried Action choices.
          const projected = await projectRequesterPolicy(invocation, true);
          if ('ok' in projected) return projected;
          // An Agent's start was already asked about on this person's computer; that answer stays.
          invocation = decided && projected.requesterPolicy
            ? { ...projected, requesterPolicy: { ...projected.requesterPolicy, approvalRequired: decided.approvalRequired,
              ...(decided.approvedAsk ? { approvedAsk: decided.approvedAsk } : {}) } } : projected;
        }
        const defaults = invocation?.sessionCreationDefaults;
        if (invocation && defaults?.startProvenance?.profileRevision) {
          const version = readMachineSessionStartProvenanceProtocolVersionV1(installedPublication?.operationProtocolCapabilities);
          const startProvenance = projectSessionStartProvenanceForMachineVersionV1(defaults.startProvenance, version ?? 1);
          if (startProvenance !== defaults.startProvenance) {
            invocation = { ...invocation, sessionCreationDefaults: { ...defaults, startProvenance } };
          }
        }
        const controllerCodecMaterial = (admittedPlainScopedDetachedRun ? undefined : controllerMaterial)
          ?? (restrictedDeploymentCarrier || encryptedRestrictedWorkflow ? transportMaterial
            : isDelegatedPresetStartV1(root) ? { type: 'dataKey' as const, machineKey: randomBytes(32) } : undefined);
        if (restrictedDeploymentCarrier && !controllerCodecMaterial) return fail('admission_unavailable', 'dispatch.controller_codec');
        if (plainStartRecipient) {
          if (plainStartRecipient.kind === 'available') {
            const startReads = { credentials: input.credentials, serverHttpBaseUrl: homeUrl, isCurrent, signal: input.signal,
              serverIdentityId: root.serverIdentityId, machineId: root.machineId, custodianAccountId: root.custodianAccountId };
            const { createRequesterAgentReads } = await import('@/session/creation/requesterAgentReads');
            if (root.actionId === WORKFLOW_RUN_START_ACTION_ID_V1 && scopedWorkflowRequest?.success) {
              const { readWorkflowStartContentProbesV1 } = await import('@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1');
              const sources = { request: selectedRepeatRequest ?? scopedWorkflowRequest.data, savedSources: scopedWorkflowSources ?? [] };
              const { prepareCliKeptWorkflowStartContent } = await import('@/session/creation/restrictedSessionStart');
              const placement = workflowPreparation?.project;
              const startContent = await prepareCliKeptWorkflowStartContent({ ...startReads, serverId: root.serverIdentityId },
                createRequesterAgentReads(startReads), readWorkflowStartContentProbesV1({ ...sources,
                  agentTargets: readWorkflowRunSignInNeedsV1(sources).startAgentTargets.values(),
                  cwd: placement?.machineId === root.machineId ? placement.directory : undefined }), false);
              runSignIns = { defaultsByAgentTargetKey: {}, accounts: [], ...workflowChoices?.signIns, ...startContent,
                codingPromptBehaviorV1: workflowChoices?.codingPromptBehaviorV1,
                ...(workflowChoices?.startEnvironments.length ? { startEnvironments: workflowChoices.startEnvironments } : {}),
                ...(workflowChoices?.jobPresetWorkSettings ? { jobPresetWorkSettings: workflowChoices.jobPresetWorkSettings } : {}),
                ...(workflowChoices?.sessionStartRules ? { sessionStartRules: workflowChoices.sessionStartRules } : {}) };
            } else if (root.actionId === REVIEW_START_ACTION_ID_V1) {
              const { readInitialReviewEngineRunSelectionV1 } = await import('@happier-dev/protocol/actions/executor/review/engineRunSelection');
              const choice = readInitialReviewEngineRunSelectionV1(startInput, { allowAttached: requestedRestrictedAttachedReview });
              const { prepareCliRestrictedRunStartContent } = await import('@/session/creation/restrictedSessionStart');
              const prepared = choice && await prepareCliRestrictedRunStartContent(startReads, createRequesterAgentReads(startReads), choice.selection);
              const { readBackgroundRunSignIns } = await import('@/daemon/connectedServices/sessionGrants/lendConnectedAccounts');
              const signIns = choice && plainDetachedNeedsRecipient
                ? await readBackgroundRunSignIns({ ...startReads, accountMode: mode.mode }, choice.selection, root.machineId)
                : plainDetachedProviderSignIns;
              runSignIns = { defaultsByAgentTargetKey: {}, accounts: [], ...signIns,
                codingPromptBehaviorV1: (await readRequesterSettingsSnapshot()).settings.codingPromptBehaviorV1,
                ...(prepared && prepared.content ? { startContent: { kind: 'direct', content: prepared.content } } : {}),
                ...(prepared && prepared.omissions ? { startContentOmissions: prepared.omissions } : {}) };
            } else {
              runSignIns = { defaultsByAgentTargetKey: {}, accounts: [], ...plainDetachedProviderSignIns, ...runSignIns,
                ...(runManagedDefaults ? { managedDefaults: runManagedDefaults } : {}) };
            }
            if (!await isCurrent()) return fail('requester_account_material_unavailable');
            const machineKey = randomBytes(32);
            try {
              authorization = sealManagedControllerActionCodecV1({ authorization, ...plainStartRecipient.recipient,
                material: { type: 'dataKey', machineKey }, backgroundStartMode: 'plain', runSignIns, randomBytes });
            } finally {
              machineKey.fill(0);
            }
          }
        } else if (controllerCodecMaterial) {
          const recipient = startRecipient ?? await readAuthorizationRecipientV1(minted.authorization);
          if (!recipient || authorization.managedFiniteWake) return fail('admission_unavailable', 'dispatch.controller_codec');
          const startsScopedWork = provesScopedRunWork && actionId === EXECUTION_RUN_START_ACTION_ID_V1
            || encryptedReview
            || restrictedWorkflowBirth !== undefined
            || encryptedRestrictedSpawn && signedForeign && invocation?.authority === 'present_user' && invocation.caller.kind === 'host';
          const scopedWorkKeys = startsScopedWork || provesScopedRunWork
            ? await readDetachedWorkKeys(input.credentials, root, !startsScopedWork && workProof.includeHistory) : [];
          if (!startsScopedWork) workProof.includedCurrentKey = scopedWorkKeys.length > 0;
          try {
            // The sealing owner refuses a Home-delivered key its Environment content does not pin.
            const requiresPin = telemetryRead && isTelemetryCollectorKeyPinRequiredV1(authorization.binding);
            const collectorKeyPins = telemetryRead ? await readTelemetryCollectorKeyPins(authorization, { homeUrl, headers,
              credentials: input.credentials, serverIdentityId, ...(input.signal ? { signal: input.signal } : {}) }) : undefined;
            const savedHealthWatcherPin = requiresPin && 'savedHealthWatcher' in telemetryRead
              ? await (await import('@happier-dev/deployments/telemetry')).readSavedHealthWatcherKeyPinV1({
                environmentId: telemetryRead.savedHealthWatcher.environmentId, machineId: root.machineId, installationId: root.installationId,
              }, createTelemetryCollectorKeyPinPorts({ homeUrl, headers, credentials: input.credentials,
                serverIdentityId, ...(input.signal ? { signal: input.signal } : {}) })) : undefined;
            if (requiresPin && !await isCurrent()) return fail('target_unavailable', 'dispatch.collector_key_pin.currentness');
            authorization = sealManagedControllerActionCodecV1({ authorization, material: controllerCodecMaterial,
              ...(startsScopedWork ? { guestWorkKey: scopedWorkKeys[0] } : { guestWorkProofKeys: scopedWorkKeys }),
              accountProofKeys: resolveAccountProofKeys(input.credentials),
              ...(restrictedReadCandidate ? { executorKeyPin: await readOwnSignInPin(root.machineId, installedPublication) }
                : encryptedReview && !scopedReview ? { executorKeyPin: installedPublication && typeof installedPublication.metadata === 'string'
                  ? await readOwnInstalledExecutorKeyPin(installedPublication, input.credentials, mode.mode) : null } : {}),
              ...(collectorKeyPins ? { collectorKeyPins } : {}),
              ...(savedHealthWatcherPin ? { savedHealthWatcherPin } : {}),
              ...(invocation ? { invocation } : {}),
              ...(foreign ? await prepareSyncRows(signal) : {}),
              ...(restrictedSessionBirth ? { restrictedSessionBirth } : {}),
              ...(restrictedReviewBirth ? { restrictedReviewBirth } : {}),
              ...reviewRunner,
              ...((preparesScopedRunStart || scopedRunResume) && runSignIns ? { runSignIns } : {}),
              ...(restrictedWorkflowBirth ? { restrictedWorkflowBirth } : {}),
              ...(encryptedRestrictedSpawn && restrictedStart?.startValues ? { startValues: restrictedStart.startValues } : {}),
              ...recipient, randomBytes });
          } catch (error) {
            const refused = parseActionExecuteFailure(error);
            if (refused) return await settleSync(refused);
            throw error;
          } finally {
            for (const key of scopedWorkKeys) key.fill(0);
          }
        } else if (plainDeploymentRead && transportMaterial && !signedForeign && !invocation) {
          const recipient = await readAuthorizationRecipientV1(minted.authorization);
          if (!recipient) return fail('admission_unavailable', 'dispatch.requester_installation_key');
          authorization = sealExternalActionOwnInstallationInvocationV1({ authorization,
            invocationSecret: transportMaterial.machineKey, randomBytes, ...recipient });
        } else if (!restrictedWorkflow && !restrictedSpawn && !scopedDetachedMachineAction && !admittedPlainScopedDetachedRun
          && (signedForeign || input.invocation || sharedCopySource)) {
          const recipient = startRecipient ?? await readAuthorizationRecipientV1(minted.authorization);
          if (!recipient) return fail('admission_unavailable', 'dispatch.requester_installation_key');
          if (signedForeign && !retainedRequester && !pendingSessionResume) {
            const refusal = await foreignSealRefusal(root.custodianAccountId, encryptedForeignRun || workflowRunBirth !== undefined);
            if (refusal) return refusal;
          }
          // An Agent's start never takes the person's sign-in to somebody else's computer.
          if (signedForeign && input.startsWithoutSignIn) return { ...fail('requester_account_material_unavailable', 'dispatch.start_without_sign_in'),
            error: "Your Agent can't start with this Preset, because its computer would need your Account sign-in. You can start it yourself in the app." };
          // A foreign custodian's content is not ours to open; its delivered keys stay Home-vouched (docs/encryption.md).
          if (sealSavedDescribe) {
            const sealed = await sealSavedDescribe(authorization, recipient, invocation, signal);
            if ('ok' in sealed) return sealed;
            authorization = sealed;
          } else {
            const { binding: root } = authorization;
            // Where nothing takes the sign-in, the Home makes none and the person's device list names none.
            const refusal = readRestrictedRequesterAccountRefusalV1(root, 'account_credentials');
            if (refusal) return refusal;
            const credentials = await prepareRequesterCredentials(input.credentials, {
              machineId: root.machineId, ownMachine: !signedForeign, serverHttpBaseUrl: homeUrl, signal });
            const providerStorage = invocation?.selectedProviderConnection ? undefined : requesterStorage;
            const sourceConnectionId = providerStorage && requesterProviderConnectionReaderV1(actionId)?.(input.input);
            if (providerStorage && sourceConnectionId) {
              if (!invocation?.requesterPolicy) return fail('admission_unavailable', 'dispatch.requester_policy');
              const { readCliProviderConnectionsCatalogForInvocation } = await import('@/providers/settings/catalogStore');
              const snapshot = await phase('provider_catalog', () => readCliProviderConnectionsCatalogForInvocation({
                credentials: input.credentials, serverHttpBaseUrl: homeUrl, authorizationHeaders: headers, storage: providerStorage, signal,
              }));
              signal?.throwIfAborted();
              if (!await isCurrent()) return fail('target_unavailable', 'dispatch.provider_catalog.currentness');
              const selection = selectProviderConnectionForActionV1({
                snapshot, connectionId: sourceConnectionId, machineId: root.machineId, input: input.input,
              });
              if (!selection.ok) return { ...fail(selection.error.code), failureCause: selection.error.failureCause };
              const { readSavedSecretValueForSelectedProvider } = await import('@/providers/settings/selectedProviderCredentials');
              const selectedProviderConnection = await phase('provider_credentials', () => openSelectedProviderCredentialsV1(
                selection, ref => readSavedSecretValueForSelectedProvider(ref, {
                  credentials: input.credentials, serverHttpBaseUrl: homeUrl, signal })));
              signal?.throwIfAborted();
              if (!await isCurrent()) return fail('target_unavailable', 'dispatch.provider_credentials.currentness');
              invocation = { ...invocation, selectedProviderConnection };
            }
            const executorKeyPin = signedForeign ? undefined : await readOwnSignInPin(root.machineId, installedPublication);
            const syncRows = signedForeign || sharedCopySource ? await prepareSyncRows(signal) : undefined;
            const startsScopedWork = provesScopedRunWork && actionId === EXECUTION_RUN_START_ACTION_ID_V1
              || workflowRunBirth !== undefined;
            const scopedWorkKeys = startsScopedWork || provesScopedRunWork
              ? await readDetachedWorkKeys(input.credentials, root, !startsScopedWork && workProof.includeHistory) : [];
            if (!startsScopedWork) workProof.includedCurrentKey = scopedWorkKeys.length > 0;
            try {
              const sealInput = { authorization, executorKeyPin,
              ...(startsScopedWork ? { guestWorkKey: scopedWorkKeys[0] } : { guestWorkProofKeys: scopedWorkKeys }),
              ...syncRows,
              ...(syncRows?.workspaceSyncRows ? { workspaceSyncOpenInput: input.input } : {}),
              ...(!signedForeign || syncRows?.workspaceSyncRows ? { accountProofKeys: resolveAccountProofKeys(input.credentials) } : {}),
              credentials, purpose: { kind: 'external_action' as const }, ...(transportMaterial ? { transportMaterial } : {}),
              ...(workflowRunBirth ? { workflowRunBirth,
                ...(scopedWorkflowSources?.length ? { workflowRunSources: scopedWorkflowSources } : {}),
                ...(replaySourceKey ? { workflowReplaySourceKey: replaySourceKey } : {}),
              } : {}),
              ...(runSignIns ? { runSignIns } : {}), ...(reviewRunKey ? { reviewRunKey } : {}),
              ...(roundRoles ? { reviewRoles: roundRoles } : {}),
              ...(invocation ? { invocation } : {}),
              ...recipient, randomBytes };
              authorization = startRecipient ? sealVerifiedActionDeliveryV1({ ...sealInput, ...startRecipient })
                : sealExternalActionRequesterAccountContextV1(sealInput);
            } finally {
              for (const key of scopedWorkKeys) key.fill(0);
            }
          }
        }
        if (wake && !(wake.accessClass === 'full' && wake.controllerUsesInstalledSignIn)) {
          const wakeController = wake.target.controller;
          if (!wakeController) return fail('admission_unavailable', 'dispatch.wake_controller');
          // Delegated enrollment can admit the controller even when it is absent from the guest's inventory.
          if (wake.requesterCredentialDisclosure && input.credentials.credentialProvenance === 'api_token') {
            return fail('requester_account_material_unavailable');
          }
          const purpose = { kind: 'managed_finite_wake', target: wake.target } as const;
          const ownMachine = readManagedFiniteWakeControllerOwnerAccountIdV1(authorization) === authorization.binding.accountId;
          const credentials = await prepareRequesterCredentials(input.credentials, { machineId: wakeController.machineId,
            ownMachine, serverHttpBaseUrl: homeUrl, signal });
          const executorKeyPin = ownMachine ? await readOwnSignInPin(wakeController.machineId, null) : undefined;
          const wakeSealInput = { authorization, purpose, credentials, executorKeyPin, randomBytes,
            ...(wake.requesterCredentialDisclosure ? {} : { accountProofKeys: resolveAccountProofKeys(input.credentials) }) };
          authorization = wakeDelivery?.ok
            ? sealVerifiedActionDeliveryV1({ ...wakeSealInput, ...await loadInstallationRecipientV1(wakeDelivery.verified) })
            : sealExternalActionRequesterAccountContextV1({ ...wakeSealInput, ...await loadInstallationKeysV1(wake) });
        }
        admittedBody = ExternalActionExecutionAuthorizationRequestV1Schema.parse({ v: 1, machineId: destinationId, envelope,
          executionAuthorization: authorization });
      } catch (error) { return await settleSync(projectRequesterSealFailure(error, signal)); }
      const deliveryHeaders = signUsageRequest
        ? await signUsageRequest(`${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${actionId}`, admittedBody) : headers;
      if (!deliveryHeaders) return fail('admission_unavailable', 'dispatch.usage_collector_signature');
      return { deliver: () => {
        const surface = invocation?.surface === 'cli' && invocation.caller.kind === 'host' && !input.requesterCustody
          ? 'cli' : invocation?.surface === 'agent' ? 'agent' : null;
        const deliver = () => deliverExternalActionRequest({ actionId, serverHttpBaseUrl: homeUrl, body: admittedBody, envelope, headers: deliveryHeaders,
          describeOfflineReceiver: () => describeOfflineReceiver(destinationId, signal),
          ...(material ? { material } : {}), ...(binding ? { binding } : {}),
          ...(signal ? { signal } : {}), isCurrent,
          ...(surface ? { onIssued: () => {
            const notice = { credentials: input.credentials, serverBaseUrl: homeUrl, surface } as const;
            const wake = authorization.managedFiniteWake;
            if (signedForeign && authorization.requesterAccountContext && !controllerMaterial && !sealSavedDescribe && !restrictedDeploymentCarrier
              && !plainRestrictedStart && !isDelegatedPresetStartV1(root)) {
              reportRequesterMachineUse({ ...notice, machineId: destinationId, readMachineName: () => readMachineName(destinationId, signal),
                owner: access?.custodian?.displayName || null });
            } else if (restrictedSpawn && surface === 'cli') {
              // The line says whether the person's own scoped start brought a sign-in; an Agent's start leaves the notice for the app, as before.
              if (foreign) reportRequesterMachineUse({ ...notice, machineId: destinationId, readMachineName: () => readMachineName(destinationId, signal),
                owner: access?.custodian?.displayName || null, startsScoped: true, sendsSignIn: root.sealsRequesterSignIn === true });
              if (restrictedStart?.connectedServices && sessionInput?.success && sessionInput.data.connectedServices === undefined) {
                reportDefaultAccountUse(restrictedStart.connectedServices);
              }
            }
            if (wake?.target.controller && wake.requesterCredentialDisclosure) {
              const controllerId = wake.target.controller.machineId;
              reportRequesterMachineUse({ ...notice, machineId: controllerId, readMachineName: () => readMachineName(controllerId, signal),
                owner: wake.requesterCredentialDisclosure.displayName || null });
            }
          } } : {}) });
        const wakeTarget = authorization.managedFiniteWake?.target;
        const deliverToMachine = () => input.observeManagedWake && wakeTarget?.controller
          ? input.observeManagedWake({ ...wakeTarget, controller: wakeTarget.controller }, deliver) : deliver();
        const delivered = input.withMachineDelivery ? input.withMachineDelivery(authorization, deliverToMachine) : deliverToMachine();
        if (!restrictedSpawn || !installationRecipient) return delivered.then(settleSync);
        return delivered.then(async result => {
          if (!result.ok) return result;
          const receipt = answerReader(SessionSpawnNewResultV1Schema).safeParse(result.result);
          if (!receipt.success || receipt.data.type !== 'pending' || receipt.data.outcome !== 'accepted' || !receipt.data.sessionId) return result;
          const sessionId = receipt.data.sessionId;
          const checkCurrent = async () => {
            signal?.throwIfAborted();
            if (!await isCurrent()) throw new Error('Requester Account binding changed');
          };
          try {
            await checkCurrent();
            const overlay = restrictedStart?.secretReferenceOverlay;
            const selection = overlay ? readRestrictedSpawnSavedSecretSelectionV1(overlay) : [];
            const startSecrets = restrictedStart?.secretEnvironment;
            const startSkills = restrictedStart?.startSkills;
            const startProject = restrictedStart?.startProject;
            if (!selection) throw new Error('Expected revision-pinned Saved Secrets for the installed Session');
            const { withExactSavedSecretResourcesForOperation } = await import('@/settings/secrets/savedSecretCatalogRead');
            const readSelectedMaterials = () => withExactSavedSecretResourcesForOperation({
              credentials: input.credentials, serverHttpBaseUrl: homeUrl, signal,
              resources: selection.map(({ credential }) => ({
                resourceId: credential.resourceId, expectedRevision: credential.resourceRevision,
              })),
              isCurrent: () => !signal?.aborted,
            }, materials => materials);
            let selectedMaterials: ReturnType<typeof readSelectedMaterials> | undefined;
            await publishRestrictedSpawnSessionV1({
              authorization, installation: installationRecipient, sessionId,
              dataKey: restrictedSessionDataKey, createSessionCipher: createSessionDataKeyCipher, randomBytes, checkCurrent,
              teamCredentialBindings: teamPicks.map(({ pick }) => pick),
              selected: [...selection.map(({ credential }) => ({ credential, open: async () => {
                await checkCurrent();
                // Start after the publication owner has accepted the recipient and any Team picks.
                const material = (await (selectedMaterials ??= readSelectedMaterials())).get(credential.resourceId);
                await checkCurrent();
                return material ? { kind: 'savedSecret' as const, value: material.value } : null;
              } })), ...(startSecrets || crewStarts || runOwnAgents ? [{ credential: { kind: 'startEnvironment' as const },
                open: async () => ({ kind: 'startEnvironment' as const, values: startSecrets ?? {}, crewStarts, runOwnAgents }) }] : []),
              ...(startSkills ? [{ credential: { kind: 'startSkills' as const },
                open: async () => ({ kind: 'startSkills' as const, skills: [...startSkills] }) }] : []),
              ...(startProject ? [{ credential: { kind: 'startProject' as const },
                open: async () => ({ kind: 'startProject' as const, project: startProject }) }] : []),
              ...lentConnectedServices, ...teamPicks.flatMap(({ direct }) => direct ? [direct] : []).map(({ credential, use }) => ({ credential, open: async () => {
                await checkCurrent();
                const { createRequesterTeamCredentialDirectMaterialClient } = await import('@/daemon/connectedServices/directMaterial/teamCredentialDirectMaterialClient');
                const teamMaterial = createRequesterTeamCredentialDirectMaterialClient({ credentials: input.credentials,
                  serverHttpBaseUrl: homeUrl, readAccountEncryptionMode: async () => root.accountEncryptionMode ?? 'unknown' });
                const opened = await teamMaterial.open({ teamId: credential.teamId, resourceId: credential.resourceId,
                  consumer: { kind: 'session' as const, sessionId }, ...use, ...(signal ? { signal } : {}) });
                await checkCurrent();
                if (opened.ok) return { kind: 'teamCredential' as const, payload: opened.payload };
                if ('operationError' in opened) {
                  const { teamDirectMaterialOperationFailure } = await import('@/daemon/connectedServices/purposeBindings/teamDirectMaterialAdmission');
                  throw teamDirectMaterialOperationFailure(opened.operationError, credential.resourceId);
                }
                throw new PluginError({ code: teamCredentialRefusalCodeV1(opened.reason), message: 'Shared credential material is unavailable' });
              } }))],
              request: async (method, path, body, publicationHeaders) => {
                const response = await axios[method === 'POST' ? 'post' : 'put']<unknown>(`${homeUrl}${path}`, body, {
                  headers: { ...deliveryHeaders, ...publicationHeaders }, signal, maxRedirects: 0, validateStatus: () => true,
                });
                return { status: response.status, ok: response.status === 200, body: response.data };
              },
            });
          } catch (error) {
            signal?.throwIfAborted();
            return { ...projectRestrictedSpawnPublicationFailureV1(error, sessionId), requestId: root.requestId };
          }
          // A caller that asked for the receipt itself (the composer, a Workflow startup) joins it; for every other
          // caller the receipt only let this side publish, so join the start's operation and return its final result.
          if (sessionInput?.success && sessionInput.data.observeSessionCommit === true) return result;
          const unavailable = { ok: false, errorCode: 'action_operation_result_unavailable', error: 'action_operation_result_unavailable' } as const;
          const address = receipt.data.operation;
          const operation = address ? readRequesterOperationRequestV1(ACTION_OPERATION_GET_ACTION_ID_V1,
            { ...address, serverId: serverIdentityId, waitForTerminal: true }) : null;
          if (!address || !operation) return unavailable;
          const joined = await executeOriginalAccountRequesterOperation({ operation, requestId: randomUUID(),
            readExecutorMachine: input.readExecutorMachine, credentials: input.credentials, serverIdentityId,
            serverHttpBaseUrl: homeUrl, authority: input.authority, isCurrent, ...(signal ? { signal } : {}) });
          if (!joined?.ok) return joined ?? unavailable;
          const found = ActionOperationGetV1ResponseSchema.safeParse(joined.result);
          if (!found.success || found.data.kind !== 'found' || found.data.operation.operationId !== address.operationId
            || found.data.operation.actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1) return unavailable;
          return readActionOperationTerminalResultV1(found.data.operation) ?? unavailable;
        });
      } };
    };
    if (pendingSessionResume) return prepareDelivery();
    const deliver = async (invocation = input.invocation, signal = input.signal): Promise<ActionExecuteResult> => {
      const prepared = await prepareDelivery(invocation, signal);
      const result = 'deliver' in prepared ? await prepared.deliver() : prepared;
      const runs = approvedAction ?? { actionId, input: input.input };
      if (!result.ok || !foreign || input.target.kind !== 'machine' || !isProjectWorkspaceSyncOpenActionV1(runs.actionId)) return result;
      return await (await import('@/workspaces/activation/projectRequestDevice')).saveProjectRequestRowsOnDevice(result, runs.actionId, {
        credentials: input.credentials, serverId: serverIdentityId, serverHttpBaseUrl: homeUrl, machineId: input.target.machineId });
    };
    if (managedAdmission?.actionId === MANAGED_EXEC_ACTION_ID_V1 && foreign && controllerMaterial
      && !input.invocation?.presentUserConfirmation && input.reviewManagedExecOnRequester) {
      return await input.reviewManagedExecOnRequester(deliver);
    }
    return await deliver();
  }
  return { deliver: () => deliverExternalActionRequest({ actionId, serverHttpBaseUrl: homeUrl, body, envelope, headers,
    ...(receiverMachineId ? { describeOfflineReceiver: () => describeOfflineReceiver(receiverMachineId) } : {}),
    ...(material ? { material } : {}), ...(binding ? { binding } : {}),
    ...(input.signal ? { signal: input.signal } : {}), isCurrent }).then(settleSync) };
}

/** A Session Agent's Action for another person's computer: the calling Session's own computer reads what it allows. */
export async function projectSessionActionRequesterInvocation(input: Readonly<{
  actionId: ActionId;
  actionInput: unknown;
  context: ActionExecutorContext;
  binding: ExternalActionExecutionAuthorizationV1['binding'];
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
}>): Promise<ActionExecuteFailure | ExternalActionRequesterInvocationV1 | undefined> {
  const { actionId, context, binding, credentials } = input;
  const { signal, approvalProfileId } = context;
  const caller = context.actionCaller;
  if (caller?.kind !== 'session' || !('authentication' in binding)) return undefined;
  const fail = (): ActionExecuteFailure => ({ ok: false, errorCode: 'approval_context_unavailable',
    error: 'approval_context_unavailable', effectAttempted: false });
  try {
    return await runWithServerHttpBaseUrl(input.serverHttpBaseUrl, async () => {
      const [{ bootstrapAccountSettingsContext }, { createActionSettingsProvider }, { loadSessionApprovalConsentsV1 }] = await Promise.all([
        import('@/settings/accountSettings/bootstrapAccountSettingsContext'), import('@/settings/actionsSettingsProvider'),
        import('@happier-dev/protocol/actions/sessionApprovalConsentsV1')]);
      const [snapshot, approvalProfile, consents] = await Promise.all([
        bootstrapAccountSettingsContext({ credentials, refresh: 'force', publication: 'invocation', mode: 'blocking',
          allowCacheFallback: false, expectedAccountEncryptionMode: 'e2ee', honorAccountSettingsModeEnv: false, ...(signal ? { signal } : {}) }),
        approvalProfileId ? createActionSettingsProvider({ scopeKey: resolveAccountSettingsScopeKey(credentials), credentials })
          .readApprovalProfile!(approvalProfileId, signal) : undefined,
        loadSessionApprovalConsentsV1(createCredentialedAccountArtifactStore(credentials), caller.sessionId, signal),
      ]);
      if (snapshot.source !== 'network') return fail();
      return projectExternalActionRequesterInvocationV1({ actionId, target: binding.target, authentication: { kind: binding.authentication.kind },
        account: { accountId: binding.accountId, serverId: binding.serverIdentityId, serverIdentityId: binding.serverIdentityId },
        context: { ...context, surface: 'agent', authority: 'account_automation', ...(approvalProfile ? { approvalProfile } : {}),
          sessionApprovalConsents: { sessionId: caller.sessionId, rows: consents?.rows ?? [] } },
        requesterPolicy: { requestId: binding.requestId, input: input.actionInput,
          settings: snapshot.settings.actionsSettingsV1, settingsVersion: snapshot.settingsVersion, settingsWithheld: true },
      }) ?? fail();
    });
  } catch (error) {
    signal?.throwIfAborted();
    return parseActionExecuteFailure(error) ?? fail();
  }
}

/**
 * A Home-minted root whose receiver is another Machine and has no RPC binding
 * re-enters Home's admitted-root relay, the same ingress UI and CLI roots use.
 * Home re-admits it at presentation and the receiver verifies it again; this
 * only carries the signed root and its exact envelope. A Session's collector read crosses to
 * another person's Machine with its one-request codec, never the requester's credentials.
 */
export async function deliverAdmittedExternalActionRoot(input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1;
  envelope: ExternalActionRequestEnvelope;
  /** Decoded Action input so requester content demand uses the spec's canonical predicate. */
  actionInput?: unknown;
  /** Called by the originating Session's qualified Action gate after admission. */
  admittedSessionCollector?: Readonly<{ installationId: string; privateKey: ExternalActionMachineRequestSigningKey }>;
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  signal?: AbortSignal;
  isCurrent(): Promise<boolean>;
}>): Promise<ActionExecuteResult> {
  const fail = (errorCode: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode, effectAttempted: false });
  const root = input.authorization.binding;
  if (!('authentication' in root)) return fail('admission_unavailable');
  const telemetryRead = root.telemetryCollectorCodec === true;
  const source = readForeignSessionCollectorRelaySourceV1(root);
  const admittedCollector = input.admittedSessionCollector;
  const collectorOrigin = admittedCollector && source?.installationId === admittedCollector.installationId
    ? root.sessionActionOrigin : undefined;
  if (admittedCollector && !collectorOrigin) return fail('approval_context_unavailable');
  if (!isExternalActionHomeRelayAccountEligible(root)) return fail('target_unavailable');
  const homeUrl = normalizeServerHttpBaseUrl(input.serverHttpBaseUrl);
  const headers = { Authorization: `Bearer ${input.credentials.token}`, 'Content-Type': 'application/json',
    [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' };
  const invocationMaterial = telemetryRead || root.restrictedReviewStartCodec ? sessionInvocationTransportMaterial.get(input.envelope) : undefined;
  if (root.restrictedReviewStartCodec && (!invocationMaterial || !input.authorization.requesterAccountContext)) return fail('content_unavailable');
  const telemetryMaterial = telemetryRead ? invocationMaterial : undefined;
  const accountMaterial = input.envelope.v === 2 && !invocationMaterial ? resolveCliAccountScopedCryptoMaterial(input.credentials) : null;
  if (input.envelope.v === 2 && !accountMaterial && !invocationMaterial) return fail('content_unavailable');
  const material = invocationMaterial ?? (accountMaterial ? projectExternalActionAccountMaterialV2(accountMaterial) : undefined);
  const actionInput = input.actionInput !== undefined
    ? input.actionInput : input.envelope.v === 1 ? input.envelope.input : undefined;
  // A Session's plugin child runs under the requester's own Account selection on the receiving Machine.
  const consumesRequesterAccountContent = !telemetryRead && !root.restrictedReviewStartCodec && (root.sessionPluginChild !== undefined
    || doesExternalActionConsumeRequesterAccountContentV1({ actionId: root.actionId, input: actionInput, target: root.target }));
  const existingRequesterAccountContext = consumesRequesterAccountContent
    ? input.authorization.requesterAccountContext : undefined;
  if (existingRequesterAccountContext && existingRequesterAccountContext.installationId !== root.installationId) {
    return fail('target_unavailable');
  }
  let authorization: ExternalActionExecutionAuthorizationV1 = {
    v: 1,
    token: input.authorization.token,
    binding: root,
    ...(root.restrictedReviewStartCodec && input.authorization.requesterAccountContext
      ? { requesterAccountContext: input.authorization.requesterAccountContext } : {}),
    ...(existingRequesterAccountContext ? { requesterAccountContext: existingRequesterAccountContext } : {}),
  };
  if (consumesRequesterAccountContent && !existingRequesterAccountContext) {
    const seal = input.authorization.requesterAccountProjection?.sealRequesterAccountContext;
    if (!seal) return fail('requester_account_material_unavailable');
    const installed = await readExternalActionInstalledMachineResult({
      serverHttpBaseUrl: homeUrl,
      machineId: root.machineId,
      headers: { Authorization: `Bearer ${input.credentials.token}` },
      ...(input.signal ? { signal: input.signal } : {}),
    });
    if (!installed.ok || installed.machine.installationId !== root.installationId
      || !installed.machine.installationMlDsa65PublicKey || !installed.machine.installationXWingPublicKey
      || installed.machine.access?.custodian?.accountId && installed.machine.access.custodian.accountId !== root.custodianAccountId) {
      return fail('target_unavailable');
    }
    if (!await input.isCurrent()) return fail('target_unavailable');
    try {
      let executorKeyPin: Awaited<ReturnType<typeof readOwnInstalledExecutorKeyPin>>;
      if (root.custodianAccountId === root.accountId) {
        const accountMode = root.accountEncryptionMode ?? input.authorization.requesterAccountProjection?.accountEncryptionMode;
        if (accountMode === undefined) return fail('content_unavailable');
        executorKeyPin = accountMode === 'e2ee' ? await readOwnSignInExecutorKeyPin({ credentials: input.credentials,
          homeId: root.serverIdentityId, readMachine: async () => installed.machine,
          readCurrentness: () => fetchAccountEncryptionCurrentness({ token: input.credentials.token, credentials: input.credentials,
            serverBaseUrl: homeUrl, signal: input.signal }) }) : undefined;
        if (executorKeyPin === undefined) executorKeyPin = await readOwnInstalledExecutorKeyPin(installed.machine, input.credentials, accountMode);
      }
      const sealed = await seal({
        authorization,
        purpose: { kind: 'external_action' },
        ...await loadInstallationKeysV1({ installationMlDsa65PublicKey: installed.machine.installationMlDsa65PublicKey,
          installationXWingPublicKey: installed.machine.installationXWingPublicKey }),
        ...(executorKeyPin !== undefined ? { executorKeyPin } : {}),
      });
      if (!sealed?.requesterAccountContext || sealed.token !== input.authorization.token) {
        return fail('admission_unavailable');
      }
      if (!await input.isCurrent()) return fail('target_unavailable');
      authorization = {
        v: 1,
        token: sealed.token,
        binding: sealed.binding,
        requesterAccountContext: sealed.requesterAccountContext,
      };
    } catch (error) {
      return projectRequesterSealFailure(error, input.signal);
    }
  }
  if (telemetryMaterial) {
    const recipient = await readAuthorizationRecipientV1(input.authorization);
    if (!recipient) return fail('admission_unavailable');
    try {
      const collectorKeyPins = await readTelemetryCollectorKeyPins(authorization, { homeUrl, headers, credentials: input.credentials,
        serverIdentityId: root.serverIdentityId, ...(input.signal ? { signal: input.signal } : {}) });
      if (!await input.isCurrent()) return fail('target_unavailable');
      authorization = sealManagedControllerActionCodecV1({ authorization, material: telemetryMaterial,
        accountProofKeys: resolveAccountProofKeys(input.credentials),
        ...(collectorOrigin ? { invocation: {
          surface: 'agent', authority: 'account_automation', caller: collectorOrigin.caller,
          requesterPolicy: { actionId: ACTION_INVOKE_ACTION_ID_V1, requestId: root.requestId, approvalRequired: false },
        } } : {}),
        ...(collectorKeyPins ? { collectorKeyPins } : {}),
        ...recipient, randomBytes });
    } catch (error) { return projectRequesterSealFailure(error, input.signal); }
  }
  const body = ExternalActionExecutionAuthorizationRequestV1Schema.parse({ v: 1, machineId: root.machineId,
    envelope: input.envelope, executionAuthorization: authorization });
  const deliveryHeaders = admittedCollector ? { 'Content-Type': 'application/json',
    [AUTHORITY_CEILING_HEADER_V1]: 'account_automation', ...createExternalActionAuthorizedRequestHeaders({
    authorization, effectActionId: root.actionId, target: root.target, installationId: admittedCollector.installationId,
    method: 'POST', path: `${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${root.actionId}`, body, privateKey: admittedCollector.privateKey,
  }) } : headers;
  return await deliverExternalActionRequest({ actionId: root.actionId,
    serverHttpBaseUrl: homeUrl, body, envelope: input.envelope, headers: deliveryHeaders,
    ...(material ? { material, binding: { serverIdentityId: root.serverIdentityId, accountId: root.accountId,
      authentication: { kind: root.authentication.kind, tokenEpoch: root.authentication.tokenEpoch },
      actionId: root.actionId, requestId: root.requestId, target: root.target } } : {}),
    ...(input.signal ? { signal: input.signal } : {}), isCurrent: input.isCurrent });
}

export function createExternalActionMachineRpcExecution(input: Readonly<{
  context: ActionExecutorContext | undefined;
  effectActionId: string;
  installationId: string;
  method: string;
  requestId?: string;
  params?: unknown;
  workspaceSyncSourceRouting?: import('@happier-dev/protocol/socketRpc').WorkspaceSyncSourceRoutingV1;
  workspaceSyncSourceWriterTargetRouting?: WorkspaceSyncSourceWriterTargetRoutingV1;
  workspaceSyncSeedRouting?: import('@happier-dev/protocol/socketRpc').WorkspaceSyncSeedRoutingV1;
  deploymentChildRouting?: DeploymentChildRoutingV1;
  deploymentChildExecution?: WorkspaceSyncSourceExecutionV1;
  deploymentArchiveOrigin?: DeploymentArchiveOriginForHost;
  managedAdmission?: ExternalActionMachineRpcExecutionV1['managedAdmission'];
  privateKey: ExternalActionMachineRequestSigningKey;
}>): ExternalActionMachineRpcExecutionV1 | null {
  const authorization = input.context?.externalActionExecutionAuthorization;
  const target = input.context?.externalActionTarget;
  if (!authorization || !target || !input.requestId) return null;
  if (authorization.binding.actionId === PROJECT_SETUP_SET_ACTION_ID_V1) {
    const root = input.context?.projectSetupSetRootInput;
    const method = input.method.slice(input.method.indexOf(':') + 1);
    if (!root || target.kind !== 'machine' || target.machineId !== root.workspace.machineId
      || readProjectSetupSetChildRpcEffectV1(authorization.binding.actionId, method) !== input.effectActionId
      || !isProjectSetupSetChildInputV1(root, input.effectActionId, input.params, authorization.binding.serverIdentityId)) return null;
  }
  const effectActionId = ExternalActionActionIdV1Schema.parse(input.effectActionId);
  const admittedChild = readHostAdmittedReviewedChildHttpProofV1(input.context);
  const reviewedChild = admittedChild?.actionId === effectActionId
    || readDeploymentReferenceServiceListEnvironmentIdV1(authorization.binding, effectActionId, admittedChild)
    ? admittedChild : undefined;
  const root = authorization.binding;
  const { invocationTransportKey, ...forwardableAuthorization } = authorization;
  const exactInstallation = input.installationId === root.installationId && input.method.startsWith(`${root.machineId}:`)
    && (!input.deploymentChildRouting || input.deploymentChildRouting.installationId === root.installationId);
  let wireAuthorization = invocationTransportKey && !exactInstallation ? forwardableAuthorization : authorization;
  // This proof is for the sealer. An older installation reads the RPC carrier exactly.
  if (wireAuthorization.installationRecipient?.installationKeySelfBindingV1 !== undefined) {
    const { installationKeySelfBindingV1: _selfBinding, ...installationRecipient } = wireAuthorization.installationRecipient;
    wireAuthorization = { ...wireAuthorization, installationRecipient };
  }
  return {
    v: 1,
    authorization: wireAuthorization,
    effectActionId,
    target,
    installationId: input.installationId,
    ...(reviewedChild ? { reviewedChild } : {}),
    ...(input.managedAdmission ? { managedAdmission: input.managedAdmission } : {}),
    ...(input.deploymentChildRouting ? { deploymentChildRouting: input.deploymentChildRouting } : {}),
    ...(input.deploymentChildExecution ? { deploymentChildExecution: createDeploymentChildExecutionProofV1(input.deploymentChildExecution, input.deploymentArchiveOrigin) } : {}),
    machineSignature: signExternalActionMachineRpcRequestV1({
      authorizationToken: authorization.token,
      requesterAccountContext: authorization.requesterAccountContext,
      effectActionId,
      target,
      installationId: input.installationId,
      ...(reviewedChild ? { reviewedChild } : {}),
      event: SOCKET_RPC_EVENTS.CALL,
      method: input.method,
      requestId: input.requestId,
      ...(input.params === undefined ? {} : { params: input.params }),
      ...(input.managedAdmission ? { managedAdmission: input.managedAdmission } : {}),
      ...(input.workspaceSyncSourceRouting ? { workspaceSyncSourceRouting: input.workspaceSyncSourceRouting } : {}),
      ...(input.workspaceSyncSourceWriterTargetRouting ? { workspaceSyncSourceWriterTargetRouting: input.workspaceSyncSourceWriterTargetRouting } : {}),
      ...(input.workspaceSyncSeedRouting ? { workspaceSyncSeedRouting: input.workspaceSyncSeedRouting } : {}),
      ...(input.deploymentChildRouting ? { deploymentChildRouting: input.deploymentChildRouting } : {}),
      ...(input.deploymentChildExecution ? { deploymentChildExecution: input.deploymentChildExecution } : {}),
      ...(input.deploymentArchiveOrigin ? { deploymentArchiveOrigin: input.deploymentArchiveOrigin } : {}),
      privateKey: input.privateKey,
    }, signCliMachineInstallationMessage),
  };
}

/**
 * Original Session, exact handoff custody or the reviewed Move SOURCE may forward its Home-admitted request.
 * This uses the source key, while the signed bytes still name the actual
 * destination installation. It is never a destination-signature fallback.
 * `signer` names the calling installation: the original Session host is the
 * source of its own forwarded root even when the root also has a child forwarder.
 */
export function readExternalActionSourceMachineRpcSigner(
  authorization: ExternalActionExecutionAuthorizationV1,
  signer?: Readonly<{ machineId: string; installationId: string }>,
): Readonly<{ machineId: string; installationId: string }> | null {
  const parsed = ExternalActionExecutionAuthorizationV1Schema.safeParse(authorization);
  if (!parsed.success) return null;
  const binding = parsed.data.binding;
  const admission = binding.handoffAdmission;
  if (binding.handoffContinuation || binding.handoffPreflight) {
    if (!admission || !(binding.machineId === admission.sourceMachineId && binding.installationId === admission.sourceInstallationId
      || binding.machineId === admission.targetMachineId && binding.installationId === admission.targetInstallationId)) return null;
    return { machineId: admission.sourceMachineId, installationId: admission.sourceInstallationId };
  }
  const sessionSource = 'authentication' in binding && binding.sessionActionOrigin ? binding.sessionActionSource : undefined;
  // The stopped reset-credit root names the exact Session and its installed Machine.
  // When the source is that installation, sign as the root recipient.
  if (binding.actionId === SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.consumeResetCredit
    && binding.target.kind === 'session' && sessionSource?.machineId === binding.machineId
    && sessionSource.installationId === binding.installationId) return null;
  if (sessionSource && signer?.machineId === sessionSource.machineId
    && signer.installationId === sessionSource.installationId) return sessionSource;
  if ((binding.actionId === 'session.spawn_new' || binding.actionId === 'projects.service.relocate' || binding.actionId === 'discussion.second_opinion.start'
    || readManagedWorkflowProjectFilesPlacementV1(binding)
    || binding.actionId === PROJECT_SETUP_SET_ACTION_ID_V1
    || isSessionStopChildRootV1(binding.actionId) || (binding.deploymentChildRoot === true)
    || isMachineSetupPlanRpcChildV1({ rootActionId: binding.actionId, effectActionId: 'machines.setup.plan', method: RPC_METHODS.MACHINE_SETUP_PLAN })) && binding.target.kind === 'machine'
    && binding.target.machineId === binding.machineId) return { machineId: binding.machineId, installationId: binding.installationId };
  if ('authentication' in binding && binding.sessionActionOrigin && binding.sessionActionSource) {
    return binding.sessionActionSource;
  }
  return null;
}

export function createExternalActionSourceMachineRpcExecution(input: Readonly<{
  context?: ActionExecutorContext;
  authorization: ExternalActionExecutionAuthorizationV1;
  effectActionId: string;
  target: ExternalActionTargetV1;
  sourceMachineId: string;
  sourceInstallationId: string;
  method: string;
  requestId?: string;
  params?: unknown;
  deploymentChildRouting?: DeploymentChildRoutingV1;
  managedAdmission?: ExternalActionMachineRpcExecutionV1['managedAdmission'];
  privateKey: ExternalActionMachineRequestSigningKey;
}>): ExternalActionMachineRpcExecutionV1 | null {
  const parsed = ExternalActionExecutionAuthorizationV1Schema.safeParse(input.authorization);
  if (!parsed.success) return null;
  const binding = parsed.data.binding;
  const source = readExternalActionSourceMachineRpcSigner(parsed.data,
    { machineId: input.sourceMachineId, installationId: input.sourceInstallationId });
  // The original Session host delivers its own admitted spawn to the selected Machine.
  const sessionSourceRoot = binding.sessionActionSource?.machineId === input.sourceMachineId
    && binding.machineId !== input.sourceMachineId && input.effectActionId === binding.actionId;
  const stopChild = isSessionStopChildV1({ rootActionId: binding.actionId,
    effectActionId: input.effectActionId, method: input.method.slice(input.method.indexOf(':') + 1),
    target: input.target, params: input.params });
  const deploymentChild = input.deploymentChildRouting;
  const setupPlanRoot = isMachineSetupPlanRpcChildV1({ rootActionId: binding.actionId,
    effectActionId: 'machines.setup.plan', method: RPC_METHODS.MACHINE_SETUP_PLAN });
  const setupPlanChild = isMachineSetupPlanRpcChildV1({ rootActionId: binding.actionId,
    effectActionId: input.effectActionId, method: input.method.slice(input.method.indexOf(':') + 1) });
  const setupSetChild = readProjectSetupSetChildRpcEffectV1(binding.actionId, input.method.slice(input.method.indexOf(':') + 1)) === input.effectActionId;
  const nativeCredentialChild = readSessionSpawnNativeCredentialChildV1({ rootActionId: binding.actionId,
    effectActionId: input.effectActionId, method: input.method.slice(input.method.indexOf(':') + 1),
    managedAdmission: input.managedAdmission, params: input.params });
  const handoffResume = binding.handoffContinuation && binding.handoffAdmission
    && input.effectActionId === 'session.spawn_new' && input.method === `${binding.machineId}:${RPC_METHODS.SPAWN_HAPPY_SESSION}`;
  const readinessProof = readHostAdmittedReviewedChildV1(input.context) ?? undefined;
  const creationEffect = readSessionActionChildCreationRpcEffectV1(input.method.slice(input.method.indexOf(':') + 1),
    binding, input.target.kind === 'machine' ? { machineId: input.target.machineId,
      installationId: binding.installationId } : undefined, readinessProof);
  const readinessChild = readSessionAgentReadinessChildActionV1(binding, readinessProof,
    { machineId: input.sourceMachineId, installationId: input.sourceInstallationId });
  const signedReadinessChild = readinessChild === input.effectActionId
    && resolveMachineRpcExternalActionEffectV1(input.method.slice(input.method.indexOf(':') + 1), binding,
      { machineId: input.sourceMachineId, installationId: input.sourceInstallationId }, readinessProof) === readinessChild;
  const projectFilesSourceChild = readSessionProjectFilesSourceOpenChildRpcEffectV1(
    binding, input.method.slice(input.method.indexOf(':') + 1), readinessProof,
  ) === input.effectActionId;
  if (!source || source.machineId !== input.sourceMachineId
    || source.installationId !== input.sourceInstallationId
    || binding.actionId === 'session.spawn_new' && !nativeCredentialChild && !signedReadinessChild && !projectFilesSourceChild && !handoffResume && !sessionSourceRoot
    || readManagedWorkflowProjectFilesPlacementV1(binding) && !projectFilesSourceChild
    || isSessionStopChildRootV1(binding.actionId) && !stopChild
    || setupPlanRoot && !setupPlanChild && (input.effectActionId !== binding.actionId
      || input.method !== `${binding.machineId}:${binding.actionId}`)
    || binding.actionId === PROJECT_SETUP_SET_ACTION_ID_V1 && !setupSetChild
    || !stopChild && !setupSetChild && (input.target.kind !== 'machine' || binding.machineId !== input.target.machineId
      || !externalActionTargetsEqualV1(binding.target, input.target))
    || binding.actionId === 'projects.service.relocate'
      && readProjectServiceMoveChildEffectV1(input.method.slice(input.method.indexOf(':') + 1)) !== input.effectActionId
    || isSessionActionChildCreationRootV1(binding.actionId) && input.effectActionId !== creationEffect
    || (binding.deploymentChildRoot === true) && (!deploymentChild
      || deploymentChild.actionId !== deploymentChildEffectActionIdForRootV1(binding.actionId, binding.deploymentPreparationAdmission, deploymentChild.actionId)
      || input.effectActionId !== deploymentChild.actionId
      || input.method !== `${deploymentChild.machineId}:${RPC_METHODS.DAEMON_DEPLOYMENT_CHILD}`)
    // Only a child the cross-Machine owner names leaves the root's own Machine.
    || !nativeCredentialChild && !input.method.startsWith(`${binding.machineId}:`)
      && readReviewedMachineRpcChildFamilyV1({ binding, effectActionId: input.effectActionId,
        method: input.method.slice(input.method.indexOf(':') + 1),
        target: { machineId: input.method.slice(0, input.method.indexOf(':')), installationId: input.sourceInstallationId },
        reviewedChild: readinessProof }) === null) return null;
  return createExternalActionMachineRpcExecution({
    context: { ...input.context, surface: 'rpc', externalActionExecutionAuthorization: input.authorization, externalActionTarget: input.target },
    effectActionId: input.effectActionId,
    installationId: binding.installationId,
    method: input.method,
    ...(input.requestId ? { requestId: input.requestId } : {}),
    ...(input.params === undefined ? {} : { params: input.params }),
    ...(deploymentChild ? { deploymentChildRouting: deploymentChild } : {}),
    ...(input.managedAdmission ? { managedAdmission: input.managedAdmission } : {}),
    privateKey: input.privateKey,
  });
}

export function createOtherComputerSignInSigner(input: Omit<Parameters<typeof createExternalActionAuthorizedRequestHeaders>[0],
  'method' | 'path' | 'body'>) {
  return (body: Readonly<{ machineId: string }>) => createExternalActionAuthorizedRequestHeaders({
    ...input, method: 'POST', path: ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1, body,
  });
}

const workflowTriageObservation = parseQualifiedPluginActionId(PULL_REQUEST_REVIEW_TRIAGE_ACTION_IDS.reobserve);

/** Contributed handlers spend their admitted Account custody, never the daemon's Account. */
export function resolveContributedActionRequesterHttpHeaders(input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1;
  effectActionId: string;
  authority: ActionExecutorContext['authority'];
  caller?: ActionExecutorContext['actionCaller'];
  reviewedChild?: ReviewedActionChildHttpProofV1;
  /** A Session-placed child cleared its inherited target, so no signed carrier can prove the root's own purpose. */
  targetless?: true;
}>): Readonly<{ ok: true; headers: Readonly<Record<string, string>> }> | ExternalActionHeaderRefusal | null {
  const binding = input.authorization.binding;
  // The Workflow's Machine proof covers Start. The Account Triage observation reads Tasks
  // through Home's ordinary requester endpoint.
  const workflowTriageTaskRead = binding.actionId === WORKFLOW_RUN_START_ACTION_ID_V1
    && (input.effectActionId === INTERNAL_TASK_READ_ACTION_ID_V1 || input.effectActionId === INTERNAL_TASK_LIST_ACTION_ID_V1)
    && input.caller?.kind === 'plugin' && workflowTriageObservation !== null
    && input.caller.pluginId === workflowTriageObservation.pluginId
    && input.caller.contributionLocalId === TRIAGE_INTERNAL_TASK_GET_ACTION_LOCAL_ID_V1;
  if ((binding.actionId !== ACTION_INVOKE_ACTION_ID_V1 && !workflowTriageTaskRead)
    || (input.effectActionId === binding.actionId && !input.targetless)
    || !('authentication' in binding) || binding.telemetryCollectorCodec) return null;
  // A database read setup's reviewed bindings child spends the signed root with its review proof:
  // Home admits that exact purpose and its opaque-content writer needs the root binding.
  if (readDeploymentDatabaseReadAccessBindingChildV1(binding, input.reviewedChild)) return null;
  // The outer proof cannot authorize this HTTP purpose. Both the Session
  // issuer and installed ingress already carry the requester's Account transport.
  const requester = readRequesterAccountActionTransportContext(input.authorization);
  if (!requester || binding.accountId !== readAccountIdFromToken(requester.credentials.token)
    || (binding.authentication.kind !== 'account' && binding.authentication.kind !== 'terminal')) {
    return refuseExternalActionHeaders('requester_account_custody_mismatch', binding.requestId);
  }
  const mode = input.authorization.requesterAccountProjection?.accountEncryptionMode ?? binding.accountEncryptionMode;
  return { ok: true, headers: { Authorization: `Bearer ${requester.credentials.token}`,
    ...(mode === undefined ? {} : { [requesterAccountEncryptionMode]: mode }),
    ...(input.authority === 'account_automation' ? { [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' } : {}) } };
}

function isReviewPublicationRequesterHttpEffect(
  binding: ExternalActionExecutionAuthorizationV1['binding'],
  request: Readonly<{ effectActionId: string; method: string; path: string; body?: unknown }>,
): boolean {
  if (!('credentialId' in binding) || binding.reviewCommentPublicationSelection === undefined
    || request.effectActionId !== 'reviews.comments.claimPublicationDispatch') {
    return false;
  }
  const method = request.method.toUpperCase();
  return method === 'POST' && request.path === REVIEW_COMMENT_PUBLICATION_CLAIM_PATH_V1
    || method === 'GET' && request.path === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 && request.body === undefined;
}

/** Attach HTTP-only requester ports to the incumbent, Home-proved carrier. */
export async function projectExternalActionRequesterHttpAuthorization(input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1;
  serverId: string;
  serverIdentityId: string;
  serverHttpBaseUrl: string;
  target: ExternalActionTargetV1;
  installationId: string;
  privateKey: ExternalActionMachineRequestSigningKey;
  isCurrent?: () => Promise<boolean>;
  /** The calling ingress already spent Home admission on this exact root. */
  rootAdmitted?: true;
  /** The Action ingress also proved the resolved effect target at Home. */
  resolvedTargetAdmitted?: true;
  requesterOperationCancelAddress?: z.infer<typeof ActionOperationAddressV1Schema>;
  /** Exact child ingress already rechecks the retained SOURCE packet at Home. */
  forwardedMove?: Readonly<{ credentials: StoredCredentials; isCurrent(): Promise<boolean>;
    machineId?: string; method?: string; reviewedChild?: ReviewedActionChildHttpProofV1 }>;
  /** Present only after exact installed child ingress and its sealed purpose were admitted. */
  forwardedDeploymentChild?: DeploymentChildRpcV1;
  deploymentChildExecution?: WorkspaceSyncSourceExecutionV1;
  signal?: AbortSignal;
}>): Promise<ExternalActionExecutionAuthorizationV1 | null> {
  const parsed = ExternalActionExecutionAuthorizationV1Schema.safeParse(input.authorization);
  // A forwarded child's recipient was admitted once by the seal owner
  // (isReviewedChildRecipientPurposeV1) in this projection's only caller.
  if (!parsed.success || parsed.data.binding.serverIdentityId !== input.serverIdentityId
    || (parsed.data.binding.installationId !== input.installationId && !input.forwardedMove)
    || !input.serverId || !input.serverHttpBaseUrl) return null;
  const authorization: ExternalActionExecutionAuthorizationV1 = { ...parsed.data };
  const workflowRunId = readAcceptedWorkflowRunId(input.authorization);
  if (workflowRunId) admitAcceptedWorkflowRunAuthorization(authorization, workflowRunId);
  const requesterAccountProjection = input.authorization.requesterAccountProjection;
  const requesterContext = readRequesterAccountActionContext(input.authorization);
  if (requesterContext && (requesterContext.authorization.token !== authorization.token
    || !sameStrictJsonValue(requesterContext.authorization.binding, authorization.binding))) return null;
  const admittedCustody = requesterContext?.isCustodyCurrent;
  const forwardedProjectFilesSource = readSessionProjectFilesSourceOpenChildRpcEffectV1(authorization.binding,
    input.forwardedMove?.method ?? '', input.forwardedMove?.reviewedChild) !== null;
  const nativePreparationReadCustody = authorization.binding.actionId === 'projects.service.relocate'
    || forwardedProjectFilesSource
    || isSessionActionChildCreationRootV1(authorization.binding.actionId)
    || isSessionStopChildRootV1(authorization.binding.actionId)
    || authorization.binding.actionId === 'execution.run.start'
    || authorization.binding.actionId === 'execution.run.ensure'
    || authorization.binding.actionId === 'execution.run.send'
    || authorization.binding.actionId === 'execution.run.ensure_or_start'
    // Fresh Review launches on the admitted generic Run root.
    || authorization.binding.actionId === 'execution.run.action'
    || isReviewAgentRunActionIdV1(authorization.binding.actionId)
    || isScmDiffSummaryRunAction(authorization.binding.actionId)
    ? input.forwardedMove ?? (requesterContext ? {
      credentials: requesterContext.credentials,
      isCurrent: () => requesterContext.isCustodyCurrent
        ? requesterContext.isCustodyCurrent() : requesterContext.isCurrent(),
    } : undefined) : undefined;
  const projectMachineReadCustody = authorization.binding.actionId === 'projects.script.run'
    || authorization.binding.actionId === 'projects.compute.exec'
    || authorization.binding.actionId === 'localServices.launcher.start'
    || authorization.binding.actionId === 'projects.worker.status' ? requesterContext : undefined;
  const projectRowReadCustody = Object.hasOwn(PROJECT_FINITE_ACTION_RPC_METHODS_V1, authorization.binding.actionId)
    || authorization.binding.actionId === SCM_WORKTREE_CREATE_ACTION_ID_V1
    || isProjectCheckoutRemovalActionIdV1(authorization.binding.actionId)
    || isProjectWorkspaceSyncPreparationActionV1(authorization.binding.actionId)
    || isMachineTerminalOpenOrRestartActionIdV1(authorization.binding.actionId)
    // Every definition root pins to the requester's own accepted checkout, the write included.
    || PROJECT_DEFINITION_ACTION_IDS.some(id => id === authorization.binding.actionId)
    || authorization.binding.actionId === 'projects.worker.status'
    || authorization.binding.actionId === 'projects.execution.output.read'
    || authorization.binding.actionId === 'projects.execution.output.copy' ? requesterContext : undefined;
  if (requesterAccountProjection && (requesterAccountProjection.accountId !== authorization.binding.accountId
    || requesterAccountProjection.serverId !== input.serverId)) return null;
  const locallyCurrent = async (signal?: AbortSignal): Promise<boolean> => {
    const refused = (branch: RequesterCurrentnessRefusalBranch) => { recordRequesterCurrentnessRefusal(branch); return false; };
    try {
      if (input.signal?.aborted || signal?.aborted) return refused('local_abort_signal');
      // Installed custody supplies the Account projection's exact function as
      // its local guard. Read it once here; a distinct Machine guard still runs.
      const current = input.isCurrent && input.isCurrent !== requesterAccountProjection?.isCurrent
        ? await input.isCurrent() : true;
      if (!current) return refused('installation_custody');
      if (input.signal?.aborted || signal?.aborted) return refused('local_abort_signal');
      const accountCurrent = !requesterAccountProjection
        || await requesterAccountProjection.isCurrent();
      if (!accountCurrent) return refused('observed_account_encryption_currentness');
      return !input.signal?.aborted && !signal?.aborted || refused('local_abort_signal');
    } catch (error) {
      refuseExternalActionPhase('requester_http_local_currentness', authorization.binding.machineId, error);
      rethrowRequesterHomeReadFailure(error);
      return recordRequesterCurrentnessRefusal('currentness_exception');
    }
  };
  const verifyCurrent = async (signal?: AbortSignal): Promise<boolean> => {
    if (!await locallyCurrent(signal)) return false;
    if (input.forwardedMove) return await input.forwardedMove.isCurrent() && await locallyCurrent(signal);
    const current = await verifyExternalActionExecutionAuthorizationCurrent({
      authorization,
      effectActionId: authorization.binding.actionId,
      target: input.target,
      installationId: input.installationId,
      privateKey: input.privateKey,
      serverHttpBaseUrl: input.serverHttpBaseUrl,
      ...(signal ?? input.signal ? { signal: signal ?? input.signal } : {}),
    });
    return current && await locallyCurrent(signal);
  };
  // Rebuilding HTTP ports over an admitted root is the same authority decision.
  // A wire-only carrier spends one Home proof here; finite work then stays local
  // and the next signed request re-admits. A forwarded child keeps its receiver proof.
  const admitted = Boolean(admittedCustody || input.rootAdmitted);
  if (!await (admitted ? locallyCurrent() : verifyCurrent())) return null;
  const isCurrent = input.forwardedMove && !admitted ? verifyCurrent : locallyCurrent;
  if (requesterAccountProjection) {
    Object.defineProperty(authorization, 'requesterAccountProjection', {
      value: requesterAccountProjection, enumerable: false,
    });
  }
  if (input.authorization.requesterAccountExecutor) {
    Object.defineProperty(authorization, 'requesterAccountExecutor', {
      value: input.authorization.requesterAccountExecutor, enumerable: false,
    });
  }
  // Rebuilding the ports keeps the Session the Action ingress admitted on this
  // root. Only host code can attach that projection: wire JSON carrying one
  // fails the strict parse above.
  const incumbent = input.authorization.requesterHttpProjection;
  const targetAdmittedAtIngress = input.target.kind === 'session'
    && incumbent?.admittedSessionId === input.target.sessionId
    && incumbent.accountId === authorization.binding.accountId
    && incumbent.serverId === input.serverId && incumbent.serverIdentityId === input.serverIdentityId;
  const reviewTurn = readRestrictedReviewTurnBindingV1(authorization.binding);
  const requesterHttpProjection: ExternalActionRequesterHttpProjectionV1 = {
    accountId: authorization.binding.accountId,
    serverId: input.serverId,
    serverIdentityId: input.serverIdentityId,
    serverHttpBaseUrl: input.serverHttpBaseUrl,
    ...(input.target.kind === 'session' && !input.forwardedMove
      && (reviewTurn?.target.sessionId === input.target.sessionId && input.rootAdmitted
        || authorization.binding.target.kind === 'machine'
          && (input.resolvedTargetAdmitted || targetAdmittedAtIngress || !admitted))
      ? { admittedSessionId: input.target.sessionId } : {}),
    ...(authorization.binding.accountEncryptionMode
      ? { accountEncryptionMode: authorization.binding.accountEncryptionMode } : {}),
    isCurrent,
    createRequestHeaders: async (request) => {
      if (authorization.binding.requesterOperationRead && authorization.binding.actionId === 'action.operations.cancel'
        && (request.effectActionId !== authorization.binding.actionId || request.method !== 'POST'
          || request.path !== DEPLOYMENT_PENDING_OPERATION_CANCEL_HTTP_PATH_V1
          || !input.requesterOperationCancelAddress || !sameStrictJsonValue(request.body, input.requesterOperationCancelAddress))) return null;
      if (request.nativeIncumbentSource && (input.forwardedDeploymentChild?.kind !== 'review'
        || request.method !== 'GET' || request.body !== undefined)) {
        recordRequesterCurrentnessRefusal('native_incumbent_source');
        return null;
      }
      if (input.forwardedDeploymentChild) {
        const child = input.forwardedDeploymentChild;
        const packet = input.deploymentChildExecution;
        const domainController = child.kind === 'domain' && input.installationId === authorization.binding.installationId;
        const childReceiver = input.forwardedMove && child.installationId === input.installationId;
        // Remote review and activation both render saved references. Home admits
        // the exact Environment read carried alongside the signed parent packet.
        const reference = request.reviewedChild?.role === DEPLOYMENT_REFERENCE_READ_CHILD_ROLE_V1 ? request.reviewedChild : undefined;
        const referenceServices = readDeploymentReferenceServiceListEnvironmentIdV1(authorization.binding, request.effectActionId, reference);
        const referenceRead = reference !== undefined && (child.kind === 'review' || child.kind === 'member')
          && reference.actionId === DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1
          && (request.effectActionId === reference.actionId || Boolean(referenceServices));
        if ((!domainController && !childReceiver) || !packet || child.actionId !== deploymentChildEffectActionIdForRootV1(
          authorization.binding.actionId, authorization.binding.deploymentPreparationAdmission, child.actionId)
          || (reference ? !referenceRead : request.effectActionId !== child.actionId)) {
          recordRequesterCurrentnessRefusal('forwarded_child_purpose');
          return null;
        }
        // Home's child-purpose owner admits or refuses this exact address. The
        // backing Account custody is content material only: every scoped root
        // keeps its original grant in the signed child HTTP proof.
        // The retained packet already binds its review; no second root proof is needed.
        return await locallyCurrent(request.signal) ? createExternalActionAuthorizedRequestHeaders({
          authorization, effectActionId: referenceRead ? request.effectActionId : child.actionId, target: input.target,
          installationId: input.installationId,
          privateKey: input.privateKey, method: request.method, path: request.path, body: request.body,
          deploymentChildExecution: packet, ...(referenceRead ? { reviewedChild: reference } : {}),
          ...(request.nativeIncumbentSource ? { deploymentNativeIncumbentSource: request.nativeIncumbentSource } : {}),
        }) : null;
      }
      const setupPacket = input.forwardedMove && input.deploymentChildExecution;
      if (setupPacket && setupPacket.externalActionExecution.reviewedChild?.role === BACKUP_RECEIVER_SETUP_CHILDREN_V1.apply.role
        && request.method === 'POST' && request.path === WORKFLOW_RUN_STORAGE_HTTP_PATH) {
        if (request.effectActionId !== BACKUP_RECEIVER_SETUP_CHILDREN_V1.apply.action) return null;
        return await locallyCurrent(request.signal) ? createExternalActionAuthorizedRequestHeaders({
          authorization, effectActionId: request.effectActionId, target: input.target,
          installationId: input.installationId, privateKey: input.privateKey,
          method: request.method, path: request.path, body: request.body, deploymentChildExecution: setupPacket,
        }) : null;
      }
      if (input.forwardedMove && isSessionStopChildRootV1(authorization.binding.actionId)
        && request.effectActionId !== 'session.stop') return null;
      // Home retains the credential for the exact reviewed KLIPY role; this
      // child spends its signed purpose instead of requester Bearer authority.
      const klipyRequest = readKlipyHomeMediaRequestV1(request.path);
      const klipyActionId = klipyRequest?.actionId(klipyManifest);
      const signedKlipyChild = klipyRequest !== null && request.method.toUpperCase() === klipyRequest.method
        && authorization.binding.actionId === ACTION_INVOKE_ACTION_ID_V1
        && request.reviewedChild?.role === klipyRequest.reviewedChildRole
        && request.effectActionId === klipyActionId && request.reviewedChild.actionId === klipyActionId;
      const publishesReviewComments = isReviewPublicationRequesterHttpEffect(authorization.binding, request);
      const contributed = signedKlipyChild || publishesReviewComments ? null : resolveContributedActionRequesterHttpHeaders({ authorization,
        effectActionId: request.effectActionId, authority: 'account_automation',
        ...(request.reviewedChild ? { reviewedChild: request.reviewedChild } : {}) });
      if (contributed) return contributed.ok && await isCurrent(request.signal) ? contributed.headers : null;
      // Topology is private Account data, not authority conferred by a Project
      // execution root. Spend only its exact, still-current requester read port.
      if (projectRowReadCustody && request.effectActionId === authorization.binding.actionId
        && request.method === 'POST' && (request.path === '/v1/account/project-rows/read'
          || request.path === '/v1/account/project-rows/list')) {
        return await (projectRowReadCustody.isCustodyCurrent ?? projectRowReadCustody.isCurrent)() && await isCurrent(request.signal)
          ? { Authorization: `Bearer ${projectRowReadCustody.credentials.token}` } : null;
      }
      // A worker-bound execution/service/status root cannot read SOURCE/controller Machine
      // content. Passive inspection and Sync topology use the same captured
      // requester read custody as Service Move; native effects keep their root.
      if (projectMachineReadCustody && request.effectActionId === authorization.binding.actionId
        && request.method === 'GET' && /^\/v1\/machines\/[^/]+$/u.test(request.path)
        && request.path !== `/v1/machines/${encodeURIComponent(authorization.binding.machineId)}`) {
        return await (projectMachineReadCustody.isCustodyCurrent ?? projectMachineReadCustody.isCurrent)() && await isCurrent(request.signal)
          ? { Authorization: `Bearer ${projectMachineReadCustody.credentials.token}` } : null;
      }
      // The Account mode record and its currentness projection are one read of the requester's own mode.
      const accountModeRead = request.method.toUpperCase() === 'GET'
        && (request.path === '/v1/account/encryption' || request.path === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1);
      if (forwardedProjectFilesSource) {
        const method = request.method.toUpperCase();
        const receivingMachinePath = input.forwardedMove?.machineId
          ? `/v1/machines/${encodeURIComponent(input.forwardedMove.machineId)}` : null;
        const allowed = request.effectActionId === 'projects.open' && (
          accountModeRead
          || method === 'GET' && receivingMachinePath !== null && request.path === receivingMachinePath
          || method === 'POST' && ['/v1/account/project-rows/read', '/v1/account/project-rows/list',
            '/v1/account/project-rows/mutate', '/v1/account/project-trust/read', '/v1/account/project-trust/list',
            '/v1/projects/execution/config/read'].includes(request.path)
        );
        return allowed && nativePreparationReadCustody && await nativePreparationReadCustody.isCurrent() && await isCurrent(request.signal)
          ? { Authorization: `Bearer ${nativePreparationReadCustody.credentials.token}` } : null;
      }
      if (nativePreparationReadCustody && (authorization.binding.actionId === 'projects.service.relocate'
        || isSessionActionChildCreationRootV1(authorization.binding.actionId) && request.effectActionId === 'session.spawn_new'
        || isSessionStopChildRootV1(authorization.binding.actionId) && request.effectActionId === 'session.stop'
        || request.effectActionId === authorization.binding.actionId)) {
        // Native preparation consumes its original requester's private Account
        // read ports, as SOURCE Sync does. No bearer is put on the RPC carrier.
        const stopChildRead = isSessionStopChildRootV1(authorization.binding.actionId);
        const read = stopChildRead ? request.effectActionId === 'session.stop' && request.method === 'GET'
          && (accountModeRead || input.target.kind === 'session' && (request.path === `/v2/sessions/${encodeURIComponent(input.target.sessionId)}`
              || request.path === `/v2/sessions/${encodeURIComponent(input.target.sessionId)}?accessProjectionVersion=1`))
          // A forwarded receiver cannot sign its own read. Elsewhere currentness stays signed: Home answers it more fully.
          : accountModeRead && (Boolean(input.forwardedMove) || request.path === '/v1/account/encryption')
          || request.method === 'GET' && /^\/v1\/machines\/[^/]+$/u.test(request.path)
          || request.method === 'POST' && ['/v1/account/project-rows/read', '/v1/account/project-rows/list',
            '/v1/account/project-trust/read', '/v1/account/project-trust/list', '/v1/projects/execution/config/read'].includes(request.path);
        if (read) return await nativePreparationReadCustody.isCurrent() && await isCurrent(request.signal)
          ? { Authorization: `Bearer ${nativePreparationReadCustody.credentials.token}` } : null;
        // SOURCE-owned placement writes retain their incumbent signed root;
        // a forwarded recipient never receives a general write port.
        if (input.forwardedMove) return null;
      }
      // Signing is synchronous and has no external effect. Check custody once
      // before releasing the headers; the destination admits the signed effect.
      const effectActionId = publishesReviewComments ? authorization.binding.actionId : request.effectActionId;
      const headers = createExternalActionAuthorizedRequestHeaders({
        authorization, effectActionId, target: publishesReviewComments ? authorization.binding.target : input.target,
        installationId: input.installationId, privateKey: input.privateKey,
        method: request.method, path: request.path,
        ...(!publishesReviewComments && request.reviewedChild ? { reviewedChild: request.reviewedChild } : {}),
        ...(authorization.binding.actionId === 'workflow.trigger.run_now' && request.effectActionId === authorization.binding.actionId
          ? { idempotencyKey: authorization.binding.idempotencyKey } : {}),
        ...(request.body === undefined ? {} : { body: request.body }),
      });
      // An admitted installed invocation already proved the root. The HTTP
      // destination verifies this exact signed effect, including grant/epoch.
      // Keep observed encryption and installation custody here; native effects
      // consume the private context of this admitted invocation.
      return await isCurrent(request.signal) ? headers : null;
    },
  };
  Object.defineProperty(authorization, 'requesterHttpProjection', {
    value: Object.freeze(requesterHttpProjection), enumerable: false,
  });
  // Carry this exact root's host-local Artifact opener onto the rebuilt HTTP lifetime.
  const source: TelemetryArtifactAuthorization = input.authorization;
  const readTelemetryArtifact = source[requesterTelemetryArtifact];
  if (readTelemetryArtifact) {
    Object.defineProperty(authorization, requesterTelemetryArtifact, { value: readTelemetryArtifact, enumerable: false });
  }
  return Object.freeze(authorization);
}

type ClientPluginInvocation = Extract<NonNullable<ExternalActionRequestEnvelope['pluginInvocation']>, { kind: 'clientPluginAction' }>;
const withoutAnsweredAsk = (invocation: ClientPluginInvocation): ClientPluginInvocation => {
  const { answeredAskId: _answeredAskId, ...clientActionBinding } = invocation.clientActionBinding;
  return { ...invocation, clientActionBinding };
};

/** Prepare an original Account invocation; only Home's minted binding admits it. */
export async function prepareExternalActionRequesterAccountAuthorizationResult(input: Readonly<{
  actionId: string;
  input: unknown;
  requestId: string;
  target: ExternalActionTargetV1;
  machineId: string;
  /** Account id and mode obtained from this authenticated Home's profile. */
  accountId: string;
  accountEncryptionMode: 'plain' | 'e2ee';
  /** Unverified associated-data candidate, never an authentication decision. */
  tokenEpochHint: number;
  token: string;
  /** Source-local requester custody; never serialized onto the execution carrier. */
  credentials?: StoredCredentials;
  /** Only the incumbent authenticated Session host supplies this origin. */
  sessionActionOrigin?: ExternalActionExecutionAuthorizationRequestV1['sessionActionOrigin'];
  /** Background work with neither a Session nor a Workflow origin states that no person asked. */
  authorityCeiling?: 'account_automation';
  /** A Session child's immediate Account plugin caller; Home binds it into the Session proof. */
  pluginInvocation?: ClientPluginInvocation;
  workflowActionOrigin?: ExternalActionExecutionAuthorizationRequestV1['workflowActionOrigin'];
  /** The exact launch this Workflow step reserved for a Discussion participant; it travels only inside the encrypted request. */
  reservedDiscussionParticipantLaunch?: DiscussionParticipantLaunchReservationV1;
  executionAuthorization?: ExternalActionExecutionAuthorizationV1;
  /** Per-invocation envelope codec, never Account material. */
  controllerCodecMaterial?: Extract<AccountScopedCryptoMaterial, { type: 'dataKey' }>;
  machineSetupAppBlockIds?: readonly string[];
  /** An Agent's Session start on its own computer: the preset it was prepared for, signed with the start. */
  managedPresetAcquisition?: ManagedAcquireInputV1;
  /** Exact incumbent Session host, independently of the destination Machine. */
  sourceMachineId?: string;
  /** Accepted managed Session work rechecks current origin policy, not an ended turn. */
  isContinuationCurrent?: (authorization: ExternalActionExecutionAuthorizationV1) => Promise<boolean>;
  actionCrypto?: Readonly<{ material: ExternalActionEncryptionMaterialV2; writePolicy: AdmittedAccountWritePolicy | 'invocation' }>;
  serverId: string;
  serverIdentityId: string;
  serverHttpBaseUrl: string;
  onRefused?: (code: string) => void;
  isCurrent?: () => Promise<boolean>;
  signal?: AbortSignal;
  installationId: string;
  privateKey: ExternalActionMachineRequestSigningKey;
}>):
Promise<Readonly<{ authorization: ExternalActionExecutionAuthorizationV1; envelope: ExternalActionRequestEnvelope }> | ExternalActionIssuerRefusal> {
  const refused = (phase: ExternalActionIssuerRefusal['phase'], requiredFact: string): ExternalActionIssuerRefusal =>
    ({ ok: false, phase, requiredFact });
  const isCurrent = async (): Promise<boolean> => {
    try {
      if (input.signal?.aborted) return false;
      const current = input.isCurrent ? await input.isCurrent() : true;
      return current && !input.signal?.aborted;
    } catch (error) { refuseExternalActionPhase('original_request_currentness', input.machineId, error); return false; }
  };
  // Envelope construction below is synchronous and has no external effect.
  // Check custody once immediately before minting, then again after Home replies.
  if (input.signal?.aborted) return refused('preparation', 'active_session_action');
  let actionId: string;
  let requesterIdentity: ExternalActionExecutionAuthorizationV1['binding'] | Readonly<{ authentication: ExternalActionSignedAuthenticationV1 }>;
  let publisherAccountId: string;
  let envelope: ExternalActionRequestEnvelope;
  let pendingResetStartAdmission: ExternalActionExecutionAuthorizationV1['binding']['pendingResetStartAdmission'];
  let approvalDecisionAdmission: ExternalActionExecutionAuthorizationV1['binding']['approvalDecisionAdmission'];
  let sessionActionOrigin: ExternalActionExecutionAuthorizationRequestV1['sessionActionOrigin'];
  // Another Machine's collector opens this read with its own one-request key, as an Account read does.
  let telemetryRead: DeploymentTelemetryReadAdmissionV1 | undefined;
  let reviewMaterial: Readonly<{ type: 'dataKey'; machineKey: Uint8Array }> | undefined;
  let reviewInstalled: InstalledMachine | undefined;
  let ownMaterial: Readonly<{ type: 'dataKey'; machineKey: Uint8Array }> | undefined;
  let restrictedReviewBirth: Parameters<typeof sealManagedControllerActionCodecV1>[0]['restrictedReviewBirth'];
  try {
    actionId = ExternalActionActionIdV1Schema.parse(input.actionId);
    pendingResetStartAdmission = actionId === 'session.pending.resetStart.set'
      ? projectExternalActionPendingResetStartAdmissionV1(input.input) : undefined;
    approvalDecisionAdmission = actionId === 'approval.request.decide'
      ? projectExternalActionApprovalDecisionAdmissionV1(input.input) : undefined;
    sessionActionOrigin = input.sessionActionOrigin === undefined ? undefined
      : SessionActionRpcOriginV1Schema.parse(input.sessionActionOrigin);
    if (sessionActionOrigin && sessionActionOrigin.requestId !== input.requestId) return refused('preparation', 'session_request_identity');
    if (sessionActionOrigin && !input.sourceMachineId?.trim()) return refused('preparation', 'session_source_machine');
    // Installed Session proposals still use released paired Home credentials.
    // This is only an associated-data candidate: Home verifies the credential,
    // current Session and installation proof before issuing any authorization.
    // Original headless requests retain their structured-provenance requirement.
    const provenance = readAuthTokenProvenance(decodeJwtPayload(input.token), {
      allowLegacyHome: sessionActionOrigin !== undefined || input.workflowActionOrigin !== undefined,
    });
    let authenticationKind: 'account' | 'terminal';
    if (provenance?.provenance.kind === 'account' && provenance.provenance.authority === 'present_user') authenticationKind = 'account';
    else if (provenance?.provenance.kind === 'terminal' && provenance.provenance.authority === 'account_automation') authenticationKind = 'terminal';
    else return refused('preparation', 'requester_credential_provenance');
    const publisher = readAccountIdFromToken(input.token);
    if (!publisher) return refused('preparation', 'requester_credential_provenance');
    publisherAccountId = publisher;
    // Home retains the admitted parent's identity; the installed transport
    // authenticates delivery without replacing that signed provenance.
    const parentBinding = input.executionAuthorization?.binding;
    if (parentBinding && !('authentication' in parentBinding)) {
      if (sessionActionOrigin || !input.workflowActionOrigin || !isReviewedMachineSetupCodecV1({
        actionId, workflowActionOrigin: input.workflowActionOrigin,
      })) return refused('preparation', 'workflow_requester_identity');
      requesterIdentity = parentBinding;
    } else {
      const authentication = ExternalActionSignedAuthenticationV1Schema.parse(parentBinding?.authentication
        ?? { kind: authenticationKind, tokenEpoch: input.tokenEpochHint,
          ...('evidence' in provenance.provenance ? { evidence: provenance.provenance.evidence } : {}) });
      if (!Number.isSafeInteger(authentication.tokenEpoch)) return refused('preparation', 'requester_token_epoch');
      requesterIdentity = { authentication };
    }
    if (sessionActionOrigin && actionId === 'review.start' && input.accountEncryptionMode === 'e2ee' && input.target.kind === 'machine') {
      const installed = await readExternalActionInstalledMachineResult({ serverHttpBaseUrl: input.serverHttpBaseUrl,
        machineId: input.target.machineId,
        headers: { Authorization: `Bearer ${input.token}` },
        ...(input.signal ? { signal: input.signal } : {}) });
      if (!installed.ok || !installed.machine.access?.custodian.accountId) return refused('preparation', 'review_receiver_installation');
      if (installed.machine.access.custodian.accountId !== input.accountId) {
        const contentRoot = input.actionCrypto?.material.contentRoot;
        if (!contentRoot) return refused('preparation', 'account_encryption_material');
        reviewInstalled = installed.machine;
        reviewMaterial = { type: 'dataKey', machineKey: randomBytes(32) };
        try {
          restrictedReviewBirth = await createRestrictedReviewBirth({ contentRoot,
            accountId: input.accountId, homeId: input.serverIdentityId, token: input.token,
            serverBaseUrl: input.serverHttpBaseUrl, signal: input.signal });
        } catch (error) {
          const failure = projectRequesterSealFailure(error, input.signal);
          return {
            ...refused('preparation', failure.errorCode === 'cancelled' ? 'active_session_action' : 'observed_account_encryption_currentness'),
            code: failure.errorCode,
            ...(failure.requestId === undefined ? {} : { requestId: failure.requestId }),
            ...(failure.details === undefined ? {} : { details: failure.details }),
            ...(failure.failureCause === undefined ? {} : { failureCause: failure.failureCause }),
          };
        }
      }
    }
    const telemetry = sessionActionOrigin && input.sourceMachineId !== input.machineId && input.target.kind === 'machine' && !input.target.project
      ? projectDeploymentTelemetryReadAdmissionV1(actionId, input.input) : undefined;
    if (isSessionDeploymentTelemetryReadAdmissionV1(telemetry)) telemetryRead = telemetry;
    const telemetryMaterial = telemetryRead ? { type: 'dataKey' as const, machineKey: randomBytes(32) } : undefined;
    // A Session here whose person's Account key isn't on this computer: this computer signs and opens the request itself.
    if (sessionActionOrigin && input.accountEncryptionMode === 'e2ee' && !input.actionCrypto && !telemetryMaterial && !reviewMaterial
      && input.sourceMachineId === input.machineId) ownMaterial = { type: 'dataKey', machineKey: randomBytes(32) };
    const invocationMaterial = telemetryMaterial ?? reviewMaterial ?? ownMaterial;
    const presetStart = actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && input.managedPresetAcquisition !== undefined;
    const projectSpawnAdmission = () => projectApiTokenSessionSpawnAdmissionV1(
      admitSessionSpawnNewTargetedAuthoringInputV2(SessionSpawnNewMachineActionInputV2Schema.parse(input.input)),
      presetStart ? { managedPresetAcquisition: input.managedPresetAcquisition } : undefined);
    const actionCrypto = invocationMaterial ? { material: invocationMaterial, writePolicy: 'invocation' as const } : input.actionCrypto;
    const workspaceSyncAdmission = input.workflowActionOrigin?.sessionStartLeaf
      ? projectSessionStartCopyAdmissionInputV1(actionId, input.input, input.requestId) : undefined;
    if (input.accountEncryptionMode === 'e2ee' || telemetryMaterial) {
      if (!actionCrypto) return refused('preparation', 'account_encryption_material');
      envelope = sealExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        binding: { serverIdentityId: input.serverIdentityId, accountId: input.accountId,
          ...('authentication' in requesterIdentity ? { authentication: {
            kind: requesterIdentity.authentication.kind, tokenEpoch: requesterIdentity.authentication.tokenEpoch,
          } } : { credentialId: requesterIdentity.credentialId }),
          actionId, requestId: input.requestId, target: input.target },
        input: input.input, ...actionCrypto, randomBytes,
        ...(workspaceSyncAdmission ? { sessionStartCopy: true } : {}),
        ...(input.reservedDiscussionParticipantLaunch
          ? { reservedDiscussionParticipantLaunch: input.reservedDiscussionParticipantLaunch } : {}),
        // Setup-bearing Session authoring also binds the public setup presence;
        // ordinary Session authoring still inherits launch choices at agent start.
        ...(actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && (!sessionActionOrigin || presetStart
          || input.input !== null && typeof input.input === 'object' && 'machineSetupPlanInput' in input.input
            && input.input.machineSetupPlanInput !== undefined)
          ? { sessionSpawnAdmission: projectSpawnAdmission() }
          : {}),
      });
      if (telemetryMaterial) {
        envelope = { ...envelope, telemetryCollectorCodec: true };
      }
      if (invocationMaterial) sessionInvocationTransportMaterial.set(envelope, invocationMaterial);
    } else {
      const idempotencyKey = projectExternalActionRunNowIdempotencyKeyV1(actionId, input.input);
      envelope = ExternalActionRequestEnvelopeSchema.parse({
        v: 1, requestId: input.requestId, target: input.target, input: input.input,
        ...(workspaceSyncAdmission ? { workspaceSyncAdmission } : {}),
        ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
        ...(presetStart ? { sessionSpawnAdmission: projectSpawnAdmission() } : {}),
      });
    }
    if (input.pluginInvocation) {
      if (!sessionActionOrigin || telemetryRead || actionId !== ACTION_INVOKE_ACTION_ID_V1) return refused('preparation', 'session_plugin_child');
      // Another computer may run an older build, which refuses a field it doesn't know.
      envelope = ExternalActionRequestEnvelopeSchema.parse({ ...envelope, pluginInvocation: input.sourceMachineId === input.machineId
        ? input.pluginInvocation : withoutAnsweredAsk(input.pluginInvocation) });
    }
  } catch (error) { refuseExternalActionPhase('original_request_projection', input.machineId, error); return refused('preparation', 'original_request_envelope'); }
  if (!await isCurrent()) return refused('preparation', 'active_session_action');
  const minted = await mintExternalActionExecutionAuthorization({
    actionId, envelope, machineId: input.machineId, pat: input.token,
    serverHttpBaseUrl: input.serverHttpBaseUrl,
    ...(input.authorityCeiling ? { authorityCeiling: input.authorityCeiling } : {}),
    ...(sessionActionOrigin ? signSessionActionSource({
      machineId: input.sourceMachineId!, installationId: input.installationId, privateKey: input.privateKey,
      origin: sessionActionOrigin,
    }, input.accountId, input.serverIdentityId, actionId, envelope) : {}),
    ...(input.executionAuthorization ? { executionAuthorization: input.executionAuthorization } : {}),
    ...(input.workflowActionOrigin ? { workflowActionOrigin: input.workflowActionOrigin,
      installationProof: signMachineInstallationProof({
        payload: { version: 1, machineId: input.machineId, installationId: input.installationId, accountId: publisherAccountId,
          externalActionOrigin: { homeId: input.serverIdentityId, actionId, requestId: input.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), origin: input.workflowActionOrigin } },
        privateKey: input.privateKey,
      }, signCliMachineInstallationMessage) } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  });
  // A Home from before this field refuses the request before anything runs. Without the field the step asks the person.
  if (!minted.ok && minted.code === 'invalid_envelope' && envelope.pluginInvocation?.kind === 'clientPluginAction'
    && envelope.pluginInvocation.clientActionBinding.answeredAskId !== undefined) {
    return await prepareExternalActionRequesterAccountAuthorizationResult({ ...input,
      pluginInvocation: withoutAnsweredAsk(envelope.pluginInvocation) });
  }
  if (!minted.ok) {
    input.onRefused?.(minted.code);
    if (!input.signal?.aborted && minted.retryable) {
      rethrowRequesterHomeReadFailure({ ok: false, errorCode: 'server_unreachable' });
    }
    return { ...refused('mint', 'home_minted_authorization'), code: minted.code,
      ...(minted.details === undefined ? {} : { details: minted.details }),
      ...(minted.requestId === undefined ? {} : { requestId: minted.requestId }),
      ...(minted.failureCause ? { failureCause: minted.failureCause } : {}) };
  }
  if (!await isCurrent()) return refused('binding', 'active_session_action');
  const binding = minted.authorization.binding;
  if (Boolean(binding.restrictedReviewStartCodec) !== Boolean(reviewMaterial)) return refused('binding', 'review_receiver_codec');
  // Workflow requests are signed by their publisher and minted for the selected receiver.
  const receiverMachineId = input.workflowActionOrigin && input.target.kind === 'machine'
    ? input.target.machineId : input.machineId;
  const remoteReceiver = receiverMachineId !== (input.sourceMachineId ?? input.machineId);
  if (binding.accountId !== input.accountId
    || input.executionAuthorization && !(input.workflowActionOrigin && remoteReceiver)
      && binding.custodianAccountId !== input.executionAuthorization.binding.custodianAccountId
    || ('authentication' in requesterIdentity
      ? !('authentication' in binding) || !sameStrictJsonValue(binding.authentication, requesterIdentity.authentication)
      : 'authentication' in binding || binding.principalId !== requesterIdentity.principalId
        || binding.credentialId !== requesterIdentity.credentialId || !sameStrictJsonValue(binding.grant, requesterIdentity.grant))
    || binding.accountEncryptionMode !== input.accountEncryptionMode
    || binding.serverIdentityId !== input.serverIdentityId
    || !remoteReceiver && binding.installationId !== input.installationId
    || binding.machineId !== receiverMachineId
    || binding.actionId !== actionId
    || binding.requestId !== input.requestId
    || !isExternalActionAuthorizationBoundToEnvelope(binding, { actionId, machineId: receiverMachineId, envelope })
    || !sameStrictJsonValue(binding.pendingResetStartAdmission, pendingResetStartAdmission)
    || telemetryRead && (!binding.telemetryCollectorCodec || !binding.deploymentTelemetryRead)
    || !sameStrictJsonValue(binding.approvalDecisionAdmission, approvalDecisionAdmission)
    || !sameStrictJsonValue(binding.sessionActionOrigin, sessionActionOrigin)
    || !sameStrictJsonValue(binding.workflowActionOrigin, input.workflowActionOrigin)
    || !sameStrictJsonValue(binding.sessionActionSource, sessionActionOrigin
      ? { machineId: input.sourceMachineId, installationId: input.installationId } : undefined)
    || !externalActionTargetsEqualV1(binding.target, input.target)) return refused('binding', 'home_authorization_binding');
  // The destination daemon owns HTTP effect signatures. A remote source only
  // forwards the same Home proof; it must not impersonate the destination signer.
  let reviewAuthorization: ExternalActionExecutionAuthorizationV1 | undefined;
  if (reviewMaterial && restrictedReviewBirth && reviewInstalled) {
    const recipient = minted.authorization.installationRecipient;
    const checked = recipient && await checkRestrictedSpawnSessionRecipientV1({ binding, installation: recipient });
    if (recipient?.accessClass === 'full' && checked && !checked.ok && checked.reason === 'machine_key_changed') {
      const failure = projectGuestInstallationRefusalV1(checked.reason);
      return { ...refused('binding', 'review_receiver_recipient'), code: failure.errorCode, failureCause: failure.failureCause };
    }
    if (!checked?.ok || binding.installationId !== reviewInstalled.installationId
      || binding.custodianAccountId !== reviewInstalled.access?.custodian.accountId) return refused('binding', 'review_receiver_recipient');
    try {
      const executorKeyPin = input.credentials && typeof reviewInstalled.metadata === 'string'
        ? await readOwnInstalledExecutorKeyPin(reviewInstalled, input.credentials, 'e2ee') : null;
      const documentEdition = await readRestrictedReviewDocumentEdition(binding, input.credentials, input.serverHttpBaseUrl, input.signal);
      const authorization = sealManagedControllerActionCodecV1({ authorization: minted.authorization, material: reviewMaterial,
        restrictedReviewBirth: documentEdition ? { ...restrictedReviewBirth, documentEdition } : restrictedReviewBirth, executorKeyPin,
        ...(input.credentials ? { accountProofKeys: resolveAccountProofKeys(input.credentials) } : {}),
        invocation: { surface: 'agent', authority: 'account_automation', caller: sessionActionOrigin!.caller,
          requesterPolicy: { actionId: REVIEW_START_ACTION_ID_V1, requestId: binding.requestId, approvalRequired: false } },
        ...await loadInstallationRecipientV1(checked.verified),
        randomBytes });
      reviewAuthorization = Object.freeze(authorization);
    } catch (error) {
      const failure = parseActionExecuteFailure(error);
      if (failure) return { ...refused('binding', 'review_receiver_key'), code: failure.errorCode,
        ...(failure.details === undefined ? {} : { details: failure.details }),
        ...(failure.failureCause ? { failureCause: failure.failureCause } : {}) };
      throw error;
    }
  }
  if (remoteReceiver && !input.controllerCodecMaterial)
    return { authorization: reviewAuthorization ?? Object.freeze(minted.authorization), envelope };
  const continuationChecker = input.isContinuationCurrent;
  const continuationCurrent = sessionActionOrigin && continuationChecker
    ? async () => await continuationChecker(minted.authorization)
    : isCurrent;
  const codecMaterial = reviewAuthorization ? undefined : input.controllerCodecMaterial;
  const recipient = remoteReceiver ? await readAuthorizationRecipientV1(minted.authorization)
    : ownMaterial || codecMaterial ? await readOwnInstallationRecipient({ installationId: input.installationId, privateKey: input.privateKey,
      publicKey: encodeBase64(deriveEd25519KeyPair((typeof input.privateKey === 'string' ? decodeBase64(input.privateKey, 'base64url')
        : input.privateKey).slice(0, ED25519_PUBLIC_KEY_BYTES)).publicKey, 'base64url') }) : null;
  if (codecMaterial && !recipient) return refused('binding', 'receiver_installation_key');
  const carried = reviewAuthorization ?? (ownMaterial && recipient ? sealExternalActionOwnInstallationInvocationV1({ authorization: minted.authorization,
    invocationSecret: ownMaterial.machineKey, ...recipient, randomBytes }) : codecMaterial && recipient ? sealManagedControllerActionCodecV1({
    authorization: minted.authorization, material: codecMaterial,
    ...(input.credentials ? { accountProofKeys: resolveAccountProofKeys(input.credentials) } : {}),
    ...(input.machineSetupAppBlockIds ? { machineSetupAppBlockIds: input.machineSetupAppBlockIds } : {}),
    ...recipient, randomBytes,
  }) : minted.authorization);
  if (remoteReceiver) return { authorization: Object.freeze(carried), envelope };
  const authorization = await projectExternalActionRequesterHttpAuthorization({
    authorization: carried,
    // Home just admitted this exact locally received binding above.
    rootAdmitted: true,
    serverId: input.serverId, serverIdentityId: input.serverIdentityId,
    serverHttpBaseUrl: input.serverHttpBaseUrl, target: input.target,
    installationId: input.installationId, privateKey: input.privateKey, isCurrent: continuationCurrent,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  return authorization ? { authorization, envelope } : refused('binding', 'signed_requester_projection');
}

/** Authorization-only consumers delegate to the same original-root producer. */
export async function prepareExternalActionRequesterAccountAuthorization(
  input: Parameters<typeof prepareExternalActionRequesterAccountAuthorizationResult>[0],
): Promise<ExternalActionExecutionAuthorizationV1 | null> {
  const result = await prepareExternalActionRequesterAccountAuthorizationResult(input);
  return 'authorization' in result ? result.authorization : null;
}

/** Capture the existing signed root transport without substituting Account bearer authority. */
export function createExternalActionRequesterServerRequestHeaders(context: ActionExecutorContext | undefined):
  ((request: Readonly<{ method: string; path: string; body?: unknown; signal?: AbortSignal }>) => Promise<RequesterAccountAuthorizationHeaders | null>) | undefined {
  const authorization = context?.externalActionExecutionAuthorization;
  const projection = authorization?.requesterHttpProjection;
  if (!context || !authorization || !projection) return undefined;
  return async request => await resolveExternalActionRequesterServerRequestHeaders({
    context, effectActionId: authorization.binding.actionId, serverHttpBaseUrl: projection.serverHttpBaseUrl,
    method: request.method, path: request.path,
    ...(request.body === undefined ? {} : { body: request.body }),
  });
}

/** Admit this private acquisition once, before the Machine profile materializes a credential. */
export async function admitExternalActionMachineNpmProfileAcquisition(input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1;
  signal?: AbortSignal;
}>): Promise<MachineNpmProfileAdmissionResponseV1> {
  const projection = input.authorization.requesterHttpProjection;
  if (!projection) throw Object.assign(new Error('authentication_required'), { code: 'authentication_required' });
  const path = bindExternalActionExecutionAuthorizationVerifyHttpPathV1(input.authorization.binding.actionId);
  const body = { v: 1 as const, binding: input.authorization.binding, nativePurpose: 'machine_npm_profile_acquisition' as const,
    ...(input.authorization.binding.admittedMachineRole ? { admittedMachineRole: input.authorization.binding.admittedMachineRole } : {}) };
  const headers = await projection.createRequestHeaders({ effectActionId: input.authorization.binding.actionId,
    method: 'POST', path, body, ...(input.signal ? { signal: input.signal } : {}) });
  if (!headers) throw Object.assign(new Error('authentication_required'), { code: 'authentication_required' });
  const response = await axios.post<unknown>(`${projection.serverHttpBaseUrl}${path}`, body, {
    headers: { ...headers, 'Content-Type': 'application/json' },
    ...(input.signal ? { signal: input.signal } : {}), validateStatus: () => true,
  });
  const result = ExternalActionMachineNpmProfileAdmissionResponseV1Schema.safeParse(response.data);
  if (!result.success || result.data.ok && (response.status < 200 || response.status >= 300)) {
    throw Object.assign(new Error('authentication_failed'), { code: 'authentication_failed' });
  }
  return result.data;
}

/** The in-process reviewed-child issuer proves that this effect still spends its Bot parent. */
export function readAdmittedBotTemplateParentActionIdV1(context: ActionExecutorContext | undefined): string | null {
  const parent = readHostAdmittedReviewedRootV1(context);
  const actionId = context?.externalActionExecutionAuthorization?.binding.actionId;
  return parent && parent.actionId === actionId
    && BOT_TEMPLATE_ACTION_IDS_V1.some(candidate => candidate === actionId) ? parent.actionId : null;
}

/**
 * Whose sign-in carries out what an Agent or program only asked for, once the person approved it. Null for any other work.
 * The signed request proves what was asked, and never the approved Action itself: Home admits that as the
 * requester's own, as it does for the same Action without an approval. The daemon's own sign-in is never lent.
 */
export function resolveApprovedProposalAccount(input: Readonly<{ context: ActionExecutorContext | undefined; effectActionId: string }>):
  Readonly<{ ok: true; credentials: StoredCredentials; authorityCeiling?: 'account_automation' }> | ExternalActionHeaderRefusal | null {
  const authorization = input.context?.externalActionExecutionAuthorization;
  const binding = authorization?.binding;
  const replay = input.context?.approvedActionReplay;
  // While the approved Action runs, an owner that names its root names that Action, not the proposal.
  const namesRoot = binding?.actionId === input.effectActionId;
  if (!binding || binding.actionId !== 'approval.request.create' || namesRoot && !replay
    || !('authentication' in binding)) return null;
  const approval = input.context?.presentUserApproval;
  const approvedStep = readHostReviewedParentV1(input.context)?.actionId === approval?.actionId
    && readHostAdmittedReviewedChildV1(input.context)?.actionId === input.effectActionId;
  const requester = readRequesterAccountActionContext(authorization);
  if (!requester || !approval || !replay || !namesRoot && !approvedStep && approval.actionId !== input.effectActionId
    || approval.artifactId !== replay.artifactId || approval.requestId !== binding.requestId
    || binding.workflowActionOrigin
    || (binding.authentication.kind !== 'account' && binding.authentication.kind !== 'terminal')) {
    return refuseExternalActionHeaders('approval_replay_mismatch', binding.requestId);
  }
  // An Agent's proposal stays an Agent's work after the person allowed it.
  return { ok: true, credentials: requester.credentials,
    ...(binding.sessionActionOrigin || input.context?.authority === 'account_automation' ? { authorityCeiling: 'account_automation' as const } : {}) };
}

export function resolveExternalActionServerRequestHeaders(input: Readonly<{
  context: ActionExecutorContext | undefined;
  effectActionId: string;
  method: string;
  path: string;
  body?: unknown;
  daemonToken: string;
  serverIdentityId?: string;
  privateKey?: ExternalActionMachineRequestSigningKey;
  installationId?: string;
}>): Readonly<{ ok: true; headers: Readonly<Record<string, string>>;
  machineRpcAuthorization?: 'account' }> | ExternalActionHeaderRefusal {
  const authorization = input.context?.externalActionExecutionAuthorization;
  const refuse = (reason: ExternalActionHeaderRefusal['reason']): ExternalActionHeaderRefusal =>
    refuseExternalActionHeaders(reason, authorization?.binding.requestId);
  if (!authorization) {
    // Public Action execution never falls through to the daemon credential.
    // A direct PAT request may still complete daemon-local work while its Home
    // is unreachable, but any Home-bound effect remains closed.
    if (input.context?.externalActionCredential) return refuse('external_credential_without_authorization');
    return { ok: true, headers: { Authorization: `Bearer ${input.daemonToken}`,
      ...(input.context?.authority === 'account_automation' ? { [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' } : {}) } };
  }
  // This installation signs for the root that names it. A caller that was handed no key reads the installation's own
  // identity here, the one place that decides it; a root naming another installation, or a process without the
  // identity, is refused as before. The key stays inside this function and never reaches a handler or a log.
  const ownInstallation = input.privateKey ? null : readInstallationIdentityIfExistsSync();
  const namesOwnInstallation = ownInstallation?.installationId === authorization.binding.installationId;
  const privateKey = input.privateKey ?? (namesOwnInstallation ? ownInstallation?.privateKey : undefined);
  if (!privateKey) return refuse('signing_key_missing');
  const installationId = input.installationId ?? (namesOwnInstallation ? ownInstallation?.installationId : undefined);
  if (!installationId) return refuse('installation_id_missing');
  if (authorization.binding.serverIdentityId !== input.serverIdentityId) return refuse('dependency_home_identity_mismatch');
  const binding = authorization.binding;
  const publishesReviewComments = isReviewPublicationRequesterHttpEffect(binding, input);
  // The requester bearer is not target-bound: a Session-placed SCM child runs
  // with its inherited Machine target cleared and still spends this custody,
  // including its Session lookup that prepares the admitted root's own purpose.
  const contributed = publishesReviewComments ? null : resolveContributedActionRequesterHttpHeaders({ authorization,
    effectActionId: input.effectActionId, authority: input.context?.authority,
    caller: input.context?.actionCaller,
    ...(input.context?.externalActionTarget ? {} : { targetless: true as const }) });
  if (contributed) return contributed;
  // Session placement can clear an inherited routing target. Home reads for
  // the verified root still spend its exact admitted target and requester.
  const isWorkflowRunStorageRead = input.effectActionId === binding.actionId
    && isWorkflowRunContentReadActionIdV1(binding.actionId)
    && input.method.toUpperCase() === 'POST' && input.path === WORKFLOW_RUN_STORAGE_HTTP_PATH;
  const target = (publishesReviewComments ? binding.target : input.context?.externalActionTarget)
    // Run reads can use the computer only to relay the request. The storage proof still names it.
    ?? (isWorkflowRunStorageRead && 'credentialId' in binding && authorization.requesterHttpProjection ? binding.target : undefined)
    ?? (input.effectActionId === 'review.get' && binding.actionId === 'review.get' && 'credentialId' in binding
      && authorization.requesterHttpProjection ? binding.target : undefined)
    ?? (input.effectActionId === binding.actionId && input.method.toUpperCase() === 'GET' && input.body === undefined
      ? readRetainedVerifiedExternalActionRequester(authorization)?.authorization.binding.target
        // A token root's host-private HTTP projection is minted only after Home admitted the root; its
        // Session-placed children read Home as that root, so the admitted target is the retained proof's twin.
        ?? ('credentialId' in binding && authorization.requesterHttpProjection ? binding.target : undefined)
      : undefined);
  if (!target) return refuse('target_missing');
  // Before a memory change is proposed, its reader reads who can already see that memory. Nothing is
  // approved yet, so this signs for the proposal's own root, which Home admits for this read only.
  const proposalExposureRead = input.effectActionId === 'artifact.access.grants.list'
    && input.method.toUpperCase() === 'GET' && input.body === undefined && !input.context?.approvedActionReplay;
  const approvedProposal = proposalExposureRead ? null : resolveApprovedProposalAccount(input);
  if (approvedProposal) {
    return approvedProposal.ok ? { ok: true, headers: { Authorization: `Bearer ${approvedProposal.credentials.token}`,
      ...(approvedProposal.authorityCeiling ? { [AUTHORITY_CEILING_HEADER_V1]: approvedProposal.authorityCeiling } : {}) } } : approvedProposal;
  }
  const admittedChild = readHostAdmittedReviewedChildHttpProofV1(input.context);
  // Setup already spends its own child grant and Home purpose. Retain that
  // exact private issuer proof before the incumbent parent-purpose fallback.
  const independentChild = admittedChild?.actionId === input.effectActionId
    && isMachineSetupPlanOrApplyActionIdV1(input.effectActionId);
  const templateParentActionId = independentChild ? null
    : readAdmittedBotTemplateParentActionIdV1(input.context);
  const templateChild = templateParentActionId !== null;
  if (templateChild && !('credentialId' in binding)) {
    if (binding.accountId !== readAccountIdFromToken(input.daemonToken)) return refuse('template_account_mismatch');
    return { ok: true, machineRpcAuthorization: 'account', headers: { Authorization: `Bearer ${input.daemonToken}`,
      ...(input.context?.authority === 'account_automation' ? { [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' } : {}) } };
  }
  const managedReadEffect = input.method.toUpperCase() === 'POST'
    && input.path.split('?')[0] === managedMachineActionEndpointPathV1('machines.managed.get')
    ? managedAccountNativeReadEffectActionIdV1(binding.actionId, binding.managedAdmission?.input, input.effectActionId)
    : input.effectActionId;
  // Creation defaults spend their exact bound selection, not the template's
  // broader incumbent HTTP-purpose fallback.
  const defaultsRead = binding.projectSessionDefaultsAdmission !== undefined
    && isProjectSessionDefaultsPreparationReadActionIdV1(input.effectActionId);
  const effectActionId = publishesReviewComments ? binding.actionId
    : defaultsRead ? input.effectActionId : templateParentActionId ?? managedReadEffect;
  const reviewedChild = !publishesReviewComments && admittedChild?.actionId === input.effectActionId
    && !templateChild ? admittedChild : undefined;
  return {
    ok: true,
    headers: { ...createExternalActionAuthorizedRequestHeaders({
      authorization,
      effectActionId,
      target,
      installationId,
      method: input.method,
      path: input.path,
      ...(reviewedChild ? { reviewedChild } : {}),
      ...(input.body === undefined ? {} : { body: input.body }),
      privateKey,
    }),
    // The Home takes a step's signed start only together with the sign-in of the computer it made for that Run.
    ...(binding.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && 'authentication' in binding && binding.enrolledWorkflowRunStep
      ? { Authorization: `Bearer ${input.daemonToken}` } : {}) },
  };
}

/** A fresh managed continuation re-enters the same public Session Action owner.
 * The controller signs only its original acquire proof; Home admits and signs
 * the actual guest invocation with the original requester authority.
 */
export function isManagedSessionStartTransportAvailable(params: Readonly<{
  authorization?: ExternalActionExecutionAuthorizationV1;
  installationId: string;
  encryption?: NonNullable<Awaited<ReturnType<import('@/daemon/externalActions/executeExternalAction').ResolveExternalActionEncryption>>>;
}>): boolean {
  return isManagedChildTransportAvailable({ ...params, actionId: SESSION_SPAWN_NEW_ACTION_ID_V1 });
}

function isManagedChildTransportAvailable(params: Readonly<{
  authorization?: ExternalActionExecutionAuthorizationV1;
  installationId: string;
  encryption?: NonNullable<Awaited<ReturnType<import('@/daemon/externalActions/executeExternalAction').ResolveExternalActionEncryption>>>;
  actionId: string;
}>): boolean {
  const root = params.authorization?.binding;
  return root !== undefined && isManagedCreationContinuationRootV1(root.actionId, params.actionId)
    && root.installationId === params.installationId
    && root.target.kind === 'machine' && root.target.machineId === root.machineId
    && (root.accountEncryptionMode === 'plain' || root.accountEncryptionMode === 'e2ee'
      && ('authentication' in root && root.accountId !== root.custodianAccountId || params.encryption?.serverIdentityId === root.serverIdentityId));
}

type ManagedChildDispatchParams = Readonly<{
  input: SessionSpawnNewTargetedAuthoringInputV2;
  sessionCreationTag?: import('@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1').SessionCreationTagV1;
  approvedAsk?: NonNullable<ActionExecutorContext['externalRequesterPolicy']>['approvedAsk'];
  /** Host-local caller and parent projection only; never a serialized executor context. */
  context?: ActionExecutorContext;
  observeRecordedApprovalExecution?: (args: RecordedApprovalExecutionObservationArgs) => Promise<ActionExecuteResult>;
  authority?: ActionRequiredAuthority;
  invocation?: ExternalActionRequesterInvocationV1;
  continuation: NonNullable<ExternalActionExecutionAuthorizationRequestV1['managedContinuation']>;
  authorization: ExternalActionExecutionAuthorizationV1;
  installationId: string;
  privateKey: ExternalActionMachineRequestSigningKey;
  serverHttpBaseUrl: string;
  homeTarget?: ResolvedHomeTarget;
  credentials?: StoredCredentials;
  encryption?: NonNullable<Awaited<ReturnType<import('@/daemon/externalActions/executeExternalAction').ResolveExternalActionEncryption>>>;
  signal?: AbortSignal;
}>;
export async function dispatchManagedSessionStart(params: ManagedChildDispatchParams): Promise<ActionExecuteResult> {
  return dispatchManagedChild({ ...params, actionId: 'session.spawn_new', serverId: params.input.executionTarget.serverId,
    targetMachineId: params.input.executionTarget.machineId });
}

/** The enrolled guest resumes the admitted Run through the same creation transport. */
export async function dispatchManagedWorkflowStart(params: Omit<ManagedChildDispatchParams, 'input'> & Readonly<{
  input: import('@happier-dev/protocol/workflows/actionsV1').WorkflowRunStartRequestV1;
  project: import('@happier-dev/protocol/workflows/workflowWorkspaceV1').WorkflowProjectTargetV1;
  serverId: string;
}>): Promise<ActionExecuteResult> {
  return dispatchManagedChild({ ...params, actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
    targetMachineId: params.project.machineId,
    workflowProject: params.project });
}

/** A member's child on another Account's controller is sealed with a fresh installation codec. */
function isManagedChildFreshCodec(root: ExternalActionExecutionAuthorizationV1['binding']): boolean {
  return 'authentication' in root && root.accountId !== root.custodianAccountId && root.accountEncryptionMode === 'e2ee';
}

/** Only an own-Account e2ee managed child consumes the requester's Account material. */
export function managedChildRequiresRequesterMaterial(root: ExternalActionExecutionAuthorizationV1['binding']): boolean {
  return root.accountEncryptionMode === 'e2ee' && !isManagedChildFreshCodec(root);
}

async function dispatchManagedChild(params: Omit<ManagedChildDispatchParams, 'input'> & Readonly<{
  input: SessionSpawnNewTargetedAuthoringInputV2 | MachineSetupApplyInputV1 | MachineSetupPlanInputV1 | ReturnType<typeof MachineAdminAccessSetInputV1Schema.parse>
    | MachineAgentIsolationPreviewInputV1 | MachineAgentIsolationSetInputV1
    | import('@happier-dev/protocol/workflows/actionsV1').WorkflowRunStartRequestV1;
  actionId: 'session.spawn_new' | 'machines.setup.plan' | 'machines.setup.apply' | 'machines.setup.adminAccess.set'
    | 'machines.agentIsolation.preview' | 'machines.agentIsolation.set'
    | typeof WORKFLOW_RUN_START_ACTION_ID_V1; serverId: string; targetMachineId: string;
  workflowProject?: import('@happier-dev/protocol/workflows/workflowWorkspaceV1').WorkflowProjectTargetV1;
  retainedCreationSetup?: Parameters<typeof projectManagedMachineSetupCreationSourcesV1>[0];
}>): Promise<ActionExecuteResult> {
  const fail = (code: string): ActionExecuteFailure => ({ ok: false, errorCode: code, error: code });
  const root = params.authorization.binding;
  const reviewedParent = readHostReviewedParentV1(params.context);
  let invocation = params.context
    ? readExternalActionRequesterInvocation(params.context)
    : params.invocation;
  if (root.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && invocation?.sessionCreationDefaults) {
    const { sessionCreationDefaults, ...origin } = invocation;
    // The controller already consumed the bound placement. Carry the requester's
    // captured launch defaults to the guest without its controller operand.
    const { managedPresetAcquisition: _preset, managedPresetControllerAccess: _controller, ...launchDefaults } = sessionCreationDefaults;
    // Creation custody identifies the enrolled installation but carries no capability publication.
    const startProvenance = launchDefaults.startProvenance && projectSessionStartProvenanceForMachineVersionV1(
      launchDefaults.startProvenance, 1,
    );
    invocation = params.sessionCreationTag ? { ...origin, sessionCreationDefaults: { ...launchDefaults, startProvenance } } : origin;
  }
  // The answer that this start already has goes with it; its new computer checks it at the Home.
  if (params.approvedAsk && params.sessionCreationTag && invocation) invocation = { ...invocation, requesterPolicy: {
    actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, requestId: root.requestId, approvalRequired: true, approvedAsk: params.approvedAsk } };
  const managedChildCodec = isManagedChildFreshCodec(root);
  const reviewedAcquireRoot = root.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
    || (root.actionId === WORKFLOW_RUN_START_ACTION_ID_V1 && params.actionId === WORKFLOW_RUN_START_ACTION_ID_V1);
  const carriesInvocation = managedChildCodec || invocation !== undefined || reviewedParent !== null
    || reviewedAcquireRoot;
  if (!isManagedChildTransportAvailable(params)
    || (root.actionId === MANAGED_ACQUIRE_ACTION_ID_V1 || root.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1)
      && root.requestId !== params.continuation.creationRequestId) return fail('admission_unavailable');
  if (params.signal?.aborted) return fail('cancelled');
  let actionInput: unknown;
  let sessionInput: SessionSpawnNewTargetedAuthoringInputV2 | undefined;
  try {
    const home = params.homeTarget ?? await resolveCliHomeTarget({ kind: 'saved_profile', profileRef: params.serverId });
    const serverIdentityId = assertResolvedHomeTargetIdentity(home, root.serverIdentityId);
    const destination = normalizeServerHttpBaseUrl(params.serverHttpBaseUrl);
    const capturedHome = params.authorization.requesterHttpProjection;
    const capturedDestination = capturedHome?.accountId === root.accountId
      && capturedHome.serverIdentityId === serverIdentityId
      && normalizeServerHttpBaseUrl(capturedHome.serverHttpBaseUrl) === destination;
    // An Iroh runtime origin is not the descriptor's HTTPS application URL.
    // Only the existing verified private Home port can admit that destination.
    if (normalizeServerHttpBaseUrl(home.applicationUrl) !== destination
      && (!capturedDestination || !await capturedHome!.isCurrent())) return fail('target_unavailable');
    if (params.actionId === 'session.spawn_new') {
      const parsed = SessionSpawnNewTargetedAuthoringInputV2Schema.parse(params.input);
      sessionInput = { ...parsed, executionTarget: { ...parsed.executionTarget, serverId: serverIdentityId } };
      actionInput = projectSessionSpawnNewActionAuthoringInputV2(sessionInput);
    } else if (params.actionId === WORKFLOW_RUN_START_ACTION_ID_V1) {
      actionInput = WorkflowRunStartRequestV1Schema.parse(params.input);
    } else if (params.actionId === 'machines.setup.adminAccess.set') {
      const parsed = MachineAdminAccessSetInputV1Schema.parse(params.input);
      if (parsed.serverId !== serverIdentityId || parsed.machineId !== params.targetMachineId) return fail('target_unavailable');
      actionInput = parsed;
    } else if (params.actionId === 'machines.agentIsolation.preview' || params.actionId === 'machines.agentIsolation.set') {
      const parsed = (params.actionId === 'machines.agentIsolation.preview'
        ? MachineAgentIsolationPreviewInputV1Schema : MachineAgentIsolationSetInputV1Schema).parse(params.input);
      if (parsed.serverId !== serverIdentityId || parsed.machineId !== params.targetMachineId) return fail('target_unavailable');
      actionInput = parsed;
    } else if (params.actionId === 'machines.setup.plan') {
      const parsed = MachineSetupPlanInputV1Schema.parse(params.input);
      if (parsed.homeId !== serverIdentityId || parsed.machineId !== params.targetMachineId
        || parsed.sources !== undefined && (parsed.mode !== 'effects' || !params.retainedCreationSetup
          || !sameStrictJsonValue(parsed.sources, projectManagedMachineSetupCreationSourcesV1(params.retainedCreationSetup)))) return fail('target_unavailable');
      actionInput = parsed;
    } else {
      const parsed = MachineSetupApplyInputV1Schema.parse(params.input);
      if (parsed.homeId !== serverIdentityId || parsed.machineId !== params.targetMachineId) return fail('target_unavailable');
      actionInput = parsed;
    }
  } catch (error) { refuseExternalActionPhase('managed_child_projection', params.targetMachineId, error); return fail('target_unavailable'); }
  if (params.signal?.aborted) return fail('cancelled');
  // The ordinary spawn owner namespaces identity by Action and requester.
  // Preserve its fresh acquisition correlation across an explicit retry.
  const requestId = root.requestId;
  const target = { kind: 'machine' as const, machineId: params.targetMachineId,
    ...(params.workflowProject ? { project: params.workflowProject } : {}) };
  const binding: ExternalActionEncryptionBindingV2 = { serverIdentityId: root.serverIdentityId,
    accountId: root.accountId, actionId: params.actionId, requestId, target,
    ...('authentication' in root ? { authentication: { kind: root.authentication.kind, tokenEpoch: root.authentication.tokenEpoch } }
      : { credentialId: root.credentialId }) };
  let recipient: ReturnType<typeof ManagedEnrollmentInstallationV1Schema.parse> | undefined;
  if (carriesInvocation) {
    const path = '/v1/machines/managed/controller/context';
    const controller = readManagedCreationControllerV1(root);
    const body = { homeId: root.serverIdentityId, managedId: params.continuation.managedId,
      expectedIntentRevision: params.continuation.expectedIntentRevision,
      ...(controller ? { controller } : { requestId: root.requestId }), includeEnrollmentInstallation: true as const };
    // Session and Workflow placement both read the enrollment through their
    // reviewed acquire. The following guest dispatch still spends the root.
    const reviewedChild = reviewedAcquireRoot ? readHostAdmittedReviewedChildHttpProofV1(params.context) : undefined;
    if (reviewedAcquireRoot && reviewedChild?.actionId !== MANAGED_ACQUIRE_ACTION_ID_V1)
      return fail('admission_unavailable');
    try {
      const response = await axios.post<unknown>(`${params.serverHttpBaseUrl}${path}`, body, {
        headers: createExternalActionAuthorizedRequestHeaders({ authorization: params.authorization,
          effectActionId: reviewedChild?.actionId ?? root.actionId, target: root.target, installationId: params.installationId,
          ...(reviewedChild ? { reviewedChild } : {}),
          method: 'POST', path, body, privateKey: params.privateKey }),
        ...(params.signal ? { signal: params.signal } : {}), validateStatus: () => true,
      });
      const context = z.looseObject({ requestId: z.string(), enrollmentInstallation: ManagedEnrollmentInstallationV1Schema }).safeParse(response.data);
      if (response.status !== 200 || !context.success || context.data.requestId !== params.continuation.creationRequestId
        || context.data.enrollmentInstallation.machineId !== params.targetMachineId) return fail('admission_unavailable');
      recipient = context.data.enrollmentInstallation;
    } catch (error) {
      if (error instanceof SignedHomeAuthorizationHttpError) return error.failure;
      return fail(params.signal?.aborted ? 'cancelled' : 'admission_unavailable');
    }
  }
  // Each child is an independent invocation, not a reuse of the parent codec or
  // either Account's encryption key. Only the exact enrolled guest can open it.
  const invocationMaterial = managedChildCodec ? { type: 'dataKey' as const, machineKey: randomBytes(32) } : undefined;
  let childCrypto: Readonly<{ material: ExternalActionEncryptionMaterialV2; writePolicy: AdmittedAccountWritePolicy | 'invocation' }> | undefined;
  if (root.accountEncryptionMode === 'e2ee') {
    if (invocationMaterial) childCrypto = { material: invocationMaterial, writePolicy: 'invocation' };
    else {
      const requester = readRequesterAccountActionTransportContext(params.authorization);
      const credentials = requester?.credentials ?? params.credentials;
      if (!credentials || (requester && !await requester.isCurrent())) return fail('admission_unavailable');
      try {
        const account = await resolveCliAccountContentStorageContext({ credentials,
          serverBaseUrl: requester?.serverHttpBaseUrl ?? params.serverHttpBaseUrl, signal: params.signal });
        if (account.mode !== 'e2ee' || (requester && !await requester.isCurrent())) return fail('content_unavailable');
        childCrypto = { material: projectExternalActionAccountMaterialV2(account.material),
          writePolicy: account.admittedWritePolicy };
      } catch (error) { return parseActionExecuteFailure(error) ?? fail('content_unavailable'); }
    }
  }
  const baseEnvelope = ExternalActionRequestEnvelopeSchema.parse(projectNativeJsonValueForTransport(root.accountEncryptionMode === 'e2ee'
    ? sealExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, input: actionInput, ...childCrypto!, randomBytes,
        ...(params.actionId === 'session.spawn_new' ? { sessionSpawnAdmission: projectApiTokenSessionSpawnAdmissionV1(sessionInput) } : {}) })
    : { v: 1 as const, requestId, target, input: actionInput }));
  const envelope = recipient
    ? sealManagedCreationActionCodecV1({ authorization: params.authorization, actionId: params.actionId,
      continuation: params.continuation, envelope: baseEnvelope, recipient, kem: await loadXWingDraft11(),
      ...(invocationMaterial ? { material: invocationMaterial } : {}), randomBytes,
      ...(invocation ? { invocation } : {}),
      ...(params.sessionCreationTag ? { sessionCreationTag: params.sessionCreationTag } : {}),
      ...(reviewedParent ? { reviewedParent } : {}) }) : baseEnvelope;
  const body = ExternalActionExecutionAuthorizationRequestV1Schema.parse({ v: 1, machineId: target.machineId,
    envelope, managedContinuation: params.continuation });
  const path = `${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${params.actionId}`;
  const headers = createExternalActionAuthorizedRequestHeaders({ authorization: params.authorization,
    effectActionId: root.actionId, target: root.target, installationId: params.installationId,
    method: 'POST', path, body, privateKey: params.privateKey });
  const observe = (execution: ActionExecuteResult) => observeManagedChildApprovalExecution({
    execution: readMachineActionAnswerV1(params.actionId, execution, requestId),
    context: params.context, signal: params.signal,
    expectedOrigin: { actionId: params.actionId, requestId, accountId: root.accountId,
      serverIdentityId: root.serverIdentityId, machineId: target.machineId },
    // A signed source admission stands for the admitted child; only this
    // continuation's own cancel ends it (Home verifies each child mint).
    isCurrent: () => params.authorization.requesterHttpProjection?.isCurrent()
      ?? Promise.resolve(Boolean(readSessionOriginAgentStartAdmissionV1(params.context)) && !params.signal?.aborted),
    observeRecordedApprovalExecution: params.observeRecordedApprovalExecution });
  try {
    const response = await axios.post<unknown>(`${params.serverHttpBaseUrl}${path}`, body, {
      headers: { ...headers, 'Content-Type': 'application/json',
        ...(params.authority === 'account_automation' ? { [AUTHORITY_CEILING_HEADER_V1]: params.authority } : {}) },
      ...(params.signal ? { signal: params.signal } : {}), validateStatus: () => true,
    });
    if (response.status < 200 || response.status >= 300) {
      const error = ExternalActionHttpErrorSchema.safeParse(response.data);
      if (error.success && 'requestId' in error.data && error.data.requestId !== undefined
        && error.data.requestId !== envelope.requestId) return fail('invalid_action_output');
      return error.success ? projectRelayedHomeAuthorizationFailure(projectExternalActionHttpFailureV1(error.data)) : fail('target_unavailable');
    }
    if (envelope.v === 2 && childCrypto) return await observe(openExternalActionResponseV2({ envelope: response.data,
      binding, request: envelope, material: childCrypto.material }) ?? fail('invalid_encrypted_envelope'));
    const responseEnvelope = parseExternalActionResponseEnvelopeV1(response.data);
    return await observe(responseEnvelope && responseEnvelope.actionId === params.actionId
      && responseEnvelope.requestId === requestId ? readExternalActionResponseExecutionV1(responseEnvelope) : fail('invalid_envelope'));
  } catch (error) {
    if (error instanceof SignedHomeAuthorizationHttpError) return error.failure;
    refuseExternalActionPhase('managed_child_http', params.targetMachineId, error);
    if (params.signal?.aborted) return fail('cancelled');
    return {
      ...fail('target_unavailable'),
      requestId,
      failureCause: projectActionFailureCauseV1(error, 'managed_child.http'),
    };
  }
}

/** Signed Session/Workflow origins retain their own provenance instead of becoming host callers. */
export function readExternalActionRequesterInvocation(
  context: ActionExecutorContext,
): ExternalActionRequesterInvocationV1 | undefined {
  return projectExternalActionRequesterInvocationContextV1({ ...context,
    actionCaller: context.actionCaller ?? { kind: 'host' } }) ?? undefined;
}

/**
 * Project a child requester invocation from an admitted parent requester or
 * fallback Action context. Strips parent-bound consent, review, attribution,
 * policy and Session-creation defaults while preserving Agent Session provenance.
 */
export function projectChildExternalActionRequesterInvocation(input: Readonly<{
  retainedInvocation?: ExternalActionRequesterInvocationV1;
  fallbackContext?: ActionExecutorContext;
  authority?: ActionExecutorContext['authority'];
}>): ExternalActionRequesterInvocationV1 | undefined {
  if (input.retainedInvocation) {
    const {
      presentUserConfirmation: _confirmation,
      reviewedParent: _review,
      actionRequestAttributionV1: _attribution,
      sessionCreationDefaults: _creationDefaults,
      admittedSessionBirthSettings: _birthSettings,
      selectedProviderConnection: _selectedProviderConnection,
      requesterPolicy: _policy,
      refuseOnApprovalRequired: _refuseOnApprovalRequired,
      admittedPresetSecretBindingsV1: _presetBindings,
      admittedSessionRolesV1: _sessionRoles,
      ...caller
    } = input.retainedInvocation;
    return caller;
  }
  const fallback = input.fallbackContext;
  if (!fallback) return undefined;
  const sessionCaller = fallback.actionCaller?.kind === 'session' ? fallback.actionCaller : undefined;
  return readExternalActionRequesterInvocation({
    ...fallback,
    ...(sessionCaller ? {
      surface: fallback.surface ?? ('agent' as const),
      defaultSessionId: fallback.defaultSessionId ?? sessionCaller.sessionId,
    } : {}),
    ...(input.authority !== undefined ? { authority: input.authority } : {}),
  });
}

export async function dispatchManagedMachineSetup(params: Omit<Parameters<typeof dispatchManagedSessionStart>[0], 'input'> & Readonly<{
  input: MachineSetupApplyInputV1;
  serverId: string;
}>): Promise<ActionExecuteResult> {
  return dispatchManagedChild({ ...params, actionId: 'machines.setup.apply', targetMachineId: params.input.machineId });
}

/** The retained creation may read only its enrolled guest's current setup. */
export async function dispatchManagedMachineSetupPlan(params: Omit<ManagedChildDispatchParams, 'input'> & Readonly<{
  input: MachineSetupPlanInputV1; serverId: string;
  retainedCreationSetup?: Parameters<typeof projectManagedMachineSetupCreationSourcesV1>[0];
}>): Promise<ActionExecuteResult> {
  return dispatchManagedChild({ ...params, actionId: 'machines.setup.plan', targetMachineId: params.input.machineId });
}

/** Records creation intent through the existing signed child Action, on its exact guest. */
export async function dispatchManagedMachineAdminAccess(params: Omit<ManagedChildDispatchParams, 'input'> & Readonly<{
  input: ReturnType<typeof MachineAdminAccessSetInputV1Schema.parse>; serverId: string;
}>): Promise<ActionExecuteResult> {
  return dispatchManagedChild({ ...params, actionId: 'machines.setup.adminAccess.set', targetMachineId: params.input.machineId });
}

type ManagedAgentIsolationChild = Readonly<
  { actionId: 'machines.agentIsolation.preview'; input: MachineAgentIsolationPreviewInputV1 }
  | { actionId: 'machines.agentIsolation.set'; input: MachineAgentIsolationSetInputV1 }>;

export async function dispatchManagedMachineAgentIsolation(params: Omit<ManagedChildDispatchParams, 'input'>
  & ManagedAgentIsolationChild & Readonly<{ serverId: string }>): Promise<ActionExecuteResult> {
  return dispatchManagedChild({ ...params, targetMachineId: params.input.machineId });
}

/** Provenance for the incumbent local host Account path, not effect authority.
 * Home still mints and verifies every setup Action's exact target proof. */
export function isOriginalLocalManagedSetupContext(input: Readonly<{
  context: ActionExecutorContext; credentials: StoredCredentials; custodianAccountId: string; homeId: string;
}>): boolean {
  const { context, credentials } = input;
  const accountId = readAccountIdFromToken(credentials.token);
  const provenance = readAuthTokenProvenance(decodeJwtPayload(credentials.token), { allowLegacyHome: false });
  return Boolean(accountId && accountId === input.custodianAccountId
    && isMachineCliSignIn(credentials)
    && (context.surface === 'cli' || context.surface === 'ui') && context.actionCaller?.kind === 'host'
    && context.actionRequestId && context.serverIdentityId === input.homeId
    && (!context.runtimeAccountId || context.runtimeAccountId === accountId)
    && !('machineAdmission' in context && context.machineAdmission) && !context.externalActionCredential && !context.externalActionExecutionAuthorization
    && !context.rpcSessionAuthorization && !context.causalPermissionAuthority && !context.sessionInputSource
    && !context.runtimeRunId && !context.executionRunWorkflowRunId);
}

/** An admitted in-process child may originate its own ordinary setup Action for this daemon's Account. */
function isAdmittedLocalReviewedSetupContext(input: Readonly<{
  actionId: string; input: Readonly<{ machineId: string }>;
  context: ActionExecutorContext; credentials: StoredCredentials; custodianAccountId: string; homeId: string;
}>): boolean {
  const { credentials } = input;
  const context: RpcActionExecutorContext = input.context;
  const operation = readHostReviewedChildOperationV1(context, input.actionId, input.input);
  if (!isHostAdmittedReviewedChildPolicyV1(operation, input.actionId, input.input)) return false;
  const authorization = context.externalActionExecutionAuthorization;
  const binding = authorization?.binding;
  const verified = context.verifiedExternalActionRequester;
  const accountId = readAccountIdFromToken(credentials.token);
  const provenance = readAuthTokenProvenance(decodeJwtPayload(credentials.token), { allowLegacyHome: false });
  return Boolean(context.actionRequestId && context.serverIdentityId === input.homeId
    && accountId && accountId === input.custodianAccountId
    && context.runtimeAccountId === accountId
    && isMachineCliSignIn(credentials)
    && !context.externalActionCredential && !context.signal?.aborted
    && (!context.externalActionTarget || context.externalActionTarget.kind === 'machine'
      && context.externalActionTarget.machineId === input.input.machineId)
    && (!binding || verified?.authorization === authorization
      && operation?.parent.actionId === binding.actionId
      && binding.requestId === context.actionRequestId
      && binding.serverIdentityId === input.homeId
      && binding.machineId === input.input.machineId && binding.target.kind === 'machine'
      && binding.target.machineId === input.input.machineId
      && sameStrictJsonValue(context.externalActionTarget, binding.target)
      && accountId === binding.accountId && accountId === binding.custodianAccountId));
}

/** Original local host creation has no Session continuation proof. Its setup
 * re-enters the incumbent Account Action ingress, never an unsigned guest RPC. */
export async function dispatchLocalManagedMachineSetup(params: Readonly<{
  input: MachineSetupApplyInputV1;
  context: ActionExecutorContext;
  credentials: StoredCredentials;
  custodianAccountId: string;
  serverHttpBaseUrl: string;
  isCurrent(): Promise<boolean>;
  observeRecordedApprovalExecution?: (args: RecordedApprovalExecutionObservationArgs) => Promise<ActionExecuteResult>;
  /** The creation this computer sets itself up for; Home admits it only to that enrolled computer. */
  managedContinuation?: ExternalActionExecutionAuthorizationRequestV1['managedContinuation'];
}>): Promise<ActionExecuteResult> {
  return dispatchLocalManagedCreationAction({ ...params, actionId: 'machines.setup.apply', homeId: params.input.homeId,
    admittedSetupChild: true });
}

export async function dispatchLocalManagedMachineSetupPlan(params: Omit<Parameters<typeof dispatchLocalManagedMachineSetup>[0], 'input'> & Readonly<{
  input: MachineSetupPlanInputV1;
  retainedCreationSetup?: Parameters<typeof projectManagedMachineSetupCreationSourcesV1>[0];
}>): Promise<ActionExecuteResult> {
  if (params.input.sources !== undefined && (params.input.mode !== 'effects' || !params.retainedCreationSetup
    || !sameStrictJsonValue(params.input.sources, projectManagedMachineSetupCreationSourcesV1(params.retainedCreationSetup)))
    && !isAdmittedLocalReviewedSetupContext({ ...params, actionId: 'machines.setup.plan', homeId: params.input.homeId })) {
    return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
  }
  return dispatchLocalManagedCreationAction({ ...params, actionId: 'machines.setup.plan', homeId: params.input.homeId,
    admittedSetupChild: true });
}

export async function dispatchLocalManagedMachineAdminAccess(params: Omit<Parameters<typeof dispatchLocalManagedMachineSetup>[0], 'input'> & Readonly<{
  input: ReturnType<typeof MachineAdminAccessSetInputV1Schema.parse>; homeId: string;
  managedContinuation?: ExternalActionExecutionAuthorizationRequestV1['managedContinuation'];
}>): Promise<ActionExecuteResult> {
  return dispatchLocalManagedCreationAction({ ...params, actionId: 'machines.setup.adminAccess.set' });
}

export async function dispatchLocalManagedMachineAgentIsolation(params: Omit<Parameters<typeof dispatchLocalManagedMachineSetup>[0], 'input'>
  & ManagedAgentIsolationChild & Readonly<{ homeId: string;
    managedContinuation: NonNullable<ExternalActionExecutionAuthorizationRequestV1['managedContinuation']> }>): Promise<ActionExecuteResult> {
  return dispatchLocalManagedCreationAction(params);
}

async function dispatchLocalManagedCreationAction(params: Omit<Parameters<typeof dispatchLocalManagedMachineSetup>[0], 'input'> & Readonly<{
  input: MachineSetupApplyInputV1 | MachineSetupPlanInputV1 | ReturnType<typeof MachineAdminAccessSetInputV1Schema.parse>
    | MachineAgentIsolationPreviewInputV1 | MachineAgentIsolationSetInputV1;
  homeId: string; actionId: 'machines.setup.plan' | 'machines.setup.apply' | 'machines.setup.adminAccess.set'
    | 'machines.agentIsolation.preview' | 'machines.agentIsolation.set';
  managedContinuation?: ExternalActionExecutionAuthorizationRequestV1['managedContinuation'];
  admittedSetupChild?: true;
}>): Promise<ActionExecuteResult> {
  if (!isOriginalLocalManagedSetupContext({ ...params, homeId: params.homeId })
    && !(params.admittedSetupChild && isAdmittedLocalReviewedSetupContext(params)))
    return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
  const reviewedParent = readHostReviewedParentV1(params.context);
  const invocation = reviewedParent && params.managedContinuation ? readExternalActionRequesterInvocation(params.context) : undefined;
  const execution = await dispatchOriginalAccountAction({ actionId: params.actionId, input: params.input,
    requestId: params.context.actionRequestId!, target: { kind: 'machine', machineId: params.input.machineId },
    credentials: params.credentials, serverHttpBaseUrl: params.serverHttpBaseUrl, serverIdentityId: params.homeId,
    ...(params.managedContinuation ? { managedContinuation: params.managedContinuation } : {}),
    ...(invocation && reviewedParent ? { invocation: { ...invocation, reviewedParent } } : {}),
    ...(params.context.authority ? { authority: params.context.authority } : {}), isCurrent: params.isCurrent,
    ...(params.context.signal ? { signal: params.context.signal } : {}) });
  return observeManagedChildApprovalExecution({ execution, context: params.context, isCurrent: params.isCurrent,
    expectedOrigin: { actionId: params.actionId, requestId: params.context.actionRequestId!,
      accountId: params.custodianAccountId, serverIdentityId: params.homeId, machineId: params.input.machineId },
    observeRecordedApprovalExecution: params.observeRecordedApprovalExecution });
}

/** Use the receiving installation's own credential only for the carrier proof. */
export async function prepareAdmittedExternalActionHandoffCarrier(input: Readonly<{
  carrierPublicKey: string;
  installation: Readonly<{ machineId: string; installationId: string; privateKey: ExternalActionMachineRequestSigningKey }>;
  installedAccountToken: string;
  serverHttpBaseUrl: string;
  signal?: AbortSignal;
}> & (Readonly<{ authorization: ExternalActionExecutionAuthorizationV1; owned?: undefined }>
  | Readonly<{ authorization?: undefined; owned: Readonly<{ handoffId: string; sessionId: string; sourceMachineId: string }> }>)) {
  const { authorization, installation, signal } = input;
  const binding = authorization?.binding;
  const effectActionId = SESSION_HANDOFF_PREPARE_TARGET_ACTION_ID_V1;
  if (binding && (binding.actionId !== effectActionId || binding.machineId !== installation.machineId
    || binding.installationId !== installation.installationId || !binding.handoffContinuation)) {
    throw Object.assign(new Error('Handoff carrier is not admitted for this installation'), { code: 'handoff_admission_mismatch' });
  }
  const path = bindExternalActionExecutionAuthorizationHttpPathV1(effectActionId);
  const body = input.owned ? { v: 1, kind: 'owned_handoff_finite_carrier', ...input.owned,
    targetMachineId: installation.machineId, targetInstallationId: installation.installationId,
    carrierPublicKey: input.carrierPublicKey }
    : { v: 1, kind: 'handoff_finite_carrier', authorization: ExternalActionExecutionAuthorizationV1Schema.parse(input.authorization), carrierPublicKey: input.carrierPublicKey };
  const claim = (input.owned ? OwnedHandoffFiniteCarrierClaimV1Schema : HandoffFiniteCarrierClaimV1Schema).parse({ ...body,
    machineSignature: signExternalActionMachineRequestV1({ authorizationToken: authorization?.token ?? input.installedAccountToken, effectActionId,
      target: binding?.target ?? { kind: 'machine', machineId: installation.machineId },
      installationId: installation.installationId, requestId: input.owned ? input.owned.handoffId : input.authorization.binding.requestId,
      method: 'POST', path, body, privateKey: installation.privateKey }, signCliMachineInstallationMessage),
  });
  const result = await axios.post<unknown>(`${input.serverHttpBaseUrl}${path}`, claim, {
    headers: { authorization: `Bearer ${input.installedAccountToken}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() },
    ...(signal ? { signal } : {}), validateStatus: () => true,
  }).catch((error: unknown) => {
    signal?.throwIfAborted();
    if (axios.isAxiosError(error) && !error.response) {
      throw Object.assign(new Error('Home is unavailable for the handoff carrier request'), { code: 'transport_unavailable' });
    }
    throw error;
  });
  const response = result.data;
  if (result.status === 503 && typeof response === 'object' && response !== null
    && 'error' in response && response.error === 'transport_unavailable'
    && 'allowServerRelay' in response && typeof response.allowServerRelay === 'boolean') {
    return { kind: 'unavailable' as const, allowServerRelay: response.allowServerRelay };
  }
  if (result.status === 409 && typeof response === 'object' && response !== null
    && 'error' in response && response.error === MACHINE_ENDPOINT_PROOF_REQUIRED) {
    throw Object.assign(new Error(MACHINE_ENDPOINT_PROOF_REQUIRED_MESSAGE), { code: MACHINE_ENDPOINT_PROOF_REQUIRED });
  }
  if (result.status !== 200) {
    throw Object.assign(new Error('Home refused the installed handoff carrier claim'), { code: 'handoff_admission_mismatch' });
  }
  if (!response || typeof response !== 'object' || !('allowServerRelay' in response) || typeof response.allowServerRelay !== 'boolean'
    || !('prepared' in response) || !('endpoint' in response) || !('grant' in response)) {
    throw Object.assign(new Error('Home returned invalid handoff carrier data'), { code: 'handoff_admission_mismatch' });
  }
  return {
    kind: 'ready' as const,
    carrier: AdmittedFiniteTransferCarrierV1Schema.parse({ endpoint: response.endpoint, grant: response.grant }),
    prepared: HandoffFiniteExportPreparedV1Schema.parse(response.prepared),
    allowServerRelay: response.allowServerRelay,
  };
}

/** Continue the accepted handoff after its original Session publisher quiesces. */
export async function prepareExternalActionHandoffContinuationAuthorization(input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1;
  handoffId: string;
  holdTarget?: true;
  /** The TARGET preflight that authorized this handoff's workspace capture; Home copies its admission onto the leaf. */
  targetCapturePreflight?: ExternalActionExecutionAuthorizationV1;
  actionId: string;
  input: unknown;
  machineId: string;
  sourceMachineId: string;
  sourceInstallationId: string;
  privateKey: ExternalActionMachineRequestSigningKey;
  serverHttpBaseUrl: string;
  /** The requester Account's own material, in either stored form. */
  credentials: StoredCredentials;
  /** Receives the typed reason when no child is prepared. */
  onRefused?: (reason: ExternalActionHandoffAuthorizationRefusalReason) => void;
  signal?: AbortSignal;
}>): Promise<ExternalActionExecutionAuthorizationV1 | null> {
  return prepareExternalActionHandoffAuthorization({ ...input, phase: 'continuation' });
}

export type ExternalActionHandoffAuthorizationRefusalReason = 'cancelled' | 'root_binding' | 'account_material_unavailable'
  | 'home_refused' | 'child_invalid' | 'child_mismatch' | 'construction_failed';

/** Read only the exact admitted peers while the original Session publisher remains current. */
export async function prepareExternalActionHandoffPreflightAuthorization(input: Omit<
  Parameters<typeof prepareExternalActionHandoffContinuationAuthorization>[0], 'handoffId' | 'actionId' | 'targetCapturePreflight'
>): Promise<ExternalActionExecutionAuthorizationV1 | null> {
  return prepareExternalActionHandoffAuthorization({ ...input, phase: 'preflight', actionId: 'session.handoff' });
}

async function prepareExternalActionHandoffAuthorization(input: Omit<
  Parameters<typeof prepareExternalActionHandoffContinuationAuthorization>[0], 'handoffId' | 'targetCapturePreflight'
> & Readonly<{ phase: 'preflight'; handoffId?: never; targetCapturePreflight?: never }
  | { phase: 'continuation'; handoffId: string; targetCapturePreflight?: ExternalActionExecutionAuthorizationV1 }>): Promise<ExternalActionExecutionAuthorizationV1 | null> {
  const refused = (reason: ExternalActionHandoffAuthorizationRefusalReason): null => {
    input.onRefused?.(reason);
    return null;
  };
  try {
    if (input.signal?.aborted) return refused('cancelled');
    const root = ExternalActionExecutionAuthorizationV1Schema.parse(input.authorization);
    const binding = root.binding;
    const admission = binding.handoffAdmission;
    const controller = admission && readExternalActionHandoffControllerV1(admission);
    if (binding.actionId !== 'session.handoff' || binding.handoffContinuation || binding.handoffPreflight || !admission || !controller
      || binding.machineId !== input.sourceMachineId || binding.installationId !== input.sourceInstallationId
      || controller.machineId !== input.sourceMachineId || controller.installationId !== input.sourceInstallationId
      || ![admission.sourceMachineId, admission.targetMachineId].includes(input.machineId)) return refused('root_binding');
    const target = { kind: 'machine' as const, machineId: input.machineId };
    const actionId = ExternalActionActionIdV1Schema.parse(input.actionId);
    const handoffAdmission = { sessionId: admission.sessionId, sourceMachineId: admission.sourceMachineId,
      targetMachineId: admission.targetMachineId };
    // Only a TARGET leaf presents the capture's preflight, and only one that carries Home's admission.
    const copiedAdmission = input.phase === 'continuation' && input.machineId === admission.targetMachineId
      && input.targetCapturePreflight ? readExternalActionHandoffWorkspaceTargetAdmissionV1(input.targetCapturePreflight.binding) : undefined;
    const capturePreflight = copiedAdmission ? input.targetCapturePreflight : undefined;
    const admitted = binding.accountEncryptionMode === 'e2ee' ? await resolveCliAccountContentStorageContext({
      credentials: input.credentials, serverBaseUrl: input.serverHttpBaseUrl, signal: input.signal,
    }).catch(error => {
      // The requester's sign-in holds no keys that fit this Account.
      if (error instanceof Error && 'code' in error && error.code === 'account_storage_currentness_unavailable') return null;
      throw error;
    }) : undefined;
    if (binding.accountEncryptionMode === 'e2ee' && admitted?.mode !== 'e2ee') return refused('account_material_unavailable');
    const envelope = admitted?.mode === 'e2ee'
      // The opener's canonical binding: sign-in evidence stays on the root, not in the ciphertext.
      ? { ...sealExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
          binding: projectExternalActionEncryptionBindingV2({ ...binding, actionId, target }),
          input: input.input, material: projectExternalActionAccountMaterialV2(admitted.material),
          writePolicy: admitted.admittedWritePolicy, randomBytes }), handoffAdmission }
      : { v: 1 as const, requestId: binding.requestId, target, input: input.input, handoffAdmission };
    const body = ExternalActionExecutionAuthorizationRequestV1Schema.parse({ v: 1, machineId: input.machineId,
      envelope,
      ...(input.phase === 'preflight' ? { handoffPreflight: { authorization: root } }
        : { handoffContinuation: { authorization: root, handoffId: input.handoffId,
            ...(input.holdTarget ? { holdTarget: true as const } : {}),
            ...(capturePreflight ? { targetCapturePreflight: capturePreflight } : {}) } }),
    });
    const path = bindExternalActionExecutionAuthorizationHttpPathV1(actionId);
    const response = await axios.post<unknown>(`${input.serverHttpBaseUrl}${path}`, body, {
      headers: { ...createExternalActionAuthorizedRequestHeaders({ authorization: root,
        effectActionId: 'session.handoff', target: binding.target, installationId: input.sourceInstallationId,
        privateKey: input.privateKey, method: 'POST', path, body }), 'Content-Type': 'application/json',
        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() },
      timeout: input.signal ? 0 : 15_000,
      ...(input.signal ? { signal: input.signal } : {}), validateStatus: () => true,
    });
    if (input.signal?.aborted) return refused('cancelled');
    if (response.status < 200 || response.status >= 300) return refused('home_refused');
    const child = ExternalActionExecutionAuthorizationAnswerV1Schema.safeParse(response.data);
    if (!child.success) return refused('child_invalid');
    const next = child.data.binding;
    const expectedInstallation = input.machineId === admission.sourceMachineId
      ? admission.sourceInstallationId : admission.targetInstallationId;
    if (next.accountId !== binding.accountId || next.serverIdentityId !== binding.serverIdentityId
      || next.accountEncryptionMode !== binding.accountEncryptionMode
      || next.machineId !== input.machineId || next.installationId !== expectedInstallation
      || next.actionId !== actionId || next.requestId !== binding.requestId
      || next.requestEnvelopeDigest !== computeExternalActionRequestEnvelopeDigestV1(body.envelope)
      || !externalActionTargetsEqualV1(next.target, target)
      || !sameStrictJsonValue(next.handoffAdmission, admission)
      || !sameStrictJsonValue(next.sessionActionOrigin, binding.sessionActionOrigin)
      || !sameStrictJsonValue(next.sessionActionSource, binding.sessionActionSource)
      || !sameStrictJsonValue(next.handoffContinuation, input.phase === 'preflight' ? undefined : {
        rootRequestId: binding.requestId, rootRequestEnvelopeDigest: binding.requestEnvelopeDigest, handoffId: input.handoffId,
        ...(input.holdTarget ? { holdTarget: true as const } : {}),
        ...(copiedAdmission ? { workspaceTargetAdmission: copiedAdmission } : {}) })
      // Home adds its admission of the TARGET to every TARGET preflight; the binding schema already pins it to
      // this exact TARGET, requester and custodian, so only the root facts are compared here.
      || !sameStrictJsonValue(next.handoffPreflight && { rootRequestId: next.handoffPreflight.rootRequestId,
        rootRequestEnvelopeDigest: next.handoffPreflight.rootRequestEnvelopeDigest }, input.phase === 'preflight' ? {
        rootRequestId: binding.requestId, rootRequestEnvelopeDigest: binding.requestEnvelopeDigest } : undefined)
      || ('authentication' in binding ? !('authentication' in next)
        || !sameStrictJsonValue(next.authentication, binding.authentication)
        : !('credentialId' in next) || next.credentialId !== binding.credentialId
          || next.principalId !== binding.principalId || !sameStrictJsonValue(next.grant, binding.grant))) return refused('child_mismatch');
    return child.data;
  } catch (error) {
    if (error instanceof SignedHomeAuthorizationHttpError) throw error;
    refuseExternalActionPhase('handoff_authorization', input.machineId, error);
    return refused('construction_failed');
  }
}

type ExternalActionAuthorizationVerificationScope = {
  closed: boolean;
  keys: Map<string, 'unused' | 'consumed'>;
};

const externalActionAuthorizationVerifications = new AsyncLocalStorage<ExternalActionAuthorizationVerificationScope>();

/**
 * Lets requester preparation consume the successful Home verification for the
 * same signed Action once within an approval replay or managed creation invocation.
 */
export async function withScopedExternalActionAuthorizationVerification<T>(
  run: () => Promise<T>,
): Promise<T> {
  const existing = externalActionAuthorizationVerifications.getStore();
  if (existing && !existing.closed) return await run();
  const state: ExternalActionAuthorizationVerificationScope = {
    closed: false,
    keys: new Map(),
  };
  return await externalActionAuthorizationVerifications.run(state, async () => {
    try {
      return await run();
    } finally {
      state.closed = true;
      state.keys.clear();
    }
  });
}

export async function verifyExternalActionExecutionAuthorizationCurrent(input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1;
  effectActionId: string;
  target: ExternalActionTargetV1;
  privateKey: ExternalActionMachineRequestSigningKey;
  installationId: string;
  serverHttpBaseUrl: string;
  managedFiniteWakeTarget?: ManagedWakeTargetV1;
  retainedDiscussionSource?: SessionInputSourceSessionV1;
  /** This verification admits the replay of a stored Ask the person allowed; Home checks that the requester still has the role it was made with. */
  approvedAskReplay?: true;
  /** Approval replay can report Home's verified Session source refusal as stale. */
  onSessionSourceNotCurrent?: (failure: SignedHomeAuthorizationHttpError) => void;
  signal?: AbortSignal;
  homeReadConnection?: HomeReadConnection;
}>): Promise<boolean> {
  const scope = externalActionAuthorizationVerifications.getStore();
  const verificationKey = scope && !scope.closed
    ? JSON.stringify([
        input.serverHttpBaseUrl,
        input.installationId,
        input.effectActionId,
        encodeExternalActionResolvedTargetV1(input.target),
        input.authorization.token,
        input.authorization.binding,
        input.managedFiniteWakeTarget ?? null,
        input.retainedDiscussionSource ?? null,
        input.approvedAskReplay ?? null,
      ])
    : null;
  if (
    scope
    && !scope.closed
    && verificationKey
    && !input.signal?.aborted
    && scope.keys.get(verificationKey) === 'unused'
  ) {
    scope.keys.set(verificationKey, 'consumed');
    traceExternalActionInnerStage('requester.root_verification.witness_hit', {});
    return true;
  }
  const path = bindExternalActionExecutionAuthorizationVerifyHttpPathV1(
    input.authorization.binding.actionId,
  );
  const body = { v: 1 as const, binding: input.authorization.binding,
    ...(input.authorization.binding.admittedMachineRole ? { admittedMachineRole: input.authorization.binding.admittedMachineRole } : {}),
    ...(input.managedFiniteWakeTarget ? { managedFiniteWakeTarget: input.managedFiniteWakeTarget } : {}),
    ...(input.retainedDiscussionSource ? { retainedDiscussionSource: input.retainedDiscussionSource } : {}) };
  try {
    const response = await exchangeAfterHomeReconnect(input.homeReadConnection, input.signal, async () => {
      const headers = createExternalActionAuthorizedRequestHeaders({
        authorization: input.authorization,
        effectActionId: input.effectActionId,
        target: input.target,
        installationId: input.installationId,
        method: 'POST',
        path,
        body,
        privateKey: input.privateKey,
      });
      const reply = await axios.post<unknown>(`${input.serverHttpBaseUrl}${path}`, body, {
        headers: { ...headers, 'Content-Type': 'application/json',
          ...(input.approvedAskReplay ? { [APPROVED_ASK_REPLAY_VERIFY_HEADER_V1]: '1' } : {}) },
        timeout: input.signal ? 0 : 15_000,
        ...(input.signal ? { signal: input.signal } : {}),
        validateStatus: () => true,
      });
      if (input.homeReadConnection && reply.status >= 500) {
        const responseHeaders = reply.headers instanceof AxiosHeaders ? reply.headers
          : { get: (name: string) => reply.headers?.[name.toLowerCase()] ?? reply.headers?.[name] };
        throw createHttpStatusError(reply.status, 'External Action authorization is unavailable', undefined,
          readServerRefusalCode(reply.data), readRetryLaterReason(responseHeaders));
      }
      return reply;
    });
    traceExternalActionInnerStage('requester.root_verification.http', { httpStatus: response.status });
    if (response.status === 401 || response.status === 403) {
      const refusal = readSignedHomeAuthorizationHttpError(response.status, response.data, path);
      if (refusal?.code === 'present_user_required'
        || (input.approvedAskReplay && (refusal?.code === 'credential_scope_denied'
          || (refusal?.code === 'invalid_token' && refusal.authorizationRefusal === 'principal')))) {
        throw refusal;
      }
    }
    if (response.status === 409 && input.authorization.binding.actionId === 'workflow.run.start') {
      const refusal = ExternalActionHttpErrorSchema.safeParse(response.data);
      if (refusal.success && 'code' in refusal.data && (refusal.data.code === 'approval_stale'
        || refusal.data.code === 'workflow_requester_confirmation_required')) {
        throw new SignedHomeAuthorizationHttpError(response.status, {
          ...projectExternalActionHttpFailureV1(refusal.data), errorCode: refusal.data.code,
        }, undefined);
      }
    }
    if (response.status < 200 || response.status >= 300) {
      const failure = createHttpStatusError(response.status, 'External Action authorization is unavailable');
      refuseExternalActionPhase('signed_root_http_status', input.authorization.binding.machineId, failure, {
        ...readSessionInputAdmissionDiagnostic(input.authorization.binding), httpStatus: response.status,
      });
      rethrowRequesterHomeReadFailure(failure);
      return false;
    }
    const parsed = ExternalActionExecutionAuthorizationVerifyResponseV1Schema.safeParse(response.data);
    if (!parsed.success) refuseExternalActionPhase('signed_root_http_response', input.authorization.binding.machineId, parsed.error);
    if (
      parsed.success
      && scope
      && !scope.closed
      && verificationKey
      && !scope.keys.has(verificationKey)
    ) {
      scope.keys.set(verificationKey, 'unused');
    }
    return parsed.success;
  } catch (error) {
    if (error instanceof SignedHomeAuthorizationHttpError) {
      refuseExternalActionPhase('signed_root_http_status', input.authorization.binding.machineId, error, {
        ...readSessionInputAdmissionDiagnostic(input.authorization.binding), httpStatus: error.response.status,
      });
      if (error.response.status === 401 && input.onSessionSourceNotCurrent
        && (error.authorizationRefusal === 'source_before_principal' || error.authorizationRefusal === 'source_after_principal')) {
        input.onSessionSourceNotCurrent(error);
        return false;
      }
      throw error;
    }
    if (isExternalActionRequestAbort(error, input.signal)) throw error;
    refuseExternalActionPhase('signed_root_http_request', input.authorization.binding.machineId, error);
    rethrowRequesterHomeReadFailure(error);
    return false;
  }
}
