import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { deriveSessionInputActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { readHappierStructuredInputV1FromMeta } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { buildProtectedSessionInputTextRecordV1, buildTrustedHostSessionInputAdmissionV1, projectSettledSessionInputMeta, readSessionInputAuthority, readSessionInputRequest, settleSessionInputRequest, SessionInputAdmissionReceiptV1Schema, SessionMessageSendActionResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { createConfirmedSessionSendClaimV1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { deliverSessionInputV1 } from '@happier-dev/plugin-sdk/sessions';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1 } from '@happier-dev/triage-sources/runtime';
import { INTERNAL_TASK_SOURCE_INSTANCE_ID_V1, INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1, TriageComposerEntryIdentityValueV1Schema } from '@happier-dev/triage-protocol/v1';
import { openLocalWorktreeCheckout } from '@/rpc/handlers/fileSystem/worktreeCheckout';
import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { copyDesignWorkToRepo } from '../../../../../packages/plugins/design/src/actions/designRepoWork';
import { DesignWorkV1Schema } from '../../../../../packages/plugins/design/src/artifacts/designWorkV1';
import { createDaemonDesignRenderRoute } from '@/daemon/browser/sidecar/designRenderRoute';
import { createDaemonRuntimeActionExecutor } from '@/daemon/runtimeActionExecutor';
import { createSessionImageMediaWriter } from '@/session/media/createSessionImageMediaWriter';
import { createTransferPathAllowanceRegistry } from '@/transfers/targets/createTransferPathAllowanceRegistry';
import { UserMessageSchema } from '@/api/types';
import { prepareSessionInputForProviderDispatch } from '@/agent/runtime/turns/prepareSessionInputForProviderDispatch';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from '../../../../../packages/plugins/triage/src/internalTasks/configuration';
import { buildTriageEntryAttachmentDraftV1 } from '../../../../../packages/plugins/triage/src/composer/mutationPlan';
import { TRIAGE_ENTRY_ATTACHMENT_LOCAL_ID_V1, TriageComposerEntryAttachmentValueV1Schema } from '../../../../../packages/plugins/triage/src/composer/attachmentValue';
import { createTriageEntryAttachmentRuntime } from '../../../../../packages/plugins/triage/src/composer/attachmentRuntime';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomBytes, randomUUID } from 'node:crypto';
import { createReviewRecordPortV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewCommentActionOutputSchemasV1 } from '@happier-dev/protocol/reviews/comments/actions';
import { createAcknowledgedAccountArtifactTransport, createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createCliReviewCommentActionExecutorFromCredentials } from '@/agent/reviews/comments/executor';
import { registerReviewCommentRoutes } from '../../../../server/sources/app/reviews/comments/routes';
import { registerReviewReadRoutes } from '../../../../server/sources/app/reviews/readRoutes';
import { pluginDataRoutes } from '../../../../server/sources/app/api/routes/plugins/data/pluginDataRoutes';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { TRIAGE_PLUGIN } from '../../../../../packages/plugins/triage/src/manifest';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/invocation';
import {
  PluginAvailabilityActionHttpPathsV1,
  PluginAvailabilityCollectionWritersClaimActionOutputV1Schema,
  type PluginAvailabilityCollectionWritersClaimActionInputV1,
} from '@happier-dev/protocol/plugins/availability';
import { computePluginManifestDigestV2 } from '@happier-dev/protocol/plugins/manifest/digest';
import { TodoItemV1StoredSchema } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, TriageSourcesContributionProtocolV1 } from '@happier-dev/triage-protocol/v1';
import {
  TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1,
  TriageStartEntrySessionInputV1Schema,
  TriageStartEntrySessionResultV1Schema,
  canRetryTriageOutsideTakeV1,
} from '../../../../../packages/plugins/triage/src/actions/entrySessionProtocol';
import { formatHappierMcpToolFailure } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { fetchEncryptedTranscriptPageLatest } from '@/api/session/fetchEncryptedTranscriptWindow';
import { materializeNextPendingQueueV2Message, resolveAcceptedPendingQueueV2Delivery } from '@/api/session/pendingQueueV2Transport';
import { enqueueSessionPendingByMachineOnSocket } from '@/api/machine/enqueueSessionPendingByMachine';
import { installDaemonMachineAdmissionTransport } from '@/daemon/machineAdmissionTransport';
import { mkdir, readFile, symlink, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { ApiSessionClient } from '@/api/session/sessionClient';
import { findTranscriptEncryptedMessageByLocalIdV2 } from '@/api/session/transcriptMessageLookup';
import { createInitialHostRuntimeActivityMutation } from '@/agent/runtime/session/activity/createHostRuntimeActivityProjection';
import { createRuntimeTranscriptProjector } from '@/agent/runtime/session/transcripts/projectRuntimeTranscriptEvent';
import nacl from 'tweetnacl';
import { beforeAll, beforeEach, expect, it, onTestFinished, vi } from 'vitest';

import type { ActionId } from '@happier-dev/protocol';
import { RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER, sealMachineSessionSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { mutateProjectAccountRows } from '../../../../server/sources/app/projects/projectAccountRowService';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, type StartProjectV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { createSessionDataKeyCipher } from '@/api/encryption';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { AccountPqEnrollmentMutationResponseV1Schema, enrollAccountFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DISCUSSION_AGENT_POST_EVENT_V1, DiscussionAgentPublisherPublicationV1Schema, DiscussionAgentPublisherResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { DiscussionSecondOpinionStartResultV1Schema } from '@happier-dev/protocol/discussions/secondOpinionActions';
import { SessionTurnMutationV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { ACTION_INVOKE_ACTION_ID_V1, WORKFLOW_RUN_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { sealWorkflowRunAcceptedEnvelopesV1, WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { materializeWorkflowAcceptedSnapshotFixture } from '../../../../server/sources/testkit/workflowAcceptedSnapshot';
import { ACCOUNT_CHANGE_REFUSAL_V1, RUN_STEPS_CHANGE_REFUSAL_V1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { resolvePluginActionCaller } from '@/plugins/runtime/invocation/services/actionCaller';
import { InternalTaskMutationOutputSchema, InternalTaskReadOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { INTERNAL_TASK_READ_ACTION_ID_V1, INTERNAL_TASK_TRANSITION_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { createTodoItemV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { InternalTaskCreateOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { bindTaskResourcePathV1 } from '@happier-dev/protocol/todos/taskResourceClientV1';
import { TaskAccessGrantMutationResponseV1Schema, TaskResourceV1Schema, type TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceV1';
import { DATABASE_PLUGIN_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1, databaseActionLocalIdV1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { ACTIONS_SETTINGS_DEFAULTS_MIGRATION_V1 } from '@happier-dev/protocol/actions/actionSettings';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { readRequestPluginChangesV1, type RequestPluginDataV1 } from '@happier-dev/protocol/plugins/data/requestPluginDataV1';
import { bindPresentUserActionConfirmationV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import { projectExternalActionRequesterInvocationV1, projectRequesterActionChoicesV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { digestScopedSessionKey } from '@happier-dev/protocol/crypto/scopedSessionKeyDigestV1';
import { sealAdmittedMachineInstallationDataKeyEnvelopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';
import { projectApiTokenSessionSpawnAdmissionV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { admitSessionSpawnNewTargetedAuthoringInputV2, SessionSpawnNewMachineActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { readRestrictedSpawnSessionIdentityV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { ApprovalRequestV2Schema, StoredApprovalRequestSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalExecutionOriginV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { resolveApprovalExecutor } from '@happier-dev/protocol/approvals/resolveApprovalExecutor';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT } from '@happier-dev/protocol/sessions/runtime/activity/transport';
import { createDeploymentSocketHome } from '../../../../server/sources/testkit/deploymentSocketHome.testkit.mjs';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { makeShareEligibleForTest } from '../../../../server/sources/testkit/shareEligibility.testkit';
import { createSignedAccountContentBinding } from '../../../../server/sources/testkit/accountEncryption';
import { accessKeysRoutes } from '../../../../server/sources/app/api/routes/accessKeys/accessKeysRoutes';
import { registerDiscussionRoutes } from '../../../../server/sources/app/api/routes/discussions/registerDiscussionRoutes';
import { registerConnectedAccountAttemptTransactionRoutes } from '../../../../server/sources/app/api/routes/connect/connectedAccountAttemptTransactions/registerConnectedAccountAttemptTransactionRoutes';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '../../../../server/sources/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import { sessionPendingRoutes } from '../../../../server/sources/app/api/routes/session/pendingRoutes';
import { sessionRoutes } from '../../../../server/sources/app/api/routes/session/sessionRoutes';
import { registerAutomationActionIndexRoutes } from '../../../../server/sources/app/api/routes/automations/registerAutomationActionIndexRoutes';
import { automationRoutes } from '../../../../server/sources/app/api/routes/automations/automationRoutes';
import { kvRoutes } from '../../../../server/sources/app/api/routes/kv/kvRoutes';
import { createRequesterActionsHostExecutor } from '@/plugins/runtime/invocation/services/requesterActions';
import { taskRoutes } from '../../../../server/sources/app/api/routes/todos/taskRoutes';
import { auth } from '../../../../server/sources/app/auth/auth';
import { db } from '../../../../server/sources/storage/db';
import { commitMachineRecipientKeyEnvelopesInTx, listMachineAccessGrantsInTx, readActiveMachineAdmissionInTx, readMachineRecipientCensusInTx, removeMachineAccessGrantInTx } from '../../../../server/sources/app/machines/machineAccess';
import { inTx } from '../../../../server/sources/storage/inTx';
import { createPresentUserSessionAccessAuthentication } from '../../../../server/sources/app/session/access/sessionAccessAuthentication.testkit';
import { materializeNextPendingMessage, resolveAcceptedPendingDelivery, settlePendingInputAdmission } from '../../../../server/sources/app/session/pending/pendingMessageService';
import { applySessionTurnMutation, createSessionMessage } from '../../../../server/sources/app/session/sessionWriteService';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { SESSION_MESSAGE_REPLY_MUTATE_EVENT_V1, SessionMessageReplyMutationResultV1Schema, SessionMessageReplyMutationV1Schema, SessionMessageReplyProgressV1Schema,
  type SessionMessageReplyMutationV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { createSessionAccountActionExecutor } from '@/mcp/runtime/createSessionAccountActionExecutor';
import { sealMachineRecipientEnvelopeFixture, setEligibleMachineAccessGrantInTx } from '../../../../server/sources/testkit/machineAccessGrant.testkit';

import type { AgentSessionRuntime, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { dispatchCurrentAgentRuntimeDaemonServiceRequest } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthorityClient';
import { createTurnRequester } from '@/agent/runtime/session/turn/turnRequester';
import { createSessionDaemonAuthorityFixture } from '@/mcp/runtime/sessionDaemonAuthority.testkit';
import { stampTurnFacts } from '@/agent/runtime/session/turn/stampTurnFacts';
import { registerDiscussionAgentPublisher } from '@/discussions/discussionAgentPublisher';
import { relayDiscussionAgentPublication as relayToSourceSession } from '@/discussions/relayDiscussionAgentPublication';
import { callSessionRpc } from '@/session/transport/rpc/sessionRpc';
import { callExactMachineRpc } from '@/session/transport/rpc/machineRpc';
import { projectAgentRuntimeDaemonServiceTurnWitnessV1, type AgentRuntimeDaemonServiceTurnWitnessV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceTurnWitness';
import { createSessionSocketTransport } from '@/api/session/connection/createSessionSocketTransport';
import { authorizeMachineRpcRequest, verifyMachineRpcAdmissionCurrent } from '@/api/machine/machineRpcAuthorization';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createMachineSocketTransport } from '@/api/machine/connection/createMachineSocketTransport';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { ApiMachineClient } from '@/api/apiMachine';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { dispatchOriginalAccountAction, verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { publishServerHttpRuntimeOrigin, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import axios from '@/api/client/credentialAxios';
import { configuration, reloadConfiguration } from '@/configuration';
import { fetchServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { readAccountSettingsV2Raw, sealAccountSettingsV2RawContent } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { AccountSettingsV2UpdateResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { updateSettings, writeStoredCredentialsForServerId, type StoredCredentials } from '@/persistence';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { decryptSessionPayload, encryptSessionPayload, openSessionStoredContent } from '@/session/transport/encryption/sessionStoredContentCodec';
import { machineSecretGrantTestKeys } from '@/deployments/secrets/machineSecretGrant.testkit';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture, createAuthoredAdmittedPluginRuntimeFixture, requireDaemonEntrypoint } from '@/plugins/testkit/admittedRuntime';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createTestGitScmBackendRegistry } from '@/scm/rpc/__tests__/testRpcHarness';
import { registerScmHandlers } from '@/rpc/handlers/scm';
import { keepScopedSessionStoppedByPerson, readKeptScopedSession, writeSessionMarker } from '@/daemon/sessionRegistry';
import { reopenWaitingScopedSessions } from '@/daemon/sessions/reopenScopedSession';
import { legacyPidSessionTrackingKey, type TrackedSessionMap } from '@/daemon/sessions/sessionTrackingKey';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { createProviderAccountUsageStore } from '@/daemon/connectedServices/accountUsage/store';
import { createRequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/createRequesterSessionRuntimeContext';
import { createRequesterSessionControlRuntimeFixture } from '@/daemon/testkit/requesterSessionControlRuntimeFixture';
import type { RequesterSessionAccountContextCustody } from '@/daemon/sessionEncryption/requesterSessionAccountContextCustody';
import { readOwnSessionMachineWorkspace } from '@/session/machineControlLocality';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { createRequesterWorkspaceReaderResolver } from '@/workspaces/projectSetup/projectSetupReadiness';
import { readAgentIsolationSnapshot } from '@/daemon/agentIsolation/agentIsolationPolicy';
import { retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { cmdSessionReviewStart } from '@/cli/commands/session/review/start';
import { handleSessionCommand } from '@/cli/commands/session/handleSessionCommand';
import { handleActionsCommand } from '@/cli/commands/actions';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { SESSION_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1, SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { ensureLocalMachineId, updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { execFileSync } from 'node:child_process';
import { createDaemonSessionAccountActionExecutor } from '../agentRuntime/createDaemonSessionAccountActionExecutor';
import { bindRequesterSessionRuntimeMachineAdmissionCurrentness, prepareRequesterSessionBootstrap, type AdmittedRequesterSessionBootstrap } from '../sessionEncryption/requesterSessionCredentials';
import { REQUESTER_SESSION_CREDENTIAL_FILE_ENV, REQUESTER_SESSION_ID_ENV, requesterSessionCredentialPath } from '../sessionEncryption/requesterSessionCustody';
import { takeRunStartHandoverForSession } from '../sessionEncryption/reviewRunKeyHandover';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { captureProcessBirthWitness } from '@/daemon/processIdentity';
import * as processCustody from '@/subprocess/supervision/processCustody';
import { registerCapabilitiesHandlers } from '@/rpc/handlers/capabilities';
import { mutateQualifiedConnectedAccountCredentialV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { sealConnectedAccountContentForWrite, sealConnectedAccountCredentialForWrite } from '@/daemon/connectedServices/accountScopedCryptoMaterial';
import { enableLocalSessionRpcCalls, registerLocalSessionRpcTarget } from '@/session/transport/rpc/localSessionRpcChannel';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { readOwnAccountXWingPublicKey } from '@/api/encryption/resourceDataKey';
import { publishMachineOperationProtocolCapabilitiesOnSocket } from '@/api/machine/publishMachineOperationProtocolCapabilities';
import type { MachineOperationProtocolCapabilitiesV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { createS0DeploymentDaemonIngress, readS0ControllerCredentials } from '@/deployments/deploymentDaemonIngress.composed.testkit';
import { createDaemonExternalActionContributedDefinitionLister, createDaemonExternalActionContributedInvoker } from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import { createDaemonExternalActionExecution, createRequesterAccountOperationContext } from '../externalActions/execution';
import { executeExternalAction } from '../externalActions/executeExternalAction';
import { createDaemonApprovalExecutionOriginCurrentnessFromCredentials } from '../externalActions/daemonExternalActionTargetResolver';
import { createDaemonShutdownCancellationDomains } from './shutdownCancellationDomains';
import { readInstallationIdentityIfExistsSync } from '../identity/store';
import { createDaemonSessionAccountActionAuthorizationPreparer } from './createDaemonSessionAccountActionAuthorizationPreparer';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { commitRestrictedDaemonSessionBirth, readRestrictedSessionHttpAuthority } from '../spawn/commitRestrictedDaemonSessionBirth';
import { registerSessionCreationTargetPreparationRpc } from '@/session/creation/registerSessionCreationTargetPreparationRpc';
import { completeSpawnActionResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

import { AsyncLocalStorage } from 'node:async_hooks';
import { z } from 'zod/mini';
import { prepareInstalledRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD, CONNECTED_ACCOUNT_AUTHENTICATION_READ_RPC_METHOD,
  CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD, ConnectedAccountAuthenticationCommandRequestSchema,
  ConnectedAccountControlCommandRequestSchema } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import { createConnectedAccountAttemptTransactionApi } from '@/api/client/connectedAccountAttemptTransactionApi';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { MCP_OAUTH_CALLBACK_URL_V1, MCP_SIGN_IN_CONNECTED_SERVICE_REF_V1 } from '@happier-dev/protocol/mcp/oauth/mcpOAuthClientIdentityV1';
import { MCP_SIGN_IN_CONNECTED_ACCOUNT_DESCRIPTOR } from '@/mcp/oauth/mcpSignInRuntime';
import { mcpPluginServerProjectionKeyV1 } from '@happier-dev/protocol/mcp/servers/pluginItemsV1';
import { mcpPluginItemIdV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { computeGitBlobShaV1, computeGitTreeShaV1 } from '@happier-dev/protocol/registries/registryGitTreeV1';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, sealMcpServerCatalogContentV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { BUILT_IN_REGISTRY_SOURCES_V1 } from '@happier-dev/protocol/registries';
import { OfficeInspectResultSchema } from '../../../../../packages/plugins/document-previews/src/office/contracts';
import { DOCUMENT_PREVIEWS_PLUGIN_ID, OFFICE_ACTION_IDS } from '../../../../../packages/plugins/document-previews/src/office/officeActionIds';
import { ACP_REGISTRY_V1_FIXTURE } from '../../../../../packages/protocol/src/registries/formats/fixtures/acpRegistryV1Fixture';

// Designs and Triage run their Actions in the bundled Account runtime. Prepare those artifacts
// before the first read caches the bundled declarations for this process.
beforeAll(async () => {
  const { prepareSourceCliPluginUiArtifacts } = await import('../../../scripts/prepareSourcePluginUiArtifacts.mjs');
  expect(await prepareSourceCliPluginUiArtifacts({ repoRoot: resolve(import.meta.dirname, '../../../../..'),
    workspaceNames: ['plugins-design', 'plugins-triage', 'plugins-document-previews'] })).toMatchObject({ pluginFailures: [] });
}, 180_000);

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

vi.mock('react-native', async () => await import('../../../../ui/sources/dev/reactNativeStub'));
vi.mock('expo-updates', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/expoUpdates')
).createExpoUpdatesMock());
vi.mock('expo-file-system', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/expoFileSystem')
).createExpoFileSystemFileMock().module);
vi.mock('react-native-unistyles', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/unistyles')
).createUnistylesMock());
vi.mock('react-native-typography', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/reactNativeTypography')
).createReactNativeTypographyMock());
vi.mock('@shopify/react-native-skia', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/reactNativeSkia')
).createReactNativeSkiaMock());
vi.mock('../../../../ui/sources/modal', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/modal')
).createModalModuleMock().module);

function unmounted<T>(name: string): T {
  const unavailable = () => { throw new Error(`Unexpected daemon capability: ${name}`); };
  return new Proxy(unavailable, { get: unavailable }) as T;
}

/** The Home, its database and its sockets are real; only the physical Agent processes are absent. */
/** What the owner's computer reports about itself. A new connection reports it again. */
const computerRuns = { externalActionExecutionAuthorization: { protocolVersions: [1] }, requesterExecutionIsolation: { protocolVersions: [1] },
  sessionInputAdmission: { protocolVersions: [1, 2, 3] }, sessionMessageReply: { protocolVersions: [1] } } satisfies MachineOperationProtocolCapabilitiesV1;

async function openHome(startTransport?: { drop: 'before' | 'after' | null }, configureReviewComments = false, encrypted = false, workflows = false,
  observeWorkflowStorage?: (operation: unknown, status: number, authenticated: boolean, publisher: boolean, actorAccountId: string) => void,
  configurePluginData = false) {
  const signatures: string[] = [];
  const refused: string[] = [];
  const openedHome = await createDeploymentSocketHome({ ...(encrypted ? {
    encryptionMode: 'e2ee' as const, credentialVariant: 'legacy' as const, enrollPqAccount: true,
    prepareMachineContent: async (key: Uint8Array, metadata: unknown) =>
      createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: key, encryptionVariant: 'dataKey' }).encodeStored(metadata),
  } : {}), configureApp: async app => {
    accessKeysRoutes(app);
    sessionRoutes(app);
    sessionPendingRoutes(app);
    registerDiscussionRoutes(app);
    registerQualifiedConnectedAccountCredentialRoutesV4(app);
    registerConnectedAccountAttemptTransactionRoutes(app);
    if (encrypted || workflows) {
      automationRoutes(app);
      kvRoutes(app);
      taskRoutes(app);
    } else registerAutomationActionIndexRoutes(app);
    if (configurePluginData) pluginDataRoutes(app);
    if (configureReviewComments) {
      registerReviewCommentRoutes(app);
      registerReviewReadRoutes(app);
    }
    app.addHook('onRequest', async request => {
      if (request.method === 'POST' && request.url.endsWith('/execution-authorization')) signatures.push(request.url);
    });
    app.addHook('onSend', async (request, reply, payload) => {
      if (reply.statusCode >= 400) refused.push(`${reply.statusCode} ${request.method} ${request.url} ${String(payload).slice(0, 400)}`);
      return payload;
    });
    if (observeWorkflowStorage) {
      app.addHook('onResponse', async (request, reply) => {
        const custodyReport = /^\/v3\/automations\/runs\/([^/]+)\/requester-custody-unavailable$/.exec(request.url);
        if (custodyReport) observeWorkflowStorage({ kind: 'requester-custody-unavailable', runId: custodyReport[1] },
          reply.statusCode, request.externalActionExecutionAuthorized === true, false, request.userId);
        if (request.url === '/v3/automations/runs/workflow-storage') {
          const body = request.body;
          observeWorkflowStorage(body && typeof body === 'object' && 'operation' in body ? body.operation : null, reply.statusCode,
            request.externalActionExecutionAuthorized === true, !!request.headers['x-happier-plugin-installation-manifest-publisher'], request.userId);
        }
      });
    }
    if (startTransport) {
      app.addHook('onRequest', async (request, reply) => {
        if (startTransport.drop !== 'before' || request.method !== 'POST' || request.url !== '/v1/actions/session.spawn_new') return;
        startTransport.drop = null;
        reply.hijack().raw.destroy();
      });
      app.addHook('onSend', async (request, reply, payload) => {
        if (startTransport.drop !== 'after' || request.method !== 'POST' || request.url !== '/v1/actions/session.spawn_new') return payload;
        startTransport.drop = null;
        reply.hijack().raw.destroy();
        return payload;
      });
    }
  } });
  const { daemonToken } = openedHome;
  if (!daemonToken) throw new Error('Missing computer sign-in');
  const home = Object.assign(openedHome, { daemonToken });
  const cleanups: (() => unknown | Promise<unknown>)[] = [() => home.close()];
  onTestFinished(async () => { for (const cleanup of cleanups.reverse()) await cleanup(); });
  vi.stubEnv('HAPPIER_SERVER_URL', home.baseUrl);
  vi.stubEnv('HAPPIER_ACTIVE_SERVER_ID', home.serverId);
  vi.stubEnv('HAPPIER_HOME_DIR', join(home.baseDir, 'cli'));
  reloadConfiguration();
  cleanups.push(() => { vi.unstubAllEnvs(); reloadConfiguration(); });
  cleanups.push(publishServerHttpRuntimeOrigin(home.baseUrl, 'https'));
  const serverId = configuration.activeServerId;
  await updateSettings(settings => ({ ...settings, machineId: home.machineId, servers: { ...settings.servers, [serverId]: {
    id: serverId, name: 'Guest Sessions', serverUrl: home.baseUrl, webappUrl: home.baseUrl,
    createdAt: 1, updatedAt: 1, lastUsedAt: 1, homeConnectionDescriptorAuthority: 'exact',
    homeConnectionDescriptor: { v: 1, homeServerIdentityId: home.serverId,
      canonicalServerUrl: home.baseUrl, revision: 1, endpoints: [{ kind: 'https', url: home.baseUrl }] },
  } } }));
  await mkdir(dirname(configuration.installationIdentityFile), { recursive: true });
  await writeFile(configuration.installationIdentityFile, JSON.stringify({ version: 1, installationId: home.installationId,
    createdAt: 1, publicKey: Buffer.from(home.keys.secretKey.subarray(32)).toString('base64url'),
    privateKey: Buffer.from(home.keys.secretKey).toString('base64url'),
    xWingSeed: Buffer.from((await machineSecretGrantTestKeys(home.keys.secretKey)).xWingSeed).toString('base64url') }), { mode: 0o600 });
  const ownerCredentials: StoredCredentials = encrypted ? readS0ControllerCredentials({ ...home, token: home.daemonToken })
    : { token: home.daemonToken, encryption: null, credentialProvenance: 'stored_session' };
  await writeStoredCredentialsForServerId(serverId, ownerCredentials);
  await db.machine.update({ where: { id: home.machineId }, data: { operationProtocolCapabilities: computerRuns, operationProtocolCapabilitiesRevision: 1 } });
  /** The computer's road for requests, once it is connected. */
  const requestRoad: { current?: Awaited<ReturnType<typeof createS0DeploymentDaemonIngress>>['externalActionIngressOwner'] } = {};
  return { home, serverId, refused, signatures, cleanups, ownerCredentials, requestRoad,
    features: await fetchServerFeaturesSnapshot({ serverUrl: home.baseUrl, token: home.daemonToken }) };
}
type Home = Awaited<ReturnType<typeof openHome>>;

/** A person with "Can use" on the owner's computer, or Full access, and a computer of their own. */
async function addGuest({ home, serverId }: Home, encryptionMode: 'plain' | 'e2ee', level: 'view' | 'admin' = 'view',
  accessClass?: 'full' | 'restricted', grantOnOwnerDevice = false) {
  const full = accessClass === 'full';
  const secret = encryptionMode === 'e2ee' ? nacl.randomBytes(32) : null;
  const keys = secret ? nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret)) : null;
  const { id: accountId } = await db.account.create({ data: { encryptionMode,
    ...(secret && keys ? createSignedAccountContentBinding(keys.publicKey, nacl.sign.keyPair.fromSeed(secret)) : {}) } });
  const token = await auth.createToken(accountId, undefined, { kind: 'account', authority: 'present_user', signIn: 'new',
    authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }] });
  if (secret) {
    await enrollAccountFromRecoverySecretV1({ homeId: home.serverId, accountId, recoverySecret: secret,
      randomBytes: nacl.randomBytes, credentialIsCurrent: async () => true,
      mutate: async payload => AccountPqEnrollmentMutationResponseV1Schema.parse((await axios.patch(
        `${home.baseUrl}/v1/account/encryption`, payload, { headers: { Authorization: `Bearer ${token}` } })).data) });
    // They saved Settings on their own device, which the owner's computer can't open.
    const device: StoredCredentials = { token, encryption: { type: 'legacy', secret } };
    const { version, writePolicy } = await runWithServerHttpBaseUrl(home.baseUrl, () => readAccountSettingsV2Raw({ credentials: device }));
    const saved = await axios.post(`${home.baseUrl}/v2/account/settings`, { expectedVersion: version, content: sealAccountSettingsV2RawContent({
      writePolicy, credentials: device, envelopeKind: 'encrypted', randomBytes, raw: {} }) }, { headers: { Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json', ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() } });
    expect(AccountSettingsV2UpdateResponseSchema.parse(saved.data)).toMatchObject({ success: true });
  }
  if (grantOnOwnerDevice) {
    await inTx(tx => makeShareEligibleForTest(home.accountId, accountId, tx));
    const credentials = readS0ControllerCredentials(home);
    const ownerDevice = createAccountServerActionDeps({ token: credentials.token, credentials,
      serverId, serverIdentityId: home.serverId, serverHttpBaseUrl: home.baseUrl });
    const shared = await ownerDevice.machineAccessAction!({
      actionId: 'machines.access.grant.set',
      input: { serverId, machineId: home.machineId, principal: { kind: 'account', accountId }, level, accessClass },
      context: { surface: 'cli', authority: 'present_user', serverId, runtimeAccountId: home.accountId },
    });
    expect(shared).toMatchObject({ kind: 'saved', readiness: 'ready' });
  } else {
    expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: home.accountId, machineId: home.machineId,
      principal: { kind: 'account', accountId }, level, ...(accessClass ? { accessClass: full ? 'full' : 'restricted' } : {}) }))).toMatchObject({ kind: 'saved' });
    if (full && home.machineEncryptionKey) {
      const target = { actorAccountId: home.accountId, machineId: home.machineId };
      const census = await inTx(tx => readMachineRecipientCensusInTx(tx, target));
      if ('kind' in census || !census.machineOwnerEnvelopeFingerprint || !census.callerDataEncryptionKey) throw new Error('Missing Machine census');
      const envelope = await sealMachineRecipientEnvelopeFixture(accountId, home.machineEncryptionKey);
      expect(await inTx(tx => commitMachineRecipientKeyEnvelopesInTx(tx, { ...target,
        expectedMachineOwnerEnvelopeFingerprint: census.machineOwnerEnvelopeFingerprint!,
        expectedCallerDataEncryptionKey: census.callerDataEncryptionKey!,
        expectedMetadataVersion: census.content.metadataVersion, expectedDaemonStateVersion: census.content.daemonStateVersion,
        recipientKeyEnvelopes: [envelope],
      }))).toMatchObject({ appliedRecipientAccountIds: [accountId] });
    }
  }
  const terminal = await auth.createToken(accountId, undefined, { signIn: 'new', kind: 'terminal', authority: 'account_automation' });
  const signInId = (await auth.verifyToken(terminal))?.signIn?.id;
  if (!signInId) throw new Error('Missing guest computer sign-in');
  const machineKey = keys ? randomBytes(32) : null;
  const machineMetadata = { host: 'guest computer', platform: 'linux', happyCliVersion: 'test', homeDir: home.baseDir, happyHomeDir: home.baseDir };
  const installation = installationKeyPairFixture();
  const ownMachine = await db.machine.create({ data: { id: randomUUID(), accountId, signInId, active: true, installationId: randomUUID(),
    installationPublicKey: new Uint8Array(installation.ed25519PublicKey), installationMlDsa65PublicKey: new Uint8Array(installation.publicKey), installationXWingPublicKey: installationXWingPublicKeyFixture(new Uint8Array(installation.publicKey)),
    metadata: machineKey ? await createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: machineKey, encryptionVariant: 'dataKey' })
      .encodeStored(machineMetadata) : encodePlainMachineStoredContent(machineMetadata),
    dataEncryptionKey: machineKey && keys ? sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: machineKey,
      recipientPublicKey: keys.publicKey, randomBytes }) : new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)) } });
  // The owner's computer holds this person's sign-in and the public half of their key, never a private one.
  const sealTo = secret ? await readOwnAccountXWingPublicKey({ encryption: { type: 'legacy', secret } }) : null;
  const credentials: StoredCredentials = { token, encryption: null, credentialProvenance: 'stored_session', ...(sealTo ? { accountXWingPublicKey: sealTo } : {}) };
  return { accountId, encryptionMode, level, keys, secret, credentials, machineId: ownMachine.id, machineToken: terminal, installationId: ownMachine.installationId!, installation };
}

/** One computer's own connection to Home. */
async function connectComputer({ home, cleanups }: Home, { token, machineId, accountId, installationId, installation }: Readonly<{
  token: string; machineId: string; accountId: string; installationId: string; installation: Readonly<{ publicKey: Uint8Array; secretKey: Uint8Array }>;
}>) {
  const { socket, transport } = createMachineSocketTransport({ serverUrl: home.baseUrl, token, machineId,
    installationId, installationPublicKey: encodeBase64(installation.secretKey.subarray(32), 'base64url'), env: {},
    installationProof: signMachineInstallationProof({ privateKey: installation.secretKey,
      payload: { version: 1, installationId, machineId, accountId } }) });
  cleanups.push(() => transport.disconnect({ intentional: true }));
  await transport.connect();
  return socket;
}

/** The guest's own computer, answering the Stop that Home delivers to it. */
async function runGuestComputer(fixture: Home, guest: Awaited<ReturnType<typeof addGuest>>) {
  const { home } = fixture;
  const stops: { sessionId: unknown; authority: unknown }[] = [];
  const socket = await connectComputer(fixture, { ...guest, token: guest.machineToken });
  const calls = new RpcHandlerManager({ scopePrefix: guest.machineId, encryptionMode: 'plain',
    authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, { machineId: guest.machineId,
      resolveCustodianAccountId: async () => guest.accountId, resolveInstallationId: () => guest.installationId,
      verifyMachineAdmission: admission => verifyMachineRpcAdmissionCurrent({ ...admission, privateKey: guest.installation.secretKey,
        daemonToken: guest.machineToken, serverHttpBaseUrl: home.baseUrl }) }, source) });
  calls.registerHandler(RPC_METHODS.STOP_SESSION, async (request: { sessionId: string }, context) => {
    stops.push({ sessionId: request.sessionId, authority: context?.callerAuthority });
    await db.session.update({ where: { id: request.sessionId }, data: { active: false } });
    return { status: 'stopped' };
  });
  socket.on(SOCKET_RPC_EVENTS.REQUEST, (request: Parameters<typeof calls.handleRequest>[0], reply: (response: unknown) => void) => {
    void calls.handleRequest(request).then(reply);
  });
  const registered = new Promise<void>(resolve => socket.on(SOCKET_RPC_EVENTS.REGISTERED, () => resolve()));
  calls.onSocketConnect(socket);
  await registered;
  return stops;
}

async function createSession(home: Home['home'], input: Readonly<{ accountId: string; machineId: string; active?: boolean; recipientPublicKey?: Uint8Array; ownerSecret?: Uint8Array; key?: Uint8Array }>) {
  const metadata = createTestMetadata({ machineId: input.machineId, path: home.baseDir, homeDir: home.baseDir, permissionMode: 'default' });
  const owner = createSessionOwnerMetadataV1({ metadata });
  if (!owner.ok) throw new Error('Invalid Session fixture');
  const { encryptionMode } = await db.account.findUniqueOrThrow({ where: { id: input.accountId } });
  const key = input.recipientPublicKey ? input.key ?? randomBytes(32) : null;
  const { id } = await db.session.create({ data: { tag: randomUUID(), active: input.active ?? false, accountId: input.accountId,
    ...(key ? { encryptionMode: 'e2ee', metadata: encryptSessionPayload({ ctx: { encryptionKey: key, encryptionVariant: 'dataKey' },
      payload: input.ownerSecret ? projectSessionSharedMetadataV1({ metadata }) : metadata }),
      ...(input.ownerSecret ? { metadataLayoutVersion: 1, ownerMetadata: JSON.stringify(sealSessionOwnerMetadataEnvelopeV1({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: { type: 'legacy', secret: input.ownerSecret },
        ownerMetadata: owner.ownerMetadata, randomBytes: nacl.randomBytes })) } : {}) }
      : encryptionMode === 'e2ee' ? { encryptionMode: 'plain', metadata: JSON.stringify(metadata) }
      : { encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
        ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata)) }) } });
  if (key && input.recipientPublicKey) await db.sessionDataKeyEnvelope.create({ data: { sessionId: id, recipientAccountId: input.accountId,
    encryptedDataKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey: key,
      recipientPublicKey: input.recipientPublicKey, randomBytes }) } });
  await db.accessKey.create({ data: { accountId: input.accountId, sessionId: id, machineId: input.machineId, data: 'fixture' } });
  return id;
}

/** The Session's running host on its own computer, answering the calls Home delivers to it. */
async function runSession({ home, cleanups }: Home, input: Readonly<{ token: string; sessionId: string; machineId: string; key?: Uint8Array }>, received?: string[],
  serve?: (calls: RpcHandlerManager) => void) {
  const runner = createSessionSocketTransport({ token: input.token, serverUrl: home.baseUrl, machineId: input.machineId, sessionId: input.sessionId });
  cleanups.push(() => runner.transport.disconnect({ intentional: true }));
  await runner.transport.connect();
  expect(await runner.socket.timeout(10_000).emitWithAck(SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT, {
    sessionId: input.sessionId, mutationId: randomUUID(), snapshot: { state: 'idle', activeCount: 0 },
  })).toMatchObject({ status: expect.stringMatching(/^(applied|unchanged)$/) });
  if (!received && !serve) return runner.socket;
  const calls = new RpcHandlerManager({ scopePrefix: input.sessionId,
    ...(input.key ? { encryptionMode: 'e2ee' as const, encryptionKey: input.key, encryptionVariant: 'dataKey' as const } : { encryptionMode: 'plain' as const }) });
  if (received) calls.registerHandler('abort', async () => { received.push('abort'); return null; });
  serve?.(calls);
  runner.socket.on(SOCKET_RPC_EVENTS.REQUEST, (request: Parameters<typeof calls.handleRequest>[0], reply: (response: unknown) => void) => {
    void calls.handleRequest(request, undefined, 'authenticated_home_socket').then(reply);
  });
  const registered = new Promise<void>(resolve => runner.socket.on(SOCKET_RPC_EVENTS.REGISTERED, () => resolve()));
  calls.onSocketConnect(runner.socket);
  await registered;
  return runner.socket;
}

function openInstalledMachine({ home, cleanups }: Home,
  sessionLifecycle?: Pick<NonNullable<ConstructorParameters<typeof ApiMachineClient>[3]>,
    'withSessionAccountContext' | 'requesterSessionRuntime' | 'readLiveSessionRpcEncryption'>) {
  // The owner didn't ask for a separate system user per person.
  const metadata = { host: 'owner computer', platform: 'linux', happyCliVersion: 'test', homeDir: home.baseDir, happyHomeDir: home.baseDir };
  const machine = new ApiMachineClient(home.daemonToken, { id: home.machineId, encryptionMode: 'plain', metadata, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 },
  undefined, { resolveCurrentServerIdentityId: () => home.serverId,
    ...sessionLifecycle, agentIsolation: { read: keepsNobodyApart } });
  cleanups.push(() => machine.shutdown());
  const installHandlers = (externalActionIngressOwner?: NonNullable<Parameters<ApiMachineClient['setRPCHandlers']>[1]>['externalActionIngressOwner']) =>
    machine.setRPCHandlers({ spawnSession: unmounted('Session start'), stopSession: async () => true, requestShutdown() {} },
      externalActionIngressOwner ? { externalActionIngressOwner } : undefined);
  if (!sessionLifecycle) installHandlers();
  return { machine, installHandlers };
}

/** The daemon's own Action road for one Session on the owner's computer. */
async function openSessionActions(fixture: Home, guest?: Awaited<ReturnType<typeof addGuest>>,
  running?: Readonly<{
    key: Uint8Array;
    serve?: (calls: RpcHandlerManager) => void;
    directory?: string;
    actionChoices?: ReturnType<typeof projectRequesterActionChoicesV1>;
    beforeBootstrap?: (sessionId: string) => Promise<unknown>;
  }>, retainWorkspace = false, ownerMachine?: ApiMachineClient) {
  const { home, serverId, features, cleanups } = fixture;
  const accountId = guest?.accountId ?? home.accountId;
  // An encrypted guest's device seals the Session it starts: this computer opens neither its key's envelope nor the guest's own record of it.
  const sessionId = await createSession(home, { accountId, machineId: home.machineId, active: true,
    ...(guest?.keys && guest.secret ? { recipientPublicKey: guest.keys.publicKey, ownerSecret: guest.secret, key: running?.key } : {}) });
  await running?.beforeBootstrap?.(sessionId);
  let credentials = guest?.credentials ?? fixture.ownerCredentials;
  let bootstrap: NonNullable<Awaited<ReturnType<typeof prepareRequesterSessionBootstrap>>>['admitted'] | undefined;
  if (guest) {
    const prepared = await prepareRequesterSessionBootstrap({
      ownRequestEvidence: { kind: 'admitted' }, credentials, actionChoices: running?.actionChoices,
      attribution: { serverId, accountId, machineId: home.machineId, installationId: home.installationId },
      homeServerIdentityId: home.serverId, preparedSessionId: sessionId, boundSessionId: sessionId,
      boundary: { serverId, serverHttpBaseUrl: home.baseUrl, happyHomeDir: configuration.happyHomeDir },
      verifyMachineAdmissionCurrent: async () => (await inTx(tx => readActiveMachineAdmissionInTx(tx, { actorAccountId: accountId, machineId: home.machineId }))) !== null,
      machineAdmission: { actorAccountId: accountId, custodianAccountId: home.accountId, machineId: home.machineId,
        installationId: home.installationId, role: guest.level === 'admin' ? 'manage' : 'use', encryptionMode: home.encryptionMode },
    });
    if (!prepared) throw new Error('Missing guest Session bootstrap');
    cleanups.push(() => prepared.cleanupOnFailure());
    bootstrap = prepared.admitted;
    bindRequesterSessionRuntimeMachineAdmissionCurrentness({ bootstrap, boundary: { machineId: home.machineId, daemonToken: home.daemonToken,
      readInstallation: readInstallationIdentityIfExistsSync, isHomeCurrent: () => true, getObservedServerIdentityId: () => home.serverId } });
    if (!await bootstrap.bindExistingSession(sessionId)) throw new Error('Missing guest Session custody');
    credentials = bootstrap.credentials;
  }
  // The Session's own host answers a Discussion post for the turn that is running in it.
  const turn: { read: () => AgentRuntimeDaemonServiceTurnWitnessV1 | null } = { read: () => null };
  const socket: Awaited<ReturnType<typeof runSession>> = await runSession(fixture, { token: credentials.token, sessionId, machineId: home.machineId, key: guest?.encryptionMode === 'e2ee' ? running?.key : undefined }, undefined, running?.serve ?? (calls =>
    registerDiscussionAgentPublisher({ rpcHandlerManager: calls, serverId, serverUrl: home.baseUrl, machineId: home.machineId,
      getServerIdentityId: () => home.serverId, readOwnerAccountCredentials: async () => credentials,
      isApprovalExecutionOriginCurrent: unmounted('Discussion approval'),
      session: { sessionId, getActiveTurnAdmissionWitness: () => turn.read(),
        postAgentDiscussionMessage: async publication => DiscussionAgentPublisherResponseV1Schema.parse(await socket.timeout(10_000)
          .emitWithAck(DISCUSSION_AGENT_POST_EVENT_V1, DiscussionAgentPublisherPublicationV1Schema.parse({ ...publication, v: 1, sessionId }))) } })));
  const readAccountSettingsSnapshot = () => {
    const snapshot = bootstrap?.savedSecretOperationContext.readSnapshot();
    if (!snapshot) throw new Error('Missing guest Settings');
    return snapshot;
  };
  const requesterRuntime = bootstrap ? { bootstrap, readAccountSettingsSnapshot, isCurrent: bootstrap.isCurrent } : null;
  const isSessionCallerCurrent = async () => true;
  const resolveCurrentMachineExecutionOriginContext = async () => ({ machineId: home.machineId, serverIdentityId: home.serverId });
  const relayDiscussionAgentPublication: Parameters<typeof createDaemonExternalActionExecution>[0]['relayDiscussionAgentPublication'] =
    ownerMachine ? relayToSourceSession : async (sessionCredentials, _serverHttpBaseUrl, request, signal) => DiscussionAgentPublisherResponseV1Schema.parse(
      await callSessionRpc({ token: sessionCredentials.token, sessionId, method: `${sessionId}:${SESSION_RPC_METHODS.DISCUSSION_AGENT_POST_V1}`,
        request, timeoutMs: null, mode: 'plain', ...(signal ? { signal } : {}) }));
  // The Session's process reported its folder and Agent to the computer it runs on.
  const reported = createTestMetadata({ machineId: home.machineId, path: running?.directory ?? home.baseDir, homeDir: home.baseDir, permissionMode: 'default' });
  const readHostedSessionMetadata = (id: string) => id === sessionId ? reported : undefined;
  // With Full access the computer's own handlers answer, and a command really runs.
  const retained = retainWorkspace && bootstrap ? await retainGuestWorkspace(fixture, bootstrap, sessionId) : undefined;
  const installed = guest?.level === 'admin' ? openInstalledMachine(fixture, retained && {
    ...retained,
    ...(running && guest.encryptionMode === 'e2ee' ? {
      readLiveSessionRpcEncryption: async ({ sessionId: target, requesterBootstrap }) =>
        target === sessionId && requesterBootstrap?.getBoundSessionId() === sessionId
          ? { mode: 'e2ee', ctx: { encryptionKey: running.key, encryptionVariant: 'dataKey' } } : null,
    } : {}),
  }) : null;
  const machine = ownerMachine ?? installed?.machine ?? null;
  const createExecutor = createDaemonExternalActionExecution({
    readHostedSessionMetadata,
    params: { machineId: home.machineId, serverId, serverBaseUrl: home.baseUrl, credentials: fixture.ownerCredentials,
      getApiMachineForSessions: () => machine, resolveServerFeaturesSnapshot: () => features, resolveCurrentMachineExecutionOriginContext },
    requiresPortableSessionSpawnServerIdentity: () => false,
    requesterAccountOperationContext: createRequesterAccountOperationContext({ machineId: home.machineId, custodianAccountId: home.accountId,
      installationIdentity: readInstallationIdentityIfExistsSync() }),
    acquireDaemonPluginRuntimeRegistryLease: () => pluginReloadController.acquireRuntimeRegistry(),
    shutdownCancellationDomains: createDaemonShutdownCancellationDomains(), isSessionCallerCurrent,
    externalActionApprovalExecutionOriginCurrentness: createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
      credentials: fixture.ownerCredentials, serverId, serverApiUrl: home.baseUrl, machineId: home.machineId, isSessionCallerCurrent }),
    externalActionIngressOwner: { receivingCustody: testAccountActionCustody, currentServerId: home.serverId, resolveTarget: unmounted('request target'), executor: unmounted('request executor'),
      prepareRequesterAccountContext: request => fixture.requestRoad.current?.prepareRequesterAccountContext?.(request) ?? Promise.resolve(null) }, externalActionContributedApprovalReplay: null,
    observeContributedPluginExecution: machine ? request => machine.observePluginActionExecution(request) : unmounted('plugin execution'),
    relayDiscussionAgentPublication,
    externalActionInstallationIdentity: readInstallationIdentityIfExistsSync(),
    ownerRemainder: unmounted('process remainder'), isRuntimePublicationQuiescing: () => false, pluginRuntimeController: pluginReloadController,
    connectedAccountRequestAuthRegistry: unmounted('connected accounts'), requireConnectedAccountRequestAuthHttpPort: unmounted('connected account port'),
    localServicesActionFeatureGate: unmounted('local services gate'), localServicesRuntimeActionRoutes: unmounted('local services routes'),
    localServicesRuntime: unmounted('local services'), externalActionContributedInvoker: createDaemonExternalActionContributedInvoker(), externalActionContributedDefinitionLister: createDaemonExternalActionContributedDefinitionLister(),
    externalActionTranscriptFollowLeaseRegistry: null,
  });
  const executed: string[] = [];
  const issued: Awaited<ReturnType<ReturnType<typeof createDaemonSessionAccountActionAuthorizationPreparer>>>[] = [];
  const prepareAuthorization = createDaemonSessionAccountActionAuthorizationPreparer({
    credentials, requesterRuntime, serverId, serverHttpBaseUrl: home.baseUrl, machineId: home.machineId, externalActionAccountId: home.accountId,
    resolveCurrentMachineExecutionOriginContext, resolveServerFeaturesSnapshot: () => features, isSessionCallerCurrent, isRuntimeCurrent: () => true,
    readTrackedSessionAttribution: () => undefined,
  });
  const execute = createDaemonSessionAccountActionExecutor({
    token: credentials.token, credentials, requesterRuntime, serverId, serverHttpBaseUrl: home.baseUrl, machineId: home.machineId,
    readAccountEncryptionMode: async () => guest?.encryptionMode ?? 'plain', anotherAccountSession: guest !== undefined,
    ...(guest?.encryptionMode === 'e2ee' ? { startLimits: { approvalProfileId: null, approvalProfileTeamOrGroupDerived: null } } : {}),
    readHostedSessionMetadata,
    resolveServerFeaturesSnapshot: () => features,
    postAgentDiscussionMessage: (request, witness, options) => relayDiscussionAgentPublication(credentials, home.baseUrl, { request, witness }, options?.signal),
    prepareExternalActionAuthorization: async request => {
      const prepared = await prepareAuthorization(request);
      issued.push(prepared);
      return prepared;
    },
    createExecutor: (workDepth, isCallerCurrent, postAgentDiscussionMessage, knownExecutionPlacement) => {
      const executor = createExecutor(credentials, workDepth, isCallerCurrent, undefined, requesterRuntime, undefined, undefined,
        postAgentDiscussionMessage, knownExecutionPlacement);
      return { ...executor, execute: (actionId, input, context) => { executed.push(actionId); return executor.execute(actionId, input, context); } };
    },
  });
  const run = (actionId: ActionId, input: unknown, executionRun?: Readonly<{ runId: string; occurrenceId: string }>, inSessionId = sessionId, askedBy?: string,
    callerPermissionMode: 'default' | null = 'default') => runWithServerHttpBaseUrl(home.baseUrl, () => execute({
    kind: 'action.execute', actionId, input: StrictJsonValueSchema.parse(input), requestId: randomUUID(), surface: 'agent',
    ...(executionRun ? { executionRun } : {}),
    witness: projectAgentRuntimeDaemonServiceTurnWitnessV1({ turnId: randomUUID(), inputId: randomUUID(), userMessageSeq: 1, userMessageSeqs: [1],
      callerPermissionMode,
      ...(callerPermissionMode === null ? { causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'default' as const } } : {}),
      agentStartCaller: { kind: 'session', sessionId: inSessionId, starterDepth: 0, turnDepth: 0 },
      ...(askedBy ? { actionRequestAttributionV1: { requestRef: 'asked', requester: { serverId: home.serverId, accountId: askedBy },
        persona: { serverId: home.serverId, sessionId: inSessionId }, origin: null } } : {}) }),
  }, { sessionId: inSessionId, isCurrent: async () => true }));
  return { run, execute, sessionId, executed, createExecutor, socket, turn, issued, bootstrap, installed };
}

type Policy = Readonly<Partial<Record<ActionId, Readonly<{ disabledSurfaces?: readonly string[]; approvalRequiredSurfaces?: readonly string[] }>>>>;
type Waived = Readonly<Partial<Record<ActionId, readonly string[]>>>;
/** Stop and Archive are off for an Agent until the person allows them. */
const allowForAgent = (accountId: string, actions: Policy, approvalWaivedSurfaces: Waived = {}) =>
  db.account.update({ where: { id: accountId }, data: { settingsVersion: 1, settings: JSON.stringify({ actionsSettingsV1: {
    v: 1, defaultsMigration: ACTIONS_SETTINGS_DEFAULTS_MIGRATION_V1, actions, approvalWaivedSurfaces } }) } });

async function retainGuestWorkspace({ home, serverId, ownerCredentials, cleanups }: Home,
  bootstrap: AdmittedRequesterSessionBootstrap, sessionId: string): Promise<Pick<
    NonNullable<ConstructorParameters<typeof ApiMachineClient>[3]>, 'withSessionAccountContext' | 'requesterSessionRuntime'>> {
  const trackedSessions: TrackedSessionMap = new Map();
  const registry = new ConnectedServiceRuntimeRegistry();
  const materialized = join(home.baseDir, 'materialized');
  const processEnv = { HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: '0', HAPPIER_CONNECTED_SERVICES_QUOTAS_ENABLED: '0' };
  let requester: Awaited<ReturnType<typeof createRequesterSessionRuntimeContext>> = null;
  const host = await createRequesterSessionControlRuntimeFixture({ happyHomeDir: configuration.happyHomeDir,
    activeServerDir: configuration.activeServerDir, serverId, serverHttpBaseUrl: home.baseUrl,
    machineId: home.machineId, custodianAccountId: home.accountId, credentials: ownerCredentials,
    connectedServicesMaterializationBaseDir: materialized, registry, trackedSessions,
    getRequester: () => requester, resolveQualifiedConnectedAccountV4Support: () => 'indeterminate', processEnv });
  cleanups.push(() => host.dispose());
  requester = await createRequesterSessionRuntimeContext({ bootstrap, bootstrapOwnership: 'borrowed',
    providerAccountUsageStore: createProviderAccountUsageStore(), activeServerDir: configuration.activeServerDir,
    connectedServicesMaterializationBaseDir: materialized, resolveQualifiedConnectedAccountV4Support: () => 'indeterminate',
    coordinatorInput: { machineId: home.machineId, machineIdProvider: () => home.machineId, runtimeId: 'guest-workspace',
      happyHomeDir: configuration.happyHomeDir, logger: { debug() {}, info() {}, warn() {} }, processEnv,
      trackedSessionsByKey: trackedSessions, connectedServiceRuntimeRegistry: registry,
      connectedServiceAuthGroupPreTurnSwitchCoordinator: host.runtime.connectedServiceAuthGroupPreTurnSwitchCoordinator } });
  if (!requester) throw new Error('Missing retained guest runtime');
  cleanups.push(() => requester?.dispose());
  const trackingKey = legacyPidSessionTrackingKey(process.pid);
  trackedSessions.set(trackingKey, { trackingKey, pid: process.pid, happySessionId: sessionId, startedBy: 'daemon',
    requesterWorkAttributionV1: bootstrap.attribution, requesterSessionRuntimeContext: requester });
  await writeSessionMarker({ trackingKey, pid: process.pid, processStartTimeMs: 1, happySessionId: sessionId,
    respawn: { version: 1, directory: home.baseDir }, requesterWorkAttributionV1: bootstrap.attribution });
  return {
    withSessionAccountContext: host.runtime.withSessionAccountContext,
    requesterSessionRuntime: { serverId,
      resolve: async id => id === sessionId && await requester?.isCurrent() ? requester : null,
      // The fixture owns the borrowed context until the Session exits.
      release: async () => {},
    },
  };
}

/** A guest's Session on the owner's computer, the guest's Session on their own, and a Session the owner didn't share. */
async function openGuestJourney(encryptionMode: 'plain' | 'e2ee', policy?: Policy, level?: 'view' | 'admin',
  running?: Parameters<typeof openSessionActions>[2], retainWorkspace = false) {
  const fixture = await openHome();
  const guest = await addGuest(fixture, encryptionMode, level);
  if (policy) await allowForAgent(guest.accountId, policy);
  const { home } = fixture;
  const ownId = await createSession(home, { accountId: guest.accountId, machineId: guest.machineId, active: true });
  const received: string[] = [];
  await runSession(fixture, { token: guest.credentials.token, sessionId: ownId, machineId: guest.machineId }, received);
  const unsharedId = await createSession(home, { accountId: home.accountId, machineId: home.machineId, active: true });
  const unsharedReceived: string[] = [];
  await runSession(fixture, { token: home.daemonToken, sessionId: unsharedId, machineId: home.machineId }, unsharedReceived);
  return { fixture, guest, ownId, unsharedId, received, unsharedReceived, ...await openSessionActions(fixture, guest, running, retainWorkspace) };
}
/** The owner didn't ask for a separate system user per person. */
const keepsNobodyApart = () => readAgentIsolationSnapshot({ metadata: { status: 'ready', metadata: { host: 'owner computer', platform: 'linux', happyCliVersion: 'test', homeDir: '/', happyHomeDir: '/' }, metadataVersion: 1 },
  daemonState: null, runtimeId: undefined, platform: 'linux' });

/** The encrypted guest's own device. It holds their keys, which the owner's computer never does. */
async function openGuestDevice(fixture: Home, guest: Awaited<ReturnType<typeof addGuest>>, createExecutor: Awaited<ReturnType<typeof openSessionActions>>['createExecutor'] | undefined,
  bootstrap?: Awaited<ReturnType<typeof openSessionActions>>['bootstrap']
    | ((sessionId: string) => Awaited<ReturnType<typeof openSessionActions>>['bootstrap']),
  configureRpc?: Parameters<typeof createS0DeploymentDaemonIngress>[0]['configureRpc']) {
  const { home, serverId, features } = fixture;
  const daemon = await createS0DeploymentDaemonIngress({ home, isSessionCallerCurrent: async () => true, operationProtocolCapabilities: computerRuns,
    openRetainedSession: async (binding, sessionId, signal) => await (await import('../spawn/resolveRestrictedDaemonSessionAttach')).openOwnSessionHere({ sessionId, signal,
      person: { homeServerIdentityId: binding.serverIdentityId,
        attribution: { serverId, accountId: binding.accountId, machineId: binding.machineId, installationId: binding.installationId } },
      home: { token: fixture.ownerCredentials.token, serverId, serverHttpBaseUrl: home.baseUrl } }),
    ...(configureRpc ? { configureRpc, readAgentIsolation: keepsNobodyApart } : {}),
    resolveRequesterSessionBootstrap: async id => {
      const target = typeof bootstrap === 'function' ? bootstrap(id) : bootstrap;
      return target && id === target.getBoundSessionId() ? { ...target, release: async () => {} } : null;
    },
    ...(createExecutor ? { createExternalActionExecutor: ({ credentials, requester }) =>
      createExecutor(credentials, undefined, undefined, undefined, undefined, undefined, requester) } : {}) });
  fixture.cleanups.push(() => daemon.close());
  fixture.requestRoad.current = daemon.externalActionIngressOwner;
  const device: StoredCredentials = guest.secret ? { ...guest.credentials, encryption: { type: 'legacy', secret: guest.secret } } : guest.credentials;
  const headers = { Authorization: `Bearer ${device.token}`, 'Content-Type': 'application/json', ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() };
  const saveActions = async (actions: Readonly<Partial<Record<ActionId, Readonly<{ disabledSurfaces?: readonly ['agent']; approvalRequiredSurfaces?: readonly ['agent'] }>>>>,
    approvalWaivedSurfaces: Waived = {}) => {
    const { version, writePolicy } = await runWithServerHttpBaseUrl(home.baseUrl, () => readAccountSettingsV2Raw({ credentials: device }));
    const saved = await axios.post(`${home.baseUrl}/v2/account/settings`, { expectedVersion: version, content: sealAccountSettingsV2RawContent({
      writePolicy, credentials: device, envelopeKind: guest.encryptionMode === 'plain' ? 'plain' : 'encrypted', randomBytes,
      raw: { actionsSettingsV1: { v: 1, defaultsMigration: ACTIONS_SETTINGS_DEFAULTS_MIGRATION_V1, actions, approvalWaivedSurfaces } } }) }, { headers });
    expect(AccountSettingsV2UpdateResponseSchema.parse(saved.data)).toMatchObject({ success: true });
  };
  const sendAnyRequest = () => runWithServerHttpBaseUrl(home.baseUrl, () => createCliActionExecutorFromCredentials({ credentials: device,
    externalActionClient: true, serverId, serverApiUrl: home.baseUrl, serverIdentityId: home.serverId, readCredentials: async () => device,
    resolveServerFeaturesSnapshot: () => features }).execute('agents.models.list', { agentId: 'codex', machineId: home.machineId }, { surface: 'cli', authority: 'present_user',
    serverId, serverIdentityId: home.serverId, runtimeAccountId: guest.accountId, actionCaller: { kind: 'host' }, actionRequestId: randomUUID(),
    externalActionTarget: { kind: 'machine', machineId: home.machineId } }));
  return { saveActions, sendAnyRequest, ingress: daemon.externalActionIngressOwner, machineSocket: daemon.machineSocket, credentials: device, close: () => daemon.close() };
}

const readRow = (id: string) => db.session.findUniqueOrThrow({ where: { id } });

it.each(['owner computer', 'guest CLI'] as const)('answers what was saved of a Workflow with a schedule by the encrypted guest via %s', async entry => {
  const fixture = await openHome(undefined, false, true);
  const { home } = fixture;
  const guest = await addGuest(fixture, 'e2ee', 'view', 'full');
  expect(await inTx(tx => listMachineAccessGrantsInTx(tx, {
    actorAccountId: guest.accountId, machineId: home.machineId, includeAccessClass: true,
  }))).toMatchObject({ access: { role: 'use', effectiveAccessClass: 'full', accessState: 'ready' } });
  const { createExecutor } = await openSessionActions(fixture, guest);
  const device = await openGuestDevice(fixture, guest, createExecutor);
  const invoke = async (action: string, input: unknown, ...flags: string[]) => {
    const output = captureStdoutJsonOutput<{ ok: boolean; error?: { code?: string; message?: string; effectAttempted?: boolean } }>();
    const previousExitCode = process.exitCode;
    try {
      await handleActionsCommand(['invoke', action, '--input-json', JSON.stringify(input), '--json', ...flags],
        { readCredentialsFn: async () => device.credentials });
      return output.json();
    } finally {
      output.restore();
      process.exitCode = previousExitCode;
    }
  };
  const definitionId = randomUUID();
  const input = {
    definitionId,
    definition: { version: 1, inputs: [], defaults: {}, blocks: [{
      kind: 'step', id: 'answer', name: 'Answer',
      document: { text: 'Write the answer.', references: [], attachments: [] },
      execution: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      input: [], result: { kind: 'text' },
    }] },
    metadata: { title: 'Saved from the shared computer' },
  };
  await runWithServerHttpBaseUrl(home.baseUrl, async () => {
    const saved = await invoke('workflow.definition.create', {
      ...input, schedule: { project: { machineId: home.machineId, directory: join(home.baseDir, 'review') }, triggers: [] },
    }, ...(entry === 'owner computer' ? ['--machine-id', home.machineId] : []));
    const receipt = { ok: true, kind: 'actions_invoke', data: { ...input, revision: { headerVersion: 1, bodyVersion: 1 }, access: 'owner' } };
    expect(await invoke('workflow.definition.get', { definitionId }), 'reopened by the encrypted guest').toMatchObject(receipt);
    // The owner's computer never gets the guest's Account key, so only the guest's own computer can seal the schedule.
    if (entry === 'guest CLI') expect(saved).toMatchObject(receipt);
    else expect(saved).toMatchObject({ ok: false, error: { code: 'content_unavailable', effectAttempted: true,
      message: expect.stringContaining('The Workflow is saved, but its schedule is not.') } });
  });
}, 180_000);

it.each(['plain', 'e2ee'] as const)("reads the %s guest's own Sessions and computers from the owner's computer", async encryptionMode => {
  const { fixture, guest, ownId, unsharedId, run } = await openGuestJourney(encryptionMode);
  const { home } = fixture;
  const ownersOther = await db.machine.create({ data: { id: randomUUID(), accountId: home.accountId, installationId: randomUUID(),
    metadata: encodePlainMachineStoredContent({ host: 'another computer of the owner' }),
    dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)) } });

  expect(await run('session.status.get', { sessionId: ownId })).toMatchObject({ ok: true, result: { session: { id: ownId, machineId: guest.machineId } } });
  expect(await run('session.activity.get', { sessionId: ownId })).toMatchObject({ ok: true, result: { sessionId: ownId, active: true } });
  expect(await run('session.wait.idle', { sessionId: ownId, timeoutSeconds: 1 })).toMatchObject({ ok: true, result: { sessionId: ownId, idle: true } });
  for (const actionId of ['session.status.get', 'session.activity.get', 'session.work_state.get', 'session.wait.idle'] as const) {
    expect(await run(actionId, { sessionId: unsharedId }), actionId).toMatchObject({ ok: false, errorCode: 'session_not_found' });
  }

  for (const actionId of ['session.transcript.get', 'session.events.get', 'session.history.get', 'session.messages.recent.get'] as const) {
    // The Session's own Agent, and the Agent of a background Run in it.
    for (const executionRun of [undefined, { runId: randomUUID(), occurrenceId: randomUUID() }]) {
      const read = await run(actionId, { sessionId: ownId }, executionRun);
      expect(read, `${actionId} ${JSON.stringify(read)}`).toMatchObject({ ok: true });
      expect(await run(actionId, { sessionId: unsharedId }, executionRun), actionId).toMatchObject({ ok: false, errorCode: 'session_not_found' });
    }
  }

  const machines = await run('machines.list', {});
  expect(machines).toMatchObject({ ok: true, result: { items: expect.arrayContaining([expect.objectContaining({ id: guest.machineId })]) } });
  expect(JSON.stringify(machines)).not.toContain(ownersOther.id);
  expect(fixture.signatures).toEqual([]);
}, 180_000);

it.each((['plain', 'e2ee'] as const).flatMap(mode => (['Session', 'Run', 'detached Run', 'detached Run without a sign-in'] as const).map(hop => ({ mode, hop }))))(
  "reads and changes only the $mode guest's own Tasks from their $hop on the owner's computer", async ({ mode, hop }) => {
  const fixture = await openHome(undefined, false, false, true);
  const guest = await addGuest(fixture, mode);
  const { home } = fixture;
  const taskId = randomUUID();
  const actions = ['tasks.internal.list', 'tasks.internal.read', 'tasks.internal.create', 'tasks.internal.edit', 'tasks.internal.transition'] as const;
  if (mode === 'plain') await allowForAgent(guest.accountId, {}, Object.fromEntries(actions.map(id => [id, ['agent']])));
  const seal = (value: unknown) => Buffer.from(JSON.stringify({ t: 'plain', v: value })).toString('base64');
  // Each person has a Task under the same ID, so an answer from the wrong Account shows.
  const people = [['owner', home.daemonToken, home.accountId], ...(mode === 'plain' ? [['guest', guest.credentials.token, guest.accountId]] : [])] as const;
  for (const [who, token] of people) {
    const saved = await axios.post(`${home.baseUrl}/v1/kv`, { mutations: [
      { key: `todo.${taskId}`, version: -1, value: seal({ id: taskId, title: `Task of the ${who}`, done: false, createdAt: 1, updatedAt: 1 }) },
      { key: 'todo.index', version: -1, value: seal({ undoneOrder: [taskId], completedOrder: [] }) },
    ] }, { headers: { Authorization: `Bearer ${token}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() }, validateStatus: () => true });
    expect(saved.status, JSON.stringify(saved.data)).toBe(200);
  }
  const rowsOf = async (accountId: string) => JSON.stringify(await db.userKVStore.findMany({ where: { accountId, key: { startsWith: 'todo.' } }, orderBy: { key: 'asc' } }));
  const ownersBefore = await rowsOf(home.accountId);
  const { run, bootstrap } = await openSessionActions(fixture, guest);
  // As the daemon composes it for a Run without a Session: its tools start from the computer owner's executor.
  const ownOptions = { credentials: fixture.ownerCredentials, serverId: fixture.serverId, serverIdentityId: home.serverId,
    serverApiUrl: home.baseUrl, machineId: home.machineId };
  const detached = createRequesterActionsHostExecutor(ownOptions, createCliActionExecutorFromCredentials(ownOptions));
  const runDetached = (actionId: ActionId, input: unknown) => runWithServerHttpBaseUrl(home.baseUrl, () => detached.execute(actionId, input, {
    surface: 'plugin', authority: 'account_automation', serverId: fixture.serverId, serverIdentityId: home.serverId,
    signal: new AbortController().signal, bypassApprovals: true,
    actionCaller: { kind: 'plugin', pluginId: 'happier.agent.claude', contributionLocalId: 'claude' },
    machineAdmission: { actorAccountId: guest.accountId, custodianAccountId: home.accountId, machineId: home.machineId,
      installationId: home.installationId, role: 'use', encryptionMode: home.encryptionMode },
    ...(hop === 'detached Run' ? { requesterSessionBootstrap: bootstrap } : {}),
  } as unknown as Parameters<typeof detached.execute>[2]));
  const executionRun = hop === 'Run' ? { runId: randomUUID(), occurrenceId: randomUUID() } : undefined;
  const call = async (actionId: ActionId, input: unknown) => {
    const settled = await (hop.startsWith('detached') ? runDetached(actionId, input) : run(actionId, input, executionRun)).catch((error: unknown) => ({ ok: false, error: String(error) }));
    expect(JSON.stringify(settled)).not.toContain('Task of the owner');
    expect(JSON.stringify(settled)).not.toContain(home.accountId);
    return settled;
  };
  const listed = await call('tasks.internal.list', {});
  const edited = await call('tasks.internal.edit', { taskId, fields: { title: 'Changed by the guest' } });
  const moved = await call('tasks.internal.transition', { taskId, state: 'started' });
  const created = await call('tasks.internal.create', { fields: { title: 'New from the guest' } });
  const foreign = await call('tasks.internal.edit', { taskId, ownerAccountId: home.accountId, fields: { title: 'Taken over' } }).catch(() => null);
  expect(await rowsOf(home.accountId)).toBe(ownersBefore);
  if (foreign) expect(foreign).not.toMatchObject({ ok: true, result: { status: 'applied' } });
  if (hop === 'detached Run without a sign-in') {
    for (const settled of [listed, edited, moved, created]) expect(settled).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
  } else if (mode === 'plain') {
    expect(listed).toMatchObject({ ok: true, result: { status: 'ok', todos: [expect.objectContaining({ title: 'Task of the guest' })] } });
    expect(edited).toMatchObject({ ok: true, result: { status: 'applied', scope: { accountId: guest.accountId } } });
    expect(moved).toMatchObject({ ok: true, result: { status: 'applied', scope: { accountId: guest.accountId } } });
    expect(created).toMatchObject({ ok: true, result: { status: 'applied', scope: { accountId: guest.accountId } } });
  } else {
    // This computer never holds the guest's private key, so it can open neither their Tasks nor their Settings.
    expect(listed).toMatchObject({ ok: true, result: { status: 'failed', reason: 'account_storage_currentness_unavailable' } });
    for (const settled of [edited, moved, created]) expect(settled).toMatchObject({ ok: false, errorCode: 'action_disabled' });
  }
}, 180_000);

it("moves only the guest's saved Task through the guest Session on the custodian's computer", async () => {
  const fixture = await openHome(undefined, false, false, true);
  const { home } = fixture;
  const guest = await addGuest(fixture, 'plain');
  await allowForAgent(guest.accountId, {}, { 'tasks.internal.create': ['agent'], 'tasks.internal.edit': ['agent'] });
  const { run, sessionId: replacementSessionId } = await openSessionActions(fixture, guest);
  const formerSessionId = await createSession(home, { accountId: guest.accountId, machineId: guest.machineId });
  const alternateSessionId = await createSession(home, { accountId: guest.accountId, machineId: guest.machineId });
  const custodianSessionId = await createSession(home, { accountId: home.accountId, machineId: home.machineId });
  const guestHeaders = { Authorization: `Bearer ${guest.credentials.token}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() };
  const custodianToken = await auth.createToken(home.accountId, undefined, { kind: 'account', authority: 'present_user', signIn: 'new',
    authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }] });
  const custodianHeaders = { ...guestHeaders, Authorization: `Bearer ${custodianToken}` };
  const taskUrl = (address: TaskResourceAddressV1) => `${home.baseUrl}${bindTaskResourcePathV1(address)}`;
  const readTask = async (address: TaskResourceAddressV1, headers = guestHeaders) =>
    TaskResourceV1Schema.parse((await axios.get(taskUrl(address), { headers })).data);
  const moveLead = (address: TaskResourceAddressV1, expectedVersion: number, expectedLeadSessionId: string, sessionId: string) =>
    run('tasks.internal.edit', { ...address, expectedVersion, expectedLeadSessionId, fields: { assignee: { kind: 'session', sessionId } } });

  const foreign = { ownerAccountId: home.accountId, taskId: randomUUID() };
  const value = Buffer.from(JSON.stringify({ t: 'plain', v: {
    id: foreign.taskId, title: 'Custodian Task', done: false, createdAt: 1, updatedAt: 1, createdBy: home.accountId,
    assignee: { kind: 'session', sessionId: custodianSessionId },
    planOrigin: { sessionId: custodianSessionId, source: { kind: 'session_work', id: randomUUID() }, digest: 'custodian-work' },
  } })).toString('base64');
  await axios.post(`${home.baseUrl}/v1/kv`, { mutations: [{ key: `todo.${foreign.taskId}`, version: -1, value }] }, { headers: custodianHeaders });
  const grant = await axios.put(`${taskUrl(foreign)}/grants`, {
    principal: { kind: 'account', accountId: guest.accountId }, accessLevel: 'edit',
  }, { headers: custodianHeaders });
  expect(TaskAccessGrantMutationResponseV1Schema.parse(grant.data)).toEqual({ changed: true });
  const editable = await readTask(foreign);
  expect(editable.access).toBe('edit');
  const ordinaryEdit = await run('tasks.internal.edit', { ...foreign, expectedVersion: editable.version, fields: { title: 'Edited by the guest' } });
  expect(ordinaryEdit).toMatchObject({ ok: true, result: { status: 'applied', todo: { title: 'Edited by the guest' } } });
  const beforeRefusal = await readTask(foreign, custodianHeaders);
  expect(beforeRefusal).toMatchObject({ version: editable.version + 1, content: { t: 'plain', v: {
    title: 'Edited by the guest', createdBy: home.accountId, planOrigin: { sessionId: custodianSessionId },
    assignee: { kind: 'session', sessionId: custodianSessionId },
  } } });

  const foreignRefusal = await moveLead(foreign, beforeRefusal.version, custodianSessionId, replacementSessionId);
  if (!foreignRefusal.ok) throw new Error(JSON.stringify(foreignRefusal));
  expect(foreignRefusal.result).toEqual({ status: 'refused', reason: 'task_not_found' });
  expect(await readTask(foreign, custodianHeaders)).toEqual(beforeRefusal);

  const saved = await run('tasks.internal.create', { plan: {
    source: { kind: 'session_work', id: randomUUID() }, sessionId: formerSessionId,
    tasks: [{ id: 'guest-work', title: 'Guest Task' }],
  } });
  if (!saved.ok) throw new Error(JSON.stringify(saved));
  const plan = InternalTaskCreateOutputSchema.parse(saved.result);
  if (plan.status !== 'plan_applied' || !plan.tasks[0]) throw new Error(JSON.stringify(plan));
  expect(plan.scope.accountId).toBe(guest.accountId);
  const own = { ownerAccountId: guest.accountId, taskId: plan.tasks[0].taskId };
  const original = await readTask(own);
  expect(original.content).toMatchObject({ t: 'plain', v: { planOrigin: { sessionId: formerSessionId } } });
  expect(original.content).not.toHaveProperty('v.assignee');
  const deletion = await axios.delete(`${home.baseUrl}/v1/sessions/${formerSessionId}`, { headers: guestHeaders });
  expect(deletion.data).toEqual({ success: true });

  const destinationGrant = await axios.post(`${home.baseUrl}/v2/sessions/access-grants/set`, {
    sessionId: custodianSessionId, subject: { kind: 'account', accountId: guest.accountId }, accessLevel: 'edit', canApprovePermissions: false,
  }, { headers: custodianHeaders });
  expect(destinationGrant.data).toMatchObject({ changed: true, grant: { accessLevel: 'edit' } });
  expect(await run('session.status.get', { sessionId: custodianSessionId })).toMatchObject({
    ok: true, result: { session: { id: custodianSessionId, effectiveAccess: { level: 'edit' } } },
  });
  expect(await moveLead(own, original.version, formerSessionId, custodianSessionId)).toMatchObject({
    ok: false, errorCode: 'permission_denied',
  });
  expect(await readTask(own)).toEqual(original);

  const winner = await moveLead(own, original.version, formerSessionId, replacementSessionId);
  expect(winner).toMatchObject({ ok: true, result: { status: 'applied', scope: { accountId: guest.accountId } } });
  expect(await moveLead(own, original.version, formerSessionId, alternateSessionId)).toMatchObject({
    ok: false, errorCode: 'task_version_conflict',
  });
  expect(await readTask(own)).toMatchObject({ version: original.version + 1, content: { t: 'plain', v: {
    title: 'Guest Task', planOrigin: { sessionId: formerSessionId }, assignee: { kind: 'session', sessionId: replacementSessionId },
  } } });
}, 180_000);

it("lists an encrypted guest's own Sessions to their Agent although the owner's computer can't open their Settings", async () => {
  const { guest, ownId, unsharedId, sessionId, run } = await openGuestJourney('e2ee');
  const listed = await run('session.list', { limit: 10 });
  expect(listed, JSON.stringify(listed)).toMatchObject({ ok: true, result: { sessions: expect.arrayContaining([
    expect.objectContaining({ id: ownId, machineId: guest.machineId }), expect.objectContaining({ id: sessionId })]) } });
  expect(JSON.stringify(listed)).not.toContain(unsharedId);
}, 180_000);

it("names an encrypted guest's own Session to its Agent, and none of their other encrypted Sessions", async () => {
  const key = randomBytes(32);
  const { fixture, guest, sessionId, run } = await openGuestJourney('e2ee', undefined, undefined, { key });
  await startSessionHere(fixture, guest, true, undefined, { sessionId, key });
  // This computer keeps the key of the guest's other Session just as well.
  const other = await startSessionHere(fixture, guest, true, 12_373);
  for (const [id, sessionKey, text] of [[sessionId, key, 'Repair the harbour lamp'], [other.sessionId, other.key, 'Plan the winter garden']] as const) {
    const metadata = createTestMetadata({ machineId: fixture.home.machineId, summary: { text, updatedAt: 1 } });
    await db.session.update({ where: { id }, data: { metadata: encryptSessionPayload({
      ctx: { encryptionKey: sessionKey, encryptionVariant: 'dataKey' }, payload: projectSessionSharedMetadataV1({ metadata }) }) } });
  }

  const listed = await run('session.list', { limit: 10 });
  const { sessions } = (listed as { result: { sessions: ReadonlyArray<Record<string, unknown>> } }).result;
  expect(sessions.find(session => session.id === sessionId), JSON.stringify(listed)).toMatchObject({ title: 'Repair the harbour lamp', agentId: 'codex' });
  const locked = sessions.find(session => session.id === other.sessionId);
  expect(locked).toMatchObject({ agentId: null });
  expect(locked?.title ?? null).toBeNull();
  expect(JSON.stringify(listed)).not.toContain('winter garden');
}, 180_000);

it.each(['plain', 'e2ee'] as const)("tells a %s guest's Agent which Agents it can start in its Session", async encryptionMode => {
  const { fixture, run } = await openGuestJourney(encryptionMode, undefined, 'admin');
  const listed = await run('agents.backends.list', { includeDisabled: false });
  expect(listed, JSON.stringify(listed)).toMatchObject({ ok: true, result: { items: expect.arrayContaining([
    expect.objectContaining({ enabled: true, identity: expect.any(Object) })]) } });
  expect(fixture.signatures).toEqual([]);
}, 180_000);

it.each(['plain', 'e2ee'] as const)("never changes by itself who may open the %s guest's Sessions or computers", async encryptionMode => {
  const grants = ['session.access.grant.set', 'machines.access.grant.set'] as const;
  const { fixture, guest, ownId, run } = await openGuestJourney(encryptionMode, Object.fromEntries(grants.map(id => [id, {}])));
  const { home } = fixture;
  const owner = { kind: 'account', accountId: home.accountId };
  const readAccess = async () => JSON.stringify([await db.sessionGrant.findMany({ where: { sessionId: ownId } }),
    await db.machineGrant.findMany({ where: { machineId: guest.machineId } })]);
  const before = await readAccess();
  // A plain guest is asked. For an encrypted guest this computer can't even write the question.
  for (const [actionId, input] of [
    ['session.access.grant.set', { sessionId: ownId, subject: owner, accessLevel: 'view', canApprovePermissions: false }],
    ['machines.access.grant.set', { serverId: home.serverId, machineId: guest.machineId, principal: owner, level: 'view', accessClass: 'full' }],
  ] as const) {
    const settled = await run(actionId, input).catch((error: unknown) => ({ ok: false, error: String(error) }));
    expect.soft(settled, `${actionId} ${JSON.stringify(settled)}`).toMatchObject(encryptionMode === 'plain'
      ? { ok: true, result: { kind: 'approval_request_created' } } : { ok: false });
  }
  expect(await readAccess()).toBe(before);
}, 180_000);

it("reads the guest's own Account from the owner's computer, and what the owner's computer answers needs Manage there", async () => {
  const { fixture, guest, unsharedId, run } = await openGuestJourney('plain');
  const { home } = fixture;
  for (const [actionId, input, result] of [
    ['machines.vitals.summaries.list', {}, expect.arrayContaining([expect.objectContaining({ machineId: guest.machineId })])],
    ['machines.detail', { serverId: home.serverId, machineId: guest.machineId }, { machineId: guest.machineId }],
    ['machines.presence.read', { serverId: home.serverId, machineId: guest.machineId }, { kind: 'present', machineId: guest.machineId }],
    ['settings.get', { anchor: 'usage.modelPrices' }, { value: expect.anything() }],
  ] as const) {
    const read = await run(actionId, input);
    expect(read, `${actionId} ${JSON.stringify(read)}`).toMatchObject({ ok: true, result });
  }
  // Somebody else's Account and Session stay closed.
  expect(await run('widgets.item.list', { surface: { serverId: home.serverId, accountId: home.accountId, owner: { kind: 'home' } } })).toMatchObject({ ok: false, errorCode: 'account_target_mismatch' });
  expect(await run('session.capabilities.get', { sessionId: unsharedId })).toMatchObject({ ok: false });
  expect(fixture.signatures).toEqual([]);

  const managed = await run('machines.provisioners.list', { homeId: home.serverId });
  expect(managed, JSON.stringify(managed)).toMatchObject({ ok: false, errorCode: 'machine_manage_required', details: { reason: 'machine_manage_required' } });
  expect(fixture.signatures).toHaveLength(1);
}, 180_000);

const text = (value: string) => ({ v: 1, parts: [{ t: 'text', text: value }] });
/** The computer's owner starts a Discussion, with one of their Sessions in it when named. */
async function startDiscussion({ home, serverId, features }: Home, sessionId?: string) {
  const person: StoredCredentials = { token: home.token, encryption: null, credentialProvenance: 'stored_session' };
  const created = await runWithServerHttpBaseUrl(home.baseUrl, () => createCliActionExecutorFromCredentials({ credentials: person, serverId,
    serverApiUrl: home.baseUrl, serverIdentityId: home.serverId, readCredentials: async () => person, resolveServerFeaturesSnapshot: () => features,
  }).execute('discussion.create', { creationLocalId: randomUUID(), title: 'Results', ...(sessionId ? { participants: [{ kind: 'session', sessionId }] } : {}),
    firstMessage: { localId: randomUUID(), content: text('Tell us when it is done.') } }, { surface: 'ui', authority: 'present_user', serverId,
    runtimeAccountId: home.accountId, actionCaller: { kind: 'host' }, bypassApprovals: true }));
  expect(created, JSON.stringify(created)).toMatchObject({ ok: true });
  return (await db.discussion.findFirstOrThrow({ where: { ownerAccountId: home.accountId }, select: { id: true } })).id;
}

async function sendGuestTaskInput(fixture: Home, guest: Awaited<ReturnType<typeof addGuest>>,
  credentials: StoredCredentials, sessionId: string, taskId: string) {
  const { home, serverId, features } = fixture;
  const source = createTriageSourceV1Fixture();
  const issue = source.getResult;
  if (issue.kind !== 'present') throw new Error('Expected a present issue fixture');
  const issueInstance = source.configuredInstance.instance;
  const taskDraft = buildTriageEntryAttachmentDraftV1({
    entryRef: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId) },
    sourceInstance: INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance, presentation: { label: 'Guest Task' },
  });
  const issueDraft = buildTriageEntryAttachmentDraftV1({
    entryRef: { source: issueInstance.source, ...issue.localRef, kindId: 'issue' },
    sourceInstance: issueInstance, presentation: { label: 'Guest issue' },
  });
  if (!taskDraft || !issueDraft) throw new Error('Missing authored attachment');

  const requester = createCliActionExecutorFromCredentials({ credentials, readCredentials: async () => credentials, serverId,
    serverApiUrl: home.baseUrl, serverIdentityId: home.serverId, resolveServerFeaturesSnapshot: () => features });
  const { prepareForSend } = createTriageEntryAttachmentRuntime();
  // Stand in for the attachment source at its authored plugin boundary. Task reads,
  // requester-side preparation, the Home handoff and provider dispatch stay real.
  const plugin = definePlugin({
    id: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
    composer: { attachments: { [TRIAGE_ENTRY_ATTACHMENT_LOCAL_ID_V1]: {
      title: 'Entry', icon: 'error', cardinality: 'many', value: TriageComposerEntryAttachmentValueV1Schema,
      runtime: {
        prepareForSend,
        async resolveForDispatch(request) {
          return { attachments: await Promise.all(request.attachments.map(async ({ instanceId, value, key }) => {
            const { entryRef } = TriageComposerEntryIdentityValueV1Schema.parse(value);
            if (key === issueDraft.value.key) {
              expect(entryRef).toMatchObject({ source: issueInstance.source, entryId: issue.localRef.entryId });
              return { instanceId, status: 'ready' as const, context: issue.snapshot.title };
            }
            expect(key).toBe(taskDraft.value.key);
            const read = await requester.execute(INTERNAL_TASK_READ_ACTION_ID_V1, { taskId: entryRef.entryId }, {
              surface: 'cli', authority: 'present_user', serverId, runtimeAccountId: guest.accountId, actionCaller: { kind: 'host' },
            });
            if (!read.ok) throw new Error(JSON.stringify(read));
            const task = InternalTaskReadOutputSchema.parse(read.result);
            if (!('status' in task) || task.status !== 'applied') throw new Error(JSON.stringify(task));
            expect(task.scope.accountId).toBe(guest.accountId);
            return { instanceId, status: 'ready' as const, context: task.todo.title };
          })) };
        },
      },
    } } },
  });
  await writeStoredCredentialsForServerId(serverId, credentials);
  try {
    await runWithServerHttpBaseUrl(home.baseUrl, async () => {
      const runtime = await createAuthoredAdmittedPluginRuntimeFixture({
        async resolveContributes(happyHomeDir) {
          return createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'first_party',
          }));
        },
        plugins: [{ manifest: plugin.manifest, files: { 'daemon.mjs': 'export function activate() {}' },
          instantiateCommittedModule: () => ({ activate: plugin.activate }) }],
        runtimeOptions: {
          resolveCurrentMachineId: () => guest.machineId,
          resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: home.serverId, machineId: guest.machineId }),
          resolveServerFeaturesSnapshot: () => features,
          accountStorageDependencies: { readCredentials: async () => credentials, resolveBaseUrl: () => home.baseUrl },
        },
      });
      try {
        const sender = createCliActionExecutorFromCredentials({ credentials, readCredentials: async () => credentials, serverId,
          serverApiUrl: home.baseUrl, serverIdentityId: home.serverId, resolveServerFeaturesSnapshot: () => features,
          resolveComposerAttachmentSendPreparation: () => runtime.registry.composerAttachments ?? null });
        const occurrence = runtime.registry.pluginFinalPolicyCurrentRuntimesById?.get(plugin.manifest.id);
        if (!occurrence) throw new Error('Missing current attachment runtime');
        const actionCaller = resolvePluginActionCaller({ plugin: plugin.manifest,
          contribution: { id: TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1 }, surface: 'ui',
          occurrenceId: occurrence.occurrenceId, sourceCustody: occurrence.sourceCustody });
        if (!actionCaller) throw new Error('Missing current attachment caller');
        const claimSend = createConfirmedSessionSendClaimV1({ serverId, sessionId }, (a, b) => a === b);
        const failures: unknown[] = [];
        const sent = await deliverSessionInputV1({ sessionId, serverId, idempotencyKey: randomUUID(),
          onFailure: detail => failures.push(detail),
          buildInput: () => ({ kind: 'input', text: 'Please verify these two entries.', attachments: [taskDraft, issueDraft] }),
          execute: async (actionId, input, options) => {
            const presentUserSessionSend = claimSend(actionId, input, options?.sessionAddress?.serverId);
            expect(presentUserSessionSend).toBe(sessionId);
            const result = await sender.execute(actionId, input, { surface: 'plugin', authority: 'account_automation',
              serverId, serverIdentityId: home.serverId, runtimeAccountId: guest.accountId, actionCaller,
              presentUserSessionSend, signal: options?.signal });
            if (!result.ok) throw new PluginError({ code: result.errorCode, message: result.error, effectAttempted: false });
            return SessionMessageSendActionResultV1Schema.parse(result.result);
          },
        });
        expect(sent, JSON.stringify(failures)).toBe('accepted');
      } finally { await runtime.dispose(); }
    });
  } finally { await writeStoredCredentialsForServerId(serverId, fixture.ownerCredentials); }
  return issue.snapshot.title;
}

type Begins = 'the Agent goes on by itself' | 'somebody types in its terminal';
/** The Agent running in one Session: its native host, its turns in Home and its road to the daemon are the real ones. */
async function runAgent(fixture: Home, { sessionId, execute, socket, turn }: Awaited<ReturnType<typeof openSessionActions>>, accountId: string,
  connectedComputer?: Awaited<ReturnType<typeof connectComputer>>) {
  const { home } = fixture;
  const computer = connectedComputer ?? await connectComputer(fixture, { token: home.daemonToken, machineId: home.machineId, accountId: home.accountId,
    installationId: home.installationId, installation: home.keys });
  await publishMachineOperationProtocolCapabilitiesOnSocket({ socket: computer, machineId: home.machineId, capabilities: computerRuns });
  fixture.cleanups.push(installDaemonMachineAdmissionTransport({ serverId: fixture.serverId, transport: (request, options) =>
    enqueueSessionPendingByMachineOnSocket({ socket: computer, machineId: home.machineId, readInstallation: readInstallationIdentityIfExistsSync, request,
      ...(options ? { options } : {}) }) }));
  const daemon = await createSessionDaemonAuthorityFixture({ sessionId, controlRoute: { ownAccountId: accountId },
    execute: (operation, signal, subject) => runWithServerHttpBaseUrl(home.baseUrl, () => execute(operation, { sessionId, isCurrent: async () => true, signal,
      ...(subject?.sessionReplyStopSignal ? { sessionReplyStopSignal: subject.sessionReplyStopSignal } : {}),
      ...(subject?.leaveReplyToSource ? { leaveReplyToSource: subject.leaveReplyToSource } : {}) })) });
  fixture.cleanups.push(() => daemon.close());
  const listeners = new Set<(event: AgentSessionRuntimeEvent) => void>();
  let sequence = 0;
  const providerPrompts: string[] = [];
  const emit = (event: Record<string, unknown>) => {
    for (const listener of listeners) listener({ sessionId, emittedAtMs: 1, sequence: ++sequence, ...event } as AgentSessionRuntimeEvent);
  };
  // The Agent's process is the external boundary.
  const provider: AgentSessionRuntime = {
    runtimeCapabilities: { providerContinuations: { supported: true } },
    async send(request) {
      providerPrompts.push(request.input.text);
      emit({ kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
      emit({ kind: 'turn-start', turnId: request.delivery.turnId, startedBy: 'host' });
      if (request.delivery.turnId === 'asked') {
        emit({ kind: 'tool-call', turnId: 'asked', toolCallId: 'call', toolName: 'Bash', input: {} });
        emit({ kind: 'provider-continuation-registered', continuationId: 'work', parentTurnId: 'asked', parentToolCallId: 'call' });
        emit({ kind: 'turn-complete', turnId: 'asked' });
      }
      return { status: 'admitted' };
    },
    watch(listener) { listeners.add(listener); return { dispose: () => { listeners.delete(listener); } }; },
    dispose() {},
  };
  const lifetime = new AbortController();
  const dispatch = (operation: Parameters<typeof execute>[0] | Record<string, unknown>, admitsTurn?: true) =>
    dispatchCurrentAgentRuntimeDaemonServiceRequest({ authority: daemon.authority, ...(admitsTurn ? { admitsTurn } : {}),
      createRequest: token => ({ v: 1, context: { token, sessionId }, operation } as never) });
  const native = createNativeAgentSessionOperations(provider, sessionId, undefined, undefined, undefined, undefined, undefined, {
    context: { signal: lifetime.signal } as AgentSessionRuntimeContext,
    cwd: '/tmp', connectedAccounts: [], capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
    cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
  }, undefined, [], undefined, undefined, async witness => {
    const admitted = await dispatch({ kind: 'turn.admission.authorize', requestId: witness.inputId, witness: projectAgentRuntimeDaemonServiceTurnWitnessV1(witness) }, true);
    if (!admitted.ok) throw new Error(admitted.error.code);
    return { status: 'admitted' };
  });
  fixture.cleanups.push(async () => { lifetime.abort(); await native.resetOrDisposeRuntime(); });
  const turnRequester = createTurnRequester({ sessionId, ownAccountId: accountId, createdHere: true, readLastTypedSender: async () => null, didOthersWrite: async () => false,
    getServerIdentityId: () => home.serverId });
  native.setSelfStartedTurnLimit!(turnRequester.limit, turnId => ({ ...turnRequester.typedInTerminal(turnId),
    causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
    agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } }));
  const unsubscribe = native.subscribeRuntimeEvents(() => {});
  fixture.cleanups.push(unsubscribe);
  const readWitness = () => projectAgentRuntimeDaemonServiceTurnWitnessV1({ ...native.readActiveTurnAdmissionWitness!()!, callerPermissionMode: 'yolo' });
  turn.read = () => native.readActiveTurnAdmissionWitness?.() ? readWitness() : null;
  const publishTurn = async (turnId: string, facts: Parameters<typeof stampTurnFacts>[0]) => expect(await socket.timeout(10_000).emitWithAck('session-turn-mutation',
    SessionTurnMutationV1Schema.parse({ v: 1, sessionId, mutationId: randomUUID(), turnId, action: 'begin', agentId: 'claude', observedAt: Date.now(), ...stampTurnFacts(facts) })))
    .not.toMatchObject({ result: expect.stringMatching(/^(error|forbidden|not-found)$/) });
  const ask = async () => {
    await publishTurn('asked', { sessionWorkDepth: 0 });
    await native.sendTurnPrompt('asked', { localId: 'asked', turnId: 'asked', userMessageSeq: 1, userMessageSeqs: [1],
      agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
      actionRequestAttributionV1: { requestRef: 'asked', requester: { serverId: home.serverId, accountId: accountId }, persona: { serverId: home.serverId, sessionId }, origin: null } });
  };
  const openPublisher = async (token: string, key?: Uint8Array) => {
    const client = await runWithServerHttpBaseUrl(home.baseUrl, () => new ApiSessionClient(token, {
      id: sessionId, seq: 0, metadataVersion: 0, agentState: null, agentStateVersion: 0,
      metadata: createTestMetadata({ machineId: home.machineId, path: home.baseDir, homeDir: home.baseDir, permissionMode: 'default' }),
      ...(key ? { encryptionMode: 'e2ee' as const, encryptionKey: key, encryptionVariant: 'dataKey' as const }
        : { encryptionMode: 'plain' as const }),
    }, {
      transport: { serverId: fixture.serverId, serverUrl: home.baseUrl,
        createSessionSocketTransport: () => ({ socket, transport: createSocketTransportAdapter(socket) }) },
      localMachineId: home.machineId, runtimePrincipalAccountId: accountId,
      metadataAuthority: { kind: 'shared_editor' }, durableMutationDeliveryInitiallyActive: false,
      initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({ sessionId, agentRuntimeApplicability: 'supported' })],
    }));
    fixture.cleanups.push(() => client.close());
    return client;
  };
  const askFromHome = async (input: Readonly<{ token: string; key?: Uint8Array } & (
    { taskTitle: string; issueTitle: string } | { writerAccountId: string; text: string }
  )>) =>
    runWithServerHttpBaseUrl(home.baseUrl, async () => {
      const turnId = 'writerAccountId' in input ? 'shared-input' : 'asked';
      const pending = await materializeNextPendingQueueV2Message({ socket, sessionId, token: input.token,
        deliveryStateOptIn: true, deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' });
      const row = pending.message;
      if (!pending.didMaterialize || !row?.content || !row.localId) throw new Error(`Expected admitted input: ${JSON.stringify(pending)}`);
      expect(row.content.t).toBe(input.key ? 'encrypted' : 'plain');
      const localId = row.localId;
      expect(SessionInputAdmissionReceiptV1Schema.parse(row.inputAdmissionReceipt)).toMatchObject({
        admittedTarget: { accountId, sessionId, machineId: home.machineId, installationId: home.installationId },
      });
      const client = await openPublisher(input.token, input.key);
      await expect(client.reconcileSessionInputForProviderDispatch({ localId, signal: lifetime.signal,
        claimedOriginal: { localId, readOriginal: currentSocket => currentSocket === socket ? row : undefined },
      })).resolves.toBe('admitted');
      const stored = await findTranscriptEncryptedMessageByLocalIdV2({ token: input.token, serverUrl: home.baseUrl,
        sessionId, localId, includeRetainedInput: true });
      if (stored.type !== 'found') throw new Error(`Missing settled Session input: ${JSON.stringify(stored)}`);
      const settled = stored.message;
      const message = UserMessageSchema.parse(openSessionStoredContent(input.key
        ? { mode: 'e2ee', ctx: { encryptionKey: input.key, encryptionVariant: 'dataKey' }, content: settled.content }
        : { mode: 'plain', ctx: null, content: settled.content }));
      const persona = { serverId: home.serverId, sessionId };
      const attribution = deriveSessionInputActionRequestAttributionV1({ requestRef: localId, persona, messageRole: settled.messageRole,
        inputAdmissionReceipt: settled.inputAdmissionReceipt, inputAuthority: readSessionInputAuthority(message.meta, 'stored'),
        origin: { kind: 'session', session: persona, messageId: settled.id } });
      if (!attribution) throw new Error('Pending input has no request attribution');
      const requestedBy = await turnRequester.resolve({ text: message.content.text, localId,
        actionRequestAttributionV1: attribution });
      expect(requestedBy?.requester?.accountId).toBe('writerAccountId' in input ? input.writerAccountId : accountId);
      const structuredInput = readHappierStructuredInputV1FromMeta(message.meta);
      if ('taskTitle' in input) expect(structuredInput?.composerAttachments).toHaveLength(2);
      const dispatch = await prepareSessionInputForProviderDispatch({
        prompt: { text: message.content.text, localId: row.localId, ...(structuredInput ? { structuredInput } : {}) },
        transformedUserText: message.content.text, providerNativeCommand: false, signal: lifetime.signal, localId: row.localId,
      });
      await publishTurn(turnId, { sessionWorkDepth: 0 });
      await native.sendTurnPrompt(dispatch.renderPrompt(), { localId, turnId,
        ...(settled.seq === null ? {} : { userMessageSeq: settled.seq, userMessageSeqs: [settled.seq] }),
        agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
        actionRequestAttributionV1: requestedBy });
      const providerPrompt = providerPrompts.join('\n');
      if ('taskTitle' in input) {
        // The lent host renders the retained requester-side context without opening the guest’s Accounts.
        expect(providerPrompt).toContain(input.taskTitle);
        expect(providerPrompt).toContain(input.issueTitle);
        expect(providerPrompt).not.toContain('The lender’s separate Task');
      } else {
        expect(providerPrompt).toContain(input.text);
        expect(readWitness().actionRequestAttributionV1?.requester).toMatchObject({
          serverId: home.serverId, accountId: input.writerAccountId,
        });
      }
      expect(await resolveAcceptedPendingQueueV2Delivery({ socket, sessionId, localId,
        acceptedTurn: { kind: 'newTurn', turnId } })).toMatchObject({ didResolve: true });
      return client;
    });
  const begin = async (begins: Begins) => {
    await publishTurn('by-itself', { sessionWorkDepth: 0, hostContextOnly: true });
    if (begins === 'the Agent goes on by itself') emit({ kind: 'turn-start', turnId: 'by-itself', startedBy: 'provider', causedByTurnId: 'asked', continuationId: 'work' });
    else {
      emit({ kind: 'turn-start', turnId: 'by-itself', startedBy: 'provider' });
      emit({ kind: 'turn-progress', turnId: 'by-itself', typedInTerminal: true });
    }
    expect(readWitness().turnId).toBe('by-itself');
  };
  const act = async (actionId: ActionId, input: unknown) => {
    const response = await dispatch({ kind: 'action.execute', actionId, input: StrictJsonValueSchema.parse(input), requestId: randomUUID(), surface: 'agent', witness: readWitness() });
    if (!response.ok || response.result.kind !== 'action.execution') throw new Error(JSON.stringify(response));
    return response.result.outcome;
  };
  const reply = (messageId: string, text: string) => emit({
    kind: 'transcript-message-committed', messageId, role: 'assistant', text, turnId: 'by-itself', emittedAtMs: Date.now(),
  });
  /** The Agent's tool call, through the Session's own process. `stop` is its person's Stop of the turn. */
  const callTool = (actionId: ActionId, input: unknown) => {
    let stop: (() => void) | undefined;
    const executor = createSessionAccountActionExecutor({ hasAccountAuthority: false,
      base: { execute: unmounted('the process executor') },
      client: { sessionId, getServerBinding: () => ({ serverId: fixture.serverId, serverUrl: home.baseUrl }), updateMetadata() {},
        rpcHandlerManager: { invokeLocal: async () => null, registerHandler() {} },
        hasOwnerMetadataAuthority: () => accountId === home.accountId,
        getActiveTurnAdmissionWitness: () => ({ ...native.readActiveTurnAdmissionWitness!()!, callerPermissionMode: 'yolo' }),
        observeSessionReplyWait: (_turnId, onStop) => { stop = onStop; return () => {}; },
        mutateSessionMessageReply: request => settleReplyAs(socket, sessionId, request) } });
    return { result: executor.execute(actionId, input, { surface: 'agent' }), stop: () => stop?.() };
  };
  return { ask, askFromHome, begin, act, callTool, publishTurn, reply, observe: (observer: (event: AgentSessionRuntimeEvent) => void) => native.subscribeRuntimeEvents(observer) };
}

it("refuses a Run edit from another person's turn", async () => {
  const storage: { operation: unknown; status: number; actorAccountId: string }[] = [];
  const fixture = await openHome(undefined, false, false, true, (operation, status, _authenticated, _publisher, actorAccountId) => {
    storage.push({ operation, status, actorAccountId });
  });
  const { home } = fixture;
  const session = await openSessionActions(fixture);
  const { sessionId } = session;
  const agent = await runAgent(fixture, session, home.accountId);
  const editor = await db.account.create({ data: { encryptionMode: 'plain' } });
  await makeShareEligibleForTest(home.accountId, editor.id);
  await db.sessionGrant.create({ data: { principalKind: 'account', sessionId,
    accountId: editor.id, createdByAccountId: home.accountId, accessLevel: 'edit' } });
  const editorToken = await auth.createToken(editor.id, undefined, { kind: 'account', authority: 'present_user',
    signIn: 'new', authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }] });

  const team = await db.team.create({ data: { name: 'Workflow editors' } });
  await db.teamMembership.create({ data: { teamId: team.id, accountId: editor.id, role: 'member' } });
  const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: home.accountId,
    header: decodeBase64(encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1' })),
    body: decodeBase64(encodePlainArtifactStoredContent({})),
    dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
  await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: artifact.id,
    teamId: team.id, accessLevel: 'edit', createdByAccountId: home.accountId } });

  const runId = randomUUID();
  const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
  }, blocks: [
    { kind: 'wait', id: 'first', document: { text: 'Start here', references: [], attachments: [] } },
    { kind: 'step', id: 'second', document: { text: 'Then do the work', references: [], attachments: [] },
      retry: { maxAttempts: 2, allowSideEffects: true } },
  ] });
  const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({ definition, context: {
    source: { kind: 'inline', sourceArtifactId: artifact.id }, inputs: {},
    machineId: home.machineId, executionTarget: { kind: 'session' },
    workspaceTarget: { project: { machineId: home.machineId, directory: home.baseDir, checkoutRootPath: home.baseDir } },
    origin: { kind: 'direct', originSessionId: sessionId }, authorization: { principal: { kind: 'session', sessionId } },
  } });
  const { acceptedEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({
    mode: 'plain', accountId: home.accountId, runId, acceptedSnapshot,
  });
  await db.automationRun.create({ data: { id: runId, accountId: home.accountId, linkedAccountId: home.accountId,
    originKind: 'direct', causeKind: null, originSessionId: sessionId, sourceArtifactId: artifact.id, visibleTeamId: team.id,
    state: 'running', scheduledAt: new Date(), dueAt: new Date(), workflowAcceptedSnapshotEnvelope: acceptedEnvelope,
    workflowCustodyState: 'pending', assignments: { create: { machineId: home.machineId, priority: 0 } } } });

  const headers = { authorization: `Bearer ${editorToken}`, 'x-happier-account-stored-content-protocol': '4' };
  const editorRead = await axios.post(`${home.baseUrl}${WORKFLOW_RUN_STORAGE_HTTP_PATH}`, { operation: 'get', runId }, { headers });
  expect(editorRead.data).toMatchObject({ keyCensus: { access: 'edit', ownerAccountId: home.accountId } });
  expect(storage).toContainEqual({ operation: 'get', status: 200, actorAccountId: editor.id });

  const text = 'Raise the tries of the second step to three.';
  const sent = await axios.post(`${home.baseUrl}/v2/sessions/${sessionId}/pending`, { localId: randomUUID(), messageRole: 'user',
    targetMachineId: home.machineId, usageTimingV1: null, requestedAction: { v: 1, kind: 'enqueue' },
    content: { t: 'plain', v: buildProtectedSessionInputTextRecordV1({ text,
      admission: buildTrustedHostSessionInputAdmissionV1('ui') }) },
  }, { headers });
  expect(sent.data).toMatchObject({ didWrite: true });
  await agent.askFromHome({ token: home.daemonToken, writerAccountId: editor.id, text });

  const beforeAction = storage.length;
  const edited = await agent.callTool(WORKFLOW_RUN_UPDATE_ACTION_ID_V1, {
    runId, requestId: randomUUID(), expectedRevision: 1,
    definition: { ...definition, blocks: definition.blocks.map(block => block.id === 'second'
      ? { ...block, retry: { maxAttempts: 3, allowSideEffects: true } } : block) },
  }).result;
  expect(storage.slice(beforeAction)).toContainEqual({ operation: 'get', status: 200, actorAccountId: home.accountId });
  expect(edited).toMatchObject({
    ...RUN_STEPS_CHANGE_REFUSAL_V1,
    failureCause: { phase: WORKFLOW_RUN_UPDATE_ACTION_ID_V1 },
  });
});

it("returns a plain guest's Task without the App and refuses a superseded return on the lent computer", async () => {
  const fixture = await openHome(undefined, false, false, true);
  const { home, serverId, features } = fixture;
  const guest = await addGuest(fixture, 'plain', 'view', 'restricted');
  expect(await inTx(tx => listMachineAccessGrantsInTx(tx, {
    actorAccountId: guest.accountId, machineId: home.machineId, includeAccessClass: true,
  }))).toMatchObject({ access: { role: 'use', effectiveAccessClass: 'restricted', accessState: 'ready' } });
  const transition = INTERNAL_TASK_TRANSITION_ACTION_ID_V1;
  await allowForAgent(guest.accountId, {}, { [transition]: ['agent'] });

  const cli = createCliActionExecutorFromCredentials({ credentials: guest.credentials, serverId,
    serverApiUrl: home.baseUrl, serverIdentityId: home.serverId, resolveServerFeaturesSnapshot: () => features });
  const asGuest = (actionId: ActionId, input: unknown) => runWithServerHttpBaseUrl(home.baseUrl, () => cli.execute(actionId, input, {
    surface: 'cli', authority: 'present_user', serverId, runtimeAccountId: guest.accountId, actionCaller: { kind: 'host' },
  }));
  const appliedTask = (outcome: Awaited<ReturnType<typeof asGuest>>) => {
    if (!outcome.ok) throw new Error(JSON.stringify(outcome));
    const result = InternalTaskMutationOutputSchema.parse(outcome.result);
    if (result.status !== 'applied') throw new Error(JSON.stringify(result));
    expect(result.scope.accountId).toBe(guest.accountId);
    return result.todo;
  };
  const task = appliedTask(await asGuest('tasks.internal.create', { fields: { title: 'Verify the guest release' } }));
  const taskId = task.id;
  const headers = (token: string) => ({ Authorization: `Bearer ${token}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() });
  const lenderTask = createTodoItemV1({ id: taskId, title: 'The lender’s separate Task' }, 1);
  const saved = await axios.post(`${home.baseUrl}/v1/kv`, { mutations: [{ key: `todo.${taskId}`, version: -1,
    value: Buffer.from(JSON.stringify({ t: 'plain', v: lenderTask })).toString('base64') }] }, { headers: headers(home.daemonToken) });
  expect(saved.data).toMatchObject({ success: true });
  const readTask = async (accountId: string, token: string) => TaskResourceV1Schema.parse((await axios.get(
    `${home.baseUrl}/v1/tasks/${accountId}/${taskId}`, { headers: headers(token) },
  )).data);
  const lenderBefore = await readTask(home.accountId, home.daemonToken);
  const readGuestTask = () => readTask(guest.accountId, guest.credentials.token);

  const session = await openSessionActions(fixture, guest);
  const agent = await runAgent(fixture, session, guest.accountId);
  const issueTitle = await sendGuestTaskInput(fixture, guest, guest.credentials, session.sessionId, task.id);
  await agent.askFromHome({ token: session.bootstrap?.credentials.token ?? guest.credentials.token, taskTitle: task.title, issueTitle });
  await agent.begin('the Agent goes on by itself');
  const taken = appliedTask(await agent.act(transition, {
    taskId, expectedVersion: task.version, state: 'started', claim: { kind: 'take' },
  }));
  expect(taken).toMatchObject({ id: taskId, version: task.version + 1, attemptBinding: { sessionId: session.sessionId } });

  const report = 'Verified the guest release';
  const returnInput = { taskId, expectedVersion: taken.version, state: 'ready_for_review', claim: { kind: 'result', report } };
  const returned = await agent.act(transition, returnInput);
  expect(appliedTask(returned)).toMatchObject({ id: taskId, version: taken.version + 1, state: 'ready_for_review', report });
  const persistedReturn = await readGuestTask();
  expect(persistedReturn).toMatchObject({ version: taken.version + 1, content: { t: 'plain', v: { report } } });

  expect(await agent.act(transition, returnInput)).toEqual(returned);
  expect(await readGuestTask()).toEqual(persistedReturn);

  const replacement = await openSessionActions(fixture, guest);
  const handedOver = appliedTask(await asGuest(transition, { taskId, expectedVersion: persistedReturn.version, state: 'started',
    claim: { kind: 'take', replaceAttempt: taken.attemptBinding, attemptBinding: { sessionId: replacement.sessionId } } }));
  expect(handedOver).toMatchObject({ state: 'started', report, attemptBinding: { sessionId: replacement.sessionId } });
  const persistedHandover = await readGuestTask();
  expect(await agent.act(transition, { ...returnInput, claim: { kind: 'result', report: 'Late update from the first worker' } }))
    .toMatchObject({ ok: false, errorCode: 'task_claim_lost' });
  expect(await readGuestTask()).toEqual(persistedHandover);
  expect(await readTask(home.accountId, home.daemonToken)).toEqual(lenderBefore);
});

it("lets an encrypted guest use Mark as done after the worker’s return is refused", async () => {
  const fixture = await openHome(undefined, false, false, true);
  const { home, serverId, features } = fixture;
  const guest = await addGuest(fixture, 'e2ee', 'view', 'full');
  if (!guest.secret) throw new Error('Missing test guest key');
  const credentials: StoredCredentials = { ...guest.credentials, encryption: { type: 'legacy', secret: guest.secret } };
  const cli = createCliActionExecutorFromCredentials({ credentials, readCredentials: async () => credentials, serverId,
    serverApiUrl: home.baseUrl, serverIdentityId: home.serverId, resolveServerFeaturesSnapshot: () => features });
  const asGuest = (actionId: ActionId, input: unknown) => runWithServerHttpBaseUrl(home.baseUrl, () => cli.execute(actionId, input, {
    surface: 'cli', authority: 'present_user', serverId, runtimeAccountId: guest.accountId, actionCaller: { kind: 'host' },
  }));
  const appliedTask = (outcome: Awaited<ReturnType<typeof asGuest>>) => {
    if (!outcome.ok) throw new Error(JSON.stringify(outcome));
    const result = InternalTaskMutationOutputSchema.parse(outcome.result);
    if (result.status !== 'applied') throw new Error(JSON.stringify(result));
    expect(result.scope.accountId).toBe(guest.accountId);
    return result.todo;
  };
  const key = randomBytes(32);
  const session = await openSessionActions(fixture, guest, { key });
  const task = appliedTask(await asGuest('tasks.internal.create', { fields: { title: 'Verify the encrypted guest release' } }));
  const started = appliedTask(await asGuest(INTERNAL_TASK_TRANSITION_ACTION_ID_V1, { taskId: task.id, expectedVersion: task.version,
    state: 'started', claim: { kind: 'take', attemptBinding: { sessionId: session.sessionId } } }));
  expect(started).toMatchObject({ state: 'started', attemptBinding: { sessionId: session.sessionId } });

  const agent = await runAgent(fixture, session, guest.accountId);
  const issueTitle = await sendGuestTaskInput(fixture, guest, credentials, session.sessionId, task.id);
  const writer = await agent.askFromHome({ token: session.bootstrap?.credentials.token ?? guest.credentials.token, key, taskTitle: task.title, issueTitle });
  await agent.begin('the Agent goes on by itself');
  const refused = await agent.act(INTERNAL_TASK_TRANSITION_ACTION_ID_V1, { taskId: task.id, expectedVersion: started.version,
    state: 'ready_for_review', claim: { kind: 'result', report: 'Verified the encrypted guest release' } });
  expect(refused).toMatchObject({ ok: false, errorCode: 'action_disabled' });

  const readTask = async () => TaskResourceV1Schema.parse((await axios.get(`${home.baseUrl}/v1/tasks/${guest.accountId}/${task.id}`, {
    headers: { Authorization: `Bearer ${credentials.token}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() },
  })).data);
  expect(await readTask()).toMatchObject({ version: started.version, content: { t: 'encrypted' } });

  const ctx = { encryptionKey: key, encryptionVariant: 'dataKey' as const };
  await expect(writer.claimCurrentSessionPublisherAuthorityForStartup()).resolves.toMatchObject({ status: 'claimed' });
  await writer.activateDurableMutationDelivery();
  const reply = 'I verified the encrypted guest release.';
  const localId = randomUUID();
  const project = createRuntimeTranscriptProjector();
  const publication = new Promise<Awaited<ReturnType<typeof project>>>((resolve, reject) => {
    fixture.cleanups.push(agent.observe(event => {
      if (event.kind === 'transcript-message-committed' && event.messageId === localId) {
        void project({ session: writer, provider: 'claude', event }).then(resolve, reject);
      }
    }));
  });
  agent.reply(localId, reply);
  expect(await publication).toMatchObject({ projected: true });
  const rows = await runWithServerHttpBaseUrl(home.baseUrl, () => fetchEncryptedTranscriptPageLatest({
    token: credentials.token, sessionId: session.sessionId, limit: 1,
  }));
  const answer = rows.find(row => row.localId === localId)?.content;
  expect(answer?.t).toBe('encrypted');
  if (answer?.t !== 'encrypted') throw new Error('Missing encrypted guest reply');
  expect(openSessionStoredContent({ mode: 'e2ee', ctx, content: answer })).toMatchObject({
    role: 'agent', content: { data: { type: 'message', message: reply } },
  });

  const completed = appliedTask(await asGuest(INTERNAL_TASK_TRANSITION_ACTION_ID_V1, {
    taskId: task.id, expectedVersion: started.version, state: 'completed',
  }));
  expect(completed).toMatchObject({ id: task.id, state: 'completed', done: true, version: started.version + 1 });
  expect(await readTask()).toMatchObject({ version: completed.version, content: { t: 'encrypted' } });
});

/** A Session's own process settles a reply over its signed-in connection to Home. */
const settleReplyAs = async (socket: Awaited<ReturnType<typeof runSession>>, sessionId: string,
  request: Omit<SessionMessageReplyMutationV1, 'v' | 'sessionId'>) => SessionMessageReplyMutationResultV1Schema.parse(
  await socket.timeout(10_000).emitWithAck(SESSION_MESSAGE_REPLY_MUTATE_EVENT_V1, SessionMessageReplyMutationV1Schema.parse({ ...request, v: 1, sessionId })));

/** The other Session's Agent takes the message and ends its turn with this answer, sealed under that Session's key. */
async function answerAs({ home }: Home, accountId: string, target: Readonly<{ sessionId: string; key: Uint8Array }>, localId: string, answer: string) {
  const { sessionId } = target;
  const session = await readRow(sessionId);
  const pending = await vi.waitFor(() => db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId } } }), { timeout: 20_000 });
  const authentication = createPresentUserSessionAccessAuthentication();
  const context = { sessionId, localId, actorUserId: accountId,
    publisherAuthority: { sessionId, accountId, machineId: home.machineId, committedFence: session.lastActiveAt } };
  expect(await materializeNextPendingMessage({ ...context, deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' }))
    .toMatchObject({ ok: true, didMaterialize: true });
  const content = SessionStoredMessageContentSchema.parse(pending.content);
  const { mode, sourceSession, actionRequestAttributionV1 } = SessionMessageReplyProgressV1Schema.parse(pending.replyProgress);
  const admitted = await settlePendingInputAdmission({ ...context, decision: { kind: 'admit', finalContent: content,
    validation: { reply: { mode, ...(sourceSession ? { sourceSession } : {}), ...(actionRequestAttributionV1 ? { actionRequestAttributionV1 } : {}) } } } });
  expect(admitted, JSON.stringify(admitted)).toMatchObject({ ok: true, result: { status: 'accepted' } });
  const { seq } = await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId } } });
  const turnId = randomUUID();
  const turn = (mutation: Record<string, unknown>) => applySessionTurnMutation({ actorUserId: accountId, authentication,
    mutation: SessionTurnMutationV1Schema.parse({ v: 1, sessionId, turnId, mutationId: randomUUID(), observedAt: Date.now(), ...mutation }) });
  expect(await turn({ action: 'begin', startingInputId: localId, transcriptAnchors: { userMessageSeqs: [seq] } })).toMatchObject({ ok: true });
  expect(await resolveAcceptedPendingDelivery({ ...context, acceptedDelivery: content, acceptedTurn: { kind: 'newTurn', turnId } }))
    .toMatchObject({ ok: true, didResolve: true });
  const answerId = randomUUID();
  expect(await createSessionMessage({ actorUserId: accountId, sessionId, publisherAuthority: context.publisherAuthority, localId: answerId, messageRole: 'agent',
    inputAdmission: 'transcriptOnly', content: { t: 'encrypted', c: encryptSessionPayload({ ctx: { encryptionKey: target.key, encryptionVariant: 'dataKey' },
      payload: { role: 'agent', content: { type: 'text', text: answer } } }) } })).toMatchObject({ ok: true });
  const final = await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId: answerId } } });
  expect(await turn({ action: 'complete', transcriptAnchors: { startUserMessageSeq: seq, userMessageSeqs: [seq], startSeqInclusive: seq,
    endSeqInclusive: final.seq, finalAssistantMessageSeq: final.seq } })).toMatchObject({ ok: true });
}

/** An encrypted guest with Full access whose Agent runs in one Session here, and their other Session beside it. */
async function openGuestWaiting(accessClass: 'full' | 'restricted' = 'full') {
  const fixture = await openHome();
  const guest = await addGuest(fixture, 'e2ee', 'view', accessClass);
  const journey = await openSessionActions(fixture, guest);
  const other = await startSessionHere(fixture, guest, true);
  const device = await openGuestDevice(fixture, guest, journey.createExecutor);
  await device.saveActions({ 'session.message.send': {} });
  await device.sendAnyRequest();
  await device.close();
  const agent = await runAgent(fixture, journey, guest.accountId);
  await agent.ask();
  await agent.begin('the Agent goes on by itself');
  const send = (sessionId: string, localId: string, reply: 'wait' | 'return') =>
    agent.callTool('session.message.send', { sessionId, localId, message: 'What did you find?', reply });
  const replyOf = async (localId: string) => {
    const key = { where: { sessionId_localId: { sessionId: other.sessionId, localId } }, select: { replyDisposition: true } };
    return (await db.sessionMessage.findUnique(key) ?? await db.sessionPendingMessage.findUnique(key))?.replyDisposition;
  };
  const untilAsked = async (localId: string, result: Promise<unknown>) => {
    const answeredEarly = await Promise.race([result, vi.waitFor(async () => { expect(await replyOf(localId)).toBe('observing'); }, { timeout: 20_000 })]);
    expect(answeredEarly).toBeUndefined();
  };
  return { fixture, guest, other, send, replyOf, untilAsked };
}

it("gives an encrypted guest's Agent the reply of their other Session on this computer, once", async () => {
  const { fixture, guest, other, send, replyOf, untilAsked } = await openGuestWaiting();
  const waiting = send(other.sessionId, 'asked-other', 'wait').result;
  await untilAsked('asked-other', waiting);

  // Another Session of the same guest can't settle a question it didn't ask.
  const bystander = await startSessionHere(fixture, guest, false, 12_374);
  const bystanderSocket = await runSession(fixture, { token: guest.credentials.token, sessionId: bystander.sessionId, machineId: fixture.home.machineId });
  expect(await settleReplyAs(bystanderSocket, bystander.sessionId, { requestSessionId: other.sessionId, requestLocalId: 'asked-other', operation: { kind: 'release' } }))
    .toMatchObject({ ok: false, error: 'forbidden' });
  expect(await replyOf('asked-other')).toBe('observing');

  await answerAs(fixture, guest.accountId, other, 'asked-other', 'It was the cable.');
  const replied = await waiting;
  expect(replied, JSON.stringify(replied)).toMatchObject({ ok: true,
    result: { status: 'replied', localId: 'asked-other', outcome: { kind: 'answer', text: 'It was the cable.' } } });
  expect(await replyOf('asked-other')).toBe('inline');

  const repeated = await send(other.sessionId, 'asked-other', 'wait').result;
  expect(repeated, JSON.stringify(repeated)).toMatchObject({ ok: true, result: { status: 'replied', outcome: { kind: 'answer', text: 'It was the cable.' } } });
  expect(await db.sessionMessage.count({ where: { sessionId: other.sessionId, messageRole: 'user' } })).toBe(1);
  expect(await db.sessionPendingMessage.count({ where: { sessionId: other.sessionId, status: 'queued' } })).toBe(0);
}, 180_000);

it("ends the message an encrypted guest's Agent waits for when its person stops the asking turn", async () => {
  const { other, send, untilAsked } = await openGuestWaiting();
  const waiting = send(other.sessionId, 'stopped', 'wait');
  await untilAsked('stopped', waiting.result);
  waiting.stop();
  const stopped = await waiting.result;
  expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: false, errorCode: 'cancelled' });
  expect(await db.sessionPendingMessage.count({ where: { sessionId: other.sessionId, status: 'queued' } })).toBe(0);
}, 180_000);

it("sends nothing when an encrypted guest's Agent asks somebody else's Session, or wants the reply to come back later", async () => {
  const { fixture, other, send } = await openGuestWaiting();
  const somebodyElses = await startSessionHere(fixture, await addGuest(fixture, 'e2ee', 'view', 'full'), true, 12_373);
  const ownersId = await createSession(fixture.home, { accountId: fixture.home.accountId, machineId: fixture.home.machineId, active: true });
  for (const sessionId of [somebodyElses.sessionId, ownersId]) {
    const refused = await send(sessionId, 'refused', 'wait').result;
    expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false });
    expect(await db.sessionPendingMessage.count({ where: { sessionId } })).toBe(0);
  }
  // Nobody on this computer can bring an answer back into the guest's Session later.
  const returned = await send(other.sessionId, 'return-later', 'return').result;
  expect(returned, JSON.stringify(returned)).toMatchObject({ ok: false, errorCode: 'session_reply_source_unavailable' });
  expect(await db.sessionPendingMessage.count({ where: { sessionId: other.sessionId } })).toBe(0);
}, 180_000);

it("keeps the refusal for a guest's Agent whose access is Restricted", async () => {
  const { other, send } = await openGuestWaiting('restricted');
  const refused = await send(other.sessionId, 'restricted', 'wait').result;
  expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'action_disabled' });
  expect(await db.sessionPendingMessage.count({ where: { sessionId: other.sessionId } })).toBe(0);
}, 180_000);

it.each<Begins>(['the Agent goes on by itself', 'somebody types in its terminal'])("acts as the guest, not as the computer's owner, when in the guest's Session %s", async begins => {
  const journey = await openGuestJourney('plain', { 'discussion.post': {}, 'session.message.send': {} });
  const { fixture, guest, unsharedId } = journey;
  const { home } = fixture;
  const settings = (accountId: string) => db.account.findUniqueOrThrow({ where: { id: accountId }, select: { settings: true, settingsVersion: true } });
  const ownersSettings = await settings(home.accountId);
  const agent = await runAgent(fixture, journey, guest.accountId);
  await agent.ask();
  await agent.begin(begins);
  const { act } = agent;
  const read = await act('settings.get', { anchor: 'usage.modelPrices' });
  expect(read, JSON.stringify(read)).toMatchObject({ ok: true });
  const changed = await act('settings.set', { anchor: 'usage.coachPreferences', value: { v: 1, disabledChecks: [], modelSuggestion: 'off' } });
  expect(JSON.stringify(changed)).not.toContain('Ask the Session owner to send this request');
  expect(await settings(home.accountId)).toEqual(ownersSettings);
  expect(await act('widgets.item.list', { surface: { serverId: home.serverId, accountId: home.accountId, owner: { kind: 'home' } } }))
    .toMatchObject({ ok: false, errorCode: 'account_target_mismatch' });
  expect(await act('session.status.get', { sessionId: unsharedId })).toMatchObject({ ok: false, errorCode: 'session_not_found' });
  const ownersDiscussion = await startDiscussion(fixture);
  expect(await act('discussion.post', { discussionId: ownersDiscussion, localId: randomUUID(), content: text('It is done.') })).toMatchObject({ ok: false });
  expect(await db.discussionMessage.count({ where: { discussionId: ownersDiscussion } })).toBe(1);
  expect(await act('session.message.send', { sessionId: unsharedId, localId: 'told', message: 'It is done.', reply: 'none' })).toMatchObject({ ok: false });
  expect(await db.sessionPendingMessage.count({ where: { sessionId: unsharedId } })).toBe(0);
}, 180_000);

it("waits for the original input in a plain guest's other Session on this computer", async () => {
  const actionId = 'session.input.result.get';
  const journey = await openGuestJourney('plain', { [actionId]: {}, 'session.message.send': {} }, 'admin');
  const { fixture, guest, issued, unsharedId } = journey;
  const { home } = fixture;
  const sessionId = await createSession(home, { accountId: guest.accountId, machineId: home.machineId, active: true });
  const agent = await runAgent(fixture, journey, guest.accountId);
  await agent.ask();
  await agent.begin('the Agent goes on by itself');

  const localId = 'first-prompt';
  const sent = await agent.act('session.message.send', { sessionId, localId, message: 'First prompt', reply: 'none' });
  expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
  const waited = await agent.act(actionId, { sessionId, localId, timeoutSeconds: 1 });
  expect(waited, JSON.stringify(waited)).toMatchObject({
    ok: true, result: { ok: true, sessionId, localId, result: { kind: 'pending' } },
  });
  const bindings = issued.flatMap(item => item && 'authorization' in item ? [item.authorization.binding] : []);
  expect(bindings).toContainEqual(expect.objectContaining({ actionId, target: { kind: 'session', sessionId } }));

  const refused = await agent.act(actionId, { sessionId: unsharedId, localId, timeoutSeconds: 1 });
  expect(refused).toMatchObject({ ok: false });
}, 180_000);

it.each<Begins>(['the Agent goes on by itself', 'somebody types in its terminal'])("posts in a Discussion and messages another Session in the owner's own Session when %s", async begins => {
  const fixture = await openHome();
  const { home } = fixture;
  await allowForAgent(home.accountId, { 'discussion.post': {}, 'session.message.send': {} }, { 'discussion.post': ['agent'] });
  const session = await openSessionActions(fixture);
  const otherId = await createSession(home, { accountId: home.accountId, machineId: home.machineId, active: true });
  await runSession(fixture, { token: home.daemonToken, sessionId: otherId, machineId: home.machineId });
  const discussionId = await startDiscussion(fixture, session.sessionId);

  const agent = await runAgent(fixture, session, home.accountId);
  // Text typed in the terminal needs no earlier message from the App.
  if (begins === 'the Agent goes on by itself') await agent.ask();
  await agent.begin(begins);
  const posted = await agent.act('discussion.post', { discussionId, localId: randomUUID(), content: text('It is done.') });
  const sent = await agent.act('session.message.send', { sessionId: otherId, localId: 'told', message: 'It is done.', reply: 'none' });
  expect({ posted, sent }, JSON.stringify({ posted, sent })).toMatchObject({ posted: { ok: true }, sent: { ok: true, result: { status: 'accepted' } } });
  expect(await db.discussionMessage.count({ where: { discussionId } })).toBe(2);
  expect(await db.sessionPendingMessage.count({ where: { sessionId: otherId, localId: 'told' } })
    + await db.sessionMessage.count({ where: { sessionId: otherId, localId: 'told' } })).toBe(1);
}, 180_000);

it('posts the same second opinion when its computer returns before its source Session', async () => {
  const fixture = await openHome();
  const { home, serverId, ownerCredentials } = fixture;
  const actionId = 'discussion.second_opinion.start';
  await allowForAgent(home.accountId, { [actionId]: {} });
  const { machine } = openInstalledMachine(fixture);
  const source = await openSessionActions(fixture, undefined, undefined, false, machine);
  const metadata = createTestMetadata({ machineId: home.machineId, path: home.baseDir, homeDir: home.baseDir, permissionMode: 'yolo' });
  const ownerMetadata = createSessionOwnerMetadataV1({ metadata });
  if (!ownerMetadata.ok) throw new Error('Invalid source Session metadata');
  await db.session.update({ where: { id: source.sessionId }, data: {
    metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
    ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata.ownerMetadata)),
  } });
  const reviewerId = await createSession(home, { accountId: home.accountId, machineId: home.machineId, active: true });
  const answer = await db.sessionMessage.create({ data: { sessionId: source.sessionId, seq: 1, messageRole: 'agent',
    content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Here is my answer.' } } } } });
  const isSessionCallerCurrent = async () => true;
  const previousHostId = source.socket.id;
  const publications: unknown[] = [];
  let started = false;
  const spawnSource = async (request: Readonly<{ type: string; sessionId: string; spawnNonce: string }>) => {
    expect(request).toMatchObject({ type: 'resume-session', sessionId: source.sessionId, spawnNonce: expect.any(String) });
    expect(started).toBe(false);
    started = true;
    const replacement: Promise<Awaited<ReturnType<typeof runSession>>> = runSession(fixture, {
      token: ownerCredentials.token, sessionId: source.sessionId, machineId: home.machineId,
    }, undefined, calls => registerDiscussionAgentPublisher({
      rpcHandlerManager: calls, serverId, serverUrl: home.baseUrl, machineId: home.machineId,
      getServerIdentityId: () => home.serverId, readOwnerAccountCredentials: async () => ownerCredentials,
      isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
        credentials: ownerCredentials, serverId, serverApiUrl: home.baseUrl, machineId: home.machineId, isSessionCallerCurrent,
      }),
      executeSourceAction: (id, input, context) =>
        runWithServerHttpBaseUrl(home.baseUrl, () => source.createExecutor(ownerCredentials).execute(id, input, context)),
      session: { sessionId: source.sessionId, postAgentDiscussionMessage: async publication => {
        const socket = await replacement;
        const result = DiscussionAgentPublisherResponseV1Schema.parse(await socket.timeout(10_000).emitWithAck(
          DISCUSSION_AGENT_POST_EVENT_V1, DiscussionAgentPublisherPublicationV1Schema.parse({ ...publication, v: 1, sessionId: source.sessionId })));
        publications.push(result);
        return result;
      } },
    }));
    const replacementHost = await replacement;
    expect(replacementHost.id).toBeDefined();
    expect(replacementHost.id).not.toBe(previousHostId);
    return { type: 'success', sessionId: source.sessionId };
  };
  const { readOrdinaryRequesterSessionAccountCustodyForHost } =
    await import('@/daemon/sessionEncryption/ordinaryRequesterSessionAccountCustody');
  const daemon = await createS0DeploymentDaemonIngress({ home, isSessionCallerCurrent, operationProtocolCapabilities: computerRuns,
    configureRpc: rpc => {
      rpc.registerHandler(RPC_METHODS.SPAWN_HAPPY_SESSION, spawnSource);
      return [RPC_METHODS.SPAWN_HAPPY_SESSION];
    },
    resolveRequesterSessionBootstrap: async (sessionId, attribution) => {
      const custody = await readOrdinaryRequesterSessionAccountCustodyForHost({
        happyHomeDir: configuration.happyHomeDir, serverId: attribution.serverId, serverHttpBaseUrl: home.baseUrl,
        sessionId, machineId: home.machineId, hostHomeServerIdentityId: home.serverId, sessionCustodianAccountId: home.accountId,
        credentials: ownerCredentials, attribution, isCurrent: isSessionCallerCurrent,
      });
      return custody ? { ...custody, release: async () => {} } : null;
    },
    createExternalActionExecutor: ({ credentials, requester }) =>
      source.createExecutor(credentials, undefined, undefined, undefined, undefined, undefined, requester) });
  fixture.cleanups.push(() => daemon.close());
  fixture.requestRoad.current = daemon.externalActionIngressOwner;
  machine['socket'] = daemon.machineSocket;

  const agent = await runAgent(fixture, source, home.accountId, daemon.machineSocket);
  await agent.ask();
  await agent.begin('the Agent goes on by itself');
  const retry = { creationLocalId: 'second-opinion', quoteLocalId: 'source-answer', questionLocalId: 'reviewer-question' };
  const draft = { source: { kind: 'session', message: { kind: 'session', session: { serverId, sessionId: source.sessionId }, messageId: answer.id } },
    title: 'Second opinion', question: 'Could you check this answer?', publisherSessionId: source.sessionId,
    reviewers: [{ selection: { kind: 'session', session: { serverId, sessionId: reviewerId } } }], retry };
  const previewed = await agent.act(actionId, { ...draft, intent: 'preview' });
  expect(previewed, JSON.stringify(previewed)).toMatchObject({ ok: true, result: { status: 'preview', sourceText: 'Here is my answer.' } });
  const preview = DiscussionSecondOpinionStartResultV1Schema.parse(previewed.ok ? previewed.result : null);
  if (preview.status !== 'preview') throw new Error('Second opinion preview was unavailable');
  const asked = await agent.act(actionId, { ...draft, intent: 'ask', confirmedPreview: preview.preview });
  expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
  const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(asked.ok ? asked.result : null);

  const person: StoredCredentials = { token: home.token, encryption: null, credentialProvenance: 'stored_session' };
  const { installVitestRnShim } = await import('../../../../ui/sources/dev/vitestRnShim');
  installVitestRnShim();
  const { createHomeGovernanceHarness } = await import('../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness');
  const { loadSyncSingletonForTests } = await import('../../../../ui/sources/dev/testkit/harness/syncSingletonLoader');
  const { setRuntimeFetch, resetRuntimeFetch } = await import('../../../../ui/sources/utils/system/runtimeFetch');
  const { captureActiveServerRuntimeTarget, publishActiveServerRuntimeOrigin } =
    await import('../../../../ui/sources/sync/domains/server/serverProfiles');
  const { TokenStorage } = await import('../../../../ui/sources/auth/storage/tokenStorage');
  const homes = createHomeGovernanceHarness();
  const credentials = { token: home.token };
  const appServerId = await homes.addHome({ name: 'App', serverUrl: home.baseUrl, serverIdentityId: home.serverId,
    accountId: home.accountId, accountEncryptionMode: 'plain', currentAccount: true, credentials, persistCredentials: false });
  const nativeFetch = globalThis.fetch;
  setRuntimeFetch((input, init) => new URL(input instanceof Request ? input.url : String(input)).origin === home.baseUrl
    ? nativeFetch(input, init) : homes.request(input, init));
  const tokenStorage = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue(credentials);
  fixture.cleanups.push(async () => { tokenStorage.mockRestore(); resetRuntimeFetch(); await homes.reset(); });
  expect(publishActiveServerRuntimeOrigin({ target: captureActiveServerRuntimeTarget(), leaseId: 'app', runtimeOrigin: home.baseUrl, carrier: 'https' })).toBe(true);
  await loadSyncSingletonForTests();
  const { createDefaultActionExecutor } = await import('../../../../ui/sources/sync/ops/actions/defaultActionExecutor');
  const app = createDefaultActionExecutor();
  const decide = () => app.execute('approval.request.decide', { artifactId, decision: 'approve' },
    { surface: 'ui', authority: 'present_user', serverId: appServerId });
  const { createCliApprovalsArtifactStore } = await import('@/session/actions/approvals/artifactStore');
  const store = createCliApprovalsArtifactStore({ credentials: person, serverId, serverIdentityId: home.serverId, serverHttpBaseUrl: home.baseUrl });
  const readApproval = () => runWithServerHttpBaseUrl(home.baseUrl, () => store.approvalsGet({ artifactId, serverId }));
  const findDiscussion = () => db.discussion.findFirst({ where: { ownerAccountId: home.accountId, creationLocalId: retry.creationLocalId } });

  source.socket.disconnect();
  await db.session.update({ where: { id: source.sessionId }, data: { active: false } });
  await daemon.disconnectMachineTransport();
  const offline = await decide();
  expect(offline, JSON.stringify(offline)).toMatchObject({ ok: false, errorCode: 'target_unavailable',
    details: { reason: 'machine_offline' } });
  expect(await readApproval()).toMatchObject({ status: 'open' });
  expect(await findDiscussion()).toBeNull();

  await daemon.reconnectMachineTransport();
  const posted = await decide();
  const settled = await readApproval();
  const { status, execution } = settled ?? {};
  expect(posted, JSON.stringify({ posted, status, execution })).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
  expect(settled).toMatchObject({ status: 'executed' });
  expect(publications).toEqual([expect.objectContaining({ ok: true,
    value: expect.objectContaining({ firstMessage: expect.objectContaining({ localId: retry.quoteLocalId }) }) })]);
  const discussion = await findDiscussion();
  expect(discussion).toMatchObject({ creationLocalId: retry.creationLocalId });
  expect(await db.discussionMessage.findFirst({ where: { discussionId: discussion?.id, localId: retry.questionLocalId } })).not.toBeNull();
}, 180_000);

/** A Session a person's own device started here: the Home signed its start, and the device sealed its key to this computer. */
async function startSessionHere({ home, serverId, cleanups }: Home, guest: Awaited<ReturnType<typeof addGuest>>, active: boolean, pid = 12_372,
  existing?: Readonly<{ sessionId: string; key: Uint8Array; directory?: string; project?: StartProjectV1 }>) {
  if (!guest.keys || !guest.secret) throw new Error('Missing guest keys');
  const requestId = randomUUID();
  const target = { kind: 'machine' as const, machineId: home.machineId };
  const { tokenEpoch } = await db.account.findUniqueOrThrow({ where: { id: guest.accountId }, select: { tokenEpoch: true } });
  const input = SessionSpawnNewMachineActionInputV2Schema.parse({ creationKey: requestId, directory: { kind: 'path', path: existing?.directory ?? home.baseDir },
    executionTarget: { serverId: home.serverId, machineId: home.machineId }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    configuration: { mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1, selectionSource: 'inherited' },
      permissionIntent: { value: null, updatedAtMs: 1 }, options: {} } });
  const envelope = sealExternalActionRequestV2({ input, sessionSpawnAdmission: projectApiTokenSessionSpawnAdmissionV1(admitSessionSpawnNewTargetedAuthoringInputV2(input)),
    material: { type: 'dataKey', machineKey: nacl.randomBytes(32) }, writePolicy: 'invocation', randomBytes: nacl.randomBytes,
    projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: { serverIdentityId: home.serverId, accountId: guest.accountId,
      authentication: { kind: 'account', tokenEpoch }, actionId: 'session.spawn_new', requestId, target } });
  const minted = await axios.post(
    `${home.baseUrl}${bindExternalActionExecutionAuthorizationHttpPathV1('session.spawn_new')}`, { v: 1, machineId: home.machineId, envelope,
    restrictedSpawnBeforeActionSelection: [] },
    { headers: { Authorization: `Bearer ${guest.credentials.token}` }, validateStatus: () => true });
  expect(minted.status, JSON.stringify(minted.data)).toBe(200);
  const { v, token, binding } = ExternalActionExecutionAuthorizationV1Schema.parse(minted.data);
  expect(binding).toMatchObject({ accountId: guest.accountId, custodianAccountId: home.accountId, restrictedTarget: true });
  const key = existing?.key ?? randomBytes(32);
  const sessionId = existing?.sessionId ?? await createSession(home, { accountId: guest.accountId, machineId: home.machineId, active, recipientPublicKey: guest.keys.publicKey,
    ownerSecret: guest.secret, key });
  await db.session.update({ where: { id: sessionId }, data: { ...readRestrictedSpawnSessionIdentityV1(binding), runtimeMachineTarget: {
    homeId: home.serverId, accountId: guest.accountId, sessionId, machineId: home.machineId, installationId: home.installationId } } });
  // The Home has confirmed this computer's registration.
  await ensureLocalMachineId({ accountId: home.accountId, initialMachineId: home.machineId });
  await updateMachineRegistration(current => ({ ...current, confirmedByServer: true }));
  const installation = readInstallationIdentityIfExistsSync()!;
  const machineEnvelope = await sealAdmittedMachineInstallationDataKeyEnvelopeV1({ dataKey: key, scope: { purpose: 'session', sessionId }, randomBytes: nacl.randomBytes,
    installation: { homeId: home.serverId, accountId: home.accountId, machineId: home.machineId, installationId: home.installationId,
      installationXWingPk: await readInstallationXWingPublicKey(installation) } });
  await db.accessKey.updateMany({ where: { sessionId }, data: { machineEnvelope: machineEnvelope! } });
  if (existing?.project) {
    const grant = await sealMachineSessionSecretGrantV1({
      issuer: { homeId: home.serverId, accountId: guest.accountId }, sessionCipher: createSessionDataKeyCipher(key),
      subject: { v: 1, kind: 'session', sessionId, machineId: home.machineId, installationId: home.installationId, credential: { kind: 'startProject' } },
      installationXWingPublicKey: decodeBase64(await readInstallationXWingPublicKey(installation), 'base64url'),
      content: { kind: 'startProject', project: existing.project }, randomBytes,
    });
    const published = await axios.post(`${home.baseUrl}/v1/sessions/${sessionId}/machine-secret-grants`, {
      operation: 'set', sessionId, machineId: home.machineId, installationId: home.installationId, grants: [grant],
    }, { headers: { Authorization: `Bearer ${guest.credentials.token}`, [RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER]: token },
      validateStatus: () => true });
    expect(published.status).toBe(200);
    expect(published.data).toMatchObject({ ok: true });
  }
  const keepRunner = (pid: number) => writeSessionMarker({ trackingKey: legacyPidSessionTrackingKey(pid), pid, processStartTimeMs: 1, happySessionId: sessionId,
    respawn: { version: 1, directory: existing?.directory ?? home.baseDir }, scopedSessionRequester: { homeServerIdentityId: home.serverId, start: { v, token, binding },
      attribution: { serverId: home.serverId, accountId: guest.accountId, machineId: home.machineId, installationId: home.installationId },
      sessionKeyDigest: digestScopedSessionKey(sessionId, key), ...(existing?.project ? { startValues: { project: true } } : {}) } });
  await keepRunner(pid);
  if (active && !existing) await runSession({ home, serverId, cleanups } as Home, { token: guest.credentials.token, sessionId, machineId: home.machineId, key });
  return { sessionId, key, keepRunner };
}

it('opens the kept key of a stopped encrypted Session after its owner receives Full access', async () => {
  const fixture = await openHome();
  const { home, serverId, ownerCredentials } = fixture;
  const guest = await addGuest(fixture, 'e2ee');
  const stoppedPid = 12_372;
  const { sessionId, key } = await startSessionHere(fixture, guest, false, stoppedPid);
  const { removeSessionMarker } = await import('../sessionRegistry');
  await removeSessionMarker(legacyPidSessionTrackingKey(stoppedPid));
  expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
    actorAccountId: home.accountId, machineId: home.machineId, principal: { kind: 'account', accountId: guest.accountId },
    level: 'view', accessClass: 'full',
  }))).toMatchObject({ kind: 'saved' });
  const { openOwnSessionHere } = await import('../spawn/resolveRestrictedDaemonSessionAttach');
  const read = (accountId: string) => openOwnSessionHere({ sessionId, person: { homeServerIdentityId: home.serverId,
    attribution: { serverId, accountId, machineId: home.machineId, installationId: home.installationId } },
    home: { token: ownerCredentials.token, serverId, serverHttpBaseUrl: home.baseUrl },
  });
  const opened = await read(guest.accountId);
  expect(opened?.material).toMatchObject({ mode: 'e2ee', dataEncryptionKey: new Uint8Array(key) });
  if (opened?.material.mode === 'e2ee') opened.material.dataEncryptionKey.fill(0);
  expect(await read(home.accountId)).toBeUndefined();

  const identity = readInstallationIdentityIfExistsSync()!;
  const differentEnvelope = await sealAdmittedMachineInstallationDataKeyEnvelopeV1({
    dataKey: randomBytes(32), scope: { purpose: 'session', sessionId }, randomBytes: nacl.randomBytes,
    installation: { homeId: home.serverId, accountId: home.accountId, machineId: home.machineId, installationId: home.installationId,
      installationXWingPk: await readInstallationXWingPublicKey(identity) },
  });
  await db.accessKey.updateMany({ where: { sessionId }, data: { machineEnvelope: differentEnvelope! } });
  expect(await read(guest.accountId)).toBeUndefined();
}, 180_000);

it.each(['running', 'stopped by itself', 'stopped by its person'] as const)("lets an encrypted guest's Agent message their other Session on this computer (%s), and nobody else's", async state => {
  const journey = await openGuestJourney('e2ee');
  const { fixture, guest, ownId, unsharedId, createExecutor } = journey;
  const other = await startSessionHere(fixture, guest, state === 'running');
  // Another guest's Session, which this computer holds just as well.
  const somebodyElses = await startSessionHere(fixture, await addGuest(fixture, 'e2ee'), state === 'running', 12_373);
  if (state === 'stopped by its person') await keepScopedSessionStoppedByPerson(other.sessionId);
  const device = await openGuestDevice(fixture, guest, createExecutor);
  await device.saveActions({ 'session.message.send': {} });
  await device.sendAnyRequest();
  await device.close();
  const agent = await runAgent(fixture, journey, guest.accountId);
  await agent.ask();
  await agent.begin('the Agent goes on by itself');
  const send = (sessionId: string, localId: string) => agent.act('session.message.send', { sessionId, localId, message: 'It is done.', reply: 'none' });

  const sent = await send(other.sessionId, 'told');
  // A message nobody reads yet is never "accepted": it waits, and the Agent reads why.
  expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: state === 'stopped by its person'
    ? { status: 'held', localId: 'told', failureCause: { errorCode: 'held_by_person' } } : { status: 'accepted' } });
  // The Home asks this computer for the start only when the person left the Session to end by itself.
  const startedFor: Array<string | undefined> = [];
  const start = () => reopenWaitingScopedSessions({ token: fixture.ownerCredentials.token, serverId: fixture.serverId, machineId: fixture.home.machineId,
    serverHttpBaseUrl: fixture.home.baseUrl, spawnSession: async options => {
      startedFor.push(options.scopedSessionReopen?.waitingMessageId); return { type: 'success', sessionId: other.sessionId }; } });
  await start();
  expect(startedFor).toEqual(state === 'stopped by itself' ? ['told'] : []);
  const waiting = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: other.sessionId, localId: 'told' } } });
  // The Home holds it sealed under that Session's own key.
  expect(JSON.stringify(waiting.content)).not.toContain('It is done.');
  const { c: ciphertextBase64 } = waiting.content as { c: string };
  expect(JSON.stringify(decryptSessionPayload({ ctx: { encryptionKey: other.key, encryptionVariant: 'dataKey' }, ciphertextBase64 }))).toContain('It is done.');

  if (state === 'stopped by its person') {
    // Their own message starts it, and with its new runner the mark is gone.
    await db.session.update({ where: { id: other.sessionId }, data: { active: false } });
    const own = await axios.post(`${fixture.home.baseUrl}/v2/sessions/${other.sessionId}/pending`, { localId: 'own', ciphertext: ciphertextBase64,
      messageRole: 'user', requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true },
    { headers: { Authorization: `Bearer ${guest.credentials.token}` }, validateStatus: () => true });
    expect(own.status, JSON.stringify(own.data)).toBe(200);
    await start();
    expect(startedFor).toEqual(['own']);
    await other.keepRunner(12_374);
    expect((await readKeptScopedSession(other.sessionId))?.personStoppedAt).toBeUndefined();
  }

  for (const sessionId of [unsharedId, somebodyElses.sessionId, ownId]) {
    const refused = await send(sessionId, 'refused');
    expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false });
    expect(await db.sessionPendingMessage.count({ where: { sessionId } })).toBe(0);
  }
}, 180_000);

it.each(['stopped by itself', 'stopped by its person', 'muted by its person', 'muted through Home'] as const)(
  "starts an encrypted guest's following Session here when its source reports (%s)", async state => {
  vi.stubEnv('HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED', 'true');
  const fixture = await openHome();
  const { home, serverId, ownerCredentials } = fixture;
  const guest = await addGuest(fixture, 'e2ee');
  const source = await startSessionHere(fixture, guest, false);
  const receiver = await startSessionHere(fixture, guest, false, 12_373);
  const muted = state === 'muted by its person' || state === 'muted through Home';
  if (state === 'stopped by its person') await keepScopedSessionStoppedByPerson(receiver.sessionId);
  const call = async (method: string, path: string, data?: unknown) => {
    const answer = await axios.request({ method, url: `${home.baseUrl}${path}`, data, validateStatus: () => true,
      headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${guest.credentials.token}` } });
    expect(answer.status, `${method} ${path} ${JSON.stringify(answer.data)}`).toBe(200);
    return answer.data;
  };
  await call('PUT', `/v2/sessions/${receiver.sessionId}/follows/sessions/${source.sessionId}`, { policy: { preset: 'everything' } });
  const { prepareSessionFollowGuestSourceKeyV1 } = await import('@happier-dev/protocol/sessions/follow/sessionFollowSourceKeyPreparationV1');
  expect(await prepareSessionFollowGuestSourceKeyV1({ sourceSessionId: source.sessionId, destinationSessionId: receiver.sessionId,
    relation: 'follower', requesterAccountId: guest.accountId, homeId: home.serverId, sourceDataKey: source.key, randomBytes,
    createSessionCipher: createSessionDataKeyCipher, openDestinationDataKey: async () => new Uint8Array(receiver.key),
    request: request => call(request.method, request.path, request.method === 'PUT' ? request.body : undefined),
  })).toEqual({ kind: 'prepared' });
  if (muted) await call('PUT', `/v2/sessions/${receiver.sessionId}/delivery-mutes`,
    { scope: { kind: 'sender_session', sessionId: source.sessionId } });
  const publishReport = async (seq: number) => {
    const row = await inTx(async tx => {
      const row = await tx.sessionMessage.create({ data: { sessionId: source.sessionId, localId: randomUUID(), seq, messageRole: 'agent', content: { t: 'encrypted',
        c: encryptSessionPayload({ ctx: { encryptionKey: source.key, encryptionVariant: 'dataKey' }, payload: { role: 'agent', content: { type: 'text', text: 'Done.' } } }) } } });
      await tx.session.update({ where: { id: source.sessionId }, data: { seq: row.seq } });
      return row;
    });
    return { sourceSessionId: source.sessionId, sourceMessage: { localId: row.localId!, seq: row.seq } };
  };

  const computer = await connectComputer(fixture, { token: home.daemonToken, machineId: home.machineId, accountId: home.accountId,
    installationId: home.installationId, installation: home.keys });
  await publishMachineOperationProtocolCapabilitiesOnSocket({ socket: computer, machineId: home.machineId, capabilities: computerRuns });
  const { createScopedSessionFollowTransport } = await import('../agentRuntime/createScopedSessionFollowTransport');
  const { buildTrustedHostSessionInputAdmissionV1 } = await import('@happier-dev/protocol/sessions/messages/sessionInputAdmission');
  const { deriveSessionFollowInputLocalIdV1 } = await import('@happier-dev/protocol/sessions/follow/sessionFollowInputV1');
  const open = createScopedSessionFollowTransport({ accountId: guest.accountId, signal: new AbortController().signal,
    home: { token: ownerCredentials.token, serverId, serverHttpBaseUrl: home.baseUrl },
    machineAdmissionTransport: (request, options) => enqueueSessionPendingByMachineOnSocket({ socket: computer, machineId: home.machineId,
      readInstallation: readInstallationIdentityIfExistsSync, request, ...(options ? { options } : {}) }) });
  const transport = await open(receiver.sessionId);
  if (!transport) throw new Error('Expected the signed Session transport');
  const original = await publishReport(1);
  const localIdFor = (report: Awaited<ReturnType<typeof publishReport>>) =>
    deriveSessionFollowInputLocalIdV1({ destinationSessionId: receiver.sessionId, original: report });
  const inputId = localIdFor(original);
  const admission = buildTrustedHostSessionInputAdmissionV1('agent');
  const { sendSessionMessage } = await import('../../session/services/sendSessionMessage');
  const send = (report: typeof original) => {
    const input = {
      credentials: { token: ownerCredentials.token, encryption: null },
      idOrPrefix: receiver.sessionId, wait: false, localId: localIdFor(report), timeoutMs: 10_000, message: 'Followed source changed.',
      inputAdmission: { ...admission, request: { ...admission.request, followDeliveryV1: { v: 1, delivery: 'wake', original: report, event: { kind: 'update_posted' } } } },
      followRelations: [{ relation: 'follower' }], informationDelivery: 'session_follow', executionAuthority: 'account_automation',
      unattendedStart: true, resumeInactiveSession: true,
    } satisfies Parameters<typeof sendSessionMessage>[0];
    if (state !== 'muted through Home') return transport.send(input);
    if (!guest.secret) throw new Error('Expected the guest device’s own key');
    const credentials: StoredCredentials = { ...guest.credentials, encryption: { type: 'legacy', secret: guest.secret } };
    return runWithServerHttpBaseUrl(home.baseUrl, () => sendSessionMessage({ ...input, credentials, resumeInactiveSession: false }));
  };
  const sent = await send(original);
  if (muted) expect(sent).toMatchObject({
    ok: true, suppressed: true, receiverDelivery: { disposition: 'drop', reason: 'muted' },
    admissionResult: { status: 'rejected', code: 'session_input_muted' },
  });
  expect(await db.sessionPendingMessage.count({ where: { sessionId: receiver.sessionId, localId: inputId, status: 'queued' } }), JSON.stringify(sent))
    .toBe(muted ? 0 : 1);
  // The Home asks this computer to start it, unless its person stopped or muted it.
  const startedFor: Array<string | undefined> = [];
  await reopenWaitingScopedSessions({ token: ownerCredentials.token, serverId, machineId: home.machineId, serverHttpBaseUrl: home.baseUrl,
    spawnSession: async options => {
      startedFor.push(options.scopedSessionReopen?.waitingMessageId); return { type: 'success', sessionId: receiver.sessionId }; } });
  expect(startedFor).toEqual(state === 'stopped by itself' ? [inputId] : []);
  if (muted) {
    await call('DELETE', `/v2/sessions/${receiver.sessionId}/delivery-mutes`,
      { scope: { kind: 'sender_session', sessionId: source.sessionId } });
    const next = await publishReport(2);
    expect(await send(next)).toMatchObject({ ok: true });
    expect(await send(next)).toMatchObject({ ok: true });
    expect(await db.sessionPendingMessage.findMany({ where: { sessionId: receiver.sessionId }, orderBy: { position: 'asc' },
      select: { localId: true, status: true } })).toEqual([
      { localId: inputId, status: 'discarded' }, { localId: localIdFor(next), status: 'queued' },
    ]);
  }
}, 180_000);

it.each(['Home', 'Machine'] as const)('settles a muted Workflow Run report through %s', async ingress => {
  vi.stubEnv('HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED', 'true');
  const fixture = await openHome();
  const { home, ownerCredentials } = fixture;
  const sessionId = await createSession(home, { accountId: home.accountId, machineId: home.machineId, active: true });
  await db.session.update({ where: { id: sessionId }, data: { runtimeMachineTarget: {
    homeId: home.serverId, accountId: home.accountId, sessionId, machineId: home.machineId, installationId: home.installationId,
  } } });
  const automation = await db.automation.create({ data: {
    accountId: home.accountId, name: 'Report source', enabled: false, targetType: 'new_session', templateCiphertext: '{}',
  } });
  const run = await db.automationRun.create({ data: {
    accountId: home.accountId, automationId: automation.id, originKind: 'automation', scheduledAt: new Date(), dueAt: new Date(),
    causeKind: 'manual', causeOccurredAt: new Date(), automationScopeCaptured: true,
    workflowAcceptedSnapshotEnvelope: '{}', state: 'running', workflowCustodyState: 'pending', revision: 3,
  } });
  const source = { kind: 'workflow_run' as const, runId: run.id };
  const receiver = { kind: 'session' as const, sessionId };
  const { resolveSessionFollowActionRequest } = await import('@happier-dev/protocol/sessions/follow/actionTransport');
  const { SESSION_FOLLOW_SOURCES_HTTP_PATHS_V1 } = await import('@happier-dev/protocol/sessions/follow/sessionFollowSourcesApi');
  const { SessionFollowRunOccurrenceRoutesResponseV1Schema } = await import('@happier-dev/protocol/sessions/follow/sessionFollowTransportV1');
  const { SessionFollowRelationWitnessesV1Schema } = await import('@happier-dev/protocol/sessions/follow/sessionFollowSourceOccurrenceV1');
  const { deriveSessionFollowInputLocalIdV1 } = await import('@happier-dev/protocol/sessions/follow/sessionFollowInputV1');
  const { buildTrustedHostSessionInputAdmissionV1 } = await import('@happier-dev/protocol/sessions/messages/sessionInputAdmission');
  const { sendSessionMessage } = await import('../../session/services/sendSessionMessage');
  const call = async (method: string, path: string, data?: unknown) => {
    const answer = await axios.request({ method, url: `${home.baseUrl}${path}`, data, validateStatus: () => true,
      headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${ownerCredentials.token}` } });
    expect(answer.status, JSON.stringify(answer.data)).toBe(200);
    return answer.data;
  };
  const policy = { preset: 'important' as const };
  await call('PUT', resolveSessionFollowActionRequest('follow.set', { receiver, source, policy }).path, { policy });
  const mutePath = `/v2/sessions/${sessionId}/delivery-mutes`;
  const mute = { scope: { kind: 'source', source } };
  await call('PUT', mutePath, mute);
  const routes = async () => {
    const read = SessionFollowRunOccurrenceRoutesResponseV1Schema.parse(await call('POST',
      SESSION_FOLLOW_SOURCES_HTTP_PATHS_V1.runOccurrenceRoutes, { v: 1, source }));
    if (!read.ok || 'output' in read.original) throw new Error('Expected the Home Run occurrence');
    const route = read.routes.find(row => row.destinationSessionId === sessionId);
    if (!route || !('expectedRevision' in route)) throw new Error(`Expected the Home-authorized Workflow Run route: ${JSON.stringify(read)}`);
    return { original: read.original, event: read.event, relation: { relation: route.relation, attachedAt: route.attachedAt,
      source, expectedRevision: route.expectedRevision } };
  };
  const computer = ingress === 'Machine' ? await connectComputer(fixture, {
    token: home.daemonToken, machineId: home.machineId, accountId: home.accountId,
    installationId: home.installationId, installation: home.keys,
  }) : null;
  if (computer) await publishMachineOperationProtocolCapabilitiesOnSocket({ socket: computer, machineId: home.machineId, capabilities: computerRuns });
  const localIdFor = (report: Awaited<ReturnType<typeof routes>>) =>
    deriveSessionFollowInputLocalIdV1({ destinationSessionId: sessionId, original: report.original });
  const send = (report: Awaited<ReturnType<typeof routes>>) => {
    const localId = localIdFor(report);
    // Retaining the manual Run requester's attribution uses authenticated Machine admission.
    const admission = buildTrustedHostSessionInputAdmissionV1('agent', computer ? {
      requestRef: localId, requester: { serverId: home.serverId, accountId: run.accountId },
      persona: { serverId: home.serverId, sessionId }, origin: null,
    } : undefined);
    return runWithServerHttpBaseUrl(home.baseUrl, () => sendSessionMessage({
      credentials: ownerCredentials, idOrPrefix: sessionId, wait: false, localId, timeoutMs: 10_000,
      message: 'Followed Run changed.', informationDelivery: 'session_follow', executionAuthority: 'account_automation',
      inputAdmission: { ...admission, request: { ...admission.request, followDeliveryV1: {
        v: 1, delivery: 'next_turn', original: report.original, event: report.event,
      } } },
      followRelations: SessionFollowRelationWitnessesV1Schema.parse([report.relation]), resumeInactiveSession: false,
      ...(computer ? { targetMachineId: home.machineId,
        machineAdmissionTransport: (request, options) => enqueueSessionPendingByMachineOnSocket({
          socket: computer, machineId: home.machineId, readInstallation: readInstallationIdentityIfExistsSync, request,
          ...(options ? { options } : {}),
        }) } : {}),
    }));
  };
  await db.automationRun.update({ where: { id: run.id }, data: { state: 'succeeded', revision: 4 } });
  const first = await routes();
  const suppressed = await send(first);
  expect(suppressed, JSON.stringify(suppressed)).toMatchObject({
    ok: true, suppressed: true, receiverDelivery: { disposition: 'drop', reason: 'muted' },
    admissionResult: { status: 'rejected', code: 'session_input_muted' },
  });
  await call('DELETE', mutePath, mute);
  await db.automationRun.update({ where: { id: run.id }, data: { revision: 5 } });
  const next = await routes();
  expect(await send(next)).toMatchObject({ ok: true });
  expect(await send(next)).toMatchObject({ ok: true });
  expect(await db.sessionPendingMessage.findMany({ where: { sessionId }, orderBy: { position: 'asc' },
    select: { localId: true, status: true } })).toEqual([
    { localId: localIdFor(first), status: 'discarded' }, { localId: localIdFor(next), status: 'queued' },
  ]);
}, 180_000);

it("opens a kept encrypted transcript for the Full guest's Agent", async () => {
  const { fixture, guest, unsharedId, run } = await openGuestJourney('e2ee', undefined, 'admin');
  const { sessionId } = await startSessionHere(fixture, guest, true);
  for (const actionId of ['session.transcript.get', 'session.events.get', 'session.history.get', 'session.messages.recent.get'] as const) {
    const read = await run(actionId, { sessionId });
    expect(read, `${actionId} ${read.ok ? 'ok' : read.errorCode}`).toMatchObject({ ok: true });
    expect(await run(actionId, { sessionId: unsharedId }), actionId).toMatchObject({ ok: false, errorCode: 'session_not_found' });
  }
}, 180_000);

it.each(['plain', 'e2ee'] as const)("handles a %s guest Agent's requests to a Session on another computer", async encryptionMode => {
  const journey = await openGuestJourney(encryptionMode, encryptionMode === 'plain' ? { 'session.message.send': {} } : undefined);
  const { fixture, guest, ownId, createExecutor, sessionId, unsharedId } = journey;
  const { home, serverId } = fixture;
  const device = guest.keys ? await openGuestDevice(fixture, guest, createExecutor) : undefined;
  const actions = ['session.message.send', 'session.wait.idle', 'session.transcript.get'] as const;
  if (device) {
    await device.saveActions({}, Object.fromEntries(actions.map(id => [id, ['agent']])));
    await device.sendAnyRequest();
    await device.close();
  }
  const targetId = guest.keys ? await createSession(home, { ...guest, recipientPublicKey: guest.keys.publicKey,
    ownerSecret: guest.secret ?? undefined, active: true }) : ownId;
  const agent = await runAgent(fixture, journey, guest.accountId);
  await agent.ask();
  await agent.begin('the Agent goes on by itself');
  const inputs = [{ localId: 'far', message: 'It is done.', reply: device ? 'wait' : 'none', timeoutSeconds: 1 }, { timeoutSeconds: 1 }, {}];
  for (const [index, actionId] of actions.entries()) {
    const result = await agent.act(actionId, { ...inputs[index], sessionId: targetId });
    if (!device) {
      expect(result, actionId).toMatchObject(actionId === 'session.message.send'
        ? { ok: false, error: expect.stringContaining('Send it from your App') } : { ok: true });
      continue;
    }
    expect.soft(result, `${actionId}: ${JSON.stringify(result)}`).toMatchObject({ ok: true, result: { kind: 'approval_request_created', actionId } });
    if (!result.ok || !ActionApprovalRequestCreatedResultSchema.safeParse(result.result).success) continue;
    const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(result.ok ? result.result : null);
    const request = StoredApprovalRequestSchema.parse(await runWithServerHttpBaseUrl(home.baseUrl, () => createCliApprovalsArtifactStore({
      credentials: device.credentials, serverId, serverIdentityId: home.serverId, serverHttpBaseUrl: home.baseUrl,
    }).approvalsGet({ artifactId, serverId })));
    expect(request).toMatchObject({ status: 'open', deciderRequirement: 'person', approval: { flow: 'deferred' },
      actionArgs: { sessionId: targetId }, executionOriginV1: { caller: { kind: 'session', sessionId }, target: { kind: 'session', sessionId: targetId } } });
    expect(resolveApprovalExecutor(request)).toMatchObject({ kind: 'app' });
    expect(await agent.act('approval.request.decide', { artifactId, decision: 'approve' })).toMatchObject({ ok: false });
    expect(await agent.act(actionId, { ...inputs[index], sessionId: unsharedId })).toMatchObject({ ok: false });
  }
  expect(await db.sessionPendingMessage.count({ where: { sessionId: targetId } })).toBe(0);
}, 180_000);

it("cancels, stops and archives a guest's own Session, and nothing of the owner's", async () => {
  const journey = await openGuestJourney('plain', { 'session.stop': {}, 'session.archive': {} });
  const { fixture, guest, ownId, unsharedId, received, unsharedReceived, run } = journey;
  const stops = await runGuestComputer(fixture, guest);

  expect(await run('session.turn.cancel', { sessionId: ownId })).toMatchObject({ ok: true, result: { requested: true } });
  expect(received).toEqual(['abort']);
  const stopped = await run('session.stop', { sessionId: ownId });
  expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true, result: { sessionId: ownId, stopped: true } });
  // The other computer still judges this as an Agent's call, never as the person's press.
  expect(stops).toEqual([{ sessionId: ownId, authority: 'account_automation' }]);
  expect(await run('session.archive', { sessionId: ownId })).toMatchObject({ ok: true });
  expect((await readRow(ownId)).archivedAt).not.toBeNull();

  const before = await readRow(unsharedId);
  expect(await run('session.turn.cancel', { sessionId: unsharedId })).toMatchObject({ ok: false, errorCode: 'session_not_found' });
  expect(await run('session.stop', { sessionId: unsharedId })).toMatchObject({ result: { ok: false, code: 'session_not_found' } });
  expect(await run('session.archive', { sessionId: unsharedId })).toMatchObject({ ok: false });
  expect(await readRow(unsharedId)).toEqual(before);
  expect(unsharedReceived).toEqual([]);
  expect(fixture.signatures).toEqual([]);
}, 180_000);

it('asks the guest before archiving and runs once after their answer', async () => {
  const { fixture, guest, ownId, run, createExecutor } = await openGuestJourney('plain', { 'session.archive': { approvalRequiredSurfaces: ['agent'] } });
  const { home, serverId, features } = fixture;
  // The owner's daemon is online: the answer goes back to the computer where the Agent asked.
  const daemon = await createS0DeploymentDaemonIngress({ home, isSessionCallerCurrent: async () => true,
    createExternalActionExecutor: ({ credentials, requester }) =>
      createExecutor(credentials, undefined, undefined, undefined, undefined, undefined, requester) });
  fixture.cleanups.push(() => daemon.close());
  await db.session.update({ where: { id: ownId }, data: { active: false } });
  const asked = await run('session.archive', { sessionId: ownId });
  expect(asked).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
  const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(asked.ok ? asked.result : null);
  // The Agent doesn't answer its own Ask.
  expect(await run('approval.request.decide', { artifactId, decision: 'approve' })).toMatchObject({ ok: false });
  expect((await readRow(ownId)).archivedAt).toBeNull();

  const decide = () => runWithServerHttpBaseUrl(home.baseUrl, () => createCliActionExecutorFromCredentials({ credentials: guest.credentials, serverId,
    serverApiUrl: home.baseUrl, serverIdentityId: home.serverId, readCredentials: async () => guest.credentials, resolveServerFeaturesSnapshot: () => features,
  }).execute('approval.request.decide', { artifactId, decision: 'approve' }, { surface: 'cli', authority: 'present_user', serverId,
    runtimeAccountId: guest.accountId, actionCaller: { kind: 'host' } }));
  const decided = await decide();
  expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
  expect((await readRow(ownId)).archivedAt).not.toBeNull();
  await db.session.update({ where: { id: ownId }, data: { archivedAt: null } });
  await decide();
  expect((await readRow(ownId)).archivedAt).toBeNull();
}, 180_000);

it.each(['plain', 'e2ee'] as const)("returns the %s guest's answer to the Agent that asked before archiving", async mode => {
  const policy = { 'session.archive': { approvalRequiredSurfaces: ['agent'] as const } };
  const key = randomBytes(32);
  const journey = await openGuestJourney(mode, mode === 'plain' ? policy : undefined, 'admin', { key });
  const { fixture, guest, sessionId, ownId, unsharedId, createExecutor, socket, bootstrap } = journey;
  const { home, serverId, features } = fixture;
  // The asking computer is reachable, and the guest answers from a separate CLI.
  const device = mode === 'e2ee' ? await openGuestDevice(fixture, guest, createExecutor, bootstrap) : null;
  const daemon = device ?? await createS0DeploymentDaemonIngress({ home, isSessionCallerCurrent: async () => true,
    createExternalActionExecutor: ({ credentials, requester }) =>
      createExecutor(credentials, undefined, undefined, undefined, undefined, undefined, requester) });
  if (!device) fixture.cleanups.push(() => daemon.close());
  if (device) {
    await device.saveActions(policy);
    await device.sendAnyRequest();
  }
  const credentials = { ...(device?.credentials ?? guest.credentials), credentialProvenance: 'stored_session' as const };
  const guestCli = createCliActionExecutorFromCredentials({ credentials, serverId,
    serverApiUrl: home.baseUrl, serverIdentityId: home.serverId, readCredentials: async () => credentials,
    resolveServerFeaturesSnapshot: () => features });
  const agent = await runAgent(fixture, journey, guest.accountId, daemon.machineSocket);
  await agent.ask();
  await agent.begin('the Agent goes on by itself');
  expect(await agent.act('session.status.get', { sessionId: unsharedId })).toMatchObject({ ok: false });
  const asked = await agent.act('session.archive', { sessionId: ownId });
  expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
  const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(asked.ok ? asked.result : null);
  const readRequest = () => runWithServerHttpBaseUrl(home.baseUrl, () => createCliApprovalsArtifactStore({
    credentials, serverId, serverIdentityId: home.serverId, serverHttpBaseUrl: home.baseUrl,
  }).approvalsGet({ artifactId, serverId }));
  const request = StoredApprovalRequestSchema.parse(await readRequest());
  expect(request).toMatchObject({ status: 'open', approval: { flow: 'deferred' },
    executionOriginV1: { accountId: guest.accountId, caller: { kind: 'session', sessionId },
      requesterSessionMachineId: home.machineId } });
  if (mode === 'plain') expect(request.executionOriginV1.externalActionExecutionAuthorization).toBeUndefined();
  expect(await agent.act('approval.request.decide', { artifactId, decision: 'approve' })).toMatchObject({ ok: false });
  expect(await readRequest()).toMatchObject({ status: 'open' });
  expect((await readRow(ownId)).archivedAt).toBeNull();

  const decide = () => runWithServerHttpBaseUrl(home.baseUrl, () => guestCli.execute('approval.request.decide', { artifactId, decision: 'reject' }, { surface: 'cli', authority: 'present_user', serverId,
    runtimeAccountId: guest.accountId, actionCaller: { kind: 'host' } }));
  const decided = await decide();
  const localId = `approval-result:${artifactId}`;
  expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'rejected',
    delivery: { status: 'accepted', localId } } });
  expect(await readRequest()).toMatchObject({ status: 'rejected', delivery: { status: 'accepted', localId } });
  await decide();
  expect(await db.sessionPendingMessage.count({ where: { localId } })).toBe(1);
  const answer = await runWithServerHttpBaseUrl(home.baseUrl, () => materializeNextPendingQueueV2Message({
    socket, sessionId, token: bootstrap?.credentials.token ?? guest.credentials.token,
    deliveryStateOptIn: true, deliveryTiming: 'after_foreground_ready', foregroundState: 'ready',
  }));
  expect(answer).toMatchObject({ didMaterialize: true, localId,
    message: { content: { t: mode === 'plain' ? 'plain' : 'encrypted' } } });
  const content = answer.message?.content;
  const opened = content?.t === 'encrypted'
    ? decryptSessionPayload({ ctx: { encryptionKey: key, encryptionVariant: 'dataKey' }, ciphertextBase64: content.c })
    : content;
  expect(JSON.stringify(opened)).toContain(artifactId);
  expect(JSON.stringify(opened)).toContain('rejected');
  expect((await readRow(ownId)).archivedAt).toBeNull();
}, 180_000);

it("requires the asking Session's owner-bound key to deliver a guest's decision", async () => {
  const key = randomBytes(32);
  const journey = await openGuestJourney('e2ee', undefined, 'admin', { key });
  const { fixture, guest, sessionId, createExecutor, bootstrap } = journey;
  const { home, serverId, features } = fixture;
  if (!guest.keys || !guest.secret) throw new Error('Missing guest keys');
  const secret = guest.secret;
  const device = await openGuestDevice(fixture, guest, createExecutor, bootstrap);
  await device.saveActions({}, { 'session.message.send': ['agent'] });
  await device.sendAnyRequest();
  const targetId = await createSession(home, { ...guest, recipientPublicKey: guest.keys.publicKey, ownerSecret: secret, active: true });
  const agent = await runAgent(fixture, journey, guest.accountId, device.machineSocket);
  await agent.ask();
  await agent.begin('ask a different Session');
  const asked = await agent.act('session.message.send', { sessionId: targetId, localId: 'cross-session', message: 'Continue', reply: 'wait', timeoutSeconds: 1 });
  const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(asked.ok ? asked.result : asked);
  const localId = `approval-result:${artifactId}`;
  const nameKey = (namedKey: Uint8Array) => db.session.update({ where: { id: sessionId }, data: {
    ownerMetadata: JSON.stringify(sealSessionOwnerMetadataEnvelopeV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      material: { type: 'legacy', secret }, randomBytes: nacl.randomBytes,
      ownerMetadata: { v: 1, sessionId, sessionKeyDigest: digestScopedSessionKey(sessionId, namedKey),
        workspace: { machineId: home.machineId, path: home.baseDir } },
    })),
  } });
  const credentials = { ...device.credentials, credentialProvenance: 'stored_session' as const };
  const cli = createCliActionExecutorFromCredentials({ credentials, serverId, serverApiUrl: home.baseUrl,
    serverIdentityId: home.serverId, readCredentials: async () => credentials, resolveServerFeaturesSnapshot: () => features });
  const decide = () => runWithServerHttpBaseUrl(home.baseUrl, () => cli.execute('approval.request.decide',
    { artifactId, decision: 'reject' }, { surface: 'cli', authority: 'present_user', serverId,
      runtimeAccountId: guest.accountId, actionCaller: { kind: 'host' } }));
  await nameKey(randomBytes(32));
  const rejected = await decide();
  expect(rejected, JSON.stringify(rejected)).toMatchObject({ ok: true, result: { status: 'rejected',
    delivery: { status: 'rejected', failureCause: { errorCode: 'content_unavailable' } } } });
  expect(await db.sessionPendingMessage.count({ where: { sessionId, localId } })).toBe(0);
  await nameKey(key);
  const delivered = await decide();
  expect(delivered, JSON.stringify(delivered)).toMatchObject({ ok: true, result: { status: 'rejected',
    delivery: { status: 'accepted', localId } } });
  expect(await db.sessionPendingMessage.count({ where: { sessionId, localId } })).toBe(1);
}, 180_000);

it("changes nothing for an encrypted guest whose choices and keys the owner's computer doesn't hold", async () => {
  const { fixture, guest, ownId, run } = await openGuestJourney('e2ee');
  const { home, serverId, features } = fixture;
  if (!guest.keys) throw new Error('Missing guest keys');
  const sealedId = await createSession(home, { accountId: guest.accountId, machineId: guest.machineId, active: true, recipientPublicKey: guest.keys.publicKey });
  const stored = () => Promise.all([readRow(ownId), readRow(sealedId), db.artifact.count({ where: { accountId: guest.accountId } })]);
  const before = await stored();
  // Cross-computer waits and transcript requests create an App approval, covered above.
  for (const actionId of ['session.status.get', 'session.work_state.get', 'session.events.get',
    'session.history.get', 'session.messages.recent.get'] as const) {
    expect(await run(actionId, { sessionId: sealedId }), actionId).toMatchObject({ ok: false, errorCode: 'encryption_material_unavailable' });
  }
  // These two write to the Agent's own Session; the others name one.
  const ownWrites = [['session.tasks.set', { items: [{ title: 'Private task', status: 'pending' }] }],
    ['session.update.post', { summary: 'Private update' }]] as const;
  for (const [actionId, input] of [...ownWrites, ...[ownId, sealedId].flatMap(sessionId => [['session.mode.set', { sessionId, modeId: 'plan' }],
    ['session.archive', { sessionId }], ['session.stop', { sessionId }]] as const)]) {
    expect(await run(actionId, input), actionId).toMatchObject({ ok: false, errorCode: 'action_disabled' });
  }
  // Without the Off above, the missing key alone still stops a write.
  const keyless = createCliActionExecutorFromCredentials({ credentials: guest.credentials, serverId, serverApiUrl: home.baseUrl,
    serverIdentityId: home.serverId, readCredentials: async () => guest.credentials, resolveServerFeaturesSnapshot: () => features });
  for (const [actionId, input] of [...ownWrites, ['session.mode.set', { sessionId: sealedId, modeId: 'plan' }]] as const) {
    const refused = await runWithServerHttpBaseUrl(home.baseUrl, () => keyless.execute(actionId, input, { surface: 'cli', authority: 'account_automation',
      serverId, runtimeAccountId: guest.accountId, actionCaller: { kind: 'host' }, defaultSessionId: sealedId }));
    expect(refused, `${actionId} ${JSON.stringify(refused)}`).toMatchObject({ ok: false, errorCode: 'encryption_material_unavailable' });
  }
  expect(await stored()).toEqual(before);
  expect(fixture.signatures).toEqual([]);
}, 180_000);

it("a running Session of an encrypted guest obeys the Off they switched on elsewhere, from their next request to the owner's computer", async () => {
  const { fixture, guest, ownId, run, createExecutor } = await openGuestJourney('e2ee');
  const { saveActions, sendAnyRequest } = await openGuestDevice(fixture, guest, createExecutor);
  const saveArchive = (row: Readonly<{ disabledSurfaces?: readonly ['agent'] }>) => saveActions({ 'session.archive': row });

  await db.session.update({ where: { id: ownId }, data: { active: false } });
  await saveArchive({});
  expect(await run('session.archive', { sessionId: ownId })).toMatchObject({ ok: false, errorCode: 'action_disabled' });
  const sent = await sendAnyRequest();
  const archived = await run('session.archive', { sessionId: ownId });
  expect(archived, JSON.stringify({ sent, archived })).toMatchObject({ ok: true });
  expect((await readRow(ownId)).archivedAt).not.toBeNull();
  await db.session.update({ where: { id: ownId }, data: { archivedAt: null } });

  await saveArchive({ disabledSurfaces: ['agent'] });
  await sendAnyRequest();
  expect(await run('session.archive', { sessionId: ownId })).toMatchObject({ ok: false, errorCode: 'action_disabled' });
  expect((await readRow(ownId)).archivedAt).toBeNull();
}, 180_000);

const commandAllowed: Waived = { 'machines.command.run': ['agent'] };
it.each(['plain', 'e2ee'] as const)("runs a command in the folder of the %s guest's Session when they have Full access", async encryptionMode => {
  const journey = await openGuestJourney(encryptionMode, undefined, 'admin');
  const { fixture, guest, createExecutor } = journey;
  if (encryptionMode === 'plain') await allowForAgent(guest.accountId, {}, commandAllowed);
  else {
    const device = await openGuestDevice(fixture, guest, createExecutor);
    await device.saveActions({}, commandAllowed);
    await device.sendAnyRequest();
    await device.close();
  }
  const agent = await runAgent(fixture, journey, guest.accountId);
  await agent.ask();
  await agent.begin('the Agent goes on by itself');
  const before = fixture.signatures.length;
  const ran = await agent.act('machines.command.run', { command: 'pwd' });
  expect(ran, JSON.stringify(ran)).toMatchObject({ ok: true, result: { exitCode: 0, stdout: `${fixture.home.baseDir}\n` } });
  expect(fixture.signatures).toHaveLength(before + 1);
}, 180_000);

it.each([['plain', 'default'], ['e2ee', 'default'], ['plain', null], ['e2ee', null]] as const)('asks the %s guest before a command (chosen mode: %s) and runs it once after their answer', async (encryptionMode, chosenMode) => {
  const { fixture, guest, run, bootstrap, createExecutor } = await openGuestJourney(encryptionMode, undefined, 'admin');
  const { home, serverId, features } = fixture;
  const device = await openGuestDevice(fixture, guest, createExecutor, bootstrap);
  if (encryptionMode === 'e2ee') {
    await device.saveActions({});
    await device.sendAnyRequest();
  }
  const marker = join(home.baseDir, 'ran');
  const runs = async () => (await readFile(marker, 'utf8').catch(() => '')).length / 2;
  const asked = await run('machines.command.run', { command: `echo x >> '${marker}'; echo the answer` }, undefined, undefined, undefined, chosenMode);
  expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
  expect(await runs()).toBe(0);
  const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(asked.ok ? asked.result : null);
  const decide = () => runWithServerHttpBaseUrl(home.baseUrl, () => createCliActionExecutorFromCredentials({ credentials: device.credentials, serverId,
    serverApiUrl: home.baseUrl, serverIdentityId: home.serverId, readCredentials: async () => device.credentials, resolveServerFeaturesSnapshot: () => features,
  }).execute('approval.request.decide', { artifactId, decision: 'approve' }, { surface: 'cli', authority: 'present_user', serverId,
    runtimeAccountId: guest.accountId, actionCaller: { kind: 'host' } }));
  const decided = await decide();
  expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true },
    delivery: { status: 'accepted', localId: `approval-result:${artifactId}` } } });
  expect(await runs()).toBe(1);
  // The Agent gets the output as the next input of its Session.
  const answers = await db.sessionPendingMessage.findMany({ where: { localId: `approval-result:${artifactId}` } });
  expect(answers).toMatchObject([{ status: 'queued', authorAccountId: guest.accountId, content: { t: encryptionMode === 'plain' ? 'plain' : 'encrypted' } }]);
  expect(JSON.stringify(answers).includes('the answer')).toBe(encryptionMode === 'plain');
  await decide();
  expect(await runs()).toBe(1);
}, 180_000);

it('lets an encrypted guest without a chosen mode through only with the request they answered', async () => {
  const { fixture, guest, bootstrap, sessionId } = await openGuestJourney('e2ee', undefined, 'admin');
  const { home, serverId, features } = fixture;
  if (!bootstrap) throw new Error('Missing guest Session bootstrap');
  const isCurrent = createDaemonApprovalExecutionOriginCurrentnessFromCredentials({ credentials: bootstrap.credentials, serverId,
    serverApiUrl: home.baseUrl, machineId: home.machineId, isSessionCallerCurrent: async () => true, resolveServerFeaturesSnapshot: () => features,
    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: home.machineId, serverIdentityId: home.serverId }) });
  const actionId = 'machines.command.run';
  const actionArgs = { command: 'true' };
  const caller = { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 };
  const ask = (causalPermissionAuthority: { kind: 'admittedSessionInputV1'; admittedPermissionCeiling: 'default' } | null) => {
    const origin = buildApprovalExecutionOriginV1({ actionId, input: actionArgs, targetSessionId: null, context: {
      surface: 'agent', authority: 'account_automation', actionCaller: caller, serverId, serverIdentityId: home.serverId,
      runtimeAccountId: guest.accountId, actionRequestId: randomUUID(), externalActionTarget: { kind: 'machine', machineId: home.machineId },
      callerPermissionMode: null, causalPermissionAuthority } });
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'approved', createdAtMs: 1, updatedAtMs: 2, createdBy: { surface: 'agent', sessionId },
      actionId, actionArgs, summary: 'Run a command', executionOriginV1: origin, approval: { flow: 'deferred', result: 'required' },
      decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user', decidingAccountId: guest.accountId } });
    return { origin, request };
  };
  const check = async (args: Parameters<NonNullable<typeof isCurrent>>[0]) => {
    let refusal: string | null = null;
    const current = await isCurrent!({ ...args, reportStale: reason => { refusal = reason; } });
    return current ? 'current' : refusal;
  };
  const admitted = ask({ kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' });
  expect(await check(admitted)).toBe('current');
  expect(await check({ origin: admitted.origin, actionInput: actionArgs })).toBe('permission_changed');
  // Without the ceiling signed at admission there is nothing the missing mode could stand for.
  expect(await check(ask(null))).toBe('permission_changed');
}, 180_000);

it.each(['e2ee', 'plain'] as const)("returns a collaborator's answer to the %s Session on their computer", async mode => {
  const key = randomBytes(32);
  const { fixture, guest, run, bootstrap, createExecutor, sessionId, installed, socket } =
    await openGuestJourney(mode, undefined, 'admin', { key }, true);
  const { home, serverId } = fixture;
  if (!installed) throw new Error('Missing installed Machine');
  const device = await openGuestDevice(fixture, guest, createExecutor, bootstrap);
  await device.saveActions({});
  await device.sendAnyRequest();
  await device.close();
  installed.installHandlers({ ...device.ingress,
    createSessionApprovalExecutor: (runtime, isCurrent) =>
      createExecutor(runtime.bootstrap.credentials, undefined, isCurrent, undefined, runtime) });
  const computer = await connectComputer(fixture, { token: home.daemonToken, machineId: home.machineId, accountId: home.accountId,
    installationId: home.installationId, installation: home.keys });
  installed.machine['socket'] = computer;
  const calls = installed.machine['rpcHandlerManager'];
  computer.on(SOCKET_RPC_EVENTS.REQUEST, (packet: Parameters<typeof calls.handleRequest>[0], respond: (response: unknown) => void) => {
    void calls.handleRequest(packet, respond, 'authenticated_home_socket');
  });
  calls.onSocketConnect(computer);
  expect(await calls.waitForRegisteredHandlers([RPC_METHODS.APPROVAL_REQUEST_DECIDE], { timeoutMs: 10_000 }))
    .toMatchObject({ status: 'ready' });
  await publishMachineOperationProtocolCapabilitiesOnSocket({ socket: computer, machineId: home.machineId, capabilities: computerRuns });
  computer.emit('machine-alive', { machineId: home.machineId, time: Date.now() });

  const share = await db.sessionGrant.create({ data: { principalKind: 'account', sessionId,
    accountId: home.accountId, createdByAccountId: guest.accountId, accessLevel: 'edit' } });
  // A fresh device signed in as the collaborator, as in the App.
  const collaboratorToken = await auth.createToken(home.accountId, undefined, { kind: 'account', authority: 'present_user',
    signIn: 'new', authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }] });
  const marker = join(home.baseDir, 'ran');
  const command = { command: `echo x >> '${marker}'; echo the answer` };
  const runs = async () => (await readFile(marker, 'utf8').catch(() => '')).length / 2;
  const other = await addGuest(fixture, mode, 'admin');
  const otherSessionId = await createSession(home, { accountId: other.accountId, machineId: other.machineId });
  expect(await run('machines.command.run', command, undefined, otherSessionId, home.accountId)).toMatchObject({ ok: false });
  if (mode === 'e2ee') {
    const remote = await run('machines.command.run', { ...command, machineId: other.machineId }, undefined, undefined, home.accountId);
    expect(remote).toMatchObject({ ok: false });
  }
  const ask = async () => {
    const asked = await run('machines.command.run', command, undefined, undefined, home.accountId);
    expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    return ActionApprovalRequestCreatedResultSchema.parse(asked.ok ? asked.result : null).artifactId;
  };
  const open = (artifactId: string, credentials = device.credentials) => runWithServerHttpBaseUrl(home.baseUrl, () => createCliApprovalsArtifactStore({
    credentials, serverId, serverIdentityId: home.serverId, serverHttpBaseUrl: home.baseUrl,
  }).approvalsGet({ artifactId, serverId }));
  const decide = (artifactId: string, decision: 'approve' | 'reject', token = collaboratorToken) =>
    runWithServerHttpBaseUrl(home.baseUrl, () => callSessionRpc({
      token, sessionId, method: RPC_METHODS.APPROVAL_REQUEST_DECIDE,
      request: { artifactId, sessionId, decision }, timeoutMs: null,
      ...(mode === 'e2ee' ? { mode, ctx: { encryptionKey: key, encryptionVariant: 'dataKey' as const } } : { mode }),
    }));
  const artifactId = await ask();
  expect(await db.artifactGrant.findUnique({ where: { artifactId_accountId: { artifactId, accountId: home.accountId } } }))
    .toMatchObject({ accessLevel: 'view' });
  const request = StoredApprovalRequestSchema.parse(await open(artifactId));
  expect(request).toMatchObject({
    status: 'open',
    requesterConfirmation: { requesterAccountId: home.accountId, executionAccountId: guest.accountId },
    executionOriginV1: { accountId: guest.accountId, actionRequestAttributionV1: { requester: { accountId: home.accountId } } },
  });
  expect(await runs()).toBe(0);
  const decided = await decide(artifactId, 'approve');
  expect(decided, JSON.stringify(decided)).toMatchObject({ status: 'executed', execution: { ok: true },
    delivery: { status: 'accepted', localId: `approval-result:${artifactId}` } });
  await decide(artifactId, 'approve');
  expect(await runs()).toBe(1);
  const localId = `approval-result:${artifactId}`;
  expect(await db.sessionPendingMessage.count({ where: { localId, sessionId, status: 'queued' } })).toBe(1);
  const answer = await runWithServerHttpBaseUrl(home.baseUrl, () => materializeNextPendingQueueV2Message({
    socket, sessionId, token: bootstrap?.credentials.token ?? guest.credentials.token,
    deliveryStateOptIn: true, deliveryTiming: 'after_foreground_ready', foregroundState: 'ready',
  }));
  expect(answer).toMatchObject({ didMaterialize: true, localId,
    message: { content: { t: mode === 'plain' ? 'plain' : 'encrypted' } } });
  const content = answer.message?.content;
  if (!content || typeof content !== 'object' || Array.isArray(content)) throw new Error('Missing result content');
  if (mode === 'e2ee') {
    expect(JSON.stringify(content)).not.toContain('the answer');
    expect(JSON.stringify(decryptSessionPayload({ ctx: { encryptionKey: key, encryptionVariant: 'dataKey' },
      ciphertextBase64: content.t === 'encrypted' ? content.c : '' }))).toContain('the answer');
  } else expect(JSON.stringify(content)).toContain('the answer');

  const denied = await ask();
  expect(await decide(denied, 'reject')).toMatchObject({ status: 'rejected' });
  const outstanding = await ask();
  const sessionOwnerToken = await auth.createToken(guest.accountId, undefined, { kind: 'account', authority: 'present_user',
    signIn: 'new', authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }] });
  await expect(decide(outstanding, 'approve', sessionOwnerToken)).resolves.toMatchObject({ ok: false, errorCode: 'present_user_required' });
  await db.sessionGrant.update({ where: { id: share.id }, data: { accessLevel: 'view' } });
  await expect(decide(outstanding, 'approve')).rejects.toMatchObject({ rpcErrorCode: 'RPC_FORBIDDEN' });
  await db.sessionGrant.delete({ where: { id: share.id } });
  await expect(decide(outstanding, 'approve')).rejects.toMatchObject({ rpcErrorCode: 'RPC_FORBIDDEN' });
  expect(await runs()).toBe(1);
  expect(await open(outstanding)).toMatchObject({ status: 'open' });
}, 180_000);

it("uses the encrypted Session owner's Off and Allowed choices for the collaborator's command", async () => {
  const { fixture, guest, run, issued, bootstrap, createExecutor, sessionId } = await openGuestJourney('e2ee', undefined, 'admin');
  const { home } = fixture;
  const device = await openGuestDevice(fixture, guest, createExecutor, bootstrap);
  await db.sessionGrant.create({ data: { principalKind: 'account', sessionId,
    accountId: home.accountId, createdByAccountId: guest.accountId, accessLevel: 'edit' } });
  const marker = join(home.baseDir, 'ran');
  const command = { command: `echo x >> '${marker}'` };
  const requests = () => db.artifact.count({ where: { accountId: guest.accountId } });
  const before = await requests();
  await device.saveActions({ 'machines.command.run': { disabledSurfaces: ['agent'] } });
  await device.sendAnyRequest();
  expect(await run('machines.command.run', command, undefined, undefined, home.accountId)).toMatchObject({ ok: false, errorCode: 'action_disabled' });
  await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });

  await device.saveActions({}, commandAllowed);
  await device.sendAnyRequest();
  expect(await run('machines.command.run', command, undefined, undefined, home.accountId)).toMatchObject({ ok: true });
  expect(await readFile(marker, 'utf8')).toBe('x\n');
  expect(await requests()).toBe(before);
  const signed = issued.at(-1);
  if (!signed || 'ok' in signed) throw new Error('Missing the signed request');
  const { authorization, originalActionEnvelope: envelope } = signed;
  const { binding } = authorization;
  if (!envelope || !('authentication' in binding) || !binding.sessionActionOrigin) throw new Error('Missing the Session request');
  const deliver = (from: Readonly<{ token: string }>) => runWithServerHttpBaseUrl(home.baseUrl, () => executeExternalAction({ ...device.ingress,
    actionId: binding.actionId, envelope, principal: { accountId: binding.accountId, authentication: binding.authentication, sessionActionOrigin: binding.sessionActionOrigin },
    executionAuthorization: { v: 1, token: from.token, binding, ...(authorization.invocationTransportKey ? { invocationTransportKey: authorization.invocationTransportKey } : {}) },
    currentMachineId: home.machineId, currentInstallationId: home.installationId, currentAccountId: home.accountId,
    verifyExecutionAuthorization: request => verifyExternalActionExecutionAuthorizationCurrent({ ...request, privateKey: home.keys.secretKey,
      installationId: home.installationId, serverHttpBaseUrl: home.baseUrl }) }));
  // This computer opens such a request only where it makes it: a copy from outside stays closed, signed or not.
  for (const token of [authorization.token, 'not-signed-by-this-computer']) {
    expect(await deliver({ token })).toMatchObject({ kind: 'invalid_request', failureCause: { nativeErrorReason: 'reviewed_input_unavailable' } });
  }
  expect(await readFile(marker, 'utf8')).toBe('x\n');
}, 180_000);

it.each((['plain', 'e2ee'] as const).flatMap(mode => (['off', 'ask', 'nothing', 'allow'] as const).map(choice => ({ mode, choice }))))(
  "follows a $mode guest's choice when their Agent reads a file ($choice)", async ({ mode, choice }) => {
  const actionId = 'daemon.filesystem.readFile';
  const { fixture, guest, run, bootstrap, createExecutor, installed } = await openGuestJourney(mode, undefined, 'admin', undefined, true);
  const { home, serverId, features } = fixture;
  const note = 'Read by the guest’s Agent';
  await writeFile(join(home.baseDir, 'note.txt'), note);
  const chosen = { [actionId]: choice === 'off' ? { disabledSurfaces: ['agent'] as const }
    : choice === 'ask' ? { approvalRequiredSurfaces: ['agent'] as const } : {} };
  const waived = choice === 'allow' ? { [actionId]: ['agent'] } : {};
  const device = await openGuestDevice(fixture, guest, createExecutor, bootstrap);
  if (!installed) throw new Error('Missing installed Machine');
  installed.installHandlers(device.ingress);
  if (mode === 'plain') await allowForAgent(guest.accountId, chosen, waived);
  else {
    await device.saveActions(chosen, waived);
    await device.sendAnyRequest();
  }
  const questions = () => db.artifact.count({ where: { accountId: guest.accountId } });
  const before = await questions();
  const read = await run(actionId, { rootPath: home.baseDir, path: 'note.txt' });
  const expectedRead = { ok: true, result: { success: true, content: Buffer.from(note).toString('base64') } };
  if (choice === 'off') {
    expect(read).toMatchObject({ ok: false, errorCode: 'action_disabled' });
  } else if (choice === 'ask') {
    expect(read, JSON.stringify(read)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', actionId } });
    const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(read.ok ? read.result : null);
    const decided = await runWithServerHttpBaseUrl(home.baseUrl, () => createCliActionExecutorFromCredentials({
      credentials: device.credentials, serverId, serverApiUrl: home.baseUrl, serverIdentityId: home.serverId,
      readCredentials: async () => device.credentials, resolveServerFeaturesSnapshot: () => features,
    }).execute('approval.request.decide', { artifactId, decision: 'approve' }, { surface: 'cli', authority: 'present_user',
      serverId, runtimeAccountId: guest.accountId, actionCaller: { kind: 'host' } }));
    expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'executed', execution: expectedRead } });
  } else {
    expect(read, JSON.stringify(read)).toMatchObject(expectedRead);
  }
  expect(await questions()).toBe(before + (choice === 'ask' ? 1 : 0));
}, 180_000);

it.each((['e2ee', 'plain'] as const).flatMap(mode => (['ask', 'allow', 'off'] as const)
  .flatMap(saved => mode === 'e2ee' ? [{ mode, saved, picked: true }, { mode, saved, picked: false }]
    : [{ mode, saved, picked: true }])))("asks a $mode Full guest to approve their Agent's Session start ($saved, picked: $picked)", async ({ mode, saved, picked }) => {
  const actionId = 'session.spawn_new';
  const { fixture, guest, run, bootstrap, createExecutor } = await openGuestJourney(mode, undefined, 'admin');
  const { home, serverId } = fixture;
  const device = await openGuestDevice(fixture, guest, createExecutor, bootstrap);
  await device.saveActions(saved === 'off' ? { [actionId]: { disabledSurfaces: ['agent'] } }
    : saved === 'ask' ? { [actionId]: { approvalRequiredSurfaces: ['agent'] } } : {},
  saved === 'allow' ? { [actionId]: ['agent'] } : {});
  await device.sendAnyRequest();
  const capabilitySelection = {
    skills: { v: 1, forceIncludeSkillIds: ['picked-skill'], forceExcludeSkillIds: [], excludeNativeSkillNames: [] },
    mcp: { v: 1, managedServersEnabled: true, forceIncludeServerIds: ['picked-tool'], forceExcludeServerIds: [] },
  };
  const input = {
    title: 'Picked capabilities',
    executionTarget: { serverId: home.serverId, machineId: home.machineId },
    directory: { kind: 'path', path: home.baseDir },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    configuration: {
      model: { value: 'gpt-5.3-codex', updatedAtMs: 1, selectionSource: 'explicit' },
      mode: { value: null, updatedAtMs: 1 }, permissionIntent: { value: null, updatedAtMs: 1 }, options: {},
    },
    ...(picked ? { capabilitySelection } : {}),
  };
  const before = await db.session.count({ where: { accountId: guest.accountId } });
  const asksBefore = await db.artifact.count({ where: { accountId: guest.accountId } });
  fixture.signatures.length = 0;
  const asked = await run(actionId, input);
  expect(fixture.signatures).toEqual([]);
  expect(await db.session.count({ where: { accountId: guest.accountId } })).toBe(before);
  if (saved === 'off') {
    expect(asked, JSON.stringify(asked)).toMatchObject({ ok: false, errorCode: 'action_disabled' });
    expect(await db.artifact.count({ where: { accountId: guest.accountId } })).toBe(asksBefore);
    return;
  }
  expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', actionId } });
  expect(await db.artifact.count({ where: { accountId: guest.accountId } })).toBe(asksBefore + 1);
  const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(asked.ok ? asked.result : null);
  // The App reads the private review record. The public approval Action omits this preview.
  const request = await runWithServerHttpBaseUrl(home.baseUrl, () => createCliApprovalsArtifactStore({
    credentials: device.credentials, serverId, serverIdentityId: home.serverId, serverHttpBaseUrl: home.baseUrl,
  }).approvalsGet({ artifactId, serverId }));
  expect(request).toMatchObject({
    status: 'open', actionId, actionArgs: { title: input.title, ...(picked ? { capabilitySelection } : {}) },
    executionOriginV1: { caller: { kind: 'session' }, target: { kind: 'machine', machineId: home.machineId } },
    preview: { requesterCredentialDisclosure: { custodian: { accountId: home.accountId }, effectiveAccessClass: 'full', fullSignIn: true } },
  });
  expect(resolveApprovalExecutor(StoredApprovalRequestSchema.parse(request))).toEqual({ kind: 'app', placement: 'machine' });
}, 180_000);

it.each(['ask', 'allow', 'off'] as const)("leaves a Workflow that an encrypted guest's Agent wants to start to the guest's App (%s)", async saved => {
  const { fixture, guest, run, issued, bootstrap, createExecutor } = await openGuestJourney('e2ee', undefined, 'admin');
  const { home } = fixture;
  const device = await openGuestDevice(fixture, guest, createExecutor, bootstrap);
  await device.saveActions(saved === 'off' ? { 'workflow.run.start': { disabledSurfaces: ['agent'] } } : {},
    saved === 'allow' ? { 'workflow.run.start': ['agent'] } : {});
  await device.sendAnyRequest();
  const requests = () => db.artifact.count({ where: { accountId: guest.accountId } });
  const before = await requests();
  const start = (author?: string) => run('workflow.run.start', { source: { kind: 'inline', definition: { version: 1, blocks: [
    { kind: 'step', id: 'review', name: 'Review', document: { text: 'Review the changes', references: [], attachments: [] } }] } } }, undefined, undefined, author);
  const asked = await start();
  if (saved === 'off') {
    expect(asked, JSON.stringify(asked)).toMatchObject({ ok: false, errorCode: 'action_disabled' });
    expect(await requests()).toBe(before);
    return;
  }
  expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
  // Nothing was signed for this computer, and nothing runs here.
  expect(issued.filter(item => item && 'authorization' in item && item.authorization.binding.actionId === 'workflow.run.start')).toEqual([]);
  const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(asked.ok ? asked.result : null);
  const inTerminal = (actionId: 'approval.request.get' | 'approval.request.decide', input: unknown) => runWithServerHttpBaseUrl(home.baseUrl, () =>
    createCliActionExecutorFromCredentials({ credentials: device.credentials, serverId: fixture.serverId, serverApiUrl: home.baseUrl,
      serverIdentityId: home.serverId, readCredentials: async () => device.credentials, resolveServerFeaturesSnapshot: () => fixture.features,
    }).execute(actionId, input, { surface: 'cli', authority: 'present_user', serverId: fixture.serverId, runtimeAccountId: guest.accountId, actionCaller: { kind: 'host' } }));
  // A terminal can't start it, so the question stays open for the App.
  expect(await inTerminal('approval.request.decide', { artifactId, decision: 'approve' })).toMatchObject({ ok: false,
    errorCode: 'present_user_required', effectAttempted: false, error: 'Approve this in your App. It starts the Workflow with your accounts.' });
  const stored = await inTerminal('approval.request.get', { artifactId });
  const { automaticChecks: _observed, ...record } = (stored.ok ? stored.result as { request: Record<string, unknown> } : { request: {} }).request;
  const request = StoredApprovalRequestSchema.parse(record);
  expect(request).toMatchObject({ status: 'open', actionId: 'workflow.run.start', actionArgs: { runId: expect.any(String) },
    executionOriginV1: { caller: { kind: 'session' }, target: { kind: 'machine', machineId: home.machineId, project: { directory: home.baseDir } } },
    // What the guest's App shows them and then confirms to the Home.
    preview: { requesterCredentialDisclosure: { custodian: { accountId: home.accountId }, effectiveAccessClass: 'full', fullSignIn: true } } });
  expect(resolveApprovalExecutor(request)).toEqual({ kind: 'app', placement: 'machine' });
  expect(await inTerminal('approval.request.decide', { artifactId, decision: 'reject' })).toMatchObject({ ok: true });
  // The computer's owner writes in the guest's Session: their turn asks the guest nothing.
  const after = await requests();
  await expect(start(home.accountId)).rejects.toMatchObject({ code: 'account_storage_currentness_unavailable' });
  expect(await requests()).toBe(after);
}, 180_000);

it.each([
  ['e2ee', true, false], ['e2ee', false, false], ['plain', true, false], ['plain', false, false],
  ['e2ee', false, true], ['e2ee', true, true],
] as const)("reviews a shared saved Workflow the %s guest's Agent requested (Full: %s, owner key pending: %s)", async (mode, full, keyPending) => {
  const workflowStorageCalls: Array<Readonly<{ operation: unknown; status: number; authenticated: boolean; publisher: boolean }>> = [];
  const fixture = await openHome(undefined, false, mode === 'e2ee', true, (operation, status, authenticated, publisher) =>
    workflowStorageCalls.push({ operation, status, authenticated, publisher }));
  const { home, serverId, features } = fixture;
  await ensureLocalMachineId({ accountId: home.accountId, initialMachineId: home.machineId });
  await updateMachineRegistration(current => ({ ...current, confirmedByServer: true }));
  if (home.encryption?.type === 'legacy') {
    const { signMachineInstallationBindingV1 } = await import('@happier-dev/protocol/machines/identity/machineInstallationBindingV1');
    const { deriveAccountMlDsa65PublicKey } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
    const { deriveAccountSigningSeedV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const recoverySecret = home.encryption.secret;
    const machine = await db.machine.findUniqueOrThrow({ where: { id: home.machineId } });
    if (!machine.installationXWingPublicKey) throw new Error('Missing fixture installation recipient');
    const installationBinding = await signMachineInstallationBindingV1({ recoverySecret, randomBytes,
      accountMlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret)), 'base64url'),
      payload: { v: 1, homeId: home.serverId, accountId: home.accountId, machineId: home.machineId, installationId: home.installationId,
        installationMlDsa65Pk: encodeBase64(home.keys.publicKey, 'base64url'),
        installationXWingPk: encodeBase64(machine.installationXWingPublicKey, 'base64url') } });
    if (!installationBinding) throw new Error('Missing fixture installation binding');
    await db.machine.update({ where: { id: home.machineId }, data: { installationBinding } });
  }
  const author = await addGuest(fixture, mode);
  const guest = await addGuest(fixture, mode, 'view', full || mode === 'e2ee' ? 'full' : 'restricted');
  expect(new Set([author.accountId, guest.accountId, home.accountId]).size).toBe(3);
  const authorCredentials: StoredCredentials = author.secret
    ? { ...author.credentials, encryption: { type: 'legacy', secret: author.secret } }
    : author.credentials;
  const ownExecutor = (credentials: StoredCredentials, runtimeAccountId: string) => {
    const executor = createCliActionExecutorFromCredentials({ credentials, serverId, serverIdentityId: home.serverId,
      serverApiUrl: home.baseUrl, readCredentials: async () => credentials, resolveServerFeaturesSnapshot: () => features });
    return (actionId: ActionId, input: unknown) => runWithServerHttpBaseUrl(home.baseUrl, () => executor.execute(actionId, input,
      { surface: 'cli', authority: 'present_user', serverId, runtimeAccountId, actionCaller: { kind: 'host' } }));
  };
  const write = ownExecutor(authorCredentials, author.accountId);
  const definitionId = randomUUID();
  const revision = { headerVersion: 1, bodyVersion: 1 };
  if (full) {
    // Serve the vendor executable's version probe. The Run prepares this leaf without launching the Agent.
    const { writeExecutableScript } = await import('@/capabilities/probes/agentModelsProbe.testkit');
    const executable = join(home.baseDir, process.platform === 'win32' ? 'claude.cmd' : 'claude');
    await writeExecutableScript(executable, process.platform === 'win32'
      ? '@echo off\r\necho 1.2.3\r\n' : '#!/bin/sh\necho 1.2.3\n');
    const env = createEnvKeyScope(['HAPPIER_CLAUDE_PATH']);
    env.patch({ HAPPIER_CLAUDE_PATH: executable });
    fixture.cleanups.push(() => env.restore());
  }
  const sessionStep = mode === 'plain' && full ? {
    kind: 'action', id: 'start-session', actionId: 'session.spawn_new', input: {
      executionTarget: { kind: 'literal', value: { serverId: home.serverId, machineId: home.machineId } },
      directory: { kind: 'literal', value: { kind: 'path', path: home.baseDir } },
      agentTarget: { kind: 'literal', value: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      initialInput: { kind: 'literal', value: { text: 'Start a Session for this Workflow' } },
    },
  } : null;
  const definition = mode === 'e2ee' && full ? {
    version: 1, inputs: [], defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
    blocks: [{ kind: 'step', id: 'check', document: { text: 'Check the work', references: [], attachments: [] },
      execution: {}, input: [], result: { kind: 'text' } }],
  } : { version: 1, blocks: [...(sessionStep ? [sessionStep] : []), { kind: 'finish', id: 'check', outcome: 'no_work' }] };
  const created = await write('workflow.definition.create', { definitionId, metadata: { title: 'The shared Workflow' }, definition });
  expect(created, JSON.stringify(created)).toMatchObject({ ok: true, result: { definitionId, revision } });
  await makeShareEligibleForTest(author.accountId, guest.accountId);
  const share = await write('artifact.access.grants.set', { artifactId: definitionId, principal: { kind: 'account', accountId: guest.accountId },
    accessLevel: 'view' });
  const shareReview = ActionApprovalRequestCreatedResultSchema.parse(share.ok ? share.result : share);
  const shared = await write('approval.request.decide', { artifactId: shareReview.artifactId, decision: 'approve' });
  expect(shared, JSON.stringify(shared)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });

  const sessionKey = mode === 'e2ee' ? randomBytes(32) : undefined;
  const journey = await openSessionActions(fixture, guest, sessionKey ? {
    key: sessionKey,
    beforeBootstrap: async sessionId => {
      // Full deliberately lacks a digest. Restricted has an owner-bound Session with a different Agent.
      if (full || !guest.secret) return;
      const { buildScopedSessionBirthMetadata } = await import('@happier-dev/agents/session/state/metadataWriters');
      const owner = createSessionOwnerMetadataV1({ metadata: buildScopedSessionBirthMetadata(home.machineId, {
        directory: { kind: 'path', path: home.baseDir }, memoryEnabled: false,
        initialSessionRolesV1: { roleId: 'reviewer', overrides: {}, sessionRoles: {}, notes: 'Only in this Session' },
        modelSelection: { v: 1, updatedAt: 2, ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'origin-applied-model' } },
      }) });
      if (!owner.ok) throw new Error('Invalid scoped Session fixture');
      const ownerMetadata = { ...owner.ownerMetadata, sessionId, sessionKeyDigest: digestScopedSessionKey(sessionId, sessionKey) };
      await db.session.update({ where: { id: sessionId }, data: { ownerMetadata: JSON.stringify(sealSessionOwnerMetadataEnvelopeV1({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        material: { type: 'legacy', secret: guest.secret }, ownerMetadata, randomBytes: nacl.randomBytes })) } });
    },
  } : undefined);
  const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
  fixture.cleanups.push(() => runtime.dispose());
  const { registerDaemonContributionRegistryProjectionHandler } = await import('@/rpc/handlers/daemonContributionRegistryProjection');
  const device = await openGuestDevice(fixture, guest, undefined, journey.bootstrap, rpc => {
    const filesystem = createFilesystemEffectAdmission({ readAgentIsolation: keepsNobodyApart,
      resolveHomeServerIdentityId: async () => home.serverId,
      resolveHostIdentity: async () => ({ machineId: home.machineId, installationId: home.installationId, custodianAccountId: home.accountId }) });
    registerCapabilitiesHandlers(rpc, { filesystemEffectAdmission: filesystem });
    registerSessionCreationTargetPreparationRpc({ rpcHandlerManager: rpc, directoryPreflightAdmission: filesystem });
    registerDaemonContributionRegistryProjectionHandler(rpc, {
      resolveRuntimeRegistry: async () => runtime.registry,
      resolveInstalledPackages: async () => [],
      resolvePluginProjectionExecutionOriginContext: () => ({ serverIdentityId: home.serverId, machineId: home.machineId }),
    });
    return [RPC_METHODS.CAPABILITIES_DESCRIBE, RPC_METHODS.CAPABILITIES_DETECT,
      RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE, RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT,
      RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE];
  });
  const agent = await runAgent(fixture, journey, guest.accountId, device.machineSocket);
  await device.sendAnyRequest();
  const cli = ownExecutor(device.credentials, guest.accountId);
  await agent.ask();
  await agent.begin('the Agent goes on by itself');
  if (mode === 'e2ee' && !full) {
    // Change the grant while the requester's own Session is already running.
    expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
      actorAccountId: home.accountId, machineId: home.machineId, principal: { kind: 'account', accountId: guest.accountId },
      level: 'view', accessClass: 'restricted',
    }))).toMatchObject({ kind: 'saved' });
  }
  const asked = await agent.act('workflow.run.start', { source: { kind: 'saved', definitionId, revision }, runId: randomUUID(), inputs: {} });
  expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
  const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(asked.ok ? asked.result : null);
  const readQuestion = async () => runWithServerHttpBaseUrl(home.baseUrl, () => createCliApprovalsArtifactStore({
    credentials: device.credentials, serverId, serverIdentityId: home.serverId, serverHttpBaseUrl: home.baseUrl,
  }).approvalsGet({ artifactId, serverId }));
  const request = StoredApprovalRequestSchema.parse(await readQuestion());
  expect(resolveApprovalExecutor(request)).toEqual({ kind: 'app', placement: 'machine' });
  expect(await cli('approval.request.decide', { artifactId, decision: 'approve' })).toMatchObject({
    ok: false, errorCode: 'present_user_required', effectAttempted: false,
  });
  expect.soft(await readQuestion()).toMatchObject({ status: 'open', actionArgs: { source: { definitionId, revision } },
    preview: { requesterCredentialDisclosure: { fullSignIn: full, effectiveAccessClass: full ? 'full' : 'restricted' } },
    executionOriginV1: { caller: { kind: 'session', sessionId: journey.sessionId }, target: { machineId: home.machineId } } });
  expect(await db.automationRun.count({ where: { accountId: guest.accountId } })).toBe(0);

  if (keyPending) {
    // The owner has yet to provide the current Machine recipient envelope.
    await db.machineKeyEnvelope.deleteMany({ where: { machineId: home.machineId, recipientAccountId: guest.accountId } });
    expect(await inTx(tx => listMachineAccessGrantsInTx(tx, {
      actorAccountId: guest.accountId, machineId: home.machineId, includeAccessClass: true,
    }))).toMatchObject({ access: {
      accessState: 'key_pending', sessionStart: 'scoped', effectiveAccessClass: full ? 'full' : 'restricted',
    } });
  }

  const { installVitestRnShim } = await import('../../../../ui/sources/dev/vitestRnShim');
  installVitestRnShim();
  const { createHomeGovernanceHarness } = await import('../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness');
  const { loadSyncSingletonForTests } = await import('../../../../ui/sources/dev/testkit/harness/syncSingletonLoader');
  const { setRuntimeFetch, resetRuntimeFetch } = await import('../../../../ui/sources/utils/system/runtimeFetch');
  const { captureActiveServerRuntimeTarget, publishActiveServerRuntimeOrigin } =
    await import('../../../../ui/sources/sync/domains/server/serverProfiles');
  const { TokenStorage, deriveRecoveryContentKey } = await import('../../../../ui/sources/auth/storage/tokenStorage');
  const homes = createHomeGovernanceHarness();
  const credentials = guest.secret ? { token: device.credentials.token, encryption: {
    ...deriveRecoveryContentKey(guest.secret), contentRoot: encodeBase64(deriveAccountContentRootV2(guest.secret)),
  } } : { token: device.credentials.token };
  const appServerId = await homes.addHome({ name: 'Guest App', serverUrl: home.baseUrl, serverIdentityId: home.serverId,
    accountId: guest.accountId, accountEncryptionMode: mode, currentAccount: true, credentials, persistCredentials: false });
  const nativeFetch = globalThis.fetch;
  const authorizations: unknown[] = [];
  const dispatched: Array<ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse>> = [];
  const { readRecord } = await import('@happier-dev/protocol/inputs/inputRecords');
  setRuntimeFetch(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== home.baseUrl) return homes.request(input, init);
    const response = await nativeFetch(input, init);
    if (url.pathname === '/v1/actions/workflow.run.start/execution-authorization') {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
      const reply = await response.clone().json().catch(() => ({}));
      authorizations.push({ status: response.status, code: reply.code,
        restrictedWorkflowStart: reply.binding?.restrictedWorkflowStart,
        fullRequesterStart: reply.binding?.fullRequesterStart,
        effectiveAccessClass: body.workflowRequesterConfirmation?.requesterDisclosure?.effectiveAccessClass });
    }
    if (url.pathname === '/v1/actions/workflow.run.start' && typeof init?.body === 'string') {
      dispatched.push(ExternalActionExecutionAuthorizationV1Schema.parse(readRecord(JSON.parse(init.body)).executionAuthorization));
    }
    return response;
  });
  const tokenStorage = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue(credentials);
  fixture.cleanups.push(async () => { tokenStorage.mockRestore(); resetRuntimeFetch(); await homes.reset(); });
  expect(publishActiveServerRuntimeOrigin({ target: captureActiveServerRuntimeTarget(), leaseId: 'guest-app', runtimeOrigin: home.baseUrl, carrier: 'https' })).toBe(true);
  await loadSyncSingletonForTests();
  const { readApprovalPreviewSummary } = await import('../../../../ui/sources/components/approvals/actionApprovalPresentation');
  const { t } = await import('../../../../ui/sources/text');
  const shown = readApprovalPreviewSummary(request.preview, { ...request, serverId: appServerId });
  const signInSentence = t('machineRequester.fullSignIn', { machine: home.machineId, retention: 'run' });
  const scopedSentence = t('machineRequester.scopedRunSignIn', { machine: home.machineId });
  expect.soft(shown).toContain(full ? signInSentence : scopedSentence);
  expect.soft(shown).not.toContain(full ? scopedSentence : signInSentence);

  const { createDefaultActionExecutor } = await import('../../../../ui/sources/sync/ops/actions/defaultActionExecutor');
  const app = createDefaultActionExecutor();
  const decide = () => app.execute('approval.request.decide', { artifactId, decision: 'approve' },
    { surface: 'ui', authority: 'present_user', serverId: appServerId });
  const result = await decide();
  const read = await cli('workflow.definition.get', { definitionId });
  expect(read, JSON.stringify(read)).toMatchObject({ ok: true, result: { definitionId, revision } });
  expect(await ownExecutor(fixture.ownerCredentials, home.accountId)('workflow.definition.get', { definitionId })).toMatchObject({ ok: false });
  const waitsForOwner = full && keyPending;
  const status = waitsForOwner ? 'failed' : 'executed';
  const execution = waitsForOwner ? { ok: false, errorCode: 'session_data_key_unavailable' } : { ok: true,
    result: { admission: 'created', run: { ownerAccountId: guest.accountId, sourceArtifactId: definitionId } } };
  expect.soft(authorizations).toEqual(waitsForOwner ? [] : [{ status: 200, code: undefined, restrictedWorkflowStart: full ? undefined : true,
    fullRequesterStart: full ? true : undefined, effectiveAccessClass: full ? 'full' : 'restricted' }]);
  expect.soft(dispatched.map(packet => packet.binding.accountId)).toEqual(waitsForOwner ? [] : [guest.accountId]);
  const packet = dispatched[0];
  if (mode === 'e2ee' && packet) {
    const { openInstalledRequesterAccountContext, openInstalledControllerCodec } =
      await import('@/daemon/externalActions/openInstalledControllerCodec');
    const installed = { authorization: packet, machineId: home.machineId, installationId: home.installationId,
      serverIdentityId: home.serverId, installationPrivateKey: home.keys.secretKey };
    const signIn = await openInstalledRequesterAccountContext({ ...installed, purpose: { kind: 'external_action' } });
    expect(Boolean(signIn?.credentials.token)).toBe(full);
    expect(shown?.includes(signIn?.credentials.token ? signInSentence : scopedSentence)).toBe(true);
    if (full) {
      expect(Boolean(signIn?.workflowRunBirth)).toBe(true);
      expect(signIn?.workflowRunBirth?.originSelection).toBeUndefined();
      expect(signIn?.workflowRunSources?.map(source => ({ artifactId: source.artifactId, revision: source.revision })))
        .toEqual([{ artifactId: definitionId, revision }]);
    } else {
      expect(signIn).toBeNull();
      const controller = await openInstalledControllerCodec(installed);
      expect(Boolean(controller?.restrictedWorkflowBirth?.birth)).toBe(true);
      expect(controller?.restrictedWorkflowBirth?.birth.originSelection).toEqual({
        agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'origin-applied-model', roleIds: ['reviewer'], memoryEnabled: false,
      });
      expect(controller?.restrictedWorkflowBirth?.sources?.map(source => ({ artifactId: source.artifactId, revision: source.revision })))
        .toEqual([{ artifactId: definitionId, revision }]);
    }
  }
  expect(result, JSON.stringify({ result, authorizations, workflowStorageCalls })).toMatchObject({ ok: true, result: { status, execution } });
  const localId = `approval-result:${artifactId}`;
  const acceptedDelivery = { ok: true, result: { status, execution, delivery: { status: 'accepted', localId } } };
  if (keyPending) {
    // The Workflow start's carrier does not authorize delivery to the Session.
    expect(result).toMatchObject({ ok: true, result: { delivery: {
      status: 'rejected', code: 'session_input_machine_binding_unavailable',
    } } });
    const target = { actorAccountId: home.accountId, machineId: home.machineId };
    const census = await inTx(tx => readMachineRecipientCensusInTx(tx, target));
    if ('kind' in census || !census.machineOwnerEnvelopeFingerprint || !census.callerDataEncryptionKey
        || !home.machineEncryptionKey) throw new Error('Missing Machine census');
    const envelope = await sealMachineRecipientEnvelopeFixture(guest.accountId, home.machineEncryptionKey);
    expect(await inTx(tx => commitMachineRecipientKeyEnvelopesInTx(tx, { ...target,
      expectedMachineOwnerEnvelopeFingerprint: census.machineOwnerEnvelopeFingerprint!,
      expectedCallerDataEncryptionKey: census.callerDataEncryptionKey!,
      expectedMetadataVersion: census.content.metadataVersion, expectedDaemonStateVersion: census.content.daemonStateVersion,
      recipientKeyEnvelopes: [envelope],
    }))).toMatchObject({ appliedRecipientAccountIds: [guest.accountId] });
    // The App's Send again repeats only the stored answer.
    expect(await decide()).toMatchObject(acceptedDelivery);
    expect(dispatched).toHaveLength(waitsForOwner ? 0 : 1);
  } else {
    expect(result).toMatchObject(acceptedDelivery);
  }
  const takeResult = () => runWithServerHttpBaseUrl(home.baseUrl, () => materializeNextPendingQueueV2Message({
    socket: journey.socket, sessionId: journey.sessionId, token: journey.bootstrap?.credentials.token ?? guest.credentials.token,
    deliveryStateOptIn: true, deliveryTiming: 'after_foreground_ready', foregroundState: 'ready',
  }));
  const answer = await takeResult();
  expect(answer).toMatchObject({ didMaterialize: true, localId,
    message: { content: { t: mode === 'plain' ? 'plain' : 'encrypted' } } });
  const content = answer.message?.content;
  if (!content || typeof content !== 'object' || Array.isArray(content)) throw new Error('Missing approval result');
  const opened = content.t === 'encrypted' && sessionKey
    ? decryptSessionPayload({ ctx: { encryptionKey: sessionKey, encryptionVariant: 'dataKey' }, ciphertextBase64: content.c })
    : content.t === 'plain' ? content.v : null;
  const text = readRecord(readRecord(opened).content).text;
  expect(JSON.parse(typeof text === 'string' ? text : 'null')).toMatchObject({
    artifactId, actionId: 'workflow.run.start', status, execution,
  });
  const turnId = randomUUID();
  await agent.publishTurn(turnId, { sessionWorkDepth: 0 });
  const settled = await resolveAcceptedPendingQueueV2Delivery({ socket: journey.socket, sessionId: journey.sessionId,
    localId, acceptedTurn: { kind: 'newTurn', turnId } });
  expect(settled).toMatchObject({ didResolve: true, message: { localId } });
  expect(await decide()).toMatchObject({ ok: true, result: { status } });
  const another = await takeResult();
  expect(another.didMaterialize).toBe(false);
  const resultRows = { sessionId: journey.sessionId, localId };
  expect(await db.sessionMessage.count({ where: resultRows })).toBe(1);
  expect(await db.sessionPendingMessage.count({ where: resultRows })).toBe(0);
  expect(await db.automationRun.findMany({ where: { sourceArtifactId: definitionId },
    select: { accountId: true, assignments: { select: { machineId: true } } } }))
    .toEqual(waitsForOwner ? [] : [{ accountId: guest.accountId, assignments: [{ machineId: home.machineId }] }]);

  if (sessionStep) {
    // The person's own press takes the same reviewed App path as their yes to the Agent.
    const direct = createDefaultActionExecutor({ presentUserActionConfirmation: async () => true });
    const target = { kind: 'machine' as const, machineId: home.machineId,
      project: { machineId: home.machineId, directory: home.baseDir } };
    const press = () => direct.execute('workflow.run.start', { runId: randomUUID(), source: { kind: 'saved', definitionId, revision } },
      { surface: 'ui', authority: 'present_user', serverId: appServerId, externalActionTarget: target });
    const pressed = await press();
    expect(pressed, JSON.stringify({ pressed, authorizations })).toMatchObject({ ok: true, result: { admission: 'created',
      run: { ownerAccountId: guest.accountId, sourceArtifactId: definitionId } } });
    expect(authorizations).toEqual(Array.from({ length: 2 }, () => ({
      status: 200, code: undefined, restrictedWorkflowStart: undefined, fullRequesterStart: true, effectiveAccessClass: 'full',
    })));
    const { openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1 } =
      await import('@happier-dev/protocol/workflows/workflowStoredContentV1');
    const admitted = await db.automationRun.findMany({ where: { accountId: guest.accountId, sourceArtifactId: definitionId } });
    expect(admitted).toHaveLength(2);
    const { doesRestrictedWorkflowStepNeedRequesterAccountV1 } =
      await import('@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1');
    for (const run of admitted) {
      const snapshot = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: guest.accountId, runId: run.id },
        envelope: parseWorkflowStoredContentEnvelopeV1(run.workflowAcceptedSnapshotEnvelope),
      });
      if (snapshot.kind !== 'available') throw new Error('Missing admitted Workflow snapshot');
      const leaf = snapshot.content.materializedLeaves.find(candidate => candidate.blockId === sessionStep.id);
      if (!leaf?.actionInput) throw new Error('Missing admitted Session start');
      expect(leaf.actionInput).toMatchObject({ initialInput: { text: 'Start a Session for this Workflow' } });
      // The scoped carrier cannot take the Session start that both Full entry points admitted.
      expect(doesRestrictedWorkflowStepNeedRequesterAccountV1({
        actionId: sessionStep.actionId, input: leaf.actionInput, machineId: home.machineId,
        machineRole: 'use', target,
      })).toBe(true);
    }
  }
}, 180_000);

/** The guest's Session process on the owner's computer, which only that computer's daemon reaches. */
async function serveOwnProcess(fixture: Home, guest: Awaited<ReturnType<typeof addGuest>>, sessionId: string, calls: () => RpcHandlerManager) {
  // Only what the OS says about the caller is given: this process is the daemon of this computer.
  const peer = [vi.spyOn(processCustody, 'resolveProcessCustodyPeerIdentityExecutable').mockReturnValue('fixture-peer-identity'),
    vi.spyOn(processCustody, 'observeLocalIpcPeerIdentity').mockResolvedValue({ pid: process.pid, uid: process.getuid?.() ?? null })];
  onTestFinished(() => peer.forEach(spy => spy.mockRestore()));
  const birth = await captureProcessBirthWitness(process.pid);
  enableLocalSessionRpcCalls();
  const end = await registerLocalSessionRpcTarget({ sessionId, credentialToken: guest.credentials.token, rpcCalls: false, admittedStarts: true,
    cancelRequest: () => {}, readTrustedCaller: async () => birth,
    handleRequest: async (request, context) => await calls().handleRequest(request, undefined, 'local_session_channel', context) });
  fixture.cleanups.push(end);
  return end;
}

it("starts an encrypted guest's Run in their own Session on the account they name, and in nobody else's", async () => {
  const started: Record<string, unknown>[] = [];
  let sessionCalls: RpcHandlerManager | undefined;
  const { fixture, guest, unsharedId, unsharedReceived, sessionId, createExecutor, bootstrap } = await openGuestJourney('e2ee', undefined, 'admin', { key: randomBytes(32), serve: calls => {
    sessionCalls = calls;
    calls.registerHandler(SESSION_RPC_METHODS.EXECUTION_RUN_START, async (request: object) => {
      started.push({ ...request });
      return { runId: `run-${started.length}`, callId: 'run-call', sidechainId: 'run-side' };
    });
  } });
  const { home, serverId, features } = fixture;
  const runtime = await createAdmittedPluginRuntimeFixture({
    controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.codex'] },
  });
  fixture.cleanups.push(() => runtime.dispose());
  await serveOwnProcess(fixture, guest, sessionId, () => sessionCalls!);
  const device = await openGuestDevice(fixture, guest, createExecutor, bootstrap, rpc => {
    registerCapabilitiesHandlers(rpc);
    return [RPC_METHODS.CAPABILITIES_DESCRIBE];
  });
  await device.saveActions({});
  const ref = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'current' };
  await runWithServerHttpBaseUrl(home.baseUrl, async () => mutateQualifiedConnectedAccountCredentialV4({ token: device.credentials.token, mutation: { ref,
    authenticationModeId: 'oauth', expectedCredentialRevision: null, metadata: { kind: 'oauth', scopes: [] },
    content: await sealConnectedAccountCredentialForWrite({ credentials: device.credentials, randomBytes, serverBaseUrl: home.baseUrl,
      payload: { v: 1, values: { accessToken: 'current-access', refreshToken: 'current-refresh', expiresAtMs: String(Date.now() + 86_400_000) } } }) } }));
  const connectedServices = { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: ref.accountId } } };
  const start = async (inSession: string, credentials: StoredCredentials, account: object = { connectedServices }) => await runWithServerHttpBaseUrl(home.baseUrl, () => createCliActionExecutorFromCredentials({ credentials,
    externalActionClient: true, serverId, serverApiUrl: home.baseUrl, serverIdentityId: home.serverId, readCredentials: async () => credentials,
    resolveServerFeaturesSnapshot: () => features }).execute('execution.run.start', { sessionId: inSession, intent: 'agent', instructions: 'Check it', permissionMode: 'read_only',
    backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, ...account,
    retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'streaming' }, { surface: 'cli', authority: 'present_user', actionRequestId: randomUUID() }));
  const own = await start(sessionId, device.credentials);
  expect(own, JSON.stringify(own)).toMatchObject({ ok: true, result: { runId: 'run-1' } });
  expect(started).toEqual([expect.objectContaining({ instructions: 'Check it', connectedServices })]);
  // Neither the guest in the owner's Session, nor the computer's owner in the guest's.
  const ownersCredentials: StoredCredentials = { token: home.token, encryption: null };
  for (const refused of [await start(unsharedId, device.credentials), await start(sessionId, ownersCredentials)]) {
    expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false });
  }
  expect(started).toHaveLength(1);
  expect(unsharedReceived).toEqual([]);
  // On the Agent's default their device answers for them: they have set none, so the Run opens on no account of the Session's.
  const onDefault = await start(sessionId, device.credentials, { childSelection: 'agentDefault' });
  expect(onDefault, JSON.stringify(onDefault)).toMatchObject({ ok: true, result: { runId: 'run-2' } });
  expect(started[1]).toMatchObject({ instructions: 'Check it', modelSelection: null, connectedServices: null });
  expect(started[1]).not.toHaveProperty('childSelection');

  // The commands of their own bring the same accounts, under one request of theirs each.
  const command = async (argv: string[], credentials: StoredCredentials = device.credentials) => {
    const output = captureStdoutJsonOutput<{ ok: boolean }>();
    await runWithServerHttpBaseUrl(home.baseUrl, () => handleSessionCommand([...argv, '--json'], { readCredentialsFn: async () => credentials })).finally(() => output.restore());
    return output.json();
  };
  const begin = (word: string, inSession: string, account: object) => [word, 'start', inSession, '--backends', 'codex', '--instructions', 'Check it',
    '--permission-mode', 'read_only', '--input-json', JSON.stringify(account)];
  for (const word of ['delegate', 'plan']) {
    started.length = 0;
    const named = await command(begin(word, sessionId, { connectedServices }));
    expect(named, JSON.stringify(named)).toMatchObject({ ok: true, data: { results: [{ ok: true, result: { runId: 'run-1' } }] } });
    const unnamed = await command(begin(word, sessionId, { childSelection: 'agentDefault' }));
    expect(unnamed, JSON.stringify(unnamed)).toMatchObject({ ok: true, data: { results: [{ ok: true, result: { runId: 'run-2' } }] } });
    expect(started).toEqual([expect.objectContaining({ connectedServices }), expect.objectContaining({ connectedServices: null })]);
    expect(await command(begin(word, unsharedId, { connectedServices }))).toMatchObject({ ok: false });
    expect(await command(begin(word, sessionId, { connectedServices }), ownersCredentials)).toMatchObject({ ok: false });
    expect(started).toHaveLength(2);
  }
  expect(unsharedReceived).toEqual([]);

  // A message to that Run waits at Home, sealed, as the App's does. Nobody writes to a Run of the other person.
  const waiting = async (id: string) => await db.sessionPendingMessage.findMany({ where: { sessionId: id }, select: { authorAccountId: true, targetExecutionRunId: true, content: true } });
  const sent = await command(['run', 'send', sessionId, 'run-1', 'And the tests']);
  expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, data: { runId: 'run-1', sent: true } });
  expect(await command(['run', 'send', unsharedId, 'run-1', 'No'])).toMatchObject({ ok: false });
  expect(await command(['run', 'send', sessionId, 'run-1', 'No'], ownersCredentials)).toMatchObject({ ok: false });
  expect(await waiting(sessionId)).toEqual([{ authorAccountId: guest.accountId, targetExecutionRunId: 'run-1', content: { t: 'encrypted', c: expect.any(String) } }]);
  expect(await waiting(unsharedId)).toEqual([]);
}, 180_000);

const startCommentFixtureReview = (home: Home['home'], credentials: StoredCredentials, reviewId: string, sourceSessionId: string) =>
  runWithServerHttpBaseUrl(home.baseUrl, async () => {
    const records = createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(createCredentialedAccountArtifactStore(credentials)));
    await records.start({ reviewId, title: 'Calculation review', subjectKind: 'repository', sourceKind: 'direct',
      sourceSessionId, reviewerIds: ['reviewer'], startedAt: 1, initialState: 'completed' });
  });

const addCommentFixture = (home: Home['home'], credentials: StoredCredentials, reviewId: string | undefined, sessionId: string, body: string) =>
  runWithServerHttpBaseUrl(home.baseUrl, async () => {
    const comments = createCliReviewCommentActionExecutorFromCredentials({ credentials });
    const created = await comments('reviews.comments.create', { sessionId, ...(reviewId ? { reviewId, roundOrdinal: 1 }
      : { workspace: { machineId: home.machineId, path: '/work' } }),
      anchor: { kind: 'file', filePath: 'calculation.ts' }, snapshot: { kind: 'none', capturedAt: 1 },
      body, authorIntent: 'open', clientMutationId: randomUUID() });
    return ReviewCommentActionOutputSchemasV1['reviews.comments.create'].parse(created).comment;
  });

const runReviewActionAsAgent = (
  home: Home['home'],
  { execute, sessionId }: Pick<Awaited<ReturnType<typeof openSessionActions>>, 'execute' | 'sessionId'>,
  actionId: ActionId,
  input: unknown,
  askedBy?: string,
) => runWithServerHttpBaseUrl(home.baseUrl, () => execute({
  kind: 'action.execute', actionId, input: StrictJsonValueSchema.parse(input), requestId: randomUUID(), surface: 'agent',
  reviewCommentPrincipal: { actor: { kind: 'agent', agentId: 'happier.agent.claude/claude', sessionId } },
  witness: projectAgentRuntimeDaemonServiceTurnWitnessV1({ turnId: randomUUID(), inputId: randomUUID(), userMessageSeq: 1, userMessageSeqs: [1],
    callerPermissionMode: 'yolo', agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
    ...(askedBy ? { actionRequestAttributionV1: { requestRef: 'asked', requester: { serverId: home.serverId, accountId: askedBy },
      persona: { serverId: home.serverId, sessionId }, origin: null } } : {}),
    causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' } }),
}, { sessionId, isCurrent: async () => true }));

it("answers a turn another person asked for only from this Session's Reviews", async () => {
  const fixture = await openHome(undefined, true);
  const { home, ownerCredentials } = fixture;
  await ensureLocalMachineId({ accountId: home.accountId, initialMachineId: home.machineId });
  await updateMachineRegistration(current => ({ ...current, confirmedByServer: true }));
  const requester = await addGuest(fixture, 'plain');
  const ownerSession = await openSessionActions(fixture);
  const otherSession = await openSessionActions(fixture);
  const ownReviewId = randomUUID();
  const otherReviewId = randomUUID();
  await startCommentFixtureReview(home, ownerCredentials, ownReviewId, ownerSession.sessionId);
  await startCommentFixtureReview(home, ownerCredentials, otherReviewId, otherSession.sessionId);
  const ownComment = await addCommentFixture(home, ownerCredentials, ownReviewId, ownerSession.sessionId, 'Review this calculation');
  const otherComment = await addCommentFixture(home, ownerCredentials, otherReviewId, otherSession.sessionId, 'Check this other calculation');
  const list = (reviewId: string, askedBy?: string) =>
    runReviewActionAsAgent(home, ownerSession, 'reviews.comments.list', { reviewId }, askedBy);
  await expect(list(otherReviewId, requester.accountId)).resolves.toMatchObject({
    ok: false, errorCode: 'permission_denied', error: expect.stringContaining('Ask the Session owner to send this request'),
  });
  await expect(list(ownReviewId, requester.accountId)).resolves.toMatchObject({ ok: true, result: { items: [{ id: ownComment.id }] } });
  await expect(list(otherReviewId)).resolves.toMatchObject({ ok: true, result: { items: [{ id: otherComment.id }] } });
}, 180_000);

it.each(['plain', 'e2ee'] as const)('handles a %s Review from its owner’s Session on a shared computer', async (mode) => {
  const fixture = await openHome(undefined, true);
  const { home } = fixture;
  await ensureLocalMachineId({ accountId: home.accountId, initialMachineId: home.machineId });
  await updateMachineRegistration(current => ({ ...current, confirmedByServer: true }));
  await allowForAgent(home.accountId, { 'reviews.comments.bulkTransition': { disabledSurfaces: ['agent'] } });
  const guest = await addGuest(fixture, mode, 'admin');
  const guestSession = await openSessionActions(fixture, guest);
  const { sessionId, bootstrap, issued } = guestSession;
  expect(bootstrap?.credentials.encryption).toBeNull();
  const credentials: StoredCredentials = guest.secret
    ? { ...guest.credentials, encryption: { type: 'legacy', secret: guest.secret } }
    : guest.credentials;
  const reviewId = randomUUID();
  const body = 'Check the calculation';
  await startCommentFixtureReview(home, credentials, reviewId, sessionId);
  const comment = await addCommentFixture(home, credentials, reviewId, sessionId, body);
  const otherAccount = createCliReviewCommentActionExecutorFromCredentials({ credentials: fixture.ownerCredentials });
  await expect(runWithServerHttpBaseUrl(home.baseUrl, () => otherAccount('reviews.comments.get', { reviewId, commentId: comment.id })))
    .rejects.toMatchObject({ code: 'review_comment_encryption_material_unavailable' });
  const ownerSession = await openSessionActions(fixture);
  await expect(runReviewActionAsAgent(home, ownerSession, 'reviews.comments.get', { reviewId, commentId: comment.id }))
    .resolves.toMatchObject({ ok: false, errorCode: 'review_comment_encryption_material_unavailable' });

  const list = await runReviewActionAsAgent(home, guestSession, 'reviews.comments.list', { reviewId });
  const get = await runReviewActionAsAgent(home, guestSession, 'reviews.comments.get', { reviewId, commentId: comment.id });
  const transitionInput = { reviewId, commentIds: [comment.id],
    toState: 'resolved', expectedState: comment.state, expectedServerRevisions: { [comment.id]: comment.serverRevision },
    reason: 'Calculation corrected', clientMutationId: randomUUID() };
  const transition = await runReviewActionAsAgent(home, guestSession, 'reviews.comments.bulkTransition', transitionInput);

  if (mode === 'e2ee') {
    const sharedReviewId = randomUUID();
    await startCommentFixtureReview(home, fixture.ownerCredentials, sharedReviewId, ownerSession.sessionId);
    await db.artifactGrant.create({ data: { artifactId: sharedReviewId, principalKind: 'account',
      accountId: guest.accountId, accessLevel: 'view', createdByAccountId: home.accountId } });
    const loose = await runReviewActionAsAgent(home, guestSession, 'reviews.comments.list', {});
    const shared = await runReviewActionAsAgent(home, guestSession, 'reviews.comments.list', { reviewId: sharedReviewId });
    for (const result of [list, get, transition, loose, shared]) {
      expect(result).toMatchObject({ ok: false, errorCode: 'review_comment_encryption_material_unavailable', effectAttempted: false });
      if (result.ok) throw new Error('Expected the Review to stay encrypted');
      expect(formatHappierMcpToolFailure(result).content).toEqual([
        expect.objectContaining({ type: 'text', text: expect.stringContaining(
          'This Session can’t open Review comments on this computer because your account is encrypted. Open Happier to read the comments and mark findings you have permission to change.') }),
      ]);
    }
    return;
  }
  expect({ list, get, transition }, JSON.stringify([list, get, transition].map(outcome => outcome.ok ? 'ok' : {
    code: outcome.errorCode, phase: outcome.failureCause?.phase, reason: outcome.failureCause?.nativeErrorReason, message: outcome.error,
  }))).toMatchObject({
    list: { ok: true, result: { items: [{ id: comment.id, body }] } },
    get: { ok: true, result: { comment: { id: comment.id, body } } },
    transition: { ok: true, result: { updated: [{ id: comment.id, state: 'resolved' }], failed: [] } },
  });
  expect(issued.map(prepared => prepared && 'authorization' in prepared ? prepared.authorization?.binding : undefined))
    .toContainEqual(expect.objectContaining({ actionId: 'reviews.comments.bulkTransition', accountId: guest.accountId,
      custodianAccountId: home.accountId, authentication: expect.objectContaining({ kind: 'account' }),
      sessionActionOrigin: expect.objectContaining({ caller: expect.objectContaining({ kind: 'session', sessionId }) }) }));

  // A comment of the Session that belongs to no Review.
  const loose = await addCommentFixture(home, credentials, undefined, sessionId, 'Rename this variable');
  await expect(runReviewActionAsAgent(home, guestSession, 'reviews.comments.list', { sessionId }))
    .resolves.toMatchObject({ ok: true, result: { items: [{ id: loose.id }] } });

  const otherHost = await addGuest(fixture, 'plain');
  const refusal = { ok: false, errorCode: 'permission_denied', error: expect.stringContaining('Ask the Session owner to send this request') };
  const anotherSession = await openSessionActions(fixture, guest);
  const anotherReviewId = randomUUID();
  await startCommentFixtureReview(home, credentials, anotherReviewId, anotherSession.sessionId);
  await expect(runReviewActionAsAgent(home, guestSession, 'reviews.comments.list', { reviewId: anotherReviewId }, otherHost.accountId))
    .resolves.toMatchObject(refusal);
  await expect(runReviewActionAsAgent(home, guestSession, 'reviews.comments.list', { reviewId, includeHistory: true }, otherHost.accountId))
    .resolves.toMatchObject({ ok: true, result: { items: [{ id: comment.id }] } });
  await expect(runReviewActionAsAgent(home, guestSession, 'reviews.comments.list', { reviewId: anotherReviewId }))
    .resolves.toMatchObject({ ok: true, result: { items: [] } });
  const signedByOtherInstallation = createCliReviewCommentActionExecutorFromCredentials({
    credentials,
    resolvePrincipalSigningContext: async () => ({ machineId: otherHost.machineId, installationId: otherHost.installationId,
      privateKeyBase64Url: encodeBase64(otherHost.installation.secretKey, 'base64url') }),
  });
  await expect(runWithServerHttpBaseUrl(home.baseUrl, () => signedByOtherInstallation('reviews.comments.list', { reviewId }, {
    principal: { actor: { kind: 'agent', agentId: 'happier.agent.claude/claude', sessionId } },
  }))).rejects.toMatchObject({ code: 'review_comment_permission_denied' });

  const sharedReviewId = randomUUID();
  await startCommentFixtureReview(home, fixture.ownerCredentials, sharedReviewId, ownerSession.sessionId);
  await db.artifactGrant.create({ data: { artifactId: sharedReviewId, principalKind: 'account',
    accountId: guest.accountId, accessLevel: 'edit', createdByAccountId: home.accountId } });
  const asGuest = createCliReviewCommentActionExecutorFromCredentials({ credentials });
  await expect(runWithServerHttpBaseUrl(home.baseUrl, () => asGuest('reviews.comments.list', { reviewId: sharedReviewId })))
    .resolves.toMatchObject({ items: [] });
  await expect(runReviewActionAsAgent(home, guestSession, 'reviews.comments.list', { reviewId: sharedReviewId }))
    .resolves.toMatchObject({ ok: false, errorCode: 'review_comment_permission_denied' });

  await allowForAgent(guest.accountId, { 'reviews.comments.bulkTransition': { disabledSurfaces: ['agent'] } });
  const guestWithActionOff = await openSessionActions(fixture, guest);
  await expect(runReviewActionAsAgent(home, guestWithActionOff, 'reviews.comments.bulkTransition', { ...transitionInput, clientMutationId: randomUUID() }))
    .resolves.toMatchObject({ ok: false, errorCode: 'action_disabled', failureCause: { nativeErrorReason: 'disabled_by_settings' } });

  if (!transition.ok) throw new Error('Expected the bulk transition to resolve the comment');
  const { updated: [resolved] } = ReviewCommentActionOutputSchemasV1['reviews.comments.bulkTransition'].parse(transition.result);
  if (!resolved) throw new Error('Expected one resolved comment');
  const reopened = await runReviewActionAsAgent(home, guestSession, 'reviews.comments.transition', { reviewId, commentId: comment.id,
    toState: 'open', expectedState: 'resolved', expectedServerRevision: resolved.serverRevision, clientMutationId: randomUUID() });
  expect(reopened, reopened.ok ? undefined : `${reopened.errorCode}: ${reopened.error}`)
    .toMatchObject({ ok: true, result: { comment: { id: comment.id, state: 'open' } } });
});

async function exerciseEncryptedGuestReview(chooseRunner: boolean) {
  // The Session's own process notes what it is asked to start; the Agent itself isn't started here.
  const started: Record<string, unknown>[] = [];
  let sessionCalls: RpcHandlerManager | undefined;
  const key = randomBytes(32);
  const { fixture, guest, sessionId, createExecutor, bootstrap, run, installed } = await openGuestJourney('e2ee', undefined, 'admin', { key, serve: calls => {
    sessionCalls = calls;
    const receives = (method: string, answer: (runId: string) => object) => calls.registerHandler(method, async (request: { display?: { groupId?: string } }, context) => {
      const env = createEnvKeyScope([REQUESTER_SESSION_CREDENTIAL_FILE_ENV, REQUESTER_SESSION_ID_ENV]);
      env.patch({ [REQUESTER_SESSION_CREDENTIAL_FILE_ENV]: requesterSessionCredentialPath({ happyHomeDir: configuration.happyHomeDir, sessionId, attribution: { serverId: fixture.serverId } }),
        [REQUESTER_SESSION_ID_ENV]: sessionId });
      const held = (await takeRunStartHandoverForSession(context?.localActionContext?.actionRequestId).finally(() => env.restore()))?.review;
      // A start signed for this computer carries the Review's key; a new round from their device hands it over with its sign-in.
      const signed = context?.localActionContext?.externalActionExecutionAuthorization;
      const carried = (await import('../sessionEncryption/requesterAccountActionContext')).readRequesterReviewKey(signed);
      started.push({ ...request, key: held?.reviewRunKey ?? (carried && { discussionId: request.display?.groupId, reviewDataKey: encodeBase64(carried.dataKey), dataEncryptionKey: carried.dataEncryptionKey }),
        asks: held ? readAccountIdFromToken(held.credentials.token) : signed?.binding.accountId });
      return answer(`review-run-${started.length}`);
    });
    receives(SESSION_RPC_METHODS.EXECUTION_RUN_START, runId => ({ runId, callId: 'review-call', sidechainId: 'review-side' }));
    receives(SESSION_RPC_METHODS.EXECUTION_RUN_ACTION, runId => ({ ok: true, result: { v: 1, kind: 'native', runId, callId: 'review-call', sidechainId: 'review-side',
      reviewRound: { reviewId: 'the-review', roundOrdinal: 2 } } }));
  } }, true);
  const { home, serverId, features } = fixture;
  const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: ['happier.agent.claude', 'happier.scm.backend.git'] } });
  fixture.cleanups.push(() => runtime.dispose());
  const endOwnProcess = await serveOwnProcess(fixture, guest, sessionId, () => sessionCalls!);
  const device = await openGuestDevice(fixture, guest, createExecutor, bootstrap, rpc => {
    const filesystem = createFilesystemEffectAdmission({ readAgentIsolation: keepsNobodyApart, resolveHomeServerIdentityId: async () => home.serverId,
      resolveHostIdentity: async () => ({ machineId: home.machineId, installationId: home.installationId, custodianAccountId: home.accountId }),
      // The daemon reads whose Session it is, and that it runs in no managed target, with what it keeps for that Session.
      readRetainedSessionWorkspace: async (id, signal, candidatePath) => await readOwnSessionMachineWorkspace({ sessionId: id, signal, candidatePath,
        credentials: bootstrap!.credentials, serverHttpBaseUrl: home.baseUrl, machineId: home.machineId, currentMachineHost: '', currentMachineHomeDir: '' }) });
    registerScmHandlers(rpc, home.baseDir, { machineId: home.machineId, registry: createTestGitScmBackendRegistry(),
      selectWorkspaceSource: filesystem.selectWorkspaceSource, admitWorkspaceSource: filesystem.rpc, resolveRequester: filesystem.resolveRpcRequester });
    return [RPC_METHODS.SCM_STATUS_SNAPSHOT, RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE, RPC_METHODS.SCM_BACKEND_DESCRIBE,
      RPC_METHODS.SCM_DIFF_FILE, RPC_METHODS.SCM_CHANGE_INCLUDE, RPC_METHODS.SCM_COMMIT_CREATE];
  });
  installed!.installHandlers(device.ingress);
  await startSessionHere(fixture, guest, true, 12_371, { sessionId, key });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: home.baseDir, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.name', 'Guest test');
  git('config', 'user.email', 'guest@example.test');
  await writeFile(join(home.baseDir, 'changed.txt'), 'one\n');
  git('add', 'changed.txt');
  git('commit', '-qm', 'first');
  await writeFile(join(home.baseDir, 'changed.txt'), 'two\n');
  await device.saveActions({});
  const scm = (method: string, input: object = {}) => callExactMachineRpc({ credentials: device.credentials,
    serverUrl: home.baseUrl, machineId: home.machineId, method, authorization: { kind: 'session.write', sessionId },
    request: { cwd: home.baseDir, ...input } });
  expect(await scm(RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE, { sessionId, source: { kind: 'workingTree' }, projection: { kind: 'index' } }))
    .toMatchObject({ success: true, comparison: { repository: { rootPath: home.baseDir } } });
  expect(await scm(RPC_METHODS.SCM_STATUS_SNAPSHOT)).toMatchObject({ success: true, snapshot: { repo: { rootPath: home.baseDir } } });
  expect(await scm(RPC_METHODS.SCM_DIFF_FILE, { path: 'changed.txt' })).toMatchObject({ success: true, diff: expect.stringContaining('+two') });
  fixture.signatures.length = 0;
  const engineId = 'agent:happier.agent.claude/claude';
  const act = async (actionId: 'review.start' | 'review.new_round', input: object, named: { machineId?: string } = {}) => await runWithServerHttpBaseUrl(home.baseUrl, () =>
    createCliActionExecutorFromCredentials({ ...named, credentials: device.credentials, externalActionClient: true, serverId, serverApiUrl: home.baseUrl,
      serverIdentityId: home.serverId, readCredentials: async () => device.credentials, resolveServerFeaturesSnapshot: () => features })
      .execute(actionId, { sessionId, ...input }, { surface: 'cli', authority: 'present_user', actionRequestId: randomUUID() }));
  const runnerAgentTarget = chooseRunner
    ? { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }
    : undefined;
  const review = await act('review.start', { instructions: 'Check it', permissionMode: 'read_only',
    reviewers: [{ kind: 'engine', engineId, ...(runnerAgentTarget ? { runnerAgentTarget } : {}) }],
    source: { kind: 'workingTree' } });
  const facts = JSON.stringify({ review, started, signatures: fixture.signatures });
  expect(review.ok, facts).toBe(true);
  const record = await db.artifact.findFirstOrThrow({ where: { accountId: guest.accountId, reviewMetadata: { isNot: null } }, select: { id: true, dataEncryptionKey: true } });
  expect(review, facts).toMatchObject({ ok: true, result: { intent: 'review', reviewRound: { reviewId: record.id, roundOrdinal: 1 },
    results: [{ ok: true, result: { runId: 'review-run-1' } }] } });
  // The engine came from the owner's computer, and that computer got the one Review's key with this person's request.
  expect(started, facts).toEqual([expect.objectContaining({ intent: 'review', asks: guest.accountId, permissionMode: 'read_only',
    ...(runnerAgentTarget ? { runnerAgentTarget } : {}),
    backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    key: { discussionId: record.id, reviewDataKey: expect.any(String), dataEncryptionKey: Buffer.from(record.dataEncryptionKey).toString('base64') } })]);
  // One start was signed for that computer, and the Review it saved is the guest's alone.
  expect(fixture.signatures.map(path => path.split('/').at(-2)), facts).toEqual(['review.start']);
  expect(await db.artifact.count({ where: { accountId: home.accountId, reviewMetadata: { isNot: null } } })).toBe(0);

  // A new round goes to the same process, with the same Review's key. The computer keeps which Review the finished Run belongs to.
  const startedBy = { serverId, accountId: guest.accountId, machineId: home.machineId, installationId: home.installationId };
  await retainExecutionRunState({ runId: 'review-run-1', callId: 'review-call', sidechainId: 'review-side', sessionId, depth: 0, intent: 'review',
    backendId: 'claude', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, instructions: 'Check it', permissionMode: 'read_only',
    retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
    intentInput: { reviewRound: { reviewId: record.id, roundOrdinal: 1 } }, requesterWorkAttributionV1: startedBy }, undefined, startedBy);
  const attachedRound = await run('review.new_round', { runId: 'review-run-1', sessionId });
  const retainedRound = await run('review.new_round', { runId: 'review-run-1', continuedReviewId: record.id });
  const newRoundInApp = { ok: false, error: 'Open this Review in the app and press New round.' };
  expect([attachedRound, retainedRound]).toMatchObject([
    { ...newRoundInApp, errorCode: 'pq_account_foreign_machine' },
    { ...newRoundInApp, errorCode: 'encryption_material_unavailable', effectAttempted: false },
  ]);
  expect(started).toHaveLength(1);

  const next = await act('review.new_round', { runId: 'review-run-1', continuedReviewId: record.id });
  expect(next, JSON.stringify({ next, started })).toMatchObject({ ok: true, result: { runId: 'review-run-2' } });
  expect(started[1]).toMatchObject({ runId: 'review-run-1', actionId: 'review.new_round', asks: guest.accountId, key: { discussionId: record.id } });
  // The Run's own command asks for the same round.
  const byCommand = captureStdoutJsonOutput<{ ok: boolean }>();
  await runWithServerHttpBaseUrl(home.baseUrl, () => handleSessionCommand(['run', 'action', sessionId, 'review-run-1', 'review.new_round', '--input-json',
    JSON.stringify({ continuedReviewId: record.id }), '--json'], { readCredentialsFn: async () => device.credentials })).finally(() => byCommand.restore());
  expect(byCommand.json(), JSON.stringify(byCommand.json())).toMatchObject({ ok: true });
  expect(started[2]).toEqual(started[1]);
  started.length = 2;

  // The same when they name that computer, and with the command of its own: the engines are still the ones of that computer.
  fixture.signatures.length = 0;
  const named = await act('review.start', { instructions: 'Check it', permissionMode: 'read_only', reviewers: [{ kind: 'engine', engineId }],
    source: { kind: 'workingTree' } }, { machineId: home.machineId });
  expect(named, JSON.stringify(named)).toMatchObject({ ok: true, result: { results: [{ ok: true, result: { runId: 'review-run-3' } }] } });
  expect(fixture.signatures.map(path => path.split('/').at(-2))).toEqual(['review.start']);
  const output = captureStdoutJsonOutput<{ ok: boolean }>();
  await runWithServerHttpBaseUrl(home.baseUrl, () => cmdSessionReviewStart(['review', 'start', sessionId, '--engines', engineId, '--instructions', 'Check it',
    '--permission-mode', 'read_only', '--json'], { readCredentialsFn: async () => device.credentials })).finally(() => output.restore());
  expect(output.json(), JSON.stringify(output.json())).toMatchObject({ ok: true });
  expect(started).toHaveLength(4);
  expect(fixture.signatures.map(path => path.split('/').at(-2))).toEqual(['review.start', 'review.start']);

  expect(await scm(RPC_METHODS.SCM_CHANGE_INCLUDE, { paths: ['changed.txt'] })).toMatchObject({ success: true });
  expect(git('diff', '--cached', '--name-only').trim()).toBe('changed.txt');
  const committed = await scm(RPC_METHODS.SCM_COMMIT_CREATE, { message: 'guest change' });
  expect(committed, JSON.stringify(committed)).toMatchObject({ success: true });
  expect(git('log', '-1', '--format=%s').trim()).toBe('guest change');

  // The Session has stopped: both say what the person can do, and start nothing.
  await endOwnProcess();
  const again = await act('review.new_round', { runId: 'review-run-1', continuedReviewId: record.id });
  const another = await act('review.start', { instructions: 'Check it', permissionMode: 'read_only', reviewers: [{ kind: 'engine', engineId }],
    source: { kind: 'workingTree' } });
  const stopped = { errorCode: 'requester_session_custody_unavailable', error: SESSION_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1,
    failureCause: { phase: 'execution_authorization', nativeErrorReason: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } };
  expect(again, JSON.stringify(again)).toMatchObject({ ok: false, ...stopped });
  expect(another, JSON.stringify(another)).toMatchObject({ result: { results: [{ ok: false, ...stopped }] } });
  expect(started).toHaveLength(4);
}

it("starts a Review in an encrypted guest's Session from their own device, with the engines of the owner's computer",
  () => exerciseEncryptedGuestReview(false), 180_000);

it("starts a Review with an explicitly chosen runner on the owner's computer in an encrypted guest's Session",
  () => exerciseEncryptedGuestReview(true), 180_000);

it("captures one comparison for a guest's Review of a folder on the owner's computer, then starts its reviewer", async () => {
  const { fixture, guest, createExecutor, bootstrap, installed } = await openGuestJourney('plain', undefined, 'admin', undefined, true);
  const { home } = fixture;
  if (!installed) throw new Error('Missing installed Machine');
  // The Home has confirmed this computer's registration.
  await ensureLocalMachineId({ accountId: home.accountId, initialMachineId: home.machineId });
  await updateMachineRegistration(current => ({ ...current, confirmedByServer: true }));
  const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.scm.backend.git', 'happier.agent.claude'] } });
  fixture.cleanups.push(() => runtime.dispose());
  const device = await openGuestDevice(fixture, guest, createExecutor, bootstrap);
  installed.installHandlers(device.ingress);
  await device.saveActions({});
  const cwd = join(home.baseDir, 'reviewed');
  await mkdir(cwd);
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.name', 'Guest test');
  git('config', 'user.email', 'guest@example.test');
  await writeFile(join(cwd, 'changed.txt'), 'one\n');
  git('add', 'changed.txt');
  git('commit', '-qm', 'first');
  await writeFile(join(cwd, 'changed.txt'), 'two\n');

  // Only watches the computer's real receiver. A comparison that enters it again would never end, so the second entry stops it.
  const receive = installed.machine.invokeLocalMachineAction.bind(installed.machine);
  const received: string[] = [];
  const answers: Record<string, unknown> = {};
  vi.spyOn(installed.machine, 'invokeLocalMachineAction').mockImplementation(async (method, request, options) => {
    received.push(method);
    if (method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE && received.filter(entry => entry === method).length > 1) {
      throw new Error('The comparison entered its receiver again');
    }
    return answers[method] = await receive(method, request, options);
  });
  const engineId = 'agent:happier.agent.claude/claude';
  // As the App sends it: the person's own press, signed by the Home for this computer.
  const [actionId, requestId, target] = ['review.start' as const, randomUUID(), { kind: 'machine' as const, machineId: home.machineId }];
  const input = { target: { kind: 'detached' }, cwd, instructions: 'Check it', permissionMode: 'read_only',
    source: { kind: 'workingTree', area: 'pending' }, base: { kind: 'none' }, reviewers: [{ kind: 'engine', engineId }] };
  const invocation = projectExternalActionRequesterInvocationV1({ actionId, account: { accountId: guest.accountId, serverId: home.serverId }, target,
    context: { surface: 'ui', actionCaller: { kind: 'host' }, authority: 'present_user' },
    requesterPolicy: { requestId, input, settings: { v: 1, actions: {} }, settingsVersion: 1 } });
  if (!invocation || 'ok' in invocation) throw new Error('The device sent no request');
  const review = await runWithServerHttpBaseUrl(home.baseUrl, () => dispatchOriginalAccountAction({ actionId, input, requestId, target,
    credentials: device.credentials, serverHttpBaseUrl: home.baseUrl, serverIdentityId: home.serverId, authority: 'present_user', invocation }));
  const facts = JSON.stringify({ review, received, answers, signatures: fixture.signatures });
  const entries = (method: string) => received.filter(entry => entry === method).length;
  expect(entries(RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE), facts).toBe(1);
  expect(answers[RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE], facts).toMatchObject({ success: true, comparison: { repository: { rootPath: cwd } } });
  expect(JSON.stringify(answers[RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE]), facts).toContain('changed.txt');
  expect(entries(SESSION_RPC_METHODS.EXECUTION_RUN_START), facts).toBe(1);
}, 180_000);

it("runs no command for an encrypted guest who can only use the computer", async () => {
  const { fixture, guest, run, createExecutor } = await openGuestJourney('e2ee');
  const device = await openGuestDevice(fixture, guest, createExecutor);
  await device.saveActions({}, commandAllowed);
  await device.sendAnyRequest();
  const refused = await run('machines.command.run', { command: 'pwd' });
  expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, details: { reason: 'machine_manage_required' } });
}, 180_000);

it.each(['view', 'admin'] as const)("saves what a plain guest's Agent changes in its own Session (%s)", async level => {
  const { sessionId, run } = await openGuestJourney('plain', undefined, level);
  for (const [actionId, input] of [['session.title.set', { sessionId, title: 'From the Agent' }], ['session.bot.set', { sessionId, bot: { kind: 'bot' } }],
    ['session.status.set_reason', { reason: 'Waiting' }]] as const) {
    const saved = await run(actionId, input);
    expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
  }
  expect(JSON.parse((await readRow(sessionId)).metadata)).toMatchObject({ summary: { text: 'From the Agent' }, bot: { kind: 'bot' } });
}, 180_000);

it("leaves what an encrypted guest's Agent changes in its own Session to that Session's process, which alone holds the key", async () => {
  const { fixture, guest, sessionId, ownId, run, createExecutor, bootstrap } = await openGuestJourney('e2ee', undefined, 'admin', { key: randomBytes(32),
    serve: calls => { calls.registerHandler('abort', async () => null); } });
  const { serverId } = fixture;
  const device = await openGuestDevice(fixture, guest, createExecutor, bootstrap);
  await device.saveActions({});
  await device.sendAnyRequest();
  const before = await readRow(sessionId);
  const ownProcess = { ok: false, errorCode: 'session_field_saved_by_own_process' };
  for (const [actionId, input] of [['session.title.set', { sessionId, title: 'From the Agent' }], ['session.bot.set', { sessionId, bot: { kind: 'bot' } }],
    ['session.bot.face.set', { sessionId, face: { style: 'solid' } }], ['session.status.set_reason', { reason: 'Waiting' }],
    ['session.status.set_progress', { progress: { done: 1, total: 2 } }], ['session.status.clear', {}],
    ['session.context.update', { sessionId, serverId, expectedMetadataRevision: 0, intent: { kind: 'detach', entryId: 'notes' } }],
    ['session.memory.set', { sessionId, serverId, expectedMetadataRevision: 0, enabled: false }]] as const) {
    expect(await run(actionId, input), actionId).toMatchObject(ownProcess);
  }
  // This one asks the person first, and nobody here could prepare that question.
  expect(await run('session.approval_profile.set', { sessionId, serverId, expectedMetadataRevision: 0, approvalProfileId: null }))
    .toMatchObject({ ok: false, errorCode: 'session_field_not_saved' });
  // Its other Sessions have their own process.
  await db.session.update({ where: { id: ownId }, data: { encryptionMode: 'e2ee' } });
  const other = await run('session.title.set', { sessionId: ownId, title: 'From the Agent' });
  expect(other, JSON.stringify(other)).toMatchObject({ ok: false });
  expect(other).not.toMatchObject(ownProcess);
  // What the guest switched off stays off.
  await device.saveActions({ 'session.title.set': { disabledSurfaces: ['agent'] } });
  await device.sendAnyRequest();
  expect(await run('session.title.set', { sessionId, title: 'From the Agent' })).toMatchObject({ ok: false, errorCode: 'action_disabled' });
  expect(await readRow(sessionId)).toMatchObject({ metadata: before.metadata, metadataVersion: before.metadataVersion });
}, 180_000);

it('keeps a refused signature refused, and keeps asking for one in the owner\'s own Session', async () => {
  const { fixture, run, executed } = await openGuestJourney('plain');
  const refused = await run('sessions.external.status.get', { sessionId: 'external' });
  expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false });
  expect(fixture.signatures).toHaveLength(1);
  expect(executed).toEqual([]);

  const owners = await openSessionActions(fixture);
  await owners.run('session.status.get', { sessionId: owners.sessionId });
  expect(fixture.signatures).toHaveLength(2);
}, 180_000);

it.each(['full', 'restricted'] as const)('inspects an Office file as the encrypted guest’s Agent with %s access to an encrypted owner’s computer', async accessClass => {
  const fixture = await openHome(undefined, false, true);
  const { home, serverId, ownerCredentials, features } = fixture;
  const guest = await addGuest(fixture, 'e2ee', 'admin', accessClass, true);
  const key = randomBytes(32);
  const workspace = { id: 'guest-checkout', serverId: home.serverId, machineId: home.machineId, rootPath: join(home.baseDir, 'repo'),
    projectKey: 'guest-project', createdAtMs: 1 };
  const directory = join(workspace.rootPath, 'sub');
  await mkdir(directory, { recursive: true });
  const editId = formatQualifiedPluginActionId({ pluginId: DOCUMENT_PREVIEWS_PLUGIN_ID, localId: OFFICE_ACTION_IDS.edit });
  const mustAsk = { [editId]: { approvalRequiredSurfaces: ['agent'] as const } };
  const actionChoices = projectRequesterActionChoicesV1(normalizeActionsSettingsV1({
    v: 1, defaultsMigration: ACTIONS_SETTINGS_DEFAULTS_MIGRATION_V1, actions: mustAsk,
  }), 2);
  const actions = await openSessionActions(fixture, guest, {
    directory,
    actionChoices,
    key,
    serve: calls => calls.registerHandler('abort', async () => null),
    beforeBootstrap: sessionId => startSessionHere(fixture, guest, true, undefined,
      { sessionId, key, directory: workspace.rootPath, project: { rows: { workspaceRefs: [workspace] } } }),
  });
  expect(await inTx(tx => listMachineAccessGrantsInTx(tx, {
    actorAccountId: guest.accountId, machineId: home.machineId, includeAccessClass: true,
  }))).toMatchObject({ access: { resourceMode: 'e2ee', accessState: 'ready', effectiveAccessClass: accessClass, sessionStart: 'scoped' } });
  const kept = await readKeptScopedSession(actions.sessionId);
  expect(kept?.scopedSessionRequester.start?.binding).toMatchObject({
    accountId: guest.accountId, machineId: home.machineId, restrictedTarget: true,
  });
  const { openOwnSessionHere } = await import('../spawn/resolveRestrictedDaemonSessionAttach');
  const opened = await openOwnSessionHere({ sessionId: actions.sessionId, person: {
    homeServerIdentityId: home.serverId, attribution: { serverId, accountId: guest.accountId, machineId: home.machineId, installationId: home.installationId },
  }, home: { token: ownerCredentials.token, serverId, serverHttpBaseUrl: home.baseUrl } });
  expect(opened?.material.mode).toBe('e2ee');
  if (opened?.material.mode === 'e2ee') opened.material.dataEncryptionKey.fill(0);
  expect(await opened?.readProjectWorkspace()).toMatchObject({ resolution: { kind: 'resolved', ref: workspace } });
  const machine = actions.installed?.machine;
  if (!machine) throw new Error('Missing installed machine');
  const openFilesystem = vi.fn((request: Parameters<typeof machine.openPluginWorktreeCheckout>[0]) =>
    machine.openPluginWorktreeCheckout(request));
  const { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } = await import('@happier-dev/plugins-design');
  const designRender = createDaemonDesignRenderRoute({
    credentials: ownerCredentials, serverId, serverHttpBaseUrl: home.baseUrl,
    reverse: async () => { throw new Error('Repository lint uses the daemon renderer'); },
    readSessionAccountId: () => guest.accountId,
    sessionImages: createSessionImageMediaWriter({ workingDirectory: home.baseDir, storage: 'daemon',
      pathAllowanceRegistry: createTransferPathAllowanceRegistry() }),
    async render([frame]) {
      expect(frame).toMatchObject({ html: expect.stringContaining('Approved contract scene') });
      return { ok: true, observations: [{ kind: 'lint/geometry', nodes: [] }] };
    },
  });
  const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: [DOCUMENT_PREVIEWS_PLUGIN_ID, DESIGN_PLUGIN_ID, DATABASE_PLUGIN_ID_V1],
      runtimeActionExecute: createDaemonRuntimeActionExecutor({ env: {}, resolveServerFeaturesSnapshot: () => undefined,
        resolveRouteOwners: () => ({ designRender }) }), resolveCurrentMachineId: () => home.machineId,
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: home.machineId, serverIdentityId: home.serverId }),
      openWorktreeCheckout: openFilesystem } });
  fixture.cleanups.push(() => runtime.dispose());
  // The receiving computer can reopen only the scoped runner's sign-in. The guest device below holds the Account key.
  expect(actions.bootstrap?.credentials.encryption).toBeNull();
  const requesters = new Map([[actions.sessionId, actions.bootstrap]]);
  const device = await openGuestDevice(fixture, guest, actions.createExecutor, id => requesters.get(id));
  await device.saveActions(mustAsk);
  await device.sendAnyRequest();
  const file = 'contract.pptx';
  const original = await readFile(resolve(import.meta.dirname,
    '../../../../../packages/plugins/document-previews/test/office/fixtures/a.pptx'));
  await writeFile(join(workspace.rootPath, file), original);
  await writeFile(join(home.baseDir, file), original);
  await symlink(home.baseDir, join(workspace.rootPath, 'outside'), process.platform === 'win32' ? 'junction' : 'dir');
  const source = { kind: 'workspaceFile', workspaceId: workspace.id, machineId: home.machineId, path: file };
  const inspect = (override: Partial<typeof source> = {}, run = actions.run) => run(ACTION_INVOKE_ACTION_ID_V1, {
    action: { pluginId: DOCUMENT_PREVIEWS_PLUGIN_ID, localId: OFFICE_ACTION_IDS.inspect },
    input: { address: { v: 1, label: file, source: { ...source, ...override },
      place: { format: 'pptx', slide: 0, shapeId: 'slide:0:256:shape:0' } } },
  });
  const result = await inspect();
  const prepared = actions.issued.flatMap(entry => entry && 'authorization' in entry ? [{
    action: entry.authorization.binding.actionId,
    rows: entry.authorization.requesterAccountProjection?.projectRequestRows === null ? 'withheld' : 'absent or supplied',
  }] : []);
  expect(prepared).toEqual(expect.arrayContaining([{ action: ACTION_INVOKE_ACTION_ID_V1, rows: 'withheld' }]));
  expect(result, JSON.stringify({ result, prepared })).toMatchObject({
    ok: true, result: { kind: 'inspected', pptxText: { text: 'Slide one' } },
  });
  if (!result.ok) throw new Error('Office did not inspect the checkout file');
  const inspected = OfficeInspectResultSchema.parse(result.result);
  if (!('pptxText' in inspected)) throw new Error('Office did not return the inspected slide text');
  const { installVitestRnShim } = await import('../../../../ui/sources/dev/vitestRnShim');
  installVitestRnShim();
  const { createHomeGovernanceHarness } = await import('../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness');
  const { loadSyncSingletonForTests } = await import('../../../../ui/sources/dev/testkit/harness/syncSingletonLoader');
  const { setRuntimeFetch, resetRuntimeFetch } = await import('../../../../ui/sources/utils/system/runtimeFetch');
  const { captureActiveServerRuntimeTarget, publishActiveServerRuntimeOrigin } =
    await import('../../../../ui/sources/sync/domains/server/serverProfiles');
  const { TokenStorage, deriveRecoveryContentKey } = await import('../../../../ui/sources/auth/storage/tokenStorage');
  const homes = createHomeGovernanceHarness();
  if (!guest.secret) throw new Error('The deciding device needs its Account key');
  const credentials = { token: device.credentials.token, encryption: {
    ...deriveRecoveryContentKey(guest.secret), contentRoot: encodeBase64(deriveAccountContentRootV2(guest.secret)),
  } };
  const appServerId = await homes.addHome({ name: 'Guest App', serverUrl: home.baseUrl, serverIdentityId: home.serverId,
    accountId: guest.accountId, accountEncryptionMode: 'e2ee', currentAccount: true, credentials, persistCredentials: false });
  const nativeFetch = globalThis.fetch;
  const decisionResponses: string[] = [];
  setRuntimeFetch(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== home.baseUrl) return homes.request(input, init);
    const response = await nativeFetch(input, init);
    if (url.pathname.startsWith('/v1/actions/approval.request.decide') && response.ok) decisionResponses.push(url.pathname);
    return response;
  });
  const tokenStorage = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue(credentials);
  fixture.cleanups.push(async () => { tokenStorage.mockRestore(); resetRuntimeFetch(); await homes.reset(); });
  expect(publishActiveServerRuntimeOrigin({ target: captureActiveServerRuntimeTarget(), leaseId: 'guest-app', runtimeOrigin: home.baseUrl, carrier: 'https' })).toBe(true);
  await loadSyncSingletonForTests();
  const { createDefaultActionExecutor } = await import('../../../../ui/sources/sync/ops/actions/defaultActionExecutor');
  const app = createDefaultActionExecutor();
  const decide = (artifactId: string, decision: 'approve' | 'reject' | 'cancel' = 'approve') =>
    app.execute('approval.request.decide', { artifactId, decision }, { surface: 'ui', authority: 'present_user', serverId: appServerId });
  const decideInCli = (artifactId: string, person = { accountId: guest.accountId, credentials: device.credentials }) =>
    runWithServerHttpBaseUrl(home.baseUrl, () => createCliActionExecutorFromCredentials({
      credentials: person.credentials, externalActionClient: true, serverId, serverApiUrl: home.baseUrl,
      serverIdentityId: home.serverId, readCredentials: async () => person.credentials, resolveServerFeaturesSnapshot: () => features,
    }).execute('approval.request.decide', { artifactId, decision: 'approve' }, { surface: 'cli', authority: 'present_user', serverId,
      runtimeAccountId: person.accountId, actionCaller: { kind: 'host' } }));
  const readAsk = (artifactId: string) => runWithServerHttpBaseUrl(home.baseUrl, () => createCliApprovalsArtifactStore({
    credentials: device.credentials, serverId, serverIdentityId: home.serverId, serverHttpBaseUrl: home.baseUrl,
  }).targetActionApprovalsGet({ artifactId }));
  const askEdit = async (target: typeof inspected, text: string, run = actions.run) => {
    const knownAsks = new Set((await db.artifact.findMany({ where: { accountId: guest.accountId } })).map(({ id }) => id));
    const edit = run(ACTION_INVOKE_ACTION_ID_V1, {
      action: { pluginId: DOCUMENT_PREVIEWS_PLUGIN_ID, localId: OFFICE_ACTION_IDS.edit },
      input: { address: target.address, operations: [{ kind: 'replaceText', place: target.operationPlace, text }] },
    });
    const { artifactId } = await Promise.race([
      vi.waitFor(async () => {
        const added = (await db.artifact.findMany({ where: { accountId: guest.accountId } })).filter(({ id }) => !knownAsks.has(id));
        if (added.length !== 1) throw new Error('No Office approval request yet');
        return { artifactId: added[0]!.id };
      }, { timeout: 20_000 }),
      edit.then(early => ActionApprovalRequestCreatedResultSchema.parse(early.ok ? early.result : early)),
    ]);
    return { artifactId, edit };
  };
  const inspectSlide = async (override = {}) => {
    const answer = await inspect(override);
    if (!answer.ok) throw new Error(answer.error);
    const slide = OfficeInspectResultSchema.parse(answer.result);
    if (!('pptxText' in slide)) throw new Error('Office did not return the inspected slide text');
    return slide;
  };
  const approved = { ok: true, result: { status: 'executed', execution: { ok: true } } };
  const wrongProject = { ok: false, errorCode: 'project_not_part_of_session',
    error: 'This Project isn’t part of this Session. Choose it under “Change project”, or start a new Session in it, to work on its files.' };
  const expectNoFileOrAccountRows = async <T>(act: () => Promise<T>) => {
    const accountPosts = vi.spyOn(axios, 'post');
    openFilesystem.mockClear();
    try {
      const result = await act();
      expect.soft(openFilesystem).not.toHaveBeenCalled();
      expect.soft(accountPosts.mock.calls.filter(([url]) => url.startsWith(`${home.baseUrl}${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/`))).toHaveLength(0);
      return result;
    } finally {
      accountPosts.mockRestore();
    }
  };

  const first = await askEdit(inspected, 'Edited contract');
  expect(await readAsk(first.artifactId)).toMatchObject({ status: 'open', executionOriginV1: {
    externalActionExecutionAuthorization: { binding: { sessionActionOrigin: { caller: { kind: 'session', sessionId: actions.sessionId } } } },
  } });
  expect(await readFile(join(workspace.rootPath, file))).toEqual(original);
  if (accessClass === 'full') {
    const otherPerson = await expectNoFileOrAccountRows(() => decideInCli(first.artifactId, { accountId: home.accountId, credentials: ownerCredentials }));
    expect(otherPerson).toMatchObject({ ok: false });
    expect(await readAsk(first.artifactId)).toMatchObject({ status: 'open' });
    const decision = await decide(first.artifactId);
    expect(decision, JSON.stringify(decision)).toMatchObject(approved);
    await first.edit;
    expect((await inspectSlide()).pptxText.text).toBe('Edited contract');
    expect(await expectNoFileOrAccountRows(() => decide(first.artifactId))).toMatchObject(approved);

    const sessionReader = vi.spyOn(await import('../spawn/resolveRestrictedDaemonSessionAttach'), 'openOwnSessionHere');
    try {
      for (const decision of ['reject', 'cancel'] as const) {
        const pending = await askEdit(await inspectSlide(), 'Must never be written');
        sessionReader.mockClear();
        const decided = await expectNoFileOrAccountRows(() => decide(pending.artifactId, decision));
        expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: decision === 'reject' ? 'rejected' : 'canceled' } });
        expect(sessionReader).not.toHaveBeenCalled();
        await pending.edit;
      }
    } finally {
      sessionReader.mockRestore();
    }
  } else {
    // The Restricted decision's carrier is refused before it sends the decision. There is no replay to attach a reader to.
    const unavailable = { ok: false, errorCode: 'requester_account_material_unavailable', effectAttempted: false,
      failureCause: { nativeErrorReason: 'session_runs_without_requester_sign_in' } };
    expect(await expectNoFileOrAccountRows(() => decide(first.artifactId))).toMatchObject(unavailable);
    expect(decisionResponses).toEqual(['/v1/actions/approval.request.decide/execution-authorization']);
    const decision = await decideInCli(first.artifactId);
    expect(decision, JSON.stringify(decision)).toMatchObject(unavailable);
    expect(await readAsk(first.artifactId)).toMatchObject({ status: 'open' });
    expect(await readFile(join(workspace.rootPath, file))).toEqual(original);
    await first.edit;
  }

  openFilesystem.mockClear();
  expect.soft(await inspect({ workspaceId: 'another-project' })).toMatchObject({ ok: false, errorCode: 'project_not_part_of_session' });
  expect.soft(openFilesystem).not.toHaveBeenCalled();
  expect.soft(await inspect({ machineId: guest.machineId })).toMatchObject({ ok: false });
  expect.soft(await inspect({ path: '../' + file })).toMatchObject({ ok: false });
  expect.soft(await inspect({ path: 'outside/' + file })).toMatchObject({ ok: false });
  expect(await readFile(join(home.baseDir, file))).toEqual(original);

  const word = 'contract.docx';
  const wordBytes = await readFile(resolve(import.meta.dirname,
    '../../../../../packages/plugins/document-previews/test/office/fixtures/word-native-section-loss.docx'));
  await writeFile(join(workspace.rootPath, word), wordBytes);
  // Office checks this pinned hash after opening the file, before it needs the external Word engine.
  expect.soft(await actions.run(ACTION_INVOKE_ACTION_ID_V1, {
    action: { pluginId: DOCUMENT_PREVIEWS_PLUGIN_ID, localId: OFFICE_ACTION_IDS.inspect },
    input: { address: { v: 1, label: word, source: { ...source, path: word }, sha256: '0'.repeat(64),
      place: { format: 'docx', paragraph: 1, text: 'Duplicate before.' } } },
  })).toMatchObject({ ok: false, errorCode: 'STALE_TARGET' });

  if (accessClass === 'full') {
    const ref = { kind: 'repo', workspaceId: workspace.id, machineId: home.machineId, path: '.happier/designs/contract/work.json' } as const;
    const checkout = await openLocalWorktreeCheckout({ rootPath: workspace.rootPath, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
    if (!checkout) throw new Error('The checkout fixture could not open');
    const work = DesignWorkV1Schema.parse({
      v: 1, kind: 'design_work.v1', roots: ['page'], breakpoints: [360, 1200],
      nodes: { page: { kind: 'frame', title: 'Contract', children: [] } },
      frames: { page: { frameId: 'page', frameRevision: 1, viewportId: 'contract', styles: {}, stylesheet: '',
        layerTree: { roots: ['title'], nodes: { title: { kind: 'text', text: 'Approved contract scene' } } } } },
      viewports: [{ id: 'contract', name: 'Contract', width: 360, height: 640 }], themeModes: [], assets: [],
    });
    const { repoSaveBasis, frameRevisions } = await copyDesignWorkToRepo(checkout, { ref, title: 'Approved contract', work });
    const design = await actions.run(ACTION_INVOKE_ACTION_ID_V1, {
      action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.lint },
      input: { ref, repoSaveBasis, frameId: 'page', frameRevision: frameRevisions.page!, viewportId: 'contract', modeId: 'default' },
    });
    expect.soft(design, JSON.stringify(design)).toMatchObject({ ok: true, result: { placement: 'daemon', frameId: 'page' } });
  }

  const changedWorkspace = { ...workspace, id: 'later-project', projectKey: 'later-project', rootPath: join(home.baseDir, 'second-repo') };
  await mkdir(changedWorkspace.rootPath);
  await writeFile(join(changedWorkspace.rootPath, file), original);
  const selectedRef = { kind: 'workspace-ref', serverId: home.serverId, id: changedWorkspace.id } as const;
  const formerRef = { kind: 'workspace-ref', serverId: home.serverId, id: workspace.id } as const;
  const graphKey = { kind: 'relationship-graph' } as const;
  const guestStorage = await runWithServerHttpBaseUrl(home.baseUrl, () => resolveCliAccountContentStorageContext({
    credentials: device.credentials, serverBaseUrl: home.baseUrl,
  }));
  const rows = createProjectAccountRowCipherV1({ mode: 'e2ee', material: guestStorage.material,
    writePolicy: guestStorage.admittedWritePolicy, randomBytes });
  expect(await mutateProjectAccountRows({ accountId: guest.accountId, request: {
    topologyChange: true, expectedRefs: [], mutations: [
      { key: graphKey, expectedRevision: 'absent', content: rows.seal({ key: graphKey, value: { relationships: [] } }) },
      { key: formerRef, expectedRevision: 'absent', content: rows.seal({ key: formerRef, value: workspace }) },
      { key: selectedRef, expectedRevision: 'absent', content: rows.seal({ key: selectedRef, value: changedWorkspace }) },
    ],
  } })).toMatchObject({ status: 'updated' });
  const installation = readInstallationIdentityIfExistsSync()!;
  const installationXWingPublicKey = decodeBase64(await readInstallationXWingPublicKey(installation), 'base64url');
  const selectProject = async (sessionKey: Uint8Array, sessionId = actions.sessionId) => {
    const grant = await sealMachineSessionSecretGrantV1({
      issuer: { homeId: home.serverId, accountId: guest.accountId }, sessionCipher: createSessionDataKeyCipher(sessionKey),
      subject: { v: 1, kind: 'session', sessionId, machineId: home.machineId, installationId: home.installationId,
        credential: { kind: 'startProject', workspaceRef: selectedRef } },
      installationXWingPublicKey,
      content: { kind: 'startProject', project: { rows: { workspaceRefs: [changedWorkspace] } } }, randomBytes,
    });
    const selected = await axios.post(`${home.baseUrl}/v1/sessions/${sessionId}/machine-secret-grants`, {
      operation: 'set', sessionId, machineId: home.machineId, installationId: home.installationId,
      project: selectedRef, grants: [grant],
    }, { headers: { Authorization: `Bearer ${guest.credentials.token}` }, validateStatus: () => true });
    expect(selected.data, JSON.stringify(selected.data)).toMatchObject({ ok: true });
  };
  const beforeChange = accessClass === 'full' ? await askEdit(await inspectSlide(), 'Refuse after changing the Project') : undefined;
  const nextProjectAsk = accessClass === 'full' ? await askEdit({
    ...inspected, address: { ...inspected.address, source: { ...source, kind: 'workspaceFile', workspaceId: changedWorkspace.id } },
  }, 'Edited current Project') : undefined;
  const beforeChangeBytes = await readFile(join(workspace.rootPath, file));
  await selectProject(key);
  if (beforeChange) {
    expect(await expectNoFileOrAccountRows(() => decide(beforeChange.artifactId))).toMatchObject(wrongProject);
    await beforeChange.edit;
    expect(await readFile(join(workspace.rootPath, file))).toEqual(beforeChangeBytes);
    expect(await readFile(join(changedWorkspace.rootPath, file))).toEqual(original);
  }
  expect.soft(await opened?.readProjectWorkspace()).toMatchObject({ resolution: { kind: 'resolved', ref: changedWorkspace } });
  expect.soft(await inspect({ workspaceId: changedWorkspace.id }), 'the currently selected Project').toMatchObject({
    ok: true, result: { kind: 'inspected', pptxText: { text: 'Slide one' } },
  });
  expect.soft(await inspect(), 'the former Project').toMatchObject({ ok: false, errorCode: 'project_not_part_of_session' });

  if (nextProjectAsk) {
    const decision = await decideInCli(nextProjectAsk.artifactId);
    expect(decision, JSON.stringify(decision)).toMatchObject(approved);
    await nextProjectAsk.edit;
    expect((await inspectSlide({ workspaceId: changedWorkspace.id })).pptxText.text).toBe('Edited current Project');
    expect(await readFile(join(workspace.rootPath, file))).toEqual(beforeChangeBytes);
  }
  // Home accepts the exact Project and recipient, but the computer cannot open this stale grant.
  await selectProject(randomBytes(32));
  const unopened = {
    ok: false, errorCode: 'project_session_grant_authentication_failed',
    error: "This computer couldn't verify the Project grant. Open the Session in the App to bring it again.",
  };
  openFilesystem.mockClear();
  expect.soft(await inspect({ workspaceId: changedWorkspace.id }), 'Project grant refusal from checkout').toMatchObject(unopened);
  expect.soft(openFilesystem).not.toHaveBeenCalled();
  expect.soft(await actions.run(ACTION_INVOKE_ACTION_ID_V1, {
    action: { pluginId: DATABASE_PLUGIN_ID_V1, localId: databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1) },
    input: { scope: { kind: 'worktree', accountId: guest.accountId, installationId: home.installationId, projectKey: changedWorkspace.projectKey,
      workspace: { serverId: home.serverId, machineId: home.machineId, workspaceId: changedWorkspace.id, rootPath: changedWorkspace.rootPath } } },
  }), 'Project grant refusal from dotenv').toMatchObject(unopened);

  const beforeClear = accessClass === 'full' ? await (async () => {
    await selectProject(key);
    return await askEdit(await inspectSlide({ workspaceId: changedWorkspace.id }), 'Refuse after clearing the Project');
  })() : undefined;
  const beforeClearBytes = await readFile(join(changedWorkspace.rootPath, file));
  const cleared = await axios.post(`${home.baseUrl}/v1/sessions/${actions.sessionId}/machine-secret-grants`, {
    operation: 'set', sessionId: actions.sessionId, machineId: home.machineId, installationId: home.installationId,
    project: null, grants: [],
  }, { headers: { Authorization: `Bearer ${guest.credentials.token}` }, validateStatus: () => true });
  expect(cleared.data, JSON.stringify(cleared.data)).toMatchObject({ ok: true });
  if (beforeClear) {
    expect(await expectNoFileOrAccountRows(() => decide(beforeClear.artifactId))).toMatchObject(wrongProject);
    await beforeClear.edit;
    expect(await readFile(join(changedWorkspace.rootPath, file))).toEqual(beforeClearBytes);
  }
  const projectRowsHttp = vi.spyOn(axios, 'post');
  openFilesystem.mockClear();
  try {
    const missing = await inspect({ workspaceId: changedWorkspace.id });
    expect.soft(missing, 'the removed Project').toMatchObject({ ok: false, errorCode: 'project_not_part_of_session' });
    expect.soft(missing, 'guidance after removing the Project').toMatchObject({
      error: 'This Project isn’t part of this Session. Choose it under “Change project”, or start a new Session in it, to work on its files.',
    });
    expect.soft(projectRowsHttp.mock.calls.filter(([url]) => url.startsWith(`${home.baseUrl}${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/`))).toHaveLength(0);
    expect.soft(openFilesystem).not.toHaveBeenCalled();
  } finally {
    projectRowsHttp.mockRestore();
  }

  const otherKey = randomBytes(32);
  const otherWorkspace = { ...workspace, id: 'other-session-project', projectKey: 'other-session-project' };
  const other = await openSessionActions(fixture, guest, {
    key: otherKey,
    actionChoices,
    beforeBootstrap: sessionId => startSessionHere(fixture, guest, true, 12_373, { sessionId, key: otherKey,
      directory: otherWorkspace.rootPath, project: { rows: { workspaceRefs: [otherWorkspace] } } }),
  });
  expect.soft(await inspect({}, other.run)).toMatchObject({ ok: false, errorCode: 'project_not_part_of_session' });
  openFilesystem.mockClear();
  expect.soft(await inspect({}, (id, input) => actions.run(id, input, undefined, other.sessionId))).toMatchObject({ ok: false });
  expect.soft(openFilesystem).not.toHaveBeenCalled();

  if (accessClass === 'full') {
    // The first Session has a valid grant for this Project. The second Session does not.
    await selectProject(key);
    const target = await inspectSlide({ workspaceId: changedWorkspace.id });
    requesters.set(other.sessionId, other.bootstrap);
    const otherAsk = await askEdit(target, 'Another Session must not write here', other.run);
    expect(await readAsk(otherAsk.artifactId)).toMatchObject({ status: 'open', executionOriginV1: {
      externalActionExecutionAuthorization: { binding: { sessionActionOrigin: { caller: { kind: 'session', sessionId: other.sessionId } } } },
    } });
    expect(await expectNoFileOrAccountRows(() => decide(otherAsk.artifactId))).toMatchObject(wrongProject);
    await otherAsk.edit;

    const tampered = await askEdit(target, 'Display fields must not redirect this edit', other.run);
    const ask = await readAsk(tampered.artifactId);
    if (!ask?.executionOriginV1) throw new Error('Missing signed Office approval origin');
    const changed = { ...ask, createdBy: { ...ask.createdBy, sessionId: actions.sessionId },
      executionOriginV1: { ...ask.executionOriginV1, sessionId: actions.sessionId } };
    const { buildTargetActionApprovalArtifactHeaderV1 } = await import('@happier-dev/protocol/approvals/approvalArtifactHeaderV1');
    await runWithServerHttpBaseUrl(home.baseUrl, async () => {
      // Use the owning device's real Artifact writer to vary only the unsigned fields.
      const current = await createCredentialedAccountArtifactStore(device.credentials, { serverIdentityId: home.serverId })
        .readForUpdate(tampered.artifactId);
      if (!current) throw new Error('Missing Office approval Artifact');
      expect(await current.update({ header: buildTargetActionApprovalArtifactHeaderV1(changed), body: JSON.stringify(changed) }))
        .toMatchObject({ ok: true });
    });
    const sessionReader = vi.spyOn(await import('../spawn/resolveRestrictedDaemonSessionAttach'), 'openOwnSessionHere');
    try {
      expect(await expectNoFileOrAccountRows(() => decide(tampered.artifactId))).toMatchObject({ ok: false });
      expect(sessionReader.mock.calls.map(([request]) => request.sessionId)).not.toContain(actions.sessionId);
    } finally {
      sessionReader.mockRestore();
    }
    await tampered.edit;
    expect(await readFile(join(changedWorkspace.rootPath, file))).toEqual(beforeClearBytes);
  }

  // Stopped, the Session takes another Project at the Home. Their next message starts it, and its Agent works there.
  // The guest lets their Agent edit Office files without asking.
  await device.saveActions({}, { [editId]: ['agent'] });
  await device.sendAnyRequest();
  const stoppedKey = randomBytes(32);
  const stoppedTracking = legacyPidSessionTrackingKey(12_375);
  const restarted = await openSessionActions(fixture, guest, {
    key: stoppedKey, directory: workspace.rootPath,
    actionChoices: projectRequesterActionChoicesV1(normalizeActionsSettingsV1({
      v: 1, defaultsMigration: ACTIONS_SETTINGS_DEFAULTS_MIGRATION_V1, actions: {},
      approvalWaivedSurfaces: { [editId]: ['agent'] },
    }), 3), // Newer than "Ask first" above: the computer keeps the newest choice.
    beforeBootstrap: async sessionId => {
      const { keepRunner } = await startSessionHere(fixture, guest, true, 12_375,
        { sessionId, key: stoppedKey, directory: workspace.rootPath, project: { rows: { workspaceRefs: [workspace] } } });
      const { removeSessionMarker } = await import('../sessionRegistry');
      await removeSessionMarker(stoppedTracking);
      await db.session.update({ where: { id: sessionId }, data: { active: false } });
      await selectProject(stoppedKey, sessionId);
      const message = await axios.post(`${home.baseUrl}/v2/sessions/${sessionId}/pending`, { localId: 'go-on',
        ciphertext: encryptSessionPayload({ ctx: { encryptionKey: stoppedKey, encryptionVariant: 'dataKey' },
          payload: { role: 'user', content: { type: 'text', text: 'Go on in the other Project.' } } }),
        messageRole: 'user', requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true },
      { headers: { Authorization: `Bearer ${guest.credentials.token}` }, validateStatus: () => true });
      expect(message.status, JSON.stringify(message.data)).toBe(200);
      const { ApiClient } = await import('@/api/api');
      const { commitDaemonLaunchSession } = await import('@/daemon/spawn/commitDaemonLaunchSession');
      const api = await ApiClient.create(ownerCredentials);
      const started: Awaited<ReturnType<typeof commitDaemonLaunchSession>>[] = [];
      await reopenWaitingScopedSessions({ token: ownerCredentials.token, serverId, machineId: home.machineId, serverHttpBaseUrl: home.baseUrl,
        spawnSession: async options => {
          const launch = await runWithServerHttpBaseUrl(home.baseUrl, () =>
            commitDaemonLaunchSession({ api, credentials: ownerCredentials, options, directory: options.directory }));
          started.push(launch);
          return launch.ok ? { type: 'success', sessionId: launch.session.sessionId } : launch.result;
        } });
      expect(started, JSON.stringify({ started, refused: fixture.refused })).toMatchObject([{ ok: true, session: { sessionId, created: false } }]);
      await db.session.update({ where: { id: sessionId }, data: { active: true } });
      await keepRunner(12_375);
    },
  });
  const inNewProject = await inspect({ workspaceId: changedWorkspace.id }, restarted.run);
  expect.soft(inNewProject, JSON.stringify(inNewProject)).toMatchObject({ ok: true, result: { kind: 'inspected', pptxText: { text: accessClass === 'full' ? 'Edited current Project' : 'Slide one' } } });
  if (inNewProject.ok) {
    const target = OfficeInspectResultSchema.parse(inNewProject.result);
    if (!('pptxText' in target)) throw new Error('Office did not return the slide text of the new Project');
    const before = await readFile(join(workspace.rootPath, file));
    const asksBefore = await db.artifact.count({ where: { accountId: guest.accountId } });
    const change = await restarted.run(ACTION_INVOKE_ACTION_ID_V1, {
      action: { pluginId: DOCUMENT_PREVIEWS_PLUGIN_ID, localId: OFFICE_ACTION_IDS.edit },
      input: { address: target.address, operations: [{ kind: 'replaceText', place: target.operationPlace, text: 'After the restart' }] },
    });
    expect.soft(change, JSON.stringify(change)).toMatchObject({ ok: true });
    expect.soft(await db.artifact.count({ where: { accountId: guest.accountId } }), JSON.stringify(change)).toBe(asksBefore);
    const changed = await inspect({ workspaceId: changedWorkspace.id }, restarted.run);
    expect.soft(changed, JSON.stringify(changed)).toMatchObject({ ok: true, result: { pptxText: { text: 'After the restart' } } });
    expect.soft(await readFile(join(workspace.rootPath, file))).toEqual(before);
  }
  expect.soft(await inspect({}, restarted.run), 'the Project it started in').toMatchObject({ ok: false, errorCode: 'project_not_part_of_session' });

  const secondGuest = await addGuest(fixture, 'e2ee', 'admin', accessClass, true);
  const secondKey = randomBytes(32);
  const second = await openSessionActions(fixture, secondGuest, {
    key: secondKey,
    actionChoices: projectRequesterActionChoicesV1(normalizeActionsSettingsV1({ v: 1, actions: {} }), 2),
    beforeBootstrap: sessionId => startSessionHere(fixture, secondGuest, true, 12_374, { sessionId, key: secondKey }),
  });
  expect.soft(await inspect({}, second.run)).toMatchObject({ ok: false, errorCode: 'project_not_part_of_session' });
  expect.soft(await inspect({}, (id, input) => actions.run(id, input, undefined, second.sessionId))).toMatchObject({ ok: false });

  const inspectOther = () => inspect({ workspaceId: otherWorkspace.id }, other.run);
  expect.soft(await inspectOther()).toMatchObject({ ok: true });
  const removed = await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: home.accountId, machineId: home.machineId,
    principal: { kind: 'account', accountId: guest.accountId },
  }));
  expect(removed).toMatchObject({ kind: 'removed', effectiveAccess: 'none' });
  expect(await inspectOther()).toMatchObject({ ok: false });
}, 180_000);


it("reads the Full guest's accepted Project on its computer", async () => {
  const fixture = await openHome();
  const { home } = fixture;
  const guest = await addGuest(fixture, 'e2ee', 'admin');
  const key = randomBytes(32);
  const workspace = { id: 'guest-checkout', serverId: home.serverId, machineId: home.machineId, rootPath: home.baseDir,
    projectKey: 'guest-project', createdAtMs: 1 };
  const { sessionId, createExecutor, run } = await openSessionActions(fixture, guest, {
    key,
    serve: calls => calls.registerHandler('abort', async () => null),
    beforeBootstrap: sessionId => startSessionHere(fixture, guest, true, undefined,
      { sessionId, key, project: { rows: { workspaceRefs: [workspace] } } }),
  });
  await mkdir(join(home.baseDir, '.happier'), { recursive: true });
  await writeFile(join(home.baseDir, '.happier/project.json'), JSON.stringify({ version: 1,
    environmentVariables: [{ name: 'DATABASE_URL', kind: 'config', required: true }] }));
  await writeFile(join(home.baseDir, '.env'), 'DATABASE_URL=postgresql://dev@127.0.0.1:5432/guest_project\n');
  const readAgentIsolation = () => ({ enabled: false, status: { kind: 'disabled' as const }, workspaceRoots: [] });
  const workspaceReader = createRequesterWorkspaceReaderResolver({
    admission: createFilesystemEffectAdmission({
      resolveHomeServerIdentityId: async () => home.serverId,
      resolveHostIdentity: async () => ({ custodianAccountId: home.accountId, machineId: home.machineId,
        installationId: home.installationId }),
      readAgentIsolation,
    }),
    readAgentIsolation: () => ({ read: readAgentIsolation }),
    nativeOperationRuntime: { prepareNativeOperation: async () => { throw new Error('Isolation is disabled on this Machine'); } },
    readServer: () => ({ serverId: home.serverId, serverHttpBaseUrl: home.baseUrl }),
  });
  const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: [DATABASE_PLUGIN_ID_V1], resolveCurrentMachineId: () => home.machineId,
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: home.machineId, serverIdentityId: home.serverId }),
      resolveRequesterWorkspaceReader: workspaceReader } });
  fixture.cleanups.push(() => runtime.dispose());
  const device = await openGuestDevice(fixture, guest, createExecutor);
  await device.sendAnyRequest();
  expect(guest.accountId).not.toBe(home.accountId);
  const status = await run('session.status.get', { sessionId, includeAcceptedWorkspace: true });
  expect(status, JSON.stringify(status)).toMatchObject({ ok: true, result: { session: { id: sessionId },
    acceptedWorkspace: { checkout: { workspaceId: workspace.id } }, acceptedProject: { projectKey: workspace.projectKey } } });
  const listAcceptedProject = {
    action: { pluginId: DATABASE_PLUGIN_ID_V1, localId: databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1) },
    input: { scope: { kind: 'session' } },
  };
  const expectedTarget = { ok: true, result: { targets: [
    { target: { kind: 'worktree', projectKey: workspace.projectKey, source: { kind: 'env_file', variable: 'DATABASE_URL' } } },
  ] } };
  const listed = await run(ACTION_INVOKE_ACTION_ID_V1, listAcceptedProject);
  expect(listed, JSON.stringify(listed)).toMatchObject(expectedTarget);

  // The chosen Project has no running database service and exposes no database through its Project environment.
  await unlink(join(home.baseDir, '.env'));
  const unread = await run(ACTION_INVOKE_ACTION_ID_V1, listAcceptedProject);
  expect(unread, JSON.stringify(unread)).toMatchObject({
    ok: false,
    errorCode: 'database_target_unavailable',
    error: expect.stringMatching(/saved database connections.*Happier App/),
    details: { details: { reason: 'requester_account_material_unavailable' } },
  });

  const otherGuest = await startSessionHere(fixture, await addGuest(fixture, 'e2ee'), false, 12_373);
  const listFromDevice = (defaultSessionId: string) => runWithServerHttpBaseUrl(home.baseUrl, () =>
    createCliActionExecutorFromCredentials({ credentials: device.credentials, externalActionClient: true,
      serverId: fixture.serverId, serverApiUrl: home.baseUrl, serverIdentityId: home.serverId,
      readCredentials: async () => device.credentials, resolveServerFeaturesSnapshot: () => fixture.features })
      .execute(ACTION_INVOKE_ACTION_ID_V1, listAcceptedProject, { surface: 'cli', authority: 'present_user',
        serverId: fixture.serverId, serverIdentityId: home.serverId, runtimeAccountId: guest.accountId,
        actionCaller: { kind: 'host' }, actionRequestId: randomUUID(), defaultSessionId,
        externalActionTarget: { kind: 'machine', machineId: home.machineId } }));
  const deviceResult = await listFromDevice(sessionId);
  expect(deviceResult, JSON.stringify(deviceResult)).toMatchObject({ ok: true, result: { targets: [] } });
  const otherResult = await listFromDevice(otherGuest.sessionId);
  expect(otherResult, JSON.stringify(otherResult)).toMatchObject({ ok: false, errorCode: 'action_forbidden' });
  // Discovery alone opens the kept Session for the signed person.
  const [actionId, requestId, target] = ['session.status.get' as const, randomUUID(), { kind: 'machine' as const, machineId: home.machineId }];
  const input = { sessionId };
  const invocation = projectExternalActionRequesterInvocationV1({ actionId, account: { accountId: guest.accountId, serverId: home.serverId }, target,
    context: { surface: 'ui', actionCaller: { kind: 'host' }, authority: 'present_user', defaultSessionId: sessionId },
    requesterPolicy: { requestId, input, settings: { v: 1, actions: {} }, settingsVersion: 1, settingsWithheld: true } });
  if (!invocation || 'ok' in invocation) throw new Error('The device sent no request');
  const deviceStatus = await dispatchOriginalAccountAction({ actionId, input, requestId, target, credentials: device.credentials,
    serverHttpBaseUrl: home.baseUrl, serverIdentityId: home.serverId, authority: 'present_user', invocation });
  expect(deviceStatus, JSON.stringify(deviceStatus)).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
}, 180_000);

it("reads the encrypted guest's Session for database discovery on its computer", async () => {
  const fixture = await openHome();
  const guest = await addGuest(fixture, 'e2ee', 'admin');
  const key = randomBytes(32);
  const { sessionId, createExecutor, run } = await openSessionActions(fixture, guest, {
    key, serve: calls => calls.registerHandler('abort', async () => null),
  });
  await startSessionHere(fixture, guest, true, undefined, { sessionId, key });
  const otherGuest = await startSessionHere(fixture, await addGuest(fixture, 'e2ee'), false, 12_373);
  const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: [DATABASE_PLUGIN_ID_V1] } });
  fixture.cleanups.push(() => runtime.dispose());
  const device = await openGuestDevice(fixture, guest, createExecutor);
  await device.sendAnyRequest();

  const listed = await run('action.invoke', {
    action: { pluginId: DATABASE_PLUGIN_ID_V1, localId: databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1) },
    input: { scope: { kind: 'session' } },
  });
  expect(listed, JSON.stringify(listed)).toMatchObject({ ok: false, errorCode: 'database_target_unavailable' });
  const status = await run('session.status.get', { sessionId, includeAcceptedWorkspace: true });
  expect(status, JSON.stringify(status)).toMatchObject({ ok: true, result: { session: { id: sessionId } } });
  expect(await run('session.status.get', { sessionId: otherGuest.sessionId, includeAcceptedWorkspace: true }))
    .toMatchObject({ ok: false, errorCode: 'session_not_found' });
}, 180_000);

it("keeps the Home and computer for an encrypted guest's database catalogue Ask", async () => {
  const fixture = await openHome();
  const { home, serverId, features } = fixture;
  const guest = await addGuest(fixture, 'e2ee', 'admin');
  const key = randomBytes(32);
  const { sessionId, createExecutor } = await openSessionActions(fixture, guest, {
    key, serve: calls => calls.registerHandler('abort', async () => null),
    beforeBootstrap: sessionId => startSessionHere(fixture, guest, true, undefined, { sessionId, key }),
  });
  const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: [DATABASE_PLUGIN_ID_V1], resolveCurrentMachineId: () => home.machineId,
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: home.machineId, serverIdentityId: home.serverId }) } });
  fixture.cleanups.push(() => runtime.dispose());
  const device = await openGuestDevice(fixture, guest, createExecutor);
  await device.sendAnyRequest();
  const credentials = device.credentials;
  await runWithServerHttpBaseUrl(home.baseUrl, async () => {
    const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
      serverId, serverApiUrl: home.baseUrl, serverIdentityId: home.serverId,
      readCredentials: async () => credentials, resolveServerFeaturesSnapshot: () => features });
    const asked = await executor.execute(ACTION_INVOKE_ACTION_ID_V1, {
      action: { pluginId: DATABASE_PLUGIN_ID_V1, localId: databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1) },
      input: { scope: { kind: 'catalog' } },
    }, { surface: 'cli', authority: 'present_user', serverId, serverIdentityId: home.serverId,
      runtimeAccountId: guest.accountId, actionCaller: { kind: 'host' }, actionRequestId: randomUUID(),
      defaultSessionId: sessionId, externalActionTarget: { kind: 'machine', machineId: home.machineId } });
    expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(asked.ok ? asked.result : null);
    const { createCliApprovalsArtifactStore } = await import('@/session/actions/approvals/artifactStore');
    const ask = await createCliApprovalsArtifactStore({ credentials, serverId, serverIdentityId: home.serverId,
      serverHttpBaseUrl: home.baseUrl }).targetActionApprovalsGet({ artifactId });
    expect(ask).toMatchObject({ status: 'open', replayPlacement: { machineId: home.machineId },
      executionOriginV1: { serverIdentityId: home.serverId, accountId: guest.accountId, machineId: home.machineId,
        originalActionEnvelope: { v: 2 },
        externalActionExecutionAuthorization: { invocationTransportKey: { installationId: home.installationId } } } });
    expect(ask?.executionOriginV1?.externalActionExecutionAuthorization?.requesterAccountContext).toBeUndefined();

    const [actionId, requestId, target] = ['approval.request.decide' as const, randomUUID(),
      { kind: 'machine' as const, machineId: home.machineId }];
    const input = { artifactId, decision: 'approve', serverIdentityId: home.serverId, originServerId: serverId };
    const invocation = projectExternalActionRequesterInvocationV1({ actionId,
      account: { accountId: guest.accountId, serverId: home.serverId }, target,
      context: { surface: 'ui', actionCaller: { kind: 'host' }, authority: 'present_user' },
      requesterPolicy: { requestId, input, settings: { v: 1, actions: {} }, settingsVersion: 1, settingsWithheld: true } });
    if (!invocation || 'ok' in invocation) throw new Error('The App sent no yes');
    const decided = await dispatchOriginalAccountAction({ actionId, input, requestId, target, credentials,
      serverHttpBaseUrl: home.baseUrl, serverIdentityId: home.serverId, authority: 'present_user', invocation });
    expect(decided, JSON.stringify(decided)).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
  });
}, 180_000);

it("reaches somebody else's Bot with the same right as a plain message", async () => {
  const fixture = await openHome(undefined, false, false, true);
  const botOwner = await addGuest(fixture, 'plain', 'admin');
  const { home, serverId } = fixture;
  const headers = (token: string) => ({
    Authorization: `Bearer ${token}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
  });
  const a = headers(home.token);
  const b = headers(botOwner.credentials.token);
  const metadata = { ...createTestMetadata({ machineId: botOwner.machineId, path: home.baseDir,
    homeDir: home.baseDir, permissionMode: 'default' }), summary: { text: 'Market Bot', updatedAt: 1 }, bot: { kind: 'bot' as const } };
  const ownerMetadata = createSessionOwnerMetadataV1({ metadata });
  if (!ownerMetadata.ok) throw new Error(JSON.stringify(ownerMetadata));
  const bot = await axios.post<{ session: { id: string } }>(`${home.baseUrl}/v1/sessions`, {
    tag: randomUUID(), encryptionMode: 'plain', metadataLayoutVersion: 1,
    sharedMetadata: { ciphertext: JSON.stringify(projectSessionSharedMetadataV1({ metadata })) },
    ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata.ownerMetadata),
  }, { headers: headers(botOwner.machineToken) });
  const sessionId = bot.data.session.id;
  await connectComputer(fixture, { ...botOwner, token: botOwner.machineToken });
  await runSession(fixture, { token: botOwner.machineToken, sessionId, machineId: botOwner.machineId });
  await makeShareEligibleForTest(botOwner.accountId, home.accountId);

  const share = (accessLevel: 'view' | 'edit') => axios.post(`${home.baseUrl}/v2/sessions/access-grants/set`, {
    sessionId, subject: { kind: 'account', accountId: home.accountId }, accessLevel, canApprovePermissions: false,
  }, { headers: b });
  const plainSend = () => axios.post(`${home.baseUrl}/v2/sessions/${sessionId}/pending`, {
    localId: randomUUID(), messageRole: 'user', usageTimingV1: null, requestedAction: { v: 1, kind: 'enqueue' },
    content: { t: 'plain', v: buildProtectedSessionInputTextRecordV1({
      text: 'Good morning', admission: buildTrustedHostSessionInputAdmissionV1('ui'),
    }) },
  }, { headers: a, validateStatus: () => true });

  await share('edit');
  const visible = await axios.get(`${home.baseUrl}/v2/sessions/${sessionId}`, { headers: a });
  expect(visible.data.session).not.toHaveProperty('computerMachineBinding');
  expect((await plainSend()).data).toMatchObject({ didWrite: true });
  const { sendSessionMessage } = await import('../../session/services/sendSessionMessage');
  const { buildPluginSessionInputAdmissionV1 } = await import('../../session/services/sessionInputAdmissionIdentity');
  const person: StoredCredentials = { token: home.token, encryption: null, credentialProvenance: 'stored_session' };
  const installed = openInstalledMachine(fixture);
  const send = (confirmed: boolean) => {
    const claimSend = createConfirmedSessionSendClaimV1({ serverId, sessionId }, (a, b) => a === b);
    const presentUserSessionSend = confirmed ? claimSend('session.message.send', { sessionId }, serverId) : undefined;
    return runWithServerHttpBaseUrl(home.baseUrl, () => sendSessionMessage({
      credentials: person, idOrPrefix: sessionId, serverId, expectedSessionAddress: { sessionId, serverId },
      message: 'Please check the olive prices', wait: false, timeoutMs: 10_000, executionAuthority: 'present_user',
      ...(presentUserSessionSend ? { presentUserSessionSend } : {}),
      machineAdmissionTransport: (request, options) => installed.machine.enqueueSessionPendingByMachine(request, options),
      inputAdmission: buildPluginSessionInputAdmissionV1({
        caller: { kind: 'plugin', pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
          contributionLocalId: TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1 }, surface: 'ui',
      }),
    }));
  };
  expect(await send(false)).toMatchObject({ ok: false, admissionResult: { status: 'rejected',
    code: 'session_input_target_unavailable', failureCause: { phase: 'session.message.machine_target' } } });
  const result = await send(true);
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, sessionId, admissionResult: { status: 'accepted' } });
  const pending = () => db.sessionPendingMessage.count({ where: { sessionId } });
  expect(await pending()).toBe(2);

  await share('view');
  expect((await plainSend()).status).toBe(403);
  expect(await send(true)).toMatchObject({ ok: false, admissionResult: { status: 'rejected', code: 'session_access_forbidden' } });
  expect(await pending()).toBe(2);
}, 180_000);

it.each(['shared', 'own'] as const)('starts and retries a saved Plan Task in the %s Bot', async ownership => {
  const { fixture, guest, triage, runtime } = await openOutsideIssueTriage(undefined, { connectSendingComputer: true });
  const { home, serverId, features } = fixture;
  const headers = (token: string) => ({
    Authorization: `Bearer ${token}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
  });
  const a = headers(home.token);
  const own = ownership === 'own';
  const botOwner = own ? { accountId: home.accountId, machineId: home.machineId, machineToken: home.daemonToken } : guest;
  const b = headers(own ? home.token : guest.credentials.token);
  const metadata = { ...createTestMetadata({ machineId: botOwner.machineId, path: home.baseDir,
    homeDir: home.baseDir, permissionMode: 'default' }), summary: { text: 'Market Bot', updatedAt: 1 }, bot: { kind: 'bot' as const } };
  const ownerMetadata = createSessionOwnerMetadataV1({ metadata });
  if (!ownerMetadata.ok) throw new Error(JSON.stringify(ownerMetadata));
  const bot = await axios.post<{ session: { id: string } }>(`${home.baseUrl}/v1/sessions`, {
    tag: randomUUID(), encryptionMode: 'plain', metadataLayoutVersion: 1,
    sharedMetadata: { ciphertext: JSON.stringify(projectSessionSharedMetadataV1({ metadata })) },
    ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata.ownerMetadata),
  }, { headers: headers(botOwner.machineToken) });
  const sessionId = bot.data.session.id;
  if (!own) await connectComputer(fixture, { ...guest, token: guest.machineToken });
  await runSession(fixture, { token: botOwner.machineToken, sessionId, machineId: botOwner.machineId });
  if (!own) await makeShareEligibleForTest(botOwner.accountId, home.accountId);

  const settings = normalizeActionsSettingsV1({
    v: 1, defaultsMigration: ACTIONS_SETTINGS_DEFAULTS_MIGRATION_V1, actions: {},
    approvalWaivedSurfaces: {
      [ACTION_INVOKE_ACTION_ID_V1]: ['ui'],
      [formatQualifiedPluginActionId(triage)]: ['ui', 'plugin'],
      'session.message.send': ['plugin'],
    },
  });
  const person: StoredCredentials = { token: home.token, encryption: null, credentialProvenance: 'stored_session' };
  const { version, writePolicy } = await runWithServerHttpBaseUrl(home.baseUrl, () => readAccountSettingsV2Raw({ credentials: person }));
  await axios.post(`${home.baseUrl}/v2/account/settings`, { expectedVersion: version,
    content: sealAccountSettingsV2RawContent({ writePolicy, credentials: person, envelopeKind: 'plain', randomBytes,
      raw: { actionsSettingsV1: settings } }),
  }, { headers: a });
  const { createCommittedContributedActionInvoker, listRuntimeContributedActionDefinitions } =
    await import('@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps');
  const cli = createCliActionExecutorFromCredentials({ credentials: person, serverId, readCredentials: async () => person,
    serverApiUrl: home.baseUrl, serverIdentityId: home.serverId, resolveServerFeaturesSnapshot: () => features });
  const { createCliActionExecutorHarness } = await import('@/session/actions/createCliActionExecutorHarness');
  const { mintExternalActionExecutionAuthorization } = await import('@/api/externalActionExecutionAuthorization');
  const { signExternalActionApprovalInputV1 } = await import('@happier-dev/protocol/actions/externalActionMachineSignature');
  const invoke = createCommittedContributedActionInvoker({
    acquireRuntimeRegistryLease: () => runtime.controller.acquireRuntimeRegistry(),
    daemonHoldsApprovalWaiter: true,
    requestCurrentIntent: async ({ fingerprint }) => ({ status: 'approved', fingerprint }),
  });
  const root = createCliActionExecutorHarness({
    token: person.token, credentials: person, admittedAccountEncryptionMode: 'plain', mode: 'plain', ctx: null, sessionId: 'cli-global',
    externalActionMachineRequestPrivateKey: home.keys.secretKey, externalActionMachineInstallationId: home.installationId,
    serverId, serverHttpBaseUrl: home.baseUrl, serverIdentityId: home.serverId,
    resolveServerFeaturesSnapshot: () => features,
  }, {
    listContributedActionDefinitions: selection => listRuntimeContributedActionDefinitions(runtime.registry, selection),
    invokeContributedAction: request => {
      expect(request.context.actionRequestAttributionV1).toMatchObject({
        requestRef: request.context.actionRequestId, requester: { accountId: home.accountId, serverId: home.serverId },
        persona: { sessionId, serverId: home.serverId }, origin: null,
      });
      return invoke(request);
    },
  }).executor;
  const createTask = async () => {
    const created = await runWithServerHttpBaseUrl(home.baseUrl, () => cli.execute('tasks.internal.create',
      { fields: { title: 'Check the olive prices' } }, {
        surface: 'cli', authority: 'present_user', serverId, runtimeAccountId: home.accountId, actionCaller: { kind: 'host' },
      }));
    if (!created.ok) throw new Error(JSON.stringify(created));
    const task = InternalTaskMutationOutputSchema.parse(created.result);
    if (task.status !== 'applied') throw new Error(JSON.stringify(task));
    expect(task.scope.accountId).toBe(home.accountId);
    return { ownerAccountId: home.accountId, taskId: task.todo.id };
  };
  const readTask = async (taskAddress: Awaited<ReturnType<typeof createTask>>) => {
    const path = bindTaskResourcePathV1(taskAddress);
    const resource = TaskResourceV1Schema.parse((await axios.get(`${home.baseUrl}${path}`, { headers: a })).data);
    expect(resource).toMatchObject(taskAddress);
    if (resource.content.t !== 'plain') throw new Error('Expected a plain Task');
    return { ...TodoItemV1StoredSchema.parse(resource.content.v), version: resource.version };
  };
  const preparePress = async (taskAddress: Awaited<ReturnType<typeof createTask>>, deliveryKey: string) => {
    const { version, title, id } = await readTask(taskAddress);
    const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(id, home.accountId) };
    const sourceInstanceId = INTERNAL_TASK_SOURCE_INSTANCE_ID_V1;
    const display = { locator: { v: 1 as const, displayPath: title, routingToken: id }, scopeLabel: 'Happier tasks', title };
    const parsed = TriageStartEntrySessionInputV1Schema.safeParse({
      v: 1, workspaceMode: 'reference_only', entryRef, sourceInstanceId, display,
      destination: { kind: 'existing', serverId, sessionId },
      take: { expectedVersion: version }, takeKey: deliveryKey,
      delivery: { kind: 'send', configuredText: true, idempotencyKey: deliveryKey, returnResult: true,
        attachments: own ? [] : [{ entryRef, sourceInstanceId, display, title }] },
      finalOpen: 'suppressed',
    });
    if (!parsed.success) throw new Error(JSON.stringify(parsed.error.issues));
    return parsed.data;
  };
  const press = async (taskAddress: Awaited<ReturnType<typeof createTask>>, deliveryKey: string) => {
    const input = { action: triage, input: await preparePress(taskAddress, deliveryKey) };
    const requestId = randomUUID();
    const actionId = ACTION_INVOKE_ACTION_ID_V1;
    const target = { kind: 'machine' as const, machineId: home.machineId };
    const authorization = await mintExternalActionExecutionAuthorization({ actionId,
      envelope: { v: 1, requestId, target, input }, machineId: home.machineId,
      serverHttpBaseUrl: home.baseUrl, pat: person.token, authorityCeiling: null });
    if (!authorization.ok) throw new Error(JSON.stringify(authorization));
    const requester = await opensOwnRequests({ ...fixture, ownerCredentials: person }, home.machineId)({
      authorization: authorization.authorization,
    });
    if (!requester) throw new Error('Requester custody was refused');
    try {
      const context = bindPresentUserActionConfirmationV1(actionId, input, {
        surface: 'ui', actionCaller: { kind: 'host' }, authority: 'present_user',
        runtimeAccountId: home.accountId, serverId, serverIdentityId: home.serverId,
        executionRunTargetMachineId: home.machineId, actionRequestId: requestId, externalActionTarget: target, actionsSettings: settings,
        signExternalActionApprovalInput: signingInput => signExternalActionApprovalInputV1({
          ...signingInput, authorizationToken: requester.authorization.token, privateKey: home.keys.secretKey,
        }),
        externalActionExecutionAuthorization: requester.authorization,
      });
      return await runWithServerHttpBaseUrl(home.baseUrl, () => root.execute(actionId, input, context));
    } finally {
      await requester.dispose();
    }
  };
  const share = (accessLevel: 'view' | 'edit') => axios.post(`${home.baseUrl}/v2/sessions/access-grants/set`, {
    sessionId, subject: { kind: 'account', accountId: home.accountId }, accessLevel, canApprovePermissions: false,
  }, { headers: b });
  const plainSend = () => axios.post(`${home.baseUrl}/v2/sessions/${sessionId}/pending`, {
    localId: randomUUID(), messageRole: 'user', usageTimingV1: null, requestedAction: { v: 1, kind: 'enqueue' },
    content: { t: 'plain', v: buildProtectedSessionInputTextRecordV1({
      text: 'Good morning', admission: buildTrustedHostSessionInputAdmissionV1('ui'),
    }) },
  }, { headers: a, validateStatus: () => true });

  if (own) {
    const { API_TOKEN_FULL_GRANT_V1 } = await import('@happier-dev/protocol/auth/apiTokenGrant');
    const task = await createTask();
    const existing = await preparePress(task, randomUUID());
    const input = TriageStartEntrySessionInputV1Schema.parse({ ...existing, destination: {
      kind: 'new', creationKey: randomUUID(),
      spawn: { executionTarget: { serverId, machineId: home.machineId },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      materialization: { kind: 'referenceOnly', directory: home.baseDir },
    } });
    const sessionCount = await db.session.count({ where: { accountId: home.accountId } });
    const credentialId = randomUUID();
    const scoped = await runWithServerHttpBaseUrl(home.baseUrl, () => root.execute(ACTION_INVOKE_ACTION_ID_V1,
      { action: triage, input }, {
        surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' },
        serverId, serverIdentityId: home.serverId, runtimeAccountId: home.accountId, defaultSessionId: sessionId,
        externalActionTarget: { kind: 'session', sessionId },
        externalActionCredential: { accountId: home.accountId, principalId: credentialId, credentialId, grant: {
          ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [formatQualifiedPluginActionId(triage)] },
          targets: { sessions: [sessionId], machines: [] },
        } },
      }));
    expect(scoped, JSON.stringify(scoped)).toMatchObject({ ok: false, errorCode: 'credential_scope_denied',
      details: { reason: 'target_required' } });
    expect(await db.session.count({ where: { accountId: home.accountId } })).toBe(sessionCount);
    expect(await readTask(task)).toMatchObject({ state: 'unstarted' });
  } else {
    await share('edit');
    const visible = await axios.get(`${home.baseUrl}/v2/sessions/${sessionId}`, { headers: a });
    expect(visible.data.session).not.toHaveProperty('computerMachineBinding');
  }
  const taskAddress = await createTask();
  const key = randomUUID();
  const started = await press(taskAddress, key);
  expect(started, JSON.stringify({ started, refused: fixture.refused })).toMatchObject({ ok: true, result: {
    sessionId, delivery: 'accepted',
  } });
  expect(await readTask(taskAddress)).toMatchObject({ state: 'started', attemptBinding: { sessionId } });
  const pending = await db.sessionPendingMessage.findFirstOrThrow({ where: { sessionId } });
  if (!own) expect(pending.authorAccountId).toBe(home.accountId);
  await deliver(pending);

  const repeated = await press(taskAddress, key);
  expect(repeated, JSON.stringify(repeated)).toMatchObject({ ok: true, result: {
    sessionId, delivery: 'alreadyAccepted',
  } });
  const sent = () => db.sessionMessage.findMany({ where: { sessionId, localId: pending.localId } });
  expect(await sent()).toHaveLength(1);
  if (!own) expect(await sent()).toMatchObject([{ authorAccountId: home.accountId }]);
  expect(await db.sessionPendingMessage.count({ where: { sessionId, status: 'queued' } })).toBe(0);

  if (!own) {
    await share('view');
    expect((await plainSend()).status).toBe(403);
    const viewTaskAddress = await createTask();
    const refused = await press(viewTaskAddress, randomUUID());
    expect(refused, JSON.stringify(refused)).toMatchObject({ ok: true, result: { delivery: 'rejected',
      deliveryResult: { status: 'rejected', code: 'session_access_forbidden' },
    } });
    const { describeTriageEntrySessionPhaseV1 } = await import('../../../../../packages/plugins/triage/src/ui/header/sessionStartOutcome');
    expect(describeTriageEntrySessionPhaseV1({ kind: 'settled',
      result: TriageStartEntrySessionResultV1Schema.parse(refused.ok ? refused.result : null),
    })).toMatchObject({ labelKey: 'plugins.triage.surface.session.refusedNoAccess', failureCode: 'session_access_forbidden' });
    const rolledBack = await readTask(viewTaskAddress);
    expect(rolledBack).toMatchObject({ state: 'unstarted' });
    expect(rolledBack).not.toHaveProperty('attemptBinding');
    expect(await db.sessionPendingMessage.count({ where: { sessionId, status: 'queued' } })).toBe(0);
  }

  async function deliver(pending: { localId: string; content: unknown; inputAdmissionReceipt: unknown }) {
    const { localId } = pending;
    const context = { sessionId, localId, actorUserId: botOwner.accountId,
      publisherAuthority: { sessionId, accountId: botOwner.accountId, machineId: botOwner.machineId,
        committedFence: (await readRow(sessionId)).lastActiveAt } };
    expect(await materializeNextPendingMessage({ ...context, deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' }))
      .toMatchObject({ ok: true, didMaterialize: true });
    const content = SessionStoredMessageContentSchema.parse(pending.content);
    if (content.t !== 'plain') throw new Error('Expected plain Bot input');
    const record = z.record(z.string(), z.unknown());
    const payload = record.parse(content.v);
    const meta = record.parse(payload.meta);
    const request = readSessionInputRequest(meta, 'stored');
    if (!request) throw new Error('The Bot input has no admission request');
    const inputAdmissionReceipt = SessionInputAdmissionReceiptV1Schema.parse(pending.inputAdmissionReceipt);
    const authority = settleSessionInputRequest({ request, inputAdmissionReceipt, currentSessionPermissionCeiling: 'default' });
    const finalContent = { t: 'plain' as const, v: {
      ...payload, meta: projectSettledSessionInputMeta({ meta, request, authority, inputAdmissionReceipt }),
    } };
    const admitted = await settlePendingInputAdmission({ ...context, decision: { kind: 'admit', finalContent } });
    expect(admitted).toMatchObject({ ok: true, result: { status: expect.stringMatching(/^(accepted|alreadyAccepted)$/) } });
    const { seq } = await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId } } });
    const turnId = randomUUID();
    const authentication = createPresentUserSessionAccessAuthentication();
    const turn = (mutation: Record<string, unknown>) => applySessionTurnMutation({ actorUserId: botOwner.accountId, authentication,
      mutation: SessionTurnMutationV1Schema.parse({ v: 1, sessionId, turnId, mutationId: randomUUID(), observedAt: Date.now(), ...mutation }) });
    expect(await turn({ action: 'begin', startingInputId: localId, transcriptAnchors: { userMessageSeqs: [seq] } })).toMatchObject({ ok: true });
    const acceptedTurn = { kind: 'newTurn' as const, turnId };
    expect(await resolveAcceptedPendingDelivery({ ...context, acceptedTurn,
      acceptedDelivery: { t: 'plain', v: { v: 1, acceptedAtMs: Date.now(), delivery: acceptedTurn } },
    })).toMatchObject({ ok: true, didResolve: true });
  }
}, 180_000);

async function openOutsideIssueTriage(observeWorkflowStorage?: Parameters<typeof openHome>[4], options?: { connectSendingComputer: true }) {
  const fixture = await openHome(undefined, false, false, true, observeWorkflowStorage, true);
  const guest = await addGuest(fixture, 'plain', 'admin', observeWorkflowStorage ? 'full' : undefined);
  const { home } = fixture;
  const triage = { pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, localId: TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1 };
  const triageActionId = formatQualifiedPluginActionId(triage);
  await db.account.update({ where: { id: guest.accountId }, data: { settingsVersion: 1, settings: JSON.stringify({
    actionsSettingsV1: { v: 1, defaultsMigration: ACTIONS_SETTINGS_DEFAULTS_MIGRATION_V1, actions: {},
      approvalWaivedSurfaces: { [triageActionId]: ['agent'], 'tasks.internal.create': ['plugin'],
        ...(observeWorkflowStorage ? { [ACTION_INVOKE_ACTION_ID_V1]: ['agent'] } : {}),
        'session.message.send': ['plugin'] } },
  }) } });

  const sourceFixture = createTriageSourceV1Fixture();
  const observation = sourceFixture.getResult;
  if (observation.kind !== 'present' || sourceFixture.administrationInput.kind !== 'create') {
    throw new Error('Expected the public source fixture to define a present issue and source draft');
  }
  const { operations, contribute } = TriageSourcesContributionProtocolV1;
  const draft = { ...sourceFixture.administrationInput.draft,
    binding: { purpose: sourceFixture.descriptor.purpose, source: 'accountData' as const } };
  const sourceInstanceId = sourceFixture.configuredInstance.instance.sourceInstanceId;
  const source = sourceFixture.configuredInstance.instance.source;
  const localRef = { ...observation.localRef, kindId: 'issue' };
  const entryRef = { source, ...localRef };
  const exactReads: unknown[] = [];
  const tracker = definePlugin({ id: source.pluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
    actions: {
      discover: { title: 'Discover', surfaces: operations.listInstances.declaration.surfaces,
        inputSchema: operations.listInstances.declaration.input.schema, resultSchema: operations.listInstances.declaration.resultSchema,
        run: async () => ({ kind: 'complete' as const, candidates: [draft], failures: [] }) },
      scan: { title: 'Scan', surfaces: operations.scan.declaration.surfaces,
        inputSchema: operations.scan.declaration.input.schema, resultSchema: operations.scan.declaration.resultSchema,
        run: async () => ({ kind: 'complete' as const, observations: [], evidence: { kind: 'walkFinished' as const } }) },
      get: { title: 'Get', surfaces: operations.get.declaration.surfaces,
        inputSchema: operations.get.declaration.input.schema, resultSchema: operations.get.declaration.resultSchema,
        run: async (input, context) => {
          expect(input.instance.binding).toEqual(draft.binding);
          expect(input.localRef).toEqual(localRef);
          expect(input).not.toHaveProperty('summaryOnly');
          exactReads.push(context.requesterAccount);
          return { ...observation, localRef };
        } },
    },
    ui: { renderers: [{ id: 'detail', kind: 'declarative', root: { kind: 'text', text: 'Source detail' } }] },
    contributesTo: { [TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1]: { sources: { [source.localId]: contribute({
      descriptor: {
        ...sourceFixture.descriptor,
        kinds: sourceFixture.descriptor.kinds.map(kind => kind.id === localRef.kindId ? { ...kind, task: true } : kind),
        accountDataInstance: { sourceInstanceId, configurationRowId: 'guest-tracker', draft },
      },
      operations: { listInstances: operations.listInstances.bind('discover'), scan: operations.scan.bind('scan'),
        get: operations.get.bind('get') }, surfaces: { detail: { renderer: 'detail' } },
    }) } } },
  });
  const machineAdmissionTransport = options?.connectSendingComputer ? await (async () => {
    const installed = openInstalledMachine(fixture);
    const socket = await connectComputer(fixture, { token: home.daemonToken, machineId: home.machineId,
      accountId: home.accountId, installationId: home.installationId, installation: home.keys });
    installed.machine['socket'] = socket;
    await publishMachineOperationProtocolCapabilitiesOnSocket({ socket, machineId: home.machineId, capabilities: computerRuns });
    return installed.machine.enqueueSessionPendingByMachine.bind(installed.machine);
  })() : undefined;
  const triageFiles: Record<string, string | Uint8Array> = {
    [requireDaemonEntrypoint(TRIAGE_PLUGIN.manifest)]: 'export function activate() {}',
  };
  const triageRoot = resolve(import.meta.dirname, '../../../../../packages/plugins/triage');
  const triageManifest = normalizePluginManifestV2(TRIAGE_PLUGIN.manifest);
  for (const resource of triageManifest.contributes.resources) {
    if ('path' in resource && typeof resource.path === 'string') {
      triageFiles[resource.path] = await readFile(resolve(triageRoot, resource.path));
    }
  }
  const runtime = await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    async resolveContributes(happyHomeDir) {
      return createResolvedContributionRegistry(projectLoadedPluginContributes({
        loadResult: await loadInstalledPlugins({ happyHomeDir }),
        provenance: 'first_party',
      }));
    },
    runtimeOptions: { resolveCurrentMachineId: () => home.machineId,
      ...(machineAdmissionTransport ? { machineAdmissionTransport,
        externalActionHomeBinding: { serverId: fixture.serverId, serverIdentityId: home.serverId } } : {}),
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: home.machineId, serverIdentityId: home.serverId }),
      accountStorageDependencies: { readCredentials: async () => fixture.ownerCredentials, resolveBaseUrl: () => home.baseUrl },
    }, plugins: [
      { manifest: TRIAGE_PLUGIN.manifest, files: triageFiles,
        instantiateCommittedModule: () => ({ activate: TRIAGE_PLUGIN.activate }) },
      { manifest: tracker.manifest, files: { 'daemon.mjs': 'export function activate() {}' },
        instantiateCommittedModule: () => ({ activate: tracker.activate }) },
    ],
  });
  fixture.cleanups.push(() => runtime.dispose());
  expect(guest.accountId).not.toBe(home.accountId);

  // The guest opens Triage in the App before asking the Agent to take the issue.
  const claimPath = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.collectionWriters.claim'];
  const claimWriters = (body: PluginAvailabilityCollectionWritersClaimActionInputV1) =>
    fetch(new URL(claimPath, home.baseUrl), {
      method: 'POST',
      headers: { Authorization: `Bearer ${options?.connectSendingComputer ? home.token : guest.credentials.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  let claim = await claimWriters({ pluginId: triageManifest.id, manifestDigestSha256: computePluginManifestDigestV2(triageManifest) });
  let claimResult: unknown = await claim.json();
  if (claim.status === 404) {
    expect(claimResult).toMatchObject({ error: 'plugin_declaration_not_found' });
    claim = await claimWriters({ manifest: triageManifest });
    claimResult = await claim.json();
  }
  expect(claim.ok, JSON.stringify(claimResult)).toBe(true);
  expect(PluginAvailabilityCollectionWritersClaimActionOutputV1Schema.parse(claimResult).intent).toMatchObject({
    pluginId: triageManifest.id,
  });

  return { fixture, guest, triage, entryRef, sourceInstanceId, observation, exactReads, runtime };
}

it("takes an outside issue for a guest Agent and gives it back when attachment preparation is refused", async () => {
  const { fixture, guest, triage, entryRef, sourceInstanceId, observation, exactReads } = await openOutsideIssueTriage();
  const { home } = fixture;
  const { installed, run, sessionId } = await openSessionActions(fixture, guest);
  if (!installed) throw new Error('Missing installed Machine');
  const computer = await connectComputer(fixture, { token: home.daemonToken, machineId: home.machineId, accountId: home.accountId,
    installationId: home.installationId, installation: home.keys });
  installed.machine['socket'] = computer;
  await publishMachineOperationProtocolCapabilitiesOnSocket({ socket: computer, machineId: home.machineId, capabilities: computerRuns });
  fixture.cleanups.push(installDaemonMachineAdmissionTransport({ serverId: fixture.serverId,
    transport: (request, options) => installed.machine.enqueueSessionPendingByMachine(request, options) }));
  const start = TriageStartEntrySessionInputV1Schema.parse({ v: 1, entryRef, sourceInstanceId, workspaceMode: 'reference_only',
    display: { locator: observation.locator, scopeLabel: 'Tracker', title: observation.snapshot.title },
    destination: { kind: 'existing', sessionId, serverId: fixture.serverId },
    take: { kind: 'outside', title: observation.snapshot.title },
    delivery: { kind: 'send', text: 'Fix the tracker issue', idempotencyKey: randomUUID(), attachments: [], returnResult: true },
    finalOpen: 'suppressed',
  });
  const result = await run(ACTION_INVOKE_ACTION_ID_V1, { action: triage, input: start });
  expect(exactReads).toEqual([expect.objectContaining({ accountId: guest.accountId })]);
  const taskRows = (accountId: string) => db.userKVStore.findMany({ where: { accountId, key: { startsWith: 'todo.' } } });
  expect(await taskRows(home.accountId)).toEqual([]);
  const guestTasks = (await taskRows(guest.accountId)).filter(row => row.key !== 'todo.index');
  expect(guestTasks).toHaveLength(1);
  const taskAddress = { ownerAccountId: guest.accountId, taskId: guestTasks[0]!.key.slice('todo.'.length) };
  const taskResponse = await fetch(new URL(bindTaskResourcePathV1(taskAddress), home.baseUrl), {
    headers: { Authorization: `Bearer ${guest.credentials.token}` },
  });
  const taskBody: unknown = await taskResponse.json();
  expect(taskResponse.status, JSON.stringify(taskBody)).toBe(200);
  const task = TaskResourceV1Schema.parse(taskBody);
  expect(task).toMatchObject(taskAddress);
  if (task.content.t !== 'plain') throw new Error('Expected a plain Task for the guest');
  const todo = TodoItemV1StoredSchema.parse(task.content.v);
  // The lent computer has no requester attachment runtime. A refused send gives the Task back.
  expect(todo.state).toBe('unstarted');
  expect(todo.attemptBinding).toBeUndefined();
  expect(await db.sessionPendingMessage.count({ where: { sessionId } })).toBe(0);
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: {
    type: 'openPending', sessionId, retryDelivery: true, delivery: 'rejected',
    deliveryFailure: { diagnostic: { codes: ['plugin_action_caller_unavailable'] } },
  } });
  expect(result).not.toHaveProperty('result.taskClaim');
  // Giving back succeeded: a failure would stand beside the refusal.
  expect(result).not.toHaveProperty('result.failure');

  await allowForAgent(home.accountId, {}, { [formatQualifiedPluginActionId(triage)]: ['agent'], 'tasks.internal.create': ['plugin'] });
  const ownerClaim = await fetch(new URL(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.collectionWriters.claim'], home.baseUrl), { method: 'POST',
    headers: { Authorization: `Bearer ${home.daemonToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ manifest: normalizePluginManifestV2(TRIAGE_PLUGIN.manifest) }) });
  expect(ownerClaim.ok, await ownerClaim.text()).toBe(true);
  const present = await auth.createToken(home.accountId, undefined, { kind: 'account', authority: 'present_user', signIn: 'new',
    authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }] });
  const ownerHeaders = { Authorization: `Bearer ${present}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() };
  const encodeStored = (value: unknown) => Buffer.from(JSON.stringify({ t: 'plain', v: value })).toString('base64');
  const ownerTasks = [randomUUID(), randomUUID()];
  const seeded = await axios.post(`${home.baseUrl}/v1/kv`, { mutations: [
    ...ownerTasks.map(id => ({ key: `todo.${id}`, version: -1,
      value: encodeStored({ id, title: 'The issue', done: false, createdAt: 1, updatedAt: 1, about: entryRef }) })),
    { key: 'todo.index', version: -1, value: encodeStored({ undoneOrder: ownerTasks, completedOrder: [] }) },
  ] }, { headers: ownerHeaders });
  expect(seeded.status).toBe(200);
  const owners = await openSessionActions(fixture, undefined, undefined, false, installed.machine);
  const ownerStart = () => TriageStartEntrySessionInputV1Schema.parse({ ...start,
    destination: { kind: 'existing', sessionId: owners.sessionId, serverId: fixture.serverId },
    delivery: { ...start.delivery, idempotencyKey: randomUUID() } });
  const ownFix = await owners.run(ACTION_INVOKE_ACTION_ID_V1, { action: triage, input: ownerStart() });
  expect(ownFix, JSON.stringify(ownFix)).toMatchObject({ ok: true, result: { type: 'linkPending', outsideTake: {
    status: 'task_choices', choices: expect.arrayContaining(ownerTasks.map(taskId => ({
      task: { ownerAccountId: home.accountId, taskId }, title: 'The issue',
    }))),
  } } });

  const readTaskState = async () => ({ owner: await taskRows(home.accountId), guest: await taskRows(guest.accountId) });
  const taskState = await readTaskState();
  const guestFix = await owners.run(ACTION_INVOKE_ACTION_ID_V1, { action: triage, input: ownerStart() }, undefined, undefined, guest.accountId);
  expect(await readTaskState()).toEqual(taskState);
  expect(await db.sessionPendingMessage.count({ where: { sessionId: owners.sessionId } })).toBe(0);
  expect(guestFix, JSON.stringify(guestFix)).toMatchObject({ ok: true, result: { type: 'linkPending', outsideTake: {
    status: 'refused', reason: ACCOUNT_CHANGE_REFUSAL_V1.errorCode, message: ACCOUNT_CHANGE_REFUSAL_V1.error,
  } } });
  const refused = TriageStartEntrySessionResultV1Schema.parse(guestFix.ok ? guestFix.result : null);
  if (refused.type !== 'linkPending' || refused.outsideTake === undefined) throw new Error('Expected the outside Take refusal');
  expect(canRetryTriageOutsideTakeV1(refused.outsideTake)).toBe(false);
}, 180_000);

it.each(['available', 'missing'] as const)("takes only the requester's outside issue Task from their Workflow on the owner's computer (sign-in %s)", async signIn => {
  const runId = randomUUID();
  const custodyReport = Promise.withResolvers<number>();
  const storage: Array<{ operation: unknown; status: number; authenticated: boolean }> = [];
  const { fixture, guest, triage, entryRef, sourceInstanceId, observation, exactReads } = await openOutsideIssueTriage(
    (operation, status, authenticated) => {
      storage.push({ operation, status, authenticated });
      if (operation && typeof operation === 'object' && 'kind' in operation && 'runId' in operation
        && operation.kind === 'requester-custody-unavailable' && operation.runId === runId) custodyReport.resolve(status);
    });
  const { home } = fixture;
  await ensureLocalMachineId({ accountId: home.accountId, initialMachineId: home.machineId });
  await updateMachineRegistration(current => ({ ...current, confirmedByServer: true }));
  const { serverId, features } = fixture;
  const { installed, sessionId, bootstrap, createExecutor } = await openSessionActions(fixture, guest);
  if (!installed || !bootstrap) throw new Error('Missing installed Machine or guest Session');
  const ownerToken = await auth.createToken(home.accountId, undefined, { kind: 'account', authority: 'present_user', signIn: 'new',
    authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }] });
  const ownerHeaders = { Authorization: `Bearer ${ownerToken}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() };
  const ownerPrivate = randomUUID();
  const ownerShared = randomUUID();
  const seeded = await axios.post(`${home.baseUrl}/v1/kv`, { mutations: [
    ...[[ownerPrivate, 'Owner private'], [ownerShared, 'Owner shared']].map(([id, title]) => ({
      key: `todo.${id}`, version: -1,
      value: encodeBase64(Buffer.from(JSON.stringify({ t: 'plain', v: {
        id, title, about: entryRef, done: false, createdAt: 1, updatedAt: 1,
      } }))),
    })),
    { key: 'todo.index', version: -1, value: encodeBase64(Buffer.from(JSON.stringify({
      t: 'plain', v: { undoneOrder: [ownerPrivate, ownerShared], completedOrder: [] },
    }))) },
  ] }, { headers: ownerHeaders });
  expect(seeded.status).toBe(200);
  await makeShareEligibleForTest(home.accountId, guest.accountId);
  const grant = await axios.put(`${home.baseUrl}${bindTaskResourcePathV1({ ownerAccountId: home.accountId, taskId: ownerShared })}/grants`, {
    principal: { kind: 'account', accountId: guest.accountId }, accessLevel: 'edit',
  }, { headers: ownerHeaders });
  expect(TaskAccessGrantMutationResponseV1Schema.parse(grant.data)).toMatchObject({ changed: true });
  const taskRows = (accountId: string) => db.userKVStore.findMany({
    where: { accountId, key: { startsWith: 'todo.' } }, orderBy: { key: 'asc' },
  });
  const ownerBefore = JSON.stringify(await taskRows(home.accountId));
  const guestBefore = await taskRows(guest.accountId);
  expect(guestBefore).toEqual([]);
  const activeSessions = () => db.session.findMany({ where: { accountId: { in: [home.accountId, guest.accountId] }, active: true },
    orderBy: { id: 'asc' }, select: { id: true } });
  const sessionsBefore = await activeSessions();

  const start = TriageStartEntrySessionInputV1Schema.parse({ v: 1, entryRef, sourceInstanceId, workspaceMode: 'reference_only',
    display: { locator: observation.locator, scopeLabel: 'Tracker', title: observation.snapshot.title },
    destination: { kind: 'existing', sessionId, serverId },
    take: { kind: 'outside', title: observation.snapshot.title },
    delivery: { kind: 'send', text: 'Fix the tracker issue', idempotencyKey: randomUUID(), attachments: [], returnResult: true },
    finalOpen: 'suppressed',
  });
  const device = await openGuestDevice(fixture, guest, createExecutor, bootstrap, rpc => {
    const filesystem = createFilesystemEffectAdmission({ readAgentIsolation: keepsNobodyApart,
      resolveHomeServerIdentityId: async () => home.serverId,
      resolveHostIdentity: async () => ({ machineId: home.machineId, installationId: home.installationId, custodianAccountId: home.accountId }) });
    registerCapabilitiesHandlers(rpc, { filesystemEffectAdmission: filesystem });
    registerSessionCreationTargetPreparationRpc({ rpcHandlerManager: rpc, directoryPreflightAdmission: filesystem });
    return [RPC_METHODS.CAPABILITIES_DESCRIBE, RPC_METHODS.CAPABILITIES_DETECT,
      RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE, RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT];
  });
  await device.sendAnyRequest();
  const credentials = device.credentials;
  const queued = Promise.withResolvers<import('@/api/types').Update>();
  if (signIn === 'missing') {
    // Capture the same durable wake the installed daemon receives from Home.
    device.machineSocket.on('update', update => {
      const body = update.body;
      if (body.t !== 'automation-run-updated' || body.runId !== runId) return;
      if (body.state === 'queued' && body.requesterScope?.id === runId) queued.resolve(update);
    });
  }
  const author = createCliActionExecutorFromCredentials({ credentials, serverId,
    serverApiUrl: home.baseUrl, serverIdentityId: home.serverId,
    readCredentials: async () => credentials, resolveServerFeaturesSnapshot: () => features });
  const definition = { version: 1, blocks: [{ kind: 'action', id: 'take-issue',
    actionId: ACTION_INVOKE_ACTION_ID_V1, input: {
      action: { kind: 'literal', value: triage },
      input: { kind: 'literal', value: start },
    },
  }], finalOutput: { kind: 'result', producer: { blockId: 'take-issue', scope: { kind: 'current' } }, path: [] } };
  const definitionId = randomUUID();
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const saved = await runWithServerHttpBaseUrl(home.baseUrl, () => author.execute('workflow.definition.create',
    { definitionId, metadata: { title: 'Fix outside issue' }, definition }, {
      surface: 'cli', authority: 'present_user', serverId, runtimeAccountId: guest.accountId, actionCaller: { kind: 'host' },
    }));
  expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true, result: { definitionId, revision } });

  const { installVitestRnShim } = await import('../../../../ui/sources/dev/vitestRnShim');
  installVitestRnShim();
  const { createHomeGovernanceHarness } = await import('../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness');
  const { loadSyncSingletonForTests } = await import('../../../../ui/sources/dev/testkit/harness/syncSingletonLoader');
  const { captureActiveServerRuntimeTarget, publishActiveServerRuntimeOrigin } =
    await import('../../../../ui/sources/sync/domains/server/serverProfiles');
  const { setRuntimeFetch, resetRuntimeFetch } = await import('../../../../ui/sources/utils/system/runtimeFetch');
  const { TokenStorage } = await import('../../../../ui/sources/auth/storage/tokenStorage');
  const homes = createHomeGovernanceHarness();
  const appCredentials = { token: credentials.token };
  const appServerId = await homes.addHome({ name: 'Guest App', serverUrl: home.baseUrl, serverIdentityId: home.serverId,
    accountId: guest.accountId, accountEncryptionMode: 'plain', currentAccount: true, credentials: appCredentials, persistCredentials: false });
  const nativeFetch = globalThis.fetch;
  setRuntimeFetch((input, init) => new URL(input instanceof Request ? input.url : String(input)).origin === home.baseUrl
    ? nativeFetch(input, init) : homes.request(input, init));
  const tokenStorage = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue(appCredentials);
  fixture.cleanups.push(async () => { tokenStorage.mockRestore(); resetRuntimeFetch(); await homes.reset(); });
  expect(publishActiveServerRuntimeOrigin({ target: captureActiveServerRuntimeTarget(), leaseId: 'guest-app', runtimeOrigin: home.baseUrl, carrier: 'https' })).toBe(true);
  await loadSyncSingletonForTests();
  const { createDefaultActionExecutor } = await import('../../../../ui/sources/sync/ops/actions/defaultActionExecutor');
  const executor = createDefaultActionExecutor({ presentUserActionConfirmation: async () => true });
  const admitted = await executor.execute('workflow.run.start', { runId, source: { kind: 'saved', definitionId, revision } },
    { surface: 'ui', authority: 'present_user', serverId: appServerId,
      externalActionTarget: { kind: 'machine', machineId: home.machineId,
        project: { machineId: home.machineId, directory: home.baseDir } } });
  expect(admitted, JSON.stringify({ admitted, storage, signatures: fixture.signatures })).toMatchObject({
    ok: true, result: { admission: 'created', run: { id: runId, ownerAccountId: guest.accountId } },
  });

  const { createAutomationClaimClient } = await import('../automation/automationClaimClient');
  const { acquireWorkflowRequesterCredentials } = await import('../workflows/requesterCustody');
  const binding = { scopeId: runId, accountId: guest.accountId, serverId, machineId: home.machineId,
    installationId: home.installationId, happyHomeDir: configuration.happyHomeDir,
    homeServerIdentityId: home.serverId, serverHttpBaseUrl: home.baseUrl };
  await runWithServerHttpBaseUrl(home.baseUrl, async () => {
    const retained = await acquireWorkflowRequesterCredentials({ ...binding, installedCredentials: fixture.ownerCredentials });
    expect(retained, 'The receiving Action retained the admitted requester sign-in').not.toBeNull();
    if (!retained) throw new Error('Requester sign-in was not retained');
    if (signIn === 'missing') {
      await retained.release();
      // Simulate the Run's sign-in file being absent on the installed computer.
      const { unlink } = await import('node:fs/promises');
      const { requesterSessionCredentialPath } = await import('../sessionEncryption/requesterSessionCredentials');
      await unlink(requesterSessionCredentialPath({ happyHomeDir: configuration.happyHomeDir,
        sessionId: runId, scope: 'workflow_trigger', attribution: retained.attribution }));
      const { startAutomationWorker } = await import('../automation/automationWorker');
      const worker = startAutomationWorker({ token: home.daemonToken, credentials: fixture.ownerCredentials,
        machineId: home.machineId, requesterHomeServerIdentityId: home.serverId,
        requesterWorkAttributionV1: { ...retained.attribution, accountId: home.accountId },
        coordinateWorkflowRun: unmounted('a Workflow with missing requester sign-in'),
      });
      fixture.cleanups.push(() => worker.stop());
      await worker.resume();
      worker.handleServerUpdate(await queued.promise);
      expect(await custodyReport.promise).toBe(200);
      expect(await db.automationRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({
        accountId: guest.accountId, state: 'failed', errorCode: 'requester_custody_unavailable',
      });
      expect(exactReads).toEqual([]);
      expect(await taskRows(guest.accountId)).toEqual(guestBefore);
      expect(await db.sessionMessage.count({ where: { sessionId } })).toBe(0);
      expect(await db.sessionPendingMessage.count({ where: { sessionId } })).toBe(0);
      expect(await activeSessions()).toEqual(sessionsBefore);
      expect(JSON.stringify(await taskRows(home.accountId))).toBe(ownerBefore);
      return;
    }

    fixture.cleanups.push(() => retained.release());
    const { resolveAutomationPollingConfig } = await import('../automation/automationScheduler');
    const { toWorkflowClaimForCoordination } = await import('../workflows/worker');
    const claimed = await createAutomationClaimClient({ token: retained.credentials.token }).claimRun({
      machineId: home.machineId, leaseDurationMs: resolveAutomationPollingConfig(process.env).leaseDurationMs, scope: 'workflow',
    });
    if (!claimed.run) throw new Error('Home did not return the admitted Workflow Run');
    const claim = toWorkflowClaimForCoordination(claimed);
    expect(claim).toMatchObject({ runId, machineAdmission: { actorAccountId: guest.accountId, custodianAccountId: home.accountId } });

    installed.installHandlers(device.ingress);
    installed.machine['socket'] = device.machineSocket;
    const { createWorkflowRunMachineTransport } = await import('../workflows/workflowMachineTransport');
    const lifetime = new AbortController();
    const transport = createWorkflowRunMachineTransport({ runId: claim.runId, credentials: retained.credentials,
      machineAdmission: claim.machineAdmission, requesterWorkAttributionV1: retained.attribution, signal: lifetime.signal,
      boundary: { serverId, serverHttpBaseUrl: home.baseUrl, happyHomeDir: configuration.happyHomeDir,
        getObservedServerIdentityId: () => home.serverId },
      isCurrent: async () => device.machineSocket.connected && !lifetime.signal.aborted,
      transport: { machineId: home.machineId,
        invoke: (method, request, options) => installed.machine.invokeLocalMachineAction(method, request, options) },
    });
    fixture.cleanups.push(async () => { lifetime.abort(); await transport.dispose(); });

    const { createProductionDaemonWorkflowRuntime } = await import('../workflows/daemonRuntime');
    const operationContext = await transport.resolveSavedSecretOperationContext();
    if (!operationContext) throw new Error('The claimed Workflow did not open its requester sign-in');
    const coordinate = createProductionDaemonWorkflowRuntime({ credentials: retained.credentials,
      accountId: retained.attribution.accountId, serverId }).createCoordinatorForMachine({
      machineId: home.machineId, serverIdentityId: home.serverId, requesterWorkAttributionV1: retained.attribution,
      savedSecretOperationContext: operationContext, resolveActionRequesterContext: transport.resolveActionRequesterContext,
      machineAdmissionTransport: (request, options) => installed.machine.enqueueSessionPendingByMachine(request, options),
      machineActionDirectTargetTransport: transport.transport, installationIdentity: {
        installationId: home.installationId, privateKey: home.keys.secretKey,
      },
    });
    const result = await coordinate({ ...claim, storageSignal: lifetime.signal });
    expect(JSON.stringify(await taskRows(home.accountId))).toBe(ownerBefore);
    expect(exactReads, JSON.stringify(result)).toEqual([expect.objectContaining({ accountId: guest.accountId })]);
    expect(result, JSON.stringify(result)).toMatchObject({ state: 'interrupted', reason: 'plugin_action_caller_unavailable' });
    expect(await db.sessionMessage.count({ where: { sessionId } })).toBe(0);
    expect(await db.sessionPendingMessage.count({ where: { sessionId } })).toBe(0);
    const guestTasks = (await taskRows(guest.accountId)).filter(row => row.key !== 'todo.index');
    expect(guestTasks).toHaveLength(1);
    const taskAddress = { ownerAccountId: guest.accountId, taskId: guestTasks[0]!.key.slice('todo.'.length) };
    const response = await axios.get(`${home.baseUrl}${bindTaskResourcePathV1(taskAddress)}`, {
      headers: { Authorization: `Bearer ${guest.credentials.token}` },
    });
    const task = TaskResourceV1Schema.parse(response.data);
    expect(task).toMatchObject(taskAddress);
    if (task.content.t !== 'plain') throw new Error('Expected the requester Task to be plain');
    const todo = TodoItemV1StoredSchema.parse(task.content.v);
    expect(todo).toMatchObject({ state: 'unstarted', about: entryRef });
    expect(todo.attemptBinding).toBeUndefined();
  });
}, 180_000);

it("answers an encrypted guest's Agent with the Design edit that their App made when they said yes, and with the Design it read", async () => {
  const { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID: pluginId } = await import('@happier-dev/plugins-design');
  const { fixture, guest, run, bootstrap, createExecutor } = await openGuestJourney('e2ee', undefined, 'admin');
  const { home, serverId } = fixture;
  const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [pluginId],
    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: home.machineId, serverIdentityId: home.serverId }) } });
  fixture.cleanups.push(() => runtime.dispose());
  const device = await openGuestDevice(fixture, guest, createExecutor, bootstrap);
  await device.saveActions({});
  await device.sendAnyRequest();
  const ref = { serverId: home.serverId, artifactId: randomUUID() };
  const edit = () => run('action.invoke', { action: { pluginId, localId: DESIGN_ACTION_IDS.edit }, input: {
    ref, expectedRevision: { headerVersion: 1, bodyVersion: 1 }, mutationId: 'agent-edit',
    edits: [{ frameId: 'page', operations: [{ op: 'set_text', nodeId: 'title', text: 'After' }] }] } });
  const decide = async (pluginData: RequestPluginDataV1[], ask: () => ReturnType<typeof run> = edit, answer: object = {}) => {
    const known = new Set((await db.artifact.findMany({ where: { accountId: guest.accountId } })).map(({ id }) => id));
    const call = ask();
    const asking = vi.waitFor(async () => {
      const added = (await db.artifact.findMany({ where: { accountId: guest.accountId } })).filter(({ id }) => !known.has(id));
      if (added.length !== 1) throw new Error('No question yet');
      return added[0]!.id;
    }, { timeout: 60_000 });
    const artifactId = await Promise.race([asking, call.then(early => { throw new Error(`No question: ${JSON.stringify(early)}`); })]);
    const [actionId, requestId, target] = ['approval.request.decide' as const, randomUUID(), { kind: 'machine' as const, machineId: home.machineId }];
    const input = { artifactId, decision: 'approve', serverIdentityId: home.serverId, originServerId: serverId, ...answer };
    const invocation = projectExternalActionRequesterInvocationV1({ actionId, account: { accountId: guest.accountId, serverId: home.serverId }, target,
      context: { surface: 'ui', actionCaller: { kind: 'host' }, authority: 'present_user' },
      requesterPolicy: { requestId, input, settings: { v: 1, actions: {} }, settingsVersion: 1, settingsWithheld: true, pluginData } });
    if (!invocation || 'ok' in invocation) throw new Error('The App sent no yes');
    const yes = await runWithServerHttpBaseUrl(home.baseUrl, () => dispatchOriginalAccountAction({ actionId, input, requestId, target, credentials: device.credentials,
      serverHttpBaseUrl: home.baseUrl, serverIdentityId: home.serverId, authority: 'present_user', invocation }));
    return { yes, artifactId, call: yes.ok ? await call : call };
  };
  const result = { mutationId: 'agent-edit', verdict: 'committed', revision: { headerVersion: 1, bodyVersion: 2 } };
  const answered = await decide([{ pluginId, kv: [], result }]);
  expect(answered, JSON.stringify(answered)).toMatchObject({ yes: { ok: true }, call: { ok: true, result } });
  // A yes without the App's answer changes nothing: this computer can't open the guest's Designs.
  const unanswered = await decide([]);
  expect(unanswered, JSON.stringify(unanswered)).toMatchObject({ yes: { ok: true }, call: { ok: false } });

  // A read asks nobody by itself. It becomes a question because this computer has no key, and the App may answer it by the guest's settings.
  for (const [localId, input, read] of [
    [DESIGN_ACTION_IDS.read, { ref }, { artifactId: ref.artifactId, header: { title: 'Launch' } }],
    [DESIGN_ACTION_IDS.layers, { ref, frameId: 'page' }, { revision: { headerVersion: 1, bodyVersion: 2 }, frame: { frameId: 'page' } }],
    [DESIGN_ACTION_IDS.find, { ref, frameId: 'page', selector: 'h1' }, { layerIds: ['title'], frameRevision: 2 }],
  ] as const) {
    const answer = await decide([{ pluginId, kv: [], result: read }], () => run('action.invoke', { action: { pluginId, localId }, input }), { bySettings: true });
    expect(answer, `${localId} ${JSON.stringify(answer)}`).toMatchObject({ yes: { ok: true }, call: { ok: true, result: read } });
  }

  // An edit that the guest lets their Agent make without asking goes the same way, and is answered once.
  const editId = `${pluginId}/actions/${DESIGN_ACTION_IDS.edit}`;
  await device.saveActions({}, { [editId]: ['agent'] });
  await device.sendAnyRequest();
  const questions = () => db.artifact.count({ where: { accountId: guest.accountId } });
  const before = await questions();
  const allowed = await decide([{ pluginId, kv: [], result }], edit, { bySettings: true });
  expect(allowed, JSON.stringify(allowed)).toMatchObject({ yes: { ok: true }, call: { ok: true, result } });
  expect(await questions()).toBe(before + 1);

  // Ask waits for the guest, and Off ends the call, as on their own computer.
  await device.saveActions({ [editId]: { approvalRequiredSurfaces: ['agent'] } });
  await device.sendAnyRequest();
  const held = await decide([{ pluginId, kv: [], result }], edit, { bySettings: true });
  expect(held.yes, JSON.stringify(held.yes)).toMatchObject({ ok: false, errorCode: 'present_user_required' });
  await device.saveActions({ [editId]: { disabledSurfaces: ['agent'] } });
  await device.sendAnyRequest();
  const asked = await questions();
  expect(await edit()).toMatchObject({ ok: false, errorCode: 'action_disabled' });
  expect(await questions()).toBe(asked);
}, 300_000);

it("asks nothing for an allowed edit of a guest's Agent whose access is Restricted", async () => {
  const { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID: pluginId } = await import('@happier-dev/plugins-design');
  const fixture = await openHome();
  const { home } = fixture;
  const guest = await addGuest(fixture, 'e2ee', 'view', 'restricted');
  const journey = await openSessionActions(fixture, guest);
  const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [pluginId],
    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: home.machineId, serverIdentityId: home.serverId }) } });
  fixture.cleanups.push(() => runtime.dispose());
  const device = await openGuestDevice(fixture, guest, journey.createExecutor);
  await device.saveActions({}, { [`${pluginId}/actions/${DESIGN_ACTION_IDS.edit}`]: ['agent'] });
  await device.sendAnyRequest();
  await device.close();
  const agent = await runAgent(fixture, journey, guest.accountId);
  await agent.ask();
  await agent.begin('the Agent goes on by itself');
  const before = await db.artifact.count({ where: { accountId: guest.accountId } });
  const refused = await agent.callTool('action.invoke', { action: { pluginId, localId: DESIGN_ACTION_IDS.edit }, input: {
    ref: { serverId: home.serverId, artifactId: randomUUID() }, expectedRevision: { headerVersion: 1, bodyVersion: 1 }, mutationId: 'agent-edit',
    edits: [{ frameId: 'page', operations: [{ op: 'set_text', nodeId: 'title', text: 'After' }] }] } }).result;
  expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false });
  expect(await db.artifact.count({ where: { accountId: guest.accountId } })).toBe(before);
}, 180_000);

it("keeps the refusal when a person's own computer can't open one of their Designs, because no answer could help", async () => {
  const { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID: pluginId } = await import('@happier-dev/plugins-design');
  const fixture = await openHome(undefined, false, true);
  const { home } = fixture;
  const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [pluginId],
    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: home.machineId, serverIdentityId: home.serverId }) } });
  fixture.cleanups.push(() => runtime.dispose());
  const { run } = await openSessionActions(fixture);
  // Their sign-in has its key; only this Design's own key doesn't open with it.
  const artifactId = randomUUID();
  await db.artifact.create({ data: { id: artifactId, accountId: home.accountId, header: randomBytes(64), headerVersion: 1, body: randomBytes(64), bodyVersion: 1,
    dataEncryptionKey: randomBytes(96), seq: 1 } });
  const saved = await db.artifact.count({ where: { accountId: home.accountId } });
  const refused = await run('action.invoke', { action: { pluginId, localId: DESIGN_ACTION_IDS.read }, input: { ref: { serverId: home.serverId, artifactId } } });
  expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'artifact_encryption_material_unavailable' });
  expect(await db.artifact.count({ where: { accountId: home.accountId } })).toBe(saved);
}, 180_000);

// Last in this file: afterwards the process no longer finds the bundled plugins, which other tests here need.
it("asks an encrypted guest when their Agent's call needs what they saved in a plugin, and runs it with what their App sends with the yes", async () => {
  const { fixture, guest, run, bootstrap, createExecutor } = await openGuestJourney('e2ee', undefined, 'admin');
  const { home, serverId } = fixture;
  const pluginId = 'acme.saved-choice';
  const ran: unknown[] = [];
  Reflect.set(globalThis, '__savedChoiceRuns', ran);
  const action = { title: 'Turn on', scopes: ['global'], surfaces: ['agent', 'ui'], placementBindings: ['commandPalette'], dangerLevel: 'safe', execution: { target: 'daemon' },
    resultSchema: { type: 'object', properties: { before: { type: 'boolean' } }, required: ['before'], additionalProperties: false } };
  const runtime = await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: home.machineId, serverIdentityId: home.serverId }) }, plugins: [{
    manifest: createPluginManifestV2Fixture({ id: pluginId,
      hostAccess: { required: [{ id: 'account-storage', capability: 'storage.account', reason: 'Keep the choice.', scope: { enabled: true } }], optional: [] },
      contributes: { actions: [{ ...action, id: 'turn-on' }, { ...action, id: 'undeclared' }, { ...action, id: 'held', approvalInputCustody: 'live_only' },
        { id: 'request-data', title: 'Name the choice', scopes: ['global'], surfaces: ['plugin'], dangerLevel: 'safe', readOnly: true,
          execution: { target: 'account', account: { artifactId: 'choice-account-runtime', exportName: 'activate' }, invokingUi: true, requestDataFor: { actions: ['turn-on', 'held'] } } }] } }),
    files: { 'daemon.mjs': `export function activate(api) { for (const id of ['turn-on', 'undeclared']) api.actions.register(id, async (_input, context) => {
      const { kv } = context.services.storage.account;
      const saved = await kv.get('choice');
      globalThis.__savedChoiceRuns.push(id);
      await kv.set('choice', true, { expectedVersion: saved?.version ?? 'absent' });
      return { before: saved?.value ?? false };
    });
    api.actions.register('held', async (_input, context) => {
      const saved = await context.services.storage.account.kv.get('choice');
      globalThis.__savedChoiceRuns.push('held');
      return { before: saved.value };
    }); }` },
  }] });
  fixture.cleanups.push(() => runtime.dispose());
  let decidedBy: Parameters<typeof createExecutor>[6];
  const device = await openGuestDevice(fixture, guest, (...args) => {
    if (args[6]?.invocation?.requesterPolicy?.pluginData) decidedBy = args[6];
    return createExecutor(...args);
  }, bootstrap);
  await device.saveActions({});
  await device.sendAnyRequest();
  const call = (localId: string) => run('action.invoke', { action: { pluginId, localId }, input: null });
  const approve = async (sent: RequestPluginDataV1, answer: object = {}) => {
    const asked = await call('turn-on');
    expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    return await decide(ActionApprovalRequestCreatedResultSchema.parse(asked.ok ? asked.result : null).artifactId, sent, answer);
  };
  const decide = async (artifactId: string, sent: RequestPluginDataV1 | null, answer: object = {}) => {
    const [actionId, requestId, target] = ['approval.request.decide' as const, randomUUID(), { kind: 'machine' as const, machineId: home.machineId }];
    const input = { artifactId, decision: 'approve', serverIdentityId: home.serverId, originServerId: serverId, ...answer };
    const invocation = projectExternalActionRequesterInvocationV1({ actionId, account: { accountId: guest.accountId, serverId: home.serverId }, target,
      context: { surface: 'ui', actionCaller: { kind: 'host' }, authority: 'present_user' },
      requesterPolicy: { requestId, input, settings: { v: 1, actions: {} }, settingsVersion: 1, settingsWithheld: true, ...(sent ? { pluginData: [sent] } : {}) } });
    if (!invocation || 'ok' in invocation) throw new Error('The App sent no yes');
    return await runWithServerHttpBaseUrl(home.baseUrl, () => dispatchOriginalAccountAction({ actionId, input, requestId, target, credentials: device.credentials,
      serverHttpBaseUrl: home.baseUrl, serverIdentityId: home.serverId, authority: 'present_user', invocation }));
  };
  const decided = await approve({ pluginId, kv: [{ key: 'choice', entry: { version: 4, value: false } }] });
  expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true, result: { before: false } } } });
  expect(ran).toEqual(['turn-on']);
  // Their App saves what changed.
  expect(readRequestPluginChangesV1(decidedBy?.invocation?.requesterPolicy?.pluginData ?? [])).toEqual([
    { pluginId, kv: [{ key: 'choice', sentVersion: 4, entry: { version: 5, value: true } }] }]);

  // What the App finished itself is the answer, and nothing runs here.
  const finished = await approve({ pluginId, kv: [], result: { before: true } });
  expect(finished, JSON.stringify(finished)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true, result: { before: true } } } });
  expect(ran).toEqual(['turn-on']);

  // Input that is never stored stays with the waiting call. The same yes reaches it, with what came along.
  const holdQuestion = async () => {
    const known = new Set((await db.artifact.findMany({ where: { accountId: guest.accountId } })).map(({ id }) => id));
    const answered = call('held');
    const asked = await vi.waitFor(async () => {
      const added = (await db.artifact.findMany({ where: { accountId: guest.accountId } })).filter(({ id }) => !known.has(id));
      if (added.length !== 1) throw new Error('No question yet');
      return added[0]!.id;
    }, { timeout: 20_000 });
    return { answered, asked };
  };
  const held = await holdQuestion();
  const yes = await decide(held.asked, { pluginId, kv: [{ key: 'choice', entry: { version: 6, value: true } }] });
  expect(yes, JSON.stringify(yes)).toMatchObject({ ok: true });
  const heldResult = await held.answered;
  expect(heldResult, JSON.stringify(heldResult)).toMatchObject({ ok: true, result: { before: true } });
  const declined = await holdQuestion();
  await decide(declined.asked, null, { decision: 'reject' });
  expect(await declined.answered).toMatchObject({ ok: false });
  expect(ran.splice(1)).toEqual(['held']);

  // The App may answer this Ask by itself, when the person allowed the Action.
  const bySettings = await approve({ pluginId, kv: [{ key: 'choice', entry: { version: 5, value: true } }] }, { bySettings: true });
  expect(bySettings, JSON.stringify(bySettings)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true, result: { before: true } } } });
  expect(ran).toEqual(['turn-on', 'turn-on']);

  // A plugin that doesn't say what this Action reads can't bring it along: the refusal stays.
  expect(await call('undeclared')).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
}, 180_000);


it.each(['e2ee', 'plain'] as const)(
  "projects the shared Project selection from a %s guest's Session birth",
  async mode => {
    const { decodeSessionStoredContent, withSessionContentSelect } = await import('../../../../server/sources/storage/sessionMachineStoredContent');
    const { openSessionDataEncryptionKeyForReseal } = await import('@/api/client/openSessionDataEncryptionKey');
    const { resolveSessionOwnerMetadataViewRead } = await import('../../../../ui/sources/sync/domains/session/readSessionOwnerMetadataView');
    const { createProjectSourceInTx, updateProjectSourceInTx } = await import('../../../../server/sources/app/projects/sources/projectSourceService');
    const { normalizeSessionAccessProjection } = await import('../../../../ui/sources/sync/engine/sessions/normalizeSessionAccessProjection');
    const { readSessionLayout1OwnerMetadata, projectSessionLayout1OwnerMetadata } =
      await import('../../../../ui/sources/sync/engine/sessions/readSessionLayout1OwnerProjection');
    const { readSessionCreationCorrespondence } = await import('@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1');
    const { resolveSessionOwnerContentReadScope, withSessionOwnerContentMaterial } = await import('@/session/metadata/sessionOwnerContentMaterial');
    const { SessionCurrentProjectionRecordV1Schema } = await import('@happier-dev/protocol/sessions/listing/response');

    const fixture = await openHome();
    const { home, serverId, features } = fixture;
    const guest = await addGuest(fixture, mode, 'admin', mode === 'plain' ? 'full' : undefined);
    const credentials: StoredCredentials = guest.secret
      ? { ...guest.credentials, encryption: { type: 'legacy', secret: guest.secret } }
      : guest.credentials;
    const shared = await inTx(tx => createProjectSourceInTx(tx, home.accountId, {
      serverId: home.serverId, requestKey: randomUUID(), name: 'Shared Project',
      audience: [{ principal: { kind: 'account', accountId: guest.accountId }, level: 'view' }],
    }));
    if (!shared.ok) throw new Error(JSON.stringify(shared));
    const defaults = { settings: { coordinationBigWork: 'show_plan_first', coordinationSaveAsTasks: 'always' } } as const;
    expect(await inTx(tx => updateProjectSourceInTx(tx, home.accountId, {
      serverId: home.serverId, sourceId: shared.source.id, expectedRevision: shared.source.revision,
      patch: { sessionDefaults: { expectedRevision: 'absent', defaults } },
    }))).toMatchObject({ ok: true, sessionDefaults: { defaults } });
    const sourceRef = { serverId: home.serverId, sourceId: shared.source.id };
    const installed = createCliActionExecutorFromCredentials({ credentials: fixture.ownerCredentials, serverId,
      serverApiUrl: home.baseUrl, serverIdentityId: home.serverId });
    const daemonToken = home.daemonToken;
    if (!daemonToken) throw new Error('Expected the enrolled computer sign-in');
    const requestId = randomUUID();
    const spawn = SessionSpawnNewMachineActionInputV2Schema.parse({ creationKey: requestId,
      directory: mode === 'e2ee' ? { kind: 'path', path: home.baseDir } : { kind: 'managed' }, executionTarget: { serverId: home.serverId, machineId: home.machineId },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      configuration: { mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1, selectionSource: 'inherited' },
        permissionIntent: { value: null, updatedAtMs: 1 }, options: {} },
      projectContext: { sourceRef }, organizationPlacement: { sectionId: null, tagIds: [] },
    });
    const invoke = async () => {
      if (mode === 'e2ee') {
        const daemon = await createS0DeploymentDaemonIngress({
          home, readAgentIsolation: keepsNobodyApart, operationProtocolCapabilities: computerRuns,
          configureRpc: async rpc => {
            registerSessionCreationTargetPreparationRpc({ rpcHandlerManager: rpc });
            return [RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE, RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT];
          },
          createExternalActionExecutor: () => ({ ...installed, observeSessionBirth: async () => null, execute: async (actionId, input, context) => {
            if (actionId !== 'session.spawn_new') return installed.execute(actionId, input, context);
            const authorization = context?.externalActionExecutionAuthorization;
            const authority = authorization && readRestrictedSessionHttpAuthority(authorization, daemonToken);
            if (!authorization || !authority) throw new Error('Home did not authorize the guest start');
            expect(authorization.binding.projectSessionDefaultsAdmission).toMatchObject({ sourceRef });
            // Replace process launch with an on-computer metadata fixture. The encrypted owner envelope is sealed by
            // the requester before dispatch and must reach the database unchanged by this adapter.
            const birth = await commitRestrictedDaemonSessionBirth({ authorization, authority, token: daemonToken,
              metadata: createTestMetadata({ machineId: home.machineId, path: home.baseDir, homeDir: home.baseDir, permissionMode: 'default' }) });
            if (!birth) throw new Error('Home refused the restricted Session birth');
            return completeSpawnActionResult({ type: 'success', sessionId: birth.sessionId, disposition: birth.created ? 'created' : 'rejoined',
              executionTarget: { serverId: home.serverId, machineId: home.machineId }, organizationPlacement: birth.organizationPlacement,
              initialInput: { status: 'notRequested' } });
          } }),
        });
        fixture.cleanups.push(() => daemon.close());
        return await createCliActionExecutorFromCredentials({
          credentials, externalActionClient: true, serverId, serverApiUrl: home.baseUrl, serverIdentityId: home.serverId,
          readCredentials: async () => credentials, resolveServerFeaturesSnapshot: () => features,
        }).execute('session.spawn_new', spawn, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
          actionRequestId: requestId });
      }
      const { ApiClient } = await import('@/api/api');
      const { commitDaemonLaunchSession } = await import('@/daemon/spawn/commitDaemonLaunchSession');
      const { readRequesterMachineAdmissionCurrent } = await import('@/daemon/sessionEncryption/requesterSessionCredentials');
      const { buildSessionCreationCorrespondence } = await import('@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1');
      const attribution = { serverId, accountId: guest.accountId, machineId: home.machineId, installationId: home.installationId };
      const admission = await readRequesterMachineAdmissionCurrent({ credentials, attribution, serverHttpBaseUrl: home.baseUrl,
        boundary: { machineId: home.machineId, daemonToken, isHomeCurrent: () => true,
          getObservedServerIdentityId: () => home.serverId, readInstallation: readInstallationIdentityIfExistsSync } });
      expect(admission).toMatchObject({ actorAccountId: guest.accountId, custodianAccountId: home.accountId, role: 'manage' });

      // The Full Machine receives the ordinary CLI Action's creation recipe. Exercise the
      // daemon's birth writer with that input and the guest's sign-in against the real Home.
      if (!spawn.directory || !spawn.agentTarget || !spawn.projectContext) throw new Error('Expected the complete Project Start fixture');
      const sessionCreationCorrespondence = buildSessionCreationCorrespondence({
        identity: { callerCreationNamespace: 'guest-plain-start', creationKey: requestId },
        recipe: { execution: { machineId: home.machineId, directory: spawn.directory },
          organization: { folderId: null, tagIds: [] }, agentTarget: spawn.agentTarget, projectContext: spawn.projectContext },
      });
      return await commitDaemonLaunchSession({ api: await ApiClient.create(credentials), credentials,
        options: { directory: home.baseDir, directoryKind: 'managed',
          sessionCreationTag: sessionCreationCorrespondence.sessionCreationTag, sessionCreationCorrespondence },
        directory: home.baseDir, localBirthMachineId: home.machineId, startingMachineId: null });
    };
    const result = await runWithServerHttpBaseUrl(home.baseUrl, invoke);
    const rows = decodeSessionStoredContent(await db.session.findMany({ where: { accountId: guest.accountId },
      select: withSessionContentSelect({ id: true, projectKey: true, workspaceId: true, metadata: true, ownerMetadata: true }),
    }));
    expect({ result, rows }, JSON.stringify({ result, refused: fixture.refused })).toMatchObject({ result: { ok: true }, rows: [{ projectKey: null, workspaceId: null }] });
    const row = rows[0]!;
    if (mode === 'e2ee') expect(row.id).toMatch(/^scoped-start-/);
    const response = await axios.get(`${home.baseUrl}/v2/sessions/${row.id}`, {
      headers: { Authorization: `Bearer ${credentials.token}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() },
    });
    const record = SessionCurrentProjectionRecordV1Schema.parse(response.data.session);
    expect(record.metadata).toBe(row.metadata);
    expect(record.ownerMetadata).toEqual(JSON.parse(row.ownerMetadata ?? 'null'));
    expect(record.ownerAccountId).toBe(guest.accountId);
    const computerOwner = await axios.get(`${home.baseUrl}/v2/sessions/${row.id}`, {
      headers: { Authorization: `Bearer ${home.token}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() },
      validateStatus: () => true,
    });
    if (computerOwner.status === 200) expect(computerOwner.data.session.ownerMetadata ?? null).toBeNull();
    else expect([403, 404]).toContain(computerOwner.status);
    if (mode === 'plain') {
      expect(record.ownerMetadata).toMatchObject({
        t: 'plain', v: { system: { sessionCreationCorrespondenceV1: { recipe: { projectContext: { sourceRef } } } } },
      });
      return;
    }
    expect(record.ownerMetadata?.t).toBe('encrypted');
    const read = withSessionOwnerContentMaterial(credentials, resolveSessionOwnerContentReadScope(mode, record.ownerMetadata),
      material => readSessionLayout1OwnerMetadata({
        access: normalizeSessionAccessProjection(record, { allowLegacy: false }),
        accountMode: mode, session: record, accountCurrentness: undefined, readAccountMaterial: () => material,
        credentials: { token: credentials.token, ...(guest.secret ? { secret: encodeBase64(guest.secret, 'base64url') } : {}) },
        ownerMetadataEnvelope: record.ownerMetadata,
      }));
    const key = await openSessionDataEncryptionKeyForReseal({ credential: credentials, session: record });
    if (!key) throw new Error('Could not open the stored shared metadata');
    const projection = projectSessionLayout1OwnerMetadata({ sharedMetadata: key.sharedMetadata, ownerMetadataRead: read });
    key.dataKey.fill(0);
    expect(projection.kind, JSON.stringify(read.kind === 'unavailable' ? read : null)).toBe('owner');
    if (projection.kind !== 'owner') throw new Error('Expected the requester owner projection');
    const view = resolveSessionOwnerMetadataViewRead({
      metadataLayoutVersion: record.metadataLayoutVersion, ownerMetadataView: projection.ownerMetadataView,
    });
    if (view.kind !== 'available') throw new Error('Expected the available owner view');
    const metadata = view.metadata;
    expect(metadata).toMatchObject({ path: home.baseDir, machineId: home.machineId });
    expect(metadata.workspaceId).toBeUndefined();
    expect(metadata.projectId).toBeUndefined();
    const correspondence = readSessionCreationCorrespondence(metadata);
    const observed = { projection: view.kind, projectKey: row.projectKey, rowWorkspaceId: row.workspaceId,
      workspaceId: metadata.workspaceId ?? null, projectId: metadata.projectId ?? null, path: metadata.path,
      machineId: metadata.machineId, correspondence: correspondence ?? null, expectedSource: sourceRef };
    expect(correspondence ?? null).toBeNull();
    expect(key.sharedMetadata).not.toHaveProperty('work');
    expect(metadata, JSON.stringify(observed)).toMatchObject({
      work: { sessionStartProjectContextV1: { sourceRef } },
    });
  }, 180_000);

it.each(['committed', 'never reached Home', 'ambiguous without a birth'] as const)(
  "recovers a guest's CLI start on the owner's computer after replacing the Home listener (%s)",
  async first => {
    const transport: { drop: 'before' | 'after' | null } = { drop: null };
    const fixture = await openHome(transport);
    const { home, serverId, features } = fixture;
    const guest = await addGuest(fixture, 'e2ee', 'admin');
    if (!guest.secret) throw new Error('Missing fixture recovery material');
    const credentials: StoredCredentials = { ...guest.credentials, encryption: { type: 'legacy', secret: guest.secret } };
    const installed = createCliActionExecutorFromCredentials({ credentials: fixture.ownerCredentials, serverId,
      serverApiUrl: home.baseUrl, serverIdentityId: home.serverId });
    let launched = 0;
    let rejectLaunch = first === 'ambiguous without a birth';
    const connect = () => createS0DeploymentDaemonIngress({
      home, readAgentIsolation: keepsNobodyApart, operationProtocolCapabilities: computerRuns,
      configureRpc: rpc => {
        registerSessionCreationTargetPreparationRpc({ rpcHandlerManager: rpc });
        return [RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE, RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT];
      },
      createExternalActionExecutor: () => ({ ...installed, execute: async (actionId, input, context) => {
        if (actionId !== 'session.spawn_new') return installed.execute(actionId, input, context);
        if (rejectLaunch) return { ok: false, errorCode: 'action_outcome_unknown', error: 'action_outcome_unknown' };
        const authorization = context?.externalActionExecutionAuthorization;
        const authority = authorization && readRestrictedSessionHttpAuthority(authorization, home.daemonToken);
        if (!authorization || !authority) throw new Error('Home did not authorize the guest start');
        const birth = await commitRestrictedDaemonSessionBirth({ authorization, authority, token: home.daemonToken,
          metadata: createTestMetadata({ machineId: home.machineId, path: home.baseDir, homeDir: home.baseDir, permissionMode: 'default' }) });
        if (!birth) throw new Error('Home refused the guest birth');
        if (birth.created) launched++;
        return completeSpawnActionResult({ type: 'success', sessionId: birth.sessionId, disposition: birth.created ? 'created' : 'rejoined',
          executionTarget: { serverId: home.serverId, machineId: home.machineId }, organizationPlacement: birth.organizationPlacement,
          initialInput: { status: 'notRequested' } });
      } }),
    });
    let daemon = await connect();
    fixture.cleanups.push(() => daemon.close());
    const requestId = randomUUID();
    const target = { serverId: home.serverId, machineId: home.machineId };
    const spawn = SessionSpawnNewMachineActionInputV2Schema.parse({ creationKey: requestId, directory: { kind: 'path', path: home.baseDir },
      executionTarget: target, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      configuration: { mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1, selectionSource: 'inherited' },
        permissionIntent: { value: null, updatedAtMs: 1 }, options: {} }, organizationPlacement: { sectionId: null, tagIds: [] } });
    const run = (resume = false) => runWithServerHttpBaseUrl(home.baseUrl, () => createCliActionExecutorFromCredentials({
      credentials, externalActionClient: true, serverId, serverApiUrl: home.baseUrl, serverIdentityId: home.serverId,
      readCredentials: async () => credentials, resolveServerFeaturesSnapshot: () => features,
    }).execute('session.spawn_new', spawn, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
      actionRequestId: requestId, ...(resume ? { resumeActionRequest: true } : {}) }));
    const rows = () => db.session.findMany({ where: { accountId: guest.accountId }, select: { id: true } });

    transport.drop = first === 'never reached Home' ? 'before' : 'after';
    const uncertain = await run();
    expect(transport.drop, JSON.stringify(uncertain)).toBeNull();
    expect(uncertain).toMatchObject({ ok: false });
    const before = await rows();
    expect(before).toHaveLength(first === 'committed' ? 1 : 0);

    await daemon.close();
    await home.replaceListener();
    // A committed birth should be recoverable before the computer reconnects.
    if (first !== 'committed') daemon = await connect();
    rejectLaunch = false;
    const repeated = await run(true);
    expect(repeated, JSON.stringify(repeated)).toMatchObject({ ok: true, result: {
      type: 'success', disposition: before.length ? 'rejoined' : 'created',
      ...(before[0] ? { sessionId: before[0].id } : {}),
    } });
    expect(await rows()).toEqual([{ id: repeated.ok ? (repeated.result as { sessionId: string }).sessionId : '' }]);
    expect(launched).toBe(1);
  }, 180_000);

/** A computer opens what its own person's other computer, or its own Session, sealed for it. */
const opensOwnRequests = ({ home, serverId, ownerCredentials }: Home, machineId: string) =>
  (request: Omit<Parameters<typeof prepareInstalledRequesterAccountActionContext>[0], 'machineId' | 'serverId' | 'serverHttpBaseUrl'
    | 'createExecutor' | 'resolveCurrentMachineExecutionOriginContext' | 'purpose'>
    & Partial<Pick<Parameters<typeof prepareInstalledRequesterAccountActionContext>[0], 'purpose'>>) =>
    runWithServerHttpBaseUrl(home.baseUrl, () => prepareInstalledRequesterAccountActionContext({ ...request,
      purpose: request.purpose ?? { kind: 'external_action' }, machineId, serverId, serverHttpBaseUrl: home.baseUrl,
      ownCredentials: ownerCredentials, resolveAuthenticatedOwnAccountId: async () => home.accountId,
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId: home.serverId }),
      createExecutor: () => createActionExecutor(createUnavailableActionTransportDeps()) }));

/** An Agent's Action that the person set to Allowed has a second step at Home or on a computer. It belongs to the same yes. */
async function openAgentActions(actions: readonly ActionId[], { allowed = true, asker = 'owner' }: Readonly<{ allowed?: boolean; asker?: 'owner' | 'guest' }> = {}) {
  const fixture = await openHome();
  const { home } = fixture;
  const guest = asker === 'guest' ? await addGuest(fixture, 'plain', 'admin') : undefined;
  await allowForAgent(guest?.accountId ?? home.accountId, Object.fromEntries(actions.map(id => [id, {}])),
    allowed ? Object.fromEntries(actions.map(id => [id, ['agent']])) : {});
  const installed = guest ? undefined : openInstalledMachine(fixture, {});
  installed?.installHandlers({ receivingCustody: testAccountActionCustody, currentServerId: home.serverId,
    resolveTarget: unmounted('request target'), executor: createActionExecutor(createUnavailableActionTransportDeps()),
    prepareRequesterAccountContext: opensOwnRequests(fixture, home.machineId) });
  const own = installed?.machine;
  if (own) {
    own.connect();
    // It says what it can do once its connection settled. This fixture's Home doesn't offer every part, so the test adds the rest.
    await expect.poll(() => own.getSessionSyncPendingInputServerContractResult(), { timeout: 15_000 }).not.toBeNull();
    await own.publishOperationProtocolCapabilities(computerRuns);
  }
  const session = await openSessionActions(fixture, guest, undefined, false, own);
  const arrived: { machineId: string; method: string; request: unknown }[] = [];
  const answer = (method: string, respond: (request: unknown) => unknown, calls: unknown = own && Reflect.get(own, 'rpcHandlerManager'), machineId = home.machineId) => {
    if (!(calls instanceof RpcHandlerManager)) throw new Error('Missing computer');
    calls.registerHandler(method, async (request: unknown) => {
      arrived.push({ machineId, method, request });
      return respond(request);
    });
  };
  return { fixture, home, guest, session, arrived, answer, own };
}

const mcpCatalogRow = ({ home }: Home, token: string, change?: object) => axios.request({ url: `${home.baseUrl}${MCP_SERVER_CATALOG_ROWS_ROUTE_V1}`,
  ...(change ? { method: 'POST', data: change } : {}), headers: { Authorization: `Bearer ${token}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() } });
const saveMcpServer = async (fixture: Home, token: string, remote: object = {}) => expect((await mcpCatalogRow(fixture, token, {
  expectedRevision: 'absent', sourceSettingsVersion: 1, referencedSavedSecretIds: [], savedSecretRevisions: [],
  content: sealMcpServerCatalogContentV1({ mode: 'plain', material: null, writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
    catalog: { v: 1, servers: [{ id: 'linear', name: 'linear', transport: 'http', remote: { url: 'https://example.test/mcp', headers: {}, ...remote },
      env: {}, createdAt: 1, updatedAt: 1 }], bindings: [] } }),
})).data).toMatchObject({ status: 'updated' });
const newSkill = { source: { kind: 'upload', files: [{ path: 'SKILL.md', contentKind: 'utf8',
  contentBase64: Buffer.from('---\nname: release-notes\ndescription: Write notes\n---\nWrite them.').toString('base64') }] } };
const readSkillId = (result: unknown) =>
  z.object({ result: z.object({ skillIds: z.array(z.string()).check(z.minLength(1)) }) }).parse(result).result.skillIds[0]!;
const storedSession = async (id: string) => {
  const { metadata, ownerMetadata } = await db.session.findUniqueOrThrow({ where: { id } });
  return JSON.stringify([metadata, ownerMetadata]);
};

type AgentActions = Awaited<ReturnType<typeof openAgentActions>>;
function answerMcpSignIn({ fixture, home, answer }: Pick<AgentActions, 'fixture' | 'home' | 'answer'>) {
  // The sign-in runs on this computer. Its OAuth server is the absent network; Home keeps the real attempt.
  const attemptId = randomUUID();
  const service = MCP_SIGN_IN_CONNECTED_SERVICE_REF_V1;
  const target = { kind: 'attempt', attemptId, service, modeId: 'oauth' };
  const mode = MCP_SIGN_IN_CONNECTED_ACCOUNT_DESCRIPTOR.authentication.modes.find(entry => entry.id === 'oauth');
  const authorizationUrl = 'https://issuer.example.test/authorize';
  const source = { occurrenceId: 'this computer', sourceCustody: { kind: 'host' } };
  let values: unknown = {};
  answer(CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD, request => {
    const { command } = ConnectedAccountControlCommandRequestSchema.parse(request);
    if (command.operation === 'describeService') return { status: 'described', service, descriptor: MCP_SIGN_IN_CONNECTED_ACCOUNT_DESCRIPTOR,
      ...source, accounts: [], operationTransport: { kind: 'v4' } };
    if (command.operation === 'replaceConfiguration') values = command.values;
    return { status: command.operation === 'readConfiguration' ? 'configuration' : 'configurationCommitted', target, mode, ...source,
      configuration: { status: 'ready', revision: command.operation === 'readConfiguration' ? null : 'set', values, configuredSecretFieldIds: [], missingFieldIds: [] } };
  });
  answer(CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD, async request => {
    const { command } = ConnectedAccountAuthenticationCommandRequestSchema.parse(request);
    if (command.operation === 'beginConnect') {
      await runWithServerHttpBaseUrl(home.baseUrl, () => createConnectedAccountAttemptTransactionApi({ token: fixture.ownerCredentials.token }).create({
        kind: 'oauth', attemptId, content: { t: 'plain', v: {} },
        scope: { machineId: home.machineId, service, modeId: 'oauth', intent: 'connect', phase: 'configurationRequired', createdAtMs: Date.now() } }));
      return { status: 'configurationRequired', attemptId, target, missingFieldIds: ['serverId', 'resource'] };
    }
    return { status: 'starting', attemptId };
  });
  answer(CONNECTED_ACCOUNT_AUTHENTICATION_READ_RPC_METHOD, () => ({ status: 'awaitingOAuth', attemptId, authorizationUrl,
    callbackUrl: MCP_OAUTH_CALLBACK_URL_V1, expiresAtMs: Date.now() + 60_000 }));
  return { result: { attemptId, authorizationUrl, machineId: home.machineId }, values: () => values };
}

it("changes and signs in to a saved MCP server from the person's own Agent", async () => {
  const { fixture, home, session, answer, arrived } = await openAgentActions(['mcp.servers.tools.set', 'mcp.servers.signIn.start']);
  await saveMcpServer(fixture, fixture.ownerCredentials.token);
  const changed = await session.run('mcp.servers.tools.set', { serverId: 'linear', tools: { write: 'allow' } });
  expect({ changed, refused: fixture.refused }).toMatchObject({ changed: { ok: true, result: { revision: 1 } } });
  expect((await mcpCatalogRow(fixture, fixture.ownerCredentials.token)).data)
    .toMatchObject({ content: { v: { servers: [{ id: 'linear', tools: { overrides: { write: 'allow' } } }] } } });

  const signedIn = answerMcpSignIn({ fixture, home, answer });
  const signIn = await session.run('mcp.servers.signIn.start', { serverId: 'linear' });
  expect({ signIn, refused: fixture.refused }).toMatchObject({ signIn: { ok: true, result: signedIn.result } });
  expect(signedIn.values()).toMatchObject({ serverId: 'linear', resource: 'https://example.test/mcp' });
  expect(new Set(arrived.map(call => call.machineId))).toEqual(new Set([home.machineId]));
}, 180_000);

it('turns an added skill on in the Session whose Agent asked', async () => {
  const { fixture, session } = await openAgentActions(['skills.install']);
  const result = await session.run('skills.install', newSkill);
  expect({ result, refused: fixture.refused }).toMatchObject({ result: { ok: true, result: { includedInSessionId: session.sessionId } } });
  expect(await storedSession(session.sessionId)).toContain(readSkillId(result));
}, 180_000);

it("changes where the person's skills and MCP servers are on", async () => {
  const { fixture, session } = await openAgentActions(['mcp.rules.set', 'skills.install', 'skills.rules.set']);
  await saveMcpServer(fixture, fixture.ownerCredentials.token);
  const change = { kind: 'write', write: { place: { t: 'allMachines' }, state: 'off' } };
  const off = [{ target: { t: 'allMachines' }, enabled: false }];
  const server = await session.run('mcp.rules.set', { items: [{ serverId: 'linear' }], change });
  expect({ server, refused: fixture.refused }).toMatchObject({ server: { ok: true, result: { items: [{ rules: off }], revision: 1 } } });
  expect(JSON.stringify((await mcpCatalogRow(fixture, fixture.ownerCredentials.token)).data)).toContain('"enabled":false');
  const skillId = readSkillId(await session.run('skills.install', newSkill));
  const skill = await session.run('skills.rules.set', { items: [{ skillId }], change });
  expect({ skill, refused: fixture.refused }).toMatchObject({ skill: { ok: true, result: { items: [{ skillId, rules: off }] } } });
}, 180_000);

it('turns a found skill on in the Session whose Agent adopted it', async () => {
  const { fixture, home, session, answer } = await openAgentActions(['skills.found.adopt']);
  const path = join(home.baseDir, 'skills', 'release-notes');
  const bundle = Buffer.from(JSON.stringify({ name: 'release-notes', path, agents: [], pluginOwned: null, files: newSkill.source.files }));
  answer(RPC_METHODS.DAEMON_PROMPT_ASSETS_DOWNLOAD_INIT, () => ({ success: true, downloadId: 'found', chunkSizeBytes: bundle.length, sizeBytes: bundle.length, name: 'release-notes' }));
  answer(RPC_METHODS.DAEMON_PROMPT_ASSETS_DOWNLOAD_CHUNK, () => ({ success: true, contentBase64: bundle.toString('base64'), isLast: true }));
  answer(RPC_METHODS.DAEMON_PROMPT_ASSETS_DOWNLOAD_FINALIZE, () => ({ success: true }));
  const result = await session.run('skills.found.adopt', { machineId: home.machineId, items: [{ name: 'release-notes', path }] });
  expect({ result, refused: fixture.refused }).toMatchObject({ result: { ok: true, result: { includedInSessionId: session.sessionId } } });
  expect(await storedSession(session.sessionId)).toContain(readSkillId(result));
}, 180_000);

it("changes what its own Session uses, and no other Session's", async () => {
  const { fixture, home, session } = await openAgentActions(['session.capabilities.set', 'skills.install']);
  await saveMcpServer(fixture, fixture.ownerCredentials.token);
  // Its Agent said that a resumed turn can use a server added meanwhile.
  const metadata = { ...createTestMetadata({ machineId: home.machineId, path: home.baseDir, homeDir: home.baseDir, permissionMode: 'default' }),
    agentRuntimeCapabilitiesV1: { capabilitySelection: { vendorResume: 'supported', skillsLiveReload: 'supported' } } };
  const owner = createSessionOwnerMetadataV1({ metadata });
  if (!owner.ok) throw new Error('Invalid Session fixture');
  await db.session.update({ where: { id: session.sessionId }, data: { metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
    ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata)) } });
  const skillId = readSkillId(await session.run('skills.install', newSkill));
  const other = await createSession(home, { accountId: home.accountId, machineId: home.machineId, active: true });
  const stranger = await addGuest(fixture, 'plain', 'admin');
  const strangers = await createSession(home, { accountId: stranger.accountId, machineId: home.machineId, active: true });
  const before = [await storedSession(other), await storedSession(strangers)];
  for (const [kind, id, state] of [['skill', skillId, 'off'], ['mcp_server', 'linear', 'on']]) {
    const set = (sessionId: string) => session.run('session.capabilities.set', { sessionId, kind, id, state });
    const own = await set(session.sessionId);
    expect(own, JSON.stringify({ own, refused: fixture.refused })).toMatchObject({ ok: true, result: { ok: true, state } });
    expect(await storedSession(session.sessionId)).toContain(id);
    expect([await set(other), await set(strangers)]).toMatchObject([{ ok: false }, { ok: false }]);
  }
  expect([await storedSession(other), await storedSession(strangers)]).toEqual(before);
}, 180_000);

/** The Agent Registry answers; only its network is absent. */
function answerAgentRegistry() {
  const source = BUILT_IN_REGISTRY_SOURCES_V1.find(entry => entry.format === 'acp-registry')!;
  const registry = structuredClone(ACP_REGISTRY_V1_FIXTURE);
  const agent = registry.agents.find(entry => entry.id === 'claude-acp')!;
  const network = globalThis.fetch;
  const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) =>
    (input instanceof Request ? input.url : String(input)) === source.url ? Response.json(registry) : network(input, init));
  onTestFinished(() => upstream.mockRestore());
  return { sourceId: source.id, itemId: agent.id, version: agent.version };
}

/** Another computer of the same person. */
async function addOwnComputer(fixture: Home) {
  const { home } = fixture;
  const installation = installationKeyPairFixture();
  const token = await auth.createToken(home.accountId, undefined, { signIn: 'new', kind: 'terminal', authority: 'account_automation' });
  const metadata = { host: 'second computer', platform: 'linux', happyCliVersion: 'test', homeDir: home.baseDir, happyHomeDir: home.baseDir };
  const machine = await db.machine.create({ data: { id: randomUUID(), accountId: home.accountId,
    operationProtocolCapabilities: computerRuns, operationProtocolCapabilitiesRevision: 1, signInId: (await auth.verifyToken(token))?.signIn?.id, active: true,
    installationId: randomUUID(), installationPublicKey: new Uint8Array(installation.ed25519PublicKey), installationMlDsa65PublicKey: new Uint8Array(installation.publicKey),
    installationXWingPublicKey: installationXWingPublicKeyFixture(new Uint8Array(installation.publicKey)),
    metadata: encodePlainMachineStoredContent(metadata), dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)) } });
  const installationId = machine.installationId!;
  const socket = await connectComputer(fixture, { token, machineId: machine.id, accountId: home.accountId, installationId, installation });
  const calls = new RpcHandlerManager({ scopePrefix: machine.id, encryptionMode: 'plain', localMachineId: machine.id,
    authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, { machineId: machine.id,
      resolveCustodianAccountId: async () => home.accountId, resolveInstallationId: () => installationId,
      verifyMachineAdmission: admission => verifyMachineRpcAdmissionCurrent({ ...admission, privateKey: installation.secretKey,
        daemonToken: token, serverHttpBaseUrl: home.baseUrl }) }, source),
    prepareRequesterAccountContext: opensOwnRequests(fixture, machine.id) });
  // Both computers run in this process; each reads the identity file on its own disk.
  const identity: ReturnType<typeof installationStore.readInstallationIdentityIfExistsSync> = { version: 1, installationId, createdAt: 1,
    publicKey: Buffer.from(installation.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(installation.secretKey).toString('base64url') };
  const here = new AsyncLocalStorage<true>();
  const readOwnIdentity = installationStore.readInstallationIdentityIfExistsSync;
  const disk = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockImplementation((...args) =>
    here.getStore() ? identity : readOwnIdentity(...args));
  fixture.cleanups.push(() => disk.mockRestore());
  socket.on(SOCKET_RPC_EVENTS.REQUEST, (request: Parameters<typeof calls.handleRequest>[0], reply: (response: unknown) => void) => {
    void here.run(true, () => calls.handleRequest(request, undefined, 'authenticated_home_socket')).then(reply);
  });
  return { machineId: machine.id, calls, start: async () => {
    const registered = new Promise<void>(resolve => socket.on(SOCKET_RPC_EVENTS.REGISTERED, () => resolve()));
    calls.onSocketConnect(socket);
    await registered;
    await publishMachineOperationProtocolCapabilitiesOnSocket({ socket, machineId: machine.id, capabilities: computerRuns });
  } };
}

it.each(['this', 'another'] as const)('installs the Agent it added on %s computer of the person', async where => {
  const { fixture, home, session, answer, arrived } = await openAgentActions(['agents.acp.backends.installFromRegistry']);
  const fromRegistry = answerAgentRegistry();
  const second = where === 'another' ? await addOwnComputer(fixture) : undefined;
  const machineId = second?.machineId ?? home.machineId;
  // What is on the computer's disk is the stand-in; its admission of each call is real.
  answer(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
    () => ({ protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: {} } }), second?.calls, machineId);
  answer(RPC_METHODS.CAPABILITIES_DETECT, request => {
    const { requests } = z.object({ requests: z.array(z.object({ params: z.object({ definitions: z.array(z.object({ definitionId: z.string(), title: z.string() })) }) })) }).parse(request);
    return { protocolVersion: 1, results: { 'tool.acpAgentInventory': { ok: true, checkedAt: 1, data: { items: requests.flatMap(entry => entry.params.definitions).map(definition => ({
      agentId: buildConfiguredAcpAgentSelectionV1(definition.definitionId).agentId, definitionId: definition.definitionId, title: definition.title,
      installed: false, managed: true, fit: { kind: 'can_run', via: 'npm' }, version: null, latestVersion: null, update: { supported: false, command: null },
      signIn: { status: 'unknown', loginSupport: 'unsupported' }, platform: { supported: true },
      install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [] })) } } } };
  }, second?.calls, machineId);
  answer(RPC_METHODS.DAEMON_AGENTS_INSTALL_START, () => ({ ok: true, jobId: 'job' }), second?.calls, machineId);
  await second?.start();
  const result = await session.run('agents.acp.backends.installFromRegistry', { fromRegistry, installOn: [machineId] });
  expect({ result, arrived, refused: fixture.refused }).toMatchObject({ result: { ok: true, result: { jobs: [{ machineId, jobId: 'job' }] } } });
  expect(arrived.filter(call => call.method === RPC_METHODS.DAEMON_AGENTS_INSTALL_START)).toMatchObject([{ machineId, request: { intent: 'install' } }]);
  if (second) expect(arrived.every(call => call.machineId === machineId)).toBe(true);
}, 180_000);

it("asks first when the person didn't allow it, and does nothing yet", async () => {
  const { fixture, home, session, answer, arrived } = await openAgentActions(['mcp.servers.tools.set', 'skills.install', 'agents.acp.backends.installFromRegistry'], { allowed: false });
  await saveMcpServer(fixture, fixture.ownerCredentials.token);
  answer(RPC_METHODS.DAEMON_AGENTS_INSTALL_START, () => ({ ok: true, jobId: 'job' }));
  const before = (await mcpCatalogRow(fixture, fixture.ownerCredentials.token)).data;
  const asked = [
    await session.run('mcp.servers.tools.set', { serverId: 'linear', tools: { write: 'allow' } }),
    await session.run('skills.install', newSkill),
    await session.run('agents.acp.backends.installFromRegistry', { fromRegistry: answerAgentRegistry(), installOn: [home.machineId] }),
  ];
  expect(asked, JSON.stringify(asked)).toMatchObject(asked.map(() => ({ ok: true, result: { kind: 'approval_request_created' } })));
  expect(arrived).toEqual([]);
  expect((await mcpCatalogRow(fixture, fixture.ownerCredentials.token)).data).toEqual(before);
}, 180_000);

it("gives a guest's Agent on another person's computer none of these second steps", async () => {
  const { fixture, home, guest, session } = await openAgentActions(['mcp.servers.tools.set', 'skills.install', 'agents.acp.backends.installFromRegistry'], { asker: 'guest' });
  await saveMcpServer(fixture, guest!.credentials.token);
  const results = [
    await session.run('mcp.servers.tools.set', { serverId: 'linear', tools: { write: 'allow' } }),
    await session.run('skills.install', newSkill),
    await session.run('agents.acp.backends.installFromRegistry', { fromRegistry: answerAgentRegistry(), installOn: [home.machineId] }),
  ];
  expect(results).toMatchObject([
    { ok: false, errorCode: 'mcp_catalog_unavailable' },
    { ok: false, errorCode: 'action_forbidden', details: { incomplete: [{ step: 'session_include' }] } },
    { ok: false, errorCode: 'agent_install_partial', details: { jobs: [], failures: [{ machineId: home.machineId }] } },
  ]);
}, 180_000);

it("signs in to a plugin's MCP server", async () => {
  const { fixture, home, session, answer } = await openAgentActions(['mcp.servers.signIn.start']);
  const server = { pluginId: 'acme.tools', localId: 'remote' };
  const serverId = mcpPluginItemIdV1(server);
  answer(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, () => ({ protocolVersion: 1, projection: { v: 2, generation: 1,
    agentsById: {}, familiesById: { mcp: { family: 'mcp', entriesById: { [mcpPluginServerProjectionKeyV1(server)]: { id: server.localId, ...server,
      contributionKind: 'server', title: 'Remote tools', kind: 'static', transport: { kind: 'http', url: 'https://plugin.example.test/mcp', auth: { kind: 'oauth' } } } } } } } }));
  const signedIn = answerMcpSignIn({ fixture, home, answer });
  const signIn = await session.run('mcp.servers.signIn.start', { serverId });
  expect({ signIn, refused: fixture.refused }).toMatchObject({ signIn: { ok: true, result: signedIn.result } });
  expect(signedIn.values()).toMatchObject({ serverId, resource: 'https://plugin.example.test/mcp' });
}, 180_000);

const firstServer = { expectedRevision: 'absent', entry: { id: 'linear', name: 'linear', transport: 'http',
  remote: { url: 'https://example.test/mcp', headers: {} }, env: {}, createdAt: 1, updatedAt: 1 } };

it("adds the person's very first MCP server", async () => {
  const { fixture, home, session } = await openAgentActions(['mcp.servers.create']);
  // Their Settings changed since this computer last saw them.
  await db.account.update({ where: { id: home.accountId }, data: { settingsVersion: { increment: 1 } } });
  const created = await session.run('mcp.servers.create', firstServer);
  expect({ created, refused: fixture.refused }).toMatchObject({ created: { ok: true } });
  expect(fixture.refused.filter(line => line.includes('/v2/account/settings') || line.includes(MCP_SERVER_CATALOG_ROWS_ROUTE_V1))).toEqual([]);
  expect((await mcpCatalogRow(fixture, fixture.ownerCredentials.token)).data).toMatchObject({ status: 'present', content: { v: { servers: [{ id: 'linear' }] } } });
}, 180_000);

/** The computer holds the sign-in of the saved server and can remove it. */
function answerMcpSignOut(answer: AgentActions['answer'], revoked: unknown = undefined) {
  const service = MCP_SIGN_IN_CONNECTED_SERVICE_REF_V1;
  const account = { service, accountId: 'linear' };
  answer(CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD, request => {
    const { command } = ConnectedAccountControlCommandRequestSchema.parse(request);
    return command.operation === 'describeService' ? { status: 'described', service, descriptor: MCP_SIGN_IN_CONNECTED_ACCOUNT_DESCRIPTOR,
      occurrenceId: 'this computer', sourceCustody: { kind: 'host' }, operationTransport: { kind: 'v4' },
      accounts: [{ ref: account, status: 'connected', authenticationModeId: 'oauth', configurationReady: true, configurationRevision: 'configuration-1',
        revisionSemantics: 'revisioned', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', scopes: ['read'] }] }
      : revoked ?? { status: 'revoked', account, remoteStatus: 'remoteRevoked' };
  });
  return { account, credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa' };
}
const signOuts = (arrived: AgentActions['arrived']) => arrived.map(call => ConnectedAccountControlCommandRequestSchema.safeParse(call.request))
  .flatMap(request => request.success && request.data.command.operation === 'revokeAccount' ? [request.data.command] : []);

it('removes an MCP server together with its sign-in', async () => {
  const { fixture, session, answer, arrived } = await openAgentActions(['mcp.servers.delete']);
  await saveMcpServer(fixture, fixture.ownerCredentials.token, { auth: { kind: 'oauth' } });
  const { account, credentialRevision } = answerMcpSignOut(answer);
  const deleted = await session.run('mcp.servers.delete', { expectedRevision: 0, serverId: 'linear', removeBindings: true });
  expect({ deleted, refused: fixture.refused }, JSON.stringify({ deleted, refused: fixture.refused })).toMatchObject({ deleted: { ok: true, result: { signOut: { status: 'revoked', remoteStatus: 'remoteRevoked' } } } });
  expect(signOuts(arrived)).toMatchObject([{ account, expectedCredentialRevision: credentialRevision, cleanupGroupReferences: true }]);
  expect((await mcpCatalogRow(fixture, fixture.ownerCredentials.token)).data).toMatchObject({ content: { v: { servers: [] } } });
}, 180_000);

it("keeps an MCP server whose sign-in couldn't be removed", async () => {
  const { fixture, session, answer } = await openAgentActions(['mcp.servers.delete']);
  await saveMcpServer(fixture, fixture.ownerCredentials.token, { auth: { kind: 'oauth' } });
  answerMcpSignOut(answer, { status: 'conflict', code: 'connect_credential_mutation_superseded' });
  expect(await session.run('mcp.servers.delete', { expectedRevision: 0, serverId: 'linear', removeBindings: true }))
    .toMatchObject({ ok: false, errorCode: 'connect_credential_mutation_superseded' });
  expect((await mcpCatalogRow(fixture, fixture.ownerCredentials.token)).data).toMatchObject({ content: { v: { servers: [{ id: 'linear' }] } } });
}, 180_000);

/** One skill in the public Registry; only its network is absent. */
function answerSkillRegistry() {
  const commit = '1'.repeat(40);
  const bytes = Buffer.from('---\nname: release-notes\ndescription: Write notes\n---\nWrite them.');
  const sha = computeGitTreeShaV1([{ path: 'SKILL.md', unixMode: 0o644, bytes }]);
  const api = 'https://api.github.com/repos/acme/skills';
  const answers: Readonly<Record<string, () => Response>> = {
    [`${api}/commits/HEAD`]: () => Response.json({ sha: commit }),
    [`${api}/commits/${commit}`]: () => Response.json({ sha: commit }),
    [`${api}/git/trees/${commit}?recursive=1`]: () => Response.json({ sha: 'root', tree: [{ path: 'release-notes', mode: '040000', type: 'tree', sha },
      { path: 'release-notes/SKILL.md', mode: '100644', type: 'blob', sha: computeGitBlobShaV1(bytes), size: bytes.length }] }),
    [`https://raw.githubusercontent.com/acme/skills/${commit}/release-notes/SKILL.md`]: () => new Response(bytes),
  };
  const network = globalThis.fetch;
  const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) =>
    answers[input instanceof Request ? input.url : String(input)]?.() ?? network(input, init));
  onTestFinished(() => upstream.mockRestore());
  return { sourceId: 'builtin:skills-sh', itemId: 'acme/skills/release-notes' };
}

it('turns a skill from the Registry on in the Session whose Agent installed it', async () => {
  const { fixture, home, session } = await openAgentActions(['prompt_registry.install']);
  await updateMachineRegistration(current => ({ ...current, machineId: home.machineId }));
  const result = await session.run('prompt_registry.install', { machineId: home.machineId, ...answerSkillRegistry() });
  expect({ result, refused: fixture.refused }, JSON.stringify({ result, refused: fixture.refused })).toMatchObject({ result: { ok: true, result: { artifactId: expect.any(String) } } });
  const { artifactId } = z.object({ result: z.object({ artifactId: z.string() }) }).parse(result).result;
  expect(await storedSession(session.sessionId)).toContain(artifactId);
}, 180_000);

it('asks before a first server, a removal or a Registry skill, and does nothing yet', async () => {
  const { fixture, home, session, answer, arrived } = await openAgentActions(['mcp.servers.create', 'mcp.servers.delete', 'prompt_registry.install'], { allowed: false });
  await updateMachineRegistration(current => ({ ...current, machineId: home.machineId }));
  answerMcpSignOut(answer);
  const first = await session.run('mcp.servers.create', firstServer);
  expect((await mcpCatalogRow(fixture, fixture.ownerCredentials.token)).data).toMatchObject({ status: 'absent' });
  await saveMcpServer(fixture, fixture.ownerCredentials.token, { auth: { kind: 'oauth' } });
  const asked = [first, await session.run('mcp.servers.delete', { expectedRevision: 0, serverId: 'linear', removeBindings: true }),
    await session.run('prompt_registry.install', { machineId: home.machineId, ...answerSkillRegistry() })];
  expect(asked, JSON.stringify(asked)).toMatchObject(asked.map(() => ({ ok: true, result: { kind: 'approval_request_created' } })));
  expect(signOuts(arrived)).toEqual([]);
  expect((await mcpCatalogRow(fixture, fixture.ownerCredentials.token)).data).toMatchObject({ content: { v: { servers: [{ id: 'linear' }] } } });
}, 180_000);

it("gives a guest's Agent on another person's computer no first server, removal or Registry skill", async () => {
  const { fixture, home, guest, session } = await openAgentActions(['mcp.servers.create', 'mcp.servers.delete', 'prompt_registry.install'], { asker: 'guest' });
  await updateMachineRegistration(current => ({ ...current, machineId: home.machineId }));
  const first = await session.run('mcp.servers.create', firstServer);
  expect((await mcpCatalogRow(fixture, guest!.credentials.token)).data).toMatchObject({ status: 'absent' });
  await saveMcpServer(fixture, guest!.credentials.token, { auth: { kind: 'oauth' } });
  const results = [first, await session.run('mcp.servers.delete', { expectedRevision: 0, serverId: 'linear', removeBindings: true }),
    await session.run('prompt_registry.install', { machineId: home.machineId, ...answerSkillRegistry() })];
  expect(results, JSON.stringify(results)).toMatchObject(results.map(() => ({ ok: false })));
  expect((await mcpCatalogRow(fixture, guest!.credentials.token)).data).toMatchObject({ content: { v: { servers: [{ id: 'linear' }] } } });
}, 180_000);
