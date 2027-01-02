import { installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { Server } from 'socket.io';
import { io as connectSocket } from 'socket.io-client';
import tweetnacl from 'tweetnacl';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { SharedSavedSecretMutationOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { API_TOKEN_FULL_GRANT_V1, AutomationStoredWorkflowDefinitionRecipeV2Schema, WorkflowDefinitionV1Schema, createActionExecutor, signAccountContentKeyBindingV1, type ApiTokenGrantV1 } from '@happier-dev/protocol';
import { connect as connectSdk } from '@happier-dev/sdk';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { openExternalActionResponseV2, sealLimitedApiTokenRequestV1 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { REVIEW_GET_ACTION_ID_V1, REVIEW_NEW_ROUND_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_STATUS_GET_ACTION_ID_V1, SESSION_TRANSCRIPT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ArtifactBodyEnvelopeV1StoredSchema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { openReviewArtifactV1, ReviewArtifactHeaderV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewGetResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, AccountApiTokenEncryptionAccessResponseV1Schema } from '@happier-dev/protocol/auth/accountApiTokens';
import { formatAccountApiTokenCredentialV1, parseAccountApiTokenCredentialV1 } from '@happier-dev/protocol/auth/accountApiTokenCredentialV1';
import { SESSION_DETAIL_EMBED_RECIPIENT_HEADER } from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import { createApiTokenEmbedSessionRecipientV1, wrapApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { createAccountPqEnrollmentSigningInput, createAccountPqPossessionSigningInput } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createRemoteAssistantConsentProofV2 } from '@happier-dev/protocol/crypto/remoteAssistantConsentProof';
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { withApiTokenApprovalSettingsV1 } from '@happier-dev/protocol/auth/apiTokenChildStatementV1';
import { buildEmbedParentGrantV1, EmbedConfigV1Schema, type EmbedConfigV1, type EmbedCredentialV1 } from '@happier-dev/protocol/embed';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1, deriveLimitedApiTokenSecretV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, deriveAccountXWingDraft11PublicKey, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createSessionOwnerMetadataV1, encodeSessionOwnerMetadataEnvelopeV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { nameSessionInOwnerMetadataV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { sealMachineInstallationKeySelfBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { deriveApiTokenPermissionKeyHashV1, readUnverifiedEmbedSessionRecipientBindingV2, renewEmbedSessionRecipientBindingV2, signEmbedSessionRecipientBindingV2, type EmbedSessionRecipientBindingV2 } from '@happier-dev/protocol/embed/embedSessionRecipientBindingV2';
import { sealSessionEmbedRecipientEnvelopeV1 } from '@happier-dev/protocol/sessions/encryption/prepareSessionDataKeyEnvelopeItemV1';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { UiActionDispatchRequestV1Schema } from '@happier-dev/protocol/actions/clientDispatchV1';
import { PROJECT_SOURCE_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/projectSourcesActionIdsV1';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import type { ActionExecuteResult } from '@happier-dev/protocol';
import type { Fastify as AppFastify } from '../../../../server/sources/app/api/types';
import { createLightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { prepareCurrentE2eeAccountApiTokenLabel, preparePlainAccountApiTokenLabel } from '../../../../server/sources/testkit/privateLabelFixture';
import { createReadyMachineContentRootSlot } from '../../../../server/sources/testkit/rotatedAccount';
import { db } from '../../../../server/sources/storage/db';
import { inTx } from '../../../../server/sources/storage/inTx';
import { admitAccountPqEnrollmentInTx } from '../../../../server/sources/app/encryption/accountContentKeyAdmission';
import { createPresentUserSessionAccessAuthentication } from '../../../../server/sources/app/session/access/sessionAccessAuthentication.testkit';
import { mutateSessionMessageReplyInTx } from '../../../../server/sources/app/session/messages/sessionMessageReply';
import { materializeNextPendingMessage, resolveAcceptedPendingDelivery, settlePendingInputAdmission } from '../../../../server/sources/app/session/pending/pendingMessageService';
import { applySessionTurnMutation } from '../../../../server/sources/app/session/sessionWriteService';
import { auth } from '../../../../server/sources/app/auth/auth';
import { getOrCreateServerIdentityId } from '../../../../server/sources/app/serverIdentity/serverIdentity';
import { enableAuthentication } from '../../../../server/sources/app/api/utils/enableAuthentication';
import { sessionRoutes } from '../../../../server/sources/app/api/routes/session/sessionRoutes';
import { sessionPendingRoutes } from '../../../../server/sources/app/api/routes/session/pendingRoutes';
import { executeApprovalProfileArtifactChangeV1, type ApprovalProfileArtifactChangeV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import type { ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { evaluateApiTokenGrantV1, materializeApiTokenApprovalProfileGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { artifactsRoutes } from '../../../../server/sources/app/api/routes/artifacts/artifactsRoutes';
import { registerSavedSecretResourceRoutes } from '../../../../server/sources/app/api/routes/account/registerSavedSecretResourceRoutes';
import { registerPrivateLabelRecipientCensusRoute } from '../../../../server/sources/app/api/routes/account/registerPrivateLabelRecipientCensusRoute';
import { homeDomainActionPathForMethod } from '../../../../server/sources/app/api/routes/actions/homeDomainActionRoute';
import { registerPluginAccountSettingsRoutes } from '../../../../server/sources/app/api/routes/account/registerPluginAccountSettingsRoutes';
import { registerPluginAvailabilityRoutes } from '../../../../server/sources/app/plugins/availability/routes';
import { registerProjectAccountRowRoutes } from '../../../../server/sources/app/api/routes/projects/registerProjectAccountRowRoutes';
import { registerAccountEncryptionRoutes } from '../../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAccountProfileRoute } from '../../../../server/sources/app/api/routes/account/registerAccountProfileRoute';
import { registerApiTokenIntrospectionRoute } from '../../../../server/sources/app/api/routes/auth/registerApiTokenIntrospectionRoute';
import { registerAccountApiTokenManagementRoutes } from '../../../../server/sources/app/api/routes/auth/registerAccountApiTokenManagementRoutes';
import { machinesRoutes } from '../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { ACP_CATALOG_ACCOUNT_ROW_KEY_V1, AcpCatalogRecordV1Schema, sealAcpCatalogContentV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { projectSessionSpawnNewActionAuthoringInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { admitEmbedCredential } from '../../../../ui/sources/embed/credential/admitEmbedCredential';
import { buildEmbedSessionSpawnInput } from '../../../../ui/sources/embed/runtime/buildEmbedSessionSpawnInput';
import { executeApiTokenAction } from '../../../../ui/sources/sync/ops/actions/apiTokenActionTransport';
import { createCustomAcpAdmittedRuntimeFixture } from '@/plugins/testkit/customAcp';
import { registerConfiguredAgentRowsRoutes } from '../../../../server/sources/app/account/agents/registerConfiguredAgentRowsRoutes';
import { registerAccountSettingsRoutes } from '../../../../server/sources/app/api/routes/account/registerAccountSettingsRoutes';
import { registerPromptLibraryRoutes } from '../../../../server/sources/app/account/prompts/registerPromptLibraryRoutes';
import { registerConnectedAccountConfigurationRowsRoutes } from '../../../../server/sources/app/account/connectedAccounts/registerConfigurationRowsRoutes';
import { registerReviewHumanRoutes } from '../../../../server/sources/app/reviews/reviewHumanRoutes';
import { registerWorkflowRunStorageRoutes } from '../../../../server/sources/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { registerAutomationV3Routes } from '../../../../server/sources/app/api/routes/automations/registerAutomationV3Routes';
import { registerAutomationActionIndexRoutes } from '../../../../server/sources/app/api/routes/automations/registerAutomationActionIndexRoutes';
import { registerRemoteMcpRoutes } from '../../../../server/sources/app/api/routes/mcp/registerRemoteMcpRoutes';
import { remoteMcpTestRequest } from '../../../../server/sources/app/api/routes/mcp/remoteMcpTestWire';
import { registerExternalActionRoutes } from '../../../../server/sources/app/api/routes/actions/registerExternalActionRoutes';
import { createExternalActionDaemonDispatcher, EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, resolveCommittedExternalActionInputMachine } from '../../../../server/sources/app/api/socket/externalActionDispatcher';
import { rpcHandler } from '../../../../server/sources/app/api/socket/rpcHandler';
import { machineUpdateHandler } from '../../../../server/sources/app/api/socket/machineUpdateHandler';
import { buildRpcMethodRoom } from '../../../../server/sources/app/api/socket/rpc/rpcMethodRoom';
import { qualifyCurrentAccountStoredContentSocket } from '../../../../server/sources/app/api/testkit/accountStoredContentCompatibility';
import { assertAccountContentKeysAvailable } from '@/api/encryption/resourceDataKey';
import { encrypt } from '@/api/encryption';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import type { RpcHandler } from '@/api/rpc/types';
import { createAccountServerPatEncryptionAccessReader } from '@/daemon/auth/accountServerPatEncryptionAccess';
import { createAccountServerPatIntrospector } from '@/daemon/auth/accountServerPatIntrospector';
import { createDaemonPatVerifier } from '@/daemon/auth/daemonPatVerifier';
import { registerDaemonExternalActionRoute } from './registerDaemonExternalActionRoute';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { createAccountArtifactStore, createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { ApiMachineClient } from '@/api/apiMachine';
import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { configuration, reloadConfiguration } from '@/configuration';
import * as installationIdentity from '@/daemon/identity/store';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { ensureLocalMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { resolveExistingSessionAttachContext } from '@/daemon/sessionEncryption/resolveExistingSessionAttachContext';
import { activatePendingInactiveSession, type PendingSessionResumePort } from '@/daemon/sessions/activatePendingInactiveSession';
import { createDaemonShutdownCancellationDomains } from '@/daemon/startup/shutdownCancellationDomains';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { deriveConnectedServiceRunMaterializeToken } from '@/daemon/connectedServices/runs/capabilityToken';
import { writeDaemonState, writeStoredCredentialsForServerId, type StoredCredentials } from '@/persistence';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { registerExternalActionRpcHandler } from '@/rpc/handlers/externalAction';
import { createManagedSessionDirectories, isManagedSessionDirectoryPath } from '@/session/creation/managedSessionDirectories';
import { prepareSessionCreationTarget } from '@/session/creation/prepareSessionCreationTarget';
import { registerSessionCreationTargetPreparationRpc } from '@/session/creation/registerSessionCreationTargetPreparationRpc';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { writeExecutableScript } from '@/capabilities/probes/agentModelsProbe.testkit';
import { registerCapabilitiesHandlers } from '@/rpc/handlers/capabilities';
import { createExecutionRunAccountSettingsSnapshotResolver } from '@/api/machine/resolveExecutionRunAccountSettingsSnapshot';
import { registerExecutionRunRpcHandlers } from '@/rpc/handlers/executionRuns/registerExecutionRunRpcHandlers';
import { createCredentialedWorkflowAcceptedAuthorizationCurrentness, createProductionDaemonWorkflowRuntime } from '@/daemon/workflows/daemonRuntime';
import { resolveAutomationWorkerAccountEncryption } from '@/plugins/runtime/automations/automationAccountCurrentness';
import { createWorkflowRunMachineTransport } from '@/daemon/workflows/workflowMachineTransport';
import { createAutomationClaimClient } from '@/daemon/automation/automationClaimClient';
import { executeClaimedRun } from '@/daemon/automation/automationRunExecutor';
import { signPluginInstallationPublisherHeader } from '@/plugins/installations/publisherProof';
import { WORKFLOW_RUN_GET_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createExecutionRunRpcApprovalDeps } from '@/rpc/handlers/executionRuns/createExecutionRunRpcApprovalDeps';
import { prepareRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { createTestExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/testkit';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { registerDaemonMachineVitalsRpcHandlers } from '@/rpc/handlers/daemonMachineVitals';
import { createMachineVitalsSampler } from '@/daemon/vitals/createMachineVitalsSampler';
import { createMinuteHistoryStore } from '@/daemon/vitals/history/minuteHistoryStore';
import { createLinuxMachineVitalsReader } from '@/daemon/vitals/readers/linux';
import { createLinuxVitalsFixture } from '@/daemon/vitals/readers/linux.testkit';
import { MachineResourcesPolicyV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { getOrCreateSessionByTag } from '@/session/transport/http/sessionsHttp';
import { sealSessionMessageContent } from '@/session/transport/encryption/sessionStoredContentCodec';
import { readCliInstalledActiveAccountKeys } from '@/api/client/accountModeAdmission';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { updateAccountSettingsV2WithRetry } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createLocalScmRepositoryFixture } from '@/testkit/scm/scmBackendContractFixtures';
import { createDaemonApprovalExecutionOriginCurrentnessFromCredentials, createDaemonExternalActionTargetResolver } from './daemonExternalActionTargetResolver';
import { createDaemonExternalActionContributedApprovalReplay, createDaemonExternalActionContributedDefinitionLister, createDaemonExternalActionContributedInvoker } from './createDaemonExternalActionContributedInvoker';
import { createDaemonExternalActionExecution } from './execution';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { createInstalledAccountActionCustody, projectInstalledAccountEncryption } from './installedAccountEncryption';
import { createSignedRootActionApprovalAcknowledgement } from './signedRootActionApproval';
import { executeSpawnSessionRequest } from '@/daemon/startup/executeSpawnSessionRequest';
import { ApiClient } from '@/api/api';
import type { SpawnSessionOptions, SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { createExternalActionRuntime } from './externalActionRuntime.testkit';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

vi.mock('node:fs/promises', async importOriginal => {
  const filesystem = await importOriginal<typeof import('node:fs/promises')>();
  return { ...filesystem,
    // The test runner can be inside the jobs slice without access to a systemd user bus.
    readFile: ((...args: Parameters<typeof filesystem.readFile>) => String(args[0]) === '/proc/self/cgroup'
      ? Promise.resolve('0::/user.slice\n') : filesystem.readFile(...args)) as typeof filesystem.readFile };
});

// Replace the external Agent program. The Run owner processes its normal structured reply.
const FINDING_TITLE = 'Validate input before saving';
const SECOND_FINDING_TITLE = 'Keep the earlier result';
type ReviewWorkflowExpectation = { state: 'succeeded' } | { state: 'failed'; reason?: string; settledTerminalCustody?: true };
let completedReviewTurns = 0;
let remainingReviewReplies: (string | null)[] | undefined;
vi.mock('@/agent/runtime/bridges/executionRun/createExecutionRunBridgeRuntime', () => ({
  createExecutionRunBridgeRuntime: () => {
    const runtime = createTestExecutionRunHostRuntime({ onWaitForTurnCompletion: async () => {} });
    return { ...runtime, async deliverInput(...args: Parameters<typeof runtime.deliverInput>) {
      completedReviewTurns++;
      const title = remainingReviewReplies?.shift() ?? (remainingReviewReplies ? null : FINDING_TITLE);
      if (title === null) throw new Error('Agent stopped before sending a reply');
      runtime.emitMessage({ type: 'model-output', fullText: JSON.stringify({
        reviewOutcome: 'complete', summary: 'Check the input.', overviewMarkdown: 'Check the input.',
        findings: [{ id: 'validate-input', title, severity: 'high', category: 'correctness', summary: 'Reject invalid input.' }],
        questions: [], assumptions: [],
      }) });
      return runtime.deliverInput(...args);
    } };
  },
}));

beforeEach(() => { vi.spyOn(installationIdentity, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const MESSAGE_CANARY = 'canary-session-message-7c2e';
const TITLE_CANARY = 'canary-session-title-91fa';
const ARTIFACT_CANARY = 'canary-artifact-40bd';
const APP_CANARY = 'canary-open-app-hit-2d6e';
const canaries = [MESSAGE_CANARY, TITLE_CANARY, ARTIFACT_CANARY, APP_CANARY] as const;
const embedConfig = EmbedConfigV1Schema.parse({ v: 1, ui: { attachments: false }, newChat: { enabled: true },
  organization: { folderId: null, tagIds: [] }, style: null });
const sessionReaders = ['session.transcript.get', 'session.messages.recent.get', 'session.history.get', 'session.events.get'] as const;

const unmounted = <T>(name: string): T => {
  const unavailable = () => { throw new Error(`Unexpected daemon capability: ${name}`); };
  return new Proxy(unavailable, { get: unavailable }) as T;
};

async function createEncryptedAccount(seed: number) {
  const machineKey = new Uint8Array(32).fill(seed);
  const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
  const recoverySecret = new Uint8Array(32).fill(seed + 1);
  const signing = tweetnacl.sign.keyPair.fromSeed(recoverySecret);
  const { id } = await db.account.create({ data: { encryptionMode: 'e2ee',
    publicKey: Buffer.from(signing.publicKey).toString('hex'), contentPublicKey: publicKey,
    contentPublicKeySig: signAccountContentKeyBindingV1({ accountSigningSecretKey: signing.secretKey, contentPublicKey: publicKey }) } });
  // Signed-in apps enroll the Account's current keys; connecting an assistant needs them.
  const contentRoot = deriveAccountContentRootV2(recoverySecret);
  const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
  const prepared = await inTx(tx => admitAccountPqEnrollmentInTx(tx, id, { operation: 'prepare_pq_enrollment' }));
  if (prepared.status !== 'ready') throw new Error('Account key enrollment was not prepared');
  const encode = (value: Uint8Array) => encodeBase64(value, 'base64url');
  const binding = { v: 1 as const, homeId: await getOrCreateServerIdentityId(), accountId: id, ed25519Pk: prepared.ed25519Pk,
    predecessorInstallations: prepared.predecessorInstallations,
    mlDsa65Pk: encode(await deriveAccountMlDsa65PublicKey(signingSeed)),
    xWingDraft11Pk: encode(await deriveAccountXWingDraft11PublicKey(contentRoot)) };
  const possessionSignature = encode(await signAccountMlDsa65(createAccountPqPossessionSigningInput(binding), signingSeed, randomBytes));
  const enrolled = await inTx(tx => admitAccountPqEnrollmentInTx(tx, id, { operation: 'enroll_pq',
    mlDsa65Pk: binding.mlDsa65Pk, xWingDraft11Pk: binding.xWingDraft11Pk, possessionSignature,
    incumbentSignature: encode(tweetnacl.sign.detached(createAccountPqEnrollmentSigningInput(binding), signing.secretKey)) }));
  if (enrolled.status !== 'enrolled') throw new Error('Account keys were not enrolled');
  const token = await auth.createToken(id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
  return { id, token, encryption: { type: 'dataKey' as const, machineKey, publicKey, contentRoot } };
}

type PermittedTokenChange = Readonly<{
  /** What the token may do. Without it, it reads and sends to the fixture's one Session. */
  grant?: ApiTokenGrantV1;
  /** The token is an Embed with this configuration. */
  embedConfig?: EmbedConfigV1;
  /** The person's statement, before it is signed. */
  statement?: (payload: EmbedSessionRecipientBindingV2) => EmbedSessionRecipientBindingV2;
  /** The person's content key when the token was made, if they replaced their recovery key since. */
  previousContentRoot?: Uint8Array;
  /** What Home stores after the token was made. */
  stored?: (binding: string, tokenId: string) => Promise<void>;
  issued?: (token: string, tokenId: string) => void;
  replayFirstReviewStart?: true;
  /** The key the token receives for the Session. */
  sessionKey?: Uint8Array;
  additionalSessionKeys?: ReadonlyMap<string, Uint8Array>;
}>;

async function createPlainAccount() {
  const { id } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
  const token = await auth.createToken(id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
  return { id, token, encryption: null };
}

type ReaderAccount = Awaited<ReturnType<typeof createEncryptedAccount | typeof createPlainAccount>>;

type PatSelfExchange = Readonly<{ status: number; body: unknown; homeStatus: number; homeBody: unknown }>;
type DaemonWrappingObservation = Readonly<{
  onWrapping: (response: PatSelfExchange) => void;
  onAction: () => void;
}>;

type StartedSession = Readonly<{ sessionId: string; permissionMode?: string; directory: string; rules?: object }>;

// Real OAuth, Home admission and routes, the daemon's own packet handler, Action
// factory and key opening. The installed sign-in holds this computer's keys, as the
// running daemon's does, and no test code writes an answer of the Home or daemon.
async function withRemoteAssistantHome(run: (home: Readonly<{
  serverId: string; accountId: string; token: string; machineId: string; sessionId: string; artifactId: string;
  /** `encryptedContent` is the person's choice to let this assistant read what this computer can open. */
  connect: (token: string, encryptedContent?: true | Awaited<ReturnType<typeof createEncryptedAccount>>, grant?: ApiTokenGrantV1) => Promise<(actionId: string, input: object, target?: object, toolName?: string) => Promise<string>>;
  own: (actionId: string, input: object) => Promise<ActionExecuteResult>;
  /** The person's own `happier` command, already confirmed, with this computer's sign-in or an Account sign-in. */
  command: (actionId: string, input: object, signIn?: 'account') => Promise<ActionExecuteResult>;
  requireApproval: (actionId: string, surfaces?: readonly ('mcp' | 'api')[]) => Promise<void>;
  /** The person saves an encrypted Workflow for this computer. */
  saveWorkflow: () => Promise<string>;
  seedConfiguredAgent: (record: ReturnType<typeof AcpCatalogRecordV1Schema.parse>, person?: ReaderAccount) => Promise<void>;
  seedSavedSecret: (person?: ReaderAccount) => Promise<{ resourceId: string; revision: number }>;
  pluginRuns: () => number;
  finishReviewWorkflow: (runId: string, outcome?: ReviewWorkflowExpectation) => Promise<void>;
  /** Opens the person's app, which answers Actions with its own keys. Returns the Actions that reach it. */
  openApp: (answers: Readonly<Record<string, object>>) => string[];
  executed: string[];
  sdk: (credential: 'encrypted' | 'keyless' | 'limited', person?: Awaited<ReturnType<typeof createEncryptedAccount>>) => Promise<ReturnType<typeof connectSdk>>;
  /** A limited token its person made for this Session. `alter` changes what the person signed or what Home stores. */
  permittedSdk: (alter?: PermittedTokenChange) => Promise<ReturnType<typeof connectSdk>>;
  plainSdk: (person: ReaderAccount, grant?: ApiTokenGrantV1, issued?: (reconnect: () => ReturnType<typeof connectSdk>) => void, config?: typeof embedConfig) => Promise<ReturnType<typeof connectSdk>>;
  addEncryptedSession: (title: string, key: Uint8Array, active: boolean, machineId?: string, agentState?: object) => Promise<string>;
  mountAdditionalComputer: (person?: ReaderAccount) => Promise<{ machineId: string; disconnect: () => void;
    finishReviewWorkflow?: (runId: string, outcome?: ReviewWorkflowExpectation) => Promise<void> }>;
  shareSessionWith: (person: ReaderAccount, mode: 'plain' | 'e2ee') => Promise<{ sessionId: string; withdraw: () => Promise<void> }>;
  /** A client that signs in with exactly this token. */
  connectToken: (token: string, viaDaemon?: DaemonWrappingObservation) => ReturnType<typeof connectSdk>;
  /** The visitor's page: it knows its own key and what the host's backend passed on, nothing else. */
  openPage: () => Promise<Readonly<{ embedPublicKey: string; open: (sealed: string) => Uint8Array;
    /** Calls the owner's computer the way the page does, with the proof it received. */
    connect: (credential: EmbedCredentialV1) => ReturnType<typeof connectSdk>;
    start: (credential: EmbedCredentialV1) => Promise<ActionExecuteResult>;
    executeExisting: (credential: EmbedCredentialV1, actionId: ActionId, input: object) => Promise<ActionExecuteResult | null>;
    /** Puts a message for the fixture's Session in Home's queue. */
    send: (credential: EmbedCredentialV1, text: string, sessionId?: string) => Promise<Readonly<{ localId: string; status: number; body: string }>>;
    /** Why Home says that message still waits. */
    readHold: (credential: EmbedCredentialV1, localId: string) => Promise<string | undefined> }>>;
  /** The Session's person asks for the start of a waiting message in their own app. */
  askForStart: (localId: string) => Promise<void>;
  /** This computer registers its key, which its person's sign-ins then recognize. */
  registerComputerKey: () => Promise<void>;
  /** The person changes an approval profile from their own sign-in. */
  changeProfile: (change: ApprovalProfileArtifactChangeV1) => Promise<ReadableApprovalProfileV1>;
  /** Sessions this computer really started. */
  started: readonly StartedSession[];
  /** From now on a start here runs this computer's own launch, which stops where the Session's process would begin. */
  useOwnLaunch: () => void;
  /** The daemon starts again: its memory is empty and it reads its Account's settings first. */
  restartDaemon: () => Promise<void>;
  /** This computer's own launch of a request, up to that point. */
  launch: (options: SpawnSessionOptions) => Promise<Readonly<{ reachedProcess: boolean; result: SpawnSessionResult }>>;
  /** This computer signs in as itself and holds the Account's current key, as it does before it can start a Session. */
  readyToStart: () => Promise<void>;
  mountSessionRunner: (options?: { acceptInput: true }) => Promise<void>;
  /** Records the background Runs this computer is asked to start. Only the process that runs them is replaced. */
  recordBackgroundRuns: () => unknown[];
  /** This computer measures itself. Only the operating system's own files are replaced. */
  measureComputer: () => Promise<void>;
  /** `expected` is what this computer answers when Home asks it to start the Session for this message. */
  activateWaitingInput: (localId: string, expected?: object,
    other?: Readonly<{ sessionId: string; spawnSession: PendingSessionResumePort }>) => Promise<void>;
  /** The Session's process ends. With `byPerson`, its person stopped it and expects it to stay stopped. */
  endSession: (byPerson?: true) => Promise<void>;
  finishSessionInput: (localId: string, waitsForReply?: boolean) => Promise<void>;
  readSessionActive: () => Promise<boolean | undefined>;
  readFilteredPage: (bearer: string, input: object) => Promise<{ statusCode: number; body: string }>;
  /** Calls Home's Action route with a bearer, as an API token caller does. */
  callHome: (bearer: string, actionId: string, input: object) => Promise<string>;
  /** What the person's app does when they add a computer: it signs the token's statement again with the same rules. */
  signWithAnotherComputer: (tokenId: string) => Promise<void>;
  readSessionDetailAsBearer: (bearer: string, path: string) => Promise<{ statusCode: number }>;
  readReview: (reviewId: string) => Promise<ReturnType<typeof openReviewArtifactV1>>;
}>) => Promise<void>, { reviewWorkspace, startsSessions, anonymousSessionKey, reviewAgents, onRequest, onStatusProjection }: Readonly<{
  reviewWorkspace?: string;
  reviewAgents?: true;
  startsSessions?: true;
  anonymousSessionKey?: true;
  onRequest?: (request: { url: string; bearer: boolean; embedRecipient: boolean; method: string }) => void;
  onStatusProjection?: (dataEncryptionKey: unknown, accessKey: unknown) => void;
}> = {}) {
  let reviewDaemon: ReturnType<typeof createDaemonControlApp> | undefined;
  const disposeReviewRunHandlers: Array<() => Promise<void>> = [];
  const serverIdentityId = 'srv_mcp_session';
  const sqlite = await createLightSqliteHarness({ tempDirPrefix: 'mcp-session-', initAuth: true, initEncrypt: true,
    env: { HAPPIER_SERVER_IDENTITY_ID: serverIdentityId, HAPPIER_PUBLIC_SERVER_URL: 'https://home.happier.example',
      AUTH_REQUIRED_LOGIN_PROVIDERS: '', AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
  const app = fastify();
  if (onRequest) app.addHook('onRequest', async (request) => {
    onRequest({ url: request.url, bearer: request.headers.authorization !== undefined,
      embedRecipient: request.headers[SESSION_DETAIL_EMBED_RECIPIENT_HEADER] === '1', method: request.method });
  });
  if (onStatusProjection) app.addHook('onSend', async (request, reply, payload) => {
    if (reply.statusCode === 200 && request.url.startsWith('/v2/sessions/')
      && request.url.endsWith('?projection=status') && typeof payload === 'string') {
      const body: { session?: { dataEncryptionKey?: unknown }; accessKey?: unknown } = JSON.parse(payload);
      onStatusProjection(body.session?.dataEncryptionKey, body.accessKey);
    }
    return payload;
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
  // A Session whose process ended has nobody present.
  typed.resolveCurrentSessionMachine = async address => (await db.session.findUnique({ where: { id: address.sessionId }, select: { active: true } }))?.active
    ? await resolveCommittedExternalActionInputMachine(address) : null;
  // No runner process holds a socket here, so the placement Home committed stands in for its presence.
  typed.resolveCurrentSessionMachines = async ({ sessionIds }) => new Map((await db.session.findMany({ where: { id: { in: [...sessionIds] } },
    select: { id: true, runtimeMachineTarget: true } })).flatMap(({ id, runtimeMachineTarget: at }) =>
    at && typeof at === 'object' && 'machineId' in at && typeof at.machineId === 'string' ? [[id, at.machineId] as const] : []));
  enableAuthentication(typed);
  const socketPath = '/v1/updates';
  const io = new Server({ transports: ['websocket', 'polling'], path: socketPath });
  io.attach(app.server);
  const approvalAcknowledgement = createSignedRootActionApprovalAcknowledgement();
  // Captures read the checkout through the daemon's own Git backend.
  const pluginRuntimeController = reviewWorkspace ? pluginReloadController : createPluginReloadController();
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_EXPERIMENTAL_EXECUTION_RUNS',
    'HAPPIER_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_CODEX_PATH']);
  let gitRuntime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
  let daemon: ReturnType<typeof connectSocket> | undefined;
  const additionalDaemons: ReturnType<typeof connectSocket>[] = [];
  let restoreHttp: (() => void) | undefined;
  let patIngress: ReturnType<typeof fastify> | undefined;
  try {
    const account = await createEncryptedAccount(17);
    // The computer holds a terminal sign-in; the person connects from an app sign-in.
    const installed = { encryption: account.encryption, token: await auth.createToken(account.id, undefined, {
      kind: 'terminal', authority: 'account_automation', signIn: 'new' }) };
    io.use(async (socket, next) => {
      const verified = await auth.verifyTokenForRoute(socket.handshake.auth.token);
      if (!verified) return next(new Error('invalid_token'));
      socket.data.userId = verified.userId;
      socket.data.authTokenKind = verified.authTokenKind;
      socket.data.authAuthority = verified.authority;
      socket.data.authTokenAuthenticationEvidence = verified.authenticationEvidence;
      next();
    });
    const machineId = randomUUID();
    const installationId = randomUUID();
    const installation = installationKeyPairFixture();
    const installationRecord = { version: 1 as const, installationId, createdAt: 1,
      publicKey: encodeBase64(installation.ed25519PublicKey, 'base64url'), privateKey: encodeBase64(installation.secretKey, 'base64url') };
    await db.machine.create({ data: { id: machineId, accountId: account.id, installationId,
      installationPublicKey: Buffer.from(installation.ed25519PublicKey), installationMlDsa65PublicKey: Buffer.from(installation.publicKey), installationXWingPublicKey: installationXWingPublicKeyFixture(Buffer.from(installation.publicKey)), metadata: 'opaque', active: true,
      operationProtocolCapabilitiesRevision: 1,
      operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] },
        sessionInputAdmission: { protocolVersions: [1, 2] }, sessionMessageReply: { protocolVersions: [1] } } } });
    const metadata = { machineId, path: reviewWorkspace ?? '/workspace', host: 'own', homeDir: '/home/own', permissionMode: 'default',
      flavor: 'claude', claudeSessionId: 'native-conversation',
      summary: { text: TITLE_CANARY, updatedAt: 1 } };
    const owner = createSessionOwnerMetadataV1({ metadata });
    if (!owner.ok) throw new Error('Canonical owner metadata fixture refused');
    const sessionKey = new Uint8Array(32).fill(24);
    const sessionId = randomUUID();
    const ownerMetadataIdentity = nameSessionInOwnerMetadataV1(sessionId, sessionKey);
    const session = await db.session.create({ data: { id: sessionId, accountId: account.id, tag: randomUUID(), encryptionMode: 'e2ee', metadataLayoutVersion: 1,
      metadata: encodeBase64(encrypt(sessionKey, 'dataKey', projectSessionSharedMetadataV1({ metadata }))),
      ownerMetadata: encodeSessionOwnerMetadataEnvelopeV1(sealSessionOwnerMetadataEnvelopeV1({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        material: { type: 'dataKey', machineKey: account.encryption.machineKey },
        ownerMetadata: { ...owner.ownerMetadata, ...ownerMetadataIdentity }, randomBytes: tweetnacl.randomBytes })),
      seq: 1, active: true, lastActiveAt: new Date() } });
    const encryptedDataKey = anonymousSessionKey
      ? sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey: sessionKey,
        recipientPublicKey: account.encryption.publicKey, randomBytes: tweetnacl.randomBytes })
      : sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'self', dataKey: sessionKey,
        contentRoot: account.encryption.contentRoot, randomBytes: tweetnacl.randomBytes });
    await db.sessionDataKeyEnvelope.create({ data: { sessionId: session.id, recipientAccountId: account.id, encryptedDataKey } });
    await db.accessKey.create({ data: { accountId: account.id, machineId, sessionId: session.id, data: 'opaque' } });
    await db.sessionMessage.create({ data: { sessionId: session.id, seq: 1, messageRole: 'agent',
      content: sealSessionMessageContent({ mode: 'e2ee', ctx: { encryptionKey: sessionKey, encryptionVariant: 'dataKey' },
        payload: { role: 'agent', content: { type: 'text', text: MESSAGE_CANARY } } }) } });
    const currentInstallation = new AsyncLocalStorage<typeof installationRecord>();
    vi.spyOn(installationIdentity, 'readInstallationIdentityIfExistsSync').mockImplementation(
      () => currentInstallation.getStore() ?? installationRecord,
    );
    vi.spyOn(installationIdentity, 'readOrCreateInstallationIdentity').mockImplementation(
      async () => currentInstallation.getStore() ?? installationRecord,
    );
    await mkdir(dirname(configuration.installationIdentityFile), { recursive: true });
    await writeFile(configuration.installationIdentityFile, JSON.stringify(installationRecord), { mode: 0o600 });

    // Home's own placement: no runner process holds a socket here, so every Session looks stopped to it.
    const dispatch = createExternalActionDaemonDispatcher({ io });
    if (reviewAgents) io.on('connection', socket => {
      socket.data.clientType = 'user-scoped';
      qualifyCurrentAccountStoredContentSocket(socket);
      rpcHandler(socket.data.userId, socket, { io, forwardExternalActionToMachine: dispatch });
    });
    const clientId = 'https://claude.ai/oauth/mcp/client-metadata.json';
    const redirectUri = 'https://claude.ai/api/mcp/auth_callback';
    const resource = 'https://home.happier.example/mcp';
    registerRemoteMcpRoutes(typed, { dispatch, oauth: { fetchClientMetadata: async () => ({
      client_id: clientId, client_name: 'Claude.ai', redirect_uris: [redirectUri],
      grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'none',
    }) } });
    registerExternalActionRoutes(typed, { dispatch });
    for (const register of [sessionRoutes, sessionPendingRoutes, artifactsRoutes, registerAccountEncryptionRoutes, registerAccountProfileRoute,
      registerAccountSettingsRoutes, registerAutomationV3Routes, registerAutomationActionIndexRoutes, registerAccountApiTokenManagementRoutes,
      registerApiTokenIntrospectionRoute, machinesRoutes,
      registerSavedSecretResourceRoutes, registerPrivateLabelRecipientCensusRoute, registerProjectAccountRowRoutes,
      registerPluginAvailabilityRoutes, registerPluginAccountSettingsRoutes, registerConfiguredAgentRowsRoutes]) register(typed);
    if (reviewWorkspace) {
      const { registerReviewReadRoutes } = await import('../../../../server/sources/app/reviews/readRoutes');
      registerReviewReadRoutes(typed);
      const { registerReviewCommentRoutes } = await import('../../../../server/sources/app/reviews/comments/routes');
      registerReviewCommentRoutes(typed);
    }
    registerWorkflowRunStorageRoutes(typed);
    if (reviewAgents) {
      registerConnectedAccountConfigurationRowsRoutes(typed);
      registerPromptLibraryRoutes(typed);
    }
    if (reviewWorkspace) registerReviewHumanRoutes(typed);
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    restoreHttp = installAxiosFastifyAdapter({ app, origin: address });
    const features = FeaturesResponseSchema.parse({ features: { sessions: { enabled: true }, workflows: { enabled: true }, ...(reviewAgents ? { execution: { runs: { enabled: true } } } : {}) },
      capabilities: { serverIdentity: { serverIdentityId }, encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'e2ee' } } });
    const fetchForSdk = globalThis.fetch;
    vi.stubGlobal('fetch', async (request: RequestInfo | URL, init?: RequestInit) => {
      const url = request instanceof Request ? request.url : String(request);
      return reviewAgents && !/\/v1\/features(?:\/authenticated)?$/.test(url)
        ? fetchForSdk(request, init) : Response.json(features);
    });
    // The Settings snapshot and Action executor use the same local Home profile.
    env.patch({ HAPPIER_ACTIVE_SERVER_ID: serverIdentityId });
    reloadConfiguration();
    if (reviewWorkspace) {
      const happyHomeDir = join(reviewWorkspace, '.git', 'happier-test');
      env.patch({ HAPPIER_HOME_DIR: happyHomeDir,
        ...(reviewAgents ? { HAPPIER_EXPERIMENTAL_EXECUTION_RUNS: '1', HAPPIER_SERVER_URL: address, HAPPIER_PUBLIC_SERVER_URL: address } : {}) });
      reloadConfiguration();
      if (reviewAgents) {
        const codex = join(reviewWorkspace, '.git', process.platform === 'win32' ? 'codex.cmd' : 'codex');
        await writeExecutableScript(codex, process.platform === 'win32' ? '@echo off\r\necho 1.2.3\r\n' : '#!/bin/sh\necho 1.2.3\n');
        env.patch({ HAPPIER_CODEX_PATH: codex });
        const controlToken = randomUUID();
        reviewDaemon = createDaemonControlApp({
          getChildren: () => [], stopSession: async () => ({ status: 'not_found' }),
          spawnSession: async () => { throw new Error('Review runs do not spawn Sessions'); },
          requestShutdown: () => {}, onHappySessionWebhook: () => {},
          controlToken, machineId, admissionDrain: createDaemonAdmissionDrain(),
          verifyRunMaterializeToken: token => token === deriveConnectedServiceRunMaterializeToken(controlToken),
        });
        await reviewDaemon.listen({ host: '127.0.0.1', port: 0 });
        const daemonAddress = reviewDaemon.server.address();
        if (!daemonAddress || typeof daemonAddress === 'string') throw new Error('Expected daemon control listener');
        writeDaemonState({ pid: process.pid, httpPort: daemonAddress.port, startedAt: Date.now(),
          startedWithCliVersion: 'fixture', controlToken });
      }
      await mkdir(dirname(configuration.installationIdentityFile), { recursive: true });
      await writeFile(configuration.installationIdentityFile, JSON.stringify(installationRecord), { mode: 0o600 });
      await ensureLocalMachineId({ accountId: account.id, initialMachineId: machineId });
      gitRuntime = await createAdmittedPluginRuntimeFixture({ happyHomeDir, controller: pluginRuntimeController,
        runtimeOptions: { pluginIds: ['happier.scm.backend.git', ...(reviewAgents ? ['happier.agent.codex'] : [])] } });
      await db.session.update({ where: { id: session.id }, data: { runtimeMachineTarget: {
        homeId: serverIdentityId, accountId: account.id, sessionId: session.id, machineId, installationId } } });
    }
    await writeStoredCredentialsForServerId(serverIdentityId, installed);

    const isSessionCallerCurrent = async () => true;
    const started: StartedSession[] = [];
    let ownLaunch = false;
    const launch = async (options: SpawnSessionOptions, computer = { credentials: installed as StoredCredentials, machineId }) => {
      let reachedProcess = false;
      const result = await runWithServerHttpBaseUrl(address, async () => await executeSpawnSessionRequest({
        options: { ...options, beforeSessionRunnerLaunch: async () => { reachedProcess = true; return false; } },
        ...computer, api: await ApiClient.create(computer.credentials),
        connectedServicesMaterializationBaseDir: join(configuration.happyHomeDir, 'connected-services'),
        connectedServiceRefreshCoordinator: null, connectedServiceQuotasCoordinator: null,
        connectedServiceRuntimeRegistry: { registerTarget: () => {} },
        trackedSessionsByKey: new Map(), spawnAwaiterByKey: new Map(), spawnResultResolverByKey: new Map(),
        spawnWebhookTimeoutByKey: new Map(), spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(),
        resolveCanonicalTrackedSessionId: () => '', onChildExited: () => {}, processEnv: { ...process.env } }));
      return { reachedProcess, result };
    };
    const createMachineClient = () => new ApiMachineClient(installed.token, { id: machineId, encryptionMode: 'e2ee', encryptionVariant: 'dataKey',
      encryptionKey: account.encryption.machineKey, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
      metadata: { host: 'own', platform: 'linux', happyCliVersion: 'dev', homeDir: '/home/own', happyHomeDir: '/home/own/.happier' } }, undefined, {
        ...(reviewWorkspace || startsSessions ? { resolveCurrentServerIdentityId: () => serverIdentityId } : {}),
        // The Session is the installed person's own.
        ...(reviewWorkspace ? { withSessionAccountContext: async (_sessionId, read) => await read(null) } : {}),
      });
    // A start or Review reads its computer through this Home. The other calls here have no live Account connection to follow.
    const machineClient = reviewWorkspace || startsSessions ? runWithServerHttpBaseUrl(address, createMachineClient) : createMachineClient();
    const mountReviewRunHandlers = ({ machineId, accountId, credentials, client, isConnected }: {
      machineId: string; accountId: string; credentials: StoredCredentials; client: ApiMachineClient; isConnected: () => boolean;
    }) => {
      if (!reviewAgents || !reviewWorkspace) return;
      const handlers = client.getMachineRoleRpcHandlerManager();
      registerCapabilitiesHandlers(handlers, { filesystemEffectAdmission: Reflect.get(client, 'filesystemEffectAdmission') });
      const resolveAccountSettingsSnapshot = createExecutionRunAccountSettingsSnapshotResolver({
        machineId, serverHttpBaseUrl: address, readCredentials: async () => credentials,
        isOwnerCurrent: isConnected, onSettings: () => {},
      });
      const reviewRuns = registerExecutionRunRpcHandlers(handlers, { sessionId: null, cwd: reviewWorkspace, machineId,
        serverId: serverIdentityId, serverUrl: address, runtimeAccountId: accountId, parentProvider: 'codex',
        readPromptCredentials: async () => credentials,
        resolveAccountSettingsSnapshot,
        resolveProjectLaunchContext: async context => {
          const bootstrap = context.requesterSessionBootstrap;
          if (!context.signal || !bootstrap) return null;
          return {
            requester: { bootstrap, isCurrent: bootstrap.isCurrent },
            ingress: { ...context, signal: context.signal, callerAuthority: context.authority, localActionContext: context },
            isCurrent: bootstrap.isCurrent,
            resolveRuntime: async () => null,
          };
        },
        sendAcp: async () => {}, actionApprovalDeps: createExecutionRunRpcApprovalDeps({ readCredentials: async () => credentials }),
      });
      disposeReviewRunHandlers.push(async () => {
        reviewRuns.dispose();
        await resolveAccountSettingsSnapshot.dispose();
      });
    };
    const primaryConnection = { accountId: account.id, isConnected: () => daemon?.connected === true };
    mountReviewRunHandlers({ machineId, ...primaryConnection, credentials: installed, client: machineClient });
    // One installed plugin, whose Action runs without asking.
    let pluginRuns = 0;
    const pluginLease = { registry: createExternalActionRuntime('global', 'acme.external',
      async () => { pluginRuns += 1; },
      pluginId => ({ serverIdentityId, materializationRef: { pluginId, machineId, materializationId: 'fixture-materialization' } }),
      () => ({ serverId: serverIdentityId, machineId }), undefined, undefined, 'safe', undefined, { surfaces: ['mcp'] }),
    source: 'active' as const, durableRevision: 0, release: async () => {} };
    const approvalExecutionOriginCurrentness = createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
      credentials: installed, serverId: serverIdentityId, serverApiUrl: address, machineId, isSessionCallerCurrent });
    // The daemon's own producer: consent is checked against the content root it holds.
    const resolveEncryption = async () => ({ ...projectInstalledAccountEncryption(installed)!, serverIdentityId,
      resolveAuthenticatedOwnAccountId: async () => account.id });
    const createComputerExecutor = (machineId: string, installationRecordForComputer: typeof installationRecord,
      credentials: StoredCredentials = installed, actionMachineClient = machineClient,
      connection = primaryConnection) => createDaemonExternalActionExecution({
      ...(reviewAgents ? { prepareInstalledRequester: (accountId, signal, machineAdmission) => accountId !== connection.accountId
        ? Promise.resolve(null) : prepareRequesterSessionBootstrap({
          ownRequestEvidence: { kind: 'admitted' }, credentials,
          attribution: { accountId, serverId: serverIdentityId, machineId, installationId: installationRecordForComputer.installationId },
          homeServerIdentityId: serverIdentityId,
          boundary: { serverId: serverIdentityId, serverHttpBaseUrl: address, happyHomeDir: configuration.happyHomeDir },
          verifyMachineAdmissionCurrent: async currentSignal => !currentSignal?.aborted && connection.isConnected(),
          ...(machineAdmission ? { machineAdmission } : {}), ...(signal ? { signal } : {}),
        }) } : {}),
      params: { machineId, serverId: serverIdentityId, serverBaseUrl: address, credentials,
        ...(reviewAgents ? { workflowAcceptedAuthorizationCurrentness: createCredentialedWorkflowAcceptedAuthorizationCurrentness({
          credentials, accountId: connection.accountId, serverId: serverIdentityId, serverHttpBaseUrl: address,
        }) } : {}),
        getApiMachineForSessions: () => actionMachineClient, resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated', features }),
        resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId }),
        // Only the runner process is replaced. It creates its Session on Home with the sign-in it was started with.
        resolveSessionSpawnDirectTargetTransport: () => ({ machineId,
          readMachineMetadataSnapshot: () => machineClient.getMachineMetadataSnapshot(),
          prepare: (request, options) => prepareSessionCreationTarget({ request, signal: options?.signal }),
          spawnedSession: { resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }), spawn: async (request, options) => {
            if (ownLaunch) return (await launch(request, { credentials, machineId })).result;
            const created = await getOrCreateSessionByTag({ credentials, tag: request.sessionCreationTag!, agentState: null, launchMachineId: machineId,
              metadata: buildCommittedLaunchMetadata({ options: request, directory: request.directory }),
              ...(options?.creationAuthorization ? { creationAuthorizationToken: options.creationAuthorization.token,
                prepareCreationAuthorizationProof: options.creationAuthorization.prepareRequestProof } : {}),
              accountEncryptionCurrentness: await fetchAccountEncryptionCurrentness({ credentials, token: credentials.token }) });
            // Home already let this computer publish the Session it created; the Session's own process reports that it runs.
            await db.session.update({ where: { id: created.session.id }, data: { active: true, lastActiveAt: new Date(), runtimeMachineTarget: {
              homeId: serverIdentityId, accountId: connection.accountId, sessionId: created.session.id, machineId, installationId: installationRecordForComputer.installationId } } });
            // The launch also makes the Session's private folder.
            if (isManagedSessionDirectoryPath(request.directory)) {
              const folders = createManagedSessionDirectories();
              const { allocationId } = await folders.materializeForFreshSpawn({ sessionCreationTag: request.sessionCreationTag! });
              await folders.bind({ allocationId, sessionId: created.session.id });
            }
            started.push({ sessionId: created.session.id, permissionMode: request.permissionMode, directory: request.directory,
              ...(options?.callerInputConstraints ? { rules: options.callerInputConstraints } : {}) });
            return { type: 'success', sessionId: created.session.id, sessionCreationOutcome: {
              disposition: created.created ? 'created' : 'rejoined', organizationPlacement: created.organizationPlacement } };
          } } }) },
      requiresPortableSessionSpawnServerIdentity: () => false,
      requesterAccountOperationContext: unmounted('requesterAccountOperationContext'),
      acquireDaemonPluginRuntimeRegistryLease: unmounted('pluginRegistry'),
      shutdownCancellationDomains: createDaemonShutdownCancellationDomains(),
      isSessionCallerCurrent,
      externalActionApprovalExecutionOriginCurrentness: approvalExecutionOriginCurrentness,
      // An approved Ask opens its token's request again with the same producer.
      externalActionIngressOwner: { receivingCustody: testAccountActionCustody, currentServerId: serverIdentityId, resolveEncryption,
        executor: { execute: unmounted('ingressExecutor') }, resolveTarget: unmounted('ingressTarget') },
      externalActionContributedApprovalReplay: createDaemonExternalActionContributedApprovalReplay({ credentials: installed,
        isApprovalExecutionOriginCurrent: approvalExecutionOriginCurrentness, acquireRuntimeRegistryLease: async () => pluginLease,
        readInstallationIdentity: () => installationRecordForComputer }),
      observeContributedPluginExecution: request => machineClient.observePluginActionExecution(request), relayDiscussionAgentPublication: unmounted('discussion'),
      externalActionInstallationIdentity: installationRecordForComputer, ownerRemainder: unmounted('processRemainder'),
      isRuntimePublicationQuiescing: () => false, pluginRuntimeController,
      connectedAccountRequestAuthRegistry: unmounted('connectedAccounts'),
      requireConnectedAccountRequestAuthHttpPort: unmounted('connectedAccountHttp'),
      localServicesActionFeatureGate: unmounted('localServicesGate'), localServicesRuntimeActionRoutes: unmounted('localServicesRoutes'),
      localServicesRuntime: unmounted('localServices'),
      externalActionContributedInvoker: createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease: async () => pluginLease,
        observePluginExecution: request => machineClient.observePluginActionExecution(request) }),
      externalActionContributedDefinitionLister: createDaemonExternalActionContributedDefinitionLister({ tryAcquireRuntimeRegistryLease: () => pluginLease }),
      externalActionTranscriptFollowLeaseRegistry: null,
    });
    const createExecutor = createComputerExecutor(machineId, installationRecord);
    const executed: string[] = [];
    const resolveTarget = createDaemonExternalActionTargetResolver({
      credentials: installed, serverApiUrl: address,
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated', features }),
    });
    let sessionInputMounted = false;
    // A person's own computer with the daemon's executor, not the script one.
    const runsAsDaemon = (encryption: StoredCredentials['encryption']) => reviewWorkspace !== undefined || startsSessions === true && encryption === null;
    const connectComputer = async (
      machineId: string,
      record: typeof installationRecord,
      keys: typeof installation,
      execute = createExecutor,
      reader?: { accountId: string; credentials: StoredCredentials },
      actionMachineClient = machineClient,
    ) => {
      const accountId = reader?.accountId ?? account.id;
      const credentials = reader?.credentials ?? installed;
      const { installationId } = record;
      let receive: RpcHandler | undefined;
      registerExternalActionRpcHandler({ registerHandler: (_method, handler) => { receive = handler; } }, {
        machineId, currentServerId: serverIdentityId, currentServerHttpBaseUrl: address,
        resolveAccountId: async () => accountId, resolveInstallationId: () => installationId,
        receivingCustody: reader ? createInstalledAccountActionCustody(credentials, accountId)
          : { ...testAccountActionCustody, readInstalledAccountKeys: () => readCliInstalledActiveAccountKeys(installed) },
        externalActionMachineRequestPrivateKey: keys.secretKey,
        verifyExecutionAuthorization: args => verifyExternalActionExecutionAuthorizationCurrent({ ...args,
          privateKey: keys.secretKey, installationId, serverHttpBaseUrl: address }),
        resolveEncryption: reader ? async () => {
          const encryption = projectInstalledAccountEncryption(credentials);
          return encryption && { ...encryption, serverIdentityId, resolveAuthenticatedOwnAccountId: async () => accountId };
        } : resolveEncryption,
        resolveTarget: reader ? createDaemonExternalActionTargetResolver({ credentials, serverApiUrl: address,
          resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated', features }) })
          : async request => sessionInputMounted || reviewWorkspace || request.target?.kind === 'machine' && request.target.project
          ? resolveTarget(request)
          : { kind: 'machine', machineId },
        approvalAcknowledgement,
        executor: { execute: (...args) => {
          executed.push(args[0]);
          return (reader && !runsAsDaemon(reader.credentials.encryption) ? createCliActionExecutorFromCredentials({ credentials }) : execute(credentials)).execute(...args);
        } },
      });
      const joined = new Promise<import('socket.io').Socket>(resolve => io.once('connection', socket => {
        socket.data.clientType = 'machine-scoped'; socket.data.userId = accountId;
        socket.data.machineId = machineId; socket.data.verifiedMachineInstallationId = installationId;
        qualifyCurrentAccountStoredContentSocket(socket);
        machineUpdateHandler(accountId, socket, { operationSocketBatchLimits: {
          ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 },
        } });
        void Promise.resolve(socket.join(buildRpcMethodRoom({ userId: accountId,
          method: `${machineId}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}` }))).then(() => resolve(socket));
      }));
      const client = connectSocket(address, { path: socketPath, transports: ['websocket'], reconnection: false, autoConnect: false,
        auth: { token: credentials.token } });
      client.on(SOCKET_RPC_EVENTS.REQUEST, async (packet: SocketRpcRequestPayload, acknowledge: (response: unknown) => void) => {
        if (reviewAgents && packet.method !== `${machineId}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`) {
          await currentInstallation.run(record, () => runWithServerHttpBaseUrl(address, () =>
            actionMachineClient.getMachineRoleRpcHandlerManager().handleRequest(packet, acknowledge, 'authenticated_home_socket')));
          return;
        }
        acknowledge(await currentInstallation.run(record, () =>
          runWithServerHttpBaseUrl(address, () => receive!(packet.params, {
            ...(packet.authorization ? { authorization: packet.authorization } : {}),
            ...(packet.machineAdmission ? { machineAdmission: packet.machineAdmission } : {}),
          }))));
      });
      const connected = once(client, 'connect');
      client.connect();
      const [, serverSocket] = await Promise.all([connected, joined]);
      if (reviewAgents) actionMachineClient.getMachineRoleRpcHandlerManager().onSocketConnect(client, { offerRegistrationBatch: true });
      return { client, disconnect: () => { serverSocket.disconnect(); } };
    };
    const primary = await connectComputer(machineId, installationRecord, installation);
    daemon = primary.client;
    const finishReviewWorkflow = async (runId: string, { machineId, accountId, credentials, client: machineClient,
      record, isConnected }: { machineId: string; accountId: string; credentials: StoredCredentials;
      client: ApiMachineClient; record: typeof installationRecord; isConnected: () => boolean },
      outcome: ReviewWorkflowExpectation = { state: 'succeeded' }) => {
      const { installationId } = record;
      const claimClient = createAutomationClaimClient({ token: credentials.token,
        createPublisherHeader: request => signPluginInstallationPublisherHeader({ ...request, identity: record, machineId }) });
      const runtime = createProductionDaemonWorkflowRuntime({
        credentials, accountId, serverId: serverIdentityId, machineOwnRuntime: true,
      });
      const claimed = await claimClient.claimRun({ machineId, leaseDurationMs: 30_000, scope: 'workflow' });
      expect(claimed.run?.id).toBe(runId);
      if (!claimed.run) throw new Error('Review Workflow was not queued on its computer');
      const { machineAdmission } = claimed.run;
      let coordination: Awaited<ReturnType<ReturnType<typeof runtime.createCoordinatorForMachine>>> | undefined;
      expect(await executeClaimedRun({
        machineId, claimClient, claimed, heartbeatMs: 5_000, leaseDurationMs: 30_000,
        resolveAutomationAccountEncryption: signal => resolveAutomationWorkerAccountEncryption({
          token: credentials.token, credentials, signal,
        }),
        coordinateWorkflowRun: async input => {
          const requesterWorkAttributionV1 = { serverId: serverIdentityId, accountId, machineId, installationId };
          const requester = createWorkflowRunMachineTransport({ runId: input.runId, credentials,
            machineAdmission, requesterWorkAttributionV1, signal: input.signal,
            boundary: { serverId: serverIdentityId, serverHttpBaseUrl: address, happyHomeDir: configuration.happyHomeDir,
              getObservedServerIdentityId: () => serverIdentityId },
            isCurrent: async () => isConnected() && !input.signal?.aborted,
            transport: { machineId, invoke: machineClient.invokeLocalMachineAction.bind(machineClient) },
          });
          try {
            const coordinate = runtime.createCoordinatorForMachine({ machineId, serverIdentityId, requesterWorkAttributionV1,
              installationIdentity: { installationId, privateKey: Buffer.from(record.privateKey, 'base64url') },
              machineAdmissionTransport: machineClient.enqueueSessionPendingByMachine.bind(machineClient),
              machineActionDirectTargetTransport: requester.transport,
              resolveActionRequesterContext: requester.resolveActionRequesterContext,
              savedSecretOperationContext: await requester.resolveSavedSecretOperationContext(),
            });
            coordination = await coordinate({ ...input, machineAdmission });
            return coordination;
          } finally { await requester.dispose(); }
        },
      })).toMatchObject({ custodySettled: true });
      expect(coordination, JSON.stringify(coordination)).toMatchObject(outcome);
      expect((await claimClient.claimRun({ machineId, leaseDurationMs: 30_000, scope: 'workflow' })).run).toBeNull();
    };
    const computers = new Map<string, typeof installationRecord>([[machineId, installationRecord]]);
    const mountAdditionalComputer = async (person?: ReaderAccount) => {
      const machineId = randomUUID();
      const installationId = randomUUID();
      const keys = installationKeyPairFixture();
      const record = { version: 1 as const, installationId, createdAt: 1,
        publicKey: encodeBase64(keys.ed25519PublicKey, 'base64url'), privateKey: encodeBase64(keys.secretKey, 'base64url') };
      const plain = person?.encryption === null;
      await db.machine.create({ data: { id: machineId, accountId: person?.id ?? account.id, installationId,
        installationPublicKey: Buffer.from(keys.ed25519PublicKey), installationMlDsa65PublicKey: Buffer.from(keys.publicKey),
        installationXWingPublicKey: installationXWingPublicKeyFixture(Buffer.from(keys.publicKey)),
        metadata: plain ? encodePlainMachineStoredContent({ host: 'recipient', platform: 'linux', happyCliVersion: 'test' }) : 'opaque',
        ...(plain ? { dataEncryptionKey: Buffer.from(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)) } : {}),
        active: true, operationProtocolCapabilitiesRevision: 1,
        operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
      } });
      if (!person) computers.set(machineId, record);
      const token = person && await auth.createToken(person.id, undefined, { kind: 'terminal', authority: 'account_automation', signIn: 'new' });
      const reader = person && token ? { accountId: person.id, credentials: { token, encryption: person.encryption } } : undefined;
      if (reader && runsAsDaemon(reader.credentials.encryption)) {
        await writeStoredCredentialsForServerId(serverIdentityId, reader.credentials);
        await ensureLocalMachineId({ accountId: reader.accountId, initialMachineId: machineId });
      }
      const plainMachineClient = plain && reader && runsAsDaemon(null)
        ? currentInstallation.run(record, () => runWithServerHttpBaseUrl(address, () => new ApiMachineClient(reader.credentials.token, {
          id: machineId, encryptionMode: 'plain', metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
          metadata: { host: 'recipient', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/recipient', happyHomeDir: '/home/recipient/.happier' },
        }, undefined, { resolveCurrentServerIdentityId: () => serverIdentityId })))
        : undefined;
      if (startsSessions && plainMachineClient) {
        // A start reads this computer's Agents and prepares the folder through its own handlers.
        plainMachineClient.setRPCHandlers({ requestShutdown: unmounted('unexpected daemon shutdown'),
          stopSession: unmounted('unexpected stop'), spawnSession: unmounted('unexpected spawn') });
        registerSessionCreationTargetPreparationRpc({ rpcHandlerManager: plainMachineClient.getMachineRoleRpcHandlerManager() });
      }
      let socket: ReturnType<typeof connectSocket> | undefined;
      const connection = { accountId: reader?.accountId ?? account.id, isConnected: () => socket?.connected === true };
      const reviewComputer = plainMachineClient && reader ? { ...connection, machineId, client: plainMachineClient,
        credentials: reader.credentials, record } : undefined;
      if (reviewComputer) mountReviewRunHandlers(reviewComputer);
      const { client, disconnect } = await connectComputer(machineId, record, keys,
        createComputerExecutor(machineId, record, reader?.credentials, plainMachineClient, connection), reader, plainMachineClient);
      socket = client;
      additionalDaemons.push(client);
      return { machineId, disconnect, ...(reviewComputer && reviewAgents ? {
        finishReviewWorkflow: (runId: string, outcome?: ReviewWorkflowExpectation) =>
          currentInstallation.run(record, () => finishReviewWorkflow(runId, reviewComputer, outcome)),
      } : {}) };
    };

    const shareSessionWith = async (person: ReaderAccount, mode: 'plain' | 'e2ee') => {
      const ownerId = mode === 'plain' ? (await createPlainAccount()).id : account.id;
      const sharedId = mode === 'e2ee' ? session.id : (await db.session.create({ data: {
        accountId: ownerId, tag: randomUUID(), encryptionMode: 'plain', metadataLayoutVersion: 1,
        metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
        ownerMetadata: JSON.stringify({ t: 'plain', v: owner.ownerMetadata }), active: true,
      } })).id;
      const grant = await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: sharedId, accountId: person.id,
        accessLevel: 'view', createdByAccountId: ownerId } });
      if (person.encryption) await db.sessionDataKeyEnvelope.create({ data: { sessionId: sharedId, recipientAccountId: person.id,
        encryptedDataKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'self', dataKey: sessionKey,
          contentRoot: person.encryption.contentRoot, randomBytes: tweetnacl.randomBytes }),
      } });
      return { sessionId: sharedId, withdraw: async () => {
        await db.sessionGrant.delete({ where: { id: grant.id } });
      } };
    };

    const own = (actionId: string, input: object) => runWithServerHttpBaseUrl(address, async () =>
      await createExecutor(installed).execute(actionId, input, { surface: 'ui', authority: 'present_user',
        actionCaller: { kind: 'host' }, serverId: serverIdentityId, serverIdentityId, runtimeAccountId: account.id }));
    const command = (actionId: string, input: object, signIn?: 'account') => runWithServerHttpBaseUrl(address, async () => {
      const credentials = signIn ? { ...installed, token: account.token } : installed;
      return await createActionExecutor(createAccountServerActionDeps({ token: credentials.token, credentials, serverId: serverIdentityId,
        serverIdentityId, serverHttpBaseUrl: address })).execute(actionId, input, { surface: 'cli', authority: 'present_user',
        actionCaller: { kind: 'host' }, bypassApprovals: true, runtimeAccountId: account.id });
    });
    const { artifactId } = await runWithServerHttpBaseUrl(address, () => createAccountArtifactStore({ credentials: installed,
      serverIdentityId, getAccountEncryptionMode: async () => 'e2ee' }).create({ header: { title: ARTIFACT_CANARY }, body: ARTIFACT_CANARY }));

    // This computer opens all of it for its own person, so a refusal below is not a broken fixture.
    expect(JSON.stringify(await own('session.transcript.get', { sessionId: session.id }))).toContain(MESSAGE_CANARY);
    expect(JSON.stringify(await own('session.list', {}))).toContain(TITLE_CANARY);
    expect(JSON.stringify(await own('artifact.get', { artifactId }))).toContain(ARTIFACT_CANARY);

    const connect = async (token: string, encryptedContent?: true | Awaited<ReturnType<typeof createEncryptedAccount>>, grant = API_TOKEN_FULL_GRANT_V1) => {
      // On an encrypted Account the App proves every connection, also one that may not read encrypted content.
      const person = encryptedContent === true || (!encryptedContent && token === account.token) ? account : encryptedContent;
      const consent = encryptedContent ? { encryptedContent: 'via_home' as const } : {};
      const tokenId = randomUUID();
      const verifier = `mcp-session-pkce-verifier-${randomUUID()}-${randomUUID()}`;
      const approved = await app.inject({ method: 'POST', url: '/oauth/mcp/authorize', headers: { authorization: `Bearer ${token}` },
        payload: { decision: 'approve', response_type: 'code', client_id: clientId, redirect_uri: redirectUri,
          code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
          scope: 'mcp:tools', resource, grant,
          ...(person ? { ...(encryptedContent ? { encrypted_content: 'via_home' } : {}), token_id: tokenId, encrypted_content_proof: createRemoteAssistantConsentProofV2({
            accountContentRoot: person.encryption.contentRoot, serverIdentityId, accountId: person.id, tokenId,
            grant: { ...grant, oauth: { resource, scope: 'mcp:tools', ...consent } } }) } : {}) } });
      expect(approved.statusCode, approved.body).toBe(200);
      const issued = await app.inject({ method: 'POST', url: '/oauth/mcp/token', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: new URLSearchParams({ grant_type: 'authorization_code', code: approved.json().code, redirect_uri: redirectUri,
          client_id: clientId, code_verifier: verifier, resource }).toString() });
      expect(issued.statusCode, issued.body).toBe(200);
      return async (actionId: string, input: object, target: object = { machineId }, toolName?: string) => {
        const response = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp',
          headers: { authorization: `Bearer ${issued.json().access_token}` }, payload: { jsonrpc: '2.0', id: 1, method: 'tools/call',
            params: toolName ? { name: toolName, arguments: { ...target, ...input } }
              : { name: 'action_execute', arguments: { actionId, ...target, input } } } }));
        expect(response.statusCode, response.body).toBe(200);
        return response.body;
      };
    };
    // The person saves a rule, encrypted, on Home; the daemon opens it with its own sign-in, as at startup.
    const requireApproval = (actionId: string, surfaces: readonly ('mcp' | 'api')[] = ['mcp']) => runWithServerHttpBaseUrl(address, async () => {
      expect(await updateAccountSettingsV2WithRetry({ credentials: installed, mutation: { operations: [{ op: 'set', key: 'actionsSettingsV1',
        value: { v: 1, actions: { [actionId]: { approvalRequiredSurfaces: [...surfaces] } } } }] } })).toMatchObject({ status: 'applied' });
      await bootstrapAccountSettingsContext({ credentials: installed, mode: 'blocking', refresh: 'force' });
    });
    await requireApproval('artifact.create');
    const callHome = async (bearer: string, actionId: string, input: object) => {
      const response = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}`,
        headers: { authorization: `Bearer ${bearer}` },
        payload: { v: 1, requestId: randomUUID(), target: { kind: 'machine', machineId }, input } });
      return response.body;
    };
    const signWithAnotherComputer = async (tokenId: string) => {
      const { encryptionAccess } = await db.accountApiToken.findUniqueOrThrow({ where: { id: tokenId }, select: { encryptionAccess: true } });
      const { embedSessionRecipientBinding: binding } = encryptionAccess as { embedSessionRecipientBinding: string };
      const { computers } = readUnverifiedEmbedSessionRecipientBindingV2(binding)!;
      const embedSessionRecipientBinding = await renewEmbedSessionRecipientBindingV2({ binding, contentRoot: account.encryption.contentRoot, randomBytes,
        expected: { homeId: serverIdentityId, accountId: account.id, tokenId },
        computers: [...computers, { ...computers[0]!, machineId: 'added-later', installationId: 'added-later' }] });
      expect(embedSessionRecipientBinding).not.toBe(binding);
      const saved = await app.inject({ method: 'POST', url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
        headers: { authorization: `Bearer ${account.token}` }, payload: { tokenId, embedSessionRecipientBinding } });
      expect(saved.statusCode, saved.body).toBe(200);
    };
    const sdk = async (credential: 'encrypted' | 'keyless' | 'limited', person = account) => {
      const tokenId = randomUUID();
      const label = await prepareCurrentE2eeAccountApiTokenLabel(person.id, tokenId, 'SDK session fixture');
      const grant: ApiTokenGrantV1 = credential === 'limited'
        ? { ...API_TOKEN_FULL_GRANT_V1, actions: { ids: ['session.transcript.get'], families: [] } } : API_TOKEN_FULL_GRANT_V1;
      if (credential !== 'encrypted') {
        const { token } = await auth.createApiToken({ accountId: person.id, tokenId, label, grant });
        return connectSdk({ endpoint: address, token, transport: { fetch: fetchForSdk } });
      }
      const wrappingSecret = randomBytes(32);
      try {
        const context = { serverIdentityId, accountId: person.id, tokenId,
          contentPublicKey: encodeBase64(person.encryption.publicKey),
          accountXWingPublicKey: encodeBase64(await deriveAccountXWingDraft11PublicKey(person.encryption.contentRoot), 'base64url') };
        const access = await wrapApiTokenEncryptionAccessV2({ context, wrappingSecret, randomBytes,
          contentRoot: person.encryption.contentRoot, contentPrivateKey: person.encryption.machineKey });
        const { token: bearer } = await auth.createApiToken({ accountId: person.id, tokenId, label, grant,
          encryption: { access } });
        const token = formatAccountApiTokenCredentialV1({
          bearer, wrappingSecret: encodeBase64(wrappingSecret, 'base64url'), serverIdentityId, accountId: person.id,
          contentPublicKey: context.contentPublicKey, accountXWingPublicKey: context.accountXWingPublicKey,
        });
        return connectSdk({ endpoint: address, token, transport: { fetch: fetchForSdk } });
      } finally {
        wrappingSecret.fill(0);
      }
    };
    const plainSdk = async (person: ReaderAccount, grant = API_TOKEN_FULL_GRANT_V1,
      issued?: (reconnect: () => ReturnType<typeof connectSdk>) => void, config?: typeof embedConfig) => {
      const { token } = await auth.createApiToken({ accountId: person.id, tokenId: randomUUID(), grant, ...(config ? { embedConfig: config } : {}),
        label: await preparePlainAccountApiTokenLabel(person.id, 'Review script') });
      const reconnect = () => connectSdk({ endpoint: address, token, transport: { fetch: fetchForSdk } });
      issued?.(reconnect);
      return reconnect();
    };
    const permittedSdk = async (alter: PermittedTokenChange = {}) => {
      const tokenId = randomUUID();
      const contentRoot = alter.previousContentRoot ?? account.encryption.contentRoot;
      const wrappingSecret = deriveLimitedApiTokenSecretV1(contentRoot, { homeId: serverIdentityId, accountId: account.id, tokenId });
      const grant: ApiTokenGrantV1 = alter.grant ?? { ...API_TOKEN_FULL_GRANT_V1,
        actions: { ids: ['session.transcript.get', 'session.message.send'], families: [] },
        targets: { sessions: [session.id], machines: [] } };
      const recipient = await createApiTokenEmbedSessionRecipientV1(wrappingSecret);
      const recipientPublicKey = encodeBase64(recipient.publicKey, 'base64url');
      const payload: EmbedSessionRecipientBindingV2 = { v: 2, homeId: serverIdentityId, accountId: account.id, tokenId, recipientPublicKey,
        grant: alter.embedConfig ? withApiTokenApprovalSettingsV1(grant) : grant, expiresAt: null,
        computers: await Promise.all([...computers].map(async ([machineId, record]) => ({
          machineId, installationId: record.installationId, installationXWingPublicKey: await readInstallationXWingPublicKey(record),
        }))) };
      const sign = (statement: EmbedSessionRecipientBindingV2) => signEmbedSessionRecipientBindingV2({ payload: statement, contentRoot, randomBytes });
      const contentPublicKey = encodeBase64(account.encryption.publicKey);
      const access = { v: 3 as const, serverIdentityId, contentPublicKey, embedSessionRecipientPublicKey: recipientPublicKey,
        embedSessionRecipientBinding: await sign(payload) };
      const { token: bearer } = await auth.createApiToken({ accountId: account.id, tokenId, grant, encryption: { access }, ...(alter.embedConfig ? { embedConfig: alter.embedConfig } : {}),
        label: await prepareCurrentE2eeAccountApiTokenLabel(account.id, tokenId, 'Limited script') });
      const sessionKeys = new Map([[session.id, alter.sessionKey ?? sessionKey], ...alter.additionalSessionKeys ?? []]);
      for (const [sessionId, sessionDataKey] of sessionKeys) {
        if (!grant.targets?.sessions.includes(sessionId)
          || !evaluateApiTokenGrantV1({ grant, actionId: 'session.transcript.get', target: { kind: 'session', sessionId } }).ok) continue;
        // The person's app gives the token the key of each Session it may read.
        const { encryptedDataKey } = await sealSessionEmbedRecipientEnvelopeV1({ embedTokenId: tokenId, recipientPublicKey, serverIdentityId,
          accountId: account.id, sessionId, sessionDataKey, randomBytes });
        const delivered = await app.inject({ method: 'PATCH', url: `/v2/sessions/${sessionId}/data-key/envelopes`,
          headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), authorization: `Bearer ${account.token}` },
          payload: { delivery: { kind: 'embed', embedTokenId: tokenId, recipientPublicKey }, encryptedDataKey } });
        expect(delivered.statusCode, delivered.body).toBe(200);
      }
      if (alter.statement) {
        await db.accountApiToken.update({ where: { id: tokenId }, data: { encryptionAccess: {
          ...access, embedSessionRecipientBinding: await sign(alter.statement(payload)) } } });
      }
      await alter.stored?.(access.embedSessionRecipientBinding, tokenId);
      const token = formatAccountApiTokenCredentialV1({ bearer,
        wrappingSecret: encodeBase64(wrappingSecret, 'base64url'), serverIdentityId, accountId: account.id, contentPublicKey,
        permissionKeyHash: await deriveApiTokenPermissionKeyHashV1(contentRoot) });
      alter.issued?.(token, tokenId);
      let replay = alter.replayFirstReviewStart === true;
      const send: typeof fetch = async (url, init) => {
        if (!replay || !String(url).endsWith('/v1/actions/' + REVIEW_START_ACTION_ID_V1)) return fetchForSdk(url, init);
        replay = false;
        const first = await fetchForSdk(url, init);
        if (!first.ok) return first;
        await first.arrayBuffer();
        return fetchForSdk(url, init);
      };
      return connectSdk({ endpoint: address, transport: { fetch: send }, token });
    };
    const connectToken = (token: string, viaDaemon?: DaemonWrappingObservation) => {
      if (viaDaemon && !patIngress) {
        patIngress = fastify();
        registerDaemonExternalActionRoute(patIngress, {
          currentMachineId: machineId, currentServerId: serverIdentityId,
          receivingCustody: testAccountActionCustody, executor: { execute: unmounted('ingressExecutor') },
          resolveTarget: unmounted('ingressTarget'),
          verifyPat: createDaemonPatVerifier({ accountId: account.id, introspect: createAccountServerPatIntrospector({
            daemonConnectionToken: installed.token, serverBaseUrl: address,
          }) }),
          readEncryptionAccess: createAccountServerPatEncryptionAccessReader({ accountId: account.id, serverBaseUrl: address }),
        });
      }
      const ingress = patIngress;
      return connectSdk({ endpoint: address, token, transport: { fetch: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (!viaDaemon || !ingress || path !== ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1) {
          if (viaDaemon && path === '/v1/actions/session.transcript.get') viaDaemon.onAction();
          const response = await fetchForSdk(url, init);
          if (reviewAgents && response.ok && path === '/v1/actions/' + REVIEW_GET_ACTION_ID_V1) {
            const sealed = await response.clone().text();
            expect(sealed).not.toContain(FINDING_TITLE);
            expect(sealed).not.toContain(SECOND_FINDING_TITLE);
          }
          return response;
        }
        const headers = Object.fromEntries(new Headers(init?.headers));
        const response = await ingress.inject({ method: 'POST', url: ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1,
          headers, payload: typeof init?.body === 'string' ? init.body : undefined });
        const direct = await fetchForSdk(url, init);
        const body: unknown = response.json();
        viaDaemon.onWrapping({ status: response.statusCode, body, homeStatus: direct.status, homeBody: await direct.json() });
        return Response.json(body, { status: response.statusCode });
      } } });
    };
    const openPage = async () => {
      const kem = await loadXWingDraft11();
      const recipient = await createXWingDraft11Recipient(randomBytes(32));
      const open = (sealed: string) => {
        const secret = openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(sealed, 'base64'), purpose: 'session', kem, recipient });
        if (!secret) throw new Error('The page could not open what the backend sealed to it');
        return secret;
      };
      return { embedPublicKey: encodeBase64(recipient.publicKey, 'base64url'), open,
        connect: ({ token, proof }: EmbedCredentialV1) => {
          if (!proof) throw new Error('The credential carries no proof');
          return connectToken(formatAccountApiTokenCredentialV1({ bearer: token, wrappingSecret: encodeBase64(open(proof.secret), 'base64url'),
            serverIdentityId, accountId: account.id, contentPublicKey: encodeBase64(account.encryption.publicKey),
            permissionKeyHash: proof.permissionKeyHash, childStatement: proof.statement }));
        },
        start: async ({ token, proof }) => {
          const request = (path: string, init?: RequestInit) => {
            const headers = new Headers(init?.headers);
            for (const [name, value] of Object.entries(buildCurrentAccountStoredContentCompatibilityHttpHeaders())) {
              headers.set(name, value);
            }
            headers.set('authorization', `Bearer ${token}`);
            return fetchForSdk(`${address}${path}`, { ...init, headers });
          };
          const self = await admitEmbedCredential({ request, parentOrigin: 'https://crm.example', ancestorOrigins: [] });
          // An Account without encryption gives its Page no proof.
          const secret = proof && open(proof.secret);
          try {
            const input = buildEmbedSessionSpawnInput({ draft: {}, attemptId: randomUUID(), self, endpointUrl: address });
            return await executeApiTokenAction({ request, target: { kind: 'machine', machineId: input.executionTarget.machineId },
              ...(proof && secret ? { proof: { secret, statement: proof.statement, permissionKeyHash: proof.permissionKeyHash,
                accountId: self.accountId, tokenId: self.credentialId } } : {}) },
            'session.spawn_new', projectSessionSpawnNewActionAuthoringInputV2(input));
          } finally {
            secret?.fill(0);
          }
        },
        executeExisting: async (credential: EmbedCredentialV1, actionId: ActionId, input: object) => {
          const { token, proof, sessionKey: deliveredSessionKey } = credential;
          if (!proof || !deliveredSessionKey) throw new Error('The Page needs a Session credential');
          const headers = { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), authorization: `Bearer ${token}` };
          const access = await app.inject({ method: 'POST', url: ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1,
            headers, payload: {} });
          expect(access.statusCode, access.body).toBe(200);
          const { encryptionAccess } = AccountApiTokenEncryptionAccessResponseV1Schema.parse(access.json());
          if (encryptionAccess?.v !== 3 || !encryptionAccess.embedSessionRecipientBinding) throw new Error('Missing recipient binding');
          const self = await app.inject({ method: 'GET', url: '/v1/auth/api-tokens/self', headers });
          expect(self.statusCode, self.body).toBe(200);
          const binding = { accountId: account.id, serverIdentityId, credentialId: self.json().credentialId,
            actionId, requestId: randomUUID(), target: { kind: 'session' as const, sessionId: session.id } };
          const sealed = await sealLimitedApiTokenRequestV1({ binding, input, recipientBinding: encryptionAccess.embedSessionRecipientBinding,
            sessionDataKey: open(deliveredSessionKey), childStatement: proof.statement, permissionKeyHash: proof.permissionKeyHash,
            tokenSecret: open(proof.secret),
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, nowMs: Date.now(), randomBytes });
          if (!sealed) throw new Error('Could not seal the Page request');
          const response = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}`, headers, payload: sealed.envelope });
          if (response.statusCode !== 200) return { ok: false as const, errorCode: response.json().error, error: response.body };
          return openExternalActionResponseV2({ envelope: response.json(), binding, request: sealed.envelope, material: sealed.material });
        },
        send: async ({ token, sessionKey: sealed }: EmbedCredentialV1, text: string, sessionId = session.id) => {
          const localId = randomUUID();
          const response = await app.inject({ method: 'POST', url: `/v2/sessions/${sessionId}/pending`,
            headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), authorization: `Bearer ${token}` },
            payload: { localId, messageRole: 'user', requestedAction: { v: 1, kind: 'send_now' }, content: sealSessionMessageContent({ mode: 'e2ee',
              ctx: { encryptionKey: open(sealed!), encryptionVariant: 'dataKey' },
              payload: { role: 'user', content: { type: 'text', text }, meta: {} } }) } });
          return { localId, status: response.statusCode, body: response.body };
        },
        readHold: async ({ token }: EmbedCredentialV1, localId: string) => {
          const response = await app.inject({ method: 'GET', url: `/v2/sessions/${session.id}/pending`,
            headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), authorization: `Bearer ${token}` } });
          expect(response.statusCode, response.body).toBe(200);
          return response.json().pending.find((row: { localId: string }) => row.localId === localId)?.activationHoldReason as string | undefined;
        } };
    };
    const spawnSession: PendingSessionResumePort = async request => {
      expect(request).toMatchObject({ existingSessionId: session.id, directory: metadata.path });
      expect(await resolveExistingSessionAttachContext({
        token: installed.token, credentials: installed, sessionId: session.id,
      })).toMatchObject({ ok: true, vendorResumeId: metadata.claudeSessionId });
      await db.session.update({ where: { id: session.id }, data: { active: true } });
      return { type: 'success', sessionId: session.id };
    };
    const saveWorkflow = async () => {
      const definition = WorkflowDefinitionV1Schema.parse({ version: 1,
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
        blocks: [{ kind: 'step', id: 'work', document: { text: 'Look around', references: [], attachments: [] } }] });
      const recipe = AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({ v: 2, templateVersion: 1, triggerEvidence: null,
        workflow: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ kind: 'automation_template_payload', randomBytes: tweetnacl.randomBytes,
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
          material: { type: 'dataKey', machineKey: account.encryption.machineKey },
          payload: { workspace: { directory: '/workspace' }, executionTarget: { kind: 'session' }, inlineDefinition: definition } }) } });
      const { id } = await db.automation.create({ data: { id: randomUUID(), accountId: account.id, name: 'Look around', enabled: true, targetType: null,
        templateVersion: 1, templateCiphertext: JSON.stringify(recipe), assignments: { create: { machineId, enabled: true, priority: 0 } } } });
      return id;
    };
    const addEncryptedSession = async (title: string, key: Uint8Array, active: boolean, onMachineId: string = machineId, agentState?: object) => {
      const sessionId = randomUUID();
      const sessionMetadata = { ...metadata, machineId: onMachineId, summary: { text: title, updatedAt: 1 } };
      const privateMetadata = createSessionOwnerMetadataV1({ metadata: sessionMetadata });
      if (!privateMetadata.ok) throw new Error('Canonical owner metadata fixture refused');
      const row = await db.session.create({ data: {
        id: sessionId, accountId: account.id, tag: randomUUID(), active, lastActiveAt: new Date(),
        encryptionMode: 'e2ee', metadataLayoutVersion: 1,
        metadata: encodeBase64(encrypt(key, 'dataKey', projectSessionSharedMetadataV1({ metadata: sessionMetadata }))),
        ...(agentState ? { agentState: encodeBase64(encrypt(key, 'dataKey', agentState)), agentStateVersion: 1 } : {}),
        ownerMetadata: encodeSessionOwnerMetadataEnvelopeV1(sealSessionOwnerMetadataEnvelopeV1({
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
          material: { type: 'dataKey', machineKey: account.encryption.machineKey },
          ownerMetadata: { ...privateMetadata.ownerMetadata, ...nameSessionInOwnerMetadataV1(sessionId, key) },
          randomBytes: tweetnacl.randomBytes,
        })),
        runtimeMachineTarget: { homeId: serverIdentityId, accountId: account.id, machineId: onMachineId,
          installationId: computers.get(onMachineId)!.installationId, sessionId },
      } });
      await db.sessionDataKeyEnvelope.create({ data: { sessionId: row.id, recipientAccountId: account.id,
        encryptedDataKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'self', dataKey: key,
          contentRoot: account.encryption.contentRoot, randomBytes: tweetnacl.randomBytes }),
      } });
      await db.accessKey.create({ data: { accountId: account.id, machineId: onMachineId, sessionId: row.id, data: 'opaque' } });
      return row.id;
    };
    const runCase = () => run({ saveWorkflow, serverId: serverIdentityId, accountId: account.id, token: account.token, machineId, sessionId: session.id, artifactId, connect, own, command, executed, callHome, signWithAnotherComputer, sdk, permittedSdk, plainSdk, addEncryptedSession, mountAdditionalComputer, shareSessionWith, connectToken, openPage, started, launch,
      useOwnLaunch: () => { ownLaunch = true; },
      restartDaemon: () => runWithServerHttpBaseUrl(address, async () => {
        resetActiveAccountSettingsSnapshotForTests();
        await bootstrapAccountSettingsContext({ credentials: installed, mode: 'blocking', refresh: 'force' });
      }),
      askForStart: async localId => {
        const response = await app.inject({ method: 'PATCH', url: `/v2/sessions/${session.id}/pending/${localId}/action`,
          headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), authorization: `Bearer ${account.token}` },
          payload: { requestedAction: { v: 1, kind: 'send_now' }, resumeWhenAvailable: true } });
        expect(response.statusCode, response.body).toBe(200);
      },
      readFilteredPage: (bearer, payload) => app.inject({ method: 'POST', url: '/v2/sessions/query',
        headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), authorization: `Bearer ${bearer}` }, payload }),
      readSessionDetailAsBearer: (bearer, url) => app.inject({ method: 'GET', url,
        headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), authorization: `Bearer ${bearer}`,
          [SESSION_DETAIL_EMBED_RECIPIENT_HEADER]: '1' } }),
      registerComputerKey: async () => {
        const installationXWingPublicKey = Uint8Array.from(Buffer.from(await readInstallationXWingPublicKey(installationRecord), 'base64url'));
        await db.machine.update({ where: { id: machineId }, data: { installationXWingPublicKey,
          installationKeySelfBindingV1: Uint8Array.from(Buffer.from(sealMachineInstallationKeySelfBindingV1({ contentRoot: account.encryption.contentRoot, randomBytes,
            target: { homeId: serverIdentityId, accountId: account.id, machineId, installationId, installationMlDsa65PublicKey: installation.publicKey,
              installationXWingPublicKey } }), 'base64')) } });
      },
      changeProfile: change => runWithServerHttpBaseUrl(address, async () => {
        const changed = await executeApprovalProfileArtifactChangeV1(createCredentialedAccountArtifactStore(installed), change);
        if (!changed.ok || !changed.profile) throw new Error(JSON.stringify(changed));
        return changed.profile;
      }),
      readyToStart: async () => {
        await ensureLocalMachineId({ accountId: account.id, initialMachineId: machineId });
        const signInId = (await auth.verifyToken(installed.token))!.signIn!.id;
        await db.machine.update({ where: { id: machineId }, data: { signInId,
          contentRootUpgradeV1: await createReadyMachineContentRootSlot({ accountId: account.id, machineId, installationId, installation, signInId,
            installationXWingPublicKey: installationXWingPublicKeyFixture(installation.publicKey),
            currentRecipient: await createXWingDraft11Recipient(deriveAccountXWingSeedV1(account.encryption.contentRoot)) }) } });
      },
      mountSessionRunner: async options => {
        sessionInputMounted = options?.acceptInput === true;
        if (options?.acceptInput) await db.session.update({ where: { id: session.id }, data: { runtimeMachineTarget: {
          homeId: serverIdentityId, accountId: account.id, sessionId: session.id, machineId, installationId,
        } } });
        machineClient.setRPCHandlers({
          requestShutdown: unmounted('unexpected daemon shutdown'),
          stopSession: async id => {
            if (id !== session.id) return { status: 'not_found' };
            await db.session.update({ where: { id }, data: { active: false } });
            return { status: 'stopped' };
          },
          spawnSession: options?.acceptInput ? spawnSession : unmounted('unexpected spawn'),
        });
        registerSessionCreationTargetPreparationRpc({ rpcHandlerManager: Reflect.get(machineClient, 'rpcHandlerManager') as RpcHandlerManager });
        if (options?.acceptInput) Reflect.set(machineClient, 'socket', daemon);
        // A full token's start checks this computer through Home. Only that hop is replaced; it uses the computer's own sign-in.
        vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(async ({ credentials, machineId: calledMachineId, method, request }) => {
          if (credentials.token !== installed.token || calledMachineId !== machineId) throw new Error(`Unexpected Machine call: ${method}`);
          // The real call seals its content with the caller's Account keys, which a limited token's call doesn't have.
          assertAccountContentKeysAvailable(credentials);
          // Home admits the owner's own sign-in to their own computer.
          return await machineClient.invokeLocalMachineAction(method, request, { rpcContext: { verifyMachineAdmissionCurrent: async () => true,
            machineAdmission: { machineId, installationId, actorAccountId: account.id, custodianAccountId: account.id, role: 'manage', encryptionMode: 'e2ee' } } });
        });
      },
      recordBackgroundRuns: () => {
        const runs: unknown[] = [];
        const handlers = Reflect.get(machineClient, 'rpcHandlerManager') as RpcHandlerManager;
        registerCapabilitiesHandlers(handlers);
        handlers.registerHandler(SESSION_RPC_METHODS.EXECUTION_RUN_START,
          async (request: { instructions?: string }, context) => {
            runs.push({ instructions: request.instructions, rules: context?.localActionContext?.callerInputConstraints });
            return { runId: `run-${runs.length}`, callId: `call-${runs.length}`, sidechainId: `side-${runs.length}` };
          });
        return runs;
      },
      measureComputer: async () => {
        const native = await createLinuxVitalsFixture();
        const sampler = createMachineVitalsSampler({ readers: createLinuxMachineVitalsReader({ root: native.root }),
          historyStore: await createMinuteHistoryStore({ directory: native.root }),
          readPolicy: () => MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode: 'always' } }) });
        onTestFinished(async () => { await sampler.stop(); await native.cleanup(); });
        registerDaemonMachineVitalsRpcHandlers(Reflect.get(machineClient, 'rpcHandlerManager') as RpcHandlerManager, { machineId, sampler,
          target: () => ({ serverId: serverIdentityId, machineId, installationId, custodianAccountId: account.id }) });
        await sampler.start();
      },
      readSessionActive: async () => (await db.session.findUnique({ where: { id: session.id }, select: { active: true } }))?.active,
      endSession: async byPerson => {
        const stopped = createSessionOwnerMetadataV1({ metadata: { ...metadata, ...(byPerson ? {
          sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'person-stop', requestedAtMs: 1 } } : {}) } });
        if (!stopped.ok) throw new Error('Canonical owner metadata fixture refused');
        await db.session.update({ where: { id: session.id }, data: { active: false,
          ownerMetadata: encodeSessionOwnerMetadataEnvelopeV1(sealSessionOwnerMetadataEnvelopeV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: { type: 'dataKey', machineKey: account.encryption.machineKey },
            ownerMetadata: { ...stopped.ownerMetadata, ...ownerMetadataIdentity }, randomBytes: tweetnacl.randomBytes })) } });
      },
      activateWaitingInput: async (localId, expected = { status: 'activated' }, other) => {
        const sessionId = other?.sessionId ?? session.id;
        const row = await db.session.findUniqueOrThrow({ where: { id: sessionId },
          select: { pendingActivationRequestId: true, pendingActivationStatus: true, pendingVersion: true } });
        expect(row).toMatchObject({ pendingActivationStatus: 'waiting', pendingActivationRequestId: localId });
        const result = await runWithServerHttpBaseUrl(address, () => activatePendingInactiveSession({
          credentials: installed, machineId, sessionId, requestId: localId, pendingVersion: row.pendingVersion,
          resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId }),
          spawnSessionForInternalResume: other?.spawnSession ?? spawnSession,
        }));
        expect(result, JSON.stringify(result)).toMatchObject(expected);
      },
      finishSessionInput: async (localId, waitsForReply = true) => {
        // Model the runner taking the exact admitted input and publishing a terminal result.
        const key = { sessionId: session.id, localId };
        const pending = await vi.waitFor(async () => {
          const row = await db.sessionPendingMessage.findUnique({ where: { sessionId_localId: key } });
          if (!row) throw new Error('SDK input has not reached Pending');
          return row;
        }, { interval: 25, timeout: 5000 });
        const authentication = createPresentUserSessionAccessAuthentication();
        const publisherAuthority = { sessionId: session.id, accountId: account.id, machineId, committedFence: session.lastActiveAt };
        const context = { ...key, actorUserId: account.id, publisherAuthority };
        expect(await materializeNextPendingMessage({ ...context, deliveryState: 'provider',
          deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' })).toMatchObject({ ok: true, didMaterialize: true });
        const content = SessionStoredMessageContentSchema.parse(pending.content);
        expect(await settlePendingInputAdmission({ ...context, decision: { kind: 'admit', finalContent: content,
          ...(waitsForReply ? { validation: { reply: { mode: 'wait' } } } : {}) } })).toMatchObject({ ok: true, result: { status: 'accepted' } });
        const message = await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: key } });
        const turnId = randomUUID();
        expect(await applySessionTurnMutation({ actorUserId: account.id, authentication, mutation: {
          v: 1, sessionId: session.id, turnId, mutationId: randomUUID(), action: 'begin', observedAt: Date.now(),
          startingInputId: localId, transcriptAnchors: { userMessageSeqs: [message.seq] },
        } })).toMatchObject({ ok: true });
        expect(await resolveAcceptedPendingDelivery({ ...context, acceptedDelivery: content,
          acceptedTurn: { kind: 'newTurn', turnId } })).toMatchObject({ ok: true, didResolve: true });
        if (!waitsForReply) return;
        expect(await inTx(tx => mutateSessionMessageReplyInTx(tx, {
          accountId: account.id, authentication, publisherAuthority,
          mutation: { v: 1, sessionId: session.id, requestSessionId: session.id, requestLocalId: localId,
            operation: { kind: 'fulfill', turnId, outcome: { kind: 'pass' } } },
        }))).toMatchObject({ ok: true, progress: { outcome: { kind: 'pass' } } });
      },
      openApp: answers => {
        const reached: string[] = [];
        vi.spyOn(machineClient, 'hasConnectedClientRpcHandler').mockReturnValue(true);
        vi.spyOn(machineClient, 'callConnectedClientRpc').mockImplementation(async (_method, raw, options) => {
          const { actionId } = UiActionDispatchRequestV1Schema.parse(raw);
          reached.push(actionId); options.onIssued?.();
          const result = answers[actionId];
          return result ? { ok: true, answeringClientId: 'app', result: { v: 1, execution: { ok: true, result } } as never }
            : { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
        });
        return reached;
      },
      seedConfiguredAgent: async (record, person = account) => {
        const mode = person.encryption ? 'e2ee' : 'plain';
        const content = sealAcpCatalogContentV1({
          writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
          mode, material: person.encryption && { type: 'dataKey', machineKey: person.encryption.machineKey }, record,
        });
        await db.userKVStore.create({ data: { accountId: person.id, key: ACP_CATALOG_ACCOUNT_ROW_KEY_V1, version: 1,
          value: new TextEncoder().encode(JSON.stringify(content)) } });
      },
      seedSavedSecret: async (person = account) => {
        const { prepareSavedSecretResourceCreateForOperation } = await import('@/settings/secrets/hydrateSavedSecretCatalog');
        const payload = await prepareSavedSecretResourceCreateForOperation({
          credentials: { token: person.token, encryption: person.encryption },
          accountId: person.id, accountMode: person.encryption ? 'e2ee' : 'plain', resourceId: randomUUID(),
          displayName: 'Admission fixture', kind: 'apiKey', value: 'fixture-only', serverHttpBaseUrl: address,
        });
        const response = await app.inject({ method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.create', 'POST'),
          headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), authorization: 'Bearer ' + person.token }, payload });
        expect(response.statusCode, response.body).toBe(200);
        return SharedSavedSecretMutationOutputV1Schema.parse(response.json());
      },
      pluginRuns: () => pluginRuns,
      finishReviewWorkflow: (runId, outcome) => finishReviewWorkflow(runId, { ...primaryConnection, machineId, credentials: installed,
        client: machineClient, record: installationRecord }, outcome),
      readReview: reviewId => runWithServerHttpBaseUrl(address, async () => {
        const row = await createAccountArtifactStore({ credentials: installed, serverIdentityId,
          getAccountEncryptionMode: async () => 'e2ee' }).read(reviewId, { prepareRecipients: false });
        if (!row) throw new Error('Missing Review');
        return openReviewArtifactV1(row);
      }),
      requireApproval });
    // The computer that starts Sessions reads its plugins from the Home it is connected to.
    await (startsSessions || reviewAgents ? runWithServerHttpBaseUrl(address, runCase) : runCase());
  } finally {
    for (const dispose of disposeReviewRunHandlers) await dispose();
    await reviewDaemon?.close();
    await approvalAcknowledgement.close();
    try { await (gitRuntime ? gitRuntime.dispose() : pluginRuntimeController.shutdown()); }
    finally { env.restore(); reloadConfiguration(); }
    for (const client of additionalDaemons) client.disconnect();
    daemon?.disconnect(); await io.close(); await app.close();
    resetActiveAccountSettingsSnapshotForTests();
    await patIngress?.close();
    restoreHttp?.(); vi.unstubAllGlobals(); vi.restoreAllMocks(); await sqlite.close();
  }
}

const search = { query: { v: 1, query: 'canary', scope: { type: 'global' }, mode: 'deep' }, mode: 'auto' };
const appAnswers = {
  'search.conversations': { hits: [], machines: [{ machineId: APP_CANARY, status: 'partial' }] },
  'workspace.tabs.open': { ok: true },
  'files.save': { status: 'saved' },
};
const readApprovals = async (accountId: string) => (await db.artifact.findMany({ where: { accountId } })).map(row => row.id);

/** Calls an Action that asks its person first, and returns once its Ask is saved. */
async function hold(accountId: string, call: (actionId: string, input: object) => Promise<string>, actionId: string, input: object) {
  const before = await readApprovals(accountId);
  let settled: string | undefined;
  const result = call(actionId, input).then(body => { settled = body; return body; });
  let ask: string | undefined;
  await vi.waitFor(async () => {
    ask = (await readApprovals(accountId)).find(id => !before.includes(id));
    expect(settled ?? ask, 'neither held nor answered').toBeDefined();
  }, { timeout: 20_000, interval: 25 });
  if (!ask) throw new Error(`${actionId} was answered without an Ask: ${settled}`);
  const row = await db.artifact.findUniqueOrThrow({ where: { id: ask } });
  expect(Buffer.from(row.body).toString('latin1')).not.toContain(actionId);
  return { ask, result, stillWaiting: async () => {
    // Long enough for the call to fail on reading its Ask back.
    await new Promise(resolve => setTimeout(resolve, 500));
    return settled === undefined;
  } };
}

it('refuses a remote assistant the encrypted content its own Machine can open', async () => {
  await withRemoteAssistantHome(async ({ accountId, token, machineId, sessionId, artifactId, connect, own }) => {
    const call = await connect(token);
    const refused: ReadonlyArray<readonly [string, object]> = [
      ...sessionReaders.map(actionId => [actionId, { sessionId }] as const),
      ['artifact.get', { artifactId }],
      ['memory.search', { machineId, query: { v: 1, query: 'canary', scope: { type: 'global' }, mode: 'deep' } }],
      ['execution.run.get', { sessionId: null, runId: 'detached-run', includeStructured: true }],
      ['session.status.get', { sessionId }],
      ['session.list', {}],
    ];
    const before = await readApprovals(accountId);
    for (const [actionId, input] of refused) {
      const body = await call(actionId, input);
      for (const canary of canaries) expect.soft(body, actionId).not.toContain(canary);
      expect.soft(body, actionId).toContain('e2ee_machine_required');
    }
    expect(await readApprovals(accountId)).toEqual(before);

    // Metadata still works.
    expect.soft(await call('machines.list', {})).toContain(machineId);

    // A held Action is still saved for its person, as ciphertext, and they can decide it.
    const held = await call('artifact.create', { header: { title: 'held' }, body: 'canary-held-write-5b1d' });
    const [ask, ...others] = (await readApprovals(accountId)).filter(id => !before.includes(id));
    expect(others, held).toEqual([]);
    expect(held).toContain(ask);
    const row = await db.artifact.findUniqueOrThrow({ where: { id: ask } });
    expect(Buffer.from(row.body).toString('latin1')).not.toContain('canary-held-write-5b1d');
    expect(await call('approval.request.get', { artifactId: ask })).not.toContain('canary-held-write-5b1d');
    expect(await own('approval.request.decide', { artifactId: ask, decision: 'approve' })).toMatchObject({ ok: true });
  });
}, 90_000);

it('sends encrypted SDK input and wakes the same Session after Stop', async () => {
  await withRemoteAssistantHome(async ({ sdk, machineId, sessionId, mountSessionRunner, readSessionActive, activateWaitingInput }) => {
    await mountSessionRunner({ acceptInput: true });
    const client = await sdk('encrypted');
    try {
      const session = client.sessions.get(sessionId);
      await expect(session.send('Input for the running Session')).resolves.toMatchObject({ status: 'accepted' });
      await expect(client.machine(machineId).sessions.get(sessionId).stop()).resolves.toMatchObject({ stopped: true });
      await expect(readSessionActive()).resolves.toBe(false);
      const sent = await session.send('Input that wakes the same Session');
      expect(sent, JSON.stringify(sent)).toMatchObject({ status: 'accepted' });
      if (sent.status !== 'accepted') throw new Error('SDK input was not accepted');
      await activateWaitingInput(sent.localId);
      await expect(readSessionActive()).resolves.toBe(true);
    } finally {
      await client.close();
    }
  });
}, 90_000);

// Before the cases that load the Claude plugin: they unload it at their end, and a wake needs the Session's Agent.
it("wakes an idle Session for a limited token's message, and leaves one its person stopped", async () => {
  await withRemoteAssistantHome(async ({ permittedSdk, sessionId, mountSessionRunner, endSession, activateWaitingInput, finishSessionInput, readSessionActive }) => {
    await mountSessionRunner({ acceptInput: true });
    const client = await permittedSdk();
    try {
      const session = client.sessions.get(sessionId);
      await endSession();
      const first = await session.send('Wake up');
      expect(first, JSON.stringify(first)).toMatchObject({ status: 'accepted' });
      if (first.status !== 'accepted') throw new Error('Input was not accepted');
      await activateWaitingInput(first.localId);
      expect(await readSessionActive()).toBe(true);

      await finishSessionInput(first.localId, false);
      await endSession(true);
      const held = await session.send('Are you there?').then(value => JSON.stringify(value), error => String(error));
      expect.soft(held).toContain('held_by_person');
      expect.soft(held).not.toContain('credential_scope_denied');
      expect(await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { active: true, pendingActivationStatus: true } }))
        .not.toMatchObject({ pendingActivationStatus: 'waiting' });
      expect(await readSessionActive()).toBe(false);
    } finally {
      await client.close();
    }
  });
}, 90_000);

it('rejects a pending wake proof copied to a different message in a Session with an anonymous key', async () => {
  await withRemoteAssistantHome(async ({ sdk, sessionId, mountSessionRunner, endSession, activateWaitingInput, readSessionActive }) => {
    await mountSessionRunner({ acceptInput: true });
    const client = await sdk('encrypted');
    try {
      const session = client.sessions.get(sessionId);
      const send = async (message: string) => {
        const sent = await session.send(message);
        expect(sent, JSON.stringify(sent)).toMatchObject({ status: 'accepted' });
        if (sent.status !== 'accepted') throw new Error('Input was not accepted');
        return { sessionId_localId: { sessionId, localId: sent.localId } };
      };
      await endSession();
      const first = await send('Wake up');
      await activateWaitingInput(first.sessionId_localId.localId);
      expect(await readSessionActive()).toBe(true);

      await endSession();
      const second = await send('Wake up again');
      const { content } = await db.sessionPendingMessage.findUniqueOrThrow({ where: first, select: { content: true } });
      await db.sessionPendingMessage.update({ where: second, data: { content: content! } });
      await activateWaitingInput(second.sessionId_localId.localId, { status: 'rejected' });
      expect(await readSessionActive()).toBe(false);
    } finally {
      await client.close();
    }
  }, { anonymousSessionKey: true });
}, 90_000);

it("wakes an idle chat for a visitor's message, and leaves one its person stopped", async () => {
  await withRemoteAssistantHome(async ({ permittedSdk, openPage, askForStart, sessionId, mountSessionRunner, endSession, activateWaitingInput, readSessionActive }) => {
    await mountSessionRunner({ acceptInput: true });
    const config = { ...embedConfig, newChat: null };
    const client = await permittedSdk({ embedConfig: config, grant: buildEmbedParentGrantV1({ send: true, approve: false, changeModel: false,
      models: null, permissionModes: ['default'], sites: ['https://crm.example'], create: null, targets: { sessions: [sessionId], machines: [] } }, config) });
    try {
      const page = await openPage();
      const credential = await client.embed.createCredential({ sessionId, embedPublicKey: page.embedPublicKey, expiresInSeconds: 900 });
      await endSession();
      const sent = await page.send(credential, 'Anybody there?');
      expect(sent.status, sent.body).toBe(200);
      await activateWaitingInput(sent.localId);
      expect(await readSessionActive()).toBe(true);

      await endSession(true);
      const late = await page.send(credential, 'Are you still there?');
      expect(await page.readHold(credential, late.localId)).toBeUndefined();
      await activateWaitingInput(late.localId, { status: 'not-needed', reason: 'held' });
      expect(await readSessionActive()).toBe(false);
      // The message stays for its person, and the page says that it waits for somebody.
      expect(await page.readHold(credential, late.localId)).toBe('waits_for_person');
      await askForStart(late.localId);
      await activateWaitingInput(late.localId);
      expect(await readSessionActive()).toBe(true);
    } finally {
      await client.close();
    }
  });
}, 90_000);

it('uses the owner computer for an encrypted Embed’s choices and retains its exact Session scope', async () => {
  await withRemoteAssistantHome(async ({ permittedSdk, openPage, sessionId, mountSessionRunner, command, registerComputerKey, signWithAnotherComputer }) => {
    await mountSessionRunner({ acceptInput: true });
    await registerComputerKey();
    const config = { ...embedConfig, newChat: null };
    const grant = buildEmbedParentGrantV1({ send: true, approve: false, changeModel: true,
      models: null, permissionModes: ['default', 'read-only'], sites: ['https://crm.example'], create: null,
      targets: { sessions: [sessionId], machines: [] } }, config);
    let parentTokenId = '';
    const parent = await permittedSdk({ embedConfig: config, grant, issued: (_token, tokenId) => { parentTokenId = tokenId; } });
    const page = await openPage();
    const credential = await parent.embed.createCredential({ sessionId, embedPublicKey: page.embedPublicKey, expiresInSeconds: 900 });
    const read = () => page.executeExisting(credential, 'action.options.resolve', {
      actionId: 'session.permission_mode.set', optionsSourceId: 'sessions.composer.available', fieldPath: 'permissionMode', sessionId,
    });
    const setMode = (permissionMode: 'read_only') =>
      page.executeExisting(credential, 'session.permission_mode.set', { sessionId, permissionMode });
    try {
      await expect.soft(read()).resolves.toMatchObject({ ok: true, result: { composerOptionsInput: { permissionMode: 'default' } } });
      await expect.soft(setMode('read_only')).resolves.toMatchObject({ ok: true, result: { sessionId, permissionMode: 'read-only' } });
      await expect.soft(read()).resolves.toMatchObject({ ok: true, result: { composerOptionsInput: { permissionMode: 'read-only' } } });
      // Its person adds a computer and signs the Embed's rules again. The open Page keeps the credential the Embed made before.
      await signWithAnotherComputer(parentTokenId);
      await expect.soft(read()).resolves.toMatchObject({ ok: true, result: { composerOptionsInput: { permissionMode: 'read-only' } } });
      // Changed rules end that credential. The Embed makes the next one under the new statement.
      const renewed = await command('account.apiTokens.update', { tokenId: parentTokenId, grant: { ...grant, permissionModes: ['default', 'read-only', 'plan'] } }, 'account');
      expect(renewed, JSON.stringify(renewed)).toMatchObject({ ok: true });
      await expect.soft(read()).rejects.toThrow('invalid_token');
      const reloadedPage = await openPage();
      const reloadedCredential = await parent.embed.createCredential({ sessionId, embedPublicKey: reloadedPage.embedPublicKey, expiresInSeconds: 900 });
      await expect(reloadedPage.executeExisting(reloadedCredential, 'session.permission_mode.set', { sessionId, permissionMode: 'default' }))
        .resolves.toMatchObject({ ok: true, result: { sessionId, permissionMode: 'default' } });
      await expect.soft(reloadedPage.executeExisting(reloadedCredential, 'session.permission_mode.set', { sessionId, permissionMode: 'yolo' }))
        .resolves.toMatchObject({ ok: false });
      await expect(reloadedPage.executeExisting(reloadedCredential, 'action.options.resolve', {
        actionId: 'session.permission_mode.set', optionsSourceId: 'sessions.composer.available', fieldPath: 'permissionMode', sessionId: randomUUID(),
      })).resolves.toMatchObject({ ok: false });
    } finally {
      await parent.close();
    }
  });
}, 90_000);

it('waits for the exact encrypted SDK input to receive its reply', async () => {
  await withRemoteAssistantHome(async ({ sdk, sessionId, mountSessionRunner, finishSessionInput }) => {
    await mountSessionRunner({ acceptInput: true });
    const client = await sdk('encrypted');
    const localId = randomUUID();
    try {
      const observed = client.sessions.get(sessionId).sendAndWait('Input with a reply', { localId, timeoutSeconds: 10 });
      await Promise.all([
        finishSessionInput(localId),
        observed.then(result => expect(result, JSON.stringify(result)).toMatchObject({ status: 'replied', localId, outcome: { kind: 'pass' } })),
      ]);
    } finally {
      await client.close();
    }
  });
}, 90_000);

it('lists Sessions for a remote assistant whose person allowed encrypted content', async () => {
  await withRemoteAssistantHome(async ({ token, sessionId, connect }) => {
    const call = await connect(token, true);
    const listed = await call('session.list', {});
    expect(listed).toContain(sessionId);
    expect(listed).toContain(TITLE_CANARY);
  });
}, 90_000);

it('lists exactly the Sessions a limited remote assistant was given, and opens what it may open', async () => {
  await withRemoteAssistantHome(async ({ serverId, accountId, token, machineId, sessionId, connect, callHome }) => {
    const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: machineId } });
    // This computer has no key for these: they show their ID and state, never a title.
    const add = (minutes: number) => db.session.create({ data: { accountId, tag: randomUUID(), encryptionMode: 'e2ee',
      metadata: encodeBase64(randomBytes(64)), meaningfulActivityAt: new Date(Date.now() + minutes * 60_000) } });
    const [withheld, locked, held] = [await add(3), await add(2), await add(1)];
    await db.sessionPin.create({ data: { accountId, sessionId: withheld.id } });
    await db.accessKey.create({ data: { accountId, machineId, sessionId: held.id, data: 'opaque' } });
    await db.session.update({ where: { id: held.id }, data: { runtimeMachineTarget: { homeId: serverId, accountId, sessionId: held.id, machineId, installationId: installationId! } } });
    const limited = (sessions: string[], machines: string[], ids = ['session.list']): ApiTokenGrantV1 => ({ ...API_TOKEN_FULL_GRANT_V1,
      actions: { families: [], ids }, targets: { sessions, machines } });
    const grant = limited([sessionId, locked.id], [machineId]);
    const read = (body: string) => {
      const { result } = JSON.parse(body);
      expect(result.isError, body).toBeFalsy();
      return JSON.parse(result.content[0].text) as { sessions: { id?: string; sessionId?: string; title?: string }[]; hasNext: boolean; nextCursor: string };
    };
    const ids = (page: ReturnType<typeof read>) => page.sessions.map(session => session.id ?? session.sessionId);
    const call = await connect(token, true, grant);
    // The Home finds the computer that opens the list when the assistant names none.
    for (const target of [{ machineId }, {}]) {
      const body = await call('session.list', {}, target);
      expect(ids(read(body))).toEqual([locked.id, held.id, sessionId]);
      expect(body).toContain(TITLE_CANARY);
      expect(body).not.toContain(withheld.id);
    }
    const seen: unknown[] = [];
    for (let cursor: string | undefined; ;) {
      const page = read(await call('session.list', { limit: 1, ...(cursor ? { cursor } : {}) }));
      seen.push(...ids(page));
      if (!page.hasNext) break;
      cursor = page.nextCursor;
    }
    expect(seen).toEqual([locked.id, held.id, sessionId]);
    const filtered = await call('session.list', { view: 'awareness', query: { v: 1, storage: 'active', includeInactive: true, scope: 'all_accessible',
      attention: 'any', audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, includeAttention: true } });
    expect(filtered).toContain(held.id);
    expect(filtered).not.toContain(withheld.id);
    // A Project filter needs the Account's Project rows. The assistant learns that its own limit is the reason.
    const byProject = await call('session.list', { project: { serverId, projectKey: 'atlas' } });
    expect(byProject).toContain('credential_scope_denied');
    expect(byProject).toContain('This connection is not allowed to use that Action.');
    await db.session.delete({ where: { id: locked.id } });
    expect(ids(read(await call('session.list', {})))).toEqual([held.id, sessionId]);

    // Sessions alone are enough: any own computer opens the list.
    const byName = await connect(token, true, limited([sessionId], []));
    expect(ids(read(await byName('session.list', {}, {})))).toEqual([sessionId]);

    const unread = await connect(token, undefined, grant);
    expect(await unread('session.list', {})).toContain('e2ee_machine_required');
    const other = await connect(token, true, limited([sessionId], [machineId], ['machines.list']));
    expect(await other('session.list', {})).toContain('credential_scope_denied');

    // An API token of its own doesn't read encrypted content, limited or not.
    const tokenId = randomUUID();
    const pat = await auth.createApiToken({ accountId, tokenId, grant,
      label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, 'Limited script') });
    const answer = await callHome(pat.token, 'session.list', {});
    expect(answer).not.toContain(withheld.id);
    expect(answer).not.toContain(TITLE_CANARY);
  });
}, 90_000);

it('lists the documents for a remote assistant that was given List artifacts by name', async () => {
  await withRemoteAssistantHome(async ({ token, artifactId, connect }) => {
    for (const grant of [API_TOKEN_FULL_GRANT_V1, { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['artifact.list'] } }]) {
      const listed = await (await connect(token, true, grant))('artifact.list', {});
      expect(JSON.parse(listed).result.isError, listed).toBeFalsy();
      expect(listed).toContain(artifactId);
      expect(listed).toContain(ARTIFACT_CANARY);
    }
  });
}, 90_000);

it('offers form choices to a remote assistant that was given its Actions by name, and no saved Workflow to a limited one', async () => {
  await withRemoteAssistantHome(async ({ token, machineId, sessionId, connect, saveWorkflow }) => {
    await saveWorkflow();
    const choices = async (grant: ApiTokenGrantV1, optionsSourceId: string) =>
      await (await connect(token, true, grant))('action.options.resolve', { optionsSourceId });
    const named: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [
      'action.options.resolve', 'session.list', 'session.message.send', 'session.spawn_new', 'workflow.definition.get'] } };
    for (const [optionsSourceId, expected] of [['sessions.spawn.machines.available', machineId], ['sessions.ids', sessionId]] as const) {
      const offered = await choices(named, optionsSourceId);
      expect.soft(JSON.parse(offered).result.isError, `${optionsSourceId} ${offered}`).toBeFalsy();
      expect.soft(offered, optionsSourceId).toContain(expected);
    }
    const saved = await choices(named, 'workflows.references.available');
    expect.soft(JSON.parse(saved).result.isError, saved).toBeFalsy();
    const limited = await choices({ ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [], machines: [machineId] } }, 'workflows.references.available');
    expect.soft(limited).toContain('credential_scope_denied');
    expect.soft(limited).toContain('The token does not allow access to this target.');
  });
}, 90_000);

it("offers a remote assistant the volumes of its person's computer", async () => {
  await withRemoteAssistantHome(async ({ serverId, token, machineId, sessionId, connect, measureComputer }) => {
    await measureComputer();
    const volumes = (computer: string) => ({ optionsSourceId: 'machines.volumes.available', draftInput: { machine: { serverId, machineId: computer } } });
    const limited = (sessions: string[], machines: string[]): ApiTokenGrantV1 => ({ ...API_TOKEN_FULL_GRANT_V1, targets: { sessions, machines } });
    for (const grant of [API_TOKEN_FULL_GRANT_V1, limited([], [machineId])]) {
      const offered = await (await connect(token, true, grant))('action.options.resolve', volumes(machineId));
      expect(JSON.parse(offered).result.isError, offered).toBeFalsy();
      expect(JSON.parse(JSON.parse(offered).result.content[0].text)).toMatchObject({ options: [{ value: '8:1', description: '/' }] });
    }
    // Neither another computer nor the computer of a chosen Session was given.
    expect(await (await connect(token, true, limited([], [machineId])))('action.options.resolve', volumes(randomUUID()))).toContain('credential_scope_denied');
    expect(await (await connect(token, true, limited([sessionId], [])))('action.options.resolve', volumes(machineId))).toContain('credential_scope_denied');
  });
}, 90_000);

it('changes Follow defaults and Session tags for a remote assistant on the first call, and still asks where the person wants it', async () => {
  await withRemoteAssistantHome(async ({ accountId, token, sessionId, connect, requireApproval }) => {
    const call = await connect(token, true);
    const defaults = { assigned: true, direct: true, team: false, group: false };
    const saved = await call('follow.preferences.set', defaults, {});
    expect.soft(JSON.parse(saved).result.isError, saved).toBeFalsy();
    const tagged = await call('session.tags.set', { sessionIds: [sessionId], tagIds: [] }, {});
    expect.soft(JSON.parse(tagged).result.isError, tagged).toBeFalsy();
    expect.soft(await call('follow.preferences.get', {}, {})).toContain('\\"team\\":false');
    await requireApproval('follow.preferences.set');
    const before = await readApprovals(accountId);
    const held = await call('follow.preferences.set', { ...defaults, direct: false }, {});
    const asked = (await readApprovals(accountId)).filter(id => !before.includes(id));
    expect(asked).toHaveLength(1);
    expect(held).toContain(asked[0]);
    expect(await call('follow.preferences.get', {}, {})).toContain('\\"direct\\":true');
  });
}, 90_000);

it('gives a limited remote assistant none of the lists that answer for the whole Account', async () => {
  await withRemoteAssistantHome(async ({ token, machineId, artifactId, connect, saveWorkflow, seedSavedSecret }) => {
    const [automationId, { resourceId: secretId }] = [await saveWorkflow(), await seedSavedSecret()];
    const lists: readonly [string, object, string?][] = [['workflow.trigger.list', { scope: 'account_all' }, automationId], ['secrets.list', {}, secretId],
      ['roles.list', {}], ['boards.list', {}], ['connectedServices.accounts.list', {}], ['usage.query', { queries: [{ period: { relative: 'all' }, metric: 'tokens' }] }]];
    const limited = await connect(token, true, { ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [], machines: [machineId] } });
    const full = await connect(token, true);
    for (const [actionId, input, saved] of lists) {
      const answered = await full(actionId, input);
      expect(JSON.parse(answered).result.isError, answered).toBeFalsy();
      if (saved) expect(answered).toContain(saved);
      const refused = await limited(actionId, input);
      expect.soft(refused, actionId).toContain('credential_scope_denied');
      expect.soft(refused, actionId).toContain('This connection is not allowed to use that Action.');
      if (saved) expect.soft(refused, actionId).not.toContain(saved);
    }
    // One thing it can name, and what Happier itself offers, stay open to it.
    expect(await limited('artifact.get', { artifactId })).toContain(ARTIFACT_CANARY);
    for (const actionId of ['connectedServices.catalog.list', 'workflow.starters.list', 'settings.list']) expect(JSON.parse(await limited(actionId, {})).result.isError, actionId).toBeFalsy();
  });
}, 90_000);

it('changes only what belongs to the computer a remote assistant was given, and still starts a saved Workflow', async () => {
  await withRemoteAssistantHome(async ({ accountId, token, machineId, sessionId, connect, saveWorkflow }) => {
    const automationId = await saveWorkflow();
    const elsewhere = await db.session.create({ data: { accountId, tag: randomUUID(), encryptionMode: 'e2ee', metadata: encodeBase64(randomBytes(64)) } });
    const computer = await db.machine.create({ data: { id: randomUUID(), accountId, installationId: randomUUID(), metadata: 'opaque', active: true } });
    const name = 'Ada Lovelace';
    const follow = (id: string) => ({ receiver: { kind: 'account' }, source: { kind: 'session', sessionId: id }, policy: { preset: 'important' } }) as const;
    const calls = { remove: ['workflow.trigger.remove', { automationId }], rename: ['account.name.set', { name }], tag: ['session.tags.create', { tagKey: 'later', sortKey: 'a', display: { t: 'encrypted', c: 'opaque' } }],
      profile: ['account.profile.get', {}], tags: ['session.tags.list', {}],
      session: ['follow.set', follow(elsewhere.id)], hours: ['machines.maintenance.get', { machineId: computer.id }] } as const;
    const ids = ['workflow.trigger.run_now', 'session.tags.set', ...Object.values(calls).map(([actionId]) => actionId)];
    const limited = await connect(token, true, { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids }, targets: { sessions: [], machines: [machineId] } });
    for (const [actionId, input] of Object.values(calls)) {
      const refused = await limited(actionId, input);
      expect.soft(refused, actionId).toContain('credential_scope_denied');
      // Named by the Home for the whole connection, by the executor for one place.
      expect.soft(refused, actionId).toMatch(/not allowed to use that Action\.|does not allow access to this target\./);
    }
    expect.soft(await db.automation.count({ where: { id: automationId } })).toBe(1);
    expect.soft(await db.account.count({ where: { id: accountId, firstName: { startsWith: 'Ada' } } })).toBe(0);
    // What belongs to its computer, and the Workflow its person saved, stay open to it.
    for (const [actionId, input] of [['session.tags.set', { sessionIds: [sessionId], tagIds: [] }], ['follow.set', follow(sessionId)]] as const) {
      const own = await limited(actionId, input);
      expect.soft(JSON.parse(own).result.isError, `${actionId}: ${own}`).toBeFalsy();
    }
    const both = await limited('session.tags.set', { sessionIds: [sessionId, elsewhere.id], tagIds: [] });
    expect.soft(JSON.parse(both).result.isError, both).toBe(true);
    const started = await limited('workflow.trigger.run_now', { automationId });
    expect(JSON.parse(started).result.isError, started).toBeFalsy();
    expect(await db.automationRun.count({ where: { accountId } })).toBe(1);
    // A connection without chosen computers keeps what its person picked.
    const picked = await connect(token, true, { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids } });
    const removed = await picked('workflow.trigger.remove', { automationId });
    expect(JSON.parse(removed).result.isError, removed).toBeFalsy();
  });
}, 90_000);

it('lists exactly the computers a limited remote assistant was given, and no Workflows', async () => {
  await withRemoteAssistantHome(async ({ accountId, token, machineId, sessionId, connect, own, saveWorkflow }) => {
    const other = await db.machine.create({ data: { id: randomUUID(), accountId, installationId: randomUUID(), metadata: 'opaque', active: true } });
    const automationId = await saveWorkflow();
    const asked = await own('workflow.trigger.run_now', { automationId }) as { result?: { artifactId?: string } };
    await own('approval.request.decide', { artifactId: asked.result?.artifactId, decision: 'approve' });
    const run = await db.automationRun.findFirstOrThrow({ where: { accountId }, select: { id: true } });
    const definitionId = randomUUID();
    expect(await own('workflow.definition.create', { definitionId, metadata: { title: 'Look around' }, definition: { version: 1,
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      blocks: [{ kind: 'step', id: 'work', document: { text: 'Look around', references: [], attachments: [] } }] } })).toMatchObject({ ok: true });
    const open = (targets: ApiTokenGrantV1['targets']) => connect(token, true, { ...API_TOKEN_FULL_GRANT_V1,
      actions: { families: [], ids: ['machines.list', 'workflow.run.list', 'workflow.definition.list'] }, targets });
    const read = (body: string) => {
      const { result } = JSON.parse(body);
      expect(result.isError, body).toBeFalsy();
      return JSON.parse(result.content[0].text);
    };
    const computers = (body: string) => read(body).items.map((item: { id: string }) => item.id).sort();
    const refused = (body: string) => {
      expect.soft(body).toContain('credential_scope_denied');
      expect.soft(body).toContain('This connection is not allowed to use that Action.');
      for (const id of [other.id, other.installationId!, run.id, definitionId]) expect.soft(body).not.toContain(id);
    };
    const full = await open(null);
    const [one, two, sessionsOnly] = [await open({ sessions: [], machines: [machineId] }),
      await open({ sessions: [sessionId], machines: [machineId, other.id] }), await open({ sessions: [sessionId], machines: [] })];
    // The Home finds the computer that opens the list when the assistant names none.
    for (const target of [{ machineId }, {}]) {
      expect(computers(await full('machines.list', {}, target))).toEqual([machineId, other.id].sort());
      expect(JSON.stringify(read(await full('workflow.run.list', {}, target)))).toContain(run.id);
      expect(JSON.stringify(read(await full('workflow.definition.list', {}, target)))).toContain(definitionId);
      const body = await one('machines.list', {}, target);
      expect.soft(computers(body)).toEqual([machineId]);
      expect.soft(body).not.toContain(other.id);
      expect.soft(body).not.toContain(other.installationId!);
      expect(computers(await two('machines.list', {}, target))).toEqual([machineId, other.id].sort());
      refused(await sessionsOnly('machines.list', {}, target));
      for (const call of [one, two, sessionsOnly]) for (const actionId of ['workflow.run.list', 'workflow.definition.list']) refused(await call(actionId, {}, target));
    }
  });
}, 90_000);

it("never asks the person's open app for a remote assistant", async () => {
  await withRemoteAssistantHome(async ({ token, connect, openApp, own }) => {
    const call = await connect(token);
    // App closed: refused for the same reason, not for the missing app.
    expect.soft(await call('search.conversations', search)).toContain('e2ee_machine_required');

    const reached = openApp(appAnswers);
    expect(JSON.stringify(await own('search.conversations', search))).toContain(APP_CANARY);
    expect(reached.splice(0)).toEqual(['search.conversations']);
    for (const [actionId, input] of [['search.conversations', search], ['workspace.tabs.open', { href: '/settings' }]] as const) {
      const body = await call(actionId, input);
      expect.soft(body, actionId).not.toContain(APP_CANARY);
      expect.soft(body, actionId).toContain('e2ee_machine_required');
    }
    expect.soft(reached).toEqual([]);

    // A file Action in the app works as before.
    expect.soft(await call('files.save', { fileName: 'notes.txt', source: { kind: 'text', text: 'from the assistant' } })).toContain('saved');
    expect.soft(reached).toEqual(['files.save']);
  });
}, 90_000);

it('asks before a connected assistant sends to a Session on the chosen Machine', async () => {
  await withRemoteAssistantHome(async ({ accountId, token, connect, command, own, changeProfile, sessionId, mountSessionRunner }) => {
    await mountSessionRunner({ acceptInput: true });
    const rules = { name: 'Assistant rules', unlistedDefault: 'off' as const,
      actions: { 'session.message.send': { enabled: true as const, approvalRequiredSurfaces: ['mcp' as const] } } };
    const first = await changeProfile({ kind: 'create', profile: rules });
    const call = await connect(token, true, materializeApiTokenApprovalProfileGrantV1({ ...API_TOKEN_FULL_GRANT_V1, approve: true }, first));
    const { id: tokenId } = await db.accountApiToken.findFirstOrThrow({ where: { accountId }, select: { id: true } });
    await changeProfile({ kind: 'update', id: first.id, expectedRevision: first.revision,
      profile: { ...rules, name: 'Updated assistant rules' } });
    const saved = await command('account.apiTokens.approvalProfile.retry', { tokenId, profileId: first.id });
    expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });

    const input = { sessionId, message: 'A message held for approval', reply: 'none' };
    const pending = () => db.sessionPendingMessage.count({ where: { sessionId } });
    const before = await pending();
    const held = await hold(accountId, call, 'session.message.send', input);
    expect(await held.result).toContain(held.ask);
    expect(await pending()).toBe(before);
    const read = async (artifactId: string) => {
      const response = JSON.parse(await call('approval.request.get', { artifactId }));
      return JSON.parse(response.result.content[0].text);
    };
    expect(await read(held.ask)).toMatchObject({ request: { actionId: 'session.message.send', status: 'open' } });
    const approve = () => own('approval.request.decide', { artifactId: held.ask, decision: 'approve' });
    const approved = await approve();
    expect(approved, JSON.stringify(approved)).toMatchObject({ ok: true });
    await vi.waitFor(async () => expect(await read(held.ask)).toMatchObject({
      request: { status: 'executed', execution: { ok: true, result: { status: 'accepted' } } },
    }));
    await approve();
    expect(await pending()).toBe(before + 1);

    const repeated = await hold(accountId, call, 'session.message.send', input);
    expect(repeated.ask).not.toBe(held.ask);
    expect(await repeated.result).toContain(repeated.ask);
    const denied = await own('approval.request.decide', { artifactId: repeated.ask, decision: 'reject' });
    expect(denied, JSON.stringify(denied)).toMatchObject({ ok: true });
    expect(await read(repeated.ask)).toMatchObject({ request: { status: 'rejected' } });
    expect(await pending()).toBe(before + 1);
  });
}, 90_000);

it('keeps a held call waiting on its own Ask and settles it', async () => {
  await withRemoteAssistantHome(async ({ accountId, token, connect, own, requireApproval, openApp }) => {
    const call = await connect(token);
    const reached = openApp(appAnswers);
    await requireApproval('files.save');
    const save = await hold(accountId, call, 'files.save', { fileName: 'held.txt', source: { kind: 'text', text: 'held' } });
    // Its input stays with the admitting daemon invocation; the token caller
    // gets its own pending Ask (d1418ca5400, signedRootActionApproval).
    const pending = await save.result;
    expect(pending).toContain('approval_required');
    expect(pending).toContain(save.ask);
    expect(reached).toEqual([]);
    expect(await own('approval.request.decide', { artifactId: save.ask, decision: 'approve' })).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(reached).toEqual(['files.save']), { timeout: 20_000, interval: 25 });
    await vi.waitFor(async () => expect(JSON.stringify(await own('approval.request.get', { artifactId: save.ask })))
      .toContain('"status":"executed"'), { timeout: 20_000, interval: 50 });

    // Importing asks by default.
    const imported = { source: { kind: 'paste', text: JSON.stringify({ mcpServers: { held: { command: 'echo' } } }) }, dryRun: false };
    const askStatus = async (ask: string) => JSON.stringify(await own('approval.request.get', { artifactId: ask }));
    const rejected = await hold(accountId, call, 'mcp.servers.import', imported);
    expect(await rejected.result).toContain(rejected.ask);
    expect(JSON.stringify(await own('approval.request.decide', { artifactId: rejected.ask, decision: 'reject' }))).toContain('"ok":true');
    await vi.waitFor(async () => expect(await askStatus(rejected.ask)).toContain('"status":"rejected"'), { timeout: 20_000, interval: 50 });

    // It writes encrypted Settings, which this call may not open even once approved.
    const approved = await hold(accountId, call, 'mcp.servers.import', imported);
    expect(await approved.result).toContain(approved.ask);
    await own('approval.request.decide', { artifactId: approved.ask, decision: 'approve' });
    await vi.waitFor(async () => expect(await askStatus(approved.ask)).toContain('"status":"failed"'), { timeout: 20_000, interval: 50 });
    expect(await askStatus(approved.ask)).toContain('e2ee_machine_required');
  });
});

it('refuses every plugin Action before it runs or asks, and still finds it', async () => {
  await withRemoteAssistantHome(async ({ accountId, token, connect, pluginRuns }) => {
    const call = await connect(token);
    const before = await readApprovals(accountId);
    const pluginAction = 'acme.external/actions/inspect';
    // The second one isn't installed here: the refusal doesn't depend on where a plugin runs.
    for (const [actionId, input] of [[pluginAction, {}], ['acme.elsewhere/actions/inspect', {}],
      ['action.options.resolve', { actionId: pluginAction, fieldPath: 'choice' }],
      // Built-in Actions that start a plugin themselves.
      ['wait', { target: { kind: 'plugin_source', serverId: 'srv_mcp_session', pluginId: 'acme.external', sourceId: 'x' },
        condition: { kind: 'plugin', actionLocalId: 'inspect', condition: 'x' } }],
      ['workflow.anomaly.backtest', { viewRef: 'fixture-view', previewTo: 1_700_000_000_000, granularity: 'day',
        kind: 'threshold', direction: 'above', threshold: 1, seasonality: 'none' }]] as const) {
      expect.soft(await call(actionId, input), actionId).toContain('e2ee_machine_required');
    }
    expect.soft(pluginRuns()).toBe(0);
    expect.soft(await readApprovals(accountId)).toEqual(before);

    for (const [actionId, input] of [['action.spec.search', { query: 'acme.external' }],
      ['action.spec.get', { id: pluginAction }]] as const) {
      const found = await call(actionId, input);
      expect.soft(found, actionId).toContain(pluginAction);
      expect.soft(found, actionId).not.toContain('"isError":true');
    }
    // None of these calls replaced the daemon's opened Settings.
    expect(getActiveAccountSettingsSnapshot()?.settings.actionsSettingsV1?.actions).toHaveProperty(['artifact.create']);
  });
});

it('admits only a full encrypted SDK token to Agent inventory, Session history and Stop', async () => {
  await withRemoteAssistantHome(async ({ sdk, machineId, sessionId, mountSessionRunner, readSessionActive }) => {
    await mountSessionRunner();
    const client = await sdk('encrypted');
    try {
      const machine = client.machine(machineId);
      await expect.soft(machine.actions.agents.backends.list({ includeDisabled: true })).resolves.toMatchObject({
        items: expect.arrayContaining([expect.objectContaining({ agentId: 'claude' })]),
      });
      const session = machine.sessions.get(sessionId);
      const history = await session.history().then(JSON.stringify, error => String(error));
      expect.soft(history).toContain(MESSAGE_CANARY);
      await expect.soft(session.stop()).resolves.toMatchObject({ stopped: true });
      await expect.soft(readSessionActive()).resolves.toBe(false);
    } finally {
      await client.close();
    }
    for (const credential of ['keyless', 'limited'] as const) {
      const restricted = await sdk(credential);
      try {
        await expect.soft(restricted.machine(machineId).sessions.get(sessionId).history(), credential).rejects.toMatchObject({
          code: 'client_required', details: { requiredFact: 'api_token_encryption_access' },
        });
        if (credential === 'keyless') {
          await expect.soft(restricted.machines.list()).resolves.toEqual(
            expect.arrayContaining([expect.objectContaining({ id: machineId })]),
          );
        }
      } finally {
        await restricted.close();
      }
    }
  });
}, 90_000);

it.each([undefined, true] as const)('lets a limited token read its Session after it stopped, without waking it (by its person: %s)', async byPerson => {
  await withRemoteAssistantHome(async ({ permittedSdk, sessionId, mountSessionRunner, finishSessionInput, endSession, readSessionActive }) => {
    await mountSessionRunner({ acceptInput: true });
    const client = await permittedSdk({ grant: { ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [sessionId], machines: [] },
      actions: { ids: ['session.message.send', 'session.transcript.get', 'session.input.result.get'], families: [] } } });
    try {
      const session = client.sessions.get(sessionId);
      const localId = randomUUID();
      const observed = session.sendAndWait('Input with a reply', { localId, timeoutSeconds: 10 });
      await Promise.all([finishSessionInput(localId), observed.then(result => expect(result).toMatchObject({ status: 'replied', localId }))]);
      await endSession(byPerson);
      expect.soft(await session.history().then(JSON.stringify, String)).toContain(MESSAGE_CANARY);
      await expect.soft(client.actions.session.input.result.get({ sessionId, localId }, { target: { kind: 'session', sessionId } })).resolves.toMatchObject({ localId });
      expect(await readSessionActive()).toBe(false);
      expect(await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { pendingActivationStatus: true } })).not.toMatchObject({ pendingActivationStatus: 'waiting' });
    } finally {
      await client.close();
    }
  });
}, 90_000);

it('lets a limited token use only the Session its person gave it', async () => {
  await withRemoteAssistantHome(async ({ permittedSdk, machineId, sessionId, artifactId, mountSessionRunner, finishSessionInput }) => {
    await mountSessionRunner({ acceptInput: true });
    const client = await permittedSdk();
    try {
      const session = client.sessions.get(sessionId);
      expect(JSON.stringify(await session.history())).toContain(MESSAGE_CANARY);
      const localId = randomUUID();
      const observed = session.sendAndWait('Input with a reply', { localId, timeoutSeconds: 10 });
      await Promise.all([finishSessionInput(localId),
        observed.then(result => expect(result, JSON.stringify(result)).toMatchObject({ status: 'replied', localId }))]);
      const sent = await session.send('Input from a limited token');
      expect(sent, JSON.stringify(sent)).toMatchObject({ status: 'accepted' });
      // Everything else stays outside what the person allowed.
      await expect.soft(client.machine(machineId).sessions.get(sessionId).stop()).rejects.toThrow();
      await expect.soft(client.actions.artifact.get({ artifactId }, { target: { kind: 'machine', machineId } })).rejects.toThrow();
    } finally {
      await client.close();
    }
  });
}, 90_000);

it('lists only the encrypted Sessions named in the token grant', async () => {
  await withRemoteAssistantHome(async ({
    machineId, sessionId, sdk, permittedSdk, mountSessionRunner, mountAdditionalComputer, addEncryptedSession,
  }) => {
    await mountSessionRunner({ acceptInput: true });
    const otherComputer = await mountAdditionalComputer();
    const secondKey = randomBytes(32);
    const second = await addEncryptedSession('Second granted title', secondKey, false, otherComputer.machineId);
    const withheld = await addEncryptedSession('Withheld title', randomBytes(32), true);
    const grant: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1,
      actions: { families: [], ids: ['session.list', 'session.transcript.get', 'session.message.send'] },
      targets: { sessions: [sessionId, second], machines: [] } };
    const additionalSessionKeys = new Map([[second, secondKey]]);
    const limited = await permittedSdk({ grant, additionalSessionKeys });
    const denied = await permittedSdk({ grant: { ...grant, actions: { families: [], ids: ['session.transcript.get'] } }, additionalSessionKeys });
    const secondOnly = await permittedSdk({ grant: { ...grant, targets: { sessions: [second], machines: [] } }, additionalSessionKeys });
    const full = await sdk('encrypted');
    try {
      const listed = await limited.sessions.list();
      await expect(limited.sessions.list({}, { target: { kind: 'session', sessionId: second } }))
        .resolves.toMatchObject({ sessions: [{ id: second }] });
      expect(listed.sessions).toHaveLength(2);
      expect(listed.sessions).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: sessionId, title: TITLE_CANARY, active: true }),
        expect.objectContaining({ id: second, title: 'Second granted title', active: false }),
      ]));
      expect(JSON.stringify(listed)).not.toContain(withheld);
      expect(listed).toMatchObject({ hasNext: false, nextCursor: null });
      expect((await limited.sessions.list({ includeInactive: false })).sessions.map(row => 'id' in row ? row.id : undefined)).toEqual([sessionId]);
      expect((await limited.sessions.list({ limit: 1 })).sessions).toHaveLength(1);
      const target = { kind: 'session' as const, sessionId };
      await expect(limited.sessions.list({}, { target: { kind: 'session', sessionId: withheld } }))
        .rejects.toMatchObject({ code: 'credential_scope_denied' });
      await expect(denied.sessions.list()).rejects.toMatchObject({ code: 'credential_scope_denied' });
      await expect(full.sessions.list({}, { target })).rejects.toMatchObject({ code: 'target_required' });
      expect(JSON.stringify(await full.machine(machineId).sessions.list())).toContain(withheld);
      otherComputer.disconnect();
      const partial = await limited.sessions.list();
      expect(partial.sessions).toEqual([expect.objectContaining({ id: sessionId })]);
      expect(partial).toMatchObject({ hasNext: false, nextCursor: null });
      await expect(secondOnly.sessions.list()).rejects.toMatchObject({ code: 'target_unavailable' });
    } finally {
      await Promise.all([limited.close(), denied.close(), secondOnly.close(), full.close()]);
    }
  });
}, 90_000);

it('tells a limited token whether its Session runs and when it is idle', async () => {
  await withRemoteAssistantHome(async ({ permittedSdk, machineId, sessionId, mountSessionRunner }) => {
    await mountSessionRunner({ acceptInput: true });
    const target = { kind: 'session' as const, sessionId };
    const grant: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [sessionId], machines: [] },
      actions: { ids: ['session.transcript.get', 'session.message.send', 'session.status.get', 'session.wait.idle'], families: [] } };
    const client = await permittedSdk({ grant });
    try {
      const read = () => client.actions.session.status.get({ sessionId }, { target });
      const running = await read();
      expect.soft(running, JSON.stringify(running)).toMatchObject({ session: { id: sessionId, active: true, title: TITLE_CANARY } });
      await expect.soft(client.sessions.get(sessionId).waitForIdle({ timeoutSeconds: 10 })).resolves.toMatchObject({ idle: true });
      await db.session.update({ where: { id: sessionId }, data: { active: false } });
      await expect.soft(read()).resolves.toMatchObject({ session: { id: sessionId, active: false } });
      // Its key opens this Session only: nothing of the person's own notes about it comes along.
      expect.soft(running).not.toHaveProperty('observedControls');
      expect.soft(running).not.toHaveProperty('connectedServices');
    } finally {
      await client.close();
    }
    const elsewhere = await permittedSdk({ grant: { ...grant, targets: { sessions: [], machines: [machineId] } } });
    // The token's computer is right, but it never received this Session's key.
    try { await expect.soft(elsewhere.actions.session.status.get({ sessionId }, { target })).rejects.toThrow(); }
    finally { await elsewhere.close(); }
  });
}, 90_000);

it('reads exact encrypted Session status without a transcript grant or a Session key', async () => {
  const reads: Array<{ url: string; bearer: boolean; embedRecipient: boolean; method: string }> = [];
  const projectionKeyFields: unknown[][] = [];
  await withRemoteAssistantHome(async ({ permittedSdk, sessionId, mountSessionRunner, addEncryptedSession, readSessionDetailAsBearer }) => {
    await mountSessionRunner({ acceptInput: true });
    await db.session.update({ where: { id: sessionId }, data: { latestTurnId: 'turn-1', latestTurnStatus: 'waiting' } });
    const other = await addEncryptedSession('Other private title', randomBytes(32), true);
    let bearer = '';
    const client = await permittedSdk({ grant: { ...API_TOKEN_FULL_GRANT_V1,
      targets: { sessions: [sessionId], machines: [] },
      actions: { ids: [SESSION_STATUS_GET_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1], families: [] } },
      issued: (credential) => { bearer = parseAccountApiTokenCredentialV1(credential)!.bearer; } });
    try {
      expect((await readSessionDetailAsBearer(bearer, `/v2/sessions/${sessionId}`)).statusCode).toBe(403);
      expect((await readSessionDetailAsBearer(bearer, `/v2/sessions/${sessionId}?projection=status`)).statusCode).toBe(403);
      reads.length = 0;
      const read = (id: string) => client.actions.session.status.get({ sessionId: id, live: true, readiness: true, includeAcceptedWorkspace: true }, { target: { kind: 'session', sessionId: id } });
      const running = await read(sessionId);
      expect(running).toMatchObject({ session: { id: sessionId, active: true, latestTurnId: 'turn-1', latestTurnStatus: 'waiting' } });
      expect(JSON.stringify(running)).not.toContain(TITLE_CANARY);
      expect(running.session).not.toHaveProperty('dataEncryptionKey');
      expect(running).toMatchObject({ agentState: null, pendingRequests: null });
      expect(running).not.toHaveProperty('readiness');
      expect(running).not.toHaveProperty('observedControls');
      expect(running).not.toHaveProperty('connectedServices');
      expect(running).not.toHaveProperty('acceptedWorkspace');
      const statusRead = { url: `/v2/sessions/${sessionId}?projection=status`, bearer: false, embedRecipient: false };
      expect(reads).toEqual([expect.objectContaining(statusRead)]);
      await db.session.update({ where: { id: sessionId }, data: { active: false } });
      await expect(read(sessionId)).resolves.toMatchObject({ session: { id: sessionId, active: false } });
      await expect(read(other)).rejects.toMatchObject({ code: 'credential_scope_denied' });
      expect(reads).toEqual(Array(2).fill(expect.objectContaining(statusRead)));
      expect(projectionKeyFields).toEqual([[null, undefined], [null, undefined]]);
    } finally {
      await client.close();
    }
  }, {
    onRequest: request => { if (request.url.startsWith('/v2/sessions/')) reads.push(request); },
    onStatusProjection: (key, accessKey) => { projectionKeyFields.push([key, accessKey]); },
  });
}, 90_000);

/** The Agent these starts use. Only its program is replaced. */
async function installAgent() {
  const directory = await mkdtemp(join(tmpdir(), 'limited-token-start-'));
  const claude = join(directory, 'claude');
  await writeFile(claude, '#!/bin/sh\necho 2.1.0\n', { mode: 0o700 });
  vi.stubEnv('HAPPIER_CLAUDE_PATH', claude);
  const plugins = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
  return { directory, dispose: async () => {
    await plugins.dispose();
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true });
  } };
}

it('lets an Embed start chats on its person\'s computer, and its visitor start one', async () => {
  await withRemoteAssistantHome(async ({ permittedSdk, openPage, machineId, mountSessionRunner, readyToStart, started }) => {
    await mountSessionRunner({ acceptInput: true });
    await readyToStart();
    const agent = await installAgent();
    const agentTargetKey = 'agent:happier.agent.claude/claude';
    const client = await permittedSdk({ embedConfig, grant: buildEmbedParentGrantV1({ send: true, approve: false, changeModel: false, models: null,
      permissionModes: ['default'], sites: ['https://crm.example'], create: { machineId, agentTargetKey, directory: 'managed',
        placement: embedConfig.organization } }, embedConfig) });
    try {
      // The backend starts a chat and shows it to its visitor.
      const own = await client.embed.createSession();
      await expect(client.sessions.get(own.id).history()).resolves.toMatchObject({ items: [] });
      const page = await openPage();
      const issue = (input: object = {}) => client.embed.createCredential({ embedPublicKey: page.embedPublicKey, expiresInSeconds: 900, ...input });
      expect(page.open((await issue({ sessionId: own.id })).sessionKey!)).toHaveLength(32);

      // The visitor starts one. The page can't open it before the backend exchanges its credential.
      const newChat = await issue();
      const start = () => ({ agent: agentTargetKey, permissionMode: 'default' as const, directory: { kind: 'managed' as const },
        organizationPlacement: { sectionId: null, tagIds: [] }, creationKey: randomUUID() });
      const visitor = page.connect(newChat);
      try {
        await expect(visitor.actions.action.options.resolve({ actionId: 'session.spawn_new', fieldPath: 'modelSelection',
          draftInput: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }, executionTarget: { machineId } },
        }, { target: { kind: 'machine', machineId } })).resolves.toMatchObject({ actionId: 'session.spawn_new' });
        const chat = await visitor.machine(machineId).sessions.spawn(start());
        expect(started.map(({ sessionId, permissionMode }) => ({ sessionId, permissionMode }))).toEqual([
          { sessionId: own.id, permissionMode: 'default' }, { sessionId: chat.id, permissionMode: 'default' }]);
        expect.soft(await db.session.findUniqueOrThrow({ where: { id: chat.id }, select: { createdByApiTokenId: true, runtimeMachineTarget: true } }))
          .toMatchObject({ createdByApiTokenId: newChat.tokenId, runtimeMachineTarget: { machineId } });
        const other = await issue();
        await expect(issue({ sessionId: chat.id, requireCreatedBy: other.tokenId })).rejects.toMatchObject({ code: 'api_token_child_invalid' });
        const exchanged = await issue({ sessionId: chat.id, requireCreatedBy: newChat.tokenId });
        expect(page.open(exchanged.sessionKey!)).toHaveLength(32);

        // Home gives the visitor more than the Embed signed.
        const { accessGrant } = await db.accountApiToken.findUniqueOrThrow({ where: { id: newChat.tokenId }, select: { accessGrant: true } });
        await db.accountApiToken.update({ where: { id: newChat.tokenId }, data: { accessGrant: { ...accessGrant as object, permissionModes: null } } });
        await expect(visitor.machine(machineId).sessions.spawn(start())).rejects.toThrow('Make a new token with it');
        expect(started).toHaveLength(2);
      } finally {
        await visitor.close();
      }
    } finally {
      await client.close();
    }
    await agent.dispose();
  }, { startsSessions: true });
}, 90_000);

const OWN_AGENT_ENV = 'FIXTURE_PRIVATE_ENV';
type AssistantHome = Parameters<Parameters<typeof withRemoteAssistantHome>[0]>[0];

/** An Embed whose owner signed one of their own Agents for new chats. Its owner also has a second one. */
async function withOwnAgentEmbed(env: 'none' | 'saved secret' | 'unset value', run: (context: AssistantHome & Readonly<{
  client: ReturnType<typeof connectSdk>; page: Awaited<ReturnType<AssistantHome['openPage']>>;
  issue: (input?: object) => Promise<EmbedCredentialV1>;
  agentTarget: ReturnType<typeof buildConfiguredAcpAgentSelectionV1>['agentTarget'];
  /** The start an API token asks for. */
  start: (definitionId?: string) => Parameters<ReturnType<ReturnType<typeof connectSdk>['machine']>['sessions']['spawn']>[0];
  /** What a caller reads when its call fails, without anything of the owner's in it. */
  answer: (call: Promise<unknown>) => Promise<string>;
  ownerDetails: RegExp;
  /** The owner's own API token: full access, or the Embed's rules without an Embed. */
  ownToken: (rules?: 'same rules') => Promise<ReturnType<typeof connectSdk>>;
}>) => Promise<void>, accountMode: 'e2ee' | 'plain' = 'e2ee') {
  await withRemoteAssistantHome(async home => {
    const { permittedSdk, plainSdk, mountAdditionalComputer, openPage, mountSessionRunner, readyToStart, seedConfiguredAgent, seedSavedSecret } = home;
    await mountSessionRunner({ acceptInput: true });
    await readyToStart();
    const person = accountMode === 'plain' ? await createPlainAccount() : undefined;
    const { machineId } = person ? await mountAdditionalComputer(person) : home;
    const plugin = await createCustomAcpAdmittedRuntimeFixture({ controller: pluginReloadController });
    const directory = await mkdtemp(join(tmpdir(), 'embed-configured-agent-'));
    try {
      const script = join(directory, 'fixture-acp.cjs');
      await writeFile(script, 'process.exitCode = 0;');
      const secret = env === 'saved secret' ? await seedSavedSecret(person) : undefined;
      const definition = (id: string, values: object) => ({ id, name: id, title: 'Embed fixture',
        launch: { kind: 'command', command: process.execPath, args: [script] }, env: values, capabilities: {}, createdAt: 1, updatedAt: 1 });
      await seedConfiguredAgent(AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [
        definition('embed-command', secret ? { [OWN_AGENT_ENV]: { t: 'savedSecret', secretId: formatSharedSavedSecretRefV1(secret.resourceId) } }
          : env === 'unset value' ? { [OWN_AGENT_ENV]: { t: 'literal', v: '${HAPPIER_FIXTURE_UNSET_VALUE}' } } : {}),
        definition('other-command', {}) ] }), person);
      const { agentTarget } = buildConfiguredAcpAgentSelectionV1('embed-command');
      const grant = buildEmbedParentGrantV1({ send: true, approve: false, changeModel: false,
        models: null, permissionModes: ['default'], sites: ['https://crm.example'], create: { machineId,
          agentTargetKey: buildBackendTargetKeyV2(agentTarget), directory: 'managed', placement: embedConfig.organization } }, embedConfig);
      const client = person ? await plainSdk(person, grant, undefined, embedConfig) : await permittedSdk({ embedConfig, grant });
      const page = await openPage();
      try {
        await run({ ...home, accountId: person?.id ?? home.accountId, machineId, client, page, agentTarget,
          ownToken: rules => person ? plainSdk(person, rules ? grant : undefined) : rules ? home.permittedSdk({ grant }) : home.sdk('encrypted'),
          ownerDetails: new RegExp(['Admission fixture', OWN_AGENT_ENV, 'HAPPIER_FIXTURE_UNSET_VALUE', directory, process.execPath,
            ...(secret ? [secret.resourceId] : [])].join('|')),
          issue: (input = {}) => client.embed.createCredential({ embedPublicKey: page.embedPublicKey, expiresInSeconds: 900, ...input }),
          start: (definitionId = 'embed-command') => ({ agent: buildBackendTargetKeyV2(buildConfiguredAcpAgentSelectionV1(definitionId).agentTarget),
            permissionMode: 'default', directory: { kind: 'managed' }, organizationPlacement: { sectionId: null, tagIds: [] }, creationKey: randomUUID() }),
          answer: call => call.then(value => { throw new Error(`Expected a refusal, got ${JSON.stringify(value)}`); },
            (error: unknown) => JSON.stringify(error instanceof Error ? { ...error, message: error.message } : error)) });
      } finally {
        await client.close();
      }
    } finally {
      await plugin.dispose();
      await rm(directory, { recursive: true });
    }
  }, { startsSessions: true });
}

it('starts the owner\'s own Agent for an Embed and its visitor, and opens that chat again after a restart', async () => {
  await withOwnAgentEmbed('none', async ({ accountId, client, page, issue, agentTarget, started, launch, restartDaemon, activateWaitingInput }) => {
    // The backend's own start carries the same signed grant.
    const own = await client.embed.createSession();
    const child = await issue();
    const result = await page.start(child);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success' } });
    const chat = await db.session.findFirstOrThrow({ where: { accountId, createdByApiTokenId: child.tokenId }, select: { id: true } });
    expect(started.map(({ sessionId }) => sessionId)).toEqual([own.id, chat.id]);

    await db.session.update({ where: { id: chat.id }, data: { active: false } });
    await restartDaemon();
    const sent = await page.send(await issue({ sessionId: chat.id, requireCreatedBy: child.tokenId }), 'Anybody there?', chat.id);
    expect(sent.status, sent.body).toBe(200);
    const reopened: unknown[] = [];
    await activateWaitingInput(sent.localId, undefined, { sessionId: chat.id, spawnSession: async request => {
      const { reachedProcess, result } = await launch(request);
      reopened.push({ sessionId: request.existingSessionId, agentTarget: request.agentTarget, reachedProcess,
        ...(reachedProcess ? {} : { result }) });
      return { type: 'success', sessionId: chat.id };
    } });
    expect(reopened, JSON.stringify(reopened)).toEqual([{ sessionId: chat.id, agentTarget, reachedProcess: true }]);
  });
}, 90_000);

it('starts the owner\'s own Agent for an Embed and its visitor on an Account without encryption', async () => {
  await withOwnAgentEmbed('none', async ({ accountId, client, page, issue, started }) => {
    const own = await client.embed.createSession();
    const child = await issue();
    const result = await page.start(child);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success' } });
    const chat = await db.session.findFirstOrThrow({ where: { accountId, createdByApiTokenId: child.tokenId }, select: { id: true } });
    expect(started.map(({ sessionId }) => sessionId)).toEqual([own.id, chat.id]);
  }, 'plain');
}, 90_000);

it.each(['e2ee', 'plain'] as const)('keeps an own Agent with a Saved Secret from an Embed and its visitor (%s Account)', async accountMode => {
  await withOwnAgentEmbed('saved secret', async ({ accountId, client, page, issue, answer, ownerDetails, started }) => {
    const child = await issue();
    const result = await page.start(child);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'client_required' });
    expect(JSON.stringify(result)).not.toMatch(ownerDetails);
    const own = await answer(client.embed.createSession());
    expect(own).toContain('client_required');
    expect(own).not.toMatch(ownerDetails);
    expect(started).toHaveLength(0);
    expect(await db.session.count({ where: { accountId, createdByApiTokenId: child.tokenId } })).toBe(0);
  }, accountMode);
}, 90_000);

it('refuses a visitor the owner\'s other Agent and another person\'s computer', async () => {
  await withOwnAgentEmbed('none', async ({ machineId, page, issue, start, answer, ownerDetails, started, mountAdditionalComputer }) => {
    const other = await mountAdditionalComputer(await createEncryptedAccount(41));
    const visitor = page.connect(await issue());
    try {
      expect(await answer(visitor.machine(machineId).sessions.spawn(start('other-command')))).not.toMatch(ownerDetails);
      expect(await answer(visitor.machine(other.machineId).sessions.spawn(start()))).not.toMatch(ownerDetails);
      expect(started).toHaveLength(0);
    } finally {
      await visitor.close();
    }
  });
}, 90_000);

it('starts an own Agent with a Saved Secret for the owner\'s ordinary API token on an Account without encryption', async () => {
  await withOwnAgentEmbed('saved secret', async ({ machineId, start, started, ownToken }) => {
    const token = await ownToken('same rules');
    try {
      const { id } = await token.machine(machineId).sessions.spawn(start());
      expect(started.map(({ sessionId }) => sessionId)).toEqual([id]);
    } finally {
      await token.close();
    }
  }, 'plain');
}, 90_000);

it.each(['e2ee', 'plain'] as const)('tells a visitor the code of a failed launch, and the owner its text (%s Account)', async accountMode => {
  await withOwnAgentEmbed('unset value', async ({ machineId, page, issue, start, answer, ownerDetails, started, ownToken, useOwnLaunch }) => {
    useOwnLaunch();
    const result = await page.start(await issue());
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'spawn_failed',
      details: { launchError: { code: 'SPAWN_FAILED', message: 'The Session could not start.' } } });
    expect(JSON.stringify(result)).not.toMatch(ownerDetails);
    const owner = await ownToken();
    try {
      expect(await answer(owner.machine(machineId).sessions.spawn(start()))).toContain(OWN_AGENT_ENV);
    } finally {
      await owner.close();
    }
    expect(started).toHaveLength(0);
  }, accountMode);
}, 90_000);

it('lists the signed encrypted Embed’s current key-holding Sessions by folder and tag', async () => {
  await withRemoteAssistantHome(async ({ accountId, machineId, permittedSdk, addEncryptedSession, readFilteredPage, mountSessionRunner, readyToStart }) => {
    await mountSessionRunner({ acceptInput: true });
    await readyToStart();
    const agent = await installAgent();
    const [folder, tag, otherTag] = await Promise.all([
      db.sessionOrganizationFolder.create({ data: { accountId, folderKey: randomUUID(), folderHash: randomUUID() } }),
      db.sessionOrganizationTag.create({ data: { accountId, tagKey: randomUUID(), tagHash: randomUUID() } }),
      db.sessionOrganizationTag.create({ data: { accountId, tagKey: randomUUID(), tagHash: randomUUID() } }),
    ]);
    const titles = ['Born from this Embed', 'Key repaired later', 'Access withdrawn', 'Wrong tag', 'Key held by another Embed', 'Unrelated Session'];
    const keys = new Map<string, Uint8Array>();
    const [repaired, withdrawn, wrongTag, otherToken, unrelated] = await Promise.all(titles.slice(1).map(async title => {
      const key = randomBytes(32);
      const id = await addEncryptedSession(title, key, true);
      keys.set(id, key);
      return id;
    }));
    const config = { ...embedConfig, organization: { folderId: folder.id, tagIds: [tag.id] } };
    const grant = buildEmbedParentGrantV1({ send: false, approve: false, changeModel: false, models: null,
      permissionModes: ['default'], sites: ['https://crm.example'], targets: { sessions: [repaired, withdrawn, wrongTag, otherToken], machines: [machineId] },
      create: { machineId, agentTargetKey: 'agent:happier.agent.claude/claude', directory: 'managed', placement: config.organization },
    }, config);
    let parentId = '';
    const parent = await permittedSdk({ embedConfig: config, grant, additionalSessionKeys: new Map(
      [repaired, withdrawn, wrongTag].map(id => [id, keys.get(id)!])),
      stored: async (_, id) => { parentId = id; } });
    const anotherConfig = { ...config, newChat: null };
    const other = await permittedSdk({ embedConfig: anotherConfig, grant: buildEmbedParentGrantV1({ send: false, approve: false,
      changeModel: false, models: null, permissionModes: ['default'], sites: ['https://crm.example'], create: null,
      targets: { sessions: [otherToken], machines: [] } }, anotherConfig), additionalSessionKeys: new Map([[otherToken, keys.get(otherToken)!]]) });
    try {
      const born = await parent.embed.createSession({ title: titles[0] });
      // Organize both real birth and fixture rows for the query; the runner fixture only provides the birth itself.
      const organized = [born.id, repaired, withdrawn, wrongTag, otherToken, unrelated];
      await db.sessionFolderAssignment.createMany({ data: organized.map(id => ({
        accountId, sessionId: id, folderId: folder.id,
      })) });
      await db.sessionTagAssignment.createMany({ data: organized.map(id => ({
        accountId, sessionId: id, tagId: id === wrongTag ? otherTag.id : tag.id,
      })) });
      const entries = (page: Awaited<ReturnType<typeof parent.embed.listSessions>>) => page.sessions.map(({ id, title }) => ({ id, title }));
      const expected = [{ id: born.id, title: titles[0] }, { id: repaired, title: titles[1] }];
      expect(entries(await parent.embed.listSessions()).sort((a, b) => a.id.localeCompare(b.id)))
        .toEqual([...expected, { id: withdrawn, title: titles[2] }].sort((a, b) => a.id.localeCompare(b.id)));
      expect(entries(await parent.embed.listSessions({ folderId: randomUUID() }))).toEqual([]);
      await db.accountApiToken.update({ where: { id: parentId }, data: { accessGrant: {
        ...grant, targets: { sessions: [born.id, repaired, wrongTag, otherToken], machines: [] },
      } } });
      expect(await db.sessionEmbedDataKeyEnvelope.count({ where: { sessionId: withdrawn, embedTokenId: parentId } })).toBe(1);

      const first = await parent.embed.listSessions({ limit: 1 });
      expect(first).toMatchObject({ hasNext: true, nextCursor: expect.any(String) });
      expect(first.sessions).toHaveLength(1);
      const second = await parent.embed.listSessions({ limit: 1, cursor: first.nextCursor! });
      expect(second).toMatchObject({ hasNext: false, nextCursor: null });
      expect([...entries(first), ...entries(second)].sort((a, b) => a.id.localeCompare(b.id)))
        .toEqual(expected.sort((a, b) => a.id.localeCompare(b.id)));
      for (const hidden of [withdrawn, wrongTag, otherToken, unrelated, ...titles.slice(2)]) {
        expect(JSON.stringify([first, second])).not.toContain(hidden);
      }
      expect(entries(await other.embed.listSessions())).toEqual([{ id: otherToken, title: titles[4] }]);

      const frame = await createXWingDraft11Recipient(randomBytes(32));
      const visitor = await parent.embed.createCredential({ sessionId: born.id, embedPublicKey: encodeBase64(frame.publicKey, 'base64url'), expiresInSeconds: 900 });
      expect(visitor.sessionKey).toEqual(expect.any(String));
      const query = {
        v: 1, storage: 'active', includeInactive: true, scope: 'all_accessible', attention: 'any',
        audiences: { include: [], exclude: [] }, folderIds: [folder.id], tagIds: { include: [tag.id], exclude: [] },
      };
      const refused = await readFilteredPage(visitor.token, query);
      expect(refused.statusCode).toBe(403);
      expect(JSON.parse(refused.body)).toEqual({ error: 'credential_scope_denied' });
    } finally {
      await parent.close();
      await other.close();
      await agent.dispose();
    }
  }, { startsSessions: true });
}, 90_000);

it('opens a child token through the daemon with the same maker binding as Home', async () => {
  await withRemoteAssistantHome(async ({ permittedSdk, connectToken, sessionId, machineId, mountSessionRunner }) => {
    await mountSessionRunner({ acceptInput: true });
    const grant: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1, permissionModes: ['default'],
      actions: { ids: ['session.spawn_new', 'session.transcript.get'], families: [] },
      targets: { sessions: [sessionId], machines: [machineId] } };
    const maker = await permittedSdk({ grant });
    try {
      const made = await maker.apiTokens.createChild({ label: 'Daemon reader', grant,
        expiresAt: new Date(Date.now() + 900_000).toISOString() });
      const wrapping = vi.fn<(response: PatSelfExchange) => void>();
      const action = vi.fn();
      const client = connectToken(made.token, { onWrapping: wrapping, onAction: action });
      try {
        await Promise.allSettled([client.sessions.get(sessionId).history()]);
        const exchange = wrapping.mock.calls[0]?.[0];
        expect(exchange?.homeStatus).toBe(200);
        expect(exchange?.status).toBe(200);
        expect(exchange?.body).toEqual(exchange?.homeBody);
        expect(exchange?.body).toMatchObject({
          tokenId: made.apiToken.parentTokenId, encryptionAccess: { v: 3 },
        });
        expect(action).toHaveBeenCalledTimes(1);
      } finally { await client.close(); }
    } finally { await maker.close(); }
  });
}, 90_000);

it('lets a limited token make another one for a Session it holds and for new ones', async () => {
  await withRemoteAssistantHome(async ({ permittedSdk, connectToken, machineId, sessionId, mountSessionRunner, readyToStart, started }) => {
    await mountSessionRunner({ acceptInput: true });
    await readyToStart();
    const agent = await installAgent();
    const grant: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1, permissionModes: ['default'],
      actions: { ids: ['session.spawn_new', 'session.transcript.get', 'session.message.send'], families: [] },
      targets: { sessions: [sessionId], machines: [machineId] } };
    const maker = await permittedSdk({ grant });
    const child = (rules = grant) => ({ label: 'Nightly job', expiresAt: new Date(Date.now() + 900_000).toISOString(), grant: rules });
    try {
      const made = await maker.apiTokens.createChild(child());
      const client = connectToken(made.token);
      try {
        expect(JSON.stringify(await client.sessions.get(sessionId).history())).toContain(MESSAGE_CANARY);
        const session = await client.machine(machineId).sessions.spawn({ agent: 'agent:happier.agent.claude/claude', permissionMode: 'default',
          directory: { kind: 'path', path: agent.directory }, creationKey: randomUUID() });
        expect(started).toMatchObject([{ sessionId: session.id, rules: { permissionModes: ['default'] } }]);
        await expect(session.history()).resolves.toMatchObject({ items: [] });
        expect(await session.send('Work for the started Session')).toMatchObject({ status: 'accepted' });
        // The started Session belongs to the new token, and one level is all there is.
        await expect(maker.sessions.get(session.id).history()).rejects.toThrow();
        await expect(client.apiTokens.createChild(child())).rejects.toThrow();
        const { accessGrant } = await db.accountApiToken.findUniqueOrThrow({ where: { id: made.apiToken.tokenId }, select: { accessGrant: true } });
        await db.accountApiToken.update({ where: { id: made.apiToken.tokenId }, data: { accessGrant: { ...accessGrant as object, permissionModes: null } } });
        await expect(client.sessions.get(sessionId).send('Not allowed')).rejects.toThrow('Make a new token with it');
      } finally {
        await client.close();
      }
    } finally {
      await maker.close();
    }
    await agent.dispose();
  }, { startsSessions: true });
}, 90_000);

it("lets a limited token start a Session on its person's computer and use that one", async () => {
  await withRemoteAssistantHome(async ({ permittedSdk, machineId, sessionId, artifactId, mountSessionRunner, readyToStart, started }) => {
    await mountSessionRunner({ acceptInput: true });
    await readyToStart();
    const agent = await installAgent();
    const { directory } = agent;
    const grant: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1, permissionModes: ['default'],
      actions: { ids: ['session.spawn_new', 'session.transcript.get', 'session.message.send', 'session.input.result.get'], families: [] },
      targets: { sessions: [], machines: [machineId] } };
    const start = () => ({ agent: 'agent:happier.agent.claude/claude', permissionMode: 'default' as const,
      directory: { kind: 'path' as const, path: directory }, creationKey: randomUUID() });
    const client = await permittedSdk({ grant });
    try {
      const sessions = client.machine(machineId).sessions;
      const session = await sessions.spawn(start());
      // The launch gets the token's rules and refuses any other permission mode or model.
      expect(started).toEqual([{ sessionId: session.id, permissionMode: 'default', directory, rules: { models: null, permissionModes: ['default'] } }]);
      const sent = await session.send('Work for the started Session');
      expect(sent).toMatchObject({ status: 'accepted' });
      const localId = sent.status === 'accepted' ? sent.localId : '';
      // Its runner takes the message into the history, then the Session ends. The token names only its computer, and reads
      // what it started all the same.
      const { content } = await db.sessionPendingMessage.delete({ where: { sessionId_localId: { sessionId: session.id, localId } }, select: { content: true } });
      await db.sessionMessage.create({ data: { sessionId: session.id, seq: 1, localId, messageRole: 'user', content: content! } });
      await db.session.update({ where: { id: session.id }, data: { active: false, seq: 1 } });
      expect.soft(await session.history().then(JSON.stringify, String)).toContain('Work for the started Session');
      await expect.soft(client.actions.session.input.result.get({ sessionId: session.id, localId },
        { target: { kind: 'session', sessionId: session.id } })).resolves.toMatchObject({ ok: true, localId });
      await expect.soft(session.send('Go on after the stop')).resolves.toMatchObject({ status: 'accepted' });
      // Another Session as its lead would bring in documents only the person's own keys open.
      await expect.soft(sessions.spawn({ ...start(), manager: { sessionId } } as never)).rejects.toMatchObject({ code: 'client_required' });
      expect.soft(started).toHaveLength(1);
      // A creation key belongs to its own token: the same one from another token is another Session.
      const kept = start();
      const mine = await sessions.spawn(kept);
      expect((await sessions.spawn(kept)).id).toBe(mine.id);
      const second = await permittedSdk({ grant });
      try { expect.soft((await second.machine(machineId).sessions.spawn(kept)).id).not.toBe(mine.id); }
      finally { await second.close(); }
      started.splice(1);
      // Its rules name this computer, but it never received the key of the person's other Sessions.
      const other = await client.sessions.get(sessionId).history().then(JSON.stringify, String);
      expect.soft(other).not.toContain(MESSAGE_CANARY);
    } finally {
      await client.close();
    }
    // Work that needs the person's own content stays with a token that carries it.
    const reader = await permittedSdk({ grant: { ...grant, actions: { ids: ['artifact.get'], families: [] } } });
    try { await expect.soft(reader.actions.artifact.get({ artifactId }, { target: { kind: 'machine', machineId } })).rejects.toThrow(); }
    finally { await reader.close(); }
    // Home alone can't start anything: neither other rules nor a wider statement come from the person.
    const widened = await permittedSdk({ grant, statement: payload => ({ ...payload, grant: { ...payload.grant, permissionModes: null } }) });
    try { await expect.soft(widened.machine(machineId).sessions.spawn(start())).rejects.toThrow('Open the token in Happier and save it again'); }
    finally { await widened.close(); }
    expect(started).toHaveLength(1);
    await agent.dispose();
  }, { startsSessions: true });
}, 90_000);

it('lets a limited token start exactly the Workflow it names', async () => {
  await withRemoteAssistantHome(async ({ accountId, permittedSdk, machineId, saveWorkflow, own }) => {
    const [named, other] = [await saveWorkflow(), await saveWorkflow()];
    const grant: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1, actions: { ids: ['workflow.trigger.run_now'], families: [] },
      actionPolicy: { 'workflow.trigger.run_now': { approvalRequiredSurfaces: ['api'] } },
      targets: { sessions: [], machines: [machineId] }, automationIds: [named] };
    const runs = () => db.automationRun.findMany({ where: { accountId }, select: { id: true, automationId: true } });
    const client = await permittedSdk({ grant });
    const start = (automationId: string) => client.actions.execute('workflow.trigger.run_now', { automationId },
      { target: { kind: 'machine', machineId } });
    try {
      const answer = await start(named) as unknown as { kind?: string; artifactId?: string };
      // The token's rules ask before each start. The person's answer starts it.
      expect(answer).toMatchObject({ kind: 'approval_request_created' });
      expect(await runs()).toEqual([]);
      const approved = await own('approval.request.decide', { artifactId: answer.artifactId, decision: 'approve' });
      expect(approved, JSON.stringify(approved)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
      const started = await runs();
      expect(started).toEqual([{ id: expect.any(String), automationId: named }]);
      await expect(start(other)).rejects.toMatchObject({ code: 'credential_scope_denied' });
      const waiting = await start(named) as unknown as { artifactId?: string };
      // Home's row now names a Workflow the person never chose. This computer keeps to what the person signed.
      const { id: tokenId } = await db.accountApiToken.findFirstOrThrow({ where: { accountId }, orderBy: { createdAt: 'desc' }, select: { id: true } });
      await db.accountApiToken.update({ where: { id: tokenId }, data: { accessGrant: { ...grant, automationIds: [named, other] } } });
      await expect(start(other)).rejects.toThrow('Open the token in Happier and save it again');
      // The person took the named Workflow away while a start waited. Their late yes starts nothing.
      await db.accountApiToken.update({ where: { id: tokenId }, data: { accessGrant: { ...grant, automationIds: [other] } } });
      expect(await own('approval.request.decide', { artifactId: waiting.artifactId, decision: 'approve' }))
        .toMatchObject({ ok: true, result: { status: 'failed', execution: { ok: false } } });
      expect(await runs()).toEqual(started);
    } finally {
      await client.close();
    }
  });
}, 90_000);

it('lets a token start the Workflow its person saved on an encrypted Account, and no steps of its own', async () => {
  await withRemoteAssistantHome(async ({ accountId, own, permittedSdk, sdk, machineId, mountSessionRunner, readyToStart }) => {
    await mountSessionRunner({ acceptInput: true });
    await readyToStart();
    const directory = await mkdtemp(join(tmpdir(), 'token-workflow-start-'));
    await writeFile(join(directory, 'claude'), '#!/bin/sh\necho 2.1.0\n', { mode: 0o700 });
    vi.stubEnv('HAPPIER_CLAUDE_PATH', join(directory, 'claude'));
    const definition = { version: 1, defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      blocks: [{ kind: 'step', id: 'work', document: { text: 'Look around', references: [], attachments: [] } }] };
    const plugins = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
    const saved = await own('workflow.definition.create', { definitionId: randomUUID(), definition, metadata: { title: 'Look around' } });
    expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
    const { definitionId, revision } = (saved as unknown as { result: { definitionId: string; revision: object } }).result;
    const grant: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1, actions: { ids: ['workflow.run.start'], families: [] },
      targets: { sessions: [], machines: [machineId] } };
    const [limited, full] = [await permittedSdk({ grant }), await sdk('encrypted')];
    const start = (client: typeof full, source: object, placement = {}) => client.actions.execute('workflow.run.start', { runId: randomUUID(), source,
      executionTarget: { kind: 'session' } } as never, { target: { kind: 'machine', machineId, project: { machineId, directory, ...placement } } })
      .then(value => JSON.stringify(value), error => `${String(error)} ${JSON.stringify(error)}`);
    const runs = () => db.automationRun.count({ where: { accountId } });
    const chosen = { kind: 'saved', definitionId, revision };
    try {
      for (const [index, client] of [full, limited].entries()) {
        const answer = await start(client, chosen);
        expect(answer).toContain('"admission":"created"');
        expect(answer).not.toContain('Look around');
        expect(await runs()).toBe(index + 1);
      }
      expect(await start(limited, { kind: 'inline', definition })).toContain('client_required');
      // Its person limited it to this computer, so it can't have the Run made on a new one.
      expect(await start(limited, chosen, { sessionPlacement: { kind: 'preset', homeId: 'home', presetId: 'cloud' } })).toContain('target_not_granted');
      // Home's row now allows what the person never signed.
      const { id: tokenId } = await db.accountApiToken.findFirstOrThrow({ where: { accountId }, orderBy: { createdAt: 'asc' }, select: { id: true } });
      await db.accountApiToken.update({ where: { id: tokenId }, data: { accessGrant: { ...grant, permissionModes: ['read-only'] } } });
      expect(await start(limited, chosen)).toContain('Open the token in Happier and save it again');
      expect(await runs()).toBe(2);
    } finally {
      await Promise.all([limited.close(), full.close()]);
      await plugins.dispose();
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true });
    }
  }, { startsSessions: true });
}, 120_000);

it('starts a background Run for a limited token within the rules its person signed', async () => {
  await withRemoteAssistantHome(async ({ accountId, permittedSdk, machineId, recordBackgroundRuns }) => {
    const runs = recordBackgroundRuns();
    const grant: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1, actions: { ids: ['execution.run.start'], families: [] },
      targets: { sessions: [], machines: [machineId] }, permissionModes: ['read-only'] };
    const client = await permittedSdk({ grant });
    const start = (permissionMode: 'read_only' | 'workspace_write') => client.actions.execute('execution.run.start', { sessionId: null, cwd: '/workspace',
      intent: 'delegate', instructions: 'Look around', backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      permissionMode, retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' } as never,
    { target: { kind: 'machine', machineId } }).then(value => JSON.stringify(value), error => `${String(error)} ${JSON.stringify(error)}`);
    try {
      const started = await start('read_only');
      const expected = [{ instructions: 'Look around', rules: { models: null, permissionModes: ['read-only'] } }];
      expect(runs, started).toEqual(expected);
      expect(started).toContain('run-1');
      expect(await start('workspace_write')).toContain('permission_mode_not_granted');
      // Home's row now allows what the person never signed.
      const { id: tokenId } = await db.accountApiToken.findFirstOrThrow({ where: { accountId }, orderBy: { createdAt: 'desc' }, select: { id: true } });
      await db.accountApiToken.update({ where: { id: tokenId }, data: { accessGrant: { ...grant, permissionModes: null } } });
      expect(await start('workspace_write')).toContain('Open the token in Happier and save it again');
      expect(runs).toEqual(expected);
    } finally {
      await client.close();
    }
  });
}, 90_000);

it("gives a limited token its approval profile's new rules only as its person has them", async () => {
  await withRemoteAssistantHome(async ({ accountId, permittedSdk, command, changeProfile, registerComputerKey, sessionId, mountSessionRunner }) => {
    await mountSessionRunner({ acceptInput: true });
    await registerComputerKey();
    const rules = (...ids: string[]) => ({ name: 'Script', unlistedDefault: 'off' as const, actions: Object.fromEntries(ids.map(id => [id, { enabled: true as const }])) });
    const first = await changeProfile({ kind: 'create', profile: rules('session.transcript.get') });
    const base: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [sessionId], machines: [] } };
    const client = await permittedSdk({ grant: materializeApiTokenApprovalProfileGrantV1(base, first) });
    try {
      const { id: tokenId } = await db.accountApiToken.findFirstOrThrow({ where: { accountId }, orderBy: { createdAt: 'desc' }, select: { id: true } });
      const row = () => db.accountApiToken.findUniqueOrThrow({ where: { id: tokenId }, select: { accessGrant: true, encryptionAccess: true } });
      const signed = async () => readUnverifiedEmbedSessionRecipientBindingV2(
        ((await row()).encryptionAccess as { embedSessionRecipientBinding: string }).embedSessionRecipientBinding)?.grant;
      const send = () => client.sessions.get(sessionId).send('With the new rules').then(value => JSON.stringify(value), error => String(error));
      expect(await send()).not.toContain('"accepted"');

      const second = await changeProfile({ kind: 'update', id: first.id, expectedRevision: first.revision,
        profile: rules('session.transcript.get', 'session.message.send') });
      const current = materializeApiTokenApprovalProfileGrantV1(base, second);
      const saved = async (actionId: string, input: object, signIn?: 'account') => {
        const result = await command(actionId, { tokenId, ...input }, signIn);
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { apiToken: { tokenId } } });
      };
      // Home gives the token those rules, and this computer signs them.
      await saved('account.apiTokens.approvalProfile.retry', { profileId: first.id });
      expect.soft(await signed()).toEqual(current);
      expect.soft(await send()).toContain('"accepted"');

      // Home's row says more than the person chose. Whatever is saved from it, the profile's own Actions are signed.
      const wider = { ...current, actions: { ...current.actions!, ids: [...current.actions!.ids, 'artifact.get'] } };
      await db.accountApiToken.update({ where: { id: tokenId }, data: { accessGrant: wider } });
      await saved('account.apiTokens.approvalProfile.retry', { profileId: first.id });
      expect.soft(await signed()).toEqual(current);
      await db.accountApiToken.update({ where: { id: tokenId }, data: { accessGrant: { ...wider, targets: null } } });
      expect.soft(await command('account.apiTokens.approvalProfile.retry', { tokenId, profileId: first.id }))
        .toMatchObject({ ok: false, errorCode: 'embed_session_binding_required' });
      expect.soft(await signed()).toEqual(current);
      await saved('account.apiTokens.update', { grant: { ...wider, permissionModes: ['default'] } }, 'account');
      expect.soft(await signed()).toEqual({ ...current, permissionModes: ['default'] });
      expect.soft((await row()).accessGrant).toEqual({ ...current, permissionModes: ['default'] });
    } finally {
      await client.close();
    }
  });
}, 90_000);

it("runs a limited token's call only with its person's own statement", async () => {
  await withRemoteAssistantHome(async ({ accountId, permittedSdk, sessionId, mountSessionRunner, executed }) => {
    await mountSessionRunner({ acceptInput: true });
    const send = async (alter: PermittedTokenChange) => {
      const client = await permittedSdk(alter);
      try { return await client.sessions.get(sessionId).send('Not allowed').then(value => JSON.stringify(value), error => String(error)); }
      finally { await client.close(); }
    };
    const pending = () => db.sessionPendingMessage.count({ where: { sessionId } });
    const accepted = { before: await pending(), messages: await db.sessionMessage.count({ where: { sessionId } }) };
    executed.length = 0;
    const cases: Readonly<Record<string, PermittedTokenChange>> = {
      'ended': { statement: payload => ({ ...payload, expiresAt: '2020-01-01T00:00:00.000Z' }) },
      'another computer': { statement: payload => ({ ...payload, computers: payload.computers.map(entry => ({ ...entry, installationId: randomUUID() })) }) },
      'another Session key': { sessionKey: randomBytes(32) },
      'made before the person replaced their recovery key': { previousContentRoot: randomBytes(32) },
      'the statement of another token': { stored: async (_binding, tokenId) => {
        const others = await db.accountApiToken.findMany({ where: { accountId, id: { not: tokenId } }, select: { encryptionAccess: true } });
        await db.accountApiToken.update({ where: { id: tokenId }, data: { encryptionAccess: others.find(row => row.encryptionAccess)!.encryptionAccess! } });
      } },
    };
    for (const [name, alter] of Object.entries(cases)) expect.soft(await send(alter), name).not.toContain('"accepted"');
    // Home applies other rules than the person signed. The person can put that right.
    expect.soft(await send({ statement: payload => ({ ...payload, grant: { ...payload.grant, actions: { ids: ['session.message.send'], families: [] } } }) }),
      'other rules').toContain('Open the token in Happier and save it again');
    expect(executed).toEqual([]);
    expect({ before: await pending(), messages: await db.sessionMessage.count({ where: { sessionId } }) }).toEqual(accepted);
  });
}, 90_000);

it('refuses an API token without encryption access the encrypted content its Machine can open', async () => {
  await withRemoteAssistantHome(async ({ accountId, sessionId, artifactId, callHome, executed }) => {
    // An ordinary token: no wrapping secret, so its requests are plain and carry no content access.
    const tokenId = randomUUID();
    const pat = await auth.createApiToken({ accountId, tokenId, grant: API_TOKEN_FULL_GRANT_V1,
      label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, 'Script') });
    const reads: ReadonlyArray<readonly [string, object]> = [
      ...sessionReaders.map(actionId => [actionId, { sessionId }] as const),
      ['session.status.get', { sessionId }], ['artifact.get', { artifactId }],
    ];
    for (const [actionId, input] of reads) {
      const body = await callHome(pat.token, actionId, input);
      for (const canary of canaries) expect.soft(body, actionId).not.toContain(canary);
      expect.soft(body, actionId).toContain('client_required');
    }
    const listed = await callHome(pat.token, 'session.list', {});
    for (const canary of canaries) expect.soft(listed, 'session.list').not.toContain(canary);
    // No protected Action reaches execution without the token's proof.
    expect(executed).not.toContain('session.transcript.get');
  });
});

it('refuses a token without encryption access before its person is asked to approve a content read', async () => {
  await withRemoteAssistantHome(async ({ accountId, sessionId, callHome, requireApproval }) => {
    const tokenId = randomUUID();
    const pat = await auth.createApiToken({ accountId, tokenId, grant: API_TOKEN_FULL_GRANT_V1,
      label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, 'Held script') });
    await requireApproval('session.transcript.get', ['api']);
    // Without the fix this read waited on an Ask, and approving it replayed the transcript to the token.
    const before = await readApprovals(accountId);
    let answered: string | undefined;
    const answer = callHome(pat.token, 'session.transcript.get', { sessionId }).then(body => { answered = body; return body; });
    let asked: string | undefined;
    await vi.waitFor(async () => {
      asked = (await readApprovals(accountId)).find(id => !before.includes(id));
      expect(answered ?? asked, 'neither asked nor answered').toBeDefined();
    }, { timeout: 20_000, interval: 25 });
    expect(asked, 'the person was asked to approve a read this token cannot open').toBeUndefined();
    const body = await answer;
    for (const canary of canaries) expect.soft(body).not.toContain(canary);
    expect(body).toContain('client_required');
  });
});

it('refuses Saved Secret creation and external links before asking a person for approval without requester keys', async () => {
  await withRemoteAssistantHome(async ({ accountId, token, callHome, connect, own, requireApproval, openApp }) => {
    const tokenId = randomUUID();
    const pat = await auth.createApiToken({ accountId, tokenId, grant: API_TOKEN_FULL_GRANT_V1,
      label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, 'Keyless approval fixture') });
    const mcpCall = await connect(token);
    const reached = openApp({});
    const cases = [
      { actionId: 'secrets.create', input: { name: 'Admission fixture', kind: 'apiKey', value: 'fixture-only' },
        surface: 'api', call: (id: string, value: object) => callHome(pat.token, id, value),
        refusalCodes: ['client_required', 'api_token_encryption_access'] },
      { actionId: 'links.openExternal', input: { url: 'https://example.com' },
        surface: 'mcp', call: mcpCall, refusalCodes: ['e2ee_machine_required'] },
    ] as const;
    for (const { actionId, input, surface, call, refusalCodes } of cases) {
      await requireApproval(actionId, [surface]);
      const before = await readApprovals(accountId);
      let answered: string | undefined;
      const answer = call(actionId, input).then(body => { answered = body; return body; });
      let asked: string | undefined;
      await vi.waitFor(async () => {
        asked = (await readApprovals(accountId)).find(id => !before.includes(id));
        expect(answered ?? asked, `${actionId} neither asked nor answered`).toBeDefined();
      }, { timeout: 20_000, interval: 25 });
      expect.soft(asked, `${actionId} filed an approval for a caller without the required keys`).toBeUndefined();
      if (asked) await own('approval.request.decide', { artifactId: asked, decision: 'reject' });
      const body = await answer;
      for (const code of refusalCodes) expect.soft(body, actionId).toContain(code);
    }
    expect(reached).toEqual([]);
  });
}, 90_000);

it('refuses Saved Secret content mutations before asking a person without requester keys', async () => {
  await withRemoteAssistantHome(async ({ accountId, own, callHome, requireApproval, seedSavedSecret }) => {
    const { resourceId: secretId, revision: expectedUpdatedAt } = await seedSavedSecret();
    const selected = { secretId, expectedUpdatedAt };
    const vault = { contribution: { pluginId: 'acme.vault', localId: 'vault' }, account: 'fixture-account', vaultId: 'fixture-vault' };
    const tokenId = randomUUID();
    const pat = await auth.createApiToken({ accountId, tokenId, grant: API_TOKEN_FULL_GRANT_V1,
      label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, 'Keyless Saved Secret fixture') });

    for (const [actionId, input] of [
      ['secrets.update', { ...selected, name: 'Renamed' }],
      ['secrets.link', { source: vault, itemIds: ['fixture-item'] }],
      ['secrets.export', { target: vault, secrets: [selected] }],
    ] as const) {
      await requireApproval(actionId, ['api']);
      const before = await readApprovals(accountId);
      const body = await callHome(pat.token, actionId, input);
      const asks = (await readApprovals(accountId)).filter(id => !before.includes(id));
      expect.soft(asks, actionId).toEqual([]);
      expect.soft(JSON.parse(body), actionId).toMatchObject({
        execution: { ok: false, errorCode: 'client_required', details: { requiredFact: 'api_token_encryption_access' } },
      });
      // If the regression returns, close the fixture Ask so the next case can run.
      for (const artifactId of asks) await own('approval.request.decide', { artifactId, decision: 'reject' });
    }

    await requireApproval('secrets.delete', ['api']);
    const beforeDeletion = await readApprovals(accountId);
    expect(JSON.parse(await callHome(pat.token, 'secrets.delete', selected))).toMatchObject({
      execution: { ok: false, errorCode: 'client_required', details: { requiredFact: 'api_token_encryption_access' } },
    });
    expect(await readApprovals(accountId)).toEqual(beforeDeletion);
  });
}, 90_000);

it('refuses a keyless Source Setup attach before filing an approval, for the token and on approval replay', async () => {
  await withRemoteAssistantHome(async ({ serverId, accountId, machineId, own, callHome, requireApproval, pluginRuns, executed }) => {
    // The refusal comes before any Source or Setup read, so these ids name nothing stored.
    const artifactId = randomUUID();
    const update = { serverId, sourceId: randomUUID(), expectedRevision: 1, patch: {
      attachment: { kind: 'attach', attachment: { purpose: 'setup', ref: { kind: 'doc', artifactId, serverId },
        contentRevision: { headerVersion: 1, bodyVersion: 1 } } },
    } };
    await requireApproval(PROJECT_SOURCE_UPDATE_ACTION_ID_V1, ['api']);
    const mintToken = async (id: string) => {
      const tokenId = randomUUID();
      return await auth.createApiToken({ accountId: id, tokenId, grant: API_TOKEN_FULL_GRANT_V1,
        label: await prepareCurrentE2eeAccountApiTokenLabel(id, tokenId, 'Source attachment fixture') });
    };
    // An ordinary token: no wrapping secret, so its requests carry no Encryption access.
    const requester = await mintToken(accountId);
    const before = await readApprovals(accountId);
    const result = await callHome(requester.token, PROJECT_SOURCE_UPDATE_ACTION_ID_V1, update);
    const asks = (await readApprovals(accountId)).filter(id => !before.includes(id));
    expect.soft(asks, 'no approval card for a call that cannot open the Setup document').toEqual([]);
    expect.soft(JSON.parse(result), result).toMatchObject({ execution: { ok: false, errorCode: 'client_required',
      details: { requiredFact: 'api_token_encryption_access' } } });
    // A card filed before this refusal existed replays to the same typed cause, never Project authority.
    for (const ask of asks) {
      const replay = await own('approval.request.decide', { artifactId: ask, decision: 'approve' });
      expect.soft(JSON.stringify(replay)).not.toContain('project_requester_authority_unavailable');
      expect.soft(JSON.stringify(replay)).toContain('client_required');
    }

    // Plugin Actions keep today's keyless answer from the same owner: refused before they run or ask.
    const beforeInvoke = await readApprovals(accountId);
    const invoked = await callHome(requester.token, 'action.invoke', { action: { pluginId: 'acme.external', localId: 'inspect' }, input: {} });
    expect.soft(JSON.parse(invoked), invoked).toMatchObject({ execution: { ok: false, errorCode: 'client_required' } });
    expect.soft(pluginRuns()).toBe(0);
    expect.soft(await readApprovals(accountId)).toEqual(beforeInvoke);

    // Another person with access to this Machine is refused before any reader runs with the owner's sign-in.
    const guest = await createEncryptedAccount(31);
    await db.machineGrant.create({ data: { principalKind: 'account', machineId, accountId: guest.id,
      accessLevel: 'admin', createdByAccountId: accountId } });
    const guestToken = await mintToken(guest.id);
    const beforeGuest = { owner: await readApprovals(accountId), guest: await readApprovals(guest.id), executed: executed.length };
    const guestBody = await callHome(guestToken.token, PROJECT_SOURCE_UPDATE_ACTION_ID_V1, update);
    expect.soft(guestBody).toMatch(/target_not_local|requester_account_context_unavailable/);
    expect.soft(executed).toHaveLength(beforeGuest.executed);
    expect.soft(await readApprovals(accountId)).toEqual(beforeGuest.owner);
    expect.soft(await readApprovals(guest.id)).toEqual(beforeGuest.guest);
  });
}, 90_000);

it("shows an encrypted Session request only through the consented Machine", async () => {
  await withRemoteAssistantHome(async ({ token, machineId, connect, addEncryptedSession, mountAdditionalComputer, mountSessionRunner }) => {
    await mountSessionRunner({ acceptInput: true });
    const title = 'Private deployment request 88';
    const prompt = 'Which private rollout 88?';
    const sessionId = await addEncryptedSession(title, randomBytes(32), true, machineId, { requests: {
      rollout: { tool: 'AskUserQuestion', kind: 'user_action', createdAt: Date.now(),
        arguments: { questions: [{ question: prompt, options: [{ label: 'Canary', description: 'First region only' }] }] } },
    } });
    const { machineId: otherMachineId } = await mountAdditionalComputer();
    const outside = await addEncryptedSession('Other private Session 88', randomBytes(32), true, otherMachineId);
    await db.session.update({ where: { id: sessionId }, data: { projectKey: 'card-project' } });
    await db.session.update({ where: { id: outside }, data: { projectKey: 'outside-project' } });
    const cardTool = 'session_request_show';
    const read = async (connection: (actionId: string, input: object, target: object, toolName: string) => Promise<string>,
      id = sessionId, toolName = cardTool, target = {}) =>
        JSON.parse(await connection(SESSION_STATUS_GET_ACTION_ID_V1, { sessionId: id }, target, toolName)).result;
    const unconsented = await connect(token);
    const unreadable = await read(unconsented);
    expect.soft(unreadable, JSON.stringify(unreadable)).toMatchObject({
      structuredContent: { kind: null, state: 'unreadable', canAnswer: false },
    });
    expect.soft(JSON.stringify(unreadable)).not.toContain(title);
    expect.soft(JSON.stringify(unreadable)).not.toContain(prompt);

    const opened = await connect(token, true);
    const status = await read(opened, sessionId, 'session_status_get');
    expect.soft(JSON.parse(status.content[0].text), 'ordinary consented status').toMatchObject({ session: { id: sessionId, title } });
    expect.soft(await read(opened), "consented owner").toMatchObject({ structuredContent: {
      kind: 'question', session: { id: sessionId, title },
      questions: [{ text: prompt, choices: [{ title: 'Canary', reason: 'First region only' }] }],
    } });

    const limited = await connect(token, true, { ...API_TOKEN_FULL_GRANT_V1,
      actions: { ids: [SESSION_STATUS_GET_ACTION_ID_V1], families: [] },
      targets: { sessions: [sessionId], machines: [machineId] },
    });
    expect.soft(await read(limited), "consented scoped connection").toMatchObject({ structuredContent: { kind: 'question', canAnswer: false } });
    const excluded = await read(limited, outside);
    expect.soft(excluded.isError).toBe(true);
    expect.soft(JSON.stringify(excluded)).not.toContain('Other private Session 88');

    const guest = await createEncryptedAccount(31);
    await mountAdditionalComputer(guest);
    const guestCall = await connect(guest.token, guest);
    const denied = await read(guestCall);
    expect.soft(denied.isError).toBe(true);
    expect.soft(JSON.stringify(denied)).not.toContain(prompt);

  });
}, 90_000);

it.each(['plain', 'e2ee'] as const)('reads status for a View recipient until the share is withdrawn (%s)', async mode => {
  await withRemoteAssistantHome(async ({ connect, mountAdditionalComputer, shareSessionWith, addEncryptedSession }) => {
    const reader = mode === 'plain' ? await createPlainAccount() : await createEncryptedAccount(31);
    const { machineId } = await mountAdditionalComputer(reader);
    const { machineId: secondMachine } = await mountAdditionalComputer(reader);
    const { sessionId, withdraw } = await shareSessionWith(reader, mode);
    const privateSession = await addEncryptedSession('private session', randomBytes(32), true);
    const encryptedContent = reader.encryption ? { ...reader, encryption: reader.encryption } : undefined;
    const call = await connect(reader.token, encryptedContent);
    const limited = await connect(reader.token, encryptedContent, {
      ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [sessionId], machines: [machineId] },
    });
    const read = async (id: string, target: object, connection = call) => {
      const body = JSON.parse(await connection(SESSION_STATUS_GET_ACTION_ID_V1, { sessionId: id }, target));
      // Each failed call names its own request. Everything else must be the same.
      const { requestId: _requestId, ...result } = JSON.parse(body.result.content[0].text);
      return result;
    };
    if (mode === 'e2ee') {
      expect(await call(SESSION_TRANSCRIPT_GET_ACTION_ID_V1, { sessionId }, { machineId })).toContain(MESSAGE_CANARY);
    }
    const missing = await read(randomUUID(), {});
    expect(missing).toHaveProperty('errorCode');
    expect(await read(privateSession, {})).toEqual(missing);
    const status = { session: { id: sessionId, active: true, title: TITLE_CANARY } };
    expect.soft(await read(sessionId, {})).toMatchObject(status);
    expect.soft(await read(sessionId, { machineId })).toMatchObject(status);
    expect.soft(await read(sessionId, {}, limited)).toMatchObject(status);
    expect.soft(await read(sessionId, { machineId: secondMachine }, limited)).toMatchObject({ errorCode: 'credential_scope_denied' });
    // The other computer is still online, outside the connection's grant.
    await db.machine.update({ where: { id: machineId }, data: { active: false } });
    expect.soft(await read(sessionId, {}, limited)).toMatchObject({
      errorCode: mode === 'e2ee' ? 'e2ee_machine_required' : 'machine_offline',
      message: expect.stringMatching(/online/),
      details: { reason: 'machine_offline' },
    });
    const offline = JSON.parse(await limited(SESSION_STATUS_GET_ACTION_ID_V1, { sessionId }, {}, 'session_request_show')).result;
    expect.soft(offline, JSON.stringify(offline)).toMatchObject({
      isError: true, structuredContent: { kind: null, state: 'unreadable', canAnswer: false, computer: { online: false } },
    });
    expect.soft(JSON.stringify(offline)).not.toContain(TITLE_CANARY);
    await db.machine.update({ where: { id: machineId }, data: { active: true } });
    await withdraw();
    expect(await read(sessionId, {})).toEqual(missing);
  });
}, 90_000);

it("gives a guest's remote assistant none of the Machine owner's content", async () => {
  await withRemoteAssistantHome(async ({ accountId, machineId, sessionId, artifactId, connect, openApp, executed }) => {
    const guest = await createEncryptedAccount(31);
    await db.machineGrant.create({ data: { principalKind: 'account', machineId, accountId: guest.id,
      accessLevel: 'admin', createdByAccountId: accountId } });
    const call = await connect(guest.token);
    const reached = openApp(appAnswers);
    const reads: ReadonlyArray<readonly [string, object]> = [
      ...sessionReaders.map(actionId => [actionId, { sessionId }] as const),
      ['artifact.get', { artifactId }], ['artifact.list', {}], ['session.list', {}], ['search.conversations', search],
    ];
    for (const [actionId, input] of reads) {
      const body = await call(actionId, input);
      for (const canary of canaries) expect.soft(body, actionId).not.toContain(canary);
      expect.soft(body, actionId).toContain('target_not_local');
    }
    // The refusal comes before any reader runs with the owner's sign-in.
    expect(executed).toEqual([]);
    expect(reached).toEqual([]);
  });
});

/** A person asked for a Review of one changed file in the Session's checkout; `change` edits that file again. */
async function withPersonReview(run: (review: Parameters<Parameters<typeof withRemoteAssistantHome>[0]>[0] & Readonly<{
  start: (reviewer: string) => { sessionId: string; cwd: string; scope: 'changes'; selectedPaths: string[];
    reviewCommentAuthorIntent: 'open'; instructions: string; reviewers: [{ kind: 'person'; principal: { kind: 'account'; accountId: string }; required: true }] }; change: (line: string) => Promise<void>;
}>) => Promise<void>, reviewAgents?: true) {
  const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-outside-review-' });
  const change = (line: string) => appendFile(join(repository.rootPath, repository.trackedPath), `${line}\n`);
  try {
    await change('first change');
    await withRemoteAssistantHome(home => run({ ...home, change, start: accountId => ({
      sessionId: home.sessionId, cwd: repository.rootPath, scope: 'changes', selectedPaths: [repository.trackedPath],
      reviewCommentAuthorIntent: 'open', instructions: 'Review the selected change.',
      reviewers: [{ kind: 'person', principal: { kind: 'account', accountId }, required: true }],
    }) }), { reviewWorkspace: repository.rootPath, ...(reviewAgents ? { reviewAgents } : {}) });
  } finally {
    await rm(repository.rootPath, { recursive: true, force: true });
  }
}

type OutsideReviewHome = Parameters<Parameters<typeof withPersonReview>[0]>[0];

/** The same two Review calls through a connected assistant, or through the SDK with a token. Answers with the body or the refusal. */
async function outsideCaller(home: OutsideReviewHome, caller: 'assistant' | 'sdk', access: 'encrypted' | 'keyless',
  person?: Awaited<ReturnType<typeof createEncryptedAccount>> & { token: string }) {
  if (caller === 'assistant') {
    const call = await home.connect(person?.token ?? home.token, access === 'encrypted' ? person ?? true : undefined);
    return (actionId: string, input: object) => call(actionId, input, {});
  }
  const client = await home.sdk(access, person);
  return async (actionId: string, input: object) => JSON.stringify(await client.actions.execute(actionId as 'review.start', input as never, {
    target: actionId === REVIEW_START_ACTION_ID_V1 ? { kind: 'session', sessionId: home.sessionId } : { kind: 'machine', machineId: home.machineId } })
    .catch((error: unknown) => ({ refused: error })));
}

it.each(['assistant', 'sdk'] as const)('starts an encrypted Review and its second round from outside the app (%s)', async caller => {
  await withPersonReview(async home => {
    const { accountId, start, change, readReview } = home;
    const call = await outsideCaller(home, caller, 'encrypted');
    const before = await readApprovals(accountId);
    const started = await call(REVIEW_START_ACTION_ID_V1, start(accountId));
    const added = (await readApprovals(accountId)).filter(id => !before.includes(id));
    expect(added, started).toHaveLength(1);
    const reviewId = added[0]!;
    const first = await readReview(reviewId);
    expect(first).toMatchObject({ rounds: [{ ordinal: 1, comparisonId: expect.any(String) }] });

    await change('second change');
    // Without access to encrypted content the same call is refused with its reason, and the Review stays as it was.
    const withoutAccess = await outsideCaller(home, caller, 'keyless');
    expect(await withoutAccess(REVIEW_NEW_ROUND_ACTION_ID_V1, { reviewId }))
      .toContain(caller === 'assistant' ? 'e2ee_machine_required' : 'client_required');
    expect(await readReview(reviewId)).toEqual(first);

    const again = await call(REVIEW_NEW_ROUND_ACTION_ID_V1, { reviewId });
    const reopened = await readReview(reviewId);
    expect(reopened, again).toMatchObject({ rounds: [{ ordinal: 1 }, { ordinal: 2, comparisonId: expect.any(String) }] });
    expect(reopened!.rounds[1]!.comparisonId).not.toBe(first!.rounds[0]!.comparisonId);
  });
}, 90_000);

it('starts an encrypted detached Review with a person as reviewer using a full-access token', async () => {
  await withPersonReview(async ({ accountId, machineId, start, readReview, sdk }) => {
    const client = await sdk('encrypted');
    try {
      const { sessionId: _attached, ...review } = start(accountId);
      const before = await readApprovals(accountId);
      await client.actions.execute(REVIEW_START_ACTION_ID_V1, { ...review, target: { kind: 'detached' } } as never,
        { target: { kind: 'machine', machineId } });
      const added = (await readApprovals(accountId)).filter(id => !before.includes(id));
      expect(added).toHaveLength(1);
      expect(await readReview(added[0]!)).toMatchObject({ rounds: [{ ordinal: 1 }] });
      expect(await db.reviewRequestedReviewer.findFirst({ where: { reviewId: added[0], roundOrdinal: 1 } }))
        .toMatchObject({ principal: { kind: 'account', accountId }, required: true });
    } finally {
      await client.close();
    }
  });
}, 90_000);

it.each(['full-access', 'limited'] as const)('starts a plain detached Review with a person as reviewer using a %s token', async kind => {
  await withPersonReview(async ({ start, plainSdk, mountAdditionalComputer }) => {
    const person = await createPlainAccount();
    const { machineId } = await mountAdditionalComputer(person);
    const grant: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1,
      actions: { ids: [REVIEW_START_ACTION_ID_V1, 'scm.diffSummary.capture', 'scm.status.snapshot', 'review.reviewers.set'], families: [] } };
    const client = await plainSdk(person, kind === 'limited' ? grant : undefined);
    try {
      const { sessionId: _attached, ...input } = start(person.id);
      const result = await client.actions.execute(REVIEW_START_ACTION_ID_V1,
        { ...input, target: { kind: 'detached' } } as never,
        { target: { kind: 'machine', machineId } });
      expect(result).toMatchObject({ reviewRound: { reviewId: expect.any(String), roundOrdinal: 1 } });
      const { reviewId } = (result as { reviewRound: { reviewId: string } }).reviewRound;
      expect(await db.reviewRequestedReviewer.findFirst({ where: { reviewId, roundOrdinal: 1 } }))
        .toMatchObject({ principal: { kind: 'account', accountId: person.id }, required: true });
    } finally {
      await client.close();
    }
  });
}, 90_000);

it('reads the encrypted Review from a fresh connection using the token that started it', async () => {
  await withPersonReview(async ({ accountId, machineId, start, permittedSdk, connectToken, mountAdditionalComputer }) => {
    const { sessionId: _attached, ...input } = start(accountId);
    const target = { kind: 'machine' as const, machineId };
    const grant: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1,
      actions: { ids: [REVIEW_START_ACTION_ID_V1, 'review.get', 'scm.diffSummary.capture', 'scm.status.snapshot', 'review.reviewers.set'], families: [] } };
    const other = await mountAdditionalComputer();
    let issued!: { token: string; tokenId: string };
    const creator = await permittedSdk({ grant, issued: (token, tokenId) => { issued = { token, tokenId }; } });
    const unlisted = await mountAdditionalComputer();
    const second = await permittedSdk({ grant });
    const readOnly = await permittedSdk({ grant: { ...grant, actions: { ids: ['review.get'], families: [] } } });
    let fresh: ReturnType<typeof connectToken> | undefined;
    try {
      const startInput = { ...input, target: { kind: 'detached' } } as never;
      const result = await creator.actions.execute(REVIEW_START_ACTION_ID_V1, startInput, { target });
      await creator.close();
      fresh = connectToken(issued.token);
      expect(result).toMatchObject({ reviewRound: { reviewId: expect.any(String), roundOrdinal: 1 } });
      const { reviewId } = (result as { reviewRound: { reviewId: string } }).reviewRound;
      const read = { reviewId, includeHeaderArtifact: true, includeContentArtifact: true } as const;
      await expect(fresh.actions.execute('review.get', { reviewId }, { target }))
        .resolves.toMatchObject({ review: { reviewId, state: 'completed' } });
      const opened = await fresh.actions.execute('review.get', read, { target });
      expect(opened).toMatchObject({ review: { reviewId, state: 'completed' }, reviewHeader: { title: expect.any(String) },
        reviewContent: { v: 1, rounds: [{ ordinal: 1 }] } });
      expect(opened).not.toHaveProperty('contentArtifact');
      await expect(second.actions.execute('review.get', read, { target })).rejects.toMatchObject({ code: 'review_not_found' });
      await expect(readOnly.actions.execute('review.get', read, { target })).rejects.toMatchObject({ code: 'review_not_found' });
      await expect(readOnly.actions.execute(REVIEW_START_ACTION_ID_V1, startInput, { target }))
        .rejects.toMatchObject({ code: 'credential_scope_denied' });
      await expect(fresh.actions.execute('review.get', read, { target: { kind: 'machine', machineId: other.machineId } }))
        .rejects.toMatchObject({ code: 'review_not_found' });
      await expect(fresh.actions.execute('review.get', read, { target: { kind: 'machine', machineId: unlisted.machineId } }))
        .rejects.toMatchObject({ code: 'client_required' });
      expect(await auth.revokeApiToken({ accountId, tokenId: issued.tokenId })).toMatchObject({ revoked: true });
      await expect(fresh.actions.execute('review.get', read, { target })).rejects.toMatchObject({ status: 401 });
    } finally {
      await Promise.all([creator.close(), second.close(), readOnly.close(), fresh?.close()]);
    }
  });
}, 90_000);

const reviewTokenGrant = { ...API_TOKEN_FULL_GRANT_V1,
  actions: { ids: [REVIEW_START_ACTION_ID_V1, REVIEW_GET_ACTION_ID_V1], families: [] } } satisfies ApiTokenGrantV1;

it('reads findings from a detached Agent after reconnecting with a limited token', async () => {
  const initialReviewTurns = completedReviewTurns;
  await withPersonReview(async ({ accountId, machineId, start, permittedSdk, connectToken }) => {
    const { sessionId: _attached, ...input } = start(accountId);
    const target = { kind: 'machine' as const, machineId };
    let token = '';
    const creator = await permittedSdk({ grant: reviewTokenGrant, replayFirstReviewStart: true, issued: value => { token = value; } });
    try {
      const review = ReviewStartInputSchema.parse({ ...input, target: { kind: 'detached' },
        reviewers: [{ kind: 'engine', engineId: 'codex' }] });
      const options = { target, requestId: randomUUID() };
      const first = await creator.actions.execute(REVIEW_START_ACTION_ID_V1, review, options) as {
        reviewRound: { reviewId: string; roundOrdinal: number };
      };
      const second = await creator.actions.execute(REVIEW_START_ACTION_ID_V1, review, { target }) as typeof first;
      expect(second.reviewRound.reviewId).not.toBe(first.reviewRound.reviewId);
      await creator.close();
      const fresh = connectToken(token);
      try {
        for (const { reviewRound: { reviewId } } of [first, second]) {
          let result: unknown;
          await expect.poll(async () => {
            result = await fresh.actions.execute(REVIEW_GET_ACTION_ID_V1, { reviewId, includeContentArtifact: true }, { target });
            return (result as { review: { state: string } }).review.state;
          }, { timeout: 15_000 }).toMatch(/^(completed|failed|partial)$/);
          expect(result, JSON.stringify(result)).toMatchObject({
            review: { reviewId, state: 'completed' },
            reviewContent: { rounds: [{ ordinal: 1, reviewerOutcomes: [expect.objectContaining({ outcome: 'completed' })] }] },
            reviewFindings: expect.arrayContaining([expect.objectContaining({ title: FINDING_TITLE })]),
          });
          const published = await db.reviewComment.findMany({ where: { reviewId },
            select: { runId: true, snapshotEnvelopeJson: true, bodyEnvelopeJson: true } });
          expect(published.some(item => item.runId !== null)).toBe(true);
          expect(JSON.stringify(published)).not.toContain(FINDING_TITLE);
        }
      } finally { await fresh.close(); }
      expect(completedReviewTurns - initialReviewTurns).toBe(2);
    } finally { await creator.close(); }
  }, true);
}, 90_000);

it.each(['completed', 'partial', 'failed'] as const)('settles a two-Agent Review as %s for a limited token', async state => {
  const turnsBefore = completedReviewTurns;
  remainingReviewReplies = [state === 'failed' ? null : FINDING_TITLE, state === 'completed' ? SECOND_FINDING_TITLE : null];
  try {
    await withPersonReview(async ({ accountId, machineId, start, permittedSdk, connectToken, finishReviewWorkflow }) => {
      const { sessionId: _attached, ...input } = start(accountId);
      const target = { kind: 'machine' as const, machineId };
      let token = '';
      const creator = await permittedSdk({ grant: reviewTokenGrant, replayFirstReviewStart: true, issued: value => { token = value; } });
      try {
        const reviewer = { kind: 'engine', engineId: 'codex' } as const;
        const review = ReviewStartInputSchema.parse({ ...input, target: { kind: 'detached' }, reviewers: [reviewer, reviewer] });
        const { reviewRound: { reviewId }, run: { id: runId } } = await creator.actions.execute(REVIEW_START_ACTION_ID_V1, review,
          { target, requestId: randomUUID() }) as { reviewRound: { reviewId: string }; run: { id: string } };
        await creator.close();
        await finishReviewWorkflow(runId, state === 'failed' ? { state, settledTerminalCustody: true } : undefined);
        const fresh = connectToken(token);
        try {
          const result = await fresh.actions.execute(REVIEW_GET_ACTION_ID_V1, { reviewId, includeContentArtifact: true }, { target });
          const expectedTitles = state === 'completed' ? [FINDING_TITLE, SECOND_FINDING_TITLE] : state === 'partial' ? [FINDING_TITLE] : [];
          expect(result, JSON.stringify(result)).toMatchObject({
            review: { reviewId, state },
            reviewContent: { rounds: [{ ordinal: 1, reviewerOutcomes: expect.arrayContaining([
              expect.objectContaining({ outcome: state === 'failed' ? 'failed' : 'completed' }),
              expect.objectContaining({ outcome: state === 'completed' ? 'completed' : 'failed' }),
            ]) }] },
            reviewFindings: expect.arrayContaining(expectedTitles.map(title => expect.objectContaining({ title }))),
          });
          expect(completedReviewTurns - turnsBefore).toBe(2);

          const runs = await db.automationRun.findMany({ where: { accountId }, select: { id: true } });
          expect(runs).toEqual([{ id: runId }]);
          const definition = { version: 1, defaults: { agentTarget: { kind: 'agent',
            identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
          blocks: [{ kind: 'step', id: 'work', document: { text: 'Look around', references: [], attachments: [] } }] };
          const inline = { source: { kind: 'inline', definition }, runId: randomUUID() };
          await expect(fresh.actions.execute(WORKFLOW_RUN_GET_ACTION_ID_V1, { runId }, { target }))
            .rejects.toMatchObject({ code: 'credential_scope_denied' });
          await expect(fresh.actions.execute(WORKFLOW_RUN_START_ACTION_ID_V1, inline as never, { target }))
            .rejects.toMatchObject({ code: 'credential_scope_denied' });
          const workflowToken = await permittedSdk({ grant: { ...reviewTokenGrant, actions: {
            ids: [WORKFLOW_RUN_START_ACTION_ID_V1], families: [],
          } } });
          try {
            await expect(workflowToken.actions.execute(WORKFLOW_RUN_START_ACTION_ID_V1, inline as never, { target }))
              .rejects.toMatchObject({ code: 'client_required' });
          } finally { await workflowToken.close(); }
          expect(await db.automationRun.count({ where: { accountId } })).toBe(1);

          const findings = await db.reviewComment.findMany({ where: { reviewId },
            select: { runId: true, snapshotEnvelopeJson: true, bodyEnvelopeJson: true } });
          expect(new Set(findings.flatMap(item => item.runId ? [item.runId] : [])).size).toBe(expectedTitles.length);
          for (const title of expectedTitles) expect(JSON.stringify(findings)).not.toContain(title);
        } finally { await fresh.close(); }
      } finally { await creator.close(); }
    }, true);
  } finally { remainingReviewReplies = undefined; }
}, 90_000);

const plainReviewTokenGrant = { ...reviewTokenGrant, actions: {
  ...reviewTokenGrant.actions, ids: [...reviewTokenGrant.actions.ids, 'scm.diffSummary.capture', 'scm.status.snapshot'],
} } satisfies ApiTokenGrantV1;

it('settles the built-in Workflow for a two-Agent plain Review started with a limited token', async () => {
  const turnsBefore = completedReviewTurns;
  remainingReviewReplies = [FINDING_TITLE, SECOND_FINDING_TITLE];
  try {
    await withPersonReview(async ({ start, plainSdk, mountAdditionalComputer }) => {
      const person = await createPlainAccount();
      const { machineId, finishReviewWorkflow } = await mountAdditionalComputer(person);
      if (!finishReviewWorkflow) throw new Error('Review Workflow executor is unavailable');
      const target = { kind: 'machine' as const, machineId };
      let reconnect: (() => ReturnType<typeof connectSdk>) | undefined;
      const client = await plainSdk(person, plainReviewTokenGrant, reopen => { reconnect = reopen; });
      const { sessionId: _attached, ...input } = start(person.id);
      const reviewer = { kind: 'engine', engineId: 'codex' } as const;
      const review = ReviewStartInputSchema.parse({ ...input, target: { kind: 'detached' }, reviewers: [reviewer, reviewer] });
      let started: { reviewRound: { reviewId: string; roundOrdinal: number }; run: { id: string } };
      try {
        await expect(client.actions.execute(REVIEW_START_ACTION_ID_V1, { ...review, then: 'fix' }, { target }))
          .rejects.toMatchObject({ code: 'credential_scope_denied', details: { actionId: 'review.apply', reason: 'action_not_granted' } });
        expect(await db.automationRun.count({ where: { accountId: person.id } })).toBe(0);
        started = await client.actions.execute(REVIEW_START_ACTION_ID_V1, review, { target }) as typeof started;
      } finally { await client.close(); }
      await finishReviewWorkflow(started.run.id);
      if (!reconnect) throw new Error('Review token reconnect is unavailable');
      const reopened = reconnect();
      try {
        const { reviewId } = started.reviewRound;
        const result = ReviewGetResponseV1Schema.parse(
          await reopened.actions.execute(REVIEW_GET_ACTION_ID_V1, { reviewId, includeContentArtifact: true }, { target }),
        );
        expect(result).toMatchObject({
          review: { reviewId, state: 'completed' },
          reviewFindings: expect.arrayContaining([FINDING_TITLE, SECOND_FINDING_TITLE].map(title => expect.objectContaining({ title }))),
        });
        const artifact = result.contentArtifact;
        expect(artifact).toMatchObject({ id: reviewId, encryptionMode: 'plain' });
        if (!artifact) throw new Error('Review content artifact is unavailable');
        const record = openReviewArtifactV1({
          artifactId: artifact.id,
          header: ReviewArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(artifact.header)),
          body: ArtifactBodyEnvelopeV1StoredSchema.parse(decodePlainArtifactStoredContent(artifact.body)).body,
        });
        expect(record.rounds).toMatchObject([
          { ordinal: 1, state: 'completed', reviewerOutcomes: [{ outcome: 'completed' }, { outcome: 'completed' }] },
        ]);
        expect(completedReviewTurns - turnsBefore).toBe(2);
      } finally { await reopened.close(); }
    }, true);
  } finally { remainingReviewReplies = undefined; }
}, 90_000);

it('starts no reviewers for a two-Agent plain Review after its limited token is withdrawn', async () => {
  const turnsBefore = completedReviewTurns;
  await withPersonReview(async ({ start, plainSdk, mountAdditionalComputer }) => {
    const person = await createPlainAccount();
    const { machineId, finishReviewWorkflow } = await mountAdditionalComputer(person);
    if (!finishReviewWorkflow) throw new Error('Review Workflow executor is unavailable');
    const client = await plainSdk(person, plainReviewTokenGrant);
    const { sessionId: _attached, ...input } = start(person.id);
    const reviewer = { kind: 'engine', engineId: 'codex' } as const;
    const review = ReviewStartInputSchema.parse({ ...input, target: { kind: 'detached' }, reviewers: [reviewer, reviewer] });
    let started: { run: { id: string } };
    try {
      started = await client.actions.execute(REVIEW_START_ACTION_ID_V1, review, {
        target: { kind: 'machine', machineId },
      }) as typeof started;
    } finally { await client.close(); }

    expect(await auth.revokeAllApiTokens(person.id)).toMatchObject({ revokedCount: 1 });
    await finishReviewWorkflow(started.run.id, { state: 'failed', reason: 'invalid_token' });
    // The provider fixture counts prompts as soon as the Agent receives them.
    expect(completedReviewTurns - turnsBefore).toBe(0);
  }, true);
}, 90_000);

it('returns a readable Review reference when its Workflow cannot start', async () => {
  const turns = completedReviewTurns;
  await withPersonReview(async ({ accountId, machineId, start, permittedSdk, connectToken }) => {
    const { sessionId: _attached, ...input } = start(accountId);
    const target = { kind: 'machine' as const, machineId };
    const env = createEnvKeyScope(['HAPPIER_FEATURE_WORKFLOWS__ENABLED']);
    let token = '';
    const client = await permittedSdk({ grant: reviewTokenGrant, issued: value => { token = value; } });
    try {
      const before = await readApprovals(accountId);
      const agent = { kind: 'engine', engineId: 'codex' } as const;
      const review = ReviewStartInputSchema.parse({ ...input, target: { kind: 'detached' }, reviewers: [agent, agent] });
      env.patch({ HAPPIER_FEATURE_WORKFLOWS__ENABLED: '0' });
      const refused = await client.actions.execute(REVIEW_START_ACTION_ID_V1, review, { target }).catch(error => error);
      const [reviewId, ...other] = (await readApprovals(accountId)).filter(id => !before.includes(id));
      expect(reviewId).toBeDefined();
      expect(other).toEqual([]);
      expect(refused).toMatchObject({ details: { reviewRound: { reviewId, roundOrdinal: 1 } } });
      expect(await db.automationRun.count({ where: { accountId } })).toBe(0);
      expect(completedReviewTurns).toBe(turns);
      const fresh = connectToken(token);
      try {
        expect(await fresh.actions.execute(REVIEW_GET_ACTION_ID_V1, { reviewId: reviewId!, includeContentArtifact: true }, { target }))
          .toMatchObject({ review: { reviewId, state: 'failed' } });
      } finally { await fresh.close(); }
    } finally {
      env.restore();
      await client.close();
    }
  }, true);
}, 90_000);

it.each(['fix', 'human reviewer'] as const)('reports missing %s permission before creating a Review', async kind => {
  await withPersonReview(async ({ accountId, machineId, start, permittedSdk }) => {
    const { sessionId: _attached, ...input } = start(accountId);
    const client = await permittedSdk({ grant: reviewTokenGrant });
    try {
      const before = await readApprovals(accountId);
      const agent = { kind: 'engine', engineId: 'codex' } as const;
      const review = ReviewStartInputSchema.parse({ ...input, target: { kind: 'detached' },
        ...(kind === 'fix' ? { then: 'fix', reviewers: [agent] } : { reviewers: [agent, ...input.reviewers] }) });
      const actionId = kind === 'fix' ? 'review.apply' : 'review.reviewers.set';
      await expect(client.actions.execute(REVIEW_START_ACTION_ID_V1, review, { target: { kind: 'machine', machineId } }))
        .rejects.toMatchObject({ code: 'credential_scope_denied', details: { actionId, reason: 'action_not_granted' } });
      expect(await readApprovals(accountId)).toEqual(before);
      expect(await db.automationRun.count({ where: { accountId } })).toBe(0);
    } finally { await client.close(); }
  }, true);
}, 90_000);

it.each(['e2ee', 'plain'] as const)('refuses a detached %s Review that shall fix without a Session before creating it', async mode => {
  await withPersonReview(async home => {
    const plain = mode === 'plain' ? await createPlainAccount() : undefined;
    const accountId = plain?.id ?? home.accountId;
    const owner = plain ? await home.plainSdk(plain) : await home.sdk('encrypted');
    const { machineId } = plain ? await home.mountAdditionalComputer(plain) : home;
    try {
      const { sessionId: _attached, ...input } = home.start(accountId);
      const agent = { kind: 'engine', engineId: 'codex' } as const;
      const review = ReviewStartInputSchema.parse({ ...input, target: { kind: 'detached' }, then: 'fix', reviewers: [agent, agent] });
      const before = await db.artifact.count({ where: { accountId } });
      const refused = await owner.actions.execute(REVIEW_START_ACTION_ID_V1, review, { target: { kind: 'machine', machineId } })
        .then(() => null, (error: { code?: string }) => error);
      expect({ code: refused?.code, reviews: await db.artifact.count({ where: { accountId } }) - before,
        runs: await db.automationRun.count({ where: { accountId } }) }).toEqual({ code: 'session_not_selected', reviews: 0, runs: 0 });
    } finally { await owner.close(); }
  }, true);
}, 90_000);

it.each(['e2ee', 'plain'] as const)("refuses a limited token's start against a person's %s Review round", async mode => {
  await withPersonReview(async home => {
    const plain = mode === 'plain' ? await createPlainAccount() : undefined;
    const owner = plain ? await home.plainSdk(plain) : await home.sdk('encrypted');
    const { machineId } = plain ? await home.mountAdditionalComputer(plain) : home;
    const target = { kind: 'machine' as const, machineId };
    const limited = plain ? await home.plainSdk(plain, reviewTokenGrant) : await home.permittedSdk({ grant: reviewTokenGrant });
    try {
      const { sessionId: _attached, ...input } = home.start(plain?.id ?? home.accountId);
      const reviewRound = (await owner.actions.execute(REVIEW_START_ACTION_ID_V1,
        ReviewStartInputSchema.parse({ ...input, target: { kind: 'detached' } }), { target }) as {
          reviewRound: { reviewId: string; roundOrdinal: number };
        }).reviewRound;
      const readRecord = () => db.artifact.findUniqueOrThrow({ where: { id: reviewRound.reviewId } });
      const before = await readRecord();
      await expect(limited.actions.execute(REVIEW_START_ACTION_ID_V1, ReviewStartInputSchema.parse({
        ...input, target: { kind: 'detached' }, reviewRound, reviewers: [{ kind: 'engine', engineId: 'codex' }],
      }), { target })).rejects.toMatchObject({ code: 'review_not_found' });
      expect(await readRecord()).toEqual(before);
    } finally { await Promise.all([limited.close(), owner.close()]); }
  });
}, 90_000);

it.each([['round', 'e2ee'], ['round', 'plain'], ['answer', 'e2ee']] as const)("saves no %s of a limited token's background Run into a person's %s Review", async (kind, mode) => {
  await withPersonReview(async home => {
    const plain = mode === 'plain' ? await createPlainAccount() : undefined;
    const owner = plain ? await home.plainSdk(plain) : await home.sdk('encrypted');
    const { machineId } = plain ? await home.mountAdditionalComputer(plain) : home;
    const target = { kind: 'machine' as const, machineId };
    const grant: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1, actions: { ids: ['execution.run.start'], families: [] } };
    const limited = plain ? await home.plainSdk(plain, grant) : await home.permittedSdk({ grant });
    try {
      const { sessionId: _attached, ...input } = home.start(plain?.id ?? home.accountId);
      const { reviewRound } = await owner.actions.execute(REVIEW_START_ACTION_ID_V1,
        ReviewStartInputSchema.parse({ ...input, target: { kind: 'detached' }, ...(kind === 'answer' ? { reviewers: [{ kind: 'engine', engineId: 'codex' }] } : {}) }),
        { target }) as { reviewRound: { reviewId: string; roundOrdinal: number } };
      if (kind === 'answer') await expect.poll(async () => await owner.actions.execute(REVIEW_GET_ACTION_ID_V1, { reviewId: reviewRound.reviewId }, { target }),
        { timeout: 20_000 }).toMatchObject({ review: { state: 'completed' } });
      const finding = kind === 'answer' ? await db.reviewComment.findFirstOrThrow({ where: { reviewId: reviewRound.reviewId } }) : null;
      const initialReviewTurns = completedReviewTurns;
      const readReview = async () => ({ record: await db.artifact.findUniqueOrThrow({ where: { id: reviewRound.reviewId } }),
        findings: await db.reviewComment.count({ where: { reviewId: reviewRound.reviewId } }) });
      const before = await readReview();
      const answer = await limited.actions.execute('execution.run.start', { sessionId: null, cwd: input.cwd, intent: 'review',
        instructions: input.instructions, backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
        intentInput: finding ? { kind: 'review_follow_up.v1', parentRunRef: { runId: finding.runId, callId: randomUUID(), backendId: 'codex' },
          threadId: 'thread', findingIds: ['validate-input'], messageMarkdown: 'Is it settled?', summary: 'One finding', overviewMarkdown: 'One finding',
          findings: [{ id: 'validate-input', title: FINDING_TITLE, severity: 'high', category: 'correctness', summary: 'Reject invalid input.',
            comment: { id: finding.id, state: finding.state, serverRevision: Number(finding.serverRevision), reviewId: reviewRound.reviewId } }],
        } : { ...ReviewStartInputSchema.parse({ ...input, reviewers: [{ kind: 'engine', engineId: 'codex' }] }), engineId: 'codex',
          engines: { codex: {} }, reviewRound, reviewReviewerId: 'step-1-reviewer-1', reviewRoundSettlement: 'execution' } } as never, { target })
        .then(value => JSON.stringify(value), error => `${String(error)} ${JSON.stringify(error)}`);
      expect(answer).toContain(kind === 'answer' ? 'credential_scope_denied' : 'review_not_found');
      expect(await readReview()).toEqual(before);
      expect(completedReviewTurns).toBe(initialReviewTurns);
    } finally { await Promise.all([limited.close(), owner.close()]); }
  }, true);
}, 90_000);

it("refuses a Review when the token is limited to computers or Sessions", async () => {
  await withPersonReview(async ({ accountId, machineId, sessionId, start, permittedSdk }) => {
    const before = await readApprovals(accountId);
    const actions = { ids: ['session.transcript.get', REVIEW_START_ACTION_ID_V1], families: [] };
    for (const targets of [{ sessions: [sessionId], machines: [] }, { sessions: [], machines: [machineId] }]) {
      const client = await permittedSdk({ grant: { ...API_TOKEN_FULL_GRANT_V1, actions, targets } });
      try {
        const { sessionId: _attached, ...review } = start(accountId);
        // One Review of the Session it holds, the others of a folder on the computer.
        await expect.soft(targets?.sessions.length
          ? client.actions.execute(REVIEW_START_ACTION_ID_V1, start(accountId) as never, { target: { kind: 'session', sessionId } })
          : client.actions.execute(REVIEW_START_ACTION_ID_V1, { ...review, target: { kind: 'detached' } } as never, { target: { kind: 'machine', machineId } }),
        JSON.stringify(targets))
          .rejects.toMatchObject({ code: 'credential_scope_denied', message: "A limited API token can't start a Review yet. Start it in Happier, or use a full-access token." });
      } finally {
        await client.close();
      }
    }
    expect(await readApprovals(accountId)).toEqual(before);
  });
}, 90_000);

it.each(['assistant', 'sdk'] as const)("runs none of a guest's Review calls as the computer's owner (%s)", async caller => {
  await withPersonReview(async home => {
    const { accountId, machineId, sessionId, start, change, readReview, executed } = home;
    const own = await outsideCaller(home, 'assistant', 'encrypted');
    const before = await readApprovals(accountId);
    const started = await own(REVIEW_START_ACTION_ID_V1, start(accountId));
    const reviewId = (await readApprovals(accountId)).find(id => !before.includes(id))!;
    expect(reviewId, started).toBeTruthy();
    const review = await readReview(reviewId);
    await change('second change');

    // The guest manages the computer, may edit the Session, and gives the caller their own encrypted content.
    const guest = await createEncryptedAccount(31);
    await db.machineGrant.create({ data: { principalKind: 'account', machineId, accountId: guest.id,
      accessLevel: 'admin', createdByAccountId: accountId } });
    await db.sessionGrant.create({ data: { principalKind: 'account', sessionId, accountId: guest.id,
      accessLevel: 'edit', createdByAccountId: accountId } });
    const artifacts = { owner: await readApprovals(accountId), guest: await readApprovals(guest.id) };
    executed.length = 0;
    const call = await outsideCaller(home, caller, 'encrypted', guest);
    for (const [actionId, input] of [
      [REVIEW_START_ACTION_ID_V1, start(guest.id)], [REVIEW_NEW_ROUND_ACTION_ID_V1, { reviewId }],
    ] as const) {
      const body = await call(actionId, input);
      expect.soft(body, actionId).toMatch(caller === 'assistant' ? /e2ee_machine_required/ : /target_unavailable|invalid_encrypted_envelope/);
    }
    expect(executed).toEqual([]);
    expect({ owner: await readApprovals(accountId), guest: await readApprovals(guest.id) }).toEqual(artifacts);
    expect(await readReview(reviewId)).toEqual(review);
  });
}, 90_000);
