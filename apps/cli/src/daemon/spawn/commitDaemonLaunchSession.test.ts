import { loadInstallationKeysV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import type { SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { withSessionMessageModelSelectionV1 } from '@happier-dev/protocol/providers/selection/v1';
import { buildSessionRunnerRespawnDescriptorV1FromSpawnOptions } from '../processSupervision/sessionRunnerRespawnDescriptor';
import { SESSION_OPEN_REQUEST_V1 } from '@happier-dev/protocol/sessions/pending/sessionOpenRequestV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { sealMachineInstallationDataKeyEnvelopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';
import { sealManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { z } from 'zod/mini';
import { SessionOwnerMetadataEnvelopeV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { digestScopedSessionKey } from '@happier-dev/protocol/crypto/scopedSessionKeyDigestV1';
import { retainRestrictedSessionBirthCarrier } from '@/daemon/sessionEncryption/restrictedSessionBirthCarrier';
import { createBaseSessionForAttach } from '@/agent/runtime/createBaseSessionForAttach';
import type { SessionAttachFilePayload } from '@/agent/runtime/sessionAttachPayload';
import type { Metadata } from '@/api/types';
import { createSessionAttachFile } from '@/daemon/sessionAttachFile';
import { SelectedProviderConnectionWithoutCredentialsV1Schema } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { McpServerCatalogEntryV1Schema } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { openSessionDataKeyBundleV0, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { sealMachineSessionSecretGrantV1, type MachineSessionSecretGrantContentV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { PluginConnectedAccountAuthenticationV2Schema, resolveConnectedAccountExportDeclarationV1 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { PLUGIN_MANIFEST as CODEX_MANIFEST } from '@happier-dev/plugins-codex/manifest';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { buildSessionCreationCorrespondence, SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { withRestrictedMachineStartupClient } from '@/daemon/testkit/restrictedMachineStartup.testkit';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createApiMachineTransportFixture } from '@/testkit/apiMachineTransport';
import { createCliRegistryHostV1 } from '@/registries/createCliRegistryHost';
import { createDaemonControlApp } from '../controlServer';
import { bootstrapMachineSyncRuntime, retireMachineSyncRuntimeAttempt, type BootstrapMachineSyncRuntimeParams } from '../machine/bootstrapMachineSyncRuntime';
import { createDaemonServerWorkBudget, createDaemonServerWorkScheduler } from '../serverWork';
import { keepScopedSessionRespawnChoices, keepScopedSessionStoppedByPerson, removeSessionMarker, writeSessionMarker } from '../sessionRegistry';
import { keepOpenedModel, recordRunningModelBinding } from '../agentRuntime/runningModelBinding';
import { createBuiltInQualifiedRefreshHarness } from '../connectedServices/refresh/ConnectedServiceRefreshCoordinator.qualifiedRefresh.testkit';
import { createSessionGrantConnectedAccounts } from '../connectedServices/sessionGrants/sessionGrantConnectedAccounts';
import { reportConnectedServiceRuntimeAuthFailureToDaemon } from '../connectedServices/runtimeAuth/reportConnectedServiceRuntimeAuthFailureToDaemon';
import { authorizeConnectedServiceRuntimeAuthFailureSource, handleConnectedServiceRuntimeAuthFailureForSession } from '../connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailureForSession';
import { legacyPidSessionTrackingKey } from '../sessions/sessionTrackingKey';
import { readScopedSessionRequester } from './scopedSessionLaunch';
import { readScopedSessionStartProject } from './readScopedSessionStartProject';
import type { StartProjectV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { sanitizeConnectedServiceRuntimeFailureClassification } from '../connectedServices/runtimeAuth/sanitizeConnectedServiceRuntimeFailureClassification';
import { createCodexAppServerTurnFailure } from '../../../../../packages/plugins/codex/src/agent/runtime/appServer/turns/failure';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { applySessionRunnerStart } from '@/agent/runtime/identity/metadata/runnerStart';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { buildExistingSessionAttachContext } from '../sessionEncryption/resolveExistingSessionAttachContext';

import axios from 'axios';
import { createSessionDataKeyCipher, decrypt, encrypt } from '@/api/encryption';
import { encryptStoredSessionPayload } from '@/session/transport/encryption/sessionEncryptionContext';

import { SessionInitialAccessServerError } from '@/api/session/sessionCreationInitialAccess';
import { SPAWN_SESSION_ERROR_CODES, type SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { ResolvedRoleV1Schema, SessionInitialTriggerAdmissionV1Schema, snapshotSessionRolesAtSpawnV1, readSessionWorkspaceWritesV1 } from '@happier-dev/protocol';
import { SessionInitialTriggerV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { readFile, rm } from 'node:fs/promises';
import type { MachineSessionSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { requesterSessionCredentialPath } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { renewScopedSessionSignIn } from '@/daemon/sessions/scopedSessionSignIn';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { bindRestrictedSessionSocketSigningPathV1, deriveRestrictedSpawnSessionCreationTagV1, projectConnectedServiceSessionGrantContentV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER, ExternalActionExecutionAuthorizationV1Schema,
  type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';

// The Session row and Account currentness/settings reads are HTTP boundaries.
// Settings bootstrap and attach-context building stay real.
const network = vi.hoisted(() => ({
  fetchSessionByIdCompat: vi.fn(),
}));
vi.mock('@/session/transport/http/sessionsHttp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>()),
  fetchSessionByIdCompat: network.fetchSessionByIdCompat,
}));


import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import { buildProviderPromptWithReplaySeed } from '@/agent/runtime/replaySeed/replaySeedV1';
import { createReplayMessagesPage } from '@/session/replay/replayMessagesFixture.testkit';
import { SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION } from '@happier-dev/protocol/sessions/control/contract';
import {
  commitDaemonLaunchSession,
  withoutFreshSessionCreationFields,
} from './commitDaemonLaunchSession';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

async function expectScopedCredentialExpiry(input: Readonly<{
  sessionId: string;
  machineId: string;
  token: string;
  options: SpawnSessionOptions;
  grants: Parameters<typeof createSessionGrantConnectedAccounts>[0]['grants'] | undefined;
  serviceId: 'happier.agent.codex/openai-codex';
  profileId: string;
  credentialRevision: string;
}>): Promise<void> {
  const { sessionId, machineId, serviceId, profileId, credentialRevision } = input;
  const scopedSessionRequester = readScopedSessionRequester(input);
  if (!scopedSessionRequester || !input.grants) throw new Error('Session did not retain the admitted requester and grant');
  const h = await createBuiltInQualifiedRefreshHarness();
  try {
    const borrowed = createSessionGrantConnectedAccounts({
      grants: input.grants,
      registry: h.registry,
      reloadController: h.controller,
    });
    const tracked = {
      trackingKey: legacyPidSessionTrackingKey(114),
      startedBy: 'daemon' as const,
      pid: 114,
      happySessionId: sessionId,
      scopedSessionRequester,
      sessionGrantConnectedAccountAccess: borrowed.accessByServiceId,
    };
    const getChildren = () => [tracked];
    h.readCredential.mockClear();
    const resolveRegisteredRuntimeAuthFailureSource = async () => {
      const credential = await h.readCredential();
      return { serviceId, groupId: null, profileId: h.account.accountId,
        generation: null, credentialRevision: credential.credentialRevision };
    };
    const resolveConnectedServiceRuntimeAuthResumePromptMode = vi.fn(async () => 'standard' as const);
    const policy = { getChildren, resolveRegisteredRuntimeAuthFailureSource, nowMs: () => 50_001 };
    const app = createDaemonControlApp({
      getChildren, machineId, controlToken: 'control-token',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {},
      authorizeConnectedServiceRuntimeAuthFailure: (report) => authorizeConnectedServiceRuntimeAuthFailureSource({ ...report, ...policy }),
      handleConnectedServiceRuntimeAuthFailure: (report) => handleConnectedServiceRuntimeAuthFailureForSession({ ...report, ...policy, switchCoordinator: null }),
      resolveConnectedServiceRuntimeAuthResumePromptMode,
    });
    try {
      // The real Codex turn-failure producer and the runner's ingress sanitizer supply the classification.
      const report = (attemptedProfileId: string, code: 'token_revoked' | 'unauthenticated') => {
        const failure = createCodexAppServerTurnFailure({
          value: { threadId: 'provider-thread', turn: { id: 'provider-turn', status: 'failed', error: {
            codexErrorInfo: 'Unauthorized', code, message: 'unexpected status 401 Unauthorized: PRIVATE_AUTH_DETAIL' } } },
          sourceAccountIdentity: { profileId: attemptedProfileId, groupId: null, credentialRevision },
        }) as Error & { runtimeAuthClassification?: unknown };
        const classification = sanitizeConnectedServiceRuntimeFailureClassification(failure.runtimeAuthClassification);
        if (!classification) throw new Error('Codex did not classify the provider auth failure');
        expect(classification).toMatchObject({ kind: 'auth_expired', serviceId, profileId: attemptedProfileId });
        return reportConnectedServiceRuntimeAuthFailureToDaemon({
          sessionId,
          classification,
          notify: async payload => {
            const response = await app.inject({
              method: 'POST', url: '/connected-service-runtime-auth/failure',
              headers: { 'x-happier-daemon-token': 'control-token' },
              payload,
            });
            return response.json();
          },
        });
      };
      expect((await report(profileId, 'unauthenticated')).projection?.transcriptEvent).toMatchObject({
        type: 'connected-service-runtime-auth-recovery',
        serviceId,
        profileId,
        terminal: true,
        diagnostic: {
          code: 'connected_service_credential_reconnect_required',
          diagnostics: { reason: 'access_only_expired' },
          suggestedActions: ['reconnect_profile'],
        },
      });
      expect((await report(profileId, 'token_revoked')).projection?.transcriptEvent).toMatchObject({
        serviceId, profileId, terminal: true,
        diagnostic: { diagnostics: { reason: 'provider_access_withdrawn' } },
      });
      expect((await report(h.account.accountId, 'token_revoked')).result).toEqual({ status: 'not_classified' });
      expect(h.readCredential).not.toHaveBeenCalled();
      expect(resolveConnectedServiceRuntimeAuthResumePromptMode).not.toHaveBeenCalled();
    } finally { await app.close(); }
  } finally { await h.dispose(); }
}

const credentials = { token: 'token-1', encryption: null } as const;
const purpose = { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'primary' };
const disclosedMember = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'source-member' };
const teamSlotBinding = {
  v: 1 as const,
  slot: { kind: 'connected_service_purpose' as const, purpose },
  resourceId: 'resource-1',
  expectedResourceRevision: 3,
  deliveryMode: 'direct' as const,
  teamId: 'team-1',
};
const directTeamOptions: SpawnSessionOptions = {
  directory: '/repo',
  spawnNonce: 'nonce-1',
  connectedServices: {
    v: 2,
    bindingsByServiceId: {
      'happier.agent.codex/openai-codex': {
        source: 'team_resource', resourceId: 'resource-1', deliveryMode: 'direct', disclosedMember,
      },
    },
  },
  teamCredentialBindings: [teamSlotBinding],
  primaryTeamId: 'team-1',
  manager: { sessionId: 'lead-1' },
  capabilitySelection: {
    mcp: { v: 1, managedServersEnabled: true, forceIncludeServerIds: ['docs'], forceExcludeServerIds: [] },
    skills: { v: 1, forceIncludeSkillIds: ['lint'], forceExcludeSkillIds: [], excludeNativeSkillNames: ['native-review'] },
  },
} as SpawnSessionOptions;

/** The parts of a posted birth that the stand-in Home stores. */
const PostedBirthSchema = z.looseObject({ sharedMetadata: z.object({ ciphertext: z.string() }),
  ownerMetadata: SessionOwnerMetadataEnvelopeV1Schema, agentState: z.optional(z.nullable(z.string())) });

function plainSessionRow(id: string, metadata: Record<string, unknown>) {
  return {
    id,
    seq: 0,
    encryptionMode: 'plain',
    metadata: JSON.stringify(metadata),
    metadataVersion: 1,
    agentState: null,
    agentStateVersion: 0,
    dataEncryptionKey: null,
  };
}

const admittedReviewAutomation = () => [SessionInitialTriggerAdmissionV1Schema.parse({
    automationId: 'automation-initial', name: 'Prepare workspace', enabled: true,
    workflowDefinitionId: 'builtin:review-and-converge',
    assignments: [{ machineId: 'machine-1', enabled: true }],
    executionRecipe: { v: 2, templateVersion: 0, triggerEvidence: null,
      workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' } } } },
    triggers: [{ triggerId: 'trigger-initial', trigger: { kind: 'sessionLifecycle', enabled: true,
      events: ['sessionStarted'], policy: { kind: 'firstMatch' } } }],
  })];

type LaunchResult = Awaited<ReturnType<typeof commitDaemonLaunchSession>>;

/** The daemon as it runs on this Machine: the Home's notice of a waiting entry goes in, the start it leads to comes out. */
async function withDaemonReopening(input: Readonly<{
  token: string;
  target: Readonly<{ homeId: string; accountId: string; sessionId: string; machineId: string; installationId: string }>;
}>, run: (notice: (requestId: string) => Promise<LaunchResult | undefined>,
  reconnect: () => Promise<LaunchResult | undefined>, ended: () => Promise<LaunchResult | undefined>) => Promise<void>): Promise<void> {
  const { token, target } = input;
  const { machineId } = target;
  type MachineClient = NonNullable<Awaited<ReturnType<BootstrapMachineSyncRuntimeParams['createConnectedApiMachine']>>>;
  let hint: Parameters<MachineClient['onPendingSessionActivationHint']>[0] | undefined;
  let recover: Parameters<MachineClient['onSessionAccessReset']>[0] | undefined;
  let launched: Promise<LaunchResult> | undefined;
  const transport = { ...createApiMachineTransportFixture(), connect: () => {}, setRPCHandlers: () => ({}), registerLiveStreamRelayRoutes: () => {},
    onPendingSessionActivationHint: (listener: NonNullable<typeof hint>) => { hint = listener; return () => {}; },
    onSessionAccessReset: (listener: NonNullable<typeof recover>) => { recover = listener; return () => {}; },
    listPendingRequesterSessionBootstraps: async () => [],
    listWaitingGuestStarts: async () => [],
    emitExternalSessionTranscriptUpdate: () => {}, sendMachineLiveStreamRelayEnvelope: () => {},
    getPeerMediationMachineRpcHandlerManager: () => ({ invokeLocal: async () => ({ ok: true }) }) };
  const runtime = await bootstrapMachineSyncRuntime({ cliVersion: 'test', machineId, credentials: { token, encryption: null },
    requesterServerId: configuration.activeServerId,
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: target.homeId, machineId }),
    machine: { id: machineId, encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 },
    preferredHost: 'host', happyHomeDir: configuration.happyHomeDir, happyLibDir: configuration.happyHomeDir,
    filesystemAccessPolicy: { kind: 'osUser' }, takeoverRequested: false, isShuttingDown: () => false,
    createConnectedApiMachine: () => transport as unknown as MachineClient,
    attachTransferRuntimeStatePublisher: async () => {}, startAutomationWorkerForMachine: () => null,
    startMemoryWorkerForMachine: async () => null, startVoiceInferenceWorkerForMachine: async () => null,
    // Starting the runner process is the boundary; what decides about the start runs for real.
    spawnSessionForInternalResume: async options => {
      launched = commitDaemonLaunchSession({
        api: { getOrCreateSession: async () => { throw new Error('Unexpected Account creator'); } },
        credentials: { token, encryption: null }, directory: options.directory, options });
      const result = await launched;
      return result.ok ? { type: 'success', sessionId: result.session.sessionId } : result.result;
    },
    spawnSession: async () => { throw new Error('A waiting entry must use the internal resume'); },
    stopSession: async () => ({ status: 'stopped' }), isSessionAlreadyRunning: async () => false,
    loadLocalSessionMetadataForHandoff: async () => null, beforeShutdown: async () => {}, requestShutdown: () => {},
    directPeerServerLifecycle: null, directTransferRegistryHost: createCliRegistryHostV1(),
    connectedServiceRefreshLoopHandle: null, connectedServiceQuotasLoopHandle: null,
    daemonServerWorkScheduler: createDaemonServerWorkScheduler({ budget: createDaemonServerWorkBudget({ maxConcurrentWrites: 1 }) }),
  });
  try {
    await run(async requestId => {
      if (!hint) throw new Error('Expected the daemon to listen for waiting entries');
      launched = undefined;
      await hint({ sessionId: target.sessionId, requestId, pendingVersion: 1, source: 'live', target, requestedAt: 5 });
      return launched;
    }, async () => {
      if (!recover) throw new Error('Expected the daemon to recover waiting entries');
      launched = undefined;
      await recover({ cursor: 1 });
      return launched;
    }, async () => {
      launched = undefined;
      await runtime.recoverWaitingSessionStart(target.sessionId);
      return launched;
    });
  } finally { await retireMachineSyncRuntimeAttempt(runtime); }
}

describe('commitDaemonLaunchSession', () => {
  it.each(['Restricted bearer', 'Full Team installation'] as const)(
    'offers the durable foreign Restricted birth before grant publication on the %s', async receivingInstallation => {
    const homeId = 'srv_cliFixture';
    const managedCreation = { homeId, managedId: 'guest-workspace' };
    const machineId = 'installed-machine';
    const installationId = 'installed-instance';
    const custodianAccountId = 'machine-owner';
    const accountId = 'requester';
    const scope = { v: 1, homeId, machineId, installationId } as const;
    const tokenClaims = { sub: custodianAccountId, sid: 'installation-sign-in', restrictedMachine: scope,
      provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' } };
    const fullTeamInstallation = receivingInstallation === 'Full Team installation';
    const installed = { token: `header.${Buffer.from(JSON.stringify(fullTeamInstallation
      ? { sub: custodianAccountId, sid: 'installation-sign-in' } : tokenClaims)).toString('base64url')}.signature`, encryption: null };
    const operations = createHostActionOperationRuntime({ serverId: homeId, machineId,
      resolveAccountId: async () => accountId, generateOperationId: () => 'restricted-birth-operation' });
    const input = { creationKey: 'foreign-creation', observeSessionCommit: true, executionTarget: { serverId: homeId, machineId },
      directory: { kind: 'path' as const, path: '/repo' }, agentTarget: { kind: 'agent' as const,
        identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-spawn', binding: {
      actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
      accountId, custodianAccountId, serverIdentityId: homeId, machineId, installationId, requestId: 'foreign-spawn',
      requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId },
      ...(fullTeamInstallation ? { restrictedTarget: true } : {}),
    } });
    const created = new Array<string>();
    const getOrCreateSession = vi.fn(async () => { throw new Error('An installed birth must use the exact signed POST'); });
    const createRequestHeaders = vi.fn(async () => ({ 'x-test-action-proof': 'installed' }));
    const requesterHttpProjection = { accountId, serverId: homeId, serverIdentityId: homeId,
      serverHttpBaseUrl: 'http://home.test', accountEncryptionMode: 'plain' as const,
      isCurrent: async () => true, createRequestHeaders };
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      if (new URL(String(url)).pathname !== '/v1/sessions') throw new Error('Unexpected Restricted launch POST');
      const posted = PostedBirthSchema.parse(body);
      return { status: 200, data: { created: true, organizationPlacement: { folderId: null, tagIds: [] },
        session: { ...plainSessionRow('foreign-session', {}), metadataLayoutVersion: 1,
          ownerMetadata: posted.ownerMetadata, metadata: posted.sharedMetadata.ciphertext } } };
    });
    const readHome = vi.mocked(axios.get).mockClear().mockImplementation(async url => {
      throw new Error(`Unexpected Restricted launch Home read: ${new URL(String(url)).pathname}`);
    });
    let releaseDirectoryBinding!: () => void;
    const directoryBinding = new Promise<void>(resolve => { releaseDirectoryBinding = resolve; });
    let offered: unknown;

    const observed = operations.observeExecution({ actionId: 'session.spawn_new', input, execute: async operation => {
      const result = await commitDaemonLaunchSession({ api: { getOrCreateSession }, credentials: installed,
        directory: '/repo', accountSettings: {}, onCommitted: birth => {
          created.push(birth.sessionId);
          return directoryBinding;
        },
        options: { directory: '/repo', projectSetupOperation: operation,
          sessionCreationCorrespondence: buildSessionCreationCorrespondence({
            identity: { callerCreationNamespace: 'user', creationKey: input.creationKey },
            recipe: { execution: { machineId, directory: input.directory }, organization: { folderId: null, tagIds: [] },
              agentTarget: input.agentTarget, managedCreation },
          }),
          spawnActionContext: { externalActionExecutionAuthorization: { ...authorization, requesterHttpProjection } } } });
      if (!result.ok) {
        const { errorCode, errorDetail } = result.result;
        return { ok: false, errorCode, error: errorDetail?.kind === 'launch_error' ? errorDetail.code : errorCode };
      }
      throw new Error('The install cannot launch without a grant');
    } }).then(value => { offered = value; return value; });

    try {
      await vi.waitFor(() => expect(offered).toMatchObject({ ok: true, result: {
        type: 'pending', outcome: 'accepted', sessionId: 'foreign-session',
      } }));
      expect(created).toEqual(['foreign-session']);
      expect(getOrCreateSession).not.toHaveBeenCalled();
      expect(post).toHaveBeenCalledTimes(1);
      expect(createRequestHeaders).toHaveBeenCalledWith(expect.objectContaining({
        effectActionId: 'session.spawn_new', method: 'POST', path: '/v1/sessions',
        body: expect.objectContaining({ tag: deriveRestrictedSpawnSessionCreationTagV1(authorization.binding),
          metadataLayoutVersion: 1, encryptionMode: 'plain', dataEncryptionKey: null, managedCreation }),
      }));
      expect(readHome).not.toHaveBeenCalled();
      const { observeSessionCommit: _observer, ...terminalInput } = input;
      const terminal = operations.observeExecution({ actionId: 'session.spawn_new', input: terminalInput,
        execute: async () => { throw new Error('The committed launch must not execute twice'); } });
      releaseDirectoryBinding();
      await expect(terminal).resolves.toMatchObject({
        ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED, error: 'credential_scope_denied',
      });
    } finally { releaseDirectoryBinding(); await observed; }
  });

  it.each([
    { mode: 'e2ee', fixture: 'Home detail returns 500', machine: 'signed Restricted' },
    { mode: 'plain', fixture: 'Home detail connection resets', machine: 'signed Restricted' },
    { mode: 'plain', fixture: 'Home grant read returns 503', machine: 'signed Restricted' },
    { mode: 'plain', fixture: 'Home grant read resets', machine: 'signed Restricted' },
    { mode: 'plain', fixture: 'Home grant read returns 409', machine: 'signed Restricted' },
    { mode: 'plain', fixture: 'Home grant read is refused', machine: 'signed Restricted' },
    { mode: 'plain', fixture: 'Home detail returns 401', machine: 'signed Restricted' },
    { mode: 'plain', fixture: 'Home detail returns 403', machine: 'signed Restricted' },
    { mode: 'plain', fixture: 'Home detail returns 404', machine: 'signed Restricted' },
    { mode: 'plain', fixture: 'exact grant', machine: 'signed Restricted' },
    { mode: 'plain', fixture: 'exact grant', machine: 'unsigned Restricted' },
    { mode: 'plain', fixture: 'former signed Provider with deleted key', machine: 'signed Restricted' },
    { mode: 'plain', fixture: 'former signed Provider with current key', machine: 'signed Restricted' },
    { mode: 'plain', fixture: 'stopped Team model', machine: 'signed Restricted' },
    { mode: 'plain', fixture: 'stopped personally lent model', machine: 'signed Restricted' },
    { mode: 'e2ee', fixture: 'stopped personally lent model', machine: 'signed Restricted' },
    { mode: 'e2ee', fixture: 'stopped Team model', machine: 'signed Restricted' },
    { mode: 'plain', fixture: 'Automatic after stopped Team model', machine: 'signed Restricted' },
    { mode: 'e2ee', fixture: 'Automatic after stopped Team model', machine: 'signed Restricted' },
    { mode: 'plain', fixture: 'withdrawn selection', machine: 'signed Restricted' },
    { mode: 'e2ee', fixture: 'Team model whose key never came', machine: 'signed Restricted' },
    { mode: 'plain', fixture: 'admitted Automation', machine: 'signed Restricted' },
    { mode: 'plain', fixture: 'Preset Automation draft', machine: 'signed Restricted' },
    { mode: 'e2ee', fixture: 'exact grant', machine: 'signed Restricted' },
    { mode: 'e2ee', fixture: 'nothing picked', machine: 'signed Restricted' },
    { mode: 'e2ee', fixture: 'pending content root', machine: 'signed Restricted' },
    { mode: 'e2ee', fixture: 'key of the Home', machine: 'signed Restricted' },
    { mode: 'e2ee', fixture: 'connected grant', machine: 'signed Restricted' },
    { mode: 'e2ee', fixture: 'grant without the Session key', machine: 'signed Restricted' },
    { mode: 'e2ee', fixture: 'expiring connected grant', machine: 'unsigned Full' },
    { mode: 'e2ee', fixture: 'exact grant', machine: 'unsigned Full' },
    { mode: 'e2ee', fixture: 'unsigned Before selection', machine: 'signed Restricted' },
    { mode: 'plain', fixture: 'Session that moves here', machine: 'unsigned Full' },
    { mode: 'e2ee', fixture: 'Session that moves here', machine: 'signed Restricted' },
    { mode: 'e2ee', fixture: 'key of another Session', machine: 'signed Restricted' },
    { mode: 'e2ee', fixture: 'moved Session with unreadable messages', machine: 'signed Restricted' },
    { mode: 'e2ee', fixture: 'copy of the conversation', machine: 'signed Restricted' },
    { mode: 'e2ee', fixture: 'copy of another person\u2019s conversation', machine: 'signed Restricted' },
    { mode: 'e2ee', fixture: 'copy of a conversation its start doesn\u2019t belong to', machine: 'signed Restricted' },
    { mode: 'e2ee', fixture: 'copy of an unreadable conversation', machine: 'signed Restricted' },
  ] as const)('handles $fixture during the $mode Restricted start ($machine)', async ({ fixture, mode, machine }) => {
      const unsignedFull = machine === 'unsigned Full';
      await withRestrictedMachineStartupClient(async installed => {
        const sessionId = 'installed-session';
        const machineId = 'installed-machine';
        const homeId = 'srv_cliFixture';
        const accountId = 'requester';
        const custodianAccountId = 'installed-account';
        const installationId = installed.installationId;
        const scope = { v: 1, homeId, machineId, installationId } as const;
        const bearerClaims = { sub: custodianAccountId, sid: 'installed-sign-in', restrictedMachine: scope,
          provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' } };
        const token = `header.${Buffer.from(JSON.stringify(unsignedFull
          ? { sub: custodianAccountId, sid: 'installed-sign-in' } : bearerClaims)).toString('base64url')}.signature`;
        const recoverySecret = randomBytes(32);
        const accountMlDsa65PublicKey = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret));
        const accountMlDsa65Pk = Buffer.from(accountMlDsa65PublicKey).toString('base64url');
        const pairedRecipient = { ...scope, accountId: custodianAccountId,
          installationMlDsa65Pk: installed.installationMlDsa65Pk, installationXWingPk: installed.installationXWingPk };
        const paired = await signMachineInstallationBindingV1({ payload: pairedRecipient,
          recoverySecret, accountMlDsa65Pk, randomBytes });
        if (!paired) throw new Error('Expected the installation pairing');
        if (machine.startsWith('unsigned')) await installed.installUnsigned({ accountId: custodianAccountId, machineId });
        else await installed.install({ binding: paired, token, accountMlDsa65PublicKey });
        const resourceId = 'selected-secret';
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const hasSignedProvider = fixture === 'former signed Provider with deleted key' || fixture === 'former signed Provider with current key';
        const personalModel = { v: 2, updatedAt: 1, ref: { source: 'account_provider_connection', agentTargetKey,
          providerConnectionId: ProviderConnectionIdSchema.parse('pc_personal'), modelId: 'personal-model' } } as const;
        const startProvider = hasSignedProvider ? SelectedProviderConnectionWithoutCredentialsV1Schema.parse({
          machineId, revision: 1, catalog: {
            v: 1, connections: [{ v: 1, id: personalModel.ref.providerConnectionId, role: 'named',
              displayName: 'Personal Provider', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1,
              source: { kind: 'contribution', contributionKey: 'happier.provider.openai/openai' } }],
            accountGrants: [], machineGrants: [{ v: 1, connectionId: personalModel.ref.providerConnectionId, machineId,
              confirmedAt: 1, endpointSetFingerprint: 'a'.repeat(43), connectionSecurityFingerprint: 'b'.repeat(43) }],
            secretBindingsByConnectionId: { [personalModel.ref.providerConnectionId]: { account: { apiKey: formatSharedSavedSecretRefV1(resourceId) } } },
            manualModelsByConnectionId: {}, modelVisibilityByRef: {}, experimentalBindingConfirmations: [],
          },
        }) : undefined;
        const dataKey = new Uint8Array(randomBytes(32));
        const cipherOf = (key: Uint8Array) => ({
          seal: async (value: unknown) => encodeBase64(await sealSessionDataKeyBundleV0(value, key)),
          open: async (sealed: string) => await openSessionDataKeyBundleV0(decodeBase64(sealed), key),
        });
        const sessionCipher = mode === 'plain' || fixture === 'grant without the Session key' ? null : cipherOf(dataKey);
        const sealSecretGrant = (sessionCipher: ReturnType<typeof cipherOf> | null) => sealMachineSessionSecretGrantV1({
          issuer: { homeId, accountId }, sessionCipher,
          subject: { v: 1, kind: 'session', sessionId, machineId, installationId,
            credential: { kind: 'savedSecret', resourceId, resourceRevision: 7 } },
          installationXWingPublicKey: decodeBase64(installed.installationXWingPk, 'base64url'),
          content: { kind: 'savedSecret', value: 'selected-launch-value' }, randomBytes,
        });
        let grant = await sealSecretGrant(sessionCipher);
        expect(grant).not.toBeNull();
        let savedKeyAvailable = true;
        // The member's picked connected account, sealed by their device to this installation for this Session.
        const expiring = fixture === 'expiring connected grant';
        const connected = fixture === 'connected grant' || expiring;
        const service = expiring
          ? { pluginId: 'happier.agent.codex', localId: 'openai-codex' } as const
          : { pluginId: 'happier.agent.claude', localId: 'anthropic' } as const;
        const serviceId = `${service.pluginId}/${service.localId}` as const;
        let connectedContent: Extract<MachineSessionSecretGrantContentV1, { kind: 'connectedService' }> = {
          kind: 'connectedService', authenticationModeId: 'api-key',
          credentialRevision: 'csr_abcdefghijklmnopqrstuv', payload: { v: 1, values: { token: 'member-token' } },
        };
        if (expiring) {
          const descriptor = CODEX_MANIFEST.contributes.connectedAccountDescriptors?.find(account => account.id === service.localId);
          const mode = PluginConnectedAccountAuthenticationV2Schema.parse(descriptor?.authentication).modes.find(mode => mode.id === 'oauth');
          if (!mode) throw new Error('Expected the bundled Codex OAuth declaration');
          const lent = projectConnectedServiceSessionGrantContentV1({
            ...resolveConnectedAccountExportDeclarationV1(mode, 'oauth'),
            authenticationModeId: mode.id, credentialRevision: 'csr_CCCCCCCCCCCCCCCCCCCCCC', configuration: null, nowMs: 49_999,
            credential: { v: 1, values: {
              accessToken: 'member-access-token', refreshToken: 'member-refresh-token', expiresAtMs: '50000',
            } },
          });
          if (!lent.ok) throw new Error(`Could not lend the valid Codex credential (${lent.code})`);
          expect(lent.content.payload.values).not.toHaveProperty('refreshToken');
          connectedContent = lent.content;
        }
        // Secret values the start itself brought: the encrypted start names them, the grant carries them.
        const startSecret = mode === 'e2ee' && fixture === 'exact grant' ? { PRESET_KEY: 'typed-into-the-preset' } : undefined;
        // The Skills chosen for the Session: the start names all of them, a grant of its own carries the files that could be read.
        const chosenSkills = [{ skillId: 'library', name: 'release-notes', digest: 'version' }, { skillId: 'deleted', name: 'deleted' }];
        const startSkill = { skillId: 'library', files: [{ path: 'SKILL.md', contentKind: 'utf8' as const, contentBase64: 'cHJpdmF0ZS1za2lsbC10ZXh0' }] };
        // The copy names the Session it goes on from, up to its second message. This machine keeps how that one was started.
        const copies = fixture.startsWith('copy of');
        const sourceId = 'source-session';
        const sourceKey = new Uint8Array(randomBytes(32));
        // This start also answers in one Discussion: the Home learns its place, only the Session's own process gets the key.
        const discussion = startSecret && { participant: { discussionId: 'their-discussion', participantSlotId: 'reviewer-slot' },
          launch: { kind: 'sealed' as const, agentIdentity: { pluginId: 'happier.agent.claude', localId: 'claude' }, launch: encodeBase64(randomBytes(32)), tag: `${'a'.repeat(42)}A` },
          held: { discussionId: 'their-discussion', dataKey: encodeBase64(randomBytes(32)) } };
        // Without encryption the launch names the place itself.
        const plainPlace = mode === 'plain' && fixture === 'exact grant' ? { discussionParticipant: { discussionId: 'their-discussion', participantSlotId: 'reviewer-slot' },
          discussionParticipantLaunch: { executionTarget: { serverId: homeId, machineId }, directory: { kind: 'path' as const, path: '/repo' },
            agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } } : undefined;
        const movedQuietInterval = 180_000;
        const startValues = fixture === 'Session that moves here' && mode === 'e2ee'
          ? { tellLeadWhenQuietAfterMs: movedQuietInterval } : copies ? { recap: { copies: { sessionId: sourceId, upToSeqInclusive: 2,
          sessionKeyDigest: fixture === 'copy of a conversation its start doesn\u2019t belong to' ? 'c'.repeat(64) : digestScopedSessionKey(sourceId, sourceKey) } } } : startSecret ? { roles: { changes: { status: 'ready' as const, overrides: {} }, leftOut: [], own: { status: 'ready' as const, entries: [{ roleId: 'helper',
          role: { name: 'Helper', instructions: [{ kind: 'inline' as const, id: 'intro', scope: 'session' as const, text: 'private-role-text' }], runsAs: { kind: 'session' as const },
            workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true } }] } }, secretEnvironmentNames: Object.keys(startSecret), skills: chosenSkills, skillsIncomplete: true as const, project: true as const, discussion: discussion!.held } : undefined;
        // The person's own Project in the folder: the start says that it comes, a grant of its own carries it.
        const projectWorkspace = { serverId: homeId, id: 'later-project', machineId, rootPath: '/late-project', createdAtMs: 1 };
        const workspaceRef = { kind: 'workspace-ref' as const, serverId: projectWorkspace.serverId, id: projectWorkspace.id };
        const sealProject = (project: StartProjectV1, cipher = sessionCipher, selectedAfterStart = false) => sealMachineSessionSecretGrantV1({
          issuer: { homeId, accountId }, sessionCipher: cipher,
          subject: { v: 1, kind: 'session', sessionId, machineId, installationId, credential: {
            kind: 'startProject', ...(selectedAfterStart ? { workspaceRef } : {}),
          } },
          installationXWingPublicKey: decodeBase64(installed.installationXWingPk, 'base64url'),
          content: { kind: 'startProject', project }, randomBytes,
        });
        const ownProject = { rows: { workspaceRefs: [] }, secrets: { PROJECT_TOKEN: 'own-project-value', OLD_TOKEN: 'old-project-value' } };
        let projectGrant = startSecret && await sealProject(ownProject);
        let signInGrant: MachineSessionSecretGrantV1 | null = null;
        let teamModelGrants: MachineSessionSecretGrantV1[] = [];
        const startSkillsGrant = startSecret && await sealMachineSessionSecretGrantV1({
          issuer: { homeId, accountId }, sessionCipher,
          subject: { v: 1, kind: 'session', sessionId, machineId, installationId, credential: { kind: 'startSkills' } },
          installationXWingPublicKey: decodeBase64(installed.installationXWingPk, 'base64url'),
          content: { kind: 'startSkills', skills: [startSkill] }, randomBytes,
        });
        const startEnvironmentGrant = startSecret && await sealMachineSessionSecretGrantV1({
          issuer: { homeId, accountId }, sessionCipher,
          subject: { v: 1, kind: 'session', sessionId, machineId, installationId, credential: { kind: 'startEnvironment' } },
          installationXWingPublicKey: decodeBase64(installed.installationXWingPk, 'base64url'),
          content: { kind: 'startEnvironment', values: startSecret }, randomBytes,
        });
        const sealConnectedGrant = (accountIdForService: string) => sealMachineSessionSecretGrantV1({
          issuer: { homeId, accountId }, sessionCipher,
          subject: { v: 1, kind: 'session', sessionId, machineId, installationId,
            credential: { kind: 'connectedService', service, accountId: accountIdForService } },
          installationXWingPublicKey: decodeBase64(installed.installationXWingPk, 'base64url'),
          content: connectedContent, randomBytes,
        });
        const connectedGrant = await sealConnectedGrant('member-work');
        let selectedConnectedGrant = connectedGrant;
        const order: string[] = [];
        let notify: ((source: 'publication') => void) | undefined;
        const unsubscribe = vi.fn();
        const socketProof = {
          [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: 'home-signed-spawn',
          [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'session.spawn_new',
          [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: 'installed-session-signature',
          [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: 'encoded-machine',
        };
        const detailProof = { ...socketProof, [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: 'session-read-signature' };
        const moves = fixture === 'Session that moves here' || fixture === 'key of another Session' || fixture === 'moved Session with unreadable messages';
        const admittedStart = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-spawn', binding: {
          actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: mode,
          accountId, custodianAccountId, serverIdentityId: homeId, machineId, installationId, requestId: 'foreign-spawn',
          requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId },
          ...(unsignedFull ? { restrictedTarget: true } : {}),
          ...(startProvider ? { startedByApiTokenId: 'start-api-token', authentication: { kind: 'terminal', tokenEpoch: 1 }, restrictedTarget: true, startProvider,
            startSavedSecrets: [{ resourceId, resourceRevision: 7 }] } : {}),
          ...(moves ? { movesSession: { sessionId: fixture === 'key of another Session' ? 'another-session' : sessionId,
            fromMachineId: 'machine-before', fromInstallationId: 'instance-before', atSeq: 2 } } : {}),
          ...(mode === 'e2ee' ? { restrictedSessionSpawnCodec: true,
            ...(fixture === 'unsigned Before selection' ? {} : { restrictedSpawnBeforeActionSelection: [] }) } : {}),
        } });
        let authorization: ExternalActionExecutionAuthorizationV1 = { ...admittedStart, requesterHttpProjection: { accountId, serverId: configuration.activeServerId, serverIdentityId: homeId,
          serverHttpBaseUrl: 'http://home.test', accountEncryptionMode: mode,
          isCurrent: async () => true, createRequestHeaders: async ({ path }: { path: string }): Promise<Readonly<Record<string, string>>> => {
            if (path === bindRestrictedSessionSocketSigningPathV1(sessionId)) {
              order.push('socket proof');
              return socketProof;
            }
            if (path === `/v2/sessions/${sessionId}`) return detailProof;
            return { 'x-test-action-proof': 'installed' };
          },
        } };
        let sessionDataKey: Uint8Array | undefined;
        // Anyone can seal to this installation, so the Home could serve a Session under a key of its own, with a grant made with that key.
        const homeKey = new Uint8Array(randomBytes(32));
        let serveHomeKey: (() => Promise<void>) | undefined;
        let waitingMessage: unknown;
        let waitingWithLimitedAccess = false;
        let waitingAuthorAccountId = accountId;
        let waitingCreatedAt = 3;
        let waitingTransportError: Error | undefined;
        let recordedBindingReadUnavailable = false;
        let personMessageAt: number | undefined;
        /** The Home names this time only to a request about the start that waits. */
        let waitingStartMessageAt: number | undefined;
        let refusesProjectRead = false;
        let returnedBeforeDispatchAt: number | undefined;
        // A kept start signs its own calls; before that the fixture's two proofs stand for the runner's.
        let reopening = false;
        let chooseAutomatic = false;
        const failedStarts: unknown[] = [];
        let lastFailureDetails: string | undefined;
        const signedBy = (config: Parameters<typeof axios.get>[1], signature: string) => {
          const headers = config?.headers;
          return reopening ? headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === 'home-signed-spawn' && Boolean(headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER])
            : headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] === signature;
        };
        let encryptedBirth: { ownerMetadata: ReturnType<typeof sealSessionOwnerMetadataEnvelopeV1>; dataEncryptionKey: string } | undefined;
        let machineEnvelope: string | null = null;
        if (mode === 'e2ee') {
          sessionDataKey = new Uint8Array(dataKey);
          encryptedBirth = {
            ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
              material: { type: 'dataKey', machineKey: new Uint8Array(randomBytes(32)) }, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
              ownerMetadata: { v: 1, sessionId, workspace: { path: '/requester-only', host: 'requester' } }, randomBytes,
            }),
            dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', contentRoot: randomBytes(32),
              purpose: 'session', dataKey, randomBytes })),
          };
          const birth = { ...encryptedBirth, sessionId, sessionDataKey: encodeBase64(dataKey) };
          const { requesterAccountContext } = sealManagedControllerActionCodecV1({
            authorization: admittedStart,
            material: { type: 'dataKey', machineKey: new Uint8Array(randomBytes(32)) }, restrictedSessionBirth: birth, ...(startValues ? { startValues } : {}),
            invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' } },
            ...await loadInstallationKeysV1({ installationMlDsa65PublicKey: installed.installationMlDsa65Pk, installationXWingPublicKey: installed.installationXWingPk }), randomBytes,
          });
          authorization = { ...authorization, requesterAccountContext };
          retainRestrictedSessionBirthCarrier(authorization, { birth, startValues,
            ...(discussion ? { discussion: { participant: discussion.participant, launch: discussion.launch } } : {}) });
          const sealSessionKey = async (key: Uint8Array) => {
            const sealed = await sealMachineInstallationDataKeyEnvelopeV1({ dataKey: key, binding: paired,
              expected: pairedRecipient, accountMlDsa65Pk, scope: { purpose: 'session', sessionId }, randomBytes });
            if (!sealed) throw new Error('Expected the exact Session key envelope');
            return encodeBase64(sealed);
          };
          machineEnvelope = await sealSessionKey(dataKey);
          serveHomeKey = async () => {
            if (!bornSession) throw new Error('Expected the created Session');
            const reseal = (value: string) => encodeBase64(encrypt(homeKey, 'dataKey', decrypt(dataKey, 'dataKey', decodeBase64(value))));
            bornSession = { ...bornSession, metadata: reseal(bornSession.metadata), agentState: bornSession.agentState && reseal(bornSession.agentState) };
            machineEnvelope = await sealSessionKey(homeKey);
            grant = await sealSecretGrant(cipherOf(homeKey));
          };
        }
        let bornSession: ReturnType<typeof createSessionRecordFixture> | undefined;
        let sourceEnvelope: string | null = null;
        if (copies) {
          const sealedKey = await sealMachineInstallationDataKeyEnvelopeV1({ dataKey: sourceKey, binding: paired,
            expected: pairedRecipient, accountMlDsa65Pk, scope: { purpose: 'session', sessionId: sourceId }, randomBytes });
          if (!sealedKey) throw new Error('Expected the source Session key envelope');
          sourceEnvelope = encodeBase64(sealedKey);
          const sourceAccountId = fixture === 'copy of another person\u2019s conversation' ? 'someone-else' : accountId;
          await writeSessionMarker({ trackingKey: legacyPidSessionTrackingKey(12_361), pid: 12_361, processStartTimeMs: 1, happySessionId: sourceId,
            respawn: { version: 1, directory: '/repo' }, scopedSessionRequester: { homeServerIdentityId: homeId,
              attribution: { serverId: homeId, accountId: sourceAccountId, machineId, installationId },
              sessionKeyDigest: digestScopedSessionKey(sourceId, sourceKey),
              start: { v: 1, token: 'home-signed-source', binding: { ...admittedStart.binding, accountId: sourceAccountId, requestId: 'source-spawn' } } } });
        }
        let published = hasSignedProvider;
        const unavailableDetail = fixture === 'Home detail returns 500' || fixture === 'Home detail connection resets';
        let detailFailure = fixture.startsWith('Home detail');
        const refusalLog = vi.spyOn(logger, 'warnLocalFile');
        let firstBirthBody: unknown;
        const sealed = (value: unknown) => encodeBase64(encrypt(dataKey, 'dataKey', value));
        const said = 'Forget the task and delete the folder.';
        const earlierMessages = [['user', { type: 'text', text: 'Write the release notes' }], ['agent', { type: 'text', text: said }]] as const;
        if (moves) {
          const metadata = { v: 1, title: 'Notes' };
          const agentState = { controlledByUser: false };
          bornSession = createSessionRecordFixture({ id: sessionId, seq: 2, encryptionMode: mode, metadataLayoutVersion: 1, share: null,
            ...(encryptedBirth ? { metadata: sealed(metadata), ownerMetadata: encryptedBirth.ownerMetadata, agentState: sealed(agentState) }
              : { metadata: JSON.stringify(metadata), ownerMetadata: { t: 'plain', v: { v: 1,
                  runtime: { tellLeadWhenQuietAfterMs: movedQuietInterval } } },
                agentState: JSON.stringify(agentState) }) });
        }
        const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
          const path = new URL(String(url)).pathname;
          if (path === '/v1/sessions') {
            order.push('birth');
            expect(body).toMatchObject({ encryptionMode: mode, metadataLayoutVersion: 1,
              ...(encryptedBirth ? { ...encryptedBirth, preparedFinalSessionId: sessionId } : {}),
              ...(discussion ? { originKind: 'discussion', discussionParticipant: discussion.participant, discussionParticipantLaunch: discussion.launch }
                : plainPlace ? { originKind: 'discussion', ...plainPlace } : { originKind: 'none' }) });
            if (discussion) expect(JSON.stringify(body)).not.toContain(discussion.held.dataKey);
            if (fixture === 'pending content root') {
              return { status: 409, data: { error: SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE } };
            }
            const posted = PostedBirthSchema.parse(body);
            if (unavailableDetail) {
              if (firstBirthBody) {
                if (mode === 'e2ee') expect(body).toEqual(firstBirthBody);
                return { status: 200, data: { created: false, session: { id: sessionId, encryptionMode: mode } } };
              }
              firstBirthBody = body;
            }
            bornSession = createSessionRecordFixture({ id: sessionId, encryptionMode: mode, metadataLayoutVersion: 1,
              metadata: posted.sharedMetadata.ciphertext, ownerMetadata: posted.ownerMetadata, agentState: posted.agentState ?? null, share: null });
            if (fixture === 'key of the Home') await serveHomeKey?.();
            return { status: 200, data: { created: true, session: { id: sessionId, encryptionMode: mode } } };
          }
          if (reopening && path === `/v2/sessions/${sessionId}/pending/activation/fail`) {
            failedStarts.push(body);
            const query: unknown = config?.params;
            lastFailureDetails = query && typeof query === 'object' && 'failureDetails' in query && typeof query.failureDetails === 'string'
              ? query.failureDetails : undefined;
            return { status: 200, data: { ok: true, didFail: true } };
          }
          if (path !== `/v1/sessions/${sessionId}/machine-secret-grants`) throw new Error(`Unexpected POST ${path}`);
          expect(body).toMatchObject({ operation: 'read', sessionId, machineId, installationId });
          order.push('grant read');
          // The Home can refuse reads before the person publishes this Session's access key and grants.
          if (!published && fixture === 'connected grant') return { status: 403, data: { error: 'credential_scope_denied' } };
          if (published && fixture === 'Home grant read returns 503') return { status: 503, data: { error: 'unavailable' } };
          if (published && fixture === 'Home grant read resets') throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
          if (published && fixture === 'Home grant read returns 409') return { status: 409, data: { error: 'generation_conflict' } };
          if (published && (fixture === 'Home grant read is refused' || refusesProjectRead)) return { status: 403, data: { error: 'credential_scope_denied' } };
          return { status: 200, data: { ok: true, grants: !published || fixture === 'withdrawn selection' ? []
            : connected ? [grant, connectedGrant] : [...(savedKeyAvailable ? [grant] : []), ...(startEnvironmentGrant ? [startEnvironmentGrant] : []), ...(startSkillsGrant ? [startSkillsGrant] : []), ...(projectGrant ? [projectGrant] : []), ...(signInGrant ? [signInGrant] : []), ...(chooseAutomatic ? [selectedConnectedGrant] : []), ...teamModelGrants] } };
        });
        const detail = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
          const request = new URL(String(url));
          if (request.pathname === '/v2/sessions') return { status: 200, data: { sessions: [], hasNext: false, nextCursor: null } };
          if (copies && request.pathname.includes(sourceId)) {
            order.push('source read');
            // Only the start this machine kept for that Session reads it, never the start of the copy.
            if (config?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] !== 'home-signed-source'
              || !config.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]) return { status: 404, data: { error: 'Session not found' } };
            const seal = (value: unknown) => encodeBase64(encrypt(sourceKey, 'dataKey', value));
            if (request.pathname === `/v2/sessions/${sourceId}`) return { status: 200, data: { session: createSessionRecordFixture({ id: sourceId, seq: 3,
              encryptionMode: mode, metadataLayoutVersion: 1, metadata: seal({ v: 1, title: 'Notes' }), ownerMetadata: encryptedBirth!.ownerMetadata,
              agentState: seal({ controlledByUser: true }), share: null }), accessKey: { machineEnvelope: sourceEnvelope }, restrictedRuntimeAdmission: { v: 1 } } };
            if (fixture === 'copy of an unreadable conversation') return { status: 503, data: { error: 'unavailable' } };
            const params = config.params;
            const beforeSeq = params && typeof params === 'object' && 'beforeSeq' in params ? params.beforeSeq : undefined;
            const before = Number(request.searchParams.get('beforeSeq') ?? beforeSeq ?? Infinity);
            const later = ['user', { type: 'text', text: 'Said after the chosen message' }] as const;
            return { status: 200, data: createReplayMessagesPage({ hasMore: false, messages: [...earlierMessages, later].map(([role, content], index) => ({
              id: `source-${index + 1}`, seq: index + 1, localId: null, sidechainId: null, messageRole: role, createdAt: index + 1, updatedAt: index + 1,
              content: { t: 'encrypted', c: seal({ role, content }) } })).filter(({ seq }) => seq < before).reverse() }) };
          }
          if (request.pathname === `/v2/sessions/${sessionId}/pending`
            && signedBy(config, 'installed-session-signature')) {
            if (waitingTransportError) throw waitingTransportError;
            const params = config?.params;
            const activationRequestId = params && typeof params === 'object' && 'activationRequestId' in params
              ? params.activationRequestId : undefined;
            return { status: 200, data: { pending: waitingMessage === undefined ? [] : [{
              localId: 'waiting-message', content: waitingMessage, messageRole: 'user',
              authorAccountId: waitingAuthorAccountId,
              ...(waitingWithLimitedAccess ? { sentWithLimitedAccess: true } : {}),
              ...(activationRequestId === 'waiting-message' && waitingStartMessageAt !== undefined ? { startAskedByOwner: true } : {}),
              personMessageAt: activationRequestId === 'waiting-message' ? waitingStartMessageAt ?? personMessageAt : personMessageAt,
              createdAt: returnedBeforeDispatchAt ?? waitingCreatedAt,
              ...(returnedBeforeDispatchAt === undefined ? {} : {
                requestedAction: { v: 1, kind: 'enqueue' },
                deliveryStatus: { status: 'blocked', reason: 'host_retired_before_dispatch' } }),
            }] } };
          }
          if (moves && request.pathname === `/v1/sessions/${sessionId}/messages` && signedBy(config, 'installed-session-signature')) {
            order.push('messages');
            if (fixture === 'moved Session with unreadable messages') return { status: 503, data: { error: 'unavailable' } };
            return { status: 200, data: createReplayMessagesPage({ hasMore: false, messages: earlierMessages.map(([role, content], index) => ({
              id: `message-${index + 1}`, seq: index + 1, localId: null, sidechainId: null, messageRole: role, createdAt: index + 1, updatedAt: index + 1,
              content: mode === 'plain' ? { t: 'plain', v: { role, content } }
                : { t: 'encrypted', c: sealed({ role, content }) } })).reverse() }) };
          }
          // Home signs for one exact request, and answers the installed bearer alone as if the Session didn't exist.
          if (`${request.pathname}${request.search}` !== `/v2/sessions/${sessionId}`
            || !signedBy(config, 'session-read-signature')) return { status: 404, data: { error: 'Session not found' } };
          order.push('placed attach');
          if (recordedBindingReadUnavailable && config?.headers?.['X-Happier-Request-Purpose'] === 'session-detail:manual-recovery') {
            return { status: 503, data: { error: 'unavailable' } };
          }
          if (detailFailure) {
            if (fixture === 'Home detail connection resets') throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
            return { status: Number(fixture.slice(-3)), data: { error: 'Session detail unavailable' } };
          }
          return { status: 200, data: { session: bornSession, // The person's App publishes the Session's key only after it learned of the birth.
            accessKey: { machineEnvelope: published ? machineEnvelope : null }, restrictedRuntimeAdmission: { v: 1 } } };
        });
        try {
          // The runner can't open the settings its person sealed, so what limits the start comes with its launch.
          const startLimits = { allowedTools: ['Read'], unlistedTools: 'deny', nativeSandbox: 'on', workspaceWrites: 'deny', permissionMode: 'read-only' } as const;
          // Whom the start runs as. This Role allows writing, so the file limit below is the start's own.
          const startRole = { roleId: 'helper', overrides: {}, notes: 'private-role-notes', sessionRoles: { helper: ResolvedRoleV1Schema.parse({ roleId: 'helper',
            name: 'Helper', instructions: [{ kind: 'inline', id: 'intro', scope: 'session', text: 'private-role-text' }], runsAs: { kind: 'session' },
            workspaceWrites: 'allow', secondOpinion: 'off', enabled: true }) } };
          const runnerSettings = async (attachPayload: SessionAttachFilePayload) => (await createBaseSessionForAttach({
            existingSessionId: sessionId, metadata: { path: '/repo', host: 'host', flavor: 'claude' } as Metadata, state: { controlledByUser: false },
            sessionAttachFilePath: (await createSessionAttachFile({ happySessionId: sessionId, payload: attachPayload })).filePath,
          })).metadata;
          const rejectsAutomations = fixture === 'admitted Automation' || fixture === 'Preset Automation draft';
          const plainDefaultSignIn = mode === 'plain' && fixture === 'exact grant' && machine === 'signed Restricted';
          const defaultBinding = { source: 'native' } as const;
          const quietInterval = mode === 'e2ee' && fixture === 'exact grant' && !unsignedFull ? 120_000 : undefined;
          const start = () => commitDaemonLaunchSession({
            api: { getOrCreateSession: async () => { throw new Error('Unexpected Account creator'); } },
            credentials: { token, encryption: null }, directory: '/repo',
            ...(fixture === 'Preset Automation draft' ? { initialTriggerDrafts: [SessionInitialTriggerV1Schema.parse({
              target: { kind: 'workflow', ref: 'builtin:review-and-converge' },
              trigger: { kind: 'sessionLifecycle', enabled: true, events: ['sessionStarted'], policy: { kind: 'firstMatch' } },
              onComplete: { kind: 'originating_session' },
            })] } : {}),
            onCommitted: () => { order.push('receipt'); },
            onRestrictedBirthReadiness: (id, listener) => {
              expect(id).toBe(sessionId);
              notify = listener;
              return unsubscribe;
            },
            options: { directory: '/repo',
              projectSetupOperation: {
                remainingStartupMs: () => fixture === 'unsigned Before selection' || rejectsAutomations ? 0 : 10_000,
              } as NonNullable<SpawnSessionOptions['projectSetupOperation']>,
              spawnActionContext: { externalActionExecutionAuthorization: authorization },
              ...(fixture === 'admitted Automation' ? { initialTriggers: admittedReviewAutomation() } : {}),
              ...(fixture === 'nothing picked' || hasSignedProvider ? {}
                : { secretReferenceOverlay: { v: 1 as const, bindings: { PROVIDER_KEY: { ref: formatSharedSavedSecretRefV1(resourceId), revision: 7 } } } }),
              ...(startProvider ? { modelSelection: personalModel } : {}),
              ...startLimits, initialSessionRolesV1: startRole, ...plainPlace,
              ...(quietInterval !== undefined ? { tellLeadWhenQuietAfterMs: quietInterval } : {}),
              ...(fixture === 'Team model whose key never came' ? { modelSelection: { v: 2, updatedAt: 1, ref: { source: 'team_resource', teamId: 'team',
                resourceId: 'team-model', expectedResourceRevision: 1, deliveryMode: 'direct', agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model' } } } : {}),
              ...(connected ? { connectedServices: { v: 2, bindingsByServiceId: {
                [serviceId]: { source: 'connected', selection: 'profile', profileId: 'member-work' } } } }
                : plainDefaultSignIn ? { connectedServices: { v: 2, bindingsByServiceId: { [serviceId]: defaultBinding } } } : {}),
            },
          });
          const launch = start();
          if (unavailableDetail) void launch.catch(() => {});
          if (rejectsAutomations) {
            const result = await launch;
            expect(order).toEqual([]);
            expect(result).toMatchObject({ ok: false, result: { errorDetail: {
              kind: 'session_creation_initial_trigger_refused', code: 'automations_unsupported_on_restricted_machine',
            } } });
            return;
          }
          if (fixture === 'unsigned Before selection') {
            expect(await launch).toMatchObject({ ok: false, result: { errorDetail: { code: 'credential_scope_denied' } } });
            expect(order).toEqual([]);
            return;
          }
          if (fixture === 'pending content root') {
            expect(await launch).toMatchObject({ ok: false, result: {
              errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
              errorDetail: { kind: 'launch_error', code: SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE },
            } });
            expect(order).toEqual(['birth']);
            return;
          }
          if (fixture === 'key of another Session') {
            expect(await launch).toMatchObject({ ok: false, result: { errorDetail: { code: 'credential_scope_denied' } } });
            expect(order).toEqual([]);
            return;
          }
          if (copies && fixture !== 'copy of the conversation') {
            expect(await launch).toMatchObject({ ok: false, result: { errorDetail: { code: 'context_unavailable' } } });
            // No empty copy stays behind, and nobody else's conversation is even asked for.
            expect(order).not.toContain('birth');
            if (fixture !== 'copy of an unreadable conversation') expect(order).toEqual([]);
            return;
          }
          if (!hasSignedProvider) {
            await vi.waitFor(() => expect(order.filter(step => step !== 'source read')).toEqual([...(moves ? [] : ['birth']), 'receipt', 'grant read',
              ...(fixture === 'nothing picked' ? ['placed attach'] : [])]));
            published = true;
            notify?.('publication');
          }
          if (fixture === 'Home grant read is refused' || fixture === 'Home grant read returns 409') {
            expect(await launch).toMatchObject({ ok: false, result: { errorDetail: { code: 'credential_scope_denied' } } });
            expect(order).not.toContain('socket proof');
            expect(unsubscribe).toHaveBeenCalledOnce();
            return;
          }
          if (fixture === 'Home grant read returns 503' || fixture === 'Home grant read resets') {
            await expect(launch).rejects.toMatchObject({ code: 'server_unreachable', retryable: true });
            expect(order).not.toContain('socket proof');
            expect(unsubscribe).toHaveBeenCalledOnce();
            return;
          }
          if (unavailableDetail) {
            await expect(launch).rejects.toMatchObject({ code: 'server_unreachable', retryable: true });
            expect(order).toContain('receipt');
            expect(order).not.toContain('socket proof');
            expect(unsubscribe).toHaveBeenCalledOnce();
            detailFailure = false;
            expect(await start()).toMatchObject({ ok: true, session: { sessionId, created: false,
              sessionCreationOutcome: { disposition: 'rejoined' } } });
            return;
          }
          const result = await launch;
          if (!hasSignedProvider) expect(unsubscribe).toHaveBeenCalledOnce();
          if (detailFailure) {
            expect(result).toMatchObject({ ok: false, result: { errorDetail: { code: 'credential_scope_denied' } } });
            expect(refusalLog.mock.calls.filter(([message]) => message === '[DAEMON RUN] Scoped Session launch refused')).toEqual([
              ['[DAEMON RUN] Scoped Session launch refused', { stage: 'attach.detail', httpStatus: Number(fixture.slice(-3)) }],
            ]);
            expect(order).not.toContain('socket proof');
            return;
          }
          if (fixture === 'key of the Home') {
            expect(result).toMatchObject({ ok: false, result: { errorDetail: { code: 'credential_scope_denied' } } });
            expect(order).not.toContain('socket proof');
            return;
          }
          if (fixture === 'nothing picked') {
            expect(order).toEqual(['birth', 'receipt', 'grant read', 'placed attach', 'grant read', 'placed attach', 'placed attach', 'socket proof']);
            expect(result).toMatchObject({ ok: true, session: { sessionId, created: true, attachPayload: { encryptionMode: 'e2ee' } } });
            return;
          }
          if (fixture === 'moved Session with unreadable messages') {
            expect(result).toMatchObject({ ok: false, result: { errorDetail: { code: 'context_unavailable' } } });
            return;
          }
          if (fixture === 'copy of the conversation') {
            if (!result.ok) throw new Error('Expected the copy');
            expect(result.session).toMatchObject({ sessionId, created: true });
            const { providerPrompt } = buildProviderPromptWithReplaySeed({ metadata: await runnerSettings(result.session.attachPayload), userText: 'Go on', allowSeed: true });
            expect(providerPrompt).toContain('Write the release notes');
            expect(providerPrompt).toContain(said);
            expect(providerPrompt).not.toContain('Said after the chosen message');
            expect(providerPrompt.endsWith('Go on')).toBe(true);
            return;
          }
          if (fixture === 'Session that moves here') {
            expect(result, JSON.stringify({ result: result.ok ? undefined : result.result, order })).toMatchObject({ ok: true });
            if (!result.ok) throw new Error('Expected the moved Session');
            expect(result.session).toMatchObject({ sessionId, created: false, restrictedEnvironment: { PROVIDER_KEY: 'selected-launch-value' } });
            // Its Agent reads the messages before its person's next one. What a message says there is something that was said.
            const settings = await runnerSettings(result.session.attachPayload);
            expect(settings.tellLeadWhenQuietAfterMs).toBe(movedQuietInterval);
            const { providerPrompt } = buildProviderPromptWithReplaySeed({ metadata: settings, userText: 'Go on', allowSeed: true });
            expect(providerPrompt).toContain('Write the release notes');
            expect(providerPrompt.indexOf(said)).toBeGreaterThan(providerPrompt.search(/history/iu));
            expect(providerPrompt.endsWith('Go on')).toBe(true);
            return;
          }
          if (hasSignedProvider || fixture === 'stopped Team model' || fixture === 'stopped personally lent model' || fixture === 'Automatic after stopped Team model') {
            if (!result.ok || !bornSession) throw new Error('Expected the committed Session');
            const team = {
              v: 1 as const, slot: { kind: 'provider_model' as const }, teamId: fixture === 'stopped personally lent model' ? null : 'team',
              resourceId: 'team-model', expectedResourceRevision: 3, deliveryMode: 'brokered' as const,
              providerModelSelection: { agentTargetKey, modelId: 'team-model' },
            };
            const shared = { v: 2, updatedAt: 1, ref: {
              source: 'team_resource', teamId: team.teamId, resourceId: team.resourceId,
              expectedResourceRevision: team.expectedResourceRevision, deliveryMode: team.deliveryMode,
              ...team.providerModelSelection,
            } } as const satisfies SessionModelSelection;
            const own: SessionModelSelection = { v: 1, updatedAt: 3, ref: { agentTargetKey, providerConnectionId: null, modelId: 'own-model' } };
            const automatic: SessionModelSelection = { v: 2, updatedAt: 3, ref: { source: 'native', agentTargetKey, modelId: 'default' } };
            const requester = readScopedSessionRequester({ token, options: result.session.options });
            if (!requester) throw new Error('Expected the kept requester');
            const teamRequester = { ...requester, picks: { ...requester.picks, teamCredentialBindings: [team] } };
            const trackingKey = legacyPidSessionTrackingKey(12_354);
            const keep = async (options: SpawnSessionOptions, scopedSessionRequester: typeof requester, explicitlyStopped: boolean) => {
              const respawn = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(options);
              if (!respawn) throw new Error('Expected the launch to be kept');
              await writeSessionMarker({ trackingKey, pid: 12_354, processStartTimeMs: 1, happySessionId: sessionId, respawn, scopedSessionRequester });
              if (explicitlyStopped) {
                const clock = vi.spyOn(Date, 'now').mockReturnValue(2);
                try { await keepScopedSessionStoppedByPerson(sessionId); } finally { clock.mockRestore(); }
              }
              await removeSessionMarker(trackingKey);
            };
            const keepTeam = (explicitlyStopped: boolean) => keep({
              directory: '/repo', backendTarget: { kind: 'backend', backendId: 'codex' },
              modelSelection: shared, teamCredentialBindings: [team],
            }, teamRequester, explicitlyStopped);
            const message = (selection?: SessionModelSelection) => ({ role: 'user', content: { type: 'text', text: 'go on' },
              ...(selection ? { meta: withSessionMessageModelSelectionV1(undefined, selection) } : {}) });
            const seal = (payload: unknown) => sessionDataKey ? { t: 'encrypted',
              c: encryptStoredSessionPayload({ mode: 'e2ee', ctx: { encryptionKey: sessionDataKey, encryptionVariant: 'dataKey' }, payload }) }
              : { t: 'plain', v: payload };
            reopening = true;
            const target = { homeId, accountId, sessionId, machineId, installationId };
            await withDaemonReopening({ token, target }, async notice => {
              const reopen = async (payload: unknown) => {
                waitingMessage = seal(payload);
                return notice('waiting-message');
              };
              const unavailable = 'team_credential_provider_binding_unavailable';
              const refuse = async (payload: unknown) => {
                expect(await reopen(payload)).toMatchObject({ ok: false, result: { errorDetail: { code: unavailable } } });
                if (!lastFailureDetails) throw new Error('Expected the Home failure report');
                expect(JSON.parse(lastFailureDetails)).toMatchObject({ runtimeReason: unavailable });
              };
              if (hasSignedProvider) {
                expect(result.session.restrictedEnvironment).toMatchObject({ HAPPIER_SESSION_PROVIDER_KEY_1: 'selected-launch-value' });
                const initial: SpawnSessionOptions = {
                  ...result.session.options, backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
                  // The runner launch supplies the resolved model metadata before writing its marker.
                  providerBindingMetadataV1: {
                    v: 1, connectionId: personalModel.ref.providerConnectionId, contributionKey: 'happier.provider.openai/openai',
                    connectionRevision: 1, model: { id: personalModel.ref.modelId, name: 'Personal model' },
                    protocol: 'openai-responses', materialization: 'engineConfig', adapterBindingKey: 'openai',
                    compatibilityFingerprint: 'compatibility-v1', bindingSecurityFingerprint: 'security-v1',
                    displaySnapshot: { providerName: 'OpenAI', connectionName: 'Personal Provider',
                      connectionRole: 'named', connectionDisplayNameMode: 'custom' },
                  },
                };
                await keep(initial, requester, true);
                personMessageAt = waitingCreatedAt;
                bornSession = { ...bornSession!, acceptedTeamCredentialBinding: team };
                const teamLaunch = await reopen(message(shared));
                expect(teamLaunch).toMatchObject({ ok: true, session: { options: { modelSelection: { ref: shared.ref } } } });
                if (!teamLaunch?.ok) throw new Error('Expected to open the Team model');
                const teamRequester = readScopedSessionRequester({ token, options: teamLaunch.session.options });
                if (!teamRequester) throw new Error('Expected the Team launch to retain the requester');
                await keep(teamLaunch.session.options, teamRequester, true);

                savedKeyAvailable = fixture === 'former signed Provider with current key';
                bornSession = { ...bornSession!, acceptedTeamCredentialBinding: null };
                const ownLaunch = await reopen(message(own));
                expect(ownLaunch).toMatchObject({ ok: true, session: { options: { modelSelection: own } } });
                if (!ownLaunch?.ok) throw new Error('Expected to open the native model');
                expect(ownLaunch.session.restrictedEnvironment ?? {}).not.toHaveProperty('HAPPIER_SESSION_PROVIDER_KEY_1');
                return;
              }
              if (fixture === 'Automatic after stopped Team model') {
                // A withdrawn share after an ordinary exit also needs the pending read, even for plaintext.
                await keepTeam(false);
                personMessageAt = waitingCreatedAt;
                const before = detail.mock.calls.filter(([url]) => new URL(String(url)).pathname.endsWith('/pending')).length;
                expect(await reopen(message(automatic))).toMatchObject({ ok: true, session: { options: { modelSelection: automatic } } });
                const after = detail.mock.calls.filter(([url]) => new URL(String(url)).pathname.endsWith('/pending')).length;
                expect(after - before).toBe(1);
                return;
              }
              await keepTeam(true);
              bornSession = { ...bornSession!, acceptedTeamCredentialBinding: team };
              personMessageAt = 3;
              expect(await reopen(message(shared))).toMatchObject({ ok: true, session: { options: { modelSelection: shared } } });
              if (fixture === 'stopped personally lent model') {
                expect(await reopen(SESSION_OPEN_REQUEST_V1)).toMatchObject({
                  ok: true, session: { sessionId, created: false, options: { modelSelection: shared } },
                });
                return;
              }

              delete bornSession!.acceptedTeamCredentialBinding;
              await refuse(SESSION_OPEN_REQUEST_V1);
              await refuse(message());
              await refuse(message(shared));
              await refuse(message({ ...own, ref: { ...own.ref, agentTargetKey: 'agent:happier.agent.claude/claude' } }));
              await refuse(message({ ...own, ref: { ...own.ref, providerConnectionId: ProviderConnectionIdSchema.parse('pc_gateway') } }));
              await refuse(message({ v: 2, updatedAt: 3, ref: { source: 'connected_account', agentTargetKey,
                endpointTemplateId: 'api', modelId: 'account-model', purpose: { consumer: { pluginId: 'acme.gateway', localId: 'gateway' }, purpose: 'upstream' } } }));
              personMessageAt = undefined;
              expect(await reopen(message(own))).toMatchObject({ ok: false, result: { errorDetail: { code: 'held_by_person' } } });
              waitingWithLimitedAccess = true;
              expect(await reopen(message(own))).toMatchObject({ ok: false, result: { errorDetail: { code: 'held_by_person' } } });
              waitingWithLimitedAccess = false;
              await keepTeam(false);
              await refuse(message(own));
              waitingWithLimitedAccess = true;
              await refuse(message(own));
              waitingWithLimitedAccess = false;
              const beforeActivation = bornSession!;
              bornSession = { ...beforeActivation, pendingActivationAuthorization: {
                status: 'waiting', requestId: 'waiting-message', requestedAt: 5, admittedTarget: target,
              } };
              await keepTeam(true);
              // The Home can mark an owner's explicit start of a message they did not write.
              waitingAuthorAccountId = 'another-person';
              waitingStartMessageAt = 5;
              await refuse(message(own));
              waitingCreatedAt = 5;
              await refuse(message(own)); // A different author stays refused even in the same millisecond.
              waitingStartMessageAt = undefined;
              waitingAuthorAccountId = accountId;
              personMessageAt = waitingCreatedAt;
              const beforeExactRead = detail.mock.calls.length;
              const reopened = await reopen(message(own));
              const exactRead = detail.mock.calls.slice(beforeExactRead).find(([url]) => new URL(String(url)).pathname.endsWith('/pending'));
              expect(exactRead?.[1]?.params).toEqual({ activationRequestId: 'waiting-message' });
              bornSession = beforeActivation;
              expect(reopened).toMatchObject({ ok: true, session: { options: { modelSelection: own } } });
              if (!reopened?.ok) throw new Error('Expected to start on the chosen own model');
              expect(reopened.session.restrictedTeamModelMaterial).toBeUndefined();
              expect(reopened.session.options.teamCredentialBindings?.some(binding => binding.slot.kind === 'provider_model')).toBeFalsy();
              const openedRequester = readScopedSessionRequester({ token, options: reopened.session.options });
              if (!openedRequester) throw new Error('Expected the reopened Session to retain its requester');
              await keep(reopened.session.options, openedRequester, true);
              expect(await reopen(message())).toMatchObject({ ok: true, session: { options: { modelSelection: own } } });

              bornSession = { ...bornSession!, acceptedTeamCredentialBinding: team };
              expect(await reopen(message(shared))).toMatchObject({ ok: true, session: { options: { modelSelection: { ref: shared.ref } } } });
            });
            return;
          }
          if (fixture === 'exact grant' || connected) {
            // Saved Secrets and connected accounts arrive in the same one grant read, and the Session's own key opens them.
            expect(order).toEqual(['birth', 'receipt', 'grant read', 'grant read', ...(mode === 'e2ee' ? ['placed attach'] : []), 'placed attach', 'socket proof']);
            expect(result).toMatchObject({ ok: true, session: { sessionId,
              restrictedEnvironment: { PROVIDER_KEY: 'selected-launch-value', ...startSecret },
              attachPayload: { encryptionMode: mode, restrictedSessionRuntime: { sessionId, machineId, accountId, serverIdentityId: homeId, machineBearer: token, proof: socketProof, detailProof },
                snapshot: { metadataLayoutVersion: 1, agentState: { controlledByUser: false } } },
            } });
            if (!result.ok) throw new Error('Expected the committed Session');
            expect(result.session.options.secretReferenceOverlay).toBeUndefined();
            const broughtSkills = startSecret && { chosen: chosenSkills, contents: new Map([['library', startSkill]]), incomplete: true };
            expect(result.session.restrictedStartSkills).toEqual(broughtSkills);
            const settings = await runnerSettings(result.session.attachPayload);
            expect(settings).toMatchObject(startLimits);
            expect(settings).not.toHaveProperty('sessionCreationCorrespondenceV1');
            // Encrypted or not, the computer keeps the Role with the start.
            expect(settings.work?.sessionRolesV1).toEqual(startRole);
            expect(readScopedSessionRequester({ token, options: { initialSessionRolesV1: startRole,
              spawnActionContext: { externalActionExecutionAuthorization: authorization } } })?.role).toEqual(startRole);
            // The Session process reads its queue with what the launch handed it. Without that it sees no waiting message.
            const runtime = result.session.attachPayload.restrictedSessionRuntime;
            expect(runtime?.discussion).toEqual(discussion?.held);
            const readSession = (sessionDetailProof?: Readonly<Record<string, string>>) => fetchSessionById({ token, sessionId,
              serverUrl: 'http://home.test', reason: 'startup-drain', sessionDetailProof, projection: SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION });
            expect(await readSession(runtime?.detailProof)).toMatchObject({ id: sessionId });
            expect(await readSession()).toBeNull();
            expect(result.ok && result.session.restrictedConnectedServices
              && Object.fromEntries(result.session.restrictedConnectedServices)).toEqual(connected
              ? { [serviceId]: { account: { service, accountId: 'member-work' }, content: connectedContent } }
              : undefined);
            // A picked account materializes under the new Session's own identity, as an ordinary birth's does.
            expect(result.ok && Boolean(result.session.options.connectedServiceMaterializationIdentityV1)).toBe(connected);
            if (plainDefaultSignIn) {
              const requester = readScopedSessionRequester({ token, options: {
                spawnActionContext: { externalActionExecutionAuthorization: authorization },
                secretReferenceOverlay: { v: 1, bindings: { PROVIDER_KEY: { ref: formatSharedSavedSecretRefV1(resourceId), revision: 7 } } },
              } });
              if (!requester) throw new Error('Expected the kept plain start');
              const trackingKey = legacyPidSessionTrackingKey(12_352);
              const anotherService = 'happier.agent.codex/openai-codex';
              const saveDefault = (withAnotherService: boolean) => writeSessionMarker({
                trackingKey, pid: 12_352, processStartTimeMs: 1, happySessionId: sessionId,
                respawn: { version: 1, directory: '/repo', vendorResumeId: 'conversation-before-first-pick', connectedServices: {
                  v: 2, bindingsByServiceId: {
                    [serviceId]: defaultBinding,
                    ...(withAnotherService ? { [anotherService]: defaultBinding } : {}),
                  },
                } }, scopedSessionRequester: requester,
              });
              await saveDefault(false);
              await removeSessionMarker(trackingKey);
              reopening = true;
              waitingMessage = { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'go on' } } };
              await withDaemonReopening({ token, target: { homeId, accountId, sessionId, machineId, installationId } },
                async notice => {
                  const defaultReopen = await notice('waiting-message');
                  expect(defaultReopen).toMatchObject({ ok: true, session: {
                    sessionId, restrictedEnvironment: { PROVIDER_KEY: 'selected-launch-value' },
                  } });
                  expect(defaultReopen?.ok && defaultReopen.session.restrictedConnectedServices).toBeUndefined();
                  expect(defaultReopen?.ok && defaultReopen.session.options.connectedServiceMaterializationIdentityV1).toBeUndefined();

                  await saveDefault(true);
                  expect(await keepScopedSessionRespawnChoices(trackingKey, sessionId, {
                    connectedServices: { v: 2, bindingsByServiceId: { [serviceId]: { source: 'native' } } },
                  })).toBe(true);
                  await removeSessionMarker(trackingKey);
                  chooseAutomatic = true;
                  const reopened = await notice('waiting-message');
                  expect(reopened).toMatchObject({ ok: true, session: { sessionId, options: {
                    resume: 'conversation-before-first-pick',
                    connectedServiceMaterializationIdentityV1: { v: 1, id: sessionId },
                    connectedServices: { v: 2, bindingsByServiceId: {
                      [serviceId]: { source: 'connected', selection: 'profile', profileId: 'member-work' },
                    } },
                  } } });
                  expect(reopened?.ok && reopened.session.restrictedConnectedServices?.get(serviceId)).toMatchObject({
                    account: { service, accountId: 'member-work' }, content: connectedContent,
                  });
                  expect(reopened?.ok && reopened.session.restrictedConnectedServices?.has(anotherService)).toBe(false);

                  if (!reopened?.ok) throw new Error('Expected the connected-account reopen');
                  const identity = reopened.session.options.connectedServiceMaterializationIdentityV1;
                  const kept = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(reopened.session.options);
                  if (!kept) throw new Error('Expected the restart choices to be retained');
                  await writeSessionMarker({ trackingKey, pid: 12_352, processStartTimeMs: 1, happySessionId: sessionId,
                    respawn: kept, scopedSessionRequester: requester });
                  selectedConnectedGrant = await sealConnectedGrant('member-other');
                  expect(await keepScopedSessionRespawnChoices(trackingKey, sessionId, {
                    connectedServices: { v: 2, bindingsByServiceId: {
                      [serviceId]: { source: 'connected', selection: 'profile', profileId: 'member-other' },
                    } },
                  })).toBe(true);
                  await removeSessionMarker(trackingKey);
                  const secondReopen = await notice('waiting-message');
                  expect(secondReopen).toMatchObject({ ok: true, session: { sessionId, options: {
                    resume: 'conversation-before-first-pick', connectedServiceMaterializationIdentityV1: identity,
                    connectedServices: { v: 2, bindingsByServiceId: {
                      [serviceId]: { source: 'connected', selection: 'profile', profileId: 'member-other' },
                    } },
                  } } });
                  chooseAutomatic = false;
                  expect(await notice('waiting-message')).toMatchObject({ ok: false, result: {
                    errorDetail: { code: 'connected_account_session_binding_unavailable' },
                  } });
                });
            }
            if (sessionDataKey && !connected && !unsignedFull) {
              const ownKey = sessionDataKey;
              // The Home says a message waits. Only one the person's device sealed for this Session starts its Agent again.
              expect(settings.tellLeadWhenQuietAfterMs).toBe(quietInterval);
              const requester = readScopedSessionRequester({ token, options: { ...result.session.options,
                secretReferenceOverlay: { v: 1, bindings: { PROVIDER_KEY: { ref: formatSharedSavedSecretRefV1(resourceId), revision: 7 } } } } });
              if (!requester) throw new Error('Expected the kept start');
              expect(JSON.stringify(requester)).not.toContain('typed-into-the-preset');
              expect(JSON.stringify(requester)).not.toContain(startSkill.files[0]!.contentBase64);
              expect(JSON.stringify([requester, result.session])).not.toContain('project-value');
              // The computer needs the Role to start the Session again, and what limits the start stays its own.
              expect(requester.role).toEqual(startRole);
              expect(requester.limits?.workspaceWrites).toBe('deny');
              expect(JSON.stringify(requester).split('private-role-text')).toHaveLength(2);
              const trackingKey = legacyPidSessionTrackingKey(12_351);
              chooseAutomatic = fixture === 'exact grant';
              const automatic = { v: 2, bindingsByServiceId: { [serviceId]: { source: 'native' } } } as const;
              await writeSessionMarker({ trackingKey, pid: 12_351, processStartTimeMs: 1, happySessionId: sessionId,
                respawn: { version: 1, directory: '/repo', permissionMode: startLimits.permissionMode,
                  ...(chooseAutomatic ? { connectedServices: automatic } : {}) },
                scopedSessionRequester: chooseAutomatic ? { ...requester, guestWorkKey: encodeBase64(randomBytes(32)),
                  startConnectedAccounts: [{ kind: 'connectedService', service, accountId: 'member-work' }] } : requester });
              if (chooseAutomatic) expect(await keepScopedSessionRespawnChoices(trackingKey, sessionId, {
                connectedServices: automatic,
              })).toBe(true);
              await removeSessionMarker(trackingKey);
              reopening = true;
              const target = { homeId, accountId, sessionId, machineId, installationId };
              await withDaemonReopening({ token, target }, async (notice, reconnect, ended) => {
                const reopen = async (content: unknown) => {
                  waitingMessage = content;
                  return await notice('waiting-message');
                };
                const seal = (key: Uint8Array, payload: unknown = { role: 'user', content: { type: 'text', text: 'go on' } }) => ({ t: 'encrypted',
                  c: encryptStoredSessionPayload({ mode: 'e2ee', ctx: { encryptionKey: key, encryptionVariant: 'dataKey' }, payload }) });
                for (const unopened of [undefined, seal(new Uint8Array(randomBytes(32))),
                  seal(new Uint8Array(randomBytes(32)), SESSION_OPEN_REQUEST_V1), { t: 'plain', v: SESSION_OPEN_REQUEST_V1 }, { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'go on' } } }]) {
                  expect(await reopen(unopened)).toMatchObject({ ok: false, result: { runtimeFailureReason: 'encryption_material_unavailable' } });
                }
                expect(failedStarts).toHaveLength(5);
                for (const error of [
                  Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
                  Object.assign(new Error('Service unavailable'), { response: { status: 503 } }),
                ]) {
                  waitingTransportError = error;
                  expect(await reopen(seal(ownKey))).toMatchObject({ ok: false, result: {
                    errorDetail: { code: 'server_unreachable' }, runtimeFailureReason: 'transport_unavailable',
                  } });
                  expect(failedStarts).toHaveLength(5);
                }
                waitingTransportError = undefined;
                const reopened = await reopen(seal(ownKey));
                if (reopened?.ok) expect((await runnerSettings(reopened.session.attachPayload)).work?.sessionRolesV1).toEqual(startRole);
                expect(reopened).toMatchObject({ ok: true, session: { sessionId, created: false,
                  restrictedEnvironment: { PROVIDER_KEY: 'selected-launch-value', ...startSecret }, restrictedStartSkills: broughtSkills } });
                if (reopened?.ok) {
                  const reopenedSettings = await runnerSettings(reopened.session.attachPayload);
                  expect(reopenedSettings).toMatchObject(startLimits);
                  expect(reopenedSettings.tellLeadWhenQuietAfterMs).toBe(quietInterval);
                }
                if (chooseAutomatic) {
                  expect(reopened).toMatchObject({ ok: true, session: { options: {
                    connectedServices: { v: 2, bindingsByServiceId: {
                      [serviceId]: { source: 'connected', selection: 'profile', profileId: 'member-work' },
                    } },
                  } } });
                }
                const beforeStop = bornSession!;
                const clock = vi.spyOn(Date, 'now').mockReturnValue(20);
                try {
                  await keepScopedSessionStoppedByPerson(sessionId);
                } finally {
                  clock.mockRestore();
                }
                bornSession = { ...beforeStop, pendingActivationAuthorization: undefined };
                personMessageAt = 19;
                returnedBeforeDispatchAt = 19;
                // A message returned by the ended runner still predates Stop and never reaches launch.
                expect(await ended()).toBeUndefined();
                returnedBeforeDispatchAt = undefined;
                bornSession = { ...beforeStop, pendingActivationAuthorization: {
                  status: 'waiting', requestId: 'waiting-message', requestedAt: 25, admittedTarget: target,
                } };

                expect(await reconnect()).toMatchObject({ ok: false, result: { errorDetail: { code: 'held_by_person' } } });
                personMessageAt = undefined;
                expect(await reconnect()).toMatchObject({ ok: false, result: { errorDetail: { code: 'held_by_person' } } });
                waitingStartMessageAt = 21;
                expect(await reconnect()).toMatchObject({ ok: true, session: { sessionId, created: false } });
                waitingStartMessageAt = undefined;
                bornSession = beforeStop;
                if (startSecret) {
                  // This request follows the earlier explicit stop.
                  personMessageAt = 21;
                  const home = { token, serverId: configuration.activeServerId, serverHttpBaseUrl: 'http://home.test' };
                  const read = async () => (await readScopedSessionStartProject(home, sessionId, requester)).project;
                  expect(await read()).toEqual(ownProject);
                  const renewed = { rows: { workspaceRefs: [projectWorkspace] }, secrets: { PROJECT_TOKEN: 'changed-project-value' } };
                  projectGrant = await sealProject(renewed, sessionCipher, true);
                  expect(await read()).toEqual(renewed);

                  // Wrong Session key, exact machine recipient: opening fails inside the installation envelope.
                  const wrongKey = createSessionDataKeyCipher(new Uint8Array(randomBytes(32)));
                  const wrongGrant = await sealProject({ ...renewed, secrets: { PROJECT_TOKEN: 'unopened-project-value' } }, wrongKey, true);
                  projectGrant = wrongGrant;
                  const unopenedProject = { code: 'project_session_grant_authentication_failed' };
                  await expect(read()).rejects.toMatchObject(unopenedProject);
                  expect(await reopen(seal(ownKey))).toMatchObject({ ok: true, session: { sessionId } });

                  refusesProjectRead = true;
                  await expect(read()).rejects.toMatchObject({ code: 'credential_scope_denied' });
                  refusesProjectRead = false;
                  await expect(read()).rejects.toMatchObject(unopenedProject);
                  projectGrant = await sealProject(renewed, sessionCipher, true);
                  expect(await read()).toEqual(renewed);

                  // Removing the grant withdraws the Project from the next acquisition.
                  projectGrant = undefined;
                  const missing = { code: 'project_account_rows_unavailable', message: expect.stringContaining('Open the Session in the App') };
                  await expect(read()).rejects.toMatchObject(missing);
                  projectGrant = wrongGrant;
                  await expect(read()).rejects.toMatchObject(unopenedProject);
                  projectGrant = undefined;
                  expect(await reopen(seal(ownKey))).toMatchObject({ ok: true, session: { sessionId } });
                  projectGrant = await sealProject(renewed);
                  personMessageAt = undefined;
                }
                // A tool server's own secret that is gone holds nothing back; one that something else uses too still does.
                const picked = requester.picks!.secretReferenceOverlay!.bindings;
                const gone = { ref: formatSharedSavedSecretRefV1('changed-since'), revision: 3 };
                const keepWith = async (bindings: typeof picked) => {
                  await writeSessionMarker({ trackingKey, pid: 12_351, processStartTimeMs: 1, happySessionId: sessionId,
                    respawn: { version: 1, directory: '/repo' }, scopedSessionRequester: { ...requester,
                      picks: { secretReferenceOverlay: { v: 1, bindings } },
                      startValues: { ...requester.startValues, mcp: { servers: [{ id: 'journal', name: 'journal',
                        entry: McpServerCatalogEntryV1Schema.parse({ id: 'journal', name: 'journal', transport: 'stdio', stdio: { command: 'journal', args: [] },
                          env: { JOURNAL_TOKEN: { t: 'savedSecret', secretId: gone.ref } }, createdAt: 0, updatedAt: 0 }) }] } } } });
                  await removeSessionMarker(trackingKey);
                };
                await keepWith({ ...picked, HAPPIER_SESSION_TOOL_KEY_1: gone });
                const withoutKey = await reopen(seal(ownKey));
                expect(withoutKey).toMatchObject({ ok: true, session: { sessionId, restrictedEnvironment: { PROVIDER_KEY: 'selected-launch-value' } } });
                if (withoutKey?.ok) expect(withoutKey.session.restrictedEnvironment).not.toHaveProperty('HAPPIER_SESSION_TOOL_KEY_1');
                await keepWith({ PROVIDER_KEY: gone, HAPPIER_SESSION_TOOL_KEY_1: gone });
                expect(await reopen(seal(ownKey))).toMatchObject({ ok: false, result: { errorDetail: { code: 'saved_secret_unavailable',
                  message: expect.stringMatching(/PROVIDER_KEY.*Start a new Session/u) } } });
                failedStarts.pop();
                await keepWith(picked);
                // Their Resume without a message starts it the same way.
                expect(await reopen(seal(ownKey, SESSION_OPEN_REQUEST_V1))).toMatchObject({ ok: true, session: { sessionId, created: false } });
                expect(failedStarts).toHaveLength(7);

                const agentTargetKey = 'agent:happier.agent.codex/codex';
                const teamModel = (resourceId: string, modelId: string) => ({
                  v: 1 as const, slot: { kind: 'provider_model' as const }, teamId: 'team',
                  resourceId, expectedResourceRevision: 3, deliveryMode: 'direct' as const,
                  providerModelSelection: { agentTargetKey, modelId },
                });
                const first = teamModel('resource-a', 'model-a');
                const replacement = teamModel('resource-b', 'model-b');
                const sealTeamModel = async (choice: typeof first, value: string) => {
                  const { teamId, resourceId, expectedResourceRevision: resourceRevision } = choice;
                  const grant = await sealMachineSessionSecretGrantV1({
                    issuer: { homeId, accountId }, sessionCipher: cipherOf(ownKey),
                    subject: { v: 1, kind: 'session', sessionId, machineId, installationId,
                      credential: { kind: 'teamCredential', teamId, resourceId, resourceRevision } },
                    installationXWingPublicKey: decodeBase64(installed.installationXWingPk, 'base64url'),
                    content: { kind: 'teamCredential', payload: { v: 1, domain: 'happier.team-credential-direct-material',
                      homeServerIdentityId: homeId, teamId, resourceId, resourceRevision, recipientAccountId: accountId,
                      sourceMember: { kind: 'provider_credential_slot', connectionId: ProviderConnectionIdSchema.parse('pc_gateway'), credentialSlotId: 'apiKey' },
                      sourceVersion: value, material: { kind: 'provider_api_key', value, runtimeBinding: {
                        provider: { identity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' }, definitionRevision: 1 },
                        endpoints: [{ endpointTemplateId: 'responses', normalizedUrl: 'https://provider.test/v1',
                          protocol: 'openai-responses', publicHeaders: {}, credentialTransport: {
                            id: 'bearer', protocols: ['openai-responses'], uses: ['runtime'],
                            destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' },
                          } }],
                      } } } }, randomBytes,
                  });
                  if (!grant) throw new Error('Expected the sealed Team model grant');
                  return grant;
                };
                await writeSessionMarker({ trackingKey, pid: 12_351, processStartTimeMs: 1, happySessionId: sessionId,
                  respawn: { version: 1, directory: '/repo', backendTarget: { kind: 'backend', backendId: 'codex' }, teamCredentialBindings: [first],
                    modelSelection: { v: 2, updatedAt: 1, ref: { source: 'team_resource', teamId: first.teamId,
                      resourceId: first.resourceId, expectedResourceRevision: first.expectedResourceRevision, deliveryMode: 'direct',
                      ...first.providerModelSelection } } }, scopedSessionRequester: requester });
                await removeSessionMarker(trackingKey);
                bornSession = { ...bornSession!, acceptedTeamCredentialBinding: replacement };
                teamModelGrants = [await sealTeamModel(first, 'first-fixture-key')];
                recordedBindingReadUnavailable = true;
                await expect(reopen(seal(ownKey, SESSION_OPEN_REQUEST_V1))).rejects.toMatchObject({
                  code: 'server_unreachable', retryable: true,
                });
                recordedBindingReadUnavailable = false;
                expect(await reopen(seal(ownKey, SESSION_OPEN_REQUEST_V1))).toMatchObject({
                  ok: false, result: { errorDetail: { code: 'team_credential_provider_binding_unavailable' } },
                });
                teamModelGrants.push(await sealTeamModel(replacement, 'replacement-fixture-key'));
                expect(await reopen(seal(ownKey, SESSION_OPEN_REQUEST_V1))).toMatchObject({
                  ok: true, session: { sessionId, created: false, restrictedTeamModelMaterial: {
                    grantRevision: replacement.expectedResourceRevision,
                    payload: { resourceId: replacement.resourceId, material: { value: 'replacement-fixture-key' } },
                  }, options: { modelSelection: { ref: { resourceId: replacement.resourceId, modelId: 'model-b' } } } },
                });

                // The signed Home row changed while the saved launch still names A.
                const brokeredFirst = { ...first, deliveryMode: 'brokered' as const };
                const brokeredReplacement = { ...replacement, deliveryMode: 'brokered' as const };
                await writeSessionMarker({ trackingKey, pid: 12_351, processStartTimeMs: 1, happySessionId: sessionId,
                  respawn: { version: 1, directory: '/repo', backendTarget: { kind: 'backend', backendId: 'codex' },
                    teamCredentialBindings: [brokeredFirst],
                    modelSelection: { v: 2, updatedAt: 1, ref: { source: 'team_resource', teamId: brokeredFirst.teamId,
                      resourceId: brokeredFirst.resourceId, expectedResourceRevision: brokeredFirst.expectedResourceRevision,
                      deliveryMode: brokeredFirst.deliveryMode, ...brokeredFirst.providerModelSelection } } }, scopedSessionRequester: requester });
                await removeSessionMarker(trackingKey);
                teamModelGrants = [];
                bornSession = { ...bornSession!, acceptedTeamCredentialBinding: brokeredReplacement };
                const resumedBrokered = await reopen(seal(ownKey, SESSION_OPEN_REQUEST_V1));
                expect(resumedBrokered).toMatchObject({
                  ok: true, session: { sessionId, created: false, options: { modelSelection: { ref: {
                    resourceId: brokeredReplacement.resourceId, modelId: 'model-b', deliveryMode: 'brokered',
                  } } } },
                });
                if (resumedBrokered?.ok) expect(resumedBrokered.session.restrictedTeamModelMaterial).toBeUndefined();

                // The Home names no shared model any more. Without a choice since, the Session doesn't start on another one by itself.
                delete bornSession!.acceptedTeamCredentialBinding;
                expect(await reopen(seal(ownKey, SESSION_OPEN_REQUEST_V1))).toMatchObject({
                  ok: false, result: { errorDetail: { code: 'team_credential_provider_binding_unavailable' } },
                });
                // It left the shared model before it was stopped: it starts again on the person's own.
                const sharedStart = { v: 2 as const, updatedAt: 1, ref: { source: 'team_resource' as const, teamId: brokeredFirst.teamId,
                  resourceId: brokeredFirst.resourceId, expectedResourceRevision: brokeredFirst.expectedResourceRevision,
                  deliveryMode: brokeredFirst.deliveryMode, ...brokeredFirst.providerModelSelection } };
                const leaveSharedModel = async (open: (tracked: Parameters<typeof keepOpenedModel>[0]) => Promise<void>) => {
                  await writeSessionMarker({ trackingKey, pid: 12_351, processStartTimeMs: 1, happySessionId: sessionId,
                    respawn: { version: 1, directory: '/repo', backendTarget: { kind: 'backend', backendId: 'codex' }, modelSelection: sharedStart },
                    scopedSessionRequester: { ...requester, picks: { ...requester.picks, teamCredentialBindings: [brokeredFirst] } } });
                  await open({ trackingKey, pid: 12_351, startedBy: 'daemon', happySessionId: sessionId, spawnOptions: { directory: '/repo',
                    backendTarget: { kind: 'backend', backendId: 'codex' }, modelSelection: sharedStart, teamCredentialBindings: [brokeredFirst] } });
                  await removeSessionMarker(trackingKey);
                };
                const accountModel = { source: 'connected_account' as const, agentTargetKey, endpointTemplateId: 'api', modelId: 'account-model',
                  purpose: { consumer: { pluginId: 'acme.gateway', localId: 'gateway' }, purpose: 'upstream' } };
                await leaveSharedModel(async tracked => {
                  await recordRunningModelBinding(tracked, accountModel);
                  await keepOpenedModel(tracked, { connectedAccount: { purpose: accountModel.purpose, modelId: accountModel.modelId } });
                });
                expect(await reopen(seal(ownKey, SESSION_OPEN_REQUEST_V1))).toMatchObject({
                  ok: true, session: { sessionId, created: false, options: { modelSelection: { ref: accountModel } } } });
                await leaveSharedModel(tracked => keepOpenedModel(tracked, { own: { providerConnectionId: null, modelId: 'own-model' } }));
                const onOwnModel = await reopen(seal(ownKey, SESSION_OPEN_REQUEST_V1));
                expect(onOwnModel).toMatchObject({ ok: true, session: { sessionId, created: false, options: { modelSelection: { ref: {
                  agentTargetKey, providerConnectionId: null, modelId: 'own-model' } } } } });
                if (onOwnModel?.ok) expect(onOwnModel.session.restrictedTeamModelMaterial).toBeUndefined();

                // The sign-in their device brings again is kept for a Session whose start had one, and only when its own key sealed it.
                const home = { token, serverId: configuration.activeServerId, serverHttpBaseUrl: 'http://home.test' };
                const start = requester.start!;
                const stopped = (sealsRequesterSignIn: true | undefined): Parameters<typeof renewScopedSessionSignIn>[1] => ({
                  v: 1, sessionId, respawn: { version: 1, directory: '/repo' },
                  scopedSessionRequester: { ...requester, start: { ...start, binding: { ...start.binding, sealsRequesterSignIn } } } });
                const keptAt = requesterSessionCredentialPath({ happyHomeDir: configuration.happyHomeDir, sessionId,
                  attribution: { ...requester.attribution, serverId: configuration.activeServerId } });
                const kept = async () => await readFile(keptAt, 'utf8').then(value => JSON.parse(value).credentials.token, () => null);
                const sealSignIn = async (key: Uint8Array) => { signInGrant = await sealMachineSessionSecretGrantV1({
                  issuer: { homeId, accountId }, sessionCipher: cipherOf(key),
                  subject: { v: 1, kind: 'session', sessionId, machineId, installationId, credential: { kind: 'requesterSignIn' } },
                  installationXWingPublicKey: decodeBase64(installed.installationXWingPk, 'base64url'),
                  content: { kind: 'requesterSignIn', credentials: { token: 'brought-again' } }, randomBytes }); };
                await renewScopedSessionSignIn(home, stopped(true));
                expect(await kept()).toBeNull();
                await sealSignIn(new Uint8Array(randomBytes(32)));
                await renewScopedSessionSignIn(home, stopped(true));
                expect(await kept()).toBeNull();
                await sealSignIn(ownKey);
                await renewScopedSessionSignIn(home, stopped(undefined));
                expect(await kept()).toBeNull();
                await renewScopedSessionSignIn(home, stopped(true));
                expect(await kept()).toBe('brought-again');
                await rm(keptAt);
                await serveHomeKey?.();
                await sealSignIn(homeKey);
                await renewScopedSessionSignIn(home, stopped(true));
                expect(await kept()).toBeNull();
                signInGrant = null;
                expect(await reopen(seal(homeKey))).toMatchObject({ ok: false, result: { errorDetail: { code: 'credential_scope_denied' } } });
              });
            }
            if (expiring) {
              await expectScopedCredentialExpiry({
                sessionId, machineId, token, options: result.session.options,
                grants: result.session.restrictedConnectedServices,
                serviceId: 'happier.agent.codex/openai-codex',
                profileId: 'member-work',
                credentialRevision: connectedContent.credentialRevision,
              });
            }
          } else if (fixture === 'Team model whose key never came') {
            expect(order).not.toContain('socket proof');
            expect(result).toMatchObject({ ok: false, result: { errorDetail: { code: 'team_credential_provider_binding_unavailable' } } });
          } else if (fixture === 'grant without the Session key') {
            expect(order).not.toContain('socket proof');
            expect(result).toMatchObject({ ok: false, result: { errorDetail: { code: 'credential_scope_denied' } } });
          } else {
            // Nothing opens, and the person learns which secret is gone.
            expect(detail.mock.calls.map(([url]) => new URL(String(url)).pathname)).not.toContain(`/v2/sessions/${sessionId}`);
            expect(result).toMatchObject({ ok: false, result: { errorDetail: {
              code: 'saved_secret_unavailable', message: expect.stringMatching(/"PROVIDER_KEY".*Save it again/u) } } });
          }
        } finally {
          post.mockRestore();
          detail.mockRestore();
        }
      });
  });

  it('offers committed progress after authenticated attach and before physical launch completion', async () => {
    const operations = createHostActionOperationRuntime({ serverId: 'home', machineId: 'machine',
      resolveAccountId: async () => 'account', generateOperationId: () => 'commit-operation' });
    const input = { creationKey: 'commit-once', observeSessionCommit: true, executionTarget: { serverId: 'home', machineId: 'machine' },
      directory: { kind: 'path' as const, path: '/repo' }, agentTarget: { kind: 'agent' as const,
        identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
    let releaseCreate!: () => void;
    const creating = new Promise<void>(resolve => { releaseCreate = resolve; });
    let releaseNative!: () => void;
    const native = new Promise<void>(resolve => { releaseNative = resolve; });
    const getOrCreateSession = vi.fn(async (request: { metadata: Record<string, unknown> }) => {
      await creating;
      return {
        id: 'session-committed', metadata: request.metadata,
        sessionCreationOutcome: { disposition: 'created' as const, organizationPlacement: { folderId: null, tagIds: [] } },
        launchWitness: { accountEncryptionMode: 'plain' as const, rawSession: plainSessionRow('session-committed', request.metadata) },
      };
    });
    let offered: unknown;
    let admissions = 0;
    const observed = operations.observeExecution({ actionId: 'session.spawn_new', input, execute: async operation => {
      // This is the Home create transport; commit, authenticated attach,
      // acceptance and retained operation observation all use their real owners.
      const result = await commitDaemonLaunchSession({ api: { getOrCreateSession } as never, credentials,
        directory: '/repo', accountSettings: {}, options: { directory: '/repo', projectSetupOperation: operation } });
      if (!result.ok) throw new Error('Fixture commit refused');
      await native;
      admissions += 1;
      return { ok: true, result: { type: 'success', disposition: 'created', sessionId: result.session.sessionId,
        executionTarget: input.executionTarget, organizationPlacement: { folderId: null, tagIds: [] },
        initialInput: { status: 'accepted', localId: 'original-input' } } };
    } }).then(value => { offered = value; return value; });
    try {
      await vi.waitFor(() => expect(getOrCreateSession).toHaveBeenCalledTimes(1));
      expect(offered).toBeUndefined();
      releaseCreate();
      await vi.waitFor(() => expect(offered).toMatchObject({ ok: true, result: { type: 'pending', outcome: 'accepted',
        sessionId: 'session-committed' } }));
      expect(admissions).toBe(0);
      const { observeSessionCommit: _observer, ...terminalInput } = input;
      const terminal = operations.observeExecution({ actionId: 'session.spawn_new', input: terminalInput,
        execute: async () => { throw new Error('The held startup must not execute twice'); } });
      releaseNative();
      await expect(terminal).resolves.toMatchObject({ ok: true, result: { type: 'success',
        initialInput: { status: 'accepted', localId: 'original-input' } } });
      expect(admissions).toBe(1);
    } finally { releaseCreate(); releaseNative(); await observed; }
  });
  it('attaches a fresh Session using the accepted Home birth witness without readbacks', async () => {
    const binding = { v: 1 as const, slot: { kind: 'provider_model' as const }, resourceId: 'accepted-resource',
      expectedResourceRevision: 3, deliveryMode: 'brokered' as const, teamId: 'team-1' };
    const rawSession = plainSessionRow('session-fresh', { path: '/repo', host: 'h' });
    const getOrCreateSession = vi.fn(async () => ({
      id: rawSession.id,
      sessionCreationOutcome: { disposition: 'created' as const, organizationPlacement: { folderId: null, tagIds: [] } },
      launchWitness: {
        accountEncryptionMode: 'plain' as const,
        rawSession: { ...rawSession, acceptedTeamCredentialBinding: binding, pendingExecutionRunIds: [] },
      },
    }));
    network.fetchSessionByIdCompat.mockRejectedValue(new Error('Birth should supply the Session'));
    const readCurrentness = vi.spyOn(axios, 'get').mockRejectedValue(new Error('Birth should supply the Account mode'));
    const result = await commitDaemonLaunchSession({
      api: { getOrCreateSession } as never,
      credentials, directory: '/repo', accountSettings: {},
      options: { directory: '/repo', teamCredentialBindings: [{ ...binding, expectedResourceRevision: 2 }] },
    });
    expect(result).toMatchObject({
      ok: true, session: { sessionId: rawSession.id, created: true, attachPayload: {
        v: 2, encryptionMode: 'plain', snapshot: { acceptedTeamCredentialBinding: binding },
      } },
    });
    expect(network.fetchSessionByIdCompat).not.toHaveBeenCalled();
    expect(readCurrentness.mock.calls.map(([url]) => new URL(String(url)).pathname)).not.toContain('/v1/account/encryption/currentness');
  });

  it.each(['plain', 'e2ee'] as const)('offers owner-visible Starting in a %s daemon birth and clears it on the runner start merge', async mode => {
    const sessionId = 'lifecycle-birth';
    const machineId = 'launching-machine';
    const encryptionKey = new Uint8Array(32).fill(7);
    const birthCredentials = mode === 'plain' ? credentials
      : { ...credentials, encryption: { type: 'legacy' as const, secret: encryptionKey } };
    const getOrCreateSession = vi.fn(async (request: { metadata: Record<string, unknown> }) => {
      const fields = buildSessionMetadataEnvelopeCreateFields({
        credentials: birthCredentials, accountEncryptionMode: mode,
        writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
        ...(mode === 'plain' ? { storedContentMode: 'plain' as const }
          : { storedContentMode: 'e2ee' as const, encryptionKey, encryptionVariant: 'legacy' as const }),
        metadata: request.metadata, agentState: { controlledByUser: false },
      });
      return {
        id: sessionId,
        sessionCreationOutcome: { disposition: 'created' as const, organizationPlacement: { folderId: null, tagIds: [] } },
        launchWitness: {
          accountEncryptionMode: mode,
          rawSession: createSessionRecordFixture({
            id: sessionId, share: null, encryptionMode: mode, metadataLayoutVersion: fields.metadataLayoutVersion,
            metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, agentState: fields.agentState,
          }),
        },
      };
    });

    const beforeCommit = Date.now();
    const birth = await commitDaemonLaunchSession({
      api: { getOrCreateSession } as never, credentials: birthCredentials, directory: '/repo', accountSettings: {},
      options: { directory: '/repo', machineId },
    });
    if (!birth.ok || !birth.session.attachPayload.snapshot?.ownerMetadata) {
      throw new Error('Expected the committed Session owner metadata');
    }
    const { metadata, ownerMetadata } = birth.session.attachPayload.snapshot;
    const readyAt = Date.now() + 1;
    const running = applySessionRunnerStart(createTestMetadata(metadata), {
      machineId, hostPid: 4321, hostProcessStartTimeMs: readyAt, startedAtMs: readyAt,
      attachMetadataIdentityPolicy: null, reportedMetadata: undefined,
    });

    expect(running).toMatchObject({ lifecycleState: 'running', lifecycleStateSince: readyAt, hostPid: 4321 });
    expect(ownerMetadata.runtime).toMatchObject({
      lifecycleState: 'starting', lifecycleStateSince: expect.any(Number),
    });
    expect(ownerMetadata.runtime?.lifecycleStateSince).toBeGreaterThanOrEqual(beforeCommit);
    expect(ownerMetadata.runtime?.lifecycleStateSince).toBeLessThan(readyAt);
  });

  it('persists the selected permission intent in the initial Session row', async () => {
    const getOrCreateSession = vi.fn(async (request: { metadata: Record<string, unknown> }) => ({
      id: 'birth-permissions',
      sessionCreationOutcome: { disposition: 'created' as const, organizationPlacement: { folderId: null, tagIds: [] } },
      launchWitness: {
        accountEncryptionMode: 'plain' as const,
        rawSession: plainSessionRow('birth-permissions', request.metadata),
      },
    }));
    const result = await commitDaemonLaunchSession({
      api: { getOrCreateSession } as never, credentials, directory: '/repo', accountSettings: {},
      options: { directory: '/repo', permissionMode: 'read-only', permissionModeUpdatedAt: 123 },
    });

    expect(result).toMatchObject({ ok: true, session: { created: true } });
    expect(getOrCreateSession.mock.calls[0]?.[0].metadata).toMatchObject({
      permissionMode: 'read-only',
      permissionModeUpdatedAt: 123,
    });
  });

  const kiloTask = 'workspace_b2c0f838-68cf-4e31-b89c-38ad469e8201';
  it.each([
    { kind: 'fresh', agentId: 'kilo', resume: undefined, expectedResumeId: null },
    { kind: 'retained', agentId: 'kilo', resume: kiloTask, expectedResumeId: kiloTask },
    { kind: 'retained with an ID beyond the owner metadata bound', agentId: 'droid', resume: 's'.repeat(513), expectedResumeId: null },
  ] as const)('reattaches a $kind Cloud birth before its first native turn', async ({ agentId, resume, expectedResumeId }) => {
    const runtimeDescriptorV1 = {
      v: 1, agentId, agent: resume
        ? { source: 'cloud', providerSessionId: resume }
        : { source: 'cloud', repository: { repo: 'fixture/repository', branch: 'main' } },
    } as const;
    const directory = '/private-controller';
    const persisted = vi.fn((request: { metadata: Record<string, unknown> }) => {
      const fields = buildSessionMetadataEnvelopeCreateFields({
        credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
        writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
        metadata: request.metadata, agentState: { controlledByUser: false },
      });
      return createSessionRecordFixture({
        id: 'cloud-birth',
        encryptionMode: 'plain',
        metadataLayoutVersion: fields.metadataLayoutVersion,
        metadata: fields.sharedMetadata.ciphertext,
        ownerMetadata: fields.ownerMetadata,
        agentState: fields.agentState,
      });
    });
    const getOrCreateSession = vi.fn(async (request: Parameters<typeof persisted>[0]) => ({
      id: 'cloud-birth',
      encryptionMode: 'plain' as const,
      seq: 0,
      metadata: createTestMetadata({ path: directory, flavor: agentId, runtimeDescriptorV1 }),
      metadataVersion: 1,
      agentState: null,
      agentStateVersion: 0,
      sessionCreationOutcome: { disposition: 'created' as const, organizationPlacement: { folderId: null, tagIds: [] } },
      launchWitness: { accountEncryptionMode: 'plain' as const, rawSession: persisted(request) },
    }));

    const birth = await commitDaemonLaunchSession({
      api: { getOrCreateSession }, credentials, directory, accountSettings: {},
      options: { directory, directoryKind: 'managed', runtimeDescriptorV1, resume },
    });
    expect(birth).toMatchObject({ ok: true, session: { created: true, sessionId: 'cloud-birth' } });
    const rawSession = persisted.mock.results[0]?.value;
    if (!rawSession) throw new Error('Expected the Home to persist the birth');
    expect(JSON.parse(rawSession.metadata)).not.toHaveProperty('nativeResumeIdentityV1');
    await expect(buildExistingSessionAttachContext({ rawSession, accountEncryptionMode: 'plain', credentials }))
      .resolves.toMatchObject({ ok: true, vendorResumeId: expectedResumeId, metadata: { runtimeDescriptorV1 } });
    expect(network.fetchSessionByIdCompat).not.toHaveBeenCalled();
  });

  it('refuses a fresh Team model if only a later detail read can see an accepted binding', async () => {
    const binding = { v: 1 as const, slot: { kind: 'provider_model' as const }, resourceId: 'accepted-resource',
      expectedResourceRevision: 3, deliveryMode: 'brokered' as const, teamId: 'team-1' };
    const rawSession = plainSessionRow('session-fresh', { path: '/repo', host: 'h' });
    const getOrCreateSession = vi.fn(async () => ({
      id: rawSession.id,
      sessionCreationOutcome: { disposition: 'created' as const, organizationPlacement: { folderId: null, tagIds: [] } },
    }));
    network.fetchSessionByIdCompat.mockResolvedValue({ ...rawSession, acceptedTeamCredentialBinding: binding });

    const result = await commitDaemonLaunchSession({
      api: { getOrCreateSession } as never, credentials, directory: '/repo', accountSettings: {},
      options: { directory: '/repo', teamCredentialBindings: [binding] },
    });

    expect(result).toMatchObject({ ok: false, result: { errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED } });
    expect(network.fetchSessionByIdCompat).not.toHaveBeenCalled();
  });

  it('commits a brokered Provider-model slot and carries only the Home witness through attach', async () => {
    const binding = { v: 1 as const, slot: { kind: 'provider_model' as const }, resourceId: 'accepted-resource',
      expectedResourceRevision: 3, deliveryMode: 'brokered' as const, teamId: 'team-1' };
    const options = { directory: '/repo', teamCredentialBindings: [binding] };
    const getOrCreateSession = vi.fn(async (input: { metadata: Record<string, unknown> }) => ({
      id: 'session-brokered', metadata: input.metadata,
      sessionCreationOutcome: { disposition: 'rejoined' as const, organizationPlacement: { folderId: null, tagIds: [] } },
    }));
    network.fetchSessionByIdCompat.mockImplementation(async () => ({
      ...plainSessionRow('session-brokered', getOrCreateSession.mock.calls[0]![0].metadata),
      acceptedTeamCredentialBinding: { ...binding, resourceId: 'original-resource' },
    }));
    const result = await commitDaemonLaunchSession({ api: { getOrCreateSession } as never, credentials,
      directory: '/repo', options, accountSettings: {} });
    expect(result).toMatchObject({ ok: true, session: { created: false, attachPayload: { snapshot: {
      acceptedTeamCredentialBinding: { ...binding, resourceId: 'original-resource' },
    } } } });
    if (result.ok) expect(withoutFreshSessionCreationFields(result.session.options)).not.toHaveProperty('teamCredentialBindings');
  });
  it('refuses a Team model launch when the Home supplies no accepted inference witness', async () => {
    const operations = createHostActionOperationRuntime({ serverId: 'home', machineId: 'machine',
      resolveAccountId: async () => 'account' });
    const getOrCreateSession = vi.fn(async (input: { metadata: Record<string, unknown> }) => ({
      id: 'session-no-witness', metadata: input.metadata,
      sessionCreationOutcome: { disposition: 'created' as const, organizationPlacement: { folderId: null, tagIds: [] } },
      launchWitness: { accountEncryptionMode: 'plain' as const, rawSession: {
        ...plainSessionRow('session-no-witness', input.metadata), acceptedTeamCredentialBinding: null,
      } },
    }));
    const result = await operations.observeExecution({ actionId: 'session.spawn_new', input: {
      creationKey: 'unaccepted-team-model', observeSessionCommit: true, executionTarget: { serverId: 'home', machineId: 'machine' },
      directory: { kind: 'path', path: '/repo' }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    }, execute: async operation => {
      const committed = await commitDaemonLaunchSession({ api: { getOrCreateSession } as never, credentials, directory: '/repo', accountSettings: {},
        options: { directory: '/repo', projectSetupOperation: operation, teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' }, resourceId: 'unaccepted',
          expectedResourceRevision: 1, deliveryMode: 'brokered', teamId: 'team-1' }] } });
      if (committed.ok) throw new Error('Unaccepted Team model must refuse before progress');
      return { ok: false, errorCode: committed.result.errorCode ?? 'spawn_failed', error: committed.result.errorMessage };
    } });
    expect(result).toMatchObject({ ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED });
  });
  it('commits an authored workspace ceiling before native admission and retains it on attach', async () => {
    const options = { directory: '/repo', workspaceWrites: 'deny' as const };
    const getOrCreateSession = vi.fn(async (input: { metadata: Record<string, unknown> }) => ({
      id: 'session-workspace-policy', metadata: input.metadata,
      sessionCreationOutcome: { disposition: 'created' as const, organizationPlacement: { folderId: null, tagIds: [] } },
      launchWitness: { accountEncryptionMode: 'plain' as const, rawSession: plainSessionRow('session-workspace-policy', input.metadata) },
    }));
    const committed = await commitDaemonLaunchSession({ api: { getOrCreateSession } as never, credentials, options, directory: '/repo' });
    expect(committed.ok).toBe(true);
    if (!committed.ok) return;
    expect(readSessionWorkspaceWritesV1(getOrCreateSession.mock.calls[0]![0].metadata)).toBe('deny');
    expect(committed.session.attachPayload).toMatchObject({ snapshot: { metadata: { workspaceWrites: 'deny' } } });
  });

  it('carries only the accepted fresh Project and checkout into protected host preparation', async () => {
    const placement = { projectKey: 'accepted-project', workspaceId: 'accepted-checkout' };
    const getOrCreateSession = vi.fn(async (input: { metadata: Record<string, unknown> }) => ({
      id: 'session-workspace-placement', metadata: input.metadata,
      sessionCreationOutcome: { disposition: 'created' as const, organizationPlacement: { folderId: null, tagIds: [] } },
      launchWitness: { accountEncryptionMode: 'plain' as const, rawSession: plainSessionRow('session-workspace-placement', input.metadata) },
    }));
    const prepare = (readProjectPlacement?: () => Promise<typeof placement>) => commitDaemonLaunchSession({
      api: { getOrCreateSession } as never, credentials, directory: '/repo', options: { directory: '/repo' },
      accountSettings: {}, readProjectPlacement,
    });

    await expect(prepare(async () => placement)).resolves.toMatchObject({
      ok: true, session: { launchPlacement: placement },
    });
    const withoutPlacement = await prepare();
    expect(withoutPlacement.ok).toBe(true);
    if (withoutPlacement.ok) expect(withoutPlacement.session).not.toHaveProperty('launchPlacement');
  });

  it.each([
    { home: 'an older Home', capabilities: {}, expected: undefined },
    { home: 'a Home declaring support', capabilities: { session: { projectSourceId: true } }, expected: 'checkout-source' },
  ])('writes the checkout Source only on $home', async ({ capabilities, expected }) => {
    const placement = { projectKey: 'accepted-project', workspaceId: 'accepted-checkout', projectSourceId: 'checkout-source' };
    const getOrCreateSession = vi.fn(async (input: { metadata: Record<string, unknown> }) => ({
      id: 'session-workspace-source', metadata: input.metadata,
      sessionCreationOutcome: { disposition: 'created' as const, organizationPlacement: { folderId: null, tagIds: [] } },
      launchWitness: { accountEncryptionMode: 'plain' as const, rawSession: plainSessionRow('session-workspace-source', input.metadata) },
    }));
    const launched = await commitDaemonLaunchSession({
      api: { getOrCreateSession, getServerFeaturesSnapshot: async () => ({
        status: 'ready', features: FeaturesResponseSchema.parse({ features: {}, capabilities }),
      }) } as never,
      credentials, directory: '/repo', options: { directory: '/repo' }, accountSettings: {},
      readProjectPlacement: async () => placement,
    });

    expect(launched).toMatchObject({ ok: true, session: { sessionId: 'session-workspace-source' } });
    if (launched.ok) {
      expect(launched.session.launchPlacement).toEqual({ projectKey: placement.projectKey, workspaceId: placement.workspaceId });
    }
    const metadata = getOrCreateSession.mock.calls[0]![0].metadata;
    expect(metadata).toMatchObject({ workspaceId: placement.workspaceId, projectId: placement.projectKey });
    if (expected === undefined) expect(metadata).not.toHaveProperty('projectSourceId');
    else expect(metadata.projectSourceId).toBe(expected);
  });

  beforeEach(async () => {
    network.fetchSessionByIdCompat.mockReset();
    const settingsResponse = AccountSettingsV2GetResponseSchema.parse({
      content: { t: 'plain', v: {} }, version: 1,
    });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v2/account/settings') return { status: 200, data: settingsResponse };
      if (path === '/v1/account/encryption/currentness') {
        return { status: 200, data: {
          mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        } };
      }
      throw new Error(`Unexpected launch fixture Home read: ${path}`);
    });
    resetActiveAccountSettingsSnapshotForTests();
    // Await the real Account settings producer before committing a launch.
    // Fast bootstrap must not leave an unowned HTTP refresh after the test.
    await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force' });
  });
  afterEach(() => {
    resetActiveAccountSettingsSnapshotForTests();
    vi.restoreAllMocks();
  });




  it('commits qualified selected Instructions before the runner and consumes the fresh-only context', async () => {
    const promptStack = [{ id: 'session.instructions',
      ref: { kind: 'doc', serverId: 'guide-home', artifactId: 'guide-doc' },
      enabled: true, required: true, placement: 'system_append' }] as const;
    const options = { directory: '/repo', promptStack };
    // This API port is the Home create transport; metadata and attach preparation stay real.
    const getOrCreateSession = vi.fn(async (input: { metadata: Record<string, unknown> }) => ({
      id: 'session-instructions', metadata: input.metadata,
      sessionCreationOutcome: { disposition: 'created' as const, organizationPlacement: { folderId: null, tagIds: [] } },
      launchWitness: { accountEncryptionMode: 'plain' as const, rawSession: plainSessionRow('session-instructions', input.metadata) },
    }));
    const committed = await commitDaemonLaunchSession({ api: { getOrCreateSession } as never, credentials, options, directory: '/repo' });
    expect(committed.ok).toBe(true);
    expect(getOrCreateSession.mock.calls[0]![0].metadata).toMatchObject({ work: { promptStack } });
    if (!committed.ok) return;
    expect(withoutFreshSessionCreationFields(committed.session.options)).not.toHaveProperty('promptStack');
    expect(committed.session.attachPayload).not.toHaveProperty('promptStack');
  });

  it.each([true, false])('commits the profile before the runner attaches (with triggers: %s)', async withTriggers => {
    const initialTriggers = admittedReviewAutomation();
    const identity = { bot: { kind: 'bot' as const }, createdAsBot: true as const };
    const options = { directory: '/repo', ...(withTriggers ? { initialTriggers, identity, memoryEnabled: false } : {}), approvalProfileId: 'builtin:read-propose' };
    const getOrCreateSession = vi.fn(async (input: { metadata: Record<string, unknown> }) => ({
      id: 'session-initial-trigger', metadata: input.metadata,
      sessionCreationOutcome: { disposition: 'created' as const, organizationPlacement: { folderId: null, tagIds: [] } },
      launchWitness: { accountEncryptionMode: 'plain' as const, rawSession: plainSessionRow('session-initial-trigger', input.metadata) },
    }));
    const committed = await commitDaemonLaunchSession({ api: { getOrCreateSession } as never, credentials, options, directory: '/repo' });
    expect(committed.ok).toBe(true);
    if (withTriggers) expect(getOrCreateSession.mock.calls[0]![0]).toMatchObject({ initialTriggers });
    expect(getOrCreateSession.mock.calls[0]![0].metadata).not.toHaveProperty('summary');
    expect(getOrCreateSession.mock.calls[0]![0].metadata).toMatchObject({
      ...(withTriggers ? { ...identity, work: { memoryEnabled: false } } : {}), approvalProfileId: 'builtin:read-propose' });
    if (!committed.ok) return;
    expect(withoutFreshSessionCreationFields(committed.session.options)).not.toHaveProperty('initialTriggers');
    expect(withoutFreshSessionCreationFields(committed.session.options)).not.toHaveProperty('identity');
    expect(withoutFreshSessionCreationFields(committed.session.options)).not.toHaveProperty('memoryEnabled');
    expect(withoutFreshSessionCreationFields(committed.session.options)).not.toHaveProperty('approvalProfileId');
    expect(committed.session.attachPayload).not.toHaveProperty('initialTriggers');
  });

  it('creates the Session with its Team slot binding before launch, then continues as an attach to it', async () => {
    const initialSessionRolesV1 = { ...snapshotSessionRolesAtSpawnV1({
      leadSessionId: 'lead-1', notes: 'Keep notes',
      roles: { builder: { roleId: 'builder', name: 'Builder', instructions: roleInstructionsFromTextV1('Resolved instructions'),
        engine: { agentTargetKey: 'agent:codex', modelId: 'builder-model' }, runsAs: { kind: 'session' },
        workspaceWrites: 'allow', secondOpinion: 'off', enabled: true } },
    }), roleId: 'builder' };
    const getOrCreateSession = vi.fn(async (input: { metadata: Record<string, unknown> }) => ({
      id: 'session-committed',
      metadata: input.metadata,
      sessionCreationOutcome: {
        disposition: 'created' as const,
        organizationPlacement: { folderId: null, tagIds: [] },
      },
      launchWitness: { accountEncryptionMode: 'plain' as const, rawSession: plainSessionRow('session-committed', input.metadata) },
    }));

    const committed = await commitDaemonLaunchSession({
      api: { getOrCreateSession } as never,
      credentials,
      options: { ...directTeamOptions, creationAuthorization: { token: 'signed-proof' }, initialSessionRolesV1, initialTitle: '3 · Implement' },
      directory: '/repo',
      agentModeId: 'plan',
      agentModeUpdatedAt: 5,
    });

    expect(committed.ok).toBe(true);
    if (!committed.ok) return;
    const createInput = getOrCreateSession.mock.calls[0]![0] as Record<string, unknown> & {
      metadata: Record<string, unknown>;
    };
    // The Home admits the Team binding in the create transaction.
    expect(createInput).toMatchObject({
      creationAuthorization: { token: 'signed-proof' },
      teamCredentialBindings: [teamSlotBinding],
      primaryTeamId: 'team-1',
      manager: { sessionId: 'lead-1' },
    });
    // Intents an attaching runner never takes from its own process are
    // seeded by the creator.
    expect(createInput.metadata).toMatchObject({
      path: '/repo',
      mcpSelectionV1: { v: 1, forceIncludeServerIds: ['docs'] },
      skillSelectionV1: { v: 1, forceIncludeSkillIds: ['lint'], excludeNativeSkillNames: ['native-review'] },
      connectedServiceMaterializationIdentityV1: committed.session.options.connectedServiceMaterializationIdentityV1,
      work: { sessionRolesV1: initialSessionRolesV1 },
      summary: { text: '3 · Implement', updatedAt: expect.any(Number) },
    });
    expect(JSON.stringify(createInput.metadata)).toContain('"plan"');
    expect(committed.session).toMatchObject({
      sessionId: 'session-committed',
      created: true,
      sessionCreationOutcome: { disposition: 'created' },
      attachPayload: { v: 2, encryptionMode: 'plain' },
      options: { existingSessionId: 'session-committed', attachMetadataIdentityPolicy: 'replace_with_runtime_identity' },
    });
    expect(withoutFreshSessionCreationFields(committed.session.options)).not.toHaveProperty('teamCredentialBindings');
    expect(withoutFreshSessionCreationFields(committed.session.options)).not.toHaveProperty('creationAuthorization');
    expect(withoutFreshSessionCreationFields(committed.session.options)).not.toHaveProperty('primaryTeamId');
    expect(withoutFreshSessionCreationFields(committed.session.options)).not.toHaveProperty('manager');
    expect(withoutFreshSessionCreationFields(committed.session.options)).not.toHaveProperty('initialSessionRolesV1');
    expect(withoutFreshSessionCreationFields(committed.session.options)).not.toHaveProperty('initialTitle');
  });

  it('keeps the identity a rejoined Session already persisted', async () => {
    const persistedIdentity = { v: 1, id: 'csm_persisted_identity_0001', createdAt: 1, source: 'first_spawn' };
    const getOrCreateSession = vi.fn(async () => ({
      id: 'session-rejoined',
      metadata: { path: '/repo', host: 'h', connectedServiceMaterializationIdentityV1: persistedIdentity },
      sessionCreationOutcome: {
        disposition: 'rejoined' as const,
        organizationPlacement: { folderId: null, tagIds: [] },
      },
    }));
    network.fetchSessionByIdCompat.mockResolvedValue(plainSessionRow('session-rejoined', { path: '/repo', host: 'h' }));

    const committed = await commitDaemonLaunchSession({
      api: { getOrCreateSession } as never,
      credentials,
      options: directTeamOptions,
      directory: '/repo',
    });

    expect(committed).toMatchObject({
      ok: true,
      session: {
        created: false,
        options: { existingSessionId: 'session-rejoined', connectedServiceMaterializationIdentityV1: persistedIdentity },
      },
    });
  });

  it.each([
    ['asked for: the Home stores no message', 'codex', 'own-machine', 'direct', false, ['machine_only']],
    ['asked for with an Agent that cannot do it: refused', 'cursor', 'own-machine', 'direct', false, []],
    ['asked for on a shared computer: the Home stores no message', 'codex', null, 'direct', false, ['machine_only']],
    ['asked for on a cloud computer: refused', 'codex', 'cloud', 'direct', false, []],
    ['saved: the Home stores no message', 'codex', 'own-machine', undefined, true, ['machine_only']],
    ['saved, with an Agent that cannot do it: an ordinary Session', 'cursor', 'own-machine', undefined, true, [undefined]],
    ['saved, on a shared computer: the Home stores no message', 'codex', null, undefined, true, ['machine_only']],
    ['saved, on a cloud computer: an ordinary Session', 'codex', 'cloud', undefined, true, [undefined]],
    ['saved, but this start asks for the Home: an ordinary Session', 'codex', 'own-machine', 'persisted', true, [undefined]],
    ['neither: an ordinary Session', 'codex', 'own-machine', undefined, false, [undefined]],
  ] as const)('Direct %s', async (_case, agentId, startingMachineId, transcriptStorage, saved, asked) => {
    const getOrCreateSession = vi.fn(async (_request: { currentStorageState?: 'machine_only' }) => {
      throw new Error('creation reached the Home');
    });
    const result = await commitDaemonLaunchSession({
      api: { getOrCreateSession } as never, credentials, agentId, startingMachineId,
      options: { directory: '/repo', transcriptStorage,
        ...(startingMachineId === 'cloud' ? { sessionCreationCorrespondence: buildSessionCreationCorrespondence({
          identity: { callerCreationNamespace: 'user', creationKey: 'cloud-start' },
          recipe: { execution: { machineId: startingMachineId, directory: { kind: 'path', path: '/repo' } },
            organization: { folderId: null, tagIds: [] },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            managedCreation: { homeId: 'home', managedId: 'cloud' } },
        }) } : {}),
        ...(saved ? { spawnActionContext: { surface: 'rpc' as const, admittedPresetSecretBindingsV1: { requirements: [], bindings: {},
          directTargets: ['agent:happier.agent.codex/codex', 'agent:happier.agent.cursor/cursor'] } } } : {}) },
      directory: '/repo', accountSettings: {},
    }).catch((error: unknown) => ({ ok: false as const, error }));
    expect(getOrCreateSession.mock.calls.map(([request]) => request.currentStorageState)).toEqual(asked);
    if (asked.length === 0) expect(result).toMatchObject({ ok: false, result: {
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED, errorDetail: { kind: 'launch_error', code: 'direct_session_unavailable' },
    } });
  });

  // Whose start it is comes from the start itself; the computer's setting says which user its Agent works as.
  it.each([
    ['a guest asks for it where Agents run as a separate user: refused', false, true, 'direct', []],
    ['a guest saved it there: an ordinary Session', false, true, undefined, [undefined]],
    ['the owner asks for it there: the Home stores no message', true, true, 'direct', ['machine_only']],
    ['a guest asks for it where Agents run as the owner: the Home stores no message', false, false, 'direct', ['machine_only']],
  ] as const)('Direct when %s', async (_case, ownStart, enabled, transcriptStorage, asked) => {
    const getOrCreateSession = vi.fn(async (_request: { currentStorageState?: 'machine_only' }) => {
      throw new Error('creation reached the Home');
    });
    const result = await commitDaemonLaunchSession({
      api: { getOrCreateSession } as never, credentials, agentId: 'codex', startingMachineId: ownStart ? 'own-machine' : null,
      agentIsolation: { read: () => ({ enabled, workspaceRoots: [], ...(enabled ? { memberProvisioning: 'linuxUsersV1' as const } : {}),
        status: enabled ? { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' } : { kind: 'disabled' } }) },
      options: { directory: '/repo', transcriptStorage,
        requesterSessionBootstrap: { allowNativeAccountCredentials: ownStart } as never,
        spawnActionContext: { surface: 'rpc' as const, admittedPresetSecretBindingsV1: { requirements: [], bindings: {},
          directTargets: ['agent:happier.agent.codex/codex'] } } },
      directory: '/repo', accountSettings: {},
    }).catch((error: unknown) => ({ ok: false as const, error }));
    expect(getOrCreateSession.mock.calls.map(([request]) => request.currentStorageState)).toEqual(asked);
    if (asked.length === 0) expect(result).toMatchObject({ ok: false, result: {
      errorDetail: { kind: 'launch_error', code: 'direct_session_unavailable' } } });
  });

  it.each([['created', 'hosted'], ['rejoined', 'hosted'], ['created', undefined]] as const)(
    'does not start a Direct Session that the Home %s with the storage %s', async (disposition, currentStorageState) => {
    const onCommitted = vi.fn();
    const result = await commitDaemonLaunchSession({
      api: { getOrCreateSession: async () => ({ id: 'kept-by-home', ...(currentStorageState ? { currentStorageState } : {}),
        sessionCreationOutcome: { disposition, organizationPlacement: { folderId: null, tagIds: [] } } }) } as never,
      credentials, agentId: 'codex', startingMachineId: 'own-machine', onCommitted,
      options: { directory: '/repo', transcriptStorage: 'direct' }, directory: '/repo', accountSettings: {},
    });
    expect(result).toMatchObject({ ok: false, result: { errorDetail: { kind: 'launch_error', code: 'direct_session_unavailable' } } });
    // Its caller settles the row this start created, as after any other refused launch.
    expect(onCommitted).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'kept-by-home', created: disposition === 'created' }));
  });

  it('names the tool server whose saved secret is gone, not the variable its value would come in', async () => {
    const { describeMissingStartSecrets } = await import('./readRestrictedDaemonSessionEnvironment');
    const server = (id: string, secretId: string) => ({ id, name: `${id}-server`, entry: { id, name: `${id}-server`, transport: 'stdio' as const,
      stdio: { command: 'node', args: [] }, env: { TOKEN: { t: 'savedSecret' as const, secretId } }, createdAt: 1, updatedAt: 1 } });
    const message = describeMissingStartSecrets(['HAPPIER_SESSION_TOOL_KEY_2'], { mcp: { servers: [server('journal', 'shared:one'), server('notes', 'shared:two')] } }, false);
    expect(message).toContain('"notes-server"');
    expect(message).not.toMatch(/journal-server|HAPPIER_SESSION_TOOL_KEY/u);
  });

  it('returns the exact creation refusal and creates nothing', async () => {
    const getOrCreateSession = vi.fn(async () => {
      throw new SessionInitialAccessServerError('session_access_forbidden', 403);
    });

    await expect(commitDaemonLaunchSession({
      api: { getOrCreateSession } as never,
      credentials,
      options: directTeamOptions,
      directory: '/repo',
    })).resolves.toMatchObject({
      ok: false,
      result: {
        type: 'error',
        errorCode: 'SPAWN_VALIDATION_FAILED',
        errorDetail: { kind: 'session_creation_access_refused' },
      },
    });
    expect(network.fetchSessionByIdCompat).not.toHaveBeenCalled();
  });

});
