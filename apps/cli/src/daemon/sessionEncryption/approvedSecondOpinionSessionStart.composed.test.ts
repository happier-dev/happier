import axios from 'axios';
import nacl from 'tweetnacl';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { createActionExecutor, computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { DiscussionSecondOpinionStartInputV1Schema } from '@happier-dev/protocol/discussions/secondOpinionActions';
import { DiscussionStoredParticipantLaunchV1Schema, modelParticipantLaunchesEqual } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import { decodeBase64 } from 'privacy-kit';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { readReviewedMachineRpcChildFamilyV1 } from '@happier-dev/protocol/machines/peer/mediation/rpc/reviewedChildFamilyV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { buildDiscussionMutationRequestBodyV1 } from '@happier-dev/protocol/discussions/api';
import { deriveDiscussionFollowInputLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { buildTrustedHostSessionInputAdmissionV1, projectSettledSessionInputMeta, readSessionInputRequest,
  SESSION_MESSAGE_PROVENANCE_META_KEY, SessionInputAdmissionReceiptV1Schema, SessionInputRequestV1Schema,
  settleSessionInputRequestV1, withSessionInputAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SessionPendingEnqueueByMachineRequestV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { deriveSessionMessageReplyReturnLocalIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { SessionAgentStartSelectionRequestV1Schema } from '@happier-dev/protocol/sessions/agentStartSelectionV1';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';

import { encryptSessionMessagePayload, encryptSessionPayload } from '@/session/transport/encryption/sessionStoredContentCodec';
import { resolveSessionRpcContent } from '@/session/transport/rpc/sessionRpc';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { HostAgentIsolationLaunchSnapshot } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import * as installationStore from '@/daemon/identity/store';
import * as persistence from '@/persistence';
import type { TrackedSessionMap } from '@/daemon/sessions/sessionTrackingKey';
import type { StoredCredentials } from '@/persistence';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import type { MachineActionDirectTargetTransport } from '@/session/actions/cliActionDeps/types';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createDiscussionFollowInputIntake } from '@/agent/runtime/session/follow/discussionFollowInput';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { logger } from '@/ui/logger';

import { machineRowKeysFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import * as requesterAccountOwner from './requesterAccountActionProjection';

import { createLightSqliteHarness, type LightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { createEnrolledE2eeFixtureAccount } from '../../../../server/sources/testkit/accountEncryption';
import { registerAccountEncryptionRoutes } from '../../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { createDiscussion, postDiscussionMessage } from '../../../../server/sources/app/discussions/mutations';
import { createPresentUserSessionAccessAuthentication } from '../../../../server/sources/app/session/access/sessionAccessAuthentication.testkit';
import { db } from '../../../../server/sources/storage/db';
import { registerDiscussionRoutes } from '../../../../server/sources/app/api/routes/discussions/registerDiscussionRoutes';

import { bindDiscussionParticipantSessionInTx } from '../../../../server/sources/app/discussions/accessService';
import { registerSessionMessageRoutes } from '../../../../server/sources/app/api/routes/session/registerSessionMessageRoutes';
import { resolveMachineAdmissionInTx } from '../../../../server/sources/app/machines/machineAccess';
import { observePendingSessionFollowForDestinationInTx } from '../../../../server/sources/app/session/follow/sessionFollowEdgeService';
import { applySessionTurnMutation, createSessionMessage } from '../../../../server/sources/app/session/sessionWriteService';
import { enqueuePendingMessageByAuthenticatedMachine, materializeNextPendingMessage, resolveAcceptedPendingDelivery,
  settlePendingInputAdmission } from '../../../../server/sources/app/session/pending/pendingMessageService';
import { inTx } from '../../../../server/sources/storage/inTx';

/** An owner this path must not reach. */
const unmounted = (owner: string) => new Proxy(() => {}, {
  get: (_target, key) => { throw new Error(`${owner}.${String(key)} is outside this path`); },
  apply: () => { throw new Error(`${owner} is outside this path`); },
}) as never;

// The physical control listener belongs to the installed daemon process.
vi.mock('@/daemon/controlServer', () => ({
  startDaemonControlServer: async () => ({ port: 44322, stop: async () => {} }),
}));

let homeDatabase: LightSqliteHarness;
beforeAll(async () => {
  homeDatabase = await createLightSqliteHarness({ tempDirPrefix: 'review-home-',
    env: { HAPPIER_SERVER_IDENTITY_ID: 'srv_fixture_home', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_SESSIONS__ENABLED: '1', HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1' } });
}, 120_000);
afterAll(async () => { await homeDatabase?.close(); });

let channel: Awaited<ReturnType<typeof createRequesterCurrentnessSocketHarness>>;
beforeEach(async () => { channel = await createRequesterCurrentnessSocketHarness(); });
afterEach(async () => {
  requesterAccountOwner.resetVerifiedRequesterAccountSettingsCacheForTests();
  await channel.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** The daemon of the computer the reviewer runs on, up to its Agent's launch: no plugins are applied here. */
async function startReviewerDaemon(input: Readonly<{
  happyHomeDir: string; serverId: string; serverHttpBaseUrl: string; homeServerIdentityId: string; machineId: string; accountId: string;
  credentials: StoredCredentials; installation: Awaited<ReturnType<typeof installationStore.readOrCreateInstallationIdentity>>;
}>) {
  const { writeFile, mkdir } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { createRequesterSessionControlRuntimeFixture } = await import('@/daemon/testkit/requesterSessionControlRuntimeFixture');
  const { ConnectedServiceRuntimeRegistry } = await import('@/daemon/connectedServices/runtimeRegistry/registry');
  const { createRequesterSessionRuntimeContextResolver, resolveRequesterSessionBootstrapFromCustody } = await import('./requesterSessionCredentials');
  const trackedSessions: TrackedSessionMap = new Map();
  const daemonHome = join(input.happyHomeDir, 'reviewer-daemon');
  const activeServerDir = join(daemonHome, 'servers', input.serverId);
  await mkdir(activeServerDir, { recursive: true });
  const daemon = await createRequesterSessionControlRuntimeFixture({
    happyHomeDir: daemonHome, activeServerDir, serverId: input.serverId, serverHttpBaseUrl: input.serverHttpBaseUrl,
    machineId: input.machineId, custodianAccountId: input.accountId, credentials: { ...input.credentials, credentialProvenance: 'stored_session' },
    connectedServicesMaterializationBaseDir: join(daemonHome, 'connected-services'), registry: new ConnectedServiceRuntimeRegistry(),
    trackedSessions, getRequester: () => null, processEnv: { ...process.env },
    beforeStartup: async () => {
      await writeFile(join(daemonHome, 'installation-identity.json'), JSON.stringify(input.installation));
      await writeFile(join(activeServerDir, 'access.key'), JSON.stringify(persistence.encodeStoredCredentials(input.credentials)), { mode: 0o600 });
    },
    // The person's own start keeps no private copy of a sign-in; the real store says so.
    resolveRequesterSessionRuntimeContext: createRequesterSessionRuntimeContextResolver({ trackedSessions,
      getCreateRuntime: () => async () => { throw new Error('No private sign-in was kept for this start'); },
      recoverBootstrap: ({ sessionId, attribution, signal }) => resolveRequesterSessionBootstrapFromCustody({
        happyHomeDir: daemonHome, serverId: input.serverId, sessionId, serverHttpBaseUrl: input.serverHttpBaseUrl, signal,
        ...(attribution ? { expectedAttribution: attribution } : {}),
        machineAdmissionBoundary: { machineId: input.machineId, daemonToken: input.credentials.token, readInstallation: () => input.installation,
          getObservedServerIdentityId: () => input.homeServerIdentityId, isHomeCurrent: () => true } }) }),
    resolveQualifiedConnectedAccountV4Support: () => 'advertised',
    startup: { resolveSessionSpawnDirectTargetTransport: () => undefined,
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: input.machineId, serverIdentityId: input.homeServerIdentityId }) },
  });
  return { runtime: daemon.runtime, close: daemon.dispose };
}

it.each([
  { choice: 'Code', failure: null }, { choice: 'Code', failure: null, computer: 'other' }, { choice: 'Claude Preset', failure: null },
  { choice: 'Claude Preset', failure: null, computer: 'other' },
  { choice: 'named model', failure: null }, { choice: 'named model', failure: null, computer: 'other' },
  // A colleague's computer cannot install the reviewer on this Use grant.
  { choice: 'Code', failure: 'install_needed', computer: 'colleague' },
  { choice: 'Code', failure: null, computer: 'colleague' },
  { choice: 'Code', failure: 'requester_home_disconnect', computer: 'colleague' },
  { choice: 'Code', failure: 'requester_cleanup', computer: 'colleague' },
  { choice: 'Code', failure: 'other_account', computer: 'other' },
  { choice: 'Code', failure: 'machine_forbidden', computer: 'other' },
  // The asking conversation has ended; Home no longer confirms its request.
  { choice: 'Code', failure: 'asking_ended', computer: 'other' },
  // One computer that knows its Home under a local name.
  { choice: 'Code', failure: null, profile: 'local' },
  { choice: 'Code', failure: 'offline' }, { choice: 'Code', failure: 'home_birth' },
  // An encrypted Account seals the reviewer's reserved launch; B opens it once and starts the reviewer.
  { choice: 'Code', failure: null, computer: 'other', account: 'encrypted' },
  // Two reviewers start under the one Ask; each place is a start of its own.
  { choice: 'OpenCode fixture', failure: null, reviewerCount: 2 },
  { choice: 'OpenCode fixture', failure: null, account: 'encrypted', reviewerCount: 2 },
  { choice: 'Code', failure: null, computer: 'other', account: 'encrypted', reviewerCount: 2 },
  // Off before anything was sent there, and gone after it had started the reviewer.
  { choice: 'Code', failure: 'computer_off', computer: 'other' }, { choice: 'Code', failure: 'start_answer_lost', computer: 'other' },
  { choice: 'Code', failure: 'start_answer_lost', computer: 'other', reviewerCount: 2 },
] satisfies { choice: string; failure: string | null; computer?: 'other' | 'colleague'; profile?: 'local'; account?: 'encrypted'; reviewerCount?: 2 }[])('replays an Agent approval into the installed $choice reviewer (failure: $failure, computer: $computer, profile: $profile, account: $account, reviewers: $reviewerCount)', async ({ choice, failure, computer, profile, account, reviewerCount }) => {
  const { DiscussionMessageV1Schema } = await import('@happier-dev/protocol/discussions');
  const { ApprovalRequestV2Schema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
  const { createDaemonExternalActionExecution, createRequesterAccountOperationContext, requiresPortableSessionSpawnServerIdentity } = await import('@/daemon/externalActions/execution');
  const { createHostActionOperationRuntime } = await import('@/daemon/actionOperations/createHostActionOperationRuntime');
  const cliExecutor = await import('@/session/actions/createCliActionExecutorFromCredentials');
  const { createDaemonShutdownCancellationDomains } = await import('@/daemon/startup/shutdownCancellationDomains');
  const { pluginReloadController } = await import('@/plugins/runtime/reload/singleton');
  const { registerSessionSpawnNewRpcHandlers } = await import('@/rpc/handlers/sessionLifecycle');
  const { createMachineSessionDirectTargetTransport } = await import('@/rpc/handlers/sessionServerStartLifecycleAdapter');
  const { createSpawnNewSessionLifecycleActionHandler } = await import('@/session/actions/lifecycle/createSpawnNewSessionLifecycleActionHandler');
  const { SESSION_RPC_METHODS } = await import('@happier-dev/protocol/rpc/methods');
  const { registerDaemonContributionRegistryProjectionHandler } = await import('@/rpc/handlers/daemonContributionRegistryProjection');
  const { createFilesystemEffectAdmission } = await import('@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission');
  const { registerSessionCreationDirectoryPreflightRpc, registerSessionCreationTargetPreparationRpc } = await import('@/session/creation/registerSessionCreationTargetPreparationRpc');
  const { createResolvedContributionRegistry } = await import('@/plugins/projection/registry/createResolvedContributionRegistry');
  const { resolveBuiltInContributions } = await import('@/plugins/projection/registry/resolveBuiltInContributions');
  const { SessionOwnerMetadataEnvelopeV1Schema } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1');
  const { RpcHandlerManager } = await import('@/api/rpc/RpcHandlerManager');
  const machineAdmission = await import('@/api/machine/machineRpcAuthorization');
  const { createAvailableSessionSpawnMachineSnapshot } = await import('@/testkit/backends/apiSessionSocketHarness');
  const { createSessionNotificationContextFixture } = await import('@/testkit/backends/sessionFixtures');
  const { DISCUSSION_SECOND_OPINION_PREVIEW_HTTP_PATH_V1 } = await import('@happier-dev/protocol/discussions/secondOpinion');
  const { artifactListResponse, artifactReadResponse } = await import('@/testkit/http/artifactHome');
  const { createKeepingArtifactHome } = await import('@/api/artifacts/accountArtifactStore.testkit');
  const { createCliApprovalsArtifactStore } = await import('@/session/actions/approvals/artifactStore');
  const { createDiscussionAgentPublisher, prepareApprovedDiscussionAgentPublication } = await import('@/discussions/discussionAgentPublisher');
  const { ProfileRecordV1Schema } = await import('@happier-dev/protocol/profiles/profileRecordV1');
  const { SESSION_PRESET_BODY_VERSION } = await import('@happier-dev/protocol/profiles/v2/schema');
  const { createSessionRoleContext } = await import('@/session/roles/sessionRoleContext');
  const { createRoleSourceReader } = await import('@/session/roles/roleSources');
  const { AsyncLocalStorage } = await import('node:async_hooks');
  const { mkdir, mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { prepareRequesterSessionBootstrap, lendRequesterSessionBootstrap } = await import('./requesterSessionCredentials');
  const { createDaemonApprovalExecutionAuthorizationPreparer } = await import('@/daemon/externalActions/approvalExecutionAuthorization');
  const { createInstalledAccountActionCustody, projectInstalledAccountEncryption } = await import('@/daemon/externalActions/installedAccountEncryption');
  const home = 'srv_fixture_home';
  const encrypted = account ? await createEnrolledE2eeFixtureAccount() : null;
  const accountMode = encrypted ? 'e2ee' as const : 'plain' as const;
  const machineDataKey = new Uint8Array(32).fill(54);
  const machineEncryption = encrypted ? { encryptionMode: 'e2ee', encryptionKey: machineDataKey, encryptionVariant: 'dataKey' } as const
    : { encryptionMode: 'plain' } as const;
  const machineCodec = createMachineContentCodec(machineEncryption);
  const machineKeyEnvelope = encrypted ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'machine',
    contentRoot: encrypted.cliEncryption.contentRoot, dataKey: machineDataKey, randomBytes: nacl.randomBytes })) : MACHINE_PLAIN_DATA_KEY_MARKER;
  const admittedGuest = computer === 'colleague' && failure !== 'install_needed';
  const guestSuffix = admittedGuest && failure ? `-${failure}` : '';
  const readAgentIsolation = (): HostAgentIsolationLaunchSnapshot => admittedGuest
    ? { enabled: true, memberProvisioning: 'linuxUsersV1', status: { kind: 'effective', platform: 'linux' }, workspaceRoots: [] }
    : { enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] };
  const isolationCapability = { requesterExecutionIsolation: { protocolVersions: [1] } };
  const composedDelivery = computer === 'other' && !failure;
  const noMachineGrant = failure === 'machine_forbidden';
  const distinctProfiles = admittedGuest || noMachineGrant || profile === 'local' || computer === 'other' && (!failure || failure === 'other_account');
  const serverId = distinctProfiles ? 'local-profile-a' : home;
  const receiverServerId = distinctProfiles && computer ? 'local-profile-b' : serverId;
  const url = channel.serverUrl;
  const remoteChoice = computer !== 'other' ? null : encrypted ? 'sealed'
    : choice === 'Claude Preset' ? 'preset' : choice === 'named model' ? 'model' : null;
  const modelCase = reviewerCount ? `${accountMode}-${computer ?? 'own'}-two` : null;
  const sourceMachine = modelCase ? `${modelCase}-home` : remoteChoice ? `${remoteChoice}-source-machine` : 'source-machine';
  const targetMachine = admittedGuest ? `shared-reviewer-machine${guestSuffix}` : noMachineGrant ? 'private-reviewer-machine'
    : modelCase && computer ? `${modelCase}-reviewer-machine` : remoteChoice ? `${remoteChoice}-reviewer-machine` : computer ? 'other-machine' : sourceMachine;
  const targetInstallation = computer ? 'other-installation' : 'source-installation';
  const sourceSession = modelCase ? `${modelCase}-source` : admittedGuest ? `cmv3guestopinion${guestSuffix}` : noMachineGrant ? 'cmv3forbiddenopinion' : remoteChoice ? `cmv3${remoteChoice}opinion` : failure === 'other_account' ? 'cmv3otheropinion' : profile ? 'cmv3localopinion' : 'cmv3sourceopinion';
  const sourceMessageId = modelCase ? `${modelCase}-answer` : admittedGuest ? `guest-answer${guestSuffix}` : noMachineGrant ? 'forbidden-answer' : remoteChoice ? `${remoteChoice}-answer` : failure === 'other_account' ? 'other-answer' : profile ? 'local-answer' : 'answer';
  const reviewerSession = modelCase ? `${modelCase}-reviewer` : admittedGuest ? `guest-reviewer-session${guestSuffix}` : remoteChoice ? `${remoteChoice}-reviewer-session` : profile ? 'local-reviewer-session' : 'reviewer-session';
  const slot = 'reviewed-slot';
  const reviewerSlots = reviewerCount === 2 ? [slot, 'other-reviewed-slot'] : [slot];
  const sessionBySlot = new Map(reviewerSlots.map((id, i) => [id, i === 0 ? reviewerSession : reviewerSession + '-two']));
  const accountId = encrypted ? encrypted.id : admittedGuest ? `guest-fixture-account${guestSuffix}` : noMachineGrant ? 'forbidden-fixture-account' : remoteChoice ? `${remoteChoice}-fixture-account` : failure === 'other_account' ? 'second-fixture-account' : profile ? 'local-fixture-account' : 'fixture-account';
  const otherAccountId = 'other-fixture-account';
  const tokenBody = Buffer.from(JSON.stringify({ sub: accountId, ...(composedDelivery
    ? { tokenEpoch: 1, provenance: { v: 1, kind: 'account', authority: 'present_user' } } : {}) })).toString('base64url');
  const credentials = { token: `fixture.${tokenBody}.signature`, encryption: encrypted?.cliEncryption ?? null };
  const installedAccountId = noMachineGrant ? otherAccountId : computer === 'colleague' ? 'owner' : accountId;
  const installedCredentials = composedDelivery ? credentials : { ...credentials, token: `fixture.${Buffer.from(JSON.stringify({ sub: installedAccountId })).toString('base64url')}.signature` };
  const sourceKeys = installationKeyPairFixture(new Uint8Array(32).fill(52));
  const keys = installationKeyPairFixture(new Uint8Array(32).fill(computer ? 53 : 52));
  const installation = { version: 1 as const, installationId: targetInstallation, createdAt: 1,
    publicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(keys.secretKey).toString('base64url') };
  const sourceInstallation = { version: 1 as const, installationId: 'source-installation', createdAt: 1,
    publicKey: Buffer.from(sourceKeys.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(sourceKeys.secretKey).toString('base64url') };
  const receiving = new AsyncLocalStorage<boolean>();
  if (distinctProfiles) {
    vi.spyOn(persistence, 'readSettingsWithServerProfileObservations').mockImplementation(async () => {
      const id = receiving.getStore() ? receiverServerId : serverId;
      return { schemaVersion: 6, onboardingCompleted: true, activeServerId: id,
        servers: { [id]: { id, name: id, serverUrl: url, webappUrl: url, createdAt: 1, updatedAt: 1 } } };
    });
    vi.spyOn(persistence, 'readSignedInHomeIdentityId').mockImplementation(id =>
      id === (receiving.getStore() ? receiverServerId : serverId) ? home : null);
  }
  vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockImplementation(() => receiving.getStore() ? installation : sourceInstallation);
  vi.spyOn(persistence, 'readStoredCredentials').mockImplementation(async () => receiving.getStore() ? installedCredentials : credentials);
  const { readMachineSecretGrantTestSeedForIdentity } = await import('@/deployments/secrets/machineSecretGrant.testkit');
  vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
  const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-opinion-replay-'));
  const presetRecord = ProfileRecordV1Schema.parse({ v: 1, id: 'review-preset', enabled: true, promptStack: [], secretBindings: {},
    definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: 'review-preset', name: 'Review',
      createdAt: 1, updatedAt: 1, preferredAgentTargetKey: 'agent:happier.agent.claude/claude' } } });
  const backendTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
  const metadata = { machineId: sourceMachine, path: '/source', flavor: 'codex' };
  const sourceEncryption = encrypted
    ? { mode: 'e2ee' as const, ctx: { encryptionKey: nacl.randomBytes(32), encryptionVariant: 'dataKey' as const } }
    : { mode: 'plain' as const, ctx: null };
  const sourceDataKey = encrypted && sourceEncryption.ctx
    ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'session',
      contentRoot: encrypted.cliEncryption.contentRoot, dataKey: sourceEncryption.ctx.encryptionKey, randomBytes: nacl.randomBytes }))
    : null;
  const sourceMetadata = sourceEncryption.ctx ? encryptSessionPayload({ ctx: sourceEncryption.ctx, payload: metadata }) : JSON.stringify(metadata);
  const storeSourceMessage = (payload: unknown) => sourceEncryption.ctx
    ? { t: 'encrypted' as const, c: encryptSessionMessagePayload({ ctx: sourceEncryption.ctx, payload }) }
    : { t: 'plain' as const, v: payload };
  const sourceAnswer = storeSourceMessage({ role: 'agent', content: { type: 'text', text: 'Actual source answer' } });
  const roles = createSessionRoleContext({ readMetadata: () => metadata,
    readOrganization: async () => ({ manager: null, origin: null }),
    readRoleSources: createRoleSourceReader({ accountId, readRawAccountSettings: async () => ({}) }),
    readAccountRoleOverrides: () => ({ status: 'ready', overrides: {} }) });
  const reviewerTarget = choice === 'OpenCode fixture'
    ? { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } } as const
    : choice === 'Claude Preset'
    ? { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const
    : backendTarget;
  const launch = { executionTarget: { serverId: home, machineId: targetMachine }, directory: choice === 'OpenCode fixture' ? { kind: 'managed' } : { kind: 'path', path: happyHomeDir },
    agentTarget: reviewerTarget,
    ...(choice === 'Claude Preset' ? { profileId: 'review-preset' } : {}) } as const;
  const selection = choice === 'OpenCode fixture' ? { kind: 'model', launch: { ...launch, modelSelection: { v: 2, updatedAt: 1,
    ref: { source: 'native', agentTargetKey: 'agent:happier.agent.opencode/opencode', modelId: 'guestbed/fixture' } } } } as const
    : choice === 'named model' ? { kind: 'model', launch: { ...launch, modelSelection: { v: 2, updatedAt: 1,
    ref: { source: 'native', agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'fixture-codex' } } } } as const
    : { kind: 'agent', choice: { kind: 'preset',
    presetId: choice === 'Code' ? 'builtin:code' : 'review-preset', presetName: choice },
      placement: { executionTarget: launch.executionTarget, directory: launch.directory } } as const;
  const source = { kind: 'session', message: { kind: 'session', session: { serverId: home, sessionId: sourceSession }, messageId: sourceMessageId } } as const;
  const reviewers = reviewerSlots.map(participantSlotId => ({ selection, participantSlotId }));
  const acceptedAudience = { audienceAccountIds: [accountId], missingSourceAccountIds: [], canGrantSource: true, disclosure: { ok: true } };
  const preview = { source, sourceAudienceAccountIds: [accountId], sourceContentReady: true,
    discussionAudienceAccountIds: [accountId], missingDiscussionSourceAccountIds: [], discussionDisclosure: { ok: true }, canGrantSource: true,
    publisher: { sessionId: sourceSession, answerPolicy: 'when_addressed', audienceAccountIds: [accountId], disclosure: { ok: true } },
    reviewers: reviewers.map(reviewer => ({ ...reviewer, sourceAccess: 'read', runtimeAccountId: accountId, ...acceptedAudience })) };
  const input = DiscussionSecondOpinionStartInputV1Schema.parse({ intent: 'ask', source, title: 'Review', question: 'Check this',
    publisherSessionId: sourceSession, reviewers, confirmedPreview: preview,
    retry: { creationLocalId: 'opinion-create', quoteLocalId: 'opinion-quote', questionLocalId: 'opinion-question' } });
  const envelopeBinding = { serverIdentityId: home, accountId, authentication: { kind: 'account', tokenEpoch: 1 },
    actionId: 'discussion.second_opinion.start', requestId: 'reviewed-opinion', target: { kind: 'machine', machineId: sourceMachine } } as const;
  const envelope = ExternalActionRequestEnvelopeSchema.parse(encrypted ? sealExternalActionRequestV2({ binding: envelopeBinding,
    material: projectInstalledAccountEncryption(credentials)!.material, writePolicy: 'invocation', input,
    projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, randomBytes: nacl.randomBytes })
    : { v: 1, requestId: envelopeBinding.requestId, target: envelopeBinding.target, input });
  const caller = { kind: 'session', sessionId: sourceSession, starterDepth: 0, turnDepth: 0 } as const;
  const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'opinion-root', binding: {
    accountId, custodianAccountId: accountId, authentication: { kind: 'account', tokenEpoch: 1 },
    serverIdentityId: home, machineId: sourceMachine, installationId: 'source-installation', accountEncryptionMode: accountMode,
    // Home signs the person's role on the asking computer into the root.
    admittedMachineRole: 'manage',
    actionId: 'discussion.second_opinion.start', requestId: envelope.requestId, target: envelope.target,
    sessionActionSource: { machineId: sourceMachine, installationId: 'source-installation' },
    sessionActionOrigin: { v: 1, caller, sourceTurnId: 'original-turn', callerPermissionMode: 'default', requestId: envelope.requestId },
    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
  } });
  const diagnostic = vi.spyOn(logger, 'infoFile');
  const warnings = vi.spyOn(logger, 'warnLocalFile');
  let observerDisconnected = false;
  if (failure === 'requester_home_disconnect') {
    vi.stubEnv('HAPPIER_WEB_LATENCY_TRACE', '1');
    const debugLocalFile = logger.debugLocalFile.bind(logger);
    vi.spyOn(logger, 'debugLocalFile').mockImplementation((message, ...args) => {
      const stage = args[0];
      if (!observerDisconnected && receiving.getStore() && message === '[external-action-stage]'
        && stage && typeof stage === 'object' && Reflect.get(stage, 'stage') === 'cli.credentials.begin') {
        // The currentness observer loses Home after the registrar's check. Keep the delivery socket connected.
        const observer = channel.clients.find(client => client.connected && client.hasListeners('update'));
        if (observer) {
          observerDisconnected = true;
          observer.disconnect();
        }
      }
      debugLocalFile(message, ...args);
    });
  }
  let obstructedCustody = false;
  let admitted: Awaited<ReturnType<typeof requesterAccountOwner.admitRequesterAccountActionContext>>;
  let reviewerBootstrap: import('./requesterSessionCredentials').AdmittedRequesterSessionBootstrap | undefined;
  let releaseSource: (() => Promise<void>) | undefined;
  let closeHome: (() => Promise<void>) | undefined;
  let closeReviewerDaemon: (() => Promise<void>) | undefined;
  try {
    const homeRoutes = distinctProfiles || encrypted ? await (async () => {
      const app = createAuthenticatedTestApp();
      closeHome = () => app.close();
      registerDiscussionRoutes(app);
      registerSessionMessageRoutes(app);
      registerAccountEncryptionRoutes(app);
      await db.account.createMany({ data: [...(encrypted ? [] : [{ id: accountId, encryptionMode: 'plain' }]), ...(failure === 'other_account' ? [{ id: otherAccountId, encryptionMode: 'plain' }] : [])] });
      await db.session.create({ data: { id: sourceSession, accountId, tag: sourceSession, encryptionMode: accountMode,
        active: true, seq: composedDelivery ? 2 : 1,
        metadata: encrypted ? sourceMetadata : JSON.stringify({ t: 'plain', v: metadata }) } });
      if (noMachineGrant || admittedGuest) await db.account.upsert({ where: { id: installedAccountId },
        create: { id: installedAccountId, encryptionMode: 'plain' }, update: {} });
      if (composedDelivery || noMachineGrant || admittedGuest) {
        const machineData = { active: true, lastActiveAt: new Date(),
          metadata: machineCodec.encodeStored({ host: 'Test Machine', platform: process.platform, happyCliVersion: 'test',
            homeDir: happyHomeDir, happyHomeDir }),
          dataEncryptionKey: Buffer.from(decodeBase64(machineKeyEnvelope)),
          operationProtocolCapabilities: {
            sessionInputAdmission: { protocolVersions: [1, 2] }, sessionMessageReply: { protocolVersions: [1] },
            ...(admittedGuest ? isolationCapability : {}),
          },
          operationProtocolCapabilitiesRevision: 1 };
        await db.machine.create({ data: { ...machineData, id: targetMachine, accountId: installedAccountId, installationId: targetInstallation } });
        if (admittedGuest) await db.machineGrant.create({ data: {
          principalKind: 'account', machineId: targetMachine, accountId,
          accessLevel: 'view', createdByAccountId: installedAccountId,
        } });
        if (composedDelivery) {
          await db.machine.create({ data: { ...machineData, id: sourceMachine, accountId, installationId: sourceInstallation.installationId } });
          await db.accessKey.create({ data: { accountId, machineId: sourceMachine, sessionId: sourceSession, data: sourceDataKey ?? 'plain-fixture' } });
          const original = buildTrustedHostSessionInputAdmissionV1('cli');
          const receipt = SessionInputAdmissionReceiptV1Schema.parse({ v: 1, issuer: 'authenticatedAccount',
            actorAccountId: accountId, sessionRelationship: 'owner', verifiedPresentUser: true });
          await db.sessionMessage.create({ data: { sessionId: sourceSession, seq: 1, localId: 'original-input',
            messageRole: 'user', acceptedTurnId: 'original-turn', inputAdmissionReceipt: receipt,
            content: storeSourceMessage({ role: 'user', content: { type: 'text', text: 'Read this before asking for review' },
              meta: withSessionInputAuthorityV1({ [SESSION_MESSAGE_PROVENANCE_META_KEY]: original.provenance },
                settleSessionInputRequestV1({ request: original.request, inputAdmissionReceipt: receipt, currentSessionPermissionCeiling: 'default' })) }) } });
          await db.sessionTurn.create({ data: { sessionId: sourceSession, turnId: 'original-turn', status: 'completed',
            startedAt: 1n, updatedAt: 2n, transcriptAnchorsJson: JSON.stringify({ userMessageSeqs: [1] }) } });
        }
      }
      await db.sessionMessage.create({ data: { id: sourceMessageId, sessionId: sourceSession, seq: composedDelivery ? 2 : 1, messageRole: 'agent',
        content: sourceAnswer } });
      return app;
    })() : null;
    const currentness = { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 };
    const target = { actorAccountId: accountId, custodianAccountId: installedAccountId, machineId: targetMachine,
      installationId: installation.installationId, role: computer === 'colleague' ? 'use' : 'manage', encryptionMode: accountMode } as const;
    const machineSnapshot = createAvailableSessionSpawnMachineSnapshot(targetMachine);
    const machine = { ...machineSnapshot, kind: 'persistent', active: true, activeAt: Date.now(), installationId: installation.installationId,
      operationProtocolCapabilities: { ...machineSnapshot.operationProtocolCapabilities, ...(admittedGuest ? isolationCapability : {}) },
      storageMode: accountMode, dataEncryptionKey: machineKeyEnvelope,
      ...(composedDelivery || encrypted ? { metadata: machineCodec.encodeStored({ host: 'Test Machine', platform: process.platform, happyCliVersion: 'test',
        homeDir: happyHomeDir, happyHomeDir }), metadataVersion: 1, daemonState: machineCodec.encodeStored({ status: 'running' }), daemonStateVersion: 1 } : {}),
      access: { custodian: { accountId: target.custodianAccountId, displayName: 'Installed owner' }, role: target.role,
        resourceMode: accountMode, accessState: 'ready' }, ...machineRowKeysFixture(keys, installation.installationId) };
    const launchRequests: unknown[] = [];
    const receiverResults: unknown[] = [];
    const homeAdmissionRefusals: unknown[] = [];
    let preflightResult: unknown;
    let spawnResult: unknown;
    let foreignStatus: number | undefined;
    const projections: unknown[] = [];
    const localMethods: string[] = [];
    let inLocalPreparation = false;
    let localPreflightResult: unknown;
    let unprovenStart: { carried: boolean; result: unknown } | undefined;
    let installedTransport: MachineActionDirectTargetTransport | undefined;
    const createCliExecutor = cliExecutor.createCliActionExecutorFromCredentials;
    vi.spyOn(cliExecutor, 'createCliActionExecutorFromCredentials').mockImplementation(deps => {
      installedTransport = deps.machineActionDirectTargetTransport;
      return createCliExecutor(deps);
    });
    const localTransport = { machineId: targetMachine, invoke: (method: string, ...args: [unknown, Parameters<InstanceType<typeof RpcHandlerManager>['invokeLocal']>[2]?]): Promise<unknown> => {
      localMethods.push(method);
      const directory = method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT;
      if (directory && choice === 'Claude Preset' && computer === 'other' && !unprovenStart) {
        // The same call with a reviewed child that only looks like the host's own.
        const [request, options] = args;
        const child = options?.rpcContext?.reviewedChildActionContext;
        unprovenStart = { carried: child !== undefined, result: undefined };
        return installedTransport!.invoke(method, request, { ...options, rpcContext: { ...options?.rpcContext,
          reviewedChildActionContext: { ...Object.fromEntries(Object.entries(child ?? {})) } } })
          .then(result => { unprovenStart!.result = result; return localTransport.invoke(method, ...args); });
      }
      if (directory) inLocalPreparation = true;
      return receiver.invokeLocal(method, ...args).then(result => {
        if (directory) localPreflightResult = result;
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
          const projection = result && typeof result === 'object' ? Reflect.get(result, 'projection') : undefined;
          projections.push({ agents: Object.keys(projection?.agentsById ?? {}) });
        }
        return result;
      }).finally(() => { if (directory) inLocalPreparation = false; });
    } };
    let reviewerDaemon: Awaited<ReturnType<typeof startReviewerDaemon>> | null = null;
    const openReviewerOnHome = async () => {
      const running = await db.session.update({ where: { id: reviewerSession }, data: { active: true,
        ...(!encrypted ? { metadata: JSON.stringify({ machineId: targetMachine, path: happyHomeDir }) } : {}) } });
      expect(running).toMatchObject({ active: true, originDiscussionId: discussionId });
      if (bornSession) bornSession = { ...bornSession, active: true, workDepth: 1 };
      await db.accessKey.upsert({ where: { accountId_machineId_sessionId: { accountId, machineId: targetMachine, sessionId: reviewerSession } },
        create: { accountId, machineId: targetMachine, sessionId: reviewerSession, data: 'plain-fixture' }, update: {} });
    };
    const spawnLifecycleHandler = createSpawnNewSessionLifecycleActionHandler({ serverId: receiverServerId,
      // The launched process is the boundary: it reports that its Agent opened.
      stopSession: async () => true,
      awaitAgentSessionOpen: async ({ sessionId }) => ({ status: 'opened', request: { kind: 'create', sessionId, cwd: happyHomeDir } }),
      spawnSession: async options => {
        launchRequests.push(options);
        reviewerBootstrap = options.requesterSessionBootstrap;
        if (reviewerDaemon) spawnResult = await reviewerDaemon.runtime.spawnSession(options);
        if (failure === 'requester_cleanup') {
          if (!reviewerBootstrap || !options.sessionCreationTag || !options.verifyRequesterMachineAdmissionCurrent) {
            throw new Error('Missing requester birth custody');
          }
          reviewerBootstrap.bindRuntimeMachineAdmissionCurrentness(options.verifyRequesterMachineAdmissionCurrent);
          const custody = await reviewerBootstrap.bindSession(reviewerSession, options.sessionCreationTag, undefined, {
            sessionCreatedByCaller: true, machineAccessBindingCommittedFor: targetMachine,
          });
          if (!custody) throw new Error('Requester custody was not bound');
          // The process refuses to launch after committing custody. Make the filesystem refuse unlinking that file.
          await rm(custody.path);
          await mkdir(custody.path);
          obstructedCustody = true;
          const { projectDaemonSpawnUnavailable } = await import('@/session/shared/spawnSessionContract');
          return projectDaemonSpawnUnavailable('requester_session_custody_unavailable', 'Requester Session custody unavailable');
        }
        if (admittedGuest || composedDelivery) await openReviewerOnHome();
        return { type: 'success', sessionId: String(bornSession?.id ?? reviewerSession),
          sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } };
    } });
    const launchTransport = createMachineSessionDirectTargetTransport({ machineId: targetMachine, spawnLifecycleHandler,
      readMachineMetadataSnapshot: () => ({ status: 'ready', metadata: {} }) });
    const receiver: InstanceType<typeof RpcHandlerManager> = new RpcHandlerManager({ scopePrefix: targetMachine, localMachineId: targetMachine, ...machineEncryption,
      authorizeRequest: request => machineAdmission.authorizeMachineRpcRequest(request, {
        machineId: targetMachine, resolveCustodianAccountId: async () => target.custodianAccountId,
        resolveInstallationId: () => installation.installationId,
        resolveHomeServerIdentityId: async () => home, readAgentIsolation,
        verifyMachineAdmission: request => machineAdmission.verifyMachineRpcAdmissionCurrent({ ...request,
          privateKey: keys.secretKey, daemonToken: installedCredentials.token, serverHttpBaseUrl: url }) }),
      prepareRequesterAccountContext: request => requesterAccountOwner.prepareInstalledRequesterAccountActionContext({
        ...request, purpose: request.purpose ?? { kind: 'external_action' }, machineId: targetMachine, serverId: receiverServerId,
        serverHttpBaseUrl: url, resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: targetMachine, serverIdentityId: home }),
        ownCredentials: installedCredentials,
        createExecutor: requester => createExternal(requester.credentials, undefined, undefined, undefined, undefined, undefined, requester),
      }) });
    const operations = createHostActionOperationRuntime({ serverId: receiverServerId, machineId: targetMachine,
      resolveAccountId: async () => installedAccountId });
    // The daemon's own executor runs an admitted request of the installed Account, so its transport carries the folder check.
    const createExternal = createDaemonExternalActionExecution({
      params: { machineId: targetMachine, serverId: receiverServerId, serverBaseUrl: url, credentials: installedCredentials,
        getApiMachineForSessions: () => new Proxy({ getMachineEncryptionMode: () => accountMode, invokeLocalMachineAction: localTransport.invoke, ...operations },
          { get: (own, key) => key === 'then' ? undefined : key in own ? Reflect.get(own, key)
            // Its other owners are built with the executor and stay unused here.
            : String(key).startsWith('create') ? () => unmounted(`apiMachine.${String(key)}`) : unmounted(`apiMachine.${String(key)}`) }) as never,
        resolveSessionSpawnDirectTargetTransport: () => launchTransport,
        resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated', features: FeaturesResponseSchema.parse(features) }),
        resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: targetMachine, serverIdentityId: home }) },
      readHostedSessionMetadata: sessionId => sessionId === sourceSession ? metadata : undefined,
      requiresPortableSessionSpawnServerIdentity,
      requesterAccountOperationContext: createRequesterAccountOperationContext({ machineId: targetMachine,
        custodianAccountId: installedAccountId, installationIdentity: installation }),
      acquireDaemonPluginRuntimeRegistryLease: unmounted('pluginRuntimeLease'),
      shutdownCancellationDomains: createDaemonShutdownCancellationDomains(),
      isSessionCallerCurrent: async () => true,
      externalActionApprovalExecutionOriginCurrentness: async () => true,
      externalActionIngressOwner: undefined,
      externalActionContributedApprovalReplay: null,
      observeContributedPluginExecution: unmounted('pluginExecution'),
      relayDiscussionAgentPublication: unmounted('discussion'),
      externalActionInstallationIdentity: installation,
      ownerRemainder: unmounted('processRemainder'),
      isRuntimePublicationQuiescing: () => false,
      pluginRuntimeController: pluginReloadController,
      connectedAccountRequestAuthRegistry: unmounted('connectedAccounts'),
      requireConnectedAccountRequestAuthHttpPort: unmounted('connectedAccountHttp'),
      localServicesActionFeatureGate: unmounted('localServicesGate'),
      localServicesRuntimeActionRoutes: unmounted('localServicesRoutes'),
      localServicesRuntime: unmounted('localServices'),
      externalActionContributedInvoker: null,
      externalActionContributedDefinitionLister: null,
      externalActionTranscriptFollowLeaseRegistry: null,
    });
    registerSessionSpawnNewRpcHandlers({ rpcHandlerManager: receiver, sessionSpawnDirectTargetTransport: launchTransport,
      sessionCreationInstallation: installation,
      requesterBootstrapBoundary: { installedCredentials, serverId: receiverServerId, serverHttpBaseUrl: url, happyHomeDir,
        getObservedServerIdentityId: () => home, readInstallation: async () => ({ machineId: targetMachine, identity: installation }),
        ...(admittedGuest ? { readMachineMetadataSnapshot: launchTransport.readMachineMetadataSnapshot } : {}),
        spawnLifecycleHandler },
      machineActionDirectTargetTransport: localTransport });
    registerDaemonContributionRegistryProjectionHandler(receiver, {
      resolveRegistry: async () => createResolvedContributionRegistry(resolveBuiltInContributions({
        pluginIds: ['happier.agent.codex', 'happier.agent.claude', 'happier.agent.opencode'],
      })),
      resolveGeneration: async () => 1,
      resolvePluginProjectionExecutionOriginContext: () => ({ machineId: targetMachine, serverIdentityId: home }),
    });
    receiver.registerHandler(RPC_METHODS.CAPABILITIES_DETECT, (request: { requests: { id: string }[] }) => ({
      protocolVersion: 1, results: Object.fromEntries(request.requests.map(({ id }) => [id, { ok: true, checkedAt: 1, data: {
        installed: failure !== 'install_needed', version: null, latestVersion: null, update: { supported: false, command: null },
        signIn: { status: 'signedIn', loginSupport: 'unsupported' }, platform: { supported: true },
        install: { available: failure === 'install_needed', mode: failure === 'install_needed' ? 'managed' : 'none', sizeBytes: null, guideUrl: null }, dependencies: [],
      } }])),
    }));
    // The test replaces the native process boundary. It records which member's
    // process is opened and runs the same preflight handler registered there.
    const nativeFolders = new RpcHandlerManager({ scopePrefix: 'reviewer-member-filesystem', encryptionMode: 'plain' });
    registerSessionCreationDirectoryPreflightRpc({ rpcHandlerManager: nativeFolders });
    const isolatedLocalFolders: unknown[] = [];
    registerSessionCreationTargetPreparationRpc({ rpcHandlerManager: receiver,
      directoryPreflightAdmission: createFilesystemEffectAdmission({
        readAgentIsolation,
        // B can service its admitted local child even if a separate Home lookup cannot answer.
        resolveHomeServerIdentityId: async () => computer === 'other' && !failure && inLocalPreparation ? null : home,
        resolveHostIdentity: async () => ({ machineId: targetMachine, installationId: installation.installationId, custodianAccountId: installedAccountId }),
        resolveSessionRequester: async () => null,
        executeNativeRpc: async ({ method, input, context, identity }) => {
          if (!admittedGuest) throw new Error('This computer does not separate its Agents');
          if (inLocalPreparation) isolatedLocalFolders.push(identity);
          return nativeFolders.invokeLocal(method, input, { signal: context.signal });
        },
      }) });
    const preflight = RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT;
    const paths: string[] = [];
    const creationIds: unknown[] = [];
    const methods: string[] = [];
    let bornSession: Record<string, unknown> | undefined;
    const bornSessions = new Map<string, Record<string, unknown>>();
    let birthError: string | undefined;
    const accessKeys = new Map<string, { data: unknown }>();
    let discussion: Record<string, unknown> | null = null;
    let discussionId = 'created-opinion';
    let quoteId = 'quote';
    const reservedBySlot = new Map<string, Record<string, unknown>>();
    const messages: ReturnType<typeof DiscussionMessageV1Schema.parse>[] = [];
    let publisherParticipant: Record<string, unknown> | null = null;
    const agentAuthor = { authorAccountId: accountId, accountActor: { v: 1, accountId, profile: null },
      producerV1: { v: 1, kind: 'agent', sessionId: sourceSession } } as const;
    const features = { features: { sessions: { enabled: true, conversations: { enabled: true } },
      sharing: { enabled: true, session: { enabled: true } } },
      capabilities: { serverIdentity: { serverIdentityId: home }, encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain' } } };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(features), { status: 200 })));
    let interrupted = failure === 'computer_off' || failure === 'start_answer_lost';
    const artifacts = new Map<string, { id: string } & Record<string, unknown>>();
    const accountRecords = createKeepingArtifactHome(accountId, {});
    const respond = async (method: string, rawUrl: string, body: unknown) => {
      const path = new URL(rawUrl).pathname;
      if (typeof body === 'string') body = JSON.parse(body);
      paths.push(`${method} ${path}`);
      const answer = (data: unknown) => ({ status: 200, data });
      if (path.includes('/messages/by-local-id/approval-result')) return { status: 404, data: {} };
      if (path.startsWith('/v1/artifacts')) {
        if (path === '/v1/artifacts' && method === 'GET') return answer(artifactListResponse(rawUrl, [...artifacts.values()]));
        const data = (typeof body === 'string' ? JSON.parse(body) : body) as Record<string, unknown>;
        if (path === '/v1/artifacts/read' && method === 'POST') return artifactReadResponse(data, id => artifacts.get(id) ?? null);
        if (path === '/v1/artifacts' && method === 'POST' && typeof data.id === 'string') {
          const { idScope: _scope, expectedOwnerContentPublicKeyFingerprint: _expected, ...stored } = data;
          const row = { ...stored, id: data.id, ownerAccountId: accountId, access: 'owner', encryptionMode: accountMode,
            publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
          artifacts.set(row.id, row);
          return answer(row);
        }
        const id = decodeURIComponent(path.split('/').at(-1)!);
        const row = artifacts.get(id);
        if (!row) return { status: 404, data: { error: 'not_found' } };
        if (method === 'GET') return answer(row);
        Object.assign(row, { header: data.header, body: data.body, headerVersion: Number(row.headerVersion) + 1,
          bodyVersion: Number(row.bodyVersion) + 1, seq: Number(row.seq) + 1, updatedAt: Number(row.updatedAt) + 1 });
        return answer({ success: true, headerVersion: row.headerVersion, bodyVersion: row.bodyVersion });
      }
      if (path === '/v1/account/entity-rows/profiles/records/read') return answer({
        row: { status: 'present', revision: 1, content: { t: 'plain', v: presetRecord } }, transferControl: { status: 'absent' },
      });
      if (path === '/v1/account/entity-rows/acp') return answer({ status: 'absent' });
      if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) return answer({ status: 'listed', rows: encrypted ? [] : [{
        key: 'role-overrides', revision: 1, content: { t: 'plain', v: emptyPromptLibraryRecordV1('role-overrides') },
      }] });
      if (path === '/v1/kv' && method === 'POST' || path.startsWith('/v1/kv/')) {
        return accountRecords.handleKv(method, path, body);
      }
      if (path === '/v1/kv') return answer({ values: [] });
      if (path === '/v1/home/governance/get') return answer({ homeDefaults: null });
      if (path === '/v1/account/entity-rows/connected-accounts/purposes') return answer(encrypted ? { status: 'absent' } : { status: 'present', revision: 1,
        content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } });
      if (path === '/v2/sessions/query') return answer({ sessions: [], hasNext: false });
      if (path === '/v2/sessions/lookup-by-tags') return answer({ sessions: reviewerCount
        ? [...bornSessions.values()].filter(session => body && typeof body === 'object'
          && Reflect.get(body, 'tags')?.includes(session.tag))
        : bornSession ? [bornSession] : [] });
      if (path === '/v1/sessions' && method === 'POST' && body && typeof body === 'object') {
        if (failure === 'home_birth') return { status: 401, data: { error: 'invalid_token' } };
        const ownerMetadata = SessionOwnerMetadataEnvelopeV1Schema.parse(Reflect.get(body, 'ownerMetadata'));
        const shared = Reflect.get(body, 'sharedMetadata');
        const { participantSlotId: slot } = Reflect.get(body, 'discussionParticipant');
        const reviewerSession = sessionBySlot.get(slot)!;
        bornSession = { ...createSessionNotificationContextFixture(reviewerSession), metadataLayoutVersion: 1,
          tag: Reflect.get(body, 'tag'), metadata: shared.ciphertext, ownerMetadata, encryptionMode: accountMode, dataEncryptionKey: encrypted ? Reflect.get(body, 'dataEncryptionKey') : null };
        expect(Reflect.get(body, 'discussionParticipant')).toMatchObject({ discussionId, participantSlotId: slot });
        // The Home admits only the launch its slot stored.
        const launch = DiscussionStoredParticipantLaunchV1Schema.safeParse(Reflect.get(body, 'discussionParticipantLaunch'));
        if (!launch.success || !modelParticipantLaunchesEqual(reservedBySlot.get(slot)?.launch, launch.data)) {
          return { status: 401, data: { error: 'invalid_token' } };
        }
        const reserved = reservedBySlot.get(slot);
        expect(reserved).toBeDefined();
        if (homeRoutes) {
          await inTx(async tx => {
            await tx.session.create({ data: { id: reviewerSession, accountId, tag: reviewerSession,
              encryptionMode: accountMode, metadata: encrypted ? shared.ciphertext : JSON.stringify({ t: 'plain', v: {} }),
              ...(encrypted ? { metadataLayoutVersion: 1, ownerMetadata: JSON.stringify(ownerMetadata) } : {}),
              originKind: 'discussion', originDiscussionId: discussionId, originDiscussionParticipantSlotId: slot } });
            const bound = await bindDiscussionParticipantSessionInTx(tx, { accountId, sessionId: reviewerSession,
              discussionParticipant: { discussionId, participantSlotId: slot },
              launch: launch.data,
              authentication: createPresentUserSessionAccessAuthentication() });
            expect(bound).toMatchObject({ ok: true });
          }).catch((error: unknown) => {
            birthError = error instanceof Error ? error.message : String(error);
            throw error;
          });
        }
        bornSessions.set(reviewerSession, bornSession);
        if (reserved) reserved.sessionId = reviewerSession;
        return answer({ created: true, session: bornSession });
      }
      if (reviewerSlots.some(slot => path === `/v1/access-keys/${sessionBySlot.get(slot)}/${targetMachine}`)) {
        if (method === 'GET') return answer({ accessKey: accessKeys.get(path) ?? null });
        const accessKey = { data: Reflect.get(body as object, 'data') };
        accessKeys.set(path, accessKey);
        return answer({ success: true, accessKey });
      }
      if (path === '/v1/plugins/availability/intents/list') return answer({ availabilityCursor: 0, pluginIds: [], intentReads: [], failedPluginIds: [] });
      if (path === '/v1/features') return answer(features);
      if (path === '/v1/automations/actions/index') return answer({ v: 1, rows: [] });
      if (path === '/v1/account/profile') return answer({ id: accountId });
      if (path === '/v2/account/settings') return answer(encrypted ? { content: null, version: 0 } : { content: { t: 'plain', v: {} }, version: 1 });
      if (path === '/v1/account/encryption') return answer({ mode: accountMode, updatedAt: 1 });
      if (path.endsWith('/execution-authorization/verify')) return failure === 'asking_ended'
        ? { status: 401, data: { error: 'invalid_token' } } : answer({ ok: true });
      if (path === '/v1/account/encryption/currentness') {
        if (!encrypted) return answer(currentness);
        const response = await homeRoutes!.inject({ method: 'GET', url: path + new URL(rawUrl).search, headers: { 'x-test-user-id': accountId } });
        return { status: response.statusCode, data: response.json() };
      }
      if (path === `/v1/machines/${targetMachine}`) return answer({ machine });
      if (path === `/v1/machines/${targetMachine}/admission/verify`) return answer({ v: 1, ok: true });
      if (path === ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1) return answer({ token: credentials.token });
      if (path.startsWith('/v2/sessions/') && bornSessions.has(path.slice(13))) return answer({ session: bornSessions.get(path.slice(13)) });
      if (composedDelivery && homeRoutes && path.startsWith('/v2/sessions/')
        && (path.includes('/messages/by-local-id/') || path.endsWith('/messages/reply-capability'))) {
        const response = await homeRoutes.inject({ method: 'GET', url: path + new URL(rawUrl).search,
          headers: { 'x-test-user-id': accountId } });
        return { status: response.statusCode, data: response.json() };
      }
      if (path === `/v2/sessions/${sourceSession}`) return answer({ session: { ...createSessionNotificationContextFixture(sourceSession),
        active: true, workDepth: 0, encryptionMode: accountMode, metadata: sourceMetadata, dataEncryptionKey: sourceDataKey } });
      if (path === `/v1/sessions/${sourceSession}/messages`) return answer({ messages: [{
        id: sourceMessageId, localId: sourceMessageId, seq: composedDelivery ? 2 : 1, messageRole: 'agent', createdAt: 1,
        content: sourceAnswer,
      }], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null });
      if (path === DISCUSSION_SECOND_OPINION_PREVIEW_HTTP_PATH_V1) return answer({ ok: true, value: input.confirmedPreview });
      if (homeRoutes && (path === '/v1/discussions' || path.startsWith('/v1/discussions/'))) {
        const foreignRead = failure === 'other_account' && receiving.getStore() && method === 'GET'
          && path === `/v1/discussions/${discussionId}` && methods.includes(`${targetMachine}:${RPC_METHODS.SESSION_SPAWN_NEW}`);
        const response = await homeRoutes.inject({ method: method as 'GET' | 'POST', url: path + new URL(rawUrl).search,
          headers: { 'x-test-user-id': foreignRead ? otherAccountId : accountId },
          ...(body === undefined ? {} : { payload: body as object }) });
        const data = response.json();
        if (foreignRead) foreignStatus = response.statusCode;
        if (data.modelParticipant) reservedBySlot.set(data.modelParticipant.participant.participantSlotId, data.modelParticipant);
        if (method === 'POST' && path === `/v1/discussions/${discussionId}/messages` && response.statusCode === 200) {
          messages.push(DiscussionMessageV1Schema.parse(data.message));
        }
        return { status: response.statusCode, data };
      }
      if (path === '/v1/discussions' && method === 'POST' && body && typeof body === 'object') {
        const first = Reflect.get(body, 'firstMessage');
        const latest = { id: 'quote', seq: 1, createdAt: 1, localId: first.localId,
          ...agentAuthor };
        const message = DiscussionMessageV1Schema.parse({
          ...latest, discussionId: 'created-opinion', content: first.content, mentionedAccountIds: [],
        });
        messages.push(message);
        creationIds.push(Reflect.get(body, 'creationLocalId'));
        discussion = { id: 'created-opinion', ownerAccountId: accountId, encryptionMode: 'plain', anchor: Reflect.get(body, 'anchor') ?? null,
          access: 'owner', keyReadiness: true, dataEncryptionKey: null, creationLocalId: Reflect.get(body, 'creationLocalId'),
          titleContent: Reflect.get(body, 'titleContent'), latestMessage: latest, messageSeq: 1,
          lastReadSeq: 0, unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: [], archivedAt: null,
          capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: true, sendToSession: true, manageAccess: true, leave: false } };
        return answer({ discussion, firstMessage: message });
      }
      if (path === '/v1/discussions' && method === 'GET') return answer({ discussions: discussion ? [discussion] : [], nextCursor: null });
      if (path === '/v1/discussions/created-opinion') return answer({ discussion });
      if (path === '/v1/discussions/created-opinion/messages') {
        return answer({ messages, hasMoreOlder: false, messageSeq: messages.length });
      }
      if (path === `/v2/sessions/${reviewerSession}`) return answer({ session: bornSession });
      const roster = { discussionId: 'created-opinion', ownerAccountId: accountId, access: 'owner', grants: [],
        participants: [...(publisherParticipant ? [publisherParticipant] : []), ...reservedBySlot.values()] };
      if (path === '/v1/discussions/created-opinion/participants') return answer(roster);
      if (path === '/v1/discussions/created-opinion/participants/invite' && body && typeof body === 'object') {
        const participant = Reflect.get(body, 'participant');
        if (participant?.kind === 'session' && participant.sessionId === sourceSession) {
          publisherParticipant = { participant, answerPolicy: Reflect.get(body, 'answerPolicy'), createdAt: 1 };
        } else if (participant?.kind === 'model' || participant?.kind === 'agent') {
          reservedBySlot.set(participant.participantSlotId, { participant: { kind: 'model', participantSlotId: participant.participantSlotId },
            launch: { ...(participant.launch ?? launch), permissionMode: 'read-only' }, sessionId: reservedBySlot.get(participant.participantSlotId)?.sessionId ?? null, createdAt: 1, answerPolicy: 'when_addressed' });
        }
        return answer({ discussionId: 'created-opinion', ownerAccountId: accountId, access: 'owner', grants: [], changed: true,
          ...(reservedBySlot.has(participant?.participantSlotId) ? { modelParticipant: reservedBySlot.get(participant.participantSlotId) } : {}) });
      }
      throw new Error(`Unhandled fixture transport ${method} ${path}`);
    };
    vi.spyOn(axios, 'get').mockImplementation((path: string) => respond('GET', path, undefined));
    vi.spyOn(axios, 'post').mockImplementation((path: string, body: unknown) => respond('POST', path, body));
    vi.spyOn(axios, 'put').mockImplementation((path: string, body: unknown) => respond('PUT', path, body));
    vi.spyOn(axios, 'request').mockImplementation(request => respond(request.method?.toUpperCase() ?? 'GET', request.url!, request.data));
    // The other computer's own daemon admits the start and begins its launch.
    reviewerDaemon = composedDelivery ? await startReviewerDaemon({ happyHomeDir, serverId: receiverServerId, serverHttpBaseUrl: url,
      homeServerIdentityId: home, machineId: targetMachine, accountId, credentials: installedCredentials, installation }) : null;
    closeReviewerDaemon = reviewerDaemon?.close;
    admitted = await requesterAccountOwner.admitRequesterAccountActionContext({ authorization: root,
      credentials, serverId, serverIdentityId: home, serverHttpBaseUrl: url, isCurrent: async () => true });
    if (!admitted) throw new Error('Missing fixture requester custody');
    channel.server.on('connection', socket => socket.on(SOCKET_RPC_EVENTS.CALL,
      async (payload: SocketRpcRequestPayload, ack: (value: unknown) => void) => {
        methods.push(payload.method);
        if (payload.method === `${sourceSession}:${SESSION_RPC_METHODS.SESSION_AGENT_START_SELECTION_READ_V1}`) {
          const rpcContent = resolveSessionRpcContent(sourceEncryption);
          const request = await socketRpcCodec.decodeRequestParams(rpcContent, payload.params, payload.method);
          const { turnId } = SessionAgentStartSelectionRequestV1Schema.parse(request.params);
          expect(turnId).toBe('original-turn');
          const selection = { status: 'applied', backendTarget, modelId: null, connectedServices: null };
          const result = await socketRpcCodec.encodeResponse(rpcContent, { sessionId: sourceSession, turnId, selection }, request.callId);
          ack({ ok: true, result });
          return;
        }
        const offline = { ok: false, error: 'Machine offline', errorCode: 'target_unavailable', effectAttempted: false,
          failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'machine_unavailable', httpStatus: null },
          machineAvailabilityDiagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } };
        if (interrupted && failure === 'computer_off' && payload.method.startsWith(`${targetMachine}:`)) { ack(offline); return; }
        const readMethod = RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE;
        if (payload.method === `${targetMachine}:${readMethod}`) {
          void runWithServerHttpBaseUrl(url, () => receiver.invokeLocal(readMethod, machineCodec.decodeRpc(payload.params)))
            .then(result => ack({ ok: true, result: machineCodec.encodeRpc(result) }), error => ack({ ok: false,
              error: error instanceof Error ? error.name : 'Fixture read transport rejected' }));
          return;
        }
        if (![RPC_METHODS.SESSION_SPAWN_NEW, preflight].some(method => payload.method === `${targetMachine}:${method}`) || !payload.externalActionExecution) {
          ack({ ok: false, error: 'Unhandled fixture RPC' });
          return;
        }
        if (failure === 'offline' && payload.method === `${targetMachine}:${RPC_METHODS.SESSION_SPAWN_NEW}`) {
          ack(offline);
          return;
        }
        const { method, params, externalActionExecution, originalActionEnvelope } = payload;
        const requestId = payload.requestId!;
        const rpcMethod = method.slice(targetMachine.length + 1);
        const binding = externalActionExecution.authorization.binding;
        const reviewedChildFamily = originalActionEnvelope && readReviewedMachineRpcChildFamilyV1({
          binding, method: rpcMethod, effectActionId: externalActionExecution.effectActionId,
          target: { machineId: targetMachine, installationId: externalActionExecution.installationId },
          reviewedChild: externalActionExecution.reviewedChild,
        });
        // The socket fixture stands in for Home's authenticated relay. Home
        // admits reviewed children with Use and passes the actual method for custody.
        const receiverAdmission = composedDelivery || noMachineGrant || admittedGuest
          ? await inTx(tx => resolveMachineAdmissionInTx(tx, { actorAccountId: accountId,
            machineId: targetMachine, requireOnline: true, callerAuthority: 'account_automation',
            sessionActionOrigin: binding.sessionActionOrigin, executionBinding: binding,
            ...(reviewedChildFamily ? { requiredRole: 'use', operationRpcMethod: rpcMethod } : { rpcMethod }),
          }))
          : { kind: 'admitted' as const, disconnectedDiagnostic: undefined, requesterStart: undefined, ...target };
        if (receiverAdmission.kind !== 'admitted') {
          homeAdmissionRefusals.push({ rpcMethod, refusal: receiverAdmission });
          ack({ ok: false, error: 'Forbidden', errorCode: 'RPC_FORBIDDEN', effectAttempted: false,
            failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: receiverAdmission.code, httpStatus: 403 } });
          return;
        }
        const { kind: _admitted, disconnectedDiagnostic: _diagnostic, requesterStart: _requesterStart, ...admission } = receiverAdmission;
        void receiving.run(true, () => runWithServerHttpBaseUrl({ serverId: receiverServerId, serverApiUrl: url }, () => receiver.handleRequest({ method, params, requestId, callerAuthority: 'account_automation', sessionActionOrigin: externalActionExecution.authorization.binding.sessionActionOrigin,
          originalActionEnvelope, callerInputAuthorization: externalActionExecution.authorization, machineAdmission: admission,
          workspaceSyncSourceExecution: { method, params, requestId, originalActionEnvelope, externalActionExecution },
        }, undefined, 'authenticated_home_socket'))).then(result => {
          const opened = machineCodec.decodeRpc(result);
          receiverResults.push(opened);
          if (method.endsWith(preflight)) preflightResult = opened;
          ack(interrupted && failure === 'start_answer_lost' && method.endsWith(RPC_METHODS.SESSION_SPAWN_NEW)
            ? { ok: false, error: 'RPC target disconnected after request submission', errorCode: 'outcome_unknown' } : { ok: true, result }); }, () => {
          ack({ ok: false, error: 'Unexpected fixture receiver rejection' });
        });
      }));
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'agent', sessionId: sourceSession }, actionId: 'discussion.second_opinion.start', actionArgs: input,
      summary: 'Review the source answer', approval: { flow: 'deferred', result: 'required' },
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
        caller, callerPermissionMode: 'default', sessionInputSource: { sourceSessionId: sourceSession, sourceTurnId: 'original-turn',
          sourceInputId: 'original-input', via: 'action' },
        serverId, serverIdentityId: home, accountId, machineId: sourceMachine, sessionId: sourceSession,
        actionId: 'discussion.second_opinion.start', requestId: envelope.requestId, target: envelope.target,
        externalActionExecutionAuthorization: admitted.authorization, originalActionEnvelope: envelope } });
    const result = await runWithServerHttpBaseUrl({ serverId, serverApiUrl: url }, async () => {
      const sourceAttribution = { serverId, accountId, machineId: sourceMachine, installationId: sourceInstallation.installationId };
      const preparedSource = await prepareRequesterSessionBootstrap({ credentials, attribution: sourceAttribution,
        admittedAccount: admitted, homeServerIdentityId: home, ownRequestEvidence: { kind: 'admitted' },
        boundary: { serverId, serverHttpBaseUrl: url, happyHomeDir },
        verifyMachineAdmissionCurrent: async () => true, boundSessionId: sourceSession });
      if (!preparedSource) throw new Error('Missing fixture source Session custody');
      const sourceHost = lendRequesterSessionBootstrap(preparedSource);
      releaseSource = sourceHost.release;
      const resolveSourceOrigin = async () => ({ machineId: sourceMachine, serverIdentityId: home });
      const store = createCliApprovalsArtifactStore({ credentials, serverId, serverIdentityId: home, serverHttpBaseUrl: url });
      const { artifactId } = await store.approvalsCreate({ request, serverId });
      const approved = await store.approvalsUpdate({ artifactId, serverId, request: { ...request, status: 'approved',
        updatedAtMs: 2, decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user', decidingAccountId: accountId } } });
      expect(approved).toMatchObject({ ok: true });
      const publisher = createDiscussionAgentPublisher({
        serverId, serverUrl: url, machineId: sourceMachine, readOwnerAccountCredentials: async () => credentials,
        isApprovalExecutionOriginCurrent: async () => true,
        executeSourceAction: (actionId, input, context) => executor.execute(actionId, input, context),
        session: { sessionId: sourceSession, postAgentDiscussionMessage: async publication => {
          if (homeRoutes) {
            const actor = {
              actorAccountId: accountId,
              authentication: createPresentUserSessionAccessAuthentication(),
              producer: { v: 1 as const, kind: 'agent' as const, sessionId: sourceSession,
                ...(publication.sourceSession ? { sourceSession: publication.sourceSession } : {}),
                ...(publication.runId ? { runId: publication.runId } : {}),
                ...(publication.toolCallId ? { toolCallId: publication.toolCallId } : {}) },
            };
            if ('operation' in publication) {
              const result = await createDiscussion({ ...actor, request: publication.request });
              if (!result.ok) return { v: 1, ok: false, error: result.error };
              discussionId = result.value.discussion.id;
              quoteId = result.value.firstMessage.id;
              messages.push(result.value.firstMessage);
              return { v: 1, ok: true, value: result.value };
            }
            const result = await postDiscussionMessage({ ...actor, discussionId: publication.discussionId, request: publication.request });
            if (!result.ok) return { v: 1, ok: false, error: result.error };
            messages.push(result.value.message);
            return { v: 1, ok: true, value: result.value };
          }
          if ('operation' in publication) {
            const response = await respond('POST', url + '/v1/discussions', publication.request);
            return { v: 1, ok: true, value: response.data };
          }
          const message = DiscussionMessageV1Schema.parse({
            id: 'question', seq: 2, createdAt: 2, discussionId: publication.discussionId, localId: publication.request.localId,
            content: publication.request.content, replyTarget: publication.request.replyTarget, mentionedAccountIds: [], ...agentAuthor,
          });
          messages.push(message);
          return { v: 1, ok: true, value: { message, messageSeq: 2 } };
        } },
      });
      const executor = createActionExecutor({
        ...createCliActionDeps({ credentials, token: credentials.token, sessionId: sourceSession,
          ...sourceEncryption, serverId, serverIdentityId: home, serverHttpBaseUrl: url,
          externalActionMachineInstallationId: 'source-installation', externalActionMachineRequestPrivateKey: sourceKeys.secretKey,
          getCurrentSessionBackendTarget: () => backendTarget, getSessionRoleContext: () => roles,
          savedSecretOperationContext: sourceHost.bootstrap.savedSecretOperationContext,
          getCurrentAppliedChildSelection: async () => ({ status: 'applied', backendTarget, modelId: 'fixture-codex',
            modelSelection: { source: 'native', agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'fixture-codex' }, connectedServices: null }),
          postAgentDiscussionMessage: async (request, options) => {
            const publication = prepareApprovedDiscussionAgentPublication({ request, replay: options?.approvedActionReplay });
            return publication ? await publisher(publication, { callerAuthority: 'present_user', signal: options?.signal })
              : { v: 1, ok: false, error: 'discussion_post_denied' };
          } }),
        ...store, isApprovalExecutionOriginCurrent: async () => true,
        prepareApprovalExecutionAuthorization: createDaemonApprovalExecutionAuthorizationPreparer({
          machineId: sourceMachine, serverId, serverBaseUrl: url, installedAccountId: accountId,
          resolveCurrentMachineExecutionOriginContext: resolveSourceOrigin,
          daemonWorkSignal: new AbortController().signal,
          receivingCustody: createInstalledAccountActionCustody(credentials, accountId),
          resolveEncryption: async () => {
            const own = projectInstalledAccountEncryption(credentials);
            return own && { serverIdentityId: home, ...own };
          },
          prepareRequesterAccountContext: request => requesterAccountOwner.prepareInstalledRequesterAccountActionContext({
            ...request, purpose: request.purpose ?? { kind: 'external_action' }, machineId: sourceMachine,
            serverId, serverHttpBaseUrl: url, ownCredentials: credentials,
            resolveCurrentMachineExecutionOriginContext: resolveSourceOrigin,
            resolveRequesterSessionBootstrap: async sessionId => sessionId === sourceSession
              ? { ...sourceHost.bootstrap, release: sourceHost.bootstrap.retain!() } : null,
            createExecutor: () => executor,
          }),
        }),
      });
      const replay = () => executor.replayApprovedApprovalRequest({
        artifactId, callerAuthority: 'present_user', currentAccount: { accountId, serverId, serverIdentityId: home },
      });
      const result = await replay();
      if (interrupted) {
        expect(launchRequests).toHaveLength(failure === 'computer_off' ? 0 : 1);
        expect(result).toMatchObject({ ok: true, result: failure === 'computer_off'
          ? { status: 'failed', execution: { errorCode: 'machine_offline', details: { failure: { details: { machineId: targetMachine } } } } }
          : { status: 'outcome_unknown', execution: { errorCode: 'outcome_unknown' } } });
        // The computer is back and the Agent asks again with the ids it kept.
        interrupted = false;
        const again = ExternalActionRequestEnvelopeSchema.parse({ ...envelope, requestId: 'asked-again' });
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ ...root, token: 'opinion-root-again', binding: { ...root.binding,
          requestId: again.requestId, sessionActionOrigin: { ...root.binding.sessionActionOrigin, requestId: again.requestId },
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(again) } });
        const askedAgain = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: { ...request.executionOriginV1, requestId: again.requestId,
          externalActionExecutionAuthorization: authorization, originalActionEnvelope: again } });
        const { artifactId: againId } = await store.approvalsCreate({ request: askedAgain, serverId });
        await store.approvalsUpdate({ artifactId: againId, serverId, request: { ...askedAgain, status: 'approved',
          updatedAtMs: 2, decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user', decidingAccountId: accountId } } });
        const retried = await executor.replayApprovedApprovalRequest({ artifactId: againId, callerAuthority: 'present_user',
          currentAccount: { accountId, serverId, serverIdentityId: home } });
        expect(retried, JSON.stringify({ retried, receiverResults })).toMatchObject({ ok: true, result: { status: 'executed' } });
        // The reviewer whose answer was lost keeps its Session; only a place still empty starts one.
        expect(launchRequests).toHaveLength(reviewerSlots.length);
        expect(bornSessions.size).toBe(reviewerSlots.length);
        expect(new Set(creationIds)).toEqual(new Set(['opinion-create']));
        expect(messages.filter(message => message.localId === 'opinion-question')).toHaveLength(1);
        return null;
      }
      if (!failure && result.ok && Reflect.get(Object(result.result), 'status') === 'executed') {
        expect(await replay()).toMatchObject({ ok: true, result: { status: 'executed' } });
      }
      return result;
    });
    if (!result) return;
    const outcome = result.ok && result.result && typeof result.result === 'object'
      ? { status: Reflect.get(result.result, 'status'), execution: Reflect.get(result.result, 'execution'),
        action: Reflect.get(result.result, 'actionExecutionStatus'), keys: Object.keys(result.result) } : result;
    if (failure === 'asking_ended') {
      expect(outcome, JSON.stringify({ outcome, paths })).not.toMatchObject({ status: 'executed' });
      expect(methods).toEqual([]);
      expect(launchRequests).toEqual([]);
      expect(bornSession).toBeUndefined();
      return;
    }
    if (!noMachineGrant) expect(methods, JSON.stringify({ outcome, paths, receiverResults, homeAdmissionRefusals, warnings: warnings.mock.calls.map(([message, details]) => ({ message, details })),
      targetRefusals: diagnostic.mock.calls.filter(([message]) => message === '[MachineRPC] exact target refused').map(([, details]) => details) })).toContain(`${targetMachine}:${RPC_METHODS.SESSION_SPAWN_NEW}`);
    const failureContext = JSON.stringify({ outcome, paths, methods, localMethods, receiverResults, spawnResult, homeAdmissionRefusals, projections, localPreflightResult, birthError,
      filesystemRefusals: warnings.mock.calls.filter(([message]) => message === '[Filesystem] Effect admission refused') });
    if (distinctProfiles && !noMachineGrant) {
      expect(preflightResult, failureContext).toBeDefined();
      expect(preflightResult, failureContext).not.toHaveProperty('errorCode');
    }
    if ((computer === 'other' || admittedGuest) && !failure) {
      expect(localPreflightResult, failureContext).toMatchObject({ ok: true, directory: happyHomeDir });
    }
    if (choice === 'Claude Preset' && computer === 'other') {
      expect(unprovenStart, failureContext).toMatchObject({ carried: true,
        result: { errorCode: 'filesystem_identity_custody_unavailable' } });
    }
    if (failure === 'requester_home_disconnect') {
      expect(observerDisconnected, failureContext).toBe(true);
      expect(launchRequests).toEqual([]);
      expect(receiverResults.at(-1), failureContext).toMatchObject({
        ok: false, errorCode: 'project_requester_home_unavailable',
      });
      return;
    }
    if (failure === 'requester_cleanup') {
      expect(obstructedCustody, failureContext).toBe(true);
      expect(warnings.mock.calls.filter(([message]) => message === '[Session spawn] Could not release the requester bootstrap')).toHaveLength(1);
      expect(receiverResults.at(-1), failureContext).toMatchObject({
        type: 'error', launchError: { code: 'requester_session_custody_unavailable' },
      });
      return;
    }
    if (admittedGuest) {
      expect(isolatedLocalFolders, failureContext).toMatchObject([{
        kind: 'isolated', separationRequired: true,
        requester: { accountId, machineId: targetMachine, installationId: targetInstallation },
      }]);
    }
    if (noMachineGrant) {
      expect(outcome, failureContext).toMatchObject({ status: 'failed',
        execution: { failureCause: { phase: 'rpc.admission.machine', errorCode: 'access_denied' } } });
      expect(receiverResults).toEqual([]);
      expect(localMethods).toEqual([]);
      expect(launchRequests).toEqual([]);
      return;
    }
    if (failure === 'other_account') {
      expect(foreignStatus).toBe(404);
      expect(receiverResults.at(-1)).toMatchObject({ errorCode: 'RPC_FORBIDDEN', effectAttempted: false });
      expect(launchRequests).toEqual([]);
      expect(outcome).toMatchObject({ status: 'failed', execution: {
        errorCode: 'RPC_FORBIDDEN', failureCause: { phase: 'rpc.admission.discussion_resource' },
      } });
      return;
    }
    if (failure === 'home_birth') {
      expect(paths).toContain('POST /v1/sessions');
      expect(launchRequests).toEqual([]);
      expect(messages.map(message => message.localId)).toEqual(['opinion-quote']);
      expect(outcome, failureContext).toMatchObject({ status: 'failed', execution: {
        errorCode: 'permission_denied', failureCause: { phase: 'session.spawn_new', errorCode: 'invalid_token', httpStatus: 401 },
      } });
      return;
    }
    if (failure === 'install_needed') {
      expect(outcome, failureContext).toMatchObject({ status: 'failed', execution: { errorCode: 'target_unavailable', details: { stage: 'invite' } } });
      expect(launchRequests).toEqual([]);
      return;
    }
    if (failure === 'offline') {
      expect(launchRequests).toEqual([]);
      expect(messages.map(message => message.localId)).toEqual(['opinion-quote']);
      expect(outcome, failureContext).toMatchObject({ status: 'failed', execution: { errorCode: 'machine_offline', failureCause: { phase: 'rpc.admission.machine', errorCode: 'machine_unavailable' } } });
      return;
    }
    if (computer === 'other') {
      expect(localPreflightResult, failureContext).toBeDefined();
      expect(localPreflightResult, failureContext).not.toHaveProperty('errorCode');
    }
    expect(outcome, failureContext).toMatchObject({ status: 'executed', execution: { ok: true } });
    expect(launchRequests, failureContext).toMatchObject(reviewerSlots.map(() => ({
      permissionMode: 'read-only',
      ...(admittedGuest ? { requesterSessionBootstrap: { attribution: {
        accountId, machineId: targetMachine, installationId: targetInstallation,
      } } } : {}),
      backendTarget: { kind: 'backend', backendId: reviewerTarget.identity.localId, sourceKind: 'built_in' },
      ...(choice === 'Claude Preset' ? { profileId: 'review-preset' } : {}),
      ...(choice === 'named model' ? { modelSelection: { ref: { modelId: 'fixture-codex' } } } : {}),
      ...(choice === 'OpenCode fixture' ? { modelSelection: { ref: { modelId: 'guestbed/fixture' } } } : {}),
    })));
    expect(messages.map(message => message.localId)).toEqual(['opinion-quote', 'opinion-question']);
    if (!encrypted) expect(messages[1]).toMatchObject({
      content: { t: 'plain', v: { parts: [
        ...reviewerSlots.flatMap((id, index) => [{ t: 'mention', participant: { kind: 'session', sessionId: sessionBySlot.get(id) } },
          { t: 'text', text: index === reviewerSlots.length - 1 ? ' Check this' : ' ' }]),
      ] } },
      replyTarget: { kind: 'message', messageId: quoteId },
    });
    if (composedDelivery) {
      // Admitted there: the launch began and asked for what this fixture leaves out, a Preset's Account settings or the plugins.
      expect(spawnResult, failureContext).toMatchObject({ errorDetail: choice === 'Claude Preset' ? { code: 'profile_launch_unavailable' }
        : { failureCause: { actionCause: { phase: 'session.launch.plugin_runtime' } } } });
      const launched = paths.length;
      // This computer starts only its own person's Session: a start admitted for another Account or another computer stays refused.
      const started = launchRequests[0] as SpawnSessionOptions;
      const admittedHere = { serverId: receiverServerId, accountId, machineId: targetMachine, installationId: targetInstallation };
      expect(started.requesterWorkAttributionV1).toEqual(admittedHere);
      for (const [changed, code] of [
        [{ accountId: otherAccountId }, null],
        [{ machineId: sourceMachine, installationId: sourceInstallation.installationId }, 'requester_session_custody_machine_mismatch'],
      ] as const) {
        const refused = await reviewerDaemon!.runtime.spawnSession({ ...started, requesterWorkAttributionV1: { ...admittedHere, ...changed } })
          .catch((error: unknown) => ({ thrown: error }));
        expect(refused, JSON.stringify(refused)).toMatchObject(code ? { type: 'error', errorDetail: {
          code: 'requester_session_custody_unavailable', failureCause: { code } } } : { thrown: { code: 'requester_session_not_current' } });
      }
      expect(paths.slice(launched).filter(path => /POST .*(sessions|access-keys)/.test(path))).toEqual([]);
      // The sealed launch ends here; delivery of the answer is the same for both kinds of Account.
      if (encrypted) return;
      const authentication = createPresentUserSessionAccessAuthentication();
      const deliver = async (sessionId: string, machineId: string, localServerId: string, messageId: string) => {
        const observed = await inTx(tx => observePendingSessionFollowForDestinationInTx(tx, {
          principal: { kind: 'destination_runtime', destinationRuntimeAccountId: accountId, authentication },
          destinationSessionId: sessionId,
        }));
        const observation = observed.observations.find(row => 'addressing' in row && row.addressing.messageId === messageId);
        if (!observation || !('addressing' in observation)) throw new Error(`Missing Follow observation for ${messageId}: ${JSON.stringify(observed)}`);
        const admissions: unknown[] = [];
        const session = createMutableApiSessionClientFixture({ sessionId, metadataPermissionMode: 'default', overrides: {
          getServerBinding: () => ({ serverId: localServerId, serverUrl: url }),
          getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse(features) }),
          runSessionFollowSourceRequest: ({ request }) => runWithServerHttpBaseUrl({ serverId: localServerId, serverApiUrl: url }, request),
          getMachineAdmissionTransport: () => async payload => {
            const result = await enqueuePendingMessageByAuthenticatedMachine({ ...SessionPendingEnqueueByMachineRequestV1Schema.parse(payload),
              accountId, sourceMachineId: machineId,
              sourceInstallationId: machineId === targetMachine ? targetInstallation : sourceInstallation.installationId });
            admissions.push(result);
            return result;
          },
        } });
        const intake = createDiscussionFollowInputIntake({ session, credentials });
        expect(await intake({ observation, signal: new AbortController().signal }), JSON.stringify({ admissions, paths })).toBe(true);
        const localId = deriveDiscussionFollowInputLocalIdV1(observation.addressing);
        const pending = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId } } });
        return { pending, localId, addressing: observation.addressing };
      };
      const { pending, localId, addressing } = await receiving.run(true, () => deliver(reviewerSession, targetMachine, receiverServerId, messages[1].id));
      const body = pending.content;
      if (!body || typeof body !== 'object' || !('t' in body) || body.t !== 'plain') throw new Error('Expected the review question in plaintext');
      const opened = body.v as Record<string, unknown>;
      expect(opened.content).toMatchObject({ type: 'text', text: expect.stringContaining('Check this') });
      const current = await db.session.findUniqueOrThrow({ where: { id: reviewerSession } });
      const publisherAuthority = { accountId, sessionId: reviewerSession, machineId: targetMachine, committedFence: current.lastActiveAt };
      const receiver = { actorUserId: accountId, sessionId: reviewerSession, publisherAuthority };
      expect(await materializeNextPendingMessage({ ...receiver, deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' }))
        .toMatchObject({ ok: true, didMaterialize: true, message: { localId } });
      const request = SessionInputRequestV1Schema.parse(readSessionInputRequest(opened.meta, 'stored'));
      const receipt = SessionInputAdmissionReceiptV1Schema.parse(pending.inputAdmissionReceipt);
      const pendingMeta = opened.meta;
      if (!pendingMeta || typeof pendingMeta !== 'object' || Array.isArray(pendingMeta)) throw new Error('Expected question metadata');
      const finalContent = { t: 'plain' as const, v: { ...opened, meta: projectSettledSessionInputMeta({
        meta: pendingMeta as Record<string, unknown>, request, inputAdmissionReceipt: receipt,
        authority: settleSessionInputRequestV1({ request, inputAdmissionReceipt: receipt, currentSessionPermissionCeiling: 'read-only' }),
      }) } };
      const sourceSessionInput = request.sourceSession;
      expect(await settlePendingInputAdmission({ ...receiver, localId, decision: { kind: 'admit', finalContent, validation: {
        sourceSession: sourceSessionInput, reply: { mode: 'return', sourceSession: sourceSessionInput, discussion: addressing,
          ...(request.actionRequestAttributionV1 ? { actionRequestAttributionV1: request.actionRequestAttributionV1 } : {}) },
      } } })).toMatchObject({ ok: true, result: { status: 'accepted' } });
      const acceptedTurnId = 'reviewer-turn';
      const observedAt = Date.now();
      expect(await applySessionTurnMutation({ actorUserId: accountId, authentication, mutation: {
        v: 1, sessionId: reviewerSession, mutationId: 'review-begin', action: 'begin', turnId: acceptedTurnId,
        startingInputId: localId, observedAt,
      } })).toMatchObject({ ok: true });
      expect(await resolveAcceptedPendingDelivery({ ...receiver, localId, acceptedTurn: { kind: 'newTurn', turnId: acceptedTurnId } }))
        .toMatchObject({ ok: true, didResolve: true });
      const original = await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: reviewerSession, localId } } });
      const answerText = 'I checked it. The review passes.';
      const final = await createSessionMessage({ ...receiver, inputAdmission: 'transcriptOnly', messageRole: 'agent',
        content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: answerText } } } });
      if (!final.ok) throw new Error(final.error);
      expect(await applySessionTurnMutation({ actorUserId: accountId, authentication, mutation: {
        v: 1, sessionId: reviewerSession, mutationId: 'review-complete', action: 'complete', turnId: acceptedTurnId,
        observedAt: observedAt + 1, transcriptAnchors: { startSeqInclusive: original.seq, endSeqInclusive: final.message.seq,
          userMessageSeqs: [original.seq], finalAssistantMessageSeq: final.message.seq },
      } })).toMatchObject({ ok: true });
      expect(await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: reviewerSession, localId } } }))
        .toMatchObject({ replyProgress: { disposition: 'return_pending', acceptedTurnId, outcome: { kind: 'answer' } } });
      const authoredContent = { v: 1 as const, parts: [{ t: 'text' as const, text: answerText }] };
      const returned = await postDiscussionMessage({ actorAccountId: accountId, authentication, discussionId,
        producer: { v: 1, kind: 'agent', sessionId: reviewerSession },
        replyReturn: { serverId: home, requestLocalId: localId, acceptedTurnId },
        request: buildDiscussionMutationRequestBodyV1({ kind: 'post',
          localId: deriveSessionMessageReplyReturnLocalIdV1({ sessionId: reviewerSession, localId, acceptedTurnId }),
          content: { t: 'plain', v: authoredContent }, authoredContent, mentionedAccountIds: [],
          replyTarget: { kind: 'message', messageId: addressing.messageId } }),
      });
      if (!returned.ok) throw new Error(`Review return refused: ${returned.error}`);
      expect(returned.value.message.addressingV1).toMatchObject({ participantSessionIds: [sourceSession], watcherSessionIds: [sourceSession] });
      const result = await deliver(sourceSession, sourceMachine, serverId, returned.value.message.id);
      expect(result.pending.content).toMatchObject({ t: 'plain', v: { content: { type: 'text', text: answerText },
        meta: { happierInputRequestV1: { returnedAnswer: { delivery: 'next_turn', senderSessionId: reviewerSession } } } } });
    }
  } finally {
    await releaseSource?.();
    await reviewerBootstrap?.dispose();
    await closeReviewerDaemon?.();
    await closeHome?.();
    await admitted?.dispose();
    await rm(happyHomeDir, { recursive: true, force: true });
  }
}, 120_000);
