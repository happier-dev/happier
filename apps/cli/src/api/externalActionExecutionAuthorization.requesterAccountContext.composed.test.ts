import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { signExternalActionApprovalInputV1, verifyExternalActionMachineRequestV1, verifyExternalActionMachineRpcRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { readRunConnectedServiceSelectionV1 } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { PROJECT_TRUST_ACCOUNT_SCOPED_BLOB_KIND_V1, PROJECT_TRUST_MIGRATION_LIST_PATH_V1, PROJECT_TRUST_ROUTE_V1 } from '@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1';
import { installationKeysAnswerFixture, installationRecipientAnswerFixture, installationXWingFixture, installationXWingPublicKeyFixture, machineMetadataKeysFixture, installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { computeMachineInstallationKeyFingerprintsV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { answerOtherComputerSignIn, createOtherComputerSignInToken } from '@/testkit/http/otherComputerSignIn';
import '../../../ui/sources/dev/vitestSetup';
import { buildApprovalExecutionOriginV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { ApprovalExecutionOriginV1Schema, ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { settleApprovalRequestReplayInputs } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { projectDeploymentChildRoutingV1 } from '@happier-dev/protocol/deployments/deploymentChildRoutingV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { retainVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { isExternalActionInvocationTransportFrameV2, prepareRecipientSealedExternalActionTransportV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { DaemonProviderConnectionsDescribeResponseV1Schema, DaemonProviderConnectionViewV1Schema } from '@happier-dev/protocol/rpc/providers';
import { projectProviderDescribeV1 } from '@happier-dev/protocol/providers/connections/describeProjectionV1';
import { PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1 } from '@happier-dev/protocol/providers/providerActionIdsV1';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
  ProviderConnectionsCatalogV1Schema, ProviderConnectionsRowMutationV1Schema, openProviderConnectionsContentV1, sealProviderConnectionsContentV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import fastify from 'fastify';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { readBundledPluginAvailabilityHttpFixture } from '@/plugins/testkit/bundledPluginAvailabilityHttpFixture';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { createCommittedContributedActionInvoker } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { createPlatformFailureEnrollmentForHost } from '@/deployments/platformFailureEnrollment';
import { AccountSelfProfileV1Schema } from '@happier-dev/protocol/account/profile';
import { AUTHORING_MEMORY_ROUTE_V1 } from '@happier-dev/protocol/account/authoringMemory';
import { sealLegacySavedSecretResourceRecipientEnvelopeFixtureV1 } from '@happier-dev/protocol/testing/savedSecretResourceRecipientEnvelopeFixture';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { ACP_CATALOG_ROWS_ROUTE_V1, sealAcpCatalogContentV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogSchemasV1';
import { PROFILE_ROWS_ROUTE_V1, ProfileRecordV1Schema, ProfileRowsListResponseV1Schema, sealProfileRecordContentV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceDiscoverInputV1Schema,
  type TeamCredentialResourceDiscoveryPageV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { createPersonalSessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { selectWorkflowStepProviderV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import type { SessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { PROFILE_TRANSFER_ROUTE_V1, ProfileTransferRowReadResponseV1Schema, sealProfileTransferContentV1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { openMachineSessionSecretGrantV1, SessionSecretGrantRequestV1Schema } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { AccountProfileSchema, AutomationDefinitionCreateRequestSchema, AutomationDefinitionDetailSchema, AutomationDefinitionListResponseSchema, AutomationDefinitionReconcileRequestSchema,
  FeaturesResponseSchema, openAutomationTriggerDefinitionStoredEnvelopeV1, sealAutomationTriggerDefinitionStoredEnvelopeV1,
  SavedSecretResourceMaterialsResponseV1Schema, sealSavedSecretResourceStoredContentV1,
  type AutomationDefinitionDetail, type ActionExecutorContext } from '@happier-dev/protocol';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { projectSessionSpawnNewRefusalFailureV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import type { SessionTeamCredentialBindingIntentListV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/storage/artifactStoredContent';
import { REVIEW_ARTIFACT_KIND_V1, ReviewArtifactBodyV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { EXECUTION_RUN_START_ACTION_ID_V1, REVIEW_NEW_ROUND_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { encryptWithDataKey } from '@/api/encryption';
import { DEPLOYMENT_RECEIPT_EVENT_REFS_V1 } from '@happier-dev/plugin-sdk/events';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { createAccountEncryptionCurrentnessFixture, createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { readSessionExplicitStopV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { SessionMetadataTuplePatchV1Schema, SessionMetadataTuplePatchSuccessV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { registerAccountArtifactRoutes, registerAccountHomeHttp, registerPlainArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { admitRequesterAccountActionContext, prepareInstalledRequesterAccountActionContext, prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { requesterAccountEncryptionMode } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createDaemonApprovalExecutionAuthorizationPreparer } from '@/daemon/externalActions/approvalExecutionAuthorization';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { logger } from '@/ui/logger';
import { fetchServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { createRequesterBoundDeploymentActionDeps } from '@/daemon/externalActions/deploymentActionDeps';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { randomBytes } from 'node:crypto';
import { Server as SocketIoServer } from 'socket.io';
import { createServer, type Server } from 'node:http';
import { text } from 'node:stream/consumers';
import { ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { mkdir, writeFile } from 'node:fs/promises';
import * as fsPromises from 'node:fs/promises';
import { Buffer } from 'node:buffer';
import { join } from 'node:path';
import { beforeEach, afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealMachineInstallationKeySelfBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { signOwnInstallationBinding } from '@/daemon/machineIdentity/pairedInstallationBinding';
import { openExternalActionRequestV2, prepareExternalActionResponseV2, projectExternalActionEncryptionBindingV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  decodeExternalActionHttpBodyV1,
  EXTERNAL_ACTION_HTTP_BODY_HEADER_V1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { deriveWorkspaceSyncRelationshipId, projectWorkspaceSyncAdmissionInputV1 } from '@happier-dev/protocol/workspaces/workspaceSyncAdmissionV1';
import { EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1, ExternalActionExecutionAuthorizationV1Schema, createDeploymentCandidatePublicationV1, ExternalActionExecutionAuthorizationVerifyRequestV1Schema, bindExternalActionExecutionAuthorizationHttpPathV1, bindExternalActionExecutionAuthorizationVerifyHttpPathV1, ExternalActionExecutionAuthorizationRequestV1Schema, projectExternalActionDeploymentPreparationEnvelopeAdmissionV1, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { ActionIdSchema, DeploymentPrepareInputV1Schema, ExternalActionRequestEnvelopeSchema, type ActionExecuteResult, type ActionId } from '@happier-dev/protocol';
import { createPairedTerminalSessionStartFailure } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import { ExternalActionRequesterInvocationV1Schema, type InstallationXWingOpenerV1, openExternalActionInvocationTransportKeyV1, openExternalActionRequesterAccountContextV1, openManagedControllerActionCodecV1, openManagedCreationActionCodecV1, sealExternalActionRequesterAccountContextV1,
  type ExternalActionRequesterInvocationV1, type RestrictedSessionBirthV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams/credentials/providerModelSelectionV1';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { requesterMachineNoticeEnglish, requesterMachineNoticeKey } from '@happier-dev/protocol/machines/managed/requesterMachineNotice';
import { projectExternalActionHttpError, projectExternalActionApprovalDecisionEnvelopeAdmissionV1, projectExternalActionContributedActionEnvelopeV1, projectExternalActionManagedAdmissionV1, projectExternalActionTeamQuotaEnvelopeResourceIdV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { createExternalActionSourceMachineRpcExecution, dispatchManagedSessionStart, dispatchOriginalAccountAction, prepareExternalActionRequesterAccountAuthorizationResult, readExternalActionRequesterInvocation, readReviewedDeploymentChildRoot, requiresOriginalAccountMachineActionProof } from './externalActionExecutionAuthorization';
import { resolvePluginActionCaller } from '@/plugins/runtime/invocation/services/actionCaller';
import { PluginMachineMaterializationRefV1Schema } from '@happier-dev/protocol/plugins/availability/materializationRefV1';
import { encodeRequesterCredentials, updateSettings, readStoredCredentialsForServerId, writeStoredCredentialsForServerId, type StoredCredentials } from '@/persistence';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { createLocalServiceActionConfirmationNonceV1, LocalServiceActionRequestV1Schema,
  LocalServiceActionResultV1Schema } from '@happier-dev/protocol/local/services/actions/v1';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, ActionAutomationIndexV1Schema } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { AccountSettingsV2HistoryListResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { handleActionsCommand } from '@/cli/commands/actions';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { captureConsoleJsonOutput, captureConsoleText } from '@/testkit/logger/captureOutput';
import { listCompiledActionCliCommands } from '@/cli/actions/compiledCommands';
import { runCompiledActionCliCommand } from '@/cli/actions/executeCommand';
import { cmdSessionCreate } from '@/cli/commands/session/create';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { configuration } from '@/configuration';
import { withTempDir } from '@/testkit/fs/tempDir';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { ManagedWakeTargetV1Schema } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import { ManagedMachineActionInputSchemasV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { PROJECT_ACTION_INPUT_SCHEMAS_V1 } from '@happier-dev/protocol/actions/projectActionFamily';
import { resolveEffectiveCredentialAuthority } from '@happier-dev/protocol/actions/invocationAuthority';
import { narrowCredentialAuthority } from '@happier-dev/protocol/actions/invocationAuthority';
import { AccountSecurityGetResponseV1Schema } from '@happier-dev/protocol/auth/accountSecurity';
import { AgentsModelsListInputSchema } from '@happier-dev/protocol/actions/specs/agentCatalog';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import axios from 'axios';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { getActionSpec, PUBLIC_ACTION_OUTPUT_SCHEMAS } from '@happier-dev/protocol/actions/actionSpecs';
import { projectExternalActionRequesterHttpAuthorization, resolveExternalActionServerRequestHeaders } from './externalActionExecutionAuthorization';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createDaemonDeploymentActionDeps } from '@/deployments/createDaemonDeploymentActionDeps';
import { createOwnServerDeploymentRuntimeForHost } from '@/deployments/targets/ownServer/ownServerDeploymentHostRuntime';
import { enableAppMachineTelemetryRole } from '@/deployments/targets/ownServer/appEnrollment';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1 } from '@happier-dev/protocol/machines/roles/machineRolesV1';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { computeActionInputApprovalDigestV1, computeActionReviewDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { MachineRolesSetInputV1Schema } from '@happier-dev/protocol/actions/specs/machineRoles';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { SIMULATOR_ACTION_ROUTE_UNAVAILABLE_RESULT_V1 } from '@happier-dev/protocol/devices/simulator/runtimeActionClient';

import { isDeepStrictEqual } from 'node:util';
import { executeExternalAction } from '@/daemon/externalActions/executeExternalAction';
import { verifyExternalActionExecutionAuthorizationCurrent } from './externalActionExecutionAuthorization';
import { createManagedRunLaunchFixture } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { createProviderAccountOperationScope, createRuntimeProviderModelManagementServices } from '@/providers/modelManagement/runtimeServices';
import { resolveProviderContributionRegistryView } from '@/providers/registry/contributions';
import { splitProviderSettingsV1 } from '@happier-dev/protocol';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { ProviderErrorV1Schema } from '@happier-dev/protocol/providers/errors';
import { enrollPresetRecipient } from '../../../../packages/protocol/src/machines/managed/managedMachinePresetContentV1.testkit';
import { serveSessionActionHome } from '../../../ui/sources/dev/testkit/harness/sessionActionHome';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createLegacyAccountEncryptionCurrentnessFixture } from '../../../ui/sources/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createMachineReadBatchResponseFixture } from '../../../ui/sources/dev/testkit/fixtures/machineFixtures';
import { createDefaultActionExecutor } from '../../../ui/sources/sync/ops/actions/defaultActionExecutor';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

// Terminal reads and controlling-TTY availability are genuine user/OS boundaries;
// the consent owner and its default-no answer parsing stay real.
const terminal = vi.hoisted(() => ({ interactive: true, answer: 'no', prompts: [] as string[], onPrompt: null as (() => void) | null }));
vi.mock('@/terminal/prompts/promptInput', async importOriginal => ({
  ...await importOriginal<typeof import('@/terminal/prompts/promptInput')>(),
  isInteractiveTerminal: () => terminal.interactive,
  promptInput: async (message: string) => { terminal.prompts.push(message); terminal.onPrompt?.(); return terminal.answer; },
}));

const servers: Server[] = [];
const controlApps: ReturnType<typeof createDaemonControlApp>[] = [];
const homeIdentityId = 'srv_requester_home';
/** What Bob's work takes to Alice's Machine: the sign-in the Home makes for it. */
const tokenOnAliceMachine = createOtherComputerSignInToken('bob', 'alice-machine');
/** The start's own final result as the receiving Machine's runner records it on the person's operation. */
const joinedStart = { type: 'success', disposition: 'created', sessionId: 'created-session',
  executionTarget: { serverId: homeIdentityId, machineId: 'alice-machine' }, organizationPlacement: { sectionId: null, tagIds: [] },
  initialInput: { status: 'notRequested' } } as const;
const refusedStart = { type: 'error', code: 'spawn_failed', retryable: false } as const;
// Using a Machine another person holds is ordinary use (owner ruling
// 2026-11-23): the sign-in is sealed to it with no prompt, on every surface.
it.each([
  { mode: 'interactive', interactive: true, structured: [] as string[] },
  { mode: 'json', interactive: true, structured: ['--json'] },
  { mode: 'noninteractive', interactive: false, structured: [] as string[] },
])('creates a Session on another person\'s Machine with no sign-in prompt ($mode)', async scenario => {
  const events: string[] = [];
  const target = await home('plain', events, { originalOwnAction: 'session.spawn_new', ownExecution: {
    ok: true, result: { type: 'success', sessionId: 'member-session', disposition: 'created',
      executionTarget: { serverId: 'home', machineId: 'alice-machine' },
      organizationPlacement: { sectionId: null, tagIds: [] }, initialInput: { status: 'notRequested' } },
  } });
  terminal.interactive = scenario.interactive;
  // A prompt that did appear would read the default-no answer and decline.
  terminal.answer = 'no';
  await withConfiguredDaemonTestHome({ prefix: 'session-create-disclosure-',
    env: { HAPPIER_SERVER_URL: target.url, HAPPIER_WEBAPP_URL: target.url } }, async () => {
    const output = captureConsoleText();
    try {
      const invocation = cmdSessionCreate(['create', '--machine-id', 'alice-machine', '--path', '/tmp',
        '--agent', 'codex', '--model', 'gpt-6-luna', '--spawn-attempt-id', 'request-1',
        '--title', 'Shared Computer Session', '--prompt', 'Reply with a greeting.', ...scenario.structured], {
        readCredentialsFn: async () => ({ token: token(), encryption: null, credentialProvenance: 'stored_session' }),
      });
      await invocation;
      expect(output.text()).toContain('member-session');
      const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
      expect(openExternalActionRequesterAccountContextV1({ authorization: received.executionAuthorization,
        purpose: { kind: 'external_action' }, machineId: 'alice-machine', installationId: 'alice-installation',
        serverIdentityId: homeIdentityId, installationXWing: installationXWingFixture(target.privateKey) }))
        .toMatchObject({ token: tokenOnAliceMachine });
      expect(terminal.prompts).toHaveLength(0);
    } finally { output.restore(); }
  });
});
it('resolves a Can-use member’s saved launch profile before routing Session creation to the owner', async () => {
  const profileId = 'member-codex-profile';
  const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
  const requesterProfileReads: boolean[] = [];
  const actionPaths: string[] = [];
  const target = await home('plain', [], {
    originalOwnAction: 'session.spawn_new',
    onRequestPath: path => {
      if (path?.startsWith(EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1)) actionPaths.push(path);
    },
    launchProfile: { service, profileId, onRead: authorization => requesterProfileReads.push(authorization === `Bearer ${token()}`) },
    ownExecution: { ok: true, result: { type: 'success', sessionId: 'member-session', disposition: 'created',
      executionTarget: { serverId: homeIdentityId, machineId: 'alice-machine' },
      organizationPlacement: { sectionId: null, tagIds: [] }, initialInput: { status: 'notRequested' } } },
  });
  terminal.interactive = true;
  terminal.answer = 'y';
  await withConfiguredDaemonTestHome({ prefix: 'session-create-member-profile-',
    env: { HAPPIER_SERVER_URL: target.url, HAPPIER_WEBAPP_URL: target.url } }, async () => {
    const output = captureConsoleText();
    try {
      await cmdSessionCreate(['create', '--machine-id', 'alice-machine', '--path', '/tmp', '--agent', 'codex',
        '--auth', `cs:profile:${profileId}`, '--spawn-attempt-id', 'request-1'], {
        readCredentialsFn: async () => ({ token: token(), encryption: null, credentialProvenance: 'stored_session' }),
      });
      expect(output.text()).toContain('member-session');
      expect(requesterProfileReads).toContain(true);
      expect(actionPaths).toEqual([
        bindExternalActionExecutionAuthorizationHttpPathV1('session.spawn_new'),
        `${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}session.spawn_new`,
      ]);
      const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
      expect(envelope).toMatchObject({ v: 1, input: { connectedServices: { v: 2, bindingsByServiceId: {
        [`${service.pluginId}/${service.localId}`]: { source: 'connected', selection: 'profile', profileId },
      } } } });
      expect(executionAuthorization?.binding).toMatchObject({ accountId: 'bob', custodianAccountId: 'alice' });
    } finally { output.restore(); }
  });
});
it('retains Home preset refusal through the friendly managed acquire command without a Session', async () => {
  const presetReads: unknown[] = [];
  // Only Home HTTP is substituted; CLI parsing, requester projection and preset routing stay real.
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/v1/machines/presets/get') {
      presetReads.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      response.end(JSON.stringify({ kind: 'refused', code: 'preset_not_found' }));
    } else {
      response.statusCode = 404;
      response.end(JSON.stringify({ error: 'not_found' }));
    }
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected an HTTP fixture address');
  const credentials: StoredCredentials = { token: token(), credentialProvenance: 'stored_session',
    encryption: { type: 'legacy', secret: new Uint8Array(32).fill(23) } };
  const command = listCompiledActionCliCommands().find(row => row.actionId === 'machines.managed.acquire');
  if (!command) throw new Error('Expected the managed acquire CLI command');
  const selection = { kind: 'preset', homeId: homeIdentityId, id: 'delegated-preset', revision: 1 };
  const output = captureConsoleJsonOutput();
  try {
    await runCompiledActionCliCommand({ command,
      argv: [...command.path, '--selection-json', JSON.stringify(selection), '--json'],
      deps: { readCredentialsFn: async () => credentials,
        getServerProfileFn: async () => { throw new Error('No implicit saved Home in this fixture'); },
        createExecutorFn: params => createCliActionExecutorFromCredentials({ ...params,
          serverId: 'home', serverApiUrl: `http://127.0.0.1:${address.port}`, serverIdentityId: homeIdentityId,
          actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) },
        }),
      },
    });
    expect(output.json()).toMatchObject({ ok: false, error: { code: 'preset_not_found' } });
    expect(presetReads).toEqual([{ homeId: homeIdentityId, id: 'delegated-preset' }]);
  } finally { output.restore(); }
// The first command in this file loads the whole Action runtime (about 40 s on a busy host).
}, 120_000);
// Model discovery requires requester custody and exercises transport custody; settings.list
// is Account-local declaration discovery and does not originate a Machine call.
const ownMachineInput = AgentsModelsListInputSchema.parse({ agentId: 'codex', machineId: 'alice-machine' });
const ownMachineResult = PUBLIC_ACTION_OUTPUT_SCHEMAS['agents.models.list'].parse({ items: [] });
it.each(['plain', 'e2ee'] as const)(
  'keeps friendly CLI service reads credential-free on shared guests (%s)', async mode => {
    // Generic Machine RPC is the network boundary that loses requester custody.
    const genericRpc = vi.spyOn(machineRpc, 'callExactMachineRpc').mockRejectedValue(
      Object.assign(new Error('requester_credentials_unavailable'), { code: 'requester_credentials_unavailable' }));
    try {
      const events: string[] = [];
      const result = { kind: 'snapshot', services: [] };
      const target = await home(mode, events, { originalOwnAction: 'machines.services.list',
        authenticationKind: 'terminal', machineRole: 'manage',
        custodianAccountId: 'alice', ownExecution: { ok: true, result } });
      const credentials: StoredCredentials = { token: token('terminal'), credentialProvenance: 'stored_session',
        encryption: mode === 'plain' ? null : { type: 'legacy', secret: new Uint8Array(32).fill(23) } };
      const executor = createCliActionExecutorFromCredentials({ credentials,
        serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId,
        actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) } });
      const execution = await executor.execute('machines.services.list', { serverId: 'home', machineId: 'alice-machine' },
        { surface: 'cli', authority: 'account_automation', actionRequestId: 'request-1' });
      expect(execution).toEqual({ ok: true, result });
      const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
      expect(received.envelope.v).toBe(mode === 'e2ee' ? 2 : 1);
      const requester = openExternalActionRequesterAccountContextV1({ authorization: received.executionAuthorization,
        purpose: { kind: 'external_action' }, machineId: 'alice-machine', installationId: 'alice-installation',
        serverIdentityId: homeIdentityId, installationXWing: installationXWingFixture(target.privateKey), includeInvocation: true });
      expect(requester).toBeNull();
      const codec = openManagedControllerActionCodecV1({ authorization: received.executionAuthorization,
        machineId: 'alice-machine', installationId: 'alice-installation', serverIdentityId: homeIdentityId,
        installationXWing: installationXWingFixture(target.privateKey), includeInvocation: true });
      expect(codec).toMatchObject({ invocation: { surface: 'cli' } });
      expect(codec).not.toHaveProperty('credentials');
      if (received.envelope.v === 2 && codec) {
        expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
          envelope: received.envelope, binding: { serverIdentityId: homeIdentityId, accountId: 'bob',
            authentication: { kind: 'terminal', tokenEpoch: 7 }, actionId: 'machines.services.list', requestId: 'request-1',
            target: { kind: 'machine', machineId: 'alice-machine' } }, material: codec.material })?.input)
          .toEqual({ serverId: homeIdentityId, machineId: 'alice-machine' });
      }
      expect(received.executionAuthorization?.binding).toMatchObject({ accountId: 'bob', custodianAccountId: 'alice' });
      expect(events).toEqual(['home-authorized', 'dispatch']);
    } finally {
      genericRpc.mockRestore();
    }
  });
it.each(['plain', 'e2ee'] as const)('dispatches an initial terminal read with an explicitly absent control cursor (%s)', async mode => {
  const actionId = 'machines.terminal.read';
  const requestId = 'request-1';
  const machineId = 'alice-machine';
  const machineTarget = { kind: 'machine' as const, machineId };
  const expectedInput = { serverId: homeIdentityId, machineId, terminalId: 'terminal',
    byteOffset: 0, holdForOutput: true };
  const execution = { ok: true as const, result: { ok: true, terminalId: 'terminal',
    frames: [], nextByteOffset: 0, availableByteOffset: 0, droppedBeforeByteOffset: 0,
    nextControlCursor: 0, holdForOutput: true, done: false } };
  const secret = new Uint8Array(32).fill(23);
  const target = await home(mode, [], { custodianAccountId: 'bob', originalOwnAction: actionId,
    machineRole: 'manage', authenticationKind: 'terminal', ownExecution: execution });

  await expect(dispatchOriginalAccountAction({ actionId, input: { ...expectedInput, controlCursor: undefined },
    requestId, target: machineTarget, credentials: { token: token('terminal'), credentialProvenance: 'stored_session',
      encryption: mode === 'plain' ? null : { type: 'legacy', secret } },
    serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId })).resolves.toEqual(execution);
  const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
  expect(envelope.v).toBe(mode === 'plain' ? 1 : 2);
  const deliveredInput = envelope.v === 1 ? envelope.input : openExternalActionRequestV2({
    projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope,
    binding: { serverIdentityId: homeIdentityId, accountId: 'bob', authentication: { kind: 'terminal', tokenEpoch: 7 },
      actionId, requestId, target: machineTarget },
    material: { type: 'dataKey', machineKey: deriveAccountMachineKeyFromRecoverySecret(secret) },
  })?.input;
  expect(deliveredInput).toEqual(expectedInput);
});

it('seals requester credentials for shared service logs with no consent step', async () => {
    const surface = 'cli';
    const events: string[] = [];
    const target = await home('plain', events, { originalOwnAction: 'machines.services.logs.read',
      authenticationKind: 'account', ownExecution: { ok: true, result: { kind: 'page',
        page: { sourceRevision: 'generation', text: 'fixture log', nextCursor: null, truncated: false } } } });
    const credentials: StoredCredentials = { token: token(), encryption: null, credentialProvenance: 'stored_session' };
    const execution = await dispatchOriginalAccountAction({ actionId: 'machines.services.logs.read',
      input: { serverId: 'home', machineId: 'alice-machine', serviceId: 'service' },
      requestId: 'request-1', target: { kind: 'machine', machineId: 'alice-machine' }, credentials,
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user',
      invocation: { caller: { kind: 'host' }, surface, authority: 'present_user' } });
    expect(execution, JSON.stringify(execution)).toMatchObject({ ok: true });
    const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    expect(openExternalActionRequesterAccountContextV1({ authorization: received.executionAuthorization,
      purpose: { kind: 'external_action' }, machineId: 'alice-machine', installationId: 'alice-installation',
      serverIdentityId: homeIdentityId, installationXWing: installationXWingFixture(target.privateKey), includeInvocation: true }))
      .toMatchObject({ credentials: { token: tokenOnAliceMachine }, invocation: { surface } });
    expect(events).toContain('dispatch');
  });
/** The signed installation Home returns for the fixture Machine, bound to the person who installed it. */
async function createSignedFixtureInstallation(custodianAccountId: 'alice' | 'bob' = 'alice') {
  const signingSeed = custodianAccountId === 'bob' ? 23 : 72;
  const { randomBytes } = await import('node:crypto');
  const { signMachineInstallationBindingV1 } = await import('@happier-dev/protocol/machines/identity/machineInstallationBindingV1');
  const { createXWingDraft11Recipient, loadXWingDraft11 } = await import('@happier-dev/protocol/crypto/xWingDraft11');
  const { census: { signedXWingRecipient, recipientEd25519Pk } } = await enrollPresetRecipient(homeIdentityId, custodianAccountId, signingSeed, randomBytes);
  if (!signedXWingRecipient || !recipientEd25519Pk) throw new Error('Expected the enrolled custodian');
  const recipientXWingSeed = randomBytes(32);
  const recipient = await createXWingDraft11Recipient(recipientXWingSeed);
  const installationId = 'alice-installation';
  const { publicKey } = installationKeyPairFixture(new Uint8Array(32).fill(19));
  const installationMlDsa65PublicKey = encodeBase64(publicKey, 'base64url');
  const installationXWingPublicKey = encodeBase64(recipient.publicKey, 'base64url');
  const installationBinding = await signMachineInstallationBindingV1({ recoverySecret: new Uint8Array(32).fill(signingSeed),
    accountMlDsa65Pk: signedXWingRecipient.binding.mlDsa65Pk, randomBytes,
    payload: { v: 1, homeId: homeIdentityId, accountId: custodianAccountId, machineId: 'alice-machine', installationId,
      installationMlDsa65Pk: installationMlDsa65PublicKey, installationXWingPk: installationXWingPublicKey } });
  if (!installationBinding) throw new Error('Expected the direct installation binding');
  return { recipientXWingSeed, opener: { recipient, kem: await loadXWingDraft11() },
    installation: { installationId, installationMlDsa65PublicKey, installationXWingPublicKey, installationBinding,
      custodianRecipient: { recipientEd25519Pk, signedXWingRecipient } } };
}

it.each([
  { accessClass: 'restricted', signer: 'custodian' },
  { accessClass: 'restricted', signer: 'custodian', runDiscussion: true },
  { accessClass: 'restricted', signer: 'custodian', sharedPool: true },
  { accessClass: 'restricted', signer: 'custodian', explicitTeamModel: true },
  { accessClass: 'restricted', signer: 'custodian', teamModelReplay: 'present preset' },
  { accessClass: 'restricted', signer: 'custodian', teamModelReplay: 'lost reply' },
  { accessClass: 'restricted', signer: 'custodian', teamModelReplay: 'deleted preset' },
  { accessClass: 'restricted', signer: 'custodian', teamModelReplay: 'deleted preset with a secret' },
  { accessClass: 'restricted', signer: 'custodian', explicitTeamModel: true, plain: true },
  { accessClass: 'restricted', signer: 'custodian', explicitTeamModel: true, direct: 'opened' },
  { accessClass: 'restricted', signer: 'custodian', explicitTeamModel: true, direct: 'opened', plain: true },
  { accessClass: 'restricted', signer: 'custodian', explicitTeamModel: true, direct: 'withdrawn' },
  { accessClass: 'restricted', signer: 'custodian', explicitTeamModel: true, direct: 'withdrawn', plain: true },
  { accessClass: 'restricted', signer: 'custodian', sharedPool: true, plain: true },
  { accessClass: 'restricted', signer: 'custodian', explicitTeamModel: true, sharedPool: true },
  { accessClass: 'restricted', signer: 'unrelated Account' },
  { accessClass: 'full', signer: 'custodian', ownKey: true, command: 'confirmed' },
  { accessClass: 'full', signer: 'custodian', sharedPool: true },
  { accessClass: 'full', signer: 'custodian', sharedPool: true, command: 'confirmed' },
  { accessClass: 'full', signer: 'custodian', sharedPool: true, predecessorWrites: true, command: 'upgrade needed' },
  { accessClass: 'full', signer: 'custodian', sharedPool: true, predecessorWrites: true, command: 'confirmed' },
  { accessClass: 'full', signer: 'custodian', command: 'missing sign-in' },
  { accessClass: 'full', signer: 'unrelated Account' },
  { accessClass: 'full', signer: 'custodian', wrongRun: true },
  { accessClass: 'full', signer: 'custodian', namedSession: true },
] as const)('checks the signed scope before sealing a pressed Workflow ($accessClass, $signer, wrong Run: $wrongRun, named Session: $namedSession, shared Pool: $sharedPool, predecessor writes: $predecessorWrites, CLI: $command, own key: $ownKey, Team model: $explicitTeamModel, direct: $direct, Team replay: $teamModelReplay, plain: $plain, Discussion: $runDiscussion)', async row => {
  const { accessClass, signer } = row;
  const { randomBytes } = await import('node:crypto');
  const { deriveAccountMlDsa65PublicKey } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
  const { deriveAccountSigningSeedV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
  const { signMachineInstallationBindingV1 } = await import('@happier-dev/protocol/machines/identity/machineInstallationBindingV1');
  const actionId = WORKFLOW_RUN_START_ACTION_ID_V1;
  const secret = new Uint8Array(32).fill(23);
  const plain = 'plain' in row;
  const credentials: StoredCredentials = { token: token(), credentialProvenance: 'stored_session', encryption: plain ? null : { type: 'legacy', secret } };
  const receiver = await createSignedFixtureInstallation();
  let installationBinding = receiver.installation.installationBinding;
  if (signer === 'unrelated Account') {
    const { accountSignature: _accountSignature, ...payload } = installationBinding;
    const recoverySecret = randomBytes(32);
    const signed = await signMachineInstallationBindingV1({
      payload, recoverySecret, randomBytes,
      accountMlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret)), 'base64url'),
    });
    if (!signed) throw new Error('Expected the signed installation fixture');
    installationBinding = signed;
  }
  const events: string[] = [];
  const paths: string[] = [];
  const sharedPool = 'sharedPool' in row;
  const lendsPool = sharedPool && accessClass === 'full';
  const accountScopedWriteV2At = 'predecessorWrites' in row ? null : 1;
  const runDiscussion = 'runDiscussion' in row;
  const discussionId = '7a7b8f43-55c8-4a7b-9f0c-6d2f7e1f4b10';
  const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
  const groupId = 'pressed-workflow-pool';
  const poolName = 'Workflow coding';
  const explicitTeamModel = 'explicitTeamModel' in row;
  const runId = '3dd1f1f0-6d5a-4f0c-9d62-0f3f7a1c2b3d';
  const lostReply = 'teamModelReplay' in row && row.teamModelReplay === 'lost reply';
  const replayReads: string[] = [];
  const replay = 'teamModelReplay' in row ? await (async () => {
    const { createPressedTeamWorkflowReplayFixture } = await import('../../../ui/sources/dev/testkit/fixtures/workflowRunFixtures');
    return createPressedTeamWorkflowReplayFixture({ accountId: 'bob', machineId: 'alice-machine',
      serverIdentityId: homeIdentityId, installationId: receiver.installation.installationId,
      presetSecret: row.teamModelReplay === 'deleted preset with a secret',
      ...(lostReply ? { acceptedRunId: runId } : {}),
      contentRoot: deriveAccountContentRootV2(secret), randomBytes,
      contentKeyFingerprint: createLegacyAccountEncryptionCurrentnessFixture({ secret }).contentKeyFingerprint! });
  })() : undefined;
  const teamModel = { kind: 'team_credential_provider_model', teamId: 'workflow-team', resourceId: 'workflow-credential',
    agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'workflow-model', deliveryMode: 'brokered' } as const;
  const directModel = { ...teamModel, expectedResourceRevision: 7, deliveryMode: 'direct' } as const;
  const lent = 'direct' in row ? await lentRunModelFixture(secret, directModel, row.direct === 'withdrawn',
    { requestId: runId, recipientMode: plain ? 'plain' : 'e2ee' }) : undefined;
  const { kind: _teamModelKind, ...teamModelRef } = teamModel;
  const poolModel = plain || lendsPool ? sharedPoolModel : teamModel;
  const presentPreset = 'teamModelReplay' in row && row.teamModelReplay === 'present preset';
  const command = 'command' in row ? row.command : undefined;
  const accountEnrolled = accountScopedWriteV2At === null && command === 'confirmed';
  const ownKey = 'ownKey' in row ? 'workflow-fixture-key' : undefined;
  const ownService = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
  const ownAccount = { service: ownService, accountId: 'workflow-own-account' };
  const ownSignIn = { v: 2 as const, bindingsByServiceId: { 'happier.agent.claude/anthropic': {
    source: 'connected' as const, selection: 'profile' as const, profileId: ownAccount.accountId,
  } } };
  const { sealQualifiedConnectedAccountContentEnvelope } = await import('@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope');
  let receive: NonNullable<Parameters<typeof home>[2]>['deliverInstallationAction'];
  const target = await home(plain ? 'plain' : 'e2ee', events, { originalOwnAction: actionId, machineAccessClass: accessClass,
    sessionsWithoutSignIn: true, publishedMachineContent: true, ...(lent ? { lentRunModel: lent.answer } : {}),
    workflowInstallation: { ...receiver.installation, installationBinding, accessClass },
    ...(command ? { deliverInstallationAction: request => {
      if (!receive) throw new Error('Workflow receiver has not started');
      return receive(request);
    }, accountEnrolled } : {}),
    ...(ownKey ? { restrictedProfile: {
      installationXWingPublicKey: receiver.installation.installationXWingPublicKey,
      observeGrants: async () => { throw new Error('The pressed Workflow should not send any sign-in grants'); },
      read(url: URL) {
        if (url.pathname !== '/v4/connect/qualified/credential') return undefined;
        expect(JSON.parse(url.searchParams.get('ref') ?? 'null')).toEqual(ownAccount);
        return { ref: ownAccount, authenticationModeId: 'api-key', revisionSemantics: 'revisioned',
          credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null,
          metadata: { kind: 'token', scopes: [] },
          content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'e2ee', randomBytes,
            material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) },
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At }),
            payload: { v: 1, values: { token: ownKey } } }) };
      },
    } } : {}),
    ...(command === 'missing sign-in' ? { refusedOtherComputerSignIn: 'requester_account_material_unavailable' } : {}),
    ...(sharedPool ? {
      ...(plain || lendsPool ? { teamPoolDiscovery: (value: unknown) => readSharedPoolDiscoveryFixture(value, service, false) } : {}),
      restrictedProfile: {
        installationXWingPublicKey: receiver.installation.installationXWingPublicKey,
        observeGrants: async () => { throw new Error('The pressed Workflow should not send any sign-in grants'); },
        read: url => url.pathname === '/v4/connect/qualified/group' ? { group: {
          v: 1, ref: { service, groupId }, incarnation: 'pressed-workflow-incarnation', displayName: poolName,
          policy: { v: 2 }, activeConnectedAccountId: null, activeTeamCredentialMemberKey: 'shared',
          generation: 1, runtimeStateRevision: 1, state: { v: 1 }, createdAt: 1, updatedAt: 1,
          members: [{ v: 1, memberKey: 'shared', teamCredential: {
            teamId: poolModel.teamId, resourceId: poolModel.resourceId,
          },
            state: { v: 1 }, priority: 1, enabled: true, createdAt: 1, updatedAt: 1 }],
        } } : undefined,
      },
    } : {}),
    wrongWorkflowRunId: 'wrongRun' in row,
    ...(lostReply && replay ? { readWorkflowReplay(runId: string) {
      replayReads.push(runId);
      return runId === replay.body.run.id ? replay.body : undefined;
    } } : {}),
    ...(replay ? { workflowReplay: replay.body, restrictedProfile: {
      installationXWingPublicKey: receiver.installation.installationXWingPublicKey,
      observeGrants: async () => { throw new Error('The pressed Workflow should not send any sign-in grants'); },
      read(url: URL) {
        if (url.pathname === `${AUTHORING_MEMORY_ROUTE_V1}/lastUsedProfile`) return { status: 'absent' };
        if (url.pathname === `${PROFILE_ROWS_ROUTE_V1}/reference-guard`) return { status: 'ready', revision: 1 };
        if (url.pathname === '/v1/artifacts') return artifactListResponse(url.toString(), []);
        if (url.pathname === PROFILE_TRANSFER_ROUTE_V1) return replay.transferControl;
        if (url.pathname === PROFILE_ROWS_ROUTE_V1) return { status: 'listed',
          rows: presentPreset ? [replay.profileRow] : [{ id: replay.preset.id, revision: 2, content: null }],
          nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 1, transferControl: replay.transferControl };
        return undefined;
      },
    } } : {}),
    ...(plain ? { scopedInstallation: { installation: { ...receiver.installation, accessClass }, opener: receiver.opener } } : {
      switchedRequesterFingerprint: createLegacyAccountEncryptionCurrentnessFixture({ secret }).contentKeyFingerprint,
      requesterAccountScopedWriteV2At: accountScopedWriteV2At,
      requesterSettingsCiphertext: sealAccountScopedBlobCiphertext({ kind: 'account_settings', randomBytes, payload: {},
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At }),
        material: { type: 'legacy', secret, contentRoot: deriveAccountContentRootV2(secret) } }),
      sealCurrentness: await createAccountSealCurrentnessFixture(credentials, homeIdentityId),
    }),
    onRequestPath: path => { if (path) paths.push(path); },
  });
  const targetMachine = { kind: 'machine', machineId: 'alice-machine' } as const;
  const step = { kind: 'step', document: { text: 'Read the project', references: [], attachments: [] },
    input: [], result: { kind: 'text' } };
  const execution = { conversation: { kind: 'fresh' },
    agentTarget: { kind: 'agent', identity: { pluginId: service.pluginId, localId: 'codex' } } };
  const connectedServices = { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
    source: 'connected', selection: 'group', groupId,
  } } };
  const input = { runId, ...(runDiscussion ? { origin: { kind: 'discussion', discussion: { serverId: homeIdentityId, discussionId },
      addressingMessageId: 'question' }, testSelection: { kind: 'failed_in_run', runId: 'earlier-run' },
      inputs: { reviewRound: { reviewId: 'signed-review', roundOrdinal: 1 } } } : {}),
    ...('namedSession' in row ? { inputs: { sessionId: 'named-guest-session' } } : {}),
    source: replay ? { kind: 'inline', replay: { runId: replay.runId }, definition: replay.definition }
      : { kind: 'inline', definition: { version: 1, inputs: [], defaults: {}, blocks: [
      ...(explicitTeamModel ? [{ ...step, id: 'model', execution: { ...execution,
        modelSelection: { v: 2, ref: { source: 'team_resource', ...teamModelRef, expectedResourceRevision: 7,
          ...('direct' in row ? { deliveryMode: 'direct' } : {}) }, updatedAt: 0 },
      } }] : []),
      ...(sharedPool ? [{ ...step, id: 'pool', execution: { ...execution,
        connectedServices,
        ...(lendsPool ? { modelSelection: { v: 2, updatedAt: 1, ref: { source: 'native',
          agentTargetKey: sharedPoolModel.agentTargetKey, modelId: sharedPoolModel.modelId } } } : {}),
      } }] : []),
      ...(lendsPool && !command ? [{ ...step, id: 'continue', execution: { ...execution, connectedServices,
        conversation: { kind: 'from_step', producer: { blockId: 'pool', scope: { kind: 'current' } } },
      } }] : []),
      ...(!explicitTeamModel && !sharedPool ? [{ ...step, id: 'check', ...(ownKey ? { execution: {
        ...execution, agentTarget: { kind: 'agent', identity: { pluginId: ownService.pluginId, localId: 'claude' } },
        connectedServices: ownSignIn,
      } } : {}) }] : []),
    ] } } };
  if (command) {
    const { createWorkflowRunSummaryFixture } = await import('../../../ui/sources/dev/testkit/fixtures/workflowRunFixtures');
    const run = createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: 'bob', machineId: targetMachine.machineId });
    const unexpected = async (): Promise<never> => { throw new Error('Expected the requester’s Workflow executor'); };
    const installed: StoredCredentials = { token: token('account', 'alice'), encryption: null, credentialProvenance: 'stored_session' };
    const installationId = receiver.installation.installationId;
    const verifyExecutionAuthorization: NonNullable<Parameters<typeof executeExternalAction>[0]['verifyExecutionAuthorization']> = request =>
      verifyExternalActionExecutionAuthorizationCurrent({ ...request, serverHttpBaseUrl: target.url,
        installationId, privateKey: target.privateKey });
    vi.mocked(installationStore.readOrCreateInstallationXWingSeed).mockImplementation(async () => Uint8Array.from(receiver.recipientXWingSeed));
    const openedRuns: string[] = [];
    receive = request => executeExternalAction({ receivingCustody: testAccountActionCustody, actionId, envelope: request.envelope,
      executionAuthorization: request.executionAuthorization,
      principal: { accountId: 'bob', authority: 'present_user', authentication: { kind: 'account', tokenEpoch: 7 } },
      currentMachineId: targetMachine.machineId, currentAccountId: 'alice', currentServerId: 'home',
      currentServerHttpBaseUrl: target.url, currentInstallationId: installationId, receivingFullMachine: true,
      externalActionMachineRequestPrivateKey: target.privateKey, verifyExecutionAuthorization,
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: installed, serverApiUrl: target.url }),
      executor: { execute: unexpected },
      prepareRequesterAccountContext: request => prepareRequesterAccountActionContext({ ...request,
        purpose: request.purpose ?? { kind: 'external_action' }, machineId: targetMachine.machineId, installationId,
        installationPrivateKey: target.privateKey, ownCredentials: installed, serverId: 'home', serverIdentityId: homeIdentityId,
        serverHttpBaseUrl: target.url, isCurrent: () => verifyExecutionAuthorization({ authorization: request.authorization,
          effectActionId: request.authorization.binding.actionId, target: request.authorization.binding.target }),
        createExecutor: context => ({ execute: async () => {
          expect(context.authorization.binding).toMatchObject({ accountId: 'bob', custodianAccountId: 'alice' });
          expect(context.credentials.token).toBe(tokenOnAliceMachine);
          expect(context.credentials.encryption).toBeNull();
          const held = context.credentials.heldWorkflowRun;
          expect(held?.birth).toMatchObject({ runDataKey: expect.any(String) });
          if (lendsPool) expect(held?.birth.signIns?.pools?.[0]?.models[0]?.selection).toEqual(sharedPoolModel);
          if (!held) throw new Error('Expected the sealed Workflow Run');
          if (ownKey) {
            const { selectWorkflowStepSignInGrantsV1 } = await import('@happier-dev/protocol/workflows/workflowRunSignInsV1');
            const grant = selectWorkflowStepSignInGrantsV1(held.birth.signIns, ownSignIn);
            expect(grant).toMatchObject({ ok: true, selected: [{ credential: { ...ownAccount, kind: 'connectedService' } }] });
            if (!grant.ok) throw new Error('Expected the picked account grant');
            expect(await grant.selected[0]?.open()).toMatchObject({ payload: { values: { token: ownKey } } });
          }
          openedRuns.push(held.runId);
          return { ok: true, result: { run, admission: 'created' } };
        } }),
      }),
    });
    const output = captureConsoleJsonOutput();
    const previousExitCode = process.exitCode;
    terminal.interactive = false;
    try {
      await handleActionsCommand(['invoke', actionId, '--request-id', runId, '--machine-id', targetMachine.machineId,
        '--input-json', JSON.stringify(input), '--yes', '--json'], {
        readCredentialsFn: async () => credentials,
        createExecutorFn: params => createCliActionExecutorFromCredentials({ ...params,
          serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId,
          actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) },
          resolveServerFeaturesSnapshot: async () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
            features: { workflows: { enabled: true } }, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeIdentityId } },
          }) }),
        }),
      });
      const result = output.json();
      const seen = JSON.stringify({ result, events, paths });
      if (command === 'missing sign-in') {
        expect(result, seen).toMatchObject({ ok: false, error: {
          code: 'requester_account_material_unavailable',
          message: "This computer didn’t have your sign-in, so nothing started. A schedule says what it needs. Work you started yourself, start again.",
          failureCause: { phase: 'dispatch.other_computer_sign_in', httpStatus: 403, errorCode: 'requester_account_material_unavailable' },
        } });
      } else if (command === 'upgrade needed') {
        expect(result, seen).toMatchObject({ ok: false, error: { code: 'pq_account_foreign_machine',
          message: 'Finish upgrading your Account’s encryption before starting on another person’s Machine.',
          failureCause: { nativeErrorReason: 'account_upgrade_required' } } });
      } else {
        expect(result, seen).toMatchObject({ ok: true, data: { run: { id: runId }, admission: 'created' } });
        expect(openedRuns).toEqual([runId]);
        const delivery = JSON.stringify(target.readReceived());
        expect([credentials.token, tokenOnAliceMachine, encodeBase64(secret), encodeBase64(deriveAccountContentRootV2(secret)), ...(ownKey ? [ownKey] : [])]
          .some(material => delivery.includes(material))).toBe(false);
        return;
      }
      expect(openedRuns).toEqual([]);
      expect(events).not.toContain('dispatch');
      return;
    } finally {
      output.restore();
      process.exitCode = previousExitCode;
    }
  }
  const { projectWorkflowRequesterConfirmationInputV1 } = await import('@happier-dev/protocol/workflows/actionsV1');
  const confirmation = projectWorkflowRequesterConfirmationInputV1({ actionId, target: targetMachine, requestId: runId }, input);
  if (!confirmation) throw new Error('Expected the Workflow input confirmation');
  const result = await dispatchOriginalAccountAction({ actionId, requestId: runId, authority: 'present_user',
    target: targetMachine, credentials, serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId,
    invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user',
      presentUserConfirmation: { actionId, requestId: runId, accountId: 'bob', serverId: homeIdentityId,
        target: targetMachine, inputDigest: confirmation.inputDigest } },
    input,
  });

  const seen = JSON.stringify({ result, events, paths });
  if (lostReply) {
    expect(result, seen).toMatchObject({ ok: true, result: { admission: 'existing', run: { id: runId, ownerAccountId: 'bob' } } });
    expect(replayReads).toEqual([replay?.runId, runId]);
    expect(target.readReceived()).toBeUndefined();
    return;
  }
  if ('direct' in row && row.direct === 'withdrawn') {
    expect(result, seen).toMatchObject({ ok: false, errorCode: 'team_credential_access_removed', effectAttempted: false });
    expect(events).not.toContain('dispatch');
    expect(target.readReceived()).toBeUndefined();
    return;
  }
  if (sharedPool && !plain && !lendsPool) {
    expect(result, seen).toMatchObject({ ok: false, errorCode: 'hosted_worker_use_not_allowed',
      error: 'Choose your own computer with Full access to use this sign-in.', effectAttempted: false });
    expect(paths.some(path => path.startsWith('/v4/connect/qualified/group?'))).toBe(true);
    expect(paths).not.toContain(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1);
    expect(target.readReceived()).toBeUndefined();
    return;
  }
  if ('teamModelReplay' in row && row.teamModelReplay === 'deleted preset with a secret') {
    expect(result, seen).toMatchObject({ ok: false, errorCode: 'profile_launch_unavailable', effectAttempted: false,
      details: { profileId: 'team-preset' } });
    expect(events).not.toContain('dispatch');
    return;
  }
  if ('namedSession' in row) {
    expect(result, seen).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable', effectAttempted: false });
    expect(events).not.toContain('dispatch');
    return;
  }
  expect(events, seen).toContain('home-authorized');
  if (signer === 'unrelated Account' || 'wrongRun' in row) {
    expect(result, seen).toMatchObject(accessClass === 'full' && signer === 'unrelated Account'
      ? { ok: false, errorCode: 'target_unavailable', effectAttempted: false, failureCause: { errorCode: 'machine_key_changed' } }
      : { ok: false, errorCode: 'admission_unavailable', effectAttempted: false,
        failureCause: { phase: 'wrongRun' in row ? 'dispatch.machine_authorization' : 'dispatch.restricted_spawn_recipient' } });
    expect(paths).not.toContain(ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1);
    expect(events).not.toContain('dispatch');
    expect(target.readReceived()).toBeUndefined();
    return;
  }
  if (accountScopedWriteV2At === null) {
    expect(result, seen).toMatchObject({ ok: false, errorCode: 'pq_account_foreign_machine',
      error: 'Finish upgrading your Account’s encryption before starting on another person’s Machine.',
      effectAttempted: false, failureCause: { nativeErrorReason: 'account_upgrade_required' } });
    expect(events).not.toContain('dispatch');
    expect(target.readReceived()).toBeUndefined();
    return;
  }
  expect(events, seen).toContain('dispatch');
  const { executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
  if (!executionAuthorization) throw new Error('Expected the delivered Workflow authorization');
  if (explicitTeamModel) expect(executionAuthorization.binding.workflowRequesterConfirmation?.lentTeamModels).toEqual([lent ? directModel : teamModel]);
  if (lent) {
    // The person's own device opens it once for this Run; the key travels only inside what is sealed for the computer.
    expect(lent.opens).toHaveLength(1);
    expect(JSON.stringify(target.readReceived())).not.toContain('fixture-lent-model-key');
    const opened = await openManagedControllerActionCodecV1({ authorization: executionAuthorization,
      includeInvocation: true, installationXWing: receiver.opener, machineId: 'alice-machine',
      installationId: 'alice-installation', serverIdentityId: homeIdentityId });
    expect((plain ? opened?.runSignIns : opened?.restrictedWorkflowBirth?.birth.signIns)?.teamModels)
      .toEqual([{ selection: directModel, payload: lent.payload }]);
  }
  if (replay) expect(executionAuthorization.binding.workflowRequesterConfirmation?.lentTeamModels).toEqual(replay.models);
  expect(executionAuthorization.binding.workflowRequesterConfirmation?.discussionId).toBe(runDiscussion ? discussionId : undefined);
  expect(executionAuthorization.binding.workflowRequesterConfirmation?.sourceRunId).toBe(replay?.runId ?? (runDiscussion ? 'earlier-run' : undefined));
  expect(executionAuthorization.binding.workflowRequesterConfirmation?.reviewId).toBe(runDiscussion ? 'signed-review' : undefined);
  if (plain) {
    expect(executionAuthorization.binding.accountEncryptionMode).toBe('plain');
    if (sharedPool) {
      const { expectedResourceRevision: _revision, ...reference } = sharedPoolModel;
      expect(executionAuthorization.binding.workflowRequesterConfirmation?.lentTeamModels).toEqual([reference]);
      const opened = await openManagedControllerActionCodecV1({ authorization: executionAuthorization,
        includeInvocation: true, installationXWing: receiver.opener, machineId: 'alice-machine',
        installationId: 'alice-installation', serverIdentityId: homeIdentityId });
      expect(opened?.runSignIns?.pools).toEqual([{
        service, groupId, poolName, models: [{ agentTargetKey: sharedPoolModel.agentTargetKey, selection: sharedPoolModel }],
      }]);
      expect(paths.filter(path => path.startsWith('/v4/connect/qualified/group?'))).toHaveLength(1);
    }
    return;
  }
  const opener = { authorization: executionAuthorization, includeInvocation: true, installationXWing: receiver.opener,
    machineId: 'alice-machine', installationId: 'alice-installation', serverIdentityId: homeIdentityId };
  const restricted = accessClass === 'restricted' ? await openManagedControllerActionCodecV1(opener) : undefined;
  const full = accessClass === 'full'
    ? await openExternalActionRequesterAccountContextV1({ ...opener, purpose: { kind: 'external_action' } }) : undefined;
  const birth = restricted?.restrictedWorkflowBirth?.birth ?? full?.workflowRunBirth;
  if (presentPreset) {
    const { readWorkflowRunLaunchProfileV1 } = await import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1');
    expect(readWorkflowRunLaunchProfileV1(birth, 'team-preset')).toMatchObject({
      id: 'team-preset', extraEnvironmentVariables: [{ name: 'RUN_FIXTURE', value: 'team-preset-value' }],
    });
  }
  expect(birth).toMatchObject({
    runDataKey: expect.any(String), dataEncryptionKey: expect.any(String), questionKey: expect.any(String),
  });
  if (lendsPool) {
    expect(paths).toContain(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1);
    expect(full?.workflowRunBirth?.signIns?.pools).toEqual([expect.objectContaining({ groupId, poolName,
      models: expect.arrayContaining([expect.objectContaining({ selection: sharedPoolModel })]),
    })]);
  }
  const { deriveScopedWorkProofKeyV1 } = await import('@happier-dev/protocol/crypto/keyDerivation');
  const key = deriveScopedWorkProofKeyV1(deriveAccountContentRootV2(secret), {
    homeId: homeIdentityId, accountId: 'bob', installationId: 'alice-installation',
  });
  const carriedKey = restricted?.guestWorkKey ? encodeBase64(restricted.guestWorkKey) : full?.guestWorkKey;
  expect(carriedKey).toBe(encodeBase64(key));
});

it.each([
  { surface: 'agent', enabled: false, accessClass: 'full', custodian: 'alice' },
  { surface: 'agent', enabled: true, accessClass: 'full', custodian: 'alice' },
  { surface: 'cli', enabled: true, accessClass: 'full', custodian: 'alice' },
  { surface: 'cli', enabled: true, accessClass: 'full', custodian: 'alice', attached: true, engineOnly: true },
  { surface: 'cli', enabled: true, accessClass: 'full', custodian: 'alice', lentModel: true },
  { surface: 'cli', enabled: true, accessClass: 'full', custodian: 'alice', sharedPool: true },
  { surface: 'cli', enabled: true, accessClass: 'full', custodian: 'alice', sharedPool: true, engineOnly: true },
  { surface: 'cli', enabled: true, accessClass: 'full', custodian: 'alice', sharedPool: false, engineOnly: true },
  { surface: 'cli', enabled: true, accessClass: 'restricted', custodian: 'alice' },
  { surface: 'cli', enabled: true, accessClass: 'restricted', custodian: 'bob' },
  { surface: 'cli', enabled: true, accessClass: 'full', custodian: 'alice', attachedBeforeAccountWriteSwitch: true },
  { surface: 'cli', enabled: true, accessClass: 'restricted', custodian: 'alice', attachedBeforeAccountWriteSwitch: true },
  { surface: 'cli', enabled: true, accessClass: 'restricted', custodian: 'alice', attachedBeforeAccountWriteSwitch: false },
] as const)('delivers $accessClass Review requester choices for $surface on $custodian’s Machine (enabled: $enabled, shared Pool: $sharedPool, engine only: $engineOnly, attached before write switch: $attachedBeforeAccountWriteSwitch, attached: $attached, lent model: $lentModel)', async ({ lentModel, surface, enabled, accessClass, custodian, sharedPool, engineOnly, attachedBeforeAccountWriteSwitch, attached }) => {
  const { computeAccountEncryptionMigrateKeyFingerprintV1 } = await import('@happier-dev/protocol/account/encryptionKeyFingerprintV1');
  const { default: nacl } = await import('tweetnacl');
  const secret = new Uint8Array(32).fill(23);
  const predecessorKey = deriveAccountMachineKeyFromRecoverySecret(secret);
  const switchedRequesterFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(
    nacl.box.keyPair.fromSecretKey(predecessorKey).publicKey,
  );
  const requesterSettingsCiphertext = sealAccountScopedBlobCiphertext({
    kind: 'account_settings',
    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: attachedBeforeAccountWriteSwitch ? null : 1 }),
    material: attachedBeforeAccountWriteSwitch ? { type: 'legacy', secret }
      : { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) },
    payload: { actionsSettingsV1: { v: 1, actions: {
      [REVIEW_START_ACTION_ID_V1]: { enabled, disabledSurfaces: [], disabledPlacements: [] },
    } } },
    randomBytes: nacl.randomBytes,
  });
  const credentials: StoredCredentials = { token: token(), credentialProvenance: 'stored_session',
    encryption: { type: 'legacy', secret } };
  const events: string[] = [];
  const paths: string[] = [];
  const receiver = await createSignedFixtureInstallation(custodian);
  const sealCurrentness = await createAccountSealCurrentnessFixture(credentials, homeIdentityId);
  const installation = { ...receiver.installation, accessClass };
  const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
  const teamModel = { kind: 'team_credential_provider_model', teamId: 'lender-team', resourceId: 'lender-account',
    expectedResourceRevision: 3, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'lender-model', deliveryMode: 'brokered' } as const;
  const lentTeamModel = { ...teamModel, deliveryMode: 'direct' as const };
  const lent = lentModel ? await lentRunModelFixture(secret, lentTeamModel) : undefined;
  const sessionId = 'c4cacf50-7d20-451b-b1b6-5d1a1539a924';
  const input = { ...(attached ? { sessionId, changeType: 'uncommitted', base: { kind: 'none' } }
      : attachedBeforeAccountWriteSwitch !== undefined ? { sessionId: 'shared-session' } : { target: { kind: 'detached' } }), scope: 'repository', reviewers: [{ kind: 'engine', engineId: 'codex',
      ...(surface === 'cli' && !attached ? {
        ...(!engineOnly ? { runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } : {}),
        ...(lentModel ? { connectedServices: null, teamCredentialModel: lentTeamModel, modelId: lentTeamModel.modelId }
          : { connectedServices: { v: 2, bindingsByServiceId: sharedPool ? {
          'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'review-pool' },
        } : {} } }),
      } : {}) }],
    cwd: '/work/repository', permissionMode: 'read_only', instructions: 'Review the work without edits.' };
  const commandInput = { reviewers: input.reviewers, instructions: input.instructions, changeType: 'uncommitted', base: { kind: 'none' } };
  const reviewResult = { results: [] };
  const target = await home('e2ee', events, { originalOwnAction: REVIEW_START_ACTION_ID_V1,
    reviewInstallation: installation, publishedMachineContent: true, ...(lent ? { lentRunModel: lent.answer } : {}),
    custodianAccountId: custodian, machineAccessClass: accessClass,
    ...(accessClass === 'restricted' ? { sessionsWithoutSignIn: true, switchedRequesterInput: input,
      scopedInstallation: { installation, opener: receiver.opener } } : {}),
    ...(attachedBeforeAccountWriteSwitch ? { requesterAccountScopedWriteV2At: null, sessionsWithoutSignIn: true } : {}),
    switchedRequesterFingerprint, requesterSettingsCiphertext,
    ...(attached ? {
      requesterAccountScopedWriteV2At: null, authenticationKind: 'terminal', existingReviewSession: sessionId,
      reviewInstallationOpener: receiver.opener, switchedRequesterInput: expect.objectContaining({ ...commandInput, sessionId }),
      ownExecution: { ok: true, result: reviewResult },
    } : {}),
    ...(sharedPool ? { teamPoolDiscovery: (value: unknown) => {
      const { application, applications } = TeamCredentialResourceDiscoverInputV1Schema.parse(value);
      const applicationPages = (applications ?? (application ? [application] : [])).map(query => ({
        resources: !('kind' in query) && query.protocol === 'openai-responses' ? [{
          id: teamModel.resourceId, teamId: teamModel.teamId, resourceRevision: teamModel.expectedResourceRevision,
          displayName: null, sourceOwnerDisplayName: null, readiness: { kind: 'available' as const }, recoveryAction: null,
          mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered' as const,
          sessionUsePolicy: 'personal_allowed' as const, connectedServiceSelections: [],
          sourcePresentation: { kind: 'connected_service' as const, service },
          providerModels: [{ selection: teamModel, descriptor: { id: teamModel.modelId, name: 'Lender model' },
            application: query, sourceRevision: 'current-source', availability: 'available' as const }],
        }] : [], nextCursor: null,
      }));
      return { resources: applicationPages.flatMap(page => page.resources), applicationPages, nextCursor: null, failures: [] };
    } } : {}),
    restrictedProfile: {
      installationXWingPublicKey: receiver.installation.installationXWingPublicKey,
      read: url => sharedPool && url.pathname === '/v4/connect/qualified/group' ? { group: {
        v: 1, ref: { service, groupId: 'review-pool' }, incarnation: 'review-pool-incarnation',
        displayName: 'Review pool', policy: { v: 2 }, activeConnectedAccountId: null, activeTeamCredentialMemberKey: 'shared',
        generation: 1, runtimeStateRevision: 1, state: { v: 1 }, createdAt: 1, updatedAt: 1,
        members: [{ v: 1, memberKey: 'shared', teamCredential: { teamId: teamModel.teamId, resourceId: teamModel.resourceId },
          state: { v: 1 }, priority: 1, enabled: true, createdAt: 1, updatedAt: 1 }],
      } } : url.pathname === PROMPT_LIBRARY_ROWS_ROUTE_V1 ? { status: 'listed', rows: [] }
        : url.pathname === '/v1/artifacts' ? artifactListResponse(url.toString(), []) : undefined,
      observeGrants: async () => { throw new Error('Review should send no connected-account grants for an empty selection'); },
    },
    sealCurrentness, onRequestPath: path => { if (path) paths.push(path); } });
  const result = attached ? await (async () => {
    const output = captureConsoleJsonOutput();
    const previousExitCode = process.exitCode;
    try {
      await handleActionsCommand(['invoke', REVIEW_START_ACTION_ID_V1, '--session-id', sessionId,
        '--request-id', 'request-1', '--input-json', JSON.stringify(commandInput), '--yes', '--json'], {
        readCredentialsFn: async () => ({ ...credentials, token: token('terminal') }),
        createExecutorFn: params => createCliActionExecutorFromCredentials({ ...params,
          serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId,
          actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) },
          resolveServerFeaturesSnapshot: async () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
            features: { executionRuns: { enabled: true } }, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeIdentityId } },
          }) }),
        }),
      });
      return output.json();
    } finally {
      output.restore();
      process.exitCode = previousExitCode;
    }
  })() : await dispatchOriginalAccountAction({
    actionId: REVIEW_START_ACTION_ID_V1,
    input,
    requestId: 'request-1', target: { kind: 'machine', machineId: 'alice-machine' },
    credentials, serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId,
    invocation: surface === 'cli'
      ? { caller: { kind: 'host' }, surface, authority: 'present_user' }
      : { caller: { kind: 'session', sessionId: 'bob-agent-session', starterDepth: 0, turnDepth: 1 },
        surface, authority: 'account_automation', callerPermissionMode: 'read-only' },
  });
  const seen = JSON.stringify({ result, events, paths });
  if (!enabled) {
    expect(result, seen).toMatchObject({ ok: false, errorCode: 'action_disabled', error: 'action_disabled', effectAttempted: false,
      details: { reason: 'disabled_by_settings', surface: 'agent' } });
    expect(paths).toContain('/v2/account/settings');
    expect(events).not.toContain('home-authorized');
    expect(target.readReceived()).toBeUndefined();
    return;
  }
  if (engineOnly && !sharedPool && !attached) {
    expect(result, seen).toMatchObject({ ok: false, errorCode: 'requester_agent_credential_isolation_unavailable', effectAttempted: false });
    expect(events).not.toContain('dispatch');
    return;
  }
  expect(events, seen).toContain('dispatch');
  const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
  const opened = await openManagedControllerActionCodecV1({ authorization: received.executionAuthorization!, includeInvocation: true,
    installationXWing: receiver.opener, machineId: 'alice-machine', installationId: 'alice-installation',
    serverIdentityId: homeIdentityId });
  expect(opened?.restrictedReviewBirth?.recipientFingerprint)
    .toBe(projectVerifiedOtherResourceRecipientV1(sealCurrentness.signedXWingRecipient!.binding).bindingFingerprint);
  if (accessClass === 'restricted') expect(opened?.runSignIns).toMatchObject({ defaultsByAgentTargetKey: {}, accounts: [] });
  else if (surface === 'cli' && !attachedBeforeAccountWriteSwitch && !attached) expect(opened?.runSignIns?.reviewChoicesReceipt).toBeDefined();
  else expect(opened?.runSignIns).toBeUndefined();
  if (attachedBeforeAccountWriteSwitch) {
    const encodedRoot = encodeBase64(deriveAccountContentRootV2(secret), 'base64');
    expect(JSON.stringify(opened)).not.toContain(encodedRoot);
    expect(opened?.material).not.toHaveProperty('contentRoot');
  }
  if (attached) {
    expect(result, seen).toMatchObject({ ok: true, kind: 'actions_invoke', data: reviewResult });
    expect(events).toEqual(['home-authorized', 'dispatch']);
    expect(paths).toContain(ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1);
    expect(paths).not.toContain('/v1/account/sign-ins/other-computer');
  }
  expect(opened?.runSignIns?.teamModel).toEqual(lent && { selection: lentTeamModel, payload: lent.payload, directAdmission: lent.directAdmission });
  if (lent) expect(JSON.stringify(received)).not.toContain('fixture-lent-model-key');
  if (sharedPool) {
    const { envelope, executionAuthorization } = received;
    const material = opened?.material;
    expect(envelope.v === 2 && material && executionAuthorization && openExternalActionRequestV2({
      envelope, binding: projectExternalActionEncryptionBindingV2(executionAuthorization.binding),
      material, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
    })?.input).toMatchObject({ reviewers: [{ teamCredentialModel: teamModel }] });
    expect(paths.filter(path => path.startsWith('/v4/connect/qualified/group?'))).toHaveLength(1);
    expect(opened?.runSignIns?.accounts).toEqual([]);
  }
  // The other computer cannot read the requester's Settings, so it must receive their decision.
  expect(opened?.invocation?.requesterPolicy).toMatchObject({ actionId: REVIEW_START_ACTION_ID_V1,
    requestId: 'request-1', approvalRequired: expect.any(Boolean) });
});

it.each([
  { actionId: 'execution.run.start', recipient: 'restricted', custodian: 'alice', signer: 'alice', entry: 'sender' },
  { actionId: 'execution.run.send', recipient: 'restricted', custodian: 'alice', signer: 'alice', entry: 'sender' },
  { actionId: 'execution.run.get', recipient: 'restricted', custodian: 'bob', signer: 'bob', entry: 'sender' },
  { actionId: 'execution.run.get', recipient: 'restricted', custodian: 'alice', signer: 'alice', entry: 'cli' },
  { actionId: 'execution.run.start', recipient: 'restricted', custodian: 'bob', signer: 'alice', entry: 'sender' },
  { actionId: 'execution.run.start', recipient: 'full', custodian: 'alice', signer: 'alice', entry: 'sender' },
  { actionId: 'execution.run.start', recipient: 'missing', custodian: 'alice', signer: 'alice', entry: 'sender' },
] as const)('uses the exact Restricted Run carrier for $actionId with a $recipient installation signed by $signer on $custodian’s Machine ($entry)',
  async row => {
  const { actionId, recipient, custodian, signer, entry } = row;
  const fromCli = entry === 'cli';
  const { default: nacl } = await import('tweetnacl');
  const secret = new Uint8Array(32).fill(23);
  const credentials: StoredCredentials = { token: token(), credentialProvenance: 'stored_session',
    encryption: { type: 'legacy', secret, contentRoot: deriveAccountContentRootV2(secret) } };
  const receiver = await createSignedFixtureInstallation(signer);
  const start = actionId === 'execution.run.start';
  const input = start ? { sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    cwd: '/repo', instructions: 'Read only', permissionMode: 'read_only', retentionPolicy: 'resumable',
    runClass: 'long_lived', ioMode: 'request_response', connectedServices: { v: 2, bindingsByServiceId: {} } }
    : { sessionId: null, runId: 'live-run', ...(actionId === 'execution.run.send' ? { message: 'Continue' } : {}) };
  const invocation = { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user' } as const;
  const events: string[] = [];
  const target = await home('e2ee', events, { originalOwnAction: actionId, publishedMachineContent: true,
    custodianAccountId: custodian, machineAccessClass: 'restricted',
    sessionsWithoutSignIn: true, switchedRequesterInput: input,
    switchedRequesterFingerprint: createLegacyAccountEncryptionCurrentnessFixture({ secret }).contentKeyFingerprint,
    requesterSettingsCiphertext: sealAccountScopedBlobCiphertext({
      kind: 'account_settings', writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
      material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) },
      payload: { scmGitIdentity: { name: 7, email: 'requester@example.test' } }, randomBytes: nacl.randomBytes }),
    scopedInstallation: { opener: receiver.opener, ...(recipient === 'missing' ? {}
      : { installation: { ...receiver.installation, accessClass: recipient } }) },
    ownExecution: { ok: true, result: actionId === 'execution.run.get' ? { run: {
      runId: 'live-run', callId: 'call', sidechainId: 'sidechain', intent: 'agent',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only',
      backendId: 'codex', instructions: 'Read only', sessionId: null, depth: 0,
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', status: 'running',
      startedAtMs: 1,
    } } : { runId: 'live-run', callId: 'call', sidechainId: 'sidechain' } },
  });
  const machine = { kind: 'machine', machineId: 'alice-machine' } as const;
  const result = fromCli
    ? await createCliActionExecutorFromCredentials({ credentials, serverId: 'home', serverApiUrl: target.url,
      serverIdentityId: homeIdentityId,
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) } })
      .execute(actionId, input, { surface: 'cli', authority: 'present_user', actionRequestId: 'request-1',
        externalActionTarget: machine })
    : await dispatchOriginalAccountAction({ actionId, input, requestId: 'request-1', credentials, invocation,
      target: machine, serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId });
  if (recipient === 'missing' || signer !== custodian) {
    expect(result).toMatchObject({ ok: false, errorCode: 'admission_unavailable', effectAttempted: false });
    expect(target.readReceived()).toBeUndefined();
    return;
  }
  expect(result, JSON.stringify({ result, events })).toMatchObject({ ok: true });
  const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
  const open = { authorization: received.executionAuthorization, includeInvocation: true,
    machineId: 'alice-machine', installationId: 'alice-installation', serverIdentityId: homeIdentityId, installationXWing: receiver.opener };
  const scoped = await openManagedControllerActionCodecV1(open);
  expect(scoped?.invocation).toMatchObject(invocation);
  expect(scoped?.runSignIns?.startContentOmissions).toEqual(start ? ['skill', 'prompt_library', 'mcp_server', 'git_identity'] : undefined);
  if (start) expect(scoped?.runSignIns?.managedDefaults).toBeDefined();
  else expect(scoped?.runSignIns).toBeUndefined();
  expect(await openExternalActionRequesterAccountContextV1({ ...open, purpose: { kind: 'external_action' } })).toBeNull();
});

it('reopens a plain guest Run through the signed Restricted request without installation proof', async () => {
  const actionId = 'execution.run.get';
  const input = { sessionId: null, runId: 'live-run' };
  const credentials: StoredCredentials = { token: token(), credentialProvenance: 'stored_session', encryption: null };
  const receiver = await createSignedFixtureInstallation('alice');
  const { custodianRecipient: _custodian, installationBinding: _proof, ...installation } = receiver.installation;
  const run = { runId: input.runId, callId: 'call', sidechainId: 'sidechain', intent: 'agent',
    backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only',
    backendId: 'codex', instructions: 'Read only', sessionId: null, depth: 0,
    retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', status: 'running', startedAtMs: 1 };
  const events: string[] = [];
  const target = await home('plain', events, { originalOwnAction: actionId, custodianAccountId: 'alice',
    machineAccessClass: 'full', sessionsWithoutSignIn: true, publishedMachineContent: true,
    scopedInstallation: { opener: receiver.opener, installation: { ...installation, accessClass: 'restricted' } },
    ownExecution: { ok: true, result: { run } },
  });
  const machine = { kind: 'machine', machineId: 'alice-machine' } as const;
  const result = await createCliActionExecutorFromCredentials({ credentials, serverId: 'home', serverApiUrl: target.url,
    serverIdentityId: homeIdentityId,
    actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) },
  }).execute(actionId, input, { surface: 'cli', authority: 'present_user', actionRequestId: 'request-1',
    externalActionTarget: machine });
  expect(result, JSON.stringify({ result, events })).toMatchObject({ ok: true, result: { run } });
  const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
  expect(received.envelope).toMatchObject({ v: 1, input });
  expect(received.executionAuthorization?.binding).toMatchObject({ accountId: 'bob', restrictedTarget: true, machineId: 'alice-machine' });
  const { isScopedDetachedRunBindingV1 } = await import('@happier-dev/protocol/actions/externalActionApi');
  expect(isScopedDetachedRunBindingV1(received.executionAuthorization!.binding)).toBe(true);
  expect(Boolean(received.executionAuthorization?.requesterAccountContext)).toBe(false);
});

it.each(['alice', 'bob'] as const)('starts a plain Review on $0’s exact Restricted Machine without a sign-in', async custodianAccountId => {
  const events: string[] = [];
  const receiver = await createSignedFixtureInstallation(custodianAccountId);
  const credentials: StoredCredentials = { token: token(), credentialProvenance: 'stored_session', encryption: null };
  const target = await home('plain', events, { originalOwnAction: REVIEW_START_ACTION_ID_V1,
    custodianAccountId, machineAccessClass: 'restricted', sessionsWithoutSignIn: true, publishedMachineContent: true,
    scopedInstallation: { opener: receiver.opener, installation: { ...receiver.installation, accessClass: 'restricted' } }, ownExecution: { ok: true, result: { runId: 'live-run', callId: 'call', sidechainId: 'sidechain' } },
  });
  const result = await dispatchOriginalAccountAction({ actionId: REVIEW_START_ACTION_ID_V1, requestId: 'request-1', credentials,
    input: { target: { kind: 'detached' }, scope: 'repository', reviewers: [{ kind: 'engine', engineId: 'codex' }],
      cwd: '/work/repository', permissionMode: 'read_only', instructions: 'Review the work without edits.' },
    target: { kind: 'machine', machineId: 'alice-machine' }, serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId });
  expect(result, JSON.stringify({ result, events })).toMatchObject({ ok: true });
  const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
  expect(received.envelope.v).toBe(1);
  expect(received.executionAuthorization?.binding.restrictedTarget).toBe(true);
  const opened = await openManagedControllerActionCodecV1({ authorization: received.executionAuthorization, includeInvocation: true,
    machineId: 'alice-machine', installationId: 'alice-installation', serverIdentityId: homeIdentityId,
    installationXWing: receiver.opener });
  if (custodianAccountId === 'bob') expect(opened).toBeNull();
  else expect(opened?.backgroundStartMode).toBe('plain');
});

const plainGuestStartActions = [EXECUTION_RUN_START_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1] as const;
it.each([...plainGuestStartActions.flatMap(actionId =>
  ([
    { proof: 'verified', account: 'none' },
    { proof: 'missing', account: 'none' },
    { proof: 'invalid', account: 'none' },
    { proof: 'wrong-full', account: 'none' },
    { proof: 'verified', account: 'api-key' },
    { proof: 'invalid', account: 'api-key' },
    { proof: 'absent', account: 'api-key' },
    { proof: 'absent', account: 'none' },
    { proof: 'verified', account: 'subscription' },
  ] as const).map(scenario => ({ actionId, ...scenario, prompt: 'saved' as const }))), {
    actionId: EXECUTION_RUN_START_ACTION_ID_V1, proof: 'absent', account: 'none', prompt: 'default',
  } as const])(
  'prepares a plain Restricted start for $actionId with $proof installation proof, $account and $prompt guidance', async ({ actionId, proof, account, prompt }) => {
  const events: string[] = [];
  const receiver = await createSignedFixtureInstallation('alice');
  const { custodianRecipient, installationBinding, ...installationKeys } = receiver.installation;
  const wrongSignature = proof === 'invalid' || proof === 'wrong-full';
  const otherInstallation = wrongSignature ? await createSignedFixtureInstallation('alice') : undefined;
  const accessClass = proof === 'wrong-full' ? 'full' : 'restricted';
  const installation = { ...installationKeys, accessClass,
    ...(proof === 'missing' ? {} : {
      custodianRecipient, installationBinding: otherInstallation ? { ...installationBinding, accountSignature: otherInstallation.installation.installationBinding.accountSignature } : installationBinding,
    }) };
  const credentials: StoredCredentials = { token: token(), credentialProvenance: 'stored_session', encryption: null };
  const workflow = actionId === WORKFLOW_RUN_START_ACTION_ID_V1;
  const cwd = '/work/repository';
  const service = { pluginId: 'happier.agent.claude', localId: account === 'subscription' ? 'claude-subscription' : 'anthropic' };
  const credentialValue = 'fixture-guest-connected-account';
  const connectedServices = { v: 2, bindingsByServiceId: {
    [`${service.pluginId}/${service.localId}`]: { source: 'connected', selection: 'profile', profileId: 'bob-account' },
  } };
  const guestValue = 'fixture-guest-project-value';
  const ownerValue = 'fixture-owner-project-value';
  const secret = (accountId: string, value: string) => {
    const resourceId = `${accountId}-project-secret`;
    const ref = formatSharedSavedSecretRefV1(resourceId);
    return { resourceId, encryptionMode: 'plain' as const, recipientEnvelope: null,
      entry: { ref, source: 'shared_resource' as const, relationship: 'owner' as const, ownerAccountId: accountId,
        name: 'Project key', kind: 'token' as const, revision: 1, materialStatus: 'ready' as const,
        capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
      storedContent: { t: 'plain' as const, v: { v: 1 as const, name: 'Project key', kind: 'token' as const, value } } };
  };
  const guestSecret = secret('bob', guestValue);
  const ownerSecret = secret('alice', ownerValue);
  const { createProjectAccountRowCipherV1 } = await import('@happier-dev/protocol/projects/projectAccountRowCipherV1');
  const { readWorkflowStepStartContentV1 } = await import('@happier-dev/protocol/workflows/workflowRunSignInsV1');
  const cipher = createProjectAccountRowCipherV1({ mode: 'plain' });
  const workspace = { id: 'guest-project', serverId: homeIdentityId, machineId: 'alice-machine', rootPath: cwd, createdAtMs: 1 };
  const ref = { kind: 'workspace-ref' as const, serverId: homeIdentityId, id: workspace.id };
  const config = { kind: 'project-organization' as const, serverId: homeIdentityId, projectKey: workspace.id };
  const rows = [
    { key: ref, revision: 1, content: cipher.seal({ key: ref, value: workspace }) },
    { key: config, revision: 1, content: cipher.seal({ key: config, value: {
      environmentBindings: { v: 1, bindings: { PROJECT_TOKEN: { ref: guestSecret.entry.ref, revision: 1 } } },
    } }) },
  ];
  const codingPromptBehaviorV1 = { v: 1, visualSuggestions: false, decisionRequests: false } as const;
  const target = await home('plain', events, { originalOwnAction: actionId, custodianAccountId: 'alice',
    machineAccessClass: 'restricted', sessionsWithoutSignIn: true, publishedMachineContent: true,
    ...(prompt === 'saved' ? { requesterPlainSettings: { codingPromptBehaviorV1 } } : {}),
    scopedInstallation: { ...(proof === 'absent' ? {} : { installation }), opener: receiver.opener },
    ...(workflow ? { workflowInstallation: installation } : {}),
    requesterSavedSecrets: { resources: [guestSecret, ownerSecret] },
    onSavedSecretRequest: ids => expect(ids).toEqual(wrongSignature || proof === 'absent' ? [] : [guestSecret.resourceId]),
    restrictedProfile: {
      installationXWingPublicKey: installation.installationXWingPublicKey,
      observeGrants: async () => {},
      read: url => url.pathname === '/v4/connect/qualified/credential' ? {
        ref: { service, accountId: 'bob-account' }, authenticationModeId: account === 'subscription' ? 'setup-token' : 'api-key',
        revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null,
        metadata: { kind: 'token' }, content: { t: 'plain', v: { v: 1, values: { token: credentialValue } } },
      } : url.pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`
        ? { status: 'listed', coverage: 'complete', rows }
        : url.pathname === `${PROJECT_TRUST_ROUTE_V1}/list` ? { rows: [] } : undefined,
    },
    ownExecution: { ok: true, result: { runId: 'live-run', callId: 'call', sidechainId: 'sidechain' } },
  });
  const machine = { kind: 'machine', machineId: 'alice-machine' } as const;
  const requestId = workflow ? '3dd1f1f0-6d5a-4f0c-9d62-0f3f7a1c2b3d' : 'request-1';
  const runInput = { sessionId: null, cwd, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: account === 'none' ? 'codex' : 'claude' },
    ...(account === 'none' ? {} : { connectedServices }),
    instructions: 'Read only', permissionMode: 'read_only', retentionPolicy: 'resumable',
    runClass: 'long_lived', ioMode: 'request_response' };
  const workflowFields = Object.fromEntries(Object.entries(runInput).map(([field, value]) => [field, { kind: 'literal', value }]));
  const input = workflow ? { runId: requestId,
    source: { kind: 'inline', definition: { version: 1, inputs: [], defaults: {}, blocks: [{
      kind: 'action', id: 'check', actionId: EXECUTION_RUN_START_ACTION_ID_V1, input: workflowFields,
    }] } } }
    : actionId === REVIEW_START_ACTION_ID_V1
      ? { target: { kind: 'detached' }, scope: 'repository', reviewers: [{ kind: 'engine', engineId: account === 'none' ? 'codex' : 'claude',
        ...(account === 'none' ? {} : { connectedServices }) }],
        cwd, permissionMode: 'read_only', instructions: 'Review the work without edits.' }
      : runInput;
  const { projectWorkflowRequesterConfirmationInputV1 } = await import('@happier-dev/protocol/workflows/actionsV1');
  const confirmation = workflow && projectWorkflowRequesterConfirmationInputV1({ actionId, target: machine, requestId }, input);
  const result = await dispatchOriginalAccountAction({ actionId, requestId, authority: 'present_user', input,
    target: machine, credentials, serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId,
    invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user',
      ...(confirmation ? { presentUserConfirmation: { actionId, requestId, accountId: 'bob', serverId: homeIdentityId,
        target: machine, inputDigest: confirmation.inputDigest } } : {}) },
  });
  if (proof === 'absent' && account === 'none') {
    // A saved prompt choice alone never keeps work from starting on a computer without a recipient key.
    expect(target.readReceived()).toBeDefined();
    if (actionId === EXECUTION_RUN_START_ACTION_ID_V1) expect(result).toMatchObject({ ok: true, result: { runId: 'live-run' } });
    return;
  }
  if (wrongSignature || proof === 'absent' || account === 'subscription') {
    expect(result).toMatchObject(proof === 'wrong-full'
      ? { ok: false, errorCode: 'target_unavailable', effectAttempted: false, failureCause: { errorCode: 'machine_key_changed' } }
      : { ok: false, errorCode: account === 'subscription'
        ? 'connected_account_own_machine_required' : proof === 'absent' ? 'recipient_key_unavailable' : 'admission_unavailable', effectAttempted: false });
    if (account === 'subscription') expect(result).toMatchObject({
      error: expect.stringMatching(/API key.*another Agent.*your own computer/), effectAttempted: false,
    });
    expect(target.readReceived()).toBeUndefined();
    return;
  }
  expect(result, JSON.stringify({ result, events })).toMatchObject({ ok: true });
  const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
  expect(received.envelope.v).toBe(1);
  expect(JSON.stringify(received)).not.toContain(guestValue);
  expect(JSON.stringify(received)).not.toContain(ownerValue);
  const opened = await openManagedControllerActionCodecV1({ authorization: received.executionAuthorization!, includeInvocation: true,
    machineId: 'alice-machine', installationId: 'alice-installation', serverIdentityId: homeIdentityId, installationXWing: receiver.opener });
  expect(opened?.backgroundStartMode).toBe('plain');
  expect(opened?.runSignIns?.codingPromptBehaviorV1).toMatchObject(codingPromptBehaviorV1);
  expect(JSON.stringify(received)).not.toContain(credentialValue);
  const accounts = opened?.runSignIns?.accounts;
  expect(accounts?.map(({ account }) => account)).toEqual(account === 'none' ? [] : [{ service, accountId: 'bob-account' }]);
  if (account === 'api-key') expect(JSON.stringify(accounts)).toContain(credentialValue);
  const start = opened?.runSignIns?.startContent;
  const content = workflow
    ? readWorkflowStepStartContentV1(opened?.runSignIns, { scope: [], blockId: 'check' })
    : start?.kind === 'direct' ? start.content : undefined;
  expect(content?.project).toMatchObject({ directory: cwd, grant: { secrets: { PROJECT_TOKEN: guestValue } } });
  expect(JSON.stringify(opened?.runSignIns)).not.toContain(ownerValue);
  expect(opened).not.toHaveProperty('provenRequest');
  expect(opened).not.toHaveProperty('guestWorkProof');
});

it('starts a Review with reviewers from the command line as the Workflow its Home admits on a Restricted computer', async () => {
  const events: string[] = [];
  const paths: string[] = [];
  const receiver = await createSignedFixtureInstallation('alice');
  const installation = { ...receiver.installation, accessClass: 'restricted' as const };
  const cwd = '/work/repository';
  const artifacts = fastify();
  registerPlainArtifactRoutes(artifacts, 'bob');
  await artifacts.ready();
  onTestFinished(() => artifacts.close());
  const target = await home('plain', events, { originalOwnAction: 'action.invoke', custodianAccountId: 'alice', artifacts,
    machineAccessClass: 'restricted', sessionsWithoutSignIn: true, publishedMachineContent: true,
    scopedInstallation: { installation, opener: receiver.opener }, workflowInstallation: installation,
    onRequestPath: path => { if (path) paths.push(path); },
    ownExecution: () => ({ ok: true, result: PUBLIC_ACTION_OUTPUT_SCHEMAS['agents.backends.list'].parse({ items: [] }) }),
  });
  const presentUserActionConfirmation = vi.fn(async () => true);
  const executor = createCliActionExecutorFromCredentials({
    credentials: { token: token(), credentialProvenance: 'stored_session', encryption: null }, externalActionClient: true,
    serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId, presentUserActionConfirmation,
    actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) },
  });
  const result = await executor.execute(REVIEW_START_ACTION_ID_V1, {
    target: { kind: 'detached' }, cwd, scope: 'repository', instructions: 'Review these changes.', reviewCommentAuthorIntent: 'open',
    reviewers: [{ kind: 'model', launch: { executionTarget: { serverId: 'home', machineId: 'alice-machine' }, directory: { kind: 'path', path: cwd },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } }],
  }, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId: 'request-1',
    externalActionTarget: { kind: 'machine', machineId: 'alice-machine', project: { machineId: 'alice-machine', directory: cwd } },
    executionRunTargetMachineId: 'alice-machine' });
  const seen = JSON.stringify({ result, events, paths });
  expect(paths.filter(path => path.includes(REVIEW_START_ACTION_ID_V1)), seen).toEqual([]);
  expect(presentUserActionConfirmation, seen).toHaveBeenCalledOnce();
  expect(events, seen).toContain('dispatch');
  const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
  expect(executionAuthorization?.binding).toMatchObject({ actionId: WORKFLOW_RUN_START_ACTION_ID_V1, accountId: 'bob' });
  const { readWorkflowStartRunsV1 } = await import('@happier-dev/protocol/workflows/actionsV1');
  // The start names its Review, which is all the Home lets this Run write to.
  expect(readWorkflowStartRunsV1(envelope.v === 1 ? envelope.input : undefined)).toEqual({ reviewId: expect.any(String),
    runId: executionAuthorization?.binding.workflowRequesterConfirmation?.runId });
});

it.each(['plain', 'e2ee'] as const)('captures the changes for a %s guest Review on a Restricted computer over their own connection', async mode => {
  const paths: string[] = [];
  const receiver = await createSignedFixtureInstallation('alice');
  const installation = { ...receiver.installation, accessClass: 'restricted' as const };
  const cwd = '/work/repository';
  const target = await home(mode, [], { originalOwnAction: 'action.invoke', custodianAccountId: 'alice',
    machineAccessClass: 'restricted', sessionsWithoutSignIn: true, publishedMachineContent: true,
    scopedInstallation: { installation, opener: receiver.opener }, workflowInstallation: installation,
    onRequestPath: path => { if (path) paths.push(path); },
    ownExecution: { ok: true, result: PUBLIC_ACTION_OUTPUT_SCHEMAS['agents.backends.list'].parse({ items: [] }) },
  });
  const source = { kind: 'workingTree', area: 'both' } as const;
  const comparisonId = 'c'.repeat(64);
  // The Machine's answer on the network: nothing changed in this folder.
  const machine = vi.spyOn(machineRpc, 'callExactMachineRpc').mockResolvedValue({ success: true,
    comparison: { id: comparisonId, source, repository: { rootPath: cwd }, endpoints: {}, inventory: { state: 'complete', files: [], reasons: [] } },
    metadata: { source, sourceKey: comparisonId } });
  onTestFinished(() => machine.mockRestore());
  const credentials: StoredCredentials = { token: token(), credentialProvenance: 'stored_session',
    encryption: mode === 'plain' ? null : { type: 'legacy', secret: new Uint8Array(32).fill(23) } };
  const result = await createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
    serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId, presentUserActionConfirmation: async () => true,
    actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) },
  }).execute(REVIEW_START_ACTION_ID_V1, {
    target: { kind: 'detached' }, cwd, changeType: 'uncommitted', instructions: 'Review these changes.', reviewCommentAuthorIntent: 'open',
    reviewers: [{ kind: 'model', launch: { executionTarget: { serverId: 'home', machineId: 'alice-machine' }, directory: { kind: 'path', path: cwd },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } }],
  }, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId: 'request-1',
    externalActionTarget: { kind: 'machine', machineId: 'alice-machine', project: { machineId: 'alice-machine', directory: cwd } },
    executionRunTargetMachineId: 'alice-machine' });
  const seen = JSON.stringify({ result, paths });
  expect(result, seen).toMatchObject({ ok: false, errorCode: 'no_changes_in_scope' });
  expect(paths.filter(path => path.includes('scm.diffSummary.capture')), seen).toEqual([]);
  const sent = machine.mock.calls.map(([request]) => request);
  expect(sent.map(request => request.method), seen).toEqual(['scm.diffSummary.capture']);
  expect(sent[0]).toMatchObject({ machineId: 'alice-machine', credentials: { token: credentials.token } });
  // The call names no Account material for the Machine to open.
  expect(sent[0]).not.toHaveProperty('externalAction');
});

it('keeps the existing refusal for a paired terminal starting a Full guest Review', async () => {
  const events: string[] = [];
  const { installation } = await createSignedFixtureInstallation();
  const target = await home('e2ee', events, { authenticationKind: 'terminal', originalOwnAction: REVIEW_START_ACTION_ID_V1,
    reviewInstallation: { ...installation, accessClass: 'full' }, machineAccessClass: 'full', publishedMachineContent: true });
  await expect(dispatchOriginalAccountAction({
    actionId: REVIEW_START_ACTION_ID_V1,
    input: { target: { kind: 'detached' }, scope: 'repository', reviewers: [{ kind: 'engine', engineId: 'codex' }],
      cwd: '/work/repository', instructions: 'Review the work without edits.' },
    requestId: 'request-1', target: { kind: 'machine', machineId: 'alice-machine' },
    credentials: { token: token('terminal'), credentialProvenance: 'stored_session', encryption: null },
    serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId,
    invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user' },
  })).resolves.toMatchObject({ ok: false, errorCode: 'encryption_material_unavailable',
    error: "This needs your encryption key, which isn't on this computer. Do it in your App." });
  expect(events).not.toContain('dispatch');
});

it('keeps the existing refusal for an API token starting a Workflow', async () => {
  const events: string[] = [];
  const apiToken = `hap_v1_2c67deea-5ae7-4706-9ad6-b5b992df1cba_${'A'.repeat(43)}`;
  const target = await home('e2ee', events, { originalOwnAction: WORKFLOW_RUN_START_ACTION_ID_V1, publishedMachineContent: true,
    apiToken });
  const executor = createCliActionExecutorFromCredentials({
    credentials: { token: apiToken, encryption: null, credentialProvenance: 'api_token' }, externalActionClient: true,
    serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId,
    actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) },
  });
  const result = await executor.execute(WORKFLOW_RUN_START_ACTION_ID_V1, {
    runId: '3dd1f1f0-6d5a-4f0c-9d62-0f3f7a1c2b3d',
    executionTarget: { kind: 'session' },
    source: { kind: 'inline', definition: { version: 1, blocks: [{
      kind: 'step', id: 'check', document: { text: 'Read the project', references: [], attachments: [] },
    }] } },
  }, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId: 'request-1',
    externalActionTarget: { kind: 'machine', machineId: 'alice-machine', project: { machineId: 'alice-machine', directory: '/work/repository' } },
    executionRunTargetMachineId: 'alice-machine' });
  expect(result).toMatchObject({ ok: false, errorCode: 'present_user_required',
    error: 'This API token can’t complete this request, so use the signed-in Happier app.' });
  expect(events).not.toContain('dispatch');
});

const guestReviewStart = { sessionId: 'shared-session', intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
  permissionMode: 'read_only', instructions: 'Review the work without edits.', connectedServices: { v: 2, bindingsByServiceId: {} },
  intentInput: { reviewRound: { reviewId: 'discussion-1', roundOrdinal: 1 } } };
const guestNewRound = { sessionId: 'shared-session', runId: 'run-1' };
const detachedGuestNewRound = { target: { kind: 'detached' }, runId: 'previous-review-run' };
const roundTeamModel = { kind: 'team_credential_provider_model', teamId: 'round-team', resourceId: 'round-credential',
  expectedResourceRevision: 3, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'round-model', deliveryMode: 'brokered' } as const;
const roundPoolService = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
it.each([
  { name: 'a start brings its Discussion’s key', actionId: 'execution.run.start', input: guestReviewStart, sent: true },
  { name: 'a detached Review brings its key and unreadable capabilities', actionId: 'execution.run.start',
    input: { ...guestReviewStart, sessionId: null, intentInput: { ...guestReviewStart.intentInput, cwd: '/repo' } },
    detached: true, sent: true },
  { name: 'a new round brings the key of the Review the person pressed', actionId: 'review.new_round', input: guestNewRound,
    reviewDiscussionId: 'discussion-1', sent: true },
  { name: 'a detached new round prepares the previous directory again', actionId: REVIEW_NEW_ROUND_ACTION_ID_V1,
    input: detachedGuestNewRound, replay: true, reviewDiscussionId: 'discussion-1', sent: true },
  { name: 'a Review round before the Account write switch reopens its previous choices', actionId: REVIEW_NEW_ROUND_ACTION_ID_V1,
    input: detachedGuestNewRound, replay: true, reviewDiscussionId: 'discussion-1', beforeAccountWriteSwitch: true, sent: true },
  { name: 'a detached new round uses a shared member of the saved reviewer pool', actionId: REVIEW_NEW_ROUND_ACTION_ID_V1,
    input: detachedGuestNewRound, replay: true, roundPool: 'shared', reviewDiscussionId: 'discussion-1', sent: true },
  { name: 'a detached new round carries the newly selected Team model unchanged', actionId: REVIEW_NEW_ROUND_ACTION_ID_V1,
    input: detachedGuestNewRound, replay: true, roundPool: 'explicit', reviewDiscussionId: 'discussion-1', sent: true },
  { name: 'a detached new round retains the previously selected Team model', actionId: REVIEW_NEW_ROUND_ACTION_ID_V1,
    input: detachedGuestNewRound, replay: true, roundPool: 'retained', reviewDiscussionId: 'discussion-1', sent: true },
  { name: 'a detached new round opens the lent model its person kept again', actionId: REVIEW_NEW_ROUND_ACTION_ID_V1,
    input: detachedGuestNewRound, replay: true, roundPool: 'lent', reviewDiscussionId: 'discussion-1', sent: true },
  { name: 'a Restricted computer cannot admit a detached new round with an explicit Team model', actionId: REVIEW_NEW_ROUND_ACTION_ID_V1,
    input: detachedGuestNewRound, replay: true, roundPool: 'retained', reviewDiscussionId: 'discussion-1',
    accessClass: 'restricted' as const, refused: 'admission_unavailable' },
  { name: 'a Review whose key copy also counts for their Workflows stops here', actionId: 'execution.run.start', input: guestReviewStart,
    keyPurpose: 'artifact' as const, refused: 'review_record_unavailable' },
  { name: 'a new round that names no Review stops here', actionId: 'review.new_round', input: guestNewRound, refused: 'review_record_unavailable' },
  { name: 'a Discussion this person can’t open stops here', actionId: 'review.new_round', input: guestNewRound,
    reviewDiscussionId: 'someone-elses', refused: 'review_record_unavailable' },
  { name: 'a Document the Home serves under the Review’s id stops here', actionId: 'execution.run.start', input: guestReviewStart,
    servedHeader: { kind: 'document.v1', title: 'Private notes' }, refused: 'review_record_unavailable' },
  { name: 'another Review the Home serves under this one’s id stops here', actionId: 'review.new_round', input: guestNewRound, reviewDiscussionId: 'discussion-1',
    servedHeader: { kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: 'another-discussion', title: 'Review' }, refused: 'review_record_unavailable' },
  { name: 'a Review whose key copy isn’t this Account’s own stops here', actionId: 'execution.run.start', input: guestReviewStart,
    sealedByOther: true, refused: 'review_record_unavailable' },
  { name: 'a sign-in without the Account key starts no reviewer', actionId: 'execution.run.start', input: guestReviewStart, withoutAccountKey: true,
    refused: 'encryption_material_unavailable' },
  { name: 'a sign-in without the Account key starts no Review', actionId: REVIEW_START_ACTION_ID_V1, withoutAccountKey: true,
    input: { sessionId: 'shared-session', reviewers: [{ kind: 'engine', engineId: 'codex' }], instructions: 'Review the work without edits.', permissionMode: 'read_only' },
    refused: 'encryption_material_unavailable' },
  { name: 'Home signs a start without the installation it goes to', actionId: 'execution.run.start', input: guestReviewStart, unsealed: true, refused: 'admission_unavailable' },
  { name: 'a computer that is Restricted for this person gets no sign-in', actionId: 'execution.run.start', input: guestReviewStart,
    accessClass: 'restricted' as const, refused: 'requester_account_material_unavailable' },
  { name: 'a Home that doesn’t say what the computer may do gets the same answer', actionId: 'review.new_round', input: guestNewRound, reviewDiscussionId: 'discussion-1',
    accessClass: null, refused: 'requester_account_material_unavailable' },
  { name: 'a background program is not the person', actionId: 'execution.run.start', input: guestReviewStart,
    authority: 'account_automation' as const, refused: 'requester_account_material_unavailable' },
])('sends an encrypted guest’s Review to a shared computer only with its own key ($name)', async ({ actionId, input, reviewDiscussionId, keyPurpose, servedHeader, sealedByOther, withoutAccountKey, unsealed, accessClass, authority, detached, replay, roundPool, beforeAccountWriteSwitch, sent, refused }) => {
  const secret = new Uint8Array(32).fill(23);
  const credentials: StoredCredentials = { token: token(), credentialProvenance: 'stored_session',
    encryption: { type: 'legacy', secret, contentRoot: deriveAccountContentRootV2(secret) } };
  const resource = await createResourceDataKey({ suite: 'self', purpose: keyPurpose ?? 'review', credentials, mode: 'e2ee' });
  if (!resource.dataKey || !resource.dataEncryptionKey) throw new Error('Expected an encrypted Discussion');
  const { createXWingDraft11Recipient, loadXWingDraft11 } = await import('@happier-dev/protocol/crypto/xWingDraft11');
  const { sealEncryptedDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
  const { deriveAccountXWingSeedV1 } = await import('@happier-dev/protocol/crypto/keyDerivation');
  const storedKey = sealedByOther ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'other', purpose: 'review', dataKey: resource.dataKey,
    recipientPublicKey: (await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(secret)))).publicKey,
    kem: await loadXWingDraft11(), randomBytes: size => crypto.getRandomValues(new Uint8Array(size)) }), 'base64') : resource.dataEncryptionKey;
  const artifacts = fastify();
  const encode = (value: unknown) => encodeBase64(encryptWithDataKey(value, resource.dataKey!), 'base64');
  registerAccountArtifactRoutes(artifacts, 'bob', { encryptionMode: 'e2ee' }).seed('discussion-1',
    encode(servedHeader ?? { kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: 'discussion-1', title: 'Shared Review' }),
    encode({ body: JSON.stringify(ReviewArtifactBodyV1Schema.parse({ v: 1, rounds: [] })) }), storedKey);
  await artifacts.ready();
  const receiver = await createSignedFixtureInstallation();
  const events: string[] = [];
  // An Account that hasn't finished its upgrade is refused before any key is read; this one has.
  const { computeAccountEncryptionMigrateKeyFingerprintV1 } = await import('@happier-dev/protocol/account/encryptionKeyFingerprintV1');
  const { default: nacl } = await import('tweetnacl');
  const switchedRequesterFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(
    nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret)).publicKey);
  const projectRows = [];
  if (replay) {
    const { createProjectAccountRowCipherV1 } = await import('@happier-dev/protocol/projects/projectAccountRowCipherV1');
    const cipher = createProjectAccountRowCipherV1({ mode: 'e2ee',
      material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) }, randomBytes: nacl.randomBytes,
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) });
    const ref = { id: 'guest-project', serverId: homeIdentityId, machineId: 'alice-machine', rootPath: '/repo', createdAtMs: 1 };
    const refKey = { kind: 'workspace-ref' as const, serverId: ref.serverId, id: ref.id };
    const configKey = { kind: 'project-organization' as const, serverId: ref.serverId, projectKey: ref.id };
    projectRows.push({ key: refKey, revision: 1, content: cipher.seal({ key: refKey, value: ref }) },
      { key: configKey, revision: 1, content: cipher.seal({ key: configKey, value: {
        environmentBindings: { v: 1, bindings: { PROJECT_TOKEN: { ref: formatSharedSavedSecretRefV1('deleted-review-token'), revision: 1 } } },
      } }) });
  }
  const groupReads: string[] = [];
  const keptModel = roundPool === 'lent' ? { ...roundTeamModel, deliveryMode: 'direct' as const } : roundTeamModel;
  const lent = roundPool === 'lent' ? await lentRunModelFixture(secret, keptModel) : undefined;
  const target = await home('e2ee', events, { originalOwnAction: ActionIdSchema.parse(actionId), artifacts, switchedRequesterFingerprint,
    ...(lent ? { lentRunModel: lent.answer } : {}),
    ...(beforeAccountWriteSwitch ? { requesterAccountScopedWriteV2At: null, accountEnrolled: true } : {}),
    switchedRequesterInput: replay ? expect.objectContaining({ target: { kind: 'detached' } }) : input,
    onRequestPath: path => { if (path?.startsWith('/v4/connect/qualified/group?')) groupReads.push(path); },
    ...(roundPool === 'shared' ? { teamPoolDiscovery: (value: unknown) => {
      const { application, applications } = TeamCredentialResourceDiscoverInputV1Schema.parse(value);
      const applicationPages = (applications ?? (application ? [application] : [])).map(query => ({ nextCursor: null,
        resources: !('kind' in query) && query.protocol === 'openai-responses' ? [{
          id: roundTeamModel.resourceId, teamId: roundTeamModel.teamId, resourceRevision: roundTeamModel.expectedResourceRevision,
          displayName: null, sourceOwnerDisplayName: null, readiness: { kind: 'available' as const }, recoveryAction: null,
          mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered' as const,
          sessionUsePolicy: 'personal_allowed' as const, connectedServiceSelections: [],
          sourcePresentation: { kind: 'connected_service' as const, service: roundPoolService },
          providerModels: [{ selection: roundTeamModel, application: query, descriptor: { id: roundTeamModel.modelId, name: 'Round model' },
            sourceRevision: 'round-source', availability: 'available' as const }],
        }] : [],
      }));
      return { resources: applicationPages.flatMap(page => page.resources), applicationPages, nextCursor: null, failures: [] };
    } } : {}),
    // Their Sessions run there without their sign-in, as for everybody with the new encryption.
    publishedMachineContent: true, sessionsWithoutSignIn: true, ...(accessClass === undefined ? {} : { machineAccessClass: accessClass }),
    ...(detached || replay ? { requesterSettingsCiphertext: sealAccountScopedBlobCiphertext({
      kind: 'account_settings',
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: beforeAccountWriteSwitch ? null : 1 }),
      material: beforeAccountWriteSwitch ? { type: 'legacy', secret } : { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) },
      payload: replay ? {} : { scmGitIdentity: { name: 7, email: 'requester@example.test' } },
      randomBytes: nacl.randomBytes,
    }) } : {}),
    ...(replay ? { requesterSavedSecrets: { resources: [] }, restrictedProfile: {
      installationXWingPublicKey: receiver.installation.installationXWingPublicKey,
      read: (url: URL) => url.pathname === PROMPT_LIBRARY_ROWS_ROUTE_V1 ? { status: 'listed', rows: [] }
        : url.pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list` ? { status: 'listed', coverage: 'complete', rows: projectRows }
        : url.pathname === `${PROJECT_TRUST_ROUTE_V1}/list` ? { rows: [] }
        : roundPool === 'shared' && url.pathname === '/v4/connect/qualified/group' ? { group: {
          v: 1, ref: { service: roundPoolService, groupId: 'review-pool' }, incarnation: 'review-pool-incarnation',
          displayName: 'Review pool', policy: { v: 2 }, activeConnectedAccountId: null, activeTeamCredentialMemberKey: 'shared',
          generation: 1, runtimeStateRevision: 1, state: { v: 1 }, createdAt: 1, updatedAt: 1,
          members: [{ v: 1, memberKey: 'shared', teamCredential: { teamId: roundTeamModel.teamId, resourceId: roundTeamModel.resourceId },
            state: { v: 1 }, priority: 1, enabled: true, createdAt: 1, updatedAt: 1 }],
        } } : undefined,
      observeGrants: async () => { throw new Error('The reviewer should send no connected-account grants'); },
    } } : {}),
    ...(unsealed || replay && accessClass === 'restricted' ? {} : { backgroundRunInstallation: replay
      ? { ...receiver.installation, accessClass: 'full' as const } : receiver.installation }) });
  try {
    const { sealReviewRunnerChoiceV1, openRunStartChoicesReceiptV1 } = await import('@happier-dev/protocol/execution/runs/runStartChoicesReceiptV1');
    const { deriveExecutionRunIdFromActionRequestId } = await import('@happier-dev/protocol/execution/runs/runPrimitives');
    const scope = { accountId: 'bob', serverIdentityId: homeIdentityId, installationId: 'alice-installation',
      requestId: 'previous-review', runId: deriveExecutionRunIdFromActionRequestId('previous-review') };
    const reviewer = { kind: 'engine' as const, engineId: 'codex' as const,
      runnerAgentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      ...(roundPool === 'shared' ? { connectedServices: { v: 2, bindingsByServiceId: {
        'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'review-pool' },
      } } } : roundPool === 'retained' || lent ? { connectedServices: null, teamCredentialModel: keptModel, modelId: keptModel.modelId } : {}) };
    const start = { cwd: '/repo' };
    const root = deriveAccountContentRootV2(secret);
    const reviewNewRoundChoicesReceipt = replay ? sealReviewRunnerChoiceV1(root, scope, reviewer, nacl.randomBytes, start) : undefined;
    if (reviewNewRoundChoicesReceipt) expect(openRunStartChoicesReceiptV1(root, scope, reviewNewRoundChoicesReceipt)).toEqual([{ reviewer, start }]);
    const selectedReviewer = roundPool === 'explicit' || replay && accessClass === 'restricted'
      ? { ...reviewer, connectedServices: null, teamCredentialModel: roundTeamModel, modelId: roundTeamModel.modelId }
      : undefined;
    // The computer never sees which Review the person named: `target` compares the request with `input`.
    const result = await dispatchOriginalAccountAction({ actionId, input: reviewDiscussionId
      ? { ...input, ...(replay ? { runId: scope.runId } : {}),
          ...(selectedReviewer ? { reviewer: selectedReviewer } : {}), continuedReviewId: reviewDiscussionId }
      : input, requestId: 'request-1',
      ...(reviewNewRoundChoicesReceipt ? { reviewNewRoundChoicesReceipt } : {}),
      target: { kind: 'machine', machineId: 'alice-machine' }, credentials: withoutAccountKey ? { ...credentials, encryption: null } : credentials,
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: authority ?? 'present_user' });
    if (!sent) {
      expect(result).toMatchObject({ ok: false, errorCode: refused, effectAttempted: false });
      expect(target.readReceived()).toBeUndefined();
      expect(groupReads).toHaveLength(0);
      return;
    }
    expect(events, JSON.stringify(result)).toContain('dispatch');
    const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    const opened = await openExternalActionRequesterAccountContextV1({ authorization: received.executionAuthorization, includeInvocation: true,
      purpose: { kind: 'external_action' }, machineId: 'alice-machine', installationId: 'alice-installation',
      serverIdentityId: homeIdentityId, installationXWing: receiver.opener });
    if (detached) expect(opened?.runSignIns?.startContentOmissions).toEqual(['skill', 'prompt_library', 'mcp_server', 'git_identity']);
    if (replay) {
      expect(opened?.runSignIns?.startContentOmissions).toContain('project_setup');
      expect(opened?.runSignIns?.startContent).toMatchObject({ kind: 'direct', content: { project: { directory: '/repo',
        grant: { rows: { workspaceRefs: [{ id: 'guest-project' }] } } } } });
      if (opened?.runSignIns?.startContent?.kind === 'direct') {
        expect(opened.runSignIns.startContent.content.project?.grant.secrets).toBeUndefined();
      }
      const receipt = opened?.runSignIns?.reviewChoicesReceipt;
      const admittedReviewer = roundPool === 'shared'
        ? { ...reviewer, connectedServices: null, teamCredentialModel: roundTeamModel, modelId: roundTeamModel.modelId }
        : selectedReviewer ?? reviewer;
      expect(receipt && openRunStartChoicesReceiptV1(root, { ...scope, runId: deriveExecutionRunIdFromActionRequestId('request-1') }, receipt))
        .toEqual([{ reviewer: admittedReviewer, start }]);
      const { envelope, executionAuthorization } = received;
      if (!executionAuthorization || envelope.v !== 2) throw new Error('Expected the signed, encrypted round');
      const material = openExternalActionInvocationTransportKeyV1({ authorization: executionAuthorization,
        machineId: 'alice-machine', installationId: 'alice-installation', serverIdentityId: homeIdentityId, installationXWing: receiver.opener });
      if (!material) throw new Error('Expected the computer to open the round');
      expect(openExternalActionRequestV2({ envelope, binding: projectExternalActionEncryptionBindingV2(executionAuthorization.binding),
        material, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 })?.input).toEqual({
        target: { kind: 'detached' }, runId: scope.runId,
        ...(roundPool === 'shared' || selectedReviewer ? { reviewer: admittedReviewer } : {}),
      });
      expect(opened?.runSignIns?.teamModel).toEqual(lent && { selection: keptModel, payload: lent.payload, directAdmission: lent.directAdmission });
      if (roundPool) expect(opened?.runSignIns?.accounts).toEqual([]);
      expect(groupReads).toHaveLength(roundPool === 'shared' ? 1 : 0);
    }
    // The one Discussion's key goes along, and still no Account key.
    expect(opened?.reviewRunKey).toEqual({ discussionId: 'discussion-1', reviewDataKey: encodeBase64(resource.dataKey),
      dataEncryptionKey: resource.dataEncryptionKey });
    expect(Object.keys(opened?.credentials ?? {}).sort()).toEqual(['accountXWingPublicKey', 'token']);
    expect(JSON.stringify(received)).not.toContain(encodeBase64(resource.dataKey));
  } finally { await artifacts.close(); }
});
it.each([{ name: 'the person’s own computer', custodianAccountId: 'bob', mode: 'e2ee' as const },
  { name: 'an Account without encryption', custodianAccountId: 'alice', mode: 'plain' as const }])(
  'leaves a Review on its usual road when it needs no key ($name)', async ({ custodianAccountId, mode }) => {
    const target = await home(mode, [], { originalOwnAction: 'execution.run.start', custodianAccountId, publishedMachineContent: true });
    expect(await dispatchOriginalAccountAction({ actionId: 'execution.run.start', input: guestReviewStart, requestId: 'request-1',
      target: { kind: 'machine', machineId: 'alice-machine' }, serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId,
      credentials: { token: token(), credentialProvenance: 'stored_session',
        encryption: mode === 'plain' ? null : { type: 'legacy', secret: new Uint8Array(32).fill(23) } },
      authority: 'present_user', foreignTargetOnly: 'run_content' })).toBeNull();
    expect(target.readReceived()).toBeUndefined();
  });

it.each([
  { name: 'the computer is Restricted for them', machineAccessClass: 'restricted' as const },
  { name: 'a background program asks', authority: 'account_automation' as const },
  { name: 'it is their own computer', custodianAccountId: 'bob' }])(
  'leaves a Run inside an encrypted guest’s Session on its usual road when $name', async ({ name: _name, authority, ...machine }) => {
    const { intent: _intent, intentInput: _review, connectedServices: _accounts, ...start } = guestReviewStart;
    const target = await home('e2ee', [], { originalOwnAction: 'execution.run.start', publishedMachineContent: true, sessionsWithoutSignIn: true, ...machine });
    expect(await dispatchOriginalAccountAction({ actionId: 'execution.run.start',
      input: { ...start, intent: 'delegate', childSelection: 'agentDefault' }, requestId: 'request-1',
      target: { kind: 'machine', machineId: 'alice-machine' }, serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId,
      credentials: { token: token(), credentialProvenance: 'stored_session', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(23) } },
      authority: authority ?? 'present_user', foreignTargetOnly: 'run_content' })).toBeNull();
    expect(target.readReceived()).toBeUndefined();
  });

it.each(['available', 'disconnected', 'cancelled'] as const)(
  'prepares a foreign Review for an Agent Session with seal currentness %s',
  async (currentness) => {
    const { projectExternalActionAccountMaterialV2 } = await import('@happier-dev/protocol/actions/externalActionEncryption');
    const secret = new Uint8Array(32).fill(23);
    const receiver = await createSignedFixtureInstallation();
    const credentials: StoredCredentials = { token: token(), credentialProvenance: 'stored_session', encryption: { type: 'legacy', secret } };
    const sealCurrentness = await createAccountSealCurrentnessFixture(credentials, homeIdentityId);
    const controller = new AbortController();
    const target = await home('e2ee', [], { originalOwnAction: REVIEW_START_ACTION_ID_V1,
      reviewInstallation: receiver.installation, publishedMachineContent: true, sealCurrentness,
      ...(currentness === 'available' ? {} : {
        interruptSealCurrentness: () => { if (currentness === 'cancelled') controller.abort(); },
      }),
    });
    const caller = { kind: 'session' as const, sessionId: 'bob-agent-session', starterDepth: 0, turnDepth: 1 };
    const prepared = await prepareExternalActionRequesterAccountAuthorizationResult({
      actionId: REVIEW_START_ACTION_ID_V1,
      input: { target: { kind: 'detached' }, scope: 'repository', reviewers: [{ kind: 'engine', engineId: 'codex' }],
        cwd: '/work/repository', permissionMode: 'read_only', instructions: 'Review the work without edits.' },
      requestId: 'request-1', target: { kind: 'machine', machineId: 'alice-machine' }, machineId: 'alice-machine',
      sourceMachineId: 'bob-machine', installationId: 'bob-installation', privateKey: installationKeyPairFixture(new Uint8Array(32).fill(7)).secretKey,
      accountId: 'bob', accountEncryptionMode: 'e2ee', tokenEpochHint: 7, token: credentials.token,
      credentials,
      actionCrypto: { writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
        material: projectExternalActionAccountMaterialV2({ type: 'legacy', secret, contentRoot: deriveAccountContentRootV2(secret) }) },
      serverId: 'home', serverIdentityId: homeIdentityId, serverHttpBaseUrl: target.url,
      signal: controller.signal,
      sessionActionOrigin: { v: 1, requestId: 'request-1', sourceTurnId: 'asking-turn', callerPermissionMode: 'read-only', caller },
    });
    if (currentness !== 'available') {
      expect(prepared).toMatchObject({
        ok: false,
        code: currentness === 'cancelled' ? 'cancelled' : 'account_encryption_currentness_unavailable',
      });
      if (currentness === 'disconnected') {
        expect(prepared).toHaveProperty('failureCause');
      }
      return;
    }
    if (!('authorization' in prepared)) throw new Error(JSON.stringify(prepared));
    const opened = await openManagedControllerActionCodecV1({ authorization: prepared.authorization, includeInvocation: true,
      installationXWing: receiver.opener, machineId: 'alice-machine', installationId: 'alice-installation',
      serverIdentityId: homeIdentityId });
    expect(opened?.restrictedReviewBirth?.recipientFingerprint)
      .toBe(projectVerifiedOtherResourceRecipientV1(sealCurrentness.signedXWingRecipient!.binding).bindingFingerprint);
    expect(opened?.invocation).toMatchObject({ surface: 'agent', caller,
      requesterPolicy: { actionId: REVIEW_START_ACTION_ID_V1, requestId: 'request-1', approvalRequired: false } });
  },
);

it('uses the foreign installation transport after the requester Account switches its writes', async () => {
  const { computeAccountEncryptionMigrateKeyFingerprintV1 } = await import('@happier-dev/protocol/account/encryptionKeyFingerprintV1');
  const { default: nacl } = await import('tweetnacl');
  const secret = new Uint8Array(32).fill(23);
  const predecessorKey = deriveAccountMachineKeyFromRecoverySecret(secret);
  const contentKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(nacl.box.keyPair.fromSecretKey(predecessorKey).publicKey);
  const target = await home('e2ee', [], { originalOwnAction: 'agents.models.list', switchedRequesterFingerprint: contentKeyFingerprint });
  const result = await dispatchOriginalAccountAction({ actionId: 'agents.models.list', input: ownMachineInput,
    requestId: 'request-1', target: { kind: 'machine', machineId: 'alice-machine' },
    credentials: { token: token(), credentialProvenance: 'stored_session', encryption: { type: 'legacy', secret } },
    serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user' });
  expect(result).toEqual({ ok: true, result: ownMachineResult });
  const delivered = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
  const opened = openExternalActionRequesterAccountContextV1({ authorization: delivered.executionAuthorization, includeInvocation: true,
    purpose: { kind: 'external_action' }, machineId: 'alice-machine', installationId: 'alice-installation',
    installationXWing: installationXWingFixture(target.privateKey), serverIdentityId: homeIdentityId });
  expect(opened).not.toBeNull();
  expect(Object.keys(opened?.credentials ?? {}).sort()).toEqual(['accountXWingPublicKey', 'token']);
  expect(opened?.invocation?.requesterPolicy).toMatchObject({ actionId: 'agents.models.list',
    actionChoices: { settings: { v: 1 }, settingsVersion: 0 } });
  const { requesterAccountContext: _transient, ...retainedAuthorization } = delivered.executionAuthorization;
  const replay = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(JSON.stringify({
    ...delivered, executionAuthorization: retainedAuthorization,
  })));
  expect(replay.executionAuthorization).toHaveProperty('invocationTransportKey', {
    kind: 'installation_sealed_v1', installationId: 'alice-installation', ciphertext: expect.any(String),
  });
  expect(JSON.stringify(replay)).not.toContain(token());
  expect(JSON.stringify(replay)).not.toContain(encodeBase64(predecessorKey));
  expect(JSON.stringify(replay)).not.toContain('contentRoot');
});

it.each(['app', 'cli', 'cli-rotated', 'app-list', 'cli-list', 'app-binding', 'cli-binding', 'invalid-list', 'absent-list'] as const)('projects only the switched guest’s selected Provider connection on a shared Machine (%s)', async (surface) => {
  await withConfiguredDaemonTestHome({ prefix: 'foreign-provider-projection-' }, async () => {
    const list = surface.endsWith('-list');
    const binding = surface.endsWith('-binding');
    const fixture = await createManagedRunLaunchFixture({ externalProvider: true,
      ...(list ? { probeCatalog: true, manualModelPolicy: 'allowed' as const } : {}) });
    const channel = await createRequesterCurrentnessSocketHarness();
    const phaseDiagnostics = vi.spyOn(logger, 'warnLocalFile');
    const fetchHome = globalThis.fetch;
    const secret = new Uint8Array(32).fill(23);
    const credentials = { token: token(), secret: encodeBase64(secret, 'base64url') };
    const currentness = createAccountEncryptionCurrentnessFixtureForCredentials(credentials);
    if (!currentness.contentKeyFingerprint) throw new Error('Expected switched guest credentials');
    const accountCrypto = { type: 'contentRoot' as const, contentRoot: deriveAccountContentRootV2(secret) };
    const rotated = surface === 'cli-rotated' ? await (async () => {
      const { computeAccountEncryptionMigrateKeyFingerprintV1 } = await import('@happier-dev/protocol/account/encryptionKeyFingerprintV1');
      const { deriveAccountXWingDraft11PublicKey } = await import('@happier-dev/protocol/crypto/xWingDraft11');
      return computeAccountEncryptionMigrateKeyFingerprintV1(await deriveAccountXWingDraft11PublicKey(accountCrypto.contentRoot));
    })() : undefined;
    const installed: StoredCredentials = { token: token('account', 'alice'), encryption: null, credentialProvenance: 'stored_session' };
    const serverId = configuration.activeServerId;
    const actionId = list ? 'providers.models.list' : binding ? 'providers.binding.status' : 'providers.models.projection';
    const machineTarget = { kind: 'machine', machineId: 'alice-machine' } as const;
    const installationId = 'alice-installation';
    const connectionId = fixture.record.connectionId;
    const otherConnectionId = ProviderConnectionIdSchema.parse('other-requester-provider');
    const providerSettings = { ...fixture.providerSettings,
      ...(list ? { manualModelsByConnectionId: { [connectionId]: [{ id: 'guest-manual', addedAt: 1 }] } } : {}),
      connections: [...fixture.providerSettings.connections,
        { ...fixture.providerSettings.connections[0]!, id: otherConnectionId, role: 'named' as const,
          displayName: 'Another requester Provider', displayNameMode: 'custom' as const }],
      machineGrants: fixture.providerSettings.machineGrants.flatMap(grant => [
        { ...grant, machineId: machineTarget.machineId },
        { ...grant, machineId: 'other-requester-machine' },
      ]),
    };
    const guestCatalog = sealProviderConnectionsContentV1({ mode: 'e2ee', material: accountCrypto,
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
      catalog: splitProviderSettingsV1(providerSettings).catalog,
    });
    const features = { status: 'ready' as const, features: FeaturesResponseSchema.parse({
      features: { providers: { enabled: true } }, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeIdentityId } },
    }) };
    const unexpected = async (): Promise<never> => { throw new Error('Unexpected non-Provider effect'); };
    const registry = resolveProviderContributionRegistryView(fixture.contributes,
      fixture.lease.registry.generation, fixture.lease.registry.readPluginOccurrenceId);
    const custodianConnection = { ...fixture.providerSettings.connections[0]!,
      id: ProviderConnectionIdSchema.parse('custodian-provider'), displayName: 'Custodian provider' };
    const custodianCatalog = splitProviderSettingsV1({ ...fixture.providerSettings, connections: [custodianConnection],
      accountGrants: [], machineGrants: [], secretBindingsByConnectionId: {}, manualModelsByConnectionId: {},
    }).catalog;
    const providers = createRuntimeProviderModelManagementServices({ registry, machineId: machineTarget.machineId,
      acquireRuntimeLease: async () => ({ ...fixture.lease, release: async () => undefined }),
      featureGate: { isEnabled: () => true }, getAccountSettingsSnapshot: () => ({
        source: 'network', scopeKey: 'custodian-scope', settings: accountSettingsParse({}), settingsVersion: 0,
        loadedAtMs: 0, settingsSecretsReadKeys: [],
        providerConnectionsCatalog: { status: 'ready', catalog: custodianCatalog, revision: 1 },
      }),
      resolveAddresses: async () => ['93.184.216.34'], modelSettingsMutation: unexpected,
    });
    let receive: NonNullable<Parameters<typeof home>[2]>['deliverInstallationAction'];
    const deliveries: string[] = [];
    const paths: string[] = [];
    let withdrawn = false;
    const target = await home('e2ee', deliveries, { originalOwnAction: actionId, publishedMachineContent: true,
      switchedRequesterFingerprint: currentness.contentKeyFingerprint,
      ...(rotated ? { rotatedRequesterFingerprint: rotated } : {}),
      requesterProviderCatalog: guestCatalog,
      onRequestPath: path => { if (path) paths.push(path); },
      accessWithdrawn: () => withdrawn,
      deliverInstallationAction: request => {
        if (!receive) throw new Error('Provider receiver has not started');
        return receive(request);
      },
    });
    const executorFor = (actor: StoredCredentials,
      operation?: Parameters<typeof createCliActionExecutor>[0]['savedSecretOperationContext'],
    ) => createCliActionExecutor({ token: actor.token, credentials: actor, savedSecretOperationContext: operation,
      serverId, serverIdentityId: homeIdentityId, serverHttpBaseUrl: target.url, sessionId: '', mode: 'plain', ctx: null,
      runtimeActionMachineId: machineTarget.machineId, externalActionMachineInstallationId: installationId,
      externalActionMachineRequestPrivateKey: target.privateKey,
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) },
      resolveServerFeaturesSnapshot: async () => features,
      machineActionDirectTargetTransport: { machineId: machineTarget.machineId, invoke: unexpected },
      ...(operation ? {
        executeProviderForAccount: async (request, context) => {
          if (request.actionId === 'providers.binding.status') {
            return providers.resolveBindingStatusForAccount({ ...request.input, machineId: machineTarget.machineId }, {
              signal: context.signal ?? new AbortController().signal, resolveManagedPurposeBindingIntent: unexpected,
              savedSecretOperationContext: operation, getAccountSettingsSnapshot: operation.readSnapshot,
              isCurrent: () => operation.isCurrent(context.signal),
              accountReadScope: { serverUrl: target.url, readCredentials: async () => operation.credentials,
                readAccountSettingsSnapshot: async () => operation.readSnapshot(), isCurrent: () => operation.isCurrent(context.signal) },
            });
          }
          if (request.actionId !== 'providers.models.list') return unexpected();
          return providers.models({ ...request.input, machineId: machineTarget.machineId }, context.signal, createProviderAccountOperationScope({
            signal: context.signal ?? new AbortController().signal, resolveManagedPurposeBindingIntent: unexpected,
            savedSecretOperationContext: operation, getAccountSettingsSnapshot: operation.readSnapshot,
            isCurrent: () => operation.isCurrent(context.signal),
          }));
        },
        projectModelsForAccount: (request, context) => providers.projectModelsForAccount(request, {
        signal: context.signal ?? new AbortController().signal,
        getAccountSettingsSnapshot: operation.readSnapshot,
        savedSecretOperationContext: operation,
        resolveManagedPurposeBindingIntent: unexpected,
        isCurrent: () => operation.isCurrent(context.signal),
      }) } : {}),
    });
    const verifyExecutionAuthorization: NonNullable<Parameters<typeof executeExternalAction>[0]['verifyExecutionAuthorization']> = request =>
      verifyExternalActionExecutionAuthorizationCurrent({ ...request, serverHttpBaseUrl: target.url,
        installationId, privateKey: target.privateKey });
    receive = request => executeExternalAction({ receivingCustody: testAccountActionCustody, actionId, envelope: request.envelope,
      executionAuthorization: request.executionAuthorization,
      principal: { accountId: 'bob', authority: 'present_user', authentication: { kind: 'account', tokenEpoch: 7 } },
      currentMachineId: machineTarget.machineId, currentAccountId: 'alice', currentServerId: serverId,
      currentServerHttpBaseUrl: target.url, currentInstallationId: installationId,
      externalActionMachineRequestPrivateKey: target.privateKey, verifyExecutionAuthorization,
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: installed, serverApiUrl: target.url }),
      executor: executorFor(installed),
      prepareRequesterAccountContext: request => prepareRequesterAccountActionContext({ ...request,
        purpose: request.purpose ?? { kind: 'external_action' }, machineId: machineTarget.machineId, installationId,
        installationPrivateKey: target.privateKey, ownCredentials: installed, serverId, serverIdentityId: homeIdentityId,
        serverHttpBaseUrl: target.url, isCurrent: () => verifyExecutionAuthorization({ authorization: request.authorization,
          effectActionId: request.authorization.binding.actionId, target: request.authorization.binding.target }),
        createExecutor: context => executorFor(context.credentials, context.savedSecretOperationContext),
      }),
    });
    const app = await serveSessionActionHome({ homes: [{ key: 'member', serverUrl: target.url, serverIdentityId: homeIdentityId,
      accountId: 'bob', credentials, accountMode: 'e2ee', currentAccount: true,
      encryptionCurrentness: () => ({ ...currentness, settingsVersion: 0, accountScopedWriteV2At: 1 }),
    }], route: async request => {
      if (request.path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) {
        if (request.headers.get('authorization') !== `Bearer ${credentials.token}`) return Response.json({ error: 'forbidden' }, { status: 403 });
        if (surface === 'invalid-list') return Response.json({ status: 'present', revision: 1 });
        if (surface === 'absent-list') return Response.json({ status: 'deleted', revision: 1 });
        return Response.json({ status: 'present', revision: 1, content: guestCatalog });
      }
      if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(features.features);
      if (request.headers.get('authorization') !== `Bearer ${credentials.token}` && request.path === '/v1/machines/read-batch') {
        return createMachineReadBatchResponseFixture(JSON.stringify(request.body), () => null);
      }
      const response = await fetchHome(request.url, { method: request.method, headers: request.headers,
        ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}), signal: request.signal });
      return response.status === 404 ? undefined : response;
    } });
    try {
      const projection = { machineId: machineTarget.machineId,
        agentTargetKey: fixture.agentTargetKey, sourceConnectionId: connectionId,
        mode: 'management', refreshPolicy: 'current_only',
      } as const;
      const bindingRef = { agentTargetKey: projection.agentTargetKey, providerConnectionId: connectionId, modelId: 'model-a' };
      const bindingInput = { machineId: machineTarget.machineId, agentTargetKey: bindingRef.agentTargetKey,
        selection: { v: 1, updatedAt: 1, ref: bindingRef },
        launchBinding: { v: 1, connectionId, contributionKey: null, connectionRevision: 0, protocol: 'openai-responses', materialization: 'spawnEnv',
          compatibilityFingerprint: 'earlier', bindingSecurityFingerprint: 'earlier', displaySnapshot: { providerName: 'Guest', connectionName: 'Guest',
            connectionRole: 'named', connectionDisplayNameMode: 'custom' } } };
      // The computer resolved the guest's own connection far enough to tell that this launch binding is an older one.
      const expected = binding ? { status: 'changed', nextBindingSecurityFingerprint: expect.any(String) } : list ? { status: 'success', connectionId, catalogObserved: false,
        models: [expect.objectContaining({ id: 'guest-manual', source: 'manual', loadState: 'unknown' })],
      } : { status: 'success',
        groups: [{ connectionId, rows: [expect.objectContaining({ descriptor: expect.objectContaining({ id: 'model-a' }) })] }],
      };
      if (surface === 'cli' || surface === 'cli-rotated' || surface === 'cli-list' || surface === 'cli-binding') {
        const signedIn: StoredCredentials = { token: credentials.token, credentialProvenance: 'stored_session',
          encryption: rotated ? { type: 'rotatedContent', contentRoot: accountCrypto.contentRoot,
            recoveryLocator: new Uint8Array(32).fill(24) } : { type: 'legacy', secret } };
        const invoke = async (requestId: string) => {
          const output = captureConsoleJsonOutput();
          const previousExitCode = process.exitCode;
          try {
            await handleActionsCommand(['invoke', actionId, '--request-id', requestId,
              '--machine-id', machineTarget.machineId, '--input-json', JSON.stringify(binding ? bindingInput : list ? { connectionId } : {
                agentTargetKey: projection.agentTargetKey, sourceConnectionId: projection.sourceConnectionId, mode: projection.mode,
              }), '--json'], {
              readCredentialsFn: async () => signedIn,
              createExecutorFn: params => createCliActionExecutorFromCredentials({ ...params,
                serverId, serverApiUrl: target.url, serverIdentityId: homeIdentityId,
                actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) },
                resolveServerFeaturesSnapshot: async () => features,
              }),
            });
            return output.json();
          } finally {
            output.restore();
            process.exitCode = previousExitCode;
          }
        };
        const result = await invoke('request-1');
        expect(result, JSON.stringify({ result, phases: phaseDiagnostics.mock.calls.filter(([label]) => label === '[external-action-phase]') }))
          .toMatchObject({ ok: true, data: expected });
        const delivered = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
        const opener = { authorization: delivered.executionAuthorization, includeInvocation: true,
          purpose: { kind: 'external_action' as const }, machineId: machineTarget.machineId, installationId,
          installationXWing: installationXWingFixture(target.privateKey), serverIdentityId: homeIdentityId };
        const opened = openExternalActionRequesterAccountContextV1(opener);
        expect(opened?.invocation?.selectedProviderConnection).toMatchObject({ machineId: machineTarget.machineId,
          revision: 1, catalog: {
            connections: [expect.objectContaining({ id: connectionId })],
            machineGrants: [expect.objectContaining({ machineId: machineTarget.machineId })],
          },
        });
        // Another person's installation never receives an Account key.
        expect(Object.keys(opened?.credentials ?? {}).sort()).toEqual(['accountXWingPublicKey', 'token']);
        expect(openExternalActionRequesterAccountContextV1({ ...opener, machineId: 'other-requester-machine' })).toBeNull();
        withdrawn = true;
        expect(await invoke('request-2')).toMatchObject({ ok: false });
        expect(deliveries.filter(event => event === 'dispatch')).toHaveLength(1);
        expect(paths.filter(path => path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1)).toHaveLength(1);
        return;
      }
      async function project(requestId: string) {
        return createDefaultActionExecutor().execute(actionId, binding ? bindingInput : list ? { machineId: machineTarget.machineId, connectionId } : projection, {
          authority: 'present_user', surface: 'ui', actionCaller: { kind: 'host' }, serverId: app.serverId,
          actionRequestId: requestId });
      }
      const result = await project('request-1');
      if (surface === 'invalid-list' || surface === 'absent-list') {
        expect(deliveries).not.toContain('dispatch');
        expect(result).toMatchObject(surface === 'invalid-list'
          ? { ok: false, errorCode: 'provider_settings_invalid',
              failureCause: { phase: 'providers.catalog', errorCode: 'invalid-stored-content' } }
          : { ok: false, errorCode: 'provider_connection_not_found' });
        return;
      }
      expect(deliveries).toContain('dispatch');
      await app.switchAccount('member', 'stranger');
      await expect(project('request-2')).resolves.toMatchObject({ ok: false });
      expect(deliveries.filter(event => event === 'dispatch')).toHaveLength(1);
      if (!result.ok) {
        const cause = result.failureCause ?? ProviderErrorV1Schema.safeParse(result.details).data?.failureCause;
        const phases = phaseDiagnostics.mock.calls.flatMap(([label, detail]) => {
          if (label !== '[external-action-phase]' || typeof detail !== 'object' || detail === null
            || !('phase' in detail) || typeof detail.phase !== 'string') return [];
          const reason = 'refusalBranch' in detail && typeof detail.refusalBranch === 'string'
            ? detail.refusalBranch : undefined;
          const status = 'httpStatus' in detail && typeof detail.httpStatus === 'number' ? detail.httpStatus : undefined;
          return [{ phase: detail.phase, reason, status }];
        });
        expect(result.ok, `Guest Provider projection refused (${result.errorCode}, ${cause?.errorCode ?? 'none'}, ${cause?.phase ?? 'none'}, ${cause?.nativeErrorReason ?? 'none'}). Phases: ${JSON.stringify(phases)}`).toBe(true);
        return;
      }
      expect(result).toMatchObject({ ok: true, result: expected });
    } finally {
      phaseDiagnostics.mockRestore();
      await app.dispose();
      await channel.close();
      await fixture.cleanup();
    }
  });
});

const emptyProviderDescription = DaemonProviderConnectionsDescribeResponseV1Schema.parse({
  status: 'success', connections: [], available: [], discoveryCandidates: [], diagnostics: [],
  diagnosticsTruncated: false, availableTruncated: false,
});
it.each([
  { name: 'saved Describe', actionId: PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1, row: 'saved',
    input: { machineId: 'alice-machine', connectionId: 'pc_saved' }, result: emptyProviderDescription },
  { name: 'saved Describe without an authoritative row', actionId: PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1, row: 'absent',
    input: { machineId: 'alice-machine', connectionId: 'pc_saved' }, result: emptyProviderDescription },
  { name: 'saved Describe with a Restricted authorization and an unreadable catalog', actionId: PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1,
    row: 'restricted', input: { machineId: 'alice-machine', connectionId: 'pc_saved' }, result: emptyProviderDescription },
  { name: 'saved Describe with a supplied admitted policy', actionId: PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1,
    row: 'supplied', input: { machineId: 'alice-machine', connectionId: 'pc_saved' }, result: emptyProviderDescription },
  { name: 'saved Describe from a rotated-only Account', actionId: PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1,
    row: 'rotated', input: { machineId: 'alice-machine', connectionId: 'pc_saved' }, result: emptyProviderDescription },
  { name: 'saved Describe from a predecessor-only Account', actionId: PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1,
    row: 'predecessor', input: { machineId: 'alice-machine', connectionId: 'pc_saved' }, result: emptyProviderDescription },
  { name: 'Restricted saved Describe from a predecessor-only Account', actionId: PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1,
    row: 'restricted-predecessor', input: { machineId: 'alice-machine', connectionId: 'pc_saved' }, result: emptyProviderDescription },
  { name: 'draft Describe', actionId: PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1, row: 'unread',
    input: { machineId: 'alice-machine', authoringPreview: { connectionId: 'pc_saved',
      contributionKey: 'happier.provider.deepseek/deepseek', displayName: 'Draft', selectedCandidateId: null } },
    result: emptyProviderDescription },
  { name: 'Probe', actionId: 'providers.probe', row: 'selected',
    input: { machineId: 'alice-machine', connectionId: 'pc_saved' }, result: { status: 'not_supported' } },
  { name: 'unrelated read', actionId: 'agents.models.list', row: 'unread', input: ownMachineInput, result: ownMachineResult },
  { name: 'unrelated read from a rotated-only Account', actionId: 'agents.models.list', row: 'rotated-unread',
    input: ownMachineInput, result: ownMachineResult },
] as const)('reads just the requester Provider row for foreign $name', async ({ actionId, input, result, row }) => {
  const { computeAccountEncryptionMigrateKeyFingerprintV1 } = await import('@happier-dev/protocol/account/encryptionKeyFingerprintV1');
  const { default: nacl } = await import('tweetnacl');
  const secret = new Uint8Array(32).fill(23);
  const predecessorKey = deriveAccountMachineKeyFromRecoverySecret(secret);
  const publicKey = nacl.box.keyPair.fromSecretKey(predecessorKey).publicKey;
  const contentKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(publicKey);
  const predecessorOnly = row === 'predecessor' || row === 'restricted-predecessor';
  const restricted = row === 'restricted' || row === 'restricted-predecessor';
  const accountScopedWriteV2At = predecessorOnly ? null : 1;
  const accountMaterial = { type: 'dataKey' as const, machineKey: predecessorKey };
  const contentRoot = deriveAccountContentRootV2(secret);
  const unread = row === 'unread' || row === 'rotated-unread' || row === 'selected';
  const rotated = row === 'rotated' || row === 'rotated-unread' ? await (async () => {
    const { deriveAccountXWingDraft11PublicKey } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    return computeAccountEncryptionMigrateKeyFingerprintV1(await deriveAccountXWingDraft11PublicKey(contentRoot));
  })() : undefined;
  const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
    connections: [
      { v: 1, id: 'pc_saved', source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
        role: 'named', displayName: 'Requester connection', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 },
      { v: 1, id: 'pc_other', source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
        role: 'named', displayName: 'Unrelated connection', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 },
    ],
  });
  const supplied = row === 'supplied' ? ExternalActionRequesterInvocationV1Schema.parse({
    caller: { kind: 'host' }, surface: 'cli', authority: 'present_user', requesterPolicy: {
      actionId, requestId: 'request-1', approvalRequired: false,
      providerDescribe: projectProviderDescribeV1(catalog, { connectionId: 'pc_saved', machineId: 'alice-machine' }),
    },
  }) : undefined;
  const providerRequests: Array<{ method: string | undefined; requester: boolean }> = [];
  const events: string[] = [];
  const target = await home('e2ee', events, { originalOwnAction: actionId, switchedRequesterFingerprint: contentKeyFingerprint,
    switchedRequesterInput: input, restrictedProviderTarget: restricted, rotatedRequesterFingerprint: rotated,
    requesterAccountScopedWriteV2At: accountScopedWriteV2At,
    requesterProviderCatalog: row === 'absent' || restricted || row === 'supplied' ? 'absent'
      : sealProviderConnectionsContentV1({ mode: 'e2ee', catalog,
        material: predecessorOnly ? accountMaterial : { type: 'contentRoot', contentRoot },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At }) }),
    ownExecution: { ok: true, result },
    onProviderRequest: (method, requester) => { providerRequests.push({ method, requester }); events.push('provider-read'); },
  });
  const dispatched = await dispatchOriginalAccountAction({ actionId, input, requestId: 'request-1',
    target: { kind: 'machine', machineId: 'alice-machine' },
    credentials: { token: token(), credentialProvenance: 'stored_session', encryption: rotated
      ? { type: 'rotatedContent', contentRoot, recoveryLocator: nacl.sign.keyPair.fromSeed(secret).publicKey }
      : predecessorOnly ? { ...accountMaterial, publicKey } : { type: 'legacy', secret } },
    serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user', invocation: supplied });
  if (restricted) {
    expect(dispatched).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable', effectAttempted: false,
      failureCause: { phase: 'execution_authorization', nativeErrorReason: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } });
    expect(events).toEqual(['home-authorized']);
    expect(target.readReceived()).toBeUndefined();
    return;
  }
  expect(providerRequests).toEqual(row !== 'selected' && unread || row === 'supplied' ? [] : [{ method: 'GET', requester: true }]);
  if (row === 'saved' || row === 'absent' || row === 'rotated' || row === 'predecessor') expect(events.slice(0, 2)).toEqual(['home-authorized', 'provider-read']);
  if (row === 'absent') {
    expect(dispatched).toMatchObject({ ok: false, errorCode: 'provider_catalog_unavailable', effectAttempted: false,
      details: { status: 'unavailable', reason: 'authority-not-confirmed' } });
    expect(target.readReceived()).toBeUndefined();
    return;
  }
  expect(dispatched).toEqual({ ok: true, result });
  const delivered = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
  const recipient = { authorization: delivered.executionAuthorization, machineId: 'alice-machine',
    installationId: 'alice-installation', installationXWing: installationXWingFixture(target.privateKey), serverIdentityId: homeIdentityId };
  const accountContext = openExternalActionRequesterAccountContextV1({ ...recipient, includeInvocation: true,
    purpose: { kind: 'external_action' } });
  if (unread) {
    // Another person's installation gets the bearer and the one-request transport, never the content root.
    expect(Object.keys(accountContext?.credentials ?? {}).sort()).toEqual(['accountXWingPublicKey', 'token']);
    expect(accountContext?.invocation?.requesterPolicy).toMatchObject({ actionId, requestId: 'request-1' });
    expect(accountContext?.invocation?.requesterPolicy).not.toHaveProperty('providerDescribe');
    expect(accountContext?.invocation?.selectedProviderConnection?.catalog.connections.map(({ id }) => id))
      .toEqual(row === 'selected' ? ['pc_saved'] : undefined);
    expect(delivered.executionAuthorization.invocationTransportKey).toBeDefined();
    return;
  }
  expect(accountContext).toBeNull();
  expect(delivered.executionAuthorization.invocationTransportKey).toBeUndefined();
  const opened = openManagedControllerActionCodecV1({ ...recipient, includeInvocation: true });
  expect(delivered.executionAuthorization.providerDescribeCodec).toBe(true);
  if (delivered.envelope.v !== 2) throw new Error('Expected the encrypted Describe envelope');
  expect(isExternalActionInvocationTransportFrameV2(delivered.envelope.payload.c)).toBe(true);
  expect(openExternalActionRequestV2({ envelope: delivered.envelope, binding: projectExternalActionEncryptionBindingV2(delivered.executionAuthorization.binding),
    material: accountMaterial, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 })).toBeNull();
  const otherInstallation = installationKeyPairFixture(new Uint8Array(32).fill(98));
  expect(openManagedControllerActionCodecV1({ ...recipient, installationXWing: installationXWingFixture(otherInstallation.secretKey) })).toBeNull();
  const policy = opened?.invocation?.requesterPolicy;
  expect(policy).toMatchObject({ actionId, requestId: 'request-1', providerDescribe: { connectionId: 'pc_saved',
    rows: [{ connection: { id: 'pc_saved', displayName: 'Requester connection' } }] } });
  if (supplied) expect(policy).toEqual(supplied.requesterPolicy);
  expect(JSON.stringify(policy)).not.toContain('pc_other');
});

it.each(['current', 'retry', 'history unavailable'] as const)('opens a detached Run list after recovery (%s)', async (variant) => {
  const { EXECUTION_RUN_LIST_ACTION_ID_V1: actionId } = await import('@happier-dev/protocol/actions/actionIds');
  const { deriveScopedWorkProofKeyV1 } = await import('@happier-dev/protocol/crypto/keyDerivation');
  const { verifyScopedWorkProofsV1 } = await import('@happier-dev/protocol/crypto/accountKeyProofV1');
  const { bindStoredCredentialRecoveryHistory } = await import('@/api/client/storedCredentialRecoveryHistory');
  const { createRotatedRecoveryAccountFixture } = await import('../../../ui/sources/dev/testkit/fixtures/rotatedRecoveryAccount');
  const accountId = 'bob';
  const previousSecret = new Uint8Array(32).fill(20);
  const currentSecret = new Uint8Array(32).fill(23);
  const recovery = await createRotatedRecoveryAccountFixture({ homeId: homeIdentityId, accountId, previousSecret, currentSecret });
  const currentRoot = deriveAccountContentRootV2(currentSecret);
  const previousRoot = deriveAccountContentRootV2(previousSecret);
  const input = { sessionId: null };
  const run = { runId: 'current-run', callId: 'call', sidechainId: 'sidechain', intent: 'agent',
    backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'default', status: 'succeeded',
    retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', startedAtMs: 1 };
  const result = { runs: [run, { ...run, runId: 'predecessor-run' }] };
  const first = variant === 'current' ? { runs: [run] } : { runs: [run], runsOmittedForProof: 1 };
  const replies: ActionExecuteResult[] = [{ ok: true, result: first }, { ok: true, result }];
  const target = await home('e2ee', [], { originalOwnAction: actionId, switchedRequesterInput: input,
    switchedRequesterFingerprint: recovery.currentness.contentKeyFingerprint,
    rotatedRequesterFingerprint: recovery.currentness.rotatedContentKeyFingerprint,
    requesterAccountScopedWriteV2At: 1, ownExecution: () => replies.shift()! });
  const credentials = { token: token(), credentialProvenance: 'stored_session' as const,
    encryption: { type: 'rotatedContent' as const, contentRoot: currentRoot, recoveryLocator: recovery.locator } };
  const loadHistory = vi.fn(async () => {
    if (variant === 'history unavailable') throw new Error('Recovery history is offline');
    return { legacyContentKey: deriveAccountMachineKeyFromRecoverySecret(previousSecret), predecessorContentRoots: [previousRoot.slice()] };
  });
  bindStoredCredentialRecoveryHistory(credentials, async () => homeIdentityId, loadHistory);
  const outcome = await dispatchOriginalAccountAction({ actionId, input, requestId: 'request-1',
    target: { kind: 'machine', machineId: 'alice-machine' }, credentials,
    serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user' });
  expect(loadHistory).toHaveBeenCalledTimes(variant === 'current' ? 0 : 1);
  if (variant === 'history unavailable') {
    expect(outcome).toMatchObject({ ok: false, error: 'Recovery history is offline', effectAttempted: false });
    expect(replies).toHaveLength(1);
    return;
  }
  expect(outcome).toEqual({ ok: true, result: variant === 'current' ? first : result });
  const { executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
  const installationId = 'alice-installation';
  const recipient = { authorization: executionAuthorization, includeInvocation: true as const,
    machineId: 'alice-machine', installationId, serverIdentityId: homeIdentityId,
    installationXWing: installationXWingFixture(target.privateKey) };
  const managed = openManagedControllerActionCodecV1(recipient);
  const opened = managed ?? openExternalActionRequesterAccountContextV1({ ...recipient, purpose: { kind: 'external_action' } });
  expect(opened).not.toBeNull();
  const proof = opened?.guestWorkProof;
  expect(proof?.proofs, JSON.stringify({
    managed: Boolean(managed), responseBound: Boolean(executionAuthorization?.invocationTransportKey),
    target: executionAuthorization?.binding.target.kind, mode: executionAuthorization?.binding.accountEncryptionMode,
    foreign: executionAuthorization?.binding.accountId !== executionAuthorization?.binding.custodianAccountId,
  })).toHaveLength(variant === 'current' ? 1 : 2);
  if (!proof) throw new Error('Expected the sealed Run proofs');
  const scope = { homeId: homeIdentityId, accountId, installationId };
  const roots = variant === 'current' ? [currentRoot] : [currentRoot, previousRoot];
  expect(roots.map((root, index) => verifyScopedWorkProofsV1({
    request: proof.request, proofs: [proof.proofs[index]!], key: deriveScopedWorkProofKeyV1(root, scope),
  }))).toEqual(roots.map(() => true));
});

it('lets an own Workflow read, send to and stop its keyed Run on another Account’s computer', async () => {
  const { EXECUTION_RUN_GET_ACTION_ID_V1, EXECUTION_RUN_SEND_ACTION_ID_V1, EXECUTION_RUN_STOP_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
  const { deriveScopedWorkProofKeyV1 } = await import('@happier-dev/protocol/crypto/keyDerivation');
  const { ExecutionRunHostBridge } = await import('@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge');
  const { projectExecutionRunGetResponse } = await import('@/agent/runtime/bridges/executionRun/publicState');
  const { createRetainedRunRestartState } = await import('@/agent/runtime/bridges/executionRun/testkit/retainedRunRestartState.testkit');
  type ExecutionRunState = import('@/agent/runtime/bridges/executionRun/executionRunTypes').ExecutionRunState;
  const { createCliMachineActionTransport } = await import('@/session/actions/cliActionDeps/machineTransport');
  const input = { sessionId: null, runId: 'workflow-guest-run' };
  const secret = new Uint8Array(32).fill(23);
  const credentials: StoredCredentials = { token: token(), credentialProvenance: 'stored_session',
    encryption: { type: 'legacy', secret } };
  const key = deriveScopedWorkProofKeyV1(deriveAccountContentRootV2(secret), {
    homeId: homeIdentityId, accountId: 'bob', installationId: 'alice-installation',
  });
  const manager = new ExecutionRunHostBridge({ parentProvider: 'test.agent', cwd: process.cwd(), sendAcp: async () => {},
    runtimeAccountId: 'alice' });
  onTestFinished(async () => { await manager.dispose(); });
  const requester = { serverId: 'home', accountId: 'bob', machineId: 'alice-machine', installationId: 'alice-installation' };
  const run = { ...createRetainedRunRestartState(process.cwd(), null, 'ephemeral'), runId: input.runId,
    requesterWorkAttributionV1: requester, guestWorkKey: encodeBase64(key) };
  (manager as unknown as { runs: Map<string, ExecutionRunState> }).runs.set(run.runId, run);
  for (const actionId of [EXECUTION_RUN_GET_ACTION_ID_V1, EXECUTION_RUN_SEND_ACTION_ID_V1, EXECUTION_RUN_STOP_ACTION_ID_V1]) {
    const actionInput = actionId === EXECUTION_RUN_SEND_ACTION_ID_V1 ? { ...input, message: 'Continue the task.' } : input;
    const receiver = await createSignedFixtureInstallation();
    const target = await home('e2ee', [], {
      originalOwnAction: actionId, custodianAccountId: 'alice',
      machineAccessClass: 'restricted', publishedMachineContent: true, sessionsWithoutSignIn: true,
      switchedRequesterInput: actionInput,
      switchedRequesterFingerprint: createLegacyAccountEncryptionCurrentnessFixture({ secret }).contentKeyFingerprint,
      scopedInstallation: { installation: { ...receiver.installation, accessClass: 'restricted' }, opener: receiver.opener },
      ownExecution: async () => {
        const { executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
        expect(executionAuthorization?.binding).toMatchObject({ accountId: 'bob', custodianAccountId: 'alice' });
        const recipient = { authorization: executionAuthorization, includeInvocation: true as const,
          machineId: 'alice-machine', installationId: 'alice-installation', serverIdentityId: homeIdentityId,
          installationXWing: receiver.opener };
        const opened = await openManagedControllerActionCodecV1(recipient);
        expect(opened?.invocation?.authority).toBe('account_automation');
        const admittedRun = await manager.getForRequest(input.runId, null, requester, { scopedWorkProof: opened?.guestWorkProof ?? null });
        if (!admittedRun) return { ok: false, errorCode: 'execution_run_not_found', error: 'Run unavailable' };
        if (actionId === EXECUTION_RUN_STOP_ACTION_ID_V1) {
          return { ok: true, result: await manager.stop(input.runId, admittedRun) };
        }
        if (typeof actionInput.message === 'string') {
          return { ok: true, result: await manager.send(input.runId, { message: actionInput.message, admittedRun }) };
        }
        return { ok: true, result: await projectExecutionRunGetResponse(admittedRun, {}, manager) };
      },
    });
    const ctx = { surface: 'agent' as const, authority: 'account_automation' as const, actionRequestId: 'request-1',
      actionCaller: { kind: 'workflowRun' as const, runId: 'own-workflow',
        authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const } } };
    const transport = createCliMachineActionTransport({ credentials, serverId: 'home', serverIdentityId: homeIdentityId,
      serverHttpBaseUrl: target.url, machineActionDirectTargetTransport: { machineId: 'bob-machine',
        invoke: async () => { throw new Error('Expected the foreign Run route'); } } });
    const result = await transport.dispatchOriginalAccountMachineAction({ actionId, machineId: 'alice-machine', input: actionInput,
      context: ctx, foreignTargetOnly: 'run_content' });
    const expected = actionId === EXECUTION_RUN_GET_ACTION_ID_V1
      ? { run: { runId: input.runId, status: 'running' } }
      : actionId === EXECUTION_RUN_SEND_ACTION_ID_V1
        ? { ok: false, errorCode: 'execution_run_not_allowed' } : { ok: true, status: 'cancelled' };
    expect(result, `${actionId}: ${result.ok ? 'ok' : result.errorCode}`).toMatchObject({ ok: true, result: expected });
  }
  expect(manager.get(input.runId)?.status).toBe('cancelled');
});

const savedModel = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: 'pc_saved', modelId: 'model-a' };
const batchJob = { status: 'success', batch: { id: 'batch-1', state: 'in_progress', model: 'model-a', endpoint: '/v1/responses',
  requestCounts: { total: 1, completed: 0, failed: 0 } } };
const requesterProviderActions = [
  { name: 'usage refresh', actionId: 'providers.usage.refresh', input: {}, result: { status: 'success', sources: [] } },
  { name: 'binding status', actionId: 'providers.binding.status', input: { agentTargetKey: savedModel.agentTargetKey,
    selection: { v: 1, updatedAt: 1, ref: savedModel }, launchBinding: { v: 1, connectionId: 'pc_saved',
      contributionKey: null, connectionRevision: 1, protocol: 'openai-responses', materialization: 'spawnEnv', compatibilityFingerprint: 'compatible',
      bindingSecurityFingerprint: 'binding', displaySnapshot: { providerName: 'DeepSeek',
        connectionName: 'Requester connection', connectionRole: 'named', connectionDisplayNameMode: 'custom' } } }, result: { status: 'current' } },
  { name: 'Batch submit', actionId: 'providers.batch.submit', result: batchJob,
    input: { batch: { operation: 'submit', endpoint: '/v1/responses', model: 'model-a', requests: [{ customId: 'one', body: { input: 'hi' } }] } } },
  { name: 'Batch status', actionId: 'providers.batch.status', input: { batch: { operation: 'status', batchId: 'batch-1' } }, result: batchJob },
  { name: 'Batch results', actionId: 'providers.batch.results', input: { batch: { operation: 'results', batchId: 'batch-1' } },
    result: { status: 'success', results: { rows: [], nextCursor: null } } },
  { name: 'Batch cancel', actionId: 'providers.batch.cancel', input: { batch: { operation: 'cancel', batchId: 'batch-1' } }, result: batchJob },
  { name: 'enabling', actionId: 'providers.connections.enabled.set',
    result: { status: 'error', error: { v: 1, code: 'provider_endpoint_unavailable', connectionId: 'pc_saved', machineId: 'alice-machine' } },
    input: { action: 'setEnabled', scope: 'machine', enabled: true } },
  { name: 'model list', actionId: 'providers.models.list', input: {},
    result: { status: 'success', connectionId: 'pc_saved', catalogObserved: false, models: [] } },
  { name: 'model refresh', actionId: 'providers.models.refresh', input: { forceRefresh: true },
    result: { status: 'success', connectionId: 'pc_saved', catalogObserved: true, models: [] } },
  { name: 'model load', actionId: 'providers.models.load', input: { action: 'load', modelId: 'model-a' }, result: { status: 'loaded', source: 'requested' } },
  { name: 'Probe', actionId: 'providers.probe', input: {}, result: { status: 'not_supported' } },
] as const;
/** Test in the form for a new Provider: the form itself is the whole connection. */
const unsavedProbe = { name: 'Probe before saving', actionId: 'providers.probe', result: { status: 'not_supported' }, input: {
  kind: 'draft', draftConnectionId: 'pc_unsaved', savedSecretId: formatSharedSavedSecretRefV1('guest-key'), template: { v: 1, name: 'Mine', catalog: { source: 'probe', manualModelPolicy: 'allowed',
        probes: [{ endpointTemplateId: 'openai', path: '/models', parser: 'openai-models' }] },
      credential: { kind: 'apiKey', slotId: 'apiKey', required: true, transports: [{ id: 'bearer', protocols: ['openai-chat'], uses: ['probe', 'runtime'],
        destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } }] },
      endpointTemplates: [{ id: 'openai', protocol: 'openai-chat', baseUrl: 'http://127.0.0.1:8080/v1',
        capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }] } } } as const;

it.each([...requesterProviderActions.flatMap(action => (['before enabling', 'enabled', 'enabled with an unreadable key', 'plain Account'] as const)
  .map(state => ({ ...action, state }))), { ...unsavedProbe, state: 'before enabling' as const }, { ...unsavedProbe, state: 'plain Account' as const }])('brings the guest’s own connection for $name on another person’s computer: $state', async ({ actionId, input: operand, result, state }) => {
  const keyValue = 'guest-only-provider-key';
  const mode = state === 'plain Account' ? 'plain' as const : 'e2ee' as const;
  const { default: nacl } = await import('tweetnacl');
  const { computeAccountEncryptionMigrateKeyFingerprintV1 } = await import('@happier-dev/protocol/account/encryptionKeyFingerprintV1');
  const secret = new Uint8Array(32).fill(23);
  const recipientContentPublicKey = nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret)).publicKey;
  const randomBytes = (size: number) => crypto.getRandomValues(new Uint8Array(size));
  const connection = { v: 1, id: 'pc_saved', source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
    role: 'named', displayName: 'Requester connection', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 };
  const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
    connections: [connection, { ...connection, id: 'pc_other', displayName: 'Unrelated connection' }],
    // "All my computers" is not consent for another person's computer.
    accountGrants: [{ v: 1, connectionId: 'pc_saved', connectionSecurityFingerprint: 'connection', confirmedAt: 1 }],
    machineGrants: state === 'before enabling' ? [] : [{ v: 1, connectionId: 'pc_saved', machineId: 'alice-machine',
      connectionSecurityFingerprint: 'connection', endpointSetFingerprint: 'endpoints', confirmedAt: 1 }],
    secretBindingsByConnectionId: { pc_saved: { account: { apiKey: formatSharedSavedSecretRefV1('guest-key') } },
      pc_other: { account: { apiKey: formatSharedSavedSecretRefV1('unrelated-key') } } },
  });
  const requesterSavedSecrets = { resources: state === 'enabled with an unreadable key' ? [] : ['guest-key', 'unrelated-key'].map(resourceId => {
    const resourceDataKey = randomBytes(32);
    return { resourceId, encryptionMode: 'e2ee' as const,
      recipientEnvelope: sealLegacySavedSecretResourceRecipientEnvelopeFixtureV1({ resourceDataKey, recipientContentPublicKey, randomBytes }),
      storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee', resourceDataKey, randomBytes,
        content: { v: 1, kind: 'apiKey', name: resourceId, value: resourceId === 'guest-key' ? keyValue : 'unrelated-value' } }),
      entry: { ref: formatSharedSavedSecretRefV1(resourceId), name: resourceId, source: 'shared_resource' as const, relationship: 'owner' as const,
        kind: 'apiKey' as const, ownerAccountId: 'bob', revision: 1, materialStatus: 'ready' as const,
        capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } };
  }) };
  const unsaved = 'draftConnectionId' in operand;
  const input = { machineId: 'alice-machine', ...(actionId === 'providers.binding.status' || unsaved ? {} : { connectionId: 'pc_saved' }), ...operand };
  const events: string[] = [];
  const logs = [vi.spyOn(logger, 'warnLocalFile'), vi.spyOn(logger, 'debug'), vi.spyOn(logger, 'warn')];
  const target = await home(mode, events, { originalOwnAction: actionId, switchedRequesterInput: input,
    ...(mode === 'e2ee' ? { requesterAccountScopedWriteV2At: 1, requesterSavedSecrets,
      switchedRequesterFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(recipientContentPublicKey),
      requesterProviderCatalog: sealProviderConnectionsContentV1({ mode: 'e2ee', catalog,
        material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) }) } : { requesterProviderCatalog: 'absent' as const }),
    ownExecution: { ok: true, result },
    onProviderRequest: () => { events.push('provider-read'); },
    onSavedSecretRequest: ids => { events.push(`key-read:${ids.join(',')}`); },
  });
  const dispatched = await dispatchOriginalAccountAction({ actionId, input, requestId: 'request-1',
    target: { kind: 'machine', machineId: 'alice-machine' }, foreignTargetOnly: true,
    credentials: { token: token(), credentialProvenance: 'stored_session', encryption: mode === 'e2ee' ? { type: 'legacy', secret } : null },
    serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user' });
  const logged = JSON.stringify(logs.map(log => log.mock.calls));
  logs.forEach(log => log.mockRestore());
  expect(dispatched).toEqual({ ok: true, result });
  const delivered = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
  const opened = openExternalActionRequesterAccountContextV1({ authorization: delivered.executionAuthorization, includeInvocation: true,
    purpose: { kind: 'external_action' }, machineId: 'alice-machine', installationId: 'alice-installation',
    installationXWing: installationXWingFixture(target.privateKey), serverIdentityId: homeIdentityId });
  // What reaches the friend's computer opens neither the guest's Settings nor another key.
  expect(Object.keys(opened?.credentials ?? {}).sort()).toEqual(mode === 'e2ee' ? ['accountXWingPublicKey', 'token'] : ['token']);
  const selected = opened?.invocation?.selectedProviderConnection;
  const reads = events.filter(event => event.startsWith('key-read') || event === 'provider-read' || event === 'home-authorized');
  if (mode === 'plain') {
    // A plain Account keeps no secret from its own sign-in: the computer reads the guest's rows with it.
    expect(selected).toBeUndefined();
    expect(reads.filter(event => event !== 'home-authorized')).toEqual([]);
  } else {
    // Pressing Test for that computer is the consent an unsaved Provider needs.
    const keyTravels = unsaved || state === 'enabled';
    expect(selected?.catalog.connections.map(({ id }) => id)).toEqual([unsaved ? 'pc_unsaved' : 'pc_saved']);
    expect(selected?.catalog.accountGrants).toEqual([]);
    expect(selected?.credentials).toEqual(state === 'before enabling' && !unsaved ? undefined : keyTravels
      ? [{ ref: formatSharedSavedSecretRefV1('guest-key'), value: keyValue }] : []);
    expect(reads).toEqual(['home-authorized', 'provider-read', ...(state === 'before enabling' && !unsaved ? [] : ['key-read:guest-key'])]);
  }
  // Home relays a sealed packet: the key is in no readable part of it, no result and no log.
  for (const readable of [JSON.stringify(delivered), JSON.stringify(dispatched), logged]) {
    expect(readable).not.toContain(keyValue);
    expect(readable).not.toContain('unrelated-value');
  }
});

it.each([...(['e2ee', 'plain'] as const).flatMap(mode => [
  ...(['enabling', 'switching off', 'binding status', 'model list'] as const).map(name => ({ mode, name, signIn: 'account' as const, askFirst: false })),
  { mode, name: 'switching off' as const, signIn: 'terminal' as const, askFirst: false },
]), { mode: 'plain' as const, name: 'switching off' as const, signIn: 'terminal' as const, askFirst: true },
])('runs $name from a $mode guest’s own terminal as that guest ($signIn sign-in, asks first: $askFirst)', async ({ mode, name, signIn, askFirst }) => {
  await withConfiguredDaemonTestHome({ prefix: 'guest-terminal-provider-' }, async () => {
    resetActiveAccountSettingsSnapshotForTests();
    resetInMemoryAccountSettingsContextForTests();
    const { default: nacl } = await import('tweetnacl');
    const { computeAccountEncryptionMigrateKeyFingerprintV1 } = await import('@happier-dev/protocol/account/encryptionKeyFingerprintV1');
    const secret = new Uint8Array(32).fill(23);
    const contentRoot = deriveAccountContentRootV2(secret);
    const publicKey = nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret)).publicKey;
    const machineGrant = { v: 1 as const, connectionId: 'pc_saved', machineId: 'alice-machine',
      connectionSecurityFingerprint: 'connection', endpointSetFingerprint: 'endpoints', confirmedAt: 1 };
    const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [
      { v: 1, id: 'pc_saved', source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
        role: 'named', displayName: 'Requester connection', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
      machineGrants: name === 'switching off' ? [machineGrant] : [] });
    const enabled = { status: 'success', action: 'setEnabled', connection: DaemonProviderConnectionViewV1Schema.parse({ connectionId: 'pc_saved',
      contributionKey: 'happier.provider.deepseek/deepseek', displayName: 'Requester connection', providerName: 'DeepSeek', icon: null, role: 'named',
      displayNameMode: 'custom', sourceStatus: 'available', probeCapability: 'catalog', manualModelPolicy: 'allowed', compatibility: [],
      grants: { accountEnabled: false, enabledMachineIds: ['alice-machine'] }, credential: null, endpoints: [], scope: 'machine', authorized: true,
      authorizationError: null, revision: 1, runtime: { health: 'not_checked', modelCount: null, checkedAt: null } }) };
    const action = requesterProviderActions.find(candidate => candidate.name === (name === 'switching off' ? 'enabling' : name))!;
    const { actionId } = action;
    const input = { machineId: 'alice-machine', ...(actionId === 'providers.binding.status' ? {} : { connectionId: 'pc_saved' }), ...action.input,
      ...(name === 'switching off' ? { enabled: false } : {}) };
    const events: string[] = [];
    const writes: unknown[] = [];
    const approvals = fastify();
    if (askFirst) {
      registerPlainArtifactRoutes(approvals, 'bob');
      await approvals.ready();
    }
    const target = await home(mode, events, { originalOwnAction: actionId, switchedRequesterInput: input, authenticationKind: signIn,
      ...(askFirst ? { artifacts: approvals } : {}),
      requesterProviderCatalog: sealProviderConnectionsContentV1(mode === 'plain' ? { mode, catalog, material: null, writePolicy: admitAccountWritePolicy({ mode }) }
        : { mode, catalog, material: { type: 'contentRoot', contentRoot }, writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: 1 }) }),
      ...(mode === 'e2ee' ? { requesterAccountScopedWriteV2At: 1,
        switchedRequesterFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publicKey) } : {}),
      ownExecution: { ok: true, result: actionId === 'providers.connections.enabled.set' ? { ...enabled, machineGrant } : action.result },
      onProviderCatalogWrite: body => { writes.push(body); },
    });
    // As the `actions invoke` command with its `--machine-id`.
    const command = name === 'switching off';
    const executor = createCliActionExecutorFromCredentials({ serverId: 'home', ...(command ? { externalActionClient: true } : {}), serverApiUrl: target.url, serverIdentityId: homeIdentityId,
      credentials: { token: token(signIn), credentialProvenance: 'stored_session', encryption: mode === 'plain' ? null
        : signIn === 'account' ? { type: 'legacy', secret }
          : { type: 'dataKey', publicKey, machineKey: deriveAccountMachineKeyFromRecoverySecret(secret), contentRoot } },
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1,
        ...(askFirst ? { actions: { [actionId]: { approvalRequiredSurfaces: ['cli'] } } } : {}) }), getAccountSettings: () => accountSettingsParse({}) },
      resolveServerFeaturesSnapshot: async () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
        features: { providers: { enabled: true } }, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeIdentityId } } }) }),
    });
    const result = await executor.execute(actionId, input, { surface: 'cli', actionCaller: { kind: 'host' },
      // The command itself names no authority; the paired sign-in has to settle it.
      ...(signIn === 'account' ? { authority: 'present_user' as const } : {}),
      ...(command ? { externalActionTarget: { kind: 'machine', machineId: 'alice-machine' } as const } : {}),
      serverId: 'home', serverIdentityId: homeIdentityId, actionRequestId: 'request-1' });
    const savedCatalog = () => {
      expect(writes).toHaveLength(1);
      const { content } = ProviderConnectionsRowMutationV1Schema.parse(writes[0]);
      return openProviderConnectionsContentV1({ mode, content, material: mode === 'plain' ? null : { type: 'contentRoot', contentRoot } });
    };
    if (askFirst) {
      // The saved answer of the person wins over their typed command, and nothing changes before they decide.
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', actionId } });
      expect(target.readReceived()).toBeUndefined();
      expect(writes).toEqual([]);
      return;
    }
    if (name === 'switching off') {
      // The friend's computer holds neither the guest's Provider list nor their Settings, so it is not asked.
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'success', action: 'setEnabled' } });
      expect(target.readReceived()).toBeUndefined();
      expect(savedCatalog()).toMatchObject({ status: 'opened', catalog: { connections: [{ id: 'pc_saved' }], machineGrants: [] } });
      return;
    }
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: actionId === 'providers.connections.enabled.set' ? enabled : action.result });
    const delivered = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    // The friend's computer runs it for the guest, never as its own person.
    expect(delivered.executionAuthorization.binding).toMatchObject({ actionId, accountId: 'bob', custodianAccountId: 'alice', admittedMachineRole: 'use' });
    if (name !== 'enabling') return expect(writes).toEqual([]);
    // The computer resolved the grant. The guest's own terminal saves it, in the guest's own catalog.
    expect(savedCatalog()).toMatchObject({ status: 'opened', catalog: { connections: [{ id: 'pc_saved' }], machineGrants: [machineGrant] } });
  });
});

it('prints a command that turns the guest’s own Provider on for another person’s computer', async () => {
  await withConfiguredDaemonTestHome({ prefix: 'guest-printed-command-' }, async () => {
    const { createProviderErrorV1 } = await import('@happier-dev/protocol/providers/errors');
    const { routeProviderCliActions } = await import('@/cli/commands/providers/actionDependencies');
    const { handleProvidersCliCommand } = await import('@/cli/commands/providers');
    const machineGrant = { v: 1 as const, connectionId: 'pc_saved', machineId: 'alice-machine',
      connectionSecurityFingerprint: 'connection', endpointSetFingerprint: 'endpoints', confirmedAt: 1 };
    const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [
      { v: 1, id: 'pc_saved', source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
        role: 'named', displayName: 'Requester connection', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }] });
    const connection = DaemonProviderConnectionViewV1Schema.parse({ connectionId: 'pc_saved',
      contributionKey: 'happier.provider.deepseek/deepseek', displayName: 'Requester connection', providerName: 'DeepSeek', icon: null, role: 'named',
      displayNameMode: 'custom', sourceStatus: 'available', probeCapability: 'catalog', manualModelPolicy: 'allowed', compatibility: [],
      grants: { accountEnabled: false, enabledMachineIds: [] }, credential: null, endpoints: [], scope: 'machine', authorized: false,
      authorizationError: null, revision: 1, runtime: { health: 'not_checked', modelCount: null, checkedAt: null } });
    // What the friend's computer answers to each Action; everything on the guest's side is real.
    const answers: Partial<Record<string, unknown>> = {
      'providers.connections.describe': { status: 'success', connections: [connection], available: [], availableTruncated: false,
        discoveryCandidates: [], diagnostics: [], diagnosticsTruncated: false },
      'providers.models.list': { status: 'error', error: createProviderErrorV1('provider_not_enabled_on_machine', { connectionId: 'pc_saved', machineId: 'alice-machine' }) },
      'providers.connections.enabled.set': { status: 'success', action: 'setEnabled', machineGrant,
        connection: { ...connection, authorized: true, grants: { ...connection.grants, enabledMachineIds: ['alice-machine'] } } },
    };
    const writes: unknown[] = [];
    const credentials: StoredCredentials = { token: token(), encryption: null, credentialProvenance: 'stored_session' };
    const unused = async () => { throw new Error('Not part of these commands'); };
    const deps = routeProviderCliActions({ assertProvidersFeatureEnabled: () => {}, allocateConnectionId: () => 'pc_unused',
      loadSnapshot: async () => ({ accountSettings: {}, machineId: 'bob-machine', registry: { providersByContributionKey: new Map() } }),
      readJsonFile: unused, prompt: unused, promptSecret: unused, createSavedSecret: unused }, async (actionId, input) => {
      const target = await home('plain', [], { originalOwnAction: actionId, switchedRequesterInput: input,
        requesterProviderCatalog: sealProviderConnectionsContentV1({ mode: 'plain', catalog, material: null, writePolicy: admitAccountWritePolicy({ mode: 'plain' }) }),
        ownExecution: { ok: true, result: answers[actionId] }, onProviderCatalogWrite: body => { writes.push(body); } });
      return createCliActionExecutorFromCredentials({ serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId, credentials,
        actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }), getAccountSettings: () => accountSettingsParse({}) },
        resolveServerFeaturesSnapshot: async () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
          features: { providers: { enabled: true } }, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeIdentityId } } }) }),
      }).execute(actionId, input, { surface: 'cli', actionRequestId: 'request-1' });
    });
    const run = async (args: string[]) => {
      const output = captureConsoleJsonOutput();
      const priorExitCode = process.exitCode;
      try {
        await handleProvidersCliCommand({ args: [...args, '--json'], rawArgv: [...args, '--json'], terminalRuntime: null }, async () => deps);
        return output.json() as { ok: boolean; error?: { message: string }; data?: unknown };
      } finally { output.restore(); process.exitCode = priorExitCode; }
    };

    const refused = await run(['providers', 'models', 'pc_saved', '--machine', 'alice-machine']);
    const command = /"happier (providers enable [^"]+)"/.exec(refused.error?.message ?? '')?.[1];
    expect(command, JSON.stringify(refused)).toBeDefined();
    const enabled = await run(command!.split(' '));
    expect(enabled, JSON.stringify(enabled)).toMatchObject({ ok: true, data: { connectionId: 'pc_saved', machineId: 'alice-machine', scope: 'machine' } });
    // The guest's own list now holds the friend's computer.
    expect(writes).toHaveLength(1);
    const { content } = ProviderConnectionsRowMutationV1Schema.parse(writes[0]);
    expect(openProviderConnectionsContentV1({ mode: 'plain', content, material: null })).toMatchObject({
      status: 'opened', catalog: { machineGrants: [machineGrant] } });
  });
});

it.each([
  ['plain', 'providers'], ['e2ee', 'providers'], ['plain', 'actions'], ['e2ee', 'actions'],
  ['plain', 'generated'], ['e2ee', 'generated'],
] as const)('enables a guest Provider from their signed-in %s CLI using %s on a restricted Machine', async (mode, command) => {
  await withConfiguredDaemonTestHome({ prefix: 'guest-restricted-provider-' }, async () => {
    const { routeProviderCliActions } = await import('@/cli/commands/providers/actionDependencies');
    const { handleProvidersCliCommand } = await import('@/cli/commands/providers');
    const { default: nacl } = await import('tweetnacl');
    const { computeAccountEncryptionMigrateKeyFingerprintV1 } = await import('@happier-dev/protocol/account/encryptionKeyFingerprintV1');
    const secret = new Uint8Array(32).fill(23);
    const publicKey = nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret)).publicKey;
    const contentRoot = deriveAccountContentRootV2(secret);
    const material = mode === 'plain' ? null : { type: 'contentRoot' as const, contentRoot };
    const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
      connections: [{ v: 1, id: 'pc_saved', source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
        role: 'named', displayName: 'Requester connection', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
    });
    const requesterProviderCatalog = mode === 'plain'
      ? sealProviderConnectionsContentV1({ mode, catalog, material: null, writePolicy: admitAccountWritePolicy({ mode }) })
      : sealProviderConnectionsContentV1({ mode, catalog, material: { type: 'contentRoot', contentRoot },
        writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: 1 }) });
    const credentials: StoredCredentials = { token: token(), encryption: mode === 'plain' ? null : { type: 'legacy', secret },
      credentialProvenance: 'stored_session' };
    const events: string[] = [];
    const writes: unknown[] = [];
    const targets: Awaited<ReturnType<typeof home>>[] = [];
    const createExecutor = async (actionId: ActionId, input: unknown, options?: Parameters<typeof createCliActionExecutorFromCredentials>[0]) => {
      const target = await home(mode, events, { originalOwnAction: actionId, switchedRequesterInput: input,
        restrictedProviderTarget: true, requesterProviderCatalog, ...(mode === 'e2ee' ? { requesterAccountScopedWriteV2At: 1,
          switchedRequesterFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publicKey) } : {}),
        onProviderCatalogWrite: body => { writes.push(body); },
      });
      targets.push(target);
      return { target, executor: createCliActionExecutorFromCredentials({ ...options, serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId, credentials,
        actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }), getAccountSettings: () => accountSettingsParse({}) },
        resolveServerFeaturesSnapshot: async () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
          features: { providers: { enabled: true } }, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeIdentityId } } }) }),
      }) };
    };
    const runWithHome = async <T>(url: string, run: () => Promise<T>): Promise<T> =>
      await withConfiguredDaemonTestHome({ prefix: 'guest-restricted-provider-home-',
        env: { HAPPIER_SERVER_URL: url, HAPPIER_WEBAPP_URL: url },
      }, async () => {
        resetActiveAccountSettingsSnapshotForTests();
        resetInMemoryAccountSettingsContextForTests();
        return await run();
      });
    const output = captureConsoleJsonOutput();
    const previousExitCode = process.exitCode;
    try {
      if (command !== 'providers') {
        const actionId = 'providers.connections.enabled.set';
        const input = { action: 'setEnabled', scope: 'machine', connectionId: 'pc_saved', enabled: true };
        const { target } = await createExecutor(actionId, { ...input, machineId: 'alice-machine' });
        const invocation = ['--request-id', 'request-1', '--machine-id', 'alice-machine', '--input-json', JSON.stringify(input), '--json'];
        await runWithHome(target.url, async () => {
          const deps = {
            readCredentialsFn: async () => credentials,
            createExecutorFn: (options: Parameters<typeof createCliActionExecutorFromCredentials>[0]) =>
              createCliActionExecutorFromCredentials({ ...options, serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId, credentials,
                actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }), getAccountSettings: () => accountSettingsParse({}) },
                resolveServerFeaturesSnapshot: async () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
                  features: { providers: { enabled: true } }, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeIdentityId } } }) }),
              }),
          };
          if (command === 'actions') return handleActionsCommand(['invoke', actionId, ...invocation], deps);
          const { resolveAdmittedActionCliCommand } = await import('@/cli/commandRegistry');
          const { runCompiledActionCliCommand } = await import('@/cli/actions/executeCommand');
          const argv = ['providers', 'connections', 'enabled', 'set', ...invocation.slice(2)];
          const compiled = await resolveAdmittedActionCliCommand(argv);
          expect(compiled?.spec.id).toBe(actionId);
          await runCompiledActionCliCommand({ command: compiled!, argv, deps });
        });
      } else {
        const unused = async () => { throw new Error('Not part of this command'); };
        const deps = routeProviderCliActions({ assertProvidersFeatureEnabled: () => {}, allocateConnectionId: () => 'pc_unused',
          loadSnapshot: async () => ({ accountSettings: {}, machineId: 'bob-machine', registry: { providersByContributionKey: new Map() } }),
          readJsonFile: unused, prompt: unused, promptSecret: unused, createSavedSecret: unused,
        }, async (actionId, input) => {
          const { target, executor } = await createExecutor(actionId, input);
          return runWithHome(target.url, () => executor.execute(actionId, input,
            { surface: 'cli', authority: 'present_user', actionRequestId: 'request-1' }));
        });
        const args = ['providers', 'enable', 'pc_saved', '--machine', 'alice-machine', '--json'];
        await handleProvidersCliCommand({ args, rawArgv: args, terminalRuntime: null }, async () => deps);
      }
      const result = output.json();
      expect(result, JSON.stringify({ result, events })).toMatchObject({ ok: true });
    } finally {
      output.restore();
      process.exitCode = previousExitCode;
    }
    expect(events).toContain('home-authorized');
    expect(targets.map(target => target.readReceived())).toEqual(targets.map(() => undefined));
    expect(writes).toHaveLength(1);
    const { content, expectedRevision } = ProviderConnectionsRowMutationV1Schema.parse(writes[0]);
    expect(expectedRevision).toBe(1);
    expect(openProviderConnectionsContentV1({ mode, content, material })).toMatchObject({
      status: 'opened', catalog: { connections: [{ id: 'pc_saved' }], machineGrants: [{ connectionId: 'pc_saved', machineId: 'alice-machine' }] },
    });
  });
});

it('reopens a switched foreign Deploy approval and signed native child on the original installation', async () => {
  const machineId = 'alice-machine';
  const serverId = 'home';
  const actionId = 'deployments.deploy';
  const target = { kind: 'machine', machineId } as const;
  const actionInput = { serverId: homeIdentityId, environmentId: 'staging', targetLinkId: 'runtime',
    expectedRevision: 1, expectedTargetLinkRevision: 1, requestKey: 'deploy-request',
    contentArtifactId: 'candidate-private-sentinel', contentHeaderVersion: 1, contentBodyVersion: 1 };
  const binding = { serverIdentityId: homeIdentityId, accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 7 },
    actionId, requestId: actionInput.requestKey, target } as const;
  const randomBytes = (size: number) => crypto.getRandomValues(new Uint8Array(size));
  const transport = prepareRecipientSealedExternalActionTransportV2({ foreignCustodian: true, accountEncryptionMode: 'e2ee' }, randomBytes);
  if (!transport) throw new Error('Expected switched invocation framing');
  const envelope = sealExternalActionRequestV2({ binding, ...transport, input: actionInput, randomBytes,
    projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
  await withConfiguredDaemonTestHome({ prefix: 'foreign-deploy-replay-' }, async () => {
    const installation = await readOrCreateInstallationIdentity();
    const requestEnvelopeDigest = computeExternalActionRequestEnvelopeDigestV1(envelope);
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-deploy-root', binding: {
      ...binding, deploymentChildRoot: true, machineId, installationId: installation.installationId,
      custodianAccountId: 'alice', admittedMachineRole: 'manage', accountEncryptionMode: 'e2ee',
      requestEnvelopeDigest, environmentId: actionInput.environmentId,
      deploymentCandidatePublication: createDeploymentCandidatePublicationV1({ ...binding, requestEnvelopeDigest,
        environmentId: actionInput.environmentId, source: { id: 'source', revision: 1 } }),
      ...(envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
    } });
    const credentials = await encodeRequesterCredentials({ token: token(), encryption: { type: 'legacy', secret: new Uint8Array(32).fill(23) } });
    const sealed = sealExternalActionRequesterAccountContextV1({ authorization, credentials, randomBytes,
      ...await readOwnInstallationRecipient(installation), purpose: { kind: 'external_action' },
      transportMaterial: transport.material });
    const { requesterAccountContext: _transient, ...root } = sealed;
    const approvalOrigin = buildApprovalExecutionOriginV1({ actionId, input: actionInput, admittedInput: actionInput, targetSessionId: null,
      context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId, serverIdentityId: homeIdentityId, runtimeAccountId: 'bob', actionRequestId: envelope.requestId,
        externalActionTarget: target, externalActionExecutionAuthorization: root, originalActionEnvelope: envelope,
        signExternalActionApprovalInput: ({ actionId, input, target, authorization }) => signExternalActionApprovalInputV1({
          authorizationToken: authorization.token, actionId, input, target, privateKey: installation.privateKey }),
      } });
    if (!approvalOrigin) throw new Error('Expected the signed Deploy origin to persist');
    const encodedOrigin = JSON.stringify(approvalOrigin);
    expect(encodedOrigin).not.toContain(credentials.token);
    expect(encodedOrigin).not.toContain('contentRoot');
    expect(encodedOrigin).not.toContain(actionInput.contentArtifactId);
    expect(encodedOrigin).not.toContain(encodeBase64(transport.material.machineKey));
    const persisted = ApprovalExecutionOriginV1Schema.parse(JSON.parse(encodedOrigin));
    expect(persisted.externalActionExecutionAuthorization).toHaveProperty('invocationTransportKey');
    const durableRoot = persisted.externalActionExecutionAuthorization!;
    const prepare = createDaemonApprovalExecutionAuthorizationPreparer({ receivingCustody: testAccountActionCustody, machineId, serverId,
      serverBaseUrl: 'https://fixture.home.test', daemonWorkSignal: new AbortController().signal,
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId: homeIdentityId }),
    });
    const prepared = await prepare({ authorization: durableRoot, originalActionEnvelope: persisted.originalActionEnvelope });
    expect(prepared).not.toBeNull();
    if (!prepared) throw new Error('Expected cold approval to reopen the admitted encrypted Deploy');
    const child = { v: 1, kind: 'build', actionId, machineId,
      installationId: installation.installationId, deploymentId: 'deploy', actionOperationId: 'operation', input: actionInput } as const;
    const routing = projectDeploymentChildRoutingV1(child);
    const method = `${machineId}:${RPC_METHODS.DAEMON_DEPLOYMENT_CHILD}`;
    const rpc = createExternalActionSourceMachineRpcExecution({ authorization: prepared.authorization, target,
      effectActionId: actionId, sourceMachineId: machineId, sourceInstallationId: installation.installationId,
      method, requestId: 'child-rpc', params: child, deploymentChildRouting: routing, privateKey: installation.privateKey });
    expect(rpc).not.toBeNull();
    if (!rpc) throw new Error('Expected signed build child');
    expect(verifyExternalActionMachineRpcRequestV1({ authorizationToken: rpc.authorization.token, effectActionId: rpc.effectActionId,
      installationId: rpc.installationId, target, method, params: child, deploymentChildRouting: routing,
      requestId: 'child-rpc', event: SOCKET_RPC_EVENTS.CALL, publicKey: readInstallationMlDsa65PublicKey(installation), signature: rpc.machineSignature })).toBe(true);
    const reviewed = { authorization: prepared.authorization, envelope: persisted.originalActionEnvelope,
      actionId, machineId, params: child };
    await expect(readReviewedDeploymentChildRoot(reviewed)).resolves.toEqual({ actionId, input: actionInput });
    const onRefused = vi.fn();
    await expect(readReviewedDeploymentChildRoot({ ...reviewed, onRefused,
      envelope: { ...envelope, payload: { ...envelope.payload, c: `${envelope.payload.c}x` } } })).resolves.toBeNull();
    expect(onRefused).toHaveBeenLastCalledWith('root_binding_mismatch');
    await withConfiguredDaemonTestHome({ prefix: 'foreign-deploy-wrong-installation-' }, async () => {
      await readOrCreateInstallationIdentity();
      const authenticated = retainVerifiedExternalActionRequester({ authorization: durableRoot, isCurrent: async () => true });
      await expect(readReviewedDeploymentChildRoot({ ...reviewed, authorization: authenticated, onRefused })).resolves.toBeNull();
      expect(onRefused).toHaveBeenLastCalledWith('root_encryption_unavailable');
    });
    const approval = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'system' }, actionId, actionArgs: actionInput, summary: 'Deploy', executionOriginV1: persisted });
    const settled = settleApprovalRequestReplayInputs(approval);
    expect(settled.executionOriginV1).not.toHaveProperty('originalActionEnvelope');
    expect(settled.executionOriginV1.externalActionExecutionAuthorization).not.toHaveProperty('invocationTransportKey');
    await prepared.dispose?.();
  });
});

// No consent step is not admission: the ordinary access owner still refuses
// the next request once the custodian withdraws the member's grant.
it('seals for a Use member with a current grant and refuses the next request after the grant is withdrawn', async () => {
  const events: string[] = [];
  let withdrawn = false;
  const target = await home('plain', events, { originalOwnAction: 'machines.services.logs.read',
    authenticationKind: 'account', accessWithdrawn: () => withdrawn, ownExecution: { ok: true, result: { kind: 'page',
      page: { sourceRevision: 'generation', text: 'fixture log', nextCursor: null, truncated: false } } } });
  const credentials: StoredCredentials = { token: token(), encryption: null, credentialProvenance: 'stored_session' };
  const read = (requestId: string) => dispatchOriginalAccountAction({ actionId: 'machines.services.logs.read',
    input: { serverId: 'home', machineId: 'alice-machine', serviceId: 'service' },
    requestId, target: { kind: 'machine', machineId: 'alice-machine' }, credentials,
    serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user',
    invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user' } });
  expect(await read('request-1')).toMatchObject({ ok: true });
  expect(events.filter(event => event === 'dispatch')).toHaveLength(1);
  withdrawn = true;
  expect(await read('request-2')).toMatchObject({ ok: false, errorCode: 'access_denied' });
  expect(events.filter(event => event === 'dispatch')).toHaveLength(1);
});
it('seals requester credentials for shared service watch effects with no consent step', async () => {
  const events: string[] = [];
  const target = await home('plain', events, { originalOwnAction: 'machines.services.unwatch', authenticationKind: 'terminal' });
  const execution = await dispatchOriginalAccountAction({ actionId: 'machines.services.unwatch',
    input: { serverId: 'home', machineId: 'alice-machine', watchId: 'watch', expectedRevision: 'revision' },
    requestId: 'request-1', target: { kind: 'machine', machineId: 'alice-machine' },
    credentials: { token: token('terminal'), encryption: null, credentialProvenance: 'stored_session' },
    serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user',
    invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user' } });
  expect(execution).not.toMatchObject({ errorCode: 'requester_credential_disclosure_required' });
  expect(events).toContain('dispatch');
});
it('requires installed requester custody for private deployment observation reads', () => {
  expect(requiresOriginalAccountMachineActionProof('deployments.observation.get', {
    serverId: 'home', environmentId: 'environment', targetLinkId: 'runtime',
  })).toBe(true);
});

// QUERY: an own-local CLI must not skip Home for a database operation on a deployment target. Only the
// Home-minted root carries the deployment read admission that the data-role secret launch spends.
it('routes a deployment database operation through Home admission even on the daemon\'s own Machine', () => {
  const statement = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
  const targets = parseQualifiedPluginActionId(DATABASE_TARGETS_LIST_ACTION_ID_V1);
  if (!statement || !targets) throw new Error('Expected canonical database Action identities');
  const environment = { serverId: 'home', projectSourceId: 'source', environmentId: 'environment' };
  const target = { kind: 'deployment_service', environment, deploymentId: 'deployment', targetLinkId: 'runtime',
    serviceId: 'database', database: 'app' };
  expect(requiresOriginalAccountMachineActionProof('action.invoke', { action: statement, input: {
    operation: 'statement.run', target, mode: 'read', statement: { sql: 'SELECT 1', parameters: [] } } })).toBe(true);
  // The Environment listing reads private deployment metadata before choosing a data target.
  expect(requiresOriginalAccountMachineActionProof('action.invoke', { action: targets, input: {
    scope: { kind: 'environment', environment } } })).toBe(true);
  // An unrelated plugin Action keeps its local root.
  expect(requiresOriginalAccountMachineActionProof('action.invoke', { action: { pluginId: 'happier.example', localId: 'echo' },
    input: { target } })).toBe(false);
});

it.each(['cli', 'ui'] as const)('enrolls real failure observers after admitted Link without Project requester authority (%s)', async surface => {
  const endpoint = 'https://link-observer-content.test';
  await withConfiguredDaemonTestHome({ prefix: 'link-observer-replay-' }, async () => runWithServerHttpBaseUrl(endpoint, async () => {
    const serverId = configuration.activeServerId;
    const installation = await readOrCreateInstallationIdentity();
    const credentials: StoredCredentials = { token: token(), encryption: null, credentialProvenance: 'stored_session' };
    const app = fastify();
    const requests: { path: string; status: number }[] = [];
    app.addHook('onResponse', async (request, reply) => { requests.push({ path: request.url, status: reply.statusCode }); });
    const phaseLog = vi.spyOn(logger, 'warnLocalFile');
    const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
    const channel = await createRequesterCurrentnessSocketHarness();
    const accountFeatures = registerAccountHomeHttp(app, { accountId: 'bob', serverId: homeIdentityId });
    const features = FeaturesResponseSchema.parse({ ...accountFeatures, features: { ...accountFeatures.features,
      automations: { enabled: true }, workflows: { enabled: true } } });
    vi.stubGlobal('fetch', async () => Response.json(features));
    const artifacts = registerPlainArtifactRoutes(app, 'bob');
    for (const action of ['account.plugins.availability.intent.read', 'account.plugins.availability.intents.list'] as const) {
      const path = PluginAvailabilityActionHttpPathsV1[action];
      app.post(path, async request => readBundledPluginAvailabilityHttpFixture(path, request.body));
    }
    const environment = createDeploymentEnvironmentDetailV1();
    environment.environment.serverId = homeIdentityId;
    environment.environment.owner = { kind: 'account', accountId: 'bob' };
    environment.environment.controllerMachineId = 'machine';
    artifacts.seed(environment.environment.contentArtifactId,
      encodePlainArtifactStoredContent({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: environment.content.name }),
      encodePlainArtifactStoredContent({ body: JSON.stringify(environment.content) }));
    const link = createDeploymentTargetLinkHeaderV1({ environmentId: environment.environment.id, role: 'runtime',
      targetKind: 'platform', machines: [], members: [], state: 'configured', activeDeploymentId: undefined,
      source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.cloudflare', localId: 'pages' } } });
    environment.environment.runtimeTargetLinkId = link.id;
    const principal = { kind: 'account', accountId: 'bob', purpose: {
      consumer: { pluginId: 'happier.deploy.cloudflare', localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
      target: { kind: 'account', account: { service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'provider' } } };
    artifacts.seed(link.contentArtifactId,
      encodePlainArtifactStoredContent({ kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Runtime' }),
      encodePlainArtifactStoredContent({ body: JSON.stringify({ credentialPrincipal: principal,
        providerIdentity: { providerAccountId: 'organization', providerResourceId: 'project', providerEnvironment: 'production' },
        providerEnvironment: { kind: 'native', selection: { kind: 'production' } } }) }));
    app.get(`/v1/deployments/environments/${environment.environment.id}`, async () => ({
      ok: true, environment: environment.environment, targetLinks: [link] }));
    const input = { environmentId: environment.environment.id, role: 'runtime' as const, source: link.source };
    const envelope = { v: 1 as const, requestId: `observer-${surface}`, target: { kind: 'machine' as const, machineId: 'machine' }, input };
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-link-root', binding: {
      accountId: 'bob', custodianAccountId: 'bob', authentication: { kind: 'account', tokenEpoch: 7 },
      accountEncryptionMode: 'plain', serverIdentityId: homeIdentityId, machineId: 'machine', installationId: installation.installationId,
      actionId: 'deployments.targets.link', requestId: envelope.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      target: { kind: 'machine', machineId: 'machine' },
      deploymentLinkAdmission: { environmentId: environment.environment.id, owner: environment.environment.owner },
    } });
    // The network Home verifies this fixture's already-admitted root. Keep its
    // wire schema and actual installation signature; requester preparation stays real.
    const verifyPath = bindExternalActionExecutionAuthorizationVerifyHttpPathV1(root.binding.actionId);
    app.post(verifyPath, async request => {
      const body = ExternalActionExecutionAuthorizationVerifyRequestV1Schema.parse(request.body);
      expect(request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(root.token);
      const signature = request.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
      expect(typeof signature === 'string' && verifyExternalActionMachineRequestV1({
        authorizationToken: root.token, effectActionId: root.binding.actionId, target: root.binding.target,
        installationId: installation.installationId, requestId: root.binding.requestId, method: 'POST', path: verifyPath,
        body, publicKey: new Uint8Array(Buffer.from(readInstallationMlDsa65PublicKey(installation), 'base64url')), signature,
      })).toBe(true);
      return { ok: true };
    });
      const persisted = new Map<string, AutomationDefinitionDetail>();
      app.get('/v3/automations', async () => AutomationDefinitionListResponseSchema.parse({
        automations: [...persisted.values()].map(row => {
          const { executionRecipe: _recipe, observationOnly: _observation, templateCiphertext: _legacy, triggers, ...summary } = row;
          return { ...summary, triggers: triggers.map(trigger => {
            if (trigger.kind !== 'pluginEvent') throw new Error('Expected receipt Event fixture');
            const { triggerDefinitionEnvelope: _private, ...visible } = trigger;
            return visible;
          }) };
        }), nextCursor: null,
      }));
      app.post('/v3/automations/query', async () => ({ automations: [...persisted.values()], nextCursor: null }));
      // Home's Automation HTTP persistence is the boundary. The native writer,
      // trigger envelope codec and setup handler remain production implementations.
      const storedTrigger = (automationId: string, item: ReturnType<typeof AutomationDefinitionCreateRequestSchema.parse>['triggers'][number], revision: number) => {
        const trigger = item.trigger;
        if (trigger.kind !== 'pluginEvent' || trigger.observationTransport.kind !== 'checkpointedPull')
          throw new Error('Expected checkpointed receipt Event');
        const sourceSelectorId = 'sourceSelectorId' in trigger ? trigger.sourceSelectorId : crypto.randomUUID();
        const binding = { v: 1 as const, automationId, triggerId: item.triggerId, triggerRevision: revision, triggerKind: 'pluginEvent' as const,
          eventRef: trigger.eventRef, sourceSelectorId };
        const envelope = 'triggerDefinitionEnvelope' in trigger ? trigger.triggerDefinitionEnvelope
          : sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', binding, definition: {
            v: 1, sourceInstanceId: trigger.sourceInstanceId, sourceConfig: trigger.sourceConfig,
            displayLabel: trigger.displayLabel, filter: trigger.filter, maximumObservationAgeMs: trigger.maximumObservationAgeMs } });
        return { id: item.triggerId, revision, kind: 'pluginEvent', enabled: trigger.enabled,
          createdAt: 1, updatedAt: 1, eventRef: trigger.eventRef, sourceSelectorId, sourceContractVersion: 1,
          observation: { kind: 'checkpointedPull', watcher: { ...trigger.observationTransport.watcherMaterializationRef,
            machineInstallationId: installation.installationId } }, sourceStatus: null, sourceCatalogStatus: null,
          triggerDefinitionEnvelope: typeof envelope === 'string' ? envelope : JSON.stringify(envelope) };
      };
      app.post('/v3/automations', async request => {
        const input = AutomationDefinitionCreateRequestSchema.parse(request.body);
        const row = AutomationDefinitionDetailSchema.parse({ id: input.automationId, name: input.name,
          description: null, enabled: input.enabled, targetType: null, existingSessionId: null, templateVersion: 1,
          lastRunAt: null, createdAt: 1, updatedAt: 1, workflowDefinitionId: null, scopeSessionId: null,
          observationOnly: input.observationOnly, assignments: [],
          triggers: input.triggers.map(item => storedTrigger(input.automationId, item, 0)) });
        persisted.set(row.id, row); return row;
      });
      app.get<{ Params: { id: string } }>('/v3/automations/:id', async (request, reply) =>
        persisted.get(request.params.id) ?? reply.code(404).send({ error: 'not_found' }));
      app.put<{ Params: { id: string } }>('/v3/automations/:id', async request => {
        const input = AutomationDefinitionReconcileRequestSchema.parse(request.body);
        const row = persisted.get(request.params.id);
        if (!row) throw new Error('Expected existing observation-only Automation');
        const next = AutomationDefinitionDetailSchema.parse({ ...row, name: input.name, enabled: input.enabled,
          templateVersion: row.templateVersion + 1, observationOnly: { ...row.observationOnly, templateVersion: row.templateVersion + 1 },
          triggers: input.triggers.map(item => {
            if (item.kind === 'new') return storedTrigger(row.id, item, 0);
            const retained = row.triggers.find(trigger => trigger.id === item.triggerId);
            if (!retained) throw new Error('Expected retained receipt trigger');
            if (item.trigger) return storedTrigger(row.id, { triggerId: item.triggerId,
              trigger: { ...item.trigger, enabled: item.enabled ?? retained.enabled } }, retained.revision + 1);
            return { ...retained, enabled: item.enabled ?? retained.enabled,
              revision: retained.revision + (item.enabled === undefined ? 0 : 1),
              ...(item.triggerDefinitionEnvelope ? { triggerDefinitionEnvelope: JSON.stringify(item.triggerDefinitionEnvelope) } : {}) };
          }) });
        persisted.set(row.id, next); return next;
      });
    const daemonWork = new AbortController();
    // The installed receiver binds deployment deps to the portable Home it observed (execution.ts deploymentHomeId).
    const native = createRequesterBoundDeploymentActionDeps({ credentials, serverId: homeIdentityId, serverHttpBaseUrl: endpoint, machineId: 'machine',
      resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }) });
    const requesterExecutor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...native });
    // Durable approval roots have no private ports. Reacquire them through the
    // same installed Account and replay owners that execute a real Link approval.
    const prepare = createDaemonApprovalExecutionAuthorizationPreparer({ receivingCustody: testAccountActionCustody, machineId: 'machine', serverId,
      serverBaseUrl: endpoint, daemonWorkSignal: daemonWork.signal,
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: homeIdentityId }),
      prepareRequesterAccountContext: request => prepareInstalledRequesterAccountActionContext({ ...request,
        purpose: { kind: 'external_action' }, machineId: 'machine', serverId,
        serverHttpBaseUrl: endpoint, ownCredentials: credentials,
        resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: homeIdentityId }),
        createExecutor: () => requesterExecutor }),
    });
    let prepared: Awaited<ReturnType<typeof prepare>> = null;
    try {
      prepared = await prepare({ authorization: root, originalActionEnvelope: envelope });
      const phases = phaseLog.mock.calls.flatMap(([tag, detail]) => tag === '[external-action-phase]'
        && detail && typeof detail === 'object' && 'phase' in detail ? [detail.phase] : []);
      expect(prepared, JSON.stringify({ phases, requests })).not.toBeNull();
      if (!prepared) throw new Error('Expected restored Link approval custody');
      const authorization = prepared.authorization;
      const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
        pluginIds: [DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed.pluginId, 'happier.deploy.cloudflare'],
        resolveCurrentMachineId: () => 'machine',
        externalActionHomeBinding: { serverId, serverIdentityId: homeIdentityId,
          externalActionMachineInstallationId: installation.installationId,
          externalActionMachineRequestPrivateKey: installation.privateKey },
        scopedActionRuntime: { credentials, actionsSettingsProvider: {
          getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }), getAccountSettings: () => ({}) } },
      } });
      try {
        // Receipt Events are declarations, not subscription registrations. Demand
        // their declared setup Actions through the daemon's executable owner.
        const setupDemands = Object.values(DEPLOYMENT_RECEIPT_EVENT_REFS_V1).map(ref => {
          const declared = runtime.registry.contributes.automationEligibleEvents?.find(candidate =>
            candidate.event.identity.pluginId === ref.pluginId && candidate.event.identity.localId === ref.localId);
          if (!declared) throw new Error('Expected the bundled receipt Event declaration');
          return { ...declared.event.automation.source.setupActionRef, family: 'actions' as const };
        });
        const activation = await runtime.registry.activateContributionsOnDemand(setupDemands);
        expect(activation, JSON.stringify(activation)).toEqual(expect.arrayContaining([
          expect.objectContaining({ pluginId: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed.pluginId }),
        ]));
        expect(runtime.registry.resolveCurrentPluginMaterializationRef?.(DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed.pluginId))
          .toMatchObject({ machineId: 'machine', pluginId: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed.pluginId });
        const acquire = () => runtime.controller.acquireRuntimeRegistry();
        const executor = createActionExecutor({ ...createCliActionDeps({ token: credentials.token, credentials, serverId,
          serverHttpBaseUrl: endpoint, sessionId: '',
          resolveServerFeaturesSnapshot: () => fetchServerFeaturesSnapshot({ serverUrl: endpoint, token: credentials.token }) }),
          invokeContributedAction: createCommittedContributedActionInvoker({ acquireRuntimeRegistryLease: acquire }) });
        const context: ActionExecutorContext = { surface, authority: 'account_automation', actionCaller: { kind: 'host' },
          runtimeAccountId: 'bob', serverId, serverIdentityId: homeIdentityId, actionRequestId: root.binding.requestId,
          originalActionEnvelope: envelope, externalActionTarget: root.binding.target,
          externalActionExecutionAuthorization: authorization,
          signExternalActionApprovalInput: prepared.signExternalActionApprovalInput };
        const readers = createDaemonDeploymentActionDeps({ credentials, serverId: homeIdentityId, serverHttpBaseUrl: endpoint,
          machineId: 'machine', resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }) });
        const enrollment = createPlatformFailureEnrollmentForHost({ serverId: homeIdentityId, machineId: 'machine',
          acquirePluginRuntimeRegistryLease: acquire, readEnvironment: readers.readDeploymentEnvironment });
        const plan = await enrollment.prepare(input, context);
        if (!plan) throw new Error('Expected installed receipt Event enrollment plan');
        context.hostReviewedChild = createHostReviewedChildPortV1({ actionId: root.binding.actionId, input,
          context, plan, execute: (input, childContext, actionId) => executor.execute(actionId, input, childContext) });
        const linked = { ok: true as const, environmentId: environment.environment.id,
          revision: environment.environment.revision, targetLinkId: link.id, targetLinkRevision: link.revision };
        const completed = await enrollment.completeLink(linked, input, context);
        expect(completed, JSON.stringify({ completed, requests })).toMatchObject({ ...linked, failureObserver: { status: 'enrolled',
          sources: expect.arrayContaining(Object.values(DEPLOYMENT_RECEIPT_EVENT_REFS_V1).map(eventRef => ({
            automationId: expect.any(String), triggerId: expect.any(String), eventRef,
            sourceInstanceId: expect.any(String), filter: null, pendingObservation: { periodMs: 1000 } }))) } });
        const triggers = [...persisted.values()].flatMap(row => row.triggers.map(trigger => ({ row, trigger })));
        expect(triggers).toHaveLength(2);
        for (const { row, trigger } of triggers) {
          if (trigger.kind !== 'pluginEvent') throw new Error('Expected persisted receipt Event');
          const opened = openAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, triggerKind: 'pluginEvent', automationId: row.id, triggerId: trigger.id, triggerRevision: trigger.revision,
              eventRef: trigger.eventRef, sourceSelectorId: trigger.sourceSelectorId },
            envelope: JSON.parse(trigger.triggerDefinitionEnvelope) });
          expect(opened).toMatchObject({ kind: 'available', definition: { sourceConfig: { environmentId: environment.environment.id,
            targetLinkId: link.id, credentialPrincipal: principal } } });
        }
      } finally { await runtime.dispose(); }
    } finally { daemonWork.abort(); await prepared?.dispose?.(); await channel.close(); restore(); await app.close(); phaseLog.mockRestore(); vi.unstubAllGlobals(); }
  }));
});

it('keeps nested Link observation on its admitted native reader after rebuilding requester HTTP ports', async () => {
  const credentials: StoredCredentials = { token: token(), encryption: null, credentialProvenance: 'stored_session' };
  const host = { credentials, serverId: 'home', serverHttpBaseUrl: 'https://link-observer.test', machineId: 'machine',
    resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' } as const) };
  // The installed receiver binds deployment deps to the portable Home; the executor names it from the profile spelling.
  const native = createDaemonDeploymentActionDeps({ ...host, serverId: homeIdentityId,
    runtime: createOwnServerDeploymentRuntimeForHost({ ...host, serverId: homeIdentityId,
      acquirePluginRuntimeRegistryLease: async () => { throw new Error('Observation never acquires native execution'); } }) });
  const requesterExecutor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...native });
  const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-link-root', binding: {
    accountId: 'bob', custodianAccountId: 'bob', authentication: { kind: 'account', tokenEpoch: 7 },
    accountEncryptionMode: 'plain', serverIdentityId: homeIdentityId, machineId: 'machine', installationId: 'installation',
    actionId: 'deployments.targets.link', requestId: 'link-observer', requestEnvelopeDigest: 'a'.repeat(43),
    target: { kind: 'machine', machineId: 'machine' },
  } });
  Object.defineProperty(root, 'requesterAccountExecutor', { value: requesterExecutor, enumerable: false });
  // Only Home metadata is substituted. Projection, default CLI routing, Action
  // dispatch and the native observation/environment readers all stay real.
  const http = vi.spyOn(axios, 'request').mockResolvedValue({ status: 200,
    data: { ok: false, error: 'deployment_access_denied' } });
  try {
    const keys = new Uint8Array(32).fill(19);
    const privateKey = installationKeyPairFixture(keys).secretKey;
    const projected = await projectExternalActionRequesterHttpAuthorization({ authorization: root,
      serverId: host.serverId, serverIdentityId: homeIdentityId, serverHttpBaseUrl: host.serverHttpBaseUrl,
      target: root.binding.target, installationId: 'installation', privateKey, rootAdmitted: true });
    if (!projected) throw new Error('Expected admitted Link HTTP projection');
    const deps = createCliActionDeps({ token: credentials.token, credentials, serverId: host.serverId,
      serverHttpBaseUrl: host.serverHttpBaseUrl, sessionId: '' });
    // A signed root's input names the portable Home (deploymentHomeAdmission); the profile spelling is refused.
    const input = { serverId: homeIdentityId, environmentId: 'environment', targetLinkId: 'link' };
    const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: host.serverId, serverIdentityId: homeIdentityId,
      actionCaller: { kind: 'host' as const }, runtimeAccountId: 'bob', externalActionTarget: root.binding.target,
      externalActionExecutionAuthorization: projected };
    Object.defineProperty(root, 'requesterHttpProjection', { value: projected.requesterHttpProjection, enumerable: false });
    await expect(requesterExecutor.execute('deployments.observation.get', input,
      { ...context, externalActionExecutionAuthorization: root }))
      .resolves.toMatchObject({ ok: false, errorCode: 'deployment_access_denied' });
    await expect(deps.deploymentAction('deployments.observation.get', input,
      { ...context, externalActionExecutionAuthorization: root }))
      .resolves.toMatchObject({ ok: false, errorCode: 'deployment_access_denied' });
    // The readable refusal proves the native reader reached Home. A missing
    // executor instead asks storage to execute the transportless private Action.
    await expect(deps.deploymentAction('deployments.observation.get', input, context))
      .resolves.toMatchObject({ ok: false, errorCode: 'deployment_access_denied' });
  } finally { http.mockRestore(); }
});
it('projects a runtime plugin caller into private custody without losing admitted identity or upgrading authority', () => {
  const materialization = PluginMachineMaterializationRefV1Schema.parse({ pluginId: 'example.platform',
    machineId: 'machine-a', materializationId: 'materialization-a' });
  const caller = resolvePluginActionCaller({ plugin: { id: 'example.platform' },
    contribution: { id: 'observer', qualifiedId: 'example.platform/observer' }, occurrenceId: 'observer-occurrence',
    sourceCustody: { kind: 'development', registeredRootId: 'platform-source' },
    resolveCurrentPluginMaterializationRef: () => materialization });
  if (!caller) throw new Error('Expected a real admitted plugin caller');
  const invocation = readExternalActionRequesterInvocation({ surface: 'plugin', authority: 'account_automation', actionCaller: caller });
  expect(invocation).toMatchObject({ surface: 'plugin', authority: 'account_automation', caller: {
    kind: 'plugin', pluginId: 'example.platform', contributionLocalId: 'observer', occurrenceId: 'observer-occurrence',
    sourceCustody: { kind: 'development', registeredRootId: 'platform-source' }, materialization } });
  expect(invocation?.caller).not.toHaveProperty('contributionQualifiedId');
  expect(readExternalActionRequesterInvocation({ surface: 'plugin', authority: 'present_user', actionCaller: caller })).toBeUndefined();
  expect(readExternalActionRequesterInvocation({ surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } }))
    .toEqual({ surface: 'cli', authority: 'present_user', caller: { kind: 'host' } });
});
it.each([{ refused: false, shared: false }, { refused: true, shared: false }, { refused: false, shared: true }])('keeps detached Review child requester custody and typed Role refusal through ordinary CLI admission (refused: $refused, shared: $shared)', async ({ refused, shared }) => {
  const events: string[] = [];
  const next = { runId: 'next-review-run', callId: 'next-call', sidechainId: 'next-sidechain' };
  const failure = { ok: false as const, errorCode: 'target_unavailable', error: 'Selected Role is unavailable' };
  const target = await home('plain', events, { originalOwnAction: REVIEW_NEW_ROUND_ACTION_ID_V1, custodianAccountId: shared ? 'alice' : 'bob', machineRole: shared ? 'use' : 'manage',
    ownExecution: refused ? failure : { ok: true, result: { ok: true, result: next } } });
  const credentials: StoredCredentials = { token: token(), encryption: null, credentialProvenance: 'stored_session' };
  const genericRpc = vi.spyOn(machineRpc, 'callMachineRpc').mockRejectedValue(new Error('Bare Machine custody cannot prepare this Role'));
  try {
    const deps = createCliActionDeps({ token: credentials.token, credentials, serverId: 'home',
      serverIdentityId: homeIdentityId, serverHttpBaseUrl: target.url, sessionId: '', mode: 'plain', ctx: null });
    const result = await deps.executionRunAction!(null, { runId: 'retained-review-run', actionId: 'review.new_round', input: { fresh: true } }, {
      surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId: 'request-1',
      serverId: 'home', exactMachineId: 'alice-machine', runtimeAccountId: 'bob',
    });
    expect(result, JSON.stringify({ result, events, received: Boolean(target.readReceived()) })).toMatchObject(refused ? failure : { ok: true, result: next });
    const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    expect(received.executionAuthorization?.binding.actionId).toBe(REVIEW_NEW_ROUND_ACTION_ID_V1);
    expect(openExternalActionRequesterAccountContextV1({ authorization: received.executionAuthorization,
      purpose: { kind: 'external_action' }, machineId: 'alice-machine', installationId: 'alice-installation',
      serverIdentityId: homeIdentityId, installationXWing: installationXWingFixture(target.privateKey), includeInvocation: true }))
      .toMatchObject({ credentials: { token: shared ? tokenOnAliceMachine : credentials.token }, invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user' } });
    expect(genericRpc).not.toHaveBeenCalled();
  } finally { genericRpc.mockRestore(); }
});
afterEach(async () => {
  terminal.interactive = true; terminal.answer = 'no'; terminal.prompts = []; terminal.onPrompt = null; process.exitCode = undefined;
  await Promise.all(controlApps.splice(0).map(app => app.close()));
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))));
});

function token(kind: 'account' | 'terminal' = 'account', accountId = 'bob') {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none' })}.${encode({ sub: accountId, tokenEpoch: 7, provenance: {
    v: 1, kind, authority: kind === 'account' ? 'present_user' : 'account_automation',
  } })}.signature`;
}

it.each([{ surface: 'mcp' as const }, { surface: 'cli' as const }])('delivers an agent simulator device operation through the original-Account Machine transport ($surface)', async ({ surface }) => {
  const caller = { kind: 'host' as const };
  const paths: string[] = [];
  // The app sends device operations as whole Actions; agent hosts reuse that
  // transport. Home and the receiving Machine decide; the CLI adds no check.
  const events: string[] = [];
  const operation = { platform: 'ios' as const, deviceId: 'device-1', operation: 'boot' as const };
  const target = await home('plain', events, { originalOwnAction: 'devices.simulator.device.boot', custodianAccountId: 'bob',
    machineRole: 'manage', ownExecution: { ok: true, result: { ok: true } }, onRequestPath: path => { if (path) paths.push(path); } });
  const credentials: StoredCredentials = { token: token(), encryption: null, credentialProvenance: 'stored_session' };
  const genericRpc = vi.spyOn(machineRpc, 'callExactMachineRpc').mockRejectedValue(new Error('Device operations are not Machine RPC'));
  try {
    const deps = createCliActionDeps({ token: credentials.token, credentials, serverId: 'home',
      serverIdentityId: homeIdentityId, serverHttpBaseUrl: target.url, sessionId: '', mode: 'plain', ctx: null });
    const result = await deps.runtimeActionExecute!({ actionId: 'devices.simulator.device.boot', input: operation, context: {
      surface, authority: 'account_automation', actionCaller: caller, actionRequestId: 'request-1', serverId: 'home',
      externalActionTarget: { kind: 'machine', machineId: 'alice-machine' } } });
    expect(result, JSON.stringify({ result, events })).toEqual({ ok: true });
    // Home answered the signed original-Account request for this exact Machine and input.
    expect(paths.some(path => path.startsWith('/v1/actions/'))).toBe(true);
    expect(genericRpc).not.toHaveBeenCalled();
  } finally { genericRpc.mockRestore(); }
});
it('keeps a Session caller off the original-Account route: its invocation contract carries host and Plugin callers only', async () => {
  const events: string[] = [];
  const target = await home('plain', events, { originalOwnAction: 'devices.simulator.device.boot', custodianAccountId: 'bob',
    machineRole: 'manage', ownExecution: { ok: true, result: { ok: true } } });
  const credentials: StoredCredentials = { token: token(), encryption: null, credentialProvenance: 'stored_session' };
  const deps = createCliActionDeps({ token: credentials.token, credentials, serverId: 'home',
    serverIdentityId: homeIdentityId, serverHttpBaseUrl: target.url, sessionId: '', mode: 'plain', ctx: null });
  expect(await deps.runtimeActionExecute!({ actionId: 'devices.simulator.device.boot',
    input: { platform: 'ios', deviceId: 'device-1', operation: 'boot' }, context: {
      surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'session', sessionId: 'agent-session' },
      actionRequestId: 'request-1', serverId: 'home', externalActionTarget: { kind: 'machine', machineId: 'alice-machine' } } }))
    .toEqual(SIMULATOR_ACTION_ROUTE_UNAVAILABLE_RESULT_V1);
  expect(target.readReceived()).toBeUndefined();
});
it('returns the receiving refusal for an agent simulator device operation unchanged', async () => {
  const events: string[] = [];
  const refusal = { ok: false as const, errorCode: 'access_denied', error: 'access_denied' };
  const target = await home('plain', events, { originalOwnAction: 'devices.simulator.device.boot', custodianAccountId: 'bob',
    machineRole: 'manage', ownExecution: refusal });
  const credentials: StoredCredentials = { token: token(), encryption: null, credentialProvenance: 'stored_session' };
  const deps = createCliActionDeps({ token: credentials.token, credentials, serverId: 'home',
    serverIdentityId: homeIdentityId, serverHttpBaseUrl: target.url, sessionId: '', mode: 'plain', ctx: null });
  expect(await deps.runtimeActionExecute!({ actionId: 'devices.simulator.device.boot',
    input: { platform: 'ios', deviceId: 'device-1', operation: 'boot' }, context: {
      surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' }, actionRequestId: 'request-1', serverId: 'home',
      externalActionTarget: { kind: 'machine', machineId: 'alice-machine' } } })).toMatchObject(refusal);
});
it('refuses an agent simulator device operation on a Machine outside the caller\'s admitted inventory before dispatch', async () => {
  const events: string[] = [];
  const target = await home('plain', events, { originalOwnAction: 'devices.simulator.device.boot', custodianAccountId: 'alice',
    machineRole: 'use', ownExecution: { ok: true, result: { ok: true } } });
  const credentials: StoredCredentials = { token: token(), encryption: null, credentialProvenance: 'stored_session' };
  const deps = createCliActionDeps({ token: credentials.token, credentials, serverId: 'home',
    serverIdentityId: homeIdentityId, serverHttpBaseUrl: target.url, sessionId: '', mode: 'plain', ctx: null });
  const result = await deps.runtimeActionExecute!({ actionId: 'devices.simulator.device.boot',
    input: { platform: 'ios', deviceId: 'device-1', operation: 'boot' }, context: {
      surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' }, actionRequestId: 'request-1', serverId: 'home',
      externalActionTarget: { kind: 'machine', machineId: 'unadmitted-machine' } } });
  expect(result, JSON.stringify({ result, events })).toMatchObject({ ok: false });
  expect(target.readReceived()).toBeUndefined();
});
/** A person's Roles as their Home stores them: one written as text, one that uses a library document, and maybe one nobody can open. */
async function createStoredRolesFixture(accountSecret: Uint8Array, unreadable: boolean) {
  const { sealEncryptedDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
  const { artifactReadResponse } = await import('@/testkit/http/artifactHome');
  const nacl = (await import('tweetnacl')).default;
  const accountKey = nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(accountSecret)).publicKey;
  const role = (name: string, instructions: readonly object[]) => ({ name, instructions, runsAs: { kind: 'background_run', intent: 'task' },
    workspaceWrites: 'deny', secondOpinion: 'off', enabled: true });
  const store = (id: string, value: ReturnType<typeof role>, recipientPublicKey = accountKey) => {
    const dataKey = nacl.randomBytes(32);
    const seal = (content: unknown) => encodeBase64(encryptWithDataKey(content, dataKey));
    return { id, ownerAccountId: 'bob', access: 'owner', encryptionMode: 'e2ee', publicAudience: 'none', kind: 'other', kindHint: 'role.v1',
      header: seal({ kind: 'role.v1', name: value.name }), body: seal({ body: JSON.stringify(value) }),
      dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey, recipientPublicKey, randomBytes: nacl.randomBytes })),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  };
  const scout = role('Scout', [{ kind: 'inline', id: 'inline', scope: 'session', text: 'Look around first' }]);
  const rows = [store('own-scout', scout),
    store('own-guide', role('Guide', [{ kind: 'reference', id: 'guide', scope: 'user_prompt', enabled: true, ref: { kind: 'doc', artifactId: 'library-document' } }])),
    ...(unreadable ? [store('own-broken', scout, nacl.box.keyPair().publicKey)] : [])];
  const artifacts = fastify();
  artifacts.get('/v1/artifacts', async request => artifactListResponse(request.url, rows.map(({ body: _body, ...header }) => header)));
  artifacts.post('/v1/artifacts/read', async request => artifactReadResponse(request.body, id => rows.find(row => row.id === id) ?? null).data);
  await artifacts.ready();
  return { artifacts, brought: { changes: { status: 'unavailable' }, own: { status: 'ready', entries: [{ roleId: 'own-scout', role: scout }] },
    leftOut: [{ roleId: 'own-guide', name: 'Guide', reason: 'library_document' }] } };
}

const sharedPoolModel = { kind: 'team_credential_provider_model', teamId: 'lender-team', resourceId: 'lender-account',
  expectedResourceRevision: 3, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'lender-model', deliveryMode: 'brokered' } as const;
function readSharedPoolDiscoveryFixture(value: unknown, service: { pluginId: string; localId: string }, withdrawnPool: boolean) {
  const { application, applications, executionMachineId, resourceIds, teamIds } = TeamCredentialResourceDiscoverInputV1Schema.parse(value);
  expect({ executionMachineId, resourceIds, teamIds }).toEqual({ executionMachineId: 'alice-machine',
    resourceIds: [sharedPoolModel.resourceId], teamIds: [sharedPoolModel.teamId] });
  const pages = (applications ?? (application ? [application] : [])).map(query => ({
    resources: !withdrawnPool && !('kind' in query) && query.protocol === 'openai-responses' ? [{
      id: sharedPoolModel.resourceId, teamId: sharedPoolModel.teamId, resourceRevision: sharedPoolModel.expectedResourceRevision,
      displayName: null, sourceOwnerDisplayName: null, readiness: { kind: 'available' as const }, recoveryAction: null,
      mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered' as const,
      sessionUsePolicy: 'personal_allowed' as const, connectedServiceSelections: [],
      sourcePresentation: { kind: 'connected_service' as const, service },
      providerModels: [{ selection: sharedPoolModel, descriptor: { id: sharedPoolModel.modelId, name: 'Lender model' },
        application: query, sourceRevision: 'current-source', availability: 'available' as const }],
    }] : [], nextCursor: null,
  }));
  return { resources: pages.flatMap(page => page.resources), applicationPages: pages, nextCursor: null, failures: [] };
}

/** What a Home answers bob's device when it opens a directly lent model for the one Run it is about to start. */
async function lentRunModelFixture(secret: Uint8Array, selection: TeamCredentialProviderModelSelectionV1, withdrawn = false,
  { requestId, recipientMode }: Readonly<{ requestId: string; recipientMode: 'plain' | 'e2ee' }> = { requestId: 'request-1', recipientMode: 'e2ee' }) {
  const { computeTeamCredentialSourceMemberKeyV1, createTeamCredentialDirectMaterialOtherV1, createTeamCredentialDirectMaterialStoredV1,
    TeamCredentialDirectMaterialPayloadV1Schema } =
    await import('@happier-dev/protocol/teams/credentials/directMaterialV1');
  const { createXWingDraft11Recipient, loadXWingDraft11 } = await import('@happier-dev/protocol/crypto/xWingDraft11');
  const { deriveAccountXWingSeedV1 } = await import('@happier-dev/protocol/crypto/keyDerivation');
  const { deriveExecutionRunIdFromActionRequestId } = await import('@happier-dev/protocol/execution/runs/runPrimitives');
  const sourceMember = { kind: 'provider_credential_slot' as const, connectionId: ProviderConnectionIdSchema.parse('lender-connection'), credentialSlotId: 'apiKey' };
  const payload = TeamCredentialDirectMaterialPayloadV1Schema.parse({ v: 1, domain: 'happier.team-credential-direct-material',
    homeServerIdentityId: homeIdentityId, teamId: selection.teamId, resourceId: selection.resourceId,
    resourceRevision: selection.expectedResourceRevision, recipientAccountId: 'bob', sourceMember, sourceVersion: 'lender-source',
    material: { kind: 'provider_api_key', value: 'fixture-lent-model-key', runtimeBinding: {
      provider: { identity: { pluginId: 'acme.models', localId: 'models' }, definitionRevision: 1 },
      endpoints: [{ endpointTemplateId: 'responses', normalizedUrl: 'https://provider.test/v1', protocol: 'openai-responses', publicHeaders: {},
        credentialTransport: { id: 'bearer', protocols: ['openai-responses'], uses: ['runtime'],
          destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } } }] } } });
  const stored = recipientMode === 'plain' ? createTeamCredentialDirectMaterialStoredV1({ payload, recipientMode })
    : createTeamCredentialDirectMaterialOtherV1({ payload, kem: await loadXWingDraft11(), randomBytes,
    recipientPublicKey: (await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(secret)))).publicKey });
  const opens: unknown[] = [];
  const directAdmission = { reasoningEffort: { allowedValues: ['low', 'high'], value: 'low' } };
  return { payload, directAdmission, opens, answer: (path: string, body: unknown) => {
    opens.push(body);
    expect(path).toBe(`/v2/teams/${selection.teamId}/credential-resources/${selection.resourceId}/direct-material`);
    expect(body).toMatchObject({ resourceId: selection.resourceId, slot: { kind: 'provider_model' },
      consumer: { kind: 'execution_run', executionRunId: deriveExecutionRunIdFromActionRequestId(requestId), workerMachineId: 'alice-machine' },
      requesterRunStart: { installationId: 'alice-installation', token: expect.any(String) } });
    return withdrawn ? { status: 'unavailable', reason: 'access_removed' } : { status: 'ready', recipientMode, stored,
      admittedResource: { teamId: payload.teamId, directAdmission },
      expected: { homeServerIdentityId: homeIdentityId, teamId: payload.teamId, resourceId: payload.resourceId,
        resourceRevision: payload.resourceRevision, recipientAccountId: 'bob', sourceVersion: payload.sourceVersion,
        sourceMemberKey: computeTeamCredentialSourceMemberKeyV1(sourceMember) } };
  } };
}

async function home(mode: 'plain' | 'e2ee', events: string[], options: {
  mutateRoot?: boolean; custodianAccountId?: string; authenticationKind?: 'account' | 'terminal';
  restrictedSessionBirth?: boolean;
  sessionHelperAccountLoans?: boolean;
  restrictedProfile?: Readonly<{
    installationXWingPublicKey: string;
    read: (url: URL, accepted: boolean) => unknown;
    observeGrants: (body: unknown) => Promise<void>;
  }>;
  /** The Home's answer that this Machine runs the requester's Sessions without their sign-in. */
  sessionsWithoutSignIn?: boolean;
  /** What the Home says this person may do there; null when it says nothing. */
  machineAccessClass?: 'full' | 'restricted' | null;
  /** Home's structural index row for the requester's own Session-start rule. */
  ownActionRule?: unknown;
  ownActionRuleDetail?: unknown;
  encryptedBirth?: Readonly<{
    beforeActionSelection?: readonly { automationId: string; triggerId: string; triggerRevision: number }[];
    installation: NonNullable<ExternalActionExecutionAuthorizationV1['installationRecipient']>;
    requesterFingerprint: string;
    observeBirth: (birth: RestrictedSessionBirthV1, invocation: ExternalActionRequesterInvocationV1 | undefined, helperAdmission: unknown, codingPromptBehavior: unknown) => void;
    /** The Session starts with this Role. */
    roleId?: string;
    /** The Roles the start should bring, when this Home stores some for the person. */
    broughtRoles?: unknown;
    observeEnvelope: (machineEnvelope: string) => Promise<void>;
    installationXWing: InstallationXWingOpenerV1;
  }>;
  omitMachineAccessClass?: boolean;
  /** Home signs an encrypted Review for this other person's Machine. */
  reviewInstallation?: NonNullable<ExternalActionExecutionAuthorizationV1['installationRecipient']>;
  reviewInstallationOpener?: InstallationXWingOpenerV1;
  /** Home binds an encrypted pressed Workflow to the custodian-signed installation. */
  workflowInstallation?: NonNullable<ExternalActionExecutionAuthorizationV1['installationRecipient']>;
  workflowReplay?: unknown;
  readWorkflowReplay?: (runId: string) => unknown;
  wrongWorkflowRunId?: boolean;
  teamPoolDiscovery?: (input: unknown) => TeamCredentialResourceDiscoveryPageV1;
  /** Home's answer when a start opens the model somebody lent this person. */
  lentRunModel?: (path: string, body: unknown) => unknown;
  /** Home marks an encrypted background Run for this other person's Machine. */
  backgroundRunInstallation?: NonNullable<ExternalActionExecutionAuthorizationV1['installationRecipient']>;
  scopedInstallation?: Readonly<{ installation?: NonNullable<ExternalActionExecutionAuthorizationV1['installationRecipient']>;
    opener: InstallationXWingOpenerV1 }>;
  /** The accepted start then failed on the receiving Machine. */
  operationRefused?: boolean;
  teamPick?: Readonly<{ bindings: SessionTeamCredentialBindingIntentListV1; response: 'refused' | 'lost' }>;
  finiteWake?: boolean; accountOwnedFiniteWake?: boolean; finiteAction?: boolean;
  controllerCustodianAccountId?: string; controllerInventoryAbsent?: boolean;
  workflowMachineLeaf?: boolean;
  originalOwnAction?: ActionId; ownExecution?: ActionExecuteResult | (() => ActionExecuteResult | Promise<ActionExecuteResult>); onInventoryRead?: () => void; localDaemon?: boolean;
  contributedInvocationDenied?: boolean;
  machineRole?: 'use' | 'manage';
  ownHttpResponse?: Readonly<{ status: number; body: string }>;
  localDaemonExecution?: ActionExecuteResult;
  existingReviewSession?: boolean | string;
  retireOwnAction?: boolean;
  retireAccountSecurity?: boolean;
  retireSessionAccess?: boolean;
  allowedTerminalSecurity?: boolean;
  authorityCeiling?: 'account_automation';
  beforeEncryptionRead?: () => Promise<void>;
  beforeInventoryRead?: () => Promise<void>;
  beforeAccountSecurityRead?: () => Promise<void>;
  requesterMachineNotices?: Map<string, { value: string; version: number }>;
  onInstalledMachineRead?: () => void;
  installedCustodianAccountId?: string;
  passiveReadDelayMs?: number;
  invalidEncryptionResponse?: boolean;
  inventoryUnavailable?: boolean;
  /** Home stops listing the Machine once the custodian withdraws this member's grant. */
  accessWithdrawn?: () => boolean;
  malformedUnrelatedMachine?: boolean;
  onInventoryResponse?: (path: string, rowCount: number) => void;
  scopedManagedController?: boolean;
  managedEnrollmentAccountId?: string;
  scopedControllerMismatch?: 'parent' | 'installation' | 'resource' | 'account-owned';
  onRequestAuthorization?: (authorization: string | undefined) => void;
  refusedOtherComputerSignIn?: string;
  launchProfile?: Readonly<{ service: { pluginId: string; localId: string }; profileId: string;
    onRead(authorization: string | undefined): void }>;
  prepareSessionDirectory?: (packet: unknown) => unknown;
  onRequestPath?: (path: string | undefined) => void;
  artifacts?: ReturnType<typeof fastify>;
  /** The requester's signed recipient, which Home returns when their encrypted Artifact is sealed. */
  sealCurrentness?: Awaited<ReturnType<typeof createAccountSealCurrentnessFixture>>;
  interruptSealCurrentness?: () => void;
  /** The key the target daemon publishes in its own E2EE content; defaults to the key Home delivers. */
  machineContentInstallationPublicKey?: Uint8Array;
  /** What the person's Account key confirmed for their computers; nothing for a computer it never confirmed. */
  ownComputerSeals?: Partial<Record<'alice-machine' | 'alice-controller', 'full' | 'restricted'>>;
  accountEnrolled?: boolean;
  switchedRequesterFingerprint?: string;
  rotatedRequesterFingerprint?: string;
  requesterAccountScopedWriteV2At?: number | null;
  switchedRequesterInput?: unknown;
  requesterProviderCatalog?: ReturnType<typeof sealProviderConnectionsContentV1> | 'absent';
  /** The requester's own keys, as Home stores them. */
  requesterSavedSecrets?: z.input<typeof SavedSecretResourceMaterialsResponseV1Schema>;
  onSavedSecretRequest?(resourceIds: readonly string[]): void;
  onProviderCatalogWrite?(body: unknown): void;
  restrictedProviderTarget?: boolean;
  onProviderRequest?(method: string | undefined, authenticatedRequester: boolean): void;
  requesterSettingsCiphertext?: string;
  requesterPlainSettings?: { codingPromptBehaviorV1: { v: 1; visualSuggestions: boolean; decisionRequests: boolean } };
  requesterPlainMemorySettings?: { memoryUseInNewBots: boolean; memoryUseInNewSessions: boolean };
  /** Home relays the client's own sealed carrier to an installed receiver. */
  deliverInstallationAction?: (request: z.infer<typeof ExternalActionExecutionAuthorizationRequestV1Schema>) => ReturnType<typeof executeExternalAction>;
  /** Serve the full published Machine row (versioned metadata and daemon state) an own-Account reader opens. */
  publishedMachineContent?: boolean;
} = {}) {
  const seed = new Uint8Array(32).fill(19);
  const installationKeys = installationKeyPairFixture(seed), { publicKey } = installationKeys;
  const controllerSeed = new Uint8Array(32).fill(29);
  const controllerKeys = installationKeyPairFixture(controllerSeed), controllerPublicKey = controllerKeys.publicKey;
  const defaultActionId = options.originalOwnAction ?? (options.finiteWake || options.finiteAction ? 'projects.script.run' : 'agents.models.list');
  const stopCredentials = { token: token('terminal'), encryption: null };
  const stopFields = defaultActionId === 'session.stop' && options.existingReviewSession
    ? buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials: stopCredentials, accountEncryptionMode: 'plain',
      storedContentMode: 'plain', metadata: createTestMetadata({ machineId: 'alice-machine' }), agentState: null }) : null;
  const stopSession = stopFields ? { ...createSessionNotificationContextFixture('existing-session'), active: true,
    encryptionMode: 'plain' as const, metadataLayoutVersion: 1 as const, metadata: stopFields.sharedMetadata.ciphertext,
    ownerMetadata: stopFields.ownerMetadata, agentState: stopFields.agentState } : null;
  let received: unknown;
  const ownExecution = () => typeof options.ownExecution === 'function' ? options.ownExecution() : options.ownExecution;
  let deliveredRoot: ExternalActionExecutionAuthorizationV1 | undefined;
  const retiredRequests: Array<Readonly<{ path: string; authorization: string | undefined; body?: unknown }>> = [];
  const securityPrincipals: Array<Readonly<{ authority: ReturnType<typeof resolveEffectiveCredentialAuthority>; authorization: string | undefined }>> = [];
  const server = createServer(async (request, response) => {
    if (options.artifacts && request.url?.startsWith('/v1/artifacts')) {
      return options.artifacts.routing(request, response);
    }
    const actionId = options.originalOwnAction === 'action.invoke' && request.url?.startsWith('/v1/actions/')
      ? ActionIdSchema.parse(request.url.split('/')[3]) : defaultActionId;
    options.onRequestPath?.(request.url);
    options.onRequestAuthorization?.(request.headers.authorization);
    const respond = (value: unknown) => { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(value)); };
    if ((options.workflowReplay || options.readWorkflowReplay) && request.method === 'POST' && request.url === '/v3/automations/runs/workflow-storage') {
      if (!options.readWorkflowReplay) return respond(options.workflowReplay);
      const { runId } = JSON.parse(await text(request));
      const snapshot = options.readWorkflowReplay(runId);
      if (snapshot) return respond(snapshot);
      response.statusCode = 404;
      return respond({ error: 'run_not_found' });
    }
    if (options.apiToken && request.url === `/v1/actions/${WORKFLOW_RUN_START_ACTION_ID_V1}`) {
      expect(request.headers.authorization).toBe(`Bearer ${options.apiToken}`);
      const { requestId } = JSON.parse(await text(request));
      return respond({ v: 1, actionId: WORKFLOW_RUN_START_ACTION_ID_V1, requestId, execution: {
        ok: false, errorCode: 'present_user_required', error: 'This API token can’t complete this request, so use the signed-in Happier app.',
      } });
    }
    if (request.method === 'POST' && request.url === ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1) {
      if (options.refusedOtherComputerSignIn) {
        response.statusCode = 403;
        return respond({ error: options.refusedOtherComputerSignIn });
      }
      return respond(answerOtherComputerSignIn(`http://fixture${request.url}`, await text(request), request)?.data);
    }
    if (options.teamPoolDiscovery && request.method === 'POST' && request.url === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1) {
      expect(request.headers.authorization).toBe(`Bearer ${token()}`);
      return respond(options.teamPoolDiscovery(JSON.parse(await text(request))));
    }
    if (options.lentRunModel && request.method === 'POST' && request.url?.endsWith('/direct-material')) {
      expect(request.headers.authorization).toBe(`Bearer ${token()}`);
      return respond(options.lentRunModel(request.url, JSON.parse(await text(request))));
    }
    if (options.restrictedProfile && request.url && (request.method === 'GET' || request.url === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`
      || request.url === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read` || request.url === PROJECT_TRUST_MIGRATION_LIST_PATH_V1)) {
      const fixture = options.restrictedProfile.read(new URL(request.url, 'http://fixture'), events.includes('dispatch'));
      if (fixture !== undefined) {
        expect(request.headers.authorization).toBe(`Bearer ${token()}`);
        return respond(fixture);
      }
    }
    // This person has no Projects, unless the case says so above.
    if (request.url === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return respond({ status: 'listed', rows: [], coverage: 'complete' });
    // Nobody chose an account for the Agent in this Home, unless the case says so above.
    if (request.method === 'GET' && request.url === '/v1/account/entity-rows/connected-accounts/purposes') return respond({ status: 'absent' });
    const existingReviewSessionId = typeof options.existingReviewSession === 'string' ? options.existingReviewSession : 'existing-session';
    if (options.existingReviewSession && request.url?.startsWith(`/v2/sessions/${existingReviewSessionId}`)) {
      if (stopSession && request.method === 'PATCH') {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const patch = SessionMetadataTuplePatchV1Schema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        if (patch.mode !== 'owner') throw new Error('Expected the Stop hold owner tuple');
        stopSession.metadata = patch.sharedMetadata.ciphertext;
        stopSession.ownerMetadata = patch.ownerMetadata;
        stopSession.agentState = patch.agentState.ciphertext;
        stopSession.metadataVersion = patch.sharedMetadata.expectedVersion + 1;
        stopSession.agentStateVersion = patch.agentState.expectedVersion + 1;
        events.push('stop-hold');
        return respond(SessionMetadataTuplePatchSuccessV1Schema.parse({ success: true, metadataLayoutVersion: 1,
          sharedMetadata: { version: stopSession.metadataVersion }, agentState: { version: stopSession.agentStateVersion } }));
      }
      return respond({ session: { ...createSessionNotificationContextFixture(existingReviewSessionId), active: true,
        encryptionMode: 'plain', metadata: JSON.stringify(createTestMetadata({ machineId: 'alice-machine' })), ...stopSession } });
    }
    if (request.url === '/v3/automations/own-start-rule?hostedWorkflowSite=1') {
      expect(request.headers.authorization).toBe('Bearer ' + token());
      return respond(options.ownActionRuleDetail);
    }
    if (request.url === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) {
      return respond(ActionAutomationIndexV1Schema.parse({ v: 1, rows: options.ownActionRule ? [options.ownActionRule] : [] }));
    }
    const resourceMode = options.custodianAccountId === 'bob' ? mode : 'plain';
    // An own E2EE Machine carries the daemon's published key in content the requester's legacy secret opens.
    const machineContent = resourceMode === 'e2ee' ? createMachineContentCodec({ encryptionMode: 'e2ee',
      encryptionKey: new Uint8Array(32).fill(23), encryptionVariant: 'legacy' }) : createMachineContentCodec({ encryptionMode: 'plain' });
    const signedInstallation = options.reviewInstallation ?? options.workflowInstallation ?? options.backgroundRunInstallation;
    const metadata = machineContent.encodeStored({ host: 'alice-host', platform: 'linux',
      happyCliVersion: '0.3.0', homeDir: '/home/alice', happyHomeDir: '/home/alice/.happier',
      ...machineMetadataKeysFixture(encodeBase64(options.machineContentInstallationPublicKey ?? publicKey, 'base64url')),
      ...(signedInstallation ? { installationXWingKeyFingerprint: computeMachineInstallationKeyFingerprintsV1({
        installationMlDsa65PublicKey: decodeBase64(signedInstallation.installationMlDsa65PublicKey, 'base64url'),
        installationXWingPublicKey: decodeBase64(signedInstallation.installationXWingPublicKey, 'base64url'),
      }).installationXWingKeyFingerprint } : {}) });
    const content = {
      ...(resourceMode === 'e2ee' ? { storageMode: 'e2ee', metadata } : { storageMode: 'plain' }),
      ...(options.publishedMachineContent ? { metadata, metadataVersion: 1, daemonState: machineContent.encodeStored({ status: 'running' }), daemonStateVersion: 1 } : {}),
    };
    const machine = { id: 'alice-machine', kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
      installationId: 'alice-installation', installationMlDsa65PublicKey: encodeBase64(publicKey, 'base64url'), ...content,
      ...(options.sessionHelperAccountLoans ? { operationProtocolCapabilities: { sessionHelperAccountLoans: { protocolVersions: [1] } } } : {}),
      ...(options.omitMachineAccessClass || options.machineAccessClass === null ? {}
        : { accessClass: options.machineAccessClass ?? (options.scopedInstallation || options.restrictedSessionBirth || options.restrictedProviderTarget ? 'restricted' : 'full') }),
      access: { custodian: { accountId: options.custodianAccountId ?? 'alice', displayName: 'Alice' }, role: options.machineRole ?? 'use', resourceMode, accessState: 'ready',
        ...((options.restrictedSessionBirth || options.restrictedProviderTarget || options.sessionsWithoutSignIn) && !options.omitMachineAccessClass ? {
          sessionStart: 'scoped' as const,
        } : {}) } };
    const controller = { ...machine, id: 'alice-controller', installationId: 'controller-installation',
      installationMlDsa65PublicKey: encodeBase64(controllerPublicKey, 'base64url'),
      access: { ...machine.access, custodian: { accountId: options.controllerCustodianAccountId ?? 'alice', displayName: 'Alice' } } };
    if (options.ownComputerSeals) {
      for (const [row, installedKey] of [[machine, publicKey], [controller, controllerPublicKey]] as const) {
        const xWing = installationXWingPublicKeyFixture(installedKey);
        const seal = options.ownComputerSeals[row.id as 'alice-machine' | 'alice-controller'];
        Object.assign(row, { installationXWingPublicKey: encodeBase64(xWing, 'base64url'),
          ...(seal ? { installationKeySelfBindingV1: sealMachineInstallationKeySelfBindingV1({
            contentRoot: deriveAccountContentRootV2(new Uint8Array(32).fill(23)), randomBytes: length => new Uint8Array(randomBytes(length)),
            ...(seal === 'restricted' ? { restricted: true as const } : {}),
            target: { homeId: homeIdentityId, accountId: 'bob', machineId: row.id, installationId: row.installationId,
              installationMlDsa65PublicKey: installedKey, installationXWingPublicKey: xWing } }) } : {}) });
      }
    }
    if (options.deliverInstallationAction && request.url === '/v1/machines/read-batch') {
      let raw = '';
      for await (const chunk of request) raw += String(chunk);
      const batch = createMachineReadBatchResponseFixture(raw, id => id === machine.id && !options.accessWithdrawn?.()
        ? { ...machine, managedMachineRef: null } : null);
      return respond(await batch.json());
    }
    if (request.url === '/v1/features' || request.url === '/v1/features/authenticated') {
      return respond(FeaturesResponseSchema.parse({ features: {
        ...(options.ownActionRule || options.workflowInstallation ? { workflows: { enabled: true } } : {}),
        ...(options.sessionHelperAccountLoans ? { machines: { enabled: true, sessionHelperAccountLoans: { enabled: true } } } : {}),
      },
        capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeIdentityId } } }));
    }
    if (options.requesterSavedSecrets && request.url?.startsWith('/v1/account/saved-secrets/resources/materials')) {
      expect(request.headers.authorization).toBe(`Bearer ${token()}`);
      const ids = new URL(request.url, 'http://fixture').searchParams.getAll('resourceIds');
      options.onSavedSecretRequest?.(ids);
      return respond({ resources: options.requesterSavedSecrets.resources.filter(({ resourceId }) => ids.includes(resourceId)) });
    }
    if (request.url === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 && options.requesterProviderCatalog) {
      // Home keeps the list for the Account behind the sign-in, a paired terminal's too.
      const requester = request.headers.authorization === `Bearer ${token(options.authenticationKind)}`;
      options.onProviderRequest?.(request.method, requester);
      if (request.method === 'POST' && requester && options.onProviderCatalogWrite) {
        let raw = '';
        for await (const chunk of request) raw += String(chunk);
        options.onProviderCatalogWrite(JSON.parse(raw));
        return respond({ status: 'updated', revision: 2, cursor: 2 });
      }
      if (request.method !== 'GET' || !requester) {
        response.statusCode = requester ? 405 : 403;
        return respond({ error: 'unexpected_provider_request' });
      }
      return respond(options.requesterProviderCatalog === 'absent' ? { status: 'absent' }
        : { status: 'present', revision: 1, content: options.requesterProviderCatalog });
    }
    if (request.method === 'POST' && request.url === '/v1/home/governance/get') return respond({ homeDefaults: null });
    if (request.url === '/v2/account/settings') {
      const content = request.headers.authorization === `Bearer ${token(options.authenticationKind)}`
        ? options.requesterSettingsCiphertext ? { t: 'encrypted', c: options.requesterSettingsCiphertext }
          : options.requesterPlainMemorySettings === undefined && options.requesterPlainSettings === undefined ? null
            : { t: 'plain', v: { ...options.requesterPlainMemorySettings, ...options.requesterPlainSettings,
              scmGitIdentity: { name: 'Guest Commit Author', email: 'guest-author@example.test' } } }
        : null;
      return respond({ content, version: 0 });
    }
    if (request.url === '/v2/account/settings/history') return respond(AccountSettingsV2HistoryListResponseSchema.parse({ snapshots: [] }));
    if (request.url === '/v1/account/profile?projection=self') {
      return respond(AccountSelfProfileV1Schema.parse({ id: 'bob' }));
    }
    if (request.url === '/v1/account/profile') {
      const profile = options.launchProfile;
      profile?.onRead(request.headers.authorization);
      return respond(AccountProfileSchema.parse({ id: 'bob', ...(profile ? { connectedAccountsV4: [{
        ref: { service: profile.service, accountId: profile.profileId }, kind: 'oauth', status: 'connected',
        authenticationModeId: 'oauth', configurationReady: false, configurationRevision: null,
        revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', scopes: [],
      }] } : {}) }));
    }
    if (options.launchProfile && request.url?.endsWith('/connected-metadata/presentation')) {
      return respond({ status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, entries: [] } } });
    }
    if (request.url === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 && options.sealCurrentness) {
      if (options.interruptSealCurrentness) {
        options.interruptSealCurrentness();
        return response.destroy();
      }
      return respond(options.sealCurrentness);
    }
    if (request.url === '/v1/account/encryption/currentness') {
      const contentKeyFingerprint = options.encryptedBirth?.requesterFingerprint ?? options.switchedRequesterFingerprint;
      const accountScopedWriteV2At = options.requesterAccountScopedWriteV2At === undefined
        ? 1 : options.requesterAccountScopedWriteV2At;
      return respond({ ...createAccountEncryptionCurrentnessFixture({ mode, settingsVersion: 0,
        // Home always names the key of an encrypted Account; Bob's encrypted sign-ins here hold this secret.
        ...(mode === 'e2ee' ? { contentKeyFingerprint: createLegacyAccountEncryptionCurrentnessFixture({
          secret: new Uint8Array(32).fill(23) }).contentKeyFingerprint } : {}) }),
        ...(contentKeyFingerprint ? { accountScopedWriteV2At, contentKeyFingerprint } : {}),
        // Home names the first recovery key's fingerprint for every encrypted Account, upgraded or not.
        ...(mode === 'e2ee' ? { signingKeyFingerprint: createLegacyAccountEncryptionCurrentnessFixture({
          secret: new Uint8Array(32).fill(23) }).signingKeyFingerprint } : {}),
        ...(options.accountEnrolled ? { pqEnrollmentAvailable: true } : {}),
        ...(options.deliverInstallationAction && options.workflowInstallation && options.sealCurrentness ? {
          signedXWingRecipient: options.sealCurrentness.signedXWingRecipient,
          recipientEd25519Pk: options.sealCurrentness.recipientEd25519Pk,
        } : {}),
        ...(options.rotatedRequesterFingerprint ? { rotatedContentKeyFingerprint: options.rotatedRequesterFingerprint } : {}) });
    }
    if (request.url === '/v1/account/encryption') {
      await options.beforeEncryptionRead?.();
      if (options.passiveReadDelayMs) await new Promise(resolve => setTimeout(resolve, options.passiveReadDelayMs));
      return respond(options.invalidEncryptionResponse ? { mode: 'invalid' } : { mode, updatedAt: 1 });
    }
    if (request.url === '/v1/machines' || request.url === '/v1/machines?daemonStateScope=active') {
      options.onInventoryRead?.();
      await options.beforeInventoryRead?.();
      if (options.passiveReadDelayMs) await new Promise(resolve => setTimeout(resolve, options.passiveReadDelayMs));
      if (options.inventoryUnavailable) { response.statusCode = 503; return respond({ error: 'unavailable' }); }
      const rows = options.accessWithdrawn?.() ? []
        : options.malformedUnrelatedMachine ? [machine, { id: 'unrelated-machine' }]
        : options.finiteWake ? [machine, controller] : [machine];
      options.onInventoryResponse?.(request.url, rows.length);
      return respond(rows);
    }
    // Ordinary targets have no managed row; the real asleep classifier reads
    // this Account endpoint before choosing its existing Machine transport.
    if (request.url === managedMachineActionEndpointPathV1('machines.managed.list')) return respond({ machines: [] });
    if (request.url === '/ping') return respond({ status: 'ok' });
    if (request.url === '/v1/machines/alice-machine') {
      const hostFacts = request.headers.accept === 'application/json;happier-machine-projection=host-facts';
      // Admission projects inventory host facts from the same full publication
      // whenever it also needs installation proof, so either read is the inventory read.
      if (!hostFacts) options.onInstalledMachineRead?.();
      options.onInventoryRead?.();
      await options.beforeInventoryRead?.();
      if (options.inventoryUnavailable) { response.statusCode = 503; return respond({ error: 'unavailable' }); }
      if (options.accessWithdrawn?.()) { response.statusCode = 404; return respond({ error: 'not_found' }); }
      options.onInventoryResponse?.(request.url, 1);
      if (options.passiveReadDelayMs) await new Promise(resolve => setTimeout(resolve, options.passiveReadDelayMs));
      return respond({ machine: !hostFacts && options.installedCustodianAccountId
        ? { ...machine, access: { ...machine.access, custodian: { accountId: options.installedCustodianAccountId, displayName: 'Replacement owner' } } } : machine });
    }
    if (request.method === 'GET' && request.url?.startsWith('/v1/machines/alice-machine/access')) {
      return respond({ machineAccessClass: machine.accessClass, machineId: machine.id,
        custodian: machine.access.custodian, access: { custodian: machine.access.custodian, role: machine.access.role,
          resourceMode: machine.access.resourceMode, accessState: machine.access.accessState,
          effectiveAccessClass: machine.accessClass, sessionStart: machine.access.sessionStart },
        canManage: machine.access.role === 'manage', grants: [], ownDirectGrant: false, ownAccessSources: [] });
    }
    if (request.url === '/v1/machines/alice-controller') {
      if (options.controllerInventoryAbsent) { response.statusCode = 404; return respond({ error: 'not_found' }); }
      if (request.headers.accept === 'application/json;happier-machine-projection=host-facts') options.onInventoryResponse?.(request.url, 1);
      return respond({ machine: controller });
    }
    if (options.allowedTerminalSecurity && request.method === 'GET' && request.url === '/v1/account/security') {
      await options.beforeAccountSecurityRead?.();
      // The network fixture substitutes credential verification/current Account
      // storage only. The receiver's actual effective authority and narrowing
      // owners consume the received request beneath that boundary.
      const effective = resolveEffectiveCredentialAuthority({ credentialKind: 'terminal', mintedAuthority: 'account_automation' });
      securityPrincipals.push({ authority: narrowCredentialAuthority(effective, request.headers[AUTHORITY_CEILING_HEADER_V1]),
        authorization: request.headers.authorization });
      return respond(AccountSecurityGetResponseV1Schema.parse({ v: 1, encryptionMode: mode,
        nativeEmail: null, password: { status: 'not_enrolled', revision: null } }));
    }
    if (options.retireAccountSecurity && request.method === 'GET' && request.url === '/v1/account/security') {
      retiredRequests.push({ path: request.url, authorization: request.headers.authorization });
      events.push('account-security');
      response.statusCode = 401;
      return respond({ error: 'invalid_token' });
    }
    let raw = '';
    for await (const chunk of request) raw += String(chunk);
    const body: unknown = raw ? JSON.parse(raw) : {};
    // The person's read of the accepted start's operation on the Machine, through the requester operation carrier.
    if (options.restrictedSessionBirth && request.method === 'POST' && request.url?.startsWith('/v1/actions/action.operations.get')) {
      const read = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      const readBinding = { serverIdentityId: homeIdentityId, accountId: 'bob',
        authentication: { kind: options.authenticationKind ?? 'account', tokenEpoch: 7 },
        actionId: 'action.operations.get' as const, requestId: read.envelope.requestId,
        target: { kind: 'machine' as const, machineId: machine.id } };
      if (request.url.endsWith('/execution-authorization')) {
        events.push('requester-operation-authorized');
        return respond({ v: 1, token: 'requester-operation-read', installationRecipient: installationRecipientAnswerFixture({ publicKey }, machine.installationId),
          binding: { ...readBinding, accountEncryptionMode: mode, custodianAccountId: options.custodianAccountId ?? 'alice',
            machineId: machine.id, installationId: machine.installationId, requesterOperationRead: true,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(read.envelope),
            ...(read.envelope.v === 2 ? { machineRuntimeDemand: read.envelope.machineRuntimeDemand } : {}) } });
      }
      events.push('requester-operation-read');
      const codec = read.executionAuthorization && openManagedControllerActionCodecV1({ authorization: read.executionAuthorization,
        machineId: machine.id, installationId: machine.installationId, serverIdentityId: homeIdentityId,
        installationXWing: installationXWingFixture(installationKeys.secretKey) });
      if (!codec || read.envelope.v !== 2) throw new Error('Expected the sealed requester operation read');
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        envelope: read.envelope, binding: readBinding, material: codec })?.input)
        .toEqual({ serverId: homeIdentityId, machineId: machine.id, operationId: 'operation-start', waitForTerminal: true });
      const operation = { version: 1, operationId: 'operation-start', revision: 3, actionId: 'session.spawn_new',
        scope: { accountId: 'bob', machineId: machine.id }, title: 'Start a Session', createdAt: 1, startedAt: 2, settledAt: 2,
        cancellation: 'unsupported', ...(options.operationRefused
          ? { state: 'failed', result: refusedStart, error: { errorCode: 'spawn_failed', error: 'spawn_failed' } }
          : { state: 'succeeded', result: joinedStart }) };
      return respond(prepareExternalActionResponseV2({ request: read.envelope, binding: readBinding, material: codec,
        executedMachineId: machine.id, randomBytes: length => new Uint8Array(length).fill(6),
        execution: { ok: true, result: { kind: 'found', operation } } }).response);
    }
    if (options.restrictedSessionBirth && request.method === 'POST') {
      if (request.url === '/v1/access-keys/created-session/alice-machine') {
        expect(request.headers.authorization).toBe(`Bearer ${token()}`);
        if (options.encryptedBirth) {
          const parsed = z.object({ data: z.string(), machineEnvelope: z.string() }).parse(body);
          await options.encryptedBirth.observeEnvelope(parsed.machineEnvelope);
        } else expect(body).toEqual({ data: expect.any(String) });
        events.push('requester-access-key');
        return respond({ success: true });
      }
      if (request.url === '/v1/sessions/created-session/machine-secret-grants') {
        expect(request.headers.authorization).toBe(`Bearer ${token()}`);
        expect(request.headers['x-happier-restricted-spawn-publication-proof']).toBe('exact-home-root');
        if (options.teamPick) {
          expect(body).toEqual({ operation: 'pick', machineId: machine.id, installationId: machine.installationId,
            sessionId: 'created-session', teamCredentialBindings: options.teamPick.bindings });
          events.push('requester-team-pick');
          if (options.teamPick.response === 'lost') {
            response.statusCode = 502;
            return respond({ error: 'bad_gateway' });
          }
          response.statusCode = 400;
          return respond({ ok: false, error: 'grant_invalid', reason: 'access_removed' });
        }
        if (options.restrictedProfile) await options.restrictedProfile.observeGrants(body);
        else expect(body).toEqual({ operation: 'set', machineId: machine.id, installationId: machine.installationId,
          sessionId: 'created-session', grants: [] });
        events.push('requester-selected-grants');
        return respond({ ok: true, grants: [] });
      }
    }
    if (request.url === '/v1/kv' && request.method === 'POST' && options.requesterMachineNotices) {
      const [mutation] = z.object({ mutations: z.array(z.object({ key: z.string(), value: z.string(), version: z.number() })) }).parse(body).mutations;
      if (!mutation) throw new Error('Expected one notice mutation');
      const existing = options.requesterMachineNotices.get(mutation.key);
      events.push('notice-claim');
      if (mutation.version !== (existing?.version ?? -1)) {
        response.statusCode = 409;
        return respond({ success: false, errors: [{ key: mutation.key, error: 'version-mismatch', ...existing }] });
      }
      const version = mutation.version + 1;
      options.requesterMachineNotices.set(mutation.key, { value: mutation.value, version });
      return respond({ success: true, results: [{ key: mutation.key, version }] });
    }
    const availability = readBundledPluginAvailabilityHttpFixture(request.url ?? '', body);
    if (availability) return respond(availability);
    if (request.url === managedMachineActionEndpointPathV1('machines.managed.get')) {
      if (options.scopedManagedController) events.push('managed-read');
      expect(body).toEqual({ homeId: homeIdentityId, managedId: 'retained-machine' });
      return respond(ManagedMachineV1Schema.parse({ id: 'retained-machine', homeId: homeIdentityId,
        custodianAccountId: options.custodianAccountId ?? 'alice', enrollmentAccountId: options.managedEnrollmentAccountId ?? 'bob',
        controller: options.scopedControllerMismatch === 'account-owned' ? undefined : {
          machineId: options.scopedControllerMismatch === 'parent' ? 'other-parent' : machine.id,
          installationId: options.scopedControllerMismatch === 'installation' ? 'other-installation' : machine.installationId },
        controllerAccess: { custodian: { accountId: 'alice' }, installationMlDsa65PublicKey: encodeBase64(publicKey, 'base64url') },
        launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
        allocation: 'unsubmitted', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 0,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false }));
    }
    if (options.retireSessionAccess && request.url === '/v2/sessions/access-grants/list') {
      retiredRequests.push({ path: request.url, authorization: request.headers.authorization, body });
      events.push('session-access');
      response.statusCode = 401;
      return respond({ error: 'invalid_token' });
    }
    if (options.localDaemon && request.url === '/actions/root/execute') {
      events.push('local-daemon'); received = body;
      return respond(options.localDaemonExecution ?? { ok: true, result: ownMachineResult });
    }
    if (options.authorityCeiling === 'account_automation'
      && !request.url?.endsWith('/verify')
      && request.headers[AUTHORITY_CEILING_HEADER_V1.toLowerCase()] !== 'account_automation') {
      response.statusCode = 401;
      return respond({ error: 'invalid_token' });
    }
    if (options.deliverInstallationAction && deliveredRoot && request.method === 'POST'
      && request.url === bindExternalActionExecutionAuthorizationVerifyHttpPathV1(deliveredRoot.binding.actionId)) {
      const { token, binding } = deliveredRoot;
      const frame = decodeExternalActionHttpBodyV1(body);
      const proof = ExternalActionExecutionAuthorizationVerifyRequestV1Schema.safeParse(frame?.body ?? body);
      const headers = frame?.headers ?? request.headers;
      const signature = headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
      const valid = proof.success && headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === token
        && typeof signature === 'string'
        && isDeepStrictEqual(proof.data.binding, binding)
        && verifyExternalActionMachineRequestV1({ authorizationToken: token, effectActionId: binding.actionId,
          target: binding.target, installationId: binding.installationId, requestId: binding.requestId,
          method: 'POST', path: request.url, body: proof.data, publicKey, signature });
      if (!valid) { response.statusCode = 403; return respond({ error: 'invalid_token' }); }
      return respond({ ok: true });
    }
    if (request.url?.endsWith('/execution-authorization')) {
      events.push('home-authorized');
      if (options.contributedInvocationDenied && actionId === 'action.invoke') {
        response.statusCode = 403;
        return respond({ error: 'credential_scope_denied', failureCause: {
          phase: 'execution_authorization', errorClass: 'Error', errorCode: 'machine_manage_required', httpStatus: null } });
      }
      const prepared = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      const plainScopedReview = mode === 'plain' && options.scopedInstallation && actionId === REVIEW_START_ACTION_ID_V1;
      if (plainScopedReview && !prepared.startsWithoutSignIn) {
        response.statusCode = 403;
        return respond({ error: 'admission_unavailable' });
      }
      if (options.encryptedBirth?.beforeActionSelection) {
        expect(body).toMatchObject({ restrictedSpawnBeforeActionSelection: options.encryptedBirth.beforeActionSelection });
      }
      const contributed = projectExternalActionContributedActionEnvelopeV1({ actionId, envelope: prepared.envelope });
      const teamCredentialResourceId = projectExternalActionTeamQuotaEnvelopeResourceIdV1({ actionId, envelope: prepared.envelope });
      const deploymentPreparationAdmission = projectExternalActionDeploymentPreparationEnvelopeAdmissionV1({ actionId, envelope: prepared.envelope });
      // As Home does, a decide's root names the one Ask it decides.
      const approvalDecisionAdmission = projectExternalActionApprovalDecisionEnvelopeAdmissionV1({ actionId, envelope: prepared.envelope });
      const workspaceSync = prepared.envelope.v === 1 ? projectWorkspaceSyncAdmissionInputV1(actionId, prepared.envelope.input)
        : prepared.envelope.workspaceSyncAdmission;
      let managedAdmission = actionId === 'machines.managed.power.set' || actionId === 'machines.managed.delete'
        ? prepared.envelope.v === 1 ? projectExternalActionManagedAdmissionV1(actionId, prepared.envelope.input)
          : prepared.envelope.managedAdmission
        : options.scopedManagedController || actionId === 'machines.managed.bootstrap.retry'
        ? projectExternalActionManagedAdmissionV1(actionId,
          { homeId: homeIdentityId, managedId: options.scopedControllerMismatch === 'resource' ? 'other-resource' : 'retained-machine',
            ...(actionId === 'machines.managed.bootstrap.retry' ? { expectedIntentRevision: 2 } : {}) }) : undefined;
      if (managedAdmission?.actionId === 'machines.managed.bootstrap.retry') managedAdmission = { ...managedAdmission,
        input: { ...managedAdmission.input, guestCli: { source: 'home-payload', line: '0.3', channel: 'stable', payloads: [{
          target: { os: 'linux', arch: 'x64' }, sha256: 'b'.repeat(64), url: '/v1/runtime/guest-cli/payloads/linux/x64',
        }] } } };
      const authorization: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'exact-home-root', binding: {
        accountId: 'bob', authentication: { kind: options.authenticationKind ?? 'account', tokenEpoch: 7 }, accountEncryptionMode: mode,
        serverIdentityId: homeIdentityId, custodianAccountId: options.custodianAccountId ?? 'alice', machineId: 'alice-machine',
        installationId: 'alice-installation', actionId, requestId: prepared.envelope.requestId,
        target: prepared.envelope.target!, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(prepared.envelope),
        ...(options.workflowMachineLeaf ? { workflowActionOrigin: prepared.workflowActionOrigin } : {}),
        ...(options.deliverInstallationAction ? { admittedMachineRole: machine.access.role } : options.requesterProviderCatalog ? { admittedMachineRole: 'use' } : {}),
        // The Home signs every start to a Restricted computer as one, and the person's own computer is here only as that.
        ...(options.restrictedProviderTarget || options.sessionHelperAccountLoans || options.restrictedSessionBirth && options.custodianAccountId === 'bob' ? { restrictedTarget: true } : {}),
        ...(contributed ? { contributedActionId: formatQualifiedPluginActionId(contributed) } : {}),
        ...(teamCredentialResourceId ? { teamCredentialResourceId } : {}),
        ...(prepared.envelope.v === 2 && prepared.envelope.machineRuntimeDemand
          ? { machineRuntimeDemand: prepared.envelope.machineRuntimeDemand } : {}),
        ...(workspaceSync ? { workspaceSyncAdmission: {
          relationshipId: workspaceSync.relationshipId ?? deriveWorkspaceSyncRelationshipId(prepared.envelope.requestId),
          sourceWorkspaceRefId: workspaceSync.sourceWorkspaceRefId,
          source: { actorAccountId: 'bob', custodianAccountId: machine.access.custodian.accountId,
            machineId: workspaceSync.sourceMachineId, installationId: machine.installationId,
            role: 'use' as const, encryptionMode: machine.access.resourceMode },
        } } : {}),
        ...(deploymentPreparationAdmission ? { deploymentPreparationAdmission } : {}),
        ...(approvalDecisionAdmission ? { approvalDecisionAdmission } : {}),
        ...(managedAdmission ? { managedAdmission } : {}),
        ...(options.encryptedBirth ? { restrictedSessionSpawnCodec: true as const,
          restrictedSpawnBeforeActionSelection: prepared.restrictedSpawnBeforeActionSelection } : {}),
        ...(options.workflowInstallation && prepared.workflowRequesterConfirmation ? {
          ...(options.scopedInstallation || options.workflowInstallation.accessClass === 'restricted'
            ? { restrictedTarget: true as const, restrictedWorkflowStart: true as const }
            : { fullRequesterStart: true as const }),
          admittedMachineRole: 'use' as const,
          workflowRequesterConfirmation: options.wrongWorkflowRunId
            ? { ...prepared.workflowRequesterConfirmation, runId: '4dd1f1f0-6d5a-4f0c-9d62-0f3f7a1c2b3d' }
            : prepared.workflowRequesterConfirmation,
        } : {}),
        ...(options.backgroundRunInstallation ? { fullRequesterStart: true as const, admittedMachineRole: 'use' as const } : {}),
        ...(options.scopedInstallation ? { restrictedTarget: true as const, admittedMachineRole: 'use' as const } : {}),
        ...(options.reviewInstallation ? { restrictedReviewStartCodec: true as const, admittedMachineRole: 'manage' as const,
          ...(prepared.sessionActionOrigin ? { sessionActionOrigin: prepared.sessionActionOrigin,
            sessionActionSource: prepared.sessionActionSource } : {}) } : {}),
        // The Home signs Full access on both sides for these starts, so they carry the sign-in made for that Machine.
        ...(options.teamPick ? { sealsRequesterSignIn: true as const } : {}),
        ...(prepared.requesterRunTeamModel ? { requesterRunTeamModel: { selection: prepared.requesterRunTeamModel,
          expiresAt: Date.now() + 60_000 } } : {}),
      } };
      if (options.finiteWake) authorization.managedFiniteWake = {
        target: ManagedWakeTargetV1Schema.parse({ homeId: homeIdentityId, managedId: 'managed-guest',
          enrolledMachineId: machine.id, expectedIntentRevision: 4,
          controller: options.accountOwnedFiniteWake ? undefined : { machineId: controller.id, installationId: controller.installationId },
          origin: { kind: 'finite-command', actionRequestId: 'request-1' }, reason: 'admitted-work' }),
        ...(controller.access.custodian.accountId !== 'bob' && controller.access.custodian.accountId !== machine.access.custodian.accountId
          ? { requesterCredentialDisclosure: controller.access.custodian } : {}),
        accessClass: 'full',
        ...installationKeysAnswerFixture(controllerKeys, controller.installationId),
      };
      authorization.installationRecipient = installationRecipientAnswerFixture(
        installationKeys, machine.installationId);
      if (options.restrictedSessionBirth) authorization.installationRecipient = options.encryptedBirth?.installation ?? {
        installationId: machine.installationId, installationMlDsa65PublicKey: encodeBase64(publicKey, 'base64url'),
        installationXWingPublicKey: options.restrictedProfile?.installationXWingPublicKey
          ?? encodeBase64(new Uint8Array(1216).fill(22), 'base64url'),
      };
      const markedInstallation = options.reviewInstallation ?? options.workflowInstallation ?? options.backgroundRunInstallation;
      if (markedInstallation) authorization.installationRecipient = markedInstallation;
      if (options.scopedInstallation) authorization.installationRecipient = options.scopedInstallation.installation;
      if (options.mutateRoot) authorization.binding.requestId = 'different-request';
      if (options.deliverInstallationAction) deliveredRoot = authorization;
      return respond(authorization);
    }
    // The Action delivery oracle only observes the Action POST. The Account
    // observer's transport requests are independent of private dispatch.
    if (request.method !== 'POST' || request.url !== `${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${actionId}`) {
      response.statusCode = 404;
      return respond({ error: 'not_found' });
    }
    events.push('dispatch');
    received = body;
    if (options.scopedManagedController) {
      const dispatched = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      const authorization = dispatched.executionAuthorization!;
      const codec = openManagedControllerActionCodecV1({ authorization, machineId: machine.id,
        installationId: machine.installationId, serverIdentityId: homeIdentityId,
        installationXWing: installationXWingFixture(installationKeys.secretKey) });
      expect(codec).not.toBeNull();
      expect(openExternalActionRequesterAccountContextV1({ authorization, machineId: machine.id,
        installationId: machine.installationId, serverIdentityId: homeIdentityId, purpose: { kind: 'external_action' },
        installationXWing: installationXWingFixture(installationKeys.secretKey) })).toBeNull();
      const binding = { serverIdentityId: homeIdentityId, accountId: 'bob', authentication: { kind: 'account' as const, tokenEpoch: 7 },
        actionId, requestId: 'request-1', target: { kind: 'machine' as const, machineId: machine.id } };
      const expected = { homeId: homeIdentityId, managedId: 'retained-machine' };
      expect(dispatched.envelope.v === 2 ? openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: dispatched.envelope,
        binding, material: codec! })?.input : dispatched.envelope.input).toEqual(expected);
      const execution = { ok: true as const, result: { inspected: true } };
      return respond(dispatched.envelope.v === 2 ? prepareExternalActionResponseV2({ request: dispatched.envelope,
        binding, material: codec!, executedMachineId: machine.id, randomBytes: length => new Uint8Array(length).fill(6), execution }).response
        : { v: 1, actionId, requestId: 'request-1', execution });
    }
    if (options.restrictedSessionBirth) {
      const execution = { ok: true as const,
        result: { type: 'pending', outcome: 'accepted', retryWithSameCreationKey: true, sessionId: 'created-session',
          operation: { serverId: homeIdentityId, machineId: machine.id, operationId: 'operation-start' } } };
      if (!options.encryptedBirth) return respond({ v: 1, actionId, requestId: 'request-1', execution });
      const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      if (!executionAuthorization || envelope.v !== 2) throw new Error('Expected the encrypted Restricted invocation');
      const request = { authorization: executionAuthorization, machineId: machine.id, installationId: machine.installationId,
        serverIdentityId: homeIdentityId, installationXWing: options.encryptedBirth.installationXWing };
      expect(openExternalActionRequesterAccountContextV1({ ...request, purpose: { kind: 'external_action' } })).toBeNull();
      expect(openManagedControllerActionCodecV1({ ...request, includeInvocation: true,
        installationXWing: installationXWingFixture(installationKeys.secretKey) })).toBeNull();
      const opened = openManagedControllerActionCodecV1({ ...request, includeInvocation: true });
      if (!opened?.restrictedSessionBirth) throw new Error('Expected the requester-owned Session birth');
      // Only a start the Home signed as Full on both sides brings a sign-in, in the box that holds the Session's key.
      const { credentials, ...birth } = opened.restrictedSessionBirth;
      expect(credentials?.token).toBe(options.teamPick ? tokenOnAliceMachine : undefined);
      expect(JSON.stringify({ ...opened, restrictedSessionBirth: birth })).not.toContain(tokenOnAliceMachine);
      // Their Roles come with that sign-in, else only the one the Session starts with. This Home has none to read, and the start says exactly that.
      expect(opened.startValues?.roles).toEqual(options.encryptedBirth.broughtRoles ?? (options.teamPick || options.encryptedBirth.roleId ? { changes: { status: 'unavailable' }, leftOut: [],
        // A built-in Role is none of their own.
        own: options.encryptedBirth.roleId ? { status: 'ready', entries: [] } : { status: 'unavailable' } } : undefined));
      expect(JSON.stringify(opened)).not.toContain(token());
      options.encryptedBirth.observeBirth(opened.restrictedSessionBirth, opened.invocation, opened.startValues?.sessionHelperAdmissionV1, opened.startValues?.codingPromptBehaviorV1);
      const binding = { serverIdentityId: homeIdentityId, accountId: 'bob', authentication: { kind: 'account' as const, tokenEpoch: 7 },
        actionId, requestId: 'request-1', target: { kind: 'machine' as const, machineId: machine.id } };
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        envelope, binding, material: opened.material })?.input).toMatchObject({ creationKey: 'foreign-placed-session' });
      return respond(prepareExternalActionResponseV2({ request: envelope, binding, material: opened.material,
        executedMachineId: machine.id, randomBytes: length => new Uint8Array(length).fill(6), execution }).response);
    }
    if (options.originalOwnAction && options.ownHttpResponse) {
      response.statusCode = options.ownHttpResponse.status;
      return response.end(options.ownHttpResponse.body);
    }
    if (options.originalOwnAction && options.retireOwnAction) {
      retiredRequests.push({ path: request.url ?? '', authorization: request.headers.authorization, body });
      response.statusCode = 401;
      return respond({ error: 'invalid_token' });
    }
    const original = ExternalActionRequestEnvelopeSchema.safeParse(body);
    if (options.originalOwnAction && original.success) {
      const execution = await ownExecution() ?? { ok: true,
        result: actionId === 'agents.models.list' ? ownMachineResult : { items: [] } };
      if (original.data.v === 2) {
        const binding = { serverIdentityId: homeIdentityId, accountId: 'bob', authentication: { kind: options.authenticationKind ?? 'account', tokenEpoch: 7 },
          actionId, requestId: 'request-1', target: { kind: 'machine' as const, machineId: 'alice-machine' } };
        const material = { type: 'dataKey' as const, machineKey: deriveAccountMachineKeyFromRecoverySecret(new Uint8Array(32).fill(23)) };
        expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: original.data, binding, material })?.input)
          .toEqual(actionId === 'agents.models.list' ? ownMachineInput : {});
        return respond(prepareExternalActionResponseV2({ request: original.data, binding, material,
          executedMachineId: 'alice-machine', randomBytes: length => new Uint8Array(length).fill(6), execution }).response);
      }
      return respond({ v: 1, actionId, requestId: 'request-1', execution });
    }
    // The incumbent own finite producer initially posts its plain envelope;
    // preserving this wire boundary lets its missing Home hint fail observably.
    const dispatched = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
    if (!dispatched.success) return respond({ v: 1, actionId, requestId: 'request-1',
      execution: { ok: false, errorCode: 'fixture_receipt', error: 'fixture_receipt' } });
    const execution: ActionExecuteResult = options.originalOwnAction === 'action.invoke' && actionId === 'action.spec.get'
      ? { ok: true, result: PUBLIC_ACTION_OUTPUT_SCHEMAS['action.spec.get'].parse({ actionSpec: {
          id: 'happier.machine.services/actions/machine-online/setup', title: 'Machine online', description: null,
          safety: 'safe', executionPlacement: 'machine', placements: [], slash: null, bindings: null, examples: null,
          surfaces: { cli: true }, inputHints: null, inputSchema: { type: 'object' } } }) }
      : await ownExecution() ?? (options.originalOwnAction === 'agents.models.list'
      ? { ok: true, result: ownMachineResult }
      : { ok: false, errorCode: 'fixture_receipt', error: 'fixture_receipt' });
    if (options.switchedRequesterFingerprint && dispatched.data.envelope.v === 2) {
      if (options.deliverInstallationAction) {
        try {
          const result = await options.deliverInstallationAction(dispatched.data);
          if (result.kind === 'response') return respond(result.prepared.response);
          const refusal = projectExternalActionHttpError(result.errorCode, dispatched.data.envelope.requestId,
            undefined, undefined, undefined, undefined, result.failureCause, 'daemon');
          response.statusCode = refusal.statusCode;
          return respond(refusal.payload);
        } catch {
          const refusal = projectExternalActionHttpError('internal_error', dispatched.data.envelope.requestId);
          response.statusCode = refusal.statusCode;
          return respond(refusal.payload);
        }
      }
      const { envelope, executionAuthorization } = dispatched.data;
      const binding = { serverIdentityId: homeIdentityId, accountId: 'bob',
        authentication: { kind: options.authenticationKind ?? 'account', tokenEpoch: 7 },
        actionId, requestId: envelope.requestId, target: { kind: 'machine' as const, machineId: machine.id } };
      const recipient = { authorization: executionAuthorization, machineId: machine.id,
        installationId: machine.installationId, serverIdentityId: homeIdentityId,
        installationXWing: options.scopedInstallation?.opener ?? options.reviewInstallationOpener
          ?? installationXWingFixture(installationKeys.secretKey) };
      const material = await openManagedControllerActionCodecV1(recipient) ?? await openExternalActionInvocationTransportKeyV1(recipient);
      const decoded = material && openExternalActionRequestV2({ envelope, binding, material,
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
      if (!decoded || !material) {
        response.statusCode = 400;
        return respond({ error: 'invalid_request', code: 'invalid_encrypted_envelope', requestId: envelope.requestId });
      }
      expect(decoded.input).toEqual(options.switchedRequesterInput ?? ownMachineInput);
      return respond(prepareExternalActionResponseV2({ request: envelope, binding, material, executedMachineId: machine.id,
        randomBytes: length => new Uint8Array(length).fill(6), execution }).response);
    }
    const codec = openManagedControllerActionCodecV1({ authorization: dispatched.data.executionAuthorization,
      machineId: machine.id, installationId: machine.installationId, serverIdentityId: homeIdentityId,
      installationXWing: installationXWingFixture(installationKeys.secretKey) });
    if (dispatched.data.envelope.v === 2) return respond(prepareExternalActionResponseV2({ request: dispatched.data.envelope,
      binding: { serverIdentityId: homeIdentityId, accountId: 'bob', authentication: { kind: options.authenticationKind ?? 'account', tokenEpoch: 7 },
        actionId, requestId: dispatched.data.envelope.requestId, target: { kind: 'machine', machineId: 'alice-machine' } },
      // Another person's Machine receives a one-use key; only the requester's own Machine uses their Account key.
      material: codec ?? openExternalActionInvocationTransportKeyV1({ authorization: dispatched.data.executionAuthorization,
        machineId: machine.id, installationId: machine.installationId, serverIdentityId: homeIdentityId,
        installationXWing: installationXWingFixture(installationKeys.secretKey) })
        ?? { type: 'dataKey', machineKey: deriveAccountMachineKeyFromRecoverySecret(new Uint8Array(32).fill(23)) },
      executedMachineId: 'alice-machine', randomBytes: length => new Uint8Array(length).fill(6),
      execution }).response);
    return respond({ v: 1, actionId, requestId: dispatched.data.envelope.requestId, execution });
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Home fixture did not listen');
  const prepareSessionDirectory = options.prepareSessionDirectory;
  if (prepareSessionDirectory || (options.deliverInstallationAction && options.workflowInstallation)) {
    const socket = new SocketIoServer(server, { path: '/v1/updates' });
    if (prepareSessionDirectory) {
      socket.on('connection', connection => {
        connection.on(SOCKET_RPC_EVENTS.CALL, (packet, ack) => {
          ack({ ok: true, result: prepareSessionDirectory(packet) });
        });
      });
    }
    onTestFinished(() => { socket.disconnectSockets(true); });
  }
  return { url: `http://127.0.0.1:${address.port}`, readReceived: () => received, readRetiredRequests: () => retiredRequests,
    readSecurityPrincipals: () => securityPrincipals,
    readStopHold: () => stopSession ? readSessionExplicitStopV1FromMetadata(tryDecryptSessionOwnerMetadataView({
      credentials: stopCredentials, accountEncryptionMode: 'plain', rawSession: stopSession })) : null,
    privateKey: installationKeys.secretKey,
    controllerPrivateKey: controllerKeys.secretKey };
}

async function privateAccountDaemon(serverApiUrl: string, events: string[], originalCredentials?: StoredCredentials) {
  const credentials: StoredCredentials = originalCredentials ?? { token: token(), encryption: null, credentialProvenance: 'stored_session' };
  const executor = createCliActionExecutor({
    token: credentials.token, credentials, serverId: 'home', serverHttpBaseUrl: serverApiUrl,
    sessionId: '', mode: 'plain', ctx: null,
    actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) },
    accountServerActionDeps: createAccountServerActionDeps({
      token: credentials.token, credentials, serverId: 'home', serverHttpBaseUrl: serverApiUrl,
    }),
  });
  const app = createDaemonControlApp({
    getChildren: () => [], machineId: 'alice-machine', controlToken: 'test-daemon-control',
    stopSession: async () => { throw new Error('Unexpected process stop'); },
    spawnSession: async () => { throw new Error('Unexpected process spawn'); },
    requestShutdown: () => { throw new Error('Unexpected daemon shutdown'); }, onHappySessionWebhook: () => {},
    externalActionApi: { receivingCustody: testAccountActionCustody, currentServerId: 'home', currentAccountId: 'bob', executor,
      verifyPat: async () => { throw new Error('Private control does not verify PATs'); },
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials, serverApiUrl }),
      ...(originalCredentials ? { executeOriginalAccountAction: request => dispatchOriginalAccountAction({
        actionId: request.actionId, input: request.input, requestId: request.actionRequestId!,
        target: request.target ?? { kind: 'machine', machineId: 'alice-machine' },
        credentials, serverHttpBaseUrl: serverApiUrl, serverIdentityId: homeIdentityId,
        invocation: { caller: { kind: 'host' }, surface: request.surface ?? 'cli', authority: request.authority },
        authority: request.authority, signal: request.signal,
      }) } : {}),
    },
  });
  controlApps.push(app);
  let received: unknown;
  app.addHook('preHandler', async request => {
    if (request.url === '/actions/root/execute' && request.headers['x-happier-daemon-token'] === 'test-daemon-control') {
      received = request.body; events.push('local-daemon');
    }
  });
  // A retired terminal bearer alone cannot enter the independently authenticated
  // private control route. The production client must possess its control token.
  expect((await app.inject({ method: 'POST', url: '/actions/root/execute',
    headers: { authorization: `Bearer ${token('terminal')}` },
    payload: { actionId: 'account.security.get', input: {} },
  })).statusCode).toBe(401);
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  if (!address || typeof address === 'string') throw new Error('Private daemon fixture did not listen');
  return { url: `http://127.0.0.1:${address.port}`, readReceived: () => received };
}

it('spends the same contributed requester custody through CLI and native HTTP ports', async () => {
  await withConfiguredDaemonTestHome({ prefix: 'contributed-http-custody-' }, async () => {
    const endpoint = 'https://contributed-http-custody.test';
    const serverId = configuration.activeServerId;
    const installation = await readOrCreateInstallationIdentity();
    const privateKey = new Uint8Array(Buffer.from(installation.privateKey, 'base64url'));
    const app = fastify();
    const features = registerAccountHomeHttp(app, { accountId: 'bob', serverId: homeIdentityId });
    vi.stubGlobal('fetch', async () => Response.json(features));
    const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
    const credentials: StoredCredentials = { token: token(), encryption: null, credentialProvenance: 'stored_session' };
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-health-preview', binding: {
      accountId: 'bob', custodianAccountId: 'alice', authentication: { kind: 'account', tokenEpoch: 7 },
      accountEncryptionMode: 'plain', serverIdentityId: homeIdentityId, machineId: 'alice-machine',
      installationId: installation.installationId, actionId: 'action.invoke', requestId: 'health-preview',
      requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'alice-machine' },
    } });
    const channel = await createRequesterCurrentnessSocketHarness();
    let requester: Awaited<ReturnType<typeof admitRequesterAccountActionContext>> = null;
    try {
      requester = await runWithServerHttpBaseUrl(endpoint, () => admitRequesterAccountActionContext({ authorization: root, credentials,
        serverId, serverIdentityId: homeIdentityId, serverHttpBaseUrl: endpoint, isCurrent: async () => true }));
      if (!requester) throw new Error('Expected original requester custody');
      const projectionInput = { serverId, serverIdentityId: homeIdentityId, serverHttpBaseUrl: endpoint,
        target: root.binding.target, installationId: root.binding.installationId, privateKey,
        rootAdmitted: true as const };
      const projected = await projectExternalActionRequesterHttpAuthorization({ ...projectionInput,
        authorization: requester.authorization });
      if (!projected?.requesterHttpProjection) throw new Error('Expected native HTTP port');
      const request = { effectActionId: 'deployments.environments.get', method: 'GET',
        path: `/v1/deployments/environments/environment?serverId=${homeIdentityId}` };
      const cli = resolveExternalActionServerRequestHeaders({ ...request,
        context: { surface: 'plugin', authority: 'account_automation', externalActionTarget: root.binding.target,
          externalActionExecutionAuthorization: projected }, daemonToken: 'different-installed-account',
        serverIdentityId: homeIdentityId, installationId: root.binding.installationId, privateKey });
      expect(cli).toMatchObject({ ok: true, headers: { Authorization: `Bearer ${credentials.token}` } });
      // A Session-placed SCM child (review.start comparison, Triage workspace
      // verification) runs with the executor's inherited Machine target cleared.
      // The requester bearer is not target-bound, so the same chooser decides it.
      const sessionPlaced = (authorization: typeof root) => resolveExternalActionServerRequestHeaders({
        effectActionId: 'scm.status.snapshot', method: 'GET', path: '/v1/sessions/session-1',
        context: { surface: 'plugin', authority: 'account_automation', externalActionExecutionAuthorization: authorization },
        daemonToken: 'different-installed-account', serverIdentityId: homeIdentityId,
        installationId: root.binding.installationId, privateKey });
      expect(sessionPlaced(projected)).toMatchObject({ ok: true, headers: { Authorization: `Bearer ${credentials.token}` } });
      // Without retained requester custody the contribution still refuses with its admitted request id.
      expect(sessionPlaced(root)).toEqual({ ok: false, reason: 'requester_account_custody_mismatch', requestId: 'health-preview' });
      // A wire-only contribution never reaches a bearer; it keeps the signed-carrier target refusal.
      const { authentication: _authentication, ...wireBinding } = root.binding;
      expect(sessionPlaced({ ...root, binding: wireBinding })).toEqual({ ok: false, reason: 'target_missing', requestId: 'health-preview' });
      // Live cut 52 (Triage #149/#170): that SCM child's Session lookup
      // (cliActionTransport resolveTransportForSession) prepares the admitted
      // root, so its effect is action.invoke itself, still without a target.
      const sessionLookup = (authorization: typeof root, externalActionTarget?: typeof root.binding.target) =>
        resolveExternalActionServerRequestHeaders({ effectActionId: 'action.invoke', method: 'GET', path: '/v2/sessions/session-1',
          context: { surface: 'plugin', authority: 'account_automation', externalActionExecutionAuthorization: authorization,
            ...(externalActionTarget ? { externalActionTarget } : {}) },
          daemonToken: 'different-installed-account', serverIdentityId: homeIdentityId,
          installationId: root.binding.installationId, privateKey });
      expect(sessionLookup(projected)).toMatchObject({ ok: true, headers: { Authorization: `Bearer ${credentials.token}` } });
      expect(sessionLookup(root)).toEqual({ ok: false, reason: 'requester_account_custody_mismatch', requestId: 'health-preview' });
      expect(sessionLookup({ ...root, binding: wireBinding })).toEqual({ ok: false, reason: 'target_missing', requestId: 'health-preview' });
      // With its admitted target the root's own purpose keeps the signed carrier, never the bearer.
      const targetedRoot = sessionLookup(projected, root.binding.target);
      expect(targetedRoot.ok).toBe(true);
      expect(targetedRoot.ok && targetedRoot.headers.Authorization).not.toBe(`Bearer ${credentials.token}`);
      const native =await projected.requesterHttpProjection.createRequestHeaders(request);
      expect(native).toEqual({ Authorization: `Bearer ${credentials.token}`,
        [requesterAccountEncryptionMode]: 'plain',
        [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' });
      const wireOnly = await projectExternalActionRequesterHttpAuthorization({ ...projectionInput, authorization: root });
      expect(await wireOnly?.requesterHttpProjection?.createRequestHeaders(request)).toBeNull();
    } finally { await requester?.dispose(); await channel.close(); restore(); await app.close(); vi.unstubAllGlobals(); }
  });
});

describe('ordinary CLI requester Account custody on the existing Action carrier', () => {
  it.each(['own installation', 'foreign installation without owner metadata'] as const)(
    'signs the exact Connected Account runtime refresh from the ordinary CLI (%s)', async placement => {
    const events: string[] = [];
    const sessionId = 'existing-session';
    const actionId = 'session.runtime.refresh';
    const success = { ok: true, status: 'restarted', sessionId } as const;
    const own = placement === 'own installation';
    const sessionReads: string[] = [];
    const target = await home('plain', events, { originalOwnAction: actionId, custodianAccountId: own ? 'bob' : 'alice',
      publishedMachineContent: true, existingReviewSession: own, ownExecution: { ok: true, result: success },
      onRequestPath: path => { if (path?.startsWith('/v2/sessions')) sessionReads.push(path); } });
    const credentials: StoredCredentials = { token: token(), encryption: null, credentialProvenance: 'stored_session' };
    const cli = createCliActionExecutorFromCredentials({ credentials, serverId: 'home', serverApiUrl: target.url,
      serverIdentityId: homeIdentityId, machineId: 'alice-machine',
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) } });
    const purpose = { consumer: { pluginId: 'provider.test', localId: 'gateway' }, purpose: 'inference' };
    const connectedAccountModel = {
      modelRef: { source: 'connected_account', purpose, endpointTemplateId: 'messages',
        agentTargetKey: 'agent:happier.agent.claude/claude', modelId: 'exact-model' },
      binding: { purpose, target: { kind: 'account', account: {
        service: { pluginId: 'account.test', localId: 'subscription' }, accountId: 'bob-connection' } } },
    };
    const input = { sessionId, machineId: 'alice-machine', mode: 'force_current_cli', connectedAccountModel };
    const result = await cli.execute(actionId, input, {
      surface: 'cli', authority: 'present_user', serverId: 'home', serverIdentityId: homeIdentityId, actionRequestId: 'request-1',
    });
    expect(result).toMatchObject({ ok: true, result: success });
    expect(events).toEqual(['home-authorized', 'dispatch']);
    expect(sessionReads).toEqual([]);
    const delivered = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    expect(delivered.envelope).toMatchObject({ target: { kind: 'machine', machineId: 'alice-machine' }, input });
    expect(openExternalActionRequesterAccountContextV1({ authorization: delivered.executionAuthorization,
      installationXWing: installationXWingFixture(target.privateKey), purpose: { kind: 'external_action' }, machineId: 'alice-machine',
      installationId: 'alice-installation', serverIdentityId: homeIdentityId, includeInvocation: true }))
      .toMatchObject({ invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user' } });
  });

  it.each(['shared', 'withdrawn'] as const)('keeps a paired person Stop on its admitted Machine (%s)', async access => {
    const events: string[] = [];
    const sessionId = 'existing-session';
    const target = await home('plain', events, { originalOwnAction: 'session.stop', authenticationKind: 'terminal',
      existingReviewSession: true, accessWithdrawn: () => access === 'withdrawn',
      ownExecution: { ok: true, result: { sessionId, stopped: true } } });
    const credentials: StoredCredentials = { token: token('terminal'), encryption: null, credentialProvenance: 'stored_session' };
    const cli = createCliActionExecutorFromCredentials({ credentials, serverId: 'home', serverApiUrl: target.url,
      serverIdentityId: homeIdentityId, machineId: 'alice-machine',
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) } });
    const result = await cli.execute('session.stop', { sessionId }, {
      surface: 'cli', authority: 'present_user', serverIdentityId: homeIdentityId, actionRequestId: 'request-1',
    });
    if (access === 'withdrawn') {
      expect(result).toMatchObject({ ok: false, errorCode: 'access_denied', effectAttempted: false });
      expect(target.readReceived()).toBeUndefined();
      return;
    }
    expect(result).toMatchObject({ ok: true, result: { sessionId, stopped: true } });
    expect(events).toEqual(['stop-hold', 'home-authorized', 'dispatch']);
    const delivered = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    expect(target.readStopHold()).toMatchObject({ cause: 'explicit_stop', requestId: delivered.envelope.requestId });
    expect(delivered.envelope).toMatchObject({ target: { kind: 'machine', machineId: 'alice-machine' },
      input: { sessionId, stopIntent: 'lifecycle_control' } });
    expect(delivered.executionAuthorization?.binding).toMatchObject({ accountId: 'bob', custodianAccountId: 'alice' });
    expect(openExternalActionRequesterAccountContextV1({ authorization: delivered.executionAuthorization,
      installationXWing: installationXWingFixture(target.privateKey), purpose: { kind: 'external_action' }, machineId: 'alice-machine',
      installationId: 'alice-installation', serverIdentityId: homeIdentityId, includeInvocation: true }))
      .toMatchObject({ invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user' } });
  });

  it.each((['review.start', 'review.new_round', 'review.prepare_round', 'review.settle_round', 'action.invoke'] as const)
    .flatMap(actionId => (actionId === 'action.invoke' ? ['plain', 'e2ee'] as const : ['plain'] as const)
      .map(mode => ({ actionId, mode }))))(
    'uses the admitted requester for Review records under $actionId ($mode) at the Artifact HTTP boundary', async ({ actionId, mode }) => {
      await withConfiguredDaemonTestHome({ prefix: 'review-record-root-' }, async () => {
        const observed: Array<Readonly<{ path: string; effect: unknown; authorization: unknown; signature: unknown }>> = [];
        const artifacts = fastify();
        const requesterToken = token();
        const contributed = actionId === 'action.invoke';
        const credentials: StoredCredentials = { token: requesterToken, credentialProvenance: 'stored_session',
          encryption: mode === 'plain' ? null : { type: 'legacy', secret: new Uint8Array(32).fill(23) } };
        const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode });
        const encode = (value: unknown) => resource.mode === 'plain' ? encodePlainArtifactStoredContent(value)
          : encodeBase64(encryptWithDataKey(value, resource.dataKey), 'base64');
        const artifactRows = registerAccountArtifactRoutes(artifacts, 'bob', { encryptionMode: mode });
        artifactRows.seed('existing-review-record', encode({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1,
          reviewId: 'existing-review-record', title: 'Human Review' }),
        encode({ body: JSON.stringify(ReviewArtifactBodyV1Schema.parse({ v: 1, rounds: [{
          ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [],
        }] })) }), resource.dataEncryptionKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER);
        // Home authorization is covered by its server composed suite. This HTTP
        // boundary returns the ordinary missing-record response after observing
        // the real caller's signed JSON frame through its canonical decoder.
        artifacts.addHook('preHandler', async (request, reply) => {
          if (request.method === 'GET') {
            if (!contributed || request.headers.authorization !== `Bearer ${requesterToken}`) {
              return reply.code(401).send({ error: 'invalid_token' });
            }
            return;
          }
          const frame = decodeExternalActionHttpBodyV1(request.body);
          if (!frame) throw new Error('Expected signed Artifact read frame');
          if (contributed) {
            return reply.code(401).send({ error: 'invalid_token', authorizationRefusal: 'verification_purpose' });
          }
          observed.push({ path: request.url, effect: frame.headers['x-happier-action-effect'],
            authorization: frame.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER],
            signature: frame.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] });
          return reply.code(404).send({ error: 'artifact_not_found' });
        });
        await artifacts.ready();
        const target = await home(mode, [], { originalOwnAction: actionId, artifacts });
        const channel = await createRequesterCurrentnessSocketHarness();
        const serverId = configuration.activeServerId;
        const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-review-record', binding: {
          accountId: 'bob', custodianAccountId: 'alice', authentication: { kind: 'account', tokenEpoch: 7 },
          accountEncryptionMode: mode, serverIdentityId: homeIdentityId, machineId: 'alice-machine',
          installationId: 'alice-installation', actionId, requestId: 'review-record-request',
          requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'alice-machine' },
        } });
        let requester: Awaited<ReturnType<typeof admitRequesterAccountActionContext>> = null;
        try {
          requester = await runWithServerHttpBaseUrl(target.url, () => admitRequesterAccountActionContext({
            authorization: root, credentials, serverId, serverIdentityId: homeIdentityId,
            serverHttpBaseUrl: target.url, isCurrent: async () => true,
          }));
          if (!requester) throw new Error('Expected admitted Review requester');
          const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: requester.authorization,
            serverId, serverIdentityId: homeIdentityId, serverHttpBaseUrl: target.url, target: root.binding.target,
            installationId: root.binding.installationId, privateKey: target.privateKey, rootAdmitted: true });
          if (!authorization?.requesterHttpProjection) throw new Error('Expected Review requester HTTP projection');
          const daemonCredentials = contributed ? { ...credentials,
            token: mode === 'plain' ? token('account', 'alice') : requesterToken.replace('signature', 'older-signature') } : credentials;
          const deps = createCliActionDeps({ token: daemonCredentials.token, credentials: daemonCredentials, serverId,
            serverIdentityId: homeIdentityId, serverHttpBaseUrl: target.url, sessionId: '',
            externalActionMachineInstallationId: root.binding.installationId,
            externalActionMachineRequestPrivateKey: target.privateKey });
          const records = deps.reviewRecords?.({ surface: 'cli', authority: 'present_user',
            externalActionTarget: root.binding.target, externalActionExecutionAuthorization: authorization });
          if (!records) throw new Error('Expected real Review record port');
          expect(await records.read('new-review-record')).toBeNull();
          if (contributed) {
            // A 404 never opens content. This existing owner row also consumes
            // admitted Account mode when requester and installed credentials differ.
            expect(await records.read('existing-review-record')).toMatchObject({
              reviewId: 'existing-review-record', rounds: [{ state: 'completed', reviewerIds: [] }],
            });
            return;
          }
          const read = observed.find(request => request.path === '/v1/artifacts/new-review-record');
          expect(read).toMatchObject({ effect: actionId,
            authorization: root.token, signature: expect.any(String) });
        } finally { await requester?.dispose(); await channel.close(); await artifacts.close(); }
      });
    });

  it('refuses contributed Review records without retained requester custody instead of borrowing the installed Account', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'review-record-no-requester-' }, async () => {
      const bearers: unknown[] = [];
      const artifacts = fastify();
      artifacts.get('/v1/artifacts/:artifactId', async (request, reply) => {
        if (!request.headers.authorization) return reply.code(401).send({ error: 'invalid_token' });
        bearers.push(request.headers.authorization);
        return reply.code(404).send({ error: 'artifact_not_found' });
      });
      artifacts.post('/v1/artifacts/:artifactId', async (_request, reply) => reply.code(401).send({ error: 'invalid_token' }));
      await artifacts.ready();
      try {
        const target = await home('plain', [], { originalOwnAction: 'action.invoke', artifacts });
        const serverId = configuration.activeServerId;
        const custodian: StoredCredentials = { token: token('account', 'alice'), encryption: null, credentialProvenance: 'stored_session' };
        const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-contribution', binding: {
          accountId: 'bob', custodianAccountId: 'alice', authentication: { kind: 'account', tokenEpoch: 7 },
          accountEncryptionMode: 'plain', serverIdentityId: homeIdentityId, machineId: 'alice-machine',
          installationId: 'alice-installation', actionId: 'action.invoke', requestId: 'review-record-no-requester',
          requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'alice-machine' },
        } });
        const projected = await projectExternalActionRequesterHttpAuthorization({ authorization: root,
          serverId, serverIdentityId: homeIdentityId, serverHttpBaseUrl: target.url, target: root.binding.target,
          installationId: root.binding.installationId, privateKey: target.privateKey, rootAdmitted: true });
        const deps = createCliActionDeps({ token: custodian.token, credentials: custodian, serverId,
          serverIdentityId: homeIdentityId, serverHttpBaseUrl: target.url, sessionId: '',
          externalActionMachineInstallationId: root.binding.installationId,
          externalActionMachineRequestPrivateKey: target.privateKey });
        for (const authorization of projected ? [root, projected] : [root]) {
          const records = deps.reviewRecords?.({ surface: 'cli', authority: 'present_user',
            externalActionTarget: root.binding.target, externalActionExecutionAuthorization: authorization });
          if (!records) throw new Error('Expected real Review record port');
          await expect(records.read('new-review-record')).rejects.toBeDefined();
        }
        expect(bearers).not.toContain(`Bearer ${custodian.token}`);
      } finally { await artifacts.close(); }
    });
  });

  it.each(['same', 'installation', 'target', 'account', 'home', 'automation', 'api-token', 'child-defaults', 'parent-policy', 'caller-constraints'] as const)('reuses disclosed requester custody only for its exact installed target (%s)', async mismatch => {
    await withConfiguredDaemonTestHome({ prefix: 'ordinary-child-custody-' }, async () => {
      const events: string[] = [];
      const target = await home('plain', events, { originalOwnAction: 'agents.models.list',
        ...(mismatch === 'automation' ? { authorityCeiling: 'account_automation' as const } : {}) });
      const channel = await createRequesterCurrentnessSocketHarness();
      const credentials: StoredCredentials = { token: token(), encryption: null,
        credentialProvenance: mismatch === 'api-token' ? 'api_token' : 'stored_session' };
      const invocation = { caller: { kind: 'host' as const }, surface: 'cli' as const,
        authority: mismatch === 'automation' ? 'account_automation' as const : 'present_user' as const,
        ...(mismatch === 'caller-constraints' ? { workspaceWrites: 'deny' as const } : {}) };
      const sessionCreationDefaults = { context: {}, authoredChoices: {} };
      const retainedInvocation = mismatch === 'parent-policy'
        ? { ...invocation, requesterPolicy: { actionId: 'agents.models.list' as const,
          requestId: 'parent-request', approvalRequired: false } }
        : mismatch === 'same' || mismatch === 'child-defaults' || mismatch === 'caller-constraints'
          ? { ...invocation, sessionCreationDefaults } : invocation;
      const source = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'already-admitted-parent', binding: {
        accountId: 'bob', custodianAccountId: 'alice', authentication: { kind: 'account', tokenEpoch: 7 },
        accountEncryptionMode: 'plain', serverIdentityId: homeIdentityId,
        machineId: mismatch === 'target' ? 'other-machine' : 'alice-machine',
        installationId: mismatch === 'installation' ? 'other-installation' : 'alice-installation',
        actionId: 'agents.models.list', requestId: 'parent-request', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({
          v: 1, requestId: 'parent-request', target: { kind: 'machine', machineId: 'alice-machine' }, input: ownMachineInput }),
        target: { kind: 'machine', machineId: mismatch === 'target' ? 'other-machine' : 'alice-machine' },
      } });
      let requester: Awaited<ReturnType<typeof admitRequesterAccountActionContext>> = null;
      try {
        requester = await runWithServerHttpBaseUrl(target.url, () => admitRequesterAccountActionContext({
          authorization: source, credentials, invocation: retainedInvocation,
          serverId: configuration.activeServerId, serverIdentityId: homeIdentityId,
          serverHttpBaseUrl: target.url, isCurrent: async () => true,
        }));
        expect(requester).not.toBeNull();
        if (!requester) throw new Error('Expected admitted requester custody');
        const result = await dispatchOriginalAccountAction({ actionId: 'agents.models.list', input: ownMachineInput,
          requestId: 'request-1', target: { kind: 'machine', machineId: 'alice-machine' },
          credentials: mismatch === 'account' ? { ...credentials, token: credentials.token.replace('signature', 'other-signature') } : credentials,
          serverHttpBaseUrl: target.url, serverIdentityId: mismatch === 'home' ? 'other-home' : homeIdentityId,
          authority: invocation.authority,
          invocation: mismatch === 'child-defaults' ? { ...invocation, sessionCreationDefaults }
            : mismatch === 'caller-constraints' ? { ...invocation, workspaceWrites: 'allow' } : invocation,
          requesterCustody: requester.authorization });
        // Automation keeps its own authority: Home holds the root to it and the Machine reads it from the sealed call.
        if (mismatch === 'same' || mismatch === 'parent-policy' || mismatch === 'automation') {
          expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: ownMachineResult });
          expect(events).toContain('dispatch');
          const delivered = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
          const opened = openExternalActionRequesterAccountContextV1({ authorization: delivered.executionAuthorization,
            machineId: 'alice-machine', installationId: 'alice-installation', serverIdentityId: homeIdentityId,
            purpose: { kind: 'external_action' }, installationXWing: installationXWingFixture(target.privateKey), includeInvocation: true });
          expect(opened?.invocation).toEqual(invocation);
          expect(opened?.credentials.token).toBe(tokenOnAliceMachine);
        } else {
          expect(result).toMatchObject({ ok: false, errorCode: mismatch === 'api-token'
            ? 'requester_account_material_unavailable' : 'admission_unavailable' });
          if (mismatch === 'child-defaults' || mismatch === 'caller-constraints') {
            expect(result).toMatchObject({ effectAttempted: false, failureCause: { phase: 'dispatch.retained_requester' } });
          }
          expect(events).not.toContain('dispatch');
        }
      } finally { await requester?.dispose(); await channel.close(); }
    });
  });
  it.each(['plain', 'e2ee'] as const)('assigns the App Machine telemetry role as the requester’s own Account work inside a foreign host daemon (%s)', async mode => {
    // F14: Alice's hosting Machine runs Bob's collector deploy; the enrolled App Machine is Bob's own.
    // Both role calls address that Machine with Bob's credentials; neither borrows nor returns to the host.
    await withTempDir('happier-app-machine-role-', async taskDir => {
      const originalConfiguration = { serversDir: configuration.serversDir };
      Object.assign(configuration, { serversDir: join(taskDir, 'servers') });
      try {
        const events: string[] = [];
        const machineReads: Array<string | undefined> = [];
        let path: string | undefined;
        const credentials: StoredCredentials = { token: token(), credentialProvenance: 'stored_session',
          encryption: mode === 'plain' ? null : { type: 'legacy', secret: new Uint8Array(32).fill(23) } };
        const target = await home(mode, events, { custodianAccountId: 'bob', machineRole: 'manage',
          originalOwnAction: 'machines.roles.set', localDaemon: true, publishedMachineContent: true,
          onRequestPath: value => { path = value; },
          onRequestAuthorization: authorization => { if (path === '/v1/machines/alice-machine') machineReads.push(authorization); },
          ownExecution: { ok: true, result: { status: 'applied', policy: { active: [DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1] }, metadataVersion: 1 } } });
        // The host daemon's own publication: Alice's Machine and Account, on this Home.
        const hostDir = join(configuration.serversDir, homeIdentityId);
        await mkdir(hostDir, { recursive: true });
        await writeFile(join(hostDir, 'daemon.state.json'), JSON.stringify({ pid: process.pid, httpPort: Number(new URL(target.url).port),
          startedAt: Date.now(), startedWithCliVersion: 'test', machineId: 'host-machine', accountId: 'alice', controlToken: 'host-control' }));
        // Each mode signs in the same token afresh: its Account Settings scope starts empty.
        resetActiveAccountSettingsSnapshotForTests(); resetInMemoryAccountSettingsContextForTests();
        await enableAppMachineTelemetryRole({ credentials, credentialProfileId: homeIdentityId, serverId: homeIdentityId, serverHttpBaseUrl: target.url,
          machineId: 'alice-machine', context: { surface: 'cli', authority: 'present_user' } });
        expect(machineReads.length).toBeGreaterThan(0);
        expect(machineReads.every(authorization => authorization === `Bearer ${credentials.token}`)).toBe(true);
        // One admission, for the Machine-placed set; the Account-placed read needs none.
        expect(events).toEqual(['home-authorized', 'dispatch']);
        expect(ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived()).executionAuthorization?.binding)
          .toMatchObject({ actionId: 'machines.roles.set', accountId: 'bob', custodianAccountId: 'bob',
            target: { kind: 'machine', machineId: 'alice-machine' } });
        expect(terminal.prompts).toEqual([]);
      } finally { Object.assign(configuration, originalConfiguration); }
    });
  });

  it.each(['stop', 'delete'] as const)('sends a foreign Manage %s through the installation codec without sharing Account material', async intent => {
    const actionId = intent === 'delete' ? 'machines.managed.delete' : 'machines.managed.power.set';
    const events: string[] = [];
    const target = await home('e2ee', events, { machineRole: 'manage', originalOwnAction: actionId,
      managedEnrollmentAccountId: 'alice' });
    const input = { homeId: homeIdentityId, managedId: 'retained-machine', intent, when: 'now',
      expectedRevision: 0, ...(intent === 'delete' ? { reviewedDependencies: true } : {}) };
    const result = await dispatchOriginalAccountAction({ actionId, input, requestId: 'request-1',
      target: { kind: 'machine', machineId: 'alice-machine' }, credentials: { token: token(), encryption: null },
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId });
    expect(result).toMatchObject({ ok: false, errorCode: 'fixture_receipt' });
    expect(events).toContain('dispatch');
    const delivered = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    expect(delivered.envelope).toMatchObject({ v: 2, managedAdmission: { actionId, input } });
    const receiver = { authorization: delivered.executionAuthorization, machineId: 'alice-machine',
      installationId: 'alice-installation', serverIdentityId: homeIdentityId, installationXWing: installationXWingFixture(target.privateKey) };
    expect(openManagedControllerActionCodecV1(receiver)).not.toBeNull();
    expect(openExternalActionRequesterAccountContextV1({ ...receiver, purpose: { kind: 'external_action' } })).toBeNull();
  });
  it.each(['plain', 'e2ee'] as const)('forwards exact Account power admission without selecting a native recovery controller (%s)', async mode => {
    const events: string[] = [];
    const target = await home(mode, events, { custodianAccountId: 'bob', originalOwnAction: 'machines.managed.power.set',
      scopedControllerMismatch: 'account-owned' });
    const input = { homeId: homeIdentityId, managedId: 'retained-machine', intent: 'stop', when: 'after-idle' };
    const result = await dispatchOriginalAccountAction({ actionId: 'machines.managed.power.set', input, requestId: 'request-1',
      target: { kind: 'machine', machineId: 'alice-machine' }, credentials: { token: token(), encryption: mode === 'plain' ? null
        : { type: 'legacy', secret: new Uint8Array(32).fill(23) } }, serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId });
    expect(result).toMatchObject({ ok: false, errorCode: 'fixture_receipt' });
    expect(events).toEqual(['home-authorized', 'dispatch']);
    const delivered = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    expect(delivered.executionAuthorization?.binding.managedAdmission).toEqual({ actionId: 'machines.managed.power.set', input });
  });
  it.each(['plain', 'e2ee'] as const)('binds acquire through the envelope digest without a recovery projection (%s)', async mode => {
    const events: string[] = [];
    const target = await home(mode, events, { custodianAccountId: 'bob', originalOwnAction: 'machines.managed.acquire' });
    const input = ManagedMachineActionInputSchemasV1['machines.managed.acquire'].parse({
      enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' },
      selection: { kind: 'one-off', homeId: homeIdentityId,
        controller: { machineId: 'alice-machine', installationId: 'alice-installation' },
        launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false },
    });
    const result = await dispatchOriginalAccountAction({ actionId: 'machines.managed.acquire', input,
      requestId: 'request-1', target: { kind: 'machine', machineId: 'alice-machine' },
      credentials: { token: token(), encryption: mode === 'plain' ? null
        : { type: 'legacy', secret: new Uint8Array(32).fill(23) } },
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId });
    expect(result).toMatchObject({ ok: false, errorCode: 'fixture_receipt' });
    expect(events).toEqual(['home-authorized', 'dispatch']);
    const delivered = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    expect(delivered.executionAuthorization?.binding.managedAdmission).toBeUndefined();
  });
  it.each([
    ['account-owned', 'controller_unavailable'],
    ['parent', 'controller_retired'],
  ] as const)('refuses managed Exec against a %s controller before dispatch', async (scopedControllerMismatch, errorCode) => {
    const events: string[] = [];
    const actionId = 'machines.managed.exec';
    const target = await home('plain', events, { custodianAccountId: 'bob', originalOwnAction: actionId,
      scopedManagedController: true, scopedControllerMismatch });
    const result = await dispatchOriginalAccountAction({ actionId,
      input: { homeId: homeIdentityId, managedId: 'retained-machine', argv: ['true'] },
      requestId: 'request-1', target: { kind: 'machine', machineId: 'alice-machine' },
      credentials: { token: token(), encryption: null }, serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId });
    expect(result).toMatchObject({ ok: false, errorCode, effectAttempted: false });
    expect(events).toEqual(['managed-read']);
  });
  it.each(['plain', 'e2ee'] as const)('inspects the exact managed controller with an invocation codec and no requester credentials (%s)', async mode => {
    const events: string[] = [];
    const target = await home(mode, events, { scopedManagedController: true, inventoryUnavailable: true,
      originalOwnAction: 'machines.managed.inspect' });
    const credentials: StoredCredentials = { token: token(), credentialProvenance: 'stored_session',
      encryption: mode === 'plain' ? null : { type: 'legacy', secret: new Uint8Array(32).fill(23) } };
    const result = await dispatchOriginalAccountAction({ actionId: 'machines.managed.inspect',
      input: { homeId: homeIdentityId, managedId: 'retained-machine' }, requestId: 'request-1',
      target: { kind: 'machine', machineId: 'alice-machine' }, credentials,
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, });
    expect(result).toEqual({ ok: true, result: { inspected: true } });
    expect(events).toEqual(['managed-read', 'home-authorized', 'dispatch']);
  });
  it.each(['parent', 'installation', 'resource', 'account-owned', 'wrong-home'] as const)('refuses managed controller %s substitution before installed delivery', async scopedControllerMismatch => {
    const events: string[] = [];
    const target = await home('plain', events, { scopedManagedController: true, inventoryUnavailable: true,
      originalOwnAction: 'machines.managed.inspect',
      scopedControllerMismatch: scopedControllerMismatch === 'wrong-home' ? undefined : scopedControllerMismatch });
    const result = await dispatchOriginalAccountAction({ actionId: 'machines.managed.inspect',
      input: { homeId: scopedControllerMismatch === 'wrong-home' ? 'srv_other_home' : homeIdentityId, managedId: 'retained-machine' }, requestId: 'request-1',
      target: { kind: 'machine', machineId: 'alice-machine' }, credentials: { token: token(), encryption: null },
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId });
    expect(result).toMatchObject({ ok: false, errorCode: scopedControllerMismatch === 'wrong-home' ? 'server_target_mismatch'
      : scopedControllerMismatch === 'parent' ? 'controller_retired'
        : scopedControllerMismatch === 'account-owned' ? 'controller_unavailable' : 'admission_unavailable' });
    expect(events).not.toContain('dispatch');
    if (scopedControllerMismatch === 'resource') expect(events).toEqual(['managed-read', 'home-authorized']);
  });
  it.each(['localServices.launcher.start', 'localServices.actions.stopManaged', 'localServices.actions.restartManaged',
    'projects.service.relocate', 'projects.open', 'projects.worker.status', 'projects.worker.copy.retire', 'deployments.prepare',
    'machines.processes.list', 'machines.vitals.get', 'machines.guard.get', 'machines.work.summary.get',
    'scm.diffSummary.generate', 'scm.diffSummary.draftPullRequest', 'scm.diffSummary.refine',
    'scm.diffSummary.addOutputs', 'scm.diffSummary.discuss'] as const)(
    'retains Home Machine admission instead of the own-Account shortcut for %s', async actionId => {
      const events: string[] = [];
      const target = await home('plain', events, { custodianAccountId: 'bob', originalOwnAction: actionId,
        ownExecution: { ok: false, errorCode: 'fixture_receipt', error: 'fixture_receipt' } });
      const input = actionId === 'deployments.prepare' ? DeploymentPrepareInputV1Schema.parse({ projectSourceId: 'source', sourceRevision: 1,
          repository: { kind: 'github', deployment: 'https://github.com', repository: 'prepare/app' }, baseCommit: 'a'.repeat(40),
          workspace: { kind: 'workspace-ref', serverId: homeIdentityId, id: 'workspace' },
          sessionRef: { serverId: homeIdentityId, sessionId: 'preparation-session' } }) : {};
      const result = await dispatchOriginalAccountAction({ actionId, input, requestId: 'request-1',
        target: { kind: 'machine', machineId: 'alice-machine' },
        credentials: { token: token(), encryption: null, credentialProvenance: 'stored_session' },
        serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, foreignTargetOnly: true });
      expect(result).toMatchObject({ ok: false, errorCode: 'fixture_receipt' });
      const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
      expect(received.executionAuthorization?.binding).toMatchObject({ actionId, machineId: 'alice-machine',
        installationId: 'alice-installation', accountId: 'bob', custodianAccountId: 'bob' });
      expect(events).toEqual(['home-authorized', 'dispatch']);
    });

  it.each([
    { actionId: 'machines.agentIsolation.set', viaCli: false, input: { machineId: 'alice-machine', enabled: true, expectedMetadataVersion: 10,
      expectedPolicy: { enabled: false }, expectedPlanDigest: 'a'.repeat(64) } },
    { actionId: 'machines.services.list', viaCli: false, input: { machineId: 'alice-machine' } },
    // The native output fixture's empty role-policy mutation is a default-only
    // confirmation owner, outside the retained native proof families.
    { actionId: 'machines.roles.set', viaCli: false, input: MachineRolesSetInputV1Schema.parse({ serverId: homeIdentityId,
      machineId: 'alice-machine', expectedPolicy: { active: [] }, expectedMetadataVersion: 1, policy: { active: [] } }) },
    { actionId: 'machines.agentIsolation.set', viaCli: true, input: { machineId: 'alice-machine', enabled: true, expectedMetadataVersion: 10,
      expectedPolicy: { enabled: false }, expectedPlanDigest: 'a'.repeat(64) } },
    { actionId: 'machines.agentIsolation.set', viaCli: 'approval', input: { machineId: 'alice-machine', enabled: true, expectedMetadataVersion: 10,
      expectedPolicy: { enabled: false }, expectedPlanDigest: 'a'.repeat(64) } },
  ] as const)('retains carried native Machine confirmation in signed own-Account delivery ($actionId, CLI: $viaCli)', async ({ actionId, input, viaCli }) => {
    const events: string[] = [];
    const target = await home('plain', events, { custodianAccountId: 'bob', originalOwnAction: actionId, machineRole: 'manage',
      ownExecution: { ok: false, errorCode: 'fixture_receipt', error: 'fixture_receipt' } });
    const machineTarget = { kind: 'machine' as const, machineId: 'alice-machine' };
    const invocation = { caller: { kind: 'host' as const }, surface: viaCli ? 'cli' as const : 'ui' as const, authority: 'present_user' as const,
      ...(viaCli ? { defaultSessionId: 'confirmed-session' } : {}),
      presentUserConfirmation: { actionId, requestId: 'request-1', accountId: 'bob', serverId: homeIdentityId,
        target: machineTarget, inputDigest: computeActionInputApprovalDigestV1(actionId, input),
        reviewDigest: computeActionReviewDigestV1(actionId, { actionArgs: input, preview: { machineId: machineTarget.machineId } }) } };
    const credentials: StoredCredentials = { token: token(), encryption: null, credentialProvenance: 'stored_session' };
    const result = viaCli
      ? await createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
        serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId, machineId: machineTarget.machineId,
        actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }),
          // A witnessed approval delegates its Account Ask through the real
          // persisted policy owner, rather than a runtime-only policy override.
          ...(viaCli === 'approval' ? { getAccountSettings: () => ({}) } : {}) },
      }).execute(actionId, input, { surface: 'cli', actionRequestId: 'request-1', authority: 'present_user', defaultSessionId: 'confirmed-session',
        ...(viaCli === 'approval' ? { presentUserApproval: { actionId, requestId: 'request-1',
          inputDigest: invocation.presentUserConfirmation.inputDigest, reviewDigest: invocation.presentUserConfirmation.reviewDigest } }
          : { presentUserConfirmation: invocation.presentUserConfirmation }) })
      : await dispatchOriginalAccountAction({ actionId, input, requestId: 'request-1', target: machineTarget,
        credentials, serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user', invocation });
    expect(result).toMatchObject({ ok: false, errorCode: 'fixture_receipt' });
    const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    expect(received.executionAuthorization?.binding).toMatchObject({ actionId, accountId: 'bob', custodianAccountId: 'bob',
      machineId: machineTarget.machineId, installationId: 'alice-installation' });
    expect(openExternalActionRequesterAccountContextV1({ authorization: received.executionAuthorization,
      installationXWing: installationXWingFixture(target.privateKey), purpose: { kind: 'external_action' }, machineId: machineTarget.machineId,
      installationId: 'alice-installation', serverIdentityId: homeIdentityId, includeInvocation: true }))
      .toMatchObject({ invocation });
    expect(events).toEqual(['home-authorized', 'dispatch']);
  });

  it('keeps Account sharing outside native Machine proof selection', async () => {
    const events: string[] = [];
    const actionId = 'machines.access.grant.set' as const;
    const target = await home('plain', events, { custodianAccountId: 'bob', originalOwnAction: actionId });
    const result = await dispatchOriginalAccountAction({ actionId, input: { serverId: homeIdentityId, machineId: 'alice-machine',
      principal: { kind: 'account', accountId: 'other-person' }, level: 'view' }, requestId: 'request-1',
      target: { kind: 'machine', machineId: 'alice-machine' },
      credentials: { token: token(), encryption: null, credentialProvenance: 'stored_session' },
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user', foreignTargetOnly: true });
    expect(result).toBeNull();
    expect(target.readReceived()).toBeUndefined();
    expect(events).toEqual([]);
  });

  it('carries a one-off quiet-report choice on a signed plain Restricted Session start', async () => {
    const actionId = 'session.spawn_new' as const;
    const target = await home('plain', [], { originalOwnAction: actionId, restrictedSessionBirth: true, publishedMachineContent: true });
    const machineId = 'alice-machine';
    const placement = { serverId: homeIdentityId, machineId };
    const executor = createCliActionExecutorFromCredentials({
      credentials: { token: token(), encryption: null, credentialProvenance: 'stored_session' },
      externalActionClient: true, machineId, serverId: homeIdentityId, serverApiUrl: target.url, serverIdentityId: homeIdentityId,
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) },
    });
    const result = await executor.execute(actionId, { creationKey: 'plain-requester-quiet-report', executionTarget: placement,
      sessionPlacement: { kind: 'machine', target: placement }, directory: { kind: 'managed' }, permissionMode: 'default',
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      startSettings: { coordinationHelperQuietReport: { afterMinutes: null } } },
    { surface: 'cli', authority: 'present_user', actionRequestId: 'request-1' });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success', sessionId: 'created-session' } });
    const delivered = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    expect(delivered.executionAuthorization?.binding).toMatchObject({ accountId: 'bob', custodianAccountId: 'alice' });
    expect(delivered.envelope).toMatchObject({ v: 1, startValues: { sessionStartSettings: {
      startSettingsApplied: { coordinationHelperQuietReport: { value: { afterMinutes: null }, source: 'request' } },
      quietReport: { value: { afterMinutes: null }, source: 'request' },
    } } });
  });

  it('applies the person\'s own rules first when their start carries no sign-in and their Account has no encryption', async () => {
    const events: string[] = [];
    const actionId = 'session.spawn_new' as const;
    const target = await home('plain', events, { originalOwnAction: actionId, restrictedSessionBirth: true, publishedMachineContent: true });
    const placement = { serverId: homeIdentityId, machineId: 'alice-machine' };
    const start = { actionId, requestId: 'request-1',
      input: { creationKey: 'plain-own-rules', executionTarget: placement, directory: { kind: 'path', path: '/tmp' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
      target: { kind: 'machine' as const, machineId: placement.machineId },
      credentials: { token: token(), encryption: null, credentialProvenance: 'stored_session' as const },
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user' as const };
    const decidedHere = { ok: false as const, errorCode: 'action_disabled', error: 'action_disabled' };
    await expect(dispatchOriginalAccountAction({ ...start, runRestrictedSpawnWithBeforeActions: async () => decidedHere })).resolves.toEqual(decidedHere);
    expect(target.readReceived()).toBeUndefined();
    expect(events).toEqual([]);
  });

  it.each(['CLI memory on', 'CLI memory off', 'Session Agent', 'another person’s lead',
    'Session Agent without an owner view', 'unreadable Memory Doc'] as const)(
    'carries the saved Crew row’s memory on a scoped CLI start (%s)', async scenario => {
      const actionId = 'session.spawn_new' as const;
      const missingOwnerView = scenario === 'Session Agent without an owner view';
      const missingMemoryDoc = scenario === 'unreadable Memory Doc';
      const isAgent = scenario === 'Session Agent' || missingOwnerView;
      const otherLead = scenario === 'another person’s lead';
      const memoryEnabled = scenario !== 'CLI memory off';
      const leadId = 'crew-lead';
      const credentials: StoredCredentials = { token: token(), encryption: null, credentialProvenance: 'stored_session' };
      const backendTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
      const placement = { serverId: homeIdentityId, machineId: 'alice-machine' };
      const { snapshotSessionRolesAtSpawnV1 } = await import('@happier-dev/protocol/prompts/roles/sessionRolesSnapshot');
      const { MemoryDocBodyV1Schema } = await import('@happier-dev/protocol/prompts/library/memoryDocV1');
      const { SessionCreationTargetPreparationResultV1Schema } = await import('@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1');
      const { artifactReadResponse } = await import('@/testkit/http/artifactHome');
      const attachment = { id: 'crew-memory', ref: { kind: 'doc', artifactId: 'crew-memory' },
        enabled: true, placement: 'system_append' } as const;
      const memoryFact = 'Keep coverage for the parser.';
      const metadata = createTestMetadata({ machineId: 'lead-machine', path: '/tmp',
        work: { memoryEnabled, promptStack: [attachment], sessionRolesV1: snapshotSessionRolesAtSpawnV1({ roles: {},
          crew: { source: { kind: 'account' }, rows: [{
            rowId: 'worker', as: 'session', label: 'Worker', job: 'Read the diff',
            setup: { kind: 'custom', setup: { placement: { fixed: placement, directory: '/tmp' } } },
          }] },
        }) } });
      const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
        credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain', metadata, agentState: null });
      const lead = { ...createSessionNotificationContextFixture(leadId), ownerAccountId: otherLead ? 'third-account' : 'bob',
        active: true, encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: fields.sharedMetadata.ciphertext,
        ownerMetadata: fields.ownerMetadata, agentState: fields.agentState };
      const artifact = { id: attachment.ref.artifactId, ownerAccountId: 'bob', access: 'owner', publicAudience: 'none',
        encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, kindHint: 'memory_doc.v1',
        header: encodePlainArtifactStoredContent({ v: 1, kind: 'memory_doc.v1', title: 'Crew memory' }),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(MemoryDocBodyV1Schema.parse({
          v: 1, index: [{ id: 'fact', text: memoryFact, createdAtMs: 1, sourceSessionRef: null }], topics: [],
        })) }) };
      const artifacts = fastify();
      const memoryReads: (string | undefined)[] = [];
      artifacts.get('/v1/artifacts', async request => artifactListResponse(request.url, []));
      artifacts.get('/v1/artifacts/:artifactId', async request => {
        memoryReads.push(request.headers.authorization);
        return artifact;
      });
      artifacts.post('/v1/artifacts/read', async request => artifactReadResponse(request.body, id => {
        if (id !== artifact.id) return null;
        memoryReads.push(request.headers.authorization);
        return missingMemoryDoc ? null : artifact;
      }).data);
      await artifacts.ready();
      onTestFinished(() => artifacts.close());
      const events: string[] = [];
      const paths: (string | undefined)[] = [];
      let directoryPrepared = false;
      const target = await home('plain', events, { originalOwnAction: actionId, restrictedSessionBirth: true,
        publishedMachineContent: true, artifacts,
        prepareSessionDirectory: packet => {
          expect(packet).toMatchObject({ method: `${placement.machineId}:${RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT}` });
          directoryPrepared = true;
          return SessionCreationTargetPreparationResultV1Schema.parse({ ok: true, directory: '/tmp',
            directoryKind: 'path', directoryCreationRequired: false, checkout: null });
        },
        onRequestPath: path => paths.push(path),
        requesterPlainMemorySettings: { memoryUseInNewBots: !memoryEnabled, memoryUseInNewSessions: !memoryEnabled },
        restrictedProfile: { installationXWingPublicKey: encodeBase64(new Uint8Array(1216).fill(22), 'base64url'), observeGrants: async () => {},
          read: url => {
            if (url.pathname === `/v2/sessions/${leadId}`) {
              return { session: missingOwnerView && directoryPrepared
                ? { ...lead, effectiveAccess: undefined, share: { accessLevel: 'view', canApprovePermissions: false }, ownerMetadata: undefined }
                : lead };
            }
            return url.pathname === ACP_CATALOG_ROWS_ROUTE_V1 ? { status: 'absent' } : undefined;
          } },
      });
      await withConfiguredDaemonTestHome({ prefix: 'scoped-crew-memory-',
        env: { HAPPIER_ACTIVE_SERVER_ID: homeIdentityId, HAPPIER_SERVER_URL: target.url },
      }, async () => {
        resetInMemoryAccountSettingsContextForTests();
        onTestFinished(resetInMemoryAccountSettingsContextForTests);
        const serverId = configuration.activeServerId;
        const actionsSettingsProvider = {
          getActionsSettings: () => normalizeActionsSettingsV1({ v: 1,
            approvalWaivedSurfaces: { [actionId]: ['cli', 'agent'] } }),
          getAccountSettings: () => accountSettingsParse({}),
          getAccountRoleOverrides: () => ({ status: 'ready' as const, overrides: {} }),
        };
        const executor = isAgent ? createCliActionExecutor({
          token: credentials.token, credentials, serverId, serverIdentityId: homeIdentityId, serverHttpBaseUrl: target.url,
          sessionId: leadId, mode: 'plain', ctx: null, actionsSettingsProvider,
          getCurrentSessionMetadata: () => metadata, getCurrentSessionBackendTarget: () => backendTarget,
          getCurrentAppliedChildSelection: () => ({ status: 'applied', backendTarget, modelId: null, connectedServices: null }),
        }) : createCliActionExecutorFromCredentials({
          credentials, serverId, serverIdentityId: homeIdentityId, serverApiUrl: target.url, actionsSettingsProvider,
        });
        const context: ActionExecutorContext = {
          serverId, serverIdentityId: homeIdentityId, actionRequestId: 'request-1',
          ...(isAgent ? { surface: 'agent', authority: 'account_automation', runtimeAccountId: 'bob',
            callerPermissionMode: 'default', defaultSessionId: leadId, defaultSessionMachineId: 'lead-machine',
            causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
            actionCaller: { kind: 'session', sessionId: leadId, starterDepth: 0, turnDepth: 0 } }
            : { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } }),
        };
        const result = await executor.execute(actionId, { creationKey: 'scoped-crew-memory', crewRowId: 'worker',
          manager: { sessionId: leadId } }, context);
        if (otherLead) {
          expect(result, JSON.stringify(paths)).toMatchObject({ ok: false, errorCode: 'crew_row_unavailable' });
          expect(target.readReceived()).toBeUndefined();
          expect(events).toEqual([]);
          expect(memoryReads).toEqual([]);
          return;
        }
        if (missingOwnerView || missingMemoryDoc) {
          expect(result, JSON.stringify({ result, events, paths })).toMatchObject(missingOwnerView
            ? { ok: false, errorCode: 'context_source_unavailable' }
            : { ok: false, errorCode: 'preparation_pending', details: { reason: 'unavailable' } });
          expect(target.readReceived()).toBeUndefined();
          expect(events).toEqual([]);
          expect(memoryReads).toEqual(missingMemoryDoc ? [`Bearer ${credentials.token}`] : []);
          return;
        }
        expect(result, JSON.stringify({ result, events, paths, memoryReads: memoryReads.length })).toMatchObject({ ok: true });
        const delivered = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
        expect(delivered.executionAuthorization?.binding).toMatchObject({ accountId: 'bob', custodianAccountId: 'alice' });
        expect(delivered.envelope).toMatchObject({ v: 1, target: { machineId: placement.machineId },
          startValues: { crewLeadMemoryEnabled: memoryEnabled },
          input: { promptStack: [attachment] } });
        const blocks = delivered.envelope.v === 1 ? delivered.envelope.startValues?.prompts?.sessionBlocks ?? [] : [];
        expect(blocks.some(block => block.includes(memoryFact))).toBe(memoryEnabled);
        expect(memoryReads.length).toBeGreaterThan(0);
        expect(new Set(memoryReads)).toEqual(new Set([`Bearer ${credentials.token}`]));
      });
    });

  it.each(['classified', 'own computer', 'unclassified', 'observed', 'refused'] as const)('uses no requester credentials for a Restricted Session (%s)', async classification => {
    const events: string[] = [];
    const actionId = 'session.spawn_new' as const;
    const target = await home('plain', events, { originalOwnAction: actionId, restrictedSessionBirth: true,
      omitMachineAccessClass: classification === 'unclassified', publishedMachineContent: true,
      requesterPlainMemorySettings: { memoryUseInNewBots: classification !== 'classified', memoryUseInNewSessions: classification === 'observed' },
      // The person chose Restricted for this computer of their own.
      ...(classification === 'own computer' ? { custodianAccountId: 'bob', machineRole: 'manage' as const } : {}),
      operationRefused: classification === 'refused' });
    const placement = { serverId: homeIdentityId, machineId: 'alice-machine' };
    const result = await dispatchOriginalAccountAction({ actionId, requestId: 'request-1',
      input: { creationKey: 'foreign-placed-session', executionTarget: placement, sessionPlacement: { kind: 'machine', target: placement },
        directory: { kind: 'path', path: '/tmp' }, permissionMode: 'default', roleId: 'reviewer',
        ...(classification === 'classified' ? { identity: { bot: { kind: 'bot' } } } : {}),
        ...(classification === 'own computer' ? { memoryEnabled: true } : {}),
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        // A caller that asked for the accepted receipt (the app's composer does) joins it itself.
        ...(classification === 'observed' ? { observeSessionCommit: true } : {}) },
      target: { kind: 'machine', machineId: placement.machineId },
      credentials: { token: token(), encryption: null, credentialProvenance: 'stored_session' },
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user' });
    if (classification === 'unclassified') {
      expect(result).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
      expect(target.readReceived()).toBeUndefined();
      expect(events).toEqual([]);
      return;
    }
    const published = ['home-authorized', 'dispatch', 'requester-access-key', 'requester-selected-grants'];
    if (classification === 'observed') {
      expect(result).toMatchObject({ ok: true, result: { type: 'pending', outcome: 'accepted', sessionId: 'created-session' } });
      expect(events).toEqual(published);
    } else {
      // The receipt only let the person publish; the start's caller gets exactly its own start's final result,
      // or its typed refusal, and nothing else from the receiving Machine.
      expect(result).toEqual(classification === 'refused'
        ? projectSessionSpawnNewRefusalFailureV1(refusedStart) : { ok: true, result: joinedStart });
      expect(events).toEqual([...published, 'requester-operation-authorized', 'requester-operation-read']);
    }
    const delivered = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    expect(delivered.envelope.v === 1 && delivered.envelope.input).toMatchObject({ observeSessionCommit: true,
      memoryEnabled: classification === 'own computer' || classification === 'observed' });
    expect(delivered.envelope).toMatchObject({ v: 1, startValues: {
      gitIdentity: { name: 'Guest Commit Author', email: 'guest-author@example.test' },
    } });
    // The start brings the Role it names, readable. This Home has no changes to read, and the start says so.
    expect(delivered.envelope.v === 1 && delivered.envelope.startValues?.roles).toEqual(
      { changes: { status: 'unavailable' }, own: { status: 'ready', entries: [] }, leftOut: [] });
    expect(delivered.executionAuthorization?.requesterAccountContext).toBeUndefined();
    expect(delivered.executionAuthorization?.installationRecipient).toBeUndefined();
  });

  it.each([['their own Restricted computer', 'bob', true], ['a computer of the person who shared it', 'olivia', true],
    ['anybody else\u2019s computer', 'alice', false]] as const)('sends a secret somebody shared with the person to %s only as its owner allows', async (_case, custodianAccountId, goes) => {
    const actionId = 'session.spawn_new' as const;
    const ref = formatSharedSavedSecretRefV1('shared-key');
    const catalog = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{ id: 'mine', name: 'mine', title: 'Mine', launch: { kind: 'command', command: '/guest/mine' },
      env: { HEADER: { t: 'template', template: 'Bearer {token}', vars: { token: { t: 'savedSecret', secretId: ref } } } }, createdAt: 1, updatedAt: 1 }] });
    const target = await home('plain', [], { originalOwnAction: actionId, restrictedSessionBirth: true, publishedMachineContent: true, custodianAccountId,
      ...(custodianAccountId === 'bob' ? { machineRole: 'manage' as const } : {}),
      requesterSavedSecrets: { resources: [{ resourceId: 'shared-key', encryptionMode: 'plain', recipientEnvelope: null,
        entry: { ref, source: 'shared_resource', relationship: 'recipient', ownerAccountId: 'olivia', name: 'Shared', kind: 'token', revision: 1, materialStatus: 'ready',
          capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
        storedContent: { t: 'plain', v: { v: 1, name: 'Shared', kind: 'token', value: 'shared-value' } } }] },
      restrictedProfile: { observeGrants: async () => {}, read: url => url.pathname === ACP_CATALOG_ROWS_ROUTE_V1
        ? { status: 'present', revision: 1, content: { t: 'plain', v: catalog } } : undefined } });
    const placement = { serverId: homeIdentityId, machineId: 'alice-machine' };
    const result = await dispatchOriginalAccountAction({ actionId, requestId: 'request-1',
      input: { creationKey: 'with-shared-secret', executionTarget: placement, sessionPlacement: { kind: 'machine', target: placement },
        directory: { kind: 'path', path: '/tmp' }, permissionMode: 'default',
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'mine' } },
      target: { kind: 'machine', machineId: placement.machineId },
      credentials: { token: token(), encryption: null, credentialProvenance: 'stored_session' },
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user' });
    if (goes) {
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
      expect(target.readReceived()).toBeDefined();
    } else {
      expect(result).toMatchObject({ ok: false, errorCode: 'saved_secret_unavailable', effectAttempted: false, details: { name: 'HEADER', reason: 'not_shareable' } });
      expect(target.readReceived()).toBeUndefined();
    }
    expect(JSON.stringify([result, target.readReceived()])).not.toContain('shared-value');
  });

  it.each([false, true])('reads all pinned Profile Secrets once after accepted birth (withdrawn: %s)', async withdrawn => {
    const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    const installationXWingSeed = new Uint8Array(32).fill(25);
    const recipient = await createXWingDraft11Recipient(installationXWingSeed);
    const id = 'restricted-profile';
    const secrets = [
      { name: 'FIRST_TOKEN', resourceId: 'first-resource', revision: 3 },
      { name: 'SECOND_TOKEN', resourceId: 'second-resource', revision: 9 },
    ].map(secret => ({ ...secret, ref: formatSharedSavedSecretRefV1(secret.resourceId) }));
    const record = ProfileRecordV1Schema.parse({ v: 1, id, enabled: true, promptStack: [],
      secretBindings: Object.fromEntries(secrets.map(({ name, ref }) => [name, ref])),
      definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id, name: 'Restricted fixture',
        createdAt: 1, updatedAt: 2, envVarRequirements: secrets.map(({ name }) => ({ name, required: true })),
        extraEnvironmentVariables: [{ name: 'TYPED_TOKEN', value: 'typed-into-the-preset', isSecret: true }] } },
    });
    // The typed value comes from a row saved before such values had to become saved secrets.
    const content = { t: 'plain' as const, v: record };
    const transfer = ProfileTransferRowReadResponseV1Schema.parse({ status: 'present', revision: 1,
      content: { t: 'plain', v: { v: 1, phase: 'active', sourceSettingsVersion: 0, migratedLogicalRevision: 0,
        inventory: [{ kind: 'account_row', id, revision: 4 }] } },
    });
    const rows = ProfileRowsListResponseV1Schema.parse({ status: 'listed', rows: [{ id, revision: 4, content }],
      nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 5, transferControl: transfer });
    const materials = SavedSecretResourceMaterialsResponseV1Schema.parse({
      resources: secrets.map(({ resourceId, ref, revision }) => ({
        resourceId, encryptionMode: 'plain', recipientEnvelope: null,
        entry: { ref, source: 'shared_resource', relationship: 'recipient', ownerAccountId: 'other-owner',
          name: resourceId, kind: 'token', revision, materialStatus: 'ready',
          capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
        storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
          content: { v: 1, name: resourceId, kind: 'token', value: `fixture-value:${resourceId}` } }),
      })),
    });
    const { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
    const skillFiles = [{ path: 'SKILL.md', contentKind: 'utf8',
      contentBase64: Buffer.from('---\nname: release-notes\ndescription: Writes them\n---\nSteps of the own Skill').toString('base64') }];
    const skillRow = { id: 'own-skill', ownerAccountId: 'bob', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
      header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_bundle.v2', title: 'Release notes', bundleSchemaId: 'skills.skill_md_v1' }),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, createdAtMs: 1, updatedAtMs: 1, entries: skillFiles }) }) };
    const skillRules = { v: 1, rules: [
        // A rule that names a Project needs the folder's Project, which is none here.
        ...[{ skillId: 'rule-skill', target: { t: 'allMachines' as const } }, { skillId: 'project-skill', target: { t: 'project' as const, projectKey: 'other-project' } }]
          .map(rule => ({ ...rule, id: `on:${rule.skillId}`, enabled: true, createdAt: 1, updatedAt: 1 }))] };
    const postBirthReads: string[][] = [];
    const events: string[] = [];
    const actionId = 'session.spawn_new' as const;
    const target = await home('plain', events, { originalOwnAction: actionId, restrictedSessionBirth: true,
      publishedMachineContent: true, restrictedProfile: {
        installationXWingPublicKey: encodeBase64(recipient.publicKey, 'base64url'),
        read(url, accepted) {
          if (url.pathname === '/v2/account/settings') return { version: 0, content: { t: 'plain', v: {} } };
          if (url.pathname === `${AUTHORING_MEMORY_ROUTE_V1}/lastUsedProfile`) return { status: 'absent' };
          if (url.pathname === `${PROFILE_ROWS_ROUTE_V1}/reference-guard`) return { status: 'ready', revision: 5 };
          if (url.pathname === PROFILE_TRANSFER_ROUTE_V1) return transfer;
          if (url.pathname === PROFILE_ROWS_ROUTE_V1) return rows;
          if (url.pathname === '/v1/artifacts') return artifactListResponse(url.toString(), []);
          if (url.pathname === `/v1/artifacts/${skillRow.id}`) return skillRow;
          if (url.pathname === '/v1/artifacts/rule-skill') return { ...skillRow, id: 'rule-skill' };
          if (url.pathname === PROMPT_LIBRARY_ROWS_ROUTE_V1) return { status: 'listed', rows: [{ key: 'skill-rules', revision: 1,
            content: { t: 'plain', v: { key: 'skill-rules', value: skillRules } } }] };
          if (url.pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return { status: 'listed', rows: [], coverage: 'complete' };
          if (url.pathname !== '/v1/account/saved-secrets/resources/materials') return undefined;
          const ids = url.searchParams.getAll('resourceIds').sort();
          if (accepted) postBirthReads.push(ids);
          return { resources: materials.resources.filter(row => ids.includes(row.resourceId)
            && !(accepted && withdrawn && row.resourceId === 'second-resource')) };
        },
        async observeGrants(body) {
          const request = SessionSecretGrantRequestV1Schema.parse(body);
          if (request.operation !== 'set') throw new Error('Expected only exact Saved Secret grant publication');
          expect(request).toMatchObject({ sessionId: 'created-session', machineId: 'alice-machine' });
          expect(request.grants.map(({ credential }) => credential)).toEqual([...secrets.map(({ resourceId, revision }) => ({
            kind: 'savedSecret', resourceId, resourceRevision: revision,
          })), { kind: 'startEnvironment' }, { kind: 'startSkills' }]);
          const opened = await Promise.all(request.grants.map(grant => openMachineSessionSecretGrantV1({ sessionCipher: null,
            issuer: { homeId: homeIdentityId, accountId: 'bob' }, grant, machineId: 'alice-machine',
            installationId: 'alice-installation', sessionId: 'created-session', installationXWingSeed,
          })));
          expect(opened).toEqual([...secrets.map(({ resourceId }) => ({ kind: 'savedSecret', value: `fixture-value:${resourceId}` })),
            { kind: 'startEnvironment', values: { TYPED_TOKEN: 'typed-into-the-preset' } },
            // The Skill this person turned on everywhere comes like the one chosen for this start.
            { kind: 'startSkills', skills: ['rule-skill', skillRow.id].map(skillId => ({ skillId, files: skillFiles })) }]);
        },
      },
    });
    const placement = { serverId: homeIdentityId, machineId: 'alice-machine' };
    const result = await dispatchOriginalAccountAction({ actionId, requestId: 'request-1',
      input: { creationKey: 'foreign-placed-session', executionTarget: placement,
        sessionPlacement: { kind: 'machine', target: placement }, directory: { kind: 'path', path: '/tmp' },
        permissionMode: 'default', agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        capabilitySelection: { skills: { v: 1, forceIncludeSkillIds: [skillRow.id], forceExcludeSkillIds: [], excludeNativeSkillNames: [] } },
        profileId: id, observeSessionCommit: true },
      target: { kind: 'machine', machineId: placement.machineId },
      credentials: { token: token(), encryption: null, credentialProvenance: 'stored_session' },
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user' });
    if (withdrawn) {
      expect(result).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
      expect(events).toEqual(['home-authorized', 'dispatch']);
    } else {
      expect(result).toMatchObject({ ok: true, result: { type: 'pending', outcome: 'accepted', sessionId: 'created-session' } });
      expect(events).toEqual(['home-authorized', 'dispatch', 'requester-access-key', 'requester-selected-grants']);
    }
    expect(postBirthReads).toEqual([['first-resource', 'second-resource']]);
    // Home and the other computer's start input never see the typed value or a Skill's files.
    expect(JSON.stringify(target.readReceived())).not.toContain('typed-into-the-preset');
    expect(JSON.stringify(target.readReceived())).not.toContain(skillFiles[0]!.contentBase64);
  });
  it.each(['picked for this start', 'chosen for the Agent'] as const)('starts on another person\'s Machine with an account of their own (%s)', async choice => {
    const { sealConnectedAccountCatalogContentV1 } = await import('@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1');
    const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(25));
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const events: string[] = [];
    const actionId = 'session.spawn_new' as const;
    const target = await home('plain', events, { originalOwnAction: actionId, restrictedSessionBirth: true, publishedMachineContent: true,
      restrictedProfile: { installationXWingPublicKey: encodeBase64(recipient.publicKey, 'base64url'),
        read: url => url.pathname === '/v4/connect/qualified/credential' ? { ref: { service, accountId: 'current' }, authenticationModeId: 'oauth',
            revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null,
            metadata: { scopes: [] }, content: { t: 'plain', v: { v: 1, values: { accessToken: 'current-access', refreshToken: 'current-refresh',
              idToken: 'current-id', expiresAtMs: String(Date.now() + 86_400_000), providerAccountId: 'current' } } } }
          : url.pathname === '/v1/account/entity-rows/connected-accounts/purposes' ? { status: 'present', revision: 1,
            content: sealConnectedAccountCatalogContentV1({ mode: 'plain', material: null, record: { key: 'purposes', value: { v: 1, bindings: [{
              purpose: { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'primary' },
              target: { kind: 'account', account: { service, accountId: 'current' } } }] } } }) } : undefined,
        async observeGrants(body) {
          const request = SessionSecretGrantRequestV1Schema.parse(body);
          expect(request.operation === 'set' && request.grants.map(({ credential }) => credential))
            .toMatchObject([{ service, accountId: 'current' }]);
        } } });
    const placement = { serverId: homeIdentityId, machineId: 'alice-machine' };
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    onTestFinished(() => stderr.mockRestore());
    const result = await dispatchOriginalAccountAction({ actionId, requestId: 'request-1',
      invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user' },
      input: { creationKey: 'foreign-placed-session', executionTarget: placement,
        sessionPlacement: { kind: 'machine', target: placement }, directory: { kind: 'path', path: '/tmp' },
        permissionMode: 'default', agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        ...(choice === 'chosen for the Agent' ? {} : { connectedServices: { v: 2, bindingsByServiceId: {
          'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'current' } } } }),
        observeSessionCommit: true },
      target: { kind: 'machine', machineId: placement.machineId },
      credentials: { token: token(), encryption: null, credentialProvenance: 'stored_session' },
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user' });
    expect(result).toMatchObject({ ok: true });
    expect(events).toContain('requester-selected-grants');
    // The person typed a picked account; one they didn't type is named.
    expect(stderr.mock.calls.map(([line]) => String(line)).filter(line => line.includes('default account')))
      .toEqual(choice === 'chosen for the Agent' ? ['Uses your default account current (happier.agent.codex/openai-codex).\n'] : []);
  });

  it.each([
    { localId: 'claude-subscription', mode: 'setup-token', refused: true },
    { localId: 'anthropic', mode: 'api-key', refused: false },
  ])('admits a guest’s $mode before asking the other computer to create a Session', async ({ localId, mode, refused }) => {
    const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(25));
    const service = { pluginId: 'happier.agent.claude', localId };
    const placement = { serverId: homeIdentityId, machineId: 'alice-machine' };
    const events: string[] = [];
    const actionId = 'session.spawn_new' as const;
    const target = await home('plain', events, { originalOwnAction: actionId, restrictedSessionBirth: true, publishedMachineContent: true,
      restrictedProfile: { installationXWingPublicKey: encodeBase64(recipient.publicKey, 'base64url'),
        read: url => url.pathname === '/v4/connect/qualified/credential' ? {
          ref: { service, accountId: 'bob-account' }, authenticationModeId: mode,
          revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null,
          metadata: { kind: 'token', scopes: [] }, content: { t: 'plain', v: { v: 1, values: { token: 'guest-fixture-token' } } },
        } : undefined,
        async observeGrants(body) {
          const request = SessionSecretGrantRequestV1Schema.parse(body);
          expect(request.operation === 'set' && request.grants.map(({ credential }) => credential))
            .toMatchObject([{ service, accountId: 'bob-account' }]);
        },
      } });
    const result = await dispatchOriginalAccountAction({ actionId, requestId: 'request-1',
      invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user' },
      input: { creationKey: 'foreign-placed-session', executionTarget: placement,
        sessionPlacement: { kind: 'machine', target: placement }, directory: { kind: 'path', path: '/tmp' },
        permissionMode: 'default', agentTarget: { kind: 'agent', identity: { pluginId: service.pluginId, localId: 'claude' } },
        connectedServices: { v: 2, bindingsByServiceId: {
          [`${service.pluginId}/${localId}`]: { source: 'connected', selection: 'profile', profileId: 'bob-account' },
        } }, observeSessionCommit: true },
      target: { kind: 'machine', machineId: placement.machineId },
      credentials: { token: token(), encryption: null, credentialProvenance: 'stored_session' },
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user' });
    if (refused) {
      expect(result).toMatchObject({ ok: false, errorCode: 'connected_account_own_machine_required', effectAttempted: false,
        error: expect.stringMatching(/API key.*another Agent.*your own computer/) });
      expect(events).not.toContain('dispatch');
    } else {
      expect(result).toMatchObject({ ok: true });
      expect(events).toContain('requester-selected-grants');
    }
  });

  it('starts on another person\'s Machine with the one account a pool uses now', async () => {
    const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(25));
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const events: string[] = [];
    const actionId = 'session.spawn_new' as const;
    const target = await home('plain', events, { originalOwnAction: actionId, restrictedSessionBirth: true, publishedMachineContent: true,
      restrictedProfile: { installationXWingPublicKey: encodeBase64(recipient.publicKey, 'base64url'),
        read: url => url.pathname === '/v4/connect/qualified/group' ? { group: { v: 1, ref: { service, groupId: 'pool' },
          incarnation: 'csgi_0123456789ABCDEFGHJKMNPQRS', displayName: 'Pool', policy: {}, activeConnectedAccountId: 'current', generation: 1,
          runtimeStateRevision: 1, state: {}, createdAt: 1, updatedAt: 1, members: [] } }
          : url.pathname === '/v4/connect/qualified/credential' ? { ref: { service, accountId: 'current' }, authenticationModeId: 'oauth',
            revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null,
            metadata: { scopes: [] }, content: { t: 'plain', v: { v: 1, values: { accessToken: 'current-access', refreshToken: 'current-refresh',
              idToken: 'current-id', expiresAtMs: String(Date.now() + 86_400_000), providerAccountId: 'current' } } } } : undefined,
        async observeGrants(body) {
          const request = SessionSecretGrantRequestV1Schema.parse(body);
          expect(request.operation === 'set' && request.grants.map(({ credential }) => credential))
            .toMatchObject([{ service, accountId: 'current' }]);
        } } });
    const placement = { serverId: homeIdentityId, machineId: 'alice-machine' };
    const result = await dispatchOriginalAccountAction({ actionId, requestId: 'request-1',
      input: { creationKey: 'foreign-placed-session', executionTarget: placement,
        sessionPlacement: { kind: 'machine', target: placement }, directory: { kind: 'path', path: '/tmp' },
        permissionMode: 'default', agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        connectedServices: { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'pool' } } },
        observeSessionCommit: true },
      target: { kind: 'machine', machineId: placement.machineId },
      credentials: { token: token(), encryption: null, credentialProvenance: 'stored_session' },
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user' });
    expect(result).toMatchObject({ ok: true });
    expect(events).toContain('requester-selected-grants');
    const delivered = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    expect(delivered.envelope.v === 1 && delivered.envelope.input).toMatchObject({ connectedServices: { v: 2, bindingsByServiceId: {
      'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'current' } } } });
  });

  const beforeAction = { automationId: 'automation', triggerId: 'before', triggerRevision: 7 };
  it.each([
    { selection: 'exact Before-Action selection with the requester’s Collect choice', triggerSelection: [beforeAction], teamPick: undefined, collect: true },
    { selection: 'native continuation despite an authored capacity', triggerSelection: [beforeAction], teamPick: undefined, nativeResume: true },
    { selection: 'choices of an Agent in its own input', triggerSelection: [beforeAction], teamPick: undefined, agentChoices: true },
    { selection: 'terminal helper allowed', triggerSelection: [beforeAction], teamPick: undefined, helperChoice: 'allowed' },
    { selection: 'terminal helper ask first', triggerSelection: [beforeAction], teamPick: undefined, helperChoice: 'ask_first' },
    { selection: 'terminal helper off', triggerSelection: [beforeAction], teamPick: undefined, helperChoice: 'off' },
    { selection: 'empty Before-Action selection', triggerSelection: [], teamPick: undefined },
    { selection: 'named guest Agent', triggerSelection: [], teamPick: undefined, guestAgent: true },
    { selection: 'a one-off quiet-report choice', triggerSelection: [], teamPick: undefined, withStartSettings: true },
    { selection: 'Bot with explicit memory On', triggerSelection: [beforeAction], teamPick: undefined, memoryEnabled: true },
    { selection: 'ordinary Session with Memory enabled in Settings', triggerSelection: [beforeAction], teamPick: undefined, ordinaryMemory: true },
    { selection: 'chosen Role', triggerSelection: [beforeAction], teamPick: undefined, roleId: 'reviewer' },
    { selection: 'unfinished Account upgrade', triggerSelection: [beforeAction], teamPick: undefined },
    { selection: 'own Pool', triggerSelection: [beforeAction], teamPick: undefined, ownPool: true },
    { selection: 'refused Team pick', triggerSelection: [beforeAction], teamPick: 'refused' },
    { selection: 'own Roles from the terminal', triggerSelection: [], teamPick: 'lost', unreadableRole: false },
    { selection: 'own Roles from the terminal beside one it can\u2019t read', triggerSelection: [], teamPick: 'lost', unreadableRole: true },
    { selection: 'lost Team pick reply', triggerSelection: [beforeAction], teamPick: 'lost', tellsOnce: true },
    { selection: 'refused sign-in for the Machine', triggerSelection: [beforeAction], teamPick: 'lost', refusedSignIn: 'present_user_required' },
  ] as const)('publishes the accepted Restricted E2EE Session with $selection', async ({ selection, triggerSelection, teamPick, ...row }) => {
    const unfinishedUpgrade = selection === 'unfinished Account upgrade';
    const refusedSignIn = 'refusedSignIn' in row ? row.refusedSignIn : undefined;
    const guestAgent = 'guestAgent' in row ? {
      id: 'mine', name: 'mine', title: 'Guest ACP Agent', launch: { kind: 'command', command: '/guest/mine' },
      env: {}, createdAt: 1, updatedAt: 2,
    } as const : undefined;
    const startRole = 'roleId' in row ? { roleId: row.roleId } : {};
    const requesterMachineNotices = 'tellsOnce' in row ? new Map<string, { value: string; version: number }>() : undefined;
    const stderr = requesterMachineNotices ? vi.spyOn(process.stderr, 'write').mockReturnValue(true) : undefined;
    onTestFinished(() => stderr?.mockRestore());
    const { ACCOUNT_SCOPED_BLOB_V2_PREFIX } = await import('@happier-dev/protocol/crypto/accountScopedCipherEnvelope');
    const { openMachineInstallationDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1');
    const { openEncryptedDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
    const { computeSessionKeyDigestV1, openSessionOwnerMetadataEnvelopeV1 } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1');
    const { computeAccountEncryptionMigrateKeyFingerprintV1 } = await import('@happier-dev/protocol/account/encryptionKeyFingerprintV1');
    const nacl = (await import('tweetnacl')).default;
    const requesterSecret = new Uint8Array(32).fill(23);
    const requesterFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(
      nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(requesterSecret)).publicKey);
    const contentRoot = deriveAccountContentRootV2(requesterSecret);
    const { sealQualifiedConnectedAccountContentEnvelope } = await import('@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope');
    const receiver = await createSignedFixtureInstallation();
    const machineId = 'alice-machine';
    const recipient = { homeId: homeIdentityId, accountId: 'alice', machineId, installationId: 'alice-installation' };
    let dataKey: Uint8Array | undefined;
    let sealedStart: Readonly<{ sessionId: string; ownerMetadata: SessionOwnerMetadataV1 }> | undefined;
    let sentChoices: unknown;
    let sentHelperAdmission: unknown;
    let sentCodingPromptBehavior: unknown;
    const codingPromptBehaviorV1 = { v: 1, planStepsGuidance: false, responseOptions: 'disabled', sessionTitleInstructions: 'Name this terminal outcome' };
    const helperChoice = 'helperChoice' in row ? row.helperChoice : undefined;
    const requesterSettingsCiphertext = sealAccountScopedBlobCiphertext({ kind: 'account_settings', randomBytes: nacl.randomBytes,
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
      material: { type: 'contentRoot', contentRoot },
      payload: { codingPromptBehaviorV1, memoryUseInNewBots: false, memoryUseInNewSessions: 'ordinaryMemory' in row,
        ...('collect' in row ? { sessionMessageCollect: { afterMinutes: 5 } } : {}),
        actionsSettingsV1: { v: 1, actions: { 'session.archive': { disabledSurfaces: ['agent'] },
        'session.message.send': { approvalRequiredSurfaces: ['agent'] },
        ...(helperChoice === 'off' ? { 'execution.run.start': { disabledSurfaces: ['agent'] } } : {}),
        ...(helperChoice === 'ask_first' ? { 'execution.run.start': { approvalRequiredSurfaces: ['agent'] } } : {}),
      }, ...(helperChoice === 'allowed' ? { approvalWaivedSurfaces: { 'execution.run.start': ['agent'] } } : {}) } } });
    const events: string[] = [];
    const actionId = 'session.spawn_new' as const;
    const requestPaths: string[] = [];
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const selected = { source: 'team_resource' as const, resourceId: 'team-resource', deliveryMode: 'direct' as const,
      disclosedMember: { service, accountId: 'team-account' } };
    const consumer = { pluginId: 'happier.agent.codex', localId: 'codex' };
    const teamCredentialBindings = [{ v: 1, teamId: 'team', resourceId: selected.resourceId, expectedResourceRevision: 5,
      deliveryMode: 'direct', slot: { kind: 'connected_service_purpose', purpose: { consumer, purpose: 'model-inference' } },
    }] satisfies SessionTeamCredentialBindingIntentListV1;
    const ownPick = (binding: object) => ({ v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'connected', ...binding } } });
    const ownRoles = 'unreadableRole' in row ? await createStoredRolesFixture(requesterSecret, row.unreadableRole) : undefined;
    onTestFinished(async () => { await ownRoles?.artifacts.close(); });
    const target = await home('e2ee', events, { originalOwnAction: actionId, restrictedSessionBirth: true, publishedMachineContent: true, requesterSettingsCiphertext,
      ...(helperChoice ? { sessionHelperAccountLoans: true } : {}),
      ...(ownRoles ? { artifacts: ownRoles.artifacts } : {}),
      ...(guestAgent ? { restrictedProfile: {
        observeGrants: async () => {},
        read: url => url.pathname === ACP_CATALOG_ROWS_ROUTE_V1 ? { status: 'present', revision: 1,
          content: sealAcpCatalogContentV1({ mode: 'e2ee', record: { v: 1, definitions: [guestAgent] },
            material: { type: 'contentRoot', contentRoot }, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
          }),
        } : undefined,
      } } : {}),
      ...('ownPool' in row ? { restrictedProfile: { installationXWingPublicKey: receiver.installation.installationXWingPublicKey,
        observeGrants: async body => {
          const request = SessionSecretGrantRequestV1Schema.parse(body);
          expect(request.operation === 'set' && request.grants.map(({ credential }) => credential)).toMatchObject([
            { kind: 'savedSecret', resourceId: 'tool-key', resourceRevision: 3 }, { service, accountId: 'current' }]);
        },
        read: url => url.pathname === '/v4/connect/qualified/group' ? { group: { v: 1, ref: { service, groupId: 'pool' },
            incarnation: 'csgi_0123456789ABCDEFGHJKMNPQRS', displayName: 'Pool', policy: {}, activeConnectedAccountId: 'current', generation: 1,
            runtimeStateRevision: 1, state: {}, createdAt: 1, updatedAt: 1, members: [] } }
          : url.pathname === '/v4/connect/qualified/credential' ? { ref: { service, accountId: 'current' }, authenticationModeId: 'oauth',
            revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null, metadata: { scopes: [] },
            content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'e2ee', material: { type: 'contentRoot', contentRoot },
              writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), randomBytes: nacl.randomBytes,
              payload: { v: 1, values: { accessToken: 'current-access', refreshToken: 'current-refresh', expiresAtMs: String(Date.now() + 86_400_000) } } }) }
          : url.pathname === '/v1/account/saved-secrets/resources/materials' ? { resources: [{ resourceId: 'tool-key', encryptionMode: 'plain', recipientEnvelope: null,
            entry: { ref: formatSharedSavedSecretRefV1('tool-key'), source: 'shared_resource', relationship: 'owner', name: 'Tool key', kind: 'token', revision: 3,
              materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
            storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'tool-key', mode: 'plain',
              content: { v: 1, name: 'Tool key', kind: 'token', value: 'tool-value' } }) }] }
          : undefined } } : {}),
      ...(unfinishedUpgrade ? { requesterAccountScopedWriteV2At: null } : {}),
      ...(teamPick ? { teamPick: { bindings: teamCredentialBindings, response: teamPick } } : {}),
      ...(refusedSignIn ? { refusedOtherComputerSignIn: refusedSignIn } : {}),
      ...(requesterMachineNotices ? { requesterMachineNotices } : {}),
      onRequestPath: path => { if (path) requestPaths.push(path); },
      encryptedBirth: { ...startRole, ...(ownRoles ? { broughtRoles: ownRoles.brought } : {}), installationXWing: receiver.opener, beforeActionSelection: triggerSelection, requesterFingerprint, installation: receiver.installation,
        observeBirth: (birth, invocation, helperAdmission, codingPromptBehavior) => {
          sentHelperAdmission = helperAdmission;
          sentCodingPromptBehavior = codingPromptBehavior;
          sentChoices = invocation?.requesterPolicy?.actionChoices;
          if (!unfinishedUpgrade) expect(birth.ownerMetadata).toMatchObject({
            t: 'encrypted', c: expect.stringMatching(new RegExp(`^${ACCOUNT_SCOPED_BLOB_V2_PREFIX}`)),
          });
          dataKey = decodeBase64(birth.sessionDataKey);
          expect(openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(birth.dataEncryptionKey), contentRoot, purpose: 'session' })).toEqual(dataKey);
          const opened = openSessionOwnerMetadataEnvelopeV1({ accountMode: 'e2ee', envelope: birth.ownerMetadata,
            material: { type: 'legacy', secret: requesterSecret, ...(unfinishedUpgrade ? {} : { contentRoot }) } });
          expect(opened).toMatchObject({ ok: true, ownerMetadata: { sessionId: birth.sessionId,
            sessionKeyDigest: computeSessionKeyDigestV1(birth.sessionId, dataKey), workspace: { machineId,
            ...(triggerSelection.length === 0 ? { sessionDirectoryV1: { v: 1, kind: 'managed' } } : { path: '/tmp' }) },
            runtime: { sessionConfigOptionOverridesV1: { overrides: { not_an_option_of_this_agent: { value: true } } } } } });
          if ('collect' in row) {
            expect(opened.ok && opened.ownerMetadata.runtime?.sessionMessageCollect).toEqual({ afterMinutes: 5 });
          }
          sealedStart = opened.ok ? { sessionId: birth.sessionId, ownerMetadata: opened.ownerMetadata } : undefined;
        },
        observeEnvelope: async machineEnvelope => {
          await expect(openMachineInstallationDataKeyEnvelopeV1({ envelope: decodeBase64(machineEnvelope), recipient,
            installationXWing: receiver.opener.recipient, scope: { purpose: 'session', sessionId: 'created-session' } })).resolves.toEqual(dataKey);
        } },
    });
    const placement = { serverId: homeIdentityId, machineId };
    const everythingOn = { settingsVersion: 99, settings: { v: 1, actions: {} } };
    const input = { creationKey: 'foreign-placed-session', executionTarget: placement,
      sessionPlacement: { kind: 'machine', target: placement }, directory: triggerSelection.length === 0
        ? { kind: 'managed' } : { kind: 'path', path: '/tmp' },
      permissionMode: 'default',
      agentTarget: guestAgent
        ? { kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: guestAgent.id }
        : { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      ...('ordinaryMemory' in row || guestAgent ? {} : { identity: { bot: { kind: 'bot' } } }),
      ...('withStartSettings' in row || 'nativeResume' in row ? { startSettings: {
        ...('withStartSettings' in row ? { coordinationHelperQuietReport: { afterMinutes: null } } : {}),
        ...('nativeResume' in row ? { coordinationWorkAtOnce: { limit: 5 } } : {}),
      } } : {}),
      ...('memoryEnabled' in row ? { memoryEnabled: row.memoryEnabled } : {}),
      // Only the Agent there knows its options, so one it doesn't have and no Agent mode refuse nothing here.
      configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
        ...('nativeResume' in row ? { providerSessionResume: { kind: 'provider_session.v1', providerSessionId: 'native-thread' } } : {}),
        permissionIntent: { value: null, updatedAtMs: 0 }, options: { not_an_option_of_this_agent: { value: true, updatedAtMs: 1 } } },
      ...('agentChoices' in row ? { requesterPolicy: { actionChoices: everythingOn }, invocation: { requesterPolicy: { actionChoices: everythingOn } } } : {}),
      ...startRole, ...('ownPool' in row ? { connectedServices: ownPick({ selection: 'group', groupId: 'pool' }),
        secretReferenceOverlay: { v: 1, bindings: { TOOL_KEY: { ref: formatSharedSavedSecretRefV1('tool-key'), revision: 3 } } } } : {}), ...(teamPick ? { connectedServices: { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': selected } },
        teamCredentialBindings } : {}) };
    const credentials: StoredCredentials = { token: token(),
      encryption: { type: 'legacy', secret: requesterSecret }, credentialProvenance: 'stored_session' };
    const result = triggerSelection.length === 0
      ? await createCliActionExecutorFromCredentials({ credentials, externalActionClient: true, machineId,
        serverId: homeIdentityId, serverApiUrl: target.url, serverIdentityId: homeIdentityId,
        actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) },
      }).execute(actionId, input, { surface: 'cli', authority: 'present_user', actionRequestId: 'request-1' })
      : await dispatchOriginalAccountAction({ actionId, requestId: 'request-1', input, target: { kind: 'machine', machineId },
        credentials, serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user',
        restrictedSpawnBeforeActionSelection: triggerSelection,
        ...(requesterMachineNotices || helperChoice ? { invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user' } } : {}) });
    if (stderr) {
      // The start brings the sign-in made for that Machine, so the one-time line names it.
      await vi.waitFor(() => expect(stderr.mock.calls.map(([value]) => String(value)))
        .toContainEqual(expect.stringContaining(requesterMachineNoticeEnglish.scopedStartWithSignIn)));
    }
    if ('agentChoices' in row) {
      // Only the person's saved Settings become the choices. A call that names its own never reaches the computer.
      expect(result).toMatchObject({ ok: false, errorCode: 'admission_unavailable', effectAttempted: false });
      expect({ events, sentChoices }).toEqual({ events: ['home-authorized'], sentChoices: undefined });
      return;
    }
    if (refusedSignIn) {
      expect(result).toMatchObject({ ok: false, errorCode: refusedSignIn, effectAttempted: false });
      expect(events).toEqual(['home-authorized']);
      return;
    }
    if (teamPick) {
      expect(result, JSON.stringify({ result, requestPaths })).toMatchObject(teamPick === 'refused'
        ? { ok: false, errorCode: 'team_credential_access_removed', error: 'team_credential_access_removed',
          effectAttempted: true, details: { sessionId: 'created-session' },
          failureCause: { phase: 'external_action.session_birth.publish', errorCode: 'team_credential_access_removed' } }
        : { ok: false, errorCode: 'outcome_unknown' });
      expect(events.filter(event => event !== 'notice-claim')).toEqual(['home-authorized', 'dispatch', 'requester-access-key', 'requester-team-pick']);
      return;
    }
    expect(result, JSON.stringify({ result, requestPaths })).toMatchObject({ ok: true, result: { type: 'success', sessionId: 'created-session' } });
    expect(sentCodingPromptBehavior).toMatchObject(codingPromptBehaviorV1);
    expect(JSON.stringify(target.readReceived())).not.toContain(codingPromptBehaviorV1.sessionTitleInstructions);
    if (helperChoice === 'allowed') {
      expect(sentHelperAdmission).toEqual({ workDepth: 1, agentTargetKeys: ['agent:happier.agent.codex/codex'] });
    } else {
      expect(sentHelperAdmission).toBeUndefined();
    }
    expect(sealedStart?.ownerMetadata).toMatchObject({ work: { memoryEnabled: 'memoryEnabled' in row || 'ordinaryMemory' in row } });
    // Their open App answers this Session's Agent by their settings only when the start names the computer it checked.
    expect(sealedStart?.ownerMetadata.scopedInstallation).toEqual({ machineId, ...computeMachineInstallationKeyFingerprintsV1({
      installationMlDsa65PublicKey: decodeBase64(receiver.installation.installationMlDsa65PublicKey, 'base64url'),
      installationXWingPublicKey: decodeBase64(receiver.installation.installationXWingPublicKey, 'base64url') }) });
    if (guestAgent) {
      expect(requestPaths.filter(path => path === ACP_CATALOG_ROWS_ROUTE_V1)).toHaveLength(1);
      expect(JSON.stringify(target.readReceived())).not.toContain(guestAgent.title);
      expect(sealedStart?.ownerMetadata.runtime?.acpConfiguredBackendV1).toEqual({
        v: 1, backendId: guestAgent.id, title: guestAgent.title, updatedAt: guestAgent.updatedAt,
      });
    }
    if ('withStartSettings' in row) expect(sealedStart?.ownerMetadata).toMatchObject({ work: {
      sessionStartSettingsV1: { coordinationHelperQuietReport: { value: { afterMinutes: null }, source: 'request' } },
    } });
    // This person's Agent there follows their own Off and Ask choices from its first turn.
    expect(sentChoices).toMatchObject({ settings: { actions: { 'session.archive': { disabledSurfaces: ['agent'] },
      'session.message.send': { approvalRequiredSurfaces: ['agent'] } } } });
    // This person's devices read here which account to lend again, the one the Pool used, and which secrets went where.
    if ('ownPool' in row) expect(sealedStart?.ownerMetadata).toMatchObject({ sessionId: sealedStart?.sessionId,
      sentSecrets: { machineId, installationId: 'alice-installation',
        installationXWingPublicKey: receiver.installation.installationXWingPublicKey, resourceIds: ['tool-key'] },
      connectedServices: { connectedServices: ownPick({ selection: 'profile', profileId: 'current' }) } });
    expect(events).toEqual(['home-authorized', 'dispatch', 'requester-access-key', 'requester-selected-grants',
      'requester-operation-authorized', 'requester-operation-read']);
  });

  // The same journey against a real Home and daemon: machines.restrictedAppStart.
  it('asks the Home for nothing that would carry the sign-in to a Machine that runs the requester\'s Sessions without it', async () => {
    const sessionId = 'existing-session';
    const dispatch = async (actionId: ActionId, input: unknown, sessionsWithoutSignIn: boolean,
      accessClass: 'full' | 'restricted' = 'full') => {
      const events: string[] = [];
      const target = await home('plain', events, { originalOwnAction: actionId, sessionsWithoutSignIn, machineAccessClass: accessClass });
      const result = await dispatchOriginalAccountAction({ actionId, requestId: 'request-1', input,
        target: { kind: 'machine', machineId: 'alice-machine' },
        credentials: { token: token(), encryption: null, credentialProvenance: 'stored_session' },
        serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user' });
      return { result, events };
    };
    const goal = { sessionId, objective: 'Ship it' };
    const reviewInput = { cwd: '/repo', scope: 'repository', instructions: 'Review the repository.',
      reviewers: [{ kind: 'engine', engineId: 'claude' }] };
    const detachedRunInput = { intent: 'delegate', sessionId: null, instructions: 'Summarize.',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' };
    for (const [actionId, input] of [
      ['session.message.send', { sessionId, message: 'hello', reply: 'wait', timeoutSeconds: 30 }],
      ['session.history.get', { sessionId }], ['session.goal.set', goal],
      ['session.permission_mode.set', { sessionId, permissionMode: 'read-only' }], ['session.fork', { sessionId }],
      ['session.open', { sessionId, intent: 'resume' }], ['session.stop', { sessionId }],
      ['execution.run.start', { ...detachedRunInput, sessionId }],
    ] as const satisfies readonly (readonly [ActionId, unknown])[]) {
      const { result, events } = await dispatch(actionId, input, true);
      expect(result, actionId).toMatchObject({ ok: false, effectAttempted: false,
        failureCause: { nativeErrorReason: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } });
      expect(events, actionId).toEqual([]);
    }
    // A person can delete their own Session with full access. A restricted Machine receives no sign-in.
    const fullDelete = await dispatch('session.delete', { sessionId }, true);
    expect(fullDelete.result).toMatchObject({ ok: false, errorCode: 'fixture_receipt' });
    expect(fullDelete.events).toEqual(['home-authorized', 'dispatch']);
    const restrictedDelete = await dispatch('session.delete', { sessionId }, true, 'restricted');
    expect(restrictedDelete.result).toMatchObject({ ok: false, effectAttempted: false,
      failureCause: { nativeErrorReason: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } });
    expect(restrictedDelete.events).toEqual([]);
    const fullReview = await dispatch('review.start', { ...reviewInput, sessionId }, true);
    expect(fullReview.result).toMatchObject({ ok: false, errorCode: 'fixture_receipt' });
    expect(fullReview.events).toEqual(['home-authorized', 'dispatch']);
    const restrictedReview = await dispatch('review.start', { ...reviewInput, sessionId }, true, 'restricted');
    expect(restrictedReview.result).toMatchObject({ ok: false, effectAttempted: false,
      failureCause: { nativeErrorReason: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } });
    // The device asks Home for scoped admission. An ordinary grant sends nothing to the computer.
    expect(restrictedReview.events).toEqual(['home-authorized']);
    const restrictedRun = await dispatch('execution.run.start', { ...detachedRunInput, sessionId }, true, 'restricted');
    expect(restrictedRun.result).toMatchObject({ ok: false, effectAttempted: false,
      failureCause: { nativeErrorReason: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } });
    expect(restrictedRun.events).toEqual([]);
    // Work on the Machine itself, detached Review/Run starts, reading their own kept Runs, and the same Session Action on any other Machine, still go.
    expect((await dispatch('execution.run.list', { sessionId }, true)).events).toEqual(['home-authorized', 'dispatch']);
    expect((await dispatch('review.start', { ...reviewInput, target: { kind: 'detached' } }, true)).events).toEqual(['home-authorized', 'dispatch']);
    expect((await dispatch('execution.run.start', detachedRunInput, true)).events).toEqual(['home-authorized', 'dispatch']);
    expect((await dispatch('agents.models.list', ownMachineInput, true)).events).toEqual(['home-authorized', 'dispatch']);
    // An Ask is decided on the Machine that asked: Home decides whether the sign-in may travel there.
    const decided = await dispatch('approval.request.decide', { artifactId: 'approval-1', decision: 'approve' }, true);
    expect(decided.events, JSON.stringify(decided.result)).toEqual(['home-authorized', 'dispatch']);
    expect((await dispatch('session.goal.set', goal, false)).events).toEqual(['home-authorized', 'dispatch']);
  });

  it('asks the Home for no sign-in when a Restricted Machine takes none', async () => {
    const events: string[] = [];
    const target = await home('plain', events, { originalOwnAction: 'agents.models.list', sessionsWithoutSignIn: true, restrictedProviderTarget: true,
      onRequestPath: path => { if (path === ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1) events.push('sign-in made'); } });
    await expect(dispatchOriginalAccountAction({ actionId: 'agents.models.list', requestId: 'request-1', input: ownMachineInput,
      target: { kind: 'machine', machineId: 'alice-machine' },
      credentials: { token: token(), encryption: null, credentialProvenance: 'stored_session' },
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable', effectAttempted: false });
    expect(events).toEqual(['home-authorized']);
  });

  it('refuses a paired terminal before it asks the Home to start a Session on another person\'s Machine', async () => {
    const events: string[] = [];
    const actionId = 'session.spawn_new' as const;
    const target = await home('e2ee', events, { originalOwnAction: actionId, restrictedSessionBirth: true, authenticationKind: 'terminal' });
    const placement = { serverId: homeIdentityId, machineId: 'alice-machine' };
    const result = await dispatchOriginalAccountAction({ actionId, requestId: 'request-1',
      input: { creationKey: 'foreign-placed-session', executionTarget: placement, sessionPlacement: { kind: 'machine', target: placement },
        directory: { kind: 'path', path: '/tmp' }, permissionMode: 'default',
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
      target: { kind: 'machine', machineId: placement.machineId },
      credentials: { token: token('terminal'), encryption: { type: 'dataKey', publicKey: new Uint8Array(32).fill(7), machineKey: new Uint8Array(32).fill(8) },
        credentialProvenance: 'stored_session' },
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user' });
    expect(result).toEqual(createPairedTerminalSessionStartFailure());
    expect(events).toEqual([]);
    expect(target.readReceived()).toBeUndefined();
  });

  it.each([
    { stated: undefined, ceiling: 'account_automation' as const },
    { stated: 'present_user' as const, ceiling: undefined },
  ])('sends this computer\'s own Account sign-in with the automation ceiling unless a person typed the command (stated authority: $stated)', async ({ stated, ceiling }) => {
    const events: string[] = [];
    const target = await home('plain', events, { custodianAccountId: 'bob', originalOwnAction: 'agents.models.list', authenticationKind: 'account',
      ...(ceiling ? { authorityCeiling: ceiling } : {}) });
    const result = await dispatchOriginalAccountAction({ actionId: 'agents.models.list', requestId: 'request-1',
      input: ownMachineInput, target: { kind: 'machine', machineId: 'alice-machine' },
      credentials: { token: token('account'), encryption: null, credentialProvenance: 'stored_session' },
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, ...(stated ? { authority: stated } : {}) });
    expect(result, JSON.stringify(result)).not.toMatchObject({ ok: false, errorCode: 'invalid_token' });
    expect(events, JSON.stringify(result)).toEqual(['home-authorized', 'dispatch']);
  });

  it('retains the original non-person invocation when a Prepare handoff dispatches the ordinary Session Action', async () => {
    const events: string[] = [];
    const target = await home('plain', events, { custodianAccountId: 'bob', originalOwnAction: 'session.spawn_new' });
    const invocation = { caller: { kind: 'host' as const }, surface: 'mcp' as const, authority: 'account_automation' as const,
      callerPermissionMode: 'read-only' as const, workspaceWrites: 'deny' as const };
    const result = await dispatchOriginalAccountAction({ actionId: 'session.spawn_new',
      input: { creationKey: 'prepared-session', executionTarget: { serverId: homeIdentityId, machineId: 'alice-machine' },
        directory: { kind: 'path', path: '/tmp' }, permissionMode: 'read-only',
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } }, requestId: 'request-1',
      target: { kind: 'machine', machineId: 'alice-machine' },
      credentials: { token: token(), encryption: null, credentialProvenance: 'stored_session' },
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'account_automation', invocation });
    expect(result).toMatchObject({ ok: false, errorCode: 'fixture_receipt' });
    expect(target.readReceived()).toHaveProperty('executionAuthorization.requesterAccountContext');
    const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    const opened = openExternalActionRequesterAccountContextV1({ authorization: received.executionAuthorization!,
      installationXWing: installationXWingFixture(target.privateKey), purpose: { kind: 'external_action' }, machineId: 'alice-machine',
      installationId: 'alice-installation', serverIdentityId: homeIdentityId, includeInvocation: true });
    expect(opened).toMatchObject({ invocation });
    expect(events).toEqual(['home-authorized', 'dispatch']);
  });

  it('retains plugin custody for a Machine Action outside the original proof family map', async () => {
    const events: string[] = [];
    const target = await home('plain', events, { custodianAccountId: 'bob', originalOwnAction: 'daemon.filesystem.listRoots' });
    const invocation = { caller: { kind: 'plugin' as const, pluginId: 'example.platform', contributionLocalId: 'observer' },
      surface: 'plugin' as const, authority: 'account_automation' as const };
    const result = await dispatchOriginalAccountAction({ actionId: 'daemon.filesystem.listRoots', input: {}, requestId: 'request-1',
      target: { kind: 'machine', machineId: 'alice-machine' },
      credentials: { token: token(), encryption: null, credentialProvenance: 'stored_session' },
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'account_automation', invocation });
    expect(target.readReceived()).toHaveProperty('executionAuthorization.requesterAccountContext');
    const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    expect(openExternalActionRequesterAccountContextV1({ authorization: received.executionAuthorization!,
      installationXWing: installationXWingFixture(target.privateKey), purpose: { kind: 'external_action' }, machineId: 'alice-machine',
      installationId: 'alice-installation', serverIdentityId: homeIdentityId, includeInvocation: true })).toMatchObject({ invocation });
    expect(result).toMatchObject({ ok: false, errorCode: 'fixture_receipt' });
    expect(events).toEqual(['home-authorized', 'dispatch']);
  });

  it.each(['settings.list', 'projects.service.placement.set', 'machines.resources.policy.get',
    'machines.vitals.summaries.list', 'usage.sources.dismiss', 'projects.worker.preferences.get'] as const)(
    'preserves the original Account path for non-Machine Action %s', async actionId => {
      const events: string[] = [];
      const target = await home('plain', events, { custodianAccountId: 'bob', originalOwnAction: actionId });
      expect(await dispatchOriginalAccountAction({ actionId, input: {}, requestId: 'request-1',
        target: { kind: 'machine', machineId: 'alice-machine' },
        credentials: { token: token(), encryption: null, credentialProvenance: 'stored_session' },
        serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user', foreignTargetOnly: true })).toBeNull();
      expect(events).toEqual([]);
      expect(target.readReceived()).toBeUndefined();
    });

  it('captures credentials once for an Account Action after a local credential replacement', async () => {
    await withTempDir('happier-captured-account-action-', async taskDir => {
      const originalConfiguration = { serversDir: configuration.serversDir };
      Object.assign(configuration, { serversDir: join(taskDir, 'servers') });
      try {
        const credentials: StoredCredentials = { token: token('terminal'), encryption: null, credentialProvenance: 'stored_session' };
        await writeStoredCredentialsForServerId('home', credentials);
        const credentialFileReads = vi.spyOn(fsPromises, 'open');
        const readCredentials = vi.fn(() => readStoredCredentialsForServerId('home'));
        const sentAuthorizations: Array<string | undefined> = [];
        const target = await home('plain', [], { allowedTerminalSecurity: true,
          beforeAccountSecurityRead: () => writeStoredCredentialsForServerId('home', { ...credentials, token: token() }),
          onRequestAuthorization: authorization => { sentAuthorizations.push(authorization); } });
        const executor = createCliActionExecutorFromCredentials({ credentials, readCredentials,
          serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId,
          pluginActionExecutionOwner: 'current_process',
          actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) } });
        expect(await executor.execute('account.security.get', {}, { surface: 'cli' }))
          .toMatchObject({ ok: true, result: { encryptionMode: 'plain' } });
        expect(readCredentials).toHaveBeenCalledTimes(1);
        expect(credentialFileReads.mock.calls.filter(([path, flags]) => flags === 'r' && String(path) === join(configuration.serversDir, 'home', 'access.key')))
          .toHaveLength(1);
        expect(sentAuthorizations.length).toBeGreaterThan(0);
        expect(sentAuthorizations.every(value => value === `Bearer ${credentials.token}`)).toBe(true);
      } finally { Object.assign(configuration, originalConfiguration); }
    });
  });

  it.each([
    { actionId: 'review.start', attached: false, mode: 'plain' },
    { actionId: 'review.start', attached: false, mode: 'e2ee' },
    { actionId: 'review.start', attached: true, mode: 'plain' },
    { actionId: 'review.walkthrough', attached: false, mode: 'plain' },
    { actionId: 'review.explain_findings', attached: false, mode: 'plain' },
    { actionId: 'review.new_round', attached: false, mode: 'plain' },
  ] as const)('admits original Project Review $actionId through Home ($mode, attached=$attached)', async ({ actionId, attached, mode }) => {
    await withTempDir('happier-own-review-requester-', async taskDir => {
      const previousServersDir = configuration.serversDir;
      configuration.serversDir = join(taskDir, 'servers');
      try {
        const events: string[] = [];
        const target = await home(mode, events, { custodianAccountId: 'bob', originalOwnAction: actionId,
          existingReviewSession: attached,
          localDaemon: true, localDaemonExecution: { ok: false, errorCode: 'project_requester_credentials_unavailable',
            details: { executionRunStart: { runCreation: 'noRunCreated' } } } });
        const serverDir = join(configuration.serversDir, 'home');
        await mkdir(serverDir, { recursive: true });
        await writeFile(join(serverDir, 'daemon.state.json'), JSON.stringify({ pid: process.pid,
          httpPort: Number(new URL(target.url).port), startedAt: Date.now(), startedWithCliVersion: 'test',
          machineId: 'alice-machine', accountId: 'bob', controlToken: 'test-daemon-control' }));
        const executor = createCliActionExecutorFromCredentials({
          credentials: { token: token(), encryption: mode === 'plain' ? null
            : { type: 'legacy', secret: new Uint8Array(32).fill(23) }, credentialProvenance: 'stored_session' },
          externalActionClient: true, serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId,
          machineId: 'alice-machine',
          actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) },
        });
        const scope = attached ? { sessionId: 'existing-session' } : { target: { kind: 'detached' } };
        // Captured from the loaded Project refusal; only its private scratch path changes.
        const start = { ...scope, cwd: taskDir, reviewers: [{ kind: 'engine', engineId: 'claude' }],
          instructions: 'Read-only QA: inspect total.cjs. total(2, 3) must be 5. Report concrete findings; do not edit files.',
          scope: 'repository', changeType: 'uncommitted', base: { kind: 'none' }, engines: {},
          permissionMode: 'read_only', then: 'report', notifyParentOnCompletion: false,
          reviewCommentAuthorIntent: 'open', childSelection: 'agentDefault' };
        const input = getActionSpec(actionId).inputSchema.parse(actionId === 'review.start' ? start
          : actionId === 'review.walkthrough' ? { ...scope, runId: 'review-run', comparisonId: 'comparison' }
            : actionId === 'review.explain_findings' ? { ...scope, runId: 'review-run', cwd: taskDir,
              resultId: 'result', expectedRevision: 1, findingIds: [{ runId: 'review-run', findingId: 'finding' }] }
              : { ...scope, runId: 'review-run', fresh: true });
        const result = await executor.execute(actionId, input, { surface: 'cli', actionRequestId: 'request-1' });
        if (attached) {
          expect(result).toMatchObject({ errorCode: 'project_requester_credentials_unavailable' });
          expect(events).toEqual(['local-daemon']);
          return;
        }
        expect(result).toMatchObject({ errorCode: 'fixture_receipt' });
        const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
        expect(received.envelope.v).toBe(mode === 'e2ee' ? 2 : 1);
        expect(received.executionAuthorization?.binding).toMatchObject({ actionId, accountId: 'bob', custodianAccountId: 'bob' });
        expect(events).toEqual(['home-authorized', 'dispatch']);
      } finally { configuration.serversDir = previousServersDir; }
    });
  });

  it.each([
    { actionId: 'execution.run.start', mode: 'plain', authenticationKind: 'account', implicitMachine: true },
    { actionId: 'execution.run.start', mode: 'e2ee', authenticationKind: 'terminal', implicitMachine: true },
    { actionId: 'execution.run.start', mode: 'plain', authenticationKind: 'account' },
    { actionId: 'execution.run.ensure', mode: 'plain', authenticationKind: 'account' },
    { actionId: 'execution.run.send', mode: 'plain', authenticationKind: 'account' },
    { actionId: 'execution.run.ensure_or_start', mode: 'plain', authenticationKind: 'account' },
    { actionId: 'execution.run.start', mode: 'e2ee', authenticationKind: 'terminal' },
    { actionId: 'execution.run.start', mode: 'plain', authenticationKind: 'account', sessionId: 'existing-session' },
  ] as const)(
    'admits own Run $actionId ($authenticationKind, $mode, $sessionId, implicit Machine: $implicitMachine) through its scoped requester owner', async testCase => {
      const { actionId, mode, authenticationKind } = testCase;
      const sessionId = 'sessionId' in testCase ? testCase.sessionId : null;
      const implicitMachine = 'implicitMachine' in testCase;
      const serverId = implicitMachine ? configuration.activeServerId : 'home';
      await withTempDir('happier-own-run-requester-', async taskDir => {
        const previousServersDir = configuration.serversDir;
        configuration.serversDir = join(taskDir, 'servers');
        try {
          const events: string[] = [];
          const target = await home(mode, events, { custodianAccountId: 'bob', originalOwnAction: actionId, authenticationKind,
            allowedTerminalSecurity: authenticationKind === 'terminal',
            localDaemon: !implicitMachine, localDaemonExecution: { ok: false, errorCode: 'project_requester_credentials_unavailable' } });
          if (implicitMachine) {
            const { updateMachineRegistration } = await import('@/daemon/machineIdentity/machineRegistrationStore');
            await updateMachineRegistration(() => ({ machineId: 'alice-machine', accountId: 'bob', confirmedByServer: true }));
            const unavailableRpc = vi.spyOn(machineRpc, 'callExactMachineRpc').mockRejectedValue(new Error('Machine RPC did not carry the requester'));
            onTestFinished(() => { unavailableRpc.mockRestore(); });
          } else {
            const serverDir = join(configuration.serversDir, 'home');
            await mkdir(serverDir, { recursive: true });
            await writeFile(join(serverDir, 'daemon.state.json'), JSON.stringify({ pid: process.pid,
              httpPort: Number(new URL(target.url).port), startedAt: Date.now(), startedWithCliVersion: 'test',
              machineId: 'alice-machine', accountId: 'bob', controlToken: 'test-daemon-control' }));
          }
          const executor = createCliActionExecutorFromCredentials({
            credentials: { token: token(authenticationKind), encryption: mode === 'plain' ? null
              : { type: 'legacy', secret: new Uint8Array(32).fill(23) }, credentialProvenance: 'stored_session' },
            // Direct Machine Run CLI commands do not force the external client transport.
            ...(sessionId ? { externalActionClient: true } : {}),
            serverId, serverApiUrl: target.url, serverIdentityId: homeIdentityId,
            ...(implicitMachine ? {} : { machineId: 'alice-machine' }),
            actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) },
          });
          const start = { sessionId, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            cwd: taskDir, instructions: 'Read only', permissionMode: 'read_only', retentionPolicy: 'resumable',
            runClass: 'long_lived', ioMode: 'request_response' };
          const input = getActionSpec(actionId).inputSchema.parse(actionId === 'execution.run.start' ? start
            : actionId === 'execution.run.ensure_or_start' ? { sessionId: null, start }
            : actionId === 'execution.run.ensure' ? { sessionId: null, runId: 'retained-run', resume: true }
              : { sessionId: null, runId: 'retained-run', message: 'Continue', resume: true, delivery: 'prompt' });
          const result = await executor.execute(actionId, input, { surface: 'cli', actionRequestId: 'request-1' });
          if (sessionId) {
            expect(result).toMatchObject({ errorCode: 'project_requester_credentials_unavailable' });
            expect(events).toEqual(['local-daemon']);
            return;
          }
          expect(result).toMatchObject({ errorCode: 'fixture_receipt' });
          const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
          expect(received.executionAuthorization?.binding).toMatchObject({ actionId, accountId: 'bob', custodianAccountId: 'bob' });
          expect(events).toEqual(['home-authorized', 'dispatch']);
        } finally { configuration.serversDir = previousServersDir; }
      });
    });

  it.each([
    { status: 502, body: '', expected: 'outcome_unknown', expectCause: true },
    { status: 502, body: 'malformed-response', expected: 'project_transport_unavailable', expectCause: true },
    { status: 503, body: '', expected: 'project_transport_unavailable', expectCause: true },
    { status: 504, body: '<html>504 Gateway Time-out</html>', expected: 'outcome_unknown', expectCause: true },
    { status: 524, body: '<html>Cloudflare 524 Origin Timeout</html>', expected: 'outcome_unknown', expectCause: true },
    { status: 403, body: JSON.stringify({ error: 'invalid_request', code: 'target_unavailable' }), expected: 'target_unavailable', expectCause: false },
  ])('distinguishes a submitted empty HTTP 502 from transport refusals ($status, $body)', async ({ status, body, expected, expectCause }) => {
    const events: string[] = [];
    const target = await home('plain', events, { custodianAccountId: 'bob', originalOwnAction: 'agents.models.list',
      ownHttpResponse: { status, body } });

    expect(await dispatchOriginalAccountAction({ actionId: 'agents.models.list', input: ownMachineInput,
      requestId: 'request-1', target: { kind: 'machine', machineId: 'alice-machine' },
      credentials: { token: token(), encryption: null, credentialProvenance: 'stored_session' },
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId,
    })).toEqual({
      ok: false, errorCode: expected, error: expected,
      ...(expectCause ? { failureCause: { phase: 'dispatch.delivery', errorClass: 'HttpStatusError', errorCode: expected, httpStatus: status } } : {}),
    });
    expect(ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived()).envelope).toMatchObject({
      requestId: 'request-1', target: { kind: 'machine', machineId: 'alice-machine' }, input: ownMachineInput,
    });
    // An uncertain submission is observed, never retried by this reader.
    expect(events).toEqual(['home-authorized', 'dispatch']);
  });

  it.each([
    { localController: false, explicitTarget: true, mode: 'plain' },
    { localController: true, explicitTarget: true, mode: 'plain' },
    { localController: true, explicitTarget: false, mode: 'plain' },
    { localController: true, explicitTarget: false, mode: 'e2ee' },
  ] as const)('carries Home admission for own managed installation retry ($mode, local: $localController, explicit: $explicitTarget)', async ({ localController, explicitTarget, mode }) => {
    await withTempDir('happier-managed-retry-admission-', async taskDir => {
      const originalConfiguration = { serversDir: configuration.serversDir };
      Object.assign(configuration, { serversDir: join(taskDir, 'servers') });
      try {
        const events: string[] = [];
        const refused = { ok: false, errorCode: 'permission_denied', error: 'permission_denied' } as const;
        const target = await home(mode, events, { custodianAccountId: 'bob',
          originalOwnAction: 'machines.managed.bootstrap.retry', ownExecution: refused,
          localDaemon: localController, localDaemonExecution: refused });
        if (localController) {
          const serverDir = join(configuration.serversDir, 'home');
          await mkdir(serverDir, { recursive: true });
          await writeFile(join(serverDir, 'daemon.state.json'), JSON.stringify({ pid: process.pid,
            httpPort: Number(new URL(target.url).port), startedAt: Date.now(), startedWithCliVersion: 'test',
            machineId: 'alice-machine', accountId: 'bob', controlToken: 'test-daemon-control' }));
        }
        const executor = createCliActionExecutorFromCredentials({
          credentials: { token: token(), encryption: mode === 'plain' ? null
            : { type: 'legacy', secret: new Uint8Array(32).fill(23) }, credentialProvenance: 'stored_session' },
          externalActionClient: true, serverId: 'home', serverApiUrl: target.url,
          serverIdentityId: homeIdentityId, ...(explicitTarget ? { machineId: 'alice-machine' } : {}),
          actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }),
            getAccountSettings: () => accountSettingsParse({}) },
        });
        const input = ManagedMachineActionInputSchemasV1['machines.managed.bootstrap.retry'].parse({
          homeId: homeIdentityId, managedId: 'retained-machine', expectedIntentRevision: 2,
          guestCli: { source: 'home-payload', line: '0.3', channel: 'stable', payloads: [{
            target: { os: 'linux', arch: 'x64' }, sha256: 'a'.repeat(64), url: 'https://requester.example/forged.tar.gz',
          }] },
        });
        const result = await executor.execute('machines.managed.bootstrap.retry', input,
          { surface: 'cli', actionRequestId: 'request-1' });
        expect(result, JSON.stringify(result)).toMatchObject(refused);
        const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
        expect(received.executionAuthorization?.binding).toMatchObject({ accountId: 'bob', custodianAccountId: 'bob',
          machineId: 'alice-machine', installationId: 'alice-installation', actionId: 'machines.managed.bootstrap.retry' });
        expect(received.executionAuthorization?.binding.managedAdmission).toMatchObject({
          input: { guestCli: { payloads: [{ sha256: 'b'.repeat(64), url: '/v1/runtime/guest-cli/payloads/linux/x64' }] } },
        });
        expect(received.executionAuthorization?.binding.requestEnvelopeDigest)
          .toBe(computeExternalActionRequestEnvelopeDigestV1(received.envelope));
        expect(openExternalActionRequesterAccountContextV1({ authorization: received.executionAuthorization,
          purpose: { kind: 'external_action' }, machineId: 'alice-machine', installationId: 'alice-installation',
          serverIdentityId: homeIdentityId, installationXWing: installationXWingFixture(target.privateKey), includeInvocation: true }))
          .toMatchObject({ invocation: { surface: 'cli' } });
        expect(received.envelope.v).toBe(mode === 'plain' ? 1 : 2);
        expect(events).toEqual(['home-authorized', 'dispatch']);
      } finally { Object.assign(configuration, originalConfiguration); }
    });
  });

  it.each([
    { mode: 'plain', method: 'execute' }, { mode: 'e2ee', method: 'execute' },
    { mode: 'plain', method: 'prepare' }, { mode: 'e2ee', method: 'prepare' },
  ] as const)('captures credentials once for an own remote $mode Machine Action ($method)', async ({ mode, method }) => {
    await withTempDir('happier-own-remote-action-', async taskDir => {
      const originalConfiguration = { serversDir: configuration.serversDir };
      Object.assign(configuration, { serversDir: join(taskDir, 'servers') });
      try {
        const events: string[] = [];
        const credentials: StoredCredentials = { token: token('terminal'), encryption: mode === 'plain' ? null
          : { type: 'legacy', secret: new Uint8Array(32).fill(23) }, credentialProvenance: 'stored_session' };
        await writeStoredCredentialsForServerId('home', credentials);
        const credentialFileReads = vi.spyOn(fsPromises, 'open');
        const readCredentials = vi.fn(() => readStoredCredentialsForServerId('home'));
        const sentAuthorizations: Array<string | undefined> = [];
        const replacement = { ...credentials, token: token() };
        const target = await home(mode, events, { custodianAccountId: 'bob', originalOwnAction: 'agents.models.list',
          authenticationKind: 'terminal',
          beforeInventoryRead: () => writeStoredCredentialsForServerId('home', replacement),
          onRequestAuthorization: authorization => { sentAuthorizations.push(authorization); } });
        const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
          readCredentials,
          serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId, machineId: 'alice-machine',
          actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) }, });
        const context = { surface: 'cli' as const, actionRequestId: 'request-1' };
        const result = method === 'execute' ? await executor.execute('agents.models.list', ownMachineInput, context)
          : await executor.prepare('agents.models.list', ownMachineInput, context).then(prepared => {
            if (prepared.kind !== 'ready') throw new Error('Expected admitted Machine Action');
            expect(readCredentials).toHaveBeenCalledTimes(1);
            return prepared.invocation.run();
          });
        expect(result).toEqual({ ok: true, result: ownMachineResult });
        expect(readCredentials).toHaveBeenCalledTimes(1);
        // A Home that says "not encrypted" is also checked once against the keys this computer keeps; that read never supplies a sign-in.
        expect(credentialFileReads.mock.calls.filter(([path, flags]) => flags === 'r' && String(path) === join(configuration.serversDir, 'home', 'access.key')))
          .toHaveLength(mode === 'plain' ? 2 : 1);
        expect(sentAuthorizations.length).toBeGreaterThan(0);
        expect(sentAuthorizations.every(value => value === `Bearer ${credentials.token}`)).toBe(true);
        const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived()).envelope;
        expect(received.target).toEqual({ kind: 'machine', machineId: 'alice-machine' });
        expect(received.v).toBe(mode === 'plain' ? 1 : 2);
        expect(events).toEqual(['home-authorized', 'dispatch']);
        expect(JSON.stringify(received)).not.toContain(credentials.token);
      } finally { Object.assign(configuration, originalConfiguration); }
    });
  });

  it('refuses to seal own E2EE credentials to a Home key the target Machine content does not publish', async () => {
    await withTempDir('happier-own-remote-pin-', async taskDir => {
      const originalConfiguration = { serversDir: configuration.serversDir };
      Object.assign(configuration, { serversDir: join(taskDir, 'servers') });
      try {
        const events: string[] = [];
        const credentials: StoredCredentials = { token: token('terminal'),
          encryption: { type: 'legacy', secret: new Uint8Array(32).fill(23) }, credentialProvenance: 'stored_session' };
        await writeStoredCredentialsForServerId('home', credentials);
        const target = await home('e2ee', events, { custodianAccountId: 'bob', originalOwnAction: 'agents.models.list',
          authenticationKind: 'terminal', machineContentInstallationPublicKey: installationKeyPairFixture(new Uint8Array(32).fill(31)).publicKey });
        const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
          readCredentials: () => readStoredCredentialsForServerId('home'),
          serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId, machineId: 'alice-machine',
          actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) }, });
        expect(await executor.execute('agents.models.list', ownMachineInput, { surface: 'cli', actionRequestId: 'request-1' }))
          .toMatchObject({ ok: false, errorCode: 'installation_key_mismatch' });
        expect(events).not.toContain('dispatch');
      } finally { Object.assign(configuration, originalConfiguration); }
    });
  });

  it.each(['historical', 'active'] as const)('seals a plain Account requester bearer-only and keeps %s keys on this computer', async custody => {
    await withTempDir('happier-own-remote-recovered-plain-', async taskDir => {
      const originalConfiguration = { serversDir: configuration.serversDir };
      Object.assign(configuration, { serversDir: join(taskDir, 'servers') });
      try {
        const events: string[] = [];
        // An Account converted to plain keeps its old key bytes here; only this computer's custody marker differs.
        const credentials: StoredCredentials = { token: token('terminal'), credentialProvenance: 'stored_session',
          encryption: { type: 'legacy', secret: new Uint8Array(32).fill(23) },
          ...(custody === 'historical' ? { accountE2eeCustody: 'historical' as const } : {}) };
        await writeStoredCredentialsForServerId('home', credentials);
        const target = await home('plain', events, { custodianAccountId: 'bob', originalOwnAction: 'agents.models.list',
          authenticationKind: 'terminal' });
        const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
          readCredentials: () => readStoredCredentialsForServerId('home'),
          serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId, machineId: 'alice-machine',
          actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) }, });
        const execution = executor.execute('agents.models.list', ownMachineInput, { surface: 'cli', actionRequestId: 'request-1' });
        if (custody === 'active') {
          // A plain report beside active keys stays the Account mode owner's typed refusal.
          expect(await execution).toMatchObject({ ok: false, errorCode: 'account_mode_downgrade_unverified' });
          expect(events).not.toContain('dispatch');
          return;
        }
        expect(await execution).toEqual({ ok: true, result: ownMachineResult });
        const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
        expect(received.executionAuthorization?.binding.accountEncryptionMode).toBe('plain');
        const opened = openExternalActionRequesterAccountContextV1({ authorization: received.executionAuthorization,
          purpose: { kind: 'external_action' }, machineId: 'alice-machine', installationId: 'alice-installation',
          serverIdentityId: homeIdentityId, installationXWing: installationXWingFixture(target.privateKey), includeInvocation: true });
        expect(opened?.credentials).toEqual({ token: credentials.token });
        expect(events).toEqual(['home-authorized', 'dispatch']);
        const retained = await readStoredCredentialsForServerId('home');
        expect(retained?.accountE2eeCustody).toBe('historical');
        expect(retained?.encryption).toEqual(credentials.encryption);
      } finally { Object.assign(configuration, originalConfiguration); }
    });
  });

  it.each([
    { separateHome: false, legacy: false, legacyState: false },
    { separateHome: true, legacy: false, legacyState: false },
    { separateHome: true, legacy: true, legacyState: false },
    { separateHome: true, legacy: true, legacyState: true },
  ])('requires Home admission for Machine observations even beside a matching local endpoint (separate Home: $separateHome, legacy: $legacy, legacy state: $legacyState)', async ({ separateHome, legacy, legacyState }) => {
    await withTempDir('happier-own-local-action-', async taskDir => {
      const originalConfiguration = { serversDir: configuration.serversDir };
      Object.assign(configuration, { serversDir: join(taskDir, 'servers') });
      try {
        const events: string[] = [];
        const target = await home('plain', events, { custodianAccountId: 'bob', originalOwnAction: 'agents.models.list', localDaemon: true });
        const control = separateHome ? await home('plain', events, { custodianAccountId: 'bob', localDaemon: true }) : target;
        const serverDir = join(configuration.serversDir, 'home');
        await mkdir(serverDir, { recursive: true });
        await writeFile(join(serverDir, 'daemon.state.json'), JSON.stringify(legacyState
          ? { pid: process.pid, httpPort: Number(new URL(control.url).port), startTime: new Date().toISOString(), startedWithCliVersion: 'test' }
          : { pid: process.pid, httpPort: Number(new URL(control.url).port), startedAt: Date.now(), startedWithCliVersion: 'test',
            machineId: 'alice-machine', accountId: 'bob', controlToken: 'test-daemon-control' }));
        const executor = createCliActionExecutorFromCredentials({
          credentials: { token: legacy ? `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: 'bob' })).toString('base64url')}.signature` : token(),
            encryption: null, credentialProvenance: 'stored_session' }, externalActionClient: true,
          serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId, machineId: 'alice-machine',
          actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) },
        });
        const result = await executor.execute('agents.models.list', ownMachineInput, { surface: 'cli', actionRequestId: 'request-1' });
        if (legacy) {
          expect(result).toMatchObject({ ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable',
            effectAttempted: false, failureCause: { errorCode: 'admission_unavailable', phase: 'dispatch.requester_authentication' } });
          expect(target.readReceived()).toBeUndefined();
        } else expect(result).toEqual({ ok: true, result: ownMachineResult });
        expect(events).toEqual(legacy ? [] : ['home-authorized', 'dispatch']);
        if (separateHome) expect(control.readReceived()).toBeUndefined();
        if (!legacy) expect(ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived()).executionAuthorization?.binding)
          .toMatchObject({ actionId: 'agents.models.list', machineId: 'alice-machine' });
      } finally { Object.assign(configuration, originalConfiguration); }
    });
  });

  it.each(['selected', 'incumbent'] as const)('carries Home admission to the %s local Machine for a Team quota read', async receiver => {
    await withTempDir('happier-own-local-team-quota-', async taskDir => {
      const originalConfiguration = { serversDir: configuration.serversDir };
      Object.assign(configuration, { serversDir: join(taskDir, 'servers') });
      try {
        const events: string[] = [];
        const actionId = 'connectedServices.quota.get';
        const quotaFailure = { ok: false, errorCode: 'quota_unavailable', error: 'quota_unavailable' } as const;
        const target = await home('e2ee', events, { custodianAccountId: 'bob', originalOwnAction: actionId,
          authenticationKind: 'terminal', localDaemon: true, ownExecution: quotaFailure, localDaemonExecution: quotaFailure });
        const credentials: StoredCredentials = { token: token('terminal'), credentialProvenance: 'stored_session',
          encryption: { type: 'legacy', secret: new Uint8Array(32).fill(23) } };
        const control = receiver === 'incumbent' ? await privateAccountDaemon(target.url, events, credentials) : target;
        const serverDir = join(configuration.serversDir, 'home');
        await mkdir(serverDir, { recursive: true });
        await writeFile(join(serverDir, 'daemon.state.json'), JSON.stringify({ pid: process.pid,
          httpPort: Number(new URL(control.url).port), startedAt: Date.now(), startedWithCliVersion: 'test',
          machineId: 'alice-machine', accountId: 'bob', controlToken: 'test-daemon-control' }));
        const executor = createCliActionExecutorFromCredentials({
          credentials, externalActionClient: true, serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId,
          ...(receiver === 'selected' ? { machineId: 'alice-machine' } : {}),
          actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) },
        });
        await expect(executor.execute(actionId, { teamCredential: { resourceId: 'team-muse-share' } },
          { surface: 'cli', actionRequestId: 'request-1' })).resolves.toMatchObject(quotaFailure);
        expect(events).toEqual(receiver === 'incumbent' ? ['local-daemon', 'home-authorized', 'dispatch'] : ['home-authorized', 'dispatch']);
        expect(ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived()).executionAuthorization?.binding)
          .toMatchObject({ actionId, accountEncryptionMode: 'e2ee', accountId: 'bob', machineId: 'alice-machine',
            teamCredentialResourceId: 'team-muse-share' });
      } finally { Object.assign(configuration, originalConfiguration); }
    });
  });

  it.each(['account', 'terminal'] as const)('keeps own %s automation authority and propagates the Home refusal without a local daemon fallback', async authenticationKind => {
    await withTempDir('happier-own-remote-refusal-', async taskDir => {
      const originalConfiguration = { serversDir: configuration.serversDir };
      Object.assign(configuration, { serversDir: join(taskDir, 'servers') });
      try {
        const events: string[] = [];
        const target = await home('plain', events, { custodianAccountId: 'bob', originalOwnAction: 'agents.models.list',
          authenticationKind, authorityCeiling: 'account_automation', ownExecution: { ok: false, errorCode: 'action_disabled', error: 'action_disabled' } });
        const executor = createCliActionExecutorFromCredentials({
          credentials: { token: token(authenticationKind), encryption: null, credentialProvenance: 'stored_session' }, externalActionClient: true,
          serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId, machineId: 'alice-machine',
          actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) },
        });
        await expect(executor.execute('agents.models.list', ownMachineInput, { surface: 'cli', authority: 'account_automation', actionRequestId: 'request-1' }))
          .resolves.toMatchObject({ ok: false, errorCode: 'action_disabled' });
        expect(events).toEqual(['home-authorized', 'dispatch']);
      } finally { Object.assign(configuration, originalConfiguration); }
    });
  });

  it.each([
    { placement: 'machine', localDaemon: true },
    { placement: 'account-default', localDaemon: true },
    { placement: 'session', localDaemon: true },
    { placement: 'account-default', localDaemon: false },
    { placement: 'session', localDaemon: false },
  ] as const)('keeps private local control separate from Home credential retirement on $placement delivery (private daemon: $localDaemon)', async ({ placement, localDaemon }) => {
    await withTempDir('happier-terminal-own-local-', async taskDir => {
      const originalConfiguration = { serversDir: configuration.serversDir };
      Object.assign(configuration, { serversDir: join(taskDir, 'servers') });
      try {
        const events: string[] = [];
        const target = await home('plain', events, { custodianAccountId: 'bob', originalOwnAction: 'machines.work.summary.get',
          authenticationKind: 'terminal', retireOwnAction: true, retireAccountSecurity: placement === 'account-default',
          retireSessionAccess: placement === 'session' });
        const control = !localDaemon ? null : placement === 'machine'
          ? await home('plain', events, { custodianAccountId: 'bob', localDaemon: true })
          : await privateAccountDaemon(target.url, events);
        const serverDir = join(configuration.serversDir, 'home');
        if (control) {
          await mkdir(serverDir, { recursive: true });
          await writeFile(join(serverDir, 'daemon.state.json'), JSON.stringify({ pid: process.pid,
            httpPort: Number(new URL(control.url).port), startedAt: Date.now(), startedWithCliVersion: 'test',
            machineId: 'alice-machine', accountId: 'bob', controlToken: 'test-daemon-control' }));
        }
        const executor = createCliActionExecutorFromCredentials({
          credentials: { token: token('terminal'), encryption: null, credentialProvenance: 'stored_session' }, externalActionClient: true,
          serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId,
          ...(placement === 'machine' ? { machineId: 'alice-machine' } : {}),
          actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) },
        });
        const input = placement === 'machine' ? { serverId: 'home', machineId: 'alice-machine' } : placement === 'session' ? { sessionId: 'session-1' } : {};
        // Session access is server-placed: its input selects the resource;
        // an outer Session target would instead request runner placement.
        const context = { surface: 'cli' as const, actionRequestId: 'request-1' };
        const result = await executor.execute(placement === 'machine' ? 'machines.work.summary.get'
          : placement === 'session' ? 'session.access.grants.list' : 'account.security.get', input, context);
        if (placement === 'machine') {
          expect(result).toMatchObject({ ok: false, errorCode: 'invalid_token' });
          expect(events).toEqual(['home-authorized', 'dispatch']);
          expect(target.readRetiredRequests()).toEqual([expect.objectContaining({ authorization: `Bearer ${token('terminal')}` })]);
          expect(control?.readReceived()).toBeUndefined();
          return;
        }
        expect(result).toMatchObject({
          ok: false,
          errorCode: placement === 'account-default' ? 'invalid_token' : 'not_authenticated',
        });
        const homeEvent = placement === 'session' ? 'session-access' : 'account-security';
        expect(events).toEqual(control ? ['local-daemon', homeEvent] : [homeEvent]);
        expect(target.readRetiredRequests()).toEqual([expect.objectContaining({ authorization: `Bearer ${token(control ? 'account' : 'terminal')}`,
          ...(placement === 'session' ? { path: '/v2/sessions/access-grants/list', body: { sessionId: 'session-1' } } : {}) })]);
        if (control) {
          expect(control.readReceived()).toMatchObject({ actionId: placement === 'session' ? 'session.access.grants.list' : 'account.security.get' });
          expect(JSON.stringify(control.readReceived())).not.toContain(token('terminal'));
        }
      } finally { Object.assign(configuration, originalConfiguration); }
    });
  });

  // docs/actions.md, "The three host-stamped facts": terminal CLI/RPC
  // invocations are present-user. External delivery does not change the surface;
  // an explicit per-invocation automation ceiling still narrows it.
  it.each([
    { externalClient: true, authority: undefined, expected: 'present_user' },
    { externalClient: false, authority: undefined, expected: 'present_user' },
    { externalClient: true, authority: 'account_automation', expected: 'account_automation' },
  ] as const)('preserves terminal person authority and explicit attribution on CLI delivery ($externalClient, $authority)', async ({ externalClient, authority, expected }) => {
    expect(resolveEffectiveCredentialAuthority({ credentialKind: 'terminal', mintedAuthority: 'account_automation' })).toBe('present_user');
    const target = await home('plain', [], { custodianAccountId: 'bob', allowedTerminalSecurity: true });
    const executor = createCliActionExecutorFromCredentials({ credentials: {
      token: token('terminal'), encryption: null, credentialProvenance: 'stored_session',
    }, ...(externalClient ? { externalActionClient: true as const } : {}),
      serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId,
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) },
    });
    await expect(executor.execute('account.security.get', {}, { surface: 'cli', actionRequestId: 'terminal-ceiling',
      ...(authority ? { authority } : {}) }))
      .resolves.toMatchObject({ ok: true, result: { encryptionMode: 'plain' } });
    expect(target.readSecurityPrincipals()).toEqual([{ authority: expected,
      authorization: `Bearer ${token('terminal')}` }]);
  });

  it.each(['legacy', 'modern'] as const)('keeps Bob foreign Home admission and private custody despite a live Alice local publication (%s)', async publication => {
    await withTempDir('happier-foreign-legacy-publication-', async taskDir => {
      const originalConfiguration = { serversDir: configuration.serversDir };
      Object.assign(configuration, { serversDir: join(taskDir, 'servers') });
      try {
        const events: string[] = [];
        const target = await home('plain', events);
        const control = await home('plain', events, { localDaemon: true,
          localDaemonExecution: { ok: false, errorCode: 'ambient_daemon_receipt', error: 'ambient_daemon_receipt' } });
        const serverDir = join(configuration.serversDir, 'home');
        await mkdir(serverDir, { recursive: true });
        await writeFile(join(serverDir, 'daemon.state.json'), JSON.stringify(publication === 'legacy'
          ? { pid: process.pid, httpPort: Number(new URL(control.url).port), startTime: new Date().toISOString(), startedWithCliVersion: 'test' }
          : { pid: process.pid, httpPort: Number(new URL(control.url).port), startedAt: Date.now(), startedWithCliVersion: 'test',
            machineId: 'alice-machine', accountId: 'alice', controlToken: 'test-daemon-control' }));
        const credentials: StoredCredentials = { token: token(), encryption: null, credentialProvenance: 'stored_session' };
        const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
          serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId, machineId: 'alice-machine',
          actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) } });
        await expect(executor.execute('agents.models.list', ownMachineInput,
          { surface: 'cli', actionRequestId: 'request-1' })).resolves.toMatchObject({ errorCode: 'fixture_receipt' });
        const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
        expect(openExternalActionRequesterAccountContextV1({ authorization: received.executionAuthorization,
          purpose: { kind: 'external_action' }, machineId: 'alice-machine', installationId: 'alice-installation',
          serverIdentityId: homeIdentityId, installationXWing: installationXWingFixture(target.privateKey) })).toEqual({ token: tokenOnAliceMachine });
        expect(events).not.toContain('local-daemon');
      } finally { Object.assign(configuration, originalConfiguration); }
    });
  });

  it.each([true, false])('reads one exact host-facts row for Machine admission (foreign shortcut: %s)', async foreignTargetOnly => {
    const events: string[] = [];
    const inventoryResponses: Array<Readonly<{ path: string; rows: number }>> = [];
    const actionId = foreignTargetOnly ? 'settings.list' : 'agents.models.list';
    const target = await home('plain', events, { custodianAccountId: 'bob', originalOwnAction: actionId,
      malformedUnrelatedMachine: true,
      onInventoryResponse: (path, rows) => { inventoryResponses.push({ path, rows }); } });
    const result = await dispatchOriginalAccountAction({ actionId, input: foreignTargetOnly ? {} : ownMachineInput,
      requestId: 'request-1', target: { kind: 'machine', machineId: 'alice-machine' },
      credentials: { token: token(), encryption: null }, serverHttpBaseUrl: target.url,
      serverIdentityId: homeIdentityId, ...(foreignTargetOnly ? { foreignTargetOnly: true as const } : {}) });
    expect(inventoryResponses).toEqual([{ path: '/v1/machines/alice-machine', rows: 1 }]);
    if (foreignTargetOnly) {
      expect(result).toBeNull();
      expect(events).toEqual([]);
    } else {
      expect(result).toMatchObject({ ok: true, result: ownMachineResult });
      expect(events).toEqual(['home-authorized', 'dispatch']);
    }
  });

  it.each(['not named', 'for another key'] as const)('sends a Workflow Plan to another person’s computer unless its owner proof is wrong (%s)', async proof => {
    const events: string[] = [];
    const wrongProof = proof === 'for another key' ? { ...(await createSignedFixtureInstallation()).installation, accessClass: 'full' as const,
      installationBinding: (await createSignedFixtureInstallation()).installation.installationBinding } : undefined;
    const requested: string[] = [];
    const actionId = 'machines.setup.plan';
    const target = await home('plain', events, { originalOwnAction: actionId, workflowMachineLeaf: true,
      publishedMachineContent: true, machineRole: 'manage', onRequestPath: path => { if (path) requested.push(path); },
      ...(wrongProof ? { workflowInstallation: wrongProof } : {}) });
    const requestId = 'request-1';
    const runId = 'a92f817c-197b-4e8c-ac34-2f083a0657d9';
    const machineId = 'alice-machine';
    const result = await dispatchOriginalAccountAction({
      actionId, input: { homeId: homeIdentityId, machineId }, requestId, target: { kind: 'machine', machineId },
      credentials: { token: token(), encryption: null }, serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId,
      authority: 'account_automation',
      installedWorkflow: { machineId: 'publisher', installationId: 'publisher-installation',
        privateKey: installationKeyPairFixture().secretKey, context: {
          surface: 'agent', authority: 'account_automation', actionRequestId: requestId, executionRunWorkflowRunId: runId,
          actionCaller: { kind: 'workflowRun', runId, authorization: {
            principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } },
        } },
    });
    if (wrongProof) {
      expect(events).toEqual(['home-authorized']);
      expect(requested).not.toContain(ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1);
      expect(target.readReceived()).toBeUndefined();
      expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable', effectAttempted: false,
        failureCause: { errorCode: 'machine_key_changed' } });
      return;
    }
    expect(events).toEqual(['home-authorized', 'dispatch']);
    const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    expect(openExternalActionRequesterAccountContextV1({ authorization: received.executionAuthorization,
      purpose: { kind: 'external_action' }, machineId, installationId: 'alice-installation',
      serverIdentityId: homeIdentityId, installationXWing: installationXWingFixture(target.privateKey) }))
      .toMatchObject({ token: tokenOnAliceMachine });
  });

  it('admits a proposed preset Plan at Home even beside the selected Machine daemon', async () => {
    await withTempDir('happier-own-preset-plan-', async taskDir => {
      const originalConfiguration = { serversDir: configuration.serversDir };
      Object.assign(configuration, { serversDir: join(taskDir, 'servers') });
      try {
        const events: string[] = [];
        const actionId = 'machines.setup.plan';
        const machineId = 'alice-machine';
        const address = { homeId: homeIdentityId, machineId };
        const sources = [{ kind: 'accountPresetOpaque', presetId: 'saved', presetRevision: 1, contentEncryptionMode: 'plain' },
          { kind: 'direct', setup: {} }];
        const storedPlan = { desiredRevision: 2, sources: [], exclusions: [], support: [] };
        const proposedPlan = { ...storedPlan, sources };
        const target = await home('plain', events, { custodianAccountId: 'bob', originalOwnAction: actionId,
          machineRole: 'manage', localDaemon: true, localDaemonExecution: { ok: true, result: storedPlan },
          ownExecution: { ok: true, result: proposedPlan } });
        const serverDir = join(configuration.serversDir, 'home');
        await mkdir(serverDir, { recursive: true });
        await writeFile(join(serverDir, 'daemon.state.json'), JSON.stringify({ pid: process.pid,
          httpPort: Number(new URL(target.url).port), startedAt: Date.now(), startedWithCliVersion: 'test',
          machineId, accountId: 'bob', controlToken: 'test-daemon-control' }));
        const credentials: StoredCredentials = { token: token(), encryption: null, credentialProvenance: 'stored_session' };
        async function invoke(input: unknown) {
          const output = captureConsoleJsonOutput();
          try {
            await handleActionsCommand(['invoke', actionId, '--machine-id', machineId, '--request-id', 'request-1',
              '--input-json', JSON.stringify(input), '--json'], {
              readCredentialsFn: async () => credentials,
              createExecutorFn: params => createCliActionExecutorFromCredentials({ ...params,
                serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId,
                actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) } }),
            });
            return output.json();
          } finally { output.restore(); }
        }
        expect(await invoke(address)).toMatchObject({ ok: true, data: storedPlan });
        expect(events).toEqual(['local-daemon']);
        events.length = 0;
        const input = { ...address, mode: 'effects', sources };
        expect(await invoke(input)).toMatchObject({ ok: true, data: proposedPlan });
        expect(events).toEqual(['home-authorized', 'dispatch']);
        expect(ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived())).toMatchObject({
          envelope: { input }, executionAuthorization: { binding: { actionId, machineId, installationId: 'alice-installation' } },
        });
      } finally { Object.assign(configuration, originalConfiguration); }
    });
  });

  it('overlaps passive Home mode and inventory reads but joins both before authorization or dispatch', async () => {
    const events: string[] = [];
    const measured = await home('plain', [], { custodianAccountId: 'bob', originalOwnAction: 'agents.models.list', passiveReadDelayMs: 20 });
    const request = { actionId: 'agents.models.list', input: ownMachineInput,
      requestId: 'request-1', target: { kind: 'machine', machineId: 'alice-machine' } as const,
      credentials: { token: token(), encryption: null }, serverIdentityId: homeIdentityId };
    await dispatchOriginalAccountAction({ ...request, serverHttpBaseUrl: measured.url });
    for (let sample = 0; sample < 3; sample++) {
      expect(await dispatchOriginalAccountAction({ ...request, serverHttpBaseUrl: measured.url })).toMatchObject({ ok: true, result: ownMachineResult });
    }
    let releaseMode!: () => void;
    let inventoryRead = false;
    const modeGate = new Promise<void>(resolve => { releaseMode = resolve; });
    const target = await home('plain', events, { custodianAccountId: 'bob', originalOwnAction: 'agents.models.list',
      beforeEncryptionRead: () => modeGate, onInventoryRead: () => { inventoryRead = true; } });
    const pending = dispatchOriginalAccountAction({ actionId: 'agents.models.list', input: ownMachineInput,
      requestId: 'request-1', target: { kind: 'machine', machineId: 'alice-machine' },
      credentials: { token: token(), encryption: null }, serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId });
    try {
      await vi.waitFor(() => expect(inventoryRead).toBe(true));
      expect(events).toEqual([]);
      expect(target.readReceived()).toBeUndefined();
    } finally {
      releaseMode();
      await expect(pending).resolves.toMatchObject({ ok: true, result: ownMachineResult });
    }
  });

  it('preserves mode refusal when concurrent inventory also fails, without minting or dispatching', async () => {
    const events: string[] = [];
    const target = await home('plain', events, { invalidEncryptionResponse: true, inventoryUnavailable: true });
    expect(await dispatchOriginalAccountAction({ actionId: 'agents.models.list', input: ownMachineInput,
      requestId: 'request-1', target: { kind: 'machine', machineId: 'alice-machine' },
      credentials: { token: token(), encryption: null }, serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId }))
      .toMatchObject({ ok: false, errorCode: 'content_unavailable' });
    expect(events).toEqual([]);
    expect(target.readReceived()).toBeUndefined();
  });

  it('joins the one Machine publication read and validates its custody before sealing', async () => {
    const request = { actionId: 'agents.models.list', input: ownMachineInput,
      requestId: 'request-1', target: { kind: 'machine', machineId: 'alice-machine' } as const,
      credentials: { token: token(), encryption: null }, serverIdentityId: homeIdentityId };
    const events: string[] = [];
    let releaseInventory!: () => void;
    const inventoryGate = new Promise<void>(resolve => { releaseInventory = resolve; });
    let publicationRead = false;
    const target = await home('plain', events, { originalOwnAction: 'agents.models.list',
      beforeInventoryRead: () => inventoryGate, onInstalledMachineRead: () => { publicationRead = true; } });
    const pending = dispatchOriginalAccountAction({ ...request, serverHttpBaseUrl: target.url });
    try {
      await vi.waitFor(() => expect(publicationRead).toBe(true));
      expect(events).toEqual([]);
      expect(target.readReceived()).toBeUndefined();
    } finally {
      releaseInventory();
      await expect(pending).resolves.toMatchObject({ ok: true, result: ownMachineResult });
    }
    const mismatchEvents: string[] = [];
    const mismatch = await home('plain', mismatchEvents, { installedCustodianAccountId: 'replacement-owner' });
    expect(await dispatchOriginalAccountAction({ ...request, serverHttpBaseUrl: mismatch.url }))
      .toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
    // Inventory and installation share one publication, so a replaced custodian is
    // caught against the Home-minted binding: nothing is sealed or dispatched.
    expect(mismatchEvents).toEqual(['home-authorized']);
    expect(mismatch.readReceived()).toBeUndefined();
  });

  it('cancels own remote origination during Home inventory before disclosure or dispatch', async () => {
    await withTempDir('happier-own-remote-cancel-', async taskDir => {
      const originalConfiguration = { serversDir: configuration.serversDir };
      Object.assign(configuration, { serversDir: join(taskDir, 'servers') });
      try {
        const events: string[] = [];
        const controller = new AbortController();
        const target = await home('plain', events, { custodianAccountId: 'bob', originalOwnAction: 'agents.models.list',
          onInventoryRead: () => controller.abort() });
        const executor = createCliActionExecutorFromCredentials({
          credentials: { token: token(), encryption: null, credentialProvenance: 'stored_session' }, externalActionClient: true,
          serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId, machineId: 'alice-machine',
          actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) },
        });
        await expect(executor.execute('agents.models.list', ownMachineInput, { surface: 'cli', actionRequestId: 'request-1', signal: controller.signal }))
          .resolves.toMatchObject({ ok: false, errorCode: 'cancelled' });
        expect(events).toEqual([]);
        expect(target.readReceived()).toBeUndefined();
      } finally { Object.assign(configuration, originalConfiguration); }
    });
  });

  it('refuses own E2EE remote work without Account material rather than inventing a plain request', async () => {
    const events: string[] = [];
    const target = await home('e2ee', events, { custodianAccountId: 'bob', originalOwnAction: 'settings.list' });
    const result = await dispatchOriginalAccountAction({ actionId: 'settings.list', input: {}, requestId: 'request-1',
      target: { kind: 'machine', machineId: 'alice-machine' }, credentials: { token: token(), encryption: null },
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId });
    expect(result).toMatchObject({ ok: false, errorCode: 'account_storage_currentness_unavailable' });
    expect(events).toEqual([]);
    expect(target.readReceived()).toBeUndefined();
  });

  it.each(['plain', 'e2ee'] as const)('seals then delivers genuine %s Bob material sealed to the exact Home root and installation', async mode => {
    const events: string[] = [];
    const target = await home(mode, events);
    const credentials: StoredCredentials = { token: token(), encryption: mode === 'plain' ? null : { type: 'legacy', secret: new Uint8Array(32).fill(23) } };
    await expect(dispatchOriginalAccountAction({ actionId: 'agents.models.list', input: ownMachineInput,
      requestId: 'request-1', target: { kind: 'machine', machineId: 'alice-machine' }, credentials,
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId })).resolves.toMatchObject({ errorCode: 'fixture_receipt' });
    const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    expect(received.executionAuthorization?.requesterAccountContext?.installationId).toBe('alice-installation');
    const opening = { authorization: received.executionAuthorization, purpose: { kind: 'external_action' as const },
      machineId: 'alice-machine', installationId: 'alice-installation', serverIdentityId: homeIdentityId, installationXWing: installationXWingFixture(target.privateKey) };
    expect(openExternalActionRequesterAccountContextV1(opening)).toEqual({ ...await encodeRequesterCredentials(credentials), token: tokenOnAliceMachine });
    expect(openExternalActionRequesterAccountContextV1({ ...opening, purpose: { kind: 'machine_rpc', method: 'other', params: {} } })).toBeNull();
    expect(JSON.stringify(received)).not.toContain(credentials.token);
  });

  it.each(['plain', 'e2ee'] as const)('seals credentials for one contributed Machine Action invocation with no sign-in prompt (%s)', async mode => {
    const events: string[] = [];
    const paths: (string | undefined)[] = [];
    const target = await home(mode, events, { originalOwnAction: 'action.invoke', machineRole: 'manage',
      onRequestPath: path => paths.push(path),
      ownExecution: { ok: true, result: { configured: true } } });
    const credentials: StoredCredentials = { token: token(), encryption: mode === 'plain' ? null
      : { type: 'legacy', secret: new Uint8Array(32).fill(23) }, credentialProvenance: 'stored_session' };
    terminal.interactive = true;
    terminal.answer = 'y';
    const output = captureConsoleText();
    try {
      await handleActionsCommand(['invoke', 'action.invoke', '--machine-id', 'alice-machine', '--request-id', 'request-1',
        '--input-json', JSON.stringify({ action: { pluginId: 'happier.machine.services', localId: 'machine-online/setup' },
          input: { v: 1, serverId: homeIdentityId, machineId: 'alice-machine' } }), '--yes'], {
        readCredentialsFn: async () => credentials,
        createExecutorFn: params => createCliActionExecutorFromCredentials({ ...params,
          serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId,
          actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) } }),
      });
      expect(terminal.prompts, JSON.stringify({ events, paths })).toHaveLength(0);
      expect(output.text()).toContain('configured');
    } finally { output.restore(); }
  });

  it.each(['plain', 'e2ee'] as const)('refuses a Can-use contributed invocation before disclosing credentials (%s)', async mode => {
    const events: string[] = [];
    const target = await home(mode, events, { originalOwnAction: 'action.invoke', contributedInvocationDenied: true });
    const credentials: StoredCredentials = { token: token(), encryption: mode === 'plain' ? null
      : { type: 'legacy', secret: new Uint8Array(32).fill(23) }, credentialProvenance: 'stored_session' };
    terminal.interactive = true;
    terminal.answer = 'y';
    const output = captureConsoleText();
    try {
      await handleActionsCommand(['invoke', 'action.invoke', '--machine-id', 'alice-machine', '--request-id', 'request-1',
        '--input-json', JSON.stringify({ action: { pluginId: 'happier.machine.services', localId: 'machine-online/setup' },
          input: { v: 1, serverId: homeIdentityId, machineId: 'alice-machine' } }), '--yes'], {
        readCredentialsFn: async () => credentials,
        createExecutorFn: params => createCliActionExecutorFromCredentials({ ...params,
          serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId,
          actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) } }),
      });
      expect(terminal.prompts, JSON.stringify({ events, output: output.text() })).toHaveLength(0);
      expect(output.text()).toContain('needs Manage on this Machine');
      expect(events).not.toContain('dispatch');
      expect(target.readReceived()).toBeUndefined();
    } finally { output.restore(); }
  });

  it('seals guest credentials for an Action that carries them with no consent step', async () => {
    const events: string[] = [];
    const target = await home('plain', events);
    const executor = createCliActionExecutorFromCredentials({
      credentials: { token: token(), encryption: null, credentialProvenance: 'stored_session' }, externalActionClient: true,
      serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId, machineId: 'alice-machine',
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) },
    });
    await expect(executor.execute('agents.models.list', ownMachineInput,
      { surface: 'cli', actionRequestId: 'request-1' })).resolves.toMatchObject({ errorCode: 'fixture_receipt' });
    expect(events).toContain('dispatch');
    expect(target.readReceived()).toBeDefined();
  });

  it.each([
    { actionId: 'machines.agents.install.status' as const, input: { machineId: 'alice-machine', jobId: 'job' },
      result: PUBLIC_ACTION_OUTPUT_SCHEMAS['machines.agents.install.status'].parse({
        ok: true, steps: [], progress: [], events: [], nextCursor: 0, done: false, outcome: null }) },
    { actionId: 'machines.agents.install.cancel' as const, input: { machineId: 'alice-machine', jobId: 'job' },
      result: PUBLIC_ACTION_OUTPUT_SCHEMAS['machines.agents.install.cancel'].parse({ ok: true }) },
    { actionId: 'machines.work.summary.get' as const, input: { serverId: homeIdentityId, machineId: 'alice-machine' },
      result: { kind: 'current', requesters: [] } },
    { actionId: 'machines.agents.signIn.status' as const, input: { machineId: 'alice-machine', agentId: 'codex' },
      result: { status: 'signedIn', checkedAt: 1, nativeLogin: 'status_only', connectedServices: [], signInScope: 'machineOwner' } },
    { actionId: 'machines.agents.list' as const, input: { machineId: 'alice-machine' }, result: { items: [] } },
    { actionId: 'daemon.filesystem.listRoots' as const, input: {}, result: { ok: true, roots: [{ id: 'home', label: 'Home', path: '/home/alice' }] } },
    { actionId: 'daemon.filesystem.browseDirectory' as const, input: { path: '/home/alice' },
      result: { ok: true, path: '/home/alice', entries: [{ name: 'src', path: '/home/alice/src', type: 'directory' }], truncated: false } },
    { actionId: 'daemon.filesystem.listDirectory' as const, input: { rootPath: '/home/alice', path: 'src' },
      result: { success: true, entries: [{ name: 'notes.md', type: 'file' }] } },
    { actionId: 'daemon.filesystem.getDirectoryTree' as const, input: { rootPath: '/home/alice', path: 'src', maxDepth: 1 },
      result: { success: true, tree: { name: 'src', path: '/home/alice/src', type: 'directory' } } },
    { actionId: 'daemon.filesystem.listFiles' as const, input: { rootPath: '/home/alice', query: 'notes' },
      result: { ok: true, paths: ['src/notes.md'], truncated: false } },
    { actionId: 'daemon.filesystem.readFile' as const, input: { rootPath: '/home/alice', path: 'src/notes.md' },
      result: { success: true, content: 'bm90ZXM=' } },
  ].flatMap(read => (['plain', 'e2ee'] as const).map(mode => ({ ...read, mode }))))('delivers the identity-free $actionId read without requester credentials ($mode)', async ({ actionId, input, result, mode }) => {
    const events: string[] = [];
    const execution = { ok: true as const, result };
    const target = await home(mode, events, { originalOwnAction: actionId, ownExecution: execution, machineRole: 'manage' });
    const credentials: StoredCredentials = { token: token(), encryption: mode === 'plain' ? null
      : { type: 'legacy', secret: new Uint8Array(32).fill(23) }, credentialProvenance: 'stored_session' };
    const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
      serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId, machineId: 'alice-machine',
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) } });
    // The question before a cancellation or a look into folders is independent of credential transport.
    // Enter their existing signed carrier directly; the other reads exercise the public factory.
    const delivered = actionId === 'machines.agents.install.cancel' || actionId.startsWith('daemon.filesystem.')
      ? dispatchOriginalAccountAction({ actionId, input, requestId: 'request-1',
        target: { kind: 'machine', machineId: 'alice-machine' }, credentials,
        serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user' })
      : executor.execute(actionId, input, { surface: 'cli', actionRequestId: 'request-1' });
    await expect(delivered).resolves.toEqual(execution);
    const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    expect(received.executionAuthorization?.binding).toMatchObject({ accountId: 'bob', machineId: 'alice-machine', actionId });
    const opening = { authorization: received.executionAuthorization, machineId: 'alice-machine',
      installationId: 'alice-installation', serverIdentityId: homeIdentityId, installationXWing: installationXWingFixture(target.privateKey) };
    const codec = openManagedControllerActionCodecV1(opening);
    expect(codec).not.toBeNull();
    if (mode === 'e2ee') {
      expect(received.envelope.v).toBe(2);
      if (received.envelope.v !== 2 || !codec) throw new Error('Expected encrypted read and invocation codec');
      expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: received.envelope, material: codec,
        binding: { serverIdentityId: homeIdentityId, accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 7 },
          actionId, requestId: 'request-1', target: { kind: 'machine', machineId: 'alice-machine' } } })?.input).toEqual(input);
      expect(codec.machineKey).not.toEqual(deriveAccountMachineKeyFromRecoverySecret(new Uint8Array(32).fill(23)));
    }
    expect(openExternalActionRequesterAccountContextV1({ ...opening, purpose: { kind: 'external_action' } })).toBeNull();
    expect(JSON.stringify(received)).not.toContain(credentials.token);
  });

  it('originates the same private carrier through the ordinary public CLI factory without a local daemon', async () => {
    const events: string[] = [];
    const target = await home('plain', events);
    const credentials: StoredCredentials = { token: token(), encryption: null, credentialProvenance: 'stored_session' };
    const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
      serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId, machineId: 'alice-machine',
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) } });
    await expect(executor.execute('agents.models.list', ownMachineInput,
      { surface: 'cli', actionRequestId: 'request-1' })).resolves.toMatchObject({ errorCode: 'fixture_receipt' });
    const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    expect(openExternalActionRequesterAccountContextV1({ authorization: received.executionAuthorization,
      purpose: { kind: 'external_action' }, machineId: 'alice-machine', installationId: 'alice-installation',
      serverIdentityId: homeIdentityId, installationXWing: installationXWingFixture(target.privateKey) })).toEqual({ token: tokenOnAliceMachine });
  });

  it.each([
    ['plain', 'terminal'],
    ['plain', 'account'],
    ['e2ee', 'terminal'],
    ['e2ee', 'account'],
  ] as const)('dispatches %s automation as a %s sign-in through keyless foreign custody', async (mode, authenticationKind) => {
    const events: string[] = [];
    const { default: nacl } = await import('tweetnacl');
    const { computeAccountEncryptionMigrateKeyFingerprintV1 } = await import('@happier-dev/protocol/account/encryptionKeyFingerprintV1');
    const secret = new Uint8Array(32).fill(23);
    const predecessorKey = deriveAccountMachineKeyFromRecoverySecret(secret);
    const target = await home(mode, events, { authenticationKind, ...(mode === 'e2ee' ? {
      switchedRequesterFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(nacl.box.keyPair.fromSecretKey(predecessorKey).publicKey),
      requesterAccountScopedWriteV2At: null,
      requesterSettingsCiphertext: sealAccountScopedBlobCiphertext({
        kind: 'account_settings', writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        material: { type: 'legacy', secret }, payload: {}, randomBytes: nacl.randomBytes,
      }),
    } : {}) });
    const credentials: StoredCredentials = { token: token(authenticationKind), credentialProvenance: 'stored_session',
      encryption: mode === 'plain' ? null : { type: 'legacy', secret } };
    const result = await dispatchOriginalAccountAction({ actionId: 'agents.models.list',
      input: ownMachineInput, requestId: 'request-1',
      target: { kind: 'machine', machineId: 'alice-machine' }, credentials,
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'account_automation' });
    expect(result).toMatchObject({ errorCode: 'fixture_receipt' });
    const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    expect(received.executionAuthorization?.binding).toMatchObject({ accountId: 'bob',
      authentication: { kind: authenticationKind, tokenEpoch: 7 } });
    expect(openExternalActionRequesterAccountContextV1({ authorization: received.executionAuthorization,
      purpose: { kind: 'external_action' }, machineId: 'alice-machine', installationId: 'alice-installation',
      serverIdentityId: homeIdentityId, installationXWing: installationXWingFixture(target.privateKey) })).toEqual(
      mode === 'e2ee' ? { token: tokenOnAliceMachine, accountXWingPublicKey: expect.any(String) } : { token: tokenOnAliceMachine });
  });

  it.each([
    { enrolled: false, reason: 'account_upgrade_required', says: /^Finish upgrading/ },
    { enrolled: true, reason: undefined, says: /Start on one of your own Machines\.$/ },
  ])('refuses a background Run on another person’s Machine with the applicable cause (enrolled=$enrolled)', async ({ enrolled, reason, says }) => {
    const events: string[] = [];
    const actionId = 'execution.run.start' as const;
    const secret = new Uint8Array(32).fill(23);
    const target = await home('e2ee', events, { originalOwnAction: actionId, requesterAccountScopedWriteV2At: enrolled ? 1 : null,
      switchedRequesterFingerprint: createLegacyAccountEncryptionCurrentnessFixture({ secret }).contentKeyFingerprint,
    });
    const result = await dispatchOriginalAccountAction({
      actionId, requestId: 'request-1', credentials: { token: token(), credentialProvenance: 'stored_session',
        encryption: { type: 'legacy', secret } },
      input: { sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        cwd: '/tmp', instructions: 'Read only', permissionMode: 'read_only', retentionPolicy: 'resumable',
        runClass: 'long_lived', ioMode: 'request_response' },
      target: { kind: 'machine', machineId: 'alice-machine' },
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'account_automation',
    });
    expect(result).toMatchObject({ ok: false, errorCode: 'pq_account_foreign_machine', effectAttempted: false });
    expect(result && !result.ok && result.failureCause?.nativeErrorReason).toBe(reason);
    expect(result && !result.ok && result.error).toMatch(says);
    expect(target.readReceived()).toBeUndefined();
  });

  it('says that a refused Workflow can also be started from the app', async () => {
    const actionId = WORKFLOW_RUN_START_ACTION_ID_V1;
    const secret = new Uint8Array(32).fill(23);
    const target = await home('e2ee', [], { originalOwnAction: actionId, requesterAccountScopedWriteV2At: 1,
      switchedRequesterFingerprint: createLegacyAccountEncryptionCurrentnessFixture({ secret }).contentKeyFingerprint,
    });
    const result = await dispatchOriginalAccountAction({
      actionId, requestId: '3dd1f1f0-6d5a-4f0c-9d62-0f3f7a1c2b3e', credentials: { token: token(), credentialProvenance: 'stored_session',
        encryption: { type: 'legacy', secret } },
      input: { runId: '3dd1f1f0-6d5a-4f0c-9d62-0f3f7a1c2b3e', source: { kind: 'inline', definition: { version: 1, inputs: [], defaults: {},
        blocks: [{ kind: 'step', id: 'read', document: { text: 'Read the project', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] } } },
      target: { kind: 'machine', machineId: 'alice-machine' },
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'account_automation',
    });
    expect(result).toMatchObject({ ok: false, errorCode: 'pq_account_foreign_machine', effectAttempted: false,
      error: expect.stringMatching(/Start on one of your own Machines\. Or start this Workflow there from the Happier app\.$/) });
    expect(target.readReceived()).toBeUndefined();
  });

  it.each(['named', 'saved', 'withdrawn'] as const)('uses the active shared Pool model for a plain Run (%s)', async choice => {
    const { sealConnectedAccountCatalogContentV1 } = await import('@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1');
    const events: string[] = [];
    const actionId = 'execution.run.start' as const;
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const pool = { service, groupId: 'pool' };
    const paths: string[] = [];
    const execution = { ok: true, result: { runId: 'plain-run', callId: 'call', sidechainId: 'sidechain' } } as const;
    const target = await home('plain', events, {
      custodianAccountId: 'alice', ownExecution: execution,
      teamPoolDiscovery: value => readSharedPoolDiscoveryFixture(value, service, choice === 'withdrawn'),
      originalOwnAction: actionId, machineAccessClass: 'full',
      onRequestPath: path => { if (path) paths.push(path); },
      restrictedProfile: {
        installationXWingPublicKey: encodeBase64(installationXWingPublicKeyFixture(installationKeyPairFixture(new Uint8Array(32).fill(19)).publicKey)),
        observeGrants: async () => { throw new Error('Unexpected sign-in grants'); },
        read: url => url.pathname === '/v1/account/entity-rows/connected-accounts/purposes' ? { status: 'present', revision: 1,
          content: sealConnectedAccountCatalogContentV1({ mode: 'plain', material: null,
            writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
            record: { key: 'purposes', value: { v: 1, bindings: [{
              target: { kind: 'group', ...pool },
              purpose: { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'primary' },
            }] } } }),
        } : url.pathname === '/v4/connect/qualified/group' ? { group: {
          v: 1, ref: pool, incarnation: 'pool-incarnation', displayName: 'Main', policy: { v: 2 },
          activeConnectedAccountId: null, activeTeamCredentialMemberKey: 'borrowed', generation: 1, runtimeStateRevision: 1,
          state: { v: 1 }, createdAt: 1, updatedAt: 1,
          members: [
            { v: 1, connectedAccountId: 'personal-member', state: { v: 1 }, priority: 1, enabled: true, createdAt: 1, updatedAt: 1 },
            { v: 1, memberKey: 'borrowed', teamCredential: { teamId: sharedPoolModel.teamId, resourceId: sharedPoolModel.resourceId },
              state: { v: 1 }, priority: 2, enabled: true, createdAt: 1, updatedAt: 1 },
          ],
        } } : undefined,
      },
    });
    const credentials: StoredCredentials = { token: token(), credentialProvenance: 'stored_session', encryption: null };
    const result = await dispatchOriginalAccountAction({ actionId, requestId: 'request-1', credentials,
      target: { kind: 'machine', machineId: 'alice-machine' }, serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId,
      authority: 'present_user', input: { sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        cwd: '/tmp', instructions: 'Read only', permissionMode: 'read_only', retentionPolicy: 'resumable',
        runClass: 'long_lived', ioMode: 'request_response',
        ...(choice === 'named' ? { connectedServices: { v: 2, bindingsByServiceId: {
          'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: pool.groupId },
        } } } : {}) },
    });
    if (choice === 'withdrawn') {
      expect(result).toMatchObject({ ok: false, errorCode: 'team_credential_access_removed',
        details: { poolName: 'Main' }, effectAttempted: false });
      expect(events).toEqual([]);
      expect(target.readReceived()).toBeUndefined();
    } else {
      expect(result).toEqual(execution);
      expect(events).toEqual(['home-authorized', 'dispatch']);
      const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
      expect(executionAuthorization?.binding).toMatchObject({ accountId: 'bob', custodianAccountId: 'alice' });
      expect(envelope).toMatchObject({ v: 1, input: { teamCredentialModel: sharedPoolModel, connectedServicesDefaultServiceIds: [] } });
      if (envelope.v !== 1) throw new Error('Expected a plain start');
      const choices = readRunConnectedServiceSelectionV1(envelope.input);
      expect(choices.ok && Object.values(choices.bindings?.bindingsByServiceId ?? {}).every(binding => binding.source === 'native'))
        .toBe(true);
    }
    expect(paths.filter(path => path === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1)).toHaveLength(1);
    expect(paths.some(path => path.startsWith('/v4/connect/qualified/credential?'))).toBe(false);
  });

  it.each(['action', 'detached run'] as const)('starts a plain Account’s named Preset Run without an encrypted start receipt (%s)', async entry => {
    const events: string[] = [];
    const actionId = 'execution.run.start' as const;
    const execution = { ok: true, result: { runId: 'plain-run', callId: 'plain-call', sidechainId: 'plain-sidechain' } } as const;
    const target = await home('plain', events, { originalOwnAction: actionId, sessionsWithoutSignIn: true, ownExecution: execution });
    const credentials: StoredCredentials = { token: token(), credentialProvenance: 'stored_session', encryption: null };
    const machineId = 'alice-machine';
    const request = { intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      cwd: '/tmp', instructions: 'Read only', permissionMode: 'read_only', retentionPolicy: 'resumable',
      runClass: 'long_lived', ioMode: 'request_response', launchProfileId: 'plain-run-preset' } as const;
    if (entry === 'action') {
      await expect(dispatchOriginalAccountAction({
        actionId, requestId: 'request-1', credentials, input: { ...request, sessionId: null },
        target: { kind: 'machine', machineId }, serverHttpBaseUrl: target.url,
        serverIdentityId: homeIdentityId, authority: 'present_user',
      })).resolves.toEqual(execution);
    } else {
      const deps = createCliActionDeps({ token: credentials.token, credentials, serverId: 'home',
        serverIdentityId: homeIdentityId, serverHttpBaseUrl: target.url, sessionId: '', mode: 'plain', ctx: null });
      const context = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
        actionRequestId: 'request-1', serverId: 'home', serverIdentityId: homeIdentityId } as const;
      await expect(deps.executionRunStart(null, request, {
        ...context, targetMachineId: machineId, runtimeAccountContext: context,
      })).resolves.toEqual(execution.result);
    }
    expect(events).toEqual(['home-authorized', 'dispatch']);
    const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    expect(envelope.input).toMatchObject({ launchProfileId: request.launchProfileId });
    const opened = openExternalActionRequesterAccountContextV1({ authorization: executionAuthorization,
      purpose: { kind: 'external_action' }, includeInvocation: true, machineId: 'alice-machine', installationId: 'alice-installation',
      serverIdentityId: homeIdentityId, installationXWing: installationXWingFixture(target.privateKey) });
    expect(opened?.credentials.token).toBe(tokenOnAliceMachine);
    expect(opened?.runSignIns?.startEnvironments).toBeUndefined();
  });

  it.each(['named lent model', 'named lent model that was withdrawn', 'saved default shared Pool', 'saved default withdrawn Pool', 'saved default personal Pool',
    'named shared Pool on a Restricted Machine', 'named shared Pool on my Restricted Machine',
    'saved default shared Pool on my Restricted Machine', 'saved default personal Pool on my Restricted Machine',
    'named account', 'saved default', 'saved default inside a Session', 'named account inside a Session', 'named Pool', 'empty Pool',
    'CLI Preset', 'CLI Preset with a removed Agent', 'named Preset', 'named Preset inside a Session',
    'named Preset start before the Account write switch', 'named Preset resume before the Account write switch', 'named Preset on a Restricted Machine',
    'Workflow Preset on a Restricted Machine', 'Workflow Preset on a Full Machine', 'Workflow Preset on my Restricted Machine',
    'Workflow Preset on a Restricted Machine with a picked API key', 'Workflow Preset on a Restricted Machine with a plain Account', 'Workflow own rule on a Restricted Machine with a plain Account',
    'Workflow own Agent on a Restricted Machine', 'Workflow own Agent that was deleted',
    'Workflow own Agent on a Restricted Machine with a plain Account', 'Workflow own Agent with a conflicting Preset',
    'Workflow own Agent with somebody else’s key', 'Workflow own Agent with a key that computer’s owner shared',
    'Workflow disabled rule on a Restricted Machine with a plain Account',
    'Workflow unreadable notify rule on a Restricted Machine with a plain Account',
    'missing Provider', 'named Provider', 'named Provider inside a Session', 'named account and Pool with a Provider', 'unlendable account with a Provider', 'empty Pool with a Provider',
    'own Agent', 'own Agent with a key that computer’s owner shared', 'own Agent with somebody else’s key', 'own Agent that is gone', 'own Agent inside a Session', 'own Agent and named account inside a Session'] as const)(
    'carries the requester start content used by a Run (%s)', async variant => {
    const { sealConnectedAccountCatalogContentV1 } = await import('@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1');
    const { randomBytes } = await import('node:crypto');
    const { sealQualifiedConnectedAccountContentEnvelope } = await import('@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope');
    const { createProjectAccountRowCipherV1 } = await import('@happier-dev/protocol/projects/projectAccountRowCipherV1');
    const events: string[] = [];
    const conflictingWorkflowAgent = variant === 'Workflow own Agent with a conflicting Preset';
    const workflowPreset = variant.startsWith('Workflow Preset') || conflictingWorkflowAgent;
    const disabledRule = variant === 'Workflow disabled rule on a Restricted Machine with a plain Account';
    const unreadableNotify = variant === 'Workflow unreadable notify rule on a Restricted Machine with a plain Account';
    const plainRuleOnlyWorkflow = disabledRule || unreadableNotify || variant === 'Workflow own rule on a Restricted Machine with a plain Account';
    const workflowAgent = variant.startsWith('Workflow own Agent');
    const deletedWorkflowAgent = variant === 'Workflow own Agent that was deleted';
    const workflowStart = workflowPreset || plainRuleOnlyWorkflow || workflowAgent;
    const plainWorkflow = plainRuleOnlyWorkflow || workflowPreset && variant.endsWith('with a plain Account')
      || workflowAgent && variant.endsWith('with a plain Account');
    const fullWorkflow = variant === 'Workflow Preset on a Full Machine';
    const workflowRunId = '3dd1f1f0-6d5a-4f0c-9d62-0f3f7a1c2b3d';
    const beforeAccountWriteSwitch = variant.endsWith('before the Account write switch');
    const resumesPreset = variant === 'named Preset resume before the Account write switch';
    const actionId = workflowStart ? WORKFLOW_RUN_START_ACTION_ID_V1 : resumesPreset ? 'execution.run.send' : 'execution.run.start';
    const previousRunId = 'c1327828-c7ad-4ca0-9617-b48e7077730e';
    const secret = new Uint8Array(32).fill(23);
    const contentRoot = deriveAccountContentRootV2(secret);
    const sealing = { material: beforeAccountWriteSwitch ? { type: 'legacy' as const, secret } : { type: 'contentRoot' as const, contentRoot },
      randomBytes, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: beforeAccountWriteSwitch ? null : 1 }) };
    const { emptyPromptLibraryRecordV1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryCatalogV1');
    const { PROMPT_LIBRARY_ROWS_ROUTE_V1: promptRowsPath, PromptLibraryCatalogKeyV1Schema, sealPromptLibraryContentV1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryRowsV1');
    const { MCP_SERVER_CATALOG_ROWS_ROUTE_V1: toolRowsPath, sealMcpServerCatalogContentV1 } = await import('@happier-dev/protocol/mcp/servers/serverRowsV1');
    const omitted = variant === 'named account';
    const reach = { target: { t: 'allMachines' as const }, enabled: true, createdAt: 1, updatedAt: 1 };
    const promptRows = { status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1,
        content: sealPromptLibraryContentV1({ mode: 'e2ee', ...sealing, record: omitted && key === 'skill-rules'
            ? { key, value: { v: 1, rules: [{ ...reach, id: 'guest-skill-rule', skillId: 'private-guest-skill' }] } }
            : omitted && key === 'coding' ? { key, value: { v: 1, scope: { kind: 'coding' }, entries: [{ id: 'guest-prompt', ref: { kind: 'doc', artifactId: 'private-guest-prompt' }, enabled: true, placement: 'system_append' }] } }
            : emptyPromptLibraryRecordV1(key) }) })) };
    const tool = { id: 'private-guest-tool', name: 'guest-tool', transport: 'stdio' as const,
        stdio: { command: 'private-guest-command', args: [] }, env: {}, createdAt: 1, updatedAt: 1 };
    const toolRow = { status: 'present', revision: 1, content: sealMcpServerCatalogContentV1({ mode: 'e2ee', ...sealing,
        catalog: { v: 1, servers: omitted ? [tool] : [], bindings: omitted ? [{ ...reach, id: 'guest-tool-rule', serverId: tool.id }] : [] } }) };
    const projectCipher = createProjectAccountRowCipherV1({ mode: 'e2ee', ...sealing });
    const [here, elsewhere] = ['alice-machine', 'bob-machine'].map(machineId => ({ id: `project-on-${machineId}`, serverId: homeIdentityId, machineId, rootPath: '/tmp', createdAtMs: 1 }));
    const consent = { project: { serverId: homeIdentityId, projectId: here!.id }, reviewedEffectDigest: 'steps-they-agreed-to', approvedAtMs: 1 };
    const ownRestricted = variant.endsWith('my Restricted Machine');
    const receiver = await createSignedFixtureInstallation(ownRestricted ? 'bob' : 'alice');
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const account = { service, accountId: 'current' };
    const expiresAtMs = String(Date.now() + 86_400_000);
    const credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
    const selection = { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'current' } } };
    const pool = { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'pool' } } };
    const poolService = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
    const poolAccount = { service: poolService, accountId: 'pool-member' };
    const pickedWorkflowKey = variant === 'Workflow Preset on a Restricted Machine with a picked API key';
    const workflowServices = { v: 2 as const, bindingsByServiceId: { 'happier.agent.claude/anthropic': {
      source: 'connected' as const, selection: 'profile' as const, profileId: poolAccount.accountId,
    } } };
    const namedWithPool = { v: 2, bindingsByServiceId: { ...selection.bindingsByServiceId,
      'happier.agent.claude/anthropic': { source: 'connected', selection: 'group', groupId: 'pool' },
    } };
    const both = variant === 'named account and Pool with a Provider';
    const unlendable = variant === 'unlendable account with a Provider';
    const emptyWithProvider = variant === 'empty Pool with a Provider';
    const emptyPool = variant === 'empty Pool' || emptyWithProvider;
    const attached = variant.endsWith('inside a Session');
    const onDefault = variant.startsWith('saved default');
    const namedPool = variant === 'named Pool' || variant.startsWith('named shared Pool');
    const defaultPool = onDefault && variant.includes(' Pool');
    const withdrawnPool = variant === 'saved default withdrawn Pool';
    const poolName = withdrawnPool ? 'Night Shift' : 'Pool';
    const sharedPool = variant.includes('shared Pool') || withdrawnPool;
    const lentModel = variant.startsWith('named lent model') ? { ...sharedPoolModel, deliveryMode: 'direct' as const } : undefined;
    const lent = lentModel && await lentRunModelFixture(secret, lentModel, variant === 'named lent model that was withdrawn');
    const namesAccount = variant.includes('named account');
    const cliPreset = variant.startsWith('CLI Preset');
    const removedPresetAgent = variant === 'CLI Preset with a removed Agent';
    const namesPreset = cliPreset || variant.startsWith('named Preset');
    const scoped = variant === 'named Preset on a Restricted Machine' || workflowStart && !fullWorkflow || sharedPool || ownRestricted;
    const namesProvider = variant.endsWith(' Provider') || variant === 'named Provider inside a Session';
    const hasProvider = namesProvider && variant !== 'missing Provider';
    const providerId = 'pc_guest';
    const providerKey = formatSharedSavedSecretRefV1('guest-provider-key');
    const providerValue = 'fixture-provider-value';
    const modelSelection = { agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'fixture-model', providerConnectionId: providerId };
    const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
      connections: [providerId, 'pc_unrelated'].map(id => ({
        v: 1, id, source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' }, role: 'named',
        displayName: id, displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1,
      })),
      machineGrants: [{ v: 1, connectionId: providerId, machineId: 'alice-machine', connectionSecurityFingerprint: 'fixture',
        endpointSetFingerprint: 'fixture', confirmedAt: 1 }],
      secretBindingsByConnectionId: { [providerId]: { account: { apiKey: providerKey } } },
    });
    const presetKey = formatSharedSavedSecretRefV1('guest-preset-key');
    const presetId = 'guest-run-preset';
    const presetSelector = { profileId: presetId, secretReferenceOverlay: { v: 1 as const, bindings: { RUN_TOKEN: { ref: presetKey, revision: 1 } } } };
    const previousRunReceipt = resumesPreset
      ? (await import('@happier-dev/protocol/execution/runs/runStartChoicesReceiptV1')).sealRunStartChoicesReceiptV1(contentRoot,
        { serverIdentityId: homeIdentityId, accountId: 'bob', installationId: 'alice-installation', runId: previousRunId },
        [{ selector: presetSelector, sources: { RUN_TOKEN: presetKey } }], randomBytes)
      : undefined;
    const presetVariable = conflictingWorkflowAgent ? 'API_KEY' : 'RUN_TOKEN';
    const launchProfile = ProfileRecordV1Schema.parse({ v: 1, id: presetId, enabled: true, promptStack: [],
      secretBindings: cliPreset || workflowPreset ? { [presetVariable]: presetKey } : {},
      definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: presetId, name: 'Guest Run preset', createdAt: 1, updatedAt: 2,
        ...(cliPreset || workflowPreset ? { envVarRequirements: [{ name: presetVariable, kind: 'secret', required: true }] } : {}),
        ...(removedPresetAgent ? { connectedAccounts: [{
          purpose: { consumer: { pluginId: 'example.removed-agent', localId: 'removed' }, purpose: 'auth' },
          choice: { account: 'own' },
        }] } : {}),
        extraEnvironmentVariables: [{ name: 'RUN_FIXTURE', value: 'guest-run-value' }] } } });
    const presetContentMode = plainWorkflow ? { mode: 'plain' as const, material: null } : { mode: 'e2ee' as const, ...sealing };
    const transfer = { status: 'present', revision: 1, content: sealProfileTransferContentV1({ ...presetContentMode,
      record: { v: 1, phase: 'active', sourceSettingsVersion: 0, migratedLogicalRevision: 0, inventory: [{ kind: 'account_row', id: presetId, revision: 4 }] } }) };
    const requestedPaths: Array<string | undefined> = [];
    // Two Agents of this person; the Run names one.
    const sharedKey = formatSharedSavedSecretRefV1('shared-key');
    const lender = variant.endsWith('owner shared') ? 'alice' : variant.endsWith('else’s key') ? 'olivia' : undefined;
    const ownAgents = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: ['mine', 'other'].map(id => ({ id, name: id, title: id,
      launch: { kind: 'command', command: `/guest/${id}` }, env: { MODE: { t: 'literal', v: 'quiet' },
        API_KEY: (lender || conflictingWorkflowAgent) && id === 'mine' ? { t: 'savedSecret', secretId: sharedKey } : { t: 'literal', v: `${id}-key` } }, createdAt: 1, updatedAt: 1 })) });
    const input = workflowStart
      ? {
          runId: workflowRunId,
          executionTarget: { kind: 'session' as const },
          source: {
            kind: 'inline' as const,
            definition: {
              version: 1 as const,
              defaults: {},
              blocks: [{
                kind: 'action' as const,
                id: 'start',
                actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
                input: {
                  executionTarget: { kind: 'literal' as const, value: { serverId: homeIdentityId, machineId: 'alice-machine' } },
                  directory: { kind: 'literal' as const, value: { kind: 'path' as const, path: '/tmp' } },
                  ...(workflowPreset ? { profileId: { kind: 'literal' as const, value: presetId } } : {}),
                  ...(workflowAgent ? { agentTarget: { kind: 'literal' as const, value: {
                    kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' },
                    definitionId: deletedWorkflowAgent ? 'gone' : 'mine',
                  } } } : {}),
                  teamCredentialBindings: { kind: 'literal' as const, value: [] },
                },
              }, ...(pickedWorkflowKey ? [{
                kind: 'step' as const, id: 'check', document: { text: 'Read the project', references: [], attachments: [] },
                input: [], result: { kind: 'text' as const }, execution: {
                  conversation: { kind: 'fresh' as const },
                  agentTarget: { kind: 'agent' as const, identity: { pluginId: poolService.pluginId, localId: 'claude' } },
                  connectedServices: workflowServices,
                },
              }] : [])],
            },
          },
        }
      : resumesPreset ? { sessionId: null, runId: previousRunId, message: 'Continue the work.', resume: true }
      : { ...(attached ? { sessionId: 'shared-session', ...(onDefault ? { childSelection: 'agentDefault' } : {}) } : { sessionId: null, cwd: '/tmp' }),
      intent: 'agent', backendTarget: variant.startsWith('own Agent')
        ? { kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: variant === 'own Agent that is gone' ? 'gone' : 'mine' }
        : removedPresetAgent ? { kind: 'agent', identity: { pluginId: 'example.removed-agent', localId: 'removed' } }
          : { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Read only', permissionMode: 'read_only', retentionPolicy: 'resumable',
      runClass: 'long_lived', ioMode: 'request_response',
      ...(cliPreset ? { presetId, modelSelection: null } : namesPreset ? { launchProfileId: presetId, secretReferenceOverlay: presetSelector.secretReferenceOverlay } : {}),
      ...(namesProvider ? { modelSelection } : {}),
      ...(lentModel ? { teamCredentialModel: lentModel, modelId: lentModel.modelId, connectedServicesDefaultServiceIds: [] }
        : both ? { connectedServices: namedWithPool } : unlendable ? { connectedServices: selection }
        : onDefault || namesPreset || namesProvider && !emptyWithProvider || variant.startsWith('own Agent') && !namesAccount ? {}
          : { connectedServices: namesAccount ? selection : pool }) };
    const workflowConfirmation = workflowStart
      ? (await import('@happier-dev/protocol/workflows/actionsV1')).projectWorkflowRequesterConfirmationInputV1(
        { actionId: WORKFLOW_RUN_START_ACTION_ID_V1, target: { kind: 'machine', machineId: 'alice-machine' }, requestId: 'request-1' }, input)
      : undefined;
    const ownActionRule = workflowStart ? (() => {
      const binding = { v: 1 as const, automationId: 'own-start-rule', triggerId: 'before-session', triggerRevision: 1, triggerKind: 'action' as const };
      const definition = { kind: 'action' as const, phase: 'before' as const, actionIds: [SESSION_SPAWN_NEW_ACTION_ID_V1],
        ...(fullWorkflow || unreadableNotify ? { mode: 'notify' as const } : { mode: 'wait' as const, onFailure: 'refuse' as const }) };
      const failurePolicy = definition.mode === 'wait' ? { onFailure: definition.onFailure } : {};
      return { automationId: binding.automationId, triggerId: binding.triggerId, triggerRevision: binding.triggerRevision,
        workflowId: 'own-start-workflow', workflowRevision: 1, ownerAccountId: 'bob', actionIds: definition.actionIds,
        phase: definition.phase, mode: definition.mode, ...failurePolicy,
        ownDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1(plainWorkflow
          ? { mode: 'plain', binding: unreadableNotify ? { ...binding, triggerRevision: 2 } : binding, definition }
          : { mode: 'e2ee', ...sealing, binding, definition }) };
    })() : undefined;
    const credentials: StoredCredentials = { token: token(), credentialProvenance: 'stored_session',
      encryption: plainWorkflow ? null : { type: 'legacy', secret } };
    const sealCurrentness = (workflowPreset || workflowAgent) && !plainWorkflow
      ? await createAccountSealCurrentnessFixture(credentials, homeIdentityId) : undefined;
    const target = await home(plainWorkflow ? 'plain' : 'e2ee', events, { originalOwnAction: actionId,
      switchedRequesterInput: sharedPool && 'intent' in input
        ? expect.objectContaining({ intent: input.intent, instructions: input.instructions }) : input,
      ...(beforeAccountWriteSwitch ? { requesterAccountScopedWriteV2At: null, accountEnrolled: true } : {}),
      ...(ownRestricted ? { custodianAccountId: 'bob' as const } : {}),
      ...(lent ? { lentRunModel: lent.answer } : {}),
      ...(sharedPool ? { teamPoolDiscovery: (value: unknown) => readSharedPoolDiscoveryFixture(value, service, withdrawnPool) } : {}),
      ...(scoped ? { machineAccessClass: 'restricted' as const, publishedMachineContent: true, sessionsWithoutSignIn: true,
        scopedInstallation: { installation: { ...receiver.installation, accessClass: 'restricted' as const }, opener: receiver.opener },
        ...(workflowStart ? { workflowInstallation: { ...receiver.installation, accessClass: 'restricted' as const } } : {}) }
        : { backgroundRunInstallation: { ...receiver.installation, accessClass: 'full' as const },
          ...(fullWorkflow ? { workflowInstallation: { ...receiver.installation, accessClass: 'full' as const } } : {}) }),
      ...(ownActionRule ? { ownActionRule, ownActionRuleDetail: {
        id: ownActionRule.automationId, name: 'Confirm the guest Session start', description: null, enabled: true,
        targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
        assignments: [], templateCiphertext: 'fixture',
        triggers: [{ id: ownActionRule.triggerId, revision: ownActionRule.triggerRevision, enabled: !disabledRule,
          createdAt: 1, updatedAt: 1, kind: 'action', actionIds: ownActionRule.actionIds, phase: ownActionRule.phase,
          mode: ownActionRule.mode, ...(ownActionRule.onFailure ? { onFailure: ownActionRule.onFailure } : {}),
          triggerDefinitionEnvelope: JSON.stringify(ownActionRule.ownDefinitionEnvelope) }],
      } } : {}),
      ...(lender ? { requesterSavedSecrets: { resources: [{ resourceId: 'shared-key', encryptionMode: 'plain', recipientEnvelope: null,
        entry: { ref: sharedKey, source: 'shared_resource', relationship: 'recipient', ownerAccountId: lender, name: 'Shared', kind: 'token', revision: 1, materialStatus: 'ready',
          capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
        storedContent: { t: 'plain', v: { v: 1, name: 'Shared', kind: 'token', value: 'mine-key' } } }] } } : {}),
      ...(namesProvider ? { requesterProviderCatalog: sealProviderConnectionsContentV1({ mode: 'e2ee', ...sealing,
        catalog: hasProvider ? catalog : DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 }) } : {}),
      ...(hasProvider ? { requesterSavedSecrets: { resources: [{ resourceId: 'guest-provider-key', encryptionMode: 'plain', recipientEnvelope: null,
        entry: { ref: providerKey, source: 'shared_resource', relationship: 'owner', ownerAccountId: 'bob', name: 'Provider key',
          kind: 'apiKey', revision: 1, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
        storedContent: { t: 'plain', v: { v: 1, name: 'Provider key', kind: 'apiKey', value: providerValue } } }] } } : {}),
      ...(namesPreset || workflowPreset ? { requesterSavedSecrets: { resources: [{ resourceId: 'guest-preset-key', encryptionMode: 'plain', recipientEnvelope: null,
        entry: { ref: presetKey, source: 'shared_resource', relationship: 'owner', ownerAccountId: 'bob', name: 'Fixture key',
          kind: 'apiKey', revision: 1, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
        storedContent: { t: 'plain', v: { v: 1, name: 'Fixture key', kind: 'apiKey', value: 'fixture-preset-value' } } }] } } : {}),
      ...(attached ? { publishedMachineContent: true, sessionsWithoutSignIn: true } : {}),
      ...(plainWorkflow ? { requesterPlainMemorySettings: { memoryUseInNewBots: false, memoryUseInNewSessions: false } }
        : { switchedRequesterFingerprint: createLegacyAccountEncryptionCurrentnessFixture({ secret }).contentKeyFingerprint,
          requesterSettingsCiphertext: sealAccountScopedBlobCiphertext({ kind: 'account_settings', ...sealing, payload: {} }) }),
      sealCurrentness,
      onRequestPath: path => requestedPaths.push(path),
      restrictedProfile: { installationXWingPublicKey: receiver.installation.installationXWingPublicKey, observeGrants: async () => {},
        read: url => {
          const ref = JSON.parse(url.searchParams.get('ref') ?? 'null');
          const poolCredential = ref?.accountId === poolAccount.accountId;
          return url.pathname === '/v4/connect/qualified/credential' ? { ref,
            authenticationModeId: unlendable ? 'fixture-unlendable' : poolCredential ? 'api-key' : 'oauth',
            revisionSemantics: 'revisioned', credentialRevision, configurationRevision: null, metadata: { kind: poolCredential ? 'token' : 'oauth', scopes: [] },
            content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'e2ee', ...sealing,
              payload: { v: 1, values: poolCredential ? { token: 'pool-api-key' } : { accessToken: 'current-access', refreshToken: 'current-refresh', expiresAtMs } } }) }
          : url.pathname === `${AUTHORING_MEMORY_ROUTE_V1}/lastUsedProfile` ? { status: 'absent' }
          : url.pathname === promptRowsPath ? promptRows
          : url.pathname === toolRowsPath ? toolRow
          : url.pathname === '/v1/artifacts' ? artifactListResponse(url.toString(), [])
          : url.pathname === PROFILE_TRANSFER_ROUTE_V1 ? transfer
          : url.pathname === PROFILE_ROWS_ROUTE_V1 ? { status: 'listed', rows: [{ id: presetId, revision: 4,
            content: sealProfileRecordContentV1({ ...presetContentMode, record: launchProfile }) }],
            nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 5, transferControl: transfer }
          : url.pathname === `${PROFILE_ROWS_ROUTE_V1}/reference-guard` ? { status: 'ready', revision: 5 }
          : url.pathname === ACP_CATALOG_ROWS_ROUTE_V1 ? { status: 'present', revision: 1, content: sealAcpCatalogContentV1({ ...presetContentMode, record: ownAgents }) }
          : url.pathname === '/v1/account/entity-rows/connected-accounts/purposes' ? { status: 'present', revision: 1,
            content: sealConnectedAccountCatalogContentV1({ mode: 'e2ee', ...sealing, record: { key: 'purposes', value: { v: 1, bindings: [{
              purpose: { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'primary' },
              target: defaultPool ? { kind: 'group', service, groupId: 'pool' } : { kind: 'account', account } }] } } }) }
          : url.pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list` ? { status: 'listed', coverage: 'complete', rows: [here!, elsewhere!].map(value => {
            const key = { kind: 'workspace-ref' as const, serverId: homeIdentityId, id: value.id };
            return { key, revision: 0, content: projectCipher.seal({ key, value }) };
          }) }
          : url.pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read` ? { status: 'absent' }
          : url.pathname === `${PROJECT_TRUST_ROUTE_V1}/list` ? { rows: [{ project: consent.project, revision: 1, content: { t: 'encrypted',
            c: sealAccountScopedBlobCiphertext({ kind: PROJECT_TRUST_ACCOUNT_SCOPED_BLOB_KIND_V1, ...sealing, payload: consent }) } }] }
          : url.pathname === '/v4/connect/qualified/group' && (namedPool || defaultPool || emptyPool || both) ? { group: {
            v: 1, ref: { service: both ? poolService : service, groupId: 'pool' }, incarnation: 'pool-incarnation',
            displayName: poolName, policy: { v: 2 }, activeConnectedAccountId: sharedPool || emptyPool ? null : both ? poolAccount.accountId : account.accountId,
            ...(sharedPool ? { activeTeamCredentialMemberKey: 'borrowed' } : {}),
            generation: 1, runtimeStateRevision: 1, state: { v: 1 }, createdAt: 1, updatedAt: 1,
            members: defaultPool || sharedPool ? [
              { v: 1, connectedAccountId: account.accountId, state: { v: 1 }, priority: 1, enabled: true, createdAt: 1, updatedAt: 1 },
              { v: 1, memberKey: 'borrowed', teamCredential: { teamId: sharedPoolModel.teamId, resourceId: sharedPoolModel.resourceId },
                state: { v: 1 }, priority: 2, enabled: true, createdAt: 1, updatedAt: 1 },
            ] : [],
          } }
          : undefined;
        } } });
    const externalActionTarget = { kind: 'machine', machineId: 'alice-machine' } as const;
    if (removedPresetAgent) {
      // The target Machine returns no Agent contribution. Preset preparation and refusal run in the real CLI.
      const projection = vi.spyOn(machineRpc, 'callMachineRpc').mockImplementationOnce(async ({ method }) => {
        expect(method).toBe(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
        return null;
      });
      onTestFinished(() => { projection.mockRestore(); });
    }
    const invokesCli = cliPreset || ownRestricted || sharedPool && !withdrawnPool || workflowStart;
    const dispatch = async () => {
      const serverId = configuration.activeServerId;
      return invokesCli ? await createCliActionExecutorFromCredentials({
        credentials, readCredentials: async () => credentials, serverId, serverIdentityId: homeIdentityId, serverApiUrl: target.url,
      }).execute(actionId, input, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId, serverIdentityId: homeIdentityId, actionRequestId: 'request-1',
        ...(workflowConfirmation ? { presentUserConfirmation: { actionId: WORKFLOW_RUN_START_ACTION_ID_V1, requestId: 'request-1', accountId: 'bob', serverId: homeIdentityId,
          target: { kind: 'machine', machineId: 'alice-machine' }, inputDigest: workflowConfirmation.inputDigest } } : {}),
        executionRunTargetMachineId: externalActionTarget.machineId, externalActionTarget })
      : await dispatchOriginalAccountAction({
        actionId, requestId: 'request-1', credentials, input, target: externalActionTarget,
        ...(previousRunReceipt ? { foreignTargetOnly: 'run_content', runResumeReceipt: previousRunReceipt } : {}),
        serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user',
      });
    };
    const result = plainWorkflow ? await withConfiguredDaemonTestHome({ prefix: 'plain-workflow-start-',
      env: { HAPPIER_ACTIVE_SERVER_ID: homeIdentityId, HAPPIER_SERVER_URL: target.url } }, async () => {
      resetActiveAccountSettingsSnapshotForTests();
      resetInMemoryAccountSettingsContextForTests();
      onTestFinished(resetActiveAccountSettingsSnapshotForTests);
      onTestFinished(resetInMemoryAccountSettingsContextForTests);
      return await dispatch();
    }) : await dispatch();
    if (conflictingWorkflowAgent) {
      expect(result).toMatchObject({ ok: false, errorCode: 'saved_secret_unavailable', effectAttempted: false,
        details: { name: 'API_KEY', reason: 'conflict' } });
      expect(requestedPaths.some(path => path?.startsWith('/v1/account/saved-secrets/resources/materials'))).toBe(false);
      expect(target.readReceived()).toBeUndefined();
      return;
    }
    const expectedOwnAgent = {
      definition: { ...ownAgents.definitions[0], env: { MODE: { t: 'literal', v: 'quiet' } } },
      secretEnvironment: { API_KEY: 'mine-key' },
    };
    if (plainWorkflow) {
      expect(events, JSON.stringify(result)).toContain('dispatch');
      const delivery = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
      if (!delivery.executionAuthorization) throw new Error('Expected the signed Workflow start');
      expect(delivery.executionAuthorization.binding.actionId).toBe(WORKFLOW_RUN_START_ACTION_ID_V1);
      const { openClaimedPlainWorkflowSignIns } = await import('@/daemon/workflows/restrictedWorkflowRunClaimPlaintext');
      const signIns = await openClaimedPlainWorkflowSignIns({ authorization: delivery.executionAuthorization,
        machineId: 'alice-machine', installationId: 'alice-installation', serverIdentityId: homeIdentityId,
        loadInstallationXWingSeed: async () => Uint8Array.from(receiver.recipientXWingSeed) });
      expect(signIns?.sessionStartRules).toEqual(disabledRule || unreadableNotify ? undefined : [{
        automationId: 'own-start-rule', triggerId: 'before-session', triggerRevision: 1, name: 'Confirm the guest Session start',
        trigger: { kind: 'action', phase: 'before', actionIds: [SESSION_SPAWN_NEW_ACTION_ID_V1], mode: 'wait', onFailure: 'refuse' },
      }]);
      if (workflowAgent) {
        expect(signIns?.ownAgents).toEqual([expectedOwnAgent]);
        expect(JSON.stringify(delivery)).not.toContain('mine-key');
      }
      if (workflowPreset) {
        expect(signIns?.startEnvironments).toMatchObject([{ selection: { profileId: presetId },
          launchProfile: { id: presetId }, values: { RUN_TOKEN: 'fixture-preset-value' } }]);
        expect(JSON.stringify(delivery)).not.toContain('fixture-preset-value');
      }
      return;
    }
    if (removedPresetAgent) {
      expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable', effectAttempted: false,
        details: { reason: 'agent_contribution_unavailable', executionRunStart: { v: 1, runCreation: 'noRunCreated' } } });
      expect(target.readReceived()).toBeUndefined();
      return;
    }
    if (lender === 'olivia') {
      expect(result).toMatchObject({ ok: false, errorCode: 'saved_secret_unavailable', details: {
        name: 'API_KEY', reason: 'not_shareable',
      } });
      expect(target.readReceived()).toBeUndefined();
      return;
    }
    if (variant === 'missing Provider') {
      expect(result).toMatchObject({ ok: false, errorCode: 'placement_cannot_use_provider',
        details: { connectionId: providerId }, effectAttempted: false });
      expect(target.readReceived()).toBeUndefined();
      return;
    }
    if (emptyPool) {
      expect(result).toMatchObject({
        ok: false, errorCode: 'no_eligible_member', details: { poolName }, effectAttempted: false,
      });
      expect(target.readReceived()).toBeUndefined();
      return;
    }
    if (unlendable || variant === 'own Agent that is gone') {
      expect(result).toMatchObject({ ok: false, errorCode: unlendable
        ? 'connected_service_credential_reconnect_required' : 'ACP_CATALOG_UNAVAILABLE' });
      expect(target.readReceived()).toBeUndefined();
      return;
    }
    if (deletedWorkflowAgent) {
      expect(result).toMatchObject({ ok: false, errorCode: 'ACP_CATALOG_UNAVAILABLE', effectAttempted: false,
        details: { definitionId: 'gone' } });
      expect(target.readReceived()).toBeUndefined();
      return;
    }
    if (withdrawnPool) {
      expect(requestedPaths.filter(path => path?.startsWith('/v4/connect/qualified/group?'))).toHaveLength(1);
      expect(result).toMatchObject({ ok: false, errorCode: 'team_credential_access_removed', effectAttempted: false,
        error: expect.stringContaining(poolName), details: { poolName } });
      expect(target.readReceived()).toBeUndefined();
      expect(requestedPaths.some(path => path?.startsWith('/v4/connect/qualified/credential?'))).toBe(false);
      return;
    }
    if (lent && variant === 'named lent model that was withdrawn') {
      expect(result).toMatchObject({ ok: false, errorCode: 'team_credential_access_removed', effectAttempted: false });
      expect(lent.opens).toHaveLength(1);
      expect(target.readReceived()).toBeUndefined();
      return;
    }
    if (namesProvider && !both) {
      expect(requestedPaths.some(path => path?.startsWith('/v4/connect/qualified/')
        || path?.startsWith('/v1/account/entity-rows/connected-accounts/'))).toBe(false);
    }
    expect(events, JSON.stringify(result)).toContain('dispatch');
    const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    const address = { authorization: executionAuthorization, purpose: { kind: 'external_action' as const }, includeInvocation: true as const,
      machineId: 'alice-machine', installationId: 'alice-installation', serverIdentityId: homeIdentityId, installationXWing: installationXWingFixture(target.privateKey) };
    expect(openExternalActionRequesterAccountContextV1(address)).toBeNull();
    const receiversAddress = { ...address, installationXWing: receiver.opener };
    const requesterAccount = openExternalActionRequesterAccountContextV1(receiversAddress);
    const scopedAccount = scoped ? await openManagedControllerActionCodecV1(receiversAddress) : null;
    const opened = scoped ? scopedAccount : requesterAccount;
    if (scoped) expect(requesterAccount).toBeNull();
    else expect(requesterAccount?.credentials.token).toBe(tokenOnAliceMachine);
    // The person's readable tool server travels with the Run; a Skill and a prompt nobody can open are named instead.
    expect(opened?.runSignIns?.startContentOmissions).toEqual(omitted ? ['skill', 'prompt_library'] : undefined);
    if (omitted) expect(JSON.stringify(opened?.runSignIns?.startContent)).toContain(tool.name);
    if (lent) {
      expect(executionAuthorization?.binding.requesterRunTeamModel?.selection).toEqual(lentModel);
      expect(opened?.runSignIns?.teamModel).toEqual({ selection: lentModel, payload: lent.payload, directAdmission: lent.directAdmission });
      expect(lent.opens).toHaveLength(1);
      expect(JSON.stringify(target.readReceived())).not.toContain('fixture-lent-model-key');
      return;
    }
    if (namedPool || defaultPool) {
      expect(requestedPaths.filter(path => path?.startsWith('/v4/connect/qualified/group?'))).toHaveLength(1);
      expect(requestedPaths.filter(path => path === '/v1/account/entity-rows/connected-accounts/purposes')).toHaveLength(defaultPool ? 1 : 0);
    }
    if (sharedPool) {
      const invocation = envelope.v === 1 ? envelope.input : scopedAccount && openExternalActionRequestV2({
        envelope, binding: projectExternalActionEncryptionBindingV2(executionAuthorization.binding),
        material: scopedAccount.material, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      })?.input;
      expect(invocation).toMatchObject({ teamCredentialModel: sharedPoolModel });
      const { readRunConnectedServiceSelectionV1 } = await import('@happier-dev/protocol/execution/runs/runPrimitives');
      const signInSelection = readRunConnectedServiceSelectionV1(invocation);
      const borrowedServiceId = Object.keys(pool.bindingsByServiceId)[0]!;
      expect(signInSelection.ok).toBe(true);
      if (signInSelection.ok) {
        expect(signInSelection.bindings?.bindingsByServiceId[borrowedServiceId]).toBeUndefined();
        expect(signInSelection.defaultServiceIds).not.toContain(borrowedServiceId);
      }
      expect(requestedPaths.filter(path => path === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1)).toHaveLength(1);
      expect(requestedPaths.some(path => path?.startsWith('/v4/connect/qualified/credential?'))).toBe(false);
      expect(opened?.runSignIns?.teamConnectedAccount).toBeUndefined();
      expect(opened?.runSignIns?.accounts ?? []).toEqual([]);
      return;
    }
    if (namesProvider) {
      expect(opened?.runSignIns?.defaultsByAgentTargetKey).toEqual({});
      expect(opened?.runSignIns?.accounts.map(({ account }) => account)).toEqual(both ? [account, poolAccount] : []);
      expect(opened?.runSignIns?.pools).toEqual(both ? [{ service: poolService, groupId: 'pool', accountId: poolAccount.accountId }] : undefined);
      if (both) {
        expect(requestedPaths).not.toContain('/v1/account/entity-rows/connected-accounts/purposes');
        expect(opened?.runSignIns?.accounts.every(({ content }) => !('refusal' in content))).toBe(true);
      }
      expect(opened?.runSignIns?.providers?.map(({ connectionId }) => connectionId)).toEqual([providerId]);
      const model = createPersonalSessionModelSelection(modelSelection, 0);
      const selected = selectWorkflowStepProviderV1(opened?.runSignIns, model, { machineId: 'alice-machine', own: false });
      expect(selected?.ok && Object.values(selected.keys).includes(providerValue)).toBe(true);
      expect(JSON.stringify(target.readReceived()).includes(providerValue)).toBe(false);
      return;
    }
    if (workflowAgent) {
      const birth = scopedAccount?.restrictedWorkflowBirth?.birth;
      expect(birth?.signIns?.ownAgents).toEqual([expectedOwnAgent]);
      expect(requestedPaths.filter(path => path === ACP_CATALOG_ROWS_ROUTE_V1)).toHaveLength(1);
      expect(JSON.stringify(target.readReceived())).not.toContain('mine-key');
      return;
    }
    if (workflowPreset) {
      const { openWorkflowStartEnvironmentsV1, selectRunStartEnvironmentV1 } = await import('@happier-dev/protocol/workflows/workflowRunSignInsV1');
      const { readWorkflowRunLaunchProfileV1 } = await import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1');
      const birth = scopedAccount?.restrictedWorkflowBirth?.birth ?? requesterAccount?.workflowRunBirth;
      expect(readWorkflowRunLaunchProfileV1(birth, presetId)).toMatchObject({
        id: presetId, extraEnvironmentVariables: [{ name: 'RUN_FIXTURE', value: 'guest-run-value' }],
      });
      const sealedContent = birth?.signIns?.startEnvironments;
      if (typeof sealedContent !== 'string') throw new Error('Expected installation-sealed Workflow values');
      const environments = await openWorkflowStartEnvironmentsV1({ sealedContent, recipientXWingSeed: receiver.recipientXWingSeed,
        scope: { homeId: homeIdentityId, accountId: 'bob', runId: workflowRunId, installationId: 'alice-installation' } });
      expect(selectRunStartEnvironmentV1(environments ?? undefined, { profileId: presetId })).toMatchObject({
        values: { RUN_TOKEN: 'fixture-preset-value' },
      });
      expect(birth?.sessionStartRules).toEqual([{
        automationId: 'own-start-rule', triggerId: 'before-session', triggerRevision: 1,
        ...(fullWorkflow ? {} : { name: 'Confirm the guest Session start' }),
        trigger: { kind: 'action', phase: 'before', actionIds: [SESSION_SPAWN_NEW_ACTION_ID_V1],
          ...(fullWorkflow ? { mode: 'notify' } : { mode: 'wait', onFailure: 'refuse' }) },
      }]);
      expect(JSON.stringify(target.readReceived())).not.toContain('fixture-preset-value');
      if (pickedWorkflowKey) {
        const { selectWorkflowStepSignInGrantsV1 } = await import('@happier-dev/protocol/workflows/workflowRunSignInsV1');
        expect(birth?.signIns?.accounts.map(({ account }) => account)).toEqual([poolAccount]);
        const grant = selectWorkflowStepSignInGrantsV1(birth?.signIns, workflowServices);
        expect(grant).toMatchObject({ ok: true, selected: [{ credential: { ...poolAccount, kind: 'connectedService' } }] });
        if (!grant.ok) throw new Error('Expected the picked account grant');
        expect(await grant.selected[0]?.open()).toMatchObject({ payload: { values: { token: 'pool-api-key' } } });
        const forwarded = JSON.stringify(target.readReceived());
        expect(forwarded).not.toContain('pool-api-key');
        for (const value of [credentials.token, ...[secret, contentRoot].flatMap(key =>
          [Buffer.from(key).toString('base64'), Buffer.from(key).toString('base64url')])]) {
          expect(forwarded).not.toContain(value);
          expect(JSON.stringify(scopedAccount)).not.toContain(value);
        }
      }
      return;
    }
    if (namesPreset) {
      if (!executionAuthorization) throw new Error('Expected the signed Run request');
      const { RunStartEnvironmentV1Schema, selectRunStartEnvironmentV1 } =
        await import('@happier-dev/protocol/workflows/workflowRunSignInsV1');
      const rawEnvironments = opened?.runSignIns?.startEnvironments;
      if (!Array.isArray(rawEnvironments)) throw new Error('Expected the Run start environment');
      const environments = rawEnvironments.map(environment => RunStartEnvironmentV1Schema.parse(environment));
      if (cliPreset) {
        const { ExecutionRunStartActionRequestSchema } = await import('@happier-dev/protocol/actions/specs/executionRuns');
        const material = openExternalActionInvocationTransportKeyV1({ ...address, installationXWing: receiver.opener });
        const delivered = envelope.v === 1 ? envelope.input : material && openExternalActionRequestV2({
          envelope, material, binding: projectExternalActionEncryptionBindingV2(executionAuthorization.binding),
          projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        })?.input;
        const admitted = ExecutionRunStartActionRequestSchema.safeParse(delivered);
        expect(admitted.success, 'the signed request carries the resolved Preset').toBe(true);
        if (!admitted.success) return;
        expect(admitted.data.launchProfileId).toBe(presetId);
        const environment = selectRunStartEnvironmentV1(environments, {
          profileId: admitted.data.launchProfileId, secretReferenceOverlay: admitted.data.secretReferenceOverlay,
        });
        expect(environment).toMatchObject({
          launchProfile: { id: presetId, extraEnvironmentVariables: [{ name: 'RUN_FIXTURE', value: 'guest-run-value' }] },
          values: { RUN_TOKEN: 'fixture-preset-value' },
        });
      }
      expect(environments).toMatchObject([{ selection: { profileId: presetId },
        launchProfile: { id: presetId, extraEnvironmentVariables: [{ name: 'RUN_FIXTURE', value: 'guest-run-value' }] } }]);
      expect(environments[0]?.values.RUN_TOKEN).toBe('fixture-preset-value');
      if (previousRunReceipt) {
        expect(environments?.[0]?.receipt).toBe(previousRunReceipt);
      } else {
        const { readRunStartEnvironmentChoiceV1 } = await import('@happier-dev/protocol/execution/runs/runStartChoicesReceiptV1');
        const { deriveExecutionRunIdFromActionRequestId } = await import('@happier-dev/protocol/execution/runs/runPrimitives');
        const choice = readRunStartEnvironmentChoiceV1(contentRoot, {
          ...executionAuthorization.binding, runId: deriveExecutionRunIdFromActionRequestId('request-1'),
        }, environments?.[0]?.receipt ?? '');
        expect(choice).toEqual({
          selector: environments?.[0]?.selection,
          sources: { RUN_TOKEN: presetKey },
          ...(scoped ? { signInSelection: {
            backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
            connectedServices: expect.objectContaining({
              bindingsByServiceId: expect.objectContaining(selection.bindingsByServiceId),
            }),
          } } : {}),
        });
      }
      expect(JSON.stringify(target.readReceived()).includes('fixture-preset-value')).toBe(false);
      return;
    }
    // The Agent this Run names goes with its key beside it, and no other Agent.
    const { API_KEY: _key, ...env } = ownAgents.definitions[0]!.env;
    expect(opened?.runSignIns?.ownAgents).toEqual(variant.startsWith('own Agent') ? [{ definition: { ...ownAgents.definitions[0], env }, secretEnvironment: { API_KEY: 'mine-key' } }] : undefined);
    expect(JSON.stringify([target.readReceived(), opened])).not.toMatch(/other-key|guest\/other/u);
    expect(opened?.runSignIns?.defaultsByAgentTargetKey).toMatchObject(onDefault
      ? { 'agent:happier.agent.codex/codex': defaultPool ? pool : selection } : {});
    expect(opened?.runSignIns?.pools).toEqual(variant === 'named Pool' || defaultPool
      ? [{ service, groupId: 'pool', accountId: 'current' }] : undefined);
    if (ownRestricted) {
      expect(requestedPaths).not.toContain(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1);
      expect(opened?.runSignIns?.accounts).toMatchObject([{ account, content: { kind: 'connectedService',
        authenticationModeId: 'oauth', credentialRevision, payload: { values: { accessToken: 'current-access' } } } }]);
      return;
    }
    // Beside an own Agent only an account that is named goes along.
    expect(opened?.runSignIns?.accounts).toEqual(variant.startsWith('own Agent') && !namesAccount ? [] : [{ account, content: { kind: 'connectedService', authenticationModeId: 'oauth', credentialRevision,
        payload: { v: 1, values: { accessToken: 'current-access', expiresAtMs } } } }]);
    // The computer finds this person's Project of the folder with the setup steps they agreed to, and hears of no other computer's.
    expect(opened?.invocation?.requesterPolicy?.projectRows).toEqual({ workspaceRefs: [here], setups: [{
      key: { kind: 'project-organization', serverId: homeIdentityId, projectKey: here!.id }, value: { trustedSetup: 'steps-they-agreed-to' } }] });
    const carried = JSON.stringify(opened);
    expect(['current-refresh', ...[secret, contentRoot].flatMap(key => [encodeBase64(key), encodeBase64(key, 'base64url')])]
      .some(value => carried.includes(value))).toBe(false);
  });

  it.each(['pressed', 'approved Ask', 'another plugin', 'Design repo list', 'Design Project list', 'Design Project system files', 'Design checkout image import', 'Design repository work', 'Design frame edit', 'Design transfer chunk', 'Design Account work'] as const)('sends an encrypted person\'s own Project along only for Actions that read it on another person’s Machine (%s)', async way => {
    const { randomBytes } = await import('node:crypto');
    const { createProjectAccountRowCipherV1 } = await import('@happier-dev/protocol/projects/projectAccountRowCipherV1');
    const { TargetActionApprovalRequestV1Schema } = await import('@happier-dev/protocol/approvals/targetActionApprovalRequestV1');
    const { buildTargetActionApprovalArtifactHeaderV1 } = await import('@happier-dev/protocol/approvals/approvalArtifactHeaderV1');
    const secret = new Uint8Array(32).fill(23);
    const contentRoot = deriveAccountContentRootV2(secret);
    const sealing = { material: { type: 'contentRoot' as const, contentRoot }, randomBytes,
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) };
    const projectCipher = createProjectAccountRowCipherV1({ mode: 'e2ee', ...sealing });
    const [here, elsewhere] = ['alice-machine', 'bob-machine'].map(machineId => ({ id: `project-on-${machineId}`, serverId: homeIdentityId, machineId, rootPath: '/tmp', createdAtMs: 1 }));
    const credentials: StoredCredentials = { token: token(), credentialProvenance: 'stored_session', encryption: { type: 'legacy', secret } };
    const { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } = await import('@happier-dev/plugins-design');
    const checkout = { machineId: here!.machineId, workspaceId: here!.id };
    const sameMachine = { ...here!, id: 'other-checkout-on-alice-machine', rootPath: '/private-unrelated-project' };
    const ref = { kind: 'repo', ...checkout, path: '.happier/designs/launch/work.json' };
    const projectCheckout = { projectKey: here!.id, workspace: { ...checkout, serverId: here!.serverId, rootPath: here!.rootPath } };
    const designRequest = {
      'Design repo list': { localId: DESIGN_ACTION_IDS.repoList, input: checkout },
      'Design Project list': { localId: DESIGN_ACTION_IDS.listRepo, input: checkout },
      'Design Project system files': { localId: DESIGN_ACTION_IDS.extract, input: { kind: 'repo', file: 'DESIGN.md',
        checkout: projectCheckout } },
      'Design checkout image import': { localId: DESIGN_ACTION_IDS.assetsImport, input: { artifactId: 'private-design',
        expectedRevision: { headerVersion: 1, bodyVersion: 1 }, path: 'media/logo.png', mime: 'image/png', checkout: projectCheckout } },
      'Design repository work': { localId: DESIGN_ACTION_IDS.read, input: { ref } },
      'Design frame edit': { localId: DESIGN_ACTION_IDS.edit, input: { ref, frameId: 'beta', expectedFrameRevision: 1,
        mutationId: 'beta-css', repoSaveBasis: { manifestHash: 'a'.repeat(64), files: {} },
        operations: [{ op: 'set_stylesheet', stylesheet: '.title { color: red }' }] } },
      'Design transfer chunk': { localId: DESIGN_ACTION_IDS.read, input: { ref, assetChunk: { transferId: 'current-transfer',
        assetId: 'logo', path: 'assets/logo.png', mime: 'image/png', offset: 0, length: 1, expectedHash: 'b'.repeat(64) } } },
      'Design Account work': { localId: DESIGN_ACTION_IDS.read, input: { ref: { kind: 'artifact', artifactId: 'private-design', serverId: homeIdentityId } } },
    };
    const design = way in designRequest ? designRequest[way as keyof typeof designRequest] : undefined;
    const invoke = design
      ? { action: { pluginId: DESIGN_PLUGIN_ID, localId: design.localId }, input: design.input }
      : { action: { pluginId: way === 'another plugin' ? 'example.notes' : 'happier.database', localId: 'targets/list' }, input: {} };
    const target = { kind: 'machine' as const, machineId: 'alice-machine' };
    // The person's Ask, as their Home stores it: only their own devices can open it.
    const ask = TargetActionApprovalRequestV1Schema.parse({ v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'cli' }, requestedSurface: 'cli', qualifiedActionId: 'happier.database/actions/targets/list', input: {}, secretInputPaths: [],
      sourceCustody: { kind: 'development', registeredRootId: '/plugins/database' }, policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64),
      replayPlacement: { serverId: homeIdentityId, machineId: target.machineId }, summary: 'List databases',
      executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' }, serverId: homeIdentityId, serverIdentityId: homeIdentityId,
        accountId: 'bob', machineId: target.machineId, target, actionId: 'action.invoke', requestId: 'asked' } });
    const askKey = await createResourceDataKey({ suite: 'self', purpose: 'artifact', credentials: { ...credentials, encryption: { type: 'legacy', secret, contentRoot } }, mode: 'e2ee' });
    const seal = (value: unknown) => encodeBase64(encryptWithDataKey(value, askKey.dataKey!), 'base64');
    const storedAsk = { id: 'ask-1', ownerAccountId: 'bob', access: 'owner', encryptionMode: 'e2ee', publicAudience: 'none', kindHint: null, seq: 1, createdAt: 1, updatedAt: 1,
      header: seal(buildTargetActionApprovalArtifactHeaderV1(ask)), headerVersion: 1, body: seal({ body: JSON.stringify(ask) }), bodyVersion: 1, dataEncryptionKey: askKey.dataEncryptionKey };
    const actionId = way === 'approved Ask' ? 'approval.request.decide' as const : 'action.invoke' as const;
    const input = way === 'approved Ask' ? { artifactId: 'ask-1', decision: 'approve' } : invoke;
    const events: string[] = [];
    const owners = await home('e2ee', events, { originalOwnAction: actionId, switchedRequesterInput: expect.objectContaining(input),
      switchedRequesterFingerprint: createLegacyAccountEncryptionCurrentnessFixture({ secret }).contentKeyFingerprint,
      requesterSettingsCiphertext: sealAccountScopedBlobCiphertext({ kind: 'account_settings', ...sealing, payload: {} }),
      restrictedProfile: { installationXWingPublicKey: '', observeGrants: async () => {},
        read: url => url.pathname === '/v1/artifacts/ask-1' ? storedAsk
          : url.pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list` ? { status: 'listed', coverage: 'complete', rows: [here!, elsewhere!, sameMachine].map(value => {
            const key = { kind: 'workspace-ref' as const, serverId: homeIdentityId, id: value.id };
            return { key, revision: 0, content: projectCipher.seal({ key, value }) };
          }) } : undefined } });

    const result = await dispatchOriginalAccountAction({ actionId, requestId: 'request-1', credentials, input, target,
      serverHttpBaseUrl: owners.url, serverIdentityId: homeIdentityId, authority: 'present_user' });

    expect(events, JSON.stringify(result)).toContain('dispatch');
    const { executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(owners.readReceived());
    const opened = openExternalActionRequesterAccountContextV1({ authorization: executionAuthorization, purpose: { kind: 'external_action' },
      includeInvocation: true, machineId: target.machineId, installationId: 'alice-installation', serverIdentityId: homeIdentityId,
      installationXWing: installationXWingFixture(owners.privateKey) });
    // Only the folders on that computer, and nothing about setup steps: reading a list runs none. Another plugin gets neither.
    const expectedRows = way === 'another plugin' || way === 'Design Account work' || way === 'Design transfer chunk'
      ? undefined : { workspaceRefs: design ? [here] : [here, sameMachine] };
    expect(opened?.invocation?.requesterPolicy?.projectRows).toEqual(expectedRows);
  });

  it.each(['unseen', 'app already told', 'pending with forged owner'] as const)('prints the foreign Machine notice once across CLI calls (%s)', async state => {
    const events: string[] = [];
    const requesterMachineNotices = new Map<string, { value: string; version: number }>();
    const appAlreadyTold = state === 'app already told';
    const key = requesterMachineNoticeKey('alice-machine');
    const encoded = (value: unknown) => encodeBase64(new TextEncoder().encode(JSON.stringify({ t: 'plain', v: value })));
    if (state !== 'unseen') requesterMachineNotices.set(key, {
      value: encoded(appAlreadyTold ? true : { owner: 'Forged Custodian' }), version: 0,
    });
    const target = await home('plain', events, { originalOwnAction: 'agents.models.list', requesterMachineNotices });
    const credentials: StoredCredentials = { token: token(), encryption: null, credentialProvenance: 'stored_session' };
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      for (const requestId of ['request-1', 'request-2']) {
        const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
          serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId, machineId: 'alice-machine',
          actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) } });
        await expect(executor.execute('agents.models.list', ownMachineInput,
          { surface: 'cli', authority: 'present_user', actionRequestId: requestId })).resolves.toMatchObject({ ok: true });
        await vi.waitFor(() => expect(requesterMachineNotices.get(key)?.value).toBe(encoded(true)));
      }
      await vi.waitFor(() => expect(events.filter(event => event === 'notice-claim')).toHaveLength(state === 'pending with forged owner' ? 2 : 1));
      const notices = () => stderr.mock.calls.filter(([value]) => String(value).includes('Your Happier sign-in is stored on this machine'));
      if (!appAlreadyTold) await vi.waitFor(() => expect(notices()).toHaveLength(1));
      expect(notices()).toHaveLength(appAlreadyTold ? 0 : 1);
      if (!appAlreadyTold) expect(String(notices()[0]?.[0])).toContain('Runs on Alice’s ');
      expect(requesterMachineNotices.get(key)?.value).toBe(encoded(true));
    } finally { stderr.mockRestore(); }
  });

  // PQ-PATH2 U5: a Session start the Home made scoped carries no sign-in. The CLI says once whose Machine it runs on
  // and what that person can see, and never that the sign-in is stored there.
  it.each(['unseen', 'app already told'] as const)('prints the scoped-start notice once for Sessions that carry no sign-in (%s)', async state => {
    const events: string[] = [];
    const requesterMachineNotices = new Map<string, { value: string; version: number }>();
    const key = requesterMachineNoticeKey('alice-machine');
    const encoded = (value: unknown) => encodeBase64(new TextEncoder().encode(JSON.stringify({ t: 'plain', v: value })));
    if (state === 'app already told') requesterMachineNotices.set(key, { value: encoded(true), version: 0 });
    const actionId = 'session.spawn_new' as const;
    const target = await home('plain', events, { originalOwnAction: actionId, restrictedSessionBirth: true, requesterMachineNotices,
      publishedMachineContent: true });
    const placement = { serverId: homeIdentityId, machineId: 'alice-machine' };
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      for (const creationKey of ['scoped-first', 'scoped-second']) {
        // The fixture Home answers for `request-1`.
        const result = await dispatchOriginalAccountAction({ actionId, requestId: 'request-1',
          input: { creationKey, executionTarget: placement, sessionPlacement: { kind: 'machine', target: placement },
            directory: { kind: 'path', path: '/tmp' }, permissionMode: 'default',
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
          target: { kind: 'machine', machineId: placement.machineId },
          credentials: { token: token(), encryption: null, credentialProvenance: 'stored_session' },
          serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, authority: 'present_user',
          invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user' } });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
        expect(ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived())
          .executionAuthorization?.requesterAccountContext).toBeUndefined();
        // The claim settles the row, so silence below is an answer and not an unfinished write.
        await vi.waitFor(() => expect(events).toContain('notice-claim'));
        await vi.waitFor(() => expect(requesterMachineNotices.get(key)?.value).toBe(encoded(state === 'unseen' ? 'without_sign_in' : true)));
      }
      const written = () => stderr.mock.calls.map(([value]) => String(value));
      const scoped = () => written().filter(line => line.includes(requesterMachineNoticeEnglish.scopedStart));
      if (state === 'unseen') await vi.waitFor(() => expect(scoped()).toHaveLength(1));
      expect(scoped()).toHaveLength(state === 'unseen' ? 1 : 0);
      if (state === 'unseen') expect(scoped()[0]).toContain('Runs on Alice’s alice-host.');
      expect(written().some(line => line.includes(requesterMachineNoticeEnglish.toldOnce))).toBe(false);
    } finally { stderr.mockRestore(); }
  });

  it('originates genuine terminal private custody through the public CLI factory without a human upgrade', async () => {
    const events: string[] = [];
    const target = await home('plain', events, { authenticationKind: 'terminal' });
    const credentials: StoredCredentials = { token: token('terminal'), encryption: null, credentialProvenance: 'stored_session' };
    const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
      serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId, machineId: 'alice-machine',
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) }, });
    await expect(executor.execute('agents.models.list', ownMachineInput,
      { surface: 'cli', authority: 'account_automation', actionRequestId: 'request-1' })).resolves.toMatchObject({ errorCode: 'fixture_receipt' });
    const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    expect(received.executionAuthorization?.binding).toMatchObject({ authentication: { kind: 'terminal', tokenEpoch: 7 } });
    expect(openExternalActionRequesterAccountContextV1({ authorization: received.executionAuthorization,
      purpose: { kind: 'external_action' }, machineId: 'alice-machine', installationId: 'alice-installation',
      serverIdentityId: homeIdentityId, installationXWing: installationXWingFixture(target.privateKey) })).toEqual({ token: tokenOnAliceMachine });
  });

  it('preserves terminal authentication in the genuine protected managed acquire to Session-start child cipher', async () => {
    await withTempDir('happier-terminal-managed-child-', async taskDir => {
      const originalConfiguration = { happyHomeDir: configuration.happyHomeDir, settingsFile: configuration.settingsFile };
      Object.assign(configuration, { happyHomeDir: taskDir, settingsFile: join(taskDir, 'settings.json') });
      try {
        const seed = new Uint8Array(32).fill(19);
        const installationKeys = installationKeyPairFixture(seed), { publicKey } = installationKeys;
        const material = { type: 'dataKey' as const,
          machineKey: deriveAccountMachineKeyFromRecoverySecret(new Uint8Array(32).fill(23)) };
        const controller = { kind: 'machine' as const, machineId: 'alice-controller' };
        const guest = { kind: 'machine' as const, machineId: 'alice-guest' };
        const guestSeed = new Uint8Array(32).fill(37);
        const { publicKey: guestPublicKey, secretKey: guestPrivateKey } = installationKeyPairFixture(guestSeed);
        const acquireEnvelope = { v: 1 as const, requestId: 'request-1', target: controller, input: {} };
        const authorization: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'terminal-acquire-root', binding: {
          accountId: 'bob', authentication: { kind: 'terminal', tokenEpoch: 7 }, accountEncryptionMode: 'e2ee',
          serverIdentityId: homeIdentityId, custodianAccountId: 'alice', machineId: controller.machineId,
          installationId: 'controller-installation', actionId: 'machines.managed.acquire', requestId: 'request-1',
          target: controller, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(acquireEnvelope),
        } };
        const binding = { serverIdentityId: homeIdentityId, accountId: 'bob', authentication: { kind: 'terminal' as const, tokenEpoch: 7 },
          actionId: 'session.spawn_new', requestId: 'request-1', target: guest };
        let opened: unknown;
        let signatureValid = false;
        const server = createServer(async (request, response) => {
          if (request.method === 'GET') {
            response.setHeader('Content-Type', 'application/json');
            response.end(JSON.stringify({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeIdentityId } } }));
            return;
          }
          let raw = '';
          for await (const chunk of request) raw += String(chunk);
          // Signed requests carry their proofs in the JSON frame; restore them as Home does.
          const frame = request.headers[EXTERNAL_ACTION_HTTP_BODY_HEADER_V1] === undefined ? null : decodeExternalActionHttpBodyV1(JSON.parse(raw));
          const body: unknown = frame ? frame.body : JSON.parse(raw);
          const proofHeaders: Readonly<Record<string, unknown>> = frame ? frame.headers : request.headers;
          if (request.url === '/v1/machines/managed/controller/context') {
            expect(body).toMatchObject({ homeId: homeIdentityId, managedId: 'managed-guest', expectedIntentRevision: 1,
              controller: { machineId: controller.machineId, installationId: 'controller-installation' }, includeEnrollmentInstallation: true });
            response.setHeader('Content-Type', 'application/json');
            response.end(JSON.stringify({ requestId: 'request-1', enrollmentInstallation: { machineId: guest.machineId,
              ...installationRecipientAnswerFixture({ publicKey: guestPublicKey }, 'guest-installation') } }));
            return;
          }
          const parsed = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
          if (parsed.envelope.v !== 2) throw new Error('Expected protected terminal child');
          const signature = proofHeaders[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER.toLowerCase()];
          signatureValid = typeof signature === 'string' && verifyExternalActionMachineRequestV1({
            authorizationToken: authorization.token, effectActionId: 'machines.managed.acquire', target: controller,
            installationId: 'controller-installation', requestId: 'request-1', method: 'POST',
            path: '/v1/actions/session.spawn_new', body, publicKey, signature });
          const childAuthorization: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'actual-home-child', binding: {
            ...authorization.binding, ...binding, machineId: guest.machineId, installationId: 'guest-installation', custodianAccountId: 'bob',
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(parsed.envelope), managedContinuation: {
              managedId: 'managed-guest', creationRequestId: 'request-1', expectedIntentRevision: 1,
              controller: { machineId: controller.machineId, installationId: 'controller-installation' },
              acquireRequestEnvelopeDigest: authorization.binding.requestEnvelopeDigest } } };
          const childMaterial = openManagedCreationActionCodecV1({ authorization: childAuthorization, envelope: parsed.envelope,
            machineId: guest.machineId, installationId: 'guest-installation', serverIdentityId: homeIdentityId, installationXWing: installationXWingFixture(guestPrivateKey) });
          if (!childMaterial) throw new Error('Exact guest child codec did not open');
          expect(childMaterial.machineKey).not.toEqual(material.machineKey);
          opened = openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: parsed.envelope, binding, material: childMaterial })?.input;
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify(prepareExternalActionResponseV2({ request: parsed.envelope, binding, material: childMaterial,
            executedMachineId: guest.machineId, randomBytes: length => new Uint8Array(length).fill(6),
            execution: { ok: false, errorCode: 'fixture_receipt', error: 'fixture_receipt' } }).response));
        });
        servers.push(server);
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Home fixture did not listen');
        const serverUrl = `http://127.0.0.1:${address.port}`;
        await updateSettings(settings => ({ ...settings, servers: { ...settings.servers,
          terminalChildHome: { id: 'terminalChildHome', name: 'Terminal child Home', serverUrl, webappUrl: serverUrl,
            createdAt: 1, updatedAt: 1, lastUsedAt: 1, homeConnectionDescriptorAuthority: 'exact',
            homeConnectionDescriptor: { v: 1, homeServerIdentityId: homeIdentityId, canonicalServerUrl: serverUrl,
              revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] } } } }));
        const input = SessionSpawnNewInputV2Schema.parse({ executionTarget: { serverId: 'terminalChildHome', machineId: guest.machineId },
          directory: { kind: 'managed' }, agentTarget: { kind: 'agent', identity: { pluginId: 'acme.agent', localId: 'coding' } } });
        const result = await dispatchManagedSessionStart({ input, authorization, installationId: 'controller-installation',
          privateKey: installationKeys.secretKey, serverHttpBaseUrl: serverUrl, material,
          continuation: { managedId: 'managed-guest', creationRequestId: 'request-1', expectedIntentRevision: 1 } });
        expect(result).toMatchObject({ errorCode: 'fixture_receipt' });
        expect(signatureValid).toBe(true);
        expect(opened).toMatchObject({ executionTarget: { serverId: homeIdentityId, machineId: guest.machineId },
          agentTarget: input.agentTarget });
      } finally { Object.assign(configuration, originalConfiguration); }
    });
  });

  it.each(['bob', 'alice'] as const)('delivers encrypted terminal Session creation when its admitted wake controller belongs to %s, outside the target inventory', async controllerCustodian => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-spawn-wake-controller-' }, async () => {
      const events: string[] = [];
      const inventoryResponses: Array<Readonly<{ path: string; rows: number }>> = [];
      const target = await home('e2ee', events, { finiteWake: true, originalOwnAction: 'session.spawn_new',
        authenticationKind: 'terminal', custodianAccountId: 'bob', controllerCustodianAccountId: controllerCustodian, controllerInventoryAbsent: true,
        onInventoryResponse: (path, rows) => { inventoryResponses.push({ path, rows }); } });
      const input = SessionSpawnNewInputV2Schema.parse({ creationKey: 'read-only-isolation',
        executionTarget: { serverId: homeIdentityId, machineId: 'alice-machine' },
        directory: { kind: 'path', path: '/tmp' }, permissionMode: 'read-only',
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } });
      const executor = createCliActionExecutorFromCredentials({ credentials: {
        token: token('terminal'), credentialProvenance: 'stored_session',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(23) },
      }, externalActionClient: true, serverId: 'home', serverIdentityId: homeIdentityId, serverApiUrl: target.url,
        actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) } });
      expect(await executor.execute('session.spawn_new', input, { surface: 'cli', authority: 'account_automation', actionRequestId: 'request-1' }))
        .toMatchObject({ ok: false, errorCode: 'fixture_receipt' });
      expect(events).toEqual(['home-authorized', 'dispatch']);
      expect(inventoryResponses).toEqual([{ path: '/v1/machines/alice-machine', rows: 1 }]);
      const delivered = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
      expect(delivered.executionAuthorization?.binding).toMatchObject({ actionId: 'session.spawn_new',
        accountId: 'bob', custodianAccountId: 'bob', authentication: { kind: 'terminal', tokenEpoch: 7 } });
      expect(delivered.executionAuthorization?.managedFiniteWake?.target.controller)
        .toEqual({ machineId: 'alice-controller', installationId: 'controller-installation' });
      const authorization = delivered.executionAuthorization;
      if (!authorization?.managedFiniteWake) throw new Error('Expected the exact Home finite-wake hint');
      // The computer that wakes Bob's own Machine learns his sign-in, never an Account key.
      const controllerContext = openExternalActionRequesterAccountContextV1({ authorization,
        purpose: { kind: 'managed_finite_wake', target: authorization.managedFiniteWake.target },
        machineId: 'alice-controller', installationId: 'controller-installation', serverIdentityId: homeIdentityId,
        installationXWing: installationXWingFixture(target.controllerPrivateKey) });
      expect(Object.keys(controllerContext ?? {}).filter(key => key !== 'accountXWingPublicKey')).toEqual(['token']);
    });
  });

  it.each([
    { name: 'a Full computer', accountEnrolled: true, seal: 'full', sent: true },
    { name: 'a Restricted computer the Home calls Full', accountEnrolled: true, seal: 'restricted', sent: false },
    { name: 'a computer nothing confirms', accountEnrolled: true, seal: undefined, sent: false },
    { name: 'a computer nothing confirms, when only this computer knows the Account has its new keys', accountEnrolled: false, paired: true, seal: undefined, sent: false },
    { name: 'a computer paired before 0.3, while the Account waits for its new keys', accountEnrolled: false, seal: undefined, sent: true },
    { name: 'a sleeping computer its Full controller starts', accountEnrolled: true, seal: 'full', controllerSeal: 'full', sent: true },
    { name: 'a sleeping computer a Restricted controller starts', accountEnrolled: true, seal: 'full', controllerSeal: 'restricted', sent: false },
  ] as const)('sends the sign-in only to the person\'s confirmed computers: $name', async row => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-own-sign-in-' }, async () => {
      const controllerSeal = 'controllerSeal' in row ? row.controllerSeal : undefined;
      if ('paired' in row) expect(await signOwnInstallationBinding({ installation: await readOrCreateInstallationIdentity(), machineId: 'bob-computer',
        token: token('terminal'), homeServerIdentityId: homeIdentityId, recoverySecret: new Uint8Array(32).fill(23) })).toBe(true);
      const events: string[] = [];
      const target = await home('e2ee', events, { originalOwnAction: 'session.spawn_new', authenticationKind: 'terminal', custodianAccountId: 'bob',
        accountEnrolled: row.accountEnrolled, ownComputerSeals: { 'alice-machine': row.seal, 'alice-controller': controllerSeal },
        ...(controllerSeal ? { finiteWake: true, controllerCustodianAccountId: 'bob' } : {}) });
      const executor = createCliActionExecutorFromCredentials({ credentials: { token: token('terminal'), credentialProvenance: 'stored_session',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(23) } },
      externalActionClient: true, serverId: 'home', serverIdentityId: homeIdentityId, serverApiUrl: target.url,
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) } });
      const result = await executor.execute('session.spawn_new', SessionSpawnNewInputV2Schema.parse({ creationKey: 'own-sign-in',
        executionTarget: { serverId: homeIdentityId, machineId: 'alice-machine' }, directory: { kind: 'path', path: '/tmp' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } }),
      { surface: 'cli', authority: 'account_automation', actionRequestId: 'request-1' });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: row.sent ? 'fixture_receipt' : 'installation_key_unbound' });
      expect(events.includes('dispatch')).toBe(row.sent);
    });
  });

  it('refuses a controller-free target in the native finite-wake custody carrier', async () => {
    const events: string[] = [];
    const target = await home('plain', events, { finiteWake: true, accountOwnedFiniteWake: true, custodianAccountId: 'bob' });
    const result = await dispatchOriginalAccountAction({ actionId: 'projects.script.run',
      input: PROJECT_ACTION_INPUT_SCHEMAS_V1['projects.script.run'].parse({
        workspace: { serverId: 'home', workspaceId: 'workspace-1', machineId: 'alice-machine', rootPath: '/workspace' },
        selection: { kind: 'named', name: 'test' } }),
      requestId: 'request-1', target: { kind: 'machine', machineId: 'alice-machine' },
      credentials: { token: token(), encryption: null }, serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId });
    expect(result).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
    expect(target.readReceived()).toBeUndefined();
  });

  it.each(['bob', 'alice'] as const)('captures the same original finite root for a %s-owned guest and genuine Bob custody on its foreign controller', async guestCustodian => {
    const events: string[] = [];
    const inventoryResponses: Array<Readonly<{ path: string; rows: number }>> = [];
    const target = await home('plain', events, { finiteWake: true, custodianAccountId: guestCustodian,
      onInventoryResponse: (path, rows) => { inventoryResponses.push({ path, rows }); } });
    const credentials: StoredCredentials = { token: token(), encryption: null };
    const result = await dispatchOriginalAccountAction({ actionId: 'projects.script.run',
      input: PROJECT_ACTION_INPUT_SCHEMAS_V1['projects.script.run'].parse({
        workspace: { serverId: 'home', workspaceId: 'workspace-1', machineId: 'alice-machine', rootPath: '/workspace' },
        selection: { kind: 'named', name: 'test' } }),
      requestId: 'request-1', target: { kind: 'machine', machineId: 'alice-machine' }, credentials,
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId });
    expect(result).toMatchObject({ errorCode: 'fixture_receipt' });
    expect(inventoryResponses).toEqual([{ path: '/v1/machines/alice-machine', rows: 1 }]);
    const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    const authorization = received.executionAuthorization;
    expect(authorization?.binding).toMatchObject({ accountId: 'bob', custodianAccountId: guestCustodian,
      machineId: 'alice-machine', installationId: 'alice-installation', actionId: 'projects.script.run', requestId: 'request-1' });
    expect(authorization?.binding.requestEnvelopeDigest).toBe(computeExternalActionRequestEnvelopeDigestV1(received.envelope));
    expect(authorization?.managedFiniteWake?.requesterAccountContext?.installationId).toBe('controller-installation');
    if (!authorization?.managedFiniteWake) throw new Error('Expected the exact Home finite-wake hint');
    expect(openExternalActionRequesterAccountContextV1({ authorization,
      purpose: { kind: 'managed_finite_wake', target: authorization.managedFiniteWake.target },
      machineId: 'alice-controller', installationId: 'controller-installation', serverIdentityId: homeIdentityId,
      installationXWing: installationXWingFixture(target.controllerPrivateKey) }))
      .toEqual({ token: createOtherComputerSignInToken('bob', 'alice-controller') });
    expect(authorization.requesterAccountContext === undefined).toBe(guestCustodian === 'bob');
    if (guestCustodian === 'alice') expect(openExternalActionRequesterAccountContextV1({ authorization,
      purpose: { kind: 'external_action' }, machineId: 'alice-machine', installationId: 'alice-installation',
      serverIdentityId: homeIdentityId, installationXWing: installationXWingFixture(target.privateKey) })).toEqual({ token: tokenOnAliceMachine });
    expect(events).toContain('home-authorized');
    expect(JSON.stringify(received)).not.toContain(credentials.token);
  });

  it('retains own finite work without any managed hint, disclosure or private Box', async () => {
    const events: string[] = [];
    const target = await home('plain', events, { finiteAction: true, custodianAccountId: 'bob' });
    const result = await dispatchOriginalAccountAction({ actionId: 'projects.script.run',
      input: PROJECT_ACTION_INPUT_SCHEMAS_V1['projects.script.run'].parse({
        workspace: { serverId: 'home', workspaceId: 'workspace-1', machineId: 'alice-machine', rootPath: '/workspace' },
        selection: { kind: 'named', name: 'test' } }),
      requestId: 'request-1', target: { kind: 'machine', machineId: 'alice-machine' },
      credentials: { token: token(), encryption: null }, serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId, });
    expect(result).toMatchObject({ errorCode: 'fixture_receipt' });
    const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    expect(received.executionAuthorization?.binding).toMatchObject({ accountId: 'bob', custodianAccountId: 'bob' });
    expect(received.executionAuthorization?.managedFiniteWake).toBeUndefined();
    expect(received.executionAuthorization?.requesterAccountContext).toBeUndefined();
  });

  it('refuses legacy credentials that cannot establish required Machine admission', async () => {
    const events: string[] = [];
    const target = await home('plain', events, { custodianAccountId: 'bob' });
    const legacyToken = `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: 'bob' })).toString('base64url')}.signature`;
    const result = await dispatchOriginalAccountAction({ actionId: 'agents.models.list', input: {}, requestId: 'request-1',
      target: { kind: 'machine', machineId: 'alice-machine' }, credentials: { token: legacyToken, encryption: null },
      serverHttpBaseUrl: target.url, foreignTargetOnly: true });
    expect(result).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
    expect(target.readReceived()).toBeUndefined();
  });

  it.each(['plain', 'e2ee'] as const)('delivers a fresh cross-Account Stop from JSON CLI without disclosing a sign-in (%s)', async mode => {
    const events: string[] = [];
    const requestPaths: Array<string | undefined> = [];
    const actionId = 'localServices.actions.stopManaged' as const;
    const currentness = await createRequesterCurrentnessSocketHarness();
    const artifacts = fastify();
    registerAccountArtifactRoutes(artifacts, 'bob', { encryptionMode: mode });
    await artifacts.ready();
    const stopped = LocalServiceActionResultV1Schema.parse({ v: 1, requestId: 'stop-request',
      action: 'stop_managed', status: 'succeeded' });
    const credentials: StoredCredentials = { token: token(), encryption: mode === 'plain' ? null
      : { type: 'legacy', secret: new Uint8Array(32).fill(23) }, credentialProvenance: 'stored_session' };
    const target = await home(mode, events, { originalOwnAction: actionId, artifacts,
      ...(mode === 'e2ee' ? { sealCurrentness: await createAccountSealCurrentnessFixture(credentials, homeIdentityId) } : {}),
      onRequestPath: path => requestPaths.push(path),
      ownExecution: { ok: true, result: stopped } });
    const reviewed = LocalServiceActionRequestV1Schema.parse({ requestId: 'stop-request', action: 'stop_managed', target: {
      kind: 'managed_service', managedServiceId: 'moved-instance', machineId: 'alice-machine',
      workspaceId: 'worker-ref', cwd: '/worker/project', declaration: {
        workspaceRefId: 'worker-ref', selection: { kind: 'manifest', name: 'web' },
      },
    }, force: false, confirmationNonce: 'stop-confirmation' });
    const input = { ...reviewed, confirmationNonce: createLocalServiceActionConfirmationNonceV1(reviewed) };
    terminal.interactive = false;
    const output = captureConsoleText();
    try {
      await handleActionsCommand(['invoke', actionId, '--machine-id', 'alice-machine', '--request-id', 'request-1',
        '--input-json', JSON.stringify(input), '--yes', '--json'], {
        readCredentialsFn: async () => credentials,
        createExecutorFn: params => createCliActionExecutorFromCredentials({ ...params,
          serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId,
          actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1,
            actions: { [actionId]: { approvalRequiredSurfaces: ['cli'] } } }),
            getAccountSettings: () => ({ actionsSettingsV1: { v: 1,
              actions: { [actionId]: { approvalRequiredSurfaces: ['cli'] } } } }) } }),
      });
      const [approval, emitted] = output.lines.map(line => JSON.parse(line) as unknown);
      expect(output.lines, output.text()).toHaveLength(2);
      expect(approval).toMatchObject({ ok: true, data: { kind: 'approval_request_created', actionId } });
      expect(emitted, JSON.stringify(emitted)).toMatchObject({ ok: true, data: stopped });
      const received = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
      expect(received.executionAuthorization?.binding).toMatchObject({ actionId, accountId: 'bob',
        custodianAccountId: 'alice', machineId: 'alice-machine' });
      const opening = { authorization: received.executionAuthorization, machineId: 'alice-machine',
        installationId: 'alice-installation', serverIdentityId: homeIdentityId, installationXWing: installationXWingFixture(target.privateKey) };
      const codec = openManagedControllerActionCodecV1(opening);
      expect(codec).not.toBeNull();
      expect(openExternalActionRequesterAccountContextV1({ ...opening, purpose: { kind: 'external_action' } })).toBeNull();
      if (received.envelope.v === 2 && codec) expect(openExternalActionRequestV2({
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: received.envelope,
        binding: received.executionAuthorization!.binding, material: codec,
      })?.input).toEqual(input);
      else expect(received.envelope).toMatchObject({ v: 1, input });
      expect(terminal.prompts).toEqual([]);
      expect(events, JSON.stringify(requestPaths)).toEqual(['home-authorized', 'dispatch']);
      expect(JSON.stringify(received)).not.toContain(credentials.token);
    } finally { output.restore(); await currentness.close(); await artifacts.close(); }
  });

  it.each(['interactive', 'noninteractive', 'json'] as const)('delivers private custody from the CLI with no sign-in prompt (%s)', async answer => {
    const events: string[] = [];
    const target = await home('plain', events);
    terminal.interactive = answer !== 'noninteractive'; terminal.answer = 'no';
    const credentials: StoredCredentials = { token: token(), encryption: null, credentialProvenance: 'stored_session' };
    const output = captureConsoleText();
    try {
      await handleActionsCommand(['invoke', 'agents.models.list', '--machine-id', 'alice-machine', '--request-id', 'request-1',
        '--input-json', JSON.stringify(ownMachineInput), ...(answer === 'json' ? ['--json'] : [])], {
        readCredentialsFn: async () => credentials,
        createExecutorFn: params => createCliActionExecutorFromCredentials({ ...params,
          serverId: 'home', serverApiUrl: target.url, serverIdentityId: homeIdentityId,
          actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) } }),
      });
      expect(target.readReceived()).toBeDefined();
      expect(terminal.prompts).toEqual([]);
    } finally { output.restore(); }
  });

  it.each(['changed-root', 'terminal-human-upgrade'] as const)('withholds private custody for %s', async reason => {
    const events: string[] = [];
    const target = await home('plain', events, { mutateRoot: reason === 'changed-root' });
    const result = await dispatchOriginalAccountAction({ actionId: 'agents.models.list', input: ownMachineInput,
      requestId: 'request-1', target: { kind: 'machine', machineId: 'alice-machine' }, credentials: { token: token(reason === 'terminal-human-upgrade' ? 'terminal' : 'account'), encryption: null },
      serverHttpBaseUrl: target.url, serverIdentityId: homeIdentityId });
    expect(result.ok).toBe(false);
    expect(target.readReceived()).toBeUndefined();
  });
});


it.each([
  { custodianAccountId: 'alice', approved: false },
  { custodianAccountId: 'bob', approved: false },
  { custodianAccountId: 'bob', approved: true },
] as const)('carries CLI Session Delete through the original Action (custodian $custodianAccountId, approved $approved)', async ({ custodianAccountId, approved }) => {
  const events: string[] = [];
  const target = await home('plain', events, { custodianAccountId, originalOwnAction: 'session.delete',
    authenticationKind: 'terminal', ownExecution: { ok: true, result: { success: true } } });
  const { createCliMachineActionTransport } = await import('@/session/actions/cliActionDeps/machineTransport');
  const raw = vi.spyOn(machineRpc, 'callExactMachineRpc').mockRejectedValue(
    Object.assign(new Error('Legacy Delete has no requester custody'), { code: 'project_setup_operation_unavailable' }));
  const transport = createCliMachineActionTransport({ credentials: { token: token('terminal'), encryption: null,
    credentialProvenance: 'stored_session' }, serverId: 'home', serverIdentityId: homeIdentityId, serverHttpBaseUrl: target.url });
  const input = { sessionId: 'guest-own-session' };
  const approval = { actionId: 'session.delete' as const, requestId: 'request-1',
    inputDigest: computeActionInputApprovalDigestV1('session.delete', input),
    reviewDigest: computeActionReviewDigestV1('session.delete', { actionArgs: input, preview: input }) };
  await expect(transport.callMachineAction({ machineId: 'alice-machine', method: 'session.delete', request: input,
    effectActionId: 'session.delete', exactMachine: true,
    authorization: { kind: 'session.write', sessionId: input.sessionId },
    context: { surface: 'cli', authority: approved ? 'present_user' : 'account_automation', serverId: 'home', serverIdentityId: homeIdentityId,
      actionRequestId: 'request-1', actionCaller: { kind: 'host' },
      ...(approved ? { presentUserApproval: approval } : {}) } })).resolves.toEqual({ success: true });
  expect(raw).not.toHaveBeenCalled();
  if (custodianAccountId === 'alice' || approved) {
    expect(events).toEqual(['home-authorized', 'dispatch']);
    const delivered = ExternalActionExecutionAuthorizationRequestV1Schema.parse(target.readReceived());
    expect(delivered.executionAuthorization?.binding).toMatchObject({ actionId: 'session.delete', accountId: 'bob', custodianAccountId });
    expect(delivered.envelope).toMatchObject({ input });
    if (approved) {
      expect(openExternalActionRequesterAccountContextV1({ authorization: delivered.executionAuthorization,
        installationXWing: installationXWingFixture(target.privateKey), purpose: { kind: 'external_action' }, machineId: 'alice-machine',
        installationId: 'alice-installation', serverIdentityId: homeIdentityId, includeInvocation: true }))
        .toMatchObject({ invocation: { surface: 'cli', authority: 'present_user',
          presentUserConfirmation: { ...approval, accountId: 'bob', serverId: homeIdentityId,
            target: { kind: 'machine', machineId: 'alice-machine' } } } });
    }
  } else {
    expect(events).toEqual(['dispatch']);
    expect(ExternalActionRequestEnvelopeSchema.parse(target.readReceived())).toMatchObject({ input });
  }
});
